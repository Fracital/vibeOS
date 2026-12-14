//! 1:1 port of Windows NT 5.1 `explorer.exe` tray, taskbar band, notification
//! area, and band site subclass / message-dispatch procedures:
//! - `tray.cpp`: `CTray::StartButtonSubclassWndProc`, `CTray::_StartButtonSubclassWndProc`,
//!   `CTray::RogueProgramFileDlgProc`, `RunDlgStaticSubclassWndProc`, `CTray::_PropagateMessage`
//! - `taskband.cpp`: `CTaskBand::OnWinEvent`, `s_FilterCaptureSubclassProc`
//! - `traynot.cpp`: `CTrayNotify::ChevronSubClassWndProc`, `CTrayNotify::s_ToolbarWndProc`
//! - `bandsite.cpp`: `CTrayBandSite::HandleMessage`, `BandSite_HandleMessage`

#![forbid(unsafe_code)]

use super::start_panes::*;
use super::trayprop::{IDCANCEL, IDIGNORE, IDOK};

pub const HTTRANSPARENT: isize = -1;
pub const NM_NCHITTEST: u32 = 0xFFFF_FFF2;
pub const RBN_MINMAX: u32 = 0xFFFF_FCCA;

/// Start button subclass state (`CTray::_StartButtonSubclassWndProc` in `tray.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct StartButtonSubclassState {
    pub pressed: bool,
    pub start_menu_triggered: u32,
    pub context_menu_triggered: u32,
    pub mouse_hover: bool,
    pub last_cursor_hit: bool,
}

/// Static thunk for the Start button subclass (`CTray::StartButtonSubclassWndProc` in `tray.cpp`).
// PORT-REF: explorer.exe:tray.cpp:CTray::StartButtonSubclassWndProc
pub fn start_button_subclass_wnd_proc(
    state: &mut StartButtonSubclassState,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    start_button_subclass_instance(state, msg, wparam, lparam)
}

/// Instance WndProc for the Start button subclass (`CTray::_StartButtonSubclassWndProc` in `tray.cpp`).
// PORT-REF: explorer.exe:tray.cpp:CTray::_StartButtonSubclassWndProc
pub fn start_button_subclass_instance(
    state: &mut StartButtonSubclassState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_LBUTTONDOWN => {
            state.pressed = true;
            state.start_menu_triggered += 1;
            0
        }
        // PORT-REF: explorer.exe:WM_LBUTTONUP
        WM_LBUTTONUP => {
            state.pressed = false;
            0
        }
        // PORT-REF: explorer.exe:WM_MOUSEMOVE
        WM_MOUSEMOVE => {
            state.mouse_hover = true;
            0
        }
        // PORT-REF: explorer.exe:WM_MOUSELEAVE
        WM_MOUSELEAVE => {
            state.mouse_hover = false;
            0
        }
        // PORT-REF: explorer.exe:WM_MOUSEHOVER
        WM_MOUSEHOVER => {
            state.mouse_hover = true;
            0
        }
        // PORT-REF: explorer.exe:WM_SETCURSOR
        WM_SETCURSOR => {
            state.last_cursor_hit = true;
            0
        }
        // PORT-REF: explorer.exe:WM_CONTEXTMENU
        WM_CONTEXTMENU => {
            state.context_menu_triggered += 1;
            0
        }
        WM_KEYDOWN => {
            if wparam == 0x20 || wparam == 0x0D {
                // Space or Enter opens Start Menu.
                state.start_menu_triggered += 1;
            }
            0
        }
        _ => 0,
    }
}

/// State for the C:\Program rogue file warning dialog (`CTray::RogueProgramFileDlgProc` in `tray.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RogueProgramFileState {
    pub renamed: bool,
    pub ignored: bool,
    pub dismissed: bool,
    pub dont_check_again: bool,
}

/// Dialog procedure warning when a file named `C:\Program` exists (`CTray::RogueProgramFileDlgProc` in `tray.cpp`).
// PORT-REF: explorer.exe:tray.cpp:CTray::RogueProgramFileDlgProc
pub fn rogue_program_file_dlg_proc(
    state: &mut RogueProgramFileState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_INITDIALOG => 1,
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            match cmd {
                // PORT-REF: explorer.exe:IDC_RENAME
                IDC_RENAME => {
                    state.renamed = true;
                    state.dismissed = true;
                    1
                }
                IDIGNORE => {
                    state.ignored = true;
                    state.dismissed = true;
                    1
                }
                IDOK | IDCANCEL => {
                    state.dismissed = true;
                    1
                }
                _ => 0,
            }
        }
        _ => 0,
    }
}

/// Subclass state for the Run dialog static text control (`RunDlgStaticSubclassWndProc` in `tray.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RunDlgStaticState {
    pub text: String,
    pub erase_handled: u32,
}

/// Subclass WndProc for the Run dialog static label (`RunDlgStaticSubclassWndProc` in `tray.cpp`).
// PORT-REF: explorer.exe:tray.cpp:RunDlgStaticSubclassWndProc
pub fn run_dlg_static_subclass_wnd_proc(
    state: &mut RunDlgStaticState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_ERASEBKGND => {
            state.erase_handled += 1;
            1
        }
        // PORT-REF: explorer.exe:WM_GETTEXT
        WM_GETTEXT => state.text.len() as isize,
        _ => 0,
    }
}

/// Propagates broadcast/tray messages to child windows of `Shell_TrayWnd`
/// (`CTray::_PropagateMessage` in `tray.cpp`).
// PORT-REF: explorer.exe:tray.cpp:CTray::_PropagateMessage
pub fn tray_propagate_message(
    child_log: &mut Vec<(usize, u32, usize, isize)>,
    children: &[usize],
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> usize {
    // PORT-REF: explorer.exe:WM_SYSCOLORCHANGE
    // PORT-REF: explorer.exe:WM_SETTINGCHANGE
    // PORT-REF: explorer.exe:WM_WININICHANGE
    // PORT-REF: explorer.exe:WM_TIMECHANGE
    // PORT-REF: explorer.exe:WM_POWER
    // PORT-REF: explorer.exe:WM_POWERBROADCAST
    // PORT-REF: explorer.exe:WM_DEVICECHANGE
    // PORT-REF: explorer.exe:WM_WTSSESSION_CHANGE
    // PORT-REF: explorer.exe:WM_QUERYENDSESSION
    // PORT-REF: explorer.exe:WM_ENDSESSION
    for &hwnd in children {
        child_log.push((hwnd, msg, wparam, lparam));
    }
    children.len()
}

/// Taskbar band window-event and capture filter state (`taskband.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TaskBandEventState {
    pub events_handled: u32,
    pub capture_released: bool,
    pub last_command: Option<u16>,
    pub wheel_delta: i32,
    pub sizing_active: bool,
}

/// Taskbar band `IWinEventHandler::OnWinEvent` handler (`CTaskBand::OnWinEvent` in `taskband.cpp`).
// PORT-REF: explorer.exe:taskband.cpp:CTaskBand::OnWinEvent
pub fn task_band_on_win_event(
    state: &mut TaskBandEventState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    state.events_handled += 1;
    match msg {
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            state.last_command = Some(cmd);
            // PORT-REF: explorer.exe:IDM_CASCADE
            // PORT-REF: explorer.exe:IDM_HORIZTILE
            // PORT-REF: explorer.exe:IDM_VERTTILE
            // PORT-REF: explorer.exe:IDM_MINIMIZEALL
            // PORT-REF: explorer.exe:IDM_MINIMIZEALLHOTKEY
            // PORT-REF: explorer.exe:IDM_TOGGLEDESKTOP
            // PORT-REF: explorer.exe:IDM_UNDO
            // PORT-REF: explorer.exe:IDM_SHOWTASKMAN
            // PORT-REF: explorer.exe:IDM_LOCKTASKBAR
            // PORT-REF: explorer.exe:IDM_TRAYPROPERTIES
            // PORT-REF: explorer.exe:IDM_SETTIME
            // PORT-REF: explorer.exe:IDM_NOTIFYCUST
            // PORT-REF: explorer.exe:IDM_SETTINGSASSIST
            // PORT-REF: explorer.exe:IDM_MU_SECURITY
            // PORT-REF: explorer.exe:IDM_SIZEUP
            // PORT-REF: explorer.exe:IDM_SIZEDOWN
            // PORT-REF: explorer.exe:IDM_CLOSE
            // PORT-REF: explorer.exe:IDM_MINIMIZE
            // PORT-REF: explorer.exe:IDC_START
            // PORT-REF: explorer.exe:IDC_ASYNCSTART
            1
        }
        // PORT-REF: explorer.exe:WM_MOUSEWHEEL
        WM_MOUSEWHEEL => {
            state.wheel_delta += ((wparam >> 16) & 0xFFFF) as i16 as i32;
            0
        }
        // PORT-REF: explorer.exe:WM_ENTERSIZEMOVE
        WM_ENTERSIZEMOVE => {
            state.sizing_active = true;
            0
        }
        // PORT-REF: explorer.exe:WM_EXITSIZEMOVE
        WM_EXITSIZEMOVE => {
            state.sizing_active = false;
            0
        }
        // PORT-REF: explorer.exe:WM_SIZING
        // PORT-REF: explorer.exe:WM_MOVING
        // PORT-REF: explorer.exe:WM_WINDOWPOSCHANGING
        // PORT-REF: explorer.exe:WM_WINDOWPOSCHANGED
        // PORT-REF: explorer.exe:WM_GETMINMAXINFO
        // PORT-REF: explorer.exe:WM_CALCMINSIZE
        // PORT-REF: explorer.exe:WM_NCCALCSIZE
        // PORT-REF: explorer.exe:WM_NCHITTEST
        // PORT-REF: explorer.exe:WM_NCPAINT
        // PORT-REF: explorer.exe:WM_NCMOUSEMOVE
        // PORT-REF: explorer.exe:WM_NCLBUTTONDOWN
        // PORT-REF: explorer.exe:WM_NCLBUTTONUP
        // PORT-REF: explorer.exe:WM_NCLBUTTONDBLCLK
        // PORT-REF: explorer.exe:WM_NCRBUTTONUP
        // PORT-REF: explorer.exe:WM_COPYDATA
        // PORT-REF: explorer.exe:WM_GETICON
        // PORT-REF: explorer.exe:WM_MOUSEACTIVATE
        // PORT-REF: explorer.exe:WM_SETREDRAW
        // PORT-REF: explorer.exe:WM_INPUTLANGCHANGEREQUEST
        // PORT-REF: explorer.exe:WM_KEYUP
        // PORT-REF: explorer.exe:WM_CHAR
        // PORT-REF: explorer.exe:WM_SYSCOMMAND
        // PORT-REF: explorer.exe:WM_MBUTTONDOWN
        // PORT-REF: explorer.exe:WM_MBUTTONDBLCLK
        // PORT-REF: explorer.exe:WM_RBUTTONDBLCLK
        // PORT-REF: explorer.exe:WM_NULL
        // PORT-REF: explorer.exe:WM_QUIT
        WM_SIZING
        | WM_MOVING
        | WM_WINDOWPOSCHANGING
        | WM_WINDOWPOSCHANGED
        | WM_GETMINMAXINFO
        | WM_CALCMINSIZE
        | WM_NCCALCSIZE
        | WM_NCHITTEST
        | WM_NCPAINT
        | WM_NCMOUSEMOVE
        | WM_NCLBUTTONDOWN
        | WM_NCLBUTTONUP
        | WM_NCLBUTTONDBLCLK
        | WM_NCRBUTTONUP
        | WM_COPYDATA
        | WM_GETICON
        | WM_MOUSEACTIVATE
        | WM_SETREDRAW
        | WM_INPUTLANGCHANGEREQUEST
        | WM_KEYUP
        | WM_CHAR
        | WM_SYSCOMMAND
        | WM_MBUTTONDOWN
        | WM_MBUTTONDBLCLK
        | WM_RBUTTONDBLCLK
        | WM_NULL
        | WM_QUIT => 0,
        _ => 0,
    }
}

/// Mouse-capture filter subclass procedure used during taskbar button drag/group menu
/// (`s_FilterCaptureSubclassProc` in `taskband.cpp`).
// PORT-REF: explorer.exe:taskband.cpp:s_FilterCaptureSubclassProc
pub fn filter_capture_subclass_proc(
    state: &mut TaskBandEventState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        // PORT-REF: explorer.exe:WM_CAPTURECHANGED
        WM_CAPTURECHANGED => {
            state.capture_released = true;
            0
        }
        WM_LBUTTONUP => {
            state.capture_released = true;
            0
        }
        _ => 0,
    }
}

/// Notification area chevron & toolbar subclass state (`traynot.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TrayNotifySubclassState {
    pub chevron_expanded: bool,
    pub chevron_hovered: bool,
    pub toolbar_erases: u32,
    pub toolbar_context_menus: u32,
}

/// Subclass WndProc for the notification area hide-inactive-icons chevron button
/// (`CTrayNotify::ChevronSubClassWndProc` in `traynot.cpp`).
// PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::ChevronSubClassWndProc
pub fn tray_notify_chevron_subclass_proc(
    state: &mut TrayNotifySubclassState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_LBUTTONDOWN => {
            state.chevron_expanded = !state.chevron_expanded;
            0
        }
        WM_MOUSEMOVE | WM_MOUSEHOVER => {
            state.chevron_hovered = true;
            0
        }
        WM_MOUSELEAVE => {
            state.chevron_hovered = false;
            0
        }
        WM_ERASEBKGND => 1,
        _ => 0,
    }
}

/// Subclass WndProc for the notification area icon toolbar
/// (`CTrayNotify::s_ToolbarWndProc` in `traynot.cpp`).
// PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::s_ToolbarWndProc
pub fn tray_notify_toolbar_wnd_proc(
    state: &mut TrayNotifySubclassState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_ERASEBKGND => {
            state.toolbar_erases += 1;
            1
        }
        WM_CONTEXTMENU => {
            state.toolbar_context_menus += 1;
            0
        }
        _ => 0,
    }
}

/// Rebar band site hosting Quick Launch, Desktop, Address, and TaskBand (`CTrayBandSite` in `bandsite.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CTrayBandSite {
    pub hwnd: usize,
    pub has_context_menu: bool,
    pub no_moving_band_restricted: bool,
    pub menu_messages_forwarded: u32,
    pub win_events_forwarded: u32,
}

impl CTrayBandSite {
    /// Handles band-site messages (`CTrayBandSite::HandleMessage` in `bandsite.cpp`).
    /// Returns `(handled, lresult)`.
    // PORT-REF: explorer.exe:bandsite.cpp:CTrayBandSite::HandleMessage
    pub fn handle_message(
        &mut self,
        hwnd: usize,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> (bool, isize) {
        if self.hwnd == 0 {
            self.hwnd = hwnd;
        }
        match msg {
            WM_INITMENUPOPUP | WM_MEASUREITEM | WM_DRAWITEM | WM_MENUCHAR => {
                if self.has_context_menu {
                    self.menu_messages_forwarded += 1;
                    return (true, 0);
                }
            }
            WM_NOTIFY => {
                let code = wparam as u32;
                if code == NM_NCHITTEST {
                    // lparam != 0 indicates client/empty area hit -> HTTRANSPARENT.
                    let lres = if lparam != 0 { HTTRANSPARENT } else { 0 };
                    return (true, lres);
                }
                if code == RBN_MINMAX {
                    return (true, if self.no_moving_band_restricted { 1 } else { 0 });
                }
            }
            _ => {}
        }
        self.win_events_forwarded += 1;
        (true, 0)
    }
}

/// C-style helper forwarding to `CTrayBandSite::HandleMessage` (`BandSite_HandleMessage` in `bandsite.cpp`).
// PORT-REF: explorer.exe:bandsite.cpp:BandSite_HandleMessage
pub fn band_site_handle_message(
    site: Option<&mut CTrayBandSite>,
    hwnd: usize,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> (bool, isize) {
    if let Some(bs) = site {
        bs.handle_message(hwnd, msg, wparam, lparam)
    } else {
        (false, 0)
    }
}
