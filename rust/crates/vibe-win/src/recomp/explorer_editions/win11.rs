//! 1:1 Rust port of Windows 11 File Explorer (`explorer.exe`, `CabinetWClass` / `ShellTabWindowClass`).
//!
//! Reference: `c_ref/explorer_win11.c`.
//! Models authentic Windows 11 22H2/23H2 File Explorer:
//! - Multi-tab Mica Alt tab strip (`new_tab`, `close_tab`, `switch_tab`)
//! - Navigation bar with Back, Forward, Up, Refresh, rounded breadcrumb bar, and Search box
//! - Mica Command Bar (`New`, `Cut`, `Copy`, `Paste`, `Rename`, `Share`, `Delete`, `Sort`, `View`)
//! - Collapsible Navigation Tree (`Home`, `Gallery`, `This PC` with `Local Disk (C:)` only, zero fake `D:`)
//! - Details / Icons / Tiles / List / Compact views, column sort (Name/Date/Type/Size asc/desc), column resize.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use crate::full_app_catalog::{self, AppMenuGroup, FullCatalogEntry};

pub const WIN11_CATALOG_EDITION_ID: u32 = 12;

pub const EXPLORER_WIN11_TAB_BAR_H: i32 = 40;
pub const EXPLORER_WIN11_NAV_BAR_H: i32 = 44;
pub const EXPLORER_WIN11_CMD_BAR_H: i32 = 48;
pub const EXPLORER_WIN11_NAV_PANE_W: i32 = 220;
pub const EXPLORER_WIN11_STATUS_BAR_H: i32 = 26;
pub const EXPLORER_WIN11_CORNER_RADIUS_PX: i32 = 8;
pub const EXPLORER_WIN11_MAX_TABS: usize = 16;
pub const EXPLORER_WIN11_MIN_COL_W: i32 = 60;
pub const EXPLORER_WIN11_MAX_COL_W: i32 = 640;

pub const EXPLORER_WIN11_COMMAND_BAR_LABELS: [&str; 9] = [
    "New", "Cut", "Copy", "Paste", "Rename", "Share", "Delete", "Sort", "View",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerWin11ViewMode {
    Details,
    LargeIcons,
    MediumIcons,
    Tiles,
    List,
    Compact,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerWin11SortColumn {
    Name,
    DateModified,
    Type,
    Size,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerWin11ClipboardOp {
    Copy,
    Cut,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11Metrics {
    pub tab_bar_h: i32,
    pub nav_bar_h: i32,
    pub cmd_bar_h: i32,
    pub nav_pane_w: i32,
    pub status_bar_h: i32,
    pub corner_radius_px: i32,
    pub has_tabs: bool,
    pub has_mica_command_bar: bool,
    pub has_home_and_gallery: bool,
    pub has_ribbon: bool,
    pub has_classic_menubar: bool,
}

impl ExplorerWin11Metrics {
    pub const AUTHENTIC: Self = Self {
        tab_bar_h: EXPLORER_WIN11_TAB_BAR_H,
        nav_bar_h: EXPLORER_WIN11_NAV_BAR_H,
        cmd_bar_h: EXPLORER_WIN11_CMD_BAR_H,
        nav_pane_w: EXPLORER_WIN11_NAV_PANE_W,
        status_bar_h: EXPLORER_WIN11_STATUS_BAR_H,
        corner_radius_px: EXPLORER_WIN11_CORNER_RADIUS_PX,
        has_tabs: true,
        has_mica_command_bar: true,
        has_home_and_gallery: true,
        has_ribbon: false,
        has_classic_menubar: false,
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExplorerWin11Column {
    pub kind: ExplorerWin11SortColumn,
    pub label: &'static str,
    pub width_px: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11Item {
    pub name: String,
    pub path: String,
    pub item_type: String,
    pub size_bytes: u64,
    pub modified_epoch: u64,
    pub is_folder: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11NavNode {
    pub label: String,
    pub path: String,
    pub depth: u8,
    pub has_children: bool,
    pub expanded: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11Tab {
    pub id: u32,
    pub title: String,
    pub current_path: String,
    pub back_stack: Vec<String>,
    pub forward_stack: Vec<String>,
    pub search_query: String,
    pub selected_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11Clipboard {
    pub op: ExplorerWin11ClipboardOp,
    pub source_dir: String,
    pub items: Vec<ExplorerWin11Item>,
}

/// Desktop shortcut or shell system icon shown on the Windows 11 Desktop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11DesktopIcon {
    pub id: String,
    pub label: String,
    pub exe_name: String,
    pub target: String,
    pub icon_slug: String,
    pub is_system_icon: bool,
}

/// Launchable application entry exposed in the Windows 11 Start Menu and All Apps list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11StartAppItem {
    pub id: String,
    pub display_name: String,
    pub exe_name: String,
    pub launch_token: String,
    pub icon_slug: String,
    pub group: AppMenuGroup,
    pub group_label: &'static str,
}

/// Alphabetical section (`#`, `A`..`Z`) in the Windows 11 Start Menu All Apps list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11AllAppsSection {
    pub header: char,
    pub apps: Vec<ExplorerWin11StartAppItem>,
}

/// Category group section in the Windows 11 Start Menu catalog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11AppGroupSection {
    pub group: AppMenuGroup,
    pub folder_id: &'static str,
    pub label: &'static str,
    pub apps: Vec<ExplorerWin11StartAppItem>,
}

/// Complete Windows 11 Start Menu state (Pinned Apps + Alphabetical All Apps + Category Groups).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerWin11StartMenu {
    pub pinned_apps: Vec<ExplorerWin11StartAppItem>,
    pub all_apps_alphabetical: Vec<ExplorerWin11AllAppsSection>,
    pub all_apps_grouped: Vec<ExplorerWin11AppGroupSection>,
    pub all_apps: Vec<ExplorerWin11StartAppItem>,
}

#[derive(Debug, Clone)]
pub struct ExplorerWin11App {
    pub metrics: ExplorerWin11Metrics,
    pub tabs: Vec<ExplorerWin11Tab>,
    pub active_tab: usize,
    next_tab_id: u32,
    pub view_mode: ExplorerWin11ViewMode,
    pub sort_column: ExplorerWin11SortColumn,
    pub sort_ascending: bool,
    pub columns: Vec<ExplorerWin11Column>,
    pub nav_nodes: Vec<ExplorerWin11NavNode>,
    pub folders: BTreeMap<String, Vec<ExplorerWin11Item>>,
    pub desktop_icons: Vec<ExplorerWin11DesktopIcon>,
    pub start_menu: ExplorerWin11StartMenu,
    pub clipboard: Option<ExplorerWin11Clipboard>,
    pub last_status: String,
}

impl Default for ExplorerWin11App {
    fn default() -> Self {
        Self::new()
    }
}

pub fn explorer_win11_clamp_column_width(width_px: i32) -> i32 {
    width_px.clamp(EXPLORER_WIN11_MIN_COL_W, EXPLORER_WIN11_MAX_COL_W)
}

pub fn explorer_win11_next_active_tab_after_close(
    active_idx: usize,
    closed_idx: usize,
    remaining_count: usize,
) -> usize {
    if remaining_count == 0 {
        return 0;
    }
    if closed_idx < active_idx {
        active_idx - 1
    } else if active_idx >= remaining_count {
        remaining_count - 1
    } else {
        active_idx
    }
}

fn tab_title_for_path(path: &str) -> String {
    match path {
        "Home" | "Gallery" | "This PC" => path.to_string(),
        "C:\\" => "Local Disk (C:)".to_string(),
        other => other
            .trim_end_matches('\\')
            .rsplit('\\')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(other)
            .to_string(),
    }
}

fn parent_path_of(path: &str) -> Option<String> {
    match path {
        "Home" | "Gallery" | "This PC" => None,
        "C:\\" => Some("This PC".to_string()),
        other => {
            let trimmed = other.trim_end_matches('\\');
            if let Some(pos) = trimmed.rfind('\\') {
                if pos <= 2 {
                    Some("C:\\".to_string())
                } else {
                    Some(trimmed[..pos].to_string())
                }
            } else {
                Some("This PC".to_string())
            }
        }
    }
}

impl ExplorerWin11App {
    pub fn new() -> Self {
        let mut folders: BTreeMap<String, Vec<ExplorerWin11Item>> = BTreeMap::new();
        folders.insert(
            "Home".to_string(),
            vec![
                ExplorerWin11Item {
                    name: "Desktop".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Desktop".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_200_000,
                    is_folder: true,
                },
                ExplorerWin11Item {
                    name: "Downloads".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Downloads".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_200_100,
                    is_folder: true,
                },
                ExplorerWin11Item {
                    name: "Documents".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Documents".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_200_200,
                    is_folder: true,
                },
                ExplorerWin11Item {
                    name: "Pictures".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Pictures".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_200_300,
                    is_folder: true,
                },
            ],
        );
        folders.insert(
            "Gallery".to_string(),
            vec![
                ExplorerWin11Item {
                    name: "wallpaper.png".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Pictures\\wallpaper.png".to_string(),
                    item_type: "PNG File".to_string(),
                    size_bytes: 482_304,
                    modified_epoch: 1_734_180_000,
                    is_folder: false,
                },
                ExplorerWin11Item {
                    name: "avatar.png".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Pictures\\avatar.png".to_string(),
                    item_type: "PNG File".to_string(),
                    size_bytes: 28_672,
                    modified_epoch: 1_734_190_000,
                    is_folder: false,
                },
            ],
        );
        folders.insert(
            "This PC".to_string(),
            vec![ExplorerWin11Item {
                name: "Local Disk (C:)".to_string(),
                path: "C:\\".to_string(),
                item_type: "Local Disk".to_string(),
                size_bytes: 64_424_509_440,
                modified_epoch: 1_734_000_000,
                is_folder: true,
            }],
        );
        folders.insert(
            "C:\\".to_string(),
            vec![
                ExplorerWin11Item {
                    name: "Program Files".to_string(),
                    path: "C:\\Program Files".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_100_000,
                    is_folder: true,
                },
                ExplorerWin11Item {
                    name: "Users".to_string(),
                    path: "C:\\Users".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_110_000,
                    is_folder: true,
                },
                ExplorerWin11Item {
                    name: "Windows".to_string(),
                    path: "C:\\Windows".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_120_000,
                    is_folder: true,
                },
            ],
        );
        folders.insert(
            "C:\\Users".to_string(),
            vec![ExplorerWin11Item {
                name: "Darcy Reed".to_string(),
                path: "C:\\Users\\Darcy Reed".to_string(),
                item_type: "File folder".to_string(),
                size_bytes: 0,
                modified_epoch: 1_734_150_000,
                is_folder: true,
            }],
        );
        folders.insert(
            "C:\\Users\\Darcy Reed".to_string(),
            vec![
                ExplorerWin11Item {
                    name: "Desktop".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Desktop".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_160_000,
                    is_folder: true,
                },
                ExplorerWin11Item {
                    name: "Documents".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Documents".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_161_000,
                    is_folder: true,
                },
                ExplorerWin11Item {
                    name: "Downloads".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Downloads".to_string(),
                    item_type: "File folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_734_162_000,
                    is_folder: true,
                },
                ExplorerWin11Item {
                    name: "notes.txt".to_string(),
                    path: "C:\\Users\\Darcy Reed\\notes.txt".to_string(),
                    item_type: "Text Document".to_string(),
                    size_bytes: 1_024,
                    modified_epoch: 1_734_165_000,
                    is_folder: false,
                },
            ],
        );
        folders.insert(
            "C:\\Users\\Darcy Reed\\Documents".to_string(),
            vec![
                ExplorerWin11Item {
                    name: "readme.txt".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Documents\\readme.txt".to_string(),
                    item_type: "Text Document".to_string(),
                    size_bytes: 2_048,
                    modified_epoch: 1_734_170_000,
                    is_folder: false,
                },
                ExplorerWin11Item {
                    name: "budget.csv".to_string(),
                    path: "C:\\Users\\Darcy Reed\\Documents\\budget.csv".to_string(),
                    item_type: "CSV File".to_string(),
                    size_bytes: 12_288,
                    modified_epoch: 1_734_195_000,
                    is_folder: false,
                },
            ],
        );
        let desktop_icons = Self::build_desktop_icons();
        let start_menu = Self::build_start_menu();
        let desktop_entries: Vec<ExplorerWin11Item> = desktop_icons
            .iter()
            .filter(|icon| !icon.is_system_icon)
            .map(|icon| {
                let lnk_name = format!("{}.lnk", icon.label);
                let lnk_path = format!("C:\\Users\\Darcy Reed\\Desktop\\{lnk_name}");
                ExplorerWin11Item {
                    name: lnk_name,
                    path: lnk_path,
                    item_type: "Shortcut".to_string(),
                    size_bytes: 1_024,
                    modified_epoch: 1_734_200_000,
                    is_folder: false,
                }
            })
            .collect();
        folders.insert("C:\\Users\\Darcy Reed\\Desktop".to_string(), desktop_entries);
        folders.insert("C:\\Users\\Darcy Reed\\Downloads".to_string(), Vec::new());
        folders.insert("C:\\Users\\Darcy Reed\\Pictures".to_string(), Vec::new());
        folders.insert("C:\\Program Files".to_string(), Vec::new());
        folders.insert("C:\\Windows".to_string(), Vec::new());

        let nav_nodes = vec![
            ExplorerWin11NavNode {
                label: "Home".to_string(),
                path: "Home".to_string(),
                depth: 0,
                has_children: false,
                expanded: false,
            },
            ExplorerWin11NavNode {
                label: "Gallery".to_string(),
                path: "Gallery".to_string(),
                depth: 0,
                has_children: false,
                expanded: false,
            },
            ExplorerWin11NavNode {
                label: "This PC".to_string(),
                path: "This PC".to_string(),
                depth: 0,
                has_children: true,
                expanded: true,
            },
            ExplorerWin11NavNode {
                label: "Local Disk (C:)".to_string(),
                path: "C:\\".to_string(),
                depth: 1,
                has_children: true,
                expanded: true,
            },
            ExplorerWin11NavNode {
                label: "Program Files".to_string(),
                path: "C:\\Program Files".to_string(),
                depth: 2,
                has_children: false,
                expanded: false,
            },
            ExplorerWin11NavNode {
                label: "Users".to_string(),
                path: "C:\\Users".to_string(),
                depth: 2,
                has_children: false,
                expanded: false,
            },
            ExplorerWin11NavNode {
                label: "Windows".to_string(),
                path: "C:\\Windows".to_string(),
                depth: 2,
                has_children: false,
                expanded: false,
            },
        ];

        Self {
            metrics: ExplorerWin11Metrics::AUTHENTIC,
            tabs: vec![ExplorerWin11Tab {
                id: 1,
                title: "Home".to_string(),
                current_path: "Home".to_string(),
                back_stack: Vec::new(),
                forward_stack: Vec::new(),
                search_query: String::new(),
                selected_paths: Vec::new(),
            }],
            active_tab: 0,
            next_tab_id: 2,
            view_mode: ExplorerWin11ViewMode::Details,
            sort_column: ExplorerWin11SortColumn::Name,
            sort_ascending: true,
            columns: vec![
                ExplorerWin11Column {
                    kind: ExplorerWin11SortColumn::Name,
                    label: "Name",
                    width_px: 260,
                },
                ExplorerWin11Column {
                    kind: ExplorerWin11SortColumn::DateModified,
                    label: "Date modified",
                    width_px: 140,
                },
                ExplorerWin11Column {
                    kind: ExplorerWin11SortColumn::Type,
                    label: "Type",
                    width_px: 120,
                },
                ExplorerWin11Column {
                    kind: ExplorerWin11SortColumn::Size,
                    label: "Size",
                    width_px: 90,
                },
            ],
            nav_nodes,
            folders,
            desktop_icons,
            start_menu,
            clipboard: None,
            last_status: "Ready".to_string(),
        }
    }

    pub fn current_tab(&self) -> &ExplorerWin11Tab {
        &self.tabs[self.active_tab]
    }

    pub fn current_tab_mut(&mut self) -> &mut ExplorerWin11Tab {
        &mut self.tabs[self.active_tab]
    }

    pub fn new_tab(&mut self, initial_path: Option<&str>) -> Option<usize> {
        if self.tabs.len() >= EXPLORER_WIN11_MAX_TABS {
            return None;
        }
        let path = initial_path.unwrap_or("Home").to_string();
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        let title = tab_title_for_path(&path);
        self.tabs.push(ExplorerWin11Tab {
            id,
            title,
            current_path: path,
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            search_query: String::new(),
            selected_paths: Vec::new(),
        });
        self.active_tab = self.tabs.len() - 1;
        Some(self.active_tab)
    }

    pub fn switch_tab(&mut self, index: usize) -> bool {
        if index < self.tabs.len() {
            self.active_tab = index;
            true
        } else {
            false
        }
    }

    pub fn close_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() || self.tabs.len() <= 1 {
            return false;
        }
        self.tabs.remove(index);
        self.active_tab =
            explorer_win11_next_active_tab_after_close(self.active_tab, index, self.tabs.len());
        true
    }

    pub fn navigate(&mut self, path: &str) -> bool {
        let target = path.to_string();
        if self.current_tab().current_path == target {
            return false;
        }
        let prev = self.current_tab().current_path.clone();
        let tab = self.current_tab_mut();
        tab.back_stack.push(prev);
        tab.forward_stack.clear();
        tab.current_path = target.clone();
        tab.title = tab_title_for_path(&target);
        tab.search_query.clear();
        tab.selected_paths.clear();
        true
    }

    pub fn go_back(&mut self) -> bool {
        let tab = self.current_tab_mut();
        let Some(prev) = tab.back_stack.pop() else {
            return false;
        };
        let cur = tab.current_path.clone();
        tab.forward_stack.push(cur);
        tab.current_path = prev.clone();
        tab.title = tab_title_for_path(&prev);
        tab.selected_paths.clear();
        true
    }

    pub fn go_forward(&mut self) -> bool {
        let tab = self.current_tab_mut();
        let Some(next) = tab.forward_stack.pop() else {
            return false;
        };
        let cur = tab.current_path.clone();
        tab.back_stack.push(cur);
        tab.current_path = next.clone();
        tab.title = tab_title_for_path(&next);
        tab.selected_paths.clear();
        true
    }

    pub fn go_up(&mut self) -> bool {
        let Some(parent) = parent_path_of(&self.current_tab().current_path) else {
            return false;
        };
        self.navigate(&parent)
    }

    pub fn refresh(&mut self) {
        self.last_status = format!("Refreshed {}", self.current_tab().current_path);
    }

    pub fn breadcrumbs(&self) -> Vec<(String, String)> {
        let cur = self.current_tab().current_path.as_str();
        match cur {
            "Home" => vec![("Home".to_string(), "Home".to_string())],
            "Gallery" => vec![("Gallery".to_string(), "Gallery".to_string())],
            "This PC" => vec![("This PC".to_string(), "This PC".to_string())],
            _ => {
                let mut crumbs = vec![
                    ("This PC".to_string(), "This PC".to_string()),
                    ("Local Disk (C:)".to_string(), "C:\\".to_string()),
                ];
                let rest = cur.strip_prefix("C:\\").unwrap_or("");
                let mut acc = "C:".to_string();
                for seg in rest.split('\\').filter(|s| !s.is_empty()) {
                    acc.push('\\');
                    acc.push_str(seg);
                    crumbs.push((seg.to_string(), acc.clone()));
                }
                crumbs
            }
        }
    }

    pub fn click_breadcrumb(&mut self, index: usize) -> bool {
        let crumbs = self.breadcrumbs();
        let Some((_, path)) = crumbs.get(index) else {
            return false;
        };
        self.navigate(path)
    }

    pub fn set_search_query(&mut self, query: &str) {
        self.current_tab_mut().search_query = query.to_string();
    }

    pub fn select_item(&mut self, path: &str) {
        self.current_tab_mut().selected_paths = vec![path.to_string()];
    }

    pub fn set_view_mode(&mut self, mode: ExplorerWin11ViewMode) {
        self.view_mode = mode;
        self.last_status = format!("View changed to {:?}", mode);
    }

    pub fn sort_by(&mut self, column: ExplorerWin11SortColumn) {
        if self.sort_column == column {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = column;
            self.sort_ascending = true;
        }
    }

    pub fn resize_column(&mut self, column: ExplorerWin11SortColumn, new_width: i32) -> bool {
        if let Some(col) = self.columns.iter_mut().find(|c| c.kind == column) {
            col.width_px = explorer_win11_clamp_column_width(new_width);
            true
        } else {
            false
        }
    }

    pub fn visible_items(&self) -> Vec<ExplorerWin11Item> {
        let tab = self.current_tab();
        let needle = tab.search_query.trim().to_ascii_lowercase();
        let mut items: Vec<ExplorerWin11Item> = self
            .folders
            .get(&tab.current_path)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|it| needle.is_empty() || it.name.to_ascii_lowercase().contains(&needle))
            .collect();

        let col = self.sort_column;
        let asc = self.sort_ascending;
        items.sort_by(|a, b| {
            let folder_ord = b.is_folder.cmp(&a.is_folder);
            if folder_ord != std::cmp::Ordering::Equal {
                return folder_ord;
            }
            let ord = match col {
                ExplorerWin11SortColumn::Name => {
                    a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase())
                }
                ExplorerWin11SortColumn::DateModified => a.modified_epoch.cmp(&b.modified_epoch),
                ExplorerWin11SortColumn::Type => a
                    .item_type
                    .to_ascii_lowercase()
                    .cmp(&b.item_type.to_ascii_lowercase()),
                ExplorerWin11SortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
            };
            if asc { ord } else { ord.reverse() }
        });
        items
    }

    pub fn toggle_nav_node(&mut self, path: &str) -> bool {
        if let Some(node) = self
            .nav_nodes
            .iter_mut()
            .find(|n| n.path == path && n.has_children)
        {
            node.expanded = !node.expanded;
            true
        } else {
            false
        }
    }

    pub fn visible_nav_nodes(&self) -> Vec<&ExplorerWin11NavNode> {
        let mut out = Vec::new();
        let mut collapsed_depth: Option<u8> = None;
        for node in &self.nav_nodes {
            if let Some(cd) = collapsed_depth {
                if node.depth > cd {
                    continue;
                }
                collapsed_depth = None;
            }
            out.push(node);
            if node.has_children && !node.expanded {
                collapsed_depth = Some(node.depth);
            }
        }
        out
    }

    pub fn cmd_new_folder(&mut self, name: &str) -> bool {
        let cur = self.current_tab().current_path.clone();
        if matches!(cur.as_str(), "Home" | "Gallery" | "This PC") {
            return false;
        }
        let clean = name.trim();
        if clean.is_empty() {
            return false;
        }
        let child_path = if cur.ends_with('\\') {
            format!("{cur}{clean}")
        } else {
            format!("{cur}\\{clean}")
        };
        let entry = self.folders.entry(cur).or_default();
        if entry.iter().any(|i| i.name.eq_ignore_ascii_case(clean)) {
            return false;
        }
        entry.push(ExplorerWin11Item {
            name: clean.to_string(),
            path: child_path.clone(),
            item_type: "File folder".to_string(),
            size_bytes: 0,
            modified_epoch: 1_734_250_000,
            is_folder: true,
        });
        self.folders.entry(child_path.clone()).or_default();
        self.select_item(&child_path);
        self.last_status = format!("Created folder {clean}");
        true
    }

    pub fn cmd_copy_or_cut(&mut self, op: ExplorerWin11ClipboardOp) -> bool {
        let cur = self.current_tab().current_path.clone();
        let selected = self.current_tab().selected_paths.clone();
        if selected.is_empty() {
            return false;
        }
        let items: Vec<ExplorerWin11Item> = self
            .folders
            .get(&cur)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|i| selected.contains(&i.path))
            .collect();
        if items.is_empty() {
            return false;
        }
        self.clipboard = Some(ExplorerWin11Clipboard {
            op,
            source_dir: cur,
            items,
        });
        self.last_status = match op {
            ExplorerWin11ClipboardOp::Copy => "Copied selection".to_string(),
            ExplorerWin11ClipboardOp::Cut => "Cut selection".to_string(),
        };
        true
    }

    pub fn cmd_paste(&mut self) -> bool {
        let Some(clip) = self.clipboard.clone() else {
            return false;
        };
        let dest = self.current_tab().current_path.clone();
        if matches!(dest.as_str(), "Home" | "Gallery" | "This PC") {
            return false;
        }
        for item in &clip.items {
            let new_path = if dest.ends_with('\\') {
                format!("{dest}{}", item.name)
            } else {
                format!("{dest}\\{}", item.name)
            };
            let mut cloned = item.clone();
            cloned.path = new_path;
            let dest_list = self.folders.entry(dest.clone()).or_default();
            if !dest_list
                .iter()
                .any(|existing| existing.name.eq_ignore_ascii_case(&cloned.name))
            {
                dest_list.push(cloned);
            }
        }
        if clip.op == ExplorerWin11ClipboardOp::Cut && clip.source_dir != dest {
            if let Some(src_list) = self.folders.get_mut(&clip.source_dir) {
                src_list.retain(|i| !clip.items.iter().any(|c| c.path == i.path));
            }
            self.clipboard = None;
        }
        self.last_status = format!("Pasted {} item(s)", clip.items.len());
        true
    }

    pub fn cmd_rename_selected(&mut self, new_name: &str) -> bool {
        let clean = new_name.trim();
        if clean.is_empty() {
            return false;
        }
        let cur = self.current_tab().current_path.clone();
        let Some(sel_path) = self.current_tab().selected_paths.first().cloned() else {
            return false;
        };
        let new_path = if cur.ends_with('\\') {
            format!("{cur}{clean}")
        } else {
            format!("{cur}\\{clean}")
        };
        let Some(list) = self.folders.get_mut(&cur) else {
            return false;
        };
        if let Some(item) = list.iter_mut().find(|i| i.path == sel_path) {
            item.name = clean.to_string();
            item.path = new_path.clone();
            self.select_item(&new_path);
            self.last_status = format!("Renamed to {clean}");
            true
        } else {
            false
        }
    }

    pub fn cmd_delete_selected(&mut self) -> bool {
        let cur = self.current_tab().current_path.clone();
        let selected = self.current_tab().selected_paths.clone();
        if selected.is_empty() {
            return false;
        }
        let Some(list) = self.folders.get_mut(&cur) else {
            return false;
        };
        let before = list.len();
        list.retain(|i| !selected.contains(&i.path));
        if list.len() == before {
            return false;
        }
        self.current_tab_mut().selected_paths.clear();
        self.last_status = "Deleted selection".to_string();
        true
    }

    pub fn cmd_share_selected(&mut self) -> bool {
        let count = self.current_tab().selected_paths.len();
        if count == 0 {
            return false;
        }
        self.last_status = format!("Share sheet opened for {count} item(s)");
        true
    }

    fn catalog_to_start_item(entry: FullCatalogEntry) -> ExplorerWin11StartAppItem {
        ExplorerWin11StartAppItem {
            id: entry.id.to_string(),
            display_name: entry.display_name.to_string(),
            exe_name: entry.exe_name.to_string(),
            launch_token: entry.host_launch_token().to_string(),
            icon_slug: entry.icon_slug.to_string(),
            group: entry.group,
            group_label: entry.group.label(),
        }
    }

    fn build_desktop_icons() -> Vec<ExplorerWin11DesktopIcon> {
        let mut icons = vec![
            ExplorerWin11DesktopIcon {
                id: "this_pc".to_string(),
                label: "This PC".to_string(),
                exe_name: "explorer.exe".to_string(),
                target: "This PC".to_string(),
                icon_slug: "computer".to_string(),
                is_system_icon: true,
            },
            ExplorerWin11DesktopIcon {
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
            icons.push(ExplorerWin11DesktopIcon {
                id: entry.id.to_string(),
                label: entry.display_name.to_string(),
                exe_name: entry.exe_name.to_string(),
                target: entry.host_launch_token().to_string(),
                icon_slug: entry.icon_slug.to_string(),
                is_system_icon: false,
            });
        };

        for entry in full_app_catalog::desktop_shortcuts_for_edition(WIN11_CATALOG_EDITION_ID) {
            push_entry(entry);
        }
        for required_id in [
            "msedge",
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
            if let Some(entry) = full_app_catalog::lookup_entry(required_id, WIN11_CATALOG_EDITION_ID)
            {
                push_entry(entry);
            }
        }
        icons
    }

    fn build_start_menu() -> ExplorerWin11StartMenu {
        let mut pinned_apps: Vec<ExplorerWin11StartAppItem> =
            full_app_catalog::pinned_start_apps_for_edition(WIN11_CATALOG_EDITION_ID)
                .into_iter()
                .map(Self::catalog_to_start_item)
                .collect();
        for required_id in [
            "msedge",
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
            if !pinned_apps.iter().any(|item| item.id == required_id) {
                if let Some(entry) =
                    full_app_catalog::lookup_entry(required_id, WIN11_CATALOG_EDITION_ID)
                {
                    pinned_apps.push(Self::catalog_to_start_item(entry));
                }
            }
        }

        let all_apps_alphabetical: Vec<ExplorerWin11AllAppsSection> =
            full_app_catalog::all_apps_alphabetical(WIN11_CATALOG_EDITION_ID)
                .into_iter()
                .map(|sec| ExplorerWin11AllAppsSection {
                    header: sec.header,
                    apps: sec
                        .entries
                        .into_iter()
                        .map(Self::catalog_to_start_item)
                        .collect(),
                })
                .collect();

        let all_apps_grouped: Vec<ExplorerWin11AppGroupSection> =
            full_app_catalog::all_apps_grouped(WIN11_CATALOG_EDITION_ID)
                .into_iter()
                .map(|sec| ExplorerWin11AppGroupSection {
                    group: sec.group,
                    folder_id: sec.folder_id,
                    label: sec.label,
                    apps: sec
                        .entries
                        .into_iter()
                        .map(Self::catalog_to_start_item)
                        .collect(),
                })
                .collect();

        let all_apps: Vec<ExplorerWin11StartAppItem> =
            full_app_catalog::all_entries_for_edition(WIN11_CATALOG_EDITION_ID)
                .into_iter()
                .map(Self::catalog_to_start_item)
                .collect();

        ExplorerWin11StartMenu {
            pinned_apps,
            all_apps_alphabetical,
            all_apps_grouped,
            all_apps,
        }
    }

    /// Returns all Desktop icons (system shell icons + curated suite shortcuts).
    pub fn desktop_icons(&self) -> &[ExplorerWin11DesktopIcon] {
        &self.desktop_icons
    }

    /// Returns the Windows 11 Start Menu state (Pinned Apps + All Apps).
    pub fn start_menu(&self) -> &ExplorerWin11StartMenu {
        &self.start_menu
    }

    /// Returns every application in the Windows 11 Start Menu All Apps list.
    pub fn all_start_apps(&self) -> &[ExplorerWin11StartAppItem] {
        &self.start_menu.all_apps
    }

    /// Searches the Windows 11 Start Menu app catalog.
    pub fn search_start_apps(&self, query: &str, max_results: usize) -> Vec<ExplorerWin11StartAppItem> {
        full_app_catalog::search_catalog(query, WIN11_CATALOG_EDITION_ID, max_results)
            .into_iter()
            .map(Self::catalog_to_start_item)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win11_explorer_metrics_and_no_fake_d_drive() {
        let app = ExplorerWin11App::new();
        assert_eq!(app.metrics, ExplorerWin11Metrics::AUTHENTIC);
        assert!(app.metrics.has_tabs);
        assert!(app.metrics.has_mica_command_bar);
        assert!(app.metrics.has_home_and_gallery);
        assert!(!app.metrics.has_ribbon);
        assert!(!app.metrics.has_classic_menubar);
        assert_eq!(EXPLORER_WIN11_COMMAND_BAR_LABELS.len(), 9);

        // This PC must contain Local Disk (C:) and zero fake D: drive.
        let this_pc = app.folders.get("This PC").expect("This PC folder");
        assert_eq!(this_pc.len(), 1);
        assert_eq!(this_pc[0].name, "Local Disk (C:)");
        assert!(!app.nav_nodes.iter().any(|n| n.path.starts_with("D:") || n.label.contains("D:")));
    }

    #[test]
    fn win11_explorer_multi_tab_and_breadcrumb_navigation() {
        let mut app = ExplorerWin11App::new();
        assert_eq!(app.tabs.len(), 1);
        assert_eq!(app.current_tab().current_path, "Home");

        assert_eq!(app.new_tab(Some("C:\\Users\\Darcy Reed\\Documents")), Some(1));
        assert_eq!(app.active_tab, 1);
        assert_eq!(app.current_tab().title, "Documents");

        let crumbs = app.breadcrumbs();
        assert_eq!(crumbs.len(), 5);
        assert_eq!(crumbs[0].0, "This PC");
        assert_eq!(crumbs[1].0, "Local Disk (C:)");
        assert_eq!(crumbs[4].0, "Documents");

        // Click "Users" breadcrumb (index 2) -> Back -> Forward -> Up.
        assert!(app.click_breadcrumb(2));
        assert_eq!(app.current_tab().current_path, "C:\\Users");
        assert!(app.go_back());
        assert_eq!(app.current_tab().current_path, "C:\\Users\\Darcy Reed\\Documents");
        assert!(app.go_forward());
        assert_eq!(app.current_tab().current_path, "C:\\Users");
        assert!(app.go_up());
        assert_eq!(app.current_tab().current_path, "C:\\");

        assert!(app.switch_tab(0));
        assert_eq!(app.current_tab().current_path, "Home");
        assert!(app.close_tab(1));
        assert_eq!(app.tabs.len(), 1);
        assert!(!app.close_tab(0));
    }

    #[test]
    fn win11_explorer_mica_command_bar_crud_and_search() {
        let mut app = ExplorerWin11App::new();
        assert!(app.navigate("C:\\Users\\Darcy Reed\\Documents"));

        // New folder, rename, share, copy, paste to Desktop, delete.
        assert!(app.cmd_new_folder("Projects"));
        assert!(app.cmd_rename_selected("Projects2026"));
        assert!(app.cmd_share_selected());
        assert!(app.cmd_copy_or_cut(ExplorerWin11ClipboardOp::Copy));

        assert!(app.navigate("C:\\Users\\Darcy Reed\\Desktop"));
        assert!(app.cmd_paste());
        assert!(app
            .visible_items()
            .iter()
            .any(|i| i.name == "Projects2026"));

        app.select_item("C:\\Users\\Darcy Reed\\Desktop\\Projects2026");
        assert!(app.cmd_delete_selected());
        assert!(!app
            .visible_items()
            .iter()
            .any(|i| i.name == "Projects2026"));

        // Search filtering in Documents.
        assert!(app.navigate("C:\\Users\\Darcy Reed\\Documents"));
        app.set_search_query("budget");
        let filtered = app.visible_items();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].name, "budget.csv");
    }

    #[test]
    fn win11_explorer_column_sort_resize_views_and_nav_tree() {
        let mut app = ExplorerWin11App::new();
        assert!(app.navigate("C:\\Users\\Darcy Reed\\Documents"));

        // Sort by Size ascending then descending.
        app.sort_by(ExplorerWin11SortColumn::Size);
        let asc = app.visible_items();
        assert_eq!(asc[0].name, "readme.txt");
        assert_eq!(asc[1].name, "budget.csv");

        app.sort_by(ExplorerWin11SortColumn::Size);
        let desc = app.visible_items();
        assert_eq!(desc[0].name, "budget.csv");
        assert_eq!(desc[1].name, "readme.txt");

        // Column resize with clamping.
        assert!(app.resize_column(ExplorerWin11SortColumn::Name, 40));
        assert_eq!(app.columns[0].width_px, EXPLORER_WIN11_MIN_COL_W);
        assert!(app.resize_column(ExplorerWin11SortColumn::Name, 320));
        assert_eq!(app.columns[0].width_px, 320);

        // View mode switching.
        app.set_view_mode(ExplorerWin11ViewMode::Tiles);
        assert_eq!(app.view_mode, ExplorerWin11ViewMode::Tiles);

        // Collapsible navigation tree.
        let initial_vis = app.visible_nav_nodes().len();
        assert!(app.toggle_nav_node("C:\\"));
        assert!(app.visible_nav_nodes().len() < initial_vis);
        assert!(app.toggle_nav_node("C:\\"));
        assert_eq!(app.visible_nav_nodes().len(), initial_vis);
    }

    #[test]
    fn win11_start_menu_and_desktop_expose_full_vibedos_suite() {
        let mut app = ExplorerWin11App::new();

        let catalog_total =
            full_app_catalog::all_entries_for_edition(WIN11_CATALOG_EDITION_ID).len();
        assert_eq!(app.all_start_apps().len(), catalog_total);
        assert!(app.all_start_apps().len() >= 130);

        let alpha_total: usize = app
            .start_menu()
            .all_apps_alphabetical
            .iter()
            .map(|s| s.apps.len())
            .sum();
        assert_eq!(alpha_total, catalog_total);

        assert_eq!(app.start_menu().all_apps_grouped.len(), 7);
        let grouped_total: usize = app
            .start_menu()
            .all_apps_grouped
            .iter()
            .map(|g| g.apps.len())
            .sum();
        assert_eq!(grouped_total, catalog_total);

        for required_id in [
            "msedge",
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
            "cavestory",
            "dev-cpp",
            "notepadpp",
            "idafree",
            "audacity",
            "blender",
            "inkscape",
        ] {
            assert!(
                app.all_start_apps().iter().any(|a| a.id == required_id),
                "Win11 Start Menu missing app {required_id}"
            );
        }

        let desktop = app.desktop_icons();
        for required_desktop in [
            "this_pc",
            "recycle_bin",
            "msedge",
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
                desktop.iter().any(|d| d.id == required_desktop),
                "Win11 Desktop missing icon {required_desktop}"
            );
        }

        assert!(app.navigate("C:\\Users\\Darcy Reed\\Desktop"));
        let files = app.visible_items();
        assert!(files.iter().any(|f| f.name == "Microsoft Edge.lnk"));
        assert!(files.iter().any(|f| f.name == "Claude.lnk"));
        assert!(files.iter().any(|f| f.name == "Antigravity.lnk"));

        assert!(app
            .search_start_apps("claude", 5)
            .iter()
            .any(|a| a.id == "claude"));
        assert!(app
            .search_start_apps("antigravity", 5)
            .iter()
            .any(|a| a.id == "antigravity"));
        assert!(app
            .search_start_apps("doom", 5)
            .iter()
            .any(|a| a.id == "doom"));
    }
}
