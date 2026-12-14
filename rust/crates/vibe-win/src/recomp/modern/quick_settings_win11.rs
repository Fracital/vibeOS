//! Reassembled Windows 11 `ShellExperienceHost.exe` (Quick Settings + Notification Center).
//!
//! Embeds authentic Win32 `RecompDialogSpec` templates (6 dialogs, 62 controls),
//! `RecompMenuItem` context menu trees (4 menus covering Quick Settings tiles,
//! Notification cards, Volume/Spatial audio, and Calendar), `RecompAccel` keyboard
//! shortcuts (12 entries), and `RT_STRING` localized string table entries.
//!
//! Drives a live `Win11QuickSettingsRecomp` state machine over
//! `RecompDialogTree::from_spec` in exact `DLGTEMPLATE` HWND order with
//! `WM_COMMAND`, `WM_SIZE`, `WM_KEYDOWN`, accelerator dispatch, Wi-Fi/Bluetooth/
//! Airplane/Energy Saver/Night Light/Accessibility quick-action tiles, interactive
//! Volume and Brightness sliders, Wi-Fi/Bluetooth/Audio sub-pages, Notification
//! Center with Do Not Disturb and Focus timer, Gregorian Calendar flyout, shared
//! layout geometry, hit-testing, and WinUI 3 Acrylic + `uxtheme` RGBA32 rendering.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::uxtheme::{draw_theme_text_rgba32, ControlState, ThemeEra};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 / WinUI 3 window class and message constants
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "ShellExperienceHost.exe";
pub const PE_EDITION_TAG: &str = "Win11 23H2 WinUI3 Acrylic";
pub const PE_OS_BUILD: &str = "10.0.22631";
pub const PE_PACKAGE_FAMILY: &str = "Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy";

pub const CLASS_CORE_WINDOW: &str = "Windows.UI.Core.CoreWindow";
pub const CLASS_CONTROL_CENTER: &str = "ControlCenterWindow";
pub const CLASS_NOTIFICATION_CENTER: &str = "NotificationCenterWindow";
pub const CLASS_XAML_ISLAND: &str = "Windows.UI.Composition.DesktopWindowContentBridge";

// Standard Win32 messages and notification codes.
pub const WM_SIZE: u32 = 0x0005;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;

pub const BN_CLICKED: u32 = 0;
pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const TB_THUMBPOSITION: u32 = 4;

// Win32 control style bitmasks.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_SETFONT: u32 = 0x0000_0040;
const WS_EX_TOPMOST: u32 = 0x0000_0008;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const TBS_HORZ: u32 = 0x0000_0000;
const TBS_BOTH: u32 = 0x0000_0008;
const LVS_REPORT: u32 = 0x0000_0001;
const LVS_SINGLESEL: u32 = 0x0000_0004;

const STYLE_FLYOUT: u32 = WS_POPUP | WS_VISIBLE | DS_SETFONT;
const STYLE_FLYOUT_EX: u32 = WS_EX_TOPMOST | WS_EX_TOOLWINDOW;
const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_TOGGLE: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_TRACKBAR: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_HORZ | TBS_BOTH;
const STYLE_LISTVIEW: u32 =
    WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LVS_REPORT | LVS_SINGLESEL;
const STYLE_MONTHCAL: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP;

// Win32 menu item flags.
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Win32 accelerator flags.
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes used in accelerators.
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_F5: u16 = 0x74;

// ---------------------------------------------------------------------------
// Dialog resource IDs (6 authentic flyout/sub-page templates)
// ---------------------------------------------------------------------------

pub const IDD_QUICK_SETTINGS_MAIN: u32 = 2001;
pub const IDD_QS_WIFI_SUBPAGE: u32 = 2010;
pub const IDD_QS_BLUETOOTH_SUBPAGE: u32 = 2011;
pub const IDD_QS_AUDIO_SUBPAGE: u32 = 2012;
pub const IDD_NOTIFICATION_CENTER: u32 = 2020;
pub const IDD_CALENDAR_FLYOUT: u32 = 2021;

// Quick Settings main dialog (IDD_QUICK_SETTINGS_MAIN = 2001) control IDs.
pub const IDC_QS_TILE_WIFI: u32 = 2100;
pub const IDC_QS_CHEVRON_WIFI: u32 = 2101;
pub const IDC_QS_TILE_BLUETOOTH: u32 = 2102;
pub const IDC_QS_CHEVRON_BLUETOOTH: u32 = 2103;
pub const IDC_QS_TILE_AIRPLANE: u32 = 2104;
pub const IDC_QS_TILE_ENERGY_SAVER: u32 = 2105;
pub const IDC_QS_TILE_NIGHT_LIGHT: u32 = 2106;
pub const IDC_QS_TILE_ACCESSIBILITY: u32 = 2107;
pub const IDC_QS_TILE_CAST: u32 = 2108;
pub const IDC_QS_TILE_HOTSPOT: u32 = 2109;
pub const IDC_QS_TILE_NEARBY: u32 = 2110;

pub const IDC_QS_BRIGHTNESS_ICON: u32 = 2120;
pub const IDC_QS_BRIGHTNESS_SLIDER: u32 = 2121;
pub const IDC_QS_BRIGHTNESS_VALUE: u32 = 2122;
pub const IDC_QS_VOLUME_MUTE: u32 = 2123;
pub const IDC_QS_VOLUME_SLIDER: u32 = 2124;
pub const IDC_QS_VOLUME_VALUE: u32 = 2125;
pub const IDC_QS_VOLUME_OUTPUT: u32 = 2126;

pub const IDC_QS_MEDIA_TITLE: u32 = 2130;
pub const IDC_QS_MEDIA_PREV: u32 = 2131;
pub const IDC_QS_MEDIA_PLAY_PAUSE: u32 = 2132;
pub const IDC_QS_MEDIA_NEXT: u32 = 2133;

pub const IDC_QS_BATTERY_STATUS: u32 = 2140;
pub const IDC_QS_BTN_EDIT_TILES: u32 = 2141;
pub const IDC_QS_BTN_ALL_SETTINGS: u32 = 2142;

// Wi-Fi sub-page (IDD_QS_WIFI_SUBPAGE = 2010) control IDs.
pub const IDC_WIFI_BACK: u32 = 2200;
pub const IDC_WIFI_TITLE: u32 = 2201;
pub const IDC_WIFI_MASTER_TOGGLE: u32 = 2202;
pub const IDC_WIFI_NETWORK_LIST: u32 = 2203;
pub const IDC_WIFI_BTN_CONNECT: u32 = 2204;
pub const IDC_WIFI_BTN_REFRESH: u32 = 2205;
pub const IDC_WIFI_BTN_MORE: u32 = 2206;

// Bluetooth sub-page (IDD_QS_BLUETOOTH_SUBPAGE = 2011) control IDs.
pub const IDC_BT_BACK: u32 = 2220;
pub const IDC_BT_TITLE: u32 = 2221;
pub const IDC_BT_MASTER_TOGGLE: u32 = 2222;
pub const IDC_BT_DEVICE_LIST: u32 = 2223;
pub const IDC_BT_BTN_CONNECT: u32 = 2224;
pub const IDC_BT_BTN_SCAN: u32 = 2225;
pub const IDC_BT_BTN_MORE: u32 = 2226;

// Audio output sub-page (IDD_QS_AUDIO_SUBPAGE = 2012) control IDs.
pub const IDC_AUDIO_BACK: u32 = 2240;
pub const IDC_AUDIO_TITLE: u32 = 2241;
pub const IDC_AUDIO_DEVICE_LIST: u32 = 2242;
pub const IDC_AUDIO_SPATIAL_CHECK: u32 = 2243;
pub const IDC_AUDIO_BTN_MIXER: u32 = 2244;

// Notification Center (IDD_NOTIFICATION_CENTER = 2020) control IDs.
pub const IDC_NOTIF_HEADER: u32 = 2300;
pub const IDC_NOTIF_DND_BTN: u32 = 2301;
pub const IDC_NOTIF_CLEAR_ALL: u32 = 2302;
pub const IDC_NOTIF_LIST: u32 = 2303;
pub const IDC_NOTIF_DISMISS_SEL: u32 = 2304;
pub const IDC_NOTIF_SETTINGS_BTN: u32 = 2305;
pub const IDC_FOCUS_DURATION_DEC: u32 = 2306;
pub const IDC_FOCUS_DURATION_LABEL: u32 = 2307;
pub const IDC_FOCUS_DURATION_INC: u32 = 2308;
pub const IDC_FOCUS_START_BTN: u32 = 2309;

// Calendar flyout (IDD_CALENDAR_FLYOUT = 2021) control IDs.
pub const IDC_CAL_FULL_DATE: u32 = 2400;
pub const IDC_CAL_COLLAPSE_BTN: u32 = 2401;
pub const IDC_CAL_MONTH_YEAR: u32 = 2402;
pub const IDC_CAL_PREV_MONTH: u32 = 2403;
pub const IDC_CAL_NEXT_MONTH: u32 = 2404;
pub const IDC_CAL_TODAY_BTN: u32 = 2405;
pub const IDC_CAL_GRID_AREA: u32 = 2406;
pub const IDC_CAL_SELECTED_INFO: u32 = 2407;

// Menu command IDs.
pub const IDM_TILE_GO_SETTINGS: u32 = 42001;
pub const IDM_TILE_UNPIN: u32 = 42002;
pub const IDM_TILE_MOVE_LEFT: u32 = 42003;
pub const IDM_TILE_MOVE_RIGHT: u32 = 42004;
pub const IDM_TILE_EDIT_MODE: u32 = 42005;

pub const IDM_NOTIF_DISMISS: u32 = 42010;
pub const IDM_NOTIF_MUTE_APP: u32 = 42011;
pub const IDM_NOTIF_SETTINGS: u32 = 42012;
pub const IDM_NOTIF_CLEAR_ALL: u32 = 42013;

pub const IDM_VOL_MIXER: u32 = 42020;
pub const IDM_VOL_SETTINGS: u32 = 42021;
pub const IDM_SPATIAL_OFF: u32 = 42022;
pub const IDM_SPATIAL_SONIC: u32 = 42023;
pub const IDM_VOL_TOGGLE_MUTE: u32 = 42024;

pub const IDM_CAL_TODAY: u32 = 42030;
pub const IDM_CAL_DATE_SETTINGS: u32 = 42031;
pub const IDM_CAL_TOGGLE_COLLAPSE: u32 = 42032;
pub const IDM_CAL_START_FOCUS: u32 = 42033;

// Accelerator command IDs.
pub const IDM_ACCEL_QUICK_SETTINGS: u16 = 43001;
pub const IDM_ACCEL_NOTIF_CENTER: u16 = 43002;
pub const IDM_ACCEL_ESCAPE: u16 = 43003;
pub const IDM_ACCEL_VOL_UP: u16 = 43004;
pub const IDM_ACCEL_VOL_DOWN: u16 = 43005;
pub const IDM_ACCEL_BRIGHT_UP: u16 = 43006;
pub const IDM_ACCEL_BRIGHT_DOWN: u16 = 43007;
pub const IDM_ACCEL_TOGGLE_MUTE: u16 = 43008;
pub const IDM_ACCEL_TOGGLE_DND: u16 = 43009;
pub const IDM_ACCEL_CAL_PREV: u16 = 43010;
pub const IDM_ACCEL_CAL_NEXT: u16 = 43011;
pub const IDM_ACCEL_REFRESH: u16 = 43012;

// ---------------------------------------------------------------------------
// Authentic PE RT_DIALOG specifications (6 dialogs, 62 controls)
// ---------------------------------------------------------------------------

pub const DLG_QUICK_SETTINGS_MAIN_CONTROLS: &[RecompControlSpec] = &[
    // Row 0 quick action tiles (Wi-Fi split, Bluetooth split, Airplane mode).
    RecompControlSpec {
        id: IDC_QS_TILE_WIFI,
        class_name: "BUTTON",
        text: "Wi-Fi",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 44,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_QS_CHEVRON_WIFI,
        class_name: "BUTTON",
        text: ">",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 54,
        y: 10,
        cx: 14,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_QS_TILE_BLUETOOTH,
        class_name: "BUTTON",
        text: "Bluetooth",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 74,
        y: 10,
        cx: 44,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_QS_CHEVRON_BLUETOOTH,
        class_name: "BUTTON",
        text: ">",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 118,
        y: 10,
        cx: 14,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_QS_TILE_AIRPLANE,
        class_name: "BUTTON",
        text: "Airplane mode",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 138,
        y: 10,
        cx: 58,
        cy: 26,
    },
    // Row 1 quick action tiles (Energy saver, Night light, Accessibility).
    RecompControlSpec {
        id: IDC_QS_TILE_ENERGY_SAVER,
        class_name: "BUTTON",
        text: "Energy saver",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 58,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_QS_TILE_NIGHT_LIGHT,
        class_name: "BUTTON",
        text: "Night light",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 74,
        y: 44,
        cx: 58,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_QS_TILE_ACCESSIBILITY,
        class_name: "BUTTON",
        text: "Accessibility",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 138,
        y: 44,
        cx: 58,
        cy: 26,
    },
    // Row 2 quick action tiles (Cast, Mobile hotspot, Nearby sharing).
    RecompControlSpec {
        id: IDC_QS_TILE_CAST,
        class_name: "BUTTON",
        text: "Cast",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 10,
        y: 78,
        cx: 58,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_QS_TILE_HOTSPOT,
        class_name: "BUTTON",
        text: "Mobile hotspot",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 74,
        y: 78,
        cx: 58,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_QS_TILE_NEARBY,
        class_name: "BUTTON",
        text: "Nearby sharing",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 138,
        y: 78,
        cx: 58,
        cy: 26,
    },
    // Brightness slider row.
    RecompControlSpec {
        id: IDC_QS_BRIGHTNESS_ICON,
        class_name: "STATIC",
        text: "Bright",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 114,
        cx: 22,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_QS_BRIGHTNESS_SLIDER,
        class_name: "msctls_trackbar32",
        text: "Brightness",
        style: STYLE_TRACKBAR,
        ex_style: 0,
        x: 34,
        y: 112,
        cx: 132,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_QS_BRIGHTNESS_VALUE,
        class_name: "STATIC",
        text: "75%",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 170,
        y: 114,
        cx: 26,
        cy: 12,
    },
    // Volume slider row.
    RecompControlSpec {
        id: IDC_QS_VOLUME_MUTE,
        class_name: "BUTTON",
        text: "Vol",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 134,
        cx: 22,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_QS_VOLUME_SLIDER,
        class_name: "msctls_trackbar32",
        text: "Volume",
        style: STYLE_TRACKBAR,
        ex_style: 0,
        x: 34,
        y: 134,
        cx: 116,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_QS_VOLUME_VALUE,
        class_name: "STATIC",
        text: "64%",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 152,
        y: 136,
        cx: 22,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_QS_VOLUME_OUTPUT,
        class_name: "BUTTON",
        text: ">",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 178,
        y: 134,
        cx: 18,
        cy: 16,
    },
    // Media transport strip.
    RecompControlSpec {
        id: IDC_QS_MEDIA_TITLE,
        class_name: "STATIC",
        text: "No media playing",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 160,
        cx: 116,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_QS_MEDIA_PREV,
        class_name: "BUTTON",
        text: "<<",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 130,
        y: 158,
        cx: 20,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_QS_MEDIA_PLAY_PAUSE,
        class_name: "BUTTON",
        text: ">",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 152,
        y: 158,
        cx: 20,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_QS_MEDIA_NEXT,
        class_name: "BUTTON",
        text: ">>",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 174,
        y: 158,
        cx: 20,
        cy: 16,
    },
    // Footer bar (battery, edit tiles, all settings).
    RecompControlSpec {
        id: IDC_QS_BATTERY_STATUS,
        class_name: "STATIC",
        text: "86% - 4 hr 12 min",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 184,
        cx: 104,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_QS_BTN_EDIT_TILES,
        class_name: "BUTTON",
        text: "Edit",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 120,
        y: 182,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_QS_BTN_ALL_SETTINGS,
        class_name: "BUTTON",
        text: "Settings",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 158,
        y: 182,
        cx: 38,
        cy: 16,
    },
];

pub const DLG_QUICK_SETTINGS_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_QUICK_SETTINGS_MAIN,
    title: "Quick Settings",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_FLYOUT,
    ex_style: STYLE_FLYOUT_EX,
    x: 0,
    y: 0,
    cx: 206,
    cy: 206,
    controls: DLG_QUICK_SETTINGS_MAIN_CONTROLS,
};

pub const DLG_QS_WIFI_SUBPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_WIFI_BACK,
        class_name: "BUTTON",
        text: "< Back",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_WIFI_TITLE,
        class_name: "STATIC",
        text: "Wi-Fi",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 48,
        y: 10,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WIFI_MASTER_TOGGLE,
        class_name: "BUTTON",
        text: "On",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 158,
        y: 8,
        cx: 38,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_WIFI_NETWORK_LIST,
        class_name: "SysListView32",
        text: "Available networks",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 8,
        y: 30,
        cx: 190,
        cy: 142,
    },
    RecompControlSpec {
        id: IDC_WIFI_BTN_CONNECT,
        class_name: "BUTTON",
        text: "Connect",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 8,
        y: 180,
        cx: 54,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_WIFI_BTN_REFRESH,
        class_name: "BUTTON",
        text: "Refresh",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 68,
        y: 180,
        cx: 48,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_WIFI_BTN_MORE,
        class_name: "BUTTON",
        text: "More Wi-Fi settings",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 122,
        y: 180,
        cx: 76,
        cy: 18,
    },
];

pub const DLG_QS_WIFI_SUBPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_QS_WIFI_SUBPAGE,
    title: "Wi-Fi",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_FLYOUT,
    ex_style: STYLE_FLYOUT_EX,
    x: 0,
    y: 0,
    cx: 206,
    cy: 206,
    controls: DLG_QS_WIFI_SUBPAGE_CONTROLS,
};

pub const DLG_QS_BLUETOOTH_SUBPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_BT_BACK,
        class_name: "BUTTON",
        text: "< Back",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BT_TITLE,
        class_name: "STATIC",
        text: "Bluetooth",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 48,
        y: 10,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BT_MASTER_TOGGLE,
        class_name: "BUTTON",
        text: "On",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 158,
        y: 8,
        cx: 38,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BT_DEVICE_LIST,
        class_name: "SysListView32",
        text: "Paired devices",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 8,
        y: 30,
        cx: 190,
        cy: 142,
    },
    RecompControlSpec {
        id: IDC_BT_BTN_CONNECT,
        class_name: "BUTTON",
        text: "Connect",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 8,
        y: 180,
        cx: 54,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_BT_BTN_SCAN,
        class_name: "BUTTON",
        text: "Scan",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 68,
        y: 180,
        cx: 42,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_BT_BTN_MORE,
        class_name: "BUTTON",
        text: "More Bluetooth settings",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 114,
        y: 180,
        cx: 84,
        cy: 18,
    },
];

pub const DLG_QS_BLUETOOTH_SUBPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_QS_BLUETOOTH_SUBPAGE,
    title: "Bluetooth",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_FLYOUT,
    ex_style: STYLE_FLYOUT_EX,
    x: 0,
    y: 0,
    cx: 206,
    cy: 206,
    controls: DLG_QS_BLUETOOTH_SUBPAGE_CONTROLS,
};

pub const DLG_QS_AUDIO_SUBPAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_AUDIO_BACK,
        class_name: "BUTTON",
        text: "< Back",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_AUDIO_TITLE,
        class_name: "STATIC",
        text: "Select sound output",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 48,
        y: 10,
        cx: 146,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AUDIO_DEVICE_LIST,
        class_name: "SysListView32",
        text: "Output devices",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 8,
        y: 30,
        cx: 190,
        cy: 118,
    },
    RecompControlSpec {
        id: IDC_AUDIO_SPATIAL_CHECK,
        class_name: "BUTTON",
        text: "Windows Sonic for Headphones",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 8,
        y: 156,
        cx: 184,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AUDIO_BTN_MIXER,
        class_name: "BUTTON",
        text: "Volume mixer",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 8,
        y: 178,
        cx: 80,
        cy: 18,
    },
];

pub const DLG_QS_AUDIO_SUBPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_QS_AUDIO_SUBPAGE,
    title: "Select sound output",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_FLYOUT,
    ex_style: STYLE_FLYOUT_EX,
    x: 0,
    y: 0,
    cx: 206,
    cy: 206,
    controls: DLG_QS_AUDIO_SUBPAGE_CONTROLS,
};

pub const DLG_NOTIFICATION_CENTER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NOTIF_HEADER,
        class_name: "STATIC",
        text: "Notifications",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 74,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NOTIF_DND_BTN,
        class_name: "BUTTON",
        text: "Do not disturb",
        style: STYLE_TOGGLE,
        ex_style: 0,
        x: 90,
        y: 8,
        cx: 58,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NOTIF_CLEAR_ALL,
        class_name: "BUTTON",
        text: "Clear all",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 152,
        y: 8,
        cx: 44,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NOTIF_LIST,
        class_name: "SysListView32",
        text: "Notification feed",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 10,
        y: 30,
        cx: 186,
        cy: 108,
    },
    RecompControlSpec {
        id: IDC_NOTIF_DISMISS_SEL,
        class_name: "BUTTON",
        text: "Dismiss",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 144,
        cx: 54,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NOTIF_SETTINGS_BTN,
        class_name: "BUTTON",
        text: "Notification settings",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 112,
        y: 144,
        cx: 84,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_FOCUS_DURATION_DEC,
        class_name: "BUTTON",
        text: "-",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 168,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_FOCUS_DURATION_LABEL,
        class_name: "STATIC",
        text: "30 mins",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 32,
        y: 170,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FOCUS_DURATION_INC,
        class_name: "BUTTON",
        text: "+",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 80,
        y: 168,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_FOCUS_START_BTN,
        class_name: "BUTTON",
        text: "Focus",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 136,
        y: 168,
        cx: 60,
        cy: 16,
    },
];

pub const DLG_NOTIFICATION_CENTER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NOTIFICATION_CENTER,
    title: "Notification Center",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_FLYOUT,
    ex_style: STYLE_FLYOUT_EX,
    x: 0,
    y: 0,
    cx: 206,
    cy: 194,
    controls: DLG_NOTIFICATION_CENTER_CONTROLS,
};

pub const DLG_CALENDAR_FLYOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CAL_FULL_DATE,
        class_name: "STATIC",
        text: "Monday, December 14",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CAL_COLLAPSE_BTN,
        class_name: "BUTTON",
        text: "v",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 176,
        y: 8,
        cx: 20,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CAL_MONTH_YEAR,
        class_name: "STATIC",
        text: "December 2026",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 30,
        cx: 100,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CAL_TODAY_BTN,
        class_name: "BUTTON",
        text: "Today",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 114,
        y: 28,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CAL_PREV_MONTH,
        class_name: "BUTTON",
        text: "^",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 154,
        y: 28,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CAL_NEXT_MONTH,
        class_name: "BUTTON",
        text: "v",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 176,
        y: 28,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CAL_GRID_AREA,
        class_name: "SysMonthCal32",
        text: "Calendar Grid",
        style: STYLE_MONTHCAL,
        ex_style: 0,
        x: 10,
        y: 50,
        cx: 186,
        cy: 114,
    },
    RecompControlSpec {
        id: IDC_CAL_SELECTED_INFO,
        class_name: "STATIC",
        text: "Selected: 2026-12-14",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 168,
        cx: 186,
        cy: 14,
    },
];

pub const DLG_CALENDAR_FLYOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CALENDAR_FLYOUT,
    title: "Calendar",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_FLYOUT,
    ex_style: STYLE_FLYOUT_EX,
    x: 0,
    y: 0,
    cx: 206,
    cy: 190,
    controls: DLG_CALENDAR_FLYOUT_CONTROLS,
};

pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DLG_QUICK_SETTINGS_MAIN,
    &DLG_QS_WIFI_SUBPAGE,
    &DLG_QS_BLUETOOTH_SUBPAGE,
    &DLG_QS_AUDIO_SUBPAGE,
    &DLG_NOTIFICATION_CENTER,
    &DLG_CALENDAR_FLYOUT,
];

// ---------------------------------------------------------------------------
// Authentic PE RT_MENU specifications (4 context menus)
// ---------------------------------------------------------------------------

pub const MENU_TILE_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TILE_GO_SETTINGS,
        flags: MF_STRING,
        text: "Go to Settings",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TILE_UNPIN,
        flags: MF_STRING,
        text: "Unpin quick setting",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TILE_MOVE_LEFT,
        flags: MF_STRING,
        text: "Move tile left",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TILE_MOVE_RIGHT,
        flags: MF_STRING,
        text: "Move tile right",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TILE_EDIT_MODE,
        flags: MF_STRING,
        text: "Edit quick settings",
        children: &[],
    },
];

pub const MENU_NOTIFICATION_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NOTIF_DISMISS,
        flags: MF_STRING,
        text: "Dismiss notification",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NOTIF_MUTE_APP,
        flags: MF_STRING,
        text: "Turn off all notifications for this app",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NOTIF_SETTINGS,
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
        id: IDM_NOTIF_CLEAR_ALL,
        flags: MF_STRING,
        text: "Clear all notifications",
        children: &[],
    },
];

pub const MENU_SPATIAL_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SPATIAL_OFF,
        flags: MF_STRING,
        text: "Off",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SPATIAL_SONIC,
        flags: MF_STRING,
        text: "Windows Sonic for Headphones",
        children: &[],
    },
];

pub const MENU_VOLUME_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VOL_MIXER,
        flags: MF_STRING,
        text: "Open volume mixer",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VOL_SETTINGS,
        flags: MF_STRING,
        text: "Sound settings",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Spatial sound",
        children: MENU_SPATIAL_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VOL_TOGGLE_MUTE,
        flags: MF_STRING,
        text: "Mute / Unmute",
        children: &[],
    },
];

pub const MENU_CALENDAR_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CAL_TODAY,
        flags: MF_STRING,
        text: "Jump to today",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CAL_DATE_SETTINGS,
        flags: MF_STRING,
        text: "Adjust date and time",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CAL_TOGGLE_COLLAPSE,
        flags: MF_STRING,
        text: "Collapse / Expand calendar",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CAL_START_FOCUS,
        flags: MF_STRING,
        text: "Start focus session",
        children: &[],
    },
];

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("TileContext", MENU_TILE_CONTEXT),
    ("NotificationContext", MENU_NOTIFICATION_CONTEXT),
    ("VolumeContext", MENU_VOLUME_CONTEXT),
    ("CalendarContext", MENU_CALENDAR_CONTEXT),
];

// ---------------------------------------------------------------------------
// Authentic PE RT_ACCELERATOR table (12 shortcuts)
// ---------------------------------------------------------------------------

pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: b'A' as u16,
        cmd: IDM_ACCEL_QUICK_SETTINGS,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: b'N' as u16,
        cmd: IDM_ACCEL_NOTIF_CENTER,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDM_ACCEL_ESCAPE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_UP,
        cmd: IDM_ACCEL_VOL_UP,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_DOWN,
        cmd: IDM_ACCEL_VOL_DOWN,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: VK_UP,
        cmd: IDM_ACCEL_BRIGHT_UP,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: VK_DOWN,
        cmd: IDM_ACCEL_BRIGHT_DOWN,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'M' as u16,
        cmd: IDM_ACCEL_TOGGLE_MUTE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'D' as u16,
        cmd: IDM_ACCEL_TOGGLE_DND,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_LEFT,
        cmd: IDM_ACCEL_CAL_PREV,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_RIGHT,
        cmd: IDM_ACCEL_CAL_NEXT,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_ACCEL_REFRESH,
    },
];

// ---------------------------------------------------------------------------
// Authentic PE RT_STRING localized resource table
// ---------------------------------------------------------------------------

pub const RT_STRING_TABLE: &[(u32, &str)] = &[
    (100, "Quick Settings"),
    (101, "Notification Center"),
    (102, "No new notifications"),
    (103, "Do not disturb is on"),
    (104, "Focus session active"),
    (105, "Airplane mode is on"),
    (106, "Night light warm tint active"),
    (107, "Energy saver enabled"),
    (108, "Select sound output"),
    (109, "Manage Wi-Fi connections"),
    (110, "Manage Bluetooth devices"),
    (111, "Edit quick settings"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    RT_STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, s)| *s)
}

// ---------------------------------------------------------------------------
// Domain models: tiles, networks, bluetooth, audio, notifications, calendar
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ShellFlyoutSurface {
    QuickSettings,
    NotificationCenter,
    DualDocked,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum QuickSettingsSubPage {
    Main,
    Wifi,
    Bluetooth,
    AudioOutput,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum QuickTileKind {
    Wifi,
    Bluetooth,
    AirplaneMode,
    EnergySaver,
    NightLight,
    Accessibility,
    Cast,
    MobileHotspot,
    NearbySharing,
}

impl QuickTileKind {
    pub const DEFAULT_ORDER: [QuickTileKind; 6] = [
        Self::Wifi,
        Self::Bluetooth,
        Self::AirplaneMode,
        Self::EnergySaver,
        Self::NightLight,
        Self::Accessibility,
    ];

    pub const ALL: [QuickTileKind; 9] = [
        Self::Wifi,
        Self::Bluetooth,
        Self::AirplaneMode,
        Self::EnergySaver,
        Self::NightLight,
        Self::Accessibility,
        Self::Cast,
        Self::MobileHotspot,
        Self::NearbySharing,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Wifi => "Wi-Fi",
            Self::Bluetooth => "Bluetooth",
            Self::AirplaneMode => "Airplane mode",
            Self::EnergySaver => "Energy saver",
            Self::NightLight => "Night light",
            Self::Accessibility => "Accessibility",
            Self::Cast => "Cast",
            Self::MobileHotspot => "Mobile hotspot",
            Self::NearbySharing => "Nearby sharing",
        }
    }

    pub const fn has_subpage(self) -> bool {
        matches!(self, Self::Wifi | Self::Bluetooth)
    }

    pub const fn settings_uri(self) -> &'static str {
        match self {
            Self::Wifi => "ms-settings:network-wifi",
            Self::Bluetooth => "ms-settings:bluetooth",
            Self::AirplaneMode => "ms-settings:network-airplanemode",
            Self::EnergySaver => "ms-settings:powersleep",
            Self::NightLight => "ms-settings:nightlight",
            Self::Accessibility => "ms-settings:easeofaccess",
            Self::Cast => "ms-settings:project",
            Self::MobileHotspot => "ms-settings:network-mobilehotspot",
            Self::NearbySharing => "ms-settings:crossdevice",
        }
    }

    pub const fn control_id(self) -> u32 {
        match self {
            Self::Wifi => IDC_QS_TILE_WIFI,
            Self::Bluetooth => IDC_QS_TILE_BLUETOOTH,
            Self::AirplaneMode => IDC_QS_TILE_AIRPLANE,
            Self::EnergySaver => IDC_QS_TILE_ENERGY_SAVER,
            Self::NightLight => IDC_QS_TILE_NIGHT_LIGHT,
            Self::Accessibility => IDC_QS_TILE_ACCESSIBILITY,
            Self::Cast => IDC_QS_TILE_CAST,
            Self::MobileHotspot => IDC_QS_TILE_HOTSPOT,
            Self::NearbySharing => IDC_QS_TILE_NEARBY,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WifiNetwork {
    pub ssid: String,
    pub signal_bars: u8,
    pub secured: bool,
    pub connected: bool,
    pub band: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BluetoothDevice {
    pub name: String,
    pub category: &'static str,
    pub battery_pct: Option<u8>,
    pub connected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AudioOutputDevice {
    pub id: u32,
    pub name: String,
    pub kind: &'static str,
    pub active: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpatialAudioMode {
    Off,
    WindowsSonic,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaSession {
    pub title: String,
    pub artist: String,
    pub playing: bool,
    pub track_index: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotificationPriority {
    Normal,
    High,
    Urgent,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotificationItem {
    pub id: u32,
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub timestamp: String,
    pub priority: NotificationPriority,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CalendarDate {
    pub year: i32,
    pub month: u8,
    pub day: u8,
}

impl CalendarDate {
    pub const fn new(year: i32, month: u8, day: u8) -> Self {
        Self { year, month, day }
    }
}

/// Pure Gregorian leap-year check.
pub const fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

/// Days in a Gregorian month (1..=12).
pub const fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Day of week for a Gregorian date using Sakamoto's algorithm (0 = Sunday .. 6 = Saturday).
pub const fn weekday_of_date(year: i32, month: u8, day: u8) -> u8 {
    const OFFSETS: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let m = if month < 1 {
        1
    } else if month > 12 {
        12
    } else {
        month
    };
    let y = if m < 3 { year - 1 } else { year };
    let w = (y + y / 4 - y / 100 + y / 400 + OFFSETS[(m - 1) as usize] + day as i32).rem_euclid(7);
    w as u8
}

pub const fn month_name(month: u8) -> &'static str {
    match month {
        1 => "January",
        2 => "February",
        3 => "March",
        4 => "April",
        5 => "May",
        6 => "June",
        7 => "July",
        8 => "August",
        9 => "September",
        10 => "October",
        11 => "November",
        12 => "December",
        _ => "Unknown",
    }
}

pub const fn weekday_name(weekday: u8) -> &'static str {
    match weekday % 7 {
        0 => "Sunday",
        1 => "Monday",
        2 => "Tuesday",
        3 => "Wednesday",
        4 => "Thursday",
        5 => "Friday",
        _ => "Saturday",
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CalendarCell {
    pub date: CalendarDate,
    pub in_current_month: bool,
    pub is_today: bool,
    pub is_selected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CalendarState {
    pub today: CalendarDate,
    pub view_year: i32,
    pub view_month: u8,
    pub selected: CalendarDate,
    pub collapsed: bool,
}

impl CalendarState {
    pub fn new(today: CalendarDate) -> Self {
        Self {
            today,
            view_year: today.year,
            view_month: today.month,
            selected: today,
            collapsed: false,
        }
    }

    pub fn prev_month(&mut self) {
        if self.view_month <= 1 {
            self.view_month = 12;
            self.view_year -= 1;
        } else {
            self.view_month -= 1;
        }
    }

    pub fn next_month(&mut self) {
        if self.view_month >= 12 {
            self.view_month = 1;
            self.view_year += 1;
        } else {
            self.view_month += 1;
        }
    }

    pub fn jump_today(&mut self) {
        self.view_year = self.today.year;
        self.view_month = self.today.month;
        self.selected = self.today;
    }

    pub fn select_date(&mut self, date: CalendarDate) {
        let clamped_month = date.month.clamp(1, 12);
        let max_day = days_in_month(date.year, clamped_month);
        let clamped_day = date.day.clamp(1, max_day);
        self.selected = CalendarDate::new(date.year, clamped_month, clamped_day);
        self.view_year = self.selected.year;
        self.view_month = self.selected.month;
    }

    pub fn header_full_date(&self) -> String {
        let wd = weekday_name(weekday_of_date(
            self.today.year,
            self.today.month,
            self.today.day,
        ));
        format!("{}, {} {}", wd, month_name(self.today.month), self.today.day)
    }

    pub fn month_year_label(&self) -> String {
        format!("{} {}", month_name(self.view_month), self.view_year)
    }

    /// Generates the exact 6x7 (42-cell) Windows 11 calendar grid starting on Sunday.
    pub fn build_grid(&self) -> [CalendarCell; 42] {
        let first_wd = weekday_of_date(self.view_year, self.view_month, 1) as usize;
        let cur_days = days_in_month(self.view_year, self.view_month);
        let (prev_year, prev_month) = if self.view_month <= 1 {
            (self.view_year - 1, 12)
        } else {
            (self.view_year, self.view_month - 1)
        };
        let prev_days = days_in_month(prev_year, prev_month);
        let (next_year, next_month) = if self.view_month >= 12 {
            (self.view_year + 1, 1)
        } else {
            (self.view_year, self.view_month + 1)
        };

        let mut cells = [CalendarCell {
            date: self.today,
            in_current_month: false,
            is_today: false,
            is_selected: false,
        }; 42];

        for (idx, cell) in cells.iter_mut().enumerate() {
            let (date, in_month) = if idx < first_wd {
                let d = prev_days - (first_wd - 1 - idx) as u8;
                (CalendarDate::new(prev_year, prev_month, d), false)
            } else {
                let day_off = idx - first_wd + 1;
                if day_off <= cur_days as usize {
                    (CalendarDate::new(self.view_year, self.view_month, day_off as u8), true)
                } else {
                    let d = (day_off - cur_days as usize) as u8;
                    (CalendarDate::new(next_year, next_month, d), false)
                }
            };
            *cell = CalendarCell {
                date,
                in_current_month: in_month,
                is_today: date == self.today,
                is_selected: date == self.selected,
            };
        }
        cells
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FocusSession {
    pub duration_mins: u16,
    pub active: bool,
    pub remaining_secs: u32,
}

impl FocusSession {
    pub fn new() -> Self {
        Self {
            duration_mins: 30,
            active: false,
            remaining_secs: 30 * 60,
        }
    }

    pub fn adjust_minutes(&mut self, delta: i16) {
        if self.active {
            return;
        }
        let next = (self.duration_mins as i16 + delta).clamp(15, 240) as u16;
        self.duration_mins = next;
        self.remaining_secs = (next as u32) * 60;
    }

    pub fn start(&mut self) {
        self.active = true;
        self.remaining_secs = (self.duration_mins as u32) * 60;
    }

    pub fn stop(&mut self) {
        self.active = false;
        self.remaining_secs = (self.duration_mins as u32) * 60;
    }

    /// Advances active focus timer by `elapsed_secs`. Returns `true` when session completes.
    pub fn tick(&mut self, elapsed_secs: u32) -> bool {
        if !self.active {
            return false;
        }
        if elapsed_secs >= self.remaining_secs {
            self.active = false;
            self.remaining_secs = 0;
            true
        } else {
            self.remaining_secs -= elapsed_secs;
            false
        }
    }

    pub fn status_label(&self) -> String {
        if self.active {
            let mins = self.remaining_secs / 60;
            let secs = self.remaining_secs % 60;
            format!("{:02}:{:02} left", mins, secs)
        } else {
            format!("{} mins", self.duration_mins)
        }
    }
}

impl Default for FocusSession {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Shared layout geometry and hit-testing targets
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitTarget {
    TileToggle(QuickTileKind),
    TileChevron(QuickTileKind),
    BrightnessTrack,
    VolumeMute,
    VolumeTrack,
    VolumeOutputChevron,
    MediaPrev,
    MediaPlayPause,
    MediaNext,
    FooterEditTiles,
    FooterAllSettings,
    SubPageBack,
    SubPageMasterToggle,
    SubPageListRow(usize),
    SubPagePrimaryBtn,
    SubPageSecondaryBtn,
    SubPageMoreSettings,
    NotifDndToggle,
    NotifClearAll,
    NotifCard(u32),
    NotifDismissBtn(u32),
    FocusDec,
    FocusInc,
    FocusStartStop,
    CalCollapseToggle,
    CalPrevMonth,
    CalNextMonth,
    CalToday,
    CalDayCell(CalendarDate),
}

#[derive(Clone, Debug)]
pub struct QuickSettingsLayout {
    pub panel: PxRect,
    pub tiles: Vec<(QuickTileKind, PxRect, Option<PxRect>)>,
    pub brightness_icon: PxRect,
    pub brightness_track: PxRect,
    pub brightness_label: PxRect,
    pub volume_mute: PxRect,
    pub volume_track: PxRect,
    pub volume_label: PxRect,
    pub volume_output: PxRect,
    pub media_strip: PxRect,
    pub media_prev: PxRect,
    pub media_play: PxRect,
    pub media_next: PxRect,
    pub footer: PxRect,
    pub footer_edit: PxRect,
    pub footer_settings: PxRect,
    pub subpage_back: PxRect,
    pub subpage_master: PxRect,
    pub subpage_rows: Vec<PxRect>,
    pub subpage_primary_btn: PxRect,
    pub subpage_secondary_btn: PxRect,
    pub subpage_more_btn: PxRect,
}

#[derive(Clone, Debug)]
pub struct NotificationCenterLayout {
    pub notif_panel: PxRect,
    pub dnd_btn: PxRect,
    pub clear_all_btn: PxRect,
    pub notif_cards: Vec<(u32, PxRect, PxRect)>,
    pub cal_panel: PxRect,
    pub cal_collapse_btn: PxRect,
    pub cal_today_btn: PxRect,
    pub cal_prev_btn: PxRect,
    pub cal_next_btn: PxRect,
    pub cal_cells: Vec<(CalendarDate, PxRect)>,
    pub focus_bar: PxRect,
    pub focus_dec: PxRect,
    pub focus_inc: PxRect,
    pub focus_start_btn: PxRect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContextMenuKind {
    Tile(QuickTileKind),
    Notification(u32),
    Volume,
    Calendar,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveContextMenu {
    pub kind: ContextMenuKind,
    pub anchor_x: i32,
    pub anchor_y: i32,
}

// ---------------------------------------------------------------------------
// Complete Win11 ShellExperienceHost interactive state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct Win11QuickSettingsRecomp {
    pub viewport_w: u32,
    pub viewport_h: u32,
    pub surface: ShellFlyoutSurface,
    pub subpage: QuickSettingsSubPage,
    pub dark_mode: bool,
    pub flyout_open: bool,

    // Quick Settings tile toggles & ordering.
    pub pinned_tiles: Vec<QuickTileKind>,
    pub editing_tiles: bool,
    pub wifi_enabled: bool,
    pub bluetooth_enabled: bool,
    pub airplane_mode: bool,
    pre_airplane_wifi: bool,
    pre_airplane_bt: bool,
    pub energy_saver: bool,
    pub night_light: bool,
    pub night_light_kelvin: u16,
    pub accessibility_enabled: bool,
    pub cast_active: bool,
    pub hotspot_enabled: bool,
    pub nearby_sharing: bool,

    // Sliders & audio state.
    pub brightness: u8,
    pub volume: u8,
    pub muted: bool,
    pre_mute_volume: u8,
    pub spatial_audio: SpatialAudioMode,
    pub audio_devices: Vec<AudioOutputDevice>,
    pub selected_audio_row: usize,

    // Network & Bluetooth sub-pages.
    pub wifi_networks: Vec<WifiNetwork>,
    pub selected_wifi_row: usize,
    pub bt_devices: Vec<BluetoothDevice>,
    pub selected_bt_row: usize,

    // Battery & media transport.
    pub battery_pct: u8,
    pub battery_charging: bool,
    pub media: MediaSession,

    // Notification Center & Calendar & Focus.
    pub notifications: Vec<NotificationItem>,
    pub next_notification_id: u32,
    pub selected_notification_id: Option<u32>,
    pub do_not_disturb: bool,
    pub muted_apps: Vec<String>,
    pub calendar: CalendarState,
    pub focus: FocusSession,

    // Interaction state & shell navigation log.
    pub hovered: Option<HitTarget>,
    pub dragging_slider: Option<HitTarget>,
    pub active_context_menu: Option<ActiveContextMenu>,
    pub launched_uris: Vec<String>,

    // Live Win32 RecompDialogTree instances in exact DLGTEMPLATE HWND order.
    pub qs_tree: RecompDialogTree,
    pub wifi_tree: RecompDialogTree,
    pub bt_tree: RecompDialogTree,
    pub audio_tree: RecompDialogTree,
    pub notif_tree: RecompDialogTree,
    pub cal_tree: RecompDialogTree,
}

impl Default for Win11QuickSettingsRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win11QuickSettingsRecomp {
    pub fn new() -> Self {
        let base_units = DialogBaseUnits::SEGOE_UI_9;
        let mut this = Self {
            viewport_w: 384,
            viewport_h: 520,
            surface: ShellFlyoutSurface::QuickSettings,
            subpage: QuickSettingsSubPage::Main,
            dark_mode: true,
            flyout_open: true,

            pinned_tiles: QuickTileKind::DEFAULT_ORDER.to_vec(),
            editing_tiles: false,
            wifi_enabled: true,
            bluetooth_enabled: true,
            airplane_mode: false,
            pre_airplane_wifi: true,
            pre_airplane_bt: true,
            energy_saver: false,
            night_light: false,
            night_light_kelvin: 6500,
            accessibility_enabled: false,
            cast_active: false,
            hotspot_enabled: false,
            nearby_sharing: true,

            brightness: 75,
            volume: 64,
            muted: false,
            pre_mute_volume: 64,
            spatial_audio: SpatialAudioMode::Off,
            audio_devices: vec![
                AudioOutputDevice {
                    id: 1,
                    name: "Speakers (Realtek Audio)".to_string(),
                    kind: "Speakers",
                    active: true,
                },
                AudioOutputDevice {
                    id: 2,
                    name: "Headphones (WH-1000XM5)".to_string(),
                    kind: "Bluetooth",
                    active: false,
                },
                AudioOutputDevice {
                    id: 3,
                    name: "DELL U2723QE (HDMI Audio)".to_string(),
                    kind: "Display",
                    active: false,
                },
            ],
            selected_audio_row: 0,

            wifi_networks: vec![
                WifiNetwork {
                    ssid: "vibeNet-6E".to_string(),
                    signal_bars: 4,
                    secured: true,
                    connected: true,
                    band: "6 GHz",
                },
                WifiNetwork {
                    ssid: "Studio-5G".to_string(),
                    signal_bars: 3,
                    secured: true,
                    connected: false,
                    band: "5 GHz",
                },
                WifiNetwork {
                    ssid: "Guest-WiFi".to_string(),
                    signal_bars: 2,
                    secured: false,
                    connected: false,
                    band: "2.4 GHz",
                },
            ],
            selected_wifi_row: 0,

            bt_devices: vec![
                BluetoothDevice {
                    name: "WH-1000XM5".to_string(),
                    category: "Audio",
                    battery_pct: Some(82),
                    connected: true,
                },
                BluetoothDevice {
                    name: "MX Master 3S".to_string(),
                    category: "Mouse",
                    battery_pct: Some(65),
                    connected: true,
                },
                BluetoothDevice {
                    name: "Keychron Q1 Pro".to_string(),
                    category: "Keyboard",
                    battery_pct: Some(91),
                    connected: false,
                },
            ],
            selected_bt_row: 0,

            battery_pct: 86,
            battery_charging: false,
            media: MediaSession {
                title: "Midnight City (Synth Edit)".to_string(),
                artist: "vibeOS Audio Player".to_string(),
                playing: false,
                track_index: 0,
            },

            notifications: vec![
                NotificationItem {
                    id: 1,
                    app_name: "Windows Security".to_string(),
                    title: "Quick scan completed".to_string(),
                    body: "No threats found. 42,180 files scanned.".to_string(),
                    timestamp: "2m ago".to_string(),
                    priority: NotificationPriority::Normal,
                },
                NotificationItem {
                    id: 2,
                    app_name: "Settings".to_string(),
                    title: "Windows 11 23H2 ready".to_string(),
                    body: "Cumulative update installed cleanly.".to_string(),
                    timestamp: "18m ago".to_string(),
                    priority: NotificationPriority::High,
                },
            ],
            next_notification_id: 3,
            selected_notification_id: Some(1),
            do_not_disturb: false,
            muted_apps: Vec::new(),
            calendar: CalendarState::new(CalendarDate::new(2026, 12, 14)),
            focus: FocusSession::new(),

            hovered: None,
            dragging_slider: None,
            active_context_menu: None,
            launched_uris: Vec::new(),

            qs_tree: RecompDialogTree::from_spec(&DLG_QUICK_SETTINGS_MAIN, 0x2000, base_units),
            wifi_tree: RecompDialogTree::from_spec(&DLG_QS_WIFI_SUBPAGE, 0x2100, base_units),
            bt_tree: RecompDialogTree::from_spec(&DLG_QS_BLUETOOTH_SUBPAGE, 0x2200, base_units),
            audio_tree: RecompDialogTree::from_spec(&DLG_QS_AUDIO_SUBPAGE, 0x2300, base_units),
            notif_tree: RecompDialogTree::from_spec(&DLG_NOTIFICATION_CENTER, 0x2400, base_units),
            cal_tree: RecompDialogTree::from_spec(&DLG_CALENDAR_FLYOUT, 0x2500, base_units),
        };
        this.sync_dialog_trees();
        this
    }

    pub fn tile_is_active(&self, kind: QuickTileKind) -> bool {
        match kind {
            QuickTileKind::Wifi => self.wifi_enabled,
            QuickTileKind::Bluetooth => self.bluetooth_enabled,
            QuickTileKind::AirplaneMode => self.airplane_mode,
            QuickTileKind::EnergySaver => self.energy_saver,
            QuickTileKind::NightLight => self.night_light,
            QuickTileKind::Accessibility => self.accessibility_enabled,
            QuickTileKind::Cast => self.cast_active,
            QuickTileKind::MobileHotspot => self.hotspot_enabled,
            QuickTileKind::NearbySharing => self.nearby_sharing,
        }
    }

    pub fn tile_subtitle(&self, kind: QuickTileKind) -> String {
        match kind {
            QuickTileKind::Wifi => {
                if !self.wifi_enabled {
                    "Off".to_string()
                } else if let Some(net) = self.wifi_networks.iter().find(|n| n.connected) {
                    net.ssid.clone()
                } else {
                    "Not connected".to_string()
                }
            }
            QuickTileKind::Bluetooth => {
                if !self.bluetooth_enabled {
                    "Off".to_string()
                } else {
                    let count = self.bt_devices.iter().filter(|d| d.connected).count();
                    if count == 0 {
                        "Not connected".to_string()
                    } else if count == 1 {
                        self.bt_devices
                            .iter()
                            .find(|d| d.connected)
                            .map(|d| d.name.clone())
                            .unwrap_or_else(|| "Connected".to_string())
                    } else {
                        format!("{} connected", count)
                    }
                }
            }
            QuickTileKind::AirplaneMode => {
                if self.airplane_mode {
                    "On".to_string()
                } else {
                    "Off".to_string()
                }
            }
            QuickTileKind::EnergySaver => {
                if self.energy_saver {
                    "On".to_string()
                } else {
                    "Off".to_string()
                }
            }
            QuickTileKind::NightLight => {
                if self.night_light {
                    format!("On ({}K)", self.night_light_kelvin)
                } else {
                    "Off".to_string()
                }
            }
            QuickTileKind::Accessibility => {
                if self.accessibility_enabled {
                    "On".to_string()
                } else {
                    "Off".to_string()
                }
            }
            QuickTileKind::Cast => {
                if self.cast_active {
                    "Casting".to_string()
                } else {
                    "Not connected".to_string()
                }
            }
            QuickTileKind::MobileHotspot => {
                if self.hotspot_enabled {
                    "Sharing".to_string()
                } else {
                    "Off".to_string()
                }
            }
            QuickTileKind::NearbySharing => {
                if self.nearby_sharing {
                    "Everyone".to_string()
                } else {
                    "Off".to_string()
                }
            }
        }
    }

    pub fn toggle_tile(&mut self, kind: QuickTileKind) {
        match kind {
            QuickTileKind::Wifi => {
                self.wifi_enabled = !self.wifi_enabled;
                if self.wifi_enabled && self.airplane_mode {
                    self.airplane_mode = false;
                }
                if !self.wifi_enabled {
                    self.hotspot_enabled = false;
                }
            }
            QuickTileKind::Bluetooth => {
                self.bluetooth_enabled = !self.bluetooth_enabled;
                if self.bluetooth_enabled && self.airplane_mode {
                    self.airplane_mode = false;
                }
            }
            QuickTileKind::AirplaneMode => {
                if !self.airplane_mode {
                    self.pre_airplane_wifi = self.wifi_enabled;
                    self.pre_airplane_bt = self.bluetooth_enabled;
                    self.airplane_mode = true;
                    self.wifi_enabled = false;
                    self.bluetooth_enabled = false;
                    self.hotspot_enabled = false;
                } else {
                    self.airplane_mode = false;
                    self.wifi_enabled = self.pre_airplane_wifi;
                    self.bluetooth_enabled = self.pre_airplane_bt;
                }
            }
            QuickTileKind::EnergySaver => {
                self.energy_saver = !self.energy_saver;
                if self.energy_saver && self.brightness > 60 {
                    self.brightness = 60;
                }
            }
            QuickTileKind::NightLight => {
                self.night_light = !self.night_light;
                self.night_light_kelvin = if self.night_light { 4200 } else { 6500 };
            }
            QuickTileKind::Accessibility => {
                self.accessibility_enabled = !self.accessibility_enabled;
            }
            QuickTileKind::Cast => {
                self.cast_active = !self.cast_active;
            }
            QuickTileKind::MobileHotspot => {
                if self.wifi_enabled && !self.airplane_mode {
                    self.hotspot_enabled = !self.hotspot_enabled;
                }
            }
            QuickTileKind::NearbySharing => {
                self.nearby_sharing = !self.nearby_sharing;
            }
        }
        self.sync_dialog_trees();
    }

    pub fn set_brightness(&mut self, pct: u8) {
        self.brightness = pct.min(100);
        self.sync_dialog_trees();
    }

    pub fn step_brightness(&mut self, delta: i16) {
        let next = (self.brightness as i16 + delta).clamp(0, 100) as u8;
        self.set_brightness(next);
    }

    pub fn set_volume(&mut self, pct: u8) {
        let clamped = pct.min(100);
        self.volume = clamped;
        if clamped == 0 {
            self.muted = true;
        } else {
            self.muted = false;
            self.pre_mute_volume = clamped;
        }
        self.sync_dialog_trees();
    }

    pub fn step_volume(&mut self, delta: i16) {
        let base = if self.muted { 0 } else { self.volume };
        let next = (base as i16 + delta).clamp(0, 100) as u8;
        self.set_volume(next);
    }

    pub fn toggle_mute(&mut self) {
        if self.muted {
            self.muted = false;
            if self.volume == 0 {
                self.volume = self.pre_mute_volume.max(20);
            }
        } else {
            if self.volume > 0 {
                self.pre_mute_volume = self.volume;
            }
            self.muted = true;
        }
        self.sync_dialog_trees();
    }

    pub fn effective_volume(&self) -> u8 {
        if self.muted {
            0
        } else {
            self.volume
        }
    }

    pub fn connect_wifi_row(&mut self, row: usize) -> bool {
        if row >= self.wifi_networks.len() {
            return false;
        }
        self.wifi_enabled = true;
        self.airplane_mode = false;
        self.selected_wifi_row = row;
        for (idx, net) in self.wifi_networks.iter_mut().enumerate() {
            net.connected = idx == row;
        }
        self.sync_dialog_trees();
        true
    }

    pub fn toggle_bluetooth_row(&mut self, row: usize) -> bool {
        if row >= self.bt_devices.len() {
            return false;
        }
        self.bluetooth_enabled = true;
        self.airplane_mode = false;
        self.selected_bt_row = row;
        self.bt_devices[row].connected = !self.bt_devices[row].connected;
        self.sync_dialog_trees();
        true
    }

    pub fn select_audio_output(&mut self, row: usize) -> bool {
        if row >= self.audio_devices.len() {
            return false;
        }
        self.selected_audio_row = row;
        for (idx, dev) in self.audio_devices.iter_mut().enumerate() {
            dev.active = idx == row;
        }
        self.sync_dialog_trees();
        true
    }

    pub fn push_notification(
        &mut self,
        app_name: impl Into<String>,
        title: impl Into<String>,
        body: impl Into<String>,
        priority: NotificationPriority,
    ) -> Option<u32> {
        let app = app_name.into();
        if self.muted_apps.iter().any(|m| m.eq_ignore_ascii_case(&app)) {
            return None;
        }
        if self.do_not_disturb && priority != NotificationPriority::Urgent {
            return None;
        }
        let id = self.next_notification_id;
        self.next_notification_id += 1;
        self.notifications.insert(
            0,
            NotificationItem {
                id,
                app_name: app,
                title: title.into(),
                body: body.into(),
                timestamp: "Just now".to_string(),
                priority,
            },
        );
        self.selected_notification_id = Some(id);
        self.sync_dialog_trees();
        Some(id)
    }

    pub fn dismiss_notification(&mut self, id: u32) -> bool {
        let before = self.notifications.len();
        self.notifications.retain(|n| n.id != id);
        if self.selected_notification_id == Some(id) {
            self.selected_notification_id = self.notifications.first().map(|n| n.id);
        }
        let removed = self.notifications.len() != before;
        if removed {
            self.sync_dialog_trees();
        }
        removed
    }

    pub fn clear_all_notifications(&mut self) {
        self.notifications.clear();
        self.selected_notification_id = None;
        self.sync_dialog_trees();
    }

    pub fn toggle_do_not_disturb(&mut self) {
        self.do_not_disturb = !self.do_not_disturb;
        self.sync_dialog_trees();
    }

    pub fn tick_focus(&mut self, elapsed_secs: u32) -> bool {
        let finished = self.focus.tick(elapsed_secs);
        if finished {
            self.do_not_disturb = false;
            self.push_notification(
                "Clock",
                "Focus session complete",
                "Take a short break before your next session.",
                NotificationPriority::Urgent,
            );
        }
        self.sync_dialog_trees();
        finished
    }

    pub fn move_pinned_tile(&mut self, kind: QuickTileKind, delta: isize) -> bool {
        let Some(pos) = self.pinned_tiles.iter().position(|t| *t == kind) else {
            return false;
        };
        let target = pos as isize + delta;
        if target < 0 || (target as usize) >= self.pinned_tiles.len() {
            return false;
        }
        self.pinned_tiles.swap(pos, target as usize);
        true
    }

    pub fn unpin_tile(&mut self, kind: QuickTileKind) -> bool {
        if self.pinned_tiles.len() <= 1 {
            return false;
        }
        let before = self.pinned_tiles.len();
        self.pinned_tiles.retain(|t| *t != kind);
        self.pinned_tiles.len() != before
    }

    pub fn pin_tile(&mut self, kind: QuickTileKind) -> bool {
        if self.pinned_tiles.contains(&kind) {
            return false;
        }
        self.pinned_tiles.push(kind);
        true
    }

    /// Synchronizes all 6 `RecompDialogTree` HWND trees with live state.
    pub fn sync_dialog_trees(&mut self) {
        for kind in QuickTileKind::ALL {
            let cid = kind.control_id();
            let active = self.tile_is_active(kind);
            if let Some(c) = self.qs_tree.children.iter_mut().find(|c| c.control_id == cid) {
                c.checked = active;
            }
        }
        self.qs_tree
            .set_dlg_item_text(IDC_QS_BRIGHTNESS_VALUE, format!("{}%", self.brightness));
        self.qs_tree.set_dlg_item_text(
            IDC_QS_VOLUME_VALUE,
            if self.muted {
                "Muted".to_string()
            } else {
                format!("{}%", self.volume)
            },
        );
        self.qs_tree.set_dlg_item_text(
            IDC_QS_MEDIA_PLAY_PAUSE,
            if self.media.playing { "||" } else { ">" },
        );
        self.qs_tree.set_dlg_item_text(
            IDC_QS_MEDIA_TITLE,
            format!("{} - {}", self.media.title, self.media.artist),
        );
        self.qs_tree.set_dlg_item_text(
            IDC_QS_BATTERY_STATUS,
            if self.battery_charging {
                format!("{}% - Charging", self.battery_pct)
            } else {
                format!("{}% - 4 hr 12 min", self.battery_pct)
            },
        );

        if let Some(c) = self
            .wifi_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_WIFI_MASTER_TOGGLE)
        {
            c.checked = self.wifi_enabled;
            c.text = if self.wifi_enabled { "On" } else { "Off" }.to_string();
        }
        if let Some(c) = self
            .bt_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_BT_MASTER_TOGGLE)
        {
            c.checked = self.bluetooth_enabled;
            c.text = if self.bluetooth_enabled { "On" } else { "Off" }.to_string();
        }
        if let Some(c) = self
            .audio_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_AUDIO_SPATIAL_CHECK)
        {
            c.checked = self.spatial_audio == SpatialAudioMode::WindowsSonic;
        }
        if let Some(c) = self
            .notif_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_NOTIF_DND_BTN)
        {
            c.checked = self.do_not_disturb;
        }
        self.notif_tree
            .set_dlg_item_text(IDC_FOCUS_DURATION_LABEL, self.focus.status_label());
        self.notif_tree.set_dlg_item_text(
            IDC_FOCUS_START_BTN,
            if self.focus.active { "End focus" } else { "Focus" },
        );

        self.cal_tree
            .set_dlg_item_text(IDC_CAL_FULL_DATE, self.calendar.header_full_date());
        self.cal_tree
            .set_dlg_item_text(IDC_CAL_MONTH_YEAR, self.calendar.month_year_label());
        self.cal_tree.set_dlg_item_text(
            IDC_CAL_COLLAPSE_BTN,
            if self.calendar.collapsed { "^" } else { "v" },
        );
        self.cal_tree.set_dlg_item_text(
            IDC_CAL_SELECTED_INFO,
            format!(
                "Selected: {:04}-{:02}-{:02}",
                self.calendar.selected.year,
                self.calendar.selected.month,
                self.calendar.selected.day
            ),
        );
    }

    pub fn active_dialog_tree(&self) -> &RecompDialogTree {
        match self.surface {
            ShellFlyoutSurface::QuickSettings | ShellFlyoutSurface::DualDocked => {
                match self.subpage {
                    QuickSettingsSubPage::Main => &self.qs_tree,
                    QuickSettingsSubPage::Wifi => &self.wifi_tree,
                    QuickSettingsSubPage::Bluetooth => &self.bt_tree,
                    QuickSettingsSubPage::AudioOutput => &self.audio_tree,
                }
            }
            ShellFlyoutSurface::NotificationCenter => &self.notif_tree,
        }
    }

    // -----------------------------------------------------------------------
    // Win32 message dispatch (WM_COMMAND, WM_SIZE, WM_KEYDOWN, accelerators)
    // -----------------------------------------------------------------------

    pub fn dispatch_wm_size(&mut self, width: u32, height: u32) {
        self.viewport_w = width.max(320);
        self.viewport_h = height.max(380);
    }

    pub fn dispatch_wm_command(&mut self, control_id: u32) -> bool {
        match control_id {
            IDC_QS_TILE_WIFI => self.toggle_tile(QuickTileKind::Wifi),
            IDC_QS_CHEVRON_WIFI => {
                self.surface = ShellFlyoutSurface::QuickSettings;
                self.subpage = QuickSettingsSubPage::Wifi;
            }
            IDC_QS_TILE_BLUETOOTH => self.toggle_tile(QuickTileKind::Bluetooth),
            IDC_QS_CHEVRON_BLUETOOTH => {
                self.surface = ShellFlyoutSurface::QuickSettings;
                self.subpage = QuickSettingsSubPage::Bluetooth;
            }
            IDC_QS_TILE_AIRPLANE => self.toggle_tile(QuickTileKind::AirplaneMode),
            IDC_QS_TILE_ENERGY_SAVER => self.toggle_tile(QuickTileKind::EnergySaver),
            IDC_QS_TILE_NIGHT_LIGHT => self.toggle_tile(QuickTileKind::NightLight),
            IDC_QS_TILE_ACCESSIBILITY => self.toggle_tile(QuickTileKind::Accessibility),
            IDC_QS_TILE_CAST => self.toggle_tile(QuickTileKind::Cast),
            IDC_QS_TILE_HOTSPOT => self.toggle_tile(QuickTileKind::MobileHotspot),
            IDC_QS_TILE_NEARBY => self.toggle_tile(QuickTileKind::NearbySharing),
            IDC_QS_VOLUME_MUTE => self.toggle_mute(),
            IDC_QS_VOLUME_OUTPUT => {
                self.surface = ShellFlyoutSurface::QuickSettings;
                self.subpage = QuickSettingsSubPage::AudioOutput;
            }
            IDC_QS_MEDIA_PREV => {
                self.media.track_index = self.media.track_index.saturating_sub(1);
                self.media.title = format!("Track {} (vibeOS)", self.media.track_index + 1);
                self.sync_dialog_trees();
            }
            IDC_QS_MEDIA_PLAY_PAUSE => {
                self.media.playing = !self.media.playing;
                self.sync_dialog_trees();
            }
            IDC_QS_MEDIA_NEXT => {
                self.media.track_index = (self.media.track_index + 1) % 8;
                self.media.title = format!("Track {} (vibeOS)", self.media.track_index + 1);
                self.sync_dialog_trees();
            }
            IDC_QS_BTN_EDIT_TILES => {
                self.editing_tiles = !self.editing_tiles;
            }
            IDC_QS_BTN_ALL_SETTINGS => {
                self.launched_uris.push("ms-settings:".to_string());
            }

            // Sub-page navigation & actions.
            IDC_WIFI_BACK | IDC_BT_BACK | IDC_AUDIO_BACK => {
                self.subpage = QuickSettingsSubPage::Main;
            }
            IDC_WIFI_MASTER_TOGGLE => self.toggle_tile(QuickTileKind::Wifi),
            IDC_WIFI_BTN_CONNECT => {
                let row = self.selected_wifi_row;
                self.connect_wifi_row(row);
            }
            IDC_WIFI_BTN_REFRESH => {
                if !self.wifi_networks.iter().any(|n| n.ssid == "Cafe-5G") {
                    self.wifi_networks.push(WifiNetwork {
                        ssid: "Cafe-5G".to_string(),
                        signal_bars: 2,
                        secured: true,
                        connected: false,
                        band: "5 GHz",
                    });
                }
            }
            IDC_WIFI_BTN_MORE => {
                self.launched_uris
                    .push("ms-settings:network-wifi".to_string());
            }
            IDC_BT_MASTER_TOGGLE => self.toggle_tile(QuickTileKind::Bluetooth),
            IDC_BT_BTN_CONNECT => {
                let row = self.selected_bt_row;
                self.toggle_bluetooth_row(row);
            }
            IDC_BT_BTN_SCAN => {
                if !self.bt_devices.iter().any(|d| d.name == "Xbox Controller") {
                    self.bt_devices.push(BluetoothDevice {
                        name: "Xbox Controller".to_string(),
                        category: "Gamepad",
                        battery_pct: Some(74),
                        connected: false,
                    });
                }
            }
            IDC_BT_BTN_MORE => {
                self.launched_uris.push("ms-settings:bluetooth".to_string());
            }
            IDC_AUDIO_SPATIAL_CHECK => {
                self.spatial_audio = match self.spatial_audio {
                    SpatialAudioMode::Off => SpatialAudioMode::WindowsSonic,
                    SpatialAudioMode::WindowsSonic => SpatialAudioMode::Off,
                };
                self.sync_dialog_trees();
            }
            IDC_AUDIO_BTN_MIXER => {
                self.launched_uris
                    .push("ms-settings:apps-volume".to_string());
            }

            // Notification Center & Focus controls.
            IDC_NOTIF_DND_BTN => self.toggle_do_not_disturb(),
            IDC_NOTIF_CLEAR_ALL | IDM_NOTIF_CLEAR_ALL => self.clear_all_notifications(),
            IDC_NOTIF_DISMISS_SEL | IDM_NOTIF_DISMISS => {
                if let Some(id) = self.selected_notification_id {
                    self.dismiss_notification(id);
                }
            }
            IDC_NOTIF_SETTINGS_BTN | IDM_NOTIF_SETTINGS => {
                self.launched_uris
                    .push("ms-settings:notifications".to_string());
            }
            IDC_FOCUS_DURATION_DEC => {
                self.focus.adjust_minutes(-15);
                self.sync_dialog_trees();
            }
            IDC_FOCUS_DURATION_INC => {
                self.focus.adjust_minutes(15);
                self.sync_dialog_trees();
            }
            IDC_FOCUS_START_BTN | IDM_CAL_START_FOCUS => {
                if self.focus.active {
                    self.focus.stop();
                    self.do_not_disturb = false;
                } else {
                    self.focus.start();
                    self.do_not_disturb = true;
                }
                self.sync_dialog_trees();
            }

            // Calendar controls.
            IDC_CAL_COLLAPSE_BTN | IDM_CAL_TOGGLE_COLLAPSE => {
                self.calendar.collapsed = !self.calendar.collapsed;
                self.sync_dialog_trees();
            }
            IDC_CAL_PREV_MONTH => {
                self.calendar.prev_month();
                self.sync_dialog_trees();
            }
            IDC_CAL_NEXT_MONTH => {
                self.calendar.next_month();
                self.sync_dialog_trees();
            }
            IDC_CAL_TODAY_BTN | IDM_CAL_TODAY => {
                self.calendar.jump_today();
                self.sync_dialog_trees();
            }

            // Context menu commands.
            IDM_TILE_GO_SETTINGS => {
                if let Some(ActiveContextMenu {
                    kind: ContextMenuKind::Tile(tile),
                    ..
                }) = self.active_context_menu
                {
                    self.launched_uris.push(tile.settings_uri().to_string());
                }
                self.active_context_menu = None;
            }
            IDM_TILE_UNPIN => {
                if let Some(ActiveContextMenu {
                    kind: ContextMenuKind::Tile(tile),
                    ..
                }) = self.active_context_menu
                {
                    self.unpin_tile(tile);
                }
                self.active_context_menu = None;
            }
            IDM_TILE_MOVE_LEFT => {
                if let Some(ActiveContextMenu {
                    kind: ContextMenuKind::Tile(tile),
                    ..
                }) = self.active_context_menu
                {
                    self.move_pinned_tile(tile, -1);
                }
                self.active_context_menu = None;
            }
            IDM_TILE_MOVE_RIGHT => {
                if let Some(ActiveContextMenu {
                    kind: ContextMenuKind::Tile(tile),
                    ..
                }) = self.active_context_menu
                {
                    self.move_pinned_tile(tile, 1);
                }
                self.active_context_menu = None;
            }
            IDM_TILE_EDIT_MODE => {
                self.editing_tiles = !self.editing_tiles;
                self.active_context_menu = None;
            }
            IDM_NOTIF_MUTE_APP => {
                if let Some(id) = self.selected_notification_id {
                    if let Some(app) = self
                        .notifications
                        .iter()
                        .find(|n| n.id == id)
                        .map(|n| n.app_name.clone())
                    {
                        if !self.muted_apps.contains(&app) {
                            self.muted_apps.push(app.clone());
                        }
                        self.notifications.retain(|n| n.app_name != app);
                        self.selected_notification_id = self.notifications.first().map(|n| n.id);
                    }
                }
                self.active_context_menu = None;
                self.sync_dialog_trees();
            }
            IDM_VOL_MIXER => {
                self.launched_uris
                    .push("ms-settings:apps-volume".to_string());
                self.active_context_menu = None;
            }
            IDM_VOL_SETTINGS => {
                self.launched_uris.push("ms-settings:sound".to_string());
                self.active_context_menu = None;
            }
            IDM_SPATIAL_OFF => {
                self.spatial_audio = SpatialAudioMode::Off;
                self.active_context_menu = None;
                self.sync_dialog_trees();
            }
            IDM_SPATIAL_SONIC => {
                self.spatial_audio = SpatialAudioMode::WindowsSonic;
                self.active_context_menu = None;
                self.sync_dialog_trees();
            }
            IDM_VOL_TOGGLE_MUTE => {
                self.toggle_mute();
                self.active_context_menu = None;
            }
            IDM_CAL_DATE_SETTINGS => {
                self.launched_uris.push("ms-settings:dateandtime".to_string());
                self.active_context_menu = None;
            }

            _ => return false,
        }
        true
    }

    pub fn dispatch_accelerator(&mut self, virt_flags: u16, vk: u16) -> bool {
        let Some(accel) = ACCEL_TABLE
            .iter()
            .find(|a| a.virt == virt_flags && a.key == vk)
        else {
            return false;
        };
        match accel.cmd {
            IDM_ACCEL_QUICK_SETTINGS => {
                self.flyout_open = true;
                self.surface = ShellFlyoutSurface::QuickSettings;
                self.subpage = QuickSettingsSubPage::Main;
            }
            IDM_ACCEL_NOTIF_CENTER => {
                self.flyout_open = true;
                self.surface = ShellFlyoutSurface::NotificationCenter;
            }
            IDM_ACCEL_ESCAPE => {
                if self.active_context_menu.is_some() {
                    self.active_context_menu = None;
                } else if self.subpage != QuickSettingsSubPage::Main {
                    self.subpage = QuickSettingsSubPage::Main;
                } else if self.editing_tiles {
                    self.editing_tiles = false;
                } else {
                    self.flyout_open = false;
                }
            }
            IDM_ACCEL_VOL_UP => self.step_volume(5),
            IDM_ACCEL_VOL_DOWN => self.step_volume(-5),
            IDM_ACCEL_BRIGHT_UP => self.step_brightness(5),
            IDM_ACCEL_BRIGHT_DOWN => self.step_brightness(-5),
            IDM_ACCEL_TOGGLE_MUTE => self.toggle_mute(),
            IDM_ACCEL_TOGGLE_DND => self.toggle_do_not_disturb(),
            IDM_ACCEL_CAL_PREV => {
                self.calendar.prev_month();
                self.sync_dialog_trees();
            }
            IDM_ACCEL_CAL_NEXT => {
                self.calendar.next_month();
                self.sync_dialog_trees();
            }
            IDM_ACCEL_REFRESH => match self.subpage {
                QuickSettingsSubPage::Wifi => {
                    self.dispatch_wm_command(IDC_WIFI_BTN_REFRESH);
                }
                QuickSettingsSubPage::Bluetooth => {
                    self.dispatch_wm_command(IDC_BT_BTN_SCAN);
                }
                _ => {}
            },
            _ => return false,
        }
        true
    }

    // -----------------------------------------------------------------------
    // Shared layout geometry calculation (single source of truth for hit & render)
    // -----------------------------------------------------------------------

    pub fn compute_qs_layout(&self, origin_x: i32, origin_y: i32, panel_w: i32) -> QuickSettingsLayout {
        let w = panel_w.max(336);
        let pad = 16;
        let inner_w = w - pad * 2;
        let panel_h = 416;
        let panel = PxRect {
            x: origin_x,
            y: origin_y,
            w,
            h: panel_h,
        };

        // 3-column tile grid.
        let cols = 3;
        let gap = 10;
        let tile_w = (inner_w - gap * (cols - 1)) / cols;
        let tile_h = 56;
        let tile_row_stride = tile_h + 22;
        let mut tiles = Vec::new();
        for (idx, &kind) in self.pinned_tiles.iter().take(6).enumerate() {
            let col = (idx as i32) % cols;
            let row = (idx as i32) / cols;
            let tx = origin_x + pad + col * (tile_w + gap);
            let ty = origin_y + pad + row * tile_row_stride;
            if kind.has_subpage() {
                let chev_w = 24;
                let main_rect = PxRect {
                    x: tx,
                    y: ty,
                    w: tile_w - chev_w,
                    h: tile_h,
                };
                let chev_rect = PxRect {
                    x: tx + tile_w - chev_w,
                    y: ty,
                    w: chev_w,
                    h: tile_h,
                };
                tiles.push((kind, main_rect, Some(chev_rect)));
            } else {
                tiles.push((
                    kind,
                    PxRect {
                        x: tx,
                        y: ty,
                        w: tile_w,
                        h: tile_h,
                    },
                    None,
                ));
            }
        }

        // Sliders block.
        let sliders_y = origin_y + pad + tile_row_stride * 2 + 8;
        let brightness_icon = PxRect {
            x: origin_x + pad,
            y: sliders_y,
            w: 28,
            h: 28,
        };
        let brightness_label = PxRect {
            x: origin_x + w - pad - 38,
            y: sliders_y + 4,
            w: 38,
            h: 20,
        };
        let brightness_track = PxRect {
            x: brightness_icon.x + brightness_icon.w + 10,
            y: sliders_y + 6,
            w: brightness_label.x - (brightness_icon.x + brightness_icon.w + 18),
            h: 16,
        };

        let vol_y = sliders_y + 42;
        let volume_mute = PxRect {
            x: origin_x + pad,
            y: vol_y,
            w: 28,
            h: 28,
        };
        let volume_output = PxRect {
            x: origin_x + w - pad - 28,
            y: vol_y,
            w: 28,
            h: 28,
        };
        let volume_label = PxRect {
            x: volume_output.x - 42,
            y: vol_y + 4,
            w: 38,
            h: 20,
        };
        let volume_track = PxRect {
            x: volume_mute.x + volume_mute.w + 10,
            y: vol_y + 6,
            w: volume_label.x - (volume_mute.x + volume_mute.w + 18),
            h: 16,
        };

        // Media transport strip.
        let media_y = vol_y + 42;
        let media_strip = PxRect {
            x: origin_x + pad,
            y: media_y,
            w: inner_w,
            h: 44,
        };
        let media_next = PxRect {
            x: media_strip.x + media_strip.w - 32,
            y: media_y + 8,
            w: 28,
            h: 28,
        };
        let media_play = PxRect {
            x: media_next.x - 32,
            y: media_y + 8,
            w: 28,
            h: 28,
        };
        let media_prev = PxRect {
            x: media_play.x - 32,
            y: media_y + 8,
            w: 28,
            h: 28,
        };

        // Footer bar.
        let footer = PxRect {
            x: origin_x,
            y: origin_y + panel_h - 48,
            w,
            h: 48,
        };
        let footer_settings = PxRect {
            x: origin_x + w - pad - 32,
            y: footer.y + 10,
            w: 32,
            h: 28,
        };
        let footer_edit = PxRect {
            x: footer_settings.x - 40,
            y: footer.y + 10,
            w: 32,
            h: 28,
        };

        // Sub-page shared layout (Wi-Fi / Bluetooth / Audio).
        let subpage_back = PxRect {
            x: origin_x + pad,
            y: origin_y + 14,
            w: 44,
            h: 28,
        };
        let subpage_master = PxRect {
            x: origin_x + w - pad - 48,
            y: origin_y + 14,
            w: 48,
            h: 28,
        };
        let row_count = match self.subpage {
            QuickSettingsSubPage::Wifi => self.wifi_networks.len().min(5),
            QuickSettingsSubPage::Bluetooth => self.bt_devices.len().min(5),
            QuickSettingsSubPage::AudioOutput => self.audio_devices.len().min(5),
            QuickSettingsSubPage::Main => 0,
        };
        let mut subpage_rows = Vec::with_capacity(row_count);
        for i in 0..row_count {
            subpage_rows.push(PxRect {
                x: origin_x + pad,
                y: origin_y + 56 + (i as i32) * 52,
                w: inner_w,
                h: 44,
            });
        }
        let subpage_primary_btn = PxRect {
            x: origin_x + pad,
            y: footer.y + 10,
            w: 88,
            h: 28,
        };
        let subpage_secondary_btn = PxRect {
            x: subpage_primary_btn.x + subpage_primary_btn.w + 8,
            y: footer.y + 10,
            w: 76,
            h: 28,
        };
        let subpage_more_btn = PxRect {
            x: origin_x + w - pad - 124,
            y: footer.y + 10,
            w: 124,
            h: 28,
        };

        QuickSettingsLayout {
            panel,
            tiles,
            brightness_icon,
            brightness_track,
            brightness_label,
            volume_mute,
            volume_track,
            volume_label,
            volume_output,
            media_strip,
            media_prev,
            media_play,
            media_next,
            footer,
            footer_edit,
            footer_settings,
            subpage_back,
            subpage_master,
            subpage_rows,
            subpage_primary_btn,
            subpage_secondary_btn,
            subpage_more_btn,
        }
    }

    pub fn compute_notif_layout(
        &self,
        origin_x: i32,
        origin_y: i32,
        panel_w: i32,
    ) -> NotificationCenterLayout {
        let w = panel_w.max(336);
        let pad = 16;
        let inner_w = w - pad * 2;

        // Top Notification panel.
        let notif_h = 204;
        let notif_panel = PxRect {
            x: origin_x,
            y: origin_y,
            w,
            h: notif_h,
        };
        let clear_all_btn = PxRect {
            x: origin_x + w - pad - 68,
            y: origin_y + 12,
            w: 68,
            h: 26,
        };
        let dnd_btn = PxRect {
            x: clear_all_btn.x - 42,
            y: origin_y + 12,
            w: 34,
            h: 26,
        };

        let mut notif_cards = Vec::new();
        for (idx, item) in self.notifications.iter().take(2).enumerate() {
            let cy = origin_y + 48 + (idx as i32) * 72;
            let card = PxRect {
                x: origin_x + pad,
                y: cy,
                w: inner_w,
                h: 64,
            };
            let dismiss = PxRect {
                x: card.x + card.w - 26,
                y: card.y + 6,
                w: 20,
                h: 20,
            };
            notif_cards.push((item.id, card, dismiss));
        }

        // Bottom Calendar + Focus panel.
        let cal_y = origin_y + notif_h + 12;
        let cal_h = if self.calendar.collapsed { 96 } else { 296 };
        let cal_panel = PxRect {
            x: origin_x,
            y: cal_y,
            w,
            h: cal_h,
        };
        let cal_collapse_btn = PxRect {
            x: origin_x + w - pad - 28,
            y: cal_y + 12,
            w: 28,
            h: 26,
        };
        let cal_next_btn = PxRect {
            x: origin_x + w - pad - 28,
            y: cal_y + 48,
            w: 28,
            h: 24,
        };
        let cal_prev_btn = PxRect {
            x: cal_next_btn.x - 32,
            y: cal_y + 48,
            w: 28,
            h: 24,
        };
        let cal_today_btn = PxRect {
            x: cal_prev_btn.x - 56,
            y: cal_y + 48,
            w: 50,
            h: 24,
        };

        let mut cal_cells = Vec::new();
        if !self.calendar.collapsed {
            let grid = self.calendar.build_grid();
            let cell_w = inner_w / 7;
            let cell_h = 26;
            let grid_y = cal_y + 96;
            for (idx, cell) in grid.iter().enumerate() {
                let col = (idx % 7) as i32;
                let row = (idx / 7) as i32;
                let r = PxRect {
                    x: origin_x + pad + col * cell_w,
                    y: grid_y + row * cell_h,
                    w: cell_w,
                    h: cell_h,
                };
                cal_cells.push((cell.date, r));
            }
        }

        let focus_bar = PxRect {
            x: origin_x,
            y: cal_y + cal_h - 44,
            w,
            h: 44,
        };
        let focus_dec = PxRect {
            x: origin_x + pad,
            y: focus_bar.y + 8,
            w: 28,
            h: 28,
        };
        let focus_inc = PxRect {
            x: focus_dec.x + 96,
            y: focus_bar.y + 8,
            w: 28,
            h: 28,
        };
        let focus_start_btn = PxRect {
            x: origin_x + w - pad - 88,
            y: focus_bar.y + 8,
            w: 88,
            h: 28,
        };

        NotificationCenterLayout {
            notif_panel,
            dnd_btn,
            clear_all_btn,
            notif_cards,
            cal_panel,
            cal_collapse_btn,
            cal_today_btn,
            cal_prev_btn,
            cal_next_btn,
            cal_cells,
            focus_bar,
            focus_dec,
            focus_inc,
            focus_start_btn,
        }
    }

    fn layouts_for_viewport(&self) -> (Option<QuickSettingsLayout>, Option<NotificationCenterLayout>) {
        match self.surface {
            ShellFlyoutSurface::QuickSettings => {
                let panel_w = (self.viewport_w as i32 - 24).clamp(336, 384);
                let x = ((self.viewport_w as i32) - panel_w).max(0) / 2;
                (Some(self.compute_qs_layout(x, 12, panel_w)), None)
            }
            ShellFlyoutSurface::NotificationCenter => {
                let panel_w = (self.viewport_w as i32 - 24).clamp(336, 384);
                let x = ((self.viewport_w as i32) - panel_w).max(0) / 2;
                (None, Some(self.compute_notif_layout(x, 12, panel_w)))
            }
            ShellFlyoutSurface::DualDocked => {
                let panel_w = 356;
                let qs = self.compute_qs_layout(12, 12, panel_w);
                let nc = self.compute_notif_layout(12 + panel_w + 16, 12, panel_w);
                (Some(qs), Some(nc))
            }
        }
    }

    pub fn hit_test(&self, x: i32, y: i32) -> Option<HitTarget> {
        if !self.flyout_open {
            return None;
        }
        let (qs_opt, nc_opt) = self.layouts_for_viewport();

        if let Some(qs) = qs_opt {
            if qs.panel.contains(x, y) {
                match self.subpage {
                    QuickSettingsSubPage::Main => {
                        for &(kind, main_r, chev_r) in &qs.tiles {
                            if let Some(cr) = chev_r {
                                if cr.contains(x, y) {
                                    return Some(HitTarget::TileChevron(kind));
                                }
                            }
                            if main_r.contains(x, y) {
                                return Some(HitTarget::TileToggle(kind));
                            }
                        }
                        if qs.brightness_track.contains(x, y) {
                            return Some(HitTarget::BrightnessTrack);
                        }
                        if qs.volume_mute.contains(x, y) {
                            return Some(HitTarget::VolumeMute);
                        }
                        if qs.volume_track.contains(x, y) {
                            return Some(HitTarget::VolumeTrack);
                        }
                        if qs.volume_output.contains(x, y) {
                            return Some(HitTarget::VolumeOutputChevron);
                        }
                        if qs.media_prev.contains(x, y) {
                            return Some(HitTarget::MediaPrev);
                        }
                        if qs.media_play.contains(x, y) {
                            return Some(HitTarget::MediaPlayPause);
                        }
                        if qs.media_next.contains(x, y) {
                            return Some(HitTarget::MediaNext);
                        }
                        if qs.footer_edit.contains(x, y) {
                            return Some(HitTarget::FooterEditTiles);
                        }
                        if qs.footer_settings.contains(x, y) {
                            return Some(HitTarget::FooterAllSettings);
                        }
                    }
                    QuickSettingsSubPage::Wifi
                    | QuickSettingsSubPage::Bluetooth
                    | QuickSettingsSubPage::AudioOutput => {
                        if qs.subpage_back.contains(x, y) {
                            return Some(HitTarget::SubPageBack);
                        }
                        if self.subpage != QuickSettingsSubPage::AudioOutput
                            && qs.subpage_master.contains(x, y)
                        {
                            return Some(HitTarget::SubPageMasterToggle);
                        }
                        for (idx, r) in qs.subpage_rows.iter().enumerate() {
                            if r.contains(x, y) {
                                return Some(HitTarget::SubPageListRow(idx));
                            }
                        }
                        if qs.subpage_primary_btn.contains(x, y) {
                            return Some(HitTarget::SubPagePrimaryBtn);
                        }
                        if self.subpage != QuickSettingsSubPage::AudioOutput
                            && qs.subpage_secondary_btn.contains(x, y)
                        {
                            return Some(HitTarget::SubPageSecondaryBtn);
                        }
                        if qs.subpage_more_btn.contains(x, y) {
                            return Some(HitTarget::SubPageMoreSettings);
                        }
                    }
                }
            }
        }

        if let Some(nc) = nc_opt {
            if nc.dnd_btn.contains(x, y) {
                return Some(HitTarget::NotifDndToggle);
            }
            if nc.clear_all_btn.contains(x, y) {
                return Some(HitTarget::NotifClearAll);
            }
            for &(id, card_r, dismiss_r) in &nc.notif_cards {
                if dismiss_r.contains(x, y) {
                    return Some(HitTarget::NotifDismissBtn(id));
                }
                if card_r.contains(x, y) {
                    return Some(HitTarget::NotifCard(id));
                }
            }
            if nc.cal_collapse_btn.contains(x, y) {
                return Some(HitTarget::CalCollapseToggle);
            }
            if !self.calendar.collapsed {
                if nc.cal_today_btn.contains(x, y) {
                    return Some(HitTarget::CalToday);
                }
                if nc.cal_prev_btn.contains(x, y) {
                    return Some(HitTarget::CalPrevMonth);
                }
                if nc.cal_next_btn.contains(x, y) {
                    return Some(HitTarget::CalNextMonth);
                }
                for &(date, r) in &nc.cal_cells {
                    if r.contains(x, y) {
                        return Some(HitTarget::CalDayCell(date));
                    }
                }
            }
            if nc.focus_dec.contains(x, y) {
                return Some(HitTarget::FocusDec);
            }
            if nc.focus_inc.contains(x, y) {
                return Some(HitTarget::FocusInc);
            }
            if nc.focus_start_btn.contains(x, y) {
                return Some(HitTarget::FocusStartStop);
            }
        }

        None
    }

    fn slider_pct_from_x(track: PxRect, x: i32) -> u8 {
        if track.w <= 1 {
            return 0;
        }
        let rel = (x - track.x).clamp(0, track.w);
        ((rel * 100 + track.w / 2) / track.w).clamp(0, 100) as u8
    }

    pub fn handle_mouse_move(&mut self, x: i32, y: i32) {
        self.hovered = self.hit_test(x, y);
        if let Some(target) = self.dragging_slider {
            if let (Some(qs), _) = self.layouts_for_viewport() {
                match target {
                    HitTarget::BrightnessTrack => {
                        let pct = Self::slider_pct_from_x(qs.brightness_track, x);
                        self.set_brightness(pct);
                    }
                    HitTarget::VolumeTrack => {
                        let pct = Self::slider_pct_from_x(qs.volume_track, x);
                        self.set_volume(pct);
                    }
                    _ => {}
                }
            }
        }
    }

    pub fn handle_mouse_up(&mut self) {
        self.dragging_slider = None;
    }

    pub fn handle_click(&mut self, x: i32, y: i32) -> Option<HitTarget> {
        self.active_context_menu = None;
        let target = self.hit_test(x, y)?;
        let (qs_opt, _) = self.layouts_for_viewport();
        match target {
            HitTarget::TileToggle(kind) => self.toggle_tile(kind),
            HitTarget::TileChevron(QuickTileKind::Wifi) => {
                self.subpage = QuickSettingsSubPage::Wifi;
            }
            HitTarget::TileChevron(QuickTileKind::Bluetooth) => {
                self.subpage = QuickSettingsSubPage::Bluetooth;
            }
            HitTarget::TileChevron(_) => {}
            HitTarget::BrightnessTrack => {
                if let Some(qs) = qs_opt {
                    let pct = Self::slider_pct_from_x(qs.brightness_track, x);
                    self.set_brightness(pct);
                    self.dragging_slider = Some(HitTarget::BrightnessTrack);
                }
            }
            HitTarget::VolumeMute => self.toggle_mute(),
            HitTarget::VolumeTrack => {
                if let Some(qs) = qs_opt {
                    let pct = Self::slider_pct_from_x(qs.volume_track, x);
                    self.set_volume(pct);
                    self.dragging_slider = Some(HitTarget::VolumeTrack);
                }
            }
            HitTarget::VolumeOutputChevron => {
                self.subpage = QuickSettingsSubPage::AudioOutput;
            }
            HitTarget::MediaPrev => {
                self.dispatch_wm_command(IDC_QS_MEDIA_PREV);
            }
            HitTarget::MediaPlayPause => {
                self.dispatch_wm_command(IDC_QS_MEDIA_PLAY_PAUSE);
            }
            HitTarget::MediaNext => {
                self.dispatch_wm_command(IDC_QS_MEDIA_NEXT);
            }
            HitTarget::FooterEditTiles => {
                self.dispatch_wm_command(IDC_QS_BTN_EDIT_TILES);
            }
            HitTarget::FooterAllSettings => {
                self.dispatch_wm_command(IDC_QS_BTN_ALL_SETTINGS);
            }
            HitTarget::SubPageBack => {
                self.subpage = QuickSettingsSubPage::Main;
            }
            HitTarget::SubPageMasterToggle => match self.subpage {
                QuickSettingsSubPage::Wifi => self.toggle_tile(QuickTileKind::Wifi),
                QuickSettingsSubPage::Bluetooth => self.toggle_tile(QuickTileKind::Bluetooth),
                _ => {}
            },
            HitTarget::SubPageListRow(row) => match self.subpage {
                QuickSettingsSubPage::Wifi => {
                    self.selected_wifi_row = row;
                    self.connect_wifi_row(row);
                }
                QuickSettingsSubPage::Bluetooth => {
                    self.selected_bt_row = row;
                    self.toggle_bluetooth_row(row);
                }
                QuickSettingsSubPage::AudioOutput => {
                    self.select_audio_output(row);
                }
                QuickSettingsSubPage::Main => {}
            },
            HitTarget::SubPagePrimaryBtn => match self.subpage {
                QuickSettingsSubPage::Wifi => {
                    self.dispatch_wm_command(IDC_WIFI_BTN_CONNECT);
                }
                QuickSettingsSubPage::Bluetooth => {
                    self.dispatch_wm_command(IDC_BT_BTN_CONNECT);
                }
                QuickSettingsSubPage::AudioOutput => {
                    self.dispatch_wm_command(IDC_AUDIO_SPATIAL_CHECK);
                }
                QuickSettingsSubPage::Main => {}
            },
            HitTarget::SubPageSecondaryBtn => match self.subpage {
                QuickSettingsSubPage::Wifi => {
                    self.dispatch_wm_command(IDC_WIFI_BTN_REFRESH);
                }
                QuickSettingsSubPage::Bluetooth => {
                    self.dispatch_wm_command(IDC_BT_BTN_SCAN);
                }
                _ => {}
            },
            HitTarget::SubPageMoreSettings => match self.subpage {
                QuickSettingsSubPage::Wifi => {
                    self.dispatch_wm_command(IDC_WIFI_BTN_MORE);
                }
                QuickSettingsSubPage::Bluetooth => {
                    self.dispatch_wm_command(IDC_BT_BTN_MORE);
                }
                QuickSettingsSubPage::AudioOutput => {
                    self.dispatch_wm_command(IDC_AUDIO_BTN_MIXER);
                }
                QuickSettingsSubPage::Main => {}
            },
            HitTarget::NotifDndToggle => self.toggle_do_not_disturb(),
            HitTarget::NotifClearAll => self.clear_all_notifications(),
            HitTarget::NotifCard(id) => {
                self.selected_notification_id = Some(id);
            }
            HitTarget::NotifDismissBtn(id) => {
                self.dismiss_notification(id);
            }
            HitTarget::FocusDec => {
                self.dispatch_wm_command(IDC_FOCUS_DURATION_DEC);
            }
            HitTarget::FocusInc => {
                self.dispatch_wm_command(IDC_FOCUS_DURATION_INC);
            }
            HitTarget::FocusStartStop => {
                self.dispatch_wm_command(IDC_FOCUS_START_BTN);
            }
            HitTarget::CalCollapseToggle => {
                self.dispatch_wm_command(IDC_CAL_COLLAPSE_BTN);
            }
            HitTarget::CalPrevMonth => {
                self.dispatch_wm_command(IDC_CAL_PREV_MONTH);
            }
            HitTarget::CalNextMonth => {
                self.dispatch_wm_command(IDC_CAL_NEXT_MONTH);
            }
            HitTarget::CalToday => {
                self.dispatch_wm_command(IDC_CAL_TODAY_BTN);
            }
            HitTarget::CalDayCell(date) => {
                self.calendar.select_date(date);
                self.sync_dialog_trees();
            }
        }
        Some(target)
    }

    pub fn handle_right_click(&mut self, x: i32, y: i32) -> Option<ContextMenuKind> {
        let target = self.hit_test(x, y)?;
        let kind = match target {
            HitTarget::TileToggle(t) | HitTarget::TileChevron(t) => ContextMenuKind::Tile(t),
            HitTarget::NotifCard(id) | HitTarget::NotifDismissBtn(id) => {
                self.selected_notification_id = Some(id);
                ContextMenuKind::Notification(id)
            }
            HitTarget::VolumeMute | HitTarget::VolumeTrack | HitTarget::VolumeOutputChevron => {
                ContextMenuKind::Volume
            }
            HitTarget::CalCollapseToggle
            | HitTarget::CalPrevMonth
            | HitTarget::CalNextMonth
            | HitTarget::CalToday
            | HitTarget::CalDayCell(_) => ContextMenuKind::Calendar,
            _ => return None,
        };
        self.active_context_menu = Some(ActiveContextMenu {
            kind,
            anchor_x: x,
            anchor_y: y,
        });
        Some(kind)
    }

    // -----------------------------------------------------------------------
    // WinUI 3 Acrylic + uxtheme RGBA32 Software Renderer
    // -----------------------------------------------------------------------

    /// Renders the active `RecompDialogTree` directly via Win32 dialog tree renderer.
    pub fn render_active_dialog_tree_rgba32(&self) -> Vec<u8> {
        let bg = if self.dark_mode {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            [0xF3, 0xF3, 0xF3, 0xFF]
        };
        let tree = self.active_dialog_tree();
        let w = (tree.client_size.w.max(320)) as u32;
        let h = (tree.client_size.h.max(300)) as u32;
        tree.render_rgba32(w, h, bg)
    }

    /// Renders the full Windows 11 Quick Settings / Notification Center flyout(s) to RGBA32.
    pub fn render_rgba32(&self) -> Vec<u8> {
        let w = self.viewport_w as usize;
        let h = self.viewport_h as usize;
        let mut buf = vec![0u8; w * h * 4];
        let pal = Win11FlyoutPalette::for_mode(self.dark_mode, self.night_light);

        // Backdrop (subtle Win11 wallpaper/acrylic canvas).
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: w as i32,
                h: h as i32,
            },
            pal.backdrop,
        );

        if !self.flyout_open {
            return buf;
        }

        let (qs_opt, nc_opt) = self.layouts_for_viewport();
        if let Some(qs) = qs_opt {
            self.render_qs_panel(&mut buf, w, h, &qs, &pal);
        }
        if let Some(nc) = nc_opt {
            self.render_notif_panel(&mut buf, w, h, &nc, &pal);
        }
        if let Some(ref menu) = self.active_context_menu {
            self.render_context_menu(&mut buf, w, h, menu, &pal);
        }

        buf
    }

    fn render_context_menu(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        menu: &ActiveContextMenu,
        pal: &Win11FlyoutPalette,
    ) {
        let items: &[RecompMenuItem] = match menu.kind {
            ContextMenuKind::Tile(_) => MENU_TILE_CONTEXT,
            ContextMenuKind::Notification(_) => MENU_NOTIFICATION_CONTEXT,
            ContextMenuKind::Volume => MENU_VOLUME_CONTEXT,
            ContextMenuKind::Calendar => MENU_CALENDAR_CONTEXT,
        };
        let row_h = 26;
        let sep_h = 9;
        let pad_y = 5;
        let mut menu_w = 186i32;
        let mut menu_h = pad_y * 2;
        for item in items {
            if item.flags & MF_SEPARATOR != 0 {
                menu_h += sep_h;
            } else {
                let tw = measure_text_px(item.text, TextStyle::regular(11.0));
                menu_w = menu_w.max(tw + 38);
                menu_h += row_h;
            }
        }
        let max_x = (w as i32 - menu_w - 6).max(4);
        let max_y = (h as i32 - menu_h - 6).max(4);
        let rect = PxRect {
            x: menu.anchor_x.clamp(4, max_x),
            y: menu.anchor_y.clamp(4, max_y),
            w: menu_w,
            h: menu_h,
        };

        draw_flyout_shadow(buf, w, h, rect, 8);
        fill_rounded_rect_gradient(buf, w, h, rect, 8, pal.surface_top, pal.surface_bot);
        stroke_rounded_rect(buf, w, h, rect, 8, pal.border);

        let mut cy = rect.y + pad_y;
        for item in items {
            if item.flags & MF_SEPARATOR != 0 {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: rect.x + 8,
                        y: cy + sep_h / 2,
                        w: rect.w - 16,
                        h: 1,
                    },
                    pal.divider,
                );
                cy += sep_h;
            } else {
                draw_text_rgba32(
                    buf,
                    w,
                    rect.x + 12,
                    cy + 7,
                    item.text,
                    pal.text_primary,
                    TextStyle::regular(11.0),
                    rect.x + rect.w - 22,
                );
                if item.flags & MF_POPUP != 0 {
                    draw_chevron_right(
                        buf,
                        w,
                        h,
                        rect.x + rect.w - 13,
                        cy + row_h / 2,
                        3,
                        pal.text_secondary,
                    );
                }
                cy += row_h;
            }
        }
    }

    fn render_qs_panel(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        qs: &QuickSettingsLayout,
        pal: &Win11FlyoutPalette,
    ) {
        // Win11 elevation shadow + Acrylic rounded card + top specular highlight.
        draw_flyout_shadow(buf, w, h, qs.panel, 12);
        fill_rounded_rect_gradient(buf, w, h, qs.panel, 12, pal.surface_top, pal.surface_bot);
        draw_top_specular(buf, w, h, qs.panel, 12, pal.specular_top);

        // Footer shaded strip (bottom-rounded inside outer 1px border so corners stay crisp).
        let footer_inner = PxRect {
            x: qs.footer.x + 1,
            y: qs.footer.y,
            w: qs.footer.w - 2,
            h: qs.footer.h - 1,
        };
        fill_bottom_rounded_rect(buf, w, h, footer_inner, 11, pal.footer_bg);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: qs.footer.x + 1,
                y: qs.footer.y,
                w: qs.footer.w - 2,
                h: 1,
            },
            pal.divider,
        );

        // Crisp 1px rounded outer border drawn over panel and footer seam.
        stroke_rounded_rect(buf, w, h, qs.panel, 12, pal.border);

        match self.subpage {
            QuickSettingsSubPage::Main => {
                // Quick action tiles (3x2).
                for &(kind, main_r, chev_opt) in &qs.tiles {
                    let active = self.tile_is_active(kind);
                    let is_hot = self.hovered == Some(HitTarget::TileToggle(kind));
                    let chev_hot = self.hovered == Some(HitTarget::TileChevron(kind));
                    let tile_bg = if active {
                        if is_hot {
                            pal.accent_hover
                        } else {
                            pal.accent
                        }
                    } else if is_hot {
                        pal.tile_hover
                    } else {
                        pal.tile_idle
                    };
                    let glyph_fg = if active { pal.accent_fg } else { pal.text_primary };

                    let full_r = if let Some(cr) = chev_opt {
                        PxRect {
                            x: main_r.x,
                            y: main_r.y,
                            w: main_r.w + cr.w,
                            h: main_r.h,
                        }
                    } else {
                        main_r
                    };

                    fill_rounded_rect(buf, w, h, full_r, 6, tile_bg);

                    if let Some(cr) = chev_opt {
                        if chev_hot {
                            let chev_bg = if active {
                                pal.accent_hover
                            } else {
                                pal.tile_hover
                            };
                            fill_right_rounded_rect(buf, w, h, cr, 6, chev_bg);
                        }
                        let split_div = if active {
                            if self.dark_mode {
                                [0x00, 0x00, 0x00, 0x38]
                            } else {
                                [0xFF, 0xFF, 0xFF, 0x48]
                            }
                        } else {
                            pal.divider
                        };
                        for y in (cr.y + 8)..(cr.y + cr.h - 8) {
                            blend_pixel(buf, w, h, cr.x, y, split_div);
                        }
                        draw_chevron_right(
                            buf,
                            w,
                            h,
                            cr.x + cr.w / 2,
                            cr.y + cr.h / 2,
                            3,
                            glyph_fg,
                        );
                    }

                    // Subtle top elevation sheen + crisp 1px rounded tile border.
                    if !active {
                        draw_top_specular(buf, w, h, full_r, 6, pal.specular_top);
                    }
                    let tile_outline = if self.editing_tiles {
                        pal.accent
                    } else if active {
                        pal.accent_border
                    } else {
                        pal.tile_border
                    };
                    stroke_rounded_rect(buf, w, h, full_r, 6, tile_outline);

                    // Edit mode pin-remove badge in top-right corner of each tile.
                    if self.editing_tiles {
                        let badge = PxRect {
                            x: full_r.x + full_r.w - 13,
                            y: full_r.y + 3,
                            w: 10,
                            h: 10,
                        };
                        fill_rounded_rect(buf, w, h, badge, 5, pal.surface_top);
                        stroke_rounded_rect(buf, w, h, badge, 5, pal.border);
                        fill_rect(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: badge.x + 2,
                                y: badge.y + 5,
                                w: 6,
                                h: 1,
                            },
                            pal.text_primary,
                        );
                    }

                    // Authentic Win11 Fluent vector glyph centered inside tile pill.
                    draw_tile_glyph(buf, w, h, main_r, kind, glyph_fg, active);

                    // Caption under tile (Win11 places label below the 56px pill).
                    let label = kind.label();
                    let lw = measure_text_px(label, TextStyle::regular(11.0));
                    let lx = full_r.x + ((full_r.w - lw) / 2).max(0);
                    let ly = full_r.y + full_r.h + 4;
                    draw_text_rgba32(
                        buf,
                        w,
                        lx,
                        ly,
                        label,
                        pal.text_primary,
                        TextStyle::regular(11.0),
                        full_r.x + full_r.w,
                    );
                }

                // Brightness slider row.
                draw_sun_glyph(buf, w, h, qs.brightness_icon, pal.text_primary);
                draw_win11_slider(
                    buf,
                    w,
                    h,
                    qs.brightness_track,
                    self.brightness,
                    self.hovered == Some(HitTarget::BrightnessTrack),
                    self.dragging_slider == Some(HitTarget::BrightnessTrack),
                    pal,
                );
                let bright_txt = format!("{}%", self.brightness);
                let bw = measure_text_px(&bright_txt, TextStyle::regular(11.0));
                draw_text_rgba32(
                    buf,
                    w,
                    qs.brightness_label.x + (qs.brightness_label.w - bw).max(0),
                    qs.brightness_label.y + 3,
                    &bright_txt,
                    pal.text_secondary,
                    TextStyle::regular(11.0),
                    qs.brightness_label.x + qs.brightness_label.w,
                );

                // Volume slider row.
                let mute_hot = self.hovered == Some(HitTarget::VolumeMute);
                draw_fluent_icon_btn(buf, w, h, qs.volume_mute, mute_hot, self.muted, pal);
                draw_speaker_glyph(
                    buf,
                    w,
                    h,
                    qs.volume_mute,
                    self.volume,
                    self.muted,
                    if self.muted {
                        pal.text_secondary
                    } else {
                        pal.text_primary
                    },
                );

                draw_win11_slider(
                    buf,
                    w,
                    h,
                    qs.volume_track,
                    self.effective_volume(),
                    self.hovered == Some(HitTarget::VolumeTrack),
                    self.dragging_slider == Some(HitTarget::VolumeTrack),
                    pal,
                );
                let vol_txt = if self.muted {
                    "Mute".to_string()
                } else {
                    format!("{}%", self.volume)
                };
                let vw = measure_text_px(&vol_txt, TextStyle::regular(11.0));
                draw_text_rgba32(
                    buf,
                    w,
                    qs.volume_label.x + (qs.volume_label.w - vw).max(0),
                    qs.volume_label.y + 3,
                    &vol_txt,
                    pal.text_secondary,
                    TextStyle::regular(11.0),
                    qs.volume_label.x + qs.volume_label.w,
                );

                let out_hot = self.hovered == Some(HitTarget::VolumeOutputChevron);
                draw_fluent_icon_btn(buf, w, h, qs.volume_output, out_hot, false, pal);
                draw_audio_output_glyph(buf, w, h, qs.volume_output, pal.text_primary);

                // Media transport strip.
                fill_rounded_rect(buf, w, h, qs.media_strip, 8, pal.card_bg);
                stroke_rounded_rect(buf, w, h, qs.media_strip, 8, pal.tile_border);
                let art_r = PxRect {
                    x: qs.media_strip.x + 8,
                    y: qs.media_strip.y + 8,
                    w: 28,
                    h: 28,
                };
                fill_rounded_rect(buf, w, h, art_r, 6, pal.accent);
                draw_music_note_glyph(buf, w, h, art_r, pal.accent_fg);

                draw_text_rgba32(
                    buf,
                    w,
                    art_r.x + art_r.w + 8,
                    qs.media_strip.y + 8,
                    &self.media.title,
                    pal.text_primary,
                    TextStyle::bold(11.0),
                    qs.media_prev.x - 6,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    art_r.x + art_r.w + 8,
                    qs.media_strip.y + 24,
                    &self.media.artist,
                    pal.text_secondary,
                    TextStyle::regular(10.0),
                    qs.media_prev.x - 6,
                );

                let prev_hot = self.hovered == Some(HitTarget::MediaPrev);
                draw_fluent_icon_btn(buf, w, h, qs.media_prev, prev_hot, false, pal);
                draw_media_prev_glyph(buf, w, h, qs.media_prev, pal.text_primary);

                let play_hot = self.hovered == Some(HitTarget::MediaPlayPause);
                draw_fluent_icon_btn(buf, w, h, qs.media_play, play_hot, self.media.playing, pal);
                draw_media_play_pause_glyph(
                    buf,
                    w,
                    h,
                    qs.media_play,
                    self.media.playing,
                    pal.text_primary,
                );

                let next_hot = self.hovered == Some(HitTarget::MediaNext);
                draw_fluent_icon_btn(buf, w, h, qs.media_next, next_hot, false, pal);
                draw_media_next_glyph(buf, w, h, qs.media_next, pal.text_primary);

                // Footer battery icon + percentage + edit (pencil) + settings (gear).
                let bat_icon = PxRect {
                    x: qs.footer.x + 16,
                    y: qs.footer.y + 17,
                    w: 22,
                    h: 13,
                };
                draw_battery_glyph(
                    buf,
                    w,
                    h,
                    bat_icon,
                    self.battery_pct,
                    self.battery_charging,
                    self.energy_saver,
                    pal,
                );
                let bat_str = format!("{}%", self.battery_pct);
                draw_theme_text_rgba32(
                    buf,
                    w,
                    ThemeEra::Win11WinUi3,
                    ControlState::Normal,
                    bat_icon.x + bat_icon.w + 8,
                    qs.footer.y + 17,
                    &bat_str,
                    Some(pal.text_primary),
                    qs.footer_edit.x - 8,
                );

                let edit_hot = self.hovered == Some(HitTarget::FooterEditTiles);
                draw_fluent_icon_btn(buf, w, h, qs.footer_edit, edit_hot, self.editing_tiles, pal);
                draw_pencil_glyph(
                    buf,
                    w,
                    h,
                    qs.footer_edit,
                    if self.editing_tiles {
                        pal.accent
                    } else {
                        pal.text_primary
                    },
                );

                let set_hot = self.hovered == Some(HitTarget::FooterAllSettings);
                draw_fluent_icon_btn(buf, w, h, qs.footer_settings, set_hot, false, pal);
                draw_gear_glyph(buf, w, h, qs.footer_settings, pal.text_primary);
            }
            QuickSettingsSubPage::Wifi
            | QuickSettingsSubPage::Bluetooth
            | QuickSettingsSubPage::AudioOutput => {
                self.render_qs_subpage(buf, w, h, qs, pal);
            }
        }
    }

    fn render_qs_subpage(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        qs: &QuickSettingsLayout,
        pal: &Win11FlyoutPalette,
    ) {
        let back_hot = self.hovered == Some(HitTarget::SubPageBack);
        draw_fluent_icon_btn(buf, w, h, qs.subpage_back, back_hot, false, pal);
        draw_back_arrow_glyph(buf, w, h, qs.subpage_back, pal.text_primary);

        let title = match self.subpage {
            QuickSettingsSubPage::Wifi => "Wi-Fi",
            QuickSettingsSubPage::Bluetooth => "Bluetooth",
            QuickSettingsSubPage::AudioOutput => "Select sound output",
            QuickSettingsSubPage::Main => "",
        };
        draw_text_rgba32(
            buf,
            w,
            qs.subpage_back.x + qs.subpage_back.w + 10,
            qs.subpage_back.y + 6,
            title,
            pal.text_primary,
            TextStyle::bold(13.0),
            qs.subpage_master.x - 8,
        );

        // Header divider under back/title bar.
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: qs.panel.x + 1,
                y: qs.panel.y + 48,
                w: qs.panel.w - 2,
                h: 1,
            },
            pal.divider,
        );

        // Authentic WinUI 3 ToggleSwitch pill with circular knob for Wi-Fi / Bluetooth.
        if self.subpage != QuickSettingsSubPage::AudioOutput {
            let master_on = match self.subpage {
                QuickSettingsSubPage::Wifi => self.wifi_enabled,
                QuickSettingsSubPage::Bluetooth => self.bluetooth_enabled,
                _ => false,
            };
            let master_hot = self.hovered == Some(HitTarget::SubPageMasterToggle);
            let switch_r = PxRect {
                x: qs.subpage_master.x + 4,
                y: qs.subpage_master.y + 4,
                w: 40,
                h: 20,
            };
            draw_win11_toggle_switch(buf, w, h, switch_r, master_on, master_hot, pal);
        }

        for (idx, row_r) in qs.subpage_rows.iter().enumerate() {
            let row_hot = self.hovered == Some(HitTarget::SubPageListRow(idx));
            let (name, sub, active, right_badge) = match self.subpage {
                QuickSettingsSubPage::Wifi => {
                    let net = &self.wifi_networks[idx];
                    let sub_txt = if net.connected {
                        if net.secured {
                            "Connected, secured"
                        } else {
                            "Connected, open"
                        }
                    } else {
                        net.band
                    };
                    (net.ssid.as_str(), sub_txt, net.connected, None)
                }
                QuickSettingsSubPage::Bluetooth => {
                    let dev = &self.bt_devices[idx];
                    let badge = dev.battery_pct.map(|p| format!("{}%", p));
                    (
                        dev.name.as_str(),
                        if dev.connected {
                            "Connected"
                        } else {
                            dev.category
                        },
                        dev.connected,
                        badge,
                    )
                }
                QuickSettingsSubPage::AudioOutput => {
                    let dev = &self.audio_devices[idx];
                    (
                        dev.name.as_str(),
                        if dev.active { "Active" } else { dev.kind },
                        dev.active,
                        None,
                    )
                }
                QuickSettingsSubPage::Main => ("", "", false, None),
            };

            let row_bg = if active || row_hot {
                pal.tile_hover
            } else {
                pal.card_bg
            };
            fill_rounded_rect(buf, w, h, *row_r, 6, row_bg);
            stroke_rounded_rect(
                buf,
                w,
                h,
                *row_r,
                6,
                if active { pal.accent_border } else { pal.tile_border },
            );

            if active {
                fill_rounded_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: row_r.x + 3,
                        y: row_r.y + 10,
                        w: 3,
                        h: row_r.h - 20,
                    },
                    2,
                    pal.accent,
                );
            }

            // Leading icon column (24px).
            let icon_r = PxRect {
                x: row_r.x + 10,
                y: row_r.y + (row_r.h - 20) / 2,
                w: 20,
                h: 20,
            };
            let icon_fg = if active { pal.accent } else { pal.text_primary };
            match self.subpage {
                QuickSettingsSubPage::Wifi => {
                    let net = &self.wifi_networks[idx];
                    draw_wifi_signal_bars(
                        buf,
                        w,
                        h,
                        icon_r,
                        net.signal_bars,
                        net.secured,
                        icon_fg,
                        pal.text_muted,
                    );
                }
                QuickSettingsSubPage::Bluetooth => {
                    draw_tile_glyph(buf, w, h, icon_r, QuickTileKind::Bluetooth, icon_fg, active);
                }
                QuickSettingsSubPage::AudioOutput => {
                    draw_speaker_glyph(buf, w, h, icon_r, 80, false, icon_fg);
                }
                QuickSettingsSubPage::Main => {}
            }

            let text_right = if right_badge.is_some() {
                row_r.x + row_r.w - 48
            } else {
                row_r.x + row_r.w - 10
            };
            draw_text_rgba32(
                buf,
                w,
                row_r.x + 36,
                row_r.y + 8,
                name,
                pal.text_primary,
                TextStyle::bold(11.0),
                text_right,
            );
            draw_text_rgba32(
                buf,
                w,
                row_r.x + 36,
                row_r.y + 24,
                sub,
                pal.text_secondary,
                TextStyle::regular(10.0),
                text_right,
            );

            if let Some(badge) = right_badge {
                let bw = measure_text_px(&badge, TextStyle::regular(10.0));
                let badge_r = PxRect {
                    x: row_r.x + row_r.w - bw - 18,
                    y: row_r.y + 13,
                    w: bw + 10,
                    h: 18,
                };
                fill_rounded_rect(buf, w, h, badge_r, 4, pal.tile_idle);
                stroke_rounded_rect(buf, w, h, badge_r, 4, pal.tile_border);
                draw_text_rgba32(
                    buf,
                    w,
                    badge_r.x + 5,
                    badge_r.y + 4,
                    &badge,
                    pal.text_secondary,
                    TextStyle::regular(10.0),
                    badge_r.x + badge_r.w - 2,
                );
            }
        }

        // Sub-page footer buttons with crisp Win11 pill styling and hover state.
        let primary_lbl = match self.subpage {
            QuickSettingsSubPage::AudioOutput => {
                if self.spatial_audio == SpatialAudioMode::WindowsSonic {
                    "Sonic: On"
                } else {
                    "Sonic: Off"
                }
            }
            _ => "Connect",
        };
        draw_fluent_pill_btn(
            buf,
            w,
            h,
            qs.subpage_primary_btn,
            primary_lbl,
            true,
            self.hovered == Some(HitTarget::SubPagePrimaryBtn),
            pal,
        );
        if self.subpage != QuickSettingsSubPage::AudioOutput {
            let sec_lbl = if self.subpage == QuickSettingsSubPage::Bluetooth {
                "Scan"
            } else {
                "Refresh"
            };
            draw_fluent_pill_btn(
                buf,
                w,
                h,
                qs.subpage_secondary_btn,
                sec_lbl,
                false,
                self.hovered == Some(HitTarget::SubPageSecondaryBtn),
                pal,
            );
        }
        draw_fluent_pill_btn(
            buf,
            w,
            h,
            qs.subpage_more_btn,
            "More settings",
            false,
            self.hovered == Some(HitTarget::SubPageMoreSettings),
            pal,
        );
    }

    fn render_notif_panel(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        nc: &NotificationCenterLayout,
        pal: &Win11FlyoutPalette,
    ) {
        // Notification panel surface with elevation shadow and Acrylic gradient.
        draw_flyout_shadow(buf, w, h, nc.notif_panel, 12);
        fill_rounded_rect_gradient(
            buf,
            w,
            h,
            nc.notif_panel,
            12,
            pal.surface_top,
            pal.surface_bot,
        );
        draw_top_specular(buf, w, h, nc.notif_panel, 12, pal.specular_top);
        stroke_rounded_rect(buf, w, h, nc.notif_panel, 12, pal.border);

        draw_text_rgba32(
            buf,
            w,
            nc.notif_panel.x + 16,
            nc.notif_panel.y + 18,
            "Notifications",
            pal.text_primary,
            TextStyle::bold(13.0),
            nc.dnd_btn.x - 8,
        );

        // DND pill button (crescent moon / Zzz) + Clear all Fluent pill button.
        let dnd_hot = self.hovered == Some(HitTarget::NotifDndToggle);
        let dnd_bg = if self.do_not_disturb {
            if dnd_hot {
                pal.accent_hover
            } else {
                pal.accent
            }
        } else if dnd_hot {
            pal.tile_hover
        } else {
            pal.tile_idle
        };
        let dnd_fg = if self.do_not_disturb {
            pal.accent_fg
        } else {
            pal.text_primary
        };
        fill_rounded_rect(buf, w, h, nc.dnd_btn, 6, dnd_bg);
        stroke_rounded_rect(
            buf,
            w,
            h,
            nc.dnd_btn,
            6,
            if self.do_not_disturb {
                pal.accent_border
            } else {
                pal.tile_border
            },
        );
        draw_dnd_glyph(buf, w, h, nc.dnd_btn, dnd_fg, self.do_not_disturb);

        draw_fluent_pill_btn(
            buf,
            w,
            h,
            nc.clear_all_btn,
            "Clear all",
            false,
            self.hovered == Some(HitTarget::NotifClearAll),
            pal,
        );

        if self.notifications.is_empty() {
            let empty_txt = "No new notifications";
            let ew = measure_text_px(empty_txt, TextStyle::regular(12.0));
            let ex = nc.notif_panel.x + (nc.notif_panel.w - ew) / 2;
            draw_text_rgba32(
                buf,
                w,
                ex,
                nc.notif_panel.y + 108,
                empty_txt,
                pal.text_secondary,
                TextStyle::regular(12.0),
                nc.notif_panel.x + nc.notif_panel.w - 16,
            );
        } else {
            for &(id, card_r, dismiss_r) in &nc.notif_cards {
                if let Some(item) = self.notifications.iter().find(|n| n.id == id) {
                    let selected = self.selected_notification_id == Some(id);
                    let card_hot = self.hovered == Some(HitTarget::NotifCard(id));
                    let card_bg = if selected || card_hot {
                        pal.tile_hover
                    } else {
                        pal.card_bg
                    };
                    fill_rounded_rect(buf, w, h, card_r, 8, card_bg);
                    stroke_rounded_rect(
                        buf,
                        w,
                        h,
                        card_r,
                        8,
                        if selected {
                            pal.accent_border
                        } else {
                            pal.tile_border
                        },
                    );

                    // Left priority accent indicator for High / Urgent notifications.
                    match item.priority {
                        NotificationPriority::Urgent => {
                            fill_rounded_rect(
                                buf,
                                w,
                                h,
                                PxRect {
                                    x: card_r.x + 3,
                                    y: card_r.y + 10,
                                    w: 3,
                                    h: card_r.h - 20,
                                },
                                2,
                                pal.battery_low,
                            );
                        }
                        NotificationPriority::High => {
                            fill_rounded_rect(
                                buf,
                                w,
                                h,
                                PxRect {
                                    x: card_r.x + 3,
                                    y: card_r.y + 10,
                                    w: 3,
                                    h: card_r.h - 20,
                                },
                                2,
                                pal.accent,
                            );
                        }
                        NotificationPriority::Normal => {}
                    }

                    // Small app badge dot + app name + right-aligned timestamp.
                    fill_circle(buf, w, h, card_r.x + 14, card_r.y + 13, 3, pal.accent);
                    let ts_w = measure_text_px(&item.timestamp, TextStyle::regular(9.0));
                    let ts_x = dismiss_r.x - ts_w - 8;
                    draw_text_rgba32(
                        buf,
                        w,
                        card_r.x + 22,
                        card_r.y + 8,
                        &item.app_name,
                        pal.text_secondary,
                        TextStyle::regular(10.0),
                        ts_x - 4,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        ts_x,
                        card_r.y + 9,
                        &item.timestamp,
                        pal.text_muted,
                        TextStyle::regular(9.0),
                        dismiss_r.x - 4,
                    );

                    draw_text_rgba32(
                        buf,
                        w,
                        card_r.x + 12,
                        card_r.y + 24,
                        &item.title,
                        pal.text_primary,
                        TextStyle::bold(11.0),
                        card_r.x + card_r.w - 10,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        card_r.x + 12,
                        card_r.y + 42,
                        &item.body,
                        pal.text_secondary,
                        TextStyle::regular(10.0),
                        card_r.x + card_r.w - 10,
                    );

                    let dis_hot = self.hovered == Some(HitTarget::NotifDismissBtn(id));
                    if dis_hot {
                        fill_rounded_rect(buf, w, h, dismiss_r, 4, pal.tile_idle);
                        stroke_rounded_rect(buf, w, h, dismiss_r, 4, pal.tile_border);
                    }
                    draw_close_x_glyph(
                        buf,
                        w,
                        h,
                        dismiss_r,
                        if dis_hot {
                            pal.text_primary
                        } else {
                            pal.text_secondary
                        },
                    );
                }
            }
        }

        // Calendar + Focus panel surface with elevation shadow and Acrylic gradient.
        draw_flyout_shadow(buf, w, h, nc.cal_panel, 12);
        fill_rounded_rect_gradient(buf, w, h, nc.cal_panel, 12, pal.surface_top, pal.surface_bot);
        draw_top_specular(buf, w, h, nc.cal_panel, 12, pal.specular_top);

        // Focus session bottom-rounded footer strip (inset inside outer 1px border).
        let focus_inner = PxRect {
            x: nc.focus_bar.x + 1,
            y: nc.focus_bar.y,
            w: nc.focus_bar.w - 2,
            h: nc.focus_bar.h - 1,
        };
        fill_bottom_rounded_rect(buf, w, h, focus_inner, 11, pal.footer_bg);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: nc.focus_bar.x + 1,
                y: nc.focus_bar.y,
                w: nc.focus_bar.w - 2,
                h: 1,
            },
            pal.divider,
        );

        // Crisp 1px outer border over Calendar + Focus panel.
        stroke_rounded_rect(buf, w, h, nc.cal_panel, 12, pal.border);

        let full_date = self.calendar.header_full_date();
        draw_text_rgba32(
            buf,
            w,
            nc.cal_panel.x + 16,
            nc.cal_panel.y + 18,
            &full_date,
            pal.text_primary,
            TextStyle::bold(13.0),
            nc.cal_collapse_btn.x - 8,
        );
        let col_hot = self.hovered == Some(HitTarget::CalCollapseToggle);
        draw_fluent_icon_btn(buf, w, h, nc.cal_collapse_btn, col_hot, false, pal);
        draw_chevron_vertical(
            buf,
            w,
            h,
            nc.cal_collapse_btn.x + nc.cal_collapse_btn.w / 2,
            nc.cal_collapse_btn.y + nc.cal_collapse_btn.h / 2,
            3,
            self.calendar.collapsed,
            pal.text_primary,
        );

        if !self.calendar.collapsed {
            // 1px header divider below full date row (Win11 Calendar flyout chrome).
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: nc.cal_panel.x + 1,
                    y: nc.cal_panel.y + 42,
                    w: nc.cal_panel.w - 2,
                    h: 1,
                },
                pal.divider,
            );

            let month_lbl = self.calendar.month_year_label();
            draw_text_rgba32(
                buf,
                w,
                nc.cal_panel.x + 16,
                nc.cal_panel.y + 53,
                &month_lbl,
                pal.text_primary,
                TextStyle::bold(12.0),
                nc.cal_today_btn.x - 8,
            );

            draw_fluent_pill_btn(
                buf,
                w,
                h,
                nc.cal_today_btn,
                "Today",
                false,
                self.hovered == Some(HitTarget::CalToday),
                pal,
            );

            let prev_hot = self.hovered == Some(HitTarget::CalPrevMonth);
            draw_fluent_icon_btn(buf, w, h, nc.cal_prev_btn, prev_hot, false, pal);
            draw_chevron_vertical(
                buf,
                w,
                h,
                nc.cal_prev_btn.x + nc.cal_prev_btn.w / 2,
                nc.cal_prev_btn.y + nc.cal_prev_btn.h / 2,
                3,
                true,
                pal.text_primary,
            );

            let next_hot = self.hovered == Some(HitTarget::CalNextMonth);
            draw_fluent_icon_btn(buf, w, h, nc.cal_next_btn, next_hot, false, pal);
            draw_chevron_vertical(
                buf,
                w,
                h,
                nc.cal_next_btn.x + nc.cal_next_btn.w / 2,
                nc.cal_next_btn.y + nc.cal_next_btn.h / 2,
                3,
                false,
                pal.text_primary,
            );

            // Day-of-week header row, centered per column.
            const DOW: [&str; 7] = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
            let cell_w = (nc.cal_panel.w - 32) / 7;
            for (i, d) in DOW.iter().enumerate() {
                let dw = measure_text_px(d, TextStyle::bold(10.0));
                let col_x = nc.cal_panel.x + 16 + (i as i32) * cell_w;
                draw_text_rgba32(
                    buf,
                    w,
                    col_x + ((cell_w - dw) / 2).max(0),
                    nc.cal_panel.y + 78,
                    d,
                    pal.text_secondary,
                    TextStyle::bold(10.0),
                    col_x + cell_w,
                );
            }

            let grid = self.calendar.build_grid();
            for ((_, r), cell) in nc.cal_cells.iter().zip(grid.iter()) {
                let cx = r.x + r.w / 2;
                let cy = r.y + r.h / 2;
                let dia = (r.h - 2).min(r.w - 4).max(18);
                let pill_r = PxRect {
                    x: cx - dia / 2,
                    y: cy - dia / 2,
                    w: dia,
                    h: dia,
                };
                let is_hot = self.hovered == Some(HitTarget::CalDayCell(cell.date));
                if cell.is_today {
                    fill_rounded_rect(
                        buf,
                        w,
                        h,
                        pill_r,
                        dia / 2,
                        if is_hot { pal.accent_hover } else { pal.accent },
                    );
                } else if is_hot {
                    fill_rounded_rect(buf, w, h, pill_r, dia / 2, pal.tile_hover);
                }
                if cell.is_selected && !cell.is_today {
                    stroke_rounded_rect(buf, w, h, pill_r, dia / 2, pal.accent);
                } else if cell.is_selected && cell.is_today {
                    let inner_ring = PxRect {
                        x: pill_r.x + 2,
                        y: pill_r.y + 2,
                        w: pill_r.w - 4,
                        h: pill_r.h - 4,
                    };
                    stroke_rounded_rect(buf, w, h, inner_ring, (dia - 4) / 2, pal.accent_fg);
                }

                let day_txt = format!("{}", cell.date.day);
                let style = if cell.is_today {
                    TextStyle::bold(11.0)
                } else {
                    TextStyle::regular(11.0)
                };
                let fg = if cell.is_today {
                    pal.accent_fg
                } else if cell.in_current_month {
                    pal.text_primary
                } else {
                    pal.text_muted
                };
                let tw = measure_text_px(&day_txt, style);
                draw_text_rgba32(
                    buf,
                    w,
                    cx - tw / 2,
                    r.y + 7,
                    &day_txt,
                    fg,
                    style,
                    r.x + r.w - 2,
                );
            }
        }

        // Focus session footer controls.
        let dec_hot = self.hovered == Some(HitTarget::FocusDec);
        draw_fluent_icon_btn(buf, w, h, nc.focus_dec, dec_hot, false, pal);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: nc.focus_dec.x + 9,
                y: nc.focus_dec.y + nc.focus_dec.h / 2,
                w: 10,
                h: 2,
            },
            pal.text_primary,
        );

        let inc_hot = self.hovered == Some(HitTarget::FocusInc);
        draw_fluent_icon_btn(buf, w, h, nc.focus_inc, inc_hot, false, pal);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: nc.focus_inc.x + 9,
                y: nc.focus_inc.y + nc.focus_inc.h / 2,
                w: 10,
                h: 2,
            },
            pal.text_primary,
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: nc.focus_inc.x + nc.focus_inc.w / 2,
                y: nc.focus_inc.y + 9,
                w: 2,
                h: 10,
            },
            pal.text_primary,
        );

        let focus_lbl = self.focus.status_label();
        let fw = measure_text_px(&focus_lbl, TextStyle::regular(11.0));
        let gap_x0 = nc.focus_dec.x + nc.focus_dec.w;
        let gap_w = (nc.focus_inc.x - gap_x0).max(0);
        draw_text_rgba32(
            buf,
            w,
            gap_x0 + ((gap_w - fw) / 2).max(2),
            nc.focus_bar.y + 16,
            &focus_lbl,
            pal.text_primary,
            TextStyle::regular(11.0),
            nc.focus_inc.x - 2,
        );

        draw_fluent_pill_btn(
            buf,
            w,
            h,
            nc.focus_start_btn,
            if self.focus.active { "End" } else { "Focus" },
            !self.focus.active,
            self.hovered == Some(HitTarget::FocusStartStop),
            pal,
        );
    }
}

// ---------------------------------------------------------------------------
// Palette and low-level RGBA32 WinUI 3 Fluent drawing helpers
// ---------------------------------------------------------------------------

struct Win11FlyoutPalette {
    backdrop: [u8; 4],
    surface_top: [u8; 4],
    surface_bot: [u8; 4],
    footer_bg: [u8; 4],
    card_bg: [u8; 4],
    tile_idle: [u8; 4],
    tile_hover: [u8; 4],
    tile_border: [u8; 4],
    border: [u8; 4],
    specular_top: [u8; 4],
    divider: [u8; 4],
    accent: [u8; 4],
    accent_hover: [u8; 4],
    accent_border: [u8; 4],
    accent_fg: [u8; 4],
    text_primary: [u8; 4],
    text_secondary: [u8; 4],
    text_muted: [u8; 4],
    slider_track: [u8; 4],
    slider_thumb: [u8; 4],
    slider_thumb_border: [u8; 4],
    battery_good: [u8; 4],
    battery_warn: [u8; 4],
    battery_low: [u8; 4],
}

impl Win11FlyoutPalette {
    fn for_mode(dark: bool, night_light: bool) -> Self {
        let mut pal = if dark {
            Self {
                backdrop: [0x14, 0x18, 0x20, 0xFF],
                surface_top: [0x29, 0x29, 0x29, 0xFF],
                surface_bot: [0x21, 0x21, 0x21, 0xFF],
                footer_bg: [0x1C, 0x1C, 0x1C, 0xFF],
                card_bg: [0x2C, 0x2C, 0x2C, 0xFF],
                tile_idle: [0x33, 0x33, 0x33, 0xFF],
                tile_hover: [0x3F, 0x3F, 0x3F, 0xFF],
                tile_border: [0x44, 0x44, 0x44, 0xFF],
                border: [0x4A, 0x4A, 0x4A, 0xFF],
                specular_top: [0xFF, 0xFF, 0xFF, 0x16],
                divider: [0x38, 0x38, 0x38, 0xFF],
                accent: [0x60, 0xCD, 0xFF, 0xFF],
                accent_hover: [0x78, 0xD7, 0xFF, 0xFF],
                accent_border: [0x89, 0xDD, 0xFF, 0xFF],
                accent_fg: [0x00, 0x00, 0x00, 0xFF],
                text_primary: [0xFF, 0xFF, 0xFF, 0xFF],
                text_secondary: [0xC5, 0xC5, 0xC5, 0xFF],
                text_muted: [0x7E, 0x7E, 0x7E, 0xFF],
                slider_track: [0x5E, 0x5E, 0x5E, 0xFF],
                slider_thumb: [0x45, 0x45, 0x45, 0xFF],
                slider_thumb_border: [0x60, 0x60, 0x60, 0xFF],
                battery_good: [0x6C, 0xCB, 0x5F, 0xFF],
                battery_warn: [0xFC, 0xE1, 0x00, 0xFF],
                battery_low: [0xFF, 0x99, 0xA4, 0xFF],
            }
        } else {
            Self {
                backdrop: [0xDC, 0xE6, 0xF2, 0xFF],
                surface_top: [0xF7, 0xF7, 0xF7, 0xFF],
                surface_bot: [0xEE, 0xEE, 0xEE, 0xFF],
                footer_bg: [0xE7, 0xE7, 0xE7, 0xFF],
                card_bg: [0xFC, 0xFC, 0xFC, 0xFF],
                tile_idle: [0xFC, 0xFC, 0xFC, 0xFF],
                tile_hover: [0xF0, 0xF0, 0xF0, 0xFF],
                tile_border: [0xD4, 0xD4, 0xD4, 0xFF],
                border: [0xC4, 0xC4, 0xC4, 0xFF],
                specular_top: [0xFF, 0xFF, 0xFF, 0x80],
                divider: [0xDC, 0xDC, 0xDC, 0xFF],
                accent: [0x00, 0x67, 0xC0, 0xFF],
                accent_hover: [0x19, 0x75, 0xC5, 0xFF],
                accent_border: [0x00, 0x54, 0x9E, 0xFF],
                accent_fg: [0xFF, 0xFF, 0xFF, 0xFF],
                text_primary: [0x1A, 0x1A, 0x1A, 0xFF],
                text_secondary: [0x5C, 0x5C, 0x5C, 0xFF],
                text_muted: [0x9A, 0x9A, 0x9A, 0xFF],
                slider_track: [0xB4, 0xB4, 0xB4, 0xFF],
                slider_thumb: [0xFF, 0xFF, 0xFF, 0xFF],
                slider_thumb_border: [0xBD, 0xBD, 0xBD, 0xFF],
                battery_good: [0x0F, 0x7B, 0x0F, 0xFF],
                battery_warn: [0x9D, 0x5D, 0x00, 0xFF],
                battery_low: [0xC4, 0x2B, 0x1C, 0xFF],
            }
        };

        if night_light {
            // Subtle warm amber shift when Night Light is enabled.
            pal.surface_top = warm_tint(pal.surface_top);
            pal.surface_bot = warm_tint(pal.surface_bot);
            pal.footer_bg = warm_tint(pal.footer_bg);
            pal.card_bg = warm_tint(pal.card_bg);
            pal.tile_idle = warm_tint(pal.tile_idle);
        }
        pal
    }
}

fn warm_tint(c: [u8; 4]) -> [u8; 4] {
    [
        c[0].saturating_add(10),
        c[1].saturating_add(2),
        c[2].saturating_sub(14),
        c[3],
    ]
}

fn lerp_u8(a: u8, b: u8, num: i32, den: i32) -> u8 {
    if den <= 0 {
        return a;
    }
    let v = (a as i32) * (den - num) + (b as i32) * num;
    (v / den).clamp(0, 255) as u8
}

fn put_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || (x as usize) >= w || (y as usize) >= h {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    if idx + 4 <= buf.len() {
        buf[idx..idx + 4].copy_from_slice(&rgba);
    }
}

fn blend_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || (x as usize) >= w || (y as usize) >= h {
        return;
    }
    let alpha = rgba[3] as u32;
    if alpha == 0 {
        return;
    }
    if alpha == 255 {
        put_pixel(buf, w, h, x, y, rgba);
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    if idx + 4 <= buf.len() {
        let inv = 255 - alpha;
        let r = ((rgba[0] as u32 * alpha + buf[idx] as u32 * inv) / 255) as u8;
        let g = ((rgba[1] as u32 * alpha + buf[idx + 1] as u32 * inv) / 255) as u8;
        let b = ((rgba[2] as u32 * alpha + buf[idx + 2] as u32 * inv) / 255) as u8;
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
        buf[idx + 3] = 0xFF;
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            put_pixel(buf, w, h, x, y, rgba);
        }
    }
}

fn inside_rounded_rect(r: PxRect, rad: i32, x: i32, y: i32) -> bool {
    let dx = if x < r.x + rad {
        r.x + rad - x
    } else if x >= r.x + r.w - rad {
        x - (r.x + r.w - rad - 1)
    } else {
        0
    };
    let dy = if y < r.y + rad {
        r.y + rad - y
    } else if y >= r.y + r.h - rad {
        y - (r.y + r.h - rad - 1)
    } else {
        0
    };
    dx * dx + dy * dy <= rad * rad
}

fn fill_rounded_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, radius: i32, rgba: [u8; 4]) {
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            if inside_rounded_rect(r, rad, x, y) {
                blend_pixel(buf, w, h, x, y, rgba);
            }
        }
    }
}

fn fill_rounded_rect_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    top: [u8; 4],
    bot: [u8; 4],
) {
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let span = (r.h - 1).max(1);
    for y in y0..y1 {
        let t = (y - r.y).clamp(0, span);
        let row_rgba = [
            lerp_u8(top[0], bot[0], t, span),
            lerp_u8(top[1], bot[1], t, span),
            lerp_u8(top[2], bot[2], t, span),
            0xFF,
        ];
        for x in x0..x1 {
            if inside_rounded_rect(r, rad, x, y) {
                put_pixel(buf, w, h, x, y, row_rgba);
            }
        }
    }
}

fn fill_bottom_rounded_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    rgba: [u8; 4],
) {
    let rad = radius.min(r.w / 2).min(r.h).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            let dy = if y >= r.y + r.h - rad {
                y - (r.y + r.h - rad - 1)
            } else {
                0
            };
            let dx = if dy > 0 {
                if x < r.x + rad {
                    r.x + rad - x
                } else if x >= r.x + r.w - rad {
                    x - (r.x + r.w - rad - 1)
                } else {
                    0
                }
            } else {
                0
            };
            if dx * dx + dy * dy <= rad * rad {
                put_pixel(buf, w, h, x, y, rgba);
            }
        }
    }
}

fn fill_right_rounded_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    rgba: [u8; 4],
) {
    let rad = radius.min(r.w).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            let dx = if x >= r.x + r.w - rad {
                x - (r.x + r.w - rad - 1)
            } else {
                0
            };
            let dy = if dx > 0 {
                if y < r.y + rad {
                    r.y + rad - y
                } else if y >= r.y + r.h - rad {
                    y - (r.y + r.h - rad - 1)
                } else {
                    0
                }
            } else {
                0
            };
            if dx * dx + dy * dy <= rad * rad {
                put_pixel(buf, w, h, x, y, rgba);
            }
        }
    }
}

/// Draws a continuous 1px crisp rounded border including all 4 rounded corner arcs.
fn stroke_rounded_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, radius: i32, rgba: [u8; 4]) {
    if r.w <= 1 || r.h <= 1 {
        return;
    }
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let inner_r = PxRect {
        x: r.x + 1,
        y: r.y + 1,
        w: (r.w - 2).max(0),
        h: (r.h - 2).max(0),
    };
    let inner_rad = (rad - 1).max(0);

    for y in y0..y1 {
        for x in x0..x1 {
            if inside_rounded_rect(r, rad, x, y) {
                let in_inner = x >= inner_r.x
                    && x < inner_r.x + inner_r.w
                    && y >= inner_r.y
                    && y < inner_r.y + inner_r.h
                    && inside_rounded_rect(inner_r, inner_rad, x, y);
                if !in_inner {
                    blend_pixel(buf, w, h, x, y, rgba);
                }
            }
        }
    }
}

fn draw_top_specular(buf: &mut [u8], w: usize, h: usize, r: PxRect, radius: i32, rgba: [u8; 4]) {
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let y = r.y + 1;
    for x in (r.x + rad)..(r.x + r.w - rad) {
        blend_pixel(buf, w, h, x, y, rgba);
    }
}

fn draw_flyout_shadow(buf: &mut [u8], w: usize, h: usize, r: PxRect, radius: i32) {
    for (expand, dy, alpha) in [(5, 6, 12u8), (3, 4, 22u8), (1, 2, 34u8)] {
        let sr = PxRect {
            x: r.x - expand,
            y: r.y - expand + dy,
            w: r.w + expand * 2,
            h: r.h + expand * 2,
        };
        fill_rounded_rect(buf, w, h, sr, radius + expand, [0x00, 0x00, 0x00, alpha]);
    }
}

fn draw_line(
    buf: &mut [u8],
    w: usize,
    h: usize,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    rgba: [u8; 4],
) {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        blend_pixel(buf, w, h, x0, y0, rgba);
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
}

fn fill_circle(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, rad: i32, rgba: [u8; 4]) {
    let r2 = rad * rad;
    for dy in -rad..=rad {
        for dx in -rad..=rad {
            if dx * dx + dy * dy <= r2 {
                blend_pixel(buf, w, h, cx + dx, cy + dy, rgba);
            }
        }
    }
}

fn draw_circle_outline(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    rad: i32,
    rgba: [u8; 4],
) {
    let r_out = rad * rad;
    let r_in = (rad - 1).max(0) * (rad - 1).max(0);
    for dy in -rad..=rad {
        for dx in -rad..=rad {
            let d2 = dx * dx + dy * dy;
            if d2 <= r_out && d2 >= r_in {
                blend_pixel(buf, w, h, cx + dx, cy + dy, rgba);
            }
        }
    }
}

fn draw_fluent_icon_btn(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    hovered: bool,
    active: bool,
    pal: &Win11FlyoutPalette,
) {
    if active {
        fill_rounded_rect(buf, w, h, r, 6, pal.tile_hover);
        stroke_rounded_rect(buf, w, h, r, 6, pal.tile_border);
    } else if hovered {
        fill_rounded_rect(buf, w, h, r, 6, pal.tile_hover);
    }
}

fn draw_fluent_pill_btn(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    label: &str,
    accent: bool,
    hovered: bool,
    pal: &Win11FlyoutPalette,
) {
    let bg = if accent {
        if hovered {
            pal.accent_hover
        } else {
            pal.accent
        }
    } else if hovered {
        pal.tile_hover
    } else {
        pal.tile_idle
    };
    let border = if accent {
        pal.accent_border
    } else {
        pal.tile_border
    };
    let fg = if accent {
        pal.accent_fg
    } else {
        pal.text_primary
    };
    fill_rounded_rect(buf, w, h, r, 5, bg);
    stroke_rounded_rect(buf, w, h, r, 5, border);
    let style = if accent {
        TextStyle::bold(11.0)
    } else {
        TextStyle::regular(11.0)
    };
    let tw = measure_text_px(label, style);
    draw_text_rgba32(
        buf,
        w,
        r.x + ((r.w - tw) / 2).max(2),
        r.y + ((r.h - 12) / 2).max(2),
        label,
        fg,
        style,
        r.x + r.w - 2,
    );
}

fn draw_win11_toggle_switch(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    on: bool,
    hovered: bool,
    pal: &Win11FlyoutPalette,
) {
    let rad = r.h / 2;
    if on {
        fill_rounded_rect(
            buf,
            w,
            h,
            r,
            rad,
            if hovered { pal.accent_hover } else { pal.accent },
        );
        let knob_cx = r.x + r.w - rad;
        let knob_cy = r.y + rad;
        fill_circle(buf, w, h, knob_cx, knob_cy, (rad - 4).max(4), pal.accent_fg);
    } else {
        fill_rounded_rect(
            buf,
            w,
            h,
            r,
            rad,
            if hovered { pal.tile_hover } else { pal.tile_idle },
        );
        stroke_rounded_rect(buf, w, h, r, rad, pal.text_secondary);
        let knob_cx = r.x + rad;
        let knob_cy = r.y + rad;
        fill_circle(
            buf,
            w,
            h,
            knob_cx,
            knob_cy,
            (rad - 4).max(4),
            pal.text_secondary,
        );
    }
}

fn draw_win11_slider(
    buf: &mut [u8],
    w: usize,
    h: usize,
    track: PxRect,
    value_pct: u8,
    hovered: bool,
    dragging: bool,
    pal: &Win11FlyoutPalette,
) {
    let bar_h = 4;
    let bar_y = track.y + (track.h - bar_h) / 2;
    fill_rounded_rect(
        buf,
        w,
        h,
        PxRect {
            x: track.x,
            y: bar_y,
            w: track.w,
            h: bar_h,
        },
        2,
        pal.slider_track,
    );
    let fill_w = (track.w * (value_pct.min(100) as i32)) / 100;
    if fill_w > 0 {
        fill_rounded_rect(
            buf,
            w,
            h,
            PxRect {
                x: track.x,
                y: bar_y,
                w: fill_w,
                h: bar_h,
            },
            2,
            pal.accent,
        );
    }
    let thumb_cx = (track.x + fill_w).clamp(track.x + 8, track.x + track.w - 8);
    let thumb_cy = track.y + track.h / 2;
    // Outer circular thumb with crisp 1px border.
    fill_circle(buf, w, h, thumb_cx, thumb_cy, 9, pal.slider_thumb);
    draw_circle_outline(buf, w, h, thumb_cx, thumb_cy, 9, pal.slider_thumb_border);
    // WinUI 3 inner accent dot scales on hover / drag.
    let dot_rad = if dragging {
        3
    } else if hovered {
        5
    } else {
        4
    };
    fill_circle(buf, w, h, thumb_cx, thumb_cy, dot_rad, pal.accent);
}

fn draw_chevron_right(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    size: i32,
    fg: [u8; 4],
) {
    draw_line(buf, w, h, cx - 1, cy - size, cx + size - 1, cy, fg);
    draw_line(buf, w, h, cx + size - 1, cy, cx - 1, cy + size, fg);
}

fn draw_chevron_vertical(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    size: i32,
    up: bool,
    fg: [u8; 4],
) {
    if up {
        draw_line(buf, w, h, cx - size, cy + 1, cx, cy - size + 1, fg);
        draw_line(buf, w, h, cx, cy - size + 1, cx + size, cy + 1, fg);
    } else {
        draw_line(buf, w, h, cx - size, cy - 1, cx, cy + size - 1, fg);
        draw_line(buf, w, h, cx, cy + size - 1, cx + size, cy - 1, fg);
    }
}

fn draw_back_arrow_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    draw_line(buf, w, h, cx - 5, cy, cx + 5, cy, fg);
    draw_line(buf, w, h, cx - 5, cy, cx - 1, cy - 4, fg);
    draw_line(buf, w, h, cx - 5, cy, cx - 1, cy + 4, fg);
}

fn draw_close_x_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    draw_line(buf, w, h, cx - 3, cy - 3, cx + 3, cy + 3, fg);
    draw_line(buf, w, h, cx + 3, cy - 3, cx - 3, cy + 3, fg);
}

fn draw_sun_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    draw_circle_outline(buf, w, h, cx, cy, 4, fg);
    // 8 crisp radial rays around the sun ring.
    draw_line(buf, w, h, cx, cy - 8, cx, cy - 6, fg);
    draw_line(buf, w, h, cx, cy + 6, cx, cy + 8, fg);
    draw_line(buf, w, h, cx - 8, cy, cx - 6, cy, fg);
    draw_line(buf, w, h, cx + 6, cy, cx + 8, cy, fg);
    draw_line(buf, w, h, cx - 6, cy - 6, cx - 4, cy - 4, fg);
    draw_line(buf, w, h, cx + 4, cy - 4, cx + 6, cy - 6, fg);
    draw_line(buf, w, h, cx - 6, cy + 6, cx - 4, cy + 4, fg);
    draw_line(buf, w, h, cx + 4, cy + 4, cx + 6, cy + 6, fg);
}

fn draw_speaker_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    volume: u8,
    muted: bool,
    fg: [u8; 4],
) {
    let cx = r.x + r.w / 2 - 2;
    let cy = r.y + r.h / 2;
    // Speaker body + cone.
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: cx - 6,
            y: cy - 3,
            w: 4,
            h: 6,
        },
        fg,
    );
    draw_line(buf, w, h, cx - 2, cy - 3, cx + 2, cy - 6, fg);
    draw_line(buf, w, h, cx - 2, cy + 3, cx + 2, cy + 6, fg);
    draw_line(buf, w, h, cx + 2, cy - 6, cx + 2, cy + 6, fg);

    if muted || volume == 0 {
        draw_line(buf, w, h, cx + 5, cy - 3, cx + 10, cy + 3, fg);
        draw_line(buf, w, h, cx + 10, cy - 3, cx + 5, cy + 3, fg);
    } else {
        // 1 to 3 dynamic sound wave arcs.
        let waves = if volume >= 66 {
            3
        } else if volume >= 30 {
            2
        } else {
            1
        };
        for i in 0..waves {
            let off: i32 = 4 + i * 2;
            let span: i32 = 2 + i * 2;
            for dy in -span..=span {
                let curve = if dy.abs() == span { -1 } else { 0 };
                blend_pixel(buf, w, h, cx + off + curve, cy + dy, fg);
            }
        }
    }
}

fn draw_audio_output_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    // Small sound waves on left + crisp chevron on right.
    for dy in -3..=3 {
        blend_pixel(buf, w, h, cx - 5, cy + dy, fg);
    }
    for dy in -5i32..=5i32 {
        if dy.abs() != 5 {
            blend_pixel(buf, w, h, cx - 2, cy + dy, fg);
        }
    }
    draw_chevron_right(buf, w, h, cx + 3, cy, 3, fg);
}

fn draw_music_note_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    draw_line(buf, w, h, cx - 2, cy + 4, cx - 2, cy - 5, fg);
    draw_line(buf, w, h, cx + 4, cy + 2, cx + 4, cy - 6, fg);
    draw_line(buf, w, h, cx - 2, cy - 5, cx + 4, cy - 6, fg);
    fill_circle(buf, w, h, cx - 4, cy + 4, 2, fg);
    fill_circle(buf, w, h, cx + 2, cy + 2, 2, fg);
}

fn draw_media_prev_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: cx - 5,
            y: cy - 4,
            w: 2,
            h: 9,
        },
        fg,
    );
    for dx in 0..=5 {
        let half = dx;
        for dy in -half.min(4)..=half.min(4) {
            blend_pixel(buf, w, h, cx - 2 + dx, cy + dy, fg);
        }
    }
}

fn draw_media_next_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    for dx in 0..=5 {
        let half = 5 - dx;
        for dy in -half.min(4)..=half.min(4) {
            blend_pixel(buf, w, h, cx - 4 + dx, cy + dy, fg);
        }
    }
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: cx + 3,
            y: cy - 4,
            w: 2,
            h: 9,
        },
        fg,
    );
}

fn draw_media_play_pause_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    playing: bool,
    fg: [u8; 4],
) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    if playing {
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: cx - 4,
                y: cy - 5,
                w: 3,
                h: 10,
            },
            fg,
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: cx + 1,
                y: cy - 5,
                w: 3,
                h: 10,
            },
            fg,
        );
    } else {
        for dx in 0..=6 {
            let half = (6 - dx).min(5);
            for dy in -half..=half {
                blend_pixel(buf, w, h, cx - 3 + dx, cy + dy, fg);
            }
        }
    }
}

fn draw_battery_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    pct: u8,
    charging: bool,
    energy_saver: bool,
    pal: &Win11FlyoutPalette,
) {
    let body = PxRect {
        x: r.x,
        y: r.y,
        w: r.w - 3,
        h: r.h,
    };
    stroke_rounded_rect(buf, w, h, body, 2, pal.text_primary);
    // Positive terminal nub on right.
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: body.x + body.w,
            y: body.y + 3,
            w: 2,
            h: body.h - 6,
        },
        pal.text_primary,
    );
    let inner_max_w = (body.w - 4).max(1);
    let fill_w = ((inner_max_w * (pct.min(100) as i32)) / 100).max(1);
    let fill_col = if charging {
        pal.battery_good
    } else if energy_saver {
        pal.battery_warn
    } else if pct <= 20 {
        pal.battery_low
    } else {
        pal.text_primary
    };
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: body.x + 2,
            y: body.y + 2,
            w: fill_w,
            h: body.h - 4,
        },
        fill_col,
    );
    if charging {
        let cx = body.x + body.w / 2;
        let cy = body.y + body.h / 2;
        draw_line(buf, w, h, cx + 1, cy - 4, cx - 2, cy, pal.surface_top);
        draw_line(buf, w, h, cx - 2, cy, cx + 2, cy, pal.surface_top);
        draw_line(buf, w, h, cx + 2, cy, cx - 1, cy + 4, pal.surface_top);
    }
}

fn draw_pencil_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    draw_line(buf, w, h, cx - 5, cy + 5, cx + 4, cy - 4, fg);
    draw_line(buf, w, h, cx - 4, cy + 5, cx + 5, cy - 4, fg);
    draw_line(buf, w, h, cx + 2, cy - 5, cx + 5, cy - 2, fg);
    blend_pixel(buf, w, h, cx - 5, cy + 5, fg);
}

fn draw_gear_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4]) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    draw_circle_outline(buf, w, h, cx, cy, 5, fg);
    draw_circle_outline(buf, w, h, cx, cy, 2, fg);
    for (dx, dy) in [
        (0, -7),
        (0, 7),
        (-7, 0),
        (7, 0),
        (-5, -5),
        (5, -5),
        (-5, 5),
        (5, 5),
    ] {
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: cx + dx - 1,
                y: cy + dy - 1,
                w: 2,
                h: 2,
            },
            fg,
        );
    }
}

fn draw_dnd_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, fg: [u8; 4], active: bool) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    // Crescent moon glyph for Do Not Disturb.
    for dy in -5..=5 {
        for dx in -5..=5 {
            let d_outer = dx * dx + dy * dy;
            let d_cut = (dx - 3) * (dx - 3) + (dy + 1) * (dy + 1);
            if d_outer <= 25 && d_cut >= 16 {
                blend_pixel(buf, w, h, cx + dx, cy + dy, fg);
            }
        }
    }
    if active {
        // Tiny Z indicator on upper-right.
        draw_line(buf, w, h, cx + 3, cy - 5, cx + 6, cy - 5, fg);
        draw_line(buf, w, h, cx + 6, cy - 5, cx + 3, cy - 2, fg);
        draw_line(buf, w, h, cx + 3, cy - 2, cx + 6, cy - 2, fg);
    }
}

fn draw_wifi_signal_bars(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    bars: u8,
    secured: bool,
    fg_on: [u8; 4],
    fg_off: [u8; 4],
) {
    let cx = r.x + r.w / 2;
    let by = r.y + r.h - 4;
    fill_circle(buf, w, h, cx, by, 1, if bars >= 1 { fg_on } else { fg_off });
    for (ring, rad) in [(2u8, 4i32), (3u8, 7i32), (4u8, 10i32)] {
        let col = if bars >= ring { fg_on } else { fg_off };
        for dx in -rad..=rad {
            let y2 = rad * rad - dx * dx;
            if y2 >= 0 {
                let dy = (y2 as f32).sqrt().round() as i32;
                if dy >= dx.abs() {
                    blend_pixel(buf, w, h, cx + dx, by - dy, col);
                }
            }
        }
    }
    if secured {
        // Tiny padlock badge at bottom-right.
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + r.w - 6,
                y: r.y + r.h - 6,
                w: 5,
                h: 4,
            },
            fg_on,
        );
        draw_line(
            buf,
            w,
            h,
            r.x + r.w - 5,
            r.y + r.h - 8,
            r.x + r.w - 3,
            r.y + r.h - 8,
            fg_on,
        );
    }
}

fn draw_tile_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    kind: QuickTileKind,
    fg: [u8; 4],
    active: bool,
) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    match kind {
        QuickTileKind::Wifi => {
            let by = cy + 6;
            fill_circle(buf, w, h, cx, by, 1, fg);
            for rad in [4i32, 8i32, 12i32] {
                for dx in -rad..=rad {
                    let y2 = rad * rad - dx * dx;
                    if y2 >= 0 {
                        let dy = (y2 as f32).sqrt().round() as i32;
                        if dy >= dx.abs() {
                            blend_pixel(buf, w, h, cx + dx, by - dy, fg);
                        }
                    }
                }
            }
            if !active {
                draw_line(buf, w, h, cx - 7, cy - 6, cx + 7, cy + 6, fg);
            }
        }
        QuickTileKind::Bluetooth => {
            // Classic angular Bluetooth rune.
            draw_line(buf, w, h, cx, cy - 8, cx, cy + 8, fg);
            draw_line(buf, w, h, cx, cy - 8, cx + 5, cy - 3, fg);
            draw_line(buf, w, h, cx + 5, cy - 3, cx - 4, cy + 4, fg);
            draw_line(buf, w, h, cx - 4, cy - 4, cx + 5, cy + 3, fg);
            draw_line(buf, w, h, cx + 5, cy + 3, cx, cy + 8, fg);
        }
        QuickTileKind::AirplaneMode => {
            // Crisp airplane silhouette.
            draw_line(buf, w, h, cx, cy - 8, cx, cy + 8, fg);
            draw_line(buf, w, h, cx - 1, cy - 6, cx - 1, cy + 6, fg);
            draw_line(buf, w, h, cx + 1, cy - 6, cx + 1, cy + 6, fg);
            // Swept wings.
            draw_line(buf, w, h, cx - 8, cy + 1, cx, cy - 3, fg);
            draw_line(buf, w, h, cx - 8, cy + 2, cx, cy - 1, fg);
            draw_line(buf, w, h, cx + 8, cy + 1, cx, cy - 3, fg);
            draw_line(buf, w, h, cx + 8, cy + 2, cx, cy - 1, fg);
            // Tail stabilizer.
            draw_line(buf, w, h, cx - 4, cy + 7, cx + 4, cy + 7, fg);
            draw_line(buf, w, h, cx - 3, cy + 6, cx + 3, cy + 6, fg);
        }
        QuickTileKind::EnergySaver => {
            // Leaf silhouette for Energy Saver.
            for dy in -6i32..=6i32 {
                let half: i32 = (6 - dy.abs()).max(1);
                for dx in -half..=half {
                    if dx.abs() == half || dy.abs() == 6 {
                        blend_pixel(buf, w, h, cx + dx, cy + dy, fg);
                    }
                }
            }
            draw_line(buf, w, h, cx - 5, cy + 6, cx + 5, cy - 5, fg);
        }
        QuickTileKind::NightLight => {
            // Crescent moon + small star.
            for dy in -6..=6 {
                for dx in -6..=6 {
                    let d_outer = dx * dx + dy * dy;
                    let d_cut = (dx - 3) * (dx - 3) + (dy + 2) * (dy + 2);
                    if d_outer <= 36 && d_cut >= 20 {
                        blend_pixel(buf, w, h, cx + dx, cy + dy, fg);
                    }
                }
            }
            draw_line(buf, w, h, cx + 5, cy - 6, cx + 5, cy - 2, fg);
            draw_line(buf, w, h, cx + 3, cy - 4, cx + 7, cy - 4, fg);
        }
        QuickTileKind::Accessibility => {
            // Vitruvian person silhouette.
            fill_circle(buf, w, h, cx, cy - 6, 2, fg);
            draw_line(buf, w, h, cx - 7, cy - 2, cx + 7, cy - 2, fg);
            draw_line(buf, w, h, cx, cy - 2, cx, cy + 3, fg);
            draw_line(buf, w, h, cx, cy + 3, cx - 4, cy + 8, fg);
            draw_line(buf, w, h, cx, cy + 3, cx + 4, cy + 8, fg);
        }
        QuickTileKind::Cast => {
            // Monitor frame with broadcast arcs in bottom-left.
            let screen = PxRect {
                x: cx - 8,
                y: cy - 6,
                w: 16,
                h: 12,
            };
            stroke_rounded_rect(buf, w, h, screen, 2, fg);
            fill_circle(buf, w, h, cx - 6, cy + 4, 1, fg);
            draw_line(buf, w, h, cx - 6, cy + 1, cx - 3, cy + 4, fg);
            draw_line(buf, w, h, cx - 6, cy - 2, cx, cy + 4, fg);
        }
        QuickTileKind::MobileHotspot => {
            // Antenna stem + symmetrical radio arcs.
            fill_circle(buf, w, h, cx, cy - 1, 2, fg);
            draw_line(buf, w, h, cx, cy + 1, cx, cy + 8, fg);
            for off in [4i32, 7i32] {
                for dy in -(off - 1)..=(off - 1) {
                    let curve = if dy.abs() == off - 1 { 1 } else { 0 };
                    blend_pixel(buf, w, h, cx - off + curve, cy - 1 + dy, fg);
                    blend_pixel(buf, w, h, cx + off - curve, cy - 1 + dy, fg);
                }
            }
        }
        QuickTileKind::NearbySharing => {
            // Rounded box + upward-right share arrow.
            draw_line(buf, w, h, cx - 6, cy - 2, cx - 6, cy + 6, fg);
            draw_line(buf, w, h, cx - 6, cy + 6, cx + 4, cy + 6, fg);
            draw_line(buf, w, h, cx + 4, cy + 6, cx + 4, cy + 1, fg);
            draw_line(buf, w, h, cx - 1, cy + 2, cx + 6, cy - 5, fg);
            draw_line(buf, w, h, cx + 2, cy - 5, cx + 6, cy - 5, fg);
            draw_line(buf, w, h, cx + 6, cy - 5, cx + 6, cy - 1, fg);
        }
    }
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests (state transitions, hit-testing, geometry, rendering)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dialogs_and_menus_metadata_complete() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 6);
        assert_eq!(ALL_MENUS.len(), 4);
        assert_eq!(ACCEL_TABLE.len(), 12);
        assert_eq!(PE_FILE_NAME, "ShellExperienceHost.exe");
        assert!(load_string(100) == Some("Quick Settings"));
        assert!(load_string(101) == Some("Notification Center"));

        let total_controls: usize = ALL_DIALOG_SPECS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 62);
    }

    #[test]
    fn dialog_trees_instantiate_in_exact_dlgtemplate_order() {
        let app = Win11QuickSettingsRecomp::new();
        assert_eq!(app.qs_tree.dialog_res_id, IDD_QUICK_SETTINGS_MAIN);
        assert_eq!(
            app.qs_tree.children.len(),
            DLG_QUICK_SETTINGS_MAIN_CONTROLS.len()
        );
        for (child, spec) in app
            .qs_tree
            .children
            .iter()
            .zip(DLG_QUICK_SETTINGS_MAIN_CONTROLS.iter())
        {
            assert_eq!(child.control_id, spec.id);
            assert_eq!(child.class_name, spec.class_name);
        }
        assert_eq!(app.notif_tree.dialog_res_id, IDD_NOTIFICATION_CENTER);
        assert_eq!(app.cal_tree.dialog_res_id, IDD_CALENDAR_FLYOUT);
    }

    #[test]
    fn airplane_mode_suspends_and_restores_radios() {
        let mut app = Win11QuickSettingsRecomp::new();
        assert!(app.wifi_enabled);
        assert!(app.bluetooth_enabled);
        assert!(!app.airplane_mode);

        app.toggle_tile(QuickTileKind::AirplaneMode);
        assert!(app.airplane_mode);
        assert!(!app.wifi_enabled);
        assert!(!app.bluetooth_enabled);

        // Turning Airplane Mode back off restores previous Wi-Fi and Bluetooth state.
        app.toggle_tile(QuickTileKind::AirplaneMode);
        assert!(!app.airplane_mode);
        assert!(app.wifi_enabled);
        assert!(app.bluetooth_enabled);

        // Enabling Wi-Fi while Airplane Mode is on clears Airplane Mode.
        app.toggle_tile(QuickTileKind::AirplaneMode);
        assert!(app.airplane_mode);
        app.toggle_tile(QuickTileKind::Wifi);
        assert!(app.wifi_enabled);
        assert!(!app.airplane_mode);
    }

    #[test]
    fn night_light_and_energy_saver_state_transitions() {
        let mut app = Win11QuickSettingsRecomp::new();
        assert!(!app.night_light);
        assert_eq!(app.night_light_kelvin, 6500);

        app.toggle_tile(QuickTileKind::NightLight);
        assert!(app.night_light);
        assert_eq!(app.night_light_kelvin, 4200);
        assert!(app.tile_subtitle(QuickTileKind::NightLight).contains("4200K"));

        app.set_brightness(90);
        app.toggle_tile(QuickTileKind::EnergySaver);
        assert!(app.energy_saver);
        assert_eq!(app.brightness, 60);
    }

    #[test]
    fn volume_mute_and_brightness_slider_transitions() {
        let mut app = Win11QuickSettingsRecomp::new();
        assert_eq!(app.volume, 64);
        assert!(!app.muted);

        app.toggle_mute();
        assert!(app.muted);
        assert_eq!(app.effective_volume(), 0);
        assert_eq!(app.qs_tree.get_dlg_item_text(IDC_QS_VOLUME_VALUE), Some("Muted"));

        app.toggle_mute();
        assert!(!app.muted);
        assert_eq!(app.effective_volume(), 64);

        app.set_volume(0);
        assert!(app.muted);
        app.set_volume(42);
        assert!(!app.muted);
        assert_eq!(app.volume, 42);

        app.step_brightness(30);
        assert_eq!(app.brightness, 100);
        app.step_brightness(-120);
        assert_eq!(app.brightness, 0);
    }

    #[test]
    fn wifi_bluetooth_and_audio_subpages() {
        let mut app = Win11QuickSettingsRecomp::new();
        assert!(app.dispatch_wm_command(IDC_QS_CHEVRON_WIFI));
        assert_eq!(app.subpage, QuickSettingsSubPage::Wifi);

        assert!(app.connect_wifi_row(1));
        assert_eq!(app.tile_subtitle(QuickTileKind::Wifi), "Studio-5G");

        assert!(app.dispatch_wm_command(IDC_WIFI_BACK));
        assert_eq!(app.subpage, QuickSettingsSubPage::Main);

        assert!(app.dispatch_wm_command(IDC_QS_CHEVRON_BLUETOOTH));
        assert_eq!(app.subpage, QuickSettingsSubPage::Bluetooth);
        assert!(app.toggle_bluetooth_row(2));
        assert!(app.bt_devices[2].connected);

        assert!(app.dispatch_wm_command(IDC_QS_VOLUME_OUTPUT));
        assert_eq!(app.subpage, QuickSettingsSubPage::AudioOutput);
        assert!(app.select_audio_output(1));
        assert!(app.audio_devices[1].active);
        assert!(!app.audio_devices[0].active);
    }

    #[test]
    fn notifications_dnd_mute_and_focus_timer() {
        let mut app = Win11QuickSettingsRecomp::new();
        assert_eq!(app.notifications.len(), 2);

        // DND suppresses normal notifications but allows urgent ones.
        app.toggle_do_not_disturb();
        assert!(app
            .push_notification("Mail", "New mail", "Hello", NotificationPriority::Normal)
            .is_none());
        let urgent_id = app
            .push_notification("Alarm", "Timer done", "00:00", NotificationPriority::Urgent)
            .expect("urgent notification should pass DND");
        assert_eq!(app.notifications.len(), 3);
        assert!(app.dismiss_notification(urgent_id));

        // Focus session enables DND and posts urgent completion alert when finished.
        app.focus.adjust_minutes(-15);
        assert_eq!(app.focus.duration_mins, 15);
        app.dispatch_wm_command(IDC_FOCUS_START_BTN);
        assert!(app.focus.active);
        assert!(app.do_not_disturb);
        assert!(!app.tick_focus(300));
        assert!(app.tick_focus(600));
        assert!(!app.focus.active);
        assert!(!app.do_not_disturb);
        assert_eq!(app.notifications[0].app_name, "Clock");

        app.clear_all_notifications();
        assert!(app.notifications.is_empty());
    }

    #[test]
    fn gregorian_calendar_math_and_navigation() {
        assert!(is_leap_year(2024));
        assert!(!is_leap_year(2026));
        assert!(!is_leap_year(1900));
        assert!(is_leap_year(2000));
        assert_eq!(days_in_month(2024, 2), 29);
        assert_eq!(days_in_month(2026, 2), 28);
        // 2026-12-14 is a Monday (1).
        assert_eq!(weekday_of_date(2026, 12, 14), 1);

        let mut cal = CalendarState::new(CalendarDate::new(2026, 12, 14));
        assert_eq!(cal.header_full_date(), "Monday, December 14");
        let grid = cal.build_grid();
        assert_eq!(grid.len(), 42);
        assert_eq!(grid.iter().filter(|c| c.is_today).count(), 1);
        assert_eq!(grid.iter().filter(|c| c.in_current_month).count(), 31);

        cal.next_month();
        assert_eq!((cal.view_year, cal.view_month), (2027, 1));
        cal.prev_month();
        assert_eq!((cal.view_year, cal.view_month), (2026, 12));
        cal.select_date(CalendarDate::new(2026, 2, 31));
        assert_eq!(cal.selected, CalendarDate::new(2026, 2, 28));
        cal.jump_today();
        assert_eq!(cal.selected, CalendarDate::new(2026, 12, 14));
    }

    #[test]
    fn hit_testing_and_slider_drag_geometry() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.dispatch_wm_size(400, 520);
        let (qs_opt, _) = app.layouts_for_viewport();
        let qs = qs_opt.expect("quick settings layout");

        // All 6 tiles stay inside the flyout panel without overlapping each other.
        for (i, (_, r_a, c_a)) in qs.tiles.iter().enumerate() {
            assert!(r_a.x >= qs.panel.x && r_a.x + r_a.w <= qs.panel.x + qs.panel.w);
            assert!(r_a.y >= qs.panel.y && r_a.y + r_a.h <= qs.panel.y + qs.panel.h);
            if let Some(ca) = c_a {
                assert_eq!(r_a.x + r_a.w, ca.x);
            }
            for (_, r_b, _) in qs.tiles.iter().skip(i + 1) {
                let overlap_x = r_a.x < r_b.x + r_b.w && r_a.x + r_a.w > r_b.x;
                let overlap_y = r_a.y < r_b.y + r_b.h && r_a.y + r_a.h > r_b.y;
                assert!(!(overlap_x && overlap_y), "tiles must not overlap");
            }
        }

        // Click Wi-Fi tile center -> toggles Wi-Fi off.
        let (_, wifi_r, wifi_chev) = qs.tiles[0];
        let hit = app.handle_click(wifi_r.x + wifi_r.w / 2, wifi_r.y + wifi_r.h / 2);
        assert_eq!(hit, Some(HitTarget::TileToggle(QuickTileKind::Wifi)));
        assert!(!app.wifi_enabled);

        // Click Brightness slider midpoint -> sets brightness ~50%.
        let bx = qs.brightness_track.x + qs.brightness_track.w / 2;
        let by = qs.brightness_track.y + qs.brightness_track.h / 2;
        assert_eq!(app.handle_click(bx, by), Some(HitTarget::BrightnessTrack));
        assert!((48..=52).contains(&app.brightness));

        // Drag brightness slider to far right -> 100%.
        app.handle_mouse_move(qs.brightness_track.x + qs.brightness_track.w, by);
        assert_eq!(app.brightness, 100);
        app.handle_mouse_up();

        // Click Wi-Fi chevron -> opens Wi-Fi sub-page.
        let cr = wifi_chev.expect("wifi chevron");
        assert_eq!(
            app.handle_click(cr.x + cr.w / 2, cr.y + cr.h / 2),
            Some(HitTarget::TileChevron(QuickTileKind::Wifi))
        );
        assert_eq!(app.subpage, QuickSettingsSubPage::Wifi);
    }

    #[test]
    fn notification_and_calendar_hit_testing_and_context_menus() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.surface = ShellFlyoutSurface::NotificationCenter;
        app.dispatch_wm_size(400, 560);
        let (_, nc_opt) = app.layouts_for_viewport();
        let nc = nc_opt.expect("notification center layout");

        // Right-click a notification card opens Notification context menu.
        let (nid, card_r, _) = nc.notif_cards[0];
        let menu = app.handle_right_click(card_r.x + 12, card_r.y + 12);
        assert_eq!(menu, Some(ContextMenuKind::Notification(nid)));

        // Click a calendar day cell selects that date.
        let (target_date, cell_r) = nc.cal_cells[15];
        let hit = app.handle_click(cell_r.x + cell_r.w / 2, cell_r.y + cell_r.h / 2);
        assert_eq!(hit, Some(HitTarget::CalDayCell(target_date)));
        assert_eq!(app.calendar.selected, target_date);

        // Collapse calendar hides day cells from hit testing.
        app.handle_click(
            nc.cal_collapse_btn.x + nc.cal_collapse_btn.w / 2,
            nc.cal_collapse_btn.y + nc.cal_collapse_btn.h / 2,
        );
        assert!(app.calendar.collapsed);
        assert_eq!(
            app.hit_test(cell_r.x + cell_r.w / 2, cell_r.y + cell_r.h / 2),
            None
        );
    }

    #[test]
    fn accelerators_switch_surfaces_and_adjust_controls() {
        let mut app = Win11QuickSettingsRecomp::new();
        assert!(app.dispatch_accelerator(FVIRTKEY | FCONTROL | FALT, b'N' as u16));
        assert_eq!(app.surface, ShellFlyoutSurface::NotificationCenter);

        assert!(app.dispatch_accelerator(FVIRTKEY | FCONTROL, b'D' as u16));
        assert!(app.do_not_disturb);

        assert!(app.dispatch_accelerator(FVIRTKEY | FCONTROL | FALT, b'A' as u16));
        assert_eq!(app.surface, ShellFlyoutSurface::QuickSettings);

        let before_vol = app.volume;
        assert!(app.dispatch_accelerator(FVIRTKEY | FCONTROL, VK_UP));
        assert_eq!(app.volume, before_vol + 5);

        assert!(app.dispatch_accelerator(FVIRTKEY, VK_ESCAPE));
        assert!(!app.flyout_open);
    }

    #[test]
    fn rgba32_rendering_produces_distinct_visual_states() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.dispatch_wm_size(384, 460);

        let dark_qs = app.render_rgba32();
        assert_eq!(dark_qs.len(), (384 * 460 * 4) as usize);
        assert!(dark_qs.chunks_exact(4).all(|px| px[3] == 0xFF));

        // Toggling Night Light changes rendered pixels (warm tint + active tile).
        app.toggle_tile(QuickTileKind::NightLight);
        let warm_qs = app.render_rgba32();
        assert_ne!(dark_qs, warm_qs);

        // Light mode differs from dark mode.
        app.dark_mode = false;
        let light_qs = app.render_rgba32();
        assert_ne!(warm_qs, light_qs);

        // DualDocked renders both Quick Settings and Notification Center + Calendar.
        app.surface = ShellFlyoutSurface::DualDocked;
        app.dispatch_wm_size(760, 560);
        let dual = app.render_rgba32();
        assert_eq!(dual.len(), (760 * 560 * 4) as usize);

        // Direct RecompDialogTree rendering also succeeds cleanly.
        let dlg_buf = app.render_active_dialog_tree_rgba32();
        assert!(!dlg_buf.is_empty());
        assert_eq!(dlg_buf.len() % 4, 0);
    }

    #[test]
    fn rounded_border_and_footer_preserve_outer_corners() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.dispatch_wm_size(400, 500);
        let (qs_opt, _) = app.layouts_for_viewport();
        let qs = qs_opt.expect("quick settings layout");
        let buf = app.render_rgba32();
        let w = app.viewport_w as usize;
        let pal = Win11FlyoutPalette::for_mode(app.dark_mode, app.night_light);

        // Top-left and bottom-left outer bounding-box corners lie outside the 12px arc,
        // so they must NOT be painted with the opaque footer or panel fill color.
        let px_at = |x: i32, y: i32| -> [u8; 4] {
            let idx = ((y as usize) * w + (x as usize)) * 4;
            [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
        };
        let bl_corner = px_at(qs.panel.x, qs.panel.y + qs.panel.h - 1);
        assert_ne!(
            bl_corner, pal.footer_bg,
            "bottom-left 12px rounded corner must not be overwritten by square footer"
        );
        // Top straight edge and rounded corner arc pixels must carry the crisp 1px border color.
        let top_mid = px_at(qs.panel.x + qs.panel.w / 2, qs.panel.y);
        assert_eq!(top_mid, pal.border);
        let tl_corner_arc = px_at(qs.panel.x + 4, qs.panel.y + 4);
        assert_eq!(tl_corner_arc, pal.border);
        let br_corner_arc = px_at(qs.panel.x + qs.panel.w - 5, qs.panel.y + qs.panel.h - 5);
        assert_eq!(br_corner_arc, pal.border);
    }

    #[test]
    fn slider_hover_and_drag_visual_feedback() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.dispatch_wm_size(384, 460);
        let (qs_opt, _) = app.layouts_for_viewport();
        let qs = qs_opt.expect("quick settings layout");

        let idle = app.render_rgba32();

        // Hover brightness track -> expands WinUI 3 inner accent dot.
        let bx = qs.brightness_track.x + qs.brightness_track.w / 2;
        let by = qs.brightness_track.y + qs.brightness_track.h / 2;
        app.handle_mouse_move(bx, by);
        assert_eq!(app.hovered, Some(HitTarget::BrightnessTrack));
        let hovered = app.render_rgba32();
        assert_ne!(idle, hovered);

        // Click & drag volume slider -> contracts inner accent dot and moves thumb.
        let vx = qs.volume_track.x + qs.volume_track.w / 4;
        let vy = qs.volume_track.y + qs.volume_track.h / 2;
        assert_eq!(app.handle_click(vx, vy), Some(HitTarget::VolumeTrack));
        assert_eq!(app.dragging_slider, Some(HitTarget::VolumeTrack));
        let dragged = app.render_rgba32();
        assert_ne!(hovered, dragged);
        assert!(dragged.chunks_exact(4).all(|px| px[3] == 0xFF));
        app.handle_mouse_up();
    }

    #[test]
    fn subpage_rendering_wifi_bluetooth_audio_and_toggle_switch() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.dispatch_wm_size(384, 460);

        let main_buf = app.render_rgba32();

        app.subpage = QuickSettingsSubPage::Wifi;
        let wifi_on = app.render_rgba32();
        assert_ne!(main_buf, wifi_on);
        assert!(wifi_on.chunks_exact(4).all(|px| px[3] == 0xFF));

        app.toggle_tile(QuickTileKind::Wifi);
        let wifi_off = app.render_rgba32();
        assert_ne!(wifi_on, wifi_off);

        app.subpage = QuickSettingsSubPage::Bluetooth;
        let bt_buf = app.render_rgba32();
        assert_ne!(wifi_off, bt_buf);

        app.subpage = QuickSettingsSubPage::AudioOutput;
        let audio_buf = app.render_rgba32();
        assert_ne!(bt_buf, audio_buf);
        assert!(audio_buf.chunks_exact(4).all(|px| px[3] == 0xFF));
    }

    #[test]
    fn context_menu_overlay_renders_over_flyout() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.dispatch_wm_size(384, 460);
        let (qs_opt, _) = app.layouts_for_viewport();
        let qs = qs_opt.expect("quick settings layout");

        let before = app.render_rgba32();
        let (_, wifi_r, _) = qs.tiles[0];
        let kind = app.handle_right_click(wifi_r.x + 12, wifi_r.y + 12);
        assert_eq!(kind, Some(ContextMenuKind::Tile(QuickTileKind::Wifi)));

        let with_menu = app.render_rgba32();
        assert_ne!(before, with_menu);
        assert!(with_menu.chunks_exact(4).all(|px| px[3] == 0xFF));
    }

    #[test]
    fn tile_glyphs_edit_mode_and_battery_visual_states() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.dispatch_wm_size(384, 460);

        let base = app.render_rgba32();

        app.dispatch_wm_command(IDC_QS_BTN_EDIT_TILES);
        assert!(app.editing_tiles);
        let edit_mode = app.render_rgba32();
        assert_ne!(base, edit_mode);

        app.dispatch_wm_command(IDC_QS_BTN_EDIT_TILES);
        app.battery_charging = true;
        let charging = app.render_rgba32();
        assert_ne!(base, charging);

        app.toggle_tile(QuickTileKind::AirplaneMode);
        let airplane = app.render_rgba32();
        assert_ne!(charging, airplane);
        assert!(airplane.chunks_exact(4).all(|px| px[3] == 0xFF));
    }

    #[test]
    fn calendar_hover_selection_and_focus_bar_rendering() {
        let mut app = Win11QuickSettingsRecomp::new();
        app.surface = ShellFlyoutSurface::NotificationCenter;
        app.dispatch_wm_size(400, 560);
        let (_, nc_opt) = app.layouts_for_viewport();
        let nc = nc_opt.expect("notification center layout");

        let base = app.render_rgba32();

        // Hover and select a non-today calendar cell.
        let (target_date, cell_r) = nc.cal_cells[10];
        app.handle_mouse_move(cell_r.x + cell_r.w / 2, cell_r.y + cell_r.h / 2);
        assert_eq!(app.hovered, Some(HitTarget::CalDayCell(target_date)));
        let hovered = app.render_rgba32();
        assert_ne!(base, hovered);

        app.handle_click(cell_r.x + cell_r.w / 2, cell_r.y + cell_r.h / 2);
        let selected = app.render_rgba32();
        assert_ne!(hovered, selected);

        // Start Focus session -> DND activates and Focus button changes to End.
        app.dispatch_wm_command(IDC_FOCUS_START_BTN);
        let focus_active = app.render_rgba32();
        assert_ne!(selected, focus_active);
        assert!(focus_active.chunks_exact(4).all(|px| px[3] == 0xFF));
    }
}
