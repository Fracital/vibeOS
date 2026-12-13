//! Authentic Windows Folder Options / File Explorer Options Dialog
//! (`rundll32 shell32.dll,Options_RunDLL 0`) across Windows 3.1 through Windows 11.

use super::edition::{DialogButton, DialogButtonId, DialogLifecycle, WindowsEdition};

/// Tabs in the Folder Options property sheet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FolderOptionsTabId {
    General,
    View,
    FileTypes,
    Search,
}

impl FolderOptionsTabId {
    pub const fn title(self) -> &'static str {
        match self {
            Self::General => "General",
            Self::View => "View",
            Self::FileTypes => "File Types",
            Self::Search => "Search",
        }
    }
}

/// `Open File Explorer to:` setting on Windows 10 and Windows 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerStartTarget {
    QuickAccess,
    ThisPc,
}

impl ExplorerStartTarget {
    pub const fn label(self, edition: WindowsEdition) -> &'static str {
        match self {
            Self::QuickAccess => {
                if matches!(edition, WindowsEdition::Win11) {
                    "Home"
                } else {
                    "Quick access"
                }
            }
            Self::ThisPc => "This PC",
        }
    }
}

/// `Browse folders` mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowseFolderMode {
    SameWindow,
    SeparateWindow,
}

/// `Click items as follows` mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClickItemMode {
    DoubleClick,
    SingleClick { underline_only_when_pointing: bool },
}

/// `Hidden files and folders` radio selection inside the View Advanced Settings tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HiddenFilesVisibility {
    DontShow,
    Show,
}

/// General tab settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderOptionsGeneral {
    pub open_explorer_to: ExplorerStartTarget,
    pub browse_folders: BrowseFolderMode,
    pub click_items: ClickItemMode,
    pub show_recent_files_in_quick_access: bool,
    pub show_frequent_folders_in_quick_access: bool,
    pub history_cleared_count: u32,
}

impl FolderOptionsGeneral {
    pub const fn default_for(_edition: WindowsEdition) -> Self {
        Self {
            open_explorer_to: ExplorerStartTarget::QuickAccess,
            browse_folders: BrowseFolderMode::SameWindow,
            click_items: ClickItemMode::DoubleClick,
            show_recent_files_in_quick_access: true,
            show_frequent_folders_in_quick_access: true,
            history_cleared_count: 0,
        }
    }
}

/// Identifier for every toggleable node in the `View -> Advanced settings` tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ViewSettingKey {
    AlwaysShowIconsNeverThumbnails,
    AlwaysShowMenus,
    DisplayFileIconOnThumbnails,
    DisplayFileSizeInFolderTips,
    DisplayFullPathInTitleBar,
    HideEmptyDrives,
    HideExtensionsForKnownFileTypes,
    HideFolderMergeConflicts,
    HideProtectedOperatingSystemFiles,
    LaunchFolderWindowsInSeparateProcess,
    RestorePreviousFolderWindowsAtLogon,
    ShowDriveLetters,
    ShowEncryptedOrCompressedNtfsInColor,
    ShowPopupDescriptions,
    ShowPreviewHandlersInPreviewPane,
    ShowStatusBar,
    UseCheckBoxesToSelectItems,
    UseSharingWizard,
}

impl ViewSettingKey {
    /// All checkbox nodes in authentic alphabetical tree order.
    pub const ALL: [Self; 18] = [
        Self::AlwaysShowIconsNeverThumbnails,
        Self::AlwaysShowMenus,
        Self::DisplayFileIconOnThumbnails,
        Self::DisplayFileSizeInFolderTips,
        Self::DisplayFullPathInTitleBar,
        Self::HideEmptyDrives,
        Self::HideExtensionsForKnownFileTypes,
        Self::HideFolderMergeConflicts,
        Self::HideProtectedOperatingSystemFiles,
        Self::LaunchFolderWindowsInSeparateProcess,
        Self::RestorePreviousFolderWindowsAtLogon,
        Self::ShowDriveLetters,
        Self::ShowEncryptedOrCompressedNtfsInColor,
        Self::ShowPopupDescriptions,
        Self::ShowPreviewHandlersInPreviewPane,
        Self::ShowStatusBar,
        Self::UseCheckBoxesToSelectItems,
        Self::UseSharingWizard,
    ];

    /// Authentic Windows label text for each Advanced Settings tree item.
    pub const fn label(self) -> &'static str {
        match self {
            Self::AlwaysShowIconsNeverThumbnails => "Always show icons, never thumbnails",
            Self::AlwaysShowMenus => "Always show menus",
            Self::DisplayFileIconOnThumbnails => "Display file icon on thumbnails",
            Self::DisplayFileSizeInFolderTips => "Display file size information in folder tips",
            Self::DisplayFullPathInTitleBar => "Display the full path in the title bar",
            Self::HideEmptyDrives => "Hide empty drives",
            Self::HideExtensionsForKnownFileTypes => "Hide extensions for known file types",
            Self::HideFolderMergeConflicts => "Hide folder merge conflicts",
            Self::HideProtectedOperatingSystemFiles => {
                "Hide protected operating system files (Recommended)"
            }
            Self::LaunchFolderWindowsInSeparateProcess => {
                "Launch folder windows in a separate process"
            }
            Self::RestorePreviousFolderWindowsAtLogon => {
                "Restore previous folder windows at logon"
            }
            Self::ShowDriveLetters => "Show drive letters",
            Self::ShowEncryptedOrCompressedNtfsInColor => {
                "Show encrypted or compressed NTFS files in color"
            }
            Self::ShowPopupDescriptions => {
                "Show pop-up description for folder and desktop items"
            }
            Self::ShowPreviewHandlersInPreviewPane => "Show preview handlers in preview pane",
            Self::ShowStatusBar => "Show status bar",
            Self::UseCheckBoxesToSelectItems => "Use check boxes to select items",
            Self::UseSharingWizard => "Use Sharing Wizard (Recommended)",
        }
    }
}

/// View tab state including the full Advanced Settings tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderOptionsView {
    pub always_show_icons_never_thumbnails: bool,
    pub always_show_menus: bool,
    pub display_file_icon_on_thumbnails: bool,
    pub display_file_size_in_folder_tips: bool,
    pub display_full_path_in_title_bar: bool,
    pub hidden_files: HiddenFilesVisibility,
    pub hide_empty_drives: bool,
    pub hide_extensions_for_known_file_types: bool,
    pub hide_folder_merge_conflicts: bool,
    pub hide_protected_os_files: bool,
    pub launch_folder_windows_in_separate_process: bool,
    pub restore_previous_folder_windows_at_logon: bool,
    pub show_drive_letters: bool,
    pub show_encrypted_or_compressed_ntfs_in_color: bool,
    pub show_popup_descriptions: bool,
    pub show_preview_handlers_in_preview_pane: bool,
    pub show_status_bar: bool,
    pub use_check_boxes_to_select_items: bool,
    pub use_sharing_wizard: bool,
    pub applied_to_all_folders_count: u32,
    pub reset_folders_count: u32,
    pub pending_protected_os_warning: Option<&'static str>,
}

impl FolderOptionsView {
    pub const fn default_for(edition: WindowsEdition) -> Self {
        Self {
            always_show_icons_never_thumbnails: false,
            always_show_menus: !edition.supports_uac(),
            display_file_icon_on_thumbnails: true,
            display_file_size_in_folder_tips: true,
            display_full_path_in_title_bar: false,
            hidden_files: HiddenFilesVisibility::DontShow,
            hide_empty_drives: true,
            hide_extensions_for_known_file_types: true,
            hide_folder_merge_conflicts: true,
            hide_protected_os_files: true,
            launch_folder_windows_in_separate_process: false,
            restore_previous_folder_windows_at_logon: false,
            show_drive_letters: true,
            show_encrypted_or_compressed_ntfs_in_color: true,
            show_popup_descriptions: true,
            show_preview_handlers_in_preview_pane: true,
            show_status_bar: true,
            use_check_boxes_to_select_items: false,
            use_sharing_wizard: true,
            applied_to_all_folders_count: 0,
            reset_folders_count: 0,
            pending_protected_os_warning: None,
        }
    }

    /// Read a checkbox value by key.
    pub const fn get(&self, key: ViewSettingKey) -> bool {
        match key {
            ViewSettingKey::AlwaysShowIconsNeverThumbnails => {
                self.always_show_icons_never_thumbnails
            }
            ViewSettingKey::AlwaysShowMenus => self.always_show_menus,
            ViewSettingKey::DisplayFileIconOnThumbnails => self.display_file_icon_on_thumbnails,
            ViewSettingKey::DisplayFileSizeInFolderTips => self.display_file_size_in_folder_tips,
            ViewSettingKey::DisplayFullPathInTitleBar => self.display_full_path_in_title_bar,
            ViewSettingKey::HideEmptyDrives => self.hide_empty_drives,
            ViewSettingKey::HideExtensionsForKnownFileTypes => {
                self.hide_extensions_for_known_file_types
            }
            ViewSettingKey::HideFolderMergeConflicts => self.hide_folder_merge_conflicts,
            ViewSettingKey::HideProtectedOperatingSystemFiles => self.hide_protected_os_files,
            ViewSettingKey::LaunchFolderWindowsInSeparateProcess => {
                self.launch_folder_windows_in_separate_process
            }
            ViewSettingKey::RestorePreviousFolderWindowsAtLogon => {
                self.restore_previous_folder_windows_at_logon
            }
            ViewSettingKey::ShowDriveLetters => self.show_drive_letters,
            ViewSettingKey::ShowEncryptedOrCompressedNtfsInColor => {
                self.show_encrypted_or_compressed_ntfs_in_color
            }
            ViewSettingKey::ShowPopupDescriptions => self.show_popup_descriptions,
            ViewSettingKey::ShowPreviewHandlersInPreviewPane => {
                self.show_preview_handlers_in_preview_pane
            }
            ViewSettingKey::ShowStatusBar => self.show_status_bar,
            ViewSettingKey::UseCheckBoxesToSelectItems => self.use_check_boxes_to_select_items,
            ViewSettingKey::UseSharingWizard => self.use_sharing_wizard,
        }
    }

    /// Update a checkbox value by key. Unchecking `HideProtectedOperatingSystemFiles`
    /// populates the authentic Windows warning message.
    pub fn set(&mut self, key: ViewSettingKey, value: bool) {
        match key {
            ViewSettingKey::AlwaysShowIconsNeverThumbnails => {
                self.always_show_icons_never_thumbnails = value;
            }
            ViewSettingKey::AlwaysShowMenus => self.always_show_menus = value,
            ViewSettingKey::DisplayFileIconOnThumbnails => {
                self.display_file_icon_on_thumbnails = value;
            }
            ViewSettingKey::DisplayFileSizeInFolderTips => {
                self.display_file_size_in_folder_tips = value;
            }
            ViewSettingKey::DisplayFullPathInTitleBar => {
                self.display_full_path_in_title_bar = value;
            }
            ViewSettingKey::HideEmptyDrives => self.hide_empty_drives = value,
            ViewSettingKey::HideExtensionsForKnownFileTypes => {
                self.hide_extensions_for_known_file_types = value;
            }
            ViewSettingKey::HideFolderMergeConflicts => self.hide_folder_merge_conflicts = value,
            ViewSettingKey::HideProtectedOperatingSystemFiles => {
                self.hide_protected_os_files = value;
                if !value {
                    self.pending_protected_os_warning = Some(
                        "You have chosen to display protected operating system files (files labeled System and Hidden) in File Explorer. Are you sure you want to display these files?",
                    );
                } else {
                    self.pending_protected_os_warning = None;
                }
            }
            ViewSettingKey::LaunchFolderWindowsInSeparateProcess => {
                self.launch_folder_windows_in_separate_process = value;
            }
            ViewSettingKey::RestorePreviousFolderWindowsAtLogon => {
                self.restore_previous_folder_windows_at_logon = value;
            }
            ViewSettingKey::ShowDriveLetters => self.show_drive_letters = value,
            ViewSettingKey::ShowEncryptedOrCompressedNtfsInColor => {
                self.show_encrypted_or_compressed_ntfs_in_color = value;
            }
            ViewSettingKey::ShowPopupDescriptions => self.show_popup_descriptions = value,
            ViewSettingKey::ShowPreviewHandlersInPreviewPane => {
                self.show_preview_handlers_in_preview_pane = value;
            }
            ViewSettingKey::ShowStatusBar => self.show_status_bar = value,
            ViewSettingKey::UseCheckBoxesToSelectItems => {
                self.use_check_boxes_to_select_items = value;
            }
            ViewSettingKey::UseSharingWizard => self.use_sharing_wizard = value,
        }
    }
}

/// `What to search` radio choice on the `Search` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchScopeMode {
    IndexedNamesAndContentsNonIndexedNamesOnly,
    AlwaysSearchNamesAndContents,
}

/// Search tab settings (Windows Vista through Windows 11).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderOptionsSearch {
    pub scope: SearchScopeMode,
    pub include_subfolders: bool,
    pub find_partial_matches: bool,
    pub use_natural_language_search: bool,
    pub dont_use_index_for_system_files: bool,
    pub include_system_directories: bool,
    pub include_compressed_files: bool,
}

impl Default for FolderOptionsSearch {
    fn default() -> Self {
        Self {
            scope: SearchScopeMode::IndexedNamesAndContentsNonIndexedNamesOnly,
            include_subfolders: true,
            find_partial_matches: true,
            use_natural_language_search: false,
            dont_use_index_for_system_files: false,
            include_system_directories: false,
            include_compressed_files: false,
        }
    }
}

/// Complete Folder Options dialog state.
#[derive(Debug, Clone)]
pub struct FolderOptionsDialog {
    pub edition: WindowsEdition,
    pub tabs: Vec<FolderOptionsTabId>,
    pub active_tab: FolderOptionsTabId,
    pub general: FolderOptionsGeneral,
    pub view: FolderOptionsView,
    pub search: Option<FolderOptionsSearch>,
    pub dirty: bool,
    pub lifecycle: DialogLifecycle,
    committed_general: FolderOptionsGeneral,
    committed_view: FolderOptionsView,
    committed_search: Option<FolderOptionsSearch>,
}

impl FolderOptionsDialog {
    /// Open Folder Options with edition-exact tabs and defaults.
    pub fn new(edition: WindowsEdition) -> Self {
        let mut tabs = vec![FolderOptionsTabId::General, FolderOptionsTabId::View];
        if !edition.supports_uac() && !edition.is_win16() {
            tabs.push(FolderOptionsTabId::FileTypes);
        }
        let search = if edition.supports_uac() {
            tabs.push(FolderOptionsTabId::Search);
            Some(FolderOptionsSearch::default())
        } else {
            None
        };

        let general = FolderOptionsGeneral::default_for(edition);
        let view = FolderOptionsView::default_for(edition);

        Self {
            edition,
            tabs,
            active_tab: FolderOptionsTabId::General,
            committed_general: general.clone(),
            committed_view: view.clone(),
            committed_search: search.clone(),
            general,
            view,
            search,
            dirty: false,
            lifecycle: DialogLifecycle::Open,
        }
    }

    /// Authentic dialog window title for this edition.
    pub const fn title(&self) -> &'static str {
        match self.edition {
            WindowsEdition::Win31 => "View Options",
            WindowsEdition::Win95 | WindowsEdition::WinNt4 => "Options",
            WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp
            | WindowsEdition::WinVista
            | WindowsEdition::Win7
            | WindowsEdition::Win8
            | WindowsEdition::Win81 => "Folder Options",
            WindowsEdition::Win10 | WindowsEdition::Win11 => "File Explorer Options",
        }
    }

    /// Switch the active tab if present on this edition.
    pub fn select_tab(&mut self, tab: FolderOptionsTabId) -> bool {
        if self.tabs.contains(&tab) {
            self.active_tab = tab;
            true
        } else {
            false
        }
    }

    /// Footer buttons (`OK`, `Cancel`, `Apply`).
    pub fn buttons(&self) -> Vec<DialogButton> {
        vec![
            DialogButton::new(DialogButtonId::Ok, "OK", true, true),
            DialogButton::new(DialogButtonId::Cancel, "Cancel", true, false),
            DialogButton::new(DialogButtonId::Apply, "Apply", self.dirty, false),
        ]
    }

    /// Toggle a View Advanced Settings checkbox and mark the sheet dirty.
    pub fn set_view_setting(&mut self, key: ViewSettingKey, value: bool) {
        self.view.set(key, value);
        self.dirty = true;
    }

    /// Switch Hidden files and folders visibility.
    pub fn set_hidden_files(&mut self, visibility: HiddenFilesVisibility) {
        self.view.hidden_files = visibility;
        self.dirty = true;
    }

    /// Click `Apply to Folders` on the View tab.
    pub fn apply_to_folders(&mut self) {
        self.view.applied_to_all_folders_count += 1;
        self.dirty = true;
    }

    /// Click `Reset Folders` on the View tab.
    pub fn reset_folders(&mut self) {
        self.view.reset_folders_count += 1;
        self.dirty = true;
    }

    /// Click `Clear` under Privacy on the General tab (Win10/11).
    pub fn clear_explorer_history(&mut self) {
        self.general.history_cleared_count += 1;
    }

    /// Click `Restore Defaults` on the currently active tab.
    pub fn restore_defaults_current_tab(&mut self) {
        match self.active_tab {
            FolderOptionsTabId::General => {
                let cleared = self.general.history_cleared_count;
                self.general = FolderOptionsGeneral::default_for(self.edition);
                self.general.history_cleared_count = cleared;
            }
            FolderOptionsTabId::View => {
                self.view = FolderOptionsView::default_for(self.edition);
            }
            FolderOptionsTabId::Search => {
                if self.search.is_some() {
                    self.search = Some(FolderOptionsSearch::default());
                }
            }
            FolderOptionsTabId::FileTypes => {}
        }
        self.dirty = true;
    }

    /// Commit staged changes without closing.
    pub fn apply(&mut self) {
        self.committed_general = self.general.clone();
        self.committed_view = self.view.clone();
        self.committed_search = self.search.clone();
        self.dirty = false;
    }

    /// Accept (`OK`).
    pub fn accept(&mut self) {
        self.apply();
        self.lifecycle = DialogLifecycle::Accepted;
    }

    /// Cancel and roll back unapplied edits.
    pub fn cancel(&mut self) {
        self.general = self.committed_general.clone();
        self.view = self.committed_view.clone();
        self.search = self.committed_search.clone();
        self.dirty = false;
        self.lifecycle = DialogLifecycle::Cancelled;
    }
}
