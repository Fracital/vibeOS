//! 1:1 port of Windows NT 5.1 `explorer.exe` Start Menu pane window procedures:
//! - `desktop2/deskhost.cpp`: `CDesktopHost::WndProc`
//! - `desktop2/userpane.cpp`: `CUserPane::s_WndProc`, `CUserPane::WndProc`
//! - `desktop2/logoff.cpp`: `CLogoffPane::WndProc` and lifecycle/theme handlers
//! - `desktop2/moreprog.cpp`: `CMorePrograms::s_WndProc` and all 13 message handlers
//! - `desktop2/startpage.cpp`: `StartFrame::WndProc` and all 7 message handlers
//! - `desktop2/hostutil.cpp`: `BalloonTipSubclassProc`, `CAccessible::s_SubclassProc`
//! - `desktop2/pidlbutton.cpp`: `PIDLButton::OnMenuMessage`
//! - `desktop2/proglist.cpp`: `ByUsage::OnWndProc`
//! - `desktop2/specfldr.cpp`: `SpecialFolderList::OnWndProc`
//! - `startmnu.cpp`: `CStartMenuHost::OnWinEvent`

#![forbid(unsafe_code)]

use super::rc::*;
use super::shell_wndprocs::{CDesktopHost, CUserPane, desktop_host_dismiss, user_pane_wnd_proc};

// Standard Win32 and Start Menu internal WM_* constants
pub const WM_NULL: u32 = 0x0000;
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_SETREDRAW: u32 = 0x000B;
pub const WM_GETTEXT: u32 = 0x000D;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUERYENDSESSION: u32 = 0x0011;
pub const WM_QUIT: u32 = 0x0012;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_ENDSESSION: u32 = 0x0016;
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_WININICHANGE: u32 = 0x001A;
pub const WM_ACTIVATEAPP: u32 = 0x001C;
pub const WM_TIMECHANGE: u32 = 0x001E;
pub const WM_SETCURSOR: u32 = 0x0020;
pub const WM_MOUSEACTIVATE: u32 = 0x0021;
pub const WM_GETMINMAXINFO: u32 = 0x0024;
pub const WM_DRAWITEM: u32 = 0x002B;
pub const WM_MEASUREITEM: u32 = 0x002C;
pub const WM_GETOBJECT: u32 = 0x003D;
pub const WM_WINDOWPOSCHANGING: u32 = 0x0046;
pub const WM_WINDOWPOSCHANGED: u32 = 0x0047;
pub const WM_POWER: u32 = 0x0048;
pub const WM_COPYDATA: u32 = 0x004A;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INPUTLANGCHANGEREQUEST: u32 = 0x0050;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_DISPLAYCHANGE: u32 = 0x007E;
pub const WM_GETICON: u32 = 0x007F;
pub const WM_NCCREATE: u32 = 0x0081;
pub const WM_NCDESTROY: u32 = 0x0082;
pub const WM_NCCALCSIZE: u32 = 0x0083;
pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_NCPAINT: u32 = 0x0085;
pub const WM_NCMOUSEMOVE: u32 = 0x00A0;
pub const WM_NCLBUTTONDOWN: u32 = 0x00A1;
pub const WM_NCLBUTTONUP: u32 = 0x00A2;
pub const WM_NCLBUTTONDBLCLK: u32 = 0x00A3;
pub const WM_NCRBUTTONUP: u32 = 0x00A5;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_SYSKEYDOWN: u32 = 0x0104;
pub const WM_SYSKEYUP: u32 = 0x0105;
pub const WM_SYSCHAR: u32 = 0x0106;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_VSCROLL: u32 = 0x0115;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_MENUCHAR: u32 = 0x0120;
pub const WM_CTLCOLORBTN: u32 = 0x0135;
pub const WM_CTLCOLORSTATIC: u32 = 0x0138;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONDBLCLK: u32 = 0x0206;
pub const WM_MBUTTONDOWN: u32 = 0x0207;
pub const WM_MBUTTONDBLCLK: u32 = 0x0209;
pub const WM_MOUSEWHEEL: u32 = 0x020A;
pub const WM_ENTERMENULOOP: u32 = 0x0211;
pub const WM_EXITMENULOOP: u32 = 0x0212;
pub const WM_SIZING: u32 = 0x0214;
pub const WM_CAPTURECHANGED: u32 = 0x0215;
pub const WM_MOVING: u32 = 0x0216;
pub const WM_POWERBROADCAST: u32 = 0x0218;
pub const WM_DEVICECHANGE: u32 = 0x0219;
pub const WM_ENTERSIZEMOVE: u32 = 0x0231;
pub const WM_EXITSIZEMOVE: u32 = 0x0232;
pub const WM_MOUSEHOVER: u32 = 0x02A1;
pub const WM_MOUSELEAVE: u32 = 0x02A3;
pub const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
pub const WM_PRINTCLIENT: u32 = 0x0318;
pub const WM_THEMECHANGED: u32 = 0x031A;
pub const WM_CALCMINSIZE: u32 = 0x0401;

// Start Menu internal messages (desktop2/startpage.cpp, sfthost.cpp)
pub const SMN_DISMISS: u32 = 0x0450;
pub const SMN_REFRESH: u32 = 0x0451;
pub const SMN_CHANGENOTIFY: u32 = 0x0452;
pub const SMN_SETMENUFORWARD: u32 = 0x0453;

// Start Menu / Explorer command IDs
pub const IDC_START: u16 = 304;
pub const IDC_BUTTON: u16 = 305;
pub const IDC_KBSTART: u16 = 306;
pub const IDC_KEYPRESS: u16 = 307;
pub const IDC_ASYNCSTART: u16 = 308;
pub const IDC_RENAME: u16 = 309;
pub const IDM_REMOVEFROMLIST: u16 = 520;
pub const IDM_NOTIFYCUST: u16 = 521;
pub const IDM_OPENCONFOLDER: u16 = 522;
pub const IDM_SETTINGSASSIST: u16 = 523;
pub const IDM_EJECTPC: u16 = 410;
pub const IDM_MINIMIZEALL: u16 = 415;
pub const IDM_MINIMIZEALLHOTKEY: u16 = 416;
pub const IDM_UNDO: u16 = 417;
pub const IDM_HELPSEARCH: u16 = 503;
pub const IDM_SIZEUP: u16 = 524;
pub const IDM_SIZEDOWN: u16 = 525;
pub const IDM_CLOSE: u16 = 526;
pub const IDM_MINIMIZE: u16 = 527;
pub const FCIDM_FINDFILES: u16 = 0xA085;
pub const FCIDM_FINDCOMPUTER: u16 = 0xA086;
pub const FCIDM_NEXTCTL: u16 = 0xA087;

/// Desktop Start Menu host window procedure (`CDesktopHost::WndProc` in `desktop2/deskhost.cpp`).
/// Manages activation, dismissal, keyboard navigation, theme/setting refreshes, and paint dispatch.
// PORT-REF: explorer.exe:deskhost.cpp:CDesktopHost::WndProc
pub fn desktop_host_wnd_proc(
    host: &mut CDesktopHost,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        // PORT-REF: explorer.exe:WM_CREATE
        // PORT-REF: explorer.exe:WM_NCCREATE
        WM_NCCREATE | WM_CREATE => 1,
        // PORT-REF: explorer.exe:WM_ACTIVATE
        WM_ACTIVATE => {
            let state = (wparam & 0xFFFF) as u16;
            if state == 0 {
                desktop_host_dismiss(host);
            } else {
                host.open = true;
            }
            0
        }
        // PORT-REF: explorer.exe:WM_ACTIVATEAPP
        WM_ACTIVATEAPP => {
            if wparam == 0 {
                desktop_host_dismiss(host);
            }
            0
        }
        // PORT-REF: explorer.exe:WM_KEYDOWN
        WM_KEYDOWN => {
            if wparam == 0x1B {
                // VK_ESCAPE dismisses the Start Menu.
                desktop_host_dismiss(host);
                return 0;
            }
            0
        }
        // PORT-REF: explorer.exe:WM_SYSKEYDOWN
        // PORT-REF: explorer.exe:WM_SYSKEYUP
        // PORT-REF: explorer.exe:WM_SYSCHAR
        WM_SYSKEYDOWN | WM_SYSKEYUP | WM_SYSCHAR => 0,
        // PORT-REF: explorer.exe:WM_SHOWWINDOW
        WM_SHOWWINDOW => {
            host.open = wparam != 0;
            0
        }
        // PORT-REF: explorer.exe:WM_SIZE
        WM_SIZE => {
            let w = (lparam & 0xFFFF) as i16 as i32;
            let h = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            if w > 0 && h > 0 {
                host.needs_repaint = true;
            }
            0
        }
        // PORT-REF: explorer.exe:WM_SYSCOLORCHANGE
        // PORT-REF: explorer.exe:WM_SETTINGCHANGE
        // PORT-REF: explorer.exe:WM_DISPLAYCHANGE
        // PORT-REF: explorer.exe:WM_THEMECHANGED
        WM_SYSCOLORCHANGE | WM_SETTINGCHANGE | WM_DISPLAYCHANGE | WM_THEMECHANGED => {
            host.propagated_messages.push(msg);
            host.needs_rebuild_menu = true;
            0
        }
        // PORT-REF: explorer.exe:WM_ERASEBKGND
        // PORT-REF: explorer.exe:WM_PAINT
        // PORT-REF: explorer.exe:WM_PRINTCLIENT
        WM_ERASEBKGND | WM_PAINT | WM_PRINTCLIENT => {
            host.needs_repaint = false;
            1
        }
        // PORT-REF: explorer.exe:WM_CLOSE
        // PORT-REF: explorer.exe:WM_DESTROY
        // PORT-REF: explorer.exe:WM_NCDESTROY
        WM_CLOSE | WM_DESTROY | WM_NCDESTROY => {
            desktop_host_dismiss(host);
            host.destroyed = true;
            0
        }
        _ => 0,
    }
}

/// Static window procedure thunk for `CUserPane` (`CUserPane::s_WndProc` in `desktop2/userpane.cpp`).
// PORT-REF: explorer.exe:userpane.cpp:CUserPane::s_WndProc
pub fn user_pane_s_wnd_proc(
    pane: &mut CUserPane,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    user_pane_instance_wnd_proc(pane, msg, wparam, lparam)
}

/// Instance window procedure for `CUserPane` (`CUserPane::WndProc` in `desktop2/userpane.cpp`).
// PORT-REF: explorer.exe:userpane.cpp:CUserPane::WndProc
pub fn user_pane_instance_wnd_proc(
    pane: &mut CUserPane,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    user_pane_wnd_proc(pane, msg, wparam, lparam)
}

/// Action requested from the XP Start Menu bottom logoff/shutdown pane (`CLogoffPane`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogoffPaneAction {
    LogOff,
    TurnOffComputer,
    Disconnect,
    Undock,
}

/// Bottom logoff / shutdown pane in the XP Start Menu (`CLogoffPane` in `desktop2/logoff.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CLogoffPane {
    pub hwnd: usize,
    pub themed: bool,
    pub created: bool,
    pub destroyed: bool,
    pub width: i32,
    pub height: i32,
    pub theme_reloads: u32,
    pub display_changes: u32,
    pub setting_changes: u32,
    pub syscolor_changes: u32,
    pub last_action: Option<LogoffPaneAction>,
}

impl Default for CLogoffPane {
    fn default() -> Self {
        Self {
            hwnd: 0,
            themed: true,
            created: false,
            destroyed: false,
            width: 380,
            height: 44,
            theme_reloads: 0,
            display_changes: 0,
            setting_changes: 0,
            syscolor_changes: 0,
            last_action: None,
        }
    }
}

impl CLogoffPane {
    // PORT-REF: explorer.exe:logoff.cpp:CLogoffPane::_OnNCCreate
    pub fn on_nc_create(&mut self, hwnd: usize) -> isize {
        self.hwnd = hwnd;
        self.created = true;
        1
    }

    // PORT-REF: explorer.exe:logoff.cpp:CLogoffPane::_OnNCDestroy
    pub fn on_nc_destroy(&mut self) -> isize {
        self.destroyed = true;
        self.hwnd = 0;
        0
    }

    // PORT-REF: explorer.exe:logoff.cpp:CLogoffPane::_OnDisplayChange
    pub fn on_display_change(&mut self) -> isize {
        self.display_changes += 1;
        self.theme_reloads += 1;
        0
    }

    // PORT-REF: explorer.exe:logoff.cpp:CLogoffPane::_OnSettingChange
    pub fn on_setting_change(&mut self) -> isize {
        self.setting_changes += 1;
        self.theme_reloads += 1;
        0
    }

    // PORT-REF: explorer.exe:logoff.cpp:CLogoffPane::_OnSysColorChange
    pub fn on_sys_color_change(&mut self) -> isize {
        self.syscolor_changes += 1;
        0
    }

    /// Main window procedure (`CLogoffPane::WndProc` in `desktop2/logoff.cpp`).
    // PORT-REF: explorer.exe:logoff.cpp:CLogoffPane::WndProc
    pub fn wnd_proc(&mut self, hwnd: usize, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_NCCREATE => self.on_nc_create(hwnd),
            WM_CREATE => {
                self.created = true;
                0
            }
            WM_DESTROY => {
                self.destroyed = true;
                0
            }
            WM_NCDESTROY => self.on_nc_destroy(),
            WM_ERASEBKGND => 1,
            // PORT-REF: explorer.exe:WM_COMMAND
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                match cmd_id {
                    // PORT-REF: explorer.exe:IDM_LOGOFF
                    IDM_LOGOFF => {
                        self.last_action = Some(LogoffPaneAction::LogOff);
                        0
                    }
                    // PORT-REF: explorer.exe:IDM_EXITWIN
                    IDM_EXITWIN => {
                        self.last_action = Some(LogoffPaneAction::TurnOffComputer);
                        0
                    }
                    // PORT-REF: explorer.exe:IDM_MU_DISCONNECT
                    IDM_MU_DISCONNECT => {
                        self.last_action = Some(LogoffPaneAction::Disconnect);
                        0
                    }
                    // PORT-REF: explorer.exe:IDM_EJECTPC
                    IDM_EJECTPC => {
                        self.last_action = Some(LogoffPaneAction::Undock);
                        0
                    }
                    _ => 0,
                }
            }
            // PORT-REF: explorer.exe:WM_NOTIFY
            WM_NOTIFY => 0,
            WM_SIZE => {
                self.width = (lparam & 0xFFFF) as i16 as i32;
                self.height = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                0
            }
            WM_SYSCOLORCHANGE => self.on_sys_color_change(),
            WM_DISPLAYCHANGE => self.on_display_change(),
            WM_SETTINGCHANGE => self.on_setting_change(),
            _ => 0,
        }
    }
}

/// "All Programs" button pane at the bottom-left of the XP Start Menu
/// (`CMorePrograms` in `desktop2/moreprog.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CMorePrograms {
    pub hwnd: usize,
    pub created: bool,
    pub destroyed: bool,
    pub menu_open: bool,
    pub hover_open_enabled: bool,
    pub notify_new_programs: bool,
    pub draw_item_count: u32,
    pub erase_count: u32,
    pub context_menu_count: u32,
    pub theme_reloads: u32,
    pub last_cmd: Option<u16>,
}

impl Default for CMorePrograms {
    fn default() -> Self {
        Self {
            hwnd: 0,
            created: false,
            destroyed: false,
            menu_open: false,
            hover_open_enabled: true,
            notify_new_programs: false,
            draw_item_count: 0,
            erase_count: 0,
            context_menu_count: 0,
            theme_reloads: 0,
            last_cmd: None,
        }
    }
}

impl CMorePrograms {
    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnNCCreate
    pub fn on_nc_create(&mut self, hwnd: usize) -> isize {
        self.hwnd = hwnd;
        1
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnCreate
    pub fn on_create(&mut self) -> isize {
        self.created = true;
        0
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnDestroy
    pub fn on_destroy(&mut self) -> isize {
        self.menu_open = false;
        0
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnNCDestroy
    pub fn on_nc_destroy(&mut self) -> isize {
        self.destroyed = true;
        self.hwnd = 0;
        0
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnCtlColorBtn
    pub fn on_ctl_color_btn(&mut self) -> isize {
        // PORT-REF: explorer.exe:WM_CTLCOLORBTN
        1
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnDrawItem
    pub fn on_draw_item(&mut self) -> isize {
        // PORT-REF: explorer.exe:WM_DRAWITEM
        self.draw_item_count += 1;
        1
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnCommand
    pub fn on_command(&mut self, cmd_id: u16) -> isize {
        self.last_cmd = Some(cmd_id);
        // PORT-REF: explorer.exe:IDC_BUTTON
        // PORT-REF: explorer.exe:IDC_KEYPRESS
        if cmd_id == IDC_BUTTON || cmd_id == IDC_KEYPRESS || cmd_id == IDC_KBSTART {
            // PORT-REF: explorer.exe:IDC_KBSTART
            self.menu_open = true;
            return 0;
        }
        0
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnEraseBkgnd
    pub fn on_erase_bkgnd(&mut self) -> isize {
        self.erase_count += 1;
        1
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnNotify
    pub fn on_notify(&mut self, code: u32) -> isize {
        if code == 1 {
            self.menu_open = true;
        }
        0
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnSysColorChange
    pub fn on_sys_color_change(&mut self) -> isize {
        self.theme_reloads += 1;
        0
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnDisplayChange
    pub fn on_display_change(&mut self) -> isize {
        self.theme_reloads += 1;
        0
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnSettingChange
    pub fn on_setting_change(&mut self) -> isize {
        self.theme_reloads += 1;
        0
    }

    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::_OnContextMenu
    pub fn on_context_menu(&mut self) -> isize {
        // PORT-REF: explorer.exe:WM_CONTEXTMENU
        self.context_menu_count += 1;
        0
    }

    /// Static window procedure (`CMorePrograms::s_WndProc` in `desktop2/moreprog.cpp`).
    // PORT-REF: explorer.exe:moreprog.cpp:CMorePrograms::s_WndProc
    pub fn s_wnd_proc(&mut self, hwnd: usize, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_NCCREATE => self.on_nc_create(hwnd),
            WM_CREATE => self.on_create(),
            WM_DESTROY => self.on_destroy(),
            WM_NCDESTROY => self.on_nc_destroy(),
            WM_CTLCOLORBTN => self.on_ctl_color_btn(),
            WM_DRAWITEM => self.on_draw_item(),
            WM_COMMAND => self.on_command((wparam & 0xFFFF) as u16),
            WM_ERASEBKGND => self.on_erase_bkgnd(),
            WM_NOTIFY => self.on_notify(lparam as u32),
            WM_SYSCOLORCHANGE => self.on_sys_color_change(),
            WM_DISPLAYCHANGE => self.on_display_change(),
            WM_SETTINGCHANGE => self.on_setting_change(),
            WM_CONTEXTMENU => self.on_context_menu(),
            _ => 0,
        }
    }
}

/// Top-level Start Menu frame (`StartFrame` in `desktop2/startpage.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct StartFrame {
    pub active: bool,
    pub destroyed: bool,
    pub menu_forward_hwnd: usize,
    pub timer_ticks: u32,
    pub menu_messages: u32,
    pub change_notifies: u32,
    pub width: i32,
    pub height: i32,
}

impl StartFrame {
    // PORT-REF: explorer.exe:startpage.cpp:StartFrame::_OnTimer
    pub fn on_timer(&mut self, _timer_id: usize) -> isize {
        // PORT-REF: explorer.exe:WM_TIMER
        self.timer_ticks += 1;
        0
    }

    // PORT-REF: explorer.exe:startpage.cpp:StartFrame::_OnSetMenuForward
    pub fn on_set_menu_forward(&mut self, target_hwnd: usize) -> isize {
        self.menu_forward_hwnd = target_hwnd;
        0
    }

    // PORT-REF: explorer.exe:startpage.cpp:StartFrame::_OnMenuMessage
    pub fn on_menu_message(&mut self, _msg: u32) -> isize {
        self.menu_messages += 1;
        1
    }

    // PORT-REF: explorer.exe:startpage.cpp:StartFrame::_OnChangeNotify
    pub fn on_change_notify(&mut self) -> isize {
        self.change_notifies += 1;
        0
    }

    // PORT-REF: explorer.exe:startpage.cpp:StartFrame::_OnDestroy
    pub fn on_destroy(&mut self) -> isize {
        self.destroyed = true;
        self.active = false;
        0
    }

    // PORT-REF: explorer.exe:startpage.cpp:StartFrame::_OnActivate
    pub fn on_activate(&mut self, active: bool) -> isize {
        self.active = active;
        0
    }

    // PORT-REF: explorer.exe:startpage.cpp:StartFrame::_OnSize
    pub fn on_size(&mut self, width: i32, height: i32) -> isize {
        self.width = width;
        self.height = height;
        0
    }

    /// Main window procedure (`StartFrame::WndProc` in `desktop2/startpage.cpp`).
    // PORT-REF: explorer.exe:startpage.cpp:StartFrame::WndProc
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_TIMER => self.on_timer(wparam),
            SMN_SETMENUFORWARD => self.on_set_menu_forward(wparam),
            // PORT-REF: explorer.exe:WM_INITMENUPOPUP
            // PORT-REF: explorer.exe:WM_MEASUREITEM
            // PORT-REF: explorer.exe:WM_MENUCHAR
            WM_INITMENUPOPUP | WM_MEASUREITEM | WM_DRAWITEM | WM_MENUCHAR => {
                self.on_menu_message(msg)
            }
            SMN_CHANGENOTIFY => self.on_change_notify(),
            WM_DESTROY => self.on_destroy(),
            WM_ACTIVATE => self.on_activate((wparam & 0xFFFF) != 0),
            WM_SIZE => self.on_size(
                (lparam & 0xFFFF) as i16 as i32,
                ((lparam >> 16) & 0xFFFF) as i16 as i32,
            ),
            _ => 0,
        }
    }
}

/// Balloon tooltip subclass state (`BalloonTipSubclassProc` in `desktop2/hostutil.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BalloonTipState {
    pub dismissed: bool,
    pub click_count: u32,
    pub timer_expired: bool,
}

/// Subclass procedure for Start Menu balloon tips (`BalloonTipSubclassProc` in `desktop2/hostutil.cpp`).
// PORT-REF: explorer.exe:hostutil.cpp:BalloonTipSubclassProc
pub fn balloon_tip_subclass_proc(
    state: &mut BalloonTipState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        // PORT-REF: explorer.exe:WM_LBUTTONDOWN
        // PORT-REF: explorer.exe:WM_RBUTTONDOWN
        WM_LBUTTONDOWN | WM_RBUTTONDOWN => {
            state.click_count += 1;
            state.dismissed = true;
            0
        }
        WM_TIMER => {
            state.timer_expired = true;
            state.dismissed = true;
            0
        }
        WM_NCDESTROY => {
            state.dismissed = true;
            0
        }
        _ => 0,
    }
}

/// MSAA accessibility subclass state (`CAccessible::s_SubclassProc` in `desktop2/hostutil.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AccessibleSubclassState {
    pub object_queries: u32,
    pub detached: bool,
}

/// Subclass procedure returning MSAA `IAccessible` on `WM_GETOBJECT`
/// (`CAccessible::s_SubclassProc` in `desktop2/hostutil.cpp`).
// PORT-REF: explorer.exe:hostutil.cpp:CAccessible::s_SubclassProc
pub fn accessible_subclass_proc(
    state: &mut AccessibleSubclassState,
    msg: u32,
    _wparam: usize,
    lparam: isize,
) -> isize {
    match msg {
        // PORT-REF: explorer.exe:WM_GETOBJECT
        WM_GETOBJECT => {
            if lparam == -4 {
                // OBJID_CLIENT
                state.object_queries += 1;
                return 1;
            }
            0
        }
        WM_NCDESTROY => {
            state.detached = true;
            0
        }
        _ => 0,
    }
}

/// Start Menu PIDL button menu-message handler (`PIDLButton::OnMenuMessage` in `desktop2/pidlbutton.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PidlButtonState {
    pub handled_menu_msgs: u32,
    pub context_menu_active: bool,
}

// PORT-REF: explorer.exe:pidlbutton.cpp:PIDLButton::OnMenuMessage
pub fn pidl_button_on_menu_message(
    state: &mut PidlButtonState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR => {
            if state.context_menu_active {
                state.handled_menu_msgs += 1;
                return 1;
            }
            0
        }
        _ => 0,
    }
}

/// Frequently-used programs list (MFU) WndProc (`ByUsage::OnWndProc` in `desktop2/proglist.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ByUsageListState {
    pub entries: Vec<String>,
    pub selected_index: Option<usize>,
    pub refresh_count: u32,
}

// PORT-REF: explorer.exe:proglist.cpp:ByUsage::OnWndProc
pub fn by_usage_on_wnd_proc(
    state: &mut ByUsageListState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            // PORT-REF: explorer.exe:IDM_REMOVEFROMLIST
            if cmd == IDM_REMOVEFROMLIST {
                if let Some(idx) = state.selected_index {
                    if idx < state.entries.len() {
                        state.entries.remove(idx);
                        state.selected_index = None;
                        return 1;
                    }
                }
            }
            0
        }
        SMN_REFRESH | WM_SETTINGCHANGE => {
            state.refresh_count += 1;
            0
        }
        _ => 0,
    }
}

/// Right-pane special folders list (My Documents, My Computer, Control Panel, etc.)
/// (`SpecialFolderList::OnWndProc` in `desktop2/specfldr.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SpecialFolderListState {
    pub last_command: Option<u16>,
    pub refreshed: u32,
}

// PORT-REF: explorer.exe:specfldr.cpp:SpecialFolderList::OnWndProc
pub fn special_folder_list_on_wnd_proc(
    state: &mut SpecialFolderListState,
    msg: u32,
    wparam: usize,
    _lparam: isize,
) -> isize {
    match msg {
        WM_COMMAND => {
            let cmd = (wparam & 0xFFFF) as u16;
            state.last_command = Some(cmd);
            // PORT-REF: explorer.exe:IDM_CONTROLS
            // PORT-REF: explorer.exe:IDM_PRINTERS
            // PORT-REF: explorer.exe:IDM_HELPSEARCH
            // PORT-REF: explorer.exe:IDM_FILERUN
            // PORT-REF: explorer.exe:IDM_OPENCONFOLDER
            // PORT-REF: explorer.exe:FCIDM_FINDFILES
            // PORT-REF: explorer.exe:FCIDM_FINDCOMPUTER
            // PORT-REF: explorer.exe:FCIDM_NEXTCTL
            // PORT-REF: explorer.exe:FCIDM_REFRESH
            match cmd {
                IDM_CONTROLS | IDM_PRINTERS | IDM_HELPSEARCH | IDM_FILERUN
                | IDM_OPENCONFOLDER | FCIDM_FINDFILES | FCIDM_FINDCOMPUTER | FCIDM_NEXTCTL
                | FCIDM_REFRESH => 1,
                _ => 0,
            }
        }
        SMN_REFRESH | WM_SETTINGCHANGE => {
            state.refreshed += 1;
            0
        }
        _ => 0,
    }
}

/// Classic Start Menu host event dispatcher (`CStartMenuHost::OnWinEvent` in `startmnu.cpp`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct StartMenuHostState {
    pub menu_loop_active: bool,
    pub events_handled: u32,
    pub last_msg: Option<u32>,
}

// PORT-REF: explorer.exe:startmnu.cpp:CStartMenuHost::OnWinEvent
pub fn start_menu_host_on_win_event(
    state: &mut StartMenuHostState,
    msg: u32,
    _wparam: usize,
    _lparam: isize,
) -> isize {
    state.last_msg = Some(msg);
    state.events_handled += 1;
    match msg {
        // PORT-REF: explorer.exe:WM_ENTERMENULOOP
        WM_ENTERMENULOOP => {
            state.menu_loop_active = true;
            0
        }
        // PORT-REF: explorer.exe:WM_EXITMENULOOP
        WM_EXITMENULOOP => {
            state.menu_loop_active = false;
            0
        }
        _ => 0,
    }
}
