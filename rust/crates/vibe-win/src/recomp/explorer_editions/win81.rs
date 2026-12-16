// PORT-REF: explorer.exe:c_ref/explorer_win81.c:ExplorerWin81State
// PORT-REF: explorer.exe:c_ref/explorer_win81.c:explorer_win81_init
// PORT-REF: explorer.exe:c_ref/explorer_win81.c:explorer_win81_click_column
// PORT-REF: explorer.exe:c_ref/explorer_win81.c:explorer_win81_resize_column

//! 1:1 Rust port of Windows 8.1 `explorer.exe` (File Explorer).
//!
//! Features:
//! - Flat Metro Ribbon (`File`, `Home`, `Share`, `View` tabs + collapse/expand)
//! - `This PC` with the 6 authentic special folders (`Desktop`, `Documents`,
//!   `Downloads`, `Music`, `Pictures`, `Videos`) and `Local Disk (C:)` only
//!   (zero fake `D:` drive)
//! - Flat Metro Breadcrumb address bar + Back / Forward / Up history + Search
//! - Collapsible Navigation Pane (`Favorites`, `OneDrive`, `This PC`, `Network`)
//! - `Details` / `LargeIcons` / `MediumIcons` / `List` / `Tiles` views with
//!   sortable and resizable columns

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use crate::full_app_catalog::{
    self, AppMenuGroup, FullCatalogEntry,
};

pub const WIN81_CATALOG_EDITION_ID: u32 = 10;

/// Desktop shortcut or shell system icon shown on the Windows 8.1 Desktop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81DesktopIcon {
    pub id: String,
    pub label: String,
    pub exe_name: String,
    pub target: String,
    pub icon_slug: String,
    pub is_system_icon: bool,
}

/// Launchable application entry exposed on the Windows 8.1 Start Screen and Apps view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81StartAppItem {
    pub id: String,
    pub display_name: String,
    pub exe_name: String,
    pub launch_token: String,
    pub icon_slug: String,
    pub group: AppMenuGroup,
    pub group_label: &'static str,
}

/// Category group on the Windows 8.1 Apps view (Accessories, Games, Development Tools, etc.).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81StartTileGroup {
    pub group: AppMenuGroup,
    pub folder_id: &'static str,
    pub label: &'static str,
    pub apps: Vec<Win81StartAppItem>,
}

/// Complete Windows 8.1 Start Screen and Apps view catalog state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81StartScreen {
    pub pinned_tiles: Vec<Win81StartAppItem>,
    pub all_apps_grouped: Vec<Win81StartTileGroup>,
    pub all_apps: Vec<Win81StartAppItem>,
}

/// Active Windows 8.1 Metro Ribbon tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win81RibbonTab {
    File,
    Home,
    Share,
    View,
}

impl Win81RibbonTab {
    pub const ALL: [Self; 4] = [Self::File, Self::Home, Self::Share, Self::View];

    pub const fn label(self) -> &'static str {
        match self {
            Self::File => "File",
            Self::Home => "Home",
            Self::Share => "Share",
            Self::View => "View",
        }
    }
}

/// Active File Explorer view layout mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win81ViewMode {
    Details,
    LargeIcons,
    MediumIcons,
    List,
    Tiles,
}

/// Sortable Details-view column identifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win81SortColumn {
    Name,
    DateModified,
    ItemType,
    Size,
}

/// Sort direction for the active Details-view column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win81SortOrder {
    Ascending,
    Descending,
}

/// Column header specification in Details view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81ColumnSpec {
    pub col: Win81SortColumn,
    pub label: &'static str,
    pub width_px: i32,
    pub min_width_px: i32,
}

/// Collapsible navigation tree node in the left Navigation Pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81NavNode {
    pub id: &'static str,
    pub parent_id: Option<&'static str>,
    pub label: &'static str,
    pub path: &'static str,
    pub depth: u8,
    pub expandable: bool,
    pub expanded: bool,
}

/// A folder, drive, or file entry displayed in the Explorer listview.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win81FileEntry {
    pub name: String,
    pub path: String,
    pub item_type: String,
    pub date_modified: String,
    pub size_bytes: u64,
    pub is_dir: bool,
    pub is_drive: bool,
}

/// Authentic Windows 8.1 flat Metro File Explorer visual metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win81ExplorerMetrics {
    pub corner_radius_px: i32,
    pub ribbon_tab_height_px: i32,
    pub ribbon_body_height_px: i32,
    pub address_bar_height_px: i32,
    pub default_nav_width_px: i32,
    pub status_bar_height_px: i32,
    pub file_tab_accent_rgb: u32,
    pub ribbon_bg_rgb: u32,
    pub list_bg_rgb: u32,
    pub selection_bg_rgb: u32,
}

impl Win81ExplorerMetrics {
    pub const AUTHENTIC: Self = Self {
        corner_radius_px: 0,
        ribbon_tab_height_px: 24,
        ribbon_body_height_px: 92,
        address_bar_height_px: 30,
        default_nav_width_px: 200,
        status_bar_height_px: 24,
        file_tab_accent_rgb: 0x1979CA,
        ribbon_bg_rgb: 0xF5F6F7,
        list_bg_rgb: 0xFFFFFF,
        selection_bg_rgb: 0xCDE8FF,
    };
}

/// Complete Windows 8.1 `explorer.exe` window state machine.
#[derive(Debug, Clone)]
pub struct Win81Explorer {
    pub metrics: Win81ExplorerMetrics,
    pub active_tab: Win81RibbonTab,
    pub ribbon_collapsed: bool,
    pub view_mode: Win81ViewMode,
    pub sort_col: Win81SortColumn,
    pub sort_order: Win81SortOrder,
    pub nav_pane_visible: bool,
    pub nav_pane_width_px: i32,
    pub columns: Vec<Win81ColumnSpec>,
    pub nav_nodes: Vec<Win81NavNode>,
    pub desktop_icons: Vec<Win81DesktopIcon>,
    pub start_screen: Win81StartScreen,
    pub search_query: String,
    pub selected_index: Option<usize>,
    history: Vec<String>,
    history_idx: usize,
    vfs: BTreeMap<String, Vec<Win81FileEntry>>,
}

impl Default for Win81Explorer {
    fn default() -> Self {
        Self::new()
    }
}

impl Win81Explorer {
    /// Creates a Windows 8.1 File Explorer rooted at `This PC` with the 6 authentic
    /// special folders and `Local Disk (C:)` only (zero fake `D:` drive).
    pub fn new() -> Self {
        let mut vfs: BTreeMap<String, Vec<Win81FileEntry>> = BTreeMap::new();

        vfs.insert(
            "This PC".to_string(),
            vec![
                Self::dir_entry("Desktop", r"C:\Users\Darcy Reed\Desktop", "2026-12-15 10:00"),
                Self::dir_entry("Documents", r"C:\Users\Darcy Reed\Documents", "2026-12-15 10:00"),
                Self::dir_entry("Downloads", r"C:\Users\Darcy Reed\Downloads", "2026-12-15 10:00"),
                Self::dir_entry("Music", r"C:\Users\Darcy Reed\Music", "2026-12-15 10:00"),
                Self::dir_entry("Pictures", r"C:\Users\Darcy Reed\Pictures", "2026-12-15 10:00"),
                Self::dir_entry("Videos", r"C:\Users\Darcy Reed\Videos", "2026-12-15 10:00"),
                Win81FileEntry {
                    name: "Local Disk (C:)".to_string(),
                    path: r"C:\".to_string(),
                    item_type: "Local Disk".to_string(),
                    date_modified: "2026-12-15 09:00".to_string(),
                    size_bytes: 64 * 1024 * 1024 * 1024,
                    is_dir: true,
                    is_drive: true,
                },
            ],
        );

        vfs.insert(
            r"C:\".to_string(),
            vec![
                Self::dir_entry("Program Files", r"C:\Program Files", "2026-12-14 08:00"),
                Self::dir_entry("Users", r"C:\Users", "2026-12-14 08:00"),
                Self::dir_entry("Windows", r"C:\Windows", "2026-12-14 08:00"),
            ],
        );

        vfs.insert(
            r"C:\Users".to_string(),
            vec![Self::dir_entry("Darcy Reed", r"C:\Users\Darcy Reed", "2026-12-15 09:00")],
        );

        vfs.insert(
            r"C:\Users\Darcy Reed".to_string(),
            vec![
                Self::dir_entry("Desktop", r"C:\Users\Darcy Reed\Desktop", "2026-12-15 10:00"),
                Self::dir_entry("Documents", r"C:\Users\Darcy Reed\Documents", "2026-12-15 10:00"),
                Self::dir_entry("Downloads", r"C:\Users\Darcy Reed\Downloads", "2026-12-15 10:00"),
                Self::dir_entry("Music", r"C:\Users\Darcy Reed\Music", "2026-12-15 10:00"),
                Self::dir_entry("Pictures", r"C:\Users\Darcy Reed\Pictures", "2026-12-15 10:00"),
                Self::dir_entry("Videos", r"C:\Users\Darcy Reed\Videos", "2026-12-15 10:00"),
            ],
        );

        vfs.insert(
            r"C:\Users\Darcy Reed\Documents".to_string(),
            vec![
                Self::file_entry(
                    "Readme.txt",
                    r"C:\Users\Darcy Reed\Documents\Readme.txt",
                    "Text Document",
                    "2026-12-15 11:30",
                    1420,
                ),
                Self::file_entry(
                    "Budget.xlsx",
                    r"C:\Users\Darcy Reed\Documents\Budget.xlsx",
                    "Microsoft Excel Worksheet",
                    "2026-12-14 16:45",
                    24576,
                ),
            ],
        );
        let desktop_icons = Self::build_desktop_icons();
        let start_screen = Self::build_start_screen();
        let desktop_entries: Vec<Win81FileEntry> = desktop_icons
            .iter()
            .filter(|icon| !icon.is_system_icon)
            .map(|icon| {
                let lnk_name = format!("{}.lnk", icon.label);
                let lnk_path = format!(r"C:\Users\Darcy Reed\Desktop\{lnk_name}");
                Self::file_entry(&lnk_name, &lnk_path, "Shortcut", "2026-12-15 10:00", 1_024)
            })
            .collect();
        vfs.insert(r"C:\Users\Darcy Reed\Desktop".to_string(), desktop_entries);
        vfs.insert(r"C:\Users\Darcy Reed\Downloads".to_string(), Vec::new());
        vfs.insert(r"C:\Users\Darcy Reed\Music".to_string(), Vec::new());
        vfs.insert(r"C:\Users\Darcy Reed\Pictures".to_string(), Vec::new());
        vfs.insert(r"C:\Users\Darcy Reed\Videos".to_string(), Vec::new());
        vfs.insert(
            r"C:\Windows".to_string(),
            vec![
                Self::dir_entry("System32", r"C:\Windows\System32", "2026-12-14 08:00"),
                Self::file_entry(
                    "explorer.exe",
                    r"C:\Windows\explorer.exe",
                    "Application",
                    "2026-12-14 08:00",
                    2_616_320,
                ),
            ],
        );
        vfs.insert(r"C:\Program Files".to_string(), Vec::new());
        vfs.insert(r"C:\Windows\System32".to_string(), Vec::new());

        let nav_nodes = vec![
            Win81NavNode {
                id: "favorites",
                parent_id: None,
                label: "Favorites",
                path: r"C:\Users\Darcy Reed\Desktop",
                depth: 0,
                expandable: true,
                expanded: true,
            },
            Win81NavNode {
                id: "fav_desktop",
                parent_id: Some("favorites"),
                label: "Desktop",
                path: r"C:\Users\Darcy Reed\Desktop",
                depth: 1,
                expandable: false,
                expanded: false,
            },
            Win81NavNode {
                id: "fav_downloads",
                parent_id: Some("favorites"),
                label: "Downloads",
                path: r"C:\Users\Darcy Reed\Downloads",
                depth: 1,
                expandable: false,
                expanded: false,
            },
            Win81NavNode {
                id: "this_pc",
                parent_id: None,
                label: "This PC",
                path: "This PC",
                depth: 0,
                expandable: true,
                expanded: true,
            },
            Win81NavNode {
                id: "pc_desktop",
                parent_id: Some("this_pc"),
                label: "Desktop",
                path: r"C:\Users\Darcy Reed\Desktop",
                depth: 1,
                expandable: false,
                expanded: false,
            },
            Win81NavNode {
                id: "pc_documents",
                parent_id: Some("this_pc"),
                label: "Documents",
                path: r"C:\Users\Darcy Reed\Documents",
                depth: 1,
                expandable: false,
                expanded: false,
            },
            Win81NavNode {
                id: "pc_downloads",
                parent_id: Some("this_pc"),
                label: "Downloads",
                path: r"C:\Users\Darcy Reed\Downloads",
                depth: 1,
                expandable: false,
                expanded: false,
            },
            Win81NavNode {
                id: "pc_music",
                parent_id: Some("this_pc"),
                label: "Music",
                path: r"C:\Users\Darcy Reed\Music",
                depth: 1,
                expandable: false,
                expanded: false,
            },
            Win81NavNode {
                id: "pc_pictures",
                parent_id: Some("this_pc"),
                label: "Pictures",
                path: r"C:\Users\Darcy Reed\Pictures",
                depth: 1,
                expandable: false,
                expanded: false,
            },
            Win81NavNode {
                id: "pc_videos",
                parent_id: Some("this_pc"),
                label: "Videos",
                path: r"C:\Users\Darcy Reed\Videos",
                depth: 1,
                expandable: false,
                expanded: false,
            },
            Win81NavNode {
                id: "pc_c_drive",
                parent_id: Some("this_pc"),
                label: "Local Disk (C:)",
                path: r"C:\",
                depth: 1,
                expandable: true,
                expanded: false,
            },
            Win81NavNode {
                id: "network",
                parent_id: None,
                label: "Network",
                path: "Network",
                depth: 0,
                expandable: true,
                expanded: false,
            },
        ];

        let columns = vec![
            Win81ColumnSpec {
                col: Win81SortColumn::Name,
                label: "Name",
                width_px: 220,
                min_width_px: 80,
            },
            Win81ColumnSpec {
                col: Win81SortColumn::DateModified,
                label: "Date modified",
                width_px: 140,
                min_width_px: 72,
            },
            Win81ColumnSpec {
                col: Win81SortColumn::ItemType,
                label: "Type",
                width_px: 120,
                min_width_px: 64,
            },
            Win81ColumnSpec {
                col: Win81SortColumn::Size,
                label: "Size",
                width_px: 90,
                min_width_px: 56,
            },
        ];

        Self {
            metrics: Win81ExplorerMetrics::AUTHENTIC,
            active_tab: Win81RibbonTab::Home,
            ribbon_collapsed: false,
            view_mode: Win81ViewMode::Details,
            sort_col: Win81SortColumn::Name,
            sort_order: Win81SortOrder::Ascending,
            nav_pane_visible: true,
            nav_pane_width_px: Win81ExplorerMetrics::AUTHENTIC.default_nav_width_px,
            columns,
            nav_nodes,
            desktop_icons,
            start_screen,
            search_query: String::new(),
            selected_index: None,
            history: vec!["This PC".to_string()],
            history_idx: 0,
            vfs,
        }
    }

    fn dir_entry(name: &str, path: &str, date_modified: &str) -> Win81FileEntry {
        Win81FileEntry {
            name: name.to_string(),
            path: path.to_string(),
            item_type: "File folder".to_string(),
            date_modified: date_modified.to_string(),
            size_bytes: 0,
            is_dir: true,
            is_drive: false,
        }
    }

    fn file_entry(
        name: &str,
        path: &str,
        item_type: &str,
        date_modified: &str,
        size_bytes: u64,
    ) -> Win81FileEntry {
        Win81FileEntry {
            name: name.to_string(),
            path: path.to_string(),
            item_type: item_type.to_string(),
            date_modified: date_modified.to_string(),
            size_bytes,
            is_dir: false,
            is_drive: false,
        }
    }

    pub fn current_path(&self) -> &str {
        &self.history[self.history_idx]
    }

    /// Returns Windows 8.1 breadcrumb segments for the current path.
    pub fn breadcrumbs(&self) -> Vec<String> {
        let cur = self.current_path();
        if cur == "This PC" || cur == "Network" {
            return vec![cur.to_string()];
        }
        let mut parts = vec!["This PC".to_string()];
        let trimmed = cur.trim_end_matches('\\');
        if let Some(rest) = trimmed.strip_prefix("C:") {
            parts.push("Local Disk (C:)".to_string());
            for seg in rest.split('\\').filter(|s| !s.is_empty()) {
                parts.push(seg.to_string());
            }
        } else {
            parts.push(cur.to_string());
        }
        parts
    }

    pub fn navigate(&mut self, path: &str) -> bool {
        let target = path.trim();
        if !self.vfs.contains_key(target) && target != "Network" {
            return false;
        }
        if self.current_path() == target {
            return true;
        }
        self.history.truncate(self.history_idx + 1);
        self.history.push(target.to_string());
        self.history_idx = self.history.len() - 1;
        self.selected_index = None;
        self.search_query.clear();
        true
    }

    pub fn can_go_back(&self) -> bool {
        self.history_idx > 0
    }

    pub fn can_go_forward(&self) -> bool {
        self.history_idx + 1 < self.history.len()
    }

    pub fn can_go_up(&self) -> bool {
        self.parent_path(self.current_path()).is_some()
    }

    pub fn go_back(&mut self) -> bool {
        if self.can_go_back() {
            self.history_idx -= 1;
            self.selected_index = None;
            return true;
        }
        false
    }

    pub fn go_forward(&mut self) -> bool {
        if self.can_go_forward() {
            self.history_idx += 1;
            self.selected_index = None;
            return true;
        }
        false
    }

    pub fn go_up(&mut self) -> bool {
        let Some(parent) = self.parent_path(self.current_path()) else {
            return false;
        };
        self.navigate(&parent)
    }

    fn parent_path(&self, path: &str) -> Option<String> {
        if path == "This PC" || path == "Network" {
            return None;
        }
        if path == r"C:\" {
            return Some("This PC".to_string());
        }
        let trimmed = path.trim_end_matches('\\');
        if let Some(pos) = trimmed.rfind('\\') {
            let prefix = &trimmed[..pos];
            if prefix.eq_ignore_ascii_case("C:") {
                Some(r"C:\".to_string())
            } else {
                Some(prefix.to_string())
            }
        } else {
            Some("This PC".to_string())
        }
    }

    pub fn select_ribbon_tab(&mut self, tab: Win81RibbonTab) {
        self.active_tab = tab;
        self.ribbon_collapsed = false;
    }

    pub fn toggle_ribbon_collapsed(&mut self) {
        self.ribbon_collapsed = !self.ribbon_collapsed;
    }

    /// Returns the authentic command groups shown on the active Metro Ribbon tab.
    pub fn ribbon_commands(&self) -> &'static [&'static str] {
        match self.active_tab {
            Win81RibbonTab::File => &[
                "Open new window",
                "Open command prompt",
                "Change folder and search options",
                "Close",
            ],
            Win81RibbonTab::Home => &[
                "Copy",
                "Paste",
                "Cut",
                "Copy path",
                "Move to",
                "Copy to",
                "Delete",
                "Rename",
                "New folder",
                "Properties",
                "Select all",
            ],
            Win81RibbonTab::Share => &["Email", "Zip", "Burn to disc", "Print", "Share with"],
            Win81RibbonTab::View => &[
                "Navigation pane",
                "Preview pane",
                "Details pane",
                "Large icons",
                "Details",
                "Sort by",
                "Group by",
                "File name extensions",
                "Hidden items",
            ],
        }
    }

    /// Toggles expand/collapse of a left Navigation Pane tree node.
    pub fn toggle_nav_node(&mut self, id: &str) -> bool {
        if let Some(node) = self.nav_nodes.iter_mut().find(|n| n.id == id && n.expandable) {
            node.expanded = !node.expanded;
            return true;
        }
        false
    }

    /// Returns currently visible Navigation Pane nodes respecting parent expand/collapse state.
    pub fn visible_nav_nodes(&self) -> Vec<&Win81NavNode> {
        self.nav_nodes
            .iter()
            .filter(|node| match node.parent_id {
                None => true,
                Some(pid) => self
                    .nav_nodes
                    .iter()
                    .find(|p| p.id == pid)
                    .map(|p| p.expanded)
                    .unwrap_or(true),
            })
            .collect()
    }

    pub fn click_nav_node(&mut self, id: &str) -> bool {
        let Some(path) = self.nav_nodes.iter().find(|n| n.id == id).map(|n| n.path) else {
            return false;
        };
        self.navigate(path)
    }

    pub fn set_view_mode(&mut self, mode: Win81ViewMode) {
        self.view_mode = mode;
    }

    /// Clicks a Details-view column header to sort by `col` (or flip ascending/descending).
    pub fn click_column_header(&mut self, col: Win81SortColumn) {
        if self.sort_col == col {
            self.sort_order = match self.sort_order {
                Win81SortOrder::Ascending => Win81SortOrder::Descending,
                Win81SortOrder::Descending => Win81SortOrder::Ascending,
            };
        } else {
            self.sort_col = col;
            self.sort_order = Win81SortOrder::Ascending;
        }
    }

    /// Resizes a Details-view column header width, clamping to `[min_width_px, 640]`.
    pub fn resize_column(&mut self, col: Win81SortColumn, new_width_px: i32) -> Option<i32> {
        let spec = self.columns.iter_mut().find(|c| c.col == col)?;
        spec.width_px = new_width_px.clamp(spec.min_width_px, 640);
        Some(spec.width_px)
    }

    pub fn set_search_query(&mut self, query: &str) {
        self.search_query = query.trim().to_string();
        self.selected_index = None;
    }

    pub fn clear_search(&mut self) {
        self.search_query.clear();
        self.selected_index = None;
    }

    /// Returns the filtered and sorted entries for the current folder.
    pub fn visible_entries(&self) -> Vec<Win81FileEntry> {
        let q = self.search_query.to_ascii_lowercase();
        let mut items: Vec<Win81FileEntry> = self
            .vfs
            .get(self.current_path())
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|e| q.is_empty() || e.name.to_ascii_lowercase().contains(&q))
            .collect();

        items.sort_by(|a, b| {
            let ord = match self.sort_col {
                Win81SortColumn::Name => a
                    .name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase()),
                Win81SortColumn::DateModified => a.date_modified.cmp(&b.date_modified),
                Win81SortColumn::ItemType => a.item_type.cmp(&b.item_type),
                Win81SortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
            };
            match self.sort_order {
                Win81SortOrder::Ascending => ord,
                Win81SortOrder::Descending => ord.reverse(),
            }
        });
        items
    }

    pub fn select_index(&mut self, idx: usize) -> bool {
        if idx < self.visible_entries().len() {
            self.selected_index = Some(idx);
            return true;
        }
        false
    }

    pub fn open_selected(&mut self) -> bool {
        let Some(idx) = self.selected_index else {
            return false;
        };
        let items = self.visible_entries();
        let Some(entry) = items.get(idx) else {
            return false;
        };
        if entry.is_dir {
            self.navigate(&entry.path)
        } else {
            false
        }
    }

    /// Creates a new folder inside the current directory (when not in `This PC` root).
    pub fn create_new_folder(&mut self, name: &str) -> bool {
        let cur = self.current_path().to_string();
        if cur == "This PC" || cur == "Network" || name.trim().is_empty() {
            return false;
        }
        let clean = name.trim();
        let child_path = if cur.ends_with('\\') {
            format!("{cur}{clean}")
        } else {
            format!(r"{cur}\{clean}")
        };
        let list = self.vfs.entry(cur).or_default();
        if list.iter().any(|e| e.name.eq_ignore_ascii_case(clean)) {
            return false;
        }
        list.push(Self::dir_entry(clean, &child_path, "2026-12-15 12:00"));
        self.vfs.entry(child_path).or_default();
        true
    }

    fn catalog_to_start_item(entry: FullCatalogEntry) -> Win81StartAppItem {
        Win81StartAppItem {
            id: entry.id.to_string(),
            display_name: entry.display_name.to_string(),
            exe_name: entry.exe_name.to_string(),
            launch_token: entry.host_launch_token().to_string(),
            icon_slug: entry.icon_slug.to_string(),
            group: entry.group,
            group_label: entry.group.label(),
        }
    }

    fn build_desktop_icons() -> Vec<Win81DesktopIcon> {
        let mut icons = vec![
            Win81DesktopIcon {
                id: "this_pc".to_string(),
                label: "This PC".to_string(),
                exe_name: "explorer.exe".to_string(),
                target: "This PC".to_string(),
                icon_slug: "computer".to_string(),
                is_system_icon: true,
            },
            Win81DesktopIcon {
                id: "recycle_bin".to_string(),
                label: "Recycle Bin".to_string(),
                exe_name: "explorer.exe".to_string(),
                target: "Recycle Bin".to_string(),
                icon_slug: "recycle_bin".to_string(),
                is_system_icon: true,
            },
        ];

        let mut push_entry = |entry: FullCatalogEntry| {
            if icons.iter().any(|existing| existing.id == entry.id) {
                return;
            }
            icons.push(Win81DesktopIcon {
                id: entry.id.to_string(),
                label: entry.display_name.to_string(),
                exe_name: entry.exe_name.to_string(),
                target: entry.host_launch_token().to_string(),
                icon_slug: entry.icon_slug.to_string(),
                is_system_icon: false,
            });
        };

        for entry in full_app_catalog::desktop_shortcuts_for_edition(WIN81_CATALOG_EDITION_ID) {
            push_entry(entry);
        }
        for required_id in [
            "iexplore",
            "msedge",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "doom",
        ] {
            if let Some(entry) = full_app_catalog::lookup_entry(required_id, WIN81_CATALOG_EDITION_ID)
            {
                push_entry(entry);
            }
        }
        icons
    }

    fn build_start_screen() -> Win81StartScreen {
        let mut pinned_tiles: Vec<Win81StartAppItem> =
            full_app_catalog::pinned_start_apps_for_edition(WIN81_CATALOG_EDITION_ID)
                .into_iter()
                .map(Self::catalog_to_start_item)
                .collect();
        for required_id in [
            "iexplore",
            "msedge",
            "claude",
            "antigravity",
            "vscode",
            "cursor",
            "opencode",
            "vesktop",
            "prism-launcher",
            "doom",
        ] {
            if !pinned_tiles.iter().any(|item| item.id == required_id) {
                if let Some(entry) =
                    full_app_catalog::lookup_entry(required_id, WIN81_CATALOG_EDITION_ID)
                {
                    pinned_tiles.push(Self::catalog_to_start_item(entry));
                }
            }
        }

        let all_apps_grouped: Vec<Win81StartTileGroup> =
            full_app_catalog::all_apps_grouped(WIN81_CATALOG_EDITION_ID)
                .into_iter()
                .map(|section| Win81StartTileGroup {
                    group: section.group,
                    folder_id: section.folder_id,
                    label: section.label,
                    apps: section
                        .entries
                        .into_iter()
                        .map(Self::catalog_to_start_item)
                        .collect(),
                })
                .collect();

        let all_apps: Vec<Win81StartAppItem> =
            full_app_catalog::all_entries_for_edition(WIN81_CATALOG_EDITION_ID)
                .into_iter()
                .map(Self::catalog_to_start_item)
                .collect();

        Win81StartScreen {
            pinned_tiles,
            all_apps_grouped,
            all_apps,
        }
    }

    /// Returns all Desktop icons (system shell icons + curated suite shortcuts).
    pub fn desktop_icons(&self) -> &[Win81DesktopIcon] {
        &self.desktop_icons
    }

    /// Returns the Windows 8.1 Start Screen and Apps view catalog.
    pub fn start_screen(&self) -> &Win81StartScreen {
        &self.start_screen
    }

    /// Returns every application in the Windows 8.1 Apps view (full vibeDOS suite).
    pub fn all_start_apps(&self) -> &[Win81StartAppItem] {
        &self.start_screen.all_apps
    }

    /// Searches the Windows 8.1 Start Screen app catalog.
    pub fn search_start_apps(&self, query: &str, max_results: usize) -> Vec<Win81StartAppItem> {
        full_app_catalog::search_catalog(query, WIN81_CATALOG_EDITION_ID, max_results)
            .into_iter()
            .map(Self::catalog_to_start_item)
            .collect()
    }

    pub fn status_text(&self) -> String {
        let count = self.visible_entries().len();
        if self.selected_index.is_some() {
            format!("{count} items | 1 item selected")
        } else {
            format!("{count} items")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win81_this_pc_has_six_special_folders_and_c_drive_only() {
        let exp = Win81Explorer::new();
        assert_eq!(exp.current_path(), "This PC");
        assert_eq!(exp.metrics.corner_radius_px, 0);
        assert_eq!(exp.metrics.file_tab_accent_rgb, 0x1979CA);

        let entries = exp.visible_entries();
        assert_eq!(entries.len(), 7);
        for expected in ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Videos"] {
            assert!(entries.iter().any(|e| e.name == expected && e.is_dir && !e.is_drive));
        }
        let drives: Vec<_> = entries.iter().filter(|e| e.is_drive).collect();
        assert_eq!(drives.len(), 1);
        assert_eq!(drives[0].name, "Local Disk (C:)");
        assert!(
            !entries.iter().any(|e| e.name.contains("D:") || e.path.contains("D:")),
            "must never contain fake D: drive"
        );
        assert!(
            !exp.nav_nodes.iter().any(|n| n.label.contains("D:") || n.path.contains("D:")),
            "nav tree must never contain fake D: drive"
        );
    }

    #[test]
    fn win81_ribbon_navigation_breadcrumbs_and_search() {
        let mut exp = Win81Explorer::new();
        exp.select_ribbon_tab(Win81RibbonTab::View);
        assert_eq!(exp.active_tab, Win81RibbonTab::View);
        assert!(exp.ribbon_commands().contains(&"Navigation pane"));
        exp.toggle_ribbon_collapsed();
        assert!(exp.ribbon_collapsed);

        assert!(exp.navigate(r"C:\Users\Darcy Reed\Documents"));
        assert_eq!(
            exp.breadcrumbs(),
            vec!["This PC", "Local Disk (C:)", "Users", "Darcy Reed", "Documents"]
        );
        assert!(exp.can_go_back());
        assert!(exp.can_go_up());

        exp.set_search_query("readme");
        let filtered = exp.visible_entries();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].name, "Readme.txt");
        exp.clear_search();
        assert_eq!(exp.visible_entries().len(), 2);

        assert!(exp.go_up());
        assert_eq!(exp.current_path(), r"C:\Users\Darcy Reed");
        assert!(exp.go_back());
        assert_eq!(exp.current_path(), r"C:\Users\Darcy Reed\Documents");
        assert!(exp.go_forward());
        assert_eq!(exp.current_path(), r"C:\Users\Darcy Reed");
    }

    #[test]
    fn win81_column_sort_resize_nav_tree_collapse_and_new_folder() {
        let mut exp = Win81Explorer::new();
        assert!(exp.click_nav_node("pc_documents"));
        assert_eq!(exp.current_path(), r"C:\Users\Darcy Reed\Documents");

        // Sort by Size ascending then descending.
        exp.click_column_header(Win81SortColumn::Size);
        let asc = exp.visible_entries();
        assert_eq!(asc[0].name, "Readme.txt");
        exp.click_column_header(Win81SortColumn::Size);
        let desc = exp.visible_entries();
        assert_eq!(desc[0].name, "Budget.xlsx");

        // Column resize respects min_width_px.
        assert_eq!(exp.resize_column(Win81SortColumn::Name, 40), Some(80));
        assert_eq!(exp.resize_column(Win81SortColumn::Name, 310), Some(310));

        // Collapsing "This PC" hides its child nav nodes.
        let before_count = exp.visible_nav_nodes().len();
        assert!(exp.toggle_nav_node("this_pc"));
        let after_count = exp.visible_nav_nodes().len();
        assert!(after_count < before_count);

        // Creating a new folder updates entries and status text.
        assert!(exp.create_new_folder("Projects"));
        assert!(exp.visible_entries().iter().any(|e| e.name == "Projects" && e.is_dir));
        assert!(exp.select_index(0));
        assert_eq!(exp.status_text(), "3 items | 1 item selected");
    }

    #[test]
    fn win81_start_screen_and_desktop_expose_full_vibedos_suite() {
        let mut exp = Win81Explorer::new();

        // Full Start Screen Apps view covers all 133 catalog apps across all 7 groups.
        let catalog_total =
            full_app_catalog::all_entries_for_edition(WIN81_CATALOG_EDITION_ID).len();
        assert_eq!(exp.all_start_apps().len(), catalog_total);
        assert!(exp.all_start_apps().len() >= 130);
        assert_eq!(exp.start_screen().all_apps_grouped.len(), 7);
        let grouped_total: usize = exp
            .start_screen()
            .all_apps_grouped
            .iter()
            .map(|g| g.apps.len())
            .sum();
        assert_eq!(grouped_total, catalog_total);

        for required_id in [
            "iexplore",
            "msedge",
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
            "cavestory",
            "dev-cpp",
            "notepadpp",
            "idafree",
            "audacity",
            "blender",
            "inkscape",
        ] {
            assert!(
                exp.all_start_apps().iter().any(|a| a.id == required_id),
                "Win8.1 Start Screen missing app {required_id}"
            );
        }

        // Desktop icons include system shell icons and key suite shortcuts.
        let desktop = exp.desktop_icons();
        for required_desktop in [
            "this_pc",
            "recycle_bin",
            "iexplore",
            "msedge",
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
                desktop.iter().any(|d| d.id == required_desktop),
                "Win8.1 Desktop missing icon {required_desktop}"
            );
        }

        // Navigating to Desktop in File Explorer shows the .lnk shortcuts.
        assert!(exp.navigate(r"C:\Users\Darcy Reed\Desktop"));
        let files = exp.visible_entries();
        assert!(files.iter().any(|f| f.name == "Claude.lnk"));
        assert!(files.iter().any(|f| f.name == "Antigravity.lnk"));
        assert!(files.iter().any(|f| f.name == "Internet Explorer.lnk"));

        // Start Screen search resolves modern and classic apps.
        assert!(exp.search_start_apps("claude", 5).iter().any(|a| a.id == "claude"));
        assert!(exp
            .search_start_apps("antigravity", 5)
            .iter()
            .any(|a| a.id == "antigravity"));
        assert!(exp.search_start_apps("doom", 5).iter().any(|a| a.id == "doom"));
    }
}
