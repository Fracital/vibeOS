//! Zero-dependency, `#![forbid(unsafe_code)]` 1:1 Rust implementation of
//! authentic Windows Explorer Shell Pages, Special Folders, Navigation Tree,
//! Address/Breadcrumb Bar, View Modes, Control Panel, and Window State Machine
//! across all Windows editions (`Win95` through `Win11`).
//!
//! Submodules:
//! - [`types`]: `WindowsEdition`, `ExplorerPageKind`, `ViewMode`, `SortColumn`,
//!   `GroupBy`, `DriveInfo`, `ExplorerItem`, `ColumnSpec`, and Windows path/size
//!   formatters.
//! - [`control_panel`]: Edition-authentic Control Panel Category View (XP 10
//!   categories; Vista/7/8.1/10/11 8 categories) and Classic Large/Small Icons
//!   applets.
//! - [`vfs_shell`]: In-memory Windows VFS, drives, Recycle Bin lifecycle,
//!   Quick Access / Home pinned and recent items, Libraries, and Network nodes.
//! - [`pages`]: Exact page builders (`My Computer`/`Computer`/`This PC`,
//!   `Quick access`/`Home`, `Gallery`, `Libraries`, `Recycle Bin`,
//!   `Control Panel`, `Network`, User Profile folders, Filesystem browser,
//!   Search Results), sorting, and grouping.
//! - [`navigation`]: Segmented Breadcrumb Address Bar with sibling dropdowns,
//!   raw path parsing, edition-authentic Navigation Tree Pane, and Windows XP
//!   blue Common Tasks left pane.
//! - [`window`]: Full interactive `ExplorerWindowState` machine (Back/Forward/Up
//!   history, multi-selection, inline `F2` rename, New Folder, Cut/Copy/Paste,
//!   Delete / Shift+Del, Undo/Redo, Details/Preview panes, exact Statusbar).

#![forbid(unsafe_code)]

pub mod control_panel;
pub mod navigation;
pub mod pages;
pub mod types;
pub mod vfs_shell;
pub mod window;

pub use control_panel::*;
pub use navigation::*;
pub use pages::*;
pub use types::*;
pub use vfs_shell::*;
pub use window::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computer_page_matches_exact_edition_labels_groups_and_drives() {
        // Win95 / Win98 / ME / NT4 / 2000: My Computer, floppy A:, Local Disk C:, CD Drive D:
        for ed in [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
        ] {
            let win = ExplorerWindowState::new_at(ed, ExplorerPageKind::Computer);
            let data = win.current_page_data();
            assert_eq!(data.title, "My Computer");
            assert!(data.groups.is_empty(), "{} should be ungrouped", ed);
            let names: Vec<&str> = data.flat_items.iter().map(|i| i.name.as_str()).collect();
            assert!(names.contains(&"3 1/2 Floppy (A:)"));
            assert!(names.contains(&"Local Disk (C:)"));
            assert!(names.contains(&"CD Drive (D:)"));
            assert!(names.contains(&"Control Panel"));
        }

        // Win95 uses FAT32, WinNT4/2000/XP use NTFS
        let w95 = ExplorerWindowState::new_at(WindowsEdition::Win95, ExplorerPageKind::Computer);
        assert_eq!(w95.model.drive_by_letter('C').unwrap().filesystem, "FAT32");
        let wxp = ExplorerWindowState::new_at(WindowsEdition::WinXp, ExplorerPageKind::Computer);
        assert_eq!(wxp.model.drive_by_letter('C').unwrap().filesystem, "NTFS");

        // Windows XP exact 3 groups
        let xp_data = wxp.current_page_data();
        assert_eq!(xp_data.title, "My Computer");
        let xp_groups: Vec<&str> = xp_data.groups.iter().map(|g| g.title.as_str()).collect();
        assert_eq!(
            xp_groups,
            vec![
                "Files Stored on This Computer",
                "Hard Disk Drives",
                "Devices with Removable Storage",
            ]
        );
        // Exact Details columns for My Computer
        let col_labels: Vec<&str> = xp_data.columns.iter().map(|c| c.label).collect();
        assert_eq!(
            col_labels,
            vec!["Name", "Type", "Total Size", "Free Space", "Comments"]
        );

        // Windows 7: Computer, 2 groups, capacity bars including >90% red threshold on D:
        let w7 = ExplorerWindowState::new_at(WindowsEdition::Win7, ExplorerPageKind::Computer);
        let w7_data = w7.current_page_data();
        assert_eq!(w7_data.title, "Computer");
        let w7_groups: Vec<&str> = w7_data.groups.iter().map(|g| g.title.as_str()).collect();
        assert_eq!(
            w7_groups,
            vec!["Hard Disk Drives", "Devices with Removable Storage"]
        );
        let c_drive = w7.model.drive_by_letter('C').unwrap();
        let d_drive = w7.model.drive_by_letter('D').unwrap();
        assert!(!c_drive.is_low_space());
        assert_eq!(c_drive.bar_color(), UsageBarColor::Blue);
        assert!(d_drive.is_low_space());
        assert_eq!(d_drive.bar_color(), UsageBarColor::Red);
        assert!(d_drive.usage_ratio() > 0.90);

        // Windows 10 / 11: This PC, Folders (6 user folders) + Devices and drives
        for ed in [WindowsEdition::Win81, WindowsEdition::Win10, WindowsEdition::Win11] {
            let w = ExplorerWindowState::new_at(ed, ExplorerPageKind::Computer);
            let data = w.current_page_data();
            assert_eq!(data.title, "This PC");
            let grp_titles: Vec<&str> = data.groups.iter().map(|g| g.title.as_str()).collect();
            assert_eq!(grp_titles, vec!["Folders", "Devices and drives"]);
            let folder_names: Vec<&str> = data.groups[0]
                .items
                .iter()
                .map(|i| i.name.as_str())
                .collect();
            for expected in ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Videos"] {
                assert!(folder_names.contains(&expected));
            }
        }
    }

    #[test]
    fn quick_access_home_gallery_and_libraries_match_editions() {
        // Win10 starts on Quick access
        let w10 = ExplorerWindowState::new(WindowsEdition::Win10);
        assert_eq!(w10.current_page, ExplorerPageKind::QuickAccess);
        let d10 = w10.current_page_data();
        assert_eq!(d10.title, "Quick access");
        let g10: Vec<&str> = d10.groups.iter().map(|g| g.title.as_str()).collect();
        assert_eq!(g10, vec!["Frequent folders", "Recent files"]);
        assert!(d10.groups[0].items.iter().all(|i| i.is_pinned));
        assert!(!d10.groups[1].items.is_empty());

        // Win11 starts on Home and supports Gallery
        let mut w11 = ExplorerWindowState::new(WindowsEdition::Win11);
        assert_eq!(w11.window_title(), "Home");
        let d11 = w11.current_page_data();
        let g11: Vec<&str> = d11.groups.iter().map(|g| g.title.as_str()).collect();
        assert_eq!(g11, vec!["Quick access", "Recent"]);

        assert!(w11.navigate_to(ExplorerPageKind::Gallery));
        let gal = w11.current_page_data();
        assert_eq!(gal.title, "Gallery");
        assert!(gal.flat_items.iter().any(|i| i.name == "Bliss.jpg"));

        // Win7 starts on Libraries with Documents, Music, Pictures, Videos
        let mut w7 = ExplorerWindowState::new(WindowsEdition::Win7);
        assert_eq!(w7.current_page, ExplorerPageKind::Libraries);
        let lib_data = w7.current_page_data();
        let lib_names: Vec<&str> = lib_data.flat_items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(lib_names, vec!["Documents", "Music", "Pictures", "Videos"]);
        assert!(w7.navigate_to(ExplorerPageKind::Library(LibraryKind::Documents)));
        let docs_lib = w7.current_page_data();
        assert!(docs_lib.flat_items.iter().any(|i| i.name == "Readme.txt"));
    }

    #[test]
    fn control_panel_category_and_classic_views_across_editions() {
        // XP defaults to Category view with 10 exact categories
        let mut wxp = ExplorerWindowState::new_at(WindowsEdition::WinXp, ExplorerPageKind::ControlPanel);
        assert_eq!(wxp.control_panel_view, ControlPanelViewMode::Category);
        let xp_cats = wxp.current_page_data();
        assert_eq!(xp_cats.flat_items.len(), 10);
        let xp_cat_names: Vec<&str> = xp_cats.flat_items.iter().map(|i| i.name.as_str()).collect();
        assert!(xp_cat_names.contains(&"Appearance and Themes"));
        assert!(xp_cat_names.contains(&"Network and Internet Connections"));
        assert!(xp_cat_names.contains(&"Add or Remove Programs"));
        assert!(xp_cat_names.contains(&"Sounds, Speech, and Audio Devices"));
        assert!(xp_cat_names.contains(&"Performance and Maintenance"));
        assert!(xp_cat_names.contains(&"Printers and Other Hardware"));
        assert!(xp_cat_names.contains(&"User Accounts"));
        assert!(xp_cat_names.contains(&"Date, Time, Language, and Regional Options"));
        assert!(xp_cat_names.contains(&"Accessibility Options"));
        assert!(xp_cat_names.contains(&"Security Center"));

        // Switch XP to Classic Large Icons view
        wxp.set_control_panel_view(ControlPanelViewMode::LargeIcons);
        let xp_classic = wxp.current_page_data();
        let xp_app_names: Vec<&str> = xp_classic.flat_items.iter().map(|i| i.name.as_str()).collect();
        assert!(xp_app_names.contains(&"Add or Remove Programs"));
        assert!(xp_app_names.contains(&"Sounds and Audio Devices"));
        assert!(xp_app_names.contains(&"Taskbar and Start Menu"));
        assert!(xp_app_names.contains(&"Windows Firewall"));

        // Win7/10/11 have 8 exact categories and Programs and Features in Classic view
        let mut w10 = ExplorerWindowState::new_at(WindowsEdition::Win10, ExplorerPageKind::ControlPanel);
        let w10_cats = w10.current_page_data();
        assert_eq!(w10_cats.flat_items.len(), 8);
        let w10_names: Vec<&str> = w10_cats.flat_items.iter().map(|i| i.name.as_str()).collect();
        assert!(w10_names.contains(&"System and Security"));
        assert!(w10_names.contains(&"Network and Internet"));
        assert!(w10_names.contains(&"Hardware and Sound"));
        assert!(w10_names.contains(&"Programs"));
        assert!(w10_names.contains(&"User Accounts"));
        assert!(w10_names.contains(&"Appearance and Personalization"));
        assert!(w10_names.contains(&"Clock and Region"));
        assert!(w10_names.contains(&"Ease of Access"));

        // Open a category page and verify applets
        assert!(w10.navigate_to(ExplorerPageKind::ControlPanelCategory(
            ControlPanelCategoryId::SystemAndSecurity
        )));
        let sys_sec = w10.current_page_data();
        assert!(sys_sec.flat_items.iter().any(|i| i.name == "System"));
        assert!(sys_sec
            .flat_items
            .iter()
            .any(|i| i.name == "Windows Defender Firewall"));

        // Win98 defaults to Classic Large Icons view
        let w98 = ExplorerWindowState::new_at(WindowsEdition::Win98, ExplorerPageKind::ControlPanel);
        assert_eq!(w98.control_panel_view, ControlPanelViewMode::LargeIcons);
        let w98_data = w98.current_page_data();
        assert!(w98_data.flat_items.iter().any(|i| i.name == "Display"));
        assert!(w98_data.flat_items.iter().any(|i| i.name == "Device Manager"));
    }

    #[test]
    fn recycle_bin_lifecycle_columns_restore_and_empty() {
        let mut win = ExplorerWindowState::new_at(
            WindowsEdition::Win10,
            ExplorerPageKind::UserProfile(UserFolderKind::Documents),
        );

        // Initial seeded Recycle Bin has 1 item -> full icon
        assert!(!win.model.is_recycle_bin_empty());
        assert_eq!(win.model.recycle_bin_icon(), IconKind::RecycleBinFull);

        // Delete Notes.txt to Recycle Bin (non-permanent)
        let notes_id = format!(
            "fs:{}\\notes.txt",
            UserFolderKind::Documents
                .fs_path(WindowsEdition::Win10)
                .to_ascii_lowercase()
        );
        win.select_single(&notes_id);
        assert_eq!(win.delete_selected(false), 1);
        assert!(win
            .model
            .get_entry(&format!(
                "{}\\Notes.txt",
                UserFolderKind::Documents.fs_path(WindowsEdition::Win10)
            ))
            .is_none());

        // Navigate to Recycle Bin and verify exact columns
        assert!(win.navigate_to(ExplorerPageKind::RecycleBin));
        let rb = win.current_page_data();
        let rb_cols: Vec<&str> = rb.columns.iter().map(|c| c.label).collect();
        assert_eq!(
            rb_cols,
            vec!["Name", "Original Location", "Date Deleted", "Size", "Item type"]
        );
        assert_eq!(rb.flat_items.len(), 2);

        // Restore Notes.txt specifically
        let notes_rb_id = rb
            .flat_items
            .iter()
            .find(|i| i.name == "Notes.txt")
            .unwrap()
            .id
            .clone();
        assert!(win.restore_item(&notes_rb_id).is_some());
        assert!(win
            .model
            .get_entry(&format!(
                "{}\\Notes.txt",
                UserFolderKind::Documents.fs_path(WindowsEdition::Win10)
            ))
            .is_some());
        assert_eq!(win.model.recycle_bin.len(), 1);

        // Restore all remaining items
        let restored = win.restore_all();
        assert_eq!(restored.len(), 1);
        assert!(win.model.is_recycle_bin_empty());
        assert_eq!(win.model.recycle_bin_icon(), IconKind::RecycleBinEmpty);

        // Delete again then empty_recycle_bin
        assert!(win.navigate_to(ExplorerPageKind::UserProfile(UserFolderKind::Documents)));
        win.select_single(&notes_id);
        assert_eq!(win.delete_selected(false), 1);
        assert_eq!(win.empty_recycle_bin(), 1);
        assert!(win.model.is_recycle_bin_empty());
    }

    #[test]
    fn navigation_history_back_forward_up_and_breadcrumbs() {
        let mut win = ExplorerWindowState::new_at(WindowsEdition::Win10, ExplorerPageKind::Computer);
        assert!(!win.can_back());
        assert!(!win.can_forward());
        assert!(win.can_up()); // Computer -> Desktop

        assert!(win.navigate_address("C:\\Windows\\System32"));
        assert_eq!(
            win.current_page,
            ExplorerPageKind::Filesystem("C:\\Windows\\System32".to_string())
        );
        assert!(win.can_back());
        assert!(!win.can_forward());

        // Check exact breadcrumb chain: Desktop > This PC > Local Disk (C:) > Windows > System32
        let labels: Vec<&str> = win.breadcrumbs().iter().map(|s| s.label.as_str()).collect();
        assert_eq!(
            labels,
            vec!["Desktop", "This PC", "Local Disk (C:)", "Windows", "System32"]
        );
        assert_eq!(win.address_bar.raw_path, "C:\\Windows\\System32");
        assert_eq!(win.address_bar.search_placeholder, "Search System32");

        // Segment sibling dropdowns work (e.g. Local Disk (C:) has Windows, Program Files, Users)
        assert!(win.open_breadcrumb_dropdown(2));
        assert_eq!(win.address_bar.open_dropdown_index, Some(2));
        let c_siblings: Vec<&str> = win.breadcrumbs()[2]
            .siblings
            .iter()
            .map(|s| s.label.as_str())
            .collect();
        assert!(c_siblings.contains(&"Windows"));
        assert!(c_siblings.contains(&"Program Files"));
        assert!(c_siblings.contains(&"Users"));
        win.close_breadcrumb_dropdown();
        assert_eq!(win.address_bar.open_dropdown_index, None);

        // Go Up: System32 -> Windows -> C:\ -> This PC -> Desktop
        assert!(win.go_up());
        assert_eq!(
            win.current_page,
            ExplorerPageKind::Filesystem("C:\\Windows".to_string())
        );
        assert!(win.go_up());
        assert_eq!(
            win.current_page,
            ExplorerPageKind::Filesystem("C:\\".to_string())
        );
        assert!(win.go_up());
        assert_eq!(win.current_page, ExplorerPageKind::Computer);
        assert!(win.go_up());
        assert_eq!(win.current_page, ExplorerPageKind::Desktop);
        assert!(!win.can_up());

        // Back & Forward
        assert!(win.go_back());
        assert_eq!(win.current_page, ExplorerPageKind::Computer);
        assert!(win.can_forward());
        assert!(win.go_forward());
        assert_eq!(win.current_page, ExplorerPageKind::Desktop);

        // Navigating to a new page clears Forward stack
        assert!(win.go_back());
        assert!(win.can_forward());
        assert!(win.navigate_to(ExplorerPageKind::ControlPanel));
        assert!(!win.can_forward());

        // Raw address edit + Search box
        win.begin_address_edit();
        assert!(win.address_bar.edit_mode);
        win.set_address_edit_buffer("C:\\Windows");
        assert!(win.commit_address_edit());
        assert_eq!(
            win.current_page,
            ExplorerPageKind::Filesystem("C:\\Windows".to_string())
        );
        assert!(win.submit_search("cmd"));
        let results = win.current_page_data();
        assert!(results.flat_items.iter().any(|i| i.name == "cmd.exe"));
        assert!(win.clear_search());
        assert_eq!(
            win.current_page,
            ExplorerPageKind::Filesystem("C:\\Windows".to_string())
        );
    }

    #[test]
    fn navigation_tree_pane_matches_each_edition_and_xp_common_tasks() {
        // XP defaults to blue Common Tasks left pane, toggles to Folders tree
        let mut wxp = ExplorerWindowState::new_at(WindowsEdition::WinXp, ExplorerPageKind::Computer);
        match wxp.left_pane() {
            LeftPaneView::XpCommonTasks(sections) => {
                let titles: Vec<&str> = sections.iter().map(|s| s.title.as_str()).collect();
                assert_eq!(titles, vec!["System Tasks", "Other Places", "Details"]);
            }
            other => panic!("expected XP Common Tasks, got {:?}", other),
        }
        assert!(wxp.toggle_xp_folders_pane());
        match wxp.left_pane() {
            LeftPaneView::FoldersTree(nodes) => {
                assert!(nodes.iter().any(|n| n.label == "My Computer"));
                assert!(nodes.iter().any(|n| n.label == "My Documents"));
            }
            other => panic!("expected FoldersTree, got {:?}", other),
        }

        // Win7: Favorites, Libraries, Homegroup, Computer, Network
        let mut w7 = ExplorerWindowState::new(WindowsEdition::Win7);
        if let LeftPaneView::FoldersTree(nodes) = w7.left_pane() {
            let labels: Vec<&str> = nodes.iter().map(|n| n.label.as_str()).collect();
            for expected in ["Favorites", "Libraries", "Homegroup", "Computer", "Network"] {
                assert!(labels.contains(&expected), "missing {} in Win7 tree", expected);
            }
        } else {
            panic!("Win7 should use FoldersTree");
        }
        // Collapse Computer node and verify drive children hide
        assert!(!w7.toggle_tree_node("nav:computer"));
        if let LeftPaneView::FoldersTree(nodes) = w7.left_pane() {
            assert!(!nodes.iter().any(|n| n.label == "Local Disk (C:)"));
        }

        // Win10: Quick access, OneDrive, This PC, Network
        let w10 = ExplorerWindowState::new(WindowsEdition::Win10);
        if let LeftPaneView::FoldersTree(nodes) = w10.left_pane() {
            let labels: Vec<&str> = nodes.iter().map(|n| n.label.as_str()).collect();
            for expected in ["Quick access", "OneDrive", "This PC", "Network"] {
                assert!(labels.contains(&expected));
            }
        }

        // Win11: Home, Gallery, OneDrive - Personal, This PC, Network
        let w11 = ExplorerWindowState::new(WindowsEdition::Win11);
        if let LeftPaneView::FoldersTree(nodes) = w11.left_pane() {
            let labels: Vec<&str> = nodes.iter().map(|n| n.label.as_str()).collect();
            for expected in ["Home", "Gallery", "OneDrive - Personal", "This PC", "Network"] {
                assert!(labels.contains(&expected));
            }
        }
    }

    #[test]
    fn view_modes_sorting_grouping_selection_file_ops_undo_redo_and_statusbar() {
        let mut win = ExplorerWindowState::new_at(
            WindowsEdition::Win10,
            ExplorerPageKind::UserProfile(UserFolderKind::Documents),
        );

        // Verify all 8 view modes
        assert_eq!(ViewMode::all().len(), 8);
        for mode in ViewMode::all() {
            win.set_view_mode(*mode);
            assert_eq!(win.view_mode, *mode);
            assert!(mode.icon_px() >= 16);
        }

        // Sorting: folders first, then files by Size descending
        win.set_sort(SortColumn::Size, SortOrder::Descending);
        let data = win.current_page_data();
        assert!(data.flat_items[0].is_folder);
        assert_eq!(data.flat_items[0].name, "Projects");
        assert_eq!(data.flat_items[1].name, "Budget.xlsx"); // 48,128 bytes
        assert_eq!(data.flat_items[2].name, "Readme.txt"); // 25,088 bytes = 24.5 KB
        assert_eq!(data.flat_items[3].name, "Notes.txt"); // 4,096 bytes

        // Grouping by Type
        win.set_group_by(GroupBy::Type);
        let grouped = win.current_page_data();
        assert!(grouped.groups.iter().any(|g| g.title == "Text Document"));
        assert!(grouped.groups.iter().any(|g| g.title == "File folder"));
        win.set_group_by(GroupBy::Default);

        // Multi-selection: single, Ctrl-toggle, Shift-range, Select All, Invert
        let ids: Vec<String> = data.flat_items.iter().map(|i| i.id.clone()).collect();
        win.select_single(&ids[2]); // Readme.txt (25,088 bytes = 24.5 KB)
        assert_eq!(win.statusbar_text(), "4 items  |  1 item selected  24.5 KB");

        // Details & Preview panes for Readme.txt
        let details = win.details_pane();
        assert_eq!(details.title, "Readme.txt");
        let preview = win.preview_pane();
        assert!(preview.has_preview);
        assert!(preview
            .preview_text
            .unwrap()
            .contains("Welcome to Windows Explorer"));

        // Ctrl-toggle add Notes.txt
        win.toggle_select(&ids[3]);
        assert_eq!(win.selected_ids.len(), 2);
        // Shift-range from anchor to Budget.xlsx
        win.select_range(&ids[1]);
        assert_eq!(win.selected_ids.len(), 3);
        // Select All & Invert
        win.select_all();
        assert_eq!(win.selected_ids.len(), 4);
        win.invert_selection();
        assert!(win.selected_ids.is_empty());
        assert_eq!(win.statusbar_text(), "4 items");

        // New Folder + Inline Rename (F2) + Undo/Redo
        let created = win.create_new_folder(None).unwrap();
        assert!(created.ends_with("New folder"));
        assert!(win.begin_rename());
        win.update_rename_buffer("Reports");
        let renamed = win.commit_rename().unwrap();
        assert!(renamed.ends_with("Reports"));
        assert!(win.can_undo());
        assert!(win.undo()); // Reverts rename Reports -> New folder
        assert!(win.model.dir_exists(&created));
        assert!(win.can_redo());
        assert!(win.redo()); // Redoes rename -> Reports
        assert!(win.model.dir_exists(&renamed));

        // Copy & Paste in same directory produces "Readme - Copy.txt"
        win.select_single(&ids[2]);
        assert_eq!(win.copy_selected(), 1);
        let pasted = win.paste();
        assert_eq!(pasted.len(), 1);
        assert!(pasted[0].ends_with("Readme - Copy.txt"));

        // Cut & Paste into Reports folder
        win.select_single(&format!("fs:{}", pasted[0].to_ascii_lowercase()));
        assert_eq!(win.cut_selected(), 1);
        assert!(win.navigate_to(ExplorerPageKind::Filesystem(renamed.clone())));
        let moved = win.paste();
        assert_eq!(moved.len(), 1);
        assert!(moved[0].contains("Reports\\Readme - Copy.txt"));

        // Permanent delete (Shift+Del) does not add to Recycle Bin
        let rb_before = win.model.recycle_bin.len();
        assert_eq!(win.delete_selected(true), 1);
        assert_eq!(win.model.recycle_bin.len(), rb_before);
    }

    #[test]
    fn every_edition_initializes_and_renders_core_shell_pages_cleanly() {
        for edition in WindowsEdition::all() {
            let mut win = ExplorerWindowState::new(*edition);
            for page in [
                ExplorerPageKind::Desktop,
                ExplorerPageKind::Computer,
                ExplorerPageKind::RecycleBin,
                ExplorerPageKind::ControlPanel,
                ExplorerPageKind::Network,
                ExplorerPageKind::UserProfile(UserFolderKind::Documents),
                ExplorerPageKind::Filesystem("C:\\".to_string()),
                ExplorerPageKind::Filesystem("C:\\Windows\\System32".to_string()),
            ] {
                win.navigate_to(page);
                let data = win.current_page_data();
                assert!(!data.title.is_empty());
                assert!(!data.columns.is_empty());
                assert!(!win.breadcrumbs().is_empty());
                assert!(!win.statusbar_text().is_empty());
            }
        }
    }
}
