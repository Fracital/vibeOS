//! Virtual Windows filesystem, drives, Recycle Bin, Quick Access / Home,
//! Libraries, and Network model backing Explorer shell pages.

use std::collections::BTreeMap;

use super::types::{
    basename_win_path, join_win_path, normalize_win_path, parent_win_path, DriveInfo, DriveKind,
    ExplorerPageKind, IconKind, LibraryKind, UserFolderKind, WindowsEdition,
};

/// A file or directory stored in the virtual Windows filesystem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VfsEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub date_modified: String,
    pub is_hidden: bool,
    pub is_readonly: bool,
    pub preview_text: Option<String>,
}

impl VfsEntry {
    pub fn item_type(&self) -> String {
        if self.is_dir {
            return "File folder".to_string();
        }
        let ext = match self.name.rfind('.') {
            Some(pos) if pos + 1 < self.name.len() => self.name[pos + 1..].to_ascii_lowercase(),
            _ => return "File".to_string(),
        };
        match ext.as_str() {
            "txt" => "Text Document".to_string(),
            "exe" => "Application".to_string(),
            "dll" => "Application extension".to_string(),
            "sys" => "System file".to_string(),
            "ini" | "cfg" => "Configuration settings".to_string(),
            "bat" | "cmd" => "Windows Batch File".to_string(),
            "jpg" | "jpeg" => "JPEG image".to_string(),
            "png" => "PNG image".to_string(),
            "bmp" => "Bitmap image".to_string(),
            "mp3" => "MP3 Format Sound".to_string(),
            "wav" => "Wave Sound".to_string(),
            "mp4" => "MP4 Video".to_string(),
            "zip" => "Compressed (zipped) Folder".to_string(),
            "docx" => "Microsoft Word Document".to_string(),
            "xlsx" => "Microsoft Excel Worksheet".to_string(),
            "pdf" => "PDF Document".to_string(),
            "url" => "Internet Shortcut".to_string(),
            other => format!("{} File", other.to_ascii_uppercase()),
        }
    }

    pub fn icon(&self) -> IconKind {
        if self.is_dir {
            return IconKind::Folder;
        }
        let ext = match self.name.rfind('.') {
            Some(pos) if pos + 1 < self.name.len() => self.name[pos + 1..].to_ascii_lowercase(),
            _ => return IconKind::FileGeneric,
        };
        match ext.as_str() {
            "txt" | "docx" | "pdf" | "xlsx" => IconKind::FileText,
            "exe" | "bat" | "cmd" => IconKind::FileExe,
            "dll" => IconKind::FileDll,
            "sys" => IconKind::FileSystem,
            "ini" | "cfg" => IconKind::FileIni,
            "jpg" | "jpeg" | "png" | "bmp" => IconKind::FileImage,
            "mp3" | "wav" => IconKind::FileAudio,
            "mp4" | "avi" => IconKind::FileVideo,
            "zip" => IconKind::FileArchive,
            _ => IconKind::FileGeneric,
        }
    }
}

/// An item currently inside the Recycle Bin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecycleBinEntry {
    pub id: String,
    pub name: String,
    pub original_location: String,
    pub original_path: String,
    pub date_deleted: String,
    pub size_bytes: u64,
    pub item_type: String,
    pub icon: IconKind,
    pub is_dir: bool,
    pub saved_entries: Vec<VfsEntry>,
}

/// A recent file entry shown on Win10 Quick access / Win11 Home.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentFileEntry {
    pub path: String,
    pub name: String,
    pub folder_label: String,
    pub date_modified: String,
    pub size_bytes: u64,
    pub icon: IconKind,
    pub item_type: String,
}

/// A discovered machine or share shown in Network Neighborhood / My Network Places / Network.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkNode {
    pub id: String,
    pub name: String,
    pub item_type: String,
    pub group: String,
    pub comments: String,
    pub icon: IconKind,
}

/// Full shell data model for one Explorer instance.
#[derive(Debug, Clone)]
pub struct ShellModel {
    pub edition: WindowsEdition,
    pub drives: Vec<DriveInfo>,
    /// Case-insensitive key (lowercased normalized path) -> `VfsEntry`.
    entries: BTreeMap<String, VfsEntry>,
    pub recycle_bin: Vec<RecycleBinEntry>,
    pub pinned_folders: Vec<ExplorerPageKind>,
    pub recent_files: Vec<RecentFileEntry>,
    pub network_nodes: Vec<NetworkNode>,
    next_recycle_seq: u64,
}

impl ShellModel {
    /// Create a realistic pre-populated Windows filesystem & shell environment for `edition`.
    pub fn new(edition: WindowsEdition) -> Self {
        let drives = default_drives_for_edition(edition);
        let mut model = Self {
            edition,
            drives,
            entries: BTreeMap::new(),
            recycle_bin: Vec::new(),
            pinned_folders: vec![
                ExplorerPageKind::UserProfile(UserFolderKind::Desktop),
                ExplorerPageKind::UserProfile(UserFolderKind::Downloads),
                ExplorerPageKind::UserProfile(UserFolderKind::Documents),
                ExplorerPageKind::UserProfile(UserFolderKind::Pictures),
            ],
            recent_files: Vec::new(),
            network_nodes: default_network_nodes(edition),
            next_recycle_seq: 1,
        };
        model.seed_filesystem();
        model.seed_recent_files();
        model.seed_recycle_bin();
        model
    }

    fn key(path: &str) -> String {
        normalize_win_path(path).to_ascii_lowercase()
    }

    fn insert_dir(&mut self, path: &str, date: &str, hidden: bool) {
        let norm = normalize_win_path(path);
        let name = basename_win_path(&norm);
        self.entries.insert(
            Self::key(&norm),
            VfsEntry {
                path: norm,
                name,
                is_dir: true,
                size_bytes: 0,
                date_modified: date.to_string(),
                is_hidden: hidden,
                is_readonly: false,
                preview_text: None,
            },
        );
    }

    fn insert_file(
        &mut self,
        path: &str,
        size_bytes: u64,
        date: &str,
        hidden: bool,
        preview: Option<&str>,
    ) {
        let norm = normalize_win_path(path);
        let name = basename_win_path(&norm);
        self.entries.insert(
            Self::key(&norm),
            VfsEntry {
                path: norm,
                name,
                is_dir: false,
                size_bytes,
                date_modified: date.to_string(),
                is_hidden: hidden,
                is_readonly: false,
                preview_text: preview.map(|s| s.to_string()),
            },
        );
    }

    fn seed_filesystem(&mut self) {
        let ed = self.edition;
        let date = edition_default_date(ed);

        // Drive roots
        let drive_roots: Vec<String> = self.drives.iter().map(|d| d.root_path()).collect();
        for root in drive_roots {
            self.insert_dir(&root, date, false);
        }

        // Core Windows directories
        let win_dir = if ed == WindowsEdition::WinNt4 {
            "C:\\WINNT"
        } else {
            "C:\\Windows"
        };
        self.insert_dir(win_dir, date, false);
        self.insert_dir(&format!("{}\\System32", win_dir), date, false);
        self.insert_dir(&format!("{}\\System32\\drivers", win_dir), date, false);
        self.insert_dir(&format!("{}\\Fonts", win_dir), date, false);
        self.insert_dir(&format!("{}\\Help", win_dir), date, false);
        self.insert_dir(&format!("{}\\Media", win_dir), date, false);
        self.insert_dir("C:\\Program Files", date, false);
        self.insert_dir("C:\\Program Files\\Internet Explorer", date, false);
        self.insert_dir("C:\\Program Files\\Windows Media Player", date, false);
        self.insert_dir("C:\\Program Files\\Common Files", date, false);
        self.insert_dir("C:\\Temp", date, false);

        // Classic boot files on 95-XP
        if ed <= WindowsEdition::WinXp {
            self.insert_file("C:\\autoexec.bat", 128, date, false, Some("@ECHO OFF\nPATH=C:\\Windows;C:\\Windows\\System32"));
            self.insert_file("C:\\boot.ini", 211, date, true, Some("[boot loader]\ntimeout=30\ndefault=multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS"));
        }

        // Core Windows binaries
        self.insert_file(&format!("{}\\explorer.exe", win_dir), 2_871_808, date, false, None);
        self.insert_file(&format!("{}\\notepad.exe", win_dir), 201_216, date, false, None);
        self.insert_file(&format!("{}\\win.ini", win_dir), 482, date, false, Some("[fonts]\n[extensions]\n[mci extensions]"));
        self.insert_file(&format!("{}\\system.ini", win_dir), 227, date, false, Some("[386Enh]\nwoafont=dosapp.fon"));

        // System32 files
        self.insert_file(&format!("{}\\System32\\cmd.exe", win_dir), 388_608, date, false, None);
        self.insert_file(&format!("{}\\System32\\calc.exe", win_dir), 114_688, date, false, None);
        self.insert_file(&format!("{}\\System32\\kernel32.dll", win_dir), 1_048_576, date, false, None);
        self.insert_file(&format!("{}\\System32\\user32.dll", win_dir), 1_572_864, date, false, None);
        self.insert_file(&format!("{}\\System32\\shell32.dll", win_dir), 7_340_032, date, false, None);
        self.insert_file(&format!("{}\\System32\\ntdll.dll", win_dir), 1_966_080, date, false, None);

        // Also mirror C:\Windows\System32 if NT4 so navigation to C:\Windows\System32 works smoothly
        if ed == WindowsEdition::WinNt4 {
            self.insert_dir("C:\\Windows", date, false);
            self.insert_dir("C:\\Windows\\System32", date, false);
            self.insert_file("C:\\Windows\\System32\\cmd.exe", 235_008, date, false, None);
        }

        // User profile hierarchy
        let profile = ed.user_profile_root();
        if let Some(parent) = parent_win_path(profile) {
            self.insert_dir(&parent, date, false);
            if let Some(grandparent) = parent_win_path(&parent) {
                self.insert_dir(&grandparent, date, false);
            }
        }
        self.insert_dir(profile, date, false);

        for folder in UserFolderKind::all() {
            let fpath = folder.fs_path(ed);
            self.insert_dir(&fpath, date, false);
        }

        // Sample user files
        let docs = UserFolderKind::Documents.fs_path(ed);
        self.insert_file(
            &join_win_path(&docs, "Readme.txt"),
            25_088,
            date,
            false,
            Some("Welcome to Windows Explorer.\nThis document verifies Details and Preview pane rendering."),
        );
        self.insert_file(
            &join_win_path(&docs, "Notes.txt"),
            4_096,
            date,
            false,
            Some("Project notes and checklist."),
        );
        self.insert_file(
            &join_win_path(&docs, "Budget.xlsx"),
            48_128,
            date,
            false,
            None,
        );
        self.insert_dir(&join_win_path(&docs, "Projects"), date, false);
        self.insert_file(
            &join_win_path(&docs, "desktop.ini"),
            282,
            date,
            true,
            Some("[.ShellClassInfo]\nLocalizedResourceName=@%SystemRoot%\\system32\\shell32.dll,-21770"),
        );

        let dl = UserFolderKind::Downloads.fs_path(ed);
        self.insert_file(&join_win_path(&dl, "Setup.exe"), 4_718_592, date, false, None);
        self.insert_file(&join_win_path(&dl, "Archive.zip"), 1_572_864, date, false, None);

        let pics = UserFolderKind::Pictures.fs_path(ed);
        self.insert_file(&join_win_path(&pics, "Bliss.jpg"), 614_400, date, false, None);
        self.insert_file(&join_win_path(&pics, "Screenshot.png"), 327_680, date, false, None);

        let music = UserFolderKind::Music.fs_path(ed);
        self.insert_file(&join_win_path(&music, "Startup.wav"), 424_960, date, false, None);
        self.insert_file(&join_win_path(&music, "Track01.mp3"), 3_670_016, date, false, None);

        let videos = UserFolderKind::Videos.fs_path(ed);
        self.insert_file(&join_win_path(&videos, "Demo.mp4"), 15_728_640, date, false, None);

        let desktop = UserFolderKind::Desktop.fs_path(ed);
        self.insert_file(
            &join_win_path(&desktop, "Welcome.txt"),
            1_024,
            date,
            false,
            Some("Desktop quick note."),
        );

        let favs = UserFolderKind::Favorites.fs_path(ed);
        self.insert_file(
            &join_win_path(&favs, "Microsoft.url"),
            192,
            date,
            false,
            Some("[InternetShortcut]\nURL=https://www.microsoft.com/"),
        );
    }

    fn seed_recent_files(&mut self) {
        let ed = self.edition;
        let date = edition_default_date(ed);
        let docs = UserFolderKind::Documents.fs_path(ed);
        let pics = UserFolderKind::Pictures.fs_path(ed);
        self.recent_files = vec![
            RecentFileEntry {
                path: join_win_path(&docs, "Readme.txt"),
                name: "Readme.txt".to_string(),
                folder_label: ed.documents_label().to_string(),
                date_modified: date.to_string(),
                size_bytes: 25_088,
                icon: IconKind::FileText,
                item_type: "Text Document".to_string(),
            },
            RecentFileEntry {
                path: join_win_path(&docs, "Budget.xlsx"),
                name: "Budget.xlsx".to_string(),
                folder_label: ed.documents_label().to_string(),
                date_modified: date.to_string(),
                size_bytes: 48_128,
                icon: IconKind::FileText,
                item_type: "Microsoft Excel Worksheet".to_string(),
            },
            RecentFileEntry {
                path: join_win_path(&pics, "Bliss.jpg"),
                name: "Bliss.jpg".to_string(),
                folder_label: ed.pictures_label().to_string(),
                date_modified: date.to_string(),
                size_bytes: 614_400,
                icon: IconKind::FileImage,
                item_type: "JPEG image".to_string(),
            },
        ];
    }

    fn seed_recycle_bin(&mut self) {
        let ed = self.edition;
        let docs = UserFolderKind::Documents.fs_path(ed);
        let deleted_path = join_win_path(&docs, "OldDraft.txt");
        let saved = VfsEntry {
            path: deleted_path.clone(),
            name: "OldDraft.txt".to_string(),
            is_dir: false,
            size_bytes: 12_288,
            date_modified: edition_default_date(ed).to_string(),
            is_hidden: false,
            is_readonly: false,
            preview_text: Some("Old draft moved to Recycle Bin.".to_string()),
        };
        let id = format!("recycle:{}", self.next_recycle_seq);
        self.next_recycle_seq += 1;
        self.recycle_bin.push(RecycleBinEntry {
            id,
            name: saved.name.clone(),
            original_location: docs,
            original_path: deleted_path,
            date_deleted: edition_default_date(ed).to_string(),
            size_bytes: saved.size_bytes,
            item_type: saved.item_type(),
            icon: saved.icon(),
            is_dir: false,
            saved_entries: vec![saved],
        });
    }

    /// Look up a single VFS entry by path (case-insensitive).
    pub fn get_entry(&self, path: &str) -> Option<&VfsEntry> {
        self.entries.get(&Self::key(path))
    }

    /// True if a directory exists at `path`.
    pub fn dir_exists(&self, path: &str) -> bool {
        self.get_entry(path).map(|e| e.is_dir).unwrap_or(false)
    }

    /// List direct children of a directory path.
    pub fn list_dir(&self, dir_path: &str, include_hidden: bool) -> Vec<VfsEntry> {
        let norm_dir = normalize_win_path(dir_path);
        let dir_key = norm_dir.to_ascii_lowercase();
        let mut out = Vec::new();
        for entry in self.entries.values() {
            if !include_hidden && entry.is_hidden {
                continue;
            }
            if let Some(parent) = parent_win_path(&entry.path) {
                if parent.to_ascii_lowercase() == dir_key {
                    out.push(entry.clone());
                }
            }
        }
        out
    }

    /// Create a new folder inside `parent_dir`, auto-generating `"New folder"`, `"New folder (2)"`, etc.
    /// when `desired_name` is `None`. Returns the created path.
    pub fn create_folder(&mut self, parent_dir: &str, desired_name: Option<&str>) -> Option<String> {
        let norm_parent = normalize_win_path(parent_dir);
        if !self.dir_exists(&norm_parent) {
            return None;
        }
        let name = match desired_name {
            Some(n) if !n.trim().is_empty() => n.trim().to_string(),
            _ => self.unique_child_name(&norm_parent, "New folder"),
        };
        let full = join_win_path(&norm_parent, &name);
        if self.entries.contains_key(&Self::key(&full)) {
            return None;
        }
        let date = edition_default_date(self.edition);
        self.insert_dir(&full, date, false);
        Some(full)
    }

    /// Generate a unique child name inside `parent_dir` (e.g. `New folder`, `New folder (2)`).
    pub fn unique_child_name(&self, parent_dir: &str, base: &str) -> String {
        let first = join_win_path(parent_dir, base);
        if !self.entries.contains_key(&Self::key(&first)) {
            return base.to_string();
        }
        let mut idx = 2u32;
        loop {
            let candidate = format!("{} ({})", base, idx);
            let full = join_win_path(parent_dir, &candidate);
            if !self.entries.contains_key(&Self::key(&full)) {
                return candidate;
            }
            idx += 1;
        }
    }

    /// Rename a file or directory (and update all descendant paths if it is a directory).
    /// Returns the new normalized path on success.
    pub fn rename_entry(&mut self, old_path: &str, new_name: &str) -> Option<String> {
        let trimmed = new_name.trim();
        if trimmed.is_empty() || trimmed.contains('\\') || trimmed.contains('/') {
            return None;
        }
        let old_norm = normalize_win_path(old_path);
        let parent = parent_win_path(&old_norm)?;
        let new_norm = join_win_path(&parent, trimmed);
        let old_key = Self::key(&old_norm);
        let new_key = Self::key(&new_norm);
        if old_key == new_key {
            return Some(old_norm);
        }
        if !self.entries.contains_key(&old_key) || self.entries.contains_key(&new_key) {
            return None;
        }

        let old_prefix = format!("{}\\", old_key);
        let affected_keys: Vec<String> = self
            .entries
            .keys()
            .filter(|k| *k == &old_key || k.starts_with(&old_prefix))
            .cloned()
            .collect();

        let mut moved = Vec::new();
        for k in affected_keys {
            if let Some(mut entry) = self.entries.remove(&k) {
                if k == old_key {
                    entry.path = new_norm.clone();
                    entry.name = trimmed.to_string();
                } else {
                    let suffix = &entry.path[old_norm.len()..];
                    entry.path = format!("{}{}", new_norm, suffix);
                }
                moved.push(entry);
            }
        }
        for entry in moved {
            self.entries.insert(Self::key(&entry.path), entry);
        }
        Some(new_norm)
    }

    /// Copy an entry (recursively if directory) into `dest_dir`. Returns the created path.
    pub fn copy_entry_to_dir(&mut self, src_path: &str, dest_dir: &str) -> Option<String> {
        let src_norm = normalize_win_path(src_path);
        let dest_norm = normalize_win_path(dest_dir);
        if !self.dir_exists(&dest_norm) {
            return None;
        }
        let src_key = Self::key(&src_norm);
        let root_entry = self.entries.get(&src_key)?.clone();
        let target_name = if self
            .entries
            .contains_key(&Self::key(&join_win_path(&dest_norm, &root_entry.name)))
        {
            self.unique_copy_name(&dest_norm, &root_entry.name)
        } else {
            root_entry.name.clone()
        };
        let target_root = join_win_path(&dest_norm, &target_name);
        let src_prefix = format!("{}\\", src_key);

        let to_clone: Vec<VfsEntry> = self
            .entries
            .iter()
            .filter(|(k, _)| *k == &src_key || k.starts_with(&src_prefix))
            .map(|(_, v)| v.clone())
            .collect();

        for mut entry in to_clone {
            if Self::key(&entry.path) == src_key {
                entry.path = target_root.clone();
                entry.name = target_name.clone();
            } else {
                let suffix = &entry.path[src_norm.len()..];
                entry.path = format!("{}{}", target_root, suffix);
            }
            self.entries.insert(Self::key(&entry.path), entry);
        }
        Some(target_root)
    }

    fn unique_copy_name(&self, dest_dir: &str, original_name: &str) -> String {
        let (stem, ext) = match original_name.rfind('.') {
            Some(pos) if pos > 0 => (&original_name[..pos], &original_name[pos..]),
            _ => (original_name, ""),
        };
        let first_copy = format!("{} - Copy{}", stem, ext);
        if !self
            .entries
            .contains_key(&Self::key(&join_win_path(dest_dir, &first_copy)))
        {
            return first_copy;
        }
        let mut idx = 2u32;
        loop {
            let candidate = format!("{} - Copy ({}){}", stem, idx, ext);
            if !self
                .entries
                .contains_key(&Self::key(&join_win_path(dest_dir, &candidate)))
            {
                return candidate;
            }
            idx += 1;
        }
    }

    /// Move an entry into `dest_dir`. Returns the new path on success.
    pub fn move_entry_to_dir(&mut self, src_path: &str, dest_dir: &str) -> Option<String> {
        let src_norm = normalize_win_path(src_path);
        let dest_norm = normalize_win_path(dest_dir);
        if !self.dir_exists(&dest_norm) {
            return None;
        }
        let src_key = Self::key(&src_norm);
        if !self.entries.contains_key(&src_key) {
            return None;
        }
        // Prevent moving a folder into itself
        if Self::key(&dest_norm) == src_key
            || Self::key(&dest_norm).starts_with(&format!("{}\\", src_key))
        {
            return None;
        }
        let copied = self.copy_entry_to_dir(&src_norm, &dest_norm)?;
        self.delete_permanently(&src_norm);
        Some(copied)
    }

    /// Move a VFS entry (and its subtree) into the Recycle Bin. Returns the recycle entry ID.
    pub fn delete_to_recycle_bin(&mut self, path: &str) -> Option<String> {
        let norm = normalize_win_path(path);
        let key = Self::key(&norm);
        let root = self.entries.get(&key)?.clone();
        let parent = parent_win_path(&norm)?;
        let prefix = format!("{}\\", key);

        let affected_keys: Vec<String> = self
            .entries
            .keys()
            .filter(|k| *k == &key || k.starts_with(&prefix))
            .cloned()
            .collect();

        let mut saved = Vec::new();
        let mut total_size = 0u64;
        for k in affected_keys {
            if let Some(entry) = self.entries.remove(&k) {
                total_size = total_size.saturating_add(entry.size_bytes);
                saved.push(entry);
            }
        }

        let id = format!("recycle:{}", self.next_recycle_seq);
        self.next_recycle_seq += 1;
        self.recycle_bin.push(RecycleBinEntry {
            id: id.clone(),
            name: root.name.clone(),
            original_location: parent,
            original_path: norm,
            date_deleted: edition_default_date(self.edition).to_string(),
            size_bytes: total_size,
            item_type: root.item_type(),
            icon: root.icon(),
            is_dir: root.is_dir,
            saved_entries: saved,
        });
        Some(id)
    }

    /// Permanently remove a VFS entry (Shift+Del). Returns the removed entries.
    pub fn delete_permanently(&mut self, path: &str) -> Vec<VfsEntry> {
        let norm = normalize_win_path(path);
        let key = Self::key(&norm);
        let prefix = format!("{}\\", key);
        let affected_keys: Vec<String> = self
            .entries
            .keys()
            .filter(|k| *k == &key || k.starts_with(&prefix))
            .cloned()
            .collect();
        let mut removed = Vec::new();
        for k in affected_keys {
            if let Some(entry) = self.entries.remove(&k) {
                removed.push(entry);
            }
        }
        removed
    }

    /// Restore a single item from the Recycle Bin by its recycle ID. Returns restored root path.
    pub fn restore_recycle_item(&mut self, recycle_id: &str) -> Option<String> {
        let pos = self.recycle_bin.iter().position(|r| r.id == recycle_id)?;
        let item = self.recycle_bin.remove(pos);
        // Ensure parent directory still exists
        if !self.dir_exists(&item.original_location) {
            self.insert_dir(
                &item.original_location,
                edition_default_date(self.edition),
                false,
            );
        }
        for entry in item.saved_entries {
            self.entries.insert(Self::key(&entry.path), entry);
        }
        Some(item.original_path)
    }

    /// Restore every item from the Recycle Bin. Returns the list of restored paths.
    pub fn restore_all_recycle_bin(&mut self) -> Vec<String> {
        let ids: Vec<String> = self.recycle_bin.iter().map(|r| r.id.clone()).collect();
        let mut restored = Vec::new();
        for id in ids {
            if let Some(path) = self.restore_recycle_item(&id) {
                restored.push(path);
            }
        }
        restored
    }

    /// Permanently empty the Recycle Bin. Returns how many items were purged.
    pub fn empty_recycle_bin(&mut self) -> usize {
        let count = self.recycle_bin.len();
        self.recycle_bin.clear();
        count
    }

    /// True if the Recycle Bin contains zero items.
    pub fn is_recycle_bin_empty(&self) -> bool {
        self.recycle_bin.is_empty()
    }

    /// Authentic Recycle Bin icon state (empty vs full).
    pub fn recycle_bin_icon(&self) -> IconKind {
        if self.is_recycle_bin_empty() {
            IconKind::RecycleBinEmpty
        } else {
            IconKind::RecycleBinFull
        }
    }

    /// Search VFS entries recursively under `scope_prefix` (or everywhere if `None`).
    pub fn search_vfs(
        &self,
        scope_prefix: Option<&str>,
        query: &str,
        include_hidden: bool,
    ) -> Vec<VfsEntry> {
        let needle = query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return Vec::new();
        }
        let prefix_lower = scope_prefix.map(|p| {
            let norm = normalize_win_path(p).to_ascii_lowercase();
            if norm.ends_with('\\') {
                norm
            } else {
                format!("{}\\", norm)
            }
        });
        let mut matches = Vec::new();
        for entry in self.entries.values() {
            if !include_hidden && entry.is_hidden {
                continue;
            }
            if let Some(ref pref) = prefix_lower {
                if !entry.path.to_ascii_lowercase().starts_with(pref) {
                    continue;
                }
            }
            if entry.name.to_ascii_lowercase().contains(&needle) {
                matches.push(entry.clone());
            }
        }
        matches
    }

    /// Find a drive by its uppercase letter (e.g. `'C'`).
    pub fn drive_by_letter(&self, letter: char) -> Option<&DriveInfo> {
        let upper = letter.to_ascii_uppercase();
        self.drives
            .iter()
            .find(|d| d.letter.to_ascii_uppercase() == upper)
    }

    /// Return the library folder path for a `LibraryKind`.
    pub fn library_path(&self, kind: LibraryKind) -> String {
        kind.user_folder().fs_path(self.edition)
    }
}

fn edition_default_date(edition: WindowsEdition) -> &'static str {
    match edition {
        WindowsEdition::Win95 => "08/24/1995 09:50 AM",
        WindowsEdition::Win98 => "05/11/1998 08:01 PM",
        WindowsEdition::WinMe => "06/08/2000 05:00 PM",
        WindowsEdition::WinNt4 => "07/29/1996 12:00 PM",
        WindowsEdition::Win2000 => "12/07/1999 12:00 PM",
        WindowsEdition::WinXp => "08/23/2001 12:00 PM",
        WindowsEdition::WinVista => "11/02/2006 10:30 AM",
        WindowsEdition::Win7 => "07/14/2009 03:20 AM",
        WindowsEdition::Win81 => "08/22/2013 01:15 PM",
        WindowsEdition::Win10 => "07/29/2015 09:00 AM",
        WindowsEdition::Win11 => "10/05/2021 11:00 AM",
    }
}

fn default_drives_for_edition(edition: WindowsEdition) -> Vec<DriveInfo> {
    const GIB: u64 = 1024 * 1024 * 1024;
    const MIB: u64 = 1024 * 1024;
    let fs = edition.default_system_fs().to_string();

    if edition.has_floppy_drive() {
        vec![
            DriveInfo {
                letter: 'A',
                volume_label: "3 1/2 Floppy".to_string(),
                display_name: "3 1/2 Floppy (A:)".to_string(),
                kind: DriveKind::Floppy,
                filesystem: "FAT".to_string(),
                total_bytes: 1_457_664,
                free_bytes: 1_457_664,
                is_system_drive: false,
                comments: String::new(),
            },
            DriveInfo {
                letter: 'C',
                volume_label: "Local Disk".to_string(),
                display_name: "Local Disk (C:)".to_string(),
                kind: DriveKind::HardDisk,
                filesystem: fs,
                total_bytes: 40 * GIB,
                free_bytes: 28 * GIB,
                is_system_drive: true,
                comments: "System volume".to_string(),
            },
            DriveInfo {
                letter: 'D',
                volume_label: "CD Drive".to_string(),
                display_name: "CD Drive (D:)".to_string(),
                kind: DriveKind::Optical,
                filesystem: "CDFS".to_string(),
                total_bytes: 650 * MIB,
                free_bytes: 0,
                is_system_drive: false,
                comments: String::new(),
            },
        ]
    } else {
        vec![
            DriveInfo {
                letter: 'C',
                volume_label: "Local Disk".to_string(),
                display_name: "Local Disk (C:)".to_string(),
                kind: DriveKind::HardDisk,
                filesystem: fs.clone(),
                total_bytes: 128 * GIB,
                free_bytes: 56 * GIB,
                is_system_drive: true,
                comments: "System volume".to_string(),
            },
            // Secondary volume intentionally > 90% used to exercise red capacity bar threshold
            DriveInfo {
                letter: 'D',
                volume_label: "Data".to_string(),
                display_name: "Data (D:)".to_string(),
                kind: DriveKind::HardDisk,
                filesystem: fs,
                total_bytes: 100 * GIB,
                free_bytes: 6 * GIB,
                is_system_drive: false,
                comments: "Backup & media volume".to_string(),
            },
            DriveInfo {
                letter: 'E',
                volume_label: "CD Drive".to_string(),
                display_name: "CD Drive (E:)".to_string(),
                kind: DriveKind::Optical,
                filesystem: "CDFS".to_string(),
                total_bytes: 0,
                free_bytes: 0,
                is_system_drive: false,
                comments: String::new(),
            },
        ]
    }
}

fn default_network_nodes(edition: WindowsEdition) -> Vec<NetworkNode> {
    if edition <= WindowsEdition::WinXp {
        vec![
            NetworkNode {
                id: "net:entire".to_string(),
                name: "Entire Network".to_string(),
                item_type: "Network".to_string(),
                group: "Local Network".to_string(),
                comments: "Browse computers on the local network".to_string(),
                icon: IconKind::Network,
            },
            NetworkNode {
                id: "net:workstation".to_string(),
                name: "WORKSTATION-01".to_string(),
                item_type: "Computer".to_string(),
                group: "Local Network".to_string(),
                comments: "Workgroup computer".to_string(),
                icon: IconKind::NetworkComputer,
            },
        ]
    } else {
        vec![
            NetworkNode {
                id: "net:workstation".to_string(),
                name: "DESKTOP-LOCAL".to_string(),
                item_type: "Computer".to_string(),
                group: "Computer".to_string(),
                comments: "This computer".to_string(),
                icon: IconKind::NetworkComputer,
            },
            NetworkNode {
                id: "net:nas".to_string(),
                name: "FILESERVER-01".to_string(),
                item_type: "Computer".to_string(),
                group: "Computer".to_string(),
                comments: "Shared network storage".to_string(),
                icon: IconKind::NetworkComputer,
            },
        ]
    }
}
