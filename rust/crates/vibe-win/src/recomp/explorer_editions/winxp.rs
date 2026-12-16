//! Windows XP (NT 5.1, Build 2600) `explorer.exe` (`shell32.dll` + `browseui.dll`).
//!
//! Direct 1:1 Rust port of `c_ref/explorer_winxp.c`:
//! - Menu bar: `File`, `Edit`, `View`, `Favorites`, `Tools`, `Help`
//! - Standard Buttons toolbar: `Back`, `Forward`, `Up`, `Search`, `Folders`, `Views`
//! - Address bar with editable path and green `Go` button
//! - Blue Luna left `Common Tasks` accordion (`File and Folder Tasks`, `Other Places`, `Details`),
//!   swappable with `Folders` tree or `Search` companion pane
//! - `My Computer` showing `Local Disk (C:)` only (zero fake `D:` drive)
//! - `Details`, `Tiles`, `Icons`, `List`, and `Thumbnails` view modes
//! - Sortable and resizable Details columns (`Name`, `Size`, `Type`, `Date Modified`)

#![forbid(unsafe_code)]

use crate::full_app_catalog::{
    self, AppMenuGroup, FullCatalogEntry,
};

pub const WINXP_EDITION_ID: u32 = 6;
pub const WINXP_EXP_MENUBAR_H: i32 = 20;
pub const WINXP_EXP_TOOLBAR_H: i32 = 34;
pub const WINXP_EXP_ADDRESSBAR_H: i32 = 24;
pub const WINXP_EXP_STATUSBAR_H: i32 = 20;
pub const WINXP_EXP_TASK_PANE_W: i32 = 192;
pub const WINXP_EXP_HEADER_H: i32 = 20;
pub const WINXP_EXP_ROW_H: i32 = 19;

pub const WINXP_MENU_ITEMS: [&str; 6] = ["File", "Edit", "View", "Favorites", "Tools", "Help"];
pub const WINXP_TOOLBAR_BUTTONS: [&str; 6] =
    ["Back", "Forward", "Up", "Search", "Folders", "Views"];
pub const WINXP_COMMON_TASK_CARDS: [&str; 3] =
    ["File and Folder Tasks", "Other Places", "Details"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WinXpExpRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl WinXpExpRect {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum WinXpExplorerViewMode {
    #[default]
    Details,
    Tiles,
    Icons,
    List,
    Thumbnails,
}

impl WinXpExplorerViewMode {
    pub const ALL: [Self; 5] = [
        Self::Details,
        Self::Tiles,
        Self::Icons,
        Self::List,
        Self::Thumbnails,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Details => "Details",
            Self::Tiles => "Tiles",
            Self::Icons => "Icons",
            Self::List => "List",
            Self::Thumbnails => "Thumbnails",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Details => Self::Tiles,
            Self::Tiles => Self::Icons,
            Self::Icons => Self::List,
            Self::List => Self::Thumbnails,
            Self::Thumbnails => Self::Details,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum WinXpExplorerSortColumn {
    #[default]
    Name,
    Size,
    Type,
    DateModified,
}

impl WinXpExplorerSortColumn {
    pub const ALL: [Self; 4] = [Self::Name, Self::Size, Self::Type, Self::DateModified];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Name => "Name",
            Self::Size => "Size",
            Self::Type => "Type",
            Self::DateModified => "Date Modified",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WinXpLeftPaneMode {
    #[default]
    CommonTasks,
    FoldersTree,
    SearchCompanion,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinXpTaskCard {
    FileAndFolderTasks,
    OtherPlaces,
    Details,
}

/// Authentic Windows XP Luna Explorer chrome metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinXpExpMetrics {
    pub menubar_height: i32,
    pub toolbar_height: i32,
    pub addressbar_height: i32,
    pub statusbar_height: i32,
    pub left_pane_width: i32,
    pub has_ribbon: bool,
    pub has_tabs: bool,
    pub has_luna_common_tasks: bool,
    pub has_address_go_button: bool,
    pub task_pane_top_rgba: [u8; 4],
    pub task_pane_bottom_rgba: [u8; 4],
    pub card_header_rgba: [u8; 4],
    pub card_body_rgba: [u8; 4],
}

impl WinXpExpMetrics {
    pub const fn authentic() -> Self {
        Self {
            menubar_height: WINXP_EXP_MENUBAR_H,
            toolbar_height: WINXP_EXP_TOOLBAR_H,
            addressbar_height: WINXP_EXP_ADDRESSBAR_H,
            statusbar_height: WINXP_EXP_STATUSBAR_H,
            left_pane_width: WINXP_EXP_TASK_PANE_W,
            has_ribbon: false,
            has_tabs: false,
            has_luna_common_tasks: true,
            has_address_go_button: true,
            task_pane_top_rgba: [0x7B, 0xA2, 0xE7, 0xFF],
            task_pane_bottom_rgba: [0x63, 0x75, 0xD6, 0xFF],
            card_header_rgba: [0xFF, 0xFF, 0xFF, 0xFF],
            card_body_rgba: [0xD6, 0xDF, 0xF7, 0xFF],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinXpFsEntry {
    pub name: String,
    pub path: String,
    pub entry_type: String,
    pub size_bytes: u64,
    pub modified_epoch: u64,
    pub is_folder: bool,
    pub is_drive: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinXpExplorerLayout {
    pub width: i32,
    pub height: i32,
    pub menubar: WinXpExpRect,
    pub toolbar: WinXpExpRect,
    pub addressbar: WinXpExpRect,
    pub go_button: WinXpExpRect,
    pub left_pane: WinXpExpRect,
    pub list_view: WinXpExpRect,
    pub status_bar: WinXpExpRect,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinXpDesktopIcon {
    pub id: String,
    pub label: String,
    pub exe_name: String,
    pub icon_slug: String,
    pub is_shell_special: bool,
    pub catalog_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinXpStartMenuEntry {
    pub id: String,
    pub display_name: String,
    pub exe_name: String,
    pub icon_slug: String,
    pub group: AppMenuGroup,
    pub is_pinned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinXpStartMenuGroup {
    pub group: AppMenuGroup,
    pub label: String,
    pub folder_id: String,
    pub entries: Vec<WinXpStartMenuEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinXpStartMenu {
    pub pinned_items: Vec<WinXpStartMenuEntry>,
    pub all_programs: Vec<WinXpStartMenuGroup>,
    pub total_apps: usize,
}

impl WinXpStartMenu {
    pub fn all_program_entries(&self) -> Vec<&WinXpStartMenuEntry> {
        self.all_programs
            .iter()
            .flat_map(|g| g.entries.iter())
            .collect()
    }

    pub fn find_app(&self, query: &str) -> Option<&WinXpStartMenuEntry> {
        let q = query.trim().to_ascii_lowercase();
        if q.is_empty() {
            return None;
        }
        self.all_programs.iter().flat_map(|g| g.entries.iter()).find(|e| {
            e.id.eq_ignore_ascii_case(&q)
                || e.display_name.eq_ignore_ascii_case(&q)
                || e.exe_name.eq_ignore_ascii_case(&q)
        })
    }
}

fn catalog_to_winxp_start_entry(entry: FullCatalogEntry, is_pinned: bool) -> WinXpStartMenuEntry {
    WinXpStartMenuEntry {
        id: entry.id.to_string(),
        display_name: entry.display_name.to_string(),
        exe_name: entry.exe_name.to_string(),
        icon_slug: entry.icon_slug.to_string(),
        group: entry.group,
        is_pinned,
    }
}

/// Complete Windows XP Luna `explorer.exe` state machine.
#[derive(Debug, Clone)]
pub struct WinXpExplorer {
    pub current_path: String,
    pub address_input: String,
    pub history: Vec<String>,
    pub history_index: usize,
    pub view_mode: WinXpExplorerViewMode,
    pub left_pane_mode: WinXpLeftPaneMode,
    pub card_file_tasks_expanded: bool,
    pub card_other_places_expanded: bool,
    pub card_details_expanded: bool,
    pub sort_column: WinXpExplorerSortColumn,
    pub sort_ascending: bool,
    pub column_widths: [i32; 4],
    pub selected_index: Option<usize>,
    pub search_query: String,
    pub entries: Vec<WinXpFsEntry>,
}

impl Default for WinXpExplorer {
    fn default() -> Self {
        Self::new()
    }
}

impl WinXpExplorer {
    pub fn new() -> Self {
        let initial = "My Computer".to_string();
        let mut exp = Self {
            current_path: initial.clone(),
            address_input: initial.clone(),
            history: vec![initial],
            history_index: 0,
            view_mode: WinXpExplorerViewMode::Details,
            left_pane_mode: WinXpLeftPaneMode::CommonTasks,
            card_file_tasks_expanded: true,
            card_other_places_expanded: true,
            card_details_expanded: true,
            sort_column: WinXpExplorerSortColumn::Name,
            sort_ascending: true,
            column_widths: [200, 84, 130, 128],
            selected_index: Some(0),
            search_query: String::new(),
            entries: Vec::new(),
        };
        exp.reload_entries();
        exp
    }

    pub const fn metrics(&self) -> WinXpExpMetrics {
        WinXpExpMetrics::authentic()
    }

    pub const fn menu_items(&self) -> &'static [&'static str; 6] {
        &WINXP_MENU_ITEMS
    }

    pub const fn toolbar_buttons(&self) -> &'static [&'static str; 6] {
        &WINXP_TOOLBAR_BUTTONS
    }

    pub const fn common_task_cards(&self) -> &'static [&'static str; 3] {
        &WINXP_COMMON_TASK_CARDS
    }

    pub fn compute_layout(&self, width: i32, height: i32) -> WinXpExplorerLayout {
        let w = width.max(320);
        let h = height.max(240);
        let mut y = 0;

        let menubar = WinXpExpRect::new(0, y, w, WINXP_EXP_MENUBAR_H);
        y += WINXP_EXP_MENUBAR_H;

        let toolbar = WinXpExpRect::new(0, y, w, WINXP_EXP_TOOLBAR_H);
        y += WINXP_EXP_TOOLBAR_H;

        let addressbar = WinXpExpRect::new(0, y, w, WINXP_EXP_ADDRESSBAR_H);
        let go_w = 44;
        let go_button = WinXpExpRect::new(w - go_w - 4, y + 2, go_w, WINXP_EXP_ADDRESSBAR_H - 4);
        y += WINXP_EXP_ADDRESSBAR_H;

        let body_h = (h - y - WINXP_EXP_STATUSBAR_H).max(60);
        let pane_w = (w / 3).clamp(120, WINXP_EXP_TASK_PANE_W);
        let left_pane = WinXpExpRect::new(0, y, pane_w, body_h);
        let list_view = WinXpExpRect::new(pane_w, y, (w - pane_w).max(120), body_h);
        let status_bar = WinXpExpRect::new(0, h - WINXP_EXP_STATUSBAR_H, w, WINXP_EXP_STATUSBAR_H);

        WinXpExplorerLayout {
            width: w,
            height: h,
            menubar,
            toolbar,
            addressbar,
            go_button,
            left_pane,
            list_view,
            status_bar,
        }
    }

    /// Loads authentic Windows XP virtual filesystem entries for `self.current_path`.
    /// Note: `My Computer` exposes ONLY `Local Disk (C:)` (never a fake `D:` drive).
    pub fn reload_entries(&mut self) {
        let norm = self.current_path.trim().to_ascii_lowercase();
        let mut list = if norm == "my computer" || norm.is_empty() {
            vec![
                WinXpFsEntry {
                    name: "Local Disk (C:)".to_string(),
                    path: "C:\\".to_string(),
                    entry_type: "Local Disk".to_string(),
                    size_bytes: 40_000_000_000,
                    modified_epoch: 1_000_000_000,
                    is_folder: true,
                    is_drive: true,
                },
                WinXpFsEntry {
                    name: "Shared Documents".to_string(),
                    path: "C:\\Documents and Settings\\All Users\\Documents".to_string(),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_000_010,
                    is_folder: true,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "user's Documents".to_string(),
                    path: "C:\\Documents and Settings\\Darcy Reed\\My Documents".to_string(),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_000_020,
                    is_folder: true,
                    is_drive: false,
                },
            ]
        } else if norm == "c:\\" || norm == "c:" {
            vec![
                WinXpFsEntry {
                    name: "Documents and Settings".to_string(),
                    path: "C:\\Documents and Settings".to_string(),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_001_000,
                    is_folder: true,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "Program Files".to_string(),
                    path: "C:\\Program Files".to_string(),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_001_200,
                    is_folder: true,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "WINDOWS".to_string(),
                    path: "C:\\WINDOWS".to_string(),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_001_400,
                    is_folder: true,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "boot.ini".to_string(),
                    path: "C:\\boot.ini".to_string(),
                    entry_type: "Configuration Settings".to_string(),
                    size_bytes: 211,
                    modified_epoch: 1_000_001_100,
                    is_folder: false,
                    is_drive: false,
                },
            ]
        } else if norm == "c:\\windows" {
            vec![
                WinXpFsEntry {
                    name: "system32".to_string(),
                    path: "C:\\WINDOWS\\system32".to_string(),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_002_000,
                    is_folder: true,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "explorer.exe".to_string(),
                    path: "C:\\WINDOWS\\explorer.exe".to_string(),
                    entry_type: "Application".to_string(),
                    size_bytes: 1_033_728,
                    modified_epoch: 1_000_002_500,
                    is_folder: false,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "notepad.exe".to_string(),
                    path: "C:\\WINDOWS\\notepad.exe".to_string(),
                    entry_type: "Application".to_string(),
                    size_bytes: 69_120,
                    modified_epoch: 1_000_002_400,
                    is_folder: false,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "win.ini".to_string(),
                    path: "C:\\WINDOWS\\win.ini".to_string(),
                    entry_type: "Configuration Settings".to_string(),
                    size_bytes: 512,
                    modified_epoch: 1_000_002_100,
                    is_folder: false,
                    is_drive: false,
                },
            ]
        } else if norm == "c:\\documents and settings\\darcy reed\\desktop" || norm == "desktop" {
            self.desktop_icons()
                .into_iter()
                .map(|icon| WinXpFsEntry {
                    name: if icon.is_shell_special {
                        icon.label.clone()
                    } else {
                        format!("{}.lnk", icon.label)
                    },
                    path: format!("C:\\Documents and Settings\\Darcy Reed\\Desktop\\{}", icon.label),
                    entry_type: if icon.is_shell_special {
                        "System Folder".to_string()
                    } else {
                        "Shortcut".to_string()
                    },
                    size_bytes: if icon.is_shell_special { 0 } else { 1_024 },
                    modified_epoch: 1_000_004_000,
                    is_folder: icon.is_shell_special,
                    is_drive: false,
                })
                .collect()
        } else if norm == "c:\\documents and settings\\all users\\start menu\\programs"
            || norm == "all programs"
        {
            AppMenuGroup::ALL
                .iter()
                .enumerate()
                .map(|(idx, grp)| WinXpFsEntry {
                    name: grp.label().to_string(),
                    path: format!(
                        "C:\\Documents and Settings\\All Users\\Start Menu\\Programs\\{}",
                        grp.label()
                    ),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_004_100 + idx as u64,
                    is_folder: true,
                    is_drive: false,
                })
                .collect()
        } else {
            vec![
                WinXpFsEntry {
                    name: "My Pictures".to_string(),
                    path: format!("{}\\My Pictures", self.current_path.trim_end_matches('\\')),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_003_000,
                    is_folder: true,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "My Music".to_string(),
                    path: format!("{}\\My Music", self.current_path.trim_end_matches('\\')),
                    entry_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_000_003_100,
                    is_folder: true,
                    is_drive: false,
                },
                WinXpFsEntry {
                    name: "readme.txt".to_string(),
                    path: format!("{}\\readme.txt", self.current_path.trim_end_matches('\\')),
                    entry_type: "Text Document".to_string(),
                    size_bytes: 1_024,
                    modified_epoch: 1_000_003_500,
                    is_folder: false,
                    is_drive: false,
                },
            ]
        };

        if !self.search_query.trim().is_empty() {
            let q = self.search_query.trim().to_ascii_lowercase();
            list.retain(|e| {
                e.name.to_ascii_lowercase().contains(&q)
                    || e.entry_type.to_ascii_lowercase().contains(&q)
            });
        }
        self.entries = list;
        self.apply_sort();
        self.selected_index = if self.entries.is_empty() {
            None
        } else {
            Some(0)
        };
    }

    pub fn navigate_to(&mut self, path: impl Into<String>) {
        let target = path.into();
        if target.eq_ignore_ascii_case(&self.current_path) {
            return;
        }
        if self.history_index + 1 < self.history.len() {
            self.history.truncate(self.history_index + 1);
        }
        self.history.push(target.clone());
        self.history_index = self.history.len() - 1;
        self.current_path = target.clone();
        self.address_input = target;
        self.reload_entries();
    }

    pub fn can_go_back(&self) -> bool {
        self.history_index > 0
    }

    pub fn can_go_forward(&self) -> bool {
        self.history_index + 1 < self.history.len()
    }

    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_index -= 1;
        self.current_path = self.history[self.history_index].clone();
        self.address_input = self.current_path.clone();
        self.reload_entries();
        true
    }

    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_index += 1;
        self.current_path = self.history[self.history_index].clone();
        self.address_input = self.current_path.clone();
        self.reload_entries();
        true
    }

    pub fn go_up(&mut self) -> bool {
        let cur = self.current_path.trim();
        if cur.eq_ignore_ascii_case("My Computer") {
            return false;
        }
        if cur.eq_ignore_ascii_case("C:\\") || cur.eq_ignore_ascii_case("C:") {
            self.navigate_to("My Computer");
            return true;
        }
        let trimmed = cur.trim_end_matches('\\');
        if let Some(pos) = trimmed.rfind('\\') {
            let parent = if pos <= 2 {
                "C:\\".to_string()
            } else {
                trimmed[..pos].to_string()
            };
            self.navigate_to(parent);
            true
        } else {
            self.navigate_to("My Computer");
            true
        }
    }

    pub fn submit_address_go(&mut self) -> bool {
        let dest = self.address_input.trim().to_string();
        if dest.is_empty() {
            return false;
        }
        self.navigate_to(dest);
        true
    }

    pub fn toggle_task_card(&mut self, card: WinXpTaskCard) -> bool {
        match card {
            WinXpTaskCard::FileAndFolderTasks => {
                self.card_file_tasks_expanded = !self.card_file_tasks_expanded;
                self.card_file_tasks_expanded
            }
            WinXpTaskCard::OtherPlaces => {
                self.card_other_places_expanded = !self.card_other_places_expanded;
                self.card_other_places_expanded
            }
            WinXpTaskCard::Details => {
                self.card_details_expanded = !self.card_details_expanded;
                self.card_details_expanded
            }
        }
    }

    pub fn toggle_folders_pane(&mut self) -> WinXpLeftPaneMode {
        self.left_pane_mode = match self.left_pane_mode {
            WinXpLeftPaneMode::FoldersTree => WinXpLeftPaneMode::CommonTasks,
            _ => WinXpLeftPaneMode::FoldersTree,
        };
        self.left_pane_mode
    }

    pub fn toggle_search_pane(&mut self) -> WinXpLeftPaneMode {
        self.left_pane_mode = match self.left_pane_mode {
            WinXpLeftPaneMode::SearchCompanion => WinXpLeftPaneMode::CommonTasks,
            _ => WinXpLeftPaneMode::SearchCompanion,
        };
        self.left_pane_mode
    }

    pub fn cycle_view_mode(&mut self) -> WinXpExplorerViewMode {
        self.view_mode = self.view_mode.next();
        self.view_mode
    }

    pub fn sort_by_column(&mut self, col: WinXpExplorerSortColumn) {
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            self.sort_ascending = true;
        }
        self.apply_sort();
    }

    fn apply_sort(&mut self) {
        let col = self.sort_column;
        let asc = self.sort_ascending;
        self.entries.sort_by(|a, b| {
            // Keep folders grouped ahead of files, matching real WinXP Explorer.
            let folder_ord = b.is_folder.cmp(&a.is_folder);
            if folder_ord != std::cmp::Ordering::Equal {
                return folder_ord;
            }
            let ord = match col {
                WinXpExplorerSortColumn::Name => {
                    a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase())
                }
                WinXpExplorerSortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
                WinXpExplorerSortColumn::Type => a
                    .entry_type
                    .to_ascii_lowercase()
                    .cmp(&b.entry_type.to_ascii_lowercase()),
                WinXpExplorerSortColumn::DateModified => a.modified_epoch.cmp(&b.modified_epoch),
            };
            let primary = if asc { ord } else { ord.reverse() };
            primary.then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
    }

    pub fn resize_column(&mut self, col_idx: usize, new_width: i32) -> i32 {
        if col_idx >= self.column_widths.len() {
            return 0;
        }
        let clamped = new_width.clamp(48, 420);
        self.column_widths[col_idx] = clamped;
        clamped
    }

    pub fn create_new_folder(&mut self, name: impl Into<String>) -> bool {
        let folder_name = name.into();
        if folder_name.trim().is_empty() {
            return false;
        }
        let base = self.current_path.trim_end_matches('\\');
        self.entries.push(WinXpFsEntry {
            name: folder_name.clone(),
            path: format!("{base}\\{folder_name}"),
            entry_type: "File Folder".to_string(),
            size_bytes: 0,
            modified_epoch: 1_000_009_000,
            is_folder: true,
            is_drive: false,
        });
        self.apply_sort();
        true
    }

    pub fn status_bar_text(&self) -> String {
        let count = self.entries.len();
        let total_kb: u64 = self
            .entries
            .iter()
            .filter(|e| !e.is_folder)
            .map(|e| e.size_bytes / 1024)
            .sum();
        format!("{count} objects | {total_kb} KB | My Computer")
    }

    /// Returns the Windows XP Desktop icons: shell special icons plus key shortcuts
    /// across the full vibeDOS suite (Internet Explorer, Claude, Antigravity, VS Code,
    /// Cursor, OpenCode, Vesktop, Prism Launcher, DOOM, Games, and classic Win32 apps).
    pub fn desktop_icons(&self) -> Vec<WinXpDesktopIcon> {
        let mut icons = vec![
            WinXpDesktopIcon {
                id: "my-computer".to_string(),
                label: "My Computer".to_string(),
                exe_name: "explorer.exe".to_string(),
                icon_slug: "computer".to_string(),
                is_shell_special: true,
                catalog_id: None,
            },
            WinXpDesktopIcon {
                id: "my-documents".to_string(),
                label: "My Documents".to_string(),
                exe_name: "explorer.exe".to_string(),
                icon_slug: "documents".to_string(),
                is_shell_special: true,
                catalog_id: None,
            },
            WinXpDesktopIcon {
                id: "recycle-bin".to_string(),
                label: "Recycle Bin".to_string(),
                exe_name: "explorer.exe".to_string(),
                icon_slug: "recycle-bin".to_string(),
                is_shell_special: true,
                catalog_id: None,
            },
            WinXpDesktopIcon {
                id: "games-folder".to_string(),
                label: "Games".to_string(),
                exe_name: "explorer.exe".to_string(),
                icon_slug: "games".to_string(),
                is_shell_special: true,
                catalog_id: None,
            },
        ];

        let headline_ids = [
            "iexplore",
            "msimn",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "doom",
        ];

        let mut push_catalog_entry = |entry: FullCatalogEntry| {
            if icons.iter().any(|i| i.id.eq_ignore_ascii_case(entry.id)) {
                return;
            }
            icons.push(WinXpDesktopIcon {
                id: entry.id.to_string(),
                label: entry.display_name.to_string(),
                exe_name: entry.exe_name.to_string(),
                icon_slug: entry.icon_slug.to_string(),
                is_shell_special: false,
                catalog_id: Some(entry.id.to_string()),
            });
        };

        for id in headline_ids {
            if let Some(entry) = full_app_catalog::lookup_entry(id, WINXP_EDITION_ID) {
                push_catalog_entry(entry);
            }
        }
        for entry in full_app_catalog::desktop_shortcuts_for_edition(WINXP_EDITION_ID) {
            push_catalog_entry(entry);
        }

        icons
    }

    /// Returns the Windows XP Luna Start Menu containing pinned items and the full
    /// `All Programs` hierarchy covering every app in `full_app_catalog`.
    pub fn start_menu(&self) -> WinXpStartMenu {
        let mut pinned_items: Vec<WinXpStartMenuEntry> = Vec::new();
        let headline_pinned = [
            "iexplore",
            "msimn",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "doom",
        ];

        let mut push_pinned = |entry: FullCatalogEntry| {
            if pinned_items
                .iter()
                .any(|p| p.id.eq_ignore_ascii_case(entry.id))
            {
                return;
            }
            pinned_items.push(catalog_to_winxp_start_entry(entry, true));
        };

        for id in headline_pinned {
            if let Some(entry) = full_app_catalog::lookup_entry(id, WINXP_EDITION_ID) {
                push_pinned(entry);
            }
        }
        for entry in full_app_catalog::pinned_start_apps_for_edition(WINXP_EDITION_ID) {
            push_pinned(entry);
        }

        let all_programs: Vec<WinXpStartMenuGroup> =
            full_app_catalog::all_apps_grouped(WINXP_EDITION_ID)
                .into_iter()
                .map(|sec| WinXpStartMenuGroup {
                    group: sec.group,
                    label: sec.label.to_string(),
                    folder_id: sec.folder_id.to_string(),
                    entries: sec
                        .entries
                        .into_iter()
                        .map(|e| catalog_to_winxp_start_entry(e, false))
                        .collect(),
                })
                .collect();

        let total_apps = all_programs.iter().map(|g| g.entries.len()).sum();

        WinXpStartMenu {
            pinned_items,
            all_programs,
            total_apps,
        }
    }

    /// Searches the full vibeDOS application catalog from the Windows XP Start Menu.
    pub fn search_start_menu(&self, query: &str, max_results: usize) -> Vec<WinXpStartMenuEntry> {
        full_app_catalog::search_catalog(query, WINXP_EDITION_ID, max_results)
            .into_iter()
            .map(|e| catalog_to_winxp_start_entry(e, false))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winxp_luna_chrome_metrics_and_no_fake_d_drive() {
        let exp = WinXpExplorer::new();
        let m = exp.metrics();
        assert_eq!(exp.menu_items(), &["File", "Edit", "View", "Favorites", "Tools", "Help"]);
        assert_eq!(
            exp.toolbar_buttons(),
            &["Back", "Forward", "Up", "Search", "Folders", "Views"]
        );
        assert_eq!(
            exp.common_task_cards(),
            &["File and Folder Tasks", "Other Places", "Details"]
        );
        assert!(m.has_luna_common_tasks);
        assert!(m.has_address_go_button);
        assert!(!m.has_ribbon);
        assert!(!m.has_tabs);

        // My Computer contains Local Disk (C:) and ZERO fake D: drive.
        assert!(exp.entries.iter().any(|e| e.name == "Local Disk (C:)"));
        assert!(!exp.entries.iter().any(|e| e.name.contains("D:") || e.path.starts_with("D:")));
    }

    #[test]
    fn navigation_history_address_go_and_up_work() {
        let mut exp = WinXpExplorer::new();
        assert!(!exp.can_go_back());

        exp.address_input = "C:\\WINDOWS".to_string();
        assert!(exp.submit_address_go());
        assert_eq!(exp.current_path, "C:\\WINDOWS");
        assert!(exp.can_go_back());
        assert!(exp.entries.iter().any(|e| e.name == "explorer.exe"));

        assert!(exp.go_up());
        assert_eq!(exp.current_path, "C:\\");
        assert!(exp.go_up());
        assert_eq!(exp.current_path, "My Computer");

        assert!(exp.go_back());
        assert_eq!(exp.current_path, "C:\\");
        assert!(exp.go_forward());
        assert_eq!(exp.current_path, "My Computer");
    }

    #[test]
    fn common_tasks_accordion_views_sorting_and_column_resize() {
        let mut exp = WinXpExplorer::new();
        assert!(!exp.toggle_task_card(WinXpTaskCard::FileAndFolderTasks));
        assert!(exp.toggle_task_card(WinXpTaskCard::FileAndFolderTasks));
        assert_eq!(exp.toggle_folders_pane(), WinXpLeftPaneMode::FoldersTree);
        assert_eq!(exp.toggle_search_pane(), WinXpLeftPaneMode::SearchCompanion);
        assert_eq!(exp.toggle_search_pane(), WinXpLeftPaneMode::CommonTasks);

        assert_eq!(exp.cycle_view_mode(), WinXpExplorerViewMode::Tiles);
        assert_eq!(exp.cycle_view_mode(), WinXpExplorerViewMode::Icons);

        exp.navigate_to("C:\\WINDOWS");
        exp.sort_by_column(WinXpExplorerSortColumn::Size);
        let files: Vec<&WinXpFsEntry> = exp.entries.iter().filter(|e| !e.is_folder).collect();
        assert!(files[0].size_bytes <= files[1].size_bytes);
        exp.sort_by_column(WinXpExplorerSortColumn::Size);
        let files_desc: Vec<&WinXpFsEntry> = exp.entries.iter().filter(|e| !e.is_folder).collect();
        assert!(files_desc[0].size_bytes >= files_desc[1].size_bytes);

        assert_eq!(exp.resize_column(0, 260), 260);
        assert_eq!(exp.resize_column(1, 10), 48);
        assert!(exp.create_new_folder("New Folder"));
        assert!(exp.entries.iter().any(|e| e.name == "New Folder"));
        assert!(exp.status_bar_text().contains("My Computer"));

        let lay = exp.compute_layout(640, 480);
        assert_eq!(lay.left_pane.right(), lay.list_view.x);
        assert_eq!(lay.list_view.right(), 640);
        assert_eq!(lay.status_bar.bottom(), 480);
    }

    #[test]
    fn winxp_start_menu_and_desktop_expose_full_vibedos_app_suite() {
        let mut exp = WinXpExplorer::new();
        let icons = exp.desktop_icons();
        for required_label in [
            "My Computer",
            "My Documents",
            "Recycle Bin",
            "Games",
            "Internet Explorer",
            "Claude",
            "Antigravity",
            "VS Code",
            "Cursor",
            "OpenCode",
            "Vesktop",
            "Prism Launcher",
            "DOOM (Win32)",
        ] {
            assert!(
                icons.iter().any(|i| i.label == required_label),
                "missing WinXP desktop icon: {required_label}"
            );
        }

        let menu = exp.start_menu();
        let catalog_total = full_app_catalog::all_entries_for_edition(WINXP_EDITION_ID).len();
        assert_eq!(menu.all_programs.len(), AppMenuGroup::ALL.len());
        assert_eq!(menu.total_apps, catalog_total);
        assert!(menu.total_apps >= 130);

        for required_id in [
            "iexplore",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "doom",
            "winmine",
            "sol",
            "pinball",
            "dev-cpp",
            "notepadpp",
            "idafree",
            "audacity",
            "blender",
            "cavestory",
        ] {
            assert!(
                menu.find_app(required_id).is_some(),
                "missing WinXP All Programs entry: {required_id}"
            );
        }

        for pinned_id in [
            "iexplore",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "doom",
        ] {
            assert!(
                menu.pinned_items.iter().any(|p| p.id == pinned_id),
                "missing WinXP pinned Start Menu item: {pinned_id}"
            );
        }

        let hits = exp.search_start_menu("claude", 5);
        assert!(hits.iter().any(|h| h.id == "claude"));

        exp.navigate_to("C:\\Documents and Settings\\Darcy Reed\\Desktop");
        assert!(exp.entries.iter().any(|e| e.name.contains("Claude")));
        assert!(exp.entries.iter().any(|e| e.name.contains("Antigravity")));

        exp.navigate_to("C:\\Documents and Settings\\All Users\\Start Menu\\Programs");
        assert_eq!(exp.entries.len(), AppMenuGroup::ALL.len());
    }
}
