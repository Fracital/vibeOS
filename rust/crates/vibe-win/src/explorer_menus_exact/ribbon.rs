//! 1:1 exact Windows 8.1 and Windows 10 File Explorer Fluent Ribbon (`File` backstage,
//! `Home`, `Share`, `View`, and contextual `Drive Tools`, `Picture Tools`, and
//! `Recycle Bin Tools` tabs).

use super::classic_menubar::build_new_submenu;
use super::types::{
    ExplorerLocationKind, ExplorerViewMode, MenuCommandId, MenuItem, MenuStateContext, SortField,
    SortOrder, WindowsEdition,
};

/// Visual kind of a control inside a Ribbon group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RibbonControlKind {
    LargeButton,
    SmallButton,
    ToggleButton { pressed: bool },
    Checkbox { checked: bool },
    Dropdown(Vec<MenuItem>),
    SplitButton {
        primary_id: MenuCommandId,
        dropdown: Vec<MenuItem>,
    },
    LayoutGallery(Vec<RibbonLayoutEntry>),
}

/// One entry in the 8-mode `Layout` gallery on the `View` tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RibbonLayoutEntry {
    pub mode: ExplorerViewMode,
    pub command_id: MenuCommandId,
    pub label: String,
    pub selected: bool,
}

/// A single button, split-button, checkbox, or gallery inside a Ribbon group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RibbonControl {
    pub id: MenuCommandId,
    pub label: String,
    pub accelerator: Option<String>,
    pub enabled: bool,
    pub kind: RibbonControlKind,
}

/// A named group inside a Ribbon tab (for example `Clipboard`, `Organize`, `Panes`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RibbonGroup {
    pub title: String,
    pub controls: Vec<RibbonControl>,
}

/// A Ribbon tab (standard or contextual).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RibbonTab {
    pub title: String,
    pub contextual_category: Option<String>,
    pub groups: Vec<RibbonGroup>,
}

impl RibbonTab {
    /// Find a group by title (case-insensitive).
    pub fn group(&self, title: &str) -> Option<&RibbonGroup> {
        self.groups
            .iter()
            .find(|g| g.title.eq_ignore_ascii_case(title))
    }

    /// Find a control by command ID anywhere in this tab.
    pub fn find_control(&self, id: MenuCommandId) -> Option<&RibbonControl> {
        for g in &self.groups {
            for c in &g.controls {
                if c.id == id {
                    return Some(c);
                }
            }
        }
        None
    }
}

/// Complete Windows 8.1 / 10 Fluent Ribbon model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FluentRibbon {
    pub edition: WindowsEdition,
    pub minimized: bool,
    pub quick_access_toolbar: Vec<MenuCommandId>,
    pub file_backstage: Vec<MenuItem>,
    pub tabs: Vec<RibbonTab>,
}

impl FluentRibbon {
    /// Look up a tab by title (case-insensitive).
    pub fn tab(&self, title: &str) -> Option<&RibbonTab> {
        self.tabs
            .iter()
            .find(|t| t.title.eq_ignore_ascii_case(title))
    }

    /// Look up a contextual tab by category name (for example `"Picture Tools"`).
    pub fn contextual_tab(&self, category: &str) -> Option<&RibbonTab> {
        self.tabs.iter().find(|t| {
            t.contextual_category
                .as_deref()
                .map(|c| c.eq_ignore_ascii_case(category))
                .unwrap_or(false)
        })
    }
}

/// Build the 1:1 exact Fluent Ribbon for Windows 8.1 or Windows 10.
pub fn build_fluent_ribbon(ctx: &MenuStateContext) -> FluentRibbon {
    let quick_access_toolbar = vec![
        MenuCommandId::Properties,
        MenuCommandId::NewFolder,
        MenuCommandId::Undo,
        MenuCommandId::Redo,
        MenuCommandId::Delete,
        MenuCommandId::Rename,
    ];

    let file_backstage = build_file_backstage(ctx);
    let mut tabs = vec![
        build_home_tab(ctx),
        build_share_tab(ctx),
        build_view_tab(ctx),
    ];

    if ctx.location == ExplorerLocationKind::MyComputer || ctx.selected_is_drive {
        tabs.push(build_drive_tools_tab(ctx));
    }
    if ctx.location == ExplorerLocationKind::Pictures || ctx.selected_is_image {
        tabs.push(build_picture_tools_tab(ctx));
    }
    if ctx.location == ExplorerLocationKind::RecycleBin {
        tabs.push(build_recycle_bin_tools_tab(ctx));
    }

    FluentRibbon {
        edition: ctx.edition,
        minimized: ctx.ribbon_minimized,
        quick_access_toolbar,
        file_backstage,
        tabs,
    }
}

fn build_file_backstage(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let mut items = vec![MenuItem::submenu(
        MenuCommandId::OpenInNewWindow,
        "Open new window",
        true,
        vec![
            MenuItem::action(
                MenuCommandId::OpenInNewWindow,
                "Open new window",
                Some("Ctrl+N"),
                true,
            ),
            MenuItem::action(
                MenuCommandId::OpenInNewProcess,
                "Open new window in new process",
                None,
                true,
            ),
        ],
    )];

    if ctx.edition == WindowsEdition::Win81 {
        items.push(MenuItem::submenu(
            MenuCommandId::OpenCommandPrompt,
            "Open command prompt",
            true,
            vec![
                MenuItem::action(
                    MenuCommandId::OpenCommandPrompt,
                    "Open command prompt",
                    None,
                    true,
                ),
                MenuItem::action(
                    MenuCommandId::OpenCommandPromptAdmin,
                    "Open command prompt as administrator",
                    None,
                    true,
                ),
            ],
        ));
    }

    items.push(MenuItem::submenu(
        MenuCommandId::OpenPowerShell,
        "Open Windows PowerShell",
        true,
        vec![
            MenuItem::action(
                MenuCommandId::OpenPowerShell,
                "Open Windows PowerShell",
                None,
                true,
            ),
            MenuItem::action(
                MenuCommandId::OpenPowerShellAdmin,
                "Open Windows PowerShell as administrator",
                None,
                true,
            ),
        ],
    ));

    items.push(MenuItem::separator());
    items.push(MenuItem::action(
        MenuCommandId::FolderOptions,
        "Change folder and search options",
        None,
        true,
    ));
    items.push(MenuItem::separator());
    items.push(MenuItem::action(MenuCommandId::HelpTopics, "Help", Some("F1"), true));
    items.push(MenuItem::action(
        MenuCommandId::CloseWindow,
        "Close",
        Some("Ctrl+W"),
        true,
    ));

    items
}

fn build_home_tab(ctx: &MenuStateContext) -> RibbonTab {
    let has_sel = ctx.has_selection();
    let single_sel = ctx.has_single_selection();
    let can_paste = ctx.has_clipboard_files && ctx.can_create_or_paste_here();
    let can_create = ctx.can_create_or_paste_here();

    let (pin_id, pin_label) = if ctx.edition == WindowsEdition::Win81 {
        (MenuCommandId::PinToFavorites, "Pin to Favorites")
    } else {
        (MenuCommandId::PinToQuickAccess, "Pin to Quick access")
    };

    let clipboard = RibbonGroup {
        title: "Clipboard".to_string(),
        controls: vec![
            large_btn(pin_id, pin_label, None, has_sel && ctx.selected_is_folder),
            large_btn(MenuCommandId::Copy, "Copy", Some("Ctrl+C"), has_sel),
            large_btn(MenuCommandId::Paste, "Paste", Some("Ctrl+V"), can_paste),
            small_btn(MenuCommandId::Cut, "Cut", Some("Ctrl+X"), has_sel),
            small_btn(MenuCommandId::CopyPath, "Copy path", None, has_sel),
            small_btn(
                MenuCommandId::PasteShortcut,
                "Paste shortcut",
                None,
                can_paste && !ctx.clipboard_is_cut,
            ),
        ],
    };

    let organize = RibbonGroup {
        title: "Organize".to_string(),
        controls: vec![
            RibbonControl {
                id: MenuCommandId::MoveToFolder,
                label: "Move to".to_string(),
                accelerator: None,
                enabled: has_sel,
                kind: RibbonControlKind::SplitButton {
                    primary_id: MenuCommandId::MoveToFolder,
                    dropdown: vec![
                        MenuItem::action(MenuCommandId::MoveToFolder, "Documents", None, has_sel),
                        MenuItem::action(MenuCommandId::MoveToFolder, "Desktop", None, has_sel),
                        MenuItem::separator(),
                        MenuItem::action(
                            MenuCommandId::MoveToFolder,
                            "Choose location...",
                            None,
                            has_sel,
                        ),
                    ],
                },
            },
            RibbonControl {
                id: MenuCommandId::CopyToFolder,
                label: "Copy to".to_string(),
                accelerator: None,
                enabled: has_sel,
                kind: RibbonControlKind::SplitButton {
                    primary_id: MenuCommandId::CopyToFolder,
                    dropdown: vec![
                        MenuItem::action(MenuCommandId::CopyToFolder, "Documents", None, has_sel),
                        MenuItem::action(MenuCommandId::CopyToFolder, "Desktop", None, has_sel),
                        MenuItem::separator(),
                        MenuItem::action(
                            MenuCommandId::CopyToFolder,
                            "Choose location...",
                            None,
                            has_sel,
                        ),
                    ],
                },
            },
            RibbonControl {
                id: MenuCommandId::Delete,
                label: "Delete".to_string(),
                accelerator: Some("Ctrl+D".to_string()),
                enabled: has_sel && !ctx.selected_is_read_only,
                kind: RibbonControlKind::SplitButton {
                    primary_id: MenuCommandId::Delete,
                    dropdown: vec![
                        MenuItem::action(MenuCommandId::Delete, "Recycle", Some("Del"), has_sel),
                        MenuItem::action(
                            MenuCommandId::DeletePermanently,
                            "Permanently delete",
                            Some("Shift+Del"),
                            has_sel,
                        ),
                        MenuItem::separator(),
                        MenuItem::checkbox(
                            MenuCommandId::ShowRecycleConfirmation,
                            "Show recycle confirmation",
                            None,
                            true,
                            false,
                        ),
                    ],
                },
            },
            large_btn(
                MenuCommandId::Rename,
                "Rename",
                Some("F2"),
                single_sel && !ctx.selected_is_read_only,
            ),
        ],
    };

    let new_group = RibbonGroup {
        title: "New".to_string(),
        controls: vec![
            large_btn(
                MenuCommandId::NewFolder,
                "New folder",
                Some("Ctrl+Shift+N"),
                can_create,
            ),
            RibbonControl {
                id: MenuCommandId::SubmenuContainer,
                label: "New item".to_string(),
                accelerator: None,
                enabled: can_create,
                kind: RibbonControlKind::Dropdown(build_new_submenu(ctx)),
            },
            RibbonControl {
                id: MenuCommandId::SubmenuContainer,
                label: "Easy access".to_string(),
                accelerator: None,
                enabled: has_sel && ctx.selected_is_folder,
                kind: RibbonControlKind::Dropdown(vec![
                    MenuItem::action(
                        MenuCommandId::MapNetworkDrive,
                        "Map as drive",
                        None,
                        has_sel && ctx.selected_is_folder,
                    ),
                    MenuItem::action(
                        MenuCommandId::IncludeInLibrary,
                        "Include in library",
                        None,
                        has_sel && ctx.selected_is_folder,
                    ),
                    MenuItem::action(
                        MenuCommandId::AlwaysAvailableOffline,
                        "Always available offline",
                        None,
                        has_sel && ctx.selected_is_folder,
                    ),
                ]),
            },
        ],
    };

    let open_group = RibbonGroup {
        title: "Open".to_string(),
        controls: vec![
            RibbonControl {
                id: MenuCommandId::Properties,
                label: "Properties".to_string(),
                accelerator: Some("Alt+Enter".to_string()),
                enabled: true,
                kind: RibbonControlKind::SplitButton {
                    primary_id: MenuCommandId::Properties,
                    dropdown: vec![
                        MenuItem::action(
                            MenuCommandId::Properties,
                            "Properties",
                            Some("Alt+Enter"),
                            true,
                        ),
                        MenuItem::action(
                            MenuCommandId::RemoveProperties,
                            "Remove properties",
                            None,
                            has_sel && !ctx.selected_is_folder,
                        ),
                    ],
                },
            },
            RibbonControl {
                id: MenuCommandId::Open,
                label: "Open".to_string(),
                accelerator: Some("Enter".to_string()),
                enabled: has_sel,
                kind: RibbonControlKind::SplitButton {
                    primary_id: MenuCommandId::Open,
                    dropdown: vec![
                        MenuItem::action(MenuCommandId::Open, "Open", Some("Enter"), has_sel),
                        MenuItem::action(
                            MenuCommandId::OpenWith,
                            "Choose another app",
                            None,
                            has_sel && !ctx.selected_is_folder,
                        ),
                    ],
                },
            },
            small_btn(
                MenuCommandId::Edit,
                "Edit",
                None,
                has_sel && !ctx.selected_is_folder,
            ),
            small_btn(MenuCommandId::FileHistory, "History", None, true),
        ],
    };

    let select_group = RibbonGroup {
        title: "Select".to_string(),
        controls: vec![
            small_btn(
                MenuCommandId::SelectAll,
                "Select all",
                Some("Ctrl+A"),
                ctx.total_item_count > 0,
            ),
            small_btn(MenuCommandId::SelectNone, "Select none", None, has_sel),
            small_btn(
                MenuCommandId::InvertSelection,
                "Invert selection",
                None,
                ctx.total_item_count > 0,
            ),
        ],
    };

    RibbonTab {
        title: "Home".to_string(),
        contextual_category: None,
        groups: vec![clipboard, organize, new_group, open_group, select_group],
    }
}

fn build_share_tab(ctx: &MenuStateContext) -> RibbonTab {
    let has_sel = ctx.has_selection();
    let send = RibbonGroup {
        title: "Send".to_string(),
        controls: vec![
            large_btn(MenuCommandId::Share, "Share", None, has_sel),
            small_btn(MenuCommandId::Email, "Email", None, has_sel),
            small_btn(MenuCommandId::CompressToZip, "Zip", None, has_sel),
            small_btn(MenuCommandId::BurnToDisc, "Burn to disc", None, has_sel),
            small_btn(
                MenuCommandId::Print,
                "Print",
                None,
                has_sel && !ctx.selected_is_folder,
            ),
            small_btn(
                MenuCommandId::Fax,
                "Fax",
                None,
                has_sel && !ctx.selected_is_folder,
            ),
        ],
    };

    let share_with = RibbonGroup {
        title: "Share with".to_string(),
        controls: vec![
            small_btn(MenuCommandId::StopSharing, "Stop sharing", None, has_sel),
            small_btn(
                MenuCommandId::ShareWithSpecificPeople,
                "Specific people",
                None,
                has_sel,
            ),
            large_btn(
                MenuCommandId::AdvancedSecurity,
                "Advanced security",
                None,
                has_sel,
            ),
        ],
    };

    RibbonTab {
        title: "Share".to_string(),
        contextual_category: None,
        groups: vec![send, share_with],
    }
}

fn build_view_tab(ctx: &MenuStateContext) -> RibbonTab {
    let panes = RibbonGroup {
        title: "Panes".to_string(),
        controls: vec![
            RibbonControl {
                id: MenuCommandId::ToggleNavigationPane,
                label: "Navigation pane".to_string(),
                accelerator: None,
                enabled: true,
                kind: RibbonControlKind::Dropdown(vec![
                    MenuItem::checkbox(
                        MenuCommandId::ToggleNavigationPane,
                        "Navigation pane",
                        None,
                        true,
                        ctx.show_navigation_pane,
                    ),
                    MenuItem::checkbox(
                        MenuCommandId::ToggleNavExpandToOpenFolder,
                        "Expand to open folder",
                        None,
                        true,
                        ctx.nav_expand_to_open_folder,
                    ),
                    MenuItem::checkbox(
                        MenuCommandId::ToggleNavShowAllFolders,
                        "Show all folders",
                        None,
                        true,
                        ctx.nav_show_all_folders,
                    ),
                    MenuItem::checkbox(
                        MenuCommandId::ToggleNavShowLibraries,
                        "Show libraries",
                        None,
                        true,
                        ctx.nav_show_libraries,
                    ),
                ]),
            },
            RibbonControl {
                id: MenuCommandId::TogglePreviewPane,
                label: "Preview pane".to_string(),
                accelerator: Some("Alt+P".to_string()),
                enabled: true,
                kind: RibbonControlKind::ToggleButton {
                    pressed: ctx.show_preview_pane,
                },
            },
            RibbonControl {
                id: MenuCommandId::ToggleDetailsPane,
                label: "Details pane".to_string(),
                accelerator: Some("Alt+Shift+P".to_string()),
                enabled: true,
                kind: RibbonControlKind::ToggleButton {
                    pressed: ctx.show_details_pane,
                },
            },
        ],
    };

    let layout_entries = vec![
        layout_entry(
            ExplorerViewMode::ExtraLargeIcons,
            MenuCommandId::ViewExtraLargeIcons,
            ctx.view_mode,
        ),
        layout_entry(
            ExplorerViewMode::LargeIcons,
            MenuCommandId::ViewLargeIcons,
            ctx.view_mode,
        ),
        layout_entry(
            ExplorerViewMode::MediumIcons,
            MenuCommandId::ViewMediumIcons,
            ctx.view_mode,
        ),
        layout_entry(
            ExplorerViewMode::SmallIcons,
            MenuCommandId::ViewSmallIcons,
            ctx.view_mode,
        ),
        layout_entry(ExplorerViewMode::List, MenuCommandId::ViewList, ctx.view_mode),
        layout_entry(
            ExplorerViewMode::Details,
            MenuCommandId::ViewDetails,
            ctx.view_mode,
        ),
        layout_entry(
            ExplorerViewMode::Tiles,
            MenuCommandId::ViewTiles,
            ctx.view_mode,
        ),
        layout_entry(
            ExplorerViewMode::Content,
            MenuCommandId::ViewContent,
            ctx.view_mode,
        ),
    ];

    let layout = RibbonGroup {
        title: "Layout".to_string(),
        controls: vec![RibbonControl {
            id: MenuCommandId::SubmenuContainer,
            label: "Layout".to_string(),
            accelerator: None,
            enabled: true,
            kind: RibbonControlKind::LayoutGallery(layout_entries),
        }],
    };

    let current_view = RibbonGroup {
        title: "Current view".to_string(),
        controls: vec![
            RibbonControl {
                id: MenuCommandId::SubmenuContainer,
                label: "Sort by".to_string(),
                accelerator: None,
                enabled: true,
                kind: RibbonControlKind::Dropdown(vec![
                    MenuItem::radio(
                        MenuCommandId::SortByName,
                        "Name",
                        None,
                        true,
                        ctx.sort_by == SortField::Name,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortByDateModified,
                        "Date modified",
                        None,
                        true,
                        ctx.sort_by == SortField::DateModified,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortByType,
                        "Type",
                        None,
                        true,
                        ctx.sort_by == SortField::Type,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortBySize,
                        "Size",
                        None,
                        true,
                        ctx.sort_by == SortField::Size,
                    ),
                    MenuItem::separator(),
                    MenuItem::radio(
                        MenuCommandId::SortAscending,
                        "Ascending",
                        None,
                        true,
                        ctx.sort_order == SortOrder::Ascending,
                    ),
                    MenuItem::radio(
                        MenuCommandId::SortDescending,
                        "Descending",
                        None,
                        true,
                        ctx.sort_order == SortOrder::Descending,
                    ),
                ]),
            },
            RibbonControl {
                id: MenuCommandId::SubmenuContainer,
                label: "Group by".to_string(),
                accelerator: None,
                enabled: true,
                kind: RibbonControlKind::Dropdown(vec![
                    MenuItem::radio(
                        MenuCommandId::GroupByName,
                        "Name",
                        None,
                        true,
                        ctx.group_by == Some(SortField::Name),
                    ),
                    MenuItem::radio(
                        MenuCommandId::GroupByDateModified,
                        "Date modified",
                        None,
                        true,
                        ctx.group_by == Some(SortField::DateModified),
                    ),
                    MenuItem::radio(
                        MenuCommandId::GroupByType,
                        "Type",
                        None,
                        true,
                        ctx.group_by == Some(SortField::Type),
                    ),
                    MenuItem::radio(
                        MenuCommandId::GroupBySize,
                        "Size",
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
                ]),
            },
            RibbonControl {
                id: MenuCommandId::AddColumns,
                label: "Add columns".to_string(),
                accelerator: None,
                enabled: ctx.view_mode == ExplorerViewMode::Details,
                kind: RibbonControlKind::Dropdown(vec![
                    MenuItem::action(MenuCommandId::ChooseDetails, "Choose columns...", None, true),
                ]),
            },
            small_btn(
                MenuCommandId::SizeAllColumnsToFit,
                "Size all columns to fit",
                None,
                ctx.view_mode == ExplorerViewMode::Details,
            ),
        ],
    };

    let show_hide = RibbonGroup {
        title: "Show/hide".to_string(),
        controls: vec![
            checkbox_ctrl(
                MenuCommandId::ToggleItemCheckboxes,
                "Item check boxes",
                true,
                ctx.show_item_checkboxes,
            ),
            checkbox_ctrl(
                MenuCommandId::ToggleFileExtensions,
                "File name extensions",
                true,
                ctx.show_file_extensions,
            ),
            checkbox_ctrl(
                MenuCommandId::ToggleHiddenItems,
                "Hidden items",
                true,
                ctx.show_hidden_items,
            ),
            large_btn(
                MenuCommandId::HideSelectedItems,
                "Hide selected items",
                None,
                ctx.has_selection(),
            ),
        ],
    };

    let options = RibbonGroup {
        title: "Options".to_string(),
        controls: vec![RibbonControl {
            id: MenuCommandId::FolderOptions,
            label: "Options".to_string(),
            accelerator: None,
            enabled: true,
            kind: RibbonControlKind::SplitButton {
                primary_id: MenuCommandId::FolderOptions,
                dropdown: vec![MenuItem::action(
                    MenuCommandId::FolderOptions,
                    "Change folder and search options",
                    None,
                    true,
                )],
            },
        }],
    };

    RibbonTab {
        title: "View".to_string(),
        contextual_category: None,
        groups: vec![panes, layout, current_view, show_hide, options],
    }
}

fn build_drive_tools_tab(ctx: &MenuStateContext) -> RibbonTab {
    let has_drive = ctx.selected_is_drive;
    RibbonTab {
        title: "Manage".to_string(),
        contextual_category: Some("Drive Tools".to_string()),
        groups: vec![
            RibbonGroup {
                title: "Manage".to_string(),
                controls: vec![
                    large_btn(MenuCommandId::TurnOnBitLocker, "BitLocker", None, has_drive),
                    large_btn(MenuCommandId::OptimizeDrive, "Optimize", None, has_drive),
                    large_btn(MenuCommandId::DiskCleanup, "Cleanup", None, has_drive),
                    large_btn(MenuCommandId::FormatDrive, "Format", None, has_drive),
                    large_btn(
                        MenuCommandId::AutoPlay,
                        "AutoPlay",
                        None,
                        ctx.selected_is_removable_drive,
                    ),
                ],
            },
            RibbonGroup {
                title: "System".to_string(),
                controls: vec![
                    large_btn(
                        MenuCommandId::SystemProperties,
                        "Properties",
                        None,
                        true,
                    ),
                    large_btn(
                        MenuCommandId::UninstallOrChangeProgram,
                        "Uninstall or change a program",
                        None,
                        true,
                    ),
                    large_btn(
                        MenuCommandId::OpenControlPanel,
                        "Open Control Panel",
                        None,
                        true,
                    ),
                    large_btn(MenuCommandId::ManageComputer, "Manage", None, true),
                ],
            },
        ],
    }
}

fn build_picture_tools_tab(ctx: &MenuStateContext) -> RibbonTab {
    let has_sel = ctx.has_selection();
    RibbonTab {
        title: "Manage".to_string(),
        contextual_category: Some("Picture Tools".to_string()),
        groups: vec![
            RibbonGroup {
                title: "Rotate".to_string(),
                controls: vec![
                    large_btn(MenuCommandId::RotateLeft, "Rotate left", None, has_sel),
                    large_btn(MenuCommandId::RotateRight, "Rotate right", None, has_sel),
                ],
            },
            RibbonGroup {
                title: "View".to_string(),
                controls: vec![
                    large_btn(
                        MenuCommandId::SlideShow,
                        "Slide show",
                        None,
                        ctx.total_item_count > 0,
                    ),
                    large_btn(
                        MenuCommandId::SetAsDesktopBackground,
                        "Set as background",
                        None,
                        has_sel,
                    ),
                ],
            },
        ],
    }
}

fn build_recycle_bin_tools_tab(ctx: &MenuStateContext) -> RibbonTab {
    RibbonTab {
        title: "Manage".to_string(),
        contextual_category: Some("Recycle Bin Tools".to_string()),
        groups: vec![
            RibbonGroup {
                title: "Manage".to_string(),
                controls: vec![
                    large_btn(
                        MenuCommandId::EmptyRecycleBin,
                        "Empty Recycle Bin",
                        None,
                        !ctx.recycle_bin_empty,
                    ),
                    large_btn(
                        MenuCommandId::RecycleBinProperties,
                        "Recycle Bin properties",
                        None,
                        true,
                    ),
                ],
            },
            RibbonGroup {
                title: "Restore".to_string(),
                controls: vec![
                    large_btn(
                        MenuCommandId::RestoreAllItems,
                        "Restore all items",
                        None,
                        !ctx.recycle_bin_empty,
                    ),
                    large_btn(
                        MenuCommandId::RestoreSelectedItems,
                        "Restore the selected items",
                        None,
                        ctx.has_selection(),
                    ),
                ],
            },
        ],
    }
}

fn large_btn(
    id: MenuCommandId,
    label: &str,
    accel: Option<&str>,
    enabled: bool,
) -> RibbonControl {
    RibbonControl {
        id,
        label: label.to_string(),
        accelerator: accel.map(str::to_string),
        enabled,
        kind: RibbonControlKind::LargeButton,
    }
}

fn small_btn(
    id: MenuCommandId,
    label: &str,
    accel: Option<&str>,
    enabled: bool,
) -> RibbonControl {
    RibbonControl {
        id,
        label: label.to_string(),
        accelerator: accel.map(str::to_string),
        enabled,
        kind: RibbonControlKind::SmallButton,
    }
}

fn checkbox_ctrl(
    id: MenuCommandId,
    label: &str,
    enabled: bool,
    checked: bool,
) -> RibbonControl {
    RibbonControl {
        id,
        label: label.to_string(),
        accelerator: None,
        enabled,
        kind: RibbonControlKind::Checkbox { checked },
    }
}

fn layout_entry(
    mode: ExplorerViewMode,
    command_id: MenuCommandId,
    active: ExplorerViewMode,
) -> RibbonLayoutEntry {
    RibbonLayoutEntry {
        mode,
        command_id,
        label: mode.modern_label().to_string(),
        selected: mode == active,
    }
}
