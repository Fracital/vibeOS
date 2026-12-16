//! 1:1 port of `CShellBrowser` (`CabinetWClass`) and `CDefView` folder presentation
//! from NT 5.1 `shell/browseui/shbrows2.cpp` and `shell/shell32/defview.cpp`.

use super::rc::{
    CLASS_CABINET, ColumnDef, FCIDM_ADDTOFAVORITES, FCIDM_BROWSEROPTIONS, FCIDM_CONNECT,
    FCIDM_COPY, FCIDM_DELETE, FCIDM_DISCONNECT, FCIDM_FILECLOSE, FCIDM_FINDFILES, FCIDM_HELPABOUT,
    FCIDM_HELPSEARCH, FCIDM_MOVE, FCIDM_NAVIGATEBACK, FCIDM_NAVIGATEFORWARD, FCIDM_OPTIONS,
    FCIDM_ORGANIZEFAVORITES, FCIDM_PASTE, FCIDM_PREVIOUSFOLDER, FCIDM_PROPERTIES, FCIDM_REFRESH,
    FCIDM_RENAME, FCIDM_VBBEXPLORERBAND, FCIDM_VIEWOFFLINE, FCIDM_VIEWSTATUSBAR, FCIDM_VIEWTOOLBAR,
    FILE_FOLDER_COLUMNS, FVM_DETAILS, FVM_ICON, FVM_LIST, FVM_SMALLICON, FVM_THUMBNAIL, FVM_TILE,
    MY_COMPUTER_COLUMNS, SFVIDM_DESELECT_ALL, SFVIDM_SELECT_ALL, SFVIDM_SELECT_INVERT,
    SFVIDM_VIEW_DETAILS, SFVIDM_VIEW_ICON, SFVIDM_VIEW_LIST, SFVIDM_VIEW_SMALLICON,
    SFVIDM_VIEW_THUMBNAIL, SFVIDM_VIEW_TILE,
};

/// `FOLDERVIEWMODE` values from `shobjidl.idl` / `defview.cpp`.
// PORT-REF: shell32.dll:defview.cpp:CDefView::SetCurrentViewMode
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderViewMode {
    LargeIcons,
    SmallIcons,
    List,
    Details,
    Thumbnails,
    Tiles,
}

impl FolderViewMode {
    pub fn from_fvm(fvm: u32) -> Option<Self> {
        match fvm {
            FVM_ICON => Some(Self::LargeIcons),
            FVM_SMALLICON => Some(Self::SmallIcons),
            FVM_LIST => Some(Self::List),
            FVM_DETAILS => Some(Self::Details),
            FVM_THUMBNAIL => Some(Self::Thumbnails),
            FVM_TILE => Some(Self::Tiles),
            _ => None,
        }
    }

    pub fn to_fvm(self) -> u32 {
        match self {
            Self::LargeIcons => FVM_ICON,
            Self::SmallIcons => FVM_SMALLICON,
            Self::List => FVM_LIST,
            Self::Details => FVM_DETAILS,
            Self::Thumbnails => FVM_THUMBNAIL,
            Self::Tiles => FVM_TILE,
        }
    }

    pub fn from_sfvidm(cmd_id: u16) -> Option<Self> {
        match cmd_id {
            SFVIDM_VIEW_ICON => Some(Self::LargeIcons),
            SFVIDM_VIEW_SMALLICON => Some(Self::SmallIcons),
            SFVIDM_VIEW_LIST => Some(Self::List),
            SFVIDM_VIEW_DETAILS => Some(Self::Details),
            SFVIDM_VIEW_THUMBNAIL => Some(Self::Thumbnails),
            SFVIDM_VIEW_TILE => Some(Self::Tiles),
            _ => None,
        }
    }

    pub fn to_sfvidm(self) -> u16 {
        match self {
            Self::LargeIcons => SFVIDM_VIEW_ICON,
            Self::SmallIcons => SFVIDM_VIEW_SMALLICON,
            Self::List => SFVIDM_VIEW_LIST,
            Self::Details => SFVIDM_VIEW_DETAILS,
            Self::Thumbnails => SFVIDM_VIEW_THUMBNAIL,
            Self::Tiles => SFVIDM_VIEW_TILE,
        }
    }

    /// Matches `ViewRequiresColumns(x)` in `shell32/defview.cpp:551`.
    // PORT-REF: shell32.dll:defview.cpp:ViewRequiresColumns
    pub fn requires_columns(self) -> bool {
        matches!(self, Self::Details | Self::Tiles)
    }
}

/// Identifies whether the active namespace uses file columns or My Computer drive columns.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellFolderKind {
    FileSystem,
    MyComputer,
}

impl ShellFolderKind {
    pub fn infer_from_path(path: &str) -> Self {
        let trimmed = path.trim();
        if trimmed.eq_ignore_ascii_case("My Computer")
            || trimmed.eq_ignore_ascii_case("This PC")
            || trimmed.eq_ignore_ascii_case("Computer")
            || trimmed.eq_ignore_ascii_case("::{20D04FE0-3AEA-1069-A2D8-08002B30309D}")
        {
            Self::MyComputer
        } else {
            Self::FileSystem
        }
    }
}

/// Clean structured folder row. Metadata stays in its own fields and is never
/// concatenated into `name`.
// PORT-REF: shell32.dll:filefldr.cpp:c_fs_cols
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellFolderRow {
    pub name: String,
    pub size_str: String,
    pub type_str: String,
    pub modified_str: String,
    pub is_dir: bool,
    pub icon_key: String,
}

/// Projected view representation of a `ShellFolderRow` for a specific `FolderViewMode`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RenderedFolderItem<'a> {
    /// Icon, Small Icons, List, and Thumbnails views: ONLY the clean item name.
    LabelOnly { name: &'a str, icon_key: &'a str },
    /// Tiles view: primary name plus separate secondary metadata lines.
    Tile {
        name: &'a str,
        line1: &'a str,
        line2: &'a str,
        icon_key: &'a str,
    },
    /// Details view: 4 distinct column cells matching `FILE_FOLDER_COLUMNS` or `MY_COMPUTER_COLUMNS`.
    DetailsRow {
        cells: [&'a str; 4],
        icon_key: &'a str,
    },
}

impl ShellFolderRow {
    pub fn file(
        name: &str,
        size_str: &str,
        type_str: &str,
        modified_str: &str,
        icon_key: &str,
    ) -> Self {
        Self {
            name: name.to_string(),
            size_str: size_str.to_string(),
            type_str: type_str.to_string(),
            modified_str: modified_str.to_string(),
            is_dir: false,
            icon_key: icon_key.to_string(),
        }
    }

    pub fn folder(name: &str, modified_str: &str, icon_key: &str) -> Self {
        Self {
            name: name.to_string(),
            size_str: String::new(),
            type_str: "File Folder".to_string(),
            modified_str: modified_str.to_string(),
            is_dir: true,
            icon_key: icon_key.to_string(),
        }
    }

    /// Creates a My Computer drive row where `size_str` is `Total Size` and
    /// `modified_str` is `Free Space`.
    // PORT-REF: shell32.dll:drivfldr.cpp:c_drives_cols
    pub fn drive(
        name: &str,
        drive_type: &str,
        total_size: &str,
        free_space: &str,
        icon_key: &str,
    ) -> Self {
        Self {
            name: name.to_string(),
            size_str: total_size.to_string(),
            type_str: drive_type.to_string(),
            modified_str: free_space.to_string(),
            is_dir: true,
            icon_key: icon_key.to_string(),
        }
    }

    /// Projects this row for `view_mode` and `folder_kind`.
    /// Icon/List/Thumbnails views expose ONLY `name`; Details exposes 4 separate columns.
    // PORT-REF: shell32.dll:defview.cpp:CDefView::_OnGetDispInfo
    pub fn project(
        &self,
        view_mode: FolderViewMode,
        folder_kind: ShellFolderKind,
    ) -> RenderedFolderItem<'_> {
        match view_mode {
            FolderViewMode::LargeIcons
            | FolderViewMode::SmallIcons
            | FolderViewMode::List
            | FolderViewMode::Thumbnails => RenderedFolderItem::LabelOnly {
                name: &self.name,
                icon_key: &self.icon_key,
            },
            FolderViewMode::Tiles => RenderedFolderItem::Tile {
                name: &self.name,
                line1: &self.type_str,
                line2: &self.size_str,
                icon_key: &self.icon_key,
            },
            FolderViewMode::Details => {
                let cells = match folder_kind {
                    // Name | Size | Type | Date Modified
                    ShellFolderKind::FileSystem => [
                        self.name.as_str(),
                        self.size_str.as_str(),
                        self.type_str.as_str(),
                        self.modified_str.as_str(),
                    ],
                    // Name | Type | Total Size | Free Space
                    ShellFolderKind::MyComputer => [
                        self.name.as_str(),
                        self.type_str.as_str(),
                        self.size_str.as_str(),
                        self.modified_str.as_str(),
                    ],
                };
                RenderedFolderItem::DetailsRow {
                    cells,
                    icon_key: &self.icon_key,
                }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BrowserAction {
    Navigated(String),
    Refreshed(String),
    ViewModeChanged(FolderViewMode),
    DeleteSelected(Vec<String>),
    RenameRequested(String),
    PropertiesRequested(Vec<String>),
    ClipboardUpdated { cut: bool, paths: Vec<String> },
    PasteInto(String),
    CloseWindow,
    OpenFolderOptions,
    MapNetworkDrive,
    DisconnectNetworkDrive,
    FindFiles,
    LaunchHelp,
    ShowAboutWindows,
    AddedFavorite(String),
    OrganizeFavorites,
}

/// `CShellBrowser` (`CabinetWClass`) state machine ported from `browseui/shbrows2.cpp`.
// PORT-REF: browseui.dll:shbrows2.cpp:CShellBrowser2
#[derive(Debug, Clone)]
pub struct CShellBrowser {
    pub hwnd: u32,
    pub window_class: &'static str,
    pub current_path: String,
    pub address_bar_text: String,
    pub folder_kind: ShellFolderKind,
    pub history: Vec<String>,
    pub history_index: usize,
    pub view_mode: FolderViewMode,
    pub show_toolbar: bool,
    pub show_status_bar: bool,
    pub show_folders_bar: bool,
    pub work_offline: bool,
    pub rows: Vec<ShellFolderRow>,
    pub selected_indices: Vec<usize>,
    pub sort_column: usize,
    pub sort_ascending: bool,
    pub clipboard_paths: Vec<String>,
    pub clipboard_cut: bool,
    pub favorites: Vec<String>,
}

impl CShellBrowser {
    // PORT-REF: browseui.dll:shbrows2.cpp:CShellBrowser2::Initialize
    pub fn new(hwnd: u32, initial_path: &str) -> Self {
        let kind = ShellFolderKind::infer_from_path(initial_path);
        let default_view = match kind {
            ShellFolderKind::MyComputer => FolderViewMode::Tiles,
            ShellFolderKind::FileSystem => FolderViewMode::Details,
        };
        Self {
            hwnd,
            window_class: CLASS_CABINET,
            current_path: initial_path.to_string(),
            address_bar_text: initial_path.to_string(),
            folder_kind: kind,
            history: vec![initial_path.to_string()],
            history_index: 0,
            view_mode: default_view,
            show_toolbar: true,
            show_status_bar: true,
            show_folders_bar: false,
            work_offline: false,
            rows: Vec::new(),
            selected_indices: Vec::new(),
            sort_column: 0,
            sort_ascending: true,
            clipboard_paths: Vec::new(),
            clipboard_cut: false,
            favorites: Vec::new(),
        }
    }

    pub fn visible_columns(&self) -> &'static [ColumnDef] {
        match self.folder_kind {
            ShellFolderKind::FileSystem => &FILE_FOLDER_COLUMNS,
            ShellFolderKind::MyComputer => &MY_COMPUTER_COLUMNS,
        }
    }

    pub fn set_rows(&mut self, rows: Vec<ShellFolderRow>) {
        self.rows = rows;
        self.selected_indices.clear();
    }

    pub fn projected_items(&self) -> Vec<RenderedFolderItem<'_>> {
        self.rows
            .iter()
            .map(|r| r.project(self.view_mode, self.folder_kind))
            .collect()
    }

    /// Navigates to `path`, truncating any forward history past `history_index`.
    // PORT-REF: browseui.dll:shbrows2.cpp:CShellBrowser2::BrowseObject
    pub fn navigate(&mut self, path: &str) {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return;
        }
        if !trimmed.eq_ignore_ascii_case(&self.current_path) {
            self.history.truncate(self.history_index + 1);
            self.history.push(trimmed.to_string());
            self.history_index = self.history.len() - 1;
        }
        self.apply_location(trimmed);
    }

    pub fn submit_address_bar(&mut self, text: &str) -> BrowserAction {
        self.address_bar_text = text.trim().to_string();
        let target = self.address_bar_text.clone();
        self.navigate(&target);
        BrowserAction::Navigated(self.current_path.clone())
    }

    pub fn can_go_back(&self) -> bool {
        self.history_index > 0
    }

    pub fn can_go_forward(&self) -> bool {
        self.history_index + 1 < self.history.len()
    }

    pub fn can_go_up(&self) -> bool {
        parent_shell_path(&self.current_path).is_some()
    }

    // PORT-REF: browseui.dll:shbrows2.cpp:CShellBrowser2::OnCommand:FCIDM_NAVIGATEBACK
    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_index -= 1;
        let target = self.history[self.history_index].clone();
        self.apply_location(&target);
        true
    }

    // PORT-REF: browseui.dll:shbrows2.cpp:CShellBrowser2::OnCommand:FCIDM_NAVIGATEFORWARD
    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_index += 1;
        let target = self.history[self.history_index].clone();
        self.apply_location(&target);
        true
    }

    // PORT-REF: browseui.dll:shbrows2.cpp:CShellBrowser2::OnCommand:FCIDM_PREVIOUSFOLDER
    pub fn go_up(&mut self) -> bool {
        let Some(parent) = parent_shell_path(&self.current_path) else {
            return false;
        };
        self.navigate(&parent);
        true
    }

    pub fn set_view_mode(&mut self, mode: FolderViewMode) {
        self.view_mode = mode;
    }

    pub fn select_only(&mut self, index: usize) {
        if index < self.rows.len() {
            self.selected_indices = vec![index];
        } else {
            self.selected_indices.clear();
        }
    }

    pub fn selected_names(&self) -> Vec<String> {
        self.selected_indices
            .iter()
            .filter_map(|&idx| self.rows.get(idx).map(|r| r.name.clone()))
            .collect()
    }

    /// Sorts `rows` by column index with directories grouped before files.
    // PORT-REF: shell32.dll:defview.cpp:CDefView::_Sort
    pub fn sort_by_column(&mut self, col_index: usize) {
        if self.sort_column == col_index {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col_index;
            self.sort_ascending = true;
        }

        let asc = self.sort_ascending;
        let kind = self.folder_kind;
        self.rows.sort_by(|a, b| {
            let dir_ord = b.is_dir.cmp(&a.is_dir);
            if dir_ord != std::cmp::Ordering::Equal {
                return dir_ord;
            }
            let ord = compare_shell_rows(a, b, col_index, kind);
            let directed = if asc { ord } else { ord.reverse() };
            directed.then_with(|| super::window_chrome::natural_cmp_ignore_case(&a.name, &b.name))
        });
    }

    pub fn status_bar_text(&self) -> String {
        if !self.selected_indices.is_empty() {
            let n = self.selected_indices.len();
            if n == 1 {
                "1 object selected".to_string()
            } else {
                format!("{} objects selected", n)
            }
        } else {
            let n = self.rows.len();
            if n == 1 {
                "1 object".to_string()
            } else {
                format!("{} objects", n)
            }
        }
    }

    /// Dispatches `FCIDM_*` and `SFVIDM_*` commands matching `CShellBrowser2::OnCommand`.
    // PORT-REF: browseui.dll:shbrows2.cpp:CShellBrowser2::OnCommand
    pub fn command(&mut self, cmd_id: u16) -> Option<BrowserAction> {
        if let Some(mode) = FolderViewMode::from_sfvidm(cmd_id) {
            self.view_mode = mode;
            return Some(BrowserAction::ViewModeChanged(mode));
        }

        match cmd_id {
            FCIDM_NAVIGATEBACK => self
                .go_back()
                .then(|| BrowserAction::Navigated(self.current_path.clone())),
            FCIDM_NAVIGATEFORWARD => self
                .go_forward()
                .then(|| BrowserAction::Navigated(self.current_path.clone())),
            FCIDM_PREVIOUSFOLDER => self
                .go_up()
                .then(|| BrowserAction::Navigated(self.current_path.clone())),
            FCIDM_REFRESH => Some(BrowserAction::Refreshed(self.current_path.clone())),
            FCIDM_VIEWTOOLBAR => {
                self.show_toolbar = !self.show_toolbar;
                None
            }
            FCIDM_VIEWSTATUSBAR => {
                self.show_status_bar = !self.show_status_bar;
                None
            }
            FCIDM_VBBEXPLORERBAND => {
                self.show_folders_bar = !self.show_folders_bar;
                None
            }
            FCIDM_VIEWOFFLINE => {
                self.work_offline = !self.work_offline;
                None
            }
            FCIDM_FILECLOSE => Some(BrowserAction::CloseWindow),
            FCIDM_DELETE => {
                let names = self.selected_names();
                (!names.is_empty()).then_some(BrowserAction::DeleteSelected(names))
            }
            FCIDM_RENAME => self
                .selected_names()
                .into_iter()
                .next()
                .map(BrowserAction::RenameRequested),
            FCIDM_PROPERTIES => {
                let names = self.selected_names();
                let target = if names.is_empty() {
                    vec![self.current_path.clone()]
                } else {
                    names
                };
                Some(BrowserAction::PropertiesRequested(target))
            }
            FCIDM_MOVE | FCIDM_COPY => {
                let names = self.selected_names();
                if names.is_empty() {
                    return None;
                }
                let cut = cmd_id == FCIDM_MOVE;
                self.clipboard_paths = names.clone();
                self.clipboard_cut = cut;
                Some(BrowserAction::ClipboardUpdated { cut, paths: names })
            }
            FCIDM_PASTE => {
                if self.clipboard_paths.is_empty() {
                    None
                } else {
                    Some(BrowserAction::PasteInto(self.current_path.clone()))
                }
            }
            SFVIDM_SELECT_ALL => {
                self.selected_indices = (0..self.rows.len()).collect();
                None
            }
            SFVIDM_DESELECT_ALL => {
                self.selected_indices.clear();
                None
            }
            SFVIDM_SELECT_INVERT => {
                let mut inverted = Vec::new();
                for idx in 0..self.rows.len() {
                    if !self.selected_indices.contains(&idx) {
                        inverted.push(idx);
                    }
                }
                self.selected_indices = inverted;
                None
            }
            FCIDM_OPTIONS | FCIDM_BROWSEROPTIONS => Some(BrowserAction::OpenFolderOptions),
            FCIDM_CONNECT => Some(BrowserAction::MapNetworkDrive),
            FCIDM_DISCONNECT => Some(BrowserAction::DisconnectNetworkDrive),
            FCIDM_FINDFILES => Some(BrowserAction::FindFiles),
            FCIDM_HELPSEARCH => Some(BrowserAction::LaunchHelp),
            FCIDM_HELPABOUT => Some(BrowserAction::ShowAboutWindows),
            FCIDM_ADDTOFAVORITES => {
                if !self.favorites.contains(&self.current_path) {
                    self.favorites.push(self.current_path.clone());
                }
                Some(BrowserAction::AddedFavorite(self.current_path.clone()))
            }
            FCIDM_ORGANIZEFAVORITES => Some(BrowserAction::OrganizeFavorites),
            _ => None,
        }
    }

    fn apply_location(&mut self, path: &str) {
        self.current_path = path.to_string();
        self.address_bar_text = path.to_string();
        self.folder_kind = ShellFolderKind::infer_from_path(path);
        self.selected_indices.clear();
    }
}

fn compare_shell_rows(
    a: &ShellFolderRow,
    b: &ShellFolderRow,
    col_index: usize,
    kind: ShellFolderKind,
) -> std::cmp::Ordering {
    use super::window_chrome::{compare_date_modified, natural_cmp_ignore_case, parse_size_bytes};

    match kind {
        ShellFolderKind::FileSystem => match col_index {
            0 => natural_cmp_ignore_case(&a.name, &b.name),
            1 => parse_size_bytes(&a.size_str).cmp(&parse_size_bytes(&b.size_str)),
            2 => natural_cmp_ignore_case(&a.type_str, &b.type_str),
            3 => compare_date_modified(&a.modified_str, &b.modified_str),
            _ => natural_cmp_ignore_case(&a.name, &b.name),
        },
        ShellFolderKind::MyComputer => match col_index {
            0 => natural_cmp_ignore_case(&a.name, &b.name),
            1 => natural_cmp_ignore_case(&a.type_str, &b.type_str),
            2 => parse_size_bytes(&a.size_str).cmp(&parse_size_bytes(&b.size_str)),
            3 => parse_size_bytes(&a.modified_str).cmp(&parse_size_bytes(&b.modified_str)),
            _ => natural_cmp_ignore_case(&a.name, &b.name),
        },
    }
}

/// Computes the parent shell namespace path for `FCIDM_PREVIOUSFOLDER` ("Up One Level").
// PORT-REF: browseui.dll:shbrows2.cpp:CShellBrowser2::BrowseObject:SBSP_PARENT
pub fn parent_shell_path(path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("Desktop") {
        return None;
    }
    if trimmed.eq_ignore_ascii_case("My Computer")
        || trimmed.eq_ignore_ascii_case("This PC")
        || trimmed.eq_ignore_ascii_case("Computer")
    {
        return Some("Desktop".to_string());
    }

    let without_trailing = trimmed.trim_end_matches(['\\', '/']);
    // Drive root like "C:" -> parent is "My Computer".
    if without_trailing.len() == 2 && without_trailing.as_bytes()[1] == b':' {
        return Some("My Computer".to_string());
    }

    if let Some(pos) = without_trailing.rfind(['\\', '/']) {
        let prefix = &without_trailing[..pos];
        if prefix.len() == 2 && prefix.as_bytes()[1] == b':' {
            return Some(format!("{}\\", prefix));
        }
        if !prefix.is_empty() {
            return Some(prefix.to_string());
        }
    }

    Some("My Computer".to_string())
}
