//! 1:1 exact Windows 11 WinUI 3 File Explorer Command Bar and Rounded Modern Context Menu
//! (including top icon bar and `Show more options` `Shift+F10` classic fallback).

use super::classic_menubar::build_new_submenu;
use super::context_menus::{build_context_menu, ContextMenuTarget};
use super::types::{
    ExplorerViewMode, MenuCommandId, MenuItem, MenuStateContext, SortField, SortOrder,
};

/// Icon button on the Windows 11 Command Bar or Modern Context Menu top action bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11IconAction {
    pub id: MenuCommandId,
    pub label: String,
    pub tooltip: String,
    pub accelerator: Option<String>,
    pub enabled: bool,
}

/// Complete Windows 11 WinUI 3 File Explorer Command Bar model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11CommandBar {
    pub new_dropdown: Vec<MenuItem>,
    pub new_enabled: bool,
    pub primary_actions: Vec<Win11IconAction>,
    pub sort_dropdown: Vec<MenuItem>,
    pub view_dropdown: Vec<MenuItem>,
    pub overflow_menu: Vec<MenuItem>,
    pub details_pane_open: bool,
}

impl Win11CommandBar {
    /// Look up one of the primary icon buttons (`Cut`, `Copy`, `Paste`, `Rename`,
    /// `Share`, `Delete`) by command ID.
    pub fn primary_action(&self, id: MenuCommandId) -> Option<&Win11IconAction> {
        self.primary_actions.iter().find(|a| a.id == id)
    }

    /// Look up an item inside the `View` dropdown (including nested `Show` submenu).
    pub fn find_view_item(&self, id: MenuCommandId) -> Option<&MenuItem> {
        for item in &self.view_dropdown {
            if let Some(found) = item.find_by_id(id) {
                return Some(found);
            }
        }
        None
    }
}

/// Windows 11 rounded modern context menu with top icon bar, modern rows,
/// `Show more options` (`Shift+F10`), and the full classic fallback menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11ModernContextMenu {
    pub target: ContextMenuTarget,
    pub top_icon_bar: Vec<Win11IconAction>,
    pub items: Vec<MenuItem>,
    pub classic_fallback: Vec<MenuItem>,
}

impl Win11ModernContextMenu {
    /// Find an item in the modern rows by command ID.
    pub fn find_item(&self, id: MenuCommandId) -> Option<&MenuItem> {
        for item in &self.items {
            if let Some(found) = item.find_by_id(id) {
                return Some(found);
            }
        }
        None
    }
}

/// Build the 1:1 exact Windows 11 File Explorer Command Bar.
pub fn build_win11_command_bar(ctx: &MenuStateContext) -> Win11CommandBar {
    let has_sel = ctx.has_selection();
    let single_sel = ctx.has_single_selection();
    let can_paste = ctx.has_clipboard_files && ctx.can_create_or_paste_here();
    let can_create = ctx.can_create_or_paste_here();

    let primary_actions = vec![
        icon_action(MenuCommandId::Cut, "Cut", "Cut (Ctrl+X)", Some("Ctrl+X"), has_sel),
        icon_action(MenuCommandId::Copy, "Copy", "Copy (Ctrl+C)", Some("Ctrl+C"), has_sel),
        icon_action(MenuCommandId::Paste, "Paste", "Paste (Ctrl+V)", Some("Ctrl+V"), can_paste),
        icon_action(
            MenuCommandId::Rename,
            "Rename",
            "Rename (F2)",
            Some("F2"),
            single_sel && !ctx.selected_is_read_only,
        ),
        icon_action(MenuCommandId::Share, "Share", "Share", None, has_sel),
        icon_action(
            MenuCommandId::Delete,
            "Delete",
            "Delete (Del)",
            Some("Del"),
            has_sel && !ctx.selected_is_read_only,
        ),
    ];

    let sort_dropdown = vec![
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
        MenuItem::separator(),
        MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "Group by",
            true,
            vec![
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
            ],
        ),
        MenuItem::action(MenuCommandId::ChooseDetails, "More...", None, true),
    ];

    let show_submenu = vec![
        MenuItem::checkbox(
            MenuCommandId::ToggleNavigationPane,
            "Navigation pane",
            None,
            true,
            ctx.show_navigation_pane,
        ),
        MenuItem::checkbox(
            MenuCommandId::ToggleDetailsPane,
            "Details pane",
            Some("Alt+Shift+P"),
            true,
            ctx.show_details_pane,
        ),
        MenuItem::checkbox(
            MenuCommandId::TogglePreviewPane,
            "Preview pane",
            Some("Alt+P"),
            true,
            ctx.show_preview_pane,
        ),
        MenuItem::separator(),
        MenuItem::checkbox(
            MenuCommandId::ToggleItemCheckboxes,
            "Item check boxes",
            None,
            true,
            ctx.show_item_checkboxes,
        ),
        MenuItem::checkbox(
            MenuCommandId::ToggleFileExtensions,
            "File name extensions",
            None,
            true,
            ctx.show_file_extensions,
        ),
        MenuItem::checkbox(
            MenuCommandId::ToggleHiddenItems,
            "Hidden items",
            None,
            true,
            ctx.show_hidden_items,
        ),
    ];

    let view_dropdown = vec![
        MenuItem::radio(
            MenuCommandId::ViewExtraLargeIcons,
            "Extra large icons",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::ExtraLargeIcons,
        ),
        MenuItem::radio(
            MenuCommandId::ViewLargeIcons,
            "Large icons",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::LargeIcons,
        ),
        MenuItem::radio(
            MenuCommandId::ViewMediumIcons,
            "Medium icons",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::MediumIcons,
        ),
        MenuItem::radio(
            MenuCommandId::ViewSmallIcons,
            "Small icons",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::SmallIcons,
        ),
        MenuItem::radio(
            MenuCommandId::ViewList,
            "List",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::List,
        ),
        MenuItem::radio(
            MenuCommandId::ViewDetails,
            "Details",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::Details,
        ),
        MenuItem::radio(
            MenuCommandId::ViewTiles,
            "Tiles",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::Tiles,
        ),
        MenuItem::radio(
            MenuCommandId::ViewContent,
            "Content",
            None,
            true,
            ctx.view_mode == ExplorerViewMode::Content,
        ),
        MenuItem::separator(),
        MenuItem::checkbox(
            MenuCommandId::ToggleCompactView,
            "Compact view",
            None,
            true,
            ctx.compact_view,
        ),
        MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "Show",
            true,
            show_submenu,
        ),
    ];

    let overflow_menu = vec![
        MenuItem::action(MenuCommandId::Undo, "Undo", Some("Ctrl+Z"), ctx.can_undo),
        MenuItem::action(MenuCommandId::Redo, "Redo", Some("Ctrl+Y"), ctx.can_redo),
        MenuItem::separator(),
        MenuItem::action(
            MenuCommandId::SelectAll,
            "Select all",
            Some("Ctrl+A"),
            ctx.total_item_count > 0,
        ),
        MenuItem::action(MenuCommandId::SelectNone, "Select none", None, has_sel),
        MenuItem::action(
            MenuCommandId::InvertSelection,
            "Invert selection",
            None,
            ctx.total_item_count > 0,
        ),
        MenuItem::separator(),
        MenuItem::action(
            MenuCommandId::Properties,
            "Properties",
            Some("Alt+Enter"),
            true,
        ),
        MenuItem::action(MenuCommandId::FolderOptions, "Options", None, true),
    ];

    Win11CommandBar {
        new_dropdown: build_new_submenu(ctx),
        new_enabled: can_create,
        primary_actions,
        sort_dropdown,
        view_dropdown,
        overflow_menu,
        details_pane_open: ctx.show_details_pane,
    }
}

/// Build the Windows 11 rounded modern context menu for `target`.
pub fn build_win11_modern_context_menu(
    ctx: &MenuStateContext,
    target: ContextMenuTarget,
) -> Win11ModernContextMenu {
    let classic_fallback = build_context_menu(ctx, target);
    let can_paste = ctx.has_clipboard_files && ctx.can_create_or_paste_here();

    let mut top_icon_bar = Vec::new();
    let mut items = Vec::new();

    match target {
        ContextMenuTarget::FileItem => {
            top_icon_bar.push(icon_action(MenuCommandId::Cut, "Cut", "Cut", Some("Ctrl+X"), true));
            top_icon_bar.push(icon_action(MenuCommandId::Copy, "Copy", "Copy", Some("Ctrl+C"), true));
            top_icon_bar.push(icon_action(
                MenuCommandId::Rename,
                "Rename",
                "Rename",
                Some("F2"),
                !ctx.selected_is_read_only,
            ));
            top_icon_bar.push(icon_action(MenuCommandId::Share, "Share", "Share", None, true));
            top_icon_bar.push(icon_action(
                MenuCommandId::Delete,
                "Delete",
                "Delete",
                Some("Del"),
                !ctx.selected_is_read_only,
            ));

            items.push(MenuItem::default_action(MenuCommandId::Open, "Open", None, true));
            if ctx.selected_is_executable {
                items.push(MenuItem::action(
                    MenuCommandId::RunAsAdmin,
                    "Run as administrator",
                    None,
                    true,
                ));
            }
            items.push(MenuItem::action(MenuCommandId::OpenWith, "Open with", None, true));
            items.push(MenuItem::separator());
            items.push(MenuItem::action(
                MenuCommandId::CopyPath,
                "Copy as path",
                Some("Ctrl+Shift+C"),
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::CompressToZip,
                "Compress to ZIP file",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::Properties,
                "Properties",
                Some("Alt+Enter"),
                true,
            ));
        }
        ContextMenuTarget::FolderItem => {
            top_icon_bar.push(icon_action(MenuCommandId::Cut, "Cut", "Cut", Some("Ctrl+X"), true));
            top_icon_bar.push(icon_action(MenuCommandId::Copy, "Copy", "Copy", Some("Ctrl+C"), true));
            top_icon_bar.push(icon_action(
                MenuCommandId::Rename,
                "Rename",
                "Rename",
                Some("F2"),
                !ctx.selected_is_read_only,
            ));
            top_icon_bar.push(icon_action(MenuCommandId::Share, "Share", "Share", None, true));
            top_icon_bar.push(icon_action(
                MenuCommandId::Delete,
                "Delete",
                "Delete",
                Some("Del"),
                !ctx.selected_is_read_only,
            ));

            items.push(MenuItem::default_action(MenuCommandId::Open, "Open", None, true));
            items.push(MenuItem::action(
                MenuCommandId::OpenInNewTab,
                "Open in new tab",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::OpenInNewWindow,
                "Open in new window",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::PinToQuickAccess,
                "Pin to Quick access",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::PinToStart,
                "Pin to Start",
                None,
                true,
            ));
            items.push(MenuItem::separator());
            items.push(MenuItem::action(
                MenuCommandId::CopyPath,
                "Copy as path",
                Some("Ctrl+Shift+C"),
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::CompressToZip,
                "Compress to ZIP file",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::OpenInTerminal,
                "Open in Terminal",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::Properties,
                "Properties",
                Some("Alt+Enter"),
                true,
            ));
        }
        ContextMenuTarget::DesktopBackground | ContextMenuTarget::FolderBackground => {
            if can_paste {
                top_icon_bar.push(icon_action(
                    MenuCommandId::Paste,
                    "Paste",
                    "Paste",
                    Some("Ctrl+V"),
                    true,
                ));
            }
            // Modern background rows mirror the primary entries from classic_fallback.
            for item in &classic_fallback {
                if item.id != MenuCommandId::Paste && item.id != MenuCommandId::PasteShortcut {
                    items.push(item.clone());
                }
            }
        }
        ContextMenuTarget::DriveItem => {
            top_icon_bar.push(icon_action(MenuCommandId::Copy, "Copy", "Copy", Some("Ctrl+C"), true));
            top_icon_bar.push(icon_action(
                MenuCommandId::Rename,
                "Rename",
                "Rename",
                Some("F2"),
                true,
            ));
            items.push(MenuItem::default_action(MenuCommandId::Open, "Open", None, true));
            items.push(MenuItem::action(
                MenuCommandId::OpenInNewTab,
                "Open in new tab",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::PinToQuickAccess,
                "Pin to Quick access",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::FormatDrive,
                "Format...",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::Properties,
                "Properties",
                Some("Alt+Enter"),
                true,
            ));
        }
        ContextMenuTarget::RecycleBinIcon => {
            items.push(MenuItem::default_action(MenuCommandId::Open, "Open", None, true));
            items.push(MenuItem::action(
                MenuCommandId::EmptyRecycleBin,
                "Empty Recycle Bin",
                None,
                !ctx.recycle_bin_empty,
            ));
            items.push(MenuItem::action(
                MenuCommandId::PinToStart,
                "Pin to Start",
                None,
                true,
            ));
            items.push(MenuItem::action(
                MenuCommandId::RecycleBinProperties,
                "Properties",
                Some("Alt+Enter"),
                true,
            ));
        }
        ContextMenuTarget::Taskbar => {
            items = classic_fallback.clone();
        }
    }

    if target != ContextMenuTarget::Taskbar {
        items.push(MenuItem::separator());
        items.push(MenuItem::action(
            MenuCommandId::ShowMoreOptions,
            "Show more options",
            Some("Shift+F10"),
            true,
        ));
    }

    Win11ModernContextMenu {
        target,
        top_icon_bar,
        items,
        classic_fallback,
    }
}

fn icon_action(
    id: MenuCommandId,
    label: &str,
    tooltip: &str,
    accel: Option<&str>,
    enabled: bool,
) -> Win11IconAction {
    Win11IconAction {
        id,
        label: label.to_string(),
        tooltip: tooltip.to_string(),
        accelerator: accel.map(str::to_string),
        enabled,
    }
}
