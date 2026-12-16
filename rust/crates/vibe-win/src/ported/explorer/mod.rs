//! 1:1 port of Microsoft NT 5.1 `explorer.exe` (`Shell_TrayWnd`, Start Menu,
//! `TrayNotifyWnd`, `TrayClockWClass`, and `CabinetWClass` `CShellBrowser`).

#![forbid(unsafe_code)]

pub mod browser;
pub mod rc;
pub mod sfthost;
pub mod shell_wndprocs;
pub mod start_panes;
pub mod tray;
pub mod tray_subclasses;
pub mod trayprop;
pub mod window_chrome;

pub use sfthost::SFTBarHost;
pub use window_chrome::{
    apply_explorer_hit, explorer_entries_for_path, explorer_hit_zones, explorer_icon_kind_for_item,
    explorer_icon_kind_for_nav, explorer_sibling_folders, explorer_tree_children, hit_col_divider,
    hit_test_explorer, is_explorer_items_sorted, is_recycle_bin_path, normalize_explorer_path,
    parent_explorer_path, render_explorer_window_interactive_rgba32, render_explorer_window_rgba32,
    render_explorer_window_sorted_rgba32, render_explorer_window_with_icons_rgba32,
    sort_explorer_items, ExplorerEra, ExplorerHitZone, ExplorerHitZones, ExplorerIconKind,
    ExplorerIconProvider, ExplorerInlineRename, ExplorerItem, ExplorerKeyAction, ExplorerNavState,
    ExplorerRect, ExplorerViewMode, ExplorerViewModel, NavTreeNode, RecycledExplorerItem,
    EXPLORER_MIN_COL_WIDTH,
};
pub use start_panes::{
    accessible_subclass_proc, balloon_tip_subclass_proc, by_usage_on_wnd_proc,
    desktop_host_wnd_proc, pidl_button_on_menu_message, special_folder_list_on_wnd_proc,
    start_menu_host_on_win_event, user_pane_instance_wnd_proc, user_pane_s_wnd_proc,
    AccessibleSubclassState, BalloonTipState, ByUsageListState, CLogoffPane, CMorePrograms,
    LogoffPaneAction, PidlButtonState, SpecialFolderListState, StartFrame, StartMenuHostState,
};
pub use tray_subclasses::{
    band_site_handle_message, filter_capture_subclass_proc, rogue_program_file_dlg_proc,
    run_dlg_static_subclass_wnd_proc, start_button_subclass_instance,
    start_button_subclass_wnd_proc, task_band_on_win_event, tray_notify_chevron_subclass_proc,
    tray_notify_toolbar_wnd_proc, tray_propagate_message, CTrayBandSite, RogueProgramFileState,
    RunDlgStaticState, StartButtonSubclassState, TaskBandEventState, TrayNotifySubclassState,
};
pub use trayprop::{
    advanced_opt_dlg_proc, notifications_combobox_subclass_proc,
    notifications_listview_subclass_proc, AdvancedOptState, CustomizeStartMenuState,
    NotificationsDlgState, TaskBarPropertySheetState,
};

pub use browser::{
    BrowserAction, CShellBrowser, FolderViewMode, RenderedFolderItem, ShellFolderKind,
    ShellFolderRow, parent_shell_path,
};
pub use rc::{
    CLASS_CABINET, CLASS_EXPLORE, CLASS_REBAR, CLASS_SHELL_TRAY_WND, CLASS_START_BUTTON,
    CLASS_TASK_SW, CLASS_TRAY_CLOCK, CLASS_TRAY_NOTIFY, ColumnAlign, ColumnDef,
    FILE_FOLDER_COLUMNS, MY_COMPUTER_COLUMNS, MenuItemDef, MenuItemKind,
};
pub use shell_wndprocs::{
    BalloonInfoTip, CClockCtl, CDesktopHost, CTaskBand, CTrayNotify, CUserPane,
    CenteredTaskbarLayout, ManagedTrayItem, NotifyIconData, PictureMargins,
    ShellExperienceHookEvent, ShellExperienceHost, ShellExperienceSurface,
    StartMenuExperienceHost, SuperbarAppSlot, SystemDateTime, TaskGroupSummary, TaskItem,
    TaskbarEra, TaskbarFrame, TaskbarIconSlotLayout, TaskbarProgressState, TrayNotifyFocus,
    clock_wnd_proc, desktop_host_dismiss, tray_notify_notify_icon, user_pane_wnd_proc,
};
pub use tray::{
    CTray, ClockState, StartMenuRestrictions, TaskbarButton, TaskbarEdge, TrayAction,
    TrayFocusTarget, TrayNotifyIcon, TrayRect, WindowArrangeMode,
};

#[cfg(test)]
mod tests {
    use super::rc::*;
    use super::*;

    #[test]
    fn rc_constants_match_nt51_headers() {
        assert_eq!(FCIDM_GLOBALFIRST, 0x8000);
        assert_eq!(FCIDM_BROWSERFIRST, 0xA000);
        assert_eq!(FCIDM_BROWSERLAST, 0xBF00);
        assert_eq!(FCIDM_FILECLOSE, 0xA021);
        assert_eq!(FCIDM_PREVIOUSFOLDER, 0xA022);
        assert_eq!(FCIDM_REFRESH, 0xA065);
        assert_eq!(FCIDM_NAVIGATEBACK, 0xA111);
        assert_eq!(FCIDM_NAVIGATEFORWARD, 0xA112);

        assert_eq!(IDM_FILERUN, 401);
        assert_eq!(IDM_LOGOFF, 402);
        assert_eq!(IDM_CASCADE, 403);
        assert_eq!(IDM_HORIZTILE, 404);
        assert_eq!(IDM_VERTTILE, 405);
        assert_eq!(IDM_TOGGLEDESKTOP, 407);
        assert_eq!(IDM_SETTIME, 408);
        assert_eq!(IDM_TRAYPROPERTIES, 413);
        assert_eq!(IDM_SHOWTASKMAN, 420);
        assert_eq!(IDM_LOCKTASKBAR, 424);
        assert_eq!(IDM_PROGRAMS, 504);
        assert_eq!(IDM_CONTROLS, 505);
        assert_eq!(IDM_EXITWIN, 506);
        assert_eq!(IDM_SETTINGS, 508);
        assert_eq!(IDM_PRINTERS, 510);
        assert_eq!(IDM_NETCONNECT, 557);
        assert_eq!(IDM_MU_DISCONNECT, 5000);
        assert_eq!(IDM_MU_SECURITY, 5001);

        assert_eq!(FVM_ICON, 1);
        assert_eq!(FVM_SMALLICON, 2);
        assert_eq!(FVM_LIST, 3);
        assert_eq!(FVM_DETAILS, 4);
        assert_eq!(FVM_THUMBNAIL, 5);
        assert_eq!(FVM_TILE, 6);
        assert_eq!(SFVIDM_VIEW_DETAILS - SFVIDM_VIEW_FIRST, FVM_DETAILS as u16);
    }

    #[test]
    fn explorer_menubar_has_all_six_top_level_menus() {
        let bar = explorer_menubar();
        let ids: Vec<u16> = bar.iter().map(MenuItemDef::id).collect();
        assert_eq!(
            ids,
            vec![
                FCIDM_MENU_FILE,
                FCIDM_MENU_EDIT,
                FCIDM_MENU_VIEW,
                FCIDM_MENU_FAVORITES,
                FCIDM_MENU_TOOLS,
                FCIDM_MENU_HELP,
            ]
        );
    }

    #[test]
    fn column_definitions_match_shell32_tables() {
        let fs_titles: Vec<&str> = FILE_FOLDER_COLUMNS.iter().map(|c| c.title).collect();
        assert_eq!(fs_titles, vec!["Name", "Size", "Type", "Date Modified"]);
        assert_eq!(FILE_FOLDER_COLUMNS[1].align, ColumnAlign::Right);

        let pc_titles: Vec<&str> = MY_COMPUTER_COLUMNS.iter().map(|c| c.title).collect();
        assert_eq!(pc_titles, vec!["Name", "Type", "Total Size", "Free Space"]);
        assert_eq!(MY_COMPUTER_COLUMNS[2].align, ColumnAlign::Right);
        assert_eq!(MY_COMPUTER_COLUMNS[3].align, ColumnAlign::Right);
    }

    #[test]
    fn tray_layout_and_wndproc_dispatch() {
        let mut tray = CTray::new(1024, 30, false);
        assert_eq!(tray.start_label, "start");
        assert_eq!(tray.start_rect.left, 0);
        assert_eq!(tray.start_rect.right, 98);
        assert!(tray.rebar_rect.left > tray.start_rect.right);
        assert_eq!(tray.rebar_rect.right, tray.notify_rect.left);
        assert_eq!(tray.notify_rect.right, 1024);
        assert_eq!(tray.clock_rect.right, 1024);

        // WMTRAY_QUERY_MENU and WMTRAY_QUERY_VIEW return exact handles.
        assert_eq!(
            tray.wnd_proc(WMTRAY_QUERY_MENU, 0, 0),
            tray.hmenu_start as isize
        );
        assert_eq!(
            tray.wnd_proc(WMTRAY_QUERY_VIEW, 0, 0),
            tray.hwnd_tasks as isize
        );

        // Double-clicking inside TrayNotifyWnd triggers timedate.cpl via IDM_SETTIME.
        let click_x = tray.clock_rect.left + 4;
        let click_y = 10;
        let lparam = ((click_y & 0xFFFF) << 16) | (click_x & 0xFFFF);
        tray.wnd_proc(WM_NCLBUTTONDBLCLK, 0, lparam as isize);
        assert_eq!(
            tray.last_action,
            Some(TrayAction::RunControlPanel("timedate.cpl"))
        );

        // WM_COMMAND dispatches real actions with zero fake redirects.
        tray.wnd_proc(WM_COMMAND, IDM_FILERUN as usize, 0);
        assert_eq!(tray.last_action, Some(TrayAction::ShowRunDialog));

        tray.wnd_proc(WM_COMMAND, IDM_SHOWTASKMAN as usize, 0);
        assert_eq!(tray.last_action, Some(TrayAction::RunTaskManager));

        tray.wnd_proc(WM_COMMAND, IDM_CONTROLS as usize, 0);
        assert_eq!(
            tray.last_action,
            Some(TrayAction::OpenSpecialFolder(CSIDL_CONTROLS))
        );

        tray.wnd_proc(WM_COMMAND, IDC_START as usize, 0);
        assert!(tray.start_menu_open);
        assert_eq!(tray.last_action, Some(TrayAction::StartMenuToggled(true)));

        tray.wnd_proc(WM_COMMAND, IDM_LOCKTASKBAR as usize, 0);
        assert!(!tray.locked);
        assert_eq!(tray.last_action, Some(TrayAction::TaskbarLockChanged(false)));
    }

    #[test]
    fn tray_context_menu_and_start_menu_builder_follow_nt51_logic() {
        let mut tray = CTray::new(800, 30, true);
        tray.add_task(100, "Notepad");

        // Without time: removes IDM_SETTIME, IDM_NOTIFYCUST, and leading separator.
        let ctx_no_time = tray.build_context_menu(false);
        assert!(!ctx_no_time.iter().any(|m| m.id() == IDM_SETTIME));
        assert!(!ctx_no_time.iter().any(|m| m.id() == IDM_NOTIFYCUST));
        assert!(ctx_no_time.iter().any(|m| m.id() == IDM_LOCKTASKBAR));

        // After Cascade, Undo item appears with "&Undo Cascade".
        assert_eq!(
            tray.command(IDM_CASCADE),
            Some(TrayAction::ArrangeWindows(WindowArrangeMode::Cascade))
        );
        let ctx_with_time = tray.build_context_menu(true);
        assert!(ctx_with_time.iter().any(|m| m.id() == IDM_SETTIME));
        let undo = ctx_with_time
            .iter()
            .find(|m| m.id() == IDM_UNDO)
            .expect("IDM_UNDO should be present");
        match &undo.kind {
            MenuItemKind::Command { text, .. } => assert_eq!(text, "&Undo Cascade"),
            other => panic!("unexpected menu kind: {:?}", other),
        }

        // Static Start Menu formats username and renames Shut Down under friendly UI.
        let sm = tray.build_static_start_menu(Some("vida"), true);
        let logoff = sm
            .iter()
            .find(|m| m.id() == IDM_LOGOFF)
            .expect("IDM_LOGOFF present");
        match &logoff.kind {
            MenuItemKind::Command { text, .. } => assert_eq!(text, "&Log Off vida..."),
            other => panic!("unexpected menu kind: {:?}", other),
        }
        let exit = sm
            .iter()
            .find(|m| m.id() == IDM_EXITWIN)
            .expect("IDM_EXITWIN present");
        match &exit.kind {
            MenuItemKind::Command { text, .. } => assert_eq!(text, "T&urn Off Computer..."),
            other => panic!("unexpected menu kind: {:?}", other),
        }
    }

    #[test]
    fn browser_navigation_history_and_up_one_level() {
        let mut browser = CShellBrowser::new(0x100, "My Computer");
        assert_eq!(browser.window_class, CLASS_CABINET);
        assert_eq!(browser.folder_kind, ShellFolderKind::MyComputer);
        assert!(!browser.can_go_back());
        assert!(!browser.can_go_forward());

        browser.navigate("C:\\");
        browser.navigate("C:\\Windows\\System32");
        assert!(browser.can_go_back());
        assert!(!browser.can_go_forward());

        assert_eq!(
            browser.command(FCIDM_NAVIGATEBACK),
            Some(BrowserAction::Navigated("C:\\".to_string()))
        );
        assert!(browser.can_go_forward());

        assert_eq!(
            browser.command(FCIDM_NAVIGATEFORWARD),
            Some(BrowserAction::Navigated("C:\\Windows\\System32".to_string()))
        );

        assert_eq!(
            browser.command(FCIDM_PREVIOUSFOLDER),
            Some(BrowserAction::Navigated("C:\\Windows".to_string()))
        );
        assert_eq!(
            browser.command(FCIDM_PREVIOUSFOLDER),
            Some(BrowserAction::Navigated("C:\\".to_string()))
        );
        assert_eq!(
            browser.command(FCIDM_PREVIOUSFOLDER),
            Some(BrowserAction::Navigated("My Computer".to_string()))
        );
        assert_eq!(browser.folder_kind, ShellFolderKind::MyComputer);
        assert_eq!(
            browser.command(FCIDM_PREVIOUSFOLDER),
            Some(BrowserAction::Navigated("Desktop".to_string()))
        );
        assert!(!browser.can_go_up());
    }

    #[test]
    fn browser_view_modes_keep_metadata_out_of_item_names() {
        let mut browser = CShellBrowser::new(0x200, "C:\\Windows");
        browser.set_rows(vec![
            ShellFolderRow::folder("System32", "12/14/2026 3:00 AM", "folder"),
            ShellFolderRow::file(
                "notepad.exe",
                "69 KB",
                "Application",
                "08/04/2004 12:00 PM",
                "exe",
            ),
        ]);

        // Icon, Small Icons, List, and Thumbnails views ONLY expose `name`.
        for cmd in [
            SFVIDM_VIEW_ICON,
            SFVIDM_VIEW_SMALLICON,
            SFVIDM_VIEW_LIST,
            SFVIDM_VIEW_THUMBNAIL,
        ] {
            browser.command(cmd);
            let projected = browser.projected_items();
            assert_eq!(
                projected[1],
                RenderedFolderItem::LabelOnly {
                    name: "notepad.exe",
                    icon_key: "exe",
                }
            );
        }

        // Details view maps 4 distinct columns: Name | Size | Type | Date Modified.
        browser.command(SFVIDM_VIEW_DETAILS);
        let details = browser.projected_items();
        assert_eq!(
            details[1],
            RenderedFolderItem::DetailsRow {
                cells: ["notepad.exe", "69 KB", "Application", "08/04/2004 12:00 PM"],
                icon_key: "exe",
            }
        );

        // My Computer Details view maps: Name | Type | Total Size | Free Space.
        browser.navigate("My Computer");
        browser.set_rows(vec![ShellFolderRow::drive(
            "Local Disk (C:)",
            "Local Disk",
            "40.0 GB",
            "28.4 GB",
            "drive_hdd",
        )]);
        browser.command(SFVIDM_VIEW_DETAILS);
        let pc_details = browser.projected_items();
        assert_eq!(
            pc_details[0],
            RenderedFolderItem::DetailsRow {
                cells: ["Local Disk (C:)", "Local Disk", "40.0 GB", "28.4 GB"],
                icon_key: "drive_hdd",
            }
        );

        // Tiles view exposes primary name and separate secondary lines.
        browser.command(SFVIDM_VIEW_TILE);
        let pc_tiles = browser.projected_items();
        assert_eq!(
            pc_tiles[0],
            RenderedFolderItem::Tile {
                name: "Local Disk (C:)",
                line1: "Local Disk",
                line2: "40.0 GB",
                icon_key: "drive_hdd",
            }
        );
    }

    #[test]
    fn start_menu_panes_and_sfthost_wndprocs() {
        use sfthost::*;
        use start_panes::*;

        // CDesktopHost::WndProc activation + Escape dismiss
        let mut host = CDesktopHost::new(0x1001, 0x1000);
        assert_eq!(desktop_host_wnd_proc(&mut host, WM_ACTIVATE, 1, 0), 0);
        assert!(host.open);
        assert_eq!(desktop_host_wnd_proc(&mut host, WM_KEYDOWN, 0x1B, 0), 0);
        assert!(!host.open);

        // CLogoffPane lifecycle and command dispatch
        let mut logoff = CLogoffPane::default();
        assert_eq!(logoff.wnd_proc(0x2001, WM_NCCREATE, 0, 0), 1);
        assert_eq!(logoff.wnd_proc(0x2001, WM_COMMAND, IDM_LOGOFF as usize, 0), 0);
        assert_eq!(logoff.last_action, Some(LogoffPaneAction::LogOff));
        assert_eq!(logoff.wnd_proc(0x2001, WM_COMMAND, IDM_EXITWIN as usize, 0), 0);
        assert_eq!(logoff.last_action, Some(LogoffPaneAction::TurnOffComputer));
        logoff.wnd_proc(0x2001, WM_DISPLAYCHANGE, 0, 0);
        assert_eq!(logoff.display_changes, 1);
        logoff.wnd_proc(0x2001, WM_NCDESTROY, 0, 0);
        assert!(logoff.destroyed);

        // CMorePrograms open on button click & draw item
        let mut more = CMorePrograms::default();
        more.s_wnd_proc(0x2002, WM_NCCREATE, 0, 0);
        more.s_wnd_proc(0x2002, WM_CREATE, 0, 0);
        more.s_wnd_proc(0x2002, WM_COMMAND, IDC_BUTTON as usize, 0);
        assert!(more.menu_open);
        more.s_wnd_proc(0x2002, WM_DRAWITEM, 0, 0);
        assert_eq!(more.draw_item_count, 1);

        // StartFrame + SFTBarHost
        let mut frame = StartFrame::default();
        frame.wnd_proc(WM_ACTIVATE, 1, 0);
        assert!(frame.active);
        frame.wnd_proc(WM_TIMER, 1, 0);
        assert_eq!(frame.timer_ticks, 1);

        let mut sft = SFTBarHost::default();
        sft.wnd_proc(0x3001, WM_NCCREATE, 0, 0);
        sft.wnd_proc(0x3001, WM_CREATE, 0, 0);
        sft.wnd_proc(0x3001, SFT_ICONUPDATE, 0, 0);
        sft.wnd_proc(0x3001, SFT_CASCADE, 2, 0);
        assert_eq!(sft.icon_updates, 1);
        assert_eq!(sft.cascade_open, Some(2));

        // ByUsage MFU removal
        let mut mfu = ByUsageListState {
            entries: vec!["Notepad".to_string(), "Paint".to_string()],
            selected_index: Some(0),
            refresh_count: 0,
        };
        assert_eq!(
            by_usage_on_wnd_proc(&mut mfu, WM_COMMAND, IDM_REMOVEFROMLIST as usize, 0),
            1
        );
        assert_eq!(mfu.entries, vec!["Paint".to_string()]);
    }

    #[test]
    fn trayprop_dialogs_and_tray_subclasses() {
        use start_panes::*;
        use tray_subclasses::*;
        use trayprop::*;

        // Taskbar & Start Menu Property Sheet
        let mut sheet = TaskBarPropertySheetState::default();
        assert_eq!(
            sheet.s_taskbar_options_dlg_proc(WM_COMMAND, IDC_TRAY_AUTOHIDE as usize, 0),
            1
        );
        assert!(sheet.auto_hide);
        assert_eq!(
            sheet.s_start_menu_dlg_proc(WM_COMMAND, IDC_OLDSCHOOL as usize, 0),
            1
        );
        assert!(!sheet.use_xp_start_menu);

        // Customize Start Menu tabs
        let mut cust = CustomizeStartMenuState::default();
        cust.s_general_tab_dlg_proc(WM_COMMAND, IDC_SPCUST_SMALL as usize, 0);
        assert!(!cust.large_icons);
        cust.s_advanced_tab_dlg_proc(WM_COMMAND, IDC_SPCUST_HOVEROPEN as usize, 0);
        assert!(!cust.hover_open_submenus);

        // AdvancedOptDlgProc
        let mut adv = AdvancedOptState::default();
        assert_eq!(advanced_opt_dlg_proc(&mut adv, WM_COMMAND, IDOK as usize, 0), 0);
        assert_eq!(advanced_opt_dlg_proc(&mut adv, WM_INITDIALOG, 0, 0), 1);
        assert_eq!(
            advanced_opt_dlg_proc(&mut adv, WM_COMMAND, IDC_RESORT as usize, 0),
            1
        );
        assert_eq!(adv.resort_calls, 1);
        assert_eq!(advanced_opt_dlg_proc(&mut adv, WM_COMMAND, IDOK as usize, 0), 1);
        assert!(adv.saved && adv.closed);

        // Start button, chevron, band site, rogue program file
        let mut sb = StartButtonSubclassState::default();
        start_button_subclass_wnd_proc(&mut sb, WM_LBUTTONDOWN, 0, 0);
        assert!(sb.pressed);
        assert_eq!(sb.start_menu_triggered, 1);

        let mut tn = TrayNotifySubclassState::default();
        tray_notify_chevron_subclass_proc(&mut tn, WM_LBUTTONDOWN, 0, 0);
        assert!(tn.chevron_expanded);

        let mut bs = CTrayBandSite {
            no_moving_band_restricted: true,
            ..Default::default()
        };
        let (handled, lres) =
            band_site_handle_message(Some(&mut bs), 0x4001, WM_NOTIFY, RBN_MINMAX as usize, 0);
        assert!(handled);
        assert_eq!(lres, 1);
        let (handled_ht, lres_ht) =
            band_site_handle_message(Some(&mut bs), 0x4001, WM_NOTIFY, NM_NCHITTEST as usize, 1);
        assert!(handled_ht);
        assert_eq!(lres_ht, HTTRANSPARENT);

        let mut rogue = RogueProgramFileState::default();
        rogue_program_file_dlg_proc(&mut rogue, WM_COMMAND, IDC_RENAME as usize, 0);
        assert!(rogue.renamed && rogue.dismissed);
    }

    #[test]
    fn shell_browser_sorts_size_numerically_and_dates_chronologically() {
        let mut browser = CShellBrowser::new(0x300, "C:\\Windows");
        browser.set_rows(vec![
            ShellFolderRow::file("big.bin", "2.5 MB", "BIN File", "01/05/2025 09:00 AM", "bin"),
            ShellFolderRow::file("small.txt", "900 B", "Text Document", "12/14/2026 04:15 AM", "txt"),
            ShellFolderRow::file("mid.exe", "12 KB", "Application", "06/10/2025 02:30 PM", "exe"),
            ShellFolderRow::folder("System32", "12/14/2026 03:00 AM", "folder"),
        ]);

        // Column 1 is Size in FileSystem view: folders stay first, files sort 900 B < 12 KB < 2.5 MB.
        browser.sort_by_column(1);
        let names_asc: Vec<&str> = browser.rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names_asc, vec!["System32", "small.txt", "mid.exe", "big.bin"]);

        // Clicking column 1 again reverses to descending: 2.5 MB > 12 KB > 900 B.
        browser.sort_by_column(1);
        let names_desc: Vec<&str> = browser.rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names_desc, vec!["System32", "big.bin", "mid.exe", "small.txt"]);

        // Column 3 is Date Modified: chronological order 01/05/2025 < 06/10/2025 < 12/14/2026.
        browser.sort_by_column(3);
        let by_date: Vec<&str> = browser.rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(by_date, vec!["System32", "big.bin", "mid.exe", "small.txt"]);
    }
}
