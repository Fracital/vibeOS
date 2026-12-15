//! Reassembled Windows 11 Clock UWP (`Time.exe` / `Microsoft.WindowsAlarms`).
//!
//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/uwp/uwp_clock.c`:
//! - NavigationView sidebar (Focus sessions, Timer, Alarm, Stopwatch, World clock, Settings)
//! - Focus sessions with configurable duration, automatic breaks, daily goal, and streak
//! - Multi-timer engine with live countdown tick, progress ring permille, and ringing/dismiss
//! - Alarm manager with day-of-week bitmask, toggle, live trigger, snooze, and dismiss
//! - High-resolution millisecond stopwatch with lap splits and fastest/slowest tracking
//! - World clock with live UTC tick, city catalog, day/night indicator, and time comparison
//! - `RecompDialogSpec` / `RecompMenuItem` / `RecompAccel` tables and `RecompDialogTree` sync
//! - WinUI 3 Dark / Light and Win10 Fluent RGBA32 rendering via `uxtheme`

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Win32 message and virtual key constants (1:1 with uwp_clock.c)
// ---------------------------------------------------------------------------

pub const UWP_WM_CREATE: u32 = 0x0001;
pub const UWP_WM_SIZE: u32 = 0x0005;
pub const UWP_WM_CLOSE: u32 = 0x0010;
pub const UWP_WM_KEYDOWN: u32 = 0x0100;
pub const UWP_WM_COMMAND: u32 = 0x0111;
pub const UWP_WM_TIMER: u32 = 0x0113;
pub const UWP_WM_MOUSEMOVE: u32 = 0x0200;
pub const UWP_WM_LBUTTONDOWN: u32 = 0x0201;

pub const UWP_VK_SPACE: u32 = 0x20;
pub const UWP_VK_ESCAPE: u32 = 0x1B;
pub const UWP_VK_LEFT: u32 = 0x25;
pub const UWP_VK_RIGHT: u32 = 0x27;
pub const UWP_VK_1: u32 = 0x31;
pub const UWP_VK_2: u32 = 0x32;
pub const UWP_VK_3: u32 = 0x33;
pub const UWP_VK_4: u32 = 0x34;
pub const UWP_VK_5: u32 = 0x35;
pub const UWP_VK_6: u32 = 0x36;
pub const UWP_VK_L: u32 = 0x4C;
pub const UWP_VK_R: u32 = 0x52;

pub const UWP_TIMER_ID_TICK: u32 = 1;

// ---------------------------------------------------------------------------
// Dialog resource IDs (UWP XAML pages mapped to Win32 DLGTEMPLATE IDs)
// ---------------------------------------------------------------------------

pub const IDD_CLOCK_FOCUS: u32 = 0x2101;
pub const IDD_CLOCK_TIMER: u32 = 0x2102;
pub const IDD_CLOCK_ALARM: u32 = 0x2103;
pub const IDD_CLOCK_STOPWATCH: u32 = 0x2104;
pub const IDD_CLOCK_WORLD_CLOCK: u32 = 0x2105;
pub const IDD_CLOCK_SETTINGS: u32 = 0x2106;

// ---------------------------------------------------------------------------
// NavigationView and top chrome control IDs
// ---------------------------------------------------------------------------

pub const IDC_NAV_TOGGLE: u32 = 2001;
pub const IDC_NAV_FOCUS: u32 = 2002;
pub const IDC_NAV_TIMER: u32 = 2003;
pub const IDC_NAV_ALARM: u32 = 2004;
pub const IDC_NAV_STOPWATCH: u32 = 2005;
pub const IDC_NAV_WORLD_CLOCK: u32 = 2006;
pub const IDC_NAV_SETTINGS: u32 = 2007;
pub const IDC_PAGE_TITLE: u32 = 2008;

// ---------------------------------------------------------------------------
// Focus sessions control IDs
// ---------------------------------------------------------------------------

pub const IDC_FOCUS_TIME_DISPLAY: u32 = 2101;
pub const IDC_FOCUS_DUR_DEC: u32 = 2102;
pub const IDC_FOCUS_DUR_INC: u32 = 2103;
pub const IDC_FOCUS_DUR_LABEL: u32 = 2104;
pub const IDC_FOCUS_SKIP_BREAKS: u32 = 2105;
pub const IDC_FOCUS_START_PAUSE: u32 = 2106;
pub const IDC_FOCUS_RESET: u32 = 2107;
pub const IDC_FOCUS_GOAL_DEC: u32 = 2108;
pub const IDC_FOCUS_GOAL_INC: u32 = 2109;
pub const IDC_FOCUS_GOAL_LABEL: u32 = 2110;
pub const IDC_FOCUS_STREAK_LABEL: u32 = 2111;
pub const IDC_FOCUS_COMPACT: u32 = 2112;

// ---------------------------------------------------------------------------
// Timer page control IDs
// ---------------------------------------------------------------------------

pub const IDC_TIMER_ADD: u32 = 2201;
pub const IDC_TIMER_PRESET_1M: u32 = 2202;
pub const IDC_TIMER_PRESET_5M: u32 = 2203;
pub const IDC_TIMER_PRESET_10M: u32 = 2204;
pub const IDC_TIMER_TOGGLE_BASE: u32 = 2210;
pub const IDC_TIMER_RESET_BASE: u32 = 2220;
pub const IDC_TIMER_DELETE_BASE: u32 = 2230;
pub const IDC_TIMER_DISMISS_BASE: u32 = 2240;

// ---------------------------------------------------------------------------
// Alarm page control IDs
// ---------------------------------------------------------------------------

pub const IDC_ALARM_ADD: u32 = 2301;
pub const IDC_ALARM_HOUR_INC: u32 = 2302;
pub const IDC_ALARM_MIN_INC: u32 = 2303;
pub const IDC_ALARM_SNOOZE_CYCLE: u32 = 2304;
pub const IDC_ALARM_SNOOZE: u32 = 2305;
pub const IDC_ALARM_DISMISS: u32 = 2306;
pub const IDC_ALARM_TOGGLE_BASE: u32 = 2310;
pub const IDC_ALARM_SELECT_BASE: u32 = 2320;
pub const IDC_ALARM_DELETE_BASE: u32 = 2330;

// ---------------------------------------------------------------------------
// Stopwatch page control IDs
// ---------------------------------------------------------------------------

pub const IDC_SW_DISPLAY: u32 = 2401;
pub const IDC_SW_START_PAUSE: u32 = 2402;
pub const IDC_SW_LAP: u32 = 2403;
pub const IDC_SW_RESET: u32 = 2404;
pub const IDC_SW_EXPAND: u32 = 2405;
pub const IDC_SW_LAP_LIST: u32 = 2406;

// ---------------------------------------------------------------------------
// World clock page control IDs
// ---------------------------------------------------------------------------

pub const IDC_WC_ADD_CITY: u32 = 2501;
pub const IDC_WC_COMPARE_DEC: u32 = 2502;
pub const IDC_WC_COMPARE_INC: u32 = 2503;
pub const IDC_WC_COMPARE_RESET: u32 = 2504;
pub const IDC_WC_COMPARE_LABEL: u32 = 2505;
pub const IDC_WC_REMOVE_BASE: u32 = 2510;

// ---------------------------------------------------------------------------
// Settings page control IDs
// ---------------------------------------------------------------------------

pub const IDC_SET_THEME_DARK: u32 = 2601;
pub const IDC_SET_THEME_LIGHT: u32 = 2602;
pub const IDC_SET_THEME_WIN10: u32 = 2603;
pub const IDC_SET_24H_TOGGLE: u32 = 2604;
pub const IDC_SET_SHOW_SECONDS: u32 = 2605;
pub const IDC_SET_SOUND_TOGGLE: u32 = 2606;

// ---------------------------------------------------------------------------
// Capacities and default geometry constants (1:1 with uwp_clock.c)
// ---------------------------------------------------------------------------

pub const UWP_CLOCK_DEFAULT_W: i32 = 900;
pub const UWP_CLOCK_DEFAULT_H: i32 = 620;
pub const UWP_CLOCK_MIN_W: i32 = 420;
pub const UWP_CLOCK_MIN_H: i32 = 360;
pub const UWP_CLOCK_NAV_EXPANDED: i32 = 210;
pub const UWP_CLOCK_NAV_COMPACT: i32 = 52;
pub const UWP_CLOCK_HEADER_H: i32 = 52;

pub const UWP_MAX_TIMERS: usize = 4;
pub const UWP_MAX_ALARMS: usize = 8;
pub const UWP_MAX_LAPS: usize = 16;
pub const UWP_MAX_WORLD_CITIES: usize = 8;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const SS_LEFT: u32 = 0x0000_0000;
const LBS_NOTIFY: u32 = 0x0000_0001;

const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;
const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;

// ---------------------------------------------------------------------------
// RecompDialogSpec / RecompMenuItem / RecompAccel resource tables
// ---------------------------------------------------------------------------

const CONTROLS_FOCUS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_PAGE_TITLE, class_name: "STATIC", text: "Focus sessions", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 120, y: 6, cx: 140, cy: 14 },
    RecompControlSpec { id: IDC_FOCUS_TIME_DISPLAY, class_name: "STATIC", text: "30:00", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 130, y: 40, cx: 120, cy: 26 },
    RecompControlSpec { id: IDC_FOCUS_DUR_DEC, class_name: "BUTTON", text: "-", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 130, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: IDC_FOCUS_DUR_LABEL, class_name: "STATIC", text: "30 mins", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 160, y: 83, cx: 60, cy: 14 },
    RecompControlSpec { id: IDC_FOCUS_DUR_INC, class_name: "BUTTON", text: "+", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 224, y: 80, cx: 24, cy: 18 },
    RecompControlSpec { id: IDC_FOCUS_SKIP_BREAKS, class_name: "BUTTON", text: "Skip breaks", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 130, y: 106, cx: 110, cy: 14 },
    RecompControlSpec { id: IDC_FOCUS_START_PAUSE, class_name: "BUTTON", text: "Start focus session", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 130, y: 128, cx: 88, cy: 20 },
    RecompControlSpec { id: IDC_FOCUS_RESET, class_name: "BUTTON", text: "Reset", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 224, y: 128, cx: 52, cy: 20 },
    RecompControlSpec { id: IDC_FOCUS_GOAL_LABEL, class_name: "STATIC", text: "Daily goal: 30 min", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 310, y: 40, cx: 110, cy: 14 },
    RecompControlSpec { id: IDC_FOCUS_STREAK_LABEL, class_name: "STATIC", text: "Streak: 1 day", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 310, y: 60, cx: 110, cy: 14 },
];

const CONTROLS_TIMER: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_PAGE_TITLE, class_name: "STATIC", text: "Timer", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 120, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: IDC_TIMER_ADD, class_name: "BUTTON", text: "Add timer", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 130, y: 32, cx: 64, cy: 18 },
    RecompControlSpec { id: IDC_TIMER_PRESET_1M, class_name: "BUTTON", text: "+1m", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 200, y: 32, cx: 36, cy: 18 },
    RecompControlSpec { id: IDC_TIMER_PRESET_5M, class_name: "BUTTON", text: "+5m", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 242, y: 32, cx: 36, cy: 18 },
    RecompControlSpec { id: IDC_TIMER_PRESET_10M, class_name: "BUTTON", text: "+10m", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 284, y: 32, cx: 40, cy: 18 },
];

const CONTROLS_ALARM: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_PAGE_TITLE, class_name: "STATIC", text: "Alarm", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 120, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: IDC_ALARM_ADD, class_name: "BUTTON", text: "Add alarm", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 130, y: 32, cx: 64, cy: 18 },
    RecompControlSpec { id: IDC_ALARM_HOUR_INC, class_name: "BUTTON", text: "+1 hr", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 200, y: 32, cx: 40, cy: 18 },
    RecompControlSpec { id: IDC_ALARM_MIN_INC, class_name: "BUTTON", text: "+5 min", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 246, y: 32, cx: 44, cy: 18 },
    RecompControlSpec { id: IDC_ALARM_SNOOZE, class_name: "BUTTON", text: "Snooze", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 296, y: 32, cx: 44, cy: 18 },
    RecompControlSpec { id: IDC_ALARM_DISMISS, class_name: "BUTTON", text: "Dismiss", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 346, y: 32, cx: 44, cy: 18 },
];

const CONTROLS_STOPWATCH: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_PAGE_TITLE, class_name: "STATIC", text: "Stopwatch", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 120, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: IDC_SW_DISPLAY, class_name: "STATIC", text: "00:00:00.00", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 170, y: 42, cx: 160, cy: 26 },
    RecompControlSpec { id: IDC_SW_START_PAUSE, class_name: "BUTTON", text: "Start", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 150, y: 80, cx: 56, cy: 20 },
    RecompControlSpec { id: IDC_SW_LAP, class_name: "BUTTON", text: "Lap", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 214, y: 80, cx: 52, cy: 20 },
    RecompControlSpec { id: IDC_SW_RESET, class_name: "BUTTON", text: "Reset", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 274, y: 80, cx: 52, cy: 20 },
    RecompControlSpec { id: IDC_SW_LAP_LIST, class_name: "LISTBOX", text: "", style: WS_CHILD | WS_VISIBLE | LBS_NOTIFY, ex_style: 0, x: 130, y: 112, cx: 260, cy: 130 },
];

const CONTROLS_WORLD_CLOCK: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_PAGE_TITLE, class_name: "STATIC", text: "World clock", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 120, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: IDC_WC_ADD_CITY, class_name: "BUTTON", text: "Add city", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 130, y: 32, cx: 64, cy: 18 },
    RecompControlSpec { id: IDC_WC_COMPARE_DEC, class_name: "BUTTON", text: "-1h", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 200, y: 32, cx: 32, cy: 18 },
    RecompControlSpec { id: IDC_WC_COMPARE_INC, class_name: "BUTTON", text: "+1h", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 238, y: 32, cx: 32, cy: 18 },
    RecompControlSpec { id: IDC_WC_COMPARE_RESET, class_name: "BUTTON", text: "Now", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 276, y: 32, cx: 40, cy: 18 },
    RecompControlSpec { id: IDC_WC_COMPARE_LABEL, class_name: "STATIC", text: "Compare: +0h", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 322, y: 35, cx: 80, cy: 14 },
];

const CONTROLS_SETTINGS: &[RecompControlSpec] = &[
    RecompControlSpec { id: IDC_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: IDC_PAGE_TITLE, class_name: "STATIC", text: "Settings", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 120, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: IDC_SET_THEME_DARK, class_name: "BUTTON", text: "Win11 Dark", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 130, y: 42, cx: 70, cy: 18 },
    RecompControlSpec { id: IDC_SET_THEME_LIGHT, class_name: "BUTTON", text: "Win11 Light", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 206, y: 42, cx: 70, cy: 18 },
    RecompControlSpec { id: IDC_SET_THEME_WIN10, class_name: "BUTTON", text: "Win10 Fluent", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 282, y: 42, cx: 70, cy: 18 },
    RecompControlSpec { id: IDC_SET_24H_TOGGLE, class_name: "BUTTON", text: "Use 24-hour clock", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 130, y: 74, cx: 120, cy: 16 },
    RecompControlSpec { id: IDC_SET_SHOW_SECONDS, class_name: "BUTTON", text: "Show seconds", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 130, y: 98, cx: 120, cy: 16 },
    RecompControlSpec { id: IDC_SET_SOUND_TOGGLE, class_name: "BUTTON", text: "Notification sounds", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 130, y: 122, cx: 120, cy: 16 },
];

pub const DIALOG_FOCUS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLOCK_FOCUS,
    title: "Clock",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 514,
    cy: 330,
    controls: CONTROLS_FOCUS,
};

pub const DIALOG_TIMER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLOCK_TIMER,
    title: "Clock",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 514,
    cy: 330,
    controls: CONTROLS_TIMER,
};

pub const DIALOG_ALARM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLOCK_ALARM,
    title: "Clock",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 514,
    cy: 330,
    controls: CONTROLS_ALARM,
};

pub const DIALOG_STOPWATCH: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLOCK_STOPWATCH,
    title: "Clock",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 514,
    cy: 330,
    controls: CONTROLS_STOPWATCH,
};

pub const DIALOG_WORLD_CLOCK: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLOCK_WORLD_CLOCK,
    title: "Clock",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 514,
    cy: 330,
    controls: CONTROLS_WORLD_CLOCK,
};

pub const DIALOG_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLOCK_SETTINGS,
    title: "Clock",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 514,
    cy: 330,
    controls: CONTROLS_SETTINGS,
};

pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DIALOG_FOCUS,
    &DIALOG_TIMER,
    &DIALOG_ALARM,
    &DIALOG_STOPWATCH,
    &DIALOG_WORLD_CLOCK,
    &DIALOG_SETTINGS,
];

const NAV_SUBITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDC_NAV_FOCUS, flags: MF_STRING, text: "Focus sessions", children: &[] },
    RecompMenuItem { id: IDC_NAV_TIMER, flags: MF_STRING, text: "Timer", children: &[] },
    RecompMenuItem { id: IDC_NAV_ALARM, flags: MF_STRING, text: "Alarm", children: &[] },
    RecompMenuItem { id: IDC_NAV_STOPWATCH, flags: MF_STRING, text: "Stopwatch", children: &[] },
    RecompMenuItem { id: IDC_NAV_WORLD_CLOCK, flags: MF_STRING, text: "World clock", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDC_NAV_SETTINGS, flags: MF_STRING, text: "Settings", children: &[] },
];

pub const MENU_NAV_SIDEBAR: &[RecompMenuItem] = &[RecompMenuItem {
    id: IDC_NAV_TOGGLE,
    flags: MF_POPUP,
    text: "Navigation",
    children: NAV_SUBITEMS,
}];

pub const MENU_CONTEXT_CLOCK: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDC_TIMER_ADD, flags: MF_STRING, text: "New timer", children: &[] },
    RecompMenuItem { id: IDC_ALARM_ADD, flags: MF_STRING, text: "New alarm", children: &[] },
    RecompMenuItem { id: IDC_WC_ADD_CITY, flags: MF_STRING, text: "Add world city", children: &[] },
];

pub const ALL_MENU_TREES: &[&[RecompMenuItem]] = &[MENU_NAV_SIDEBAR, MENU_CONTEXT_CLOCK];

pub const UWP_CLOCK_ACCELERATORS: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_1 as u16, cmd: IDC_NAV_FOCUS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_2 as u16, cmd: IDC_NAV_TIMER as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_3 as u16, cmd: IDC_NAV_ALARM as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_4 as u16, cmd: IDC_NAV_STOPWATCH as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_5 as u16, cmd: IDC_NAV_WORLD_CLOCK as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_SPACE as u16, cmd: IDC_SW_START_PAUSE as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_L as u16, cmd: IDC_SW_LAP as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_R as u16, cmd: IDC_SW_RESET as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_ESCAPE as u16, cmd: IDC_ALARM_DISMISS as u16 },
];

// ---------------------------------------------------------------------------
// Enums and data structures (1:1 with uwp_clock.c)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ClockPage {
    Focus = 0,
    Timer = 1,
    Alarm = 2,
    Stopwatch = 3,
    WorldClock = 4,
    Settings = 5,
}

impl ClockPage {
    pub const ALL: [Self; 6] = [
        Self::Focus,
        Self::Timer,
        Self::Alarm,
        Self::Stopwatch,
        Self::WorldClock,
        Self::Settings,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            Self::Focus => "Focus sessions",
            Self::Timer => "Timer",
            Self::Alarm => "Alarm",
            Self::Stopwatch => "Stopwatch",
            Self::WorldClock => "World clock",
            Self::Settings => "Settings",
        }
    }

    pub const fn nav_control_id(self) -> u32 {
        match self {
            Self::Focus => IDC_NAV_FOCUS,
            Self::Timer => IDC_NAV_TIMER,
            Self::Alarm => IDC_NAV_ALARM,
            Self::Stopwatch => IDC_NAV_STOPWATCH,
            Self::WorldClock => IDC_NAV_WORLD_CLOCK,
            Self::Settings => IDC_NAV_SETTINGS,
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::Focus => &DIALOG_FOCUS,
            Self::Timer => &DIALOG_TIMER,
            Self::Alarm => &DIALOG_ALARM,
            Self::Stopwatch => &DIALOG_STOPWATCH,
            Self::WorldClock => &DIALOG_WORLD_CLOCK,
            Self::Settings => &DIALOG_SETTINGS,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ClockTheme {
    Win11Dark = 0,
    Win11Light = 1,
    Win10Light = 2,
}

impl ClockTheme {
    pub const fn theme_era(self) -> ThemeEra {
        match self {
            Self::Win11Dark | Self::Win11Light => ThemeEra::Win11WinUi3,
            Self::Win10Light => ThemeEra::Win10Fluent,
        }
    }

    pub const fn is_dark(self) -> bool {
        matches!(self, Self::Win11Dark)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UwpClockRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl UwpClockRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }

    pub const fn to_theme_rect(self) -> ThemeRect {
        ThemeRect::new(self.x, self.y, self.w, self.h)
    }

    pub const fn to_px_rect(self) -> PxRect {
        PxRect {
            x: self.x,
            y: self.y,
            w: self.w,
            h: self.h,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UwpClockHitRegion {
    pub control_id: u32,
    pub rect: UwpClockRect,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UwpClockLayout {
    pub width: i32,
    pub height: i32,
    pub sidebar: UwpClockRect,
    pub header: UwpClockRect,
    pub content: UwpClockRect,
    pub hits: Vec<UwpClockHitRegion>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FocusState {
    pub duration_mins: u32,
    pub remaining_ms: u64,
    pub running: bool,
    pub in_break: bool,
    pub skip_breaks: bool,
    pub compact_mode: bool,
    pub daily_goal_mins: u32,
    pub today_focus_secs: u32,
    pub streak_days: u32,
    pub completed_sessions: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TimerEntry {
    pub id: u32,
    pub label: String,
    pub total_ms: u64,
    pub remaining_ms: u64,
    pub running: bool,
    pub ringing: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AlarmEntry {
    pub id: u32,
    pub label: String,
    pub hour: u8,
    pub minute: u8,
    pub days_mask: u8,
    pub snooze_mins: u8,
    pub enabled: bool,
    pub ringing: bool,
    pub snooze_remaining_secs: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StopwatchLap {
    pub index: u32,
    pub split_ms: u64,
    pub total_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StopwatchState {
    pub elapsed_ms: u64,
    pub last_lap_total_ms: u64,
    pub running: bool,
    pub expanded: bool,
    pub laps: Vec<StopwatchLap>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorldCity {
    pub name: String,
    pub region: String,
    pub utc_offset_mins: i16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocalCityTime {
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
    pub day_delta: i8,
    pub is_daytime: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorldClockState {
    pub utc_seconds_of_day: u32,
    pub utc_ms_frac: u16,
    pub utc_day_of_week: u8,
    pub compare_offset_mins: i16,
    pub cities: Vec<WorldCity>,
    pub next_catalog_idx: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClockSettings {
    pub theme: ClockTheme,
    pub use_24h: bool,
    pub show_seconds: bool,
    pub sound_enabled: bool,
}

/// Built-in world city catalog (1:1 with `UWP_CITY_CATALOG` in `uwp_clock.c`).
pub const UWP_CITY_CATALOG: &[(&str, &str, i16)] = &[
    ("Seattle", "United States", -480),
    ("New York", "United States", -300),
    ("London", "United Kingdom", 0),
    ("Tokyo", "Japan", 540),
    ("Paris", "France", 60),
    ("Berlin", "Germany", 60),
    ("Sydney", "Australia", 600),
    ("Singapore", "Singapore", 480),
    ("San Francisco", "United States", -480),
    ("Chicago", "United States", -360),
];

// ---------------------------------------------------------------------------
// Helper math (1:1 with uwp_clock.c)
// ---------------------------------------------------------------------------

pub const fn uwp_focus_break_count(duration_mins: u32, skip_breaks: bool) -> u32 {
    if skip_breaks || duration_mins < 45 {
        return 0;
    }
    (duration_mins - 15) / 30
}

pub const fn uwp_progress_permille(remaining_ms: u64, total_ms: u64) -> u32 {
    if total_ms == 0 {
        return 0;
    }
    if remaining_ms >= total_ms {
        return 1000;
    }
    ((remaining_ms * 1000) / total_ms) as u32
}

pub fn format_countdown_ms(ms: u64) -> String {
    let total_secs = ms / 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

pub fn format_stopwatch_ms(ms: u64) -> String {
    let cs = (ms % 1000) / 10;
    let total_secs = ms / 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    format!("{h:02}:{m:02}:{s:02}.{cs:02}")
}

pub fn format_clock_time(hour: u8, minute: u8, second: u8, use_24h: bool, show_seconds: bool) -> String {
    if use_24h {
        if show_seconds {
            format!("{hour:02}:{minute:02}:{second:02}")
        } else {
            format!("{hour:02}:{minute:02}")
        }
    } else {
        let suffix = if hour >= 12 { "PM" } else { "AM" };
        let h12 = match hour % 12 {
            0 => 12,
            v => v,
        };
        if show_seconds {
            format!("{h12}:{minute:02}:{second:02} {suffix}")
        } else {
            format!("{h12}:{minute:02} {suffix}")
        }
    }
}

pub fn format_days_mask(mask: u8) -> String {
    if mask == 0x7F {
        return "Every day".to_string();
    }
    if mask == 0x3E {
        return "Mon - Fri".to_string();
    }
    if mask == 0x41 {
        return "Weekends".to_string();
    }
    if mask == 0 {
        return "Once".to_string();
    }
    const NAMES: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    let mut parts = Vec::new();
    for (bit, name) in NAMES.iter().enumerate() {
        if (mask & (1u8 << bit)) != 0 {
            parts.push(*name);
        }
    }
    parts.join(", ")
}

// ---------------------------------------------------------------------------
// Live reassembled Windows 11 Clock UWP runtime state
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct Win11ClockUwpRecomp {
    pub page: ClockPage,
    pub nav_expanded: bool,
    pub closed: bool,
    pub width: i32,
    pub height: i32,
    pub focus: FocusState,
    pub timers: Vec<TimerEntry>,
    pub next_timer_id: u32,
    pub alarms: Vec<AlarmEntry>,
    pub selected_alarm: usize,
    pub next_alarm_id: u32,
    pub stopwatch: StopwatchState,
    pub world: WorldClockState,
    pub settings: ClockSettings,
    pub hovered_id: Option<u32>,
    pub account_name: &'static str,
    pub account_email: &'static str,
}

impl Default for Win11ClockUwpRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win11ClockUwpRecomp {
    /// Initializes Windows 11 Clock UWP with exact 1:1 defaults from `uwp_clock_init`.
    pub fn new() -> Self {
        let timers = vec![
            TimerEntry {
                id: 1,
                label: "1 min".to_string(),
                total_ms: 60 * 1000,
                remaining_ms: 60 * 1000,
                running: false,
                ringing: false,
            },
            TimerEntry {
                id: 2,
                label: "5 min".to_string(),
                total_ms: 5 * 60 * 1000,
                remaining_ms: 5 * 60 * 1000,
                running: false,
                ringing: false,
            },
            TimerEntry {
                id: 3,
                label: "10 min".to_string(),
                total_ms: 10 * 60 * 1000,
                remaining_ms: 10 * 60 * 1000,
                running: false,
                ringing: false,
            },
        ];

        let alarms = vec![
            AlarmEntry {
                id: 1,
                label: "Wake up".to_string(),
                hour: 7,
                minute: 0,
                days_mask: 0x3E,
                snooze_mins: 10,
                enabled: true,
                ringing: false,
                snooze_remaining_secs: 0,
            },
            AlarmEntry {
                id: 2,
                label: "Standup".to_string(),
                hour: 8,
                minute: 30,
                days_mask: 0x3E,
                snooze_mins: 10,
                enabled: false,
                ringing: false,
                snooze_remaining_secs: 0,
            },
        ];

        let mut cities = Vec::with_capacity(4);
        for &(name, region, offset) in &UWP_CITY_CATALOG[..4] {
            cities.push(WorldCity {
                name: name.to_string(),
                region: region.to_string(),
                utc_offset_mins: offset,
            });
        }

        Self {
            page: ClockPage::Focus,
            nav_expanded: true,
            closed: false,
            width: UWP_CLOCK_DEFAULT_W,
            height: UWP_CLOCK_DEFAULT_H,
            focus: FocusState {
                duration_mins: 30,
                remaining_ms: 30 * 60 * 1000,
                running: false,
                in_break: false,
                skip_breaks: false,
                compact_mode: false,
                daily_goal_mins: 30,
                today_focus_secs: 0,
                streak_days: 1,
                completed_sessions: 0,
            },
            timers,
            next_timer_id: 4,
            alarms,
            selected_alarm: 0,
            next_alarm_id: 3,
            stopwatch: StopwatchState {
                elapsed_ms: 0,
                last_lap_total_ms: 0,
                running: false,
                expanded: false,
                laps: Vec::new(),
            },
            world: WorldClockState {
                utc_seconds_of_day: 14 * 3600 + 30 * 60,
                utc_ms_frac: 0,
                utc_day_of_week: 1,
                compare_offset_mins: 0,
                cities,
                next_catalog_idx: 4,
            },
            settings: ClockSettings {
                theme: ClockTheme::Win11Dark,
                use_24h: false,
                show_seconds: false,
                sound_enabled: true,
            },
            hovered_id: None,
            account_name: "Darcy Reed",
            account_email: "darcy.reed@vibeos.local",
        }
    }

    pub fn add_timer(&mut self, label: &str, duration_ms: u64) {
        if self.timers.len() >= UWP_MAX_TIMERS || duration_ms == 0 {
            return;
        }
        let id = self.next_timer_id;
        self.next_timer_id += 1;
        self.timers.push(TimerEntry {
            id,
            label: label.to_string(),
            total_ms: duration_ms,
            remaining_ms: duration_ms,
            running: false,
            ringing: false,
        });
    }

    pub fn delete_timer(&mut self, index: usize) {
        if index < self.timers.len() {
            self.timers.remove(index);
        }
    }

    pub fn add_alarm(&mut self, hour: u8, minute: u8, label: &str) {
        if self.alarms.len() >= UWP_MAX_ALARMS {
            return;
        }
        let id = self.next_alarm_id;
        self.next_alarm_id += 1;
        self.alarms.push(AlarmEntry {
            id,
            label: label.to_string(),
            hour: hour % 24,
            minute: minute % 60,
            days_mask: 0x7F,
            snooze_mins: 10,
            enabled: true,
            ringing: false,
            snooze_remaining_secs: 0,
        });
        self.selected_alarm = self.alarms.len() - 1;
    }

    pub fn delete_alarm(&mut self, index: usize) {
        if index >= self.alarms.len() {
            return;
        }
        self.alarms.remove(index);
        if self.alarms.is_empty() {
            self.selected_alarm = 0;
        } else if self.selected_alarm >= self.alarms.len() {
            self.selected_alarm = self.alarms.len() - 1;
        }
    }

    pub fn stopwatch_lap(&mut self) {
        if !self.stopwatch.running || self.stopwatch.laps.len() >= UWP_MAX_LAPS {
            return;
        }
        let idx = (self.stopwatch.laps.len() + 1) as u32;
        let total_ms = self.stopwatch.elapsed_ms;
        let split_ms = total_ms.saturating_sub(self.stopwatch.last_lap_total_ms);
        self.stopwatch.last_lap_total_ms = total_ms;
        self.stopwatch.laps.push(StopwatchLap {
            index: idx,
            split_ms,
            total_ms,
        });
    }

    pub fn stopwatch_extremes(&self) -> (Option<usize>, Option<usize>) {
        if self.stopwatch.laps.len() < 2 {
            return (None, None);
        }
        let mut fast = 0usize;
        let mut slow = 0usize;
        for (i, lap) in self.stopwatch.laps.iter().enumerate().skip(1) {
            if lap.split_ms < self.stopwatch.laps[fast].split_ms {
                fast = i;
            }
            if lap.split_ms > self.stopwatch.laps[slow].split_ms {
                slow = i;
            }
        }
        (Some(fast), Some(slow))
    }

    pub fn world_city_local_time(&self, utc_offset_mins: i16) -> LocalCityTime {
        let mut total_secs = self.world.utc_seconds_of_day as i32
            + (utc_offset_mins as i32 + self.world.compare_offset_mins as i32) * 60;
        let mut delta = 0i8;
        while total_secs < 0 {
            total_secs += 86400;
            delta -= 1;
        }
        while total_secs >= 86400 {
            total_secs -= 86400;
            delta += 1;
        }
        let hour = (total_secs / 3600) as u8;
        let minute = ((total_secs % 3600) / 60) as u8;
        let second = (total_secs % 60) as u8;
        LocalCityTime {
            hour,
            minute,
            second,
            day_delta: delta,
            is_daytime: (6..18).contains(&hour),
        }
    }

    pub fn world_add_next_city(&mut self) {
        if self.world.cities.len() >= UWP_MAX_WORLD_CITIES {
            return;
        }
        let idx = self.world.next_catalog_idx % UWP_CITY_CATALOG.len();
        self.world.next_catalog_idx += 1;
        let (name, region, offset) = UWP_CITY_CATALOG[idx];
        self.world.cities.push(WorldCity {
            name: name.to_string(),
            region: region.to_string(),
            utc_offset_mins: offset,
        });
    }

    pub fn world_remove_city(&mut self, index: usize) {
        if index >= self.world.cities.len() || self.world.cities.len() <= 1 {
            return;
        }
        self.world.cities.remove(index);
    }

    /// Advances Focus, Timers, Stopwatch, World Clock, and Alarm triggers (1:1 with `uwp_clock_tick`).
    pub fn tick(&mut self, delta_ms: u64) {
        if delta_ms == 0 {
            return;
        }

        // 1. Focus session countdown.
        if self.focus.running {
            if delta_ms >= self.focus.remaining_ms {
                let consumed = self.focus.remaining_ms;
                if !self.focus.in_break {
                    self.focus.today_focus_secs += (consumed / 1000) as u32;
                    self.focus.completed_sessions += 1;
                    if self.focus.today_focus_secs >= self.focus.daily_goal_mins * 60
                        && self.focus.streak_days < 365
                    {
                        self.focus.streak_days += 1;
                    }
                }
                self.focus.remaining_ms = 0;
                self.focus.running = false;
            } else {
                self.focus.remaining_ms -= delta_ms;
                if !self.focus.in_break {
                    self.focus.today_focus_secs += (delta_ms / 1000) as u32;
                }
            }
        }

        // 2. Active countdown timers.
        for t in &mut self.timers {
            if !t.running {
                continue;
            }
            if delta_ms >= t.remaining_ms {
                t.remaining_ms = 0;
                t.running = false;
                t.ringing = true;
            } else {
                t.remaining_ms -= delta_ms;
            }
        }

        // 3. Stopwatch elapsed time.
        if self.stopwatch.running {
            self.stopwatch.elapsed_ms = self.stopwatch.elapsed_ms.saturating_add(delta_ms);
        }

        // 4. World clock UTC advance and alarm matching.
        let total_ms = (self.world.utc_ms_frac as u64) + delta_ms;
        let whole_secs = total_ms / 1000;
        self.world.utc_ms_frac = (total_ms % 1000) as u16;

        if whole_secs > 0 {
            let new_secs = (self.world.utc_seconds_of_day as u64) + whole_secs;
            let day_adv = new_secs / 86400;
            self.world.utc_seconds_of_day = (new_secs % 86400) as u32;
            self.world.utc_day_of_week =
                (((self.world.utc_day_of_week as u64) + day_adv) % 7) as u8;

            let cur_h = (self.world.utc_seconds_of_day / 3600) as u8;
            let cur_m = ((self.world.utc_seconds_of_day % 3600) / 60) as u8;
            let cur_s = (self.world.utc_seconds_of_day % 60) as u8;
            let day_bit = 1u8 << self.world.utc_day_of_week;

            for a in &mut self.alarms {
                if !a.enabled {
                    continue;
                }
                if a.snooze_remaining_secs > 0 {
                    if whole_secs >= a.snooze_remaining_secs as u64 {
                        a.snooze_remaining_secs = 0;
                        a.ringing = true;
                    } else {
                        a.snooze_remaining_secs -= whole_secs as u32;
                    }
                } else if (a.days_mask & day_bit) != 0
                    && a.hour == cur_h
                    && a.minute == cur_m
                    && cur_s == 0
                {
                    a.ringing = true;
                }
            }
        }
    }

    /// Computes exact pixel layout geometry (1:1 with `uwp_clock_compute_layout`).
    pub fn compute_layout(&self) -> UwpClockLayout {
        let w = self.width.max(UWP_CLOCK_MIN_W);
        let h = self.height.max(UWP_CLOCK_MIN_H);
        let nav_w = if w < 600 {
            UWP_CLOCK_NAV_COMPACT
        } else if self.nav_expanded {
            UWP_CLOCK_NAV_EXPANDED
        } else {
            UWP_CLOCK_NAV_COMPACT
        };

        let sidebar = UwpClockRect::new(0, 0, nav_w, h);
        let header = UwpClockRect::new(nav_w, 0, w - nav_w, UWP_CLOCK_HEADER_H);
        let content = UwpClockRect::new(nav_w, UWP_CLOCK_HEADER_H, w - nav_w, h - UWP_CLOCK_HEADER_H);

        let mut hits = Vec::with_capacity(48);
        let mut push_hit = |control_id: u32, rect: UwpClockRect| {
            hits.push(UwpClockHitRegion { control_id, rect });
        };

        // Sidebar navigation controls.
        push_hit(IDC_NAV_TOGGLE, UwpClockRect::new(8, 10, 36, 32));
        const NAV_IDS: [u32; 5] = [
            IDC_NAV_FOCUS,
            IDC_NAV_TIMER,
            IDC_NAV_ALARM,
            IDC_NAV_STOPWATCH,
            IDC_NAV_WORLD_CLOCK,
        ];
        for (i, &id) in NAV_IDS.iter().enumerate() {
            push_hit(id, UwpClockRect::new(6, 56 + (i as i32) * 44, nav_w - 12, 38));
        }
        push_hit(IDC_NAV_SETTINGS, UwpClockRect::new(6, h - 48, nav_w - 12, 38));

        let cx = content.x + 24;
        let cy = content.y + 16;
        let cw = content.w - 48;

        match self.page {
            ClockPage::Focus => {
                let left_w = if cw > 540 { (cw * 58) / 100 } else { cw };
                push_hit(IDC_FOCUS_DUR_DEC, UwpClockRect::new(cx + 24, cy + 168, 44, 34));
                push_hit(IDC_FOCUS_DUR_INC, UwpClockRect::new(cx + 188, cy + 168, 44, 34));
                push_hit(IDC_FOCUS_SKIP_BREAKS, UwpClockRect::new(cx + 24, cy + 216, 210, 28));
                push_hit(IDC_FOCUS_START_PAUSE, UwpClockRect::new(cx + 24, cy + 260, 140, 38));
                push_hit(IDC_FOCUS_RESET, UwpClockRect::new(cx + 176, cy + 260, 96, 38));
                push_hit(IDC_FOCUS_COMPACT, UwpClockRect::new(cx + left_w - 110, cy + 16, 94, 30));

                let gx = if cw > 540 { cx + left_w + 16 } else { cx };
                let gy = if cw > 540 { cy } else { cy + 324 };
                push_hit(IDC_FOCUS_GOAL_DEC, UwpClockRect::new(gx + 16, gy + 164, 40, 30));
                push_hit(IDC_FOCUS_GOAL_INC, UwpClockRect::new(gx + 140, gy + 164, 40, 30));
            }
            ClockPage::Timer => {
                push_hit(IDC_TIMER_ADD, UwpClockRect::new(cx, cy, 110, 34));
                push_hit(IDC_TIMER_PRESET_1M, UwpClockRect::new(cx + 122, cy, 72, 34));
                push_hit(IDC_TIMER_PRESET_5M, UwpClockRect::new(cx + 202, cy, 72, 34));
                push_hit(IDC_TIMER_PRESET_10M, UwpClockRect::new(cx + 282, cy, 80, 34));

                let cols = if cw >= 520 { 2 } else { 1 };
                let card_w = if cols == 2 { (cw - 16) / 2 } else { cw };
                let card_h = 200;
                for (i, t) in self.timers.iter().enumerate() {
                    let col = (i as i32) % cols;
                    let row = (i as i32) / cols;
                    let tx = cx + col * (card_w + 16);
                    let ty = cy + 48 + row * (card_h + 16);
                    let idx = i as u32;
                    push_hit(IDC_TIMER_TOGGLE_BASE + idx, UwpClockRect::new(tx + 16, ty + 148, 86, 34));
                    push_hit(IDC_TIMER_RESET_BASE + idx, UwpClockRect::new(tx + 110, ty + 148, 72, 34));
                    push_hit(IDC_TIMER_DELETE_BASE + idx, UwpClockRect::new(tx + card_w - 44, ty + 12, 32, 28));
                    if t.ringing {
                        push_hit(IDC_TIMER_DISMISS_BASE + idx, UwpClockRect::new(tx + 190, ty + 148, 80, 34));
                    }
                }
            }
            ClockPage::Alarm => {
                push_hit(IDC_ALARM_ADD, UwpClockRect::new(cx, cy, 110, 34));
                push_hit(IDC_ALARM_HOUR_INC, UwpClockRect::new(cx + 122, cy, 74, 34));
                push_hit(IDC_ALARM_MIN_INC, UwpClockRect::new(cx + 204, cy, 74, 34));
                push_hit(IDC_ALARM_SNOOZE_CYCLE, UwpClockRect::new(cx + 286, cy, 108, 34));
                push_hit(IDC_ALARM_SNOOZE, UwpClockRect::new(cx + 406, cy, 76, 34));
                push_hit(IDC_ALARM_DISMISS, UwpClockRect::new(cx + 490, cy, 76, 34));

                for i in 0..self.alarms.len() {
                    let ay = cy + 50 + (i as i32) * 76;
                    let idx = i as u32;
                    push_hit(IDC_ALARM_TOGGLE_BASE + idx, UwpClockRect::new(cx + cw - 112, ay + 20, 52, 28));
                    push_hit(IDC_ALARM_DELETE_BASE + idx, UwpClockRect::new(cx + cw - 48, ay + 20, 36, 28));
                    push_hit(IDC_ALARM_SELECT_BASE + idx, UwpClockRect::new(cx, ay, cw - 120, 68));
                }
            }
            ClockPage::Stopwatch => {
                let mid = cx + cw / 2;
                push_hit(IDC_SW_START_PAUSE, UwpClockRect::new(mid - 156, cy + 126, 100, 40));
                push_hit(IDC_SW_LAP, UwpClockRect::new(mid - 46, cy + 126, 92, 40));
                push_hit(IDC_SW_RESET, UwpClockRect::new(mid + 56, cy + 126, 92, 40));
                push_hit(IDC_SW_EXPAND, UwpClockRect::new(cx + cw - 92, cy + 8, 84, 30));
            }
            ClockPage::WorldClock => {
                push_hit(IDC_WC_ADD_CITY, UwpClockRect::new(cx, cy, 114, 34));
                push_hit(IDC_WC_COMPARE_DEC, UwpClockRect::new(cx + 126, cy, 56, 34));
                push_hit(IDC_WC_COMPARE_INC, UwpClockRect::new(cx + 190, cy, 56, 34));
                push_hit(IDC_WC_COMPARE_RESET, UwpClockRect::new(cx + 254, cy, 78, 34));

                for i in 0..self.world.cities.len() {
                    let ry = cy + 50 + (i as i32) * 64;
                    push_hit(IDC_WC_REMOVE_BASE + (i as u32), UwpClockRect::new(cx + cw - 44, ry + 14, 34, 28));
                }
            }
            ClockPage::Settings => {
                push_hit(IDC_SET_THEME_DARK, UwpClockRect::new(cx + 16, cy + 44, 130, 34));
                push_hit(IDC_SET_THEME_LIGHT, UwpClockRect::new(cx + 156, cy + 44, 130, 34));
                push_hit(IDC_SET_THEME_WIN10, UwpClockRect::new(cx + 296, cy + 44, 130, 34));
                push_hit(IDC_SET_24H_TOGGLE, UwpClockRect::new(cx + 16, cy + 104, 220, 34));
                push_hit(IDC_SET_SHOW_SECONDS, UwpClockRect::new(cx + 16, cy + 152, 220, 34));
                push_hit(IDC_SET_SOUND_TOGGLE, UwpClockRect::new(cx + 16, cy + 200, 220, 34));
            }
        }

        UwpClockLayout {
            width: w,
            height: h,
            sidebar,
            header,
            content,
            hits,
        }
    }

    pub fn hit_test(&self, x: i32, y: i32) -> Option<u32> {
        let layout = self.compute_layout();
        for region in &layout.hits {
            if region.rect.contains(x, y) {
                return Some(region.control_id);
            }
        }
        None
    }

    /// Dispatches a Win32/UWP command ID (1:1 with `uwp_clock_dispatch_command`).
    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDC_NAV_TOGGLE => {
                self.nav_expanded = !self.nav_expanded;
                return true;
            }
            IDC_NAV_FOCUS => {
                self.page = ClockPage::Focus;
                return true;
            }
            IDC_NAV_TIMER => {
                self.page = ClockPage::Timer;
                return true;
            }
            IDC_NAV_ALARM => {
                self.page = ClockPage::Alarm;
                return true;
            }
            IDC_NAV_STOPWATCH => {
                self.page = ClockPage::Stopwatch;
                return true;
            }
            IDC_NAV_WORLD_CLOCK => {
                self.page = ClockPage::WorldClock;
                return true;
            }
            IDC_NAV_SETTINGS => {
                self.page = ClockPage::Settings;
                return true;
            }

            // Focus sessions
            IDC_FOCUS_DUR_DEC => {
                if !self.focus.running && self.focus.duration_mins > 15 {
                    self.focus.duration_mins -= 15;
                    self.focus.remaining_ms = (self.focus.duration_mins as u64) * 60 * 1000;
                }
                return true;
            }
            IDC_FOCUS_DUR_INC => {
                if !self.focus.running && self.focus.duration_mins < 240 {
                    self.focus.duration_mins += 15;
                    self.focus.remaining_ms = (self.focus.duration_mins as u64) * 60 * 1000;
                }
                return true;
            }
            IDC_FOCUS_SKIP_BREAKS => {
                self.focus.skip_breaks = !self.focus.skip_breaks;
                return true;
            }
            IDC_FOCUS_START_PAUSE => {
                if self.focus.remaining_ms == 0 {
                    self.focus.remaining_ms = (self.focus.duration_mins as u64) * 60 * 1000;
                }
                self.focus.running = !self.focus.running;
                return true;
            }
            IDC_FOCUS_RESET => {
                self.focus.running = false;
                self.focus.in_break = false;
                self.focus.remaining_ms = (self.focus.duration_mins as u64) * 60 * 1000;
                return true;
            }
            IDC_FOCUS_GOAL_DEC => {
                if self.focus.daily_goal_mins > 15 {
                    self.focus.daily_goal_mins -= 15;
                }
                return true;
            }
            IDC_FOCUS_GOAL_INC => {
                if self.focus.daily_goal_mins < 240 {
                    self.focus.daily_goal_mins += 15;
                }
                return true;
            }
            IDC_FOCUS_COMPACT => {
                self.focus.compact_mode = !self.focus.compact_mode;
                return true;
            }

            // Timers
            IDC_TIMER_ADD => {
                self.add_timer("3 min", 3 * 60 * 1000);
                return true;
            }
            IDC_TIMER_PRESET_1M => {
                self.add_timer("1 min", 60 * 1000);
                return true;
            }
            IDC_TIMER_PRESET_5M => {
                self.add_timer("5 min", 5 * 60 * 1000);
                return true;
            }
            IDC_TIMER_PRESET_10M => {
                self.add_timer("10 min", 10 * 60 * 1000);
                return true;
            }

            // Alarms
            IDC_ALARM_ADD => {
                self.add_alarm(9, 0, "Alarm");
                return true;
            }
            IDC_ALARM_HOUR_INC => {
                if let Some(a) = self.alarms.get_mut(self.selected_alarm) {
                    a.hour = (a.hour + 1) % 24;
                }
                return true;
            }
            IDC_ALARM_MIN_INC => {
                if let Some(a) = self.alarms.get_mut(self.selected_alarm) {
                    a.minute = (a.minute + 5) % 60;
                }
                return true;
            }
            IDC_ALARM_SNOOZE_CYCLE => {
                if let Some(a) = self.alarms.get_mut(self.selected_alarm) {
                    a.snooze_mins = match a.snooze_mins {
                        5 => 10,
                        10 => 15,
                        15 => 20,
                        _ => 5,
                    };
                }
                return true;
            }
            IDC_ALARM_SNOOZE => {
                for a in &mut self.alarms {
                    if a.ringing {
                        a.ringing = false;
                        a.snooze_remaining_secs = (a.snooze_mins as u32) * 60;
                    }
                }
                return true;
            }
            IDC_ALARM_DISMISS => {
                for a in &mut self.alarms {
                    a.ringing = false;
                    a.snooze_remaining_secs = 0;
                }
                return true;
            }

            // Stopwatch
            IDC_SW_START_PAUSE => {
                self.stopwatch.running = !self.stopwatch.running;
                return true;
            }
            IDC_SW_LAP => {
                self.stopwatch_lap();
                return true;
            }
            IDC_SW_RESET => {
                self.stopwatch.running = false;
                self.stopwatch.elapsed_ms = 0;
                self.stopwatch.last_lap_total_ms = 0;
                self.stopwatch.laps.clear();
                return true;
            }
            IDC_SW_EXPAND => {
                self.stopwatch.expanded = !self.stopwatch.expanded;
                return true;
            }

            // World clock
            IDC_WC_ADD_CITY => {
                self.world_add_next_city();
                return true;
            }
            IDC_WC_COMPARE_DEC => {
                if self.world.compare_offset_mins > -720 {
                    self.world.compare_offset_mins -= 60;
                }
                return true;
            }
            IDC_WC_COMPARE_INC => {
                if self.world.compare_offset_mins < 720 {
                    self.world.compare_offset_mins += 60;
                }
                return true;
            }
            IDC_WC_COMPARE_RESET => {
                self.world.compare_offset_mins = 0;
                return true;
            }

            // Settings
            IDC_SET_THEME_DARK => {
                self.settings.theme = ClockTheme::Win11Dark;
                return true;
            }
            IDC_SET_THEME_LIGHT => {
                self.settings.theme = ClockTheme::Win11Light;
                return true;
            }
            IDC_SET_THEME_WIN10 => {
                self.settings.theme = ClockTheme::Win10Light;
                return true;
            }
            IDC_SET_24H_TOGGLE => {
                self.settings.use_24h = !self.settings.use_24h;
                return true;
            }
            IDC_SET_SHOW_SECONDS => {
                self.settings.show_seconds = !self.settings.show_seconds;
                return true;
            }
            IDC_SET_SOUND_TOGGLE => {
                self.settings.sound_enabled = !self.settings.sound_enabled;
                return true;
            }
            _ => {}
        }

        // Indexed timer commands.
        if (IDC_TIMER_TOGGLE_BASE..IDC_TIMER_TOGGLE_BASE + UWP_MAX_TIMERS as u32).contains(&cmd_id) {
            let idx = (cmd_id - IDC_TIMER_TOGGLE_BASE) as usize;
            if let Some(t) = self.timers.get_mut(idx) {
                if t.remaining_ms == 0 {
                    t.remaining_ms = t.total_ms;
                    t.ringing = false;
                }
                t.running = !t.running;
                return true;
            }
        }
        if (IDC_TIMER_RESET_BASE..IDC_TIMER_RESET_BASE + UWP_MAX_TIMERS as u32).contains(&cmd_id) {
            let idx = (cmd_id - IDC_TIMER_RESET_BASE) as usize;
            if let Some(t) = self.timers.get_mut(idx) {
                t.running = false;
                t.ringing = false;
                t.remaining_ms = t.total_ms;
                return true;
            }
        }
        if (IDC_TIMER_DELETE_BASE..IDC_TIMER_DELETE_BASE + UWP_MAX_TIMERS as u32).contains(&cmd_id) {
            self.delete_timer((cmd_id - IDC_TIMER_DELETE_BASE) as usize);
            return true;
        }
        if (IDC_TIMER_DISMISS_BASE..IDC_TIMER_DISMISS_BASE + UWP_MAX_TIMERS as u32).contains(&cmd_id) {
            let idx = (cmd_id - IDC_TIMER_DISMISS_BASE) as usize;
            if let Some(t) = self.timers.get_mut(idx) {
                t.ringing = false;
                t.remaining_ms = t.total_ms;
                return true;
            }
        }

        // Indexed alarm commands.
        if (IDC_ALARM_TOGGLE_BASE..IDC_ALARM_TOGGLE_BASE + UWP_MAX_ALARMS as u32).contains(&cmd_id) {
            let idx = (cmd_id - IDC_ALARM_TOGGLE_BASE) as usize;
            if let Some(a) = self.alarms.get_mut(idx) {
                a.enabled = !a.enabled;
                if !a.enabled {
                    a.ringing = false;
                    a.snooze_remaining_secs = 0;
                }
                return true;
            }
        }
        if (IDC_ALARM_SELECT_BASE..IDC_ALARM_SELECT_BASE + UWP_MAX_ALARMS as u32).contains(&cmd_id) {
            let idx = (cmd_id - IDC_ALARM_SELECT_BASE) as usize;
            if idx < self.alarms.len() {
                self.selected_alarm = idx;
                return true;
            }
        }
        if (IDC_ALARM_DELETE_BASE..IDC_ALARM_DELETE_BASE + UWP_MAX_ALARMS as u32).contains(&cmd_id) {
            self.delete_alarm((cmd_id - IDC_ALARM_DELETE_BASE) as usize);
            return true;
        }

        // Indexed world clock commands.
        if (IDC_WC_REMOVE_BASE..IDC_WC_REMOVE_BASE + UWP_MAX_WORLD_CITIES as u32).contains(&cmd_id) {
            self.world_remove_city((cmd_id - IDC_WC_REMOVE_BASE) as usize);
            return true;
        }

        false
    }

    /// Win32 WndProc message dispatch (1:1 with `uwp_clock_wndproc`).
    pub fn wndproc(&mut self, msg: u32, wparam: u64, lparam: i64) -> i32 {
        match msg {
            UWP_WM_CREATE => {
                *self = Self::new();
                0
            }
            UWP_WM_SIZE => {
                let w = (lparam & 0xFFFF) as i32;
                let h = ((lparam >> 16) & 0xFFFF) as i32;
                self.width = w.max(UWP_CLOCK_MIN_W);
                self.height = h.max(UWP_CLOCK_MIN_H);
                0
            }
            UWP_WM_COMMAND => {
                if self.dispatch_command((wparam & 0xFFFF) as u32) {
                    0
                } else {
                    1
                }
            }
            UWP_WM_TIMER => {
                if (wparam as u32) == UWP_TIMER_ID_TICK {
                    let delta = if lparam > 0 { lparam as u64 } else { 100 };
                    self.tick(delta);
                    0
                } else {
                    1
                }
            }
            UWP_WM_MOUSEMOVE => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let hit = self.hit_test(x, y);
                if self.hovered_id != hit {
                    self.hovered_id = hit;
                    0
                } else {
                    1
                }
            }
            UWP_WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if let Some(hit) = self.hit_test(x, y) {
                    self.dispatch_command(hit);
                    0
                } else {
                    1
                }
            }
            UWP_WM_KEYDOWN => match wparam as u32 {
                UWP_VK_1 => i32::from(!self.dispatch_command(IDC_NAV_FOCUS)),
                UWP_VK_2 => i32::from(!self.dispatch_command(IDC_NAV_TIMER)),
                UWP_VK_3 => i32::from(!self.dispatch_command(IDC_NAV_ALARM)),
                UWP_VK_4 => i32::from(!self.dispatch_command(IDC_NAV_STOPWATCH)),
                UWP_VK_5 => i32::from(!self.dispatch_command(IDC_NAV_WORLD_CLOCK)),
                UWP_VK_6 => i32::from(!self.dispatch_command(IDC_NAV_SETTINGS)),
                UWP_VK_LEFT => match self.page {
                    ClockPage::Focus => i32::from(!self.dispatch_command(IDC_FOCUS_DUR_DEC)),
                    ClockPage::WorldClock => i32::from(!self.dispatch_command(IDC_WC_COMPARE_DEC)),
                    _ => 1,
                },
                UWP_VK_RIGHT => match self.page {
                    ClockPage::Focus => i32::from(!self.dispatch_command(IDC_FOCUS_DUR_INC)),
                    ClockPage::WorldClock => i32::from(!self.dispatch_command(IDC_WC_COMPARE_INC)),
                    _ => 1,
                },
                UWP_VK_SPACE => match self.page {
                    ClockPage::Focus => i32::from(!self.dispatch_command(IDC_FOCUS_START_PAUSE)),
                    ClockPage::Stopwatch => i32::from(!self.dispatch_command(IDC_SW_START_PAUSE)),
                    _ => 1,
                },
                UWP_VK_L => {
                    if self.page == ClockPage::Stopwatch {
                        i32::from(!self.dispatch_command(IDC_SW_LAP))
                    } else {
                        1
                    }
                }
                UWP_VK_R => match self.page {
                    ClockPage::Stopwatch => i32::from(!self.dispatch_command(IDC_SW_RESET)),
                    ClockPage::Focus => i32::from(!self.dispatch_command(IDC_FOCUS_RESET)),
                    _ => 1,
                },
                UWP_VK_ESCAPE => i32::from(!self.dispatch_command(IDC_ALARM_DISMISS)),
                _ => 1,
            },
            UWP_WM_CLOSE => {
                self.closed = true;
                0
            }
            _ => 1,
        }
    }

    /// Instantiates a live `RecompDialogTree` synchronized with current UWP Clock state.
    pub fn dialog_tree(&self) -> RecompDialogTree {
        let mut tree = RecompDialogTree::from_spec(
            self.page.dialog_spec(),
            0x2100_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        tree.set_dlg_item_text(IDC_PAGE_TITLE, self.page.title());
        match self.page {
            ClockPage::Focus => {
                tree.set_dlg_item_text(
                    IDC_FOCUS_TIME_DISPLAY,
                    format_countdown_ms(self.focus.remaining_ms),
                );
                tree.set_dlg_item_text(
                    IDC_FOCUS_DUR_LABEL,
                    format!("{} mins", self.focus.duration_mins),
                );
                tree.set_dlg_item_text(
                    IDC_FOCUS_START_PAUSE,
                    if self.focus.running {
                        "Pause"
                    } else {
                        "Start focus session"
                    },
                );
                tree.set_dlg_item_text(
                    IDC_FOCUS_GOAL_LABEL,
                    format!("Daily goal: {} min", self.focus.daily_goal_mins),
                );
                tree.set_dlg_item_text(
                    IDC_FOCUS_STREAK_LABEL,
                    format!("Streak: {} days", self.focus.streak_days),
                );
                if let Some(c) = tree
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_FOCUS_SKIP_BREAKS)
                {
                    c.checked = self.focus.skip_breaks;
                }
            }
            ClockPage::Stopwatch => {
                tree.set_dlg_item_text(IDC_SW_DISPLAY, format_stopwatch_ms(self.stopwatch.elapsed_ms));
                tree.set_dlg_item_text(
                    IDC_SW_START_PAUSE,
                    if self.stopwatch.running { "Pause" } else { "Start" },
                );
            }
            ClockPage::WorldClock => {
                let hrs = self.world.compare_offset_mins / 60;
                tree.set_dlg_item_text(
                    IDC_WC_COMPARE_LABEL,
                    if hrs >= 0 {
                        format!("Compare: +{hrs}h")
                    } else {
                        format!("Compare: {hrs}h")
                    },
                );
            }
            ClockPage::Settings => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_SET_24H_TOGGLE => c.checked = self.settings.use_24h,
                        IDC_SET_SHOW_SECONDS => c.checked = self.settings.show_seconds,
                        IDC_SET_SOUND_TOGGLE => c.checked = self.settings.sound_enabled,
                        _ => {}
                    }
                }
            }
            ClockPage::Timer | ClockPage::Alarm => {}
        }
        tree
    }

    // -----------------------------------------------------------------------
    // WinUI 3 / Fluent RGBA32 rendering
    // -----------------------------------------------------------------------

    pub fn render_rgba32(&self) -> (u32, u32, Vec<u8>) {
        let w = self.width.max(UWP_CLOCK_MIN_W) as u32;
        let h = self.height.max(UWP_CLOCK_MIN_H) as u32;
        let buf = self.render_rgba32_sized(w, h);
        (w, h, buf)
    }

    pub fn render_rgba32_sized(&self, width: u32, height: u32) -> Vec<u8> {
        let mut sized = self.clone();
        sized.width = width as i32;
        sized.height = height as i32;
        let layout = sized.compute_layout();
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        if w == 0 || h == 0 {
            return buf;
        }

        let dark = self.settings.theme.is_dark();
        let era = self.settings.theme.theme_era();
        let bg = if dark {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            [0xF3, 0xF3, 0xF3, 0xFF]
        };
        let sidebar_bg = if dark {
            [0x1A, 0x1A, 0x1D, 0xFF]
        } else {
            [0xEA, 0xEE, 0xF5, 0xFF]
        };
        let card_bg = if dark {
            [0x2B, 0x2B, 0x2F, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let card_border = if dark {
            [0x3D, 0x3D, 0x42, 0xFF]
        } else {
            [0xDC, 0xDC, 0xE2, 0xFF]
        };
        let text_primary = if dark {
            [0xF5, 0xF5, 0xF5, 0xFF]
        } else {
            [0x1B, 0x1B, 0x1B, 0xFF]
        };
        let text_secondary = if dark {
            [0xAE, 0xAE, 0xB6, 0xFF]
        } else {
            [0x5E, 0x5E, 0x66, 0xFF]
        };
        let accent = if dark {
            [0x60, 0xCD, 0xFF, 0xFF]
        } else {
            [0x00, 0x67, 0xC0, 0xFF]
        };
        let accent_text = if dark {
            [0x10, 0x10, 0x10, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let ring_track = if dark {
            [0x3E, 0x3E, 0x45, 0xFF]
        } else {
            [0xE0, 0xE3, 0xEA, 0xFF]
        };

        fill_rect_rgba32(&mut buf, w, h, UwpClockRect::new(0, 0, width as i32, height as i32), bg);
        fill_rect_rgba32(&mut buf, w, h, layout.sidebar, sidebar_bg);
        fill_rect_rgba32(
            &mut buf,
            w,
            h,
            UwpClockRect::new(layout.sidebar.w - 1, 0, 1, height as i32),
            card_border,
        );

        // Hamburger toggle button.
        let toggle_rect = UwpClockRect::new(8, 10, 36, 32);
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            toggle_rect.to_theme_rect(),
            Some("="),
            0,
        );

        // Sidebar navigation items.
        let nav_items = [
            (IDC_NAV_FOCUS, ClockPage::Focus, "Focus sessions", "F"),
            (IDC_NAV_TIMER, ClockPage::Timer, "Timer", "T"),
            (IDC_NAV_ALARM, ClockPage::Alarm, "Alarm", "A"),
            (IDC_NAV_STOPWATCH, ClockPage::Stopwatch, "Stopwatch", "S"),
            (IDC_NAV_WORLD_CLOCK, ClockPage::WorldClock, "World clock", "W"),
        ];
        let nav_w = layout.sidebar.w;
        for (i, &(nav_id, pg, label, short_lbl)) in nav_items.iter().enumerate() {
            let item_rect = UwpClockRect::new(6, 56 + (i as i32) * 44, nav_w - 12, 38);
            let selected = self.page == pg;
            let hovered = self.hovered_id == Some(nav_id);
            if selected {
                let sel_bg = if dark {
                    [0x32, 0x32, 0x38, 0xFF]
                } else {
                    [0xDF, 0xE7, 0xF2, 0xFF]
                };
                fill_rect_rgba32(&mut buf, w, h, item_rect, sel_bg);
                fill_rect_rgba32(
                    &mut buf,
                    w,
                    h,
                    UwpClockRect::new(item_rect.x + 2, item_rect.y + 9, 3, 20),
                    accent,
                );
            } else if hovered {
                let hov_bg = if dark {
                    [0x28, 0x28, 0x2E, 0xFF]
                } else {
                    [0xE6, 0xEC, 0xF5, 0xFF]
                };
                fill_rect_rgba32(&mut buf, w, h, item_rect, hov_bg);
            }
            let txt = if nav_w > 100 { label } else { short_lbl };
            draw_text_rgba32(
                &mut buf,
                w,
                item_rect.x + 14,
                item_rect.y + 12,
                txt,
                text_primary,
                if selected {
                    TextStyle::bold(12.0)
                } else {
                    TextStyle::regular(12.0)
                },
                item_rect.x + item_rect.w - 6,
            );
        }

        // Settings item pinned to bottom of sidebar.
        let set_rect = UwpClockRect::new(6, (height as i32) - 48, nav_w - 12, 38);
        if self.page == ClockPage::Settings {
            let sel_bg = if dark {
                [0x32, 0x32, 0x38, 0xFF]
            } else {
                [0xDF, 0xE7, 0xF2, 0xFF]
            };
            fill_rect_rgba32(&mut buf, w, h, set_rect, sel_bg);
            fill_rect_rgba32(
                &mut buf,
                w,
                h,
                UwpClockRect::new(set_rect.x + 2, set_rect.y + 9, 3, 20),
                accent,
            );
        }
        draw_text_rgba32(
            &mut buf,
            w,
            set_rect.x + 14,
            set_rect.y + 12,
            if nav_w > 100 { "Settings" } else { "*" },
            text_primary,
            TextStyle::regular(12.0),
            set_rect.x + set_rect.w - 6,
        );

        // Header title.
        draw_text_rgba32(
            &mut buf,
            w,
            layout.header.x + 24,
            layout.header.y + 16,
            self.page.title(),
            text_primary,
            TextStyle::bold(18.0),
            layout.header.x + layout.header.w - 16,
        );

        // Page body.
        let cx = layout.content.x + 24;
        let cy = layout.content.y + 16;
        let cw = layout.content.w - 48;

        match self.page {
            ClockPage::Focus => {
                let left_w = if cw > 540 { (cw * 58) / 100 } else { cw };
                let main_card = UwpClockRect::new(cx, cy, left_w, 316);
                draw_card_rgba32(&mut buf, w, h, main_card, card_bg, card_border);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cx + 20,
                    cy + 18,
                    "Get ready to focus",
                    text_primary,
                    TextStyle::bold(15.0),
                    cx + left_w - 120,
                );
                let total_ms = (self.focus.duration_mins as u64) * 60 * 1000;
                let permille = uwp_progress_permille(self.focus.remaining_ms, total_ms);
                draw_ring_rgba32(
                    &mut buf,
                    w,
                    h,
                    cx + left_w - 92,
                    cy + 148,
                    48,
                    8,
                    permille,
                    ring_track,
                    accent,
                );
                let time_str = format_countdown_ms(self.focus.remaining_ms);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cx + 24,
                    cy + 76,
                    &time_str,
                    text_primary,
                    TextStyle::bold(32.0),
                    cx + left_w - 150,
                );
                let breaks = uwp_focus_break_count(self.focus.duration_mins, self.focus.skip_breaks);
                let break_txt = if breaks == 0 {
                    "You will have no breaks".to_string()
                } else {
                    format!("You will have {breaks} break(s)")
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cx + 24,
                    cy + 126,
                    &break_txt,
                    text_secondary,
                    TextStyle::regular(12.0),
                    cx + left_w - 150,
                );
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(cx + 24, cy + 168, 44, 34),
                    "-15",
                    false,
                    accent,
                    accent_text,
                );
                let dur_label = format!("{} mins", self.focus.duration_mins);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cx + 82,
                    cy + 178,
                    &dur_label,
                    text_primary,
                    TextStyle::bold(13.0),
                    cx + 182,
                );
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(cx + 188, cy + 168, 44, 34),
                    "+15",
                    false,
                    accent,
                    accent_text,
                );
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::CheckBox,
                    if self.focus.skip_breaks {
                        ControlState::Checked
                    } else {
                        ControlState::Normal
                    },
                    ThemeRect::new(cx + 24, cy + 218, 18, 18),
                    None,
                    0,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cx + 48,
                    cy + 220,
                    "Skip breaks",
                    text_primary,
                    TextStyle::regular(12.0),
                    cx + 230,
                );
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(cx + 24, cy + 260, 140, 38),
                    if self.focus.running { "Pause" } else { "Start focus" },
                    true,
                    accent,
                    accent_text,
                );
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(cx + 176, cy + 260, 96, 38),
                    "Reset",
                    false,
                    accent,
                    accent_text,
                );
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(cx + left_w - 110, cy + 16, 94, 30),
                    if self.focus.compact_mode { "Expand" } else { "Mini view" },
                    false,
                    accent,
                    accent_text,
                );

                // Daily progress card.
                let gx = if cw > 540 { cx + left_w + 16 } else { cx };
                let gy = if cw > 540 { cy } else { cy + 324 };
                let gw = if cw > 540 { cw - left_w - 16 } else { cw };
                let goal_card = UwpClockRect::new(gx, gy, gw, 220);
                draw_card_rgba32(&mut buf, w, h, goal_card, card_bg, card_border);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    gx + 16,
                    gy + 16,
                    "Daily progress",
                    text_primary,
                    TextStyle::bold(14.0),
                    gx + gw - 16,
                );
                let goal_secs = (self.focus.daily_goal_mins as u64) * 60;
                let done_permille = uwp_progress_permille(self.focus.today_focus_secs as u64, goal_secs);
                draw_ring_rgba32(
                    &mut buf,
                    w,
                    h,
                    gx + gw / 2,
                    gy + 92,
                    40,
                    7,
                    done_permille,
                    ring_track,
                    accent,
                );
                let goal_txt = format!("Goal: {} min", self.focus.daily_goal_mins);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    gx + 16,
                    gy + 140,
                    &goal_txt,
                    text_secondary,
                    TextStyle::regular(12.0),
                    gx + gw - 16,
                );
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(gx + 16, gy + 164, 40, 30),
                    "-",
                    false,
                    accent,
                    accent_text,
                );
                let streak_txt = format!("Streak: {}d", self.focus.streak_days);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    gx + 64,
                    gy + 172,
                    &streak_txt,
                    text_primary,
                    TextStyle::regular(11.0),
                    gx + 138,
                );
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(gx + 140, gy + 164, 40, 30),
                    "+",
                    false,
                    accent,
                    accent_text,
                );
            }
            ClockPage::Timer => {
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx, cy, 110, 34), "+ Add timer", true, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 122, cy, 72, 34), "+1 min", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 202, cy, 72, 34), "+5 min", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 282, cy, 80, 34), "+10 min", false, accent, accent_text);

                let cols = if cw >= 520 { 2 } else { 1 };
                let card_w = if cols == 2 { (cw - 16) / 2 } else { cw };
                let card_h = 200;
                for (i, t) in self.timers.iter().enumerate() {
                    let col = (i as i32) % cols;
                    let row = (i as i32) / cols;
                    let tx = cx + col * (card_w + 16);
                    let ty = cy + 48 + row * (card_h + 16);
                    let border = if t.ringing { [0xFF, 0x6B, 0x6B, 0xFF] } else { card_border };
                    draw_card_rgba32(&mut buf, w, h, UwpClockRect::new(tx, ty, card_w, card_h), card_bg, border);
                    draw_text_rgba32(&mut buf, w, tx + 16, ty + 16, &t.label, text_primary, TextStyle::bold(14.0), tx + card_w - 52);
                    let permille = uwp_progress_permille(t.remaining_ms, t.total_ms);
                    draw_ring_rgba32(&mut buf, w, h, tx + card_w - 64, ty + 90, 36, 6, permille, ring_track, accent);
                    let rem = format_countdown_ms(t.remaining_ms);
                    draw_text_rgba32(&mut buf, w, tx + 16, ty + 68, &rem, text_primary, TextStyle::bold(26.0), tx + card_w - 110);
                    draw_action_button(
                        &mut buf,
                        w,
                        h,
                        era,
                        UwpClockRect::new(tx + 16, ty + 148, 86, 34),
                        if t.running { "Pause" } else { "Start" },
                        true,
                        accent,
                        accent_text,
                    );
                    draw_action_button(&mut buf, w, h, era, UwpClockRect::new(tx + 110, ty + 148, 72, 34), "Reset", false, accent, accent_text);
                    draw_action_button(&mut buf, w, h, era, UwpClockRect::new(tx + card_w - 44, ty + 12, 32, 28), "X", false, accent, accent_text);
                    if t.ringing {
                        draw_action_button(&mut buf, w, h, era, UwpClockRect::new(tx + 190, ty + 148, 80, 34), "Dismiss", true, [0xE8, 0x45, 0x45, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF]);
                    }
                }
            }
            ClockPage::Alarm => {
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx, cy, 110, 34), "+ Add alarm", true, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 122, cy, 74, 34), "+1 hr", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 204, cy, 74, 34), "+5 min", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 286, cy, 108, 34), "Snooze len", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 406, cy, 76, 34), "Snooze", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 490, cy, 76, 34), "Dismiss", false, accent, accent_text);

                for (i, a) in self.alarms.iter().enumerate() {
                    let ay = cy + 50 + (i as i32) * 76;
                    let border = if a.ringing {
                        [0xFF, 0x6B, 0x6B, 0xFF]
                    } else if i == self.selected_alarm {
                        accent
                    } else {
                        card_border
                    };
                    draw_card_rgba32(&mut buf, w, h, UwpClockRect::new(cx, ay, cw, 68), card_bg, border);
                    let tstr = format_clock_time(a.hour, a.minute, 0, self.settings.use_24h, false);
                    draw_text_rgba32(&mut buf, w, cx + 16, ay + 12, &tstr, text_primary, TextStyle::bold(20.0), cx + 180);
                    let sub = format!("{} | {} | snooze {}m", a.label, format_days_mask(a.days_mask), a.snooze_mins);
                    draw_text_rgba32(&mut buf, w, cx + 16, ay + 42, &sub, text_secondary, TextStyle::regular(11.0), cx + cw - 124);
                    draw_toggle_switch(&mut buf, w, h, UwpClockRect::new(cx + cw - 112, ay + 20, 52, 28), a.enabled, accent, card_border);
                    draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + cw - 48, ay + 20, 36, 28), "X", false, accent, accent_text);
                }
            }
            ClockPage::Stopwatch => {
                let hero_card = UwpClockRect::new(cx, cy, cw, 184);
                draw_card_rgba32(&mut buf, w, h, hero_card, card_bg, card_border);
                let disp = format_stopwatch_ms(self.stopwatch.elapsed_ms);
                let mid = cx + cw / 2;
                draw_text_rgba32(&mut buf, w, mid - 112, cy + 44, &disp, text_primary, TextStyle::mono(34.0), cx + cw - 20);
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(mid - 156, cy + 126, 100, 40),
                    if self.stopwatch.running { "Pause" } else { "Start" },
                    true,
                    accent,
                    accent_text,
                );
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(mid - 46, cy + 126, 92, 40), "Lap", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(mid + 56, cy + 126, 92, 40), "Reset", false, accent, accent_text);
                draw_action_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    UwpClockRect::new(cx + cw - 92, cy + 8, 84, 30),
                    if self.stopwatch.expanded { "Normal" } else { "Expand" },
                    false,
                    accent,
                    accent_text,
                );

                // Lap table.
                let lap_top = cy + 200;
                draw_text_rgba32(&mut buf, w, cx + 12, lap_top, "Laps", text_secondary, TextStyle::bold(12.0), cx + 100);
                draw_text_rgba32(&mut buf, w, cx + 120, lap_top, "Time", text_secondary, TextStyle::bold(12.0), cx + 260);
                draw_text_rgba32(&mut buf, w, cx + 280, lap_top, "Total", text_secondary, TextStyle::bold(12.0), cx + 420);
                let (fastest, slowest) = self.stopwatch_extremes();
                for (row_idx, (i, lap)) in self.stopwatch.laps.iter().enumerate().rev().take(8).enumerate() {
                    let ry = lap_top + 24 + (row_idx as i32) * 26;
                    let badge = if fastest == Some(i) {
                        "Fastest"
                    } else if slowest == Some(i) {
                        "Slowest"
                    } else {
                        ""
                    };
                    let idx_s = format!("#{} {}", lap.index, badge);
                    draw_text_rgba32(&mut buf, w, cx + 12, ry, &idx_s, text_primary, TextStyle::regular(12.0), cx + 116);
                    draw_text_rgba32(&mut buf, w, cx + 120, ry, &format_stopwatch_ms(lap.split_ms), text_primary, TextStyle::mono(12.0), cx + 272);
                    draw_text_rgba32(&mut buf, w, cx + 280, ry, &format_stopwatch_ms(lap.total_ms), text_secondary, TextStyle::mono(12.0), cx + 440);
                }
            }
            ClockPage::WorldClock => {
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx, cy, 114, 34), "+ Add city", true, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 126, cy, 56, 34), "-1h", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 190, cy, 56, 34), "+1h", false, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 254, cy, 78, 34), "Now", false, accent, accent_text);
                let cmp_h = self.world.compare_offset_mins / 60;
                let cmp_txt = if cmp_h == 0 {
                    "Live UTC".to_string()
                } else if cmp_h > 0 {
                    format!("Compare +{cmp_h}h")
                } else {
                    format!("Compare {cmp_h}h")
                };
                draw_text_rgba32(&mut buf, w, cx + 344, cy + 10, &cmp_txt, text_secondary, TextStyle::regular(12.0), cx + cw);

                for (i, city) in self.world.cities.iter().enumerate() {
                    let ry = cy + 50 + (i as i32) * 64;
                    draw_card_rgba32(&mut buf, w, h, UwpClockRect::new(cx, ry, cw, 56), card_bg, card_border);
                    let lt = self.world_city_local_time(city.utc_offset_mins);
                    let day_badge = if lt.is_daytime { "DAY" } else { "NGT" };
                    let badge_bg = if lt.is_daytime { [0xF5, 0xB8, 0x2E, 0xFF] } else { [0x3B, 0x4A, 0x7A, 0xFF] };
                    fill_rect_rgba32(&mut buf, w, h, UwpClockRect::new(cx + 12, ry + 14, 38, 26), badge_bg);
                    draw_text_rgba32(&mut buf, w, cx + 16, ry + 20, day_badge, [0x10, 0x10, 0x10, 0xFF], TextStyle::bold(10.0), cx + 48);

                    draw_text_rgba32(&mut buf, w, cx + 62, ry + 10, &city.name, text_primary, TextStyle::bold(14.0), cx + 260);
                    let rel = match lt.day_delta {
                        -1 => "Yesterday",
                        1 => "Tomorrow",
                        _ => "Today",
                    };
                    let meta = format!("{}, {} (UTC{:+})", city.region, rel, city.utc_offset_mins / 60);
                    draw_text_rgba32(&mut buf, w, cx + 62, ry + 32, &meta, text_secondary, TextStyle::regular(11.0), cx + cw - 170);

                    let tstr = format_clock_time(lt.hour, lt.minute, lt.second, self.settings.use_24h, self.settings.show_seconds);
                    draw_text_rgba32(&mut buf, w, cx + cw - 160, ry + 18, &tstr, text_primary, TextStyle::bold(18.0), cx + cw - 50);
                    draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + cw - 44, ry + 14, 34, 28), "X", false, accent, accent_text);
                }
            }
            ClockPage::Settings => {
                draw_card_rgba32(&mut buf, w, h, UwpClockRect::new(cx, cy, cw, 260), card_bg, card_border);
                draw_text_rgba32(&mut buf, w, cx + 16, cy + 16, "App theme", text_primary, TextStyle::bold(14.0), cx + cw - 16);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 16, cy + 44, 130, 34), "Win11 Dark", self.settings.theme == ClockTheme::Win11Dark, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 156, cy + 44, 130, 34), "Win11 Light", self.settings.theme == ClockTheme::Win11Light, accent, accent_text);
                draw_action_button(&mut buf, w, h, era, UwpClockRect::new(cx + 296, cy + 44, 130, 34), "Win10 Fluent", self.settings.theme == ClockTheme::Win10Light, accent, accent_text);

                let rows = [
                    (cy + 104, "Use 24-hour clock", self.settings.use_24h),
                    (cy + 152, "Show seconds in world clock", self.settings.show_seconds),
                    (cy + 200, "Notification sounds", self.settings.sound_enabled),
                ];
                for &(ry, label, checked) in &rows {
                    draw_toggle_switch(&mut buf, w, h, UwpClockRect::new(cx + 16, ry + 3, 48, 26), checked, accent, card_border);
                    draw_theme_text_rgba32(
                        &mut buf,
                        w,
                        era,
                        ControlState::Normal,
                        cx + 76,
                        ry + 9,
                        label,
                        Some(text_primary),
                        cx + cw - 16,
                    );
                }

                // Signed-in account card for Focus sessions sync
                let acct_y = cy + 276;
                if acct_y + 70 <= (height as i32) - 8 {
                    draw_card_rgba32(&mut buf, w, h, UwpClockRect::new(cx, acct_y, cw, 68), card_bg, card_border);
                    let acct_hdr = format!("Account: {}", self.account_name);
                    draw_text_rgba32(&mut buf, w, cx + 16, acct_y + 12, &acct_hdr, text_primary, TextStyle::bold(13.0), cx + cw - 16);
                    let acct_sub = format!("{}  |  Profile: C:\\Users\\user", self.account_email);
                    draw_text_rgba32(&mut buf, w, cx + 16, acct_y + 36, &acct_sub, text_secondary, TextStyle::regular(11.0), cx + cw - 16);
                }
            }
        }

        buf
    }
}

// ---------------------------------------------------------------------------
// Software RGBA32 drawing primitives
// ---------------------------------------------------------------------------

fn fill_rect_rgba32(buf: &mut [u8], stride_px: usize, height_px: usize, r: UwpClockRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(stride_px as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(height_px as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * stride_px * 4;
        for x in x0..x1 {
            let off = row + x * 4;
            buf[off..off + 4].copy_from_slice(&color);
        }
    }
}

fn draw_card_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    r: UwpClockRect,
    fill: [u8; 4],
    border: [u8; 4],
) {
    fill_rect_rgba32(buf, stride_px, height_px, r, fill);
    fill_rect_rgba32(buf, stride_px, height_px, UwpClockRect::new(r.x, r.y, r.w, 1), border);
    fill_rect_rgba32(buf, stride_px, height_px, UwpClockRect::new(r.x, r.y + r.h - 1, r.w, 1), border);
    fill_rect_rgba32(buf, stride_px, height_px, UwpClockRect::new(r.x, r.y, 1, r.h), border);
    fill_rect_rgba32(buf, stride_px, height_px, UwpClockRect::new(r.x + r.w - 1, r.y, 1, r.h), border);
}

#[allow(clippy::too_many_arguments)]
fn draw_action_button(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    era: ThemeEra,
    rect: UwpClockRect,
    label: &str,
    primary: bool,
    accent: [u8; 4],
    accent_text: [u8; 4],
) {
    if primary {
        fill_rect_rgba32(buf, stride_px, height_px, rect, accent);
        let style = TextStyle::bold(12.0);
        let tw = measure_text_px(label, style);
        let tx = rect.x + ((rect.w - tw) / 2).max(6);
        draw_text_rgba32(
            buf,
            stride_px,
            tx,
            rect.y + (rect.h - 12) / 2,
            label,
            accent_text,
            style,
            rect.x + rect.w - 4,
        );
    } else {
        draw_theme_background_rgba32(
            buf,
            stride_px,
            height_px,
            era,
            ThemePart::Button,
            ControlState::Normal,
            rect.to_theme_rect(),
            Some(label),
            0,
        );
    }
}

fn draw_toggle_switch(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    rect: UwpClockRect,
    on: bool,
    accent: [u8; 4],
    border: [u8; 4],
) {
    let track = if on { accent } else { [0x52, 0x52, 0x5A, 0xFF] };
    draw_card_rgba32(buf, stride_px, height_px, rect, track, border);
    let knob_size = (rect.h - 8).max(8);
    let kx = if on {
        rect.x + rect.w - knob_size - 4
    } else {
        rect.x + 4
    };
    let ky = rect.y + (rect.h - knob_size) / 2;
    fill_rect_rgba32(
        buf,
        stride_px,
        height_px,
        UwpClockRect::new(kx, ky, knob_size, knob_size),
        [0xFF, 0xFF, 0xFF, 0xFF],
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_ring_rgba32(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    cx: i32,
    cy: i32,
    radius: i32,
    thickness: i32,
    permille: u32,
    track: [u8; 4],
    fill: [u8; 4],
) {
    let r_out = radius as f32;
    let r_in = (radius - thickness).max(1) as f32;
    let frac = (permille.min(1000) as f32) / 1000.0;
    let min_x = (cx - radius - 1).max(0);
    let max_x = (cx + radius + 1).min(stride_px as i32 - 1);
    let min_y = (cy - radius - 1).max(0);
    let max_y = (cy + radius + 1).min(height_px as i32 - 1);

    for y in min_y..=max_y {
        let dy = (y - cy) as f32;
        for x in min_x..=max_x {
            let dx = (x - cx) as f32;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist >= r_in && dist <= r_out {
                // Clockwise angle starting from 12 o'clock.
                let mut angle = dx.atan2(-dy);
                if angle < 0.0 {
                    angle += std::f32::consts::TAU;
                }
                let norm = angle / std::f32::consts::TAU;
                let color = if norm <= frac { fill } else { track };
                let off = (y as usize * stride_px + x as usize) * 4;
                buf[off..off + 4].copy_from_slice(&color);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn specs_menus_and_accelerators_are_complete() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 6);
        assert_eq!(ALL_MENU_TREES.len(), 2);
        assert!(UWP_CLOCK_ACCELERATORS.len() >= 8);
        for page in ClockPage::ALL {
            let spec = page.dialog_spec();
            assert!(!spec.controls.is_empty());
            assert_eq!(spec.title, "Clock");
        }
    }

    #[test]
    fn focus_session_duration_breaks_tick_and_goal() {
        let mut app = Win11ClockUwpRecomp::new();
        assert_eq!(app.page, ClockPage::Focus);
        assert_eq!(app.focus.duration_mins, 30);
        assert_eq!(uwp_focus_break_count(30, false), 0);

        assert!(app.dispatch_command(IDC_FOCUS_DUR_INC));
        assert_eq!(app.focus.duration_mins, 45);
        assert_eq!(uwp_focus_break_count(45, false), 1);

        assert!(app.dispatch_command(IDC_FOCUS_SKIP_BREAKS));
        assert!(app.focus.skip_breaks);
        assert_eq!(uwp_focus_break_count(45, app.focus.skip_breaks), 0);

        assert!(app.dispatch_command(IDC_FOCUS_START_PAUSE));
        assert!(app.focus.running);
        app.tick(45 * 60 * 1000);
        assert!(!app.focus.running);
        assert_eq!(app.focus.remaining_ms, 0);
        assert_eq!(app.focus.completed_sessions, 1);
        assert_eq!(app.focus.streak_days, 2);

        assert!(app.dispatch_command(IDC_FOCUS_RESET));
        assert_eq!(app.focus.remaining_ms, 45 * 60 * 1000);
    }

    #[test]
    fn timers_add_tick_ring_dismiss_and_delete() {
        let mut app = Win11ClockUwpRecomp::new();
        app.dispatch_command(IDC_NAV_TIMER);
        assert_eq!(app.timers.len(), 3);

        app.dispatch_command(IDC_TIMER_ADD);
        assert_eq!(app.timers.len(), 4);

        app.dispatch_command(IDC_TIMER_TOGGLE_BASE);
        assert!(app.timers[0].running);
        app.tick(30_000);
        assert_eq!(uwp_progress_permille(app.timers[0].remaining_ms, app.timers[0].total_ms), 500);

        app.tick(30_000);
        assert!(!app.timers[0].running);
        assert!(app.timers[0].ringing);
        assert_eq!(app.timers[0].remaining_ms, 0);

        app.dispatch_command(IDC_TIMER_DISMISS_BASE);
        assert!(!app.timers[0].ringing);
        assert_eq!(app.timers[0].remaining_ms, app.timers[0].total_ms);

        app.dispatch_command(IDC_TIMER_DELETE_BASE + 3);
        assert_eq!(app.timers.len(), 3);
    }

    #[test]
    fn alarms_trigger_snooze_and_dismiss_on_live_tick() {
        let mut app = Win11ClockUwpRecomp::new();
        app.dispatch_command(IDC_NAV_ALARM);
        // Set UTC clock to 06:59:59 Monday so next 1s tick hits 07:00:00 "Wake up" alarm.
        app.world.utc_seconds_of_day = 6 * 3600 + 59 * 60 + 59;
        app.world.utc_day_of_week = 1; // Monday (bit 1 in 0x3E)
        app.tick(1000);
        assert!(app.alarms[0].ringing);

        app.dispatch_command(IDC_ALARM_SNOOZE);
        assert!(!app.alarms[0].ringing);
        assert_eq!(app.alarms[0].snooze_remaining_secs, 600);

        app.tick(600 * 1000);
        assert!(app.alarms[0].ringing);

        app.dispatch_command(IDC_ALARM_DISMISS);
        assert!(!app.alarms[0].ringing);
    }

    #[test]
    fn stopwatch_laps_and_extremes() {
        let mut app = Win11ClockUwpRecomp::new();
        app.dispatch_command(IDC_NAV_STOPWATCH);
        app.dispatch_command(IDC_SW_START_PAUSE);
        assert!(app.stopwatch.running);

        app.tick(1500);
        app.dispatch_command(IDC_SW_LAP);
        app.tick(900);
        app.dispatch_command(IDC_SW_LAP);
        app.tick(2200);
        app.dispatch_command(IDC_SW_LAP);

        assert_eq!(app.stopwatch.laps.len(), 3);
        assert_eq!(app.stopwatch.laps[0].split_ms, 1500);
        assert_eq!(app.stopwatch.laps[1].split_ms, 900);
        assert_eq!(app.stopwatch.laps[2].split_ms, 2200);
        assert_eq!(app.stopwatch_extremes(), (Some(1), Some(2)));
        assert_eq!(format_stopwatch_ms(app.stopwatch.elapsed_ms), "00:00:04.60");

        app.dispatch_command(IDC_SW_RESET);
        assert_eq!(app.stopwatch.elapsed_ms, 0);
        assert!(app.stopwatch.laps.is_empty());
    }

    #[test]
    fn world_clock_live_tick_compare_and_city_management() {
        let mut app = Win11ClockUwpRecomp::new();
        app.dispatch_command(IDC_NAV_WORLD_CLOCK);
        // 14:30 UTC -> Tokyo (+9h) is 23:30 Today (nighttime).
        let tokyo_before = app.world_city_local_time(540);
        assert_eq!((tokyo_before.hour, tokyo_before.minute, tokyo_before.day_delta), (23, 30, 0));
        assert!(!tokyo_before.is_daytime);

        // Compare +2h shifts Tokyo to 01:30 Tomorrow.
        app.dispatch_command(IDC_WC_COMPARE_INC);
        app.dispatch_command(IDC_WC_COMPARE_INC);
        let tokyo_cmp = app.world_city_local_time(540);
        assert_eq!((tokyo_cmp.hour, tokyo_cmp.minute, tokyo_cmp.day_delta), (1, 30, 1));

        app.dispatch_command(IDC_WC_COMPARE_RESET);
        assert_eq!(app.world.compare_offset_mins, 0);

        let before_count = app.world.cities.len();
        app.dispatch_command(IDC_WC_ADD_CITY);
        assert_eq!(app.world.cities.len(), before_count + 1);
        app.dispatch_command(IDC_WC_REMOVE_BASE + before_count as u32);
        assert_eq!(app.world.cities.len(), before_count);
    }

    #[test]
    fn wndproc_hit_test_dialog_tree_and_rgba32_render() {
        let mut app = Win11ClockUwpRecomp::new();
        assert_eq!(app.wndproc(UWP_WM_SIZE, 0, (640 << 16) | 920), 0);
        assert_eq!((app.width, app.height), (920, 640));

        // Hit-test sidebar Timer button and click via WM_LBUTTONDOWN.
        let layout = app.compute_layout();
        let timer_hit = layout
            .hits
            .iter()
            .find(|h| h.control_id == IDC_NAV_TIMER)
            .expect("timer nav hit region");
        let click_x = timer_hit.rect.x + 10;
        let click_y = timer_hit.rect.y + 10;
        assert_eq!(app.hit_test(click_x, click_y), Some(IDC_NAV_TIMER));
        assert_eq!(app.wndproc(UWP_WM_LBUTTONDOWN, 0, ((click_y as i64) << 16) | (click_x as i64)), 0);
        assert_eq!(app.page, ClockPage::Timer);

        // Keyboard shortcut to Stopwatch + space to start + WM_TIMER tick.
        assert_eq!(app.wndproc(UWP_WM_KEYDOWN, UWP_VK_4 as u64, 0), 0);
        assert_eq!(app.page, ClockPage::Stopwatch);
        assert_eq!(app.wndproc(UWP_WM_KEYDOWN, UWP_VK_SPACE as u64, 0), 0);
        assert_eq!(app.wndproc(UWP_WM_TIMER, UWP_TIMER_ID_TICK as u64, 250), 0);
        assert_eq!(app.stopwatch.elapsed_ms, 250);

        // Dialog tree reflects live state.
        let tree = app.dialog_tree();
        assert_eq!(tree.get_dlg_item_text(IDC_SW_DISPLAY), Some("00:00:00.25"));

        // Render all 6 pages and verify dark vs light themes produce distinct frames.
        let mut prev_frame: Option<Vec<u8>> = None;
        for page in ClockPage::ALL {
            app.page = page;
            let (rw, rh, rgba) = app.render_rgba32();
            assert_eq!(rgba.len(), (rw * rh * 4) as usize);
            assert!(rgba.iter().any(|&b| b != 0));
            if let Some(prev) = &prev_frame {
                assert_ne!(prev, &rgba, "page {page:?} should render distinctly");
            }
            prev_frame = Some(rgba);
        }

        let dark_frame = app.render_rgba32_sized(640, 480);
        app.dispatch_command(IDC_SET_THEME_LIGHT);
        let light_frame = app.render_rgba32_sized(640, 480);
        assert_ne!(dark_frame, light_frame);
    }

    #[test]
    fn interactive_hover_mouse_keyboard_toggles_darcy_identity_and_host_truetype_render() {
        use std::cell::Cell;
        use crate::ported::text_render::install_host_text_renderer;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = Win11ClockUwpRecomp::new();
        assert_eq!(app.account_name, "Darcy Reed");
        assert_eq!(app.account_email, "darcy.reed@vibeos.local");
        assert_eq!(app.wndproc(UWP_WM_SIZE, 0, (600 << 16) | 900), 0);

        let fb_idle = app.render_rgba32_sized(900, 600);

        // Hover Timer nav item via UWP_WM_MOUSEMOVE -> updates hovered_id and pixels
        let layout = app.compute_layout();
        let timer_hit = layout
            .hits
            .iter()
            .find(|h| h.control_id == IDC_NAV_TIMER)
            .expect("timer nav");
        let lp_hover = (((timer_hit.rect.y + 10) as i64) << 16) | ((timer_hit.rect.x + 12) as i64);
        assert_eq!(app.wndproc(UWP_WM_MOUSEMOVE, 0, lp_hover), 0);
        assert_eq!(app.hovered_id, Some(IDC_NAV_TIMER));
        let fb_hover = app.render_rgba32_sized(900, 600);
        assert_ne!(fb_idle, fb_hover);

        // Keyboard right arrow increments focus session duration
        let dur_before = app.focus.duration_mins;
        assert_eq!(app.wndproc(UWP_WM_KEYDOWN, UWP_VK_RIGHT as u64, 0), 0);
        assert!(app.focus.duration_mins > dur_before);
        let fb_dur = app.render_rgba32_sized(900, 600);
        assert_ne!(fb_hover, fb_dur);

        // Keyboard '6' jumps to Settings, then click 24-hour clock toggle
        assert_eq!(app.wndproc(UWP_WM_KEYDOWN, UWP_VK_6 as u64, 0), 0);
        assert_eq!(app.page, ClockPage::Settings);
        let fb_set_before = app.render_rgba32_sized(900, 600);
        let set_layout = app.compute_layout();
        let tog_24h = set_layout
            .hits
            .iter()
            .find(|h| h.control_id == IDC_SET_24H_TOGGLE)
            .expect("24h toggle");
        let lp_tog = (((tog_24h.rect.y + 12) as i64) << 16) | ((tog_24h.rect.x + 12) as i64);
        assert!(!app.settings.use_24h);
        assert_eq!(app.wndproc(UWP_WM_LBUTTONDOWN, 0, lp_tog), 0);
        assert!(app.settings.use_24h);
        let fb_set_after = app.render_rgba32_sized(900, 600);
        assert_ne!(fb_set_before, fb_set_after);

        // Verify host TrueType text renderer draw & measure callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32_sized(900, 600);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
