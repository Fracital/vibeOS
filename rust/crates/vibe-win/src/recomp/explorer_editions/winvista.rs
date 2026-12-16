//! Reassembled Windows Vista `explorer.exe` (`shell32.dll` / `browseui.dll`) port.
//!
//! Direct 1:1 Rust port of `c_ref/explorer_vista.c` modeling authentic Windows
//! Vista Explorer (6.0.6000 through 6.0.6002):
//! - Aero Glass top bar with circular Back/Forward buttons, Breadcrumb bar,
//!   and instant Search box.
//! - Dark-teal Vista Command Bar (`Organize`, `Views`, `Burn`, `New Folder`).
//! - Left Navigation Pane with `Favorite Links` above a collapsible `Folders` tree.
//! - `Computer` view containing `Local Disk (C:)` with Vista's horizontal
//!   capacity bar (blue normally, red at >= 90% full).
//! - Bottom Details pane summarizing selection metadata or total item count.
//! - Details column sorting (folders first) and clamped column resizing.

#![forbid(unsafe_code)]

use std::cmp::Ordering;

// ---------------------------------------------------------------------------
// Authentic Windows Vista Explorer constants (1:1 with explorer_vista.c)
// ---------------------------------------------------------------------------

pub const EXPLORER_VISTA_TOPBAR_HEIGHT_PX: i32 = 38;
pub const EXPLORER_VISTA_NAV_BTN_DIAMETER_PX: i32 = 26;
pub const EXPLORER_VISTA_SEARCH_BOX_WIDTH_PX: i32 = 210;
pub const EXPLORER_VISTA_COMMANDBAR_HEIGHT_PX: i32 = 31;
pub const EXPLORER_VISTA_NAV_PANE_WIDTH_PX: i32 = 196;
pub const EXPLORER_VISTA_DETAILS_PANE_HEIGHT_PX: i32 = 56;
pub const EXPLORER_VISTA_COL_HEADER_HEIGHT_PX: i32 = 24;
pub const EXPLORER_VISTA_ROW_HEIGHT_PX: i32 = 22;
pub const EXPLORER_VISTA_MIN_COL_WIDTH_PX: i32 = 48;
pub const EXPLORER_VISTA_MAX_COL_WIDTH_PX: i32 = 640;

pub const EXPLORER_VISTA_GLASS_TOPBAR_BGRA: u32 = 0xA64B_89B8;
pub const EXPLORER_VISTA_COMMANDBAR_TOP_BGRA: u32 = 0xFF5C_4D1B;
pub const EXPLORER_VISTA_COMMANDBAR_BOTTOM_BGRA: u32 = 0xFF3A_2F0D;
pub const EXPLORER_VISTA_DETAILS_PANE_BGRA: u32 = 0xFFF8_F1E8;
pub const EXPLORER_VISTA_DRIVE_BAR_BLUE_BGRA: u32 = 0xFFD8_A026;
pub const EXPLORER_VISTA_DRIVE_BAR_RED_BGRA: u32 = 0xFF28_28DA;
pub const EXPLORER_VISTA_LOW_SPACE_PERMILLE: u32 = 900;

pub const EXPLORER_VISTA_COL_NAME_WIDTH_PX: i32 = 240;
pub const EXPLORER_VISTA_COL_DATE_WIDTH_PX: i32 = 130;
pub const EXPLORER_VISTA_COL_TYPE_WIDTH_PX: i32 = 120;
pub const EXPLORER_VISTA_COL_SIZE_WIDTH_PX: i32 = 90;

// ---------------------------------------------------------------------------
// Core types
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExplorerVistaViewMode {
    ExtraLargeIcons = 0,
    LargeIcons = 1,
    MediumIcons = 2,
    SmallIcons = 3,
    List = 4,
    Details = 5,
    Tiles = 6,
}

impl ExplorerVistaViewMode {
    pub const fn cycle_next(self) -> Self {
        match self {
            Self::ExtraLargeIcons => Self::LargeIcons,
            Self::LargeIcons => Self::MediumIcons,
            Self::MediumIcons => Self::SmallIcons,
            Self::SmallIcons => Self::List,
            Self::List => Self::Details,
            Self::Details => Self::Tiles,
            Self::Tiles => Self::ExtraLargeIcons,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExplorerVistaSortColumn {
    Name = 0,
    DateModified = 1,
    ItemType = 2,
    Size = 3,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExplorerVistaSortOrder {
    Ascending = 0,
    Descending = 1,
}

impl ExplorerVistaSortOrder {
    pub const fn toggle(self) -> Self {
        match self {
            Self::Ascending => Self::Descending,
            Self::Descending => Self::Ascending,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExplorerVistaCommandId {
    Organize = 0,
    Views = 1,
    Burn = 2,
    NewFolder = 3,
    Properties = 4,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExplorerVistaChromeMetrics {
    pub topbar_height: i32,
    pub nav_btn_diameter: i32,
    pub search_box_width: i32,
    pub commandbar_height: i32,
    pub nav_pane_width: i32,
    pub details_pane_height: i32,
    pub col_header_height: i32,
    pub row_height: i32,
    pub glass_topbar_bgra: u32,
    pub commandbar_top_bgra: u32,
    pub commandbar_bottom_bgra: u32,
    pub details_pane_bgra: u32,
}

impl Default for ExplorerVistaChromeMetrics {
    fn default() -> Self {
        explorer_vista_default_metrics()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerVistaCommandButton {
    pub id: ExplorerVistaCommandId,
    pub label: String,
    pub has_dropdown: bool,
    pub enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerVistaBreadcrumbSegment {
    pub label: String,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerVistaFavoriteLink {
    pub label: String,
    pub target_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerVistaFolderTreeNode {
    pub label: String,
    pub path: String,
    pub depth: u8,
    pub expanded: bool,
    pub has_children: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerVistaDriveVolume {
    pub letter: char,
    pub label: String,
    pub file_system: String,
    pub total_bytes: u64,
    pub used_bytes: u64,
}

impl ExplorerVistaDriveVolume {
    pub fn display_name(&self) -> String {
        format!("{} ({}:)", self.label, self.letter)
    }

    pub const fn free_bytes(&self) -> u64 {
        self.total_bytes.saturating_sub(self.used_bytes)
    }

    pub const fn usage_permille(&self) -> u32 {
        explorer_vista_drive_usage_permille(self.used_bytes, self.total_bytes)
    }

    pub const fn is_low_space(&self) -> bool {
        explorer_vista_drive_is_low_space(self.used_bytes, self.total_bytes)
    }

    pub const fn bar_color_bgra(&self) -> u32 {
        explorer_vista_drive_bar_color(self.used_bytes, self.total_bytes)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExplorerVistaColumnDef {
    pub id: ExplorerVistaSortColumn,
    pub title: &'static str,
    pub width_px: i32,
    pub visible: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerVistaListItem {
    pub name: String,
    pub item_type: String,
    pub size_bytes: u64,
    pub modified_epoch: u64,
    pub is_dir: bool,
    pub selected: bool,
    pub authors: Option<String>,
    pub tags: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerVistaDetailsPane {
    pub primary_title: String,
    pub subtitle: String,
    pub selected_count: usize,
    pub total_items: usize,
    pub total_selected_bytes: u64,
    pub authors: Option<String>,
    pub tags: Option<String>,
}

// ---------------------------------------------------------------------------
// Direct 1:1 C reference port functions
// ---------------------------------------------------------------------------

pub const fn explorer_vista_default_metrics() -> ExplorerVistaChromeMetrics {
    ExplorerVistaChromeMetrics {
        topbar_height: EXPLORER_VISTA_TOPBAR_HEIGHT_PX,
        nav_btn_diameter: EXPLORER_VISTA_NAV_BTN_DIAMETER_PX,
        search_box_width: EXPLORER_VISTA_SEARCH_BOX_WIDTH_PX,
        commandbar_height: EXPLORER_VISTA_COMMANDBAR_HEIGHT_PX,
        nav_pane_width: EXPLORER_VISTA_NAV_PANE_WIDTH_PX,
        details_pane_height: EXPLORER_VISTA_DETAILS_PANE_HEIGHT_PX,
        col_header_height: EXPLORER_VISTA_COL_HEADER_HEIGHT_PX,
        row_height: EXPLORER_VISTA_ROW_HEIGHT_PX,
        glass_topbar_bgra: EXPLORER_VISTA_GLASS_TOPBAR_BGRA,
        commandbar_top_bgra: EXPLORER_VISTA_COMMANDBAR_TOP_BGRA,
        commandbar_bottom_bgra: EXPLORER_VISTA_COMMANDBAR_BOTTOM_BGRA,
        details_pane_bgra: EXPLORER_VISTA_DETAILS_PANE_BGRA,
    }
}

pub const fn explorer_vista_clamp_column_width(requested_px: i32) -> i32 {
    if requested_px < EXPLORER_VISTA_MIN_COL_WIDTH_PX {
        EXPLORER_VISTA_MIN_COL_WIDTH_PX
    } else if requested_px > EXPLORER_VISTA_MAX_COL_WIDTH_PX {
        EXPLORER_VISTA_MAX_COL_WIDTH_PX
    } else {
        requested_px
    }
}

pub const fn explorer_vista_drive_usage_permille(used_bytes: u64, total_bytes: u64) -> u32 {
    if total_bytes == 0 {
        return 0;
    }
    if used_bytes >= total_bytes {
        return 1000;
    }
    ((used_bytes as u128 * 1000) / (total_bytes as u128)) as u32
}

pub const fn explorer_vista_drive_is_low_space(used_bytes: u64, total_bytes: u64) -> bool {
    explorer_vista_drive_usage_permille(used_bytes, total_bytes)
        >= EXPLORER_VISTA_LOW_SPACE_PERMILLE
}

pub const fn explorer_vista_drive_bar_color(used_bytes: u64, total_bytes: u64) -> u32 {
    if explorer_vista_drive_is_low_space(used_bytes, total_bytes) {
        EXPLORER_VISTA_DRIVE_BAR_RED_BGRA
    } else {
        EXPLORER_VISTA_DRIVE_BAR_BLUE_BGRA
    }
}

pub fn explorer_vista_compare_items(
    a: &ExplorerVistaListItem,
    b: &ExplorerVistaListItem,
    col: ExplorerVistaSortColumn,
    order: ExplorerVistaSortOrder,
) -> Ordering {
    if a.is_dir != b.is_dir {
        return if a.is_dir {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }

    let mut cmp = match col {
        ExplorerVistaSortColumn::Name => a.name.cmp(&b.name),
        ExplorerVistaSortColumn::DateModified => a.modified_epoch.cmp(&b.modified_epoch),
        ExplorerVistaSortColumn::ItemType => a.item_type.cmp(&b.item_type),
        ExplorerVistaSortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
    };

    if cmp == Ordering::Equal && col != ExplorerVistaSortColumn::Name {
        cmp = a.name.cmp(&b.name);
    }

    match order {
        ExplorerVistaSortOrder::Ascending => cmp,
        ExplorerVistaSortOrder::Descending => cmp.reverse(),
    }
}

// ---------------------------------------------------------------------------
// Stateful Windows Vista Explorer model
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct ExplorerVistaState {
    metrics: ExplorerVistaChromeMetrics,
    history: Vec<String>,
    history_index: usize,
    search_query: String,
    view_mode: ExplorerVistaViewMode,
    sort_column: ExplorerVistaSortColumn,
    sort_order: ExplorerVistaSortOrder,
    columns: [ExplorerVistaColumnDef; 4],
    favorite_links: Vec<ExplorerVistaFavoriteLink>,
    folders_section_expanded: bool,
    folder_tree: Vec<ExplorerVistaFolderTreeNode>,
    drives: Vec<ExplorerVistaDriveVolume>,
    items: Vec<ExplorerVistaListItem>,
    new_folder_counter: u32,
}

impl Default for ExplorerVistaState {
    fn default() -> Self {
        Self::new()
    }
}

impl ExplorerVistaState {
    pub fn new() -> Self {
        let mut state = Self {
            metrics: explorer_vista_default_metrics(),
            history: vec!["Computer".to_string()],
            history_index: 0,
            search_query: String::new(),
            view_mode: ExplorerVistaViewMode::Details,
            sort_column: ExplorerVistaSortColumn::Name,
            sort_order: ExplorerVistaSortOrder::Ascending,
            columns: [
                ExplorerVistaColumnDef {
                    id: ExplorerVistaSortColumn::Name,
                    title: "Name",
                    width_px: EXPLORER_VISTA_COL_NAME_WIDTH_PX,
                    visible: true,
                },
                ExplorerVistaColumnDef {
                    id: ExplorerVistaSortColumn::DateModified,
                    title: "Date modified",
                    width_px: EXPLORER_VISTA_COL_DATE_WIDTH_PX,
                    visible: true,
                },
                ExplorerVistaColumnDef {
                    id: ExplorerVistaSortColumn::ItemType,
                    title: "Type",
                    width_px: EXPLORER_VISTA_COL_TYPE_WIDTH_PX,
                    visible: true,
                },
                ExplorerVistaColumnDef {
                    id: ExplorerVistaSortColumn::Size,
                    title: "Size",
                    width_px: EXPLORER_VISTA_COL_SIZE_WIDTH_PX,
                    visible: true,
                },
            ],
            favorite_links: vec![
                ExplorerVistaFavoriteLink {
                    label: "Documents".to_string(),
                    target_path: "C:\\Users\\User\\Documents".to_string(),
                },
                ExplorerVistaFavoriteLink {
                    label: "Pictures".to_string(),
                    target_path: "C:\\Users\\User\\Pictures".to_string(),
                },
                ExplorerVistaFavoriteLink {
                    label: "Music".to_string(),
                    target_path: "C:\\Users\\User\\Music".to_string(),
                },
                ExplorerVistaFavoriteLink {
                    label: "Recently Changed".to_string(),
                    target_path: "C:\\Users\\User\\Searches\\Recently Changed".to_string(),
                },
                ExplorerVistaFavoriteLink {
                    label: "Searches".to_string(),
                    target_path: "C:\\Users\\User\\Searches".to_string(),
                },
                ExplorerVistaFavoriteLink {
                    label: "Public".to_string(),
                    target_path: "C:\\Users\\Public".to_string(),
                },
            ],
            folders_section_expanded: true,
            folder_tree: vec![
                ExplorerVistaFolderTreeNode {
                    label: "Desktop".to_string(),
                    path: "Desktop".to_string(),
                    depth: 0,
                    expanded: true,
                    has_children: true,
                },
                ExplorerVistaFolderTreeNode {
                    label: "User".to_string(),
                    path: "C:\\Users\\User".to_string(),
                    depth: 1,
                    expanded: false,
                    has_children: true,
                },
                ExplorerVistaFolderTreeNode {
                    label: "Computer".to_string(),
                    path: "Computer".to_string(),
                    depth: 1,
                    expanded: true,
                    has_children: true,
                },
                ExplorerVistaFolderTreeNode {
                    label: "Local Disk (C:)".to_string(),
                    path: "C:\\".to_string(),
                    depth: 2,
                    expanded: false,
                    has_children: true,
                },
            ],
            drives: vec![ExplorerVistaDriveVolume {
                letter: 'C',
                label: "Local Disk".to_string(),
                file_system: "NTFS".to_string(),
                total_bytes: 80 * 1024 * 1024 * 1024,
                used_bytes: 28 * 1024 * 1024 * 1024,
            }],
            items: Vec::new(),
            new_folder_counter: 0,
        };
        state.populate_default_items_for_current_path();
        state
    }

    pub const fn metrics(&self) -> ExplorerVistaChromeMetrics {
        self.metrics
    }

    pub fn current_path(&self) -> &str {
        self.history
            .get(self.history_index)
            .map(String::as_str)
            .unwrap_or("Computer")
    }

    pub const fn can_go_back(&self) -> bool {
        self.history_index > 0
    }

    pub fn can_go_forward(&self) -> bool {
        self.history_index + 1 < self.history.len()
    }

    pub fn navigate_to(&mut self, path: impl Into<String>) {
        let target = path.into();
        if target == self.current_path() {
            return;
        }
        self.history.truncate(self.history_index + 1);
        self.history.push(target);
        self.history_index = self.history.len() - 1;
        self.search_query.clear();
        self.populate_default_items_for_current_path();
    }

    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_index -= 1;
        self.search_query.clear();
        self.populate_default_items_for_current_path();
        true
    }

    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_index += 1;
        self.search_query.clear();
        self.populate_default_items_for_current_path();
        true
    }

    /// Splits the active path into clickable Vista Breadcrumb segments.
    pub fn breadcrumbs(&self) -> Vec<ExplorerVistaBreadcrumbSegment> {
        let path = self.current_path();
        if path == "Computer" {
            return vec![ExplorerVistaBreadcrumbSegment {
                label: "Computer".to_string(),
                path: "Computer".to_string(),
            }];
        }

        let mut segs = vec![ExplorerVistaBreadcrumbSegment {
            label: "Computer".to_string(),
            path: "Computer".to_string(),
        }];

        let trimmed = path.trim_end_matches('\\');
        let mut parts = trimmed.split('\\');
        if let Some(root) = parts.next() {
            if root.eq_ignore_ascii_case("C:") {
                segs.push(ExplorerVistaBreadcrumbSegment {
                    label: "Local Disk (C:)".to_string(),
                    path: "C:\\".to_string(),
                });
                let mut acc = "C:".to_string();
                for part in parts {
                    if part.is_empty() {
                        continue;
                    }
                    acc.push('\\');
                    acc.push_str(part);
                    segs.push(ExplorerVistaBreadcrumbSegment {
                        label: part.to_string(),
                        path: acc.clone(),
                    });
                }
            } else if !root.is_empty() {
                segs.push(ExplorerVistaBreadcrumbSegment {
                    label: root.to_string(),
                    path: path.to_string(),
                });
            }
        }
        segs
    }

    pub fn click_breadcrumb(&mut self, index: usize) -> bool {
        let segs = self.breadcrumbs();
        let Some(seg) = segs.get(index) else {
            return false;
        };
        let target = seg.path.clone();
        self.navigate_to(target);
        true
    }

    pub fn search_query(&self) -> &str {
        &self.search_query
    }

    pub fn set_search_query(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
    }

    pub fn view_mode(&self) -> ExplorerVistaViewMode {
        self.view_mode
    }

    pub fn set_view_mode(&mut self, mode: ExplorerVistaViewMode) {
        self.view_mode = mode;
    }

    /// Returns the dark-teal Vista Command Bar buttons for the current state.
    pub fn command_bar_buttons(&self) -> Vec<ExplorerVistaCommandButton> {
        let in_computer = self.current_path() == "Computer";
        let has_selection = self.items.iter().any(|i| i.selected);
        let mut buttons = vec![
            ExplorerVistaCommandButton {
                id: ExplorerVistaCommandId::Organize,
                label: "Organize".to_string(),
                has_dropdown: true,
                enabled: true,
            },
            ExplorerVistaCommandButton {
                id: ExplorerVistaCommandId::Views,
                label: "Views".to_string(),
                has_dropdown: true,
                enabled: true,
            },
            ExplorerVistaCommandButton {
                id: ExplorerVistaCommandId::Burn,
                label: "Burn".to_string(),
                has_dropdown: false,
                enabled: !in_computer,
            },
            ExplorerVistaCommandButton {
                id: ExplorerVistaCommandId::NewFolder,
                label: "New Folder".to_string(),
                has_dropdown: false,
                enabled: !in_computer,
            },
        ];
        if has_selection {
            buttons.push(ExplorerVistaCommandButton {
                id: ExplorerVistaCommandId::Properties,
                label: "Properties".to_string(),
                has_dropdown: false,
                enabled: true,
            });
        }
        buttons
    }

    pub fn invoke_command(&mut self, cmd: ExplorerVistaCommandId) -> bool {
        match cmd {
            ExplorerVistaCommandId::Views => {
                self.view_mode = self.view_mode.cycle_next();
                true
            }
            ExplorerVistaCommandId::NewFolder => {
                if self.current_path() == "Computer" {
                    return false;
                }
                self.new_folder_counter += 1;
                let name = if self.new_folder_counter == 1 {
                    "New Folder".to_string()
                } else {
                    format!("New Folder ({})", self.new_folder_counter)
                };
                self.items.push(ExplorerVistaListItem {
                    name,
                    item_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_169_942_400 + u64::from(self.new_folder_counter),
                    is_dir: true,
                    selected: false,
                    authors: None,
                    tags: None,
                });
                self.sort_items();
                true
            }
            ExplorerVistaCommandId::Organize
            | ExplorerVistaCommandId::Burn
            | ExplorerVistaCommandId::Properties => true,
        }
    }

    pub fn favorite_links(&self) -> &[ExplorerVistaFavoriteLink] {
        &self.favorite_links
    }

    pub const fn folders_section_expanded(&self) -> bool {
        self.folders_section_expanded
    }

    pub fn toggle_folders_section(&mut self) -> bool {
        self.folders_section_expanded = !self.folders_section_expanded;
        self.folders_section_expanded
    }

    pub fn folder_tree(&self) -> &[ExplorerVistaFolderTreeNode] {
        &self.folder_tree
    }

    pub fn toggle_tree_node(&mut self, path: &str) -> Option<bool> {
        let node = self.folder_tree.iter_mut().find(|n| n.path == path)?;
        node.expanded = !node.expanded;
        Some(node.expanded)
    }

    /// Returns mounted volumes shown under `Computer` (`Local Disk (C:)` only).
    pub fn drives(&self) -> &[ExplorerVistaDriveVolume] {
        &self.drives
    }

    pub fn columns(&self) -> &[ExplorerVistaColumnDef; 4] {
        &self.columns
    }

    pub const fn sort_column(&self) -> ExplorerVistaSortColumn {
        self.sort_column
    }

    pub const fn sort_order(&self) -> ExplorerVistaSortOrder {
        self.sort_order
    }

    pub fn click_column_header(&mut self, col: ExplorerVistaSortColumn) {
        if self.sort_column == col {
            self.sort_order = self.sort_order.toggle();
        } else {
            self.sort_column = col;
            self.sort_order = ExplorerVistaSortOrder::Ascending;
        }
        self.sort_items();
    }

    pub fn resize_column(&mut self, col: ExplorerVistaSortColumn, requested_width_px: i32) -> i32 {
        let clamped = explorer_vista_clamp_column_width(requested_width_px);
        if let Some(def) = self.columns.iter_mut().find(|c| c.id == col) {
            def.width_px = clamped;
        }
        clamped
    }

    pub fn items(&self) -> &[ExplorerVistaListItem] {
        &self.items
    }

    pub fn set_items(&mut self, items: Vec<ExplorerVistaListItem>) {
        self.items = items;
        self.sort_items();
    }

    /// Returns items matching the active Vista instant Search query.
    pub fn filtered_items(&self) -> Vec<&ExplorerVistaListItem> {
        if self.search_query.is_empty() {
            return self.items.iter().collect();
        }
        let q = self.search_query.to_ascii_lowercase();
        self.items
            .iter()
            .filter(|item| {
                item.name.to_ascii_lowercase().contains(&q)
                    || item.item_type.to_ascii_lowercase().contains(&q)
            })
            .collect()
    }

    pub fn select_item(&mut self, name: &str, keep_existing: bool) -> bool {
        let mut found = false;
        for item in &mut self.items {
            if item.name == name {
                item.selected = true;
                found = true;
            } else if !keep_existing {
                item.selected = false;
            }
        }
        found
    }

    pub fn clear_selection(&mut self) {
        for item in &mut self.items {
            item.selected = false;
        }
    }

    /// Builds the bottom Vista Details pane summary for the current selection.
    pub fn details_pane(&self) -> ExplorerVistaDetailsPane {
        let selected: Vec<&ExplorerVistaListItem> =
            self.items.iter().filter(|i| i.selected).collect();
        let total_items = self.items.len();

        match selected.as_slice() {
            [] => ExplorerVistaDetailsPane {
                primary_title: self
                    .breadcrumbs()
                    .last()
                    .map(|b| b.label.clone())
                    .unwrap_or_else(|| "Computer".to_string()),
                subtitle: format!("{} items", total_items),
                selected_count: 0,
                total_items,
                total_selected_bytes: 0,
                authors: None,
                tags: None,
            },
            [single] => ExplorerVistaDetailsPane {
                primary_title: single.name.clone(),
                subtitle: single.item_type.clone(),
                selected_count: 1,
                total_items,
                total_selected_bytes: single.size_bytes,
                authors: single.authors.clone(),
                tags: single.tags.clone(),
            },
            many => {
                let total_bytes = many.iter().map(|i| i.size_bytes).sum();
                ExplorerVistaDetailsPane {
                    primary_title: format!("{} items selected", many.len()),
                    subtitle: "Multiple types".to_string(),
                    selected_count: many.len(),
                    total_items,
                    total_selected_bytes: total_bytes,
                    authors: None,
                    tags: None,
                }
            }
        }
    }

    fn sort_items(&mut self) {
        let col = self.sort_column;
        let order = self.sort_order;
        self.items
            .sort_by(|a, b| explorer_vista_compare_items(a, b, col, order));
    }

    fn populate_default_items_for_current_path(&mut self) {
        let path = self.current_path().to_string();
        self.items = match path.as_str() {
            "Computer" => self
                .drives
                .iter()
                .map(|drv| ExplorerVistaListItem {
                    name: drv.display_name(),
                    item_type: "Local Disk".to_string(),
                    size_bytes: drv.total_bytes,
                    modified_epoch: 1_169_942_400,
                    is_dir: true,
                    selected: false,
                    authors: None,
                    tags: Some(drv.file_system.clone()),
                })
                .collect(),
            "C:\\" => vec![
                ExplorerVistaListItem {
                    name: "Program Files".to_string(),
                    item_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_169_942_400,
                    is_dir: true,
                    selected: false,
                    authors: None,
                    tags: None,
                },
                ExplorerVistaListItem {
                    name: "Users".to_string(),
                    item_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_169_942_420,
                    is_dir: true,
                    selected: false,
                    authors: None,
                    tags: None,
                },
                ExplorerVistaListItem {
                    name: "Windows".to_string(),
                    item_type: "File Folder".to_string(),
                    size_bytes: 0,
                    modified_epoch: 1_169_942_410,
                    is_dir: true,
                    selected: false,
                    authors: None,
                    tags: None,
                },
                ExplorerVistaListItem {
                    name: "bootmgr".to_string(),
                    item_type: "System file".to_string(),
                    size_bytes: 438_840,
                    modified_epoch: 1_162_512_000,
                    is_dir: false,
                    selected: false,
                    authors: Some("Microsoft Corporation".to_string()),
                    tags: None,
                },
            ],
            _ => vec![
                ExplorerVistaListItem {
                    name: "Sample Notes.txt".to_string(),
                    item_type: "Text Document".to_string(),
                    size_bytes: 2_048,
                    modified_epoch: 1_170_000_100,
                    is_dir: false,
                    selected: false,
                    authors: Some("User".to_string()),
                    tags: Some("notes".to_string()),
                },
                ExplorerVistaListItem {
                    name: "Aero Glass Spec.rtf".to_string(),
                    item_type: "Rich Text Format".to_string(),
                    size_bytes: 16_384,
                    modified_epoch: 1_170_000_200,
                    is_dir: false,
                    selected: false,
                    authors: Some("User".to_string()),
                    tags: Some("vista; glass".to_string()),
                },
            ],
        };
        self.sort_items();
    }
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vista_chrome_metrics_command_bar_and_favorite_links_are_authentic() {
        let mut ex = ExplorerVistaState::new();
        let m = ex.metrics();
        assert_eq!(m.topbar_height, 38);
        assert_eq!(m.nav_btn_diameter, 26);
        assert_eq!(m.commandbar_height, 31);
        assert_eq!(m.commandbar_top_bgra, EXPLORER_VISTA_COMMANDBAR_TOP_BGRA);
        assert_eq!(m.details_pane_height, 56);

        // Favorite Links section + collapsible Folders tree.
        let fav_labels: Vec<&str> = ex
            .favorite_links()
            .iter()
            .map(|f| f.label.as_str())
            .collect();
        assert!(fav_labels.contains(&"Documents"));
        assert!(fav_labels.contains(&"Pictures"));
        assert!(fav_labels.contains(&"Music"));
        assert!(fav_labels.contains(&"Recently Changed"));

        assert!(ex.folders_section_expanded());
        assert!(!ex.toggle_folders_section());
        assert!(ex.toggle_folders_section());
        assert_eq!(ex.toggle_tree_node("C:\\"), Some(true));

        // Dark-teal Command Bar buttons.
        let cmds: Vec<String> = ex
            .command_bar_buttons()
            .into_iter()
            .map(|b| b.label)
            .collect();
        assert_eq!(cmds, vec!["Organize", "Views", "Burn", "New Folder"]);
    }

    #[test]
    fn computer_view_shows_only_local_disk_c_with_capacity_bar() {
        let ex = ExplorerVistaState::new();
        assert_eq!(ex.current_path(), "Computer");
        assert_eq!(ex.drives().len(), 1);
        let c = &ex.drives()[0];
        assert_eq!(c.letter, 'C');
        assert_eq!(c.display_name(), "Local Disk (C:)");
        assert_eq!(c.usage_permille(), 350);
        assert!(!c.is_low_space());
        assert_eq!(c.bar_color_bgra(), EXPLORER_VISTA_DRIVE_BAR_BLUE_BGRA);

        // Low-space drive (>= 90% full) switches Vista meter to red.
        assert!(explorer_vista_drive_is_low_space(92, 100));
        assert_eq!(
            explorer_vista_drive_bar_color(92, 100),
            EXPLORER_VISTA_DRIVE_BAR_RED_BGRA
        );
    }

    #[test]
    fn aero_topbar_navigation_breadcrumbs_and_instant_search() {
        let mut ex = ExplorerVistaState::new();
        assert!(!ex.can_go_back());
        assert!(!ex.can_go_forward());

        ex.navigate_to("C:\\Users\\User\\Documents");
        assert!(ex.can_go_back());
        assert!(!ex.can_go_forward());

        let crumbs = ex.breadcrumbs();
        let labels: Vec<&str> = crumbs.iter().map(|c| c.label.as_str()).collect();
        assert_eq!(
            labels,
            vec!["Computer", "Local Disk (C:)", "Users", "User", "Documents"]
        );

        // Instant Search filters items in real time.
        ex.set_search_query("aero");
        let filtered = ex.filtered_items();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].name, "Aero Glass Spec.rtf");

        // Clicking Breadcrumb segment 1 navigates to C:\.
        assert!(ex.click_breadcrumb(1));
        assert_eq!(ex.current_path(), "C:\\");
        assert!(ex.search_query().is_empty());

        // Back / Forward history works symmetrically.
        assert!(ex.go_back());
        assert_eq!(ex.current_path(), "C:\\Users\\User\\Documents");
        assert!(ex.can_go_forward());
        assert!(ex.go_forward());
        assert_eq!(ex.current_path(), "C:\\");
    }

    #[test]
    fn command_bar_new_folder_and_views_cycle() {
        let mut ex = ExplorerVistaState::new();
        // New Folder is disabled inside Computer root.
        assert!(!ex.invoke_command(ExplorerVistaCommandId::NewFolder));

        ex.navigate_to("C:\\");
        let before = ex.items().len();
        assert!(ex.invoke_command(ExplorerVistaCommandId::NewFolder));
        assert_eq!(ex.items().len(), before + 1);
        assert!(ex.items().iter().any(|i| i.name == "New Folder" && i.is_dir));

        let initial_view = ex.view_mode();
        assert!(ex.invoke_command(ExplorerVistaCommandId::Views));
        assert_eq!(ex.view_mode(), initial_view.cycle_next());
    }

    #[test]
    fn column_sort_resize_and_details_pane_updates() {
        let mut ex = ExplorerVistaState::new();
        ex.navigate_to("C:\\");

        // Column resize clamps to [48, 640].
        assert_eq!(ex.resize_column(ExplorerVistaSortColumn::Name, 20), 48);
        assert_eq!(ex.resize_column(ExplorerVistaSortColumn::Name, 900), 640);
        assert_eq!(ex.resize_column(ExplorerVistaSortColumn::Size, 110), 110);
        assert_eq!(ex.columns()[0].width_px, 640);
        assert_eq!(ex.columns()[3].width_px, 110);

        // Folders always remain ahead of files when sorting by Name descending.
        ex.click_column_header(ExplorerVistaSortColumn::Name);
        assert_eq!(ex.sort_order(), ExplorerVistaSortOrder::Descending);
        assert_eq!(ex.items()[0].name, "Windows");
        assert_eq!(ex.items()[1].name, "Users");
        assert_eq!(ex.items()[2].name, "Program Files");
        assert_eq!(ex.items()[3].name, "bootmgr");

        // Bottom Details pane reflects empty, single, and multi-selection.
        let empty_pane = ex.details_pane();
        assert_eq!(empty_pane.selected_count, 0);
        assert_eq!(empty_pane.subtitle, "4 items");

        assert!(ex.select_item("bootmgr", false));
        let single_pane = ex.details_pane();
        assert_eq!(single_pane.selected_count, 1);
        assert_eq!(single_pane.primary_title, "bootmgr");
        assert_eq!(single_pane.total_selected_bytes, 438_840);
        assert_eq!(
            single_pane.authors.as_deref(),
            Some("Microsoft Corporation")
        );

        assert!(ex.select_item("Windows", true));
        let multi_pane = ex.details_pane();
        assert_eq!(multi_pane.selected_count, 2);
        assert_eq!(multi_pane.primary_title, "2 items selected");
    }
}
