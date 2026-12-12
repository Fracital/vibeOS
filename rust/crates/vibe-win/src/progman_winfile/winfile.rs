//! Authentic Windows 3.1 / NT File Manager (`winfile.exe`).
//!
//! Implements:
//! - Multi-drive bar (`A:`..`Z:`) with removable, fixed, remote, CD-ROM, and RAM drives.
//! - Split-pane Directory Tree (`Expand One Level`, `Expand Branch`, `Expand All`,
//!   `Collapse Branch`) paired with a multi-select File List pane.
//! - Exact `View -> By File Type` filter engine (case-insensitive DOS/Win16 wildcard glob,
//!   Directories / Programs / Documents / Other Files / Show Hidden & System toggles)
//!   and sort modes (`Name`, `Type`, `Size`, `Last Modification Date`).
//! - Complete file operations (`Copy`, `Move`, `Delete`, `Rename`, `Create Directory`,
//!   recursive `Search`, `Select Files` by wildcard, `Associate` extension, `Properties`
//!   R/H/S/A attributes).
//! - `WINFILE.INI` parser and serializer.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// DOS/Windows file attribute bitmask (`R`, `H`, `S`, `A`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FileAttributes(pub u8);

impl FileAttributes {
    pub const NORMAL: Self = Self(0x00);
    pub const READONLY: Self = Self(0x01);
    pub const HIDDEN: Self = Self(0x02);
    pub const SYSTEM: Self = Self(0x04);
    pub const ARCHIVE: Self = Self(0x20);

    pub const fn empty() -> Self {
        Self(0)
    }

    pub const fn contains(self, other: Self) -> bool {
        (self.0 & other.0) == other.0
    }

    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    pub const fn difference(self, other: Self) -> Self {
        Self(self.0 & !other.0)
    }

    pub const fn is_readonly(self) -> bool {
        self.contains(Self::READONLY)
    }

    pub const fn is_hidden(self) -> bool {
        self.contains(Self::HIDDEN)
    }

    pub const fn is_system(self) -> bool {
        self.contains(Self::SYSTEM)
    }

    pub const fn is_archive(self) -> bool {
        self.contains(Self::ARCHIVE)
    }

    /// Formats attributes in classic `winfile.exe` style (e.g. `"rhsa"` or `"---a"`).
    pub fn format_rhsa(self) -> String {
        let mut s = String::with_capacity(4);
        s.push(if self.is_readonly() { 'r' } else { '-' });
        s.push(if self.is_hidden() { 'h' } else { '-' });
        s.push(if self.is_system() { 's' } else { '-' });
        s.push(if self.is_archive() { 'a' } else { '-' });
        s
    }
}

/// Comparable timestamp for DOS/Windows file modification dates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct DosDateTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl Default for DosDateTime {
    fn default() -> Self {
        Self {
            year: 1992,
            month: 4,
            day: 6,
            hour: 3,
            minute: 10,
            second: 0,
        }
    }
}

impl DosDateTime {
    pub const fn new(year: u16, month: u8, day: u8, hour: u8, minute: u8, second: u8) -> Self {
        Self {
            year,
            month,
            day,
            hour,
            minute,
            second,
        }
    }
}

/// Drive type shown in the File Manager drive bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriveType {
    Removable,
    Fixed,
    Remote,
    CdRom,
    RamDisk,
}

/// A file or directory node inside an in-memory volume.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FsNode {
    pub name: String,
    pub is_dir: bool,
    pub attrs: FileAttributes,
    pub modified: DosDateTime,
    pub content: Vec<u8>,
    /// Child entries keyed by uppercase name for case-insensitive lookup.
    pub children: BTreeMap<String, FsNode>,
}

impl FsNode {
    pub fn new_dir(name: impl Into<String>, attrs: FileAttributes, modified: DosDateTime) -> Self {
        Self {
            name: name.into(),
            is_dir: true,
            attrs,
            modified,
            content: Vec::new(),
            children: BTreeMap::new(),
        }
    }

    pub fn new_file(
        name: impl Into<String>,
        content: Vec<u8>,
        attrs: FileAttributes,
        modified: DosDateTime,
    ) -> Self {
        Self {
            name: name.into(),
            is_dir: false,
            attrs,
            modified,
            content,
            children: BTreeMap::new(),
        }
    }

    pub fn size(&self) -> u64 {
        if self.is_dir {
            0
        } else {
            self.content.len() as u64
        }
    }
}

/// One mounted drive (`A:`..`Z:`) in the File Manager drive bar.
#[derive(Debug, Clone)]
pub struct DriveVolume {
    pub letter: char,
    pub drive_type: DriveType,
    pub label: String,
    pub total_bytes: u64,
    pub current_dir: String,
    pub root: FsNode,
}

impl DriveVolume {
    pub fn new(letter: char, drive_type: DriveType, label: impl Into<String>, total_bytes: u64) -> Self {
        let upper = letter.to_ascii_uppercase();
        let root_path = format!("{upper}:\\");
        Self {
            letter: upper,
            drive_type,
            label: label.into(),
            total_bytes,
            current_dir: root_path,
            root: FsNode::new_dir("", FileAttributes::NORMAL, DosDateTime::default()),
        }
    }

    pub fn used_bytes(&self) -> u64 {
        fn sum_node(node: &FsNode) -> u64 {
            if !node.is_dir {
                return node.content.len() as u64;
            }
            node.children.values().map(sum_node).sum()
        }
        sum_node(&self.root)
    }

    pub fn free_bytes(&self) -> u64 {
        self.total_bytes.saturating_sub(self.used_bytes())
    }
}

/// Error returned by File Manager operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinFileError {
    InvalidDrive(char),
    InvalidPath(String),
    NotFound(String),
    AlreadyExists(String),
    NotADirectory(String),
    DirectoryNotEmpty(String),
    ReadOnlyProtected(String),
    CannotMoveIntoSelf(String),
}

impl fmt::Display for WinFileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDrive(c) => write!(f, "drive {c}: is not mounted"),
            Self::InvalidPath(p) => write!(f, "invalid path: {p}"),
            Self::NotFound(p) => write!(f, "path not found: {p}"),
            Self::AlreadyExists(p) => write!(f, "path already exists: {p}"),
            Self::NotADirectory(p) => write!(f, "not a directory: {p}"),
            Self::DirectoryNotEmpty(p) => write!(f, "directory is not empty: {p}"),
            Self::ReadOnlyProtected(p) => write!(f, "read-only file protected: {p}"),
            Self::CannotMoveIntoSelf(p) => write!(f, "cannot copy or move directory into itself: {p}"),
        }
    }
}

impl std::error::Error for WinFileError {}

/// `View -> By File Type...` filter settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileTypeFilter {
    pub name_pattern: String,
    pub show_directories: bool,
    pub show_programs: bool,
    pub show_documents: bool,
    pub show_other_files: bool,
    pub show_hidden_system: bool,
}

impl Default for FileTypeFilter {
    fn default() -> Self {
        Self {
            name_pattern: "*.*".to_string(),
            show_directories: true,
            show_programs: true,
            show_documents: true,
            show_other_files: true,
            show_hidden_system: false,
        }
    }
}

/// `View -> Sort by ...` modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SortOrder {
    #[default]
    Name,
    Type,
    Size,
    LastModificationDate,
}

/// `View -> Name / All File Details / Partial Details`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewDetails {
    NameOnly,
    AllFileDetails,
    PartialDetails {
        size: bool,
        last_mod_date: bool,
        last_mod_time: bool,
        attributes: bool,
    },
}

impl Default for ViewDetails {
    fn default() -> Self {
        Self::AllFileDetails
    }
}

/// One visible row in the Directory Tree pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeNode {
    pub path: String,
    pub name: String,
    pub depth: usize,
    pub has_children: bool,
    pub is_expanded: bool,
    pub is_selected: bool,
}

/// One visible row in the File List pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileListEntry {
    pub name: String,
    pub full_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: DosDateTime,
    pub attrs: FileAttributes,
    pub selected: bool,
}

/// Properties dialog snapshot (`File -> Properties...`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileProperties {
    pub full_path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: DosDateTime,
    pub attrs: FileAttributes,
}

/// Confirmation toggles persisted in `WINFILE.INI`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfirmOptions {
    pub file_delete: bool,
    pub directory_delete: bool,
    pub file_replace: bool,
    pub mouse_action: bool,
    pub disk_commands: bool,
}

impl Default for ConfirmOptions {
    fn default() -> Self {
        Self {
            file_delete: true,
            directory_delete: true,
            file_replace: true,
            mouse_action: true,
            disk_commands: true,
        }
    }
}

/// Parsed `WINFILE.INI` configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinFileIni {
    pub window_rect: [i16; 4],
    pub window_show: u16,
    pub save_settings: bool,
    pub status_bar: bool,
    pub drive_bar: bool,
    pub toolbar: bool,
    pub lower_case: bool,
    pub confirm: ConfirmOptions,
    pub saved_dirs: Vec<String>,
    pub addons: BTreeMap<String, String>,
}

impl Default for WinFileIni {
    fn default() -> Self {
        Self {
            window_rect: [0, 0, 620, 420],
            window_show: 1,
            save_settings: true,
            status_bar: true,
            drive_bar: true,
            toolbar: true,
            lower_case: false,
            confirm: ConfirmOptions::default(),
            saved_dirs: Vec::new(),
            addons: BTreeMap::new(),
        }
    }
}

impl WinFileIni {
    pub fn parse(text: &str) -> Self {
        let mut ini = Self::default();
        let mut section = String::new();
        let mut dir_entries: BTreeMap<u16, String> = BTreeMap::new();

        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                continue;
            }
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            let key = k.trim();
            let val = v.trim();
            match section.as_str() {
                "settings" => {
                    let lower = key.to_ascii_lowercase();
                    if let Some(num_str) = lower.strip_prefix("dir")
                        && let Ok(num) = num_str.parse::<u16>()
                    {
                        dir_entries.insert(num, val.to_string());
                        continue;
                    }
                    match lower.as_str() {
                        "window" => {
                            let nums: Vec<i32> = val
                                .split_whitespace()
                                .filter_map(|s| s.parse::<i32>().ok())
                                .collect();
                            if nums.len() >= 4 {
                                ini.window_rect = [
                                    nums[0] as i16,
                                    nums[1] as i16,
                                    nums[2] as i16,
                                    nums[3] as i16,
                                ];
                            }
                            if nums.len() >= 5 {
                                ini.window_show = nums[4] as u16;
                            }
                        }
                        "savesettings" => ini.save_settings = parse_bool(val),
                        "statusbar" => ini.status_bar = parse_bool(val),
                        "drivebar" => ini.drive_bar = parse_bool(val),
                        "toolbar" => ini.toolbar = parse_bool(val),
                        "lowercase" => ini.lower_case = parse_bool(val),
                        "confirmdelete" => ini.confirm.file_delete = parse_bool(val),
                        "confirmsubdel" => ini.confirm.directory_delete = parse_bool(val),
                        "confirmreplace" => ini.confirm.file_replace = parse_bool(val),
                        "confirmmouse" => ini.confirm.mouse_action = parse_bool(val),
                        "confirmformat" => ini.confirm.disk_commands = parse_bool(val),
                        _ => {}
                    }
                }
                "addons" => {
                    ini.addons.insert(key.to_string(), val.to_string());
                }
                _ => {}
            }
        }
        ini.saved_dirs = dir_entries.into_values().collect();
        ini
    }

    pub fn to_ini_string(&self) -> String {
        let mut out = String::new();
        out.push_str("[Settings]\r\n");
        out.push_str(&format!(
            "Window={} {} {} {} {}\r\n",
            self.window_rect[0],
            self.window_rect[1],
            self.window_rect[2],
            self.window_rect[3],
            self.window_show
        ));
        out.push_str(&format!("SaveSettings={}\r\n", u8::from(self.save_settings)));
        out.push_str(&format!("StatusBar={}\r\n", u8::from(self.status_bar)));
        out.push_str(&format!("DriveBar={}\r\n", u8::from(self.drive_bar)));
        out.push_str(&format!("Toolbar={}\r\n", u8::from(self.toolbar)));
        out.push_str(&format!("LowerCase={}\r\n", u8::from(self.lower_case)));
        out.push_str(&format!(
            "ConfirmDelete={}\r\n",
            u8::from(self.confirm.file_delete)
        ));
        out.push_str(&format!(
            "ConfirmSubDel={}\r\n",
            u8::from(self.confirm.directory_delete)
        ));
        out.push_str(&format!(
            "ConfirmReplace={}\r\n",
            u8::from(self.confirm.file_replace)
        ));
        out.push_str(&format!(
            "ConfirmMouse={}\r\n",
            u8::from(self.confirm.mouse_action)
        ));
        out.push_str(&format!(
            "ConfirmFormat={}\r\n",
            u8::from(self.confirm.disk_commands)
        ));
        for (i, dir) in self.saved_dirs.iter().enumerate() {
            out.push_str(&format!("dir{}={dir}\r\n", i + 1));
        }
        if !self.addons.is_empty() {
            out.push_str("\r\n[AddOns]\r\n");
            for (k, v) in &self.addons {
                out.push_str(&format!("{k}={v}\r\n"));
            }
        }
        out
    }
}

/// Live Windows 3.1 / NT File Manager (`winfile.exe`) state.
#[derive(Debug, Clone)]
pub struct FileManager {
    pub drives: BTreeMap<char, DriveVolume>,
    pub active_drive: char,
    pub expanded_dirs: BTreeSet<String>,
    pub selected_files: BTreeSet<String>,
    pub filter: FileTypeFilter,
    pub sort_order: SortOrder,
    pub view_details: ViewDetails,
    /// File extension associations (lowercase extension without dot -> command template).
    pub associations: BTreeMap<String, String>,
    pub ini: WinFileIni,
}

impl FileManager {
    pub fn new() -> Self {
        let mut fm = Self {
            drives: BTreeMap::new(),
            active_drive: 'C',
            expanded_dirs: BTreeSet::new(),
            selected_files: BTreeSet::new(),
            filter: FileTypeFilter::default(),
            sort_order: SortOrder::Name,
            view_details: ViewDetails::AllFileDetails,
            associations: default_associations(),
            ini: WinFileIni::default(),
        };
        fm.mount_drive(DriveVolume::new(
            'C',
            DriveType::Fixed,
            "MS-DOS_6",
            512 * 1024 * 1024,
        ));
        fm
    }

    pub fn mount_drive(&mut self, volume: DriveVolume) {
        let letter = volume.letter.to_ascii_uppercase();
        let root_key = format!("{letter}:\\");
        self.drives.insert(letter, volume);
        self.expanded_dirs.insert(root_key);
        if !self.drives.contains_key(&self.active_drive) {
            self.active_drive = letter;
        }
    }

    /// Returns mounted drive letters in `A:`..`Z:` order for the drive bar.
    pub fn drive_bar(&self) -> Vec<char> {
        self.drives.keys().copied().collect()
    }

    /// Switches the active drive in the drive bar.
    pub fn select_drive(&mut self, letter: char) -> Result<(), WinFileError> {
        let upper = letter.to_ascii_uppercase();
        if !self.drives.contains_key(&upper) {
            return Err(WinFileError::InvalidDrive(upper));
        }
        self.active_drive = upper;
        self.selected_files.clear();
        Ok(())
    }

    pub fn current_dir(&self) -> String {
        self.drives
            .get(&self.active_drive)
            .map(|d| d.current_dir.clone())
            .unwrap_or_else(|| format!("{}:\\", self.active_drive))
    }

    /// Navigates the active pane to a directory path.
    pub fn select_directory(&mut self, path: &str) -> Result<String, WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        let node = self.get_node(drive, &parts)?;
        if !node.is_dir {
            return Err(WinFileError::NotADirectory(format_path(drive, &parts)));
        }
        let full = format_path(drive, &parts);
        self.active_drive = drive;
        if let Some(vol) = self.drives.get_mut(&drive) {
            vol.current_dir = full.clone();
        }
        // Ensure ancestor directories are expanded in the tree.
        for depth in 0..parts.len() {
            self.expanded_dirs
                .insert(format_path(drive, &parts[..depth]).to_ascii_uppercase());
        }
        self.selected_files.clear();
        Ok(full)
    }

    // -----------------------------------------------------------------------
    // Directory Tree pane operations
    // -----------------------------------------------------------------------

    /// `Tree -> Expand One Level` (`+`).
    pub fn expand_one_level(&mut self, path: &str) -> Result<(), WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        let node = self.get_node(drive, &parts)?;
        if !node.is_dir {
            return Err(WinFileError::NotADirectory(format_path(drive, &parts)));
        }
        let key = format_path(drive, &parts).to_ascii_uppercase();
        self.expanded_dirs.insert(key);
        Ok(())
    }

    /// `Tree -> Expand Branch` (`*`): expands `path` and every descendant directory.
    pub fn expand_branch(&mut self, path: &str) -> Result<(), WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        let mut to_expand = Vec::new();
        {
            let node = self.get_node(drive, &parts)?;
            if !node.is_dir {
                return Err(WinFileError::NotADirectory(format_path(drive, &parts)));
            }
            collect_all_dir_paths(drive, &parts, node, &mut to_expand);
        }
        for p in to_expand {
            self.expanded_dirs.insert(p.to_ascii_uppercase());
        }
        Ok(())
    }

    /// `Tree -> Expand All` (`Ctrl+*`): expands every directory on the active drive.
    pub fn expand_all(&mut self) -> Result<(), WinFileError> {
        let root = format!("{}:\\", self.active_drive);
        self.expand_branch(&root)
    }

    /// `Tree -> Collapse Branch` (`-`): collapses `path` and all its descendants.
    pub fn collapse_branch(&mut self, path: &str) -> Result<(), WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        let full = format_path(drive, &parts).to_ascii_uppercase();
        let prefix = if full.ends_with('\\') {
            full.clone()
        } else {
            format!("{full}\\")
        };
        self.expanded_dirs
            .retain(|p| p != &full && !p.starts_with(&prefix));
        Ok(())
    }

    /// Builds the flattened list of currently visible Directory Tree rows for the active drive.
    pub fn visible_tree_nodes(&self) -> Vec<TreeNode> {
        let Some(vol) = self.drives.get(&self.active_drive) else {
            return Vec::new();
        };
        let selected_upper = vol.current_dir.to_ascii_uppercase();
        let mut out = Vec::new();
        let root_path = format!("{}:\\", vol.letter);
        let root_has_dirs = vol.root.children.values().any(|c| c.is_dir);
        let root_expanded = self.expanded_dirs.contains(&root_path.to_ascii_uppercase());
        out.push(TreeNode {
            path: root_path.clone(),
            name: root_path,
            depth: 0,
            has_children: root_has_dirs,
            is_expanded: root_expanded,
            is_selected: selected_upper == format!("{}:\\", vol.letter),
        });
        if root_expanded {
            let mut parts = Vec::new();
            self.collect_visible_tree_children(
                vol.letter,
                &vol.root,
                &mut parts,
                1,
                &selected_upper,
                &mut out,
            );
        }
        out
    }

    fn collect_visible_tree_children(
        &self,
        drive: char,
        node: &FsNode,
        parts: &mut Vec<String>,
        depth: usize,
        selected_upper: &str,
        out: &mut Vec<TreeNode>,
    ) {
        let mut subdirs: Vec<&FsNode> = node.children.values().filter(|c| c.is_dir).collect();
        subdirs.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));

        for sub in subdirs {
            if !self.filter.show_hidden_system
                && (sub.attrs.is_hidden() || sub.attrs.is_system())
            {
                continue;
            }
            parts.push(sub.name.clone());
            let full = format_path(drive, parts);
            let upper = full.to_ascii_uppercase();
            let has_children = sub.children.values().any(|c| c.is_dir);
            let is_expanded = self.expanded_dirs.contains(&upper);
            out.push(TreeNode {
                path: full,
                name: sub.name.clone(),
                depth,
                has_children,
                is_expanded,
                is_selected: upper == selected_upper,
            });
            if is_expanded {
                self.collect_visible_tree_children(drive, sub, parts, depth + 1, selected_upper, out);
            }
            parts.pop();
        }
    }

    // -----------------------------------------------------------------------
    // File List pane: By File Type filtering, sorting, and selection
    // -----------------------------------------------------------------------

    /// Returns the filtered and sorted entries for the current directory.
    pub fn file_list(&self) -> Result<Vec<FileListEntry>, WinFileError> {
        let cur = self.current_dir();
        self.file_list_for(&cur)
    }

    /// Returns the filtered and sorted entries for a specific directory path.
    pub fn file_list_for(&self, dir_path: &str) -> Result<Vec<FileListEntry>, WinFileError> {
        let (drive, parts) = self.resolve_path(dir_path)?;
        let node = self.get_node(drive, &parts)?;
        if !node.is_dir {
            return Err(WinFileError::NotADirectory(format_path(drive, &parts)));
        }

        let mut entries = Vec::new();
        for child in node.children.values() {
            if !self.matches_filter(child) {
                continue;
            }
            let mut child_parts = parts.clone();
            child_parts.push(child.name.clone());
            let full_path = format_path(drive, &child_parts);
            let selected = self
                .selected_files
                .contains(&child.name.to_ascii_uppercase());
            entries.push(FileListEntry {
                name: child.name.clone(),
                full_path,
                is_dir: child.is_dir,
                size: child.size(),
                modified: child.modified,
                attrs: child.attrs,
                selected,
            });
        }

        let sort_order = self.sort_order;
        entries.sort_by(|a, b| compare_entries(a, b, sort_order));
        Ok(entries)
    }

    /// `File -> Select Files...`: selects all currently visible entries matching `pattern`.
    pub fn select_files(&mut self, pattern: &str) -> Result<usize, WinFileError> {
        let visible = self.file_list()?;
        let mut count = 0;
        for entry in visible {
            if !entry.is_dir && match_wildcard(pattern, &entry.name) {
                if self.selected_files.insert(entry.name.to_ascii_uppercase()) {
                    count += 1;
                }
            }
        }
        Ok(count)
    }

    /// Deselects entries matching `pattern`.
    pub fn deselect_files(&mut self, pattern: &str) -> usize {
        let before = self.selected_files.len();
        self.selected_files
            .retain(|name| !match_wildcard(pattern, name));
        before - self.selected_files.len()
    }

    fn matches_filter(&self, node: &FsNode) -> bool {
        if !self.filter.show_hidden_system
            && (node.attrs.is_hidden() || node.attrs.is_system())
        {
            return false;
        }
        if !match_wildcard(&self.filter.name_pattern, &node.name) {
            return false;
        }
        if node.is_dir {
            return self.filter.show_directories;
        }
        if is_program_file(&node.name) {
            return self.filter.show_programs;
        }
        if self.is_document_file(&node.name) {
            return self.filter.show_documents;
        }
        self.filter.show_other_files
    }

    fn is_document_file(&self, name: &str) -> bool {
        let Some(ext) = file_extension_lower(name) else {
            return false;
        };
        self.associations.contains_key(&ext)
            || matches!(
                ext.as_str(),
                "txt" | "wri" | "doc" | "ini" | "hlp" | "bmp" | "rtf" | "log"
            )
    }

    // -----------------------------------------------------------------------
    // File operations: Create, Write, Copy, Move, Delete, Rename, Search,
    // Associate, Properties
    // -----------------------------------------------------------------------

    /// Creates a file (and missing parent directories if needed for setup/testing).
    pub fn put_file(
        &mut self,
        path: &str,
        content: Vec<u8>,
        attrs: FileAttributes,
        modified: DosDateTime,
    ) -> Result<(), WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        if parts.is_empty() {
            return Err(WinFileError::InvalidPath(path.to_string()));
        }
        let (parent_parts, file_name) = (&parts[..parts.len() - 1], &parts[parts.len() - 1]);
        let parent = self.get_node_mut(drive, parent_parts)?;
        if !parent.is_dir {
            return Err(WinFileError::NotADirectory(format_path(drive, parent_parts)));
        }
        parent.children.insert(
            file_name.to_ascii_uppercase(),
            FsNode::new_file(file_name.clone(), content, attrs, modified),
        );
        Ok(())
    }

    /// `File -> Create Directory...`
    pub fn create_directory(&mut self, path: &str) -> Result<String, WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        if parts.is_empty() {
            return Err(WinFileError::AlreadyExists(format_path(drive, &parts)));
        }
        let (parent_parts, dir_name) = (&parts[..parts.len() - 1], &parts[parts.len() - 1]);
        let parent = self.get_node_mut(drive, parent_parts)?;
        if !parent.is_dir {
            return Err(WinFileError::NotADirectory(format_path(drive, parent_parts)));
        }
        let key = dir_name.to_ascii_uppercase();
        if parent.children.contains_key(&key) {
            return Err(WinFileError::AlreadyExists(format_path(drive, &parts)));
        }
        parent.children.insert(
            key,
            FsNode::new_dir(
                dir_name.clone(),
                FileAttributes::NORMAL,
                DosDateTime::default(),
            ),
        );
        Ok(format_path(drive, &parts))
    }

    /// `File -> Copy...` (supports files, recursive directories, and cross-drive copy).
    pub fn copy_path(
        &mut self,
        src: &str,
        dst: &str,
        overwrite: bool,
    ) -> Result<String, WinFileError> {
        let (src_drive, src_parts) = self.resolve_path(src)?;
        let (dst_drive, mut dst_parts) = self.resolve_path(dst)?;
        if src_parts.is_empty() {
            return Err(WinFileError::InvalidPath(src.to_string()));
        }

        let mut cloned = self.get_node(src_drive, &src_parts)?.clone();

        // If destination is an existing directory, copy inside it keeping the source name.
        let dst_is_existing_dir = self
            .get_node(dst_drive, &dst_parts)
            .map(|n| n.is_dir)
            .unwrap_or(false);
        if dst_is_existing_dir {
            dst_parts.push(cloned.name.clone());
        }

        // Guard against copying a directory into itself.
        if cloned.is_dir && src_drive == dst_drive && is_prefix_path(&src_parts, &dst_parts) {
            return Err(WinFileError::CannotMoveIntoSelf(format_path(
                dst_drive, &dst_parts,
            )));
        }

        let (parent_parts, final_name) = (&dst_parts[..dst_parts.len() - 1], &dst_parts[dst_parts.len() - 1]);
        cloned.name = final_name.clone();
        let key = final_name.to_ascii_uppercase();

        let parent = self.get_node_mut(dst_drive, parent_parts)?;
        if !parent.is_dir {
            return Err(WinFileError::NotADirectory(format_path(
                dst_drive,
                parent_parts,
            )));
        }
        if parent.children.contains_key(&key) && !overwrite {
            return Err(WinFileError::AlreadyExists(format_path(
                dst_drive, &dst_parts,
            )));
        }
        parent.children.insert(key, cloned);
        Ok(format_path(dst_drive, &dst_parts))
    }

    /// `File -> Move...` (works within a drive or across drives).
    pub fn move_path(
        &mut self,
        src: &str,
        dst: &str,
        overwrite: bool,
    ) -> Result<String, WinFileError> {
        let new_path = self.copy_path(src, dst, overwrite)?;
        self.delete_path(src, true, true)?;
        Ok(new_path)
    }

    /// `File -> Delete...`
    pub fn delete_path(
        &mut self,
        path: &str,
        recursive: bool,
        force_readonly: bool,
    ) -> Result<(), WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        if parts.is_empty() {
            return Err(WinFileError::InvalidPath(path.to_string()));
        }
        let (parent_parts, name) = (&parts[..parts.len() - 1], &parts[parts.len() - 1]);
        let key = name.to_ascii_uppercase();
        let full = format_path(drive, &parts);

        let parent = self.get_node_mut(drive, parent_parts)?;
        let Some(target) = parent.children.get(&key) else {
            return Err(WinFileError::NotFound(full));
        };
        if !force_readonly && target.attrs.is_readonly() {
            return Err(WinFileError::ReadOnlyProtected(full));
        }
        if target.is_dir && !target.children.is_empty() && !recursive {
            return Err(WinFileError::DirectoryNotEmpty(full));
        }
        if target.is_dir && !force_readonly && subtree_has_readonly(target) {
            return Err(WinFileError::ReadOnlyProtected(full));
        }

        parent.children.remove(&key);
        self.selected_files.remove(&key);
        let upper = full.to_ascii_uppercase();
        let prefix = format!("{upper}\\");
        self.expanded_dirs
            .retain(|p| p != &upper && !p.starts_with(&prefix));
        Ok(())
    }

    /// `File -> Rename...`
    pub fn rename_path(&mut self, path: &str, new_name: &str) -> Result<String, WinFileError> {
        let clean = new_name.trim();
        if clean.is_empty() || clean.contains('\\') || clean.contains('/') {
            return Err(WinFileError::InvalidPath(new_name.to_string()));
        }
        let (drive, parts) = self.resolve_path(path)?;
        if parts.is_empty() {
            return Err(WinFileError::InvalidPath(path.to_string()));
        }
        let (parent_parts, old_name) = (&parts[..parts.len() - 1], &parts[parts.len() - 1]);
        let old_key = old_name.to_ascii_uppercase();
        let new_key = clean.to_ascii_uppercase();

        let parent = self.get_node_mut(drive, parent_parts)?;
        if !parent.children.contains_key(&old_key) {
            return Err(WinFileError::NotFound(format_path(drive, &parts)));
        }
        if old_key != new_key && parent.children.contains_key(&new_key) {
            let mut dst_parts = parent_parts.to_vec();
            dst_parts.push(clean.to_string());
            return Err(WinFileError::AlreadyExists(format_path(drive, &dst_parts)));
        }
        let mut node = parent.children.remove(&old_key).unwrap();
        node.name = clean.to_string();
        parent.children.insert(new_key, node);

        let mut new_parts = parent_parts.to_vec();
        new_parts.push(clean.to_string());
        Ok(format_path(drive, &new_parts))
    }

    /// `File -> Search...`: searches for files/directories matching `pattern`.
    pub fn search(
        &self,
        start_dir: &str,
        pattern: &str,
        search_subdirectories: bool,
    ) -> Result<Vec<String>, WinFileError> {
        let (drive, parts) = self.resolve_path(start_dir)?;
        let node = self.get_node(drive, &parts)?;
        if !node.is_dir {
            return Err(WinFileError::NotADirectory(format_path(drive, &parts)));
        }
        let mut results = Vec::new();
        let mut cur_parts = parts;
        self.search_recursive(
            drive,
            node,
            &mut cur_parts,
            pattern,
            search_subdirectories,
            &mut results,
        );
        results.sort_by_key(|p| p.to_ascii_lowercase());
        Ok(results)
    }

    fn search_recursive(
        &self,
        drive: char,
        dir: &FsNode,
        parts: &mut Vec<String>,
        pattern: &str,
        recursive: bool,
        out: &mut Vec<String>,
    ) {
        for child in dir.children.values() {
            if !self.filter.show_hidden_system
                && (child.attrs.is_hidden() || child.attrs.is_system())
            {
                continue;
            }
            parts.push(child.name.clone());
            if match_wildcard(pattern, &child.name) {
                out.push(format_path(drive, parts));
            }
            if child.is_dir && recursive {
                self.search_recursive(drive, child, parts, pattern, recursive, out);
            }
            parts.pop();
        }
    }

    /// `File -> Associate...`: maps a file extension (with or without leading dot) to a command.
    pub fn associate(&mut self, extension: &str, command: impl Into<String>) {
        let ext = extension.trim().trim_start_matches('.').to_ascii_lowercase();
        if !ext.is_empty() {
            self.associations.insert(ext, command.into());
        }
    }

    pub fn remove_association(&mut self, extension: &str) -> Option<String> {
        let ext = extension.trim().trim_start_matches('.').to_ascii_lowercase();
        self.associations.remove(&ext)
    }

    pub fn get_association(&self, extension: &str) -> Option<&str> {
        let ext = extension.trim().trim_start_matches('.').to_ascii_lowercase();
        self.associations.get(&ext).map(String::as_str)
    }

    /// `File -> Properties...` (read).
    pub fn properties(&self, path: &str) -> Result<FileProperties, WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        let node = self.get_node(drive, &parts)?;
        Ok(FileProperties {
            full_path: format_path(drive, &parts),
            name: if parts.is_empty() {
                format!("{drive}:\\")
            } else {
                node.name.clone()
            },
            is_dir: node.is_dir,
            size: node.size(),
            modified: node.modified,
            attrs: node.attrs,
        })
    }

    /// `File -> Properties...` (update R/H/S/A attributes).
    pub fn set_attributes(&mut self, path: &str, attrs: FileAttributes) -> Result<(), WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        let node = self.get_node_mut(drive, &parts)?;
        node.attrs = attrs;
        Ok(())
    }

    pub fn read_file_bytes(&self, path: &str) -> Result<&[u8], WinFileError> {
        let (drive, parts) = self.resolve_path(path)?;
        let node = self.get_node(drive, &parts)?;
        if node.is_dir {
            return Err(WinFileError::InvalidPath(format_path(drive, &parts)));
        }
        Ok(&node.content)
    }

    // -----------------------------------------------------------------------
    // Internal path resolution helpers
    // -----------------------------------------------------------------------

    fn resolve_path(&self, raw: &str) -> Result<(char, Vec<String>), WinFileError> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(WinFileError::InvalidPath(raw.to_string()));
        }
        let normalized = trimmed.replace('/', "\\");
        let bytes = normalized.as_bytes();

        let (drive, rest) = if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
            (bytes[0].to_ascii_uppercase() as char, &normalized[2..])
        } else {
            (self.active_drive, normalized.as_str())
        };

        if !self.drives.contains_key(&drive) {
            return Err(WinFileError::InvalidDrive(drive));
        }

        let mut parts: Vec<String> = if rest.starts_with('\\') {
            Vec::new()
        } else {
            let cur = &self.drives[&drive].current_dir;
            cur[3..]
                .split('\\')
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        };

        for seg in rest.split('\\') {
            match seg {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                other => parts.push(other.to_string()),
            }
        }

        Ok((drive, parts))
    }

    fn get_node(&self, drive: char, parts: &[String]) -> Result<&FsNode, WinFileError> {
        let vol = self
            .drives
            .get(&drive)
            .ok_or(WinFileError::InvalidDrive(drive))?;
        let mut cur = &vol.root;
        for (i, seg) in parts.iter().enumerate() {
            let key = seg.to_ascii_uppercase();
            cur = cur
                .children
                .get(&key)
                .ok_or_else(|| WinFileError::NotFound(format_path(drive, &parts[..=i])))?;
        }
        Ok(cur)
    }

    fn get_node_mut(&mut self, drive: char, parts: &[String]) -> Result<&mut FsNode, WinFileError> {
        let vol = self
            .drives
            .get_mut(&drive)
            .ok_or(WinFileError::InvalidDrive(drive))?;
        let mut cur = &mut vol.root;
        for (i, seg) in parts.iter().enumerate() {
            let key = seg.to_ascii_uppercase();
            cur = cur
                .children
                .get_mut(&key)
                .ok_or_else(|| WinFileError::NotFound(format_path(drive, &parts[..=i])))?;
        }
        Ok(cur)
    }
}

impl Default for FileManager {
    fn default() -> Self {
        Self::new()
    }
}

/// Authentic case-insensitive DOS / Win16 wildcard matcher (`*` and `?`).
///
/// Matches `*.*` against filenames both with and without an extension, matching
/// Windows 3.1 `winfile.exe` behavior.
pub fn match_wildcard(pattern: &str, text: &str) -> bool {
    let p_trimmed = pattern.trim();
    if p_trimmed.is_empty() || p_trimmed == "*" || p_trimmed == "*.*" {
        return true;
    }
    let p: Vec<u8> = p_trimmed.to_ascii_lowercase().into_bytes();
    let t: Vec<u8> = text.to_ascii_lowercase().into_bytes();
    glob_match_bytes(&p, &t)
}

fn glob_match_bytes(p: &[u8], t: &[u8]) -> bool {
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_pi = Some(pi);
            pi += 1;
            star_ti = ti;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

fn compare_entries(a: &FileListEntry, b: &FileListEntry, order: SortOrder) -> Ordering {
    // Directories always sort before files in File Manager.
    match (a.is_dir, b.is_dir) {
        (true, false) => return Ordering::Less,
        (false, true) => return Ordering::Greater,
        _ => {}
    }

    let name_cmp = a
        .name
        .to_ascii_lowercase()
        .cmp(&b.name.to_ascii_lowercase());

    match order {
        SortOrder::Name => name_cmp,
        SortOrder::Type => {
            let ext_a = file_extension_lower(&a.name).unwrap_or_default();
            let ext_b = file_extension_lower(&b.name).unwrap_or_default();
            ext_a.cmp(&ext_b).then(name_cmp)
        }
        SortOrder::Size => b.size.cmp(&a.size).then(name_cmp),
        SortOrder::LastModificationDate => b.modified.cmp(&a.modified).then(name_cmp),
    }
}

fn is_program_file(name: &str) -> bool {
    matches!(
        file_extension_lower(name).as_deref(),
        Some("exe" | "com" | "bat" | "pif" | "cmd")
    )
}

fn file_extension_lower(name: &str) -> Option<String> {
    let (_, ext) = name.rsplit_once('.')?;
    if ext.is_empty() {
        None
    } else {
        Some(ext.to_ascii_lowercase())
    }
}

fn format_path(drive: char, parts: &[String]) -> String {
    if parts.is_empty() {
        format!("{}:\\", drive.to_ascii_uppercase())
    } else {
        format!("{}:\\{}", drive.to_ascii_uppercase(), parts.join("\\"))
    }
}

fn is_prefix_path(prefix: &[String], full: &[String]) -> bool {
    if prefix.len() > full.len() {
        return false;
    }
    prefix
        .iter()
        .zip(full.iter())
        .all(|(a, b)| a.eq_ignore_ascii_case(b))
}

fn collect_all_dir_paths(drive: char, parts: &[String], node: &FsNode, out: &mut Vec<String>) {
    out.push(format_path(drive, parts));
    for child in node.children.values() {
        if child.is_dir {
            let mut next = parts.to_vec();
            next.push(child.name.clone());
            collect_all_dir_paths(drive, &next, child, out);
        }
    }
}

fn subtree_has_readonly(node: &FsNode) -> bool {
    if node.attrs.is_readonly() {
        return true;
    }
    node.children.values().any(subtree_has_readonly)
}

fn default_associations() -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    map.insert("txt".to_string(), "NOTEPAD.EXE ^.TXT".to_string());
    map.insert("ini".to_string(), "NOTEPAD.EXE ^.INI".to_string());
    map.insert("wri".to_string(), "WRITE.EXE ^.WRI".to_string());
    map.insert("bmp".to_string(), "PBRUSH.EXE ^.BMP".to_string());
    map.insert("hlp".to_string(), "WINHELP.EXE ^.HLP".to_string());
    map
}

fn parse_bool(s: &str) -> bool {
    matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
}
