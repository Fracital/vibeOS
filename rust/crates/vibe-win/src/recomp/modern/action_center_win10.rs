#![forbid(unsafe_code)]

//! Reassembled Windows 10 Action Center (`ShellExperienceHost.exe`, 64-bit UWP Shell Host).
//!
//! Models the Windows 10 1903+ Fluent Design Action Center right-edge drawer hosted in
//! `Windows.UI.Core.CoreWindow` (`ms-actioncenter:` URI scheme), including:
//! - Slide-in right drawer with smooth ease-out open/close animation and acrylic backdrop.
//! - Notification groups sorted by priority (`Top`, `High`, `Normal`) with per-group collapse,
//!   per-app mute, individual toast dismissal, inline toast actions, and "Clear all notifications".
//! - Expandable 4-column Quick Actions tile grid (collapsed 1-row vs expanded multi-row),
//!   toggle and cycling tiles (Wi-Fi, Bluetooth, Airplane mode, Night light, Focus assist,
//!   Project, Battery saver, Mobile hotspot, Location, Nearby sharing, Tablet mode, VPN,
//!   Connect, All settings, Screen snip, Rotation lock), plus Edit/Pin/Unpin mode.
//! - Interactive Brightness slider with track click, thumb drag, and keyboard adjustment.
//! - Authentic `RecompDialogSpec` / `RecompControlSpec` templates (5 dialogs), `RecompMenuItem`
//!   context menus (2 menus), and keyboard accelerators.
//! - Complete interactive [`ActionCenterWin10Recomp`] state machine with hit-testing, layout
//!   geometry, `RecompDialogTree` synchronization, and `uxtheme` (`ThemeEra::Win10Fluent`)
//!   RGBA32 software rendering in both Dark and Light themes.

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
// PE & ShellExperienceHost metadata constants
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "ShellExperienceHost.exe";
pub const PE_PACKAGE_FAMILY: &str = "Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy";
pub const PE_APP_USER_MODEL_ID: &str =
    "Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy!App";
pub const PE_WINDOW_CLASS: &str = "Windows.UI.Core.CoreWindow";
pub const PE_HOST_WINDOW_CLASS: &str = "ControlCenterWindow";
pub const PE_URI_SCHEME: &str = "ms-actioncenter:";
pub const PE_MACHINE: u16 = 0x8664; // IMAGE_FILE_MACHINE_AMD64
pub const PE_SUBSYSTEM: u16 = 2; // IMAGE_SUBSYSTEM_WINDOWS_GUI

pub const DRAWER_WIDTH: i32 = 396;
pub const DEFAULT_VIEWPORT_WIDTH: u32 = 1280;
pub const DEFAULT_VIEWPORT_HEIGHT: u32 = 720;
pub const DRAWER_ANIMATION_MS: u32 = 180;
pub const QUICK_ACTION_COLS: usize = 4;
pub const QUICK_ACTION_TILE_HEIGHT: i32 = 64;
pub const QUICK_ACTION_GAP: i32 = 4;
pub const DRAWER_PADDING: i32 = 12;
pub const HEADER_HEIGHT: i32 = 38;
pub const BRIGHTNESS_ROW_HEIGHT: i32 = 44;

// Win32 style constants used in RecompDialogSpec / RecompControlSpec templates.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const SS_LEFT: u32 = 0x0000_0000;
const LVS_REPORT: u32 = 0x0000_0001;
const TBS_HORZ: u32 = 0x0000_0000;

const MF_POPUP: u32 = 0x0000_0010;
const MF_SEPARATOR: u32 = 0x0000_0800;
const MF_STRING: u32 = 0x0000_0000;

const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;
const FSHIFT: u16 = 0x0004;
const FALT: u16 = 0x0010;

// ---------------------------------------------------------------------------
// Dialog, menu, and control IDs
// ---------------------------------------------------------------------------

pub const IDD_ACTION_CENTER_DRAWER: u32 = 100;
pub const IDD_QUICK_ACTIONS_EDIT: u32 = 101;
pub const IDD_NOTIFICATION_SETTINGS: u32 = 102;
pub const IDD_FOCUS_ASSIST_FLYOUT: u32 = 103;
pub const IDD_CONNECT_CAST_FLYOUT: u32 = 104;

pub const IDM_NOTIFICATION_CONTEXT: u32 = 200;
pub const IDM_QUICK_ACTION_CONTEXT: u32 = 201;

// Main drawer control IDs
pub const IDC_AC_MANAGE_LINK: u32 = 1001;
pub const IDC_AC_NOTIF_LIST: u32 = 1002;
pub const IDC_AC_CLEAR_ALL: u32 = 1003;
pub const IDC_AC_EXPAND_TOGGLE: u32 = 1004;
pub const IDC_AC_EDIT_TOGGLE: u32 = 1005;
pub const IDC_AC_BRIGHTNESS_SLIDER: u32 = 1006;
pub const IDC_AC_BRIGHTNESS_LABEL: u32 = 1007;
pub const IDC_AC_STATUS_SUMMARY: u32 = 1008;

// Quick Action tile control IDs (1100..=1115)
pub const IDC_QA_TILE_BASE: u32 = 1100;

// Edit Quick Actions dialog control IDs
pub const IDC_EDIT_TITLE: u32 = 1200;
pub const IDC_EDIT_ADD_BTN: u32 = 1201;
pub const IDC_EDIT_RESET_BTN: u32 = 1202;
pub const IDC_EDIT_DONE_BTN: u32 = 1203;
pub const IDC_EDIT_UNPINNED_LIST: u32 = 1204;

// Notification Settings flyout control IDs
pub const IDC_NSET_APP_TITLE: u32 = 1300;
pub const IDC_NSET_ENABLE_CHK: u32 = 1301;
pub const IDC_NSET_BANNER_CHK: u32 = 1302;
pub const IDC_NSET_SOUND_CHK: u32 = 1303;
pub const IDC_NSET_PRIO_TOP: u32 = 1304;
pub const IDC_NSET_PRIO_HIGH: u32 = 1305;
pub const IDC_NSET_PRIO_NORMAL: u32 = 1306;
pub const IDC_NSET_OPEN_SETTINGS: u32 = 1307;
pub const IDC_NSET_CLOSE: u32 = 1308;

// Focus Assist flyout control IDs
pub const IDC_FA_TITLE: u32 = 1400;
pub const IDC_FA_OFF: u32 = 1401;
pub const IDC_FA_PRIORITY: u32 = 1402;
pub const IDC_FA_ALARMS: u32 = 1403;
pub const IDC_FA_RULES_LABEL: u32 = 1404;
pub const IDC_FA_CLOSE: u32 = 1405;

// Connect / Cast flyout control IDs
pub const IDC_CAST_TITLE: u32 = 1500;
pub const IDC_CAST_STATUS: u32 = 1501;
pub const IDC_CAST_DEVICE_LIST: u32 = 1502;
pub const IDC_CAST_RESCAN: u32 = 1503;
pub const IDC_CAST_CLOSE: u32 = 1504;

// Context menu command IDs
pub const IDM_CMD_NOTIF_PRIO_TOP: u32 = 40001;
pub const IDM_CMD_NOTIF_PRIO_HIGH: u32 = 40002;
pub const IDM_CMD_NOTIF_PRIO_NORMAL: u32 = 40003;
pub const IDM_CMD_NOTIF_MUTE_APP: u32 = 40004;
pub const IDM_CMD_NOTIF_SETTINGS: u32 = 40005;
pub const IDM_CMD_NOTIF_CLEAR_GROUP: u32 = 40006;
pub const IDM_CMD_NOTIF_CLEAR_ALL: u32 = 40007;

pub const IDM_CMD_QA_GO_SETTINGS: u32 = 40101;
pub const IDM_CMD_QA_EDIT: u32 = 40102;
pub const IDM_CMD_QA_UNPIN: u32 = 40103;
pub const IDM_CMD_QA_RESET: u32 = 40104;

pub const IDM_CMD_TOGGLE_DRAWER: u32 = 40200;
pub const IDM_CMD_DISMISS_FOCUSED: u32 = 40201;

// Virtual key codes
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_PRIOR: u16 = 0x21; // Page Up
pub const VK_NEXT: u16 = 0x22; // Page Down
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_KEY_A: u16 = 0x41;
pub const VK_F2: u16 = 0x71;

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec / RecompControlSpec templates (5 dialogs)
// ---------------------------------------------------------------------------

const DRAWER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_AC_MANAGE_LINK,
        class_name: "BUTTON",
        text: "Manage notifications",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 130,
        y: 6,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AC_STATUS_SUMMARY,
        class_name: "STATIC",
        text: "Notifications",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 110,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AC_NOTIF_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | LVS_REPORT,
        ex_style: 0,
        x: 8,
        y: 24,
        cx: 212,
        cy: 210,
    },
    RecompControlSpec {
        id: IDC_AC_CLEAR_ALL,
        class_name: "BUTTON",
        text: "Clear all notifications",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 132,
        y: 238,
        cx: 88,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AC_EXPAND_TOGGLE,
        class_name: "BUTTON",
        text: "Collapse",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 258,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AC_EDIT_TOGGLE,
        class_name: "BUTTON",
        text: "Edit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 258,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_QA_TILE_BASE,
        class_name: "BUTTON",
        text: "Location",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 276,
        cx: 50,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_QA_TILE_BASE + 1,
        class_name: "BUTTON",
        text: "Battery saver",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 62,
        y: 276,
        cx: 50,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_QA_TILE_BASE + 2,
        class_name: "BUTTON",
        text: "Bluetooth",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 116,
        y: 276,
        cx: 50,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_QA_TILE_BASE + 3,
        class_name: "BUTTON",
        text: "Night light",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 170,
        y: 276,
        cx: 50,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_AC_BRIGHTNESS_SLIDER,
        class_name: "msctls_trackbar32",
        text: "Brightness",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_HORZ,
        ex_style: 0,
        x: 24,
        y: 356,
        cx: 164,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_AC_BRIGHTNESS_LABEL,
        class_name: "STATIC",
        text: "75%",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 192,
        y: 358,
        cx: 28,
        cy: 12,
    },
];

const EDIT_QUICK_ACTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_EDIT_TITLE,
        class_name: "STATIC",
        text: "Edit quick actions",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EDIT_UNPINNED_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL,
        ex_style: 0,
        x: 10,
        y: 30,
        cx: 190,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_EDIT_ADD_BTN,
        class_name: "BUTTON",
        text: "+ Add",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 118,
        cx: 56,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_EDIT_RESET_BTN,
        class_name: "BUTTON",
        text: "Reset",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 72,
        y: 118,
        cx: 56,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_EDIT_DONE_BTN,
        class_name: "BUTTON",
        text: "Done",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 144,
        y: 118,
        cx: 56,
        cy: 16,
    },
];

const NOTIFICATION_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NSET_APP_TITLE,
        class_name: "STATIC",
        text: "Notification settings",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 180,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NSET_ENABLE_CHK,
        class_name: "BUTTON",
        text: "Allow notifications from this app",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 30,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NSET_BANNER_CHK,
        class_name: "BUTTON",
        text: "Show notification banners",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 46,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NSET_SOUND_CHK,
        class_name: "BUTTON",
        text: "Play a sound when a notification arrives",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 62,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NSET_PRIO_TOP,
        class_name: "BUTTON",
        text: "Priority: Top",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 82,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NSET_PRIO_HIGH,
        class_name: "BUTTON",
        text: "Priority: High",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 96,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NSET_PRIO_NORMAL,
        class_name: "BUTTON",
        text: "Priority: Normal",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 110,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NSET_OPEN_SETTINGS,
        class_name: "BUTTON",
        text: "Go to notification settings",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 132,
        cx: 120,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NSET_CLOSE,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 140,
        y: 132,
        cx: 50,
        cy: 16,
    },
];

const FOCUS_ASSIST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_FA_TITLE,
        class_name: "STATIC",
        text: "Focus assist",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FA_OFF,
        class_name: "BUTTON",
        text: "Off (Get all notifications)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 30,
        cx: 170,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_FA_PRIORITY,
        class_name: "BUTTON",
        text: "Priority only",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 46,
        cx: 170,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_FA_ALARMS,
        class_name: "BUTTON",
        text: "Alarms only",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 62,
        cx: 170,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_FA_RULES_LABEL,
        class_name: "STATIC",
        text: "Automatic rules: Off",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 82,
        cx: 170,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_FA_CLOSE,
        class_name: "BUTTON",
        text: "Done",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 130,
        y: 102,
        cx: 50,
        cy: 16,
    },
];

const CONNECT_CAST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CAST_TITLE,
        class_name: "STATIC",
        text: "Connect",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CAST_STATUS,
        class_name: "STATIC",
        text: "Searching for wireless display and audio devices",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 28,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CAST_DEVICE_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 180,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_CAST_RESCAN,
        class_name: "BUTTON",
        text: "Search again",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 114,
        cx: 76,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CAST_CLOSE,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 140,
        y: 114,
        cx: 50,
        cy: 16,
    },
];

pub const DIALOG_SPECS: &[RecompDialogSpec] = &[
    RecompDialogSpec {
        res_id: IDD_ACTION_CENTER_DRAWER,
        title: "Action Center",
        font_name: "Segoe UI",
        font_size: 9,
        style: WS_POPUP | WS_VISIBLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 226,
        cy: 384,
        controls: DRAWER_CONTROLS,
    },
    RecompDialogSpec {
        res_id: IDD_QUICK_ACTIONS_EDIT,
        title: "Edit quick actions",
        font_name: "Segoe UI",
        font_size: 9,
        style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 210,
        cy: 144,
        controls: EDIT_QUICK_ACTIONS_CONTROLS,
    },
    RecompDialogSpec {
        res_id: IDD_NOTIFICATION_SETTINGS,
        title: "Notification settings",
        font_name: "Segoe UI",
        font_size: 9,
        style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 200,
        cy: 158,
        controls: NOTIFICATION_SETTINGS_CONTROLS,
    },
    RecompDialogSpec {
        res_id: IDD_FOCUS_ASSIST_FLYOUT,
        title: "Focus assist",
        font_name: "Segoe UI",
        font_size: 9,
        style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 190,
        cy: 128,
        controls: FOCUS_ASSIST_CONTROLS,
    },
    RecompDialogSpec {
        res_id: IDD_CONNECT_CAST_FLYOUT,
        title: "Connect",
        font_name: "Segoe UI",
        font_size: 9,
        style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 200,
        cy: 140,
        controls: CONNECT_CAST_CONTROLS,
    },
];

pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    DIALOG_SPECS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem context menus (2 menus) and accelerators
// ---------------------------------------------------------------------------

const PRIORITY_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CMD_NOTIF_PRIO_TOP,
        flags: MF_STRING,
        text: "Top",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_NOTIF_PRIO_HIGH,
        flags: MF_STRING,
        text: "High",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_NOTIF_PRIO_NORMAL,
        flags: MF_STRING,
        text: "Normal",
        children: &[],
    },
];

pub const MENU_NOTIFICATION_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Priority in Action Center",
        children: PRIORITY_SUBMENU,
    },
    RecompMenuItem {
        id: IDM_CMD_NOTIF_MUTE_APP,
        flags: MF_STRING,
        text: "Turn off all notifications for this app",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_NOTIF_SETTINGS,
        flags: MF_STRING,
        text: "Go to notification settings",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_NOTIF_CLEAR_GROUP,
        flags: MF_STRING,
        text: "Clear group",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_NOTIF_CLEAR_ALL,
        flags: MF_STRING,
        text: "Clear all notifications",
        children: &[],
    },
];

pub const MENU_QUICK_ACTION_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CMD_QA_GO_SETTINGS,
        flags: MF_STRING,
        text: "Go to Settings",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_QA_EDIT,
        flags: MF_STRING,
        text: "Edit quick actions",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_QA_UNPIN,
        flags: MF_STRING,
        text: "Unpin quick action",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CMD_QA_RESET,
        flags: MF_STRING,
        text: "Reset to defaults",
        children: &[],
    },
];

pub const MENU_TREES: &[(u32, &'static [RecompMenuItem])] = &[
    (IDM_NOTIFICATION_CONTEXT, MENU_NOTIFICATION_CONTEXT),
    (IDM_QUICK_ACTION_CONTEXT, MENU_QUICK_ACTION_CONTEXT),
];

pub const ACCELERATORS: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_KEY_A,
        cmd: IDM_CMD_TOGGLE_DRAWER as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: VK_DELETE,
        cmd: IDM_CMD_NOTIF_CLEAR_ALL as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE,
        cmd: IDM_CMD_DISMISS_FOCUSED as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F2,
        cmd: IDM_CMD_QA_EDIT as u16,
    },
];

// ---------------------------------------------------------------------------
// Domain models: Drawer, Notifications, Quick Actions, Brightness
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DrawerState {
    Closed,
    Opening,
    Open,
    Closing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum NotificationPriority {
    Normal = 0,
    High = 1,
    Top = 2,
}

impl NotificationPriority {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Normal => "Normal",
            Self::High => "High",
            Self::Top => "Top",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocusAssistMode {
    Off,
    PriorityOnly,
    AlarmsOnly,
}

impl FocusAssistMode {
    pub const fn next(self) -> Self {
        match self {
            Self::Off => Self::PriorityOnly,
            Self::PriorityOnly => Self::AlarmsOnly,
            Self::AlarmsOnly => Self::Off,
        }
    }

    pub const fn short_label(self) -> &'static str {
        match self {
            Self::Off => "Off",
            Self::PriorityOnly => "Priority only",
            Self::AlarmsOnly => "Alarms only",
        }
    }

    pub const fn is_active(self) -> bool {
        !matches!(self, Self::Off)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectionMode {
    PcScreenOnly,
    Duplicate,
    Extend,
    SecondScreenOnly,
}

impl ProjectionMode {
    pub const fn next(self) -> Self {
        match self {
            Self::PcScreenOnly => Self::Duplicate,
            Self::Duplicate => Self::Extend,
            Self::Extend => Self::SecondScreenOnly,
            Self::SecondScreenOnly => Self::PcScreenOnly,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::PcScreenOnly => "PC screen only",
            Self::Duplicate => "Duplicate",
            Self::Extend => "Extend",
            Self::SecondScreenOnly => "Second screen",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotificationAction {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotificationItem {
    pub id: u64,
    pub title: String,
    pub body: String,
    pub timestamp: String,
    pub unread: bool,
    pub actions: Vec<NotificationAction>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotificationGroup {
    pub app_id: String,
    pub app_name: String,
    pub icon_badge: &'static str,
    pub priority: NotificationPriority,
    pub collapsed: bool,
    pub muted: bool,
    pub items: Vec<NotificationItem>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum QuickActionKind {
    Location,
    BatterySaver,
    Bluetooth,
    NightLight,
    MobileHotspot,
    AirplaneMode,
    NearbySharing,
    AllSettings,
    Network,
    Connect,
    Project,
    Vpn,
    FocusAssist,
    ScreenSnip,
    TabletMode,
    RotationLock,
}

impl QuickActionKind {
    pub const ALL: [QuickActionKind; 16] = [
        Self::Location,
        Self::BatterySaver,
        Self::Bluetooth,
        Self::NightLight,
        Self::MobileHotspot,
        Self::AirplaneMode,
        Self::NearbySharing,
        Self::AllSettings,
        Self::Network,
        Self::Connect,
        Self::Project,
        Self::Vpn,
        Self::FocusAssist,
        Self::ScreenSnip,
        Self::TabletMode,
        Self::RotationLock,
    ];

    pub const fn title(self) -> &'static str {
        match self {
            Self::Location => "Location",
            Self::BatterySaver => "Battery saver",
            Self::Bluetooth => "Bluetooth",
            Self::NightLight => "Night light",
            Self::MobileHotspot => "Mobile hotspot",
            Self::AirplaneMode => "Airplane mode",
            Self::NearbySharing => "Nearby sharing",
            Self::AllSettings => "All settings",
            Self::Network => "Network",
            Self::Connect => "Connect",
            Self::Project => "Project",
            Self::Vpn => "VPN",
            Self::FocusAssist => "Focus assist",
            Self::ScreenSnip => "Screen snip",
            Self::TabletMode => "Tablet mode",
            Self::RotationLock => "Rotation lock",
        }
    }

    pub const fn glyph(self) -> &'static str {
        match self {
            Self::Location => "LOC",
            Self::BatterySaver => "BAT",
            Self::Bluetooth => "BT",
            Self::NightLight => "SUN",
            Self::MobileHotspot => "HOT",
            Self::AirplaneMode => "AIR",
            Self::NearbySharing => "SHR",
            Self::AllSettings => "SET",
            Self::Network => "NET",
            Self::Connect => "CST",
            Self::Project => "PRJ",
            Self::Vpn => "VPN",
            Self::FocusAssist => "FOC",
            Self::ScreenSnip => "SNP",
            Self::TabletMode => "TAB",
            Self::RotationLock => "ROT",
        }
    }

    pub const fn settings_uri(self) -> &'static str {
        match self {
            Self::Location => "ms-settings:privacy-location",
            Self::BatterySaver => "ms-settings:batterysaver",
            Self::Bluetooth => "ms-settings:bluetooth",
            Self::NightLight => "ms-settings:nightlight",
            Self::MobileHotspot => "ms-settings:network-mobilehotspot",
            Self::AirplaneMode => "ms-settings:network-airplanemode",
            Self::NearbySharing => "ms-settings:crossdevice",
            Self::AllSettings => "ms-settings:",
            Self::Network => "ms-settings:network-status",
            Self::Connect => "ms-settings:connecteddevices",
            Self::Project => "ms-settings:display",
            Self::Vpn => "ms-settings:network-vpn",
            Self::FocusAssist => "ms-settings:quiethours",
            Self::ScreenSnip => "ms-screenclip:",
            Self::TabletMode => "ms-settings:tabletmode",
            Self::RotationLock => "ms-settings:display",
        }
    }

    pub const fn control_id(self) -> u32 {
        IDC_QA_TILE_BASE + (self as u32)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuickActionTile {
    pub kind: QuickActionKind,
    pub active: bool,
    pub pinned: bool,
    pub enabled: bool,
    pub sublabel: String,
}

impl QuickActionTile {
    fn default_tiles() -> Vec<Self> {
        vec![
            Self {
                kind: QuickActionKind::Location,
                active: true,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::BatterySaver,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::Bluetooth,
                active: true,
                pinned: true,
                enabled: true,
                sublabel: "Not connected".to_string(),
            },
            Self {
                kind: QuickActionKind::NightLight,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::MobileHotspot,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::AirplaneMode,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::NearbySharing,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::AllSettings,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::Network,
                active: true,
                pinned: true,
                enabled: true,
                sublabel: "Wi-Fi".to_string(),
            },
            Self {
                kind: QuickActionKind::Connect,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::Project,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: "PC screen only".to_string(),
            },
            Self {
                kind: QuickActionKind::Vpn,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::FocusAssist,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: "Off".to_string(),
            },
            Self {
                kind: QuickActionKind::ScreenSnip,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::TabletMode,
                active: false,
                pinned: true,
                enabled: true,
                sublabel: String::new(),
            },
            Self {
                kind: QuickActionKind::RotationLock,
                active: false,
                pinned: false,
                enabled: true,
                sublabel: String::new(),
            },
        ]
    }
}

// ---------------------------------------------------------------------------
// Context menu & hit-testing / layout structures
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ContextMenuTarget {
    NotificationGroup(String),
    QuickAction(QuickActionKind),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenContextMenu {
    pub menu_id: u32,
    pub anchor_x: i32,
    pub anchor_y: i32,
    pub target: ContextMenuTarget,
    pub hovered_index: Option<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HitTarget {
    None,
    OutsideDrawer,
    DrawerBackground,
    ManageNotifications,
    ClearAllNotifications,
    GroupHeader(String),
    GroupClearButton(String),
    NotificationCard(u64),
    NotificationDismiss(u64),
    NotificationAction(u64, usize),
    ExpandCollapseToggle,
    EditModeToggle,
    QuickActionTile(QuickActionKind),
    QuickActionUnpin(QuickActionKind),
    BrightnessTrack,
    BrightnessThumb,
    ContextMenuItem(u32),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ActionCenterEvent {
    None,
    DrawerOpened,
    DrawerClosed,
    NotificationDismissed(u64),
    GroupCleared(String),
    AllNotificationsCleared,
    GroupToggled(String, bool),
    NotificationActionTriggered { notif_id: u64, action_id: String },
    QuickActionToggled(QuickActionKind, bool),
    QuickActionUnpinned(QuickActionKind),
    QuickActionsExpanded(bool),
    EditModeChanged(bool),
    BrightnessChanged(u8),
    FocusAssistChanged(FocusAssistMode),
    ProjectionChanged(ProjectionMode),
    ContextMenuOpened(u32),
    ContextMenuClosed,
    LaunchUri(String),
    DialogSwitched(u32),
}

#[derive(Clone, Debug)]
pub struct GroupLayout {
    pub app_id: String,
    pub header_rect: PxRect,
    pub clear_btn_rect: PxRect,
}

#[derive(Clone, Debug)]
pub struct NotificationCardLayout {
    pub notif_id: u64,
    pub card_rect: PxRect,
    pub dismiss_btn_rect: PxRect,
    pub action_rects: Vec<PxRect>,
}

#[derive(Clone, Debug)]
pub struct QuickActionTileLayout {
    pub kind: QuickActionKind,
    pub tile_rect: PxRect,
    pub unpin_rect: Option<PxRect>,
}

#[derive(Clone, Debug)]
pub struct ContextMenuItemLayout {
    pub cmd_id: u32,
    pub label: &'static str,
    pub is_separator: bool,
    pub rect: PxRect,
}

#[derive(Clone, Debug)]
pub struct ActionCenterLayout {
    pub drawer_rect: PxRect,
    pub header_rect: PxRect,
    pub manage_notif_rect: PxRect,
    pub feed_rect: PxRect,
    pub clear_all_rect: Option<PxRect>,
    pub groups: Vec<GroupLayout>,
    pub cards: Vec<NotificationCardLayout>,
    pub feed_content_height: i32,
    pub quick_panel_rect: PxRect,
    pub expand_toggle_rect: PxRect,
    pub edit_toggle_rect: PxRect,
    pub tiles: Vec<QuickActionTileLayout>,
    pub brightness_row_rect: PxRect,
    pub brightness_track_rect: PxRect,
    pub brightness_thumb_rect: PxRect,
    pub context_menu_rect: Option<PxRect>,
    pub context_menu_items: Vec<ContextMenuItemLayout>,
}

// ---------------------------------------------------------------------------
// Complete interactive ActionCenterWin10Recomp state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct ActionCenterWin10Recomp {
    pub drawer_state: DrawerState,
    pub slide_progress: f32,
    anim_elapsed_ms: u32,
    pub dark_mode: bool,
    pub accent_color: [u8; 4],
    pub viewport_width: u32,
    pub viewport_height: u32,
    pub notification_groups: Vec<NotificationGroup>,
    next_notif_id: u64,
    pub notif_scroll_y: i32,
    pub quick_actions: Vec<QuickActionTile>,
    pub quick_actions_expanded: bool,
    pub edit_mode: bool,
    pub brightness: u8,
    pub brightness_dragging: bool,
    pub focus_assist: FocusAssistMode,
    pub projection_mode: ProjectionMode,
    pub active_dialog_id: u32,
    pub dialog_tree: RecompDialogTree,
    pub open_menu: Option<OpenContextMenu>,
    pub hovered_target: HitTarget,
    pub pressed_target: HitTarget,
    pub focused_notif_id: Option<u64>,
    pub last_event: String,
    pub pending_uri: Option<String>,
}

impl Default for ActionCenterWin10Recomp {
    fn default() -> Self {
        Self::new()
    }
}

impl ActionCenterWin10Recomp {
    pub fn new() -> Self {
        let spec = dialog_spec_by_id(IDD_ACTION_CENTER_DRAWER)
            .expect("IDD_ACTION_CENTER_DRAWER must exist");
        let dialog_tree = RecompDialogTree::from_spec(spec, 0x0040_0000, DialogBaseUnits::SEGOE_UI_9);

        let mut instance = Self {
            drawer_state: DrawerState::Open,
            slide_progress: 1.0,
            anim_elapsed_ms: DRAWER_ANIMATION_MS,
            dark_mode: true,
            accent_color: [0x00, 0x78, 0xD7, 0xFF],
            viewport_width: DEFAULT_VIEWPORT_WIDTH,
            viewport_height: DEFAULT_VIEWPORT_HEIGHT,
            notification_groups: Vec::new(),
            next_notif_id: 1,
            notif_scroll_y: 0,
            quick_actions: QuickActionTile::default_tiles(),
            quick_actions_expanded: true,
            edit_mode: false,
            brightness: 75,
            brightness_dragging: false,
            focus_assist: FocusAssistMode::Off,
            projection_mode: ProjectionMode::PcScreenOnly,
            active_dialog_id: IDD_ACTION_CENTER_DRAWER,
            dialog_tree,
            open_menu: None,
            hovered_target: HitTarget::None,
            pressed_target: HitTarget::None,
            focused_notif_id: None,
            last_event: "Action Center ready".to_string(),
            pending_uri: None,
        };
        instance.seed_default_notifications();
        instance.sync_dialog_tree();
        instance
    }

    fn seed_default_notifications(&mut self) {
        self.notification_groups = vec![
            NotificationGroup {
                app_id: "Windows.Defender".to_string(),
                app_name: "Windows Security".to_string(),
                icon_badge: "SEC",
                priority: NotificationPriority::High,
                collapsed: false,
                muted: false,
                items: vec![NotificationItem {
                    id: self.alloc_notif_id(),
                    title: "Virus & threat protection".to_string(),
                    body: "No action needed. Windows Defender Antivirus found no threats.".to_string(),
                    timestamp: "10:14 AM".to_string(),
                    unread: false,
                    actions: vec![NotificationAction {
                        id: "open_defender".to_string(),
                        label: "Open".to_string(),
                    }],
                }],
            },
            NotificationGroup {
                app_id: "Microsoft.Windows.Update".to_string(),
                app_name: "Windows Update".to_string(),
                icon_badge: "UPD",
                priority: NotificationPriority::High,
                collapsed: false,
                muted: false,
                items: vec![NotificationItem {
                    id: self.alloc_notif_id(),
                    title: "Restart required".to_string(),
                    body: "Your device will restart outside of active hours to finish installing updates.".to_string(),
                    timestamp: "9:42 AM".to_string(),
                    unread: true,
                    actions: vec![
                        NotificationAction {
                            id: "restart_now".to_string(),
                            label: "Restart now".to_string(),
                        },
                        NotificationAction {
                            id: "schedule_restart".to_string(),
                            label: "Schedule".to_string(),
                        },
                    ],
                }],
            },
            NotificationGroup {
                app_id: "Microsoft.Windows.Mail".to_string(),
                app_name: "Mail".to_string(),
                icon_badge: "ML",
                priority: NotificationPriority::Normal,
                collapsed: false,
                muted: false,
                items: vec![
                    NotificationItem {
                        id: self.alloc_notif_id(),
                        title: "Build pipeline succeeded".to_string(),
                        body: "vibeos-win10 release artifacts passed all checks.".to_string(),
                        timestamp: "9:15 AM".to_string(),
                        unread: true,
                        actions: vec![NotificationAction {
                            id: "reply_mail".to_string(),
                            label: "Reply".to_string(),
                        }],
                    },
                    NotificationItem {
                        id: self.alloc_notif_id(),
                        title: "Weekly status digest".to_string(),
                        body: "3 items require your review before Friday.".to_string(),
                        timestamp: "Yesterday".to_string(),
                        unread: false,
                        actions: vec![],
                    },
                ],
            },
        ];
        self.sort_notification_groups();
    }

    fn alloc_notif_id(&mut self) -> u64 {
        let id = self.next_notif_id;
        self.next_notif_id += 1;
        id
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        self.viewport_width = width.max(DRAWER_WIDTH as u32);
        self.viewport_height = height.max(360);
        self.clamp_scroll();
    }

    // -----------------------------------------------------------------------
    // Drawer slide-in animation state machine
    // -----------------------------------------------------------------------

    pub fn open(&mut self) -> ActionCenterEvent {
        if self.drawer_state == DrawerState::Open && self.slide_progress >= 1.0 {
            return ActionCenterEvent::None;
        }
        self.drawer_state = DrawerState::Opening;
        self.anim_elapsed_ms = (self.slide_progress * DRAWER_ANIMATION_MS as f32) as u32;
        self.last_event = "Action Center opening".to_string();
        ActionCenterEvent::DrawerOpened
    }

    pub fn open_immediate(&mut self) -> ActionCenterEvent {
        self.drawer_state = DrawerState::Open;
        self.slide_progress = 1.0;
        self.anim_elapsed_ms = DRAWER_ANIMATION_MS;
        self.last_event = "Action Center opened".to_string();
        ActionCenterEvent::DrawerOpened
    }

    pub fn close(&mut self) -> ActionCenterEvent {
        if self.drawer_state == DrawerState::Closed && self.slide_progress <= 0.0 {
            return ActionCenterEvent::None;
        }
        self.open_menu = None;
        self.brightness_dragging = false;
        self.drawer_state = DrawerState::Closing;
        self.anim_elapsed_ms = ((1.0 - self.slide_progress) * DRAWER_ANIMATION_MS as f32) as u32;
        self.last_event = "Action Center closing".to_string();
        ActionCenterEvent::DrawerClosed
    }

    pub fn close_immediate(&mut self) -> ActionCenterEvent {
        self.open_menu = None;
        self.brightness_dragging = false;
        self.drawer_state = DrawerState::Closed;
        self.slide_progress = 0.0;
        self.anim_elapsed_ms = DRAWER_ANIMATION_MS;
        self.last_event = "Action Center closed".to_string();
        ActionCenterEvent::DrawerClosed
    }

    pub fn toggle_drawer(&mut self) -> ActionCenterEvent {
        match self.drawer_state {
            DrawerState::Closed | DrawerState::Closing => self.open(),
            DrawerState::Open | DrawerState::Opening => self.close(),
        }
    }

    pub fn is_visible(&self) -> bool {
        self.drawer_state != DrawerState::Closed || self.slide_progress > 0.001
    }

    /// Advances the slide-in/slide-out cubic ease-out animation by `dt_ms` milliseconds.
    pub fn tick_animation(&mut self, dt_ms: u32) {
        match self.drawer_state {
            DrawerState::Opening => {
                self.anim_elapsed_ms = self.anim_elapsed_ms.saturating_add(dt_ms);
                let t = (self.anim_elapsed_ms as f32 / DRAWER_ANIMATION_MS as f32).clamp(0.0, 1.0);
                // Cubic ease-out: 1 - (1 - t)^3
                let inv = 1.0 - t;
                self.slide_progress = 1.0 - inv * inv * inv;
                if self.anim_elapsed_ms >= DRAWER_ANIMATION_MS {
                    self.slide_progress = 1.0;
                    self.drawer_state = DrawerState::Open;
                }
            }
            DrawerState::Closing => {
                self.anim_elapsed_ms = self.anim_elapsed_ms.saturating_add(dt_ms);
                let t = (self.anim_elapsed_ms as f32 / DRAWER_ANIMATION_MS as f32).clamp(0.0, 1.0);
                let inv = 1.0 - t;
                self.slide_progress = inv * inv * inv;
                if self.anim_elapsed_ms >= DRAWER_ANIMATION_MS {
                    self.slide_progress = 0.0;
                    self.drawer_state = DrawerState::Closed;
                }
            }
            DrawerState::Open | DrawerState::Closed => {}
        }
    }

    // -----------------------------------------------------------------------
    // Notification group & item management
    // -----------------------------------------------------------------------

    pub fn push_notification(
        &mut self,
        app_id: &str,
        app_name: &str,
        title: &str,
        body: &str,
        timestamp: &str,
        actions: Vec<NotificationAction>,
    ) -> Option<u64> {
        if let Some(existing) = self.notification_groups.iter().find(|g| g.app_id == app_id) {
            if existing.muted {
                return None;
            }
            if self.focus_assist == FocusAssistMode::AlarmsOnly
                && existing.priority < NotificationPriority::Top
            {
                return None;
            }
            if self.focus_assist == FocusAssistMode::PriorityOnly
                && existing.priority == NotificationPriority::Normal
            {
                return None;
            }
        } else if self.focus_assist == FocusAssistMode::AlarmsOnly {
            return None;
        }

        let id = self.alloc_notif_id();
        let item = NotificationItem {
            id,
            title: title.to_string(),
            body: body.to_string(),
            timestamp: timestamp.to_string(),
            unread: true,
            actions,
        };

        if let Some(group) = self.notification_groups.iter_mut().find(|g| g.app_id == app_id) {
            group.items.insert(0, item);
        } else {
            self.notification_groups.push(NotificationGroup {
                app_id: app_id.to_string(),
                app_name: app_name.to_string(),
                icon_badge: "APP",
                priority: NotificationPriority::Normal,
                collapsed: false,
                muted: false,
                items: vec![item],
            });
            self.sort_notification_groups();
        }

        self.last_event = format!("Notification from {}: {}", app_name, title);
        self.sync_dialog_tree();
        Some(id)
    }

    pub fn dismiss_notification(&mut self, notif_id: u64) -> bool {
        let mut removed = false;
        for group in &mut self.notification_groups {
            let before = group.items.len();
            group.items.retain(|n| n.id != notif_id);
            if group.items.len() != before {
                removed = true;
                break;
            }
        }
        if removed {
            self.notification_groups.retain(|g| !g.items.is_empty());
            if self.focused_notif_id == Some(notif_id) {
                self.focused_notif_id = None;
            }
            self.clamp_scroll();
            self.last_event = format!("Dismissed notification {}", notif_id);
            self.sync_dialog_tree();
        }
        removed
    }

    pub fn clear_group(&mut self, app_id: &str) -> bool {
        let before = self.notification_groups.len();
        self.notification_groups.retain(|g| g.app_id != app_id);
        let changed = self.notification_groups.len() != before;
        if changed {
            self.clamp_scroll();
            self.last_event = format!("Cleared notifications for {}", app_id);
            self.sync_dialog_tree();
        }
        changed
    }

    pub fn clear_all_notifications(&mut self) -> bool {
        if self.notification_groups.is_empty() {
            return false;
        }
        self.notification_groups.clear();
        self.notif_scroll_y = 0;
        self.focused_notif_id = None;
        self.last_event = "Cleared all notifications".to_string();
        self.sync_dialog_tree();
        true
    }

    pub fn toggle_group_collapse(&mut self, app_id: &str) -> Option<bool> {
        let group = self.notification_groups.iter_mut().find(|g| g.app_id == app_id)?;
        group.collapsed = !group.collapsed;
        let collapsed = group.collapsed;
        self.clamp_scroll();
        self.last_event = format!(
            "{} group {}",
            if collapsed { "Collapsed" } else { "Expanded" },
            app_id
        );
        self.sync_dialog_tree();
        Some(collapsed)
    }

    pub fn set_group_priority(&mut self, app_id: &str, priority: NotificationPriority) -> bool {
        if let Some(group) = self.notification_groups.iter_mut().find(|g| g.app_id == app_id) {
            group.priority = priority;
            self.sort_notification_groups();
            self.last_event = format!("Set {} priority to {}", app_id, priority.label());
            self.sync_dialog_tree();
            return true;
        }
        false
    }

    pub fn mute_app_notifications(&mut self, app_id: &str) -> bool {
        if let Some(group) = self.notification_groups.iter_mut().find(|g| g.app_id == app_id) {
            group.muted = true;
            group.items.clear();
            self.clamp_scroll();
            self.last_event = format!("Muted notifications for {}", app_id);
            self.sync_dialog_tree();
            return true;
        }
        false
    }

    pub fn total_notification_count(&self) -> usize {
        self.notification_groups.iter().map(|g| g.items.len()).sum()
    }

    pub fn unread_notification_count(&self) -> usize {
        self.notification_groups
            .iter()
            .flat_map(|g| g.items.iter())
            .filter(|n| n.unread)
            .count()
    }

    fn sort_notification_groups(&mut self) {
        self.notification_groups.sort_by(|a, b| b.priority.cmp(&a.priority));
    }

    // -----------------------------------------------------------------------
    // Quick Actions tiles & Brightness slider
    // -----------------------------------------------------------------------

    pub fn visible_quick_actions(&self) -> Vec<&QuickActionTile> {
        let pinned: Vec<&QuickActionTile> =
            self.quick_actions.iter().filter(|t| t.pinned).collect();
        if self.quick_actions_expanded || self.edit_mode {
            pinned
        } else {
            pinned.into_iter().take(QUICK_ACTION_COLS).collect()
        }
    }

    pub fn toggle_quick_actions_expanded(&mut self) -> ActionCenterEvent {
        self.quick_actions_expanded = !self.quick_actions_expanded;
        self.clamp_scroll();
        self.last_event = if self.quick_actions_expanded {
            "Quick actions expanded".to_string()
        } else {
            "Quick actions collapsed".to_string()
        };
        self.sync_dialog_tree();
        ActionCenterEvent::QuickActionsExpanded(self.quick_actions_expanded)
    }

    pub fn set_edit_mode(&mut self, enabled: bool) -> ActionCenterEvent {
        self.edit_mode = enabled;
        if enabled {
            self.quick_actions_expanded = true;
            self.switch_dialog(IDD_QUICK_ACTIONS_EDIT);
        } else {
            self.switch_dialog(IDD_ACTION_CENTER_DRAWER);
        }
        self.last_event = if enabled {
            "Editing quick actions".to_string()
        } else {
            "Finished editing quick actions".to_string()
        };
        ActionCenterEvent::EditModeChanged(enabled)
    }

    pub fn unpin_quick_action(&mut self, kind: QuickActionKind) -> bool {
        if let Some(tile) = self.quick_actions.iter_mut().find(|t| t.kind == kind) {
            if tile.pinned {
                tile.pinned = false;
                self.last_event = format!("Unpinned {}", kind.title());
                self.sync_dialog_tree();
                return true;
            }
        }
        false
    }

    pub fn pin_quick_action(&mut self, kind: QuickActionKind) -> bool {
        if let Some(tile) = self.quick_actions.iter_mut().find(|t| t.kind == kind) {
            if !tile.pinned {
                tile.pinned = true;
                self.last_event = format!("Pinned {}", kind.title());
                self.sync_dialog_tree();
                return true;
            }
        }
        false
    }

    pub fn reset_quick_actions(&mut self) {
        self.quick_actions = QuickActionTile::default_tiles();
        self.focus_assist = FocusAssistMode::Off;
        self.projection_mode = ProjectionMode::PcScreenOnly;
        self.last_event = "Reset quick actions to defaults".to_string();
        self.sync_dialog_tree();
    }

    pub fn quick_action_active(&self, kind: QuickActionKind) -> bool {
        self.quick_actions
            .iter()
            .find(|t| t.kind == kind)
            .map(|t| t.active)
            .unwrap_or(false)
    }

    pub fn activate_quick_action(&mut self, kind: QuickActionKind) -> ActionCenterEvent {
        match kind {
            QuickActionKind::AllSettings => {
                let uri = kind.settings_uri().to_string();
                self.pending_uri = Some(uri.clone());
                self.last_event = format!("Launch {}", uri);
                return ActionCenterEvent::LaunchUri(uri);
            }
            QuickActionKind::ScreenSnip => {
                let uri = kind.settings_uri().to_string();
                self.pending_uri = Some(uri.clone());
                self.last_event = "Screen snip requested".to_string();
                return ActionCenterEvent::LaunchUri(uri);
            }
            QuickActionKind::Connect => {
                self.switch_dialog(IDD_CONNECT_CAST_FLYOUT);
                self.last_event = "Opened Connect flyout".to_string();
                return ActionCenterEvent::DialogSwitched(IDD_CONNECT_CAST_FLYOUT);
            }
            QuickActionKind::FocusAssist => {
                self.focus_assist = self.focus_assist.next();
                if let Some(tile) = self.quick_actions.iter_mut().find(|t| t.kind == kind) {
                    tile.active = self.focus_assist.is_active();
                    tile.sublabel = self.focus_assist.short_label().to_string();
                }
                self.last_event = format!("Focus assist: {}", self.focus_assist.short_label());
                self.sync_dialog_tree();
                return ActionCenterEvent::FocusAssistChanged(self.focus_assist);
            }
            QuickActionKind::Project => {
                self.projection_mode = self.projection_mode.next();
                if let Some(tile) = self.quick_actions.iter_mut().find(|t| t.kind == kind) {
                    tile.active = self.projection_mode != ProjectionMode::PcScreenOnly;
                    tile.sublabel = self.projection_mode.label().to_string();
                }
                self.last_event = format!("Project: {}", self.projection_mode.label());
                self.sync_dialog_tree();
                return ActionCenterEvent::ProjectionChanged(self.projection_mode);
            }
            QuickActionKind::AirplaneMode => {
                let new_state = !self.quick_action_active(QuickActionKind::AirplaneMode);
                if let Some(tile) = self
                    .quick_actions
                    .iter_mut()
                    .find(|t| t.kind == QuickActionKind::AirplaneMode)
                {
                    tile.active = new_state;
                }
                // Enabling Airplane mode turns off Wi-Fi and Bluetooth on Windows 10.
                if new_state {
                    for radio in [QuickActionKind::Network, QuickActionKind::Bluetooth] {
                        if let Some(t) = self.quick_actions.iter_mut().find(|t| t.kind == radio) {
                            t.active = false;
                            t.sublabel = "Off".to_string();
                        }
                    }
                }
                self.last_event = format!(
                    "Airplane mode {}",
                    if new_state { "On" } else { "Off" }
                );
                self.sync_dialog_tree();
                return ActionCenterEvent::QuickActionToggled(kind, new_state);
            }
            _ => {
                let mut new_state = false;
                if let Some(tile) = self.quick_actions.iter_mut().find(|t| t.kind == kind) {
                    if !tile.enabled {
                        return ActionCenterEvent::None;
                    }
                    tile.active = !tile.active;
                    new_state = tile.active;
                    if kind == QuickActionKind::Bluetooth {
                        tile.sublabel = if new_state {
                            "Not connected".to_string()
                        } else {
                            "Off".to_string()
                        };
                    } else if kind == QuickActionKind::Network {
                        tile.sublabel = if new_state {
                            "Wi-Fi".to_string()
                        } else {
                            "Off".to_string()
                        };
                    }
                }
                self.last_event = format!(
                    "{} {}",
                    kind.title(),
                    if new_state { "On" } else { "Off" }
                );
                self.sync_dialog_tree();
                ActionCenterEvent::QuickActionToggled(kind, new_state)
            }
        }
    }

    pub fn set_brightness(&mut self, pct: u8) -> ActionCenterEvent {
        let clamped = pct.min(100);
        if self.brightness == clamped {
            return ActionCenterEvent::None;
        }
        self.brightness = clamped;
        self.last_event = format!("Brightness {}%", clamped);
        self.sync_dialog_tree();
        ActionCenterEvent::BrightnessChanged(clamped)
    }

    pub fn adjust_brightness(&mut self, delta: i16) -> ActionCenterEvent {
        let next = (self.brightness as i16 + delta).clamp(0, 100) as u8;
        self.set_brightness(next)
    }

    pub fn switch_dialog(&mut self, dialog_id: u32) -> bool {
        if let Some(spec) = dialog_spec_by_id(dialog_id) {
            self.active_dialog_id = dialog_id;
            self.dialog_tree =
                RecompDialogTree::from_spec(spec, 0x0040_0000 + dialog_id * 0x100, DialogBaseUnits::SEGOE_UI_9);
            self.sync_dialog_tree();
            return true;
        }
        false
    }

    pub fn sync_dialog_tree(&mut self) {
        let notif_count = self.total_notification_count();
        let summary = if notif_count == 0 {
            "No new notifications".to_string()
        } else if notif_count == 1 {
            "1 notification".to_string()
        } else {
            format!("{} notifications", notif_count)
        };
        let _ = self.dialog_tree.set_dlg_item_text(IDC_AC_STATUS_SUMMARY, summary);
        let _ = self.dialog_tree.set_dlg_item_text(
            IDC_AC_EXPAND_TOGGLE,
            if self.quick_actions_expanded {
                "Collapse"
            } else {
                "Expand"
            },
        );
        let _ = self.dialog_tree.set_dlg_item_text(
            IDC_AC_EDIT_TOGGLE,
            if self.edit_mode { "Done" } else { "Edit" },
        );
        let _ = self
            .dialog_tree
            .set_dlg_item_text(IDC_AC_BRIGHTNESS_LABEL, format!("{}%", self.brightness));

        for child in &mut self.dialog_tree.children {
            if child.control_id == IDC_AC_CLEAR_ALL {
                child.enabled = notif_count > 0;
            } else if child.control_id >= IDC_QA_TILE_BASE
                && child.control_id < IDC_QA_TILE_BASE + 16
            {
                let idx = (child.control_id - IDC_QA_TILE_BASE) as usize;
                if let Some(tile) = self.quick_actions.get(idx) {
                    child.checked = tile.active;
                    child.visible = tile.pinned;
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Layout geometry & hit-testing
    // -----------------------------------------------------------------------

    pub fn compute_layout(&self) -> ActionCenterLayout {
        let vw = self.viewport_width as i32;
        let vh = self.viewport_height as i32;
        let offset_x = ((1.0 - self.slide_progress.clamp(0.0, 1.0)) * DRAWER_WIDTH as f32).round() as i32;
        let drawer_x = vw - DRAWER_WIDTH + offset_x;
        let drawer_rect = PxRect {
            x: drawer_x,
            y: 0,
            w: DRAWER_WIDTH,
            h: vh,
        };

        let header_rect = PxRect {
            x: drawer_x,
            y: 0,
            w: DRAWER_WIDTH,
            h: HEADER_HEIGHT,
        };
        let manage_w = 136;
        let manage_notif_rect = PxRect {
            x: drawer_x + DRAWER_WIDTH - DRAWER_PADDING - manage_w,
            y: 8,
            w: manage_w,
            h: 22,
        };

        // Compute bottom Quick Actions + Brightness panel height
        let visible_tiles = self.visible_quick_actions();
        let tile_rows = if visible_tiles.is_empty() {
            1
        } else {
            visible_tiles.len().div_ceil(QUICK_ACTION_COLS)
        };
        let quick_header_h = 28;
        let grid_h = (tile_rows as i32) * QUICK_ACTION_TILE_HEIGHT
            + ((tile_rows as i32).saturating_sub(1)) * QUICK_ACTION_GAP;
        let quick_panel_h = quick_header_h + grid_h + BRIGHTNESS_ROW_HEIGHT + DRAWER_PADDING * 2;
        let quick_panel_y = (vh - quick_panel_h).max(HEADER_HEIGHT + 80);

        let quick_panel_rect = PxRect {
            x: drawer_x,
            y: quick_panel_y,
            w: DRAWER_WIDTH,
            h: vh - quick_panel_y,
        };

        let expand_toggle_rect = PxRect {
            x: drawer_x + DRAWER_PADDING,
            y: quick_panel_y + 6,
            w: 74,
            h: 20,
        };
        let edit_toggle_rect = PxRect {
            x: drawer_x + DRAWER_WIDTH - DRAWER_PADDING - 56,
            y: quick_panel_y + 6,
            w: 56,
            h: 20,
        };

        // 4-column Quick Actions grid
        let inner_w = DRAWER_WIDTH - DRAWER_PADDING * 2;
        let tile_w = (inner_w - QUICK_ACTION_GAP * (QUICK_ACTION_COLS as i32 - 1))
            / QUICK_ACTION_COLS as i32;
        let grid_top = quick_panel_y + quick_header_h + 4;
        let mut tiles = Vec::with_capacity(visible_tiles.len());
        for (i, tile) in visible_tiles.iter().enumerate() {
            let col = (i % QUICK_ACTION_COLS) as i32;
            let row = (i / QUICK_ACTION_COLS) as i32;
            let tx = drawer_x + DRAWER_PADDING + col * (tile_w + QUICK_ACTION_GAP);
            let ty = grid_top + row * (QUICK_ACTION_TILE_HEIGHT + QUICK_ACTION_GAP);
            let tile_rect = PxRect {
                x: tx,
                y: ty,
                w: tile_w,
                h: QUICK_ACTION_TILE_HEIGHT,
            };
            let unpin_rect = if self.edit_mode {
                Some(PxRect {
                    x: tx + tile_w - 20,
                    y: ty + 2,
                    w: 18,
                    h: 18,
                })
            } else {
                None
            };
            tiles.push(QuickActionTileLayout {
                kind: tile.kind,
                tile_rect,
                unpin_rect,
            });
        }

        // Brightness slider row
        let brightness_y = grid_top + grid_h + 10;
        let brightness_row_rect = PxRect {
            x: drawer_x + DRAWER_PADDING,
            y: brightness_y,
            w: inner_w,
            h: BRIGHTNESS_ROW_HEIGHT - 8,
        };
        let track_x = brightness_row_rect.x + 32;
        let track_w = (brightness_row_rect.w - 76).max(60);
        let track_y = brightness_row_rect.y + (brightness_row_rect.h / 2) - 2;
        let brightness_track_rect = PxRect {
            x: track_x,
            y: track_y,
            w: track_w,
            h: 4,
        };
        let thumb_cx = track_x + ((self.brightness as i32 * track_w) / 100);
        let brightness_thumb_rect = PxRect {
            x: thumb_cx - 8,
            y: track_y - 6,
            w: 16,
            h: 16,
        };

        // Notification feed area between header and quick panel
        let clear_bar_h = if self.total_notification_count() > 0 {
            28
        } else {
            0
        };
        let feed_rect = PxRect {
            x: drawer_x + DRAWER_PADDING,
            y: HEADER_HEIGHT + 4,
            w: inner_w,
            h: (quick_panel_y - HEADER_HEIGHT - clear_bar_h - 8).max(40),
        };
        let clear_all_rect = if self.total_notification_count() > 0 {
            Some(PxRect {
                x: drawer_x + DRAWER_WIDTH - DRAWER_PADDING - 134,
                y: quick_panel_y - clear_bar_h + 2,
                w: 134,
                h: 22,
            })
        } else {
            None
        };

        // Lay out notification groups and cards inside feed_rect
        let mut groups = Vec::new();
        let mut cards = Vec::new();
        let mut cursor_y = feed_rect.y - self.notif_scroll_y;
        let start_y = cursor_y;

        for group in &self.notification_groups {
            if group.items.is_empty() {
                continue;
            }
            let gh = 26;
            let header = PxRect {
                x: feed_rect.x,
                y: cursor_y,
                w: feed_rect.w,
                h: gh,
            };
            let clear_btn = PxRect {
                x: feed_rect.x + feed_rect.w - 24,
                y: cursor_y + 3,
                w: 20,
                h: 20,
            };
            groups.push(GroupLayout {
                app_id: group.app_id.clone(),
                header_rect: header,
                clear_btn_rect: clear_btn,
            });
            cursor_y += gh + 4;

            if !group.collapsed {
                for item in &group.items {
                    let has_actions = !item.actions.is_empty();
                    let card_h = if has_actions { 96 } else { 66 };
                    let card_rect = PxRect {
                        x: feed_rect.x,
                        y: cursor_y,
                        w: feed_rect.w,
                        h: card_h,
                    };
                    let dismiss_btn_rect = PxRect {
                        x: card_rect.x + card_rect.w - 24,
                        y: card_rect.y + 6,
                        w: 18,
                        h: 18,
                    };
                    let mut action_rects = Vec::new();
                    if has_actions {
                        let count = item.actions.len() as i32;
                        let btn_gap = 6;
                        let btn_w = ((card_rect.w - 20) - btn_gap * (count - 1)) / count;
                        for (idx, _) in item.actions.iter().enumerate() {
                            action_rects.push(PxRect {
                                x: card_rect.x + 10 + (idx as i32) * (btn_w + btn_gap),
                                y: card_rect.y + card_h - 30,
                                w: btn_w,
                                h: 22,
                            });
                        }
                    }
                    cards.push(NotificationCardLayout {
                        notif_id: item.id,
                        card_rect,
                        dismiss_btn_rect,
                        action_rects,
                    });
                    cursor_y += card_h + 6;
                }
            }
            cursor_y += 6;
        }
        let feed_content_height = (cursor_y - start_y).max(0);

        // Context menu layout (if open)
        let mut context_menu_rect = None;
        let mut context_menu_items = Vec::new();
        if let Some(menu) = &self.open_menu {
            let items = Self::flattened_menu_items(menu.menu_id);
            let menu_w = 224;
            let mut total_h = 8;
            for &(_, _, is_sep) in &items {
                total_h += if is_sep { 7 } else { 26 };
            }
            let mx = menu.anchor_x.clamp(drawer_x + 4, (vw - menu_w - 4).max(drawer_x + 4));
            let my = menu.anchor_y.clamp(4, (vh - total_h - 4).max(4));
            context_menu_rect = Some(PxRect {
                x: mx,
                y: my,
                w: menu_w,
                h: total_h,
            });
            let mut iy = my + 4;
            for (cmd_id, label, is_sep) in items {
                let ih = if is_sep { 7 } else { 26 };
                context_menu_items.push(ContextMenuItemLayout {
                    cmd_id,
                    label,
                    is_separator: is_sep,
                    rect: PxRect {
                        x: mx + 2,
                        y: iy,
                        w: menu_w - 4,
                        h: ih,
                    },
                });
                iy += ih;
            }
        }

        ActionCenterLayout {
            drawer_rect,
            header_rect,
            manage_notif_rect,
            feed_rect,
            clear_all_rect,
            groups,
            cards,
            feed_content_height,
            quick_panel_rect,
            expand_toggle_rect,
            edit_toggle_rect,
            tiles,
            brightness_row_rect,
            brightness_track_rect,
            brightness_thumb_rect,
            context_menu_rect,
            context_menu_items,
        }
    }

    fn flattened_menu_items(menu_id: u32) -> Vec<(u32, &'static str, bool)> {
        let mut out = Vec::new();
        let root = MENU_TREES
            .iter()
            .find(|(id, _)| *id == menu_id)
            .map(|(_, items)| *items)
            .unwrap_or(&[]);
        for item in root {
            if (item.flags & MF_SEPARATOR) != 0 {
                out.push((0, "", true));
            } else if (item.flags & MF_POPUP) != 0 {
                for child in item.children {
                    out.push((child.id, child.text, false));
                }
            } else {
                out.push((item.id, item.text, false));
            }
        }
        out
    }

    pub fn hit_test(&self, x: i32, y: i32) -> HitTarget {
        if !self.is_visible() {
            return HitTarget::None;
        }
        let layout = self.compute_layout();

        // Context menu takes highest Z-order priority
        if let Some(mrect) = layout.context_menu_rect {
            if mrect.contains(x, y) {
                for item in &layout.context_menu_items {
                    if !item.is_separator && item.rect.contains(x, y) {
                        return HitTarget::ContextMenuItem(item.cmd_id);
                    }
                }
                return HitTarget::DrawerBackground;
            }
        }

        if !layout.drawer_rect.contains(x, y) {
            return HitTarget::OutsideDrawer;
        }

        if layout.manage_notif_rect.contains(x, y) {
            return HitTarget::ManageNotifications;
        }
        if let Some(clear_rect) = layout.clear_all_rect {
            if clear_rect.contains(x, y) {
                return HitTarget::ClearAllNotifications;
            }
        }
        if layout.expand_toggle_rect.contains(x, y) {
            return HitTarget::ExpandCollapseToggle;
        }
        if layout.edit_toggle_rect.contains(x, y) {
            return HitTarget::EditModeToggle;
        }

        if layout.brightness_thumb_rect.contains(x, y) {
            return HitTarget::BrightnessThumb;
        }
        let expanded_track = PxRect {
            x: layout.brightness_track_rect.x - 4,
            y: layout.brightness_track_rect.y - 10,
            w: layout.brightness_track_rect.w + 8,
            h: layout.brightness_track_rect.h + 20,
        };
        if expanded_track.contains(x, y) {
            return HitTarget::BrightnessTrack;
        }

        for tile in &layout.tiles {
            if let Some(unpin) = tile.unpin_rect {
                if unpin.contains(x, y) {
                    return HitTarget::QuickActionUnpin(tile.kind);
                }
            }
            if tile.tile_rect.contains(x, y) {
                return HitTarget::QuickActionTile(tile.kind);
            }
        }

        // Notification feed hit-testing (clipped to feed_rect)
        if layout.feed_rect.contains(x, y) {
            for card in &layout.cards {
                if card.dismiss_btn_rect.contains(x, y) {
                    return HitTarget::NotificationDismiss(card.notif_id);
                }
                for (idx, arect) in card.action_rects.iter().enumerate() {
                    if arect.contains(x, y) {
                        return HitTarget::NotificationAction(card.notif_id, idx);
                    }
                }
                if card.card_rect.contains(x, y) {
                    return HitTarget::NotificationCard(card.notif_id);
                }
            }
            for grp in &layout.groups {
                if grp.clear_btn_rect.contains(x, y) {
                    return HitTarget::GroupClearButton(grp.app_id.clone());
                }
                if grp.header_rect.contains(x, y) {
                    return HitTarget::GroupHeader(grp.app_id.clone());
                }
            }
        }

        HitTarget::DrawerBackground
    }

    // -----------------------------------------------------------------------
    // Mouse, wheel, and keyboard input dispatch
    // -----------------------------------------------------------------------

    pub fn on_mouse_move(&mut self, x: i32, y: i32) -> ActionCenterEvent {
        if self.brightness_dragging {
            let layout = self.compute_layout();
            let pct = Self::x_to_brightness(x, layout.brightness_track_rect);
            return self.set_brightness(pct);
        }
        self.hovered_target = self.hit_test(x, y);
        if let Some(menu) = &mut self.open_menu {
            let mut hovered = None;
            if let HitTarget::ContextMenuItem(cmd) = self.hovered_target {
                let items = Self::flattened_menu_items(menu.menu_id);
                hovered = items.iter().position(|(id, _, _)| *id == cmd);
            }
            menu.hovered_index = hovered;
        }
        ActionCenterEvent::None
    }

    pub fn on_mouse_down(&mut self, x: i32, y: i32) -> ActionCenterEvent {
        let hit = self.hit_test(x, y);
        self.pressed_target = hit.clone();

        if self.open_menu.is_some() && !matches!(hit, HitTarget::ContextMenuItem(_)) {
            self.open_menu = None;
            return ActionCenterEvent::ContextMenuClosed;
        }

        match hit {
            HitTarget::OutsideDrawer => self.close(),
            HitTarget::BrightnessTrack | HitTarget::BrightnessThumb => {
                self.brightness_dragging = true;
                let layout = self.compute_layout();
                let pct = Self::x_to_brightness(x, layout.brightness_track_rect);
                self.set_brightness(pct)
            }
            HitTarget::NotificationCard(id) => {
                self.focused_notif_id = Some(id);
                for g in &mut self.notification_groups {
                    if let Some(item) = g.items.iter_mut().find(|n| n.id == id) {
                        item.unread = false;
                    }
                }
                ActionCenterEvent::None
            }
            _ => ActionCenterEvent::None,
        }
    }

    pub fn on_mouse_up(&mut self, x: i32, y: i32) -> ActionCenterEvent {
        if self.brightness_dragging {
            self.brightness_dragging = false;
            self.pressed_target = HitTarget::None;
            return ActionCenterEvent::None;
        }

        let hit = self.hit_test(x, y);
        self.pressed_target = HitTarget::None;

        match hit {
            HitTarget::ContextMenuItem(cmd_id) => self.on_menu_command(cmd_id),
            HitTarget::ManageNotifications => {
                let uri = "ms-settings:notifications".to_string();
                self.pending_uri = Some(uri.clone());
                self.last_event = format!("Launch {}", uri);
                ActionCenterEvent::LaunchUri(uri)
            }
            HitTarget::ClearAllNotifications => {
                if self.clear_all_notifications() {
                    ActionCenterEvent::AllNotificationsCleared
                } else {
                    ActionCenterEvent::None
                }
            }
            HitTarget::GroupHeader(app_id) => {
                if let Some(collapsed) = self.toggle_group_collapse(&app_id) {
                    ActionCenterEvent::GroupToggled(app_id, collapsed)
                } else {
                    ActionCenterEvent::None
                }
            }
            HitTarget::GroupClearButton(app_id) => {
                if self.clear_group(&app_id) {
                    ActionCenterEvent::GroupCleared(app_id)
                } else {
                    ActionCenterEvent::None
                }
            }
            HitTarget::NotificationDismiss(id) => {
                if self.dismiss_notification(id) {
                    ActionCenterEvent::NotificationDismissed(id)
                } else {
                    ActionCenterEvent::None
                }
            }
            HitTarget::NotificationAction(notif_id, action_idx) => {
                let action_id = self
                    .notification_groups
                    .iter()
                    .flat_map(|g| g.items.iter())
                    .find(|n| n.id == notif_id)
                    .and_then(|n| n.actions.get(action_idx))
                    .map(|a| a.id.clone());
                if let Some(action_id) = action_id {
                    self.last_event = format!("Action {} on notification {}", action_id, notif_id);
                    self.dismiss_notification(notif_id);
                    ActionCenterEvent::NotificationActionTriggered { notif_id, action_id }
                } else {
                    ActionCenterEvent::None
                }
            }
            HitTarget::ExpandCollapseToggle => self.toggle_quick_actions_expanded(),
            HitTarget::EditModeToggle => self.set_edit_mode(!self.edit_mode),
            HitTarget::QuickActionUnpin(kind) => {
                if self.unpin_quick_action(kind) {
                    ActionCenterEvent::QuickActionUnpinned(kind)
                } else {
                    ActionCenterEvent::None
                }
            }
            HitTarget::QuickActionTile(kind) => {
                if self.edit_mode {
                    ActionCenterEvent::None
                } else {
                    self.activate_quick_action(kind)
                }
            }
            _ => ActionCenterEvent::None,
        }
    }

    pub fn on_right_click(&mut self, x: i32, y: i32) -> ActionCenterEvent {
        let hit = self.hit_test(x, y);
        match hit {
            HitTarget::GroupHeader(app_id) | HitTarget::GroupClearButton(app_id) => {
                self.open_menu = Some(OpenContextMenu {
                    menu_id: IDM_NOTIFICATION_CONTEXT,
                    anchor_x: x,
                    anchor_y: y,
                    target: ContextMenuTarget::NotificationGroup(app_id),
                    hovered_index: None,
                });
                ActionCenterEvent::ContextMenuOpened(IDM_NOTIFICATION_CONTEXT)
            }
            HitTarget::NotificationCard(notif_id) => {
                if let Some(group) = self
                    .notification_groups
                    .iter()
                    .find(|g| g.items.iter().any(|n| n.id == notif_id))
                {
                    self.open_menu = Some(OpenContextMenu {
                        menu_id: IDM_NOTIFICATION_CONTEXT,
                        anchor_x: x,
                        anchor_y: y,
                        target: ContextMenuTarget::NotificationGroup(group.app_id.clone()),
                        hovered_index: None,
                    });
                    return ActionCenterEvent::ContextMenuOpened(IDM_NOTIFICATION_CONTEXT);
                }
                ActionCenterEvent::None
            }
            HitTarget::QuickActionTile(kind) => {
                self.open_menu = Some(OpenContextMenu {
                    menu_id: IDM_QUICK_ACTION_CONTEXT,
                    anchor_x: x,
                    anchor_y: y,
                    target: ContextMenuTarget::QuickAction(kind),
                    hovered_index: None,
                });
                ActionCenterEvent::ContextMenuOpened(IDM_QUICK_ACTION_CONTEXT)
            }
            _ => {
                if self.open_menu.take().is_some() {
                    ActionCenterEvent::ContextMenuClosed
                } else {
                    ActionCenterEvent::None
                }
            }
        }
    }

    pub fn on_menu_command(&mut self, cmd_id: u32) -> ActionCenterEvent {
        let target = self.open_menu.take().map(|m| m.target);
        match cmd_id {
            IDM_CMD_NOTIF_PRIO_TOP => {
                if let Some(ContextMenuTarget::NotificationGroup(app_id)) = target {
                    self.set_group_priority(&app_id, NotificationPriority::Top);
                }
                ActionCenterEvent::ContextMenuClosed
            }
            IDM_CMD_NOTIF_PRIO_HIGH => {
                if let Some(ContextMenuTarget::NotificationGroup(app_id)) = target {
                    self.set_group_priority(&app_id, NotificationPriority::High);
                }
                ActionCenterEvent::ContextMenuClosed
            }
            IDM_CMD_NOTIF_PRIO_NORMAL => {
                if let Some(ContextMenuTarget::NotificationGroup(app_id)) = target {
                    self.set_group_priority(&app_id, NotificationPriority::Normal);
                }
                ActionCenterEvent::ContextMenuClosed
            }
            IDM_CMD_NOTIF_MUTE_APP => {
                if let Some(ContextMenuTarget::NotificationGroup(app_id)) = target {
                    self.mute_app_notifications(&app_id);
                    return ActionCenterEvent::GroupCleared(app_id);
                }
                ActionCenterEvent::ContextMenuClosed
            }
            IDM_CMD_NOTIF_SETTINGS => {
                self.switch_dialog(IDD_NOTIFICATION_SETTINGS);
                let uri = "ms-settings:notifications".to_string();
                self.pending_uri = Some(uri.clone());
                ActionCenterEvent::LaunchUri(uri)
            }
            IDM_CMD_NOTIF_CLEAR_GROUP => {
                if let Some(ContextMenuTarget::NotificationGroup(app_id)) = target {
                    if self.clear_group(&app_id) {
                        return ActionCenterEvent::GroupCleared(app_id);
                    }
                }
                ActionCenterEvent::ContextMenuClosed
            }
            IDM_CMD_NOTIF_CLEAR_ALL => {
                if self.clear_all_notifications() {
                    ActionCenterEvent::AllNotificationsCleared
                } else {
                    ActionCenterEvent::ContextMenuClosed
                }
            }
            IDM_CMD_QA_GO_SETTINGS => {
                if let Some(ContextMenuTarget::QuickAction(kind)) = target {
                    let uri = kind.settings_uri().to_string();
                    self.pending_uri = Some(uri.clone());
                    return ActionCenterEvent::LaunchUri(uri);
                }
                ActionCenterEvent::ContextMenuClosed
            }
            IDM_CMD_QA_EDIT => self.set_edit_mode(!self.edit_mode),
            IDM_CMD_QA_UNPIN => {
                if let Some(ContextMenuTarget::QuickAction(kind)) = target {
                    if self.unpin_quick_action(kind) {
                        return ActionCenterEvent::QuickActionUnpinned(kind);
                    }
                }
                ActionCenterEvent::ContextMenuClosed
            }
            IDM_CMD_QA_RESET => {
                self.reset_quick_actions();
                ActionCenterEvent::ContextMenuClosed
            }
            _ => ActionCenterEvent::ContextMenuClosed,
        }
    }

    pub fn on_scroll(&mut self, delta_y: i32) {
        self.notif_scroll_y += delta_y;
        self.clamp_scroll();
    }

    fn clamp_scroll(&mut self) {
        let layout = self.compute_layout();
        let max_scroll = (layout.feed_content_height - layout.feed_rect.h).max(0);
        self.notif_scroll_y = self.notif_scroll_y.clamp(0, max_scroll);
    }

    pub fn on_key_down(&mut self, vk: u16, ctrl: bool, shift: bool, alt: bool) -> ActionCenterEvent {
        if alt && vk == VK_KEY_A {
            return self.toggle_drawer();
        }
        if ctrl && shift && vk == VK_DELETE {
            return if self.clear_all_notifications() {
                ActionCenterEvent::AllNotificationsCleared
            } else {
                ActionCenterEvent::None
            };
        }
        match vk {
            VK_ESCAPE => {
                if self.open_menu.take().is_some() {
                    ActionCenterEvent::ContextMenuClosed
                } else if self.edit_mode {
                    self.set_edit_mode(false)
                } else if self.active_dialog_id != IDD_ACTION_CENTER_DRAWER {
                    self.switch_dialog(IDD_ACTION_CENTER_DRAWER);
                    ActionCenterEvent::DialogSwitched(IDD_ACTION_CENTER_DRAWER)
                } else {
                    self.close()
                }
            }
            VK_DELETE => {
                if let Some(id) = self.focused_notif_id {
                    if self.dismiss_notification(id) {
                        return ActionCenterEvent::NotificationDismissed(id);
                    }
                }
                ActionCenterEvent::None
            }
            VK_F2 => self.set_edit_mode(!self.edit_mode),
            VK_LEFT => self.adjust_brightness(-5),
            VK_RIGHT => self.adjust_brightness(5),
            VK_PRIOR => self.adjust_brightness(10),
            VK_NEXT => self.adjust_brightness(-10),
            VK_UP => {
                self.on_scroll(-32);
                ActionCenterEvent::None
            }
            VK_DOWN => {
                self.on_scroll(32);
                ActionCenterEvent::None
            }
            VK_SPACE | VK_RETURN => {
                if let HitTarget::QuickActionTile(kind) = self.hovered_target {
                    self.activate_quick_action(kind)
                } else {
                    ActionCenterEvent::None
                }
            }
            _ => ActionCenterEvent::None,
        }
    }

    fn x_to_brightness(x: i32, track: PxRect) -> u8 {
        if track.w <= 0 {
            return 0;
        }
        let rel = (x - track.x).clamp(0, track.w);
        ((rel * 100 + track.w / 2) / track.w).clamp(0, 100) as u8
    }

    // -----------------------------------------------------------------------
    // uxtheme + RecompDialogTree RGBA32 rendering
    // -----------------------------------------------------------------------

    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = if self.dark_mode {
            [0x1F, 0x1F, 0x1F, 0xFF]
        } else {
            ThemeEra::Win10Fluent.palette().window_bg
        };
        self.dialog_tree.render_rgba32(width, height, bg)
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        // Transparent desktop backdrop behind the slide-in drawer
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&[0x10, 0x18, 0x24, 0xFF]);
        }
        self.render_into_rgba32(&mut buf, width, height);
        buf
    }

    pub fn render_into_rgba32(&self, buf: &mut [u8], width: u32, height: u32) {
        if !self.is_visible() || width == 0 || height == 0 {
            return;
        }
        let w = width as usize;
        let h = height as usize;
        if buf.len() < w * h * 4 {
            return;
        }

        let mut layout_state = self.clone();
        layout_state.viewport_width = width;
        layout_state.viewport_height = height;
        let layout = layout_state.compute_layout();

        let (
            drawer_bg,
            border_col,
            card_bg,
            card_hover_bg,
            tile_bg,
            tile_hover_bg,
            text_primary,
            text_secondary,
            link_col,
            track_bg,
            menu_bg,
        ) = if self.dark_mode {
            (
                [0x1F, 0x1F, 0x1F, 0xEB], // Dark acrylic surface
                [0x3C, 0x3C, 0x3C, 0xFF],
                [0x2B, 0x2B, 0x2B, 0xFF],
                [0x35, 0x35, 0x35, 0xFF],
                [0x2D, 0x2D, 0x2D, 0xFF],
                [0x3D, 0x3D, 0x3D, 0xFF],
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0xC5, 0xC5, 0xC5, 0xFF],
                [0x66, 0xB8, 0xFF, 0xFF],
                [0x60, 0x60, 0x60, 0xFF],
                [0x2B, 0x2B, 0x2B, 0xFA],
            )
        } else {
            (
                [0xF2, 0xF2, 0xF2, 0xEB], // Light acrylic surface
                [0xCC, 0xCC, 0xCC, 0xFF],
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0xE9, 0xE9, 0xE9, 0xFF],
                [0xE5, 0xE5, 0xE5, 0xFF],
                [0xD8, 0xD8, 0xD8, 0xFF],
                [0x1A, 0x1A, 0x1A, 0xFF],
                [0x5C, 0x5C, 0x5C, 0xFF],
                [0x00, 0x66, 0xCC, 0xFF],
                [0xB4, 0xB4, 0xB4, 0xFF],
                [0xF9, 0xF9, 0xF9, 0xFA],
            )
        };

        // Subtle left-edge drop shadow for the slide-in drawer
        for i in 1..=8 {
            let alpha = (48 - i * 5).max(4) as u8;
            blend_rect(
                buf,
                w,
                h,
                PxRect {
                    x: layout.drawer_rect.x - i,
                    y: layout.drawer_rect.y,
                    w: 1,
                    h: layout.drawer_rect.h,
                },
                [0x00, 0x00, 0x00, alpha],
            );
        }

        // Main drawer backdrop and left 1px border
        blend_rect(buf, w, h, layout.drawer_rect, drawer_bg);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: layout.drawer_rect.x,
                y: layout.drawer_rect.y,
                w: 1,
                h: layout.drawer_rect.h,
            },
            border_col,
        );

        // Header: Focus assist badge (if active) + "Manage notifications" link
        if self.focus_assist.is_active() {
            let badge_txt = format!("Focus assist: {}", self.focus_assist.short_label());
            draw_text_rgba32(
                buf,
                w,
                layout.drawer_rect.x + DRAWER_PADDING,
                12,
                &badge_txt,
                link_col,
                TextStyle::regular(11.0),
                layout.manage_notif_rect.x - 6,
            );
        }
        let manage_col = if self.hovered_target == HitTarget::ManageNotifications {
            text_primary
        } else {
            link_col
        };
        draw_theme_text_rgba32(
            buf,
            w,
            ThemeEra::Win10Fluent,
            ControlState::Normal,
            layout.manage_notif_rect.x + 6,
            layout.manage_notif_rect.y + 4,
            "Manage notifications",
            Some(manage_col),
            layout.manage_notif_rect.x + layout.manage_notif_rect.w,
        );

        // Notification feed
        if self.total_notification_count() == 0 {
            let empty_msg = "No new notifications";
            let tw = measure_text_px(empty_msg, TextStyle::regular(13.0));
            let ex = layout.feed_rect.x + ((layout.feed_rect.w - tw) / 2).max(0);
            let ey = layout.feed_rect.y + (layout.feed_rect.h / 2) - 8;
            draw_text_rgba32(
                buf,
                w,
                ex,
                ey,
                empty_msg,
                text_secondary,
                TextStyle::regular(13.0),
                layout.feed_rect.x + layout.feed_rect.w,
            );
        } else {
            // Render group headers
            for gl in &layout.groups {
                if !rects_intersect(gl.header_rect, layout.feed_rect) {
                    continue;
                }
                if let Some(group) = self.notification_groups.iter().find(|g| g.app_id == gl.app_id)
                {
                    let badge_rect = PxRect {
                        x: gl.header_rect.x,
                        y: gl.header_rect.y + 4,
                        w: 24,
                        h: 18,
                    };
                    fill_rect(buf, w, h, badge_rect, self.accent_color);
                    draw_text_rgba32(
                        buf,
                        w,
                        badge_rect.x + 2,
                        badge_rect.y + 3,
                        group.icon_badge,
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        TextStyle::regular(9.0),
                        badge_rect.x + badge_rect.w - 1,
                    );

                    let heading = if group.collapsed {
                        format!("{} ({}) +", group.app_name, group.items.len())
                    } else {
                        group.app_name.clone()
                    };
                    draw_text_rgba32(
                        buf,
                        w,
                        gl.header_rect.x + 30,
                        gl.header_rect.y + 6,
                        &heading,
                        text_primary,
                        TextStyle::bold(12.0),
                        gl.clear_btn_rect.x - 4,
                    );

                    // Group clear 'x' button
                    let clear_hovered =
                        matches!(&self.hovered_target, HitTarget::GroupClearButton(id) if id == &gl.app_id);
                    if clear_hovered {
                        fill_rect(buf, w, h, gl.clear_btn_rect, card_hover_bg);
                    }
                    draw_text_rgba32(
                        buf,
                        w,
                        gl.clear_btn_rect.x + 6,
                        gl.clear_btn_rect.y + 4,
                        "x",
                        text_secondary,
                        TextStyle::regular(11.0),
                        gl.clear_btn_rect.x + gl.clear_btn_rect.w,
                    );
                }
            }

            // Render notification cards
            for cl in &layout.cards {
                if !rects_intersect(cl.card_rect, layout.feed_rect) {
                    continue;
                }
                let item = self
                    .notification_groups
                    .iter()
                    .flat_map(|g| g.items.iter())
                    .find(|n| n.id == cl.notif_id);
                let Some(item) = item else { continue };

                let is_hovered =
                    matches!(self.hovered_target, HitTarget::NotificationCard(id) if id == cl.notif_id);
                let is_focused = self.focused_notif_id == Some(cl.notif_id);
                fill_rect(
                    buf,
                    w,
                    h,
                    cl.card_rect,
                    if is_hovered { card_hover_bg } else { card_bg },
                );
                stroke_rect(
                    buf,
                    w,
                    h,
                    cl.card_rect,
                    if is_focused {
                        self.accent_color
                    } else {
                        border_col
                    },
                );

                // Unread accent bar on left edge
                if item.unread {
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: cl.card_rect.x,
                            y: cl.card_rect.y,
                            w: 3,
                            h: cl.card_rect.h,
                        },
                        self.accent_color,
                    );
                }

                // Title & body
                draw_text_rgba32(
                    buf,
                    w,
                    cl.card_rect.x + 10,
                    cl.card_rect.y + 8,
                    &item.title,
                    text_primary,
                    TextStyle::bold(12.0),
                    cl.dismiss_btn_rect.x - 4,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    cl.card_rect.x + 10,
                    cl.card_rect.y + 26,
                    &item.body,
                    text_secondary,
                    TextStyle::regular(11.0),
                    cl.card_rect.x + cl.card_rect.w - 10,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    cl.card_rect.x + 10,
                    cl.card_rect.y + 44,
                    &item.timestamp,
                    text_secondary,
                    TextStyle::regular(10.0),
                    cl.card_rect.x + cl.card_rect.w - 10,
                );

                // Dismiss button
                let dismiss_hot = matches!(
                    self.hovered_target,
                    HitTarget::NotificationDismiss(id) if id == cl.notif_id
                );
                if dismiss_hot {
                    fill_rect(buf, w, h, cl.dismiss_btn_rect, self.accent_color);
                }
                draw_text_rgba32(
                    buf,
                    w,
                    cl.dismiss_btn_rect.x + 5,
                    cl.dismiss_btn_rect.y + 3,
                    "x",
                    if dismiss_hot {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        text_secondary
                    },
                    TextStyle::regular(11.0),
                    cl.dismiss_btn_rect.x + cl.dismiss_btn_rect.w,
                );

                // Inline action buttons skinned with uxtheme Win10Fluent
                for (idx, arect) in cl.action_rects.iter().enumerate() {
                    if let Some(act) = item.actions.get(idx) {
                        let st = if matches!(
                            self.hovered_target,
                            HitTarget::NotificationAction(id, i) if id == cl.notif_id && i == idx
                        ) {
                            ControlState::Hot
                        } else {
                            ControlState::Normal
                        };
                        draw_theme_background_rgba32(
                            buf,
                            w,
                            h,
                            ThemeEra::Win10Fluent,
                            ThemePart::Button,
                            st,
                            ThemeRect::new(arect.x, arect.y, arect.w, arect.h),
                            Some(&act.label),
                            0,
                        );
                    }
                }
            }
        }

        // "Clear all notifications" link
        if let Some(clear_rect) = layout.clear_all_rect {
            let col = if self.hovered_target == HitTarget::ClearAllNotifications {
                text_primary
            } else {
                link_col
            };
            draw_text_rgba32(
                buf,
                w,
                clear_rect.x + 4,
                clear_rect.y + 4,
                "Clear all notifications",
                col,
                TextStyle::regular(11.0),
                clear_rect.x + clear_rect.w,
            );
        }

        // Quick Actions panel separator
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: layout.quick_panel_rect.x + 1,
                y: layout.quick_panel_rect.y,
                w: layout.quick_panel_rect.w - 1,
                h: 1,
            },
            border_col,
        );

        // Expand / Collapse and Edit toggles
        let expand_label = if self.quick_actions_expanded {
            "Collapse"
        } else {
            "Expand"
        };
        draw_text_rgba32(
            buf,
            w,
            layout.expand_toggle_rect.x,
            layout.expand_toggle_rect.y + 3,
            expand_label,
            if self.hovered_target == HitTarget::ExpandCollapseToggle {
                text_primary
            } else {
                link_col
            },
            TextStyle::regular(11.0),
            layout.expand_toggle_rect.x + layout.expand_toggle_rect.w,
        );

        let edit_label = if self.edit_mode { "Done" } else { "Edit" };
        draw_text_rgba32(
            buf,
            w,
            layout.edit_toggle_rect.x + 14,
            layout.edit_toggle_rect.y + 3,
            edit_label,
            if self.hovered_target == HitTarget::EditModeToggle {
                text_primary
            } else {
                link_col
            },
            TextStyle::regular(11.0),
            layout.edit_toggle_rect.x + layout.edit_toggle_rect.w,
        );

        // Quick Actions tiles
        for tl in &layout.tiles {
            let Some(tile) = self.quick_actions.iter().find(|t| t.kind == tl.kind) else {
                continue;
            };
            let is_hovered = self.hovered_target == HitTarget::QuickActionTile(tl.kind);
            let is_pressed = self.pressed_target == HitTarget::QuickActionTile(tl.kind);
            let bg = if tile.active {
                if is_pressed {
                    darken_color(self.accent_color, 28)
                } else if is_hovered {
                    lighten_color(self.accent_color, 20)
                } else {
                    self.accent_color
                }
            } else if is_pressed {
                darken_color(tile_hover_bg, 12)
            } else if is_hovered {
                tile_hover_bg
            } else {
                tile_bg
            };
            fill_rect(buf, w, h, tl.tile_rect, bg);

            // Fluent reveal border on hover or edit mode
            if is_hovered || self.edit_mode {
                stroke_rect(
                    buf,
                    w,
                    h,
                    tl.tile_rect,
                    if self.edit_mode {
                        link_col
                    } else {
                        [0x90, 0x90, 0x90, 0xFF]
                    },
                );
            }

            let fg = if tile.active {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                text_primary
            };

            // Glyph at top-left, title at bottom-left, optional sublabel
            draw_text_rgba32(
                buf,
                w,
                tl.tile_rect.x + 8,
                tl.tile_rect.y + 8,
                tl.kind.glyph(),
                fg,
                TextStyle::bold(10.0),
                tl.tile_rect.x + tl.tile_rect.w - 8,
            );
            draw_text_rgba32(
                buf,
                w,
                tl.tile_rect.x + 8,
                tl.tile_rect.y + tl.tile_rect.h - 24,
                tl.kind.title(),
                fg,
                TextStyle::regular(10.5),
                tl.tile_rect.x + tl.tile_rect.w - 4,
            );
            if !tile.sublabel.is_empty() {
                draw_text_rgba32(
                    buf,
                    w,
                    tl.tile_rect.x + 8,
                    tl.tile_rect.y + tl.tile_rect.h - 12,
                    &tile.sublabel,
                    if tile.active {
                        [0xE6, 0xF2, 0xFF, 0xFF]
                    } else {
                        text_secondary
                    },
                    TextStyle::regular(9.0),
                    tl.tile_rect.x + tl.tile_rect.w - 4,
                );
            }

            if let Some(unpin_rect) = tl.unpin_rect {
                let unpin_hot = self.hovered_target == HitTarget::QuickActionUnpin(tl.kind);
                fill_rect(
                    buf,
                    w,
                    h,
                    unpin_rect,
                    if unpin_hot {
                        [0xC4, 0x2B, 0x1C, 0xFF]
                    } else {
                        card_bg
                    },
                );
                draw_text_rgba32(
                    buf,
                    w,
                    unpin_rect.x + 5,
                    unpin_rect.y + 2,
                    "x",
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::regular(10.0),
                    unpin_rect.x + unpin_rect.w,
                );
            }
        }

        // Brightness slider row
        draw_sun_glyph(
            buf,
            w,
            h,
            layout.brightness_row_rect.x + 12,
            layout.brightness_row_rect.y + layout.brightness_row_rect.h / 2,
            text_primary,
        );
        // Track background
        fill_rect(buf, w, h, layout.brightness_track_rect, track_bg);
        // Active fill portion
        let fill_w = ((self.brightness as i32) * layout.brightness_track_rect.w) / 100;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: layout.brightness_track_rect.x,
                y: layout.brightness_track_rect.y,
                w: fill_w,
                h: layout.brightness_track_rect.h,
            },
            self.accent_color,
        );
        // Slider thumb (circular disc)
        let thumb_col = if self.brightness_dragging
            || self.hovered_target == HitTarget::BrightnessThumb
        {
            text_primary
        } else {
            self.accent_color
        };
        draw_filled_circle(
            buf,
            w,
            h,
            layout.brightness_thumb_rect.x + layout.brightness_thumb_rect.w / 2,
            layout.brightness_thumb_rect.y + layout.brightness_thumb_rect.h / 2,
            7,
            thumb_col,
        );
        // Brightness percentage readout
        let pct_label = format!("{}%", self.brightness);
        draw_text_rgba32(
            buf,
            w,
            layout.brightness_track_rect.x + layout.brightness_track_rect.w + 10,
            layout.brightness_row_rect.y + (layout.brightness_row_rect.h / 2) - 6,
            &pct_label,
            text_primary,
            TextStyle::regular(11.0),
            layout.brightness_row_rect.x + layout.brightness_row_rect.w,
        );

        // Context menu overlay (if open)
        if let Some(mrect) = layout.context_menu_rect {
            blend_rect(buf, w, h, mrect, menu_bg);
            stroke_rect(buf, w, h, mrect, border_col);
            for item in &layout.context_menu_items {
                if item.is_separator {
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: item.rect.x + 6,
                            y: item.rect.y + 3,
                            w: item.rect.w - 12,
                            h: 1,
                        },
                        border_col,
                    );
                } else {
                    let item_hot = self.hovered_target == HitTarget::ContextMenuItem(item.cmd_id);
                    if item_hot {
                        fill_rect(buf, w, h, item.rect, self.accent_color);
                    }
                    draw_text_rgba32(
                        buf,
                        w,
                        item.rect.x + 10,
                        item.rect.y + 6,
                        item.label,
                        if item_hot {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            text_primary
                        },
                        TextStyle::regular(11.0),
                        item.rect.x + item.rect.w - 6,
                    );
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Software RGBA32 drawing helpers
// ---------------------------------------------------------------------------

fn rects_intersect(a: PxRect, b: PxRect) -> bool {
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

fn fill_rect(buf: &mut [u8], stride_px: usize, height_px: usize, r: PxRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).clamp(0, stride_px as i32) as usize;
    let y1 = (r.y + r.h).clamp(0, height_px as i32) as usize;
    for y in y0..y1 {
        let row = y * stride_px * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn blend_rect(buf: &mut [u8], stride_px: usize, height_px: usize, r: PxRect, color: [u8; 4]) {
    let alpha = color[3] as u32;
    if alpha == 0 {
        return;
    }
    if alpha == 255 {
        fill_rect(buf, stride_px, height_px, r, color);
        return;
    }
    let inv = 255 - alpha;
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).clamp(0, stride_px as i32) as usize;
    let y1 = (r.y + r.h).clamp(0, height_px as i32) as usize;
    for y in y0..y1 {
        let row = y * stride_px * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            buf[idx] = ((color[0] as u32 * alpha + buf[idx] as u32 * inv) / 255) as u8;
            buf[idx + 1] = ((color[1] as u32 * alpha + buf[idx + 1] as u32 * inv) / 255) as u8;
            buf[idx + 2] = ((color[2] as u32 * alpha + buf[idx + 2] as u32 * inv) / 255) as u8;
            buf[idx + 3] = 0xFF;
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, height_px: usize, r: PxRect, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(
        buf,
        stride_px,
        height_px,
        PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: 1,
        },
        color,
    );
    fill_rect(
        buf,
        stride_px,
        height_px,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        color,
    );
    fill_rect(
        buf,
        stride_px,
        height_px,
        PxRect {
            x: r.x,
            y: r.y,
            w: 1,
            h: r.h,
        },
        color,
    );
    fill_rect(
        buf,
        stride_px,
        height_px,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        color,
    );
}

fn draw_filled_circle(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    cx: i32,
    cy: i32,
    radius: i32,
    color: [u8; 4],
) {
    let r2 = radius * radius;
    for dy in -radius..=radius {
        let py = cy + dy;
        if py < 0 || py >= height_px as i32 {
            continue;
        }
        for dx in -radius..=radius {
            if dx * dx + dy * dy <= r2 {
                let px = cx + dx;
                if px >= 0 && px < stride_px as i32 {
                    let idx = (py as usize * stride_px + px as usize) * 4;
                    buf[idx..idx + 4].copy_from_slice(&color);
                }
            }
        }
    }
}

fn draw_sun_glyph(
    buf: &mut [u8],
    stride_px: usize,
    height_px: usize,
    cx: i32,
    cy: i32,
    color: [u8; 4],
) {
    draw_filled_circle(buf, stride_px, height_px, cx, cy, 3, color);
    let rays = [
        (0, -6),
        (0, 6),
        (-6, 0),
        (6, 0),
        (-4, -4),
        (4, -4),
        (-4, 4),
        (4, 4),
    ];
    for (rx, ry) in rays {
        fill_rect(
            buf,
            stride_px,
            height_px,
            PxRect {
                x: cx + rx,
                y: cy + ry,
                w: 2,
                h: 2,
            },
            color,
        );
    }
}

fn lighten_color(c: [u8; 4], delta: u8) -> [u8; 4] {
    [
        c[0].saturating_add(delta),
        c[1].saturating_add(delta),
        c[2].saturating_add(delta),
        c[3],
    ]
}

fn darken_color(c: [u8; 4], delta: u8) -> [u8; 4] {
    [
        c[0].saturating_sub(delta),
        c[1].saturating_sub(delta),
        c[2].saturating_sub(delta),
        c[3],
    ]
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dialog_specs_and_menus_are_valid() {
        assert_eq!(DIALOG_SPECS.len(), 5);
        assert_eq!(MENU_TREES.len(), 2);
        assert!(!ACCELERATORS.is_empty());
        for spec in DIALOG_SPECS {
            assert!(!spec.controls.is_empty());
            let tree = RecompDialogTree::from_spec(spec, 0x1000, DialogBaseUnits::SEGOE_UI_9);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
        }
    }

    #[test]
    fn drawer_slide_animation_opens_and_closes() {
        let mut ac = ActionCenterWin10Recomp::new();
        assert_eq!(ac.drawer_state, DrawerState::Open);
        assert!((ac.slide_progress - 1.0).abs() < 1e-4);

        let ev = ac.close();
        assert_eq!(ev, ActionCenterEvent::DrawerClosed);
        assert_eq!(ac.drawer_state, DrawerState::Closing);
        ac.tick_animation(DRAWER_ANIMATION_MS / 2);
        assert!(ac.slide_progress > 0.0 && ac.slide_progress < 1.0);

        ac.tick_animation(DRAWER_ANIMATION_MS);
        assert_eq!(ac.drawer_state, DrawerState::Closed);
        assert_eq!(ac.slide_progress, 0.0);
        assert!(!ac.is_visible());

        let ev2 = ac.toggle_drawer();
        assert_eq!(ev2, ActionCenterEvent::DrawerOpened);
        assert_eq!(ac.drawer_state, DrawerState::Opening);
        ac.tick_animation(DRAWER_ANIMATION_MS);
        assert_eq!(ac.drawer_state, DrawerState::Open);
        assert_eq!(ac.slide_progress, 1.0);
    }

    #[test]
    fn notification_groups_push_collapse_dismiss_and_clear() {
        let mut ac = ActionCenterWin10Recomp::new();
        let initial = ac.total_notification_count();
        assert!(initial >= 4);

        let new_id = ac
            .push_notification(
                "Microsoft.Store",
                "Microsoft Store",
                "App updated",
                "Windows Terminal was updated.",
                "Just now",
                vec![],
            )
            .expect("notification should be accepted");
        assert_eq!(ac.total_notification_count(), initial + 1);

        // Collapse Mail group
        let collapsed = ac.toggle_group_collapse("Microsoft.Windows.Mail");
        assert_eq!(collapsed, Some(true));

        // Dismiss the new notification
        assert!(ac.dismiss_notification(new_id));
        assert_eq!(ac.total_notification_count(), initial);

        // Clear a whole group
        assert!(ac.clear_group("Microsoft.Windows.Mail"));
        assert!(ac.total_notification_count() < initial);

        // Clear all
        assert!(ac.clear_all_notifications());
        assert_eq!(ac.total_notification_count(), 0);
        assert_eq!(
            ac.dialog_tree.get_dlg_item_text(IDC_AC_STATUS_SUMMARY),
            Some("No new notifications")
        );
    }

    #[test]
    fn focus_assist_filters_notifications_and_cycles() {
        let mut ac = ActionCenterWin10Recomp::new();
        let ev1 = ac.activate_quick_action(QuickActionKind::FocusAssist);
        assert_eq!(
            ev1,
            ActionCenterEvent::FocusAssistChanged(FocusAssistMode::PriorityOnly)
        );
        let ev2 = ac.activate_quick_action(QuickActionKind::FocusAssist);
        assert_eq!(
            ev2,
            ActionCenterEvent::FocusAssistChanged(FocusAssistMode::AlarmsOnly)
        );
        // AlarmsOnly blocks new normal notifications
        let blocked = ac.push_notification("App.Low", "Low", "Hi", "Body", "Now", vec![]);
        assert!(blocked.is_none());

        let ev3 = ac.activate_quick_action(QuickActionKind::FocusAssist);
        assert_eq!(ev3, ActionCenterEvent::FocusAssistChanged(FocusAssistMode::Off));
    }

    #[test]
    fn quick_actions_expand_collapse_and_airplane_mode() {
        let mut ac = ActionCenterWin10Recomp::new();
        assert!(ac.quick_actions_expanded);
        let expanded_count = ac.visible_quick_actions().len();
        assert!(expanded_count > QUICK_ACTION_COLS);

        let ev = ac.toggle_quick_actions_expanded();
        assert_eq!(ev, ActionCenterEvent::QuickActionsExpanded(false));
        assert_eq!(ac.visible_quick_actions().len(), QUICK_ACTION_COLS);

        // Airplane mode disables Wi-Fi and Bluetooth
        assert!(ac.quick_action_active(QuickActionKind::Network));
        assert!(ac.quick_action_active(QuickActionKind::Bluetooth));
        let air_ev = ac.activate_quick_action(QuickActionKind::AirplaneMode);
        assert_eq!(
            air_ev,
            ActionCenterEvent::QuickActionToggled(QuickActionKind::AirplaneMode, true)
        );
        assert!(!ac.quick_action_active(QuickActionKind::Network));
        assert!(!ac.quick_action_active(QuickActionKind::Bluetooth));
    }

    #[test]
    fn edit_mode_pin_unpin_and_reset() {
        let mut ac = ActionCenterWin10Recomp::new();
        let ev = ac.set_edit_mode(true);
        assert_eq!(ev, ActionCenterEvent::EditModeChanged(true));
        assert_eq!(ac.active_dialog_id, IDD_QUICK_ACTIONS_EDIT);

        assert!(ac.unpin_quick_action(QuickActionKind::Location));
        assert!(!ac
            .visible_quick_actions()
            .iter()
            .any(|t| t.kind == QuickActionKind::Location));

        assert!(ac.pin_quick_action(QuickActionKind::Location));
        assert!(ac
            .visible_quick_actions()
            .iter()
            .any(|t| t.kind == QuickActionKind::Location));

        ac.reset_quick_actions();
        assert_eq!(ac.set_edit_mode(false), ActionCenterEvent::EditModeChanged(false));
        assert_eq!(ac.active_dialog_id, IDD_ACTION_CENTER_DRAWER);
    }

    #[test]
    fn layout_geometry_and_hit_testing() {
        let mut ac = ActionCenterWin10Recomp::new();
        ac.resize(1280, 720);
        let layout = ac.compute_layout();

        assert_eq!(layout.drawer_rect.x, 1280 - DRAWER_WIDTH);
        assert_eq!(layout.drawer_rect.w, DRAWER_WIDTH);
        assert_eq!(layout.drawer_rect.h, 720);

        // Outside drawer hit-test
        assert_eq!(ac.hit_test(100, 100), HitTarget::OutsideDrawer);

        // Manage notifications hit-test
        let mr = layout.manage_notif_rect;
        assert_eq!(
            ac.hit_test(mr.x + 4, mr.y + 4),
            HitTarget::ManageNotifications
        );

        // Expand/Collapse toggle hit-test
        let er = layout.expand_toggle_rect;
        assert_eq!(
            ac.hit_test(er.x + 4, er.y + 4),
            HitTarget::ExpandCollapseToggle
        );

        // Quick Action tile hit-test and click
        let first_tile = &layout.tiles[0];
        let cx = first_tile.tile_rect.x + first_tile.tile_rect.w / 2;
        let cy = first_tile.tile_rect.y + first_tile.tile_rect.h / 2;
        assert_eq!(ac.hit_test(cx, cy), HitTarget::QuickActionTile(first_tile.kind));
        let before = ac.quick_action_active(first_tile.kind);
        ac.on_mouse_down(cx, cy);
        let up_ev = ac.on_mouse_up(cx, cy);
        assert_eq!(
            up_ev,
            ActionCenterEvent::QuickActionToggled(first_tile.kind, !before)
        );
    }

    #[test]
    fn brightness_slider_drag_and_keyboard() {
        let mut ac = ActionCenterWin10Recomp::new();
        ac.resize(1280, 720);
        let layout = ac.compute_layout();
        let tr = layout.brightness_track_rect;

        // Click at left edge -> 0%
        let ev_min = ac.on_mouse_down(tr.x, tr.y + 2);
        assert_eq!(ev_min, ActionCenterEvent::BrightnessChanged(0));
        assert!(ac.brightness_dragging);

        // Drag to midpoint -> 50%
        let ev_mid = ac.on_mouse_move(tr.x + tr.w / 2, tr.y + 2);
        assert_eq!(ev_mid, ActionCenterEvent::BrightnessChanged(50));

        ac.on_mouse_up(tr.x + tr.w / 2, tr.y + 2);
        assert!(!ac.brightness_dragging);

        // Keyboard Right (+5%) and PageUp (+10%)
        assert_eq!(
            ac.on_key_down(VK_RIGHT, false, false, false),
            ActionCenterEvent::BrightnessChanged(55)
        );
        assert_eq!(
            ac.on_key_down(VK_PRIOR, false, false, false),
            ActionCenterEvent::BrightnessChanged(65)
        );
        assert_eq!(
            ac.dialog_tree.get_dlg_item_text(IDC_AC_BRIGHTNESS_LABEL),
            Some("65%")
        );
    }

    #[test]
    fn context_menu_open_and_command_execution() {
        let mut ac = ActionCenterWin10Recomp::new();
        ac.resize(1280, 720);
        let layout = ac.compute_layout();
        let tile = &layout.tiles[0];
        let tx = tile.tile_rect.x + 10;
        let ty = tile.tile_rect.y + 10;

        let ev = ac.on_right_click(tx, ty);
        assert_eq!(ev, ActionCenterEvent::ContextMenuOpened(IDM_QUICK_ACTION_CONTEXT));
        assert!(ac.open_menu.is_some());

        let cmd_ev = ac.on_menu_command(IDM_CMD_QA_GO_SETTINGS);
        assert_eq!(
            cmd_ev,
            ActionCenterEvent::LaunchUri(tile.kind.settings_uri().to_string())
        );
        assert!(ac.open_menu.is_none());
    }

    #[test]
    fn renders_dark_and_light_rgba32_and_dialog_tree() {
        let mut ac = ActionCenterWin10Recomp::new();
        let dark_buf = ac.render_rgba32(640, 480);
        assert_eq!(dark_buf.len(), 640 * 480 * 4);
        assert!(dark_buf.iter().any(|&b| b != 0));

        ac.dark_mode = false;
        let light_buf = ac.render_rgba32(640, 480);
        assert_eq!(light_buf.len(), 640 * 480 * 4);
        assert_ne!(dark_buf, light_buf);

        let dlg_buf = ac.render_active_dialog_rgba32(420, 640);
        assert_eq!(dlg_buf.len(), 420 * 640 * 4);
        assert!(dlg_buf.iter().any(|&b| b != 0));
    }
}
