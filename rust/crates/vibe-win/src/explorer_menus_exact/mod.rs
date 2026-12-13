//! 1:1 exact Windows Explorer menus, command bars, Fluent Ribbons, context menus,
//! and era-exact Start menus across all 11 Windows editions (`Win31` through `Win11`).
//!
//! Zero external dependencies, `#![forbid(unsafe_code)]`, native and
//! `wasm32-unknown-unknown` clean.

#![forbid(unsafe_code)]

pub mod classic_menubar;
pub mod context_menus;
pub mod dispatcher;
pub mod ribbon;
pub mod start_menu;
pub mod types;
pub mod win11_command_bar;
pub mod win7_command_bar;

pub use classic_menubar::{
    build_arrange_icons_submenu, build_classic_menubar, build_explorer_bar_submenu,
    build_new_submenu, build_toolbars_submenu, build_win31_file_manager_menubar,
    build_win31_progman_menubar,
};
pub use context_menus::{build_context_menu, ContextMenuTarget};
pub use dispatcher::{
    execute_menu_command, resolve_accelerator, ClipboardOp, ExplorerDialogKind, FileOp, HistoryOp,
    MenuAction, MenuDispatchResult, PowerOp, SelectionOp, WindowArrangeOp,
};
pub use ribbon::{
    build_fluent_ribbon, FluentRibbon, RibbonControl, RibbonControlKind, RibbonGroup,
    RibbonLayoutEntry, RibbonTab,
};
pub use start_menu::{
    build_start_menu, ProgManGroup, RecommendedItem, StartMenuModel, StartTile, StartTileGroup,
    StartTileSize,
};
pub use types::{
    ExplorerBarKind, ExplorerLocationKind, ExplorerViewMode, MenuBar, MenuBarDropdown,
    MenuCommandId, MenuItem, MenuItemKind, MenuStateContext, NewItemKind, SortField, SortOrder,
    WindowsEdition,
};
pub use win11_command_bar::{
    build_win11_command_bar, build_win11_modern_context_menu, Win11CommandBar, Win11IconAction,
    Win11ModernContextMenu,
};
pub use win7_command_bar::{
    build_organize_dropdown, build_win7_command_bar, ViewSliderStop, Win7CommandBar,
    Win7CommandBarControlKind, Win7CommandBarItem, Win7ViewSlider,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classic_menubar_matches_every_edition() {
        for edition in WindowsEdition::ALL {
            let ctx = MenuStateContext::for_edition(edition);
            let bar = build_classic_menubar(&ctx);
            assert_eq!(bar.edition, edition);

            match edition {
                WindowsEdition::Win31 => {
                    assert!(bar.visible_by_default);
                    let names: Vec<String> = bar.menus.iter().map(|m| m.plain_label()).collect();
                    assert_eq!(
                        names,
                        vec!["File", "Disk", "Tree", "View", "Options", "Window", "Help"]
                    );
                }
                WindowsEdition::Win95 | WindowsEdition::WinNt4 => {
                    assert!(bar.visible_by_default);
                    let names: Vec<String> = bar.menus.iter().map(|m| m.plain_label()).collect();
                    assert_eq!(names, vec!["File", "Edit", "View", "Tools", "Help"]);
                }
                WindowsEdition::Win98 => {
                    assert!(bar.visible_by_default);
                    let names: Vec<String> = bar.menus.iter().map(|m| m.plain_label()).collect();
                    assert_eq!(
                        names,
                        vec!["File", "Edit", "View", "Go", "Favorites", "Tools", "Help"]
                    );
                }
                WindowsEdition::WinMe | WindowsEdition::Win2000 | WindowsEdition::WinXp => {
                    assert!(bar.visible_by_default);
                    let names: Vec<String> = bar.menus.iter().map(|m| m.plain_label()).collect();
                    assert_eq!(
                        names,
                        vec!["File", "Edit", "View", "Favorites", "Tools", "Help"]
                    );
                }
                WindowsEdition::Win7 | WindowsEdition::Win81 | WindowsEdition::Win10 => {
                    assert!(!bar.visible_by_default);
                    let names: Vec<String> = bar.menus.iter().map(|m| m.plain_label()).collect();
                    assert_eq!(names, vec!["File", "Edit", "View", "Tools", "Help"]);
                }
                WindowsEdition::Win11 => {
                    assert!(!bar.visible_by_default);
                    assert!(bar.menus.is_empty());
                }
            }
        }
    }

    #[test]
    fn win31_progman_menubar_exact() {
        let mut ctx = MenuStateContext::for_edition(WindowsEdition::Win31);
        let bar = build_win31_progman_menubar(&ctx);
        let names: Vec<String> = bar.menus.iter().map(|m| m.plain_label()).collect();
        assert_eq!(names, vec!["File", "Options", "Window", "Help"]);
        assert!(!bar.find_by_id(MenuCommandId::Open).unwrap().enabled);

        ctx.selected_count = 1;
        let bar_sel = build_win31_progman_menubar(&ctx);
        assert!(bar_sel.find_by_id(MenuCommandId::Open).unwrap().enabled);
        assert_eq!(
            bar_sel.find_by_id(MenuCommandId::ProgManMove).unwrap().accelerator.as_deref(),
            Some("F7")
        );
    }

    #[test]
    fn classic_menubar_mnemonics_accelerators_and_enabled_state() {
        let mut ctx = MenuStateContext::for_edition(WindowsEdition::WinXp);
        let bar = build_classic_menubar(&ctx);

        // No selection, empty clipboard, no undo: Cut/Copy/Paste/Undo/Delete/Rename disabled.
        assert!(!bar.find_by_id(MenuCommandId::Cut).unwrap().enabled);
        assert!(!bar.find_by_id(MenuCommandId::Copy).unwrap().enabled);
        assert!(!bar.find_by_id(MenuCommandId::Paste).unwrap().enabled);
        assert!(!bar.find_by_id(MenuCommandId::Undo).unwrap().enabled);
        assert!(!bar.find_by_id(MenuCommandId::Delete).unwrap().enabled);
        assert!(!bar.find_by_id(MenuCommandId::Rename).unwrap().enabled);
        assert!(bar.find_by_id(MenuCommandId::SelectAll).unwrap().enabled);

        // Check exact mnemonics and accelerators.
        let cut = bar.find_by_id(MenuCommandId::Cut).unwrap();
        assert_eq!(cut.mnemonic_char(), Some('t'));
        assert_eq!(cut.accelerator.as_deref(), Some("Ctrl+X"));

        let rename = bar.find_by_id(MenuCommandId::Rename).unwrap();
        assert_eq!(rename.mnemonic_char(), Some('m'));
        assert_eq!(rename.accelerator.as_deref(), Some("F2"));

        let props = bar.find_by_id(MenuCommandId::Properties).unwrap();
        assert_eq!(props.accelerator.as_deref(), Some("Alt+Enter"));

        // Submenus exist: New, Toolbars, Explorer Bar, Arrange Icons By.
        assert!(bar.find_by_id(MenuCommandId::NewFolder).is_some());
        assert!(bar.find_by_id(MenuCommandId::NewCompressedFolder).is_some());
        assert!(bar.find_by_id(MenuCommandId::ToggleLockToolbars).is_some());
        assert!(bar.find_by_id(MenuCommandId::ExplorerBarFolders).is_some());
        assert!(bar.find_by_id(MenuCommandId::ToggleShowInGroups).is_some());

        // Enable selection, clipboard, and undo stack.
        ctx.selected_count = 1;
        ctx.selected_is_folder = true;
        ctx.has_clipboard_files = true;
        ctx.can_undo = true;
        ctx.undo_label = Some("Rename".to_string());
        let bar2 = build_classic_menubar(&ctx);
        assert!(bar2.find_by_id(MenuCommandId::Open).unwrap().default_bold);
        assert!(bar2.find_by_id(MenuCommandId::Explore).unwrap().enabled);
        assert!(bar2.find_by_id(MenuCommandId::Cut).unwrap().enabled);
        assert!(bar2.find_by_id(MenuCommandId::Paste).unwrap().enabled);
        assert!(bar2.find_by_id(MenuCommandId::Rename).unwrap().enabled);
        assert_eq!(
            bar2.find_by_id(MenuCommandId::Undo).unwrap().plain_label(),
            "Undo Rename"
        );
    }

    #[test]
    fn win7_command_bar_organize_context_buttons_and_slider() {
        let mut ctx = MenuStateContext::for_edition(WindowsEdition::Win7);
        let bar = build_win7_command_bar(&ctx);

        // Organize dropdown checks.
        let org = bar.organize_items();
        assert!(org.iter().any(|i| i.id == MenuCommandId::Cut));
        assert!(org.iter().any(|i| i.id == MenuCommandId::Redo));
        assert!(org.iter().any(|i| i.id == MenuCommandId::FolderOptions));
        assert!(org.iter().any(|i| i.id == MenuCommandId::RemoveProperties));
        assert!(org.iter().any(|i| i.id == MenuCommandId::CloseWindow));
        assert!(org
            .iter()
            .any(|i| i.find_by_id(MenuCommandId::TogglePreviewPane).is_some()));

        // Default Folder context buttons.
        assert!(bar.context_button("Include in library").is_some());
        assert!(bar.context_button("Share with").is_some());
        assert!(bar.context_button("Burn").is_some());
        assert!(bar.context_button("New folder").is_some());

        // 8-stop view slider.
        assert_eq!(bar.view_slider.stops.len(), 8);
        assert_eq!(bar.view_slider.stops[0].label, "Extra Large Icons");
        assert_eq!(bar.view_slider.stops[7].label, "Content");
        assert!(bar
            .view_slider
            .stops
            .iter()
            .find(|s| s.mode == ExplorerViewMode::Details)
            .unwrap()
            .selected);

        // Computer context buttons.
        ctx.location = ExplorerLocationKind::MyComputer;
        ctx.selected_count = 1;
        let comp_bar = build_win7_command_bar(&ctx);
        assert!(comp_bar.context_button("Open").is_some());
        assert!(comp_bar.context_button("System properties").is_some());
        assert!(comp_bar
            .context_button("Uninstall or change a program")
            .is_some());
        assert!(comp_bar.context_button("Map network drive").is_some());
        assert!(comp_bar.context_button("Open Control Panel").is_some());

        // Recycle Bin context buttons.
        ctx.location = ExplorerLocationKind::RecycleBin;
        ctx.selected_count = 0;
        let rb_bar = build_win7_command_bar(&ctx);
        assert!(rb_bar.context_button("Empty the Recycle Bin").unwrap().enabled);
        assert!(rb_bar.context_button("Restore all items").is_some());
    }

    #[test]
    fn win81_and_win10_fluent_ribbon_tabs_backstage_and_contextual() {
        for edition in [WindowsEdition::Win81, WindowsEdition::Win10] {
            let mut ctx = MenuStateContext::for_edition(edition);
            ctx.selected_count = 1;
            ctx.selected_is_folder = true;
            ctx.selected_is_image = true;
            ctx.location = ExplorerLocationKind::MyComputer;
            ctx.selected_is_drive = true;

            let ribbon = build_fluent_ribbon(&ctx);
            assert_eq!(ribbon.edition, edition);

            // File backstage.
            assert!(ribbon
                .file_backstage
                .iter()
                .any(|i| i.id == MenuCommandId::OpenInNewWindow));
            assert!(ribbon
                .file_backstage
                .iter()
                .any(|i| i.id == MenuCommandId::OpenPowerShell));
            assert!(ribbon
                .file_backstage
                .iter()
                .any(|i| i.id == MenuCommandId::FolderOptions));
            let has_cmd = ribbon
                .file_backstage
                .iter()
                .any(|i| i.id == MenuCommandId::OpenCommandPrompt);
            assert_eq!(has_cmd, edition == WindowsEdition::Win81);

            // Home tab groups & controls.
            let home = ribbon.tab("Home").unwrap();
            assert!(home.group("Clipboard").is_some());
            assert!(home.group("Organize").is_some());
            assert!(home.group("New").is_some());
            assert!(home.group("Open").is_some());
            assert!(home.group("Select").is_some());
            assert!(home.find_control(MenuCommandId::CopyPath).is_some());
            assert!(home.find_control(MenuCommandId::InvertSelection).is_some());

            // Share tab.
            let share = ribbon.tab("Share").unwrap();
            assert!(share.find_control(MenuCommandId::CompressToZip).is_some());

            // View tab with 8-mode layout gallery and Show/hide checkboxes.
            let view = ribbon.tab("View").unwrap();
            let layout_group = view.group("Layout").unwrap();
            match &layout_group.controls[0].kind {
                RibbonControlKind::LayoutGallery(entries) => assert_eq!(entries.len(), 8),
                _ => panic!("expected LayoutGallery"),
            }
            assert!(view.find_control(MenuCommandId::ToggleItemCheckboxes).is_some());
            assert!(view.find_control(MenuCommandId::ToggleFileExtensions).is_some());
            assert!(view.find_control(MenuCommandId::ToggleHiddenItems).is_some());

            // Contextual tabs present when MyComputer/drive & image selected.
            assert!(ribbon.contextual_tab("Drive Tools").is_some());
            assert!(ribbon.contextual_tab("Picture Tools").is_some());
        }
    }

    #[test]
    fn win11_command_bar_and_modern_context_menu() {
        let mut ctx = MenuStateContext::for_edition(WindowsEdition::Win11);
        ctx.selected_count = 1;
        ctx.selected_is_folder = true;

        let bar = build_win11_command_bar(&ctx);
        assert!(bar.new_enabled);
        assert!(!bar.new_dropdown.is_empty());
        assert_eq!(bar.primary_actions.len(), 6);
        assert!(bar.primary_action(MenuCommandId::Cut).unwrap().enabled);
        assert!(bar.primary_action(MenuCommandId::Rename).unwrap().enabled);
        assert!(!bar.primary_action(MenuCommandId::Paste).unwrap().enabled);
        assert!(bar.find_view_item(MenuCommandId::ToggleCompactView).is_some());
        assert!(bar.find_view_item(MenuCommandId::ToggleFileExtensions).is_some());
        assert!(bar.overflow_menu.iter().any(|i| i.id == MenuCommandId::FolderOptions));

        let modern = build_win11_modern_context_menu(&ctx, ContextMenuTarget::FolderItem);
        assert_eq!(modern.top_icon_bar.len(), 5);
        assert!(modern.find_item(MenuCommandId::OpenInNewTab).is_some());
        assert!(modern.find_item(MenuCommandId::OpenInTerminal).is_some());
        let more = modern.find_item(MenuCommandId::ShowMoreOptions).unwrap();
        assert_eq!(more.accelerator.as_deref(), Some("Shift+F10"));
        assert!(!modern.classic_fallback.is_empty());
    }

    #[test]
    fn context_menus_cover_all_targets_and_editions() {
        let targets = [
            ContextMenuTarget::DesktopBackground,
            ContextMenuTarget::FolderBackground,
            ContextMenuTarget::FileItem,
            ContextMenuTarget::FolderItem,
            ContextMenuTarget::DriveItem,
            ContextMenuTarget::RecycleBinIcon,
            ContextMenuTarget::Taskbar,
        ];

        for edition in WindowsEdition::ALL {
            let mut ctx = MenuStateContext::for_edition(edition);
            ctx.selected_count = 1;
            ctx.selected_is_executable = true;
            ctx.selected_is_removable_drive = true;

            for target in targets {
                let menu = build_context_menu(&ctx, target);
                assert!(
                    !menu.is_empty(),
                    "empty context menu for {:?} {:?}",
                    edition,
                    target
                );
            }

            // Edition-specific taskbar checks.
            let tb = build_context_menu(&ctx, ContextMenuTarget::Taskbar);
            if edition == WindowsEdition::Win11 {
                assert_eq!(tb.len(), 2);
                assert_eq!(tb[0].id, MenuCommandId::OpenTaskManager);
                assert_eq!(tb[1].id, MenuCommandId::TaskbarSettings);
            } else if edition == WindowsEdition::Win10 {
                assert!(tb.iter().any(|i| i.id == MenuCommandId::TaskbarSettings));
                assert!(tb.iter().any(|i| i.id == MenuCommandId::ToggleLockTaskbar));
            }

            // Recycle Bin disabled when empty.
            ctx.recycle_bin_empty = true;
            let rb = build_context_menu(&ctx, ContextMenuTarget::RecycleBinIcon);
            assert!(
                !rb.iter()
                    .find(|i| i.id == MenuCommandId::EmptyRecycleBin)
                    .unwrap()
                    .enabled
            );
        }
    }

    #[test]
    fn era_exact_start_menus_all_editions() {
        for edition in WindowsEdition::ALL {
            let ctx = MenuStateContext::for_edition(edition);
            let start = build_start_menu(&ctx);

            match (edition, start) {
                (WindowsEdition::Win31, StartMenuModel::Win31ProgramManager { groups }) => {
                    assert!(groups.iter().any(|g| g.title == "Main"));
                    assert!(groups.iter().any(|g| g.title == "Accessories"));
                }
                (
                    WindowsEdition::Win95
                    | WindowsEdition::Win98
                    | WindowsEdition::WinMe
                    | WindowsEdition::WinNt4
                    | WindowsEdition::Win2000,
                    StartMenuModel::ClassicSingleColumn {
                        banner_text, items, ..
                    },
                ) => {
                    assert!(!banner_text.is_empty());
                    assert!(items.iter().any(|i| i.id == MenuCommandId::StartPrograms));
                    assert!(items.iter().any(|i| i.id == MenuCommandId::StartRun));
                    assert!(items.iter().any(|i| i.id == MenuCommandId::PowerShutDown));
                }
                (
                    WindowsEdition::WinXp,
                    StartMenuModel::WinXpLunaTwoColumn {
                        pinned_left,
                        mfu_left,
                        right_column,
                        footer_actions,
                        ..
                    },
                ) => {
                    assert_eq!(pinned_left.len(), 2);
                    assert!(!mfu_left.is_empty());
                    assert!(right_column
                        .iter()
                        .any(|i| i.id == MenuCommandId::StartMyComputer));
                    assert!(footer_actions
                        .iter()
                        .any(|i| i.id == MenuCommandId::PowerTurnOffComputer));
                }
                (
                    WindowsEdition::Win7,
                    StartMenuModel::Win7AeroTwoColumn {
                        search_placeholder,
                        right_column,
                        power_primary,
                        power_submenu,
                        ..
                    },
                ) => {
                    assert_eq!(search_placeholder, "Search programs and files");
                    assert!(right_column.iter().any(|i| i.id == MenuCommandId::StartGames));
                    assert_eq!(power_primary.id, MenuCommandId::PowerShutDown);
                    assert!(power_submenu.iter().any(|i| i.id == MenuCommandId::PowerSwitchUser));
                    assert!(power_submenu.iter().any(|i| i.id == MenuCommandId::PowerSleep));
                }
                (
                    WindowsEdition::Win81,
                    StartMenuModel::Win81StartScreen {
                        tile_groups,
                        all_apps,
                        power_actions,
                        ..
                    },
                ) => {
                    assert!(!tile_groups.is_empty());
                    assert!(!all_apps.is_empty());
                    assert_eq!(power_actions.len(), 3);
                }
                (
                    WindowsEdition::Win10,
                    StartMenuModel::Win10StartMenu {
                        hamburger_rail,
                        alphabetical_apps,
                        tile_groups,
                        ..
                    },
                ) => {
                    assert!(hamburger_rail
                        .iter()
                        .any(|i| i.id == MenuCommandId::StartHamburgerToggle));
                    assert!(!alphabetical_apps.is_empty());
                    assert_eq!(tile_groups.len(), 2);
                }
                (
                    WindowsEdition::Win11,
                    StartMenuModel::Win11CenteredStart {
                        pinned_apps,
                        recommended_files,
                        all_apps_button,
                        power_submenu,
                        ..
                    },
                ) => {
                    assert!(pinned_apps.len() >= 12);
                    assert!(!recommended_files.is_empty());
                    assert_eq!(all_apps_button.id, MenuCommandId::StartAllApps);
                    assert_eq!(power_submenu.len(), 3);
                }
                (ed, other) => panic!("unexpected StartMenuModel for {:?}: {:?}", ed, other),
            }
        }
    }

    #[test]
    fn dispatcher_and_accelerators_work_end_to_end() {
        let mut ctx = MenuStateContext::for_edition(WindowsEdition::Win11);
        ctx.selected_count = 2;

        // Accelerator resolution.
        assert_eq!(
            resolve_accelerator(WindowsEdition::Win11, true, false, false, "x"),
            Some(MenuCommandId::Cut)
        );
        assert_eq!(
            resolve_accelerator(WindowsEdition::Win11, false, true, false, "F10"),
            Some(MenuCommandId::ShowMoreOptions)
        );
        assert_eq!(
            resolve_accelerator(WindowsEdition::WinXp, false, false, true, "Enter"),
            Some(MenuCommandId::Properties)
        );
        assert_eq!(
            resolve_accelerator(WindowsEdition::Win7, false, false, false, "Backspace"),
            Some(MenuCommandId::GoUp)
        );

        // Execute Cut -> clipboard updated.
        let r_cut = execute_menu_command(&mut ctx, MenuCommandId::Cut);
        assert!(r_cut.handled);
        assert_eq!(r_cut.action, MenuAction::ClipboardOp(ClipboardOp::Cut));
        assert!(ctx.has_clipboard_files);
        assert!(ctx.clipboard_is_cut);

        // Execute View mode & toggles.
        let r_view = execute_menu_command(&mut ctx, MenuCommandId::ViewExtraLargeIcons);
        assert_eq!(r_view.action, MenuAction::StateUpdated);
        assert_eq!(ctx.view_mode, ExplorerViewMode::ExtraLargeIcons);

        execute_menu_command(&mut ctx, MenuCommandId::ToggleCompactView);
        assert!(ctx.compact_view);

        execute_menu_command(&mut ctx, MenuCommandId::ToggleFileExtensions);
        assert!(ctx.show_file_extensions);

        execute_menu_command(&mut ctx, MenuCommandId::ToggleHiddenItems);
        assert!(ctx.show_hidden_items);

        // Execute Win11 Show more options.
        let r_more = execute_menu_command(&mut ctx, MenuCommandId::ShowMoreOptions);
        assert_eq!(r_more.action, MenuAction::ShowClassicContextMenu);

        // Execute SelectAll / SelectNone / InvertSelection.
        execute_menu_command(&mut ctx, MenuCommandId::SelectAll);
        assert_eq!(ctx.selected_count, ctx.total_item_count);
        execute_menu_command(&mut ctx, MenuCommandId::InvertSelection);
        assert_eq!(ctx.selected_count, 0);

        // Execute EmptyRecycleBin.
        let r_rb = execute_menu_command(&mut ctx, MenuCommandId::EmptyRecycleBin);
        assert_eq!(r_rb.action, MenuAction::FileOp(FileOp::EmptyRecycleBin));
        assert!(ctx.recycle_bin_empty);
    }
}
