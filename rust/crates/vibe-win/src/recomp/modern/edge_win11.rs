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

pub const VK_TAB: u16 = 0x09;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_LEFT: u16 = 0x25;
pub const VK_RIGHT: u16 = 0x27;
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
            Self::SettingsMenu => None,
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
            Self::SettingsMenu => None,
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
            Self::SettingsMenu => None,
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
pub const CAPTION_BTN_WIDTH: i32 = 46;
pub const CAPTION_BTN_HEIGHT: i32 = 32;
pub const DIALOG_HEADER_HEIGHT: i32 = 28;
pub const MENU_FLYOUT_WIDTH: i32 = 236;
pub const MENU_ITEM_HEIGHT: i32 = 26;
pub const MENU_SEP_HEIGHT: i32 = 9;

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
    pub settings_menu_btn: PxRect,
    pub favorites_bar_rect: Option<PxRect>,
    pub favorite_items: Vec<(usize, PxRect)>,
    pub sidebar_rect: Option<PxRect>,
    pub content_rect: PxRect,
    pub flyout_rect: Option<PxRect>,
    pub menu_items: Vec<(u32, PxRect)>,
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
    FavoriteStar,
    DownloadsButton,
    HistoryButton,
    FavoritesButton,
    SettingsMenuButton,
    FavoriteBarItem(usize),
    Sidebar,
    ContentArea,
    SettingsMenuItem(u32),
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

    // -----------------------------------------------------------------------
    // Navigation & Omnibox
    // -----------------------------------------------------------------------

    pub fn navigate_omnibox(&mut self, input: &str) -> String {
        let resolved = resolve_omnibox_input(input, self.settings.search_engine);
        self.navigate_active_tab(&resolved);
        resolved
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
        let tree = RecompDialogTree::from_spec(
            &DLG_DOWNLOADS_FLYOUT,
            0x5002_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.active_flyout = Some(ActiveFlyout::Downloads(tree));
        self.sync_active_flyout_controls();
    }

    pub fn open_history_flyout(&mut self) {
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

    pub fn open_settings_dialog(&mut self) {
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
            if !self.favorites.iter().any(|f| f.url == tab.url) {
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

        let dl_summary = if let Some(first) = self.downloads.first() {
            format!(
                "{} ({}%, {})",
                first.filename,
                first.progress_pct(),
                first.status.label()
            )
        } else {
            "No recent downloads".to_string()
        };
        let dl_pause_label = self
            .downloads
            .first()
            .map(|d| {
                if d.status == DownloadStatus::Paused {
                    "Resume"
                } else {
                    "Pause"
                }
            })
            .unwrap_or("Pause");

        let hist_summary = if let Some(first) = self.history.first() {
            format!("{} ({})", first.title, first.timestamp)
        } else {
            "No browsing history".to_string()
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
            ActiveFlyout::SettingsMenu => {}
            ActiveFlyout::AddFavorite(tree) => {
                tree.set_dlg_item_text(IDC_FAV_NAME_EDIT, current_title);
                tree.set_dlg_item_text(IDC_FAV_URL_EDIT, current_url);
                set_checked(tree, IDC_FAV_SHOW_BAR, settings.show_favorites_bar);
            }
            ActiveFlyout::Downloads(tree) => {
                tree.set_dlg_item_text(IDC_DL_LIST, dl_summary.clone());
                tree.set_dlg_item_text(IDC_DL_STATUS, dl_summary);
                tree.set_dlg_item_text(IDC_DL_PAUSE_RESUME, dl_pause_label);
            }
            ActiveFlyout::History(tree) => {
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
                self.in_private = !self.in_private;
                self.active_flyout = None;
                self.status_message = if self.in_private {
                    "InPrivate browsing enabled".to_string()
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
                if let Some(tab) = self.current_tab_mut() {
                    tab.loading = false;
                }
                self.status_message = "Page refreshed".to_string();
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
                self.add_or_update_favorite(&name, &url, "Favorites bar");
                self.active_flyout = None;
                true
            }
            (IDD_ADD_FAVORITE, IDCANCEL) => {
                self.active_flyout = None;
                true
            }

            // Downloads flyout
            (IDD_DOWNLOADS_FLYOUT, IDC_DL_PAUSE_RESUME) => self.toggle_pause_first_download(),
            (IDD_DOWNLOADS_FLYOUT, IDC_DL_OPEN_PAGE) => {
                self.active_flyout = None;
                self.new_tab("edge://downloads");
                true
            }
            (IDD_DOWNLOADS_FLYOUT, IDC_DL_CLEAR_ALL) => {
                self.clear_completed_downloads();
                true
            }
            (IDD_DOWNLOADS_FLYOUT, IDCANCEL) => {
                self.active_flyout = None;
                true
            }

            // History flyout
            (IDD_HISTORY_FLYOUT, IDC_HIST_OPEN_SELECTED) => {
                if let Some(first) = self.history.first().cloned() {
                    self.active_flyout = None;
                    self.new_tab(&first.url);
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
                self.active_flyout = None;
                self.new_tab("edge://settings");
                true
            }
            (IDD_SETTINGS_FLYOUT, IDOK | IDCANCEL) => {
                self.active_flyout = None;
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
                }
                if self.clear_downloads_flag {
                    self.clear_completed_downloads();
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

        // Rounded Fluent tabs on the left of the tab strip.
        let tabs_right_limit = (caption_min.x - 44).max(120);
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

        let mut tabs = Vec::with_capacity(self.tabs.len());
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

        let new_tab_btn = PxRect {
            x: cursor_x.min(caption_min.x - 34).max(8),
            y: 8,
            w: 28,
            h: 28,
        };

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

        // Right toolbar hub buttons: Favorites, History, Downloads, Settings `...`.
        let settings_menu_btn = PxRect {
            x: (w - 36).max(160),
            y: btn_y,
            w: 28,
            h: 28,
        };
        let downloads_btn = PxRect {
            x: (settings_menu_btn.x - 32).max(150),
            y: btn_y,
            w: 28,
            h: 28,
        };
        let history_btn = PxRect {
            x: (downloads_btn.x - 32).max(140),
            y: btn_y,
            w: 28,
            h: 28,
        };
        let favorites_btn = PxRect {
            x: (history_btn.x - 32).max(130),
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

        // Favorites bar.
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

        // Optional Edge right sidebar.
        let content_h = (h - next_y).max(0);
        let (sidebar_rect, content_w) = if self.settings.sidebar_visible && w > SIDEBAR_WIDTH + 200
        {
            (
                Some(PxRect {
                    x: w - SIDEBAR_WIDTH,
                    y: next_y,
                    w: SIDEBAR_WIDTH,
                    h: content_h,
                }),
                w - SIDEBAR_WIDTH,
            )
        } else {
            (None, w)
        };

        let content_rect = PxRect {
            x: 0,
            y: next_y,
            w: content_w,
            h: content_h,
        };

        // Active flyout or modal dialog geometry.
        let mut menu_items = Vec::new();
        let flyout_rect = match &self.active_flyout {
            None => None,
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
            settings_menu_btn,
            favorites_bar_rect,
            favorite_items,
            sidebar_rect,
            content_rect,
            flyout_rect,
            menu_items,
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
        if layout.settings_menu_btn.contains(x, y) {
            return EdgeHitTarget::SettingsMenuButton;
        }

        // 5. Favorites bar items.
        for (idx, r) in &layout.favorite_items {
            if r.contains(x, y) {
                return EdgeHitTarget::FavoriteBarItem(*idx);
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

    pub fn handle_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let target = self.hit_test(x, y, width, height);
        match target {
            EdgeHitTarget::SettingsMenuItem(cmd_id) => self.handle_command(cmd_id),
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
            EdgeHitTarget::CaptionMinimize => true,
            EdgeHitTarget::NavBack => self.handle_command(IDM_NAV_BACK),
            EdgeHitTarget::NavForward => self.handle_command(IDM_NAV_FORWARD),
            EdgeHitTarget::NavReload => self.handle_command(IDM_NAV_RELOAD),
            EdgeHitTarget::NavHome => self.handle_command(IDM_NAV_HOME),
            EdgeHitTarget::Omnibox => {
                self.active_flyout = None;
                self.handle_command(IDM_FOCUS_OMNIBOX)
            }
            EdgeHitTarget::FavoriteStar => self.handle_command(IDM_ADD_FAVORITE),
            EdgeHitTarget::FavoritesButton => self.handle_command(IDM_OPEN_FAVORITES_FLYOUT),
            EdgeHitTarget::HistoryButton => self.handle_command(IDM_OPEN_HISTORY),
            EdgeHitTarget::DownloadsButton => self.handle_command(IDM_OPEN_DOWNLOADS),
            EdgeHitTarget::SettingsMenuButton => self.handle_command(IDM_OPEN_SETTINGS_MENU),
            EdgeHitTarget::FavoriteBarItem(idx) => {
                self.active_flyout = None;
                if let Some(fav) = self.favorites.get(idx).cloned() {
                    self.navigate_active_tab(&fav.url);
                    true
                } else {
                    false
                }
            }
            EdgeHitTarget::Sidebar => {
                self.active_flyout = None;
                self.open_settings_dialog();
                true
            }
            EdgeHitTarget::ContentArea => {
                if self.active_flyout.is_some() {
                    self.active_flyout = None;
                    return true;
                }
                self.omnibox.focused = false;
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

        // 2. Rounded Fluent tabs.
        for t in &layout.tabs {
            let tab = &self.tabs[t.index];
            let is_active = t.index == self.active_tab;
            let fill = if is_active {
                pal.active_tab_bg
            } else {
                pal.inactive_tab_bg
            };
            let radius = if self.settings.rounded_tabs { 8 } else { 0 };
            fill_rounded_top_rect(&mut buf, w, h, t.rect, radius, fill);
            if is_active {
                stroke_rect_top_sides(&mut buf, w, h, t.rect, pal.border);
            }
            // Favicon dot.
            let dot = PxRect {
                x: t.rect.x + 10,
                y: t.rect.y + 11,
                w: 12,
                h: 12,
            };
            fill_rounded_rect(&mut buf, w, h, dot, 4, tab.favicon_color);

            if !tab.pinned {
                let text_max = t
                    .close_rect
                    .map(|c| c.x - 4)
                    .unwrap_or(t.rect.x + t.rect.w - 6);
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
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cr.x + 4,
                    cr.y + 2,
                    "x",
                    pal.text_muted,
                    TextStyle::regular(11.0),
                    cr.x + cr.w,
                );
            }
        }

        // '+' New Tab button.
        fill_rounded_rect(&mut buf, w, h, layout.new_tab_btn, 6, pal.toolbar_btn_bg);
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

        // Win11 caption buttons.
        draw_caption_buttons(&mut buf, w, h, &layout, pal.text_primary);

        // 3. Fluent Toolbar.
        fill_rect_rgba(&mut buf, w, h, layout.toolbar_rect, pal.toolbar_bg);
        draw_hline(&mut buf, w, h, 0, layout.toolbar_rect.y + layout.toolbar_rect.h - 1, width as i32, pal.border);

        let can_back = self.current_tab().map(|t| t.can_go_back()).unwrap_or(false);
        let can_fwd = self.current_tab().map(|t| t.can_go_forward()).unwrap_or(false);
        draw_toolbar_btn(&mut buf, w, h, layout.back_btn, "<", can_back, false, &pal);
        draw_toolbar_btn(&mut buf, w, h, layout.forward_btn, ">", can_fwd, false, &pal);
        draw_toolbar_btn(&mut buf, w, h, layout.reload_btn, "R", true, false, &pal);
        draw_toolbar_btn(&mut buf, w, h, layout.home_btn, "H", true, false, &pal);

        // Pill-shaped Omnibox using uxtheme Edit + Fluent rounded pill overlay.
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
        fill_rounded_rect(&mut buf, w, h, layout.omnibox_rect, 15, pal.omnibox_bg);
        let omni_border = if self.omnibox.focused {
            pal.accent
        } else {
            pal.border
        };
        stroke_rect(&mut buf, w, h, layout.omnibox_rect, omni_border);

        // Security badge inside omnibox left.
        let is_secure = self.current_tab().map(|t| t.is_secure).unwrap_or(true);
        let badge_color = if is_secure {
            [0x10, 0x7C, 0x10, 0xFF]
        } else {
            pal.text_muted
        };
        draw_text_rgba32(
            &mut buf,
            w,
            layout.omnibox_rect.x + 12,
            layout.omnibox_rect.y + 8,
            if is_secure { "HTTPS" } else { "EDGE" },
            badge_color,
            TextStyle::bold(10.0),
            layout.omnibox_rect.x + 56,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            layout.omnibox_rect.x + 56,
            layout.omnibox_rect.y + 8,
            &self.omnibox.text,
            pal.text_primary,
            TextStyle::regular(12.0),
            layout.favorite_star_btn.x - 6,
        );

        // Inline Favorites star button inside omnibox.
        let star_color = if self.is_active_tab_favorited() {
            pal.accent
        } else {
            pal.text_muted
        };
        draw_text_rgba32(
            &mut buf,
            w,
            layout.favorite_star_btn.x + 7,
            layout.favorite_star_btn.y + 5,
            "*",
            star_color,
            TextStyle::bold(13.0),
            layout.favorite_star_btn.x + layout.favorite_star_btn.w,
        );

        // Hub buttons (Favorites, History, Downloads, Settings `...`).
        let fav_open = matches!(self.active_flyout, Some(ActiveFlyout::AddFavorite(_)));
        let hist_open = matches!(self.active_flyout, Some(ActiveFlyout::History(_)));
        let dl_open = matches!(self.active_flyout, Some(ActiveFlyout::Downloads(_)));
        let menu_open = matches!(self.active_flyout, Some(ActiveFlyout::SettingsMenu));

        draw_toolbar_btn(&mut buf, w, h, layout.favorites_btn, "F", true, fav_open, &pal);
        draw_toolbar_btn(&mut buf, w, h, layout.history_btn, "T", true, hist_open, &pal);
        draw_toolbar_btn(&mut buf, w, h, layout.downloads_btn, "D", true, dl_open, &pal);
        // Active download indicator dot on Downloads button.
        if self.downloads.iter().any(|d| d.status == DownloadStatus::InProgress) {
            fill_rounded_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: layout.downloads_btn.x + 19,
                    y: layout.downloads_btn.y + 3,
                    w: 6,
                    h: 6,
                },
                3,
                pal.accent,
            );
        }
        draw_toolbar_btn(&mut buf, w, h, layout.settings_menu_btn, "...", true, menu_open, &pal);

        // 4. Favorites bar.
        if let Some(fbar) = layout.favorites_bar_rect {
            fill_rect_rgba(&mut buf, w, h, fbar, pal.toolbar_bg);
            draw_hline(&mut buf, w, h, 0, fbar.y + fbar.h - 1, width as i32, pal.border);
            for (idx, r) in &layout.favorite_items {
                let fav = &self.favorites[*idx];
                fill_rounded_rect(&mut buf, w, h, *r, 6, pal.chip_bg);
                fill_rounded_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 6,
                        y: r.y + 7,
                        w: 10,
                        h: 10,
                    },
                    3,
                    fav.badge_color,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    r.x + 20,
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

        // 6. Optional Edge right sidebar.
        if let Some(sr) = layout.sidebar_rect {
            fill_rect_rgba(&mut buf, w, h, sr, pal.toolbar_bg);
            draw_vline(&mut buf, w, h, sr.x, sr.y, sr.h, pal.border);
            let badges = [
                ("C", [0x00, 0x78, 0xD4, 0xFF]),
                ("S", [0x00, 0x82, 0x72, 0xFF]),
                ("T", [0x74, 0x4D, 0xA9, 0xFF]),
                ("O", [0xD8, 0x3B, 0x01, 0xFF]),
            ];
            for (i, (glyph, color)) in badges.iter().enumerate() {
                let br = PxRect {
                    x: sr.x + 8,
                    y: sr.y + 12 + (i as i32) * 38,
                    w: 28,
                    h: 28,
                };
                if br.y + br.h < sr.y + sr.h {
                    fill_rounded_rect(&mut buf, w, h, br, 8, *color);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        br.x + 10,
                        br.y + 7,
                        glyph,
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        TextStyle::bold(11.0),
                        br.x + br.w,
                    );
                }
            }
        }

        // 7. Active Flyout or Dialog overlay.
        if let Some(frect) = layout.flyout_rect {
            self.render_flyout(&mut buf, w, h, frect, &layout, &pal);
        }

        buf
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
                // Microsoft Edge New Tab Page hero.
                let hero_w = (rect.w - 80).clamp(240, 540);
                let hero_x = rect.x + (rect.w - hero_w) / 2;
                let hero_y = rect.y + 44;

                let title = if self.in_private {
                    "InPrivate browsing"
                } else {
                    "Microsoft Edge"
                };
                draw_text_rgba32(
                    buf,
                    w,
                    hero_x,
                    hero_y,
                    title,
                    pal.text_primary,
                    TextStyle::bold(20.0),
                    hero_x + hero_w,
                );

                // Centered Bing search pill.
                let search_rect = PxRect {
                    x: hero_x,
                    y: hero_y + 36,
                    w: hero_w,
                    h: 36,
                };
                fill_rounded_rect(buf, w, h, search_rect, 18, pal.card_bg);
                stroke_rect(buf, w, h, search_rect, pal.border);
                draw_text_rgba32(
                    buf,
                    w,
                    search_rect.x + 16,
                    search_rect.y + 11,
                    &format!("Search the web with {}", self.settings.search_engine.label()),
                    pal.text_muted,
                    TextStyle::regular(12.0),
                    search_rect.x + search_rect.w - 12,
                );

                // Quick Links tiles row.
                let tile_y = search_rect.y + 56;
                for (i, fav) in self.favorites.iter().take(5).enumerate() {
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
                    fill_rounded_rect(buf, w, h, tile, 10, pal.card_bg);
                    stroke_rect(buf, w, h, tile, pal.border);
                    fill_rounded_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: tile.x + 28,
                            y: tile.y + 14,
                            w: 28,
                            h: 28,
                        },
                        8,
                        fav.badge_color,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        tile.x + 8,
                        tile.y + 52,
                        &fav.title,
                        pal.text_primary,
                        TextStyle::regular(11.0),
                        tile.x + tile.w - 6,
                    );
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
            Some(ActiveFlyout::SettingsMenu) => {
                fill_rounded_rect(buf, w, h, frect, 8, pal.card_bg);
                stroke_rect(buf, w, h, frect, pal.border);
                for (cmd_id, ir) in &layout.menu_items {
                    if let Some(item) = MENU_SETTINGS_ELLIPSIS.iter().find(|m| m.id == *cmd_id) {
                        let label = item.text.replace('\t', "  ");
                        draw_theme_text_rgba32(
                            buf,
                            w,
                            ThemeEra::Win11WinUi3,
                            ControlState::Normal,
                            ir.x + 10,
                            ir.y + 6,
                            &label,
                            Some(pal.text_primary),
                            ir.x + ir.w - 8,
                        );
                    }
                }
            }
            Some(flyout) => {
                if let Some(tree) = flyout.tree() {
                    fill_rounded_rect(buf, w, h, frect, 8, pal.card_bg);
                    stroke_rect(buf, w, h, frect, pal.border);

                    // Flyout/dialog header strip.
                    let header = PxRect {
                        x: frect.x + 1,
                        y: frect.y + 1,
                        w: frect.w - 2,
                        h: DIALOG_HEADER_HEIGHT - 1,
                    };
                    fill_rect_rgba(buf, w, h, header, pal.toolbar_bg);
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

                    // If Downloads flyout, also draw live progress fill via uxtheme ProgressBar.
                    if matches!(flyout, ActiveFlyout::Downloads(_)) {
                        if let Some(pb) = tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_DL_PROGRESS)
                        {
                            let pct = self
                                .downloads
                                .first()
                                .map(|d| d.progress_pct())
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
    toolbar_bg: [u8; 4],
    toolbar_btn_bg: [u8; 4],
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
                toolbar_bg: [0x33, 0x31, 0x42, 0xFF],
                toolbar_btn_bg: [0x3D, 0x3B, 0x4E, 0xFF],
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
                toolbar_bg: [0x3B, 0x3B, 0x3B, 0xFF],
                toolbar_btn_bg: [0x45, 0x45, 0x45, 0xFF],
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
                toolbar_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                toolbar_btn_bg: [0xF3, 0xF4, 0xF6, 0xFF],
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

fn draw_toolbar_btn(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    glyph: &str,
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
    fill_rounded_rect(buf, w, h, r, 6, bg);
    let fg = if active {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else if enabled {
        pal.text_primary
    } else {
        pal.text_muted
    };
    let tw = measure_text_px(glyph, TextStyle::bold(11.0));
    let tx = r.x + ((r.w - tw) / 2).max(2);
    draw_text_rgba32(buf, w, tx, r.y + 8, glyph, fg, TextStyle::bold(11.0), r.x + r.w - 2);
}

fn draw_caption_buttons(
    buf: &mut [u8],
    w: usize,
    _h: usize,
    layout: &EdgeLayout,
    fg: [u8; 4],
) {
    let btns = [
        (layout.caption_min, "_"),
        (layout.caption_max, "[]"),
        (layout.caption_close, "X"),
    ];
    for (r, label) in btns {
        let tw = measure_text_px(label, TextStyle::regular(11.0));
        let tx = r.x + ((r.w - tw) / 2).max(2);
        draw_text_rgba32(buf, w, tx, r.y + 9, label, fg, TextStyle::regular(11.0), r.x + r.w - 2);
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

fn stroke_rect_top_sides(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    draw_hline(buf, w, h, r.x + 4, r.y, (r.w - 8).max(0), color);
    draw_vline(buf, w, h, r.x, r.y + 4, (r.h - 4).max(0), color);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y + 4, (r.h - 4).max(0), color);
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
}
