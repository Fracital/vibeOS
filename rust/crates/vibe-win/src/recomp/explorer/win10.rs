//! Reassembled Windows 10 File Explorer (`explorer.exe`, Fluent Ribbon UI, 10.0.19041 / 19045).
//!
//! Embeds authentic Windows 10 File Explorer `RecompDialogSpec` templates (Segoe UI 9pt DLUs,
//! Win32 control IDs, styles, classes, and text), `RecompMenuItem` trees (Fluent Ribbon File
//! backstage, Home/View dropdowns, Shell item/background context menus, and `Shell_TrayWnd`
//! taskbar context menu), and `RecompAccel` entries, together with a live `Win10ExplorerRecomp`
//! state machine driving `RecompDialogTree::from_spec`, `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`,
//! and `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::uxtheme::ThemeEra;
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// Windows 10 Fluent File Explorer (10.0.19041 / 19045) chrome metrics and palette.
const WIN10_BORDER_PX: i32 = 1;
const WIN10_TITLEBAR_H: i32 = 32;
const WIN10_CAPTION_BTN_W: i32 = 46;
const WIN10_CAPTION_BTN_H: i32 = 32;
const WIN10_TABSTRIP_H: i32 = 24;
const WIN10_RIBBON_H: i32 = 92;
const WIN10_ADDRBAR_H: i32 = 36;
const WIN10_ADDR_INPUT_H: i32 = 26;
const WIN10_STATUSBAR_H: i32 = 24;

const WIN10_ACTIVE_BORDER: [u8; 4] = [0x00, 0x78, 0xD7, 0xFF];
const WIN10_TITLEBAR_BG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const WIN10_RIBBON_BG: [u8; 4] = [0xF5, 0xF6, 0xF7, 0xFF];
const WIN10_RIBBON_BORDER: [u8; 4] = [0xDA, 0xDB, 0xDC, 0xFF];
const WIN10_RIBBON_SEP: [u8; 4] = [0xE0, 0xE1, 0xE2, 0xFF];
const WIN10_FILE_BTN_BG: [u8; 4] = [0x00, 0x78, 0xD7, 0xFF];
const WIN10_FILE_BTN_OPEN: [u8; 4] = [0x00, 0x5A, 0x9E, 0xFF];
const WIN10_SURFACE_BG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const WIN10_CONTROL_BORDER: [u8; 4] = [0xD9, 0xD9, 0xD9, 0xFF];
const WIN10_DIVIDER: [u8; 4] = [0xE5, 0xE5, 0xE5, 0xFF];
const WIN10_TEXT_PRIMARY: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
const WIN10_TEXT_SECONDARY: [u8; 4] = [0x59, 0x59, 0x59, 0xFF];
const WIN10_TEXT_MUTED: [u8; 4] = [0x66, 0x66, 0x66, 0xFF];
const WIN10_TEXT_DISABLED: [u8; 4] = [0xB3, 0xB3, 0xB3, 0xFF];
const WIN10_COL_HEADER_TEXT: [u8; 4] = [0x4C, 0x60, 0x7A, 0xFF];
const WIN10_SEL_FILL: [u8; 4] = [0xCC, 0xE8, 0xFF, 0xFF];
const WIN10_SEL_BORDER: [u8; 4] = [0x99, 0xD1, 0xFF, 0xFF];
const WIN10_FOLDER_FILL: [u8; 4] = [0xF2, 0xC8, 0x5B, 0xFF];
const WIN10_FOLDER_TAB: [u8; 4] = [0xD4, 0xA1, 0x2A, 0xFF];
const WIN10_FOLDER_EDGE: [u8; 4] = [0xC2, 0x8F, 0x1F, 0xFF];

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

    /// Recomputes `CabinetWClass` child HWND rects on `WM_SIZE` (accounting for 32px Win10
    /// titlebar, Ribbon collapse, Navigation pane toggle, and Preview/Details pane toggle).
    pub fn wm_size(&mut self, width: i32, height: i32) {
        let layout = self.compute_layout(width, height);
        self.main_window.client_size = PxRect {
            x: 0,
            y: 0,
            w: layout.w,
            h: layout.h,
        };

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_QAT_BAR => c.rect = layout.titlebar_rect,
                IDC_RIBBON_TABSTRIP => c.rect = layout.tabstrip_rect,
                IDC_RIBBON_WORKPANE => {
                    c.visible = !self.ribbon_minimized;
                    c.rect = layout.ribbon_rect;
                }
                IDC_NAV_BACK => c.rect = layout.nav_back_rect,
                IDC_NAV_FORWARD => c.rect = layout.nav_forward_rect,
                IDC_NAV_UP => c.rect = layout.nav_up_rect,
                IDC_ADDRESS_BAR => c.rect = layout.address_rect,
                IDC_SEARCH_BOX => c.rect = layout.search_rect,
                IDC_NAV_TREE => {
                    c.visible = self.nav_pane_visible;
                    c.rect = layout.nav_tree_rect;
                }
                IDC_SHELL_LISTVIEW => c.rect = layout.listview_rect,
                IDC_DETAILS_PREVIEW_PANE => {
                    c.visible = layout.right_pane_visible;
                    c.rect = layout.right_pane_rect;
                }
                IDC_STATUS_BAR => c.rect = layout.status_rect,
                _ => {}
            }
        }
    }

    fn compute_layout(&self, width: i32, height: i32) -> Win10ExplorerLayout {
        let w = width.max(320);
        let h = height.max(240);

        let titlebar_h = WIN10_TITLEBAR_H;
        let tab_h = WIN10_TABSTRIP_H;
        let ribbon_h = if self.ribbon_minimized {
            0
        } else {
            WIN10_RIBBON_H
        };
        let addr_y = titlebar_h + tab_h + ribbon_h;
        let addr_h = WIN10_ADDRBAR_H;
        let input_h = WIN10_ADDR_INPUT_H;
        let input_y = addr_y + (addr_h - input_h) / 2;
        let status_h = WIN10_STATUSBAR_H;
        let body_y = addr_y + addr_h;
        let body_h = (h - body_y - status_h - WIN10_BORDER_PX).max(40);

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
        let list_x = if self.nav_pane_visible {
            nav_w + 1
        } else {
            WIN10_BORDER_PX
        };
        let list_w = (w - WIN10_BORDER_PX - list_x - right_w).max(80);
        let search_w = (w / 4).clamp(160, 240);
        let addr_x = 104;
        let addr_w = (w - addr_x - search_w - 16).max(100);
        let search_x = addr_x + addr_w + 8;

        let close_rect = PxRect {
            x: (w - WIN10_CAPTION_BTN_W).max(0),
            y: 0,
            w: WIN10_CAPTION_BTN_W,
            h: WIN10_CAPTION_BTN_H,
        };
        let max_rect = PxRect {
            x: (w - WIN10_CAPTION_BTN_W * 2).max(0),
            y: 0,
            w: WIN10_CAPTION_BTN_W,
            h: WIN10_CAPTION_BTN_H,
        };
        let min_rect = PxRect {
            x: (w - WIN10_CAPTION_BTN_W * 3).max(0),
            y: 0,
            w: WIN10_CAPTION_BTN_W,
            h: WIN10_CAPTION_BTN_H,
        };

        Win10ExplorerLayout {
            w,
            h,
            titlebar_rect: PxRect {
                x: 0,
                y: 0,
                w,
                h: titlebar_h,
            },
            min_btn_rect: min_rect,
            max_btn_rect: max_rect,
            close_btn_rect: close_rect,
            tabstrip_rect: PxRect {
                x: 0,
                y: titlebar_h,
                w,
                h: tab_h,
            },
            ribbon_rect: PxRect {
                x: 0,
                y: titlebar_h + tab_h,
                w,
                h: ribbon_h,
            },
            addr_strip_rect: PxRect {
                x: 0,
                y: addr_y,
                w,
                h: addr_h,
            },
            nav_back_rect: PxRect {
                x: 8,
                y: input_y,
                w: 26,
                h: input_h,
            },
            nav_forward_rect: PxRect {
                x: 36,
                y: input_y,
                w: 26,
                h: input_h,
            },
            nav_up_rect: PxRect {
                x: 72,
                y: input_y,
                w: 26,
                h: input_h,
            },
            address_rect: PxRect {
                x: addr_x,
                y: input_y,
                w: addr_w,
                h: input_h,
            },
            search_rect: PxRect {
                x: search_x,
                y: input_y,
                w: search_w,
                h: input_h,
            },
            nav_tree_rect: PxRect {
                x: WIN10_BORDER_PX,
                y: body_y,
                w: (nav_w - WIN10_BORDER_PX).max(0),
                h: body_h,
            },
            listview_rect: PxRect {
                x: list_x,
                y: body_y,
                w: list_w,
                h: body_h,
            },
            right_pane_visible,
            right_pane_rect: PxRect {
                x: list_x + list_w,
                y: body_y,
                w: right_w,
                h: body_h,
            },
            status_rect: PxRect {
                x: WIN10_BORDER_PX,
                y: h - status_h - WIN10_BORDER_PX,
                w: (w - WIN10_BORDER_PX * 2).max(0),
                h: status_h,
            },
        }
    }

    /// Renders either the active modal dialog or the main Windows 10 Fluent File Explorer window.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        if let Some(dlg) = &self.active_dialog {
            return render_win10_modal_dialog(dlg, width, height);
        }

        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
            WIN10_SURFACE_BG,
        );

        let layout = self.compute_layout(width as i32, height as i32);
        self.render_titlebar(&mut buf, w, h, &layout);
        self.render_ribbon_tabstrip(&mut buf, w, h, &layout);
        if !self.ribbon_minimized && layout.ribbon_rect.h > 0 {
            self.render_ribbon_workpane(&mut buf, w, h, &layout);
        }
        self.render_address_and_search_strip(&mut buf, w, h, &layout);
        if self.nav_pane_visible && layout.nav_tree_rect.w > 0 {
            self.render_navigation_pane(&mut buf, w, h, &layout);
        }
        self.render_shell_listview(&mut buf, w, h, &layout);
        if layout.right_pane_visible && layout.right_pane_rect.w > 0 {
            self.render_right_pane(&mut buf, w, h, &layout);
        }
        self.render_status_bar(&mut buf, w, h, &layout);

        // Crisp 1px #0078D7 active window border around the outer perimeter.
        draw_rect_outline(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
            WIN10_ACTIVE_BORDER,
        );

        buf
    }

    fn render_titlebar(&self, buf: &mut [u8], w: usize, h: usize, layout: &Win10ExplorerLayout) {
        fill_rect(buf, w, h, layout.titlebar_rect, WIN10_TITLEBAR_BG);

        // 16x16 Win10 File Explorer folder icon at left of titlebar.
        draw_win10_folder_icon(buf, w, h, 8, 8);

        // Quick Access Toolbar miniature icons (Properties, New folder, Undo, Redo).
        let qat_y = 10;
        // Properties icon (small document with blue accent header).
        draw_rect_outline(
            buf,
            w,
            h,
            PxRect {
                x: 32,
                y: qat_y,
                w: 10,
                h: 12,
            },
            WIN10_TEXT_SECONDARY,
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: 34,
                y: qat_y + 2,
                w: 6,
                h: 2,
            },
            WIN10_ACTIVE_BORDER,
        );
        // New folder miniature icon.
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: 49,
                y: qat_y + 1,
                w: 5,
                h: 2,
            },
            WIN10_FOLDER_TAB,
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: 48,
                y: qat_y + 3,
                w: 12,
                h: 8,
            },
            WIN10_FOLDER_FILL,
        );
        draw_rect_outline(
            buf,
            w,
            h,
            PxRect {
                x: 48,
                y: qat_y + 3,
                w: 12,
                h: 8,
            },
            WIN10_FOLDER_EDGE,
        );
        // Customize QAT down chevron.
        draw_chevron_down(buf, w, h, 68, 14, WIN10_TEXT_SECONDARY);

        // Vertical 1px QAT separator.
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: 80,
                y: 9,
                w: 1,
                h: 14,
            },
            WIN10_CONTROL_BORDER,
        );

        // Window title in Segoe UI 12px, vertically centered in 32px titlebar.
        let title_x = 89;
        let title_max_x = (layout.min_btn_rect.x - 8).max(title_x);
        let title_style = TextStyle::regular(12.0);
        let title_y = (WIN10_TITLEBAR_H - 12) / 2;
        draw_text_rgba32(
            buf,
            w,
            title_x,
            title_y,
            &self.main_window.title,
            WIN10_TEXT_PRIMARY,
            title_style,
            title_max_x,
        );

        // 46x32px Segoe MDL2 caption buttons (Minimize, Maximize, Close).
        draw_mdl2_caption_glyph(buf, w, h, layout.min_btn_rect, 0, WIN10_TEXT_PRIMARY);
        draw_mdl2_caption_glyph(buf, w, h, layout.max_btn_rect, 1, WIN10_TEXT_PRIMARY);
        draw_mdl2_caption_glyph(buf, w, h, layout.close_btn_rect, 2, WIN10_TEXT_PRIMARY);
    }

    fn render_ribbon_tabstrip(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &Win10ExplorerLayout,
    ) {
        let tr = layout.tabstrip_rect;
        fill_rect(buf, w, h, tr, WIN10_TITLEBAR_BG);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: tr.x,
                y: tr.y + tr.h - 1,
                w: tr.w,
                h: 1,
            },
            WIN10_RIBBON_BORDER,
        );

        // "File" accent button (56px wide).
        let file_rect = PxRect {
            x: WIN10_BORDER_PX,
            y: tr.y,
            w: 56,
            h: tr.h - 1,
        };
        let file_bg = if self.backstage_open || self.active_tab == RibbonTabId::File {
            WIN10_FILE_BTN_OPEN
        } else {
            WIN10_FILE_BTN_BG
        };
        fill_rect(buf, w, h, file_rect, file_bg);
        draw_centered_text(
            buf,
            w,
            file_rect,
            "File",
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::regular(12.0),
        );

        // Standard Ribbon tabs: Home, Share, View.
        let tabs = [
            (RibbonTabId::Home, "Home"),
            (RibbonTabId::Share, "Share"),
            (RibbonTabId::View, "View"),
        ];
        let mut tx = file_rect.x + file_rect.w;
        for (tab_id, label) in tabs {
            let tab_rect = PxRect {
                x: tx,
                y: tr.y,
                w: 56,
                h: tr.h,
            };
            let is_active = self.active_tab == tab_id && !self.ribbon_minimized;
            if is_active {
                fill_rect(buf, w, h, tab_rect, WIN10_RIBBON_BG);
                // Top, left, right crisp 1px borders; bottom merges seamlessly into workpane.
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: tab_rect.x,
                        y: tab_rect.y,
                        w: tab_rect.w,
                        h: 1,
                    },
                    WIN10_RIBBON_BORDER,
                );
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: tab_rect.x,
                        y: tab_rect.y,
                        w: 1,
                        h: tab_rect.h,
                    },
                    WIN10_RIBBON_BORDER,
                );
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: tab_rect.x + tab_rect.w - 1,
                        y: tab_rect.y,
                        w: 1,
                        h: tab_rect.h,
                    },
                    WIN10_RIBBON_BORDER,
                );
            }
            draw_centered_text(
                buf,
                w,
                PxRect {
                    x: tab_rect.x,
                    y: tab_rect.y,
                    w: tab_rect.w,
                    h: tab_rect.h - 1,
                },
                label,
                WIN10_TEXT_PRIMARY,
                TextStyle::regular(12.0),
            );
            tx += tab_rect.w;
        }

        // Right-side ribbon collapse chevron and Help badge.
        let collapse_x = (tr.w - 42).max(tx + 8);
        if self.ribbon_minimized {
            draw_chevron_down(buf, w, h, collapse_x, tr.y + 10, WIN10_TEXT_SECONDARY);
        } else {
            draw_chevron_up(buf, w, h, collapse_x, tr.y + 10, WIN10_TEXT_SECONDARY);
        }
        let help_x = (tr.w - 22).max(collapse_x + 14);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: help_x,
                y: tr.y + 5,
                w: 14,
                h: 14,
            },
            WIN10_ACTIVE_BORDER,
        );
        draw_centered_text(
            buf,
            w,
            PxRect {
                x: help_x,
                y: tr.y + 5,
                w: 14,
                h: 14,
            },
            "?",
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::bold(10.0),
        );
    }

    fn render_ribbon_workpane(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &Win10ExplorerLayout,
    ) {
        let rr = layout.ribbon_rect;
        fill_rect(buf, w, h, rr, WIN10_RIBBON_BG);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: rr.x,
                y: rr.y + rr.h - 1,
                w: rr.w,
                h: 1,
            },
            WIN10_RIBBON_BORDER,
        );

        let groups: &[(&str, &[(&str, bool)])] = match self.active_tab {
            RibbonTabId::Home => &[
                (
                    "Clipboard",
                    &[("Pin", false), ("Copy", false), ("Paste", false)],
                ),
                (
                    "Organize",
                    &[("Move", false), ("Delete", false), ("Rename", false)],
                ),
                ("New", &[("New folder", false), ("New item", false)]),
                ("Open", &[("Properties", false), ("Open", false)]),
                ("Select", &[("Select all", false), ("Invert", false)]),
            ],
            RibbonTabId::Share => &[
                ("Send", &[("Share", false), ("Email", false), ("Zip", false)]),
                ("Share with", &[("Specific people", false)]),
            ],
            RibbonTabId::View => &[
                (
                    "Panes",
                    &[
                        ("Nav pane", self.nav_pane_visible),
                        ("Preview", self.preview_pane_visible),
                        ("Details", self.details_pane_visible),
                    ],
                ),
                (
                    "Layout",
                    &[
                        ("Details", self.view_mode == ExplorerViewMode::Details),
                        ("Tiles", self.view_mode == ExplorerViewMode::Tiles),
                        ("Icons", self.view_mode == ExplorerViewMode::LargeIcons),
                    ],
                ),
                (
                    "Show/hide",
                    &[
                        ("Check boxes", self.item_check_boxes),
                        ("Extensions", self.file_name_extensions),
                        ("Hidden", self.hidden_items),
                    ],
                ),
                ("Options", &[("Options", false)]),
            ],
            RibbonTabId::File => &[(
                "Backstage",
                &[
                    ("New window", false),
                    ("PowerShell", false),
                    ("Options", false),
                ],
            )],
            RibbonTabId::DriveTools => &[(
                "Manage",
                &[("Optimize", false), ("Cleanup", false), ("Format", false)],
            )],
            RibbonTabId::PictureTools => &[(
                "Manage",
                &[
                    ("Rotate left", false),
                    ("Rotate right", false),
                    ("Wallpaper", false),
                ],
            )],
            RibbonTabId::RecycleBinTools => &[(
                "Manage",
                &[("Empty Bin", false), ("Restore all", false)],
            )],
        };

        let mut gx = rr.x + 8;
        let max_x = rr.x + rr.w - 8;
        for (idx, (group_name, items)) in groups.iter().enumerate() {
            let item_w = 58;
            let group_w = (items.len() as i32 * item_w + 8).max(74);
            if gx + 40 > max_x {
                break;
            }
            let draw_w = group_w.min(max_x - gx);

            // Command tiles inside group.
            let mut ix = gx + 4;
            for (cmd_label, active) in *items {
                if ix + item_w - 4 > gx + draw_w {
                    break;
                }
                let tile = PxRect {
                    x: ix,
                    y: rr.y + 6,
                    w: item_w - 4,
                    h: rr.h - 26,
                };
                if *active {
                    fill_rect(buf, w, h, tile, WIN10_SEL_FILL);
                    draw_rect_outline(buf, w, h, tile, WIN10_SEL_BORDER);
                }
                // Miniature command icon box centered in upper half of tile.
                let icon_x = tile.x + (tile.w - 16) / 2;
                let icon_y = tile.y + 8;
                if cmd_label.contains("folder") || cmd_label.contains("Move") {
                    draw_win10_folder_icon(buf, w, h, icon_x, icon_y);
                } else {
                    draw_ribbon_command_glyph(buf, w, h, icon_x, icon_y, *active);
                }
                draw_centered_text(
                    buf,
                    w,
                    PxRect {
                        x: tile.x,
                        y: tile.y + tile.h - 18,
                        w: tile.w,
                        h: 14,
                    },
                    cmd_label,
                    WIN10_TEXT_PRIMARY,
                    TextStyle::regular(10.0),
                );
                ix += item_w;
            }

            // Group label centered at bottom of workpane.
            draw_centered_text(
                buf,
                w,
                PxRect {
                    x: gx,
                    y: rr.y + rr.h - 16,
                    w: draw_w,
                    h: 13,
                },
                group_name,
                WIN10_TEXT_SECONDARY,
                TextStyle::regular(10.0),
            );

            gx += draw_w + 4;
            if idx + 1 < groups.len() && gx < max_x {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: gx,
                        y: rr.y + 6,
                        w: 1,
                        h: rr.h - 12,
                    },
                    WIN10_RIBBON_SEP,
                );
                gx += 5;
            }
        }
    }

    fn render_address_and_search_strip(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &Win10ExplorerLayout,
    ) {
        let strip = layout.addr_strip_rect;
        fill_rect(buf, w, h, strip, WIN10_SURFACE_BG);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: strip.x,
                y: strip.y + strip.h - 1,
                w: strip.w,
                h: 1,
            },
            WIN10_DIVIDER,
        );

        // Navigation arrows (Back, Forward, Up).
        let back_fg = if self.back_history.is_empty() {
            WIN10_TEXT_DISABLED
        } else {
            WIN10_TEXT_PRIMARY
        };
        let fwd_fg = if self.forward_history.is_empty() {
            WIN10_TEXT_DISABLED
        } else {
            WIN10_TEXT_PRIMARY
        };
        let up_fg = if parent_path_of(&self.current_path) != self.current_path {
            WIN10_TEXT_PRIMARY
        } else {
            WIN10_TEXT_DISABLED
        };
        draw_nav_arrow(buf, w, h, layout.nav_back_rect, NavArrowDir::Left, back_fg);
        draw_nav_arrow(
            buf,
            w,
            h,
            layout.nav_forward_rect,
            NavArrowDir::Right,
            fwd_fg,
        );
        draw_nav_arrow(buf, w, h, layout.nav_up_rect, NavArrowDir::Up, up_fg);

        // Address bar with crisp 1px #D9D9D9 border, folder icon, breadcrumbs, and refresh glyph.
        let addr = layout.address_rect;
        fill_rect(buf, w, h, addr, WIN10_SURFACE_BG);
        draw_rect_outline(buf, w, h, addr, WIN10_CONTROL_BORDER);
        draw_win10_folder_icon(buf, w, h, addr.x + 5, addr.y + (addr.h - 16) / 2);

        let refresh_x = addr.x + addr.w - 24;
        let crumb_max_x = (refresh_x - 4).max(addr.x + 26);
        let mut cx = addr.x + 26;
        let text_y = addr.y + (addr.h - 12) / 2;
        let style = TextStyle::regular(12.0);
        for (i, seg) in self.current_path.split('\\').enumerate() {
            if i > 0 {
                if cx + 10 >= crumb_max_x {
                    break;
                }
                draw_chevron_right(buf, w, h, cx + 2, addr.y + addr.h / 2 - 3, WIN10_TEXT_MUTED);
                cx += 12;
            }
            if cx >= crumb_max_x {
                break;
            }
            draw_text_rgba32(
                buf,
                w,
                cx,
                text_y,
                seg,
                WIN10_TEXT_PRIMARY,
                style,
                crumb_max_x,
            );
            cx += measure_text_px(seg, style) + 6;
        }

        // Refresh button separator and glyph at right of Address bar.
        if refresh_x > addr.x + 28 {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: refresh_x,
                    y: addr.y + 4,
                    w: 1,
                    h: addr.h - 8,
                },
                WIN10_DIVIDER,
            );
            draw_refresh_glyph(
                buf,
                w,
                h,
                refresh_x + 7,
                addr.y + (addr.h - 10) / 2,
                WIN10_TEXT_MUTED,
            );
        }

        // Centered Search Box: vertically centered in toolbar strip, with magnifying glass icon
        // and search placeholder text centered both horizontally and vertically inside the box.
        let sr = layout.search_rect;
        fill_rect(buf, w, h, sr, WIN10_SURFACE_BG);
        draw_rect_outline(buf, w, h, sr, WIN10_CONTROL_BORDER);

        let search_text = self
            .main_window
            .get_dlg_item_text(IDC_SEARCH_BOX)
            .unwrap_or("Search");
        let search_style = TextStyle::regular(12.0);
        let icon_w = 12;
        let icon_gap = 6;
        let text_w = measure_text_px(search_text, search_style);
        let content_w = icon_w + icon_gap + text_w;
        let inner_w = (sr.w - 16).max(16);
        let start_x = if content_w <= inner_w {
            sr.x + (sr.w - content_w) / 2
        } else {
            sr.x + 8
        };
        let icon_y = sr.y + (sr.h - 12) / 2;
        draw_search_magnifier(buf, w, h, start_x, icon_y, WIN10_TEXT_MUTED);
        draw_text_rgba32(
            buf,
            w,
            start_x + icon_w + icon_gap,
            sr.y + (sr.h - 12) / 2,
            search_text,
            WIN10_TEXT_MUTED,
            search_style,
            sr.x + sr.w - 8,
        );
    }

    fn render_navigation_pane(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &Win10ExplorerLayout,
    ) {
        let nr = layout.nav_tree_rect;
        fill_rect(buf, w, h, nr, WIN10_SURFACE_BG);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: nr.x + nr.w,
                y: nr.y,
                w: 1,
                h: nr.h,
            },
            WIN10_DIVIDER,
        );

        let row_h = 24;
        let style = TextStyle::regular(12.0);
        for (idx, root) in self.nav_roots.iter().enumerate() {
            let ry = nr.y + 6 + idx as i32 * row_h;
            if ry + row_h > nr.y + nr.h {
                break;
            }
            let row_rect = PxRect {
                x: nr.x + 2,
                y: ry,
                w: (nr.w - 4).max(0),
                h: row_h - 2,
            };
            let is_current = self.current_path == *root
                || self
                    .current_path
                    .starts_with(&format!("{root}\\"));
            if is_current {
                fill_rect(buf, w, h, row_rect, WIN10_SEL_FILL);
                draw_rect_outline(buf, w, h, row_rect, WIN10_SEL_BORDER);
            }
            draw_chevron_right(buf, w, h, nr.x + 8, ry + 8, WIN10_TEXT_MUTED);
            draw_win10_folder_icon(buf, w, h, nr.x + 20, ry + 3);
            draw_text_rgba32(
                buf,
                w,
                nr.x + 40,
                ry + 5,
                root,
                WIN10_TEXT_PRIMARY,
                style,
                nr.x + nr.w - 6,
            );
        }
    }

    fn render_shell_listview(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &Win10ExplorerLayout,
    ) {
        let lr = layout.listview_rect;
        fill_rect(buf, w, h, lr, WIN10_SURFACE_BG);

        // Column header bar (24px).
        let hdr_h = 24;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: lr.x,
                y: lr.y + hdr_h - 1,
                w: lr.w,
                h: 1,
            },
            WIN10_DIVIDER,
        );

        let name_w = (lr.w * 46 / 100).max(110);
        let date_w = (lr.w * 20 / 100).max(70);
        let type_w = (lr.w * 20 / 100).max(70);
        let cols = [
            (SortField::Name, "Name", lr.x, name_w),
            (
                SortField::DateModified,
                "Date modified",
                lr.x + name_w,
                date_w,
            ),
            (SortField::Type, "Type", lr.x + name_w + date_w, type_w),
            (
                SortField::Size,
                "Size",
                lr.x + name_w + date_w + type_w,
                (lr.w - name_w - date_w - type_w).max(40),
            ),
        ];

        let hdr_style = TextStyle::regular(11.0);
        for (idx, (field, label, cx, cw)) in cols.iter().enumerate() {
            if *cx >= lr.x + lr.w {
                break;
            }
            let max_x = (*cx + *cw - 6).min(lr.x + lr.w - 2);
            draw_text_rgba32(
                buf,
                w,
                *cx + 8,
                lr.y + 6,
                label,
                WIN10_COL_HEADER_TEXT,
                hdr_style,
                max_x,
            );
            if *field == self.sort_field {
                let chev_x = (*cx + *cw / 2 - 3).min(lr.x + lr.w - 10);
                if self.sort_ascending {
                    draw_chevron_up(buf, w, h, chev_x, lr.y + 2, WIN10_COL_HEADER_TEXT);
                } else {
                    draw_chevron_down(buf, w, h, chev_x, lr.y + 2, WIN10_COL_HEADER_TEXT);
                }
            }
            if idx > 0 {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: *cx,
                        y: lr.y + 3,
                        w: 1,
                        h: hdr_h - 6,
                    },
                    WIN10_DIVIDER,
                );
            }
        }

        // File and folder rows.
        let row_h = 22;
        let row_style = TextStyle::regular(12.0);
        let mut visible_row = 0i32;
        for (idx, item) in self.items.iter().enumerate() {
            if item.hidden && !self.hidden_items {
                continue;
            }
            let ry = lr.y + hdr_h + 2 + visible_row * row_h;
            if ry + row_h > lr.y + lr.h {
                break;
            }
            let selected = self.selected_indices.contains(&idx);
            if selected {
                let sel_rect = PxRect {
                    x: lr.x + 4,
                    y: ry,
                    w: (lr.w - 8).max(0),
                    h: row_h - 1,
                };
                fill_rect(buf, w, h, sel_rect, WIN10_SEL_FILL);
                draw_rect_outline(buf, w, h, sel_rect, WIN10_SEL_BORDER);
            }

            let mut item_x = lr.x + 10;
            if self.item_check_boxes {
                let cb = PxRect {
                    x: item_x,
                    y: ry + 5,
                    w: 12,
                    h: 12,
                };
                if selected {
                    fill_rect(buf, w, h, cb, WIN10_ACTIVE_BORDER);
                } else {
                    fill_rect(buf, w, h, cb, WIN10_SURFACE_BG);
                    draw_rect_outline(buf, w, h, cb, WIN10_TEXT_MUTED);
                }
                item_x += 18;
            }

            if item.is_folder {
                draw_win10_folder_icon(buf, w, h, item_x, ry + 3);
            } else {
                draw_win10_file_icon(buf, w, h, item_x, ry + 3);
            }

            let name_max = (lr.x + name_w - 6).min(lr.x + lr.w - 4);
            draw_text_rgba32(
                buf,
                w,
                item_x + 20,
                ry + 4,
                &item.name,
                WIN10_TEXT_PRIMARY,
                row_style,
                name_max,
            );

            let type_x = lr.x + name_w + date_w + 8;
            if type_x < lr.x + lr.w - 20 {
                draw_text_rgba32(
                    buf,
                    w,
                    type_x,
                    ry + 4,
                    &item.item_type,
                    WIN10_TEXT_SECONDARY,
                    row_style,
                    (lr.x + name_w + date_w + type_w - 6).min(lr.x + lr.w - 4),
                );
            }

            if !item.is_folder {
                let size_x = lr.x + name_w + date_w + type_w + 8;
                if size_x < lr.x + lr.w - 10 {
                    let size_kb = item.size_bytes.div_ceil(1024).max(1);
                    let size_str = format!("{size_kb} KB");
                    draw_text_rgba32(
                        buf,
                        w,
                        size_x,
                        ry + 4,
                        &size_str,
                        WIN10_TEXT_SECONDARY,
                        row_style,
                        lr.x + lr.w - 6,
                    );
                }
            }
            visible_row += 1;
        }
    }

    fn render_right_pane(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &Win10ExplorerLayout,
    ) {
        let pr = layout.right_pane_rect;
        fill_rect(buf, w, h, pr, WIN10_SURFACE_BG);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: pr.x,
                y: pr.y,
                w: 1,
                h: pr.h,
            },
            WIN10_DIVIDER,
        );

        let text = self
            .main_window
            .get_dlg_item_text(IDC_DETAILS_PREVIEW_PANE)
            .unwrap_or("Select a file to preview.");
        draw_text_rgba32(
            buf,
            w,
            pr.x + 12,
            pr.y + 16,
            text,
            WIN10_TEXT_SECONDARY,
            TextStyle::regular(12.0),
            pr.x + pr.w - 8,
        );
    }

    fn render_status_bar(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &Win10ExplorerLayout,
    ) {
        let sr = layout.status_rect;
        fill_rect(buf, w, h, sr, WIN10_SURFACE_BG);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: sr.x,
                y: sr.y,
                w: sr.w,
                h: 1,
            },
            WIN10_DIVIDER,
        );

        let status = self
            .main_window
            .get_dlg_item_text(IDC_STATUS_BAR)
            .unwrap_or("0 items");
        draw_text_rgba32(
            buf,
            w,
            sr.x + 10,
            sr.y + (sr.h - 11) / 2,
            status,
            WIN10_TEXT_PRIMARY,
            TextStyle::regular(11.0),
            sr.x + sr.w - 56,
        );

        // Compact view mode toggle buttons at right of status bar (Details / Large icons).
        let details_btn = PxRect {
            x: sr.x + sr.w - 46,
            y: sr.y + 3,
            w: 18,
            h: 18,
        };
        let thumb_btn = PxRect {
            x: sr.x + sr.w - 24,
            y: sr.y + 3,
            w: 18,
            h: 18,
        };
        if self.view_mode == ExplorerViewMode::Details {
            fill_rect(buf, w, h, details_btn, WIN10_SEL_FILL);
            draw_rect_outline(buf, w, h, details_btn, WIN10_SEL_BORDER);
        } else {
            fill_rect(buf, w, h, thumb_btn, WIN10_SEL_FILL);
            draw_rect_outline(buf, w, h, thumb_btn, WIN10_SEL_BORDER);
        }
        // Horizontal detail lines glyph.
        for row in 0..3 {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: details_btn.x + 4,
                    y: details_btn.y + 5 + row * 4,
                    w: 10,
                    h: 1,
                },
                WIN10_TEXT_SECONDARY,
            );
        }
        // Thumbnail square glyph.
        draw_rect_outline(
            buf,
            w,
            h,
            PxRect {
                x: thumb_btn.x + 4,
                y: thumb_btn.y + 4,
                w: 10,
                h: 10,
            },
            WIN10_TEXT_SECONDARY,
        );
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
        let cmp_ascii_ci = |a: &str, b: &str| {
            for (&ba, &bb) in a.as_bytes().iter().zip(b.as_bytes().iter()) {
                let ord = ba.to_ascii_lowercase().cmp(&bb.to_ascii_lowercase());
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            a.len().cmp(&b.len()).then_with(|| a.cmp(b))
        };
        match self.sort_field {
            SortField::Name => self.items.sort_by(|a, b| {
                b.is_folder.cmp(&a.is_folder).then_with(|| {
                    let ord = cmp_ascii_ci(&a.name, &b.name);
                    if asc { ord } else { ord.reverse() }
                })
            }),
            SortField::Size => self.items.sort_by(|a, b| {
                b.is_folder.cmp(&a.is_folder).then_with(|| {
                    let ord = a.size_bytes.cmp(&b.size_bytes);
                    let directed = if asc { ord } else { ord.reverse() };
                    directed.then_with(|| cmp_ascii_ci(&a.name, &b.name))
                })
            }),
            SortField::Type => self.items.sort_by(|a, b| {
                b.is_folder.cmp(&a.is_folder).then_with(|| {
                    let ord = cmp_ascii_ci(&a.item_type, &b.item_type);
                    let directed = if asc { ord } else { ord.reverse() };
                    directed.then_with(|| cmp_ascii_ci(&a.name, &b.name))
                })
            }),
            SortField::DateModified => {
                self.items.sort_by(|a, b| {
                    b.is_folder.cmp(&a.is_folder).then_with(|| {
                        let ord = cmp_ascii_ci(&a.name, &b.name);
                        if asc { ord } else { ord.reverse() }
                    })
                });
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

#[derive(Clone, Copy, Debug)]
struct Win10ExplorerLayout {
    w: i32,
    h: i32,
    titlebar_rect: PxRect,
    min_btn_rect: PxRect,
    max_btn_rect: PxRect,
    close_btn_rect: PxRect,
    tabstrip_rect: PxRect,
    ribbon_rect: PxRect,
    addr_strip_rect: PxRect,
    nav_back_rect: PxRect,
    nav_forward_rect: PxRect,
    nav_up_rect: PxRect,
    address_rect: PxRect,
    search_rect: PxRect,
    nav_tree_rect: PxRect,
    listview_rect: PxRect,
    right_pane_visible: bool,
    right_pane_rect: PxRect,
    status_rect: PxRect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum NavArrowDir {
    Left,
    Right,
    Up,
}

fn render_win10_modal_dialog(dlg: &RecompDialogTree, width: u32, height: u32) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
    fill_rect(
        &mut buf,
        w,
        h,
        PxRect {
            x: 0,
            y: 0,
            w: width as i32,
            h: height as i32,
        },
        WIN10_RIBBON_BG,
    );

    // 32px #FFFFFF Fluent dialog titlebar with 46x32 Segoe MDL2 Close button.
    let tb_h = WIN10_TITLEBAR_H.min(height as i32);
    fill_rect(
        &mut buf,
        w,
        h,
        PxRect {
            x: 0,
            y: 0,
            w: width as i32,
            h: tb_h,
        },
        WIN10_TITLEBAR_BG,
    );
    let close_rect = PxRect {
        x: (width as i32 - WIN10_CAPTION_BTN_W).max(0),
        y: 0,
        w: WIN10_CAPTION_BTN_W,
        h: tb_h,
    };
    draw_text_rgba32(
        &mut buf,
        w,
        12,
        (tb_h - 12).max(0) / 2,
        &dlg.title,
        WIN10_TEXT_PRIMARY,
        TextStyle::regular(12.0),
        (close_rect.x - 8).max(12),
    );
    draw_mdl2_caption_glyph(&mut buf, w, h, close_rect, 2, WIN10_TEXT_PRIMARY);

    // Render themed Win10 Fluent dialog controls into the client region below the titlebar.
    let client_h = (height as i32 - tb_h - WIN10_BORDER_PX).max(0) as u32;
    let client_w = (width as i32 - WIN10_BORDER_PX * 2).max(0) as u32;
    if client_w > 0 && client_h > 0 {
        let client_rgba = dlg.render_rgba32_themed(client_w, client_h, ThemeEra::Win10Fluent);
        let cw = client_w as usize;
        for row in 0..client_h as usize {
            let dst_y = tb_h as usize + row;
            if dst_y >= h {
                break;
            }
            let src_start = row * cw * 4;
            let dst_start = (dst_y * w + WIN10_BORDER_PX as usize) * 4;
            let copy_len = (cw * 4).min(buf.len().saturating_sub(dst_start));
            if src_start + copy_len <= client_rgba.len() {
                buf[dst_start..dst_start + copy_len]
                    .copy_from_slice(&client_rgba[src_start..src_start + copy_len]);
            }
        }
    }

    // Crisp 1px #0078D7 active dialog border.
    draw_rect_outline(
        &mut buf,
        w,
        h,
        PxRect {
            x: 0,
            y: 0,
            w: width as i32,
            h: height as i32,
        },
        WIN10_ACTIVE_BORDER,
    );
    buf
}

fn put_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 4 <= buf.len() {
        buf[idx..idx + 4].copy_from_slice(&rgba);
    }
}

fn blend_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let a = rgba[3] as u32;
    if a == 0 {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 4 > buf.len() {
        return;
    }
    if a == 255 {
        buf[idx..idx + 4].copy_from_slice(&rgba);
        return;
    }
    let inv = 255 - a;
    for ch in 0..3 {
        let out = (rgba[ch] as u32 * a + buf[idx + ch] as u32 * inv + 127) / 255;
        buf[idx + ch] = out as u8;
    }
    buf[idx + 3] = 0xFF;
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0).min(w as i32);
    let y0 = r.y.max(0).min(h as i32);
    let x1 = (r.x + r.w).max(0).min(w as i32);
    let y1 = (r.y + r.h).max(0).min(h as i32);
    for y in y0..y1 {
        let row_off = y as usize * w;
        for x in x0..x1 {
            let idx = (row_off + x as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x1 = r.x + r.w - 1;
    let y1 = r.y + r.h - 1;
    for x in r.x..=x1 {
        put_pixel(buf, w, h, x, r.y, rgba);
        put_pixel(buf, w, h, x, y1, rgba);
    }
    for y in r.y..=y1 {
        put_pixel(buf, w, h, r.x, y, rgba);
        put_pixel(buf, w, h, x1, y, rgba);
    }
}

fn draw_centered_text(
    buf: &mut [u8],
    w: usize,
    r: PxRect,
    text: &str,
    rgba: [u8; 4],
    style: TextStyle,
) {
    if r.w <= 2 || r.h <= 2 || text.is_empty() {
        return;
    }
    let tw = measure_text_px(text, style);
    let tx = if tw < r.w - 4 {
        r.x + (r.w - tw) / 2
    } else {
        r.x + 2
    };
    let ty = r.y + (r.h - style.size_px.round() as i32) / 2;
    draw_text_rgba32(buf, w, tx, ty, text, rgba, style, r.x + r.w - 2);
}

/// Draws crisp 10x10 1px Segoe MDL2 Assets caption glyphs centered inside a 46x32px button
/// (`kind`: 0 = Minimize U+E921, 1 = Maximize U+E922, 2 = Close U+E8BB).
fn draw_mdl2_caption_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    btn: PxRect,
    kind: u8,
    fg: [u8; 4],
) {
    let x0 = btn.x + (btn.w - 10) / 2;
    let y0 = btn.y + (btn.h - 10) / 2;
    match kind {
        0 => {
            // Minimize: 10x1 horizontal stroke centered vertically.
            for dx in 0..10 {
                put_pixel(buf, w, h, x0 + dx, y0 + 5, fg);
            }
        }
        1 => {
            // Maximize: 10x10 1px hollow square.
            for dx in 0..10 {
                put_pixel(buf, w, h, x0 + dx, y0, fg);
                put_pixel(buf, w, h, x0 + dx, y0 + 9, fg);
            }
            for dy in 1..9 {
                put_pixel(buf, w, h, x0, y0 + dy, fg);
                put_pixel(buf, w, h, x0 + 9, y0 + dy, fg);
            }
        }
        _ => {
            // Close: 10x10 1px anti-aliased diagonal X.
            let fringe = [fg[0], fg[1], fg[2], 62];
            for d in 0..10 {
                let x1 = x0 + d;
                let x2 = x0 + 9 - d;
                let y = y0 + d;
                put_pixel(buf, w, h, x1, y, fg);
                put_pixel(buf, w, h, x2, y, fg);
                if d + 1 < 10 {
                    blend_pixel(buf, w, h, x1 + 1, y, fringe);
                    blend_pixel(buf, w, h, x2 - 1, y, fringe);
                }
                if d > 0 {
                    blend_pixel(buf, w, h, x1 - 1, y, fringe);
                    blend_pixel(buf, w, h, x2 + 1, y, fringe);
                }
            }
        }
    }
}

fn draw_win10_folder_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Back tab.
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 1,
            y: y + 2,
            w: 6,
            h: 2,
        },
        WIN10_FOLDER_TAB,
    );
    // Main golden folder body.
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 1,
            y: y + 4,
            w: 14,
            h: 10,
        },
        WIN10_FOLDER_FILL,
    );
    draw_rect_outline(
        buf,
        w,
        h,
        PxRect {
            x: x + 1,
            y: y + 4,
            w: 14,
            h: 10,
        },
        WIN10_FOLDER_EDGE,
    );
    // Win10 File Explorer blue stand/band accent at bottom center.
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 4,
            y: y + 12,
            w: 8,
            h: 2,
        },
        WIN10_ACTIVE_BORDER,
    );
}

fn draw_win10_file_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let sheet = PxRect {
        x: x + 2,
        y: y + 1,
        w: 11,
        h: 14,
    };
    fill_rect(buf, w, h, sheet, WIN10_SURFACE_BG);
    draw_rect_outline(buf, w, h, sheet, [0x8A, 0x8A, 0x8A, 0xFF]);
    // Folded top-right corner and text lines.
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 9,
            y: y + 2,
            w: 3,
            h: 3,
        },
        WIN10_DIVIDER,
    );
    for line in 0..3 {
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: x + 4,
                y: y + 6 + line * 3,
                w: 7,
                h: 1,
            },
            WIN10_CONTROL_BORDER,
        );
    }
}

fn draw_ribbon_command_glyph(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, active: bool) {
    let accent = if active {
        WIN10_ACTIVE_BORDER
    } else {
        [0x4C, 0x60, 0x7A, 0xFF]
    };
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 2,
            y: y + 1,
            w: 12,
            h: 14,
        },
        WIN10_SURFACE_BG,
    );
    draw_rect_outline(
        buf,
        w,
        h,
        PxRect {
            x: x + 2,
            y: y + 1,
            w: 12,
            h: 14,
        },
        accent,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 4,
            y: y + 4,
            w: 8,
            h: 2,
        },
        accent,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 4,
            y: y + 8,
            w: 8,
            h: 1,
        },
        WIN10_CONTROL_BORDER,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 4,
            y: y + 11,
            w: 6,
            h: 1,
        },
        WIN10_CONTROL_BORDER,
    );
}

fn draw_nav_arrow(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    dir: NavArrowDir,
    fg: [u8; 4],
) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    match dir {
        NavArrowDir::Left => {
            for dx in -4..=4 {
                put_pixel(buf, w, h, cx + dx, cy, fg);
            }
            for d in 1..=4 {
                put_pixel(buf, w, h, cx - 4 + d, cy - d, fg);
                put_pixel(buf, w, h, cx - 4 + d, cy + d, fg);
            }
        }
        NavArrowDir::Right => {
            for dx in -4..=4 {
                put_pixel(buf, w, h, cx + dx, cy, fg);
            }
            for d in 1..=4 {
                put_pixel(buf, w, h, cx + 4 - d, cy - d, fg);
                put_pixel(buf, w, h, cx + 4 - d, cy + d, fg);
            }
        }
        NavArrowDir::Up => {
            for dy in -4..=4 {
                put_pixel(buf, w, h, cx, cy + dy, fg);
            }
            for d in 1..=4 {
                put_pixel(buf, w, h, cx - d, cy - 4 + d, fg);
                put_pixel(buf, w, h, cx + d, cy - 4 + d, fg);
            }
        }
    }
}

fn draw_chevron_down(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, fg: [u8; 4]) {
    for d in 0..=3 {
        put_pixel(buf, w, h, x + d, y + d, fg);
        put_pixel(buf, w, h, x + 6 - d, y + d, fg);
    }
}

fn draw_chevron_up(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, fg: [u8; 4]) {
    for d in 0..=3 {
        put_pixel(buf, w, h, x + d, y + 3 - d, fg);
        put_pixel(buf, w, h, x + 6 - d, y + 3 - d, fg);
    }
}

fn draw_chevron_right(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, fg: [u8; 4]) {
    for d in 0..=3 {
        put_pixel(buf, w, h, x + d, y + d, fg);
        put_pixel(buf, w, h, x + d, y + 6 - d, fg);
    }
}

fn draw_refresh_glyph(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, fg: [u8; 4]) {
    // Open circular arrow (10x10).
    for dx in 2..=7 {
        put_pixel(buf, w, h, x + dx, y + 1, fg);
        put_pixel(buf, w, h, x + dx, y + 8, fg);
    }
    for dy in 2..=7 {
        put_pixel(buf, w, h, x + 1, y + dy, fg);
    }
    for dy in 5..=7 {
        put_pixel(buf, w, h, x + 8, y + dy, fg);
    }
    // Arrowhead at top-right.
    put_pixel(buf, w, h, x + 7, y + 2, fg);
    put_pixel(buf, w, h, x + 8, y + 1, fg);
    put_pixel(buf, w, h, x + 8, y + 2, fg);
    put_pixel(buf, w, h, x + 8, y + 3, fg);
}

fn draw_search_magnifier(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, fg: [u8; 4]) {
    // Crisp 7x7 lens circle + 4px diagonal handle (12x12 total).
    for dx in 2..=5 {
        put_pixel(buf, w, h, x + dx, y + 1, fg);
        put_pixel(buf, w, h, x + dx, y + 6, fg);
    }
    for dy in 2..=5 {
        put_pixel(buf, w, h, x + 1, y + dy, fg);
        put_pixel(buf, w, h, x + 6, y + dy, fg);
    }
    for d in 0..4 {
        put_pixel(buf, w, h, x + 6 + d, y + 6 + d, fg);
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

    fn pixel_at(rgba: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
        let idx = (y * width + x) * 4;
        [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
    }

    #[test]
    fn win10_fluent_titlebar_and_1px_accent_border_pixels() {
        let mut exp = Win10ExplorerRecomp::new();
        let w = 960usize;
        let h = 640usize;
        exp.wm_size(w as i32, h as i32);
        let rgba = exp.render_rgba32(w as u32, h as u32);

        // Crisp 1px #0078D7 active border on all four outer edges.
        assert_eq!(pixel_at(&rgba, w, 0, 0), WIN10_ACTIVE_BORDER);
        assert_eq!(pixel_at(&rgba, w, w / 2, 0), WIN10_ACTIVE_BORDER);
        assert_eq!(pixel_at(&rgba, w, w - 1, 0), WIN10_ACTIVE_BORDER);
        assert_eq!(pixel_at(&rgba, w, 0, h / 2), WIN10_ACTIVE_BORDER);
        assert_eq!(pixel_at(&rgba, w, w - 1, h / 2), WIN10_ACTIVE_BORDER);
        assert_eq!(pixel_at(&rgba, w, w / 2, h - 1), WIN10_ACTIVE_BORDER);

        // 32px #FFFFFF active titlebar interior (y = 1..32).
        let qat = exp
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_QAT_BAR)
            .expect("IDC_QAT_BAR present");
        assert_eq!(qat.rect.y, 0);
        assert_eq!(qat.rect.h, 32);
        // White background pixels in top and bottom rows of the 32px titlebar.
        assert_eq!(pixel_at(&rgba, w, w / 2, 2), WIN10_TITLEBAR_BG);
        assert_eq!(pixel_at(&rgba, w, w / 2, 30), WIN10_TITLEBAR_BG);

        // File tab directly below the 32px titlebar is #0078D7 accent blue.
        assert_eq!(pixel_at(&rgba, w, 10, 40), WIN10_FILE_BTN_BG);
    }

    #[test]
    fn win10_fluent_46x32_mdl2_caption_buttons_geometry_and_glyphs() {
        let mut exp = Win10ExplorerRecomp::new();
        let w = 960usize;
        let h = 640usize;
        exp.wm_size(w as i32, h as i32);
        let layout = exp.compute_layout(w as i32, h as i32);

        assert_eq!(
            layout.min_btn_rect,
            PxRect {
                x: (w as i32) - 46 * 3,
                y: 0,
                w: 46,
                h: 32
            }
        );
        assert_eq!(
            layout.max_btn_rect,
            PxRect {
                x: (w as i32) - 46 * 2,
                y: 0,
                w: 46,
                h: 32
            }
        );
        assert_eq!(
            layout.close_btn_rect,
            PxRect {
                x: (w as i32) - 46,
                y: 0,
                w: 46,
                h: 32
            }
        );

        let rgba = exp.render_rgba32(w as u32, h as u32);

        // Minimize glyph: 10px horizontal black bar centered at y0 + 5 = 16.
        let min_x0 = (layout.min_btn_rect.x + (46 - 10) / 2) as usize;
        let min_y = (layout.min_btn_rect.y + (32 - 10) / 2 + 5) as usize;
        for dx in 0..10 {
            assert_eq!(pixel_at(&rgba, w, min_x0 + dx, min_y), WIN10_TEXT_PRIMARY);
        }
        assert_eq!(pixel_at(&rgba, w, min_x0 + 5, min_y - 3), WIN10_TITLEBAR_BG);

        // Maximize glyph: 10x10 hollow black square (perimeter black, center white).
        let max_x0 = (layout.max_btn_rect.x + (46 - 10) / 2) as usize;
        let max_y0 = (layout.max_btn_rect.y + (32 - 10) / 2) as usize;
        assert_eq!(pixel_at(&rgba, w, max_x0, max_y0), WIN10_TEXT_PRIMARY);
        assert_eq!(pixel_at(&rgba, w, max_x0 + 9, max_y0 + 9), WIN10_TEXT_PRIMARY);
        assert_eq!(pixel_at(&rgba, w, max_x0 + 5, max_y0 + 5), WIN10_TITLEBAR_BG);

        // Close glyph: 10x10 diagonal X (both diagonals black at corners and center).
        let cls_x0 = (layout.close_btn_rect.x + (46 - 10) / 2) as usize;
        let cls_y0 = (layout.close_btn_rect.y + (32 - 10) / 2) as usize;
        assert_eq!(pixel_at(&rgba, w, cls_x0, cls_y0), WIN10_TEXT_PRIMARY);
        assert_eq!(pixel_at(&rgba, w, cls_x0 + 9, cls_y0), WIN10_TEXT_PRIMARY);
        assert_eq!(pixel_at(&rgba, w, cls_x0, cls_y0 + 9), WIN10_TEXT_PRIMARY);
        assert_eq!(pixel_at(&rgba, w, cls_x0 + 9, cls_y0 + 9), WIN10_TEXT_PRIMARY);
        assert_eq!(pixel_at(&rgba, w, cls_x0 + 4, cls_y0 + 4), WIN10_TEXT_PRIMARY);
    }

    #[test]
    fn win10_fluent_centered_search_box_geometry_and_rendering() {
        let mut exp = Win10ExplorerRecomp::new();
        let w = 960usize;
        let h = 640usize;
        exp.wm_size(w as i32, h as i32);
        let layout = exp.compute_layout(w as i32, h as i32);

        // Search box is vertically centered inside the 36px address/search toolbar strip.
        let top_pad = layout.search_rect.y - layout.addr_strip_rect.y;
        let bottom_pad = (layout.addr_strip_rect.y + layout.addr_strip_rect.h)
            - (layout.search_rect.y + layout.search_rect.h);
        assert_eq!(top_pad, bottom_pad);
        assert_eq!(layout.search_rect.h, WIN10_ADDR_INPUT_H);

        // Search box HWND rect matches computed layout.
        let search_ctrl = exp
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_SEARCH_BOX)
            .expect("IDC_SEARCH_BOX present");
        assert_eq!(search_ctrl.rect, layout.search_rect);

        // Verify 1px crisp #D9D9D9 border and centered magnifier/text ink inside Search box.
        let rgba = exp.render_rgba32(w as u32, h as u32);
        let sr = layout.search_rect;
        assert_eq!(
            pixel_at(&rgba, w, (sr.x + sr.w / 2) as usize, sr.y as usize),
            WIN10_CONTROL_BORDER
        );
        assert_eq!(
            pixel_at(
                &rgba,
                w,
                (sr.x + sr.w / 2) as usize,
                (sr.y + sr.h - 1) as usize
            ),
            WIN10_CONTROL_BORDER
        );

        let mut ink_xs = Vec::new();
        for y in (sr.y + 1)..(sr.y + sr.h - 1) {
            for x in (sr.x + 1)..(sr.x + sr.w - 1) {
                if pixel_at(&rgba, w, x as usize, y as usize) != WIN10_SURFACE_BG {
                    ink_xs.push(x);
                }
            }
        }
        assert!(
            !ink_xs.is_empty(),
            "search box must render centered magnifier and placeholder text"
        );
        let min_x = *ink_xs.iter().min().unwrap();
        let max_x = *ink_xs.iter().max().unwrap();
        let left_margin = min_x - sr.x;
        let right_margin = (sr.x + sr.w - 1) - max_x;
        assert!(
            (left_margin - right_margin).abs() <= 14,
            "search box content should be horizontally centered (left={left_margin}, right={right_margin})"
        );
    }

    #[test]
    fn win10_fluent_modal_dialog_has_32px_titlebar_and_accent_border() {
        let mut exp = Win10ExplorerRecomp::new();
        assert!(exp.wm_command(CMD_FOLDER_OPTIONS));
        let w = 460usize;
        let h = 420usize;
        let rgba = exp.render_rgba32(w as u32, h as u32);
        assert_eq!(rgba.len(), w * h * 4);
        assert_eq!(pixel_at(&rgba, w, 0, 0), WIN10_ACTIVE_BORDER);
        assert_eq!(pixel_at(&rgba, w, w - 1, h - 1), WIN10_ACTIVE_BORDER);
        assert_eq!(pixel_at(&rgba, w, w / 2, 4), WIN10_TITLEBAR_BG);
    }
}
