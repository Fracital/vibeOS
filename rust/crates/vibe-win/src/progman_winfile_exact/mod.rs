//! 1:1 authentic Windows 3.0 / 3.1 / 3.11 / NT 3.1 / NT 3.51 shell applications:
//! - Program Manager (`progman.exe`)
//! - File Manager (`winfile.exe`)
//! - Control Panel (`control.exe`)
//!
//! Zero external dependencies, `#![forbid(unsafe_code)]`, native and
//! `wasm32-unknown-unknown` clean.

#![forbid(unsafe_code)]

pub mod control_panel;
pub mod progman;
pub mod winfile;

pub use control_panel::{
    AppletIcon, ColorScheme, ComPortSettings, ControlApplet, ControlPanel, ControlPanelAction,
    DateTimeSettings, DesktopSettings, DriversSettings, Enhanced386Settings, FontsSettings,
    InternationalSettings, KeyboardSettings, MouseSettings, PrintersSettings, Rgb, SoundSettings,
};
pub use progman::{
    HelpTopic, ProgmanAction, ProgmanDialog, ProgmanRestrictions, ProgramGroup, ProgramItem,
    ProgramManager,
};
pub use winfile::{
    ConfirmationSettings, DetailMode, DirNode, DirWindow, DosDateTime, DriveInfo, DriveType,
    FileAttributes, FileManager, FileTypeFilter, FsEntry, PaneMode, PartialDetailsFlags, SortOrder,
    TreeRow, WinfileAction, WinfileFont, format_dos_83, format_thousands, wildcard_match,
};

/// Historic Windows 3.x / NT 3.x editions that ship `progman.exe`, `winfile.exe`, and `control.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win3xEdition {
    Win30,
    Win31,
    Win311,
    Nt31,
    Nt351,
}

impl Win3xEdition {
    pub fn display_name(self) -> &'static str {
        match self {
            Self::Win30 => "Microsoft Windows 3.0",
            Self::Win31 => "Microsoft Windows 3.1",
            Self::Win311 => "Microsoft Windows for Workgroups 3.11",
            Self::Nt31 => "Microsoft Windows NT 3.1",
            Self::Nt351 => "Microsoft Windows NT 3.51",
        }
    }

    pub fn is_nt(self) -> bool {
        matches!(self, Self::Nt31 | Self::Nt351)
    }

    pub fn has_windows_tutorial(self) -> bool {
        matches!(self, Self::Win31 | Self::Win311)
    }

    pub fn supports_network_groups(self) -> bool {
        matches!(self, Self::Win311 | Self::Nt31 | Self::Nt351)
    }

    pub fn has_toolbar_winfile(self) -> bool {
        matches!(self, Self::Win311 | Self::Nt31 | Self::Nt351)
    }
}

/// 2D integer point in client coordinates.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// 2D integer rectangle in client coordinates.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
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
}

/// MDI child window state (`Normal`, `Minimized`, `Maximized`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MdiWindowState {
    Normal,
    Minimized,
    Maximized,
}

/// Kind of entry in a Win 3.1 pull-down menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuItemKind {
    Command,
    Separator,
}

/// A single menu item in a pull-down menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuItem {
    pub id: u16,
    pub label: String,
    pub shortcut: Option<String>,
    pub enabled: bool,
    pub checked: bool,
    pub kind: MenuItemKind,
}

impl MenuItem {
    pub fn command(id: u16, label: &str, shortcut: Option<&str>) -> Self {
        Self {
            id,
            label: label.to_string(),
            shortcut: shortcut.map(|s| s.to_string()),
            enabled: true,
            checked: false,
            kind: MenuItemKind::Command,
        }
    }

    pub fn separator() -> Self {
        Self {
            id: 0,
            label: String::new(),
            shortcut: None,
            enabled: false,
            checked: false,
            kind: MenuItemKind::Separator,
        }
    }

    pub fn with_enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    pub fn with_checked(mut self, checked: bool) -> Self {
        self.checked = checked;
        self
    }

    /// Return the label with `&` mnemonic markers stripped (e.g. `"&New..."` -> `"New..."`).
    pub fn plain_label(&self) -> String {
        strip_mnemonic(&self.label)
    }
}

/// A top-level pull-down menu on a window's menubar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Menu {
    pub label: String,
    pub items: Vec<MenuItem>,
}

impl Menu {
    pub fn new(label: &str, items: Vec<MenuItem>) -> Self {
        Self {
            label: label.to_string(),
            items,
        }
    }

    pub fn plain_label(&self) -> String {
        strip_mnemonic(&self.label)
    }

    /// Find an item in this menu by its command ID.
    pub fn find_by_id(&self, id: u16) -> Option<&MenuItem> {
        self.items
            .iter()
            .find(|it| it.kind == MenuItemKind::Command && it.id == id)
    }

    /// Find an item in this menu by its plain text label (case-insensitive).
    pub fn find_by_plain_label(&self, label: &str) -> Option<&MenuItem> {
        self.items
            .iter()
            .find(|it| it.kind == MenuItemKind::Command && it.plain_label().eq_ignore_ascii_case(label))
    }
}

/// A window's complete menubar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuBar {
    pub menus: Vec<Menu>,
}

impl MenuBar {
    /// Find a top-level menu by plain title (e.g. `"File"`, `"Options"`, `"Window"`, `"Help"`).
    pub fn menu(&self, title: &str) -> Option<&Menu> {
        self.menus
            .iter()
            .find(|m| m.plain_label().eq_ignore_ascii_case(title))
    }

    /// Find any menu item across all menus by command ID.
    pub fn find_item(&self, id: u16) -> Option<&MenuItem> {
        for m in &self.menus {
            if let Some(it) = m.find_by_id(id) {
                return Some(it);
            }
        }
        None
    }

    /// Return the plain titles of all top-level menus in order.
    pub fn top_level_titles(&self) -> Vec<String> {
        self.menus.iter().map(|m| m.plain_label()).collect()
    }
}

/// Strip Win32 `&` mnemonic prefixes while collapsing `&&` into `&`.
pub fn strip_mnemonic(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if chars.peek() == Some(&'&') {
                chars.next();
                out.push('&');
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Integrated Windows 3.x / NT 3.x shell suite combining Program Manager,
/// File Manager, and Control Panel.
#[derive(Debug, Clone)]
pub struct Win3xShellSuite {
    pub edition: Win3xEdition,
    pub progman: ProgramManager,
    pub winfile: FileManager,
    pub control_panel: ControlPanel,
    pub winfile_open: bool,
    pub control_panel_open: bool,
}

impl Win3xShellSuite {
    pub fn new(edition: Win3xEdition) -> Self {
        Self {
            edition,
            progman: ProgramManager::new(edition),
            winfile: FileManager::new(edition),
            control_panel: ControlPanel::new(edition),
            winfile_open: false,
            control_panel_open: false,
        }
    }

    /// Launch a command line originating from Program Manager (`winfile.exe`, `control.exe`, etc.).
    pub fn dispatch_launch(&mut self, command_line: &str) -> bool {
        let lower = command_line.trim().to_ascii_lowercase();
        if lower == "winfile.exe" || lower == "winfile" {
            self.winfile_open = true;
            true
        } else if lower == "control.exe" || lower == "control" {
            self.control_panel_open = true;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // =========================================================================
    // Program Manager tests
    // =========================================================================

    #[test]
    fn progman_exact_win31_menubar_and_shortcuts() {
        let mut pm = ProgramManager::new(Win3xEdition::Win31);
        pm.create_group("Applications", Some("APPS.GRP"));
        // Re-activate Main so checkmark is on `1 Main`
        let main_id = pm.group_by_title("Main").unwrap().id;
        pm.activate_group(main_id);

        let bar = pm.menubar();
        assert_eq!(
            bar.top_level_titles(),
            vec!["File", "Options", "Window", "Help"]
        );

        let file = bar.menu("File").unwrap();
        let file_labels: Vec<String> = file
            .items
            .iter()
            .map(|i| {
                if i.kind == MenuItemKind::Separator {
                    "---".to_string()
                } else {
                    i.plain_label()
                }
            })
            .collect();
        assert_eq!(
            file_labels,
            vec![
                "New...",
                "Open",
                "Move...",
                "Copy...",
                "Delete",
                "Properties...",
                "---",
                "Run...",
                "---",
                "Exit Windows..."
            ]
        );
        assert_eq!(
            file.find_by_id(progman::cmd::FILE_OPEN).unwrap().shortcut.as_deref(),
            Some("Enter")
        );
        assert_eq!(
            file.find_by_id(progman::cmd::FILE_MOVE).unwrap().shortcut.as_deref(),
            Some("F7")
        );
        assert_eq!(
            file.find_by_id(progman::cmd::FILE_COPY).unwrap().shortcut.as_deref(),
            Some("F8")
        );
        assert_eq!(
            file.find_by_id(progman::cmd::FILE_DELETE).unwrap().shortcut.as_deref(),
            Some("Del")
        );
        assert_eq!(
            file.find_by_id(progman::cmd::FILE_PROPERTIES)
                .unwrap()
                .shortcut
                .as_deref(),
            Some("Alt+Enter")
        );

        let options = bar.menu("Options").unwrap();
        let opt_labels: Vec<String> = options.items.iter().map(|i| i.plain_label()).collect();
        assert_eq!(
            opt_labels,
            vec!["Auto Arrange", "Minimize on Use", "Save Settings on Exit"]
        );
        assert!(options.find_by_id(progman::cmd::OPT_AUTO_ARRANGE).unwrap().checked);
        assert!(!options.find_by_id(progman::cmd::OPT_MINIMIZE_ON_USE).unwrap().checked);
        assert!(
            options
                .find_by_id(progman::cmd::OPT_SAVE_SETTINGS_ON_EXIT)
                .unwrap()
                .checked
        );

        let window = bar.menu("Window").unwrap();
        let win_labels: Vec<String> = window
            .items
            .iter()
            .map(|i| {
                if i.kind == MenuItemKind::Separator {
                    "---".to_string()
                } else {
                    i.plain_label()
                }
            })
            .collect();
        assert_eq!(
            win_labels,
            vec![
                "Cascade",
                "Tile",
                "Arrange Icons",
                "---",
                "1 Main",
                "2 Accessories",
                "3 Games",
                "4 StartUp",
                "5 Applications",
            ]
        );
        assert_eq!(
            window
                .find_by_id(progman::cmd::WIN_CASCADE)
                .unwrap()
                .shortcut
                .as_deref(),
            Some("Shift+F5")
        );
        assert_eq!(
            window
                .find_by_id(progman::cmd::WIN_TILE)
                .unwrap()
                .shortcut
                .as_deref(),
            Some("Shift+F4")
        );
        assert!(window.find_by_plain_label("1 Main").unwrap().checked);
        assert!(!window.find_by_plain_label("2 Accessories").unwrap().checked);

        let help = bar.menu("Help").unwrap();
        let help_labels: Vec<String> = help
            .items
            .iter()
            .map(|i| {
                if i.kind == MenuItemKind::Separator {
                    "---".to_string()
                } else {
                    i.plain_label()
                }
            })
            .collect();
        assert_eq!(
            help_labels,
            vec![
                "Contents",
                "Search for Help on...",
                "How to Use Help",
                "Windows Tutorial",
                "---",
                "About Program Manager..."
            ]
        );
    }

    #[test]
    fn progman_default_groups_and_items_exact() {
        let pm = ProgramManager::new(Win3xEdition::Win31);
        assert_eq!(pm.groups.len(), 4);

        let main = pm.group_by_title("Main").unwrap();
        let main_pairs: Vec<(&str, &str)> = main
            .items
            .iter()
            .map(|i| (i.description.as_str(), i.command_line.as_str()))
            .collect();
        assert_eq!(
            main_pairs,
            vec![
                ("File Manager", "winfile.exe"),
                ("Control Panel", "control.exe"),
                ("Print Manager", "printman.exe"),
                ("Clipboard Viewer", "clipbrd.exe"),
                ("MS-DOS Prompt", "dosprmpt.pif"),
                ("Windows Setup", "setup.exe"),
                ("PIF Editor", "pifedit.exe"),
                ("Read Me", "readme.wri"),
            ]
        );

        let acc = pm.group_by_title("Accessories").unwrap();
        let acc_pairs: Vec<(&str, &str)> = acc
            .items
            .iter()
            .map(|i| (i.description.as_str(), i.command_line.as_str()))
            .collect();
        assert_eq!(
            acc_pairs,
            vec![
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
            ]
        );

        let games = pm.group_by_title("Games").unwrap();
        let games_pairs: Vec<(&str, &str)> = games
            .items
            .iter()
            .map(|i| (i.description.as_str(), i.command_line.as_str()))
            .collect();
        assert_eq!(
            games_pairs,
            vec![("Solitaire", "sol.exe"), ("Minesweeper", "winmine.exe")]
        );

        let startup = pm.group_by_title("StartUp").unwrap();
        assert!(startup.items.is_empty());
    }

    #[test]
    fn progman_mdi_cascade_tile_minimize_maximize_and_arrange() {
        let mut pm = ProgramManager::new(Win3xEdition::Win31);
        let ids: Vec<u32> = pm.groups.iter().map(|g| g.id).collect();
        for &id in &ids {
            pm.restore_group(id);
        }

        // Cascade produces diagonal 22px staircase
        pm.execute_command(progman::cmd::WIN_CASCADE);
        let rects: Vec<Rect> = pm.groups.iter().map(|g| g.rect).collect();
        assert_eq!(rects[0].x, 0);
        assert_eq!(rects[0].y, 0);
        assert_eq!(rects[1].x, 22);
        assert_eq!(rects[1].y, 22);
        assert_eq!(rects[2].x, 44);
        assert_eq!(rects[2].y, 44);

        // Tile arranges all 4 open groups in a 2x2 grid covering the full client rect without overlap
        pm.execute_command(progman::cmd::WIN_TILE);
        let tiled: Vec<Rect> = pm.groups.iter().map(|g| g.rect).collect();
        for i in 0..tiled.len() {
            for j in (i + 1)..tiled.len() {
                let a = tiled[i];
                let b = tiled[j];
                let overlaps = a.x < b.right()
                    && a.right() > b.x
                    && a.y < b.bottom()
                    && a.bottom() > b.y;
                assert!(!overlaps, "tiled windows {:?} and {:?} must not overlap", a, b);
            }
        }
        let total_area: i32 = tiled.iter().map(|r| r.width * r.height).sum();
        assert_eq!(total_area, pm.client_rect.width * pm.client_rect.height);

        // Maximize & minimize transitions preserve restored_rect
        let saved = pm.group(ids[0]).unwrap().rect;
        pm.maximize_group(ids[0]);
        assert_eq!(pm.group(ids[0]).unwrap().window_state, MdiWindowState::Maximized);
        assert_eq!(pm.group(ids[0]).unwrap().rect, pm.client_rect);
        pm.minimize_group(ids[0]);
        assert_eq!(pm.group(ids[0]).unwrap().window_state, MdiWindowState::Minimized);
        pm.restore_group(ids[0]);
        assert_eq!(pm.group(ids[0]).unwrap().rect, saved);
    }

    #[test]
    fn progman_move_copy_delete_dialogs_and_ini_grp_persistence() {
        let mut pm = ProgramManager::new(Win3xEdition::Win31);
        let main_id = pm.group_by_title("Main").unwrap().id;
        let startup_id = pm.group_by_title("StartUp").unwrap().id;
        let notepad_src_id = pm.group_by_title("Accessories").unwrap().id;
        let notepad_item_id = pm
            .group(notepad_src_id)
            .unwrap()
            .items
            .iter()
            .find(|i| i.description == "Notepad")
            .unwrap()
            .id;

        // Copy Notepad into StartUp
        let copied_id = pm.copy_item(notepad_src_id, notepad_item_id, startup_id).unwrap();
        assert_eq!(pm.group(startup_id).unwrap().items.len(), 1);
        assert_eq!(pm.group(notepad_src_id).unwrap().items.len(), 13);

        // Move the copied item from StartUp to Main
        assert!(pm.move_item(startup_id, copied_id, main_id));
        assert!(pm.group(startup_id).unwrap().items.is_empty());
        assert_eq!(pm.group(main_id).unwrap().items.len(), 9);

        // Run dialog -> Launch with Minimize on Use
        pm.execute_command(progman::cmd::OPT_MINIMIZE_ON_USE);
        assert!(pm.minimize_on_use);
        let open_run = pm.execute_command(progman::cmd::FILE_RUN);
        assert!(matches!(open_run, ProgmanAction::OpenDialog(ProgmanDialog::Run { .. })));
        if let Some(ProgmanDialog::Run { ref mut command_line, .. }) = pm.active_dialog {
            *command_line = "calc.exe".to_string();
        }
        let launch = pm.confirm_dialog();
        assert_eq!(
            launch,
            ProgmanAction::Launch {
                command_line: "calc.exe".to_string(),
                working_dir: String::new(),
                run_minimized: false,
            }
        );
        assert!(pm.minimized);

        // Exit Windows confirmation dialog
        let exit_dlg = pm.execute_command(progman::cmd::FILE_EXIT);
        assert!(matches!(
            exit_dlg,
            ProgmanAction::OpenDialog(ProgmanDialog::ExitWindows { .. })
        ));
        assert_eq!(
            pm.confirm_dialog(),
            ProgmanAction::ExitWindows { save_settings: true }
        );

        // .GRP roundtrip
        let main_grp_text = pm.group(main_id).unwrap().serialize_grp();
        let parsed = ProgramGroup::parse_grp(&main_grp_text, 99, 1).unwrap();
        assert_eq!(parsed.title, "Main");
        assert_eq!(parsed.grp_filename, "MAIN.GRP");
        assert_eq!(parsed.items.len(), 9);

        // PROGMAN.INI roundtrip
        pm.restrictions.no_run = true;
        let ini = pm.serialize_ini();
        assert!(ini.contains("[Settings]"));
        assert!(ini.contains("Group1=C:\\WINDOWS\\MAIN.GRP"));
        assert!(ini.contains("[Restrictions]"));
        assert!(ini.contains("NoRun=1"));

        let mut pm2 = ProgramManager::new(Win3xEdition::Win31);
        pm2.load_ini(&ini);
        assert!(pm2.minimize_on_use);
        assert!(pm2.restrictions.no_run);
    }

    // =========================================================================
    // File Manager tests
    // =========================================================================

    #[test]
    fn winfile_exact_menubar_all_seven_menus() {
        let fm = FileManager::new(Win3xEdition::Win31);
        let bar = fm.menubar();
        assert_eq!(
            bar.top_level_titles(),
            vec!["File", "Disk", "Tree", "View", "Options", "Window", "Help"]
        );

        let file = bar.menu("File").unwrap();
        for expected in [
            "Open",
            "Move...",
            "Copy...",
            "Delete...",
            "Rename...",
            "Properties...",
            "Run...",
            "Print...",
            "Associate...",
            "Create Directory...",
            "Search...",
            "Select Files...",
            "Exit",
        ] {
            assert!(
                file.find_by_plain_label(expected).is_some(),
                "missing File menu item: {}",
                expected
            );
        }

        let disk = bar.menu("Disk").unwrap();
        for expected in [
            "Copy Disk...",
            "Label Disk...",
            "Format Disk...",
            "Make System Disk...",
            "Select Drive...",
        ] {
            assert!(
                disk.find_by_plain_label(expected).is_some(),
                "missing Disk menu item: {}",
                expected
            );
        }

        let tree = bar.menu("Tree").unwrap();
        for expected in [
            "Expand One Level",
            "Expand Branch",
            "Expand All",
            "Collapse Branch",
            "Indicate Expandable Branches",
        ] {
            assert!(
                tree.find_by_plain_label(expected).is_some(),
                "missing Tree menu item: {}",
                expected
            );
        }

        let view = bar.menu("View").unwrap();
        for expected in [
            "Tree and Directory",
            "Tree Only",
            "Directory Only",
            "Split",
            "Name",
            "All File Details",
            "Partial Details...",
            "Sort by Name",
            "Sort by Type",
            "Sort by Size",
            "Sort by Date",
            "By File Type...",
        ] {
            assert!(
                view.find_by_plain_label(expected).is_some(),
                "missing View menu item: {}",
                expected
            );
        }

        let opts = bar.menu("Options").unwrap();
        for expected in [
            "Confirmation...",
            "Font...",
            "Status Bar",
            "Minimize on Use",
            "Save Settings on Exit",
        ] {
            assert!(
                opts.find_by_plain_label(expected).is_some(),
                "missing Options menu item: {}",
                expected
            );
        }
    }

    #[test]
    fn winfile_tree_sort_filter_attributes_and_status_bar() {
        let mut fm = FileManager::new(Win3xEdition::Win31);
        assert_eq!(fm.drive_bar_letters(), vec!['A', 'C', 'D']);

        // Exact status bar formatting on C:
        let (left, right) = fm.status_bar_text();
        assert_eq!(left, "C: 482,304KB free, Total 524,288KB");
        assert!(right.starts_with("Total 14 file(s) ("));
        assert!(right.ends_with(" bytes)"));

        // Expand All exposes C:\WINDOWS\SYSTEM in the tree
        fm.execute_command(winfile::cmd::TREE_EXPAND_ALL);
        let rows = fm.visible_tree_rows();
        assert!(rows.iter().any(|r| r.path == "C:\\WINDOWS\\SYSTEM" && r.depth == 2));
        let win_row = rows.iter().find(|r| r.path == "C:\\WINDOWS").unwrap();
        assert_eq!(win_row.indicator, '-');

        // Collapse Branch on C:\WINDOWS hides SYSTEM
        fm.execute_command(winfile::cmd::TREE_COLLAPSE_BRANCH);
        let rows_after = fm.visible_tree_rows();
        assert!(!rows_after.iter().any(|r| r.path == "C:\\WINDOWS\\SYSTEM"));
        let win_row2 = rows_after.iter().find(|r| r.path == "C:\\WINDOWS").unwrap();
        assert_eq!(win_row2.indicator, '+');

        // Sort by Size places largest file first after directories
        fm.execute_command(winfile::cmd::VIEW_SORT_SIZE);
        let entries = fm.visible_entries();
        let files_only: Vec<&FsEntry> = entries.iter().filter(|e| !e.attrs.directory).collect();
        assert_eq!(files_only[0].name, "WRITE.EXE");
        assert!(files_only[0].size >= files_only[1].size);

        // Filter to *.INI only
        fm.active_window_mut().unwrap().filter.pattern = "*.INI".to_string();
        fm.active_window_mut().unwrap().filter.directories = false;
        let ini_files = fm.visible_entries();
        assert_eq!(ini_files.len(), 3);
        assert!(ini_files.iter().all(|f| f.extension() == "INI"));

        // Hidden/system files on C:\ root
        fm.navigate_to("C:\\");
        fm.active_window_mut().unwrap().filter = FileTypeFilter::default();
        let visible_without_hidden = fm.visible_entries();
        assert!(!visible_without_hidden.iter().any(|e| e.name == "IO.SYS"));
        fm.active_window_mut().unwrap().filter.show_hidden_system = true;
        let visible_with_hidden = fm.visible_entries();
        let io_sys = visible_with_hidden.iter().find(|e| e.name == "IO.SYS").unwrap();
        assert_eq!(io_sys.attrs.format_rhsa(), "RHSA".replace('A', " "));
        assert_eq!(format_dos_83("longfilename.text"), "LONGFILE.TEX");

        // Select files and verify status bar switches to Selected count
        let selected_count = fm.select_files_by_pattern("*.BAT");
        assert_eq!(selected_count, 1);
        let (_, right_sel) = fm.status_bar_text();
        assert_eq!(right_sel, "Selected 1 file(s) (312 bytes)");

        // Recursive search finds MAIN.CPL under C:\WINDOWS\SYSTEM
        let hits = fm.search_files("*.CPL", "C:\\", true);
        assert_eq!(hits, vec!["C:\\WINDOWS\\SYSTEM\\MAIN.CPL".to_string()]);
    }

    // =========================================================================
    // Control Panel tests
    // =========================================================================

    #[test]
    fn control_panel_exact_menus_12_icons_color_schemes_and_applets() {
        let mut cp = ControlPanel::new(Win3xEdition::Win31);

        // Exact 12 icons
        assert_eq!(cp.icons.len(), 12);
        let icon_names: Vec<&str> = cp.icons.iter().map(|i| i.label.as_str()).collect();
        assert_eq!(
            icon_names,
            vec![
                "Color",
                "Fonts",
                "Ports",
                "Mouse",
                "Desktop",
                "Keyboard",
                "Printers",
                "International",
                "Date/Time",
                "386 Enhanced",
                "Drivers",
                "Sound",
            ]
        );

        // Exact Settings + Help menus
        let bar = cp.menubar();
        assert_eq!(bar.top_level_titles(), vec!["Settings", "Help"]);
        let settings = bar.menu("Settings").unwrap();
        for name in &icon_names {
            assert!(
                settings.find_by_plain_label(name).is_some(),
                "missing Settings menu applet: {}",
                name
            );
        }
        assert!(settings.find_by_plain_label("Exit").is_some());

        // Open Color applet via menu command and switch to Hotdog Stand / Ocean / Fluorescent
        assert_eq!(
            cp.execute_command(control_panel::cmd::SET_COLOR),
            ControlPanelAction::OpenedApplet(ControlApplet::Color)
        );
        assert!(cp.select_color_scheme("Hotdog Stand"));
        assert_eq!(cp.active_color_scheme().window_bg, Rgb::new(255, 0, 0));
        assert_eq!(cp.active_color_scheme().desktop, Rgb::new(255, 255, 0));

        assert!(cp.select_color_scheme("Ocean"));
        assert_eq!(cp.active_color_scheme().desktop, Rgb::new(0, 128, 128));

        assert!(cp.select_color_scheme("Fluorescent"));
        assert_eq!(cp.active_color_scheme().menu_bar, Rgb::new(0, 255, 0));

        // Desktop, Mouse, Date/Time applet states + WIN.INI / CONTROL.INI output
        cp.apply_desktop_settings("CHITZ.BMP", "Boxes", true, 4);
        cp.apply_mouse_settings(6, 300, true, true);
        assert!(cp.date_time.set_date(1993, 5, 22));
        assert!(cp.date_time.set_time(14, 30, 0));
        assert!(!cp.date_time.set_time(25, 0, 0));

        let win_ini = cp.serialize_win_ini_sections();
        assert!(win_ini.contains("[colors]"));
        assert!(win_ini.contains("Wallpaper=CHITZ.BMP"));
        assert!(win_ini.contains("Pattern=Boxes"));
        assert!(win_ini.contains("GridGranularity=4"));
        assert!(win_ini.contains("DoubleClickSpeed=300"));
        assert!(win_ini.contains("SwapMouseButtons=1"));

        let control_ini = cp.serialize_control_ini();
        assert!(control_ini.contains("color schemes=Fluorescent"));
    }

    #[test]
    fn shell_suite_launches_winfile_and_control_from_progman() {
        let mut suite = Win3xShellSuite::new(Win3xEdition::Win31);
        let action = suite.progman.open_active_selection();
        if let ProgmanAction::Launch { command_line, .. } = action {
            assert_eq!(command_line, "winfile.exe");
            assert!(suite.dispatch_launch(&command_line));
            assert!(suite.winfile_open);
        } else {
            panic!("expected Launch action for File Manager in Main group");
        }
    }
}
