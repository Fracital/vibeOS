//! 1:1 Rust port of Windows 10 `explorer.exe`
//! (10.0.19041 / 20H1-22H2 `CabinetWClass` / `UIRibbonCommandBar` / `ShellTabWindowClass`).
//!
//! Reference: `c_ref/explorer_win10.c`.
//!
//! Authentic Windows 10 features:
//! - Fluent Ribbon (`File`, `Home`, `Share`, `View` tabs + ribbon collapse/expand).
//! - Quick Access + This PC (6 special folders: `Desktop`, `Documents`, `Downloads`,
//!   `Music`, `Pictures`, `Videos` + `Local Disk (C:)`, zero fake `D:` drive).
//! - Breadcrumb address bar (clickable segments) + Back / Forward / Up + Instant Search.
//! - Mutually exclusive Preview pane / Details pane toggles + Navigation pane toggle.
//! - Details / LargeIcons views, 4-column sorting (`Name`, `Date modified`, `Type`, `Size`
//!   ascending/descending with folders grouped first), and column width resizing.
//! - Collapsible Navigation Pane tree (`Quick access`, `OneDrive`, `This PC`,
//!   `Local Disk (C:)`, `Program Files`, `Users`, `Network`).

#![forbid(unsafe_code)]

use std::cmp::Ordering;

use crate::full_app_catalog::{self, AppMenuGroup, FullCatalogEntry};

pub const WIN10_CATALOG_EDITION_ID: u32 = 11;

pub const WIN10_EXPLORER_TAB_STRIP_H_PX: i32 = 24;
pub const WIN10_EXPLORER_RIBBON_EXPANDED_H_PX: i32 = 92;
pub const WIN10_EXPLORER_RIBBON_COLLAPSED_H_PX: i32 = 0;
pub const WIN10_EXPLORER_NAV_BAR_H_PX: i32 = 30;
pub const WIN10_EXPLORER_STATUS_BAR_H_PX: i32 = 22;
pub const WIN10_EXPLORER_MIN_COL_WIDTH_PX: i32 = 48;
pub const WIN10_EXPLORER_SIDE_PANE_W_PX: i32 = 220;
pub const WIN10_EXPLORER_FILE_TAB_ACCENT_ARGB: u32 = 0xFF00_66B8;

/// Top-level Windows 10 Fluent Ribbon tabs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10RibbonTab {
    File,
    Home,
    Share,
    View,
}

/// Active item view mode in Windows 10 File Explorer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10ExplorerViewMode {
    Details,
    LargeIcons,
}

/// Sortable columns in Windows 10 Details view (`Name | Date modified | Type | Size`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10SortColumn {
    Name,
    DateModified,
    Type,
    Size,
}

/// Mutually exclusive right-side pane in Windows 10 View Ribbon.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win10RightPane {
    None,
    Preview,
    Details,
}

/// Computed Windows 10 File Explorer layout bands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win10ExplorerLayout {
    pub tab_strip_h: i32,
    pub ribbon_h: i32,
    pub nav_bar_h: i32,
    pub status_bar_h: i32,
    pub nav_pane_w: i32,
    pub right_pane_w: i32,
    pub list_x: i32,
    pub list_y: i32,
    pub list_w: i32,
    pub list_h: i32,
}

/// Single file, folder, or drive entry shown in Windows 10 File Explorer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10ExplorerItem {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_drive: bool,
    pub date_modified: String,
    pub item_type: String,
    pub size_bytes: u64,
    pub size_label: String,
}

/// Flattened visible row in the Windows 10 Navigation Pane tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10NavNode {
    pub label: String,
    pub path: String,
    pub depth: usize,
    pub has_children: bool,
    pub expanded: bool,
}

/// Clickable segment in the Windows 10 breadcrumb address bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10BreadcrumbSegment {
    pub label: String,
    pub target_path: String,
}

/// Desktop shortcut or shell system icon shown on the Windows 10 Desktop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10DesktopIcon {
    pub id: String,
    pub label: String,
    pub exe_name: String,
    pub target: String,
    pub icon_slug: String,
    pub is_system_icon: bool,
}

/// Launchable application entry exposed in the Windows 10 Start Menu and All Apps list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10StartAppItem {
    pub id: String,
    pub display_name: String,
    pub exe_name: String,
    pub launch_token: String,
    pub icon_slug: String,
    pub group: AppMenuGroup,
    pub group_label: &'static str,
}

/// Alphabetical section (`#`, `A`..`Z`) in the Windows 10 Start Menu All Apps column.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10AllAppsSection {
    pub header: char,
    pub apps: Vec<Win10StartAppItem>,
}

/// Category group section in the Windows 10 Start Menu catalog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10AppGroupSection {
    pub group: AppMenuGroup,
    pub folder_id: &'static str,
    pub label: &'static str,
    pub apps: Vec<Win10StartAppItem>,
}

/// Complete Windows 10 Start Menu state (Live Tiles + Alphabetical All Apps + Category Groups).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10StartMenu {
    pub pinned_tiles: Vec<Win10StartAppItem>,
    pub all_apps_alphabetical: Vec<Win10AllAppsSection>,
    pub all_apps_grouped: Vec<Win10AppGroupSection>,
    pub all_apps: Vec<Win10StartAppItem>,
}

/// Windows 10 `explorer.exe` (`CabinetWClass`) interactive state machine.
#[derive(Debug, Clone)]
pub struct Win10ExplorerState {
    pub current_path: String,
    pub back_stack: Vec<String>,
    pub forward_stack: Vec<String>,
    pub active_ribbon_tab: Win10RibbonTab,
    pub ribbon_collapsed: bool,
    pub show_nav_pane: bool,
    pub right_pane: Win10RightPane,
    pub view_mode: Win10ExplorerViewMode,
    pub sort_col: Win10SortColumn,
    pub sort_asc: bool,
    pub col_widths: [i32; 4],
    pub search_query: String,
    pub expanded_nodes: Vec<String>,
    pub selected_name: Option<String>,
    pub desktop_icons: Vec<Win10DesktopIcon>,
    pub start_menu: Win10StartMenu,
}

impl Win10ExplorerState {
    /// Creates a new Windows 10 File Explorer window rooted at `initial_path`
    /// (typically `"Quick access"` or `"This PC"`).
    pub fn new(initial_path: &str) -> Self {
        Self {
            current_path: normalize_win10_path(initial_path),
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            active_ribbon_tab: Win10RibbonTab::Home,
            ribbon_collapsed: false,
            show_nav_pane: true,
            right_pane: Win10RightPane::None,
            view_mode: Win10ExplorerViewMode::Details,
            sort_col: Win10SortColumn::Name,
            sort_asc: true,
            col_widths: [280, 140, 130, 90],
            search_query: String::new(),
            expanded_nodes: vec![
                "Quick access".to_string(),
                "This PC".to_string(),
                "C:\\".to_string(),
            ],
            selected_name: None,
            desktop_icons: win10_default_desktop_icons(),
            start_menu: win10_default_start_menu(),
        }
    }

    /// Computes exact Windows 10 layout bands for a `(win_w, win_h)` client rect.
    pub fn compute_layout(&self, win_w: i32, win_h: i32) -> Win10ExplorerLayout {
        let ribbon_h = if self.ribbon_collapsed {
            WIN10_EXPLORER_RIBBON_COLLAPSED_H_PX
        } else {
            WIN10_EXPLORER_RIBBON_EXPANDED_H_PX
        };
        let nav_pane_w = if self.show_nav_pane {
            ((win_w * 22) / 100).clamp(145, 220)
        } else {
            0
        };
        let right_pane_w = if self.right_pane != Win10RightPane::None && win_w >= 560 {
            WIN10_EXPLORER_SIDE_PANE_W_PX
        } else {
            0
        };
        let list_y = WIN10_EXPLORER_TAB_STRIP_H_PX + ribbon_h + WIN10_EXPLORER_NAV_BAR_H_PX;
        Win10ExplorerLayout {
            tab_strip_h: WIN10_EXPLORER_TAB_STRIP_H_PX,
            ribbon_h,
            nav_bar_h: WIN10_EXPLORER_NAV_BAR_H_PX,
            status_bar_h: WIN10_EXPLORER_STATUS_BAR_H_PX,
            nav_pane_w,
            right_pane_w,
            list_x: nav_pane_w,
            list_y,
            list_w: (win_w - nav_pane_w - right_pane_w).max(64),
            list_h: (win_h - list_y - WIN10_EXPLORER_STATUS_BAR_H_PX).max(40),
        }
    }

    /// Selects a Fluent Ribbon tab (`File`, `Home`, `Share`, `View`).
    pub fn select_ribbon_tab(&mut self, tab: Win10RibbonTab) {
        self.active_ribbon_tab = tab;
    }

    /// Collapses or expands the Fluent Ribbon (`Ctrl+F1`).
    pub fn toggle_ribbon_collapsed(&mut self) -> bool {
        self.ribbon_collapsed = !self.ribbon_collapsed;
        self.ribbon_collapsed
    }

    /// Toggles the left Navigation Pane.
    pub fn toggle_nav_pane(&mut self) -> bool {
        self.show_nav_pane = !self.show_nav_pane;
        self.show_nav_pane
    }

    /// Toggles the Preview Pane (mutually exclusive with Details Pane on Win10).
    pub fn toggle_preview_pane(&mut self) -> Win10RightPane {
        self.right_pane = if self.right_pane == Win10RightPane::Preview {
            Win10RightPane::None
        } else {
            Win10RightPane::Preview
        };
        self.right_pane
    }

    /// Toggles the Details Pane (mutually exclusive with Preview Pane on Win10).
    pub fn toggle_details_pane(&mut self) -> Win10RightPane {
        self.right_pane = if self.right_pane == Win10RightPane::Details {
            Win10RightPane::None
        } else {
            Win10RightPane::Details
        };
        self.right_pane
    }

    /// Switches between `Details` and `LargeIcons` view modes.
    pub fn set_view_mode(&mut self, mode: Win10ExplorerViewMode) {
        self.view_mode = mode;
    }

    pub fn can_go_back(&self) -> bool {
        !self.back_stack.is_empty()
    }

    pub fn can_go_forward(&self) -> bool {
        !self.forward_stack.is_empty()
    }

    pub fn can_go_up(&self) -> bool {
        parent_win10_path(&self.current_path).is_some()
    }

    /// Navigates to `target`, pushing the previous location onto `back_stack` and
    /// clearing `forward_stack` and `search_query`.
    pub fn navigate_to(&mut self, target: &str) -> bool {
        let norm = normalize_win10_path(target);
        if norm.is_empty() || norm.eq_ignore_ascii_case(&self.current_path) {
            return false;
        }
        self.back_stack.push(self.current_path.clone());
        self.forward_stack.clear();
        self.current_path = norm;
        self.search_query.clear();
        self.selected_name = None;
        true
    }

    pub fn go_back(&mut self) -> bool {
        let Some(prev) = self.back_stack.pop() else {
            return false;
        };
        self.forward_stack.push(self.current_path.clone());
        self.current_path = prev;
        self.search_query.clear();
        self.selected_name = None;
        true
    }

    pub fn go_forward(&mut self) -> bool {
        let Some(next) = self.forward_stack.pop() else {
            return false;
        };
        self.back_stack.push(self.current_path.clone());
        self.current_path = next;
        self.search_query.clear();
        self.selected_name = None;
        true
    }

    pub fn go_up(&mut self) -> bool {
        let Some(parent) = parent_win10_path(&self.current_path) else {
            return false;
        };
        self.navigate_to(&parent)
    }

    /// Returns clickable breadcrumb segments for the current path.
    pub fn breadcrumbs(&self) -> Vec<Win10BreadcrumbSegment> {
        let norm = normalize_win10_path(&self.current_path);
        if norm.is_empty() {
            return Vec::new();
        }
        let lower = norm.to_ascii_lowercase();
        if matches!(lower.as_str(), "quick access" | "this pc" | "network") {
            return vec![Win10BreadcrumbSegment {
                label: norm.clone(),
                target_path: norm,
            }];
        }

        let mut out = vec![Win10BreadcrumbSegment {
            label: "This PC".to_string(),
            target_path: "This PC".to_string(),
        }];
        let parts: Vec<&str> = norm.split('\\').filter(|p| !p.is_empty()).collect();
        let mut accum = String::new();
        for (idx, part) in parts.iter().enumerate() {
            if idx == 0 && part.len() == 2 && part.as_bytes()[1] == b':' {
                accum = format!("{part}\\");
                let label = if part.eq_ignore_ascii_case("C:") {
                    "Local Disk (C:)".to_string()
                } else {
                    format!("Local Disk ({part})")
                };
                out.push(Win10BreadcrumbSegment {
                    label,
                    target_path: accum.clone(),
                });
            } else {
                if accum.is_empty() {
                    accum = (*part).to_string();
                } else if accum.ends_with('\\') {
                    accum = format!("{accum}{part}");
                } else {
                    accum = format!("{accum}\\{part}");
                }
                out.push(Win10BreadcrumbSegment {
                    label: (*part).to_string(),
                    target_path: accum.clone(),
                });
            }
        }
        out
    }

    /// Clicks breadcrumb segment `index`, navigating to its target path.
    pub fn click_breadcrumb(&mut self, index: usize) -> bool {
        let segs = self.breadcrumbs();
        let Some(seg) = segs.get(index) else {
            return false;
        };
        self.navigate_to(&seg.target_path)
    }

    /// Updates the Instant Search query in the top-right search box.
    pub fn set_search_query(&mut self, query: &str) {
        self.search_query = query.trim().to_string();
    }

    /// Clicks a column header in Details view: toggles direction if already active,
    /// otherwise activates the clicked column in ascending order.
    pub fn click_column_header(&mut self, col: Win10SortColumn) {
        if self.sort_col == col {
            self.sort_asc = !self.sort_asc;
        } else {
            self.sort_col = col;
            self.sort_asc = true;
        }
    }

    /// Drags the column divider between `col_idx` and `col_idx + 1` (`0..3`),
    /// clamping both columns to `WIN10_EXPLORER_MIN_COL_WIDTH_PX` (48px) and
    /// preserving the sum of all 4 column widths.
    pub fn drag_column_divider(&mut self, col_idx: usize, delta_px: i32) -> bool {
        if col_idx >= 3 {
            return false;
        }
        let pair_sum = self.col_widths[col_idx] + self.col_widths[col_idx + 1];
        let min_w = WIN10_EXPLORER_MIN_COL_WIDTH_PX;
        if pair_sum < min_w * 2 {
            return false;
        }
        let next_w = (self.col_widths[col_idx] + delta_px).clamp(min_w, pair_sum - min_w);
        self.col_widths[col_idx] = next_w;
        self.col_widths[col_idx + 1] = pair_sum - next_w;
        true
    }

    pub fn is_node_expanded(&self, path: &str) -> bool {
        let norm = normalize_win10_path(path);
        self.expanded_nodes
            .iter()
            .any(|p| p.eq_ignore_ascii_case(&norm))
    }

    /// Expands or collapses a Navigation Pane tree node by path.
    pub fn toggle_nav_node(&mut self, path: &str) -> bool {
        let norm = normalize_win10_path(path);
        if let Some(pos) = self
            .expanded_nodes
            .iter()
            .position(|p| p.eq_ignore_ascii_case(&norm))
        {
            self.expanded_nodes.remove(pos);
            false
        } else {
            self.expanded_nodes.push(norm);
            true
        }
    }

    /// Returns the flattened visible Navigation Pane tree rows.
    pub fn visible_nav_nodes(&self) -> Vec<Win10NavNode> {
        let roots = [
            ("Quick access", "Quick access"),
            ("OneDrive", "C:\\Users\\Darcy Reed\\Documents"),
            ("This PC", "This PC"),
            ("Network", "Network"),
        ];
        let mut out = Vec::new();
        for (label, path) in roots {
            self.push_nav_node(label, path, 0, &mut out);
        }
        out
    }

    fn push_nav_node(&self, label: &str, path: &str, depth: usize, out: &mut Vec<Win10NavNode>) {
        let children = win10_nav_children(path);
        let has_children = !children.is_empty();
        let expanded = has_children && self.is_node_expanded(path);
        out.push(Win10NavNode {
            label: label.to_string(),
            path: normalize_win10_path(path),
            depth,
            has_children,
            expanded,
        });
        if expanded && depth < 4 {
            for (child_label, child_path) in children {
                self.push_nav_node(&child_label, &child_path, depth + 1, out);
            }
        }
    }

    /// Returns the items for `self.current_path`, filtered by `search_query` and
    /// sorted by `(self.sort_col, self.sort_asc)` with folders grouped first.
    pub fn visible_items(&self) -> Vec<Win10ExplorerItem> {
        let mut items = win10_entries_for_path(&self.current_path);
        if !self.search_query.is_empty() {
            let q = self.search_query.to_ascii_lowercase();
            items.retain(|i| {
                i.name.to_ascii_lowercase().contains(&q)
                    || i.item_type.to_ascii_lowercase().contains(&q)
            });
        }
        sort_win10_items(&mut items, self.sort_col, self.sort_asc);
        items
    }

    /// Returns all Desktop icons (system shell icons + curated suite shortcuts).
    pub fn desktop_icons(&self) -> &[Win10DesktopIcon] {
        &self.desktop_icons
    }

    /// Returns the Windows 10 Start Menu state (Live Tiles + All Apps).
    pub fn start_menu(&self) -> &Win10StartMenu {
        &self.start_menu
    }

    /// Returns every application in the Windows 10 Start Menu All Apps list.
    pub fn all_start_apps(&self) -> &[Win10StartAppItem] {
        &self.start_menu.all_apps
    }

    /// Searches the Windows 10 Start Menu app catalog.
    pub fn search_start_apps(&self, query: &str, max_results: usize) -> Vec<Win10StartAppItem> {
        full_app_catalog::search_catalog(query, WIN10_CATALOG_EDITION_ID, max_results)
            .into_iter()
            .map(win10_catalog_to_start_item)
            .collect()
    }
}

fn win10_catalog_to_start_item(entry: FullCatalogEntry) -> Win10StartAppItem {
    Win10StartAppItem {
        id: entry.id.to_string(),
        display_name: entry.display_name.to_string(),
        exe_name: entry.exe_name.to_string(),
        launch_token: entry.host_launch_token().to_string(),
        icon_slug: entry.icon_slug.to_string(),
        group: entry.group,
        group_label: entry.group.label(),
    }
}

/// Builds the default Windows 10 Desktop icons (This PC, Recycle Bin, Edge/IE,
/// Claude, Antigravity, VS Code, Cursor, OpenCode, Vesktop, Prism Launcher, DOOM, etc.).
pub fn win10_default_desktop_icons() -> Vec<Win10DesktopIcon> {
    let mut icons = vec![
        Win10DesktopIcon {
            id: "this_pc".to_string(),
            label: "This PC".to_string(),
            exe_name: "explorer.exe".to_string(),
            target: "This PC".to_string(),
            icon_slug: "computer".to_string(),
            is_system_icon: true,
        },
        Win10DesktopIcon {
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
        icons.push(Win10DesktopIcon {
            id: entry.id.to_string(),
            label: entry.display_name.to_string(),
            exe_name: entry.exe_name.to_string(),
            target: entry.host_launch_token().to_string(),
            icon_slug: entry.icon_slug.to_string(),
            is_system_icon: false,
        });
    };

    for entry in full_app_catalog::desktop_shortcuts_for_edition(WIN10_CATALOG_EDITION_ID) {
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
        if let Some(entry) = full_app_catalog::lookup_entry(required_id, WIN10_CATALOG_EDITION_ID) {
            push_entry(entry);
        }
    }
    icons
}

/// Builds the default Windows 10 Start Menu exposing the full vibeDOS application suite.
pub fn win10_default_start_menu() -> Win10StartMenu {
    let mut pinned_tiles: Vec<Win10StartAppItem> =
        full_app_catalog::pinned_start_apps_for_edition(WIN10_CATALOG_EDITION_ID)
            .into_iter()
            .map(win10_catalog_to_start_item)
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
        if !pinned_tiles.iter().any(|item| item.id == required_id) {
            if let Some(entry) =
                full_app_catalog::lookup_entry(required_id, WIN10_CATALOG_EDITION_ID)
            {
                pinned_tiles.push(win10_catalog_to_start_item(entry));
            }
        }
    }

    let all_apps_alphabetical: Vec<Win10AllAppsSection> =
        full_app_catalog::all_apps_alphabetical(WIN10_CATALOG_EDITION_ID)
            .into_iter()
            .map(|sec| Win10AllAppsSection {
                header: sec.header,
                apps: sec
                    .entries
                    .into_iter()
                    .map(win10_catalog_to_start_item)
                    .collect(),
            })
            .collect();

    let all_apps_grouped: Vec<Win10AppGroupSection> =
        full_app_catalog::all_apps_grouped(WIN10_CATALOG_EDITION_ID)
            .into_iter()
            .map(|sec| Win10AppGroupSection {
                group: sec.group,
                folder_id: sec.folder_id,
                label: sec.label,
                apps: sec
                    .entries
                    .into_iter()
                    .map(win10_catalog_to_start_item)
                    .collect(),
            })
            .collect();

    let all_apps: Vec<Win10StartAppItem> =
        full_app_catalog::all_entries_for_edition(WIN10_CATALOG_EDITION_ID)
            .into_iter()
            .map(win10_catalog_to_start_item)
            .collect();

    Win10StartMenu {
        pinned_tiles,
        all_apps_alphabetical,
        all_apps_grouped,
        all_apps,
    }
}

/// Normalizes a Windows 10 Explorer path.
pub fn normalize_win10_path(raw: &str) -> String {
    let trimmed = raw.trim().replace('/', "\\");
    if trimmed.is_empty() {
        return String::new();
    }
    let bytes = trimmed.as_bytes();
    if (bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
        || (bytes.len() == 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && bytes[2] == b'\\')
    {
        return format!("{}:\\", (bytes[0] as char).to_ascii_uppercase());
    }
    let end_trimmed = trimmed.trim_end_matches('\\');
    if end_trimmed.len() >= 2 && end_trimmed.as_bytes()[1] == b':' {
        let mut chars = end_trimmed.chars();
        if let Some(drv) = chars.next() {
            return format!("{}{}", drv.to_ascii_uppercase(), chars.as_str());
        }
    }
    end_trimmed.to_string()
}

/// Returns the parent path for Windows 10 `Up` navigation, or `None` at shell roots.
pub fn parent_win10_path(path: &str) -> Option<String> {
    let norm = normalize_win10_path(path);
    if norm.is_empty() {
        return None;
    }
    match norm.to_ascii_lowercase().as_str() {
        "quick access" | "this pc" | "network" => return None,
        "c:\\" | "local disk (c:)" => return Some("This PC".to_string()),
        _ => {}
    }
    if let Some(pos) = norm.rfind('\\') {
        if pos <= 2 {
            return Some(format!("{}\\", &norm[..pos]));
        }
        return Some(norm[..pos].to_string());
    }
    Some("This PC".to_string())
}

fn dir_entry(name: &str, path: &str, date: &str) -> Win10ExplorerItem {
    Win10ExplorerItem {
        name: name.to_string(),
        path: path.to_string(),
        is_dir: true,
        is_drive: false,
        date_modified: date.to_string(),
        item_type: "File folder".to_string(),
        size_bytes: 0,
        size_label: String::new(),
    }
}

fn file_entry(
    name: &str,
    path: &str,
    date: &str,
    item_type: &str,
    size_bytes: u64,
    size_label: &str,
) -> Win10ExplorerItem {
    Win10ExplorerItem {
        name: name.to_string(),
        path: path.to_string(),
        is_dir: false,
        is_drive: false,
        date_modified: date.to_string(),
        item_type: item_type.to_string(),
        size_bytes,
        size_label: size_label.to_string(),
    }
}

/// Returns authentic Windows 10 entries for `path` (strictly zero fake `D:` drive).
pub fn win10_entries_for_path(path: &str) -> Vec<Win10ExplorerItem> {
    let norm = normalize_win10_path(path);
    let d = "12/15/2026 10:00 AM";
    match norm.to_ascii_lowercase().as_str() {
        "this pc" => vec![
            dir_entry("Desktop", "C:\\Users\\Darcy Reed\\Desktop", d),
            dir_entry("Documents", "C:\\Users\\Darcy Reed\\Documents", d),
            dir_entry("Downloads", "C:\\Users\\Darcy Reed\\Downloads", d),
            dir_entry("Music", "C:\\Users\\Darcy Reed\\Music", d),
            dir_entry("Pictures", "C:\\Users\\Darcy Reed\\Pictures", d),
            dir_entry("Videos", "C:\\Users\\Darcy Reed\\Videos", d),
            Win10ExplorerItem {
                name: "Local Disk (C:)".to_string(),
                path: "C:\\".to_string(),
                is_dir: true,
                is_drive: true,
                date_modified: d.to_string(),
                item_type: "Local Disk".to_string(),
                size_bytes: 128 * 1024 * 1024 * 1024,
                size_label: "42.8 GB free of 128 GB".to_string(),
            },
        ],
        "quick access" => vec![
            dir_entry("Desktop", "C:\\Users\\Darcy Reed\\Desktop", d),
            dir_entry("Downloads", "C:\\Users\\Darcy Reed\\Downloads", d),
            dir_entry("Documents", "C:\\Users\\Darcy Reed\\Documents", d),
            dir_entry("Pictures", "C:\\Users\\Darcy Reed\\Pictures", d),
            dir_entry("Program Files", "C:\\Program Files", d),
            dir_entry("Windows", "C:\\Windows", d),
        ],
        "c:\\" => vec![
            dir_entry("PerfLogs", "C:\\PerfLogs", "12/10/2026 08:00 AM"),
            dir_entry("Program Files", "C:\\Program Files", "12/14/2026 04:15 AM"),
            dir_entry(
                "Program Files (x86)",
                "C:\\Program Files (x86)",
                "12/14/2026 04:15 AM",
            ),
            dir_entry("Users", "C:\\Users", "12/12/2026 09:30 AM"),
            dir_entry("Windows", "C:\\Windows", "12/15/2026 06:00 AM"),
            file_entry(
                "pagefile.sys",
                "C:\\pagefile.sys",
                "12/15/2026 09:45 AM",
                "System file",
                2 * 1024 * 1024 * 1024,
                "2.0 GB",
            ),
        ],
        "c:\\program files" => vec![
            dir_entry("Common Files", "C:\\Program Files\\Common Files", d),
            dir_entry("Microsoft Edge", "C:\\Program Files\\Microsoft Edge", d),
            dir_entry("Windows NT", "C:\\Program Files\\Windows NT", d),
        ],
        "c:\\users" => vec![
            dir_entry("Public", "C:\\Users\\Public", d),
            dir_entry("Darcy Reed", "C:\\Users\\Darcy Reed", d),
        ],
        "c:\\users\\darcy reed" => vec![
            dir_entry("Desktop", "C:\\Users\\Darcy Reed\\Desktop", d),
            dir_entry("Documents", "C:\\Users\\Darcy Reed\\Documents", d),
            dir_entry("Downloads", "C:\\Users\\Darcy Reed\\Downloads", d),
            dir_entry("Music", "C:\\Users\\Darcy Reed\\Music", d),
            dir_entry("Pictures", "C:\\Users\\Darcy Reed\\Pictures", d),
            dir_entry("Videos", "C:\\Users\\Darcy Reed\\Videos", d),
        ],
        "c:\\users\\darcy reed\\desktop" => win10_default_desktop_icons()
            .into_iter()
            .filter(|icon| !icon.is_system_icon)
            .map(|icon| {
                let lnk_name = format!("{}.lnk", icon.label);
                let lnk_path = format!("C:\\Users\\Darcy Reed\\Desktop\\{lnk_name}");
                file_entry(&lnk_name, &lnk_path, d, "Shortcut", 1_024, "1 KB")
            })
            .collect(),
        "c:\\users\\darcy reed\\documents" => vec![
            dir_entry("Projects", "C:\\Users\\Darcy Reed\\Documents\\Projects", "12/14/2026 11:00 AM"),
            file_entry(
                "budget_2026.xlsx",
                "C:\\Users\\Darcy Reed\\Documents\\budget_2026.xlsx",
                "12/12/2026 03:20 PM",
                "Microsoft Excel Worksheet",
                49_152,
                "48 KB",
            ),
            file_entry(
                "notes.txt",
                "C:\\Users\\Darcy Reed\\Documents\\notes.txt",
                "12/15/2026 09:10 AM",
                "Text Document",
                3_072,
                "3 KB",
            ),
            file_entry(
                "report.pdf",
                "C:\\Users\\Darcy Reed\\Documents\\report.pdf",
                "12/13/2026 01:05 PM",
                "PDF Document",
                188_416,
                "184 KB",
            ),
        ],
        "c:\\windows" => vec![
            dir_entry("Fonts", "C:\\Windows\\Fonts", d),
            dir_entry("System32", "C:\\Windows\\System32", d),
            file_entry("explorer.exe", "C:\\Windows\\explorer.exe", d, "Application", 5_033_164, "4.8 MB"),
            file_entry("notepad.exe", "C:\\Windows\\notepad.exe", d, "Application", 217_088, "212 KB"),
            file_entry("win.ini", "C:\\Windows\\win.ini", d, "Configuration settings", 1_024, "1 KB"),
        ],
        "network" => vec![dir_entry("VIBEOS-PC", "Network\\VIBEOS-PC", d)],
        _ => Vec::new(),
    }
}

/// Returns child `(label, path)` nodes for the Windows 10 Navigation Pane tree.
pub fn win10_nav_children(path: &str) -> Vec<(String, String)> {
    let norm = normalize_win10_path(path);
    match norm.to_ascii_lowercase().as_str() {
        "quick access" => vec![
            ("Desktop".to_string(), "C:\\Users\\Darcy Reed\\Desktop".to_string()),
            ("Downloads".to_string(), "C:\\Users\\Darcy Reed\\Downloads".to_string()),
            ("Documents".to_string(), "C:\\Users\\Darcy Reed\\Documents".to_string()),
            ("Pictures".to_string(), "C:\\Users\\Darcy Reed\\Pictures".to_string()),
        ],
        "this pc" => vec![
            ("Desktop".to_string(), "C:\\Users\\Darcy Reed\\Desktop".to_string()),
            ("Documents".to_string(), "C:\\Users\\Darcy Reed\\Documents".to_string()),
            ("Downloads".to_string(), "C:\\Users\\Darcy Reed\\Downloads".to_string()),
            ("Music".to_string(), "C:\\Users\\Darcy Reed\\Music".to_string()),
            ("Pictures".to_string(), "C:\\Users\\Darcy Reed\\Pictures".to_string()),
            ("Videos".to_string(), "C:\\Users\\Darcy Reed\\Videos".to_string()),
            ("Local Disk (C:)".to_string(), "C:\\".to_string()),
        ],
        _ => win10_entries_for_path(&norm)
            .into_iter()
            .filter(|e| e.is_dir)
            .map(|e| (e.name, e.path))
            .collect(),
    }
}

/// Sorts Windows 10 Explorer items in place with directories always grouped first.
pub fn sort_win10_items(items: &mut [Win10ExplorerItem], col: Win10SortColumn, ascending: bool) {
    items.sort_by(|a, b| {
        let dir_ord = b.is_dir.cmp(&a.is_dir);
        if dir_ord != Ordering::Equal {
            return dir_ord;
        }
        let primary = match col {
            Win10SortColumn::Name => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()),
            Win10SortColumn::DateModified => a.date_modified.cmp(&b.date_modified),
            Win10SortColumn::Type => a
                .item_type
                .to_ascii_lowercase()
                .cmp(&b.item_type.to_ascii_lowercase()),
            Win10SortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
        };
        let directed = if ascending { primary } else { primary.reverse() };
        directed.then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win10_this_pc_has_6_special_folders_and_local_disk_c_with_zero_fake_d_drive() {
        let state = Win10ExplorerState::new("This PC");
        let items = state.visible_items();
        let names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        for expected in [
            "Desktop",
            "Documents",
            "Downloads",
            "Music",
            "Pictures",
            "Videos",
            "Local Disk (C:)",
        ] {
            assert!(names.contains(&expected), "This PC missing {expected}");
        }
        assert!(
            !names.iter().any(|n| n.contains("D:")),
            "This PC must never contain a fake D: drive"
        );
        assert!(win10_entries_for_path("D:\\").is_empty());

        let nav = state.visible_nav_nodes();
        assert!(nav.iter().any(|n| n.label == "Quick access"));
        assert!(nav.iter().any(|n| n.label == "This PC"));
        assert!(nav.iter().any(|n| n.label == "Local Disk (C:)"));
        assert!(
            !nav.iter()
                .any(|n| n.label.contains("D:") || n.path.to_ascii_uppercase().starts_with("D:")),
            "Nav tree must never contain a fake D: drive"
        );
    }

    #[test]
    fn win10_fluent_ribbon_collapse_and_mutually_exclusive_panes_update_layout() {
        let mut state = Win10ExplorerState::new("Quick access");
        assert_eq!(state.active_ribbon_tab, Win10RibbonTab::Home);
        state.select_ribbon_tab(Win10RibbonTab::View);
        assert_eq!(state.active_ribbon_tab, Win10RibbonTab::View);

        let expanded = state.compute_layout(1024, 640);
        assert_eq!(expanded.ribbon_h, WIN10_EXPLORER_RIBBON_EXPANDED_H_PX);
        assert_eq!(expanded.right_pane_w, 0);

        assert!(state.toggle_ribbon_collapsed());
        let collapsed = state.compute_layout(1024, 640);
        assert_eq!(collapsed.ribbon_h, 0);
        assert!(collapsed.list_h > expanded.list_h);

        // Preview and Details panes are mutually exclusive.
        assert_eq!(state.toggle_preview_pane(), Win10RightPane::Preview);
        assert_eq!(
            state.compute_layout(1024, 640).right_pane_w,
            WIN10_EXPLORER_SIDE_PANE_W_PX
        );
        assert_eq!(state.toggle_details_pane(), Win10RightPane::Details);
        assert_eq!(state.toggle_details_pane(), Win10RightPane::None);
        assert_eq!(state.compute_layout(1024, 640).right_pane_w, 0);

        // Toggle Nav Pane and View Mode.
        assert!(!state.toggle_nav_pane());
        assert_eq!(state.compute_layout(1024, 640).nav_pane_w, 0);
        state.set_view_mode(Win10ExplorerViewMode::LargeIcons);
        assert_eq!(state.view_mode, Win10ExplorerViewMode::LargeIcons);
    }

    #[test]
    fn win10_breadcrumbs_back_forward_up_and_search_work_end_to_end() {
        let mut state = Win10ExplorerState::new("This PC");
        assert!(state.navigate_to("C:\\Users\\Darcy Reed\\Documents"));

        let crumbs = state.breadcrumbs();
        let labels: Vec<&str> = crumbs.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(labels, vec!["This PC", "Local Disk (C:)", "Users", "Darcy Reed", "Documents"]);

        // Search filters Documents live.
        state.set_search_query("pdf");
        let filtered = state.visible_items();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].name, "report.pdf");

        // Click "Users" breadcrumb segment (index 2).
        assert!(state.click_breadcrumb(2));
        assert_eq!(state.current_path, "C:\\Users");
        assert!(state.search_query.is_empty());

        // Back -> Documents, Forward -> Users, Up -> C:\, Up -> This PC.
        assert!(state.go_back());
        assert_eq!(state.current_path, "C:\\Users\\Darcy Reed\\Documents");
        assert!(state.go_forward());
        assert_eq!(state.current_path, "C:\\Users");
        assert!(state.go_up());
        assert_eq!(state.current_path, "C:\\");
        assert!(state.go_up());
        assert_eq!(state.current_path, "This PC");
        assert!(!state.can_go_up());
    }

    #[test]
    fn win10_column_sort_resize_and_nav_tree_expand_collapse_work() {
        let mut state = Win10ExplorerState::new("C:\\Users\\Darcy Reed\\Documents");

        // Sort by Size ascending, then descending; folder "Projects" always stays first.
        state.click_column_header(Win10SortColumn::Size);
        let asc: Vec<String> = state.visible_items().into_iter().map(|i| i.name).collect();
        assert_eq!(asc, vec!["Projects", "notes.txt", "budget_2026.xlsx", "report.pdf"]);

        state.click_column_header(Win10SortColumn::Size);
        let desc: Vec<String> = state.visible_items().into_iter().map(|i| i.name).collect();
        assert_eq!(desc, vec!["Projects", "report.pdf", "budget_2026.xlsx", "notes.txt"]);

        // Column resize preserves total width and clamps to 48px minimum.
        let orig_sum: i32 = state.col_widths.iter().sum();
        assert!(state.drag_column_divider(0, 60));
        assert_eq!(state.col_widths.iter().sum::<i32>(), orig_sum);
        assert!(state.drag_column_divider(0, -1000));
        assert_eq!(state.col_widths[0], WIN10_EXPLORER_MIN_COL_WIDTH_PX);
        assert_eq!(state.col_widths.iter().sum::<i32>(), orig_sum);

        // Collapsing and expanding C:\ in the nav tree hides/reveals Program Files and Users.
        assert!(state.visible_nav_nodes().iter().any(|n| n.label == "Program Files"));
        assert!(!state.toggle_nav_node("C:\\"));
        assert!(!state.visible_nav_nodes().iter().any(|n| n.label == "Program Files"));
        assert!(state.toggle_nav_node("C:\\"));
        assert!(state.visible_nav_nodes().iter().any(|n| n.label == "Users"));
    }

    #[test]
    fn win10_start_menu_and_desktop_expose_full_vibedos_suite() {
        let mut state = Win10ExplorerState::new("This PC");

        let catalog_total =
            full_app_catalog::all_entries_for_edition(WIN10_CATALOG_EDITION_ID).len();
        assert_eq!(state.all_start_apps().len(), catalog_total);
        assert!(state.all_start_apps().len() >= 130);

        let alpha_total: usize = state
            .start_menu()
            .all_apps_alphabetical
            .iter()
            .map(|s| s.apps.len())
            .sum();
        assert_eq!(alpha_total, catalog_total);

        assert_eq!(state.start_menu().all_apps_grouped.len(), 7);
        let grouped_total: usize = state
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
                state.all_start_apps().iter().any(|a| a.id == required_id),
                "Win10 Start Menu missing app {required_id}"
            );
        }

        let desktop = state.desktop_icons();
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
                "Win10 Desktop missing icon {required_desktop}"
            );
        }

        assert!(state.navigate_to("C:\\Users\\Darcy Reed\\Desktop"));
        let files = state.visible_items();
        assert!(files.iter().any(|f| f.name == "Microsoft Edge.lnk"));
        assert!(files.iter().any(|f| f.name == "Claude.lnk"));
        assert!(files.iter().any(|f| f.name == "Antigravity.lnk"));

        assert!(state
            .search_start_apps("claude", 5)
            .iter()
            .any(|a| a.id == "claude"));
        assert!(state
            .search_start_apps("antigravity", 5)
            .iter()
            .any(|a| a.id == "antigravity"));
        assert!(state
            .search_start_apps("doom", 5)
            .iter()
            .any(|a| a.id == "doom"));
    }
}
