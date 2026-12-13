//! Command dispatcher and keyboard accelerator resolver for all Windows Explorer
//! menu items, command bar actions, Ribbon controls, context menus, and Start menus.

use super::types::{
    ExplorerBarKind, ExplorerViewMode, MenuCommandId, MenuStateContext, NewItemKind, SortField,
    SortOrder, WindowsEdition,
};

/// Clipboard verb emitted by the dispatcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClipboardOp {
    Cut,
    Copy,
    Paste,
    PasteShortcut,
    CopyPath,
}

/// Navigation or undo/redo verb emitted by the dispatcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HistoryOp {
    Undo,
    Redo,
    Back,
    Forward,
    Up,
    Home,
    Refresh,
}

/// Selection verb emitted by the dispatcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SelectionOp {
    SelectAll,
    SelectNone,
    InvertSelection,
}

/// File or shell item operation emitted by the dispatcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FileOp {
    Delete { permanent: bool },
    Rename,
    MoveTo,
    CopyTo,
    CreateShortcut,
    CompressZip,
    ExtractAll,
    BurnToDisc,
    Email,
    Print,
    Fax,
    Edit,
    Play,
    PlayAll,
    SlideShow,
    RotateLeft,
    RotateRight,
    SetAsDesktopBackground,
    EmptyRecycleBin,
    RestoreAll,
    RestoreSelected,
    FormatDrive,
    EjectDrive,
    TurnOnBitLocker,
    AutoPlay,
    OptimizeDrive,
    DiskCleanup,
    PinToQuickAccess,
    PinToFavorites,
    PinToStart,
    IncludeInLibrary,
    AlwaysAvailableOffline,
    HideSelected,
    RemoveProperties,
    RestorePreviousVersions,
    StopSharing,
    SendToCompressedFolder,
    SendToDesktopShortcut,
    SendToDocuments,
    SendToMailRecipient,
    SendToFloppy,
}

/// Standard Explorer or Windows dialog to open.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerDialogKind {
    Properties,
    RecycleBinProperties,
    FolderOptions,
    MapNetworkDrive,
    DisconnectNetworkDrive,
    AddNetworkLocation,
    CustomizeToolbar,
    ChooseDetails,
    CustomizeFolder,
    AddToFavorites,
    OrganizeFavorites,
    AboutWindows,
    RunDialog,
    FindSearch,
    DisplaySettings,
    ScreenResolution,
    Gadgets,
    Personalize,
    ActiveDesktopCustomize,
    TaskbarProperties,
    TaskbarSettings,
    SystemProperties,
    UninstallPrograms,
    ControlPanel,
    NetworkAndSharingCenter,
    AddWirelessDevice,
    AddPrinter,
    ManageComputer,
    TaskManager,
    Help,
    SyncCenter,
    ShareDialog,
    AdvancedSecurity,
    FileHistory,
    OpenWith,
    DesktopCleanupWizard,
    DefaultPrograms,
    Printers,
    WindowsUpdate,
    ProgManNewItem,
    WinFileCopyDisk,
    WinFileLabelDisk,
    WinFileFormatDisk,
    WinFileMakeSystemDisk,
    WinFileSelectDrive,
}

/// Session or power action emitted by Start menu / Win3.1 Exit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PowerOp {
    ShutDown,
    Restart,
    Sleep,
    Hibernate,
    Lock,
    LogOff,
    SwitchUser,
}

/// Window or desktop arrangement action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowArrangeOp {
    Cascade,
    TileHorizontal,
    TileVertical,
    ShowStacked,
    ShowSideBySide,
    ShowDesktop,
    MinimizeAll,
    LineUpIcons,
    SizeAllColumnsToFit,
    CloseWindow,
    NewWindow { new_process: bool },
}

/// Structured action returned by [`execute_menu_command`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuAction {
    StateUpdated,
    OpenSelection {
        new_window: bool,
        new_tab: bool,
        explore: bool,
        as_admin: bool,
    },
    CreateNewItem {
        kind: NewItemKind,
    },
    ClipboardOp(ClipboardOp),
    HistoryOp(HistoryOp),
    SelectionOp(SelectionOp),
    FileOp(FileOp),
    OpenDialog(ExplorerDialogKind),
    LaunchShellApp {
        command: String,
        elevated: bool,
    },
    LaunchStartApp {
        app_id: u16,
    },
    OpenStartLocation(MenuCommandId),
    PowerAction(PowerOp),
    WindowArrangement(WindowArrangeOp),
    ShowClassicContextMenu,
    NoOp,
}

/// Result of dispatching a [`MenuCommandId`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuDispatchResult {
    pub handled: bool,
    pub action: MenuAction,
    pub status_text: String,
}

impl MenuDispatchResult {
    fn ok(action: MenuAction, status: impl Into<String>) -> Self {
        Self {
            handled: true,
            action,
            status_text: status.into(),
        }
    }

    fn noop(status: impl Into<String>) -> Self {
        Self {
            handled: false,
            action: MenuAction::NoOp,
            status_text: status.into(),
        }
    }
}

/// Execute any Explorer menu, command bar, Ribbon, context menu, or Start menu
/// command against `ctx`, updating in-memory view/toggle state and returning the
/// structured [`MenuAction`] for the host shell to perform.
pub fn execute_menu_command(
    ctx: &mut MenuStateContext,
    cmd: MenuCommandId,
) -> MenuDispatchResult {
    match cmd {
        MenuCommandId::Separator
        | MenuCommandId::Header
        | MenuCommandId::SubmenuContainer
        | MenuCommandId::TopFile
        | MenuCommandId::TopEdit
        | MenuCommandId::TopView
        | MenuCommandId::TopGo
        | MenuCommandId::TopFavorites
        | MenuCommandId::TopTools
        | MenuCommandId::TopHelp
        | MenuCommandId::TopDisk
        | MenuCommandId::TopTree
        | MenuCommandId::TopOptions
        | MenuCommandId::TopWindow => MenuDispatchResult::noop("Menu container"),

        // Open / Navigation
        MenuCommandId::Open => MenuDispatchResult::ok(
            MenuAction::OpenSelection {
                new_window: false,
                new_tab: false,
                explore: false,
                as_admin: false,
            },
            "Open selection",
        ),
        MenuCommandId::OpenInNewWindow => {
            if ctx.has_selection() {
                MenuDispatchResult::ok(
                    MenuAction::OpenSelection {
                        new_window: true,
                        new_tab: false,
                        explore: false,
                        as_admin: false,
                    },
                    "Open in new window",
                )
            } else {
                MenuDispatchResult::ok(
                    MenuAction::WindowArrangement(WindowArrangeOp::NewWindow {
                        new_process: false,
                    }),
                    "Open new Explorer window",
                )
            }
        }
        MenuCommandId::OpenInNewProcess => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::NewWindow { new_process: true }),
            "Open new window in new process",
        ),
        MenuCommandId::OpenInNewTab => MenuDispatchResult::ok(
            MenuAction::OpenSelection {
                new_window: false,
                new_tab: true,
                explore: false,
                as_admin: false,
            },
            "Open in new tab",
        ),
        MenuCommandId::Explore => MenuDispatchResult::ok(
            MenuAction::OpenSelection {
                new_window: false,
                new_tab: false,
                explore: true,
                as_admin: false,
            },
            "Explore folder",
        ),
        MenuCommandId::RunAsAdmin => MenuDispatchResult::ok(
            MenuAction::OpenSelection {
                new_window: false,
                new_tab: false,
                explore: false,
                as_admin: true,
            },
            "Run as administrator",
        ),
        MenuCommandId::OpenWith => {
            MenuDispatchResult::ok(MenuAction::OpenDialog(ExplorerDialogKind::OpenWith), "Open with")
        }

        // Create New Item
        MenuCommandId::NewFolder => MenuDispatchResult::ok(
            MenuAction::CreateNewItem {
                kind: NewItemKind::Folder,
            },
            "New Folder",
        ),
        MenuCommandId::NewShortcut => MenuDispatchResult::ok(
            MenuAction::CreateNewItem {
                kind: NewItemKind::Shortcut,
            },
            "New Shortcut",
        ),
        MenuCommandId::NewTextDocument => MenuDispatchResult::ok(
            MenuAction::CreateNewItem {
                kind: NewItemKind::TextDocument,
            },
            "New Text Document",
        ),
        MenuCommandId::NewBitmapImage => MenuDispatchResult::ok(
            MenuAction::CreateNewItem {
                kind: NewItemKind::BitmapImage,
            },
            "New Bitmap Image",
        ),
        MenuCommandId::NewCompressedFolder => MenuDispatchResult::ok(
            MenuAction::CreateNewItem {
                kind: NewItemKind::CompressedFolder,
            },
            "New Compressed (zipped) Folder",
        ),
        MenuCommandId::NewBriefcase => MenuDispatchResult::ok(
            MenuAction::CreateNewItem {
                kind: NewItemKind::Briefcase,
            },
            "New Briefcase",
        ),
        MenuCommandId::NewWaveSound => MenuDispatchResult::ok(
            MenuAction::CreateNewItem {
                kind: NewItemKind::WaveSound,
            },
            "New Wave Sound",
        ),
        MenuCommandId::NewRichTextDocument => MenuDispatchResult::ok(
            MenuAction::CreateNewItem {
                kind: NewItemKind::RichTextDocument,
            },
            "New Rich Text Document",
        ),

        // Clipboard
        MenuCommandId::Cut => {
            ctx.has_clipboard_files = ctx.has_selection();
            ctx.clipboard_is_cut = true;
            MenuDispatchResult::ok(MenuAction::ClipboardOp(ClipboardOp::Cut), "Cut")
        }
        MenuCommandId::Copy => {
            ctx.has_clipboard_files = ctx.has_selection();
            ctx.clipboard_is_cut = false;
            MenuDispatchResult::ok(MenuAction::ClipboardOp(ClipboardOp::Copy), "Copy")
        }
        MenuCommandId::Paste => {
            MenuDispatchResult::ok(MenuAction::ClipboardOp(ClipboardOp::Paste), "Paste")
        }
        MenuCommandId::PasteShortcut => MenuDispatchResult::ok(
            MenuAction::ClipboardOp(ClipboardOp::PasteShortcut),
            "Paste shortcut",
        ),
        MenuCommandId::CopyPath => {
            MenuDispatchResult::ok(MenuAction::ClipboardOp(ClipboardOp::CopyPath), "Copy path")
        }

        // History / Navigation
        MenuCommandId::Undo => {
            MenuDispatchResult::ok(MenuAction::HistoryOp(HistoryOp::Undo), "Undo")
        }
        MenuCommandId::Redo => {
            MenuDispatchResult::ok(MenuAction::HistoryOp(HistoryOp::Redo), "Redo")
        }
        MenuCommandId::GoBack => {
            MenuDispatchResult::ok(MenuAction::HistoryOp(HistoryOp::Back), "Back")
        }
        MenuCommandId::GoForward => {
            MenuDispatchResult::ok(MenuAction::HistoryOp(HistoryOp::Forward), "Forward")
        }
        MenuCommandId::GoUp => {
            MenuDispatchResult::ok(MenuAction::HistoryOp(HistoryOp::Up), "Up one level")
        }
        MenuCommandId::GoHomePage => {
            MenuDispatchResult::ok(MenuAction::HistoryOp(HistoryOp::Home), "Home")
        }
        MenuCommandId::Refresh => {
            MenuDispatchResult::ok(MenuAction::HistoryOp(HistoryOp::Refresh), "Refresh")
        }

        // Selection
        MenuCommandId::SelectAll => {
            ctx.selected_count = ctx.total_item_count;
            MenuDispatchResult::ok(MenuAction::SelectionOp(SelectionOp::SelectAll), "Select all")
        }
        MenuCommandId::SelectNone => {
            ctx.selected_count = 0;
            MenuDispatchResult::ok(
                MenuAction::SelectionOp(SelectionOp::SelectNone),
                "Select none",
            )
        }
        MenuCommandId::InvertSelection => {
            ctx.selected_count = ctx.total_item_count.saturating_sub(ctx.selected_count);
            MenuDispatchResult::ok(
                MenuAction::SelectionOp(SelectionOp::InvertSelection),
                "Invert selection",
            )
        }

        // View modes
        MenuCommandId::ViewExtraLargeIcons => set_view(ctx, ExplorerViewMode::ExtraLargeIcons),
        MenuCommandId::ViewLargeIcons => set_view(ctx, ExplorerViewMode::LargeIcons),
        MenuCommandId::ViewMediumIcons => set_view(ctx, ExplorerViewMode::MediumIcons),
        MenuCommandId::ViewSmallIcons => set_view(ctx, ExplorerViewMode::SmallIcons),
        MenuCommandId::ViewIcons => set_view(ctx, ExplorerViewMode::Icons),
        MenuCommandId::ViewList => set_view(ctx, ExplorerViewMode::List),
        MenuCommandId::ViewDetails => set_view(ctx, ExplorerViewMode::Details),
        MenuCommandId::ViewTiles => set_view(ctx, ExplorerViewMode::Tiles),
        MenuCommandId::ViewContent => set_view(ctx, ExplorerViewMode::Content),
        MenuCommandId::ViewThumbnails => set_view(ctx, ExplorerViewMode::Thumbnails),
        MenuCommandId::ViewFilmstrip => set_view(ctx, ExplorerViewMode::Filmstrip),

        // Sort / Group
        MenuCommandId::SortByName => set_sort(ctx, SortField::Name),
        MenuCommandId::SortBySize => set_sort(ctx, SortField::Size),
        MenuCommandId::SortByType => set_sort(ctx, SortField::Type),
        MenuCommandId::SortByDateModified => set_sort(ctx, SortField::DateModified),
        MenuCommandId::SortByDateCreated => set_sort(ctx, SortField::DateCreated),
        MenuCommandId::SortByAuthors => set_sort(ctx, SortField::Authors),
        MenuCommandId::SortByTags => set_sort(ctx, SortField::Tags),
        MenuCommandId::SortAscending => {
            ctx.sort_order = SortOrder::Ascending;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Sort ascending")
        }
        MenuCommandId::SortDescending => {
            ctx.sort_order = SortOrder::Descending;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Sort descending")
        }
        MenuCommandId::GroupByName => set_group(ctx, Some(SortField::Name)),
        MenuCommandId::GroupBySize => set_group(ctx, Some(SortField::Size)),
        MenuCommandId::GroupByType => set_group(ctx, Some(SortField::Type)),
        MenuCommandId::GroupByDateModified => set_group(ctx, Some(SortField::DateModified)),
        MenuCommandId::GroupByNone => set_group(ctx, None),

        // Boolean toggles
        MenuCommandId::ToggleStandardButtons => {
            ctx.show_standard_buttons = !ctx.show_standard_buttons;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Standard Buttons")
        }
        MenuCommandId::ToggleAddressBar => {
            ctx.show_address_bar = !ctx.show_address_bar;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Address Bar")
        }
        MenuCommandId::ToggleLinksBar => {
            ctx.show_links_bar = !ctx.show_links_bar;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Links")
        }
        MenuCommandId::ToggleLockToolbars => {
            ctx.lock_toolbars = !ctx.lock_toolbars;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Lock the Toolbars")
        }
        MenuCommandId::ToggleStatusBar => {
            ctx.show_status_bar = !ctx.show_status_bar;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Status Bar")
        }
        MenuCommandId::ToggleMenuBar => {
            ctx.show_menu_bar = !ctx.show_menu_bar;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Menu Bar")
        }
        MenuCommandId::ToggleNavigationPane => {
            ctx.show_navigation_pane = !ctx.show_navigation_pane;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Navigation Pane")
        }
        MenuCommandId::ToggleNavExpandToOpenFolder => {
            ctx.nav_expand_to_open_folder = !ctx.nav_expand_to_open_folder;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Expand to open folder")
        }
        MenuCommandId::ToggleNavShowAllFolders => {
            ctx.nav_show_all_folders = !ctx.nav_show_all_folders;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Show all folders")
        }
        MenuCommandId::ToggleNavShowLibraries => {
            ctx.nav_show_libraries = !ctx.nav_show_libraries;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Show libraries")
        }
        MenuCommandId::TogglePreviewPane => {
            ctx.show_preview_pane = !ctx.show_preview_pane;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Preview Pane")
        }
        MenuCommandId::ToggleDetailsPane => {
            ctx.show_details_pane = !ctx.show_details_pane;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Details Pane")
        }
        MenuCommandId::ToggleItemCheckboxes => {
            ctx.show_item_checkboxes = !ctx.show_item_checkboxes;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Item check boxes")
        }
        MenuCommandId::ToggleFileExtensions => {
            ctx.show_file_extensions = !ctx.show_file_extensions;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle File name extensions")
        }
        MenuCommandId::ToggleHiddenItems => {
            ctx.show_hidden_items = !ctx.show_hidden_items;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Hidden items")
        }
        MenuCommandId::ToggleCompactView => {
            ctx.compact_view = !ctx.compact_view;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Compact view")
        }
        MenuCommandId::ToggleShowInGroups => {
            ctx.show_in_groups = !ctx.show_in_groups;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Show in Groups")
        }
        MenuCommandId::ToggleAutoArrange => {
            ctx.auto_arrange = !ctx.auto_arrange;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Auto Arrange")
        }
        MenuCommandId::ToggleAlignToGrid => {
            ctx.align_to_grid = !ctx.align_to_grid;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Align to Grid")
        }
        MenuCommandId::ToggleShowDesktopIcons => {
            ctx.show_desktop_icons = !ctx.show_desktop_icons;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Show Desktop Icons")
        }
        MenuCommandId::ToggleShowDesktopGadgets => {
            ctx.show_desktop_gadgets = !ctx.show_desktop_gadgets;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Show Desktop Gadgets")
        }
        MenuCommandId::ToggleLockWebItems => {
            ctx.lock_web_items = !ctx.lock_web_items;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Lock Web Items")
        }
        MenuCommandId::ToggleLockTaskbar => {
            ctx.taskbar_locked = !ctx.taskbar_locked;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Lock the Taskbar")
        }
        MenuCommandId::ProgManAutoArrange => {
            ctx.progman_auto_arrange = !ctx.progman_auto_arrange;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Auto Arrange")
        }
        MenuCommandId::ProgManMinimizeOnUse => {
            ctx.progman_minimize_on_use = !ctx.progman_minimize_on_use;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Minimize on Use")
        }
        MenuCommandId::ProgManSaveSettingsOnExit => {
            ctx.progman_save_settings_on_exit = !ctx.progman_save_settings_on_exit;
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle Save Settings on Exit")
        }

        // Classic Explorer Bars
        MenuCommandId::ExplorerBarSearch => toggle_explorer_bar(ctx, ExplorerBarKind::Search),
        MenuCommandId::ExplorerBarFavorites => toggle_explorer_bar(ctx, ExplorerBarKind::Favorites),
        MenuCommandId::ExplorerBarHistory => toggle_explorer_bar(ctx, ExplorerBarKind::History),
        MenuCommandId::ExplorerBarFolders => toggle_explorer_bar(ctx, ExplorerBarKind::Folders),
        MenuCommandId::ExplorerBarMedia => toggle_explorer_bar(ctx, ExplorerBarKind::Media),
        MenuCommandId::ExplorerBarTipOfTheDay => {
            toggle_explorer_bar(ctx, ExplorerBarKind::TipOfTheDay)
        }

        // File operations
        MenuCommandId::Delete => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::Delete { permanent: false }),
            "Delete",
        ),
        MenuCommandId::DeletePermanently => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::Delete { permanent: true }),
            "Permanently delete",
        ),
        MenuCommandId::ShowRecycleConfirmation => {
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Toggle recycle confirmation")
        }
        MenuCommandId::Rename => MenuDispatchResult::ok(MenuAction::FileOp(FileOp::Rename), "Rename"),
        MenuCommandId::MoveToFolder | MenuCommandId::ProgManMove => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::MoveTo), "Move to")
        }
        MenuCommandId::CopyToFolder | MenuCommandId::ProgManCopy => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::CopyTo), "Copy to")
        }
        MenuCommandId::CreateShortcut => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::CreateShortcut), "Create shortcut")
        }
        MenuCommandId::CompressToZip => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::CompressZip), "Compress to ZIP")
        }
        MenuCommandId::ExtractAll => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::ExtractAll), "Extract All")
        }
        MenuCommandId::BurnToDisc => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::BurnToDisc), "Burn to disc")
        }
        MenuCommandId::Email => MenuDispatchResult::ok(MenuAction::FileOp(FileOp::Email), "Email"),
        MenuCommandId::Print => MenuDispatchResult::ok(MenuAction::FileOp(FileOp::Print), "Print"),
        MenuCommandId::Fax => MenuDispatchResult::ok(MenuAction::FileOp(FileOp::Fax), "Fax"),
        MenuCommandId::Edit => MenuDispatchResult::ok(MenuAction::FileOp(FileOp::Edit), "Edit"),
        MenuCommandId::Play => MenuDispatchResult::ok(MenuAction::FileOp(FileOp::Play), "Play"),
        MenuCommandId::PlayAll => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::PlayAll), "Play all")
        }
        MenuCommandId::SlideShow => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::SlideShow), "Slide show")
        }
        MenuCommandId::RotateLeft => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::RotateLeft), "Rotate left")
        }
        MenuCommandId::RotateRight => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::RotateRight), "Rotate right")
        }
        MenuCommandId::SetAsDesktopBackground => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::SetAsDesktopBackground),
            "Set as desktop background",
        ),
        MenuCommandId::EmptyRecycleBin => {
            ctx.recycle_bin_empty = true;
            MenuDispatchResult::ok(
                MenuAction::FileOp(FileOp::EmptyRecycleBin),
                "Empty Recycle Bin",
            )
        }
        MenuCommandId::RestoreAllItems => {
            ctx.recycle_bin_empty = true;
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::RestoreAll), "Restore all items")
        }
        MenuCommandId::RestoreSelectedItems => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::RestoreSelected),
            "Restore selected items",
        ),
        MenuCommandId::FormatDrive => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::FormatDrive), "Format drive")
        }
        MenuCommandId::EjectDrive => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::EjectDrive), "Eject drive")
        }
        MenuCommandId::TurnOnBitLocker => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::TurnOnBitLocker),
            "Turn on BitLocker",
        ),
        MenuCommandId::AutoPlay => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::AutoPlay), "AutoPlay")
        }
        MenuCommandId::OptimizeDrive => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::OptimizeDrive), "Optimize drive")
        }
        MenuCommandId::DiskCleanup => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::DiskCleanup), "Disk Cleanup")
        }
        MenuCommandId::PinToQuickAccess => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::PinToQuickAccess),
            "Pin to Quick access",
        ),
        MenuCommandId::PinToFavorites => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::PinToFavorites),
            "Pin to Favorites",
        ),
        MenuCommandId::PinToStart => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::PinToStart), "Pin to Start")
        }
        MenuCommandId::IncludeInLibrary => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::IncludeInLibrary),
            "Include in library",
        ),
        MenuCommandId::AlwaysAvailableOffline => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::AlwaysAvailableOffline),
            "Always available offline",
        ),
        MenuCommandId::HideSelectedItems => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::HideSelected),
            "Hide selected items",
        ),
        MenuCommandId::RemoveProperties => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::RemoveProperties),
            "Remove properties",
        ),
        MenuCommandId::RestorePreviousVersions => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::RestorePreviousVersions),
            "Restore previous versions",
        ),
        MenuCommandId::StopSharing => {
            MenuDispatchResult::ok(MenuAction::FileOp(FileOp::StopSharing), "Stop sharing")
        }
        MenuCommandId::SendToCompressedFolder => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::SendToCompressedFolder),
            "Send to Compressed folder",
        ),
        MenuCommandId::SendToDesktopShortcut => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::SendToDesktopShortcut),
            "Send to Desktop (create shortcut)",
        ),
        MenuCommandId::SendToDocuments => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::SendToDocuments),
            "Send to Documents",
        ),
        MenuCommandId::SendToMailRecipient => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::SendToMailRecipient),
            "Send to Mail recipient",
        ),
        MenuCommandId::SendToFloppy => MenuDispatchResult::ok(
            MenuAction::FileOp(FileOp::SendToFloppy),
            "Send to 3 1/2 Floppy (A:)",
        ),

        // Dialogs
        MenuCommandId::Properties => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::Properties),
            "Properties",
        ),
        MenuCommandId::RecycleBinProperties => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::RecycleBinProperties),
            "Recycle Bin Properties",
        ),
        MenuCommandId::FolderOptions => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::FolderOptions),
            "Folder Options",
        ),
        MenuCommandId::MapNetworkDrive => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::MapNetworkDrive),
            "Map Network Drive",
        ),
        MenuCommandId::DisconnectNetworkDrive => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::DisconnectNetworkDrive),
            "Disconnect Network Drive",
        ),
        MenuCommandId::AddNetworkLocation => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::AddNetworkLocation),
            "Add a network location",
        ),
        MenuCommandId::CustomizeToolbar => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::CustomizeToolbar),
            "Customize Toolbar",
        ),
        MenuCommandId::ChooseDetails | MenuCommandId::AddColumns => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::ChooseDetails),
            "Choose Details",
        ),
        MenuCommandId::CustomizeThisFolder => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::CustomizeFolder),
            "Customize This Folder",
        ),
        MenuCommandId::AddToFavorites => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::AddToFavorites),
            "Add to Favorites",
        ),
        MenuCommandId::OrganizeFavorites => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::OrganizeFavorites),
            "Organize Favorites",
        ),
        MenuCommandId::OpenFavoriteLink => {
            MenuDispatchResult::ok(MenuAction::OpenStartLocation(cmd), "Open favorite")
        }
        MenuCommandId::AboutWindows => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::AboutWindows),
            "About Windows",
        ),
        MenuCommandId::StartRun | MenuCommandId::ProgManRun => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::RunDialog),
            "Run",
        ),
        MenuCommandId::FindOrSearch => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::FindSearch),
            "Search",
        ),
        MenuCommandId::DisplaySettings => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::DisplaySettings),
            "Display settings",
        ),
        MenuCommandId::ScreenResolution => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::ScreenResolution),
            "Screen resolution",
        ),
        MenuCommandId::Gadgets => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::Gadgets),
            "Desktop Gadgets",
        ),
        MenuCommandId::Personalize => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::Personalize),
            "Personalize",
        ),
        MenuCommandId::ActiveDesktopCustomize => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::ActiveDesktopCustomize),
            "Customize My Desktop",
        ),
        MenuCommandId::TaskbarProperties => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::TaskbarProperties),
            "Taskbar and Start Menu Properties",
        ),
        MenuCommandId::TaskbarSettings => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::TaskbarSettings),
            "Taskbar settings",
        ),
        MenuCommandId::SystemProperties => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::SystemProperties),
            "System Properties",
        ),
        MenuCommandId::UninstallOrChangeProgram => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::UninstallPrograms),
            "Programs and Features",
        ),
        MenuCommandId::OpenControlPanel => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::ControlPanel),
            "Control Panel",
        ),
        MenuCommandId::NetworkAndSharingCenter => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::NetworkAndSharingCenter),
            "Network and Sharing Center",
        ),
        MenuCommandId::AddWirelessDevice => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::AddWirelessDevice),
            "Add a wireless device",
        ),
        MenuCommandId::AddPrinter => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::AddPrinter),
            "Add a printer",
        ),
        MenuCommandId::ManageComputer => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::ManageComputer),
            "Computer Management",
        ),
        MenuCommandId::OpenTaskManager => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::TaskManager),
            "Task Manager",
        ),
        MenuCommandId::HelpTopics | MenuCommandId::HelpLegalCheck => {
            MenuDispatchResult::ok(MenuAction::OpenDialog(ExplorerDialogKind::Help), "Help")
        }
        MenuCommandId::SyncCenter => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::SyncCenter),
            "Sync Center",
        ),
        MenuCommandId::Share | MenuCommandId::ShareWithSpecificPeople => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::ShareDialog),
            "Share",
        ),
        MenuCommandId::AdvancedSecurity => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::AdvancedSecurity),
            "Advanced Security",
        ),
        MenuCommandId::FileHistory | MenuCommandId::AccessMedia => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::FileHistory),
            "File History",
        ),
        MenuCommandId::RunDesktopCleanupWizard => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::DesktopCleanupWizard),
            "Desktop Cleanup Wizard",
        ),
        MenuCommandId::StartDefaultPrograms => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::DefaultPrograms),
            "Default Programs",
        ),
        MenuCommandId::StartPrinters => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::Printers),
            "Printers",
        ),
        MenuCommandId::StartWindowsUpdate => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::WindowsUpdate),
            "Windows Update",
        ),
        MenuCommandId::ProgManNewItem => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::ProgManNewItem),
            "New Program Object",
        ),
        MenuCommandId::WinFileCopyDisk => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::WinFileCopyDisk),
            "Copy Disk",
        ),
        MenuCommandId::WinFileLabelDisk => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::WinFileLabelDisk),
            "Label Disk",
        ),
        MenuCommandId::WinFileFormatDisk => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::WinFileFormatDisk),
            "Format Disk",
        ),
        MenuCommandId::WinFileMakeSystemDisk => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::WinFileMakeSystemDisk),
            "Make System Disk",
        ),
        MenuCommandId::WinFileSelectDrive => MenuDispatchResult::ok(
            MenuAction::OpenDialog(ExplorerDialogKind::WinFileSelectDrive),
            "Select Drive",
        ),

        // Shells / Terminals
        MenuCommandId::OpenPowerShell => MenuDispatchResult::ok(
            MenuAction::LaunchShellApp {
                command: "powershell.exe".to_string(),
                elevated: false,
            },
            "Open Windows PowerShell",
        ),
        MenuCommandId::OpenPowerShellAdmin => MenuDispatchResult::ok(
            MenuAction::LaunchShellApp {
                command: "powershell.exe".to_string(),
                elevated: true,
            },
            "Open Windows PowerShell (Administrator)",
        ),
        MenuCommandId::OpenCommandPrompt => MenuDispatchResult::ok(
            MenuAction::LaunchShellApp {
                command: "cmd.exe".to_string(),
                elevated: false,
            },
            "Open Command Prompt",
        ),
        MenuCommandId::OpenCommandPromptAdmin => MenuDispatchResult::ok(
            MenuAction::LaunchShellApp {
                command: "cmd.exe".to_string(),
                elevated: true,
            },
            "Open Command Prompt (Administrator)",
        ),
        MenuCommandId::OpenInTerminal => MenuDispatchResult::ok(
            MenuAction::LaunchShellApp {
                command: "wt.exe".to_string(),
                elevated: false,
            },
            "Open in Terminal",
        ),

        // Window arrangement / close
        MenuCommandId::CascadeWindows => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::Cascade),
            "Cascade windows",
        ),
        MenuCommandId::TileWindowsHorizontally => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::TileHorizontal),
            "Tile windows horizontally",
        ),
        MenuCommandId::TileWindowsVertically => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::TileVertical),
            "Tile windows vertically",
        ),
        MenuCommandId::ShowWindowsStacked => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::ShowStacked),
            "Show windows stacked",
        ),
        MenuCommandId::ShowWindowsSideBySide => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::ShowSideBySide),
            "Show windows side by side",
        ),
        MenuCommandId::MinimizeAllWindows => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::MinimizeAll),
            "Minimize all windows",
        ),
        MenuCommandId::ShowDesktop => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::ShowDesktop),
            "Show the desktop",
        ),
        MenuCommandId::LineUpIcons => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::LineUpIcons),
            "Line up icons",
        ),
        MenuCommandId::SizeAllColumnsToFit => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::SizeAllColumnsToFit),
            "Size all columns to fit",
        ),
        MenuCommandId::CloseWindow => MenuDispatchResult::ok(
            MenuAction::WindowArrangement(WindowArrangeOp::CloseWindow),
            "Close",
        ),

        // Win11 classic fallback
        MenuCommandId::ShowMoreOptions => MenuDispatchResult::ok(
            MenuAction::ShowClassicContextMenu,
            "Show more options (Shift+F10)",
        ),

        // Taskbar customization toggles & WinFile tree commands
        MenuCommandId::TaskbarSearchHidden
        | MenuCommandId::TaskbarSearchIcon
        | MenuCommandId::TaskbarSearchBox
        | MenuCommandId::TaskbarToggleCortana
        | MenuCommandId::TaskbarToggleTaskView
        | MenuCommandId::TaskbarTogglePeople
        | MenuCommandId::TaskbarToggleInkWorkspace
        | MenuCommandId::TaskbarToggleTouchKeyboard
        | MenuCommandId::TaskbarToggleNewsAndInterests
        | MenuCommandId::TaskbarNewToolbar
        | MenuCommandId::TaskbarToolbarAddress
        | MenuCommandId::TaskbarToolbarLinks
        | MenuCommandId::TaskbarToolbarDesktop
        | MenuCommandId::TaskbarToolbarQuickLaunch
        | MenuCommandId::WinFileExpandOneLevel
        | MenuCommandId::WinFileExpandBranch
        | MenuCommandId::WinFileExpandAll
        | MenuCommandId::WinFileCollapseBranch => {
            MenuDispatchResult::ok(MenuAction::StateUpdated, "Updated UI state")
        }

        // Start Menu navigation & app launches
        MenuCommandId::StartLaunchApp(app_id) => MenuDispatchResult::ok(
            MenuAction::LaunchStartApp { app_id },
            format!("Launch app {}", app_id),
        ),
        MenuCommandId::StartOpenRecentFile(_)
        | MenuCommandId::StartPrograms
        | MenuCommandId::StartAllPrograms
        | MenuCommandId::StartAllApps
        | MenuCommandId::StartDocuments
        | MenuCommandId::StartMyDocuments
        | MenuCommandId::StartMyRecentDocuments
        | MenuCommandId::StartMyPictures
        | MenuCommandId::StartMyMusic
        | MenuCommandId::StartGames
        | MenuCommandId::StartMyComputer
        | MenuCommandId::StartMyNetworkPlaces
        | MenuCommandId::StartSettings
        | MenuCommandId::StartUserProfile
        | MenuCommandId::StartHamburgerToggle => {
            MenuDispatchResult::ok(MenuAction::OpenStartLocation(cmd), "Open Start location")
        }

        // Power / Session
        MenuCommandId::PowerShutDown
        | MenuCommandId::PowerTurnOffComputer
        | MenuCommandId::ExitWindows => {
            MenuDispatchResult::ok(MenuAction::PowerAction(PowerOp::ShutDown), "Shut down")
        }
        MenuCommandId::PowerRestart => {
            MenuDispatchResult::ok(MenuAction::PowerAction(PowerOp::Restart), "Restart")
        }
        MenuCommandId::PowerSleep => {
            MenuDispatchResult::ok(MenuAction::PowerAction(PowerOp::Sleep), "Sleep")
        }
        MenuCommandId::PowerHibernate => {
            MenuDispatchResult::ok(MenuAction::PowerAction(PowerOp::Hibernate), "Hibernate")
        }
        MenuCommandId::PowerLock => {
            MenuDispatchResult::ok(MenuAction::PowerAction(PowerOp::Lock), "Lock")
        }
        MenuCommandId::PowerLogOff => {
            MenuDispatchResult::ok(MenuAction::PowerAction(PowerOp::LogOff), "Log off")
        }
        MenuCommandId::PowerSwitchUser => {
            MenuDispatchResult::ok(MenuAction::PowerAction(PowerOp::SwitchUser), "Switch user")
        }
    }
}

/// Resolve a keyboard shortcut (`Ctrl+X`, `Ctrl+C`, `Ctrl+V`, `Ctrl+Z`, `Ctrl+Y`,
/// `Ctrl+A`, `Ctrl+Shift+N`, `F2`, `F5`, `Del`, `Shift+Del`, `Alt+Enter`,
/// `Backspace`, `Alt+Left`, `Alt+Right`, `Alt+P`, `Shift+F10`) to a [`MenuCommandId`].
pub fn resolve_accelerator(
    edition: WindowsEdition,
    ctrl: bool,
    shift: bool,
    alt: bool,
    key: &str,
) -> Option<MenuCommandId> {
    let k = key.to_ascii_uppercase();
    match (ctrl, shift, alt, k.as_str()) {
        (true, false, false, "X") => Some(MenuCommandId::Cut),
        (true, false, false, "C") => Some(MenuCommandId::Copy),
        (true, false, false, "V") => Some(MenuCommandId::Paste),
        (true, false, false, "Z") => Some(MenuCommandId::Undo),
        (true, false, false, "Y") => Some(MenuCommandId::Redo),
        (true, false, false, "A") => Some(MenuCommandId::SelectAll),
        (true, false, false, "N") => Some(MenuCommandId::OpenInNewWindow),
        (true, false, false, "W") => Some(MenuCommandId::CloseWindow),
        (true, false, false, "E") => Some(MenuCommandId::ExplorerBarSearch),
        (true, false, false, "I") => Some(MenuCommandId::ExplorerBarFavorites),
        (true, false, false, "H") => Some(MenuCommandId::ExplorerBarHistory),
        (true, true, false, "N") => Some(MenuCommandId::NewFolder),
        (true, true, false, "C") if edition == WindowsEdition::Win11 => {
            Some(MenuCommandId::CopyPath)
        }
        (false, false, false, "F2") => Some(MenuCommandId::Rename),
        (false, false, false, "F5") => Some(MenuCommandId::Refresh),
        (false, false, false, "DELETE") | (false, false, false, "DEL") => {
            Some(MenuCommandId::Delete)
        }
        (false, true, false, "DELETE") | (false, true, false, "DEL") => {
            Some(MenuCommandId::DeletePermanently)
        }
        (false, false, true, "ENTER") => Some(MenuCommandId::Properties),
        (false, false, false, "BACKSPACE") => Some(MenuCommandId::GoUp),
        (false, false, true, "LEFT") => Some(MenuCommandId::GoBack),
        (false, false, true, "RIGHT") => Some(MenuCommandId::GoForward),
        (false, false, true, "HOME") => Some(MenuCommandId::GoHomePage),
        (false, false, true, "P") => Some(MenuCommandId::TogglePreviewPane),
        (false, true, true, "P") => Some(MenuCommandId::ToggleDetailsPane),
        (false, true, false, "F10") if edition == WindowsEdition::Win11 => {
            Some(MenuCommandId::ShowMoreOptions)
        }
        _ => None,
    }
}

fn set_view(ctx: &mut MenuStateContext, mode: ExplorerViewMode) -> MenuDispatchResult {
    ctx.view_mode = mode;
    MenuDispatchResult::ok(
        MenuAction::StateUpdated,
        format!("View: {}", mode.modern_label()),
    )
}

fn set_sort(ctx: &mut MenuStateContext, field: SortField) -> MenuDispatchResult {
    ctx.sort_by = field;
    MenuDispatchResult::ok(MenuAction::StateUpdated, format!("Sort by {:?}", field))
}

fn set_group(ctx: &mut MenuStateContext, field: Option<SortField>) -> MenuDispatchResult {
    ctx.group_by = field;
    ctx.show_in_groups = field.is_some();
    MenuDispatchResult::ok(MenuAction::StateUpdated, format!("Group by {:?}", field))
}

fn toggle_explorer_bar(ctx: &mut MenuStateContext, bar: ExplorerBarKind) -> MenuDispatchResult {
    if ctx.explorer_bar == Some(bar) {
        ctx.explorer_bar = None;
    } else {
        ctx.explorer_bar = Some(bar);
    }
    MenuDispatchResult::ok(MenuAction::StateUpdated, format!("Explorer Bar: {:?}", bar))
}
