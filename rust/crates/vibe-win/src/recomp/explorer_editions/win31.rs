//! Exact 1:1 Rust port of `explorer_win31.c` (Windows 3.1 / 3.11 `WINFILE.EXE` File Manager).
//!
//! Models authentic Windows 3.1 / 3.11 File Manager (`WINFILE.EXE`):
//! - Menu bar: `File`, `Disk`, `Tree`, `View`, `Options`, `Window`, `Help`
//! - Drive Bar: `[A:]` and `[C:]` only (ZERO fake `D:` drive)
//! - MDI split directory tree + DOS 8.3 uppercase file list (`COMMAND.COM`, `WIN.INI`,
//!   `SYSTEM.INI`, `CALC.EXE`, `NOTEPAD.EXE`, `WRITE.EXE`, etc.)
//! - Sorting by Name, Type (extension), Size, or Date
//! - Classic two-part status bar (`Total N file(s)` and free/total KB on active drive)
//! - Zero modern WebView, Ribbon, Tabs, or Back/Forward browser chrome.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// 1:1 constants from explorer_win31.c
// ---------------------------------------------------------------------------

pub const WINFILE_EDITION_TAG: &str = "win31";
pub const WINFILE_APP_TITLE: &str = "File Manager";
pub const WINFILE_MENU_ITEMS: [&str; 7] = [
    "File", "Disk", "Tree", "View", "Options", "Window", "Help",
];
pub const WINFILE_DRIVE_COUNT: usize = 2; // [A:] and [C:] only, ZERO D:
pub const WINFILE_TITLEBAR_HEIGHT_PX: i32 = 19;
pub const WINFILE_MENUBAR_HEIGHT_PX: i32 = 18;
pub const WINFILE_DRIVEBAR_HEIGHT_PX: i32 = 24;
pub const WINFILE_STATUSBAR_HEIGHT_PX: i32 = 20;
pub const WINFILE_SPLITTER_WIDTH_PX: i32 = 4;
pub const WINFILE_MIN_PANE_WIDTH_PX: i32 = 80;
pub const WINFILE_ROW_HEIGHT_PX: i32 = 16;
pub const WINFILE_MAX_NAME_LEN: usize = 12; // DOS 8.3: 8 + '.' + 3

/// Classic Windows 3.1 File Manager RGBA8 colors (`0xRRGGBBAA`).
pub const WINFILE_ACTIVE_TITLE_RGBA: u32 = 0x0000_80FF; // #000080
pub const WINFILE_WINDOW_BG_RGBA: u32 = 0xFFFF_FFFF; // #FFFFFF
pub const WINFILE_BUTTON_FACE_RGBA: u32 = 0xC0C0_C0FF; // #C0C0C0
pub const WINFILE_SELECTION_BG_RGBA: u32 = 0x0000_80FF; // #000080
pub const WINFILE_SELECTION_TEXT_RGBA: u32 = 0xFFFF_FFFF; // #FFFFFF
pub const WINFILE_TEXT_RGBA: u32 = 0x0000_00FF; // #000000

/// DOS file attribute bits.
pub const DOS_ATTR_READONLY: u8 = 0x01;
pub const DOS_ATTR_HIDDEN: u8 = 0x02;
pub const DOS_ATTR_SYSTEM: u8 = 0x04;
pub const DOS_ATTR_DIRECTORY: u8 = 0x10;
pub const DOS_ATTR_ARCHIVE: u8 = 0x20;

// ---------------------------------------------------------------------------
// Core types matching explorer_win31.c
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31DriveType {
    Removable = 2, // [A:] Floppy
    Fixed = 3,     // [C:] Hard Disk
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31FileSortKey {
    Name = 0,
    Type = 1,
    Size = 2,
    Date = 3,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31ViewMode {
    NameOnly = 0,
    AllFileDetails = 1,
    PartialDetails = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win31PaneMode {
    TreeAndDirectory = 0,
    TreeOnly = 1,
    DirectoryOnly = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win31FileManagerMetrics {
    pub titlebar_height: i32,
    pub menubar_height: i32,
    pub drivebar_height: i32,
    pub statusbar_height: i32,
    pub splitter_width: i32,
    pub min_pane_width: i32,
    pub row_height: i32,
    pub has_webview_pane: bool,
    pub has_ribbon: bool,
    pub has_tabs: bool,
    pub has_back_forward_buttons: bool,
    pub enforce_dos_8_3_uppercase: bool,
}

impl Default for Win31FileManagerMetrics {
    fn default() -> Self {
        Self::authentic()
    }
}

impl Win31FileManagerMetrics {
    pub const fn authentic() -> Self {
        Self {
            titlebar_height: WINFILE_TITLEBAR_HEIGHT_PX,
            menubar_height: WINFILE_MENUBAR_HEIGHT_PX,
            drivebar_height: WINFILE_DRIVEBAR_HEIGHT_PX,
            statusbar_height: WINFILE_STATUSBAR_HEIGHT_PX,
            splitter_width: WINFILE_SPLITTER_WIDTH_PX,
            min_pane_width: WINFILE_MIN_PANE_WIDTH_PX,
            row_height: WINFILE_ROW_HEIGHT_PX,
            has_webview_pane: false,
            has_ribbon: false,
            has_tabs: false,
            has_back_forward_buttons: false,
            enforce_dos_8_3_uppercase: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win31DriveInfo {
    pub letter: char,
    pub drive_type: Win31DriveType,
    pub label: String,
    pub total_kb: u32,
    pub free_kb: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win31FileEntry {
    pub name: String,
    pub extension: String,
    pub size_bytes: u32,
    pub dos_date: u16,
    pub dos_time: u16,
    pub attributes: u8,
    pub is_directory: bool,
}

impl Win31FileEntry {
    pub fn file(
        name: &str,
        size_bytes: u32,
        year: u16,
        month: u16,
        day: u16,
        hour: u16,
        minute: u16,
        attributes: u8,
    ) -> Self {
        let upper = name.to_ascii_uppercase();
        let ext = upper
            .rsplit_once('.')
            .map(|(_, e)| e.to_string())
            .unwrap_or_default();
        Self {
            name: upper,
            extension: ext,
            size_bytes,
            dos_date: pack_dos_date(year, month, day),
            dos_time: pack_dos_time(hour, minute, 0),
            attributes,
            is_directory: false,
        }
    }

    pub fn dir(name: &str, year: u16, month: u16, day: u16, hour: u16, minute: u16) -> Self {
        Self {
            name: name.to_ascii_uppercase(),
            extension: String::new(),
            size_bytes: 0,
            dos_date: pack_dos_date(year, month, day),
            dos_time: pack_dos_time(hour, minute, 0),
            attributes: DOS_ATTR_DIRECTORY,
            is_directory: true,
        }
    }

    pub fn format_dos_date(&self) -> String {
        let year = 1980 + ((self.dos_date >> 9) & 0x7F);
        let month = (self.dos_date >> 5) & 0x0F;
        let day = self.dos_date & 0x1F;
        format!("{:02}/{:02}/{:02}", month, day, year % 100)
    }

    pub fn format_attributes(&self) -> String {
        let mut s = String::with_capacity(4);
        if self.attributes & DOS_ATTR_READONLY != 0 {
            s.push('r');
        }
        if self.attributes & DOS_ATTR_HIDDEN != 0 {
            s.push('h');
        }
        if self.attributes & DOS_ATTR_SYSTEM != 0 {
            s.push('s');
        }
        if self.attributes & DOS_ATTR_ARCHIVE != 0 {
            s.push('a');
        }
        s
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win31TreeNode {
    pub path: String,
    pub name: String,
    pub depth: usize,
    pub expanded: bool,
    pub has_children: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win31SplitLayout {
    pub total_width: i32,
    pub total_height: i32,
    pub tree_x: i32,
    pub tree_width: i32,
    pub splitter_x: i32,
    pub splitter_width: i32,
    pub list_x: i32,
    pub list_width: i32,
    pub content_y: i32,
    pub content_height: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win31StatusBar {
    pub left_text: String,
    pub right_text: String,
    pub total_files: usize,
    pub total_bytes: u64,
    pub selected_files: usize,
    pub selected_bytes: u64,
}

// ---------------------------------------------------------------------------
// ExplorerWin31 (WINFILE.EXE File Manager state machine)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct ExplorerWin31 {
    metrics: Win31FileManagerMetrics,
    drives: Vec<Win31DriveInfo>,
    active_drive: char,
    current_dir: String,
    directories: BTreeMap<String, Vec<Win31FileEntry>>,
    expanded_dirs: BTreeMap<String, bool>,
    sort_key: Win31FileSortKey,
    view_mode: Win31ViewMode,
    pane_mode: Win31PaneMode,
    splitter_x: i32,
    selected_names: Vec<String>,
    show_hidden_system: bool,
}

impl Default for ExplorerWin31 {
    fn default() -> Self {
        Self::new()
    }
}

impl ExplorerWin31 {
    pub fn new() -> Self {
        let drives = vec![
            Win31DriveInfo {
                letter: 'A',
                drive_type: Win31DriveType::Removable,
                label: "WIN31_DISK1".to_string(),
                total_kb: 1440,
                free_kb: 312,
            },
            Win31DriveInfo {
                letter: 'C',
                drive_type: Win31DriveType::Fixed,
                label: "MS-DOS_6".to_string(),
                total_kb: 65536,
                free_kb: 42598,
            },
        ];

        let mut directories: BTreeMap<String, Vec<Win31FileEntry>> = BTreeMap::new();

        directories.insert(
            "A:\\".to_string(),
            vec![
                Win31FileEntry::file("README.TXT", 4_812, 1992, 4, 6, 3, 10, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("SETUP.EXE", 422_896, 1992, 4, 6, 3, 10, DOS_ATTR_ARCHIVE),
            ],
        );

        directories.insert(
            "C:\\".to_string(),
            vec![
                Win31FileEntry::dir("DOS", 1993, 11, 1, 6, 20),
                Win31FileEntry::dir("TEMP", 1993, 11, 1, 6, 20),
                Win31FileEntry::dir("WINDOWS", 1993, 11, 1, 6, 20),
                Win31FileEntry::file("AUTOEXEC.BAT", 248, 1993, 11, 1, 6, 20, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("COMMAND.COM", 54_619, 1993, 11, 1, 6, 20, DOS_ATTR_READONLY),
                Win31FileEntry::file("CONFIG.SYS", 184, 1993, 11, 1, 6, 20, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file(
                    "IO.SYS",
                    40_566,
                    1993,
                    11,
                    1,
                    6,
                    20,
                    DOS_ATTR_READONLY | DOS_ATTR_HIDDEN | DOS_ATTR_SYSTEM,
                ),
                Win31FileEntry::file(
                    "MSDOS.SYS",
                    38_138,
                    1993,
                    11,
                    1,
                    6,
                    20,
                    DOS_ATTR_READONLY | DOS_ATTR_HIDDEN | DOS_ATTR_SYSTEM,
                ),
            ],
        );

        directories.insert(
            "C:\\WINDOWS".to_string(),
            vec![
                Win31FileEntry::dir("SYSTEM", 1993, 11, 1, 3, 11),
                Win31FileEntry::file("CALC.EXE", 43_072, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("CARDFILE.EXE", 93_184, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("CLOCK.EXE", 16_416, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("CONTROL.EXE", 15_872, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("NOTEPAD.EXE", 32_736, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("PBRUSH.EXE", 193_376, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("PROGMAN.EXE", 115_312, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("SOL.EXE", 180_688, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("SYSTEM.INI", 1_420, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("WIN.COM", 51_216, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("WIN.INI", 4_392, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("WINFILE.EXE", 146_864, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("WRITE.EXE", 244_976, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
            ],
        );

        directories.insert(
            "C:\\WINDOWS\\SYSTEM".to_string(),
            vec![
                Win31FileEntry::file("GDI.EXE", 220_800, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("KRNL386.EXE", 75_490, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("USER.EXE", 264_016, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("VGA.DRV", 73_200, 1993, 11, 1, 3, 11, DOS_ATTR_ARCHIVE),
            ],
        );

        directories.insert(
            "C:\\DOS".to_string(),
            vec![
                Win31FileEntry::file("EDIT.COM", 413, 1993, 11, 1, 6, 20, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("FORMAT.COM", 22_916, 1993, 11, 1, 6, 20, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("MEM.EXE", 32_502, 1993, 11, 1, 6, 20, DOS_ATTR_ARCHIVE),
                Win31FileEntry::file("QBASIC.EXE", 194_309, 1993, 11, 1, 6, 20, DOS_ATTR_ARCHIVE),
            ],
        );

        directories.insert(
            "C:\\TEMP".to_string(),
            vec![Win31FileEntry::file(
                "README.TXT",
                512,
                1993,
                11,
                2,
                9,
                0,
                DOS_ATTR_ARCHIVE,
            )],
        );

        let mut expanded_dirs = BTreeMap::new();
        expanded_dirs.insert("A:\\".to_string(), true);
        expanded_dirs.insert("C:\\".to_string(), true);
        expanded_dirs.insert("C:\\WINDOWS".to_string(), true);

        Self {
            metrics: Win31FileManagerMetrics::authentic(),
            drives,
            active_drive: 'C',
            current_dir: "C:\\WINDOWS".to_string(),
            directories,
            expanded_dirs,
            sort_key: Win31FileSortKey::Name,
            view_mode: Win31ViewMode::AllFileDetails,
            pane_mode: Win31PaneMode::TreeAndDirectory,
            splitter_x: 180,
            selected_names: Vec::new(),
            show_hidden_system: false,
        }
    }

    pub const fn metrics(&self) -> Win31FileManagerMetrics {
        self.metrics
    }

    pub const fn menu_bar_items(&self) -> &'static [&'static str; 7] {
        &WINFILE_MENU_ITEMS
    }

    pub fn drives(&self) -> &[Win31DriveInfo] {
        &self.drives
    }

    pub fn drive_bar_labels(&self) -> Vec<String> {
        self.drives
            .iter()
            .map(|d| format!("[{}:]", d.letter))
            .collect()
    }

    pub fn active_drive(&self) -> char {
        self.active_drive
    }

    pub fn current_dir(&self) -> &str {
        &self.current_dir
    }

    /// Returns the MDI child window title in authentic WINFILE format, e.g. `C:\WINDOWS\*.*`.
    pub fn mdi_child_title(&self) -> String {
        if self.current_dir.ends_with('\\') {
            format!("{}*.*", self.current_dir)
        } else {
            format!("{}\\*.*", self.current_dir)
        }
    }

    pub fn select_drive(&mut self, letter: char) -> bool {
        let upper = letter.to_ascii_uppercase();
        if !self.drives.iter().any(|d| d.letter == upper) {
            return false;
        }
        self.active_drive = upper;
        self.current_dir = format!("{}:\\", upper);
        self.selected_names.clear();
        true
    }

    pub fn navigate_to_dir(&mut self, path: &str) -> bool {
        let normalized = normalize_dos_path(path);
        if !self.directories.contains_key(&normalized) {
            return false;
        }
        if let Some(ch) = normalized.chars().next() {
            self.active_drive = ch;
        }
        self.current_dir = normalized;
        self.selected_names.clear();
        true
    }

    pub fn toggle_tree_expand(&mut self, path: &str) -> bool {
        let normalized = normalize_dos_path(path);
        if !self.directories.contains_key(&normalized) {
            return false;
        }
        let entry = self.expanded_dirs.entry(normalized).or_insert(false);
        *entry = !*entry;
        *entry
    }

    pub fn tree_nodes(&self) -> Vec<Win31TreeNode> {
        let root = format!("{}:\\", self.active_drive);
        let mut nodes = Vec::new();
        self.collect_tree_nodes(&root, 0, &mut nodes);
        nodes
    }

    fn collect_tree_nodes(&self, path: &str, depth: usize, out: &mut Vec<Win31TreeNode>) {
        let subdirs: Vec<String> = self
            .directories
            .get(path)
            .map(|entries| {
                let mut dirs: Vec<String> = entries
                    .iter()
                    .filter(|e| e.is_directory)
                    .map(|e| e.name.clone())
                    .collect();
                dirs.sort();
                dirs
            })
            .unwrap_or_default();

        let expanded = *self.expanded_dirs.get(path).unwrap_or(&false);
        let name = if depth == 0 {
            path.to_string()
        } else {
            path.rsplit('\\').next().unwrap_or(path).to_string()
        };

        out.push(Win31TreeNode {
            path: path.to_string(),
            name,
            depth,
            expanded,
            has_children: !subdirs.is_empty(),
        });

        if expanded {
            for sub in subdirs {
                let child_path = if path.ends_with('\\') {
                    format!("{}{}", path, sub)
                } else {
                    format!("{}\\{}", path, sub)
                };
                self.collect_tree_nodes(&child_path, depth + 1, out);
            }
        }
    }

    pub fn sort_key(&self) -> Win31FileSortKey {
        self.sort_key
    }

    pub fn set_sort_key(&mut self, key: Win31FileSortKey) {
        self.sort_key = key;
    }

    pub fn view_mode(&self) -> Win31ViewMode {
        self.view_mode
    }

    pub fn set_view_mode(&mut self, mode: Win31ViewMode) {
        self.view_mode = mode;
    }

    pub fn pane_mode(&self) -> Win31PaneMode {
        self.pane_mode
    }

    pub fn set_pane_mode(&mut self, mode: Win31PaneMode) {
        self.pane_mode = mode;
    }

    pub fn set_show_hidden_system(&mut self, show: bool) {
        self.show_hidden_system = show;
    }

    pub fn splitter_x(&self) -> i32 {
        self.splitter_x
    }

    pub fn set_splitter_x(&mut self, desired_x: i32, total_width: i32) -> i32 {
        self.splitter_x = clamp_splitter_x(desired_x, total_width);
        self.splitter_x
    }

    pub fn compute_split_layout(&self, total_width: i32, total_height: i32) -> Win31SplitLayout {
        compute_split_layout(total_width, total_height, self.splitter_x, self.pane_mode)
    }

    /// Returns the sorted entries in `current_dir` matching `WINFILE.EXE` sort order
    /// (directories first, then files ordered by `sort_key`).
    pub fn visible_entries(&self) -> Vec<Win31FileEntry> {
        let mut list: Vec<Win31FileEntry> = self
            .directories
            .get(&self.current_dir)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|e| {
                self.show_hidden_system
                    || (e.attributes & (DOS_ATTR_HIDDEN | DOS_ATTR_SYSTEM)) == 0
            })
            .collect();

        let key = self.sort_key;
        list.sort_by(|a, b| {
            // Directories always appear before regular files in WINFILE.EXE.
            b.is_directory
                .cmp(&a.is_directory)
                .then_with(|| match key {
                    Win31FileSortKey::Name => a.name.cmp(&b.name),
                    Win31FileSortKey::Type => {
                        a.extension.cmp(&b.extension).then_with(|| a.name.cmp(&b.name))
                    }
                    // Authentic WINFILE sorts Size largest-first and Date newest-first.
                    Win31FileSortKey::Size => {
                        b.size_bytes.cmp(&a.size_bytes).then_with(|| a.name.cmp(&b.name))
                    }
                    Win31FileSortKey::Date => b
                        .dos_date
                        .cmp(&a.dos_date)
                        .then_with(|| b.dos_time.cmp(&a.dos_time))
                        .then_with(|| a.name.cmp(&b.name)),
                })
        });
        list
    }

    pub fn select_file(&mut self, name: &str) -> bool {
        let upper = name.to_ascii_uppercase();
        if self.visible_entries().iter().any(|e| e.name == upper) {
            self.selected_names = vec![upper];
            true
        } else {
            false
        }
    }

    pub fn status_bar(&self) -> Win31StatusBar {
        let entries = self.visible_entries();
        let file_entries: Vec<&Win31FileEntry> =
            entries.iter().filter(|e| !e.is_directory).collect();
        let total_files = file_entries.len();
        let total_bytes: u64 = file_entries.iter().map(|e| u64::from(e.size_bytes)).sum();

        let mut selected_files = 0usize;
        let mut selected_bytes = 0u64;
        for entry in &file_entries {
            if self.selected_names.iter().any(|s| s == &entry.name) {
                selected_files += 1;
                selected_bytes += u64::from(entry.size_bytes);
            }
        }

        let left_text = if selected_files > 0 {
            format!(
                "Selected {} file(s) ({} bytes)",
                selected_files, selected_bytes
            )
        } else if let Some(drive) = self.drives.iter().find(|d| d.letter == self.active_drive) {
            format!(
                "{}: {}KB free, {}KB total",
                drive.letter, drive.free_kb, drive.total_kb
            )
        } else {
            String::new()
        };

        let right_text = format!("Total {} file(s) ({} bytes)", total_files, total_bytes);

        Win31StatusBar {
            left_text,
            right_text,
            total_files,
            total_bytes,
            selected_files,
            selected_bytes,
        }
    }
}

// ---------------------------------------------------------------------------
// 1:1 pure helper functions matching explorer_win31.c
// ---------------------------------------------------------------------------

pub const fn pack_dos_date(year: u16, month: u16, day: u16) -> u16 {
    let y = year.saturating_sub(1980);
    (y << 9) | ((month & 0x0F) << 5) | (day & 0x1F)
}

pub const fn pack_dos_time(hour: u16, minute: u16, second: u16) -> u16 {
    ((hour & 0x1F) << 11) | ((minute & 0x3F) << 5) | ((second / 2) & 0x1F)
}

pub fn is_valid_dos_8_3_name(name: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    if name == ".." {
        return true;
    }
    let mut base_len = 0usize;
    let mut ext_len = 0usize;
    let mut seen_dot = false;
    for ch in name.chars() {
        if ch.is_ascii_lowercase() || matches!(ch, ' ' | '\\' | '/' | ':') {
            return false;
        }
        if ch == '.' {
            if seen_dot || base_len == 0 {
                return false;
            }
            seen_dot = true;
            continue;
        }
        if !seen_dot {
            base_len += 1;
            if base_len > 8 {
                return false;
            }
        } else {
            ext_len += 1;
            if ext_len > 3 {
                return false;
            }
        }
    }
    if seen_dot && ext_len == 0 {
        return false;
    }
    base_len >= 1
}

pub fn clamp_splitter_x(desired_x: i32, total_width: i32) -> i32 {
    let min_x = WINFILE_MIN_PANE_WIDTH_PX;
    let max_x = total_width - WINFILE_SPLITTER_WIDTH_PX - WINFILE_MIN_PANE_WIDTH_PX;
    if max_x < min_x {
        return total_width / 2;
    }
    desired_x.clamp(min_x, max_x)
}

pub fn compute_split_layout(
    total_width: i32,
    total_height: i32,
    splitter_x: i32,
    pane_mode: Win31PaneMode,
) -> Win31SplitLayout {
    let content_y = WINFILE_MENUBAR_HEIGHT_PX + WINFILE_DRIVEBAR_HEIGHT_PX;
    let content_height = (total_height - content_y - WINFILE_STATUSBAR_HEIGHT_PX).max(0);

    match pane_mode {
        Win31PaneMode::TreeOnly => Win31SplitLayout {
            total_width,
            total_height,
            tree_x: 0,
            tree_width: total_width,
            splitter_x: total_width,
            splitter_width: 0,
            list_x: total_width,
            list_width: 0,
            content_y,
            content_height,
        },
        Win31PaneMode::DirectoryOnly => Win31SplitLayout {
            total_width,
            total_height,
            tree_x: 0,
            tree_width: 0,
            splitter_x: 0,
            splitter_width: 0,
            list_x: 0,
            list_width: total_width,
            content_y,
            content_height,
        },
        Win31PaneMode::TreeAndDirectory => {
            let sx = clamp_splitter_x(splitter_x, total_width);
            let list_x = sx + WINFILE_SPLITTER_WIDTH_PX;
            let list_width = (total_width - list_x).max(0);
            Win31SplitLayout {
                total_width,
                total_height,
                tree_x: 0,
                tree_width: sx,
                splitter_x: sx,
                splitter_width: WINFILE_SPLITTER_WIDTH_PX,
                list_x,
                list_width,
                content_y,
                content_height,
            }
        }
    }
}

fn normalize_dos_path(path: &str) -> String {
    let upper = path.trim().replace('/', "\\").to_ascii_uppercase();
    if upper.len() > 3 && upper.ends_with('\\') {
        upper.trim_end_matches('\\').to_string()
    } else {
        upper
    }
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authentic_winfile_menu_drive_bar_and_zero_fake_d_drive() {
        let mut fm = ExplorerWin31::new();
        let m = fm.metrics();
        assert!(!m.has_webview_pane);
        assert!(!m.has_ribbon);
        assert!(!m.has_tabs);
        assert!(!m.has_back_forward_buttons);
        assert!(m.enforce_dos_8_3_uppercase);

        assert_eq!(
            fm.menu_bar_items(),
            &["File", "Disk", "Tree", "View", "Options", "Window", "Help"]
        );

        let labels = fm.drive_bar_labels();
        assert_eq!(labels, vec!["[A:]", "[C:]"]);
        assert!(fm.drives().iter().all(|d| d.letter != 'D'));
        assert!(!fm.select_drive('D'));
        assert!(fm.select_drive('A'));
        assert_eq!(fm.active_drive(), 'A');
        assert_eq!(fm.current_dir(), "A:\\");
        assert_eq!(fm.mdi_child_title(), "A:\\*.*");
    }

    #[test]
    fn all_filesystem_entries_follow_dos_8_3_uppercase_rules() {
        let fm = ExplorerWin31::new();
        for entries in fm.directories.values() {
            for entry in entries {
                assert!(
                    is_valid_dos_8_3_name(&entry.name),
                    "invalid DOS 8.3 name: {}",
                    entry.name
                );
            }
        }
        assert!(is_valid_dos_8_3_name("COMMAND.COM"));
        assert!(is_valid_dos_8_3_name("WIN.INI"));
        assert!(is_valid_dos_8_3_name("SYSTEM.INI"));
        assert!(!is_valid_dos_8_3_name("notepad.exe"));
        assert!(!is_valid_dos_8_3_name("LONGFILENAME.TXT"));
        assert!(!is_valid_dos_8_3_name("FILE.HTML"));
    }

    #[test]
    fn mdi_split_tree_and_directory_file_list_with_classic_win31_files() {
        let mut fm = ExplorerWin31::new();
        assert_eq!(fm.current_dir(), "C:\\WINDOWS");
        assert_eq!(fm.mdi_child_title(), "C:\\WINDOWS\\*.*");

        let tree = fm.tree_nodes();
        assert!(tree.iter().any(|n| n.path == "C:\\" && n.depth == 0));
        assert!(tree.iter().any(|n| n.path == "C:\\WINDOWS" && n.depth == 1));
        assert!(tree
            .iter()
            .any(|n| n.path == "C:\\WINDOWS\\SYSTEM" && n.depth == 2));

        let win_entries = fm.visible_entries();
        for required in [
            "CALC.EXE",
            "NOTEPAD.EXE",
            "WRITE.EXE",
            "WIN.INI",
            "SYSTEM.INI",
            "WINFILE.EXE",
        ] {
            assert!(
                win_entries.iter().any(|e| e.name == required),
                "missing authentic Win3.1 file: {required}"
            );
        }

        assert!(fm.navigate_to_dir("C:\\"));
        let root_entries = fm.visible_entries();
        assert!(root_entries.iter().any(|e| e.name == "COMMAND.COM"));
        // IO.SYS / MSDOS.SYS hidden by default, shown when toggled
        assert!(!root_entries.iter().any(|e| e.name == "IO.SYS"));
        fm.set_show_hidden_system(true);
        assert!(fm.visible_entries().iter().any(|e| e.name == "IO.SYS"));
    }

    #[test]
    fn sort_by_name_type_size_and_date() {
        let mut fm = ExplorerWin31::new();
        assert!(fm.navigate_to_dir("C:\\WINDOWS"));

        // Directories come first in all sort modes
        fm.set_sort_key(Win31FileSortKey::Name);
        let by_name = fm.visible_entries();
        assert!(by_name[0].is_directory && by_name[0].name == "SYSTEM");
        assert_eq!(by_name[1].name, "CALC.EXE");

        fm.set_sort_key(Win31FileSortKey::Type);
        let by_type = fm.visible_entries();
        assert!(by_type[0].is_directory);
        // .COM sorts before .EXE, which sorts before .INI
        assert_eq!(by_type[1].name, "WIN.COM");
        assert_eq!(by_type.last().unwrap().extension, "INI");

        fm.set_sort_key(Win31FileSortKey::Size);
        let by_size = fm.visible_entries();
        assert!(by_size[0].is_directory);
        assert_eq!(by_size[1].name, "WRITE.EXE"); // largest file in C:\WINDOWS
        assert_eq!(by_size.last().unwrap().name, "SYSTEM.INI"); // smallest file

        // Date sort on C:\TEMP vs C:\WINDOWS
        fm.set_sort_key(Win31FileSortKey::Date);
        let by_date = fm.visible_entries();
        assert!(by_date[0].is_directory);
        assert_eq!(by_date.len(), by_name.len());
    }

    #[test]
    fn split_layout_clamping_and_classic_status_bar() {
        let mut fm = ExplorerWin31::new();
        let clamped_low = fm.set_splitter_x(10, 600);
        assert_eq!(clamped_low, WINFILE_MIN_PANE_WIDTH_PX);
        let clamped_high = fm.set_splitter_x(590, 600);
        assert_eq!(
            clamped_high,
            600 - WINFILE_SPLITTER_WIDTH_PX - WINFILE_MIN_PANE_WIDTH_PX
        );

        let layout = fm.compute_split_layout(600, 400);
        assert_eq!(layout.tree_width + layout.splitter_width + layout.list_width, 600);
        assert_eq!(
            layout.content_y,
            WINFILE_MENUBAR_HEIGHT_PX + WINFILE_DRIVEBAR_HEIGHT_PX
        );
        assert_eq!(
            layout.content_height,
            400 - layout.content_y - WINFILE_STATUSBAR_HEIGHT_PX
        );

        let sb = fm.status_bar();
        assert!(sb.right_text.starts_with("Total "));
        assert!(sb.right_text.contains(" file(s)"));
        assert!(sb.left_text.contains("C: 42598KB free, 65536KB total"));
        assert_eq!(sb.total_files, 13);

        assert!(fm.select_file("NOTEPAD.EXE"));
        let sb_sel = fm.status_bar();
        assert_eq!(sb_sel.selected_files, 1);
        assert_eq!(sb_sel.selected_bytes, 32_736);
        assert!(sb_sel.left_text.contains("Selected 1 file(s)"));
    }
}
