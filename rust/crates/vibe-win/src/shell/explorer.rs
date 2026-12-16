//! Multi-era Windows Explorer (`explorer.exe`) and Windows 3.1 Program Manager (`progman.exe`).
//!
//! Includes:
//! - Pre-indexed O(1) Start Menu tree cache across Win95 through Win11 with generation
//!   invalidation so opening Start requires zero tree construction.
//! - `Shell_TrayWnd` taskbar state with O(1) window button lookup, Quick Launch, pinned apps,
//!   notification tray icons, clock, and coordinate hit-testing.
//! - Desktop icon grid and Win 3.1 Program Manager group/item state.

use std::collections::HashMap;

use super::{FileAssocTable, ShellAction, ShellEra, ShellItem, ShellItemKind};

/// Axis-aligned integer rectangle in desktop pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x
            && py >= self.y
            && px < self.x + self.width as i32
            && py < self.y + self.height as i32
    }
}

/// Pre-indexed Start Menu tree for a single [`ShellEra`].
#[derive(Debug, Clone)]
pub struct StartMenuTree {
    pub era: ShellEra,
    pub generation: u64,
    pub layout_style: &'static str,
    pub pinned_items: Vec<ShellItem>,
    pub all_programs: Vec<ShellItem>,
    pub system_places: Vec<ShellItem>,
    pub footer_commands: Vec<ShellItem>,
    /// Flat O(1) lookup table from `ShellItem.id` to item.
    index_by_id: HashMap<String, ShellItem>,
}

impl StartMenuTree {
    /// O(1) lookup of any item in this Start Menu by its ID.
    pub fn get_item(&self, id: &str) -> Option<&ShellItem> {
        self.index_by_id.get(id)
    }

    pub fn total_indexed_items(&self) -> usize {
        self.index_by_id.len()
    }

    fn build_index(&mut self) {
        self.index_by_id.clear();
        let mut stack: Vec<ShellItem> = Vec::new();
        stack.extend(self.pinned_items.iter().cloned());
        stack.extend(self.all_programs.iter().cloned());
        stack.extend(self.system_places.iter().cloned());
        stack.extend(self.footer_commands.iter().cloned());
        while let Some(item) = stack.pop() {
            for child in &item.children {
                stack.push(child.clone());
            }
            if !item.id.is_empty() && item.kind != ShellItemKind::Separator {
                self.index_by_id.insert(item.id.clone(), item);
            }
        }
    }
}

/// Multi-era Start Menu cache with generation-counter invalidation.
///
/// All eras are pre-indexed at initialization so opening Start or switching eras is O(1).
#[derive(Debug, Clone)]
pub struct StartMenuCache {
    generation: u64,
    trees: HashMap<ShellEra, StartMenuTree>,
    custom_programs: Vec<ShellItem>,
}

impl Default for StartMenuCache {
    fn default() -> Self {
        Self::new()
    }
}

impl StartMenuCache {
    /// Build and pre-index Start Menu trees for every Windows era.
    pub fn new() -> Self {
        let mut cache = Self {
            generation: 1,
            trees: HashMap::with_capacity(ShellEra::ALL.len()),
            custom_programs: Vec::new(),
        };
        cache.rebuild_all();
        cache
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// Bump the generation counter and mark cached trees stale until refreshed.
    pub fn invalidate(&mut self) {
        self.generation = self.generation.wrapping_add(1);
    }

    /// Add a custom application shortcut to All Programs and invalidate the cache.
    pub fn add_custom_program(&mut self, item: ShellItem) {
        self.custom_programs.push(item);
        self.invalidate();
    }

    /// O(1) fetch of the cached Start Menu tree for `era`.
    /// Returns the existing tree immediately when its generation matches.
    pub fn get_or_build(&mut self, era: ShellEra) -> &StartMenuTree {
        let needs_rebuild = match self.trees.get(&era) {
            Some(tree) => tree.generation != self.generation,
            None => true,
        };
        if needs_rebuild {
            let tree = build_start_menu_tree(era, self.generation, &self.custom_programs);
            self.trees.insert(era, tree);
        }
        self.trees.get(&era).expect("tree just inserted")
    }

    /// Pure read-only O(1) lookup when the cache is already warm at the current generation.
    pub fn get_warm(&self, era: ShellEra) -> Option<&StartMenuTree> {
        self.trees
            .get(&era)
            .filter(|t| t.generation == self.generation)
    }

    /// Check whether `era` is warm at the current generation.
    pub fn is_warm(&self, era: ShellEra) -> bool {
        self.get_warm(era).is_some()
    }

    /// Eagerly rebuild all eras to the current generation.
    pub fn rebuild_all(&mut self) {
        for &era in ShellEra::ALL {
            let tree = build_start_menu_tree(era, self.generation, &self.custom_programs);
            self.trees.insert(era, tree);
        }
    }
}

fn build_accessories_folder() -> ShellItem {
    ShellItem::folder(
        "folder.accessories",
        "Accessories",
        "folder",
        vec![
            ShellItem::app("app.notepad", "Notepad", "accessories-text-editor", "notepad.exe"),
            ShellItem::app("app.wordpad", "WordPad", "x-office-document", "wordpad.exe"),
            ShellItem::app("app.mspaint", "Paint", "applications-graphics", "mspaint.exe"),
            ShellItem::app("app.calc", "Calculator", "accessories-calculator", "calc.exe"),
            ShellItem::app("app.cmd", "Command Prompt", "utilities-terminal", "cmd.exe"),
        ],
    )
}

fn build_system_tools_folder(era: ShellEra) -> ShellItem {
    let mut children = vec![
        ShellItem::app("app.regedit", "Registry Editor", "preferences-system", "regedit.exe"),
        ShellItem::app("app.taskmgr", "Task Manager", "utilities-system-monitor", "taskmgr.exe"),
    ];
    if era.rank() >= ShellEra::Win2k.rank() {
        children.push(ShellItem::app_with_args(
            "app.compmgmt",
            "Computer Management",
            "preferences-system",
            "mmc.exe",
            "compmgmt.msc",
        ));
        children.push(ShellItem::app_with_args(
            "app.services",
            "Services",
            "preferences-system",
            "mmc.exe",
            "services.msc",
        ));
        children.push(ShellItem::app_with_args(
            "app.eventvwr",
            "Event Viewer",
            "preferences-system",
            "mmc.exe",
            "eventvwr.msc",
        ));
        children.push(ShellItem::app_with_args(
            "app.devmgmt",
            "Device Manager",
            "preferences-system",
            "mmc.exe",
            "devmgmt.msc",
        ));
    }
    ShellItem::folder("folder.system_tools", "System Tools", "folder", children)
}

fn build_games_folder() -> ShellItem {
    ShellItem::folder(
        "folder.games",
        "Games",
        "applications-games",
        vec![
            ShellItem::app("app.sol", "Solitaire", "applications-games", "sol.exe"),
            ShellItem::app("app.winmine", "Minesweeper", "applications-games", "winmine.exe"),
            ShellItem::app("app.freecell", "FreeCell", "applications-games", "freecell.exe"),
        ],
    )
}

fn build_start_menu_tree(
    era: ShellEra,
    generation: u64,
    custom_programs: &[ShellItem],
) -> StartMenuTree {
    let mut all_programs = vec![
        build_accessories_folder(),
        build_system_tools_folder(era),
        build_games_folder(),
        ShellItem::folder("folder.startup", "StartUp", "folder", Vec::new()),
    ];
    all_programs.extend(custom_programs.iter().cloned());

    let (layout_style, pinned_items, system_places, footer_commands) = match era {
        ShellEra::Win31 => (
            "progman",
            vec![],
            vec![ShellItem::app(
                "sys.control",
                "Control Panel",
                "preferences-system",
                "control.exe",
            )],
            vec![ShellItem::system_cmd("sys.exit", "Exit Windows", "system-shutdown", "shutdown")],
        ),
        ShellEra::Win95 | ShellEra::Nt4 | ShellEra::Win98 | ShellEra::WinMe | ShellEra::Win2k => {
            let find_label = if era.rank() >= ShellEra::WinMe.rank() {
                "Search"
            } else {
                "Find"
            };
            (
                "classic-single",
                vec![ShellItem::pinned_app(
                    "app.iexplore",
                    "Internet Explorer",
                    "web-browser",
                    "iexplore.exe",
                )],
                vec![
                    ShellItem::folder(
                        "sys.settings",
                        "Settings",
                        "preferences-system",
                        vec![
                            ShellItem::app(
                                "sys.control",
                                "Control Panel",
                                "preferences-system",
                                "control.exe",
                            ),
                            ShellItem::app_with_args(
                                "sys.printers",
                                "Printers",
                                "printer",
                                "control.exe",
                                "printers",
                            ),
                        ],
                    ),
                    ShellItem::system_cmd("sys.search", find_label, "system-search", "search"),
                    ShellItem::system_cmd("sys.help", "Help", "help-browser", "help"),
                    ShellItem::system_cmd("sys.run", "Run...", "system-run", "run_dialog"),
                ],
                vec![
                    ShellItem::system_cmd("sys.logoff", "Log Off...", "system-log-out", "logoff"),
                    ShellItem::system_cmd("sys.shutdown", "Shut Down...", "system-shutdown", "shutdown"),
                ],
            )
        }
        ShellEra::WinXp => (
            "xp-luna-two-column",
            vec![
                ShellItem::pinned_app("app.iexplore", "Internet Explorer", "web-browser", "iexplore.exe"),
                ShellItem::pinned_app("app.cmd", "Command Prompt", "utilities-terminal", "cmd.exe"),
                ShellItem::pinned_app("app.notepad", "Notepad", "accessories-text-editor", "notepad.exe"),
            ],
            vec![
                ShellItem::app_with_args("sys.mydocs", "My Documents", "folder-documents", "explorer.exe", r"C:\Documents and Settings\Darcy Reed\My Documents"),
                ShellItem::app_with_args("sys.mycomputer", "My Computer", "computer", "explorer.exe", "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
                ShellItem::app("sys.control", "Control Panel", "preferences-system", "control.exe"),
                ShellItem::app_with_args("sys.printers", "Printers and Faxes", "printer", "control.exe", "printers"),
                ShellItem::system_cmd("sys.help", "Help and Support", "help-browser", "help"),
                ShellItem::system_cmd("sys.search", "Search", "system-search", "search"),
                ShellItem::system_cmd("sys.run", "Run...", "system-run", "run_dialog"),
            ],
            vec![
                ShellItem::system_cmd("sys.logoff", "Log Off", "system-log-out", "logoff"),
                ShellItem::system_cmd("sys.shutdown", "Turn Off Computer", "system-shutdown", "shutdown"),
            ],
        ),
        ShellEra::Win7 => (
            "win7-aero-two-column",
            vec![
                ShellItem::pinned_app("app.iexplore", "Internet Explorer", "web-browser", "iexplore.exe"),
                ShellItem::pinned_app("app.notepad", "Notepad", "accessories-text-editor", "notepad.exe"),
                ShellItem::pinned_app("app.cmd", "Command Prompt", "utilities-terminal", "cmd.exe"),
                ShellItem::pinned_app("app.calc", "Calculator", "accessories-calculator", "calc.exe"),
            ],
            vec![
                ShellItem::app_with_args("sys.documents", "Documents", "folder-documents", "explorer.exe", r"C:\Users\Darcy Reed\Documents"),
                ShellItem::app_with_args("sys.computer", "Computer", "computer", "explorer.exe", "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
                ShellItem::app("sys.control", "Control Panel", "preferences-system", "control.exe"),
                ShellItem::app_with_args("sys.devices", "Devices and Printers", "printer", "control.exe", "printers"),
                ShellItem::system_cmd("sys.help", "Help and Support", "help-browser", "help"),
            ],
            vec![
                ShellItem::system_cmd("sys.lock", "Lock", "system-lock-screen", "lock"),
                ShellItem::system_cmd("sys.shutdown", "Shut down", "system-shutdown", "shutdown"),
            ],
        ),
        ShellEra::Win81 => (
            "win81-metro-tiles",
            vec![
                ShellItem::pinned_app("app.desktop", "Desktop", "user-desktop", "explorer.exe"),
                ShellItem::pinned_app("app.iexplore", "Internet Explorer", "web-browser", "iexplore.exe"),
                ShellItem::pinned_app("app.cmd", "Command Prompt", "utilities-terminal", "cmd.exe"),
                ShellItem::pinned_app("sys.control", "Control Panel", "preferences-system", "control.exe"),
            ],
            vec![
                ShellItem::app_with_args("sys.thispc", "This PC", "computer", "explorer.exe", "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
                ShellItem::system_cmd("sys.search", "Search", "system-search", "search"),
            ],
            vec![ShellItem::system_cmd("sys.shutdown", "Power", "system-shutdown", "shutdown")],
        ),
        ShellEra::Win10 => (
            "win10-fluent-tiles",
            vec![
                ShellItem::pinned_app("app.edge", "Microsoft Edge", "web-browser", "msedge.exe"),
                ShellItem::pinned_app("app.explorer", "File Explorer", "system-file-manager", "explorer.exe"),
                ShellItem::pinned_app("app.cmd", "Command Prompt", "utilities-terminal", "cmd.exe"),
                ShellItem::pinned_app("app.notepad", "Notepad", "accessories-text-editor", "notepad.exe"),
                ShellItem::pinned_app("app.calc", "Calculator", "accessories-calculator", "calc.exe"),
            ],
            vec![
                ShellItem::app("sys.control", "Control Panel", "preferences-system", "control.exe"),
                ShellItem::app_with_args("sys.thispc", "This PC", "computer", "explorer.exe", "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
            ],
            vec![
                ShellItem::system_cmd("sys.lock", "Lock", "system-lock-screen", "lock"),
                ShellItem::system_cmd("sys.shutdown", "Power", "system-shutdown", "shutdown"),
            ],
        ),
        ShellEra::Win11 => (
            "win11-centered-grid",
            vec![
                ShellItem::pinned_app("app.edge", "Microsoft Edge", "web-browser", "msedge.exe"),
                ShellItem::pinned_app("app.explorer", "File Explorer", "system-file-manager", "explorer.exe"),
                ShellItem::pinned_app("app.cmd", "Terminal", "utilities-terminal", "cmd.exe"),
                ShellItem::pinned_app("app.notepad", "Notepad", "accessories-text-editor", "notepad.exe"),
                ShellItem::pinned_app("app.mspaint", "Paint", "applications-graphics", "mspaint.exe"),
                ShellItem::pinned_app("app.calc", "Calculator", "accessories-calculator", "calc.exe"),
            ],
            vec![
                ShellItem::app("sys.control", "Control Panel", "preferences-system", "control.exe"),
                ShellItem::app_with_args("sys.thispc", "This PC", "computer", "explorer.exe", "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}"),
            ],
            vec![
                ShellItem::system_cmd("sys.lock", "Lock", "system-lock-screen", "lock"),
                ShellItem::system_cmd("sys.shutdown", "Power", "system-shutdown", "shutdown"),
            ],
        ),
    };

    let mut tree = StartMenuTree {
        era,
        generation,
        layout_style,
        pinned_items,
        all_programs,
        system_places,
        footer_commands,
        index_by_id: HashMap::new(),
    };
    tree.build_index();
    tree
}

/// Pinned or Quick Launch shortcut on `Shell_TrayWnd`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarPinnedApp {
    pub id: String,
    pub label: String,
    pub icon: String,
    pub target: String,
    pub args: String,
    pub rect: Rect,
}

/// Taskbar button for an open top-level window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarWindowButton {
    pub hwnd: u64,
    pub title: String,
    pub icon: String,
    pub minimized: bool,
    pub active: bool,
    pub flashing: bool,
    pub rect: Rect,
}

/// Notification area (system tray) icon.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayIcon {
    pub id: String,
    pub tooltip: String,
    pub icon: String,
    pub rect: Rect,
}

/// Result of coordinate hit-testing against `Shell_TrayWnd`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskbarHit {
    StartButton,
    QuickLaunch(String),
    PinnedApp(String),
    WindowButton(u64),
    TrayIcon(String),
    Clock,
    EmptyBar,
    Outside,
}

/// `Shell_TrayWnd` taskbar state with O(1) window-button map and instant hit-testing.
#[derive(Debug, Clone)]
pub struct TaskbarState {
    pub era: ShellEra,
    pub screen_width: u32,
    pub screen_height: u32,
    pub height: u32,
    pub start_open: bool,
    pub start_button_rect: Rect,
    pub quick_launch: Vec<TaskbarPinnedApp>,
    pub pinned_apps: Vec<TaskbarPinnedApp>,
    window_buttons: HashMap<u64, TaskbarWindowButton>,
    window_order: Vec<u64>,
    pub active_hwnd: Option<u64>,
    pub tray_icons: Vec<TrayIcon>,
    pub clock_text: String,
    pub clock_rect: Rect,
}

impl TaskbarState {
    pub fn new(era: ShellEra, screen_width: u32, screen_height: u32) -> Self {
        let mut state = Self {
            era,
            screen_width,
            screen_height,
            height: era.taskbar_height(),
            start_open: false,
            start_button_rect: Rect::default(),
            quick_launch: Vec::new(),
            pinned_apps: Vec::new(),
            window_buttons: HashMap::new(),
            window_order: Vec::new(),
            active_hwnd: None,
            tray_icons: vec![
                TrayIcon {
                    id: "tray.network".to_string(),
                    tooltip: "Local Area Connection (100 Mbps)".to_string(),
                    icon: "network-wired".to_string(),
                    rect: Rect::default(),
                },
                TrayIcon {
                    id: "tray.volume".to_string(),
                    tooltip: "Volume".to_string(),
                    icon: "audio-volume-high".to_string(),
                    rect: Rect::default(),
                },
            ],
            clock_text: "12:00 PM".to_string(),
            clock_rect: Rect::default(),
        };
        state.seed_era_defaults();
        state.relayout();
        state
    }

    pub fn set_era(&mut self, era: ShellEra) {
        self.era = era;
        self.height = era.taskbar_height();
        self.start_open = false;
        self.seed_era_defaults();
        self.relayout();
    }

    pub fn resize(&mut self, screen_width: u32, screen_height: u32) {
        self.screen_width = screen_width;
        self.screen_height = screen_height;
        self.relayout();
    }

    fn seed_era_defaults(&mut self) {
        self.quick_launch.clear();
        self.pinned_apps.clear();
        if self.era.has_quick_launch() {
            self.quick_launch.push(TaskbarPinnedApp {
                id: "ql.desktop".to_string(),
                label: "Show Desktop".to_string(),
                icon: "user-desktop".to_string(),
                target: "explorer.exe".to_string(),
                args: "/showdesktop".to_string(),
                rect: Rect::default(),
            });
            self.quick_launch.push(TaskbarPinnedApp {
                id: "ql.iexplore".to_string(),
                label: "Launch Internet Explorer Browser".to_string(),
                icon: "web-browser".to_string(),
                target: "iexplore.exe".to_string(),
                args: String::new(),
                rect: Rect::default(),
            });
        } else if self.era.rank() >= ShellEra::Win7.rank() {
            self.pinned_apps.push(TaskbarPinnedApp {
                id: "pin.explorer".to_string(),
                label: "File Explorer".to_string(),
                icon: "system-file-manager".to_string(),
                target: "explorer.exe".to_string(),
                args: String::new(),
                rect: Rect::default(),
            });
            self.pinned_apps.push(TaskbarPinnedApp {
                id: "pin.cmd".to_string(),
                label: "Command Prompt".to_string(),
                icon: "utilities-terminal".to_string(),
                target: "cmd.exe".to_string(),
                args: String::new(),
                rect: Rect::default(),
            });
        }
    }

    pub fn toggle_start(&mut self) -> bool {
        self.start_open = !self.start_open;
        self.start_open
    }

    pub fn close_start(&mut self) {
        self.start_open = false;
    }

    /// Add or update a window button in O(1).
    pub fn add_window(&mut self, hwnd: u64, title: &str, icon: &str) {
        if let Some(existing) = self.window_buttons.get_mut(&hwnd) {
            existing.title = title.to_string();
            existing.icon = icon.to_string();
        } else {
            self.window_order.push(hwnd);
            self.window_buttons.insert(
                hwnd,
                TaskbarWindowButton {
                    hwnd,
                    title: title.to_string(),
                    icon: icon.to_string(),
                    minimized: false,
                    active: false,
                    flashing: false,
                    rect: Rect::default(),
                },
            );
        }
        self.set_active_window(Some(hwnd));
        self.relayout();
    }

    /// Remove a closed window from the taskbar.
    pub fn remove_window(&mut self, hwnd: u64) -> Option<TaskbarWindowButton> {
        let removed = self.window_buttons.remove(&hwnd);
        if removed.is_some() {
            self.window_order.retain(|&id| id != hwnd);
            if self.active_hwnd == Some(hwnd) {
                self.active_hwnd = self
                    .window_order
                    .iter()
                    .rev()
                    .copied()
                    .find(|id| self.window_buttons.get(id).is_some_and(|w| !w.minimized));
                if let Some(next) = self.active_hwnd {
                    if let Some(btn) = self.window_buttons.get_mut(&next) {
                        btn.active = true;
                    }
                }
            }
            self.relayout();
        }
        removed
    }

    /// O(1) lookup of a window button by HWND.
    pub fn get_window(&self, hwnd: u64) -> Option<&TaskbarWindowButton> {
        self.window_buttons.get(&hwnd)
    }

    pub fn window_count(&self) -> usize {
        self.window_buttons.len()
    }

    /// Set the active window in O(1).
    pub fn set_active_window(&mut self, hwnd: Option<u64>) {
        if let Some(prev) = self.active_hwnd {
            if let Some(btn) = self.window_buttons.get_mut(&prev) {
                btn.active = false;
            }
        }
        self.active_hwnd = hwnd;
        if let Some(id) = hwnd {
            if let Some(btn) = self.window_buttons.get_mut(&id) {
                btn.minimized = false;
                btn.active = true;
                btn.flashing = false;
            }
        }
    }

    /// Toggle minimize/restore for a taskbar window button in O(1).
    /// Returns the new `minimized` state, or `None` if `hwnd` is unknown.
    pub fn toggle_minimize_window(&mut self, hwnd: u64) -> Option<bool> {
        let was_active = self.active_hwnd == Some(hwnd);
        let is_minimized = self.window_buttons.get(&hwnd)?.minimized;
        if is_minimized || !was_active {
            self.set_active_window(Some(hwnd));
            Some(false)
        } else {
            if let Some(btn) = self.window_buttons.get_mut(&hwnd) {
                btn.minimized = true;
                btn.active = false;
            }
            self.active_hwnd = None;
            Some(true)
        }
    }

    pub fn bar_rect(&self) -> Rect {
        if self.height == 0 {
            return Rect::default();
        }
        Rect::new(
            0,
            self.screen_height.saturating_sub(self.height) as i32,
            self.screen_width,
            self.height,
        )
    }

    /// Recompute taskbar button and tray geometry.
    pub fn relayout(&mut self) {
        if self.height == 0 {
            self.start_button_rect = Rect::default();
            self.clock_rect = Rect::default();
            return;
        }
        let bar_y = self.screen_height.saturating_sub(self.height) as i32;
        let h = self.height;

        // Right-aligned clock and tray icons.
        let clock_w = 68u32;
        let clock_x = self.screen_width.saturating_sub(clock_w) as i32;
        self.clock_rect = Rect::new(clock_x, bar_y, clock_w, h);

        let tray_w = 22u32;
        let mut tray_right = clock_x;
        for icon in self.tray_icons.iter_mut().rev() {
            tray_right -= tray_w as i32;
            icon.rect = Rect::new(tray_right, bar_y, tray_w, h);
        }

        // Start button width depends on era (orb/icon vs classic "Start" text).
        let start_w = if self.era.has_start_orb() || self.era.rank() >= ShellEra::Win81.rank() {
            44u32
        } else {
            72u32
        };

        let pin_w = 36u32;
        let ql_w = 26u32;

        let mut cursor_x = if self.era.has_centered_taskbar() {
            let total_center_w = start_w
                + (self.pinned_apps.len() as u32) * pin_w
                + (self.window_order.len() as u32) * 44;
            ((self.screen_width.saturating_sub(total_center_w)) / 2) as i32
        } else {
            0
        };

        self.start_button_rect = Rect::new(cursor_x, bar_y, start_w, h);
        cursor_x += start_w as i32 + 4;

        for ql in &mut self.quick_launch {
            ql.rect = Rect::new(cursor_x, bar_y, ql_w, h);
            cursor_x += ql_w as i32 + 2;
        }

        for pin in &mut self.pinned_apps {
            pin.rect = Rect::new(cursor_x, bar_y, pin_w, h);
            cursor_x += pin_w as i32 + 2;
        }

        let avail = (tray_right - cursor_x - 4).max(0) as u32;
        let count = self.window_order.len() as u32;
        if count > 0 && avail > 0 {
            let max_btn_w = if self.era.has_centered_taskbar() {
                44
            } else {
                160
            };
            let btn_w = (avail / count).clamp(28, max_btn_w);
            for &hwnd in &self.window_order {
                if let Some(btn) = self.window_buttons.get_mut(&hwnd) {
                    btn.rect = Rect::new(cursor_x, bar_y, btn_w, h);
                    cursor_x += btn_w as i32 + 2;
                }
            }
        }
    }

    /// Hit-test a desktop pixel coordinate `(x, y)` against the taskbar.
    pub fn hit_test(&self, x: i32, y: i32) -> TaskbarHit {
        let bar = self.bar_rect();
        if !bar.contains(x, y) {
            return TaskbarHit::Outside;
        }
        if self.start_button_rect.contains(x, y) {
            return TaskbarHit::StartButton;
        }
        if self.clock_rect.contains(x, y) {
            return TaskbarHit::Clock;
        }
        for ql in &self.quick_launch {
            if ql.rect.contains(x, y) {
                return TaskbarHit::QuickLaunch(ql.id.clone());
            }
        }
        for pin in &self.pinned_apps {
            if pin.rect.contains(x, y) {
                return TaskbarHit::PinnedApp(pin.id.clone());
            }
        }
        for &hwnd in &self.window_order {
            if let Some(btn) = self.window_buttons.get(&hwnd) {
                if btn.rect.contains(x, y) {
                    return TaskbarHit::WindowButton(hwnd);
                }
            }
        }
        for icon in &self.tray_icons {
            if icon.rect.contains(x, y) {
                return TaskbarHit::TrayIcon(icon.id.clone());
            }
        }
        TaskbarHit::EmptyBar
    }
}

/// Icon placed on the Windows desktop grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopIcon {
    pub id: String,
    pub label: String,
    pub icon: String,
    pub target: String,
    pub args: String,
    pub col: u32,
    pub row: u32,
}

/// Desktop icon grid manager.
#[derive(Debug, Clone)]
pub struct DesktopGrid {
    pub cell_width: u32,
    pub cell_height: u32,
    pub icons: Vec<DesktopIcon>,
    pub selected_ids: Vec<String>,
}

impl DesktopGrid {
    pub fn for_era(era: ShellEra) -> Self {
        let computer_label = match era {
            ShellEra::Win7 => "Computer",
            ShellEra::Win81 | ShellEra::Win10 | ShellEra::Win11 => "This PC",
            _ => "My Computer",
        };
        let network_label = match era {
            ShellEra::Win95 | ShellEra::Nt4 | ShellEra::Win98 => "Network Neighborhood",
            ShellEra::WinMe | ShellEra::Win2k | ShellEra::WinXp => "My Network Places",
            _ => "Network",
        };
        let browser_label = if era.rank() >= ShellEra::Win10.rank() {
            ("Microsoft Edge", "msedge.exe")
        } else {
            ("Internet Explorer", "iexplore.exe")
        };

        let icons = vec![
            DesktopIcon {
                id: "desk.computer".to_string(),
                label: computer_label.to_string(),
                icon: "computer".to_string(),
                target: "explorer.exe".to_string(),
                args: "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}".to_string(),
                col: 0,
                row: 0,
            },
            DesktopIcon {
                id: "desk.documents".to_string(),
                label: if era.rank() >= ShellEra::Win7.rank() {
                    "Documents".to_string()
                } else {
                    "My Documents".to_string()
                },
                icon: "folder-documents".to_string(),
                target: "explorer.exe".to_string(),
                args: r"C:\Users\Darcy Reed\Documents".to_string(),
                col: 0,
                row: 1,
            },
            DesktopIcon {
                id: "desk.network".to_string(),
                label: network_label.to_string(),
                icon: "network-workgroup".to_string(),
                target: "explorer.exe".to_string(),
                args: "::{208D2C60-3AEA-1069-A2D7-08002B30309D}".to_string(),
                col: 0,
                row: 2,
            },
            DesktopIcon {
                id: "desk.recycle".to_string(),
                label: "Recycle Bin".to_string(),
                icon: "user-trash".to_string(),
                target: "explorer.exe".to_string(),
                args: "::{645FF040-5081-101B-9F08-00AA002F954E}".to_string(),
                col: 0,
                row: 3,
            },
            DesktopIcon {
                id: "desk.browser".to_string(),
                label: browser_label.0.to_string(),
                icon: "web-browser".to_string(),
                target: browser_label.1.to_string(),
                args: String::new(),
                col: 0,
                row: 4,
            },
        ];

        Self {
            cell_width: 75,
            cell_height: 75,
            icons,
            selected_ids: Vec::new(),
        }
    }

    pub fn icon_rect(&self, icon: &DesktopIcon) -> Rect {
        Rect::new(
            (icon.col * self.cell_width + 8) as i32,
            (icon.row * self.cell_height + 8) as i32,
            self.cell_width - 8,
            self.cell_height - 8,
        )
    }

    pub fn hit_test(&self, x: i32, y: i32) -> Option<&DesktopIcon> {
        self.icons.iter().find(|icon| self.icon_rect(icon).contains(x, y))
    }

    pub fn add_icon(&mut self, icon: DesktopIcon) {
        self.icons.push(icon);
    }

    pub fn select_only(&mut self, id: &str) {
        self.selected_ids.clear();
        if self.icons.iter().any(|i| i.id == id) {
            self.selected_ids.push(id.to_string());
        }
    }

    pub fn arrange_by_name(&mut self, max_rows: u32) {
        let rows = max_rows.max(1);
        self.icons
            .sort_by(|a, b| a.label.to_ascii_lowercase().cmp(&b.label.to_ascii_lowercase()));
        for (idx, icon) in self.icons.iter_mut().enumerate() {
            icon.col = (idx as u32) / rows;
            icon.row = (idx as u32) % rows;
        }
    }
}

/// Program item inside a Windows 3.1 Program Manager (`.GRP`) group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgmanItem {
    pub title: String,
    pub command: String,
    pub working_dir: String,
    pub icon: String,
}

/// Program group inside Windows 3.1 `progman.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgmanGroup {
    pub title: String,
    pub minimized: bool,
    pub items: Vec<ProgmanItem>,
}

/// Windows 3.1 Program Manager (`progman.exe`) group and item manager.
#[derive(Debug, Clone)]
pub struct ProgramManager {
    pub groups: Vec<ProgmanGroup>,
    pub active_group: Option<String>,
}

impl Default for ProgramManager {
    fn default() -> Self {
        Self::new_default()
    }
}

impl ProgramManager {
    pub fn new_default() -> Self {
        let groups = vec![
            ProgmanGroup {
                title: "Main".to_string(),
                minimized: false,
                items: vec![
                    ProgmanItem {
                        title: "File Manager".to_string(),
                        command: "winfile.exe".to_string(),
                        working_dir: r"C:\WINDOWS".to_string(),
                        icon: "system-file-manager".to_string(),
                    },
                    ProgmanItem {
                        title: "Control Panel".to_string(),
                        command: "control.exe".to_string(),
                        working_dir: r"C:\WINDOWS".to_string(),
                        icon: "preferences-system".to_string(),
                    },
                    ProgmanItem {
                        title: "MS-DOS Prompt".to_string(),
                        command: "command.com".to_string(),
                        working_dir: r"C:\".to_string(),
                        icon: "utilities-terminal".to_string(),
                    },
                ],
            },
            ProgmanGroup {
                title: "Accessories".to_string(),
                minimized: true,
                items: vec![
                    ProgmanItem {
                        title: "Write".to_string(),
                        command: "write.exe".to_string(),
                        working_dir: r"C:\WINDOWS".to_string(),
                        icon: "x-office-document".to_string(),
                    },
                    ProgmanItem {
                        title: "Paintbrush".to_string(),
                        command: "pbrush.exe".to_string(),
                        working_dir: r"C:\WINDOWS".to_string(),
                        icon: "applications-graphics".to_string(),
                    },
                    ProgmanItem {
                        title: "Notepad".to_string(),
                        command: "notepad.exe".to_string(),
                        working_dir: r"C:\WINDOWS".to_string(),
                        icon: "accessories-text-editor".to_string(),
                    },
                    ProgmanItem {
                        title: "Calculator".to_string(),
                        command: "calc.exe".to_string(),
                        working_dir: r"C:\WINDOWS".to_string(),
                        icon: "accessories-calculator".to_string(),
                    },
                ],
            },
            ProgmanGroup {
                title: "Games".to_string(),
                minimized: true,
                items: vec![
                    ProgmanItem {
                        title: "Solitaire".to_string(),
                        command: "sol.exe".to_string(),
                        working_dir: r"C:\WINDOWS".to_string(),
                        icon: "applications-games".to_string(),
                    },
                    ProgmanItem {
                        title: "Minesweeper".to_string(),
                        command: "winmine.exe".to_string(),
                        working_dir: r"C:\WINDOWS".to_string(),
                        icon: "applications-games".to_string(),
                    },
                ],
            },
            ProgmanGroup {
                title: "StartUp".to_string(),
                minimized: true,
                items: Vec::new(),
            },
        ];

        Self {
            groups,
            active_group: Some("Main".to_string()),
        }
    }

    pub fn find_group(&self, title: &str) -> Option<&ProgmanGroup> {
        self.groups
            .iter()
            .find(|g| g.title.eq_ignore_ascii_case(title))
    }

    pub fn create_group(&mut self, title: &str) -> bool {
        if self.find_group(title).is_some() {
            return false;
        }
        self.groups.push(ProgmanGroup {
            title: title.to_string(),
            minimized: false,
            items: Vec::new(),
        });
        self.active_group = Some(title.to_string());
        true
    }

    pub fn delete_group(&mut self, title: &str) -> bool {
        let before = self.groups.len();
        self.groups.retain(|g| !g.title.eq_ignore_ascii_case(title));
        self.groups.len() != before
    }

    pub fn add_item(&mut self, group_title: &str, item: ProgmanItem) -> bool {
        if let Some(group) = self
            .groups
            .iter_mut()
            .find(|g| g.title.eq_ignore_ascii_case(group_title))
        {
            group.items.push(item);
            true
        } else {
            false
        }
    }

    pub fn launch_item(&self, group_title: &str, item_title: &str) -> Option<ShellAction> {
        let group = self.find_group(group_title)?;
        let item = group
            .items
            .iter()
            .find(|i| i.title.eq_ignore_ascii_case(item_title))?;
        Some(ShellAction::LaunchExe {
            path: item.command.clone(),
            args: String::new(),
            working_dir: if item.working_dir.is_empty() {
                None
            } else {
                Some(item.working_dir.clone())
            },
        })
    }
}

/// Unified multi-era Windows Shell (`explorer.exe` + `progman.exe`).
#[derive(Debug, Clone)]
pub struct ExplorerShell {
    pub era: ShellEra,
    pub start_menu: StartMenuCache,
    pub taskbar: TaskbarState,
    pub desktop: DesktopGrid,
    pub progman: ProgramManager,
    pub file_assoc: FileAssocTable,
}

impl ExplorerShell {
    pub fn new(era: ShellEra, screen_width: u32, screen_height: u32) -> Self {
        Self {
            era,
            start_menu: StartMenuCache::new(),
            taskbar: TaskbarState::new(era, screen_width, screen_height),
            desktop: DesktopGrid::for_era(era),
            progman: ProgramManager::new_default(),
            file_assoc: FileAssocTable::new_default(),
        }
    }

    pub fn set_era(&mut self, era: ShellEra) {
        self.era = era;
        self.taskbar.set_era(era);
        self.desktop = DesktopGrid::for_era(era);
    }

    /// Open or fetch the Start Menu tree for the active era in O(1) when warm.
    pub fn open_start_menu(&mut self) -> &StartMenuTree {
        self.taskbar.start_open = true;
        self.start_menu.get_or_build(self.era)
    }

    /// Dispatch a `ShellExecute` verb against the shell's file association table.
    pub fn shell_execute(&self, target: &str, verb: &str, params: &str) -> Option<ShellAction> {
        self.file_assoc.resolve_shell_execute(target, verb, params)
    }

    /// Activate a Start Menu item by ID in O(1) and resolve its [`ShellAction`].
    pub fn activate_start_item(&mut self, item_id: &str) -> Option<ShellAction> {
        let item = self.start_menu.get_or_build(self.era).get_item(item_id)?.clone();
        self.taskbar.close_start();
        match item.kind {
            ShellItemKind::SystemCommand => Some(ShellAction::SystemCommand {
                command: item.target,
            }),
            ShellItemKind::Application | ShellItemKind::ControlPanel | ShellItemKind::Document => {
                self.shell_execute(&item.target, "open", &item.args)
                    .or_else(|| {
                        Some(ShellAction::LaunchExe {
                            path: item.target,
                            args: item.args,
                            working_dir: None,
                        })
                    })
            }
            ShellItemKind::Folder | ShellItemKind::Separator => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_menu_cache_preindexed_across_all_eras_and_generation_invalidation() {
        let mut cache = StartMenuCache::new();
        assert_eq!(cache.generation(), 1);
        for &era in ShellEra::ALL {
            assert!(cache.is_warm(era), "era {:?} should be pre-indexed", era);
            let tree = cache.get_warm(era).unwrap();
            assert!(tree.get_item("sys.control").is_some());
        }

        // Verify era-specific layout styles.
        assert_eq!(cache.get_warm(ShellEra::Win95).unwrap().layout_style, "classic-single");
        assert_eq!(cache.get_warm(ShellEra::WinXp).unwrap().layout_style, "xp-luna-two-column");
        assert_eq!(cache.get_warm(ShellEra::Win7).unwrap().layout_style, "win7-aero-two-column");
        assert_eq!(cache.get_warm(ShellEra::Win11).unwrap().layout_style, "win11-centered-grid");

        // Adding a custom app bumps generation and rebuilds cleanly on next access.
        cache.add_custom_program(ShellItem::app(
            "app.custom",
            "Custom App",
            "application-x-executable",
            "custom.exe",
        ));
        assert_eq!(cache.generation(), 2);
        assert!(!cache.is_warm(ShellEra::WinXp));
        let xp = cache.get_or_build(ShellEra::WinXp);
        assert_eq!(xp.generation, 2);
        assert!(xp.get_item("app.custom").is_some());
        assert!(cache.is_warm(ShellEra::WinXp));
    }

    #[test]
    fn taskbar_window_buttons_and_hit_testing() {
        let mut tb = TaskbarState::new(ShellEra::WinXp, 1024, 768);
        assert_eq!(tb.height, 30);
        assert_eq!(tb.hit_test(10, 750), TaskbarHit::StartButton);
        assert_eq!(tb.hit_test(1000, 750), TaskbarHit::Clock);
        assert_eq!(tb.hit_test(10, 100), TaskbarHit::Outside);

        assert!(tb.toggle_start());
        assert!(!tb.toggle_start());

        tb.add_window(100, "Notepad", "accessories-text-editor");
        tb.add_window(200, "Command Prompt", "utilities-terminal");
        assert_eq!(tb.window_count(), 2);
        assert_eq!(tb.active_hwnd, Some(200));

        // Hit-test the second window button.
        let rect200 = tb.get_window(200).unwrap().rect;
        assert_eq!(
            tb.hit_test(rect200.x + 5, rect200.y + 5),
            TaskbarHit::WindowButton(200)
        );

        // Toggle minimize on active window.
        assert_eq!(tb.toggle_minimize_window(200), Some(true));
        assert!(tb.get_window(200).unwrap().minimized);
        // Toggle again restores and activates.
        assert_eq!(tb.toggle_minimize_window(200), Some(false));
        assert_eq!(tb.active_hwnd, Some(200));

        // Removing active window activates previous non-minimized window.
        tb.remove_window(200);
        assert_eq!(tb.active_hwnd, Some(100));
    }

    #[test]
    fn desktop_grid_and_progman() {
        let mut grid = DesktopGrid::for_era(ShellEra::Win11);
        assert_eq!(grid.icons[0].label, "This PC");
        let first_rect = grid.icon_rect(&grid.icons[0]);
        assert_eq!(
            grid.hit_test(first_rect.x + 10, first_rect.y + 10).map(|i| i.id.as_str()),
            Some("desk.computer")
        );
        grid.arrange_by_name(3);
        assert_eq!(grid.icons[0].label, "Documents");

        let mut pm = ProgramManager::new_default();
        assert!(pm.find_group("Main").is_some());
        assert!(pm.create_group("Borland"));
        assert!(pm.add_item(
            "Borland",
            ProgmanItem {
                title: "Turbo C++".to_string(),
                command: "tcw.exe".to_string(),
                working_dir: r"C:\TCWIN".to_string(),
                icon: "applications-development".to_string(),
            }
        ));
        assert_eq!(
            pm.launch_item("Borland", "Turbo C++"),
            Some(ShellAction::LaunchExe {
                path: "tcw.exe".to_string(),
                args: String::new(),
                working_dir: Some(r"C:\TCWIN".to_string()),
            })
        );
    }

    #[test]
    fn explorer_shell_end_to_end() {
        let mut shell = ExplorerShell::new(ShellEra::Win7, 1280, 720);
        let tree = shell.open_start_menu();
        assert_eq!(tree.era, ShellEra::Win7);
        assert!(shell.taskbar.start_open);

        let action = shell.activate_start_item("app.cmd");
        assert!(!shell.taskbar.start_open);
        assert_eq!(
            action,
            Some(ShellAction::LaunchExe {
                path: "cmd.exe".to_string(),
                args: String::new(),
                working_dir: None,
            })
        );

        let mmc_action = shell.activate_start_item("app.services");
        assert_eq!(
            mmc_action,
            Some(ShellAction::LaunchExe {
                path: "mmc.exe".to_string(),
                args: "services.msc".to_string(),
                working_dir: None,
            })
        );
    }
}
