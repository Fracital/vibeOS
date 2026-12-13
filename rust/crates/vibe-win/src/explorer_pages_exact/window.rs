//! Full interactive Windows Explorer Window State Machine (`ExplorerWindowState`).

use std::collections::BTreeSet;

use super::control_panel::ControlPanelViewMode;
use super::navigation::{
    build_address_bar, build_left_pane, default_expanded_nodes, parent_page, parse_address_input,
    AddressBarState, BreadcrumbSegment, LeftPaneView,
};
use super::pages::{build_page_data, page_title, PageRenderData};
use super::types::{
    basename_win_path, format_size_windows, parent_win_path, ExplorerItem, ExplorerPageKind,
    GroupBy, IconKind, SortColumn, SortOrder, ViewMode, WindowsEdition,
};
use super::vfs_shell::ShellModel;

/// Active inline rename (`F2`) state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InlineRenameState {
    pub item_id: String,
    pub fs_path: String,
    pub original_name: String,
    pub buffer: String,
}

/// Clipboard operation kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClipboardOp {
    Cut,
    Copy,
}

/// Filesystem clipboard payload for Cut / Copy / Paste.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipboardPayload {
    pub op: ClipboardOp,
    pub paths: Vec<String>,
}

/// Reversible shell file action for Undo / Redo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UndoAction {
    Rename {
        old_path: String,
        new_path: String,
    },
    CreateFolder {
        path: String,
    },
    DeleteToRecycleBin {
        recycle_ids: Vec<String>,
        original_paths: Vec<String>,
    },
    Move {
        moves: Vec<(String, String)>,
    },
    Copy {
        created_paths: Vec<String>,
    },
}

/// Structured content for the Explorer Details Pane (bottom bar on Vista/7, right pane on 8/10/11).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailsPaneInfo {
    pub title: String,
    pub subtitle: String,
    pub icon: IconKind,
    pub fields: Vec<(String, String)>,
}

/// Structured content for the Explorer Preview Pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewPaneInfo {
    pub title: String,
    pub has_preview: bool,
    pub preview_text: Option<String>,
    pub message: String,
}

/// Complete Windows Explorer window state machine.
#[derive(Debug, Clone)]
pub struct ExplorerWindowState {
    pub edition: WindowsEdition,
    pub model: ShellModel,
    pub current_page: ExplorerPageKind,
    pub back_stack: Vec<ExplorerPageKind>,
    pub forward_stack: Vec<ExplorerPageKind>,
    pub view_mode: ViewMode,
    pub control_panel_view: ControlPanelViewMode,
    pub sort_column: SortColumn,
    pub sort_order: SortOrder,
    pub group_by: GroupBy,
    pub show_hidden_files: bool,
    pub show_file_extensions: bool,
    pub selected_ids: Vec<String>,
    pub anchor_id: Option<String>,
    pub focused_id: Option<String>,
    pub rename_state: Option<InlineRenameState>,
    pub clipboard: Option<ClipboardPayload>,
    pub undo_stack: Vec<UndoAction>,
    pub redo_stack: Vec<UndoAction>,
    pub expanded_tree_nodes: BTreeSet<String>,
    pub xp_folders_bar_active: bool,
    pub show_nav_pane: bool,
    pub show_details_pane: bool,
    pub show_preview_pane: bool,
    pub address_bar: AddressBarState,
}

impl ExplorerWindowState {
    /// Open a new Explorer window for `edition` at its authentic default start page.
    pub fn new(edition: WindowsEdition) -> Self {
        let start = edition.default_start_page();
        Self::new_at(edition, start)
    }

    /// Open a new Explorer window for `edition` at a specific `start_page`.
    pub fn new_at(edition: WindowsEdition, start_page: ExplorerPageKind) -> Self {
        let model = ShellModel::new(edition);
        let view_mode = edition.default_view_mode(&start_page);
        let control_panel_view = ControlPanelViewMode::default_for(edition);
        let expanded_tree_nodes = default_expanded_nodes(edition);
        let address_bar = build_address_bar(edition, &start_page, &model, "");

        Self {
            edition,
            model,
            current_page: start_page,
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            view_mode,
            control_panel_view,
            sort_column: SortColumn::Name,
            sort_order: SortOrder::Ascending,
            group_by: GroupBy::Default,
            show_hidden_files: false,
            show_file_extensions: true,
            selected_ids: Vec::new(),
            anchor_id: None,
            focused_id: None,
            rename_state: None,
            clipboard: None,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            expanded_tree_nodes,
            xp_folders_bar_active: false,
            show_nav_pane: true,
            show_details_pane: true,
            show_preview_pane: false,
            address_bar,
        }
    }

    /// Title of the Explorer window for the titlebar.
    pub fn window_title(&self) -> String {
        page_title(self.edition, &self.current_page, &self.model)
    }

    /// Render the current page's items, groups, and Details columns.
    pub fn current_page_data(&self) -> PageRenderData {
        build_page_data(
            self.edition,
            &self.current_page,
            &self.model,
            self.control_panel_view,
            self.sort_column,
            self.sort_order,
            self.group_by,
            self.show_hidden_files,
        )
    }

    /// Current filesystem directory path if the active page maps to a directory.
    pub fn current_fs_dir(&self) -> Option<String> {
        match &self.current_page {
            ExplorerPageKind::Filesystem(p) => Some(p.clone()),
            ExplorerPageKind::UserProfile(k) => Some(k.fs_path(self.edition)),
            ExplorerPageKind::Library(k) => Some(self.model.library_path(*k)),
            _ => None,
        }
    }

    fn sync_address_bar(&mut self) {
        let query = match &self.current_page {
            ExplorerPageKind::SearchResults { query, .. } => query.clone(),
            _ => String::new(),
        };
        self.address_bar = build_address_bar(self.edition, &self.current_page, &self.model, &query);
    }

    fn apply_page_transition(&mut self, next: ExplorerPageKind) {
        self.current_page = next;
        self.view_mode = self.edition.default_view_mode(&self.current_page);
        self.selected_ids.clear();
        self.anchor_id = None;
        self.focused_id = None;
        self.rename_state = None;
        self.sync_address_bar();
    }

    // -------------------------------------------------------------------------
    // Navigation History (Back / Forward / Up / Navigate)
    // -------------------------------------------------------------------------

    pub fn can_back(&self) -> bool {
        !self.back_stack.is_empty()
    }

    pub fn can_forward(&self) -> bool {
        !self.forward_stack.is_empty()
    }

    pub fn can_up(&self) -> bool {
        parent_page(&self.current_page).is_some()
    }

    /// Navigate to a new page, pushing the current page onto the Back stack and
    /// clearing the Forward stack.
    pub fn navigate_to(&mut self, target: ExplorerPageKind) -> bool {
        if target == self.current_page {
            return false;
        }
        let prev = self.current_page.clone();
        self.back_stack.push(prev);
        self.forward_stack.clear();
        self.apply_page_transition(target);
        true
    }

    /// Navigate back one entry in history.
    pub fn go_back(&mut self) -> bool {
        let Some(prev) = self.back_stack.pop() else {
            return false;
        };
        let cur = self.current_page.clone();
        self.forward_stack.push(cur);
        self.apply_page_transition(prev);
        true
    }

    /// Navigate forward one entry in history.
    pub fn go_forward(&mut self) -> bool {
        let Some(next) = self.forward_stack.pop() else {
            return false;
        };
        let cur = self.current_page.clone();
        self.back_stack.push(cur);
        self.apply_page_transition(next);
        true
    }

    /// Navigate up one level in the shell hierarchy (`Alt+Up`).
    pub fn go_up(&mut self) -> bool {
        let Some(parent) = parent_page(&self.current_page) else {
            return false;
        };
        self.navigate_to(parent)
    }

    /// Open an item by its ID (navigates if it has a `target_page`).
    pub fn open_item(&mut self, item_id: &str) -> bool {
        let page_data = self.current_page_data();
        if let Some(item) = page_data.flat_items.iter().find(|i| i.id == item_id) {
            if let Some(target) = item.target_page.clone() {
                return self.navigate_to(target);
            }
        }
        false
    }

    // -------------------------------------------------------------------------
    // Breadcrumb Address Bar & Search Box
    // -------------------------------------------------------------------------

    pub fn breadcrumbs(&self) -> &[BreadcrumbSegment] {
        &self.address_bar.segments
    }

    pub fn open_breadcrumb_dropdown(&mut self, segment_index: usize) -> bool {
        if segment_index < self.address_bar.segments.len() {
            self.address_bar.open_dropdown_index = Some(segment_index);
            true
        } else {
            false
        }
    }

    pub fn close_breadcrumb_dropdown(&mut self) {
        self.address_bar.open_dropdown_index = None;
    }

    pub fn begin_address_edit(&mut self) {
        self.address_bar.edit_mode = true;
        self.address_bar.edit_buffer = self.address_bar.raw_path.clone();
        self.address_bar.open_dropdown_index = None;
    }

    pub fn set_address_edit_buffer(&mut self, text: &str) {
        self.address_bar.edit_buffer = text.to_string();
    }

    pub fn cancel_address_edit(&mut self) {
        self.address_bar.edit_mode = false;
        self.address_bar.edit_buffer = self.address_bar.raw_path.clone();
    }

    /// Commit the edited address bar text (or parse an arbitrary address string).
    pub fn commit_address_edit(&mut self) -> bool {
        let input = self.address_bar.edit_buffer.clone();
        self.address_bar.edit_mode = false;
        self.navigate_address(&input)
    }

    /// Parse and navigate to a raw address string (e.g. `C:\Windows\System32` or `Control Panel`).
    pub fn navigate_address(&mut self, raw: &str) -> bool {
        if let Some(target) = parse_address_input(self.edition, raw, &self.model) {
            self.navigate_to(target);
            true
        } else {
            self.address_bar.edit_buffer = self.address_bar.raw_path.clone();
            false
        }
    }

    /// Submit a query in the Explorer Search box scoped to the current location.
    pub fn submit_search(&mut self, query: &str) -> bool {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return false;
        }
        let scope = match &self.current_page {
            ExplorerPageKind::SearchResults { scope, .. } => (**scope).clone(),
            other => other.clone(),
        };
        let target = ExplorerPageKind::SearchResults {
            scope: Box::new(scope),
            query: trimmed.to_string(),
        };
        self.navigate_to(target)
    }

    /// Clear active search results and return to the search scope.
    pub fn clear_search(&mut self) -> bool {
        if let ExplorerPageKind::SearchResults { scope, .. } = self.current_page.clone() {
            return self.navigate_to(*scope);
        }
        false
    }

    // -------------------------------------------------------------------------
    // Navigation Tree Pane & XP Common Tasks
    // -------------------------------------------------------------------------

    pub fn left_pane(&self) -> LeftPaneView {
        build_left_pane(
            self.edition,
            &self.current_page,
            &self.model,
            &self.expanded_tree_nodes,
            self.show_nav_pane,
            self.xp_folders_bar_active,
        )
    }

    /// Toggle expansion state of a navigation tree node (e.g. `"nav:computer"`).
    pub fn toggle_tree_node(&mut self, node_id: &str) -> bool {
        if self.expanded_tree_nodes.contains(node_id) {
            self.expanded_tree_nodes.remove(node_id);
            false
        } else {
            self.expanded_tree_nodes.insert(node_id.to_string());
            true
        }
    }

    /// Toggle between Windows XP's blue Common Tasks pane and the Folders tree.
    pub fn toggle_xp_folders_pane(&mut self) -> bool {
        self.xp_folders_bar_active = !self.xp_folders_bar_active;
        self.xp_folders_bar_active
    }

    // -------------------------------------------------------------------------
    // View Modes, Control Panel View, Sorting, Grouping
    // -------------------------------------------------------------------------

    pub fn set_view_mode(&mut self, mode: ViewMode) {
        self.view_mode = mode;
    }

    pub fn set_control_panel_view(&mut self, mode: ControlPanelViewMode) {
        self.control_panel_view = mode;
    }

    pub fn set_sort(&mut self, column: SortColumn, order: SortOrder) {
        self.sort_column = column;
        self.sort_order = order;
    }

    /// Clicking a column header toggles direction if already active, else sorts ascending.
    pub fn toggle_sort_column(&mut self, column: SortColumn) {
        if self.sort_column == column {
            self.sort_order = self.sort_order.flipped();
        } else {
            self.sort_column = column;
            self.sort_order = SortOrder::Ascending;
        }
    }

    pub fn set_group_by(&mut self, group_by: GroupBy) {
        self.group_by = group_by;
    }

    // -------------------------------------------------------------------------
    // Multi-Selection (Single, Ctrl-Toggle, Shift-Range, Select All, Invert)
    // -------------------------------------------------------------------------

    pub fn select_single(&mut self, item_id: &str) {
        self.selected_ids.clear();
        self.selected_ids.push(item_id.to_string());
        self.anchor_id = Some(item_id.to_string());
        self.focused_id = Some(item_id.to_string());
    }

    pub fn toggle_select(&mut self, item_id: &str) {
        if let Some(pos) = self.selected_ids.iter().position(|id| id == item_id) {
            self.selected_ids.remove(pos);
        } else {
            self.selected_ids.push(item_id.to_string());
        }
        self.anchor_id = Some(item_id.to_string());
        self.focused_id = Some(item_id.to_string());
    }

    pub fn select_range(&mut self, target_id: &str) {
        let items = self.current_page_data().flat_items;
        let Some(target_idx) = items.iter().position(|i| i.id == target_id) else {
            return;
        };
        let anchor_idx = self
            .anchor_id
            .as_deref()
            .and_then(|aid| items.iter().position(|i| i.id == aid))
            .unwrap_or(target_idx);
        let (lo, hi) = if anchor_idx <= target_idx {
            (anchor_idx, target_idx)
        } else {
            (target_idx, anchor_idx)
        };
        self.selected_ids = items[lo..=hi].iter().map(|i| i.id.clone()).collect();
        self.focused_id = Some(target_id.to_string());
    }

    pub fn select_all(&mut self) {
        let items = self.current_page_data().flat_items;
        self.selected_ids = items.iter().map(|i| i.id.clone()).collect();
        if let Some(first) = items.first() {
            self.anchor_id = Some(first.id.clone());
        }
    }

    pub fn invert_selection(&mut self) {
        let items = self.current_page_data().flat_items;
        let prev: BTreeSet<&str> = self.selected_ids.iter().map(|s| s.as_str()).collect();
        self.selected_ids = items
            .iter()
            .filter(|i| !prev.contains(i.id.as_str()))
            .map(|i| i.id.clone())
            .collect();
    }

    pub fn clear_selection(&mut self) {
        self.selected_ids.clear();
        self.anchor_id = None;
    }

    pub fn selected_items(&self) -> Vec<ExplorerItem> {
        let data = self.current_page_data();
        let selected: BTreeSet<&str> = self.selected_ids.iter().map(|s| s.as_str()).collect();
        data.flat_items
            .into_iter()
            .filter(|i| selected.contains(i.id.as_str()))
            .collect()
    }

    // -------------------------------------------------------------------------
    // Inline Rename (F2), New Folder, Cut/Copy/Paste, Delete, Recycle Bin, Undo/Redo
    // -------------------------------------------------------------------------

    /// Start inline rename (`F2`) on the first selected filesystem item.
    pub fn begin_rename(&mut self) -> bool {
        let selected = self.selected_items();
        let Some(item) = selected.first() else {
            return false;
        };
        let Some(fs_path) = item.fs_path.clone() else {
            return false;
        };
        if item.drive_info.is_some() || item.recycle_info.is_some() {
            return false;
        }
        self.rename_state = Some(InlineRenameState {
            item_id: item.id.clone(),
            fs_path,
            original_name: item.name.clone(),
            buffer: item.name.clone(),
        });
        true
    }

    pub fn update_rename_buffer(&mut self, new_name: &str) {
        if let Some(ref mut st) = self.rename_state {
            st.buffer = new_name.to_string();
        }
    }

    pub fn cancel_rename(&mut self) {
        self.rename_state = None;
    }

    pub fn commit_rename(&mut self) -> Option<String> {
        let st = self.rename_state.take()?;
        let new_path = self.model.rename_entry(&st.fs_path, &st.buffer)?;
        if new_path != st.fs_path {
            self.undo_stack.push(UndoAction::Rename {
                old_path: st.fs_path,
                new_path: new_path.clone(),
            });
            self.redo_stack.clear();
        }
        let new_id = format!("fs:{}", new_path.to_ascii_lowercase());
        self.select_single(&new_id);
        Some(new_path)
    }

    /// Create a new folder in the current directory and select it.
    pub fn create_new_folder(&mut self, desired_name: Option<&str>) -> Option<String> {
        let dir = self.current_fs_dir()?;
        let created = self.model.create_folder(&dir, desired_name)?;
        self.undo_stack.push(UndoAction::CreateFolder {
            path: created.clone(),
        });
        self.redo_stack.clear();
        let new_id = format!("fs:{}", created.to_ascii_lowercase());
        self.select_single(&new_id);
        Some(created)
    }

    pub fn cut_selected(&mut self) -> usize {
        self.stage_clipboard(ClipboardOp::Cut)
    }

    pub fn copy_selected(&mut self) -> usize {
        self.stage_clipboard(ClipboardOp::Copy)
    }

    fn stage_clipboard(&mut self, op: ClipboardOp) -> usize {
        let paths: Vec<String> = self
            .selected_items()
            .into_iter()
            .filter(|i| i.drive_info.is_none() && i.recycle_info.is_none())
            .filter_map(|i| i.fs_path)
            .collect();
        let count = paths.len();
        if count > 0 {
            self.clipboard = Some(ClipboardPayload { op, paths });
        }
        count
    }

    /// Paste staged clipboard items into the current directory. Returns created paths.
    pub fn paste(&mut self) -> Vec<String> {
        let Some(dest_dir) = self.current_fs_dir() else {
            return Vec::new();
        };
        let Some(payload) = self.clipboard.clone() else {
            return Vec::new();
        };
        let mut created = Vec::new();
        match payload.op {
            ClipboardOp::Copy => {
                for src in &payload.paths {
                    if let Some(new_path) = self.model.copy_entry_to_dir(src, &dest_dir) {
                        created.push(new_path);
                    }
                }
                if !created.is_empty() {
                    self.undo_stack.push(UndoAction::Copy {
                        created_paths: created.clone(),
                    });
                    self.redo_stack.clear();
                }
            }
            ClipboardOp::Cut => {
                let mut moves = Vec::new();
                for src in &payload.paths {
                    if let Some(new_path) = self.model.move_entry_to_dir(src, &dest_dir) {
                        moves.push((src.clone(), new_path.clone()));
                        created.push(new_path);
                    }
                }
                if !moves.is_empty() {
                    self.undo_stack.push(UndoAction::Move { moves });
                    self.redo_stack.clear();
                    self.clipboard = None;
                }
            }
        }
        if !created.is_empty() {
            self.selected_ids = created
                .iter()
                .map(|p| format!("fs:{}", p.to_ascii_lowercase()))
                .collect();
        }
        created
    }

    /// Delete selected items. When `permanent` is false, items move to the Recycle Bin.
    /// When `permanent` is true (`Shift+Del`), items are permanently removed.
    pub fn delete_selected(&mut self, permanent: bool) -> usize {
        if self.current_page == ExplorerPageKind::RecycleBin {
            let selected_set: BTreeSet<String> = self.selected_ids.iter().cloned().collect();
            let before = self.model.recycle_bin.len();
            self.model
                .recycle_bin
                .retain(|r| !selected_set.contains(&r.id));
            self.clear_selection();
            return before.saturating_sub(self.model.recycle_bin.len());
        }

        let paths: Vec<String> = self
            .selected_items()
            .into_iter()
            .filter(|i| i.drive_info.is_none() && i.recycle_info.is_none())
            .filter_map(|i| i.fs_path)
            .collect();
        if paths.is_empty() {
            return 0;
        }

        if permanent {
            let mut count = 0;
            for p in &paths {
                if !self.model.delete_permanently(p).is_empty() {
                    count += 1;
                }
            }
            self.clear_selection();
            count
        } else {
            let mut recycle_ids = Vec::new();
            let mut original_paths = Vec::new();
            for p in paths {
                if let Some(rid) = self.model.delete_to_recycle_bin(&p) {
                    recycle_ids.push(rid);
                    original_paths.push(p);
                }
            }
            let count = recycle_ids.len();
            if count > 0 {
                self.undo_stack.push(UndoAction::DeleteToRecycleBin {
                    recycle_ids,
                    original_paths,
                });
                self.redo_stack.clear();
            }
            self.clear_selection();
            count
        }
    }

    /// Restore a single item from the Recycle Bin.
    pub fn restore_item(&mut self, recycle_id: &str) -> Option<String> {
        let restored = self.model.restore_recycle_item(recycle_id);
        if restored.is_some() {
            self.selected_ids.retain(|id| id != recycle_id);
        }
        restored
    }

    /// Restore all items from the Recycle Bin.
    pub fn restore_all(&mut self) -> Vec<String> {
        let restored = self.model.restore_all_recycle_bin();
        if self.current_page == ExplorerPageKind::RecycleBin {
            self.clear_selection();
        }
        restored
    }

    /// Permanently empty the Recycle Bin.
    pub fn empty_recycle_bin(&mut self) -> usize {
        let removed = self.model.empty_recycle_bin();
        if self.current_page == ExplorerPageKind::RecycleBin {
            self.clear_selection();
        }
        removed
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    /// Undo the most recent reversible file operation (`Ctrl+Z`).
    pub fn undo(&mut self) -> bool {
        let Some(action) = self.undo_stack.pop() else {
            return false;
        };
        match action {
            UndoAction::Rename { old_path, new_path } => {
                let old_name = basename_win_path(&old_path);
                if self.model.rename_entry(&new_path, &old_name).is_some() {
                    self.redo_stack.push(UndoAction::Rename { old_path, new_path });
                    return true;
                }
            }
            UndoAction::CreateFolder { path } => {
                if !self.model.delete_permanently(&path).is_empty() {
                    self.redo_stack.push(UndoAction::CreateFolder { path });
                    return true;
                }
            }
            UndoAction::DeleteToRecycleBin {
                recycle_ids,
                original_paths,
            } => {
                let mut restored_any = false;
                for rid in &recycle_ids {
                    if self.model.restore_recycle_item(rid).is_some() {
                        restored_any = true;
                    }
                }
                if restored_any {
                    self.redo_stack.push(UndoAction::DeleteToRecycleBin {
                        recycle_ids,
                        original_paths,
                    });
                    return true;
                }
            }
            UndoAction::Move { moves } => {
                let mut undone = Vec::new();
                for (orig, moved) in &moves {
                    if let Some(orig_parent) = parent_win_path(orig) {
                        if let Some(restored) = self.model.move_entry_to_dir(moved, &orig_parent) {
                            undone.push((restored, moved.clone()));
                        }
                    }
                }
                if !undone.is_empty() {
                    self.redo_stack.push(UndoAction::Move { moves: undone });
                    return true;
                }
            }
            UndoAction::Copy { created_paths } => {
                let mut removed = Vec::new();
                for p in &created_paths {
                    if !self.model.delete_permanently(p).is_empty() {
                        removed.push(p.clone());
                    }
                }
                if !removed.is_empty() {
                    self.redo_stack.push(UndoAction::Copy {
                        created_paths: removed,
                    });
                    return true;
                }
            }
        }
        false
    }

    /// Redo the most recently undone file operation (`Ctrl+Y`).
    pub fn redo(&mut self) -> bool {
        let Some(action) = self.redo_stack.pop() else {
            return false;
        };
        match action {
            UndoAction::Rename { old_path, new_path } => {
                let new_name = basename_win_path(&new_path);
                if self.model.rename_entry(&old_path, &new_name).is_some() {
                    self.undo_stack.push(UndoAction::Rename { old_path, new_path });
                    return true;
                }
            }
            UndoAction::CreateFolder { path } => {
                if let Some(parent) = parent_win_path(&path) {
                    let name = basename_win_path(&path);
                    if let Some(recreated) = self.model.create_folder(&parent, Some(&name)) {
                        self.undo_stack.push(UndoAction::CreateFolder { path: recreated });
                        return true;
                    }
                }
            }
            UndoAction::DeleteToRecycleBin { original_paths, .. } => {
                let mut new_rids = Vec::new();
                for p in &original_paths {
                    if let Some(rid) = self.model.delete_to_recycle_bin(p) {
                        new_rids.push(rid);
                    }
                }
                if !new_rids.is_empty() {
                    self.undo_stack.push(UndoAction::DeleteToRecycleBin {
                        recycle_ids: new_rids,
                        original_paths,
                    });
                    return true;
                }
            }
            UndoAction::Move { moves } => {
                let mut redone = Vec::new();
                for (orig, dest) in &moves {
                    if let Some(dest_parent) = parent_win_path(dest) {
                        if let Some(moved) = self.model.move_entry_to_dir(orig, &dest_parent) {
                            redone.push((orig.clone(), moved));
                        }
                    }
                }
                if !redone.is_empty() {
                    self.undo_stack.push(UndoAction::Move { moves: redone });
                    return true;
                }
            }
            UndoAction::Copy { created_paths } => {
                // Recreate folder placeholders if redoing a folder copy
                let mut recreated = Vec::new();
                for p in &created_paths {
                    if let Some(parent) = parent_win_path(p) {
                        let name = basename_win_path(p);
                        if let Some(new_p) = self.model.create_folder(&parent, Some(&name)) {
                            recreated.push(new_p);
                        }
                    }
                }
                if !recreated.is_empty() {
                    self.undo_stack.push(UndoAction::Copy {
                        created_paths: recreated,
                    });
                    return true;
                }
            }
        }
        false
    }

    // -------------------------------------------------------------------------
    // Details Pane, Preview Pane, and Exact Statusbar Summary
    // -------------------------------------------------------------------------

    /// Build the Details Pane metadata for the current selection (or active folder if none).
    pub fn details_pane(&self) -> DetailsPaneInfo {
        let selected = self.selected_items();
        if selected.is_empty() {
            let data = self.current_page_data();
            let count = data.flat_items.len();
            return DetailsPaneInfo {
                title: data.title,
                subtitle: format!("{} {}", count, if count == 1 { "item" } else { "items" }),
                icon: IconKind::Folder,
                fields: vec![("Location".to_string(), self.address_bar.raw_path.clone())],
            };
        }
        if selected.len() == 1 {
            let item = &selected[0];
            let mut fields = Vec::new();
            fields.push(("Type".to_string(), item.item_type.clone()));
            if let Some(ref drive) = item.drive_info {
                fields.push(("File system".to_string(), drive.filesystem.clone()));
                fields.push(("Space free".to_string(), format_size_windows(drive.free_bytes)));
                fields.push(("Total size".to_string(), format_size_windows(drive.total_bytes)));
            } else {
                if let Some(sz) = item.size_bytes {
                    fields.push(("Size".to_string(), format_size_windows(sz)));
                }
                if !item.date_modified.is_empty() {
                    fields.push(("Date modified".to_string(), item.date_modified.clone()));
                }
                if let Some(ref rinfo) = item.recycle_info {
                    fields.push((
                        "Original location".to_string(),
                        rinfo.original_location.clone(),
                    ));
                    fields.push(("Date deleted".to_string(), rinfo.date_deleted.clone()));
                }
            }
            return DetailsPaneInfo {
                title: item.name.clone(),
                subtitle: item.item_type.clone(),
                icon: item.icon,
                fields,
            };
        }

        let total_bytes: u64 = selected.iter().filter_map(|i| i.size_bytes).sum();
        DetailsPaneInfo {
            title: format!("{} items selected", selected.len()),
            subtitle: "Multiple items".to_string(),
            icon: IconKind::FileGeneric,
            fields: vec![("Total size".to_string(), format_size_windows(total_bytes))],
        }
    }

    /// Build the Preview Pane content for the currently selected item.
    pub fn preview_pane(&self) -> PreviewPaneInfo {
        let selected = self.selected_items();
        if selected.is_empty() {
            return PreviewPaneInfo {
                title: String::new(),
                has_preview: false,
                preview_text: None,
                message: "Select a file to preview.".to_string(),
            };
        }
        if selected.len() > 1 {
            return PreviewPaneInfo {
                title: format!("{} items selected", selected.len()),
                has_preview: false,
                preview_text: None,
                message: "Select a single file to preview.".to_string(),
            };
        }
        let item = &selected[0];
        if let Some(ref text) = item.preview_text {
            PreviewPaneInfo {
                title: item.name.clone(),
                has_preview: true,
                preview_text: Some(text.clone()),
                message: String::new(),
            }
        } else {
            PreviewPaneInfo {
                title: item.name.clone(),
                has_preview: false,
                preview_text: None,
                message: "No preview available.".to_string(),
            }
        }
    }

    /// Exact Windows Explorer statusbar summary, e.g.:
    /// - `"6 items"`
    /// - `"6 items  |  1 item selected  24.5 KB"`
    /// - `"6 items  |  2 items selected  71.5 KB"`
    pub fn statusbar_text(&self) -> String {
        let data = self.current_page_data();
        let total = data.flat_items.len();
        let total_part = format!("{} {}", total, if total == 1 { "item" } else { "items" });

        let selected = self.selected_items();
        if selected.is_empty() {
            return total_part;
        }
        let sel_count = selected.len();
        let sel_label = format!(
            "{} {} selected",
            sel_count,
            if sel_count == 1 { "item" } else { "items" }
        );

        let sized_items: Vec<u64> = selected.iter().filter_map(|i| i.size_bytes).collect();
        if sized_items.is_empty() {
            format!("{}  |  {}", total_part, sel_label)
        } else {
            let sum: u64 = sized_items.iter().copied().sum();
            format!(
                "{}  |  {}  {}",
                total_part,
                sel_label,
                format_size_windows(sum)
            )
        }
    }
}
