//! Cross-edition Explorer (`explorer.exe` / `WINFILE.EXE`) behavioral parity
//! and era-fidelity test suite across all 10 Windows editions:
//! Win11, Win10, Win8.1, Win7, Vista, WinXP, Win2K, Win98, Win95, and Win3.1.

#![forbid(unsafe_code)]

use super::{win10, win11, win2k, win31, win7, win81, win95, win98, winvista, winxp};

fn contains_fake_drive_d(text: &str) -> bool {
    let upper = text.to_ascii_uppercase();
    upper.contains("(D:)")
        || upper.contains("[D:]")
        || upper.contains("D:\\")
        || upper == "D:"
}

#[test]
fn all_ten_explorer_editions_have_zero_fake_d_drive() {
    // 1. Windows 11
    {
        let mut app = win11::ExplorerWin11App::new();
        app.navigate("This PC");
        let items = app.visible_items();
        assert!(items.iter().any(|i| i.name.contains("C:") || i.path.contains("C:")), "win11 must have C:");
        assert!(!items.iter().any(|i| contains_fake_drive_d(&i.name) || contains_fake_drive_d(&i.path)), "win11 must have zero fake D:");
    }

    // 2. Windows 10
    {
        let app = win10::Win10ExplorerState::new("This PC");
        let items = app.visible_items();
        assert!(items.iter().any(|i| i.name.contains("C:") || i.path.contains("C:")), "win10 must have C:");
        assert!(!items.iter().any(|i| contains_fake_drive_d(&i.name) || contains_fake_drive_d(&i.path)), "win10 must have zero fake D:");
    }

    // 3. Windows 8.1
    {
        let app = win81::Win81Explorer::new();
        let entries = app.visible_entries();
        assert!(entries.iter().any(|e| e.name.contains("C:") || e.path.contains("C:")), "win81 must have C:");
        assert!(!entries.iter().any(|e| contains_fake_drive_d(&e.name) || contains_fake_drive_d(&e.path)), "win81 must have zero fake D:");
    }

    // 4. Windows 7
    {
        let mut app = win7::ExplorerWin7::new();
        app.navigate_to("Computer");
        let items = app.items();
        assert!(items.iter().any(|i| i.name.contains("C:") || i.full_path.contains("C:")), "win7 must have C:");
        assert!(!items.iter().any(|i| contains_fake_drive_d(&i.name) || contains_fake_drive_d(&i.full_path)), "win7 must have zero fake D:");
    }

    // 5. Windows Vista
    {
        let app = winvista::ExplorerVistaState::new();
        let drives = app.drives();
        assert!(drives.iter().any(|d| d.letter == 'C' || d.display_name().contains("C:")), "vista must have C:");
        assert!(!drives.iter().any(|d| d.letter == 'D' || contains_fake_drive_d(&d.display_name())), "vista must have zero fake D:");
    }

    // 6. Windows XP
    {
        let app = winxp::WinXpExplorer::new();
        assert!(app.entries.iter().any(|e| e.name.contains("C:") || e.path.contains("C:")), "winxp must have C:");
        assert!(!app.entries.iter().any(|e| contains_fake_drive_d(&e.name) || contains_fake_drive_d(&e.path)), "winxp must have zero fake D:");
    }

    // 7. Windows 2000
    {
        let app = win2k::Win2kExplorer::new();
        assert!(app.entries.iter().any(|e| e.name.contains("C:") || e.full_path.contains("C:")), "win2k must have C:");
        assert!(!app.entries.iter().any(|e| contains_fake_drive_d(&e.name) || contains_fake_drive_d(&e.full_path)), "win2k must have zero fake D:");
    }

    // 8. Windows 98
    {
        let app = win98::ExplorerWin98Shell::new();
        let entries = app.entries();
        assert!(entries.iter().any(|e| e.name.contains("C:")), "win98 must have C:");
        assert!(!entries.iter().any(|e| contains_fake_drive_d(&e.name)), "win98 must have zero fake D:");
    }

    // 9. Windows 95
    {
        let app = win95::ExplorerWin95State::new();
        let items = app.items();
        let dropdown = app.drive_dropdown_entries();
        assert!(items.iter().any(|i| i.name.contains("C:") || i.path.contains("C:")), "win95 must have C:");
        assert!(!items.iter().any(|i| contains_fake_drive_d(&i.name) || contains_fake_drive_d(&i.path)), "win95 items must have zero fake D:");
        assert!(!dropdown.iter().any(|n| contains_fake_drive_d(&n.label) || contains_fake_drive_d(&n.path)), "win95 dropdown must have zero fake D:");
    }

    // 10. Windows 3.1 WINFILE.EXE
    {
        let app = win31::ExplorerWin31::new();
        let drives = app.drives();
        assert!(drives.iter().any(|d| d.letter == 'A'), "win31 must have A:");
        assert!(drives.iter().any(|d| d.letter == 'C'), "win31 must have C:");
        assert!(!drives.iter().any(|d| d.letter == 'D'), "win31 must have zero fake D:");
    }
}

#[test]
fn all_ten_explorer_editions_navigation_history_breadcrumbs_and_up() {
    // 1. Win11: navigate -> back -> forward -> up
    {
        let mut app = win11::ExplorerWin11App::new();
        assert!(app.navigate("C:\\"));
        assert!(app.navigate("C:\\Windows"));
        assert!(app.go_back());
        assert!(app.go_forward());
        assert!(app.go_up());
    }

    // 2. Win10: navigate -> back -> forward -> up + breadcrumbs
    {
        let mut app = win10::Win10ExplorerState::new("This PC");
        assert!(app.navigate_to("C:\\"));
        assert!(app.navigate_to("C:\\Windows"));
        assert!(!app.breadcrumbs().is_empty());
        assert!(app.can_go_back());
        assert!(app.go_back());
        assert!(app.can_go_forward());
        assert!(app.go_forward());
        assert!(app.can_go_up());
        assert!(app.go_up());
    }

    // 3. Win8.1: navigate -> back -> forward -> up + breadcrumbs
    {
        let mut app = win81::Win81Explorer::new();
        assert!(app.navigate("C:\\"));
        assert!(app.navigate("C:\\Windows"));
        assert!(!app.breadcrumbs().is_empty());
        assert!(app.can_go_back() && app.go_back());
        assert!(app.can_go_forward() && app.go_forward());
        assert!(app.can_go_up() && app.go_up());
    }

    // 4. Win7: navigate -> back -> forward -> up + breadcrumbs
    {
        let mut app = win7::ExplorerWin7::new();
        app.navigate_to("C:\\");
        app.navigate_to("C:\\Windows");
        assert!(!app.breadcrumbs().is_empty());
        assert!(app.can_go_back() && app.go_back());
        assert!(app.can_go_forward() && app.go_forward());
        assert!(app.go_up());
    }

    // 5. Vista: navigate -> back -> forward + breadcrumbs
    {
        let mut app = winvista::ExplorerVistaState::new();
        app.navigate_to("C:\\");
        app.navigate_to("C:\\Windows");
        assert!(!app.breadcrumbs().is_empty());
        assert!(app.can_go_back() && app.go_back());
        assert!(app.can_go_forward() && app.go_forward());
    }

    // 6. WinXP: navigate -> back -> forward -> up
    {
        let mut app = winxp::WinXpExplorer::new();
        app.navigate_to("C:\\");
        app.navigate_to("C:\\WINDOWS");
        assert!(app.can_go_back() && app.go_back());
        assert!(app.can_go_forward() && app.go_forward());
        assert!(app.go_up());
    }

    // 7. Win2K: navigate -> back -> forward -> up
    {
        let mut app = win2k::Win2kExplorer::new();
        assert!(app.navigate_to("C:\\"));
        assert!(app.navigate_to("C:\\WINNT"));
        assert!(app.can_go_back() && app.go_back());
        assert!(app.can_go_forward() && app.go_forward());
        assert!(app.can_go_up() && app.go_up());
    }

    // 8. Win98: navigate -> back -> forward -> up
    {
        let mut app = win98::ExplorerWin98Shell::new();
        app.navigate("C:\\");
        app.navigate("C:\\WINDOWS");
        assert!(app.can_go_back() && app.go_back());
        assert!(app.can_go_forward() && app.go_forward());
        assert!(app.can_go_up() && app.go_up());
    }

    // 9. Win95: navigate_to + navigate_up (historically NO Back/Forward buttons)
    {
        let mut app = win95::ExplorerWin95State::new();
        assert!(app.navigate_to("C:\\"));
        assert!(app.navigate_to("C:\\WINDOWS"));
        assert!(app.navigate_up());
    }

    // 10. Win3.1: select_drive + navigate_to_dir
    {
        let mut app = win31::ExplorerWin31::new();
        assert!(app.select_drive('C'));
        assert!(app.navigate_to_dir("C:\\WINDOWS"));
        assert!(!app.select_drive('D'), "win31 must reject fake D: drive");
    }
}

#[test]
fn all_ten_explorer_editions_column_sort_and_resize_clamping() {
    // 1. Win11
    {
        let mut app = win11::ExplorerWin11App::new();
        app.navigate("C:\\Windows");
        app.sort_by(win11::ExplorerWin11SortColumn::Size);
        app.sort_by(win11::ExplorerWin11SortColumn::Size);
        assert!(app.resize_column(win11::ExplorerWin11SortColumn::Name, 1));
    }

    // 2. Win10
    {
        let mut app = win10::Win10ExplorerState::new("C:\\Windows");
        app.click_column_header(win10::Win10SortColumn::Size);
        app.click_column_header(win10::Win10SortColumn::Size);
        assert!(app.drag_column_divider(0, -9999));
    }

    // 3. Win8.1
    {
        let mut app = win81::Win81Explorer::new();
        app.navigate("C:\\Windows");
        app.click_column_header(win81::Win81SortColumn::Size);
        app.click_column_header(win81::Win81SortColumn::Size);
        let clamped = app.resize_column(win81::Win81SortColumn::Name, 1).expect("clamped width");
        assert!(clamped >= 40, "win81 column resize must clamp to positive min width");
    }

    // 4. Win7
    {
        let mut app = win7::ExplorerWin7::new();
        app.navigate_to("C:\\Windows");
        app.sort_by_column(win7::Win7SortColumn::Size);
        let first_asc = app.sort_ascending();
        app.sort_by_column(win7::Win7SortColumn::Size);
        assert_ne!(app.sort_ascending(), first_asc, "win7 repeat sort must toggle order");
        app.resize_column(win7::Win7SortColumn::Name, 1);
        assert!(app.columns()[0].width_px >= 40, "win7 column resize must clamp");
    }

    // 5. Vista
    {
        let mut app = winvista::ExplorerVistaState::new();
        app.click_column_header(winvista::ExplorerVistaSortColumn::Size);
        let first_ord = app.sort_order();
        app.click_column_header(winvista::ExplorerVistaSortColumn::Size);
        assert_ne!(app.sort_order(), first_ord, "vista repeat sort must toggle order");
        let clamped = app.resize_column(winvista::ExplorerVistaSortColumn::Name, 1);
        assert!(clamped >= 40, "vista column resize must clamp");
    }

    // 6. WinXP
    {
        let mut app = winxp::WinXpExplorer::new();
        app.navigate_to("C:\\WINDOWS");
        app.sort_by_column(winxp::WinXpExplorerSortColumn::Size);
        app.sort_by_column(winxp::WinXpExplorerSortColumn::Size);
        let clamped = app.resize_column(0, 1);
        assert!(clamped >= 40, "winxp column resize must clamp");
    }

    // 7. Win2K
    {
        let mut app = win2k::Win2kExplorer::new();
        app.navigate_to("C:\\WINNT");
        app.sort_by(win2k::Win2kSortColumn::Size);
        app.sort_by(win2k::Win2kSortColumn::Size);
        assert!(app.resize_column(0, 1));
    }

    // 8. Win98
    {
        let mut app = win98::ExplorerWin98Shell::new();
        app.navigate("C:\\WINDOWS");
        app.sort_by(win98::ExplorerWin98SortColumn::Size);
        app.sort_by(win98::ExplorerWin98SortColumn::Size);
        let clamped = app.resize_column(win98::ExplorerWin98SortColumn::Name, 1);
        assert!(clamped >= 40, "win98 column resize must clamp");
    }

    // 9. Win95
    {
        let mut app = win95::ExplorerWin95State::new();
        app.navigate_to("C:\\WINDOWS");
        app.sort_by(win95::Win95ColumnId::Size);
        app.sort_by(win95::Win95ColumnId::Size);
        let clamped = app.resize_column(win95::Win95ColumnId::Name, 1);
        assert!(clamped >= 40, "win95 column resize must clamp");
    }

    // 10. Win3.1 WINFILE.EXE: 4 sort keys + splitter clamping
    {
        let mut app = win31::ExplorerWin31::new();
        app.set_sort_key(win31::Win31FileSortKey::Size);
        app.set_sort_key(win31::Win31FileSortKey::Date);
        app.set_sort_key(win31::Win31FileSortKey::Type);
        app.set_sort_key(win31::Win31FileSortKey::Name);
        let clamped = app.set_splitter_x(1, 640);
        assert!(clamped >= 60, "win31 splitter must clamp to positive min width");
    }
}

#[test]
fn all_ten_explorer_editions_era_exclusive_features_and_anachronisms() {
    // Win11: Multi-tab create/switch/close + Mica Command Bar
    {
        let mut app = win11::ExplorerWin11App::new();
        let tab1 = app.new_tab(Some("This PC")).expect("win11 new tab");
        assert!(app.switch_tab(tab1));
        assert!(app.close_tab(tab1));
        assert!(win11::EXPLORER_WIN11_COMMAND_BAR_LABELS.contains(&"New"));
        app.set_view_mode(win11::ExplorerWin11ViewMode::Tiles);
    }

    // Win10: Fluent Ribbon collapse/expand + Preview/Details right pane
    {
        let mut app = win10::Win10ExplorerState::new("Quick Access");
        app.select_ribbon_tab(win10::Win10RibbonTab::View);
        let collapsed = app.toggle_ribbon_collapsed();
        assert_ne!(collapsed, app.toggle_ribbon_collapsed());
        assert_eq!(app.toggle_preview_pane(), win10::Win10RightPane::Preview);
        assert_eq!(app.toggle_details_pane(), win10::Win10RightPane::Details);
    }

    // Win8.1: Flat Metro Ribbon + This PC 6 special folders
    {
        let mut app = win81::Win81Explorer::new();
        app.select_ribbon_tab(win81::Win81RibbonTab::Share);
        app.toggle_ribbon_collapsed();
        let entries = app.visible_entries();
        assert!(entries.len() >= 7, "win81 This PC must have 6 special folders + Local Disk (C:)");
    }

    // Win7: Libraries + Aero Command Bar + bottom Details pane
    {
        let app = win7::ExplorerWin7::new();
        assert!(app.details_pane_visible());
        let cmds = app.command_bar_buttons();
        assert!(cmds.iter().any(|(_, label)| label.contains("Organize")));
        assert!(!app.library_folders(win7::Win7Library::Documents).is_empty());
    }

    // Vista: Favorite Links + dark-teal Command Bar (Organize, Views, Burn)
    {
        let mut app = winvista::ExplorerVistaState::new();
        assert!(!app.favorite_links().is_empty());
        let cmds = app.command_bar_buttons();
        assert!(cmds.iter().any(|b| b.id == winvista::ExplorerVistaCommandId::Organize));
        assert!(cmds.iter().any(|b| b.id == winvista::ExplorerVistaCommandId::Burn));
        let exp = app.folders_section_expanded();
        assert_ne!(app.toggle_folders_section(), exp);
    }

    // WinXP: Luna Common Tasks accordion + classic Menu bar
    {
        let mut app = winxp::WinXpExplorer::new();
        assert_eq!(app.menu_items()[0], "File");
        let toggled = app.toggle_task_card(winxp::WinXpTaskCard::FileAndFolderTasks);
        assert_ne!(toggled, app.toggle_task_card(winxp::WinXpTaskCard::FileAndFolderTasks));
    }

    // Win2K: WebView + Folders/Search/History left bar toggles
    {
        let mut app = win2k::Win2kExplorer::new();
        app.toggle_left_bar(win2k::Win2kLeftBarMode::History);
        app.toggle_left_bar(win2k::Win2kLeftBarMode::WebView);
    }

    // Win98: Active Desktop WebView + Links bar + sunken status bar
    {
        let mut app = win98::ExplorerWin98Shell::new();
        app.set_webview_as_web_page(true);
        app.set_show_links_bar(true);
        assert!(!app.menu_bar_items().is_empty());
        let _ = app.status_bar();
    }

    // Win95: Classic menu bar + drive dropdown + NO WebView/Ribbon/Tabs
    {
        let app = win95::ExplorerWin95State::new();
        assert_eq!(app.menu_bar_labels(), &["File", "Edit", "View", "Tools", "Help"]);
        assert!(!app.drive_dropdown_entries().is_empty());
        let _ = app.status_bar();
    }

    // Win3.1: WINFILE.EXE 7-item menu bar + DOS 8.3 uppercase filenames
    {
        let app = win31::ExplorerWin31::new();
        assert_eq!(
            app.menu_bar_items(),
            &["File", "Disk", "Tree", "View", "Options", "Window", "Help"]
        );
        let entries = app.visible_entries();
        assert!(!entries.is_empty(), "win31 C:\\WINDOWS must list DOS 8.3 files");
        for e in &entries {
            assert!(
                win31::is_valid_dos_8_3_name(&e.name),
                "win31 filename '{}' must be valid DOS 8.3 uppercase",
                e.name
            );
        }
    }
}
