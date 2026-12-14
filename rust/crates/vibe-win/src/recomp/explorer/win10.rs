//! Reassembled Windows 10 File Explorer (`explorer.exe`, Fluent Ribbon UI, 10.0.19041 / 19045).
//!
//! Embeds authentic Windows 10 File Explorer `RecompDialogSpec` templates (Segoe UI 9pt DLUs,
//! Win32 control IDs, styles, classes, and text), `RecompMenuItem` trees (Fluent Ribbon File
//! backstage, Home/View dropdowns, Shell item/background context menus, and `Shell_TrayWnd`
//! taskbar context menu), and `RecompAccel` entries, together with a live `Win10ExplorerRecomp`
//! state machine driving `RecompDialogTree::from_spec`, `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`,
//! and `render_rgba32`.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "explorer.exe";
pub const PE_EDITION_TAG: &str = "Windows 10 (10.0.19041 Ribbon)";

// Win32 window and control style constants.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_DLGFRAME: u32 = 0x0040_0000;
const WS_CAPTION: u32 = WS_BORDER | WS_DLGFRAME;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

const DS_SETFONT: u32 = 0x0000_0040;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_FIXEDSYS: u32 = 0x0000_0008;
const DS_SHELLFONT: u32 = DS_SETFONT | DS_FIXEDSYS;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;

const SS_LEFT: u32 = 0x0000_0000;
const SS_ICON: u32 = 0x0000_0003;
const SS_ETCHEDHORZ: u32 = 0x0000_0010;
const SS_NOPREFIX: u32 = 0x0000_0080;

const ES_LEFT: u32 = 0x0000_0000;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;

const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

const TVS_HASBUTTONS: u32 = 0x0000_0001;
const TVS_HASLINES: u32 = 0x0000_0002;
const TVS_LINESATROOT: u32 = 0x0000_0004;
const TVS_SHOWSELALWAYS: u32 = 0x0000_0020;
const TVS_CHECKBOXES: u32 = 0x0000_0100;

const LVS_REPORT: u32 = 0x0000_0001;
const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

const TCS_TABS: u32 = 0x0000_0000;

// Menu item flags (MF_*).
const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

// Accelerator flags (FVIRTKEY / FSHIFT / FCONTROL / FALT).
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Standard Win32 notification codes (WM_NOTIFY).
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD; // (u32::MAX - 2)
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // LVN_FIRST - 1
pub const TVN_SELCHANGED: u32 = 0xFFFF_FE6E; // TVN_FIRST - 2
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // TCN_FIRST - 1
pub const PSN_APPLY: u32 = 0xFFFF_FF36; // PSN_FIRST - 2

// Dialog resource IDs.
pub const IDD_EXPLORER_RIBBON_FRAME: u32 = 100;
pub const IDD_FOLDER_OPTIONS_GENERAL: u32 = 29952;
pub const IDD_FOLDER_OPTIONS_VIEW: u32 = 29953;
pub const IDD_FOLDER_OPTIONS_SEARCH: u32 = 29954;
pub const IDD_ITEM_PROPERTIES_GENERAL: u32 = 1040;
pub const IDD_FILE_NAME_WARNING: u32 = 20;

// Main CabinetWClass / Fluent Ribbon frame control IDs (Dialog 100).
pub const IDC_QAT_BAR: u32 = 40001;
pub const IDC_RIBBON_TABSTRIP: u32 = 40002;
pub const IDC_RIBBON_WORKPANE: u32 = 40003;
pub const IDC_NAV_BACK: u32 = 40010;
pub const IDC_NAV_FORWARD: u32 = 40011;
pub const IDC_NAV_UP: u32 = 40012;
pub const IDC_ADDRESS_BAR: u32 = 40013;
pub const IDC_SEARCH_BOX: u32 = 40014;
pub const IDC_NAV_TREE: u32 = 40020;
pub const IDC_SHELL_LISTVIEW: u32 = 40021;
pub const IDC_DETAILS_PREVIEW_PANE: u32 = 40022;
pub const IDC_STATUS_BAR: u32 = 40030;

// Folder Options - General (Dialog 29952) control IDs.
pub const IDC_FO_LAUNCH_LABEL: u32 = 30100;
pub const IDC_FO_LAUNCH_COMBO: u32 = 30101;
pub const IDC_FO_BROWSE_GROUP: u32 = 30102;
pub const IDC_FO_SAME_WINDOW: u32 = 30103;
pub const IDC_FO_OWN_WINDOW: u32 = 30104;
pub const IDC_FO_CLICK_GROUP: u32 = 30105;
pub const IDC_FO_SINGLE_CLICK: u32 = 30106;
pub const IDC_FO_UNDERLINE_BROWSER: u32 = 30107;
pub const IDC_FO_UNDERLINE_HOVER: u32 = 30108;
pub const IDC_FO_DOUBLE_CLICK: u32 = 30109;
pub const IDC_FO_PRIVACY_GROUP: u32 = 30110;
pub const IDC_FO_SHOW_RECENT: u32 = 30111;
pub const IDC_FO_SHOW_FREQUENT: u32 = 30112;
pub const IDC_FO_CLEAR_HISTORY: u32 = 30113;
pub const IDC_FO_RESTORE_DEFAULTS: u32 = 30114;

// Folder Options - View (Dialog 29953) control IDs.
pub const IDC_FOV_GROUP: u32 = 30120;
pub const IDC_FOV_DESC: u32 = 30121;
pub const IDC_FOV_APPLY_ALL: u32 = 30122;
pub const IDC_FOV_RESET_ALL: u32 = 30123;
pub const IDC_FOV_ADV_LABEL: u32 = 30124;
pub const IDC_FOV_ADV_TREE: u32 = 30125;
pub const IDC_FOV_RESTORE_DEFAULTS: u32 = 30126;

// Folder Options - Search (Dialog 29954) control IDs.
pub const IDC_FOS_HOW_GROUP: u32 = 30130;
pub const IDC_FOS_NO_INDEX_SYS: u32 = 30131;
pub const IDC_FOS_NONINDEX_GROUP: u32 = 30132;
pub const IDC_FOS_INCLUDE_SYS: u32 = 30133;
pub const IDC_FOS_INCLUDE_ZIP: u32 = 30134;
pub const IDC_FOS_SEARCH_CONTENTS: u32 = 30135;
pub const IDC_FOS_RESTORE_DEFAULTS: u32 = 30136;

// Item Properties - General (Dialog 1040) control IDs.
pub const IDC_PROP_ICON: u32 = 13057;
pub const IDC_PROP_NAME: u32 = 13156;
pub const IDC_PROP_DIV1: u32 = 13058;
pub const IDC_PROP_TYPE_LABEL: u32 = 13059;
pub const IDC_PROP_TYPE_VAL: u32 = 13060;
pub const IDC_PROP_LOC_LABEL: u32 = 13061;
pub const IDC_PROP_LOC_VAL: u32 = 13062;
pub const IDC_PROP_SIZE_LABEL: u32 = 13063;
pub const IDC_PROP_SIZE_VAL: u32 = 13064;
pub const IDC_PROP_DISK_LABEL: u32 = 13065;
pub const IDC_PROP_DISK_VAL: u32 = 13066;
pub const IDC_PROP_CREATED_LABEL: u32 = 13067;
pub const IDC_PROP_CREATED_VAL: u32 = 13068;
pub const IDC_PROP_ATTR_READONLY: u32 = 13075;
pub const IDC_PROP_ATTR_HIDDEN: u32 = 13076;

// File Name Warning (Dialog 20) control IDs (preserved in Win10 explorer.exe).
pub const IDIGNORE: u32 = 5;
pub const IDC_RENAME: u32 = 1006;
pub const IDC_WARNING_TEXT: u32 = 1007;
pub const IDC_SKIP_FILENAME_CHECK: u32 = 4610;

// Menu resource IDs.
pub const IDM_RIBBON_FILE_BACKSTAGE: u32 = 300;
pub const IDM_RIBBON_HOME_ORGANIZE: u32 = 301;
pub const IDM_RIBBON_VIEW_LAYOUT: u32 = 302;
pub const IDM_SHELL_CONTEXT_ITEM: u32 = 303;
pub const IDM_SHELL_CONTEXT_BACKGROUND: u32 = 304;
pub const IDM_TASKBAR_CONTEXT: u32 = 205;

// Authentic Windows 10 File Explorer Ribbon and Shell WM_COMMAND identifiers.
pub const CMD_OPEN_NEW_WINDOW: u32 = 41001;
pub const CMD_OPEN_NEW_PROCESS: u32 = 41002;
pub const CMD_OPEN_POWERSHELL: u32 = 41003;
pub const CMD_OPEN_POWERSHELL_ADMIN: u32 = 41004;
pub const CMD_FOLDER_OPTIONS: u32 = 41005;
pub const CMD_HELP: u32 = 41006;
pub const CMD_CLOSE_WINDOW: u32 = 41007;

pub const CMD_PIN_QUICK_ACCESS: u32 = 41010;
pub const CMD_PIN_TO_START: u32 = 41011;
pub const CMD_COPY: u32 = 41012;
pub const CMD_PASTE: u32 = 41013;
pub const CMD_CUT: u32 = 41014;
pub const CMD_COPY_PATH: u32 = 41015;
pub const CMD_PASTE_SHORTCUT: u32 = 41016;
pub const CMD_UNDO: u32 = 41017;
pub const CMD_REDO: u32 = 41018;

pub const CMD_MOVE_TO: u32 = 41020;
pub const CMD_COPY_TO: u32 = 41021;
pub const CMD_DELETE: u32 = 41022;
pub const CMD_DELETE_PERMANENT: u32 = 41023;
pub const CMD_TOGGLE_RECYCLE_CONFIRM: u32 = 41024;
pub const CMD_RENAME: u32 = 41025;
pub const CMD_NEW_FOLDER: u32 = 41026;
pub const CMD_NEW_SHORTCUT: u32 = 41027;
pub const CMD_NEW_TEXT_DOC: u32 = 41028;
pub const CMD_NEW_ZIP_FOLDER: u32 = 41029;
pub const CMD_MAP_NETWORK_DRIVE: u32 = 41030;
pub const CMD_INCLUDE_IN_LIBRARY: u32 = 41031;
pub const CMD_OFFLINE_AVAILABLE: u32 = 41032;

pub const CMD_PROPERTIES: u32 = 41040;
pub const CMD_OPEN: u32 = 41041;
pub const CMD_OPEN_WITH: u32 = 41042;
pub const CMD_EDIT: u32 = 41043;
pub const CMD_FILE_HISTORY: u32 = 41044;
pub const CMD_SELECT_ALL: u32 = 41045;
pub const CMD_SELECT_NONE: u32 = 41046;
pub const CMD_INVERT_SELECTION: u32 = 41047;
pub const CMD_SHARE_ITEM: u32 = 41048;
pub const CMD_ZIP_SELECTION: u32 = 41049;

pub const CMD_TOGGLE_NAV_PANE: u32 = 41050;
pub const CMD_TOGGLE_PREVIEW_PANE: u32 = 41051;
pub const CMD_TOGGLE_DETAILS_PANE: u32 = 41052;

pub const CMD_VIEW_EXTRA_LARGE: u32 = 41060;
pub const CMD_VIEW_LARGE: u32 = 41061;
pub const CMD_VIEW_MEDIUM: u32 = 41062;
pub const CMD_VIEW_SMALL: u32 = 41063;
pub const CMD_VIEW_LIST: u32 = 41064;
pub const CMD_VIEW_DETAILS: u32 = 41065;
pub const CMD_VIEW_TILES: u32 = 41066;
pub const CMD_VIEW_CONTENT: u32 = 41067;

pub const CMD_SORT_NAME: u32 = 41070;
pub const CMD_SORT_DATE: u32 = 41071;
pub const CMD_SORT_TYPE: u32 = 41072;
pub const CMD_SORT_SIZE: u32 = 41073;
pub const CMD_SORT_ASCENDING: u32 = 41074;
pub const CMD_SORT_DESCENDING: u32 = 41075;

pub const CMD_GROUP_NONE: u32 = 41080;
pub const CMD_GROUP_NAME: u32 = 41081;
pub const CMD_GROUP_DATE: u32 = 41082;
pub const CMD_GROUP_TYPE: u32 = 41083;
pub const CMD_GROUP_SIZE: u32 = 41084;

pub const CMD_TOGGLE_CHECKBOXES: u32 = 41090;
pub const CMD_TOGGLE_EXTENSIONS: u32 = 41091;
pub const CMD_TOGGLE_HIDDEN: u32 = 41092;
pub const CMD_HIDE_SELECTED: u32 = 41093;
pub const CMD_TOGGLE_RIBBON_MINIMIZE: u32 = 41094;
pub const CMD_REFRESH: u32 = 41095;

pub const CMD_NAV_BACK: u32 = 41100;
pub const CMD_NAV_FORWARD: u32 = 41101;
pub const CMD_NAV_UP: u32 = 41102;
pub const CMD_FOCUS_ADDRESS: u32 = 41103;
pub const CMD_FOCUS_SEARCH: u32 = 41104;

// Contextual Ribbon commands (Drive Tools, Picture Tools, Recycle Bin Tools).
pub const CMD_DRIVE_OPTIMIZE: u32 = 41120;
pub const CMD_DRIVE_CLEANUP: u32 = 41121;
pub const CMD_DRIVE_FORMAT: u32 = 41122;
pub const CMD_PICTURE_ROTATE_LEFT: u32 = 41125;
pub const CMD_PICTURE_ROTATE_RIGHT: u32 = 41126;
pub const CMD_PICTURE_SET_WALLPAPER: u32 = 41127;
pub const CMD_RECYCLE_EMPTY: u32 = 41130;
pub const CMD_RECYCLE_RESTORE_ALL: u32 = 41131;

// Win10 Shell_TrayWnd taskbar context menu commands (Menu 205).
pub const TRAYCMD_CASCADE: u32 = 403;
pub const TRAYCMD_TILE_STACKED: u32 = 404;
pub const TRAYCMD_TILE_SIDE_BY_SIDE: u32 = 405;
pub const TRAYCMD_SHOW_DESKTOP: u32 = 407;
pub const TRAYCMD_TASKMAN: u32 = 420;
pub const TRAYCMD_LOCK_TASKBAR: u32 = 424;
pub const TRAYCMD_TASKBAR_SETTINGS: u32 = 413;
pub const TRAYCMD_SEARCH_HIDDEN: u32 = 430;
pub const TRAYCMD_SEARCH_ICON: u32 = 431;
pub const TRAYCMD_SEARCH_BOX: u32 = 432;
pub const TRAYCMD_TOGGLE_CORTANA: u32 = 433;
pub const TRAYCMD_TOGGLE_TASKVIEW: u32 = 434;
pub const TRAYCMD_TOGGLE_PEOPLE: u32 = 435;
pub const TRAYCMD_TOOLBARS: u32 = 436;

// Dialog 100: Main Win10 File Explorer Ribbon frame (CabinetWClass).
pub const DLG_EXPLORER_RIBBON_FRAME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_QAT_BAR,
        class_name: "ToolbarWindow32",
        text: "Properties | New folder | Undo | Redo",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 460,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RIBBON_TABSTRIP,
        class_name: "SysTabControl32",
        text: "File | Home | Share | View",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | TCS_TABS,
        ex_style: 0,
        x: 0,
        y: 14,
        cx: 460,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RIBBON_WORKPANE,
        class_name: "STATIC",
        text: "Home: Clipboard | Organize | New | Open | Select",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 0,
        y: 28,
        cx: 460,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_NAV_BACK,
        class_name: "BUTTON",
        text: "<",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 78,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NAV_FORWARD,
        class_name: "BUTTON",
        text: ">",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 22,
        y: 78,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NAV_UP,
        class_name: "BUTTON",
        text: "^",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 40,
        y: 78,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADDRESS_BAR,
        class_name: "EDIT",
        text: "Quick access",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 60,
        y: 78,
        cx: 284,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SEARCH_BOX,
        class_name: "EDIT",
        text: "Search Quick access",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 348,
        y: 78,
        cx: 108,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NAV_TREE,
        class_name: "SysTreeView32",
        text: "Quick access",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_VSCROLL
            | TVS_HASBUTTONS
            | TVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 0,
        y: 96,
        cx: 112,
        cy: 188,
    },
    RecompControlSpec {
        id: IDC_SHELL_LISTVIEW,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_VSCROLL
            | LVS_REPORT
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 114,
        y: 96,
        cx: 346,
        cy: 188,
    },
    RecompControlSpec {
        id: IDC_DETAILS_PREVIEW_PANE,
        class_name: "STATIC",
        text: "Select a file to preview.",
        style: WS_CHILD | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 346,
        y: 96,
        cx: 114,
        cy: 188,
    },
    RecompControlSpec {
        id: IDC_STATUS_BAR,
        class_name: "msctls_statusbar32",
        text: "0 items",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 286,
        cx: 460,
        cy: 14,
    },
];

pub const DLG_EXPLORER_RIBBON_FRAME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EXPLORER_RIBBON_FRAME,
    title: "File Explorer",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 460,
    cy: 300,
    controls: DLG_EXPLORER_RIBBON_FRAME_CONTROLS,
};

// Dialog 29952: Folder Options - General (Win10 shell32.dll).
pub const DLG_FOLDER_OPTIONS_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_FO_LAUNCH_LABEL,
        class_name: "STATIC",
        text: "&Open File Explorer to:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 12,
        cx: 86,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_LAUNCH_COMBO,
        class_name: "COMBOBOX",
        text: "Quick access",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 106,
        y: 10,
        cx: 108,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_FO_BROWSE_GROUP,
        class_name: "BUTTON",
        text: "Browse folders",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 28,
        cx: 213,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_FO_SAME_WINDOW,
        class_name: "BUTTON",
        text: "Open each folder in the sa&me window",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 34,
        y: 40,
        cx: 178,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_OWN_WINDOW,
        class_name: "BUTTON",
        text: "Open each folder in its o&wn window",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 34,
        y: 52,
        cx: 178,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_CLICK_GROUP,
        class_name: "BUTTON",
        text: "Click items as follows",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 70,
        cx: 213,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_FO_SINGLE_CLICK,
        class_name: "BUTTON",
        text: "&Single-click to open an item (point to select)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 34,
        y: 82,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_UNDERLINE_BROWSER,
        class_name: "BUTTON",
        text: "Underline icon titles consistent with my &browser",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 46,
        y: 94,
        cx: 168,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_UNDERLINE_HOVER,
        class_name: "BUTTON",
        text: "Underline icon titles only when I &point at them",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 46,
        y: 106,
        cx: 168,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_DOUBLE_CLICK,
        class_name: "BUTTON",
        text: "&Double-click to open an item (single-click to select)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 34,
        y: 118,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_PRIVACY_GROUP,
        class_name: "BUTTON",
        text: "Privacy",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 138,
        cx: 213,
        cy: 52,
    },
    RecompControlSpec {
        id: IDC_FO_SHOW_RECENT,
        class_name: "BUTTON",
        text: "Show recently used files in Quick access",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 150,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_SHOW_FREQUENT,
        class_name: "BUTTON",
        text: "Show frequently used folders in Quick access",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 162,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FO_CLEAR_HISTORY,
        class_name: "BUTTON",
        text: "&Clear",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 162,
        y: 173,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FO_RESTORE_DEFAULTS,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 148,
        y: 195,
        cx: 72,
        cy: 14,
    },
];

pub const DLG_FOLDER_OPTIONS_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FOLDER_OPTIONS_GENERAL,
    title: "General",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_FOLDER_OPTIONS_GENERAL_CONTROLS,
};

// Dialog 29953: Folder Options - View (Win10 shell32.dll).
pub const DLG_FOLDER_OPTIONS_VIEW_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_FOV_GROUP,
        class_name: "BUTTON",
        text: "Folder views",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 213,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_FOV_DESC,
        class_name: "STATIC",
        text: "You can apply the view (such as Details or Icons) that you are using for this folder to all folders of this type.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 18,
        cx: 196,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_FOV_APPLY_ALL,
        class_name: "BUTTON",
        text: "Apply to &Folders",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 44,
        cx: 94,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FOV_RESET_ALL,
        class_name: "BUTTON",
        text: "&Reset Folders",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 116,
        y: 44,
        cx: 94,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FOV_ADV_LABEL,
        class_name: "STATIC",
        text: "Advanced &settings:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 68,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FOV_ADV_TREE,
        class_name: "SysTreeView32",
        text: "Files and Folders",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_VSCROLL
            | TVS_HASBUTTONS
            | TVS_HASLINES
            | TVS_LINESATROOT
            | TVS_CHECKBOXES,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 80,
        cx: 213,
        cy: 110,
    },
    RecompControlSpec {
        id: IDC_FOV_RESTORE_DEFAULTS,
        class_name: "BUTTON",
        text: "Restore &Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 148,
        y: 195,
        cx: 72,
        cy: 14,
    },
];

pub const DLG_FOLDER_OPTIONS_VIEW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FOLDER_OPTIONS_VIEW,
    title: "View",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_FOLDER_OPTIONS_VIEW_CONTROLS,
};

// Dialog 29954: Folder Options - Search (Win10 shell32.dll).
pub const DLG_FOLDER_OPTIONS_SEARCH_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_FOS_HOW_GROUP,
        class_name: "BUTTON",
        text: "How to search",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 213,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_FOS_NO_INDEX_SYS,
        class_name: "BUTTON",
        text: "Don't use the &index when searching in file folders for system files",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 20,
        cx: 196,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_FOS_NONINDEX_GROUP,
        class_name: "BUTTON",
        text: "When searching non-indexed locations",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 54,
        cx: 213,
        cy: 70,
    },
    RecompControlSpec {
        id: IDC_FOS_INCLUDE_SYS,
        class_name: "BUTTON",
        text: "Include &system directories",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 68,
        cx: 196,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_FOS_INCLUDE_ZIP,
        class_name: "BUTTON",
        text: "Include &compressed files (ZIP, CAB...)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 84,
        cx: 196,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_FOS_SEARCH_CONTENTS,
        class_name: "BUTTON",
        text: "Always search file &names and contents (this might take several minutes)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 100,
        cx: 196,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_FOS_RESTORE_DEFAULTS,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 148,
        y: 195,
        cx: 72,
        cy: 14,
    },
];

pub const DLG_FOLDER_OPTIONS_SEARCH: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FOLDER_OPTIONS_SEARCH,
    title: "Search",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_FOLDER_OPTIONS_SEARCH_CONTROLS,
};

// Dialog 1040: File / Folder Properties - General (Win10 shell32.dll).
pub const DLG_ITEM_PROPERTIES_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROP_ICON,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_PROP_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 48,
        y: 14,
        cx: 168,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROP_DIV1,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ETCHEDHORZ,
        ex_style: 0,
        x: 7,
        y: 36,
        cx: 213,
        cy: 1,
    },
    RecompControlSpec {
        id: IDC_PROP_TYPE_LABEL,
        class_name: "STATIC",
        text: "Type of file:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_TYPE_VAL,
        class_name: "STATIC",
        text: "File folder",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 72,
        y: 44,
        cx: 144,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_LOC_LABEL,
        class_name: "STATIC",
        text: "Location:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 58,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_LOC_VAL,
        class_name: "STATIC",
        text: "C:\\Users\\User",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 72,
        y: 58,
        cx: 144,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_SIZE_LABEL,
        class_name: "STATIC",
        text: "Size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 72,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_SIZE_VAL,
        class_name: "STATIC",
        text: "0 bytes",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 72,
        y: 72,
        cx: 144,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_DISK_LABEL,
        class_name: "STATIC",
        text: "Size on disk:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 86,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_DISK_VAL,
        class_name: "STATIC",
        text: "0 bytes",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 72,
        y: 86,
        cx: 144,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_CREATED_LABEL,
        class_name: "STATIC",
        text: "Created:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 108,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_CREATED_VAL,
        class_name: "STATIC",
        text: "2026-12-14",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 72,
        y: 108,
        cx: 144,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_ATTR_READONLY,
        class_name: "BUTTON",
        text: "&Read-only",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 72,
        y: 132,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_ATTR_HIDDEN,
        class_name: "BUTTON",
        text: "&Hidden",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 140,
        y: 132,
        cx: 60,
        cy: 10,
    },
];

pub const DLG_ITEM_PROPERTIES_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ITEM_PROPERTIES_GENERAL,
    title: "General",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_ITEM_PROPERTIES_GENERAL_CONTROLS,
};

// Dialog 20: File Name Warning (explorer.exe resource ID 20).
pub const DLG_FILE_NAME_WARNING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_WARNING_TEXT,
        class_name: "STATIC",
        text: "There is a file or folder called %s which could cause certain applications to not function correctly. Renaming it to %s would solve this problem. Would you like to rename it now?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_NOPREFIX,
        ex_style: 0,
        x: 36,
        y: 7,
        cx: 224,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_SKIP_FILENAME_CHECK,
        class_name: "BUTTON",
        text: "&Don't perform this check at startup",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 36,
        y: 50,
        cx: 160,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RENAME,
        class_name: "BUTTON",
        text: "&Rename",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 156,
        y: 65,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDIGNORE,
        class_name: "BUTTON",
        text: "&Ignore",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 210,
        y: 65,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FILE_NAME_WARNING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FILE_NAME_WARNING,
    title: "File Name Warning",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 267,
    cy: 86,
    controls: DLG_FILE_NAME_WARNING_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_EXPLORER_RIBBON_FRAME,
    &DLG_FOLDER_OPTIONS_GENERAL,
    &DLG_FOLDER_OPTIONS_VIEW,
    &DLG_FOLDER_OPTIONS_SEARCH,
    &DLG_ITEM_PROPERTIES_GENERAL,
    &DLG_FILE_NAME_WARNING,
];

// Menu 300: Fluent Ribbon File backstage menu (Windows 10).
const FILE_OPEN_NEW_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_OPEN_NEW_WINDOW,
        flags: MF_STRING,
        text: "Open new window\tCtrl+N",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_OPEN_NEW_PROCESS,
        flags: MF_STRING,
        text: "Open new window in new process",
        children: &[],
    },
];

const FILE_POWERSHELL_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_OPEN_POWERSHELL,
        flags: MF_STRING,
        text: "Open Windows PowerShell",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_OPEN_POWERSHELL_ADMIN,
        flags: MF_STRING,
        text: "Open Windows PowerShell as administrator",
        children: &[],
    },
];

pub const MENU_RIBBON_FILE_BACKSTAGE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Open new window",
        children: FILE_OPEN_NEW_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Open Windows PowerShell",
        children: FILE_POWERSHELL_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_FOLDER_OPTIONS,
        flags: MF_STRING,
        text: "Change folder and search options",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_HELP,
        flags: MF_STRING,
        text: "Help\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_CLOSE_WINDOW,
        flags: MF_STRING,
        text: "Close\tCtrl+W",
        children: &[],
    },
];

// Menu 301: Ribbon Home tab dropdowns (Delete / New item / Easy access).
const HOME_DELETE_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_DELETE,
        flags: MF_STRING,
        text: "Recycle\tDel",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_DELETE_PERMANENT,
        flags: MF_STRING,
        text: "Permanently delete\tShift+Del",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_TOGGLE_RECYCLE_CONFIRM,
        flags: MF_STRING,
        text: "Show recycle confirmation",
        children: &[],
    },
];

const HOME_NEW_ITEM_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_NEW_FOLDER,
        flags: MF_STRING,
        text: "Folder",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_NEW_SHORTCUT,
        flags: MF_STRING,
        text: "Shortcut",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_NEW_TEXT_DOC,
        flags: MF_STRING,
        text: "Text Document",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_NEW_ZIP_FOLDER,
        flags: MF_STRING,
        text: "Compressed (zipped) Folder",
        children: &[],
    },
];

const HOME_EASY_ACCESS_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_MAP_NETWORK_DRIVE,
        flags: MF_STRING,
        text: "Map as drive",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_INCLUDE_IN_LIBRARY,
        flags: MF_STRING,
        text: "Include in library",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_OFFLINE_AVAILABLE,
        flags: MF_STRING,
        text: "Always available offline",
        children: &[],
    },
];

pub const MENU_RIBBON_HOME_ORGANIZE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_MOVE_TO,
        flags: MF_STRING,
        text: "Move to",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_COPY_TO,
        flags: MF_STRING,
        text: "Copy to",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Delete",
        children: HOME_DELETE_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "New item",
        children: HOME_NEW_ITEM_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Easy access",
        children: HOME_EASY_ACCESS_SUBMENU,
    },
];

// Menu 302: Ribbon View tab Layout / Sort / Group / Panes.
const VIEW_LAYOUT_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_VIEW_EXTRA_LARGE,
        flags: MF_STRING,
        text: "Extra large icons",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_VIEW_LARGE,
        flags: MF_STRING,
        text: "Large icons",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_VIEW_MEDIUM,
        flags: MF_STRING,
        text: "Medium icons",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_VIEW_SMALL,
        flags: MF_STRING,
        text: "Small icons",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_VIEW_LIST,
        flags: MF_STRING,
        text: "List",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_VIEW_DETAILS,
        flags: MF_STRING,
        text: "Details",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_VIEW_TILES,
        flags: MF_STRING,
        text: "Tiles",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_VIEW_CONTENT,
        flags: MF_STRING,
        text: "Content",
        children: &[],
    },
];

const VIEW_SORT_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_SORT_NAME,
        flags: MF_STRING,
        text: "Name",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_SORT_DATE,
        flags: MF_STRING,
        text: "Date modified",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_SORT_TYPE,
        flags: MF_STRING,
        text: "Type",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_SORT_SIZE,
        flags: MF_STRING,
        text: "Size",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_SORT_ASCENDING,
        flags: MF_STRING,
        text: "Ascending",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_SORT_DESCENDING,
        flags: MF_STRING,
        text: "Descending",
        children: &[],
    },
];

const VIEW_GROUP_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_GROUP_NONE,
        flags: MF_STRING,
        text: "(None)",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_GROUP_NAME,
        flags: MF_STRING,
        text: "Name",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_GROUP_DATE,
        flags: MF_STRING,
        text: "Date modified",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_GROUP_TYPE,
        flags: MF_STRING,
        text: "Type",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_GROUP_SIZE,
        flags: MF_STRING,
        text: "Size",
        children: &[],
    },
];

pub const MENU_RIBBON_VIEW_LAYOUT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_TOGGLE_NAV_PANE,
        flags: MF_STRING,
        text: "Navigation pane",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_TOGGLE_PREVIEW_PANE,
        flags: MF_STRING,
        text: "Preview pane\tAlt+P",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_TOGGLE_DETAILS_PANE,
        flags: MF_STRING,
        text: "Details pane\tAlt+Shift+P",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Layout",
        children: VIEW_LAYOUT_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Sort by",
        children: VIEW_SORT_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Group by",
        children: VIEW_GROUP_SUBMENU,
    },
];

// Menu 303: Shell item context menu (Windows 10).
pub const MENU_SHELL_CONTEXT_ITEM: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: CMD_OPEN,
        flags: MF_STRING,
        text: "&Open",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_OPEN_NEW_WINDOW,
        flags: MF_STRING,
        text: "Open in new &window",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_PIN_QUICK_ACCESS,
        flags: MF_STRING,
        text: "Pin to Quick access",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_PIN_TO_START,
        flags: MF_STRING,
        text: "Pin to Start",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_SHARE_ITEM,
        flags: MF_STRING,
        text: "Share",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_OPEN_WITH,
        flags: MF_STRING,
        text: "Open &with...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_CUT,
        flags: MF_STRING,
        text: "Cu&t",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_COPY,
        flags: MF_STRING,
        text: "&Copy",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_DELETE,
        flags: MF_STRING,
        text: "&Delete",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_RENAME,
        flags: MF_STRING,
        text: "Rena&me",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

// Menu 304: Folder background context menu (Windows 10).
pub const MENU_SHELL_CONTEXT_BACKGROUND: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: VIEW_LAYOUT_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "S&ort by",
        children: VIEW_SORT_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Group by",
        children: VIEW_GROUP_SUBMENU,
    },
    RecompMenuItem {
        id: CMD_REFRESH,
        flags: MF_STRING,
        text: "R&efresh",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_PASTE,
        flags: MF_STRING,
        text: "&Paste",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_PASTE_SHORTCUT,
        flags: MF_STRING,
        text: "Paste &shortcut",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_UNDO,
        flags: MF_STRING,
        text: "&Undo",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&New",
        children: HOME_NEW_ITEM_SUBMENU,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: CMD_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

// Menu 205: Shell_TrayWnd taskbar context menu (Windows 10).
const TASKBAR_SEARCH_SUBMENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: TRAYCMD_SEARCH_HIDDEN,
        flags: MF_STRING,
        text: "Hidden",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_SEARCH_ICON,
        flags: MF_STRING,
        text: "Show search icon",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_SEARCH_BOX,
        flags: MF_STRING,
        text: "Show search box",
        children: &[],
    },
];

pub const MENU_TASKBAR_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: TRAYCMD_TOOLBARS,
        flags: MF_STRING,
        text: "Toolbars",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Search",
        children: TASKBAR_SEARCH_SUBMENU,
    },
    RecompMenuItem {
        id: TRAYCMD_TOGGLE_CORTANA,
        flags: MF_STRING,
        text: "Show Cortana button",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TOGGLE_TASKVIEW,
        flags: MF_STRING,
        text: "Show Task View button",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TOGGLE_PEOPLE,
        flags: MF_STRING,
        text: "Show People on the taskbar",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_CASCADE,
        flags: MF_STRING,
        text: "Cascade windows",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TILE_STACKED,
        flags: MF_STRING,
        text: "Show windows stacked",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TILE_SIDE_BY_SIDE,
        flags: MF_STRING,
        text: "Show windows side by side",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_SHOW_DESKTOP,
        flags: MF_STRING,
        text: "Show the desktop",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TASKMAN,
        flags: MF_STRING,
        text: "Task Manager",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_LOCK_TASKBAR,
        flags: MF_STRING,
        text: "Lock the taskbar",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TASKBAR_SETTINGS,
        flags: MF_STRING,
        text: "Taskbar settings",
        children: &[],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDM_RIBBON_FILE_BACKSTAGE, MENU_RIBBON_FILE_BACKSTAGE),
    (IDM_RIBBON_HOME_ORGANIZE, MENU_RIBBON_HOME_ORGANIZE),
    (IDM_RIBBON_VIEW_LAYOUT, MENU_RIBBON_VIEW_LAYOUT),
    (IDM_SHELL_CONTEXT_ITEM, MENU_SHELL_CONTEXT_ITEM),
    (IDM_SHELL_CONTEXT_BACKGROUND, MENU_SHELL_CONTEXT_BACKGROUND),
    (IDM_TASKBAR_CONTEXT, MENU_TASKBAR_CONTEXT),
];

// Authentic Windows 10 File Explorer accelerator table.
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x004E, cmd: CMD_OPEN_NEW_WINDOW as u16 }, // Ctrl+N
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0057, cmd: CMD_CLOSE_WINDOW as u16 }, // Ctrl+W
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x004E, cmd: CMD_NEW_FOLDER as u16 }, // Ctrl+Shift+N
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0043, cmd: CMD_COPY as u16 }, // Ctrl+C
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0058, cmd: CMD_CUT as u16 }, // Ctrl+X
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0056, cmd: CMD_PASTE as u16 }, // Ctrl+V
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x005A, cmd: CMD_UNDO as u16 }, // Ctrl+Z
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0059, cmd: CMD_REDO as u16 }, // Ctrl+Y
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0041, cmd: CMD_SELECT_ALL as u16 }, // Ctrl+A
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0044, cmd: CMD_DELETE as u16 }, // Ctrl+D
    RecompAccel { virt: FVIRTKEY, key: 0x002E, cmd: CMD_DELETE as u16 }, // Delete
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: 0x002E, cmd: CMD_DELETE_PERMANENT as u16 }, // Shift+Delete
    RecompAccel { virt: FVIRTKEY, key: 0x0071, cmd: CMD_RENAME as u16 }, // F2
    RecompAccel { virt: FVIRTKEY, key: 0x0074, cmd: CMD_REFRESH as u16 }, // F5
    RecompAccel { virt: FVIRTKEY, key: 0x0070, cmd: CMD_HELP as u16 }, // F1
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x000D, cmd: CMD_PROPERTIES as u16 }, // Alt+Enter
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x0025, cmd: CMD_NAV_BACK as u16 }, // Alt+Left
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x0027, cmd: CMD_NAV_FORWARD as u16 }, // Alt+Right
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x0026, cmd: CMD_NAV_UP as u16 }, // Alt+Up
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x004C, cmd: CMD_FOCUS_ADDRESS as u16 }, // Ctrl+L
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x0044, cmd: CMD_FOCUS_ADDRESS as u16 }, // Alt+D
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0046, cmd: CMD_FOCUS_SEARCH as u16 }, // Ctrl+F
    RecompAccel { virt: FVIRTKEY, key: 0x0072, cmd: CMD_FOCUS_SEARCH as u16 }, // F3
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x0070, cmd: CMD_TOGGLE_RIBBON_MINIMIZE as u16 }, // Ctrl+F1
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x0050, cmd: CMD_TOGGLE_PREVIEW_PANE as u16 }, // Alt+P
    RecompAccel { virt: FVIRTKEY | FALT | FSHIFT, key: 0x0050, cmd: CMD_TOGGLE_DETAILS_PANE as u16 }, // Alt+Shift+P
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x0031, cmd: CMD_VIEW_EXTRA_LARGE as u16 }, // Ctrl+Shift+1
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x0032, cmd: CMD_VIEW_LARGE as u16 }, // Ctrl+Shift+2
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x0033, cmd: CMD_VIEW_MEDIUM as u16 }, // Ctrl+Shift+3
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x0034, cmd: CMD_VIEW_SMALL as u16 }, // Ctrl+Shift+4
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x0035, cmd: CMD_VIEW_LIST as u16 }, // Ctrl+Shift+5
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x0036, cmd: CMD_VIEW_DETAILS as u16 }, // Ctrl+Shift+6
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x0037, cmd: CMD_VIEW_TILES as u16 }, // Ctrl+Shift+7
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: 0x0038, cmd: CMD_VIEW_CONTENT as u16 }, // Ctrl+Shift+8
];

pub const STRING_TABLE: &[(u32, &str)] = &[
    (509, "File Explorer"),
    (510, "Quick access"),
    (511, "This PC"),
    (512, "Network"),
    (513, "Recycle Bin"),
    (520, "Home"),
    (521, "Share"),
    (522, "View"),
    (523, "Drive Tools"),
    (524, "Picture Tools"),
    (525, "Recycle Bin Tools"),
    (530, "Folder Options"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, s)| *s)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RibbonTabId {
    File,
    Home,
    Share,
    View,
    DriveTools,
    PictureTools,
    RecycleBinTools,
}

impl RibbonTabId {
    pub const fn workpane_summary(self) -> &'static str {
        match self {
            Self::File => "File: Open new window | Open Windows PowerShell | Options | Help | Close",
            Self::Home => "Home: Clipboard | Organize | New | Open | Select",
            Self::Share => "Share: Send | Share with",
            Self::View => "View: Panes | Layout | Current view | Show/hide | Options",
            Self::DriveTools => "Drive Tools (Manage): BitLocker | Optimize | Cleanup | Format",
            Self::PictureTools => "Picture Tools (Manage): Rotate left | Rotate right | Slide show | Set as background",
            Self::RecycleBinTools => "Recycle Bin Tools (Manage): Empty Recycle Bin | Properties | Restore all items",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExplorerViewMode {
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
pub enum SortField {
    Name,
    DateModified,
    Type,
    Size,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskbarSearchMode {
    Hidden,
    Icon,
    SearchBox,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorerItem {
    pub name: String,
    pub is_folder: bool,
    pub size_bytes: u64,
    pub item_type: String,
    pub read_only: bool,
    pub hidden: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FolderOptionsState {
    pub open_to_this_pc: bool,
    pub open_in_same_window: bool,
    pub single_click_to_open: bool,
    pub underline_like_browser: bool,
    pub show_recent_in_quick_access: bool,
    pub show_frequent_in_quick_access: bool,
    pub search_no_index_system: bool,
    pub search_include_system_dirs: bool,
    pub search_include_compressed: bool,
    pub search_always_contents: bool,
}

impl Default for FolderOptionsState {
    fn default() -> Self {
        Self {
            open_to_this_pc: false,
            open_in_same_window: true,
            single_click_to_open: false,
            underline_like_browser: true,
            show_recent_in_quick_access: true,
            show_frequent_in_quick_access: true,
            search_no_index_system: false,
            search_include_system_dirs: false,
            search_include_compressed: false,
            search_always_contents: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Win10ExplorerEvent {
    OpenNewWindow { new_process: bool },
    OpenPowerShell { admin: bool },
    CloseWindow,
    HelpRequested,
    Navigate(String),
    Refresh,
    CopyPath(String),
    ClipboardUpdated { count: usize, is_cut: bool },
    CreatedItem(String),
    DeletedItems { count: usize, permanent: bool },
    PinnedToQuickAccess(String),
    PinnedToStart(String),
    ShareItem(String),
    OpenItem(String),
    FocusAddressBar,
    FocusSearchBox,
    ClearQuickAccessHistory,
    ApplyViewToAllFolders,
    ResetAllFolders,
    RenameConflictFile { from: String, to: String },
    LaunchTaskManager,
    OpenTaskbarSettings,
    ArrangeWindows(u32),
    ContextualCommand(u32),
}

/// Live Windows 10 File Explorer (`explorer.exe` Ribbon) state machine.
pub struct Win10ExplorerRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub next_dialog_hwnd: u32,
    pub active_tab: RibbonTabId,
    pub ribbon_minimized: bool,
    pub backstage_open: bool,
    pub view_mode: ExplorerViewMode,
    pub sort_field: SortField,
    pub sort_ascending: bool,
    pub group_by: Option<SortField>,
    pub nav_pane_visible: bool,
    pub preview_pane_visible: bool,
    pub details_pane_visible: bool,
    pub item_check_boxes: bool,
    pub file_name_extensions: bool,
    pub hidden_items: bool,
    pub recycle_confirmation: bool,
    pub current_path: String,
    pub back_history: Vec<String>,
    pub forward_history: Vec<String>,
    pub nav_roots: Vec<String>,
    pub items: Vec<ExplorerItem>,
    pub selected_indices: Vec<usize>,
    pub clipboard: Vec<String>,
    pub clipboard_is_cut: bool,
    pub quick_access_pins: Vec<String>,
    pub recent_files: Vec<String>,
    pub frequent_folders: Vec<String>,
    pub folder_options: FolderOptionsState,
    pub taskbar_locked: bool,
    pub taskbar_search_mode: TaskbarSearchMode,
    pub show_cortana_button: bool,
    pub show_task_view_button: bool,
    pub show_people_button: bool,
    pub skip_filename_check: bool,
    pub warning_paths: Option<(String, String)>,
    pub last_dialog_result: Option<u32>,
    pub events: Vec<Win10ExplorerEvent>,
}

impl Default for Win10ExplorerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win10ExplorerRecomp {
    /// Instantiates `CabinetWClass` (`IDD_EXPLORER_RIBBON_FRAME`) in exact `DLGTEMPLATE` HWND order.
    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_EXPLORER_RIBBON_FRAME,
            0x0001_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        let default_items = vec![
            ExplorerItem {
                name: "Desktop".to_string(),
                is_folder: true,
                size_bytes: 0,
                item_type: "File folder".to_string(),
                read_only: false,
                hidden: false,
            },
            ExplorerItem {
                name: "Documents".to_string(),
                is_folder: true,
                size_bytes: 0,
                item_type: "File folder".to_string(),
                read_only: false,
                hidden: false,
            },
            ExplorerItem {
                name: "Downloads".to_string(),
                is_folder: true,
                size_bytes: 0,
                item_type: "File folder".to_string(),
                read_only: false,
                hidden: false,
            },
            ExplorerItem {
                name: "Pictures".to_string(),
                is_folder: true,
                size_bytes: 0,
                item_type: "File folder".to_string(),
                read_only: false,
                hidden: false,
            },
            ExplorerItem {
                name: "notes.txt".to_string(),
                is_folder: false,
                size_bytes: 2048,
                item_type: "Text Document".to_string(),
                read_only: false,
                hidden: false,
            },
        ];
        let mut exp = Self {
            main_window,
            active_dialog: None,
            next_dialog_hwnd: 0x0002_0000,
            active_tab: RibbonTabId::Home,
            ribbon_minimized: false,
            backstage_open: false,
            view_mode: ExplorerViewMode::Details,
            sort_field: SortField::Name,
            sort_ascending: true,
            group_by: None,
            nav_pane_visible: true,
            preview_pane_visible: false,
            details_pane_visible: false,
            item_check_boxes: false,
            file_name_extensions: false,
            hidden_items: false,
            recycle_confirmation: false,
            current_path: "Quick access".to_string(),
            back_history: Vec::new(),
            forward_history: Vec::new(),
            nav_roots: vec![
                "Quick access".to_string(),
                "Desktop".to_string(),
                "Downloads".to_string(),
                "Documents".to_string(),
                "Pictures".to_string(),
                "This PC".to_string(),
                "Network".to_string(),
            ],
            items: default_items,
            selected_indices: Vec::new(),
            clipboard: Vec::new(),
            clipboard_is_cut: false,
            quick_access_pins: vec![
                "Desktop".to_string(),
                "Downloads".to_string(),
                "Documents".to_string(),
                "Pictures".to_string(),
            ],
            recent_files: vec!["notes.txt".to_string()],
            frequent_folders: vec!["Documents".to_string(), "Downloads".to_string()],
            folder_options: FolderOptionsState::default(),
            taskbar_locked: true,
            taskbar_search_mode: TaskbarSearchMode::SearchBox,
            show_cortana_button: true,
            show_task_view_button: true,
            show_people_button: false,
            skip_filename_check: false,
            warning_paths: None,
            last_dialog_result: None,
            events: Vec::new(),
        };
        exp.sync_main_window_chrome();
        let w = exp.main_window.client_size.w;
        let h = exp.main_window.client_size.h;
        exp.wm_size(w, h);
        exp
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    /// Instantiates any embedded Windows 10 Explorer dialog in exact `DLGTEMPLATE` HWND order
    /// and executes its `WM_INITDIALOG` binding.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::SEGOE_UI_9);

        match res_id {
            IDD_FOLDER_OPTIONS_GENERAL => {
                tree.set_dlg_item_text(
                    IDC_FO_LAUNCH_COMBO,
                    if self.folder_options.open_to_this_pc {
                        "This PC"
                    } else {
                        "Quick access"
                    },
                );
                set_checked(&mut tree, IDC_FO_SAME_WINDOW, self.folder_options.open_in_same_window);
                set_checked(&mut tree, IDC_FO_OWN_WINDOW, !self.folder_options.open_in_same_window);
                set_checked(&mut tree, IDC_FO_SINGLE_CLICK, self.folder_options.single_click_to_open);
                set_checked(&mut tree, IDC_FO_DOUBLE_CLICK, !self.folder_options.single_click_to_open);
                set_checked(
                    &mut tree,
                    IDC_FO_UNDERLINE_BROWSER,
                    self.folder_options.underline_like_browser,
                );
                set_checked(
                    &mut tree,
                    IDC_FO_UNDERLINE_HOVER,
                    !self.folder_options.underline_like_browser,
                );
                set_enabled(&mut tree, IDC_FO_UNDERLINE_BROWSER, self.folder_options.single_click_to_open);
                set_enabled(&mut tree, IDC_FO_UNDERLINE_HOVER, self.folder_options.single_click_to_open);
                set_checked(
                    &mut tree,
                    IDC_FO_SHOW_RECENT,
                    self.folder_options.show_recent_in_quick_access,
                );
                set_checked(
                    &mut tree,
                    IDC_FO_SHOW_FREQUENT,
                    self.folder_options.show_frequent_in_quick_access,
                );
            }
            IDD_FOLDER_OPTIONS_SEARCH => {
                set_checked(&mut tree, IDC_FOS_NO_INDEX_SYS, self.folder_options.search_no_index_system);
                set_checked(&mut tree, IDC_FOS_INCLUDE_SYS, self.folder_options.search_include_system_dirs);
                set_checked(&mut tree, IDC_FOS_INCLUDE_ZIP, self.folder_options.search_include_compressed);
                set_checked(
                    &mut tree,
                    IDC_FOS_SEARCH_CONTENTS,
                    self.folder_options.search_always_contents,
                );
            }
            IDD_ITEM_PROPERTIES_GENERAL => {
                if let Some(item) = self.primary_selected_item().cloned() {
                    tree.title = format!("{} Properties", item.name);
                    tree.set_dlg_item_text(IDC_PROP_NAME, item.name);
                    tree.set_dlg_item_text(IDC_PROP_TYPE_VAL, item.item_type);
                    tree.set_dlg_item_text(IDC_PROP_LOC_VAL, self.current_path.clone());
                    let size_str = format!("{} bytes", item.size_bytes);
                    tree.set_dlg_item_text(IDC_PROP_SIZE_VAL, size_str.clone());
                    tree.set_dlg_item_text(IDC_PROP_DISK_VAL, size_str);
                    set_checked(&mut tree, IDC_PROP_ATTR_READONLY, item.read_only);
                    set_checked(&mut tree, IDC_PROP_ATTR_HIDDEN, item.hidden);
                }
            }
            IDD_FILE_NAME_WARNING => {
                if let Some((ref existing, ref suggested)) = self.warning_paths {
                    if let Some(fmt) = tree.get_dlg_item_text(IDC_WARNING_TEXT) {
                        let formatted = fmt
                            .replacen("%s", existing, 1)
                            .replacen("%s", suggested, 1);
                        tree.set_dlg_item_text(IDC_WARNING_TEXT, formatted);
                    }
                }
                set_checked(&mut tree, IDC_SKIP_FILENAME_CHECK, self.skip_filename_check);
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn open_filename_warning(
        &mut self,
        existing_path: &str,
        suggested_path: &str,
    ) -> &RecompDialogTree {
        self.warning_paths = Some((existing_path.to_string(), suggested_path.to_string()));
        self.open_dialog(IDD_FILE_NAME_WARNING)
            .expect("IDD_FILE_NAME_WARNING is embedded")
    }

    pub fn navigate_to(&mut self, path: impl Into<String>) {
        let target = path.into();
        if target != self.current_path {
            self.back_history.push(self.current_path.clone());
            self.forward_history.clear();
            self.current_path = target.clone();
            self.selected_indices.clear();
            self.events.push(Win10ExplorerEvent::Navigate(target));
            self.sync_main_window_chrome();
        }
    }

    pub fn select_ribbon_tab(&mut self, tab: RibbonTabId) {
        self.active_tab = tab;
        self.backstage_open = tab == RibbonTabId::File;
        self.sync_main_window_chrome();
    }

    /// Translates a keyboard shortcut against `ACCEL_MAIN` and dispatches `wm_command`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        self.wm_command(entry.cmd as u32);
        Some(entry.cmd)
    }

    /// Dispatches Win10 File Explorer Ribbon, navigation, taskbar, and active dialog `WM_COMMAND`.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        if self.dispatch_active_dialog_command(cmd_id) {
            return true;
        }
        match cmd_id {
            IDC_NAV_BACK | CMD_NAV_BACK => {
                if let Some(prev) = self.back_history.pop() {
                    self.forward_history.push(self.current_path.clone());
                    self.current_path = prev.clone();
                    self.selected_indices.clear();
                    self.events.push(Win10ExplorerEvent::Navigate(prev));
                    self.sync_main_window_chrome();
                    true
                } else {
                    false
                }
            }
            IDC_NAV_FORWARD | CMD_NAV_FORWARD => {
                if let Some(next) = self.forward_history.pop() {
                    self.back_history.push(self.current_path.clone());
                    self.current_path = next.clone();
                    self.selected_indices.clear();
                    self.events.push(Win10ExplorerEvent::Navigate(next));
                    self.sync_main_window_chrome();
                    true
                } else {
                    false
                }
            }
            IDC_NAV_UP | CMD_NAV_UP => {
                let parent = parent_path_of(&self.current_path);
                if parent != self.current_path {
                    self.navigate_to(parent);
                    true
                } else {
                    false
                }
            }
            CMD_FOCUS_ADDRESS => {
                self.events.push(Win10ExplorerEvent::FocusAddressBar);
                true
            }
            CMD_FOCUS_SEARCH => {
                self.events.push(Win10ExplorerEvent::FocusSearchBox);
                true
            }
            CMD_OPEN_NEW_WINDOW => {
                self.backstage_open = false;
                self.events
                    .push(Win10ExplorerEvent::OpenNewWindow { new_process: false });
                true
            }
            CMD_OPEN_NEW_PROCESS => {
                self.backstage_open = false;
                self.events
                    .push(Win10ExplorerEvent::OpenNewWindow { new_process: true });
                true
            }
            CMD_OPEN_POWERSHELL => {
                self.backstage_open = false;
                self.events
                    .push(Win10ExplorerEvent::OpenPowerShell { admin: false });
                true
            }
            CMD_OPEN_POWERSHELL_ADMIN => {
                self.backstage_open = false;
                self.events
                    .push(Win10ExplorerEvent::OpenPowerShell { admin: true });
                true
            }
            CMD_FOLDER_OPTIONS => {
                self.backstage_open = false;
                self.open_dialog(IDD_FOLDER_OPTIONS_GENERAL).is_some()
            }
            CMD_HELP => {
                self.events.push(Win10ExplorerEvent::HelpRequested);
                true
            }
            CMD_CLOSE_WINDOW => {
                self.backstage_open = false;
                self.events.push(Win10ExplorerEvent::CloseWindow);
                true
            }
            CMD_PIN_QUICK_ACCESS => {
                if let Some(item) = self.primary_selected_item().cloned() {
                    if !self.quick_access_pins.contains(&item.name) {
                        self.quick_access_pins.push(item.name.clone());
                    }
                    self.events
                        .push(Win10ExplorerEvent::PinnedToQuickAccess(item.name));
                    true
                } else {
                    false
                }
            }
            CMD_PIN_TO_START => {
                if let Some(item) = self.primary_selected_item().cloned() {
                    self.events.push(Win10ExplorerEvent::PinnedToStart(item.name));
                    true
                } else {
                    false
                }
            }
            CMD_COPY | CMD_CUT => {
                let names: Vec<String> = self
                    .selected_indices
                    .iter()
                    .filter_map(|&idx| self.items.get(idx).map(|it| it.name.clone()))
                    .collect();
                if names.is_empty() {
                    return false;
                }
                self.clipboard = names;
                self.clipboard_is_cut = cmd_id == CMD_CUT;
                self.events.push(Win10ExplorerEvent::ClipboardUpdated {
                    count: self.clipboard.len(),
                    is_cut: self.clipboard_is_cut,
                });
                true
            }
            CMD_PASTE | CMD_PASTE_SHORTCUT => {
                if self.clipboard.is_empty() {
                    return false;
                }
                let suffix = if cmd_id == CMD_PASTE_SHORTCUT {
                    " - Shortcut"
                } else {
                    " - Copy"
                };
                let pasted: Vec<String> = self.clipboard.clone();
                for name in pasted {
                    let new_name = format!("{name}{suffix}");
                    self.items.push(ExplorerItem {
                        name: new_name.clone(),
                        is_folder: false,
                        size_bytes: 0,
                        item_type: if cmd_id == CMD_PASTE_SHORTCUT {
                            "Shortcut".to_string()
                        } else {
                            "File".to_string()
                        },
                        read_only: false,
                        hidden: false,
                    });
                    self.events.push(Win10ExplorerEvent::CreatedItem(new_name));
                }
                if self.clipboard_is_cut {
                    self.clipboard.clear();
                    self.clipboard_is_cut = false;
                }
                self.sync_main_window_chrome();
                true
            }
            CMD_COPY_PATH => {
                let target = self
                    .primary_selected_item()
                    .map(|it| format!("{}\\{}", self.current_path, it.name))
                    .unwrap_or_else(|| self.current_path.clone());
                self.events.push(Win10ExplorerEvent::CopyPath(target));
                true
            }
            CMD_UNDO | CMD_REDO => {
                self.events.push(Win10ExplorerEvent::Refresh);
                true
            }
            CMD_DELETE | CMD_DELETE_PERMANENT => {
                if self.selected_indices.is_empty() {
                    return false;
                }
                let mut indices = self.selected_indices.clone();
                indices.sort_unstable();
                indices.dedup();
                let mut removed = 0usize;
                for idx in indices.into_iter().rev() {
                    if idx < self.items.len() {
                        self.items.remove(idx);
                        removed += 1;
                    }
                }
                self.selected_indices.clear();
                self.events.push(Win10ExplorerEvent::DeletedItems {
                    count: removed,
                    permanent: cmd_id == CMD_DELETE_PERMANENT,
                });
                self.sync_main_window_chrome();
                removed > 0
            }
            CMD_TOGGLE_RECYCLE_CONFIRM => {
                self.recycle_confirmation = !self.recycle_confirmation;
                true
            }
            CMD_NEW_FOLDER | CMD_NEW_TEXT_DOC | CMD_NEW_ZIP_FOLDER | CMD_NEW_SHORTCUT => {
                let (base_name, is_folder, item_type) = match cmd_id {
                    CMD_NEW_FOLDER => ("New folder", true, "File folder"),
                    CMD_NEW_TEXT_DOC => ("New Text Document.txt", false, "Text Document"),
                    CMD_NEW_ZIP_FOLDER => ("New Compressed (zipped) Folder.zip", false, "Compressed (zipped) Folder"),
                    _ => ("New Shortcut.lnk", false, "Shortcut"),
                };
                let name = self.next_unique_name(base_name);
                self.items.push(ExplorerItem {
                    name: name.clone(),
                    is_folder,
                    size_bytes: 0,
                    item_type: item_type.to_string(),
                    read_only: false,
                    hidden: false,
                });
                self.selected_indices = vec![self.items.len() - 1];
                self.events.push(Win10ExplorerEvent::CreatedItem(name));
                self.sync_main_window_chrome();
                true
            }
            CMD_PROPERTIES => self.open_dialog(IDD_ITEM_PROPERTIES_GENERAL).is_some(),
            CMD_OPEN => {
                if let Some(item) = self.primary_selected_item().cloned() {
                    if item.is_folder {
                        let next_path = format!("{}\\{}", self.current_path, item.name);
                        self.navigate_to(next_path);
                    } else {
                        self.events.push(Win10ExplorerEvent::OpenItem(item.name));
                    }
                    true
                } else {
                    false
                }
            }
            CMD_SHARE_ITEM => {
                if let Some(item) = self.primary_selected_item().cloned() {
                    self.events.push(Win10ExplorerEvent::ShareItem(item.name));
                    true
                } else {
                    false
                }
            }
            CMD_SELECT_ALL => {
                self.selected_indices = (0..self.items.len()).collect();
                self.sync_main_window_chrome();
                true
            }
            CMD_SELECT_NONE => {
                self.selected_indices.clear();
                self.sync_main_window_chrome();
                true
            }
            CMD_INVERT_SELECTION => {
                let next: Vec<usize> = (0..self.items.len())
                    .filter(|i| !self.selected_indices.contains(i))
                    .collect();
                self.selected_indices = next;
                self.sync_main_window_chrome();
                true
            }
            CMD_TOGGLE_NAV_PANE => {
                self.nav_pane_visible = !self.nav_pane_visible;
                let (w, h) = (self.main_window.client_size.w, self.main_window.client_size.h);
                self.wm_size(w, h);
                true
            }
            CMD_TOGGLE_PREVIEW_PANE => {
                self.preview_pane_visible = !self.preview_pane_visible;
                if self.preview_pane_visible {
                    self.details_pane_visible = false;
                }
                let (w, h) = (self.main_window.client_size.w, self.main_window.client_size.h);
                self.wm_size(w, h);
                self.sync_main_window_chrome();
                true
            }
            CMD_TOGGLE_DETAILS_PANE => {
                self.details_pane_visible = !self.details_pane_visible;
                if self.details_pane_visible {
                    self.preview_pane_visible = false;
                }
                let (w, h) = (self.main_window.client_size.w, self.main_window.client_size.h);
                self.wm_size(w, h);
                self.sync_main_window_chrome();
                true
            }
            CMD_VIEW_EXTRA_LARGE => self.set_view_mode(ExplorerViewMode::ExtraLargeIcons),
            CMD_VIEW_LARGE => self.set_view_mode(ExplorerViewMode::LargeIcons),
            CMD_VIEW_MEDIUM => self.set_view_mode(ExplorerViewMode::MediumIcons),
            CMD_VIEW_SMALL => self.set_view_mode(ExplorerViewMode::SmallIcons),
            CMD_VIEW_LIST => self.set_view_mode(ExplorerViewMode::List),
            CMD_VIEW_DETAILS => self.set_view_mode(ExplorerViewMode::Details),
            CMD_VIEW_TILES => self.set_view_mode(ExplorerViewMode::Tiles),
            CMD_VIEW_CONTENT => self.set_view_mode(ExplorerViewMode::Content),
            CMD_SORT_NAME => self.set_sort_field(SortField::Name),
            CMD_SORT_DATE => self.set_sort_field(SortField::DateModified),
            CMD_SORT_TYPE => self.set_sort_field(SortField::Type),
            CMD_SORT_SIZE => self.set_sort_field(SortField::Size),
            CMD_SORT_ASCENDING => {
                self.sort_ascending = true;
                self.sort_items();
                true
            }
            CMD_SORT_DESCENDING => {
                self.sort_ascending = false;
                self.sort_items();
                true
            }
            CMD_GROUP_NONE => {
                self.group_by = None;
                true
            }
            CMD_GROUP_NAME => {
                self.group_by = Some(SortField::Name);
                true
            }
            CMD_GROUP_DATE => {
                self.group_by = Some(SortField::DateModified);
                true
            }
            CMD_GROUP_TYPE => {
                self.group_by = Some(SortField::Type);
                true
            }
            CMD_GROUP_SIZE => {
                self.group_by = Some(SortField::Size);
                true
            }
            CMD_TOGGLE_CHECKBOXES => {
                self.item_check_boxes = !self.item_check_boxes;
                true
            }
            CMD_TOGGLE_EXTENSIONS => {
                self.file_name_extensions = !self.file_name_extensions;
                true
            }
            CMD_TOGGLE_HIDDEN => {
                self.hidden_items = !self.hidden_items;
                true
            }
            CMD_HIDE_SELECTED => {
                let mut changed = false;
                for &idx in &self.selected_indices {
                    if let Some(it) = self.items.get_mut(idx) {
                        it.hidden = !it.hidden;
                        changed = true;
                    }
                }
                changed
            }
            CMD_TOGGLE_RIBBON_MINIMIZE => {
                self.ribbon_minimized = !self.ribbon_minimized;
                let (w, h) = (self.main_window.client_size.w, self.main_window.client_size.h);
                self.wm_size(w, h);
                true
            }
            CMD_REFRESH => {
                self.events.push(Win10ExplorerEvent::Refresh);
                self.sync_main_window_chrome();
                true
            }
            CMD_DRIVE_OPTIMIZE
            | CMD_DRIVE_CLEANUP
            | CMD_DRIVE_FORMAT
            | CMD_PICTURE_ROTATE_LEFT
            | CMD_PICTURE_ROTATE_RIGHT
            | CMD_PICTURE_SET_WALLPAPER
            | CMD_RECYCLE_EMPTY
            | CMD_RECYCLE_RESTORE_ALL
            | CMD_MOVE_TO
            | CMD_COPY_TO
            | CMD_RENAME
            | CMD_OPEN_WITH
            | CMD_EDIT
            | CMD_FILE_HISTORY
            | CMD_ZIP_SELECTION
            | CMD_MAP_NETWORK_DRIVE
            | CMD_INCLUDE_IN_LIBRARY
            | CMD_OFFLINE_AVAILABLE => {
                self.events.push(Win10ExplorerEvent::ContextualCommand(cmd_id));
                true
            }
            TRAYCMD_LOCK_TASKBAR => {
                self.taskbar_locked = !self.taskbar_locked;
                true
            }
            TRAYCMD_SEARCH_HIDDEN => {
                self.taskbar_search_mode = TaskbarSearchMode::Hidden;
                true
            }
            TRAYCMD_SEARCH_ICON => {
                self.taskbar_search_mode = TaskbarSearchMode::Icon;
                true
            }
            TRAYCMD_SEARCH_BOX => {
                self.taskbar_search_mode = TaskbarSearchMode::SearchBox;
                true
            }
            TRAYCMD_TOGGLE_CORTANA => {
                self.show_cortana_button = !self.show_cortana_button;
                true
            }
            TRAYCMD_TOGGLE_TASKVIEW => {
                self.show_task_view_button = !self.show_task_view_button;
                true
            }
            TRAYCMD_TOGGLE_PEOPLE => {
                self.show_people_button = !self.show_people_button;
                true
            }
            TRAYCMD_CASCADE | TRAYCMD_TILE_STACKED | TRAYCMD_TILE_SIDE_BY_SIDE | TRAYCMD_SHOW_DESKTOP => {
                self.events.push(Win10ExplorerEvent::ArrangeWindows(cmd_id));
                true
            }
            TRAYCMD_TASKMAN => {
                self.events.push(Win10ExplorerEvent::LaunchTaskManager);
                true
            }
            TRAYCMD_TASKBAR_SETTINGS => {
                self.events.push(Win10ExplorerEvent::OpenTaskbarSettings);
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_NOTIFY` for the Ribbon tab strip, Navigation tree, Shell list view,
    /// and Folder Options property sheet pages (`PSN_APPLY`).
    pub fn wm_notify(&mut self, control_id: u32, code: u32, param: usize) -> bool {
        match (control_id, code) {
            (IDC_RIBBON_TABSTRIP, TCN_SELCHANGE) => {
                let tab = match param {
                    0 => RibbonTabId::File,
                    1 => RibbonTabId::Home,
                    2 => RibbonTabId::Share,
                    3 => RibbonTabId::View,
                    4 => RibbonTabId::DriveTools,
                    5 => RibbonTabId::PictureTools,
                    6 => RibbonTabId::RecycleBinTools,
                    _ => return false,
                };
                self.select_ribbon_tab(tab);
                true
            }
            (IDC_NAV_TREE, TVN_SELCHANGED) => {
                if let Some(root) = self.nav_roots.get(param).cloned() {
                    self.navigate_to(root);
                    true
                } else {
                    false
                }
            }
            (IDC_SHELL_LISTVIEW, LVN_ITEMCHANGED) => {
                if param < self.items.len() {
                    self.selected_indices = vec![param];
                    self.sync_main_window_chrome();
                    true
                } else {
                    false
                }
            }
            (IDC_SHELL_LISTVIEW, NM_DBLCLK) => {
                if param < self.items.len() {
                    self.selected_indices = vec![param];
                    self.wm_command(CMD_OPEN)
                } else {
                    false
                }
            }
            (_, PSN_APPLY) => self.apply_active_dialog(),
            _ => false,
        }
    }

    /// Recomputes `CabinetWClass` child HWND rects on `WM_SIZE` (accounting for Ribbon collapse,
    /// Navigation pane toggle, and Preview/Details pane toggle).
    pub fn wm_size(&mut self, width: i32, height: i32) {
        let w = width.max(320);
        let h = height.max(240);
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let qat_h = 24;
        let tab_h = 24;
        let ribbon_h = if self.ribbon_minimized { 0 } else { 92 };
        let addr_y = qat_h + tab_h + ribbon_h;
        let addr_h = 28;
        let status_h = 24;
        let body_y = addr_y + addr_h;
        let body_h = (h - body_y - status_h).max(40);

        let nav_w = if self.nav_pane_visible {
            (w / 4).clamp(140, 240)
        } else {
            0
        };
        let right_pane_visible = self.preview_pane_visible || self.details_pane_visible;
        let right_w = if right_pane_visible {
            (w / 4).clamp(150, 260)
        } else {
            0
        };
        let list_x = if self.nav_pane_visible { nav_w + 2 } else { 0 };
        let list_w = (w - list_x - right_w).max(80);
        let search_w = (w / 4).clamp(140, 220);
        let addr_x = 92;
        let addr_w = (w - addr_x - search_w - 12).max(100);

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_QAT_BAR => c.rect = PxRect { x: 0, y: 0, w, h: qat_h },
                IDC_RIBBON_TABSTRIP => c.rect = PxRect { x: 0, y: qat_h, w, h: tab_h },
                IDC_RIBBON_WORKPANE => {
                    c.visible = !self.ribbon_minimized;
                    c.rect = PxRect {
                        x: 0,
                        y: qat_h + tab_h,
                        w,
                        h: ribbon_h,
                    };
                }
                IDC_NAV_BACK => c.rect = PxRect { x: 6, y: addr_y + 3, w: 24, h: 22 },
                IDC_NAV_FORWARD => c.rect = PxRect { x: 34, y: addr_y + 3, w: 24, h: 22 },
                IDC_NAV_UP => c.rect = PxRect { x: 62, y: addr_y + 3, w: 24, h: 22 },
                IDC_ADDRESS_BAR => {
                    c.rect = PxRect {
                        x: addr_x,
                        y: addr_y + 3,
                        w: addr_w,
                        h: 22,
                    }
                }
                IDC_SEARCH_BOX => {
                    c.rect = PxRect {
                        x: addr_x + addr_w + 6,
                        y: addr_y + 3,
                        w: search_w,
                        h: 22,
                    }
                }
                IDC_NAV_TREE => {
                    c.visible = self.nav_pane_visible;
                    c.rect = PxRect {
                        x: 0,
                        y: body_y,
                        w: nav_w,
                        h: body_h,
                    };
                }
                IDC_SHELL_LISTVIEW => {
                    c.rect = PxRect {
                        x: list_x,
                        y: body_y,
                        w: list_w,
                        h: body_h,
                    };
                }
                IDC_DETAILS_PREVIEW_PANE => {
                    c.visible = right_pane_visible;
                    c.rect = PxRect {
                        x: list_x + list_w,
                        y: body_y,
                        w: right_w,
                        h: body_h,
                    };
                }
                IDC_STATUS_BAR => {
                    c.rect = PxRect {
                        x: 0,
                        y: h - status_h,
                        w,
                        h: status_h,
                    };
                }
                _ => {}
            }
        }
    }

    /// Renders either the active modal dialog or the main Windows 10 File Explorer Ribbon window.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let win10_bg = [0xF5, 0xF6, 0xF7, 0xFF];
        if let Some(dlg) = &self.active_dialog {
            dlg.render_rgba32(width, height, win10_bg)
        } else {
            self.main_window.render_rgba32(width, height, win10_bg)
        }
    }

    fn dispatch_active_dialog_command(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match res_id {
            IDD_FOLDER_OPTIONS_GENERAL => match control_id {
                IDC_FO_SAME_WINDOW => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_FO_SAME_WINDOW, true);
                        set_checked(dlg, IDC_FO_OWN_WINDOW, false);
                    }
                    true
                }
                IDC_FO_OWN_WINDOW => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_FO_SAME_WINDOW, false);
                        set_checked(dlg, IDC_FO_OWN_WINDOW, true);
                    }
                    true
                }
                IDC_FO_SINGLE_CLICK => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_FO_SINGLE_CLICK, true);
                        set_checked(dlg, IDC_FO_DOUBLE_CLICK, false);
                        set_enabled(dlg, IDC_FO_UNDERLINE_BROWSER, true);
                        set_enabled(dlg, IDC_FO_UNDERLINE_HOVER, true);
                    }
                    true
                }
                IDC_FO_DOUBLE_CLICK => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_FO_SINGLE_CLICK, false);
                        set_checked(dlg, IDC_FO_DOUBLE_CLICK, true);
                        set_enabled(dlg, IDC_FO_UNDERLINE_BROWSER, false);
                        set_enabled(dlg, IDC_FO_UNDERLINE_HOVER, false);
                    }
                    true
                }
                IDC_FO_UNDERLINE_BROWSER => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_FO_UNDERLINE_BROWSER, true);
                        set_checked(dlg, IDC_FO_UNDERLINE_HOVER, false);
                    }
                    true
                }
                IDC_FO_UNDERLINE_HOVER => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_FO_UNDERLINE_BROWSER, false);
                        set_checked(dlg, IDC_FO_UNDERLINE_HOVER, true);
                    }
                    true
                }
                IDC_FO_SHOW_RECENT | IDC_FO_SHOW_FREQUENT => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, control_id);
                    }
                    true
                }
                IDC_FO_CLEAR_HISTORY => {
                    self.recent_files.clear();
                    self.frequent_folders.clear();
                    self.events
                        .push(Win10ExplorerEvent::ClearQuickAccessHistory);
                    true
                }
                IDC_FO_RESTORE_DEFAULTS => {
                    self.folder_options = FolderOptionsState::default();
                    self.open_dialog(IDD_FOLDER_OPTIONS_GENERAL);
                    true
                }
                _ => false,
            },
            IDD_FOLDER_OPTIONS_VIEW => match control_id {
                IDC_FOV_APPLY_ALL => {
                    self.events.push(Win10ExplorerEvent::ApplyViewToAllFolders);
                    true
                }
                IDC_FOV_RESET_ALL => {
                    self.view_mode = ExplorerViewMode::Details;
                    self.events.push(Win10ExplorerEvent::ResetAllFolders);
                    true
                }
                IDC_FOV_RESTORE_DEFAULTS => {
                    self.file_name_extensions = false;
                    self.hidden_items = false;
                    self.item_check_boxes = false;
                    true
                }
                _ => false,
            },
            IDD_FOLDER_OPTIONS_SEARCH => match control_id {
                IDC_FOS_NO_INDEX_SYS
                | IDC_FOS_INCLUDE_SYS
                | IDC_FOS_INCLUDE_ZIP
                | IDC_FOS_SEARCH_CONTENTS => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, control_id);
                    }
                    true
                }
                IDC_FOS_RESTORE_DEFAULTS => {
                    self.folder_options.search_no_index_system = false;
                    self.folder_options.search_include_system_dirs = false;
                    self.folder_options.search_include_compressed = false;
                    self.folder_options.search_always_contents = false;
                    self.open_dialog(IDD_FOLDER_OPTIONS_SEARCH);
                    true
                }
                _ => false,
            },
            IDD_ITEM_PROPERTIES_GENERAL => match control_id {
                IDC_PROP_ATTR_READONLY | IDC_PROP_ATTR_HIDDEN => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, control_id);
                    }
                    true
                }
                _ => false,
            },
            IDD_FILE_NAME_WARNING => match control_id {
                IDC_SKIP_FILENAME_CHECK => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, IDC_SKIP_FILENAME_CHECK);
                        self.skip_filename_check = is_checked(dlg, IDC_SKIP_FILENAME_CHECK);
                    }
                    true
                }
                IDC_RENAME => {
                    if let Some((from, to)) = self.warning_paths.clone() {
                        self.events
                            .push(Win10ExplorerEvent::RenameConflictFile { from, to });
                    }
                    self.last_dialog_result = Some(IDC_RENAME);
                    self.active_dialog = None;
                    true
                }
                IDIGNORE => {
                    self.last_dialog_result = Some(IDIGNORE);
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    pub fn apply_active_dialog(&mut self) -> bool {
        let Some(dlg) = self.active_dialog.as_ref() else {
            return false;
        };
        match dlg.dialog_res_id {
            IDD_FOLDER_OPTIONS_GENERAL => {
                self.folder_options.open_in_same_window = is_checked(dlg, IDC_FO_SAME_WINDOW);
                self.folder_options.single_click_to_open = is_checked(dlg, IDC_FO_SINGLE_CLICK);
                self.folder_options.underline_like_browser =
                    is_checked(dlg, IDC_FO_UNDERLINE_BROWSER);
                self.folder_options.show_recent_in_quick_access =
                    is_checked(dlg, IDC_FO_SHOW_RECENT);
                self.folder_options.show_frequent_in_quick_access =
                    is_checked(dlg, IDC_FO_SHOW_FREQUENT);
                true
            }
            IDD_FOLDER_OPTIONS_SEARCH => {
                self.folder_options.search_no_index_system =
                    is_checked(dlg, IDC_FOS_NO_INDEX_SYS);
                self.folder_options.search_include_system_dirs =
                    is_checked(dlg, IDC_FOS_INCLUDE_SYS);
                self.folder_options.search_include_compressed =
                    is_checked(dlg, IDC_FOS_INCLUDE_ZIP);
                self.folder_options.search_always_contents =
                    is_checked(dlg, IDC_FOS_SEARCH_CONTENTS);
                true
            }
            IDD_ITEM_PROPERTIES_GENERAL => {
                let ro = is_checked(dlg, IDC_PROP_ATTR_READONLY);
                let hid = is_checked(dlg, IDC_PROP_ATTR_HIDDEN);
                if let Some(&idx) = self.selected_indices.first() {
                    if let Some(it) = self.items.get_mut(idx) {
                        it.read_only = ro;
                        it.hidden = hid;
                    }
                }
                true
            }
            _ => false,
        }
    }

    fn set_view_mode(&mut self, mode: ExplorerViewMode) -> bool {
        self.view_mode = mode;
        self.sync_main_window_chrome();
        true
    }

    fn set_sort_field(&mut self, field: SortField) -> bool {
        if self.sort_field == field {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_field = field;
            self.sort_ascending = true;
        }
        self.sort_items();
        true
    }

    fn sort_items(&mut self) {
        let asc = self.sort_ascending;
        match self.sort_field {
            SortField::Name => self.items.sort_by(|a, b| {
                let ord = a.name.to_lowercase().cmp(&b.name.to_lowercase());
                if asc { ord } else { ord.reverse() }
            }),
            SortField::Size => self.items.sort_by(|a, b| {
                let ord = a.size_bytes.cmp(&b.size_bytes);
                if asc { ord } else { ord.reverse() }
            }),
            SortField::Type => self.items.sort_by(|a, b| {
                let ord = a.item_type.cmp(&b.item_type);
                if asc { ord } else { ord.reverse() }
            }),
            SortField::DateModified => {
                if !asc {
                    self.items.reverse();
                }
            }
        }
    }

    fn primary_selected_item(&self) -> Option<&ExplorerItem> {
        self.selected_indices
            .first()
            .and_then(|&idx| self.items.get(idx))
    }

    fn next_unique_name(&self, base: &str) -> String {
        if !self.items.iter().any(|it| it.name == base) {
            return base.to_string();
        }
        let mut n = 2u32;
        loop {
            let candidate = format!("{base} ({n})");
            if !self.items.iter().any(|it| it.name == candidate) {
                return candidate;
            }
            n += 1;
        }
    }

    fn sync_main_window_chrome(&mut self) {
        self.main_window.title = format!("{} - File Explorer", self.current_path);
        self.main_window
            .set_dlg_item_text(IDC_RIBBON_WORKPANE, self.active_tab.workpane_summary());
        self.main_window
            .set_dlg_item_text(IDC_ADDRESS_BAR, self.current_path.clone());
        self.main_window.set_dlg_item_text(
            IDC_SEARCH_BOX,
            format!("Search {}", self.current_path),
        );
        let status = if self.selected_indices.is_empty() {
            format!("{} items", self.items.len())
        } else {
            format!(
                "{} items | {} item(s) selected",
                self.items.len(),
                self.selected_indices.len()
            )
        };
        self.main_window.set_dlg_item_text(IDC_STATUS_BAR, status);
        if let Some(it) = self.primary_selected_item() {
            let summary = if self.details_pane_visible {
                format!("{} | {} | {} bytes", it.name, it.item_type, it.size_bytes)
            } else {
                format!("Preview: {}", it.name)
            };
            self.main_window
                .set_dlg_item_text(IDC_DETAILS_PREVIEW_PANE, summary);
        } else {
            self.main_window
                .set_dlg_item_text(IDC_DETAILS_PREVIEW_PANE, "Select a file to preview.");
        }
    }
}

fn parent_path_of(path: &str) -> String {
    if let Some(pos) = path.rfind('\\') {
        if pos > 0 {
            return path[..pos].to_string();
        }
    }
    "Quick access".to_string()
}

fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

fn toggle_checked(tree: &mut RecompDialogTree, control_id: u32) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = !c.checked;
    }
}

fn is_checked(tree: &RecompDialogTree, control_id: u32) -> bool {
    tree.children
        .iter()
        .find(|c| c.control_id == control_id)
        .is_some_and(|c| c.checked)
}

fn set_enabled(tree: &mut RecompDialogTree, control_id: u32, enabled: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.enabled = enabled;
    }
}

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
    fn embedded_rsrc_counts_match_win10_spec() {
        assert_eq!(ALL_DIALOGS.len(), 6);
        assert_eq!(DLG_EXPLORER_RIBBON_FRAME.controls.len(), 12);
        assert_eq!(DLG_FOLDER_OPTIONS_GENERAL.controls.len(), 15);
        assert_eq!(DLG_FOLDER_OPTIONS_VIEW.controls.len(), 7);
        assert_eq!(DLG_FOLDER_OPTIONS_SEARCH.controls.len(), 7);
        assert_eq!(DLG_ITEM_PROPERTIES_GENERAL.controls.len(), 15);
        assert_eq!(DLG_FILE_NAME_WARNING.controls.len(), 5);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 61);

        assert_eq!(ALL_MENUS.len(), 6);
        assert_eq!(count_menu_items(MENU_RIBBON_FILE_BACKSTAGE), 11);
        assert_eq!(count_menu_items(MENU_RIBBON_HOME_ORGANIZE), 16);
        assert_eq!(count_menu_items(MENU_RIBBON_VIEW_LAYOUT), 26);
        assert_eq!(count_menu_items(MENU_SHELL_CONTEXT_ITEM), 15);
        assert_eq!(count_menu_items(MENU_SHELL_CONTEXT_BACKGROUND), 36);
        assert_eq!(count_menu_items(MENU_TASKBAR_CONTEXT), 18);

        assert_eq!(ACCEL_MAIN.len(), 34);
        assert_eq!(load_string(509), Some("File Explorer"));
        assert_eq!(load_string(510), Some("Quick access"));
    }

    #[test]
    fn dlgtemplate_hwnd_order_and_segoe_ui_9_dlu_mapping() {
        let mut exp = Win10ExplorerRecomp::new();
        assert_eq!(
            exp.main_window.children.len(),
            DLG_EXPLORER_RIBBON_FRAME.controls.len()
        );
        for (i, (hwnd, ctrl)) in exp
            .main_window
            .children
            .iter()
            .zip(DLG_EXPLORER_RIBBON_FRAME.controls.iter())
            .enumerate()
        {
            assert_eq!(hwnd.hwnd, exp.main_window.root_hwnd + 1 + i as u32);
            assert_eq!(hwnd.control_id, ctrl.id);
            assert_eq!(hwnd.class_name, ctrl.class_name);
        }

        for spec in ALL_DIALOGS {
            let tree = exp.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
                assert_eq!(hwnd.ex_style, ctrl.ex_style);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::SEGOE_UI_9.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn ribbon_tabs_navigation_clipboard_and_view_dispatch() {
        let mut exp = Win10ExplorerRecomp::new();

        // Switch Ribbon tabs via WM_NOTIFY TCN_SELCHANGE.
        assert!(exp.wm_notify(IDC_RIBBON_TABSTRIP, TCN_SELCHANGE, 3));
        assert_eq!(exp.active_tab, RibbonTabId::View);
        assert!(exp.wm_notify(IDC_RIBBON_TABSTRIP, TCN_SELCHANGE, 0));
        assert_eq!(exp.active_tab, RibbonTabId::File);
        assert!(exp.backstage_open);

        // Open PowerShell from File backstage.
        assert!(exp.wm_command(CMD_OPEN_POWERSHELL_ADMIN));
        assert!(!exp.backstage_open);
        assert!(exp
            .events
            .contains(&Win10ExplorerEvent::OpenPowerShell { admin: true }));

        // Navigate via Navigation tree TVN_SELCHANGED and Back/Forward/Up.
        assert!(exp.wm_notify(IDC_NAV_TREE, TVN_SELCHANGED, 3));
        assert_eq!(exp.current_path, "Documents");
        assert!(exp.wm_command(CMD_NAV_BACK));
        assert_eq!(exp.current_path, "Quick access");
        assert!(exp.wm_command(CMD_NAV_FORWARD));
        assert_eq!(exp.current_path, "Documents");

        // Select item, copy, paste, new folder, delete.
        assert!(exp.wm_notify(IDC_SHELL_LISTVIEW, LVN_ITEMCHANGED, 4));
        assert_eq!(exp.selected_indices, vec![4]);
        assert!(exp.wm_command(CMD_COPY));
        assert_eq!(exp.clipboard, vec!["notes.txt".to_string()]);
        let before_count = exp.items.len();
        assert!(exp.wm_command(CMD_PASTE));
        assert_eq!(exp.items.len(), before_count + 1);
        assert!(exp.wm_command(CMD_NEW_FOLDER));
        assert_eq!(exp.items.len(), before_count + 2);
        assert!(exp.wm_command(CMD_DELETE));
        assert_eq!(exp.items.len(), before_count + 1);

        // Mutually exclusive Preview / Details panes and Ribbon collapse on WM_SIZE.
        assert!(exp.wm_command(CMD_TOGGLE_PREVIEW_PANE));
        assert!(exp.preview_pane_visible);
        assert!(!exp.details_pane_visible);
        assert!(exp.wm_command(CMD_TOGGLE_DETAILS_PANE));
        assert!(!exp.preview_pane_visible);
        assert!(exp.details_pane_visible);

        assert!(exp.wm_command(CMD_TOGGLE_RIBBON_MINIMIZE));
        assert!(exp.ribbon_minimized);
        let workpane = exp
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_RIBBON_WORKPANE)
            .unwrap();
        assert!(!workpane.visible);
        assert_eq!(workpane.rect.h, 0);

        // Accelerators (Ctrl+Shift+6 -> Details, Ctrl+F1 -> Toggle Ribbon).
        assert_eq!(
            exp.translate_accelerator(FVIRTKEY | FCONTROL | FSHIFT, 0x0037),
            Some(CMD_VIEW_TILES as u16)
        );
        assert_eq!(exp.view_mode, ExplorerViewMode::Tiles);
        assert_eq!(
            exp.translate_accelerator(FVIRTKEY | FCONTROL, 0x0070),
            Some(CMD_TOGGLE_RIBBON_MINIMIZE as u16)
        );
        assert!(!exp.ribbon_minimized);
    }

    #[test]
    fn folder_options_properties_filename_warning_and_render() {
        let mut exp = Win10ExplorerRecomp::new();

        // Folder Options General via CMD_FOLDER_OPTIONS + PSN_APPLY.
        assert!(exp.wm_command(CMD_FOLDER_OPTIONS));
        assert_eq!(
            exp.active_dialog().unwrap().dialog_res_id,
            IDD_FOLDER_OPTIONS_GENERAL
        );
        assert!(exp.wm_command(IDC_FO_SINGLE_CLICK));
        assert!(exp.wm_command(IDC_FO_SHOW_RECENT));
        assert!(exp.wm_command(IDC_FO_CLEAR_HISTORY));
        assert!(exp.recent_files.is_empty());
        assert!(exp.wm_notify(0, PSN_APPLY, 0));
        assert!(exp.folder_options.single_click_to_open);
        assert!(!exp.folder_options.show_recent_in_quick_access);

        // File Name Warning (Dialog 20) + render_rgba32.
        exp.open_filename_warning(r"C:\Program", r"C:\Program1");
        let text = exp
            .active_dialog()
            .unwrap()
            .get_dlg_item_text(IDC_WARNING_TEXT)
            .unwrap();
        assert!(text.contains(r"C:\Program"));
        assert!(text.contains(r"C:\Program1"));
        let dlg_rgba = exp.render_rgba32(420, 160);
        assert_eq!(dlg_rgba.len(), 420 * 160 * 4);
        assert!(exp.wm_command(IDC_SKIP_FILENAME_CHECK));
        assert!(exp.skip_filename_check);
        assert!(exp.wm_command(IDC_RENAME));
        assert_eq!(exp.last_dialog_result, Some(IDC_RENAME));
        assert!(exp.active_dialog().is_none());

        // Main window render_rgba32.
        exp.wm_size(960, 640);
        let frame_rgba = exp.render_rgba32(960, 640);
        assert_eq!(frame_rgba.len(), 960 * 640 * 4);
    }
}
