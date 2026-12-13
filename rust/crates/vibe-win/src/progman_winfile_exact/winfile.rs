//! 1:1 Windows 3.1 / 3.11 / NT 3.51 File Manager (`winfile.exe`).
//!
//! Implements the exact 7-menu menubar (`File`, `Disk`, `Tree`, `View`,
//! `Options`, `Window`, `Help`), drive bar (`A:`, `C:`, `D:`), split-pane MDI
//! directory windows (collapsible directory tree + DOS 8.3 file listing with
//! `RHS A` attributes, sizes, dates, sorting, wildcard/type filtering),
//! confirmation settings, status bar formatting, and `WINFILE.INI` persistence.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

use super::{MdiWindowState, Menu, MenuBar, MenuItem, Rect, Win3xEdition};

/// File Manager menu command identifiers.
pub mod cmd {
    // File
    pub const FILE_OPEN: u16 = 101;
    pub const FILE_MOVE: u16 = 102;
    pub const FILE_COPY: u16 = 103;
    pub const FILE_DELETE: u16 = 104;
    pub const FILE_RENAME: u16 = 105;
    pub const FILE_PROPERTIES: u16 = 106;
    pub const FILE_RUN: u16 = 107;
    pub const FILE_PRINT: u16 = 108;
    pub const FILE_ASSOCIATE: u16 = 109;
    pub const FILE_CREATE_DIR: u16 = 110;
    pub const FILE_SEARCH: u16 = 111;
    pub const FILE_SELECT_FILES: u16 = 112;
    pub const FILE_EXIT: u16 = 113;

    // Disk
    pub const DISK_COPY: u16 = 201;
    pub const DISK_LABEL: u16 = 202;
    pub const DISK_FORMAT: u16 = 203;
    pub const DISK_MAKE_SYSTEM: u16 = 204;
    pub const DISK_CONNECT_NET: u16 = 205;
    pub const DISK_DISCONNECT_NET: u16 = 206;
    pub const DISK_SELECT_DRIVE: u16 = 207;

    // Tree
    pub const TREE_EXPAND_ONE: u16 = 301;
    pub const TREE_EXPAND_BRANCH: u16 = 302;
    pub const TREE_EXPAND_ALL: u16 = 303;
    pub const TREE_COLLAPSE_BRANCH: u16 = 304;
    pub const TREE_INDICATE_EXPANDABLE: u16 = 305;

    // View
    pub const VIEW_TREE_AND_DIR: u16 = 401;
    pub const VIEW_TREE_ONLY: u16 = 402;
    pub const VIEW_DIR_ONLY: u16 = 403;
    pub const VIEW_SPLIT: u16 = 404;
    pub const VIEW_NAME: u16 = 405;
    pub const VIEW_ALL_DETAILS: u16 = 406;
    pub const VIEW_PARTIAL_DETAILS: u16 = 407;
    pub const VIEW_SORT_NAME: u16 = 408;
    pub const VIEW_SORT_TYPE: u16 = 409;
    pub const VIEW_SORT_SIZE: u16 = 410;
    pub const VIEW_SORT_DATE: u16 = 411;
    pub const VIEW_BY_FILE_TYPE: u16 = 412;

    // Options
    pub const OPT_CONFIRMATION: u16 = 501;
    pub const OPT_FONT: u16 = 502;
    pub const OPT_TOOLBAR: u16 = 503;
    pub const OPT_DRIVEBAR: u16 = 504;
    pub const OPT_STATUS_BAR: u16 = 505;
    pub const OPT_MINIMIZE_ON_USE: u16 = 506;
    pub const OPT_SAVE_SETTINGS: u16 = 507;

    // Window
    pub const WIN_NEW_WINDOW: u16 = 601;
    pub const WIN_CASCADE: u16 = 602;
    pub const WIN_TILE: u16 = 603;
    pub const WIN_TILE_HORIZ: u16 = 604;
    pub const WIN_TILE_VERT: u16 = 605;
    pub const WIN_ARRANGE_ICONS: u16 = 606;
    pub const WIN_REFRESH: u16 = 607;
    pub const WIN_DIR_BASE: u16 = 610;

    // Help
    pub const HELP_CONTENTS: u16 = 701;
    pub const HELP_SEARCH: u16 = 702;
    pub const HELP_HOW_TO_USE: u16 = 703;
    pub const HELP_ABOUT: u16 = 704;
}

/// Drive hardware classification shown on the File Manager drive bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriveType {
    Floppy,
    Fixed,
    CdRom,
    Network,
    RamDisk,
}

/// DOS file attribute bits (`R`, `H`, `S`, `A`, plus directory flag).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FileAttributes {
    pub read_only: bool,
    pub hidden: bool,
    pub system: bool,
    pub archive: bool,
    pub directory: bool,
}

impl FileAttributes {
    pub const fn file(read_only: bool, hidden: bool, system: bool, archive: bool) -> Self {
        Self {
            read_only,
            hidden,
            system,
            archive,
            directory: false,
        }
    }

    pub const fn dir() -> Self {
        Self {
            read_only: false,
            hidden: false,
            system: false,
            archive: false,
            directory: true,
        }
    }

    /// Format attributes in authentic Winfile column format (`RHS A` -> 4 chars, e.g. `"RHSA"`, `"R  A"`, `"   A"`).
    pub fn format_rhsa(&self) -> String {
        let mut s = String::with_capacity(4);
        s.push(if self.read_only { 'R' } else { ' ' });
        s.push(if self.hidden { 'H' } else { ' ' });
        s.push(if self.system { 'S' } else { ' ' });
        s.push(if self.archive { 'A' } else { ' ' });
        s
    }

    /// Compact attribute string without spaces (e.g. `"ra"`, `"rhsa"`).
    pub fn format_compact(&self) -> String {
        let mut s = String::new();
        if self.read_only {
            s.push('r');
        }
        if self.hidden {
            s.push('h');
        }
        if self.system {
            s.push('s');
        }
        if self.archive {
            s.push('a');
        }
        s
    }
}

/// DOS timestamp for a file or directory entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct DosDateTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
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

    /// Format as Win 3.1 US short date (`M/DD/YY` or `MM/DD/YY`).
    pub fn format_date(&self) -> String {
        format!("{}/{:02}/{:02}", self.month, self.day, self.year % 100)
    }

    /// Format as Win 3.1 12-hour time (`H:MMa` / `H:MMp`).
    pub fn format_time(&self) -> String {
        let (h12, suffix) = match self.hour {
            0 => (12, 'a'),
            1..=11 => (self.hour, 'a'),
            12 => (12, 'p'),
            h => (h - 12, 'p'),
        };
        format!("{}:{:02}{}", h12, self.minute, suffix)
    }
}

/// Normalize a name to uppercase DOS 8.3 format (`NAME.EXT`).
pub fn format_dos_83(input: &str) -> String {
    let trimmed = input.trim().to_ascii_uppercase();
    if trimmed == "." || trimmed == ".." {
        return trimmed;
    }
    let (raw_stem, raw_ext) = match trimmed.split_once('.') {
        Some((s, e)) => (s, Some(e)),
        None => (trimmed.as_str(), None),
    };
    let stem: String = raw_stem
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '$' | '~'))
        .take(8)
        .collect();
    let stem = if stem.is_empty() {
        "NONAME".to_string()
    } else {
        stem
    };
    match raw_ext {
        Some(e) => {
            let ext: String = e
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '$' | '~'))
                .take(3)
                .collect();
            if ext.is_empty() {
                stem
            } else {
                format!("{}.{}", stem, ext)
            }
        }
        None => stem,
    }
}

/// Format an integer with US comma thousands separators (`482304` -> `"482,304"`).
pub fn format_thousands(n: u64) -> String {
    let digits = n.to_string();
    let len = digits.len();
    let mut out = String::with_capacity(len + len / 3);
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// A file or subdirectory entry inside a directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FsEntry {
    pub name: String,
    pub size: u64,
    pub modified: DosDateTime,
    pub attrs: FileAttributes,
}

impl FsEntry {
    pub fn file(name: &str, size: u64, modified: DosDateTime, attrs: FileAttributes) -> Self {
        Self {
            name: format_dos_83(name),
            size,
            modified,
            attrs: FileAttributes {
                directory: false,
                ..attrs
            },
        }
    }

    pub fn dir(name: &str, modified: DosDateTime) -> Self {
        Self {
            name: format_dos_83(name),
            size: 0,
            modified,
            attrs: FileAttributes::dir(),
        }
    }

    pub fn extension(&self) -> &str {
        match self.name.rsplit_once('.') {
            Some((_, ext)) => ext,
            None => "",
        }
    }

    pub fn is_program(&self) -> bool {
        matches!(self.extension(), "EXE" | "COM" | "BAT" | "PIF")
    }
}

/// Virtual directory node for a drive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirNode {
    pub name: String,
    pub modified: DosDateTime,
    pub subdirs: Vec<DirNode>,
    pub files: Vec<FsEntry>,
}

impl DirNode {
    pub fn new(name: &str, modified: DosDateTime) -> Self {
        Self {
            name: name.to_ascii_uppercase(),
            modified,
            subdirs: Vec::new(),
            files: Vec::new(),
        }
    }

    pub fn add_file(&mut self, name: &str, size: u64, modified: DosDateTime, attrs: FileAttributes) {
        self.files.push(FsEntry::file(name, size, modified, attrs));
    }

    pub fn add_subdir(&mut self, node: DirNode) {
        self.subdirs.push(node);
    }

    pub fn find_subdir(&self, name: &str) -> Option<&DirNode> {
        self.subdirs
            .iter()
            .find(|d| d.name.eq_ignore_ascii_case(name))
    }

    pub fn find_subdir_mut(&mut self, name: &str) -> Option<&mut DirNode> {
        self.subdirs
            .iter_mut()
            .find(|d| d.name.eq_ignore_ascii_case(name))
    }
}

/// A logical drive shown on the File Manager drive bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveInfo {
    pub letter: char,
    pub label: String,
    pub drive_type: DriveType,
    pub total_kb: u64,
    pub free_kb: u64,
    pub is_system_disk: bool,
    pub root: DirNode,
}

impl DriveInfo {
    /// Resolve a path like `"C:\\"` or `"C:\\WINDOWS\\SYSTEM"` to its `DirNode`.
    pub fn resolve_dir(&self, path: &str) -> Option<&DirNode> {
        let comps = split_dos_path(path);
        let mut cur = &self.root;
        for c in comps {
            cur = cur.find_subdir(&c)?;
        }
        Some(cur)
    }

    /// Resolve a mutable `DirNode` by path.
    pub fn resolve_dir_mut(&mut self, path: &str) -> Option<&mut DirNode> {
        let comps = split_dos_path(path);
        let mut cur = &mut self.root;
        for c in comps {
            cur = cur.find_subdir_mut(&c)?;
        }
        Some(cur)
    }

    /// Format the left pane of the File Manager status bar:
    /// e.g. `"C: 482,304KB free, Total 524,288KB"`.
    pub fn format_free_space_status(&self) -> String {
        format!(
            "{}: {}KB free, Total {}KB",
            self.letter.to_ascii_uppercase(),
            format_thousands(self.free_kb),
            format_thousands(self.total_kb)
        )
    }
}

/// Split `"C:\\WINDOWS\\SYSTEM"` into `["WINDOWS", "SYSTEM"]`.
pub fn split_dos_path(path: &str) -> Vec<String> {
    let trimmed = path.trim();
    let without_drive = if trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':' {
        &trimmed[2..]
    } else {
        trimmed
    };
    without_drive
        .split(['\\', '/'])
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase())
        .collect()
}

/// Join drive letter and path components into canonical `"C:\\"` or `"C:\\WINDOWS\\SYSTEM"`.
pub fn format_dos_path(drive: char, comps: &[String]) -> String {
    let d = drive.to_ascii_uppercase();
    if comps.is_empty() {
        format!("{}:\\", d)
    } else {
        format!("{}:\\{}", d, comps.join("\\"))
    }
}

/// DOS wildcard matching (`*` and `?`, case-insensitive).
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_uppercase().chars().collect();
    let t: Vec<char> = text.to_ascii_uppercase().chars().collect();
    wildcard_match_slice(&p, &t)
}

fn wildcard_match_slice(p: &[char], t: &[char]) -> bool {
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Split-pane visibility mode (`View -> Tree and Directory / Tree Only / Directory Only`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaneMode {
    TreeAndDirectory,
    TreeOnly,
    DirectoryOnly,
}

/// Columns enabled when `View -> Partial Details...` is active.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartialDetailsFlags {
    pub size: bool,
    pub last_mod_date: bool,
    pub last_mod_time: bool,
    pub file_attributes: bool,
}

impl Default for PartialDetailsFlags {
    fn default() -> Self {
        Self {
            size: true,
            last_mod_date: true,
            last_mod_time: false,
            file_attributes: false,
        }
    }
}

/// File listing column detail mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetailMode {
    Name,
    AllFileDetails,
    PartialDetails(PartialDetailsFlags),
}

/// File listing sort order (`View -> Sort by ...`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortOrder {
    ByName,
    ByType,
    BySize,
    ByDate,
}

/// `View -> By File Type...` filter settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileTypeFilter {
    pub pattern: String,
    pub directories: bool,
    pub programs: bool,
    pub documents: bool,
    pub other_files: bool,
    pub show_hidden_system: bool,
}

impl Default for FileTypeFilter {
    fn default() -> Self {
        Self {
            pattern: "*.*".to_string(),
            directories: true,
            programs: true,
            documents: true,
            other_files: true,
            show_hidden_system: false,
        }
    }
}

/// `Options -> Confirmation...` settings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConfirmationSettings {
    pub file_delete: bool,
    pub directory_delete: bool,
    pub file_replace: bool,
    pub mouse_action: bool,
    pub disk_commands: bool,
}

impl Default for ConfirmationSettings {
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

/// `Options -> Font...` settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinfileFont {
    pub face: String,
    pub size_pt: u8,
    pub bold: bool,
    pub lowercase: bool,
}

impl Default for WinfileFont {
    fn default() -> Self {
        Self {
            face: "MS Sans Serif".to_string(),
            size_pt: 8,
            bold: false,
            lowercase: true,
        }
    }
}

/// A single visible row in the left collapsible directory tree pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeRow {
    pub path: String,
    pub name: String,
    pub depth: usize,
    pub has_children: bool,
    pub is_expanded: bool,
    /// `'+'` if collapsed with children, `'-'` if expanded with children, `' '` otherwise
    /// (only populated with `+`/`-` when `indicate_expandable_branches` is true).
    pub indicator: char,
    pub is_selected: bool,
}

/// An MDI child directory window inside File Manager.
#[derive(Debug, Clone)]
pub struct DirWindow {
    pub id: u32,
    pub drive: char,
    pub current_path: String,
    pub window_state: MdiWindowState,
    pub rect: Rect,
    pub restored_rect: Rect,
    /// Horizontal split ratio between tree pane (left) and file pane (right), 0.1..=0.9.
    pub split_ratio: f32,
    pub pane_mode: PaneMode,
    pub detail_mode: DetailMode,
    pub sort_order: SortOrder,
    pub filter: FileTypeFilter,
    pub expanded_paths: BTreeSet<String>,
    pub selected_files: BTreeSet<String>,
    pub z_order: u32,
}

impl DirWindow {
    pub fn new(id: u32, drive: char, current_path: &str, rect: Rect, z_order: u32) -> Self {
        let drive_up = drive.to_ascii_uppercase();
        let root_path = format!("{}:\\", drive_up);
        let mut expanded = BTreeSet::new();
        expanded.insert(root_path);
        Self {
            id,
            drive: drive_up,
            current_path: current_path.to_ascii_uppercase(),
            window_state: MdiWindowState::Normal,
            rect,
            restored_rect: rect,
            split_ratio: 0.35,
            pane_mode: PaneMode::TreeAndDirectory,
            detail_mode: DetailMode::AllFileDetails,
            sort_order: SortOrder::ByName,
            filter: FileTypeFilter::default(),
            expanded_paths: expanded,
            selected_files: BTreeSet::new(),
            z_order,
        }
    }

    /// Title bar text for this MDI window (e.g. `"C:\\WINDOWS\\*.*"`).
    pub fn title(&self) -> String {
        if self.current_path.ends_with('\\') {
            format!("{}{}", self.current_path, self.filter.pattern)
        } else {
            format!("{}\\{}", self.current_path, self.filter.pattern)
        }
    }
}

/// Result returned when executing a File Manager menu command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinfileAction {
    None,
    OpenFile(String),
    RunCommand(String),
    PrintFile(String),
    PromptDialog(&'static str),
    Exit,
}

/// Complete `winfile.exe` state machine.
#[derive(Debug, Clone)]
pub struct FileManager {
    pub edition: Win3xEdition,
    pub client_rect: Rect,
    pub drives: BTreeMap<char, DriveInfo>,
    pub windows: Vec<DirWindow>,
    pub active_window_id: Option<u32>,
    pub indicate_expandable_branches: bool,
    pub show_status_bar: bool,
    pub show_toolbar: bool,
    pub show_drivebar: bool,
    pub minimize_on_use: bool,
    pub save_settings_on_exit: bool,
    pub confirmation: ConfirmationSettings,
    pub font: WinfileFont,
    pub associations: BTreeMap<String, String>,
    next_window_id: u32,
    next_z_order: u32,
}

impl FileManager {
    /// Create File Manager with default `A:`, `C:`, `D:` drives and one open `C:\WINDOWS` window.
    pub fn new(edition: Win3xEdition) -> Self {
        let mut fm = Self {
            edition,
            client_rect: Rect::new(0, 0, 620, 380),
            drives: BTreeMap::new(),
            windows: Vec::new(),
            active_window_id: None,
            indicate_expandable_branches: true,
            show_status_bar: true,
            show_toolbar: edition.has_toolbar_winfile(),
            show_drivebar: true,
            minimize_on_use: false,
            save_settings_on_exit: true,
            confirmation: ConfirmationSettings::default(),
            font: WinfileFont::default(),
            associations: BTreeMap::new(),
            next_window_id: 1,
            next_z_order: 1,
        };
        fm.populate_default_drives();
        fm.populate_default_associations();
        fm.open_dir_window('C', "C:\\WINDOWS");
        fm
    }

    fn populate_default_associations(&mut self) {
        self.associations
            .insert("TXT".to_string(), "notepad.exe ^.txt".to_string());
        self.associations
            .insert("INI".to_string(), "notepad.exe ^.ini".to_string());
        self.associations
            .insert("WRI".to_string(), "write.exe ^.wri".to_string());
        self.associations
            .insert("BMP".to_string(), "pbrush.exe ^.bmp".to_string());
        self.associations
            .insert("CAL".to_string(), "calendar.exe ^.cal".to_string());
        self.associations
            .insert("CRD".to_string(), "cardfile.exe ^.crd".to_string());
        self.associations
            .insert("HLP".to_string(), "winhelp.exe ^.hlp".to_string());
    }

    fn populate_default_drives(&mut self) {
        let dt_dos = DosDateTime::new(1993, 3, 10, 6, 0, 0);
        let dt_win = DosDateTime::new(1992, 3, 10, 3, 10, 0);
        let norm = FileAttributes::file(false, false, false, true);
        let sys_ro_hid = FileAttributes::file(true, true, true, false);
        let ro = FileAttributes::file(true, false, false, false);

        // Drive A: 1.44 MB Floppy
        let mut a_root = DirNode::new("A:\\", dt_dos);
        a_root.add_file("README.TXT", 2_048, dt_win, norm);
        self.drives.insert(
            'A',
            DriveInfo {
                letter: 'A',
                label: "BOOTDISK".to_string(),
                drive_type: DriveType::Floppy,
                total_kb: 1_457,
                free_kb: 1_210,
                is_system_disk: true,
                root: a_root,
            },
        );

        // Drive C: 512 MB Fixed Disk (482,304KB free, Total 524,288KB)
        let mut c_root = DirNode::new("C:\\", dt_dos);
        c_root.add_file("IO.SYS", 40_566, dt_dos, sys_ro_hid);
        c_root.add_file("MSDOS.SYS", 38_138, dt_dos, sys_ro_hid);
        c_root.add_file("COMMAND.COM", 54_619, dt_dos, ro);
        c_root.add_file("AUTOEXEC.BAT", 312, dt_win, norm);
        c_root.add_file("CONFIG.SYS", 248, dt_win, norm);

        let mut dos_dir = DirNode::new("DOS", dt_dos);
        dos_dir.add_file("EDIT.COM", 413, dt_dos, norm);
        dos_dir.add_file("FORMAT.COM", 22_717, dt_dos, norm);
        dos_dir.add_file("HIMEM.SYS", 14_208, dt_dos, norm);
        dos_dir.add_file("EMM386.EXE", 115_294, dt_dos, norm);
        dos_dir.add_file("SMARTDRV.EXE", 42_073, dt_dos, norm);
        c_root.add_subdir(dos_dir);

        let mut win_dir = DirNode::new("WINDOWS", dt_win);
        win_dir.add_file("WIN.COM", 51_420, dt_win, norm);
        win_dir.add_file("PROGMAN.EXE", 115_312, dt_win, norm);
        win_dir.add_file("WINFILE.EXE", 146_864, dt_win, norm);
        win_dir.add_file("CONTROL.EXE", 15_872, dt_win, norm);
        win_dir.add_file("NOTEPAD.EXE", 32_736, dt_win, norm);
        win_dir.add_file("WRITE.EXE", 244_976, dt_win, norm);
        win_dir.add_file("PBRUSH.EXE", 183_376, dt_win, norm);
        win_dir.add_file("CALC.EXE", 43_072, dt_win, norm);
        win_dir.add_file("SOL.EXE", 180_688, dt_win, norm);
        win_dir.add_file("WINMINE.EXE", 27_776, dt_win, norm);
        win_dir.add_file("WIN.INI", 4_820, dt_win, norm);
        win_dir.add_file("SYSTEM.INI", 1_964, dt_win, norm);
        win_dir.add_file("PROGMAN.INI", 624, dt_win, norm);
        win_dir.add_file("README.WRI", 36_864, dt_win, norm);

        let mut sys_dir = DirNode::new("SYSTEM", dt_win);
        sys_dir.add_file("KRNL386.EXE", 75_490, dt_win, ro);
        sys_dir.add_file("USER.EXE", 264_016, dt_win, ro);
        sys_dir.add_file("GDI.EXE", 220_800, dt_win, ro);
        sys_dir.add_file("MAIN.CPL", 148_560, dt_win, norm);
        sys_dir.add_file("SHELL.DLL", 41_600, dt_win, ro);
        win_dir.add_subdir(sys_dir);

        c_root.add_subdir(win_dir);

        let temp_dir = DirNode::new("TEMP", dt_win);
        c_root.add_subdir(temp_dir);

        self.drives.insert(
            'C',
            DriveInfo {
                letter: 'C',
                label: "MS-DOS_6".to_string(),
                drive_type: DriveType::Fixed,
                total_kb: 524_288,
                free_kb: 482_304,
                is_system_disk: true,
                root: c_root,
            },
        );

        // Drive D: CD-ROM
        let mut d_root = DirNode::new("D:\\", dt_win);
        d_root.add_file("SETUP.EXE", 421_888, dt_win, ro);
        d_root.add_file("README.TXT", 12_288, dt_win, ro);
        self.drives.insert(
            'D',
            DriveInfo {
                letter: 'D',
                label: "WIN31_CD".to_string(),
                drive_type: DriveType::CdRom,
                total_kb: 650_000,
                free_kb: 0,
                is_system_disk: false,
                root: d_root,
            },
        );
    }

    /// Return the sorted drive letters shown on the drive bar (`['A', 'C', 'D']`).
    pub fn drive_bar_letters(&self) -> Vec<char> {
        self.drives.keys().copied().collect()
    }

    /// Open a new MDI directory window on the specified drive and path.
    pub fn open_dir_window(&mut self, drive: char, path: &str) -> u32 {
        let id = self.next_window_id;
        self.next_window_id += 1;
        let z = self.next_z_order;
        self.next_z_order += 1;
        let offset = ((self.windows.len() as i32) % 8) * 20;
        let rect = Rect::new(
            offset,
            offset,
            (self.client_rect.width - 40).max(320),
            (self.client_rect.height - 40).max(200),
        );
        let mut win = DirWindow::new(id, drive, path, rect, z);
        // Ensure parent components of `path` are expanded in the tree.
        let comps = split_dos_path(path);
        for i in 0..comps.len() {
            win.expanded_paths.insert(format_dos_path(drive, &comps[..i]));
        }
        self.windows.push(win);
        self.active_window_id = Some(id);
        id
    }

    pub fn active_window(&self) -> Option<&DirWindow> {
        let id = self.active_window_id?;
        self.windows.iter().find(|w| w.id == id)
    }

    pub fn active_window_mut(&mut self) -> Option<&mut DirWindow> {
        let id = self.active_window_id?;
        self.windows.iter_mut().find(|w| w.id == id)
    }

    /// Build the exact Win 3.1 / 3.11 / NT 3.51 File Manager menubar.
    pub fn menubar(&self) -> MenuBar {
        let active = self.active_window();
        let pane_mode = active
            .map(|w| w.pane_mode)
            .unwrap_or(PaneMode::TreeAndDirectory);
        let detail_mode = active
            .map(|w| w.detail_mode)
            .unwrap_or(DetailMode::AllFileDetails);
        let sort_order = active.map(|w| w.sort_order).unwrap_or(SortOrder::ByName);
        let has_selection = active.map(|w| !w.selected_files.is_empty()).unwrap_or(false);

        let file_menu = Menu::new(
            "&File",
            vec![
                MenuItem::command(cmd::FILE_OPEN, "&Open", Some("Enter")),
                MenuItem::command(cmd::FILE_MOVE, "&Move...", Some("F7"))
                    .with_enabled(has_selection),
                MenuItem::command(cmd::FILE_COPY, "&Copy...", Some("F8"))
                    .with_enabled(has_selection),
                MenuItem::command(cmd::FILE_DELETE, "&Delete...", Some("Del"))
                    .with_enabled(has_selection),
                MenuItem::command(cmd::FILE_RENAME, "Re&name...", None)
                    .with_enabled(has_selection),
                MenuItem::command(cmd::FILE_PROPERTIES, "&Properties...", Some("Alt+Enter"))
                    .with_enabled(has_selection),
                MenuItem::separator(),
                MenuItem::command(cmd::FILE_RUN, "&Run...", None),
                MenuItem::command(cmd::FILE_PRINT, "Pr&int...", None).with_enabled(has_selection),
                MenuItem::command(cmd::FILE_ASSOCIATE, "&Associate...", None),
                MenuItem::separator(),
                MenuItem::command(cmd::FILE_CREATE_DIR, "Cr&eate Directory...", None),
                MenuItem::command(cmd::FILE_SEARCH, "&Search...", None),
                MenuItem::command(cmd::FILE_SELECT_FILES, "Se&lect Files...", None),
                MenuItem::separator(),
                MenuItem::command(cmd::FILE_EXIT, "E&xit", None),
            ],
        );

        let mut disk_items = vec![
            MenuItem::command(cmd::DISK_COPY, "&Copy Disk...", None),
            MenuItem::command(cmd::DISK_LABEL, "&Label Disk...", None),
            MenuItem::separator(),
            MenuItem::command(cmd::DISK_FORMAT, "&Format Disk...", None),
            MenuItem::command(cmd::DISK_MAKE_SYSTEM, "&Make System Disk...", None),
            MenuItem::separator(),
        ];
        if self.edition.supports_network_groups() {
            disk_items.push(MenuItem::command(
                cmd::DISK_CONNECT_NET,
                "Connect &Network Drive...",
                None,
            ));
            disk_items.push(MenuItem::command(
                cmd::DISK_DISCONNECT_NET,
                "&Disconnect Network Drive...",
                None,
            ));
            disk_items.push(MenuItem::separator());
        }
        disk_items.push(MenuItem::command(
            cmd::DISK_SELECT_DRIVE,
            "&Select Drive...",
            None,
        ));
        let disk_menu = Menu::new("&Disk", disk_items);

        let tree_menu = Menu::new(
            "&Tree",
            vec![
                MenuItem::command(cmd::TREE_EXPAND_ONE, "E&xpand One Level", Some("+")),
                MenuItem::command(cmd::TREE_EXPAND_BRANCH, "Expand &Branch", Some("*")),
                MenuItem::command(cmd::TREE_EXPAND_ALL, "Expand &All", Some("Ctrl+*")),
                MenuItem::command(cmd::TREE_COLLAPSE_BRANCH, "&Collapse Branch", Some("-")),
                MenuItem::separator(),
                MenuItem::command(
                    cmd::TREE_INDICATE_EXPANDABLE,
                    "&Indicate Expandable Branches",
                    None,
                )
                .with_checked(self.indicate_expandable_branches),
            ],
        );

        let view_menu = Menu::new(
            "&View",
            vec![
                MenuItem::command(cmd::VIEW_TREE_AND_DIR, "T&ree and Directory", None)
                    .with_checked(pane_mode == PaneMode::TreeAndDirectory),
                MenuItem::command(cmd::VIEW_TREE_ONLY, "Tr&ee Only", None)
                    .with_checked(pane_mode == PaneMode::TreeOnly),
                MenuItem::command(cmd::VIEW_DIR_ONLY, "Directory &Only", None)
                    .with_checked(pane_mode == PaneMode::DirectoryOnly),
                MenuItem::separator(),
                MenuItem::command(cmd::VIEW_SPLIT, "Sp&lit", None),
                MenuItem::separator(),
                MenuItem::command(cmd::VIEW_NAME, "&Name", None)
                    .with_checked(matches!(detail_mode, DetailMode::Name)),
                MenuItem::command(cmd::VIEW_ALL_DETAILS, "&All File Details", None)
                    .with_checked(matches!(detail_mode, DetailMode::AllFileDetails)),
                MenuItem::command(cmd::VIEW_PARTIAL_DETAILS, "&Partial Details...", None)
                    .with_checked(matches!(detail_mode, DetailMode::PartialDetails(_))),
                MenuItem::separator(),
                MenuItem::command(cmd::VIEW_SORT_NAME, "&Sort by Name", None)
                    .with_checked(sort_order == SortOrder::ByName),
                MenuItem::command(cmd::VIEW_SORT_TYPE, "Sort by &Type", None)
                    .with_checked(sort_order == SortOrder::ByType),
                MenuItem::command(cmd::VIEW_SORT_SIZE, "Sort by Si&ze", None)
                    .with_checked(sort_order == SortOrder::BySize),
                MenuItem::command(cmd::VIEW_SORT_DATE, "Sort by &Date", None)
                    .with_checked(sort_order == SortOrder::ByDate),
                MenuItem::separator(),
                MenuItem::command(cmd::VIEW_BY_FILE_TYPE, "&By File Type...", None),
            ],
        );

        let mut opt_items = vec![
            MenuItem::command(cmd::OPT_CONFIRMATION, "&Confirmation...", None),
            MenuItem::command(cmd::OPT_FONT, "&Font...", None),
            MenuItem::separator(),
        ];
        if self.edition.has_toolbar_winfile() {
            opt_items.push(
                MenuItem::command(cmd::OPT_TOOLBAR, "&Toolbar", None)
                    .with_checked(self.show_toolbar),
            );
            opt_items.push(
                MenuItem::command(cmd::OPT_DRIVEBAR, "&Drivebar", None)
                    .with_checked(self.show_drivebar),
            );
        }
        opt_items.push(
            MenuItem::command(cmd::OPT_STATUS_BAR, "&Status Bar", None)
                .with_checked(self.show_status_bar),
        );
        opt_items.push(MenuItem::separator());
        opt_items.push(
            MenuItem::command(cmd::OPT_MINIMIZE_ON_USE, "&Minimize on Use", None)
                .with_checked(self.minimize_on_use),
        );
        opt_items.push(
            MenuItem::command(cmd::OPT_SAVE_SETTINGS, "&Save Settings on Exit", None)
                .with_checked(self.save_settings_on_exit),
        );
        let options_menu = Menu::new("&Options", opt_items);

        let mut win_items = vec![
            MenuItem::command(cmd::WIN_NEW_WINDOW, "&New Window", None),
            MenuItem::command(cmd::WIN_CASCADE, "&Cascade", Some("Shift+F5")),
        ];
        if self.edition.has_toolbar_winfile() {
            win_items.push(MenuItem::command(
                cmd::WIN_TILE_HORIZ,
                "Tile &Horizontally",
                None,
            ));
            win_items.push(MenuItem::command(
                cmd::WIN_TILE_VERT,
                "Tile &Vertically",
                Some("Shift+F4"),
            ));
        } else {
            win_items.push(MenuItem::command(cmd::WIN_TILE, "&Tile", Some("Shift+F4")));
        }
        win_items.push(MenuItem::command(
            cmd::WIN_ARRANGE_ICONS,
            "&Arrange Icons",
            None,
        ));
        win_items.push(MenuItem::command(cmd::WIN_REFRESH, "&Refresh", Some("F5")));
        if !self.windows.is_empty() {
            win_items.push(MenuItem::separator());
            for (idx, w) in self.windows.iter().take(9).enumerate() {
                let label = format!("&{} {}", idx + 1, w.title());
                win_items.push(
                    MenuItem::command(cmd::WIN_DIR_BASE + idx as u16, &label, None)
                        .with_checked(self.active_window_id == Some(w.id)),
                );
            }
        }
        let window_menu = Menu::new("&Window", win_items);

        let help_menu = Menu::new(
            "&Help",
            vec![
                MenuItem::command(cmd::HELP_CONTENTS, "&Contents", None),
                MenuItem::command(cmd::HELP_SEARCH, "&Search for Help on...", None),
                MenuItem::command(cmd::HELP_HOW_TO_USE, "&How to Use Help", None),
                MenuItem::separator(),
                MenuItem::command(cmd::HELP_ABOUT, "&About File Manager...", None),
            ],
        );

        MenuBar {
            menus: vec![
                file_menu,
                disk_menu,
                tree_menu,
                view_menu,
                options_menu,
                window_menu,
                help_menu,
            ],
        }
    }

    /// Switch the active directory window to another drive (e.g. clicking `'A'` on the drive bar).
    pub fn select_drive(&mut self, drive: char) -> bool {
        let d = drive.to_ascii_uppercase();
        if !self.drives.contains_key(&d) {
            return false;
        }
        if let Some(win) = self.active_window_mut() {
            win.drive = d;
            win.current_path = format!("{}:\\", d);
            win.expanded_paths.clear();
            win.expanded_paths.insert(win.current_path.clone());
            win.selected_files.clear();
            true
        } else {
            self.open_dir_window(d, &format!("{}:\\", d));
            true
        }
    }

    /// Navigate the active directory window to a specific path on its current drive.
    pub fn navigate_to(&mut self, path: &str) -> bool {
        let Some(drive) = self.active_window().map(|w| w.drive) else {
            return false;
        };
        let target_drive = if path.len() >= 2 && path.as_bytes()[1] == b':' {
            path.as_bytes()[0].to_ascii_uppercase() as char
        } else {
            drive
        };
        let Some(drv) = self.drives.get(&target_drive) else {
            return false;
        };
        if drv.resolve_dir(path).is_none() {
            return false;
        }
        let comps = split_dos_path(path);
        let canonical = format_dos_path(target_drive, &comps);
        if let Some(win) = self.active_window_mut() {
            win.drive = target_drive;
            win.current_path = canonical;
            for i in 0..comps.len() {
                win.expanded_paths
                    .insert(format_dos_path(target_drive, &comps[..i]));
            }
            win.selected_files.clear();
            return true;
        }
        false
    }

    /// Execute a File Manager menu command ID.
    pub fn execute_command(&mut self, command_id: u16) -> WinfileAction {
        match command_id {
            cmd::FILE_EXIT => WinfileAction::Exit,
            cmd::FILE_OPEN => {
                let first_sel = self
                    .active_window()
                    .and_then(|w| w.selected_files.iter().next().cloned());
                if let Some(name) = first_sel {
                    let cur = self
                        .active_window()
                        .map(|w| w.current_path.clone())
                        .unwrap_or_default();
                    let full = if cur.ends_with('\\') {
                        format!("{}{}", cur, name)
                    } else {
                        format!("{}\\{}", cur, name)
                    };
                    if self.navigate_to(&full) {
                        return WinfileAction::None;
                    }
                    return WinfileAction::OpenFile(full);
                }
                WinfileAction::None
            }
            cmd::TREE_EXPAND_ONE => {
                self.expand_one_level();
                WinfileAction::None
            }
            cmd::TREE_EXPAND_BRANCH => {
                self.expand_branch();
                WinfileAction::None
            }
            cmd::TREE_EXPAND_ALL => {
                self.expand_all();
                WinfileAction::None
            }
            cmd::TREE_COLLAPSE_BRANCH => {
                self.collapse_branch();
                WinfileAction::None
            }
            cmd::TREE_INDICATE_EXPANDABLE => {
                self.indicate_expandable_branches = !self.indicate_expandable_branches;
                WinfileAction::None
            }
            cmd::VIEW_TREE_AND_DIR => {
                if let Some(w) = self.active_window_mut() {
                    w.pane_mode = PaneMode::TreeAndDirectory;
                }
                WinfileAction::None
            }
            cmd::VIEW_TREE_ONLY => {
                if let Some(w) = self.active_window_mut() {
                    w.pane_mode = PaneMode::TreeOnly;
                }
                WinfileAction::None
            }
            cmd::VIEW_DIR_ONLY => {
                if let Some(w) = self.active_window_mut() {
                    w.pane_mode = PaneMode::DirectoryOnly;
                }
                WinfileAction::None
            }
            cmd::VIEW_NAME => {
                if let Some(w) = self.active_window_mut() {
                    w.detail_mode = DetailMode::Name;
                }
                WinfileAction::None
            }
            cmd::VIEW_ALL_DETAILS => {
                if let Some(w) = self.active_window_mut() {
                    w.detail_mode = DetailMode::AllFileDetails;
                }
                WinfileAction::None
            }
            cmd::VIEW_PARTIAL_DETAILS => {
                if let Some(w) = self.active_window_mut() {
                    w.detail_mode = DetailMode::PartialDetails(PartialDetailsFlags::default());
                }
                WinfileAction::PromptDialog("Partial Details")
            }
            cmd::VIEW_SORT_NAME => {
                if let Some(w) = self.active_window_mut() {
                    w.sort_order = SortOrder::ByName;
                }
                WinfileAction::None
            }
            cmd::VIEW_SORT_TYPE => {
                if let Some(w) = self.active_window_mut() {
                    w.sort_order = SortOrder::ByType;
                }
                WinfileAction::None
            }
            cmd::VIEW_SORT_SIZE => {
                if let Some(w) = self.active_window_mut() {
                    w.sort_order = SortOrder::BySize;
                }
                WinfileAction::None
            }
            cmd::VIEW_SORT_DATE => {
                if let Some(w) = self.active_window_mut() {
                    w.sort_order = SortOrder::ByDate;
                }
                WinfileAction::None
            }
            cmd::OPT_STATUS_BAR => {
                self.show_status_bar = !self.show_status_bar;
                WinfileAction::None
            }
            cmd::OPT_TOOLBAR => {
                self.show_toolbar = !self.show_toolbar;
                WinfileAction::None
            }
            cmd::OPT_DRIVEBAR => {
                self.show_drivebar = !self.show_drivebar;
                WinfileAction::None
            }
            cmd::OPT_MINIMIZE_ON_USE => {
                self.minimize_on_use = !self.minimize_on_use;
                WinfileAction::None
            }
            cmd::OPT_SAVE_SETTINGS => {
                self.save_settings_on_exit = !self.save_settings_on_exit;
                WinfileAction::None
            }
            cmd::WIN_NEW_WINDOW => {
                let (d, p) = self
                    .active_window()
                    .map(|w| (w.drive, w.current_path.clone()))
                    .unwrap_or(('C', "C:\\".to_string()));
                self.open_dir_window(d, &p);
                WinfileAction::None
            }
            cmd::WIN_CASCADE => {
                self.cascade_windows();
                WinfileAction::None
            }
            cmd::WIN_TILE | cmd::WIN_TILE_HORIZ | cmd::WIN_TILE_VERT => {
                self.tile_windows();
                WinfileAction::None
            }
            id if (cmd::WIN_DIR_BASE..cmd::WIN_DIR_BASE + 9).contains(&id) => {
                let idx = (id - cmd::WIN_DIR_BASE) as usize;
                if let Some(wid) = self.windows.get(idx).map(|w| w.id) {
                    self.active_window_id = Some(wid);
                }
                WinfileAction::None
            }
            _ => WinfileAction::None,
        }
    }

    /// `Tree -> Expand One Level` (`+`): expand the currently selected directory in the active window.
    pub fn expand_one_level(&mut self) {
        if let Some(w) = self.active_window_mut() {
            let cur = w.current_path.clone();
            w.expanded_paths.insert(cur);
        }
    }

    /// `Tree -> Expand Branch` (`*`): recursively expand the currently selected directory and all descendants.
    pub fn expand_branch(&mut self) {
        let Some((drive, cur_path)) = self
            .active_window()
            .map(|w| (w.drive, w.current_path.clone()))
        else {
            return;
        };
        let mut to_add = Vec::new();
        if let Some(drv) = self.drives.get(&drive) {
            if let Some(node) = drv.resolve_dir(&cur_path) {
                collect_branch_paths(drive, &split_dos_path(&cur_path), node, &mut to_add);
            }
        }
        if let Some(w) = self.active_window_mut() {
            for p in to_add {
                w.expanded_paths.insert(p);
            }
        }
    }

    /// `Tree -> Expand All` (`Ctrl+*`): expand every directory on the active drive.
    pub fn expand_all(&mut self) {
        let Some(drive) = self.active_window().map(|w| w.drive) else {
            return;
        };
        let mut to_add = Vec::new();
        if let Some(drv) = self.drives.get(&drive) {
            collect_branch_paths(drive, &[], &drv.root, &mut to_add);
        }
        if let Some(w) = self.active_window_mut() {
            for p in to_add {
                w.expanded_paths.insert(p);
            }
        }
    }

    /// `Tree -> Collapse Branch` (`-`): collapse the currently selected directory and its descendants.
    pub fn collapse_branch(&mut self) {
        if let Some(w) = self.active_window_mut() {
            let cur = w.current_path.clone();
            let prefix = if cur.ends_with('\\') {
                cur.clone()
            } else {
                format!("{}\\", cur)
            };
            w.expanded_paths
                .retain(|p| p != &cur && !p.starts_with(&prefix));
        }
    }

    /// Compute the visible directory tree rows for the active window's left pane.
    pub fn visible_tree_rows(&self) -> Vec<TreeRow> {
        let Some(win) = self.active_window() else {
            return Vec::new();
        };
        let Some(drv) = self.drives.get(&win.drive) else {
            return Vec::new();
        };
        let mut rows = Vec::new();
        self.build_tree_rows(win, &drv.root, &[], 0, &mut rows);
        rows
    }

    fn build_tree_rows(
        &self,
        win: &DirWindow,
        node: &DirNode,
        comps: &[String],
        depth: usize,
        out: &mut Vec<TreeRow>,
    ) {
        let path = format_dos_path(win.drive, comps);
        let has_children = !node.subdirs.is_empty();
        let is_expanded = win.expanded_paths.contains(&path);
        let indicator = if self.indicate_expandable_branches && has_children {
            if is_expanded {
                '-'
            } else {
                '+'
            }
        } else {
            ' '
        };
        let display_name = if depth == 0 {
            format!("{}:\\", win.drive)
        } else {
            node.name.clone()
        };
        out.push(TreeRow {
            path: path.clone(),
            name: display_name,
            depth,
            has_children,
            is_expanded,
            indicator,
            is_selected: win.current_path.eq_ignore_ascii_case(&path),
        });
        if is_expanded {
            let mut sorted_subs: Vec<&DirNode> = node.subdirs.iter().collect();
            sorted_subs.sort_by(|a, b| a.name.cmp(&b.name));
            for sub in sorted_subs {
                let mut child_comps = comps.to_vec();
                child_comps.push(sub.name.clone());
                self.build_tree_rows(win, sub, &child_comps, depth + 1, out);
            }
        }
    }

    /// Return the filtered and sorted entries for the active directory window's right pane.
    pub fn visible_entries(&self) -> Vec<FsEntry> {
        let Some(win) = self.active_window() else {
            return Vec::new();
        };
        let Some(drv) = self.drives.get(&win.drive) else {
            return Vec::new();
        };
        let Some(node) = drv.resolve_dir(&win.current_path) else {
            return Vec::new();
        };

        let mut dirs: Vec<FsEntry> = Vec::new();
        if win.filter.directories {
            for sub in &node.subdirs {
                dirs.push(FsEntry::dir(&sub.name, sub.modified));
            }
            dirs.sort_by(|a, b| a.name.cmp(&b.name));
        }

        let mut files: Vec<FsEntry> = node
            .files
            .iter()
            .filter(|f| self.matches_filter(f, &win.filter))
            .cloned()
            .collect();

        match win.sort_order {
            SortOrder::ByName => files.sort_by(|a, b| a.name.cmp(&b.name)),
            SortOrder::ByType => {
                files.sort_by(|a, b| a.extension().cmp(b.extension()).then(a.name.cmp(&b.name)))
            }
            SortOrder::BySize => {
                files.sort_by(|a, b| b.size.cmp(&a.size).then(a.name.cmp(&b.name)))
            }
            SortOrder::ByDate => {
                files.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.name.cmp(&b.name)))
            }
        }

        dirs.extend(files);
        dirs
    }

    fn matches_filter(&self, entry: &FsEntry, filter: &FileTypeFilter) -> bool {
        if (entry.attrs.hidden || entry.attrs.system) && !filter.show_hidden_system {
            return false;
        }
        if !wildcard_match(&filter.pattern, &entry.name) {
            return false;
        }
        let is_prog = entry.is_program();
        let is_doc = self.associations.contains_key(entry.extension());
        if is_prog {
            filter.programs
        } else if is_doc {
            filter.documents
        } else {
            filter.other_files
        }
    }

    /// Format the two-part File Manager status bar:
    /// Left:  `"C: 482,304KB free, Total 524,288KB"`
    /// Right: `"Total 12 file(s) (1,048,576 bytes)"` (or `"Selected N file(s) (X bytes)"`).
    pub fn status_bar_text(&self) -> (String, String) {
        let Some(win) = self.active_window() else {
            return (String::new(), String::new());
        };
        let left = self
            .drives
            .get(&win.drive)
            .map(|d| d.format_free_space_status())
            .unwrap_or_default();

        let entries = self.visible_entries();
        let file_entries: Vec<&FsEntry> = entries
            .iter()
            .filter(|e| !e.attrs.directory)
            .collect();

        let right = if !win.selected_files.is_empty() {
            let mut count = 0usize;
            let mut bytes = 0u64;
            for f in &file_entries {
                if win.selected_files.contains(&f.name) {
                    count += 1;
                    bytes += f.size;
                }
            }
            format!(
                "Selected {} file(s) ({} bytes)",
                count,
                format_thousands(bytes)
            )
        } else {
            let total_bytes: u64 = file_entries.iter().map(|f| f.size).sum();
            format!(
                "Total {} file(s) ({} bytes)",
                file_entries.len(),
                format_thousands(total_bytes)
            )
        };
        (left, right)
    }

    /// `File -> Select Files...`: select all files in the current directory matching `pattern`.
    pub fn select_files_by_pattern(&mut self, pattern: &str) -> usize {
        let entries = self.visible_entries();
        let matched: Vec<String> = entries
            .into_iter()
            .filter(|e| !e.attrs.directory && wildcard_match(pattern, &e.name))
            .map(|e| e.name)
            .collect();
        let count = matched.len();
        if let Some(win) = self.active_window_mut() {
            for name in matched {
                win.selected_files.insert(name);
            }
        }
        count
    }

    /// `File -> Create Directory...` in the active directory.
    pub fn create_directory(&mut self, name: &str, now: DosDateTime) -> bool {
        let dos_name = format_dos_83(name);
        let Some((drive, path)) = self
            .active_window()
            .map(|w| (w.drive, w.current_path.clone()))
        else {
            return false;
        };
        let Some(drv) = self.drives.get_mut(&drive) else {
            return false;
        };
        let Some(dir) = drv.resolve_dir_mut(&path) else {
            return false;
        };
        if dir.find_subdir(&dos_name).is_some() {
            return false;
        }
        dir.add_subdir(DirNode::new(&dos_name, now));
        true
    }

    /// `File -> Rename...` a file in the active directory.
    pub fn rename_file(&mut self, old_name: &str, new_name: &str) -> bool {
        let new_dos = format_dos_83(new_name);
        let Some((drive, path)) = self
            .active_window()
            .map(|w| (w.drive, w.current_path.clone()))
        else {
            return false;
        };
        let Some(drv) = self.drives.get_mut(&drive) else {
            return false;
        };
        let Some(dir) = drv.resolve_dir_mut(&path) else {
            return false;
        };
        if dir.files.iter().any(|f| f.name.eq_ignore_ascii_case(&new_dos)) {
            return false;
        }
        if let Some(f) = dir
            .files
            .iter_mut()
            .find(|f| f.name.eq_ignore_ascii_case(old_name))
        {
            f.name = new_dos;
            return true;
        }
        false
    }

    /// `File -> Delete...` selected files in the active directory.
    pub fn delete_selected_files(&mut self) -> usize {
        let Some((drive, path, selected)) = self
            .active_window()
            .map(|w| (w.drive, w.current_path.clone(), w.selected_files.clone()))
        else {
            return 0;
        };
        if selected.is_empty() {
            return 0;
        }
        let Some(drv) = self.drives.get_mut(&drive) else {
            return 0;
        };
        let Some(dir) = drv.resolve_dir_mut(&path) else {
            return 0;
        };
        let before = dir.files.len();
        dir.files.retain(|f| !selected.contains(&f.name));
        let deleted = before - dir.files.len();
        if let Some(w) = self.active_window_mut() {
            w.selected_files.clear();
        }
        deleted
    }

    /// `File -> Search...`: recursively search for files matching `pattern` under `start_path`.
    pub fn search_files(&self, pattern: &str, start_path: &str, recursive: bool) -> Vec<String> {
        let drive = if start_path.len() >= 2 && start_path.as_bytes()[1] == b':' {
            start_path.as_bytes()[0].to_ascii_uppercase() as char
        } else {
            self.active_window().map(|w| w.drive).unwrap_or('C')
        };
        let Some(drv) = self.drives.get(&drive) else {
            return Vec::new();
        };
        let Some(node) = drv.resolve_dir(start_path) else {
            return Vec::new();
        };
        let mut results = Vec::new();
        let comps = split_dos_path(start_path);
        search_recursive(drive, &comps, node, pattern, recursive, &mut results);
        results
    }

    /// `Disk -> Label Disk...`: change the volume label of a drive (max 11 chars).
    pub fn label_disk(&mut self, drive: char, label: &str) -> bool {
        let d = drive.to_ascii_uppercase();
        let Some(drv) = self.drives.get_mut(&d) else {
            return false;
        };
        if drv.drive_type == DriveType::CdRom {
            return false;
        }
        drv.label = label.trim().to_ascii_uppercase().chars().take(11).collect();
        true
    }

    /// Cascade all open directory windows.
    pub fn cascade_windows(&mut self) {
        let step = 22;
        let w = (self.client_rect.width * 3 / 4).max(240);
        let h = (self.client_rect.height * 7 / 10).max(160);
        for (i, win) in self.windows.iter_mut().enumerate() {
            let slot = (i % 6) as i32;
            win.window_state = MdiWindowState::Normal;
            win.rect = Rect::new(slot * step, slot * step, w, h);
            win.restored_rect = win.rect;
        }
    }

    /// Tile all open directory windows horizontally (default Win 3.1 File Manager tile).
    pub fn tile_windows(&mut self) {
        let count = self.windows.len();
        if count == 0 {
            return;
        }
        let row_h = self.client_rect.height / count as i32;
        for (i, win) in self.windows.iter_mut().enumerate() {
            let y = (i as i32) * row_h;
            let h = if i + 1 == count {
                self.client_rect.height - y
            } else {
                row_h
            };
            win.window_state = MdiWindowState::Normal;
            win.rect = Rect::new(0, y, self.client_rect.width, h);
            win.restored_rect = win.rect;
        }
    }

    /// Serialize `WINFILE.INI` (`[Settings]`).
    pub fn serialize_ini(&self) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "[Settings]");
        let _ = writeln!(
            out,
            "Save Settings={}",
            if self.save_settings_on_exit { 1 } else { 0 }
        );
        let _ = writeln!(out, "StatusBar={}", if self.show_status_bar { 1 } else { 0 });
        let _ = writeln!(out, "Toolbar={}", if self.show_toolbar { 1 } else { 0 });
        let _ = writeln!(out, "Drivebar={}", if self.show_drivebar { 1 } else { 0 });
        let _ = writeln!(
            out,
            "MinOnRun={}",
            if self.minimize_on_use { 1 } else { 0 }
        );
        let _ = writeln!(
            out,
            "ConfirmDelete={}",
            if self.confirmation.file_delete { 1 } else { 0 }
        );
        let _ = writeln!(
            out,
            "ConfirmSubDel={}",
            if self.confirmation.directory_delete {
                1
            } else {
                0
            }
        );
        let _ = writeln!(
            out,
            "ConfirmReplace={}",
            if self.confirmation.file_replace { 1 } else { 0 }
        );
        let _ = writeln!(
            out,
            "ConfirmMouse={}",
            if self.confirmation.mouse_action { 1 } else { 0 }
        );
        let _ = writeln!(
            out,
            "ConfirmFormat={}",
            if self.confirmation.disk_commands {
                1
            } else {
                0
            }
        );
        let _ = writeln!(out, "Face={}", self.font.face);
        let _ = writeln!(out, "Size={}", self.font.size_pt);
        let _ = writeln!(out, "LowerCase={}", if self.font.lowercase { 1 } else { 0 });
        out
    }
}

fn collect_branch_paths(drive: char, comps: &[String], node: &DirNode, out: &mut Vec<String>) {
    out.push(format_dos_path(drive, comps));
    for sub in &node.subdirs {
        let mut child_comps = comps.to_vec();
        child_comps.push(sub.name.clone());
        collect_branch_paths(drive, &child_comps, sub, out);
    }
}

fn search_recursive(
    drive: char,
    comps: &[String],
    node: &DirNode,
    pattern: &str,
    recursive: bool,
    out: &mut Vec<String>,
) {
    let dir_path = format_dos_path(drive, comps);
    for f in &node.files {
        if wildcard_match(pattern, &f.name) {
            let full = if dir_path.ends_with('\\') {
                format!("{}{}", dir_path, f.name)
            } else {
                format!("{}\\{}", dir_path, f.name)
            };
            out.push(full);
        }
    }
    if recursive {
        for sub in &node.subdirs {
            let mut child_comps = comps.to_vec();
            child_comps.push(sub.name.clone());
            search_recursive(drive, &child_comps, sub, pattern, recursive, out);
        }
    }
}
