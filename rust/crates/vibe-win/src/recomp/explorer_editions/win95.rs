//! 1:1 Rust port of Windows 95 / Windows NT 4.0 `explorer.exe`
//! (`c_ref/explorer_win95.c`).
//!
//! Authentic era fidelity (4.00.950 / 4.00.1381, pre-IE4 Active Desktop):
//! - Classic 3D menu bar: `File`, `Edit`, `View`, `Tools`, `Help`
//! - Single-row classic icon toolbar with drive dropdown combobox (NO Back/Forward
//!   WebView buttons, NO WebView left pane, NO Address bar, NO Ribbon, NO Tabs)
//! - Split "All Folders" TreeView + resizable 4px splitter + `SysListView32` pane
//! - `My Computer` exposes `Local Disk (C:)` only (zero synthetic secondary drives)
//! - `Details`, `List`, `LargeIcons`, and `SmallIcons` views
//! - Column sort (Name, Size, Type, Modified; ascending/descending) and column resize
//! - Classic sunken 3D status bar

#![forbid(unsafe_code)]

use std::cmp::Ordering;

// ---------------------------------------------------------------------------
// Authentic Windows 95 / NT 4.0 Explorer metrics & classic 3D palette
// ---------------------------------------------------------------------------

pub const EXPLORER_WIN95_MENUBAR_HEIGHT_PX: i32 = 19;
pub const EXPLORER_WIN95_TOOLBAR_HEIGHT_PX: i32 = 28;
pub const EXPLORER_WIN95_DRIVE_COMBO_WIDTH_PX: i32 = 220;
pub const EXPLORER_WIN95_DRIVE_COMBO_HEIGHT_PX: i32 = 21;
pub const EXPLORER_WIN95_SPLITTER_WIDTH_PX: i32 = 4;
pub const EXPLORER_WIN95_TREE_DEFAULT_WIDTH_PX: i32 = 210;
pub const EXPLORER_WIN95_TREE_MIN_WIDTH_PX: i32 = 96;
pub const EXPLORER_WIN95_LIST_MIN_WIDTH_PX: i32 = 160;
pub const EXPLORER_WIN95_HEADER_HEIGHT_PX: i32 = 19;
pub const EXPLORER_WIN95_ROW_HEIGHT_PX: i32 = 17;
pub const EXPLORER_WIN95_STATUSBAR_HEIGHT_PX: i32 = 20;
pub const EXPLORER_WIN95_COL_MIN_WIDTH_PX: i32 = 40;

pub const EXPLORER_WIN95_COLOR_BTNFACE: u32 = 0xFFC0_C0C0;
pub const EXPLORER_WIN95_COLOR_WINDOW: u32 = 0xFFFF_FFFF;
pub const EXPLORER_WIN95_COLOR_WINDOWTEXT: u32 = 0xFF00_0000;
pub const EXPLORER_WIN95_COLOR_HIGHLIGHT: u32 = 0xFF00_0080;
pub const EXPLORER_WIN95_COLOR_HIGHLIGHTTEXT: u32 = 0xFFFF_FFFF;
pub const EXPLORER_WIN95_COLOR_3DSHADOW: u32 = 0xFF80_8080;
pub const EXPLORER_WIN95_COLOR_3DHILIGHT: u32 = 0xFFFF_FFFF;

pub const EXPLORER_WIN95_MENUS: [&str; 5] = ["File", "Edit", "View", "Tools", "Help"];

// ---------------------------------------------------------------------------
// Core geometry, capabilities, toolbar, views, and filesystem model
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Win95ExplorerRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Win95ExplorerRect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win95MenuId {
    File,
    Edit,
    View,
    Tools,
    Help,
}

impl Win95MenuId {
    pub const ALL: [Self; 5] = [Self::File, Self::Edit, Self::View, Self::Tools, Self::Help];

    pub const fn label(self) -> &'static str {
        match self {
            Self::File => "File",
            Self::Edit => "Edit",
            Self::View => "View",
            Self::Tools => "Tools",
            Self::Help => "Help",
        }
    }
}

/// Authentic Windows 95 / NT 4.0 single-row toolbar icon buttons.
/// Explicitly omits IE4/Win98+ Back/Forward WebView navigation buttons.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win95ToolbarButton {
    UpOneLevel,
    Cut,
    Copy,
    Paste,
    Undo,
    Delete,
    Properties,
    LargeIcons,
    SmallIcons,
    List,
    Details,
}

impl Win95ToolbarButton {
    pub const DEFAULT_ROW: [Self; 11] = [
        Self::UpOneLevel,
        Self::Cut,
        Self::Copy,
        Self::Paste,
        Self::Undo,
        Self::Delete,
        Self::Properties,
        Self::LargeIcons,
        Self::SmallIcons,
        Self::List,
        Self::Details,
    ];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win95ViewMode {
    LargeIcons,
    SmallIcons,
    List,
    Details,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win95ColumnId {
    Name,
    Size,
    Type,
    Modified,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win95SortOrder {
    Ascending,
    Descending,
}

impl Win95SortOrder {
    pub const fn toggle(self) -> Self {
        match self {
            Self::Ascending => Self::Descending,
            Self::Descending => Self::Ascending,
        }
    }
}

/// Era-accurate Windows 95 / NT 4.0 chrome feature flags matching
/// `ExplorerWin95ChromeCapabilities`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win95ExplorerChromeCaps {
    pub has_menu_bar: bool,
    pub has_single_row_toolbar: bool,
    pub has_drive_dropdown_combo: bool,
    pub has_back_forward_buttons: bool,
    pub has_webview_pane: bool,
    pub has_address_bar: bool,
    pub has_ribbon: bool,
    pub has_tabs: bool,
    pub has_folder_tree_pane: bool,
    pub has_sunken_status_bar: bool,
    pub menubar_height: i32,
    pub toolbar_height: i32,
    pub splitter_width: i32,
    pub statusbar_height: i32,
}

impl Default for Win95ExplorerChromeCaps {
    fn default() -> Self {
        Self {
            has_menu_bar: true,
            has_single_row_toolbar: true,
            has_drive_dropdown_combo: true,
            has_back_forward_buttons: false,
            has_webview_pane: false,
            has_address_bar: false,
            has_ribbon: false,
            has_tabs: false,
            has_folder_tree_pane: true,
            has_sunken_status_bar: true,
            menubar_height: EXPLORER_WIN95_MENUBAR_HEIGHT_PX,
            toolbar_height: EXPLORER_WIN95_TOOLBAR_HEIGHT_PX,
            splitter_width: EXPLORER_WIN95_SPLITTER_WIDTH_PX,
            statusbar_height: EXPLORER_WIN95_STATUSBAR_HEIGHT_PX,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win95Column {
    pub id: Win95ColumnId,
    pub title: &'static str,
    pub width_px: i32,
    pub min_width_px: i32,
    pub right_aligned: bool,
}

impl Win95Column {
    pub fn default_columns() -> [Self; 4] {
        [
            Self {
                id: Win95ColumnId::Name,
                title: "Name",
                width_px: 190,
                min_width_px: 60,
                right_aligned: false,
            },
            Self {
                id: Win95ColumnId::Size,
                title: "Size",
                width_px: 72,
                min_width_px: EXPLORER_WIN95_COL_MIN_WIDTH_PX,
                right_aligned: true,
            },
            Self {
                id: Win95ColumnId::Type,
                title: "Type",
                width_px: 130,
                min_width_px: 56,
                right_aligned: false,
            },
            Self {
                id: Win95ColumnId::Modified,
                title: "Modified",
                width_px: 120,
                min_width_px: 64,
                right_aligned: false,
            },
        ]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win95ExplorerLayout {
    pub menu_bar: Win95ExplorerRect,
    pub toolbar: Win95ExplorerRect,
    pub drive_combo: Win95ExplorerRect,
    pub tree_pane: Win95ExplorerRect,
    pub splitter: Win95ExplorerRect,
    pub list_pane: Win95ExplorerRect,
    pub status_bar: Win95ExplorerRect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win95ItemKind {
    Drive,
    VirtualFolder,
    Folder,
    File,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win95ShellItem {
    pub name: String,
    pub path: String,
    pub kind: Win95ItemKind,
    pub size_bytes: u64,
    pub type_label: String,
    /// Sortable ISO-like timestamp string (`YYYY-MM-DD HH:MM`) for deterministic sorting.
    pub modified: String,
}

impl Win95ShellItem {
    #[inline]
    pub fn is_container(&self) -> bool {
        !matches!(self.kind, Win95ItemKind::File)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win95TreeNode {
    pub label: String,
    pub path: String,
    pub depth: usize,
    pub expanded: bool,
    pub has_children: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win95StatusBar {
    pub sunken: bool,
    pub left_text: String,
    pub right_text: String,
}

#[inline]
fn clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if lo > hi {
        lo
    } else {
        v.clamp(lo, hi)
    }
}

/// Computes the classic Win95 / NT 4.0 Explorer layout matching
/// `explorer_win95_compute_layout` in `explorer_win95.c`.
pub fn compute_win95_explorer_layout(
    client_w: i32,
    client_h: i32,
    tree_width: i32,
    show_toolbar: bool,
    show_status_bar: bool,
) -> Win95ExplorerLayout {
    let mut y = 0;
    let menu_bar = Win95ExplorerRect::new(0, y, client_w, EXPLORER_WIN95_MENUBAR_HEIGHT_PX);
    y += menu_bar.height;

    let (toolbar, drive_combo) = if show_toolbar {
        let tb = Win95ExplorerRect::new(0, y, client_w, EXPLORER_WIN95_TOOLBAR_HEIGHT_PX);
        let combo = Win95ExplorerRect::new(
            4,
            y + 3,
            EXPLORER_WIN95_DRIVE_COMBO_WIDTH_PX,
            EXPLORER_WIN95_DRIVE_COMBO_HEIGHT_PX,
        );
        y += tb.height;
        (tb, combo)
    } else {
        (
            Win95ExplorerRect::new(0, y, 0, 0),
            Win95ExplorerRect::new(0, y, 0, 0),
        )
    };

    let status_h = if show_status_bar {
        EXPLORER_WIN95_STATUSBAR_HEIGHT_PX
    } else {
        0
    };
    let body_h = (client_h - y - status_h).max(0);
    let max_tree_w =
        client_w - EXPLORER_WIN95_SPLITTER_WIDTH_PX - EXPLORER_WIN95_LIST_MIN_WIDTH_PX;
    let clamped_tree_w = clamp_i32(tree_width, EXPLORER_WIN95_TREE_MIN_WIDTH_PX, max_tree_w);

    let tree_pane = Win95ExplorerRect::new(0, y, clamped_tree_w, body_h);
    let splitter = Win95ExplorerRect::new(
        clamped_tree_w,
        y,
        EXPLORER_WIN95_SPLITTER_WIDTH_PX,
        body_h,
    );
    let list_x = clamped_tree_w + EXPLORER_WIN95_SPLITTER_WIDTH_PX;
    let list_w = (client_w - list_x).max(0);
    let list_pane = Win95ExplorerRect::new(list_x, y, list_w, body_h);
    let status_bar = Win95ExplorerRect::new(0, y + body_h, client_w, status_h);

    Win95ExplorerLayout {
        menu_bar,
        toolbar,
        drive_combo,
        tree_pane,
        splitter,
        list_pane,
        status_bar,
    }
}

// ---------------------------------------------------------------------------
// ExplorerWin95State
// ---------------------------------------------------------------------------

/// Authentic Windows 95 / NT 4.0 `explorer.exe` window state machine.
#[derive(Clone, Debug)]
pub struct ExplorerWin95State {
    pub chrome: Win95ExplorerChromeCaps,
    pub current_path: String,
    pub view_mode: Win95ViewMode,
    pub show_toolbar: bool,
    pub show_status_bar: bool,
    pub tree_width_px: i32,
    pub columns: [Win95Column; 4],
    pub sort_column: Win95ColumnId,
    pub sort_order: Win95SortOrder,
    pub free_space_c_mb: u64,
    tree_nodes: Vec<Win95TreeNode>,
    items: Vec<Win95ShellItem>,
    selected_indices: Vec<usize>,
}

impl Default for ExplorerWin95State {
    fn default() -> Self {
        Self::new()
    }
}

impl ExplorerWin95State {
    /// Creates a new Windows 95 / NT 4.0 Exploring window opened at `My Computer`.
    pub fn new() -> Self {
        let mut state = Self {
            chrome: Win95ExplorerChromeCaps::default(),
            current_path: "My Computer".to_string(),
            view_mode: Win95ViewMode::LargeIcons,
            show_toolbar: true,
            show_status_bar: true,
            tree_width_px: EXPLORER_WIN95_TREE_DEFAULT_WIDTH_PX,
            columns: Win95Column::default_columns(),
            sort_column: Win95ColumnId::Name,
            sort_order: Win95SortOrder::Ascending,
            free_space_c_mb: 1420,
            tree_nodes: default_win95_tree(),
            items: Vec::new(),
            selected_indices: Vec::new(),
        };
        state.navigate_to("My Computer");
        state
    }

    pub fn menu_bar_labels(&self) -> &'static [&'static str] {
        &EXPLORER_WIN95_MENUS
    }

    pub fn toolbar_buttons(&self) -> &'static [Win95ToolbarButton] {
        &Win95ToolbarButton::DEFAULT_ROW
    }

    /// Returns the entries displayed in the Win95 single-row toolbar drive/folder
    /// dropdown combobox (`Go to a different folder`).
    pub fn drive_dropdown_entries(&self) -> Vec<&Win95TreeNode> {
        self.tree_nodes.iter().collect()
    }

    pub fn tree_nodes(&self) -> &[Win95TreeNode] {
        &self.tree_nodes
    }

    pub fn toggle_tree_node(&mut self, path: &str) -> bool {
        for node in &mut self.tree_nodes {
            if node.path.eq_ignore_ascii_case(path) && node.has_children {
                node.expanded = !node.expanded;
                return true;
            }
        }
        false
    }

    pub fn items(&self) -> &[Win95ShellItem] {
        &self.items
    }

    pub fn selected_indices(&self) -> &[usize] {
        &self.selected_indices
    }

    /// Navigates to a classic shell folder or `C:\...` directory, populating the
    /// ListView and applying the active sort column/order.
    pub fn navigate_to(&mut self, path: &str) -> bool {
        let normalized = normalize_win95_path(path);
        let Some(entries) = load_win95_directory_entries(&normalized) else {
            return false;
        };
        self.current_path = normalized;
        self.items = entries;
        self.selected_indices.clear();
        self.apply_sort();
        true
    }

    /// Handles the classic "Up One Level" toolbar button (no WebView Back/Forward).
    pub fn navigate_up(&mut self) -> bool {
        let parent = match self.current_path.as_str() {
            "Desktop" => return false,
            "My Computer" => "Desktop",
            "C:\\" => "My Computer",
            p => match p.rfind('\\') {
                Some(idx) if idx <= 2 => "C:\\",
                Some(idx) => &p[..idx],
                None => "My Computer",
            },
        }
        .to_string();
        self.navigate_to(&parent)
    }

    pub fn set_view_mode(&mut self, mode: Win95ViewMode) {
        self.view_mode = mode;
    }

    /// Sorts by `column`. Clicking the active sort column toggles Ascending/Descending;
    /// clicking a new column sorts Ascending.
    pub fn sort_by(&mut self, column: Win95ColumnId) {
        if self.sort_column == column {
            self.sort_order = self.sort_order.toggle();
        } else {
            self.sort_column = column;
            self.sort_order = Win95SortOrder::Ascending;
        }
        self.apply_sort();
    }

    fn apply_sort(&mut self) {
        let col = self.sort_column;
        let order = self.sort_order;
        self.items.sort_by(|a, b| {
            // Classic Win95 Explorer keeps drives/folders grouped ahead of files.
            let container_ord = b.is_container().cmp(&a.is_container());
            if container_ord != Ordering::Equal {
                return container_ord;
            }
            let primary = match col {
                Win95ColumnId::Name => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()),
                Win95ColumnId::Size => a.size_bytes.cmp(&b.size_bytes),
                Win95ColumnId::Type => a
                    .type_label
                    .to_ascii_lowercase()
                    .cmp(&b.type_label.to_ascii_lowercase()),
                Win95ColumnId::Modified => a.modified.cmp(&b.modified),
            };
            let tie = primary.then_with(|| {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            });
            match order {
                Win95SortOrder::Ascending => tie,
                Win95SortOrder::Descending => tie.reverse(),
            }
        });
    }

    /// Resizes a Details column while enforcing its minimum width.
    pub fn resize_column(&mut self, column: Win95ColumnId, new_width_px: i32) -> i32 {
        for col in &mut self.columns {
            if col.id == column {
                let min_w = col.min_width_px.max(EXPLORER_WIN95_COL_MIN_WIDTH_PX);
                col.width_px = new_width_px.max(min_w);
                return col.width_px;
            }
        }
        0
    }

    /// Resizes the Folders tree / ListView splitter within valid client bounds.
    pub fn resize_splitter(&mut self, client_w: i32, new_tree_width: i32) -> i32 {
        let max_tree_w =
            client_w - EXPLORER_WIN95_SPLITTER_WIDTH_PX - EXPLORER_WIN95_LIST_MIN_WIDTH_PX;
        self.tree_width_px = clamp_i32(new_tree_width, EXPLORER_WIN95_TREE_MIN_WIDTH_PX, max_tree_w);
        self.tree_width_px
    }

    pub fn select_indices(&mut self, indices: &[usize]) {
        self.selected_indices = indices
            .iter()
            .copied()
            .filter(|&i| i < self.items.len())
            .collect();
        self.selected_indices.sort_unstable();
        self.selected_indices.dedup();
    }

    pub fn compute_layout(&self, client_w: i32, client_h: i32) -> Win95ExplorerLayout {
        compute_win95_explorer_layout(
            client_w,
            client_h,
            self.tree_width_px,
            self.show_toolbar,
            self.show_status_bar,
        )
    }

    /// Builds the authentic sunken Windows 95 status bar text.
    pub fn status_bar(&self) -> Win95StatusBar {
        if !self.selected_indices.is_empty() {
            let sel_count = self.selected_indices.len();
            let sel_bytes: u64 = self
                .selected_indices
                .iter()
                .filter_map(|&i| self.items.get(i))
                .map(|it| it.size_bytes)
                .sum();
            let left_text = format!("{sel_count} object(s) selected");
            let right_text = format_win95_bytes(sel_bytes);
            return Win95StatusBar {
                sunken: true,
                left_text,
                right_text,
            };
        }

        let total_count = self.items.len();
        let total_bytes: u64 = self
            .items
            .iter()
            .filter(|it| matches!(it.kind, Win95ItemKind::File))
            .map(|it| it.size_bytes)
            .sum();
        let left_text = format!("{total_count} object(s)");
        let right_text = if self.current_path.starts_with("C:\\") {
            format!(
                "{} (Disk free space: {}MB)",
                format_win95_bytes(total_bytes),
                self.free_space_c_mb
            )
        } else {
            format!("{} object(s)", total_count)
        };

        Win95StatusBar {
            sunken: true,
            left_text,
            right_text,
        }
    }
}

fn format_win95_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} bytes")
    } else if bytes < 1024 * 1024 {
        format!("{:.1}KB", (bytes as f64) / 1024.0)
    } else {
        format!("{:.2}MB", (bytes as f64) / (1024.0 * 1024.0))
    }
}

fn normalize_win95_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.eq_ignore_ascii_case("Desktop") {
        "Desktop".to_string()
    } else if trimmed.eq_ignore_ascii_case("My Computer") {
        "My Computer".to_string()
    } else if trimmed.eq_ignore_ascii_case("C:") || trimmed.eq_ignore_ascii_case("C:\\") {
        "C:\\".to_string()
    } else if trimmed.eq_ignore_ascii_case("C:\\WINDOWS") {
        "C:\\WINDOWS".to_string()
    } else if trimmed.eq_ignore_ascii_case("C:\\Program Files") {
        "C:\\Program Files".to_string()
    } else if trimmed.eq_ignore_ascii_case("C:\\My Documents") {
        "C:\\My Documents".to_string()
    } else {
        trimmed.to_string()
    }
}

fn default_win95_tree() -> Vec<Win95TreeNode> {
    vec![
        Win95TreeNode {
            label: "Desktop".to_string(),
            path: "Desktop".to_string(),
            depth: 0,
            expanded: true,
            has_children: true,
        },
        Win95TreeNode {
            label: "My Computer".to_string(),
            path: "My Computer".to_string(),
            depth: 1,
            expanded: true,
            has_children: true,
        },
        Win95TreeNode {
            label: "Local Disk (C:)".to_string(),
            path: "C:\\".to_string(),
            depth: 2,
            expanded: true,
            has_children: true,
        },
        Win95TreeNode {
            label: "My Documents".to_string(),
            path: "C:\\My Documents".to_string(),
            depth: 3,
            expanded: false,
            has_children: false,
        },
        Win95TreeNode {
            label: "Program Files".to_string(),
            path: "C:\\Program Files".to_string(),
            depth: 3,
            expanded: false,
            has_children: false,
        },
        Win95TreeNode {
            label: "WINDOWS".to_string(),
            path: "C:\\WINDOWS".to_string(),
            depth: 3,
            expanded: false,
            has_children: false,
        },
    ]
}

fn load_win95_directory_entries(path: &str) -> Option<Vec<Win95ShellItem>> {
    let entries = match path {
        "Desktop" => vec![
            Win95ShellItem {
                name: "My Computer".to_string(),
                path: "My Computer".to_string(),
                kind: Win95ItemKind::VirtualFolder,
                size_bytes: 0,
                type_label: "System Folder".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
            Win95ShellItem {
                name: "Recycle Bin".to_string(),
                path: "Recycle Bin".to_string(),
                kind: Win95ItemKind::VirtualFolder,
                size_bytes: 0,
                type_label: "System Folder".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
        ],
        "My Computer" => vec![
            Win95ShellItem {
                name: "Local Disk (C:)".to_string(),
                path: "C:\\".to_string(),
                kind: Win95ItemKind::Drive,
                size_bytes: 0,
                type_label: "Local Disk".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
            Win95ShellItem {
                name: "Control Panel".to_string(),
                path: "Control Panel".to_string(),
                kind: Win95ItemKind::VirtualFolder,
                size_bytes: 0,
                type_label: "System Folder".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
            Win95ShellItem {
                name: "Printers".to_string(),
                path: "Printers".to_string(),
                kind: Win95ItemKind::VirtualFolder,
                size_bytes: 0,
                type_label: "System Folder".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
            Win95ShellItem {
                name: "Dial-Up Networking".to_string(),
                path: "Dial-Up Networking".to_string(),
                kind: Win95ItemKind::VirtualFolder,
                size_bytes: 0,
                type_label: "System Folder".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
        ],
        "C:\\" => vec![
            Win95ShellItem {
                name: "My Documents".to_string(),
                path: "C:\\My Documents".to_string(),
                kind: Win95ItemKind::Folder,
                size_bytes: 0,
                type_label: "File Folder".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
            Win95ShellItem {
                name: "Program Files".to_string(),
                path: "C:\\Program Files".to_string(),
                kind: Win95ItemKind::Folder,
                size_bytes: 0,
                type_label: "File Folder".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
            Win95ShellItem {
                name: "WINDOWS".to_string(),
                path: "C:\\WINDOWS".to_string(),
                kind: Win95ItemKind::Folder,
                size_bytes: 0,
                type_label: "File Folder".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
            Win95ShellItem {
                name: "AUTOEXEC.BAT".to_string(),
                path: "C:\\AUTOEXEC.BAT".to_string(),
                kind: Win95ItemKind::File,
                size_bytes: 214,
                type_label: "MS-DOS Batch File".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
            Win95ShellItem {
                name: "COMMAND.COM".to_string(),
                path: "C:\\COMMAND.COM".to_string(),
                kind: Win95ItemKind::File,
                size_bytes: 92_870,
                type_label: "MS-DOS Application".to_string(),
                modified: "1995-07-11 09:50".to_string(),
            },
            Win95ShellItem {
                name: "CONFIG.SYS".to_string(),
                path: "C:\\CONFIG.SYS".to_string(),
                kind: Win95ItemKind::File,
                size_bytes: 128,
                type_label: "System file".to_string(),
                modified: "1995-08-24 09:50".to_string(),
            },
        ],
        "C:\\WINDOWS" => vec![
            Win95ShellItem {
                name: "CALC.EXE".to_string(),
                path: "C:\\WINDOWS\\CALC.EXE".to_string(),
                kind: Win95ItemKind::File,
                size_bytes: 59_392,
                type_label: "Application".to_string(),
                modified: "1995-07-11 09:50".to_string(),
            },
            Win95ShellItem {
                name: "EXPLORER.EXE".to_string(),
                path: "C:\\WINDOWS\\EXPLORER.EXE".to_string(),
                kind: Win95ItemKind::File,
                size_bytes: 204_288,
                type_label: "Application".to_string(),
                modified: "1995-07-11 09:50".to_string(),
            },
            Win95ShellItem {
                name: "NOTEPAD.EXE".to_string(),
                path: "C:\\WINDOWS\\NOTEPAD.EXE".to_string(),
                kind: Win95ItemKind::File,
                size_bytes: 34_304,
                type_label: "Application".to_string(),
                modified: "1995-07-11 09:50".to_string(),
            },
            Win95ShellItem {
                name: "WIN.INI".to_string(),
                path: "C:\\WINDOWS\\WIN.INI".to_string(),
                kind: Win95ItemKind::File,
                size_bytes: 4_096,
                type_label: "Configuration Settings".to_string(),
                modified: "1995-08-24 10:15".to_string(),
            },
        ],
        "C:\\Program Files" => vec![Win95ShellItem {
            name: "Accessories".to_string(),
            path: "C:\\Program Files\\Accessories".to_string(),
            kind: Win95ItemKind::Folder,
            size_bytes: 0,
            type_label: "File Folder".to_string(),
            modified: "1995-08-24 09:50".to_string(),
        }],
        "C:\\My Documents" => vec![Win95ShellItem {
            name: "README.TXT".to_string(),
            path: "C:\\My Documents\\README.TXT".to_string(),
            kind: Win95ItemKind::File,
            size_bytes: 1_536,
            type_label: "Text Document".to_string(),
            modified: "1995-08-24 11:00".to_string(),
        }],
        _ => return None,
    };
    Some(entries)
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win95_chrome_is_authentic_no_webview_no_back_forward() {
        let exp = ExplorerWin95State::new();
        assert_eq!(exp.menu_bar_labels(), &["File", "Edit", "View", "Tools", "Help"]);
        assert!(exp.chrome.has_menu_bar);
        assert!(exp.chrome.has_single_row_toolbar);
        assert!(exp.chrome.has_drive_dropdown_combo);
        assert!(exp.chrome.has_folder_tree_pane);
        assert!(exp.chrome.has_sunken_status_bar);

        // Authentic Win95 / NT 4.0 has NO WebView pane, NO Back/Forward buttons,
        // NO Address bar, NO Ribbon, NO Tabs.
        assert!(!exp.chrome.has_back_forward_buttons);
        assert!(!exp.chrome.has_webview_pane);
        assert!(!exp.chrome.has_address_bar);
        assert!(!exp.chrome.has_ribbon);
        assert!(!exp.chrome.has_tabs);

        let layout = exp.compute_layout(800, 600);
        assert_eq!(layout.menu_bar, Win95ExplorerRect::new(0, 0, 800, 19));
        assert_eq!(layout.toolbar, Win95ExplorerRect::new(0, 19, 800, 28));
        assert_eq!(layout.drive_combo, Win95ExplorerRect::new(4, 22, 220, 21));
        assert_eq!(layout.tree_pane, Win95ExplorerRect::new(0, 47, 210, 533));
        assert_eq!(layout.splitter, Win95ExplorerRect::new(210, 47, 4, 533));
        assert_eq!(layout.list_pane, Win95ExplorerRect::new(214, 47, 586, 533));
        assert_eq!(layout.status_bar, Win95ExplorerRect::new(0, 580, 800, 20));
    }

    #[test]
    fn my_computer_has_only_local_disk_c_and_zero_fake_secondary_drives() {
        let exp = ExplorerWin95State::new();
        assert_eq!(exp.current_path, "My Computer");

        let drives: Vec<&Win95ShellItem> = exp
            .items()
            .iter()
            .filter(|it| it.kind == Win95ItemKind::Drive)
            .collect();
        assert_eq!(drives.len(), 1);
        assert_eq!(drives[0].name, "Local Disk (C:)");
        assert_eq!(drives[0].path, "C:\\");

        // Verify drive dropdown combobox also contains Local Disk (C:) and no fake drives.
        let combo = exp.drive_dropdown_entries();
        assert!(combo.iter().any(|n| n.label == "Local Disk (C:)"));
        assert!(!combo.iter().any(|n| n.path.starts_with("D:")));
    }

    #[test]
    fn views_navigation_up_one_level_and_splitter_resize() {
        let mut exp = ExplorerWin95State::new();
        assert_eq!(exp.view_mode, Win95ViewMode::LargeIcons);

        for mode in [
            Win95ViewMode::SmallIcons,
            Win95ViewMode::List,
            Win95ViewMode::Details,
            Win95ViewMode::LargeIcons,
        ] {
            exp.set_view_mode(mode);
            assert_eq!(exp.view_mode, mode);
        }

        assert!(exp.navigate_to("C:\\WINDOWS"));
        assert_eq!(exp.current_path, "C:\\WINDOWS");
        assert!(exp.navigate_up());
        assert_eq!(exp.current_path, "C:\\");
        assert!(exp.navigate_up());
        assert_eq!(exp.current_path, "My Computer");
        assert!(exp.navigate_up());
        assert_eq!(exp.current_path, "Desktop");
        assert!(!exp.navigate_up());

        // Splitter resize clamps to tree min width and leaves list pane min width.
        assert_eq!(exp.resize_splitter(800, 20), EXPLORER_WIN95_TREE_MIN_WIDTH_PX);
        assert_eq!(
            exp.resize_splitter(800, 750),
            800 - EXPLORER_WIN95_SPLITTER_WIDTH_PX - EXPLORER_WIN95_LIST_MIN_WIDTH_PX
        );
    }

    #[test]
    fn details_column_sort_resize_and_sunken_status_bar() {
        let mut exp = ExplorerWin95State::new();
        exp.set_view_mode(Win95ViewMode::Details);
        assert!(exp.navigate_to("C:\\"));

        // Folders stay ahead of files; sort by Size descending puts COMMAND.COM first among files.
        exp.sort_by(Win95ColumnId::Size);
        assert_eq!(exp.sort_order, Win95SortOrder::Ascending);
        exp.sort_by(Win95ColumnId::Size);
        assert_eq!(exp.sort_order, Win95SortOrder::Descending);

        let files: Vec<&str> = exp
            .items()
            .iter()
            .filter(|i| i.kind == Win95ItemKind::File)
            .map(|i| i.name.as_str())
            .collect();
        assert_eq!(files, vec!["COMMAND.COM", "AUTOEXEC.BAT", "CONFIG.SYS"]);

        // Column resize enforces minimum width.
        assert_eq!(exp.resize_column(Win95ColumnId::Name, 250), 250);
        assert_eq!(exp.resize_column(Win95ColumnId::Name, 10), 60);
        assert_eq!(
            exp.resize_column(Win95ColumnId::Size, 5),
            EXPLORER_WIN95_COL_MIN_WIDTH_PX
        );

        // Sunken status bar updates on selection.
        let sb_all = exp.status_bar();
        assert!(sb_all.sunken);
        assert_eq!(sb_all.left_text, "6 object(s)");
        assert!(sb_all.right_text.contains("Disk free space: 1420MB"));

        exp.select_indices(&[3]); // COMMAND.COM (first file after 3 folders)
        let sb_sel = exp.status_bar();
        assert!(sb_sel.sunken);
        assert_eq!(sb_sel.left_text, "1 object(s) selected");
        assert_eq!(sb_sel.right_text, "90.7KB");
    }
}
