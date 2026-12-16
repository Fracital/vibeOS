//! Reassembled Windows 11 Microsoft Edge (`msedge.exe`, x64, Win11 Fluent / Mica).
//!
//! Models the Windows 11 Microsoft Edge browser (`msedge.exe`, version `131.0.2903.86`)
//! in `#![forbid(unsafe_code)]` Rust:
//! - Rounded Fluent tabs on a Win11 Mica title/tab strip with pinning, muting,
//!   duplication, reopen-closed-tab stack, and InPrivate mode
//! - Pill-shaped omnibox with URL/search resolution, security indicator, autocomplete
//!   suggestions, and inline Favorites star toggle
//! - Interactive Favorites bar with add/edit/remove support and one-click navigation
//! - Downloads, History, Settings, Clear Browsing Data, Add Favorite, and About
//!   flyouts/dialogs backed by authentic `RecompDialogSpec` templates and
//!   `RecompDialogTree` instances
//! - Authentic `RecompMenuItem` trees (Settings and more `...` menu, Tab context,
//!   Favorite context, Omnibox context, and Page context) plus `RecompAccel` shortcuts
//! - Full hit-testing, layout geometry, and `uxtheme` (`ThemeEra::Win11WinUi3`)
//!   RGBA32 framebuffer rendering.

#![forbid(unsafe_code)]

use crate::ported::rounded_corners_sdf::{
    fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32, CornerRadii, Rect as SdfRect,
    Rgba as SdfRgba,
};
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
// Authentic PE metadata for Windows 11 msedge.exe
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "msedge.exe";
pub const PE_ORIGINAL_NAME: &str = "msedge.exe";
pub const PE_PRODUCT_NAME: &str = "Microsoft Edge";
pub const PE_FILE_VERSION: &str = "131.0.2903.86";
pub const PE_PRODUCT_VERSION: &str = "131.0.2903.86";
pub const PE_CHROMIUM_VERSION: &str = "131.0.6778.109";
pub const PE_FILE_DESCRIPTION: &str = "Microsoft Edge";
pub const PE_COMPANY_NAME: &str = "Microsoft Corporation";
pub const PE_LEGAL_COPYRIGHT: &str =
    "Copyright Microsoft Corporation. All rights reserved.";
pub const PE_EDITION_TAG: &str = "Win11 23H2 Fluent Mica";
pub const PE_ARCH: &str = "x64";
pub const PE_MACHINE: u16 = 0x8664;
pub const PE_SUBSYSTEM: u16 = 2; // IMAGE_SUBSYSTEM_WINDOWS_GUI
pub const PE_IMAGE_BYTES: usize = 4_291_648;
pub const PE_ENTRY_RVA: u32 = 0x000B_8F20;

pub const CLASS_WIDGET_WIN: &str = "Chrome_WidgetWin_1";
pub const CLASS_RENDER_HOST: &str = "Chrome_RenderWidgetHostHWND";
pub const CLASS_D3D_WINDOW: &str = "Intermediate D3D Window";
pub const CLASS_TAB_STRIP: &str = "EdgeFluentTabStrip";
pub const CLASS_OMNIBOX: &str = "EdgeOmniboxView";

/// Primary PE import DLLs for `msedge.exe` and `msedge.dll`.
pub const IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "dwmapi.dll",
    "uxtheme.dll",
    "ole32.dll",
    "SHELL32.dll",
    "SHLWAPI.dll",
    "d3d11.dll",
    "dxgi.dll",
    "dwrite.dll",
    "msedge_elf.dll",
    "msedge.dll",
];

// ---------------------------------------------------------------------------
// Win32 control style and menu/accelerator constants
// ---------------------------------------------------------------------------

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

const STYLE_DIALOG_FLYOUT: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_SETFONT;
const STYLE_DIALOG_MODAL: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT;

const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_CHECKBOX: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_EDIT: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL;
const STYLE_COMBO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST;
const STYLE_LISTVIEW: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP;
const STYLE_PROGRESS: u32 = WS_CHILD | WS_VISIBLE;

pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const VK_BACK: u16 = 0x08;
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F5: u16 = 0x74;
pub const VK_F11: u16 = 0x7A;
pub const VK_F12: u16 = 0x7B;
pub const VK_OEM_PLUS: u16 = 0xBB;
pub const VK_OEM_MINUS: u16 = 0xBD;

// ---------------------------------------------------------------------------
// Command IDs (WM_COMMAND / Browser action dispatch)
// ---------------------------------------------------------------------------

pub const IDM_NEW_TAB: u32 = 41001;
pub const IDM_NEW_WINDOW: u32 = 41002;
pub const IDM_NEW_INPRIVATE: u32 = 41003;
pub const IDM_CLOSE_TAB: u32 = 41004;
pub const IDM_REOPEN_CLOSED_TAB: u32 = 41005;
pub const IDM_DUPLICATE_TAB: u32 = 41006;
pub const IDM_PIN_TAB: u32 = 41007;
pub const IDM_MUTE_TAB: u32 = 41008;
pub const IDM_CLOSE_OTHER_TABS: u32 = 41009;
pub const IDM_CLOSE_TABS_RIGHT: u32 = 41010;
pub const IDM_NEXT_TAB: u32 = 41011;
pub const IDM_PREV_TAB: u32 = 41012;
pub const IDM_TOGGLE_VERTICAL_TABS: u32 = 41013;

pub const IDM_NAV_BACK: u32 = 41020;
pub const IDM_NAV_FORWARD: u32 = 41021;
pub const IDM_NAV_RELOAD: u32 = 41022;
pub const IDM_NAV_STOP: u32 = 41023;
pub const IDM_NAV_HOME: u32 = 41024;
pub const IDM_FOCUS_OMNIBOX: u32 = 41025;

pub const IDM_ADD_FAVORITE: u32 = 41030;
pub const IDM_TOGGLE_FAVORITES_BAR: u32 = 41031;
pub const IDM_OPEN_FAVORITES_FLYOUT: u32 = 41032;
pub const IDM_EDIT_FAVORITE: u32 = 41033;
pub const IDM_DELETE_FAVORITE: u32 = 41034;

pub const IDM_OPEN_DOWNLOADS: u32 = 41040;
pub const IDM_OPEN_HISTORY: u32 = 41041;
pub const IDM_OPEN_SETTINGS_MENU: u32 = 41042;
pub const IDM_OPEN_SETTINGS_DIALOG: u32 = 41043;
pub const IDM_OPEN_SETTINGS_PAGE: u32 = 41044;
pub const IDM_OPEN_EXTENSIONS: u32 = 41045;
pub const IDM_OPEN_COLLECTIONS: u32 = 41046;
pub const IDM_CLOSE_FLYOUT: u32 = 41047;
pub const IDM_OPEN_PROFILE_MENU: u32 = 41048;
pub const IDM_PROFILE_TOGGLE_SYNC: u32 = 41049;
pub const IDM_PROFILE_SWITCH: u32 = 41067;

pub const IDM_ZOOM_IN: u32 = 41050;
pub const IDM_ZOOM_OUT: u32 = 41051;
pub const IDM_ZOOM_RESET: u32 = 41052;
pub const IDM_FIND_IN_PAGE: u32 = 41053;
pub const IDM_PRINT: u32 = 41054;
pub const IDM_VIEW_SOURCE: u32 = 41055;
pub const IDM_DEVTOOLS: u32 = 41056;
pub const IDM_TOGGLE_SIDEBAR: u32 = 41057;
pub const IDM_TOGGLE_FULLSCREEN: u32 = 41058;

pub const IDM_CLEAR_BROWSING_DATA: u32 = 41060;
pub const IDM_PAUSE_RESUME_DOWNLOAD: u32 = 41061;
pub const IDM_CLEAR_DOWNLOADS: u32 = 41062;
pub const IDM_CLEAR_HISTORY: u32 = 41063;
pub const IDM_PASTE_AND_GO: u32 = 41064;
pub const IDM_COPY_URL: u32 = 41065;
pub const IDM_SELECT_ALL_URL: u32 = 41066;

pub const IDM_ABOUT_EDGE: u32 = 41070;
pub const IDM_EXIT: u32 = 41071;

// ---------------------------------------------------------------------------
// Dialog and Control IDs
// ---------------------------------------------------------------------------

pub const IDD_ADD_FAVORITE: u32 = 5001;
pub const IDD_DOWNLOADS_FLYOUT: u32 = 5002;
pub const IDD_HISTORY_FLYOUT: u32 = 5003;
pub const IDD_SETTINGS_FLYOUT: u32 = 5004;
pub const IDD_CLEAR_DATA: u32 = 5005;
pub const IDD_ABOUT_EDGE: u32 = 5006;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Add Favorite dialog controls (IDD_ADD_FAVORITE = 5001)
pub const IDC_FAV_NAME_LABEL: u32 = 5101;
pub const IDC_FAV_NAME_EDIT: u32 = 5102;
pub const IDC_FAV_URL_LABEL: u32 = 5103;
pub const IDC_FAV_URL_EDIT: u32 = 5104;
pub const IDC_FAV_FOLDER_LABEL: u32 = 5105;
pub const IDC_FAV_FOLDER_COMBO: u32 = 5106;
pub const IDC_FAV_SHOW_BAR: u32 = 5107;
pub const IDC_FAV_REMOVE: u32 = 5108;

// Downloads flyout controls (IDD_DOWNLOADS_FLYOUT = 5002)
pub const IDC_DL_HEADER: u32 = 5201;
pub const IDC_DL_SEARCH: u32 = 5202;
pub const IDC_DL_LIST: u32 = 5203;
pub const IDC_DL_PROGRESS: u32 = 5204;
pub const IDC_DL_STATUS: u32 = 5205;
pub const IDC_DL_PAUSE_RESUME: u32 = 5206;
pub const IDC_DL_OPEN_PAGE: u32 = 5207;
pub const IDC_DL_CLEAR_ALL: u32 = 5208;

// History flyout controls (IDD_HISTORY_FLYOUT = 5003)
pub const IDC_HIST_HEADER: u32 = 5301;
pub const IDC_HIST_SEARCH: u32 = 5302;
pub const IDC_HIST_LIST: u32 = 5303;
pub const IDC_HIST_OPEN_SELECTED: u32 = 5304;
pub const IDC_HIST_OPEN_PAGE: u32 = 5305;
pub const IDC_HIST_CLEAR_DATA: u32 = 5306;

// Settings dialog controls (IDD_SETTINGS_FLYOUT = 5004)
pub const IDC_SET_GROUP_APPEARANCE: u32 = 5401;
pub const IDC_SET_THEME_LABEL: u32 = 5402;
pub const IDC_SET_THEME_COMBO: u32 = 5403;
pub const IDC_SET_FAVBAR_CHECK: u32 = 5404;
pub const IDC_SET_VERTICAL_TABS: u32 = 5405;
pub const IDC_SET_MICA_BACKDROP: u32 = 5406;
pub const IDC_SET_SIDEBAR_CHECK: u32 = 5407;
pub const IDC_SET_GROUP_PRIVACY: u32 = 5408;
pub const IDC_SET_TRACKING_LABEL: u32 = 5409;
pub const IDC_SET_TRACKING_COMBO: u32 = 5410;
pub const IDC_SET_SEARCH_LABEL: u32 = 5411;
pub const IDC_SET_SEARCH_COMBO: u32 = 5412;
pub const IDC_SET_HOME_LABEL: u32 = 5413;
pub const IDC_SET_HOME_EDIT: u32 = 5414;
pub const IDC_SET_OPEN_FULL_PAGE: u32 = 5415;

// Clear Browsing Data dialog controls (IDD_CLEAR_DATA = 5005)
pub const IDC_CLR_RANGE_LABEL: u32 = 5501;
pub const IDC_CLR_RANGE_COMBO: u32 = 5502;
pub const IDC_CLR_HISTORY_CHECK: u32 = 5503;
pub const IDC_CLR_DOWNLOADS_CHECK: u32 = 5504;
pub const IDC_CLR_COOKIES_CHECK: u32 = 5505;
pub const IDC_CLR_CACHE_CHECK: u32 = 5506;
pub const IDC_CLR_SUMMARY: u32 = 5507;

// About Edge dialog controls (IDD_ABOUT_EDGE = 5006)
pub const IDC_ABOUT_TITLE: u32 = 5601;
pub const IDC_ABOUT_VERSION: u32 = 5602;
pub const IDC_ABOUT_ENGINE: u32 = 5603;
pub const IDC_ABOUT_STATUS: u32 = 5604;
pub const IDC_ABOUT_COPYRIGHT: u32 = 5605;

// ---------------------------------------------------------------------------
// Authentic PE RecompDialogSpec Templates (6 dialogs)
// ---------------------------------------------------------------------------

pub const CONTROLS_ADD_FAVORITE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_FAV_NAME_LABEL,
        class_name: "STATIC",
        text: "Name",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FAV_NAME_EDIT,
        class_name: "EDIT",
        text: "New Tab",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 56,
        y: 10,
        cx: 154,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FAV_URL_LABEL,
        class_name: "STATIC",
        text: "URL",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FAV_URL_EDIT,
        class_name: "EDIT",
        text: "edge://newtab",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 56,
        y: 30,
        cx: 154,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FAV_FOLDER_LABEL,
        class_name: "STATIC",
        text: "Folder",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 52,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FAV_FOLDER_COMBO,
        class_name: "COMBOBOX",
        text: "Favorites bar",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 56,
        y: 50,
        cx: 154,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FAV_SHOW_BAR,
        class_name: "BUTTON",
        text: "Show favorites bar",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 72,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Done",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 56,
        y: 92,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_FAV_REMOVE,
        class_name: "BUTTON",
        text: "Remove",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 108,
        y: 92,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 160,
        y: 92,
        cx: 50,
        cy: 16,
    },
];

pub const DLG_ADD_FAVORITE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADD_FAVORITE,
    title: "Favorite added",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_FLYOUT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 222,
    cy: 118,
    controls: CONTROLS_ADD_FAVORITE,
};

pub const CONTROLS_DOWNLOADS_FLYOUT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DL_HEADER,
        class_name: "STATIC",
        text: "Downloads",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 100,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_DL_SEARCH,
        class_name: "EDIT",
        text: "",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 24,
        cx: 204,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DL_LIST,
        class_name: "SysListView32",
        text: "Recent downloads",
        style: STYLE_LISTVIEW,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 44,
        cx: 204,
        cy: 78,
    },
    RecompControlSpec {
        id: IDC_DL_PROGRESS,
        class_name: "msctls_progress32",
        text: "",
        style: STYLE_PROGRESS,
        ex_style: 0,
        x: 10,
        y: 128,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DL_STATUS,
        class_name: "STATIC",
        text: "Ready",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 142,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DL_PAUSE_RESUME,
        class_name: "BUTTON",
        text: "Pause",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 158,
        cx: 54,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DL_OPEN_PAGE,
        class_name: "BUTTON",
        text: "See all",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 68,
        y: 158,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DL_CLEAR_ALL,
        class_name: "BUTTON",
        text: "Clear",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 120,
        y: 158,
        cx: 44,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Close",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 168,
        y: 158,
        cx: 46,
        cy: 16,
    },
];

pub const DLG_DOWNLOADS_FLYOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DOWNLOADS_FLYOUT,
    title: "Downloads",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_FLYOUT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 224,
    cy: 184,
    controls: CONTROLS_DOWNLOADS_FLYOUT,
};

pub const CONTROLS_HISTORY_FLYOUT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_HIST_HEADER,
        class_name: "STATIC",
        text: "History",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 100,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_HIST_SEARCH,
        class_name: "EDIT",
        text: "",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 24,
        cx: 204,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_HIST_LIST,
        class_name: "SysListView32",
        text: "Browsing history",
        style: STYLE_LISTVIEW,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 44,
        cx: 204,
        cy: 96,
    },
    RecompControlSpec {
        id: IDC_HIST_OPEN_SELECTED,
        class_name: "BUTTON",
        text: "Open",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 10,
        y: 148,
        cx: 46,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HIST_OPEN_PAGE,
        class_name: "BUTTON",
        text: "Manage",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 60,
        y: 148,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HIST_CLEAR_DATA,
        class_name: "BUTTON",
        text: "Clear data",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 114,
        y: 148,
        cx: 52,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Close",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 170,
        y: 148,
        cx: 44,
        cy: 16,
    },
];

pub const DLG_HISTORY_FLYOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_HISTORY_FLYOUT,
    title: "History",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_FLYOUT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 224,
    cy: 174,
    controls: CONTROLS_HISTORY_FLYOUT,
};

pub const CONTROLS_SETTINGS_FLYOUT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SET_GROUP_APPEARANCE,
        class_name: "BUTTON",
        text: "Appearance",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 244,
        cy: 86,
    },
    RecompControlSpec {
        id: IDC_SET_THEME_LABEL,
        class_name: "STATIC",
        text: "Theme",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 24,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SET_THEME_COMBO,
        class_name: "COMBOBOX",
        text: "Light",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 96,
        y: 22,
        cx: 146,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_FAVBAR_CHECK,
        class_name: "BUTTON",
        text: "Show favorites bar",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 42,
        cx: 112,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_VERTICAL_TABS,
        class_name: "BUTTON",
        text: "Turn on vertical tabs",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 132,
        y: 42,
        cx: 114,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_MICA_BACKDROP,
        class_name: "BUTTON",
        text: "Windows 11 Mica title bar",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 58,
        cx: 116,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_SIDEBAR_CHECK,
        class_name: "BUTTON",
        text: "Show Edge sidebar",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 132,
        y: 58,
        cx: 114,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_GROUP_PRIVACY,
        class_name: "BUTTON",
        text: "Privacy, search, and start",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 100,
        cx: 244,
        cy: 72,
    },
    RecompControlSpec {
        id: IDC_SET_TRACKING_LABEL,
        class_name: "STATIC",
        text: "Tracking prevention",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 116,
        cx: 78,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SET_TRACKING_COMBO,
        class_name: "COMBOBOX",
        text: "Balanced",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 96,
        y: 114,
        cx: 146,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_SEARCH_LABEL,
        class_name: "STATIC",
        text: "Address bar search",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 134,
        cx: 78,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SET_SEARCH_COMBO,
        class_name: "COMBOBOX",
        text: "Bing",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 96,
        y: 132,
        cx: 146,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_HOME_LABEL,
        class_name: "STATIC",
        text: "Home page",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 152,
        cx: 78,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SET_HOME_EDIT,
        class_name: "EDIT",
        text: "edge://newtab",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 96,
        y: 150,
        cx: 146,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SET_OPEN_FULL_PAGE,
        class_name: "BUTTON",
        text: "Full settings",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 8,
        y: 178,
        cx: 68,
        cy: 16,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 144,
        y: 178,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 200,
        y: 178,
        cx: 52,
        cy: 16,
    },
];

pub const DLG_SETTINGS_FLYOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_FLYOUT,
    title: "Microsoft Edge Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 260,
    cy: 204,
    controls: CONTROLS_SETTINGS_FLYOUT,
};

pub const CONTROLS_CLEAR_DATA: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CLR_RANGE_LABEL,
        class_name: "STATIC",
        text: "Time range",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CLR_RANGE_COMBO,
        class_name: "COMBOBOX",
        text: "Last hour",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 68,
        y: 10,
        cx: 132,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CLR_HISTORY_CHECK,
        class_name: "BUTTON",
        text: "Browsing history",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CLR_DOWNLOADS_CHECK,
        class_name: "BUTTON",
        text: "Download history",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 48,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CLR_COOKIES_CHECK,
        class_name: "BUTTON",
        text: "Cookies and other site data",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 64,
        cx: 170,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CLR_CACHE_CHECK,
        class_name: "BUTTON",
        text: "Cached images and files",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 80,
        cx: 170,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CLR_SUMMARY,
        class_name: "STATIC",
        text: "Selected items will be removed.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 98,
        cx: 190,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Clear now",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 92,
        y: 116,
        cx: 52,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 150,
        y: 116,
        cx: 50,
        cy: 16,
    },
];

pub const DLG_CLEAR_DATA: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLEAR_DATA,
    title: "Clear browsing data",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 210,
    cy: 142,
    controls: CONTROLS_CLEAR_DATA,
};

pub const CONTROLS_ABOUT_EDGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_TITLE,
        class_name: "STATIC",
        text: "Microsoft Edge",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 10,
        cx: 186,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "STATIC",
        text: "Version 131.0.2903.86 (Official build) (64-bit)",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 28,
        cx: 196,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_ENGINE,
        class_name: "STATIC",
        text: "Chromium 131.0.6778.109 | Windows 11 Fluent",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 44,
        cx: 196,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_STATUS,
        class_name: "STATIC",
        text: "Microsoft Edge is up to date.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 62,
        cx: 186,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_COPYRIGHT,
        class_name: "STATIC",
        text: "Copyright Microsoft Corporation. All rights reserved.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 80,
        cx: 196,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 158,
        y: 100,
        cx: 50,
        cy: 16,
    },
];

pub const DLG_ABOUT_EDGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT_EDGE,
    title: "About Microsoft Edge",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 220,
    cy: 126,
    controls: CONTROLS_ABOUT_EDGE,
};

/// All embedded Win11 Microsoft Edge dialog specs.
pub const DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DLG_ADD_FAVORITE,
    &DLG_DOWNLOADS_FLYOUT,
    &DLG_HISTORY_FLYOUT,
    &DLG_SETTINGS_FLYOUT,
    &DLG_CLEAR_DATA,
    &DLG_ABOUT_EDGE,
];

// ---------------------------------------------------------------------------
// Authentic PE RecompMenuItem Trees (5 menus)
// ---------------------------------------------------------------------------

pub const MENU_MORE_TOOLS_SUB: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CLEAR_BROWSING_DATA,
        flags: MF_STRING,
        text: "Clear browsing data...\tCtrl+Shift+Del",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DEVTOOLS,
        flags: MF_STRING,
        text: "Developer tools\tF12",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOGGLE_SIDEBAR,
        flags: MF_STRING,
        text: "Toggle Edge sidebar",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOGGLE_VERTICAL_TABS,
        flags: MF_STRING,
        text: "Turn on vertical tabs",
        children: &[],
    },
];

pub const MENU_HELP_SUB: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ABOUT_EDGE,
        flags: MF_STRING,
        text: "About Microsoft Edge",
        children: &[],
    },
];

/// Settings and more (`...`) flyout menu.
pub const MENU_SETTINGS_ELLIPSIS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NEW_TAB,
        flags: MF_STRING,
        text: "New tab\tCtrl+T",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NEW_WINDOW,
        flags: MF_STRING,
        text: "New window\tCtrl+N",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NEW_INPRIVATE,
        flags: MF_STRING,
        text: "New InPrivate window\tCtrl+Shift+N",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ZOOM_IN,
        flags: MF_STRING,
        text: "Zoom in\tCtrl++",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ZOOM_OUT,
        flags: MF_STRING,
        text: "Zoom out\tCtrl+-",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ZOOM_RESET,
        flags: MF_STRING,
        text: "Reset zoom\tCtrl+0",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOGGLE_FAVORITES_BAR,
        flags: MF_STRING,
        text: "Favorites bar\tCtrl+Shift+B",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_HISTORY,
        flags: MF_STRING,
        text: "History\tCtrl+H",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_DOWNLOADS,
        flags: MF_STRING,
        text: "Downloads\tCtrl+J",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_EXTENSIONS,
        flags: MF_STRING,
        text: "Extensions",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FIND_IN_PAGE,
        flags: MF_STRING,
        text: "Find on page\tCtrl+F",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINT,
        flags: MF_STRING,
        text: "Print\tCtrl+P",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "More tools",
        children: MENU_MORE_TOOLS_SUB,
    },
    RecompMenuItem {
        id: IDM_OPEN_SETTINGS_DIALOG,
        flags: MF_STRING,
        text: "Settings",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Help and feedback",
        children: MENU_HELP_SUB,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXIT,
        flags: MF_STRING,
        text: "Close Microsoft Edge",
        children: &[],
    },
];

/// Tab context menu.
pub const MENU_TAB_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NEW_TAB,
        flags: MF_STRING,
        text: "New tab to the right",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NAV_RELOAD,
        flags: MF_STRING,
        text: "Refresh\tCtrl+R",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DUPLICATE_TAB,
        flags: MF_STRING,
        text: "Duplicate tab",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PIN_TAB,
        flags: MF_STRING,
        text: "Pin tab",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MUTE_TAB,
        flags: MF_STRING,
        text: "Mute tab",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLOSE_TAB,
        flags: MF_STRING,
        text: "Close tab\tCtrl+W",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLOSE_OTHER_TABS,
        flags: MF_STRING,
        text: "Close other tabs",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLOSE_TABS_RIGHT,
        flags: MF_STRING,
        text: "Close tabs to the right",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REOPEN_CLOSED_TAB,
        flags: MF_STRING,
        text: "Reopen closed tab\tCtrl+Shift+T",
        children: &[],
    },
];

/// Favorites bar item context menu.
pub const MENU_FAVORITE_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NEW_TAB,
        flags: MF_STRING,
        text: "Open in new tab",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FAVORITE,
        flags: MF_STRING,
        text: "Edit",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DELETE_FAVORITE,
        flags: MF_STRING,
        text: "Delete",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOGGLE_FAVORITES_BAR,
        flags: MF_STRING,
        text: "Show favorites bar",
        children: &[],
    },
];

/// Omnibox context menu.
pub const MENU_OMNIBOX_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_COPY_URL,
        flags: MF_STRING,
        text: "Copy",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PASTE_AND_GO,
        flags: MF_STRING,
        text: "Paste and go",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SELECT_ALL_URL,
        flags: MF_STRING,
        text: "Select all",
        children: &[],
    },
];

/// Web page context menu.
pub const MENU_PAGE_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NAV_BACK,
        flags: MF_STRING,
        text: "Back\tAlt+Left",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NAV_FORWARD,
        flags: MF_STRING,
        text: "Forward\tAlt+Right",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NAV_RELOAD,
        flags: MF_STRING,
        text: "Refresh\tCtrl+R",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ADD_FAVORITE,
        flags: MF_STRING,
        text: "Add this page to favorites\tCtrl+D",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINT,
        flags: MF_STRING,
        text: "Print\tCtrl+P",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SOURCE,
        flags: MF_STRING,
        text: "View page source",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DEVTOOLS,
        flags: MF_STRING,
        text: "Inspect\tF12",
        children: &[],
    },
];

/// All embedded Win11 Microsoft Edge menu trees.
pub const MENU_TREES: &[(&str, &[RecompMenuItem])] = &[
    ("SettingsAndMore", MENU_SETTINGS_ELLIPSIS),
    ("TabContext", MENU_TAB_CONTEXT),
    ("FavoriteContext", MENU_FAVORITE_CONTEXT),
    ("OmniboxContext", MENU_OMNIBOX_CONTEXT),
    ("PageContext", MENU_PAGE_CONTEXT),
];

// ---------------------------------------------------------------------------
// Authentic RecompAccel Accelerator Table
// ---------------------------------------------------------------------------

pub const EDGE_ACCELS: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'T' as u16, cmd: IDM_NEW_TAB as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: IDM_NEW_WINDOW as u16 },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'N' as u16,
        cmd: IDM_NEW_INPRIVATE as u16,
    },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'W' as u16, cmd: IDM_CLOSE_TAB as u16 },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'T' as u16,
        cmd: IDM_REOPEN_CLOSED_TAB as u16,
    },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_TAB, cmd: IDM_NEXT_TAB as u16 },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: VK_TAB,
        cmd: IDM_PREV_TAB as u16,
    },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'L' as u16, cmd: IDM_FOCUS_OMNIBOX as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'D' as u16, cmd: IDM_FOCUS_OMNIBOX as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'D' as u16, cmd: IDM_ADD_FAVORITE as u16 },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'B' as u16,
        cmd: IDM_TOGGLE_FAVORITES_BAR as u16,
    },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'J' as u16, cmd: IDM_OPEN_DOWNLOADS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'H' as u16, cmd: IDM_OPEN_HISTORY as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'F' as u16, cmd: IDM_FIND_IN_PAGE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'P' as u16, cmd: IDM_PRINT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'R' as u16, cmd: IDM_NAV_RELOAD as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F5, cmd: IDM_NAV_RELOAD as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_LEFT, cmd: IDM_NAV_BACK as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_RIGHT, cmd: IDM_NAV_FORWARD as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_OEM_PLUS, cmd: IDM_ZOOM_IN as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_OEM_MINUS, cmd: IDM_ZOOM_OUT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'0' as u16, cmd: IDM_ZOOM_RESET as u16 },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: VK_DELETE,
        cmd: IDM_CLEAR_BROWSING_DATA as u16,
    },
    RecompAccel { virt: FVIRTKEY, key: VK_F11, cmd: IDM_TOGGLE_FULLSCREEN as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F12, cmd: IDM_DEVTOOLS as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_ESCAPE, cmd: IDM_CLOSE_FLYOUT as u16 },
];

// ---------------------------------------------------------------------------
// Browser Domain State Models
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgeTheme {
    Light,
    Dark,
    System,
}

impl EdgeTheme {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Light => "Light",
            Self::Dark => "Dark",
            Self::System => "System default",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Light => Self::Dark,
            Self::Dark => Self::System,
            Self::System => Self::Light,
        }
    }

    pub const fn is_dark(self) -> bool {
        matches!(self, Self::Dark)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrackingPrevention {
    Basic,
    Balanced,
    Strict,
}

impl TrackingPrevention {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Basic => "Basic",
            Self::Balanced => "Balanced",
            Self::Strict => "Strict",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Basic => Self::Balanced,
            Self::Balanced => Self::Strict,
            Self::Strict => Self::Basic,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SearchEngine {
    Bing,
    Google,
    DuckDuckGo,
}

impl SearchEngine {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Bing => "Bing",
            Self::Google => "Google",
            Self::DuckDuckGo => "DuckDuckGo",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Bing => Self::Google,
            Self::Google => Self::DuckDuckGo,
            Self::DuckDuckGo => Self::Bing,
        }
    }

    pub fn build_query_url(self, query: &str) -> String {
        let encoded = query.trim().replace(' ', "+");
        match self {
            Self::Bing => format!("https://www.bing.com/search?q={encoded}"),
            Self::Google => format!("https://www.google.com/search?q={encoded}"),
            Self::DuckDuckGo => format!("https://duckduckgo.com/?q={encoded}"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClearTimeRange {
    LastHour,
    Last24Hours,
    Last7Days,
    AllTime,
}

impl ClearTimeRange {
    pub const fn label(self) -> &'static str {
        match self {
            Self::LastHour => "Last hour",
            Self::Last24Hours => "Last 24 hours",
            Self::Last7Days => "Last 7 days",
            Self::AllTime => "All time",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::LastHour => Self::Last24Hours,
            Self::Last24Hours => Self::Last7Days,
            Self::Last7Days => Self::AllTime,
            Self::AllTime => Self::LastHour,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgePageKind {
    NewTab,
    Settings,
    Downloads,
    History,
    Extensions,
    About,
    WebDocument,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TabNavEntry {
    pub title: String,
    pub url: String,
    pub kind: EdgePageKind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EdgeTab {
    pub id: u32,
    pub title: String,
    pub url: String,
    pub kind: EdgePageKind,
    pub history: Vec<TabNavEntry>,
    pub history_index: usize,
    pub pinned: bool,
    pub muted: bool,
    pub loading: bool,
    pub is_secure: bool,
    pub favicon_color: [u8; 4],
}

impl EdgeTab {
    pub fn new(id: u32, url: &str) -> Self {
        let (title, kind, is_secure, color) = classify_url(url);
        let entry = TabNavEntry {
            title: title.clone(),
            url: url.to_string(),
            kind,
        };
        Self {
            id,
            title,
            url: url.to_string(),
            kind,
            history: vec![entry],
            history_index: 0,
            pinned: false,
            muted: false,
            loading: false,
            is_secure,
            favicon_color: color,
        }
    }

    pub fn navigate(&mut self, url: &str) {
        let (title, kind, is_secure, color) = classify_url(url);
        if self.history_index + 1 < self.history.len() {
            self.history.truncate(self.history_index + 1);
        }
        self.history.push(TabNavEntry {
            title: title.clone(),
            url: url.to_string(),
            kind,
        });
        self.history_index = self.history.len() - 1;
        self.title = title;
        self.url = url.to_string();
        self.kind = kind;
        self.is_secure = is_secure;
        self.favicon_color = color;
        self.loading = false;
    }

    pub fn can_go_back(&self) -> bool {
        self.history_index > 0
    }

    pub fn can_go_forward(&self) -> bool {
        self.history_index + 1 < self.history.len()
    }

    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_index -= 1;
        self.apply_history_entry();
        true
    }

    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_index += 1;
        self.apply_history_entry();
        true
    }

    fn apply_history_entry(&mut self) {
        if let Some(entry) = self.history.get(self.history_index).cloned() {
            let (_, _, is_secure, color) = classify_url(&entry.url);
            self.title = entry.title;
            self.url = entry.url;
            self.kind = entry.kind;
            self.is_secure = is_secure;
            self.favicon_color = color;
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FavoriteItem {
    pub id: u32,
    pub title: String,
    pub url: String,
    pub folder: String,
    pub badge_color: [u8; 4],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DownloadStatus {
    InProgress,
    Paused,
    Completed,
    Canceled,
}

impl DownloadStatus {
    pub const fn label(self) -> &'static str {
        match self {
            Self::InProgress => "Downloading",
            Self::Paused => "Paused",
            Self::Completed => "Completed",
            Self::Canceled => "Canceled",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DownloadItem {
    pub id: u32,
    pub filename: String,
    pub source_url: String,
    pub received_bytes: u64,
    pub total_bytes: u64,
    pub status: DownloadStatus,
}

impl DownloadItem {
    pub fn progress_pct(&self) -> u8 {
        if self.status == DownloadStatus::Completed {
            return 100;
        }
        if self.total_bytes == 0 {
            return 0;
        }
        ((self.received_bytes.saturating_mul(100)) / self.total_bytes).min(100) as u8
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryRecord {
    pub id: u32,
    pub title: String,
    pub url: String,
    pub timestamp: String,
    pub visit_count: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SuggestionKind {
    Favorite,
    History,
    InternalPage,
    Search,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OmniboxSuggestion {
    pub title: String,
    pub url: String,
    pub kind: SuggestionKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DevToolsTab {
    Elements,
    Console,
    Network,
}

impl DevToolsTab {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Elements => "Elements",
            Self::Console => "Console",
            Self::Network => "Network",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OmniboxState {
    pub text: String,
    pub focused: bool,
    pub selected_all: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EdgeSettings {
    pub theme: EdgeTheme,
    pub tracking_prevention: TrackingPrevention,
    pub search_engine: SearchEngine,
    pub show_favorites_bar: bool,
    pub vertical_tabs: bool,
    pub mica_backdrop: bool,
    pub rounded_tabs: bool,
    pub sidebar_visible: bool,
    pub home_url: String,
}

impl Default for EdgeSettings {
    fn default() -> Self {
        Self {
            theme: EdgeTheme::Light,
            tracking_prevention: TrackingPrevention::Balanced,
            search_engine: SearchEngine::Bing,
            show_favorites_bar: true,
            vertical_tabs: false,
            mica_backdrop: true,
            rounded_tabs: true,
            sidebar_visible: true,
            home_url: "edge://newtab".to_string(),
        }
    }
}

#[derive(Clone, Debug)]
pub enum ActiveFlyout {
    SettingsMenu,
    ProfileMenu,
    Downloads(RecompDialogTree),
    History(RecompDialogTree),
    SettingsDialog(RecompDialogTree),
    AddFavorite(RecompDialogTree),
    ClearData(RecompDialogTree),
    About(RecompDialogTree),
}

impl ActiveFlyout {
    pub fn dialog_res_id(&self) -> Option<u32> {
        match self {
            Self::SettingsMenu | Self::ProfileMenu => None,
            Self::Downloads(t)
            | Self::History(t)
            | Self::SettingsDialog(t)
            | Self::AddFavorite(t)
            | Self::ClearData(t)
            | Self::About(t) => Some(t.dialog_res_id),
        }
    }

    pub fn tree(&self) -> Option<&RecompDialogTree> {
        match self {
            Self::SettingsMenu | Self::ProfileMenu => None,
            Self::Downloads(t)
            | Self::History(t)
            | Self::SettingsDialog(t)
            | Self::AddFavorite(t)
            | Self::ClearData(t)
            | Self::About(t) => Some(t),
        }
    }

    pub fn tree_mut(&mut self) -> Option<&mut RecompDialogTree> {
        match self {
            Self::SettingsMenu | Self::ProfileMenu => None,
            Self::Downloads(t)
            | Self::History(t)
            | Self::SettingsDialog(t)
            | Self::AddFavorite(t)
            | Self::ClearData(t)
            | Self::About(t) => Some(t),
        }
    }
}

// ---------------------------------------------------------------------------
// Layout & Hit-Test Geometry
// ---------------------------------------------------------------------------

pub const TAB_STRIP_HEIGHT: i32 = 40;
pub const TOOLBAR_HEIGHT: i32 = 42;
pub const FAVORITES_BAR_HEIGHT: i32 = 30;
pub const SIDEBAR_WIDTH: i32 = 44;
pub const VERTICAL_TABS_WIDTH: i32 = 196;
pub const CAPTION_BTN_WIDTH: i32 = 46;
pub const CAPTION_BTN_HEIGHT: i32 = 32;
pub const DIALOG_HEADER_HEIGHT: i32 = 28;
pub const MENU_FLYOUT_WIDTH: i32 = 236;
pub const MENU_ITEM_HEIGHT: i32 = 26;
pub const MENU_SEP_HEIGHT: i32 = 9;
pub const OMNIBOX_SUGGESTION_HEIGHT: i32 = 28;
pub const FIND_BAR_WIDTH: i32 = 264;
pub const FIND_BAR_HEIGHT: i32 = 34;
pub const DEVTOOLS_HEIGHT: i32 = 152;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TabLayout {
    pub index: usize,
    pub rect: PxRect,
    pub close_rect: Option<PxRect>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EdgeLayout {
    pub width: i32,
    pub height: i32,
    pub tab_strip_rect: PxRect,
    pub tabs: Vec<TabLayout>,
    pub new_tab_btn: PxRect,
    pub caption_min: PxRect,
    pub caption_max: PxRect,
    pub caption_close: PxRect,
    pub toolbar_rect: PxRect,
    pub back_btn: PxRect,
    pub forward_btn: PxRect,
    pub reload_btn: PxRect,
    pub home_btn: PxRect,
    pub omnibox_rect: PxRect,
    pub favorite_star_btn: PxRect,
    pub downloads_btn: PxRect,
    pub history_btn: PxRect,
    pub favorites_btn: PxRect,
    pub profile_btn: PxRect,
    pub settings_menu_btn: PxRect,
    pub favorites_bar_rect: Option<PxRect>,
    pub favorite_items: Vec<(usize, PxRect)>,
    pub vertical_tabs_rect: Option<PxRect>,
    pub inprivate_badge_rect: Option<PxRect>,
    pub sidebar_rect: Option<PxRect>,
    pub content_rect: PxRect,
    pub ntp_quick_links: Vec<(usize, PxRect)>,
    pub omnibox_dropdown_rect: Option<PxRect>,
    pub omnibox_suggestion_rects: Vec<(usize, PxRect)>,
    pub find_bar_rect: Option<PxRect>,
    pub find_bar_close_rect: Option<PxRect>,
    pub devtools_rect: Option<PxRect>,
    pub devtools_tab_rects: Vec<(DevToolsTab, PxRect)>,
    pub flyout_rect: Option<PxRect>,
    pub menu_items: Vec<(u32, PxRect)>,
    pub profile_menu_items: Vec<(u32, PxRect)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgeHitTarget {
    None,
    Tab(usize),
    TabClose(usize),
    NewTabButton,
    CaptionMinimize,
    CaptionMaximize,
    CaptionClose,
    NavBack,
    NavForward,
    NavReload,
    NavHome,
    Omnibox,
    OmniboxSuggestionItem(usize),
    FavoriteStar,
    DownloadsButton,
    HistoryButton,
    FavoritesButton,
    ProfileButton,
    SettingsMenuButton,
    FavoriteBarItem(usize),
    NewTabQuickLink(usize),
    FindBarClose,
    DevToolsTab(DevToolsTab),
    Sidebar,
    ContentArea,
    SettingsMenuItem(u32),
    ProfileMenuItem(u32),
    FlyoutDialogControl(u32),
    FlyoutDialogFrame,
}

// ---------------------------------------------------------------------------
// Main Interactive EdgeWin11Recomp State Machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct EdgeWin11Recomp {
    pub tabs: Vec<EdgeTab>,
    pub active_tab: usize,
    pub closed_tabs: Vec<EdgeTab>,
    pub next_tab_id: u32,
    pub omnibox: OmniboxState,
    pub favorites: Vec<FavoriteItem>,
    pub next_fav_id: u32,
    pub downloads: Vec<DownloadItem>,
    pub next_dl_id: u32,
    pub history: Vec<HistoryRecord>,
    pub next_hist_id: u32,
    pub settings: EdgeSettings,
    pub active_flyout: Option<ActiveFlyout>,
    pub zoom_percent: u16,
    pub in_private: bool,
    pub fullscreen: bool,
    pub devtools_open: bool,
    pub find_bar_open: bool,
    pub find_query: String,
    pub clear_range: ClearTimeRange,
    pub clear_history_flag: bool,
    pub clear_downloads_flag: bool,
    pub clear_cookies_flag: bool,
    pub clear_cache_flag: bool,
    pub clipboard_text: String,
    pub status_message: String,
    pub exit_requested: bool,
    pub window_count: u32,
    pub print_count: u32,
    pub minimized: bool,
    pub reload_count: u32,
    pub omnibox_selected_suggestion: Option<usize>,
    pub selected_download_index: usize,
    pub downloads_filter: String,
    pub selected_history_index: usize,
    pub history_filter: String,
    pub add_favorite_folder: String,
    pub active_devtools_tab: DevToolsTab,
    pub cookies_cleared_count: u32,
    pub cache_cleared_count: u32,
    pub hovered_target: EdgeHitTarget,
    pub profile_name: String,
    pub profile_email: String,
    pub profile_sync_enabled: bool,
    settings_backup: Option<EdgeSettings>,
}

impl Default for EdgeWin11Recomp {
    fn default() -> Self {
        Self::new()
    }
}

impl EdgeWin11Recomp {
    pub fn new() -> Self {
        let initial_tab = EdgeTab::new(1, "edge://newtab");
        let favorites = vec![
            FavoriteItem {
                id: 1,
                title: "MSN".to_string(),
                url: "https://www.msn.com".to_string(),
                folder: "Favorites bar".to_string(),
                badge_color: [0x00, 0x78, 0xD4, 0xFF],
            },
            FavoriteItem {
                id: 2,
                title: "Bing".to_string(),
                url: "https://www.bing.com".to_string(),
                folder: "Favorites bar".to_string(),
                badge_color: [0x00, 0x82, 0x72, 0xFF],
            },
            FavoriteItem {
                id: 3,
                title: "Microsoft 365".to_string(),
                url: "https://www.office.com".to_string(),
                folder: "Favorites bar".to_string(),
                badge_color: [0xD8, 0x3B, 0x01, 0xFF],
            },
            FavoriteItem {
                id: 4,
                title: "GitHub".to_string(),
                url: "https://github.com".to_string(),
                folder: "Favorites bar".to_string(),
                badge_color: [0x24, 0x29, 0x2F, 0xFF],
            },
            FavoriteItem {
                id: 5,
                title: "MDN Docs".to_string(),
                url: "https://developer.mozilla.org".to_string(),
                folder: "Favorites bar".to_string(),
                badge_color: [0x1B, 0x1B, 0x1B, 0xFF],
            },
        ];
        let downloads = vec![
            DownloadItem {
                id: 1,
                filename: "Windows11-SDK-22621.iso".to_string(),
                source_url: "https://download.microsoft.com/sdk/Windows11-SDK-22621.iso".to_string(),
                received_bytes: 320_000_000,
                total_bytes: 500_000_000,
                status: DownloadStatus::InProgress,
            },
            DownloadItem {
                id: 2,
                filename: "EdgeWebView2Runtime.exe".to_string(),
                source_url: "https://msedge.sf.dl.delivery.mp.microsoft.com/EdgeWebView2Runtime.exe"
                    .to_string(),
                received_bytes: 168_420_000,
                total_bytes: 168_420_000,
                status: DownloadStatus::Completed,
            },
        ];
        let history = vec![
            HistoryRecord {
                id: 1,
                title: "Microsoft Learn".to_string(),
                url: "https://learn.microsoft.com".to_string(),
                timestamp: "Today 13:40".to_string(),
                visit_count: 4,
            },
            HistoryRecord {
                id: 2,
                title: "GitHub".to_string(),
                url: "https://github.com".to_string(),
                timestamp: "Today 12:15".to_string(),
                visit_count: 9,
            },
            HistoryRecord {
                id: 3,
                title: "Bing".to_string(),
                url: "https://www.bing.com".to_string(),
                timestamp: "Today 11:02".to_string(),
                visit_count: 6,
            },
        ];

        Self {
            tabs: vec![initial_tab],
            active_tab: 0,
            closed_tabs: Vec::new(),
            next_tab_id: 2,
            omnibox: OmniboxState {
                text: "edge://newtab".to_string(),
                focused: false,
                selected_all: false,
            },
            favorites,
            next_fav_id: 6,
            downloads,
            next_dl_id: 3,
            history,
            next_hist_id: 4,
            settings: EdgeSettings::default(),
            active_flyout: None,
            zoom_percent: 100,
            in_private: false,
            fullscreen: false,
            devtools_open: false,
            find_bar_open: false,
            find_query: String::new(),
            clear_range: ClearTimeRange::LastHour,
            clear_history_flag: true,
            clear_downloads_flag: true,
            clear_cookies_flag: true,
            clear_cache_flag: true,
            clipboard_text: "https://learn.microsoft.com".to_string(),
            status_message: "Ready".to_string(),
            exit_requested: false,
            window_count: 1,
            print_count: 0,
            minimized: false,
            reload_count: 0,
            omnibox_selected_suggestion: None,
            selected_download_index: 0,
            downloads_filter: String::new(),
            selected_history_index: 0,
            history_filter: String::new(),
            add_favorite_folder: "Favorites bar".to_string(),
            active_devtools_tab: DevToolsTab::Elements,
            cookies_cleared_count: 0,
            cache_cleared_count: 0,
            hovered_target: EdgeHitTarget::None,
            profile_name: "Darcy Reed".to_string(),
            profile_email: "darcy.reed@vibeos.local".to_string(),
            profile_sync_enabled: true,
            settings_backup: None,
        }
    }

    pub fn current_tab(&self) -> Option<&EdgeTab> {
        self.tabs.get(self.active_tab)
    }

    pub fn current_tab_mut(&mut self) -> Option<&mut EdgeTab> {
        self.tabs.get_mut(self.active_tab)
    }

    pub fn sync_omnibox_from_active_tab(&mut self) {
        if let Some(tab) = self.tabs.get(self.active_tab) {
            self.omnibox.text = tab.url.clone();
            self.omnibox.selected_all = false;
        }
    }

    pub fn is_active_tab_favorited(&self) -> bool {
        if let Some(tab) = self.current_tab() {
            self.favorites.iter().any(|f| f.url == tab.url)
        } else {
            false
        }
    }

    // -----------------------------------------------------------------------
    // Tab management
    // -----------------------------------------------------------------------

    pub fn new_tab(&mut self, url: &str) -> usize {
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        let tab = EdgeTab::new(id, url);
        self.tabs.push(tab);
        self.active_tab = self.tabs.len() - 1;
        self.record_history_if_applicable(url);
        self.sync_omnibox_from_active_tab();
        self.active_tab
    }

    pub fn select_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        self.active_tab = index;
        self.sync_omnibox_from_active_tab();
        true
    }

    pub fn close_tab(&mut self, index: usize) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        let removed = self.tabs.remove(index);
        self.closed_tabs.push(removed);
        if self.tabs.is_empty() {
            let id = self.next_tab_id;
            self.next_tab_id += 1;
            self.tabs.push(EdgeTab::new(id, &self.settings.home_url));
            self.active_tab = 0;
        } else if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        } else if index < self.active_tab {
            self.active_tab -= 1;
        }
        self.sync_omnibox_from_active_tab();
        true
    }

    pub fn reopen_closed_tab(&mut self) -> bool {
        if let Some(tab) = self.closed_tabs.pop() {
            self.tabs.push(tab);
            self.active_tab = self.tabs.len() - 1;
            self.sync_omnibox_from_active_tab();
            true
        } else {
            false
        }
    }

    pub fn duplicate_active_tab(&mut self) -> bool {
        let Some(src) = self.current_tab().cloned() else {
            return false;
        };
        let id = self.next_tab_id;
        self.next_tab_id += 1;
        let mut dup = src;
        dup.id = id;
        dup.pinned = false;
        let insert_idx = (self.active_tab + 1).min(self.tabs.len());
        self.tabs.insert(insert_idx, dup);
        self.active_tab = insert_idx;
        self.sync_omnibox_from_active_tab();
        true
    }

    pub fn toggle_pin_active_tab(&mut self) -> bool {
        let Some(tab) = self.current_tab_mut() else {
            return false;
        };
        tab.pinned = !tab.pinned;
        true
    }

    pub fn toggle_mute_active_tab(&mut self) -> bool {
        let Some(tab) = self.current_tab_mut() else {
            return false;
        };
        tab.muted = !tab.muted;
        true
    }

    pub fn close_other_tabs(&mut self) -> bool {
        if self.tabs.len() <= 1 {
            return false;
        }
        let keep_id = self.tabs[self.active_tab].id;
        let mut kept = Vec::new();
        for tab in self.tabs.drain(..) {
            if tab.id == keep_id || tab.pinned {
                kept.push(tab);
            } else {
                self.closed_tabs.push(tab);
            }
        }
        self.tabs = kept;
        self.active_tab = self
            .tabs
            .iter()
            .position(|t| t.id == keep_id)
            .unwrap_or(0);
        self.sync_omnibox_from_active_tab();
        true
    }

    pub fn close_tabs_to_right(&mut self) -> bool {
        if self.active_tab + 1 >= self.tabs.len() {
            return false;
        }
        let tail: Vec<EdgeTab> = self.tabs.drain((self.active_tab + 1)..).collect();
        for tab in tail {
            if tab.pinned {
                self.tabs.push(tab);
            } else {
                self.closed_tabs.push(tab);
            }
        }
        true
    }

    pub fn move_tab(&mut self, from: usize, to: usize) -> bool {
        if from >= self.tabs.len() || to >= self.tabs.len() || from == to {
            return false;
        }
        let active_id = self.tabs.get(self.active_tab).map(|t| t.id);
        let tab = self.tabs.remove(from);
        self.tabs.insert(to, tab);
        if let Some(aid) = active_id {
            if let Some(pos) = self.tabs.iter().position(|t| t.id == aid) {
                self.active_tab = pos;
            }
        }
        true
    }

    pub fn effective_tracking_prevention(&self) -> TrackingPrevention {
        if self.in_private {
            TrackingPrevention::Strict
        } else {
            self.settings.tracking_prevention
        }
    }

    pub fn restore_window(&mut self) {
        self.minimized = false;
        self.status_message = "Window restored".to_string();
    }

    // -----------------------------------------------------------------------
    // Navigation & Omnibox
    // -----------------------------------------------------------------------

    pub fn navigate_omnibox(&mut self, input: &str) -> String {
        let resolved = resolve_omnibox_input(input, self.settings.search_engine);
        self.omnibox_selected_suggestion = None;
        self.navigate_active_tab(&resolved);
        resolved
    }

    pub fn omnibox_suggestions(&self) -> Vec<OmniboxSuggestion> {
        let query = self.omnibox.text.trim();
        let lower = query.to_ascii_lowercase();
        let mut out = Vec::new();
        let mut seen_urls: Vec<String> = Vec::new();

        for fav in &self.favorites {
            if lower.is_empty()
                || fav.title.to_ascii_lowercase().contains(&lower)
                || fav.url.to_ascii_lowercase().contains(&lower)
            {
                if !seen_urls.contains(&fav.url) {
                    seen_urls.push(fav.url.clone());
                    out.push(OmniboxSuggestion {
                        title: fav.title.clone(),
                        url: fav.url.clone(),
                        kind: SuggestionKind::Favorite,
                    });
                }
            }
            if out.len() >= 4 {
                break;
            }
        }

        if !self.in_private {
            for rec in &self.history {
                if lower.is_empty()
                    || rec.title.to_ascii_lowercase().contains(&lower)
                    || rec.url.to_ascii_lowercase().contains(&lower)
                {
                    if !seen_urls.contains(&rec.url) {
                        seen_urls.push(rec.url.clone());
                        out.push(OmniboxSuggestion {
                            title: rec.title.clone(),
                            url: rec.url.clone(),
                            kind: SuggestionKind::History,
                        });
                    }
                }
                if out.len() >= 6 {
                    break;
                }
            }
        }

        let internal_pages = [
            ("Settings", "edge://settings"),
            ("Downloads", "edge://downloads"),
            ("History", "edge://history"),
            ("Extensions", "edge://extensions"),
            ("About Microsoft Edge", "edge://version"),
        ];
        if lower.starts_with("edge") || lower.is_empty() {
            for (title, url) in internal_pages {
                if (lower.is_empty() || url.contains(&lower) || title.to_ascii_lowercase().contains(&lower))
                    && !seen_urls.iter().any(|u| u == url)
                    && out.len() < 7
                {
                    seen_urls.push(url.to_string());
                    out.push(OmniboxSuggestion {
                        title: title.to_string(),
                        url: url.to_string(),
                        kind: SuggestionKind::InternalPage,
                    });
                }
            }
        }

        if !query.is_empty() {
            let search_url = self.settings.search_engine.build_query_url(query);
            out.push(OmniboxSuggestion {
                title: format!("{} - {} Search", query, self.settings.search_engine.label()),
                url: search_url,
                kind: SuggestionKind::Search,
            });
        }

        out.truncate(6);
        out
    }

    pub fn omnibox_type_char(&mut self, ch: char) -> bool {
        if !self.omnibox.focused || ch.is_control() {
            return false;
        }
        if self.omnibox.selected_all {
            self.omnibox.text.clear();
            self.omnibox.selected_all = false;
        }
        self.omnibox.text.push(ch);
        self.omnibox_selected_suggestion = None;
        true
    }

    pub fn omnibox_backspace(&mut self) -> bool {
        if !self.omnibox.focused {
            return false;
        }
        if self.omnibox.selected_all {
            self.omnibox.text.clear();
            self.omnibox.selected_all = false;
        } else {
            self.omnibox.text.pop();
        }
        self.omnibox_selected_suggestion = None;
        true
    }

    pub fn omnibox_select_next_suggestion(&mut self) -> bool {
        if !self.omnibox.focused {
            return false;
        }
        let count = self.omnibox_suggestions().len();
        if count == 0 {
            self.omnibox_selected_suggestion = None;
            return false;
        }
        let next = match self.omnibox_selected_suggestion {
            None => 0,
            Some(i) => (i + 1) % count,
        };
        self.omnibox_selected_suggestion = Some(next);
        true
    }

    pub fn omnibox_select_prev_suggestion(&mut self) -> bool {
        if !self.omnibox.focused {
            return false;
        }
        let count = self.omnibox_suggestions().len();
        if count == 0 {
            self.omnibox_selected_suggestion = None;
            return false;
        }
        let prev = match self.omnibox_selected_suggestion {
            None | Some(0) => count - 1,
            Some(i) => i - 1,
        };
        self.omnibox_selected_suggestion = Some(prev);
        true
    }

    pub fn omnibox_submit(&mut self) -> Option<String> {
        if !self.omnibox.focused {
            return None;
        }
        let suggestions = self.omnibox_suggestions();
        if let Some(sel) = self.omnibox_selected_suggestion {
            if let Some(s) = suggestions.get(sel) {
                let target = s.url.clone();
                self.omnibox_selected_suggestion = None;
                self.navigate_active_tab(&target);
                return Some(target);
            }
        }
        let text = self.omnibox.text.clone();
        Some(self.navigate_omnibox(&text))
    }

    pub fn handle_key_char(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        if self.omnibox.focused {
            return self.omnibox_type_char(ch);
        }
        if self.find_bar_open {
            self.find_query.push(ch);
            self.status_message = format!("Find: {}", self.find_query);
            return true;
        }
        match &self.active_flyout {
            Some(ActiveFlyout::Downloads(_)) => {
                let mut q = self.downloads_filter.clone();
                q.push(ch);
                self.set_downloads_filter(&q);
                true
            }
            Some(ActiveFlyout::History(_)) => {
                let mut q = self.history_filter.clone();
                q.push(ch);
                self.set_history_filter(&q);
                true
            }
            _ => false,
        }
    }

    pub fn handle_key_down(&mut self, vk: u16, ctrl: bool, shift: bool, alt: bool) -> bool {
        if ctrl || alt || matches!(vk, VK_F5 | VK_F11 | VK_F12 | VK_ESCAPE) {
            let mut virt = FVIRTKEY;
            if ctrl {
                virt |= FCONTROL;
            }
            if shift {
                virt |= FSHIFT;
            }
            if alt {
                virt |= FALT;
            }
            if self.handle_accel(virt, vk) {
                return true;
            }
        }
        if self.omnibox.focused {
            return match vk {
                VK_RETURN => self.omnibox_submit().is_some(),
                VK_BACK => self.omnibox_backspace(),
                VK_DOWN => self.omnibox_select_next_suggestion(),
                VK_UP => self.omnibox_select_prev_suggestion(),
                _ => false,
            };
        }
        if self.find_bar_open && vk == VK_BACK {
            self.find_query.pop();
            return true;
        }
        match &self.active_flyout {
            Some(ActiveFlyout::Downloads(_)) => match vk {
                VK_BACK => {
                    let mut q = self.downloads_filter.clone();
                    q.pop();
                    self.set_downloads_filter(&q);
                    true
                }
                VK_DOWN => {
                    let len = self.filtered_downloads().len();
                    if len > 0 {
                        self.select_download((self.selected_download_index + 1) % len);
                        true
                    } else {
                        false
                    }
                }
                VK_UP => {
                    let len = self.filtered_downloads().len();
                    if len > 0 {
                        let prev = if self.selected_download_index == 0 {
                            len - 1
                        } else {
                            self.selected_download_index - 1
                        };
                        self.select_download(prev);
                        true
                    } else {
                        false
                    }
                }
                _ => false,
            },
            Some(ActiveFlyout::History(_)) => match vk {
                VK_BACK => {
                    let mut q = self.history_filter.clone();
                    q.pop();
                    self.set_history_filter(&q);
                    true
                }
                VK_DOWN => {
                    let len = self.filtered_history().len();
                    if len > 0 {
                        self.select_history_entry((self.selected_history_index + 1) % len);
                        true
                    } else {
                        false
                    }
                }
                VK_UP => {
                    let len = self.filtered_history().len();
                    if len > 0 {
                        let prev = if self.selected_history_index == 0 {
                            len - 1
                        } else {
                            self.selected_history_index - 1
                        };
                        self.select_history_entry(prev);
                        true
                    } else {
                        false
                    }
                }
                VK_RETURN => self.handle_dialog_control_click(IDC_HIST_OPEN_SELECTED),
                _ => false,
            },
            _ => false,
        }
    }

    pub fn navigate_active_tab(&mut self, url: &str) {
        if let Some(tab) = self.current_tab_mut() {
            tab.navigate(url);
        }
        self.record_history_if_applicable(url);
        self.omnibox.focused = false;
        self.sync_omnibox_from_active_tab();
        self.status_message = format!("Loaded {url}");
    }

    pub fn go_back(&mut self) -> bool {
        let ok = self.current_tab_mut().map(|t| t.go_back()).unwrap_or(false);
        if ok {
            self.sync_omnibox_from_active_tab();
        }
        ok
    }

    pub fn go_forward(&mut self) -> bool {
        let ok = self
            .current_tab_mut()
            .map(|t| t.go_forward())
            .unwrap_or(false);
        if ok {
            self.sync_omnibox_from_active_tab();
        }
        ok
    }

    fn record_history_if_applicable(&mut self, url: &str) {
        if self.in_private || url.starts_with("edge://") {
            return;
        }
        let (title, _, _, _) = classify_url(url);
        if let Some(existing) = self.history.iter_mut().find(|h| h.url == url) {
            existing.visit_count += 1;
            existing.timestamp = "Just now".to_string();
            return;
        }
        let id = self.next_hist_id;
        self.next_hist_id += 1;
        self.history.insert(
            0,
            HistoryRecord {
                id,
                title,
                url: url.to_string(),
                timestamp: "Just now".to_string(),
                visit_count: 1,
            },
        );
    }

    // -----------------------------------------------------------------------
    // Favorites, Downloads, History operations
    // -----------------------------------------------------------------------

    pub fn add_or_update_favorite(&mut self, title: &str, url: &str, folder: &str) -> u32 {
        if let Some(existing) = self.favorites.iter_mut().find(|f| f.url == url) {
            existing.title = title.to_string();
            existing.folder = folder.to_string();
            return existing.id;
        }
        let id = self.next_fav_id;
        self.next_fav_id += 1;
        let (_, _, _, color) = classify_url(url);
        self.favorites.push(FavoriteItem {
            id,
            title: title.to_string(),
            url: url.to_string(),
            folder: folder.to_string(),
            badge_color: color,
        });
        id
    }

    pub fn remove_favorite_by_url(&mut self, url: &str) -> bool {
        let before = self.favorites.len();
        self.favorites.retain(|f| f.url != url);
        self.favorites.len() != before
    }

    pub fn remove_favorite_by_id(&mut self, id: u32) -> bool {
        let before = self.favorites.len();
        self.favorites.retain(|f| f.id != id);
        self.favorites.len() != before
    }

    pub fn edit_favorite(&mut self, id: u32, title: &str, url: &str, folder: &str) -> bool {
        if let Some(fav) = self.favorites.iter_mut().find(|f| f.id == id) {
            let (_, _, _, color) = classify_url(url);
            fav.title = title.to_string();
            fav.url = url.to_string();
            fav.folder = folder.to_string();
            fav.badge_color = color;
            true
        } else {
            false
        }
    }

    pub fn filtered_downloads(&self) -> Vec<(usize, &DownloadItem)> {
        let q = self.downloads_filter.trim().to_ascii_lowercase();
        self.downloads
            .iter()
            .enumerate()
            .filter(|(_, d)| {
                q.is_empty()
                    || d.filename.to_ascii_lowercase().contains(&q)
                    || d.source_url.to_ascii_lowercase().contains(&q)
            })
            .collect()
    }

    pub fn set_downloads_filter(&mut self, query: &str) {
        self.downloads_filter = query.to_string();
        self.selected_download_index = 0;
        self.sync_active_flyout_controls();
    }

    pub fn select_download(&mut self, index: usize) -> bool {
        let len = self.filtered_downloads().len();
        if index >= len {
            return false;
        }
        self.selected_download_index = index;
        self.sync_active_flyout_controls();
        true
    }

    pub fn cancel_download(&mut self, id: u32) -> bool {
        if let Some(dl) = self.downloads.iter_mut().find(|d| d.id == id) {
            if matches!(dl.status, DownloadStatus::InProgress | DownloadStatus::Paused) {
                dl.status = DownloadStatus::Canceled;
                self.sync_active_flyout_controls();
                return true;
            }
        }
        false
    }

    pub fn retry_download(&mut self, id: u32) -> bool {
        if let Some(dl) = self.downloads.iter_mut().find(|d| d.id == id) {
            if dl.status == DownloadStatus::Canceled {
                dl.received_bytes = 0;
                dl.status = DownloadStatus::InProgress;
                self.sync_active_flyout_controls();
                return true;
            }
        }
        false
    }

    pub fn filtered_history(&self) -> Vec<(usize, &HistoryRecord)> {
        let q = self.history_filter.trim().to_ascii_lowercase();
        self.history
            .iter()
            .enumerate()
            .filter(|(_, h)| {
                q.is_empty()
                    || h.title.to_ascii_lowercase().contains(&q)
                    || h.url.to_ascii_lowercase().contains(&q)
            })
            .collect()
    }

    pub fn set_history_filter(&mut self, query: &str) {
        self.history_filter = query.to_string();
        self.selected_history_index = 0;
        self.sync_active_flyout_controls();
    }

    pub fn select_history_entry(&mut self, index: usize) -> bool {
        let len = self.filtered_history().len();
        if index >= len {
            return false;
        }
        self.selected_history_index = index;
        self.sync_active_flyout_controls();
        true
    }

    pub fn delete_history_entry(&mut self, id: u32) -> bool {
        let before = self.history.len();
        self.history.retain(|h| h.id != id);
        let removed = self.history.len() != before;
        if removed {
            let len = self.filtered_history().len();
            if self.selected_history_index >= len {
                self.selected_history_index = len.saturating_sub(1);
            }
            self.sync_active_flyout_controls();
        }
        removed
    }

    pub fn start_download(&mut self, filename: &str, source_url: &str, total_bytes: u64) -> u32 {
        let id = self.next_dl_id;
        self.next_dl_id += 1;
        self.downloads.insert(
            0,
            DownloadItem {
                id,
                filename: filename.to_string(),
                source_url: source_url.to_string(),
                received_bytes: 0,
                total_bytes: total_bytes.max(1),
                status: DownloadStatus::InProgress,
            },
        );
        self.sync_active_flyout_controls();
        id
    }

    pub fn advance_downloads(&mut self, delta_bytes: u64) {
        for dl in &mut self.downloads {
            if dl.status == DownloadStatus::InProgress {
                dl.received_bytes = (dl.received_bytes + delta_bytes).min(dl.total_bytes);
                if dl.received_bytes >= dl.total_bytes {
                    dl.status = DownloadStatus::Completed;
                }
            }
        }
        self.sync_active_flyout_controls();
    }

    pub fn toggle_pause_first_download(&mut self) -> bool {
        for dl in &mut self.downloads {
            match dl.status {
                DownloadStatus::InProgress => {
                    dl.status = DownloadStatus::Paused;
                    self.sync_active_flyout_controls();
                    return true;
                }
                DownloadStatus::Paused => {
                    dl.status = DownloadStatus::InProgress;
                    self.sync_active_flyout_controls();
                    return true;
                }
                _ => {}
            }
        }
        false
    }

    pub fn clear_completed_downloads(&mut self) {
        self.downloads
            .retain(|d| d.status == DownloadStatus::InProgress || d.status == DownloadStatus::Paused);
        self.sync_active_flyout_controls();
    }

    // -----------------------------------------------------------------------
    // Flyouts and Dialogs
    // -----------------------------------------------------------------------

    pub fn open_downloads_flyout(&mut self) {
        let len = self.filtered_downloads().len();
        if self.selected_download_index >= len {
            self.selected_download_index = 0;
        }
        let tree = RecompDialogTree::from_spec(
            &DLG_DOWNLOADS_FLYOUT,
            0x5002_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.active_flyout = Some(ActiveFlyout::Downloads(tree));
        self.sync_active_flyout_controls();
    }

    pub fn open_history_flyout(&mut self) {
        let len = self.filtered_history().len();
        if self.selected_history_index >= len {
            self.selected_history_index = 0;
        }
        let tree = RecompDialogTree::from_spec(
            &DLG_HISTORY_FLYOUT,
            0x5003_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.active_flyout = Some(ActiveFlyout::History(tree));
        self.sync_active_flyout_controls();
    }

    pub fn open_settings_menu(&mut self) {
        if matches!(self.active_flyout, Some(ActiveFlyout::SettingsMenu)) {
            self.active_flyout = None;
        } else {
            self.active_flyout = Some(ActiveFlyout::SettingsMenu);
        }
    }

    pub fn open_profile_menu(&mut self) {
        if matches!(self.active_flyout, Some(ActiveFlyout::ProfileMenu)) {
            self.active_flyout = None;
        } else {
            self.active_flyout = Some(ActiveFlyout::ProfileMenu);
        }
    }

    pub fn open_settings_dialog(&mut self) {
        self.settings_backup = Some(self.settings.clone());
        let tree = RecompDialogTree::from_spec(
            &DLG_SETTINGS_FLYOUT,
            0x5004_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.active_flyout = Some(ActiveFlyout::SettingsDialog(tree));
        self.sync_active_flyout_controls();
    }

    pub fn open_add_favorite_flyout(&mut self) {
        if let Some(tab) = self.current_tab().cloned() {
            if let Some(existing) = self.favorites.iter().find(|f| f.url == tab.url) {
                self.add_favorite_folder = existing.folder.clone();
            } else {
                self.add_favorite_folder = "Favorites bar".to_string();
                self.add_or_update_favorite(&tab.title, &tab.url, "Favorites bar");
            }
        }
        let tree = RecompDialogTree::from_spec(
            &DLG_ADD_FAVORITE,
            0x5001_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.active_flyout = Some(ActiveFlyout::AddFavorite(tree));
        self.sync_active_flyout_controls();
    }

    pub fn open_clear_data_dialog(&mut self) {
        let tree = RecompDialogTree::from_spec(
            &DLG_CLEAR_DATA,
            0x5005_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.active_flyout = Some(ActiveFlyout::ClearData(tree));
        self.sync_active_flyout_controls();
    }

    pub fn open_about_dialog(&mut self) {
        let tree = RecompDialogTree::from_spec(
            &DLG_ABOUT_EDGE,
            0x5006_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.active_flyout = Some(ActiveFlyout::About(tree));
        self.sync_active_flyout_controls();
    }

    pub fn close_flyout(&mut self) {
        self.active_flyout = None;
        self.find_bar_open = false;
    }

    fn sync_active_flyout_controls(&mut self) {
        let current_title = self
            .current_tab()
            .map(|t| t.title.clone())
            .unwrap_or_else(|| "New Tab".to_string());
        let current_url = self
            .current_tab()
            .map(|t| t.url.clone())
            .unwrap_or_else(|| "edge://newtab".to_string());

        let filtered_dl = self.filtered_downloads();
        let selected_dl = filtered_dl
            .get(self.selected_download_index)
            .or_else(|| filtered_dl.first())
            .map(|(_, d)| (*d).clone());
        let dl_summary = if let Some(ref dl) = selected_dl {
            format!(
                "{} ({}%, {})",
                dl.filename,
                dl.progress_pct(),
                dl.status.label()
            )
        } else if !self.downloads_filter.is_empty() {
            format!("No downloads matching '{}'", self.downloads_filter)
        } else {
            "No recent downloads".to_string()
        };
        let dl_pause_label = selected_dl
            .as_ref()
            .map(|d| match d.status {
                DownloadStatus::Paused => "Resume",
                DownloadStatus::Canceled => "Retry",
                _ => "Pause",
            })
            .unwrap_or("Pause");
        let dl_filter = self.downloads_filter.clone();

        let filtered_hist = self.filtered_history();
        let selected_hist = filtered_hist
            .get(self.selected_history_index)
            .or_else(|| filtered_hist.first())
            .map(|(_, h)| (*h).clone());
        let hist_summary = if let Some(ref h) = selected_hist {
            format!("{} ({})", h.title, h.timestamp)
        } else if !self.history_filter.is_empty() {
            format!("No history matching '{}'", self.history_filter)
        } else {
            "No browsing history".to_string()
        };
        let hist_filter = self.history_filter.clone();
        let fav_folder = self.add_favorite_folder.clone();

        let completed_dl_count = self
            .downloads
            .iter()
            .filter(|d| d.status == DownloadStatus::Completed || d.status == DownloadStatus::Canceled)
            .count();
        let mut clr_parts = Vec::new();
        if self.clear_history_flag {
            clr_parts.push(format!("{} history", self.history.len()));
        }
        if self.clear_downloads_flag {
            clr_parts.push(format!("{} downloads", completed_dl_count));
        }
        if self.clear_cookies_flag {
            clr_parts.push("cookies".to_string());
        }
        if self.clear_cache_flag {
            clr_parts.push("cache".to_string());
        }
        let clr_summary = if clr_parts.is_empty() {
            "No categories selected.".to_string()
        } else {
            format!("Clear: {}", clr_parts.join(", "))
        };

        let settings = self.settings.clone();
        let clear_range = self.clear_range;
        let clr_h = self.clear_history_flag;
        let clr_d = self.clear_downloads_flag;
        let clr_c = self.clear_cookies_flag;
        let clr_k = self.clear_cache_flag;

        let Some(flyout) = self.active_flyout.as_mut() else {
            return;
        };
        match flyout {
            ActiveFlyout::SettingsMenu | ActiveFlyout::ProfileMenu => {}
            ActiveFlyout::AddFavorite(tree) => {
                tree.set_dlg_item_text(IDC_FAV_NAME_EDIT, current_title);
                tree.set_dlg_item_text(IDC_FAV_URL_EDIT, current_url);
                tree.set_dlg_item_text(IDC_FAV_FOLDER_COMBO, fav_folder);
                set_checked(tree, IDC_FAV_SHOW_BAR, settings.show_favorites_bar);
            }
            ActiveFlyout::Downloads(tree) => {
                tree.set_dlg_item_text(IDC_DL_SEARCH, dl_filter);
                tree.set_dlg_item_text(IDC_DL_LIST, dl_summary.clone());
                tree.set_dlg_item_text(IDC_DL_STATUS, dl_summary);
                tree.set_dlg_item_text(IDC_DL_PAUSE_RESUME, dl_pause_label);
            }
            ActiveFlyout::History(tree) => {
                tree.set_dlg_item_text(IDC_HIST_SEARCH, hist_filter);
                tree.set_dlg_item_text(IDC_HIST_LIST, hist_summary);
            }
            ActiveFlyout::SettingsDialog(tree) => {
                tree.set_dlg_item_text(IDC_SET_THEME_COMBO, settings.theme.label());
                tree.set_dlg_item_text(
                    IDC_SET_TRACKING_COMBO,
                    settings.tracking_prevention.label(),
                );
                tree.set_dlg_item_text(IDC_SET_SEARCH_COMBO, settings.search_engine.label());
                tree.set_dlg_item_text(IDC_SET_HOME_EDIT, settings.home_url);
                set_checked(tree, IDC_SET_FAVBAR_CHECK, settings.show_favorites_bar);
                set_checked(tree, IDC_SET_VERTICAL_TABS, settings.vertical_tabs);
                set_checked(tree, IDC_SET_MICA_BACKDROP, settings.mica_backdrop);
                set_checked(tree, IDC_SET_SIDEBAR_CHECK, settings.sidebar_visible);
            }
            ActiveFlyout::ClearData(tree) => {
                tree.set_dlg_item_text(IDC_CLR_RANGE_COMBO, clear_range.label());
                tree.set_dlg_item_text(IDC_CLR_SUMMARY, clr_summary);
                set_checked(tree, IDC_CLR_HISTORY_CHECK, clr_h);
                set_checked(tree, IDC_CLR_DOWNLOADS_CHECK, clr_d);
                set_checked(tree, IDC_CLR_COOKIES_CHECK, clr_c);
                set_checked(tree, IDC_CLR_CACHE_CHECK, clr_k);
            }
            ActiveFlyout::About(_) => {}
        }
    }

    // -----------------------------------------------------------------------
    // Command, Accelerator, and Dialog Control Dispatch
    // -----------------------------------------------------------------------

    pub fn handle_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_NEW_TAB => {
                let home = self.settings.home_url.clone();
                self.new_tab(&home);
                self.active_flyout = None;
                true
            }
            IDM_NEW_WINDOW => {
                self.window_count += 1;
                self.active_flyout = None;
                self.status_message = format!("Opened window {}", self.window_count);
                true
            }
            IDM_NEW_INPRIVATE => {
                let was_in_private = self.in_private;
                self.in_private = !self.in_private;
                self.active_flyout = None;
                self.omnibox_selected_suggestion = None;
                if was_in_private && !self.in_private {
                    self.closed_tabs.clear();
                }
                self.status_message = if self.in_private {
                    "InPrivate browsing enabled (Strict tracking prevention)".to_string()
                } else {
                    "Standard profile active".to_string()
                };
                true
            }
            IDM_CLOSE_TAB => {
                let idx = self.active_tab;
                self.close_tab(idx)
            }
            IDM_REOPEN_CLOSED_TAB => self.reopen_closed_tab(),
            IDM_DUPLICATE_TAB => self.duplicate_active_tab(),
            IDM_PIN_TAB => self.toggle_pin_active_tab(),
            IDM_MUTE_TAB => self.toggle_mute_active_tab(),
            IDM_CLOSE_OTHER_TABS => self.close_other_tabs(),
            IDM_CLOSE_TABS_RIGHT => self.close_tabs_to_right(),
            IDM_NEXT_TAB => {
                if self.tabs.is_empty() {
                    return false;
                }
                let next = (self.active_tab + 1) % self.tabs.len();
                self.select_tab(next)
            }
            IDM_PREV_TAB => {
                if self.tabs.is_empty() {
                    return false;
                }
                let prev = if self.active_tab == 0 {
                    self.tabs.len() - 1
                } else {
                    self.active_tab - 1
                };
                self.select_tab(prev)
            }
            IDM_TOGGLE_VERTICAL_TABS => {
                self.settings.vertical_tabs = !self.settings.vertical_tabs;
                self.active_flyout = None;
                true
            }
            IDM_NAV_BACK => self.go_back(),
            IDM_NAV_FORWARD => self.go_forward(),
            IDM_NAV_RELOAD => {
                self.reload_count += 1;
                let url = if let Some(tab) = self.current_tab_mut() {
                    tab.loading = false;
                    tab.url.clone()
                } else {
                    String::new()
                };
                self.status_message = if url.is_empty() {
                    "Page refreshed".to_string()
                } else {
                    format!("Refreshed {url}")
                };
                true
            }
            IDM_NAV_STOP => {
                if let Some(tab) = self.current_tab_mut() {
                    tab.loading = false;
                }
                true
            }
            IDM_NAV_HOME => {
                let home = self.settings.home_url.clone();
                self.navigate_active_tab(&home);
                true
            }
            IDM_FOCUS_OMNIBOX => {
                self.omnibox.focused = true;
                self.omnibox.selected_all = true;
                true
            }
            IDM_ADD_FAVORITE | IDM_EDIT_FAVORITE => {
                self.open_add_favorite_flyout();
                true
            }
            IDM_DELETE_FAVORITE => {
                if let Some(url) = self.current_tab().map(|t| t.url.clone()) {
                    self.remove_favorite_by_url(&url)
                } else {
                    false
                }
            }
            IDM_TOGGLE_FAVORITES_BAR => {
                self.settings.show_favorites_bar = !self.settings.show_favorites_bar;
                self.active_flyout = None;
                true
            }
            IDM_OPEN_FAVORITES_FLYOUT => {
                self.open_add_favorite_flyout();
                true
            }
            IDM_OPEN_DOWNLOADS => {
                if matches!(self.active_flyout, Some(ActiveFlyout::Downloads(_))) {
                    self.active_flyout = None;
                } else {
                    self.open_downloads_flyout();
                }
                true
            }
            IDM_OPEN_HISTORY => {
                if matches!(self.active_flyout, Some(ActiveFlyout::History(_))) {
                    self.active_flyout = None;
                } else {
                    self.open_history_flyout();
                }
                true
            }
            IDM_OPEN_SETTINGS_MENU => {
                self.open_settings_menu();
                true
            }
            IDM_OPEN_PROFILE_MENU => {
                self.open_profile_menu();
                true
            }
            IDM_PROFILE_TOGGLE_SYNC => {
                self.profile_sync_enabled = !self.profile_sync_enabled;
                self.active_flyout = None;
                self.status_message = if self.profile_sync_enabled {
                    format!("Sync enabled for {}", self.profile_name)
                } else {
                    format!("Sync paused for {}", self.profile_name)
                };
                true
            }
            IDM_PROFILE_SWITCH => {
                self.in_private = false;
                if self.profile_name == "Darcy Reed" {
                    self.profile_name = "Work".to_string();
                    self.profile_email = "work@vibeos.local".to_string();
                } else {
                    self.profile_name = "Darcy Reed".to_string();
                    self.profile_email = "darcy.reed@vibeos.local".to_string();
                }
                self.active_flyout = None;
                self.status_message = format!("Switched to {} profile", self.profile_name);
                true
            }
            IDM_OPEN_SETTINGS_DIALOG => {
                self.open_settings_dialog();
                true
            }
            IDM_OPEN_SETTINGS_PAGE => {
                self.active_flyout = None;
                self.new_tab("edge://settings");
                true
            }
            IDM_OPEN_EXTENSIONS => {
                self.active_flyout = None;
                self.new_tab("edge://extensions");
                true
            }
            IDM_OPEN_COLLECTIONS => {
                self.settings.sidebar_visible = true;
                self.active_flyout = None;
                true
            }
            IDM_CLOSE_FLYOUT => {
                self.close_flyout();
                self.omnibox.focused = false;
                true
            }
            IDM_ZOOM_IN => {
                self.zoom_percent = (self.zoom_percent + 10).min(500);
                true
            }
            IDM_ZOOM_OUT => {
                self.zoom_percent = self.zoom_percent.saturating_sub(10).max(25);
                true
            }
            IDM_ZOOM_RESET => {
                self.zoom_percent = 100;
                true
            }
            IDM_FIND_IN_PAGE => {
                self.find_bar_open = !self.find_bar_open;
                self.active_flyout = None;
                true
            }
            IDM_PRINT => {
                self.print_count += 1;
                self.active_flyout = None;
                self.status_message = "Print dialog triggered".to_string();
                true
            }
            IDM_VIEW_SOURCE => {
                if let Some(url) = self.current_tab().map(|t| t.url.clone()) {
                    let src_url = format!("view-source:{url}");
                    self.new_tab(&src_url);
                }
                true
            }
            IDM_DEVTOOLS => {
                self.devtools_open = !self.devtools_open;
                self.active_flyout = None;
                true
            }
            IDM_TOGGLE_SIDEBAR => {
                self.settings.sidebar_visible = !self.settings.sidebar_visible;
                self.active_flyout = None;
                true
            }
            IDM_TOGGLE_FULLSCREEN => {
                self.fullscreen = !self.fullscreen;
                true
            }
            IDM_CLEAR_BROWSING_DATA => {
                self.open_clear_data_dialog();
                true
            }
            IDM_PAUSE_RESUME_DOWNLOAD => self.toggle_pause_first_download(),
            IDM_CLEAR_DOWNLOADS => {
                self.clear_completed_downloads();
                true
            }
            IDM_CLEAR_HISTORY => {
                self.history.clear();
                self.sync_active_flyout_controls();
                true
            }
            IDM_COPY_URL => {
                if let Some(tab) = self.current_tab() {
                    self.clipboard_text = tab.url.clone();
                }
                true
            }
            IDM_PASTE_AND_GO => {
                let clip = self.clipboard_text.clone();
                self.navigate_omnibox(&clip);
                true
            }
            IDM_SELECT_ALL_URL => {
                self.omnibox.focused = true;
                self.omnibox.selected_all = true;
                true
            }
            IDM_ABOUT_EDGE => {
                self.open_about_dialog();
                true
            }
            IDM_EXIT => {
                self.exit_requested = true;
                self.active_flyout = None;
                true
            }
            _ => false,
        }
    }

    pub fn handle_accel(&mut self, virt: u16, key: u16) -> bool {
        for accel in EDGE_ACCELS {
            if accel.virt == virt && accel.key == key {
                return self.handle_command(accel.cmd as u32);
            }
        }
        false
    }

    pub fn handle_dialog_control_click(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_flyout.as_ref().and_then(|f| f.dialog_res_id()) else {
            return false;
        };
        match (res_id, control_id) {
            // Add Favorite dialog
            (IDD_ADD_FAVORITE, IDC_FAV_FOLDER_COMBO) => {
                self.add_favorite_folder = if self.add_favorite_folder == "Favorites bar" {
                    "Other favorites".to_string()
                } else {
                    "Favorites bar".to_string()
                };
                self.sync_active_flyout_controls();
                true
            }
            (IDD_ADD_FAVORITE, IDC_FAV_SHOW_BAR) => {
                self.settings.show_favorites_bar = !self.settings.show_favorites_bar;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_ADD_FAVORITE, IDC_FAV_REMOVE) => {
                if let Some(url) = self.current_tab().map(|t| t.url.clone()) {
                    self.remove_favorite_by_url(&url);
                }
                self.active_flyout = None;
                true
            }
            (IDD_ADD_FAVORITE, IDOK) => {
                let (name, url) = if let Some(ActiveFlyout::AddFavorite(tree)) = &self.active_flyout
                {
                    (
                        tree.get_dlg_item_text(IDC_FAV_NAME_EDIT)
                            .unwrap_or("Favorite")
                            .to_string(),
                        tree.get_dlg_item_text(IDC_FAV_URL_EDIT)
                            .unwrap_or("edge://newtab")
                            .to_string(),
                    )
                } else {
                    ("Favorite".to_string(), "edge://newtab".to_string())
                };
                let folder = self.add_favorite_folder.clone();
                self.add_or_update_favorite(&name, &url, &folder);
                self.active_flyout = None;
                true
            }
            (IDD_ADD_FAVORITE, IDCANCEL) => {
                self.active_flyout = None;
                true
            }

            // Downloads flyout
            (IDD_DOWNLOADS_FLYOUT, IDC_DL_SEARCH) => {
                if !self.downloads_filter.is_empty() {
                    self.set_downloads_filter("");
                }
                true
            }
            (IDD_DOWNLOADS_FLYOUT, IDC_DL_LIST) => {
                let len = self.filtered_downloads().len();
                if len > 0 {
                    self.selected_download_index = (self.selected_download_index + 1) % len;
                    self.sync_active_flyout_controls();
                    true
                } else {
                    false
                }
            }
            (IDD_DOWNLOADS_FLYOUT, IDC_DL_PAUSE_RESUME) => {
                let target_idx = self
                    .filtered_downloads()
                    .get(self.selected_download_index)
                    .map(|(orig_idx, _)| *orig_idx);
                if let Some(idx) = target_idx {
                    let changed = match self.downloads[idx].status {
                        DownloadStatus::InProgress => {
                            self.downloads[idx].status = DownloadStatus::Paused;
                            true
                        }
                        DownloadStatus::Paused => {
                            self.downloads[idx].status = DownloadStatus::InProgress;
                            true
                        }
                        DownloadStatus::Canceled => {
                            self.downloads[idx].received_bytes = 0;
                            self.downloads[idx].status = DownloadStatus::InProgress;
                            true
                        }
                        DownloadStatus::Completed => false,
                    };
                    if changed {
                        self.sync_active_flyout_controls();
                        return true;
                    }
                }
                self.toggle_pause_first_download()
            }
            (IDD_DOWNLOADS_FLYOUT, IDC_DL_OPEN_PAGE) => {
                self.active_flyout = None;
                self.new_tab("edge://downloads");
                true
            }
            (IDD_DOWNLOADS_FLYOUT, IDC_DL_CLEAR_ALL) => {
                self.clear_completed_downloads();
                let len = self.filtered_downloads().len();
                if self.selected_download_index >= len {
                    self.selected_download_index = 0;
                }
                self.sync_active_flyout_controls();
                true
            }
            (IDD_DOWNLOADS_FLYOUT, IDCANCEL) => {
                self.active_flyout = None;
                true
            }

            // History flyout
            (IDD_HISTORY_FLYOUT, IDC_HIST_SEARCH) => {
                if !self.history_filter.is_empty() {
                    self.set_history_filter("");
                }
                true
            }
            (IDD_HISTORY_FLYOUT, IDC_HIST_LIST) => {
                let len = self.filtered_history().len();
                if len > 0 {
                    self.selected_history_index = (self.selected_history_index + 1) % len;
                    self.sync_active_flyout_controls();
                    true
                } else {
                    false
                }
            }
            (IDD_HISTORY_FLYOUT, IDC_HIST_OPEN_SELECTED) => {
                let filtered = self.filtered_history();
                let chosen = filtered
                    .get(self.selected_history_index)
                    .or_else(|| filtered.first())
                    .map(|(_, h)| h.url.clone());
                if let Some(url) = chosen {
                    self.active_flyout = None;
                    self.new_tab(&url);
                    true
                } else {
                    false
                }
            }
            (IDD_HISTORY_FLYOUT, IDC_HIST_OPEN_PAGE) => {
                self.active_flyout = None;
                self.new_tab("edge://history");
                true
            }
            (IDD_HISTORY_FLYOUT, IDC_HIST_CLEAR_DATA) => {
                self.open_clear_data_dialog();
                true
            }
            (IDD_HISTORY_FLYOUT, IDCANCEL) => {
                self.active_flyout = None;
                true
            }

            // Settings dialog
            (IDD_SETTINGS_FLYOUT, IDC_SET_THEME_COMBO) => {
                self.settings.theme = self.settings.theme.next();
                self.sync_active_flyout_controls();
                true
            }
            (IDD_SETTINGS_FLYOUT, IDC_SET_FAVBAR_CHECK) => {
                self.settings.show_favorites_bar = !self.settings.show_favorites_bar;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_SETTINGS_FLYOUT, IDC_SET_VERTICAL_TABS) => {
                self.settings.vertical_tabs = !self.settings.vertical_tabs;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_SETTINGS_FLYOUT, IDC_SET_MICA_BACKDROP) => {
                self.settings.mica_backdrop = !self.settings.mica_backdrop;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_SETTINGS_FLYOUT, IDC_SET_SIDEBAR_CHECK) => {
                self.settings.sidebar_visible = !self.settings.sidebar_visible;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_SETTINGS_FLYOUT, IDC_SET_TRACKING_COMBO) => {
                self.settings.tracking_prevention = self.settings.tracking_prevention.next();
                self.sync_active_flyout_controls();
                true
            }
            (IDD_SETTINGS_FLYOUT, IDC_SET_SEARCH_COMBO) => {
                self.settings.search_engine = self.settings.search_engine.next();
                self.sync_active_flyout_controls();
                true
            }
            (IDD_SETTINGS_FLYOUT, IDC_SET_OPEN_FULL_PAGE) => {
                self.settings_backup = None;
                self.active_flyout = None;
                self.new_tab("edge://settings");
                true
            }
            (IDD_SETTINGS_FLYOUT, IDOK) => {
                if let Some(ActiveFlyout::SettingsDialog(tree)) = &self.active_flyout {
                    if let Some(home) = tree.get_dlg_item_text(IDC_SET_HOME_EDIT) {
                        let trimmed = home.trim();
                        if !trimmed.is_empty() {
                            self.settings.home_url = trimmed.to_string();
                        }
                    }
                }
                self.settings_backup = None;
                self.active_flyout = None;
                self.status_message = "Settings saved".to_string();
                true
            }
            (IDD_SETTINGS_FLYOUT, IDCANCEL) => {
                if let Some(prev) = self.settings_backup.take() {
                    self.settings = prev;
                }
                self.active_flyout = None;
                self.status_message = "Settings changes canceled".to_string();
                true
            }

            // Clear Browsing Data dialog
            (IDD_CLEAR_DATA, IDC_CLR_RANGE_COMBO) => {
                self.clear_range = self.clear_range.next();
                self.sync_active_flyout_controls();
                true
            }
            (IDD_CLEAR_DATA, IDC_CLR_HISTORY_CHECK) => {
                self.clear_history_flag = !self.clear_history_flag;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_CLEAR_DATA, IDC_CLR_DOWNLOADS_CHECK) => {
                self.clear_downloads_flag = !self.clear_downloads_flag;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_CLEAR_DATA, IDC_CLR_COOKIES_CHECK) => {
                self.clear_cookies_flag = !self.clear_cookies_flag;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_CLEAR_DATA, IDC_CLR_CACHE_CHECK) => {
                self.clear_cache_flag = !self.clear_cache_flag;
                self.sync_active_flyout_controls();
                true
            }
            (IDD_CLEAR_DATA, IDOK) => {
                if self.clear_history_flag {
                    self.history.clear();
                    self.selected_history_index = 0;
                }
                if self.clear_downloads_flag {
                    self.clear_completed_downloads();
                    self.selected_download_index = 0;
                }
                if self.clear_cookies_flag {
                    self.cookies_cleared_count += 1;
                }
                if self.clear_cache_flag {
                    self.cache_cleared_count += 1;
                }
                self.status_message = format!("Cleared data ({})", self.clear_range.label());
                self.active_flyout = None;
                true
            }
            (IDD_CLEAR_DATA, IDCANCEL) => {
                self.active_flyout = None;
                true
            }

            // About dialog
            (IDD_ABOUT_EDGE, IDOK | IDCANCEL) => {
                self.active_flyout = None;
                true
            }
            _ => false,
        }
    }

    // -----------------------------------------------------------------------
    // Layout Geometry & Hit-Testing
    // -----------------------------------------------------------------------

    pub fn compute_layout(&self, width: u32, height: u32) -> EdgeLayout {
        let w = width as i32;
        let h = height as i32;

        let tab_strip_rect = PxRect {
            x: 0,
            y: 0,
            w,
            h: TAB_STRIP_HEIGHT,
        };

        // Win11 46x32 caption buttons on the right of the tab strip.
        let caption_close = PxRect {
            x: (w - CAPTION_BTN_WIDTH).max(0),
            y: 0,
            w: CAPTION_BTN_WIDTH,
            h: CAPTION_BTN_HEIGHT,
        };
        let caption_max = PxRect {
            x: (w - CAPTION_BTN_WIDTH * 2).max(0),
            y: 0,
            w: CAPTION_BTN_WIDTH,
            h: CAPTION_BTN_HEIGHT,
        };
        let caption_min = PxRect {
            x: (w - CAPTION_BTN_WIDTH * 3).max(0),
            y: 0,
            w: CAPTION_BTN_WIDTH,
            h: CAPTION_BTN_HEIGHT,
        };

        // Optional InPrivate badge to the left of caption buttons.
        let inprivate_badge_rect = if self.in_private && caption_min.x > 160 {
            Some(PxRect {
                x: (caption_min.x - 86).max(8),
                y: 8,
                w: 78,
                h: 24,
            })
        } else {
            None
        };

        let use_vertical_tabs = self.settings.vertical_tabs && w > VERTICAL_TABS_WIDTH + 240;

        // Toolbar below tab strip.
        let toolbar_y = TAB_STRIP_HEIGHT;
        let toolbar_rect = PxRect {
            x: 0,
            y: toolbar_y,
            w,
            h: TOOLBAR_HEIGHT,
        };
        let btn_y = toolbar_y + 7;
        let back_btn = PxRect { x: 8, y: btn_y, w: 28, h: 28 };
        let forward_btn = PxRect { x: 40, y: btn_y, w: 28, h: 28 };
        let reload_btn = PxRect { x: 72, y: btn_y, w: 28, h: 28 };
        let home_btn = PxRect { x: 104, y: btn_y, w: 28, h: 28 };

        // Right toolbar hub buttons: Favorites, History, Downloads, Profile, Settings `...`.
        let settings_menu_btn = PxRect {
            x: (w - 36).max(180),
            y: btn_y,
            w: 28,
            h: 28,
        };
        let profile_btn = PxRect {
            x: (settings_menu_btn.x - 32).max(168),
            y: btn_y,
            w: 28,
            h: 28,
        };
        let downloads_btn = PxRect {
            x: (profile_btn.x - 32).max(156),
            y: btn_y,
            w: 28,
            h: 28,
        };
        let history_btn = PxRect {
            x: (downloads_btn.x - 32).max(144),
            y: btn_y,
            w: 28,
            h: 28,
        };
        let favorites_btn = PxRect {
            x: (history_btn.x - 32).max(132),
            y: btn_y,
            w: 28,
            h: 28,
        };

        let omni_x = home_btn.x + home_btn.w + 10;
        let omni_w = (favorites_btn.x - 10 - omni_x).max(120);
        let omnibox_rect = PxRect {
            x: omni_x,
            y: toolbar_y + 6,
            w: omni_w,
            h: 30,
        };
        let favorite_star_btn = PxRect {
            x: omnibox_rect.x + omnibox_rect.w - 28,
            y: omnibox_rect.y + 3,
            w: 24,
            h: 24,
        };

        // Favorites bar (displays items in "Favorites bar" folder).
        let mut next_y = toolbar_y + TOOLBAR_HEIGHT;
        let mut favorite_items = Vec::new();
        let favorites_bar_rect = if self.settings.show_favorites_bar {
            let r = PxRect {
                x: 0,
                y: next_y,
                w,
                h: FAVORITES_BAR_HEIGHT,
            };
            let mut fx = 10;
            for (idx, fav) in self.favorites.iter().enumerate() {
                if fav.folder != "Favorites bar" {
                    continue;
                }
                let text_w = measure_text_px(&fav.title, TextStyle::regular(11.0)).max(36);
                let chip_w = (text_w + 26).min(148);
                if fx + chip_w > w - 12 {
                    break;
                }
                favorite_items.push((
                    idx,
                    PxRect {
                        x: fx,
                        y: next_y + 3,
                        w: chip_w,
                        h: FAVORITES_BAR_HEIGHT - 6,
                    },
                ));
                fx += chip_w + 6;
            }
            next_y += FAVORITES_BAR_HEIGHT;
            Some(r)
        } else {
            None
        };

        // Tab layout: horizontal Fluent rounded tabs OR left vertical tabs rail.
        let mut tabs = Vec::with_capacity(self.tabs.len());
        let (vertical_tabs_rect, new_tab_btn, content_x) = if use_vertical_tabs {
            let vrect = PxRect {
                x: 0,
                y: next_y,
                w: VERTICAL_TABS_WIDTH,
                h: (h - next_y).max(0),
            };
            let mut ty = vrect.y + 8;
            for (i, tab) in self.tabs.iter().enumerate() {
                if ty + 32 > vrect.y + vrect.h - 40 {
                    break;
                }
                let rect = PxRect {
                    x: 8,
                    y: ty,
                    w: VERTICAL_TABS_WIDTH - 16,
                    h: 32,
                };
                let close_rect = if !tab.pinned {
                    Some(PxRect {
                        x: rect.x + rect.w - 22,
                        y: rect.y + 8,
                        w: 16,
                        h: 16,
                    })
                } else {
                    None
                };
                tabs.push(TabLayout {
                    index: i,
                    rect,
                    close_rect,
                });
                ty += 36;
            }
            let ntb = PxRect {
                x: 8,
                y: ty.min(vrect.y + vrect.h - 36).max(vrect.y + 8),
                w: VERTICAL_TABS_WIDTH - 16,
                h: 30,
            };
            (Some(vrect), ntb, VERTICAL_TABS_WIDTH)
        } else {
            let right_edge = inprivate_badge_rect
                .map(|r| r.x - 8)
                .unwrap_or(caption_min.x);
            let tabs_right_limit = (right_edge - 40).max(120);
            let tab_count = self.tabs.len().max(1);
            let pinned_count = self.tabs.iter().filter(|t| t.pinned).count();
            let unpinned_count = tab_count.saturating_sub(pinned_count);
            let pinned_total = (pinned_count as i32) * 44;
            let avail_unpinned = (tabs_right_limit - 10 - pinned_total).max(60);
            let normal_tab_w = if unpinned_count > 0 {
                (avail_unpinned / (unpinned_count as i32)).clamp(72, 220)
            } else {
                180
            };

            let mut cursor_x = 8;
            for (i, tab) in self.tabs.iter().enumerate() {
                let tw = if tab.pinned { 40 } else { normal_tab_w };
                let rect = PxRect {
                    x: cursor_x,
                    y: 6,
                    w: tw,
                    h: TAB_STRIP_HEIGHT - 6,
                };
                let close_rect = if !tab.pinned && tw >= 76 {
                    Some(PxRect {
                        x: rect.x + rect.w - 22,
                        y: rect.y + 8,
                        w: 16,
                        h: 16,
                    })
                } else {
                    None
                };
                tabs.push(TabLayout {
                    index: i,
                    rect,
                    close_rect,
                });
                cursor_x += tw + 4;
            }

            let ntb = PxRect {
                x: cursor_x.min(right_edge - 34).max(8),
                y: 8,
                w: 28,
                h: 28,
            };
            (None, ntb, 0)
        };

        // Optional Edge right sidebar.
        let total_content_h = (h - next_y).max(0);
        let avail_w = (w - content_x).max(0);
        let (sidebar_rect, content_w) = if self.settings.sidebar_visible && avail_w > SIDEBAR_WIDTH + 200
        {
            (
                Some(PxRect {
                    x: w - SIDEBAR_WIDTH,
                    y: next_y,
                    w: SIDEBAR_WIDTH,
                    h: total_content_h,
                }),
                avail_w - SIDEBAR_WIDTH,
            )
        } else {
            (None, avail_w)
        };

        // Optional docked DevTools panel at bottom of viewport.
        let (devtools_rect, devtools_tab_rects, page_h) =
            if self.devtools_open && total_content_h > DEVTOOLS_HEIGHT + 80 {
                let drect = PxRect {
                    x: content_x,
                    y: next_y + total_content_h - DEVTOOLS_HEIGHT,
                    w: content_w,
                    h: DEVTOOLS_HEIGHT,
                };
                let tabs_list = [DevToolsTab::Elements, DevToolsTab::Console, DevToolsTab::Network];
                let mut dtab_rects = Vec::with_capacity(3);
                for (i, dt) in tabs_list.iter().enumerate() {
                    dtab_rects.push((
                        *dt,
                        PxRect {
                            x: drect.x + 8 + (i as i32) * 82,
                            y: drect.y + 3,
                            w: 76,
                            h: 22,
                        },
                    ));
                }
                (Some(drect), dtab_rects, total_content_h - DEVTOOLS_HEIGHT)
            } else {
                (None, Vec::new(), total_content_h)
            };

        let content_rect = PxRect {
            x: content_x,
            y: next_y,
            w: content_w,
            h: page_h,
        };

        // New Tab Page quick links hit geometry.
        let mut ntp_quick_links = Vec::new();
        if self.current_tab().map(|t| t.kind) == Some(EdgePageKind::NewTab) {
            let hero_w = (content_rect.w - 80).clamp(240, 540);
            let hero_x = content_rect.x + (content_rect.w - hero_w) / 2;
            let tile_y = content_rect.y + 44 + 36 + 56;
            for (slot, (idx, _)) in self
                .favorites
                .iter()
                .enumerate()
                .filter(|(_, f)| f.folder == "Favorites bar")
                .take(5)
                .enumerate()
            {
                let tx = hero_x + (slot as i32) * 96;
                if tx + 84 > content_rect.x + content_rect.w - 16 {
                    break;
                }
                if tile_y + 76 <= content_rect.y + content_rect.h {
                    ntp_quick_links.push((
                        idx,
                        PxRect {
                            x: tx,
                            y: tile_y,
                            w: 84,
                            h: 76,
                        },
                    ));
                }
            }
        }

        // Floating Find-in-page bar.
        let (find_bar_rect, find_bar_close_rect) =
            if self.find_bar_open && content_rect.w >= FIND_BAR_WIDTH + 24 {
                let fbr = PxRect {
                    x: content_rect.x + content_rect.w - FIND_BAR_WIDTH - 14,
                    y: content_rect.y + 10,
                    w: FIND_BAR_WIDTH,
                    h: FIND_BAR_HEIGHT,
                };
                let fbc = PxRect {
                    x: fbr.x + fbr.w - 26,
                    y: fbr.y + 6,
                    w: 20,
                    h: 22,
                };
                (Some(fbr), Some(fbc))
            } else {
                (None, None)
            };

        // Omnibox autocomplete dropdown when focused and no modal flyout is open.
        let mut omnibox_suggestion_rects = Vec::new();
        let omnibox_dropdown_rect = if self.omnibox.focused && self.active_flyout.is_none() {
            let suggestions = self.omnibox_suggestions();
            if !suggestions.is_empty() {
                let dh = (suggestions.len() as i32) * OMNIBOX_SUGGESTION_HEIGHT + 8;
                let dy = omnibox_rect.y + omnibox_rect.h + 2;
                let drect = PxRect {
                    x: omnibox_rect.x,
                    y: dy,
                    w: omnibox_rect.w,
                    h: dh.min((h - dy - 8).max(32)),
                };
                for i in 0..suggestions.len() {
                    let sr = PxRect {
                        x: drect.x + 4,
                        y: drect.y + 4 + (i as i32) * OMNIBOX_SUGGESTION_HEIGHT,
                        w: drect.w - 8,
                        h: OMNIBOX_SUGGESTION_HEIGHT,
                    };
                    if sr.y + sr.h <= drect.y + drect.h {
                        omnibox_suggestion_rects.push((i, sr));
                    }
                }
                Some(drect)
            } else {
                None
            }
        } else {
            None
        };

        // Active flyout or modal dialog geometry.
        let mut menu_items = Vec::new();
        let mut profile_menu_items = Vec::new();
        let flyout_rect = match &self.active_flyout {
            None => None,
            Some(ActiveFlyout::ProfileMenu) => {
                let fw = 264;
                let header_h = 84;
                let cmds = [
                    IDM_PROFILE_TOGGLE_SYNC,
                    IDM_PROFILE_SWITCH,
                    IDM_NEW_INPRIVATE,
                    IDM_OPEN_SETTINGS_DIALOG,
                ];
                let fh = header_h + 8 + (cmds.len() as i32) * MENU_ITEM_HEIGHT + 8;
                let fx = (profile_btn.x + profile_btn.w - fw).clamp(8, (w - fw - 8).max(8));
                let fy = toolbar_y + TOOLBAR_HEIGHT + 2;
                let rect = PxRect {
                    x: fx,
                    y: fy,
                    w: fw,
                    h: fh.min((h - fy - 8).max(100)),
                };
                let mut iy = fy + header_h + 6;
                for cmd_id in cmds {
                    let ir = PxRect {
                        x: fx + 6,
                        y: iy,
                        w: fw - 12,
                        h: MENU_ITEM_HEIGHT,
                    };
                    if ir.y + ir.h <= rect.y + rect.h {
                        profile_menu_items.push((cmd_id, ir));
                    }
                    iy += MENU_ITEM_HEIGHT;
                }
                Some(rect)
            }
            Some(ActiveFlyout::SettingsMenu) => {
                let mut total_h = 8;
                for item in MENU_SETTINGS_ELLIPSIS {
                    if (item.flags & MF_SEPARATOR) != 0 {
                        total_h += MENU_SEP_HEIGHT;
                    } else {
                        total_h += MENU_ITEM_HEIGHT;
                    }
                }
                let fx = (w - MENU_FLYOUT_WIDTH - 8).max(8);
                let fy = toolbar_y + TOOLBAR_HEIGHT + 2;
                let rect = PxRect {
                    x: fx,
                    y: fy,
                    w: MENU_FLYOUT_WIDTH,
                    h: total_h.min((h - fy - 8).max(80)),
                };
                let mut iy = fy + 4;
                for item in MENU_SETTINGS_ELLIPSIS {
                    if (item.flags & MF_SEPARATOR) != 0 {
                        iy += MENU_SEP_HEIGHT;
                    } else {
                        let ir = PxRect {
                            x: fx + 4,
                            y: iy,
                            w: MENU_FLYOUT_WIDTH - 8,
                            h: MENU_ITEM_HEIGHT,
                        };
                        if ir.y + ir.h <= rect.y + rect.h {
                            menu_items.push((item.id, ir));
                        }
                        iy += MENU_ITEM_HEIGHT;
                    }
                }
                Some(rect)
            }
            Some(
                ActiveFlyout::Downloads(tree)
                | ActiveFlyout::History(tree)
                | ActiveFlyout::AddFavorite(tree),
            ) => {
                let dw = tree.client_size.w.max(260);
                let dh = tree.client_size.h.max(160) + DIALOG_HEADER_HEIGHT;
                let fx = (w - dw - 12).max(8);
                let fy = toolbar_y + TOOLBAR_HEIGHT + 4;
                Some(PxRect {
                    x: fx,
                    y: fy,
                    w: dw,
                    h: dh,
                })
            }
            Some(
                ActiveFlyout::SettingsDialog(tree)
                | ActiveFlyout::ClearData(tree)
                | ActiveFlyout::About(tree),
            ) => {
                let dw = tree.client_size.w.max(300);
                let dh = tree.client_size.h.max(180) + DIALOG_HEADER_HEIGHT;
                let fx = ((w - dw) / 2).max(8);
                let fy = ((h - dh) / 2).max(TAB_STRIP_HEIGHT + 8);
                Some(PxRect {
                    x: fx,
                    y: fy,
                    w: dw,
                    h: dh,
                })
            }
        };

        EdgeLayout {
            width: w,
            height: h,
            tab_strip_rect,
            tabs,
            new_tab_btn,
            caption_min,
            caption_max,
            caption_close,
            toolbar_rect,
            back_btn,
            forward_btn,
            reload_btn,
            home_btn,
            omnibox_rect,
            favorite_star_btn,
            downloads_btn,
            history_btn,
            favorites_btn,
            profile_btn,
            settings_menu_btn,
            favorites_bar_rect,
            favorite_items,
            vertical_tabs_rect,
            inprivate_badge_rect,
            sidebar_rect,
            content_rect,
            ntp_quick_links,
            omnibox_dropdown_rect,
            omnibox_suggestion_rects,
            find_bar_rect,
            find_bar_close_rect,
            devtools_rect,
            devtools_tab_rects,
            flyout_rect,
            menu_items,
            profile_menu_items,
        }
    }

    pub fn hit_test(&self, x: i32, y: i32, width: u32, height: u32) -> EdgeHitTarget {
        let layout = self.compute_layout(width, height);

        // 1. Active flyout / dialog has top hit priority.
        if let Some(frect) = layout.flyout_rect {
            if frect.contains(x, y) {
                match &self.active_flyout {
                    Some(ActiveFlyout::SettingsMenu) => {
                        for (cmd_id, ir) in &layout.menu_items {
                            if *cmd_id != 0 && ir.contains(x, y) {
                                return EdgeHitTarget::SettingsMenuItem(*cmd_id);
                            }
                        }
                        return EdgeHitTarget::FlyoutDialogFrame;
                    }
                    Some(ActiveFlyout::ProfileMenu) => {
                        for (cmd_id, ir) in &layout.profile_menu_items {
                            if ir.contains(x, y) {
                                return EdgeHitTarget::ProfileMenuItem(*cmd_id);
                            }
                        }
                        return EdgeHitTarget::FlyoutDialogFrame;
                    }
                    Some(flyout) => {
                        if let Some(tree) = flyout.tree() {
                            let local_x = x - frect.x;
                            let local_y = y - (frect.y + DIALOG_HEADER_HEIGHT);
                            if local_y >= 0 {
                                if let Some(ctrl_id) = tree.hit_test_control(local_x, local_y) {
                                    return EdgeHitTarget::FlyoutDialogControl(ctrl_id);
                                }
                            }
                        }
                        return EdgeHitTarget::FlyoutDialogFrame;
                    }
                    None => {}
                }
            }
        }

        // 1b. Omnibox autocomplete dropdown suggestions.
        if let Some(drect) = layout.omnibox_dropdown_rect {
            if drect.contains(x, y) {
                for (idx, sr) in &layout.omnibox_suggestion_rects {
                    if sr.contains(x, y) {
                        return EdgeHitTarget::OmniboxSuggestionItem(*idx);
                    }
                }
                return EdgeHitTarget::Omnibox;
            }
        }

        // 1c. Find bar close button.
        if let Some(fbc) = layout.find_bar_close_rect {
            if fbc.contains(x, y) {
                return EdgeHitTarget::FindBarClose;
            }
        }

        // 1d. DevTools tab strip.
        for (dt, dr) in &layout.devtools_tab_rects {
            if dr.contains(x, y) {
                return EdgeHitTarget::DevToolsTab(*dt);
            }
        }

        // 2. Caption buttons.
        if layout.caption_close.contains(x, y) {
            return EdgeHitTarget::CaptionClose;
        }
        if layout.caption_max.contains(x, y) {
            return EdgeHitTarget::CaptionMaximize;
        }
        if layout.caption_min.contains(x, y) {
            return EdgeHitTarget::CaptionMinimize;
        }

        // 3. Tabs & new tab button.
        for t in &layout.tabs {
            if let Some(cr) = t.close_rect {
                if cr.contains(x, y) {
                    return EdgeHitTarget::TabClose(t.index);
                }
            }
            if t.rect.contains(x, y) {
                return EdgeHitTarget::Tab(t.index);
            }
        }
        if layout.new_tab_btn.contains(x, y) {
            return EdgeHitTarget::NewTabButton;
        }

        // 4. Toolbar controls.
        if layout.back_btn.contains(x, y) {
            return EdgeHitTarget::NavBack;
        }
        if layout.forward_btn.contains(x, y) {
            return EdgeHitTarget::NavForward;
        }
        if layout.reload_btn.contains(x, y) {
            return EdgeHitTarget::NavReload;
        }
        if layout.home_btn.contains(x, y) {
            return EdgeHitTarget::NavHome;
        }
        if layout.favorite_star_btn.contains(x, y) {
            return EdgeHitTarget::FavoriteStar;
        }
        if layout.omnibox_rect.contains(x, y) {
            return EdgeHitTarget::Omnibox;
        }
        if layout.favorites_btn.contains(x, y) {
            return EdgeHitTarget::FavoritesButton;
        }
        if layout.history_btn.contains(x, y) {
            return EdgeHitTarget::HistoryButton;
        }
        if layout.downloads_btn.contains(x, y) {
            return EdgeHitTarget::DownloadsButton;
        }
        if layout.profile_btn.contains(x, y) {
            return EdgeHitTarget::ProfileButton;
        }
        if layout.settings_menu_btn.contains(x, y) {
            return EdgeHitTarget::SettingsMenuButton;
        }

        // 5. Favorites bar items.
        for (idx, r) in &layout.favorite_items {
            if r.contains(x, y) {
                return EdgeHitTarget::FavoriteBarItem(*idx);
            }
        }

        // 5b. New Tab Page quick links.
        for (idx, r) in &layout.ntp_quick_links {
            if r.contains(x, y) {
                return EdgeHitTarget::NewTabQuickLink(*idx);
            }
        }

        // 6. Sidebar and content area.
        if let Some(sr) = layout.sidebar_rect {
            if sr.contains(x, y) {
                return EdgeHitTarget::Sidebar;
            }
        }
        if layout.content_rect.contains(x, y) {
            return EdgeHitTarget::ContentArea;
        }

        EdgeHitTarget::None
    }

    pub fn handle_mouse_move(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let target = self.hit_test(x, y, width, height);
        if self.hovered_target != target {
            self.hovered_target = target;
            true
        } else {
            false
        }
    }

    pub fn handle_middle_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        match self.hit_test(x, y, width, height) {
            EdgeHitTarget::Tab(idx) | EdgeHitTarget::TabClose(idx) => {
                self.active_flyout = None;
                self.hovered_target = EdgeHitTarget::None;
                self.close_tab(idx)
            }
            _ => false,
        }
    }

    pub fn handle_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let target = self.hit_test(x, y, width, height);
        match target {
            EdgeHitTarget::SettingsMenuItem(cmd_id) => self.handle_command(cmd_id),
            EdgeHitTarget::ProfileMenuItem(cmd_id) => self.handle_command(cmd_id),
            EdgeHitTarget::FlyoutDialogControl(ctrl_id) => {
                self.handle_dialog_control_click(ctrl_id)
            }
            EdgeHitTarget::FlyoutDialogFrame => true,
            EdgeHitTarget::Tab(idx) => {
                self.active_flyout = None;
                self.select_tab(idx)
            }
            EdgeHitTarget::TabClose(idx) => {
                self.active_flyout = None;
                self.close_tab(idx)
            }
            EdgeHitTarget::NewTabButton => self.handle_command(IDM_NEW_TAB),
            EdgeHitTarget::CaptionClose => self.handle_command(IDM_EXIT),
            EdgeHitTarget::CaptionMaximize => self.handle_command(IDM_TOGGLE_FULLSCREEN),
            EdgeHitTarget::CaptionMinimize => {
                self.minimized = !self.minimized;
                self.status_message = if self.minimized {
                    "Window minimized".to_string()
                } else {
                    "Window restored".to_string()
                };
                true
            }
            EdgeHitTarget::NavBack => self.handle_command(IDM_NAV_BACK),
            EdgeHitTarget::NavForward => self.handle_command(IDM_NAV_FORWARD),
            EdgeHitTarget::NavReload => self.handle_command(IDM_NAV_RELOAD),
            EdgeHitTarget::NavHome => self.handle_command(IDM_NAV_HOME),
            EdgeHitTarget::Omnibox => {
                self.active_flyout = None;
                self.handle_command(IDM_FOCUS_OMNIBOX)
            }
            EdgeHitTarget::OmniboxSuggestionItem(idx) => {
                let suggestions = self.omnibox_suggestions();
                if let Some(s) = suggestions.get(idx) {
                    let url = s.url.clone();
                    self.omnibox_selected_suggestion = None;
                    self.navigate_active_tab(&url);
                    true
                } else {
                    false
                }
            }
            EdgeHitTarget::FavoriteStar => self.handle_command(IDM_ADD_FAVORITE),
            EdgeHitTarget::FavoritesButton => self.handle_command(IDM_OPEN_FAVORITES_FLYOUT),
            EdgeHitTarget::HistoryButton => self.handle_command(IDM_OPEN_HISTORY),
            EdgeHitTarget::DownloadsButton => self.handle_command(IDM_OPEN_DOWNLOADS),
            EdgeHitTarget::ProfileButton => self.handle_command(IDM_OPEN_PROFILE_MENU),
            EdgeHitTarget::SettingsMenuButton => self.handle_command(IDM_OPEN_SETTINGS_MENU),
            EdgeHitTarget::FavoriteBarItem(idx) | EdgeHitTarget::NewTabQuickLink(idx) => {
                self.active_flyout = None;
                if let Some(fav) = self.favorites.get(idx).cloned() {
                    self.navigate_active_tab(&fav.url);
                    true
                } else {
                    false
                }
            }
            EdgeHitTarget::FindBarClose => {
                self.find_bar_open = false;
                true
            }
            EdgeHitTarget::DevToolsTab(dt) => {
                self.active_devtools_tab = dt;
                self.status_message = format!("DevTools: {}", dt.label());
                true
            }
            EdgeHitTarget::Sidebar => {
                self.active_flyout = None;
                self.open_settings_dialog();
                true
            }
            EdgeHitTarget::ContentArea => {
                if self.active_flyout.is_some() {
                    if matches!(self.active_flyout, Some(ActiveFlyout::SettingsDialog(_))) {
                        if let Some(prev) = self.settings_backup.take() {
                            self.settings = prev;
                        }
                    }
                    self.active_flyout = None;
                    return true;
                }
                self.omnibox.focused = false;
                self.omnibox_selected_suggestion = None;
                true
            }
            EdgeHitTarget::None => false,
        }
    }

    // -----------------------------------------------------------------------
    // Win11 Fluent / Mica RGBA32 Framebuffer Renderer
    // -----------------------------------------------------------------------

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        let dark = self.settings.theme.is_dark() || self.in_private;
        let pal = EdgePalette::for_mode(dark, self.in_private, self.settings.mica_backdrop);
        let layout = self.compute_layout(width, height);

        // Fill base window background.
        fill_rect_rgba(&mut buf, w, h, PxRect { x: 0, y: 0, w: width as i32, h: height as i32 }, pal.window_bg);

        // 1. Tab strip with Win11 Mica horizontal tint gradient.
        draw_mica_strip(&mut buf, w, h, layout.tab_strip_rect, pal.tab_strip_left, pal.tab_strip_right);

        // 2. Rounded Fluent tabs (horizontal in tab strip OR vertical in left rail).
        if let Some(vrect) = layout.vertical_tabs_rect {
            // Clean Mica title bar label when vertical tabs are enabled.
            let title_text = self
                .current_tab()
                .map(|t| format!("{} - Microsoft Edge", t.title))
                .unwrap_or_else(|| "Microsoft Edge".to_string());
            draw_text_rgba32(
                &mut buf,
                w,
                14,
                12,
                &title_text,
                pal.text_primary,
                TextStyle::bold(12.0),
                layout
                    .inprivate_badge_rect
                    .map(|r| r.x - 8)
                    .unwrap_or(layout.caption_min.x - 8),
            );

            // Vertical tabs rail background + right border.
            fill_rect_rgba(&mut buf, w, h, vrect, pal.tab_strip_left);
            draw_vline(&mut buf, w, h, vrect.x + vrect.w - 1, vrect.y, vrect.h, pal.border);

            for t in &layout.tabs {
                let tab = &self.tabs[t.index];
                let is_active = t.index == self.active_tab;
                let is_hovered = matches!(
                    self.hovered_target,
                    EdgeHitTarget::Tab(i) | EdgeHitTarget::TabClose(i) if i == t.index
                );
                let fill = if is_active {
                    pal.active_tab_bg
                } else if is_hovered {
                    pal.tab_hover_bg
                } else {
                    pal.inactive_tab_bg
                };
                let radius = if self.settings.rounded_tabs { 6 } else { 0 };
                fill_rounded_rect(&mut buf, w, h, t.rect, radius, fill);
                if is_active {
                    stroke_rounded_rect(&mut buf, w, h, t.rect, radius, pal.border);
                    // Fluent active accent indicator bar on left edge.
                    fill_rounded_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: t.rect.x + 2,
                            y: t.rect.y + 6,
                            w: 3,
                            h: t.rect.h - 12,
                        },
                        1,
                        pal.accent,
                    );
                }
                let dot = PxRect {
                    x: t.rect.x + 10,
                    y: t.rect.y + 10,
                    w: 12,
                    h: 12,
                };
                fill_rounded_rect(&mut buf, w, h, dot, 4, tab.favicon_color);
                let text_max = t
                    .close_rect
                    .map(|c| c.x - 4)
                    .unwrap_or(t.rect.x + t.rect.w - 6);
                let title_style = if is_active {
                    TextStyle::bold(11.0)
                } else {
                    TextStyle::regular(11.0)
                };
                let label = if tab.muted {
                    format!("[M] {}", tab.title)
                } else if tab.pinned {
                    format!("[P] {}", tab.title)
                } else {
                    tab.title.clone()
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    t.rect.x + 28,
                    t.rect.y + 9,
                    &label,
                    pal.text_primary,
                    title_style,
                    text_max,
                );
                if let Some(cr) = t.close_rect {
                    let close_hovered = self.hovered_target == EdgeHitTarget::TabClose(t.index);
                    if close_hovered {
                        fill_rounded_rect(&mut buf, w, h, cr, 4, pal.close_hover_bg);
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        cr.x + 4,
                        cr.y + 2,
                        "x",
                        if close_hovered { pal.text_primary } else { pal.text_muted },
                        TextStyle::regular(11.0),
                        cr.x + cr.w,
                    );
                }
            }

            // '+ New tab' row in vertical rail.
            let new_tab_bg = if self.hovered_target == EdgeHitTarget::NewTabButton {
                pal.toolbar_hover_bg
            } else {
                pal.toolbar_btn_bg
            };
            fill_rounded_rect(&mut buf, w, h, layout.new_tab_btn, 6, new_tab_bg);
            stroke_rounded_rect(&mut buf, w, h, layout.new_tab_btn, 6, pal.border);
            draw_text_rgba32(
                &mut buf,
                w,
                layout.new_tab_btn.x + 12,
                layout.new_tab_btn.y + 8,
                "+ New tab",
                pal.text_primary,
                TextStyle::bold(11.0),
                layout.new_tab_btn.x + layout.new_tab_btn.w - 8,
            );
        } else {
            for (pos, t) in layout.tabs.iter().enumerate() {
                let tab = &self.tabs[t.index];
                let is_active = t.index == self.active_tab;
                let is_hovered = matches!(
                    self.hovered_target,
                    EdgeHitTarget::Tab(i) | EdgeHitTarget::TabClose(i) if i == t.index
                );
                let fill = if is_active {
                    pal.active_tab_bg
                } else if is_hovered {
                    pal.tab_hover_bg
                } else {
                    pal.inactive_tab_bg
                };
                let radius = if self.settings.rounded_tabs { 8 } else { 0 };
                fill_rounded_top_rect(&mut buf, w, h, t.rect, radius, fill);
                if is_active {
                    stroke_rounded_top_rect(&mut buf, w, h, t.rect, radius, pal.border);
                } else if pos + 1 < layout.tabs.len() && (pos + 1) != self.active_tab {
                    // Subtle vertical Fluent tab divider between inactive tabs.
                    draw_vline(
                        &mut buf,
                        w,
                        h,
                        t.rect.x + t.rect.w + 2,
                        t.rect.y + 8,
                        (t.rect.h - 14).max(4),
                        pal.border,
                    );
                }
                // Favicon dot.
                let dot = PxRect {
                    x: t.rect.x + 10,
                    y: t.rect.y + 11,
                    w: 12,
                    h: 12,
                };
                fill_rounded_rect(&mut buf, w, h, dot, 4, tab.favicon_color);

                if tab.pinned {
                    // Subtle accent underline for pinned tabs.
                    draw_hline(
                        &mut buf,
                        w,
                        h,
                        t.rect.x + 10,
                        t.rect.y + t.rect.h - 3,
                        t.rect.w - 20,
                        pal.accent,
                    );
                } else {
                    let mut text_max = t
                        .close_rect
                        .map(|c| c.x - 4)
                        .unwrap_or(t.rect.x + t.rect.w - 6);
                    if tab.muted && text_max > t.rect.x + 48 {
                        let mute_r = PxRect {
                            x: text_max - 18,
                            y: t.rect.y + 9,
                            w: 16,
                            h: 16,
                        };
                        fill_rounded_rect(&mut buf, w, h, mute_r, 4, pal.toolbar_btn_bg);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            mute_r.x + 3,
                            mute_r.y + 2,
                            "M",
                            pal.text_muted,
                            TextStyle::bold(10.0),
                            mute_r.x + mute_r.w,
                        );
                        text_max = mute_r.x - 3;
                    }
                    let title_style = if is_active {
                        TextStyle::bold(11.0)
                    } else {
                        TextStyle::regular(11.0)
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        t.rect.x + 28,
                        t.rect.y + 10,
                        &tab.title,
                        pal.text_primary,
                        title_style,
                        text_max,
                    );
                }
                if let Some(cr) = t.close_rect {
                    let close_hovered = self.hovered_target == EdgeHitTarget::TabClose(t.index);
                    if close_hovered {
                        fill_rounded_rect(&mut buf, w, h, cr, 4, pal.close_hover_bg);
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        cr.x + 4,
                        cr.y + 2,
                        "x",
                        if close_hovered { pal.text_primary } else { pal.text_muted },
                        TextStyle::regular(11.0),
                        cr.x + cr.w,
                    );
                }
            }

            // '+' New Tab button.
            let new_tab_bg = if self.hovered_target == EdgeHitTarget::NewTabButton {
                pal.toolbar_hover_bg
            } else {
                pal.toolbar_btn_bg
            };
            fill_rounded_rect(&mut buf, w, h, layout.new_tab_btn, 6, new_tab_bg);
            draw_text_rgba32(
                &mut buf,
                w,
                layout.new_tab_btn.x + 10,
                layout.new_tab_btn.y + 6,
                "+",
                pal.text_primary,
                TextStyle::bold(13.0),
                layout.new_tab_btn.x + layout.new_tab_btn.w,
            );
        }

        // InPrivate Fluent pill badge in title strip.
        if let Some(ipr) = layout.inprivate_badge_rect {
            fill_rounded_rect(&mut buf, w, h, ipr, 12, [0x4B, 0x3F, 0x8A, 0xFF]);
            stroke_rounded_rect(&mut buf, w, h, ipr, 12, [0x76, 0xB9, 0xED, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                ipr.x + 10,
                ipr.y + 6,
                "InPrivate",
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::bold(11.0),
                ipr.x + ipr.w - 4,
            );
        }

        // Win11 caption buttons.
        draw_caption_buttons(&mut buf, w, h, &layout, pal.text_primary);

        // 3. Fluent Toolbar.
        fill_rect_rgba(&mut buf, w, h, layout.toolbar_rect, pal.toolbar_bg);
        draw_hline(&mut buf, w, h, 0, layout.toolbar_rect.y + layout.toolbar_rect.h - 1, width as i32, pal.border);

        let can_back = self.current_tab().map(|t| t.can_go_back()).unwrap_or(false);
        let can_fwd = self.current_tab().map(|t| t.can_go_forward()).unwrap_or(false);
        draw_toolbar_icon_btn(
            &mut buf,
            w,
            h,
            layout.back_btn,
            ToolbarIconKind::Back,
            can_back,
            false,
            &pal,
        );
        draw_toolbar_icon_btn(
            &mut buf,
            w,
            h,
            layout.forward_btn,
            ToolbarIconKind::Forward,
            can_fwd,
            false,
            &pal,
        );
        draw_toolbar_icon_btn(
            &mut buf,
            w,
            h,
            layout.reload_btn,
            ToolbarIconKind::Reload,
            true,
            false,
            &pal,
        );
        draw_toolbar_icon_btn(
            &mut buf,
            w,
            h,
            layout.home_btn,
            ToolbarIconKind::Home,
            true,
            false,
            &pal,
        );

        // Pill-shaped Omnibox using uxtheme Edit + smooth SDF Fluent rounded pill overlay.
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            ThemeEra::Win11WinUi3,
            ThemePart::Edit,
            if self.omnibox.focused {
                ControlState::Defaulted
            } else {
                ControlState::Normal
            },
            to_theme_rect(layout.omnibox_rect),
            None,
            0,
        );
        fill_sdf_rounded_rect(&mut buf, w, h, layout.omnibox_rect, 15.0, pal.omnibox_bg);
        let (omni_border, omni_stroke_w) = if self.omnibox.focused {
            (pal.accent, 2.0)
        } else {
            (pal.border, 1.0)
        };
        stroke_sdf_rounded_rect(
            &mut buf,
            w,
            h,
            layout.omnibox_rect,
            15.0,
            omni_stroke_w,
            omni_border,
        );

        // Crisp vector padlock security icon inside omnibox left.
        let lock_color = if let Some(tab) = self.current_tab() {
            if tab.url.starts_with("edge://") {
                pal.accent
            } else if tab.is_secure {
                [0x10, 0x7C, 0x10, 0xFF]
            } else {
                [0xC4, 0x62, 0x00, 0xFF]
            }
        } else {
            pal.accent
        };
        draw_padlock_icon(
            &mut buf,
            w,
            h,
            layout.omnibox_rect.x as f32 + 18.0,
            layout.omnibox_rect.y as f32 + layout.omnibox_rect.h as f32 * 0.5,
            lock_color,
        );

        // Optional zoom indicator pill inside omnibox right (left of star).
        let mut omni_text_right = layout.favorite_star_btn.x - 6;
        if self.zoom_percent != 100 && omni_text_right > layout.omnibox_rect.x + 110 {
            let zlabel = format!("{}%", self.zoom_percent);
            let zw = measure_text_px(&zlabel, TextStyle::bold(10.0)) + 10;
            let zrect = PxRect {
                x: omni_text_right - zw,
                y: layout.omnibox_rect.y + 5,
                w: zw,
                h: 20,
            };
            fill_sdf_rounded_rect(&mut buf, w, h, zrect, 8.0, pal.chip_bg);
            draw_text_rgba32(
                &mut buf,
                w,
                zrect.x + 5,
                zrect.y + 4,
                &zlabel,
                pal.text_primary,
                TextStyle::bold(10.0),
                zrect.x + zrect.w - 2,
            );
            omni_text_right = zrect.x - 6;
        }

        // Omnibox text + selection highlight or typing caret.
        let text_x = layout.omnibox_rect.x + 34;
        let text_w = measure_text_px(&self.omnibox.text, TextStyle::regular(12.0));
        if self.omnibox.focused && self.omnibox.selected_all && !self.omnibox.text.is_empty() {
            let sel_w = text_w.min((omni_text_right - text_x).max(0));
            fill_sdf_rounded_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: text_x - 2,
                    y: layout.omnibox_rect.y + 5,
                    w: sel_w + 4,
                    h: 20,
                },
                3.0,
                [pal.accent[0], pal.accent[1], pal.accent[2], 0x55],
            );
        }
        draw_text_rgba32(
            &mut buf,
            w,
            text_x,
            layout.omnibox_rect.y + 8,
            &self.omnibox.text,
            pal.text_primary,
            TextStyle::regular(12.0),
            omni_text_right,
        );
        if self.omnibox.focused && !self.omnibox.selected_all {
            let caret_x = (text_x + text_w + 1).min(omni_text_right - 1);
            draw_vline(
                &mut buf,
                w,
                h,
                caret_x,
                layout.omnibox_rect.y + 6,
                18,
                pal.accent,
            );
        }

        // Crisp vector Favorites star button inside omnibox.
        let is_fav = self.is_active_tab_favorited();
        let star_color = if is_fav { pal.accent } else { pal.text_muted };
        draw_star_icon(
            &mut buf,
            w,
            h,
            layout.favorite_star_btn.x as f32 + layout.favorite_star_btn.w as f32 * 0.5,
            layout.favorite_star_btn.y as f32 + layout.favorite_star_btn.h as f32 * 0.5,
            6.0,
            star_color,
            is_fav,
        );

        // Hub buttons (Favorites, History, Downloads, Profile, Settings `...`).
        let fav_open = matches!(self.active_flyout, Some(ActiveFlyout::AddFavorite(_)));
        let hist_open = matches!(self.active_flyout, Some(ActiveFlyout::History(_)));
        let dl_open = matches!(self.active_flyout, Some(ActiveFlyout::Downloads(_)));
        let prof_open = matches!(self.active_flyout, Some(ActiveFlyout::ProfileMenu));
        let menu_open = matches!(self.active_flyout, Some(ActiveFlyout::SettingsMenu));

        draw_toolbar_icon_btn(
            &mut buf,
            w,
            h,
            layout.favorites_btn,
            ToolbarIconKind::Favorites,
            true,
            fav_open || self.hovered_target == EdgeHitTarget::FavoritesButton,
            &pal,
        );
        draw_toolbar_icon_btn(
            &mut buf,
            w,
            h,
            layout.history_btn,
            ToolbarIconKind::History,
            true,
            hist_open || self.hovered_target == EdgeHitTarget::HistoryButton,
            &pal,
        );
        draw_toolbar_icon_btn(
            &mut buf,
            w,
            h,
            layout.downloads_btn,
            ToolbarIconKind::Downloads,
            true,
            dl_open || self.hovered_target == EdgeHitTarget::DownloadsButton,
            &pal,
        );
        // Active download indicator dot on Downloads button.
        if self.downloads.iter().any(|d| d.status == DownloadStatus::InProgress) {
            fill_aa_circle(
                &mut buf,
                w,
                h,
                layout.downloads_btn.x as f32 + 22.0,
                layout.downloads_btn.y as f32 + 6.0,
                3.0,
                pal.accent,
            );
        }
        // Crisp circular Fluent Profile avatar button.
        let prof_hovered = self.hovered_target == EdgeHitTarget::ProfileButton;
        let prof_bg = if prof_open || prof_hovered {
            pal.toolbar_hover_bg
        } else {
            pal.toolbar_btn_bg
        };
        let pcx = layout.profile_btn.x as f32 + layout.profile_btn.w as f32 * 0.5;
        let pcy = layout.profile_btn.y as f32 + layout.profile_btn.h as f32 * 0.5;
        fill_aa_circle(&mut buf, w, h, pcx, pcy, 13.5, prof_bg);
        if !self.in_private && self.profile_name == "Darcy Reed" {
            fill_aa_circle_avatar(&mut buf, w, h, pcx, pcy, 10.8);
            draw_aa_arc(
                &mut buf,
                w,
                h,
                pcx,
                pcy,
                10.8,
                1.0,
                0.0,
                std::f32::consts::TAU,
                [0x00, 0x00, 0x00, 0x24],
            );
        } else {
            let avatar_rect = PxRect {
                x: layout.profile_btn.x + 3,
                y: layout.profile_btn.y + 3,
                w: layout.profile_btn.w - 6,
                h: layout.profile_btn.h - 6,
            };
            let avatar_col = if self.in_private {
                [0x4B, 0x3F, 0x8A, 0xFF]
            } else {
                pal.accent
            };
            fill_aa_circle(&mut buf, w, h, pcx, pcy, 10.6, avatar_col);
            draw_aa_arc(
                &mut buf,
                w,
                h,
                pcx,
                pcy,
                10.2,
                1.0,
                0.0,
                std::f32::consts::TAU,
                [0xFF, 0xFF, 0xFF, 0x36],
            );
            let avatar_initial = if self.in_private {
                "I"
            } else if self.profile_name.starts_with('W') {
                "W"
            } else {
                "P"
            };
            let av_tw = measure_text_px(avatar_initial, TextStyle::bold(9.5));
            draw_text_rgba32(
                &mut buf,
                w,
                avatar_rect.x + ((avatar_rect.w - av_tw) / 2).max(1),
                avatar_rect.y + 5,
                avatar_initial,
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::bold(9.5),
                avatar_rect.x + avatar_rect.w - 1,
            );
        }
        if prof_open || prof_hovered {
            draw_aa_arc(
                &mut buf,
                w,
                h,
                pcx,
                pcy,
                13.0,
                1.4,
                0.0,
                std::f32::consts::TAU,
                pal.accent,
            );
        }
        draw_toolbar_icon_btn(
            &mut buf,
            w,
            h,
            layout.settings_menu_btn,
            ToolbarIconKind::MoreMenu,
            true,
            menu_open || self.hovered_target == EdgeHitTarget::SettingsMenuButton,
            &pal,
        );

        // 4. Favorites bar with crisp vector site favicons.
        if let Some(fbar) = layout.favorites_bar_rect {
            fill_rect_rgba(&mut buf, w, h, fbar, pal.toolbar_bg);
            draw_hline(&mut buf, w, h, 0, fbar.y + fbar.h - 1, width as i32, pal.border);
            for (idx, r) in &layout.favorite_items {
                let fav = &self.favorites[*idx];
                fill_sdf_rounded_rect(&mut buf, w, h, *r, 6.0, pal.chip_bg);
                let well = PxRect {
                    x: r.x + 4,
                    y: r.y + 3,
                    w: 16,
                    h: 16,
                };
                fill_sdf_rounded_rect(&mut buf, w, h, well, 4.0, pal.card_bg);
                stroke_sdf_rounded_rect(&mut buf, w, h, well, 4.0, 1.0, pal.border);
                draw_site_icon_for_favorite(
                    &mut buf,
                    w,
                    h,
                    well.x as f32 + 8.0,
                    well.y as f32 + 8.0,
                    0.44,
                    fav,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    r.x + 24,
                    r.y + 6,
                    &fav.title,
                    pal.text_primary,
                    TextStyle::regular(11.0),
                    r.x + r.w - 4,
                );
            }
        }

        // 5. Page viewport content.
        self.render_page_content(&mut buf, w, h, layout.content_rect, &pal);

        // 5b. Docked DevTools panel.
        if let Some(drect) = layout.devtools_rect {
            self.render_devtools(&mut buf, w, h, drect, &layout, &pal);
        }

        // 5c. Floating Find-in-page bar.
        if let Some(fbr) = layout.find_bar_rect {
            fill_rounded_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: fbr.x + 2,
                    y: fbr.y + 3,
                    w: fbr.w,
                    h: fbr.h,
                },
                8,
                [0x00, 0x00, 0x00, 0x33],
            );
            fill_rounded_rect(&mut buf, w, h, fbr, 8, pal.card_bg);
            stroke_rounded_rect(&mut buf, w, h, fbr, 8, pal.border);
            let query_display = if self.find_query.is_empty() {
                "Find on page...".to_string()
            } else {
                self.find_query.clone()
            };
            let qcolor = if self.find_query.is_empty() {
                pal.text_muted
            } else {
                pal.text_primary
            };
            draw_text_rgba32(
                &mut buf,
                w,
                fbr.x + 12,
                fbr.y + 10,
                &query_display,
                qcolor,
                TextStyle::regular(11.0),
                fbr.x + fbr.w - 32,
            );
            if let Some(fbc) = layout.find_bar_close_rect {
                fill_rounded_rect(&mut buf, w, h, fbc, 4, pal.toolbar_btn_bg);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    fbc.x + 6,
                    fbc.y + 4,
                    "x",
                    pal.text_primary,
                    TextStyle::bold(11.0),
                    fbc.x + fbc.w,
                );
            }
        }

        // 6. Optional Edge right sidebar with vector tool icons.
        if let Some(sr) = layout.sidebar_rect {
            fill_rect_rgba(&mut buf, w, h, sr, pal.toolbar_bg);
            draw_vline(&mut buf, w, h, sr.x, sr.y, sr.h, pal.border);
            let badge_colors = [
                [0x00, 0x78, 0xD4, 0xFF],
                [0x00, 0x82, 0x72, 0xFF],
                [0x74, 0x4D, 0xA9, 0xFF],
                [0xD8, 0x3B, 0x01, 0xFF],
            ];
            let white = [0xFF, 0xFF, 0xFF, 0xFF];
            for (i, color) in badge_colors.iter().enumerate() {
                let br = PxRect {
                    x: sr.x + 8,
                    y: sr.y + 12 + (i as i32) * 38,
                    w: 28,
                    h: 28,
                };
                if br.y + br.h < sr.y + sr.h {
                    fill_sdf_rounded_rect(&mut buf, w, h, br, 8.0, *color);
                    let bcx = br.x as f32 + 14.0;
                    let bcy = br.y as f32 + 14.0;
                    match i {
                        0 => {
                            // Copilot / Discover swirl ring
                            draw_aa_arc(&mut buf, w, h, bcx, bcy, 5.5, 1.8, -0.4, 4.8, white);
                            fill_aa_circle(&mut buf, w, h, bcx + 2.2, bcy - 1.8, 1.8, [0x7E, 0xE3, 0xF0, 0xFF]);
                        }
                        1 => {
                            // Search magnifying glass
                            draw_aa_arc(&mut buf, w, h, bcx - 1.2, bcy - 1.2, 4.2, 1.5, 0.0, std::f32::consts::TAU, white);
                            draw_aa_line(&mut buf, w, h, bcx + 1.8, bcy + 1.8, bcx + 5.2, bcy + 5.2, 1.6, white);
                        }
                        2 => {
                            // Tools sliders
                            draw_aa_line(&mut buf, w, h, bcx - 5.2, bcy - 3.0, bcx + 5.2, bcy - 3.0, 1.4, white);
                            draw_aa_line(&mut buf, w, h, bcx - 5.2, bcy + 3.0, bcx + 5.2, bcy + 3.0, 1.4, white);
                            fill_aa_circle(&mut buf, w, h, bcx - 2.0, bcy - 3.0, 2.0, white);
                            fill_aa_circle(&mut buf, w, h, bcx + 2.0, bcy + 3.0, 2.0, white);
                        }
                        _ => {
                            // Mail / Outlook envelope
                            let env = PxRect { x: br.x + 7, y: br.y + 9, w: 14, h: 10 };
                            stroke_sdf_rounded_rect(&mut buf, w, h, env, 1.5, 1.3, white);
                            draw_aa_line(&mut buf, w, h, bcx - 6.0, bcy - 4.0, bcx, bcy + 0.8, 1.3, white);
                            draw_aa_line(&mut buf, w, h, bcx + 6.0, bcy - 4.0, bcx, bcy + 0.8, 1.3, white);
                        }
                    }
                }
            }
        }

        // 7. Omnibox autocomplete dropdown popup (when focused and no flyout).
        if let Some(drect) = layout.omnibox_dropdown_rect {
            let suggestions = self.omnibox_suggestions();
            fill_rounded_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: drect.x + 2,
                    y: drect.y + 3,
                    w: drect.w,
                    h: drect.h,
                },
                8,
                [0x00, 0x00, 0x00, 0x3A],
            );
            fill_rounded_rect(&mut buf, w, h, drect, 8, pal.card_bg);
            stroke_rounded_rect(&mut buf, w, h, drect, 8, pal.border);
            for (idx, sr) in &layout.omnibox_suggestion_rects {
                if let Some(sug) = suggestions.get(*idx) {
                    let selected = self.omnibox_selected_suggestion == Some(*idx);
                    if selected {
                        fill_rounded_rect(
                            &mut buf,
                            w,
                            h,
                            *sr,
                            6,
                            [pal.accent[0], pal.accent[1], pal.accent[2], 0x38],
                        );
                    }
                    let kind_tag = match sug.kind {
                        SuggestionKind::Favorite => "FAV",
                        SuggestionKind::History => "HIST",
                        SuggestionKind::InternalPage => "EDGE",
                        SuggestionKind::Search => "SRCH",
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        sr.x + 8,
                        sr.y + 8,
                        kind_tag,
                        pal.accent,
                        TextStyle::bold(10.0),
                        sr.x + 48,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        sr.x + 50,
                        sr.y + 7,
                        &format!("{}  {}", sug.title, sug.url),
                        pal.text_primary,
                        TextStyle::regular(11.0),
                        sr.x + sr.w - 8,
                    );
                }
            }
        }

        // 8. Active Flyout or Dialog overlay.
        if let Some(frect) = layout.flyout_rect {
            self.render_flyout(&mut buf, w, h, frect, &layout, &pal);
        }

        buf
    }

    fn render_devtools(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        rect: PxRect,
        layout: &EdgeLayout,
        pal: &EdgePalette,
    ) {
        fill_rect_rgba(buf, w, h, rect, pal.card_bg);
        draw_hline(buf, w, h, rect.x, rect.y, rect.w, pal.border);
        let tab_bar = PxRect {
            x: rect.x,
            y: rect.y + 1,
            w: rect.w,
            h: 27,
        };
        fill_rect_rgba(buf, w, h, tab_bar, pal.toolbar_bg);
        draw_hline(buf, w, h, rect.x, rect.y + 28, rect.w, pal.border);

        for (dt, dr) in &layout.devtools_tab_rects {
            let active = *dt == self.active_devtools_tab;
            if active {
                fill_rounded_rect(buf, w, h, *dr, 4, pal.card_bg);
                draw_hline(buf, w, h, dr.x + 4, dr.y + dr.h - 1, dr.w - 8, pal.accent);
            }
            draw_text_rgba32(
                buf,
                w,
                dr.x + 10,
                dr.y + 5,
                dt.label(),
                if active { pal.accent } else { pal.text_primary },
                if active { TextStyle::bold(11.0) } else { TextStyle::regular(11.0) },
                dr.x + dr.w - 4,
            );
        }

        let current_url = self
            .current_tab()
            .map(|t| t.url.as_str())
            .unwrap_or("edge://newtab");
        let lines = match self.active_devtools_tab {
            DevToolsTab::Elements => [
                format!("<!DOCTYPE html> <!-- {} -->", current_url),
                "<html><head><title>Microsoft Edge</title></head>".to_string(),
                format!(
                    "<body><main data-zoom=\"{}%\" data-inprivate=\"{}\"></main></body></html>",
                    self.zoom_percent, self.in_private
                ),
            ],
            DevToolsTab::Console => [
                format!("[Edge] Active URL: {}", current_url),
                format!(
                    "[Privacy] Tracking prevention: {}",
                    self.effective_tracking_prevention().label()
                ),
                format!("[Status] {}", self.status_message),
            ],
            DevToolsTab::Network => [
                format!("GET {}  200 OK  document", current_url),
                format!("Downloads tracked: {} | History entries: {}", self.downloads.len(), self.history.len()),
                format!("Reload count: {} | Zoom: {}%", self.reload_count, self.zoom_percent),
            ],
        };
        for (i, line) in lines.iter().enumerate() {
            let ly = rect.y + 38 + (i as i32) * 20;
            if ly + 14 < rect.y + rect.h {
                draw_text_rgba32(
                    buf,
                    w,
                    rect.x + 12,
                    ly,
                    line,
                    pal.text_primary,
                    TextStyle::regular(11.0),
                    rect.x + rect.w - 12,
                );
            }
        }
    }

    fn render_page_content(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        rect: PxRect,
        pal: &EdgePalette,
    ) {
        fill_rect_rgba(buf, w, h, rect, pal.content_bg);
        let Some(tab) = self.current_tab() else {
            return;
        };

        match tab.kind {
            EdgePageKind::NewTab => {
                // Microsoft Edge New Tab Page hero with 4-color Fluent logo mark.
                let hero_w = (rect.w - 80).clamp(240, 540);
                let hero_x = rect.x + (rect.w - hero_w) / 2;
                let hero_y = rect.y + 44;

                let title = if self.in_private {
                    "InPrivate browsing"
                } else {
                    "Microsoft Edge"
                };
                if !self.in_private {
                    let my = hero_y + 2;
                    fill_sdf_rounded_rect(
                        buf,
                        w,
                        h,
                        PxRect { x: hero_x, y: my, w: 9, h: 9 },
                        2.0,
                        [0xF2, 0x50, 0x22, 0xFF],
                    );
                    fill_sdf_rounded_rect(
                        buf,
                        w,
                        h,
                        PxRect { x: hero_x + 11, y: my, w: 9, h: 9 },
                        2.0,
                        [0x7F, 0xBA, 0x00, 0xFF],
                    );
                    fill_sdf_rounded_rect(
                        buf,
                        w,
                        h,
                        PxRect { x: hero_x, y: my + 11, w: 9, h: 9 },
                        2.0,
                        [0x00, 0xA4, 0xEF, 0xFF],
                    );
                    fill_sdf_rounded_rect(
                        buf,
                        w,
                        h,
                        PxRect { x: hero_x + 11, y: my + 11, w: 9, h: 9 },
                        2.0,
                        [0xFF, 0xB9, 0x00, 0xFF],
                    );
                }
                draw_text_rgba32(
                    buf,
                    w,
                    if self.in_private { hero_x } else { hero_x + 28 },
                    hero_y,
                    title,
                    pal.text_primary,
                    TextStyle::bold(20.0),
                    hero_x + hero_w,
                );

                // Centered Fluent search pill with soft shadow, magnifying glass, and action button.
                let search_rect = PxRect {
                    x: hero_x,
                    y: hero_y + 36,
                    w: hero_w,
                    h: 36,
                };
                fill_sdf_rounded_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: search_rect.x,
                        y: search_rect.y + 2,
                        w: search_rect.w,
                        h: search_rect.h,
                    },
                    18.0,
                    [0x00, 0x00, 0x00, 0x10],
                );
                fill_sdf_rounded_rect(buf, w, h, search_rect, 18.0, pal.card_bg);
                stroke_sdf_rounded_rect(buf, w, h, search_rect, 18.0, 1.0, pal.border);

                let scx = search_rect.x as f32 + 19.0;
                let scy = search_rect.y as f32 + search_rect.h as f32 * 0.5 - 1.0;
                draw_aa_arc(buf, w, h, scx, scy, 4.8, 1.4, 0.0, std::f32::consts::TAU, pal.text_muted);
                draw_aa_line(buf, w, h, scx + 3.4, scy + 3.4, scx + 6.8, scy + 6.8, 1.5, pal.text_muted);

                draw_text_rgba32(
                    buf,
                    w,
                    search_rect.x + 34,
                    search_rect.y + 11,
                    &format!("Search the web with {}", self.settings.search_engine.label()),
                    pal.text_muted,
                    TextStyle::regular(12.0),
                    search_rect.x + search_rect.w - 38,
                );

                let go_cx = (search_rect.x + search_rect.w - 18) as f32;
                let go_cy = search_rect.y as f32 + search_rect.h as f32 * 0.5;
                fill_aa_circle(buf, w, h, go_cx, go_cy, 12.0, pal.accent);
                draw_arrow_icon(buf, w, h, go_cx, go_cy, false, [0xFF, 0xFF, 0xFF, 0xFF]);

                // Quick Links Fluent cards with centered anti-aliased vector site icons.
                let tile_y = search_rect.y + 56;
                let well_bg = if self.settings.theme.is_dark() || self.in_private {
                    pal.chip_bg
                } else {
                    [0xF6, 0xF8, 0xFB, 0xFF]
                };
                for (i, fav) in self
                    .favorites
                    .iter()
                    .filter(|f| f.folder == "Favorites bar")
                    .take(5)
                    .enumerate()
                {
                    let tx = hero_x + (i as i32) * 96;
                    if tx + 84 > rect.x + rect.w - 16 {
                        break;
                    }
                    let tile = PxRect {
                        x: tx,
                        y: tile_y,
                        w: 84,
                        h: 76,
                    };
                    // Two-step soft Fluent drop shadow
                    fill_sdf_rounded_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: tile.x,
                            y: tile.y + 2,
                            w: tile.w,
                            h: tile.h,
                        },
                        10.0,
                        [0x00, 0x00, 0x00, 0x10],
                    );
                    fill_sdf_rounded_rect(buf, w, h, tile, 10.0, pal.card_bg);
                    stroke_sdf_rounded_rect(buf, w, h, tile, 10.0, 1.0, pal.border);

                    let well = PxRect {
                        x: tile.x + (tile.w - 36) / 2,
                        y: tile.y + 10,
                        w: 36,
                        h: 36,
                    };
                    fill_sdf_rounded_rect(buf, w, h, well, 9.0, well_bg);
                    stroke_sdf_rounded_rect(buf, w, h, well, 9.0, 1.0, pal.border);

                    draw_site_icon_for_favorite(
                        buf,
                        w,
                        h,
                        well.x as f32 + well.w as f32 * 0.5,
                        well.y as f32 + well.h as f32 * 0.5,
                        0.95,
                        fav,
                    );

                    let lw = measure_text_px(&fav.title, TextStyle::regular(11.0));
                    let lx = tile.x + ((tile.w - lw) / 2).max(4);
                    draw_text_rgba32(
                        buf,
                        w,
                        lx,
                        tile.y + 52,
                        &fav.title,
                        pal.text_primary,
                        TextStyle::regular(11.0),
                        tile.x + tile.w - 4,
                    );
                }

                // InPrivate info card below quick links.
                if self.in_private {
                    let info_y = tile_y + 92;
                    if info_y + 84 <= rect.y + rect.h - 12 {
                        let card = PxRect {
                            x: hero_x,
                            y: info_y,
                            w: hero_w,
                            h: 82,
                        };
                        fill_rounded_rect(buf, w, h, card, 10, pal.card_bg);
                        stroke_rounded_rect(buf, w, h, card, 10, [0x76, 0xB9, 0xED, 0xFF]);
                        draw_text_rgba32(
                            buf,
                            w,
                            card.x + 14,
                            card.y + 12,
                            "What InPrivate browsing does",
                            pal.text_primary,
                            TextStyle::bold(12.0),
                            card.x + card.w - 14,
                        );
                        draw_text_rgba32(
                            buf,
                            w,
                            card.x + 14,
                            card.y + 34,
                            "Deletes browsing history, cookies, and temporary files when closed.",
                            pal.text_muted,
                            TextStyle::regular(11.0),
                            card.x + card.w - 14,
                        );
                        draw_text_rgba32(
                            buf,
                            w,
                            card.x + 14,
                            card.y + 54,
                            "Tracking prevention: Strict | Favorites and downloads are kept.",
                            pal.accent,
                            TextStyle::regular(11.0),
                            card.x + card.w - 14,
                        );
                    }
                }
            }
            EdgePageKind::Settings => {
                let card = PxRect {
                    x: rect.x + 24,
                    y: rect.y + 20,
                    w: (rect.w - 48).max(160),
                    h: (rect.h - 40).clamp(120, 220),
                };
                fill_rounded_rect(buf, w, h, card, 8, pal.card_bg);
                stroke_rect(buf, w, h, card, pal.border);
                draw_text_rgba32(
                    buf,
                    w,
                    card.x + 16,
                    card.y + 14,
                    "Settings - Appearance and Privacy",
                    pal.text_primary,
                    TextStyle::bold(14.0),
                    card.x + card.w - 16,
                );
                let lines = [
                    format!("Theme: {}", self.settings.theme.label()),
                    format!("Tracking prevention: {}", self.settings.tracking_prevention.label()),
                    format!("Search engine: {}", self.settings.search_engine.label()),
                    format!(
                        "Favorites bar: {} | Vertical tabs: {}",
                        if self.settings.show_favorites_bar { "Shown" } else { "Hidden" },
                        if self.settings.vertical_tabs { "On" } else { "Off" }
                    ),
                ];
                for (i, line) in lines.iter().enumerate() {
                    draw_text_rgba32(
                        buf,
                        w,
                        card.x + 16,
                        card.y + 44 + (i as i32) * 22,
                        line,
                        pal.text_primary,
                        TextStyle::regular(12.0),
                        card.x + card.w - 16,
                    );
                }
            }
            EdgePageKind::Downloads => {
                draw_text_rgba32(
                    buf,
                    w,
                    rect.x + 24,
                    rect.y + 20,
                    "Downloads",
                    pal.text_primary,
                    TextStyle::bold(16.0),
                    rect.x + rect.w - 24,
                );
                for (i, dl) in self.downloads.iter().take(6).enumerate() {
                    let row = PxRect {
                        x: rect.x + 24,
                        y: rect.y + 52 + (i as i32) * 44,
                        w: (rect.w - 48).max(160),
                        h: 36,
                    };
                    fill_rounded_rect(buf, w, h, row, 6, pal.card_bg);
                    stroke_rect(buf, w, h, row, pal.border);
                    draw_text_rgba32(
                        buf,
                        w,
                        row.x + 12,
                        row.y + 10,
                        &format!("{} - {} ({}%)", dl.filename, dl.status.label(), dl.progress_pct()),
                        pal.text_primary,
                        TextStyle::regular(12.0),
                        row.x + row.w - 12,
                    );
                }
            }
            EdgePageKind::History => {
                draw_text_rgba32(
                    buf,
                    w,
                    rect.x + 24,
                    rect.y + 20,
                    "History",
                    pal.text_primary,
                    TextStyle::bold(16.0),
                    rect.x + rect.w - 24,
                );
                for (i, rec) in self.history.iter().take(8).enumerate() {
                    let row = PxRect {
                        x: rect.x + 24,
                        y: rect.y + 52 + (i as i32) * 32,
                        w: (rect.w - 48).max(160),
                        h: 26,
                    };
                    fill_rounded_rect(buf, w, h, row, 4, pal.card_bg);
                    draw_text_rgba32(
                        buf,
                        w,
                        row.x + 10,
                        row.y + 6,
                        &format!("{} ({}) - {}", rec.title, rec.timestamp, rec.url),
                        pal.text_primary,
                        TextStyle::regular(11.0),
                        row.x + row.w - 10,
                    );
                }
            }
            EdgePageKind::Extensions | EdgePageKind::About | EdgePageKind::WebDocument => {
                let card = PxRect {
                    x: rect.x + 24,
                    y: rect.y + 20,
                    w: (rect.w - 48).max(160),
                    h: (rect.h - 40).clamp(100, 200),
                };
                fill_rounded_rect(buf, w, h, card, 8, pal.card_bg);
                stroke_rect(buf, w, h, card, pal.border);
                draw_text_rgba32(
                    buf,
                    w,
                    card.x + 16,
                    card.y + 14,
                    &tab.title,
                    pal.text_primary,
                    TextStyle::bold(15.0),
                    card.x + card.w - 16,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    card.x + 16,
                    card.y + 38,
                    &tab.url,
                    pal.accent,
                    TextStyle::regular(11.0),
                    card.x + card.w - 16,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    card.x + 16,
                    card.y + 62,
                    &format!("Zoom: {}% | Status: {}", self.zoom_percent, self.status_message),
                    pal.text_muted,
                    TextStyle::regular(11.0),
                    card.x + card.w - 16,
                );
            }
        }
    }

    fn render_flyout(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        frect: PxRect,
        layout: &EdgeLayout,
        pal: &EdgePalette,
    ) {
        // Subtle Fluent elevation shadow.
        fill_rounded_rect(
            buf,
            w,
            h,
            PxRect {
                x: frect.x + 3,
                y: frect.y + 4,
                w: frect.w,
                h: frect.h,
            },
            8,
            [0x00, 0x00, 0x00, 0x44],
        );

        match &self.active_flyout {
            Some(ActiveFlyout::ProfileMenu) => {
                fill_rounded_rect(buf, w, h, frect, 8, pal.card_bg);
                stroke_rounded_rect(buf, w, h, frect, 8, pal.border);

                // Profile header with avatar circle, profile name, email, and sync pill.
                let av = PxRect {
                    x: frect.x + 14,
                    y: frect.y + 18,
                    w: 40,
                    h: 40,
                };
                if !self.in_private && self.profile_name == "Darcy Reed" {
                    let avcx = av.x as f32 + av.w as f32 * 0.5;
                    let avcy = av.y as f32 + av.h as f32 * 0.5;
                    fill_aa_circle_avatar(buf, w, h, avcx, avcy, 20.0);
                    draw_aa_arc(
                        buf,
                        w,
                        h,
                        avcx,
                        avcy,
                        19.5,
                        1.0,
                        0.0,
                        std::f32::consts::TAU,
                        [0x00, 0x00, 0x00, 0x24],
                    );
                } else {
                    let av_col = if self.in_private {
                        [0x4B, 0x3F, 0x8A, 0xFF]
                    } else {
                        pal.accent
                    };
                    fill_rounded_rect(buf, w, h, av, 20, av_col);
                    let init = if self.in_private {
                        "IP"
                    } else if self.profile_name.starts_with('W') {
                        "W"
                    } else {
                        "P"
                    };
                    let itw = measure_text_px(init, TextStyle::bold(13.0));
                    draw_text_rgba32(
                        buf,
                        w,
                        av.x + ((av.w - itw) / 2).max(2),
                        av.y + 12,
                        init,
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        TextStyle::bold(13.0),
                        av.x + av.w - 2,
                    );
                }
                let title = if self.in_private {
                    "InPrivate"
                } else {
                    self.profile_name.as_str()
                };
                draw_text_rgba32(
                    buf,
                    w,
                    frect.x + 64,
                    frect.y + 14,
                    title,
                    pal.text_primary,
                    TextStyle::bold(13.0),
                    frect.x + frect.w - 12,
                );
                let email_text = if self.in_private {
                    "Temporary private session"
                } else {
                    self.profile_email.as_str()
                };
                draw_text_rgba32(
                    buf,
                    w,
                    frect.x + 64,
                    frect.y + 34,
                    email_text,
                    pal.text_muted,
                    TextStyle::regular(10.5),
                    frect.x + frect.w - 12,
                );
                let sync_text = if self.in_private {
                    "Browsing privately"
                } else if self.profile_sync_enabled {
                    "Sync is on"
                } else {
                    "Sync is paused"
                };
                draw_text_rgba32(
                    buf,
                    w,
                    frect.x + 64,
                    frect.y + 52,
                    sync_text,
                    if self.profile_sync_enabled && !self.in_private {
                        pal.accent
                    } else {
                        pal.text_muted
                    },
                    TextStyle::regular(11.0),
                    frect.x + frect.w - 12,
                );
                draw_hline(buf, w, h, frect.x + 10, frect.y + 78, frect.w - 20, pal.border);

                for (cmd_id, ir) in &layout.profile_menu_items {
                    if self.hovered_target == EdgeHitTarget::ProfileMenuItem(*cmd_id) {
                        fill_rounded_rect(buf, w, h, *ir, 4, pal.toolbar_hover_bg);
                    }
                    let label = match *cmd_id {
                        IDM_PROFILE_TOGGLE_SYNC => {
                            if self.profile_sync_enabled {
                                "Pause sync"
                            } else {
                                "Turn on sync"
                            }
                        }
                        IDM_PROFILE_SWITCH => {
                            if self.profile_name == "Darcy Reed" {
                                "Switch to Work profile"
                            } else {
                                "Switch to Darcy Reed profile"
                            }
                        }
                        IDM_NEW_INPRIVATE => {
                            if self.in_private {
                                "Exit InPrivate mode"
                            } else {
                                "Browse in InPrivate"
                            }
                        }
                        _ => "Manage profile settings",
                    };
                    draw_text_rgba32(
                        buf,
                        w,
                        ir.x + 10,
                        ir.y + 6,
                        label,
                        pal.text_primary,
                        TextStyle::regular(11.5),
                        ir.x + ir.w - 8,
                    );
                }
            }
            Some(ActiveFlyout::SettingsMenu) => {
                fill_rounded_rect(buf, w, h, frect, 8, pal.card_bg);
                stroke_rounded_rect(buf, w, h, frect, 8, pal.border);
                let mut iy = frect.y + 4;
                for item in MENU_SETTINGS_ELLIPSIS {
                    if (item.flags & MF_SEPARATOR) != 0 {
                        let sep_y = iy + MENU_SEP_HEIGHT / 2;
                        if sep_y < frect.y + frect.h - 2 {
                            draw_hline(buf, w, h, frect.x + 10, sep_y, frect.w - 20, pal.border);
                        }
                        iy += MENU_SEP_HEIGHT;
                        continue;
                    }
                    let ir = PxRect {
                        x: frect.x + 4,
                        y: iy,
                        w: frect.w - 8,
                        h: MENU_ITEM_HEIGHT,
                    };
                    if ir.y + ir.h > frect.y + frect.h {
                        break;
                    }
                    if item.id != 0 && self.hovered_target == EdgeHitTarget::SettingsMenuItem(item.id)
                    {
                        fill_rounded_rect(buf, w, h, ir, 4, pal.toolbar_hover_bg);
                    }
                    let (label, shortcut) = match item.text.split_once('\t') {
                        Some((l, s)) => (l, Some(s)),
                        None => (item.text, None),
                    };
                    let display_label = if item.id == IDM_ZOOM_RESET {
                        format!("{label} ({}%)", self.zoom_percent)
                    } else {
                        label.to_string()
                    };
                    draw_theme_text_rgba32(
                        buf,
                        w,
                        ThemeEra::Win11WinUi3,
                        ControlState::Normal,
                        ir.x + 10,
                        ir.y + 6,
                        &display_label,
                        Some(pal.text_primary),
                        ir.x + ir.w - 76,
                    );
                    if let Some(sc) = shortcut {
                        let sc_w = measure_text_px(sc, TextStyle::regular(10.0));
                        draw_text_rgba32(
                            buf,
                            w,
                            (ir.x + ir.w - sc_w - 10).max(ir.x + 90),
                            ir.y + 7,
                            sc,
                            pal.text_muted,
                            TextStyle::regular(10.0),
                            ir.x + ir.w - 6,
                        );
                    } else if (item.flags & MF_POPUP) != 0 {
                        draw_text_rgba32(
                            buf,
                            w,
                            ir.x + ir.w - 18,
                            ir.y + 6,
                            ">",
                            pal.text_muted,
                            TextStyle::bold(11.0),
                            ir.x + ir.w - 4,
                        );
                    }
                    iy += MENU_ITEM_HEIGHT;
                }
                let _ = layout;
            }
            Some(flyout) => {
                if let Some(tree) = flyout.tree() {
                    fill_rounded_rect(buf, w, h, frect, 8, pal.card_bg);
                    stroke_rounded_rect(buf, w, h, frect, 8, pal.border);

                    // Flyout/dialog header strip.
                    let header = PxRect {
                        x: frect.x + 1,
                        y: frect.y + 1,
                        w: frect.w - 2,
                        h: DIALOG_HEADER_HEIGHT - 1,
                    };
                    fill_rounded_top_rect(buf, w, h, header, 7, pal.toolbar_bg);
                    draw_hline(
                        buf,
                        w,
                        h,
                        frect.x + 1,
                        frect.y + DIALOG_HEADER_HEIGHT - 1,
                        frect.w - 2,
                        pal.border,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        header.x + 10,
                        header.y + 7,
                        &tree.title,
                        pal.text_primary,
                        TextStyle::bold(12.0),
                        header.x + header.w - 10,
                    );

                    // Composite uxtheme-rendered RecompDialogTree client body.
                    let body_w = (frect.w - 2).max(1) as u32;
                    let body_h = (frect.h - DIALOG_HEADER_HEIGHT - 1).max(1) as u32;
                    let dlg_buf = tree.render_rgba32_themed(body_w, body_h, ThemeEra::Win11WinUi3);
                    blit_rgba32(
                        buf,
                        w,
                        h,
                        &dlg_buf,
                        body_w as usize,
                        body_h as usize,
                        frect.x + 1,
                        frect.y + DIALOG_HEADER_HEIGHT,
                    );

                    // Rich multi-row Downloads list + selected-item uxtheme ProgressBar.
                    if matches!(flyout, ActiveFlyout::Downloads(_)) {
                        let filtered = self.filtered_downloads();
                        if let Some(lv) = tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_DL_LIST)
                        {
                            let list_r = PxRect {
                                x: frect.x + 1 + lv.rect.x,
                                y: frect.y + DIALOG_HEADER_HEIGHT + lv.rect.y,
                                w: lv.rect.w,
                                h: lv.rect.h,
                            };
                            fill_rect_rgba(buf, w, h, list_r, pal.card_bg);
                            stroke_rect(buf, w, h, list_r, pal.border);
                            let mut ry = list_r.y + 4;
                            for (row_idx, (_, dl)) in filtered.iter().take(4).enumerate() {
                                let row_h = 26;
                                if ry + row_h > list_r.y + list_r.h - 2 {
                                    break;
                                }
                                let row_r = PxRect {
                                    x: list_r.x + 3,
                                    y: ry,
                                    w: list_r.w - 6,
                                    h: row_h,
                                };
                                if row_idx == self.selected_download_index {
                                    fill_rounded_rect(
                                        buf,
                                        w,
                                        h,
                                        row_r,
                                        4,
                                        [pal.accent[0], pal.accent[1], pal.accent[2], 0x36],
                                    );
                                }
                                draw_text_rgba32(
                                    buf,
                                    w,
                                    row_r.x + 6,
                                    row_r.y + 3,
                                    &dl.filename,
                                    pal.text_primary,
                                    TextStyle::bold(10.0),
                                    row_r.x + row_r.w - 6,
                                );
                                draw_text_rgba32(
                                    buf,
                                    w,
                                    row_r.x + 6,
                                    row_r.y + 14,
                                    &format!("{} ({}%)", dl.status.label(), dl.progress_pct()),
                                    pal.text_muted,
                                    TextStyle::regular(9.0),
                                    row_r.x + row_r.w - 6,
                                );
                                ry += row_h + 2;
                            }
                        }
                        if let Some(pb) = tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_DL_PROGRESS)
                        {
                            let pct = filtered
                                .get(self.selected_download_index)
                                .or_else(|| filtered.first())
                                .map(|(_, d)| d.progress_pct())
                                .unwrap_or(0);
                            draw_theme_background_rgba32(
                                buf,
                                w,
                                h,
                                ThemeEra::Win11WinUi3,
                                ThemePart::ProgressBar,
                                ControlState::Normal,
                                ThemeRect::new(
                                    frect.x + 1 + pb.rect.x,
                                    frect.y + DIALOG_HEADER_HEIGHT + pb.rect.y,
                                    pb.rect.w,
                                    pb.rect.h,
                                ),
                                None,
                                pct,
                            );
                        }
                    }

                    // Rich multi-row History list overlay inside History flyout.
                    if matches!(flyout, ActiveFlyout::History(_)) {
                        let filtered = self.filtered_history();
                        if let Some(lv) = tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_HIST_LIST)
                        {
                            let list_r = PxRect {
                                x: frect.x + 1 + lv.rect.x,
                                y: frect.y + DIALOG_HEADER_HEIGHT + lv.rect.y,
                                w: lv.rect.w,
                                h: lv.rect.h,
                            };
                            fill_rect_rgba(buf, w, h, list_r, pal.card_bg);
                            stroke_rect(buf, w, h, list_r, pal.border);
                            let mut ry = list_r.y + 4;
                            for (row_idx, (_, rec)) in filtered.iter().take(5).enumerate() {
                                let row_h = 26;
                                if ry + row_h > list_r.y + list_r.h - 2 {
                                    break;
                                }
                                let row_r = PxRect {
                                    x: list_r.x + 3,
                                    y: ry,
                                    w: list_r.w - 6,
                                    h: row_h,
                                };
                                if row_idx == self.selected_history_index {
                                    fill_rounded_rect(
                                        buf,
                                        w,
                                        h,
                                        row_r,
                                        4,
                                        [pal.accent[0], pal.accent[1], pal.accent[2], 0x36],
                                    );
                                }
                                draw_text_rgba32(
                                    buf,
                                    w,
                                    row_r.x + 6,
                                    row_r.y + 3,
                                    &rec.title,
                                    pal.text_primary,
                                    TextStyle::bold(10.0),
                                    row_r.x + row_r.w - 6,
                                );
                                draw_text_rgba32(
                                    buf,
                                    w,
                                    row_r.x + 6,
                                    row_r.y + 14,
                                    &format!("{} | {}", rec.timestamp, rec.url),
                                    pal.text_muted,
                                    TextStyle::regular(9.0),
                                    row_r.x + row_r.w - 6,
                                );
                                ry += row_h + 2;
                            }
                        }
                    }
                }
            }
            None => {}
        }
    }
}

// ---------------------------------------------------------------------------
// URL Classification, Omnibox Resolution, and Palette Helpers
// ---------------------------------------------------------------------------

pub fn resolve_omnibox_input(input: &str, engine: SearchEngine) -> String {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return "edge://newtab".to_string();
    }
    if trimmed.starts_with("edge://")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("view-source:")
    {
        return trimmed.to_string();
    }
    if !trimmed.contains(' ') && trimmed.contains('.') {
        return format!("https://{trimmed}");
    }
    engine.build_query_url(trimmed)
}

pub fn classify_url(url: &str) -> (String, EdgePageKind, bool, [u8; 4]) {
    let lower = url.to_ascii_lowercase();
    if lower == "edge://newtab" || lower.is_empty() {
        return (
            "New tab".to_string(),
            EdgePageKind::NewTab,
            true,
            [0x00, 0x78, 0xD4, 0xFF],
        );
    }
    if lower.starts_with("edge://settings") {
        return (
            "Settings".to_string(),
            EdgePageKind::Settings,
            true,
            [0x00, 0x67, 0xC0, 0xFF],
        );
    }
    if lower.starts_with("edge://downloads") {
        return (
            "Downloads".to_string(),
            EdgePageKind::Downloads,
            true,
            [0x10, 0x7C, 0x10, 0xFF],
        );
    }
    if lower.starts_with("edge://history") {
        return (
            "History".to_string(),
            EdgePageKind::History,
            true,
            [0x5C, 0x2D, 0x91, 0xFF],
        );
    }
    if lower.starts_with("edge://extensions") {
        return (
            "Extensions".to_string(),
            EdgePageKind::Extensions,
            true,
            [0x00, 0x82, 0x72, 0xFF],
        );
    }
    if lower.starts_with("edge://version") || lower.starts_with("edge://about") {
        return (
            "About Microsoft Edge".to_string(),
            EdgePageKind::About,
            true,
            [0x00, 0x78, 0xD4, 0xFF],
        );
    }

    let is_secure = lower.starts_with("https://") || lower.starts_with("edge://");
    let host = url
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_start_matches("view-source:")
        .split('/')
        .next()
        .unwrap_or("Web page");
    let title = if host.is_empty() {
        "Web page".to_string()
    } else {
        host.to_string()
    };
    (title, EdgePageKind::WebDocument, is_secure, [0x00, 0x78, 0xD4, 0xFF])
}

fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

struct EdgePalette {
    window_bg: [u8; 4],
    tab_strip_left: [u8; 4],
    tab_strip_right: [u8; 4],
    active_tab_bg: [u8; 4],
    inactive_tab_bg: [u8; 4],
    tab_hover_bg: [u8; 4],
    toolbar_bg: [u8; 4],
    toolbar_btn_bg: [u8; 4],
    toolbar_hover_bg: [u8; 4],
    close_hover_bg: [u8; 4],
    omnibox_bg: [u8; 4],
    chip_bg: [u8; 4],
    content_bg: [u8; 4],
    card_bg: [u8; 4],
    border: [u8; 4],
    accent: [u8; 4],
    text_primary: [u8; 4],
    text_muted: [u8; 4],
}

impl EdgePalette {
    fn for_mode(dark: bool, in_private: bool, mica: bool) -> Self {
        if in_private {
            Self {
                window_bg: [0x1F, 0x1D, 0x2B, 0xFF],
                tab_strip_left: [0x24, 0x1E, 0x38, 0xFF],
                tab_strip_right: [0x1D, 0x22, 0x35, 0xFF],
                active_tab_bg: [0x33, 0x31, 0x42, 0xFF],
                inactive_tab_bg: [0x26, 0x24, 0x34, 0xFF],
                tab_hover_bg: [0x3B, 0x38, 0x4E, 0xFF],
                toolbar_bg: [0x33, 0x31, 0x42, 0xFF],
                toolbar_btn_bg: [0x3D, 0x3B, 0x4E, 0xFF],
                toolbar_hover_bg: [0x4B, 0x48, 0x60, 0xFF],
                close_hover_bg: [0x58, 0x54, 0x6E, 0xFF],
                omnibox_bg: [0x22, 0x20, 0x2E, 0xFF],
                chip_bg: [0x3C, 0x3A, 0x4D, 0xFF],
                content_bg: [0x1B, 0x1A, 0x24, 0xFF],
                card_bg: [0x29, 0x28, 0x36, 0xFF],
                border: [0x47, 0x45, 0x5B, 0xFF],
                accent: [0x76, 0xB9, 0xED, 0xFF],
                text_primary: [0xF3, 0xF3, 0xF8, 0xFF],
                text_muted: [0xB4, 0xB2, 0xC6, 0xFF],
            }
        } else if dark {
            Self {
                window_bg: [0x20, 0x20, 0x20, 0xFF],
                tab_strip_left: if mica { [0x23, 0x27, 0x2F, 0xFF] } else { [0x1E, 0x1E, 0x1E, 0xFF] },
                tab_strip_right: if mica { [0x28, 0x25, 0x2E, 0xFF] } else { [0x1E, 0x1E, 0x1E, 0xFF] },
                active_tab_bg: [0x3B, 0x3B, 0x3B, 0xFF],
                inactive_tab_bg: [0x2B, 0x2B, 0x2B, 0xFF],
                tab_hover_bg: [0x36, 0x36, 0x36, 0xFF],
                toolbar_bg: [0x3B, 0x3B, 0x3B, 0xFF],
                toolbar_btn_bg: [0x45, 0x45, 0x45, 0xFF],
                toolbar_hover_bg: [0x52, 0x52, 0x52, 0xFF],
                close_hover_bg: [0x5E, 0x5E, 0x5E, 0xFF],
                omnibox_bg: [0x2B, 0x2B, 0x2B, 0xFF],
                chip_bg: [0x44, 0x44, 0x44, 0xFF],
                content_bg: [0x1F, 0x1F, 0x1F, 0xFF],
                card_bg: [0x2D, 0x2D, 0x2D, 0xFF],
                border: [0x4D, 0x4D, 0x4D, 0xFF],
                accent: [0x60, 0xCD, 0xFF, 0xFF],
                text_primary: [0xF5, 0xF5, 0xF5, 0xFF],
                text_muted: [0xA8, 0xA8, 0xA8, 0xFF],
            }
        } else {
            Self {
                window_bg: [0xF3, 0xF3, 0xF3, 0xFF],
                tab_strip_left: if mica { [0xE6, 0xEE, 0xF8, 0xFF] } else { [0xE8, 0xE8, 0xE8, 0xFF] },
                tab_strip_right: if mica { [0xEC, 0xE9, 0xF5, 0xFF] } else { [0xE8, 0xE8, 0xE8, 0xFF] },
                active_tab_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                inactive_tab_bg: [0xDE, 0xE5, 0xEE, 0xFF],
                tab_hover_bg: [0xEA, 0xF0, 0xF7, 0xFF],
                toolbar_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                toolbar_btn_bg: [0xF3, 0xF4, 0xF6, 0xFF],
                toolbar_hover_bg: [0xE5, 0xE9, 0xF0, 0xFF],
                close_hover_bg: [0xD4, 0xDA, 0xE2, 0xFF],
                omnibox_bg: [0xF3, 0xF5, 0xF8, 0xFF],
                chip_bg: [0xF3, 0xF4, 0xF6, 0xFF],
                content_bg: [0xF7, 0xF9, 0xFC, 0xFF],
                card_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                border: [0xDC, 0xE0, 0xE6, 0xFF],
                accent: [0x00, 0x67, 0xC0, 0xFF],
                text_primary: [0x1B, 0x1B, 0x1B, 0xFF],
                text_muted: [0x61, 0x61, 0x61, 0xFF],
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Low-level Safe Software Rasterization Primitives
// ---------------------------------------------------------------------------

fn to_theme_rect(r: PxRect) -> ThemeRect {
    ThemeRect::new(r.x, r.y, r.w, r.h)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ToolbarIconKind {
    Back,
    Forward,
    Reload,
    Home,
    Favorites,
    History,
    Downloads,
    MoreMenu,
}

#[allow(clippy::too_many_arguments)]
fn draw_toolbar_icon_btn(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    icon: ToolbarIconKind,
    enabled: bool,
    active: bool,
    pal: &EdgePalette,
) {
    let state = if !enabled {
        ControlState::Disabled
    } else if active {
        ControlState::Pressed
    } else {
        ControlState::Normal
    };
    draw_theme_background_rgba32(
        buf,
        w,
        h,
        ThemeEra::Win11WinUi3,
        ThemePart::Button,
        state,
        to_theme_rect(r),
        None,
        0,
    );
    let bg = if active {
        pal.accent
    } else {
        pal.toolbar_btn_bg
    };
    fill_sdf_rounded_rect(buf, w, h, r, 14.0, bg);
    let fg = if active {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else if enabled {
        pal.text_primary
    } else {
        pal.text_muted
    };
    let cx = r.x as f32 + r.w as f32 * 0.5;
    let cy = r.y as f32 + r.h as f32 * 0.5;
    match icon {
        ToolbarIconKind::Back => draw_arrow_icon(buf, w, h, cx, cy, true, fg),
        ToolbarIconKind::Forward => draw_arrow_icon(buf, w, h, cx, cy, false, fg),
        ToolbarIconKind::Reload => draw_reload_icon(buf, w, h, cx, cy, fg),
        ToolbarIconKind::Home => {
            draw_aa_line(buf, w, h, cx - 5.2, cy - 0.5, cx, cy - 5.4, 1.5, fg);
            draw_aa_line(buf, w, h, cx, cy - 5.4, cx + 5.2, cy - 0.5, 1.5, fg);
            draw_aa_line(buf, w, h, cx - 3.6, cy - 1.0, cx - 3.6, cy + 4.8, 1.5, fg);
            draw_aa_line(buf, w, h, cx + 3.6, cy - 1.0, cx + 3.6, cy + 4.8, 1.5, fg);
            draw_aa_line(buf, w, h, cx - 3.6, cy + 4.8, cx + 3.6, cy + 4.8, 1.5, fg);
        }
        ToolbarIconKind::Favorites => draw_star_icon(buf, w, h, cx, cy, 5.6, fg, active),
        ToolbarIconKind::History => {
            draw_aa_arc(buf, w, h, cx, cy, 5.2, 1.4, 0.0, std::f32::consts::TAU, fg);
            draw_aa_line(buf, w, h, cx, cy - 3.2, cx, cy, 1.35, fg);
            draw_aa_line(buf, w, h, cx, cy, cx + 2.8, cy + 1.4, 1.35, fg);
        }
        ToolbarIconKind::Downloads => {
            draw_aa_line(buf, w, h, cx, cy - 5.0, cx, cy + 2.6, 1.5, fg);
            draw_aa_line(buf, w, h, cx - 3.4, cy - 0.8, cx, cy + 2.8, 1.5, fg);
            draw_aa_line(buf, w, h, cx + 3.4, cy - 0.8, cx, cy + 2.8, 1.5, fg);
            draw_aa_line(buf, w, h, cx - 4.8, cy + 5.2, cx + 4.8, cy + 5.2, 1.5, fg);
        }
        ToolbarIconKind::MoreMenu => {
            for dx in [-4.6_f32, 0.0, 4.6] {
                fill_aa_circle(buf, w, h, cx + dx, cy, 1.35, fg);
            }
        }
    }
}

fn draw_caption_buttons(
    buf: &mut [u8],
    w: usize,
    h: usize,
    layout: &EdgeLayout,
    fg: [u8; 4],
) {
    let min_cx = layout.caption_min.x as f32 + layout.caption_min.w as f32 * 0.5;
    let min_cy = layout.caption_min.y as f32 + layout.caption_min.h as f32 * 0.5;
    draw_aa_line(buf, w, h, min_cx - 5.0, min_cy + 1.0, min_cx + 5.0, min_cy + 1.0, 1.2, fg);

    let max_cx = layout.caption_max.x as f32 + layout.caption_max.w as f32 * 0.5;
    let max_cy = layout.caption_max.y as f32 + layout.caption_max.h as f32 * 0.5;
    let max_box = PxRect {
        x: (max_cx - 4.5).round() as i32,
        y: (max_cy - 4.5).round() as i32,
        w: 9,
        h: 9,
    };
    stroke_sdf_rounded_rect(buf, w, h, max_box, 1.2, 1.15, fg);

    let cls_cx = layout.caption_close.x as f32 + layout.caption_close.w as f32 * 0.5;
    let cls_cy = layout.caption_close.y as f32 + layout.caption_close.h as f32 * 0.5;
    draw_aa_line(buf, w, h, cls_cx - 4.5, cls_cy - 4.5, cls_cx + 4.5, cls_cy + 4.5, 1.25, fg);
    draw_aa_line(buf, w, h, cls_cx + 4.5, cls_cy - 4.5, cls_cx - 4.5, cls_cy + 4.5, 1.25, fg);
}

fn fill_sdf_rounded_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, radius: f32, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 || color[3] == 0 {
        return;
    }
    fill_rounded_rect_sdf_rgba32(
        buf,
        w as u32,
        h as u32,
        SdfRect::new(r.x, r.y, r.w, r.h),
        CornerRadii::uniform(radius),
        SdfRgba::new(color[0], color[1], color[2], color[3]),
    );
}

fn stroke_sdf_rounded_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: f32,
    thickness: f32,
    color: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 || thickness <= 0.0 || color[3] == 0 {
        return;
    }
    stroke_rounded_rect_sdf_rgba32(
        buf,
        w as u32,
        h as u32,
        SdfRect::new(r.x, r.y, r.w, r.h),
        CornerRadii::uniform(radius),
        thickness,
        SdfRgba::new(color[0], color[1], color[2], color[3]),
    );
}

#[inline]
fn blend_pixel_cov(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, color: [u8; 4], cov: f32) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let sa = (color[3] as f32 / 255.0) * cov.clamp(0.0, 1.0);
    if sa <= 0.0 {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if sa >= 1.0 {
        buf[idx] = color[0];
        buf[idx + 1] = color[1];
        buf[idx + 2] = color[2];
        buf[idx + 3] = 255;
        return;
    }
    let inv = 1.0 - sa;
    buf[idx] = (color[0] as f32 * sa + buf[idx] as f32 * inv + 0.5) as u8;
    buf[idx + 1] = (color[1] as f32 * sa + buf[idx + 1] as f32 * inv + 0.5) as u8;
    buf[idx + 2] = (color[2] as f32 * sa + buf[idx + 2] as f32 * inv + 0.5) as u8;
    buf[idx + 3] = 255;
}

fn fill_aa_circle(buf: &mut [u8], w: usize, h: usize, cx: f32, cy: f32, radius: f32, color: [u8; 4]) {
    let min_x = (cx - radius - 1.0).floor() as i32;
    let max_x = (cx + radius + 1.0).ceil() as i32;
    let min_y = (cy - radius - 1.0).floor() as i32;
    let max_y = (cy + radius + 1.0).ceil() as i32;
    for y in min_y..=max_y {
        let dy = y as f32 + 0.5 - cy;
        for x in min_x..=max_x {
            let dx = x as f32 + 0.5 - cx;
            let dist = (dx * dx + dy * dy).sqrt() - radius;
            let cov = (0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_cov(buf, w, h, x, y, color, cov);
            }
        }
    }
}

fn fill_aa_circle_avatar(buf: &mut [u8], w: usize, h: usize, cx: f32, cy: f32, radius: f32) {
    if radius <= 0.0 {
        return;
    }
    let min_x = (cx - radius - 1.0).floor() as i32;
    let max_x = (cx + radius + 1.0).ceil() as i32;
    let min_y = (cy - radius - 1.0).floor() as i32;
    let max_y = (cy + radius + 1.0).ceil() as i32;
    let inv_diam = 0.5 / radius;
    for y in min_y..=max_y {
        let dy = y as f32 + 0.5 - cy;
        let v = (dy * inv_diam + 0.5).clamp(0.0, 1.0);
        for x in min_x..=max_x {
            let dx = x as f32 + 0.5 - cx;
            let dist = (dx * dx + dy * dy).sqrt() - radius;
            let cov = (0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                let u = (dx * inv_diam + 0.5).clamp(0.0, 1.0);
                let (r, g, b) = crate::ported::user_avatar::sample_user_avatar_rgb(u, v);
                blend_pixel_cov(buf, w, h, x, y, [r, g, b, 255], cov);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_line(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    thickness: f32,
    color: [u8; 4],
) {
    let half_t = thickness * 0.5;
    let pad = half_t + 1.5;
    let min_x = (x0.min(x1) - pad).floor() as i32;
    let max_x = (x0.max(x1) + pad).ceil() as i32;
    let min_y = (y0.min(y1) - pad).floor() as i32;
    let max_y = (y0.max(y1) + pad).ceil() as i32;
    let vx = x1 - x0;
    let vy = y1 - y0;
    let len2 = vx * vx + vy * vy;
    for y in min_y..=max_y {
        let py = y as f32 + 0.5;
        for x in min_x..=max_x {
            let px = x as f32 + 0.5;
            let t = if len2 > 1e-6 {
                (((px - x0) * vx + (py - y0) * vy) / len2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let dx = px - (x0 + t * vx);
            let dy = py - (y0 + t * vy);
            let dist = (dx * dx + dy * dy).sqrt() - half_t;
            let cov = (0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_cov(buf, w, h, x, y, color, cov);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_arc(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: f32,
    cy: f32,
    radius: f32,
    thickness: f32,
    start_rad: f32,
    sweep_rad: f32,
    color: [u8; 4],
) {
    let half_t = thickness * 0.5;
    let pad = radius + half_t + 1.5;
    let min_x = (cx - pad).floor() as i32;
    let max_x = (cx + pad).ceil() as i32;
    let min_y = (cy - pad).floor() as i32;
    let max_y = (cy + pad).ceil() as i32;
    let full_circle = sweep_rad >= std::f32::consts::TAU - 1e-4;
    for y in min_y..=max_y {
        let dy = y as f32 + 0.5 - cy;
        for x in min_x..=max_x {
            let dx = x as f32 + 0.5 - cx;
            let r = (dx * dx + dy * dy).sqrt();
            let ring_dist = (r - radius).abs() - half_t;
            if ring_dist > 1.0 {
                continue;
            }
            if !full_circle {
                let mut ang = dy.atan2(dx) - start_rad;
                ang = ang.rem_euclid(std::f32::consts::TAU);
                if ang > sweep_rad {
                    continue;
                }
            }
            let cov = (0.5 - ring_dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_cov(buf, w, h, x, y, color, cov);
            }
        }
    }
}

fn draw_arrow_icon(buf: &mut [u8], w: usize, h: usize, cx: f32, cy: f32, left: bool, color: [u8; 4]) {
    let dir = if left { -1.0_f32 } else { 1.0_f32 };
    let tip_x = cx + dir * 5.0;
    let tail_x = cx - dir * 5.0;
    draw_aa_line(buf, w, h, tail_x, cy, tip_x, cy, 1.5, color);
    draw_aa_line(buf, w, h, tip_x, cy, tip_x - dir * 3.8, cy - 3.8, 1.5, color);
    draw_aa_line(buf, w, h, tip_x, cy, tip_x - dir * 3.8, cy + 3.8, 1.5, color);
}

fn draw_reload_icon(buf: &mut [u8], w: usize, h: usize, cx: f32, cy: f32, color: [u8; 4]) {
    let r = 5.2_f32;
    let start = -0.55_f32;
    let sweep = std::f32::consts::TAU * 0.78;
    draw_aa_arc(buf, w, h, cx, cy, r, 1.5, start, sweep, color);
    let tip_x = cx + r * start.cos();
    let tip_y = cy + r * start.sin();
    draw_aa_line(buf, w, h, tip_x, tip_y, tip_x - 3.5, tip_y - 0.2, 1.5, color);
    draw_aa_line(buf, w, h, tip_x, tip_y, tip_x + 0.3, tip_y - 3.5, 1.5, color);
}

fn draw_padlock_icon(buf: &mut [u8], w: usize, h: usize, cx: f32, cy: f32, color: [u8; 4]) {
    draw_aa_arc(
        buf,
        w,
        h,
        cx,
        cy - 2.3,
        2.7,
        1.35,
        std::f32::consts::PI,
        std::f32::consts::PI,
        color,
    );
    draw_aa_line(buf, w, h, cx - 2.7, cy - 2.3, cx - 2.7, cy - 0.2, 1.35, color);
    draw_aa_line(buf, w, h, cx + 2.7, cy - 2.3, cx + 2.7, cy - 0.2, 1.35, color);
    let body = PxRect {
        x: cx as i32 - 4,
        y: cy as i32 - 1,
        w: 9,
        h: 7,
    };
    fill_sdf_rounded_rect(buf, w, h, body, 1.8, color);
    fill_aa_circle(buf, w, h, cx, cy + 2.3, 1.0, [0xFF, 0xFF, 0xFF, 0xD8]);
}

#[allow(clippy::too_many_arguments)]
fn draw_star_icon(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: f32,
    cy: f32,
    outer_r: f32,
    color: [u8; 4],
    filled: bool,
) {
    let inner_r = outer_r * 0.44;
    let mut pts = [(0.0_f32, 0.0_f32); 10];
    for (i, pt) in pts.iter_mut().enumerate() {
        let angle = -std::f32::consts::FRAC_PI_2 + (i as f32) * (std::f32::consts::PI / 5.0);
        let r = if i % 2 == 0 { outer_r } else { inner_r };
        *pt = (cx + r * angle.cos(), cy + r * angle.sin());
    }
    if filled {
        let min_x = (cx - outer_r - 1.0).floor() as i32;
        let max_x = (cx + outer_r + 1.0).ceil() as i32;
        let min_y = (cy - outer_r - 1.0).floor() as i32;
        let max_y = (cy + outer_r + 1.0).ceil() as i32;
        for py in min_y..=max_y {
            for px in min_x..=max_x {
                let mut hits = 0u32;
                for sy in [0.25_f32, 0.75] {
                    for sx in [0.25_f32, 0.75] {
                        if point_in_poly(px as f32 + sx, py as f32 + sy, &pts) {
                            hits += 1;
                        }
                    }
                }
                if hits > 0 {
                    blend_pixel_cov(buf, w, h, px, py, color, hits as f32 * 0.25);
                }
            }
        }
    }
    for i in 0..10 {
        let (x0, y0) = pts[i];
        let (x1, y1) = pts[(i + 1) % 10];
        draw_aa_line(buf, w, h, x0, y0, x1, y1, 1.15, color);
    }
}

fn point_in_poly(px: f32, py: f32, pts: &[(f32, f32)]) -> bool {
    let mut inside = false;
    let n = pts.len();
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = pts[i];
        let (xj, yj) = pts[j];
        if ((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) + 1e-6) + xi) {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn draw_site_icon_for_favorite(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: f32,
    cy: f32,
    scale: f32,
    fav: &FavoriteItem,
) {
    let s = scale.max(0.35);
    let url_lc = fav.url.to_ascii_lowercase();
    let title_lc = fav.title.to_ascii_lowercase();

    if url_lc.contains("github") || title_lc.contains("github") {
        // Dark slate circular badge with white Octocat silhouette + blue spark
        let r = 12.6 * s;
        fill_aa_circle(buf, w, h, cx, cy, r, [0x24, 0x29, 0x2F, 0xFF]);
        draw_aa_arc(
            buf,
            w,
            h,
            cx,
            cy,
            r - 0.5 * s,
            1.0 * s,
            0.0,
            std::f32::consts::TAU,
            [0x44, 0x4D, 0x56, 0xFF],
        );
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        fill_aa_circle(buf, w, h, cx, cy - 1.2 * s, 5.4 * s, white);
        fill_aa_circle(buf, w, h, cx - 4.0 * s, cy - 5.0 * s, 2.1 * s, white);
        fill_aa_circle(buf, w, h, cx + 4.0 * s, cy - 5.0 * s, 2.1 * s, white);
        fill_aa_circle(buf, w, h, cx, cy + 6.0 * s, 5.0 * s, white);
        draw_aa_line(buf, w, h, cx - 3.0 * s, cy + 6.2 * s, cx - 7.2 * s, cy + 4.0 * s, 1.9 * s, white);
        draw_aa_line(buf, w, h, cx - 7.2 * s, cy + 4.0 * s, cx - 8.4 * s, cy + 2.0 * s, 1.5 * s, white);
        if s >= 0.7 {
            fill_aa_circle(buf, w, h, cx - 2.0 * s, cy - 1.5 * s, 1.1 * s, [0x24, 0x29, 0x2F, 0xFF]);
            fill_aa_circle(buf, w, h, cx + 2.0 * s, cy - 1.5 * s, 1.1 * s, [0x24, 0x29, 0x2F, 0xFF]);
            fill_aa_circle(buf, w, h, cx + 8.2 * s, cy - 7.4 * s, 1.9 * s, [0x58, 0xA6, 0xFF, 0xFF]);
        }
    } else if url_lc.contains("msn.com") || title_lc == "msn" {
        // Colorful 4-wing MSN butterfly icon
        fill_aa_circle(buf, w, h, cx - 5.0 * s, cy - 3.6 * s, 5.6 * s, [0xF2, 0x50, 0x22, 0xFF]);
        fill_aa_circle(buf, w, h, cx + 5.0 * s, cy - 3.6 * s, 5.6 * s, [0x7F, 0xBA, 0x00, 0xFF]);
        fill_aa_circle(buf, w, h, cx - 4.2 * s, cy + 4.2 * s, 4.6 * s, [0x00, 0xA4, 0xEF, 0xFF]);
        fill_aa_circle(buf, w, h, cx + 4.2 * s, cy + 4.2 * s, 4.6 * s, [0xFF, 0xB9, 0x00, 0xFF]);
        fill_aa_circle(buf, w, h, cx - 5.4 * s, cy - 4.2 * s, 2.0 * s, [0xFF, 0xFF, 0xFF, 0x48]);
        fill_aa_circle(buf, w, h, cx + 5.4 * s, cy - 4.2 * s, 2.0 * s, [0xFF, 0xFF, 0xFF, 0x48]);
        draw_aa_line(buf, w, h, cx, cy - 5.5 * s, cx, cy + 6.2 * s, (2.1 * s).max(1.2), [0x1F, 0x29, 0x37, 0xFF]);
        fill_aa_circle(buf, w, h, cx, cy - 5.5 * s, 1.4 * s, [0x1F, 0x29, 0x37, 0xFF]);
    } else if url_lc.contains("docs")
        || url_lc.contains("mozilla")
        || url_lc.contains("learn.microsoft")
        || title_lc.contains("docs")
    {
        // Crisp document/book icon with folded dog-ear corner and blue header
        let pw = (18.0 * s).round().max(8.0) as i32;
        let ph = (22.0 * s).round().max(10.0) as i32;
        let page = PxRect {
            x: (cx - pw as f32 * 0.5).round() as i32,
            y: (cy - ph as f32 * 0.5).round() as i32,
            w: pw,
            h: ph,
        };
        fill_sdf_rounded_rect(buf, w, h, page, (2.5 * s).max(1.2), [0xFF, 0xFF, 0xFF, 0xFF]);
        stroke_sdf_rounded_rect(buf, w, h, page, (2.5 * s).max(1.2), (1.3 * s).max(0.9), [0x02, 0x84, 0xC7, 0xFF]);
        let fold = (5.8 * s).round().max(3.0) as i32;
        let fold_r = PxRect {
            x: page.x + page.w - fold - 1,
            y: page.y + 1,
            w: fold,
            h: fold,
        };
        fill_sdf_rounded_rect(buf, w, h, fold_r, (1.4 * s).max(0.8), [0x38, 0xBD, 0xF8, 0xFF]);
        let lx0 = page.x as f32 + 3.2 * s;
        let lx1 = (page.x + page.w) as f32 - 3.2 * s;
        let lx_short = page.x as f32 + (pw as f32 - fold as f32 - 2.8 * s).max(4.8 * s);
        draw_aa_line(buf, w, h, lx0, page.y as f32 + 5.4 * s, lx_short, page.y as f32 + 5.4 * s, (1.9 * s).max(1.1), [0x00, 0x67, 0xC0, 0xFF]);
        draw_aa_line(buf, w, h, lx0, page.y as f32 + 10.2 * s, lx1, page.y as f32 + 10.2 * s, (1.4 * s).max(1.0), [0x02, 0x84, 0xC7, 0xFF]);
        draw_aa_line(buf, w, h, lx0, page.y as f32 + 14.2 * s, lx1 - 1.5 * s, page.y as f32 + 14.2 * s, (1.4 * s).max(1.0), [0x64, 0x74, 0x8B, 0xFF]);
        draw_aa_line(buf, w, h, lx0, page.y as f32 + 18.0 * s, lx1 - 3.6 * s, page.y as f32 + 18.0 * s, (1.4 * s).max(1.0), [0x94, 0xA3, 0xB8, 0xFF]);
    } else if url_lc.contains("bing.com") || title_lc == "bing" {
        // Teal/cyan Bing ribbon emblem
        let r = 12.2 * s;
        fill_aa_circle(buf, w, h, cx, cy, r, [0x00, 0x83, 0x73, 0xFF]);
        fill_aa_circle(buf, w, h, cx + 2.4 * s, cy + 2.2 * s, r * 0.65, [0x00, 0xB4, 0xD8, 0xFF]);
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        draw_aa_line(buf, w, h, cx - 3.4 * s, cy - 6.0 * s, cx - 3.4 * s, cy + 5.8 * s, (2.6 * s).max(1.3), white);
        draw_aa_line(buf, w, h, cx - 3.0 * s, cy + 5.4 * s, cx + 4.8 * s, cy + 1.4 * s, (2.4 * s).max(1.2), white);
        draw_aa_line(buf, w, h, cx + 4.8 * s, cy + 1.4 * s, cx + 0.6 * s, cy - 1.4 * s, (2.2 * s).max(1.1), [0x50, 0xE6, 0xFF, 0xFF]);
    } else if url_lc.contains("office.com") || title_lc.contains("365") || title_lc.contains("office") {
        // Coral-orange/amber Microsoft 365 Fluent ribbon emblem
        let r = 12.2 * s;
        fill_aa_circle(buf, w, h, cx, cy, r, [0xD8, 0x3B, 0x01, 0xFF]);
        fill_aa_circle(buf, w, h, cx + 3.0 * s, cy - 3.0 * s, r * 0.56, [0xFF, 0x8C, 0x00, 0xFF]);
        fill_aa_circle(buf, w, h, cx - 2.6 * s, cy + 3.2 * s, r * 0.48, [0xEB, 0x3C, 0x00, 0xFF]);
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        draw_aa_arc(buf, w, h, cx, cy, 5.4 * s, (2.2 * s).max(1.2), -2.4, 4.6, white);
        fill_aa_circle(buf, w, h, cx + 4.4 * s, cy + 3.6 * s, 2.0 * s, [0xFF, 0xB9, 0x00, 0xFF]);
    } else {
        // Multi-color vibeOS / generic globe + 4-pane window emblem
        let r = 12.6 * s;
        fill_aa_circle(buf, w, h, cx, cy, r, fav.badge_color);
        fill_aa_circle(buf, w, h, cx - 2.0 * s, cy - 2.0 * s, r * 0.72, [0x00, 0xA4, 0xEF, 0xFF]);
        fill_aa_circle(buf, w, h, cx + 2.8 * s, cy + 2.8 * s, r * 0.54, [0x0D, 0x94, 0x88, 0xFF]);
        let grid = [0xFF, 0xFF, 0xFF, 0xA8];
        draw_aa_line(buf, w, h, cx - r * 0.82, cy, cx + r * 0.82, cy, 1.0 * s, grid);
        draw_aa_arc(buf, w, h, cx, cy, r * 0.6, 1.0 * s, -0.9, 1.8, grid);
        draw_aa_arc(buf, w, h, cx, cy, r * 0.6, 1.0 * s, std::f32::consts::PI - 0.9, 1.8, grid);
        let pane = (4.0 * s).round().max(2.0) as i32;
        let gap = (1.5 * s).round().max(1.0) as i32;
        let ox = cx.round() as i32;
        let oy = cy.round() as i32;
        let pr = (1.0 * s).max(0.6);
        fill_sdf_rounded_rect(buf, w, h, PxRect { x: ox - pane - gap / 2, y: oy - pane - gap / 2, w: pane, h: pane }, pr, [0xFF, 0xFF, 0xFF, 0xFF]);
        fill_sdf_rounded_rect(buf, w, h, PxRect { x: ox + (gap + 1) / 2, y: oy - pane - gap / 2, w: pane, h: pane }, pr, [0xE0, 0xF7, 0xFF, 0xFF]);
        fill_sdf_rounded_rect(buf, w, h, PxRect { x: ox - pane - gap / 2, y: oy + (gap + 1) / 2, w: pane, h: pane }, pr, [0xD6, 0xF5, 0xEA, 0xFF]);
        fill_sdf_rounded_rect(buf, w, h, PxRect { x: ox + (gap + 1) / 2, y: oy + (gap + 1) / 2, w: pane, h: pane }, pr, [0xFF, 0xFF, 0xFF, 0xFF]);
    }
}

fn blend_pixel(buf: &mut [u8], idx: usize, color: [u8; 4]) {
    let a = color[3] as u32;
    if a == 255 {
        buf[idx..idx + 4].copy_from_slice(&color);
    } else if a > 0 {
        let inv = 255 - a;
        buf[idx] = ((color[0] as u32 * a + buf[idx] as u32 * inv) / 255) as u8;
        buf[idx + 1] = ((color[1] as u32 * a + buf[idx + 1] as u32 * inv) / 255) as u8;
        buf[idx + 2] = ((color[2] as u32 * a + buf[idx + 2] as u32 * inv) / 255) as u8;
        buf[idx + 3] = 255;
    }
}

fn fill_rect_rgba(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            blend_pixel(buf, row + px * 4, color);
        }
    }
}

fn draw_mica_strip(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    left: [u8; 4],
    right: [u8; 4],
) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    let span = (x1.saturating_sub(x0)).max(1);
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let t = ((px - x0) * 255) / span;
            let inv = 255 - t;
            let c = [
                ((left[0] as usize * inv + right[0] as usize * t) / 255) as u8,
                ((left[1] as usize * inv + right[1] as usize * t) / 255) as u8,
                ((left[2] as usize * inv + right[2] as usize * t) / 255) as u8,
                255,
            ];
            buf[row + px * 4..row + px * 4 + 4].copy_from_slice(&c);
        }
    }
}

fn fill_rounded_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, radius: i32, color: [u8; 4]) {
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let r2 = rad * rad;

    for py in y0..y1 {
        let dy_top = (r.y + rad - py).max(0);
        let dy_bot = (py - (r.y + r.h - 1 - rad)).max(0);
        let dy = dy_top.max(dy_bot);
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            if dy > 0 {
                let dx_left = (r.x + rad - px).max(0);
                let dx_right = (px - (r.x + r.w - 1 - rad)).max(0);
                let dx = dx_left.max(dx_right);
                if dx * dx + dy * dy > r2 {
                    continue;
                }
            }
            blend_pixel(buf, row + (px as usize) * 4, color);
        }
    }
}

fn fill_rounded_top_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    color: [u8; 4],
) {
    let rad = radius.min(r.w / 2).min(r.h).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let r2 = rad * rad;

    for py in y0..y1 {
        let dy = (r.y + rad - py).max(0);
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            if dy > 0 {
                let dx_left = (r.x + rad - px).max(0);
                let dx_right = (px - (r.x + r.w - 1 - rad)).max(0);
                let dx = dx_left.max(dx_right);
                if dx * dx + dy * dy > r2 {
                    continue;
                }
            }
            blend_pixel(buf, row + (px as usize) * 4, color);
        }
    }
}

fn draw_hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, color: [u8; 4]) {
    if y < 0 || y >= h as i32 || len <= 0 {
        return;
    }
    let x0 = x.max(0) as usize;
    let x1 = (x + len).min(w as i32).max(0) as usize;
    let row = (y as usize) * w * 4;
    for px in x0..x1 {
        blend_pixel(buf, row + px * 4, color);
    }
}

fn draw_vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, color: [u8; 4]) {
    if x < 0 || x >= w as i32 || len <= 0 {
        return;
    }
    let y0 = y.max(0) as usize;
    let y1 = (y + len).min(h as i32).max(0) as usize;
    for py in y0..y1 {
        blend_pixel(buf, py * w * 4 + (x as usize) * 4, color);
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    draw_hline(buf, w, h, r.x, r.y, r.w, color);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, color);
    draw_vline(buf, w, h, r.x, r.y, r.h, color);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, color);
}

fn stroke_rounded_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    color: [u8; 4],
) {
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    if rad == 0 {
        stroke_rect(buf, w, h, r, color);
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let outer_r2 = rad * rad;
    let inner_rad = (rad - 1).max(0);
    let inner_r2 = inner_rad * inner_rad;

    for py in y0..y1 {
        let dy_top = (r.y + rad - py).max(0);
        let dy_bot = (py - (r.y + r.h - 1 - rad)).max(0);
        let dy = dy_top.max(dy_bot);
        let on_horiz_edge = py == r.y || py == r.y + r.h - 1;
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            let dx_left = (r.x + rad - px).max(0);
            let dx_right = (px - (r.x + r.w - 1 - rad)).max(0);
            let dx = dx_left.max(dx_right);
            if dy > 0 && dx > 0 {
                let d2 = dx * dx + dy * dy;
                if d2 <= outer_r2 && d2 >= inner_r2 {
                    blend_pixel(buf, row + (px as usize) * 4, color);
                }
            } else if on_horiz_edge || px == r.x || px == r.x + r.w - 1 {
                blend_pixel(buf, row + (px as usize) * 4, color);
            }
        }
    }
}

fn stroke_rounded_top_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    color: [u8; 4],
) {
    let rad = radius.min(r.w / 2).min(r.h).max(0);
    if rad == 0 {
        draw_hline(buf, w, h, r.x, r.y, r.w, color);
        draw_vline(buf, w, h, r.x, r.y, r.h, color);
        draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, color);
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let outer_r2 = rad * rad;
    let inner_rad = (rad - 1).max(0);
    let inner_r2 = inner_rad * inner_rad;

    for py in y0..y1 {
        let dy = (r.y + rad - py).max(0);
        let on_top = py == r.y;
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            let dx_left = (r.x + rad - px).max(0);
            let dx_right = (px - (r.x + r.w - 1 - rad)).max(0);
            let dx = dx_left.max(dx_right);
            if dy > 0 && dx > 0 {
                let d2 = dx * dx + dy * dy;
                if d2 <= outer_r2 && d2 >= inner_r2 {
                    blend_pixel(buf, row + (px as usize) * 4, color);
                }
            } else if on_top || px == r.x || px == r.x + r.w - 1 {
                blend_pixel(buf, row + (px as usize) * 4, color);
            }
        }
    }
}

fn blit_rgba32(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    src: &[u8],
    src_w: usize,
    src_h: usize,
    ox: i32,
    oy: i32,
) {
    for sy in 0..src_h {
        let dy = oy + sy as i32;
        if dy < 0 || dy >= dst_h as i32 {
            continue;
        }
        let drow = (dy as usize) * dst_w * 4;
        let srow = sy * src_w * 4;
        for sx in 0..src_w {
            let dx = ox + sx as i32;
            if dx < 0 || dx >= dst_w as i32 {
                continue;
            }
            let si = srow + sx * 4;
            let color = [src[si], src[si + 1], src[si + 2], src[si + 3]];
            blend_pixel(dst, drow + (dx as usize) * 4, color);
        }
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_dialogs_menus_and_accels_are_authentic() {
        assert_eq!(PE_FILE_NAME, "msedge.exe");
        assert_eq!(PE_MACHINE, 0x8664);
        assert_eq!(DIALOG_SPECS.len(), 6);
        assert_eq!(MENU_TREES.len(), 5);
        assert!(EDGE_ACCELS.len() >= 20);

        for spec in DIALOG_SPECS {
            let tree = RecompDialogTree::from_spec(spec, 0x7000, DialogBaseUnits::SEGOE_UI_9);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            assert!(tree.client_size.w > 0 && tree.client_size.h > 0);
        }
    }

    #[test]
    fn tab_lifecycle_pin_mute_duplicate_and_reopen() {
        let mut edge = EdgeWin11Recomp::new();
        assert_eq!(edge.tabs.len(), 1);
        assert_eq!(edge.current_tab().unwrap().url, "edge://newtab");

        edge.new_tab("https://github.com");
        assert_eq!(edge.tabs.len(), 2);
        assert_eq!(edge.active_tab, 1);
        assert_eq!(edge.current_tab().unwrap().title, "github.com");

        assert!(edge.duplicate_active_tab());
        assert_eq!(edge.tabs.len(), 3);
        assert_eq!(edge.active_tab, 2);

        assert!(edge.toggle_pin_active_tab());
        assert!(edge.current_tab().unwrap().pinned);
        assert!(edge.toggle_mute_active_tab());
        assert!(edge.current_tab().unwrap().muted);

        assert!(edge.close_tab(1));
        assert_eq!(edge.tabs.len(), 2);
        assert_eq!(edge.closed_tabs.len(), 1);

        assert!(edge.reopen_closed_tab());
        assert_eq!(edge.tabs.len(), 3);
        assert_eq!(edge.current_tab().unwrap().url, "https://github.com");
    }

    #[test]
    fn omnibox_resolution_navigation_and_history_recording() {
        let mut edge = EdgeWin11Recomp::new();
        let initial_hist = edge.history.len();

        let url1 = edge.navigate_omnibox("example.com");
        assert_eq!(url1, "https://example.com");
        assert_eq!(edge.current_tab().unwrap().url, "https://example.com");
        assert!(edge.current_tab().unwrap().is_secure);
        assert_eq!(edge.history.len(), initial_hist + 1);

        let url2 = edge.navigate_omnibox("rust wasm");
        assert_eq!(url2, "https://www.bing.com/search?q=rust+wasm");
        assert!(edge.current_tab().unwrap().can_go_back());

        assert!(edge.go_back());
        assert_eq!(edge.current_tab().unwrap().url, "https://example.com");
        assert!(edge.go_forward());
        assert_eq!(
            edge.current_tab().unwrap().url,
            "https://www.bing.com/search?q=rust+wasm"
        );

        // InPrivate mode must not record history.
        edge.handle_command(IDM_NEW_INPRIVATE);
        assert!(edge.in_private);
        let hist_before_inprivate = edge.history.len();
        edge.navigate_omnibox("private.example.org");
        assert_eq!(edge.history.len(), hist_before_inprivate);
    }

    #[test]
    fn favorites_bar_add_remove_and_toggle() {
        let mut edge = EdgeWin11Recomp::new();
        edge.navigate_active_tab("https://vibeos.dev");
        assert!(!edge.is_active_tab_favorited());

        edge.open_add_favorite_flyout();
        assert!(edge.is_active_tab_favorited());
        assert_eq!(
            edge.active_flyout.as_ref().and_then(|f| f.dialog_res_id()),
            Some(IDD_ADD_FAVORITE)
        );

        // Remove via dialog button.
        assert!(edge.handle_dialog_control_click(IDC_FAV_REMOVE));
        assert!(!edge.is_active_tab_favorited());
        assert!(edge.active_flyout.is_none());

        // Toggle favorites bar visibility.
        assert!(edge.settings.show_favorites_bar);
        assert!(edge.handle_command(IDM_TOGGLE_FAVORITES_BAR));
        assert!(!edge.settings.show_favorites_bar);
    }

    #[test]
    fn downloads_history_and_settings_flyouts_state_transitions() {
        let mut edge = EdgeWin11Recomp::new();

        // Downloads flyout: pause, resume, advance to completion, clear.
        edge.open_downloads_flyout();
        assert_eq!(edge.downloads[0].status, DownloadStatus::InProgress);
        assert!(edge.handle_dialog_control_click(IDC_DL_PAUSE_RESUME));
        assert_eq!(edge.downloads[0].status, DownloadStatus::Paused);
        assert!(edge.handle_dialog_control_click(IDC_DL_PAUSE_RESUME));
        assert_eq!(edge.downloads[0].status, DownloadStatus::InProgress);

        edge.advance_downloads(200_000_000);
        assert_eq!(edge.downloads[0].status, DownloadStatus::Completed);
        assert_eq!(edge.downloads[0].progress_pct(), 100);
        assert!(edge.handle_dialog_control_click(IDC_DL_CLEAR_ALL));
        assert!(edge.downloads.is_empty());

        // History flyout -> Clear browsing data dialog.
        edge.open_history_flyout();
        assert!(!edge.history.is_empty());
        assert!(edge.handle_dialog_control_click(IDC_HIST_CLEAR_DATA));
        assert_eq!(
            edge.active_flyout.as_ref().and_then(|f| f.dialog_res_id()),
            Some(IDD_CLEAR_DATA)
        );
        assert!(edge.handle_dialog_control_click(IDC_CLR_RANGE_COMBO));
        assert_eq!(edge.clear_range, ClearTimeRange::Last24Hours);
        assert!(edge.handle_dialog_control_click(IDOK));
        assert!(edge.history.is_empty());
        assert!(edge.active_flyout.is_none());

        // Settings dialog transitions.
        edge.open_settings_dialog();
        assert!(edge.handle_dialog_control_click(IDC_SET_THEME_COMBO));
        assert_eq!(edge.settings.theme, EdgeTheme::Dark);
        assert!(edge.handle_dialog_control_click(IDC_SET_TRACKING_COMBO));
        assert_eq!(edge.settings.tracking_prevention, TrackingPrevention::Strict);
        assert!(edge.handle_dialog_control_click(IDC_SET_SEARCH_COMBO));
        assert_eq!(edge.settings.search_engine, SearchEngine::Google);
        assert!(edge.handle_dialog_control_click(IDOK));
        assert!(edge.active_flyout.is_none());
    }

    #[test]
    fn layout_geometry_and_hit_testing_cover_chrome_and_flyouts() {
        let mut edge = EdgeWin11Recomp::new();
        let w = 1024;
        let h = 640;
        let layout = edge.compute_layout(w, h);

        assert_eq!(layout.tab_strip_rect.h, TAB_STRIP_HEIGHT);
        assert_eq!(layout.toolbar_rect.y, TAB_STRIP_HEIGHT);
        assert!(layout.favorites_bar_rect.is_some());
        assert!(layout.sidebar_rect.is_some());
        assert!(layout.omnibox_rect.w >= 120);

        // Click '+' new tab button.
        let plus = layout.new_tab_btn;
        assert_eq!(
            edge.hit_test(plus.x + 10, plus.y + 10, w, h),
            EdgeHitTarget::NewTabButton
        );
        assert!(edge.handle_click(plus.x + 10, plus.y + 10, w, h));
        assert_eq!(edge.tabs.len(), 2);

        // Click first favorite on favorites bar.
        let layout2 = edge.compute_layout(w, h);
        let (fav_idx, fav_rect) = layout2.favorite_items[0];
        assert_eq!(
            edge.hit_test(fav_rect.x + 8, fav_rect.y + 8, w, h),
            EdgeHitTarget::FavoriteBarItem(fav_idx)
        );
        assert!(edge.handle_click(fav_rect.x + 8, fav_rect.y + 8, w, h));
        assert_eq!(edge.current_tab().unwrap().url, edge.favorites[fav_idx].url);

        // Open Settings `...` menu and hit-test an item.
        let mbtn = layout2.settings_menu_btn;
        assert!(edge.handle_click(mbtn.x + 10, mbtn.y + 10, w, h));
        assert!(matches!(edge.active_flyout, Some(ActiveFlyout::SettingsMenu)));
        let layout3 = edge.compute_layout(w, h);
        let (dl_cmd, dl_rect) = layout3
            .menu_items
            .iter()
            .copied()
            .find(|(id, _)| *id == IDM_OPEN_DOWNLOADS)
            .unwrap();
        assert_eq!(
            edge.hit_test(dl_rect.x + 10, dl_rect.y + 8, w, h),
            EdgeHitTarget::SettingsMenuItem(dl_cmd)
        );
        assert!(edge.handle_click(dl_rect.x + 10, dl_rect.y + 8, w, h));
        assert_eq!(
            edge.active_flyout.as_ref().and_then(|f| f.dialog_res_id()),
            Some(IDD_DOWNLOADS_FLYOUT)
        );

        // Hit-test Close button inside Downloads flyout dialog.
        let layout4 = edge.compute_layout(w, h);
        let frect = layout4.flyout_rect.unwrap();
        let close_ctrl = edge
            .active_flyout
            .as_ref()
            .unwrap()
            .tree()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDCANCEL)
            .unwrap()
            .rect;
        let hit = edge.hit_test(
            frect.x + close_ctrl.x + 5,
            frect.y + DIALOG_HEADER_HEIGHT + close_ctrl.y + 5,
            w,
            h,
        );
        assert_eq!(hit, EdgeHitTarget::FlyoutDialogControl(IDCANCEL));
        assert!(edge.handle_click(
            frect.x + close_ctrl.x + 5,
            frect.y + DIALOG_HEADER_HEIGHT + close_ctrl.y + 5,
            w,
            h,
        ));
        assert!(edge.active_flyout.is_none());
    }

    #[test]
    fn accelerators_dispatch_expected_browser_actions() {
        let mut edge = EdgeWin11Recomp::new();
        assert!(edge.handle_accel(FVIRTKEY | FCONTROL, b'T' as u16));
        assert_eq!(edge.tabs.len(), 2);

        assert!(edge.handle_accel(FVIRTKEY | FCONTROL, b'J' as u16));
        assert_eq!(
            edge.active_flyout.as_ref().and_then(|f| f.dialog_res_id()),
            Some(IDD_DOWNLOADS_FLYOUT)
        );

        assert!(edge.handle_accel(FVIRTKEY, VK_ESCAPE));
        assert!(edge.active_flyout.is_none());

        assert!(edge.handle_accel(FVIRTKEY | FCONTROL, VK_OEM_PLUS));
        assert_eq!(edge.zoom_percent, 110);
        assert!(edge.handle_accel(FVIRTKEY | FCONTROL, b'0' as u16));
        assert_eq!(edge.zoom_percent, 100);

        assert!(edge.handle_accel(FVIRTKEY, VK_F11));
        assert!(edge.fullscreen);
    }

    #[test]
    fn rendering_produces_distinct_themes_flyouts_and_pages() {
        let mut edge = EdgeWin11Recomp::new();
        let w = 800;
        let h = 500;

        let fb_light = edge.render_rgba32(w, h);
        assert_eq!(fb_light.len(), (w * h * 4) as usize);

        edge.settings.theme = EdgeTheme::Dark;
        let fb_dark = edge.render_rgba32(w, h);
        assert_ne!(fb_light, fb_dark);

        edge.in_private = true;
        let fb_inprivate = edge.render_rgba32(w, h);
        assert_ne!(fb_dark, fb_inprivate);

        edge.in_private = false;
        edge.settings.theme = EdgeTheme::Light;
        edge.open_downloads_flyout();
        let fb_dl = edge.render_rgba32(w, h);
        assert_ne!(fb_light, fb_dl);

        edge.open_history_flyout();
        let fb_hist = edge.render_rgba32(w, h);
        assert_ne!(fb_dl, fb_hist);

        edge.open_settings_menu();
        let fb_menu = edge.render_rgba32(w, h);
        assert_ne!(fb_hist, fb_menu);

        edge.open_settings_dialog();
        let fb_set = edge.render_rgba32(w, h);
        assert_ne!(fb_menu, fb_set);

        edge.close_flyout();
        edge.navigate_active_tab("edge://settings");
        let fb_settings_page = edge.render_rgba32(w, h);
        assert_ne!(fb_light, fb_settings_page);
    }

    #[test]
    fn omnibox_typing_autocomplete_and_keyboard_navigation() {
        let mut edge = EdgeWin11Recomp::new();
        let w = 1024;
        let h = 640;

        let fb_idle = edge.render_rgba32(w, h);
        assert!(edge.handle_command(IDM_FOCUS_OMNIBOX));
        assert!(edge.omnibox.focused);
        assert!(edge.omnibox.selected_all);

        // Typing replaces selected_all text and populates matching suggestions.
        for ch in "git".chars() {
            assert!(edge.handle_key_char(ch));
        }
        assert_eq!(edge.omnibox.text, "git");
        let suggestions = edge.omnibox_suggestions();
        assert!(suggestions.iter().any(|s| s.url == "https://github.com"));
        assert!(suggestions.iter().any(|s| s.kind == SuggestionKind::Search));

        // Dropdown layout and rendering differ from unfocused state.
        let layout = edge.compute_layout(w, h);
        assert!(layout.omnibox_dropdown_rect.is_some());
        assert!(!layout.omnibox_suggestion_rects.is_empty());
        let fb_focused = edge.render_rgba32(w, h);
        assert_ne!(fb_idle, fb_focused);

        // Down arrow selects first suggestion, Enter navigates to it.
        assert!(edge.handle_key_down(VK_DOWN, false, false, false));
        assert_eq!(edge.omnibox_selected_suggestion, Some(0));
        assert!(edge.handle_key_down(VK_RETURN, false, false, false));
        assert_eq!(edge.current_tab().unwrap().url, "https://github.com");
        assert!(!edge.omnibox.focused);

        // Clicking a suggestion item directly in the dropdown navigates to it.
        assert!(edge.handle_command(IDM_FOCUS_OMNIBOX));
        assert!(edge.handle_key_char('m'));
        assert!(edge.handle_key_char('d'));
        assert!(edge.handle_key_char('n'));
        let layout2 = edge.compute_layout(w, h);
        let (_, sr) = layout2.omnibox_suggestion_rects[0];
        assert_eq!(
            edge.hit_test(sr.x + 8, sr.y + 8, w, h),
            EdgeHitTarget::OmniboxSuggestionItem(0)
        );
        assert!(edge.handle_click(sr.x + 8, sr.y + 8, w, h));
        assert_eq!(
            edge.current_tab().unwrap().url,
            "https://developer.mozilla.org"
        );
    }

    #[test]
    fn vertical_tabs_reordering_muted_and_pinned_rendering() {
        let mut edge = EdgeWin11Recomp::new();
        let w = 1024;
        let h = 640;

        edge.new_tab("https://github.com");
        edge.new_tab("https://www.bing.com");
        assert_eq!(edge.active_tab, 2);

        // Reorder active tab from index 2 to index 0; active_tab follows it.
        assert!(edge.move_tab(2, 0));
        assert_eq!(edge.active_tab, 0);
        assert_eq!(edge.current_tab().unwrap().url, "https://www.bing.com");

        let fb_horiz = edge.render_rgba32(w, h);
        assert!(edge.toggle_mute_active_tab());
        let fb_muted = edge.render_rgba32(w, h);
        assert_ne!(fb_horiz, fb_muted);

        // Toggle vertical tabs on and verify layout shifts content right.
        assert!(edge.handle_command(IDM_TOGGLE_VERTICAL_TABS));
        assert!(edge.settings.vertical_tabs);
        let vlayout = edge.compute_layout(w, h);
        assert!(vlayout.vertical_tabs_rect.is_some());
        assert_eq!(vlayout.content_rect.x, VERTICAL_TABS_WIDTH);
        assert_eq!(vlayout.tabs.len(), 3);

        // Click tab 1 inside the vertical tab rail.
        let t1 = vlayout.tabs[1].rect;
        assert_eq!(
            edge.hit_test(t1.x + 12, t1.y + 12, w, h),
            EdgeHitTarget::Tab(1)
        );
        assert!(edge.handle_click(t1.x + 12, t1.y + 12, w, h));
        assert_eq!(edge.active_tab, 1);

        let fb_vert = edge.render_rgba32(w, h);
        assert_ne!(fb_muted, fb_vert);
    }

    #[test]
    fn favorites_folder_filtering_edit_and_ntp_quick_links() {
        let mut edge = EdgeWin11Recomp::new();
        let w = 1024;
        let h = 640;

        // Click first New Tab Page Quick Link tile.
        let layout_ntp = edge.compute_layout(w, h);
        assert!(!layout_ntp.ntp_quick_links.is_empty());
        let (ql_idx, ql_rect) = layout_ntp.ntp_quick_links[0];
        assert_eq!(
            edge.hit_test(ql_rect.x + 10, ql_rect.y + 10, w, h),
            EdgeHitTarget::NewTabQuickLink(ql_idx)
        );
        assert!(edge.handle_click(ql_rect.x + 10, ql_rect.y + 10, w, h));
        assert_eq!(edge.current_tab().unwrap().url, edge.favorites[ql_idx].url);

        // Add a new page and move it to "Other favorites" via the Add Favorite dialog.
        edge.navigate_active_tab("https://docs.rs");
        edge.open_add_favorite_flyout();
        assert!(edge.handle_dialog_control_click(IDC_FAV_FOLDER_COMBO));
        assert_eq!(edge.add_favorite_folder, "Other favorites");
        assert!(edge.handle_dialog_control_click(IDOK));

        // Items in "Other favorites" remain in favorites but do not clutter the Favorites bar.
        let added = edge
            .favorites
            .iter()
            .find(|f| f.url == "https://docs.rs")
            .unwrap()
            .clone();
        assert_eq!(added.folder, "Other favorites");
        let layout_after = edge.compute_layout(w, h);
        assert!(layout_after
            .favorite_items
            .iter()
            .all(|(idx, _)| edge.favorites[*idx].folder == "Favorites bar"));

        // Edit and remove by ID.
        assert!(edge.edit_favorite(added.id, "Docs.rs", "https://docs.rs", "Favorites bar"));
        assert!(edge.remove_favorite_by_id(added.id));
        assert!(!edge.favorites.iter().any(|f| f.id == added.id));
    }

    #[test]
    fn downloads_and_history_flyout_search_selection_and_cancel_retry() {
        let mut edge = EdgeWin11Recomp::new();

        // Downloads flyout: cancel, retry, filter, select.
        edge.open_downloads_flyout();
        let first_id = edge.downloads[0].id;
        assert!(edge.cancel_download(first_id));
        assert_eq!(edge.downloads[0].status, DownloadStatus::Canceled);
        assert!(edge.retry_download(first_id));
        assert_eq!(edge.downloads[0].status, DownloadStatus::InProgress);

        // Cycle selection through downloads list.
        assert_eq!(edge.selected_download_index, 0);
        assert!(edge.handle_dialog_control_click(IDC_DL_LIST));
        assert_eq!(edge.selected_download_index, 1);

        // Filter downloads via keyboard input.
        assert!(edge.handle_key_char('s'));
        assert!(edge.handle_key_char('d'));
        assert!(edge.handle_key_char('k'));
        assert_eq!(edge.filtered_downloads().len(), 1);
        assert!(edge.handle_dialog_control_click(IDC_DL_SEARCH));
        assert!(edge.downloads_filter.is_empty());

        // History flyout: filter, select, open selected in new tab, delete entry.
        edge.open_history_flyout();
        assert!(edge.handle_dialog_control_click(IDC_HIST_LIST));
        assert_eq!(edge.selected_history_index, 1);
        let expected_url = edge.history[1].url.clone();
        assert!(edge.handle_dialog_control_click(IDC_HIST_OPEN_SELECTED));
        assert_eq!(edge.current_tab().unwrap().url, expected_url);

        let del_id = edge.history[0].id;
        assert!(edge.delete_history_entry(del_id));
        assert!(!edge.history.iter().any(|h| h.id == del_id));
    }

    #[test]
    fn settings_dialog_cancel_rollback_and_home_url_commit() {
        let mut edge = EdgeWin11Recomp::new();
        assert_eq!(edge.settings.theme, EdgeTheme::Light);
        assert_eq!(edge.settings.search_engine, SearchEngine::Bing);

        // Make changes and click Cancel -> must roll back.
        edge.open_settings_dialog();
        assert!(edge.handle_dialog_control_click(IDC_SET_THEME_COMBO));
        assert!(edge.handle_dialog_control_click(IDC_SET_SEARCH_COMBO));
        assert!(edge.handle_dialog_control_click(IDC_SET_VERTICAL_TABS));
        assert_eq!(edge.settings.theme, EdgeTheme::Dark);
        assert!(edge.handle_dialog_control_click(IDCANCEL));
        assert_eq!(edge.settings.theme, EdgeTheme::Light);
        assert_eq!(edge.settings.search_engine, SearchEngine::Bing);
        assert!(!edge.settings.vertical_tabs);

        // Reopen, edit home URL and theme, click OK -> must commit.
        edge.open_settings_dialog();
        assert!(edge.handle_dialog_control_click(IDC_SET_THEME_COMBO));
        if let Some(ActiveFlyout::SettingsDialog(tree)) = edge.active_flyout.as_mut() {
            tree.set_dlg_item_text(IDC_SET_HOME_EDIT, "https://learn.microsoft.com");
        }
        assert!(edge.handle_dialog_control_click(IDOK));
        assert_eq!(edge.settings.theme, EdgeTheme::Dark);
        assert_eq!(edge.settings.home_url, "https://learn.microsoft.com");
    }

    #[test]
    fn inprivate_badge_strict_tracking_and_session_isolation() {
        let mut edge = EdgeWin11Recomp::new();
        let w = 1024;
        let h = 640;

        assert_eq!(
            edge.effective_tracking_prevention(),
            TrackingPrevention::Balanced
        );
        assert!(edge.compute_layout(w, h).inprivate_badge_rect.is_none());

        assert!(edge.handle_command(IDM_NEW_INPRIVATE));
        assert!(edge.in_private);
        assert_eq!(
            edge.effective_tracking_prevention(),
            TrackingPrevention::Strict
        );
        assert!(edge.compute_layout(w, h).inprivate_badge_rect.is_some());

        // Closed tabs accumulated in InPrivate are purged when leaving InPrivate.
        edge.new_tab("https://private.test");
        assert!(edge.close_tab(1));
        assert!(!edge.closed_tabs.is_empty());
        assert!(edge.handle_command(IDM_NEW_INPRIVATE));
        assert!(!edge.in_private);
        assert!(edge.closed_tabs.is_empty());
    }

    #[test]
    fn find_bar_devtools_tabs_and_window_minimize_controls() {
        let mut edge = EdgeWin11Recomp::new();
        let w = 1024;
        let h = 640;
        let fb_base = edge.render_rgba32(w, h);

        // Find-in-page bar: Ctrl+F, type query, click close button.
        assert!(edge.handle_key_down(b'F' as u16, true, false, false));
        assert!(edge.find_bar_open);
        assert!(edge.handle_key_char('e'));
        assert!(edge.handle_key_char('d'));
        assert_eq!(edge.find_query, "ed");
        let fb_find = edge.render_rgba32(w, h);
        assert_ne!(fb_base, fb_find);

        let fbc = edge.compute_layout(w, h).find_bar_close_rect.unwrap();
        assert_eq!(
            edge.hit_test(fbc.x + 5, fbc.y + 5, w, h),
            EdgeHitTarget::FindBarClose
        );
        assert!(edge.handle_click(fbc.x + 5, fbc.y + 5, w, h));
        assert!(!edge.find_bar_open);

        // DevTools panel: F12, switch to Console and Network tabs.
        assert!(edge.handle_key_down(VK_F12, false, false, false));
        assert!(edge.devtools_open);
        let dlayout = edge.compute_layout(w, h);
        assert!(dlayout.devtools_rect.is_some());
        let (_, console_rect) = dlayout
            .devtools_tab_rects
            .iter()
            .copied()
            .find(|(dt, _)| *dt == DevToolsTab::Console)
            .unwrap();
        assert!(edge.handle_click(console_rect.x + 10, console_rect.y + 8, w, h));
        assert_eq!(edge.active_devtools_tab, DevToolsTab::Console);
        let fb_devtools = edge.render_rgba32(w, h);
        assert_ne!(fb_base, fb_devtools);

        // Minimize button toggles minimized state, reload increments reload_count.
        let min_r = dlayout.caption_min;
        assert!(edge.handle_click(min_r.x + 10, min_r.y + 10, w, h));
        assert!(edge.minimized);
        edge.restore_window();
        assert!(!edge.minimized);

        assert!(edge.handle_command(IDM_NAV_RELOAD));
        assert_eq!(edge.reload_count, 1);

        // Clear Browsing Data tracks cookie and cache clears.
        edge.open_clear_data_dialog();
        assert!(edge.handle_dialog_control_click(IDOK));
        assert_eq!(edge.cookies_cleared_count, 1);
        assert_eq!(edge.cache_cleared_count, 1);
    }

    #[test]
    fn tab_hover_middle_click_close_and_profile_menu() {
        let mut edge = EdgeWin11Recomp::new();
        edge.new_tab("https://github.com");
        edge.new_tab("https://learn.microsoft.com");
        let w = 1024;
        let h = 640;

        let fb_idle = edge.render_rgba32(w, h);
        let lay = edge.compute_layout(w, h);
        assert_eq!(lay.tabs.len(), 3);

        // Hover inactive tab 0 -> updates hovered_target and changes rendered frame.
        let t0 = lay.tabs[0];
        assert!(edge.handle_mouse_move(t0.rect.x + 12, t0.rect.y + 12, w, h));
        assert_eq!(edge.hovered_target, EdgeHitTarget::Tab(0));
        let fb_tab_hover = edge.render_rgba32(w, h);
        assert_ne!(fb_idle, fb_tab_hover);

        // Hover tab 0 close button -> renders close hover pill.
        let cr0 = t0.close_rect.expect("unpinned tab close rect");
        assert!(edge.handle_mouse_move(cr0.x + 4, cr0.y + 4, w, h));
        assert_eq!(edge.hovered_target, EdgeHitTarget::TabClose(0));
        let fb_close_hover = edge.render_rgba32(w, h);
        assert_ne!(fb_tab_hover, fb_close_hover);

        // Middle-click tab 1 closes it directly.
        let t1 = lay.tabs[1];
        assert!(edge.handle_middle_click(t1.rect.x + 20, t1.rect.y + 12, w, h));
        assert_eq!(edge.tabs.len(), 2);

        // Click Profile avatar button -> opens ProfileMenu flyout and diffs frame.
        let lay2 = edge.compute_layout(w, h);
        let pb = lay2.profile_btn;
        assert_eq!(edge.hit_test(pb.x + 10, pb.y + 10, w, h), EdgeHitTarget::ProfileButton);
        assert!(edge.handle_click(pb.x + 10, pb.y + 10, w, h));
        assert!(matches!(edge.active_flyout, Some(ActiveFlyout::ProfileMenu)));
        let fb_profile = edge.render_rgba32(w, h);
        assert_ne!(fb_idle, fb_profile);

        // Toggle sync via ProfileMenu item click.
        assert!(edge.profile_sync_enabled);
        let lay3 = edge.compute_layout(w, h);
        let (_, sync_r) = lay3
            .profile_menu_items
            .iter()
            .copied()
            .find(|(id, _)| *id == IDM_PROFILE_TOGGLE_SYNC)
            .expect("sync menu item");
        assert!(edge.handle_click(sync_r.x + 10, sync_r.y + 8, w, h));
        assert!(!edge.profile_sync_enabled);
        assert!(edge.active_flyout.is_none());

        // Re-open ProfileMenu and switch to Work profile and back to Darcy Reed.
        assert!(edge.handle_click(pb.x + 10, pb.y + 10, w, h));
        let lay4 = edge.compute_layout(w, h);
        let (_, switch_r) = lay4
            .profile_menu_items
            .iter()
            .copied()
            .find(|(id, _)| *id == IDM_PROFILE_SWITCH)
            .expect("switch profile item");
        assert!(edge.handle_click(switch_r.x + 10, switch_r.y + 8, w, h));
        assert_eq!(edge.profile_name, "Work");
        assert_eq!(edge.profile_email, "work@vibeos.local");
    }

    #[test]
    fn edge_darcy_reed_profile_omnibox_nav_and_host_truetype_rendering() {
        use std::cell::RefCell;

        thread_local! {
            static DRAWN_EDGE_TEXTS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
        }
        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            max_x: i32,
        ) {
            DRAWN_EDGE_TEXTS.with(|v| v.borrow_mut().push(text.to_string()));
            if x >= 0 && y >= 0 && x < max_x && (x as usize) < stride_px {
                let idx = (y as usize) * stride_px * 4 + (x as usize) * 4;
                if idx + 3 < buf.len() {
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }
        fn mock_measure(text: &str, style: TextStyle) -> i32 {
            ((text.chars().count() as f32) * style.size_px * 0.55) as i32
        }

        let mut edge = EdgeWin11Recomp::new();
        assert_eq!(edge.profile_name, "Darcy Reed");
        assert_eq!(edge.profile_email, "darcy.reed@vibeos.local");
        assert!(edge.profile_sync_enabled);

        let w = 1024;
        let h = 640;

        // Open new tab via + button, switch tabs, and middle-click close.
        let lay0 = edge.compute_layout(w, h);
        assert!(edge.handle_click(
            lay0.new_tab_btn.x + 6,
            lay0.new_tab_btn.y + 6,
            w,
            h
        ));
        assert_eq!(edge.tabs.len(), 2);
        assert_eq!(edge.active_tab, 1);

        let lay1 = edge.compute_layout(w, h);
        let t0 = lay1.tabs[0];
        assert!(edge.handle_click(t0.rect.x + 12, t0.rect.y + 12, w, h));
        assert_eq!(edge.active_tab, 0);

        // Omnibox click + typing + Enter navigation + Back/Forward/Reload.
        let lay_nav = edge.compute_layout(w, h);
        assert!(edge.handle_click(
            lay_nav.omnibox_rect.x + 40,
            lay_nav.omnibox_rect.y + 12,
            w,
            h
        ));
        assert!(edge.omnibox.focused);
        for ch in "https://learn.microsoft.com".chars() {
            assert!(edge.handle_key_char(ch));
        }
        assert!(edge.handle_key_down(VK_RETURN, false, false, false));
        assert_eq!(
            edge.current_tab().unwrap().url,
            "https://learn.microsoft.com"
        );
        assert!(edge.current_tab().unwrap().can_go_back());

        assert!(edge.handle_click(
            lay_nav.back_btn.x + 10,
            lay_nav.back_btn.y + 10,
            w,
            h
        ));
        assert_eq!(edge.current_tab().unwrap().url, "edge://newtab");
        assert!(edge.handle_click(
            lay_nav.forward_btn.x + 10,
            lay_nav.forward_btn.y + 10,
            w,
            h
        ));
        assert_eq!(
            edge.current_tab().unwrap().url,
            "https://learn.microsoft.com"
        );
        let before_reload = edge.reload_count;
        assert!(edge.handle_click(
            lay_nav.reload_btn.x + 10,
            lay_nav.reload_btn.y + 10,
            w,
            h
        ));
        assert_eq!(edge.reload_count, before_reload + 1);

        // Middle-click closes second tab.
        let lay_mid = edge.compute_layout(w, h);
        let t1 = lay_mid.tabs[1];
        assert!(edge.handle_middle_click(t1.rect.x + 12, t1.rect.y + 12, w, h));
        assert_eq!(edge.tabs.len(), 1);

        // Open Profile flyout and render under an installed host TrueType renderer.
        let lay_prof = edge.compute_layout(w, h);
        assert!(edge.handle_click(
            lay_prof.profile_btn.x + 10,
            lay_prof.profile_btn.y + 10,
            w,
            h
        ));
        assert!(matches!(edge.active_flyout, Some(ActiveFlyout::ProfileMenu)));

        DRAWN_EDGE_TEXTS.with(|v| v.borrow_mut().clear());
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        assert!(crate::ported::text_render::has_host_text_renderer());
        let fb = edge.render_rgba32(w, h);
        assert_eq!(fb.len(), (w as usize) * (h as usize) * 4);

        DRAWN_EDGE_TEXTS.with(|v| {
            let texts = v.borrow();
            assert!(
                texts.iter().any(|t| t == "Darcy Reed"),
                "Profile flyout must draw Darcy Reed via host TrueType renderer"
            );
            assert!(
                texts.iter().any(|t| t == "darcy.reed@vibeos.local"),
                "Profile flyout must draw darcy.reed@vibeos.local via host TrueType renderer"
            );
            assert!(
                texts.iter().any(|t| t == "Sync is on"),
                "Profile flyout must draw Sync is on via host TrueType renderer"
            );
            assert!(
                !texts.iter().any(|t| t == "DR"),
                "Profile avatar must render the real avatar photo rather than DR initials"
            );
        });
    }

    #[test]
    fn ntp_quick_link_cards_render_multicolor_vector_icons_without_letter_boxes() {
        use std::cell::RefCell;
        use std::collections::HashSet;

        thread_local! {
            static DRAWN_NTP_TEXTS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride_px: usize,
            _x: i32,
            _y: i32,
            text: &str,
            _rgba: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAWN_NTP_TEXTS.with(|v| v.borrow_mut().push(text.to_string()));
        }
        fn mock_measure(text: &str, style: TextStyle) -> i32 {
            ((text.chars().count() as f32) * style.size_px * 0.55) as i32
        }

        let mut edge = EdgeWin11Recomp::new();
        let w = 1024;
        let h = 640;
        let layout = edge.compute_layout(w, h);
        assert!(
            layout.ntp_quick_links.len() >= 4,
            "NTP should expose quick-link cards"
        );

        DRAWN_NTP_TEXTS.with(|v| v.borrow_mut().clear());
        let fb = {
            let _guard =
                crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
            edge.render_rgba32(w, h)
        };
        assert_eq!(fb.len(), (w as usize) * (h as usize) * 4);

        // Toolbar buttons and NTP quick-link tiles must not draw single-letter ASCII fallbacks.
        DRAWN_NTP_TEXTS.with(|v| {
            let texts = v.borrow();
            for forbidden in ["<", ">", "R", "H", "*", "F", "T", "D", "V", "GH", "M", "...", "DR"] {
                assert!(
                    !texts.iter().any(|t| t == forbidden),
                    "unexpected letter-box or ASCII icon fallback drawn: {forbidden}"
                );
            }
            assert!(texts.iter().any(|t| t == "Microsoft Edge"));
        });

        // Each NTP quick-link icon well must contain rich multi-color anti-aliased vector pixels.
        for (fav_idx, tile) in &layout.ntp_quick_links {
            let well_x = tile.x + (tile.w - 36) / 2;
            let well_y = tile.y + 10;
            let mut distinct_colors = HashSet::new();
            for py in (well_y + 2)..(well_y + 34) {
                for px in (well_x + 2)..(well_x + 34) {
                    let idx = ((py as usize) * (w as usize) + (px as usize)) * 4;
                    distinct_colors.insert((fb[idx], fb[idx + 1], fb[idx + 2]));
                }
            }
            assert!(
                distinct_colors.len() >= 12,
                "NTP quick-link '{}' (idx {}) should render an anti-aliased multi-color vector icon, found only {} colors",
                edge.favorites[*fav_idx].title,
                fav_idx,
                distinct_colors.len()
            );
        }

        // Toolbar, omnibox, favorites star, quick-link click, and profile interactions all work.
        let omni = layout.omnibox_rect;
        assert!(edge.handle_click(omni.x + 50, omni.y + 14, w, h));
        assert!(edge.omnibox.focused);
        for ch in "https://vibeos.dev".chars() {
            assert!(edge.handle_key_char(ch));
        }
        assert!(edge.handle_key_down(VK_RETURN, false, false, false));
        assert_eq!(edge.current_tab().unwrap().url, "https://vibeos.dev");

        let fb_before_star = edge.render_rgba32(w, h);
        let lay_site = edge.compute_layout(w, h);
        let star = lay_site.favorite_star_btn;
        assert!(edge.handle_click(star.x + 10, star.y + 10, w, h));
        assert!(edge.is_active_tab_favorited());
        let fb_after_star = edge.render_rgba32(w, h);
        assert_ne!(fb_before_star, fb_after_star);

        // Navigate back to NTP and click a quick-link card.
        assert!(edge.handle_click(
            lay_site.back_btn.x + 10,
            lay_site.back_btn.y + 10,
            w,
            h
        ));
        assert_eq!(edge.current_tab().unwrap().url, "edge://newtab");
        let lay_ntp = edge.compute_layout(w, h);
        let (first_fav_idx, first_tile) = lay_ntp.ntp_quick_links[0];
        let expected_url = edge.favorites[first_fav_idx].url.clone();
        assert!(edge.handle_click(first_tile.x + 42, first_tile.y + 38, w, h));
        assert_eq!(edge.current_tab().unwrap().url, expected_url);

        // Open and close Profile menu via circular DR avatar button.
        let pb = lay_ntp.profile_btn;
        assert!(edge.handle_click(pb.x + 10, pb.y + 10, w, h));
        assert!(matches!(edge.active_flyout, Some(ActiveFlyout::ProfileMenu)));
        assert!(edge.handle_click(pb.x + 10, pb.y + 10, w, h));
        assert!(edge.active_flyout.is_none());
    }
}
