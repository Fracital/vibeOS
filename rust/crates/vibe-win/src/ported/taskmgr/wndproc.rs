//! 1:1 port of `taskmgr.exe` window procedures and command dispatch
//! (`main.cpp:MainWindowProc`/`MainWnd_OnCommand`,
//! `procpage.cpp:ProcPageProc`/`CProcPage::HandleWMCOMMAND`,
//! `taskpage.cpp:TaskPageProc`/`CTaskPage::HandleWMCOMMAND`,
//! `perfpage.cpp:PerfPageProc`).

use super::rc::*;
use super::state::*;

// Standard Win32 message IDs
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_GETMINMAXINFO: u32 = 0x0024;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_NCLBUTTONDBLCLK: u32 = 0x00A3;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MENUSELECT: u32 = 0x011F;

// Notification codes
pub const LVN_COLUMNCLICK: u32 = 0xFFFF_FF94; // (0U - 108U)
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // (0U - 551U)

/// Main dialog window procedure (`MainWindowProc` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:MainWindowProc
pub fn main_window_proc(state: &mut CTaskMgr, msg: u32, wparam: usize, lparam: isize) -> isize {
    match msg {
        WM_INITDIALOG => {
            // PORT-REF: taskmgr.exe:main.cpp:MainWnd_OnInitDialog
            if state.options.always_on_top {
                state.pending_actions.push(TaskMgrAction::SetTopmost(true));
            }
            if state.options.timer_interval_ms > 0 {
                state
                    .pending_actions
                    .push(TaskMgrAction::SetTimerInterval(state.options.timer_interval_ms));
            }
            state.on_timer(false);
            1
        }
        WM_COMMAND => {
            let cmd_id = (wparam & 0xFFFF) as u16;
            let ctrl_down = ((wparam >> 16) & 0x0008) != 0;
            if main_wnd_on_command(state, cmd_id, ctrl_down) {
                0
            } else {
                1
            }
        }
        WM_TIMER => {
            let ctrl_held = lparam != 0;
            state.on_timer(ctrl_held);
            0
        }
        WM_SIZE => {
            let width = (lparam & 0xFFFF) as i32;
            let height = ((lparam >> 16) & 0xFFFF) as i32;
            if !state.is_minimized && width > 0 && height > 0 {
                let (l, t, _, _) = state.options.window_rect;
                state.options.window_rect = (l, t, l + width, t + height);
            }
            0
        }
        WM_FINDPROC => {
            // PORT-REF: taskmgr.exe:main.cpp:MainWindowProc
            let tid = wparam as u32;
            let pid = lparam as u32;
            if !state.find_and_select_process(tid, pid) {
                state.pending_actions.push(TaskMgrAction::Beep);
            }
            1
        }
        WM_MENUSELECT => {
            // PORT-REF: taskmgr.exe:main.cpp:MainWnd_OnMenuSelect
            let cmd_id = (wparam & 0xFFFF) as u16;
            let flags = ((wparam >> 16) & 0xFFFF) as u16;
            if flags == 0xFFFF && lparam == 0 {
                state.menu_tracking = false;
                state.status_bar.menu_help_text = None;
                state.update_status_bar();
            } else {
                state.menu_tracking = true;
                state.status_bar.menu_help_text =
                    command_help_string(cmd_id).map(|s| s.to_string());
            }
            0
        }
        WM_CONTEXTMENU => {
            let ctl_id = (wparam & 0xFFFF) as u16;
            match ctl_id {
                IDC_PROCLIST => {
                    let hit_pid = if lparam > 0 {
                        Some(lparam as u32)
                    } else {
                        None
                    };
                    let menu = state.build_proc_context_menu(hit_pid);
                    state.active_context_menu = Some(menu);
                    1
                }
                IDC_TASKLIST => {
                    let hit_task = lparam != 0;
                    let menu = state.build_task_context_menu(hit_task);
                    state.active_context_menu = Some(menu);
                    1
                }
                _ => 0,
            }
        }
        WM_NOTIFY => {
            let ctl_id = (wparam & 0xFFFF) as u16;
            let code = ((wparam >> 16) & 0xFFFF) as u32;
            if ctl_id == IDC_TABS && code == (TCN_SELCHANGE & 0xFFFF) {
                if let Some(page) = TaskMgrPage::from_index(lparam as usize) {
                    state.select_page(page);
                    return 1;
                }
            } else if ctl_id == IDC_PROCLIST && code == (LVN_COLUMNCLICK & 0xFFFF) {
                let sub_item = lparam as usize;
                if let Some(&col) = state.options.active_proc_cols.get(sub_item) {
                    state.click_proc_column(col);
                    return 1;
                }
            }
            0
        }
        WM_LBUTTONDBLCLK | WM_NCLBUTTONDBLCLK => {
            // Double-click toggles tiny/no-title footprint mode on Perf/Net pages.
            // PORT-REF: taskmgr.exe:main.cpp:MainWindowProc
            if matches!(
                state.options.current_page,
                TaskMgrPage::Performance | TaskMgrPage::Networking
            ) {
                main_wnd_on_command(state, IDM_NOTITLE, false);
                return 1;
            }
            0
        }
        WM_CLOSE | WM_DESTROY => {
            state.is_closed = true;
            state.pending_actions.push(TaskMgrAction::KillTimer);
            state.pending_actions.push(TaskMgrAction::Exit);
            0
        }
        _ => 0,
    }
}

/// Dispatches `WM_COMMAND` at the main Task Manager window (`MainWnd_OnCommand` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:MainWnd_OnCommand
pub fn main_wnd_on_command(state: &mut CTaskMgr, cmd_id: u16, ctrl_down: bool) -> bool {
    match cmd_id {
        IDM_HIDE => {
            state.is_minimized = true;
            if state.options.hide_when_min {
                state.is_hidden = true;
                state.pending_actions.push(TaskMgrAction::HideWindow);
            } else {
                state.pending_actions.push(TaskMgrAction::MinimizeWindow);
            }
            true
        }
        IDM_HELP => {
            state.pending_actions.push(TaskMgrAction::ShowHelp);
            true
        }
        IDCANCEL | IDM_EXIT => {
            state.is_closed = true;
            state.pending_actions.push(TaskMgrAction::KillTimer);
            state.pending_actions.push(TaskMgrAction::Exit);
            true
        }
        IDM_RESTORETASKMAN => {
            state.is_minimized = false;
            state.is_hidden = false;
            state.pending_actions.push(TaskMgrAction::RestoreWindow);
            true
        }
        IDC_SWITCHTO | IDC_BRINGTOFRONT | IDC_ENDTASK => match state.options.current_page {
            TaskMgrPage::Processes => proc_page_on_command(state, cmd_id),
            TaskMgrPage::Applications => task_page_on_command(state, cmd_id, ctrl_down),
            _ => false,
        },
        IDC_NEXTTAB => {
            state.cycle_tab(1);
            true
        }
        IDC_PREVTAB => {
            state.cycle_tab(-1);
            true
        }
        IDM_ALWAYSONTOP => {
            state.options.always_on_top = !state.options.always_on_top;
            state
                .pending_actions
                .push(TaskMgrAction::SetTopmost(state.options.always_on_top));
            true
        }
        IDM_HIDEWHENMIN => {
            state.options.hide_when_min = !state.options.hide_when_min;
            true
        }
        IDM_MINIMIZEONUSE => {
            state.options.minimize_on_use = !state.options.minimize_on_use;
            true
        }
        IDM_NOTITLE => {
            state.options.no_title = !state.options.no_title;
            true
        }
        IDM_SHOW16BIT => {
            state.options.show_16bit = !state.options.show_16bit;
            state.on_timer(false);
            true
        }
        IDM_SHOWDOMAINNAMES => {
            state.options.show_domain_names = !state.options.show_domain_names;
            state.on_timer(false);
            true
        }
        IDM_HIBERNATE
        | IDM_SHUTDOWN
        | IDM_STANDBY
        | IDM_RESTART
        | IDM_LOGOFF_CURRENTUSER
        | IDM_SWITCHUSER
        | IDM_DISCONNECT_CURRENTUSER
        | IDM_EJECT
        | IDM_LOCKWORKSTATION => {
            state
                .pending_actions
                .push(TaskMgrAction::ShutdownCommand(cmd_id));
            true
        }
        IDM_KERNELTIMES => {
            state.options.kernel_times = !state.options.kernel_times;
            state.on_timer(false);
            true
        }
        IDM_RUN => {
            // Holding CTRL while clicking File -> New Task launches cmd.exe directly
            // (2000-06-21 vtan easter egg in main.cpp).
            if ctrl_down {
                state.pending_actions.push(TaskMgrAction::RunCmdPrompt);
            } else {
                state.pending_actions.push(TaskMgrAction::RunNewTask);
            }
            true
        }
        IDM_LARGEICONS | IDM_SMALLICONS | IDM_DETAILS => {
            if let Some(vm) = ViewMode::from_cmd(cmd_id) {
                state.options.view_mode = vm;
                state.on_timer(false);
                true
            } else {
                false
            }
        }
        IDM_TASK_CASCADE
        | IDM_TASK_MINIMIZE
        | IDM_TASK_MAXIMIZE
        | IDM_TASK_TILEHORZ
        | IDM_TASK_TILEVERT
        | IDM_TASK_BRINGTOFRONT
        | IDM_TASK_SWITCHTO
        | IDM_TASK_ENDTASK
        | IDM_TASK_FINDPROCESS => task_page_on_command(state, cmd_id, ctrl_down),
        IDM_PROCCOLS => {
            state
                .pending_actions
                .push(TaskMgrAction::OpenSelectColumnsDialog(TaskMgrPage::Processes));
            true
        }
        IDM_NETCOL => {
            state
                .pending_actions
                .push(TaskMgrAction::OpenSelectColumnsDialog(
                    TaskMgrPage::Networking,
                ));
            true
        }
        IDM_USERCOLS => {
            state
                .pending_actions
                .push(TaskMgrAction::OpenSelectColumnsDialog(TaskMgrPage::Users));
            true
        }
        IDM_ALLCPUS | IDM_MULTIGRAPH => {
            if let Some(mode) = CpuHistMode::from_cmd(cmd_id) {
                state.options.cpu_hist_mode = mode;
                state.on_timer(false);
                true
            } else {
                false
            }
        }
        IDM_REFRESH => {
            state.on_timer(false);
            true
        }
        IDM_SHOWALLDATA => {
            state.options.net_show_all = !state.options.net_show_all;
            true
        }
        IDM_TABALWAYSACTIVE => {
            state.options.tab_always_active = !state.options.tab_always_active;
            true
        }
        IDM_BYTESSENT => {
            state.options.graph_bytes_sent = !state.options.graph_bytes_sent;
            state.on_timer(false);
            true
        }
        IDM_BYTESRECEIVED => {
            state.options.graph_bytes_received = !state.options.graph_bytes_received;
            true
        }
        IDM_BYTESTOTAL => {
            state.options.graph_bytes_total = !state.options.graph_bytes_total;
            true
        }
        IDM_NETRESET => {
            for adapter in &mut state.adapters {
                adapter.bytes_sent = 0;
                adapter.bytes_received = 0;
            }
            state.on_timer(false);
            true
        }
        IDM_SHOWSCALE => {
            state.options.show_scale = !state.options.show_scale;
            true
        }
        IDM_AUTOSIZE => {
            state.options.auto_size = !state.options.auto_size;
            true
        }
        IDM_HIGH | IDM_NORMAL | IDM_LOW | IDM_PAUSED => {
            if let Some(speed) = UpdateSpeed::from_cmd(cmd_id) {
                let interval = speed.timer_interval_ms();
                state.options.update_speed = speed;
                state.options.timer_interval_ms = interval;
                state.pending_actions.push(TaskMgrAction::KillTimer);
                if interval > 0 {
                    state
                        .pending_actions
                        .push(TaskMgrAction::SetTimerInterval(interval));
                }
                true
            } else {
                false
            }
        }
        IDM_ABOUT => {
            state.pending_actions.push(TaskMgrAction::ShowAboutDialog);
            true
        }
        // Process page commands forwarded directly when dispatched through main WndProc.
        IDC_TERMINATE
        | IDC_DEBUG
        | IDC_SHOWALL
        | IDM_PROC_TERMINATE
        | IDM_ENDTREE
        | IDM_PROC_DEBUG
        | IDM_AFFINITY
        | IDM_PROC_REALTIME
        | IDM_PROC_HIGH
        | IDM_PROC_ABOVENORMAL
        | IDM_PROC_NORMAL
        | IDM_PROC_BELOWNORMAL
        | IDM_PROC_LOW => proc_page_on_command(state, cmd_id),
        _ => false,
    }
}

/// Dispatches `WM_COMMAND` on the Processes page (`CProcPage::HandleWMCOMMAND` in `procpage.cpp`).
// PORT-REF: taskmgr.exe:procpage.cpp:CProcPage::HandleWMCOMMAND
pub fn proc_page_on_command(state: &mut CTaskMgr, cmd_id: u16) -> bool {
    let selected_pid = state.selected_pid;
    match cmd_id {
        IDC_DEBUG | IDM_PROC_DEBUG => {
            if let Some(pid) = selected_pid {
                let is_wow = state
                    .processes
                    .iter()
                    .find(|p| p.pid == pid)
                    .map(|p| p.is_wow_task)
                    .unwrap_or(false);
                if state.debugger_installed && !is_wow {
                    state.pending_actions.push(TaskMgrAction::AttachDebugger(pid));
                    return true;
                }
            }
            false
        }
        IDC_ENDTASK | IDC_TERMINATE | IDM_PROC_TERMINATE => {
            if let Some(pid) = selected_pid {
                state.kill_process(pid);
                true
            } else {
                false
            }
        }
        IDM_ENDTREE => {
            if let Some(pid) = selected_pid {
                state.recursive_kill(pid);
                true
            } else {
                false
            }
        }
        IDM_AFFINITY => {
            if let Some(pid) = selected_pid {
                state
                    .pending_actions
                    .push(TaskMgrAction::OpenAffinityDialog(pid));
                true
            } else {
                false
            }
        }
        IDM_PROC_REALTIME
        | IDM_PROC_HIGH
        | IDM_PROC_ABOVENORMAL
        | IDM_PROC_NORMAL
        | IDM_PROC_BELOWNORMAL
        | IDM_PROC_LOW => {
            if let Some(pid) = selected_pid {
                state.set_priority(pid, cmd_id)
            } else {
                false
            }
        }
        IDC_SHOWALL => {
            state.options.show_all_processes = !state.options.show_all_processes;
            true
        }
        _ => false,
    }
}

/// Dispatches `WM_COMMAND` on the Applications page (`CTaskPage::HandleWMCOMMAND` in `taskpage.cpp`).
// PORT-REF: taskmgr.exe:taskpage.cpp:CTaskPage::HandleWMCOMMAND
pub fn task_page_on_command(state: &mut CTaskMgr, cmd_id: u16, ctrl_down: bool) -> bool {
    let selected_hwnds = if state.selected_task_hwnds.is_empty() {
        Vec::new()
    } else {
        state.selected_task_hwnds.clone()
    };

    let all_or_selected = || -> Vec<u32> {
        if !selected_hwnds.is_empty() {
            selected_hwnds.clone()
        } else {
            state.tasks.iter().map(|t| t.hwnd).collect()
        }
    };

    match cmd_id {
        IDM_TASK_FINDPROCESS => {
            if let Some(&hwnd) = selected_hwnds.first() {
                if let Some(task) = state.tasks.iter().find(|t| t.hwnd == hwnd) {
                    let tid = task.tid;
                    let pid = task.pid;
                    main_window_proc(state, WM_FINDPROC, tid as usize, pid as isize);
                    return true;
                }
            }
            false
        }
        IDM_LARGEICONS | IDM_SMALLICONS | IDM_DETAILS | IDM_RUN => {
            main_wnd_on_command(state, cmd_id, ctrl_down)
        }
        IDM_TASK_SWITCHTO | IDC_SWITCHTO => {
            if let Some(&hwnd) = selected_hwnds.first() {
                state.pending_actions.push(TaskMgrAction::SwitchToWindow(hwnd));
                if state.options.minimize_on_use {
                    state.is_minimized = true;
                    state.pending_actions.push(TaskMgrAction::MinimizeWindow);
                }
                true
            } else {
                false
            }
        }
        IDC_BRINGTOFRONT | IDM_TASK_BRINGTOFRONT => {
            if !selected_hwnds.is_empty() {
                state
                    .pending_actions
                    .push(TaskMgrAction::BringToFront(selected_hwnds));
                true
            } else {
                false
            }
        }
        IDC_TILEHORZ | IDM_TASK_TILEHORZ => {
            state
                .pending_actions
                .push(TaskMgrAction::TileTasksHorz(all_or_selected()));
            true
        }
        IDC_TILEVERT | IDM_TASK_TILEVERT => {
            state
                .pending_actions
                .push(TaskMgrAction::TileTasksVert(all_or_selected()));
            true
        }
        IDC_CASCADE | IDM_TASK_CASCADE => {
            state
                .pending_actions
                .push(TaskMgrAction::CascadeTasks(all_or_selected()));
            true
        }
        IDC_MINIMIZE | IDM_TASK_MINIMIZE => {
            state
                .pending_actions
                .push(TaskMgrAction::MinimizeTasks(all_or_selected()));
            true
        }
        IDC_MAXIMIZE | IDM_TASK_MAXIMIZE => {
            state
                .pending_actions
                .push(TaskMgrAction::MaximizeTasks(all_or_selected()));
            true
        }
        IDC_ENDTASK | IDM_TASK_ENDTASK => {
            if !selected_hwnds.is_empty() {
                state.pending_actions.push(TaskMgrAction::EndTasks {
                    hwnds: selected_hwnds.clone(),
                    force: ctrl_down,
                });
                state.tasks.retain(|t| !selected_hwnds.contains(&t.hwnd));
                state.selected_task_hwnds.clear();
                true
            } else {
                false
            }
        }
        _ => false,
    }
}

/// Performance page dialog procedure (`PerfPageProc` in `perfpage.cpp`).
// PORT-REF: taskmgr.exe:perfpage.cpp:PerfPageProc
pub fn perf_page_proc(state: &mut CTaskMgr, msg: u32, wparam: usize, lparam: isize) -> isize {
    match msg {
        WM_INITDIALOG => 0,
        WM_LBUTTONDBLCLK | WM_NCLBUTTONDBLCLK => main_window_proc(state, msg, wparam, lparam),
        WM_TIMER => {
            state.perf.record_sample();
            0
        }
        _ => 0,
    }
}

/// Translates a keystroke through `IDR_ACCELERATORS` and dispatches `WM_COMMAND`.
// PORT-REF: taskmgr.exe:taskmgr.rc:IDR_ACCELERATORS
pub fn handle_accelerator(state: &mut CTaskMgr, vk: u16, ctrl: bool, shift: bool) -> bool {
    for accel in ACCELERATORS {
        if accel.vk == vk && accel.ctrl == ctrl && accel.shift == shift {
            return main_wnd_on_command(state, accel.cmd_id, ctrl);
        }
    }
    false
}
