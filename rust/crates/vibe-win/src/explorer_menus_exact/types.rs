//! Core types for 1:1 Windows Explorer menus, command bars, ribbons, context menus,
//! and Start menus across all Windows editions (`Win31` through `Win11`).

/// All 11 supported Windows editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win31,
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Complete ordered list of every supported edition.
    pub const ALL: [WindowsEdition; 11] = [
        WindowsEdition::Win31,
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::Win7,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// Human-readable product name for headers, banners, and About boxes.
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win31 => "Windows 3.1",
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::WinMe => "Windows Millennium Edition",
            Self::WinNt4 => "Windows NT 4.0",
            Self::Win2000 => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    /// True if the classic Explorer menu bar is visible by default.
    pub const fn has_classic_menubar_by_default(self) -> bool {
        matches!(
            self,
            Self::Win31
                | Self::Win95
                | Self::Win98
                | Self::WinMe
                | Self::WinNt4
                | Self::Win2000
                | Self::WinXp
        )
    }

    /// True if pressing `Alt` reveals the classic menu bar in Explorer.
    pub const fn has_alt_menubar(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81 | Self::Win10)
    }

    /// True if Explorer uses the Windows 7 Command Bar.
    pub const fn has_win7_command_bar(self) -> bool {
        matches!(self, Self::Win7)
    }

    /// True if Explorer uses the Fluent Ribbon UI (Windows 8.1 and 10).
    pub const fn has_fluent_ribbon(self) -> bool {
        matches!(self, Self::Win81 | Self::Win10)
    }

    /// True if Explorer uses the Windows 11 WinUI 3 Command Bar and modern context menu.
    pub const fn has_win11_command_bar(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// True for Windows 95, 98, and ME.
    pub const fn is_win9x(self) -> bool {
        matches!(self, Self::Win95 | Self::Win98 | Self::WinMe)
    }

    /// True for editions using the Win95-2000 single-column cascading Start menu.
    pub const fn has_classic_start_menu(self) -> bool {
        matches!(
            self,
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000
        )
    }
}

/// Explorer folder view modes across all eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerViewMode {
    ExtraLargeIcons,
    LargeIcons,
    MediumIcons,
    SmallIcons,
    Icons,
    List,
    Details,
    Tiles,
    Content,
    Thumbnails,
    Filmstrip,
}

impl ExplorerViewMode {
    /// The 8 standard stops of the Windows 7-11 view slider and layout gallery.
    pub const MODERN_EIGHT_MODES: [ExplorerViewMode; 8] = [
        Self::ExtraLargeIcons,
        Self::LargeIcons,
        Self::MediumIcons,
        Self::SmallIcons,
        Self::List,
        Self::Details,
        Self::Tiles,
        Self::Content,
    ];

    /// Label used in Windows 7-11 UI.
    pub const fn modern_label(self) -> &'static str {
        match self {
            Self::ExtraLargeIcons => "Extra large icons",
            Self::LargeIcons => "Large icons",
            Self::MediumIcons => "Medium icons",
            Self::SmallIcons => "Small icons",
            Self::Icons => "Icons",
            Self::List => "List",
            Self::Details => "Details",
            Self::Tiles => "Tiles",
            Self::Content => "Content",
            Self::Thumbnails => "Thumbnails",
            Self::Filmstrip => "Filmstrip",
        }
    }
}

/// Kind of shell namespace location currently open in Explorer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerLocationKind {
    Folder,
    Library,
    MyComputer,
    Network,
    RecycleBin,
    ControlPanel,
    Desktop,
    QuickAccess,
    Home,
    SearchResults,
    Pictures,
    Music,
    Drive,
}

/// Sort or group column in Explorer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SortField {
    Name,
    Size,
    Type,
    DateModified,
    DateCreated,
    Authors,
    Tags,
    Title,
    Rating,
}

/// Sort direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SortOrder {
    Ascending,
    Descending,
}

/// Classic Explorer Bar side panel selection (Win98-XP).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerBarKind {
    Search,
    Favorites,
    History,
    Folders,
    Media,
    TipOfTheDay,
}

/// Kind of item created from the `New` menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NewItemKind {
    Folder,
    Shortcut,
    TextDocument,
    BitmapImage,
    CompressedFolder,
    Briefcase,
    WaveSound,
    RichTextDocument,
}

/// Exhaustive command identifier for every menu item, command bar control, ribbon
/// button, context menu verb, and Start menu entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MenuCommandId {
    Separator,
    Header,
    SubmenuContainer,

    // Top-level classic menu headers
    TopFile,
    TopEdit,
    TopView,
    TopGo,
    TopFavorites,
    TopTools,
    TopHelp,
    TopDisk,
    TopTree,
    TopOptions,
    TopWindow,

    // File / item actions
    Open,
    OpenInNewWindow,
    OpenInNewTab,
    OpenInNewProcess,
    OpenWith,
    Explore,
    Edit,
    Print,
    Play,
    PlayAll,
    SlideShow,
    RunAsAdmin,
    FindOrSearch,
    NewFolder,
    NewShortcut,
    NewTextDocument,
    NewBitmapImage,
    NewCompressedFolder,
    NewBriefcase,
    NewWaveSound,
    NewRichTextDocument,
    CreateShortcut,
    Delete,
    DeletePermanently,
    ShowRecycleConfirmation,
    Rename,
    Properties,
    RemoveProperties,
    CloseWindow,
    ExitWindows,

    // Edit / Clipboard / Selection
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    PasteShortcut,
    CopyPath,
    CopyToFolder,
    MoveToFolder,
    SelectAll,
    SelectNone,
    InvertSelection,

    // View / Toolbars / Panes
    ToggleStandardButtons,
    ToggleAddressBar,
    ToggleLinksBar,
    ToggleLockToolbars,
    CustomizeToolbar,
    ToggleStatusBar,
    ToggleMenuBar,
    ToggleNavigationPane,
    ToggleNavExpandToOpenFolder,
    ToggleNavShowAllFolders,
    ToggleNavShowLibraries,
    TogglePreviewPane,
    ToggleDetailsPane,
    ToggleItemCheckboxes,
    ToggleFileExtensions,
    ToggleHiddenItems,
    HideSelectedItems,
    ToggleCompactView,
    ExplorerBarSearch,
    ExplorerBarFavorites,
    ExplorerBarHistory,
    ExplorerBarFolders,
    ExplorerBarMedia,
    ExplorerBarTipOfTheDay,

    // View modes
    ViewExtraLargeIcons,
    ViewLargeIcons,
    ViewMediumIcons,
    ViewSmallIcons,
    ViewIcons,
    ViewList,
    ViewDetails,
    ViewTiles,
    ViewContent,
    ViewThumbnails,
    ViewFilmstrip,

    // Arrange / Sort / Group
    SortByName,
    SortBySize,
    SortByType,
    SortByDateModified,
    SortByDateCreated,
    SortByAuthors,
    SortByTags,
    SortAscending,
    SortDescending,
    GroupByName,
    GroupBySize,
    GroupByType,
    GroupByDateModified,
    GroupByNone,
    ToggleShowInGroups,
    ToggleAutoArrange,
    ToggleAlignToGrid,
    LineUpIcons,
    ToggleShowDesktopIcons,
    ToggleShowDesktopGadgets,
    ToggleLockWebItems,
    RunDesktopCleanupWizard,
    ChooseDetails,
    AddColumns,
    SizeAllColumnsToFit,
    CustomizeThisFolder,

    // Navigation
    GoBack,
    GoForward,
    GoUp,
    GoHomePage,
    Refresh,

    // Favorites
    AddToFavorites,
    OrganizeFavorites,
    OpenFavoriteLink,

    // Tools / System
    MapNetworkDrive,
    DisconnectNetworkDrive,
    AddNetworkLocation,
    SyncCenter,
    FolderOptions,
    OpenPowerShell,
    OpenPowerShellAdmin,
    OpenCommandPrompt,
    OpenCommandPromptAdmin,
    OpenInTerminal,
    SystemProperties,
    UninstallOrChangeProgram,
    OpenControlPanel,
    NetworkAndSharingCenter,
    AddWirelessDevice,
    AddPrinter,
    ManageComputer,

    // Share / Library / Pin / SendTo / Drive / Recycle Bin
    PinToQuickAccess,
    PinToFavorites,
    PinToStart,
    IncludeInLibrary,
    Share,
    ShareWithSpecificPeople,
    StopSharing,
    AdvancedSecurity,
    Email,
    CompressToZip,
    ExtractAll,
    BurnToDisc,
    Fax,
    AlwaysAvailableOffline,
    FileHistory,
    RestorePreviousVersions,
    SendToCompressedFolder,
    SendToDesktopShortcut,
    SendToDocuments,
    SendToMailRecipient,
    SendToFloppy,
    EmptyRecycleBin,
    RestoreAllItems,
    RestoreSelectedItems,
    RecycleBinProperties,
    FormatDrive,
    EjectDrive,
    TurnOnBitLocker,
    AutoPlay,
    OptimizeDrive,
    DiskCleanup,
    AccessMedia,
    RotateLeft,
    RotateRight,
    SetAsDesktopBackground,

    // Desktop / Display / Taskbar
    ActiveDesktopCustomize,
    ScreenResolution,
    DisplaySettings,
    Gadgets,
    Personalize,
    CascadeWindows,
    TileWindowsHorizontally,
    TileWindowsVertically,
    ShowWindowsStacked,
    ShowWindowsSideBySide,
    MinimizeAllWindows,
    ShowDesktop,
    OpenTaskManager,
    ToggleLockTaskbar,
    TaskbarProperties,
    TaskbarSettings,
    TaskbarSearchHidden,
    TaskbarSearchIcon,
    TaskbarSearchBox,
    TaskbarToggleCortana,
    TaskbarToggleTaskView,
    TaskbarTogglePeople,
    TaskbarToggleInkWorkspace,
    TaskbarToggleTouchKeyboard,
    TaskbarToggleNewsAndInterests,
    TaskbarNewToolbar,
    TaskbarToolbarAddress,
    TaskbarToolbarLinks,
    TaskbarToolbarDesktop,
    TaskbarToolbarQuickLaunch,

    // Win11 Modern Context Menu
    ShowMoreOptions,

    // Help
    HelpTopics,
    HelpLegalCheck,
    AboutWindows,

    // Win3.1 Program Manager / File Manager specific
    ProgManNewItem,
    ProgManMove,
    ProgManCopy,
    ProgManRun,
    ProgManAutoArrange,
    ProgManMinimizeOnUse,
    ProgManSaveSettingsOnExit,
    WinFileCopyDisk,
    WinFileLabelDisk,
    WinFileFormatDisk,
    WinFileMakeSystemDisk,
    WinFileSelectDrive,
    WinFileExpandOneLevel,
    WinFileExpandBranch,
    WinFileExpandAll,
    WinFileCollapseBranch,

    // Start Menu actions
    StartWindowsUpdate,
    StartPrograms,
    StartAllPrograms,
    StartAllApps,
    StartDocuments,
    StartMyDocuments,
    StartMyRecentDocuments,
    StartMyPictures,
    StartMyMusic,
    StartGames,
    StartMyComputer,
    StartMyNetworkPlaces,
    StartSettings,
    StartPrinters,
    StartDefaultPrograms,
    StartRun,
    StartUserProfile,
    StartHamburgerToggle,
    StartLaunchApp(u16),
    StartOpenRecentFile(u16),

    // Power / Session
    PowerShutDown,
    PowerTurnOffComputer,
    PowerRestart,
    PowerSleep,
    PowerHibernate,
    PowerLock,
    PowerLogOff,
    PowerSwitchUser,
}

/// Visual and behavioral kind of a menu item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuItemKind {
    Action,
    Separator,
    Submenu(Vec<MenuItem>),
    Checkbox { checked: bool },
    Radio { selected: bool },
    Header,
}

/// A single menu item in a menubar dropdown, context menu, command bar dropdown,
/// or Start menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuItem {
    pub id: MenuCommandId,
    pub label: String,
    pub accelerator: Option<String>,
    pub enabled: bool,
    pub default_bold: bool,
    pub icon_id: Option<String>,
    pub kind: MenuItemKind,
}

impl MenuItem {
    /// Create a standard enabled/disabled action item.
    pub fn action(
        id: MenuCommandId,
        label: impl Into<String>,
        accelerator: Option<&str>,
        enabled: bool,
    ) -> Self {
        Self {
            id,
            label: label.into(),
            accelerator: accelerator.map(str::to_string),
            enabled,
            default_bold: false,
            icon_id: None,
            kind: MenuItemKind::Action,
        }
    }

    /// Create a bold default action item (for example `Open` in context menus).
    pub fn default_action(
        id: MenuCommandId,
        label: impl Into<String>,
        accelerator: Option<&str>,
        enabled: bool,
    ) -> Self {
        Self {
            default_bold: true,
            ..Self::action(id, label, accelerator, enabled)
        }
    }

    /// Create a visual separator line.
    pub fn separator() -> Self {
        Self {
            id: MenuCommandId::Separator,
            label: String::new(),
            accelerator: None,
            enabled: false,
            default_bold: false,
            icon_id: None,
            kind: MenuItemKind::Separator,
        }
    }

    /// Create a non-interactive section header.
    pub fn header(label: impl Into<String>) -> Self {
        Self {
            id: MenuCommandId::Header,
            label: label.into(),
            accelerator: None,
            enabled: false,
            default_bold: false,
            icon_id: None,
            kind: MenuItemKind::Header,
        }
    }

    /// Create a cascading submenu item.
    pub fn submenu(
        id: MenuCommandId,
        label: impl Into<String>,
        enabled: bool,
        children: Vec<MenuItem>,
    ) -> Self {
        Self {
            id,
            label: label.into(),
            accelerator: None,
            enabled,
            default_bold: false,
            icon_id: None,
            kind: MenuItemKind::Submenu(children),
        }
    }

    /// Create a checkable toggle item.
    pub fn checkbox(
        id: MenuCommandId,
        label: impl Into<String>,
        accelerator: Option<&str>,
        enabled: bool,
        checked: bool,
    ) -> Self {
        Self {
            id,
            label: label.into(),
            accelerator: accelerator.map(str::to_string),
            enabled,
            default_bold: false,
            icon_id: None,
            kind: MenuItemKind::Checkbox { checked },
        }
    }

    /// Create a mutually exclusive radio item.
    pub fn radio(
        id: MenuCommandId,
        label: impl Into<String>,
        accelerator: Option<&str>,
        enabled: bool,
        selected: bool,
    ) -> Self {
        Self {
            id,
            label: label.into(),
            accelerator: accelerator.map(str::to_string),
            enabled,
            default_bold: false,
            icon_id: None,
            kind: MenuItemKind::Radio { selected },
        }
    }

    /// Attach an icon identifier to this item.
    pub fn with_icon(mut self, icon: impl Into<String>) -> Self {
        self.icon_id = Some(icon.into());
        self
    }

    /// Extract the Win32 `&` mnemonic character (lowercased), ignoring escaped `&&`.
    pub fn mnemonic_char(&self) -> Option<char> {
        let mut chars = self.label.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '&' {
                match chars.peek().copied() {
                    Some('&') => {
                        chars.next();
                    }
                    Some(next) => return Some(next.to_ascii_lowercase()),
                    None => return None,
                }
            }
        }
        None
    }

    /// Label with single `&` mnemonic markers stripped and `&&` unescaped to `&`.
    pub fn plain_label(&self) -> String {
        let mut out = String::with_capacity(self.label.len());
        let mut chars = self.label.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '&' {
                if chars.peek() == Some(&'&') {
                    chars.next();
                    out.push('&');
                }
            } else {
                out.push(ch);
            }
        }
        out
    }

    /// Recursively search this item and its submenu children by command ID.
    pub fn find_by_id(&self, target: MenuCommandId) -> Option<&MenuItem> {
        if self.id == target {
            return Some(self);
        }
        if let MenuItemKind::Submenu(children) = &self.kind {
            for child in children {
                if let Some(found) = child.find_by_id(target) {
                    return Some(found);
                }
            }
        }
        None
    }
}

/// Top-level dropdown in a classic menu bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuBarDropdown {
    pub id: MenuCommandId,
    pub label: String,
    pub items: Vec<MenuItem>,
}

impl MenuBarDropdown {
    /// Extract the `&` mnemonic character for this top-level menu.
    pub fn mnemonic_char(&self) -> Option<char> {
        let tmp = MenuItem::action(self.id, self.label.as_str(), None, true);
        tmp.mnemonic_char()
    }

    /// Plain text without `&` markers.
    pub fn plain_label(&self) -> String {
        let tmp = MenuItem::action(self.id, self.label.as_str(), None, true);
        tmp.plain_label()
    }

    /// Find an item anywhere inside this dropdown.
    pub fn find_by_id(&self, target: MenuCommandId) -> Option<&MenuItem> {
        for item in &self.items {
            if let Some(found) = item.find_by_id(target) {
                return Some(found);
            }
        }
        None
    }
}

/// Complete classic menu bar structure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuBar {
    pub edition: WindowsEdition,
    pub visible_by_default: bool,
    pub menus: Vec<MenuBarDropdown>,
}

impl MenuBar {
    /// Find a top-level dropdown by plain label (case-insensitive).
    pub fn dropdown(&self, plain_name: &str) -> Option<&MenuBarDropdown> {
        self.menus
            .iter()
            .find(|m| m.plain_label().eq_ignore_ascii_case(plain_name))
    }

    /// Find any command anywhere in the menu bar.
    pub fn find_by_id(&self, target: MenuCommandId) -> Option<&MenuItem> {
        for menu in &self.menus {
            if let Some(found) = menu.find_by_id(target) {
                return Some(found);
            }
        }
        None
    }
}

/// Live Explorer and shell state used to compute exact enabled, disabled, checked,
/// and contextual menu states.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuStateContext {
    pub edition: WindowsEdition,
    pub location: ExplorerLocationKind,
    pub selected_count: usize,
    pub selected_is_folder: bool,
    pub selected_is_shortcut: bool,
    pub selected_is_executable: bool,
    pub selected_is_image: bool,
    pub selected_is_drive: bool,
    pub selected_is_removable_drive: bool,
    pub selected_is_network_drive: bool,
    pub selected_is_read_only: bool,
    pub selected_is_hidden: bool,
    pub has_clipboard_files: bool,
    pub clipboard_is_cut: bool,
    pub can_undo: bool,
    pub undo_label: Option<String>,
    pub can_redo: bool,
    pub redo_label: Option<String>,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub can_go_up: bool,
    pub total_item_count: usize,
    pub view_mode: ExplorerViewMode,
    pub sort_by: SortField,
    pub sort_order: SortOrder,
    pub group_by: Option<SortField>,
    pub show_in_groups: bool,
    pub auto_arrange: bool,
    pub align_to_grid: bool,
    pub show_desktop_icons: bool,
    pub show_desktop_gadgets: bool,
    pub lock_web_items: bool,
    pub show_standard_buttons: bool,
    pub show_address_bar: bool,
    pub show_links_bar: bool,
    pub lock_toolbars: bool,
    pub show_status_bar: bool,
    pub show_menu_bar: bool,
    pub show_navigation_pane: bool,
    pub nav_expand_to_open_folder: bool,
    pub nav_show_all_folders: bool,
    pub nav_show_libraries: bool,
    pub show_preview_pane: bool,
    pub show_details_pane: bool,
    pub show_item_checkboxes: bool,
    pub show_file_extensions: bool,
    pub show_hidden_items: bool,
    pub compact_view: bool,
    pub explorer_bar: Option<ExplorerBarKind>,
    pub recycle_bin_empty: bool,
    pub taskbar_locked: bool,
    pub ribbon_minimized: bool,
    pub progman_auto_arrange: bool,
    pub progman_minimize_on_use: bool,
    pub progman_save_settings_on_exit: bool,
    pub user_name: String,
}

impl MenuStateContext {
    /// Construct a default Explorer context for a given Windows edition.
    pub fn for_edition(edition: WindowsEdition) -> Self {
        let default_view = match edition {
            WindowsEdition::Win31 | WindowsEdition::Win95 | WindowsEdition::WinNt4 => {
                ExplorerViewMode::LargeIcons
            }
            WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000 => {
                ExplorerViewMode::LargeIcons
            }
            WindowsEdition::WinXp => ExplorerViewMode::Tiles,
            WindowsEdition::Win7
            | WindowsEdition::Win81
            | WindowsEdition::Win10
            | WindowsEdition::Win11 => ExplorerViewMode::Details,
        };

        Self {
            edition,
            location: ExplorerLocationKind::Folder,
            selected_count: 0,
            selected_is_folder: false,
            selected_is_shortcut: false,
            selected_is_executable: false,
            selected_is_image: false,
            selected_is_drive: false,
            selected_is_removable_drive: false,
            selected_is_network_drive: false,
            selected_is_read_only: false,
            selected_is_hidden: false,
            has_clipboard_files: false,
            clipboard_is_cut: false,
            can_undo: false,
            undo_label: None,
            can_redo: false,
            redo_label: None,
            can_go_back: false,
            can_go_forward: false,
            can_go_up: true,
            total_item_count: 4,
            view_mode: default_view,
            sort_by: SortField::Name,
            sort_order: SortOrder::Ascending,
            group_by: None,
            show_in_groups: false,
            auto_arrange: true,
            align_to_grid: true,
            show_desktop_icons: true,
            show_desktop_gadgets: true,
            lock_web_items: false,
            show_standard_buttons: true,
            show_address_bar: true,
            show_links_bar: false,
            lock_toolbars: true,
            show_status_bar: true,
            show_menu_bar: edition.has_classic_menubar_by_default(),
            show_navigation_pane: true,
            nav_expand_to_open_folder: false,
            nav_show_all_folders: false,
            nav_show_libraries: matches!(edition, WindowsEdition::Win7),
            show_preview_pane: false,
            show_details_pane: matches!(edition, WindowsEdition::Win7),
            show_item_checkboxes: false,
            show_file_extensions: false,
            show_hidden_items: false,
            compact_view: false,
            explorer_bar: None,
            recycle_bin_empty: false,
            taskbar_locked: true,
            ribbon_minimized: false,
            progman_auto_arrange: true,
            progman_minimize_on_use: false,
            progman_save_settings_on_exit: true,
            user_name: "Administrator".to_string(),
        }
    }

    /// True if at least one item is currently selected.
    pub const fn has_selection(&self) -> bool {
        self.selected_count > 0
    }

    /// True if exactly one item is selected.
    pub const fn has_single_selection(&self) -> bool {
        self.selected_count == 1
    }

    /// True if items can be created or pasted into the current location.
    pub const fn can_create_or_paste_here(&self) -> bool {
        matches!(
            self.location,
            ExplorerLocationKind::Folder
                | ExplorerLocationKind::Library
                | ExplorerLocationKind::Desktop
                | ExplorerLocationKind::Pictures
                | ExplorerLocationKind::Music
                | ExplorerLocationKind::Drive
        )
    }
}
