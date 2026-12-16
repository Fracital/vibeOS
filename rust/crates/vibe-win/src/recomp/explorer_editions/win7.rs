#![forbid(unsafe_code)]

//! Windows 7 SP1 Windows Explorer (`explorer.exe` / `explorerframe.dll`, NT 6.1.7601)
//! 1:1 Rust port of `c_ref/explorer_win7.c`.
//!
//! Models authentic Windows 7 Explorer chrome and behavior:
//! - Aero Glass top toolbar: circular Back/Forward buttons (28x28), clickable Breadcrumb bar,
//!   and Instant Search box.
//! - Command Bar: `Organize`, `Include in library`, `Share with`, `New folder`, `Change your view`,
//!   and `Preview pane` toggle.
//! - Collapsible left Navigation Pane with `Favorites`, `Libraries` (`Documents`, `Music`,
//!   `Pictures`, `Videos`), `Homegroup`, `Computer` (`Local Disk (C:)` ONLY, zero fake `D:` drive),
//!   and `Network`.
//! - Details / Large Icons / Medium Icons / List / Tiles views, column sort (folders first,
//!   ascending/descending toggle) and column resize with minimum width clamping.
//! - Bottom Details pane displaying item counts, selected file metadata, or drive capacity.

use std::collections::BTreeMap;

use crate::full_app_catalog::{self, AppMenuGroup, FullCatalogEntry};

/// Edition ID for Windows 7 SP1 in `full_app_catalog`.
pub const WIN7_EDITION_ID: u32 = 8;

/// Authentic Windows 7 Explorer layout constants (96 DPI).
pub const WIN7_EXP_GLASS_TOOLBAR_H: i32 = 38;
pub const WIN7_EXP_NAV_BTN_DIAMETER: i32 = 28;
pub const WIN7_EXP_CMD_BAR_H: i32 = 30;
pub const WIN7_EXP_NAV_PANE_W: i32 = 196;
pub const WIN7_EXP_DETAILS_PANE_H: i32 = 54;
pub const WIN7_EXP_COL_HEADER_H: i32 = 24;
pub const WIN7_EXP_ROW_H: i32 = 22;
pub const WIN7_EXP_MIN_COL_W: i32 = 48;

/// Axis-aligned integer rectangle in Explorer client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Win7ExpRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Win7ExpRect {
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
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Computed Windows 7 `CExplorerFrame` layout regions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win7ExplorerLayout {
    pub glass_toolbar: Win7ExpRect,
    pub btn_back: Win7ExpRect,
    pub btn_forward: Win7ExpRect,
    pub breadcrumb_bar: Win7ExpRect,
    pub search_box: Win7ExpRect,
    pub command_bar: Win7ExpRect,
    pub nav_pane: Win7ExpRect,
    pub content_pane: Win7ExpRect,
    pub details_pane: Win7ExpRect,
}

/// Supported Windows 7 ShellView display modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Win7ViewMode {
    #[default]
    Details,
    LargeIcons,
    MediumIcons,
    List,
    Tiles,
}

impl Win7ViewMode {
    pub const fn next(self) -> Self {
        match self {
            Self::Details => Self::LargeIcons,
            Self::LargeIcons => Self::MediumIcons,
            Self::MediumIcons => Self::List,
            Self::List => Self::Tiles,
            Self::Tiles => Self::Details,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Details => "Details",
            Self::LargeIcons => "Large icons",
            Self::MediumIcons => "Medium icons",
            Self::List => "List",
            Self::Tiles => "Tiles",
        }
    }
}

/// Details view column identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win7SortColumn {
    Name = 0,
    DateModified = 1,
    Type = 2,
    Size = 3,
}

/// Details view column header descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7ColumnDef {
    pub kind: Win7SortColumn,
    pub title: &'static str,
    pub width_px: i32,
}

/// Windows 7 Command Bar buttons.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win7CommandBarButton {
    Organize,
    IncludeInLibrary,
    ShareWith,
    NewFolder,
    ChangeView,
}

/// Actions available under the `Organize` dropdown in Windows 7 Command Bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win7OrganizeAction {
    SelectAll,
    DeleteSelected,
    RenameSelected,
    ToggleDetailsPane,
    TogglePreviewPane,
}

/// Built-in Windows 7 Libraries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win7Library {
    Documents,
    Music,
    Pictures,
    Videos,
}

impl Win7Library {
    pub const ALL: [Self; 4] = [Self::Documents, Self::Music, Self::Pictures, Self::Videos];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Documents => "Documents",
            Self::Music => "Music",
            Self::Pictures => "Pictures",
            Self::Videos => "Videos",
        }
    }

    pub const fn virtual_path(self) -> &'static str {
        match self {
            Self::Documents => "Libraries\\Documents",
            Self::Music => "Libraries\\Music",
            Self::Pictures => "Libraries\\Pictures",
            Self::Videos => "Libraries\\Videos",
        }
    }

    pub const fn default_folder_path(self) -> &'static str {
        match self {
            Self::Documents => "C:\\Users\\Darcy Reed\\Documents",
            Self::Music => "C:\\Users\\Darcy Reed\\Music",
            Self::Pictures => "C:\\Users\\Darcy Reed\\Pictures",
            Self::Videos => "C:\\Users\\Darcy Reed\\Videos",
        }
    }
}

/// Targets available under the `Share with` dropdown in Windows 7 Command Bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win7ShareTarget {
    Nobody,
    HomegroupRead,
    HomegroupReadWrite,
    SpecificPeople,
}

/// Breadcrumb segment inside the Aero Glass address bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7BreadcrumbSegment {
    pub label: String,
    pub target_path: String,
}

/// Collapsible navigation tree node in the left Navigation Pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7NavNode {
    pub id: u32,
    pub parent_id: Option<u32>,
    pub depth: u8,
    pub label: String,
    pub target_path: String,
    pub expandable: bool,
    pub expanded: bool,
}

/// Single file, folder, library, or drive item displayed in the ShellView.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7ExplorerItem {
    pub name: String,
    pub full_path: String,
    pub type_desc: String,
    pub is_dir: bool,
    pub is_drive: bool,
    pub size_bytes: u64,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub modified_label: String,
    pub modified_unix: u64,
    pub selected: bool,
}

/// Bottom Details pane summary model (54px Aero pale-blue footer).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7DetailsPaneSummary {
    pub primary_title: String,
    pub secondary_line: String,
    pub item_count: usize,
    pub selected_count: usize,
}

/// Desktop icon exposed by Windows 7 SP1 Explorer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7DesktopIcon {
    pub id: String,
    pub label: String,
    pub exe_name: String,
    pub icon_slug: String,
    pub is_shell_special: bool,
    pub catalog_id: Option<String>,
}

/// Application entry inside the Windows 7 Start Menu (pinned or All Programs).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7StartMenuEntry {
    pub id: String,
    pub display_name: String,
    pub exe_name: String,
    pub icon_slug: String,
    pub group: AppMenuGroup,
    pub is_pinned: bool,
}

/// Grouped folder under Windows 7 Start Menu -> All Programs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7StartMenuGroup {
    pub group: AppMenuGroup,
    pub label: String,
    pub folder_id: String,
    pub entries: Vec<Win7StartMenuEntry>,
}

/// Complete Windows 7 Start Menu model (pinned items + full All Programs tree).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7StartMenu {
    pub pinned_items: Vec<Win7StartMenuEntry>,
    pub all_programs: Vec<Win7StartMenuGroup>,
    pub total_apps: usize,
}

impl Win7StartMenu {
    pub fn all_program_entries(&self) -> Vec<&Win7StartMenuEntry> {
        self.all_programs
            .iter()
            .flat_map(|g| g.entries.iter())
            .collect()
    }

    pub fn find_app(&self, query: &str) -> Option<&Win7StartMenuEntry> {
        let q = query.trim().to_ascii_lowercase();
        if q.is_empty() {
            return None;
        }
        self.all_programs
            .iter()
            .flat_map(|g| g.entries.iter())
            .find(|e| {
                e.id.eq_ignore_ascii_case(&q)
                    || e.display_name.eq_ignore_ascii_case(&q)
                    || e.exe_name.eq_ignore_ascii_case(&q)
            })
    }
}

fn catalog_to_win7_start_entry(entry: FullCatalogEntry, is_pinned: bool) -> Win7StartMenuEntry {
    Win7StartMenuEntry {
        id: entry.id.to_string(),
        display_name: entry.display_name.to_string(),
        exe_name: entry.exe_name.to_string(),
        icon_slug: entry.icon_slug.to_string(),
        group: entry.group,
        is_pinned,
    }
}

#[derive(Debug, Clone)]
struct VfsEntry {
    name: String,
    full_path: String,
    parent_path: String,
    type_desc: String,
    is_dir: bool,
    size_bytes: u64,
    modified_label: String,
    modified_unix: u64,
}

/// Windows 7 SP1 `explorer.exe` state machine.
#[derive(Debug, Clone)]
pub struct ExplorerWin7 {
    current_path: String,
    search_query: String,
    history: Vec<String>,
    history_idx: usize,
    view_mode: Win7ViewMode,
    sort_column: Win7SortColumn,
    sort_ascending: bool,
    details_pane_visible: bool,
    preview_pane_visible: bool,
    last_share_target: Option<(String, Win7ShareTarget)>,
    columns: [Win7ColumnDef; 4],
    nav_nodes: Vec<Win7NavNode>,
    library_folders: BTreeMap<String, Vec<String>>,
    vfs: Vec<VfsEntry>,
    items: Vec<Win7ExplorerItem>,
    c_drive_free_bytes: u64,
    c_drive_total_bytes: u64,
}

impl Default for ExplorerWin7 {
    fn default() -> Self {
        Self::new()
    }
}

impl ExplorerWin7 {
    /// Creates a new Windows 7 SP1 Explorer window rooted at `Libraries` with authentic
    /// `Local Disk (C:)` ONLY (zero fake `D:` drive).
    pub fn new() -> Self {
        let mut library_folders = BTreeMap::new();
        for lib in Win7Library::ALL {
            library_folders.insert(
                lib.virtual_path().to_string(),
                vec![lib.default_folder_path().to_string()],
            );
        }

        let mut exp = Self {
            current_path: "Libraries".to_string(),
            search_query: String::new(),
            history: vec!["Libraries".to_string()],
            history_idx: 0,
            view_mode: Win7ViewMode::Details,
            sort_column: Win7SortColumn::Name,
            sort_ascending: true,
            details_pane_visible: true,
            preview_pane_visible: false,
            last_share_target: None,
            columns: [
                Win7ColumnDef {
                    kind: Win7SortColumn::Name,
                    title: "Name",
                    width_px: 230,
                },
                Win7ColumnDef {
                    kind: Win7SortColumn::DateModified,
                    title: "Date modified",
                    width_px: 132,
                },
                Win7ColumnDef {
                    kind: Win7SortColumn::Type,
                    title: "Type",
                    width_px: 120,
                },
                Win7ColumnDef {
                    kind: Win7SortColumn::Size,
                    title: "Size",
                    width_px: 88,
                },
            ],
            nav_nodes: default_win7_nav_tree(),
            library_folders,
            vfs: default_win7_vfs(),
            items: Vec::new(),
            c_drive_free_bytes: 42_949_672_960,  // 40.0 GB free
            c_drive_total_bytes: 68_719_476_736, // 64.0 GB total
        };
        exp.refresh_items();
        exp
    }

    /// Computes authentic Windows 7 ExplorerFrame client layout for `(width, height)`.
    pub fn compute_layout(&self, width: i32, height: i32) -> Win7ExplorerLayout {
        let w = width.max(320);
        let h = height.max(240);

        let glass_toolbar = Win7ExpRect::new(0, 0, w, WIN7_EXP_GLASS_TOOLBAR_H);
        let btn_y = (WIN7_EXP_GLASS_TOOLBAR_H - WIN7_EXP_NAV_BTN_DIAMETER) / 2;
        let btn_back = Win7ExpRect::new(8, btn_y, WIN7_EXP_NAV_BTN_DIAMETER, WIN7_EXP_NAV_BTN_DIAMETER);
        let btn_forward = Win7ExpRect::new(
            8 + WIN7_EXP_NAV_BTN_DIAMETER + 4,
            btn_y,
            WIN7_EXP_NAV_BTN_DIAMETER,
            WIN7_EXP_NAV_BTN_DIAMETER,
        );

        let search_w = (w / 4).clamp(120, 220);
        let bc_x = btn_forward.right() + 10;
        let bc_w = (w - bc_x - search_w - 16).max(80);
        let breadcrumb_bar = Win7ExpRect::new(bc_x, 7, bc_w, 24);
        let search_box = Win7ExpRect::new(w - search_w - 8, 7, search_w, 24);

        let command_bar = Win7ExpRect::new(0, WIN7_EXP_GLASS_TOOLBAR_H, w, WIN7_EXP_CMD_BAR_H);

        let details_h = if self.details_pane_visible {
            WIN7_EXP_DETAILS_PANE_H
        } else {
            0
        };
        let body_y = WIN7_EXP_GLASS_TOOLBAR_H + WIN7_EXP_CMD_BAR_H;
        let body_h = (h - body_y - details_h).max(60);
        let nav_w = WIN7_EXP_NAV_PANE_W.min(w / 3);

        let nav_pane = Win7ExpRect::new(0, body_y, nav_w, body_h);
        let content_pane = Win7ExpRect::new(nav_w, body_y, (w - nav_w).max(100), body_h);
        let details_pane = Win7ExpRect::new(0, body_y + body_h, w, details_h);

        Win7ExplorerLayout {
            glass_toolbar,
            btn_back,
            btn_forward,
            breadcrumb_bar,
            search_box,
            command_bar,
            nav_pane,
            content_pane,
            details_pane,
        }
    }

    pub fn current_path(&self) -> &str {
        &self.current_path
    }

    pub fn search_query(&self) -> &str {
        &self.search_query
    }

    pub fn search_placeholder(&self) -> String {
        let leaf = self
            .breadcrumbs()
            .last()
            .map(|b| b.label.clone())
            .unwrap_or_else(|| "Computer".to_string());
        format!("Search {leaf}")
    }

    pub const fn view_mode(&self) -> Win7ViewMode {
        self.view_mode
    }

    pub fn set_view_mode(&mut self, mode: Win7ViewMode) {
        self.view_mode = mode;
    }

    pub fn cycle_view_mode(&mut self) -> Win7ViewMode {
        self.view_mode = self.view_mode.next();
        self.view_mode
    }

    pub const fn sort_column(&self) -> Win7SortColumn {
        self.sort_column
    }

    pub const fn sort_ascending(&self) -> bool {
        self.sort_ascending
    }

    pub fn columns(&self) -> &[Win7ColumnDef; 4] {
        &self.columns
    }

    pub fn resize_column(&mut self, col: Win7SortColumn, new_width: i32) {
        self.columns[col as usize].width_px = new_width.max(WIN7_EXP_MIN_COL_W);
    }

    pub fn sort_by_column(&mut self, col: Win7SortColumn) {
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            self.sort_ascending = true;
        }
        self.apply_sort();
    }

    pub const fn details_pane_visible(&self) -> bool {
        self.details_pane_visible
    }

    pub const fn preview_pane_visible(&self) -> bool {
        self.preview_pane_visible
    }

    pub fn last_share_target(&self) -> Option<(&str, Win7ShareTarget)> {
        self.last_share_target
            .as_ref()
            .map(|(p, t)| (p.as_str(), *t))
    }

    // ------------------------------------------------------------------------
    // Aero Glass Toolbar: Circular Back/Forward, Breadcrumbs, Instant Search
    // ------------------------------------------------------------------------

    pub fn can_go_back(&self) -> bool {
        self.history_idx > 0
    }

    pub fn can_go_forward(&self) -> bool {
        self.history_idx + 1 < self.history.len()
    }

    pub fn navigate_to(&mut self, path: &str) {
        let normalized = normalize_win7_path(path);
        if normalized.eq_ignore_ascii_case(&self.current_path) {
            self.search_query.clear();
            self.refresh_items();
            return;
        }
        self.history.truncate(self.history_idx + 1);
        self.history.push(normalized.clone());
        self.history_idx = self.history.len() - 1;
        self.current_path = normalized;
        self.search_query.clear();
        self.refresh_items();
    }

    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_idx -= 1;
        self.current_path = self.history[self.history_idx].clone();
        self.search_query.clear();
        self.refresh_items();
        true
    }

    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_idx += 1;
        self.current_path = self.history[self.history_idx].clone();
        self.search_query.clear();
        self.refresh_items();
        true
    }

    pub fn go_up(&mut self) -> bool {
        let cur = self.current_path.as_str();
        if cur.eq_ignore_ascii_case("Computer") || cur.eq_ignore_ascii_case("Libraries") {
            return false;
        }
        if cur.eq_ignore_ascii_case("C:\\") {
            self.navigate_to("Computer");
            return true;
        }
        if let Some(idx) = cur.rfind('\\') {
            let parent = if idx == 2 && cur.as_bytes().get(1) == Some(&b':') {
                "C:\\".to_string()
            } else {
                cur[..idx].to_string()
            };
            self.navigate_to(&parent);
            return true;
        }
        false
    }

    /// Builds clickable Windows 7 Aero Glass breadcrumb segments for `current_path`.
    pub fn breadcrumbs(&self) -> Vec<Win7BreadcrumbSegment> {
        let cur = self.current_path.as_str();
        if cur.eq_ignore_ascii_case("Computer") {
            return vec![Win7BreadcrumbSegment {
                label: "Computer".to_string(),
                target_path: "Computer".to_string(),
            }];
        }
        if cur.eq_ignore_ascii_case("Libraries") {
            return vec![Win7BreadcrumbSegment {
                label: "Libraries".to_string(),
                target_path: "Libraries".to_string(),
            }];
        }
        if let Some(rest) = cur.strip_prefix("Libraries\\") {
            return vec![
                Win7BreadcrumbSegment {
                    label: "Libraries".to_string(),
                    target_path: "Libraries".to_string(),
                },
                Win7BreadcrumbSegment {
                    label: rest.to_string(),
                    target_path: cur.to_string(),
                },
            ];
        }
        if cur.len() >= 2 && cur.as_bytes()[1] == b':' {
            let mut segs = vec![
                Win7BreadcrumbSegment {
                    label: "Computer".to_string(),
                    target_path: "Computer".to_string(),
                },
                Win7BreadcrumbSegment {
                    label: "Local Disk (C:)".to_string(),
                    target_path: "C:\\".to_string(),
                },
            ];
            let tail = cur[2..].trim_start_matches('\\');
            if !tail.is_empty() {
                let mut acc = "C:".to_string();
                for part in tail.split('\\') {
                    if part.is_empty() {
                        continue;
                    }
                    acc.push('\\');
                    acc.push_str(part);
                    segs.push(Win7BreadcrumbSegment {
                        label: part.to_string(),
                        target_path: acc.clone(),
                    });
                }
            }
            return segs;
        }
        vec![Win7BreadcrumbSegment {
            label: cur.to_string(),
            target_path: cur.to_string(),
        }]
    }

    pub fn click_breadcrumb(&mut self, index: usize) -> bool {
        let segs = self.breadcrumbs();
        let Some(seg) = segs.get(index) else {
            return false;
        };
        self.navigate_to(&seg.target_path);
        true
    }

    /// Updates the Instant Search query and filters items in real time.
    pub fn set_search_query(&mut self, query: &str) {
        self.search_query = query.to_string();
        self.refresh_items();
    }

    pub fn clear_search(&mut self) {
        self.search_query.clear();
        self.refresh_items();
    }

    // ------------------------------------------------------------------------
    // Command Bar: Organize, Include in library, Share with, New folder, View
    // ------------------------------------------------------------------------

    /// Returns the authentic Windows 7 Command Bar button labels for the current location.
    pub fn command_bar_buttons(&self) -> Vec<(Win7CommandBarButton, &'static str)> {
        let mut btns = vec![(Win7CommandBarButton::Organize, "Organize")];
        if !self.current_path.eq_ignore_ascii_case("Computer") {
            btns.push((Win7CommandBarButton::IncludeInLibrary, "Include in library"));
            btns.push((Win7CommandBarButton::ShareWith, "Share with"));
            btns.push((Win7CommandBarButton::NewFolder, "New folder"));
        }
        btns.push((Win7CommandBarButton::ChangeView, "Change your view"));
        btns
    }

    /// Executes an `Organize` Command Bar menu action.
    pub fn run_organize_action(&mut self, action: Win7OrganizeAction) -> bool {
        match action {
            Win7OrganizeAction::SelectAll => {
                self.select_all();
                true
            }
            Win7OrganizeAction::DeleteSelected => {
                let to_delete: Vec<String> = self
                    .items
                    .iter()
                    .filter(|i| i.selected && !i.is_drive)
                    .map(|i| i.full_path.clone())
                    .collect();
                if to_delete.is_empty() {
                    return false;
                }
                self.vfs.retain(|e| {
                    !to_delete
                        .iter()
                        .any(|del| e.full_path.eq_ignore_ascii_case(del))
                });
                self.refresh_items();
                true
            }
            Win7OrganizeAction::RenameSelected => false,
            Win7OrganizeAction::ToggleDetailsPane => {
                self.details_pane_visible = !self.details_pane_visible;
                true
            }
            Win7OrganizeAction::TogglePreviewPane => {
                self.preview_pane_visible = !self.preview_pane_visible;
                true
            }
        }
    }

    /// Renames the first selected item in the current directory.
    pub fn rename_selected(&mut self, new_name: &str) -> bool {
        let clean = new_name.trim();
        if clean.is_empty() || clean.contains('\\') || clean.contains('/') {
            return false;
        }
        let Some(sel_path) = self
            .items
            .iter()
            .find(|i| i.selected && !i.is_drive)
            .map(|i| i.full_path.clone())
        else {
            return false;
        };
        let Some(entry) = self
            .vfs
            .iter_mut()
            .find(|e| e.full_path.eq_ignore_ascii_case(&sel_path))
        else {
            return false;
        };
        let parent = entry.parent_path.clone();
        entry.name = clean.to_string();
        entry.full_path = join_win_path(&parent, clean);
        self.refresh_items();
        true
    }

    /// Includes the current folder (or selected folder) into one of the 4 Windows 7 Libraries.
    pub fn include_in_library(&mut self, library: Win7Library) -> bool {
        let target = self
            .items
            .iter()
            .find(|i| i.selected && i.is_dir && !i.is_drive)
            .map(|i| i.full_path.clone())
            .unwrap_or_else(|| self.resolve_active_fs_dir());
        if target.is_empty() || target.eq_ignore_ascii_case("Computer") {
            return false;
        }
        let list = self
            .library_folders
            .entry(library.virtual_path().to_string())
            .or_default();
        if !list.iter().any(|p| p.eq_ignore_ascii_case(&target)) {
            list.push(target);
        }
        true
    }

    /// Returns the folders currently included in `library`.
    pub fn library_folders(&self, library: Win7Library) -> &[String] {
        self.library_folders
            .get(library.virtual_path())
            .map(|v| v.as_slice())
            .unwrap_or(&[])
    }

    /// Applies a `Share with` target to the selected item (or current folder).
    pub fn share_with(&mut self, target: Win7ShareTarget) -> bool {
        let path = self
            .items
            .iter()
            .find(|i| i.selected)
            .map(|i| i.full_path.clone())
            .unwrap_or_else(|| self.current_path.clone());
        self.last_share_target = Some((path, target));
        true
    }

    /// Creates `New folder` (or `New folder (2)`, `New folder (3)`, ...) in the active folder.
    pub fn create_new_folder(&mut self) -> Option<String> {
        let parent = self.resolve_active_fs_dir();
        if parent.is_empty() || parent.eq_ignore_ascii_case("Computer") {
            return None;
        }
        let mut candidate = "New folder".to_string();
        let mut n = 2u32;
        while self.vfs.iter().any(|e| {
            e.parent_path.eq_ignore_ascii_case(&parent) && e.name.eq_ignore_ascii_case(&candidate)
        }) {
            candidate = format!("New folder ({n})");
            n += 1;
        }
        let full_path = join_win_path(&parent, &candidate);
        self.vfs.push(VfsEntry {
            name: candidate.clone(),
            full_path: full_path.clone(),
            parent_path: parent,
            type_desc: "File folder".to_string(),
            is_dir: true,
            size_bytes: 0,
            modified_label: "07/14/2009 12:00 PM".to_string(),
            modified_unix: 1_247_572_800,
        });
        self.refresh_items();
        for item in &mut self.items {
            item.selected = item.full_path.eq_ignore_ascii_case(&full_path);
        }
        Some(candidate)
    }

    // ------------------------------------------------------------------------
    // Collapsible Left Navigation Tree
    // ------------------------------------------------------------------------

    pub fn nav_nodes(&self) -> &[Win7NavNode] {
        &self.nav_nodes
    }

    /// Returns only currently visible navigation nodes (respecting collapsed parents).
    pub fn visible_nav_nodes(&self) -> Vec<&Win7NavNode> {
        let mut out = Vec::new();
        for node in &self.nav_nodes {
            if let Some(pid) = node.parent_id {
                let parent_expanded = self
                    .nav_nodes
                    .iter()
                    .find(|n| n.id == pid)
                    .map(|p| p.expanded)
                    .unwrap_or(true);
                if !parent_expanded {
                    continue;
                }
            }
            out.push(node);
        }
        out
    }

    /// Toggles expand/collapse state for an expandable navigation tree node.
    pub fn toggle_nav_node(&mut self, node_id: u32) -> bool {
        let Some(node) = self.nav_nodes.iter_mut().find(|n| n.id == node_id) else {
            return false;
        };
        if !node.expandable {
            return false;
        }
        node.expanded = !node.expanded;
        true
    }

    /// Navigates to the target path of navigation tree node `node_id`.
    pub fn click_nav_node(&mut self, node_id: u32) -> bool {
        let Some(target) = self
            .nav_nodes
            .iter()
            .find(|n| n.id == node_id)
            .map(|n| n.target_path.clone())
        else {
            return false;
        };
        self.navigate_to(&target);
        true
    }

    // ------------------------------------------------------------------------
    // ShellView Items, Selection, Open, and Bottom Details Pane
    // ------------------------------------------------------------------------

    pub fn items(&self) -> &[Win7ExplorerItem] {
        &self.items
    }

    pub fn select_item(&mut self, index: usize, multi_select: bool) -> bool {
        if index >= self.items.len() {
            return false;
        }
        if !multi_select {
            for item in &mut self.items {
                item.selected = false;
            }
            self.items[index].selected = true;
        } else {
            self.items[index].selected = !self.items[index].selected;
        }
        true
    }

    pub fn select_all(&mut self) {
        for item in &mut self.items {
            item.selected = true;
        }
    }

    pub fn clear_selection(&mut self) {
        for item in &mut self.items {
            item.selected = false;
        }
    }

    /// Opens item at `index` (navigates into folder/library/drive, returns opened path).
    pub fn open_item(&mut self, index: usize) -> Option<String> {
        let item = self.items.get(index)?.clone();
        if item.is_dir || item.is_drive {
            self.navigate_to(&item.full_path);
            Some(item.full_path)
        } else {
            Some(item.full_path)
        }
    }

    /// Computes live metadata for the bottom 54px Windows 7 Details pane.
    pub fn details_pane_summary(&self) -> Win7DetailsPaneSummary {
        let selected: Vec<&Win7ExplorerItem> = self.items.iter().filter(|i| i.selected).collect();
        let item_count = self.items.len();
        let selected_count = selected.len();

        if selected_count == 0 {
            let label = self
                .breadcrumbs()
                .last()
                .map(|b| b.label.clone())
                .unwrap_or_else(|| "Windows Explorer".to_string());
            let secondary = if item_count == 1 {
                "1 item".to_string()
            } else {
                format!("{item_count} items")
            };
            return Win7DetailsPaneSummary {
                primary_title: label,
                secondary_line: secondary,
                item_count,
                selected_count: 0,
            };
        }

        if selected_count == 1 {
            let it = selected[0];
            let secondary = if it.is_drive {
                let free_gb = it.free_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
                let total_gb = it.total_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
                format!("{:.1} GB free of {:.1} GB  |  NTFS", free_gb, total_gb)
            } else if it.is_dir {
                format!("{}  |  Date modified: {}", it.type_desc, it.modified_label)
            } else {
                format!(
                    "{}  |  Size: {}  |  Date modified: {}",
                    it.type_desc,
                    format_size_kb(it.size_bytes),
                    it.modified_label
                )
            };
            return Win7DetailsPaneSummary {
                primary_title: it.name.clone(),
                secondary_line: secondary,
                item_count,
                selected_count: 1,
            };
        }

        let total_size: u64 = selected.iter().map(|i| i.size_bytes).sum();
        Win7DetailsPaneSummary {
            primary_title: format!("{selected_count} items selected"),
            secondary_line: format!("Total size: {}", format_size_kb(total_size)),
            item_count,
            selected_count,
        }
    }

    // ------------------------------------------------------------------------
    // Desktop Icons & Start Menu (Full vibeDOS App Suite)
    // ------------------------------------------------------------------------

    /// Returns Windows 7 Desktop icons: shell special icons (`Computer`, `Darcy Reed`,
    /// `Recycle Bin`, `Games`) plus key shortcuts across the full vibeDOS suite
    /// (Internet Explorer, Claude, Antigravity, VS Code, Cursor, OpenCode, Vesktop,
    /// Prism Launcher, DOOM, and classic Win32 apps).
    pub fn desktop_icons(&self) -> Vec<Win7DesktopIcon> {
        let mut icons = vec![
            Win7DesktopIcon {
                id: "computer".to_string(),
                label: "Computer".to_string(),
                exe_name: "explorer.exe".to_string(),
                icon_slug: "computer".to_string(),
                is_shell_special: true,
                catalog_id: None,
            },
            Win7DesktopIcon {
                id: "user-files".to_string(),
                label: "Darcy Reed".to_string(),
                exe_name: "explorer.exe".to_string(),
                icon_slug: "documents".to_string(),
                is_shell_special: true,
                catalog_id: None,
            },
            Win7DesktopIcon {
                id: "recycle-bin".to_string(),
                label: "Recycle Bin".to_string(),
                exe_name: "explorer.exe".to_string(),
                icon_slug: "recycle-bin".to_string(),
                is_shell_special: true,
                catalog_id: None,
            },
            Win7DesktopIcon {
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
            icons.push(Win7DesktopIcon {
                id: entry.id.to_string(),
                label: entry.display_name.to_string(),
                exe_name: entry.exe_name.to_string(),
                icon_slug: entry.icon_slug.to_string(),
                is_shell_special: false,
                catalog_id: Some(entry.id.to_string()),
            });
        };

        for id in headline_ids {
            if let Some(entry) = full_app_catalog::lookup_entry(id, WIN7_EDITION_ID) {
                push_catalog_entry(entry);
            }
        }
        for entry in full_app_catalog::desktop_shortcuts_for_edition(WIN7_EDITION_ID) {
            push_catalog_entry(entry);
        }

        icons
    }

    /// Returns the Windows 7 Aero Start Menu containing pinned items and the full
    /// `All Programs` hierarchy covering every app in `full_app_catalog`.
    pub fn start_menu(&self) -> Win7StartMenu {
        let mut pinned_items: Vec<Win7StartMenuEntry> = Vec::new();
        let headline_pinned = [
            "iexplore",
            "explorer",
            "wmplayer",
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
            pinned_items.push(catalog_to_win7_start_entry(entry, true));
        };

        for id in headline_pinned {
            if let Some(entry) = full_app_catalog::lookup_entry(id, WIN7_EDITION_ID) {
                push_pinned(entry);
            }
        }
        for entry in full_app_catalog::pinned_start_apps_for_edition(WIN7_EDITION_ID) {
            push_pinned(entry);
        }

        let all_programs: Vec<Win7StartMenuGroup> =
            full_app_catalog::all_apps_grouped(WIN7_EDITION_ID)
                .into_iter()
                .map(|sec| Win7StartMenuGroup {
                    group: sec.group,
                    label: sec.label.to_string(),
                    folder_id: sec.folder_id.to_string(),
                    entries: sec
                        .entries
                        .into_iter()
                        .map(|e| catalog_to_win7_start_entry(e, false))
                        .collect(),
                })
                .collect();

        let total_apps = all_programs.iter().map(|g| g.entries.len()).sum();

        Win7StartMenu {
            pinned_items,
            all_programs,
            total_apps,
        }
    }

    /// Searches the full vibeDOS application catalog from the Windows 7 Start Menu search box.
    pub fn search_start_menu(&self, query: &str, max_results: usize) -> Vec<Win7StartMenuEntry> {
        full_app_catalog::search_catalog(query, WIN7_EDITION_ID, max_results)
            .into_iter()
            .map(|e| catalog_to_win7_start_entry(e, false))
            .collect()
    }

    // ------------------------------------------------------------------------
    // Internal refresh & sorting helpers
    // ------------------------------------------------------------------------

    fn resolve_active_fs_dir(&self) -> String {
        if let Some(folders) = self.library_folders.get(&self.current_path) {
            if let Some(first) = folders.first() {
                return first.clone();
            }
        }
        if self.current_path.eq_ignore_ascii_case("Libraries") {
            return "C:\\Users\\Darcy Reed\\Documents".to_string();
        }
        self.current_path.clone()
    }

    fn refresh_items(&mut self) {
        self.items.clear();
        let query = self.search_query.trim().to_ascii_lowercase();

        if self.current_path.eq_ignore_ascii_case("Computer") {
            // Authentic single C: drive ONLY (zero fake D: drive).
            let c_drive = Win7ExplorerItem {
                name: "Local Disk (C:)".to_string(),
                full_path: "C:\\".to_string(),
                type_desc: "Local Disk".to_string(),
                is_dir: true,
                is_drive: true,
                size_bytes: self.c_drive_total_bytes,
                free_bytes: self.c_drive_free_bytes,
                total_bytes: self.c_drive_total_bytes,
                modified_label: String::new(),
                modified_unix: 0,
                selected: false,
            };
            if query.is_empty() || c_drive.name.to_ascii_lowercase().contains(&query) {
                self.items.push(c_drive);
            }
            return;
        }

        if self.current_path.eq_ignore_ascii_case("Libraries") && query.is_empty() {
            for lib in Win7Library::ALL {
                self.items.push(Win7ExplorerItem {
                    name: lib.label().to_string(),
                    full_path: lib.virtual_path().to_string(),
                    type_desc: "Library".to_string(),
                    is_dir: true,
                    is_drive: false,
                    size_bytes: 0,
                    free_bytes: 0,
                    total_bytes: 0,
                    modified_label: "07/14/2009 05:14 PM".to_string(),
                    modified_unix: 1_247_591_640,
                    selected: false,
                });
            }
            self.apply_sort();
            return;
        }

        let roots: Vec<String> = if let Some(folders) = self.library_folders.get(&self.current_path)
        {
            folders.clone()
        } else if self.current_path.eq_ignore_ascii_case("Libraries") {
            Win7Library::ALL
                .iter()
                .map(|l| l.default_folder_path().to_string())
                .collect()
        } else {
            vec![self.current_path.clone()]
        };

        for entry in &self.vfs {
            let matches_scope = if query.is_empty() {
                roots
                    .iter()
                    .any(|r| entry.parent_path.eq_ignore_ascii_case(r))
            } else {
                let in_subtree = roots.iter().any(|r| {
                    let r_up = r.to_ascii_uppercase();
                    let p_up = entry.parent_path.to_ascii_uppercase();
                    p_up == r_up || p_up.starts_with(&format!("{}\\", r_up.trim_end_matches('\\')))
                });
                in_subtree && entry.name.to_ascii_lowercase().contains(&query)
            };
            if matches_scope {
                self.items.push(Win7ExplorerItem {
                    name: entry.name.clone(),
                    full_path: entry.full_path.clone(),
                    type_desc: entry.type_desc.clone(),
                    is_dir: entry.is_dir,
                    is_drive: false,
                    size_bytes: entry.size_bytes,
                    free_bytes: 0,
                    total_bytes: 0,
                    modified_label: entry.modified_label.clone(),
                    modified_unix: entry.modified_unix,
                    selected: false,
                });
            }
        }
        self.apply_sort();
    }

    fn apply_sort(&mut self) {
        let col = self.sort_column;
        let asc = self.sort_ascending;
        self.items.sort_by(|a, b| {
            // Windows Explorer always groups folders ahead of files.
            match (a.is_dir, b.is_dir) {
                (true, false) => return std::cmp::Ordering::Less,
                (false, true) => return std::cmp::Ordering::Greater,
                _ => {}
            }
            let ord = match col {
                Win7SortColumn::Name => a
                    .name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase()),
                Win7SortColumn::DateModified => a.modified_unix.cmp(&b.modified_unix),
                Win7SortColumn::Type => a
                    .type_desc
                    .to_ascii_lowercase()
                    .cmp(&b.type_desc.to_ascii_lowercase()),
                Win7SortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
            };
            let ord = if ord == std::cmp::Ordering::Equal {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            } else {
                ord
            };
            if asc {
                ord
            } else {
                ord.reverse()
            }
        });
    }
}

fn normalize_win7_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("C:") || trimmed.eq_ignore_ascii_case("C:\\") {
        return "C:\\".to_string();
    }
    trimmed.trim_end_matches('\\').to_string()
}

fn join_win_path(parent: &str, child: &str) -> String {
    if parent.ends_with('\\') {
        format!("{parent}{child}")
    } else {
        format!("{parent}\\{child}")
    }
}

fn format_size_kb(bytes: u64) -> String {
    if bytes == 0 {
        return "0 KB".to_string();
    }
    let kb = bytes.div_ceil(1024);
    format!("{kb} KB")
}

fn default_win7_nav_tree() -> Vec<Win7NavNode> {
    vec![
        Win7NavNode {
            id: 1,
            parent_id: None,
            depth: 0,
            label: "Favorites".to_string(),
            target_path: "C:\\Users\\Darcy Reed\\Desktop".to_string(),
            expandable: true,
            expanded: true,
        },
        Win7NavNode {
            id: 2,
            parent_id: Some(1),
            depth: 1,
            label: "Desktop".to_string(),
            target_path: "C:\\Users\\Darcy Reed\\Desktop".to_string(),
            expandable: false,
            expanded: false,
        },
        Win7NavNode {
            id: 3,
            parent_id: Some(1),
            depth: 1,
            label: "Downloads".to_string(),
            target_path: "C:\\Users\\Darcy Reed\\Downloads".to_string(),
            expandable: false,
            expanded: false,
        },
        Win7NavNode {
            id: 10,
            parent_id: None,
            depth: 0,
            label: "Libraries".to_string(),
            target_path: "Libraries".to_string(),
            expandable: true,
            expanded: true,
        },
        Win7NavNode {
            id: 11,
            parent_id: Some(10),
            depth: 1,
            label: "Documents".to_string(),
            target_path: "Libraries\\Documents".to_string(),
            expandable: false,
            expanded: false,
        },
        Win7NavNode {
            id: 12,
            parent_id: Some(10),
            depth: 1,
            label: "Music".to_string(),
            target_path: "Libraries\\Music".to_string(),
            expandable: false,
            expanded: false,
        },
        Win7NavNode {
            id: 13,
            parent_id: Some(10),
            depth: 1,
            label: "Pictures".to_string(),
            target_path: "Libraries\\Pictures".to_string(),
            expandable: false,
            expanded: false,
        },
        Win7NavNode {
            id: 14,
            parent_id: Some(10),
            depth: 1,
            label: "Videos".to_string(),
            target_path: "Libraries\\Videos".to_string(),
            expandable: false,
            expanded: false,
        },
        Win7NavNode {
            id: 20,
            parent_id: None,
            depth: 0,
            label: "Homegroup".to_string(),
            target_path: "Libraries".to_string(),
            expandable: false,
            expanded: false,
        },
        Win7NavNode {
            id: 30,
            parent_id: None,
            depth: 0,
            label: "Computer".to_string(),
            target_path: "Computer".to_string(),
            expandable: true,
            expanded: true,
        },
        Win7NavNode {
            id: 31,
            parent_id: Some(30),
            depth: 1,
            label: "Local Disk (C:)".to_string(),
            target_path: "C:\\".to_string(),
            expandable: false,
            expanded: false,
        },
        Win7NavNode {
            id: 40,
            parent_id: None,
            depth: 0,
            label: "Network".to_string(),
            target_path: "Computer".to_string(),
            expandable: false,
            expanded: false,
        },
    ]
}

fn default_win7_vfs() -> Vec<VfsEntry> {
    fn push_dir(v: &mut Vec<VfsEntry>, parent: &str, name: &str, ts_label: &str, ts_unix: u64) {
        v.push(VfsEntry {
            name: name.to_string(),
            full_path: join_win_path(parent, name),
            parent_path: parent.to_string(),
            type_desc: "File folder".to_string(),
            is_dir: true,
            size_bytes: 0,
            modified_label: ts_label.to_string(),
            modified_unix: ts_unix,
        });
    }
    fn push_file(
        v: &mut Vec<VfsEntry>,
        parent: &str,
        name: &str,
        kind: &str,
        size: u64,
        ts_label: &str,
        ts_unix: u64,
    ) {
        v.push(VfsEntry {
            name: name.to_string(),
            full_path: join_win_path(parent, name),
            parent_path: parent.to_string(),
            type_desc: kind.to_string(),
            is_dir: false,
            size_bytes: size,
            modified_label: ts_label.to_string(),
            modified_unix: ts_unix,
        });
    }

    let mut v = Vec::new();
    push_dir(&mut v, "C:\\", "Program Files", "07/14/2009 03:20 AM", 1_247_541_600);
    push_dir(&mut v, "C:\\", "Users", "07/14/2009 03:20 AM", 1_247_541_600);
    push_dir(&mut v, "C:\\", "Windows", "07/14/2009 03:20 AM", 1_247_541_600);

    push_dir(&mut v, "C:\\Users", "Darcy Reed", "07/14/2009 05:14 PM", 1_247_591_640);
    push_dir(&mut v, "C:\\Users\\Darcy Reed", "Desktop", "07/14/2009 05:14 PM", 1_247_591_640);
    push_dir(&mut v, "C:\\Users\\Darcy Reed", "Documents", "07/14/2009 05:14 PM", 1_247_591_640);
    push_dir(&mut v, "C:\\Users\\Darcy Reed", "Downloads", "07/14/2009 05:14 PM", 1_247_591_640);
    push_dir(&mut v, "C:\\Users\\Darcy Reed", "Music", "07/14/2009 05:14 PM", 1_247_591_640);
    push_dir(&mut v, "C:\\Users\\Darcy Reed", "Pictures", "07/14/2009 05:14 PM", 1_247_591_640);
    push_dir(&mut v, "C:\\Users\\Darcy Reed", "Videos", "07/14/2009 05:14 PM", 1_247_591_640);

    push_dir(&mut v, "C:\\Users\\Darcy Reed\\Documents", "Notes", "07/14/2009 06:00 PM", 1_247_594_400);
    push_file(
        &mut v,
        "C:\\Users\\Darcy Reed\\Documents",
        "Readme.txt",
        "Text Document",
        2_048,
        "07/14/2009 05:30 PM",
        1_247_592_600,
    );
    push_file(
        &mut v,
        "C:\\Users\\Darcy Reed\\Documents",
        "Budget.xlsx",
        "Microsoft Excel Worksheet",
        18_432,
        "07/15/2009 09:15 AM",
        1_247_649_300,
    );
    push_file(
        &mut v,
        "C:\\Users\\Darcy Reed\\Documents",
        "Agenda.rtf",
        "Rich Text Format",
        6_144,
        "07/13/2009 04:10 PM",
        1_247_501_400,
    );

    push_file(
        &mut v,
        "C:\\Users\\Darcy Reed\\Music",
        "Kalimba.mp3",
        "MP3 Format Sound",
        8_414_449,
        "07/14/2009 05:14 PM",
        1_247_591_640,
    );
    push_file(
        &mut v,
        "C:\\Users\\Darcy Reed\\Pictures",
        "Chrysanthemum.jpg",
        "JPEG image",
        879_394,
        "07/14/2009 05:14 PM",
        1_247_591_640,
    );
    push_file(
        &mut v,
        "C:\\Users\\Darcy Reed\\Videos",
        "Wildlife.wmv",
        "Windows Media Audio/Video file",
        26_246_026,
        "07/14/2009 05:14 PM",
        1_247_591_640,
    );
    push_file(
        &mut v,
        "C:\\Users\\Darcy Reed\\Desktop",
        "Welcome.txt",
        "Text Document",
        512,
        "07/14/2009 05:20 PM",
        1_247_592_000,
    );
    for shortcut in [
        "Internet Explorer.lnk",
        "Claude.lnk",
        "Antigravity.lnk",
        "VS Code.lnk",
        "Cursor.lnk",
        "OpenCode.lnk",
        "Vesktop.lnk",
        "Prism Launcher.lnk",
        "DOOM (Win32).lnk",
    ] {
        push_file(
            &mut v,
            "C:\\Users\\Darcy Reed\\Desktop",
            shortcut,
            "Shortcut",
            1_024,
            "07/14/2009 05:20 PM",
            1_247_592_000,
        );
    }

    push_dir(
        &mut v,
        "C:\\ProgramData\\Microsoft\\Windows\\Start Menu",
        "Programs",
        "07/14/2009 05:20 PM",
        1_247_592_000,
    );
    for grp in AppMenuGroup::ALL {
        push_dir(
            &mut v,
            "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
            grp.label(),
            "07/14/2009 05:20 PM",
            1_247_592_000,
        );
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aero_glass_toolbar_back_forward_breadcrumbs_and_instant_search() {
        let mut exp = ExplorerWin7::new();
        let layout = exp.compute_layout(900, 600);
        assert_eq!(layout.glass_toolbar.h, WIN7_EXP_GLASS_TOOLBAR_H);
        assert_eq!(layout.btn_back.w, WIN7_EXP_NAV_BTN_DIAMETER);
        assert_eq!(layout.btn_back.h, WIN7_EXP_NAV_BTN_DIAMETER);
        assert_eq!(layout.btn_forward.w, WIN7_EXP_NAV_BTN_DIAMETER);
        assert_eq!(layout.command_bar.h, WIN7_EXP_CMD_BAR_H);
        assert_eq!(layout.details_pane.h, WIN7_EXP_DETAILS_PANE_H);

        assert!(!exp.can_go_back());
        assert!(!exp.can_go_forward());

        exp.navigate_to("C:\\Users\\Darcy Reed\\Documents");
        assert!(exp.can_go_back());
        assert!(!exp.can_go_forward());

        let crumbs = exp.breadcrumbs();
        let labels: Vec<&str> = crumbs.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(
            labels,
            vec!["Computer", "Local Disk (C:)", "Users", "Darcy Reed", "Documents"]
        );

        // Instant Search filters live inside current folder.
        assert_eq!(exp.search_placeholder(), "Search Documents");
        exp.set_search_query("budg");
        assert_eq!(exp.items().len(), 1);
        assert_eq!(exp.items()[0].name, "Budget.xlsx");
        exp.clear_search();
        assert_eq!(exp.items().len(), 4);

        // Click breadcrumb segment 1 ("Local Disk (C:)"), then Back/Forward.
        assert!(exp.click_breadcrumb(1));
        assert_eq!(exp.current_path(), "C:\\");
        assert!(exp.go_back());
        assert_eq!(exp.current_path(), "C:\\Users\\Darcy Reed\\Documents");
        assert!(exp.can_go_forward());
        assert!(exp.go_forward());
        assert_eq!(exp.current_path(), "C:\\");
    }

    #[test]
    fn libraries_and_computer_have_only_c_drive_zero_fake_d_drive() {
        let mut exp = ExplorerWin7::new();

        // Nav tree must contain Libraries + 4 libraries + Computer + Local Disk (C:) and ZERO D:.
        for node in exp.nav_nodes() {
            assert!(
                !node.label.contains("D:") && !node.target_path.to_ascii_uppercase().starts_with("D:"),
                "fake D: drive must never appear in Win7 nav tree: {}",
                node.label
            );
        }

        // Default Libraries root lists Documents, Music, Pictures, Videos.
        let lib_names: Vec<&str> = exp.items().iter().map(|i| i.name.as_str()).collect();
        assert_eq!(lib_names, vec!["Documents", "Music", "Pictures", "Videos"]);

        // Computer view lists Local Disk (C:) ONLY.
        exp.navigate_to("Computer");
        assert_eq!(exp.items().len(), 1);
        assert_eq!(exp.items()[0].name, "Local Disk (C:)");
        assert_eq!(exp.items()[0].full_path, "C:\\");
        assert!(exp.select_item(0, false));
        let details = exp.details_pane_summary();
        assert_eq!(details.primary_title, "Local Disk (C:)");
        assert!(details.secondary_line.contains("GB free of"));
        assert!(details.secondary_line.contains("NTFS"));
    }

    #[test]
    fn command_bar_organize_library_share_new_folder_and_collapsible_nav_tree() {
        let mut exp = ExplorerWin7::new();
        exp.navigate_to("C:\\Users\\Darcy Reed\\Documents");

        let cmds: Vec<&str> = exp
            .command_bar_buttons()
            .into_iter()
            .map(|(_, lbl)| lbl)
            .collect();
        assert_eq!(
            cmds,
            vec![
                "Organize",
                "Include in library",
                "Share with",
                "New folder",
                "Change your view"
            ]
        );

        // New folder creates "New folder" then "New folder (2)".
        assert_eq!(exp.create_new_folder().as_deref(), Some("New folder"));
        assert_eq!(exp.create_new_folder().as_deref(), Some("New folder (2)"));
        assert!(exp.rename_selected("Projects"));
        assert!(exp.items().iter().any(|i| i.name == "Projects"));

        // Include in library + Share with.
        assert!(exp.include_in_library(Win7Library::Pictures));
        assert!(exp
            .library_folders(Win7Library::Pictures)
            .iter()
            .any(|p| p.eq_ignore_ascii_case("C:\\Users\\Darcy Reed\\Documents")));
        assert!(exp.share_with(Win7ShareTarget::HomegroupReadWrite));
        assert_eq!(
            exp.last_share_target().map(|(_, t)| t),
            Some(Win7ShareTarget::HomegroupReadWrite)
        );

        // Organize toggles Details pane & Preview pane.
        assert!(exp.details_pane_visible());
        assert!(exp.run_organize_action(Win7OrganizeAction::ToggleDetailsPane));
        assert!(!exp.details_pane_visible());
        assert!(exp.run_organize_action(Win7OrganizeAction::TogglePreviewPane));
        assert!(exp.preview_pane_visible());

        // Collapsing "Libraries" (id=10) hides its 4 children; expanding restores them.
        let before = exp.visible_nav_nodes().len();
        assert!(exp.toggle_nav_node(10));
        assert_eq!(exp.visible_nav_nodes().len(), before - 4);
        assert!(exp.toggle_nav_node(10));
        assert_eq!(exp.visible_nav_nodes().len(), before);
    }

    #[test]
    fn details_and_icons_views_column_sort_resize_and_details_pane() {
        let mut exp = ExplorerWin7::new();
        exp.navigate_to("C:\\Users\\Darcy Reed\\Documents");

        // View mode cycling (Details -> Large Icons -> Medium Icons -> List -> Tiles -> Details).
        assert_eq!(exp.view_mode(), Win7ViewMode::Details);
        assert_eq!(exp.cycle_view_mode(), Win7ViewMode::LargeIcons);
        assert_eq!(exp.cycle_view_mode(), Win7ViewMode::MediumIcons);
        exp.set_view_mode(Win7ViewMode::Details);

        // Sort by Size ascending -> folder "Notes" still first, then Readme (2K), Agenda (6K), Budget (18K).
        exp.sort_by_column(Win7SortColumn::Size);
        let names_asc: Vec<&str> = exp.items().iter().map(|i| i.name.as_str()).collect();
        assert_eq!(
            names_asc,
            vec!["Notes", "Readme.txt", "Agenda.rtf", "Budget.xlsx"]
        );

        // Click Size again -> descending (Budget 18K first among files, folder still first).
        exp.sort_by_column(Win7SortColumn::Size);
        assert!(!exp.sort_ascending());
        let names_desc: Vec<&str> = exp.items().iter().map(|i| i.name.as_str()).collect();
        assert_eq!(
            names_desc,
            vec!["Notes", "Budget.xlsx", "Agenda.rtf", "Readme.txt"]
        );

        // Column resize respects minimum column width (48px).
        exp.resize_column(Win7SortColumn::Name, 310);
        assert_eq!(exp.columns()[0].width_px, 310);
        exp.resize_column(Win7SortColumn::Size, 12);
        assert_eq!(exp.columns()[3].width_px, WIN7_EXP_MIN_COL_W);

        // Bottom Details pane tracks 0, 1, and multi-selection live.
        assert_eq!(exp.details_pane_summary().secondary_line, "4 items");
        assert!(exp.select_item(1, false));
        let one = exp.details_pane_summary();
        assert_eq!(one.primary_title, "Budget.xlsx");
        assert!(one.secondary_line.contains("18 KB"));
        assert!(exp.select_item(2, true));
        let two = exp.details_pane_summary();
        assert_eq!(two.primary_title, "2 items selected");
        assert!(two.secondary_line.contains("24 KB"));
    }

    #[test]
    fn win7_start_menu_and_desktop_expose_full_vibedos_app_suite() {
        let mut exp = ExplorerWin7::new();
        let icons = exp.desktop_icons();
        for required_label in [
            "Computer",
            "Darcy Reed",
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
                "missing Win7 desktop icon: {required_label}"
            );
        }

        let menu = exp.start_menu();
        let catalog_total = full_app_catalog::all_entries_for_edition(WIN7_EDITION_ID).len();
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
                "missing Win7 All Programs entry: {required_id}"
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
                "missing Win7 pinned Start Menu item: {pinned_id}"
            );
        }

        let hits = exp.search_start_menu("antigravity", 5);
        assert!(hits.iter().any(|h| h.id == "antigravity"));

        exp.navigate_to("C:\\Users\\Darcy Reed\\Desktop");
        assert!(exp.items().iter().any(|i| i.name == "Claude.lnk"));
        assert!(exp.items().iter().any(|i| i.name == "Antigravity.lnk"));

        exp.navigate_to("C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs");
        assert_eq!(exp.items().len(), AppMenuGroup::ALL.len());
    }
}
