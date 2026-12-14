//! 1:1 port of Windows NT 5.1 `taskmgr.exe` (`main.cpp`, `procpage.cpp`,
//! `perfpage.cpp`, `taskpage.cpp`, `taskmgr.rc`, `resource.h`).

#![forbid(unsafe_code)]

pub mod dialogs_extra;
pub mod editions;
pub mod pages_full;
pub mod rc;
pub mod state;
pub mod wndproc;

pub use dialogs_extra::{
    center_dlg, check_parent_deferrals, daves_frame_wnd_proc, list_view_wnd_proc, lv_get_view_rgn,
    on_settings_change, shadow_warn_wnd_proc, show_running_instance, subclass_list_view,
    usr_dialog_proc, CUsrDialog, DavesFrameState, ListViewSubclassState, LocaleFormatSettings,
    ShadowWarnState, WinRect, KBDALT, KBDCTRL, KBDSHIFT, WS_CLIPSIBLINGS,
};

pub use editions::{
    compute_era_taskmgr_layout, render_era_taskmgr_rgba32, EraButtonHit, EraButtonId,
    EraColumnHit, EraProcessEntry, EraRect, EraServiceEntry, EraSortColumn, EraStartupEntry,
    EraTab, EraTabHit, EraTaskMgrAction, EraTaskMgrLayout, EraTaskMgrState, PerfResource,
    TaskMgrEra,
};
pub use pages_full::{
    affinity_dlg_proc, apply_affinity_dialog, col_select_dlg_proc, compute_net_auto_scale,
    net_col_select_dlg_proc, net_page_proc, new_desk_dlg_proc, next_available_desktop_name,
    task_page_proc, user_page_proc, AffinityDlgState, AppHistoryEntry, AppHistoryPage,
    ColSelectDlgState, DiskMediaType, DiskPerfCounters, EfficiencyModeTracker, GpuPerfCounters,
    HistoryRing60, LiveSearchFilter, ModernPerfCounters, NetAdapterFull, NetAdapterState,
    NetColSelectDlgState, NetHistoryRing, NetPageState, NetScaleFit, NetUtilSample,
    NewDesktopInfo, NpuPerfCounters, ProcessPowerThrottlingState, StartupAppEntry, StartupAppsPage,
    StartupImpact, StartupStatus, TaskPageState, UserPageAction, UserPageState, WtsSessionState,
    PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
};

pub use rc::{
    ColumnAlign, MenuItem, NetColumnDef, NetColumnId, ProcColumnDef, ProcColumnId,
    RuntimeMenuItem, TaskColumnDef, TaskColumnId, UserColumnDef, UserColumnId,
};
pub use state::{
    COptions, CTaskMgr, CpuHistMode, MenuCheckStates, NetAdapterInfo, PriorityClass, ProcInfo,
    StatusBarState, SysPerfInfo, TaskInfo, TaskMgrAction, TaskMgrPage, UpdateSpeed,
    UserSessionInfo, ViewMode, Win11NavItem,
};
pub use wndproc::{
    handle_accelerator, main_window_proc, main_wnd_on_command, perf_page_proc,
    proc_page_on_command, task_page_on_command,
};

#[cfg(test)]
mod tests {
    use super::*;
    use super::rc::*;
    use super::wndproc::*;

    fn sample_mgr() -> CTaskMgr {
        let mut mgr = CTaskMgr::new();
        mgr.self_pid = 4000;
        mgr.processor_count = 4;

        let mut idle = ProcInfo::new(0, 0, "System Idle Process", "SYSTEM");
        idle.cpu = 85;
        idle.mem_usage_k = 16;

        let mut csrss = ProcInfo::new(500, 4, "csrss.exe", "SYSTEM");
        csrss.cpu = 1;
        csrss.mem_usage_k = 4200;
        csrss.priority = PriorityClass::High;

        let mut explorer = ProcInfo::new(1200, 500, "explorer.exe", "vida");
        explorer.cpu = 4;
        explorer.mem_usage_k = 18_400;
        explorer.priority = PriorityClass::Normal;

        let mut cmd = ProcInfo::new(2000, 1200, "cmd.exe", "vida");
        cmd.cpu = 2;
        cmd.mem_usage_k = 3_200;
        cmd.priority = PriorityClass::Normal;

        let mut child = ProcInfo::new(2100, 2000, "notepad.exe", "vida");
        child.cpu = 8;
        child.mem_usage_k = 5_100;
        child.priority = PriorityClass::BelowNormal;

        let mut taskmgr_proc = ProcInfo::new(4000, 1200, "taskmgr.exe", "vida");
        taskmgr_proc.cpu = 0;
        taskmgr_proc.mem_usage_k = 6_400;
        taskmgr_proc.priority = PriorityClass::High;

        mgr.processes = vec![idle, csrss, explorer, cmd, child, taskmgr_proc];
        mgr.tasks = vec![
            TaskInfo {
                hwnd: 0x1001,
                pid: 2100,
                tid: 2101,
                window_title: "Untitled - Notepad".to_string(),
                winsta: "WinSta0".to_string(),
                desktop: "Default".to_string(),
                hung: false,
            },
            TaskInfo {
                hwnd: 0x1002,
                pid: 2000,
                tid: 2001,
                window_title: "Command Prompt".to_string(),
                winsta: "WinSta0".to_string(),
                desktop: "Default".to_string(),
                hung: false,
            },
        ];
        mgr.perf.cpu_usage = 15;
        mgr.perf.commit_total_k = 131_072;
        mgr.perf.commit_limit_k = 524_288;
        mgr.update_status_bar();
        mgr
    }

    #[test]
    fn rc_exact_command_ids_and_columns() {
        assert_eq!(IDM_RUN, 40001);
        assert_eq!(IDM_EXIT, 40002);
        assert_eq!(IDM_ALWAYSONTOP, 40006);
        assert_eq!(IDM_MINIMIZEONUSE, 40007);
        assert_eq!(IDM_HIDEWHENMIN, 40065);
        assert_eq!(IDM_HIGH, 40022);
        assert_eq!(IDM_NORMAL, 40023);
        assert_eq!(IDM_LOW, 40024);
        assert_eq!(IDM_PAUSED, 40025);
        assert_eq!(IDM_REFRESH, 40053);
        assert_eq!(IDM_PROC_DEBUG, 40027);
        assert_eq!(IDM_PROC_TERMINATE, 40028);
        assert_eq!(IDM_ENDTREE, 40105);
        assert_eq!(IDM_PROC_TERMINATETREE, 40105);
        assert_eq!(IDM_PROC_REALTIME, 40029);
        assert_eq!(IDM_PROC_LOW, 40034);
        assert_eq!(IDM_PROC_IDLE, 40034);
        assert_eq!(IDM_AFFINITY, 40055);
        assert_eq!(IDM_TASK_SWITCHTO, 40044);
        assert_eq!(IDM_TASK_BRINGTOFRONT, 40045);
        assert_eq!(IDM_TASK_ENDTASK, 40046);
        assert_eq!(IDM_TASK_FINDPROCESS, 40047);
        assert_eq!(IDM_ABOUT, 40021);

        assert_eq!(PROC_COLUMNS.len(), 25);
        assert_eq!(PROC_COLUMNS[0].title, "Image Name");
        assert_eq!(PROC_COLUMNS[1].title, "PID");
        assert_eq!(PROC_COLUMNS[2].title, "User Name");
        assert_eq!(PROC_COLUMNS[4].title, "CPU");
        assert_eq!(PROC_COLUMNS[6].title, "Mem Usage");
    }

    #[test]
    fn distinct_proc_row_vs_empty_context_menus() {
        let mgr = sample_mgr();
        let row_menu = mgr.build_proc_context_menu(Some(2100));
        let empty_menu = mgr.build_proc_context_menu(None);
        let idle_menu = mgr.build_proc_context_menu(Some(0));

        // Process row menu has End Process, End Process Tree, Debug, Set Priority, Set Affinity...
        assert!(row_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, .. } if *id == IDM_PROC_TERMINATE
        )));
        assert!(row_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, .. } if *id == IDM_ENDTREE
        )));
        assert!(row_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, .. } if *id == IDM_AFFINITY
        )));

        // BelowNormal radio item is checked for pid 2100.
        let pri_popup = row_menu.iter().find_map(|item| match item {
            RuntimeMenuItem::Popup { label, items } if *label == "Set &Priority" => Some(items),
            _ => None,
        });
        let pri_items = pri_popup.expect("Set Priority submenu present");
        assert!(pri_items.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, radio_checked: true, .. } if *id == IDM_PROC_BELOWNORMAL
        )));

        // Empty-area menu (and PID 0) is distinct and has Refresh + Select Columns, never End Process.
        assert_eq!(empty_menu, idle_menu);
        assert!(empty_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, .. } if *id == IDM_REFRESH
        )));
        assert!(empty_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, .. } if *id == IDM_PROCCOLS
        )));
        assert!(!empty_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, .. } if *id == IDM_PROC_TERMINATE
        )));
    }

    #[test]
    fn distinct_task_row_vs_empty_context_menus() {
        let mut mgr = sample_mgr();
        mgr.selected_task_hwnds = vec![0x1001];
        let row_menu = mgr.build_task_context_menu(true);
        let empty_menu = mgr.build_task_context_menu(false);

        assert!(row_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, default_item: true, .. } if *id == IDM_TASK_SWITCHTO
        )));
        assert!(row_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, enabled: false, .. } if *id == IDM_TASK_CASCADE
        )));
        assert!(empty_menu.iter().any(|item| matches!(
            item,
            RuntimeMenuItem::Command { id, radio_checked: true, .. } if *id == IDM_DETAILS
        )));
    }

    #[test]
    fn tabs_and_win11_navigation_view_mapping() {
        let mut mgr = sample_mgr();
        assert_eq!(mgr.options.current_page, TaskMgrPage::Applications);

        assert!(main_wnd_on_command(&mut mgr, IDC_NEXTTAB, false));
        assert_eq!(mgr.options.current_page, TaskMgrPage::Processes);
        assert_eq!(mgr.options.win11_nav, Win11NavItem::Details);

        assert!(main_wnd_on_command(&mut mgr, IDC_PREVTAB, false));
        assert_eq!(mgr.options.current_page, TaskMgrPage::Applications);

        mgr.select_win11_nav(Win11NavItem::Performance);
        assert_eq!(mgr.options.current_page, TaskMgrPage::Performance);

        mgr.select_win11_nav(Win11NavItem::Users);
        assert_eq!(mgr.options.current_page, TaskMgrPage::Users);
    }

    #[test]
    fn sorting_all_process_columns_and_direction_toggle() {
        let mut mgr = sample_mgr();

        // Click MemUsage: first click on a new column sorts descending (-1).
        mgr.click_proc_column(ProcColumnId::MemUsage);
        assert_eq!(mgr.proc_sort_column, ProcColumnId::MemUsage);
        assert_eq!(mgr.proc_sort_direction, -1);
        assert_eq!(mgr.processes[0].image_name, "explorer.exe");

        // Second click on MemUsage toggles to ascending (1).
        mgr.click_proc_column(ProcColumnId::MemUsage);
        assert_eq!(mgr.proc_sort_direction, 1);
        assert_eq!(mgr.processes[0].image_name, "System Idle Process");

        // Click ImageName descending then ascending.
        mgr.click_proc_column(ProcColumnId::ImageName);
        assert_eq!(mgr.processes[0].image_name, "taskmgr.exe");
        mgr.click_proc_column(ProcColumnId::ImageName);
        assert_eq!(mgr.processes[0].image_name, "cmd.exe");

        // Click BasePriority descending -> High priority processes first.
        mgr.click_proc_column(ProcColumnId::BasePriority);
        assert_eq!(mgr.processes[0].priority, PriorityClass::High);
    }

    #[test]
    fn wm_command_end_process_tree_priority_go_to_process_and_options() {
        let mut mgr = sample_mgr();

        // Go To Process from Applications tab switches to Processes and selects pid 2100.
        mgr.selected_task_hwnds = vec![0x1001];
        main_window_proc(&mut mgr, WM_COMMAND, IDM_TASK_FINDPROCESS as usize, 0);
        assert_eq!(mgr.options.current_page, TaskMgrPage::Processes);
        assert_eq!(mgr.selected_pid, Some(2100));

        // Set Priority to High.
        main_window_proc(&mut mgr, WM_COMMAND, IDM_PROC_HIGH as usize, 0);
        let notepad = mgr.processes.iter().find(|p| p.pid == 2100).unwrap();
        assert_eq!(notepad.priority, PriorityClass::High);

        // End Process blocked on critical system process csrss.exe (pid 500).
        mgr.selected_pid = Some(500);
        main_window_proc(&mut mgr, WM_COMMAND, IDM_PROC_TERMINATE as usize, 0);
        assert!(mgr.processes.iter().any(|p| p.pid == 500));
        assert!(mgr.pending_actions.iter().any(|a| matches!(
            a,
            TaskMgrAction::TerminateBlockedCritical { pid: 500, .. }
        )));

        // End Process Tree on cmd.exe (pid 2000) terminates notepad.exe (pid 2100) and cmd.exe (pid 2000).
        mgr.selected_pid = Some(2000);
        main_window_proc(&mut mgr, WM_COMMAND, IDM_PROC_TERMINATETREE as usize, 0);
        assert!(!mgr.processes.iter().any(|p| p.pid == 2000));
        assert!(!mgr.processes.iter().any(|p| p.pid == 2100));

        // Update Speed commands set exact TimerDelays.
        main_window_proc(&mut mgr, WM_COMMAND, IDM_HIGH as usize, 0);
        assert_eq!(mgr.options.update_speed, UpdateSpeed::High);
        assert_eq!(mgr.options.timer_interval_ms, 500);

        main_window_proc(&mut mgr, WM_COMMAND, IDM_LOW as usize, 0);
        assert_eq!(mgr.options.update_speed, UpdateSpeed::Low);
        assert_eq!(mgr.options.timer_interval_ms, 4000);

        main_window_proc(&mut mgr, WM_COMMAND, IDM_PAUSED as usize, 0);
        assert_eq!(mgr.options.update_speed, UpdateSpeed::Paused);
        assert_eq!(mgr.options.timer_interval_ms, 0);

        // Always On Top toggle.
        let prev_top = mgr.options.always_on_top;
        main_window_proc(&mut mgr, WM_COMMAND, IDM_ALWAYSONTOP as usize, 0);
        assert_eq!(mgr.options.always_on_top, !prev_top);

        // Refresh, Run, About, Exit.
        let ticks_before = mgr.tick_count;
        main_window_proc(&mut mgr, WM_COMMAND, IDM_REFRESH as usize, 0);
        assert_eq!(mgr.tick_count, ticks_before + 1);

        main_window_proc(&mut mgr, WM_COMMAND, IDM_RUN as usize, 0);
        main_window_proc(&mut mgr, WM_COMMAND, IDM_ABOUT as usize, 0);
        main_window_proc(&mut mgr, WM_COMMAND, IDM_EXIT as usize, 0);
        assert!(mgr.is_closed);

        let actions = mgr.take_actions();
        assert!(actions.contains(&TaskMgrAction::RunNewTask));
        assert!(actions.contains(&TaskMgrAction::ShowAboutDialog));
        assert!(actions.contains(&TaskMgrAction::Exit));
    }

    #[test]
    fn status_bar_formats_k_and_m_modes() {
        let mut mgr = sample_mgr();
        assert_eq!(mgr.status_bar.pane_processes, "Processes: 6");
        assert_eq!(mgr.status_bar.pane_cpu, "CPU Usage: 15%");
        assert_eq!(
            mgr.status_bar.pane_commit,
            "Commit Charge: 131072K / 524288K"
        );

        // Exceed 900 MiB threshold (900 * 1024 K) -> switches to M mode per main.cpp:695.
        mgr.perf.commit_total_k = 512 * 1024;
        mgr.perf.commit_limit_k = 2048 * 1024;
        mgr.update_status_bar();
        assert_eq!(mgr.status_bar.pane_commit, "Commit Charge: 512M / 2048M");
    }

    #[test]
    fn usr_dialog_proc_init_ok_cancel_and_command() {
        let mut dlg = CUsrDialog::new(201);
        assert_eq!(usr_dialog_proc(&mut dlg, WM_INITDIALOG, 0, 0), 0);
        assert!(dlg.initialized);

        // Non-OK/Cancel control notification routes to OnCommand.
        let wp = (3usize << 16) | 1050usize;
        assert_eq!(usr_dialog_proc(&mut dlg, WM_COMMAND, wp, 0), 0);
        assert_eq!(dlg.last_command, Some((3, 1050)));
        assert_eq!(dlg.ended_with, None);

        // IDOK calls OnOk and ends dialog with IDOK.
        assert_eq!(usr_dialog_proc(&mut dlg, WM_COMMAND, IDOK as usize, 0), 1);
        assert_eq!(dlg.ok_count, 1);
        assert_eq!(dlg.ended_with, Some(IDOK));

        // IDCANCEL ends dialog with IDCANCEL without invoking OnOk.
        assert_eq!(
            usr_dialog_proc(&mut dlg, WM_COMMAND, IDCANCEL as usize, 0),
            1
        );
        assert_eq!(dlg.ok_count, 1);
        assert_eq!(dlg.ended_with, Some(IDCANCEL));
    }

    #[test]
    fn daves_frame_and_list_view_wndprocs() {
        let mut frame = DavesFrameState::default();
        assert_eq!(daves_frame_wnd_proc(&mut frame, WM_CREATE, 0, 0), 0);
        assert_ne!(frame.style & WS_CLIPSIBLINGS, 0);
        assert_eq!(frame.forwarded_to_button.len(), 1);

        assert_eq!(daves_frame_wnd_proc(&mut frame, WM_ERASEBKGND, 1, 0), 1);
        assert_eq!(frame.def_erase_called, 1);
        assert_eq!(frame.forwarded_to_button.len(), 1);

        let mut lv = ListViewSubclassState::default();
        subclass_list_view(&mut lv);
        assert!(lv.subclassed);
        lv.client_rect = WinRect::new(0, 0, 200, 100);
        lv.item_rects = vec![WinRect::new(0, 0, 200, 20), WinRect::new(0, 20, 200, 40)];
        assert_eq!(list_view_wnd_proc(&mut lv, WM_ERASEBKGND, 0, 0), 1);
        // Each 200x20 item is inset by cx_edge=2 on left -> 198x20 each = 7920 covered out of 20000.
        assert_eq!(lv.last_erased_uncovered_area, 20_000 - 2 * 198 * 20);

        list_view_wnd_proc(&mut lv, WM_SYSCOLORCHANGE, 0x0011_2233, 0);
        assert_eq!(lv.window_bg_color, 0x0011_2233);
        assert!(lv.invalidated);
    }

    #[test]
    fn shadow_warn_center_and_parent_deferrals() {
        let mut sw = ShadowWarnState {
            desktop_rect: WinRect::new(0, 0, 1024, 768),
            work_area: WinRect::new(0, 0, 1024, 738),
            dialog_rect: WinRect::new(0, 0, 300, 120),
            centered: false,
        };
        assert_eq!(shadow_warn_wnd_proc(&mut sw, WM_INITDIALOG, 0, 0), 0);
        assert!(sw.centered);
        assert_eq!(sw.dialog_rect, WinRect::new(362, 324, 662, 444));

        // Clamping when dialog is larger or center falls outside work area.
        let clamped = center_dlg(
            WinRect::new(900, 700, 1200, 900),
            WinRect::new(10, 20, 800, 600),
            WinRect::new(0, 0, 300, 100),
        );
        assert_eq!(clamped.left, 490);
        assert_eq!(clamped.top, 480);

        let mut mgr = sample_mgr();
        mgr.options.current_page = TaskMgrPage::Performance;
        assert!(!mgr.options.no_title);
        assert!(check_parent_deferrals(&mut mgr, WM_LBUTTONDBLCLK, 0, 0));
        assert!(mgr.options.no_title);
        assert!(!check_parent_deferrals(&mut mgr, WM_PAINT, 0, 0));

        mgr.is_minimized = true;
        mgr.is_hidden = true;
        show_running_instance(&mut mgr);
        assert!(!mgr.is_minimized);
        assert!(!mgr.is_hidden);

        let mut loc = LocaleFormatSettings::default();
        on_settings_change(&mut loc, ".", " ", ",", "3;0");
        assert_eq!(loc.time_sep, ".");
        assert_eq!(loc.thousand_sep, " ");
        assert_eq!(loc.decimal_sep, ",");
        assert_eq!(loc.group_size, 3);
    }
}
