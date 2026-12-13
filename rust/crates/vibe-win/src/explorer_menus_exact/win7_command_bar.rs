//! 1:1 exact Windows 7 Explorer Command Bar (`Organize` dropdown, context-sensitive
//! task buttons, 8-stop `Change your view` slider, Preview Pane toggle, Help button).

use super::types::{
    ExplorerLocationKind, ExplorerViewMode, MenuCommandId, MenuItem, MenuStateContext,
};

/// Kind of control on the Windows 7 Command Bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Win7CommandBarControlKind {
    Button,
    Dropdown(Vec<MenuItem>),
    SplitButton {
        primary_id: MenuCommandId,
        dropdown: Vec<MenuItem>,
    },
    ToggleButton {
        pressed: bool,
    },
}

/// A single button or dropdown on the Windows 7 Command Bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7CommandBarItem {
    pub id: MenuCommandId,
    pub label: String,
    pub tooltip: String,
    pub enabled: bool,
    pub kind: Win7CommandBarControlKind,
}

/// One stop on the 8-stop `Change your view` slider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ViewSliderStop {
    pub index: u8,
    pub mode: ExplorerViewMode,
    pub command_id: MenuCommandId,
    pub label: String,
    pub selected: bool,
}

/// The Windows 7 `Change your view` split-button + 8-stop vertical slider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7ViewSlider {
    pub tooltip: String,
    pub active_mode: ExplorerViewMode,
    pub stops: Vec<ViewSliderStop>,
}

/// Complete Windows 7 Explorer Command Bar model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7CommandBar {
    pub organize: Win7CommandBarItem,
    pub context_buttons: Vec<Win7CommandBarItem>,
    pub view_slider: Win7ViewSlider,
    pub preview_pane_toggle: Win7CommandBarItem,
    pub help_button: Win7CommandBarItem,
}

impl Win7CommandBar {
    /// Look up a context-sensitive button by its plain label (case-insensitive).
    pub fn context_button(&self, label: &str) -> Option<&Win7CommandBarItem> {
        self.context_buttons
            .iter()
            .find(|b| b.label.eq_ignore_ascii_case(label))
    }

    /// Return the dropdown items inside `Organize`.
    pub fn organize_items(&self) -> &[MenuItem] {
        match &self.organize.kind {
            Win7CommandBarControlKind::Dropdown(items) => items.as_slice(),
            _ => &[],
        }
    }
}

/// Build the 1:1 exact Windows 7 Explorer Command Bar for the current state.
pub fn build_win7_command_bar(ctx: &MenuStateContext) -> Win7CommandBar {
    let organize = Win7CommandBarItem {
        id: MenuCommandId::SubmenuContainer,
        label: "Organize".to_string(),
        tooltip: "Change the layout and organize files".to_string(),
        enabled: true,
        kind: Win7CommandBarControlKind::Dropdown(build_organize_dropdown(ctx)),
    };

    let context_buttons = build_context_buttons(ctx);
    let view_slider = build_view_slider(ctx.view_mode);

    let preview_pane_toggle = Win7CommandBarItem {
        id: MenuCommandId::TogglePreviewPane,
        label: String::new(),
        tooltip: if ctx.show_preview_pane {
            "Hide the preview pane."
        } else {
            "Show the preview pane."
        }
        .to_string(),
        enabled: true,
        kind: Win7CommandBarControlKind::ToggleButton {
            pressed: ctx.show_preview_pane,
        },
    };

    let help_button = Win7CommandBarItem {
        id: MenuCommandId::HelpTopics,
        label: String::new(),
        tooltip: "Get help".to_string(),
        enabled: true,
        kind: Win7CommandBarControlKind::Button,
    };

    Win7CommandBar {
        organize,
        context_buttons,
        view_slider,
        preview_pane_toggle,
        help_button,
    }
}

/// Build the exact `Organize` dropdown menu.
pub fn build_organize_dropdown(ctx: &MenuStateContext) -> Vec<MenuItem> {
    let has_sel = ctx.has_selection();
    let single_sel = ctx.has_single_selection();
    let can_paste = ctx.has_clipboard_files && ctx.can_create_or_paste_here();

    let layout_submenu = vec![
        MenuItem::checkbox(
            MenuCommandId::ToggleMenuBar,
            "Menu bar",
            None,
            true,
            ctx.show_menu_bar,
        ),
        MenuItem::checkbox(
            MenuCommandId::ToggleDetailsPane,
            "Details pane",
            None,
            true,
            ctx.show_details_pane,
        ),
        MenuItem::checkbox(
            MenuCommandId::TogglePreviewPane,
            "Preview pane",
            None,
            true,
            ctx.show_preview_pane,
        ),
        MenuItem::checkbox(
            MenuCommandId::ToggleNavigationPane,
            "Navigation pane",
            None,
            true,
            ctx.show_navigation_pane,
        ),
    ];

    vec![
        MenuItem::action(MenuCommandId::Cut, "Cu&t", Some("Ctrl+X"), has_sel),
        MenuItem::action(MenuCommandId::Copy, "&Copy", Some("Ctrl+C"), has_sel),
        MenuItem::action(MenuCommandId::Paste, "&Paste", Some("Ctrl+V"), can_paste),
        MenuItem::separator(),
        MenuItem::action(MenuCommandId::Undo, "&Undo", Some("Ctrl+Z"), ctx.can_undo),
        MenuItem::action(MenuCommandId::Redo, "&Redo", Some("Ctrl+Y"), ctx.can_redo),
        MenuItem::separator(),
        MenuItem::action(
            MenuCommandId::SelectAll,
            "Select &all",
            Some("Ctrl+A"),
            ctx.total_item_count > 0,
        ),
        MenuItem::separator(),
        MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "&Layout",
            true,
            layout_submenu,
        ),
        MenuItem::action(
            MenuCommandId::FolderOptions,
            "Folder and search &options",
            None,
            true,
        ),
        MenuItem::separator(),
        MenuItem::action(
            MenuCommandId::Delete,
            "&Delete",
            Some("Del"),
            has_sel && !ctx.selected_is_read_only,
        ),
        MenuItem::action(
            MenuCommandId::Rename,
            "Rena&me",
            Some("F2"),
            single_sel && !ctx.selected_is_read_only,
        ),
        MenuItem::action(
            MenuCommandId::RemoveProperties,
            "Remove propert&ies",
            None,
            has_sel && !ctx.selected_is_folder,
        ),
        MenuItem::action(
            MenuCommandId::Properties,
            "P&roperties",
            Some("Alt+Enter"),
            true,
        ),
        MenuItem::separator(),
        MenuItem::action(MenuCommandId::CloseWindow, "Cl&ose", None, true),
    ]
}

fn build_context_buttons(ctx: &MenuStateContext) -> Vec<Win7CommandBarItem> {
    let mut buttons = Vec::new();
    match ctx.location {
        ExplorerLocationKind::MyComputer => {
            if ctx.has_selection() {
                buttons.push(simple_button(
                    MenuCommandId::Open,
                    "Open",
                    "Open the selected item",
                    true,
                ));
            }
            buttons.push(simple_button(
                MenuCommandId::SystemProperties,
                "System properties",
                "View basic information about your computer",
                true,
            ));
            buttons.push(simple_button(
                MenuCommandId::UninstallOrChangeProgram,
                "Uninstall or change a program",
                "Uninstall or change programs on your computer",
                true,
            ));
            buttons.push(simple_button(
                MenuCommandId::MapNetworkDrive,
                "Map network drive",
                "Connect to a shared network folder",
                true,
            ));
            buttons.push(simple_button(
                MenuCommandId::OpenControlPanel,
                "Open Control Panel",
                "Open Control Panel",
                true,
            ));
        }
        ExplorerLocationKind::RecycleBin => {
            buttons.push(simple_button(
                MenuCommandId::EmptyRecycleBin,
                "Empty the Recycle Bin",
                "Permanently delete all items in the Recycle Bin",
                !ctx.recycle_bin_empty,
            ));
            if ctx.has_selection() {
                buttons.push(simple_button(
                    MenuCommandId::RestoreSelectedItems,
                    "Restore the selected items",
                    "Restore the selected items to their original locations",
                    true,
                ));
            } else {
                buttons.push(simple_button(
                    MenuCommandId::RestoreAllItems,
                    "Restore all items",
                    "Restore all items to their original locations",
                    !ctx.recycle_bin_empty,
                ));
            }
        }
        ExplorerLocationKind::Network => {
            buttons.push(simple_button(
                MenuCommandId::NetworkAndSharingCenter,
                "Network and Sharing Center",
                "Open Network and Sharing Center",
                true,
            ));
            buttons.push(simple_button(
                MenuCommandId::AddWirelessDevice,
                "Add a wireless device",
                "Add a wireless device to your network",
                true,
            ));
            buttons.push(simple_button(
                MenuCommandId::AddPrinter,
                "Add a printer",
                "Install a local or network printer",
                true,
            ));
        }
        ExplorerLocationKind::Pictures => {
            if ctx.has_selection() {
                buttons.push(simple_button(
                    MenuCommandId::Open,
                    "Open",
                    "Open the selected picture",
                    true,
                ));
                buttons.push(simple_button(
                    MenuCommandId::Print,
                    "Print",
                    "Print the selected pictures",
                    true,
                ));
                buttons.push(simple_button(
                    MenuCommandId::Email,
                    "E-mail",
                    "Send the selected pictures by e-mail",
                    true,
                ));
            }
            buttons.push(simple_button(
                MenuCommandId::SlideShow,
                "Slide show",
                "Play a slide show of pictures in this folder",
                ctx.total_item_count > 0,
            ));
            buttons.push(simple_button(
                MenuCommandId::BurnToDisc,
                "Burn",
                "Burn files to a CD or DVD",
                true,
            ));
            buttons.push(simple_button(
                MenuCommandId::NewFolder,
                "New folder",
                "Create a new, empty folder",
                true,
            ));
        }
        ExplorerLocationKind::Music => {
            buttons.push(simple_button(
                MenuCommandId::PlayAll,
                "Play all",
                "Play all music in this folder",
                ctx.total_item_count > 0,
            ));
            buttons.push(include_in_library_dropdown());
            buttons.push(share_with_dropdown());
            buttons.push(simple_button(
                MenuCommandId::BurnToDisc,
                "Burn",
                "Burn files to a CD or DVD",
                true,
            ));
            buttons.push(simple_button(
                MenuCommandId::NewFolder,
                "New folder",
                "Create a new, empty folder",
                true,
            ));
        }
        _ => {
            if ctx.has_selection() {
                buttons.push(simple_button(
                    MenuCommandId::Open,
                    "Open",
                    "Open the selected item",
                    true,
                ));
            }
            buttons.push(include_in_library_dropdown());
            buttons.push(share_with_dropdown());
            buttons.push(simple_button(
                MenuCommandId::BurnToDisc,
                "Burn",
                "Burn files to a CD or DVD",
                true,
            ));
            buttons.push(simple_button(
                MenuCommandId::NewFolder,
                "New folder",
                "Create a new, empty folder",
                ctx.can_create_or_paste_here(),
            ));
        }
    }
    buttons
}

fn simple_button(
    id: MenuCommandId,
    label: &str,
    tooltip: &str,
    enabled: bool,
) -> Win7CommandBarItem {
    Win7CommandBarItem {
        id,
        label: label.to_string(),
        tooltip: tooltip.to_string(),
        enabled,
        kind: Win7CommandBarControlKind::Button,
    }
}

fn include_in_library_dropdown() -> Win7CommandBarItem {
    Win7CommandBarItem {
        id: MenuCommandId::IncludeInLibrary,
        label: "Include in library".to_string(),
        tooltip: "Include this folder in a library".to_string(),
        enabled: true,
        kind: Win7CommandBarControlKind::Dropdown(vec![
            MenuItem::action(MenuCommandId::IncludeInLibrary, "Documents", None, true),
            MenuItem::action(MenuCommandId::IncludeInLibrary, "Music", None, true),
            MenuItem::action(MenuCommandId::IncludeInLibrary, "Pictures", None, true),
            MenuItem::action(MenuCommandId::IncludeInLibrary, "Videos", None, true),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::IncludeInLibrary,
                "Create new library",
                None,
                true,
            ),
        ]),
    }
}

fn share_with_dropdown() -> Win7CommandBarItem {
    Win7CommandBarItem {
        id: MenuCommandId::Share,
        label: "Share with".to_string(),
        tooltip: "Share this item with other people".to_string(),
        enabled: true,
        kind: Win7CommandBarControlKind::Dropdown(vec![
            MenuItem::action(MenuCommandId::StopSharing, "Nobody", None, true),
            MenuItem::action(MenuCommandId::Share, "Homegroup (Read)", None, true),
            MenuItem::action(
                MenuCommandId::Share,
                "Homegroup (Read/Write)",
                None,
                true,
            ),
            MenuItem::separator(),
            MenuItem::action(
                MenuCommandId::ShareWithSpecificPeople,
                "Specific people...",
                None,
                true,
            ),
        ]),
    }
}

fn build_view_slider(active_mode: ExplorerViewMode) -> Win7ViewSlider {
    let entries: [(ExplorerViewMode, MenuCommandId, &str); 8] = [
        (
            ExplorerViewMode::ExtraLargeIcons,
            MenuCommandId::ViewExtraLargeIcons,
            "Extra Large Icons",
        ),
        (
            ExplorerViewMode::LargeIcons,
            MenuCommandId::ViewLargeIcons,
            "Large Icons",
        ),
        (
            ExplorerViewMode::MediumIcons,
            MenuCommandId::ViewMediumIcons,
            "Medium Icons",
        ),
        (
            ExplorerViewMode::SmallIcons,
            MenuCommandId::ViewSmallIcons,
            "Small Icons",
        ),
        (ExplorerViewMode::List, MenuCommandId::ViewList, "List"),
        (
            ExplorerViewMode::Details,
            MenuCommandId::ViewDetails,
            "Details",
        ),
        (ExplorerViewMode::Tiles, MenuCommandId::ViewTiles, "Tiles"),
        (
            ExplorerViewMode::Content,
            MenuCommandId::ViewContent,
            "Content",
        ),
    ];

    let stops = entries
        .into_iter()
        .enumerate()
        .map(|(i, (mode, command_id, label))| ViewSliderStop {
            index: i as u8,
            mode,
            command_id,
            label: label.to_string(),
            selected: mode == active_mode,
        })
        .collect();

    Win7ViewSlider {
        tooltip: "Change your view.".to_string(),
        active_mode,
        stops,
    }
}
