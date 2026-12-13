//! 1:1 exact Classic Explorer Menu Bar across Windows 95, 98, ME, NT 4.0, 2000,
//! XP (always visible) and Windows 7, 8.1, 10 (toggleable `Alt` menu bar), plus
//! Windows 3.1 Program Manager (`PROGMAN.EXE`) and File Manager (`WINFILE.EXE`).

use super::types::{
    ExplorerBarKind, ExplorerLocationKind, ExplorerViewMode, MenuBar, MenuBarDropdown,
    MenuCommandId, MenuItem, MenuStateContext, SortField, WindowsEdition,
};

/// Build the `New` cascading submenu for the current edition and state.
pub fn build_new_submenu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let can_create = ctx.can_create_or_paste_here();
    let mut items = vec![
        MenuItem::action(MenuCommandId::NewFolder, "&Folder", None, can_create),
        MenuItem::action(MenuCommandId::NewShortcut, "&Shortcut", None, can_create),
        MenuItem::separator(),
        MenuItem::action(
            MenuCommandId::NewBitmapImage,
            "Bitmap Image",
            None,
            can_create,
        ),
        MenuItem::action(
            MenuCommandId::NewTextDocument,
            "Text Document",
            None,
            can_create,
        ),
    ];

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
            MenuCommandId::NewWaveSound,
            "Wave Sound",
            None,
            can_create,
        ));
        items.push(MenuItem::action(
            MenuCommandId::NewBriefcase,
            "Briefcase",
            None,
            can_create,
        ));
    }

    if !matches!(
        ctx.edition,
        WindowsEdition::Win31 | WindowsEdition::Win95 | WindowsEdition::WinNt4
    ) {
        items.push(MenuItem::action(
            MenuCommandId::NewCompressedFolder,
            "Compressed (zipped) Folder",
            None,
            can_create,
        ));
    }

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11
    ) {
        items.push(MenuItem::action(
            MenuCommandId::NewRichTextDocument,
            "Rich Text Document",
            None,
            can_create,
        ));
    }

    items
}

/// Build the `Toolbars` submenu (`Standard Buttons`, `Address Bar`, `Links`,
/// `Lock the Toolbars`, `Customize...`).
pub fn build_toolbars_submenu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = vec![
        MenuItem::checkbox(
            MenuCommandId::ToggleStandardButtons,
            "&Standard Buttons",
            None,
            true,
            ctx.show_standard_buttons,
        ),
        MenuItem::checkbox(
            MenuCommandId::ToggleAddressBar,
            "&Address Bar",
            None,
            true,
            ctx.show_address_bar,
        ),
        MenuItem::checkbox(
            MenuCommandId::ToggleLinksBar,
            "&Links",
            None,
            true,
            ctx.show_links_bar,
        ),
        MenuItem::separator(),
        MenuItem::checkbox(
            MenuCommandId::ToggleLockToolbars,
            "&Lock the Toolbars",
            None,
            true,
            ctx.lock_toolbars,
        ),
        MenuItem::action(MenuCommandId::CustomizeToolbar, "&Customize...", None, true),
    ];

    if matches!(
        ctx.edition,
        WindowsEdition::Win95 | WindowsEdition::WinNt4
    ) {
        // Win95/NT4 only had a simple Toolbar toggle without Address/Links/Lock.
        items.truncate(1);
    }

    items
}

/// Build the `Explorer Bar` submenu (`Search`, `Favorites`, `History`, `Folders`).
pub fn build_explorer_bar_submenu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = vec![
        MenuItem::checkbox(
            MenuCommandId::ExplorerBarSearch,
            "&Search",
            Some("Ctrl+E"),
            true,
            ctx.explorer_bar == Some(ExplorerBarKind::Search),
        ),
        MenuItem::checkbox(
            MenuCommandId::ExplorerBarFavorites,
            "&Favorites",
            Some("Ctrl+I"),
            true,
            ctx.explorer_bar == Some(ExplorerBarKind::Favorites),
        ),
        MenuItem::checkbox(
            MenuCommandId::ExplorerBarHistory,
            "&History",
            Some("Ctrl+H"),
            true,
            ctx.explorer_bar == Some(ExplorerBarKind::History),
        ),
        MenuItem::checkbox(
            MenuCommandId::ExplorerBarFolders,
            "F&olders",
            None,
            true,
            ctx.explorer_bar == Some(ExplorerBarKind::Folders),
        ),
    ];

    if matches!(
        ctx.edition,
        WindowsEdition::Win2000 | WindowsEdition::WinXp
    ) {
        items.push(MenuItem::separator());
        items.push(MenuItem::checkbox(
            MenuCommandId::ExplorerBarTipOfTheDay,
            "&Tip of the Day",
            None,
            true,
            ctx.explorer_bar == Some(ExplorerBarKind::TipOfTheDay),
        ));
    }

    items
}

/// Build the `Arrange Icons By` submenu (`Name`, `Size`, `Type`, `Modified`,
/// `Show in Groups`, `Auto Arrange`, `Align to Grid`).
pub fn build_arrange_icons_submenu(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = vec![
        MenuItem::radio(
            MenuCommandId::SortByName,
            "&Name",
            None,
            true,
            ctx.sort_by == SortField::Name,
        ),
        MenuItem::radio(
            MenuCommandId::SortBySize,
            "&Size",
            None,
            true,
            ctx.sort_by == SortField::Size,
        ),
        MenuItem::radio(
            MenuCommandId::SortByType,
            "&Type",
            None,
            true,
            ctx.sort_by == SortField::Type,
        ),
        MenuItem::radio(
            MenuCommandId::SortByDateModified,
            "&Modified",
            None,
            true,
            ctx.sort_by == SortField::DateModified,
        ),
        MenuItem::separator(),
    ];

    if !matches!(
        ctx.edition,
        WindowsEdition::Win31
            | WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000
    ) {
        items.push(MenuItem::checkbox(
            MenuCommandId::ToggleShowInGroups,
            "Show in &Groups",
            None,
            true,
            ctx.show_in_groups,
        ));
    }

    items.push(MenuItem::checkbox(
        MenuCommandId::ToggleAutoArrange,
        "&Auto Arrange",
        None,
        true,
        ctx.auto_arrange,
    ));
    items.push(MenuItem::checkbox(
        MenuCommandId::ToggleAlignToGrid,
        "A&lign to Grid",
        None,
        true,
        ctx.align_to_grid,
    ));

    items
}

/// Build the classic Explorer menu bar for any edition.
/// For `Win31`, returns the `WINFILE.EXE` File Manager menu bar (see also
/// `build_win31_progman_menubar` for Program Manager).
/// For `Win7`, `Win81`, and `Win10`, returns the toggleable `Alt` menu bar with
/// `visible_by_default == false`.
/// For `Win11`, returns an empty menu bar (Windows 11 removed the classic menu bar).
pub fn build_classic_menubar(ctx: &MenuStateContext) -> MenuBar {
    match ctx.edition {
        WindowsEdition::Win31 => build_win31_file_manager_menubar(ctx),
        WindowsEdition::Win11 => MenuBar {
            edition: WindowsEdition::Win11,
            visible_by_default: false,
            menus: Vec::new(),
        },
        _ => build_win95_to_win10_menubar(ctx),
    }
}

/// Build the exact Windows 3.1 Program Manager (`PROGMAN.EXE`) menu bar:
/// `&File`, `&Options`, `&Window`, `&Help`.
pub fn build_win31_progman_menubar(ctx: &MenuStateContext) -> MenuBar {
    let has_sel = ctx.has_selection();
    MenuBar {
        edition: WindowsEdition::Win31,
        visible_by_default: true,
        menus: vec![
            MenuBarDropdown {
                id: MenuCommandId::TopFile,
                label: "&File".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::ProgManNewItem, "&New...", None, true),
                    MenuItem::action(MenuCommandId::Open, "&Open", Some("Enter"), has_sel),
                    MenuItem::action(MenuCommandId::ProgManMove, "&Move...", Some("F7"), has_sel),
                    MenuItem::action(MenuCommandId::ProgManCopy, "&Copy...", Some("F8"), has_sel),
                    MenuItem::action(MenuCommandId::Delete, "&Delete", Some("Del"), has_sel),
                    MenuItem::action(
                        MenuCommandId::Properties,
                        "&Properties...",
                        Some("Alt+Enter"),
                        has_sel,
                    ),
                    MenuItem::separator(),
                    MenuItem::action(MenuCommandId::ProgManRun, "&Run...", None, true),
                    MenuItem::separator(),
                    MenuItem::action(MenuCommandId::ExitWindows, "E&xit Windows...", None, true),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopOptions,
                label: "&Options".to_string(),
                items: vec![
                    MenuItem::checkbox(
                        MenuCommandId::ProgManAutoArrange,
                        "&Auto Arrange",
                        None,
                        true,
                        ctx.progman_auto_arrange,
                    ),
                    MenuItem::checkbox(
                        MenuCommandId::ProgManMinimizeOnUse,
                        "&Minimize on Use",
                        None,
                        true,
                        ctx.progman_minimize_on_use,
                    ),
                    MenuItem::checkbox(
                        MenuCommandId::ProgManSaveSettingsOnExit,
                        "&Save Settings on Exit",
                        None,
                        true,
                        ctx.progman_save_settings_on_exit,
                    ),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopWindow,
                label: "&Window".to_string(),
                items: vec![
                    MenuItem::action(
                        MenuCommandId::CascadeWindows,
                        "&Cascade",
                        Some("Shift+F5"),
                        true,
                    ),
                    MenuItem::action(
                        MenuCommandId::TileWindowsHorizontally,
                        "&Tile",
                        Some("Shift+F4"),
                        true,
                    ),
                    MenuItem::action(MenuCommandId::LineUpIcons, "&Arrange Icons", None, true),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopHelp,
                label: "&Help".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::HelpTopics, "&Contents", None, true),
                    MenuItem::separator(),
                    MenuItem::action(
                        MenuCommandId::AboutWindows,
                        "&About Program Manager...",
                        None,
                        true,
                    ),
                ],
            },
        ],
    }
}

/// Build the exact Windows 3.1 File Manager (`WINFILE.EXE`) menu bar:
/// `&File`, `&Disk`, `&Tree`, `&View`, `&Options`, `&Window`, `&Help`.
pub fn build_win31_file_manager_menubar(ctx: &MenuStateContext) -> MenuBar {
    let has_sel = ctx.has_selection();
    MenuBar {
        edition: WindowsEdition::Win31,
        visible_by_default: true,
        menus: vec![
            MenuBarDropdown {
                id: MenuCommandId::TopFile,
                label: "&File".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::Open, "&Open", Some("Enter"), has_sel),
                    MenuItem::action(
                        MenuCommandId::MoveToFolder,
                        "&Move...",
                        Some("F7"),
                        has_sel,
                    ),
                    MenuItem::action(
                        MenuCommandId::CopyToFolder,
                        "&Copy...",
                        Some("F8"),
                        has_sel,
                    ),
                    MenuItem::action(MenuCommandId::Delete, "&Delete...", Some("Del"), has_sel),
                    MenuItem::action(MenuCommandId::Rename, "Re&name...", None, has_sel),
                    MenuItem::action(
                        MenuCommandId::Properties,
                        "&Properties...",
                        Some("Alt+Enter"),
                        has_sel,
                    ),
                    MenuItem::separator(),
                    MenuItem::action(MenuCommandId::ProgManRun, "&Run...", None, true),
                    MenuItem::action(MenuCommandId::Print, "&Print...", None, has_sel),
                    MenuItem::separator(),
                    MenuItem::action(MenuCommandId::NewFolder, "Cr&eate Directory...", None, true),
                    MenuItem::action(MenuCommandId::FindOrSearch, "Searc&h...", None, true),
                    MenuItem::action(MenuCommandId::SelectAll, "&Select Files...", None, true),
                    MenuItem::separator(),
                    MenuItem::action(MenuCommandId::CloseWindow, "E&xit", None, true),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopDisk,
                label: "&Disk".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::WinFileCopyDisk, "&Copy Disk...", None, true),
                    MenuItem::action(
                        MenuCommandId::WinFileLabelDisk,
                        "&Label Disk...",
                        None,
                        true,
                    ),
                    MenuItem::separator(),
                    MenuItem::action(
                        MenuCommandId::WinFileFormatDisk,
                        "&Format Disk...",
                        None,
                        true,
                    ),
                    MenuItem::action(
                        MenuCommandId::WinFileMakeSystemDisk,
                        "&Make System Disk...",
                        None,
                        true,
                    ),
                    MenuItem::separator(),
                    MenuItem::action(
                        MenuCommandId::WinFileSelectDrive,
                        "&Select Drive...",
                        None,
                        true,
                    ),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopTree,
                label: "&Tree".to_string(),
                items: vec![
                    MenuItem::action(
                        MenuCommandId::WinFileExpandOneLevel,
                        "&Expand One Level",
                        Some("+"),
                        true,
                    ),
                    MenuItem::action(
                        MenuCommandId::WinFileExpandBranch,
                        "Expand &Branch",
                        Some("*"),
                        true,
                    ),
                    MenuItem::action(
                        MenuCommandId::WinFileExpandAll,
                        "Expand &All",
                        Some("Ctrl+*"),
                        true,
                    ),
                    MenuItem::action(
                        MenuCommandId::WinFileCollapseBranch,
                        "&Collapse Branch",
                        Some("-"),
                        true,
                    ),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopView,
                label: "&View".to_string(),
                items: vec![
                    MenuItem::radio(
                        MenuCommandId::ViewList,
                        "&Name",
                        None,
                        true,
                        ctx.view_mode == ExplorerViewMode::List,
                    ),
                    MenuItem::radio(
                        MenuCommandId::ViewDetails,
                        "&All File Details",
                        None,
                        true,
                        ctx.view_mode == ExplorerViewMode::Details,
                    ),
                    MenuItem::separator(),
                    MenuItem::radio(
                        MenuCommandId::SortByName,
                        "Sort by &Name",
                        None,
                        true,
                        ctx.sort_by == SortField::Name,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortByType,
                        "Sort by &Type",
                        None,
                        true,
                        ctx.sort_by == SortField::Type,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortBySize,
                        "Sort by &Size",
                        None,
                        true,
                        ctx.sort_by == SortField::Size,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortByDateModified,
                        "Sort by &Date",
                        None,
                        true,
                        ctx.sort_by == SortField::DateModified,
                    ),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopOptions,
                label: "&Options".to_string(),
                items: vec![
                    MenuItem::checkbox(
                        MenuCommandId::ToggleStatusBar,
                        "&Status Bar",
                        None,
                        true,
                        ctx.show_status_bar,
                    ),
                    MenuItem::checkbox(
                        MenuCommandId::ProgManMinimizeOnUse,
                        "&Minimize on Use",
                        None,
                        true,
                        ctx.progman_minimize_on_use,
                    ),
                    MenuItem::checkbox(
                        MenuCommandId::ProgManSaveSettingsOnExit,
                        "&Save Settings on Exit",
                        None,
                        true,
                        ctx.progman_save_settings_on_exit,
                    ),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopWindow,
                label: "&Window".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::OpenInNewWindow, "&New Window", None, true),
                    MenuItem::action(
                        MenuCommandId::CascadeWindows,
                        "&Cascade",
                        Some("Shift+F5"),
                        true,
                    ),
                    MenuItem::action(
                        MenuCommandId::TileWindowsHorizontally,
                        "&Tile",
                        Some("Shift+F4"),
                        true,
                    ),
                    MenuItem::action(MenuCommandId::LineUpIcons, "&Arrange Icons", None, true),
                    MenuItem::action(MenuCommandId::Refresh, "&Refresh", Some("F5"), true),
                ],
            },
            MenuBarDropdown {
                id: MenuCommandId::TopHelp,
                label: "&Help".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::HelpTopics, "&Contents", None, true),
                    MenuItem::separator(),
                    MenuItem::action(
                        MenuCommandId::AboutWindows,
                        "&About File Manager...",
                        None,
                        true,
                    ),
                ],
            },
        ],
    }
}

fn build_win95_to_win10_menubar(ctx: &MenuStateContext) -> MenuBar {
    let mut menus = vec![
        build_file_dropdown(ctx),
        build_edit_dropdown(ctx),
        build_view_dropdown(ctx),
    ];

    if matches!(ctx.edition, WindowsEdition::Win98) {
        menus.push(build_go_dropdown(ctx));
    }

    if matches!(
        ctx.edition,
        WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::Win2000
            | WindowsEdition::WinXp
    ) {
        menus.push(build_favorites_dropdown(ctx));
    }

    menus.push(build_tools_dropdown(ctx));
    menus.push(build_help_dropdown(ctx));

    MenuBar {
        edition: ctx.edition,
        visible_by_default: ctx.edition.has_classic_menubar_by_default(),
        menus,
    }
}

fn build_file_dropdown(ctx: &MenuStateContext) -> MenuBarDropdown {
    let has_sel = ctx.has_selection();
    let single_sel = ctx.has_single_selection();
    let can_create = ctx.can_create_or_paste_here();
    let mut items = Vec::new();

    if has_sel {
        items.push(MenuItem::default_action(
            MenuCommandId::Open,
            "&Open",
            None,
            true,
        ));
        if ctx.selected_is_folder {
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
        items.push(MenuItem::separator());
    }

    items.push(MenuItem::submenu(
        MenuCommandId::SubmenuContainer,
        "&New",
        can_create,
        build_new_submenu(ctx),
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::CreateShortcut,
        "Create &Shortcut",
        None,
        has_sel,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Delete,
        "&Delete",
        Some("Del"),
        has_sel && !ctx.selected_is_read_only,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Rename,
        "Rena&me",
        Some("F2"),
        single_sel && !ctx.selected_is_read_only,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Properties,
        "P&roperties",
        Some("Alt+Enter"),
        true,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::CloseWindow,
        "&Close",
        None,
        true,
    ));

    MenuBarDropdown {
        id: MenuCommandId::TopFile,
        label: "&File".to_string(),
        items,
    }
}

fn build_edit_dropdown(ctx: &MenuStateContext) -> MenuBarDropdown {
    let has_sel = ctx.has_selection();
    let can_paste = ctx.has_clipboard_files && ctx.can_create_or_paste_here();
    let undo_label = match &ctx.undo_label {
        Some(lbl) if ctx.can_undo => format!("&Undo {}", lbl),
        _ => "&Undo".to_string(),
    };
    let mut items = vec![MenuItem::action(
        MenuCommandId::Undo,
        undo_label,
        Some("Ctrl+Z"),
        ctx.can_undo,
    )];

    if matches!(
        ctx.edition,
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10
    ) {
        let redo_label = match &ctx.redo_label {
            Some(lbl) if ctx.can_redo => format!("&Redo {}", lbl),
            _ => "&Redo".to_string(),
        };
        items.push(MenuItem::action(
            MenuCommandId::Redo,
            redo_label,
            Some("Ctrl+Y"),
            ctx.can_redo,
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::Cut,
        "Cu&t",
        Some("Ctrl+X"),
        has_sel,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Copy,
        "&Copy",
        Some("Ctrl+C"),
        has_sel,
    ));
    items.push(MenuItem::action(
        MenuCommandId::Paste,
        "&Paste",
        Some("Ctrl+V"),
        can_paste,
    ));
    items.push(MenuItem::action(
        MenuCommandId::PasteShortcut,
        "Paste &Shortcut",
        None,
        can_paste && !ctx.clipboard_is_cut,
    ));

    if matches!(
        ctx.edition,
        WindowsEdition::WinXp | WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10
    ) {
        items.push(MenuItem::separator());
        items.push(MenuItem::action(
            MenuCommandId::CopyToFolder,
            "Copy &To Folder...",
            None,
            has_sel,
        ));
        items.push(MenuItem::action(
            MenuCommandId::MoveToFolder,
            "Mo&ve To Folder...",
            None,
            has_sel,
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::SelectAll,
        "Select &All",
        Some("Ctrl+A"),
        ctx.total_item_count > 0,
    ));
    items.push(MenuItem::action(
        MenuCommandId::InvertSelection,
        "&Invert Selection",
        None,
        ctx.total_item_count > 0,
    ));

    MenuBarDropdown {
        id: MenuCommandId::TopEdit,
        label: "&Edit".to_string(),
        items,
    }
}

fn build_view_dropdown(ctx: &MenuStateContext) -> MenuBarDropdown {
    let mut items = Vec::new();

    if matches!(
        ctx.edition,
        WindowsEdition::Win95 | WindowsEdition::WinNt4
    ) {
        items.push(MenuItem::checkbox(
            MenuCommandId::ToggleStandardButtons,
            "&Toolbar",
            None,
            true,
            ctx.show_standard_buttons,
        ));
        items.push(MenuItem::checkbox(
            MenuCommandId::ToggleStatusBar,
            "Status &Bar",
            None,
            true,
            ctx.show_status_bar,
        ));
    } else {
        items.push(MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "&Toolbars",
            true,
            build_toolbars_submenu(ctx),
        ));
        items.push(MenuItem::checkbox(
            MenuCommandId::ToggleStatusBar,
            "Status &Bar",
            None,
            true,
            ctx.show_status_bar,
        ));
        items.push(MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "&Explorer Bar",
            true,
            build_explorer_bar_submenu(ctx),
        ));
    }

    items.push(MenuItem::separator());

    // View mode radio items (edition-exact).
    match ctx.edition {
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 => {
            items.push(MenuItem::radio(
                MenuCommandId::ViewLargeIcons,
                "Lar&ge Icons",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::LargeIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewSmallIcons,
                "S&mall Icons",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::SmallIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewList,
                "&List",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::List,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewDetails,
                "&Details",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Details,
            ));
        }
        WindowsEdition::Win2000 => {
            items.push(MenuItem::radio(
                MenuCommandId::ViewLargeIcons,
                "Lar&ge Icons",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::LargeIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewSmallIcons,
                "S&mall Icons",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::SmallIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewList,
                "&List",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::List,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewDetails,
                "&Details",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Details,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewThumbnails,
                "T&humbnails",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Thumbnails,
            ));
        }
        WindowsEdition::WinXp => {
            if ctx.location == ExplorerLocationKind::Pictures {
                items.push(MenuItem::radio(
                    MenuCommandId::ViewFilmstrip,
                    "Filmstri&p",
                    None,
                    true,
                    ctx.view_mode == ExplorerViewMode::Filmstrip,
                ));
            }
            items.push(MenuItem::radio(
                MenuCommandId::ViewThumbnails,
                "T&humbnails",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Thumbnails,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewTiles,
                "Tile&s",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Tiles,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewIcons,
                "Ico&ns",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Icons
                    || ctx.view_mode == ExplorerViewMode::LargeIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewList,
                "&List",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::List,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewDetails,
                "&Details",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Details,
            ));
        }
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
            items.push(MenuItem::radio(
                MenuCommandId::ViewExtraLargeIcons,
                "E&xtra Large Icons",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::ExtraLargeIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewLargeIcons,
                "La&rge Icons",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::LargeIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewMediumIcons,
                "&Medium Icons",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::MediumIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewSmallIcons,
                "S&mall Icons",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::SmallIcons,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewList,
                "&List",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::List,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewDetails,
                "&Details",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Details,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewTiles,
                "Tile&s",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Tiles,
            ));
            items.push(MenuItem::radio(
                MenuCommandId::ViewContent,
                "C&ontent",
                None,
                true,
                ctx.view_mode == ExplorerViewMode::Content,
            ));
        }
        WindowsEdition::Win31 | WindowsEdition::Win11 => {}
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::submenu(
        MenuCommandId::SubmenuContainer,
        "Arrange &Icons By",
        true,
        build_arrange_icons_submenu(ctx),
    ));

    if !matches!(
        ctx.edition,
        WindowsEdition::Win95 | WindowsEdition::WinNt4
    ) {
        items.push(MenuItem::action(
            MenuCommandId::ChooseDetails,
            "Choose &Details...",
            None,
            true,
        ));
        items.push(MenuItem::action(
            MenuCommandId::CustomizeThisFolder,
            "Customize This &Folder...",
            None,
            ctx.can_create_or_paste_here(),
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::submenu(
        MenuCommandId::SubmenuContainer,
        "&Go To",
        true,
        vec![
            MenuItem::action(
                MenuCommandId::GoBack,
                "&Back",
                Some("Alt+Left"),
                ctx.can_go_back,
            ),
            MenuItem::action(
                MenuCommandId::GoForward,
                "&Forward",
                Some("Alt+Right"),
                ctx.can_go_forward,
            ),
            MenuItem::action(
                MenuCommandId::GoUp,
                "&Up One Level",
                Some("Backspace"),
                ctx.can_go_up,
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::GoHomePage,
                "&Home Page",
                Some("Alt+Home"),
                true,
            ),
        ],
    ));
    items.push(MenuItem::action(
        MenuCommandId::Refresh,
        "&Refresh",
        Some("F5"),
        true,
    ));

    if matches!(
        ctx.edition,
        WindowsEdition::Win95 | WindowsEdition::WinNt4
    ) {
        items.push(MenuItem::separator());
        items.push(MenuItem::action(
            MenuCommandId::FolderOptions,
            "&Options...",
            None,
            true,
        ));
    }

    MenuBarDropdown {
        id: MenuCommandId::TopView,
        label: "&View".to_string(),
        items,
    }
}

fn build_go_dropdown(ctx: &MenuStateContext) -> MenuBarDropdown {
    MenuBarDropdown {
        id: MenuCommandId::TopGo,
        label: "&Go".to_string(),
        items: vec![
            MenuItem::action(
                MenuCommandId::GoBack,
                "&Back",
                Some("Alt+Left"),
                ctx.can_go_back,
            ),
            MenuItem::action(
                MenuCommandId::GoForward,
                "&Forward",
                Some("Alt+Right"),
                ctx.can_go_forward,
            ),
            MenuItem::action(
                MenuCommandId::GoUp,
                "&Up One Level",
                Some("Backspace"),
                ctx.can_go_up,
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::GoHomePage,
                "&Home Page",
                Some("Alt+Home"),
                true,
            ),
        ],
    }
}

fn build_favorites_dropdown(_ctx: &MenuStateContext) -> MenuBarDropdown {
    MenuBarDropdown {
        id: MenuCommandId::TopFavorites,
        label: "F&avorites".to_string(),
        items: vec![
            MenuItem::action(
                MenuCommandId::AddToFavorites,
                "&Add to Favorites...",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::OrganizeFavorites,
                "&Organize Favorites...",
                None,
                true,
            ),
            MenuItem::separator(),
            MenuItem::action(MenuCommandId::OpenFavoriteLink, "Links", None, true),
            MenuItem::action(MenuCommandId::OpenFavoriteLink, "Media", None, true),
            MenuItem::action(MenuCommandId::OpenFavoriteLink, "MSN.com", None, true),
        ],
    }
}

fn build_tools_dropdown(ctx: &MenuStateContext) -> MenuBarDropdown {
    let mut items = Vec::new();
    if matches!(
        ctx.edition,
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4
    ) {
        items.push(MenuItem::action(
            MenuCommandId::FindOrSearch,
            "&Find",
            None,
            true,
        ));
        items.push(MenuItem::separator());
    }

    items.push(MenuItem::action(
        MenuCommandId::MapNetworkDrive,
        "Map &Network Drive...",
        None,
        true,
    ));
    items.push(MenuItem::action(
        MenuCommandId::DisconnectNetworkDrive,
        "&Disconnect Network Drive...",
        None,
        true,
    ));

    if !matches!(
        ctx.edition,
        WindowsEdition::Win95 | WindowsEdition::WinNt4
    ) {
        let sync_label = if matches!(
            ctx.edition,
            WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10
        ) {
            "Open &Sync Center..."
        } else {
            "&Synchronize..."
        };
        items.push(MenuItem::action(
            MenuCommandId::SyncCenter,
            sync_label,
            None,
            true,
        ));
        items.push(MenuItem::separator());
        items.push(MenuItem::action(
            MenuCommandId::FolderOptions,
            "Folder &Options...",
            None,
            true,
        ));
    }

    MenuBarDropdown {
        id: MenuCommandId::TopTools,
        label: "&Tools".to_string(),
        items,
    }
}

fn build_help_dropdown(ctx: &MenuStateContext) -> MenuBarDropdown {
    let help_label = match ctx.edition {
        WindowsEdition::WinXp => "&Help and Support Center",
        WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 => "&View Help",
        _ => "&Help Topics",
    };

    let mut items = vec![MenuItem::action(
        MenuCommandId::HelpTopics,
        help_label,
        None,
        true,
    )];

    if matches!(ctx.edition, WindowsEdition::WinXp) {
        items.push(MenuItem::action(
            MenuCommandId::HelpLegalCheck,
            "Is this copy of Windows &legal?",
            None,
            true,
        ));
    }

    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::AboutWindows,
        "&About Windows",
        None,
        true,
    ));

    MenuBarDropdown {
        id: MenuCommandId::TopHelp,
        label: "&Help".to_string(),
        items,
    }
}
