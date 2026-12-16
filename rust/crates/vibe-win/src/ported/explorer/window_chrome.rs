#![forbid(unsafe_code)]

//! Shared 6-era File Explorer window chrome RGBA32 renderer.
//!
//! Renders authentic per-era Windows File Explorer surfaces for both `vibe-box`
//! and `vibe-wasm`, delegating all text output to [`crate::ported::text_render`]
//! so hosts get anti-aliased TrueType glyphs automatically.

use std::cmp::Ordering;

pub use crate::ported::edition_app_variants::{Rect, Rgba};
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

/// Rectangle type alias used for Explorer hit zones and column divider rects.
pub type ExplorerRect = Rect;

/// Minimum allowed width in pixels for any Details view column.
pub const EXPLORER_MIN_COL_WIDTH: i32 = 48;

/// Semantic shell icon category for Navigation Pane nodes and file list rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerIconKind {
    Folder,
    Desktop,
    Documents,
    Downloads,
    Music,
    Pictures,
    Videos,
    ThisPc,
    HardDrive,
    Network,
    NetworkPc,
    Executable,
    TextFile,
    ImageFile,
    ArchiveFile,
    QuickAccess,
    RecycleBin,
}

/// Optional sprite provider callback returning `(rgba_pixels, width, height)`
/// for a given [`ExplorerIconKind`]. Hosts (`vibe-wasm`, `vibe-box`) can pass
/// real extracted per-edition PNG sprites here; `None` falls back to the
/// built-in 16x16 shell icons.
pub type ExplorerIconProvider<'a> = &'a dyn Fn(ExplorerIconKind) -> Option<(&'a [u8], u32, u32)>;

/// All 6 supported File Explorer visual eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerEra {
    Win31FileManager,
    Classic9x2k,
    WinXpLuna,
    Win7Aero,
    Win81_10Ribbon,
    Win11WinUi3,
}

impl ExplorerEra {
    pub const ALL: [ExplorerEra; 6] = [
        ExplorerEra::Win31FileManager,
        ExplorerEra::Classic9x2k,
        ExplorerEra::WinXpLuna,
        ExplorerEra::Win7Aero,
        ExplorerEra::Win81_10Ribbon,
        ExplorerEra::Win11WinUi3,
    ];
}

/// A single row in the Explorer file/folder list view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerItem {
    pub name: String,
    pub is_dir: bool,
    pub date_modified: String,
    pub item_type: String,
    pub size_label: String,
    pub selected: bool,
}

/// Input view model describing the current Explorer window state.
#[derive(Debug, Clone)]
pub struct ExplorerViewModel<'a> {
    pub era: ExplorerEra,
    pub current_path: &'a str,
    pub address_text: &'a str,
    pub search_text: &'a str,
    pub nav_items: &'a [&'a str],
    pub items: &'a [ExplorerItem],
    pub status_text: &'a str,
    pub can_back: bool,
    pub can_forward: bool,
    pub active_tab_title: &'a str,
    pub hover_pos: Option<(i32, i32)>,
    pub scroll_y: i32,
}

/// File list presentation mode for File Explorer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum ExplorerViewMode {
    /// Era-authentic default: grouped Tiles on `This PC` / `My Computer`,
    /// Details list view in regular folders.
    #[default]
    Auto,
    /// Grouped or ungrouped Tiles view (with disk utilization bars on drives).
    Tiles,
    /// Large icon grid with centered labels.
    LargeIcons,
    /// 4-column Details list view with sortable/resizable headers.
    Details,
    /// Compact multi-column List view.
    List,
}

impl ExplorerViewMode {
    /// Advances to the next view mode in the live toolbar toggle cycle:
    /// `Auto -> Details -> Tiles -> LargeIcons -> List -> Auto`.
    pub fn cycle(self) -> Self {
        match self {
            ExplorerViewMode::Auto => ExplorerViewMode::Details,
            ExplorerViewMode::Details => ExplorerViewMode::Tiles,
            ExplorerViewMode::Tiles => ExplorerViewMode::LargeIcons,
            ExplorerViewMode::LargeIcons => ExplorerViewMode::List,
            ExplorerViewMode::List => ExplorerViewMode::Auto,
        }
    }
}

/// High-level interactive hit-test result for a point `(x, y)` in an Explorer window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExplorerHitZone {
    BackButton,
    ForwardButton,
    UpButton,
    AddressBar,
    SearchBox,
    BreadcrumbSegment { index: usize, path: String },
    BreadcrumbChevron { index: usize },
    BreadcrumbDropdownItem { path: String },
    NavCaret { index: usize, path: String },
    NavItem { index: usize, path: String },
    ColumnHeader { col: usize },
    GroupHeader { name: String },
    ThisPcTile { index: usize, path: String },
    FileRow { index: usize },
    CommandButton { label: String },
    ToggleNavPane,
    ToggleDetailsPane,
    TogglePreviewPane,
}

/// Flattened visible row inside the left Navigation Pane tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NavTreeNode {
    pub label: String,
    pub path: String,
    pub depth: usize,
    pub has_children: bool,
    pub expanded: bool,
}

/// An item deleted from an Explorer folder and held in the Recycle Bin with its
/// original parent folder path so it can be restored or permanently emptied.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecycledExplorerItem {
    /// Normalized original parent folder path (for example `"C:\\Windows"` or `"Desktop"`).
    pub original_path: String,
    /// Original item metadata (name, is_dir, type, size, date_modified).
    pub item: ExplorerItem,
    /// Timestamp string shown in the Recycle Bin's Date Deleted column.
    pub date_deleted: String,
}

/// Active F2 inline rename session for the selected item in `current_path`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerInlineRename {
    /// Original name of the item being renamed.
    pub original_name: String,
    /// Current editable text buffer.
    pub buffer: String,
    /// Caret position as a character index in `buffer`.
    pub caret: usize,
    /// Optional active selection range `(start, end)` as character indices.
    pub selection: Option<(usize, usize)>,
}

/// Result of dispatching a keyboard shortcut or character input to [`ExplorerNavState`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExplorerKeyAction {
    None,
    Copied(String),
    Cut(String),
    Pasted(String),
    DeletedToRecycleBin(String),
    PermanentlyDeleted(String),
    CreatedNewFolder(String),
    InlineRenameStarted(String),
    InlineRenameUpdated(String),
    InlineRenameCommitted(String),
    InlineRenameCancelled,
    AddressEditStarted(String),
    AddressEditUpdated(String),
    AddressNavigated(String),
    AddressEditCancelled,
    OpenedFolder(String),
    SelectionChanged(String),
    NavigatedUp(String),
}

/// Lightweight, serializable interactive Explorer navigation and pane state
/// usable directly by `vibe-wasm` and `vibe-box`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerNavState {
    pub current_path: String,
    pub back_stack: Vec<String>,
    pub forward_stack: Vec<String>,
    pub expanded_tree_nodes: Vec<String>,
    pub show_nav_pane: bool,
    pub show_details_pane: bool,
    pub show_preview_pane: bool,
    pub open_breadcrumb_dropdown: Option<usize>,
    /// Custom column widths `[Name, Date modified, Type, Size]`. All zeros means
    /// auto-fit proportionally to the list view width (42% / 22% / 20% / 16%).
    pub col_widths: [i32; 4],
    /// Active column divider drag state: `(col_idx, start_x, initial_width)`.
    pub resizing_col: Option<(usize, i32, i32)>,
    /// Whether Win 11 File Explorer renders its own embedded Mica tab strip.
    /// Defaults to `false` because outer Win 11 window chrome already draws it.
    pub embed_win11_tab_strip: bool,
    /// Active file list presentation mode (`Auto` renders grouped Tiles on `This PC`).
    pub view_mode: ExplorerViewMode,
    /// User-created or pasted entries keyed by normalized folder path.
    pub custom_entries: Vec<(String, ExplorerItem)>,
    /// User-deleted entries keyed by `(normalized_folder_path, item_name)`.
    pub deleted_entries: Vec<(String, String)>,
    /// User-renamed entries keyed by `(normalized_folder_path, old_name, new_name)`.
    pub renamed_entries: Vec<(String, String, String)>,
    /// Active clipboard entry `(full_item_path, is_cut)` (`true` = Cut/Move, `false` = Copy).
    pub clipboard_entry: Option<(String, bool)>,
    /// Selected item name in `current_path` for Cut/Copy/Rename/Delete actions.
    pub selected_item: Option<String>,
    /// Active sort column (`0=Name`, `1=Date`, `2=Type`, `3=Size`).
    pub sort_col: usize,
    /// Active sort direction (`true=Ascending`, `false=Descending`).
    pub sort_asc: bool,
    /// Whether the user has toggled sort interactively via Command Bar or column header.
    pub sort_overridden: bool,
    /// Group headers collapsed in grouped views (for example `"Folders"`, `"Devices and drives"`).
    pub collapsed_groups: Vec<String>,
    /// Last item or folder path opened via the Ribbon/Command Bar `Properties` action.
    pub properties_target: Option<String>,
    /// Items deleted to the Recycle Bin, recording their original folder path.
    pub recycle_bin: Vec<RecycledExplorerItem>,
    /// Active F2 inline rename editor session for the selected item.
    pub inline_rename: Option<ExplorerInlineRename>,
    /// Active address bar edit text when the user clicks the address bar or presses Alt+D / Ctrl+L.
    pub address_edit: Option<String>,
}

impl Default for ExplorerNavState {
    fn default() -> Self {
        Self::new("This PC")
    }
}

impl ExplorerNavState {
    /// Creates a new navigation state rooted at `initial_path` with standard
    /// default tree nodes expanded (`Quick access`, `Favorites`, `This PC`,
    /// `My Computer`, `Local Disk (C:)`, `Program Files`).
    pub fn new(initial_path: &str) -> Self {
        Self {
            current_path: normalize_explorer_path(initial_path),
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            expanded_tree_nodes: vec![
                "Quick access".to_string(),
                "Favorites".to_string(),
                "This PC".to_string(),
                "My Computer".to_string(),
                "Computer".to_string(),
                "Local Disk (C:)".to_string(),
                "C:\\".to_string(),
                "C:\\Program Files".to_string(),
            ],
            show_nav_pane: true,
            show_details_pane: true,
            show_preview_pane: false,
            open_breadcrumb_dropdown: None,
            col_widths: [0, 0, 0, 0],
            resizing_col: None,
            embed_win11_tab_strip: false,
            view_mode: ExplorerViewMode::Auto,
            custom_entries: Vec::new(),
            deleted_entries: Vec::new(),
            renamed_entries: Vec::new(),
            clipboard_entry: None,
            selected_item: None,
            sort_col: 0,
            sort_asc: true,
            sort_overridden: false,
            collapsed_groups: Vec::new(),
            properties_target: None,
            recycle_bin: Vec::new(),
            inline_rename: None,
            address_edit: None,
        }
    }

    /// Resolves the 4 column widths for `list_w` pixels.
    ///
    /// When `col_widths` is all zeros, computes proportional defaults
    /// (`Name 42%`, `Date modified 22%`, `Type 20%`, `Size 16%`) so no column is
    /// cut off and all 4 columns stay at least [`EXPLORER_MIN_COL_WIDTH`] (48px)
    /// whenever `list_w >= 192`. Always sums exactly to `list_w.max(0)`.
    pub fn resolved_col_widths(&self, list_w: i32) -> [i32; 4] {
        resolve_column_widths(self.col_widths, list_w)
    }

    /// Begins an interactive column divider drag for divider `col_idx` (`0..3`).
    pub fn begin_col_resize(&mut self, col_idx: usize, start_x: i32, list_w: i32) {
        if col_idx >= 3 {
            return;
        }
        self.col_widths = self.resolved_col_widths(list_w);
        self.resizing_col = Some((col_idx, start_x, self.col_widths[col_idx]));
    }

    /// Updates column widths during an active divider drag, clamping each
    /// affected column to at least [`EXPLORER_MIN_COL_WIDTH`] (48px).
    pub fn drag_col_resize(&mut self, cur_x: i32) {
        let Some((col_idx, start_x, initial_w)) = self.resizing_col else {
            return;
        };
        if col_idx >= 3 {
            return;
        }
        let delta = cur_x - start_x;
        let pair_sum = self.col_widths[col_idx] + self.col_widths[col_idx + 1];
        let min_w = EXPLORER_MIN_COL_WIDTH;
        if pair_sum >= min_w * 2 {
            let max_w = pair_sum - min_w;
            let new_w = (initial_w + delta).clamp(min_w, max_w);
            self.col_widths[col_idx] = new_w;
            self.col_widths[col_idx + 1] = pair_sum - new_w;
        } else {
            self.col_widths[col_idx] = (initial_w + delta).max(min_w);
        }
    }

    /// Completes an active column divider drag.
    pub fn end_col_resize(&mut self) {
        self.resizing_col = None;
    }

    /// Auto-fits column `col_idx` (`0..3`) to the widest visible header or item
    /// text in `items` (with icon/chevron padding), clamped to at least
    /// [`EXPLORER_MIN_COL_WIDTH`] while keeping the sum of all 4 widths equal to
    /// `list_w`. Matches double-clicking a column divider in Windows Explorer.
    pub fn autofit_col(
        &mut self,
        col_idx: usize,
        items: &[ExplorerItem],
        list_w: i32,
        size_second: bool,
    ) -> bool {
        if col_idx >= 3 || list_w <= 0 {
            return false;
        }
        let style = TextStyle::regular(11.0);
        let headers = if size_second {
            ["Name", "Size", "Type", "Date Modified"]
        } else {
            ["Name", "Date modified", "Type", "Size"]
        };
        let mut desired = measure_text_px(headers[col_idx], style) + 26;
        for item in items {
            let cell_w = match (col_idx, size_second) {
                (0, _) => measure_text_px(&item.name, style) + 34,
                (1, true) => measure_text_px(&item.size_label, style) + 16,
                (1, false) => measure_text_px(&item.date_modified, style) + 16,
                (2, _) => measure_text_px(&item.item_type, style) + 16,
                _ => 0,
            };
            if cell_w > desired {
                desired = cell_w;
            }
        }
        let mut widths = self.resolved_col_widths(list_w);
        let min_w = EXPLORER_MIN_COL_WIDTH;
        if list_w >= min_w * 4 {
            let max_w = list_w - min_w * 3;
            let target_w = desired.clamp(min_w, max_w);
            let mut delta = target_w - widths[col_idx];
            widths[col_idx] = target_w;
            if delta > 0 {
                // Borrow first from the right neighbor, then from other widest columns.
                let take_neighbor = delta.min((widths[col_idx + 1] - min_w).max(0));
                widths[col_idx + 1] -= take_neighbor;
                delta -= take_neighbor;
                while delta > 0 {
                    let mut widest_idx = None;
                    let mut widest_val = min_w;
                    for (i, &w) in widths.iter().enumerate() {
                        if i != col_idx && w > widest_val {
                            widest_val = w;
                            widest_idx = Some(i);
                        }
                    }
                    let Some(idx) = widest_idx else {
                        break;
                    };
                    let take = delta.min(widths[idx] - min_w);
                    widths[idx] -= take;
                    delta -= take;
                }
            } else if delta < 0 {
                widths[col_idx + 1] += -delta;
            }
            let sum: i32 = widths.iter().sum();
            if sum != list_w {
                widths[col_idx + 1] += list_w - sum;
            }
        } else {
            widths[col_idx] = desired.min(list_w).max(1);
            widths = resolve_column_widths(widths, list_w);
        }
        self.col_widths = widths;
        self.resizing_col = None;
        true
    }

    pub fn can_go_back(&self) -> bool {
        !self.back_stack.is_empty()
    }

    pub fn can_go_forward(&self) -> bool {
        !self.forward_stack.is_empty()
    }

    pub fn can_go_up(&self) -> bool {
        parent_explorer_path(&self.current_path).is_some()
    }

    /// Navigates to `path`, pushing the previous location onto `back_stack`
    /// and clearing `forward_stack`. Returns `true` if the path changed.
    pub fn navigate_to(&mut self, path: &str) -> bool {
        let target = normalize_explorer_path(path);
        self.open_breadcrumb_dropdown = None;
        if target.is_empty() || target.eq_ignore_ascii_case(&self.current_path) {
            return false;
        }
        let prev = std::mem::replace(&mut self.current_path, target);
        self.back_stack.push(prev);
        self.forward_stack.clear();
        self.selected_item = None;
        self.properties_target = None;
        self.inline_rename = None;
        self.address_edit = None;
        true
    }

    /// Navigates one step backward in history. Returns `true` if the path changed.
    pub fn go_back(&mut self) -> bool {
        self.open_breadcrumb_dropdown = None;
        let Some(prev) = self.back_stack.pop() else {
            return false;
        };
        let curr = std::mem::replace(&mut self.current_path, prev);
        self.forward_stack.push(curr);
        self.selected_item = None;
        self.properties_target = None;
        self.inline_rename = None;
        self.address_edit = None;
        true
    }

    /// Navigates one step forward in history. Returns `true` if the path changed.
    pub fn go_forward(&mut self) -> bool {
        self.open_breadcrumb_dropdown = None;
        let Some(next) = self.forward_stack.pop() else {
            return false;
        };
        let curr = std::mem::replace(&mut self.current_path, next);
        self.back_stack.push(curr);
        self.selected_item = None;
        self.properties_target = None;
        self.inline_rename = None;
        self.address_edit = None;
        true
    }

    /// Navigates up one folder level. Returns `true` if a parent existed.
    pub fn go_up(&mut self) -> bool {
        let Some(parent) = parent_explorer_path(&self.current_path) else {
            return false;
        };
        self.navigate_to(&parent)
    }

    /// Returns whether `path` is currently expanded in the Navigation Pane tree.
    pub fn is_tree_node_expanded(&self, path: &str) -> bool {
        let key = normalize_explorer_path(path);
        self.expanded_tree_nodes.iter().any(|p| {
            p.eq_ignore_ascii_case(&key)
                || (key.eq_ignore_ascii_case("C:\\") && p.eq_ignore_ascii_case("Local Disk (C:)"))
                || (key.eq_ignore_ascii_case("Local Disk (C:)") && p.eq_ignore_ascii_case("C:\\"))
                || (key.eq_ignore_ascii_case("Program Files")
                    && p.eq_ignore_ascii_case("C:\\Program Files"))
                || (key.eq_ignore_ascii_case("C:\\Program Files")
                    && p.eq_ignore_ascii_case("Program Files"))
        })
    }

    /// Toggles expansion of `path` in the Navigation Pane tree.
    /// Returns `true` if the node is now expanded, `false` if collapsed.
    pub fn toggle_tree_node(&mut self, path: &str) -> bool {
        let key = normalize_explorer_path(path);
        let was_expanded = self.is_tree_node_expanded(&key);
        if was_expanded {
            self.expanded_tree_nodes.retain(|p| {
                !p.eq_ignore_ascii_case(&key)
                    && !(key.eq_ignore_ascii_case("C:\\")
                        && p.eq_ignore_ascii_case("Local Disk (C:)"))
                    && !(key.eq_ignore_ascii_case("Local Disk (C:)")
                        && p.eq_ignore_ascii_case("C:\\"))
                    && !(key.eq_ignore_ascii_case("Program Files")
                        && p.eq_ignore_ascii_case("C:\\Program Files"))
                    && !(key.eq_ignore_ascii_case("C:\\Program Files")
                        && p.eq_ignore_ascii_case("Program Files"))
            });
            false
        } else {
            self.expanded_tree_nodes.push(key);
            true
        }
    }

    pub fn toggle_nav_pane(&mut self) -> bool {
        self.show_nav_pane = !self.show_nav_pane;
        self.show_nav_pane
    }

    pub fn toggle_details_pane(&mut self) -> bool {
        self.show_details_pane = !self.show_details_pane;
        self.show_details_pane
    }

    pub fn toggle_preview_pane(&mut self) -> bool {
        self.show_preview_pane = !self.show_preview_pane;
        self.show_preview_pane
    }

    /// Opens or closes the breadcrumb dropdown for chevron `segment_idx`.
    pub fn toggle_breadcrumb_dropdown(&mut self, segment_idx: usize) -> Option<usize> {
        if self.open_breadcrumb_dropdown == Some(segment_idx) {
            self.open_breadcrumb_dropdown = None;
        } else {
            self.open_breadcrumb_dropdown = Some(segment_idx);
        }
        self.open_breadcrumb_dropdown
    }

    pub fn close_breadcrumb_dropdown(&mut self) {
        self.open_breadcrumb_dropdown = None;
    }

    /// Selects an item by name in the current folder for command bar operations.
    pub fn select_item(&mut self, name: &str) {
        if self
            .inline_rename
            .as_ref()
            .is_some_and(|r| !r.original_name.eq_ignore_ascii_case(name))
        {
            self.inline_rename = None;
        }
        self.selected_item = Some(name.to_string());
    }

    /// Cycles [`ExplorerViewMode`] (`Auto -> Details -> Tiles -> LargeIcons -> List -> Auto`).
    pub fn cycle_view_mode(&mut self) -> ExplorerViewMode {
        self.view_mode = self.view_mode.cycle();
        self.view_mode
    }

    /// Cycles the active sort column and direction.
    pub fn cycle_sort(&mut self) -> (usize, bool) {
        if !self.sort_overridden {
            self.sort_overridden = true;
            self.sort_col = 0;
            self.sort_asc = false;
        } else if self.sort_asc {
            self.sort_asc = false;
        } else {
            self.sort_col = (self.sort_col + 1) % 4;
            self.sort_asc = true;
        }
        (self.sort_col, self.sort_asc)
    }

    /// Returns whether a grouped view section (for example `"Folders"` or
    /// `"Devices and drives"`) is currently collapsed.
    pub fn is_group_collapsed(&self, group_name: &str) -> bool {
        self.collapsed_groups
            .iter()
            .any(|g| g.eq_ignore_ascii_case(group_name))
    }

    /// Toggles collapsed state for a grouped view section.
    pub fn toggle_group(&mut self, group_name: &str) -> bool {
        if self.is_group_collapsed(group_name) {
            self.collapsed_groups
                .retain(|g| !g.eq_ignore_ascii_case(group_name));
            false
        } else {
            self.collapsed_groups.push(group_name.to_string());
            true
        }
    }

    fn current_dir_key(&self) -> String {
        normalize_explorer_path(&self.current_path)
    }

    fn entry_names_in_dir(&self, dir_key: &str) -> Vec<String> {
        let base = explorer_entries_for_path(dir_key, 11);
        self.resolved_items_for_path(dir_key, &base)
            .into_iter()
            .map(|it| it.name)
            .collect()
    }

    fn unique_name_in_dir(&self, dir_key: &str, base_name: &str) -> String {
        let existing = self.entry_names_in_dir(dir_key);
        if !existing.iter().any(|n| n.eq_ignore_ascii_case(base_name)) {
            return base_name.to_string();
        }
        for n in 2..=999 {
            let candidate = format!("{base_name} ({n})");
            if !existing.iter().any(|e| e.eq_ignore_ascii_case(&candidate)) {
                return candidate;
            }
        }
        format!("{base_name} (copy)")
    }

    fn target_item_name(&self) -> Option<String> {
        if let Some(ref sel) = self.selected_item {
            let names = self.entry_names_in_dir(&self.current_dir_key());
            if names.iter().any(|n| n.eq_ignore_ascii_case(sel)) {
                return Some(sel.clone());
            }
        }
        self.entry_names_in_dir(&self.current_dir_key())
            .into_iter()
            .next()
    }

    /// Creates a new `"New folder"` (or `"New folder (2)"`, etc.) in `current_path`.
    pub fn create_new_folder(&mut self) -> String {
        self.inline_rename = None;
        let dir_key = self.current_dir_key();
        let name = self.unique_name_in_dir(&dir_key, "New folder");
        self.deleted_entries
            .retain(|(d, n)| !(d.eq_ignore_ascii_case(&dir_key) && n.eq_ignore_ascii_case(&name)));
        let item = dir_item(&name, "12/14/2026 04:15 AM");
        self.custom_entries.push((dir_key, item));
        self.selected_item = Some(name.clone());
        name
    }

    /// Stores the selected item (or first visible item) into `clipboard_entry` as Copy.
    pub fn clipboard_copy(&mut self) -> bool {
        if is_recycle_bin_path(&self.current_path) {
            return false;
        }
        let Some(name) = self.target_item_name() else {
            return false;
        };
        let dir_key = self.current_dir_key();
        let full = join_explorer_path(&dir_key, &name);
        self.clipboard_entry = Some((full, false));
        self.selected_item = Some(name);
        true
    }

    /// Stores the selected item (or first visible item) into `clipboard_entry` as Cut.
    pub fn clipboard_cut(&mut self) -> bool {
        if is_recycle_bin_path(&self.current_path) {
            return false;
        }
        let Some(name) = self.target_item_name() else {
            return false;
        };
        let dir_key = self.current_dir_key();
        let full = join_explorer_path(&dir_key, &name);
        self.clipboard_entry = Some((full, true));
        self.selected_item = Some(name);
        true
    }

    /// Pastes `clipboard_entry` into `current_path` (copying or moving when cut).
    pub fn clipboard_paste(&mut self) -> Option<String> {
        if is_recycle_bin_path(&self.current_path) {
            return None;
        }
        let (src_full, is_cut) = self.clipboard_entry.clone()?;
        let (src_dir, src_name) = split_explorer_parent_and_name(&src_full);
        if src_name.is_empty() {
            return None;
        }
        let dst_dir = self.current_dir_key();
        let src_template = self
            .resolved_items_for_path(&src_dir, &explorer_entries_for_path(&src_dir, 11))
            .into_iter()
            .find(|it| it.name.eq_ignore_ascii_case(&src_name))
            .unwrap_or_else(|| dir_item(&src_name, "12/14/2026 04:15 AM"));

        let same_dir = src_dir.eq_ignore_ascii_case(&dst_dir);
        let dst_name = if is_cut && same_dir {
            src_name.clone()
        } else if same_dir {
            self.unique_name_in_dir(&dst_dir, &format!("{src_name} - Copy"))
        } else {
            self.unique_name_in_dir(&dst_dir, &src_name)
        };

        if is_cut && !same_dir {
            self.custom_entries.retain(|(d, it)| {
                !(d.eq_ignore_ascii_case(&src_dir) && it.name.eq_ignore_ascii_case(&src_name))
            });
            if !self.deleted_entries.iter().any(|(d, n)| {
                d.eq_ignore_ascii_case(&src_dir) && n.eq_ignore_ascii_case(&src_name)
            }) {
                self.deleted_entries.push((src_dir, src_name));
            }
            self.clipboard_entry = None;
        } else if is_cut && same_dir {
            self.clipboard_entry = None;
            return Some(dst_name);
        }

        self.deleted_entries.retain(|(d, n)| {
            !(d.eq_ignore_ascii_case(&dst_dir) && n.eq_ignore_ascii_case(&dst_name))
        });
        let mut pasted = src_template;
        pasted.name = dst_name.clone();
        pasted.selected = true;
        self.custom_entries.push((dst_dir, pasted));
        self.selected_item = Some(dst_name.clone());
        Some(dst_name)
    }

    /// Moves the selected item (or first visible item) into the Recycle Bin with
    /// its original folder path recorded. When already inside `Recycle Bin`,
    /// permanently removes the selected recycled item.
    pub fn delete_selected(&mut self) -> Option<String> {
        self.inline_rename = None;
        let dir_key = self.current_dir_key();
        if is_recycle_bin_path(&dir_key) {
            let idx = self
                .selected_item
                .as_deref()
                .and_then(|sel| {
                    self.recycle_bin
                        .iter()
                        .position(|r| r.item.name.eq_ignore_ascii_case(sel))
                })
                .or_else(|| (!self.recycle_bin.is_empty()).then_some(0))?;
            let removed = self.recycle_bin.remove(idx);
            if self
                .selected_item
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&removed.item.name))
            {
                self.selected_item = None;
            }
            return Some(removed.item.name);
        }

        let name = self.target_item_name()?;
        let mut deleted_item = self
            .resolved_items_for_path(&dir_key, &explorer_entries_for_path(&dir_key, 11))
            .into_iter()
            .find(|it| it.name.eq_ignore_ascii_case(&name))
            .unwrap_or_else(|| dir_item(&name, "12/14/2026 04:15 AM"));
        deleted_item.selected = false;

        self.custom_entries.retain(|(d, it)| {
            !(d.eq_ignore_ascii_case(&dir_key) && it.name.eq_ignore_ascii_case(&name))
        });
        if !self
            .deleted_entries
            .iter()
            .any(|(d, n)| d.eq_ignore_ascii_case(&dir_key) && n.eq_ignore_ascii_case(&name))
        {
            self.deleted_entries.push((dir_key.clone(), name.clone()));
        }
        self.recycle_bin.push(RecycledExplorerItem {
            original_path: dir_key.clone(),
            item: deleted_item,
            date_deleted: "12/15/2026 09:00 AM".to_string(),
        });
        if let Some((ref clip_path, true)) = self.clipboard_entry {
            let full = join_explorer_path(&dir_key, &name);
            if clip_path.eq_ignore_ascii_case(&full) {
                self.clipboard_entry = None;
            }
        }
        if self
            .selected_item
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case(&name))
        {
            self.selected_item = None;
        }
        Some(name)
    }

    fn restore_recycled_entry(&mut self, entry: RecycledExplorerItem) -> (String, String) {
        let orig_dir = normalize_explorer_path(&entry.original_path);
        let orig_name = entry.item.name.clone();
        let already_present = self
            .entry_names_in_dir(&orig_dir)
            .iter()
            .any(|n| n.eq_ignore_ascii_case(&orig_name));

        if !already_present {
            self.deleted_entries.retain(|(d, n)| {
                !(d.eq_ignore_ascii_case(&orig_dir) && n.eq_ignore_ascii_case(&orig_name))
            });
            let now_present = self
                .entry_names_in_dir(&orig_dir)
                .iter()
                .any(|n| n.eq_ignore_ascii_case(&orig_name));
            if !now_present {
                let mut restored = entry.item;
                restored.selected = false;
                self.custom_entries.push((orig_dir.clone(), restored));
            }
            (orig_dir, orig_name)
        } else {
            let dst_name = self.unique_name_in_dir(&orig_dir, &orig_name);
            let mut restored = entry.item;
            restored.name = dst_name.clone();
            restored.selected = false;
            self.custom_entries.push((orig_dir.clone(), restored));
            (orig_dir, dst_name)
        }
    }

    /// Restores the selected item (or first item) from the Recycle Bin back to
    /// its recorded original folder. Returns `(original_folder, restored_name)`.
    pub fn restore_selected(&mut self) -> Option<(String, String)> {
        let idx = self
            .selected_item
            .as_deref()
            .and_then(|sel| {
                self.recycle_bin
                    .iter()
                    .position(|r| r.item.name.eq_ignore_ascii_case(sel))
            })
            .or_else(|| (!self.recycle_bin.is_empty()).then_some(0))?;
        let entry = self.recycle_bin.remove(idx);
        let old_name = entry.item.name.clone();
        let restored = self.restore_recycled_entry(entry);
        if self
            .selected_item
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case(&old_name))
        {
            self.selected_item = None;
        }
        Some(restored)
    }

    /// Restores every item in the Recycle Bin back to its recorded original folder.
    /// Returns the number of restored items.
    pub fn restore_all_recycle_bin(&mut self) -> usize {
        let entries = std::mem::take(&mut self.recycle_bin);
        let count = entries.len();
        for entry in entries {
            self.restore_recycled_entry(entry);
        }
        if is_recycle_bin_path(&self.current_path) {
            self.selected_item = None;
        }
        count
    }

    /// Permanently clears all items from the Recycle Bin. Returns the number of
    /// items removed.
    pub fn empty_recycle_bin(&mut self) -> usize {
        let count = self.recycle_bin.len();
        self.recycle_bin.clear();
        if is_recycle_bin_path(&self.current_path) {
            self.selected_item = None;
            self.inline_rename = None;
        }
        count
    }

    /// Renames an item in `current_path` from `old_name` to `new_name`.
    pub fn rename_item(&mut self, old_name: &str, new_name: &str) -> bool {
        let trimmed = new_name.trim();
        if trimmed.is_empty() || old_name.eq_ignore_ascii_case(trimmed) {
            return false;
        }
        let dir_key = self.current_dir_key();
        if is_recycle_bin_path(&dir_key) {
            return false;
        }
        if self
            .entry_names_in_dir(&dir_key)
            .iter()
            .any(|n| n.eq_ignore_ascii_case(trimmed) && !n.eq_ignore_ascii_case(old_name))
        {
            return false;
        }
        for (d, it) in &mut self.custom_entries {
            if d.eq_ignore_ascii_case(&dir_key) && it.name.eq_ignore_ascii_case(old_name) {
                it.name = trimmed.to_string();
                self.selected_item = Some(trimmed.to_string());
                return true;
            }
        }
        if let Some((_, _, existing_new)) = self
            .renamed_entries
            .iter_mut()
            .find(|(d, _, n)| d.eq_ignore_ascii_case(&dir_key) && n.eq_ignore_ascii_case(old_name))
        {
            *existing_new = trimmed.to_string();
        } else {
            self.renamed_entries
                .push((dir_key, old_name.to_string(), trimmed.to_string()));
        }
        self.selected_item = Some(trimmed.to_string());
        true
    }

    /// Renames the currently selected item in `current_path`.
    pub fn rename_selected(&mut self) -> Option<String> {
        let old_name = self.target_item_name()?;
        let dir_key = self.current_dir_key();
        let new_name = self.unique_name_in_dir(&dir_key, &format!("{old_name} (Renamed)"));
        if self.rename_item(&old_name, &new_name) {
            Some(new_name)
        } else {
            None
        }
    }

    /// Returns whether an F2 inline rename session is currently active.
    pub fn is_renaming(&self) -> bool {
        self.inline_rename.is_some()
    }

    /// Starts an F2 inline rename session on the currently selected item (or
    /// first visible item) in `current_path`. Selects the filename stem for
    /// files and the full name for folders.
    pub fn begin_inline_rename(&mut self) -> bool {
        let dir_key = self.current_dir_key();
        if is_recycle_bin_path(&dir_key) {
            return false;
        }
        let Some(name) = self.target_item_name() else {
            return false;
        };
        let is_dir = self
            .resolved_items_for_path(&dir_key, &explorer_entries_for_path(&dir_key, 11))
            .into_iter()
            .find(|it| it.name.eq_ignore_ascii_case(&name))
            .is_some_and(|it| it.is_dir);
        let (sel_start, sel_end) =
            crate::ported::inline_rename::initial_selection_range(&name, !is_dir);
        self.selected_item = Some(name.clone());
        self.inline_rename = Some(ExplorerInlineRename {
            original_name: name.clone(),
            buffer: name,
            caret: sel_end,
            selection: (sel_end > sel_start).then_some((sel_start, sel_end)),
        });
        true
    }

    /// Replaces the active inline rename buffer with `text` and moves the caret to the end.
    pub fn inline_rename_set_text(&mut self, text: &str) -> bool {
        let Some(ref mut r) = self.inline_rename else {
            return false;
        };
        r.buffer = text.to_string();
        r.caret = r.buffer.chars().count();
        r.selection = None;
        true
    }

    /// Inserts a typed character into the active inline rename buffer, replacing
    /// any active selection range.
    pub fn inline_rename_input_char(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        let Some(ref mut r) = self.inline_rename else {
            return false;
        };
        let mut chars: Vec<char> = r.buffer.chars().collect();
        if let Some((s, e)) = r.selection.take() {
            let start = s.min(chars.len());
            let end = e.min(chars.len());
            chars.splice(start..end, std::iter::once(ch));
            r.caret = start + 1;
        } else {
            let pos = r.caret.min(chars.len());
            chars.insert(pos, ch);
            r.caret = pos + 1;
        }
        r.buffer = chars.into_iter().collect();
        true
    }

    /// Deletes the active selection or the character before the caret during inline rename.
    pub fn inline_rename_backspace(&mut self) -> bool {
        let Some(ref mut r) = self.inline_rename else {
            return false;
        };
        let mut chars: Vec<char> = r.buffer.chars().collect();
        if let Some((s, e)) = r.selection.take() {
            let start = s.min(chars.len());
            let end = e.min(chars.len());
            chars.drain(start..end);
            r.caret = start;
        } else if r.caret > 0 && r.caret <= chars.len() {
            chars.remove(r.caret - 1);
            r.caret -= 1;
        } else {
            return false;
        }
        r.buffer = chars.into_iter().collect();
        true
    }

    /// Deletes the active selection or the character at the caret during inline rename.
    pub fn inline_rename_delete_char(&mut self) -> bool {
        let Some(ref mut r) = self.inline_rename else {
            return false;
        };
        let mut chars: Vec<char> = r.buffer.chars().collect();
        if let Some((s, e)) = r.selection.take() {
            let start = s.min(chars.len());
            let end = e.min(chars.len());
            chars.drain(start..end);
            r.caret = start;
        } else if r.caret < chars.len() {
            chars.remove(r.caret);
        } else {
            return false;
        }
        r.buffer = chars.into_iter().collect();
        true
    }

    /// Commits the active F2 inline rename session after validating the filename.
    /// Returns the committed item name, or `None` if validation failed or no
    /// rename session was active.
    pub fn commit_inline_rename(&mut self) -> Option<String> {
        let rename = self.inline_rename.take()?;
        let valid = match crate::ported::inline_rename::validate_filename(&rename.buffer) {
            Ok(name) => name,
            Err(_) => return None,
        };
        if valid.eq_ignore_ascii_case(&rename.original_name) {
            self.selected_item = Some(rename.original_name.clone());
            return Some(rename.original_name);
        }
        if self.rename_item(&rename.original_name, &valid) {
            Some(valid)
        } else {
            None
        }
    }

    /// Cancels the active F2 inline rename session, leaving the item name unchanged.
    pub fn cancel_inline_rename(&mut self) -> bool {
        self.inline_rename.take().is_some()
    }

    /// Returns whether the address bar edit box is currently active.
    pub fn is_editing_address(&self) -> bool {
        self.address_edit.is_some()
    }

    /// Activates address bar editing, pre-filled with `self.current_path`.
    pub fn begin_address_edit(&mut self) -> bool {
        self.inline_rename = None;
        self.open_breadcrumb_dropdown = None;
        self.address_edit = Some(self.current_path.clone());
        true
    }

    /// Cancels address bar editing without navigating.
    pub fn cancel_address_edit(&mut self) -> bool {
        self.address_edit.take().is_some()
    }

    /// Replaces the active address bar edit buffer with `text`.
    pub fn address_edit_set_text(&mut self, text: &str) -> bool {
        if self.address_edit.is_none() {
            self.address_edit = Some(text.to_string());
        } else if let Some(ref mut buf) = self.address_edit {
            *buf = text.to_string();
        }
        true
    }

    /// Appends a character to the active address bar edit buffer.
    pub fn address_edit_input_char(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        let Some(ref mut buf) = self.address_edit else {
            return false;
        };
        buf.push(ch);
        true
    }

    /// Deletes the last character from the active address bar edit buffer.
    pub fn address_edit_backspace(&mut self) -> bool {
        let Some(ref mut buf) = self.address_edit else {
            return false;
        };
        buf.pop().is_some()
    }

    /// Resolves an address bar input string (supporting `C:\`, `C:\Users\user`, `C:\Windows`,
    /// `C:\Program Files`, relative paths, `.` and `..` segments, and case-insensitive matching)
    /// into a canonical Windows Explorer path.
    pub fn resolve_address_path(&self, raw: &str) -> String {
        let trimmed = raw.trim().trim_matches('"');
        if trimmed.is_empty() {
            return String::new();
        }
        let replaced = trimmed.replace('/', "\\");
        let lower = replaced.to_ascii_lowercase();

        // Well-known top-level shell locations (case-insensitive)
        match lower.as_str() {
            "this pc" => return "This PC".to_string(),
            "my computer" => return "My Computer".to_string(),
            "computer" => return "Computer".to_string(),
            "recycle bin" | "$recycle.bin" | "c:\\$recycle.bin" => {
                return "Recycle Bin".to_string();
            }
            "quick access" => return "Quick access".to_string(),
            "home" => return "Home".to_string(),
            "network" => return "Network".to_string(),
            "local disk (c:)" | "c:" | "c:\\" => return "C:\\".to_string(),
            "\\" => return "C:\\".to_string(),
            _ => {}
        }

        // Handle relative navigation (`..`, `..\..`, `.\sub`, or bare subfolder name)
        let is_drive_abs =
            replaced.len() >= 2 && replaced.as_bytes()[0].is_ascii_alphabetic() && replaced.as_bytes()[1] == b':';

        let combined = if is_drive_abs {
            replaced
        } else if replaced == "." {
            self.current_path.clone()
        } else if replaced == ".." {
            return parent_explorer_path(&self.current_path)
                .unwrap_or_else(|| self.current_path.clone());
        } else {
            // Walk segments relative to `self.current_path`
            let mut cur = if self.current_path.eq_ignore_ascii_case("Documents")
                || self.current_path.eq_ignore_ascii_case("My Documents")
            {
                "C:\\Users\\user\\Documents".to_string()
            } else if self.current_path.eq_ignore_ascii_case("Desktop") {
                "C:\\Users\\user\\Desktop".to_string()
            } else if self.current_path.eq_ignore_ascii_case("Downloads") {
                "C:\\Users\\user\\Downloads".to_string()
            } else if self.current_path.eq_ignore_ascii_case("Pictures") {
                "C:\\Users\\user\\Pictures".to_string()
            } else {
                normalize_explorer_path(&self.current_path)
            };
            for seg in replaced.split('\\') {
                if seg.is_empty() || seg == "." {
                    continue;
                }
                if seg == ".." {
                    if let Some(p) = parent_explorer_path(&cur) {
                        cur = p;
                    }
                } else {
                    cur = join_explorer_path(&cur, seg);
                }
            }
            cur
        };

        // Collapse any embedded `.` / `..` segments in drive-absolute paths too
        let norm = normalize_explorer_path(&combined);
        let bytes = norm.as_bytes();
        let resolved = if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            let drive = format!("{}:", (bytes[0] as char).to_ascii_uppercase());
            let mut parts: Vec<&str> = Vec::new();
            for seg in norm[2..].split('\\') {
                if seg.is_empty() || seg == "." {
                    continue;
                }
                if seg == ".." {
                    parts.pop();
                } else {
                    parts.push(seg);
                }
            }
            if parts.is_empty() {
                format!("{drive}\\")
            } else {
                format!("{drive}\\{}", parts.join("\\"))
            }
        } else {
            norm
        };

        // Case-insensitive canonicalization for standard Windows directories
        let rlow = resolved.to_ascii_lowercase();
        match rlow.as_str() {
            "c:\\windows" => "C:\\Windows".to_string(),
            "c:\\windows\\system32" => "C:\\Windows\\System32".to_string(),
            "c:\\program files" => "C:\\Program Files".to_string(),
            "c:\\program files (x86)" => "C:\\Program Files (x86)".to_string(),
            "c:\\users" => "C:\\Users".to_string(),
            "c:\\users\\user" => "C:\\Users\\user".to_string(),
            "c:\\users\\user\\desktop" => "C:\\Users\\user\\Desktop".to_string(),
            "c:\\users\\user\\documents" => "C:\\Users\\user\\Documents".to_string(),
            "c:\\users\\user\\downloads" => "C:\\Users\\user\\Downloads".to_string(),
            "c:\\users\\user\\pictures" => "C:\\Users\\user\\Pictures".to_string(),
            _ => resolved,
        }
    }

    /// Commits the active address bar edit buffer and navigates to the resolved path.
    pub fn submit_address_edit(&mut self) -> Option<String> {
        let raw = self.address_edit.take()?;
        self.submit_address_bar(&raw)
    }

    /// Resolves `raw` and navigates to the resulting path.
    pub fn submit_address_bar(&mut self, raw: &str) -> Option<String> {
        let target = self.resolve_address_path(raw);
        if target.is_empty() {
            return None;
        }
        self.address_edit = None;
        if target.eq_ignore_ascii_case(&self.current_path) {
            return Some(self.current_path.clone());
        }
        if self.navigate_to(&target) {
            Some(self.current_path.clone())
        } else {
            None
        }
    }

    /// Navigates into a folder item by name when double-clicked or activated with Enter.
    pub fn activate_item(&mut self, name: &str, is_dir: bool) -> bool {
        if !is_dir {
            self.select_item(name);
            return false;
        }
        let target = if name.eq_ignore_ascii_case("Local Disk (C:)") {
            "C:\\".to_string()
        } else if is_this_pc_path(&self.current_path) {
            name.to_string()
        } else {
            join_explorer_path(&self.current_path, name)
        };
        self.navigate_to(&target)
    }

    /// Double-clicks an item by name inside `self.current_path` for `edition_id`.
    /// Navigates into folders (including user-created and renamed folders); selects files.
    pub fn double_click_item(&mut self, name: &str, edition_id: u32) -> bool {
        let base = explorer_entries_for_path(&self.current_path, edition_id);
        let items = self.resolved_items(&base);
        let Some(item) = items.iter().find(|it| it.name.eq_ignore_ascii_case(name)) else {
            return false;
        };
        self.activate_item(&item.name, item.is_dir)
    }

    /// Opens the currently selected folder (e.g. on Enter key).
    pub fn open_selected_folder(&mut self, edition_id: u32) -> Option<String> {
        let sel = self.selected_item.clone()?;
        if self.double_click_item(&sel, edition_id) {
            Some(self.current_path.clone())
        } else {
            None
        }
    }

    /// Dispatches a typed character (`WM_CHAR`) to the active address bar or inline rename editor.
    pub fn handle_char(&mut self, ch: char) -> ExplorerKeyAction {
        if self.address_edit.is_some() {
            if self.address_edit_input_char(ch) {
                let buf = self.address_edit.clone().unwrap_or_default();
                return ExplorerKeyAction::AddressEditUpdated(buf);
            }
            return ExplorerKeyAction::None;
        }
        if self.inline_rename_input_char(ch) {
            let buf = self
                .inline_rename
                .as_ref()
                .map(|r| r.buffer.clone())
                .unwrap_or_default();
            ExplorerKeyAction::InlineRenameUpdated(buf)
        } else {
            ExplorerKeyAction::None
        }
    }

    /// Dispatches a Win32 virtual-key press (`WM_KEYDOWN`) for Explorer keyboard
    /// shortcuts: `Ctrl+C` (Copy), `Ctrl+X` (Cut), `Ctrl+V` (Paste),
    /// `Ctrl+Shift+N` (New folder), `Delete` (move to Recycle Bin / permanent delete
    /// inside Recycle Bin), `F2` (inline rename), `Enter`/`Escape` (commit/cancel
    /// inline rename), `Backspace` (go up), and `Up`/`Down` (row selection).
    pub fn handle_key_down(
        &mut self,
        vk: u32,
        ctrl: bool,
        shift: bool,
        alt: bool,
    ) -> ExplorerKeyAction {
        const VK_BACK: u32 = 0x08;
        const VK_RETURN: u32 = 0x0D;
        const VK_ESCAPE: u32 = 0x1B;
        const VK_END: u32 = 0x23;
        const VK_HOME: u32 = 0x24;
        const VK_LEFT: u32 = 0x25;
        const VK_UP: u32 = 0x26;
        const VK_RIGHT: u32 = 0x27;
        const VK_DOWN: u32 = 0x28;
        const VK_DELETE: u32 = 0x2E;
        const VK_A: u32 = 0x41;
        const VK_C: u32 = 0x43;
        const VK_D: u32 = 0x44;
        const VK_L: u32 = 0x4C;
        const VK_N: u32 = 0x4E;
        const VK_V: u32 = 0x56;
        const VK_X: u32 = 0x58;
        const VK_F2: u32 = 0x71;

        if self.address_edit.is_some() {
            match vk {
                VK_RETURN => {
                    return match self.submit_address_edit() {
                        Some(path) => ExplorerKeyAction::AddressNavigated(path),
                        None => ExplorerKeyAction::AddressEditCancelled,
                    };
                }
                VK_ESCAPE => {
                    self.cancel_address_edit();
                    return ExplorerKeyAction::AddressEditCancelled;
                }
                VK_BACK => {
                    if self.address_edit_backspace() {
                        let buf = self.address_edit.clone().unwrap_or_default();
                        return ExplorerKeyAction::AddressEditUpdated(buf);
                    }
                    return ExplorerKeyAction::None;
                }
                _ => return ExplorerKeyAction::None,
            }
        }

        if (alt && !ctrl && !shift && vk == VK_D) || (ctrl && !shift && !alt && vk == VK_L) {
            self.begin_address_edit();
            let buf = self.address_edit.clone().unwrap_or_default();
            return ExplorerKeyAction::AddressEditStarted(buf);
        }

        if self.inline_rename.is_some() {
            match vk {
                VK_RETURN => {
                    return match self.commit_inline_rename() {
                        Some(name) => ExplorerKeyAction::InlineRenameCommitted(name),
                        None => ExplorerKeyAction::InlineRenameCancelled,
                    };
                }
                VK_ESCAPE => {
                    self.cancel_inline_rename();
                    return ExplorerKeyAction::InlineRenameCancelled;
                }
                VK_BACK => {
                    if self.inline_rename_backspace() {
                        let buf = self
                            .inline_rename
                            .as_ref()
                            .map(|r| r.buffer.clone())
                            .unwrap_or_default();
                        return ExplorerKeyAction::InlineRenameUpdated(buf);
                    }
                    return ExplorerKeyAction::None;
                }
                VK_DELETE => {
                    if self.inline_rename_delete_char() {
                        let buf = self
                            .inline_rename
                            .as_ref()
                            .map(|r| r.buffer.clone())
                            .unwrap_or_default();
                        return ExplorerKeyAction::InlineRenameUpdated(buf);
                    }
                    return ExplorerKeyAction::None;
                }
                VK_LEFT => {
                    if let Some(ref mut r) = self.inline_rename {
                        r.selection = None;
                        r.caret = r.caret.saturating_sub(1);
                        return ExplorerKeyAction::InlineRenameUpdated(r.buffer.clone());
                    }
                }
                VK_RIGHT => {
                    if let Some(ref mut r) = self.inline_rename {
                        let len = r.buffer.chars().count();
                        r.selection = None;
                        r.caret = (r.caret + 1).min(len);
                        return ExplorerKeyAction::InlineRenameUpdated(r.buffer.clone());
                    }
                }
                VK_HOME => {
                    if let Some(ref mut r) = self.inline_rename {
                        r.selection = None;
                        r.caret = 0;
                        return ExplorerKeyAction::InlineRenameUpdated(r.buffer.clone());
                    }
                }
                VK_END => {
                    if let Some(ref mut r) = self.inline_rename {
                        let len = r.buffer.chars().count();
                        r.selection = None;
                        r.caret = len;
                        return ExplorerKeyAction::InlineRenameUpdated(r.buffer.clone());
                    }
                }
                VK_A if ctrl && !shift && !alt => {
                    if let Some(ref mut r) = self.inline_rename {
                        let len = r.buffer.chars().count();
                        r.selection = (len > 0).then_some((0, len));
                        r.caret = len;
                        return ExplorerKeyAction::InlineRenameUpdated(r.buffer.clone());
                    }
                }
                _ => return ExplorerKeyAction::None,
            }
            return ExplorerKeyAction::None;
        }

        if ctrl && !shift && !alt {
            match vk {
                VK_C => {
                    if self.clipboard_copy() {
                        if let Some(name) = self.selected_item.clone() {
                            return ExplorerKeyAction::Copied(name);
                        }
                    }
                }
                VK_X => {
                    if self.clipboard_cut() {
                        if let Some(name) = self.selected_item.clone() {
                            return ExplorerKeyAction::Cut(name);
                        }
                    }
                }
                VK_V => {
                    if let Some(name) = self.clipboard_paste() {
                        return ExplorerKeyAction::Pasted(name);
                    }
                }
                _ => {}
            }
            return ExplorerKeyAction::None;
        }

        if ctrl && shift && !alt && vk == VK_N {
            if !is_recycle_bin_path(&self.current_path) {
                let name = self.create_new_folder();
                return ExplorerKeyAction::CreatedNewFolder(name);
            }
            return ExplorerKeyAction::None;
        }

        if !ctrl && !shift && !alt {
            match vk {
                VK_DELETE => {
                    let in_bin = is_recycle_bin_path(&self.current_path);
                    if let Some(name) = self.delete_selected() {
                        return if in_bin {
                            ExplorerKeyAction::PermanentlyDeleted(name)
                        } else {
                            ExplorerKeyAction::DeletedToRecycleBin(name)
                        };
                    }
                }
                VK_RETURN => {
                    if let Some(path) = self.open_selected_folder(11) {
                        return ExplorerKeyAction::OpenedFolder(path);
                    }
                }
                VK_F2 => {
                    if self.begin_inline_rename() {
                        if let Some(ref r) = self.inline_rename {
                            return ExplorerKeyAction::InlineRenameStarted(r.original_name.clone());
                        }
                    }
                }
                VK_BACK => {
                    if self.go_up() {
                        return ExplorerKeyAction::NavigatedUp(self.current_path.clone());
                    }
                }
                VK_UP | VK_DOWN => {
                    let names = self.entry_names_in_dir(&self.current_dir_key());
                    if !names.is_empty() {
                        let cur_idx = self.selected_item.as_deref().and_then(|sel| {
                            names.iter().position(|n| n.eq_ignore_ascii_case(sel))
                        });
                        let next_idx = match (cur_idx, vk) {
                            (None, _) => 0,
                            (Some(i), VK_UP) => i.saturating_sub(1),
                            (Some(i), _) => (i + 1).min(names.len() - 1),
                        };
                        let name = names[next_idx].clone();
                        self.selected_item = Some(name.clone());
                        return ExplorerKeyAction::SelectionChanged(name);
                    }
                }
                _ => {}
            }
        }
        ExplorerKeyAction::None
    }

    /// Opens Properties for the selected item (or current folder) and ensures
    /// the Details pane is visible.
    pub fn open_properties(&mut self) -> Option<String> {
        let target = self
            .target_item_name()
            .map(|name| join_explorer_path(&self.current_dir_key(), &name))
            .or_else(|| {
                if self.current_path.is_empty() {
                    None
                } else {
                    Some(self.current_path.clone())
                }
            })?;
        self.properties_target = Some(target.clone());
        self.show_details_pane = true;
        Some(target)
    }

    /// Merges `base_items` for `dir_path` with user-created, renamed, and deleted
    /// entries stored on this state, and applies sort order when `sort_overridden`.
    /// When `dir_path` is `Recycle Bin`, lists all recycled items with their
    /// original location and deletion timestamp.
    pub fn resolved_items_for_path(
        &self,
        dir_path: &str,
        base_items: &[ExplorerItem],
    ) -> Vec<ExplorerItem> {
        let dir_key = normalize_explorer_path(dir_path);
        if is_recycle_bin_path(&dir_key) {
            let mut out: Vec<ExplorerItem> = self
                .recycle_bin
                .iter()
                .map(|entry| ExplorerItem {
                    name: entry.item.name.clone(),
                    is_dir: entry.item.is_dir,
                    date_modified: entry.date_deleted.clone(),
                    item_type: entry.original_path.clone(),
                    size_label: entry.item.size_label.clone(),
                    selected: false,
                })
                .collect();
            if let Some(ref sel) = self.selected_item {
                if out.iter().any(|it| it.name.eq_ignore_ascii_case(sel)) {
                    for it in &mut out {
                        it.selected = it.name.eq_ignore_ascii_case(sel);
                    }
                }
            }
            if self.sort_overridden {
                sort_explorer_items(&mut out, self.sort_col, self.sort_asc);
            }
            return out;
        }
        let mut out: Vec<ExplorerItem> = Vec::with_capacity(base_items.len() + 4);
        for item in base_items {
            let renamed = self
                .renamed_entries
                .iter()
                .find(|(d, old, _)| {
                    d.eq_ignore_ascii_case(&dir_key) && old.eq_ignore_ascii_case(&item.name)
                })
                .map(|(_, _, new_n)| new_n.as_str())
                .unwrap_or(item.name.as_str());
            let is_deleted = self.deleted_entries.iter().any(|(d, n)| {
                d.eq_ignore_ascii_case(&dir_key)
                    && (n.eq_ignore_ascii_case(&item.name) || n.eq_ignore_ascii_case(renamed))
            });
            if is_deleted {
                continue;
            }
            let mut cloned = item.clone();
            if renamed != item.name {
                cloned.name = renamed.to_string();
            }
            out.push(cloned);
        }
        for (d, custom) in &self.custom_entries {
            if !d.eq_ignore_ascii_case(&dir_key) {
                continue;
            }
            let is_deleted = self.deleted_entries.iter().any(|(dd, n)| {
                dd.eq_ignore_ascii_case(&dir_key) && n.eq_ignore_ascii_case(&custom.name)
            });
            if is_deleted {
                continue;
            }
            if !out
                .iter()
                .any(|existing| existing.name.eq_ignore_ascii_case(&custom.name))
            {
                out.push(custom.clone());
            }
        }
        if let Some(ref sel) = self.selected_item {
            if out.iter().any(|it| it.name.eq_ignore_ascii_case(sel)) {
                for it in &mut out {
                    it.selected = it.name.eq_ignore_ascii_case(sel);
                }
            }
        }
        if self.sort_overridden {
            sort_explorer_items(&mut out, self.sort_col, self.sort_asc);
        }
        out
    }

    /// Merges `base_items` for `self.current_path` with user mutations on this state.
    pub fn resolved_items(&self, base_items: &[ExplorerItem]) -> Vec<ExplorerItem> {
        self.resolved_items_for_path(&self.current_path, base_items)
    }

    /// Flattens the Navigation Pane tree into visible rows based on `expanded_tree_nodes`.
    pub fn visible_nav_tree_nodes(&self, era: ExplorerEra, edition_id: u32) -> Vec<NavTreeNode> {
        let roots: Vec<(&str, &str)> = match era {
            ExplorerEra::Win31FileManager => vec![("C:\\", "C:\\")],
            ExplorerEra::Classic9x2k | ExplorerEra::WinXpLuna => vec![
                ("Desktop", "Desktop"),
                ("My Documents", "C:\\Users\\user\\Documents"),
                ("My Computer", "This PC"),
                ("Network", "Network"),
            ],
            ExplorerEra::Win7Aero => vec![
                ("Favorites", "Favorites"),
                ("Libraries", "Documents"),
                ("Computer", "This PC"),
                ("Network", "Network"),
            ],
            ExplorerEra::Win81_10Ribbon => {
                if is_win81_edition_id(edition_id) {
                    vec![
                        ("Favorites", "Favorites"),
                        ("OneDrive", "C:\\Users\\user\\Documents"),
                        ("This PC", "This PC"),
                        ("Network", "Network"),
                    ]
                } else {
                    vec![
                        ("Quick access", "Quick access"),
                        ("OneDrive", "C:\\Users\\user\\Documents"),
                        ("This PC", "This PC"),
                        ("Network", "Network"),
                    ]
                }
            }
            ExplorerEra::Win11WinUi3 => vec![
                ("Home", "Quick access"),
                ("Gallery", "C:\\Users\\user\\Pictures"),
                ("OneDrive", "C:\\Users\\user\\Documents"),
                ("This PC", "This PC"),
                ("Network", "Network"),
            ],
        };

        let mut out = Vec::new();
        for (label, path) in roots {
            self.push_nav_tree_node(label, path, 0, edition_id, &mut out);
        }
        out
    }

    fn push_nav_tree_node(
        &self,
        label: &str,
        path: &str,
        depth: usize,
        edition_id: u32,
        out: &mut Vec<NavTreeNode>,
    ) {
        let children = explorer_tree_children(path, edition_id);
        let has_children = !children.is_empty();
        let expanded = has_children && self.is_tree_node_expanded(path);
        out.push(NavTreeNode {
            label: label.to_string(),
            path: normalize_explorer_path(path),
            depth,
            has_children,
            expanded,
        });
        if expanded && depth < 4 {
            for (child_label, child_path) in children {
                self.push_nav_tree_node(&child_label, &child_path, depth + 1, edition_id, out);
            }
        }
    }
}

/// Interactive hit-test rectangles returned alongside the rendered RGBA32 frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerHitZones {
    pub back_btn: Option<Rect>,
    pub forward_btn: Option<Rect>,
    pub up_btn: Option<Rect>,
    pub address_bar: Rect,
    pub search_box: Option<Rect>,
    pub nav_rects: Vec<(usize, Rect)>,
    pub item_rects: Vec<(usize, Rect)>,
    pub command_btns: Vec<(String, Rect)>,
    pub column_header_rects: Vec<(usize, Rect)>,
    /// 6px-wide hit zones centered on the 3 column divider lines between the 4 columns.
    pub col_divider_rects: [ExplorerRect; 3],
    /// Expand/collapse caret (`>` / `v`) rects in the left Navigation Pane:
    /// `(node_index, node_path, rect)`.
    pub nav_caret_rects: Vec<(usize, String, Rect)>,
    /// 16x16 icon rects in the left Navigation Pane:
    /// `(node_index, node_path, rect)`.
    pub nav_icon_rects: Vec<(usize, String, Rect)>,
    /// Full path mapping for each rendered Navigation Pane row:
    /// `(node_index, node_path, rect)`.
    pub nav_node_paths: Vec<(usize, String, Rect)>,
    /// Address bar breadcrumb segment rects: `(segment_index, target_path, rect)`.
    pub breadcrumb_segment_rects: Vec<(usize, String, Rect)>,
    /// Address bar breadcrumb chevron (`>`) rects: `(segment_index, rect)`.
    pub breadcrumb_chevron_rects: Vec<(usize, Rect)>,
    /// Floating sibling-folder dropdown item rects: `(target_path, rect)`.
    pub breadcrumb_dropdown_rects: Vec<(String, Rect)>,
    /// Toggle button for the left Navigation Pane.
    pub nav_pane_toggle_btn: Option<Rect>,
    /// Toggle button for the Details Pane.
    pub details_pane_toggle_btn: Option<Rect>,
    /// Toggle button for the Preview Pane.
    pub preview_pane_toggle_btn: Option<Rect>,
    /// Rendered Navigation Pane bounding rect when visible.
    pub nav_pane_rect: Option<Rect>,
    /// Rendered Details Pane bounding rect when visible.
    pub details_pane_rect: Option<Rect>,
    /// Rendered Preview Pane bounding rect when visible.
    pub preview_pane_rect: Option<Rect>,
    /// Collapsible group header rects in grouped views (`"Folders"`, `"Devices and drives"`).
    pub group_header_rects: Vec<(String, Rect)>,
    /// `This PC` / `My Computer` folder and drive tile rects: `(item_index, target_path, rect)`.
    pub this_pc_tile_rects: Vec<(usize, String, Rect)>,
}

impl Default for ExplorerHitZones {
    fn default() -> Self {
        Self {
            back_btn: None,
            forward_btn: None,
            up_btn: None,
            address_bar: Rect::new(0, 0, 0, 0),
            search_box: None,
            nav_rects: Vec::new(),
            item_rects: Vec::new(),
            command_btns: Vec::new(),
            column_header_rects: Vec::new(),
            col_divider_rects: [Rect::new(0, 0, 0, 0); 3],
            nav_caret_rects: Vec::new(),
            nav_icon_rects: Vec::new(),
            nav_node_paths: Vec::new(),
            breadcrumb_segment_rects: Vec::new(),
            breadcrumb_chevron_rects: Vec::new(),
            breadcrumb_dropdown_rects: Vec::new(),
            nav_pane_toggle_btn: None,
            details_pane_toggle_btn: None,
            preview_pane_toggle_btn: None,
            nav_pane_rect: None,
            details_pane_rect: None,
            preview_pane_rect: None,
            group_header_rects: Vec::new(),
            this_pc_tile_rects: Vec::new(),
        }
    }
}

/// Hit-tests `(x, y)` against the 3 column divider hit zones, returning the
/// divider index (`0`, `1`, or `2`) if the cursor is over a resizable column divider.
pub fn hit_col_divider(zones: &ExplorerHitZones, x: i32, y: i32) -> Option<usize> {
    for (idx, r) in zones.col_divider_rects.iter().enumerate() {
        if !r.is_empty() && r.contains_point(x, y) {
            return Some(idx);
        }
    }
    None
}

/// Resolves 4 column widths to fit `list_w` pixels exactly.
fn resolve_column_widths(custom: [i32; 4], list_w: i32) -> [i32; 4] {
    if list_w <= 0 {
        return [0, 0, 0, 0];
    }
    let min_w = EXPLORER_MIN_COL_WIDTH;
    let custom_sum: i32 = custom.iter().copied().filter(|&w| w > 0).sum();
    let mut widths = if custom_sum <= 0 {
        let w0 = (list_w * 42) / 100;
        let w1 = (list_w * 22) / 100;
        let w2 = (list_w * 20) / 100;
        let w3 = list_w - w0 - w1 - w2;
        [w0, w1, w2, w3]
    } else if custom.iter().all(|&w| w > 0) && custom_sum == list_w {
        custom
    } else {
        let w0 = ((custom[0].max(1) as i64) * (list_w as i64) / (custom_sum as i64)) as i32;
        let w1 = ((custom[1].max(1) as i64) * (list_w as i64) / (custom_sum as i64)) as i32;
        let w2 = ((custom[2].max(1) as i64) * (list_w as i64) / (custom_sum as i64)) as i32;
        let w3 = list_w - w0 - w1 - w2;
        [w0, w1, w2, w3]
    };

    if list_w >= min_w * 4 {
        let mut deficit = 0;
        for w in &mut widths {
            if *w < min_w {
                deficit += min_w - *w;
                *w = min_w;
            }
        }
        // Borrow any deficit from the widest columns first so sum == list_w.
        while deficit > 0 {
            let mut widest_idx = None;
            let mut widest_val = min_w;
            for (i, &w) in widths.iter().enumerate() {
                if w > widest_val {
                    widest_val = w;
                    widest_idx = Some(i);
                }
            }
            let Some(idx) = widest_idx else {
                break;
            };
            let take = deficit.min(widths[idx] - min_w);
            widths[idx] -= take;
            deficit -= take;
        }
        let sum: i32 = widths.iter().sum();
        if sum != list_w {
            widths[0] += list_w - sum;
        }
    } else {
        for w in &mut widths {
            *w = (*w).max(0);
        }
        let sum: i32 = widths.iter().sum();
        if sum != list_w {
            widths[3] = (widths[3] + (list_w - sum)).max(0);
        }
    }
    widths
}

#[inline]
fn starts_with_ignore_ascii_case(s: &str, prefix: &str) -> bool {
    let sb = s.as_bytes();
    let pb = prefix.as_bytes();
    sb.len() >= pb.len() && sb[..pb.len()].eq_ignore_ascii_case(pb)
}

#[inline]
fn ends_with_ignore_ascii_case(s: &str, suffix: &str) -> bool {
    let sb = s.as_bytes();
    let pb = suffix.as_bytes();
    sb.len() >= pb.len() && sb[sb.len() - pb.len()..].eq_ignore_ascii_case(pb)
}

#[inline]
fn contains_ignore_ascii_case(haystack: &str, needle: &str) -> bool {
    let hb = haystack.as_bytes();
    let nb = needle.as_bytes();
    if nb.is_empty() {
        return true;
    }
    if hb.len() < nb.len() {
        return false;
    }
    hb.windows(nb.len()).any(|w| w.eq_ignore_ascii_case(nb))
}

#[inline]
fn trim_explorer_path_slice(path: &str) -> &str {
    let mut s = path.trim();
    while s.len() > 3 && (s.ends_with('\\') || s.ends_with('/')) {
        s = &s[..s.len() - 1];
    }
    s
}

/// Classifies a Navigation Pane node `(label, path)` into its semantic [`ExplorerIconKind`].
pub fn explorer_icon_kind_for_nav(label: &str, path: &str) -> ExplorerIconKind {
    let p = trim_explorer_path_slice(path);
    let l = label.trim();
    if p.eq_ignore_ascii_case("quick access")
        || p.eq_ignore_ascii_case("favorites")
        || p.eq_ignore_ascii_case("home")
        || l.eq_ignore_ascii_case("quick access")
        || l.eq_ignore_ascii_case("favorites")
        || l.eq_ignore_ascii_case("home")
    {
        return ExplorerIconKind::QuickAccess;
    }
    if p.eq_ignore_ascii_case("network")
        || l.eq_ignore_ascii_case("network")
        || l.eq_ignore_ascii_case("my network places")
    {
        return ExplorerIconKind::Network;
    }
    if starts_with_ignore_ascii_case(p, "network\\")
        || starts_with_ignore_ascii_case(p, "network/")
        || p.eq_ignore_ascii_case("vibeos-pc")
        || p.eq_ignore_ascii_case("workgroup")
        || p.eq_ignore_ascii_case("devbox")
        || l.eq_ignore_ascii_case("vibeos-pc")
        || l.eq_ignore_ascii_case("workgroup")
        || l.eq_ignore_ascii_case("devbox")
    {
        return ExplorerIconKind::NetworkPc;
    }
    if p.eq_ignore_ascii_case("this pc")
        || p.eq_ignore_ascii_case("my computer")
        || p.eq_ignore_ascii_case("computer")
        || l.eq_ignore_ascii_case("this pc")
        || l.eq_ignore_ascii_case("my computer")
        || l.eq_ignore_ascii_case("computer")
    {
        return ExplorerIconKind::ThisPc;
    }
    if p.eq_ignore_ascii_case("recycle bin") || l.eq_ignore_ascii_case("recycle bin") {
        return ExplorerIconKind::RecycleBin;
    }
    if p.eq_ignore_ascii_case("desktop")
        || ends_with_ignore_ascii_case(p, "\\desktop")
        || ends_with_ignore_ascii_case(p, "/desktop")
        || l.eq_ignore_ascii_case("desktop")
    {
        return ExplorerIconKind::Desktop;
    }
    if p.eq_ignore_ascii_case("documents")
        || p.eq_ignore_ascii_case("my documents")
        || ends_with_ignore_ascii_case(p, "\\documents")
        || ends_with_ignore_ascii_case(p, "/documents")
        || l.eq_ignore_ascii_case("documents")
        || l.eq_ignore_ascii_case("my documents")
        || l.eq_ignore_ascii_case("libraries")
        || l.eq_ignore_ascii_case("onedrive")
    {
        return ExplorerIconKind::Documents;
    }
    if p.eq_ignore_ascii_case("downloads")
        || ends_with_ignore_ascii_case(p, "\\downloads")
        || ends_with_ignore_ascii_case(p, "/downloads")
        || l.eq_ignore_ascii_case("downloads")
    {
        return ExplorerIconKind::Downloads;
    }
    if p.eq_ignore_ascii_case("music")
        || ends_with_ignore_ascii_case(p, "\\music")
        || ends_with_ignore_ascii_case(p, "/music")
        || l.eq_ignore_ascii_case("music")
    {
        return ExplorerIconKind::Music;
    }
    if p.eq_ignore_ascii_case("pictures")
        || ends_with_ignore_ascii_case(p, "\\pictures")
        || ends_with_ignore_ascii_case(p, "/pictures")
        || l.eq_ignore_ascii_case("pictures")
        || l.eq_ignore_ascii_case("gallery")
    {
        return ExplorerIconKind::Pictures;
    }
    if p.eq_ignore_ascii_case("videos")
        || ends_with_ignore_ascii_case(p, "\\videos")
        || ends_with_ignore_ascii_case(p, "/videos")
        || l.eq_ignore_ascii_case("videos")
    {
        return ExplorerIconKind::Videos;
    }
    let pb = p.as_bytes();
    if (pb.len() == 3
        && pb[0].is_ascii_alphabetic()
        && pb[1] == b':'
        && (pb[2] == b'\\' || pb[2] == b'/'))
        || (pb.len() == 2 && pb[0].is_ascii_alphabetic() && pb[1] == b':')
        || p.eq_ignore_ascii_case("local disk (c:)")
        || starts_with_ignore_ascii_case(l, "local disk")
    {
        return ExplorerIconKind::HardDrive;
    }
    ExplorerIconKind::Folder
}

/// Classifies a file or folder list row [`ExplorerItem`] into its semantic [`ExplorerIconKind`].
pub fn explorer_icon_kind_for_item(item: &ExplorerItem) -> ExplorerIconKind {
    let name = item.name.as_str();
    let item_type = item.item_type.as_str();
    if item.is_dir {
        if contains_ignore_ascii_case(item_type, "local disk")
            || starts_with_ignore_ascii_case(name, "local disk")
            || starts_with_ignore_ascii_case(name, "data (")
        {
            return ExplorerIconKind::HardDrive;
        }
        if contains_ignore_ascii_case(item_type, "network")
            || contains_ignore_ascii_case(item_type, "workgroup")
            || name.eq_ignore_ascii_case("vibeos-pc")
            || name.eq_ignore_ascii_case("workgroup")
            || name.eq_ignore_ascii_case("devbox")
        {
            return ExplorerIconKind::NetworkPc;
        }
        if name.eq_ignore_ascii_case("desktop") {
            return ExplorerIconKind::Desktop;
        }
        if name.eq_ignore_ascii_case("documents") || name.eq_ignore_ascii_case("my documents") {
            return ExplorerIconKind::Documents;
        }
        if name.eq_ignore_ascii_case("downloads") {
            return ExplorerIconKind::Downloads;
        }
        if name.eq_ignore_ascii_case("music") {
            return ExplorerIconKind::Music;
        }
        if name.eq_ignore_ascii_case("pictures")
            || name.eq_ignore_ascii_case("screenshots")
            || name.eq_ignore_ascii_case("wallpapers")
        {
            return ExplorerIconKind::Pictures;
        }
        if name.eq_ignore_ascii_case("videos") || name.eq_ignore_ascii_case("captures") {
            return ExplorerIconKind::Videos;
        }
        if name.eq_ignore_ascii_case("this pc") || name.eq_ignore_ascii_case("my computer") {
            return ExplorerIconKind::ThisPc;
        }
        if name.eq_ignore_ascii_case("network") {
            return ExplorerIconKind::Network;
        }
        if name.eq_ignore_ascii_case("recycle bin") {
            return ExplorerIconKind::RecycleBin;
        }
        return ExplorerIconKind::Folder;
    }

    if ends_with_ignore_ascii_case(name, ".exe")
        || ends_with_ignore_ascii_case(name, ".msi")
        || ends_with_ignore_ascii_case(name, ".bat")
        || ends_with_ignore_ascii_case(name, ".cmd")
        || ends_with_ignore_ascii_case(name, ".com")
        || ends_with_ignore_ascii_case(name, ".lnk")
        || contains_ignore_ascii_case(item_type, "application")
        || contains_ignore_ascii_case(item_type, "installer")
    {
        return ExplorerIconKind::Executable;
    }
    if ends_with_ignore_ascii_case(name, ".png")
        || ends_with_ignore_ascii_case(name, ".bmp")
        || ends_with_ignore_ascii_case(name, ".jpg")
        || ends_with_ignore_ascii_case(name, ".jpeg")
        || ends_with_ignore_ascii_case(name, ".gif")
        || ends_with_ignore_ascii_case(name, ".ico")
        || ends_with_ignore_ascii_case(name, ".webp")
        || contains_ignore_ascii_case(item_type, "image")
        || contains_ignore_ascii_case(item_type, "bitmap")
        || contains_ignore_ascii_case(item_type, "png")
    {
        return ExplorerIconKind::ImageFile;
    }
    if ends_with_ignore_ascii_case(name, ".zip")
        || ends_with_ignore_ascii_case(name, ".rar")
        || ends_with_ignore_ascii_case(name, ".7z")
        || ends_with_ignore_ascii_case(name, ".tar")
        || ends_with_ignore_ascii_case(name, ".gz")
        || ends_with_ignore_ascii_case(name, ".asar")
        || ends_with_ignore_ascii_case(name, ".iso")
        || ends_with_ignore_ascii_case(name, ".cab")
        || contains_ignore_ascii_case(item_type, "compressed")
        || contains_ignore_ascii_case(item_type, "archive")
    {
        return ExplorerIconKind::ArchiveFile;
    }
    ExplorerIconKind::TextFile
}

/// Hit-tests `(x, y)` against `zones` in proper visual z-order (popups and
/// carets before their containing rows or bars).
pub fn hit_test_explorer(zones: &ExplorerHitZones, x: i32, y: i32) -> Option<ExplorerHitZone> {
    for (path, r) in &zones.breadcrumb_dropdown_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::BreadcrumbDropdownItem { path: path.clone() });
        }
    }
    if zones.back_btn.is_some_and(|r| r.contains_point(x, y)) {
        return Some(ExplorerHitZone::BackButton);
    }
    if zones.forward_btn.is_some_and(|r| r.contains_point(x, y)) {
        return Some(ExplorerHitZone::ForwardButton);
    }
    if zones.up_btn.is_some_and(|r| r.contains_point(x, y)) {
        return Some(ExplorerHitZone::UpButton);
    }
    if zones.nav_pane_toggle_btn.is_some_and(|r| r.contains_point(x, y)) {
        return Some(ExplorerHitZone::ToggleNavPane);
    }
    if zones.details_pane_toggle_btn.is_some_and(|r| r.contains_point(x, y)) {
        return Some(ExplorerHitZone::ToggleDetailsPane);
    }
    if zones.preview_pane_toggle_btn.is_some_and(|r| r.contains_point(x, y)) {
        return Some(ExplorerHitZone::TogglePreviewPane);
    }
    for &(index, r) in &zones.breadcrumb_chevron_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::BreadcrumbChevron { index });
        }
    }
    for (index, path, r) in &zones.breadcrumb_segment_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::BreadcrumbSegment {
                index: *index,
                path: path.clone(),
            });
        }
    }
    if zones.address_bar.contains_point(x, y) {
        return Some(ExplorerHitZone::AddressBar);
    }
    if zones.search_box.is_some_and(|r| r.contains_point(x, y)) {
        return Some(ExplorerHitZone::SearchBox);
    }
    for (index, path, r) in &zones.nav_caret_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::NavCaret {
                index: *index,
                path: path.clone(),
            });
        }
    }
    for (index, path, r) in &zones.nav_node_paths {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::NavItem {
                index: *index,
                path: path.clone(),
            });
        }
    }
    for &(index, r) in &zones.nav_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::NavItem {
                index,
                path: String::new(),
            });
        }
    }
    for &(col, r) in &zones.column_header_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::ColumnHeader { col });
        }
    }
    for (name, r) in &zones.group_header_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::GroupHeader { name: name.clone() });
        }
    }
    for (index, path, r) in &zones.this_pc_tile_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::ThisPcTile {
                index: *index,
                path: path.clone(),
            });
        }
    }
    for &(index, r) in &zones.item_rects {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::FileRow { index });
        }
    }
    for (label, r) in &zones.command_btns {
        if r.contains_point(x, y) {
            return Some(ExplorerHitZone::CommandButton {
                label: label.clone(),
            });
        }
    }
    None
}

/// Applies an [`ExplorerHitZone`] interaction to `nav`. Returns `true` if state changed.
pub fn apply_explorer_hit(nav: &mut ExplorerNavState, hit: &ExplorerHitZone) -> bool {
    match hit {
        ExplorerHitZone::BackButton => nav.go_back(),
        ExplorerHitZone::ForwardButton => nav.go_forward(),
        ExplorerHitZone::UpButton => nav.go_up(),
        ExplorerHitZone::BreadcrumbSegment { path, .. }
        | ExplorerHitZone::BreadcrumbDropdownItem { path } => nav.navigate_to(path),
        ExplorerHitZone::BreadcrumbChevron { index } => {
            nav.toggle_breadcrumb_dropdown(*index);
            true
        }
        ExplorerHitZone::NavCaret { path, .. } => {
            nav.toggle_tree_node(path);
            true
        }
        ExplorerHitZone::NavItem { path, .. } if !path.is_empty() => nav.navigate_to(path),
        ExplorerHitZone::GroupHeader { name } => {
            nav.toggle_group(name);
            true
        }
        ExplorerHitZone::ThisPcTile { path, .. } if !path.is_empty() => nav.navigate_to(path),
        ExplorerHitZone::ColumnHeader { col } => {
            if nav.sort_col == *col {
                nav.sort_asc = !nav.sort_asc;
                nav.sort_overridden = true;
            } else {
                nav.sort_col = *col;
                nav.sort_asc = true;
                nav.sort_overridden = true;
            }
            true
        }
        ExplorerHitZone::CommandButton { label } => {
            let lbl = label.trim();
            if lbl.eq_ignore_ascii_case("+ new")
                || lbl.eq_ignore_ascii_case("new")
                || lbl.eq_ignore_ascii_case("new folder")
                || lbl.eq_ignore_ascii_case("make a new folder")
            {
                nav.create_new_folder();
                true
            } else if lbl.eq_ignore_ascii_case("cut") {
                nav.clipboard_cut()
            } else if lbl.eq_ignore_ascii_case("copy") {
                nav.clipboard_copy()
            } else if lbl.eq_ignore_ascii_case("paste") {
                nav.clipboard_paste().is_some()
            } else if lbl.eq_ignore_ascii_case("delete") {
                nav.delete_selected().is_some()
            } else if lbl.eq_ignore_ascii_case("restore")
                || lbl.eq_ignore_ascii_case("restore item")
                || lbl.eq_ignore_ascii_case("restore the selected items")
            {
                nav.restore_selected().is_some()
            } else if lbl.eq_ignore_ascii_case("restore all")
                || lbl.eq_ignore_ascii_case("restore all items")
            {
                nav.restore_all_recycle_bin() > 0
            } else if lbl.eq_ignore_ascii_case("empty recycle bin") {
                nav.empty_recycle_bin() > 0
            } else if lbl.eq_ignore_ascii_case("rename") {
                nav.begin_inline_rename()
            } else if lbl.eq_ignore_ascii_case("properties") {
                nav.open_properties().is_some()
            } else if lbl.eq_ignore_ascii_case("sort") {
                nav.cycle_sort();
                true
            } else if lbl.eq_ignore_ascii_case("view") || lbl.eq_ignore_ascii_case("views") {
                nav.cycle_view_mode();
                true
            } else if lbl.eq_ignore_ascii_case("view_details") {
                nav.view_mode = ExplorerViewMode::Details;
                true
            } else if lbl.eq_ignore_ascii_case("view_large_icons") {
                nav.view_mode = ExplorerViewMode::LargeIcons;
                true
            } else if lbl.eq_ignore_ascii_case("folders") {
                nav.toggle_nav_pane();
                true
            } else if lbl.eq_ignore_ascii_case("a:") || lbl.eq_ignore_ascii_case("c:") {
                let drive = format!("{}\\", lbl.to_ascii_uppercase());
                nav.navigate_to(&drive)
            } else {
                false
            }
        }
        ExplorerHitZone::ToggleNavPane => {
            nav.toggle_nav_pane();
            true
        }
        ExplorerHitZone::ToggleDetailsPane => {
            nav.toggle_details_pane();
            true
        }
        ExplorerHitZone::AddressBar => nav.begin_address_edit(),
        ExplorerHitZone::FileRow { index } => {
            let names = nav.entry_names_in_dir(&nav.current_dir_key());
            if let Some(name) = names.get(*index).cloned() {
                nav.select_item(&name);
                true
            } else {
                false
            }
        }
        ExplorerHitZone::TogglePreviewPane => {
            nav.toggle_preview_pane();
            true
        }
        _ => false,
    }
}

#[inline]
fn is_this_pc_path(path: &str) -> bool {
    let norm = trim_explorer_path_slice(path);
    norm.eq_ignore_ascii_case("This PC")
        || norm.eq_ignore_ascii_case("Computer")
        || norm.eq_ignore_ascii_case("My Computer")
}

/// Returns whether `path` refers to the virtual Recycle Bin shell folder.
#[inline]
pub fn is_recycle_bin_path(path: &str) -> bool {
    let norm = trim_explorer_path_slice(path);
    norm.eq_ignore_ascii_case("Recycle Bin")
        || norm.eq_ignore_ascii_case("C:\\$Recycle.Bin")
        || norm.eq_ignore_ascii_case("$Recycle.Bin")
}

fn join_explorer_path(dir: &str, name: &str) -> String {
    let norm = normalize_explorer_path(dir);
    if norm.is_empty() {
        return name.to_string();
    }
    if norm.ends_with('\\') {
        format!("{norm}{name}")
    } else {
        format!("{norm}\\{name}")
    }
}

fn split_explorer_parent_and_name(full_path: &str) -> (String, String) {
    let norm = normalize_explorer_path(full_path);
    if let Some(pos) = norm.rfind('\\') {
        let parent = if pos <= 2 {
            format!("{}\\", &norm[..pos])
        } else {
            norm[..pos].to_string()
        };
        let name = norm[pos + 1..].to_string();
        (parent, name)
    } else {
        (String::new(), norm)
    }
}

#[inline]
fn is_modern_edition_id(edition_id: u32) -> bool {
    matches!(edition_id, 10 | 11 | 0x0a00 | 0x0b00)
}

fn is_win81_edition_id(edition_id: u32) -> bool {
    matches!(edition_id, 9 | 81 | 0x0602 | 0x0603)
}

/// Normalizes a Windows Explorer path (slash normalization, drive root preservation,
/// and trimming of trailing backslashes on subfolders).
pub fn normalize_explorer_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let replaced = trimmed.replace('/', "\\");
    let mut collapsed = String::with_capacity(replaced.len());
    let mut prev_slash = false;
    for ch in replaced.chars() {
        if ch == '\\' {
            if !prev_slash {
                collapsed.push('\\');
            }
            prev_slash = true;
        } else {
            collapsed.push(ch);
            prev_slash = false;
        }
    }
    let bytes = collapsed.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return format!("{}:\\", (bytes[0] as char).to_ascii_uppercase());
    }
    if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\' {
        return format!("{}:\\", (bytes[0] as char).to_ascii_uppercase());
    }
    let trimmed_end = collapsed.trim_end_matches('\\');
    if trimmed_end.len() >= 2 && trimmed_end.as_bytes()[1] == b':' {
        let mut chars = trimmed_end.chars();
        if let Some(drive) = chars.next() {
            return format!("{}{}", drive.to_ascii_uppercase(), chars.as_str());
        }
    }
    trimmed_end.to_string()
}

/// Returns the parent folder path for `path`, or `None` at the top-level shell root.
pub fn parent_explorer_path(path: &str) -> Option<String> {
    let norm = normalize_explorer_path(path);
    if norm.is_empty() {
        return None;
    }
    let lower = norm.to_ascii_lowercase();
    match lower.as_str() {
        "desktop" | "quick access" | "favorites" | "home" | "network" => return None,
        "this pc" | "my computer" | "computer" | "recycle bin" | "$recycle.bin"
        | "c:\\$recycle.bin" => return Some("Desktop".to_string()),
        "documents" | "my documents" | "downloads" | "pictures" | "music" | "videos" => {
            return Some("This PC".to_string());
        }
        "local disk (c:)" => return Some("This PC".to_string()),
        "vibeos-pc" | "workgroup" | "devbox" => return Some("Network".to_string()),
        _ => {}
    }
    let bytes = norm.as_bytes();
    if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\' {
        return Some("This PC".to_string());
    }
    if let Some(pos) = norm.rfind('\\') {
        if pos <= 2 {
            return Some(format!("{}\\", &norm[..pos]));
        }
        return Some(norm[..pos].to_string());
    }
    Some("This PC".to_string())
}

fn dir_item(name: &str, date: &str) -> ExplorerItem {
    ExplorerItem {
        name: name.to_string(),
        is_dir: true,
        date_modified: date.to_string(),
        item_type: "File folder".to_string(),
        size_label: String::new(),
        selected: false,
    }
}

fn file_item(name: &str, date: &str, item_type: &str, size: &str) -> ExplorerItem {
    ExplorerItem {
        name: name.to_string(),
        is_dir: false,
        date_modified: date.to_string(),
        item_type: item_type.to_string(),
        size_label: size.to_string(),
        selected: false,
    }
}

fn program_files_subfolder_entries(sub: &str, edition_id: u32) -> Option<Vec<ExplorerItem>> {
    let d = "12/14/2026 04:15 AM";
    let entries = match sub {
        "common files" => vec![
            dir_item("Microsoft Shared", d),
            dir_item("Services", d),
            dir_item("System", d),
        ],
        "common files\\microsoft shared" => vec![
            dir_item("Ink", d),
            dir_item("TextConv", d),
            file_item("MSINFO32.EXE", d, "Application", "384 KB"),
        ],
        "internet explorer" => vec![
            dir_item("SIGNUP", d),
            file_item("iexplore.exe", d, "Application", "822 KB"),
            file_item("iedvtool.dll", d, "Application extension", "1.4 MB"),
            file_item("ieproxy.dll", d, "Application extension", "296 KB"),
        ],
        "microsoft edge" => vec![
            dir_item("Application", d),
            file_item("msedge_proxy.exe", d, "Application", "1.1 MB"),
        ],
        "microsoft edge\\application" => vec![
            file_item("msedge.exe", d, "Application", "3.9 MB"),
            file_item("msedge.dll", d, "Application extension", "184 MB"),
            file_item("msedge_elf.dll", d, "Application extension", "1.2 MB"),
        ],
        "windows nt" => vec![
            dir_item("Accessories", d),
            dir_item("Pinball", d),
            dir_item("TableTextService", d),
        ],
        "windows nt\\accessories" => vec![
            file_item("wordpad.exe", d, "Application", "212 KB"),
            file_item("mswrd8.wpc", d, "WPC File", "424 KB"),
            file_item("WordpadFilter.dll", d, "Application extension", "118 KB"),
        ],
        "windows nt\\pinball" => vec![
            file_item("pinball.exe", d, "Application", "276 KB"),
            file_item("PINBALL.DAT", d, "DAT File", "3.1 MB"),
            file_item("SOUND1.WAV", d, "Wave Sound", "48 KB"),
            file_item("TABLE.BMP", d, "Bitmap Image", "384 KB"),
        ],
        "windows media player" => vec![
            dir_item("Skins", d),
            file_item("wmplayer.exe", d, "Application", "164 KB"),
            file_item("wmpnssci.dll", d, "Application extension", "218 KB"),
            file_item("setup_wm.exe", d, "Application", "1.6 MB"),
        ],
        "windows photo viewer" => vec![
            file_item("PhotoViewer.dll", d, "Application extension", "1.8 MB"),
            file_item("ImagingDevices.exe", d, "Application", "92 KB"),
            file_item("ImagingEngine.dll", d, "Application extension", "640 KB"),
        ],
        "movie maker" => vec![
            dir_item("Shared", d),
            file_item("moviemk.exe", d, "Application", "3.6 MB"),
            file_item("WMM2FXA.dll", d, "Application extension", "328 KB"),
            file_item("WMM2RES.dll", d, "Application extension", "2.4 MB"),
        ],
        "outlook express" => vec![
            file_item("msimn.exe", d, "Application", "58 KB"),
            file_item("msoe.dll", d, "Application extension", "1.3 MB"),
            file_item("wab.exe", d, "Application", "46 KB"),
            file_item("oeimport.dll", d, "Application extension", "168 KB"),
        ],
        "notepad++" => vec![
            dir_item("plugins", d),
            dir_item("themes", d),
            file_item("notepad++.exe", d, "Application", "6.8 MB"),
            file_item("SciLexer.dll", d, "Application extension", "1.5 MB"),
            file_item("readme.txt", d, "Text Document", "8 KB"),
            file_item("change.log", d, "LOG File", "42 KB"),
        ],
        "dev-cpp" => vec![
            dir_item("MinGW64", d),
            dir_item("Templates", d),
            dir_item("Lang", d),
            file_item("devcpp.exe", d, "Application", "14.2 MB"),
            file_item("COPYING.txt", d, "Text Document", "18 KB"),
        ],
        "ida free" => vec![
            dir_item("cfg", d),
            dir_item("loaders", d),
            dir_item("plugins", d),
            file_item("ida64.exe", d, "Application", "18.4 MB"),
            file_item("ida.dll", d, "Application extension", "9.2 MB"),
            file_item("license.txt", d, "Text Document", "12 KB"),
        ],
        "winrar" => vec![
            file_item("WinRAR.exe", d, "Application", "4.1 MB"),
            file_item("Rar.exe", d, "Application", "712 KB"),
            file_item("UnRAR.exe", d, "Application", "468 KB"),
            file_item("Default.SFX", d, "SFX Module", "244 KB"),
            file_item("ReadMe.txt", d, "Text Document", "6 KB"),
        ],
        "everything" => vec![
            file_item("Everything.exe", d, "Application", "2.3 MB"),
            file_item("Everything.ini", d, "Configuration settings", "14 KB"),
            file_item("Everything.lng", d, "LNG File", "1.1 MB"),
        ],
        "foxit software" => vec![
            dir_item("Foxit PDF Reader", d),
            file_item("FoxitReader.exe", d, "Application", "42.6 MB"),
            file_item("readme.txt", d, "Text Document", "5 KB"),
        ],
        "foxit software\\foxit pdf reader" => vec![
            file_item("FoxitReader.exe", d, "Application", "42.6 MB"),
            file_item("fpdfcjk.bin", d, "BIN File", "1.8 MB"),
        ],
        "audacity" => vec![
            dir_item("Plug-Ins", d),
            dir_item("Modules", d),
            file_item("audacity.exe", d, "Application", "16.8 MB"),
            file_item("LICENSE.txt", d, "Text Document", "35 KB"),
        ],
        "blender foundation" => vec![
            dir_item("Blender 4.2", d),
            file_item("blender.exe", d, "Application", "168 MB"),
            file_item("readme.html", d, "HTML Document", "11 KB"),
        ],
        "blender foundation\\blender 4.2" => vec![
            file_item("blender.exe", d, "Application", "168 MB"),
            file_item("blender-launcher.exe", d, "Application", "1.4 MB"),
            file_item("python311.dll", d, "Application extension", "5.8 MB"),
        ],
        "inkscape" => vec![
            dir_item("bin", d),
            dir_item("share", d),
            file_item("inkscape.exe", d, "Application", "24.5 MB"),
            file_item("COPYING.txt", d, "Text Document", "18 KB"),
        ],
        "microsoft vs code" => vec![
            dir_item("bin", d),
            dir_item("resources", d),
            file_item("Code.exe", d, "Application", "158 MB"),
            file_item("LICENSES.chromium.html", d, "HTML Document", "8.4 MB"),
        ],
        "claude" => vec![
            dir_item("resources", d),
            file_item("Claude.exe", d, "Application", "142 MB"),
            file_item("app.asar", d, "ASAR Archive", "64 MB"),
            file_item("squirrel.exe", d, "Application", "2.1 MB"),
        ],
        "cursor" => vec![
            dir_item("bin", d),
            dir_item("resources", d),
            file_item("Cursor.exe", d, "Application", "164 MB"),
            file_item("LICENSE.txt", d, "Text Document", "12 KB"),
        ],
        "vesktop" => vec![
            dir_item("resources", d),
            file_item("Vesktop.exe", d, "Application", "134 MB"),
            file_item("chrome_100_percent.pak", d, "PAK File", "184 KB"),
            file_item("LICENSE.txt", d, "Text Document", "35 KB"),
        ],
        "prism launcher" => vec![
            dir_item("jars", d),
            file_item("prismlauncher.exe", d, "Application", "19.2 MB"),
            file_item("Qt6Core.dll", d, "Application extension", "6.4 MB"),
            file_item("README.md", d, "MD File", "9 KB"),
        ],
        _ => {
            let _ = edition_id;
            return None;
        }
    };
    Some(entries)
}

/// Returns the authentic virtual filesystem entries for `path` under `edition_id`.
///
/// Covers `C:\Program Files`, `C:\Program Files (x86)`, all installed built-in
/// and third-party application subfolders, `C:\Windows`, `C:\Windows\System32`,
/// `C:\Users\Darcy Reed`, `Desktop`, `Documents`, `Downloads`, and `This PC`.
pub fn explorer_entries_for_path(path: &str, edition_id: u32) -> Vec<ExplorerItem> {
    let norm = normalize_explorer_path(path);
    let lower = norm.to_ascii_lowercase();
    let d = "12/14/2026 04:15 AM";
    let modern = is_modern_edition_id(edition_id);

    if let Some(sub) = lower.strip_prefix("c:\\program files\\") {
        if let Some(items) = program_files_subfolder_entries(sub, edition_id) {
            return items;
        }
    }
    if let Some(sub) = lower.strip_prefix("c:\\program files (x86)\\") {
        if let Some(items) = program_files_subfolder_entries(sub, edition_id) {
            return items;
        }
    }

    match lower.as_str() {
        "this pc" | "my computer" | "computer" => vec![
            dir_item("Desktop", d),
            dir_item("Documents", d),
            dir_item("Downloads", d),
            dir_item("Music", d),
            dir_item("Pictures", d),
            dir_item("Videos", d),
            ExplorerItem {
                name: "Local Disk (C:)".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Local Disk".to_string(),
                size_label: "120 GB".to_string(),
                selected: false,
            },
        ],
        "quick access" | "favorites" | "home" => vec![
            dir_item("Desktop", d),
            dir_item("Downloads", d),
            dir_item("Documents", d),
            dir_item("Pictures", d),
            dir_item("Program Files", d),
            dir_item("Windows", d),
        ],
        "desktop"
        | "c:\\users\\user\\desktop"
        | "c:\\users\\darcy reed\\desktop"
        | "c:\\users\\vida\\desktop" => vec![
            dir_item("Projects", d),
            file_item("vibeOS Notes.txt", d, "Text Document", "4 KB"),
            file_item("Command Prompt.lnk", d, "Shortcut", "2 KB"),
            file_item("ReadMe.md", d, "MD File", "7 KB"),
        ],
        "c:\\" | "local disk (c:)" => vec![
            dir_item("PerfLogs", d),
            dir_item("Program Files", d),
            dir_item("Program Files (x86)", d),
            dir_item("Users", d),
            dir_item("Windows", d),
            file_item("pagefile.sys", d, "System file", "2.0 GB"),
        ],
        "c:\\program files" | "program files" => {
            let browser_folder = if modern {
                "Microsoft Edge"
            } else {
                "Internet Explorer"
            };
            vec![
                dir_item("Audacity", d),
                dir_item("Blender Foundation", d),
                dir_item("Claude", d),
                dir_item("Common Files", d),
                dir_item("Cursor", d),
                dir_item("Dev-Cpp", d),
                dir_item("Everything", d),
                dir_item("Foxit Software", d),
                dir_item("IDA Free", d),
                dir_item("Inkscape", d),
                dir_item(browser_folder, d),
                dir_item("Microsoft VS Code", d),
                dir_item("Movie Maker", d),
                dir_item("Notepad++", d),
                dir_item("Outlook Express", d),
                dir_item("Prism Launcher", d),
                dir_item("Vesktop", d),
                dir_item("Windows Media Player", d),
                dir_item("Windows NT", d),
                dir_item("Windows Photo Viewer", d),
                dir_item("WinRAR", d),
            ]
        }
        "c:\\program files (x86)" | "program files (x86)" => {
            let browser_folder = if modern {
                "Microsoft Edge"
            } else {
                "Internet Explorer"
            };
            vec![
                dir_item("Audacity", d),
                dir_item("Common Files", d),
                dir_item("Dev-Cpp", d),
                dir_item("Everything", d),
                dir_item("Foxit Software", d),
                dir_item(browser_folder, d),
                dir_item("Notepad++", d),
                dir_item("Outlook Express", d),
                dir_item("Windows Media Player", d),
                dir_item("Windows NT", d),
                dir_item("Windows Photo Viewer", d),
                dir_item("WinRAR", d),
            ]
        }
        "c:\\windows" | "windows" => vec![
            dir_item("Fonts", d),
            dir_item("INF", d),
            dir_item("Logs", d),
            dir_item("Media", d),
            dir_item("Resources", d),
            dir_item("System32", d),
            dir_item("SysWOW64", d),
            dir_item("Temp", d),
            file_item("explorer.exe", d, "Application", "4.8 MB"),
            file_item("notepad.exe", d, "Application", "212 KB"),
            file_item("regedit.exe", d, "Application", "396 KB"),
            file_item("win.ini", d, "Configuration settings", "1 KB"),
        ],
        "c:\\windows\\system32" => vec![
            dir_item("drivers", d),
            dir_item("en-US", d),
            dir_item("wbem", d),
            file_item("calc.exe", d, "Application", "776 KB"),
            file_item("cmd.exe", d, "Application", "318 KB"),
            file_item("comctl32.dll", d, "Application extension", "2.6 MB"),
            file_item("control.exe", d, "Application", "212 KB"),
            file_item("gdi32.dll", d, "Application extension", "188 KB"),
            file_item("kernel32.dll", d, "Application extension", "782 KB"),
            file_item("mspaint.exe", d, "Application", "1.4 MB"),
            file_item("notepad.exe", d, "Application", "212 KB"),
            file_item("ntdll.dll", d, "Application extension", "2.1 MB"),
            file_item("shell32.dll", d, "Application extension", "8.4 MB"),
            file_item("taskmgr.exe", d, "Application", "3.2 MB"),
            file_item("user32.dll", d, "Application extension", "1.7 MB"),
            file_item("uxtheme.dll", d, "Application extension", "642 KB"),
        ],
        "c:\\windows\\fonts" => vec![
            file_item("consola.ttf", d, "TrueType font file", "468 KB"),
            file_item("segoeui.ttf", d, "TrueType font file", "956 KB"),
            file_item("segoeuib.ttf", d, "TrueType font file", "942 KB"),
            file_item("tahoma.ttf", d, "TrueType font file", "824 KB"),
        ],
        "c:\\windows\\media" => vec![
            file_item("chimes.wav", d, "Wave Sound", "56 KB"),
            file_item("tada.wav", d, "Wave Sound", "168 KB"),
            file_item("Windows Logon.wav", d, "Wave Sound", "640 KB"),
            file_item("Windows Notify.wav", d, "Wave Sound", "112 KB"),
        ],
        "c:\\users" => vec![dir_item("user", d), dir_item("Public", d)],
        "c:\\users\\user" | "c:\\users\\darcy reed" | "c:\\users\\vida" => vec![
            dir_item("AppData", d),
            dir_item("Desktop", d),
            dir_item("Documents", d),
            dir_item("Downloads", d),
            dir_item("Music", d),
            dir_item("Pictures", d),
            dir_item("Videos", d),
        ],
        "c:\\users\\public" => vec![
            dir_item("Documents", d),
            dir_item("Downloads", d),
            dir_item("Music", d),
            dir_item("Pictures", d),
            dir_item("Videos", d),
        ],
        "documents"
        | "my documents"
        | "c:\\users\\user\\documents"
        | "c:\\users\\darcy reed\\documents"
        | "c:\\users\\vida\\documents" => vec![
            dir_item("Notes", d),
            dir_item("Projects", d),
            file_item("budget_2026.xlsx", d, "Microsoft Excel Worksheet", "48 KB"),
            file_item("resume.pdf", d, "PDF Document", "184 KB"),
            file_item("todo.txt", d, "Text Document", "3 KB"),
            file_item("vibeOS_architecture.md", d, "MD File", "22 KB"),
        ],
        "downloads"
        | "c:\\users\\user\\downloads"
        | "c:\\users\\darcy reed\\downloads"
        | "c:\\users\\vida\\downloads" => vec![
            file_item("blender-4.2.0-windows-x64.msi", d, "Windows Installer Package", "332 MB"),
            file_item("ida_free_9.0.exe", d, "Application", "114 MB"),
            file_item("npp.8.7.Installer.x64.exe", d, "Application", "4.6 MB"),
            file_item("vibeos-release.zip", d, "Compressed (zipped) Folder", "42 MB"),
            file_item("VSCodeUserSetup-x64.exe", d, "Application", "96 MB"),
        ],
        "pictures"
        | "c:\\users\\user\\pictures"
        | "c:\\users\\darcy reed\\pictures"
        | "c:\\users\\vida\\pictures" => vec![
            dir_item("Screenshots", d),
            dir_item("Wallpapers", d),
            file_item("bliss.bmp", d, "Bitmap Image", "2.4 MB"),
            file_item("desktop_preview.png", d, "PNG File", "612 KB"),
        ],
        "music"
        | "c:\\users\\user\\music"
        | "c:\\users\\darcy reed\\music"
        | "c:\\users\\vida\\music" => vec![
            dir_item("Playlists", d),
            file_item("sample_track.mp3", d, "MP3 Format Sound", "4.8 MB"),
            file_item("synth_loop.wav", d, "Wave Sound", "1.9 MB"),
        ],
        "videos"
        | "c:\\users\\user\\videos"
        | "c:\\users\\darcy reed\\videos"
        | "c:\\users\\vida\\videos" => vec![
            dir_item("Captures", d),
            file_item("demo_recording.mp4", d, "MP4 File", "28.4 MB"),
        ],
        "network" => vec![
            ExplorerItem {
                name: "VIBEOS-PC".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Network Computer".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "WORKGROUP".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Workgroup".to_string(),
                size_label: String::new(),
                selected: false,
            },
        ],
        "network\\vibeos-pc" | "vibeos-pc" | "\\\\vibeos-pc" => vec![
            ExplorerItem {
                name: "Public".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Network Share".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "Users".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Network Share".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "SharedDocs".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Network Share".to_string(),
                size_label: String::new(),
                selected: false,
            },
        ],
        "network\\workgroup" | "workgroup" => vec![
            ExplorerItem {
                name: "VIBEOS-PC".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Network Computer".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "DEVBOX".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Network Computer".to_string(),
                size_label: String::new(),
                selected: false,
            },
        ],
        "network\\devbox" | "devbox" | "\\\\devbox" => vec![
            ExplorerItem {
                name: "Public".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Network Share".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "src".to_string(),
                is_dir: true,
                date_modified: d.to_string(),
                item_type: "Network Share".to_string(),
                size_label: String::new(),
                selected: false,
            },
        ],
        _ => Vec::new(),
    }
}

/// Returns `(label, full_path)` child folders for a Navigation Pane tree node.
pub fn explorer_tree_children(node_path: &str, edition_id: u32) -> Vec<(String, String)> {
    let norm = normalize_explorer_path(node_path);
    let lower = norm.to_ascii_lowercase();
    match lower.as_str() {
        "quick access" | "favorites" | "home" => vec![
            ("Desktop".to_string(), "Desktop".to_string()),
            ("Downloads".to_string(), "C:\\Users\\user\\Downloads".to_string()),
            ("Documents".to_string(), "C:\\Users\\user\\Documents".to_string()),
            ("Pictures".to_string(), "C:\\Users\\user\\Pictures".to_string()),
        ],
        "this pc" | "my computer" | "computer" => vec![
            ("Desktop".to_string(), "Desktop".to_string()),
            ("Documents".to_string(), "C:\\Users\\user\\Documents".to_string()),
            ("Downloads".to_string(), "C:\\Users\\user\\Downloads".to_string()),
            ("Local Disk (C:)".to_string(), "C:\\".to_string()),
        ],
        "network" => vec![
            ("VIBEOS-PC".to_string(), "Network\\VIBEOS-PC".to_string()),
            ("WORKGROUP".to_string(), "Network\\WORKGROUP".to_string()),
        ],
        "network\\vibeos-pc" => vec![
            ("Public".to_string(), "Network\\VIBEOS-PC\\Public".to_string()),
            ("Users".to_string(), "Network\\VIBEOS-PC\\Users".to_string()),
            ("SharedDocs".to_string(), "Network\\VIBEOS-PC\\SharedDocs".to_string()),
        ],
        "network\\workgroup" => vec![
            ("VIBEOS-PC".to_string(), "Network\\VIBEOS-PC".to_string()),
            ("DEVBOX".to_string(), "Network\\DEVBOX".to_string()),
        ],
        _ => {
            let entries = explorer_entries_for_path(&norm, edition_id);
            entries
                .into_iter()
                .filter(|item| item.is_dir)
                .map(|item| {
                    let child_path = if norm.ends_with('\\') {
                        format!("{norm}{}", item.name)
                    } else if lower == "desktop"
                        || lower == "documents"
                        || lower == "downloads"
                        || lower == "pictures"
                        || lower == "music"
                        || lower == "videos"
                    {
                        format!("C:\\Users\\user\\{norm}\\{}", item.name)
                    } else {
                        format!("{norm}\\{}", item.name)
                    };
                    (item.name, normalize_explorer_path(&child_path))
                })
                .collect()
        }
    }
}

/// Parses a path into `(display_segment, full_target_path)` breadcrumb pairs.
fn breadcrumb_segments_for_path(raw_path: &str) -> Vec<(String, String)> {
    let norm = normalize_explorer_path(raw_path);
    if norm.is_empty() {
        return Vec::new();
    }
    let parts: Vec<&str> = norm.split('\\').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(parts.len());
    let mut accum = String::new();
    for (idx, seg) in parts.iter().enumerate() {
        if idx == 0 {
            if seg.len() == 2 && seg.as_bytes()[1] == b':' {
                accum = format!("{seg}\\");
            } else {
                accum = (*seg).to_string();
            }
        } else if accum.ends_with('\\') {
            accum = format!("{accum}{seg}");
        } else {
            accum = format!("{accum}\\{seg}");
        }
        out.push(((*seg).to_string(), accum.clone()));
    }
    out
}

/// Returns `(label, target_path)` folders shown when clicking the `>` chevron
/// immediately after breadcrumb segment `segment_index`.
pub fn explorer_sibling_folders(
    path: &str,
    segment_index: usize,
    edition_id: u32,
) -> Vec<(String, String)> {
    let segs = breadcrumb_segments_for_path(path);
    let Some((_, seg_path)) = segs.get(segment_index) else {
        return Vec::new();
    };
    explorer_tree_children(seg_path, edition_id)
}

#[inline]
fn cmp_explorer_items(a: &ExplorerItem, b: &ExplorerItem, col: usize, ascending: bool) -> Ordering {
    // Keep folders grouped ahead of files in both ascending and descending sort,
    // matching Windows File Explorer.
    let dir_ord = b.is_dir.cmp(&a.is_dir);
    if dir_ord != Ordering::Equal {
        return dir_ord;
    }
    let primary = match col {
        1 => compare_date_modified(&a.date_modified, &b.date_modified),
        2 => natural_cmp_ignore_case(&a.item_type, &b.item_type),
        3 => parse_size_bytes(&a.size_label).cmp(&parse_size_bytes(&b.size_label)),
        _ => natural_cmp_ignore_case(&a.name, &b.name),
    };
    let directed = if ascending { primary } else { primary.reverse() };
    directed.then_with(|| natural_cmp_ignore_case(&a.name, &b.name))
}

/// Returns `true` if `items` is already ordered according to `(col, ascending)`.
pub fn is_explorer_items_sorted(items: &[ExplorerItem], col: usize, ascending: bool) -> bool {
    items
        .windows(2)
        .all(|w| cmp_explorer_items(&w[0], &w[1], col, ascending) != Ordering::Greater)
}

/// Sorts Explorer items in place using Windows Explorer column sorting rules.
///
/// Folders always stay grouped ahead of files in both ascending and descending
/// order. Column indices follow the standard order:
/// - `0`: case-insensitive natural Name sort
/// - `1`: Date modified sort
/// - `2`: Type sort
/// - `3`: Numeric Size sort (`B`, `KB`, `MB`, `GB`, `TB`)
///
/// Performs a zero-allocation O(N) check first and skips sorting when already ordered.
pub fn sort_explorer_items(items: &mut [ExplorerItem], col: usize, ascending: bool) {
    if is_explorer_items_sorted(items, col, ascending) {
        return;
    }
    items.sort_by(|a, b| cmp_explorer_items(a, b, col, ascending));
}

/// Case-insensitive natural string comparison (Windows `StrCmpLogicalW` style).
pub(crate) fn natural_cmp_ignore_case(a: &str, b: &str) -> Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut i = 0;
    let mut j = 0;

    while i < ab.len() && j < bb.len() {
        let ca = ab[i];
        let cb = bb[j];
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let i_start = i;
            while i < ab.len() && ab[i].is_ascii_digit() {
                i += 1;
            }
            let j_start = j;
            while j < bb.len() && bb[j].is_ascii_digit() {
                j += 1;
            }
            let da = &ab[i_start..i];
            let db = &bb[j_start..j];
            let ta = trim_leading_zeros(da);
            let tb = trim_leading_zeros(db);
            let ord = ta
                .len()
                .cmp(&tb.len())
                .then_with(|| ta.cmp(tb))
                .then_with(|| da.len().cmp(&db.len()));
            if ord != Ordering::Equal {
                return ord;
            }
        } else {
            let ord = ca.to_ascii_lowercase().cmp(&cb.to_ascii_lowercase());
            if ord != Ordering::Equal {
                return ord;
            }
            i += 1;
            j += 1;
        }
    }

    ab.len().cmp(&bb.len()).then_with(|| a.cmp(b))
}

#[inline]
fn trim_leading_zeros(digits: &[u8]) -> &[u8] {
    let first_nonzero = digits.iter().position(|&b| b != b'0').unwrap_or(digits.len());
    &digits[first_nonzero..]
}

/// Parses common Explorer date strings (`MM/DD/YYYY HH:MM AM/PM` or `YYYY-MM-DD HH:MM`)
/// into a sortable `(year, month, day, hour24, minute)` tuple.
fn parse_date_key(s: &str) -> Option<(u32, u8, u8, u8, u8)> {
    let mut parts = s.split_whitespace();
    let date_part = parts.next()?;
    let (year, month, day) = if let Some((m_s, rest)) = date_part.split_once('/') {
        let (d_s, y_s) = rest.split_once('/')?;
        (y_s.parse::<u32>().ok()?, m_s.parse::<u8>().ok()?, d_s.parse::<u8>().ok()?)
    } else if let Some((y_s, rest)) = date_part.split_once('-') {
        let (m_s, d_s) = rest.split_once('-')?;
        (y_s.parse::<u32>().ok()?, m_s.parse::<u8>().ok()?, d_s.parse::<u8>().ok()?)
    } else {
        return None;
    };

    let (mut hour, minute) = if let Some(time_part) = parts.next() {
        let mut t = time_part.split(':');
        let h = t.next()?.parse::<u8>().ok()?;
        let m = t.next().and_then(|v| v.parse::<u8>().ok()).unwrap_or(0);
        (h, m)
    } else {
        (0, 0)
    };

    if let Some(meridiem) = parts.next() {
        if meridiem.eq_ignore_ascii_case("AM") {
            if hour == 12 {
                hour = 0;
            }
        } else if meridiem.eq_ignore_ascii_case("PM") && hour < 12 {
            hour = hour.saturating_add(12);
        }
    }

    Some((year, month, day, hour, minute))
}

pub(crate) fn compare_date_modified(a: &str, b: &str) -> Ordering {
    match (parse_date_key(a), parse_date_key(b)) {
        (Some(ka), Some(kb)) => ka.cmp(&kb),
        (Some(_), None) => Ordering::Greater,
        (None, Some(_)) => Ordering::Less,
        (None, None) => natural_cmp_ignore_case(a, b),
    }
}

/// Parses human-readable file size labels (`512 B`, `2 KB`, `1.5 MB`, `4 GB`) into bytes.
pub(crate) fn parse_size_bytes(label: &str) -> u64 {
    let trimmed = label.trim();
    if trimmed.is_empty() {
        return 0;
    }

    let mut num_end = 0;
    for (idx, ch) in trimmed.char_indices() {
        if ch.is_ascii_digit() || ch == '.' || ch == ',' {
            num_end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    if num_end == 0 {
        return 0;
    }

    let raw_num = &trimmed[..num_end];
    let mut stack_buf = [0u8; 32];
    let num_str: &str = if !raw_num.as_bytes().contains(&b',') {
        raw_num
    } else {
        let mut len = 0usize;
        for &b in raw_num.as_bytes() {
            if b != b',' && len < stack_buf.len() {
                stack_buf[len] = b;
                len += 1;
            }
        }
        std::str::from_utf8(&stack_buf[..len]).unwrap_or("")
    };
    let unit = trimmed[num_end..].trim();
    let mult: u64 = if unit.is_empty()
        || unit.eq_ignore_ascii_case("B")
        || unit.eq_ignore_ascii_case("BYTE")
        || unit.eq_ignore_ascii_case("BYTES")
    {
        1
    } else if unit.eq_ignore_ascii_case("KB")
        || unit.eq_ignore_ascii_case("K")
        || unit.eq_ignore_ascii_case("KIB")
    {
        1024
    } else if unit.eq_ignore_ascii_case("MB")
        || unit.eq_ignore_ascii_case("M")
        || unit.eq_ignore_ascii_case("MIB")
    {
        1024 * 1024
    } else if unit.eq_ignore_ascii_case("GB")
        || unit.eq_ignore_ascii_case("G")
        || unit.eq_ignore_ascii_case("GIB")
    {
        1024 * 1024 * 1024
    } else if unit.eq_ignore_ascii_case("TB")
        || unit.eq_ignore_ascii_case("T")
        || unit.eq_ignore_ascii_case("TIB")
    {
        1024 * 1024 * 1024 * 1024
    } else {
        1
    };

    if let Ok(int_val) = num_str.parse::<u64>() {
        int_val.saturating_mul(mult)
    } else if let Ok(float_val) = num_str.parse::<f64>() {
        if float_val.is_finite() && float_val > 0.0 {
            (float_val * (mult as f64)).round() as u64
        } else {
            0
        }
    } else {
        0
    }
}

struct RenderConfig<'a> {
    nav: Option<&'a ExplorerNavState>,
    edition_id: u32,
    show_nav_pane: bool,
    show_details_pane: bool,
    show_preview_pane: bool,
    can_back: bool,
    can_forward: bool,
    can_up: bool,
    open_breadcrumb_dropdown: Option<usize>,
    embed_win11_tab_strip: bool,
    view_mode: ExplorerViewMode,
    has_clipboard: bool,
    icon_provider: Option<ExplorerIconProvider<'a>>,
}

impl<'a> RenderConfig<'a> {
    fn from_vm(vm: &ExplorerViewModel<'_>) -> Self {
        let edition_id = match vm.era {
            ExplorerEra::Win31FileManager => 0,
            ExplorerEra::Classic9x2k => 5,
            ExplorerEra::WinXpLuna => 6,
            ExplorerEra::Win7Aero => 8,
            ExplorerEra::Win81_10Ribbon => 10,
            ExplorerEra::Win11WinUi3 => 11,
        };
        Self {
            nav: None,
            edition_id,
            show_nav_pane: true,
            show_details_pane: matches!(vm.era, ExplorerEra::Win7Aero),
            show_preview_pane: false,
            can_back: vm.can_back,
            can_forward: vm.can_forward,
            can_up: parent_explorer_path(vm.current_path).is_some(),
            open_breadcrumb_dropdown: None,
            embed_win11_tab_strip: false,
            view_mode: ExplorerViewMode::Auto,
            has_clipboard: false,
            icon_provider: None,
        }
    }

    fn from_nav(
        nav: &'a ExplorerNavState,
        edition_id: u32,
        icon_provider: Option<ExplorerIconProvider<'a>>,
    ) -> Self {
        Self {
            nav: Some(nav),
            edition_id,
            show_nav_pane: nav.show_nav_pane,
            show_details_pane: nav.show_details_pane,
            show_preview_pane: nav.show_preview_pane,
            can_back: nav.can_go_back(),
            can_forward: nav.can_go_forward(),
            can_up: nav.can_go_up(),
            open_breadcrumb_dropdown: nav.open_breadcrumb_dropdown,
            embed_win11_tab_strip: nav.embed_win11_tab_strip,
            view_mode: nav.view_mode,
            has_clipboard: nav.clipboard_entry.is_some(),
            icon_provider,
        }
    }

    fn resolved_col_widths(&self, list_w: i32) -> [i32; 4] {
        match self.nav {
            Some(nav) => nav.resolved_col_widths(list_w),
            None => resolve_column_widths([0, 0, 0, 0], list_w),
        }
    }

    fn resizing_col_idx(&self) -> Option<usize> {
        self.nav.and_then(|n| n.resizing_col.map(|(idx, _, _)| idx))
    }

    fn is_group_collapsed(&self, group_name: &str) -> bool {
        self.nav
            .is_some_and(|n| n.is_group_collapsed(group_name))
    }
}

/// Renders a complete File Explorer client frame for `vm.era` into an RGBA32 buffer
/// (`width * height * 4` bytes) with default ascending Name sort indicator.
pub fn render_explorer_window_rgba32(
    vm: &ExplorerViewModel<'_>,
    width: u32,
    height: u32,
) -> (Vec<u8>, ExplorerHitZones) {
    render_explorer_window_sorted_rgba32(vm, width, height, 0, true)
}

/// Renders a complete File Explorer client frame for `vm.era` into an RGBA32 buffer
/// (`width * height * 4` bytes), drawing an ascending or descending sort chevron on
/// `sort_col` and returning all interactive hit zones including `column_header_rects`.
pub fn render_explorer_window_sorted_rgba32(
    vm: &ExplorerViewModel<'_>,
    width: u32,
    height: u32,
    sort_col: usize,
    sort_asc: bool,
) -> (Vec<u8>, ExplorerHitZones) {
    let cfg = RenderConfig::from_vm(vm);
    render_explorer_internal(vm, &cfg, width, height, sort_col, sort_asc)
}

/// Renders a complete interactive File Explorer frame driven by [`ExplorerNavState`],
/// supporting expandable/collapsible Navigation Pane trees, breadcrumb dropdowns,
/// Back/Forward/Up history states, and toggleable Navigation/Details/Preview panes.
pub fn render_explorer_window_interactive_rgba32(
    vm: &ExplorerViewModel<'_>,
    nav: &ExplorerNavState,
    edition_id: u32,
    width: u32,
    height: u32,
    sort_col: usize,
    sort_asc: bool,
) -> (Vec<u8>, ExplorerHitZones) {
    render_explorer_window_with_icons_rgba32(vm, nav, edition_id, width, height, sort_col, sort_asc, None)
}

/// Renders a complete interactive File Explorer frame with an optional
/// [`ExplorerIconProvider`] sprite callback so hosts can blit real extracted
/// per-edition Windows shell PNG icons directly into Navigation Pane and file rows.
#[allow(clippy::too_many_arguments)]
pub fn render_explorer_window_with_icons_rgba32<'a>(
    vm: &ExplorerViewModel<'_>,
    nav: &'a ExplorerNavState,
    edition_id: u32,
    width: u32,
    height: u32,
    sort_col: usize,
    sort_asc: bool,
    icon_provider: Option<ExplorerIconProvider<'a>>,
) -> (Vec<u8>, ExplorerHitZones) {
    let cfg = RenderConfig::from_nav(nav, edition_id, icon_provider);
    render_explorer_internal(vm, &cfg, width, height, sort_col, sort_asc)
}

/// Computes all interactive [`ExplorerHitZones`] for the given view model and
/// navigation state without requiring the caller to inspect pixels.
pub fn explorer_hit_zones(
    vm: &ExplorerViewModel<'_>,
    nav: &ExplorerNavState,
    edition_id: u32,
    width: u32,
    height: u32,
    sort_col: usize,
    sort_asc: bool,
) -> ExplorerHitZones {
    let (_, zones) = render_explorer_window_interactive_rgba32(
        vm, nav, edition_id, width, height, sort_col, sort_asc,
    );
    zones
}

fn render_explorer_internal(
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    width: u32,
    height: u32,
    sort_col: usize,
    sort_asc: bool,
) -> (Vec<u8>, ExplorerHitZones) {
    let mut zones = ExplorerHitZones::default();
    if width == 0 || height == 0 {
        return (Vec::new(), zones);
    }
    let (resolved_items_buf, eff_sort_col, eff_sort_asc) = if let Some(nav) = cfg.nav {
        let sc = if nav.sort_overridden { nav.sort_col } else { sort_col };
        let sa = if nav.sort_overridden { nav.sort_asc } else { sort_asc };
        let cur_path = trim_explorer_path_slice(vm.current_path);
        let has_dir_mutations = is_recycle_bin_path(cur_path)
            || nav
                .custom_entries
                .iter()
                .any(|(d, _)| trim_explorer_path_slice(d).eq_ignore_ascii_case(cur_path))
            || nav
                .deleted_entries
                .iter()
                .any(|(d, _)| trim_explorer_path_slice(d).eq_ignore_ascii_case(cur_path))
            || nav
                .renamed_entries
                .iter()
                .any(|(d, _, _)| trim_explorer_path_slice(d).eq_ignore_ascii_case(cur_path));
        let needs_selection_sync = if let Some(ref sel) = nav.selected_item {
            vm.items.iter().any(|it| it.name.eq_ignore_ascii_case(sel))
                && vm
                    .items
                    .iter()
                    .any(|it| it.selected != it.name.eq_ignore_ascii_case(sel))
        } else {
            false
        };
        let needs_sort = nav.sort_overridden && !is_explorer_items_sorted(vm.items, sc, sa);
        if has_dir_mutations || needs_selection_sync || needs_sort {
            (Some(nav.resolved_items_for_path(vm.current_path, vm.items)), sc, sa)
        } else {
            (None, sc, sa)
        }
    } else {
        (None, sort_col, sort_asc)
    };
    let eff_vm = match &resolved_items_buf {
        Some(items) => ExplorerViewModel {
            items: items.as_slice(),
            ..*vm
        },
        None => vm.clone(),
    };
    let mut surface = Surface::new(width, height);
    match eff_vm.era {
        ExplorerEra::Win31FileManager => {
            render_win31(&mut surface, &eff_vm, cfg, &mut zones, eff_sort_col, eff_sort_asc)
        }
        ExplorerEra::Classic9x2k => {
            render_classic_9x2k(&mut surface, &eff_vm, cfg, &mut zones, eff_sort_col, eff_sort_asc)
        }
        ExplorerEra::WinXpLuna => {
            render_winxp_luna(&mut surface, &eff_vm, cfg, &mut zones, eff_sort_col, eff_sort_asc)
        }
        ExplorerEra::Win7Aero => {
            render_win7_aero(&mut surface, &eff_vm, cfg, &mut zones, eff_sort_col, eff_sort_asc)
        }
        ExplorerEra::Win81_10Ribbon => render_win81_10_ribbon(
            &mut surface,
            &eff_vm,
            cfg,
            &mut zones,
            eff_sort_col,
            eff_sort_asc,
        ),
        ExplorerEra::Win11WinUi3 => render_win11_winui3(
            &mut surface,
            &eff_vm,
            cfg,
            &mut zones,
            eff_sort_col,
            eff_sort_asc,
        ),
    }
    // Render floating breadcrumb sibling dropdown on top of all panes when open.
    draw_breadcrumb_dropdown_overlay(&mut surface, &eff_vm, cfg, &mut zones);
    (surface.pixels, zones)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FolderIconStyle {
    Classic,
    XpLuna,
    Aero,
    Fluent,
}

struct Surface {
    pixels: Vec<u8>,
    w: i32,
    h: i32,
}

impl Surface {
    fn new(width: u32, height: u32) -> Self {
        let len = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        Self {
            pixels: vec![0u8; len],
            w: width as i32,
            h: height as i32,
        }
    }

    #[inline]
    fn put_px(&mut self, x: i32, y: i32, color: Rgba) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h || color.a == 0 {
            return;
        }
        let idx = ((y as usize) * (self.w as usize) + (x as usize)) * 4;
        if idx + 3 >= self.pixels.len() {
            return;
        }
        if color.a == 255 {
            self.pixels[idx] = color.r;
            self.pixels[idx + 1] = color.g;
            self.pixels[idx + 2] = color.b;
            self.pixels[idx + 3] = 255;
        } else {
            let bg = Rgba::new(
                self.pixels[idx],
                self.pixels[idx + 1],
                self.pixels[idx + 2],
                255,
            );
            let out = color.blend_over(bg);
            self.pixels[idx] = out.r;
            self.pixels[idx + 1] = out.g;
            self.pixels[idx + 2] = out.b;
            self.pixels[idx + 3] = 255;
        }
    }

    fn fill_rect(&mut self, r: Rect, color: Rgba) {
        if r.is_empty() {
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w);
        let y1 = r.bottom().min(self.h);
        for y in y0..y1 {
            for x in x0..x1 {
                self.put_px(x, y, color);
            }
        }
    }

    fn draw_hline(&mut self, x0: i32, x1: i32, y: i32, color: Rgba) {
        if y < 0 || y >= self.h || x1 < x0 {
            return;
        }
        let sx = x0.max(0);
        let ex = x1.min(self.w - 1);
        for x in sx..=ex {
            self.put_px(x, y, color);
        }
    }

    fn draw_vline(&mut self, x: i32, y0: i32, y1: i32, color: Rgba) {
        if x < 0 || x >= self.w || y1 < y0 {
            return;
        }
        let sy = y0.max(0);
        let ey = y1.min(self.h - 1);
        for y in sy..=ey {
            self.put_px(x, y, color);
        }
    }

    fn stroke_rect(&mut self, r: Rect, color: Rgba) {
        if r.is_empty() {
            return;
        }
        self.draw_hline(r.x, r.right() - 1, r.y, color);
        self.draw_hline(r.x, r.right() - 1, r.bottom() - 1, color);
        self.draw_vline(r.x, r.y, r.bottom() - 1, color);
        self.draw_vline(r.right() - 1, r.y, r.bottom() - 1, color);
    }

    fn fill_vgrad(&mut self, r: Rect, top: Rgba, bottom: Rgba) {
        if r.is_empty() {
            return;
        }
        let denom = (r.h - 1).max(1);
        for dy in 0..r.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            self.draw_hline(r.x, r.right() - 1, r.y + dy, c);
        }
    }

    fn fill_rounded_vgrad(&mut self, r: Rect, radius: u8, top: Rgba, bottom: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = (radius as i32).min(r.w / 2).min(r.h / 2).max(0);
        let denom = (r.h - 1).max(1);
        for dy in 0..r.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            let inset = rounded_inset(dy, r.h, rad);
            self.draw_hline(r.x + inset, r.right() - 1 - inset, r.y + dy, c);
        }
    }

    fn fill_rounded_rect(&mut self, r: Rect, radius: u8, color: Rgba) {
        self.fill_rounded_vgrad(r, radius, color, color);
    }

    fn fill_top_rounded_vgrad(&mut self, r: Rect, radius: u8, top: Rgba, bottom: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = (radius as i32).min(r.w / 2).min(r.h).max(0);
        let denom = (r.h - 1).max(1);
        for dy in 0..r.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            let inset = if dy < rad {
                rounded_inset_top(dy, rad)
            } else {
                0
            };
            self.draw_hline(r.x + inset, r.right() - 1 - inset, r.y + dy, c);
        }
    }

    fn stroke_rounded_rect(&mut self, r: Rect, radius: u8, color: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = (radius as i32).min(r.w / 2).min(r.h / 2).max(0);
        if rad == 0 {
            self.stroke_rect(r, color);
            return;
        }
        for dy in 0..r.h {
            let inset = rounded_inset(dy, r.h, rad);
            let y = r.y + dy;
            if dy == 0 || dy == r.h - 1 {
                self.draw_hline(r.x + inset, r.right() - 1 - inset, y, color);
            } else {
                self.put_px(r.x + inset, y, color);
                self.put_px(r.right() - 1 - inset, y, color);
            }
        }
    }

    fn draw_bevel_raised(&mut self, r: Rect) {
        if r.w < 2 || r.h < 2 {
            return;
        }
        let hi = Rgba::from_hex(0xFFFFFF);
        let hi2 = Rgba::from_hex(0xDFDFDF);
        let sh = Rgba::from_hex(0x808080);
        let dk = Rgba::from_hex(0x404040);
        self.draw_hline(r.x, r.right() - 1, r.y, hi);
        self.draw_vline(r.x, r.y, r.bottom() - 1, hi);
        self.draw_hline(r.x, r.right() - 1, r.bottom() - 1, dk);
        self.draw_vline(r.right() - 1, r.y, r.bottom() - 1, dk);
        if r.w >= 4 && r.h >= 4 {
            let inner = r.inset(1, 1);
            self.draw_hline(inner.x, inner.right() - 1, inner.y, hi2);
            self.draw_vline(inner.x, inner.y, inner.bottom() - 1, hi2);
            self.draw_hline(inner.x, inner.right() - 1, inner.bottom() - 1, sh);
            self.draw_vline(inner.right() - 1, inner.y, inner.bottom() - 1, sh);
        }
    }

    fn draw_bevel_sunken(&mut self, r: Rect) {
        if r.w < 2 || r.h < 2 {
            return;
        }
        let sh = Rgba::from_hex(0x808080);
        let dk = Rgba::from_hex(0x404040);
        let hi = Rgba::from_hex(0xFFFFFF);
        let hi2 = Rgba::from_hex(0xDFDFDF);
        self.draw_hline(r.x, r.right() - 1, r.y, sh);
        self.draw_vline(r.x, r.y, r.bottom() - 1, sh);
        self.draw_hline(r.x, r.right() - 1, r.bottom() - 1, hi);
        self.draw_vline(r.right() - 1, r.y, r.bottom() - 1, hi);
        if r.w >= 4 && r.h >= 4 {
            let inner = r.inset(1, 1);
            self.draw_hline(inner.x, inner.right() - 1, inner.y, dk);
            self.draw_vline(inner.x, inner.y, inner.bottom() - 1, dk);
            self.draw_hline(inner.x, inner.right() - 1, inner.bottom() - 1, hi2);
            self.draw_vline(inner.right() - 1, inner.y, inner.bottom() - 1, hi2);
        }
    }

    fn fill_circle_vgrad(&mut self, cx: i32, cy: i32, rad: i32, top: Rgba, bottom: Rgba, border: Rgba) {
        if rad <= 0 {
            return;
        }
        let r2 = rad * rad;
        let inner_r2 = (rad - 1).max(0) * (rad - 1).max(0);
        let denom = (rad * 2).max(1);
        for dy in -rad..=rad {
            let t = (((dy + rad) * 255) / denom).clamp(0, 255) as u8;
            let fill = top.lerp(bottom, t);
            for dx in -rad..=rad {
                let d2 = dx * dx + dy * dy;
                if d2 <= r2 {
                    let c = if d2 >= inner_r2 { border } else { fill };
                    self.put_px(cx + dx, cy + dy, c);
                }
            }
        }
        // Subtle glossy upper specular highlight.
        let gloss_y = cy - rad / 2;
        let gloss_span = (rad / 2).max(1);
        for dx in -gloss_span..=gloss_span {
            self.put_px(cx + dx, gloss_y, Rgba::from_hex_alpha(0xFFFFFF, 110));
        }
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, color: Rgba, style: TextStyle, max_x: i32) {
        if text.is_empty() || max_x <= x {
            return;
        }
        draw_text_rgba32(
            &mut self.pixels,
            self.w as usize,
            x,
            y,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            max_x.min(self.w),
        );
    }

    /// Draws a crisp pixel-snapped anti-aliased line segment from `(x0, y0)` to `(x1, y1)`.
    fn draw_aa_line(&mut self, x0: f32, y0: f32, x1: f32, y1: f32, half_width: f32, color: Rgba) {
        if color.a == 0 {
            return;
        }
        let pad = half_width.ceil() as i32 + 1;
        let min_x = (x0.min(x1).floor() as i32 - pad).max(0);
        let max_x = (x0.max(x1).ceil() as i32 + pad).min(self.w - 1);
        let min_y = (y0.min(y1).floor() as i32 - pad).max(0);
        let max_y = (y0.max(y1).ceil() as i32 + pad).min(self.h - 1);
        let vx = x1 - x0;
        let vy = y1 - y0;
        let len_sq = vx * vx + vy * vy;
        for py in min_y..=max_y {
            let fy = py as f32 + 0.5;
            for px in min_x..=max_x {
                let fx = px as f32 + 0.5;
                let t = if len_sq > 1e-6 {
                    (((fx - x0) * vx + (fy - y0) * vy) / len_sq).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let dx = fx - (x0 + t * vx);
                let dy = fy - (y0 + t * vy);
                let dist = (dx * dx + dy * dy).sqrt();
                let cov = (half_width + 0.55 - dist).clamp(0.0, 1.0);
                if cov > 0.01 {
                    let a = ((cov * color.a as f32).round() as u32).min(255) as u8;
                    if a > 0 {
                        self.put_px(px, py, Rgba::new(color.r, color.g, color.b, a));
                    }
                }
            }
        }
    }

    /// Draws an anti-aliased circle outline centered at `(cx, cy)`.
    fn draw_aa_ring(&mut self, cx: f32, cy: f32, radius: f32, half_width: f32, color: Rgba) {
        if color.a == 0 || radius <= 0.0 {
            return;
        }
        let outer = (radius + half_width).ceil() as i32 + 1;
        let min_x = (cx.floor() as i32 - outer).max(0);
        let max_x = (cx.ceil() as i32 + outer).min(self.w - 1);
        let min_y = (cy.floor() as i32 - outer).max(0);
        let max_y = (cy.ceil() as i32 + outer).min(self.h - 1);
        for py in min_y..=max_y {
            let dy = (py as f32 + 0.5) - cy;
            for px in min_x..=max_x {
                let dx = (px as f32 + 0.5) - cx;
                let dist = ((dx * dx + dy * dy).sqrt() - radius).abs();
                let cov = (half_width + 0.55 - dist).clamp(0.0, 1.0);
                if cov > 0.01 {
                    let a = ((cov * color.a as f32).round() as u32).min(255) as u8;
                    if a > 0 {
                        self.put_px(px, py, Rgba::new(color.r, color.g, color.b, a));
                    }
                }
            }
        }
    }

    fn draw_arrow_left(&mut self, cx: i32, cy: i32, color: Rgba) {
        let fx = cx as f32 + 0.5;
        let fy = cy as f32 + 0.5;
        self.draw_aa_line(fx - 4.0, fy, fx + 4.5, fy, 0.72, color);
        self.draw_aa_line(fx - 4.0, fy, fx - 0.5, fy - 3.5, 0.72, color);
        self.draw_aa_line(fx - 4.0, fy, fx - 0.5, fy + 3.5, 0.72, color);
    }

    fn draw_arrow_right(&mut self, cx: i32, cy: i32, color: Rgba) {
        let fx = cx as f32 + 0.5;
        let fy = cy as f32 + 0.5;
        self.draw_aa_line(fx - 4.5, fy, fx + 4.0, fy, 0.72, color);
        self.draw_aa_line(fx + 4.0, fy, fx + 0.5, fy - 3.5, 0.72, color);
        self.draw_aa_line(fx + 4.0, fy, fx + 0.5, fy + 3.5, 0.72, color);
    }

    fn draw_arrow_up(&mut self, cx: i32, cy: i32, color: Rgba) {
        let fx = cx as f32 + 0.5;
        let fy = cy as f32 + 0.5;
        self.draw_aa_line(fx, fy - 4.0, fx, fy + 4.5, 0.72, color);
        self.draw_aa_line(fx, fy - 4.0, fx - 3.5, fy - 0.5, 0.72, color);
        self.draw_aa_line(fx, fy - 4.0, fx + 3.5, fy - 0.5, 0.72, color);
    }

    fn draw_chevron_right(&mut self, cx: i32, cy: i32, color: Rgba) {
        let fx = cx as f32 + 0.5;
        let fy = cy as f32 + 0.5;
        self.draw_aa_line(fx - 1.5, fy - 3.2, fx + 1.8, fy, 0.65, color);
        self.draw_aa_line(fx + 1.8, fy, fx - 1.5, fy + 3.2, 0.65, color);
    }

    fn draw_chevron_down(&mut self, cx: i32, cy: i32, color: Rgba) {
        let fx = cx as f32 + 0.5;
        let fy = cy as f32 + 0.5;
        self.draw_aa_line(fx - 3.2, fy - 1.5, fx, fy + 1.8, 0.65, color);
        self.draw_aa_line(fx, fy + 1.8, fx + 3.2, fy - 1.5, 0.65, color);
    }

    fn draw_sort_chevron(&mut self, cx: i32, cy: i32, ascending: bool, color: Rgba) {
        if ascending {
            for row in 0..4 {
                let y = cy - 2 + row;
                self.draw_hline(cx - row, cx + row, y, color);
            }
        } else {
            for row in 0..4 {
                let y = cy - 1 + row;
                let half = 3 - row;
                self.draw_hline(cx - half, cx + half, y, color);
            }
        }
    }

    fn draw_magnifying_glass(&mut self, cx: i32, cy: i32, color: Rgba) {
        for dy in -3..=3 {
            for dx in -3..=3 {
                let d2 = dx * dx + dy * dy;
                if (6..=10).contains(&d2) {
                    self.put_px(cx + dx, cy + dy, color);
                }
            }
        }
        for d in 2..=5 {
            self.put_px(cx + d, cy + d, color);
            self.put_px(cx + d + 1, cy + d, color);
        }
    }

    /// Draws a crisp 1px pixel-snapped Navigation Pane expand/collapse chevron
    /// (`>` collapsed, `v` expanded) centered at `(cx, cy)`.
    fn draw_nav_caret(&mut self, cx: i32, cy: i32, expanded: bool, color: Rgba) {
        if expanded {
            for d in 0..=3 {
                self.put_px(cx - 3 + d, cy - 2 + d, color);
                self.put_px(cx + 3 - d, cy - 2 + d, color);
            }
        } else {
            for d in 0..=3 {
                self.put_px(cx - 2 + d, cy - 3 + d, color);
                self.put_px(cx - 2 + d, cy + 3 - d, color);
            }
        }
    }

    /// Blits an RGBA32 sprite scaled to `dst_size x dst_size` at `(ox, oy)` with
    /// bilinear filtering and alpha blending. Returns `false` if the sprite buffer
    /// is empty or malformed.
    fn blit_icon_sprite(
        &mut self,
        ox: i32,
        oy: i32,
        dst_size: i32,
        rgba: &[u8],
        src_w: u32,
        src_h: u32,
    ) -> bool {
        if dst_size <= 0 || src_w == 0 || src_h == 0 {
            return false;
        }
        let needed = (src_w as usize)
            .saturating_mul(src_h as usize)
            .saturating_mul(4);
        if rgba.len() < needed {
            return false;
        }
        let sw = src_w as i32;
        let sh = src_h as i32;
        if sw == dst_size && sh == dst_size {
            for dy in 0..dst_size {
                for dx in 0..dst_size {
                    let idx = ((dy as usize) * (src_w as usize) + (dx as usize)) * 4;
                    let c = Rgba::new(rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]);
                    self.put_px(ox + dx, oy + dy, c);
                }
            }
            return true;
        }
        let scale_x = (src_w as f32) / (dst_size as f32);
        let scale_y = (src_h as f32) / (dst_size as f32);
        let max_sx = (src_w - 1) as i32;
        let max_sy = (src_h - 1) as i32;
        for dy in 0..dst_size {
            let fy = ((dy as f32 + 0.5) * scale_y - 0.5).clamp(0.0, max_sy as f32);
            let y0 = (fy.floor() as i32).clamp(0, max_sy);
            let y1 = (y0 + 1).min(max_sy);
            let wy = fy - (y0 as f32);
            for dx in 0..dst_size {
                let fx = ((dx as f32 + 0.5) * scale_x - 0.5).clamp(0.0, max_sx as f32);
                let x0 = (fx.floor() as i32).clamp(0, max_sx);
                let x1 = (x0 + 1).min(max_sx);
                let wx = fx - (x0 as f32);

                let sample = |sx: i32, sy: i32| -> [f32; 4] {
                    let idx = ((sy as usize) * (src_w as usize) + (sx as usize)) * 4;
                    [
                        rgba[idx] as f32,
                        rgba[idx + 1] as f32,
                        rgba[idx + 2] as f32,
                        rgba[idx + 3] as f32,
                    ]
                };
                let c00 = sample(x0, y0);
                let c10 = sample(x1, y0);
                let c01 = sample(x0, y1);
                let c11 = sample(x1, y1);
                let w00 = (1.0 - wx) * (1.0 - wy);
                let w10 = wx * (1.0 - wy);
                let w01 = (1.0 - wx) * wy;
                let w11 = wx * wy;
                let a = (c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11).round();
                if a <= 0.0 {
                    continue;
                }
                let r = (c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11).round();
                let g = (c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11).round();
                let b = (c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11).round();
                self.put_px(
                    ox + dx,
                    oy + dy,
                    Rgba::new(
                        r.clamp(0.0, 255.0) as u8,
                        g.clamp(0.0, 255.0) as u8,
                        b.clamp(0.0, 255.0) as u8,
                        a.clamp(0.0, 255.0) as u8,
                    ),
                );
            }
        }
        true
    }

    fn is_special_folder_kind(kind: ExplorerIconKind) -> bool {
        matches!(
            kind,
            ExplorerIconKind::Desktop
                | ExplorerIconKind::Documents
                | ExplorerIconKind::Downloads
                | ExplorerIconKind::Music
                | ExplorerIconKind::Pictures
                | ExplorerIconKind::Videos
        )
    }

    /// Resolves a host-provided icon sprite while preventing a generic yellow
    /// folder fallback from masking distinct `This PC` special folder icons.
    fn resolve_provider_sprite<'a>(
        kind: ExplorerIconKind,
        provider: Option<ExplorerIconProvider<'a>>,
    ) -> Option<(&'a [u8], u32, u32)> {
        let cb = provider?;
        let sprite = cb(kind)?;
        if Self::is_special_folder_kind(kind) {
            if let Some((f_rgba, f_w, f_h)) = cb(ExplorerIconKind::Folder) {
                if sprite.1 == f_w
                    && sprite.2 == f_h
                    && (std::ptr::eq(sprite.0.as_ptr(), f_rgba.as_ptr()) || sprite.0 == f_rgba)
                {
                    return None;
                }
            }
        }
        Some(sprite)
    }

    /// Draws a 16x16 shell icon: blits a real sprite from `provider` if available,
    /// otherwise draws a crisp, shaded 16x16 built-in shell icon.
    fn draw_icon(
        &mut self,
        ox: i32,
        oy: i32,
        kind: ExplorerIconKind,
        style: FolderIconStyle,
        provider: Option<ExplorerIconProvider<'_>>,
    ) {
        if let Some((rgba, sw, sh)) = Self::resolve_provider_sprite(kind, provider) {
            if self.blit_icon_sprite(ox, oy, 16, rgba, sw, sh) {
                return;
            }
        }
        match kind {
            ExplorerIconKind::Folder => self.draw_folder_icon(ox, oy, style),
            ExplorerIconKind::Desktop => self.draw_desktop_icon(ox, oy),
            ExplorerIconKind::Documents => self.draw_documents_icon(ox, oy),
            ExplorerIconKind::Downloads => self.draw_downloads_icon(ox, oy),
            ExplorerIconKind::Music => self.draw_music_icon(ox, oy),
            ExplorerIconKind::Pictures => self.draw_pictures_icon(ox, oy),
            ExplorerIconKind::Videos => self.draw_videos_icon(ox, oy),
            ExplorerIconKind::ThisPc => self.draw_this_pc_icon(ox, oy),
            ExplorerIconKind::HardDrive => self.draw_hard_drive_icon(ox, oy),
            ExplorerIconKind::Network => self.draw_network_icon(ox, oy),
            ExplorerIconKind::NetworkPc => self.draw_network_pc_icon(ox, oy),
            ExplorerIconKind::Executable => self.draw_executable_icon(ox, oy),
            ExplorerIconKind::TextFile => self.draw_file_icon(ox, oy),
            ExplorerIconKind::ImageFile => self.draw_pictures_icon(ox, oy),
            ExplorerIconKind::ArchiveFile => self.draw_archive_icon(ox, oy, style),
            ExplorerIconKind::QuickAccess => self.draw_quick_access_icon(ox, oy),
            ExplorerIconKind::RecycleBin => self.draw_recycle_bin_icon(ox, oy),
        }
    }

    fn draw_colored_folder_base_16(
        &mut self,
        ox: i32,
        oy: i32,
        border: Rgba,
        back_c: Rgba,
        top_c: Rgba,
        bot_c: Rgba,
        shade_c: Rgba,
    ) {
        // Back folder plate with beveled top-left tab.
        self.fill_rect(Rect::new(ox + 1, oy + 2, 6, 3), back_c);
        self.fill_rect(Rect::new(ox + 1, oy + 4, 13, 3), back_c);
        self.draw_hline(ox + 2, ox + 5, oy + 1, border);
        self.put_px(ox + 1, oy + 2, border);
        self.put_px(ox + 6, oy + 2, border);
        self.draw_hline(ox + 7, ox + 13, oy + 3, border);
        self.draw_vline(ox + 1, oy + 2, oy + 13, border);
        self.draw_vline(ox + 14, oy + 4, oy + 13, border);
        // Subtle light paper edge peeking inside the folder.
        self.draw_hline(ox + 2, ox + 13, oy + 4, Rgba::from_hex_alpha(0xFFFFFF, 210));
        // Front flap with vertical gradient, top specular highlight, and bottom shadow.
        let flap = Rect::new(ox + 2, oy + 5, 12, 8);
        self.fill_vgrad(flap, top_c, bot_c);
        self.draw_hline(ox + 2, ox + 13, oy + 5, Rgba::from_hex_alpha(0xFFFFFF, 165));
        self.draw_hline(ox + 2, ox + 13, oy + 12, shade_c);
        self.draw_hline(ox + 2, ox + 13, oy + 13, border);
    }

    fn folder_palette(style: FolderIconStyle) -> (Rgba, Rgba, Rgba, Rgba, Rgba) {
        match style {
            FolderIconStyle::Classic => (
                Rgba::from_hex(0x7C6318),
                Rgba::from_hex(0xE8C44C),
                Rgba::from_hex(0xFFE78A),
                Rgba::from_hex(0xD4A428),
                Rgba::from_hex(0xB38216),
            ),
            FolderIconStyle::XpLuna => (
                Rgba::from_hex(0xA67518),
                Rgba::from_hex(0xEBB93E),
                Rgba::from_hex(0xFFF099),
                Rgba::from_hex(0xE2A622),
                Rgba::from_hex(0xBF8312),
            ),
            FolderIconStyle::Aero => (
                Rgba::from_hex(0xAE831E),
                Rgba::from_hex(0xE5B73B),
                Rgba::from_hex(0xF8D775),
                Rgba::from_hex(0xE5B73B),
                Rgba::from_hex(0xC29122),
            ),
            FolderIconStyle::Fluent => (
                Rgba::from_hex(0xAD811B),
                Rgba::from_hex(0xDDA92E),
                Rgba::from_hex(0xF8D775),
                Rgba::from_hex(0xE5B73B),
                Rgba::from_hex(0xC69420),
            ),
        }
    }

    fn draw_folder_icon(&mut self, ox: i32, oy: i32, style: FolderIconStyle) {
        let (border, back_c, top_c, bot_c, shade_c) = Self::folder_palette(style);
        self.draw_colored_folder_base_16(ox, oy, border, back_c, top_c, bot_c, shade_c);
    }

    fn draw_desktop_icon(&mut self, ox: i32, oy: i32) {
        // Blue monitor/screen folder icon.
        let frame = Rect::new(ox + 1, oy + 2, 14, 10);
        self.fill_rect(frame, Rgba::from_hex(0x1E4E8C));
        self.stroke_rect(frame, Rgba::from_hex(0x133563));
        // Vivid blue wallpaper screen gradient + taskbar bar.
        let screen = Rect::new(ox + 2, oy + 3, 12, 8);
        self.fill_vgrad(screen, Rgba::from_hex(0x4CC2FF), Rgba::from_hex(0x0078D4));
        self.fill_rect(Rect::new(ox + 2, oy + 9, 12, 2), Rgba::from_hex(0x0F3568));
        self.fill_rect(Rect::new(ox + 3, oy + 4, 3, 2), Rgba::from_hex(0xE0F4FF));
        // Sleek blue-steel stand.
        self.fill_rect(Rect::new(ox + 6, oy + 12, 4, 2), Rgba::from_hex(0x4E83BC));
        self.draw_hline(ox + 4, ox + 11, oy + 14, Rgba::from_hex(0x1E4E8C));
    }

    fn draw_documents_icon(&mut self, ox: i32, oy: i32) {
        // Crisp white/blue document sheet folder icon.
        self.fill_rect(Rect::new(ox + 1, oy + 2, 6, 3), Rgba::from_hex(0x9BC6F0));
        self.fill_rect(Rect::new(ox + 1, oy + 4, 13, 10), Rgba::from_hex(0xD2E6FA));
        self.stroke_rect(Rect::new(ox + 1, oy + 4, 13, 10), Rgba::from_hex(0x497BB2));
        // Front white document sheet with crisp blue header strip and text lines.
        let page = Rect::new(ox + 3, oy + 2, 10, 12);
        self.fill_rect(page, Rgba::from_hex(0xFFFFFF));
        self.stroke_rect(page, Rgba::from_hex(0x3B6EA5));
        self.fill_rect(Rect::new(ox + 4, oy + 3, 8, 2), Rgba::from_hex(0x0078D4));
        self.draw_hline(ox + 5, ox + 10, oy + 7, Rgba::from_hex(0x7FA4C9));
        self.draw_hline(ox + 5, ox + 10, oy + 9, Rgba::from_hex(0x7FA4C9));
        self.draw_hline(ox + 5, ox + 9, oy + 11, Rgba::from_hex(0x7FA4C9));
    }

    fn draw_downloads_icon(&mut self, ox: i32, oy: i32) {
        // Soft blue folder backing + bold azure downward arrow.
        self.draw_colored_folder_base_16(
            ox,
            oy,
            Rgba::from_hex(0x1F6AB8),
            Rgba::from_hex(0x7EC0FA),
            Rgba::from_hex(0xD8EEFF),
            Rgba::from_hex(0x9FD2FC),
            Rgba::from_hex(0x72B4EE),
        );
        // Blue downward arrow shaft.
        let shaft = Rect::new(ox + 6, oy + 3, 4, 5);
        self.fill_vgrad(shaft, Rgba::from_hex(0x28A8FF), Rgba::from_hex(0x0067C0));
        self.draw_vline(ox + 5, oy + 3, oy + 7, Rgba::from_hex(0x004B8D));
        self.draw_vline(ox + 10, oy + 3, oy + 7, Rgba::from_hex(0x004B8D));
        // Arrowhead.
        for row in 0..4 {
            let half = 3 - row;
            self.draw_hline(ox + 7 - half, ox + 8 + half, oy + 8 + row, Rgba::from_hex(0x0067C0));
        }
        // Tray underline.
        self.draw_hline(ox + 4, ox + 11, oy + 12, Rgba::from_hex(0x004B8D));
    }

    fn draw_music_icon(&mut self, ox: i32, oy: i32) {
        // Authentic Windows 10/11 pink/magenta musical note folder icon.
        self.draw_colored_folder_base_16(
            ox,
            oy,
            Rgba::from_hex(0x9D174D),
            Rgba::from_hex(0xEC4899),
            Rgba::from_hex(0xF472B6),
            Rgba::from_hex(0xDB2777),
            Rgba::from_hex(0xBE185D),
        );
        let white = Rgba::from_hex(0xFFFFFF);
        // Beamed double eighth note in crisp white.
        for dx in 0..6 {
            let y = oy + 6 - (dx / 4);
            self.put_px(ox + 6 + dx, y, white);
            self.put_px(ox + 6 + dx, y + 1, white);
        }
        self.draw_vline(ox + 6, oy + 6, oy + 11, white);
        self.draw_vline(ox + 11, oy + 5, oy + 10, white);
        self.fill_rect(Rect::new(ox + 4, oy + 10, 3, 2), white);
        self.fill_rect(Rect::new(ox + 9, oy + 9, 3, 2), white);
    }

    fn draw_pictures_icon(&mut self, ox: i32, oy: i32) {
        // Authentic Windows 10/11 blue/teal mountain/sun photo folder icon.
        let frame = Rect::new(ox + 1, oy + 2, 14, 12);
        self.fill_rect(frame, Rgba::from_hex(0xE6F9FC));
        self.stroke_rect(frame, Rgba::from_hex(0x0E6B7D));
        // Cyan/teal sky.
        self.fill_vgrad(
            Rect::new(ox + 2, oy + 3, 12, 6),
            Rgba::from_hex(0x38D4EA),
            Rgba::from_hex(0xA6EEF8),
        );
        // Warm sun.
        self.fill_rect(Rect::new(ox + 10, oy + 4, 2, 2), Rgba::from_hex(0xFFD43B));
        // Layered teal mountains.
        for row in 0..4 {
            let y = oy + 9 + row;
            self.draw_hline(ox + 2, ox + 13, y, Rgba::from_hex(0x0D9488));
        }
        for step in 0..4 {
            self.draw_hline(ox + 3 + step, ox + 8 - step, oy + 9 - step, Rgba::from_hex(0x0F766E));
        }
        for step in 0..3 {
            self.draw_hline(ox + 8 + step, ox + 12 - step, oy + 9 - step, Rgba::from_hex(0x14B8A6));
        }
    }

    fn draw_videos_icon(&mut self, ox: i32, oy: i32) {
        // Authentic Windows 10/11 purple/indigo filmstrip folder icon.
        self.draw_colored_folder_base_16(
            ox,
            oy,
            Rgba::from_hex(0x4C1D95),
            Rgba::from_hex(0x7C3AED),
            Rgba::from_hex(0x8B5CF6),
            Rgba::from_hex(0x5B21B6),
            Rgba::from_hex(0x4C1D95),
        );
        // Left/right sprocket holes.
        for sy in [oy + 6, oy + 9, oy + 11] {
            self.put_px(ox + 3, sy, Rgba::from_hex(0xEDE9FE));
            self.put_px(ox + 12, sy, Rgba::from_hex(0xEDE9FE));
        }
        // Center crisp white play triangle.
        for d in 0..4 {
            self.draw_vline(ox + 6 + d, oy + 6 + d / 2, oy + 11 - d / 2, Rgba::from_hex(0xFFFFFF));
        }
    }

    fn draw_this_pc_icon(&mut self, ox: i32, oy: i32) {
        // Metallic silver bezel
        let outer = Rect::new(ox + 1, oy + 2, 14, 10);
        self.fill_vgrad(outer, Rgba::from_hex(0xDCE3EC), Rgba::from_hex(0x9BA9BA));
        self.stroke_rect(outer, Rgba::from_hex(0x4A5A6E));
        // Glossy blue LCD screen
        let screen = Rect::new(ox + 2, oy + 3, 12, 8);
        self.fill_vgrad(screen, Rgba::from_hex(0x3A95E8), Rgba::from_hex(0x14539E));
        self.draw_hline(ox + 3, ox + 8, oy + 4, Rgba::from_hex_alpha(0xFFFFFF, 130));
        // Metallic neck + base
        self.fill_rect(Rect::new(ox + 6, oy + 12, 4, 2), Rgba::from_hex(0x7B8B9E));
        self.fill_rect(Rect::new(ox + 4, oy + 14, 8, 1), Rgba::from_hex(0x4A5A6E));
    }

    fn draw_hard_drive_icon(&mut self, ox: i32, oy: i32) {
        // Top metallic perspective plate
        let top_plate = Rect::new(ox + 2, oy + 4, 12, 4);
        self.fill_vgrad(top_plate, Rgba::from_hex(0xEFF3F8), Rgba::from_hex(0xC2CCD8));
        self.stroke_rect(top_plate, Rgba::from_hex(0x5E6C7D));
        // Front drive face
        let front = Rect::new(ox + 1, oy + 7, 14, 6);
        self.fill_vgrad(front, Rgba::from_hex(0xD8E0EA), Rgba::from_hex(0x9AA7B8));
        self.stroke_rect(front, Rgba::from_hex(0x4B5766));
        // Capacity bar (blue fill on light track) + green activity LED
        self.fill_rect(Rect::new(ox + 3, oy + 9, 8, 2), Rgba::from_hex(0xFFFFFF));
        self.fill_rect(Rect::new(ox + 3, oy + 9, 5, 2), Rgba::from_hex(0x2284E0));
        self.fill_rect(Rect::new(ox + 12, oy + 9, 2, 2), Rgba::from_hex(0x36B848));
    }

    fn draw_network_icon(&mut self, ox: i32, oy: i32) {
        // Blue-green shaded globe (centered at ox+6, oy+6, radius 5)
        let cx = ox + 6;
        let cy = oy + 6;
        for dy in -5..=5 {
            for dx in -5..=5 {
                let d2 = dx * dx + dy * dy;
                if d2 <= 25 {
                    let c = if d2 >= 18 {
                        Rgba::from_hex(0x1C5A8A)
                    } else if (dx + dy) % 4 == 0 || (dx > -1 && dx < 3 && dy > -3 && dy < 2) {
                        Rgba::from_hex(0x4CB86A)
                    } else {
                        Rgba::from_hex(0x3B9AE8)
                    };
                    self.put_px(cx + dx, cy + dy, c);
                }
            }
        }
        // Subtle equator/meridian lines
        self.draw_hline(cx - 4, cx + 4, cy, Rgba::from_hex_alpha(0xFFFFFF, 110));
        self.draw_vline(cx, cy - 4, cy + 4, Rgba::from_hex_alpha(0xFFFFFF, 110));
        // Foreground miniature monitor at bottom-right
        let mon = Rect::new(ox + 7, oy + 8, 8, 6);
        self.fill_rect(mon, Rgba::from_hex(0x2B7DE9));
        self.stroke_rect(mon, Rgba::from_hex(0x1D3557));
        self.draw_hline(ox + 5, ox + 14, oy + 14, Rgba::from_hex(0x3B536E));
    }

    fn draw_network_pc_icon(&mut self, ox: i32, oy: i32) {
        // Monitor
        let mon = Rect::new(ox + 2, oy + 2, 12, 9);
        self.fill_vgrad(mon, Rgba::from_hex(0x4AA3F0), Rgba::from_hex(0x1B5EA8));
        self.stroke_rect(mon, Rgba::from_hex(0x2A3E54));
        self.draw_hline(ox + 3, ox + 9, oy + 3, Rgba::from_hex_alpha(0xFFFFFF, 140));
        // Network T-bar link below monitor
        self.draw_vline(ox + 8, oy + 11, oy + 13, Rgba::from_hex(0x388E3C));
        self.draw_hline(ox + 2, ox + 13, oy + 13, Rgba::from_hex(0x388E3C));
        self.fill_rect(Rect::new(ox + 7, oy + 12, 3, 3), Rgba::from_hex(0x4CAF50));
    }

    fn draw_executable_icon(&mut self, ox: i32, oy: i32) {
        // Mini application window with blue title bar and white client area
        let win = Rect::new(ox + 1, oy + 2, 14, 12);
        self.fill_rect(win, Rgba::from_hex(0xF5F7FA));
        self.stroke_rect(win, Rgba::from_hex(0x3B4D63));
        self.fill_vgrad(
            Rect::new(ox + 2, oy + 3, 12, 3),
            Rgba::from_hex(0x2A7AE2),
            Rgba::from_hex(0x1957AD),
        );
        // Caption dots
        self.put_px(ox + 12, oy + 4, Rgba::from_hex(0xFF6B6B));
        self.put_px(ox + 10, oy + 4, Rgba::from_hex(0xFFFFFF));
        // Inner UI lines
        self.fill_rect(Rect::new(ox + 3, oy + 8, 4, 4), Rgba::from_hex(0xB8CDE3));
        self.draw_hline(ox + 8, ox + 12, oy + 8, Rgba::from_hex(0x7B8FA6));
        self.draw_hline(ox + 8, ox + 11, oy + 10, Rgba::from_hex(0x7B8FA6));
    }

    fn draw_archive_icon(&mut self, ox: i32, oy: i32, style: FolderIconStyle) {
        self.draw_folder_icon(ox, oy, style);
        // Vertical metallic zipper teeth down the center
        for dy in 0..7 {
            let y = oy + 5 + dy;
            let x = if dy % 2 == 0 { ox + 7 } else { ox + 8 };
            self.put_px(x, y, Rgba::from_hex(0x4A4A4A));
            self.put_px(x + 1, y, Rgba::from_hex(0xE8E8E8));
        }
    }

    fn draw_quick_access_icon(&mut self, ox: i32, oy: i32) {
        let gold = Rgba::from_hex(0xF5B82E);
        let hi = Rgba::from_hex(0xFFE787);
        let bdr = Rgba::from_hex(0xB07A12);
        // Crisp 5-point star silhouette
        let rows: [(i32, i32, i32); 11] = [
            (2, 7, 8),
            (3, 7, 8),
            (4, 6, 9),
            (5, 2, 13),
            (6, 3, 12),
            (7, 4, 11),
            (8, 5, 10),
            (9, 4, 11),
            (10, 4, 6),
            (10, 9, 11),
            (11, 3, 5),
        ];
        for (ry, x0, x1) in rows {
            self.draw_hline(ox + x0, ox + x1, oy + ry, gold);
            self.put_px(ox + x0, oy + ry, bdr);
            self.put_px(ox + x1, oy + ry, bdr);
        }
        self.draw_hline(ox + 10, ox + 12, oy + 11, gold);
        self.put_px(ox + 7, oy + 4, hi);
        self.put_px(ox + 7, oy + 5, hi);
    }

    fn draw_recycle_bin_icon(&mut self, ox: i32, oy: i32) {
        // Rim
        self.fill_rect(Rect::new(ox + 3, oy + 2, 10, 2), Rgba::from_hex(0xC6D4E3));
        self.stroke_rect(Rect::new(ox + 3, oy + 2, 10, 2), Rgba::from_hex(0x4E647A));
        // Tapered translucent bin body
        for row in 0..10 {
            let inset = row / 5;
            let y = oy + 4 + row;
            self.draw_hline(
                ox + 3 + inset,
                ox + 12 - inset,
                y,
                if row % 2 == 0 {
                    Rgba::from_hex(0xDCE8F4)
                } else {
                    Rgba::from_hex(0xC5D8EB)
                },
            );
            self.put_px(ox + 3 + inset, y, Rgba::from_hex(0x5B728A));
            self.put_px(ox + 12 - inset, y, Rgba::from_hex(0x5B728A));
        }
        self.draw_hline(ox + 5, ox + 10, oy + 14, Rgba::from_hex(0x5B728A));
        // Green recycling accent in center
        self.fill_rect(Rect::new(ox + 6, oy + 7, 4, 3), Rgba::from_hex(0x3AA355));
    }

    fn draw_file_icon(&mut self, ox: i32, oy: i32) {
        let page = Rect::new(ox + 2, oy + 1, 11, 14);
        self.fill_rect(page, Rgba::from_hex(0xFFFFFF));
        self.stroke_rect(page, Rgba::from_hex(0x6E7C8E));
        // Folded corner
        self.fill_rect(Rect::new(ox + 10, oy + 1, 3, 3), Rgba::from_hex(0xDCE4EE));
        self.draw_hline(ox + 10, ox + 12, oy + 4, Rgba::from_hex(0x6E7C8E));
        self.draw_vline(ox + 9, oy + 1, oy + 4, Rgba::from_hex(0x6E7C8E));
        // Subtle text lines
        self.draw_hline(ox + 4, ox + 10, oy + 6, Rgba::from_hex(0xA8B6C8));
        self.draw_hline(ox + 4, ox + 10, oy + 9, Rgba::from_hex(0xA8B6C8));
        self.draw_hline(ox + 4, ox + 8, oy + 12, Rgba::from_hex(0xA8B6C8));
    }

    /// Draws a crisp 32x32 rounded folder silhouette with top-left tab, paper peek,
    /// gradient front flap, top highlight, and bottom shadow.
    #[allow(clippy::too_many_arguments)]
    fn draw_colored_folder_base_32(
        &mut self,
        ox: i32,
        oy: i32,
        border: Rgba,
        back_c: Rgba,
        top_c: Rgba,
        bot_c: Rgba,
        shade_c: Rgba,
    ) {
        // Subtle drop shadow under folder.
        self.fill_rounded_rect(
            Rect::new(ox + 3, oy + 26, 26, 3),
            1,
            Rgba::from_hex_alpha(0x000000, 28),
        );
        // Back tab and upper plate.
        let tab = Rect::new(ox + 2, oy + 4, 12, 6);
        self.fill_rounded_rect(tab, 2, back_c);
        let back = Rect::new(ox + 2, oy + 7, 28, 20);
        self.fill_rounded_rect(back, 2, back_c);
        self.stroke_rounded_rect(back, 2, border);
        self.draw_hline(ox + 4, ox + 12, oy + 4, border);
        self.put_px(ox + 3, oy + 5, border);
        self.draw_vline(ox + 2, oy + 6, oy + 25, border);
        self.draw_aa_line(
            (ox + 13) as f32,
            (oy + 4) as f32 + 0.5,
            (ox + 16) as f32,
            (oy + 7) as f32 + 0.5,
            0.55,
            border,
        );
        // Subtle white paper edge peeking out of folder.
        self.draw_hline(ox + 4, ox + 27, oy + 9, Rgba::from_hex_alpha(0xFFFFFF, 215));
        // Gradient front flap.
        let flap = Rect::new(ox + 2, oy + 10, 28, 17);
        self.fill_rounded_vgrad(flap, 2, top_c, bot_c);
        self.stroke_rounded_rect(flap, 2, border);
        self.draw_hline(ox + 4, ox + 27, oy + 11, Rgba::from_hex_alpha(0xFFFFFF, 165));
        self.draw_hline(ox + 4, ox + 27, oy + 25, shade_c);
    }

    fn draw_folder_icon_32(&mut self, ox: i32, oy: i32, style: FolderIconStyle) {
        let (border, back_c, top_c, bot_c, shade_c) = Self::folder_palette(style);
        self.draw_colored_folder_base_32(ox, oy, border, back_c, top_c, bot_c, shade_c);
    }

    fn draw_desktop_icon_32(&mut self, ox: i32, oy: i32) {
        // Blue monitor/screen folder icon at 32x32.
        self.fill_rounded_rect(
            Rect::new(ox + 6, oy + 27, 20, 3),
            1,
            Rgba::from_hex_alpha(0x000000, 28),
        );
        let bezel = Rect::new(ox + 2, oy + 4, 28, 19);
        self.fill_rounded_vgrad(bezel, 2, Rgba::from_hex(0x2864A8), Rgba::from_hex(0x163E70));
        self.stroke_rounded_rect(bezel, 2, Rgba::from_hex(0x102F57));
        // Vivid Windows 10/11 blue desktop wallpaper.
        let screen = Rect::new(ox + 4, oy + 6, 24, 15);
        self.fill_vgrad(screen, Rgba::from_hex(0x52C8FF), Rgba::from_hex(0x0078D4));
        // Stylized Fluent ribbon/bloom curve + mini desktop icon blocks.
        self.fill_rounded_rect(
            Rect::new(ox + 15, oy + 8, 11, 8),
            3,
            Rgba::from_hex_alpha(0xA6E3FF, 125),
        );
        self.fill_rect(Rect::new(ox + 6, oy + 8, 3, 3), Rgba::from_hex(0xF8D775));
        self.fill_rect(Rect::new(ox + 6, oy + 12, 3, 3), Rgba::from_hex(0xE0F4FF));
        // Bottom taskbar strip.
        self.fill_rect(Rect::new(ox + 4, oy + 18, 24, 3), Rgba::from_hex(0x0D305E));
        self.fill_rect(Rect::new(ox + 13, oy + 19, 6, 1), Rgba::from_hex(0x7CCBFF));
        // Stand neck and base.
        self.fill_rect(Rect::new(ox + 13, oy + 23, 6, 4), Rgba::from_hex(0x4E83BC));
        self.stroke_rect(Rect::new(ox + 13, oy + 23, 6, 4), Rgba::from_hex(0x1E4E8C));
        self.fill_rounded_rect(Rect::new(ox + 8, oy + 26, 16, 3), 1, Rgba::from_hex(0x3B70AD));
        self.stroke_rounded_rect(Rect::new(ox + 8, oy + 26, 16, 3), 1, Rgba::from_hex(0x1E4E8C));
    }

    fn draw_documents_icon_32(&mut self, ox: i32, oy: i32) {
        // Crisp white/blue document sheet folder icon at 32x32.
        self.draw_colored_folder_base_32(
            ox,
            oy,
            Rgba::from_hex(0x4679B0),
            Rgba::from_hex(0x9BC6F0),
            Rgba::from_hex(0xDCEBFF),
            Rgba::from_hex(0xB8D6F7),
            Rgba::from_hex(0x8FB9E6),
        );
        // Prominent white document sheet rising cleanly over the folder.
        let page = Rect::new(ox + 7, oy + 4, 18, 22);
        self.fill_rounded_rect(page, 2, Rgba::from_hex(0xFFFFFF));
        self.stroke_rounded_rect(page, 2, Rgba::from_hex(0x3B6EA5));
        // Crisp royal-blue header bar.
        self.fill_rect(Rect::new(ox + 9, oy + 7, 14, 3), Rgba::from_hex(0x0078D4));
        // Clean horizontal document text lines.
        for (ry, len) in [(13, 14), (16, 14), (19, 12), (22, 9)] {
            self.fill_rect(Rect::new(ox + 9, oy + ry, len, 2), Rgba::from_hex(0x90B0D0));
        }
    }

    fn draw_downloads_icon_32(&mut self, ox: i32, oy: i32) {
        // Authentic Windows 10/11 blue downward arrow folder icon at 32x32.
        self.draw_colored_folder_base_32(
            ox,
            oy,
            Rgba::from_hex(0x1D65B5),
            Rgba::from_hex(0x7EC0FA),
            Rgba::from_hex(0xD8EEFF),
            Rgba::from_hex(0x99CEFC),
            Rgba::from_hex(0x6EB0EC),
        );
        // Bold azure downward arrow shaft.
        let shaft = Rect::new(ox + 13, oy + 7, 6, 10);
        self.fill_vgrad(shaft, Rgba::from_hex(0x28A8FF), Rgba::from_hex(0x0067C0));
        self.stroke_rect(shaft, Rgba::from_hex(0x004B8D));
        // Crisp downward arrowhead triangle.
        for row in 0..7 {
            let half = 7 - row;
            let t = ((row * 255) / 6) as u8;
            let fill = Rgba::from_hex(0x1890F0).lerp(Rgba::from_hex(0x0058A8), t);
            self.draw_hline(ox + 15 - half, ox + 16 + half, oy + 16 + row, fill);
            self.put_px(ox + 15 - half, oy + 16 + row, Rgba::from_hex(0x004B8D));
            self.put_px(ox + 16 + half, oy + 16 + row, Rgba::from_hex(0x004B8D));
        }
        // Tray bar below arrow tip.
        self.fill_rect(Rect::new(ox + 9, oy + 23, 14, 2), Rgba::from_hex(0x004E98));
    }

    fn draw_music_icon_32(&mut self, ox: i32, oy: i32) {
        // Authentic Windows 10/11 pink/magenta musical note folder icon at 32x32.
        self.draw_colored_folder_base_32(
            ox,
            oy,
            Rgba::from_hex(0x9D174D),
            Rgba::from_hex(0xEC4899),
            Rgba::from_hex(0xF472B6),
            Rgba::from_hex(0xDB2777),
            Rgba::from_hex(0xBE185D),
        );
        let white = Rgba::from_hex(0xFFFFFF);
        // Angled top beam of double eighth note.
        self.draw_aa_line(
            (ox + 13) as f32,
            (oy + 14) as f32 + 0.5,
            (ox + 22) as f32,
            (oy + 12) as f32 + 0.5,
            1.2,
            white,
        );
        // Vertical stems.
        self.fill_rect(Rect::new(ox + 12, oy + 14, 2, 9), white);
        self.fill_rect(Rect::new(ox + 21, oy + 12, 2, 9), white);
        // Rounded oval noteheads.
        self.fill_rounded_rect(Rect::new(ox + 8, oy + 20, 6, 4), 2, white);
        self.fill_rounded_rect(Rect::new(ox + 17, oy + 18, 6, 4), 2, white);
    }

    fn draw_pictures_icon_32(&mut self, ox: i32, oy: i32) {
        // Authentic Windows 10/11 blue/teal mountain/sun photo folder icon at 32x32.
        self.draw_colored_folder_base_32(
            ox,
            oy,
            Rgba::from_hex(0x0E6B7D),
            Rgba::from_hex(0x14B8A6),
            Rgba::from_hex(0x38D4EA),
            Rgba::from_hex(0x0D9488),
            Rgba::from_hex(0x0F766E),
        );
        // Photo card inner sky.
        let inner = Rect::new(ox + 4, oy + 11, 24, 14);
        self.fill_vgrad(inner, Rgba::from_hex(0x52DDF2), Rgba::from_hex(0xC2F4FC));
        // Golden sun.
        self.fill_rounded_rect(Rect::new(ox + 21, oy + 13, 4, 4), 2, Rgba::from_hex(0xFFD43B));
        // Left dark-teal mountain peak.
        for row in 0..9 {
            let half = row;
            let y = oy + 16 + row;
            let x0 = (ox + 11 - half).max(ox + 4);
            let x1 = (ox + 11 + half).min(ox + 27);
            self.draw_hline(x0, x1, y, Rgba::from_hex(0x0F766E));
        }
        // Right brighter-teal mountain peak.
        for row in 0..7 {
            let half = row;
            let y = oy + 18 + row;
            let x0 = (ox + 20 - half).max(ox + 4);
            let x1 = (ox + 20 + half).min(ox + 27);
            self.draw_hline(x0, x1, y, Rgba::from_hex(0x14B8A6));
        }
    }

    fn draw_videos_icon_32(&mut self, ox: i32, oy: i32) {
        // Authentic Windows 10/11 purple/indigo filmstrip folder icon at 32x32.
        self.draw_colored_folder_base_32(
            ox,
            oy,
            Rgba::from_hex(0x4C1D95),
            Rgba::from_hex(0x7C3AED),
            Rgba::from_hex(0x8B5CF6),
            Rgba::from_hex(0x5B21B6),
            Rgba::from_hex(0x4C1D95),
        );
        // Deep indigo filmstrip rails on left and right.
        self.fill_rect(Rect::new(ox + 4, oy + 11, 4, 14), Rgba::from_hex(0x3B0764));
        self.fill_rect(Rect::new(ox + 24, oy + 11, 4, 14), Rgba::from_hex(0x3B0764));
        // Crisp lavender-white sprocket holes.
        for sy in [oy + 12, oy + 16, oy + 20, oy + 23] {
            self.fill_rect(Rect::new(ox + 5, sy, 2, 2), Rgba::from_hex(0xEDE9FE));
            self.fill_rect(Rect::new(ox + 25, sy, 2, 2), Rgba::from_hex(0xEDE9FE));
        }
        // Crisp white play triangle centered in the film frame.
        for d in 0..8 {
            let x = ox + 13 + d;
            let y0 = oy + 14 + d / 2;
            let y1 = oy + 22 - d / 2;
            if y0 <= y1 {
                self.draw_vline(x, y0, y1, Rgba::from_hex(0xFFFFFF));
            }
        }
    }

    fn draw_icon_32_native(&mut self, ox: i32, oy: i32, kind: ExplorerIconKind, style: FolderIconStyle) -> bool {
        match kind {
            ExplorerIconKind::Folder => {
                self.draw_folder_icon_32(ox, oy, style);
                true
            }
            ExplorerIconKind::Desktop => {
                self.draw_desktop_icon_32(ox, oy);
                true
            }
            ExplorerIconKind::Documents => {
                self.draw_documents_icon_32(ox, oy);
                true
            }
            ExplorerIconKind::Downloads => {
                self.draw_downloads_icon_32(ox, oy);
                true
            }
            ExplorerIconKind::Music => {
                self.draw_music_icon_32(ox, oy);
                true
            }
            ExplorerIconKind::Pictures => {
                self.draw_pictures_icon_32(ox, oy);
                true
            }
            ExplorerIconKind::Videos => {
                self.draw_videos_icon_32(ox, oy);
                true
            }
            _ => false,
        }
    }

    /// Draws a shell icon at `size x size` pixels (32x32, 36x36, etc.). Uses
    /// `provider` when available, otherwise renders a crisp native 32x32 or scaled built-in icon.
    fn draw_icon_sized(
        &mut self,
        ox: i32,
        oy: i32,
        size: i32,
        kind: ExplorerIconKind,
        style: FolderIconStyle,
        provider: Option<ExplorerIconProvider<'_>>,
    ) {
        if size <= 16 {
            self.draw_icon(ox, oy, kind, style, provider);
            return;
        }
        if let Some((rgba, sw, sh)) = Self::resolve_provider_sprite(kind, provider) {
            if self.blit_icon_sprite(ox, oy, size, rgba, sw, sh) {
                return;
            }
        }
        if size == 32 && self.draw_icon_32_native(ox, oy, kind, style) {
            return;
        }
        let mut tmp32 = Surface::new(32, 32);
        if tmp32.draw_icon_32_native(0, 0, kind, style) {
            self.blit_icon_sprite(ox, oy, size, &tmp32.pixels, 32, 32);
            return;
        }
        let mut tmp = Surface::new(16, 16);
        tmp.draw_icon(0, 0, kind, style, None);
        self.blit_icon_sprite(ox, oy, size, &tmp.pixels, 16, 16);
    }

    /// Draws a crisp 36x36 metallic Windows Hard Drive icon with an optional
    /// 4-pane Windows OS badge overlaid at the top-left corner (for `C:`).
    fn draw_large_hard_drive_icon(
        &mut self,
        ox: i32,
        oy: i32,
        is_os_drive: bool,
        era: ExplorerEra,
        provider: Option<ExplorerIconProvider<'_>>,
    ) {
        let blitted = if let Some(cb) = provider {
            if let Some((rgba, sw, sh)) = cb(ExplorerIconKind::HardDrive) {
                self.blit_icon_sprite(ox, oy, 36, rgba, sw, sh)
            } else {
                false
            }
        } else {
            false
        };
        if !blitted {
            // Subtle drop shadow under drive body.
            self.fill_rounded_rect(
                Rect::new(ox + 3, oy + 28, 30, 4),
                2,
                Rgba::from_hex_alpha(0x000000, 35),
            );
            // Perspective metallic top plate (trapezoid).
            for row in 0..10 {
                let inset = (9 - row) / 3;
                let y = oy + 9 + row;
                let t = ((row * 255) / 9) as u8;
                let fill = Rgba::from_hex(0xF4F7FA).lerp(Rgba::from_hex(0xCBD4DF), t);
                let x0 = ox + 3 + inset;
                let x1 = ox + 32 - inset;
                self.draw_hline(x0, x1, y, fill);
                self.put_px(x0, y, Rgba::from_hex(0x6D7B8C));
                self.put_px(x1, y, Rgba::from_hex(0x6D7B8C));
            }
            self.draw_hline(ox + 6, ox + 29, oy + 9, Rgba::from_hex(0x6D7B8C));
            // Subtle brushed platter highlight across top plate.
            self.draw_hline(ox + 8, ox + 27, oy + 12, Rgba::from_hex_alpha(0xFFFFFF, 190));

            // Front metallic drive bezel.
            let front = Rect::new(ox + 2, oy + 19, 32, 11);
            self.fill_rounded_vgrad(front, 2, Rgba::from_hex(0xE2E8F0), Rgba::from_hex(0x9FAAB8));
            self.stroke_rounded_rect(front, 2, Rgba::from_hex(0x526070));
            self.draw_hline(front.x + 2, front.right() - 3, front.y + 1, Rgba::from_hex_alpha(0xFFFFFF, 180));

            // Recessed front slot + green activity LED.
            let slot = Rect::new(ox + 5, oy + 23, 18, 3);
            self.fill_rect(slot, Rgba::from_hex(0x475361));
            self.draw_hline(slot.x, slot.right() - 1, slot.bottom(), Rgba::from_hex_alpha(0xFFFFFF, 140));
            self.fill_rect(Rect::new(ox + 26, oy + 23, 4, 3), Rgba::from_hex(0x2ECC40));
            self.stroke_rect(Rect::new(ox + 26, oy + 23, 4, 3), Rgba::from_hex(0x1E872B));
        }

        if is_os_drive {
            // Crisp 4-pane Windows OS badge at top-left of C: drive icon.
            let bx = ox + 1;
            let by = oy + 2;
            let (c1, c2, c3, c4) = match era {
                ExplorerEra::Win81_10Ribbon | ExplorerEra::Win11WinUi3 => (
                    Rgba::from_hex(0x00A4EF),
                    Rgba::from_hex(0x00A4EF),
                    Rgba::from_hex(0x0078D4),
                    Rgba::from_hex(0x0078D4),
                ),
                _ => (
                    Rgba::from_hex(0xF25022),
                    Rgba::from_hex(0x7FBA00),
                    Rgba::from_hex(0x00A4EF),
                    Rgba::from_hex(0xFFB900),
                ),
            };
            self.fill_rounded_rect(Rect::new(bx, by, 13, 13), 2, Rgba::from_hex(0xFFFFFF));
            self.stroke_rounded_rect(Rect::new(bx, by, 13, 13), 2, Rgba::from_hex(0x8FA4BA));
            self.fill_rect(Rect::new(bx + 2, by + 2, 4, 4), c1);
            self.fill_rect(Rect::new(bx + 7, by + 2, 4, 4), c2);
            self.fill_rect(Rect::new(bx + 2, by + 7, 4, 4), c3);
            self.fill_rect(Rect::new(bx + 7, by + 7, 4, 4), c4);
        }
    }

    /// Draws a crisp 14-16px anti-aliased vector icon for Explorer command bar / ribbon buttons.
    fn draw_cmd_icon(&mut self, ox: i32, oy: i32, cmd: &str, fg: Rgba, accent: Rgba) {
        let key = cmd.trim();
        if key.eq_ignore_ascii_case("+ new") || key.eq_ignore_ascii_case("new") {
            // Anti-aliased circle outline with crisp '+' inside.
            let cx = (ox + 7) as f32 + 0.5;
            let cy = (oy + 7) as f32 + 0.5;
            self.draw_aa_ring(cx, cy, 5.6, 0.55, accent);
            self.draw_aa_line(cx - 2.8, cy, cx + 2.8, cy, 0.55, accent);
            self.draw_aa_line(cx, cy - 2.8, cx, cy + 2.8, 0.55, accent);
        } else if key.eq_ignore_ascii_case("new folder") {
            // Warm yellow mini folder with crisp white-haloed '+' badge at top-right.
            self.draw_folder_icon(ox, oy, FolderIconStyle::Fluent);
            self.fill_rounded_rect(Rect::new(ox + 9, oy + 1, 7, 7), 2, Rgba::from_hex(0xFFFFFF));
            self.draw_hline(ox + 10, ox + 14, oy + 4, accent);
            self.draw_vline(ox + 12, oy + 2, oy + 6, accent);
        } else if key.eq_ignore_ascii_case("cut") {
            // Crisp scissors: two anti-aliased finger loops + crossing diagonal blades.
            self.draw_aa_ring((ox + 4) as f32 + 0.5, (oy + 12) as f32 + 0.2, 2.0, 0.5, fg);
            self.draw_aa_ring((ox + 11) as f32 + 0.5, (oy + 12) as f32 + 0.2, 2.0, 0.5, fg);
            self.draw_aa_line(
                (ox + 5) as f32 + 0.4,
                (oy + 10) as f32 + 0.2,
                (ox + 11) as f32 + 0.5,
                (oy + 2) as f32 + 0.4,
                0.55,
                fg,
            );
            self.draw_aa_line(
                (ox + 10) as f32 + 0.6,
                (oy + 10) as f32 + 0.2,
                (ox + 4) as f32 + 0.5,
                (oy + 2) as f32 + 0.4,
                0.55,
                fg,
            );
            self.fill_rect(Rect::new(ox + 7, oy + 6, 2, 2), accent);
        } else if key.eq_ignore_ascii_case("copy") {
            // Two overlapping rounded document sheets.
            let back = Rect::new(ox + 5, oy + 1, 9, 11);
            self.fill_rounded_rect(back, 1, Rgba::from_hex(0xFFFFFF));
            self.stroke_rounded_rect(back, 1, fg);
            let front = Rect::new(ox + 2, oy + 4, 9, 11);
            self.fill_rounded_rect(front, 1, Rgba::from_hex(0xFFFFFF));
            self.stroke_rounded_rect(front, 1, fg);
            self.draw_hline(ox + 4, ox + 8, oy + 7, accent);
            self.draw_hline(ox + 4, ox + 8, oy + 10, accent);
        } else if key.eq_ignore_ascii_case("paste") {
            // Clipboard with metallic top clip + white document sheet.
            let board = Rect::new(ox + 2, oy + 3, 11, 12);
            self.fill_rounded_rect(board, 1, Rgba::from_hex(0xDFC197));
            self.stroke_rounded_rect(board, 1, fg);
            let clip = Rect::new(ox + 5, oy + 1, 5, 3);
            self.fill_rect(clip, Rgba::from_hex(0xA4B2C2));
            self.stroke_rect(clip, fg);
            let sheet = Rect::new(ox + 4, oy + 5, 7, 8);
            self.fill_rect(sheet, Rgba::from_hex(0xFFFFFF));
            self.draw_hline(ox + 5, ox + 9, oy + 8, accent);
            self.draw_hline(ox + 5, ox + 9, oy + 10, accent);
        } else if key.eq_ignore_ascii_case("rename") {
            // Rounded input box with crisp I-beam text caret.
            let box_r = Rect::new(ox + 1, oy + 5, 14, 6);
            self.fill_rounded_rect(box_r, 1, Rgba::from_hex(0xFFFFFF));
            self.stroke_rounded_rect(box_r, 1, fg);
            self.draw_hline(ox + 3, ox + 7, oy + 8, fg);
            // I-beam caret.
            self.draw_vline(ox + 10, oy + 2, oy + 13, accent);
            self.draw_hline(ox + 8, ox + 12, oy + 2, accent);
            self.draw_hline(ox + 8, ox + 12, oy + 13, accent);
        } else if key.eq_ignore_ascii_case("delete")
            || key.eq_ignore_ascii_case("empty recycle bin")
        {
            // Crisp trash can with raised handle, overhang lid, and vertical ribs.
            self.draw_hline(ox + 6, ox + 9, oy + 2, fg);
            self.put_px(ox + 6, oy + 3, fg);
            self.put_px(ox + 9, oy + 3, fg);
            self.draw_hline(ox + 3, ox + 12, oy + 4, fg);
            self.draw_aa_line(
                (ox + 4) as f32 + 0.3,
                (oy + 5) as f32,
                (ox + 4) as f32 + 0.7,
                (oy + 13) as f32,
                0.5,
                fg,
            );
            self.draw_aa_line(
                (ox + 11) as f32 + 0.7,
                (oy + 5) as f32,
                (ox + 11) as f32 + 0.3,
                (oy + 13) as f32,
                0.5,
                fg,
            );
            self.draw_hline(ox + 5, ox + 11, oy + 13, fg);
            self.draw_vline(ox + 6, oy + 6, oy + 11, fg);
            self.draw_vline(ox + 9, oy + 6, oy + 11, fg);
        } else if key.eq_ignore_ascii_case("restore")
            || key.eq_ignore_ascii_case("restore all")
        {
            // Curved undo/restore arrow pointing back up-left.
            self.draw_aa_line(
                (ox + 4) as f32 + 0.5,
                (oy + 5) as f32 + 0.5,
                (ox + 11) as f32 + 0.5,
                (oy + 5) as f32 + 0.5,
                0.55,
                accent,
            );
            self.draw_aa_line(
                (ox + 11) as f32 + 0.5,
                (oy + 5) as f32 + 0.5,
                (ox + 11) as f32 + 0.5,
                (oy + 11) as f32 + 0.5,
                0.55,
                accent,
            );
            self.draw_aa_line(
                (ox + 6) as f32 + 0.5,
                (oy + 11) as f32 + 0.5,
                (ox + 11) as f32 + 0.5,
                (oy + 11) as f32 + 0.5,
                0.55,
                accent,
            );
            self.draw_aa_line(
                (ox + 4) as f32 + 0.5,
                (oy + 5) as f32 + 0.5,
                (ox + 6) as f32 + 0.5,
                (oy + 3) as f32 + 0.5,
                0.55,
                accent,
            );
            self.draw_aa_line(
                (ox + 4) as f32 + 0.5,
                (oy + 5) as f32 + 0.5,
                (ox + 6) as f32 + 0.5,
                (oy + 7) as f32 + 0.5,
                0.55,
                accent,
            );
        } else if key.eq_ignore_ascii_case("properties") {
            // Document sheet with blue header bar and property lines.
            let page = Rect::new(ox + 2, oy + 2, 12, 12);
            self.fill_rounded_rect(page, 1, Rgba::from_hex(0xFFFFFF));
            self.stroke_rounded_rect(page, 1, fg);
            self.fill_rect(Rect::new(ox + 3, oy + 3, 10, 3), accent);
            self.draw_hline(ox + 4, ox + 11, oy + 8, fg);
            self.draw_hline(ox + 4, ox + 9, oy + 11, fg);
        } else if key.eq_ignore_ascii_case("sort") {
            // Anti-aliased up arrow on left, down arrow on right.
            let lx = (ox + 5) as f32 + 0.5;
            let rx = (ox + 11) as f32 + 0.5;
            self.draw_aa_line(lx, (oy + 3) as f32 + 0.5, lx, (oy + 12) as f32 + 0.5, 0.55, fg);
            self.draw_aa_line(lx, (oy + 3) as f32 + 0.5, lx - 2.4, (oy + 5) as f32 + 0.9, 0.55, fg);
            self.draw_aa_line(lx, (oy + 3) as f32 + 0.5, lx + 2.4, (oy + 5) as f32 + 0.9, 0.55, fg);
            self.draw_aa_line(rx, (oy + 3) as f32 + 0.5, rx, (oy + 12) as f32 + 0.5, 0.55, accent);
            self.draw_aa_line(rx, (oy + 12) as f32 + 0.5, rx - 2.4, (oy + 10) as f32 + 0.1, 0.55, accent);
            self.draw_aa_line(rx, (oy + 12) as f32 + 0.5, rx + 2.4, (oy + 10) as f32 + 0.1, 0.55, accent);
        } else if key.eq_ignore_ascii_case("view") || key.eq_ignore_ascii_case("views") {
            // Crisp 2x2 grid/details icon with accent highlight.
            self.stroke_rounded_rect(Rect::new(ox + 2, oy + 2, 5, 5), 1, fg);
            self.stroke_rounded_rect(Rect::new(ox + 9, oy + 2, 5, 5), 1, accent);
            self.stroke_rounded_rect(Rect::new(ox + 2, oy + 9, 5, 5), 1, fg);
            self.stroke_rounded_rect(Rect::new(ox + 9, oy + 9, 5, 5), 1, fg);
        } else if key.eq_ignore_ascii_case("share") || key.eq_ignore_ascii_case("share with") {
            // Rounded open tray with anti-aliased outgoing arrow.
            self.draw_hline(ox + 2, ox + 7, oy + 4, fg);
            self.draw_vline(ox + 2, oy + 4, oy + 13, fg);
            self.draw_hline(ox + 2, ox + 12, oy + 13, fg);
            self.draw_vline(ox + 12, oy + 9, oy + 13, fg);
            self.draw_aa_line(
                (ox + 7) as f32 + 0.2,
                (oy + 9) as f32 + 0.2,
                (ox + 13) as f32 + 0.3,
                (oy + 3) as f32 + 0.3,
                0.6,
                accent,
            );
            self.draw_aa_line(
                (ox + 9) as f32 + 0.5,
                (oy + 3) as f32 + 0.3,
                (ox + 13) as f32 + 0.3,
                (oy + 3) as f32 + 0.3,
                0.55,
                accent,
            );
            self.draw_aa_line(
                (ox + 13) as f32 + 0.3,
                (oy + 3) as f32 + 0.3,
                (ox + 13) as f32 + 0.3,
                (oy + 7) as f32 + 0.1,
                0.55,
                accent,
            );
        } else if key.eq_ignore_ascii_case("organize") {
            // List/layout menu icon.
            self.stroke_rect(Rect::new(ox + 2, oy + 2, 12, 12), fg);
            self.draw_hline(ox + 4, ox + 11, oy + 5, accent);
            self.draw_hline(ox + 4, ox + 11, oy + 8, fg);
            self.draw_hline(ox + 4, ox + 9, oy + 11, fg);
        } else if key.eq_ignore_ascii_case("folders") {
            self.draw_folder_icon(ox, oy, FolderIconStyle::XpLuna);
        } else if key.eq_ignore_ascii_case("search") {
            self.draw_magnifying_glass(ox + 6, oy + 6, accent);
        } else if key.eq_ignore_ascii_case("pin") {
            self.draw_quick_access_icon(ox, oy);
        } else {
            // Subtle generic command icon.
            self.stroke_rect(Rect::new(ox + 3, oy + 3, 10, 10), fg);
            self.draw_hline(ox + 5, ox + 10, oy + 8, accent);
        }
    }
}

#[inline]
fn rounded_inset_top(dy: i32, r: i32) -> i32 {
    let dist = r - dy;
    let r2 = (r * r) as f32;
    let d2 = (dist * dist) as f32;
    let dx = (r2 - d2).max(0.0).sqrt();
    (r as f32 - dx).ceil().max(0.0) as i32
}

#[inline]
fn rounded_inset(dy: i32, h: i32, r: i32) -> i32 {
    if r <= 0 {
        return 0;
    }
    if dy < r {
        rounded_inset_top(dy, r)
    } else if dy >= h - r {
        rounded_inset_top(h - 1 - dy, r)
    } else {
        0
    }
}

#[inline]
fn is_hovered(hover: Option<(i32, i32)>, r: Rect) -> bool {
    hover.is_some_and(|(hx, hy)| r.contains_point(hx, hy))
}

/// Renders a single Navigation Pane tree row with strictly aligned non-overlapping geometry:
/// - `[indent_x .. indent_x + 12]`: crisp 1px pixel-snapped `>` / `v` chevron vertically centered
/// - `[indent_x + 15 .. indent_x + 31]`: 16x16 shell icon vertically centered
/// - `[indent_x + 36 .. pane_right - 6]`: label text vertically centered and clipped cleanly
#[allow(clippy::too_many_arguments)]
fn draw_nav_tree_row(
    s: &mut Surface,
    idx: usize,
    node: &NavTreeNode,
    row_r: Rect,
    pane_right: i32,
    indent_base_x: i32,
    indent_step: i32,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    caret_color: Rgba,
    caret_hover_color: Rgba,
    text_color: Rgba,
    style: TextStyle,
    folder_style: FolderIconStyle,
) {
    let indent_x = indent_base_x + (node.depth as i32) * indent_step;
    let caret_cy = row_r.y + row_r.h / 2;
    let caret_r = Rect::new(
        indent_x,
        row_r.y + (row_r.h - 12).max(0) / 2,
        12,
        12.min(row_r.h),
    );
    if node.has_children {
        let c = if is_hovered(vm.hover_pos, caret_r) {
            caret_hover_color
        } else {
            caret_color
        };
        s.draw_nav_caret(indent_x + 6, caret_cy, node.expanded, c);
        zones
            .nav_caret_rects
            .push((idx, node.path.clone(), caret_r));
    }

    let icon_x = indent_x + 15;
    let icon_y = row_r.y + (row_r.h - 16).max(0) / 2;
    let icon_r = Rect::new(icon_x, icon_y, 16, 16);
    let icon_kind = explorer_icon_kind_for_nav(&node.label, &node.path);
    s.draw_icon(icon_x, icon_y, icon_kind, folder_style, cfg.icon_provider);
    zones
        .nav_icon_rects
        .push((idx, node.path.clone(), icon_r));

    let label_x = indent_x + 36;
    let label_y = row_r.y + (row_r.h - 11).max(0) / 2;
    let label_max_x = (pane_right - 6).max(label_x);
    s.draw_text(label_x, label_y, &node.label, text_color, style, label_max_x);

    zones.nav_rects.push((idx, row_r));
    zones
        .nav_node_paths
        .push((idx, node.path.clone(), row_r));
}

#[allow(clippy::too_many_arguments)]
fn draw_details_list_view(
    s: &mut Surface,
    list_rect: Rect,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    columns: [&str; 4],
    size_second: bool,
    header_bg_top: Rgba,
    header_bg_bot: Rgba,
    header_border: Rgba,
    row_h: i32,
    sel_bg: Rgba,
    sel_border: Option<Rgba>,
    sel_fg: Rgba,
    hover_bg: Rgba,
    folder_style: FolderIconStyle,
    rounded_rows: u8,
    sort_col: usize,
    sort_asc: bool,
) {
    if list_rect.w < 20 || list_rect.h < 24 {
        return;
    }
    let header_h = 22.min(list_rect.h / 3).max(16);
    let header_r = Rect::new(list_rect.x, list_rect.y, list_rect.w, header_h);
    s.fill_vgrad(header_r, header_bg_top, header_bg_bot);
    s.draw_hline(header_r.x, header_r.right() - 1, header_r.bottom() - 1, header_border);

    let widths = cfg.resolved_col_widths(list_rect.w);
    let col_x = [
        list_rect.x,
        list_rect.x + widths[0],
        list_rect.x + widths[0] + widths[1],
        list_rect.x + widths[0] + widths[1] + widths[2],
    ];
    let col_r = [col_x[1], col_x[2], col_x[3], list_rect.right()];

    let in_recycle_bin = is_recycle_bin_path(vm.current_path);
    let eff_columns = if in_recycle_bin {
        if size_second {
            ["Name", "Size", "Original Location", "Date Deleted"]
        } else {
            ["Name", "Date Deleted", "Original Location", "Size"]
        }
    } else {
        columns
    };
    let hdr_style = TextStyle::regular(11.0);
    let hdr_ty = header_r.y + (header_h - 11).max(0) / 2;
    let chevron_cy = header_r.y + header_h / 2;
    let chevron_color = Rgba::from_hex(0x4A4A4A);
    let resizing_idx = cfg.resizing_col_idx();
    for i in 0..4 {
        // Map visual column index to logical sort column (0=Name, 1=Date, 2=Type, 3=Size).
        let logical_col = if size_second {
            match i {
                1 => 3,
                3 => 1,
                other => other,
            }
        } else {
            i
        };
        let hdr_col_rect = Rect::new(col_x[i], header_r.y, (col_r[i] - col_x[i]).max(1), header_h);
        zones.column_header_rects.push((logical_col, hdr_col_rect));

        let on_divider = (i > 0
            && is_hovered(vm.hover_pos, Rect::new(col_x[i] - 3, header_r.y, 6, header_h)))
            || (i < 3
                && is_hovered(
                    vm.hover_pos,
                    Rect::new(col_r[i] - 3, header_r.y, 6, header_h),
                ));
        if is_hovered(vm.hover_pos, hdr_col_rect) && !on_divider {
            let fill_r = Rect::new(
                hdr_col_rect.x,
                hdr_col_rect.y,
                hdr_col_rect.w,
                (hdr_col_rect.h - 1).max(1),
            );
            s.fill_rect(fill_r, hover_bg);
        }

        let is_active_sort = logical_col == sort_col;
        let text_max_x = if is_active_sort && hdr_col_rect.w >= 24 {
            col_r[i] - 18
        } else {
            col_r[i] - 6
        };
        s.draw_text(
            col_x[i] + 6,
            hdr_ty,
            eff_columns[i],
            Rgba::from_hex(0x333333),
            hdr_style,
            text_max_x,
        );
        if is_active_sort && hdr_col_rect.w >= 16 {
            s.draw_sort_chevron(col_r[i] - 10, chevron_cy, sort_asc, chevron_color);
        }
        if i > 0 {
            let div_idx = i - 1;
            let div_x = col_x[i];
            let div_rect = Rect::new(div_x - 3, header_r.y, 6, header_h);
            zones.col_divider_rects[div_idx] = div_rect;
            let div_active =
                resizing_idx == Some(div_idx) || is_hovered(vm.hover_pos, div_rect);
            let div_color = if div_active {
                Rgba::from_hex(0x0067C0)
            } else {
                header_border
            };
            s.draw_vline(div_x, header_r.y + 2, header_r.bottom() - 3, div_color);
        }
    }

    let body_r = Rect::new(
        list_rect.x,
        header_r.bottom(),
        list_rect.w,
        (list_rect.bottom() - header_r.bottom()).max(0),
    );
    let row_style = TextStyle::regular(11.0);
    let scroll = vm.scroll_y.max(0);
    for (idx, item) in vm.items.iter().enumerate() {
        let ry = body_r.y + (idx as i32) * row_h - scroll;
        if ry + row_h <= body_r.y {
            continue;
        }
        if ry >= body_r.bottom() {
            break;
        }
        let row_rect = Rect::new(
            body_r.x + if rounded_rows > 0 { 4 } else { 0 },
            ry,
            (body_r.w - if rounded_rows > 0 { 8 } else { 0 }).max(1),
            row_h.min(body_r.bottom() - ry),
        );
        let hovered = is_hovered(vm.hover_pos, row_rect);
        if item.selected {
            if rounded_rows > 0 {
                s.fill_rounded_rect(row_rect, rounded_rows, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rounded_rect(row_rect, rounded_rows, sb);
                }
            } else {
                s.fill_rect(row_rect, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rect(row_rect, sb);
                }
            }
        } else if hovered {
            if rounded_rows > 0 {
                s.fill_rounded_rect(row_rect, rounded_rows, hover_bg);
            } else {
                s.fill_rect(row_rect, hover_bg);
            }
        }

        let is_cut_source = cfg
            .nav
            .and_then(|n| n.clipboard_entry.as_ref())
            .is_some_and(|(clip_path, is_cut)| {
                *is_cut
                    && clip_path
                        .eq_ignore_ascii_case(&join_explorer_path(vm.current_path, &item.name))
            });
        let fg = if is_cut_source {
            Rgba::from_hex(0x888888)
        } else if item.selected {
            sel_fg
        } else {
            Rgba::from_hex(0x1A1A1A)
        };
        let sub_fg = if is_cut_source {
            Rgba::from_hex(0x999999)
        } else if item.selected {
            sel_fg
        } else {
            Rgba::from_hex(0x555555)
        };

        let icon_y = row_rect.y + (row_rect.h - 16).max(0) / 2;
        let icon_kind = explorer_icon_kind_for_item(item);
        s.draw_icon(
            row_rect.x + 6,
            icon_y,
            icon_kind,
            folder_style,
            cfg.icon_provider,
        );

        let ty = row_rect.y + (row_rect.h - 11).max(0) / 2;
        let active_rename = cfg
            .nav
            .and_then(|n| n.inline_rename.as_ref())
            .filter(|r| r.original_name.eq_ignore_ascii_case(&item.name));
        if let Some(rename) = active_rename {
            let edit_x = row_rect.x + 24;
            let edit_w = (col_r[0] - edit_x - 4).max(40);
            let edit_r = Rect::new(edit_x, row_rect.y + 1, edit_w, (row_rect.h - 2).max(14));
            let border_col = match vm.era {
                ExplorerEra::Win11WinUi3 => Rgba::from_hex(0x0067C0),
                ExplorerEra::Win81_10Ribbon => Rgba::from_hex(0x0078D4),
                ExplorerEra::Win7Aero | ExplorerEra::WinXpLuna => Rgba::from_hex(0x3399FF),
                ExplorerEra::Classic9x2k | ExplorerEra::Win31FileManager => {
                    Rgba::from_hex(0x0A246A)
                }
            };
            s.fill_rect(edit_r, Rgba::from_hex(0xFFFFFF));
            s.stroke_rect(edit_r, border_col);
            let text_x = edit_r.x + 3;
            let text_max = edit_r.right() - 3;
            if let Some((sel_s, sel_e)) = rename.selection {
                if sel_e > sel_s {
                    let prefix: String = rename.buffer.chars().take(sel_s).collect();
                    let selected_str: String = rename
                        .buffer
                        .chars()
                        .skip(sel_s)
                        .take(sel_e - sel_s)
                        .collect();
                    let sx = text_x + measure_text_px(&prefix, row_style);
                    let sw = measure_text_px(&selected_str, row_style).max(2);
                    let sel_r = Rect::new(
                        sx,
                        edit_r.y + 2,
                        sw.min((text_max - sx).max(0)),
                        (edit_r.h - 4).max(10),
                    );
                    s.fill_rect(sel_r, Rgba::from_hex(0x0078D7));
                }
            }
            s.draw_text(
                text_x,
                ty,
                &rename.buffer,
                Rgba::from_hex(0x111111),
                row_style,
                text_max,
            );
            let caret_prefix: String = rename.buffer.chars().take(rename.caret).collect();
            let caret_x = (text_x + measure_text_px(&caret_prefix, row_style))
                .min(edit_r.right() - 2);
            s.draw_vline(caret_x, edit_r.y + 2, edit_r.bottom() - 3, Rgba::from_hex(0x111111));
        } else {
            s.draw_text(row_rect.x + 26, ty, &item.name, fg, row_style, col_r[0] - 6);
        }

        if size_second {
            // Classic / XP order: Name | Size | Type | Date Modified
            let sz_w = measure_text_px(&item.size_label, row_style);
            let sz_x = (col_r[1] - 8 - sz_w).max(col_x[1] + 4);
            s.draw_text(sz_x, ty, &item.size_label, sub_fg, row_style, col_r[1] - 4);
            s.draw_text(col_x[2] + 6, ty, &item.item_type, sub_fg, row_style, col_r[2] - 6);
            s.draw_text(col_x[3] + 6, ty, &item.date_modified, sub_fg, row_style, col_r[3] - 6);
        } else {
            // Win7 / Win10 / Win11 order: Name | Date modified | Type | Size
            s.draw_text(col_x[1] + 6, ty, &item.date_modified, sub_fg, row_style, col_r[1] - 6);
            s.draw_text(col_x[2] + 6, ty, &item.item_type, sub_fg, row_style, col_r[2] - 6);
            let sz_w = measure_text_px(&item.size_label, row_style);
            let sz_x = (col_r[3] - 8 - sz_w).max(col_x[3] + 4);
            s.draw_text(sz_x, ty, &item.size_label, sub_fg, row_style, col_r[3] - 4);
        }

        zones.item_rects.push((idx, row_rect));
    }
}

fn this_pc_target_path_for_item(item: &ExplorerItem) -> String {
    let lower = item.name.to_ascii_lowercase();
    if lower.starts_with("local disk (c:)") || lower == "c:\\" {
        return "C:\\".to_string();
    }
    if let Some(pos) = item.name.find("(:") {
        let _ = pos;
    }
    if let Some(open) = item.name.rfind('(') {
        let rest = &item.name[open + 1..];
        let b = rest.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            return format!("{}:\\", (b[0] as char).to_ascii_uppercase());
        }
    }
    match lower.as_str() {
        "desktop" => "Desktop".to_string(),
        "documents" | "my documents" => "C:\\Users\\user\\Documents".to_string(),
        "downloads" => "C:\\Users\\user\\Downloads".to_string(),
        "music" => "C:\\Users\\user\\Music".to_string(),
        "pictures" => "C:\\Users\\user\\Pictures".to_string(),
        "videos" => "C:\\Users\\user\\Videos".to_string(),
        _ => item.name.clone(),
    }
}

/// Parses `"<free> free of <total>"` (case-insensitive) into a used percentage `0..=100`.
fn parse_drive_free_of_percent(size_label: &str) -> Option<u8> {
    let sb = size_label.as_bytes();
    let needle = b" free of ";
    let pos = sb
        .windows(needle.len())
        .position(|w| w.eq_ignore_ascii_case(needle))?;
    let free_str = size_label[..pos].trim();
    let total_str = size_label[pos + needle.len()..].trim();
    let free_bytes = parse_size_bytes(free_str);
    let total_bytes = parse_size_bytes(total_str);
    if total_bytes == 0 || free_bytes > total_bytes {
        return None;
    }
    let used_bytes = total_bytes - free_bytes;
    let pct = (((used_bytes as u128) * 100) / (total_bytes as u128)).min(100) as u8;
    Some(pct)
}

/// Returns `(used_percent, sublabel, target_path, is_os_drive)` for a drive item.
fn drive_tile_metrics(item: &ExplorerItem) -> (u8, String, String, bool) {
    let is_c = contains_ignore_ascii_case(&item.name, "(c:)")
        || item.name.eq_ignore_ascii_case("c:\\");
    let target = if is_c {
        "C:\\".to_string()
    } else {
        this_pc_target_path_for_item(item)
    };
    if let Some(used_pct) = parse_drive_free_of_percent(&item.size_label) {
        return (used_pct, item.size_label.clone(), target, is_c);
    }
    if is_c {
        return (67, "42.8 GB free of 128 GB".to_string(), target, true);
    }
    let total = if item.size_label.is_empty() {
        "128 GB"
    } else {
        item.size_label.as_str()
    };
    (50, format!("64.0 GB free of {total}"), target, false)
}

#[allow(clippy::too_many_arguments)]
fn draw_this_pc_group_header(
    s: &mut Surface,
    list_rect: Rect,
    y: i32,
    group_key: &str,
    title: &str,
    collapsed: bool,
    vm: &ExplorerViewModel<'_>,
    zones: &mut ExplorerHitZones,
    title_color: Rgba,
    rule_color: Rgba,
    hover_bg: Rgba,
) -> i32 {
    let hdr_h = 24;
    if y + hdr_h <= list_rect.y || y >= list_rect.bottom() {
        return y + hdr_h;
    }
    let hdr_r = Rect::new(
        list_rect.x + 8,
        y,
        (list_rect.w - 16).max(20),
        hdr_h.min(list_rect.bottom() - y),
    );
    if is_hovered(vm.hover_pos, hdr_r) {
        s.fill_rounded_rect(hdr_r, 3, hover_bg);
    }
    let cy = hdr_r.y + hdr_h / 2;
    s.draw_nav_caret(hdr_r.x + 8, cy, !collapsed, Rgba::from_hex(0x666666));
    let style = TextStyle::regular(11.5);
    let tx = hdr_r.x + 20;
    let ty = hdr_r.y + (hdr_h - 12).max(0) / 2;
    s.draw_text(tx, ty, title, title_color, style, hdr_r.right() - 8);
    let tw = measure_text_px(title, style);
    let rule_x0 = tx + tw + 8;
    let rule_x1 = hdr_r.right() - 6;
    if rule_x1 > rule_x0 + 4 {
        s.draw_hline(rule_x0, rule_x1, cy, rule_color);
    }
    zones.group_header_rects.push((group_key.to_string(), hdr_r));
    y + hdr_h
}

/// Renders authentic Windows `This PC` / `My Computer` Grouped Tiles view with
/// collapsible `Folders (6)` (on Win 8.1/10) and `Devices and drives (2)` with
/// horizontal disk utilization progress bars (`#26A0DA` blue, `#DA2626` red >= 90%).
#[allow(clippy::too_many_arguments)]
fn draw_this_pc_grouped_tiles_view(
    s: &mut Surface,
    list_rect: Rect,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    folder_style: FolderIconStyle,
    rounded_tiles: u8,
) {
    if list_rect.w < 40 || list_rect.h < 32 {
        return;
    }
    let title_color = match vm.era {
        ExplorerEra::Win11WinUi3 => Rgba::from_hex(0x1A1A1A),
        ExplorerEra::Classic9x2k => Rgba::from_hex(0x000000),
        _ => Rgba::from_hex(0x1E395B),
    };
    let rule_color = match vm.era {
        ExplorerEra::Win11WinUi3 => Rgba::from_hex(0xE5E5E5),
        ExplorerEra::Win81_10Ribbon => Rgba::from_hex(0xD9D9D9),
        ExplorerEra::Win7Aero => Rgba::from_hex(0xCEDBE8),
        _ => Rgba::from_hex(0xACA899),
    };
    let hover_bg = Rgba::from_hex(0xE5F3FF);
    let hover_bdr = Rgba::from_hex(0x99D1FF);
    let sel_bg = Rgba::from_hex(0xCCE8FF);
    let sel_bdr = Rgba::from_hex(0x99D1FF);

    let mut folders: Vec<(usize, &ExplorerItem)> = Vec::new();
    let mut drives: Vec<(usize, &ExplorerItem)> = Vec::new();
    for (idx, item) in vm.items.iter().enumerate() {
        if explorer_icon_kind_for_item(item) == ExplorerIconKind::HardDrive {
            drives.push((idx, item));
        } else {
            folders.push((idx, item));
        }
    }

    let scroll = vm.scroll_y.max(0);
    let mut cur_y = list_rect.y + 8 - scroll;
    let pad_x = list_rect.x + 16;
    let avail_w = (list_rect.w - 32).max(120);
    let name_style = TextStyle::regular(11.0);
    let sub_style = TextStyle::regular(10.0);

    // Group 1: Folders (6) on Win 8.1/10/11 (authentic Windows This PC special folder grid).
    let show_folders_group = matches!(
        vm.era,
        ExplorerEra::Win81_10Ribbon | ExplorerEra::Win11WinUi3
    ) && !folders.is_empty();
    if show_folders_group {
        let collapsed = cfg.is_group_collapsed("Folders");
        let hdr_title = format!("Folders ({})", folders.len());
        cur_y = draw_this_pc_group_header(
            s,
            list_rect,
            cur_y,
            "Folders",
            &hdr_title,
            collapsed,
            vm,
            zones,
            title_color,
            rule_color,
            hover_bg,
        );
        cur_y += 4;
        if !collapsed {
            let tile_w = 168.min(avail_w);
            let tile_h = 44;
            let gap_x = 10;
            let gap_y = 8;
            let cols = ((avail_w + gap_x) / (tile_w + gap_x)).max(1) as usize;
            for (slot, &(item_idx, item)) in folders.iter().enumerate() {
                let col = (slot % cols) as i32;
                let row = (slot / cols) as i32;
                let tx = pad_x + col * (tile_w + gap_x);
                let ty = cur_y + row * (tile_h + gap_y);
                if ty + tile_h <= list_rect.y {
                    continue;
                }
                if ty >= list_rect.bottom() {
                    break;
                }
                let tr = Rect::new(tx, ty, tile_w, tile_h.min(list_rect.bottom() - ty));
                let hovered = is_hovered(vm.hover_pos, tr);
                if item.selected {
                    if rounded_tiles > 0 {
                        s.fill_rounded_rect(tr, rounded_tiles, sel_bg);
                        s.stroke_rounded_rect(tr, rounded_tiles, sel_bdr);
                    } else {
                        s.fill_rect(tr, sel_bg);
                        s.stroke_rect(tr, sel_bdr);
                    }
                } else if hovered {
                    if rounded_tiles > 0 {
                        s.fill_rounded_rect(tr, rounded_tiles, hover_bg);
                        s.stroke_rounded_rect(tr, rounded_tiles, hover_bdr);
                    } else {
                        s.fill_rect(tr, hover_bg);
                        s.stroke_rect(tr, hover_bdr);
                    }
                }
                let kind = explorer_icon_kind_for_item(item);
                if tr.h >= 34 {
                    s.draw_icon_sized(
                        tr.x + 6,
                        tr.y + (tr.h - 32).max(0) / 2,
                        32,
                        kind,
                        folder_style,
                        cfg.icon_provider,
                    );
                }
                let label_y = tr.y + (tr.h - 11).max(0) / 2;
                s.draw_text(
                    tr.x + 44,
                    label_y,
                    &item.name,
                    Rgba::from_hex(0x1A1A1A),
                    name_style,
                    tr.right() - 6,
                );
                let target_path = this_pc_target_path_for_item(item);
                zones
                    .this_pc_tile_rects
                    .push((item_idx, target_path, tr));
                zones.item_rects.push((item_idx, tr));
            }
            let num_rows = folders.len().div_ceil(cols) as i32;
            cur_y += num_rows * (tile_h + gap_y) + 8;
        } else {
            cur_y += 6;
        }
    }

    // Group 2: Devices and drives (2) with authentic horizontal disk utilization bars.
    if !drives.is_empty() {
        let collapsed = cfg.is_group_collapsed("Devices and drives");
        let hdr_title = format!("Devices and drives ({})", drives.len());
        cur_y = draw_this_pc_group_header(
            s,
            list_rect,
            cur_y,
            "Devices and drives",
            &hdr_title,
            collapsed,
            vm,
            zones,
            title_color,
            rule_color,
            hover_bg,
        );
        cur_y += 6;
        if !collapsed {
            let tile_w = 236.min(avail_w);
            let tile_h = 56;
            let gap_x = 12;
            let gap_y = 10;
            let cols = ((avail_w + gap_x) / (tile_w + gap_x)).max(1) as usize;
            for (slot, &(item_idx, item)) in drives.iter().enumerate() {
                let col = (slot % cols) as i32;
                let row = (slot / cols) as i32;
                let tx = pad_x + col * (tile_w + gap_x);
                let ty = cur_y + row * (tile_h + gap_y);
                if ty + tile_h <= list_rect.y {
                    continue;
                }
                if ty >= list_rect.bottom() {
                    break;
                }
                let tr = Rect::new(tx, ty, tile_w, tile_h.min(list_rect.bottom() - ty));
                let hovered = is_hovered(vm.hover_pos, tr);
                if item.selected {
                    if rounded_tiles > 0 {
                        s.fill_rounded_rect(tr, rounded_tiles, sel_bg);
                        s.stroke_rounded_rect(tr, rounded_tiles, sel_bdr);
                    } else {
                        s.fill_rect(tr, sel_bg);
                        s.stroke_rect(tr, sel_bdr);
                    }
                } else if hovered {
                    if rounded_tiles > 0 {
                        s.fill_rounded_rect(tr, rounded_tiles, hover_bg);
                        s.stroke_rounded_rect(tr, rounded_tiles, hover_bdr);
                    } else {
                        s.fill_rect(tr, hover_bg);
                        s.stroke_rect(tr, hover_bdr);
                    }
                }

                let (used_pct, sublabel, target_path, is_os_drive) = drive_tile_metrics(item);

                // Left: crisp 36x36 Hard Drive icon with Windows OS badge on C:.
                if tr.h >= 38 {
                    s.draw_large_hard_drive_icon(
                        tr.x + 8,
                        tr.y + (tr.h - 36).max(0) / 2,
                        is_os_drive,
                        vm.era,
                        cfg.icon_provider,
                    );
                }

                // Right top: Drive label (`Local Disk (C:)`).
                let rx = tr.x + 52;
                s.draw_text(
                    rx,
                    tr.y + 6,
                    &item.name,
                    Rgba::from_hex(0x1A1A1A),
                    name_style,
                    tr.right() - 6,
                );

                // Right middle: authentic horizontal Disk Utilization Progress Bar (150x14).
                let bar_w = 150.min((tr.right() - rx - 8).max(24));
                if tr.h >= 38 && bar_w >= 24 {
                    let bar_r = Rect::new(rx, tr.y + 22, bar_w, 14);
                    s.fill_rect(bar_r, Rgba::from_hex(0xE6E6E6));
                    let fill_color = if used_pct >= 90 {
                        Rgba::from_hex(0xDA2626)
                    } else {
                        Rgba::from_hex(0x26A0DA)
                    };
                    let inner_w = (bar_r.w - 2).max(0);
                    let fill_w = ((inner_w * (used_pct as i32)) / 100).clamp(0, inner_w);
                    if fill_w > 0 {
                        s.fill_rect(
                            Rect::new(bar_r.x + 1, bar_r.y + 1, fill_w, bar_r.h - 2),
                            fill_color,
                        );
                    }
                    s.stroke_rect(bar_r, Rgba::from_hex(0xBCBCBC));
                }

                // Right bottom: muted gray free-space sublabel.
                if tr.h >= 50 {
                    s.draw_text(
                        rx,
                        tr.y + 40,
                        &sublabel,
                        Rgba::from_hex(0x666666),
                        sub_style,
                        tr.right() - 6,
                    );
                }

                zones
                    .this_pc_tile_rects
                    .push((item_idx, target_path, tr));
                zones.item_rects.push((item_idx, tr));
            }
        }
    }
}

/// Renders an ungrouped Tiles grid for non-`This PC` folders when `ExplorerViewMode::Tiles` is active.
#[allow(clippy::too_many_arguments)]
fn draw_tiles_grid_view(
    s: &mut Surface,
    list_rect: Rect,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sel_bg: Rgba,
    sel_border: Option<Rgba>,
    hover_bg: Rgba,
    folder_style: FolderIconStyle,
    rounded_tiles: u8,
) {
    if list_rect.w < 40 || list_rect.h < 32 {
        return;
    }
    let pad_x = list_rect.x + 12;
    let avail_w = (list_rect.w - 24).max(120);
    let tile_w = 210.min(avail_w);
    let tile_h = 48;
    let gap_x = 10;
    let gap_y = 8;
    let cols = ((avail_w + gap_x) / (tile_w + gap_x)).max(1) as usize;
    let scroll = vm.scroll_y.max(0);
    let name_style = TextStyle::regular(11.0);
    let sub_style = TextStyle::regular(10.0);

    for (idx, item) in vm.items.iter().enumerate() {
        let col = (idx % cols) as i32;
        let row = (idx / cols) as i32;
        let tx = pad_x + col * (tile_w + gap_x);
        let ty = list_rect.y + 10 + row * (tile_h + gap_y) - scroll;
        if ty + tile_h <= list_rect.y {
            continue;
        }
        if ty >= list_rect.bottom() {
            break;
        }
        let tr = Rect::new(tx, ty, tile_w, tile_h.min(list_rect.bottom() - ty));
        let hovered = is_hovered(vm.hover_pos, tr);
        if item.selected {
            if rounded_tiles > 0 {
                s.fill_rounded_rect(tr, rounded_tiles, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rounded_rect(tr, rounded_tiles, sb);
                }
            } else {
                s.fill_rect(tr, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rect(tr, sb);
                }
            }
        } else if hovered {
            if rounded_tiles > 0 {
                s.fill_rounded_rect(tr, rounded_tiles, hover_bg);
            } else {
                s.fill_rect(tr, hover_bg);
            }
        }
        if tr.h >= 34 {
            s.draw_icon_sized(
                tr.x + 6,
                tr.y + (tr.h - 32).max(0) / 2,
                32,
                explorer_icon_kind_for_item(item),
                folder_style,
                cfg.icon_provider,
            );
        }
        s.draw_text(
            tr.x + 44,
            tr.y + 8,
            &item.name,
            Rgba::from_hex(0x1A1A1A),
            name_style,
            tr.right() - 6,
        );
        if tr.h >= 36 {
            let meta = if item.size_label.is_empty() {
                item.item_type.as_str()
            } else {
                item.size_label.as_str()
            };
            s.draw_text(
                tr.x + 44,
                tr.y + 24,
                meta,
                Rgba::from_hex(0x666666),
                sub_style,
                tr.right() - 6,
            );
        }
        zones.item_rects.push((idx, tr));
    }
}

/// Renders a Large Icons grid (`86x76` cells with 32x32 icons and centered labels).
#[allow(clippy::too_many_arguments)]
fn draw_large_icons_view(
    s: &mut Surface,
    list_rect: Rect,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sel_bg: Rgba,
    sel_border: Option<Rgba>,
    hover_bg: Rgba,
    folder_style: FolderIconStyle,
    rounded_cells: u8,
) {
    if list_rect.w < 40 || list_rect.h < 32 {
        return;
    }
    let pad_x = list_rect.x + 12;
    let avail_w = (list_rect.w - 24).max(86);
    let cell_w = 88;
    let cell_h = 74;
    let gap_x = 10;
    let gap_y = 10;
    let cols = ((avail_w + gap_x) / (cell_w + gap_x)).max(1) as usize;
    let scroll = vm.scroll_y.max(0);
    let style = TextStyle::regular(10.5);

    for (idx, item) in vm.items.iter().enumerate() {
        let col = (idx % cols) as i32;
        let row = (idx / cols) as i32;
        let cx = pad_x + col * (cell_w + gap_x);
        let cy = list_rect.y + 10 + row * (cell_h + gap_y) - scroll;
        if cy + cell_h <= list_rect.y {
            continue;
        }
        if cy >= list_rect.bottom() {
            break;
        }
        let cr = Rect::new(cx, cy, cell_w, cell_h.min(list_rect.bottom() - cy));
        let hovered = is_hovered(vm.hover_pos, cr);
        if item.selected {
            if rounded_cells > 0 {
                s.fill_rounded_rect(cr, rounded_cells, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rounded_rect(cr, rounded_cells, sb);
                }
            } else {
                s.fill_rect(cr, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rect(cr, sb);
                }
            }
        } else if hovered {
            if rounded_cells > 0 {
                s.fill_rounded_rect(cr, rounded_cells, hover_bg);
            } else {
                s.fill_rect(cr, hover_bg);
            }
        }
        if cr.h >= 40 {
            let icon_kind = explorer_icon_kind_for_item(item);
            if icon_kind == ExplorerIconKind::HardDrive {
                let (_, _, _, is_os) = drive_tile_metrics(item);
                s.draw_large_hard_drive_icon(
                    cr.x + (cr.w - 36) / 2,
                    cr.y + 6,
                    is_os,
                    vm.era,
                    cfg.icon_provider,
                );
            } else {
                s.draw_icon_sized(
                    cr.x + (cr.w - 32) / 2,
                    cr.y + 8,
                    32,
                    icon_kind,
                    folder_style,
                    cfg.icon_provider,
                );
            }
        }
        if cr.h >= 56 {
            let tw = measure_text_px(&item.name, style).min(cr.w - 8);
            let tx = cr.x + (cr.w - tw).max(4) / 2;
            s.draw_text(tx, cr.y + 48, &item.name, Rgba::from_hex(0x1A1A1A), style, cr.right() - 4);
        }
        zones.item_rects.push((idx, cr));
    }
}

/// Renders a compact multi-column List view (`180px` wide columns of `20px` rows).
#[allow(clippy::too_many_arguments)]
fn draw_compact_list_view(
    s: &mut Surface,
    list_rect: Rect,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sel_bg: Rgba,
    sel_border: Option<Rgba>,
    sel_fg: Rgba,
    hover_bg: Rgba,
    folder_style: FolderIconStyle,
    rounded_rows: u8,
) {
    if list_rect.w < 40 || list_rect.h < 24 {
        return;
    }
    let row_h = 22;
    let col_w = 180.min(list_rect.w - 8).max(80);
    let rows_per_col = ((list_rect.h - 8) / row_h).max(1) as usize;
    let style = TextStyle::regular(11.0);

    for (idx, item) in vm.items.iter().enumerate() {
        let col = (idx / rows_per_col) as i32;
        let row = (idx % rows_per_col) as i32;
        let rx = list_rect.x + 4 + col * (col_w + 6);
        let ry = list_rect.y + 4 + row * row_h;
        if rx >= list_rect.right() - 12 {
            break;
        }
        let rr = Rect::new(rx, ry, col_w.min(list_rect.right() - rx - 4), row_h - 2);
        let hovered = is_hovered(vm.hover_pos, rr);
        if item.selected {
            if rounded_rows > 0 {
                s.fill_rounded_rect(rr, rounded_rows, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rounded_rect(rr, rounded_rows, sb);
                }
            } else {
                s.fill_rect(rr, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rect(rr, sb);
                }
            }
        } else if hovered {
            s.fill_rect(rr, hover_bg);
        }
        let fg = if item.selected {
            sel_fg
        } else {
            Rgba::from_hex(0x1A1A1A)
        };
        s.draw_icon(
            rr.x + 4,
            rr.y + (rr.h - 16).max(0) / 2,
            explorer_icon_kind_for_item(item),
            folder_style,
            cfg.icon_provider,
        );
        s.draw_text(
            rr.x + 24,
            rr.y + (rr.h - 11).max(0) / 2,
            &item.name,
            fg,
            style,
            rr.right() - 4,
        );
        zones.item_rects.push((idx, rr));
    }
}

/// Dispatches the main Explorer file area to the active [`ExplorerViewMode`].
#[allow(clippy::too_many_arguments)]
fn draw_explorer_items_view(
    s: &mut Surface,
    list_rect: Rect,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    columns: [&str; 4],
    size_second: bool,
    header_bg_top: Rgba,
    header_bg_bot: Rgba,
    header_border: Rgba,
    row_h: i32,
    sel_bg: Rgba,
    sel_border: Option<Rgba>,
    sel_fg: Rgba,
    hover_bg: Rgba,
    folder_style: FolderIconStyle,
    rounded_rows: u8,
    sort_col: usize,
    sort_asc: bool,
) {
    let effective_mode = match cfg.view_mode {
        ExplorerViewMode::Auto => {
            if is_this_pc_path(vm.current_path) && vm.era != ExplorerEra::Win31FileManager {
                ExplorerViewMode::Tiles
            } else {
                ExplorerViewMode::Details
            }
        }
        other => other,
    };

    match effective_mode {
        ExplorerViewMode::Tiles if is_this_pc_path(vm.current_path) => {
            draw_this_pc_grouped_tiles_view(
                s,
                list_rect,
                vm,
                cfg,
                zones,
                folder_style,
                rounded_rows,
            );
        }
        ExplorerViewMode::Tiles => {
            draw_tiles_grid_view(
                s,
                list_rect,
                vm,
                cfg,
                zones,
                sel_bg,
                sel_border,
                hover_bg,
                folder_style,
                rounded_rows,
            );
        }
        ExplorerViewMode::LargeIcons => {
            draw_large_icons_view(
                s,
                list_rect,
                vm,
                cfg,
                zones,
                sel_bg,
                sel_border,
                hover_bg,
                folder_style,
                rounded_rows,
            );
        }
        ExplorerViewMode::List => {
            draw_compact_list_view(
                s,
                list_rect,
                vm,
                cfg,
                zones,
                sel_bg,
                sel_border,
                sel_fg,
                hover_bg,
                folder_style,
                rounded_rows,
            );
        }
        ExplorerViewMode::Details | ExplorerViewMode::Auto => {
            draw_details_list_view(
                s,
                list_rect,
                vm,
                cfg,
                zones,
                columns,
                size_second,
                header_bg_top,
                header_bg_bot,
                header_border,
                row_h,
                sel_bg,
                sel_border,
                sel_fg,
                hover_bg,
                folder_style,
                rounded_rows,
                sort_col,
                sort_asc,
            );
        }
    }
}

/// Renders interactive breadcrumb segments and `>` / `v` chevron arrows inside `addr_r`,
/// recording exact hit rects into `zones.breadcrumb_segment_rects` and
/// `zones.breadcrumb_chevron_rects`.
#[allow(clippy::too_many_arguments)]
fn draw_breadcrumb_bar(
    s: &mut Surface,
    addr_r: Rect,
    raw_addr: &str,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    text_color: Rgba,
    chevron_color: Rgba,
    hover_bg: Rgba,
    hover_border: Rgba,
    rounded: u8,
) {
    let style = TextStyle::regular(11.0);
    let segs = breadcrumb_segments_for_path(raw_addr);
    let mut bx = addr_r.x + 26;
    let ty = addr_r.y + (addr_r.h - 11).max(0) / 2;
    let cy = addr_r.y + addr_r.h / 2;

    for (i, (seg, full_path)) in segs.iter().enumerate() {
        let sw = measure_text_px(seg, style).max(12);
        let seg_w = sw + 8;
        let chev_w = 14;
        if bx + seg_w > addr_r.right() - 6 {
            break;
        }
        let seg_r = Rect::new(bx, addr_r.y + 2, seg_w, (addr_r.h - 4).max(12));
        if is_hovered(vm.hover_pos, seg_r) {
            if rounded > 0 {
                s.fill_rounded_rect(seg_r, rounded, hover_bg);
                s.stroke_rounded_rect(seg_r, rounded, hover_border);
            } else {
                s.fill_rect(seg_r, hover_bg);
                s.stroke_rect(seg_r, hover_border);
            }
        }
        s.draw_text(seg_r.x + 4, ty, seg, text_color, style, seg_r.right() - 2);
        zones
            .breadcrumb_segment_rects
            .push((i, full_path.clone(), seg_r));
        bx += seg_w;

        if bx + chev_w <= addr_r.right() - 4 {
            let chev_r = Rect::new(bx, addr_r.y + 2, chev_w, (addr_r.h - 4).max(12));
            let is_open = cfg.open_breadcrumb_dropdown == Some(i);
            if is_open || is_hovered(vm.hover_pos, chev_r) {
                if rounded > 0 {
                    s.fill_rounded_rect(chev_r, rounded, hover_bg);
                    s.stroke_rounded_rect(chev_r, rounded, hover_border);
                } else {
                    s.fill_rect(chev_r, hover_bg);
                    s.stroke_rect(chev_r, hover_border);
                }
            }
            if is_open {
                s.draw_chevron_down(chev_r.x + chev_r.w / 2, cy, chevron_color);
            } else {
                s.draw_chevron_right(chev_r.x + chev_r.w / 2, cy, chevron_color);
            }
            zones.breadcrumb_chevron_rects.push((i, chev_r));
            bx += chev_w + 2;
        }
    }
}

/// Renders the floating sibling-folder dropdown menu below the open breadcrumb chevron.
fn draw_breadcrumb_dropdown_overlay(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
) {
    let Some(seg_idx) = cfg.open_breadcrumb_dropdown else {
        return;
    };
    let Some(&(_, chev_r)) = zones
        .breadcrumb_chevron_rects
        .iter()
        .find(|&&(idx, _)| idx == seg_idx)
    else {
        return;
    };
    let raw_addr = if vm.address_text.is_empty() {
        vm.current_path
    } else {
        vm.address_text
    };
    let siblings = explorer_sibling_folders(raw_addr, seg_idx, cfg.edition_id);
    if siblings.is_empty() {
        return;
    }

    let style = TextStyle::regular(11.0);
    let max_visible = siblings.len().min(10);
    let row_h = 22;
    let popup_w = 196.min((s.w - 8).max(80));
    let popup_h = (max_visible as i32) * row_h + 8;
    let px = chev_r.x.min((s.w - popup_w - 4).max(2)).max(2);
    let py = (chev_r.bottom() + 2).min((s.h - popup_h - 4).max(2));
    let popup_r = Rect::new(px, py, popup_w, popup_h.min(s.h - py - 2));

    let folder_style = match vm.era {
        ExplorerEra::Win31FileManager | ExplorerEra::Classic9x2k => FolderIconStyle::Classic,
        ExplorerEra::WinXpLuna => FolderIconStyle::XpLuna,
        ExplorerEra::Win7Aero | ExplorerEra::Win81_10Ribbon => FolderIconStyle::Aero,
        ExplorerEra::Win11WinUi3 => FolderIconStyle::Fluent,
    };

    // Subtle drop shadow + clean popup card.
    s.fill_rounded_rect(
        Rect::new(popup_r.x + 2, popup_r.y + 2, popup_r.w, popup_r.h),
        4,
        Rgba::from_hex_alpha(0x000000, 38),
    );
    s.fill_rounded_rect(popup_r, 4, Rgba::from_hex(0xFFFFFF));
    s.stroke_rounded_rect(popup_r, 4, Rgba::from_hex(0xB8C4D0));

    for (idx, (label, target_path)) in siblings.into_iter().take(max_visible).enumerate() {
        let ry = popup_r.y + 4 + (idx as i32) * row_h;
        if ry + row_h > popup_r.bottom() - 2 {
            break;
        }
        let item_r = Rect::new(popup_r.x + 4, ry, popup_r.w - 8, row_h - 2);
        if is_hovered(vm.hover_pos, item_r) {
            s.fill_rounded_rect(item_r, 3, Rgba::from_hex(0xE5F1FB));
        }
        s.draw_icon(
            item_r.x + 4,
            item_r.y + 2,
            explorer_icon_kind_for_nav(&label, &target_path),
            folder_style,
            cfg.icon_provider,
        );
        s.draw_text(
            item_r.x + 24,
            item_r.y + 4,
            &label,
            Rgba::from_hex(0x1A1A1A),
            style,
            item_r.right() - 4,
        );
        zones.breadcrumb_dropdown_rects.push((target_path, item_r));
    }
}

/// Renders authentic compact bottom-right view-mode icon toggles (Details list lines
/// icon + Large Icons grid icon) for Windows 8.1/10/11 status bars, or compact pane
/// toggle buttons for earlier eras.
fn draw_pane_toggle_buttons(
    s: &mut Surface,
    bar_r: Rect,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    active_bg: Rgba,
    active_border: Rgba,
    hover_bg: Rgba,
    fg: Rgba,
) {
    if matches!(vm.era, ExplorerEra::Win81_10Ribbon | ExplorerEra::Win11WinUi3) {
        if bar_r.w < 120 || bar_r.h < 14 {
            return;
        }
        let btn_w = 22;
        let btn_h = (bar_r.h - 4).clamp(14, 18);
        let by = bar_r.y + (bar_r.h - btn_h) / 2;
        let radius = if vm.era == ExplorerEra::Win11WinUi3 { 3 } else { 0 };
        let details_active = matches!(cfg.view_mode, ExplorerViewMode::Auto | ExplorerViewMode::Details);
        let grid_active = matches!(cfg.view_mode, ExplorerViewMode::LargeIcons | ExplorerViewMode::Tiles);

        let grid_r = Rect::new(bar_r.right() - 6 - btn_w, by, btn_w, btn_h);
        let details_r = Rect::new(grid_r.x - 2 - btn_w, by, btn_w, btn_h);

        // Details view toggle: compact horizontal list lines icon.
        if details_active {
            if radius > 0 {
                s.fill_rounded_rect(details_r, radius, active_bg);
                s.stroke_rounded_rect(details_r, radius, active_border);
            } else {
                s.fill_rect(details_r, active_bg);
                s.stroke_rect(details_r, active_border);
            }
        } else if is_hovered(vm.hover_pos, details_r) {
            if radius > 0 {
                s.fill_rounded_rect(details_r, radius, hover_bg);
            } else {
                s.fill_rect(details_r, hover_bg);
            }
        }
        let dx = details_r.x + (details_r.w - 12) / 2;
        let dy = details_r.y + (details_r.h - 10) / 2;
        s.stroke_rect(Rect::new(dx, dy, 12, 10), fg);
        for row in 0..3 {
            let ry = dy + 2 + row * 3;
            s.fill_rect(Rect::new(dx + 2, ry, 2, 1), fg);
            s.fill_rect(Rect::new(dx + 5, ry, 5, 1), fg);
        }
        zones.command_btns.push(("view_details".to_string(), details_r));

        // Large Icons / Thumbnails view toggle: compact 2x2 grid icon.
        if grid_active {
            if radius > 0 {
                s.fill_rounded_rect(grid_r, radius, active_bg);
                s.stroke_rounded_rect(grid_r, radius, active_border);
            } else {
                s.fill_rect(grid_r, active_bg);
                s.stroke_rect(grid_r, active_border);
            }
        } else if is_hovered(vm.hover_pos, grid_r) {
            if radius > 0 {
                s.fill_rounded_rect(grid_r, radius, hover_bg);
            } else {
                s.fill_rect(grid_r, hover_bg);
            }
        }
        let gx = grid_r.x + (grid_r.w - 10) / 2;
        let gy = grid_r.y + (grid_r.h - 10) / 2;
        for row in 0..2 {
            for col in 0..2 {
                s.stroke_rect(Rect::new(gx + col * 6, gy + row * 6, 4, 4), fg);
            }
        }
        zones.command_btns.push(("view_large_icons".to_string(), grid_r));
        return;
    }

    if bar_r.w < 190 || bar_r.h < 14 {
        return;
    }
    let style = TextStyle::regular(10.0);
    let btn_h = (bar_r.h - 4).clamp(12, 20);
    let by = bar_r.y + (bar_r.h - btn_h) / 2;
    let specs: [(&str, bool, u8); 3] = [
        ("Nav", cfg.show_nav_pane, 0),
        ("Details", cfg.show_details_pane, 1),
        ("Preview", cfg.show_preview_pane, 2),
    ];
    let mut right_x = bar_r.right() - 6;
    for &(label, active, kind) in specs.iter().rev() {
        let bw = (measure_text_px(label, style) + 12).max(34);
        let bx = right_x - bw;
        if bx < bar_r.x + 60 {
            break;
        }
        let br = Rect::new(bx, by, bw, btn_h);
        if active {
            s.fill_rounded_rect(br, 3, active_bg);
            s.stroke_rounded_rect(br, 3, active_border);
        } else if is_hovered(vm.hover_pos, br) {
            s.fill_rounded_rect(br, 3, hover_bg);
        }
        let ty = br.y + (br.h - 10).max(0) / 2;
        let tx = br.x + (br.w - measure_text_px(label, style)).max(2) / 2;
        s.draw_text(tx, ty, label, fg, style, br.right() - 2);
        match kind {
            0 => zones.nav_pane_toggle_btn = Some(br),
            1 => zones.details_pane_toggle_btn = Some(br),
            _ => zones.preview_pane_toggle_btn = Some(br),
        }
        right_x = bx - 4;
    }
}

/// Reserves and draws right-side Details and/or Preview panes, returning the remaining
/// rect for the main file list view.
#[allow(clippy::too_many_arguments)]
fn draw_right_side_panes(
    s: &mut Surface,
    content_r: Rect,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    show_right_details: bool,
    show_preview: bool,
    pane_bg: Rgba,
    border_c: Rgba,
    fg: Rgba,
    sub_fg: Rgba,
    folder_style: FolderIconStyle,
) -> Rect {
    if (!show_right_details && !show_preview) || content_r.w < 240 {
        return content_r;
    }
    let pane_w = ((content_r.w * 28) / 100).clamp(140, 220);
    let list_w = (content_r.w - pane_w).max(60);
    let pane_r = Rect::new(content_r.x + list_w, content_r.y, content_r.w - list_w, content_r.h);
    s.fill_rect(pane_r, pane_bg);
    s.draw_vline(pane_r.x, pane_r.y, pane_r.bottom() - 1, border_c);

    let style = TextStyle::regular(11.0);
    let bold_style = TextStyle::bold(11.0);
    let selected = vm.items.iter().find(|i| i.selected);

    let (prev_r, det_r) = if show_preview && show_right_details {
        let half = pane_r.h / 2;
        (
            Some(Rect::new(pane_r.x, pane_r.y, pane_r.w, half)),
            Some(Rect::new(pane_r.x, pane_r.y + half, pane_r.w, pane_r.h - half)),
        )
    } else if show_preview {
        (Some(pane_r), None)
    } else {
        (None, Some(pane_r))
    };

    if let Some(pr) = prev_r {
        s.draw_text(pr.x + 12, pr.y + 10, "Preview", fg, bold_style, pr.right() - 8);
        let card = Rect::new(pr.x + 12, pr.y + 30, (pr.w - 24).max(20), (pr.h - 42).clamp(24, 120));
        s.fill_rounded_rect(card, 4, Rgba::from_hex(0xFFFFFF));
        s.stroke_rounded_rect(card, 4, border_c);
        if let Some(item) = selected {
            let icon_kind = explorer_icon_kind_for_item(item);
            s.draw_icon(card.x + 10, card.y + 10, icon_kind, folder_style, cfg.icon_provider);
            s.draw_text(card.x + 32, card.y + 12, &item.name, fg, bold_style, card.right() - 6);
            if card.h >= 48 {
                s.draw_text(card.x + 10, card.y + 34, &item.item_type, sub_fg, style, card.right() - 6);
            }
        } else {
            s.draw_text(card.x + 10, card.y + 14, "Select a file to preview.", sub_fg, style, card.right() - 6);
        }
        zones.preview_pane_rect = Some(pr);
    }

    if let Some(dr) = det_r {
        if prev_r.is_some() {
            s.draw_hline(dr.x, dr.right() - 1, dr.y, border_c);
        }
        s.draw_text(dr.x + 12, dr.y + 10, "Details", fg, bold_style, dr.right() - 8);
        let title = selected.map(|i| i.name.as_str()).unwrap_or(vm.current_path);
        let kind = selected.map(|i| i.item_type.as_str()).unwrap_or("File folder");
        let date = selected.map(|i| i.date_modified.as_str()).unwrap_or("");
        let size = selected.map(|i| i.size_label.as_str()).unwrap_or("");
        let detail_icon = selected
            .map(explorer_icon_kind_for_item)
            .unwrap_or_else(|| explorer_icon_kind_for_nav(vm.current_path, vm.current_path));
        s.draw_icon(dr.x + 12, dr.y + 30, detail_icon, folder_style, cfg.icon_provider);
        s.draw_text(dr.x + 34, dr.y + 32, title, fg, bold_style, dr.right() - 8);
        if dr.h >= 68 {
            s.draw_text(dr.x + 12, dr.y + 54, kind, sub_fg, style, dr.right() - 8);
        }
        if dr.h >= 88 && !date.is_empty() {
            s.draw_text(dr.x + 12, dr.y + 72, date, sub_fg, style, dr.right() - 8);
        }
        if dr.h >= 106 && !size.is_empty() {
            s.draw_text(dr.x + 12, dr.y + 90, size, sub_fg, style, dr.right() - 8);
        }
        zones.details_pane_rect = Some(dr);
    }

    Rect::new(content_r.x, content_r.y, list_w, content_r.h)
}

/// Builds the list of Navigation Pane tree rows to render: uses `nav.visible_nav_tree_nodes`
/// in interactive mode, or maps `vm.nav_items` (with fallback) in legacy mode so existing
/// callers see exact 1:1 `nav_rects` counts.
fn collect_nav_rows(
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    fallback: &[&str],
) -> Vec<NavTreeNode> {
    if let Some(nav) = cfg.nav {
        return nav.visible_nav_tree_nodes(vm.era, cfg.edition_id);
    }
    let labels: &[&str] = if vm.nav_items.is_empty() {
        fallback
    } else {
        vm.nav_items
    };
    labels
        .iter()
        .map(|&lbl| {
            let path = match lbl {
                "Local Disk (C:)" => "C:\\".to_string(),
                "My Computer" | "Computer" => "This PC".to_string(),
                "My Documents" => "C:\\Users\\user\\Documents".to_string(),
                other => other.to_string(),
            };
            let has_children = !explorer_tree_children(&path, cfg.edition_id).is_empty();
            NavTreeNode {
                label: lbl.to_string(),
                path,
                depth: 0,
                has_children,
                expanded: false,
            }
        })
        .collect()
}

/// Era 1: Windows 3.1 File Manager (`winfile.exe`).
fn render_win31(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    s.fill_rect(Rect::new(0, 0, w, h), Rgba::from_hex(0xC0C0C0));

    let menu_h = 20.min(h / 6).max(14);
    let drive_h = 24.min(h / 6).max(18);
    let status_h = 20.min(h / 6).max(14);

    // Flat 1px menu bar.
    let menu_r = Rect::new(0, 0, w, menu_h);
    s.fill_rect(menu_r, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, menu_r.bottom() - 1, Rgba::from_hex(0x000000));
    let mut mx = 8;
    let style = TextStyle::regular(11.0);
    for item in ["File", "Disk", "Tree", "View", "Options", "Window", "Help"] {
        let tw = measure_text_px(item, style);
        s.draw_text(mx, menu_r.y + 4, item, Rgba::from_hex(0x000000), style, w - 4);
        mx += tw + 12;
    }

    // Drive bar: [A:] [C:] + current path box.
    let drive_r = Rect::new(0, menu_r.bottom(), w, drive_h);
    s.fill_rect(drive_r, Rgba::from_hex(0xC0C0C0));
    s.draw_hline(0, w - 1, drive_r.bottom() - 1, Rgba::from_hex(0x000000));
    let mut dx = 6;
    for drive in ["A:", "C:"] {
        let br = Rect::new(dx, drive_r.y + 3, 34, drive_h - 6);
        let active = vm.current_path.to_ascii_uppercase().starts_with(drive)
            || (drive == "C:" && !vm.current_path.contains(':'));
        s.fill_rect(
            br,
            if active {
                Rgba::from_hex(0xFFFFFF)
            } else {
                Rgba::from_hex(0xC0C0C0)
            },
        );
        s.stroke_rect(br, Rgba::from_hex(0x000000));
        s.draw_text(
            br.x + 8,
            br.y + 3,
            drive,
            Rgba::from_hex(0x000000),
            if active { TextStyle::bold(11.0) } else { style },
            br.right() - 2,
        );
        zones.command_btns.push((drive.to_string(), br));
        dx += 38;
    }

    let addr_r = Rect::new(dx + 6, drive_r.y + 3, (w - dx - 12).max(20), drive_h - 6);
    s.fill_rect(addr_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(addr_r, Rgba::from_hex(0x000000));
    let path_label = if vm.address_text.is_empty() {
        vm.current_path
    } else {
        vm.address_text
    };
    s.draw_text(
        addr_r.x + 4,
        addr_r.y + 3,
        path_label,
        Rgba::from_hex(0x000000),
        style,
        addr_r.right() - 4,
    );
    zones.address_bar = addr_r;

    // Split tree + file list.
    let body_y = drive_r.bottom();
    let body_h = (h - status_h - body_y).max(20);
    let list_x = if cfg.show_nav_pane {
        let tree_w = ((w * 32) / 100).clamp(110, 220).min((w / 2).max(40));
        let tree_r = Rect::new(2, body_y + 2, tree_w - 2, body_h - 4);
        let split_r = Rect::new(tree_r.right(), body_y + 2, 4, body_h - 4);
        s.fill_rect(tree_r, Rgba::from_hex(0xFFFFFF));
        s.stroke_rect(tree_r, Rgba::from_hex(0x000000));
        s.fill_rect(split_r, Rgba::from_hex(0x808080));
        zones.nav_pane_rect = Some(tree_r);

        let nav_rows = collect_nav_rows(vm, cfg, &["C:\\", "WINDOWS", "SYSTEM", "DOS"]);
        for (idx, node) in nav_rows.iter().enumerate() {
            let ry = tree_r.y + 4 + (idx as i32) * 18;
            if ry + 16 > tree_r.bottom() {
                break;
            }
            let row_r = Rect::new(tree_r.x + 2, ry, tree_r.w - 4, 17);
            let active = vm.current_path.eq_ignore_ascii_case(&node.path)
                || vm.current_path.eq_ignore_ascii_case(&node.label);
            if active {
                s.fill_rect(row_r, Rgba::from_hex(0x000080));
            }
            let caret_c = if active {
                Rgba::from_hex(0xFFFFFF)
            } else {
                Rgba::from_hex(0x404040)
            };
            let text_c = if active {
                Rgba::from_hex(0xFFFFFF)
            } else {
                Rgba::from_hex(0x000000)
            };
            draw_nav_tree_row(
                s,
                idx,
                node,
                row_r,
                tree_r.right(),
                tree_r.x + 4,
                14,
                vm,
                cfg,
                zones,
                caret_c,
                caret_c,
                text_c,
                style,
                FolderIconStyle::Classic,
            );
        }
        split_r.right()
    } else {
        2
    };

    let content_r = Rect::new(list_x, body_y + 2, (w - list_x - 2).max(20), body_h - 4);
    let list_r = draw_right_side_panes(
        s,
        content_r,
        vm,
        cfg,
        zones,
        cfg.show_details_pane,
        cfg.show_preview_pane,
        Rgba::from_hex(0xDFDFDF),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0x404040),
        FolderIconStyle::Classic,
    );
    s.fill_rect(list_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(list_r, Rgba::from_hex(0x000000));

    draw_explorer_items_view(
        s,
        list_r.inset(1, 1),
        vm,
        cfg,
        zones,
        ["Name", "Size", "Type", "Date"],
        true,
        Rgba::from_hex(0xC0C0C0),
        Rgba::from_hex(0xC0C0C0),
        Rgba::from_hex(0x000000),
        18,
        Rgba::from_hex(0x000080),
        None,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xE8E8E8),
        FolderIconStyle::Classic,
        0,
        sort_col,
        sort_asc,
    );

    // Flat status bar.
    let status_r = Rect::new(0, h - status_h, w, status_h);
    s.fill_rect(status_r, Rgba::from_hex(0xC0C0C0));
    s.draw_hline(0, w - 1, status_r.y, Rgba::from_hex(0x000000));
    s.draw_text(
        8,
        status_r.y + 4,
        vm.status_text,
        Rgba::from_hex(0x000000),
        style,
        (w - 160).max(40),
    );
    draw_pane_toggle_buttons(
        s,
        status_r,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0xDCDCDC),
        Rgba::from_hex(0x000000),
    );
}

/// Era 2: Windows 95 / 98 / 2000 Classic Explorer.
fn render_classic_9x2k(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    let face = Rgba::from_hex(0xD4D0C8);
    s.fill_rect(Rect::new(0, 0, w, h), face);

    let style = TextStyle::regular(11.0);
    let menu_h = 20;
    let tb_h = 28;
    let addr_h = 24;
    let status_h = 20;

    // Menu bar.
    let menu_r = Rect::new(0, 0, w, menu_h);
    s.draw_hline(0, w - 1, menu_r.bottom() - 1, Rgba::from_hex(0x808080));
    let mut mx = 8;
    for item in ["File", "Edit", "View", "Favorites", "Tools", "Help"] {
        let tw = measure_text_px(item, style);
        s.draw_text(mx, 4, item, Rgba::from_hex(0x000000), style, w - 4);
        mx += tw + 12;
    }

    // 3D beveled toolbar: Back | Forward | Up | Cut | Copy | Paste | Delete | Views.
    let tb_r = Rect::new(0, menu_r.bottom(), w, tb_h);
    s.draw_hline(0, w - 1, tb_r.y, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, tb_r.bottom() - 1, Rgba::from_hex(0x808080));

    let buttons: [(&str, bool); 9] = [
        ("Back", cfg.can_back),
        ("Forward", cfg.can_forward),
        ("Up", cfg.can_up),
        ("New folder", true),
        ("Cut", true),
        ("Copy", true),
        ("Paste", true),
        ("Delete", true),
        ("Views", true),
    ];
    let mut bx = 6;
    for (idx, (label, enabled)) in buttons.into_iter().enumerate() {
        let has_cmd_icon = idx >= 3;
        let bw = if has_cmd_icon {
            (measure_text_px(label, style) + 28).max(52)
        } else {
            (measure_text_px(label, style) + 18).max(40)
        };
        if bx + bw > w - 4 {
            break;
        }
        let br = Rect::new(bx, tb_r.y + 3, bw, tb_h - 6);
        let hovered = enabled && is_hovered(vm.hover_pos, br);
        s.fill_rect(br, if hovered { Rgba::from_hex(0xE2DFD8) } else { face });
        s.draw_bevel_raised(br);
        let fg = if enabled {
            Rgba::from_hex(0x000000)
        } else {
            Rgba::from_hex(0x808080)
        };
        if has_cmd_icon {
            let accent = if label == "Paste" && cfg.has_clipboard {
                Rgba::from_hex(0x0A246A)
            } else {
                Rgba::from_hex(0x0054E3)
            };
            s.draw_cmd_icon(br.x + 5, br.y + (br.h - 16).max(0) / 2, label, fg, accent);
            s.draw_text(br.x + 24, br.y + 5, label, fg, style, br.right() - 2);
        } else {
            let tx = br.x + (br.w - measure_text_px(label, style)).max(4) / 2;
            s.draw_text(tx, br.y + 5, label, fg, style, br.right() - 2);
        }
        match idx {
            0 => zones.back_btn = Some(br),
            1 => zones.forward_btn = Some(br),
            2 => zones.up_btn = Some(br),
            _ => zones.command_btns.push((label.to_string(), br)),
        }
        bx += bw + 3;
        if idx == 2 || idx == 7 {
            s.draw_vline(bx, tb_r.y + 4, tb_r.bottom() - 5, Rgba::from_hex(0x808080));
            s.draw_vline(bx + 1, tb_r.y + 4, tb_r.bottom() - 5, Rgba::from_hex(0xFFFFFF));
            bx += 5;
        }
    }

    // Sunken Address bar.
    let addr_band = Rect::new(0, tb_r.bottom(), w, addr_h);
    s.draw_hline(0, w - 1, addr_band.y, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, addr_band.bottom() - 1, Rgba::from_hex(0x808080));
    s.draw_text(8, addr_band.y + 6, "Address", Rgba::from_hex(0x000000), style, 62);
    let go_w = 34;
    let addr_box = Rect::new(60, addr_band.y + 3, (w - 60 - go_w - 10).max(40), addr_h - 6);
    s.fill_rect(addr_box, Rgba::from_hex(0xFFFFFF));
    s.draw_bevel_sunken(addr_box);
    s.draw_icon(
        addr_box.x + 3,
        addr_box.y + 1,
        explorer_icon_kind_for_nav(vm.current_path, vm.current_path),
        FolderIconStyle::Classic,
        cfg.icon_provider,
    );
    s.draw_text(
        addr_box.x + 22,
        addr_box.y + 4,
        if vm.address_text.is_empty() {
            vm.current_path
        } else {
            vm.address_text
        },
        Rgba::from_hex(0x000000),
        style,
        addr_box.right() - 4,
    );
    zones.address_bar = addr_box;

    let go_r = Rect::new(addr_box.right() + 4, addr_band.y + 3, go_w, addr_h - 6);
    s.fill_rect(
        go_r,
        if is_hovered(vm.hover_pos, go_r) {
            Rgba::from_hex(0xE2DFD8)
        } else {
            face
        },
    );
    s.draw_bevel_raised(go_r);
    s.draw_text(go_r.x + 9, go_r.y + 4, "Go", Rgba::from_hex(0x000000), style, go_r.right() - 2);
    zones.command_btns.push(("Go".to_string(), go_r));

    // Left Folders tree pane + 4-column listview.
    let body_y = addr_band.bottom() + 2;
    let body_h = (h - status_h - body_y - 2).max(24);
    let list_x = if cfg.show_nav_pane {
        let tree_w = ((w * 26) / 100).clamp(130, 210).min((w / 2).max(60));
        let tree_outer = Rect::new(2, body_y, tree_w, body_h);
        let tree_hdr = Rect::new(tree_outer.x, tree_outer.y, tree_outer.w, 20);
        s.fill_rect(tree_hdr, face);
        s.draw_bevel_raised(tree_hdr);
        s.draw_text(tree_hdr.x + 6, tree_hdr.y + 4, "Folders", Rgba::from_hex(0x000000), style, tree_hdr.right() - 16);

        let tree_box = Rect::new(tree_outer.x, tree_hdr.bottom(), tree_outer.w, (tree_outer.h - 20).max(8));
        s.fill_rect(tree_box, Rgba::from_hex(0xFFFFFF));
        s.draw_bevel_sunken(tree_box);
        zones.nav_pane_rect = Some(tree_outer);

        let nav_rows = collect_nav_rows(
            vm,
            cfg,
            &["Desktop", "My Documents", "My Computer", "Network"],
        );
        for (idx, node) in nav_rows.iter().enumerate() {
            let ry = tree_box.y + 4 + (idx as i32) * 19;
            if ry + 18 > tree_box.bottom() - 2 {
                break;
            }
            let row_r = Rect::new(tree_box.x + 2, ry, tree_box.w - 4, 18);
            let active = vm.current_path.eq_ignore_ascii_case(&node.path)
                || vm.current_path.ends_with(&node.label);
            if active {
                s.fill_rect(row_r, Rgba::from_hex(0x0A246A));
            } else if is_hovered(vm.hover_pos, row_r) {
                s.fill_rect(row_r, Rgba::from_hex(0xEAEAF0));
            }
            let caret_c = if active {
                Rgba::from_hex(0xFFFFFF)
            } else {
                Rgba::from_hex(0x404040)
            };
            let text_c = if active {
                Rgba::from_hex(0xFFFFFF)
            } else {
                Rgba::from_hex(0x000000)
            };
            draw_nav_tree_row(
                s,
                idx,
                node,
                row_r,
                tree_box.right(),
                tree_box.x + 4,
                14,
                vm,
                cfg,
                zones,
                caret_c,
                caret_c,
                text_c,
                style,
                FolderIconStyle::Classic,
            );
        }
        tree_outer.right() + 4
    } else {
        2
    };

    let content_r = Rect::new(list_x, body_y, (w - list_x - 2).max(30), body_h);
    let list_outer = draw_right_side_panes(
        s,
        content_r,
        vm,
        cfg,
        zones,
        cfg.show_details_pane,
        cfg.show_preview_pane,
        face,
        Rgba::from_hex(0x808080),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0x404040),
        FolderIconStyle::Classic,
    );
    s.fill_rect(list_outer, Rgba::from_hex(0xFFFFFF));
    s.draw_bevel_sunken(list_outer);
    draw_explorer_items_view(
        s,
        list_outer.inset(2, 2),
        vm,
        cfg,
        zones,
        ["Name", "Size", "Type", "Modified"],
        true,
        face,
        Rgba::from_hex(0xC8C4BC),
        Rgba::from_hex(0x808080),
        18,
        Rgba::from_hex(0x0A246A),
        None,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xEAEAF0),
        FolderIconStyle::Classic,
        0,
        sort_col,
        sort_asc,
    );

    // 2-part sunken status bar.
    let st_y = h - status_h;
    let status_r = Rect::new(0, st_y, w, status_h);
    let p1_w = (w * 64) / 100;
    let part1 = Rect::new(2, st_y + 2, (p1_w - 4).max(20), status_h - 4);
    let part2 = Rect::new(part1.right() + 2, st_y + 2, (w - part1.right() - 4).max(20), status_h - 4);
    s.draw_bevel_sunken(part1);
    s.draw_bevel_sunken(part2);
    s.draw_text(part1.x + 6, part1.y + 3, vm.status_text, Rgba::from_hex(0x000000), style, part1.right() - 4);
    draw_pane_toggle_buttons(
        s,
        status_r,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0x808080),
        Rgba::from_hex(0xE2DFD8),
        Rgba::from_hex(0x000000),
    );
}

/// Era 3: Windows XP Luna Explorer with `shellstyle.dll` blue gradient Common Tasks accordion.
fn render_winxp_luna(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    let luna_bg = Rgba::from_hex(0xECE9D8);
    s.fill_rect(Rect::new(0, 0, w, h), luna_bg);

    let style = TextStyle::regular(11.0);
    let bold_style = TextStyle::bold(11.0);
    let menu_h = 20;
    let tb_h = 34;
    let addr_h = 24;
    let status_h = 20;

    // Menu bar.
    let mut mx = 8;
    for item in ["File", "Edit", "View", "Favorites", "Tools", "Help"] {
        let tw = measure_text_px(item, style);
        s.draw_text(mx, 4, item, Rgba::from_hex(0x000000), style, w - 4);
        mx += tw + 12;
    }
    s.draw_hline(0, w - 1, menu_h - 1, Rgba::from_hex(0xD8D2BD));

    // Luna toolbar with green circular Back/Forward buttons.
    let tb_r = Rect::new(0, menu_h, w, tb_h);
    s.fill_vgrad(tb_r, Rgba::from_hex(0xFAF8F1), Rgba::from_hex(0xECE9D8));
    s.draw_hline(0, w - 1, tb_r.bottom() - 1, Rgba::from_hex(0xD8D2BD));

    let back_r = Rect::new(6, tb_r.y + 3, 64, tb_h - 6);
    if cfg.can_back && is_hovered(vm.hover_pos, back_r) {
        s.fill_rounded_rect(back_r, 3, Rgba::from_hex(0xE1DDD0));
    }
    let (b_top, b_bot, b_bdr) = if cfg.can_back {
        (Rgba::from_hex(0x69D45C), Rgba::from_hex(0x238E20), Rgba::from_hex(0x186316))
    } else {
        (Rgba::from_hex(0xC5CCB8), Rgba::from_hex(0x9BA38F), Rgba::from_hex(0x7F8775))
    };
    s.fill_circle_vgrad(back_r.x + 14, back_r.y + back_r.h / 2, 11, b_top, b_bot, b_bdr);
    s.draw_arrow_left(back_r.x + 14, back_r.y + back_r.h / 2, Rgba::from_hex(0xFFFFFF));
    s.draw_text(
        back_r.x + 29,
        back_r.y + 8,
        "Back",
        if cfg.can_back { Rgba::from_hex(0x000000) } else { Rgba::from_hex(0x8A877B) },
        style,
        back_r.right() - 2,
    );
    zones.back_btn = Some(back_r);

    let fwd_r = Rect::new(back_r.right() + 4, tb_r.y + 3, 28, tb_h - 6);
    if cfg.can_forward && is_hovered(vm.hover_pos, fwd_r) {
        s.fill_rounded_rect(fwd_r, 3, Rgba::from_hex(0xE1DDD0));
    }
    let (f_top, f_bot, f_bdr) = if cfg.can_forward {
        (Rgba::from_hex(0x69D45C), Rgba::from_hex(0x238E20), Rgba::from_hex(0x186316))
    } else {
        (Rgba::from_hex(0xC5CCB8), Rgba::from_hex(0x9BA38F), Rgba::from_hex(0x7F8775))
    };
    s.fill_circle_vgrad(fwd_r.x + 14, fwd_r.y + fwd_r.h / 2, 11, f_top, f_bot, f_bdr);
    s.draw_arrow_right(fwd_r.x + 14, fwd_r.y + fwd_r.h / 2, Rgba::from_hex(0xFFFFFF));
    zones.forward_btn = Some(fwd_r);

    let up_r = Rect::new(fwd_r.right() + 6, tb_r.y + 4, 28, tb_h - 8);
    if cfg.can_up && is_hovered(vm.hover_pos, up_r) {
        s.fill_rounded_rect(up_r, 3, Rgba::from_hex(0xE1DDD0));
    }
    s.draw_folder_icon(up_r.x + 6, up_r.y + 5, FolderIconStyle::XpLuna);
    s.draw_arrow_up(
        up_r.x + 14,
        up_r.y + 13,
        if cfg.can_up { Rgba::from_hex(0x1F7A1F) } else { Rgba::from_hex(0x9A9A92) },
    );
    zones.up_btn = Some(up_r);

    s.draw_vline(up_r.right() + 5, tb_r.y + 5, tb_r.bottom() - 6, Rgba::from_hex(0xC8C2AE));
    let mut cx = up_r.right() + 12;
    for lbl in ["Folders", "New folder", "Cut", "Copy", "Paste", "Delete", "Views"] {
        let bw = measure_text_px(lbl, style) + 30;
        if cx + bw > w - 6 {
            break;
        }
        let br = Rect::new(cx, tb_r.y + 5, bw, tb_h - 10);
        if is_hovered(vm.hover_pos, br) {
            s.fill_rounded_rect(br, 3, Rgba::from_hex(0xE1DDD0));
            s.stroke_rounded_rect(br, 3, Rgba::from_hex(0xB8B29E));
        }
        let accent = if lbl == "Paste" && cfg.has_clipboard {
            Rgba::from_hex(0x1E721A)
        } else {
            Rgba::from_hex(0x215DC6)
        };
        s.draw_cmd_icon(
            br.x + 5,
            br.y + (br.h - 16).max(0) / 2,
            lbl,
            Rgba::from_hex(0x2A2A2A),
            accent,
        );
        s.draw_text(br.x + 24, br.y + 6, lbl, Rgba::from_hex(0x000000), style, br.right() - 2);
        zones.command_btns.push((lbl.to_string(), br));
        cx += bw + 4;
    }

    // Address bar + green Go button.
    let addr_band = Rect::new(0, tb_r.bottom(), w, addr_h);
    s.draw_hline(0, w - 1, addr_band.bottom() - 1, Rgba::from_hex(0xD8D2BD));
    s.draw_text(8, addr_band.y + 6, "Address", Rgba::from_hex(0x4A4A4A), style, 58);
    let go_w = 42;
    let addr_box = Rect::new(58, addr_band.y + 2, (w - 58 - go_w - 10).max(40), addr_h - 5);
    s.fill_rect(addr_box, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(addr_box, Rgba::from_hex(0x7F9DB9));
    s.draw_icon(
        addr_box.x + 3,
        addr_box.y + 1,
        explorer_icon_kind_for_nav(vm.current_path, vm.current_path),
        FolderIconStyle::XpLuna,
        cfg.icon_provider,
    );
    s.draw_text(
        addr_box.x + 22,
        addr_box.y + 4,
        if vm.address_text.is_empty() {
            vm.current_path
        } else {
            vm.address_text
        },
        Rgba::from_hex(0x000000),
        style,
        addr_box.right() - 4,
    );
    zones.address_bar = addr_box;

    let go_r = Rect::new(addr_box.right() + 4, addr_band.y + 2, go_w, addr_h - 5);
    let (go_top, go_bot) = if is_hovered(vm.hover_pos, go_r) {
        (Rgba::from_hex(0x78DA6C), Rgba::from_hex(0x32A82E))
    } else {
        (Rgba::from_hex(0x63C857), Rgba::from_hex(0x289024))
    };
    s.fill_rounded_vgrad(go_r, 3, go_top, go_bot);
    s.stroke_rounded_rect(go_r, 3, Rgba::from_hex(0x1E721A));
    s.draw_text(go_r.x + 12, go_r.y + 4, "Go", Rgba::from_hex(0xFFFFFF), bold_style, go_r.right() - 2);
    zones.command_btns.push(("Go".to_string(), go_r));

    // Authentic shellstyle.dll left blue gradient Common Tasks accordion + 4-col listview.
    let body_y = addr_band.bottom();
    let body_h = (h - status_h - body_y).max(30);
    let list_x = if cfg.show_nav_pane {
        let pane_w = ((w * 27) / 100).clamp(160, 215).min((w / 2).max(80));
        let pane_r = Rect::new(0, body_y, pane_w, body_h);
        s.fill_vgrad(pane_r, Rgba::from_hex(0x7BA2E7), Rgba::from_hex(0x6375D6));
        zones.nav_pane_rect = Some(pane_r);

        let card_x = pane_r.x + 10;
        let card_w = (pane_r.w - 20).max(40);
        let mut cy = pane_r.y + 10;

        // Card 1: File and Folder Tasks
        let tasks = ["Make a new folder", "Publish this folder", "Share this folder"];
        let c1_h = 22 + (tasks.len() as i32) * 18 + 6;
        if cy + 30 < pane_r.bottom() {
            let hdr_r = Rect::new(card_x, cy, card_w, 22);
            s.fill_top_rounded_vgrad(hdr_r, 4, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xC6D3F7));
            s.draw_text(hdr_r.x + 8, hdr_r.y + 5, "File and Folder Tasks", Rgba::from_hex(0x215DC6), bold_style, hdr_r.right() - 6);
            let body_card = Rect::new(card_x, hdr_r.bottom(), card_w, (c1_h - 22).min(pane_r.bottom() - hdr_r.bottom()));
            s.fill_rect(body_card, Rgba::from_hex(0xD6DFF7));
            s.stroke_rect(body_card, Rgba::from_hex(0xFFFFFF));
            for (i, t) in tasks.iter().enumerate() {
                let ty = body_card.y + 5 + (i as i32) * 18;
                if ty + 14 > body_card.bottom() {
                    break;
                }
                let tr = Rect::new(body_card.x + 4, ty - 2, body_card.w - 8, 16);
                let task_hovered = is_hovered(vm.hover_pos, tr);
                if task_hovered {
                    s.fill_rounded_rect(tr, 2, Rgba::from_hex(0xC6D6F5));
                }
                let task_fg = if task_hovered {
                    Rgba::from_hex(0x0E3A8A)
                } else {
                    Rgba::from_hex(0x215DC6)
                };
                s.draw_text(body_card.x + 10, ty, t, task_fg, style, body_card.right() - 6);
                zones.command_btns.push(((*t).to_string(), tr));
            }
            cy += c1_h + 10;
        }

        // Card 2: Other Places (nav_rows)
        let nav_rows = collect_nav_rows(
            vm,
            cfg,
            &["Desktop", "My Documents", "My Computer", "Network"],
        );
        let c2_rows = nav_rows.len().min(8);
        let c2_h = 22 + (c2_rows as i32) * 18 + 6;
        if cy + 30 < pane_r.bottom() {
            let hdr_r = Rect::new(card_x, cy, card_w, 22);
            s.fill_top_rounded_vgrad(hdr_r, 4, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xC6D3F7));
            s.draw_text(hdr_r.x + 8, hdr_r.y + 5, "Other Places", Rgba::from_hex(0x215DC6), bold_style, hdr_r.right() - 6);
            let body_card = Rect::new(card_x, hdr_r.bottom(), card_w, (c2_h - 22).min(pane_r.bottom() - hdr_r.bottom()));
            s.fill_rect(body_card, Rgba::from_hex(0xD6DFF7));
            s.stroke_rect(body_card, Rgba::from_hex(0xFFFFFF));
            for (idx, node) in nav_rows.iter().take(c2_rows).enumerate() {
                let ry = body_card.y + 3 + (idx as i32) * 18;
                if ry + 16 > body_card.bottom() {
                    break;
                }
                let nr = Rect::new(body_card.x + 4, ry, body_card.w - 8, 17);
                if is_hovered(vm.hover_pos, nr) {
                    s.fill_rounded_rect(nr, 2, Rgba::from_hex(0xC6D6F5));
                }
                draw_nav_tree_row(
                    s,
                    idx,
                    node,
                    nr,
                    body_card.right(),
                    body_card.x + 4,
                    10,
                    vm,
                    cfg,
                    zones,
                    Rgba::from_hex(0x215DC6),
                    Rgba::from_hex(0x0E3A8A),
                    Rgba::from_hex(0x215DC6),
                    style,
                    FolderIconStyle::XpLuna,
                );
            }
            cy += c2_h + 10;
        }

        // Card 3: Details
        if cy + 36 < pane_r.bottom() {
            let hdr_r = Rect::new(card_x, cy, card_w, 22);
            s.fill_top_rounded_vgrad(hdr_r, 4, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xC6D3F7));
            s.draw_text(hdr_r.x + 8, hdr_r.y + 5, "Details", Rgba::from_hex(0x215DC6), bold_style, hdr_r.right() - 6);
            let rem_h = (pane_r.bottom() - hdr_r.bottom() - 8).min(56).max(20);
            let body_card = Rect::new(card_x, hdr_r.bottom(), card_w, rem_h);
            s.fill_rect(body_card, Rgba::from_hex(0xD6DFF7));
            s.stroke_rect(body_card, Rgba::from_hex(0xFFFFFF));
            let detail_title = vm.items.iter().find(|i| i.selected).map(|i| i.name.as_str()).unwrap_or(vm.current_path);
            s.draw_text(body_card.x + 8, body_card.y + 6, detail_title, Rgba::from_hex(0x000000), bold_style, body_card.right() - 6);
            if body_card.h >= 34 {
                s.draw_text(body_card.x + 8, body_card.y + 22, "File Folder", Rgba::from_hex(0x333333), style, body_card.right() - 6);
            }
        }
        pane_r.right()
    } else {
        0
    };

    let content_r = Rect::new(list_x, body_y, (w - list_x).max(30), body_h);
    let list_r = draw_right_side_panes(
        s,
        content_r,
        vm,
        cfg,
        zones,
        cfg.show_details_pane,
        cfg.show_preview_pane,
        Rgba::from_hex(0xF5F3EA),
        Rgba::from_hex(0xC7C5B2),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0x4A4A4A),
        FolderIconStyle::XpLuna,
    );
    s.fill_rect(list_r, Rgba::from_hex(0xFFFFFF));
    draw_explorer_items_view(
        s,
        list_r,
        vm,
        cfg,
        zones,
        ["Name", "Size", "Type", "Date Modified"],
        true,
        Rgba::from_hex(0xF3F2EA),
        Rgba::from_hex(0xDFDCD0),
        Rgba::from_hex(0xC7C5B2),
        20,
        Rgba::from_hex(0x316AC5),
        None,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xEEF3FB),
        FolderIconStyle::XpLuna,
        0,
        sort_col,
        sort_asc,
    );

    // Status bar.
    let status_r = Rect::new(0, h - status_h, w, status_h);
    s.fill_rect(status_r, luna_bg);
    s.draw_hline(0, w - 1, status_r.y, Rgba::from_hex(0xACA899));
    s.draw_text(8, status_r.y + 4, vm.status_text, Rgba::from_hex(0x000000), style, (w - 170).max(40));
    draw_pane_toggle_buttons(
        s,
        status_r,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0x7F9DB9),
        Rgba::from_hex(0xE1DDD0),
        Rgba::from_hex(0x000000),
    );
}

/// Era 4: Windows 7 Aero Glass Explorer (`FolderBandModuleInner` + `NamespaceTreeControl` + Details Pane).
fn render_win7_aero(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    s.fill_rect(Rect::new(0, 0, w, h), Rgba::from_hex(0xFFFFFF));

    let style = TextStyle::regular(11.0);
    let bold_style = TextStyle::bold(11.0);
    let nav_h = 34;
    let cmd_h = 30;
    let details_h = if cfg.show_details_pane {
        44.min(h / 5).max(28)
    } else {
        0
    };

    // Top 34px translucent Aero glass nav band.
    let nav_r = Rect::new(0, 0, w, nav_h);
    s.fill_vgrad(nav_r, Rgba::from_hex(0xDCEAF8), Rgba::from_hex(0xB8D2EE));
    s.draw_hline(0, w - 1, 0, Rgba::from_hex(0xEEF6FF));
    s.draw_hline(0, w - 1, nav_r.bottom() - 1, Rgba::from_hex(0x8FA9C4));

    // Round glossy blue Back / Forward buttons + Up arrow button.
    let back_r = Rect::new(8, 5, 24, 24);
    let back_hov = cfg.can_back && is_hovered(vm.hover_pos, back_r);
    let (b_top, b_bot, b_bdr) = if back_hov {
        (Rgba::from_hex(0x69B9FA), Rgba::from_hex(0x1F6EC4), Rgba::from_hex(0x0F427D))
    } else if cfg.can_back {
        (Rgba::from_hex(0x4AA3F0), Rgba::from_hex(0x1659A8), Rgba::from_hex(0x0F427D))
    } else {
        (Rgba::from_hex(0xC6D8EC), Rgba::from_hex(0xA4BCD8), Rgba::from_hex(0x86A0BF))
    };
    s.fill_circle_vgrad(back_r.x + 12, back_r.y + 12, 11, b_top, b_bot, b_bdr);
    s.draw_arrow_left(back_r.x + 12, back_r.y + 12, Rgba::from_hex(0xFFFFFF));
    zones.back_btn = Some(back_r);

    let fwd_r = Rect::new(36, 5, 24, 24);
    let fwd_hov = cfg.can_forward && is_hovered(vm.hover_pos, fwd_r);
    let (f_top, f_bot, f_bdr) = if fwd_hov {
        (Rgba::from_hex(0x69B9FA), Rgba::from_hex(0x1F6EC4), Rgba::from_hex(0x0F427D))
    } else if cfg.can_forward {
        (Rgba::from_hex(0x4AA3F0), Rgba::from_hex(0x1659A8), Rgba::from_hex(0x0F427D))
    } else {
        (Rgba::from_hex(0xC6D8EC), Rgba::from_hex(0xA4BCD8), Rgba::from_hex(0x86A0BF))
    };
    s.fill_circle_vgrad(fwd_r.x + 12, fwd_r.y + 12, 11, f_top, f_bot, f_bdr);
    s.draw_arrow_right(fwd_r.x + 12, fwd_r.y + 12, Rgba::from_hex(0xFFFFFF));
    zones.forward_btn = Some(fwd_r);

    let up_r = Rect::new(64, 6, 22, 22);
    if cfg.can_up && is_hovered(vm.hover_pos, up_r) {
        s.fill_rounded_rect(up_r, 3, Rgba::from_hex(0xE8F3FF));
        s.stroke_rounded_rect(up_r, 3, Rgba::from_hex(0x8FB7E4));
    }
    s.draw_arrow_up(
        up_r.x + 11,
        up_r.y + 11,
        if cfg.can_up { Rgba::from_hex(0x1E395B) } else { Rgba::from_hex(0x8EA3BA) },
    );
    zones.up_btn = Some(up_r);

    // Recessed breadcrumb Address Bar + Search box.
    let search_w = ((w * 25) / 100).clamp(120, 210);
    let addr_x = 92;
    let addr_w = (w - addr_x - search_w - 18).max(80);
    let addr_r = Rect::new(addr_x, 5, addr_w, 24);
    s.fill_rounded_rect(addr_r, 3, Rgba::from_hex(0xF7FBFF));
    s.stroke_rounded_rect(addr_r, 3, Rgba::from_hex(0x7F9DB9));
    s.draw_icon(
        addr_r.x + 4,
        addr_r.y + 4,
        explorer_icon_kind_for_nav(vm.current_path, vm.current_path),
        FolderIconStyle::Aero,
        cfg.icon_provider,
    );
    let raw_addr = if vm.address_text.is_empty() {
        vm.current_path
    } else {
        vm.address_text
    };
    draw_breadcrumb_bar(
        s,
        addr_r,
        raw_addr,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0x1B2B3C),
        Rgba::from_hex(0x465C73),
        Rgba::from_hex(0xE4F1FE),
        Rgba::from_hex(0x8FB7E4),
        2,
    );
    zones.address_bar = addr_r;

    let search_r = Rect::new(addr_r.right() + 8, 5, (w - addr_r.right() - 16).max(60), 24);
    s.fill_rounded_rect(search_r, 3, Rgba::from_hex(0xF7FBFF));
    s.stroke_rounded_rect(search_r, 3, Rgba::from_hex(0x7F9DB9));
    let search_lbl = if vm.search_text.is_empty() {
        "Search"
    } else {
        vm.search_text
    };
    let search_fg = if vm.search_text.is_empty() {
        Rgba::from_hex(0x6D7D8E)
    } else {
        Rgba::from_hex(0x1A1A1A)
    };
    s.draw_text(search_r.x + 8, search_r.y + 6, search_lbl, search_fg, style, search_r.right() - 22);
    s.draw_magnifying_glass(search_r.right() - 12, search_r.y + 11, Rgba::from_hex(0x3B73B9));
    zones.search_box = Some(search_r);

    // Pale-blue FolderBandModuleInner Command Bar.
    let cmd_r = Rect::new(0, nav_r.bottom(), w, cmd_h);
    s.fill_vgrad(cmd_r, Rgba::from_hex(0xF1F5FB), Rgba::from_hex(0xDCE6F4));
    s.draw_hline(0, w - 1, cmd_r.bottom() - 1, Rgba::from_hex(0xBAC9DB));
    let mut cx = 10;
    let cmd_right_limit = (w - 175).max(120);
    let win7_cmds: &[&str] = if is_recycle_bin_path(vm.current_path) {
        &["Organize", "Restore", "Empty Recycle Bin", "Delete", "View"]
    } else {
        &["Organize", "New folder", "Cut", "Copy", "Paste", "Delete", "View"]
    };
    for &cmd in win7_cmds {
        let cw = measure_text_px(cmd, style) + 30;
        if cx + cw > cmd_right_limit {
            break;
        }
        let br = Rect::new(cx, cmd_r.y + 3, cw, cmd_h - 6);
        if is_hovered(vm.hover_pos, br) {
            s.fill_rounded_vgrad(br, 3, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xD3E6FC));
            s.stroke_rounded_rect(br, 3, Rgba::from_hex(0x8FB7E4));
        }
        let accent = if cmd == "Paste" && cfg.has_clipboard {
            Rgba::from_hex(0x1659A8)
        } else {
            Rgba::from_hex(0x2B7DE9)
        };
        s.draw_cmd_icon(
            br.x + 5,
            br.y + (br.h - 16).max(0) / 2,
            cmd,
            Rgba::from_hex(0x1E395B),
            accent,
        );
        s.draw_text(br.x + 24, br.y + 6, cmd, Rgba::from_hex(0x1E395B), style, br.right() - 4);
        zones.command_btns.push((cmd.to_string(), br));
        cx += cw + 4;
    }
    draw_pane_toggle_buttons(
        s,
        cmd_r,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0x8FB7E4),
        Rgba::from_hex(0xE4F1FE),
        Rgba::from_hex(0x1E395B),
    );

    // White NamespaceTreeControl sidebar + 4-col ItemsView + optional Preview Pane.
    let body_y = cmd_r.bottom();
    let body_h = (h - details_h - body_y).max(24);
    let list_x = if cfg.show_nav_pane {
        let side_w = ((w * 24) / 100).clamp(145, 210).min((w / 2).max(70));
        let side_r = Rect::new(0, body_y, side_w, body_h);
        s.fill_rect(side_r, Rgba::from_hex(0xFFFFFF));
        s.draw_vline(side_r.right() - 1, side_r.y, side_r.bottom() - 1, Rgba::from_hex(0xE0E7F0));
        zones.nav_pane_rect = Some(side_r);

        let nav_rows = collect_nav_rows(vm, cfg, &["Favorites", "Libraries", "Computer", "Network"]);
        for (idx, node) in nav_rows.iter().enumerate() {
            let ry = side_r.y + 8 + (idx as i32) * 22;
            if ry + 20 > side_r.bottom() {
                break;
            }
            let nr = Rect::new(side_r.x + 4, ry, side_r.w - 9, 20);
            let active = vm.current_path.eq_ignore_ascii_case(&node.path);
            if active {
                s.fill_rounded_rect(nr, 2, Rgba::from_hex(0xD9ECFF));
                s.stroke_rounded_rect(nr, 2, Rgba::from_hex(0x84ACDD));
            } else if is_hovered(vm.hover_pos, nr) {
                s.fill_rounded_rect(nr, 2, Rgba::from_hex(0xEBF4FD));
                s.stroke_rounded_rect(nr, 2, Rgba::from_hex(0xB8D6FB));
            }
            draw_nav_tree_row(
                s,
                idx,
                node,
                nr,
                side_r.right(),
                nr.x + 2,
                14,
                vm,
                cfg,
                zones,
                Rgba::from_hex(0x6D8298),
                Rgba::from_hex(0x1E395B),
                Rgba::from_hex(0x1E395B),
                style,
                FolderIconStyle::Aero,
            );
        }
        side_r.right()
    } else {
        0
    };

    let content_r = Rect::new(list_x, body_y, (w - list_x).max(30), body_h);
    let list_r = draw_right_side_panes(
        s,
        content_r,
        vm,
        cfg,
        zones,
        false,
        cfg.show_preview_pane,
        Rgba::from_hex(0xF7FAFD),
        Rgba::from_hex(0xD9E2EC),
        Rgba::from_hex(0x1E395B),
        Rgba::from_hex(0x4E647E),
        FolderIconStyle::Aero,
    );
    draw_explorer_items_view(
        s,
        list_r,
        vm,
        cfg,
        zones,
        ["Name", "Date modified", "Type", "Size"],
        false,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xF1F5FA),
        Rgba::from_hex(0xD9E2EC),
        22,
        Rgba::from_hex(0xD9ECFF),
        Some(Rgba::from_hex(0x84ACDD)),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0xEDF5FF),
        FolderIconStyle::Aero,
        2,
        sort_col,
        sort_asc,
    );

    // Pale-blue bottom Details Pane (when visible).
    if cfg.show_details_pane && details_h > 0 {
        let det_r = Rect::new(0, h - details_h, w, details_h);
        s.fill_vgrad(det_r, Rgba::from_hex(0xF1F5FB), Rgba::from_hex(0xDCE7F5));
        s.draw_hline(0, w - 1, det_r.y, Rgba::from_hex(0xB6C7DC));
        let detail_icon = vm
            .items
            .iter()
            .find(|i| i.selected)
            .map(explorer_icon_kind_for_item)
            .unwrap_or_else(|| explorer_icon_kind_for_nav(vm.current_path, vm.current_path));
        s.draw_icon(
            14,
            det_r.y + (details_h - 16) / 2,
            detail_icon,
            FolderIconStyle::Aero,
            cfg.icon_provider,
        );
        let detail_title = vm.items.iter().find(|i| i.selected).map(|i| i.name.as_str()).unwrap_or(vm.current_path);
        s.draw_text(40, det_r.y + 8, detail_title, Rgba::from_hex(0x1E395B), bold_style, w - 12);
        s.draw_text(40, det_r.y + 24, vm.status_text, Rgba::from_hex(0x4E647E), style, w - 12);
        zones.details_pane_rect = Some(det_r);
    }
}

/// Era 5: Windows 8.1 / 10 Flat `UIRibbonCommandBar` Explorer.
fn render_win81_10_ribbon(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    s.fill_rect(Rect::new(0, 0, w, h), Rgba::from_hex(0xFFFFFF));

    let style = TextStyle::regular(11.0);
    let tab_h = 24;
    let ribbon_h = 36;
    let nav_h = 30;
    let status_h = 22;

    // Flat Ribbon tab strip: File (blue) | Home (active) | Share | View.
    let tab_r = Rect::new(0, 0, w, tab_h);
    s.fill_rect(tab_r, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, tab_r.bottom() - 1, Rgba::from_hex(0xDADADA));
    let mut tx = 0;
    for (idx, lbl) in ["File", "Home", "Share", "View"].into_iter().enumerate() {
        let tw = (measure_text_px(lbl, style) + 24).max(52);
        let tr = Rect::new(tx, 0, tw, tab_h);
        if idx == 0 {
            let file_bg = if is_hovered(vm.hover_pos, tr) {
                Rgba::from_hex(0x1979CA)
            } else {
                Rgba::from_hex(0x0066B8)
            };
            s.fill_rect(tr, file_bg);
            s.draw_text(tr.x + 12, 6, lbl, Rgba::from_hex(0xFFFFFF), style, tr.right() - 4);
        } else if idx == 1 {
            s.fill_rect(tr, Rgba::from_hex(0xF5F6F7));
            s.draw_hline(tr.x, tr.right() - 1, 0, Rgba::from_hex(0xDADADA));
            s.draw_vline(tr.x, 0, tr.bottom() - 1, Rgba::from_hex(0xDADADA));
            s.draw_vline(tr.right() - 1, 0, tr.bottom() - 1, Rgba::from_hex(0xDADADA));
            s.draw_text(tr.x + 12, 6, lbl, Rgba::from_hex(0x1A1A1A), style, tr.right() - 4);
        } else {
            if is_hovered(vm.hover_pos, tr) {
                s.fill_rect(tr, Rgba::from_hex(0xEBF4FC));
            }
            s.draw_text(tr.x + 12, 6, lbl, Rgba::from_hex(0x333333), style, tr.right() - 4);
        }
        zones.command_btns.push((lbl.to_string(), tr));
        tx += tw;
    }

    // Compact Ribbon action strip with crisp 16x16 anti-aliased glyphs and rounded hover pills.
    let rib_r = Rect::new(0, tab_r.bottom(), w, ribbon_h);
    s.fill_rect(rib_r, Rgba::from_hex(0xF5F6F7));
    s.draw_hline(0, w - 1, rib_r.bottom() - 1, Rgba::from_hex(0xDADADA));
    let mut cx = 8;
    let in_recycle_bin = is_recycle_bin_path(vm.current_path);
    let ribbon_cmds: &[&str] = if in_recycle_bin {
        &["Restore", "Empty Recycle Bin", "Delete", "Properties", "Sort", "View"]
    } else {
        &[
            "New folder",
            "Cut",
            "Copy",
            "Paste",
            "Delete",
            "Rename",
            "Properties",
            "Sort",
            "View",
        ]
    };
    for (idx, &cmd) in ribbon_cmds.iter().enumerate() {
        let label_w = measure_text_px(cmd, style);
        let cw = 6 + 16 + 5 + label_w + 7;
        if cx + cw > w - 8 {
            break;
        }
        let br = Rect::new(cx, rib_r.y + 4, cw, ribbon_h - 8);
        if is_hovered(vm.hover_pos, br) {
            s.fill_rounded_rect(br, 3, Rgba::from_hex(0xE5F3FF));
            s.stroke_rounded_rect(br, 3, Rgba::from_hex(0x99D1FF));
        } else if cmd == "Paste" && cfg.has_clipboard {
            s.fill_rounded_rect(br, 3, Rgba::from_hex(0xEDF5FC));
            s.stroke_rounded_rect(br, 3, Rgba::from_hex(0xB8D8F8));
        }
        let accent = if cmd == "Paste" && cfg.has_clipboard {
            Rgba::from_hex(0x0066B8)
        } else {
            Rgba::from_hex(0x0078D4)
        };
        s.draw_cmd_icon(
            br.x + 6,
            br.y + (br.h - 16).max(0) / 2,
            cmd,
            Rgba::from_hex(0x1A1A1A),
            accent,
        );
        let text_y = br.y + (br.h - 11).max(0) / 2;
        s.draw_text(br.x + 27, text_y, cmd, Rgba::from_hex(0x1A1A1A), style, br.right() - 4);
        zones.command_btns.push((cmd.to_string(), br));
        cx += cw + 3;
        let needs_sep = if in_recycle_bin {
            idx == 2 || idx == 3
        } else {
            idx == 0 || idx == 3 || idx == 6
        };
        if needs_sep && cx + 10 < w - 8 {
            s.draw_vline(cx + 2, rib_r.y + 7, rib_r.bottom() - 7, Rgba::from_hex(0xD4D4D4));
            cx += 7;
        }
    }

    // Crisp address/search row.
    let nav_r = Rect::new(0, rib_r.bottom(), w, nav_h);
    s.fill_rect(nav_r, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, nav_r.bottom() - 1, Rgba::from_hex(0xE5E5E5));

    let back_r = Rect::new(6, nav_r.y + 3, 24, 24);
    let fwd_r = Rect::new(32, nav_r.y + 3, 24, 24);
    let up_r = Rect::new(58, nav_r.y + 3, 24, 24);
    for (r, enabled) in [
        (back_r, cfg.can_back),
        (fwd_r, cfg.can_forward),
        (up_r, cfg.can_up),
    ] {
        if enabled && is_hovered(vm.hover_pos, r) {
            s.fill_rect(r, Rgba::from_hex(0xE5F3FF));
            s.stroke_rect(r, Rgba::from_hex(0x99D1FF));
        }
    }
    s.draw_arrow_left(
        back_r.x + 12,
        back_r.y + 12,
        if cfg.can_back { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xB8B8B8) },
    );
    s.draw_arrow_right(
        fwd_r.x + 12,
        fwd_r.y + 12,
        if cfg.can_forward { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xB8B8B8) },
    );
    s.draw_arrow_up(
        up_r.x + 12,
        up_r.y + 12,
        if cfg.can_up { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xB8B8B8) },
    );
    zones.back_btn = Some(back_r);
    zones.forward_btn = Some(fwd_r);
    zones.up_btn = Some(up_r);

    let search_w = ((w * 26) / 100).clamp(120, 220);
    let addr_r = Rect::new(90, nav_r.y + 3, (w - 90 - search_w - 16).max(80), 24);
    s.fill_rect(addr_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(addr_r, Rgba::from_hex(0xD9D9D9));
    s.draw_icon(
        addr_r.x + 4,
        addr_r.y + 4,
        explorer_icon_kind_for_nav(vm.current_path, vm.current_path),
        FolderIconStyle::Aero,
        cfg.icon_provider,
    );
    let raw_addr = if vm.address_text.is_empty() {
        vm.current_path
    } else {
        vm.address_text
    };
    draw_breadcrumb_bar(
        s,
        addr_r,
        raw_addr,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0x1A1A1A),
        Rgba::from_hex(0x666666),
        Rgba::from_hex(0xE5F3FF),
        Rgba::from_hex(0x99D1FF),
        0,
    );
    zones.address_bar = addr_r;

    let search_r = Rect::new(addr_r.right() + 8, nav_r.y + 3, (w - addr_r.right() - 14).max(60), 24);
    s.fill_rect(search_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(search_r, Rgba::from_hex(0xD9D9D9));
    let search_lbl = if vm.search_text.is_empty() {
        "Search"
    } else {
        vm.search_text
    };
    s.draw_text(
        search_r.x + 8,
        search_r.y + 6,
        search_lbl,
        if vm.search_text.is_empty() {
            Rgba::from_hex(0x767676)
        } else {
            Rgba::from_hex(0x1A1A1A)
        },
        style,
        search_r.right() - 22,
    );
    s.draw_magnifying_glass(search_r.right() - 12, search_r.y + 11, Rgba::from_hex(0x555555));
    zones.search_box = Some(search_r);

    // Quick access / This PC sidebar + 4-column listview + optional Details/Preview pane.
    let body_y = nav_r.bottom();
    let body_h = (h - status_h - body_y).max(24);
    let list_x = if cfg.show_nav_pane {
        let side_w = ((w * 24) / 100).clamp(145, 210).min((w / 2).max(70));
        let side_r = Rect::new(0, body_y, side_w, body_h);
        s.fill_rect(side_r, Rgba::from_hex(0xFFFFFF));
        s.draw_vline(side_r.right() - 1, side_r.y, side_r.bottom() - 1, Rgba::from_hex(0xF0F0F0));
        zones.nav_pane_rect = Some(side_r);

        let fallback_roots = if is_win81_edition_id(cfg.edition_id) {
            ["Favorites", "OneDrive", "This PC", "Network"]
        } else {
            ["Quick access", "OneDrive", "This PC", "Network"]
        };
        let nav_rows = collect_nav_rows(vm, cfg, &fallback_roots);
        for (idx, node) in nav_rows.iter().enumerate() {
            let ry = side_r.y + 6 + (idx as i32) * 24;
            if ry + 22 > side_r.bottom() {
                break;
            }
            let nr = Rect::new(side_r.x + 2, ry, side_r.w - 5, 22);
            let active = vm.current_path.eq_ignore_ascii_case(&node.path);
            if active {
                s.fill_rect(nr, Rgba::from_hex(0xCCE8FF));
            } else if is_hovered(vm.hover_pos, nr) {
                s.fill_rect(nr, Rgba::from_hex(0xE5F3FF));
            }
            draw_nav_tree_row(
                s,
                idx,
                node,
                nr,
                side_r.right(),
                nr.x + 4,
                14,
                vm,
                cfg,
                zones,
                Rgba::from_hex(0x666666),
                Rgba::from_hex(0x1A1A1A),
                Rgba::from_hex(0x1A1A1A),
                style,
                FolderIconStyle::Aero,
            );
        }
        side_r.right()
    } else {
        0
    };

    let content_r = Rect::new(list_x, body_y, (w - list_x).max(30), body_h);
    let list_r = draw_right_side_panes(
        s,
        content_r,
        vm,
        cfg,
        zones,
        cfg.show_details_pane,
        cfg.show_preview_pane,
        Rgba::from_hex(0xF8F9FA),
        Rgba::from_hex(0xE5E5E5),
        Rgba::from_hex(0x1A1A1A),
        Rgba::from_hex(0x555555),
        FolderIconStyle::Aero,
    );
    draw_explorer_items_view(
        s,
        list_r,
        vm,
        cfg,
        zones,
        ["Name", "Date modified", "Type", "Size"],
        false,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xE5E5E5),
        22,
        Rgba::from_hex(0xCCE8FF),
        Some(Rgba::from_hex(0x99D1FF)),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0xE5F3FF),
        FolderIconStyle::Aero,
        0,
        sort_col,
        sort_asc,
    );

    let status_r = Rect::new(0, h - status_h, w, status_h);
    s.fill_rect(status_r, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, status_r.y, Rgba::from_hex(0xE5E5E5));
    s.draw_text(10, status_r.y + 5, vm.status_text, Rgba::from_hex(0x333333), style, (w - 64).max(40));
    draw_pane_toggle_buttons(
        s,
        status_r,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0xCCE8FF),
        Rgba::from_hex(0x99D1FF),
        Rgba::from_hex(0xE5F3FF),
        Rgba::from_hex(0x1A1A1A),
    );
}

/// Era 6: Windows 11 WinUI 3 Mica Explorer.
fn render_win11_winui3(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    cfg: &RenderConfig<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    s.fill_rect(Rect::new(0, 0, w, h), Rgba::from_hex(0xFFFFFF));

    let style = TextStyle::regular(11.0);
    let bold_style = TextStyle::bold(11.0);
    let nav_h = 40;
    let cmd_h = 48;
    let status_h = 26;

    // Optional Mica tab strip (omitted when outer Win 11 window chrome already draws tabs).
    let nav_y = if cfg.embed_win11_tab_strip {
        let tab_h = 34;
        let tab_strip = Rect::new(0, 0, w, tab_h);
        s.fill_vgrad(tab_strip, Rgba::from_hex(0xE8EEF5), Rgba::from_hex(0xEEF2F7));
        let tab_title = if vm.active_tab_title.is_empty() {
            vm.current_path
        } else {
            vm.active_tab_title
        };
        let tab_w = (measure_text_px(tab_title, bold_style) + 56).clamp(130, 220).min(w - 50);
        let active_tab = Rect::new(8, 6, tab_w, tab_h - 6);
        s.fill_top_rounded_vgrad(active_tab, 6, Rgba::from_hex(0xF9F9F9), Rgba::from_hex(0xF9F9F9));
        s.draw_icon(
            active_tab.x + 8,
            active_tab.y + 6,
            explorer_icon_kind_for_nav(tab_title, vm.current_path),
            FolderIconStyle::Fluent,
            cfg.icon_provider,
        );
        s.draw_text(
            active_tab.x + 28,
            active_tab.y + 8,
            tab_title,
            Rgba::from_hex(0x1A1A1A),
            bold_style,
            active_tab.right() - 20,
        );
        s.draw_text(active_tab.right() - 14, active_tab.y + 8, "x", Rgba::from_hex(0x666666), style, active_tab.right() - 2);

        let plus_r = Rect::new(active_tab.right() + 6, 8, 24, 22);
        if is_hovered(vm.hover_pos, plus_r) {
            s.fill_rounded_rect(plus_r, 4, Rgba::from_hex(0xDCE3EC));
        }
        s.draw_text(plus_r.x + 8, plus_r.y + 5, "+", Rgba::from_hex(0x1A1A1A), bold_style, plus_r.right() - 2);
        zones.command_btns.push(("+".to_string(), plus_r));
        tab_strip.bottom()
    } else {
        0
    };

    // Rounded address & search pills row.
    let nav_r = Rect::new(0, nav_y, w, nav_h);
    s.fill_rect(nav_r, Rgba::from_hex(0xF9F9F9));
    s.draw_hline(0, w - 1, nav_r.bottom() - 1, Rgba::from_hex(0xEAEAEA));

    let back_r = Rect::new(8, nav_r.y + 7, 26, 26);
    let fwd_r = Rect::new(38, nav_r.y + 7, 26, 26);
    let up_r = Rect::new(68, nav_r.y + 7, 26, 26);
    for (r, enabled) in [
        (back_r, cfg.can_back),
        (fwd_r, cfg.can_forward),
        (up_r, cfg.can_up),
    ] {
        if enabled && is_hovered(vm.hover_pos, r) {
            s.fill_rounded_rect(r, 4, Rgba::from_hex(0xEAEAEA));
        }
    }
    s.draw_arrow_left(
        back_r.x + 13,
        back_r.y + 13,
        if cfg.can_back { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xBDBDBD) },
    );
    s.draw_arrow_right(
        fwd_r.x + 13,
        fwd_r.y + 13,
        if cfg.can_forward { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xBDBDBD) },
    );
    s.draw_arrow_up(
        up_r.x + 13,
        up_r.y + 13,
        if cfg.can_up { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xBDBDBD) },
    );
    zones.back_btn = Some(back_r);
    zones.forward_btn = Some(fwd_r);
    zones.up_btn = Some(up_r);

    let search_w = ((w * 26) / 100).clamp(130, 230);
    let addr_r = Rect::new(104, nav_r.y + 6, (w - 104 - search_w - 20).max(80), 28);
    s.fill_rounded_rect(addr_r, 6, Rgba::from_hex(0xFFFFFF));
    s.stroke_rounded_rect(addr_r, 6, Rgba::from_hex(0xE0E0E0));
    s.draw_icon(
        addr_r.x + 6,
        addr_r.y + 6,
        explorer_icon_kind_for_nav(vm.current_path, vm.current_path),
        FolderIconStyle::Fluent,
        cfg.icon_provider,
    );
    let raw_addr = if vm.address_text.is_empty() {
        vm.current_path
    } else {
        vm.address_text
    };
    draw_breadcrumb_bar(
        s,
        addr_r,
        raw_addr,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0x1A1A1A),
        Rgba::from_hex(0x666666),
        Rgba::from_hex(0xEEF3F9),
        Rgba::from_hex(0xD2DDE9),
        4,
    );
    zones.address_bar = addr_r;

    let search_r = Rect::new(addr_r.right() + 10, nav_r.y + 6, (w - addr_r.right() - 18).max(60), 28);
    s.fill_rounded_rect(search_r, 6, Rgba::from_hex(0xFFFFFF));
    s.stroke_rounded_rect(search_r, 6, Rgba::from_hex(0xE0E0E0));
    let search_lbl = if vm.search_text.is_empty() {
        "Search"
    } else {
        vm.search_text
    };
    s.draw_text(
        search_r.x + 10,
        search_r.y + 8,
        search_lbl,
        if vm.search_text.is_empty() {
            Rgba::from_hex(0x6D6D6D)
        } else {
            Rgba::from_hex(0x1A1A1A)
        },
        style,
        search_r.right() - 26,
    );
    s.draw_magnifying_glass(search_r.right() - 14, search_r.y + 13, Rgba::from_hex(0x555555));
    zones.search_box = Some(search_r);

    // 48px Fluent Command Bar with crisp 16x16 anti-aliased glyphs and rounded hover pills.
    let cmd_r = Rect::new(0, nav_r.bottom(), w, cmd_h);
    s.fill_rect(cmd_r, Rgba::from_hex(0xF5F7FA));
    s.draw_hline(0, w - 1, cmd_r.bottom() - 1, Rgba::from_hex(0xE5E5E5));
    let mut cx = 10;
    let in_recycle_bin = is_recycle_bin_path(vm.current_path);
    let win11_cmds: &[&str] = if in_recycle_bin {
        &["Restore", "Empty Recycle Bin", "Delete", "Sort", "View"]
    } else {
        &["+ New", "Cut", "Copy", "Paste", "Rename", "Share", "Delete", "Sort", "View"]
    };
    for (idx, &cmd) in win11_cmds.iter().enumerate() {
        let lbl_style = if idx == 0 && !in_recycle_bin {
            bold_style
        } else {
            style
        };
        let label_w = measure_text_px(cmd, lbl_style);
        let cw = 7 + 16 + 6 + label_w + 8;
        if cx + cw > w - 8 {
            break;
        }
        let br = Rect::new(cx, cmd_r.y + 8, cw, cmd_h - 16);
        if is_hovered(vm.hover_pos, br) {
            s.fill_rounded_rect(br, 5, Rgba::from_hex(0xE9EEF4));
            s.stroke_rounded_rect(br, 5, Rgba::from_hex(0xD4DCE6));
        } else if cmd == "Paste" && cfg.has_clipboard {
            s.fill_rounded_rect(br, 5, Rgba::from_hex(0xEDF4FC));
            s.stroke_rounded_rect(br, 5, Rgba::from_hex(0xC5DDF5));
        }
        let fg = if idx == 0 && !in_recycle_bin {
            Rgba::from_hex(0x0067C0)
        } else {
            Rgba::from_hex(0x1A1A1A)
        };
        let accent = Rgba::from_hex(0x0067C0);
        s.draw_cmd_icon(
            br.x + 7,
            br.y + (br.h - 16).max(0) / 2,
            cmd,
            fg,
            accent,
        );
        let text_y = br.y + (br.h - 11).max(0) / 2;
        s.draw_text(
            br.x + 29,
            text_y,
            cmd,
            fg,
            lbl_style,
            br.right() - 4,
        );
        zones.command_btns.push((cmd.to_string(), br));
        cx += cw + 3;
        let needs_sep = if in_recycle_bin {
            idx == 2
        } else {
            idx == 0 || idx == 6
        };
        if needs_sep && cx + 10 < w - 8 {
            s.draw_vline(cx + 2, cmd_r.y + 11, cmd_r.bottom() - 11, Rgba::from_hex(0xDCDCDC));
            cx += 7;
        }
    }

    // Left NavigationView sidebar + rounded-row listview + optional Details/Preview pane.
    let body_y = cmd_r.bottom();
    let body_h = (h - status_h - body_y).max(24);
    let list_x = if cfg.show_nav_pane {
        let side_w = ((w * 24) / 100).clamp(155, 220).min((w / 2).max(75));
        let side_r = Rect::new(0, body_y, side_w, body_h);
        s.fill_rect(side_r, Rgba::from_hex(0xF3F5F8));
        s.draw_vline(side_r.right() - 1, side_r.y, side_r.bottom() - 1, Rgba::from_hex(0xE8EAEF));
        zones.nav_pane_rect = Some(side_r);

        let nav_rows = collect_nav_rows(vm, cfg, &["Home", "Gallery", "OneDrive", "This PC", "Network"]);
        for (idx, node) in nav_rows.iter().enumerate() {
            let ry = side_r.y + 8 + (idx as i32) * 28;
            if ry + 26 > side_r.bottom() {
                break;
            }
            let nr = Rect::new(side_r.x + 8, ry, side_r.w - 16, 26);
            let active = vm.current_path.eq_ignore_ascii_case(&node.path)
                || (idx == 0 && vm.current_path.eq_ignore_ascii_case("Home"))
                || vm.current_path.ends_with(&node.label);
            if active {
                s.fill_rounded_rect(nr, 5, Rgba::from_hex(0xE5ECF4));
                s.fill_rounded_rect(Rect::new(nr.x, nr.y + 5, 3, nr.h - 10), 1, Rgba::from_hex(0x0067C0));
            } else if is_hovered(vm.hover_pos, nr) {
                s.fill_rounded_rect(nr, 5, Rgba::from_hex(0xEBF0F5));
            }
            draw_nav_tree_row(
                s,
                idx,
                node,
                nr,
                side_r.right(),
                nr.x + 4,
                14,
                vm,
                cfg,
                zones,
                Rgba::from_hex(0x6D6D6D),
                Rgba::from_hex(0x1A1A1A),
                Rgba::from_hex(0x1A1A1A),
                style,
                FolderIconStyle::Fluent,
            );
        }
        side_r.right()
    } else {
        0
    };

    let content_r = Rect::new(list_x, body_y, (w - list_x).max(30), body_h);
    let list_r = draw_right_side_panes(
        s,
        content_r,
        vm,
        cfg,
        zones,
        cfg.show_details_pane,
        cfg.show_preview_pane,
        Rgba::from_hex(0xF8F9FB),
        Rgba::from_hex(0xE8EAEF),
        Rgba::from_hex(0x1A1A1A),
        Rgba::from_hex(0x5A5A5A),
        FolderIconStyle::Fluent,
    );
    draw_explorer_items_view(
        s,
        list_r,
        vm,
        cfg,
        zones,
        ["Name", "Date modified", "Type", "Size"],
        false,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xECECEC),
        28,
        Rgba::from_hex(0xE5F1FB),
        Some(Rgba::from_hex(0x99C7EE)),
        Rgba::from_hex(0x1A1A1A),
        Rgba::from_hex(0xF5F5F5),
        FolderIconStyle::Fluent,
        4,
        sort_col,
        sort_asc,
    );

    // Clean status bar with pane toggles.
    let status_r = Rect::new(0, h - status_h, w, status_h);
    s.fill_rect(status_r, Rgba::from_hex(0xF3F5F8));
    s.draw_hline(0, w - 1, status_r.y, Rgba::from_hex(0xE5E5E5));
    s.draw_text(12, status_r.y + 7, vm.status_text, Rgba::from_hex(0x444444), style, (w - 64).max(40));
    draw_pane_toggle_buttons(
        s,
        status_r,
        vm,
        cfg,
        zones,
        Rgba::from_hex(0xE5ECF4),
        Rgba::from_hex(0x0067C0),
        Rgba::from_hex(0xEBF0F5),
        Rgba::from_hex(0x1A1A1A),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn sample_items() -> Vec<ExplorerItem> {
        vec![
            ExplorerItem {
                name: "Windows".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 05:00 AM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "Program Files".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 04:12 AM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: true,
            },
            ExplorerItem {
                name: "readme.txt".to_string(),
                is_dir: false,
                date_modified: "12/13/2026 11:30 PM".to_string(),
                item_type: "Text Document".to_string(),
                size_label: "4 KB".to_string(),
                selected: false,
            },
        ]
    }

    #[test]
    fn renders_all_6_explorer_eras_distinctly_with_valid_hit_zones() {
        let items = sample_items();
        let navs = ["Desktop", "Documents", "This PC", "Network"];
        let mut signatures: HashSet<Vec<u8>> = HashSet::new();
        let w = 800u32;
        let h = 520u32;
        let bounds = Rect::new(0, 0, w as i32, h as i32);

        for era in ExplorerEra::ALL {
            let vm = ExplorerViewModel {
                era,
                current_path: "C:\\Users\\vida",
                address_text: "C:\\Users\\vida",
                search_text: "",
                nav_items: &navs,
                items: &items,
                status_text: "3 items | 1 item selected",
                can_back: true,
                can_forward: false,
                active_tab_title: "vida",
                hover_pos: Some((300, 180)),
                scroll_y: 0,
            };

            let (rgba, zones) = render_explorer_window_rgba32(&vm, w, h);
            assert_eq!(rgba.len(), (w * h * 4) as usize);
            assert!(rgba.iter().any(|&b| b != 0));
            assert!(bounds.contains_rect(zones.address_bar));
            assert_eq!(zones.nav_rects.len(), navs.len());
            assert_eq!(zones.item_rects.len(), items.len());
            assert!(!zones.command_btns.is_empty());

            for &(_, r) in &zones.nav_rects {
                assert!(bounds.contains_rect(r), "nav rect out of bounds for {era:?}: {r:?}");
            }
            for &(_, r) in &zones.item_rects {
                assert!(bounds.contains_rect(r), "item rect out of bounds for {era:?}: {r:?}");
            }
            for (lbl, r) in &zones.command_btns {
                assert!(!lbl.is_empty());
                assert!(bounds.contains_rect(*r), "command btn {lbl} out of bounds for {era:?}");
            }

            match era {
                ExplorerEra::Win31FileManager => {
                    assert!(zones.back_btn.is_none());
                    assert!(zones.search_box.is_none());
                }
                ExplorerEra::Classic9x2k | ExplorerEra::WinXpLuna => {
                    assert!(zones.back_btn.is_some());
                    assert!(zones.forward_btn.is_some());
                    assert!(zones.up_btn.is_some());
                }
                ExplorerEra::Win7Aero => {
                    assert!(zones.back_btn.is_some());
                    assert!(zones.forward_btn.is_some());
                    assert!(zones.search_box.is_some());
                }
                ExplorerEra::Win81_10Ribbon | ExplorerEra::Win11WinUi3 => {
                    assert!(zones.back_btn.is_some());
                    assert!(zones.forward_btn.is_some());
                    assert!(zones.up_btn.is_some());
                    assert!(zones.search_box.is_some());
                }
            }

            assert!(
                signatures.insert(rgba),
                "era {era:?} rendered identical framebuffer to another era"
            );
        }
        assert_eq!(signatures.len(), 6);
    }

    #[test]
    fn explorer_winxp_luna_has_shellstyle_blue_gradient_left_pane() {
        let items = sample_items();
        let vm = ExplorerViewModel {
            era: ExplorerEra::WinXpLuna,
            current_path: "C:\\",
            address_text: "C:\\",
            search_text: "",
            nav_items: &["Desktop", "My Documents", "My Computer"],
            items: &items,
            status_text: "3 objects",
            can_back: true,
            can_forward: true,
            active_tab_title: "Local Disk (C:)",
            hover_pos: None,
            scroll_y: 0,
        };
        let (rgba, _zones) = render_explorer_window_rgba32(&vm, 760, 480);
        // Sample left margin inside shellstyle.dll blue gradient (x=4, y=120).
        let idx = (120usize * 760 + 4) * 4;
        assert!(
            rgba[idx + 2] > rgba[idx] + 60,
            "expected blue shellstyle gradient pixel, got rgb=({},{},{})",
            rgba[idx],
            rgba[idx + 1],
            rgba[idx + 2]
        );
    }

    #[test]
    fn explorer_handles_zero_size_and_scroll_clipping_safely() {
        let items = sample_items();
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            current_path: "C:\\",
            address_text: "C:\\",
            search_text: "readme",
            nav_items: &["Home", "This PC"],
            items: &items,
            status_text: "3 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "Home",
            hover_pos: None,
            scroll_y: 40,
        };
        let (empty_buf, _) = render_explorer_window_rgba32(&vm, 0, 0);
        assert!(empty_buf.is_empty());

        let (rgba, zones) = render_explorer_window_rgba32(&vm, 640, 400);
        assert_eq!(rgba.len(), 640 * 400 * 4);
        // With scroll_y = 40 and row_h = 28, item 0 is scrolled above viewport.
        assert!(zones.item_rects.iter().all(|&(idx, _)| idx >= 1));
    }

    #[test]
    fn column_header_rects_populated_and_hit_testable_in_all_6_eras() {
        let items = sample_items();
        let navs = ["Desktop", "Documents", "This PC"];
        let w = 800u32;
        let h = 520u32;
        let bounds = Rect::new(0, 0, w as i32, h as i32);

        for era in ExplorerEra::ALL {
            let vm = ExplorerViewModel {
                era,
                current_path: "C:\\Users\\vida",
                address_text: "C:\\Users\\vida",
                search_text: "",
                nav_items: &navs,
                items: &items,
                status_text: "3 items",
                can_back: true,
                can_forward: false,
                active_tab_title: "vida",
                hover_pos: None,
                scroll_y: 0,
            };
            let (_rgba, zones) = render_explorer_window_sorted_rgba32(&vm, w, h, 0, true);
            assert_eq!(
                zones.column_header_rects.len(),
                4,
                "expected 4 column headers for {era:?}"
            );

            let mut seen_cols = HashSet::new();
            for &(col, r) in &zones.column_header_rects {
                assert!(col < 4, "invalid col index {col} for {era:?}");
                assert!(seen_cols.insert(col), "duplicate col {col} for {era:?}");
                assert!(bounds.contains_rect(r), "col {col} out of bounds for {era:?}: {r:?}");
                assert!(r.w > 10 && r.h >= 16, "col {col} too small for {era:?}: {r:?}");
                // Hit-test center point hits this exact column and no other.
                let cx = r.x + r.w / 2;
                let cy = r.y + r.h / 2;
                let hits: Vec<usize> = zones
                    .column_header_rects
                    .iter()
                    .filter(|&&(_, hr)| hr.contains_point(cx, cy))
                    .map(|&(c, _)| c)
                    .collect();
                assert_eq!(hits, vec![col], "center hit mismatch for {era:?} col {col}");
            }
            assert_eq!(seen_cols.len(), 4);
        }
    }

    #[test]
    fn sort_explorer_items_groups_folders_and_sorts_naturally() {
        let mut items = vec![
            ExplorerItem {
                name: "file10.txt".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 03:00 PM".to_string(),
                item_type: "Text Document".to_string(),
                size_label: "10 KB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "file2.txt".to_string(),
                is_dir: false,
                date_modified: "12/13/2026 09:00 AM".to_string(),
                item_type: "Text Document".to_string(),
                size_label: "2 KB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "beta".to_string(),
                is_dir: true,
                date_modified: "12/12/2026 08:00 AM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "Alpha".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 05:00 AM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: false,
            },
        ];

        // Ascending Name: folders first (Alpha, beta), then natural file order (file2.txt, file10.txt).
        sort_explorer_items(&mut items, 0, true);
        let asc_names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(asc_names, vec!["Alpha", "beta", "file2.txt", "file10.txt"]);

        // Descending Name: folders stay grouped ahead of files (beta, Alpha), then files descending (file10.txt, file2.txt).
        sort_explorer_items(&mut items, 0, false);
        let desc_names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(desc_names, vec!["beta", "Alpha", "file10.txt", "file2.txt"]);

        // Ascending Date modified: folders first by date (beta 12/12 < Alpha 12/14), then files by date.
        sort_explorer_items(&mut items, 1, true);
        let date_names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(date_names, vec!["beta", "Alpha", "file2.txt", "file10.txt"]);
    }

    #[test]
    fn sort_explorer_items_numeric_size_and_type() {
        let mut items = vec![
            ExplorerItem {
                name: "big.iso".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "Disc Image File".to_string(),
                size_label: "2 GB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "medium.bin".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "BIN File".to_string(),
                size_label: "1 MB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "tiny.cfg".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "CFG File".to_string(),
                size_label: "512 B".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "small.txt".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "Text Document".to_string(),
                size_label: "2 KB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "Docs".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: false,
            },
        ];

        // Col 3 ascending: folder first, then 512 B < 2 KB < 1 MB < 2 GB.
        sort_explorer_items(&mut items, 3, true);
        let asc_sizes: Vec<&str> = items.iter().map(|i| i.size_label.as_str()).collect();
        assert_eq!(asc_sizes, vec!["", "512 B", "2 KB", "1 MB", "2 GB"]);

        // Col 3 descending: folder stays grouped ahead of files, then 2 GB > 1 MB > 2 KB > 512 B.
        sort_explorer_items(&mut items, 3, false);
        let desc_sizes: Vec<&str> = items.iter().map(|i| i.size_label.as_str()).collect();
        assert_eq!(desc_sizes, vec!["", "2 GB", "1 MB", "2 KB", "512 B"]);

        // Col 2 ascending: folder first, then BIN File < CFG File < Disc Image File < Text Document.
        sort_explorer_items(&mut items, 2, true);
        let types: Vec<&str> = items.iter().map(|i| i.item_type.as_str()).collect();
        assert_eq!(
            types,
            vec!["File folder", "BIN File", "CFG File", "Disc Image File", "Text Document"]
        );
    }

    #[test]
    fn sort_chevron_renders_distinctly_for_direction_and_column() {
        let items = sample_items();
        let navs = ["Home", "This PC"];
        let w = 800u32;
        let h = 480u32;

        for era in ExplorerEra::ALL {
            let vm = ExplorerViewModel {
                era,
                current_path: "C:\\",
                address_text: "C:\\",
                search_text: "",
                nav_items: &navs,
                items: &items,
                status_text: "3 items",
                can_back: false,
                can_forward: false,
                active_tab_title: "C:\\",
                hover_pos: None,
                scroll_y: 0,
            };

            let (rgba_asc, zones_asc) = render_explorer_window_sorted_rgba32(&vm, w, h, 0, true);
            let (rgba_desc, _) = render_explorer_window_sorted_rgba32(&vm, w, h, 0, false);
            let (rgba_size, _) = render_explorer_window_sorted_rgba32(&vm, w, h, 3, true);

            // Ascending vs descending chevron on col 0 must differ inside col 0 header rect.
            let col0 = zones_asc
                .column_header_rects
                .iter()
                .find(|&&(c, _)| c == 0)
                .map(|&(_, r)| r)
                .expect("col 0 header rect");
            let mut diff_dir_px = 0usize;
            for y in col0.y..col0.bottom() {
                for x in col0.x..col0.right() {
                    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    if rgba_asc[idx..idx + 4] != rgba_desc[idx..idx + 4] {
                        diff_dir_px += 1;
                    }
                }
            }
            assert!(
                diff_dir_px >= 6,
                "expected ascending/descending chevron difference in col 0 for {era:?}, got {diff_dir_px} px"
            );

            // Moving sort_col from 0 to 3 must render chevron pixels inside col 3 header rect.
            let col3 = zones_asc
                .column_header_rects
                .iter()
                .find(|&&(c, _)| c == 3)
                .map(|&(_, r)| r)
                .expect("col 3 header rect");
            let mut diff_col3_px = 0usize;
            for y in col3.y..col3.bottom() {
                for x in col3.x..col3.right() {
                    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    if rgba_asc[idx..idx + 4] != rgba_size[idx..idx + 4] {
                        diff_col3_px += 1;
                    }
                }
            }
            assert!(
                diff_col3_px >= 10,
                "expected sort chevron pixels in col 3 for {era:?}, got {diff_col3_px} px"
            );

            // Backward compatibility: render_explorer_window_rgba32 == sorted(0, true).
            let (rgba_compat, zones_compat) = render_explorer_window_rgba32(&vm, w, h);
            assert_eq!(rgba_compat, rgba_asc);
            assert_eq!(zones_compat, zones_asc);
        }
    }

    #[test]
    fn program_files_hierarchy_lists_real_subfolders_and_executables() {
        // Win7 (edition 8) has Internet Explorer; Win11 (edition 11) has Microsoft Edge.
        let pf_win7 = explorer_entries_for_path("C:\\Program Files", 8);
        let names_win7: Vec<&str> = pf_win7.iter().map(|i| i.name.as_str()).collect();
        for expected in [
            "Common Files",
            "Internet Explorer",
            "Windows NT",
            "Windows Media Player",
            "Windows Photo Viewer",
            "Movie Maker",
            "Outlook Express",
            "Notepad++",
            "Dev-Cpp",
            "IDA Free",
            "WinRAR",
            "Everything",
            "Foxit Software",
            "Audacity",
            "Blender Foundation",
            "Inkscape",
            "Microsoft VS Code",
            "Claude",
            "Cursor",
            "Vesktop",
            "Prism Launcher",
        ] {
            assert!(
                names_win7.contains(&expected),
                "missing expected folder '{expected}' in C:\\Program Files (Win7)"
            );
        }
        assert!(pf_win7.iter().all(|i| i.is_dir));

        let pf_win11 = explorer_entries_for_path("C:\\Program Files", 11);
        let names_win11: Vec<&str> = pf_win11.iter().map(|i| i.name.as_str()).collect();
        assert!(names_win11.contains(&"Microsoft Edge"));
        assert!(!names_win11.contains(&"Internet Explorer"));

        // Program Files (x86) also resolves real subfolders and children.
        let pf_x86 = explorer_entries_for_path("C:\\Program Files (x86)", 11);
        assert!(pf_x86.iter().any(|i| i.name == "Notepad++" && i.is_dir));

        // Drill into app subfolders and verify real .exe/.dll/document entries.
        let npp = explorer_entries_for_path("C:\\Program Files\\Notepad++", 11);
        assert!(npp.iter().any(|i| !i.is_dir && i.name == "notepad++.exe"));
        assert!(npp.iter().any(|i| !i.is_dir && i.name == "readme.txt"));

        let devcpp = explorer_entries_for_path("C:\\Program Files\\Dev-Cpp", 11);
        assert!(devcpp.iter().any(|i| !i.is_dir && i.name == "devcpp.exe"));

        let ida = explorer_entries_for_path("C:\\Program Files\\IDA Free", 11);
        assert!(ida.iter().any(|i| !i.is_dir && i.name == "ida64.exe"));

        let vscode = explorer_entries_for_path("C:\\Program Files\\Microsoft VS Code", 11);
        assert!(vscode.iter().any(|i| !i.is_dir && i.name == "Code.exe"));

        let win_nt = explorer_entries_for_path("C:\\Program Files\\Windows NT", 8);
        assert!(win_nt.iter().any(|i| i.is_dir && i.name == "Accessories"));
        assert!(win_nt.iter().any(|i| i.is_dir && i.name == "Pinball"));
        let accessories =
            explorer_entries_for_path("C:\\Program Files\\Windows NT\\Accessories", 8);
        assert!(accessories.iter().any(|i| !i.is_dir && i.name == "wordpad.exe"));
        let pinball = explorer_entries_for_path("C:\\Program Files\\Windows NT\\Pinball", 8);
        assert!(pinball.iter().any(|i| !i.is_dir && i.name == "pinball.exe"));

        // System32 and user folders also return authentic files.
        let sys32 = explorer_entries_for_path("C:\\Windows\\System32", 11);
        assert!(sys32.iter().any(|i| !i.is_dir && i.name == "cmd.exe"));
        assert!(sys32.iter().any(|i| !i.is_dir && i.name == "kernel32.dll"));

        let docs = explorer_entries_for_path("C:\\Users\\Darcy Reed\\Documents", 11);
        assert!(docs.iter().any(|i| !i.is_dir && i.name == "vibeOS_architecture.md"));
        let downloads = explorer_entries_for_path("Downloads", 11);
        assert!(downloads.iter().any(|i| !i.is_dir && i.name.ends_with(".exe")));
        let desktop = explorer_entries_for_path("Desktop", 11);
        assert!(!desktop.is_empty());
    }

    #[test]
    fn nav_state_back_forward_up_stacks_work_end_to_end() {
        let mut nav = ExplorerNavState::new("This PC");
        assert!(!nav.can_go_back());
        assert!(!nav.can_go_forward());
        assert!(nav.can_go_up());

        assert!(nav.navigate_to("C:\\"));
        assert!(nav.navigate_to("C:\\Program Files"));
        assert!(nav.navigate_to("C:\\Program Files\\Notepad++"));
        assert_eq!(nav.current_path, "C:\\Program Files\\Notepad++");
        assert!(nav.can_go_back());
        assert!(!nav.can_go_forward());

        // Back (<) twice
        assert!(nav.go_back());
        assert_eq!(nav.current_path, "C:\\Program Files");
        assert!(nav.can_go_forward());
        assert!(nav.go_back());
        assert_eq!(nav.current_path, "C:\\");

        // Forward (>) once
        assert!(nav.go_forward());
        assert_eq!(nav.current_path, "C:\\Program Files");

        // Up (^) climbs C:\Program Files -> C:\ -> This PC -> Desktop -> None
        assert!(nav.go_up());
        assert_eq!(nav.current_path, "C:\\");
        assert!(!nav.can_go_forward());
        assert!(nav.go_up());
        assert_eq!(nav.current_path, "This PC");
        assert!(nav.go_up());
        assert_eq!(nav.current_path, "Desktop");
        assert!(!nav.can_go_up());
        assert!(!nav.go_up());
    }

    #[test]
    fn nav_pane_caret_click_expands_and_collapses_tree_nodes() {
        let mut nav = ExplorerNavState::new("C:\\Program Files");
        // Collapse C:\Program Files first so it starts with `>` caret.
        assert!(nav.is_tree_node_expanded("C:\\Program Files"));
        assert!(!nav.toggle_tree_node("C:\\Program Files"));
        assert!(!nav.is_tree_node_expanded("C:\\Program Files"));

        let path = nav.current_path.clone();
        let items = explorer_entries_for_path(&path, 11);
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            current_path: &path,
            address_text: &path,
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "21 items",
            can_back: nav.can_go_back(),
            can_forward: nav.can_go_forward(),
            active_tab_title: "Program Files",
            hover_pos: None,
            scroll_y: 0,
        };

        let collapsed_tree_len = nav.visible_nav_tree_nodes(ExplorerEra::Win11WinUi3, 11).len();
        let (rgba_collapsed, zones_collapsed) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 900, 620, 0, true);
        assert!(
            !zones_collapsed
                .nav_node_paths
                .iter()
                .any(|(_, p, _)| p.starts_with("C:\\Program Files\\"))
        );

        // Find the caret rect for `C:\Program Files` and simulate clicking its center.
        let (_, _, caret_r) = zones_collapsed
            .nav_caret_rects
            .iter()
            .find(|(_, p, _)| p.eq_ignore_ascii_case("C:\\Program Files"))
            .cloned()
            .expect("Program Files caret rect should be present in expanded C:\\ tree");

        let hit = hit_test_explorer(
            &zones_collapsed,
            caret_r.x + caret_r.w / 2,
            caret_r.y + caret_r.h / 2,
        );
        assert!(
            matches!(hit, Some(ExplorerHitZone::NavCaret { ref path, .. }) if path.eq_ignore_ascii_case("C:\\Program Files")),
            "expected NavCaret hit for C:\\Program Files, got {hit:?}"
        );
        assert!(apply_explorer_hit(&mut nav, hit.as_ref().unwrap()));
        assert!(nav.is_tree_node_expanded("C:\\Program Files"));

        // Re-render: tree now shows child folders under Program Files and pixels differ.
        let expanded_tree_len = nav.visible_nav_tree_nodes(ExplorerEra::Win11WinUi3, 11).len();
        assert!(expanded_tree_len > collapsed_tree_len);
        let (rgba_expanded, zones_expanded) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 900, 620, 0, true);
        assert!(
            zones_expanded
                .nav_node_paths
                .iter()
                .any(|(_, p, _)| p.starts_with("C:\\Program Files\\")),
            "expected expanded Program Files child nodes in rendered nav pane"
        );
        assert_ne!(rgba_collapsed, rgba_expanded);

        // Clicking the caret again collapses back to `>`.
        assert!(apply_explorer_hit(&mut nav, hit.as_ref().unwrap()));
        assert!(!nav.is_tree_node_expanded("C:\\Program Files"));
    }

    #[test]
    fn breadcrumb_chevron_opens_sibling_dropdown_and_navigates() {
        let mut nav = ExplorerNavState::new("C:\\Program Files\\Notepad++");
        let path = nav.current_path.clone();
        let items = explorer_entries_for_path(&path, 11);
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            current_path: &path,
            address_text: &path,
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "6 items",
            can_back: nav.can_go_back(),
            can_forward: nav.can_go_forward(),
            active_tab_title: "Notepad++",
            hover_pos: None,
            scroll_y: 0,
        };

        let zones_closed = explorer_hit_zones(&vm, &nav, 11, 900, 560, 0, true);
        assert!(zones_closed.breadcrumb_dropdown_rects.is_empty());
        assert!(zones_closed.breadcrumb_segment_rects.len() >= 3);
        assert!(zones_closed.breadcrumb_chevron_rects.len() >= 2);

        // Click the `>` chevron after segment 1 ("Program Files") to list its subfolders.
        let (_, chev_r) = zones_closed
            .breadcrumb_chevron_rects
            .iter()
            .find(|&&(idx, _)| idx == 1)
            .copied()
            .expect("chevron after Program Files segment");
        let hit = hit_test_explorer(
            &zones_closed,
            chev_r.x + chev_r.w / 2,
            chev_r.y + chev_r.h / 2,
        );
        assert_eq!(hit, Some(ExplorerHitZone::BreadcrumbChevron { index: 1 }));
        assert!(apply_explorer_hit(&mut nav, hit.as_ref().unwrap()));
        assert_eq!(nav.open_breadcrumb_dropdown, Some(1));

        // Re-render with dropdown open and click a sibling folder inside it.
        let (_rgba_open, zones_open) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 900, 560, 0, true);
        assert!(!zones_open.breadcrumb_dropdown_rects.is_empty());
        let (target_path, item_r) = zones_open.breadcrumb_dropdown_rects[0].clone();
        let drop_hit = hit_test_explorer(
            &zones_open,
            item_r.x + item_r.w / 2,
            item_r.y + item_r.h / 2,
        );
        assert_eq!(
            drop_hit,
            Some(ExplorerHitZone::BreadcrumbDropdownItem {
                path: target_path.clone()
            })
        );
        assert!(apply_explorer_hit(&mut nav, drop_hit.as_ref().unwrap()));
        assert_eq!(nav.current_path, target_path);
        assert_eq!(nav.open_breadcrumb_dropdown, None);
    }

    #[test]
    fn toggling_nav_details_and_preview_panes_updates_layout_cleanly() {
        let mut nav = ExplorerNavState::new("C:\\Program Files\\Notepad++");
        let path = nav.current_path.clone();
        let mut items = explorer_entries_for_path(&path, 11);
        if let Some(first) = items.first_mut() {
            first.selected = true;
        }
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            current_path: &path,
            address_text: &path,
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "6 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "Notepad++",
            hover_pos: None,
            scroll_y: 0,
        };

        let (rgba_default, zones_default) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 920, 540, 0, true);
        assert!(zones_default.nav_pane_rect.is_some());
        assert!(zones_default.details_pane_rect.is_some());
        assert!(zones_default.preview_pane_rect.is_none());
        // Win 8.1/10/11 status bars use compact view-mode icon toggles instead of literal pane text buttons.
        assert!(zones_default.nav_pane_toggle_btn.is_none());
        assert!(zones_default.details_pane_toggle_btn.is_none());
        assert!(zones_default.preview_pane_toggle_btn.is_none());
        assert!(zones_default.command_btns.iter().any(|(lbl, _)| lbl == "view_details"));
        let grid_btn = zones_default
            .command_btns
            .iter()
            .find(|(lbl, _)| lbl == "view_large_icons")
            .map(|(_, r)| *r)
            .expect("Win11 status bar must include compact Large Icons view toggle");
        let hit_grid = hit_test_explorer(
            &zones_default,
            grid_btn.x + grid_btn.w / 2,
            grid_btn.y + grid_btn.h / 2,
        );
        assert_eq!(
            hit_grid,
            Some(ExplorerHitZone::CommandButton {
                label: "view_large_icons".to_string()
            })
        );

        // Hide Navigation Pane cleanly.
        nav.toggle_nav_pane();

        let (rgba_no_nav, zones_no_nav) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 920, 540, 0, true);
        assert!(zones_no_nav.nav_pane_rect.is_none());
        assert_ne!(rgba_default, rgba_no_nav);

        // Enable Preview Pane and hide Details Pane.
        nav.toggle_preview_pane();
        nav.toggle_details_pane();
        let (rgba_preview, zones_preview) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 920, 540, 0, true);
        assert!(zones_preview.preview_pane_rect.is_some());
        assert!(zones_preview.details_pane_rect.is_none());
        assert_ne!(rgba_no_nav, rgba_preview);

        // Also verify Win7 command bar pane toggles and bottom Details Pane hide cleanly.
        let vm_win7 = ExplorerViewModel {
            era: ExplorerEra::Win7Aero,
            ..vm
        };
        let mut nav7 = ExplorerNavState::new("C:\\Program Files");
        let (_, z7_on) = render_explorer_window_interactive_rgba32(&vm_win7, &nav7, 8, 920, 540, 0, true);
        assert!(z7_on.details_pane_rect.is_some());
        assert!(z7_on.nav_pane_toggle_btn.is_some());
        assert!(z7_on.details_pane_toggle_btn.is_some());
        assert!(z7_on.preview_pane_toggle_btn.is_some());
        let nav7_btn = z7_on.nav_pane_toggle_btn.unwrap();
        let hit_nav7 = hit_test_explorer(
            &z7_on,
            nav7_btn.x + nav7_btn.w / 2,
            nav7_btn.y + nav7_btn.h / 2,
        );
        assert_eq!(hit_nav7, Some(ExplorerHitZone::ToggleNavPane));
        apply_explorer_hit(&mut nav7, hit_nav7.as_ref().unwrap());
        nav7.toggle_details_pane();
        let (_, z7_off) = render_explorer_window_interactive_rgba32(&vm_win7, &nav7, 8, 920, 540, 0, true);
        assert!(z7_off.nav_pane_rect.is_none());
        assert!(z7_off.details_pane_rect.is_none());
    }

    #[test]
    fn win81_nav_pane_shows_favorites_while_win10_shows_quick_access() {
        let nav = ExplorerNavState::new("This PC");
        let win81_nodes = nav.visible_nav_tree_nodes(ExplorerEra::Win81_10Ribbon, 9);
        assert!(
            win81_nodes.iter().any(|n| n.label == "Favorites"),
            "Windows 8.1 navigation pane must show Favorites"
        );
        assert!(
            !win81_nodes.iter().any(|n| n.label == "Quick access"),
            "Windows 8.1 navigation pane must not show Windows 10 Quick access"
        );

        let win10_nodes = nav.visible_nav_tree_nodes(ExplorerEra::Win81_10Ribbon, 10);
        assert!(
            win10_nodes.iter().any(|n| n.label == "Quick access"),
            "Windows 10 navigation pane must keep Quick access"
        );
    }

    #[test]
    fn network_node_expands_in_nav_pane_and_lists_network_devices() {
        let mut nav = ExplorerNavState::new("This PC");
        let nodes_before = nav.visible_nav_tree_nodes(ExplorerEra::Win11WinUi3, 11);
        let net_node = nodes_before
            .iter()
            .find(|n| n.path.eq_ignore_ascii_case("Network"))
            .expect("Network top-level node must exist in Navigation Pane");
        assert!(net_node.has_children, "Network node must be expandable");
        assert!(!net_node.expanded);

        // Expand Network node and confirm VIBEOS-PC and WORKGROUP children appear.
        assert!(nav.toggle_tree_node("Network"));
        let nodes_after = nav.visible_nav_tree_nodes(ExplorerEra::Win11WinUi3, 11);
        assert!(nodes_after.iter().any(|n| n.label == "VIBEOS-PC" && n.depth == 1));
        assert!(nodes_after.iter().any(|n| n.label == "WORKGROUP" && n.depth == 1));

        // Verify explorer_entries_for_path("Network", ...) returns real network devices.
        let net_entries = explorer_entries_for_path("Network", 11);
        assert!(net_entries.iter().any(|e| e.name == "VIBEOS-PC" && e.is_dir));
        assert!(net_entries.iter().any(|e| e.name == "WORKGROUP" && e.is_dir));

        let host_shares = explorer_entries_for_path("Network\\VIBEOS-PC", 11);
        assert!(host_shares.iter().any(|e| e.name == "Public" && e.is_dir));
        assert!(host_shares.iter().any(|e| e.name == "Users" && e.is_dir));
    }

    #[test]
    fn nav_pane_caret_rect_is_strictly_left_of_icon_rect_with_zero_overlap() {
        let nav = ExplorerNavState::new("This PC");
        let items = explorer_entries_for_path("This PC", 11);
        for era in ExplorerEra::ALL {
            let vm = ExplorerViewModel {
                era,
                current_path: "This PC",
                address_text: "This PC",
                search_text: "",
                nav_items: &[],
                items: &items,
                status_text: "8 items",
                can_back: false,
                can_forward: false,
                active_tab_title: "This PC",
                hover_pos: None,
                scroll_y: 0,
            };
            let (_rgba, zones) =
                render_explorer_window_interactive_rgba32(&vm, &nav, 11, 900, 560, 0, true);
            assert!(
                !zones.nav_caret_rects.is_empty(),
                "expected expandable nav carets for {era:?}"
            );
            assert!(
                !zones.nav_icon_rects.is_empty(),
                "expected nav icon rects for {era:?}"
            );
            for (idx, path, caret_r) in &zones.nav_caret_rects {
                let (_, _, icon_r) = zones
                    .nav_icon_rects
                    .iter()
                    .find(|(i, _, _)| i == idx)
                    .expect("matching nav icon rect for caret");
                assert!(
                    caret_r.x + caret_r.w <= icon_r.x,
                    "caret overlaps icon for {era:?} node '{path}': caret={caret_r:?}, icon={icon_r:?}"
                );
            }
        }
    }

    #[test]
    fn default_resolved_col_widths_fit_proportionally_with_min_48px_and_zero_cutoff() {
        let nav = ExplorerNavState::default();
        assert_eq!(nav.col_widths, [0, 0, 0, 0]);
        for list_w in [200, 240, 360, 500, 600, 820, 1200] {
            let widths = nav.resolved_col_widths(list_w);
            let sum: i32 = widths.iter().sum();
            assert_eq!(sum, list_w, "column widths must sum to list_w={list_w}: {widths:?}");
            for (i, &w) in widths.iter().enumerate() {
                assert!(
                    w >= EXPLORER_MIN_COL_WIDTH,
                    "column {i} below 48px minimum for list_w={list_w}: {widths:?}"
                );
            }
        }
        // Check exact 42% / 22% / 20% / 16% proportions at list_w = 600.
        assert_eq!(nav.resolved_col_widths(600), [252, 132, 120, 96]);
    }

    #[test]
    fn interactive_col_resize_drags_smoothly_and_clamps_to_min_48px() {
        let mut nav = ExplorerNavState::new("C:\\Windows");
        let list_w = 600;
        assert_eq!(nav.resolved_col_widths(list_w), [252, 132, 120, 96]);

        // Drag divider 0 right by +48px: col 0 grows 252 -> 300, col 1 shrinks 132 -> 84.
        nav.begin_col_resize(0, 252, list_w);
        assert!(nav.resizing_col.is_some());
        nav.drag_col_resize(300);
        assert_eq!(nav.col_widths[0], 300);
        assert_eq!(nav.col_widths[1], 84);
        assert_eq!(nav.col_widths.iter().sum::<i32>(), list_w);

        // Drag far left: col 0 clamps at 48px minimum.
        nav.drag_col_resize(-500);
        assert_eq!(nav.col_widths[0], EXPLORER_MIN_COL_WIDTH);
        assert_eq!(nav.col_widths.iter().sum::<i32>(), list_w);

        // End drag: further drags do not mutate widths.
        nav.end_col_resize();
        assert!(nav.resizing_col.is_none());
        let frozen = nav.col_widths;
        nav.drag_col_resize(400);
        assert_eq!(nav.col_widths, frozen);

        // Verify hit_col_divider hits all 3 rendered divider rects.
        let items = explorer_entries_for_path("C:\\Windows", 11);
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            current_path: "C:\\Windows",
            address_text: "C:\\Windows",
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "12 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "Windows",
            hover_pos: None,
            scroll_y: 0,
        };
        let (_rgba, zones) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 900, 560, 0, true);
        for (div_idx, r) in zones.col_divider_rects.iter().enumerate() {
            assert_eq!(r.w, 6, "divider {div_idx} must be 6px wide");
            assert_eq!(
                hit_col_divider(&zones, r.x + r.w / 2, r.y + r.h / 2),
                Some(div_idx)
            );
        }
    }

    #[test]
    fn win11_omits_duplicate_tab_strip_by_default_and_embeds_when_enabled() {
        let mut nav = ExplorerNavState::new("This PC");
        assert!(!nav.embed_win11_tab_strip);
        let items = explorer_entries_for_path("This PC", 11);
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            current_path: "This PC",
            address_text: "This PC",
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "8 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "This PC",
            hover_pos: None,
            scroll_y: 0,
        };

        let (_, zones_no_tab) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 860, 520, 0, true);
        let back_no_tab = zones_no_tab.back_btn.expect("back button");
        assert!(
            back_no_tab.y < 20,
            "Win 11 nav bar should start at y=0 without duplicate tab bar, got y={}",
            back_no_tab.y
        );
        assert!(!zones_no_tab.command_btns.iter().any(|(l, _)| l == "+"));

        nav.embed_win11_tab_strip = true;
        let (_, zones_with_tab) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 11, 860, 520, 0, true);
        let back_with_tab = zones_with_tab.back_btn.expect("back button");
        assert!(back_with_tab.y >= 34);
        assert!(zones_with_tab.command_btns.iter().any(|(l, _)| l == "+"));
    }

    #[test]
    fn icon_provider_blits_real_rgba_sprites_into_explorer() {
        let mut nav = ExplorerNavState::new("This PC");
        // Collapse C:\ so Network is visible within the 520px viewport height.
        nav.toggle_tree_node("C:\\");
        let items = explorer_entries_for_path("This PC", 11);
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            current_path: "This PC",
            address_text: "This PC",
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "8 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "This PC",
            hover_pos: None,
            scroll_y: 0,
        };
        // Solid distinctive magenta 16x16 sprite for Network icon.
        let mut sprite = vec![0u8; 16 * 16 * 4];
        for px in sprite.chunks_exact_mut(4) {
            px[0] = 250;
            px[1] = 10;
            px[2] = 240;
            px[3] = 255;
        }
        let provider = |kind: ExplorerIconKind| -> Option<(&[u8], u32, u32)> {
            if kind == ExplorerIconKind::Network {
                Some((sprite.as_slice(), 16, 16))
            } else {
                None
            }
        };
        let (rgba, zones) = render_explorer_window_with_icons_rgba32(
            &vm,
            &nav,
            11,
            860,
            520,
            0,
            true,
            Some(&provider),
        );
        let (_, _, net_icon_r) = zones
            .nav_icon_rects
            .iter()
            .find(|(_, p, _)| p.eq_ignore_ascii_case("Network"))
            .expect("Network nav icon rect");
        let cx = (net_icon_r.x + 8) as usize;
        let cy = (net_icon_r.y + 8) as usize;
        let idx = (cy * 860 + cx) * 4;
        assert_eq!(&rgba[idx..idx + 4], &[250, 10, 240, 255]);
    }

    #[test]
    fn this_pc_renders_grouped_devices_and_drives_with_blue_utilization_bars_and_clickable_tiles() {
        let items = explorer_entries_for_path("This PC", 10);
        let w = 960u32;
        let h = 580u32;

        // Win 8.1/10 This PC: Folders (6) + Devices and drives (1: Local Disk (C:)) with blue #26A0DA bar.
        assert!(
            items.iter().any(|i| i.name == "Local Disk (C:)"),
            "default This PC must include Local Disk (C:)"
        );
        assert!(
            !items.iter().any(|i| i.name == "Data (D:)"),
            "default This PC must not include a fake Data (D:) drive"
        );
        let nav_children = explorer_tree_children("This PC", 10);
        assert!(
            nav_children.iter().any(|(label, path)| label == "Local Disk (C:)" && path == "C:\\"),
            "This PC nav tree must include Local Disk (C:)"
        );
        assert!(
            !nav_children.iter().any(|(label, path)| label == "Data (D:)" || path == "D:\\"),
            "This PC nav tree must not include a fake Data (D:) drive"
        );

        let mut nav10 = ExplorerNavState::new("This PC");
        let vm10 = ExplorerViewModel {
            era: ExplorerEra::Win81_10Ribbon,
            current_path: "This PC",
            address_text: "This PC",
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "7 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "This PC",
            hover_pos: None,
            scroll_y: 0,
        };
        let (rgba10, zones10) =
            render_explorer_window_interactive_rgba32(&vm10, &nav10, 10, w, h, 0, true);

        assert!(
            zones10.group_header_rects.iter().any(|(n, _)| n == "Folders"),
            "Win 8.1/10 This PC must render Folders group header"
        );
        assert!(
            zones10
                .group_header_rects
                .iter()
                .any(|(n, _)| n == "Devices and drives"),
            "Win 8.1/10 This PC must render Devices and drives group header"
        );
        assert_eq!(
            zones10.this_pc_tile_rects.len(),
            7,
            "expected 6 folder tiles + 1 drive tile on Win 8.1/10 This PC"
        );

        let (_, _, c_rect) = zones10
            .this_pc_tile_rects
            .iter()
            .find(|(_, p, _)| p == "C:\\")
            .cloned()
            .expect("C:\\ drive tile rect");
        assert!(
            !zones10.this_pc_tile_rects.iter().any(|(_, p, _)| p == "D:\\"),
            "default This PC must not render a fake D:\\ drive tile"
        );

        let count_bar_blue = |buf: &[u8], r: Rect| -> usize {
            let mut n = 0usize;
            for y in r.y.max(0)..r.bottom().min(h as i32) {
                for x in r.x.max(0)..r.right().min(w as i32) {
                    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    if buf[idx] == 0x26 && buf[idx + 1] == 0xA0 && buf[idx + 2] == 0xDA {
                        n += 1;
                    }
                }
            }
            n
        };

        let c_blue_px = count_bar_blue(&rgba10, c_rect);
        assert!(
            c_blue_px >= 900,
            "expected prominent #26A0DA blue disk bar on C: (67% of 148x12), got {c_blue_px} px"
        );

        // Hovering C: tile highlights it in #E5F3FF.
        let vm10_hover = ExplorerViewModel {
            hover_pos: Some((c_rect.x + 12, c_rect.y + 12)),
            ..vm10.clone()
        };
        let (rgba10_hover, _) =
            render_explorer_window_interactive_rgba32(&vm10_hover, &nav10, 10, w, h, 0, true);
        let h_idx = (((c_rect.y + 2) as usize) * (w as usize) + ((c_rect.x + 2) as usize)) * 4;
        assert_eq!(
            &rgba10_hover[h_idx..h_idx + 3],
            &[0xE5, 0xF3, 0xFF],
            "hovered drive tile should highlight in #E5F3FF"
        );

        // Clicking C: tile navigates directly to C:\.
        let hit_c = hit_test_explorer(&zones10, c_rect.x + c_rect.w / 2, c_rect.y + c_rect.h / 2);
        assert!(
            matches!(hit_c, Some(ExplorerHitZone::ThisPcTile { ref path, .. }) if path == "C:\\"),
            "expected ThisPcTile hit for C:\\, got {hit_c:?}"
        );
        assert!(apply_explorer_hit(&mut nav10, hit_c.as_ref().unwrap()));
        assert_eq!(nav10.current_path, "C:\\");

        // Clicking Documents folder tile navigates directly to C:\Users\user\Documents.
        let mut nav_doc = ExplorerNavState::new("This PC");
        let (_, _, doc_rect) = zones10
            .this_pc_tile_rects
            .iter()
            .find(|(_, p, _)| p.eq_ignore_ascii_case("C:\\Users\\user\\Documents"))
            .cloned()
            .expect("Documents folder tile rect");
        let hit_doc = hit_test_explorer(
            &zones10,
            doc_rect.x + doc_rect.w / 2,
            doc_rect.y + doc_rect.h / 2,
        );
        assert!(apply_explorer_hit(&mut nav_doc, hit_doc.as_ref().unwrap()));
        assert_eq!(nav_doc.current_path, "C:\\Users\\user\\Documents");

        // Clicking the Devices and drives group header collapses the group.
        let mut nav_collapse = ExplorerNavState::new("This PC");
        let (_, grp_r) = zones10
            .group_header_rects
            .iter()
            .find(|(n, _)| n == "Devices and drives")
            .cloned()
            .expect("Devices and drives header rect");
        let hit_grp = hit_test_explorer(&zones10, grp_r.x + 24, grp_r.y + grp_r.h / 2);
        assert_eq!(
            hit_grp,
            Some(ExplorerHitZone::GroupHeader {
                name: "Devices and drives".to_string()
            })
        );
        assert!(apply_explorer_hit(&mut nav_collapse, hit_grp.as_ref().unwrap()));
        assert!(nav_collapse.is_group_collapsed("Devices and drives"));
        let (_, zones_collapsed) =
            render_explorer_window_interactive_rgba32(&vm10, &nav_collapse, 10, w, h, 0, true);
        assert_eq!(
            zones_collapsed.this_pc_tile_rects.len(),
            6,
            "collapsing Devices and drives hides the drive tile"
        );

        // Win 11 This PC also renders Devices and drives with #26A0DA bars.
        let nav11 = ExplorerNavState::new("This PC");
        let vm11 = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            ..vm10
        };
        let (rgba11, zones11) =
            render_explorer_window_interactive_rgba32(&vm11, &nav11, 11, w, h, 0, true);
        let (_, _, c11_rect) = zones11
            .this_pc_tile_rects
            .iter()
            .find(|(_, p, _)| p == "C:\\")
            .cloned()
            .expect("Win 11 C:\\ drive tile");
        assert!(count_bar_blue(&rgba11, c11_rect) >= 900);
    }

    #[test]
    fn command_bar_new_copy_paste_delete_sort_and_view_toggle_work_live() {
        let mut nav = ExplorerNavState::new("C:\\Windows");
        let base_items = explorer_entries_for_path("C:\\Windows", 11);
        let w = 980u32;
        let h = 560u32;

        fn make_vm<'a>(path: &'a str, items: &'a [ExplorerItem]) -> ExplorerViewModel<'a> {
            ExplorerViewModel {
                era: ExplorerEra::Win11WinUi3,
                current_path: path,
                address_text: path,
                search_text: "",
                nav_items: &[],
                items,
                status_text: "items",
                can_back: false,
                can_forward: false,
                active_tab_title: "Windows",
                hover_pos: None,
                scroll_y: 0,
            }
        }

        let click_cmd = |nav: &mut ExplorerNavState, zones: &ExplorerHitZones, label: &str| {
            let (_, r) = zones
                .command_btns
                .iter()
                .find(|(l, _)| l.eq_ignore_ascii_case(label))
                .cloned()
                .unwrap_or_else(|| panic!("command button '{label}' not found in {:?}", zones.command_btns));
            let hit = hit_test_explorer(zones, r.x + r.w / 2, r.y + r.h / 2)
                .expect("command button hit");
            assert_eq!(
                hit,
                ExplorerHitZone::CommandButton {
                    label: label.to_string()
                }
            );
            assert!(
                apply_explorer_hit(nav, &hit),
                "command '{label}' should mutate ExplorerNavState"
            );
        };

        let vm0 = make_vm("C:\\Windows", &base_items);
        let (rgba0, zones0) =
            render_explorer_window_interactive_rgba32(&vm0, &nav, 11, w, h, 0, true);
        let initial_count = nav.resolved_items(&base_items).len();

        // 1. + New creates "New folder", then "New folder (2)".
        click_cmd(&mut nav, &zones0, "+ New");
        assert!(nav
            .resolved_items(&base_items)
            .iter()
            .any(|i| i.name == "New folder"));
        click_cmd(&mut nav, &zones0, "+ New");
        assert!(nav
            .resolved_items(&base_items)
            .iter()
            .any(|i| i.name == "New folder (2)"));
        assert_eq!(nav.resolved_items(&base_items).len(), initial_count + 2);

        let (rgba_new, zones_new) =
            render_explorer_window_interactive_rgba32(&vm0, &nav, 11, w, h, 0, true);
        assert_ne!(rgba0, rgba_new);

        // 2. Copy + Paste duplicates selected "New folder (2)" -> "New folder (2) - Copy".
        click_cmd(&mut nav, &zones_new, "Copy");
        assert!(
            matches!(nav.clipboard_entry, Some((ref p, false)) if p.ends_with("New folder (2)")),
            "expected Copy clipboard entry, got {:?}",
            nav.clipboard_entry
        );
        click_cmd(&mut nav, &zones_new, "Paste");
        assert!(nav
            .resolved_items(&base_items)
            .iter()
            .any(|i| i.name == "New folder (2) - Copy"));

        // 3. Delete removes the selected pasted folder.
        click_cmd(&mut nav, &zones_new, "Delete");
        assert!(!nav
            .resolved_items(&base_items)
            .iter()
            .any(|i| i.name == "New folder (2) - Copy"));

        // 4. Sort cycles sort direction/column and visibly changes framebuffer.
        assert!(!nav.sort_overridden);
        click_cmd(&mut nav, &zones_new, "Sort");
        assert!(nav.sort_overridden);
        assert_eq!((nav.sort_col, nav.sort_asc), (0, false));
        let (rgba_sorted, _) =
            render_explorer_window_interactive_rgba32(&vm0, &nav, 11, w, h, 0, true);
        assert_ne!(rgba_new, rgba_sorted);

        // 5. View cycles ExplorerViewMode: Auto -> Details -> Tiles -> LargeIcons -> List -> Auto.
        assert_eq!(nav.view_mode, ExplorerViewMode::Auto);
        click_cmd(&mut nav, &zones_new, "View");
        assert_eq!(nav.view_mode, ExplorerViewMode::Details);
        let (rgba_details, _) =
            render_explorer_window_interactive_rgba32(&vm0, &nav, 11, w, h, 0, true);

        click_cmd(&mut nav, &zones_new, "View");
        assert_eq!(nav.view_mode, ExplorerViewMode::Tiles);
        let (rgba_tiles, _) =
            render_explorer_window_interactive_rgba32(&vm0, &nav, 11, w, h, 0, true);
        assert_ne!(rgba_details, rgba_tiles);

        click_cmd(&mut nav, &zones_new, "View");
        assert_eq!(nav.view_mode, ExplorerViewMode::LargeIcons);
        let (rgba_large, _) =
            render_explorer_window_interactive_rgba32(&vm0, &nav, 11, w, h, 0, true);
        assert_ne!(rgba_tiles, rgba_large);
    }

    #[test]
    fn column_divider_autofit_fits_longest_entry_and_preserves_total_width() {
        let items = vec![
            dir_item("Short", "12/14/2026 04:15 AM"),
            file_item(
                "very_long_enterprise_architecture_specification_document_2026.md",
                "12/14/2026 04:15 AM",
                "Markdown Source File",
                "128 KB",
            ),
        ];
        let mut nav = ExplorerNavState::new("C:\\Windows");
        let list_w = 640;

        // Auto-fit Name column (col 0) expands it to fit the long filename while preserving list_w.
        let initial = nav.resolved_col_widths(list_w);
        assert!(nav.autofit_col(0, &items, list_w, false));
        assert!(
            nav.col_widths[0] > initial[0],
            "expected col 0 to expand for long filename: before={}, after={}",
            initial[0],
            nav.col_widths[0]
        );
        assert_eq!(nav.col_widths.iter().sum::<i32>(), list_w);
        for &w in &nav.col_widths {
            assert!(w >= EXPLORER_MIN_COL_WIDTH);
        }

        // Auto-fit col 0 with only short names shrinks it back toward header/item width.
        let short_items = vec![dir_item("A", "12/14/2026 04:15 AM")];
        assert!(nav.autofit_col(0, &short_items, list_w, false));
        assert!(nav.col_widths[0] < initial[0]);
        assert!(nav.col_widths[0] >= EXPLORER_MIN_COL_WIDTH);
        assert_eq!(nav.col_widths.iter().sum::<i32>(), list_w);

        // Auto-fit Type column (col 2) and Classic size-second column (col 1).
        assert!(nav.autofit_col(2, &items, list_w, false));
        assert_eq!(nav.col_widths.iter().sum::<i32>(), list_w);
        assert!(nav.autofit_col(1, &items, list_w, true));
        assert_eq!(nav.col_widths.iter().sum::<i32>(), list_w);

        // Out-of-range divider index returns false.
        assert!(!nav.autofit_col(3, &items, list_w, false));
    }

    #[test]
    fn column_header_click_cycles_sort_asc_desc_and_keeps_folders_first() {
        let items = vec![
            file_item("zeta.txt", "12/14/2026 08:00 PM", "Text Document", "4 MB"),
            file_item("alpha.bin", "12/12/2026 09:00 AM", "BIN File", "512 B"),
            dir_item("ZFolder", "12/13/2026 10:00 AM"),
            dir_item("AFolder", "12/14/2026 11:00 AM"),
        ];
        let mut nav = ExplorerNavState::new("C:\\Windows");
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win81_10Ribbon,
            current_path: "C:\\Windows",
            address_text: "C:\\Windows",
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "4 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "Windows",
            hover_pos: None,
            scroll_y: 0,
        };
        let (_, zones) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 10, 920, 540, 0, true);

        let click_col = |nav: &mut ExplorerNavState, col: usize| {
            let (_, r) = zones
                .column_header_rects
                .iter()
                .find(|&&(c, _)| c == col)
                .copied()
                .expect("column header rect");
            let hit = hit_test_explorer(&zones, r.x + r.w / 2, r.y + r.h / 2);
            assert_eq!(hit, Some(ExplorerHitZone::ColumnHeader { col }));
            assert!(apply_explorer_hit(nav, hit.as_ref().unwrap()));
        };

        // First click on Name (col 0) immediately toggles from default ascending to descending.
        click_col(&mut nav, 0);
        assert_eq!((nav.sort_col, nav.sort_asc, nav.sort_overridden), (0, false, true));
        let desc_name = nav.resolved_items(&items);
        let desc_names: Vec<&str> = desc_name.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(desc_names, vec!["ZFolder", "AFolder", "zeta.txt", "alpha.bin"]);
        assert!(is_explorer_items_sorted(&desc_name, 0, false));

        // Second click on Name toggles back to ascending.
        click_col(&mut nav, 0);
        assert_eq!((nav.sort_col, nav.sort_asc), (0, true));
        let asc_name = nav.resolved_items(&items);
        let asc_names: Vec<&str> = asc_name.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(asc_names, vec!["AFolder", "ZFolder", "alpha.bin", "zeta.txt"]);

        // Clicking Date (1), Type (2), Size (3) cycles ascending then descending with folders first.
        for col in [1usize, 2, 3] {
            click_col(&mut nav, col);
            assert_eq!((nav.sort_col, nav.sort_asc), (col, true));
            let asc_res = nav.resolved_items(&items);
            assert!(asc_res[0].is_dir && asc_res[1].is_dir);
            assert!(!asc_res[2].is_dir && !asc_res[3].is_dir);

            click_col(&mut nav, col);
            assert_eq!((nav.sort_col, nav.sort_asc), (col, false));
            let desc_res = nav.resolved_items(&items);
            assert!(desc_res[0].is_dir && desc_res[1].is_dir);
            assert!(!desc_res[2].is_dir && !desc_res[3].is_dir);
        }
    }

    #[test]
    fn this_pc_disk_bar_renders_red_above_90_percent_and_blue_below() {
        let items = vec![
            dir_item("Desktop", "12/14/2026 04:15 AM"),
            ExplorerItem {
                name: "Local Disk (C:)".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 04:15 AM".to_string(),
                item_type: "Local Disk".to_string(),
                size_label: "42.8 GB free of 128 GB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "Scratch (E:)".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 04:15 AM".to_string(),
                item_type: "Local Disk".to_string(),
                size_label: "8.0 GB free of 128 GB".to_string(),
                selected: false,
            },
        ];
        let nav = ExplorerNavState::new("This PC");
        let w = 960u32;
        let h = 540u32;
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win81_10Ribbon,
            current_path: "This PC",
            address_text: "This PC",
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "3 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "This PC",
            hover_pos: None,
            scroll_y: 0,
        };
        let (rgba, zones) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 10, w, h, 0, true);

        let (_, _, c_rect) = zones
            .this_pc_tile_rects
            .iter()
            .find(|(_, p, _)| p == "C:\\")
            .cloned()
            .expect("C:\\ tile rect");
        let (_, _, e_rect) = zones
            .this_pc_tile_rects
            .iter()
            .find(|(_, p, _)| p == "E:\\")
            .cloned()
            .expect("E:\\ tile rect");

        let count_rgb = |r: Rect, rgb: [u8; 3]| -> usize {
            let mut n = 0usize;
            for y in r.y.max(0)..r.bottom().min(h as i32) {
                for x in r.x.max(0)..r.right().min(w as i32) {
                    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    if rgba[idx..idx + 3] == rgb {
                        n += 1;
                    }
                }
            }
            n
        };

        assert!(count_rgb(c_rect, [0x26, 0xA0, 0xDA]) >= 900);
        assert_eq!(count_rgb(c_rect, [0xDA, 0x26, 0x26]), 0);
        assert!(
            count_rgb(e_rect, [0xDA, 0x26, 0x26]) >= 1200,
            "expected prominent #DA2626 red disk bar for 93% full E: drive"
        );
        assert_eq!(count_rgb(e_rect, [0x26, 0xA0, 0xDA]), 0);
    }

    #[test]
    fn ribbon_buttons_and_nav_arrows_work_end_to_end_on_win10() {
        let mut nav = ExplorerNavState::new("This PC");
        nav.show_details_pane = false;
        assert!(nav.navigate_to("C:\\"));
        assert!(nav.navigate_to("C:\\Program Files"));
        assert!(nav.navigate_to("C:\\Program Files\\Notepad++"));

        let w = 980u32;
        let h = 560u32;
        let render_cur = |nav: &ExplorerNavState| {
            let items = explorer_entries_for_path(&nav.current_path, 10);
            let vm = ExplorerViewModel {
                era: ExplorerEra::Win81_10Ribbon,
                current_path: &nav.current_path,
                address_text: &nav.current_path,
                search_text: "",
                nav_items: &[],
                items: &items,
                status_text: "items",
                can_back: nav.can_go_back(),
                can_forward: nav.can_go_forward(),
                active_tab_title: "Explorer",
                hover_pos: None,
                scroll_y: 0,
            };
            render_explorer_window_interactive_rgba32(&vm, nav, 10, w, h, 0, true)
        };

        let (_, zones) = render_cur(&nav);
        let click_btn = |nav: &mut ExplorerNavState, zones: &ExplorerHitZones, label: &str| {
            let (_, r) = zones
                .command_btns
                .iter()
                .rev()
                .find(|(l, _)| l.eq_ignore_ascii_case(label))
                .cloned()
                .unwrap_or_else(|| panic!("Ribbon button '{label}' not found"));
            let hit = hit_test_explorer(zones, r.x + r.w / 2, r.y + r.h / 2)
                .expect("Ribbon button hit");
            assert!(apply_explorer_hit(nav, &hit), "Ribbon button '{label}' should succeed");
        };

        // Ribbon buttons: New folder, Copy, Paste, Rename, Properties, Delete, View toggles.
        click_btn(&mut nav, &zones, "New folder");
        click_btn(&mut nav, &zones, "Copy");
        click_btn(&mut nav, &zones, "Paste");
        click_btn(&mut nav, &zones, "Rename");
        click_btn(&mut nav, &zones, "Properties");
        assert!(nav.properties_target.is_some());
        assert!(nav.show_details_pane);
        click_btn(&mut nav, &zones, "Delete");
        click_btn(&mut nav, &zones, "View");
        assert_eq!(nav.view_mode, ExplorerViewMode::Details);
        click_btn(&mut nav, &zones, "view_large_icons");
        assert_eq!(nav.view_mode, ExplorerViewMode::LargeIcons);
        click_btn(&mut nav, &zones, "view_details");
        assert_eq!(nav.view_mode, ExplorerViewMode::Details);

        // Navigation arrows: < Back, > Forward, ^ Up via rendered hit rects.
        let back_r = zones.back_btn.expect("Win10 Back button");
        let fwd_r = zones.forward_btn.expect("Win10 Forward button");
        let up_r = zones.up_btn.expect("Win10 Up button");

        let back_hit = hit_test_explorer(&zones, back_r.x + back_r.w / 2, back_r.y + back_r.h / 2);
        assert_eq!(back_hit, Some(ExplorerHitZone::BackButton));
        assert!(apply_explorer_hit(&mut nav, back_hit.as_ref().unwrap()));
        assert_eq!(nav.current_path, "C:\\Program Files");
        assert!(nav.properties_target.is_none());

        let fwd_hit = hit_test_explorer(&zones, fwd_r.x + fwd_r.w / 2, fwd_r.y + fwd_r.h / 2);
        assert_eq!(fwd_hit, Some(ExplorerHitZone::ForwardButton));
        assert!(apply_explorer_hit(&mut nav, fwd_hit.as_ref().unwrap()));
        assert_eq!(nav.current_path, "C:\\Program Files\\Notepad++");

        let up_hit = hit_test_explorer(&zones, up_r.x + up_r.w / 2, up_r.y + up_r.h / 2);
        assert_eq!(up_hit, Some(ExplorerHitZone::UpButton));
        assert!(apply_explorer_hit(&mut nav, up_hit.as_ref().unwrap()));
        assert_eq!(nav.current_path, "C:\\Program Files");
    }

    fn count_rgba32_diff_pixels(a: &[u8], b: &[u8]) -> usize {
        assert_eq!(a.len(), b.len());
        a.chunks_exact(4)
            .zip(b.chunks_exact(4))
            .filter(|(pa, pb)| pa != pb)
            .count()
    }

    fn render_explorer_test_frame(
        nav: &ExplorerNavState,
        era: ExplorerEra,
        edition_id: u32,
        w: u32,
        h: u32,
    ) -> (Vec<u8>, ExplorerHitZones) {
        let items = explorer_entries_for_path(&nav.current_path, edition_id);
        let vm = ExplorerViewModel {
            era,
            current_path: &nav.current_path,
            address_text: &nav.current_path,
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "items",
            can_back: nav.can_go_back(),
            can_forward: nav.can_go_forward(),
            active_tab_title: "Explorer",
            hover_pos: None,
            scroll_y: 0,
        };
        render_explorer_window_interactive_rgba32(&vm, nav, edition_id, w, h, 0, true)
    }

    #[test]
    fn clipboard_copy_cut_paste_shortcuts_and_rgba32_frame_diff() {
        const VK_C: u32 = 0x43;
        const VK_V: u32 = 0x56;
        const VK_X: u32 = 0x58;

        let mut nav = ExplorerNavState::new("C:\\Windows");
        nav.select_item("notepad.exe");
        let (frame_initial, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);

        // Ctrl+C copies notepad.exe, Ctrl+V in same folder duplicates with " - Copy" suffix.
        assert_eq!(
            nav.handle_key_down(VK_C, true, false, false),
            ExplorerKeyAction::Copied("notepad.exe".to_string())
        );
        assert_eq!(
            nav.clipboard_entry,
            Some(("C:\\Windows\\notepad.exe".to_string(), false))
        );
        assert_eq!(
            nav.handle_key_down(VK_V, true, false, false),
            ExplorerKeyAction::Pasted("notepad.exe - Copy".to_string())
        );
        assert_eq!(
            nav.handle_key_down(VK_V, true, false, false),
            ExplorerKeyAction::Pasted("notepad.exe - Copy (2)".to_string())
        );

        let win_items = nav.resolved_items(&explorer_entries_for_path("C:\\Windows", 11));
        assert!(win_items.iter().any(|i| i.name == "notepad.exe"));
        assert!(win_items.iter().any(|i| i.name == "notepad.exe - Copy"));
        assert!(win_items.iter().any(|i| i.name == "notepad.exe - Copy (2)"));
        let (frame_after_copy, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert!(
            count_rgba32_diff_pixels(&frame_initial, &frame_after_copy) > 100,
            "expected visible RGBA32 diff after Ctrl+C / Ctrl+V duplicate"
        );

        // Ctrl+X marks win.ini as Cut (dimmed in source), then Ctrl+V in Desktop moves it.
        nav.select_item("win.ini");
        let (frame_before_cut, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert_eq!(
            nav.handle_key_down(VK_X, true, false, false),
            ExplorerKeyAction::Cut("win.ini".to_string())
        );
        assert_eq!(
            nav.clipboard_entry,
            Some(("C:\\Windows\\win.ini".to_string(), true))
        );
        let (frame_cut_dimmed, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert!(
            count_rgba32_diff_pixels(&frame_before_cut, &frame_cut_dimmed) > 20,
            "expected Cut source item dimming RGBA32 diff"
        );

        assert!(nav.navigate_to("Desktop"));
        let (desktop_before, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert_eq!(
            nav.handle_key_down(VK_V, true, false, false),
            ExplorerKeyAction::Pasted("win.ini".to_string())
        );
        assert_eq!(nav.clipboard_entry, None);

        let desktop_items = nav.resolved_items(&explorer_entries_for_path("Desktop", 11));
        assert!(desktop_items.iter().any(|i| i.name == "win.ini"));
        let win_after_move =
            nav.resolved_items_for_path("C:\\Windows", &explorer_entries_for_path("C:\\Windows", 11));
        assert!(
            !win_after_move.iter().any(|i| i.name == "win.ini"),
            "Cut + Paste should clear item from source folder"
        );
        let (desktop_after, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert!(
            count_rgba32_diff_pixels(&desktop_before, &desktop_after) > 80,
            "expected Desktop RGBA32 diff after Cut + Paste move"
        );
    }

    #[test]
    fn delete_moves_to_recycle_bin_restore_and_empty_with_rgba32_diff() {
        const VK_DELETE: u32 = 0x2E;

        let mut nav = ExplorerNavState::new("C:\\Windows");
        nav.select_item("notepad.exe");
        assert_eq!(
            nav.handle_key_down(VK_DELETE, false, false, false),
            ExplorerKeyAction::DeletedToRecycleBin("notepad.exe".to_string())
        );
        assert!(
            !nav.resolved_items(&explorer_entries_for_path("C:\\Windows", 11))
                .iter()
                .any(|i| i.name == "notepad.exe")
        );
        assert_eq!(nav.recycle_bin.len(), 1);
        assert_eq!(nav.recycle_bin[0].original_path, "C:\\Windows");
        assert_eq!(nav.recycle_bin[0].item.name, "notepad.exe");

        // Also create and delete a custom folder on Desktop.
        assert!(nav.navigate_to("Desktop"));
        let created = nav.create_new_folder();
        assert_eq!(created, "New folder");
        assert_eq!(
            nav.handle_key_down(VK_DELETE, false, false, false),
            ExplorerKeyAction::DeletedToRecycleBin("New folder".to_string())
        );
        assert_eq!(nav.recycle_bin.len(), 2);
        assert_eq!(nav.recycle_bin[1].original_path, "Desktop");

        // Navigate to Recycle Bin: lists both deleted items with Original Location.
        assert!(nav.navigate_to("Recycle Bin"));
        assert!(is_recycle_bin_path(&nav.current_path));
        assert_eq!(parent_explorer_path("Recycle Bin").as_deref(), Some("Desktop"));
        let bin_items = nav.resolved_items(&[]);
        assert_eq!(bin_items.len(), 2);
        assert_eq!(bin_items[0].name, "notepad.exe");
        assert_eq!(bin_items[0].item_type, "C:\\Windows");
        assert_eq!(bin_items[1].name, "New folder");
        assert_eq!(bin_items[1].item_type, "Desktop");

        nav.select_item("notepad.exe");
        let (frame_two_items, zones_bin) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);

        // Click "Restore" command button: moves notepad.exe back to C:\Windows.
        let restore_rect = zones_bin
            .command_btns
            .iter()
            .find(|(l, _)| l.eq_ignore_ascii_case("Restore"))
            .map(|(_, r)| *r)
            .expect("Restore button should render in Recycle Bin");
        let restore_hit = hit_test_explorer(
            &zones_bin,
            restore_rect.x + restore_rect.w / 2,
            restore_rect.y + restore_rect.h / 2,
        )
        .expect("Restore hit");
        assert!(apply_explorer_hit(&mut nav, &restore_hit));
        assert_eq!(nav.recycle_bin.len(), 1);
        assert!(
            nav.resolved_items_for_path(
                "C:\\Windows",
                &explorer_entries_for_path("C:\\Windows", 11)
            )
            .iter()
            .any(|i| i.name == "notepad.exe"),
            "Restored notepad.exe should reappear in C:\\Windows"
        );
        let (frame_one_item, zones_after_restore) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert!(
            count_rgba32_diff_pixels(&frame_two_items, &frame_one_item) > 100,
            "expected RGBA32 diff after Restore from Recycle Bin"
        );

        // Click "Empty Recycle Bin" button: clears remaining item.
        let empty_rect = zones_after_restore
            .command_btns
            .iter()
            .find(|(l, _)| l.eq_ignore_ascii_case("Empty Recycle Bin"))
            .map(|(_, r)| *r)
            .expect("Empty Recycle Bin button should render in Recycle Bin");
        let empty_hit = hit_test_explorer(
            &zones_after_restore,
            empty_rect.x + empty_rect.w / 2,
            empty_rect.y + empty_rect.h / 2,
        )
        .expect("Empty Recycle Bin hit");
        assert!(apply_explorer_hit(&mut nav, &empty_hit));
        assert!(nav.recycle_bin.is_empty());
        assert!(nav.resolved_items(&[]).is_empty());

        let (frame_empty, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert!(
            count_rgba32_diff_pixels(&frame_one_item, &frame_empty) > 80,
            "expected RGBA32 diff after Empty Recycle Bin"
        );

        // Delete inside Recycle Bin permanently removes the selected item.
        assert!(nav.navigate_to("Desktop"));
        nav.select_item("ReadMe.md");
        assert_eq!(
            nav.handle_key_down(VK_DELETE, false, false, false),
            ExplorerKeyAction::DeletedToRecycleBin("ReadMe.md".to_string())
        );
        assert!(nav.navigate_to("Recycle Bin"));
        nav.select_item("ReadMe.md");
        assert_eq!(
            nav.handle_key_down(VK_DELETE, false, false, false),
            ExplorerKeyAction::PermanentlyDeleted("ReadMe.md".to_string())
        );
        assert!(nav.recycle_bin.is_empty());
    }

    #[test]
    fn new_folder_ctrl_shift_n_numbering_and_selection() {
        const VK_N: u32 = 0x4E;

        let mut nav = ExplorerNavState::new("Documents");
        let (frame_before, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win81_10Ribbon, 10, 960, 560);

        assert_eq!(
            nav.handle_key_down(VK_N, true, true, false),
            ExplorerKeyAction::CreatedNewFolder("New folder".to_string())
        );
        assert_eq!(nav.selected_item.as_deref(), Some("New folder"));

        assert_eq!(
            nav.handle_key_down(VK_N, true, true, false),
            ExplorerKeyAction::CreatedNewFolder("New folder (2)".to_string())
        );
        assert_eq!(nav.selected_item.as_deref(), Some("New folder (2)"));

        assert_eq!(
            nav.handle_key_down(VK_N, true, true, false),
            ExplorerKeyAction::CreatedNewFolder("New folder (3)".to_string())
        );
        assert_eq!(nav.selected_item.as_deref(), Some("New folder (3)"));

        let (frame_after, zones) =
            render_explorer_test_frame(&nav, ExplorerEra::Win81_10Ribbon, 10, 960, 560);
        assert!(
            count_rgba32_diff_pixels(&frame_before, &frame_after) > 150,
            "expected RGBA32 diff after Ctrl+Shift+N folder creation"
        );

        // Ribbon "New folder" button increments to "New folder (4)" and selects it.
        let new_btn = zones
            .command_btns
            .iter()
            .find(|(l, _)| l.eq_ignore_ascii_case("New folder"))
            .map(|(_, r)| *r)
            .expect("Ribbon New folder button");
        let hit = hit_test_explorer(&zones, new_btn.x + new_btn.w / 2, new_btn.y + new_btn.h / 2)
            .expect("Ribbon New folder hit");
        assert!(apply_explorer_hit(&mut nav, &hit));
        assert_eq!(nav.selected_item.as_deref(), Some("New folder (4)"));

        let items = nav.resolved_items(&explorer_entries_for_path("Documents", 10));
        for expected in ["New folder", "New folder (2)", "New folder (3)", "New folder (4)"] {
            assert!(
                items.iter().any(|it| it.name == expected),
                "missing expected folder '{expected}'"
            );
        }
    }

    #[test]
    fn f2_inline_rename_commit_escape_and_rgba32_frame_diff() {
        const VK_F2: u32 = 0x71;
        const VK_RETURN: u32 = 0x0D;
        const VK_ESCAPE: u32 = 0x1B;

        let mut nav = ExplorerNavState::new("Documents");
        nav.select_item("todo.txt");
        let (frame_idle, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);

        // Press F2: starts inline rename with stem "todo" selected (0..4).
        assert_eq!(
            nav.handle_key_down(VK_F2, false, false, false),
            ExplorerKeyAction::InlineRenameStarted("todo.txt".to_string())
        );
        assert!(nav.is_renaming());
        let rename = nav.inline_rename.as_ref().expect("inline rename active");
        assert_eq!(rename.buffer, "todo.txt");
        assert_eq!(rename.selection, Some((0, 4)));

        let (frame_editing, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert!(
            count_rgba32_diff_pixels(&frame_idle, &frame_editing) > 60,
            "expected inline rename edit box RGBA32 diff on F2"
        );

        // Typing replaces selected stem while keeping ".txt"; Escape cancels cleanly.
        for ch in "sprint".chars() {
            nav.handle_char(ch);
        }
        assert_eq!(
            nav.inline_rename.as_ref().map(|r| r.buffer.as_str()),
            Some("sprint.txt")
        );
        assert_eq!(
            nav.handle_key_down(VK_ESCAPE, false, false, false),
            ExplorerKeyAction::InlineRenameCancelled
        );
        assert!(!nav.is_renaming());
        let items_after_esc = nav.resolved_items(&explorer_entries_for_path("Documents", 11));
        assert!(items_after_esc.iter().any(|i| i.name == "todo.txt"));
        assert!(!items_after_esc.iter().any(|i| i.name == "sprint.txt"));
        let (frame_after_esc, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert_eq!(
            count_rgba32_diff_pixels(&frame_idle, &frame_after_esc),
            0,
            "Escape should restore exact pre-rename RGBA32 frame"
        );

        // Press F2 again, type "plan", press Enter -> commits "plan.txt".
        assert_eq!(
            nav.handle_key_down(VK_F2, false, false, false),
            ExplorerKeyAction::InlineRenameStarted("todo.txt".to_string())
        );
        for ch in "plan".chars() {
            nav.handle_char(ch);
        }
        assert_eq!(
            nav.handle_key_down(VK_RETURN, false, false, false),
            ExplorerKeyAction::InlineRenameCommitted("plan.txt".to_string())
        );
        assert!(!nav.is_renaming());
        assert_eq!(nav.selected_item.as_deref(), Some("plan.txt"));

        let items_after_commit = nav.resolved_items(&explorer_entries_for_path("Documents", 11));
        assert!(items_after_commit.iter().any(|i| i.name == "plan.txt"));
        assert!(!items_after_commit.iter().any(|i| i.name == "todo.txt"));

        let (frame_committed, _) =
            render_explorer_test_frame(&nav, ExplorerEra::Win11WinUi3, 11, 960, 560);
        assert!(
            count_rgba32_diff_pixels(&frame_idle, &frame_committed) > 40,
            "expected RGBA32 diff after F2 Enter commit"
        );

        // Illegal characters (e.g. ':') are rejected on Enter without corrupting name.
        assert_eq!(
            nav.handle_key_down(VK_F2, false, false, false),
            ExplorerKeyAction::InlineRenameStarted("plan.txt".to_string())
        );
        nav.inline_rename_set_text("bad:name.txt");
        assert_eq!(
            nav.handle_key_down(VK_RETURN, false, false, false),
            ExplorerKeyAction::InlineRenameCancelled
        );
        let items_after_invalid = nav.resolved_items(&explorer_entries_for_path("Documents", 11));
        assert!(items_after_invalid.iter().any(|i| i.name == "plan.txt"));
    }

    #[test]
    fn this_pc_special_folders_render_distinct_color_signatures_and_crisp_toolbars() {
        let w = 980u32;
        let h = 580u32;
        let items = explorer_entries_for_path("This PC", 11);
        let nav = ExplorerNavState::new("This PC");

        // Generic yellow folder sprite that a host icon_provider might return for all folders.
        let mut generic_yellow = vec![0u8; 32 * 32 * 4];
        for px in generic_yellow.chunks_exact_mut(4) {
            px[0] = 0xF8;
            px[1] = 0xD7;
            px[2] = 0x75;
            px[3] = 0xFF;
        }
        let host_provider = |kind: ExplorerIconKind| -> Option<(&[u8], u32, u32)> {
            match kind {
                ExplorerIconKind::Folder
                | ExplorerIconKind::Desktop
                | ExplorerIconKind::Documents
                | ExplorerIconKind::Downloads
                | ExplorerIconKind::Music
                | ExplorerIconKind::Pictures
                | ExplorerIconKind::Videos => Some((generic_yellow.as_slice(), 32, 32)),
                _ => None,
            }
        };

        let sample_icon_rgb = |rgba: &[u8], tile_r: Rect| -> Vec<[u8; 3]> {
            let icon_x = tile_r.x + 6;
            let icon_y = tile_r.y + (tile_r.h - 32).max(0) / 2;
            let mut out = Vec::with_capacity(32 * 32);
            for dy in 0..32 {
                let y = (icon_y + dy).clamp(0, h as i32 - 1) as usize;
                for dx in 0..32 {
                    let x = (icon_x + dx).clamp(0, w as i32 - 1) as usize;
                    let idx = (y * w as usize + x) * 4;
                    out.push([rgba[idx], rgba[idx + 1], rgba[idx + 2]]);
                }
            }
            out
        };

        for (era, edition_id) in [
            (ExplorerEra::Win81_10Ribbon, 10u32),
            (ExplorerEra::Win11WinUi3, 11u32),
        ] {
            let vm = ExplorerViewModel {
                era,
                current_path: "This PC",
                address_text: "This PC",
                search_text: "",
                nav_items: &[],
                items: &items,
                status_text: "7 items",
                can_back: false,
                can_forward: false,
                active_tab_title: "This PC",
                hover_pos: None,
                scroll_y: 0,
            };

            // Verify both without provider and with a host provider returning generic yellow folders.
            for provider in [None, Some(&host_provider as ExplorerIconProvider<'_>)] {
                let (rgba, zones) = render_explorer_window_with_icons_rgba32(
                    &vm, &nav, edition_id, w, h, 0, true, provider,
                );
                let find_tile = |suffix: &str| -> Rect {
                    zones
                        .this_pc_tile_rects
                        .iter()
                        .find(|(_, p, _)| p.to_ascii_lowercase().ends_with(suffix))
                        .map(|(_, _, r)| *r)
                        .unwrap_or_else(|| panic!("missing This PC tile for {suffix} in {era:?}"))
                };

                let downloads_px = sample_icon_rgb(&rgba, find_tile("\\downloads"));
                let music_px = sample_icon_rgb(&rgba, find_tile("\\music"));
                let pictures_px = sample_icon_rgb(&rgba, find_tile("\\pictures"));
                let videos_px = sample_icon_rgb(&rgba, find_tile("\\videos"));

                // Downloads: strong blue signature (B > R + 60, B >= 160).
                let downloads_blue = downloads_px
                    .iter()
                    .filter(|&&[r, _g, b]| b >= 160 && b > r.saturating_add(60))
                    .count();
                // Music: strong pink/magenta signature (R >= 190, B >= 100, R > G + 60).
                let music_pink = music_px
                    .iter()
                    .filter(|&&[r, g, b]| r >= 190 && b >= 100 && r > g.saturating_add(60))
                    .count();
                // Pictures: strong teal/cyan signature (G >= 120, B >= 120, R <= 90).
                let pictures_teal = pictures_px
                    .iter()
                    .filter(|&&[r, g, b]| g >= 120 && b >= 120 && r <= 90)
                    .count();
                // Videos: strong purple/indigo signature (B >= 150, R >= 80, R < B, G <= 105).
                let videos_purple = videos_px
                    .iter()
                    .filter(|&&[r, g, b]| b >= 150 && r >= 80 && r < b && g <= 105)
                    .count();

                assert!(
                    downloads_blue >= 80,
                    "{era:?}: Downloads icon should have prominent blue pixels, got {downloads_blue}"
                );
                assert!(
                    music_pink >= 120,
                    "{era:?}: Music icon should have prominent pink/magenta pixels, got {music_pink}"
                );
                assert!(
                    pictures_teal >= 120,
                    "{era:?}: Pictures icon should have prominent teal/cyan pixels, got {pictures_teal}"
                );
                assert!(
                    videos_purple >= 120,
                    "{era:?}: Videos icon should have prominent purple/indigo pixels, got {videos_purple}"
                );

                // Ensure none of the four special folders rendered as identical pixel buffers.
                assert_ne!(downloads_px, music_px);
                assert_ne!(downloads_px, pictures_px);
                assert_ne!(downloads_px, videos_px);
                assert_ne!(music_px, pictures_px);
                assert_ne!(music_px, videos_px);
                assert_ne!(pictures_px, videos_px);
            }

            // Verify command bar / ribbon buttons are strictly non-overlapping and ordered.
            let (_, zones) =
                render_explorer_window_interactive_rgba32(&vm, &nav, edition_id, w, h, 0, true);
            if era == ExplorerEra::Win11WinUi3 {
                let expected = [
                    "+ New", "Cut", "Copy", "Paste", "Rename", "Share", "Delete", "Sort", "View",
                ];
                let mut prev_right = 0;
                for label in expected {
                    let (_, r) = zones
                        .command_btns
                        .iter()
                        .find(|(l, _)| l == label)
                        .unwrap_or_else(|| panic!("missing Win11 Command Bar button '{label}'"));
                    assert!(
                        r.x >= prev_right,
                        "Win11 button '{label}' overlaps previous button: x={} < prev_right={prev_right}",
                        r.x
                    );
                    prev_right = r.right();
                }
            }
        }
    }

    #[test]
    fn zero_fake_d_drive_across_all_eras_nav_tree_and_vfs() {
        assert!(
            explorer_entries_for_path("D:\\", 10).is_empty(),
            "D:\\ must not return synthetic fake drive entries"
        );
        assert!(
            explorer_entries_for_path("Data (D:)", 10).is_empty(),
            "Data (D:) must not return synthetic fake drive entries"
        );

        let nav = ExplorerNavState::new("This PC");
        for (era, edition_id) in [
            (ExplorerEra::Win31FileManager, 3),
            (ExplorerEra::Classic9x2k, 2000),
            (ExplorerEra::WinXpLuna, 5),
            (ExplorerEra::Win7Aero, 7),
            (ExplorerEra::Win81_10Ribbon, 10),
            (ExplorerEra::Win11WinUi3, 11),
        ] {
            let nodes = nav.visible_nav_tree_nodes(era, edition_id);
            for node in &nodes {
                assert!(
                    !node.label.contains("D:") && !node.path.to_ascii_uppercase().starts_with("D:"),
                    "{era:?}: nav tree must not include a fake D: drive (found {:?} / {:?})",
                    node.label,
                    node.path
                );
            }
            let items = explorer_entries_for_path("This PC", edition_id);
            assert!(
                !items.iter().any(|i| i.name.contains("D:")),
                "{era:?}: This PC entries must not include a fake D: drive"
            );
            let vm = ExplorerViewModel {
                era,
                current_path: "C:\\",
                address_text: "C:\\",
                search_text: "",
                nav_items: &[],
                items: &items,
                status_text: "7 items",
                can_back: false,
                can_forward: false,
                active_tab_title: "Local Disk (C:)",
                hover_pos: None,
                scroll_y: 0,
            };
            let (_, zones) =
                render_explorer_window_interactive_rgba32(&vm, &nav, edition_id, 900, 560, 0, true);
            assert!(
                !zones.command_btns.iter().any(|(l, _)| l.eq_ignore_ascii_case("D:")),
                "{era:?}: toolbar/drive bar must not include a fake D: button"
            );
        }
    }

    #[test]
    fn nav_tree_expand_collapse_covers_this_pc_quick_access_c_program_files_and_users() {
        let mut nav = ExplorerNavState::new("C:\\Users");
        let w = 960u32;
        let h = 640u32;

        // Expand C:\Users and C:\Users\user and verify real subfolders populate.
        assert!(nav.toggle_tree_node("C:\\Users"));
        let users_nodes = nav.visible_nav_tree_nodes(ExplorerEra::Win81_10Ribbon, 10);
        assert!(users_nodes.iter().any(|n| n.label == "Quick access" && n.expanded));
        assert!(users_nodes.iter().any(|n| n.label == "This PC" && n.expanded));
        assert!(users_nodes.iter().any(|n| n.label == "Local Disk (C:)" && n.expanded));
        assert!(users_nodes.iter().any(|n| n.label == "Program Files" && n.expanded));
        assert!(users_nodes.iter().any(|n| n.label == "Users" && n.expanded));
        assert!(
            users_nodes
                .iter()
                .any(|n| n.path.eq_ignore_ascii_case("C:\\Users\\user")),
            "expanding Users must reveal C:\\Users\\user"
        );

        let user_docs = explorer_entries_for_path("C:\\Users\\user\\Documents", 10);
        assert!(
            !user_docs.is_empty(),
            "C:\\Users\\user\\Documents must return real folder entries"
        );

        // Toggle chevron hit-tests for This PC, Quick access, Local Disk (C:), Program Files, Users.
        for target_path in [
            "Quick access",
            "C:\\Program Files",
            "C:\\Users",
            "C:\\",
            "This PC",
        ] {
            let was_expanded = nav.is_tree_node_expanded(target_path);
            let items = nav.resolved_items(&explorer_entries_for_path(&nav.current_path, 10));
            let vm = ExplorerViewModel {
                era: ExplorerEra::Win81_10Ribbon,
                current_path: &nav.current_path,
                address_text: &nav.current_path,
                search_text: "",
                nav_items: &[],
                items: &items,
                status_text: "items",
                can_back: nav.can_go_back(),
                can_forward: nav.can_go_forward(),
                active_tab_title: "Explorer",
                hover_pos: None,
                scroll_y: 0,
            };
            let (_, zones) =
                render_explorer_window_interactive_rgba32(&vm, &nav, 10, w, h, 0, true);
            if let Some((_, _, caret_r)) = zones
                .nav_caret_rects
                .iter()
                .find(|(_, p, _)| p.eq_ignore_ascii_case(target_path))
                .cloned()
            {
                let hit = hit_test_explorer(
                    &zones,
                    caret_r.x + caret_r.w / 2,
                    caret_r.y + caret_r.h / 2,
                );
                assert!(matches!(hit, Some(ExplorerHitZone::NavCaret { .. })));
                assert!(apply_explorer_hit(&mut nav, &hit.unwrap()));
                assert_ne!(
                    nav.is_tree_node_expanded(target_path),
                    was_expanded,
                    "clicking caret for {target_path} must toggle expanded state"
                );
            }
        }
    }

    #[test]
    fn details_view_column_sort_resize_breadcrumbs_and_hover_highlights_parity() {
        let mut nav = ExplorerNavState::new("C:\\");
        nav.view_mode = ExplorerViewMode::Details;
        nav.navigate_to("C:\\Program Files");
        nav.navigate_to("C:\\Program Files\\Internet Explorer");
        let w = 960u32;
        let h = 540u32;

        // 1. Render initial frame for Internet Explorer and check hover highlights first.
        let initial_path = nav.current_path.clone();
        let items = nav.resolved_items(&explorer_entries_for_path(&initial_path, 10));
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win81_10Ribbon,
            current_path: &initial_path,
            address_text: &initial_path,
            search_text: "",
            nav_items: &[],
            items: &items,
            status_text: "4 items",
            can_back: nav.can_go_back(),
            can_forward: nav.can_go_forward(),
            active_tab_title: "Internet Explorer",
            hover_pos: None,
            scroll_y: 0,
        };
        let (base_rgba, zones) =
            render_explorer_window_interactive_rgba32(&vm, &nav, 10, w, h, nav.sort_col, nav.sort_asc);

        // 2. Column header hover highlight, ribbon button hover highlight, and listview row hover highlight.
        let (_, name_hdr_r) = zones
            .column_header_rects
            .iter()
            .find(|(c, _)| *c == 0)
            .cloned()
            .expect("Name column header");
        let (_, rib_btn_r) = zones
            .command_btns
            .iter()
            .find(|(l, _)| l == "New folder")
            .cloned()
            .expect("New folder ribbon button");
        let (_, row0_r) = zones.item_rects.first().cloned().expect("first listview row");

        for (label, hx, hy) in [
            ("column header", name_hdr_r.x + 12, name_hdr_r.y + name_hdr_r.h / 2),
            ("ribbon button", rib_btn_r.x + 12, rib_btn_r.y + rib_btn_r.h / 2),
            ("listview row", row0_r.x + 40, row0_r.y + row0_r.h / 2),
        ] {
            let vm_hov = ExplorerViewModel {
                hover_pos: Some((hx, hy)),
                ..vm
            };
            let (hov_rgba, _) = render_explorer_window_interactive_rgba32(
                &vm_hov,
                &nav,
                10,
                w,
                h,
                nav.sort_col,
                nav.sort_asc,
            );
            assert!(
                count_rgba32_diff_pixels(&base_rgba, &hov_rgba) > 20,
                "hovering {label} must render a visible highlight diff"
            );
        }

        // 3. Breadcrumb segment click navigates to parent segment, then Back/Forward/Up work.
        let pf_seg = zones
            .breadcrumb_segment_rects
            .iter()
            .find(|(_, p, _)| p.eq_ignore_ascii_case("C:\\Program Files"))
            .cloned()
            .expect("C:\\Program Files breadcrumb segment");
        let seg_hit = hit_test_explorer(
            &zones,
            pf_seg.2.x + pf_seg.2.w / 2,
            pf_seg.2.y + pf_seg.2.h / 2,
        );
        assert!(matches!(seg_hit, Some(ExplorerHitZone::BreadcrumbSegment { .. })));
        assert!(apply_explorer_hit(&mut nav, &seg_hit.unwrap()));
        assert_eq!(nav.current_path, "C:\\Program Files");

        // Back -> Internet Explorer, Forward -> Program Files, Up -> C:\.
        let back_r = zones.back_btn.expect("back_btn");
        let fwd_r = zones.forward_btn.expect("forward_btn");
        let up_r = zones.up_btn.expect("up_btn");
        assert!(apply_explorer_hit(
            &mut nav,
            &hit_test_explorer(&zones, back_r.x + 10, back_r.y + 10).unwrap()
        ));
        assert_eq!(nav.current_path, "C:\\Program Files\\Internet Explorer");
        assert!(apply_explorer_hit(
            &mut nav,
            &hit_test_explorer(&zones, fwd_r.x + 10, fwd_r.y + 10).unwrap()
        ));
        assert_eq!(nav.current_path, "C:\\Program Files");
        assert!(apply_explorer_hit(
            &mut nav,
            &hit_test_explorer(&zones, up_r.x + 10, up_r.y + 10).unwrap()
        ));
        assert_eq!(nav.current_path, "C:\\");

        // 4. Column sorting across all 4 columns (Name, Date modified, Type, Size) asc & desc.
        for col in 0..4usize {
            let (_, hdr_r) = zones
                .column_header_rects
                .iter()
                .find(|(c, _)| *c == col)
                .cloned()
                .expect("column header");
            let hit = hit_test_explorer(&zones, hdr_r.x + 12, hdr_r.y + hdr_r.h / 2).unwrap();
            assert_eq!(hit, ExplorerHitZone::ColumnHeader { col });
            assert!(apply_explorer_hit(&mut nav, &hit));
            assert_eq!(nav.sort_col, col);
            let first_dir = nav.sort_asc;
            assert!(apply_explorer_hit(&mut nav, &hit));
            assert_eq!(nav.sort_asc, !first_dir);
        }

        // 4. Column width resize via divider hit-test clamps cleanly to EXPLORER_MIN_COL_WIDTH.
        let div0 = zones.col_divider_rects[0];
        assert_eq!(hit_col_divider(&zones, div0.x + 3, div0.y + 6), Some(0));
        let list_w = 700;
        nav.begin_col_resize(0, div0.x + 3, list_w);
        nav.drag_col_resize(div0.x + 63);
        let widened = nav.resolved_col_widths(list_w);
        assert_eq!(widened.iter().sum::<i32>(), list_w);
        assert!(widened.iter().all(|&cw| cw >= EXPLORER_MIN_COL_WIDTH));
        nav.end_col_resize();
    }

    #[test]
    fn address_bar_navigation_new_folder_rename_delete_and_folder_double_click() {
        const VK_RETURN: u32 = 0x0D;
        const VK_D: u32 = 0x44;
        const VK_F2: u32 = 0x71;
        const VK_DELETE: u32 = 0x2E;

        let mut nav = ExplorerNavState::new("C:\\");

        // 1. Address bar click / Alt+D -> type case-insensitive paths, relative paths, and `..`
        assert!(apply_explorer_hit(&mut nav, &ExplorerHitZone::AddressBar));
        assert!(nav.is_editing_address());
        nav.address_edit_set_text("c:\\windows");
        assert_eq!(
            nav.handle_key_down(VK_RETURN, false, false, false),
            ExplorerKeyAction::AddressNavigated("C:\\Windows".to_string())
        );
        assert_eq!(nav.current_path, "C:\\Windows");

        // Alt+D + relative path "system32"
        assert_eq!(
            nav.handle_key_down(VK_D, false, false, true),
            ExplorerKeyAction::AddressEditStarted("C:\\Windows".to_string())
        );
        nav.address_edit_set_text("");
        for ch in "system32".chars() {
            nav.handle_char(ch);
        }
        assert_eq!(
            nav.handle_key_down(VK_RETURN, false, false, false),
            ExplorerKeyAction::AddressNavigated("C:\\Windows\\System32".to_string())
        );

        // Relative ".." goes up to C:\Windows
        assert_eq!(nav.submit_address_bar(".."), Some("C:\\Windows".to_string()));
        assert_eq!(nav.current_path, "C:\\Windows");

        // Case-insensitive C:\Program Files and C:\Users\user -> relative Desktop
        assert_eq!(
            nav.submit_address_bar("c:\\program files"),
            Some("C:\\Program Files".to_string())
        );
        assert_eq!(
            nav.submit_address_bar("c:\\users\\user"),
            Some("C:\\Users\\user".to_string())
        );
        assert_eq!(
            nav.submit_address_bar("Desktop"),
            Some("C:\\Users\\user\\Desktop".to_string())
        );

        // 2. New Folder -> appears immediately -> F2 Rename -> double-click opens it -> Go Up -> Delete
        let created = nav.create_new_folder();
        assert_eq!(created, "New folder");
        let items = nav.resolved_items(&explorer_entries_for_path(&nav.current_path, 11));
        assert!(items.iter().any(|it| it.name == "New folder" && it.is_dir));

        assert_eq!(
            nav.handle_key_down(VK_F2, false, false, false),
            ExplorerKeyAction::InlineRenameStarted("New folder".to_string())
        );
        nav.inline_rename_set_text("MyReports");
        assert_eq!(
            nav.handle_key_down(VK_RETURN, false, false, false),
            ExplorerKeyAction::InlineRenameCommitted("MyReports".to_string())
        );
        let after_rename = nav.resolved_items(&explorer_entries_for_path(&nav.current_path, 11));
        assert!(after_rename.iter().any(|it| it.name == "MyReports" && it.is_dir));

        // Double-click "MyReports" navigates into C:\Users\user\Desktop\MyReports
        assert!(nav.double_click_item("MyReports", 11));
        assert_eq!(nav.current_path, "C:\\Users\\user\\Desktop\\MyReports");

        // Go back up, select "MyReports", and Delete removes it cleanly to Recycle Bin
        assert!(nav.go_up());
        nav.select_item("MyReports");
        assert_eq!(
            nav.handle_key_down(VK_DELETE, false, false, false),
            ExplorerKeyAction::DeletedToRecycleBin("MyReports".to_string())
        );
        let after_del = nav.resolved_items(&explorer_entries_for_path(&nav.current_path, 11));
        assert!(!after_del.iter().any(|it| it.name == "MyReports"));
    }
}
