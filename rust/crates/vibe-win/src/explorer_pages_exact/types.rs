//! Core types, Windows edition metadata, view modes, sorting, and formatting
//! helpers for 1:1 Windows Explorer shell pages across Win95 through Win11.

use std::fmt;

/// Every Windows edition supported by the Explorer shell page engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum WindowsEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Returns all supported Windows editions in chronological order.
    pub const fn all() -> &'static [WindowsEdition] {
        &[
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
            WindowsEdition::WinXp,
            WindowsEdition::WinVista,
            WindowsEdition::Win7,
            WindowsEdition::Win81,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ]
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Me",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2000 => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::WinVista => "Windows Vista",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    /// Label of the main computer shell page.
    pub const fn computer_label(self) -> &'static str {
        match self {
            Self::Win95
            | Self::Win98
            | Self::WinMe
            | Self::WinNt4
            | Self::Win2000
            | Self::WinXp => "My Computer",
            Self::WinVista | Self::Win7 => "Computer",
            Self::Win81 | Self::Win10 | Self::Win11 => "This PC",
        }
    }

    /// Label of the Network shell page.
    pub const fn network_label(self) -> &'static str {
        match self {
            Self::Win95 | Self::Win98 | Self::WinNt4 => "Network Neighborhood",
            Self::WinMe | Self::Win2000 | Self::WinXp => "My Network Places",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "Network",
        }
    }

    /// Label of the user's Documents folder.
    pub const fn documents_label(self) -> &'static str {
        match self {
            Self::Win95
            | Self::Win98
            | Self::WinMe
            | Self::WinNt4
            | Self::Win2000
            | Self::WinXp => "My Documents",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "Documents",
        }
    }

    /// Label of the user's Pictures folder.
    pub const fn pictures_label(self) -> &'static str {
        match self {
            Self::Win95
            | Self::Win98
            | Self::WinMe
            | Self::WinNt4
            | Self::Win2000
            | Self::WinXp => "My Pictures",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "Pictures",
        }
    }

    /// Label of the user's Music folder.
    pub const fn music_label(self) -> &'static str {
        match self {
            Self::Win95
            | Self::Win98
            | Self::WinMe
            | Self::WinNt4
            | Self::Win2000
            | Self::WinXp => "My Music",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "Music",
        }
    }

    /// Label of the Quick Access / Home shell page.
    pub const fn quick_access_label(self) -> &'static str {
        match self {
            Self::Win11 => "Home",
            _ => "Quick access",
        }
    }

    /// Root filesystem path for the active user profile.
    pub const fn user_profile_root(self) -> &'static str {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe => "C:\\Windows\\Profiles\\User",
            Self::WinNt4 => "C:\\WINNT\\Profiles\\User",
            Self::Win2000 | Self::WinXp => "C:\\Documents and Settings\\User",
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => {
                "C:\\Users\\User"
            }
        }
    }

    /// Whether this edition includes a 3 1/2 Floppy (A:) drive in My Computer.
    pub const fn has_floppy_drive(self) -> bool {
        matches!(
            self,
            Self::Win95
                | Self::Win98
                | Self::WinMe
                | Self::WinNt4
                | Self::Win2000
                | Self::WinXp
        )
    }

    /// Whether drives render horizontal usage capacity bars in Tiles view.
    pub const fn has_drive_capacity_bars(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Whether the address bar uses segmented Vista+ breadcrumbs.
    pub const fn has_breadcrumbs(self) -> bool {
        matches!(
            self,
            Self::WinVista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    /// Whether the left pane defaults to the XP blue Common Tasks panel.
    pub const fn has_xp_common_tasks(self) -> bool {
        matches!(self, Self::WinXp)
    }

    /// Whether the shell exposes Libraries (Documents, Music, Pictures, Videos).
    pub const fn has_libraries(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81)
    }

    /// Whether the shell exposes Quick access (Win10) or Home (Win11).
    pub const fn has_quick_access(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    /// Whether the shell exposes the Windows 11 Gallery page.
    pub const fn has_gallery(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// Whether the shell uses XP's 10-category Control Panel layout.
    pub const fn uses_xp_control_panel_categories(self) -> bool {
        matches!(self, Self::WinXp)
    }

    /// Whether Control Panel defaults to Category view (XP and later).
    pub const fn control_panel_defaults_to_category(self) -> bool {
        matches!(
            self,
            Self::WinXp
                | Self::WinVista
                | Self::Win7
                | Self::Win81
                | Self::Win10
                | Self::Win11
        )
    }

    /// Whether the shell uses NTFS as the default system drive filesystem.
    pub const fn default_system_fs(self) -> &'static str {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe => "FAT32",
            Self::WinNt4
            | Self::Win2000
            | Self::WinXp
            | Self::WinVista
            | Self::Win7
            | Self::Win81
            | Self::Win10
            | Self::Win11 => "NTFS",
        }
    }

    /// Default landing page when launching File Explorer / Windows Explorer.
    pub fn default_start_page(self) -> ExplorerPageKind {
        match self {
            Self::Win10 | Self::Win11 => ExplorerPageKind::QuickAccess,
            Self::Win7 => ExplorerPageKind::Libraries,
            _ => ExplorerPageKind::Computer,
        }
    }

    /// Default view mode for a given shell page on this edition.
    pub fn default_view_mode(self, page: &ExplorerPageKind) -> ViewMode {
        match page {
            ExplorerPageKind::Computer => match self {
                Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000 => {
                    ViewMode::LargeIcons
                }
                _ => ViewMode::Tiles,
            },
            ExplorerPageKind::ControlPanel | ExplorerPageKind::ControlPanelCategory(_) => {
                ViewMode::LargeIcons
            }
            ExplorerPageKind::RecycleBin => match self {
                Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000 => {
                    ViewMode::LargeIcons
                }
                _ => ViewMode::Details,
            },
            ExplorerPageKind::QuickAccess | ExplorerPageKind::Libraries => ViewMode::Tiles,
            ExplorerPageKind::Gallery => ViewMode::LargeIcons,
            ExplorerPageKind::UserProfile(UserFolderKind::Pictures) => ViewMode::LargeIcons,
            ExplorerPageKind::SearchResults { .. } => ViewMode::Content,
            _ => match self {
                Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000 => {
                    ViewMode::LargeIcons
                }
                _ => ViewMode::Details,
            },
        }
    }
}

/// Library kinds available in Windows 7 and Windows 8.1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum LibraryKind {
    Documents,
    Music,
    Pictures,
    Videos,
}

impl LibraryKind {
    pub const fn all() -> &'static [LibraryKind] {
        &[
            LibraryKind::Documents,
            LibraryKind::Music,
            LibraryKind::Pictures,
            LibraryKind::Videos,
        ]
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Documents => "Documents",
            Self::Music => "Music",
            Self::Pictures => "Pictures",
            Self::Videos => "Videos",
        }
    }

    pub const fn icon(self) -> IconKind {
        match self {
            Self::Documents => IconKind::FolderDocuments,
            Self::Music => IconKind::FolderMusic,
            Self::Pictures => IconKind::FolderPictures,
            Self::Videos => IconKind::FolderVideos,
        }
    }

    pub const fn user_folder(self) -> UserFolderKind {
        match self {
            Self::Documents => UserFolderKind::Documents,
            Self::Music => UserFolderKind::Music,
            Self::Pictures => UserFolderKind::Pictures,
            Self::Videos => UserFolderKind::Videos,
        }
    }
}

/// Standard user profile special folders.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum UserFolderKind {
    Desktop,
    Documents,
    Downloads,
    Pictures,
    Music,
    Videos,
    Favorites,
}

impl UserFolderKind {
    /// Folders shown in Windows 8.1 / 10 "Folders" group inside This PC.
    pub const fn this_pc_folders() -> &'static [UserFolderKind] {
        &[
            UserFolderKind::Desktop,
            UserFolderKind::Documents,
            UserFolderKind::Downloads,
            UserFolderKind::Music,
            UserFolderKind::Pictures,
            UserFolderKind::Videos,
        ]
    }

    pub const fn all() -> &'static [UserFolderKind] {
        &[
            UserFolderKind::Desktop,
            UserFolderKind::Documents,
            UserFolderKind::Downloads,
            UserFolderKind::Pictures,
            UserFolderKind::Music,
            UserFolderKind::Videos,
            UserFolderKind::Favorites,
        ]
    }

    pub const fn label(self, edition: WindowsEdition) -> &'static str {
        match self {
            Self::Desktop => "Desktop",
            Self::Documents => edition.documents_label(),
            Self::Downloads => "Downloads",
            Self::Pictures => edition.pictures_label(),
            Self::Music => edition.music_label(),
            Self::Videos => "Videos",
            Self::Favorites => "Favorites",
        }
    }

    pub const fn folder_segment(self, edition: WindowsEdition) -> &'static str {
        match self {
            Self::Desktop => "Desktop",
            Self::Documents => edition.documents_label(),
            Self::Downloads => "Downloads",
            Self::Pictures => edition.pictures_label(),
            Self::Music => edition.music_label(),
            Self::Videos => "Videos",
            Self::Favorites => "Favorites",
        }
    }

    pub const fn icon(self) -> IconKind {
        match self {
            Self::Desktop => IconKind::FolderDesktop,
            Self::Documents => IconKind::FolderDocuments,
            Self::Downloads => IconKind::FolderDownloads,
            Self::Pictures => IconKind::FolderPictures,
            Self::Music => IconKind::FolderMusic,
            Self::Videos => IconKind::FolderVideos,
            Self::Favorites => IconKind::FolderFavorites,
        }
    }

    pub fn fs_path(self, edition: WindowsEdition) -> String {
        format!(
            "{}\\{}",
            edition.user_profile_root(),
            self.folder_segment(edition)
        )
    }
}

/// Control Panel category identifiers across XP and Vista/7/8.1/10/11.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ControlPanelCategoryId {
    // Windows XP "Pick a category" (10 categories)
    XpAppearanceAndThemes,
    XpNetworkAndInternet,
    XpAddOrRemovePrograms,
    XpSoundsSpeechAudio,
    XpPerformanceAndMaintenance,
    XpPrintersAndOtherHardware,
    XpUserAccounts,
    XpDateTimeLanguageRegional,
    XpAccessibilityOptions,
    XpSecurityCenter,
    // Windows Vista / 7 / 8.1 / 10 / 11 (8 categories)
    SystemAndSecurity,
    NetworkAndInternet,
    HardwareAndSound,
    Programs,
    UserAccounts,
    AppearanceAndPersonalization,
    ClockAndRegion,
    EaseOfAccess,
}

/// Canonical Control Panel classic applets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ControlPanelAppletId {
    System,
    Display,
    UserAccounts,
    ProgramsAndFeatures,
    FolderOptions,
    TaskbarAndStartMenu,
    DateAndTime,
    Mouse,
    Keyboard,
    Sound,
    NetworkConnections,
    DeviceManager,
    AdministrativeTools,
    WindowsFirewall,
    PowerOptions,
    Fonts,
    SecurityCenter,
    AccessibilityOptions,
    PrintersAndFaxes,
    RegionalOptions,
    InternetOptions,
    BackupAndRestore,
}

/// Every shell page and filesystem view navigable in Windows Explorer.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum ExplorerPageKind {
    Desktop,
    Computer,
    QuickAccess,
    Gallery,
    Libraries,
    Library(LibraryKind),
    RecycleBin,
    ControlPanel,
    ControlPanelCategory(ControlPanelCategoryId),
    Network,
    UserProfile(UserFolderKind),
    Filesystem(String),
    SearchResults {
        scope: Box<ExplorerPageKind>,
        query: String,
    },
}

/// All 8 Explorer view modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ViewMode {
    ExtraLargeIcons,
    LargeIcons,
    MediumIcons,
    SmallIcons,
    List,
    Details,
    Tiles,
    Content,
}

impl ViewMode {
    pub const fn all() -> &'static [ViewMode] {
        &[
            ViewMode::ExtraLargeIcons,
            ViewMode::LargeIcons,
            ViewMode::MediumIcons,
            ViewMode::SmallIcons,
            ViewMode::List,
            ViewMode::Details,
            ViewMode::Tiles,
            ViewMode::Content,
        ]
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::ExtraLargeIcons => "Extra large icons",
            Self::LargeIcons => "Large icons",
            Self::MediumIcons => "Medium icons",
            Self::SmallIcons => "Small icons",
            Self::List => "List",
            Self::Details => "Details",
            Self::Tiles => "Tiles",
            Self::Content => "Content",
        }
    }

    pub const fn icon_px(self) -> u16 {
        match self {
            Self::ExtraLargeIcons => 256,
            Self::LargeIcons => 96,
            Self::MediumIcons => 48,
            Self::SmallIcons => 16,
            Self::List => 16,
            Self::Details => 16,
            Self::Tiles => 48,
            Self::Content => 32,
        }
    }
}

/// Sort columns supported across Explorer pages.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SortColumn {
    Name,
    DateModified,
    Type,
    Size,
    OriginalLocation,
    DateDeleted,
    TotalSize,
    FreeSpace,
    Comments,
}

impl SortColumn {
    pub const fn default_label(self) -> &'static str {
        match self {
            Self::Name => "Name",
            Self::DateModified => "Date modified",
            Self::Type => "Type",
            Self::Size => "Size",
            Self::OriginalLocation => "Original Location",
            Self::DateDeleted => "Date Deleted",
            Self::TotalSize => "Total Size",
            Self::FreeSpace => "Free Space",
            Self::Comments => "Comments",
        }
    }
}

/// Sort direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SortOrder {
    Ascending,
    Descending,
}

impl SortOrder {
    pub const fn flipped(self) -> Self {
        match self {
            Self::Ascending => Self::Descending,
            Self::Descending => Self::Ascending,
        }
    }
}

/// Item grouping mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum GroupBy {
    None,
    Default,
    Name,
    Type,
    DateModified,
    Size,
}

/// Authentic shell icon identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IconKind {
    Computer,
    FloppyDrive,
    HardDrive,
    HardDriveSystem,
    OpticalDrive,
    RemovableDrive,
    NetworkDrive,
    Folder,
    FolderDocuments,
    FolderDownloads,
    FolderPictures,
    FolderMusic,
    FolderVideos,
    FolderDesktop,
    FolderFavorites,
    QuickAccess,
    Home,
    Gallery,
    Library,
    RecycleBinEmpty,
    RecycleBinFull,
    ControlPanel,
    ControlPanelApplet,
    Network,
    NetworkComputer,
    FileGeneric,
    FileText,
    FileExe,
    FileDll,
    FileImage,
    FileAudio,
    FileVideo,
    FileArchive,
    FileSystem,
    FileIni,
}

/// Column definition for Details view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColumnSpec {
    pub column: SortColumn,
    pub label: &'static str,
    pub width_px: u16,
    pub align_right: bool,
}

impl ColumnSpec {
    pub const fn new(column: SortColumn, label: &'static str, width_px: u16, align_right: bool) -> Self {
        Self {
            column,
            label,
            width_px,
            align_right,
        }
    }
}

/// Drive hardware classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DriveKind {
    Floppy,
    HardDisk,
    Optical,
    Removable,
    Network,
}

impl DriveKind {
    pub const fn type_label(self) -> &'static str {
        match self {
            Self::Floppy => "3 1/2-Inch Floppy Disk",
            Self::HardDisk => "Local Disk",
            Self::Optical => "CD Drive",
            Self::Removable => "Removable Disk",
            Self::Network => "Network Drive",
        }
    }

    pub const fn icon(self, is_system: bool) -> IconKind {
        match self {
            Self::Floppy => IconKind::FloppyDrive,
            Self::HardDisk if is_system => IconKind::HardDriveSystem,
            Self::HardDisk => IconKind::HardDrive,
            Self::Optical => IconKind::OpticalDrive,
            Self::Removable => IconKind::RemovableDrive,
            Self::Network => IconKind::NetworkDrive,
        }
    }
}

/// Drive usage bar color: blue under 90%, red at or above 90% (exact Windows Explorer rule).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UsageBarColor {
    Blue,
    Red,
}

/// Drive metrics for My Computer / Computer / This PC.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DriveInfo {
    pub letter: char,
    pub volume_label: String,
    pub display_name: String,
    pub kind: DriveKind,
    pub filesystem: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub is_system_drive: bool,
    pub comments: String,
}

impl DriveInfo {
    /// Bytes currently used on the volume.
    pub fn used_bytes(&self) -> u64 {
        self.total_bytes.saturating_sub(self.free_bytes)
    }

    /// Fraction of volume used in `[0.0, 1.0]`.
    pub fn usage_ratio(&self) -> f32 {
        if self.total_bytes == 0 {
            return 0.0;
        }
        (self.used_bytes() as f64 / self.total_bytes as f64).clamp(0.0, 1.0) as f32
    }

    /// True when used space exceeds 90% of capacity, turning the capacity bar red.
    pub fn is_low_space(&self) -> bool {
        self.total_bytes > 0 && self.usage_ratio() > 0.90
    }

    /// Capacity bar color (Blue <= 90%, Red > 90%).
    pub fn bar_color(&self) -> UsageBarColor {
        if self.is_low_space() {
            UsageBarColor::Red
        } else {
            UsageBarColor::Blue
        }
    }

    /// Authentic Vista/7/10/11 tile subtitle, e.g. `"48.2 GB free of 128 GB"`.
    pub fn capacity_summary(&self) -> String {
        if self.total_bytes == 0 {
            return String::new();
        }
        format!(
            "{} free of {}",
            format_size_windows(self.free_bytes),
            format_size_windows(self.total_bytes)
        )
    }

    pub fn root_path(&self) -> String {
        format!("{}:\\", self.letter.to_ascii_uppercase())
    }
}

/// Metadata specific to an item in the Recycle Bin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecycleItemInfo {
    pub original_location: String,
    pub date_deleted: String,
}

/// Unified item displayed inside any Explorer page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerItem {
    pub id: String,
    pub name: String,
    pub item_type: String,
    pub icon: IconKind,
    pub group: Option<String>,
    pub size_bytes: Option<u64>,
    pub date_modified: String,
    pub target_page: Option<ExplorerPageKind>,
    pub drive_info: Option<DriveInfo>,
    pub recycle_info: Option<RecycleItemInfo>,
    pub applet_id: Option<ControlPanelAppletId>,
    pub fs_path: Option<String>,
    pub is_folder: bool,
    pub is_hidden: bool,
    pub is_readonly: bool,
    pub is_pinned: bool,
    pub comments: String,
    pub preview_text: Option<String>,
}

/// Named group of items in an Explorer page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerGroup {
    pub title: String,
    pub items: Vec<ExplorerItem>,
    pub collapsed: bool,
}

/// Format a byte count using Windows Explorer conventions (`bytes`, `KB`, `MB`, `GB`, `TB`).
pub fn format_size_windows(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const TB: f64 = 1024.0 * 1024.0 * 1024.0 * 1024.0;

    if bytes < 1024 {
        return format!("{} bytes", bytes);
    }
    let val = bytes as f64;
    let (scaled, unit) = if val < MB {
        (val / KB, "KB")
    } else if val < GB {
        (val / MB, "MB")
    } else if val < TB {
        (val / GB, "GB")
    } else {
        (val / TB, "TB")
    };

    if scaled < 10.0 {
        format!("{:.2} {}", scaled, unit)
    } else if scaled < 100.0 {
        format!("{:.1} {}", scaled, unit)
    } else {
        format!("{:.0} {}", scaled, unit)
    }
}

/// Normalize a Windows filesystem path (forward slashes to backslashes, strip trailing slash
/// except on drive roots like `C:\`).
pub fn normalize_win_path(raw: &str) -> String {
    let trimmed = raw.trim().replace('/', "\\");
    if trimmed.is_empty() {
        return String::new();
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in trimmed.split('\\') {
        if seg.is_empty() {
            continue;
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        return String::new();
    }
    if parts.len() == 1 && parts[0].len() == 2 && parts[0].ends_with(':') {
        let letter = parts[0].chars().next().unwrap_or('C').to_ascii_uppercase();
        return format!("{}:\\", letter);
    }
    let mut out = String::new();
    for (idx, seg) in parts.iter().enumerate() {
        if idx == 0 && seg.len() == 2 && seg.ends_with(':') {
            let letter = seg.chars().next().unwrap_or('C').to_ascii_uppercase();
            out.push(letter);
            out.push(':');
        } else {
            if !out.is_empty() {
                out.push('\\');
            }
            out.push_str(seg);
        }
    }
    out
}

/// Return the parent directory of a normalized Windows path, or `None` for drive roots (`C:\`).
pub fn parent_win_path(path: &str) -> Option<String> {
    let norm = normalize_win_path(path);
    if norm.len() <= 3 && norm.ends_with(":\\") {
        return None;
    }
    let pos = norm.rfind('\\')?;
    let parent = &norm[..pos];
    if parent.len() == 2 && parent.ends_with(':') {
        Some(format!("{}\\", parent))
    } else {
        Some(parent.to_string())
    }
}

/// Return the final path segment (file or directory name) of a Windows path.
pub fn basename_win_path(path: &str) -> String {
    let norm = normalize_win_path(path);
    if norm.len() <= 3 && norm.ends_with(":\\") {
        return norm;
    }
    match norm.rfind('\\') {
        Some(pos) => norm[pos + 1..].to_string(),
        None => norm,
    }
}

/// Join a parent Windows path and a child name cleanly.
pub fn join_win_path(parent: &str, child: &str) -> String {
    let norm = normalize_win_path(parent);
    if norm.ends_with('\\') {
        format!("{}{}", norm, child)
    } else {
        format!("{}\\{}", norm, child)
    }
}

impl fmt::Display for WindowsEdition {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.display_name())
    }
}
