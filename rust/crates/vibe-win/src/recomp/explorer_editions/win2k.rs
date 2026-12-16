//! 1:1 Rust port of Windows 2000 `explorer.exe` (`c_ref/explorer_win2k.c`).
//!
//! Authentic Windows 2000 (NT 5.0) Explorer features:
//! - Classic 3D Menu bar (`File`, `Edit`, `View`, `Favorites`, `Tools`, `Help`)
//! - Standard Buttons toolbar (`Back | Forward | Up | Search | Folders | History | Views`)
//! - Editable Address bar + `Go` button
//! - WebView left info panel (blue wavy header strip + folder/file description)
//!   with toggleable `Folders` tree, `Search`, and `History` explorer bars
//! - `My Computer` containing `Local Disk (C:)` only (ZERO fake `D:` drive)
//! - Details / List / Large Icons / Small Icons views, column sort (folders first) + resize
//! - Classic sunken 3D status bar

#![forbid(unsafe_code)]

/// Top-level menu bar labels for Windows 2000 Explorer.
pub const WIN2K_MENU_BAR: &[&str] = &["File", "Edit", "View", "Favorites", "Tools", "Help"];

/// Standard Buttons toolbar labels for Windows 2000 Explorer.
pub const WIN2K_TOOLBAR_BUTTONS: &[&str] = &[
    "Back", "Forward", "Up", "Search", "Folders", "History", "Views",
];

/// Minimum resizable width for a Details ListView column in pixels.
pub const WIN2K_MIN_COL_WIDTH: i32 = 48;
/// Maximum resizable width for a Details ListView column in pixels.
pub const WIN2K_MAX_COL_WIDTH: i32 = 480;

/// Authentic Windows 2000 Explorer chrome and WebView metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Win2kExplorerMetrics {
    pub menu_bar_height: i32,
    pub toolbar_height: i32,
    pub address_bar_height: i32,
    pub webview_panel_width: i32,
    pub webview_wave_height: i32,
    pub status_bar_height: i32,
    pub chrome_face_rgb: u32,
    pub webview_wave_top_rgb: u32,
    pub webview_wave_bot_rgb: u32,
    pub webview_bg_rgb: u32,
    pub has_webview_panel: bool,
    pub has_ribbon: bool,
    pub has_tabs: bool,
}

impl Win2kExplorerMetrics {
    pub const fn authentic() -> Self {
        Self {
            menu_bar_height: 20,
            toolbar_height: 36,
            address_bar_height: 24,
            webview_panel_width: 200,
            webview_wave_height: 46,
            status_bar_height: 20,
            chrome_face_rgb: 0xD4D0_C8,
            webview_wave_top_rgb: 0x4A7B_B5,
            webview_wave_bot_rgb: 0xA6CA_F0,
            webview_bg_rgb: 0xFFFF_FF,
            has_webview_panel: true,
            has_ribbon: false,
            has_tabs: false,
        }
    }
}

/// File list view mode in Windows 2000 Explorer (`Views` toolbar button).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win2kViewMode {
    LargeIcons,
    SmallIcons,
    List,
    Details,
}

impl Win2kViewMode {
    pub const fn next_cycle(self) -> Self {
        match self {
            Self::LargeIcons => Self::SmallIcons,
            Self::SmallIcons => Self::List,
            Self::List => Self::Details,
            Self::Details => Self::LargeIcons,
        }
    }
}

/// Active left explorer bar mode in Windows 2000 Explorer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win2kLeftBarMode {
    /// Default Win2K HTML WebView panel with blue wavy header and item description.
    WebView,
    /// Classic `Folders` hierarchical directory tree.
    Folders,
    /// `Search` explorer bar.
    Search,
    /// `History` explorer bar.
    History,
}

/// Sortable column in Windows 2000 Details view.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win2kSortColumn {
    Name = 0,
    Size = 1,
    Type = 2,
    Modified = 3,
}

/// Standard Buttons toolbar commands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win2kToolbarButton {
    Back,
    Forward,
    Up,
    Search,
    Folders,
    History,
    Views,
}

/// Single item displayed in the Windows 2000 Explorer file ListView.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win2kFileEntry {
    pub name: String,
    pub full_path: String,
    pub type_desc: String,
    pub modified: String,
    pub size_bytes: u64,
    pub is_folder: bool,
    pub is_drive: bool,
}

/// Live content of the Windows 2000 left WebView info panel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win2kWebViewInfo {
    pub heading: String,
    pub subtitle: String,
    pub description: String,
    pub selected_size_bytes: Option<u64>,
}

/// Complete Windows 2000 `explorer.exe` state machine.
#[derive(Debug, Clone)]
pub struct Win2kExplorer {
    pub current_path: String,
    pub address_input: String,
    pub view_mode: Win2kViewMode,
    pub left_bar: Win2kLeftBarMode,
    pub sort_column: Win2kSortColumn,
    pub sort_ascending: bool,
    pub column_widths: [i32; 4],
    pub entries: Vec<Win2kFileEntry>,
    pub selected_index: Option<usize>,
    pub webview: Win2kWebViewInfo,
    pub status_text: String,
    pub status_zone: String,
    pub search_query: String,
    history: Vec<String>,
    history_idx: usize,
}

impl Default for Win2kExplorer {
    fn default() -> Self {
        Self::new()
    }
}

impl Win2kExplorer {
    /// Initializes a fresh Windows 2000 Explorer window at `My Computer`.
    pub fn new() -> Self {
        let mut exp = Self {
            current_path: "My Computer".to_string(),
            address_input: "My Computer".to_string(),
            view_mode: Win2kViewMode::Details,
            left_bar: Win2kLeftBarMode::WebView,
            sort_column: Win2kSortColumn::Name,
            sort_ascending: true,
            column_widths: [180, 80, 120, 130],
            entries: Vec::new(),
            selected_index: None,
            webview: Win2kWebViewInfo {
                heading: "My Computer".to_string(),
                subtitle: "System Folder".to_string(),
                description: "Select an item to view its description.".to_string(),
                selected_size_bytes: None,
            },
            status_text: String::new(),
            status_zone: "My Computer".to_string(),
            search_query: String::new(),
            history: vec!["My Computer".to_string()],
            history_idx: 0,
        };
        exp.load_directory("My Computer");
        exp
    }

    pub const fn metrics(&self) -> Win2kExplorerMetrics {
        Win2kExplorerMetrics::authentic()
    }

    pub fn can_go_back(&self) -> bool {
        self.history_idx > 0
    }

    pub fn can_go_forward(&self) -> bool {
        self.history_idx + 1 < self.history.len()
    }

    pub fn can_go_up(&self) -> bool {
        self.current_path != "My Computer"
    }

    /// Navigates to `path`, truncating forward history and refreshing entries + WebView.
    pub fn navigate_to(&mut self, path: &str) -> bool {
        let normalized = normalize_win2k_path(path);
        if normalized != self.current_path {
            self.history.truncate(self.history_idx + 1);
            self.history.push(normalized.clone());
            self.history_idx = self.history.len() - 1;
        }
        self.load_directory(&normalized);
        true
    }

    /// Submits the current `address_input` (clicking the `Go` button or pressing Enter).
    pub fn submit_address_go(&mut self) -> bool {
        let target = self.address_input.trim().to_string();
        if target.is_empty() {
            return false;
        }
        self.navigate_to(&target)
    }

    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_idx -= 1;
        let path = self.history[self.history_idx].clone();
        self.load_directory(&path);
        true
    }

    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_idx += 1;
        let path = self.history[self.history_idx].clone();
        self.load_directory(&path);
        true
    }

    pub fn go_up(&mut self) -> bool {
        if !self.can_go_up() {
            return false;
        }
        let parent = parent_win2k_path(&self.current_path);
        self.navigate_to(&parent)
    }

    /// Dispatches a click on a Standard Buttons toolbar button.
    pub fn click_toolbar(&mut self, btn: Win2kToolbarButton) -> bool {
        match btn {
            Win2kToolbarButton::Back => self.go_back(),
            Win2kToolbarButton::Forward => self.go_forward(),
            Win2kToolbarButton::Up => self.go_up(),
            Win2kToolbarButton::Search => {
                self.toggle_left_bar(Win2kLeftBarMode::Search);
                true
            }
            Win2kToolbarButton::Folders => {
                self.toggle_left_bar(Win2kLeftBarMode::Folders);
                true
            }
            Win2kToolbarButton::History => {
                self.toggle_left_bar(Win2kLeftBarMode::History);
                true
            }
            Win2kToolbarButton::Views => {
                self.view_mode = self.view_mode.next_cycle();
                true
            }
        }
    }

    /// Toggles `Folders`, `Search`, or `History` explorer bar (clicking active bar returns to WebView).
    pub fn toggle_left_bar(&mut self, target: Win2kLeftBarMode) {
        if self.left_bar == target {
            self.left_bar = Win2kLeftBarMode::WebView;
        } else {
            self.left_bar = target;
        }
    }

    /// Selects an entry by index and updates the Win2K left WebView info panel.
    pub fn select_entry(&mut self, idx: usize) -> bool {
        if idx >= self.entries.len() {
            return false;
        }
        self.selected_index = Some(idx);
        self.refresh_webview_and_status();
        true
    }

    /// Opens (double-clicks) the entry at `idx`: navigates into folders/drives.
    pub fn open_entry(&mut self, idx: usize) -> bool {
        let Some(entry) = self.entries.get(idx).cloned() else {
            return false;
        };
        if entry.is_folder || entry.is_drive {
            self.navigate_to(&entry.full_path)
        } else {
            self.select_entry(idx)
        }
    }

    /// Sorts the file list by `col` (clicking the active column flips ascending/descending).
    /// Always keeps folders/drives grouped ahead of regular files, matching Win2K Explorer.
    pub fn sort_by(&mut self, col: Win2kSortColumn) {
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            self.sort_ascending = true;
        }
        self.apply_sort();
    }

    /// Resizes column `col_idx` (`0..4`) clamped to `WIN2K_MIN_COL_WIDTH..=WIN2K_MAX_COL_WIDTH`.
    pub fn resize_column(&mut self, col_idx: usize, new_width: i32) -> bool {
        if col_idx >= self.column_widths.len() {
            return false;
        }
        self.column_widths[col_idx] = new_width.clamp(WIN2K_MIN_COL_WIDTH, WIN2K_MAX_COL_WIDTH);
        true
    }

    /// Returns the navigation history list (for the Win2K `History` explorer bar).
    pub fn history_entries(&self) -> &[String] {
        &self.history
    }

    fn load_directory(&mut self, path: &str) {
        self.current_path = path.to_string();
        self.address_input = path.to_string();
        self.selected_index = None;
        self.entries = win2k_directory_entries(path);
        self.apply_sort();
        self.refresh_webview_and_status();
    }

    fn apply_sort(&mut self) {
        let col = self.sort_column;
        let asc = self.sort_ascending;
        self.entries.sort_by(|a, b| {
            let folder_ord = (b.is_folder || b.is_drive).cmp(&(a.is_folder || a.is_drive));
            if folder_ord != core::cmp::Ordering::Equal {
                return folder_ord;
            }
            let ord = match col {
                Win2kSortColumn::Name => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()),
                Win2kSortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
                Win2kSortColumn::Type => a
                    .type_desc
                    .to_ascii_lowercase()
                    .cmp(&b.type_desc.to_ascii_lowercase()),
                Win2kSortColumn::Modified => a.modified.cmp(&b.modified),
            };
            if asc { ord } else { ord.reverse() }
        });
    }

    fn refresh_webview_and_status(&mut self) {
        if let Some(entry) = self.selected_index.and_then(|i| self.entries.get(i)) {
            self.webview = Win2kWebViewInfo {
                heading: entry.name.clone(),
                subtitle: entry.type_desc.clone(),
                description: if entry.is_drive {
                    "Local fixed disk (NTFS).".to_string()
                } else if entry.is_folder {
                    format!("File folder located in {}.", self.current_path)
                } else {
                    format!("Modified: {}", entry.modified)
                },
                selected_size_bytes: if entry.is_folder && !entry.is_drive {
                    None
                } else {
                    Some(entry.size_bytes)
                },
            };
            self.status_text = format!("1 object(s) selected ({})", entry.name);
        } else {
            let folder_title = self
                .current_path
                .rsplit('\\')
                .find(|s| !s.is_empty())
                .unwrap_or(&self.current_path)
                .to_string();
            self.webview = Win2kWebViewInfo {
                heading: folder_title,
                subtitle: if self.current_path == "My Computer" {
                    "System Folder".to_string()
                } else {
                    "File Folder".to_string()
                },
                description: "Select an item to view its description.".to_string(),
                selected_size_bytes: None,
            };
            self.status_text = format!("{} object(s)", self.entries.len());
        }
    }
}

fn normalize_win2k_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("My Computer") {
        return "My Computer".to_string();
    }
    let replaced = trimmed.replace('/', "\\");
    if replaced.eq_ignore_ascii_case("C:") || replaced.eq_ignore_ascii_case("C:\\") {
        return "C:\\".to_string();
    }
    replaced.trim_end_matches('\\').to_string()
}

fn parent_win2k_path(path: &str) -> String {
    if path == "My Computer" || path.eq_ignore_ascii_case("C:\\") {
        return "My Computer".to_string();
    }
    match path.rfind('\\') {
        Some(idx) if idx <= 2 => "C:\\".to_string(),
        Some(idx) => path[..idx].to_string(),
        None => "My Computer".to_string(),
    }
}

fn win2k_directory_entries(path: &str) -> Vec<Win2kFileEntry> {
    if path.eq_ignore_ascii_case("My Computer") {
        // Authentic My Computer: Local Disk (C:) only (ZERO fake D: drive).
        return vec![Win2kFileEntry {
            name: "Local Disk (C:)".to_string(),
            full_path: "C:\\".to_string(),
            type_desc: "Local Disk".to_string(),
            modified: String::new(),
            size_bytes: 21_474_836_480,
            is_folder: true,
            is_drive: true,
        }];
    }
    if path.eq_ignore_ascii_case("C:\\") {
        return vec![
            Win2kFileEntry {
                name: "Documents and Settings".to_string(),
                full_path: "C:\\Documents and Settings".to_string(),
                type_desc: "File Folder".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 0,
                is_folder: true,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "Program Files".to_string(),
                full_path: "C:\\Program Files".to_string(),
                type_desc: "File Folder".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 0,
                is_folder: true,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "WINNT".to_string(),
                full_path: "C:\\WINNT".to_string(),
                type_desc: "File Folder".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 0,
                is_folder: true,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "boot.ini".to_string(),
                full_path: "C:\\boot.ini".to_string(),
                type_desc: "Configuration Settings".to_string(),
                modified: "2000-02-17 12:05".to_string(),
                size_bytes: 211,
                is_folder: false,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "ntldr".to_string(),
                full_path: "C:\\ntldr".to_string(),
                type_desc: "File".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 214_416,
                is_folder: false,
                is_drive: false,
            },
        ];
    }
    if path.eq_ignore_ascii_case("C:\\WINNT") {
        return vec![
            Win2kFileEntry {
                name: "system32".to_string(),
                full_path: "C:\\WINNT\\system32".to_string(),
                type_desc: "File Folder".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 0,
                is_folder: true,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "explorer.exe".to_string(),
                full_path: "C:\\WINNT\\explorer.exe".to_string(),
                type_desc: "Application".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 242_960,
                is_folder: false,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "notepad.exe".to_string(),
                full_path: "C:\\WINNT\\notepad.exe".to_string(),
                type_desc: "Application".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 50_960,
                is_folder: false,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "win.ini".to_string(),
                full_path: "C:\\WINNT\\win.ini".to_string(),
                type_desc: "Configuration Settings".to_string(),
                modified: "2000-02-17 12:01".to_string(),
                size_bytes: 428,
                is_folder: false,
                is_drive: false,
            },
        ];
    }
    if path.eq_ignore_ascii_case("C:\\WINNT\\system32") {
        return vec![
            Win2kFileEntry {
                name: "calc.exe".to_string(),
                full_path: "C:\\WINNT\\system32\\calc.exe".to_string(),
                type_desc: "Application".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 94_480,
                is_folder: false,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "cmd.exe".to_string(),
                full_path: "C:\\WINNT\\system32\\cmd.exe".to_string(),
                type_desc: "Application".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 236_304,
                is_folder: false,
                is_drive: false,
            },
            Win2kFileEntry {
                name: "taskmgr.exe".to_string(),
                full_path: "C:\\WINNT\\system32\\taskmgr.exe".to_string(),
                type_desc: "Application".to_string(),
                modified: "2000-02-17 12:00".to_string(),
                size_bytes: 82_192,
                is_folder: false,
                is_drive: false,
            },
        ];
    }
    vec![Win2kFileEntry {
        name: "readme.txt".to_string(),
        full_path: format!("{path}\\readme.txt"),
        type_desc: "Text Document".to_string(),
        modified: "2000-02-17 12:00".to_string(),
        size_bytes: 512,
        is_folder: false,
        is_drive: false,
    }]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authentic_win2k_chrome_metrics_and_no_fake_d_drive() {
        let exp = Win2kExplorer::new();
        let m = exp.metrics();
        assert!(m.has_webview_panel);
        assert!(!m.has_ribbon);
        assert!(!m.has_tabs);
        assert_eq!(m.chrome_face_rgb, 0xD4D0_C8);
        assert_eq!(WIN2K_MENU_BAR, &["File", "Edit", "View", "Favorites", "Tools", "Help"]);
        assert_eq!(
            WIN2K_TOOLBAR_BUTTONS,
            &["Back", "Forward", "Up", "Search", "Folders", "History", "Views"]
        );

        // My Computer contains Local Disk (C:) only and zero fake D: drive.
        assert_eq!(exp.current_path, "My Computer");
        assert_eq!(exp.entries.len(), 1);
        assert_eq!(exp.entries[0].name, "Local Disk (C:)");
        assert!(exp.entries.iter().all(|e| !e.name.contains("D:")));
    }

    #[test]
    fn navigation_history_address_go_and_webview_description() {
        let mut exp = Win2kExplorer::new();
        assert!(!exp.can_go_back());
        assert!(!exp.can_go_forward());
        assert!(!exp.can_go_up());

        // Double-click Local Disk (C:).
        assert!(exp.open_entry(0));
        assert_eq!(exp.current_path, "C:\\");
        assert!(exp.can_go_back());
        assert!(exp.can_go_up());

        // Address bar Go navigates to C:\WINNT\system32.
        exp.address_input = "C:\\WINNT\\system32".to_string();
        assert!(exp.submit_address_go());
        assert_eq!(exp.current_path, "C:\\WINNT\\system32");
        assert!(exp.entries.iter().any(|e| e.name == "cmd.exe"));

        // Selecting an item updates the Win2K left WebView info panel.
        assert!(exp.select_entry(0));
        assert_eq!(exp.webview.heading, exp.entries[0].name);
        assert!(exp.webview.selected_size_bytes.is_some());

        // Up goes to C:\WINNT; Back returns to system32; Forward returns to WINNT.
        assert!(exp.click_toolbar(Win2kToolbarButton::Up));
        assert_eq!(exp.current_path, "C:\\WINNT");
        assert!(exp.click_toolbar(Win2kToolbarButton::Back));
        assert_eq!(exp.current_path, "C:\\WINNT\\system32");
        assert!(exp.click_toolbar(Win2kToolbarButton::Forward));
        assert_eq!(exp.current_path, "C:\\WINNT");
        assert!(exp.history_entries().len() >= 3);
    }

    #[test]
    fn toolbar_left_bar_toggles_views_sort_and_column_resize() {
        let mut exp = Win2kExplorer::new();
        assert_eq!(exp.left_bar, Win2kLeftBarMode::WebView);

        assert!(exp.click_toolbar(Win2kToolbarButton::Folders));
        assert_eq!(exp.left_bar, Win2kLeftBarMode::Folders);
        assert!(exp.click_toolbar(Win2kToolbarButton::Folders));
        assert_eq!(exp.left_bar, Win2kLeftBarMode::WebView);

        assert!(exp.click_toolbar(Win2kToolbarButton::Search));
        assert_eq!(exp.left_bar, Win2kLeftBarMode::Search);
        assert!(exp.click_toolbar(Win2kToolbarButton::History));
        assert_eq!(exp.left_bar, Win2kLeftBarMode::History);

        // Cycle Views: Details -> LargeIcons -> SmallIcons -> List -> Details.
        assert_eq!(exp.view_mode, Win2kViewMode::Details);
        assert!(exp.click_toolbar(Win2kToolbarButton::Views));
        assert_eq!(exp.view_mode, Win2kViewMode::LargeIcons);
        assert!(exp.click_toolbar(Win2kToolbarButton::Views));
        assert_eq!(exp.view_mode, Win2kViewMode::SmallIcons);
        assert!(exp.click_toolbar(Win2kToolbarButton::Views));
        assert_eq!(exp.view_mode, Win2kViewMode::List);
        assert!(exp.click_toolbar(Win2kToolbarButton::Views));
        assert_eq!(exp.view_mode, Win2kViewMode::Details);

        // Sort by Size descending inside C:\WINNT keeps folder first, then largest file first.
        exp.navigate_to("C:\\WINNT");
        exp.sort_by(Win2kSortColumn::Size); // asc
        exp.sort_by(Win2kSortColumn::Size); // desc
        assert!(exp.entries[0].is_folder);
        assert_eq!(exp.entries[1].name, "explorer.exe");

        // Column resize clamps to [WIN2K_MIN_COL_WIDTH, WIN2K_MAX_COL_WIDTH].
        assert!(exp.resize_column(0, 12));
        assert_eq!(exp.column_widths[0], WIN2K_MIN_COL_WIDTH);
        assert!(exp.resize_column(0, 999));
        assert_eq!(exp.column_widths[0], WIN2K_MAX_COL_WIDTH);
        assert!(!exp.resize_column(9, 100));
    }
}
