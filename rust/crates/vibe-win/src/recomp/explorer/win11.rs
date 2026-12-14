//! Reassembled Windows 11 File Explorer (`explorer.exe`, WinUI 3 Tabs edition).
//!
//! Embeds authentic Win32 `RecompDialogSpec` templates (5 dialogs, 79 controls),
//! `RecompMenuItem` trees (7 menus covering the WinUI 3 Command Bar dropdowns,
//! rounded Modern Context Menu, Tab Context Menu, and Win11 Taskbar Menu),
//! `RecompAccel` keyboard shortcuts (26 entries), and `RT_STRING` table entries.
//!
//! Drives a live `Win11ExplorerRecomp` state machine over `RecompDialogTree::from_spec`
//! in exact `DLGTEMPLATE` HWND order with real `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`,
//! accelerator translation, multi-tab history, property sheet apply, and `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::rounded_corners_sdf::{
    clip_surface_rounded_corners_rgba32, draw_elevation_shadow_rgba32,
    fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32, CornerPreference, CornerRadii,
    ElevationPreset, Rect as SdfRect, Rgba as SdfRgba,
};
use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Windows 11 Mica Explorer visual chrome constants
// ---------------------------------------------------------------------------

/// Authentic Windows 11 Mica titlebar height in logical pixels (32px).
pub const WIN11_TITLEBAR_HEIGHT: i32 = 32;
/// Authentic Windows 11 DWM rounded corner radius (`DWMWCP_ROUND` = 8px).
pub const WIN11_CORNER_RADIUS_PX: f32 = 8.0;
/// Authentic Windows 11 outer 1px hairline border color (`#00000024`).
pub const WIN11_BORDER_RGBA: [u8; 4] = [0x00, 0x00, 0x00, 0x24];
/// Authentic Windows 11 caption button width (46x32 per Minimize/Maximize/Close).
pub const WIN11_CAPTION_BTN_WIDTH: i32 = 46;
/// Default Snap Layouts hover flyout width in logical pixels (3x2 grid).
pub const WIN11_SNAP_FLYOUT_WIDTH: i32 = 248;
/// Default Snap Layouts hover flyout height in logical pixels.
pub const WIN11_SNAP_FLYOUT_HEIGHT: i32 = 136;

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 window class / message identifiers
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "explorer.exe";
pub const PE_EDITION_TAG: &str = "Win11 WinUI3 Tabs";
pub const PE_OS_BUILD: &str = "10.0.22631";

pub const CLASS_CABINET: &str = "CabinetWClass";
pub const CLASS_SHELL_TAB: &str = "ShellTabWindowClass";
pub const CLASS_XAML_BRIDGE: &str = "Microsoft.UI.Content.DesktopChildSiteBridge";
pub const CLASS_DESKTOP_BRIDGE: &str = "Windows.UI.Composition.DesktopWindowContentBridge";
pub const CLASS_DUI_VIEW: &str = "DUIViewWndClassName";
pub const CLASS_DIRECT_UI: &str = "DirectUIHWND";
pub const CLASS_DEF_VIEW: &str = "SHELLDLL_DefView";
pub const CLASS_SHELL_TRAY: &str = "Shell_TrayWnd";
pub const CLASS_TRAY_NOTIFY: &str = "TrayNotifyWnd";
pub const CLASS_TRAY_CLOCK: &str = "TrayClockWClass";

// Standard Win32 messages and notification codes.
pub const WM_SIZE: u32 = 0x0005;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;

pub const NM_DBLCLK: u32 = 0xFFFF_FFFD; // (UINT)(-3)
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // (UINT)(-101)
pub const PSN_APPLY: u32 = 0xFFFF_FF36; // (UINT)(-202)
pub const TVN_SELCHANGEDW: u32 = 0xFFFF_FE3D; // (UINT)(-451)
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // (UINT)(-551)

// Win32 control style bitmasks.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const LVS_REPORT: u32 = 0x0000_0001;
const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;
const TVS_HASBUTTONS: u32 = 0x0000_0001;
const TVS_SHOWSELALWAYS: u32 = 0x0000_0020;

const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_CHECKBOX: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_RADIO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | BS_GROUPBOX;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_EDIT: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL;
const STYLE_TAB: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP;
const STYLE_TREE: u32 =
    WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | TVS_HASBUTTONS | TVS_SHOWSELALWAYS;
const STYLE_LIST: u32 =
    WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LVS_REPORT | LVS_SHOWSELALWAYS;
const STYLE_STATUS: u32 = WS_CHILD | WS_VISIBLE;

// Win32 menu item flags.
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Win32 accelerator flags (FVIRTKEY = 0x01, FSHIFT = 0x04, FCONTROL = 0x08, FALT = 0x10).
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// ---------------------------------------------------------------------------
// Dialog resource IDs
// ---------------------------------------------------------------------------

pub const IDD_EXPLORER_MAIN: u32 = 1001;
pub const IDD_RUN_DIALOG: u32 = 1003;
pub const IDD_PROPERTIES_GENERAL: u32 = 1041;
pub const IDD_FOLDER_OPTIONS_GENERAL: u32 = 29952;
pub const IDD_FOLDER_OPTIONS_VIEW: u32 = 29953;

// Standard dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_APPLY: u32 = 12321;

// Main Explorer window (IDD_EXPLORER_MAIN = 1001) control IDs.
pub const IDC_TAB_STRIP: u32 = 1100;
pub const IDC_TAB_NEW: u32 = 1101;
pub const IDC_TAB_CLOSE: u32 = 1102;
pub const IDC_NAV_BACK: u32 = 1110;
pub const IDC_NAV_FORWARD: u32 = 1111;
pub const IDC_NAV_UP: u32 = 1112;
pub const IDC_NAV_REFRESH: u32 = 1113;
pub const IDC_ADDRESS_BAR: u32 = 1114;
pub const IDC_SEARCH_BOX: u32 = 1115;
pub const IDC_CMD_NEW: u32 = 1120;
pub const IDC_CMD_CUT: u32 = 1121;
pub const IDC_CMD_COPY: u32 = 1122;
pub const IDC_CMD_PASTE: u32 = 1123;
pub const IDC_CMD_RENAME: u32 = 1124;
pub const IDC_CMD_SHARE: u32 = 1125;
pub const IDC_CMD_DELETE: u32 = 1126;
pub const IDC_CMD_SORT: u32 = 1127;
pub const IDC_CMD_VIEW: u32 = 1128;
pub const IDC_CMD_MORE: u32 = 1129;
pub const IDC_CMD_DETAILS: u32 = 1130;
pub const IDC_NAV_TREE: u32 = 1140;
pub const IDC_FOLDER_LIST: u32 = 1141;
pub const IDC_DETAILS_PANE: u32 = 1142;
pub const IDC_STATUS_BAR: u32 = 1150;

// Folder Options General (IDD_FOLDER_OPTIONS_GENERAL = 29952) control IDs.
pub const IDC_OPEN_EXPLORER_TO: u32 = 30101;
pub const IDC_SAME_WINDOW: u32 = 30102;
pub const IDC_SEPARATE_WINDOW: u32 = 30103;
pub const IDC_SINGLE_CLICK: u32 = 30104;
pub const IDC_DOUBLE_CLICK: u32 = 30105;
pub const IDC_PRIVACY_RECENT_FILES: u32 = 30110;
pub const IDC_PRIVACY_FREQUENT_FOLDERS: u32 = 30111;
pub const IDC_PRIVACY_OFFICE: u32 = 30112;
pub const IDC_PRIVACY_CLEAR: u32 = 30113;
pub const IDC_RESTORE_DEFAULTS: u32 = 30114;

// Folder Options View (IDD_FOLDER_OPTIONS_VIEW = 29953) control IDs.
pub const IDC_APPLY_TO_FOLDERS: u32 = 30201;
pub const IDC_RESET_FOLDERS: u32 = 30202;
pub const IDC_ADVANCED_TREE: u32 = 30203;
pub const IDC_OPT_SHOW_HIDDEN: u32 = 30210;
pub const IDC_OPT_HIDE_EXT: u32 = 30211;
pub const IDC_OPT_CHECKBOXES: u32 = 30212;
pub const IDC_OPT_COMPACT_VIEW: u32 = 30213;
pub const IDC_OPT_ALWAYS_ICONS: u32 = 30214;
pub const IDC_VIEW_RESTORE_DEFAULTS: u32 = 30220;

// Properties General (IDD_PROPERTIES_GENERAL = 1041) control IDs.
pub const IDC_PROP_ICON: u32 = 13057;
pub const IDC_PROP_NAME: u32 = 13156;
pub const IDC_PROP_TYPE_VAL: u32 = 13059;
pub const IDC_PROP_LOC_VAL: u32 = 13061;
pub const IDC_PROP_SIZE_VAL: u32 = 13063;
pub const IDC_PROP_DISK_VAL: u32 = 13065;
pub const IDC_PROP_CREATED_VAL: u32 = 13067;
pub const IDC_PROP_READONLY: u32 = 13075;
pub const IDC_PROP_HIDDEN: u32 = 13076;
pub const IDC_PROP_ADVANCED: u32 = 13077;

// Run dialog (IDD_RUN_DIALOG = 1003) control IDs.
pub const IDC_RUN_ICON: u32 = 12297;
pub const IDC_RUN_PROMPT: u32 = 12289;
pub const IDC_RUN_EDIT: u32 = 12298;
pub const IDC_RUN_BROWSE: u32 = 12288;

// ---------------------------------------------------------------------------
// Authentic WM_COMMAND identifiers (Win11 Tabbed Explorer + Shell32 SFVIDM)
// ---------------------------------------------------------------------------

// Tab management commands.
pub const IDM_TAB_NEW: u32 = 0x7140;
pub const IDM_TAB_CLOSE: u32 = 0x7141;
pub const IDM_TAB_DUPLICATE: u32 = 0x7142;
pub const IDM_TAB_CLOSE_OTHERS: u32 = 0x7143;
pub const IDM_TAB_CLOSE_RIGHT: u32 = 0x7144;
pub const IDM_TAB_MOVE_NEW_WINDOW: u32 = 0x7145;
pub const IDM_TAB_NEXT: u32 = 0x7146;
pub const IDM_TAB_PREV: u32 = 0x7147;
pub const IDM_NEW_WINDOW: u32 = 0x7148;

// Navigation and focus commands.
pub const IDM_NAV_BACK: u32 = 0xA100;
pub const IDM_NAV_FORWARD: u32 = 0xA101;
pub const IDM_NAV_UP: u32 = 0xA022;
pub const IDM_NAV_REFRESH: u32 = 0xA220;
pub const IDM_FOCUS_ADDRESS: u32 = 0xA110;
pub const IDM_FOCUS_SEARCH: u32 = 0xA111;
pub const IDM_TOGGLE_FULLSCREEN: u32 = 0xA222;

// New item creation commands.
pub const IDM_NEW_FOLDER: u32 = 0x7103;
pub const IDM_NEW_SHORTCUT: u32 = 0x7104;
pub const IDM_NEW_TEXT_DOC: u32 = 0x7105;
pub const IDM_NEW_BITMAP: u32 = 0x7106;
pub const IDM_NEW_ZIP: u32 = 0x710A;

// Clipboard, edit, and selection commands.
pub const IDM_EDIT_CUT: u32 = 0x7018;
pub const IDM_EDIT_COPY: u32 = 0x7019;
pub const IDM_EDIT_PASTE: u32 = 0x701A;
pub const IDM_EDIT_UNDO: u32 = 0x701B;
pub const IDM_EDIT_REDO: u32 = 0x7107;
pub const IDM_EDIT_DELETE: u32 = 0x7011;
pub const IDM_EDIT_RENAME: u32 = 0x7012;
pub const IDM_EDIT_SHARE: u32 = 0x7121;
pub const IDM_SELECT_ALL: u32 = 0x7021;
pub const IDM_SELECT_INVERT: u32 = 0x7022;
pub const IDM_SELECT_NONE: u32 = 0x7023;
pub const IDM_COPY_AS_PATH: u32 = 0x7150;
pub const IDM_COMPRESS_TO_ZIP: u32 = 0x7151;
pub const IDM_OPEN_ITEM: u32 = 0x7101;
pub const IDM_OPEN_IN_NEW_TAB: u32 = 0x7152;
pub const IDM_OPEN_IN_NEW_WINDOW: u32 = 0x7153;
pub const IDM_PIN_QUICK_ACCESS: u32 = 0x7108;
pub const IDM_PIN_TO_START: u32 = 0x7154;
pub const IDM_OPEN_IN_TERMINAL: u32 = 0x7155;
pub const IDM_SHOW_MORE_OPTIONS: u32 = 0x7156;
pub const IDM_PROPERTIES: u32 = 0x7013;
pub const IDM_FOLDER_OPTIONS: u32 = 0xA023;

// Sort and Group By commands.
pub const IDM_SORT_NAME: u32 = 0x7130;
pub const IDM_SORT_SIZE: u32 = 0x7131;
pub const IDM_SORT_TYPE: u32 = 0x7132;
pub const IDM_SORT_DATE_MODIFIED: u32 = 0x7133;
pub const IDM_SORT_ASCENDING: u32 = 0x7134;
pub const IDM_SORT_DESCENDING: u32 = 0x7135;
pub const IDM_GROUP_NAME: u32 = 0x7136;
pub const IDM_GROUP_DATE_MODIFIED: u32 = 0x7137;
pub const IDM_GROUP_TYPE: u32 = 0x7138;
pub const IDM_GROUP_SIZE: u32 = 0x7139;
pub const IDM_GROUP_NONE: u32 = 0x713A;
pub const IDM_CHOOSE_DETAILS: u32 = 0x7033;

// View mode and layout pane commands.
pub const IDM_VIEW_EXTRA_LARGE: u32 = 0x704D;
pub const IDM_VIEW_LARGE: u32 = 0x704E;
pub const IDM_VIEW_MEDIUM: u32 = 0x704F;
pub const IDM_VIEW_SMALL: u32 = 0x702A;
pub const IDM_VIEW_LIST: u32 = 0x702B;
pub const IDM_VIEW_DETAILS: u32 = 0x702C;
pub const IDM_VIEW_TILES: u32 = 0x702E;
pub const IDM_VIEW_CONTENT: u32 = 0x7050;
pub const IDM_TOGGLE_COMPACT_VIEW: u32 = 0x7160;
pub const IDM_TOGGLE_NAV_PANE: u32 = 0x7113;
pub const IDM_TOGGLE_DETAILS_PANE: u32 = 0x7111;
pub const IDM_TOGGLE_PREVIEW_PANE: u32 = 0x7112;
pub const IDM_TOGGLE_CHECKBOXES: u32 = 0x7161;
pub const IDM_TOGGLE_FILE_EXTENSIONS: u32 = 0x7162;
pub const IDM_TOGGLE_HIDDEN_ITEMS: u32 = 0x7163;

// Shell / Taskbar commands.
pub const IDM_TASKBAR_TASKMGR: u32 = 420;
pub const IDM_TASKBAR_SETTINGS: u32 = 413;
pub const IDM_SHELL_RUN: u32 = 401;

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec templates (5 dialogs, 68 controls)
// ---------------------------------------------------------------------------

pub const DLG_EXPLORER_MAIN_CONTROLS: &[RecompControlSpec] = &[
    // Top WinUI 3 Tab Strip band (y = 2..18).
    RecompControlSpec {
        id: IDC_TAB_STRIP,
        class_name: "SysTabControl32",
        text: "Home",
        style: STYLE_TAB,
        ex_style: 0,
        x: 4,
        y: 2,
        cx: 416,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_TAB_NEW,
        class_name: "BUTTON",
        text: "+",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 422,
        y: 2,
        cx: 24,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_TAB_CLOSE,
        class_name: "BUTTON",
        text: "x",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 448,
        y: 2,
        cx: 24,
        cy: 16,
    },
    // Navigation & Address Bar band (y = 21..37).
    RecompControlSpec {
        id: IDC_NAV_BACK,
        class_name: "BUTTON",
        text: "<",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 4,
        y: 21,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NAV_FORWARD,
        class_name: "BUTTON",
        text: ">",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 24,
        y: 21,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NAV_UP,
        class_name: "BUTTON",
        text: "^",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 44,
        y: 21,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NAV_REFRESH,
        class_name: "BUTTON",
        text: "R",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 64,
        y: 21,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_ADDRESS_BAR,
        class_name: "EDIT",
        text: "Home",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 86,
        y: 21,
        cx: 274,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SEARCH_BOX,
        class_name: "EDIT",
        text: "Search Home",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 364,
        y: 21,
        cx: 112,
        cy: 16,
    },
    // WinUI 3 Command Bar band (y = 40..56).
    RecompControlSpec {
        id: IDC_CMD_NEW,
        class_name: "BUTTON",
        text: "&New",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 4,
        y: 40,
        cx: 38,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_CUT,
        class_name: "BUTTON",
        text: "Cut",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 46,
        y: 40,
        cx: 28,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_COPY,
        class_name: "BUTTON",
        text: "Copy",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 76,
        y: 40,
        cx: 32,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_PASTE,
        class_name: "BUTTON",
        text: "Paste",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 110,
        y: 40,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_RENAME,
        class_name: "BUTTON",
        text: "Rename",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 146,
        y: 40,
        cx: 40,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_SHARE,
        class_name: "BUTTON",
        text: "Share",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 188,
        y: 40,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_DELETE,
        class_name: "BUTTON",
        text: "Delete",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 224,
        y: 40,
        cx: 36,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_SORT,
        class_name: "BUTTON",
        text: "Sort",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 266,
        y: 40,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_VIEW,
        class_name: "BUTTON",
        text: "View",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 302,
        y: 40,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_MORE,
        class_name: "BUTTON",
        text: "...",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 338,
        y: 40,
        cx: 22,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CMD_DETAILS,
        class_name: "BUTTON",
        text: "Details",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 426,
        y: 40,
        cx: 50,
        cy: 16,
    },
    // Workspace panes (y = 60..292).
    RecompControlSpec {
        id: IDC_NAV_TREE,
        class_name: "SysTreeView32",
        text: "Home",
        style: STYLE_TREE,
        ex_style: WS_EX_CLIENTEDGE,
        x: 4,
        y: 60,
        cx: 108,
        cy: 232,
    },
    RecompControlSpec {
        id: IDC_FOLDER_LIST,
        class_name: "SysListView32",
        text: "Desktop; Downloads; Documents; Pictures",
        style: STYLE_LIST,
        ex_style: WS_EX_CLIENTEDGE,
        x: 116,
        y: 60,
        cx: 360,
        cy: 232,
    },
    RecompControlSpec {
        id: IDC_DETAILS_PANE,
        class_name: "STATIC",
        text: "Select a single file to get more information",
        style: WS_CHILD | WS_BORDER,
        ex_style: 0,
        x: 376,
        y: 60,
        cx: 100,
        cy: 232,
    },
    // Status Bar (y = 295..308).
    RecompControlSpec {
        id: IDC_STATUS_BAR,
        class_name: "msctls_statusbar32",
        text: "4 items",
        style: STYLE_STATUS,
        ex_style: 0,
        x: 0,
        y: 295,
        cx: 480,
        cy: 13,
    },
];

pub const DLG_EXPLORER_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EXPLORER_MAIN,
    title: "Home - File Explorer",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x14CF_0048,
    ex_style: 0x0000_0100,
    x: 0,
    y: 0,
    cx: 480,
    cy: 310,
    controls: DLG_EXPLORER_MAIN_CONTROLS,
};

pub const DLG_FOLDER_OPTIONS_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 30100,
        class_name: "STATIC",
        text: "Open File Explorer to:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 82,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPEN_EXPLORER_TO,
        class_name: "COMBOBOX",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | 0x0003,
        ex_style: 0,
        x: 96,
        y: 10,
        cx: 120,
        cy: 48,
    },
    RecompControlSpec {
        id: 30120,
        class_name: "BUTTON",
        text: "Browse folders",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 28,
        cx: 213,
        cy: 40,
    },
    RecompControlSpec {
        id: IDC_SAME_WINDOW,
        class_name: "BUTTON",
        text: "Open each folder in the sa&me window",
        style: STYLE_RADIO | WS_GROUP,
        ex_style: 0,
        x: 16,
        y: 40,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SEPARATE_WINDOW,
        class_name: "BUTTON",
        text: "Open each folder in its o&wn window",
        style: STYLE_RADIO,
        ex_style: 0,
        x: 16,
        y: 53,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: 30121,
        class_name: "BUTTON",
        text: "Click items as follows",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 72,
        cx: 213,
        cy: 40,
    },
    RecompControlSpec {
        id: IDC_SINGLE_CLICK,
        class_name: "BUTTON",
        text: "&Single-click to open an item (point to select)",
        style: STYLE_RADIO | WS_GROUP,
        ex_style: 0,
        x: 16,
        y: 84,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DOUBLE_CLICK,
        class_name: "BUTTON",
        text: "&Double-click to open an item (single-click to select)",
        style: STYLE_RADIO,
        ex_style: 0,
        x: 16,
        y: 97,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: 30122,
        class_name: "BUTTON",
        text: "Privacy",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 116,
        cx: 213,
        cy: 68,
    },
    RecompControlSpec {
        id: IDC_PRIVACY_RECENT_FILES,
        class_name: "BUTTON",
        text: "Show recently used files",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 128,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRIVACY_FREQUENT_FOLDERS,
        class_name: "BUTTON",
        text: "Show frequently used folders",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 141,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRIVACY_OFFICE,
        class_name: "BUTTON",
        text: "Show files from Office.com",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 154,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRIVACY_CLEAR,
        class_name: "BUTTON",
        text: "&Clear",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 162,
        y: 166,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RESTORE_DEFAULTS,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 7,
        y: 192,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 84,
        y: 192,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 130,
        y: 192,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 176,
        y: 192,
        cx: 44,
        cy: 14,
    },
];

pub const DLG_FOLDER_OPTIONS_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FOLDER_OPTIONS_GENERAL,
    title: "Folder Options - General",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00CC,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_FOLDER_OPTIONS_GENERAL_CONTROLS,
};

pub const DLG_FOLDER_OPTIONS_VIEW_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 30200,
        class_name: "BUTTON",
        text: "Folder views",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 213,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_APPLY_TO_FOLDERS,
        class_name: "BUTTON",
        text: "Apply to Fo&lders",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 16,
        y: 26,
        cx: 92,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RESET_FOLDERS,
        class_name: "BUTTON",
        text: "&Reset Folders",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 116,
        y: 26,
        cx: 92,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADVANCED_TREE,
        class_name: "SysTreeView32",
        text: "Advanced settings",
        style: STYLE_TREE,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 54,
        cx: 213,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_OPT_SHOW_HIDDEN,
        class_name: "BUTTON",
        text: "Show hidden files, folders, and drives",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 12,
        y: 115,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_HIDE_EXT,
        class_name: "BUTTON",
        text: "Hide extensions for known file types",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 12,
        y: 128,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_CHECKBOXES,
        class_name: "BUTTON",
        text: "Use check boxes to select items",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 12,
        y: 141,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_COMPACT_VIEW,
        class_name: "BUTTON",
        text: "Decrease space between items (compact view)",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 12,
        y: 154,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_ALWAYS_ICONS,
        class_name: "BUTTON",
        text: "Always show icons, never thumbnails",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 12,
        y: 167,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VIEW_RESTORE_DEFAULTS,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 7,
        y: 192,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 84,
        y: 192,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 130,
        y: 192,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 176,
        y: 192,
        cx: 44,
        cy: 14,
    },
];

pub const DLG_FOLDER_OPTIONS_VIEW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FOLDER_OPTIONS_VIEW,
    title: "Folder Options - View",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00CC,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_FOLDER_OPTIONS_VIEW_CONTROLS,
};

pub const DLG_PROPERTIES_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROP_ICON,
        class_name: "STATIC",
        text: "",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 24,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_PROP_NAME,
        class_name: "EDIT",
        text: "Documents",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 44,
        y: 14,
        cx: 172,
        cy: 14,
    },
    RecompControlSpec {
        id: 13058,
        class_name: "STATIC",
        text: "Type:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_TYPE_VAL,
        class_name: "STATIC",
        text: "File folder",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 64,
        y: 44,
        cx: 152,
        cy: 10,
    },
    RecompControlSpec {
        id: 13060,
        class_name: "STATIC",
        text: "Location:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 58,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_LOC_VAL,
        class_name: "STATIC",
        text: "C:\\Users\\User",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 64,
        y: 58,
        cx: 152,
        cy: 10,
    },
    RecompControlSpec {
        id: 13062,
        class_name: "STATIC",
        text: "Size:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 72,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_SIZE_VAL,
        class_name: "STATIC",
        text: "0 bytes",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 64,
        y: 72,
        cx: 152,
        cy: 10,
    },
    RecompControlSpec {
        id: 13064,
        class_name: "STATIC",
        text: "Size on disk:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 86,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_DISK_VAL,
        class_name: "STATIC",
        text: "0 bytes",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 64,
        y: 86,
        cx: 152,
        cy: 10,
    },
    RecompControlSpec {
        id: 13066,
        class_name: "STATIC",
        text: "Created:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 104,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_CREATED_VAL,
        class_name: "STATIC",
        text: "2026-12-14",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 64,
        y: 104,
        cx: 152,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_READONLY,
        class_name: "BUTTON",
        text: "&Read-only",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 64,
        y: 128,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_HIDDEN,
        class_name: "BUTTON",
        text: "&Hidden",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 130,
        y: 128,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_ADVANCED,
        class_name: "BUTTON",
        text: "Ad&vanced...",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 162,
        y: 146,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 84,
        y: 192,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 130,
        y: 192,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 176,
        y: 192,
        cx: 44,
        cy: 14,
    },
];

pub const DLG_PROPERTIES_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPERTIES_GENERAL,
    title: "Properties",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00CC,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_PROPERTIES_GENERAL_CONTROLS,
};

pub const DLG_RUN_DIALOG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_RUN_ICON,
        class_name: "STATIC",
        text: "",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 22,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_RUN_PROMPT,
        class_name: "STATIC",
        text: "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 38,
        y: 10,
        cx: 180,
        cy: 26,
    },
    RecompControlSpec {
        id: 12290,
        class_name: "STATIC",
        text: "&Open:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RUN_EDIT,
        class_name: "EDIT",
        text: "",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 38,
        y: 42,
        cx: 180,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 62,
        y: 74,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 116,
        y: 74,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RUN_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 170,
        y: 74,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_RUN_DIALOG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RUN_DIALOG,
    title: "Run",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00CC,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 100,
    controls: DLG_RUN_DIALOG_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_EXPLORER_MAIN,
    &DLG_FOLDER_OPTIONS_GENERAL,
    &DLG_FOLDER_OPTIONS_VIEW,
    &DLG_PROPERTIES_GENERAL,
    &DLG_RUN_DIALOG,
];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees (7 Win11 File Explorer menus)
// ---------------------------------------------------------------------------

pub const MENU_COMMAND_BAR_NEW: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_NEW_FOLDER, flags: MF_STRING, text: "&Folder", children: &[] },
    RecompMenuItem { id: IDM_NEW_SHORTCUT, flags: MF_STRING, text: "&Shortcut", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_NEW_BITMAP, flags: MF_STRING, text: "Bitmap image", children: &[] },
    RecompMenuItem { id: IDM_NEW_TEXT_DOC, flags: MF_STRING, text: "Text Document", children: &[] },
    RecompMenuItem { id: IDM_NEW_ZIP, flags: MF_STRING, text: "Compressed (zipped) Folder", children: &[] },
];

pub const MENU_GROUP_BY_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_GROUP_NAME, flags: MF_STRING, text: "Name", children: &[] },
    RecompMenuItem { id: IDM_GROUP_DATE_MODIFIED, flags: MF_STRING, text: "Date modified", children: &[] },
    RecompMenuItem { id: IDM_GROUP_TYPE, flags: MF_STRING, text: "Type", children: &[] },
    RecompMenuItem { id: IDM_GROUP_SIZE, flags: MF_STRING, text: "Size", children: &[] },
    RecompMenuItem { id: IDM_GROUP_NONE, flags: MF_STRING, text: "(None)", children: &[] },
];

pub const MENU_COMMAND_BAR_SORT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_SORT_NAME, flags: MF_STRING, text: "Name", children: &[] },
    RecompMenuItem { id: IDM_SORT_DATE_MODIFIED, flags: MF_STRING, text: "Date modified", children: &[] },
    RecompMenuItem { id: IDM_SORT_TYPE, flags: MF_STRING, text: "Type", children: &[] },
    RecompMenuItem { id: IDM_SORT_SIZE, flags: MF_STRING, text: "Size", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SORT_ASCENDING, flags: MF_STRING, text: "Ascending", children: &[] },
    RecompMenuItem { id: IDM_SORT_DESCENDING, flags: MF_STRING, text: "Descending", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Group by", children: MENU_GROUP_BY_SUBMENU },
    RecompMenuItem { id: IDM_CHOOSE_DETAILS, flags: MF_STRING, text: "More...", children: &[] },
];

pub const MENU_VIEW_SHOW_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TOGGLE_NAV_PANE, flags: MF_STRING, text: "Navigation pane", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_DETAILS_PANE, flags: MF_STRING, text: "Details pane\tAlt+Shift+P", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_PREVIEW_PANE, flags: MF_STRING, text: "Preview pane\tAlt+P", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_CHECKBOXES, flags: MF_STRING, text: "Item check boxes", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_FILE_EXTENSIONS, flags: MF_STRING, text: "File name extensions", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_HIDDEN_ITEMS, flags: MF_STRING, text: "Hidden items", children: &[] },
];

pub const MENU_COMMAND_BAR_VIEW: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_VIEW_EXTRA_LARGE, flags: MF_STRING, text: "Extra large icons", children: &[] },
    RecompMenuItem { id: IDM_VIEW_LARGE, flags: MF_STRING, text: "Large icons", children: &[] },
    RecompMenuItem { id: IDM_VIEW_MEDIUM, flags: MF_STRING, text: "Medium icons", children: &[] },
    RecompMenuItem { id: IDM_VIEW_SMALL, flags: MF_STRING, text: "Small icons", children: &[] },
    RecompMenuItem { id: IDM_VIEW_LIST, flags: MF_STRING, text: "List", children: &[] },
    RecompMenuItem { id: IDM_VIEW_DETAILS, flags: MF_STRING, text: "Details", children: &[] },
    RecompMenuItem { id: IDM_VIEW_TILES, flags: MF_STRING, text: "Tiles", children: &[] },
    RecompMenuItem { id: IDM_VIEW_CONTENT, flags: MF_STRING, text: "Content", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TOGGLE_COMPACT_VIEW, flags: MF_STRING, text: "Compact view", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Show", children: MENU_VIEW_SHOW_SUBMENU },
];

pub const MENU_COMMAND_BAR_OVERFLOW: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EDIT_UNDO, flags: MF_STRING, text: "Undo\tCtrl+Z", children: &[] },
    RecompMenuItem { id: IDM_EDIT_REDO, flags: MF_STRING, text: "Redo\tCtrl+Y", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SELECT_ALL, flags: MF_STRING, text: "Select all\tCtrl+A", children: &[] },
    RecompMenuItem { id: IDM_SELECT_NONE, flags: MF_STRING, text: "Select none", children: &[] },
    RecompMenuItem { id: IDM_SELECT_INVERT, flags: MF_STRING, text: "Invert selection", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PROPERTIES, flags: MF_STRING, text: "Properties\tAlt+Enter", children: &[] },
    RecompMenuItem { id: IDM_FOLDER_OPTIONS, flags: MF_STRING, text: "Options", children: &[] },
];

pub const MENU_MODERN_CONTEXT_ITEM: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_OPEN_ITEM, flags: MF_STRING, text: "Open", children: &[] },
    RecompMenuItem { id: IDM_OPEN_IN_NEW_TAB, flags: MF_STRING, text: "Open in new tab", children: &[] },
    RecompMenuItem { id: IDM_OPEN_IN_NEW_WINDOW, flags: MF_STRING, text: "Open in new window", children: &[] },
    RecompMenuItem { id: IDM_PIN_QUICK_ACCESS, flags: MF_STRING, text: "Pin to Quick access", children: &[] },
    RecompMenuItem { id: IDM_PIN_TO_START, flags: MF_STRING, text: "Pin to Start", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_COPY_AS_PATH, flags: MF_STRING, text: "Copy as path\tCtrl+Shift+C", children: &[] },
    RecompMenuItem { id: IDM_COMPRESS_TO_ZIP, flags: MF_STRING, text: "Compress to ZIP file", children: &[] },
    RecompMenuItem { id: IDM_OPEN_IN_TERMINAL, flags: MF_STRING, text: "Open in Terminal", children: &[] },
    RecompMenuItem { id: IDM_PROPERTIES, flags: MF_STRING, text: "Properties\tAlt+Enter", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SHOW_MORE_OPTIONS, flags: MF_STRING, text: "Show more options\tShift+F10", children: &[] },
];

pub const MENU_TAB_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TAB_DUPLICATE, flags: MF_STRING, text: "Duplicate tab", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TAB_CLOSE, flags: MF_STRING, text: "Close tab\tCtrl+W", children: &[] },
    RecompMenuItem { id: IDM_TAB_CLOSE_OTHERS, flags: MF_STRING, text: "Close other tabs", children: &[] },
    RecompMenuItem { id: IDM_TAB_CLOSE_RIGHT, flags: MF_STRING, text: "Close tabs to the right", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TAB_MOVE_NEW_WINDOW, flags: MF_STRING, text: "Move tab to new window", children: &[] },
];

pub const MENU_TASKBAR_WIN11: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TASKBAR_TASKMGR, flags: MF_STRING, text: "Task Manager", children: &[] },
    RecompMenuItem { id: IDM_TASKBAR_SETTINGS, flags: MF_STRING, text: "Taskbar settings", children: &[] },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (2040, MENU_COMMAND_BAR_NEW),
    (2041, MENU_COMMAND_BAR_SORT),
    (2042, MENU_COMMAND_BAR_VIEW),
    (2043, MENU_COMMAND_BAR_OVERFLOW),
    (2044, MENU_MODERN_CONTEXT_ITEM),
    (2045, MENU_TAB_CONTEXT),
    (2046, MENU_TASKBAR_WIN11),
];

// ---------------------------------------------------------------------------
// Authentic RecompAccel table (26 Win11 Tabbed File Explorer accelerators)
// ---------------------------------------------------------------------------

pub const ACCEL_WIN11_EXPLORER: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'T' as u16, cmd: IDM_TAB_NEW as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'W' as u16, cmd: IDM_TAB_CLOSE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x09, cmd: IDM_TAB_NEXT as u16 }, // VK_TAB
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x09, cmd: IDM_TAB_PREV as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: IDM_NEW_WINDOW as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'N' as u16, cmd: IDM_NEW_FOLDER as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'L' as u16, cmd: IDM_FOCUS_ADDRESS as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'D' as u16, cmd: IDM_FOCUS_ADDRESS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'F' as u16, cmd: IDM_FOCUS_SEARCH as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'E' as u16, cmd: IDM_FOCUS_SEARCH as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x25, cmd: IDM_NAV_BACK as u16 }, // VK_LEFT
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x27, cmd: IDM_NAV_FORWARD as u16 }, // VK_RIGHT
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x26, cmd: IDM_NAV_UP as u16 }, // VK_UP
    RecompAccel { virt: FVIRTKEY, key: 0x74, cmd: IDM_NAV_REFRESH as u16 }, // VK_F5
    RecompAccel { virt: FVIRTKEY, key: 0x71, cmd: IDM_EDIT_RENAME as u16 }, // VK_F2
    RecompAccel { virt: FVIRTKEY, key: 0x2E, cmd: IDM_EDIT_DELETE as u16 }, // VK_DELETE
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'X' as u16, cmd: IDM_EDIT_CUT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'C' as u16, cmd: IDM_EDIT_COPY as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'V' as u16, cmd: IDM_EDIT_PASTE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'C' as u16, cmd: IDM_COPY_AS_PATH as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Z' as u16, cmd: IDM_EDIT_UNDO as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Y' as u16, cmd: IDM_EDIT_REDO as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'A' as u16, cmd: IDM_SELECT_ALL as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x0D, cmd: IDM_PROPERTIES as u16 }, // VK_RETURN
    RecompAccel { virt: FVIRTKEY | FALT, key: b'P' as u16, cmd: IDM_TOGGLE_PREVIEW_PANE as u16 },
    RecompAccel { virt: FVIRTKEY | FALT | FSHIFT, key: b'P' as u16, cmd: IDM_TOGGLE_DETAILS_PANE as u16 },
];

// ---------------------------------------------------------------------------
// Authentic RT_STRING table subset
// ---------------------------------------------------------------------------

pub const STRING_TABLE: &[(u32, &str)] = &[
    (509, "File Explorer"),
    (510, "Home"),
    (511, "Gallery"),
    (512, "This PC"),
    (513, "Network"),
    (514, "New tab"),
    (515, "Show more options"),
    (516, "Folder Options"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, s)| *s)
}

// ---------------------------------------------------------------------------
// Live Win11 WinUI 3 Tabbed Explorer State Machine
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11ViewMode {
    ExtraLargeIcons,
    LargeIcons,
    MediumIcons,
    SmallIcons,
    List,
    Details,
    Tiles,
    Content,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11SortField {
    Name,
    DateModified,
    Type,
    Size,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11SortOrder {
    Ascending,
    Descending,
}

/// Windows 11 caption button slots in the 32px Mica titlebar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11CaptionButton {
    Minimize,
    Maximize,
    Close,
}

/// Windows 11 Snap Layouts templates shown when hovering the Maximize button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11SnapLayoutKind {
    /// Two equal 50% | 50% vertical halves.
    Split5050,
    /// Asymmetric 66% | 33% split.
    Split6633,
    /// Three equal 33% | 33% | 33% columns.
    ThreeColumns,
    /// 50% left half with two 50%x50% right quarters.
    MainAndTwoRight,
    /// Four equal 2x2 quadrants.
    FourQuadrants,
    /// 25% | 50% | 25% ultrawide focus layout.
    CenterFocus,
}

/// Concrete Snap Layout zone selected from the Win 11 Snap Layouts flyout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win11SnapZone {
    pub layout: Win11SnapLayoutKind,
    pub zone_index: u8,
    /// Relative work-area rectangle in integer percentages `(x_pct, y_pct, w_pct, h_pct)`.
    pub bounds_pct: (u8, u8, u8, u8),
}

const SNAP_ZONES_SPLIT_50_50: &[(u8, u8, u8, u8)] = &[(0, 0, 50, 100), (50, 0, 50, 100)];
const SNAP_ZONES_SPLIT_66_33: &[(u8, u8, u8, u8)] = &[(0, 0, 66, 100), (66, 0, 34, 100)];
const SNAP_ZONES_THREE_COLS: &[(u8, u8, u8, u8)] =
    &[(0, 0, 33, 100), (33, 0, 34, 100), (67, 0, 33, 100)];
const SNAP_ZONES_MAIN_TWO_RIGHT: &[(u8, u8, u8, u8)] =
    &[(0, 0, 50, 100), (50, 0, 50, 50), (50, 50, 50, 50)];
const SNAP_ZONES_FOUR_QUADS: &[(u8, u8, u8, u8)] = &[
    (0, 0, 50, 50),
    (50, 0, 50, 50),
    (0, 50, 50, 50),
    (50, 50, 50, 50),
];
const SNAP_ZONES_CENTER_FOCUS: &[(u8, u8, u8, u8)] =
    &[(0, 0, 25, 100), (25, 0, 50, 100), (75, 0, 25, 100)];

const ALL_SNAP_LAYOUTS: &[Win11SnapLayoutKind] = &[
    Win11SnapLayoutKind::Split5050,
    Win11SnapLayoutKind::Split6633,
    Win11SnapLayoutKind::ThreeColumns,
    Win11SnapLayoutKind::MainAndTwoRight,
    Win11SnapLayoutKind::FourQuadrants,
    Win11SnapLayoutKind::CenterFocus,
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerTab {
    pub tab_hwnd: u32,
    pub title: String,
    pub path: String,
    pub back_stack: Vec<String>,
    pub forward_stack: Vec<String>,
    pub search_query: String,
    pub items: Vec<String>,
    pub selected_indices: Vec<usize>,
}

impl ExplorerTab {
    pub fn new(tab_hwnd: u32, path: &str) -> Self {
        let title = title_for_path(path);
        let items = default_items_for_path(path);
        Self {
            tab_hwnd,
            title,
            path: path.to_string(),
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            search_query: String::new(),
            items,
            selected_indices: Vec::new(),
        }
    }

    pub fn navigate(&mut self, new_path: &str) {
        if self.path == new_path {
            return;
        }
        let prev = self.path.clone();
        self.back_stack.push(prev);
        self.forward_stack.clear();
        self.path = new_path.to_string();
        self.title = title_for_path(new_path);
        self.items = default_items_for_path(new_path);
        self.selected_indices.clear();
    }

    pub fn go_back(&mut self) -> bool {
        let Some(prev) = self.back_stack.pop() else {
            return false;
        };
        let cur = self.path.clone();
        self.forward_stack.push(cur);
        self.path = prev;
        self.title = title_for_path(&self.path);
        self.items = default_items_for_path(&self.path);
        self.selected_indices.clear();
        true
    }

    pub fn go_forward(&mut self) -> bool {
        let Some(next) = self.forward_stack.pop() else {
            return false;
        };
        let cur = self.path.clone();
        self.back_stack.push(cur);
        self.path = next;
        self.title = title_for_path(&self.path);
        self.items = default_items_for_path(&self.path);
        self.selected_indices.clear();
        true
    }

    pub fn go_up(&mut self) -> bool {
        if self.path == "Home" || self.path == "This PC" {
            return false;
        }
        let parent = parent_path(&self.path);
        self.navigate(&parent);
        true
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Win11ExplorerAction {
    OpenNewWindow(String),
    MoveTabToNewWindow(String),
    OpenInTerminal(String),
    LaunchRunCommand(String),
    LaunchProcess(&'static str),
    OpenTaskbarSettings,
    ShowClassicContextMenu,
    ShareItems(Vec<String>),
    CopyPaths(Vec<String>),
    CompressToZip(Vec<String>),
    ClearExplorerHistory,
    RefreshView,
}

#[derive(Clone, Debug)]
pub struct Win11FolderOptions {
    pub open_explorer_to: String,
    pub separate_windows: bool,
    pub single_click_open: bool,
    pub show_recent_files: bool,
    pub show_frequent_folders: bool,
    pub show_office_files: bool,
    pub show_hidden_items: bool,
    pub show_file_extensions: bool,
    pub item_checkboxes: bool,
    pub compact_view: bool,
    pub always_show_icons: bool,
}

impl Default for Win11FolderOptions {
    fn default() -> Self {
        Self {
            open_explorer_to: "Home".to_string(),
            separate_windows: false,
            single_click_open: false,
            show_recent_files: true,
            show_frequent_folders: true,
            show_office_files: true,
            show_hidden_items: false,
            show_file_extensions: false,
            item_checkboxes: false,
            compact_view: false,
            always_show_icons: false,
        }
    }
}

/// Live Windows 11 WinUI 3 Tabbed `explorer.exe` state machine.
#[derive(Clone, Debug)]
pub struct Win11ExplorerRecomp {
    pub main_tree: RecompDialogTree,
    pub tabs: Vec<ExplorerTab>,
    pub active_tab: usize,
    pub nav_roots: Vec<&'static str>,
    pub view_mode: Win11ViewMode,
    pub sort_field: Win11SortField,
    pub sort_order: Win11SortOrder,
    pub group_by: Option<Win11SortField>,
    pub show_nav_pane: bool,
    pub show_details_pane: bool,
    pub show_preview_pane: bool,
    pub fullscreen: bool,
    pub options: Win11FolderOptions,
    pub pinned_quick_access: Vec<String>,
    pub clipboard_items: Vec<String>,
    pub clipboard_cut: bool,
    pub undo_stack: Vec<String>,
    pub redo_stack: Vec<String>,
    pub active_dialog: Option<RecompDialogTree>,
    pub last_dialog_result: Option<u32>,
    pub pending_actions: Vec<Win11ExplorerAction>,
    pub snap_flyout_open: bool,
    pub hovered_caption_button: Option<Win11CaptionButton>,
    pub hovered_snap_zone: Option<(Win11SnapLayoutKind, u8)>,
    pub active_snap_zone: Option<Win11SnapZone>,
    pub window_maximized: bool,
    next_tab_hwnd: u32,
    next_dialog_hwnd: u32,
}

impl Default for Win11ExplorerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win11ExplorerRecomp {
    pub fn new() -> Self {
        let main_tree = RecompDialogTree::from_spec(
            &DLG_EXPLORER_MAIN,
            0x0001_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        let initial_tab = ExplorerTab::new(0x0001_1000, "Home");
        let mut this = Self {
            main_tree,
            tabs: vec![initial_tab],
            active_tab: 0,
            nav_roots: vec![
                "Home",
                "Gallery",
                "OneDrive",
                "Desktop",
                "Downloads",
                "Documents",
                "Pictures",
                "Music",
                "Videos",
                "This PC",
                "Network",
            ],
            view_mode: Win11ViewMode::Details,
            sort_field: Win11SortField::Name,
            sort_order: Win11SortOrder::Ascending,
            group_by: None,
            show_nav_pane: true,
            show_details_pane: false,
            show_preview_pane: false,
            fullscreen: false,
            options: Win11FolderOptions::default(),
            pinned_quick_access: vec![
                "Desktop".to_string(),
                "Downloads".to_string(),
                "Documents".to_string(),
                "Pictures".to_string(),
            ],
            clipboard_items: Vec::new(),
            clipboard_cut: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            active_dialog: None,
            last_dialog_result: None,
            pending_actions: Vec::new(),
            snap_flyout_open: false,
            hovered_caption_button: None,
            hovered_snap_zone: None,
            active_snap_zone: None,
            window_maximized: false,
            next_tab_hwnd: 0x0001_1001,
            next_dialog_hwnd: 0x0002_0000,
        };
        this.sync_main_tree();
        this
    }

    pub fn current_tab(&self) -> &ExplorerTab {
        &self.tabs[self.active_tab]
    }

    pub fn current_tab_mut(&mut self) -> &mut ExplorerTab {
        &mut self.tabs[self.active_tab]
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    /// Instantiates a dialog from `ALL_DIALOGS` in exact `DLGTEMPLATE` HWND order
    /// and initializes control states for `WM_INITDIALOG`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::SEGOE_UI_9);

        match res_id {
            IDD_FOLDER_OPTIONS_GENERAL => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_OPEN_EXPLORER_TO => c.text = self.options.open_explorer_to.clone(),
                        IDC_SAME_WINDOW => c.checked = !self.options.separate_windows,
                        IDC_SEPARATE_WINDOW => c.checked = self.options.separate_windows,
                        IDC_SINGLE_CLICK => c.checked = self.options.single_click_open,
                        IDC_DOUBLE_CLICK => c.checked = !self.options.single_click_open,
                        IDC_PRIVACY_RECENT_FILES => c.checked = self.options.show_recent_files,
                        IDC_PRIVACY_FREQUENT_FOLDERS => {
                            c.checked = self.options.show_frequent_folders
                        }
                        IDC_PRIVACY_OFFICE => c.checked = self.options.show_office_files,
                        _ => {}
                    }
                }
            }
            IDD_FOLDER_OPTIONS_VIEW => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_OPT_SHOW_HIDDEN => c.checked = self.options.show_hidden_items,
                        IDC_OPT_HIDE_EXT => c.checked = !self.options.show_file_extensions,
                        IDC_OPT_CHECKBOXES => c.checked = self.options.item_checkboxes,
                        IDC_OPT_COMPACT_VIEW => c.checked = self.options.compact_view,
                        IDC_OPT_ALWAYS_ICONS => c.checked = self.options.always_show_icons,
                        _ => {}
                    }
                }
            }
            IDD_PROPERTIES_GENERAL => {
                let tab = self.current_tab();
                let item_name = tab
                    .selected_indices
                    .first()
                    .and_then(|&idx| tab.items.get(idx))
                    .cloned()
                    .unwrap_or_else(|| tab.title.clone());
                let loc = tab.path.clone();
                tree.title = format!("{} Properties", item_name);
                tree.set_dlg_item_text(IDC_PROP_NAME, item_name);
                tree.set_dlg_item_text(IDC_PROP_LOC_VAL, loc);
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Translates a keyboard shortcut against `ACCEL_WIN11_EXPLORER`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_WIN11_EXPLORER
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    /// Dispatches Win32 `WM_COMMAND` messages for both the main WinUI 3 Tabbed window
    /// and any open modal/property dialog.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        if self.active_dialog.is_some() && self.dispatch_dialog_command(cmd_id) {
            return true;
        }

        match cmd_id {
            // Tab management.
            IDM_TAB_NEW | IDC_TAB_NEW => {
                let path = self.options.open_explorer_to.clone();
                self.open_new_tab(&path);
                true
            }
            IDM_TAB_CLOSE | IDC_TAB_CLOSE => self.close_active_tab(),
            IDM_TAB_DUPLICATE => {
                let path = self.current_tab().path.clone();
                self.open_new_tab(&path);
                true
            }
            IDM_TAB_CLOSE_OTHERS => {
                if self.tabs.len() <= 1 {
                    return false;
                }
                let keep = self.tabs.remove(self.active_tab);
                self.tabs.clear();
                self.tabs.push(keep);
                self.active_tab = 0;
                self.sync_main_tree();
                true
            }
            IDM_TAB_CLOSE_RIGHT => {
                if self.active_tab + 1 >= self.tabs.len() {
                    return false;
                }
                self.tabs.truncate(self.active_tab + 1);
                self.sync_main_tree();
                true
            }
            IDM_TAB_MOVE_NEW_WINDOW => {
                let path = self.current_tab().path.clone();
                self.pending_actions
                    .push(Win11ExplorerAction::MoveTabToNewWindow(path));
                if self.tabs.len() > 1 {
                    let _ = self.close_active_tab();
                }
                true
            }
            IDM_TAB_NEXT => {
                if self.tabs.len() > 1 {
                    self.active_tab = (self.active_tab + 1) % self.tabs.len();
                    self.sync_main_tree();
                }
                true
            }
            IDM_TAB_PREV => {
                if self.tabs.len() > 1 {
                    self.active_tab = if self.active_tab == 0 {
                        self.tabs.len() - 1
                    } else {
                        self.active_tab - 1
                    };
                    self.sync_main_tree();
                }
                true
            }
            IDM_NEW_WINDOW => {
                let path = self.current_tab().path.clone();
                self.pending_actions
                    .push(Win11ExplorerAction::OpenNewWindow(path));
                true
            }

            // Navigation and address bar.
            IDM_NAV_BACK | IDC_NAV_BACK => {
                let moved = self.current_tab_mut().go_back();
                if moved {
                    self.sync_main_tree();
                }
                moved
            }
            IDM_NAV_FORWARD | IDC_NAV_FORWARD => {
                let moved = self.current_tab_mut().go_forward();
                if moved {
                    self.sync_main_tree();
                }
                moved
            }
            IDM_NAV_UP | IDC_NAV_UP => {
                let moved = self.current_tab_mut().go_up();
                if moved {
                    self.sync_main_tree();
                }
                moved
            }
            IDM_NAV_REFRESH | IDC_NAV_REFRESH => {
                self.pending_actions.push(Win11ExplorerAction::RefreshView);
                self.sync_main_tree();
                true
            }
            IDM_FOCUS_ADDRESS => {
                let path = self.current_tab().path.clone();
                self.main_tree.set_dlg_item_text(IDC_ADDRESS_BAR, path);
                true
            }
            IDM_FOCUS_SEARCH => {
                let title = self.current_tab().title.clone();
                self.main_tree
                    .set_dlg_item_text(IDC_SEARCH_BOX, format!("Search {}", title));
                true
            }
            IDM_TOGGLE_FULLSCREEN => {
                self.fullscreen = !self.fullscreen;
                true
            }

            // New item creation.
            IDM_NEW_FOLDER | IDC_CMD_NEW => {
                let name = self.unique_item_name("New folder");
                self.current_tab_mut().items.push(name.clone());
                self.undo_stack.push(format!("Create {}", name));
                self.redo_stack.clear();
                self.sync_main_tree();
                true
            }
            IDM_NEW_TEXT_DOC => {
                let name = self.unique_item_name("New Text Document.txt");
                self.current_tab_mut().items.push(name.clone());
                self.undo_stack.push(format!("Create {}", name));
                self.redo_stack.clear();
                self.sync_main_tree();
                true
            }
            IDM_NEW_BITMAP => {
                let name = self.unique_item_name("New Bitmap Image.bmp");
                self.current_tab_mut().items.push(name.clone());
                self.undo_stack.push(format!("Create {}", name));
                self.redo_stack.clear();
                self.sync_main_tree();
                true
            }
            IDM_NEW_ZIP => {
                let name = self.unique_item_name("New Compressed (zipped) Folder.zip");
                self.current_tab_mut().items.push(name.clone());
                self.undo_stack.push(format!("Create {}", name));
                self.redo_stack.clear();
                self.sync_main_tree();
                true
            }
            IDM_NEW_SHORTCUT => {
                let name = self.unique_item_name("New Shortcut.lnk");
                self.current_tab_mut().items.push(name.clone());
                self.undo_stack.push(format!("Create {}", name));
                self.redo_stack.clear();
                self.sync_main_tree();
                true
            }

            // Clipboard, edit, and selection.
            IDM_EDIT_CUT | IDC_CMD_CUT => {
                let sel = self.selected_item_names();
                if sel.is_empty() {
                    return false;
                }
                self.clipboard_items = sel;
                self.clipboard_cut = true;
                true
            }
            IDM_EDIT_COPY | IDC_CMD_COPY => {
                let sel = self.selected_item_names();
                if sel.is_empty() {
                    return false;
                }
                self.clipboard_items = sel;
                self.clipboard_cut = false;
                true
            }
            IDM_EDIT_PASTE | IDC_CMD_PASTE => {
                if self.clipboard_items.is_empty() {
                    return false;
                }
                let items = self.clipboard_items.clone();
                for name in items {
                    let target = if self.clipboard_cut {
                        name
                    } else {
                        self.unique_item_name(&format!("{} - Copy", name))
                    };
                    self.current_tab_mut().items.push(target);
                }
                if self.clipboard_cut {
                    self.clipboard_items.clear();
                    self.clipboard_cut = false;
                }
                self.undo_stack.push("Paste".to_string());
                self.redo_stack.clear();
                self.sync_main_tree();
                true
            }
            IDM_EDIT_RENAME | IDC_CMD_RENAME => {
                let tab = self.current_tab_mut();
                if let Some(&idx) = tab.selected_indices.first() {
                    if let Some(item) = tab.items.get_mut(idx) {
                        item.push_str(" (Renamed)");
                        self.undo_stack.push("Rename".to_string());
                        self.redo_stack.clear();
                        self.sync_main_tree();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_SHARE | IDC_CMD_SHARE => {
                let sel = self.selected_item_names();
                if sel.is_empty() {
                    return false;
                }
                self.pending_actions
                    .push(Win11ExplorerAction::ShareItems(sel));
                true
            }
            IDM_EDIT_DELETE | IDC_CMD_DELETE => {
                let tab = self.current_tab_mut();
                if tab.selected_indices.is_empty() {
                    return false;
                }
                let mut indices = tab.selected_indices.clone();
                indices.sort_unstable();
                indices.dedup();
                for idx in indices.into_iter().rev() {
                    if idx < tab.items.len() {
                        tab.items.remove(idx);
                    }
                }
                tab.selected_indices.clear();
                self.undo_stack.push("Delete".to_string());
                self.redo_stack.clear();
                self.sync_main_tree();
                true
            }
            IDM_EDIT_UNDO => {
                let Some(op) = self.undo_stack.pop() else {
                    return false;
                };
                self.redo_stack.push(op);
                true
            }
            IDM_EDIT_REDO => {
                let Some(op) = self.redo_stack.pop() else {
                    return false;
                };
                self.undo_stack.push(op);
                true
            }
            IDM_SELECT_ALL => {
                let tab = self.current_tab_mut();
                tab.selected_indices = (0..tab.items.len()).collect();
                self.sync_main_tree();
                true
            }
            IDM_SELECT_NONE => {
                self.current_tab_mut().selected_indices.clear();
                self.sync_main_tree();
                true
            }
            IDM_SELECT_INVERT => {
                let tab = self.current_tab_mut();
                let mut next = Vec::new();
                for idx in 0..tab.items.len() {
                    if !tab.selected_indices.contains(&idx) {
                        next.push(idx);
                    }
                }
                tab.selected_indices = next;
                self.sync_main_tree();
                true
            }
            IDM_COPY_AS_PATH => {
                let base = self.current_tab().path.clone();
                let paths: Vec<String> = self
                    .selected_item_names()
                    .into_iter()
                    .map(|n| format!("\"{}\\{}\"", base, n))
                    .collect();
                if paths.is_empty() {
                    return false;
                }
                self.pending_actions
                    .push(Win11ExplorerAction::CopyPaths(paths));
                true
            }
            IDM_COMPRESS_TO_ZIP => {
                let sel = self.selected_item_names();
                if sel.is_empty() {
                    return false;
                }
                self.pending_actions
                    .push(Win11ExplorerAction::CompressToZip(sel));
                true
            }
            IDM_OPEN_ITEM => {
                let sel = self.selected_item_names();
                if let Some(first) = sel.first() {
                    let next_path = join_path(&self.current_tab().path, first);
                    self.current_tab_mut().navigate(&next_path);
                    self.sync_main_tree();
                    true
                } else {
                    false
                }
            }
            IDM_OPEN_IN_NEW_TAB => {
                let target = self
                    .selected_item_names()
                    .first()
                    .map(|n| join_path(&self.current_tab().path, n))
                    .unwrap_or_else(|| self.current_tab().path.clone());
                self.open_new_tab(&target);
                true
            }
            IDM_OPEN_IN_NEW_WINDOW => {
                let target = self
                    .selected_item_names()
                    .first()
                    .map(|n| join_path(&self.current_tab().path, n))
                    .unwrap_or_else(|| self.current_tab().path.clone());
                self.pending_actions
                    .push(Win11ExplorerAction::OpenNewWindow(target));
                true
            }
            IDM_PIN_QUICK_ACCESS => {
                let target = self
                    .selected_item_names()
                    .first()
                    .cloned()
                    .unwrap_or_else(|| self.current_tab().title.clone());
                if !self.pinned_quick_access.contains(&target) {
                    self.pinned_quick_access.push(target);
                }
                true
            }
            IDM_PIN_TO_START => true,
            IDM_OPEN_IN_TERMINAL => {
                let path = self.current_tab().path.clone();
                self.pending_actions
                    .push(Win11ExplorerAction::OpenInTerminal(path));
                true
            }
            IDM_SHOW_MORE_OPTIONS => {
                self.pending_actions
                    .push(Win11ExplorerAction::ShowClassicContextMenu);
                true
            }
            IDM_PROPERTIES => self.open_dialog(IDD_PROPERTIES_GENERAL).is_some(),
            IDM_FOLDER_OPTIONS | IDC_CMD_MORE => {
                self.open_dialog(IDD_FOLDER_OPTIONS_GENERAL).is_some()
            }

            // Sort and Group By commands.
            IDM_SORT_NAME | IDC_CMD_SORT => {
                self.sort_field = Win11SortField::Name;
                self.apply_sort();
                true
            }
            IDM_SORT_DATE_MODIFIED => {
                self.sort_field = Win11SortField::DateModified;
                self.apply_sort();
                true
            }
            IDM_SORT_TYPE => {
                self.sort_field = Win11SortField::Type;
                self.apply_sort();
                true
            }
            IDM_SORT_SIZE => {
                self.sort_field = Win11SortField::Size;
                self.apply_sort();
                true
            }
            IDM_SORT_ASCENDING => {
                self.sort_order = Win11SortOrder::Ascending;
                self.apply_sort();
                true
            }
            IDM_SORT_DESCENDING => {
                self.sort_order = Win11SortOrder::Descending;
                self.apply_sort();
                true
            }
            IDM_GROUP_NAME => {
                self.group_by = Some(Win11SortField::Name);
                true
            }
            IDM_GROUP_DATE_MODIFIED => {
                self.group_by = Some(Win11SortField::DateModified);
                true
            }
            IDM_GROUP_TYPE => {
                self.group_by = Some(Win11SortField::Type);
                true
            }
            IDM_GROUP_SIZE => {
                self.group_by = Some(Win11SortField::Size);
                true
            }
            IDM_GROUP_NONE => {
                self.group_by = None;
                true
            }
            IDM_CHOOSE_DETAILS => self.open_dialog(IDD_FOLDER_OPTIONS_VIEW).is_some(),

            // View modes and layout panes.
            IDM_VIEW_EXTRA_LARGE => {
                self.view_mode = Win11ViewMode::ExtraLargeIcons;
                true
            }
            IDM_VIEW_LARGE => {
                self.view_mode = Win11ViewMode::LargeIcons;
                true
            }
            IDM_VIEW_MEDIUM => {
                self.view_mode = Win11ViewMode::MediumIcons;
                true
            }
            IDM_VIEW_SMALL => {
                self.view_mode = Win11ViewMode::SmallIcons;
                true
            }
            IDM_VIEW_LIST => {
                self.view_mode = Win11ViewMode::List;
                true
            }
            IDM_VIEW_DETAILS | IDC_CMD_VIEW => {
                self.view_mode = Win11ViewMode::Details;
                true
            }
            IDM_VIEW_TILES => {
                self.view_mode = Win11ViewMode::Tiles;
                true
            }
            IDM_VIEW_CONTENT => {
                self.view_mode = Win11ViewMode::Content;
                true
            }
            IDM_TOGGLE_COMPACT_VIEW => {
                self.options.compact_view = !self.options.compact_view;
                true
            }
            IDM_TOGGLE_NAV_PANE => {
                self.show_nav_pane = !self.show_nav_pane;
                self.sync_pane_visibility();
                true
            }
            IDM_TOGGLE_DETAILS_PANE | IDC_CMD_DETAILS => {
                self.show_details_pane = !self.show_details_pane;
                if self.show_details_pane {
                    self.show_preview_pane = false;
                }
                self.sync_pane_visibility();
                true
            }
            IDM_TOGGLE_PREVIEW_PANE => {
                self.show_preview_pane = !self.show_preview_pane;
                if self.show_preview_pane {
                    self.show_details_pane = false;
                }
                self.sync_pane_visibility();
                true
            }
            IDM_TOGGLE_CHECKBOXES => {
                self.options.item_checkboxes = !self.options.item_checkboxes;
                true
            }
            IDM_TOGGLE_FILE_EXTENSIONS => {
                self.options.show_file_extensions = !self.options.show_file_extensions;
                true
            }
            IDM_TOGGLE_HIDDEN_ITEMS => {
                self.options.show_hidden_items = !self.options.show_hidden_items;
                true
            }

            // Shell and Taskbar commands.
            IDM_TASKBAR_TASKMGR => {
                self.pending_actions
                    .push(Win11ExplorerAction::LaunchProcess("taskmgr.exe"));
                true
            }
            IDM_TASKBAR_SETTINGS => {
                self.pending_actions
                    .push(Win11ExplorerAction::OpenTaskbarSettings);
                true
            }
            IDM_SHELL_RUN => self.open_dialog(IDD_RUN_DIALOG).is_some(),

            _ => false,
        }
    }

    /// Dispatches Win32 `WM_NOTIFY` notifications (`TCN_SELCHANGE`, `TVN_SELCHANGEDW`,
    /// `LVN_ITEMCHANGED`, `NM_DBLCLK`, `PSN_APPLY`).
    pub fn wm_notify(&mut self, control_id: u32, notify_code: u32, item_index: usize) -> bool {
        match (control_id, notify_code) {
            (IDC_TAB_STRIP, TCN_SELCHANGE) => {
                if item_index < self.tabs.len() {
                    self.active_tab = item_index;
                    self.sync_main_tree();
                    true
                } else {
                    false
                }
            }
            (IDC_NAV_TREE, TVN_SELCHANGEDW) => {
                if let Some(&root) = self.nav_roots.get(item_index) {
                    self.current_tab_mut().navigate(root);
                    self.sync_main_tree();
                    true
                } else {
                    false
                }
            }
            (IDC_FOLDER_LIST, LVN_ITEMCHANGED) => {
                let tab = self.current_tab_mut();
                if item_index < tab.items.len() {
                    tab.selected_indices = vec![item_index];
                    self.sync_main_tree();
                    true
                } else {
                    false
                }
            }
            (IDC_FOLDER_LIST, NM_DBLCLK) => {
                let target = self
                    .current_tab()
                    .items
                    .get(item_index)
                    .map(|name| join_path(&self.current_tab().path, name));
                if let Some(next_path) = target {
                    self.current_tab_mut().navigate(&next_path);
                    self.sync_main_tree();
                    true
                } else {
                    false
                }
            }
            (_, PSN_APPLY) => self.apply_active_dialog(),
            _ => false,
        }
    }

    /// Dispatches Win32 `WM_SIZE` and reflows every child `HWND` in `main_tree`.
    pub fn wm_size(&mut self, width: i32, height: i32) {
        let w = width.max(320);
        let h = height.max(240);
        self.main_tree.client_size = PxRect { x: 0, y: 0, w, h };

        let tab_h = 30;
        let nav_y = tab_h + 4;
        let nav_h = 28;
        let cmd_y = nav_y + nav_h + 4;
        let cmd_h = 28;
        let status_h = 22;
        let body_y = cmd_y + cmd_h + 4;
        let body_h = (h - body_y - status_h - 4).max(40);

        let nav_w = if self.show_nav_pane { 190 } else { 0 };
        let details_w = if self.show_details_pane || self.show_preview_pane {
            210
        } else {
            0
        };
        let list_x = if nav_w > 0 { nav_w + 8 } else { 4 };
        let list_w = (w - list_x - details_w - if details_w > 0 { 8 } else { 4 }).max(80);
        let search_w = (w / 4).clamp(120, 240);
        let addr_x = 136;
        let addr_w = (w - addr_x - search_w - 12).max(100);

        for c in &mut self.main_tree.children {
            match c.control_id {
                IDC_TAB_STRIP => {
                    c.rect = PxRect { x: 4, y: 2, w: (w - 64).max(120), h: tab_h };
                }
                IDC_TAB_NEW => {
                    c.rect = PxRect { x: w - 56, y: 2, w: 24, h: tab_h };
                }
                IDC_TAB_CLOSE => {
                    c.rect = PxRect { x: w - 28, y: 2, w: 24, h: tab_h };
                }
                IDC_ADDRESS_BAR => {
                    c.rect = PxRect { x: addr_x, y: nav_y, w: addr_w, h: nav_h };
                }
                IDC_SEARCH_BOX => {
                    c.rect = PxRect { x: w - search_w - 4, y: nav_y, w: search_w, h: nav_h };
                }
                IDC_CMD_DETAILS => {
                    c.rect = PxRect { x: w - 76, y: cmd_y, w: 72, h: cmd_h };
                }
                IDC_NAV_TREE => {
                    c.visible = self.show_nav_pane;
                    c.rect = PxRect { x: 4, y: body_y, w: nav_w, h: body_h };
                }
                IDC_FOLDER_LIST => {
                    c.rect = PxRect { x: list_x, y: body_y, w: list_w, h: body_h };
                }
                IDC_DETAILS_PANE => {
                    c.visible = self.show_details_pane || self.show_preview_pane;
                    c.rect = PxRect {
                        x: w - details_w - 4,
                        y: body_y,
                        w: details_w,
                        h: body_h,
                    };
                }
                IDC_STATUS_BAR => {
                    c.rect = PxRect { x: 0, y: h - status_h, w, h: status_h };
                }
                _ => {}
            }
        }
    }

    /// Returns the exact 46x32 pixel rectangle of a Win 11 caption button in the
    /// 32px Mica titlebar.
    pub fn caption_button_rect(width: u32, button: Win11CaptionButton) -> PxRect {
        let w = width as i32;
        let bw = WIN11_CAPTION_BTN_WIDTH;
        let x = match button {
            Win11CaptionButton::Minimize => w - bw * 3,
            Win11CaptionButton::Maximize => w - bw * 2,
            Win11CaptionButton::Close => w - bw,
        };
        PxRect {
            x,
            y: 0,
            w: bw,
            h: WIN11_TITLEBAR_HEIGHT,
        }
    }

    /// Returns the percentage zone rectangles `(x_pct, y_pct, w_pct, h_pct)` for
    /// a Windows 11 Snap Layout template.
    pub fn snap_layout_zones(layout: Win11SnapLayoutKind) -> &'static [(u8, u8, u8, u8)] {
        match layout {
            Win11SnapLayoutKind::Split5050 => SNAP_ZONES_SPLIT_50_50,
            Win11SnapLayoutKind::Split6633 => SNAP_ZONES_SPLIT_66_33,
            Win11SnapLayoutKind::ThreeColumns => SNAP_ZONES_THREE_COLS,
            Win11SnapLayoutKind::MainAndTwoRight => SNAP_ZONES_MAIN_TWO_RIGHT,
            Win11SnapLayoutKind::FourQuadrants => SNAP_ZONES_FOUR_QUADS,
            Win11SnapLayoutKind::CenterFocus => SNAP_ZONES_CENTER_FOCUS,
        }
    }

    /// Computes the anchored pixel rectangle for the Snap Layouts hover flyout
    /// directly beneath the Maximize caption button.
    pub fn snap_flyout_rect(&self, width: u32, height: u32) -> PxRect {
        let w = width as i32;
        let h = height as i32;
        let cols = if w >= 300 { 3 } else { 2 };
        let desired_w = if cols == 3 {
            WIN11_SNAP_FLYOUT_WIDTH
        } else {
            172
        };
        let fw = desired_w.min((w - 16).max(120));
        let fh = WIN11_SNAP_FLYOUT_HEIGHT.min((h - WIN11_TITLEBAR_HEIGHT - 12).max(76));
        let max_btn = Self::caption_button_rect(width, Win11CaptionButton::Maximize);
        let anchor_cx = max_btn.x + max_btn.w / 2;
        let fx = (anchor_cx - fw / 2).clamp(8, (w - fw - 8).max(8));
        let fy = WIN11_TITLEBAR_HEIGHT + 4;
        PxRect {
            x: fx,
            y: fy,
            w: fw,
            h: fh,
        }
    }

    /// Updates caption button hover state. Hovering `Win11CaptionButton::Maximize`
    /// opens the Windows 11 Snap Layouts hover flyout.
    pub fn set_caption_hover(&mut self, button: Option<Win11CaptionButton>) {
        self.hovered_caption_button = button;
        if button == Some(Win11CaptionButton::Maximize) {
            self.snap_flyout_open = true;
        } else if self.hovered_snap_zone.is_none() {
            self.snap_flyout_open = false;
        }
    }

    /// Explicitly opens or closes the Snap Layouts hover flyout.
    pub fn set_snap_flyout_open(&mut self, open: bool) {
        self.snap_flyout_open = open;
        if !open {
            self.hovered_snap_zone = None;
        }
    }

    /// Sets the currently hovered Snap Layout zone inside the open flyout.
    pub fn hover_snap_zone(&mut self, zone: Option<(Win11SnapLayoutKind, u8)>) {
        self.hovered_snap_zone = zone;
        if zone.is_some() {
            self.snap_flyout_open = true;
        }
    }

    /// Applies a Snap Layout zone selection, updating `active_snap_zone` and
    /// closing the hover flyout.
    pub fn apply_snap_zone(
        &mut self,
        layout: Win11SnapLayoutKind,
        zone_index: u8,
    ) -> Option<Win11SnapZone> {
        let zones = Self::snap_layout_zones(layout);
        let &bounds_pct = zones.get(zone_index as usize)?;
        let zone = Win11SnapZone {
            layout,
            zone_index,
            bounds_pct,
        };
        self.active_snap_zone = Some(zone);
        self.window_maximized = false;
        self.snap_flyout_open = false;
        self.hovered_snap_zone = None;
        Some(zone)
    }

    /// Toggles maximized window state (switches Maximize/Restore glyph and DWM corner rounding).
    pub fn toggle_maximize(&mut self) {
        self.window_maximized = !self.window_maximized;
        if self.window_maximized {
            self.active_snap_zone = None;
        }
        self.snap_flyout_open = false;
        self.hovered_snap_zone = None;
    }

    /// Renders the Windows 11 WinUI 3 Mica File Explorer window to an RGBA32
    /// framebuffer with a 32px Mica titlebar, integrated tabs, 46x32 caption
    /// buttons, rounded address/search pills, Command Bar, Fluent navigation
    /// and file panes, 8px SDF rounded corners, 1px `#00000024` hairline border,
    /// and optional Snap Layouts hover flyout.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _guard = install_font_smoothing_mode(WindowsFontSmoothingMode::DirectWriteClearType);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }
        render_win11_explorer_window(&mut buf, width, height, self);
        buf
    }

    /// Renders the currently open modal or property sheet dialog to RGBA32
    /// with Windows 11 Mica titlebar, WinUI 3 styled controls, DirectWrite
    /// ClearType text, 8px SDF rounded corners, and 1px `#00000024` border.
    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        let dlg = self.active_dialog.as_ref()?;
        let _guard = install_font_smoothing_mode(WindowsFontSmoothingMode::DirectWriteClearType);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return Some(buf);
        }
        render_win11_dialog(&mut buf, width, height, dlg);
        Some(buf)
    }

    fn open_new_tab(&mut self, path: &str) {
        let hwnd = self.next_tab_hwnd;
        self.next_tab_hwnd = self.next_tab_hwnd.wrapping_add(1);
        self.tabs.push(ExplorerTab::new(hwnd, path));
        self.active_tab = self.tabs.len() - 1;
        self.sync_main_tree();
    }

    fn close_active_tab(&mut self) -> bool {
        if self.tabs.len() <= 1 {
            return false;
        }
        self.tabs.remove(self.active_tab);
        if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        }
        self.sync_main_tree();
        true
    }

    fn selected_item_names(&self) -> Vec<String> {
        let tab = self.current_tab();
        tab.selected_indices
            .iter()
            .filter_map(|&idx| tab.items.get(idx).cloned())
            .collect()
    }

    fn unique_item_name(&self, base: &str) -> String {
        let items = &self.current_tab().items;
        if !items.iter().any(|x| x == base) {
            return base.to_string();
        }
        let mut n = 2usize;
        loop {
            let candidate = format!("{} ({})", base, n);
            if !items.iter().any(|x| x == &candidate) {
                return candidate;
            }
            n += 1;
        }
    }

    fn apply_sort(&mut self) {
        let desc = self.sort_order == Win11SortOrder::Descending;
        let items = &mut self.current_tab_mut().items;
        items.sort();
        if desc {
            items.reverse();
        }
        self.sync_main_tree();
    }

    fn sync_pane_visibility(&mut self) {
        for c in &mut self.main_tree.children {
            if c.control_id == IDC_NAV_TREE {
                c.visible = self.show_nav_pane;
            } else if c.control_id == IDC_DETAILS_PANE {
                c.visible = self.show_details_pane || self.show_preview_pane;
            }
        }
        let sz = self.main_tree.client_size;
        self.wm_size(sz.w, sz.h);
    }

    fn sync_main_tree(&mut self) {
        let tab_labels: Vec<String> = self
            .tabs
            .iter()
            .enumerate()
            .map(|(i, t)| {
                if i == self.active_tab {
                    format!("[{}]", t.title)
                } else {
                    t.title.clone()
                }
            })
            .collect();
        let tab_strip_text = tab_labels.join(" | ");
        let active = self.current_tab();
        let title = format!("{} - File Explorer", active.title);
        let address = active.path.clone();
        let search = if active.search_query.is_empty() {
            format!("Search {}", active.title)
        } else {
            active.search_query.clone()
        };
        let list_text = active.items.join("; ");
        let status = if active.selected_indices.is_empty() {
            format!("{} items", active.items.len())
        } else {
            format!(
                "{} items | {} item(s) selected",
                active.items.len(),
                active.selected_indices.len()
            )
        };
        let details = if let Some(first) = active
            .selected_indices
            .first()
            .and_then(|&idx| active.items.get(idx))
        {
            format!("{} (in {})", first, active.path)
        } else {
            "Select a single file to get more information".to_string()
        };

        self.main_tree.title = title;
        self.main_tree.set_dlg_item_text(IDC_TAB_STRIP, tab_strip_text);
        self.main_tree.set_dlg_item_text(IDC_ADDRESS_BAR, address);
        self.main_tree.set_dlg_item_text(IDC_SEARCH_BOX, search);
        self.main_tree.set_dlg_item_text(IDC_FOLDER_LIST, list_text);
        self.main_tree.set_dlg_item_text(IDC_STATUS_BAR, status);
        self.main_tree.set_dlg_item_text(IDC_DETAILS_PANE, details);
    }

    fn dispatch_dialog_command(&mut self, cmd_id: u32) -> bool {
        let res_id = match self.active_dialog.as_ref() {
            Some(d) => d.dialog_res_id,
            None => return false,
        };

        match cmd_id {
            IDCANCEL => {
                self.last_dialog_result = Some(IDCANCEL);
                self.active_dialog = None;
                return true;
            }
            IDOK => {
                let _ = self.apply_active_dialog();
                self.last_dialog_result = Some(IDOK);
                self.active_dialog = None;
                return true;
            }
            IDC_APPLY => {
                return self.apply_active_dialog();
            }
            _ => {}
        }

        match res_id {
            IDD_FOLDER_OPTIONS_GENERAL => match cmd_id {
                IDC_SAME_WINDOW | IDC_SEPARATE_WINDOW => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        for c in &mut dlg.children {
                            if c.control_id == IDC_SAME_WINDOW {
                                c.checked = cmd_id == IDC_SAME_WINDOW;
                            } else if c.control_id == IDC_SEPARATE_WINDOW {
                                c.checked = cmd_id == IDC_SEPARATE_WINDOW;
                            }
                        }
                    }
                    true
                }
                IDC_SINGLE_CLICK | IDC_DOUBLE_CLICK => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        for c in &mut dlg.children {
                            if c.control_id == IDC_SINGLE_CLICK {
                                c.checked = cmd_id == IDC_SINGLE_CLICK;
                            } else if c.control_id == IDC_DOUBLE_CLICK {
                                c.checked = cmd_id == IDC_DOUBLE_CLICK;
                            }
                        }
                    }
                    true
                }
                IDC_PRIVACY_RECENT_FILES | IDC_PRIVACY_FREQUENT_FOLDERS | IDC_PRIVACY_OFFICE => {
                    self.toggle_dialog_checkbox(cmd_id)
                }
                IDC_PRIVACY_CLEAR => {
                    self.pending_actions
                        .push(Win11ExplorerAction::ClearExplorerHistory);
                    true
                }
                IDC_RESTORE_DEFAULTS => {
                    self.options = Win11FolderOptions::default();
                    let _ = self.open_dialog(IDD_FOLDER_OPTIONS_GENERAL);
                    true
                }
                _ => false,
            },
            IDD_FOLDER_OPTIONS_VIEW => match cmd_id {
                IDC_OPT_SHOW_HIDDEN
                | IDC_OPT_HIDE_EXT
                | IDC_OPT_CHECKBOXES
                | IDC_OPT_COMPACT_VIEW
                | IDC_OPT_ALWAYS_ICONS => self.toggle_dialog_checkbox(cmd_id),
                IDC_VIEW_RESTORE_DEFAULTS | IDC_RESET_FOLDERS => {
                    self.options = Win11FolderOptions::default();
                    let _ = self.open_dialog(IDD_FOLDER_OPTIONS_VIEW);
                    true
                }
                IDC_APPLY_TO_FOLDERS => self.apply_active_dialog(),
                _ => false,
            },
            IDD_PROPERTIES_GENERAL => match cmd_id {
                IDC_PROP_READONLY | IDC_PROP_HIDDEN => self.toggle_dialog_checkbox(cmd_id),
                IDC_PROP_ADVANCED => true,
                _ => false,
            },
            IDD_RUN_DIALOG => match cmd_id {
                IDC_RUN_BROWSE => true,
                _ => false,
            },
            _ => false,
        }
    }

    fn toggle_dialog_checkbox(&mut self, control_id: u32) -> bool {
        if let Some(dlg) = self.active_dialog.as_mut() {
            if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id) {
                c.checked = !c.checked;
                return true;
            }
        }
        false
    }

    fn apply_active_dialog(&mut self) -> bool {
        let Some(dlg) = self.active_dialog.as_ref() else {
            return false;
        };
        let checked = |id: u32| -> bool {
            dlg.children
                .iter()
                .find(|c| c.control_id == id)
                .map(|c| c.checked)
                .unwrap_or(false)
        };

        match dlg.dialog_res_id {
            IDD_FOLDER_OPTIONS_GENERAL => {
                if let Some(open_to) = dlg.get_dlg_item_text(IDC_OPEN_EXPLORER_TO) {
                    self.options.open_explorer_to = open_to.to_string();
                }
                self.options.separate_windows = checked(IDC_SEPARATE_WINDOW);
                self.options.single_click_open = checked(IDC_SINGLE_CLICK);
                self.options.show_recent_files = checked(IDC_PRIVACY_RECENT_FILES);
                self.options.show_frequent_folders = checked(IDC_PRIVACY_FREQUENT_FOLDERS);
                self.options.show_office_files = checked(IDC_PRIVACY_OFFICE);
                true
            }
            IDD_FOLDER_OPTIONS_VIEW => {
                self.options.show_hidden_items = checked(IDC_OPT_SHOW_HIDDEN);
                self.options.show_file_extensions = !checked(IDC_OPT_HIDE_EXT);
                self.options.item_checkboxes = checked(IDC_OPT_CHECKBOXES);
                self.options.compact_view = checked(IDC_OPT_COMPACT_VIEW);
                self.options.always_show_icons = checked(IDC_OPT_ALWAYS_ICONS);
                true
            }
            IDD_RUN_DIALOG => {
                if let Some(cmd) = dlg.get_dlg_item_text(IDC_RUN_EDIT) {
                    if !cmd.trim().is_empty() {
                        self.pending_actions
                            .push(Win11ExplorerAction::LaunchRunCommand(cmd.to_string()));
                    }
                }
                true
            }
            IDD_PROPERTIES_GENERAL => true,
            _ => false,
        }
    }
}

fn title_for_path(path: &str) -> String {
    if let Some(last) = path.rsplit('\\').next() {
        if !last.is_empty() {
            return last.to_string();
        }
    }
    path.to_string()
}

fn parent_path(path: &str) -> String {
    if let Some(idx) = path.rfind('\\') {
        if idx > 0 {
            return path[..idx].to_string();
        }
    }
    "Home".to_string()
}

fn join_path(base: &str, child: &str) -> String {
    if base == "Home" || base == "This PC" {
        child.to_string()
    } else {
        format!("{}\\{}", base, child)
    }
}

fn default_items_for_path(path: &str) -> Vec<String> {
    match path {
        "Home" => vec![
            "Desktop".to_string(),
            "Downloads".to_string(),
            "Documents".to_string(),
            "Pictures".to_string(),
        ],
        "This PC" => vec![
            "Local Disk (C:)".to_string(),
            "Desktop".to_string(),
            "Documents".to_string(),
            "Downloads".to_string(),
            "Music".to_string(),
            "Pictures".to_string(),
            "Videos".to_string(),
        ],
        "Documents" => vec!["Notes.txt".to_string(), "Projects".to_string()],
        "Downloads" => vec!["Setup.exe".to_string(), "Archive.zip".to_string()],
        _ => vec!["ReadMe.txt".to_string()],
    }
}

// ---------------------------------------------------------------------------
// Authentic Windows 11 WinUI 3 Mica Explorer RGBA32 Renderer
// ---------------------------------------------------------------------------

const COL_MICA_TOP: [u8; 4] = [0xE6, 0xED, 0xF5, 0xFF];
const COL_MICA_BOTTOM: [u8; 4] = [0xF0, 0xF3, 0xF8, 0xFF];
const COL_SURFACE_NAV: [u8; 4] = [0xF9, 0xF9, 0xF9, 0xFF];
const COL_SURFACE_CMD: [u8; 4] = [0xF3, 0xF3, 0xF3, 0xFF];
const COL_SURFACE_LIST: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const COL_DIVIDER: [u8; 4] = [0xE5, 0xE5, 0xE5, 0xFF];
const COL_TEXT_PRIMARY: [u8; 4] = [0x1A, 0x1A, 0x1A, 0xFF];
const COL_TEXT_SECONDARY: [u8; 4] = [0x5F, 0x5F, 0x5F, 0xFF];
const COL_TEXT_DISABLED: [u8; 4] = [0xA8, 0xA8, 0xA8, 0xFF];
const COL_ACCENT_BLUE: [u8; 4] = [0x00, 0x67, 0xC0, 0xFF];
const COL_ACCENT_BLUE_DARK: [u8; 4] = [0x00, 0x5A, 0x9E, 0xFF];
const COL_SEL_FILL: [u8; 4] = [0xE5, 0xF3, 0xFF, 0xFF];
const COL_SEL_BORDER: [u8; 4] = [0x99, 0xD1, 0xFF, 0xFF];
const COL_CLOSE_HOVER: [u8; 4] = [0xC4, 0x2B, 0x1C, 0xFF];
const COL_SNAP_ZONE_DEFAULT: [u8; 4] = [0xE4, 0xE6, 0xEB, 0xFF];
const COL_SNAP_ZONE_STROKE: [u8; 4] = [0xB9, 0xBD, 0xC5, 0xFF];
const COL_SNAP_ZONE_ACTIVE: [u8; 4] = [0xCC, 0xE4, 0xF7, 0xFF];

#[inline]
fn to_sdf_rgba(c: [u8; 4]) -> SdfRgba {
    SdfRgba::new(c[0], c[1], c[2], c[3])
}

#[inline]
fn blend_px(buf: &mut [u8], w: u32, h: u32, x: i32, y: i32, c: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 || c[3] == 0 {
        return;
    }
    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    if c[3] == 255 {
        buf[idx..idx + 4].copy_from_slice(&c);
        return;
    }
    let sa = c[3] as u32;
    let inv = 255 - sa;
    buf[idx] = ((c[0] as u32 * sa + buf[idx] as u32 * inv + 127) / 255) as u8;
    buf[idx + 1] = ((c[1] as u32 * sa + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
    buf[idx + 2] = ((c[2] as u32 * sa + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
    buf[idx + 3] = (sa + ((buf[idx + 3] as u32 * inv + 127) / 255)).min(255) as u8;
}

fn fill_rect(buf: &mut [u8], w: u32, h: u32, r: SdfRect, c: [u8; 4]) {
    if r.is_empty() || c[3] == 0 {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = r.right().min(w as i32);
    let y1 = r.bottom().min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        for x in x0..x1 {
            blend_px(buf, w, h, x, y, c);
        }
    }
}

fn draw_hline(buf: &mut [u8], w: u32, h: u32, x0: i32, x1: i32, y: i32, c: [u8; 4]) {
    if y < 0 || y >= h as i32 {
        return;
    }
    let a = x0.min(x1).max(0);
    let b = x0.max(x1).min(w as i32 - 1);
    for x in a..=b {
        blend_px(buf, w, h, x, y, c);
    }
}

fn draw_vline(buf: &mut [u8], w: u32, h: u32, x: i32, y0: i32, y1: i32, c: [u8; 4]) {
    if x < 0 || x >= w as i32 {
        return;
    }
    let a = y0.min(y1).max(0);
    let b = y0.max(y1).min(h as i32 - 1);
    for y in a..=b {
        blend_px(buf, w, h, x, y, c);
    }
}

#[inline]
fn lerp_u8(a: u8, b: u8, t: f32) -> u8 {
    let v = a as f32 + (b as f32 - a as f32) * t.clamp(0.0, 1.0);
    (v + 0.5).clamp(0.0, 255.0) as u8
}

/// Evaluates the authentic Windows 11 Light Mica backdrop color at `(x, y)` inside
/// a `width x height` titlebar band, combining a vertical cool-tint luminosity ramp
/// with subtle horizontal wallpaper-bleed modulation.
fn win11_mica_pixel(x: i32, y: i32, width: i32, titlebar_h: i32) -> [u8; 4] {
    let ty = if titlebar_h > 1 {
        (y.clamp(0, titlebar_h - 1) as f32) / ((titlebar_h - 1) as f32)
    } else {
        0.0
    };
    let tx = if width > 1 {
        (x.clamp(0, width - 1) as f32) / ((width - 1) as f32)
    } else {
        0.5
    };
    // Subtle Bloom wallpaper tint: cooler left, slightly warmer luminous center-right.
    let wave = ((tx - 0.62) * (tx - 0.62) * -6.0).exp();
    let r = lerp_u8(COL_MICA_TOP[0], COL_MICA_BOTTOM[0], ty).saturating_add((wave * 3.0) as u8);
    let g = lerp_u8(COL_MICA_TOP[1], COL_MICA_BOTTOM[1], ty).saturating_add((wave * 2.0) as u8);
    let b = lerp_u8(COL_MICA_TOP[2], COL_MICA_BOTTOM[2], ty);
    [r, g, b, 0xFF]
}

fn fill_mica_titlebar_bg(buf: &mut [u8], w: u32, h: u32, titlebar_h: i32) {
    let bw = w as i32;
    let bh = titlebar_h.min(h as i32);
    for y in 0..bh {
        for x in 0..bw {
            let px = win11_mica_pixel(x, y, bw, titlebar_h);
            blend_px(buf, w, h, x, y, px);
        }
    }
}

/// Draws a crisp Fluent 14x14 folder, Home, This PC, drive, or document icon.
fn draw_fluent_icon(buf: &mut [u8], w: u32, h: u32, x: i32, y: i32, label: &str) {
    if label == "Home" {
        // Fluent blue house glyph.
        for i in 0..6 {
            draw_hline(buf, w, h, x + 6 - i, x + 7 + i, y + 1 + i, COL_ACCENT_BLUE);
        }
        fill_rect(buf, w, h, SdfRect::new(x + 2, y + 7, 10, 6), [0x3B, 0x9B, 0xE8, 0xFF]);
        fill_rect(buf, w, h, SdfRect::new(x + 5, y + 9, 4, 4), [0xFF, 0xFF, 0xFF, 0xFF]);
        return;
    }
    if label == "This PC" || label.contains("Local Disk") {
        // Fluent monitor / drive glyph.
        fill_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            SdfRect::new(x + 1, y + 2, 12, 9),
            CornerRadii::uniform(2.0),
            SdfRgba::new(0x00, 0x78, 0xD4, 0xFF),
        );
        fill_rect(buf, w, h, SdfRect::new(x + 2, y + 3, 10, 6), [0x50, 0xB8, 0xF5, 0xFF]);
        draw_hline(buf, w, h, x + 4, x + 9, y + 12, [0x6B, 0x6B, 0x6B, 0xFF]);
        draw_vline(buf, w, h, x + 6, y + 11, y + 12, [0x6B, 0x6B, 0x6B, 0xFF]);
        draw_vline(buf, w, h, x + 7, y + 11, y + 12, [0x6B, 0x6B, 0x6B, 0xFF]);
        return;
    }
    if label == "OneDrive" {
        fill_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            SdfRect::new(x + 1, y + 6, 12, 6),
            CornerRadii::uniform(3.0),
            SdfRgba::new(0x0F, 0x6C, 0xBD, 0xFF),
        );
        fill_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            SdfRect::new(x + 3, y + 3, 7, 6),
            CornerRadii::uniform(3.0),
            SdfRgba::new(0x28, 0xA8, 0xEA, 0xFF),
        );
        return;
    }
    if label == "Network" {
        fill_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            SdfRect::new(x + 2, y + 2, 10, 10),
            CornerRadii::uniform(5.0),
            SdfRgba::new(0x16, 0x82, 0x9C, 0xFF),
        );
        draw_hline(buf, w, h, x + 3, x + 10, y + 7, [0x9C, 0xE6, 0xF5, 0xFF]);
        draw_vline(buf, w, h, x + 7, y + 3, y + 10, [0x9C, 0xE6, 0xF5, 0xFF]);
        return;
    }
    if label.contains('.') {
        // Fluent document sheet icon with folded top-right corner.
        fill_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            SdfRect::new(x + 2, y + 1, 10, 12),
            CornerRadii::uniform(1.5),
            SdfRgba::new(0xFF, 0xFF, 0xFF, 0xFF),
        );
        stroke_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            SdfRect::new(x + 2, y + 1, 10, 12),
            CornerRadii::uniform(1.5),
            1.0,
            SdfRgba::new(0x8A, 0x96, 0xA3, 0xFF),
        );
        draw_hline(buf, w, h, x + 4, x + 9, y + 5, [0x60, 0x88, 0xB8, 0xFF]);
        draw_hline(buf, w, h, x + 4, x + 9, y + 8, [0x9A, 0xA5, 0xB1, 0xFF]);
        draw_hline(buf, w, h, x + 4, x + 7, y + 10, [0x9A, 0xA5, 0xB1, 0xFF]);
        return;
    }
    // Authentic Windows 11 Fluent golden folder icon.
    fill_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        SdfRect::new(x + 1, y + 2, 6, 4),
        CornerRadii::top_only(1.5),
        SdfRgba::new(0xE0, 0xA8, 0x2E, 0xFF),
    );
    fill_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        SdfRect::new(x + 1, y + 4, 12, 9),
        CornerRadii::uniform(2.0),
        SdfRgba::new(0xF8, 0xC8, 0x46, 0xFF),
    );
    draw_hline(buf, w, h, x + 2, x + 11, y + 5, [0xFF, 0xE2, 0x8A, 0xFF]);
    draw_hline(buf, w, h, x + 2, x + 11, y + 12, [0xD9, 0x9E, 0x20, 0xFF]);
}

/// Draws crisp vector arrow glyphs for Back / Forward / Up / Refresh.
fn draw_nav_glyph(buf: &mut [u8], w: u32, h: u32, cx: i32, cy: i32, kind: u8, c: [u8; 4]) {
    match kind {
        0 => {
            // Left arrow
            draw_hline(buf, w, h, cx - 4, cx + 4, cy, c);
            for i in 1..=3 {
                blend_px(buf, w, h, cx - 4 + i, cy - i, c);
                blend_px(buf, w, h, cx - 4 + i, cy + i, c);
            }
        }
        1 => {
            // Right arrow
            draw_hline(buf, w, h, cx - 4, cx + 4, cy, c);
            for i in 1..=3 {
                blend_px(buf, w, h, cx + 4 - i, cy - i, c);
                blend_px(buf, w, h, cx + 4 - i, cy + i, c);
            }
        }
        2 => {
            // Up arrow
            draw_vline(buf, w, h, cx, cy - 4, cy + 4, c);
            for i in 1..=3 {
                blend_px(buf, w, h, cx - i, cy - 4 + i, c);
                blend_px(buf, w, h, cx + i, cy - 4 + i, c);
            }
        }
        _ => {
            // Circular refresh glyph
            draw_hline(buf, w, h, cx - 3, cx + 2, cy - 4, c);
            draw_hline(buf, w, h, cx - 2, cx + 3, cy + 4, c);
            draw_vline(buf, w, h, cx - 4, cy - 2, cy + 2, c);
            draw_vline(buf, w, h, cx + 4, cy - 1, cy + 2, c);
            blend_px(buf, w, h, cx + 3, cy - 3, c);
            blend_px(buf, w, h, cx + 2, cy - 2, c);
            blend_px(buf, w, h, cx + 4, cy - 4, c);
        }
    }
}

fn draw_caption_buttons(
    buf: &mut [u8],
    w: u32,
    h: u32,
    hovered: Option<Win11CaptionButton>,
    snap_open: bool,
    maximized: bool,
) {
    let min_r = Win11ExplorerRecomp::caption_button_rect(w, Win11CaptionButton::Minimize);
    let max_r = Win11ExplorerRecomp::caption_button_rect(w, Win11CaptionButton::Maximize);
    let cls_r = Win11ExplorerRecomp::caption_button_rect(w, Win11CaptionButton::Close);

    // Minimize button (46x32).
    if hovered == Some(Win11CaptionButton::Minimize) {
        fill_rect(
            buf,
            w,
            h,
            SdfRect::new(min_r.x, min_r.y, min_r.w, min_r.h),
            [0x00, 0x00, 0x00, 0x0E],
        );
    }
    let min_cx = min_r.x + min_r.w / 2;
    let min_cy = min_r.y + min_r.h / 2;
    draw_hline(buf, w, h, min_cx - 5, min_cx + 4, min_cy, COL_TEXT_PRIMARY);

    // Maximize / Restore button (46x32).
    if hovered == Some(Win11CaptionButton::Maximize) || snap_open {
        fill_rect(
            buf,
            w,
            h,
            SdfRect::new(max_r.x, max_r.y, max_r.w, max_r.h),
            [0x00, 0x00, 0x00, 0x10],
        );
    }
    let max_cx = max_r.x + max_r.w / 2;
    let max_cy = max_r.y + max_r.h / 2;
    if maximized {
        // Restore overlapping squares.
        let back = SdfRect::new(max_cx - 3, max_cy - 5, 8, 8);
        let front = SdfRect::new(max_cx - 5, max_cy - 3, 8, 8);
        stroke_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            back,
            CornerRadii::uniform(1.0),
            1.0,
            to_sdf_rgba(COL_TEXT_PRIMARY),
        );
        fill_rect(buf, w, h, front, COL_MICA_BOTTOM);
        stroke_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            front,
            CornerRadii::uniform(1.0),
            1.0,
            to_sdf_rgba(COL_TEXT_PRIMARY),
        );
    } else {
        let sq = SdfRect::new(max_cx - 5, max_cy - 5, 10, 10);
        stroke_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            sq,
            CornerRadii::uniform(1.5),
            1.0,
            to_sdf_rgba(COL_TEXT_PRIMARY),
        );
    }

    // Close button (46x32).
    let close_fg = if hovered == Some(Win11CaptionButton::Close) {
        fill_rect(
            buf,
            w,
            h,
            SdfRect::new(cls_r.x, cls_r.y, cls_r.w, cls_r.h),
            COL_CLOSE_HOVER,
        );
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else {
        COL_TEXT_PRIMARY
    };
    let cls_cx = cls_r.x + cls_r.w / 2;
    let cls_cy = cls_r.y + cls_r.h / 2;
    for d in -4..=4 {
        blend_px(buf, w, h, cls_cx + d, cls_cy + d, close_fg);
        blend_px(buf, w, h, cls_cx + d, cls_cy - d, close_fg);
    }
}

fn draw_mica_titlebar_and_tabs(buf: &mut [u8], w: u32, h: u32, exp: &Win11ExplorerRecomp) {
    let tb_h = WIN11_TITLEBAR_HEIGHT.min(h as i32);
    fill_mica_titlebar_bg(buf, w, h, tb_h);

    let caption_left = (w as i32 - WIN11_CAPTION_BTN_WIDTH * 3).max(40);
    let tab_area_w = (caption_left - 44).max(40);
    let tab_count = exp.tabs.len().max(1);
    let tab_w = ((tab_area_w / tab_count as i32).clamp(84, 210)).min(tab_area_w);

    let bold_style = TextStyle::bold(11.0);
    let reg_style = TextStyle::regular(11.0);

    let mut tx = 8;
    for (idx, tab) in exp.tabs.iter().enumerate() {
        if tx + 48 > caption_left - 28 {
            break;
        }
        let cur_w = tab_w.min(caption_left - 32 - tx);
        let tab_r = SdfRect::new(tx, 4, cur_w, tb_h - 4);
        let is_active = idx == exp.active_tab;
        if is_active {
            fill_rounded_rect_sdf_rgba32(
                buf,
                w,
                h,
                tab_r,
                CornerRadii::top_only(6.0),
                to_sdf_rgba(COL_SURFACE_NAV),
            );
            stroke_rounded_rect_sdf_rgba32(
                buf,
                w,
                h,
                SdfRect::new(tab_r.x, tab_r.y, tab_r.w, tab_r.h + 2),
                CornerRadii::top_only(6.0),
                1.0,
                SdfRgba::new(0x00, 0x00, 0x00, 0x12),
            );
        } else if idx > 0 && idx - 1 != exp.active_tab {
            draw_vline(buf, w, h, tx, 9, tb_h - 7, [0x00, 0x00, 0x00, 0x1A]);
        }

        draw_fluent_icon(buf, w, h, tx + 8, 11, &tab.title);
        draw_text_rgba32(
            buf,
            w as usize,
            tx + 26,
            13,
            &tab.title,
            if is_active {
                COL_TEXT_PRIMARY
            } else {
                COL_TEXT_SECONDARY
            },
            if is_active { bold_style } else { reg_style },
            tx + cur_w - 20,
        );
        // Subtle tab close 'x' glyph.
        let cx = tx + cur_w - 12;
        let cy = 18;
        for d in -2..=2 {
            blend_px(buf, w, h, cx + d, cy + d, COL_TEXT_SECONDARY);
            blend_px(buf, w, h, cx + d, cy - d, COL_TEXT_SECONDARY);
        }
        tx += cur_w + 2;
    }

    // New Tab '+' button.
    if tx + 24 < caption_left {
        let plus_r = SdfRect::new(tx + 4, 7, 24, 20);
        let pcx = plus_r.x + plus_r.w / 2;
        let pcy = plus_r.y + plus_r.h / 2;
        draw_hline(buf, w, h, pcx - 4, pcx + 4, pcy, COL_TEXT_PRIMARY);
        draw_vline(buf, w, h, pcx, pcy - 4, pcy + 4, COL_TEXT_PRIMARY);
    }

    draw_caption_buttons(
        buf,
        w,
        h,
        exp.hovered_caption_button,
        exp.snap_flyout_open,
        exp.window_maximized,
    );
}

fn draw_nav_and_address_bar(buf: &mut [u8], w: u32, h: u32, y0: i32, exp: &Win11ExplorerRecomp) {
    let nav_h = 38;
    let bw = w as i32;
    fill_rect(buf, w, h, SdfRect::new(0, y0, bw, nav_h), COL_SURFACE_NAV);
    draw_hline(buf, w, h, 0, bw - 1, y0 + nav_h - 1, COL_DIVIDER);

    let tab = exp.current_tab();
    let can_back = !tab.back_stack.is_empty();
    let can_fwd = !tab.forward_stack.is_empty();
    let can_up = tab.path != "Home" && tab.path != "This PC";

    let nav_states = [
        (16, 0u8, can_back),
        (44, 1u8, can_fwd),
        (72, 2u8, can_up),
        (100, 3u8, true),
    ];
    for (cx, kind, enabled) in nav_states {
        let col = if enabled {
            COL_TEXT_PRIMARY
        } else {
            COL_TEXT_DISABLED
        };
        draw_nav_glyph(buf, w, h, cx, y0 + nav_h / 2, kind, col);
    }

    let search_w = (bw / 4).clamp(110, 210).min((bw - 140).max(60));
    let addr_x = 120;
    let addr_w = (bw - addr_x - search_w - 18).max(80);
    let addr_r = SdfRect::new(addr_x, y0 + 5, addr_w, 28);
    fill_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        addr_r,
        CornerRadii::uniform(5.0),
        to_sdf_rgba(COL_SURFACE_LIST),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        addr_r,
        CornerRadii::uniform(5.0),
        1.0,
        SdfRgba::new(0x00, 0x00, 0x00, 0x1A),
    );

    draw_fluent_icon(buf, w, h, addr_r.x + 7, addr_r.y + 7, &tab.title);
    let style = TextStyle::regular(11.0);
    let mut bx = addr_r.x + 26;
    for (i, seg) in tab.path.split('\\').enumerate() {
        if i > 0 {
            draw_text_rgba32(
                buf,
                w as usize,
                bx,
                addr_r.y + 9,
                ">",
                COL_TEXT_SECONDARY,
                style,
                addr_r.right() - 8,
            );
            bx += 11;
        }
        draw_text_rgba32(
            buf,
            w as usize,
            bx,
            addr_r.y + 9,
            seg,
            COL_TEXT_PRIMARY,
            style,
            addr_r.right() - 8,
        );
        bx += measure_text_px(seg, style) + 8;
        if bx >= addr_r.right() - 12 {
            break;
        }
    }

    // Rounded Search Box pill.
    let search_r = SdfRect::new(addr_r.right() + 8, y0 + 5, search_w, 28);
    if search_r.right() <= bw - 4 {
        fill_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            search_r,
            CornerRadii::uniform(5.0),
            to_sdf_rgba(COL_SURFACE_LIST),
        );
        stroke_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            search_r,
            CornerRadii::uniform(5.0),
            1.0,
            SdfRgba::new(0x00, 0x00, 0x00, 0x1A),
        );
        let search_txt = if tab.search_query.is_empty() {
            format!("Search {}", tab.title)
        } else {
            tab.search_query.clone()
        };
        draw_text_rgba32(
            buf,
            w as usize,
            search_r.x + 10,
            search_r.y + 9,
            &search_txt,
            COL_TEXT_SECONDARY,
            style,
            search_r.right() - 22,
        );
        // Magnifying glass vector glyph.
        let mx = search_r.right() - 15;
        let my = search_r.y + 12;
        stroke_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            SdfRect::new(mx - 3, my - 3, 7, 7),
            CornerRadii::uniform(3.5),
            1.0,
            to_sdf_rgba(COL_TEXT_SECONDARY),
        );
        for d in 0..=3 {
            blend_px(buf, w, h, mx + 3 + d, my + 3 + d, COL_TEXT_SECONDARY);
        }
    }
}

fn draw_command_bar(buf: &mut [u8], w: u32, h: u32, y0: i32, exp: &Win11ExplorerRecomp) {
    let cmd_h = 40;
    let bw = w as i32;
    fill_rect(buf, w, h, SdfRect::new(0, y0, bw, cmd_h), COL_SURFACE_CMD);
    draw_hline(buf, w, h, 0, bw - 1, y0 + cmd_h - 1, COL_DIVIDER);

    let style = TextStyle::regular(11.0);
    let has_sel = !exp.current_tab().selected_indices.is_empty();
    let has_clip = !exp.clipboard_items.is_empty();

    // "+ New" pill with Accent Blue circle-plus glyph.
    let new_r = SdfRect::new(10, y0 + 6, 62, 28);
    fill_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        new_r,
        CornerRadii::uniform(4.0),
        SdfRgba::new(0xFF, 0xFF, 0xFF, 0xC8),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        new_r,
        CornerRadii::uniform(4.0),
        1.0,
        SdfRgba::new(0x00, 0x00, 0x00, 0x16),
    );
    stroke_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        SdfRect::new(new_r.x + 8, new_r.y + 8, 12, 12),
        CornerRadii::uniform(6.0),
        1.0,
        to_sdf_rgba(COL_ACCENT_BLUE),
    );
    draw_hline(buf, w, h, new_r.x + 11, new_r.x + 17, new_r.y + 14, COL_ACCENT_BLUE);
    draw_vline(buf, w, h, new_r.x + 14, new_r.y + 11, new_r.y + 17, COL_ACCENT_BLUE);
    draw_text_rgba32(
        buf,
        w as usize,
        new_r.x + 25,
        new_r.y + 9,
        "New",
        COL_TEXT_PRIMARY,
        style,
        new_r.right() - 4,
    );

    draw_vline(buf, w, h, new_r.right() + 8, y0 + 10, y0 + cmd_h - 10, [0xD6, 0xD6, 0xD6, 0xFF]);

    // Clipboard & item actions.
    let actions = [
        ("Cut", has_sel),
        ("Copy", has_sel),
        ("Paste", has_clip),
        ("Rename", has_sel),
        ("Share", has_sel),
        ("Delete", has_sel),
    ];
    let mut cx = new_r.right() + 16;
    for (label, enabled) in actions {
        let lw = measure_text_px(label, style) + 14;
        if cx + lw > bw - 140 {
            break;
        }
        draw_text_rgba32(
            buf,
            w as usize,
            cx + 6,
            y0 + 15,
            label,
            if enabled {
                COL_TEXT_PRIMARY
            } else {
                COL_TEXT_DISABLED
            },
            style,
            cx + lw,
        );
        cx += lw;
    }

    draw_vline(buf, w, h, cx + 4, y0 + 10, y0 + cmd_h - 10, [0xD6, 0xD6, 0xD6, 0xFF]);
    cx += 12;
    for label in ["Sort", "View", "..."] {
        let lw = measure_text_px(label, style) + 14;
        if cx + lw > bw - 82 {
            break;
        }
        draw_text_rgba32(
            buf,
            w as usize,
            cx + 6,
            y0 + 15,
            label,
            COL_TEXT_PRIMARY,
            style,
            cx + lw,
        );
        cx += lw;
    }

    // Right-aligned Details toggle button.
    let det_r = SdfRect::new(bw - 76, y0 + 6, 66, 28);
    let det_active = exp.show_details_pane || exp.show_preview_pane;
    if det_active {
        fill_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            det_r,
            CornerRadii::uniform(4.0),
            SdfRgba::new(0xE5, 0xF3, 0xFF, 0xFF),
        );
        stroke_rounded_rect_sdf_rgba32(
            buf,
            w,
            h,
            det_r,
            CornerRadii::uniform(4.0),
            1.0,
            to_sdf_rgba(COL_SEL_BORDER),
        );
    }
    draw_text_rgba32(
        buf,
        w as usize,
        det_r.x + 12,
        det_r.y + 9,
        "Details",
        if det_active {
            COL_ACCENT_BLUE
        } else {
            COL_TEXT_PRIMARY
        },
        style,
        det_r.right() - 4,
    );
}

fn draw_workspace_panes(
    buf: &mut [u8],
    w: u32,
    h: u32,
    y0: i32,
    body_h: i32,
    exp: &Win11ExplorerRecomp,
) {
    let bw = w as i32;
    let style = TextStyle::regular(11.0);
    let bold_style = TextStyle::bold(11.0);

    let nav_w = if exp.show_nav_pane && bw >= 340 {
        180.min(bw / 3)
    } else {
        0
    };
    let det_w = if (exp.show_details_pane || exp.show_preview_pane) && bw >= 440 {
        190.min(bw / 3)
    } else {
        0
    };
    let list_x = nav_w;
    let list_w = (bw - nav_w - det_w).max(60);

    // Left Navigation Pane (Mica sidebar).
    if nav_w > 0 {
        fill_rect(buf, w, h, SdfRect::new(0, y0, nav_w, body_h), COL_SURFACE_CMD);
        draw_vline(buf, w, h, nav_w - 1, y0, y0 + body_h - 1, COL_DIVIDER);
        let active_root = exp.current_tab().title.as_str();
        let mut ry = y0 + 8;
        for (i, &root) in exp.nav_roots.iter().enumerate() {
            if ry + 24 > y0 + body_h - 4 {
                break;
            }
            let is_active = root == active_root || exp.current_tab().path == root;
            if is_active {
                let pill = SdfRect::new(6, ry, nav_w - 14, 24);
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    pill,
                    CornerRadii::uniform(4.0),
                    SdfRgba::new(0xE8, 0xE8, 0xE8, 0xFF),
                );
                // Signature Win 11 3px vertical Accent Blue indicator pill.
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    SdfRect::new(6, ry + 5, 3, 14),
                    CornerRadii::uniform(1.5),
                    to_sdf_rgba(COL_ACCENT_BLUE),
                );
            }
            draw_fluent_icon(buf, w, h, 16, ry + 5, root);
            draw_text_rgba32(
                buf,
                w as usize,
                36,
                ry + 7,
                root,
                COL_TEXT_PRIMARY,
                if is_active { bold_style } else { style },
                nav_w - 10,
            );
            ry += 25;
            if i == 1 || i == 8 {
                draw_hline(buf, w, h, 12, nav_w - 14, ry + 2, COL_DIVIDER);
                ry += 6;
            }
        }
    }

    // Center File List surface.
    fill_rect(buf, w, h, SdfRect::new(list_x, y0, list_w, body_h), COL_SURFACE_LIST);
    let tab = exp.current_tab();

    if exp.view_mode == Win11ViewMode::Details {
        let hdr_h = 26;
        draw_hline(buf, w, h, list_x, list_x + list_w - 1, y0 + hdr_h - 1, [0xEB, 0xEB, 0xEB, 0xFF]);
        let col_name_x = list_x + 14;
        let col_date_x = list_x + (list_w * 46) / 100;
        let col_type_x = list_x + (list_w * 72) / 100;
        let col_size_x = list_x + (list_w * 88) / 100;

        let cols = [
            (col_name_x, "Name", Win11SortField::Name),
            (col_date_x, "Date modified", Win11SortField::DateModified),
            (col_type_x, "Type", Win11SortField::Type),
            (col_size_x, "Size", Win11SortField::Size),
        ];
        for (cx, label, field) in cols {
            if cx + 28 >= list_x + list_w {
                continue;
            }
            let txt = if exp.sort_field == field {
                if exp.sort_order == Win11SortOrder::Ascending {
                    format!("{} ^", label)
                } else {
                    format!("{} v", label)
                }
            } else {
                label.to_string()
            };
            draw_text_rgba32(
                buf,
                w as usize,
                cx,
                y0 + 8,
                &txt,
                COL_TEXT_SECONDARY,
                style,
                list_x + list_w - 6,
            );
        }

        let row_h = if exp.options.compact_view { 22 } else { 28 };
        let mut ry = y0 + hdr_h + 4;
        for (idx, item) in tab.items.iter().enumerate() {
            if ry + row_h > y0 + body_h - 4 {
                break;
            }
            let selected = tab.selected_indices.contains(&idx);
            if selected {
                let row_r = SdfRect::new(list_x + 6, ry, list_w - 12, row_h - 2);
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    row_r,
                    CornerRadii::uniform(4.0),
                    to_sdf_rgba(COL_SEL_FILL),
                );
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    row_r,
                    CornerRadii::uniform(4.0),
                    1.0,
                    to_sdf_rgba(COL_SEL_BORDER),
                );
            }
            let text_y = ry + (row_h - 10) / 2;
            draw_fluent_icon(buf, w, h, col_name_x, ry + (row_h - 14) / 2, item);
            draw_text_rgba32(
                buf,
                w as usize,
                col_name_x + 20,
                text_y,
                item,
                COL_TEXT_PRIMARY,
                style,
                col_date_x - 8,
            );
            if col_date_x + 40 < list_x + list_w {
                draw_text_rgba32(
                    buf,
                    w as usize,
                    col_date_x,
                    text_y,
                    "2026-12-14",
                    COL_TEXT_SECONDARY,
                    style,
                    col_type_x - 6,
                );
            }
            if col_type_x + 30 < list_x + list_w {
                let kind = if item.contains('.') {
                    "File"
                } else if item.contains("Disk") {
                    "Local Disk"
                } else {
                    "File folder"
                };
                draw_text_rgba32(
                    buf,
                    w as usize,
                    col_type_x,
                    text_y,
                    kind,
                    COL_TEXT_SECONDARY,
                    style,
                    list_x + list_w - 8,
                );
            }
            ry += row_h;
        }
    } else {
        // Icon / Tiles / Content grid mode.
        let cell_w = 104;
        let cell_h = 56;
        let cols = ((list_w - 16) / cell_w).max(1);
        for (idx, item) in tab.items.iter().enumerate() {
            let col = (idx as i32) % cols;
            let row = (idx as i32) / cols;
            let cx = list_x + 10 + col * cell_w;
            let cy = y0 + 10 + row * cell_h;
            if cy + cell_h > y0 + body_h - 4 {
                break;
            }
            let cell_r = SdfRect::new(cx, cy, cell_w - 6, cell_h - 6);
            if tab.selected_indices.contains(&idx) {
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    cell_r,
                    CornerRadii::uniform(4.0),
                    to_sdf_rgba(COL_SEL_FILL),
                );
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    cell_r,
                    CornerRadii::uniform(4.0),
                    1.0,
                    to_sdf_rgba(COL_SEL_BORDER),
                );
            }
            draw_fluent_icon(buf, w, h, cx + (cell_w - 20) / 2, cy + 8, item);
            draw_text_rgba32(
                buf,
                w as usize,
                cx + 6,
                cy + 28,
                item,
                COL_TEXT_PRIMARY,
                style,
                cell_r.right() - 4,
            );
        }
    }

    // Right Details / Preview Pane.
    if det_w > 0 {
        let det_x = bw - det_w;
        fill_rect(buf, w, h, SdfRect::new(det_x, y0, det_w, body_h), COL_SURFACE_NAV);
        draw_vline(buf, w, h, det_x, y0, y0 + body_h - 1, COL_DIVIDER);
        let title = tab
            .selected_indices
            .first()
            .and_then(|&i| tab.items.get(i))
            .map(String::as_str)
            .unwrap_or(tab.title.as_str());
        draw_fluent_icon(buf, w, h, det_x + 16, y0 + 16, title);
        draw_text_rgba32(
            buf,
            w as usize,
            det_x + 36,
            y0 + 18,
            title,
            COL_TEXT_PRIMARY,
            bold_style,
            bw - 10,
        );
        draw_hline(buf, w, h, det_x + 12, bw - 12, y0 + 40, COL_DIVIDER);
        let loc_line = format!("Location: {}", tab.path);
        draw_text_rgba32(
            buf,
            w as usize,
            det_x + 14,
            y0 + 52,
            &loc_line,
            COL_TEXT_SECONDARY,
            style,
            bw - 10,
        );
        let count_line = format!("Items: {}", tab.items.len());
        draw_text_rgba32(
            buf,
            w as usize,
            det_x + 14,
            y0 + 70,
            &count_line,
            COL_TEXT_SECONDARY,
            style,
            bw - 10,
        );
    }
}

fn draw_status_bar(buf: &mut [u8], w: u32, h: u32, y0: i32, status_h: i32, exp: &Win11ExplorerRecomp) {
    let bw = w as i32;
    fill_rect(buf, w, h, SdfRect::new(0, y0, bw, status_h), COL_SURFACE_CMD);
    draw_hline(buf, w, h, 0, bw - 1, y0, COL_DIVIDER);

    let tab = exp.current_tab();
    let status = if tab.selected_indices.is_empty() {
        format!("{} items", tab.items.len())
    } else {
        format!(
            "{} items  |  {} selected",
            tab.items.len(),
            tab.selected_indices.len()
        )
    };
    draw_text_rgba32(
        buf,
        w as usize,
        12,
        y0 + 7,
        &status,
        COL_TEXT_SECONDARY,
        TextStyle::regular(10.5),
        bw - 64,
    );

    // Quick view-mode toggles on the right (Details + Large Icons).
    let details_active = exp.view_mode == Win11ViewMode::Details;
    let bx1 = bw - 48;
    let bx2 = bw - 24;
    for row in 0..3 {
        draw_hline(
            buf,
            w,
            h,
            bx1,
            bx1 + 10,
            y0 + 7 + row * 3,
            if details_active {
                COL_ACCENT_BLUE
            } else {
                COL_TEXT_SECONDARY
            },
        );
    }
    stroke_rounded_rect_sdf_rgba32(
        buf,
        w,
        h,
        SdfRect::new(bx2, y0 + 6, 10, 10),
        CornerRadii::uniform(1.5),
        1.0,
        to_sdf_rgba(if !details_active {
            COL_ACCENT_BLUE
        } else {
            COL_TEXT_SECONDARY
        }),
    );
}

/// Renders the Windows 11 Snap Layouts hover flyout anchored beneath the Maximize
/// button with DirectComposition elevation shadow, 8px SDF rounded Acrylic card,
/// 1px `#00000024` hairline border, and interactive Snap Layout zone thumbnails.
fn draw_snap_layouts_flyout(buf: &mut [u8], w: u32, h: u32, exp: &Win11ExplorerRecomp) {
    let fr = exp.snap_flyout_rect(w, h);
    let sdf_fr = SdfRect::new(fr.x, fr.y, fr.w, fr.h);
    let radii = CornerPreference::DwmwcpRound.radii_for_rect(sdf_fr);

    draw_elevation_shadow_rgba32(buf, w, h, sdf_fr, radii, ElevationPreset::Win11MenuFlyout);
    fill_rounded_rect_sdf_rgba32(buf, w, h, sdf_fr, radii, to_sdf_rgba(COL_SURFACE_NAV));
    stroke_rounded_rect_sdf_rgba32(buf, w, h, sdf_fr, radii, 1.0, to_sdf_rgba(WIN11_BORDER_RGBA));

    let cols = if fr.w >= 210 { 3 } else { 2 };
    let rows = 2;
    let pad = 12;
    let gap_x = 10;
    let gap_y = 10;
    let cell_w = ((fr.w - pad * 2 - gap_x * (cols - 1)) / cols).max(24);
    let cell_h = ((fr.h - pad * 2 - gap_y * (rows - 1)) / rows).max(18);
    let layouts_to_draw = (cols * rows) as usize;

    for (idx, &layout) in ALL_SNAP_LAYOUTS.iter().take(layouts_to_draw).enumerate() {
        let col = (idx as i32) % cols;
        let row = (idx as i32) / cols;
        let cx = fr.x + pad + col * (cell_w + gap_x);
        let cy = fr.y + pad + row * (cell_h + gap_y);
        let zones = Win11ExplorerRecomp::snap_layout_zones(layout);

        for (z_idx, &(xp, yp, wp, hp)) in zones.iter().enumerate() {
            let zx = cx + (cell_w * xp as i32) / 100 + 1;
            let zy = cy + (cell_h * yp as i32) / 100 + 1;
            let zw = ((cell_w * wp as i32) / 100 - 2).max(4);
            let zh = ((cell_h * hp as i32) / 100 - 2).max(4);
            let zr = SdfRect::new(zx, zy, zw, zh);

            let is_hovered = exp.hovered_snap_zone == Some((layout, z_idx as u8));
            let is_active = exp
                .active_snap_zone
                .map(|z| z.layout == layout && z.zone_index == z_idx as u8)
                .unwrap_or(false);

            let (fill_col, stroke_col) = if is_hovered {
                (COL_ACCENT_BLUE, COL_ACCENT_BLUE_DARK)
            } else if is_active {
                (COL_SNAP_ZONE_ACTIVE, COL_ACCENT_BLUE)
            } else {
                (COL_SNAP_ZONE_DEFAULT, COL_SNAP_ZONE_STROKE)
            };

            fill_rounded_rect_sdf_rgba32(
                buf,
                w,
                h,
                zr,
                CornerRadii::uniform(3.0),
                to_sdf_rgba(fill_col),
            );
            stroke_rounded_rect_sdf_rgba32(
                buf,
                w,
                h,
                zr,
                CornerRadii::uniform(3.0),
                1.0,
                to_sdf_rgba(stroke_col),
            );
        }
    }
}

fn render_win11_explorer_window(buf: &mut [u8], w: u32, h: u32, exp: &Win11ExplorerRecomp) {
    let bw = w as i32;
    let bh = h as i32;
    fill_rect(buf, w, h, SdfRect::new(0, 0, bw, bh), COL_SURFACE_CMD);

    // 1. 32px Mica Titlebar with integrated WinUI 3 tabs & 46x32 caption buttons.
    draw_mica_titlebar_and_tabs(buf, w, h, exp);

    // 2. Navigation / Breadcrumb Address Bar / Search Pill (y = 32..70).
    let nav_y = WIN11_TITLEBAR_HEIGHT;
    if bh > nav_y + 38 {
        draw_nav_and_address_bar(buf, w, h, nav_y, exp);
    }

    // 3. WinUI 3 Command Bar (y = 70..110).
    let cmd_y = nav_y + 38;
    if bh > cmd_y + 40 {
        draw_command_bar(buf, w, h, cmd_y, exp);
    }

    // 4. Workspace Panes + 24px Status Bar.
    let status_h = 24.min((bh - WIN11_TITLEBAR_HEIGHT).max(0));
    let body_y = cmd_y + 40;
    let body_h = (bh - body_y - status_h).max(0);
    if body_h > 0 {
        draw_workspace_panes(buf, w, h, body_y, body_h, exp);
    }
    if status_h > 0 {
        draw_status_bar(buf, w, h, bh - status_h, status_h, exp);
    }

    // 5. 8px SDF rounded corners (`DWMWCP_ROUND`) + 1px `#00000024` hairline border.
    let corner_radii = if exp.window_maximized {
        CornerRadii::ZERO
    } else {
        CornerPreference::DwmwcpRound.radii_for_size(bw, bh)
    };
    clip_surface_rounded_corners_rgba32(
        buf,
        w,
        h,
        SdfRect::new(0, 0, bw, bh),
        corner_radii,
        Some(to_sdf_rgba(WIN11_BORDER_RGBA)),
    );

    // 6. Optional Snap Layouts hover flyout anchored under the Maximize button.
    if exp.snap_flyout_open && bw >= 160 && bh >= 120 {
        draw_snap_layouts_flyout(buf, w, h, exp);
    }
}

fn render_win11_dialog(buf: &mut [u8], w: u32, h: u32, dlg: &RecompDialogTree) {
    let bw = w as i32;
    let bh = h as i32;
    fill_rect(buf, w, h, SdfRect::new(0, 0, bw, bh), COL_SURFACE_CMD);

    // 32px Mica dialog titlebar with title and Close button.
    let tb_h = WIN11_TITLEBAR_HEIGHT.min(bh);
    fill_mica_titlebar_bg(buf, w, h, tb_h);
    draw_hline(buf, w, h, 0, bw - 1, tb_h - 1, COL_DIVIDER);
    draw_text_rgba32(
        buf,
        w as usize,
        14,
        10,
        &dlg.title,
        COL_TEXT_PRIMARY,
        TextStyle::bold(11.5),
        (bw - WIN11_CAPTION_BTN_WIDTH - 8).max(20),
    );
    let cls_cx = bw - WIN11_CAPTION_BTN_WIDTH / 2;
    let cls_cy = tb_h / 2;
    for d in -4..=4 {
        blend_px(buf, w, h, cls_cx + d, cls_cy + d, COL_TEXT_PRIMARY);
        blend_px(buf, w, h, cls_cx + d, cls_cy - d, COL_TEXT_PRIMARY);
    }

    let style = TextStyle::regular(11.0);
    let src_w = dlg.client_size.w.max(1);
    let src_h = dlg.client_size.h.max(1);
    let body_h = (bh - tb_h).max(1);

    for c in &dlg.children {
        if !c.visible {
            continue;
        }
        let cx = (c.rect.x * bw) / src_w;
        let cy = tb_h + (c.rect.y * body_h) / src_h;
        let cw = ((c.rect.w * bw) / src_w).max(12);
        let ch = ((c.rect.h * body_h) / src_h).max(14);
        let r = SdfRect::new(cx, cy, cw, ch);
        let label = c.text.replace('&', "");

        match c.class_name {
            "BUTTON" => {
                let btype = c.style & 0x0F;
                if btype == BS_GROUPBOX {
                    stroke_rounded_rect_sdf_rgba32(
                        buf,
                        w,
                        h,
                        r,
                        CornerRadii::uniform(4.0),
                        1.0,
                        SdfRgba::new(0xD8, 0xD8, 0xD8, 0xFF),
                    );
                    draw_text_rgba32(
                        buf,
                        w as usize,
                        r.x + 8,
                        r.y + 2,
                        &label,
                        COL_TEXT_SECONDARY,
                        TextStyle::bold(10.5),
                        r.right() - 6,
                    );
                } else if btype == BS_AUTOCHECKBOX || btype == BS_AUTORADIOBUTTON {
                    let box_r = SdfRect::new(r.x, r.y + (r.h - 14).max(0) / 2, 14, 14);
                    let rad = if btype == BS_AUTORADIOBUTTON { 7.0 } else { 3.0 };
                    if c.checked {
                        fill_rounded_rect_sdf_rgba32(
                            buf,
                            w,
                            h,
                            box_r,
                            CornerRadii::uniform(rad),
                            to_sdf_rgba(COL_ACCENT_BLUE),
                        );
                        fill_rounded_rect_sdf_rgba32(
                            buf,
                            w,
                            h,
                            SdfRect::new(box_r.x + 4, box_r.y + 4, 6, 6),
                            CornerRadii::uniform(if btype == BS_AUTORADIOBUTTON { 3.0 } else { 1.0 }),
                            SdfRgba::new(0xFF, 0xFF, 0xFF, 0xFF),
                        );
                    } else {
                        fill_rounded_rect_sdf_rgba32(
                            buf,
                            w,
                            h,
                            box_r,
                            CornerRadii::uniform(rad),
                            to_sdf_rgba(COL_SURFACE_LIST),
                        );
                        stroke_rounded_rect_sdf_rgba32(
                            buf,
                            w,
                            h,
                            box_r,
                            CornerRadii::uniform(rad),
                            1.0,
                            SdfRgba::new(0x88, 0x88, 0x88, 0xFF),
                        );
                    }
                    draw_text_rgba32(
                        buf,
                        w as usize,
                        box_r.right() + 6,
                        r.y + 2,
                        &label,
                        COL_TEXT_PRIMARY,
                        style,
                        r.right(),
                    );
                } else {
                    let is_def = btype == BS_DEFPUSHBUTTON;
                    let (bg, fg, border) = if is_def {
                        (COL_ACCENT_BLUE, [0xFF, 0xFF, 0xFF, 0xFF], COL_ACCENT_BLUE_DARK)
                    } else {
                        (COL_SURFACE_LIST, COL_TEXT_PRIMARY, [0x00, 0x00, 0x00, 0x1E])
                    };
                    fill_rounded_rect_sdf_rgba32(
                        buf,
                        w,
                        h,
                        r,
                        CornerRadii::uniform(4.0),
                        to_sdf_rgba(bg),
                    );
                    stroke_rounded_rect_sdf_rgba32(
                        buf,
                        w,
                        h,
                        r,
                        CornerRadii::uniform(4.0),
                        1.0,
                        to_sdf_rgba(border),
                    );
                    let tw = measure_text_px(&label, style);
                    let tx = r.x + ((r.w - tw) / 2).max(4);
                    draw_text_rgba32(buf, w as usize, tx, r.y + (r.h - 10).max(0) / 2, &label, fg, style, r.right() - 2);
                }
            }
            "EDIT" | "COMBOBOX" => {
                fill_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    r,
                    CornerRadii::uniform(4.0),
                    to_sdf_rgba(COL_SURFACE_LIST),
                );
                stroke_rounded_rect_sdf_rgba32(
                    buf,
                    w,
                    h,
                    r,
                    CornerRadii::uniform(4.0),
                    1.0,
                    SdfRgba::new(0x00, 0x00, 0x00, 0x22),
                );
                draw_hline(buf, w, h, r.x + 2, r.right() - 3, r.bottom() - 1, COL_ACCENT_BLUE);
                draw_text_rgba32(
                    buf,
                    w as usize,
                    r.x + 6,
                    r.y + 3,
                    &label,
                    COL_TEXT_PRIMARY,
                    style,
                    r.right() - 4,
                );
            }
            _ => {
                if !label.is_empty() {
                    draw_text_rgba32(
                        buf,
                        w as usize,
                        r.x,
                        r.y + 2,
                        &label,
                        COL_TEXT_PRIMARY,
                        style,
                        r.right(),
                    );
                }
            }
        }
    }

    clip_surface_rounded_corners_rgba32(
        buf,
        w,
        h,
        SdfRect::new(0, 0, bw, bh),
        CornerPreference::DwmwcpRound.radii_for_size(bw, bh),
        Some(to_sdf_rgba(WIN11_BORDER_RGBA)),
    );
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn count_menu_items(items: &[RecompMenuItem]) -> usize {
        items
            .iter()
            .map(|it| 1 + count_menu_items(it.children))
            .sum()
    }

    #[test]
    fn embedded_rsrc_counts_match_win11_specs() {
        assert_eq!(ALL_DIALOGS.len(), 5);
        assert_eq!(DLG_EXPLORER_MAIN.controls.len(), 24);
        assert_eq!(DLG_FOLDER_OPTIONS_GENERAL.controls.len(), 17);
        assert_eq!(DLG_FOLDER_OPTIONS_VIEW.controls.len(), 13);
        assert_eq!(DLG_PROPERTIES_GENERAL.controls.len(), 18);
        assert_eq!(DLG_RUN_DIALOG.controls.len(), 7);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 79);

        assert_eq!(ALL_MENUS.len(), 7);
        assert_eq!(count_menu_items(MENU_COMMAND_BAR_NEW), 6);
        assert_eq!(count_menu_items(MENU_COMMAND_BAR_SORT), 15);
        assert_eq!(count_menu_items(MENU_COMMAND_BAR_VIEW), 18);
        assert_eq!(count_menu_items(MENU_COMMAND_BAR_OVERFLOW), 9);
        assert_eq!(count_menu_items(MENU_MODERN_CONTEXT_ITEM), 12);
        assert_eq!(count_menu_items(MENU_TAB_CONTEXT), 7);
        assert_eq!(count_menu_items(MENU_TASKBAR_WIN11), 2);

        assert_eq!(ACCEL_WIN11_EXPLORER.len(), 26);
        assert_eq!(STRING_TABLE.len(), 8);
        assert_eq!(load_string(509), Some("File Explorer"));
        assert_eq!(load_string(510), Some("Home"));
    }

    #[test]
    fn exact_hwnd_creation_order_and_dlu_mapping() {
        let mut exp = Win11ExplorerRecomp::new();
        assert_eq!(exp.main_tree.dialog_res_id, IDD_EXPLORER_MAIN);
        assert_eq!(exp.main_tree.children.len(), DLG_EXPLORER_MAIN.controls.len());
        for (i, (hwnd, ctrl)) in exp
            .main_tree
            .children
            .iter()
            .zip(DLG_EXPLORER_MAIN.controls.iter())
            .enumerate()
        {
            assert_eq!(hwnd.hwnd, exp.main_tree.root_hwnd + 1 + i as u32);
            assert_eq!(hwnd.control_id, ctrl.id);
            assert_eq!(hwnd.class_name, ctrl.class_name);
            assert_eq!(hwnd.style, ctrl.style);
            assert_eq!(hwnd.ex_style, ctrl.ex_style);
            assert_eq!(
                hwnd.rect,
                DialogBaseUnits::SEGOE_UI_9.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
            );
        }

        for spec in ALL_DIALOGS {
            let tree = exp.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn winui3_tabs_and_navigation_dispatch() {
        let mut exp = Win11ExplorerRecomp::new();
        assert_eq!(exp.tabs.len(), 1);
        assert_eq!(exp.current_tab().path, "Home");

        // Ctrl+T opens a new tab.
        let cmd_new_tab = exp
            .translate_accelerator(FVIRTKEY | FCONTROL, b'T' as u16)
            .unwrap();
        assert_eq!(cmd_new_tab, IDM_TAB_NEW as u16);
        assert!(exp.wm_command(cmd_new_tab as u32));
        assert_eq!(exp.tabs.len(), 2);
        assert_eq!(exp.active_tab, 1);

        // Navigate via WM_NOTIFY on navigation tree to "This PC" (index 9).
        assert!(exp.wm_notify(IDC_NAV_TREE, TVN_SELCHANGEDW, 9));
        assert_eq!(exp.current_tab().path, "This PC");
        assert_eq!(exp.main_tree.title, "This PC - File Explorer");

        // Back / Forward history.
        assert!(exp.wm_command(IDM_NAV_BACK));
        assert_eq!(exp.current_tab().path, "Home");
        assert!(exp.wm_command(IDM_NAV_FORWARD));
        assert_eq!(exp.current_tab().path, "This PC");

        // Duplicate tab and switch tabs via TCN_SELCHANGE.
        assert!(exp.wm_command(IDM_TAB_DUPLICATE));
        assert_eq!(exp.tabs.len(), 3);
        assert!(exp.wm_notify(IDC_TAB_STRIP, TCN_SELCHANGE, 0));
        assert_eq!(exp.active_tab, 0);

        // Close other tabs leaves 1 tab; closing the last tab returns false.
        assert!(exp.wm_command(IDM_TAB_CLOSE_OTHERS));
        assert_eq!(exp.tabs.len(), 1);
        assert!(!exp.wm_command(IDM_TAB_CLOSE));
    }

    #[test]
    fn command_bar_clipboard_view_and_sort_dispatch() {
        let mut exp = Win11ExplorerRecomp::new();

        // Create new folder and select all.
        assert!(exp.wm_command(IDM_NEW_FOLDER));
        assert!(exp.current_tab().items.contains(&"New folder".to_string()));
        assert!(exp.wm_command(IDM_SELECT_ALL));
        assert_eq!(
            exp.current_tab().selected_indices.len(),
            exp.current_tab().items.len()
        );

        // Copy & Paste duplicates selected items.
        let before = exp.current_tab().items.len();
        assert!(exp.wm_command(IDM_EDIT_COPY));
        assert!(exp.wm_command(IDM_EDIT_PASTE));
        assert_eq!(exp.current_tab().items.len(), before * 2);

        // Select single item via LVN_ITEMCHANGED, rename, then delete.
        assert!(exp.wm_notify(IDC_FOLDER_LIST, LVN_ITEMCHANGED, 0));
        assert!(exp.wm_command(IDM_EDIT_RENAME));
        assert!(exp.current_tab().items[0].ends_with(" (Renamed)"));
        let count_before_del = exp.current_tab().items.len();
        assert!(exp.wm_command(IDM_EDIT_DELETE));
        assert_eq!(exp.current_tab().items.len(), count_before_del - 1);

        // View mode, sort order, and mutually exclusive Details/Preview panes.
        assert!(exp.wm_command(IDM_VIEW_LARGE));
        assert_eq!(exp.view_mode, Win11ViewMode::LargeIcons);
        assert!(exp.wm_command(IDM_SORT_DESCENDING));
        assert_eq!(exp.sort_order, Win11SortOrder::Descending);
        assert!(exp.wm_command(IDM_TOGGLE_DETAILS_PANE));
        assert!(exp.show_details_pane);
        assert!(!exp.show_preview_pane);
        assert!(exp.wm_command(IDM_TOGGLE_PREVIEW_PANE));
        assert!(exp.show_preview_pane);
        assert!(!exp.show_details_pane);
    }

    #[test]
    fn folder_options_dialogs_wm_size_and_render_rgba32() {
        let mut exp = Win11ExplorerRecomp::new();

        // Open Folder Options General, toggle single-click, apply via PSN_APPLY.
        assert!(exp.wm_command(IDM_FOLDER_OPTIONS));
        assert_eq!(
            exp.active_dialog().unwrap().dialog_res_id,
            IDD_FOLDER_OPTIONS_GENERAL
        );
        assert!(exp.wm_command(IDC_SINGLE_CLICK));
        assert!(exp.wm_notify(0, PSN_APPLY, 0));
        assert!(exp.options.single_click_open);
        assert!(exp.wm_command(IDOK));
        assert!(exp.active_dialog().is_none());

        // Open Folder Options View, toggle compact view and hidden items, OK.
        exp.open_dialog(IDD_FOLDER_OPTIONS_VIEW).expect("view dialog");
        assert!(exp.wm_command(IDC_OPT_COMPACT_VIEW));
        assert!(exp.wm_command(IDC_OPT_SHOW_HIDDEN));
        assert!(exp.wm_command(IDOK));
        assert!(exp.options.compact_view);
        assert!(exp.options.show_hidden_items);

        // WM_SIZE reflows child HWND rects cleanly and render_rgba32 outputs valid RGBA32.
        exp.wm_size(960, 600);
        let status = exp
            .main_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_STATUS_BAR)
            .unwrap();
        assert_eq!(status.rect.w, 960);
        assert_eq!(status.rect.y, 600 - 22);

        let fb = exp.render_rgba32(640, 400);
        assert_eq!(fb.len(), 640 * 400 * 4);
        // Top-left (0, 0) is clipped outside the 8px SDF rounded corner.
        assert_eq!(&fb[0..4], &[0, 0, 0, 0]);
        // Interior center pixel is fully opaque.
        let center_idx = (200 * 640 + 320) * 4;
        assert_eq!(fb[center_idx + 3], 0xFF);

        // Run dialog renders with 8px SDF corners and dispatches LaunchRunCommand on OK.
        assert!(exp.wm_command(IDM_SHELL_RUN));
        exp.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_RUN_EDIT, "notepad.exe");
        let dlg_fb = exp.render_active_dialog_rgba32(420, 200).expect("renders");
        assert_eq!(dlg_fb.len(), 420 * 200 * 4);
        assert_eq!(&dlg_fb[0..4], &[0, 0, 0, 0]);
        assert!(exp.wm_command(IDOK));
        assert!(exp
            .pending_actions
            .contains(&Win11ExplorerAction::LaunchRunCommand(
                "notepad.exe".to_string()
            )));
    }

    fn px_at(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * w + x) * 4) as usize;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn win11_mica_titlebar_8px_sdf_corners_and_hairline_border() {
        let mut exp = Win11ExplorerRecomp::new();
        let w = 640u32;
        let h = 400u32;
        let fb = exp.render_rgba32(w, h);

        // 1. Exact 32px Mica titlebar geometry & 46x32 caption buttons.
        assert_eq!(WIN11_TITLEBAR_HEIGHT, 32);
        assert_eq!(
            Win11ExplorerRecomp::caption_button_rect(w, Win11CaptionButton::Close),
            PxRect { x: 594, y: 0, w: 46, h: 32 }
        );
        assert_eq!(
            Win11ExplorerRecomp::caption_button_rect(w, Win11CaptionButton::Maximize),
            PxRect { x: 548, y: 0, w: 46, h: 32 }
        );
        assert_eq!(
            Win11ExplorerRecomp::caption_button_rect(w, Win11CaptionButton::Minimize),
            PxRect { x: 502, y: 0, w: 46, h: 32 }
        );

        // 2. 8px SDF rounded corners: (0,0) transparent, monotonic AA ramp along corner diagonal.
        assert_eq!(px_at(&fb, w, 0, 0)[3], 0);
        assert_eq!(px_at(&fb, w, w - 1, 0)[3], 0);
        assert_eq!(px_at(&fb, w, 0, h - 1)[3], 0);
        assert_eq!(px_at(&fb, w, w - 1, h - 1)[3], 0);

        let mut prev_a = 0u8;
        let mut saw_aa = false;
        for d in 0..=8 {
            let a = px_at(&fb, w, d, d)[3];
            assert!(a >= prev_a, "alpha must ramp monotonically at ({d},{d})");
            if a > 0 && a < 255 {
                saw_aa = true;
            }
            prev_a = a;
        }
        assert_eq!(prev_a, 255);
        assert!(saw_aa, "expected subpixel AA fringe on 8px SDF corner");

        // 3. 1px #00000024 hairline border darkens row 0 relative to interior Mica row 2.
        let top_border_px = px_at(&fb, w, 400, 0);
        let mica_inner_px = px_at(&fb, w, 400, 2);
        assert_eq!(top_border_px[3], 255);
        assert!(
            top_border_px[0] < mica_inner_px[0]
                && top_border_px[1] < mica_inner_px[1]
                && top_border_px[2] < mica_inner_px[2],
            "expected 1px #00000024 hairline border to darken perimeter pixel: {:?} vs {:?}",
            top_border_px,
            mica_inner_px
        );

        // 4. Maximized state switches to square DWM corners (alpha 255 at (0,0)).
        exp.toggle_maximize();
        assert!(exp.window_maximized);
        let max_fb = exp.render_rgba32(w, h);
        assert_eq!(px_at(&max_fb, w, 0, 0)[3], 255);
    }

    #[test]
    fn win11_snap_layouts_hover_flyout_state_and_rendering() {
        let mut exp = Win11ExplorerRecomp::new();
        let w = 640u32;
        let h = 400u32;

        // Baseline render without Snap Layouts flyout.
        assert!(!exp.snap_flyout_open);
        let base_fb = exp.render_rgba32(w, h);

        // Hovering Maximize opens the Snap Layouts flyout anchored beneath Maximize.
        exp.set_caption_hover(Some(Win11CaptionButton::Maximize));
        assert!(exp.snap_flyout_open);
        let flyout_r = exp.snap_flyout_rect(w, h);
        assert_eq!(flyout_r.y, WIN11_TITLEBAR_HEIGHT + 4);
        assert!(flyout_r.w >= 200);
        assert!(flyout_r.h >= 100);

        // Hovering zone 0 of Split5050 highlights it in Win 11 Accent Blue (#0067C0).
        exp.hover_snap_zone(Some((Win11SnapLayoutKind::Split5050, 0)));
        let flyout_fb = exp.render_rgba32(w, h);
        assert_ne!(base_fb, flyout_fb);

        let mut saw_accent_blue = false;
        for y in flyout_r.y..(flyout_r.y + flyout_r.h) {
            for x in flyout_r.x..(flyout_r.x + flyout_r.w) {
                let p = px_at(&flyout_fb, w, x as u32, y as u32);
                if p == [0x00, 0x67, 0xC0, 0xFF] {
                    saw_accent_blue = true;
                    break;
                }
            }
            if saw_accent_blue {
                break;
            }
        }
        assert!(
            saw_accent_blue,
            "hovered Snap Layout zone must render Win 11 Accent Blue #0067C0"
        );

        // Applying a snap zone records bounds and closes the flyout.
        let applied = exp
            .apply_snap_zone(Win11SnapLayoutKind::MainAndTwoRight, 1)
            .expect("valid zone");
        assert_eq!(applied.bounds_pct, (50, 0, 50, 50));
        assert_eq!(exp.active_snap_zone, Some(applied));
        assert!(!exp.snap_flyout_open);
        assert!(exp.hovered_snap_zone.is_none());

        // Invalid zone index returns None.
        assert!(exp.apply_snap_zone(Win11SnapLayoutKind::Split5050, 9).is_none());
    }
}
