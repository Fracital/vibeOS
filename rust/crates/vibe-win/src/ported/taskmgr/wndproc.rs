//! 1:1 port of `taskmgr.exe` window procedures and command dispatch
//! (`main.cpp:MainWindowProc`/`MainWnd_OnCommand`,
//! `procpage.cpp:ProcPageProc`/`CProcPage::HandleWMCOMMAND`,
//! `taskpage.cpp:TaskPageProc`/`CTaskPage::HandleWMCOMMAND`,
//! `perfpage.cpp:PerfPageProc`).

use super::rc::*;
use super::state::*;

// Standard Win32 message IDs
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_MOVE: u32 = 0x0003;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_ENDSESSION: u32 = 0x0016;
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_GETMINMAXINFO: u32 = 0x0024;
pub const WM_DRAWITEM: u32 = 0x002B;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_NCDESTROY: u32 = 0x0082;
pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_NCLBUTTONDBLCLK: u32 = 0x00A3;
pub const WM_NCRBUTTONDOWN: u32 = 0x00A4;
pub const WM_NCRBUTTONUP: u32 = 0x00A5;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_VSCROLL: u32 = 0x0115;
pub const WM_INITMENU: u32 = 0x0116;
pub const WM_MENUSELECT: u32 = 0x011F;
pub const WM_CTLCOLORBTN: u32 = 0x0135;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_PRINTCLIENT: u32 = 0x0318;
pub const PWM_TRAYICON: u32 = 0x040A;
pub const PWM_ACTIVATE: u32 = 0x040B;

// Notification codes
pub const LVN_COLUMNCLICK: u32 = 0xFFFF_FF94; // (0U - 108U)
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // (0U - 551U)

/// Main dialog window procedure (`MainWindowProc` in `main.cpp`).
// PORT-REF: taskmgr.exe:main.cpp:MainWindowProc
pub fn main_window_proc(state: &mut CTaskMgr, msg: u32, wparam: usize, lparam: isize) -> isize {
    match msg {
        // PORT-REF: taskmgr.exe:WM_INITDIALOG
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
        // PORT-REF: taskmgr.exe:WM_COMMAND
        WM_COMMAND => {
            let cmd_id = (wparam & 0xFFFF) as u16;
            let ctrl_down = ((wparam >> 16) & 0x0008) != 0;
            if main_wnd_on_command(state, cmd_id, ctrl_down) {
                0
            } else {
                1
            }
        }
        // PORT-REF: taskmgr.exe:WM_TIMER
        WM_TIMER => {
            let ctrl_held = lparam != 0;
            state.on_timer(ctrl_held);
            0
        }
        // PORT-REF: taskmgr.exe:WM_MOVE
        WM_MOVE => {
            let x = (lparam & 0xFFFF) as i16 as i32;
            let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            if !state.is_minimized {
                let (l, t, r, b) = state.options.window_rect;
                let w = r - l;
                let h = b - t;
                state.options.window_rect = (x, y, x + w, y + h);
            }
            0
        }
        // PORT-REF: taskmgr.exe:WM_SIZE
        WM_SIZE => {
            let width = (lparam & 0xFFFF) as i32;
            let height = ((lparam >> 16) & 0xFFFF) as i32;
            if !state.is_minimized && width > 0 && height > 0 {
                let (l, t, _, _) = state.options.window_rect;
                state.options.window_rect = (l, t, l + width, t + height);
            }
            0
        }
        // PORT-REF: taskmgr.exe:WM_GETMINMAXINFO
        WM_GETMINMAXINFO => {
            // Minimum tracking size enforced by Task Manager (394x424 in normal mode,
            // smaller in no-title footprint mode).
            if state.options.no_title { 100 } else { 394 }
        }
        // PORT-REF: taskmgr.exe:WM_SHOWWINDOW
        WM_SHOWWINDOW => {
            state.is_hidden = wparam == 0;
            0
        }
        // PORT-REF: taskmgr.exe:WM_INITMENU
        WM_INITMENU => {
            state.update_status_bar();
            0
        }
        // PORT-REF: taskmgr.exe:WM_ENDSESSION
        WM_ENDSESSION => {
            if wparam != 0 {
                state.is_closed = true;
                state.pending_actions.push(TaskMgrAction::KillTimer);
            }
            0
        }
        // PORT-REF: taskmgr.exe:WM_SETTINGCHANGE
        // PORT-REF: taskmgr.exe:WM_SYSCOLORCHANGE
        WM_SETTINGCHANGE | WM_SYSCOLORCHANGE => {
            state.on_timer(false);
            0
        }
        // PORT-REF: taskmgr.exe:WM_NCHITTEST
        WM_NCHITTEST => {
            // In no-title footprint mode, client-area drags act as HTCAPTION (2).
            if state.options.no_title { 2 } else { 1 }
        }
        // PORT-REF: taskmgr.exe:WM_PAINT
        // PORT-REF: taskmgr.exe:WM_PRINTCLIENT
        WM_PAINT | WM_PRINTCLIENT => 0,
        // PORT-REF: taskmgr.exe:WM_VSCROLL
        WM_VSCROLL => 0,
        // PORT-REF: taskmgr.exe:WM_CTLCOLORBTN
        // PORT-REF: taskmgr.exe:WM_DRAWITEM
        WM_CTLCOLORBTN | WM_DRAWITEM => 1,
        // PORT-REF: taskmgr.exe:WM_LBUTTONDOWN
        // PORT-REF: taskmgr.exe:WM_LBUTTONUP
        WM_LBUTTONDOWN | WM_LBUTTONUP => 0,
        // PORT-REF: taskmgr.exe:PWM_ACTIVATE
        PWM_ACTIVATE => {
            state.is_minimized = false;
            state.is_hidden = false;
            state.pending_actions.push(TaskMgrAction::RestoreWindow);
            PWM_ACTIVATE as isize
        }
        // PORT-REF: taskmgr.exe:PWM_TRAYICON
        PWM_TRAYICON => {
            let mouse_msg = lparam as u32;
            if mouse_msg == WM_LBUTTONDBLCLK {
                main_wnd_on_command(state, IDM_RESTORETASKMAN, false);
                1
            } else if mouse_msg == WM_RBUTTONUP {
                state.pending_actions.push(TaskMgrAction::RestoreWindow);
                1
            } else {
                0
            }
        }
        // PORT-REF: taskmgr.exe:WM_FINDPROC
        WM_FINDPROC => {
            // PORT-REF: taskmgr.exe:main.cpp:MainWindowProc
            let tid = wparam as u32;
            let pid = lparam as u32;
            if !state.find_and_select_process(tid, pid) {
                state.pending_actions.push(TaskMgrAction::Beep);
            }
            1
        }
        // PORT-REF: taskmgr.exe:WM_MENUSELECT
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
        // PORT-REF: taskmgr.exe:WM_CONTEXTMENU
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
        // PORT-REF: taskmgr.exe:WM_NOTIFY
        WM_NOTIFY => {
            let ctl_id = (wparam & 0xFFFF) as u16;
            let code = ((wparam >> 16) & 0xFFFF) as u32;
            if ctl_id == IDC_TABS && code == (TCN_SELCHANGE & 0xFFFF) {
                // PORT-REF: taskmgr.exe:IDC_TABS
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
        // PORT-REF: taskmgr.exe:WM_LBUTTONDBLCLK
        // PORT-REF: taskmgr.exe:WM_NCLBUTTONDBLCLK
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
        // PORT-REF: taskmgr.exe:WM_CLOSE
        // PORT-REF: taskmgr.exe:WM_DESTROY
        // PORT-REF: taskmgr.exe:WM_NCDESTROY
        WM_CLOSE | WM_DESTROY | WM_NCDESTROY => {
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
        // PORT-REF: taskmgr.exe:IDM_HIDE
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
        // PORT-REF: taskmgr.exe:IDM_HELP
        IDM_HELP => {
            state.pending_actions.push(TaskMgrAction::ShowHelp);
            true
        }
        // PORT-REF: taskmgr.exe:IDCANCEL
        // PORT-REF: taskmgr.exe:IDM_EXIT
        IDCANCEL | IDM_EXIT => {
            state.is_closed = true;
            state.pending_actions.push(TaskMgrAction::KillTimer);
            state.pending_actions.push(TaskMgrAction::Exit);
            true
        }
        // PORT-REF: taskmgr.exe:IDM_RESTORETASKMAN
        IDM_RESTORETASKMAN => {
            state.is_minimized = false;
            state.is_hidden = false;
            state.pending_actions.push(TaskMgrAction::RestoreWindow);
            true
        }
        // PORT-REF: taskmgr.exe:IDC_SWITCHTO
        // PORT-REF: taskmgr.exe:IDC_BRINGTOFRONT
        // PORT-REF: taskmgr.exe:IDC_ENDTASK
        IDC_SWITCHTO | IDC_BRINGTOFRONT | IDC_ENDTASK => match state.options.current_page {
            TaskMgrPage::Processes => proc_page_on_command(state, cmd_id),
            TaskMgrPage::Applications => task_page_on_command(state, cmd_id, ctrl_down),
            _ => false,
        },
        // PORT-REF: taskmgr.exe:IDC_NEXTTAB
        IDC_NEXTTAB => {
            state.cycle_tab(1);
            true
        }
        // PORT-REF: taskmgr.exe:IDC_PREVTAB
        IDC_PREVTAB => {
            state.cycle_tab(-1);
            true
        }
        // PORT-REF: taskmgr.exe:IDM_ALWAYSONTOP
        IDM_ALWAYSONTOP => {
            state.options.always_on_top = !state.options.always_on_top;
            state
                .pending_actions
                .push(TaskMgrAction::SetTopmost(state.options.always_on_top));
            true
        }
        // PORT-REF: taskmgr.exe:IDM_HIDEWHENMIN
        IDM_HIDEWHENMIN => {
            state.options.hide_when_min = !state.options.hide_when_min;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_MINIMIZEONUSE
        IDM_MINIMIZEONUSE => {
            state.options.minimize_on_use = !state.options.minimize_on_use;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_NOTITLE
        IDM_NOTITLE => {
            state.options.no_title = !state.options.no_title;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_SHOW16BIT
        IDM_SHOW16BIT => {
            state.options.show_16bit = !state.options.show_16bit;
            state.on_timer(false);
            true
        }
        // PORT-REF: taskmgr.exe:IDM_SHOWDOMAINNAMES
        IDM_SHOWDOMAINNAMES => {
            state.options.show_domain_names = !state.options.show_domain_names;
            state.on_timer(false);
            true
        }
        // PORT-REF: taskmgr.exe:IDM_HIBERNATE
        // PORT-REF: taskmgr.exe:IDM_SHUTDOWN
        // PORT-REF: taskmgr.exe:IDM_STANDBY
        // PORT-REF: taskmgr.exe:IDM_RESTART
        // PORT-REF: taskmgr.exe:IDM_LOGOFF_CURRENTUSER
        // PORT-REF: taskmgr.exe:IDM_SWITCHUSER
        // PORT-REF: taskmgr.exe:IDM_DISCONNECT_CURRENTUSER
        // PORT-REF: taskmgr.exe:IDM_EJECT
        // PORT-REF: taskmgr.exe:IDM_LOCKWORKSTATION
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
        // PORT-REF: taskmgr.exe:IDM_KERNELTIMES
        IDM_KERNELTIMES => {
            state.options.kernel_times = !state.options.kernel_times;
            state.on_timer(false);
            true
        }
        // PORT-REF: taskmgr.exe:IDM_RUN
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
        // PORT-REF: taskmgr.exe:IDM_LARGEICONS
        // PORT-REF: taskmgr.exe:IDM_SMALLICONS
        // PORT-REF: taskmgr.exe:IDM_DETAILS
        IDM_LARGEICONS | IDM_SMALLICONS | IDM_DETAILS => {
            if let Some(vm) = ViewMode::from_cmd(cmd_id) {
                state.options.view_mode = vm;
                state.on_timer(false);
                true
            } else {
                false
            }
        }
        // PORT-REF: taskmgr.exe:IDM_TASK_CASCADE
        // PORT-REF: taskmgr.exe:IDM_TASK_MINIMIZE
        // PORT-REF: taskmgr.exe:IDM_TASK_MAXIMIZE
        // PORT-REF: taskmgr.exe:IDM_TASK_TILEHORZ
        // PORT-REF: taskmgr.exe:IDM_TASK_TILEVERT
        // PORT-REF: taskmgr.exe:IDM_TASK_BRINGTOFRONT
        // PORT-REF: taskmgr.exe:IDM_TASK_SWITCHTO
        // PORT-REF: taskmgr.exe:IDM_TASK_ENDTASK
        // PORT-REF: taskmgr.exe:IDM_TASK_FINDPROCESS
        IDM_TASK_CASCADE
        | IDM_TASK_MINIMIZE
        | IDM_TASK_MAXIMIZE
        | IDM_TASK_TILEHORZ
        | IDM_TASK_TILEVERT
        | IDM_TASK_BRINGTOFRONT
        | IDM_TASK_SWITCHTO
        | IDM_TASK_ENDTASK
        | IDM_TASK_FINDPROCESS => task_page_on_command(state, cmd_id, ctrl_down),
        // PORT-REF: taskmgr.exe:IDM_PROCCOLS
        IDM_PROCCOLS => {
            state
                .pending_actions
                .push(TaskMgrAction::OpenSelectColumnsDialog(TaskMgrPage::Processes));
            true
        }
        // PORT-REF: taskmgr.exe:IDM_NETCOL
        IDM_NETCOL => {
            state
                .pending_actions
                .push(TaskMgrAction::OpenSelectColumnsDialog(
                    TaskMgrPage::Networking,
                ));
            true
        }
        // PORT-REF: taskmgr.exe:IDM_USERCOLS
        IDM_USERCOLS => {
            state
                .pending_actions
                .push(TaskMgrAction::OpenSelectColumnsDialog(TaskMgrPage::Users));
            true
        }
        // PORT-REF: taskmgr.exe:IDM_ALLCPUS
        // PORT-REF: taskmgr.exe:IDM_MULTIGRAPH
        IDM_ALLCPUS | IDM_MULTIGRAPH => {
            if let Some(mode) = CpuHistMode::from_cmd(cmd_id) {
                state.options.cpu_hist_mode = mode;
                state.on_timer(false);
                true
            } else {
                false
            }
        }
        // PORT-REF: taskmgr.exe:IDM_REFRESH
        IDM_REFRESH => {
            state.on_timer(false);
            true
        }
        // PORT-REF: taskmgr.exe:IDM_SHOWALLDATA
        IDM_SHOWALLDATA => {
            state.options.net_show_all = !state.options.net_show_all;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_TABALWAYSACTIVE
        IDM_TABALWAYSACTIVE => {
            state.options.tab_always_active = !state.options.tab_always_active;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_BYTESSENT
        IDM_BYTESSENT => {
            state.options.graph_bytes_sent = !state.options.graph_bytes_sent;
            state.on_timer(false);
            true
        }
        // PORT-REF: taskmgr.exe:IDM_BYTESRECEIVED
        IDM_BYTESRECEIVED => {
            state.options.graph_bytes_received = !state.options.graph_bytes_received;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_BYTESTOTAL
        IDM_BYTESTOTAL => {
            state.options.graph_bytes_total = !state.options.graph_bytes_total;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_NETRESET
        IDM_NETRESET => {
            for adapter in &mut state.adapters {
                adapter.bytes_sent = 0;
                adapter.bytes_received = 0;
            }
            state.on_timer(false);
            true
        }
        // PORT-REF: taskmgr.exe:IDM_SHOWSCALE
        IDM_SHOWSCALE => {
            state.options.show_scale = !state.options.show_scale;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_AUTOSIZE
        IDM_AUTOSIZE => {
            state.options.auto_size = !state.options.auto_size;
            true
        }
        // PORT-REF: taskmgr.exe:IDM_HIGH
        // PORT-REF: taskmgr.exe:IDM_NORMAL
        // PORT-REF: taskmgr.exe:IDM_LOW
        // PORT-REF: taskmgr.exe:IDM_PAUSED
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
        // PORT-REF: taskmgr.exe:IDM_ABOUT
        IDM_ABOUT => {
            state.pending_actions.push(TaskMgrAction::ShowAboutDialog);
            true
        }
        // Process page commands forwarded directly when dispatched through main WndProc.
        // PORT-REF: taskmgr.exe:IDC_TERMINATE
        // PORT-REF: taskmgr.exe:IDC_DEBUG
        // PORT-REF: taskmgr.exe:IDC_SHOWALL
        // PORT-REF: taskmgr.exe:IDM_PROC_TERMINATE
        // PORT-REF: taskmgr.exe:IDM_ENDTREE
        // PORT-REF: taskmgr.exe:IDM_PROC_DEBUG
        // PORT-REF: taskmgr.exe:IDM_AFFINITY
        // PORT-REF: taskmgr.exe:IDM_PROC_REALTIME
        // PORT-REF: taskmgr.exe:IDM_PROC_HIGH
        // PORT-REF: taskmgr.exe:IDM_PROC_ABOVENORMAL
        // PORT-REF: taskmgr.exe:IDM_PROC_NORMAL
        // PORT-REF: taskmgr.exe:IDM_PROC_BELOWNORMAL
        // PORT-REF: taskmgr.exe:IDM_PROC_LOW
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
        // PORT-REF: taskmgr.exe:IDC_TILEHORZ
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
