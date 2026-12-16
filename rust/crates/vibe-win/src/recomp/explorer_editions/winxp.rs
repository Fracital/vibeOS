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
                    path: "C:\\Documents and Settings\\user\\My Documents".to_string(),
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
}
