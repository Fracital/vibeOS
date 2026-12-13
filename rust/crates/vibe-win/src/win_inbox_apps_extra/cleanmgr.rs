//! `cleanmgr.exe`: Windows Disk Cleanup.
//!
//! Scans cleanup categories (Temporary Files, Recycle Bin, Thumbnails,
//! Windows Update Cache, Logs), calculates reclaimable bytes, and executes
//! cleanup while respecting locked files.

/// Standard Disk Cleanup categories.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum CleanupCategoryId {
    TemporaryFiles,
    RecycleBin,
    Thumbnails,
    WindowsUpdateCache,
    SystemLogs,
    TemporaryInternetFiles,
}

impl CleanupCategoryId {
    pub fn display_name(self) -> &'static str {
        match self {
            CleanupCategoryId::TemporaryFiles => "Temporary files",
            CleanupCategoryId::RecycleBin => "Recycle Bin",
            CleanupCategoryId::Thumbnails => "Thumbnails",
            CleanupCategoryId::WindowsUpdateCache => "Windows Update Cleanup",
            CleanupCategoryId::SystemLogs => "Windows error reporting and log files",
            CleanupCategoryId::TemporaryInternetFiles => "Temporary Internet Files",
        }
    }
}

/// An individual candidate file discovered during scan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupItem {
    pub path: String,
    pub size_bytes: u64,
    pub locked: bool,
}

/// Scanned state of a cleanup category.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupCategory {
    pub id: CleanupCategoryId,
    pub selected: bool,
    pub requires_elevation: bool,
    pub items: Vec<CleanupItem>,
}

impl CleanupCategory {
    pub fn total_bytes(&self) -> u64 {
        self.items.iter().map(|i| i.size_bytes).sum()
    }

    pub fn reclaimable_bytes(&self) -> u64 {
        self.items
            .iter()
            .filter(|i| !i.locked)
            .map(|i| i.size_bytes)
            .sum()
    }
}

/// Result summary returned after running Disk Cleanup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupReport {
    pub drive_letter: char,
    pub bytes_reclaimed: u64,
    pub files_deleted: usize,
    pub files_skipped_locked: usize,
}

/// `cleanmgr.exe` state.
#[derive(Debug, Clone)]
pub struct CleanMgrApp {
    pub drive_letter: char,
    pub elevated: bool,
    pub categories: Vec<CleanupCategory>,
    pub scanned: bool,
}

impl Default for CleanMgrApp {
    fn default() -> Self {
        Self::new('C')
    }
}

impl CleanMgrApp {
    pub fn new(drive_letter: char) -> Self {
        Self {
            drive_letter: drive_letter.to_ascii_uppercase(),
            elevated: false,
            categories: Vec::new(),
            scanned: false,
        }
    }

    /// Scans the target drive and populates cleanup categories.
    pub fn scan_drive(&mut self) {
        let d = self.drive_letter;
        self.categories = vec![
            CleanupCategory {
                id: CleanupCategoryId::TemporaryFiles,
                selected: true,
                requires_elevation: false,
                items: vec![
                    CleanupItem {
                        path: format!("{}:\\Windows\\Temp\\cab_4102_1.tmp", d),
                        size_bytes: 18_432_000,
                        locked: false,
                    },
                    CleanupItem {
                        path: format!("{}:\\Users\\Default\\AppData\\Local\\Temp\\active.lock", d),
                        size_bytes: 4_096,
                        locked: true,
                    },
                ],
            },
            CleanupCategory {
                id: CleanupCategoryId::RecycleBin,
                selected: true,
                requires_elevation: false,
                items: vec![CleanupItem {
                    path: format!("{}:\\$Recycle.Bin\\old_installer.iso", d),
                    size_bytes: 420_000_000,
                    locked: false,
                }],
            },
            CleanupCategory {
                id: CleanupCategoryId::Thumbnails,
                selected: true,
                requires_elevation: false,
                items: vec![CleanupItem {
                    path: format!("{}:\\Users\\User\\AppData\\Local\\Microsoft\\Windows\\Explorer\\thumbcache_256.db", d),
                    size_bytes: 24_576_000,
                    locked: false,
                }],
            },
            CleanupCategory {
                id: CleanupCategoryId::WindowsUpdateCache,
                selected: self.elevated,
                requires_elevation: true,
                items: vec![CleanupItem {
                    path: format!("{}:\\Windows\\SoftwareDistribution\\Download\\kb5034441.cab", d),
                    size_bytes: 1_250_000_000,
                    locked: false,
                }],
            },
            CleanupCategory {
                id: CleanupCategoryId::SystemLogs,
                selected: false,
                requires_elevation: false,
                items: vec![CleanupItem {
                    path: format!("{}:\\Windows\\Logs\\CBS\\CBS.persist.log", d),
                    size_bytes: 64_000_000,
                    locked: false,
                }],
            },
            CleanupCategory {
                id: CleanupCategoryId::TemporaryInternetFiles,
                selected: true,
                requires_elevation: false,
                items: vec![CleanupItem {
                    path: format!("{}:\\Users\\User\\AppData\\Local\\Microsoft\\Windows\\INetCache\\bundle.js", d),
                    size_bytes: 12_800_000,
                    locked: false,
                }],
            },
        ];
        self.scanned = true;
    }

    /// Toggles selection for a specific category.
    pub fn set_category_selected(&mut self, id: CleanupCategoryId, selected: bool) -> bool {
        if let Some(cat) = self.categories.iter_mut().find(|c| c.id == id) {
            if cat.requires_elevation && !self.elevated && selected {
                return false;
            }
            cat.selected = selected;
            true
        } else {
            false
        }
    }

    /// Calculates total bytes that will be reclaimed across currently selected categories.
    pub fn selected_reclaimable_bytes(&self) -> u64 {
        self.categories
            .iter()
            .filter(|c| c.selected && (!c.requires_elevation || self.elevated))
            .map(|c| c.reclaimable_bytes())
            .sum()
    }

    /// Executes cleanup on all selected categories, removing unlocked items.
    pub fn execute_cleanup(&mut self) -> CleanupReport {
        let mut bytes_reclaimed = 0u64;
        let mut files_deleted = 0usize;
        let mut files_skipped_locked = 0usize;

        for cat in &mut self.categories {
            if !cat.selected || (cat.requires_elevation && !self.elevated) {
                continue;
            }
            let mut remaining = Vec::new();
            for item in cat.items.drain(..) {
                if item.locked {
                    files_skipped_locked += 1;
                    remaining.push(item);
                } else {
                    bytes_reclaimed += item.size_bytes;
                    files_deleted += 1;
                }
            }
            cat.items = remaining;
        }

        CleanupReport {
            drive_letter: self.drive_letter,
            bytes_reclaimed,
            files_deleted,
            files_skipped_locked,
        }
    }
}
