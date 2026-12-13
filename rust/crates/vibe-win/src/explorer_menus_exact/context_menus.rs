//! 1:1 exact Desktop, Folder background, File, Folder, Drive, Recycle Bin, and
//! Taskbar context menus across all 11 Windows editions.

use super::classic_menubar::{build_arrange_icons_submenu, build_new_submenu};
use super::types::{
    ExplorerViewMode, MenuCommandId, MenuItem, MenuStateContext, SortField, SortOrder,
    WindowsEdition,
};

/// Surface or shell object right-clicked by the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ContextMenuTarget {
    DesktopBackground,
    FolderBackground,
    FileItem,
    FolderItem,
    DriveItem,
    RecycleBinIcon,
    Taskbar,
}

/// Build the 1:1 exact context menu for `target` under `ctx.edition`.
pub fn build_context_menu(ctx: &MenuStateContext, target: ContextMenuTarget) -> Vec<MenuItem> {
    match target {
        ContextMenuTarget::DesktopBackground => build_desktop_background_menu(ctx),
        ContextMenuTarget::FolderBackground => build_folder_background_menu(ctx),
        ContextMenuTarget::FileItem => build_file_item_menu(ctx),
        ContextMenuTarget::FolderItem => build_folder_item_menu(ctx),
        ContextMenuTarget::DriveItem => build_drive_item_menu(ctx),
        ContextMenuTarget::RecycleBinIcon => build_recycle_bin_menu(ctx),
        ContextMenuTarget::Taskbar => build_taskbar_menu(ctx),
    }
}

fn build_desktop_background_menu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let can_paste = ctx.has_clipboard_files;
    let mut items = Vec::new();

    match ctx.edition {
        WindowsEdition::Win31 => {
            items.push(MenuItem::action(
                MenuCommandId::LineUpIcons,
                "&Arrange Icons",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::OpenTaskManager,
                "&Switch To...",
                Some("Ctrl+Esc"),
                true,
            ));
        }
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000 => {
            if matches!(
                ctx.edition,
                WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000
            ) {
                items.push(MenuItem::submenu(
                    MenuCommandId::SubmenuContainer,
                    "Active &Desktop",
                    true,
                    vec![MenuItem::action(
                        MenuCommandId::ActiveDesktopCustomize,
                        "&Customize My Desktop...",
                        None,
                        true,
                    )],
                ));
                items.push(MenuItem::separator());
            }
            items.push(MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Arrange &Icons",
                true,
                vec![
                    MenuItem::radio(
                        MenuCommandId::SortByName,
                        "by &Name",
                        None,
                        true,
                        ctx.sort_by == SortField::Name,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortByType,
                        "by &Type",
                        None,
                        true,
                        ctx.sort_by == SortField::Type,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortBySize,
                        "by &Size",
                        None,
                        true,
                        ctx.sort_by == SortField::Size,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortByDateModified,
                        "by &Date",
                        None,
                        true,
                        ctx.sort_by == SortField::DateModified,
                    ),
                    MenuItem::separator(),
                    MenuItem::checkbox(
                        MenuCommandId::ToggleAutoArrange,
                        "&Auto Arrange",
                        None,
                        true,
                        ctx.auto_arrange,
                    ),
                ],
            ));
            items.push(MenuItem::action(
                MenuCommandId::LineUpIcons,
                "Lin&e up Icons",
                None,
                true,
            ));
            if !matches!(ctx.edition, WindowsEdition::Win95 | WindowsEdition::WinNt4) {
                items.push(MenuItem::action(
                    MenuCommandId::Refresh,
                    "R&efresh",
                    None,
                    true,
                ));
            }
            items.push(MenuItem::separator());
            items.push(MenuItem::action(
                MenuCommandId::Paste,
                "&Paste",
                None,
                can_paste,
            ));
            items.push(MenuItem::action(
                MenuCommandId::PasteShortcut,
                "Paste &Shortcut",
                None,
                can_paste && !ctx.clipboard_is_cut,
            ));
            if ctx.can_undo {
                items.push(MenuItem::action(MenuCommandId::Undo, "&Undo", None, true));
            }
            items.push(MenuItem::separator());
            items.push(MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Ne&w",
                true,
                build_new_submenu(ctx),
            ));
            items.push(MenuItem::separator());
            items.push(MenuItem::action(
                MenuCommandId::Properties,
                "P&roperties",
                None,
                true,
            ));
        }
        WindowsEdition::WinXp => {
            let mut arrange = build_arrange_icons_submenu(ctx);
            arrange.push(MenuItem::separator());
            arrange.push(MenuItem::checkbox(
                MenuCommandId::ToggleShowDesktopIcons,
                "Show &Desktop Icons",
                None,
                true,
                ctx.show_desktop_icons,
            ));
            arrange.push(MenuItem::checkbox(
                MenuCommandId::ToggleLockWebItems,
                "Lock &Web Items on Desktop",
                None,
                true,
                ctx.lock_web_items,
            ));
            arrange.push(MenuItem::action(
                MenuCommandId::RunDesktopCleanupWizard,
                "&Run Desktop Cleanup Wizard",
                None,
                true,
            ));

            items.push(MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Arrange &Icons By",
                true,
                arrange,
            ));
            items.push(MenuItem::action(
                MenuCommandId::Refresh,
                "R&efresh",
                None,
                true,
            ));
            items.push(MenuItem::separator());
            items.push(MenuItem::action(
                MenuCommandId::Paste,
                "&Paste",
                None,
                can_paste,
            ));
            items.push(MenuItem::action(
                MenuCommandId::PasteShortcut,
                "Paste &Shortcut",
                None,
                can_paste && !ctx.clipboard_is_cut,
            ));
            items.push(MenuItem::action(
                MenuCommandId::Undo,
                "&Undo",
                Some("Ctrl+Z"),
                ctx.can_undo,
            ));
            items.push(MenuItem::separator());
            items.push(MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Ne&w",
                true,
                build_new_submenu(ctx),
            ));
            items.push(MenuItem::separator());
            items.push(MenuItem::action(
                MenuCommandId::Properties,
                "P&roperties",
                None,
                true,
            ));
        }
        WindowsEdition::Win7
        | WindowsEdition::Win81
        | WindowsEdition::Win10
        | WindowsEdition::Win11 => {
            let mut view_items = vec![
                MenuItem::radio(
                    MenuCommandId::ViewLargeIcons,
                    "La&rge icons",
                    None,
                    true,
                    ctx.view_mode == ExplorerViewMode::LargeIcons,
                ),
                MenuItem::radio(
                    MenuCommandId::ViewMediumIcons,
                    "&Medium icons",
                    None,
                    true,
                    ctx.view_mode == ExplorerViewMode::MediumIcons,
                ),
                MenuItem::radio(
                    MenuCommandId::ViewSmallIcons,
                    "S&mall icons",
                    None,
                    true,
                    ctx.view_mode == ExplorerViewMode::SmallIcons,
                ),
                MenuItem::separator(),
                MenuItem::checkbox(
                    MenuCommandId::ToggleAutoArrange,
                    "&Auto arrange icons",
                    None,
                    true,
                    ctx.auto_arrange,
                ),
                MenuItem::checkbox(
                    MenuCommandId::ToggleAlignToGrid,
                    "A&lign icons to grid",
                    None,
                    true,
                    ctx.align_to_grid,
                ),
                MenuItem::separator(),
                MenuItem::checkbox(
                    MenuCommandId::ToggleShowDesktopIcons,
                    "Show &desktop icons",
                    None,
                    true,
                    ctx.show_desktop_icons,
                ),
            ];
            if ctx.edition == WindowsEdition::Win7 {
                view_items.push(MenuItem::checkbox(
                    MenuCommandId::ToggleShowDesktopGadgets,
                    "Show desktop &gadgets",
                    None,
                    true,
                    ctx.show_desktop_gadgets,
                ));
            }

            items.push(MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "&View",
                true,
                view_items,
            ));
            items.push(MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "S&ort by",
                true,
                build_modern_sort_submenu(ctx),
            ));
            items.push(MenuItem::action(
                MenuCommandId::Refresh,
                "R&efresh",
                None,
                true,
            ));
            items.push(MenuItem::separator());
            items.push(MenuItem::action(
                MenuCommandId::Paste,
                "&Paste",
                None,
                can_paste,
            ));
            items.push(MenuItem::action(
                MenuCommandId::PasteShortcut,
                "Paste &shortcut",
                None,
                can_paste && !ctx.clipboard_is_cut,
            ));
            items.push(MenuItem::action(
                MenuCommandId::Undo,
                "&Undo",
                Some("Ctrl+Z"),
                ctx.can_undo,
            ));
            items.push(MenuItem::separator());
            items.push(MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Ne&w",
                true,
                build_new_submenu(ctx),
            ));
            if ctx.edition == WindowsEdition::Win11 {
                items.push(MenuItem::separator());
                items.push(MenuItem::action(
                    MenuCommandId::OpenInTerminal,
                    "Open in Terminal",
                    None,
                    true,
                ));
            }
            items.push(MenuItem::separator());
            match ctx.edition {
                WindowsEdition::Win7 => {
                    items.push(MenuItem::action(
                        MenuCommandId::ScreenResolution,
                        "Screen &resolution",
                        None,
                        true,
                    ));
                    items.push(MenuItem::action(
                        MenuCommandId::Gadgets,
                        "&Gadgets",
                        None,
                        true,
                    ));
                    items.push(MenuItem::action(
                        MenuCommandId::Personalize,
                        "Pe&rsonalize",
                        None,
                        true,
                    ));
                }
                WindowsEdition::Win81 => {
                    items.push(MenuItem::action(
                        MenuCommandId::ScreenResolution,
                        "Screen &resolution",
                        None,
                        true,
                    ));
                    items.push(MenuItem::action(
                        MenuCommandId::Personalize,
                        "Pe&rsonalize",
                        None,
                        true,
                    ));
                }
                WindowsEdition::Win10 | WindowsEdition::Win11 => {
                    items.push(MenuItem::action(
                        MenuCommandId::DisplaySettings,
                        "&Display settings",
                        None,
                        true,
                    ));
                    items.push(MenuItem::action(
                        MenuCommandId::Personalize,
                        "Pe&rsonalize",
                        None,
                        true,
                    ));
                }
                _ => {}
            }
        }
    }

    items
}

fn build_folder_background_menu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let can_paste = ctx.has_clipboard_files && ctx.can_create_or_paste_here();
    let mut items = Vec::new();

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "&View",
            true,
            build_modern_view_submenu(ctx),
        ));
        items.push(MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "S&ort by",
            true,
            build_modern_sort_submenu(ctx),
        ));
        items.push(MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "Group &by",
            true,
            build_modern_group_submenu(ctx),
        ));
    } else {
        items.push(MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "&View",
            true,
            vec![
                MenuItem::radio(
                    MenuCommandId::ViewLargeIcons,
                    "Lar&ge Icons",
                    None,
                    true,
                    ctx.view_mode == ExplorerViewMode::LargeIcons,
                ),
                MenuItem::radio(
                    MenuCommandId::ViewSmallIcons,
                    "S&mall Icons",
                    None,
                    true,
                    ctx.view_mode == ExplorerViewMode::SmallIcons,
                ),
                MenuItem::radio(
                    MenuCommandId::ViewList,
                    "&List",
                    None,
                    true,
                    ctx.view_mode == ExplorerViewMode::List,
                ),
                MenuItem::radio(
                    MenuCommandId::ViewDetails,
                    "&Details",
                    None,
                    true,
                    ctx.view_mode == ExplorerViewMode::Details,
                ),
            ],
        ));
        items.push(MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "Arrange &Icons By",
            true,
            build_arrange_icons_submenu(ctx),
        ));
    }

    items.push(MenuItem::action(
        MenuCommandId::Refresh,
        "R&efresh",
        None,
        true,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::CustomizeThisFolder,
        "Customize this &folder...",
        None,
        ctx.can_create_or_paste_here(),
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Paste,
        "&Paste",
        None,
        can_paste,
    ));
    items.push(MenuItem::action(
        MenuCommandId::PasteShortcut,
        "Paste &shortcut",
        None,
        can_paste && !ctx.clipboard_is_cut,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Undo,
        "&Undo",
        Some("Ctrl+Z"),
        ctx.can_undo,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::submenu(
        MenuCommandId::SubmenuContainer,
        "Ne&w",
        ctx.can_create_or_paste_here(),
        build_new_submenu(ctx),
    ));
    if ctx.edition == WindowsEdition::Win11 {
        items.push(MenuItem::action(
            MenuCommandId::OpenInTerminal,
            "Open in Terminal",
            None,
            true,
        ));
    }
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Properties,
        "P&roperties",
        Some("Alt+Enter"),
        true,
    ));

    items
}

fn build_file_item_menu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = vec![MenuItem::default_action(
        MenuCommandId::Open,
        "&Open",
        None,
        true,
    )];

    if ctx.selected_is_executable
        && matches!(
            ctx.edition,
            WindowsEdition::Win7
                | WindowsEdition::Win81
                | WindowsEdition::Win10
                | WindowsEdition::Win11
        )
    {
        items.push(MenuItem::action(
            MenuCommandId::RunAsAdmin,
            "Run as &administrator",
            None,
            true,
        ));
    }

    items.push(MenuItem::action(MenuCommandId::Edit, "&Edit", None, true));
    items.push(MenuItem::action(MenuCommandId::Print, "&Print", None, true));
    items.push(MenuItem::action(
        MenuCommandId::OpenWith,
        "Open wit&h",
        None,
        true,
    ));

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::separator());
        items.push(MenuItem::action(
            MenuCommandId::Share,
            if ctx.edition == WindowsEdition::Win7 {
                "S&hare with"
            } else {
                "Give access &to"
            },
            None,
            true,
        ));
        items.push(MenuItem::action(
            MenuCommandId::RestorePreviousVersions,
            "Restore previous &versions",
            None,
            true,
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::submenu(
        MenuCommandId::SubmenuContainer,
        "Se&nd to",
        true,
        build_send_to_submenu(ctx),
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Cut,
        "Cu&t",
        Some("Ctrl+X"),
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Copy,
        "&Copy",
        Some("Ctrl+C"),
        true,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::CreateShortcut,
        "Create &shortcut",
        None,
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Delete,
        "&Delete",
        Some("Del"),
        !ctx.selected_is_read_only,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Rename,
        "Rena&me",
        Some("F2"),
        !ctx.selected_is_read_only,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Properties,
        "P&roperties",
        Some("Alt+Enter"),
        true,
    ));

    items
}

fn build_folder_item_menu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = vec![MenuItem::default_action(
        MenuCommandId::Open,
        "&Open",
        None,
        true,
    )];

    if ctx.edition == WindowsEdition::Win11 {
        items.push(MenuItem::action(
            MenuCommandId::OpenInNewTab,
            "Open in new tab",
            None,
            true,
        ));
    }

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::action(
            MenuCommandId::OpenInNewWindow,
            "Open in new &window",
            None,
            true,
        ));
    } else if ctx.edition != WindowsEdition::Win31 {
        items.push(MenuItem::action(
            MenuCommandId::Explore,
            "&Explore",
            None,
            true,
        ));
        let search_label = if matches!(
            ctx.edition,
            WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4
        ) {
            "&Find..."
        } else {
            "&Search..."
        };
        items.push(MenuItem::action(
            MenuCommandId::FindOrSearch,
            search_label,
            None,
            true,
        ));
    }

    if matches!(ctx.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
        items.push(MenuItem::action(
            MenuCommandId::PinToQuickAccess,
            "Pin to Quick access",
            None,
            true,
        ));
    }

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10
    ) {
        items.push(MenuItem::action(
            MenuCommandId::IncludeInLibrary,
            "Include in &library",
            None,
            true,
        ));
    }

    if matches!(
        ctx.edition,
        WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::action(
            MenuCommandId::PinToStart,
            "Pin to Start",
            None,
            true,
        ));
    }

    if ctx.edition == WindowsEdition::Win11 {
        items.push(MenuItem::action(
            MenuCommandId::OpenInTerminal,
            "Open in Terminal",
            None,
            true,
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::submenu(
        MenuCommandId::SubmenuContainer,
        "Se&nd to",
        true,
        build_send_to_submenu(ctx),
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Cut,
        "Cu&t",
        Some("Ctrl+X"),
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Copy,
        "&Copy",
        Some("Ctrl+C"),
        true,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::CreateShortcut,
        "Create &shortcut",
        None,
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Delete,
        "&Delete",
        Some("Del"),
        !ctx.selected_is_read_only,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Rename,
        "Rena&me",
        Some("F2"),
        !ctx.selected_is_read_only,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Properties,
        "P&roperties",
        Some("Alt+Enter"),
        true,
    ));

    items
}

fn build_drive_item_menu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = vec![MenuItem::default_action(
        MenuCommandId::Open,
        "&Open",
        None,
        true,
    )];

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::action(
            MenuCommandId::OpenInNewWindow,
            "Open in new &window",
            None,
            true,
        ));
    } else if ctx.edition != WindowsEdition::Win31 {
        items.push(MenuItem::action(
            MenuCommandId::Explore,
            "&Explore",
            None,
            true,
        ));
    }

    if matches!(ctx.edition, WindowsEdition::Win10 | WindowsEdition::Win11) {
        items.push(MenuItem::action(
            MenuCommandId::PinToQuickAccess,
            "Pin to Quick access",
            None,
            true,
        ));
    }

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::action(
            MenuCommandId::TurnOnBitLocker,
            "Turn on BitLocker...",
            None,
            true,
        ));
    }

    if ctx.selected_is_removable_drive {
        items.push(MenuItem::action(
            MenuCommandId::AutoPlay,
            "Open AutoPlay...",
            None,
            true,
        ));
        items.push(MenuItem::action(
            MenuCommandId::EjectDrive,
            "E&ject",
            None,
            true,
        ));
    }

    if ctx.selected_is_network_drive {
        items.push(MenuItem::action(
            MenuCommandId::DisconnectNetworkDrive,
            "&Disconnect",
            None,
            true,
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::FormatDrive,
        "For&mat...",
        None,
        true,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Copy,
        "&Copy",
        Some("Ctrl+C"),
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::CreateShortcut,
        "Create &shortcut",
        None,
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Rename,
        "Rena&me",
        Some("F2"),
        true,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Properties,
        "P&roperties",
        Some("Alt+Enter"),
        true,
    ));

    items
}

fn build_recycle_bin_menu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = vec![MenuItem::default_action(
        MenuCommandId::Open,
        "&Open",
        None,
        true,
    )];

    if matches!(
        ctx.edition,
        WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp
    ) {
        items.push(MenuItem::action(
            MenuCommandId::Explore,
            "&Explore",
            None,
            true,
        ));
    }

    items.push(MenuItem::action(
        MenuCommandId::EmptyRecycleBin,
        "Empty Recycle &Bin",
        None,
        !ctx.recycle_bin_empty,
    ));

    if matches!(
        ctx.edition,
        WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::action(
            MenuCommandId::PinToStart,
            "Pin to Start",
            None,
            true,
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::CreateShortcut,
        "Create &shortcut",
        None,
        true,
    ));

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::action(
            MenuCommandId::Rename,
            "Rena&me",
            Some("F2"),
            true,
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::RecycleBinProperties,
        "P&roperties",
        Some("Alt+Enter"),
        true,
    ));

    items
}

fn build_taskbar_menu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    match ctx.edition {
        WindowsEdition::Win31 => vec![
            MenuItem::action(
                MenuCommandId::CascadeWindows,
                "&Cascade",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::TileWindowsHorizontally,
                "&Tile",
                None,
                true,
            ),
            MenuItem::action(MenuCommandId::LineUpIcons, "&Arrange Icons", None, true),
        ],
        WindowsEdition::Win11 => vec![
            MenuItem::action(
                MenuCommandId::OpenTaskManager,
                "Task Manager",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::TaskbarSettings,
                "Taskbar settings",
                None,
                true,
            ),
        ],
        WindowsEdition::Win10 => vec![
            MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "&Toolbars",
                true,
                build_taskbar_toolbars_submenu(),
            ),
            MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Searc&h",
                true,
                vec![
                    MenuItem::radio(MenuCommandId::TaskbarSearchHidden, "Hidden", None, true, false),
                    MenuItem::radio(
                        MenuCommandId::TaskbarSearchIcon,
                        "Show search icon",
                        None,
                        true,
                        false,
                    ),
                    MenuItem::radio(
                        MenuCommandId::TaskbarSearchBox,
                        "Show search box",
                        None,
                        true,
                        true,
                    ),
                ],
            ),
            MenuItem::checkbox(
                MenuCommandId::TaskbarToggleNewsAndInterests,
                "News and interests",
                None,
                true,
                true,
            ),
            MenuItem::checkbox(
                MenuCommandId::TaskbarToggleCortana,
                "Show Cortana button",
                None,
                true,
                false,
            ),
            MenuItem::checkbox(
                MenuCommandId::TaskbarToggleTaskView,
                "Show Task View button",
                None,
                true,
                true,
            ),
            MenuItem::checkbox(
                MenuCommandId::TaskbarTogglePeople,
                "Show People on the taskbar",
                None,
                true,
                false,
            ),
            MenuItem::checkbox(
                MenuCommandId::TaskbarToggleInkWorkspace,
                "Show Windows Ink Workspace button",
                None,
                true,
                false,
            ),
            MenuItem::checkbox(
                MenuCommandId::TaskbarToggleTouchKeyboard,
                "Show touch keyboard button",
                None,
                true,
                false,
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::CascadeWindows,
                "Casca&de windows",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::ShowWindowsStacked,
                "Show windows stack&ed",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::ShowWindowsSideBySide,
                "Show windows s&ide by side",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::ShowDesktop,
                "&Show the desktop",
                None,
                true,
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::OpenTaskManager,
                "Task &Manager",
                None,
                true,
            ),
            MenuItem::separator(),
            MenuItem::checkbox(
                MenuCommandId::ToggleLockTaskbar,
                "&Lock the taskbar",
                None,
                true,
                ctx.taskbar_locked,
            ),
            MenuItem::action(
                MenuCommandId::TaskbarSettings,
                "Taskbar setti&ngs",
                None,
                true,
            ),
        ],
        WindowsEdition::Win7 | WindowsEdition::Win81 => vec![
            MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "&Toolbars",
                true,
                build_taskbar_toolbars_submenu(),
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::CascadeWindows,
                "Casca&de windows",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::ShowWindowsStacked,
                "Show windows stack&ed",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::ShowWindowsSideBySide,
                "Show windows s&ide by side",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::ShowDesktop,
                "&Show the desktop",
                None,
                true,
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::OpenTaskManager,
                if ctx.edition == WindowsEdition::Win7 {
                    "Start Tas&k Manager"
                } else {
                    "Task &Manager"
                },
                None,
                true,
            ),
            MenuItem::separator(),
            MenuItem::checkbox(
                MenuCommandId::ToggleLockTaskbar,
                "&Lock the taskbar",
                None,
                true,
                ctx.taskbar_locked,
            ),
            MenuItem::action(
                MenuCommandId::TaskbarProperties,
                "P&roperties",
                None,
                true,
            ),
        ],
        WindowsEdition::WinXp => vec![
            MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "&Toolbars",
                true,
                build_taskbar_toolbars_submenu(),
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::CascadeWindows,
                "Casca&de Windows",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::TileWindowsHorizontally,
                "Tile Windows &Horizontally",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::TileWindowsVertically,
                "Tile Windows V&ertically",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::ShowDesktop,
                "&Show the Desktop",
                None,
                true,
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::OpenTaskManager,
                "Task &Manager",
                None,
                true,
            ),
            MenuItem::separator(),
            MenuItem::checkbox(
                MenuCommandId::ToggleLockTaskbar,
                "&Lock the Taskbar",
                None,
                true,
                ctx.taskbar_locked,
            ),
            MenuItem::action(
                MenuCommandId::TaskbarProperties,
                "P&roperties",
                None,
                true,
            ),
        ],
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000 => {
            let mut items = Vec::new();
            if matches!(
                ctx.edition,
                WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000
            ) {
                items.push(MenuItem::submenu(
                    MenuCommandId::SubmenuContainer,
                    "&Toolbars",
                    true,
                    build_taskbar_toolbars_submenu(),
                ));
                items.push(MenuItem::separator());
            }
            items.push(MenuItem::action(
                MenuCommandId::CascadeWindows,
                "Casca&de Windows",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::TileWindowsHorizontally,
                "Tile Windows &Horizontally",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::TileWindowsVertically,
                "Tile Windows V&ertically",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::MinimizeAllWindows,
                "&Minimize All Windows",
                None,
                true,
            ));
            if matches!(ctx.edition, WindowsEdition::WinNt4 | WindowsEdition::Win2000) {
                items.push(MenuItem::separator());
                items.push(MenuItem::action(
                    MenuCommandId::OpenTaskManager,
                    "Task &Manager",
                    None,
                    true,
                ));
            }
            items.push(MenuItem::separator());
            items.push(MenuItem::action(
                MenuCommandId::TaskbarProperties,
                "P&roperties",
                None,
                true,
            ));
            items
        }
    }
}

fn build_taskbar_toolbars_submenu() -> Vec<MenuItem> {
    vec![
        MenuItem::checkbox(MenuCommandId::TaskbarToolbarAddress, "Address", None, true, false),
        MenuItem::checkbox(MenuCommandId::TaskbarToolbarLinks, "Links", None, true, false),
        MenuItem::checkbox(
            MenuCommandId::TaskbarToolbarQuickLaunch,
            "Quick Launch",
            None,
            true,
            true,
        ),
        MenuItem::checkbox(MenuCommandId::TaskbarToolbarDesktop, "Desktop", None, true, false),
        MenuItem::separator(),
        MenuItem::action(
            MenuCommandId::TaskbarNewToolbar,
            "New toolbar...",
            None,
            true,
        ),
    ]
}

fn build_send_to_submenu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = Vec::new();
    if matches!(
        ctx.edition,
        WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp
    ) {
        items.push(MenuItem::action(
            MenuCommandId::SendToFloppy,
            "3 1/2 Floppy (A:)",
            None,
            true,
        ));
    }
    if !matches!(ctx.edition, WindowsEdition::Win95 | WindowsEdition::WinNt4) {
        items.push(MenuItem::action(
            MenuCommandId::SendToCompressedFolder,
            "Compressed (zipped) folder",
            None,
            true,
        ));
    }
    items.push(MenuItem::action(
        MenuCommandId::SendToDesktopShortcut,
        "Desktop (create shortcut)",
        None,
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::SendToDocuments,
        if matches!(ctx.edition, WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000 | WindowsEdition::WinXp) {
            "My Documents"
        } else {
            "Documents"
        },
        None,
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::SendToMailRecipient,
        "Mail recipient",
        None,
        true,
    ));
    items
}

fn build_modern_view_submenu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    vec![
        MenuItem::radio(
            MenuCommandId::ViewExtraLargeIcons,
            "E&xtra large icons",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::ExtraLargeIcons,
        ),
        MenuItem::radio(
            MenuCommandId::ViewLargeIcons,
            "La&rge icons",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::LargeIcons,
        ),
        MenuItem::radio(
            MenuCommandId::ViewMediumIcons,
            "&Medium icons",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::MediumIcons,
        ),
        MenuItem::radio(
            MenuCommandId::ViewSmallIcons,
            "S&mall icons",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::SmallIcons,
        ),
        MenuItem::radio(
            MenuCommandId::ViewList,
            "&List",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::List,
        ),
        MenuItem::radio(
            MenuCommandId::ViewDetails,
            "&Details",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::Details,
        ),
        MenuItem::radio(
            MenuCommandId::ViewTiles,
            "Tile&s",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::Tiles,
        ),
        MenuItem::radio(
            MenuCommandId::ViewContent,
            "C&ontent",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::Content,
        ),
    ]
}

fn build_modern_sort_submenu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    vec![
        MenuItem::radio(
            MenuCommandId::SortByName,
            "&Name",
            None,
            true,
            ctx.sort_by == SortField::Name,
        ),
        MenuItem::radio(
            MenuCommandId::SortByDateModified,
            "Date &modified",
            None,
            true,
            ctx.sort_by == SortField::DateModified,
        ),
        MenuItem::radio(
            MenuCommandId::SortByType,
            "&Type",
            None,
            true,
            ctx.sort_by == SortField::Type,
        ),
        MenuItem::radio(
            MenuCommandId::SortBySize,
            "&Size",
            None,
            true,
            ctx.sort_by == SortField::Size,
        ),
        MenuItem::separator(),
        MenuItem::radio(
            MenuCommandId::SortAscending,
            "&Ascending",
            None,
            true,
            ctx.sort_order == SortOrder::Ascending,
        ),
        MenuItem::radio(
            MenuCommandId::SortDescending,
            "&Descending",
            None,
            true,
            ctx.sort_order == SortOrder::Descending,
        ),
    ]
}

fn build_modern_group_submenu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    vec![
        MenuItem::radio(
            MenuCommandId::GroupByName,
            "&Name",
            None,
            true,
            ctx.group_by == Some(SortField::Name),
        ),
        MenuItem::radio(
            MenuCommandId::GroupByDateModified,
            "Date &modified",
            None,
            true,
            ctx.group_by == Some(SortField::DateModified),
        ),
        MenuItem::radio(
            MenuCommandId::GroupByType,
            "&Type",
            None,
            true,
            ctx.group_by == Some(SortField::Type),
        ),
        MenuItem::radio(
            MenuCommandId::GroupBySize,
            "&Size",
            None,
            true,
            ctx.group_by == Some(SortField::Size),
        ),
        MenuItem::radio(
            MenuCommandId::GroupByNone,
            "(None)",
            None,
            true,
            ctx.group_by.is_none(),
        ),
    ]
}
