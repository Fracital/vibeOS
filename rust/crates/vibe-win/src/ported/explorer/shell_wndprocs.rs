//! NT 5.1 `explorer.exe` child window procedures (`CClockCtl`, `CTrayNotify`,
//! `CTaskBand`, `CDesktopHost`, `CUserPane`) and modern Windows 7/10/11
//! `TaskbarFrame`, `ShellExperienceHost`, and `StartMenuExperienceHost`
//! extensions.

#![forbid(unsafe_code)]

use super::rc::{
    WM_COMMAND, WM_COPYDATA, WM_CREATE, WM_DESTROY, WM_SIZE, WM_USER,
};
use super::tray::{TrayAction, TrayRect};

// ---------------------------------------------------------------------------
// Win32 & Explorer message / notification constants
// ---------------------------------------------------------------------------

pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_SETREDRAW: u32 = 0x000B;
pub const WM_GETTEXT: u32 = 0x000D;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_SHOWWINDOW: u32 = 0x0018;
pub const WM_WININICHANGE: u32 = 0x001A;
pub const WM_SETTINGCHANGE: u32 = WM_WININICHANGE;
pub const WM_ACTIVATEAPP: u32 = 0x001C;
pub const WM_TIMECHANGE: u32 = 0x001E;
pub const WM_SETCURSOR: u32 = 0x0020;
pub const WM_MOUSEACTIVATE: u32 = 0x0021;
pub const WM_DRAWITEM: u32 = 0x002B;
pub const WM_WINDOWPOSCHANGED: u32 = 0x0047;
pub const WM_POWER: u32 = 0x0048;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_DISPLAYCHANGE: u32 = 0x007E;
pub const WM_NCCREATE: u32 = 0x0081;
pub const WM_NCDESTROY: u32 = 0x0082;
pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_SYSKEYDOWN: u32 = 0x0104;
pub const WM_SYSKEYUP: u32 = 0x0105;
pub const WM_SYSCHAR: u32 = 0x0106;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_VSCROLL: u32 = 0x0115;
pub const WM_CTLCOLORSTATIC: u32 = 0x0138;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_MBUTTONDOWN: u32 = 0x0207;
pub const WM_POWERBROADCAST: u32 = 0x0218;
pub const WM_PRINTCLIENT: u32 = 0x0318;
pub const WM_THEMECHANGED: u32 = 0x031A;
pub const WM_APP: u32 = 0x8000;

pub const HTTRANSPARENT: isize = -1;
pub const HTCLIENT: isize = 1;
pub const HTHSCROLL: isize = 6;
pub const HTVSCROLL: isize = 7;
pub const MA_NOACTIVATE: isize = 3;
pub const WA_INACTIVE: u16 = 0;
pub const PWR_CRITICALRESUME: usize = 3;
pub const SC_SCREENSAVE: usize = 0xF140;
pub const SPI_SETNONCLIENTMETRICS: usize = 0x002A;
pub const SPI_SETICONTITLELOGFONT: usize = 0x0022;
pub const SPI_ICONVERTICALSPACING: usize = 0x0018;
pub const TTN_NEEDTEXT: u32 = 0xFFFF_FDF8; // (TTN_FIRST - 0) = -520

// PORT-REF: explorer.exe:trayclok.h:WM_CALCMINSIZE
pub const WM_CALCMINSIZE: u32 = WM_USER + 100;
// PORT-REF: explorer.exe:trayclok.h:TCM_RESET
pub const TCM_RESET: u32 = WM_USER + 101;

// PORT-REF: explorer.exe:traynot.h:TNM_GETCLOCK
pub const TNM_GETCLOCK: u32 = WM_USER + 1;
// PORT-REF: explorer.exe:traynot.h:TNM_HIDECLOCK
pub const TNM_HIDECLOCK: u32 = WM_USER + 2;
// PORT-REF: explorer.exe:traynot.h:TNM_TRAYHIDE
pub const TNM_TRAYHIDE: u32 = WM_USER + 3;
// PORT-REF: explorer.exe:traynot.h:TNM_TRAYPOSCHANGED
pub const TNM_TRAYPOSCHANGED: u32 = WM_USER + 4;
// PORT-REF: explorer.exe:traynot.h:TNM_ASYNCINFOTIP
pub const TNM_ASYNCINFOTIP: u32 = WM_USER + 5;
// PORT-REF: explorer.exe:traynot.h:TNM_ASYNCINFOTIPPOS
pub const TNM_ASYNCINFOTIPPOS: u32 = WM_USER + 6;
// PORT-REF: explorer.exe:traynot.h:TNM_RUDEAPP
pub const TNM_RUDEAPP: u32 = WM_USER + 7;
// PORT-REF: explorer.exe:traynot.h:TNM_SAVESTATE
pub const TNM_SAVESTATE: u32 = WM_USER + 8;
// PORT-REF: explorer.exe:traynot.h:TNM_NOTIFY
pub const TNM_NOTIFY: u32 = WM_USER + 9;
// PORT-REF: explorer.exe:traynot.h:TNM_STARTUPAPPSLAUNCHED
pub const TNM_STARTUPAPPSLAUNCHED: u32 = WM_USER + 10;
// PORT-REF: explorer.exe:traynot.h:TNM_ENABLEUSERTRACKINGINFOTIPS
pub const TNM_ENABLEUSERTRACKINGINFOTIPS: u32 = WM_USER + 11;
// PORT-REF: explorer.exe:traynot.h:TNM_ICONDEMOTETIMER
pub const TNM_ICONDEMOTETIMER: u32 = WM_USER + 61;
// PORT-REF: explorer.exe:traynot.h:TNM_INFOTIPTIMER
pub const TNM_INFOTIPTIMER: u32 = WM_USER + 62;
// PORT-REF: explorer.exe:traynot.h:TNM_UPDATEVERTICAL
pub const TNM_UPDATEVERTICAL: u32 = WM_USER + 63;
// PORT-REF: explorer.exe:traynot.h:TNM_WORKSTATIONLOCKED
pub const TNM_WORKSTATIONLOCKED: u32 = WM_USER + 64;
// PORT-REF: explorer.exe:traynot.h:TNM_SHOWTRAYBALLOON
pub const TNM_SHOWTRAYBALLOON: u32 = WM_USER + 90;

// PORT-REF: explorer.exe:traynot.cpp:TID_DEMOTEDMENU
pub const TID_DEMOTEDMENU: usize = 2;
pub const TID_BALLOONPOP: usize = 3;
pub const TID_BALLOONPOPWAIT: usize = 4;
pub const TID_BALLOONSHOW: usize = 5;
pub const TID_RUDEAPPHIDE: usize = 6;

// Shell_NotifyIcon messages and flags (shellapi.h)
pub const NIM_ADD: u32 = 0x0000_0000;
pub const NIM_MODIFY: u32 = 0x0000_0001;
pub const NIM_DELETE: u32 = 0x0000_0002;
pub const NIM_SETFOCUS: u32 = 0x0000_0003;
pub const NIM_SETVERSION: u32 = 0x0000_0004;

pub const NIF_MESSAGE: u32 = 0x0000_0001;
pub const NIF_ICON: u32 = 0x0000_0002;
pub const NIF_TIP: u32 = 0x0000_0004;
pub const NIF_STATE: u32 = 0x0000_0008;
pub const NIF_INFO: u32 = 0x0000_0010;

pub const NIS_HIDDEN: u32 = 0x0000_0001;
pub const NIS_SHAREDICON: u32 = 0x0000_0002;

pub const NIIF_NONE: u32 = 0x0000_0000;
pub const NIIF_INFO: u32 = 0x0000_0001;
pub const NIIF_WARNING: u32 = 0x0000_0002;
pub const NIIF_ERROR: u32 = 0x0000_0003;
pub const NIIF_NOSOUND: u32 = 0x0000_0010;

pub const NIN_BALLOONSHOW: u32 = WM_USER + 2;
pub const NIN_BALLOONHIDE: u32 = WM_USER + 3;
pub const NIN_BALLOONTIMEOUT: u32 = WM_USER + 4;
pub const NIN_BALLOONUSERCLICK: u32 = WM_USER + 5;

// PORT-REF: explorer.exe:trayp.h:TBC_SETACTIVEALT
pub const TBC_SETACTIVEALT: u32 = WM_USER + 50;
pub const TBC_VERIFYBUTTONHEIGHT: u32 = WM_USER + 51;
pub const TBC_CANMINIMIZEALL: u32 = WM_USER + 52;
pub const TBC_MINIMIZEALL: u32 = WM_USER + 53;
pub const TBC_WARNNODROP: u32 = WM_USER + 54;
pub const TBC_SETPREVFOCUS: u32 = WM_USER + 55;
pub const TBC_FREEPOPUPMENUS: u32 = WM_USER + 56;
pub const TBC_SYSMENUCOUNT: u32 = WM_USER + 57;
pub const TBC_CHANGENOTIFY: u32 = WM_USER + 58;
pub const TBC_POSTEDRCLICK: u32 = WM_USER + 59;
pub const TBC_MARKFULLSCREEN: u32 = WM_USER + 60;
pub const TBC_TASKTAB: u32 = WM_USER + 61;
pub const TBC_BUTTONHEIGHT: u32 = WM_USER + 62;

// PORT-REF: explorer.exe:taskband.cpp:TIF_RENDERFLASHED
pub const TIF_RENDERFLASHED: u32 = 0x0000_0001;
pub const TIF_SHOULDTIP: u32 = 0x0000_0002;
pub const TIF_ACTIVATEALT: u32 = 0x0000_0004;
pub const TIF_EVERACTIVEALT: u32 = 0x0000_0008;
pub const TIF_FLASHING: u32 = 0x0000_0010;
pub const TIF_TRANSPARENT: u32 = 0x0000_0020;
pub const TIF_CHECKED: u32 = 0x0000_0040;
pub const TIF_ISGLOMMING: u32 = 0x0000_0080;
pub const TIF_NEEDSREDRAW: u32 = 0x0000_0100;

// PORT-REF: explorer.exe:taskband.cpp:IDT_SYSMENU
pub const IDT_SYSMENU: usize = 2;
pub const IDT_ASYNCANIMATION: usize = 3;
pub const IDT_REDRAW: usize = 4;
pub const IDT_RECHECKRUDEAPP1: usize = 5;
pub const IDT_RECHECKRUDEAPP5: usize = 9;

// PORT-REF: explorer.exe:taskband.cpp:GLOM_OLDEST
pub const GLOM_OLDEST: i32 = 0;
pub const GLOM_BIGGEST: i32 = 1;
pub const GLOM_SIZE: i32 = 2;

// Shell hook codes (winuser.h)
pub const HSHELL_WINDOWCREATED: i32 = 1;
pub const HSHELL_WINDOWDESTROYED: i32 = 2;
pub const HSHELL_ACTIVATESHELLWINDOW: i32 = 3;
pub const HSHELL_WINDOWACTIVATED: i32 = 4;
pub const HSHELL_GETMINRECT: i32 = 5;
pub const HSHELL_REDRAW: i32 = 6;
pub const HSHELL_TASKMAN: i32 = 7;
pub const HSHELL_LANGUAGE: i32 = 8;
pub const HSHELL_SYSMENU: i32 = 9;
pub const HSHELL_ENDTASK: i32 = 10;
pub const HSHELL_ACCESSIBILITYSTATE: i32 = 11;
pub const HSHELL_APPCOMMAND: i32 = 12;
pub const HSHELL_WINDOWREPLACED: i32 = 13;
pub const HSHELL_WINDOWREPLACING: i32 = 14;
pub const HSHELL_HIGHBIT: i32 = 0x8000;
pub const HSHELL_FLASH: i32 = HSHELL_REDRAW | HSHELL_HIGHBIT;
pub const HSHELL_RUDEAPPACTIVATED: i32 = HSHELL_WINDOWACTIVATED | HSHELL_HIGHBIT;

// FlashWindowEx flags (winuser.h)
pub const FLASHW_STOP: u32 = 0x0000_0000;
pub const FLASHW_CAPTION: u32 = 0x0000_0001;
pub const FLASHW_TRAY: u32 = 0x0000_0002;
pub const FLASHW_ALL: u32 = FLASHW_CAPTION | FLASHW_TRAY;
pub const FLASHW_TIMER: u32 = 0x0000_0004;
pub const FLASHW_TIMERNOFG: u32 = 0x0000_000C;

// PORT-REF: explorer.exe:desktop2/deskhost.h:WC_DV2
pub const CLASS_DESKTOP_HOST: &str = "DV2ControlHost";
// PORT-REF: explorer.exe:desktop2/deskhost.h:DHM_DISMISS
pub const DHM_DISMISS: u32 = WM_APP;
pub const IDT_MENUCHANGESEL: usize = 1;

// PORT-REF: explorer.exe:desktop2.h:SMN_FIRST
pub const SMN_FIRST: u32 = 200;
pub const SMN_INITIALUPDATE: u32 = SMN_FIRST;
pub const SMN_APPLYREGION: u32 = SMN_FIRST + 1;
pub const SMN_HAVENEWITEMS: u32 = SMN_FIRST + 2;
pub const SMN_MODIFYSMINFO: u32 = SMN_FIRST + 3;
pub const SMN_COMMANDINVOKED: u32 = SMN_FIRST + 4;
pub const SMN_FILTEROPTIONS: u32 = SMN_FIRST + 5;
pub const SMN_GETMINSIZE: u32 = SMN_FIRST + 6;
pub const SMN_SEENNEWITEMS: u32 = SMN_FIRST + 7;
pub const SMN_TRACKSHELLMENU: u32 = SMN_FIRST + 8;
pub const SMN_NEEDREPAINT: u32 = SMN_FIRST + 9;
pub const SMN_DISMISS: u32 = SMN_FIRST + 10;
pub const SMN_CANCELSHELLMENU: u32 = SMN_FIRST + 11;
pub const SMN_BLOCKMENUMODE: u32 = SMN_FIRST + 12;
pub const SMN_REFRESHLOGOFF: u32 = SMN_FIRST + 13;
pub const SMN_SHELLMENUDISMISSED: u32 = SMN_FIRST + 14;

// IMenuPopup::OnSelect constants (shobjidl.h)
pub const MPOS_EXECUTE: u32 = 0;
pub const MPOS_FULLCANCEL: u32 = 1;
pub const MPOS_CANCELLEVEL: u32 = 2;
pub const MPOS_SELECTLEFT: u32 = 3;

// PORT-REF: explorer.exe:desktop2/userpane.h:WC_USERPANE
pub const CLASS_USER_PANE: &str = "Desktop User Pane";
// PORT-REF: explorer.exe:desktop2/userpane.h:USERPICWIDTH
pub const USERPICWIDTH: i32 = 48;
// PORT-REF: explorer.exe:desktop2/userpane.h:USERPICHEIGHT
pub const USERPICHEIGHT: i32 = 48;
// PORT-REF: explorer.exe:desktop2/userpane.h:UPM_CHANGENOTIFY
pub const UPM_CHANGENOTIFY: u32 = WM_USER;
pub const SHCNE_EXTENDED_EVENT: u32 = 0x0400_0000;
pub const SHCNEE_USERINFOCHANGED: u32 = 0x0000_000A;

// ---------------------------------------------------------------------------
// 1. trayclok.cpp: CClockCtl (`TrayClockWClass`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemDateTime {
    pub year: u16,
    pub month: u16,
    pub day_of_week: u16, // 0 = Sunday .. 6 = Saturday
    pub day: u16,
    pub hour: u16,
    pub minute: u16,
    pub second: u16,
}

impl Default for SystemDateTime {
    fn default() -> Self {
        Self {
            year: 2001,
            month: 10,
            day_of_week: 4,
            day: 25,
            hour: 12,
            minute: 0,
            second: 0,
        }
    }
}

const WEEKDAY_NAMES: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

const MONTH_NAMES: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

// PORT-REF: explorer.exe:trayclok.cpp:CClockCtl
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CClockCtl {
    pub hwnd: u32,
    pub hwnd_parent: u32,
    pub client_rect: TrayRect,
    pub use_24_hour: bool,
    pub cur_time: String,
    pub cur_date: String,
    pub cur_day: String,
    pub last_hour: u16,
    pub last_minute: u16,
    pub clock_running: bool,
    pub clock_clipped: bool,
    pub has_focus: bool,
    pub visible: bool,
    pub themed: bool,
    pub next_timer_ms: u32,
    pub paint_count: u32,
    pub needs_invalidate: bool,
    pub needs_size_windows: bool,
    pub forwarded_keys: Vec<(u32, usize, isize)>,
    pub now: SystemDateTime,
    pub ref_count: u32,
}

impl CClockCtl {
    // PORT-REF: explorer.exe:trayclok.cpp:ClockCtl_Create
    pub fn create(hwnd: u32, hwnd_parent: u32, now: SystemDateTime) -> Self {
        let mut ctl = Self {
            hwnd,
            hwnd_parent,
            client_rect: TrayRect::new(0, 0, 64, 24),
            use_24_hour: false,
            cur_time: String::new(),
            cur_date: String::new(),
            cur_day: String::new(),
            last_hour: 0xFFFF,
            last_minute: 0xFFFF,
            clock_running: false,
            clock_clipped: false,
            has_focus: false,
            visible: true,
            themed: true,
            next_timer_ms: 0,
            paint_count: 0,
            needs_invalidate: false,
            needs_size_windows: false,
            forwarded_keys: Vec::new(),
            now,
            ref_count: 1,
        };
        ctl.handle_create();
        ctl
    }

    // PORT-REF: explorer.exe:trayclok.cpp:ClockCtl_Class
    pub const fn window_class_name() -> &'static str {
        "TrayClockWClass"
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_UpdateLastHour
    pub fn update_last_hour(&mut self) {
        self.last_hour = self.now.hour;
        self.last_minute = self.now.minute;
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_EnableTimer
    pub fn enable_timer(&mut self, dt_next_tick: u32) {
        if dt_next_tick > 0 {
            self.next_timer_ms = dt_next_tick;
            self.clock_running = true;
        } else if self.clock_running {
            self.clock_running = false;
            self.next_timer_ms = 0;
        }
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_HandleCreate
    pub fn handle_create(&mut self) -> isize {
        self.ref_count = self.ref_count.saturating_add(1);
        self.themed = true;
        self.update_last_hour();
        1
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_HandleDestroy
    pub fn handle_destroy(&mut self) -> isize {
        self.ref_count = self.ref_count.saturating_sub(1);
        self.themed = false;
        self.enable_timer(0);
        1
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_RecalcCurTime
    pub fn recalc_cur_time(&mut self) -> u32 {
        let st = self.now;
        if st.minute != self.last_minute
            || st.hour != self.last_hour
            || self.cur_time.is_empty()
        {
            self.last_minute = st.minute;
            self.last_hour = st.hour;

            self.cur_time = format_time_no_seconds(st.hour, st.minute, self.use_24_hour);
            self.cur_date = format!("{}/{}/{}", st.month, st.day, st.year);
            self.cur_day = WEEKDAY_NAMES[(st.day_of_week as usize) % 7].to_string();
        }
        1000u32.saturating_mul(60u32.saturating_sub(st.second.min(59) as u32))
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_DoPaint
    pub fn do_paint(&mut self, is_paint: bool) -> isize {
        let do_timer = !is_paint || !self.clock_running;
        let mut dt_next_tick = 0u32;

        if do_timer || self.cur_time.is_empty() {
            dt_next_tick = self.recalc_cur_time();
        }

        let est_width = (self.cur_time.len() as i32) * 7;
        let est_height = 14;
        self.clock_clipped =
            est_width > self.client_rect.width() || est_height > self.client_rect.height();
        self.paint_count = self.paint_count.saturating_add(1);

        if do_timer {
            self.enable_timer(dt_next_tick);
            self.needs_invalidate = true;
        }
        0
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_Reset
    pub fn reset(&mut self) {
        self.enable_timer(0);
        self.needs_invalidate = true;
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_HandleTimeChange
    pub fn handle_time_change(&mut self) -> isize {
        self.cur_time.clear();
        self.update_last_hour();
        self.reset();
        1
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_CalcMinSize
    pub fn calc_min_size(&mut self, cx_max: i32, cy_max: i32) -> isize {
        if !self.visible {
            return 0;
        }
        if self.cur_time.is_empty() {
            let _ = self.recalc_cur_time();
        }
        let max_time_cx = if self.use_24_hour { 49 } else { 66 };
        let line_cy = 14;
        let cy_space = line_cy / 2;
        let mut cx = max_time_cx;
        let mut cy = line_cy;

        let day_cx = 72; // "Wednesday" + "00" slop
        if cy + line_cy + cy_space < cy_max && day_cx < cx_max {
            cy += line_cy + cy_space;
            cx = cx.max(day_cx);
            let date_cx = 70;
            if cy + line_cy + cy_space < cy_max && date_cx < cx_max {
                cy += line_cy + cy_space;
                cx = cx.max(date_cx);
            }
        }
        let min_h = (cy + 4).max(20);
        ((min_h as isize & 0xFFFF) << 16) | (cx as isize & 0xFFFF)
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_HandleIniChange
    pub fn handle_ini_change(&mut self, wparam: usize, section: Option<&str>) -> isize {
        let is_intl = section.is_none()
            || section
                .map(|s| s.eq_ignore_ascii_case("intl"))
                .unwrap_or(false)
            || wparam == SPI_SETICONTITLELOGFONT;
        if is_intl {
            self.cur_time.clear();
            self.cur_date.clear();
            self.needs_size_windows = true;
            self.reset();
        }
        0
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_OnNeedText
    pub fn on_need_text(&mut self) -> String {
        if self.cur_time.is_empty() {
            let _ = self.recalc_cur_time();
        }
        let long_date = format_long_date(self.now);
        if self.clock_clipped {
            format!("{} {}", self.cur_time, long_date)
        } else {
            long_date
        }
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::_HandleThemeChanged
    pub fn handle_theme_changed(&mut self, wparam: usize) {
        self.themed = wparam != 0;
        self.needs_invalidate = true;
    }

    // PORT-REF: explorer.exe:trayclok.cpp:CClockCtl::v_WndProc
    pub fn v_wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_CALCMINSIZE => self.calc_min_size(wparam as i32, lparam as i32),
            WM_NCCREATE => self.handle_create(),
            WM_NCDESTROY => self.handle_destroy(),
            WM_ERASEBKGND => 1,
            WM_TIMER | WM_PAINT => self.do_paint(msg == WM_PAINT),
            WM_GETTEXT => {
                if !self.clock_running {
                    let _ = self.recalc_cur_time();
                }
                self.cur_time.len() as isize
            }
            WM_WININICHANGE => self.handle_ini_change(wparam, None),
            WM_POWER => {
                if wparam == PWR_CRITICALRESUME {
                    return self.handle_time_change();
                }
                0
            }
            WM_TIMECHANGE => self.handle_time_change(),
            WM_NCHITTEST => HTTRANSPARENT,
            WM_SHOWWINDOW => {
                if wparam == 0 {
                    self.reset();
                }
                0
            }
            TCM_RESET => {
                self.reset();
                0
            }
            WM_NOTIFY => {
                if lparam as u32 == TTN_NEEDTEXT {
                    let _ = self.on_need_text();
                    return 1;
                }
                0
            }
            WM_THEMECHANGED => {
                self.handle_theme_changed(wparam);
                0
            }
            WM_SETFOCUS | WM_KILLFOCUS => {
                self.has_focus = msg == WM_SETFOCUS;
                self.needs_invalidate = true;
                0
            }
            WM_KEYDOWN | WM_KEYUP | WM_CHAR | WM_SYSKEYDOWN | WM_SYSKEYUP | WM_SYSCHAR => {
                self.forwarded_keys.push((msg, wparam, lparam));
                0
            }
            _ => 0,
        }
    }
}

// PORT-REF: explorer.exe:trayclok.cpp:ClockWndProc
pub fn clock_wnd_proc(ctl: &mut CClockCtl, msg: u32, wparam: usize, lparam: isize) -> isize {
    ctl.v_wnd_proc(msg, wparam, lparam)
}

fn format_time_no_seconds(hour: u16, minute: u16, use_24_hour: bool) -> String {
    let h = hour % 24;
    let m = minute % 60;
    if use_24_hour {
        format!("{:02}:{:02}", h, m)
    } else {
        let suffix = if h < 12 { "AM" } else { "PM" };
        let h12 = match h % 12 {
            0 => 12,
            other => other,
        };
        format!("{}:{:02} {}", h12, m, suffix)
    }
}

fn format_long_date(st: SystemDateTime) -> String {
    let dow = WEEKDAY_NAMES[(st.day_of_week as usize) % 7];
    let month = MONTH_NAMES[(st.month.saturating_sub(1) as usize) % 12];
    format!("{}, {} {}, {}", dow, month, st.day, st.year)
}

// ---------------------------------------------------------------------------
// 2. traynot.cpp: CTrayNotify (`TrayNotifyWnd`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotifyIconData {
    pub cb_size: u32,
    pub hwnd: u32,
    pub uid: u32,
    pub flags: u32,
    pub callback_message: u32,
    pub icon_handle: u32,
    pub tip: String,
    pub state: u32,
    pub state_mask: u32,
    pub info: String,
    pub timeout_or_version: u32,
    pub info_title: String,
    pub info_flags: u32,
}

impl NotifyIconData {
    pub fn new(hwnd: u32, uid: u32) -> Self {
        Self {
            cb_size: 488,
            hwnd,
            uid,
            flags: 0,
            callback_message: 0,
            icon_handle: 0,
            tip: String::new(),
            state: 0,
            state_mask: 0,
            info: String::new(),
            timeout_or_version: 0,
            info_title: String::new(),
            info_flags: NIIF_NONE,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedTrayItem {
    pub hwnd: u32,
    pub uid: u32,
    pub callback_message: u32,
    pub icon_handle: u32,
    pub tip: String,
    pub hidden: bool,
    pub shared_icon: bool,
    pub demoted: bool,
    pub version: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BalloonInfoTip {
    pub hwnd: u32,
    pub uid: u32,
    pub title: String,
    pub body: String,
    pub info_flags: u32,
    pub timeout_ms: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayNotifyFocus {
    None,
    Clock,
    Chevron,
    Icon(usize),
}

// PORT-REF: explorer.exe:traynot.cpp:CTrayNotify
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CTrayNotify {
    pub hwnd: u32,
    pub hwnd_toolbar: u32,
    pub hwnd_chevron: u32,
    pub clock: CClockCtl,
    pub items: Vec<ManagedTrayItem>,
    pub balloon_queue: Vec<BalloonInfoTip>,
    pub active_balloon: Option<BalloonInfoTip>,
    pub balloon_notifications: Vec<(u32, u32, u32)>, // (hwnd, uid, NIN_*)
    pub auto_tray_enabled: bool,
    pub chevron_expanded: bool,
    pub chevron_selected: bool,
    pub no_tray_items_policy: bool,
    pub rude_app_launched: bool,
    pub workstation_locked: bool,
    pub start_menu_allows_balloon: bool,
    pub user_tracking_info_tips: bool,
    pub startup_icon_phase: bool,
    pub vertical: bool,
    pub redraw_enabled: bool,
    pub themed: bool,
    pub focus: TrayNotifyFocus,
    pub active_timers: Vec<usize>,
}

impl CTrayNotify {
    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_Create
    pub fn new(hwnd: u32, clock_hwnd: u32, now: SystemDateTime) -> Self {
        Self {
            hwnd,
            hwnd_toolbar: hwnd.saturating_add(1),
            hwnd_chevron: hwnd.saturating_add(2),
            clock: CClockCtl::create(clock_hwnd, hwnd, now),
            items: Vec::new(),
            balloon_queue: Vec::new(),
            active_balloon: None,
            balloon_notifications: Vec::new(),
            auto_tray_enabled: true,
            chevron_expanded: false,
            chevron_selected: false,
            no_tray_items_policy: false,
            rude_app_launched: false,
            workstation_locked: false,
            start_menu_allows_balloon: true,
            user_tracking_info_tips: true,
            startup_icon_phase: true,
            vertical: false,
            redraw_enabled: true,
            themed: true,
            focus: TrayNotifyFocus::None,
            active_timers: Vec::new(),
        }
    }

    pub fn find_item(&self, hwnd: u32, uid: u32) -> Option<usize> {
        self.items
            .iter()
            .position(|item| item.hwnd == hwnd && item.uid == uid)
    }

    pub fn promoted_count(&self) -> usize {
        self.items
            .iter()
            .filter(|i| !i.hidden && (!i.demoted || self.chevron_expanded || !self.auto_tray_enabled))
            .count()
    }

    pub fn demoted_count(&self) -> usize {
        if !self.auto_tray_enabled {
            return 0;
        }
        self.items.iter().filter(|i| !i.hidden && i.demoted).count()
    }

    pub fn has_demoted(&self) -> bool {
        self.demoted_count() > 0
    }

    pub fn is_item_visible(&self, index: usize) -> bool {
        self.items.get(index).map_or(false, |item| {
            !item.hidden && (!item.demoted || self.chevron_expanded || !self.auto_tray_enabled)
        })
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_GetToolbarFirstVisibleItem
    pub fn get_toolbar_first_visible_item(&self, from_last: bool) -> Option<usize> {
        if self.no_tray_items_policy || self.items.is_empty() {
            return None;
        }
        if from_last {
            (0..self.items.len()).rev().find(|&i| self.is_item_visible(i))
        } else {
            (0..self.items.len()).find(|&i| self.is_item_visible(i))
        }
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_CanShowBalloon
    pub fn can_show_balloon(&self) -> bool {
        !self.no_tray_items_policy
            && !self.rude_app_launched
            && !self.workstation_locked
            && self.start_menu_allows_balloon
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_SetInfoTip
    pub fn set_info_tip(&mut self, tip: BalloonInfoTip) {
        if tip.body.is_empty() && tip.title.is_empty() {
            self.hide_balloon_tip(NIN_BALLOONHIDE);
            return;
        }
        if self.active_balloon.is_none() && self.can_show_balloon() {
            self.balloon_notifications
                .push((tip.hwnd, tip.uid, NIN_BALLOONSHOW));
            self.active_balloon = Some(tip);
        } else {
            self.balloon_queue.push(tip);
        }
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_HideBalloonTip
    pub fn hide_balloon_tip(&mut self, reason: u32) {
        if let Some(active) = self.active_balloon.take() {
            self.balloon_notifications
                .push((active.hwnd, active.uid, reason));
        }
        if self.can_show_balloon() && !self.balloon_queue.is_empty() {
            let next = self.balloon_queue.remove(0);
            self.balloon_notifications
                .push((next.hwnd, next.uid, NIN_BALLOONSHOW));
            self.active_balloon = Some(next);
        }
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_InfoTipMouseClick
    pub fn info_tip_mouse_click(&mut self) {
        self.hide_balloon_tip(NIN_BALLOONUSERCLICK);
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_ToggleTrayItems
    pub fn toggle_tray_items(&mut self, expand: bool) {
        if self.has_demoted() {
            self.chevron_expanded = expand;
        } else {
            self.chevron_expanded = false;
        }
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::EnableAutoTray
    pub fn enable_auto_tray(&mut self, enable: bool) {
        self.auto_tray_enabled = enable;
        if !enable {
            self.chevron_expanded = false;
        }
    }

    pub fn set_item_demoted(&mut self, hwnd: u32, uid: u32, demoted: bool) -> bool {
        if let Some(idx) = self.find_item(hwnd, uid) {
            self.items[idx].demoted = demoted;
            true
        } else {
            false
        }
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_InsertNotify
    fn insert_notify(&mut self, nid: &NotifyIconData) -> bool {
        let mut item = ManagedTrayItem {
            hwnd: nid.hwnd,
            uid: nid.uid,
            callback_message: if (nid.flags & NIF_MESSAGE) != 0 {
                nid.callback_message
            } else {
                0
            },
            icon_handle: if (nid.flags & NIF_ICON) != 0 {
                nid.icon_handle
            } else {
                0
            },
            tip: if (nid.flags & NIF_TIP) != 0 {
                nid.tip.clone()
            } else {
                String::new()
            },
            hidden: false,
            shared_icon: false,
            demoted: false,
            version: 0,
        };
        if (nid.flags & NIF_STATE) != 0 {
            if (nid.state_mask & NIS_HIDDEN) != 0 {
                item.hidden = (nid.state & NIS_HIDDEN) != 0;
            }
            if (nid.state_mask & NIS_SHAREDICON) != 0 {
                item.shared_icon = (nid.state & NIS_SHAREDICON) != 0;
            }
        }
        self.items.push(item);

        if (nid.flags & NIF_INFO) != 0 {
            let timeout = nid.timeout_or_version.clamp(10_000, 30_000);
            self.set_info_tip(BalloonInfoTip {
                hwnd: nid.hwnd,
                uid: nid.uid,
                title: nid.info_title.clone(),
                body: nid.info.clone(),
                info_flags: nid.info_flags,
                timeout_ms: timeout,
            });
        }
        true
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_ModifyNotify
    fn modify_notify(&mut self, nid: &NotifyIconData, index: usize) -> bool {
        let Some(item) = self.items.get_mut(index) else {
            return false;
        };
        if (nid.flags & NIF_MESSAGE) != 0 {
            item.callback_message = nid.callback_message;
        }
        if (nid.flags & NIF_ICON) != 0 {
            item.icon_handle = nid.icon_handle;
        }
        if (nid.flags & NIF_TIP) != 0 {
            item.tip = nid.tip.clone();
        }
        if (nid.flags & NIF_STATE) != 0 {
            if (nid.state_mask & NIS_HIDDEN) != 0 {
                item.hidden = (nid.state & NIS_HIDDEN) != 0;
            }
            if (nid.state_mask & NIS_SHAREDICON) != 0 {
                item.shared_icon = (nid.state & NIS_SHAREDICON) != 0;
            }
        }
        if (nid.flags & NIF_INFO) != 0 {
            let timeout = nid.timeout_or_version.clamp(10_000, 30_000);
            self.set_info_tip(BalloonInfoTip {
                hwnd: nid.hwnd,
                uid: nid.uid,
                title: nid.info_title.clone(),
                body: nid.info.clone(),
                info_flags: nid.info_flags,
                timeout_ms: timeout,
            });
        }
        true
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_DeleteNotify
    fn delete_notify(&mut self, index: usize) -> bool {
        if index >= self.items.len() {
            return false;
        }
        let removed = self.items.remove(index);
        self.balloon_queue
            .retain(|b| !(b.hwnd == removed.hwnd && b.uid == removed.uid));
        if let Some(active) = &self.active_balloon {
            if active.hwnd == removed.hwnd && active.uid == removed.uid {
                self.hide_balloon_tip(NIN_BALLOONHIDE);
            }
        }
        true
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_SetVersionNotify
    fn set_version_notify(&mut self, nid: &NotifyIconData, index: usize) -> bool {
        if let Some(item) = self.items.get_mut(index) {
            item.version = nid.timeout_or_version;
            true
        } else {
            false
        }
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::_TrayNotifyIcon
    pub fn tray_notify_icon(&mut self, dw_message: u32, nid: &NotifyIconData) -> (bool, bool) {
        if nid.cb_size < 88 {
            return (false, false);
        }
        if self.no_tray_items_policy {
            if dw_message == NIM_SETFOCUS {
                self.focus = TrayNotifyFocus::Clock;
                self.chevron_selected = false;
            }
            return (true, false);
        }

        let existing = self.find_item(nid.hwnd, nid.uid);
        match dw_message {
            NIM_SETFOCUS => {
                if let Some(idx) = existing {
                    if !self.rude_app_launched {
                        if self.is_item_visible(idx) {
                            self.focus = TrayNotifyFocus::Icon(idx);
                            self.chevron_selected = false;
                        } else if self.has_demoted() {
                            self.focus = TrayNotifyFocus::Chevron;
                            self.chevron_selected = true;
                        } else if let Some(first) = self.get_toolbar_first_visible_item(false) {
                            self.focus = TrayNotifyFocus::Icon(first);
                            self.chevron_selected = false;
                        } else {
                            self.focus = TrayNotifyFocus::Clock;
                            self.chevron_selected = false;
                        }
                    }
                    (true, true)
                } else {
                    self.focus = TrayNotifyFocus::Clock;
                    self.chevron_selected = false;
                    (true, false)
                }
            }
            NIM_ADD => {
                if existing.is_none() {
                    let ok = self.insert_notify(nid);
                    (ok, ok)
                } else {
                    (false, false)
                }
            }
            NIM_MODIFY => {
                if let Some(idx) = existing {
                    let before = self.promoted_count() + usize::from(self.has_demoted());
                    let ok = self.modify_notify(nid, idx);
                    let after = self.promoted_count() + usize::from(self.has_demoted());
                    (ok, ok && before != after)
                } else {
                    (false, false)
                }
            }
            NIM_DELETE => {
                if let Some(idx) = existing {
                    let ok = self.delete_notify(idx);
                    (ok, ok)
                } else {
                    (false, false)
                }
            }
            NIM_SETVERSION => {
                if let Some(idx) = existing {
                    (self.set_version_notify(nid, idx), false)
                } else {
                    (false, false)
                }
            }
            _ => (false, false),
        }
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::ChevronSubClassWndProc
    pub fn chevron_wnd_proc(&mut self, msg: u32) -> isize {
        match msg {
            WM_LBUTTONDOWN | WM_COMMAND => {
                self.toggle_tray_items(!self.chevron_expanded);
                1
            }
            WM_SETFOCUS => {
                self.focus = TrayNotifyFocus::Chevron;
                self.chevron_selected = true;
                0
            }
            _ => 0,
        }
    }

    // PORT-REF: explorer.exe:traynot.cpp:CTrayNotify::v_WndProc
    pub fn v_wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        if self.hwnd_toolbar == 0 && msg != WM_CREATE && msg != WM_DESTROY {
            return 0;
        }
        match msg {
            WM_CREATE => 1,
            WM_DESTROY => {
                self.hwnd_toolbar = 0;
                self.items.clear();
                self.balloon_queue.clear();
                self.active_balloon = None;
                0
            }
            WM_SETFOCUS => {
                if self.no_tray_items_policy {
                    self.focus = TrayNotifyFocus::Clock;
                    self.chevron_selected = false;
                } else {
                    let mut focus_set = false;
                    if let Some(active) = &self.active_balloon {
                        if let Some(idx) = self.find_item(active.hwnd, active.uid) {
                            if self.is_item_visible(idx) {
                                self.focus = TrayNotifyFocus::Icon(idx);
                                self.chevron_selected = false;
                                focus_set = true;
                            }
                        }
                    }
                    if !focus_set && self.has_demoted() {
                        self.focus = TrayNotifyFocus::Chevron;
                        self.chevron_selected = true;
                        focus_set = true;
                    }
                    if !focus_set {
                        if let Some(first) = self.get_toolbar_first_visible_item(false) {
                            self.focus = TrayNotifyFocus::Icon(first);
                            self.chevron_selected = false;
                        } else {
                            self.focus = TrayNotifyFocus::Clock;
                            self.chevron_selected = false;
                        }
                    }
                }
                0
            }
            WM_SETREDRAW => {
                self.redraw_enabled = wparam != 0;
                0
            }
            WM_ERASEBKGND => isize::from(self.themed),
            WM_NCHITTEST => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if self.clock.visible && self.clock.client_rect.contains(x, y) {
                    HTTRANSPARENT
                } else {
                    HTCLIENT
                }
            }
            TNM_GETCLOCK => self.clock.hwnd as isize,
            TNM_TRAYHIDE => {
                if lparam != 0 && self.clock.visible {
                    self.clock.v_wnd_proc(TCM_RESET, 0, 0);
                }
                0
            }
            TNM_HIDECLOCK => {
                self.clock.visible = lparam == 0;
                0
            }
            TNM_UPDATEVERTICAL => {
                self.vertical = lparam != 0;
                0
            }
            WM_LBUTTONDOWN | WM_MBUTTONDOWN | WM_RBUTTONDOWN => {
                self.info_tip_mouse_click();
                0
            }
            TNM_INFOTIPTIMER => {
                self.hide_balloon_tip(NIN_BALLOONTIMEOUT);
                0
            }
            TNM_STARTUPAPPSLAUNCHED => {
                self.startup_icon_phase = false;
                0
            }
            TNM_ENABLEUSERTRACKINGINFOTIPS => {
                let enable = wparam != 0;
                if !enable && !self.no_tray_items_policy && self.user_tracking_info_tips {
                    self.user_tracking_info_tips = false;
                    self.hide_balloon_tip(NIN_BALLOONHIDE);
                }
                self.user_tracking_info_tips = enable;
                0
            }
            TNM_WORKSTATIONLOCKED => {
                self.workstation_locked = wparam != 0;
                if self.workstation_locked {
                    self.hide_balloon_tip(NIN_BALLOONHIDE);
                }
                0
            }
            TNM_RUDEAPP => {
                self.rude_app_launched = wparam != 0;
                if self.rude_app_launched {
                    self.hide_balloon_tip(NIN_BALLOONHIDE);
                }
                0
            }
            TNM_SHOWTRAYBALLOON => {
                if wparam != 0 {
                    if !self.start_menu_allows_balloon && !self.active_timers.contains(&TID_BALLOONSHOW) {
                        self.active_timers.push(TID_BALLOONSHOW);
                    }
                } else {
                    self.active_timers.retain(|&t| t != TID_BALLOONSHOW);
                    self.start_menu_allows_balloon = false;
                }
                0
            }
            WM_TIMER => {
                if wparam == TID_BALLOONSHOW {
                    self.active_timers.retain(|&t| t != TID_BALLOONSHOW);
                    self.start_menu_allows_balloon = true;
                    if self.active_balloon.is_none() && self.can_show_balloon() && !self.balloon_queue.is_empty() {
                        let next = self.balloon_queue.remove(0);
                        self.balloon_notifications
                            .push((next.hwnd, next.uid, NIN_BALLOONSHOW));
                        self.active_balloon = Some(next);
                    }
                } else if wparam == TID_BALLOONPOP {
                    self.hide_balloon_tip(NIN_BALLOONTIMEOUT);
                }
                0
            }
            WM_THEMECHANGED => {
                self.themed = wparam != 0;
                self.clock.v_wnd_proc(WM_THEMECHANGED, wparam, lparam);
                0
            }
            WM_TIMECHANGE | WM_WININICHANGE | WM_POWERBROADCAST | WM_POWER => {
                self.clock.v_wnd_proc(msg, wparam, lparam)
            }
            _ => 0,
        }
    }
}

// PORT-REF: explorer.exe:traynot.cpp:TrayNotify_NotifyIcon
pub fn tray_notify_notify_icon(
    tray_notify: &mut CTrayNotify,
    dw_message: u32,
    nid: &NotifyIconData,
) -> (bool, bool) {
    tray_notify.tray_notify_icon(dw_message, nid)
}

// ---------------------------------------------------------------------------
// 3. taskband.cpp: CTaskBand (`MSTaskSwWClass`)
// ---------------------------------------------------------------------------

// PORT-REF: explorer.exe:taskband.cpp:g_rgNoGlom
const NO_GLOM_EXES: &[&str] = &["rundll32.exe"];

// PORT-REF: explorer.exe:taskband.h:TASKITEM
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskItem {
    pub hwnd: u32,
    pub exe_name: String,
    pub title: String,
    pub flags: u32,
    pub time_last_clicked: u32,
    pub time_first_opened: u32,
    pub marked_fullscreen: bool,
    pub hung_app: bool,
    pub minimized: bool,
    pub hidden: bool,
    pub flash_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskGroupSummary {
    pub exe_name: String,
    pub hwnds: Vec<u32>,
    pub glommed: bool,
    pub any_flashing: bool,
}

// PORT-REF: explorer.exe:taskband.cpp:CTaskBand
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CTaskBand {
    pub hwnd: u32,
    pub wm_shell_hook: u32,
    pub items: Vec<TaskItem>,
    pub active_hwnd: Option<u32>,
    pub prev_focus_hwnd: Option<u32>,
    pub replacing_hwnd: Option<u32>,
    pub last_rude_hwnd: Option<u32>,
    pub hot_index: usize,
    pub button_height: i32,
    pub sys_menu_count: i32,
    pub glom_enabled: bool,
    pub group_size_mode: i32,
    pub glommed_exes: Vec<String>,
    pub themed: bool,
    pub tick_counter: u32,
    pub last_action: Option<TrayAction>,
    pub pending_redraw_timer: bool,
}

impl CTaskBand {
    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::Init
    pub fn new(hwnd: u32, wm_shell_hook: u32) -> Self {
        Self {
            hwnd,
            wm_shell_hook,
            items: Vec::new(),
            active_hwnd: None,
            prev_focus_hwnd: None,
            replacing_hwnd: None,
            last_rude_hwnd: None,
            hot_index: 0,
            button_height: 24,
            sys_menu_count: 0,
            glom_enabled: true,
            group_size_mode: GLOM_SIZE,
            glommed_exes: Vec::new(),
            themed: true,
            tick_counter: 1,
            last_action: None,
            pending_redraw_timer: false,
        }
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_RegisterWindowClass
    pub const fn window_class_name() -> &'static str {
        "MSTaskSwWClass"
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_FindIndexByHwnd
    pub fn find_index_by_hwnd(&self, hwnd: u32) -> Option<usize> {
        self.items.iter().position(|item| item.hwnd == hwnd)
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_AddWindow
    pub fn add_window(&mut self, hwnd: u32, exe_name: &str, title: &str) -> usize {
        if let Some(idx) = self.find_index_by_hwnd(hwnd) {
            return idx;
        }
        let now = self.tick_counter;
        self.tick_counter = self.tick_counter.saturating_add(1);
        let item = TaskItem {
            hwnd,
            exe_name: exe_name.to_string(),
            title: title.to_string(),
            flags: 0,
            time_last_clicked: now,
            time_first_opened: now,
            marked_fullscreen: false,
            hung_app: false,
            minimized: false,
            hidden: false,
            flash_count: 0,
        };
        self.items.push(item);
        self.items.len() - 1
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_HandleOtherWindowDestroyed
    pub fn handle_other_window_destroyed(&mut self, hwnd: u32) -> bool {
        let Some(idx) = self.find_index_by_hwnd(hwnd) else {
            return false;
        };
        let exe = self.items[idx].exe_name.clone();
        self.items.remove(idx);
        if self.active_hwnd == Some(hwnd) {
            self.active_hwnd = None;
        }
        if self.last_rude_hwnd == Some(hwnd) {
            self.last_rude_hwnd = None;
        }
        // Unglom if fewer than 2 windows remain for this executable.
        let remaining = self
            .items
            .iter()
            .filter(|i| i.exe_name.eq_ignore_ascii_case(&exe))
            .count();
        if remaining <= 1 {
            self.glom_exe(&exe, false);
        }
        true
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_OnWindowActivated
    pub fn on_window_activated(&mut self, hwnd: u32, rude: bool) {
        self.active_hwnd = if hwnd == 0 { None } else { Some(hwnd) };
        let now = self.tick_counter;
        self.tick_counter = self.tick_counter.saturating_add(1);
        for item in &mut self.items {
            if item.hwnd == hwnd {
                item.flags |= TIF_CHECKED;
                item.flags &= !(TIF_FLASHING | TIF_RENDERFLASHED);
                item.flash_count = 0;
                item.minimized = false;
                item.time_last_clicked = now;
            } else {
                item.flags &= !TIF_CHECKED;
            }
        }
        if rude && hwnd != 0 {
            self.last_rude_hwnd = Some(hwnd);
        } else if !rude && self.last_rude_hwnd == Some(hwnd) {
            self.last_rude_hwnd = None;
        }
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_RedrawItem
    pub fn flash_window(&mut self, hwnd: u32, flags: u32, count: u32) -> bool {
        let Some(idx) = self.find_index_by_hwnd(hwnd) else {
            return false;
        };
        if flags == FLASHW_STOP {
            self.items[idx].flags &= !(TIF_FLASHING | TIF_RENDERFLASHED);
            self.items[idx].flash_count = 0;
            return true;
        }
        if (flags & FLASHW_TIMERNOFG) == FLASHW_TIMERNOFG && self.active_hwnd == Some(hwnd) {
            return false;
        }
        if (flags & FLASHW_TRAY) != 0 {
            self.items[idx].flags |= TIF_FLASHING | TIF_RENDERFLASHED;
            self.items[idx].flash_count = count;
        }
        true
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_Glom
    pub fn glom_exe(&mut self, exe_name: &str, glom: bool) -> bool {
        if NO_GLOM_EXES
            .iter()
            .any(|ex| ex.eq_ignore_ascii_case(exe_name))
        {
            return false;
        }
        let matching = self
            .items
            .iter()
            .filter(|i| i.exe_name.eq_ignore_ascii_case(exe_name))
            .count();
        if glom && matching < 2 {
            return false;
        }
        let key = exe_name.to_ascii_lowercase();
        if glom {
            if !self.glommed_exes.contains(&key) {
                self.glommed_exes.push(key);
            }
        } else {
            self.glommed_exes.retain(|e| e != &key);
        }
        for item in &mut self.items {
            if item.exe_name.eq_ignore_ascii_case(exe_name) {
                item.hidden = glom;
            }
        }
        true
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_AutoGlomGroup
    pub fn auto_glom_group(&mut self, glom: bool, open_slots: usize) -> Option<String> {
        if !self.glom_enabled {
            return None;
        }
        let mut groups: Vec<(String, usize, u32)> = Vec::new();
        for item in &self.items {
            if item.exe_name.is_empty()
                || NO_GLOM_EXES
                    .iter()
                    .any(|ex| ex.eq_ignore_ascii_case(&item.exe_name))
            {
                continue;
            }
            let key = item.exe_name.to_ascii_lowercase();
            let is_glommed = self.glommed_exes.contains(&key);
            if glom == is_glommed {
                continue;
            }
            if let Some(entry) = groups.iter_mut().find(|g| g.0 == key) {
                entry.1 += 1;
                entry.2 = entry.2.max(item.time_last_clicked);
            } else {
                groups.push((key, 1, item.time_last_clicked));
            }
        }

        let mut best: Option<(String, usize, u32)> = None;
        for g in groups {
            if g.1 <= 1 {
                continue;
            }
            if !glom && g.1 > open_slots {
                continue;
            }
            let take = match (&best, self.group_size_mode) {
                (None, GLOM_OLDEST | GLOM_BIGGEST) => true,
                (None, threshold) => {
                    let t = threshold.max(2) as usize;
                    (glom && g.1 >= t) || (!glom && g.1 < t)
                }
                (Some(cur), GLOM_OLDEST) => {
                    (glom && g.2 < cur.2) || (!glom && g.2 > cur.2)
                }
                (Some(cur), GLOM_BIGGEST) => {
                    (glom && g.1 > cur.1) || (!glom && g.1 < cur.1)
                }
                (Some(cur), threshold) => {
                    let t = threshold.max(2) as usize;
                    let eligible = (glom && g.1 >= t) || (!glom && g.1 < t);
                    eligible && g.1 > cur.1
                }
            };
            if take {
                best = Some(g);
            }
        }

        if let Some((exe, _, _)) = best {
            self.glom_exe(&exe, glom);
            Some(exe)
        } else {
            None
        }
    }

    pub fn grouped_buttons(&self) -> Vec<TaskGroupSummary> {
        let mut out: Vec<TaskGroupSummary> = Vec::new();
        for item in &self.items {
            let key = item.exe_name.to_ascii_lowercase();
            let glommed = self.glommed_exes.contains(&key);
            if glommed {
                if let Some(existing) = out
                    .iter_mut()
                    .find(|g| g.glommed && g.exe_name.eq_ignore_ascii_case(&item.exe_name))
                {
                    existing.hwnds.push(item.hwnd);
                    existing.any_flashing |= (item.flags & TIF_FLASHING) != 0;
                    continue;
                }
            }
            out.push(TaskGroupSummary {
                exe_name: item.exe_name.clone(),
                hwnds: vec![item.hwnd],
                glommed,
                any_flashing: (item.flags & TIF_FLASHING) != 0,
            });
        }
        out
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_CanMinimizeAll
    pub fn can_minimize_all(&self) -> bool {
        self.items.iter().any(|i| !i.minimized)
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_MinimizeAll
    pub fn minimize_all(&mut self, restore: bool) -> isize {
        for item in &mut self.items {
            item.minimized = !restore;
        }
        1
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::_HandleShellHook
    pub fn handle_shell_hook(&mut self, code: i32, lparam: isize) -> isize {
        let hwnd = lparam as u32;
        match code {
            HSHELL_GETMINRECT => 1,
            HSHELL_RUDEAPPACTIVATED => {
                self.on_window_activated(hwnd, true);
                0
            }
            HSHELL_WINDOWACTIVATED => {
                self.on_window_activated(hwnd, false);
                0
            }
            HSHELL_WINDOWREPLACING => {
                self.replacing_hwnd = Some(hwnd);
                0
            }
            HSHELL_WINDOWREPLACED => {
                if let Some(new_hwnd) = self.replacing_hwnd.take() {
                    self.handle_other_window_destroyed(new_hwnd);
                    if let Some(idx) = self.find_index_by_hwnd(hwnd) {
                        self.items[idx].hwnd = new_hwnd;
                    }
                }
                0
            }
            HSHELL_WINDOWCREATED => {
                let name = format!("window_{:08x}.exe", hwnd);
                self.add_window(hwnd, &name, "");
                0
            }
            HSHELL_WINDOWDESTROYED => {
                self.handle_other_window_destroyed(hwnd);
                0
            }
            HSHELL_ACTIVATESHELLWINDOW => {
                self.last_action = Some(TrayAction::StartMenuToggled(false));
                0
            }
            HSHELL_TASKMAN => {
                if lparam == -1 {
                    self.last_action = Some(TrayAction::RunTaskManager);
                } else {
                    self.last_action = Some(TrayAction::StartMenuToggled(true));
                }
                1
            }
            HSHELL_REDRAW => {
                if let Some(idx) = self.find_index_by_hwnd(hwnd) {
                    self.items[idx].flags |= TIF_NEEDSREDRAW;
                    self.pending_redraw_timer = true;
                }
                0
            }
            HSHELL_FLASH => {
                self.flash_window(hwnd, FLASHW_TRAY, 1);
                0
            }
            HSHELL_ENDTASK => {
                self.handle_other_window_destroyed(hwnd);
                0
            }
            _ => 0,
        }
    }

    // PORT-REF: explorer.exe:taskband.cpp:CTaskBand::v_WndProc
    pub fn v_wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        if msg == self.wm_shell_hook && self.wm_shell_hook != 0 {
            return self.handle_shell_hook(wparam as i32, lparam);
        }
        match msg {
            WM_CREATE => 1,
            WM_DESTROY => {
                self.items.clear();
                self.active_hwnd = None;
                0
            }
            WM_ERASEBKGND => isize::from(self.themed),
            WM_MOUSEACTIVATE => {
                if (lparam & 0xFFFF) as isize == HTCLIENT {
                    MA_NOACTIVATE
                } else {
                    0
                }
            }
            WM_NCHITTEST => HTTRANSPARENT,
            WM_TIMER => {
                if wparam == IDT_REDRAW {
                    for item in &mut self.items {
                        item.flags &= !TIF_NEEDSREDRAW;
                    }
                    self.pending_redraw_timer = false;
                }
                0
            }
            WM_THEMECHANGED => {
                self.themed = wparam != 0;
                0
            }
            TBC_BUTTONHEIGHT => self.button_height as isize,
            TBC_SYSMENUCOUNT => self.sys_menu_count as isize,
            TBC_SETACTIVEALT => {
                let hwnd = lparam as u32;
                if let Some(idx) = self.find_index_by_hwnd(hwnd) {
                    self.items[idx].flags |= TIF_ACTIVATEALT | TIF_EVERACTIVEALT;
                }
                0
            }
            TBC_CANMINIMIZEALL => isize::from(self.can_minimize_all()),
            TBC_MINIMIZEALL => self.minimize_all(lparam != 0),
            TBC_SETPREVFOCUS => {
                self.prev_focus_hwnd = if lparam == 0 {
                    None
                } else {
                    Some(lparam as u32)
                };
                0
            }
            TBC_MARKFULLSCREEN => {
                let hwnd = lparam as u32;
                let idx = match self.find_index_by_hwnd(hwnd) {
                    Some(i) => i,
                    None => self.add_window(hwnd, "fullscreen.exe", ""),
                };
                self.items[idx].marked_fullscreen = wparam != 0;
                if self.active_hwnd == Some(hwnd) {
                    self.last_rude_hwnd = if wparam != 0 { Some(hwnd) } else { None };
                }
                0
            }
            TBC_TASKTAB => {
                let count = self.items.len();
                if count >= 2 {
                    let delta = wparam as isize;
                    let mut next = self.hot_index as isize;
                    for _ in 0..count {
                        next = (next + delta).rem_euclid(count as isize);
                        if !self.items[next as usize].hidden {
                            self.hot_index = next as usize;
                            break;
                        }
                    }
                }
                0
            }
            WM_COPYDATA => 0,
            _ => 0,
        }
    }
}

// ---------------------------------------------------------------------------
// 4. desktop2/deskhost.cpp: CDesktopHost (`DV2ControlHost`, Start Menu host)
// ---------------------------------------------------------------------------

// PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CDesktopHost {
    pub hwnd: u32,
    pub hwnd_tray: u32,
    pub open: bool,
    pub menu_blocked: bool,
    pub tracking_popup_hwnd: Option<u32>,
    pub child_focus_hwnd: Option<u32>,
    pub dismiss_only_popup_depth: u32,
    pub offer_new_apps_remaining: i32,
    pub offered_new_apps: bool,
    pub needs_repaint: bool,
    pub needs_rebuild_menu: bool,
    pub destroyed: bool,
    pub propagated_messages: Vec<u32>,
    pub dismissed_notifications: u32,
}

impl CDesktopHost {
    // PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost::OnCreate
    pub fn new(hwnd: u32, hwnd_tray: u32) -> Self {
        Self {
            hwnd,
            hwnd_tray,
            open: false,
            menu_blocked: false,
            tracking_popup_hwnd: None,
            child_focus_hwnd: None,
            dismiss_only_popup_depth: 0,
            offer_new_apps_remaining: 3,
            offered_new_apps: false,
            needs_repaint: false,
            needs_rebuild_menu: false,
            destroyed: false,
            propagated_messages: Vec::new(),
            dismissed_notifications: 0,
        }
    }

    pub fn show(&mut self) {
        self.open = true;
        self.needs_repaint = true;
    }

    // PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost::_SaveChildFocus
    pub fn save_child_focus(&mut self, child_hwnd: u32) {
        if child_hwnd != 0 {
            self.child_focus_hwnd = Some(child_hwnd);
        }
    }

    // PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost::_RestoreChildFocus
    pub fn restore_child_focus(&self) -> Option<u32> {
        self.child_focus_hwnd
    }

    // PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost::_DismissTrackShellMenu
    pub fn dismiss_track_shell_menu(&mut self) {
        if self.tracking_popup_hwnd.is_some() {
            self.dismiss_only_popup_depth += 1;
            let _ = self.on_select(MPOS_FULLCANCEL);
            self.dismiss_only_popup_depth -= 1;
            self.cleanup_track_shell_menu();
        }
    }

    // PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost::_CleanupTrackShellMenu
    pub fn cleanup_track_shell_menu(&mut self) {
        self.tracking_popup_hwnd = None;
        self.propagated_messages.push(SMN_SHELLMENUDISMISSED);
    }

    // PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost::_OnDismiss
    pub fn on_dismiss(&mut self, _reopen: bool) {
        if self.open {
            self.open = false;
            self.tracking_popup_hwnd = None;
            self.dismissed_notifications = self.dismissed_notifications.saturating_add(1);
            self.propagated_messages.push(SMN_DISMISS);
        }
    }

    // PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost::OnSelect
    pub fn on_select(&mut self, select_type: u32) -> bool {
        match select_type {
            MPOS_EXECUTE | MPOS_CANCELLEVEL => {
                self.on_dismiss(false);
                true
            }
            MPOS_FULLCANCEL => {
                if self.dismiss_only_popup_depth == 0 {
                    self.on_dismiss(false);
                }
                true
            }
            MPOS_SELECTLEFT => {
                self.dismiss_track_shell_menu();
                true
            }
            _ => false,
        }
    }

    // PORT-REF: explorer.exe:desktop2/deskhost.cpp:CDesktopHost::WndProc
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_NCCREATE | WM_CREATE => {
                self.needs_repaint = true;
                1
            }
            WM_ACTIVATEAPP => {
                if wparam == 0 {
                    self.on_dismiss(false);
                }
                0
            }
            WM_ACTIVATE => {
                if (wparam as u16) == WA_INACTIVE {
                    let other_hwnd = lparam as u32;
                    if other_hwnd != self.hwnd
                        && other_hwnd != self.hwnd_tray
                        && self.tracking_popup_hwnd.is_none()
                    {
                        self.on_dismiss(false);
                    }
                }
                0
            }
            WM_DESTROY => {
                self.open = false;
                self.destroyed = true;
                0
            }
            WM_SHOWWINDOW => {
                if wparam == 0 && self.child_focus_hwnd.is_none() {
                    self.child_focus_hwnd = Some(self.hwnd);
                }
                0
            }
            WM_ERASEBKGND => 1,
            WM_NOTIFY => {
                let code = lparam as u32;
                match code {
                    SMN_HAVENEWITEMS => {
                        if self.offer_new_apps_remaining > 0 {
                            self.offered_new_apps = true;
                        }
                        1
                    }
                    SMN_COMMANDINVOKED => {
                        self.on_dismiss(false);
                        1
                    }
                    SMN_NEEDREPAINT => {
                        self.needs_repaint = true;
                        1
                    }
                    SMN_TRACKSHELLMENU => {
                        self.tracking_popup_hwnd = Some(wparam as u32);
                        0
                    }
                    SMN_BLOCKMENUMODE => {
                        self.menu_blocked = wparam != 0;
                        0
                    }
                    SMN_SEENNEWITEMS => {
                        self.offer_new_apps_remaining = 0;
                        self.offered_new_apps = false;
                        0
                    }
                    SMN_CANCELSHELLMENU => {
                        self.dismiss_track_shell_menu();
                        0
                    }
                    _ => 0,
                }
            }
            WM_CONTEXTMENU => 0,
            WM_SETTINGCHANGE => {
                if wparam == SPI_ICONVERTICALSPACING {
                    self.needs_rebuild_menu = true;
                }
                self.needs_repaint = true;
                self.propagated_messages.push(WM_SETTINGCHANGE);
                0
            }
            WM_DISPLAYCHANGE | WM_SYSCOLORCHANGE => {
                self.needs_repaint = true;
                self.propagated_messages.push(msg);
                0
            }
            WM_TIMER => {
                if wparam == IDT_MENUCHANGESEL {
                    return 0;
                }
                0
            }
            DHM_DISMISS => {
                self.on_dismiss(wparam != 0);
                0
            }
            // Alt+F4 dismisses the Start Menu host without destroying it.
            WM_CLOSE => {
                self.on_dismiss(false);
                0
            }
            WM_SYSCOMMAND => {
                if (wparam & !0xF) == SC_SCREENSAVE {
                    self.on_dismiss(false);
                }
                0
            }
            _ => 0,
        }
    }
}

// PORT-REF: explorer.exe:desktop2/deskhost.h:DesktopHost_Dismiss
pub fn desktop_host_dismiss(host: &mut CDesktopHost) -> isize {
    host.wnd_proc(DHM_DISMISS, 0, 0)
}

// ---------------------------------------------------------------------------
// 5. desktop2/userpane.cpp: CUserPane (`Desktop User Pane`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PictureMargins {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

// PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserPane
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CUserPane {
    pub hwnd: u32,
    pub hwnd_static: u32,
    pub client_rect: TrayRect,
    pub static_rect: TrayRect,
    pub user_name: String,
    pub restricted_no_username: bool,
    pub friendly_logon_ui: bool,
    pub themed: bool,
    pub has_picture: bool,
    pub unframed_pic_width: i32,
    pub unframed_pic_height: i32,
    pub framed_pic_width: i32,
    pub framed_pic_height: i32,
    pub frame_margins: PictureMargins,
    pub cursor_pos: (i32, i32),
    pub hand_cursor_active: bool,
    pub last_action: Option<TrayAction>,
    pub paint_count: u32,
    pub need_repaint_notified: bool,
}

impl CUserPane {
    // PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserPane::CUserPane
    pub fn new(hwnd: u32, themed: bool, friendly_logon_ui: bool) -> Self {
        Self {
            hwnd,
            hwnd_static: 0,
            client_rect: TrayRect::new(0, 0, 380, 64),
            static_rect: TrayRect::default(),
            user_name: String::new(),
            restricted_no_username: false,
            friendly_logon_ui,
            themed,
            has_picture: false,
            unframed_pic_width: 0,
            unframed_pic_height: 0,
            framed_pic_width: 0,
            framed_pic_height: 0,
            frame_margins: PictureMargins::default(),
            cursor_pos: (0, 0),
            hand_cursor_active: false,
            last_action: None,
            paint_count: 0,
            need_repaint_notified: false,
        }
    }

    // PORT-REF: explorer.exe:desktop2/userpane.cpp:UserPane_RegisterClass
    pub const fn window_class_name() -> &'static str {
        CLASS_USER_PANE
    }

    // PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserPane::_UpdateUserInfo
    pub fn update_user_info(
        &mut self,
        display_name: &str,
        avatar_dims: Option<(i32, i32)>,
        frame_margins: PictureMargins,
    ) {
        if !self.restricted_no_username {
            self.user_name = display_name.to_string();
        } else {
            self.user_name.clear();
        }

        if self.themed && self.friendly_logon_ui {
            if let Some((bm_w, bm_h)) = avatar_dims {
                if bm_w > 0 && bm_h > 0 {
                    self.has_picture = true;
                    let mut uw = USERPICWIDTH;
                    let mut uh = USERPICHEIGHT;
                    if bm_w > bm_h {
                        uh = (uw * bm_h + bm_w / 2) / bm_w;
                    } else if bm_h > bm_w {
                        uw = (uh * bm_w + bm_h / 2) / bm_h;
                    }
                    self.unframed_pic_width = uw;
                    self.unframed_pic_height = uh;
                    self.frame_margins = frame_margins;
                    self.framed_pic_width =
                        USERPICWIDTH + frame_margins.left + frame_margins.right;
                    self.framed_pic_height =
                        USERPICHEIGHT + frame_margins.top + frame_margins.bottom;
                }
            } else {
                self.has_picture = false;
                self.framed_pic_width = 0;
                self.framed_pic_height = 0;
            }
        } else {
            self.has_picture = false;
            self.framed_pic_width = 0;
            self.framed_pic_height = 0;
        }

        self.on_size();
        self.need_repaint_notified = true;
    }

    // PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserPane::_IsCursorInPicture
    pub fn is_cursor_in_picture(&self) -> bool {
        if !self.has_picture {
            return false;
        }
        let offset = (self.client_rect.height() - self.framed_pic_height) / 2;
        let (px, py) = self.cursor_pos;
        px > offset
            && px < offset + self.framed_pic_width
            && py > offset
            && py < offset + self.framed_pic_height
    }

    // PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserPane::OnSize
    pub fn on_size(&mut self) -> isize {
        let mut rc = self.client_rect;
        if self.has_picture {
            let pic_offset = ((rc.height() - self.framed_pic_height) / 2).max(0);
            let sm_cyedge = 2;
            rc.left += pic_offset + self.framed_pic_width + sm_cyedge * 2;
        }
        self.static_rect = rc;
        0
    }

    // PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserPane::Paint
    pub fn paint(&mut self) {
        self.paint_count = self.paint_count.saturating_add(1);
    }

    // PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserPane::WndProc
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_NCCREATE => 1,
            WM_NCDESTROY => {
                self.has_picture = false;
                self.hwnd_static = 0;
                0
            }
            WM_CREATE => {
                self.hwnd_static = self.hwnd.saturating_add(1);
                1
            }
            WM_SIZE => {
                let w = (lparam & 0xFFFF) as i32;
                let h = ((lparam >> 16) & 0xFFFF) as i32;
                if w > 0 && h > 0 {
                    self.client_rect = TrayRect::new(0, 0, w, h);
                }
                self.on_size()
            }
            WM_PAINT | WM_PRINTCLIENT => {
                self.paint();
                0
            }
            WM_ERASEBKGND => 1,
            WM_CTLCOLORSTATIC => 1, // HOLLOW_BRUSH sentinel
            WM_DRAWITEM => 0,
            WM_SETCURSOR => {
                if self.is_cursor_in_picture() {
                    self.hand_cursor_active = true;
                    return 1;
                }
                self.hand_cursor_active = false;
                0
            }
            WM_LBUTTONUP => {
                if self.is_cursor_in_picture() {
                    self.last_action = Some(TrayAction::RunControlPanel(
                        "nusrmgr.cpl ,initialTask=ChangePicture",
                    ));
                    return 0;
                }
                0
            }
            WM_NOTIFY => {
                if lparam as u32 == SMN_APPLYREGION {
                    return 1;
                }
                0
            }
            UPM_CHANGENOTIFY => {
                if wparam as u32 == SHCNE_EXTENDED_EVENT
                    && lparam as u32 == SHCNEE_USERINFOCHANGED
                {
                    self.need_repaint_notified = true;
                }
                0
            }
            _ => 0,
        }
    }
}

// PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserPane::s_WndProc
pub fn user_pane_wnd_proc(pane: &mut CUserPane, msg: u32, wparam: usize, lparam: isize) -> isize {
    pane.wnd_proc(msg, wparam, lparam)
}

// ---------------------------------------------------------------------------
// 6. Modern Windows 7 / 10 / 11 Extensions:
//    TaskbarFrame (Superbar), ShellExperienceHost, StartMenuExperienceHost
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskbarEra {
    WinXp,
    Win7Superbar,
    Win10Fluent,
    Win11Centered,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskbarProgressState {
    NoProgress,
    Indeterminate,
    Normal,
    Error,
    Paused,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SuperbarAppSlot {
    pub app_id: String,
    pub display_name: String,
    pub icon_key: String,
    pub pinned: bool,
    pub running_hwnds: Vec<u32>,
    pub active: bool,
    pub flashing: bool,
    pub badge_count: u32,
    pub progress_state: TaskbarProgressState,
    pub progress_percent: u8,
}

impl SuperbarAppSlot {
    pub fn is_running(&self) -> bool {
        !self.running_hwnds.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarIconSlotLayout {
    pub app_id: String,
    pub rect: TrayRect,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CenteredTaskbarLayout {
    pub widgets_rect: TrayRect,
    pub center_strip_rect: TrayRect,
    pub start_rect: TrayRect,
    pub search_rect: TrayRect,
    pub task_view_rect: TrayRect,
    pub app_slots: Vec<TaskbarIconSlotLayout>,
    pub tray_rect: TrayRect,
    pub clamped_to_tray: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarFrame {
    pub era: TaskbarEra,
    pub screen_width: i32,
    pub taskbar_height: i32,
    pub tray_width: i32,
    pub widgets_width: i32,
    pub show_search: bool,
    pub show_task_view: bool,
    pub show_widgets: bool,
    pub icon_size: i32,
    pub icon_gap: i32,
    pub slots: Vec<SuperbarAppSlot>,
}

impl TaskbarFrame {
    pub fn new(era: TaskbarEra, screen_width: i32) -> Self {
        let taskbar_height = match era {
            TaskbarEra::WinXp => 30,
            TaskbarEra::Win7Superbar | TaskbarEra::Win10Fluent => 40,
            TaskbarEra::Win11Centered => 48,
        };
        Self {
            era,
            screen_width,
            taskbar_height,
            tray_width: 148,
            widgets_width: if era == TaskbarEra::Win11Centered { 120 } else { 0 },
            show_search: matches!(era, TaskbarEra::Win10Fluent | TaskbarEra::Win11Centered),
            show_task_view: matches!(era, TaskbarEra::Win10Fluent | TaskbarEra::Win11Centered),
            show_widgets: era == TaskbarEra::Win11Centered,
            icon_size: if era == TaskbarEra::Win11Centered { 40 } else { 44 },
            icon_gap: 4,
            slots: Vec::new(),
        }
    }

    pub fn pin_app(&mut self, app_id: &str, display_name: &str, icon_key: &str) {
        if let Some(slot) = self
            .slots
            .iter_mut()
            .find(|s| s.app_id.eq_ignore_ascii_case(app_id))
        {
            slot.pinned = true;
            return;
        }
        self.slots.push(SuperbarAppSlot {
            app_id: app_id.to_string(),
            display_name: display_name.to_string(),
            icon_key: icon_key.to_string(),
            pinned: true,
            running_hwnds: Vec::new(),
            active: false,
            flashing: false,
            badge_count: 0,
            progress_state: TaskbarProgressState::NoProgress,
            progress_percent: 0,
        });
    }

    pub fn unpin_app(&mut self, app_id: &str) {
        if let Some(idx) = self
            .slots
            .iter()
            .position(|s| s.app_id.eq_ignore_ascii_case(app_id))
        {
            self.slots[idx].pinned = false;
            if self.slots[idx].running_hwnds.is_empty() {
                self.slots.remove(idx);
            }
        }
    }

    /// Merges a newly opened window into its pinned Superbar slot (by AppUserModelID)
    /// or appends an unpinned running slot at the end of the strip.
    pub fn on_window_created(
        &mut self,
        hwnd: u32,
        app_id: &str,
        display_name: &str,
        icon_key: &str,
    ) {
        if let Some(slot) = self
            .slots
            .iter_mut()
            .find(|s| s.app_id.eq_ignore_ascii_case(app_id))
        {
            if !slot.running_hwnds.contains(&hwnd) {
                slot.running_hwnds.push(hwnd);
            }
            return;
        }
        self.slots.push(SuperbarAppSlot {
            app_id: app_id.to_string(),
            display_name: display_name.to_string(),
            icon_key: icon_key.to_string(),
            pinned: false,
            running_hwnds: vec![hwnd],
            active: false,
            flashing: false,
            badge_count: 0,
            progress_state: TaskbarProgressState::NoProgress,
            progress_percent: 0,
        });
    }

    pub fn on_window_destroyed(&mut self, hwnd: u32) {
        let mut remove_idx = None;
        for (i, slot) in self.slots.iter_mut().enumerate() {
            slot.running_hwnds.retain(|&h| h != hwnd);
            if slot.running_hwnds.is_empty() {
                slot.active = false;
                slot.flashing = false;
                slot.progress_state = TaskbarProgressState::NoProgress;
                slot.progress_percent = 0;
                if !slot.pinned {
                    remove_idx = Some(i);
                }
            }
        }
        if let Some(idx) = remove_idx {
            self.slots.remove(idx);
        }
    }

    pub fn on_window_activated(&mut self, hwnd: u32) {
        for slot in &mut self.slots {
            let is_match = slot.running_hwnds.contains(&hwnd);
            slot.active = is_match;
            if is_match {
                slot.flashing = false;
            }
        }
    }

    pub fn set_progress(&mut self, hwnd: u32, state: TaskbarProgressState, percent: u8) -> bool {
        if let Some(slot) = self
            .slots
            .iter_mut()
            .find(|s| s.running_hwnds.contains(&hwnd))
        {
            slot.progress_state = state;
            slot.progress_percent = percent.min(100);
            true
        } else {
            false
        }
    }

    /// Computes Win 11 centered taskbar geometry (or left-aligned for Win 7/10).
    /// Centers Start + Search + TaskView + app slots while clamping before the
    /// right-hand system tray and clearing the left-hand Widgets button.
    pub fn compute_centered_layout(&self) -> CenteredTaskbarLayout {
        let h = self.taskbar_height;
        let top = (h - self.icon_size).max(0) / 2;
        let bottom = top + self.icon_size;
        let step = self.icon_size + self.icon_gap;

        let widgets_w = if self.show_widgets {
            self.widgets_width
        } else {
            0
        };
        let widgets_rect = TrayRect::new(0, 0, widgets_w, h);
        let tray_left = (self.screen_width - self.tray_width).max(widgets_w);
        let tray_rect = TrayRect::new(tray_left, 0, self.screen_width, h);

        let system_buttons = 1
            + i32::from(self.show_search)
            + i32::from(self.show_task_view);
        let total_buttons = system_buttons + self.slots.len() as i32;
        let strip_width = if total_buttons > 0 {
            total_buttons * self.icon_size + (total_buttons - 1) * self.icon_gap
        } else {
            0
        };

        let mut clamped_to_tray = false;
        let start_x = if self.era == TaskbarEra::Win11Centered {
            let ideal_x = (self.screen_width - strip_width) / 2;
            let min_x = widgets_w + 8;
            let max_x = tray_left - strip_width - 8;
            if ideal_x > max_x {
                clamped_to_tray = true;
                max_x.max(min_x)
            } else {
                ideal_x.max(min_x)
            }
        } else {
            8
        };

        let mut cursor = start_x;
        let start_rect = TrayRect::new(cursor, top, cursor + self.icon_size, bottom);
        cursor += step;

        let search_rect = if self.show_search {
            let r = TrayRect::new(cursor, top, cursor + self.icon_size, bottom);
            cursor += step;
            r
        } else {
            TrayRect::default()
        };

        let task_view_rect = if self.show_task_view {
            let r = TrayRect::new(cursor, top, cursor + self.icon_size, bottom);
            cursor += step;
            r
        } else {
            TrayRect::default()
        };

        let mut app_slots = Vec::with_capacity(self.slots.len());
        for slot in &self.slots {
            let r = TrayRect::new(cursor, top, cursor + self.icon_size, bottom);
            cursor += step;
            app_slots.push(TaskbarIconSlotLayout {
                app_id: slot.app_id.clone(),
                rect: r,
            });
        }

        let center_strip_rect = TrayRect::new(start_x, 0, start_x + strip_width, h);
        CenteredTaskbarLayout {
            widgets_rect,
            center_strip_rect,
            start_rect,
            search_rect,
            task_view_rect,
            app_slots,
            tray_rect,
            clamped_to_tray,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellExperienceSurface {
    None,
    StartMenu,
    SearchHost,
    TaskView,
    ActionCenter,
    NotificationCenter,
    WidgetsBoard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellExperienceHookEvent {
    WinStart,
    WinSearch,
    WinTaskView,
    WinActionCenter,
    WinNotifications,
    WinWidgets,
    EscapeDismiss,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuExperienceHost {
    pub visible: bool,
    pub pinned_apps: Vec<String>,
    pub recommended_items: Vec<String>,
    pub search_query: String,
    pub user_display_name: String,
}

impl StartMenuExperienceHost {
    pub fn new(user_display_name: &str) -> Self {
        Self {
            visible: false,
            pinned_apps: Vec::new(),
            recommended_items: Vec::new(),
            search_query: String::new(),
            user_display_name: user_display_name.to_string(),
        }
    }

    pub fn set_visible(&mut self, visible: bool) {
        self.visible = visible;
        if !visible {
            self.search_query.clear();
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellExperienceHost {
    pub active_surface: ShellExperienceSurface,
    pub start_menu: StartMenuExperienceHost,
    pub search_query: String,
    pub virtual_desktop_count: u32,
    pub active_virtual_desktop: u32,
    pub unread_notifications: u32,
    pub do_not_disturb: bool,
}

impl ShellExperienceHost {
    pub fn new(user_display_name: &str) -> Self {
        Self {
            active_surface: ShellExperienceSurface::None,
            start_menu: StartMenuExperienceHost::new(user_display_name),
            search_query: String::new(),
            virtual_desktop_count: 1,
            active_virtual_desktop: 0,
            unread_notifications: 0,
            do_not_disturb: false,
        }
    }

    /// Dispatches modern Win 10/11 shell hotkeys with mutual exclusion across
    /// StartMenuExperienceHost, SearchHost, TaskView, and ActionCenter.
    pub fn handle_shell_hook(&mut self, event: ShellExperienceHookEvent) -> ShellExperienceSurface {
        let target = match event {
            ShellExperienceHookEvent::WinStart => ShellExperienceSurface::StartMenu,
            ShellExperienceHookEvent::WinSearch => ShellExperienceSurface::SearchHost,
            ShellExperienceHookEvent::WinTaskView => ShellExperienceSurface::TaskView,
            ShellExperienceHookEvent::WinActionCenter => ShellExperienceSurface::ActionCenter,
            ShellExperienceHookEvent::WinNotifications => {
                ShellExperienceSurface::NotificationCenter
            }
            ShellExperienceHookEvent::WinWidgets => ShellExperienceSurface::WidgetsBoard,
            ShellExperienceHookEvent::EscapeDismiss => ShellExperienceSurface::None,
        };

        if target == ShellExperienceSurface::None || self.active_surface == target {
            self.active_surface = ShellExperienceSurface::None;
        } else {
            self.active_surface = target;
        }

        self.start_menu
            .set_visible(self.active_surface == ShellExperienceSurface::StartMenu);
        if self.active_surface == ShellExperienceSurface::NotificationCenter {
            self.unread_notifications = 0;
        }
        self.active_surface
    }

    pub fn add_virtual_desktop(&mut self) -> u32 {
        self.virtual_desktop_count = self.virtual_desktop_count.saturating_add(1);
        self.active_virtual_desktop = self.virtual_desktop_count - 1;
        self.active_virtual_desktop
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_ctl_wndproc_formats_time_tooltip_and_resets_on_timechange() {
        let dt = SystemDateTime {
            year: 2026,
            month: 12,
            day_of_week: 1,
            day: 14,
            hour: 15,
            minute: 45,
            second: 20,
        };
        let mut clock = CClockCtl::create(0x101, 0x100, dt);
        assert_eq!(CClockCtl::window_class_name(), "TrayClockWClass");
        assert_eq!(clock_wnd_proc(&mut clock, WM_NCHITTEST, 0, 0), HTTRANSPARENT);
        assert_eq!(clock_wnd_proc(&mut clock, WM_PAINT, 0, 0), 0);
        assert_eq!(clock.cur_time, "3:45 PM");
        assert_eq!(clock.cur_day, "Monday");
        assert_eq!(clock.cur_date, "12/14/2026");
        assert!(clock.clock_running);
        assert_eq!(clock.next_timer_ms, 40_000);
        assert_eq!(clock.on_need_text(), "Monday, December 14, 2026");

        // Clipped clock prepends time to the tooltip date.
        clock.client_rect = TrayRect::new(0, 0, 20, 12);
        clock_wnd_proc(&mut clock, WM_TIMER, 0, 0);
        assert!(clock.clock_clipped);
        assert_eq!(clock.on_need_text(), "3:45 PM Monday, December 14, 2026");

        // WM_TIMECHANGE clears cached text and stops timer until next paint.
        assert_eq!(clock_wnd_proc(&mut clock, WM_TIMECHANGE, 0, 0), 1);
        assert!(clock.cur_time.is_empty());
        assert!(!clock.clock_running);
    }

    #[test]
    fn tray_notify_wndproc_handles_nim_ops_chevron_and_balloons() {
        let mut tn = CTrayNotify::new(0x200, 0x201, SystemDateTime::default());
        assert_eq!(tn.v_wnd_proc(TNM_GETCLOCK, 0, 0), 0x201);

        let mut nid = NotifyIconData::new(0x500, 1);
        nid.flags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_INFO;
        nid.callback_message = WM_APP + 1;
        nid.icon_handle = 0x99;
        nid.tip = "Volume".to_string();
        nid.info_title = "Hardware".to_string();
        nid.info = "Device ready".to_string();
        nid.info_flags = NIIF_INFO;
        nid.timeout_or_version = 15_000;

        let (ok, refresh) = tray_notify_notify_icon(&mut tn, NIM_ADD, &nid);
        assert!(ok && refresh);
        assert_eq!(tn.promoted_count(), 1);
        assert_eq!(
            tn.active_balloon.as_ref().map(|b| b.title.as_str()),
            Some("Hardware")
        );

        // Demote icon and toggle overflow chevron.
        assert!(tn.set_item_demoted(0x500, 1, true));
        assert_eq!(tn.promoted_count(), 0);
        assert_eq!(tn.demoted_count(), 1);
        tn.chevron_wnd_proc(WM_LBUTTONDOWN);
        assert!(tn.chevron_expanded);
        assert_eq!(tn.promoted_count(), 1);

        // Modify tooltip and then delete.
        nid.flags = NIF_TIP;
        nid.tip = "Volume (Muted)".to_string();
        let (ok, _) = tray_notify_notify_icon(&mut tn, NIM_MODIFY, &nid);
        assert!(ok);
        assert_eq!(tn.items[0].tip, "Volume (Muted)");

        let (ok, refresh) = tray_notify_notify_icon(&mut tn, NIM_DELETE, &nid);
        assert!(ok && refresh);
        assert!(tn.items.is_empty());
        assert!(tn.active_balloon.is_none());
    }

    #[test]
    fn task_band_wndproc_tracks_shell_hooks_flashing_and_glomming() {
        let wm_shell_hook = 0xC123;
        let mut tb = CTaskBand::new(0x300, wm_shell_hook);
        assert_eq!(CTaskBand::window_class_name(), "MSTaskSwWClass");

        tb.add_window(0x10, "notepad.exe", "a.txt");
        tb.add_window(0x20, "notepad.exe", "b.txt");
        tb.add_window(0x30, "rundll32.exe", "ctl1");
        tb.add_window(0x31, "rundll32.exe", "ctl2");

        // Activate 0x10 and flash 0x20.
        tb.v_wnd_proc(wm_shell_hook, HSHELL_WINDOWACTIVATED as usize, 0x10);
        assert_eq!(tb.active_hwnd, Some(0x10));
        tb.v_wnd_proc(wm_shell_hook, HSHELL_FLASH as usize, 0x20);
        assert_ne!(tb.items[1].flags & TIF_FLASHING, 0);

        // Auto-glom groups notepad.exe (2 windows) and skips rundll32.exe per g_rgNoGlom.
        let glommed = tb.auto_glom_group(true, 0);
        assert_eq!(glommed.as_deref(), Some("notepad.exe"));
        let groups = tb.grouped_buttons();
        assert_eq!(groups.len(), 3); // 1 glommed notepad group + 2 rundll32 items
        assert!(groups[0].glommed);
        assert!(groups[0].any_flashing);

        // Destroying one notepad window automatically ungloms the remaining one.
        tb.v_wnd_proc(wm_shell_hook, HSHELL_WINDOWDESTROYED as usize, 0x20);
        assert!(!tb.items[0].hidden);
        assert_eq!(tb.v_wnd_proc(TBC_BUTTONHEIGHT, 0, 0), 24);
    }

    #[test]
    fn desktop_host_and_user_pane_wndprocs_match_nt51_lifecycle() {
        let mut host = CDesktopHost::new(0x400, 0x100);
        host.show();
        assert!(host.open);
        // Alt+F4 dismisses without destroying.
        host.wnd_proc(WM_CLOSE, 0, 0);
        assert!(!host.open);
        assert!(!host.destroyed);

        host.show();
        host.wnd_proc(WM_ACTIVATE, WA_INACTIVE as usize, 0x999);
        assert!(!host.open);

        host.show();
        desktop_host_dismiss(&mut host);
        assert!(!host.open);

        let mut pane = CUserPane::new(0x410, true, true);
        pane.wnd_proc(WM_CREATE, 0, 0);
        pane.update_user_info(
            "vida",
            Some((96, 48)),
            PictureMargins {
                left: 4,
                top: 4,
                right: 4,
                bottom: 4,
            },
        );
        assert_eq!(pane.user_name, "vida");
        assert_eq!(pane.unframed_pic_width, 48);
        assert_eq!(pane.unframed_pic_height, 24);
        assert_eq!(pane.framed_pic_width, 56);
        assert_eq!(pane.framed_pic_height, 56);

        // Clicking inside the avatar launches nusrmgr.cpl ChangePicture.
        pane.cursor_pos = (20, 20);
        assert_eq!(pane.wnd_proc(WM_SETCURSOR, 0, 0), 1);
        assert!(pane.hand_cursor_active);
        pane.wnd_proc(WM_LBUTTONUP, 0, 0);
        assert_eq!(
            pane.last_action,
            Some(TrayAction::RunControlPanel(
                "nusrmgr.cpl ,initialTask=ChangePicture"
            ))
        );
    }

    #[test]
    fn modern_superbar_merging_win11_centered_layout_and_experience_host() {
        let mut frame = TaskbarFrame::new(TaskbarEra::Win11Centered, 1920);
        frame.pin_app("Microsoft.Windows.Explorer", "File Explorer", "explorer");
        frame.pin_app("Microsoft.Edge", "Microsoft Edge", "edge");

        // Running window merges into pinned slot instead of duplicating it.
        frame.on_window_created(0x7001, "Microsoft.Edge", "Microsoft Edge", "edge");
        frame.on_window_created(0x7002, "Microsoft.Edge", "Microsoft Edge", "edge");
        frame.on_window_created(0x7003, "Notepad", "Notepad", "notepad");
        assert_eq!(frame.slots.len(), 3);
        assert_eq!(frame.slots[1].running_hwnds, vec![0x7001, 0x7002]);
        assert!(frame.set_progress(0x7001, TaskbarProgressState::Normal, 65));
        assert_eq!(frame.slots[1].progress_percent, 65);

        let layout = frame.compute_centered_layout();
        assert!(!layout.clamped_to_tray);
        assert!(layout.start_rect.left > 700);
        assert!(layout.center_strip_rect.right < layout.tray_rect.left);
        assert_eq!(layout.app_slots.len(), 3);

        // Closing unpinned Notepad removes its slot; closing pinned Edge keeps the pin.
        frame.on_window_destroyed(0x7003);
        frame.on_window_destroyed(0x7001);
        frame.on_window_destroyed(0x7002);
        assert_eq!(frame.slots.len(), 2);
        assert!(!frame.slots[1].is_running());

        // ShellExperienceHost mutually excludes Start, SearchHost, TaskView, and ActionCenter.
        let mut host = ShellExperienceHost::new("vida");
        assert_eq!(
            host.handle_shell_hook(ShellExperienceHookEvent::WinStart),
            ShellExperienceSurface::StartMenu
        );
        assert!(host.start_menu.visible);
        assert_eq!(
            host.handle_shell_hook(ShellExperienceHookEvent::WinSearch),
            ShellExperienceSurface::SearchHost
        );
        assert!(!host.start_menu.visible);
        assert_eq!(
            host.handle_shell_hook(ShellExperienceHookEvent::WinTaskView),
            ShellExperienceSurface::TaskView
        );
        assert_eq!(host.add_virtual_desktop(), 1);
        assert_eq!(
            host.handle_shell_hook(ShellExperienceHookEvent::WinActionCenter),
            ShellExperienceSurface::ActionCenter
        );
        assert_eq!(
            host.handle_shell_hook(ShellExperienceHookEvent::WinActionCenter),
            ShellExperienceSurface::None
        );
    }
}
