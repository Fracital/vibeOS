//! 1:1 port of Microsoft NT 5.1 `explorer.exe` (`Shell_TrayWnd`, Start Menu,
//! `TrayNotifyWnd`, `TrayClockWClass`, and `CabinetWClass` `CShellBrowser`).

#![forbid(unsafe_code)]

pub mod browser;
pub mod rc;
pub mod shell_wndprocs;
pub mod tray;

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
}
