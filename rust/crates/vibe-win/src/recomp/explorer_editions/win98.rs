//! Windows 98 / 98 SE / Windows ME `explorer.exe` / `shdocvw.dll` / `webvw.dll`
//! shell folder browser port.
//!
//! Direct 1:1 Rust port of `c_ref/explorer_win98.c` modeling:
//! - Classic 3D rebar chrome: Menu bar, Standard Buttons toolbar, Address bar
//!   with `Go`, and Links bar.
//! - Active Desktop WebView left info panel (`View -> as Web Page`) with the
//!   Win98 cloud/blue gradient header strip and live folder/file/drive metadata.
//! - Authentic `My Computer` namespace (`Local Disk (C:)`, `3 1/2 Floppy (A:)`,
//!   `Control Panel`, `Printers`, `Dial-Up Networking`) with zero fake `D:` drive.
//! - `Details`, `List`, `LargeIcons`, and `SmallIcons` view modes, column
//!   sorting (directories first, asc/desc toggle), and column resizing.
//! - Classic 3D sunken status bar with object counts, selection bytes, and
//!   `My Computer` zone indicator.

#![forbid(unsafe_code)]

use std::cmp::Ordering;

pub const EXPLORER_WIN98_MENUBAR_HEIGHT_PX: i32 = 19;
pub const EXPLORER_WIN98_TOOLBAR_HEIGHT_PX: i32 = 38;
pub const EXPLORER_WIN98_ADDRESSBAR_HEIGHT_PX: i32 = 24;
pub const EXPLORER_WIN98_LINKSBAR_HEIGHT_PX: i32 = 22;
pub const EXPLORER_WIN98_STATUSBAR_HEIGHT_PX: i32 = 20;
pub const EXPLORER_WIN98_WEBVIEW_WIDTH_PX: i32 = 200;
pub const EXPLORER_WIN98_MIN_COLUMN_WIDTH_PX: i32 = 40;
pub const EXPLORER_WIN98_COLUMN_COUNT: usize = 4;

/// Win98 Active Desktop WebView & 3D chrome palette in `0xAABBGGRR` format.
pub const EXPLORER_WIN98_FACE_3D_BGRA: u32 = 0xFFC0_C0C0; // #C0C0C0
pub const EXPLORER_WIN98_CLOUD_STRIP_LEFT_BGRA: u32 = 0xFF80_0000; // #000080
pub const EXPLORER_WIN98_CLOUD_STRIP_RIGHT_BGRA: u32 = 0xFFD0_8410; // #1084D0
pub const EXPLORER_WIN98_WEBVIEW_BG_BGRA: u32 = 0xFFFF_FFFF; // #FFFFFF
pub const EXPLORER_WIN98_LIST_BG_BGRA: u32 = 0xFFFF_FFFF; // #FFFFFF
pub const EXPLORER_WIN98_HIGHLIGHT_BGRA: u32 = 0xFF80_0000; // #000080

pub const EXPLORER_WIN98_MENU_ITEMS: &[&str] = &["File", "Edit", "View", "Go", "Favorites", "Help"];
pub const EXPLORER_WIN98SE_ME_MENU_ITEMS: &[&str] =
    &["File", "Edit", "View", "Favorites", "Tools", "Help"];

pub const EXPLORER_WIN98_STANDARD_BUTTONS: &[&str] = &[
    "Back",
    "Forward",
    "Up",
    "Cut",
    "Copy",
    "Paste",
    "Undo",
    "Delete",
    "Properties",
    "Views",
];

pub const EXPLORER_WIN98_LINKS_ITEMS: &[&str] = &[
    "Best of the Web",
    "Channel Guide",
    "Customize Links",
    "Internet Explorer News",
    "Windows",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExplorerWin98Variant {
    Win98,
    Win98Se,
    WinMe,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExplorerWin98ViewMode {
    LargeIcons,
    SmallIcons,
    List,
    Details,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExplorerWin98SortColumn {
    Name,
    Size,
    Type,
    Modified,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ExplorerWin98ItemKind {
    Drive,
    Folder,
    SystemFolder,
    File,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExplorerWin98ChromeMetrics {
    pub menubar_height: i32,
    pub toolbar_height: i32,
    pub addressbar_height: i32,
    pub linksbar_height: i32,
    pub statusbar_height: i32,
    pub webview_width: i32,
    pub show_standard_buttons: bool,
    pub show_address_bar: bool,
    pub show_links_bar: bool,
    pub webview_as_web_page: bool,
    pub face_3d_bgra: u32,
    pub cloud_strip_left_bgra: u32,
    pub cloud_strip_right_bgra: u32,
    pub webview_bg_bgra: u32,
}

impl Default for ExplorerWin98ChromeMetrics {
    fn default() -> Self {
        explorer_win98_default_metrics()
    }
}

pub const fn explorer_win98_default_metrics() -> ExplorerWin98ChromeMetrics {
    ExplorerWin98ChromeMetrics {
        menubar_height: EXPLORER_WIN98_MENUBAR_HEIGHT_PX,
        toolbar_height: EXPLORER_WIN98_TOOLBAR_HEIGHT_PX,
        addressbar_height: EXPLORER_WIN98_ADDRESSBAR_HEIGHT_PX,
        linksbar_height: EXPLORER_WIN98_LINKSBAR_HEIGHT_PX,
        statusbar_height: EXPLORER_WIN98_STATUSBAR_HEIGHT_PX,
        webview_width: EXPLORER_WIN98_WEBVIEW_WIDTH_PX,
        show_standard_buttons: true,
        show_address_bar: true,
        show_links_bar: true,
        webview_as_web_page: true,
        face_3d_bgra: EXPLORER_WIN98_FACE_3D_BGRA,
        cloud_strip_left_bgra: EXPLORER_WIN98_CLOUD_STRIP_LEFT_BGRA,
        cloud_strip_right_bgra: EXPLORER_WIN98_CLOUD_STRIP_RIGHT_BGRA,
        webview_bg_bgra: EXPLORER_WIN98_WEBVIEW_BG_BGRA,
    }
}

pub const fn explorer_win98_top_chrome_height(m: &ExplorerWin98ChromeMetrics) -> i32 {
    let mut h = m.menubar_height;
    if m.show_standard_buttons {
        h += m.toolbar_height;
    }
    if m.show_address_bar {
        h += m.addressbar_height;
    }
    if m.show_links_bar {
        h += m.linksbar_height;
    }
    h
}

pub const fn explorer_win98_listview_width(
    m: &ExplorerWin98ChromeMetrics,
    client_width: i32,
) -> i32 {
    let left = if m.webview_as_web_page {
        m.webview_width
    } else {
        0
    };
    let rem = client_width - left;
    if rem > 0 { rem } else { 0 }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerWin98Column {
    pub id: ExplorerWin98SortColumn,
    pub label: &'static str,
    pub width_px: i32,
    pub min_width_px: i32,
}

impl ExplorerWin98Column {
    pub fn resize(&mut self, requested_width: i32) -> i32 {
        let min_w = if self.min_width_px > 0 {
            self.min_width_px
        } else {
            EXPLORER_WIN98_MIN_COLUMN_WIDTH_PX
        };
        self.width_px = requested_width.max(min_w);
        self.width_px
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerWin98Entry {
    pub id: u32,
    pub name: String,
    pub kind: ExplorerWin98ItemKind,
    pub type_label: String,
    pub size_bytes: u64,
    pub modified_unix: u64,
    pub total_capacity_bytes: Option<u64>,
    pub free_space_bytes: Option<u64>,
    pub selected: bool,
}

impl ExplorerWin98Entry {
    pub fn drive(
        id: u32,
        name: &str,
        type_label: &str,
        total_capacity_bytes: u64,
        free_space_bytes: u64,
    ) -> Self {
        Self {
            id,
            name: name.to_string(),
            kind: ExplorerWin98ItemKind::Drive,
            type_label: type_label.to_string(),
            size_bytes: 0,
            modified_unix: 0,
            total_capacity_bytes: Some(total_capacity_bytes),
            free_space_bytes: Some(free_space_bytes),
            selected: false,
        }
    }

    pub fn folder(id: u32, name: &str, modified_unix: u64) -> Self {
        Self {
            id,
            name: name.to_string(),
            kind: ExplorerWin98ItemKind::Folder,
            type_label: "File Folder".to_string(),
            size_bytes: 0,
            modified_unix,
            total_capacity_bytes: None,
            free_space_bytes: None,
            selected: false,
        }
    }

    pub fn system_folder(id: u32, name: &str) -> Self {
        Self {
            id,
            name: name.to_string(),
            kind: ExplorerWin98ItemKind::SystemFolder,
            type_label: "System Folder".to_string(),
            size_bytes: 0,
            modified_unix: 0,
            total_capacity_bytes: None,
            free_space_bytes: None,
            selected: false,
        }
    }

    pub fn file(
        id: u32,
        name: &str,
        type_label: &str,
        size_bytes: u64,
        modified_unix: u64,
    ) -> Self {
        Self {
            id,
            name: name.to_string(),
            kind: ExplorerWin98ItemKind::File,
            type_label: type_label.to_string(),
            size_bytes,
            modified_unix,
            total_capacity_bytes: None,
            free_space_bytes: None,
            selected: false,
        }
    }

    #[inline]
    pub const fn is_container(&self) -> bool {
        !matches!(self.kind, ExplorerWin98ItemKind::File)
    }
}

/// Active Desktop WebView left info panel snapshot (`View -> as Web Page`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerWin98WebViewInfo {
    pub visible: bool,
    pub cloud_strip_left_bgra: u32,
    pub cloud_strip_right_bgra: u32,
    pub heading: String,
    pub subheading: String,
    pub description: String,
    pub capacity_summary: Option<String>,
}

/// Classic 3D sunken status bar state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerWin98StatusBar {
    pub total_objects: u32,
    pub selected_objects: u32,
    pub selected_bytes: u64,
    pub free_space_bytes: u64,
    pub zone_label: &'static str,
}

impl ExplorerWin98StatusBar {
    pub fn primary_text(&self) -> String {
        if self.selected_objects > 0 {
            format!("{} object(s) selected", self.selected_objects)
        } else {
            format!("{} object(s)", self.total_objects)
        }
    }
}

#[derive(Clone, Debug)]
pub struct ExplorerWin98Shell {
    variant: ExplorerWin98Variant,
    metrics: ExplorerWin98ChromeMetrics,
    view_mode: ExplorerWin98ViewMode,
    current_path: String,
    address_text: String,
    history: Vec<String>,
    history_index: usize,
    columns: [ExplorerWin98Column; EXPLORER_WIN98_COLUMN_COUNT],
    sort_column: ExplorerWin98SortColumn,
    sort_ascending: bool,
    entries: Vec<ExplorerWin98Entry>,
    free_space_c_bytes: u64,
}

impl ExplorerWin98Shell {
    pub fn new() -> Self {
        Self::with_variant(ExplorerWin98Variant::Win98)
    }

    pub fn with_variant(variant: ExplorerWin98Variant) -> Self {
        let initial_path = "My Computer".to_string();
        let mut shell = Self {
            variant,
            metrics: explorer_win98_default_metrics(),
            view_mode: ExplorerWin98ViewMode::LargeIcons,
            current_path: initial_path.clone(),
            address_text: initial_path.clone(),
            history: vec![initial_path],
            history_index: 0,
            columns: [
                ExplorerWin98Column {
                    id: ExplorerWin98SortColumn::Name,
                    label: "Name",
                    width_px: 180,
                    min_width_px: EXPLORER_WIN98_MIN_COLUMN_WIDTH_PX,
                },
                ExplorerWin98Column {
                    id: ExplorerWin98SortColumn::Size,
                    label: "Size",
                    width_px: 80,
                    min_width_px: EXPLORER_WIN98_MIN_COLUMN_WIDTH_PX,
                },
                ExplorerWin98Column {
                    id: ExplorerWin98SortColumn::Type,
                    label: "Type",
                    width_px: 140,
                    min_width_px: EXPLORER_WIN98_MIN_COLUMN_WIDTH_PX,
                },
                ExplorerWin98Column {
                    id: ExplorerWin98SortColumn::Modified,
                    label: "Modified",
                    width_px: 120,
                    min_width_px: EXPLORER_WIN98_MIN_COLUMN_WIDTH_PX,
                },
            ],
            sort_column: ExplorerWin98SortColumn::Name,
            sort_ascending: true,
            entries: Vec::new(),
            free_space_c_bytes: 1_536_000_000,
        };
        shell.entries = Self::builtin_entries_for_path(&shell.current_path, shell.free_space_c_bytes);
        shell
    }

    #[inline]
    pub const fn variant(&self) -> ExplorerWin98Variant {
        self.variant
    }

    #[inline]
    pub const fn metrics(&self) -> &ExplorerWin98ChromeMetrics {
        &self.metrics
    }

    pub fn menu_bar_items(&self) -> &'static [&'static str] {
        match self.variant {
            ExplorerWin98Variant::Win98 => EXPLORER_WIN98_MENU_ITEMS,
            ExplorerWin98Variant::Win98Se | ExplorerWin98Variant::WinMe => {
                EXPLORER_WIN98SE_ME_MENU_ITEMS
            }
        }
    }

    pub fn standard_toolbar_buttons(&self) -> &'static [&'static str] {
        EXPLORER_WIN98_STANDARD_BUTTONS
    }

    pub fn links_bar_items(&self) -> &'static [&'static str] {
        EXPLORER_WIN98_LINKS_ITEMS
    }

    #[inline]
    pub const fn top_chrome_height(&self) -> i32 {
        explorer_win98_top_chrome_height(&self.metrics)
    }

    #[inline]
    pub const fn listview_width(&self, client_width: i32) -> i32 {
        explorer_win98_listview_width(&self.metrics, client_width)
    }

    pub fn set_webview_as_web_page(&mut self, enabled: bool) {
        self.metrics.webview_as_web_page = enabled;
    }

    pub fn set_show_links_bar(&mut self, enabled: bool) {
        self.metrics.show_links_bar = enabled;
    }

    #[inline]
    pub const fn view_mode(&self) -> ExplorerWin98ViewMode {
        self.view_mode
    }

    pub fn set_view_mode(&mut self, mode: ExplorerWin98ViewMode) {
        self.view_mode = mode;
    }

    pub fn current_path(&self) -> &str {
        &self.current_path
    }

    pub fn address_text(&self) -> &str {
        &self.address_text
    }

    pub fn entries(&self) -> &[ExplorerWin98Entry] {
        &self.entries
    }

    pub fn columns(&self) -> &[ExplorerWin98Column; EXPLORER_WIN98_COLUMN_COUNT] {
        &self.columns
    }

    pub fn sort_state(&self) -> (ExplorerWin98SortColumn, bool) {
        (self.sort_column, self.sort_ascending)
    }

    pub fn resize_column(&mut self, column: ExplorerWin98SortColumn, requested_width: i32) -> i32 {
        let idx = match column {
            ExplorerWin98SortColumn::Name => 0,
            ExplorerWin98SortColumn::Size => 1,
            ExplorerWin98SortColumn::Type => 2,
            ExplorerWin98SortColumn::Modified => 3,
        };
        self.columns[idx].resize(requested_width)
    }

    /// Sorts entries by `column`. Clicking the active sort column toggles
    /// ascending/descending order; containers always precede files.
    pub fn sort_by(&mut self, column: ExplorerWin98SortColumn) {
        if self.sort_column == column {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = column;
            self.sort_ascending = true;
        }
        self.apply_sort();
    }

    fn apply_sort(&mut self) {
        let col = self.sort_column;
        let asc = self.sort_ascending;
        self.entries.sort_by(|a, b| {
            let group_cmp = b.is_container().cmp(&a.is_container());
            if group_cmp != Ordering::Equal {
                return group_cmp;
            }
            let raw = match col {
                ExplorerWin98SortColumn::Name => {
                    a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase())
                }
                ExplorerWin98SortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
                ExplorerWin98SortColumn::Type => a
                    .type_label
                    .to_ascii_lowercase()
                    .cmp(&b.type_label.to_ascii_lowercase()),
                ExplorerWin98SortColumn::Modified => a.modified_unix.cmp(&b.modified_unix),
            };
            let ordered = if asc { raw } else { raw.reverse() };
            ordered.then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
    }

    pub fn select_entry(&mut self, id: u32, multi_select: bool) -> bool {
        let mut found = false;
        for entry in &mut self.entries {
            if entry.id == id {
                entry.selected = true;
                found = true;
            } else if !multi_select {
                entry.selected = false;
            }
        }
        found
    }

    pub fn clear_selection(&mut self) {
        for entry in &mut self.entries {
            entry.selected = false;
        }
    }

    #[inline]
    pub fn can_go_back(&self) -> bool {
        self.history_index > 0
    }

    #[inline]
    pub fn can_go_forward(&self) -> bool {
        self.history_index + 1 < self.history.len()
    }

    pub fn can_go_up(&self) -> bool {
        !self.current_path.eq_ignore_ascii_case("My Computer")
    }

    pub fn navigate(&mut self, path: &str) {
        let normalized = Self::normalize_path(path);
        if self.history_index + 1 < self.history.len() {
            self.history.truncate(self.history_index + 1);
        }
        if self.history.last().map(String::as_str) != Some(normalized.as_str()) {
            self.history.push(normalized.clone());
            self.history_index = self.history.len() - 1;
        }
        self.load_path(normalized);
    }

    pub fn submit_address_bar(&mut self, text: &str) {
        self.navigate(text);
    }

    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_index -= 1;
        let target = self.history[self.history_index].clone();
        self.load_path(target);
        true
    }

    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_index += 1;
        let target = self.history[self.history_index].clone();
        self.load_path(target);
        true
    }

    pub fn go_up(&mut self) -> bool {
        if !self.can_go_up() {
            return false;
        }
        let parent = if self.current_path.eq_ignore_ascii_case("C:\\") {
            "My Computer".to_string()
        } else if let Some(pos) = self.current_path.rfind('\\') {
            if pos <= 2 {
                "C:\\".to_string()
            } else {
                self.current_path[..pos].to_string()
            }
        } else {
            "My Computer".to_string()
        };
        self.navigate(&parent);
        true
    }

    fn load_path(&mut self, path: String) {
        self.current_path = path.clone();
        self.address_text = path;
        self.entries =
            Self::builtin_entries_for_path(&self.current_path, self.free_space_c_bytes);
        self.apply_sort();
    }

    fn normalize_path(raw: &str) -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("My Computer") {
            return "My Computer".to_string();
        }
        if trimmed.eq_ignore_ascii_case("C:") || trimmed.eq_ignore_ascii_case("C:\\") {
            return "C:\\".to_string();
        }
        trimmed.trim_end_matches('\\').to_string()
    }

    /// Authentic Win98 / ME namespace entries. Strictly zero fake `D:` drive.
    fn builtin_entries_for_path(path: &str, free_c: u64) -> Vec<ExplorerWin98Entry> {
        if path.eq_ignore_ascii_case("My Computer") {
            vec![
                ExplorerWin98Entry::drive(1, "3 1/2 Floppy (A:)", "3 1/2-Inch Floppy Disk", 1_457_664, 1_457_664),
                ExplorerWin98Entry::drive(2, "Local Disk (C:)", "Local Disk", 2_147_483_648, free_c),
                ExplorerWin98Entry::system_folder(3, "Control Panel"),
                ExplorerWin98Entry::system_folder(4, "Printers"),
                ExplorerWin98Entry::system_folder(5, "Dial-Up Networking"),
            ]
        } else if path.eq_ignore_ascii_case("C:\\") {
            vec![
                ExplorerWin98Entry::folder(10, "WINDOWS", 895_000_000),
                ExplorerWin98Entry::folder(11, "Program Files", 895_000_100),
                ExplorerWin98Entry::folder(12, "My Documents", 895_000_200),
                ExplorerWin98Entry::file(13, "AUTOEXEC.BAT", "MS-DOS Batch File", 256, 895_000_010),
                ExplorerWin98Entry::file(14, "CONFIG.SYS", "System file", 128, 895_000_005),
                ExplorerWin98Entry::file(15, "COMMAND.COM", "MS-DOS Application", 93_890, 894_999_900),
            ]
        } else if path.eq_ignore_ascii_case("C:\\WINDOWS") {
            vec![
                ExplorerWin98Entry::folder(20, "SYSTEM", 895_000_000),
                ExplorerWin98Entry::file(21, "EXPLORER.EXE", "Application", 180_224, 895_000_000),
                ExplorerWin98Entry::file(22, "NOTEPAD.EXE", "Application", 52_224, 895_000_000),
                ExplorerWin98Entry::file(23, "CALC.EXE", "Application", 94_208, 895_000_000),
                ExplorerWin98Entry::file(24, "WIN.INI", "Configuration Settings", 4_096, 895_000_050),
            ]
        } else {
            Vec::new()
        }
    }

    /// Computes the Active Desktop WebView left info panel snapshot.
    pub fn webview_info(&self) -> ExplorerWin98WebViewInfo {
        let selected: Vec<&ExplorerWin98Entry> =
            self.entries.iter().filter(|e| e.selected).collect();
        let (heading, subheading, description, capacity_summary) = match selected.as_slice() {
            [] => (
                self.current_path.clone(),
                "System Folder".to_string(),
                "Select an item to view its description.".to_string(),
                None,
            ),
            [item] => {
                let cap = match (item.total_capacity_bytes, item.free_space_bytes) {
                    (Some(total), Some(free)) => {
                        let used = total.saturating_sub(free);
                        Some(format!("Used: {} bytes, Free: {} bytes", used, free))
                    }
                    _ => None,
                };
                let desc = if item.kind == ExplorerWin98ItemKind::File {
                    format!("Size: {} bytes", item.size_bytes)
                } else {
                    format!("Type: {}", item.type_label)
                };
                (item.name.clone(), item.type_label.clone(), desc, cap)
            }
            many => (
                format!("{} items selected", many.len()),
                "Multiple Selection".to_string(),
                "Select a single item to view its properties.".to_string(),
                None,
            ),
        };

        ExplorerWin98WebViewInfo {
            visible: self.metrics.webview_as_web_page,
            cloud_strip_left_bgra: self.metrics.cloud_strip_left_bgra,
            cloud_strip_right_bgra: self.metrics.cloud_strip_right_bgra,
            heading,
            subheading,
            description,
            capacity_summary,
        }
    }

    /// Computes classic Win98 3D sunken status bar counts and byte totals.
    pub fn status_bar(&self) -> ExplorerWin98StatusBar {
        let mut selected_objects = 0u32;
        let mut selected_bytes = 0u64;
        for e in &self.entries {
            if e.selected {
                selected_objects += 1;
                if e.kind == ExplorerWin98ItemKind::File {
                    selected_bytes += e.size_bytes;
                }
            }
        }
        ExplorerWin98StatusBar {
            total_objects: self.entries.len() as u32,
            selected_objects,
            selected_bytes,
            free_space_bytes: self.free_space_c_bytes,
            zone_label: "My Computer",
        }
    }
}

impl Default for ExplorerWin98Shell {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win98_chrome_metrics_and_bands_match_authentic_layout() {
        let mut shell = ExplorerWin98Shell::new();
        assert_eq!(shell.menu_bar_items(), EXPLORER_WIN98_MENU_ITEMS);
        assert_eq!(shell.standard_toolbar_buttons(), EXPLORER_WIN98_STANDARD_BUTTONS);
        assert_eq!(shell.links_bar_items(), EXPLORER_WIN98_LINKS_ITEMS);
        // 19 + 38 + 24 + 22 = 103px total rebar height.
        assert_eq!(shell.top_chrome_height(), 103);
        assert_eq!(shell.listview_width(640), 440);

        // Disabling View -> as Web Page gives full width to ListView.
        shell.set_webview_as_web_page(false);
        assert_eq!(shell.listview_width(640), 640);
        assert!(!shell.webview_info().visible);

        // Win98 SE / ME replaces Go with Tools in the menu bar.
        let shell_me = ExplorerWin98Shell::with_variant(ExplorerWin98Variant::WinMe);
        assert_eq!(shell_me.menu_bar_items(), EXPLORER_WIN98SE_ME_MENU_ITEMS);
    }

    #[test]
    fn my_computer_has_local_disk_c_and_zero_fake_d_drive() {
        let shell = ExplorerWin98Shell::new();
        assert_eq!(shell.current_path(), "My Computer");
        assert!(shell.entries().iter().any(|e| e.name == "Local Disk (C:)"));
        assert!(
            !shell
                .entries()
                .iter()
                .any(|e| e.name.contains("(D:)") || e.name.starts_with("D:")),
            "My Computer must never contain a fake D: drive"
        );
    }

    #[test]
    fn webview_panel_displays_cloud_strip_and_drive_capacity() {
        let mut shell = ExplorerWin98Shell::new();
        let initial = shell.webview_info();
        assert!(initial.visible);
        assert_eq!(initial.cloud_strip_left_bgra, EXPLORER_WIN98_CLOUD_STRIP_LEFT_BGRA);
        assert_eq!(initial.cloud_strip_right_bgra, EXPLORER_WIN98_CLOUD_STRIP_RIGHT_BGRA);
        assert_eq!(initial.heading, "My Computer");

        assert!(shell.select_entry(2, false)); // Local Disk (C:)
        let info = shell.webview_info();
        assert_eq!(info.heading, "Local Disk (C:)");
        assert!(info.capacity_summary.is_some());
    }

    #[test]
    fn navigation_history_address_bar_and_up_button() {
        let mut shell = ExplorerWin98Shell::new();
        assert!(!shell.can_go_back());
        assert!(!shell.can_go_forward());
        assert!(!shell.can_go_up());

        shell.submit_address_bar("C:\\");
        assert_eq!(shell.current_path(), "C:\\");
        assert!(shell.can_go_back());
        assert!(shell.can_go_up());

        shell.navigate("C:\\WINDOWS");
        assert_eq!(shell.current_path(), "C:\\WINDOWS");
        assert!(shell.entries().iter().any(|e| e.name == "EXPLORER.EXE"));

        assert!(shell.go_up());
        assert_eq!(shell.current_path(), "C:\\");

        assert!(shell.go_back());
        assert_eq!(shell.current_path(), "C:\\WINDOWS");

        assert!(shell.go_forward());
        assert_eq!(shell.current_path(), "C:\\");
    }

    #[test]
    fn details_view_column_sort_and_resize_and_status_bar() {
        let mut shell = ExplorerWin98Shell::new();
        shell.set_view_mode(ExplorerWin98ViewMode::Details);
        assert_eq!(shell.view_mode(), ExplorerWin98ViewMode::Details);

        shell.navigate("C:\\");
        // Default sort is Name ascending, folders first.
        assert_eq!(shell.entries()[0].name, "My Documents");
        assert_eq!(shell.entries()[1].name, "Program Files");
        assert_eq!(shell.entries()[2].name, "WINDOWS");

        // Sort by Size ascending: folders stay first, files sorted by size (128, 256, 93890).
        shell.sort_by(ExplorerWin98SortColumn::Size);
        let files: Vec<&str> = shell
            .entries()
            .iter()
            .filter(|e| e.kind == ExplorerWin98ItemKind::File)
            .map(|e| e.name.as_str())
            .collect();
        assert_eq!(files, vec!["CONFIG.SYS", "AUTOEXEC.BAT", "COMMAND.COM"]);

        // Toggle Size descending.
        shell.sort_by(ExplorerWin98SortColumn::Size);
        let files_desc: Vec<&str> = shell
            .entries()
            .iter()
            .filter(|e| e.kind == ExplorerWin98ItemKind::File)
            .map(|e| e.name.as_str())
            .collect();
        assert_eq!(files_desc, vec!["COMMAND.COM", "AUTOEXEC.BAT", "CONFIG.SYS"]);

        // Column resize clamps at min width 40px.
        assert_eq!(shell.resize_column(ExplorerWin98SortColumn::Name, 12), 40);
        assert_eq!(shell.resize_column(ExplorerWin98SortColumn::Name, 240), 240);
        assert_eq!(shell.columns()[0].width_px, 240);

        // Sunken status bar reports counts and selected file bytes.
        let sb_idle = shell.status_bar();
        assert_eq!(sb_idle.total_objects, 6);
        assert_eq!(sb_idle.selected_objects, 0);
        assert_eq!(sb_idle.primary_text(), "6 object(s)");
        assert_eq!(sb_idle.zone_label, "My Computer");

        assert!(shell.select_entry(13, false)); // AUTOEXEC.BAT (256 bytes)
        assert!(shell.select_entry(14, true)); // CONFIG.SYS (128 bytes)
        let sb_sel = shell.status_bar();
        assert_eq!(sb_sel.selected_objects, 2);
        assert_eq!(sb_sel.selected_bytes, 384);
        assert_eq!(sb_sel.primary_text(), "2 object(s) selected");
    }
}
