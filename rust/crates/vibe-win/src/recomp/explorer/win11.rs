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

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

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

    /// Renders the main Win11 File Explorer window (`main_tree`) to an RGBA32 framebuffer
    /// using Windows 11 Mica light surface background (`#F3F3F3`).
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        self.main_tree
            .render_rgba32(width, height, [0xF3, 0xF3, 0xF3, 0xFF])
    }

    /// Renders the currently open modal or property sheet dialog to RGBA32.
    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        self.active_dialog
            .as_ref()
            .map(|d| d.render_rgba32(width, height, [0xF3, 0xF3, 0xF3, 0xFF]))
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
        assert_eq!(&fb[0..4], &[0xF3, 0xF3, 0xF3, 0xFF]);

        // Run dialog renders and dispatches LaunchRunCommand on OK.
        assert!(exp.wm_command(IDM_SHELL_RUN));
        exp.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_RUN_EDIT, "notepad.exe");
        let dlg_fb = exp.render_active_dialog_rgba32(420, 200).expect("renders");
        assert_eq!(dlg_fb.len(), 420 * 200 * 4);
        assert!(exp.wm_command(IDOK));
        assert!(exp
            .pending_actions
            .contains(&Win11ExplorerAction::LaunchRunCommand(
                "notepad.exe".to_string()
            )));
    }
}
