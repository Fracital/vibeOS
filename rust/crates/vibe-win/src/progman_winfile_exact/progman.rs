//! 1:1 Windows 3.0 / 3.1 / 3.11 / NT 3.1 / NT 3.51 Program Manager (`progman.exe`).
//!
//! Implements the exact menubar, default `.GRP` program groups and items,
//! MDI child window state machine (open, restore, minimize, maximize, Cascade,
//! Tile, Arrange Icons), Move/Copy/Delete/New/Properties/Run/Exit dialogs,
//! `.GRP` serialization, and `PROGMAN.INI` persistence.

use std::fmt::Write as _;

use super::{MdiWindowState, Menu, MenuBar, MenuItem, Point, Rect, Win3xEdition};

/// Program Manager menu command identifiers matching historic `progman.exe`.
pub mod cmd {
    pub const FILE_NEW: u16 = 101;
    pub const FILE_OPEN: u16 = 102;
    pub const FILE_MOVE: u16 = 103;
    pub const FILE_COPY: u16 = 104;
    pub const FILE_DELETE: u16 = 105;
    pub const FILE_PROPERTIES: u16 = 106;
    pub const FILE_RUN: u16 = 107;
    pub const FILE_EXIT: u16 = 108;
    pub const FILE_LOGOFF: u16 = 109;
    pub const FILE_SHUTDOWN: u16 = 110;

    pub const OPT_AUTO_ARRANGE: u16 = 201;
    pub const OPT_MINIMIZE_ON_USE: u16 = 202;
    pub const OPT_SAVE_SETTINGS_ON_EXIT: u16 = 203;
    pub const OPT_SAVE_SETTINGS_NOW: u16 = 204;

    pub const WIN_CASCADE: u16 = 301;
    pub const WIN_TILE: u16 = 302;
    pub const WIN_ARRANGE_ICONS: u16 = 303;
    /// Base ID for numbered group window menu entries (`1 Main`, `2 Accessories`, ...).
    pub const WIN_GROUP_BASE: u16 = 310;

    pub const HELP_CONTENTS: u16 = 401;
    pub const HELP_SEARCH: u16 = 402;
    pub const HELP_HOW_TO_USE: u16 = 403;
    pub const HELP_TUTORIAL: u16 = 404;
    pub const HELP_ABOUT: u16 = 405;
}

/// Default icon grid spacing in pixels (matches Windows 3.1 `IconSpacing=75`).
pub const DEFAULT_ICON_SPACING_X: i32 = 75;
pub const DEFAULT_ICON_SPACING_Y: i32 = 75;
pub const ICON_MARGIN_X: i32 = 16;
pub const ICON_MARGIN_Y: i32 = 12;

/// A single program icon inside a `.GRP` Program Group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramItem {
    pub id: u32,
    pub description: String,
    pub command_line: String,
    pub working_dir: String,
    pub shortcut_key: Option<String>,
    pub icon_file: String,
    pub icon_index: u16,
    pub run_minimized: bool,
    pub pos: Point,
}

impl ProgramItem {
    pub fn new(id: u32, description: &str, command_line: &str) -> Self {
        Self {
            id,
            description: description.to_string(),
            command_line: command_line.to_string(),
            working_dir: String::new(),
            shortcut_key: None,
            icon_file: command_line.to_string(),
            icon_index: 0,
            run_minimized: false,
            pos: Point::new(ICON_MARGIN_X, ICON_MARGIN_Y),
        }
    }
}

/// A `.GRP` Program Group MDI child window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramGroup {
    pub id: u32,
    pub title: String,
    pub grp_filename: String,
    /// On Windows NT 3.1 / 3.51, groups can be Common (all users) or Personal.
    pub is_common: bool,
    pub window_state: MdiWindowState,
    pub rect: Rect,
    pub restored_rect: Rect,
    pub minimized_pos: Point,
    pub z_order: u32,
    pub selected_item_id: Option<u32>,
    pub items: Vec<ProgramItem>,
}

impl ProgramGroup {
    pub fn new(id: u32, title: &str, grp_filename: &str, rect: Rect, z_order: u32) -> Self {
        Self {
            id,
            title: title.to_string(),
            grp_filename: grp_filename.to_string(),
            is_common: false,
            window_state: MdiWindowState::Normal,
            rect,
            restored_rect: rect,
            minimized_pos: Point::new(12, 300),
            z_order,
            selected_item_id: None,
            items: Vec::new(),
        }
    }

    pub fn selected_item(&self) -> Option<&ProgramItem> {
        let sel = self.selected_item_id?;
        self.items.iter().find(|it| it.id == sel)
    }

    pub fn selected_item_mut(&mut self) -> Option<&mut ProgramItem> {
        let sel = self.selected_item_id?;
        self.items.iter_mut().find(|it| it.id == sel)
    }

    /// Arrange all icons in this group on the standard 75x75 grid.
    pub fn arrange_icons(&mut self) {
        let usable_w = (self.rect.width - ICON_MARGIN_X * 2).max(DEFAULT_ICON_SPACING_X);
        let cols = (usable_w / DEFAULT_ICON_SPACING_X).max(1) as usize;
        for (idx, item) in self.items.iter_mut().enumerate() {
            let col = (idx % cols) as i32;
            let row = (idx / cols) as i32;
            item.pos = Point::new(
                ICON_MARGIN_X + col * DEFAULT_ICON_SPACING_X,
                ICON_MARGIN_Y + row * DEFAULT_ICON_SPACING_Y,
            );
        }
    }

    /// Serialize this group to a structured `.GRP` text representation.
    pub fn serialize_grp(&self) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "[Group]");
        let _ = writeln!(out, "Title={}", self.title);
        let _ = writeln!(out, "File={}", self.grp_filename);
        let _ = writeln!(out, "Common={}", if self.is_common { 1 } else { 0 });
        let _ = writeln!(
            out,
            "Rect={},{},{},{}",
            self.restored_rect.x,
            self.restored_rect.y,
            self.restored_rect.width,
            self.restored_rect.height
        );
        let state_code = match self.window_state {
            MdiWindowState::Normal => 1,
            MdiWindowState::Minimized => 2,
            MdiWindowState::Maximized => 3,
        };
        let _ = writeln!(out, "ShowCmd={}", state_code);
        let _ = writeln!(out, "ItemCount={}", self.items.len());
        for (i, item) in self.items.iter().enumerate() {
            let _ = writeln!(out, "[Item{}]", i + 1);
            let _ = writeln!(out, "Description={}", item.description);
            let _ = writeln!(out, "CommandLine={}", item.command_line);
            let _ = writeln!(out, "WorkingDir={}", item.working_dir);
            if let Some(ref key) = item.shortcut_key {
                let _ = writeln!(out, "ShortcutKey={}", key);
            }
            let _ = writeln!(out, "IconFile={}", item.icon_file);
            let _ = writeln!(out, "IconIndex={}", item.icon_index);
            let _ = writeln!(out, "RunMinimized={}", if item.run_minimized { 1 } else { 0 });
            let _ = writeln!(out, "Pos={},{}", item.pos.x, item.pos.y);
        }
        out
    }

    /// Parse a `.GRP` representation produced by `serialize_grp`.
    pub fn parse_grp(text: &str, group_id: u32, z_order: u32) -> Result<Self, String> {
        let mut title = String::new();
        let mut grp_filename = String::new();
        let mut is_common = false;
        let mut rect = Rect::new(0, 0, 380, 220);
        let mut window_state = MdiWindowState::Normal;
        let mut items: Vec<ProgramItem> = Vec::new();
        let mut current_section = String::new();
        let mut current_item: Option<ProgramItem> = None;
        let mut next_item_id: u32 = 1;

        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                if let Some(it) = current_item.take() {
                    items.push(it);
                }
                current_section = line[1..line.len() - 1].to_string();
                if current_section.starts_with("Item") {
                    current_item = Some(ProgramItem::new(next_item_id, "", ""));
                    next_item_id += 1;
                }
                continue;
            }
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            let key = k.trim();
            let val = v.trim();
            if current_section == "Group" {
                match key {
                    "Title" => title = val.to_string(),
                    "File" => grp_filename = val.to_string(),
                    "Common" => is_common = val == "1",
                    "Rect" => {
                        let nums: Vec<i32> = val
                            .split(',')
                            .filter_map(|p| p.trim().parse::<i32>().ok())
                            .collect();
                        if nums.len() == 4 {
                            rect = Rect::new(nums[0], nums[1], nums[2], nums[3]);
                        }
                    }
                    "ShowCmd" => {
                        window_state = match val {
                            "2" => MdiWindowState::Minimized,
                            "3" => MdiWindowState::Maximized,
                            _ => MdiWindowState::Normal,
                        };
                    }
                    _ => {}
                }
            } else if let Some(ref mut it) = current_item {
                match key {
                    "Description" => it.description = val.to_string(),
                    "CommandLine" => it.command_line = val.to_string(),
                    "WorkingDir" => it.working_dir = val.to_string(),
                    "ShortcutKey" => {
                        if !val.is_empty() {
                            it.shortcut_key = Some(val.to_string());
                        }
                    }
                    "IconFile" => it.icon_file = val.to_string(),
                    "IconIndex" => {
                        if let Ok(idx) = val.parse::<u16>() {
                            it.icon_index = idx;
                        }
                    }
                    "RunMinimized" => it.run_minimized = val == "1",
                    "Pos" => {
                        let nums: Vec<i32> = val
                            .split(',')
                            .filter_map(|p| p.trim().parse::<i32>().ok())
                            .collect();
                        if nums.len() == 2 {
                            it.pos = Point::new(nums[0], nums[1]);
                        }
                    }
                    _ => {}
                }
            }
        }
        if let Some(it) = current_item.take() {
            items.push(it);
        }
        if title.is_empty() {
            return Err("missing Group Title in .GRP data".to_string());
        }
        let mut group = Self::new(group_id, &title, &grp_filename, rect, z_order);
        group.is_common = is_common;
        group.window_state = window_state;
        group.selected_item_id = items.first().map(|i| i.id);
        group.items = items;
        Ok(group)
    }
}

/// `[Restrictions]` section of `PROGMAN.INI`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProgmanRestrictions {
    pub no_run: bool,
    pub no_close: bool,
    pub no_save_settings: bool,
    pub no_file_menu: bool,
    /// 0 = full access, 1 = no group create/delete, 2 = no item create/delete,
    /// 3 = no command line edit, 4 = no properties edit.
    pub edit_level: u8,
}

/// Action returned when Program Manager executes a menu command or dialog commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProgmanAction {
    None,
    Launch {
        command_line: String,
        working_dir: String,
        run_minimized: bool,
    },
    OpenDialog(ProgmanDialog),
    ExitWindows {
        save_settings: bool,
    },
    Logoff,
    Shutdown,
    OpenHelp(HelpTopic),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HelpTopic {
    Contents,
    Search,
    HowToUseHelp,
    WindowsTutorial,
}

/// Active modal dialog in Program Manager.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProgmanDialog {
    /// `File -> New...` selector: Program Group or Program Item.
    NewObject {
        create_group: bool,
    },
    /// `New Program Group` / `Program Group Properties`.
    GroupProperties {
        editing_group_id: Option<u32>,
        description: String,
        group_file: String,
    },
    /// `New Program Item` / `Program Item Properties`.
    ItemProperties {
        group_id: u32,
        editing_item_id: Option<u32>,
        description: String,
        command_line: String,
        working_dir: String,
        shortcut_key: Option<String>,
        icon_file: String,
        icon_index: u16,
        run_minimized: bool,
    },
    /// `Move Program Item` (`F7`) or `Copy Program Item` (`F8`).
    MoveCopyItem {
        is_copy: bool,
        source_group_id: u32,
        item_id: u32,
        target_group_id: u32,
    },
    /// `Delete` confirmation prompt.
    ConfirmDelete {
        group_id: u32,
        item_id: Option<u32>,
        prompt: String,
    },
    /// `File -> Run...`.
    Run {
        command_line: String,
        run_minimized: bool,
    },
    /// `File -> Exit Windows...`.
    ExitWindows {
        prompt: String,
        save_settings_on_exit: bool,
    },
    /// `Help -> About Program Manager...`.
    About {
        title: String,
        version_line: String,
        copyright: String,
        mode_line: String,
    },
}

/// Complete `progman.exe` state machine.
#[derive(Debug, Clone)]
pub struct ProgramManager {
    pub edition: Win3xEdition,
    pub window_rect: Rect,
    pub client_rect: Rect,
    pub minimized: bool,
    pub auto_arrange: bool,
    pub minimize_on_use: bool,
    pub save_settings_on_exit: bool,
    pub restrictions: ProgmanRestrictions,
    pub groups: Vec<ProgramGroup>,
    pub active_group_id: Option<u32>,
    pub active_dialog: Option<ProgmanDialog>,
    next_group_id: u32,
    next_item_id: u32,
    next_z_order: u32,
}

impl ProgramManager {
    /// Create Program Manager with exact default groups and items for the given edition.
    pub fn new(edition: Win3xEdition) -> Self {
        let mut pm = Self {
            edition,
            window_rect: Rect::new(20, 20, 600, 420),
            client_rect: Rect::new(0, 0, 584, 360),
            minimized: false,
            auto_arrange: true,
            minimize_on_use: false,
            save_settings_on_exit: true,
            restrictions: ProgmanRestrictions::default(),
            groups: Vec::new(),
            active_group_id: None,
            active_dialog: None,
            next_group_id: 1,
            next_item_id: 1,
            next_z_order: 1,
        };
        pm.populate_default_groups();
        pm
    }

    fn populate_default_groups(&mut self) {
        // 1. Main (MAIN.GRP) - open by default in Windows 3.1
        let main_id = self.add_group_internal("Main", "MAIN.GRP", MdiWindowState::Normal);
        let main_items: &[(&str, &str)] = &[
            ("File Manager", "winfile.exe"),
            ("Control Panel", "control.exe"),
            ("Print Manager", "printman.exe"),
            ("Clipboard Viewer", "clipbrd.exe"),
            ("MS-DOS Prompt", "dosprmpt.pif"),
            ("Windows Setup", "setup.exe"),
            ("PIF Editor", "pifedit.exe"),
            ("Read Me", "readme.wri"),
        ];
        for &(desc, cmdline) in main_items {
            self.add_item(main_id, desc, cmdline);
        }

        // 2. Accessories (ACCESSOR.GRP)
        let acc_id =
            self.add_group_internal("Accessories", "ACCESSOR.GRP", MdiWindowState::Minimized);
        let acc_items: &[(&str, &str)] = &[
            ("Write", "write.exe"),
            ("Paintbrush", "pbrush.exe"),
            ("Terminal", "terminal.exe"),
            ("Notepad", "notepad.exe"),
            ("Recorder", "recorder.exe"),
            ("Cardfile", "cardfile.exe"),
            ("Calendar", "calendar.exe"),
            ("Calculator", "calc.exe"),
            ("Clock", "clock.exe"),
            ("Object Packager", "packager.exe"),
            ("Character Map", "charmap.exe"),
            ("Media Player", "mplayer.exe"),
            ("Sound Recorder", "soundrec.exe"),
        ];
        for &(desc, cmdline) in acc_items {
            self.add_item(acc_id, desc, cmdline);
        }

        // 3. Games (GAMES.GRP)
        let games_id = self.add_group_internal("Games", "GAMES.GRP", MdiWindowState::Minimized);
        self.add_item(games_id, "Solitaire", "sol.exe");
        if self.edition == Win3xEdition::Win30 {
            self.add_item(games_id, "Reversi", "reversi.exe");
        } else {
            self.add_item(games_id, "Minesweeper", "winmine.exe");
        }

        // 4. StartUp (STARTUP.GRP) - empty by default
        let _startup_id =
            self.add_group_internal("StartUp", "STARTUP.GRP", MdiWindowState::Minimized);

        // 5. Edition-specific extra default groups (still keeping Main, Accessories, Games, StartUp 1..4)
        if self.edition == Win3xEdition::Win311 {
            let net_id =
                self.add_group_internal("Network", "NETWORK.GRP", MdiWindowState::Minimized);
            self.add_item(net_id, "Network Setup", "netsetup.exe");
            self.add_item(net_id, "Mail", "msmail.exe");
            self.add_item(net_id, "Schedule+", "schdplus.exe");
        } else if self.edition.is_nt() {
            let admin_id = self.add_group_internal(
                "Administrative Tools",
                "ADMIN.GRP",
                MdiWindowState::Minimized,
            );
            self.add_item(admin_id, "User Manager", "musrmgr.exe");
            self.add_item(admin_id, "Disk Administrator", "windisk.exe");
            self.add_item(admin_id, "Performance Monitor", "perfmon.exe");
            self.add_item(admin_id, "Event Viewer", "eventvwr.exe");
        }

        self.active_group_id = Some(main_id);
        self.position_minimized_group_icons();
        for g in &mut self.groups {
            g.arrange_icons();
        }
    }

    fn add_group_internal(
        &mut self,
        title: &str,
        grp_filename: &str,
        state: MdiWindowState,
    ) -> u32 {
        let id = self.next_group_id;
        self.next_group_id += 1;
        let z = self.next_z_order;
        self.next_z_order += 1;
        let offset = ((self.groups.len() as i32) % 8) * 22;
        let rect = Rect::new(
            offset,
            offset,
            (self.client_rect.width * 3 / 4).max(260),
            (self.client_rect.height * 2 / 3).max(160),
        );
        let mut group = ProgramGroup::new(id, title, grp_filename, rect, z);
        group.window_state = state;
        self.groups.push(group);
        id
    }

    /// Create a new program group and activate it.
    pub fn create_group(&mut self, title: &str, grp_filename: Option<&str>) -> u32 {
        let file = match grp_filename {
            Some(f) if !f.trim().is_empty() => f.trim().to_uppercase(),
            _ => Self::default_grp_filename(title),
        };
        let id = self.add_group_internal(title, &file, MdiWindowState::Normal);
        self.activate_group(id);
        id
    }

    fn default_grp_filename(title: &str) -> String {
        let mut stem = String::new();
        for ch in title.chars() {
            if ch.is_ascii_alphanumeric() && stem.len() < 8 {
                stem.push(ch.to_ascii_uppercase());
            }
        }
        if stem.is_empty() {
            stem.push_str("GROUP");
        }
        format!("{}.GRP", stem)
    }

    /// Add a program item to the specified group.
    pub fn add_item(&mut self, group_id: u32, description: &str, command_line: &str) -> Option<u32> {
        let item_id = self.next_item_id;
        self.next_item_id += 1;
        let auto = self.auto_arrange;
        let group = self.groups.iter_mut().find(|g| g.id == group_id)?;
        let item = ProgramItem::new(item_id, description, command_line);
        group.items.push(item);
        if group.selected_item_id.is_none() {
            group.selected_item_id = Some(item_id);
        }
        if auto {
            group.arrange_icons();
        }
        Some(item_id)
    }

    /// Look up a group by title (case-insensitive).
    pub fn group_by_title(&self, title: &str) -> Option<&ProgramGroup> {
        self.groups
            .iter()
            .find(|g| g.title.eq_ignore_ascii_case(title))
    }

    /// Look up a group by ID.
    pub fn group(&self, group_id: u32) -> Option<&ProgramGroup> {
        self.groups.iter().find(|g| g.id == group_id)
    }

    /// Look up a mutable group by ID.
    pub fn group_mut(&mut self, group_id: u32) -> Option<&mut ProgramGroup> {
        self.groups.iter_mut().find(|g| g.id == group_id)
    }

    /// Currently active group.
    pub fn active_group(&self) -> Option<&ProgramGroup> {
        let id = self.active_group_id?;
        self.group(id)
    }

    /// Build the exact Program Manager menubar (`File`, `Options`, `Window`, `Help`).
    pub fn menubar(&self) -> MenuBar {
        let has_active_group = self.active_group().is_some();
        let active_is_open = self
            .active_group()
            .map(|g| g.window_state != MdiWindowState::Minimized)
            .unwrap_or(false);
        let has_selected_item = self
            .active_group()
            .and_then(|g| g.selected_item())
            .is_some();
        let can_edit_items = self.restrictions.edit_level < 2;
        let can_edit_props = self.restrictions.edit_level < 4;

        let mut file_items = vec![
            MenuItem::command(cmd::FILE_NEW, "&New...", None)
                .with_enabled(self.restrictions.edit_level < 2),
            MenuItem::command(cmd::FILE_OPEN, "&Open", Some("Enter"))
                .with_enabled(has_active_group),
            MenuItem::command(cmd::FILE_MOVE, "&Move...", Some("F7"))
                .with_enabled(active_is_open && has_selected_item && can_edit_items),
            MenuItem::command(cmd::FILE_COPY, "&Copy...", Some("F8"))
                .with_enabled(active_is_open && has_selected_item && can_edit_items),
            MenuItem::command(cmd::FILE_DELETE, "&Delete", Some("Del"))
                .with_enabled(has_active_group && can_edit_items),
            MenuItem::command(cmd::FILE_PROPERTIES, "&Properties...", Some("Alt+Enter"))
                .with_enabled(has_active_group && can_edit_props),
            MenuItem::separator(),
            MenuItem::command(cmd::FILE_RUN, "&Run...", None).with_enabled(!self.restrictions.no_run),
            MenuItem::separator(),
        ];

        if self.edition.is_nt() {
            file_items.push(
                MenuItem::command(cmd::FILE_LOGOFF, "&Logoff...", None)
                    .with_enabled(!self.restrictions.no_close),
            );
            file_items.push(
                MenuItem::command(cmd::FILE_SHUTDOWN, "Sh&utdown...", None)
                    .with_enabled(!self.restrictions.no_close),
            );
        } else {
            file_items.push(
                MenuItem::command(cmd::FILE_EXIT, "E&xit Windows...", None)
                    .with_enabled(!self.restrictions.no_close),
            );
        }

        let mut options_items = vec![
            MenuItem::command(cmd::OPT_AUTO_ARRANGE, "&Auto Arrange", None)
                .with_checked(self.auto_arrange),
            MenuItem::command(cmd::OPT_MINIMIZE_ON_USE, "&Minimize on Use", None)
                .with_checked(self.minimize_on_use),
            MenuItem::command(cmd::OPT_SAVE_SETTINGS_ON_EXIT, "&Save Settings on Exit", None)
                .with_checked(self.save_settings_on_exit)
                .with_enabled(!self.restrictions.no_save_settings),
        ];
        if self.edition.is_nt() {
            options_items.push(
                MenuItem::command(cmd::OPT_SAVE_SETTINGS_NOW, "Save Settings &Now", None)
                    .with_enabled(!self.restrictions.no_save_settings),
            );
        }

        let mut window_items = vec![
            MenuItem::command(cmd::WIN_CASCADE, "&Cascade", Some("Shift+F5")),
            MenuItem::command(cmd::WIN_TILE, "&Tile", Some("Shift+F4")),
            MenuItem::command(cmd::WIN_ARRANGE_ICONS, "&Arrange Icons", None),
        ];
        if !self.groups.is_empty() {
            window_items.push(MenuItem::separator());
            for (idx, group) in self.groups.iter().take(9).enumerate() {
                let num = idx + 1;
                let label = format!("&{} {}", num, group.title);
                let is_active = self.active_group_id == Some(group.id);
                window_items.push(
                    MenuItem::command(cmd::WIN_GROUP_BASE + idx as u16, &label, None)
                        .with_checked(is_active),
                );
            }
        }

        let mut help_items = vec![
            MenuItem::command(cmd::HELP_CONTENTS, "&Contents", None),
            MenuItem::command(cmd::HELP_SEARCH, "&Search for Help on...", None),
            MenuItem::command(cmd::HELP_HOW_TO_USE, "&How to Use Help", None),
        ];
        if self.edition.has_windows_tutorial() {
            help_items.push(MenuItem::command(
                cmd::HELP_TUTORIAL,
                "&Windows Tutorial",
                None,
            ));
        }
        help_items.push(MenuItem::separator());
        help_items.push(MenuItem::command(
            cmd::HELP_ABOUT,
            "&About Program Manager...",
            None,
        ));

        let mut menus = Vec::new();
        if !self.restrictions.no_file_menu {
            menus.push(Menu::new("&File", file_items));
        }
        menus.push(Menu::new("&Options", options_items));
        menus.push(Menu::new("&Window", window_items));
        menus.push(Menu::new("&Help", help_items));

        MenuBar { menus }
    }

    /// Execute a Program Manager menu command ID.
    pub fn execute_command(&mut self, command_id: u16) -> ProgmanAction {
        match command_id {
            cmd::FILE_NEW => {
                let dlg = ProgmanDialog::NewObject {
                    create_group: false,
                };
                self.active_dialog = Some(dlg.clone());
                ProgmanAction::OpenDialog(dlg)
            }
            cmd::FILE_OPEN => self.open_active_selection(),
            cmd::FILE_MOVE => self.begin_move_or_copy(false),
            cmd::FILE_COPY => self.begin_move_or_copy(true),
            cmd::FILE_DELETE => self.begin_delete(),
            cmd::FILE_PROPERTIES => self.begin_properties(),
            cmd::FILE_RUN => {
                if self.restrictions.no_run {
                    return ProgmanAction::None;
                }
                let dlg = ProgmanDialog::Run {
                    command_line: String::new(),
                    run_minimized: false,
                };
                self.active_dialog = Some(dlg.clone());
                ProgmanAction::OpenDialog(dlg)
            }
            cmd::FILE_EXIT => {
                if self.restrictions.no_close {
                    return ProgmanAction::None;
                }
                let dlg = ProgmanDialog::ExitWindows {
                    prompt: "This will end your Windows session.".to_string(),
                    save_settings_on_exit: self.save_settings_on_exit,
                };
                self.active_dialog = Some(dlg.clone());
                ProgmanAction::OpenDialog(dlg)
            }
            cmd::FILE_LOGOFF => {
                if self.restrictions.no_close {
                    ProgmanAction::None
                } else {
                    ProgmanAction::Logoff
                }
            }
            cmd::FILE_SHUTDOWN => {
                if self.restrictions.no_close {
                    ProgmanAction::None
                } else {
                    ProgmanAction::Shutdown
                }
            }
            cmd::OPT_AUTO_ARRANGE => {
                self.auto_arrange = !self.auto_arrange;
                if self.auto_arrange {
                    for g in &mut self.groups {
                        g.arrange_icons();
                    }
                }
                ProgmanAction::None
            }
            cmd::OPT_MINIMIZE_ON_USE => {
                self.minimize_on_use = !self.minimize_on_use;
                ProgmanAction::None
            }
            cmd::OPT_SAVE_SETTINGS_ON_EXIT => {
                if !self.restrictions.no_save_settings {
                    self.save_settings_on_exit = !self.save_settings_on_exit;
                }
                ProgmanAction::None
            }
            cmd::OPT_SAVE_SETTINGS_NOW => ProgmanAction::None,
            cmd::WIN_CASCADE => {
                self.cascade();
                ProgmanAction::None
            }
            cmd::WIN_TILE => {
                self.tile();
                ProgmanAction::None
            }
            cmd::WIN_ARRANGE_ICONS => {
                self.arrange_icons();
                ProgmanAction::None
            }
            id if (cmd::WIN_GROUP_BASE..cmd::WIN_GROUP_BASE + 9).contains(&id) => {
                let index = (id - cmd::WIN_GROUP_BASE) as usize;
                if let Some(group_id) = self.groups.get(index).map(|g| g.id) {
                    self.activate_group(group_id);
                    if self.group(group_id).map(|g| g.window_state)
                        == Some(MdiWindowState::Minimized)
                    {
                        self.restore_group(group_id);
                    }
                }
                ProgmanAction::None
            }
            cmd::HELP_CONTENTS => ProgmanAction::OpenHelp(HelpTopic::Contents),
            cmd::HELP_SEARCH => ProgmanAction::OpenHelp(HelpTopic::Search),
            cmd::HELP_HOW_TO_USE => ProgmanAction::OpenHelp(HelpTopic::HowToUseHelp),
            cmd::HELP_TUTORIAL => ProgmanAction::OpenHelp(HelpTopic::WindowsTutorial),
            cmd::HELP_ABOUT => {
                let dlg = ProgmanDialog::About {
                    title: "About Program Manager".to_string(),
                    version_line: self.edition.display_name().to_string(),
                    copyright: "Copyright (C) 1985-1994 Microsoft Corp.".to_string(),
                    mode_line: if self.edition.is_nt() {
                        "Windows NT 32-bit Mode".to_string()
                    } else {
                        "386 Enhanced Mode".to_string()
                    },
                };
                self.active_dialog = Some(dlg.clone());
                ProgmanAction::OpenDialog(dlg)
            }
            _ => ProgmanAction::None,
        }
    }

    /// Open either a minimized group window or the selected program item inside an open group.
    pub fn open_active_selection(&mut self) -> ProgmanAction {
        let Some(gid) = self.active_group_id else {
            return ProgmanAction::None;
        };
        let state = match self.group(gid) {
            Some(g) => g.window_state,
            None => return ProgmanAction::None,
        };
        if state == MdiWindowState::Minimized {
            self.restore_group(gid);
            return ProgmanAction::None;
        }
        let item_id = self.group(gid).and_then(|g| g.selected_item_id);
        match item_id {
            Some(iid) => self.open_item(gid, iid),
            None => ProgmanAction::None,
        }
    }

    /// Launch a specific program item by group and item ID.
    pub fn open_item(&mut self, group_id: u32, item_id: u32) -> ProgmanAction {
        let launch = {
            let Some(group) = self.group(group_id) else {
                return ProgmanAction::None;
            };
            let Some(item) = group.items.iter().find(|i| i.id == item_id) else {
                return ProgmanAction::None;
            };
            (
                item.command_line.clone(),
                item.working_dir.clone(),
                item.run_minimized,
            )
        };
        if self.minimize_on_use {
            self.minimized = true;
        }
        ProgmanAction::Launch {
            command_line: launch.0,
            working_dir: launch.1,
            run_minimized: launch.2,
        }
    }

    fn begin_move_or_copy(&mut self, is_copy: bool) -> ProgmanAction {
        let Some(src_gid) = self.active_group_id else {
            return ProgmanAction::None;
        };
        let Some(item_id) = self.group(src_gid).and_then(|g| g.selected_item_id) else {
            return ProgmanAction::None;
        };
        let target_gid = self
            .groups
            .iter()
            .find(|g| g.id != src_gid)
            .map(|g| g.id)
            .unwrap_or(src_gid);
        let dlg = ProgmanDialog::MoveCopyItem {
            is_copy,
            source_group_id: src_gid,
            item_id,
            target_group_id: target_gid,
        };
        self.active_dialog = Some(dlg.clone());
        ProgmanAction::OpenDialog(dlg)
    }

    fn begin_delete(&mut self) -> ProgmanAction {
        let Some(gid) = self.active_group_id else {
            return ProgmanAction::None;
        };
        let Some(group) = self.group(gid) else {
            return ProgmanAction::None;
        };
        let dlg = if group.window_state == MdiWindowState::Minimized {
            ProgmanDialog::ConfirmDelete {
                group_id: gid,
                item_id: None,
                prompt: format!("Are you sure you want to delete the group '{}'?", group.title),
            }
        } else if let Some(item) = group.selected_item() {
            ProgmanDialog::ConfirmDelete {
                group_id: gid,
                item_id: Some(item.id),
                prompt: format!(
                    "Are you sure you want to delete the item '{}'?",
                    item.description
                ),
            }
        } else {
            return ProgmanAction::None;
        };
        self.active_dialog = Some(dlg.clone());
        ProgmanAction::OpenDialog(dlg)
    }

    fn begin_properties(&mut self) -> ProgmanAction {
        let Some(gid) = self.active_group_id else {
            return ProgmanAction::None;
        };
        let Some(group) = self.group(gid) else {
            return ProgmanAction::None;
        };
        let dlg = if group.window_state == MdiWindowState::Minimized {
            ProgmanDialog::GroupProperties {
                editing_group_id: Some(gid),
                description: group.title.clone(),
                group_file: group.grp_filename.clone(),
            }
        } else if let Some(item) = group.selected_item() {
            ProgmanDialog::ItemProperties {
                group_id: gid,
                editing_item_id: Some(item.id),
                description: item.description.clone(),
                command_line: item.command_line.clone(),
                working_dir: item.working_dir.clone(),
                shortcut_key: item.shortcut_key.clone(),
                icon_file: item.icon_file.clone(),
                icon_index: item.icon_index,
                run_minimized: item.run_minimized,
            }
        } else {
            ProgmanDialog::GroupProperties {
                editing_group_id: Some(gid),
                description: group.title.clone(),
                group_file: group.grp_filename.clone(),
            }
        };
        self.active_dialog = Some(dlg.clone());
        ProgmanAction::OpenDialog(dlg)
    }

    /// Commit the currently open dialog with OK.
    pub fn confirm_dialog(&mut self) -> ProgmanAction {
        let Some(dlg) = self.active_dialog.take() else {
            return ProgmanAction::None;
        };
        match dlg {
            ProgmanDialog::NewObject { create_group } => {
                let next = if create_group {
                    ProgmanDialog::GroupProperties {
                        editing_group_id: None,
                        description: String::new(),
                        group_file: String::new(),
                    }
                } else {
                    let gid = self
                        .active_group_id
                        .or_else(|| self.groups.first().map(|g| g.id))
                        .unwrap_or(1);
                    ProgmanDialog::ItemProperties {
                        group_id: gid,
                        editing_item_id: None,
                        description: String::new(),
                        command_line: String::new(),
                        working_dir: String::new(),
                        shortcut_key: None,
                        icon_file: String::new(),
                        icon_index: 0,
                        run_minimized: false,
                    }
                };
                self.active_dialog = Some(next.clone());
                ProgmanAction::OpenDialog(next)
            }
            ProgmanDialog::GroupProperties {
                editing_group_id,
                description,
                group_file,
            } => {
                if description.trim().is_empty() {
                    return ProgmanAction::None;
                }
                if let Some(gid) = editing_group_id {
                    if let Some(g) = self.group_mut(gid) {
                        g.title = description;
                        if !group_file.trim().is_empty() {
                            g.grp_filename = group_file;
                        }
                    }
                } else {
                    let f = if group_file.trim().is_empty() {
                        None
                    } else {
                        Some(group_file.as_str())
                    };
                    self.create_group(&description, f);
                }
                ProgmanAction::None
            }
            ProgmanDialog::ItemProperties {
                group_id,
                editing_item_id,
                description,
                command_line,
                working_dir,
                shortcut_key,
                icon_file,
                icon_index,
                run_minimized,
            } => {
                if command_line.trim().is_empty() {
                    return ProgmanAction::None;
                }
                let final_desc = if description.trim().is_empty() {
                    command_line.clone()
                } else {
                    description
                };
                let final_icon = if icon_file.trim().is_empty() {
                    command_line.clone()
                } else {
                    icon_file
                };
                if let Some(iid) = editing_item_id {
                    if let Some(group) = self.group_mut(group_id) {
                        if let Some(it) = group.items.iter_mut().find(|i| i.id == iid) {
                            it.description = final_desc;
                            it.command_line = command_line;
                            it.working_dir = working_dir;
                            it.shortcut_key = shortcut_key;
                            it.icon_file = final_icon;
                            it.icon_index = icon_index;
                            it.run_minimized = run_minimized;
                        }
                    }
                } else if let Some(new_id) = self.add_item(group_id, &final_desc, &command_line) {
                    if let Some(group) = self.group_mut(group_id) {
                        if let Some(it) = group.items.iter_mut().find(|i| i.id == new_id) {
                            it.working_dir = working_dir;
                            it.shortcut_key = shortcut_key;
                            it.icon_file = final_icon;
                            it.icon_index = icon_index;
                            it.run_minimized = run_minimized;
                        }
                        group.selected_item_id = Some(new_id);
                    }
                }
                ProgmanAction::None
            }
            ProgmanDialog::MoveCopyItem {
                is_copy,
                source_group_id,
                item_id,
                target_group_id,
            } => {
                if is_copy {
                    self.copy_item(source_group_id, item_id, target_group_id);
                } else {
                    self.move_item(source_group_id, item_id, target_group_id);
                }
                ProgmanAction::None
            }
            ProgmanDialog::ConfirmDelete {
                group_id,
                item_id,
                ..
            } => {
                match item_id {
                    Some(iid) => {
                        self.delete_item(group_id, iid);
                    }
                    None => {
                        self.delete_group(group_id);
                    }
                }
                ProgmanAction::None
            }
            ProgmanDialog::Run {
                command_line,
                run_minimized,
            } => {
                if command_line.trim().is_empty() {
                    return ProgmanAction::None;
                }
                if self.minimize_on_use {
                    self.minimized = true;
                }
                ProgmanAction::Launch {
                    command_line,
                    working_dir: String::new(),
                    run_minimized,
                }
            }
            ProgmanDialog::ExitWindows {
                save_settings_on_exit,
                ..
            } => ProgmanAction::ExitWindows {
                save_settings: save_settings_on_exit,
            },
            ProgmanDialog::About { .. } => ProgmanAction::None,
        }
    }

    pub fn cancel_dialog(&mut self) {
        self.active_dialog = None;
    }

    /// Bring a group window to the front of the MDI z-order.
    pub fn activate_group(&mut self, group_id: u32) {
        let z = self.next_z_order;
        self.next_z_order += 1;
        if let Some(g) = self.group_mut(group_id) {
            g.z_order = z;
            self.active_group_id = Some(group_id);
        }
    }

    /// Restore a minimized or maximized group window to its normal rect.
    pub fn restore_group(&mut self, group_id: u32) {
        let auto = self.auto_arrange;
        if let Some(g) = self.group_mut(group_id) {
            g.window_state = MdiWindowState::Normal;
            g.rect = g.restored_rect;
            if auto {
                g.arrange_icons();
            }
        }
        self.activate_group(group_id);
    }

    /// Minimize a group window to an icon at the bottom of the MDI client area.
    pub fn minimize_group(&mut self, group_id: u32) {
        if let Some(g) = self.group_mut(group_id) {
            if g.window_state == MdiWindowState::Normal {
                g.restored_rect = g.rect;
            }
            g.window_state = MdiWindowState::Minimized;
        }
        self.position_minimized_group_icons();
    }

    /// Maximize a group window to fill the MDI client area.
    pub fn maximize_group(&mut self, group_id: u32) {
        let client = self.client_rect;
        let auto = self.auto_arrange;
        if let Some(g) = self.group_mut(group_id) {
            if g.window_state == MdiWindowState::Normal {
                g.restored_rect = g.rect;
            }
            g.window_state = MdiWindowState::Maximized;
            g.rect = client;
            if auto {
                g.arrange_icons();
            }
        }
        self.activate_group(group_id);
    }

    /// MDI `Window -> Cascade` (`Shift+F5`): arrange all non-minimized group windows
    /// in an overlapping diagonal staircase with 22px step.
    pub fn cascade(&mut self) {
        let open_ids: Vec<u32> = {
            let mut open: Vec<&ProgramGroup> = self
                .groups
                .iter()
                .filter(|g| g.window_state != MdiWindowState::Minimized)
                .collect();
            open.sort_by_key(|g| g.z_order);
            open.into_iter().map(|g| g.id).collect()
        };
        if open_ids.is_empty() {
            return;
        }
        let step_x = 22;
        let step_y = 22;
        let win_w = (self.client_rect.width * 3 / 4).max(200);
        let win_h = (self.client_rect.height * 7 / 10).max(140);
        let max_steps = ((self.client_rect.height - win_h) / step_y).max(1) as usize;
        let auto = self.auto_arrange;

        for (i, gid) in open_ids.iter().enumerate() {
            let slot = (i % max_steps) as i32;
            let rect = Rect::new(
                self.client_rect.x + slot * step_x,
                self.client_rect.y + slot * step_y,
                win_w,
                win_h,
            );
            let z = self.next_z_order;
            self.next_z_order += 1;
            if let Some(g) = self.group_mut(*gid) {
                g.window_state = MdiWindowState::Normal;
                g.rect = rect;
                g.restored_rect = rect;
                g.z_order = z;
                if auto {
                    g.arrange_icons();
                }
            }
        }
        self.active_group_id = open_ids.last().copied();
    }

    /// MDI `Window -> Tile` (`Shift+F4`): tile all non-minimized group windows
    /// cleanly across the MDI client area without overlap.
    pub fn tile(&mut self) {
        let open_ids: Vec<u32> = self
            .groups
            .iter()
            .filter(|g| g.window_state != MdiWindowState::Minimized)
            .map(|g| g.id)
            .collect();
        let count = open_ids.len();
        if count == 0 {
            return;
        }
        let has_minimized = self
            .groups
            .iter()
            .any(|g| g.window_state == MdiWindowState::Minimized);
        let avail_h = if has_minimized {
            (self.client_rect.height - 56).max(100)
        } else {
            self.client_rect.height
        };
        let avail_w = self.client_rect.width;

        let cols = (count as f64).sqrt().ceil() as usize;
        let base_rows = count / cols;
        let extra = count % cols;
        let col_w = avail_w / cols as i32;
        let auto = self.auto_arrange;

        let mut idx = 0usize;
        for col in 0..cols {
            let rows_in_col = base_rows + if col < extra { 1 } else { 0 };
            let x = self.client_rect.x + (col as i32) * col_w;
            let w = if col + 1 == cols {
                avail_w - (col as i32) * col_w
            } else {
                col_w
            };
            let row_h = avail_h / rows_in_col as i32;
            for row in 0..rows_in_col {
                let y = self.client_rect.y + (row as i32) * row_h;
                let h = if row + 1 == rows_in_col {
                    avail_h - (row as i32) * row_h
                } else {
                    row_h
                };
                let rect = Rect::new(x, y, w, h);
                if let Some(gid) = open_ids.get(idx).copied() {
                    if let Some(g) = self.group_mut(gid) {
                        g.window_state = MdiWindowState::Normal;
                        g.rect = rect;
                        g.restored_rect = rect;
                        if auto {
                            g.arrange_icons();
                        }
                    }
                }
                idx += 1;
            }
        }
    }

    /// `Window -> Arrange Icons`: arrange icons inside the active open group,
    /// or align minimized group icons along the bottom of the MDI client area.
    pub fn arrange_icons(&mut self) {
        if let Some(gid) = self.active_group_id {
            if let Some(g) = self.group_mut(gid) {
                if g.window_state != MdiWindowState::Minimized {
                    g.arrange_icons();
                    return;
                }
            }
        }
        self.position_minimized_group_icons();
    }

    fn position_minimized_group_icons(&mut self) {
        let icon_y = (self.client_rect.y + self.client_rect.height - 48).max(0);
        let mut col = 0i32;
        for g in &mut self.groups {
            if g.window_state == MdiWindowState::Minimized {
                g.minimized_pos = Point::new(
                    ICON_MARGIN_X + col * DEFAULT_ICON_SPACING_X,
                    icon_y,
                );
                col += 1;
            }
        }
    }

    /// Move an item from `from_group_id` to `to_group_id`.
    pub fn move_item(&mut self, from_group_id: u32, item_id: u32, to_group_id: u32) -> bool {
        if from_group_id == to_group_id {
            return false;
        }
        let auto = self.auto_arrange;
        let item = {
            let Some(src) = self.group_mut(from_group_id) else {
                return false;
            };
            let Some(pos) = src.items.iter().position(|i| i.id == item_id) else {
                return false;
            };
            let removed = src.items.remove(pos);
            if src.selected_item_id == Some(item_id) {
                src.selected_item_id = src.items.first().map(|i| i.id);
            }
            if auto {
                src.arrange_icons();
            }
            removed
        };
        let Some(dst) = self.group_mut(to_group_id) else {
            return false;
        };
        dst.selected_item_id = Some(item.id);
        dst.items.push(item);
        if auto {
            dst.arrange_icons();
        }
        true
    }

    /// Copy an item from `from_group_id` to `to_group_id`, assigning a fresh ID.
    pub fn copy_item(&mut self, from_group_id: u32, item_id: u32, to_group_id: u32) -> Option<u32> {
        let cloned = {
            let src = self.group(from_group_id)?;
            src.items.iter().find(|i| i.id == item_id)?.clone()
        };
        let new_id = self.next_item_id;
        self.next_item_id += 1;
        let mut copy = cloned;
        copy.id = new_id;
        let auto = self.auto_arrange;
        let dst = self.group_mut(to_group_id)?;
        dst.items.push(copy);
        dst.selected_item_id = Some(new_id);
        if auto {
            dst.arrange_icons();
        }
        Some(new_id)
    }

    /// Delete a program item from a group.
    pub fn delete_item(&mut self, group_id: u32, item_id: u32) -> bool {
        let auto = self.auto_arrange;
        let Some(group) = self.group_mut(group_id) else {
            return false;
        };
        let Some(idx) = group.items.iter().position(|i| i.id == item_id) else {
            return false;
        };
        group.items.remove(idx);
        if group.selected_item_id == Some(item_id) {
            group.selected_item_id = group.items.first().map(|i| i.id);
        }
        if auto {
            group.arrange_icons();
        }
        true
    }

    /// Delete an entire program group.
    pub fn delete_group(&mut self, group_id: u32) -> bool {
        let Some(idx) = self.groups.iter().position(|g| g.id == group_id) else {
            return false;
        };
        self.groups.remove(idx);
        if self.active_group_id == Some(group_id) {
            self.active_group_id = self.groups.first().map(|g| g.id);
        }
        self.position_minimized_group_icons();
        true
    }

    /// Serialize `PROGMAN.INI` (`[Settings]`, `[Groups]`, `[Restrictions]`).
    pub fn serialize_ini(&self) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "[Settings]");
        let _ = writeln!(
            out,
            "Window={} {} {} {} {}",
            self.window_rect.x,
            self.window_rect.y,
            self.window_rect.x + self.window_rect.width,
            self.window_rect.y + self.window_rect.height,
            if self.minimized { 2 } else { 1 }
        );
        let _ = writeln!(out, "SaveSettings={}", if self.save_settings_on_exit { 1 } else { 0 });
        let _ = writeln!(out, "MinOnRun={}", if self.minimize_on_use { 1 } else { 0 });
        let _ = writeln!(out, "AutoArrange={}", if self.auto_arrange { 1 } else { 0 });
        let order: Vec<String> = self.groups.iter().map(|g| g.id.to_string()).collect();
        let _ = writeln!(out, "Order= {}", order.join(" "));
        let _ = writeln!(out);
        let _ = writeln!(out, "[Groups]");
        for (i, g) in self.groups.iter().enumerate() {
            let _ = writeln!(out, "Group{}=C:\\WINDOWS\\{}", i + 1, g.grp_filename);
        }
        if self.restrictions != ProgmanRestrictions::default() {
            let _ = writeln!(out);
            let _ = writeln!(out, "[Restrictions]");
            let _ = writeln!(out, "NoRun={}", if self.restrictions.no_run { 1 } else { 0 });
            let _ = writeln!(out, "NoClose={}", if self.restrictions.no_close { 1 } else { 0 });
            let _ = writeln!(
                out,
                "NoSaveSettings={}",
                if self.restrictions.no_save_settings { 1 } else { 0 }
            );
            let _ = writeln!(
                out,
                "NoFileMenu={}",
                if self.restrictions.no_file_menu { 1 } else { 0 }
            );
            let _ = writeln!(out, "EditLevel={}", self.restrictions.edit_level);
        }
        out
    }

    /// Apply settings and restrictions from a `PROGMAN.INI` string.
    pub fn load_ini(&mut self, ini: &str) {
        let mut section = String::new();
        for raw_line in ini.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].to_ascii_lowercase();
                continue;
            }
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            match section.as_str() {
                "settings" => match key.as_str() {
                    "window" => {
                        let nums: Vec<i32> = val
                            .split_whitespace()
                            .filter_map(|p| p.parse::<i32>().ok())
                            .collect();
                        if nums.len() >= 4 {
                            self.window_rect = Rect::new(
                                nums[0],
                                nums[1],
                                (nums[2] - nums[0]).max(160),
                                (nums[3] - nums[1]).max(120),
                            );
                        }
                        if nums.len() >= 5 {
                            self.minimized = nums[4] == 2;
                        }
                    }
                    "savesettings" => self.save_settings_on_exit = val == "1",
                    "minonrun" => self.minimize_on_use = val == "1",
                    "autoarrange" => self.auto_arrange = val == "1",
                    _ => {}
                },
                "restrictions" => match key.as_str() {
                    "norun" => self.restrictions.no_run = val == "1",
                    "noclose" => self.restrictions.no_close = val == "1",
                    "nosavesettings" => self.restrictions.no_save_settings = val == "1",
                    "nofilemenu" => self.restrictions.no_file_menu = val == "1",
                    "editlevel" => {
                        if let Ok(lvl) = val.parse::<u8>() {
                            self.restrictions.edit_level = lvl.min(4);
                        }
                    }
                    _ => {}
                },
                _ => {}
            }
        }
    }
}
