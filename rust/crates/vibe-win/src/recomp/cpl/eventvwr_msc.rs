//! Reassembled Windows `eventvwr.msc` (Event Viewer MMC Snap-In, `els.dll`).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_EVENTVWR_CONSOLE`,
//! `DLG_EVENT_PROPERTIES`, `DLG_LOG_PROPERTIES_GENERAL`,
//! `DLG_LOG_PROPERTIES_FILTER`, `DLG_FIND_EVENT`, `DLG_CLEAR_LOG_CONFIRM`),
//! `RecompControlSpec` arrays with exact DLU geometry, `RT_MENU` hierarchies
//! (`MENU_EVENTVWR_MAIN`, `MENU_EVENTVWR_CONTEXT`), and `RT_ACCELERATOR`
//! entries (`ACCEL_EVENTVWR`) matching Windows XP SP3 `eventvwr.msc` /
//! `els.dll`.
//!
//! `EventvwrMscRecomp` drives live `crate::recomp::RecompDialogTree::from_spec`
//! trees in exact `DLGTEMPLATE` HWND order, implements Win32 `WM_COMMAND`,
//! `WM_NOTIFY`, `WM_SIZE`, `WM_INITDIALOG`, and `WM_CLOSE` dispatch, manages
//! Application/Security/System event logs, filtering, sorting, searching,
//! Event Properties navigation (with Bytes/Words hex dump and clipboard copy),
//! log retention settings, and Clear Log confirmation, and renders RGBA32
//! frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (NT 5.1 eventvwr.msc / els.dll)
// ============================================================================

pub const PE_FILE_NAME: &str = "eventvwr.msc";
pub const PE_SNAPIN_DLL: &str = "els.dll";
pub const PE_SNAPIN_CLSID: &str = "{975797FC-4E2A-11D0-B702-00C04FD8DBF7}";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_DIALOG_COUNT: usize = 6;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 7;

// Dialog resource IDs (els.dll / eventvwr.msc)
pub const IDD_EVENTVWR_CONSOLE: u32 = 1000;
pub const IDD_EVENT_PROPERTIES: u32 = 101;
pub const IDD_LOG_PROPERTIES_GENERAL: u32 = 102;
pub const IDD_LOG_PROPERTIES_FILTER: u32 = 103;
pub const IDD_FIND_EVENT: u32 = 104;
pub const IDD_CLEAR_LOG_CONFIRM: u32 = 105;

// Menu resource IDs
pub const IDR_EVENTVWR_MAIN_MENU: u32 = 2000;
pub const IDR_EVENTVWR_CONTEXT_MENU: u32 = 2001;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;
pub const IDHELP: u32 = 9;
pub const IDAPPLY: u32 = 12321;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main Event Viewer MMC console controls (IDD_EVENTVWR_CONSOLE)
pub const IDC_EV_BTN_REFRESH: u32 = 1001;
pub const IDC_EV_BTN_PROPERTIES: u32 = 1002;
pub const IDC_EV_BTN_FILTER: u32 = 1003;
pub const IDC_EV_BTN_CLEAR: u32 = 1004;
pub const IDC_EV_BTN_SAVE: u32 = 1005;
pub const IDC_EV_BTN_FIND: u32 = 1006;
pub const IDC_EV_SCOPE_TREE: u32 = 1007;
pub const IDC_EV_EVENT_LIST: u32 = 1008;
pub const IDC_EV_STATUSBAR: u32 = 1009;

// Event Properties modal controls (IDD_EVENT_PROPERTIES)
pub const IDC_EV_PROP_DATE: u32 = 1101;
pub const IDC_EV_PROP_TIME: u32 = 1102;
pub const IDC_EV_PROP_TYPE: u32 = 1103;
pub const IDC_EV_PROP_USER: u32 = 1104;
pub const IDC_EV_PROP_COMPUTER: u32 = 1105;
pub const IDC_EV_PROP_SOURCE: u32 = 1106;
pub const IDC_EV_PROP_CATEGORY: u32 = 1107;
pub const IDC_EV_PROP_EVENT_ID: u32 = 1108;
pub const IDC_EV_PROP_PREV: u32 = 1109;
pub const IDC_EV_PROP_NEXT: u32 = 1110;
pub const IDC_EV_PROP_COPY: u32 = 1111;
pub const IDC_EV_PROP_DESCRIPTION: u32 = 1112;
pub const IDC_EV_PROP_BYTES_RADIO: u32 = 1113;
pub const IDC_EV_PROP_WORDS_RADIO: u32 = 1114;
pub const IDC_EV_PROP_DATA: u32 = 1115;

// Log Properties: General tab controls (IDD_LOG_PROPERTIES_GENERAL)
pub const IDC_LOG_DISPLAY_NAME: u32 = 1201;
pub const IDC_LOG_FILE_PATH: u32 = 1202;
pub const IDC_LOG_SIZE: u32 = 1203;
pub const IDC_LOG_CREATED: u32 = 1204;
pub const IDC_LOG_MODIFIED: u32 = 1205;
pub const IDC_LOG_ACCESSED: u32 = 1206;
pub const IDC_LOG_MAX_SIZE: u32 = 1207;
pub const IDC_LOG_OVERWRITE_AS_NEEDED: u32 = 1208;
pub const IDC_LOG_OVERWRITE_OLDER: u32 = 1209;
pub const IDC_LOG_OVERWRITE_DAYS: u32 = 1210;
pub const IDC_LOG_DO_NOT_OVERWRITE: u32 = 1211;
pub const IDC_LOG_LOW_SPEED: u32 = 1212;
pub const IDC_LOG_RESTORE_DEFAULTS: u32 = 1213;
pub const IDC_LOG_CLEAR_BTN: u32 = 1214;
pub const IDC_TAB_FILTER: u32 = 1215;

// Log Properties: Filter tab controls (IDD_LOG_PROPERTIES_FILTER)
pub const IDC_FLT_INFORMATION: u32 = 1301;
pub const IDC_FLT_WARNING: u32 = 1302;
pub const IDC_FLT_ERROR: u32 = 1303;
pub const IDC_FLT_SUCCESS_AUDIT: u32 = 1304;
pub const IDC_FLT_FAILURE_AUDIT: u32 = 1305;
pub const IDC_FLT_SOURCE: u32 = 1306;
pub const IDC_FLT_CATEGORY: u32 = 1307;
pub const IDC_FLT_EVENT_ID: u32 = 1308;
pub const IDC_FLT_USER: u32 = 1309;
pub const IDC_FLT_COMPUTER: u32 = 1310;
pub const IDC_FLT_FROM_MODE: u32 = 1311;
pub const IDC_FLT_TO_MODE: u32 = 1312;
pub const IDC_FLT_RESTORE_DEFAULTS: u32 = 1313;
pub const IDC_TAB_GENERAL: u32 = 1314;

// Find Event dialog controls (IDD_FIND_EVENT)
pub const IDC_FIND_INFORMATION: u32 = 1401;
pub const IDC_FIND_WARNING: u32 = 1402;
pub const IDC_FIND_ERROR: u32 = 1403;
pub const IDC_FIND_SUCCESS_AUDIT: u32 = 1404;
pub const IDC_FIND_FAILURE_AUDIT: u32 = 1405;
pub const IDC_FIND_SOURCE: u32 = 1406;
pub const IDC_FIND_CATEGORY: u32 = 1407;
pub const IDC_FIND_EVENT_ID: u32 = 1408;
pub const IDC_FIND_USER: u32 = 1409;
pub const IDC_FIND_COMPUTER: u32 = 1410;
pub const IDC_FIND_DESCRIPTION: u32 = 1411;
pub const IDC_FIND_DIR_UP: u32 = 1412;
pub const IDC_FIND_DIR_DOWN: u32 = 1413;
pub const IDC_FIND_NEXT: u32 = 1414;
pub const IDC_FIND_CLEAR: u32 = 1415;

// Clear Log confirmation controls (IDD_CLEAR_LOG_CONFIRM)
pub const IDC_CLEAR_MSG: u32 = 1501;

// Menu & Accelerator command IDs
pub const IDM_FILE_OPTIONS: u32 = 42001;
pub const IDM_FILE_EXIT: u32 = 42002;
pub const IDM_ACTION_OPEN_LOG: u32 = 42010;
pub const IDM_ACTION_SAVE_LOG: u32 = 42011;
pub const IDM_ACTION_NEW_VIEW: u32 = 42012;
pub const IDM_ACTION_CLEAR_LOG: u32 = 42013;
pub const IDM_ACTION_EXPORT_LIST: u32 = 42014;
pub const IDM_ACTION_PROPERTIES: u32 = 42015;
pub const IDM_ACTION_LOG_PROPERTIES: u32 = 42016;
pub const IDM_VIEW_ALL_RECORDS: u32 = 42020;
pub const IDM_VIEW_FILTER: u32 = 42021;
pub const IDM_VIEW_NEWEST_FIRST: u32 = 42022;
pub const IDM_VIEW_OLDEST_FIRST: u32 = 42023;
pub const IDM_VIEW_FIND: u32 = 42024;
pub const IDM_VIEW_REFRESH: u32 = 42025;
pub const IDM_HELP_TOPICS: u32 = 42030;
pub const IDM_HELP_ABOUT: u32 = 42031;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;

// Win32 Notification codes
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const TVN_SELCHANGED: i32 = -402;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;

// Win32 Window & Control Styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SHELLFONT: u32 = 0x0000_0048;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;
pub const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;

pub const SS_LEFT: u32 = 0x0000_0000;

pub const ES_LEFT: u32 = 0x0000_0000;
pub const ES_MULTILINE: u32 = 0x0000_0004;
pub const ES_AUTOVSCROLL: u32 = 0x0000_0040;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;
pub const ES_READONLY: u32 = 0x0000_0800;
pub const ES_NUMBER: u32 = 0x0000_2000;

pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

pub const TVS_HASBUTTONS: u32 = 0x0000_0001;
pub const TVS_HASLINES: u32 = 0x0000_0002;
pub const TVS_LINESATROOT: u32 = 0x0000_0004;
pub const TVS_SHOWSELALWAYS: u32 = 0x0000_0020;

// Menu flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes
pub const VK_RETURN: u16 = 0x0D;
pub const VK_F1: u16 = 0x70;
pub const VK_F5: u16 = 0x74;

// Windows XP Luna dialog face background color (#ECE9D8)
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry)
// ============================================================================

pub const CONTROLS_EVENTVWR_CONSOLE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_EV_BTN_REFRESH,
        class_name: "BUTTON",
        text: "Re&fresh",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EV_BTN_PROPERTIES,
        class_name: "BUTTON",
        text: "&Properties",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 61,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EV_BTN_FILTER,
        class_name: "BUTTON",
        text: "F&ilter...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 119,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EV_BTN_CLEAR,
        class_name: "BUTTON",
        text: "&Clear Log",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 173,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EV_BTN_SAVE,
        class_name: "BUTTON",
        text: "&Save Log...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 231,
        y: 6,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EV_BTN_FIND,
        class_name: "BUTTON",
        text: "Fi&nd...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 291,
        y: 6,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EV_SCOPE_TREE,
        class_name: "SysTreeView32",
        text: "Event Viewer (Local)",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | TVS_HASBUTTONS
            | TVS_HASLINES
            | TVS_LINESATROOT
            | TVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 25,
        cx: 112,
        cy: 232,
    },
    RecompControlSpec {
        id: IDC_EV_EVENT_LIST,
        class_name: "SysListView32",
        text: "Events",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | WS_VSCROLL
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 123,
        y: 25,
        cx: 342,
        cy: 232,
    },
    RecompControlSpec {
        id: IDC_EV_STATUSBAR,
        class_name: "STATIC",
        text: "Application: 8 event(s)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 261,
        cx: 458,
        cy: 10,
    },
];

pub const DLG_EVENTVWR_CONSOLE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EVENTVWR_CONSOLE,
    title: "Event Viewer",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_CLIPSIBLINGS | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 472,
    cy: 276,
    controls: CONTROLS_EVENTVWR_CONSOLE,
};

pub const CONTROLS_EVENT_PROPERTIES: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Date:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 10,
        cx: 38,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_DATE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 49,
        y: 10,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Source:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 114,
        y: 10,
        cx: 34,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_SOURCE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 152,
        y: 10,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_PREV,
        class_name: "BUTTON",
        text: "&Up",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 223,
        y: 8,
        cx: 22,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Time:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 23,
        cx: 38,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_TIME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 49,
        y: 23,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Category:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 114,
        y: 23,
        cx: 34,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_CATEGORY,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 152,
        y: 23,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_NEXT,
        class_name: "BUTTON",
        text: "&Down",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 223,
        y: 27,
        cx: 22,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 36,
        cx: 38,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_TYPE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 49,
        y: 36,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Event ID:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 114,
        y: 36,
        cx: 34,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_EVENT_ID,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 152,
        y: 36,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_COPY,
        class_name: "BUTTON",
        text: "&Copy",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 223,
        y: 47,
        cx: 22,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "User:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 49,
        cx: 38,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_USER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 49,
        y: 49,
        cx: 169,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Computer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 62,
        cx: 38,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_COMPUTER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 49,
        y: 62,
        cx: 169,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Description:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 78,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_DESCRIPTION,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_VSCROLL
            | WS_TABSTOP
            | ES_MULTILINE
            | ES_AUTOVSCROLL
            | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 88,
        cx: 238,
        cy: 68,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Data:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 162,
        cx: 26,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_BYTES_RADIO,
        class_name: "BUTTON",
        text: "&Bytes",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 38,
        y: 161,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_WORDS_RADIO,
        class_name: "BUTTON",
        text: "&Words",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 82,
        y: 161,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EV_PROP_DATA,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_VSCROLL
            | WS_TABSTOP
            | ES_MULTILINE
            | ES_AUTOVSCROLL
            | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 173,
        cx: 238,
        cy: 48,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 87,
        y: 227,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 141,
        y: 227,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 227,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_EVENT_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EVENT_PROPERTIES,
    title: "Event Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 248,
    controls: CONTROLS_EVENT_PROPERTIES,
};

pub const CONTROLS_LOG_PROPERTIES_GENERAL: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Display name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 10,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_DISPLAY_NAME,
        class_name: "EDIT",
        text: "Application",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 66,
        y: 8,
        cx: 179,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Log name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 26,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_FILE_PATH,
        class_name: "EDIT",
        text: "%SystemRoot%\\System32\\Config\\AppEvent.Evt",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 66,
        y: 26,
        cx: 179,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 40,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_SIZE,
        class_name: "STATIC",
        text: "64.0 KB (65,536 bytes)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 66,
        y: 40,
        cx: 179,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Created:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 52,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_CREATED,
        class_name: "STATIC",
        text: "12/14/2026 08:00:00 AM",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 66,
        y: 52,
        cx: 179,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Modified:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 64,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_MODIFIED,
        class_name: "STATIC",
        text: "12/14/2026 01:45:12 PM",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 66,
        y: 64,
        cx: 179,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Accessed:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 76,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_ACCESSED,
        class_name: "STATIC",
        text: "12/14/2026 02:00:00 PM",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 66,
        y: 76,
        cx: 179,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Log size",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 90,
        cx: 238,
        cy: 78,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Maximum log size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 104,
        cx: 66,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_MAX_SIZE,
        class_name: "EDIT",
        text: "512",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 84,
        y: 102,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "kilobytes",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 136,
        y: 104,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "When maximum log size is reached:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 118,
        cx: 160,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_OVERWRITE_AS_NEEDED,
        class_name: "BUTTON",
        text: "&Overwrite events as needed",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 21,
        y: 129,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LOG_OVERWRITE_OLDER,
        class_name: "BUTTON",
        text: "O&verwrite events older than",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 21,
        y: 141,
        cx: 108,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LOG_OVERWRITE_DAYS,
        class_name: "EDIT",
        text: "7",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 132,
        y: 140,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "days",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 164,
        y: 142,
        cx: 24,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LOG_DO_NOT_OVERWRITE,
        class_name: "BUTTON",
        text: "Do &not overwrite events (clear log manually)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 21,
        y: 154,
        cx: 184,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LOG_LOW_SPEED,
        class_name: "BUTTON",
        text: "&Using a low-speed connection",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 173,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LOG_RESTORE_DEFAULTS,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 130,
        y: 171,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_LOG_CLEAR_BTN,
        class_name: "BUTTON",
        text: "&Clear Log",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 171,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TAB_FILTER,
        class_name: "BUTTON",
        text: "&Filter >>",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 197,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 87,
        y: 197,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 141,
        y: 197,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDAPPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 197,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_LOG_PROPERTIES_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LOG_PROPERTIES_GENERAL,
    title: "Application Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: CONTROLS_LOG_PROPERTIES_GENERAL,
};

pub const CONTROLS_LOG_PROPERTIES_FILTER: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Event types",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 46,
    },
    RecompControlSpec {
        id: IDC_FLT_INFORMATION,
        class_name: "BUTTON",
        text: "&Information",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 19,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FLT_WARNING,
        class_name: "BUTTON",
        text: "&Warning",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 31,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FLT_ERROR,
        class_name: "BUTTON",
        text: "&Error",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 42,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FLT_SUCCESS_AUDIT,
        class_name: "BUTTON",
        text: "&Success audit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 118,
        y: 19,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FLT_FAILURE_AUDIT,
        class_name: "BUTTON",
        text: "&Failure audit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 118,
        y: 31,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Event &source:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 60,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FLT_SOURCE,
        class_name: "COMBOBOX",
        text: "(All)",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 68,
        y: 58,
        cx: 177,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "C&ategory:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 77,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FLT_CATEGORY,
        class_name: "COMBOBOX",
        text: "(All)",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 68,
        y: 75,
        cx: 177,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "E&vent ID:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 94,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FLT_EVENT_ID,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 92,
        cx: 70,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&User:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 110,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FLT_USER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 108,
        cx: 177,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "C&omputer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 126,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FLT_COMPUTER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 124,
        cx: 177,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&From:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 143,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FLT_FROM_MODE,
        class_name: "COMBOBOX",
        text: "First event",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 68,
        y: 141,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&To:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 160,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FLT_TO_MODE,
        class_name: "COMBOBOX",
        text: "Last event",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 68,
        y: 158,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FLT_RESTORE_DEFAULTS,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 175,
        y: 158,
        cx: 70,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TAB_GENERAL,
        class_name: "BUTTON",
        text: "<< &General",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 197,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 87,
        y: 197,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 141,
        y: 197,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDAPPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 197,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_LOG_PROPERTIES_FILTER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LOG_PROPERTIES_FILTER,
    title: "Filter",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: CONTROLS_LOG_PROPERTIES_FILTER,
};

pub const CONTROLS_FIND_EVENT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Event types",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 176,
        cy: 46,
    },
    RecompControlSpec {
        id: IDC_FIND_INFORMATION,
        class_name: "BUTTON",
        text: "&Information",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 19,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_WARNING,
        class_name: "BUTTON",
        text: "&Warning",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 30,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_ERROR,
        class_name: "BUTTON",
        text: "&Error",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 41,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_SUCCESS_AUDIT,
        class_name: "BUTTON",
        text: "&Success audit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 92,
        y: 19,
        cx: 76,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_FAILURE_AUDIT,
        class_name: "BUTTON",
        text: "&Failure audit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 92,
        y: 30,
        cx: 76,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_NEXT,
        class_name: "BUTTON",
        text: "&Find Next",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 191,
        y: 10,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FIND_CLEAR,
        class_name: "BUTTON",
        text: "C&lear",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 191,
        y: 28,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 191,
        y: 46,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Event &source:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 62,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FIND_SOURCE,
        class_name: "COMBOBOX",
        text: "(All)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 68,
        y: 60,
        cx: 115,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "C&ategory:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 79,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FIND_CATEGORY,
        class_name: "COMBOBOX",
        text: "(All)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 68,
        y: 77,
        cx: 115,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "E&vent ID:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 96,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FIND_EVENT_ID,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 94,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&User:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 112,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FIND_USER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 110,
        cx: 115,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "C&omputer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 128,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FIND_COMPUTER,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 126,
        cx: 115,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Description:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 144,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_FIND_DESCRIPTION,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 142,
        cx: 115,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Direction",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 191,
        y: 72,
        cx: 54,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_FIND_DIR_UP,
        class_name: "BUTTON",
        text: "&Up",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 198,
        y: 85,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_DIR_DOWN,
        class_name: "BUTTON",
        text: "&Down",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 198,
        y: 99,
        cx: 40,
        cy: 10,
    },
];

pub const DLG_FIND_EVENT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FIND_EVENT,
    title: "Find in local Application",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 164,
    controls: CONTROLS_FIND_EVENT,
};

pub const CONTROLS_CLEAR_LOG_CONFIRM: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CLEAR_MSG,
        class_name: "STATIC",
        text: "Do you want to save \"Application\" before clearing it?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 14,
        cx: 216,
        cy: 26,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 36,
        y: 56,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 95,
        y: 56,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 154,
        y: 56,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CLEAR_LOG_CONFIRM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLEAR_LOG_CONFIRM,
    title: "Event Viewer",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 80,
    controls: CONTROLS_CLEAR_LOG_CONFIRM,
};

/// All 6 embedded Win32 `RT_DIALOG` templates for `eventvwr.msc`.
pub const EVENTVWR_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_EVENTVWR_CONSOLE,
    &DLG_EVENT_PROPERTIES,
    &DLG_LOG_PROPERTIES_GENERAL,
    &DLG_LOG_PROPERTIES_FILTER,
    &DLG_FIND_EVENT,
    &DLG_CLEAR_LOG_CONFIRM,
];

// ============================================================================
// Authentic Win32 RT_MENU Trees & RT_ACCELERATOR Table
// ============================================================================

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_OPTIONS,
        flags: MF_STRING,
        text: "&Options...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EXIT,
        flags: MF_STRING,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_ACTION_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ACTION_OPEN_LOG,
        flags: MF_STRING,
        text: "&Open Log File...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_SAVE_LOG,
        flags: MF_STRING,
        text: "&Save Log File As...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_NEW_VIEW,
        flags: MF_STRING,
        text: "&New Log View",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_CLEAR_LOG,
        flags: MF_STRING,
        text: "&Clear all Events",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_REFRESH,
        flags: MF_STRING,
        text: "Re&fresh\tF5",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_EXPORT_LIST,
        flags: MF_STRING,
        text: "Export &List...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_PROPERTIES,
        flags: MF_STRING,
        text: "Pr&operties\tAlt+Enter",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_LOG_PROPERTIES,
        flags: MF_STRING,
        text: "&Log Properties...",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_ALL_RECORDS,
        flags: MF_STRING,
        text: "&All Records",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_FILTER,
        flags: MF_STRING,
        text: "&Filter...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_NEWEST_FIRST,
        flags: MF_STRING,
        text: "&Newest First",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_OLDEST_FIRST,
        flags: MF_STRING,
        text: "&Oldest First",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_FIND,
        flags: MF_STRING,
        text: "&Find...\tCtrl+F",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_REFRESH,
        flags: MF_STRING,
        text: "Re&fresh\tF5",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_TOPICS,
        flags: MF_STRING,
        text: "&Help Topics\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_ABOUT,
        flags: MF_STRING,
        text: "&About Microsoft Management Console...",
        children: &[],
    },
];

pub const MENU_EVENTVWR_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Action",
        children: MENU_ACTION_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_VIEW_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const MENU_EVENTVWR_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ACTION_PROPERTIES,
        flags: MF_STRING,
        text: "Pr&operties\tAlt+Enter",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_FILTER,
        flags: MF_STRING,
        text: "&Filter...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_FIND,
        flags: MF_STRING,
        text: "&Find...\tCtrl+F",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_CLEAR_LOG,
        flags: MF_STRING,
        text: "&Clear all Events",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_SAVE_LOG,
        flags: MF_STRING,
        text: "&Save Log File As...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_REFRESH,
        flags: MF_STRING,
        text: "Re&fresh\tF5",
        children: &[],
    },
];

pub const EVENTVWR_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDR_EVENTVWR_MAIN_MENU, MENU_EVENTVWR_MAIN),
    (IDR_EVENTVWR_CONTEXT_MENU, MENU_EVENTVWR_CONTEXT),
];

pub const ACCEL_EVENTVWR: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_VIEW_REFRESH as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RETURN,
        cmd: IDM_ACTION_PROPERTIES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'F' as u16,
        cmd: IDM_VIEW_FIND as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'L' as u16,
        cmd: IDM_VIEW_FILTER as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'S' as u16,
        cmd: IDM_ACTION_SAVE_LOG as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'E' as u16,
        cmd: IDM_ACTION_CLEAR_LOG as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
];

// ============================================================================
// Event Viewer Domain Model
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventLogKind {
    Application,
    Security,
    System,
}

impl EventLogKind {
    pub const ALL: [EventLogKind; 3] = [
        EventLogKind::Application,
        EventLogKind::Security,
        EventLogKind::System,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            EventLogKind::Application => "Application",
            EventLogKind::Security => "Security",
            EventLogKind::System => "System",
        }
    }

    pub const fn default_path(self) -> &'static str {
        match self {
            EventLogKind::Application => "%SystemRoot%\\System32\\Config\\AppEvent.Evt",
            EventLogKind::Security => "%SystemRoot%\\System32\\Config\\SecEvent.Evt",
            EventLogKind::System => "%SystemRoot%\\System32\\Config\\SysEvent.Evt",
        }
    }

    pub const fn from_scope_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(EventLogKind::Application),
            1 => Some(EventLogKind::Security),
            2 => Some(EventLogKind::System),
            _ => None,
        }
    }

    pub const fn scope_index(self) -> usize {
        match self {
            EventLogKind::Application => 0,
            EventLogKind::Security => 1,
            EventLogKind::System => 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventType {
    Information,
    Warning,
    Error,
    SuccessAudit,
    FailureAudit,
}

impl EventType {
    pub const fn as_str(self) -> &'static str {
        match self {
            EventType::Information => "Information",
            EventType::Warning => "Warning",
            EventType::Error => "Error",
            EventType::SuccessAudit => "Success Audit",
            EventType::FailureAudit => "Failure Audit",
        }
    }

    pub const fn badge_rgba(self) -> [u8; 4] {
        match self {
            EventType::Information => [0x24, 0x6B, 0xC4, 0xFF],
            EventType::Warning => [0xE0, 0xA8, 0x00, 0xFF],
            EventType::Error => [0xCC, 0x22, 0x22, 0xFF],
            EventType::SuccessAudit => [0xC8, 0x98, 0x20, 0xFF],
            EventType::FailureAudit => [0x99, 0x44, 0x22, 0xFF],
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EventRecord {
    pub record_number: u32,
    pub event_type: EventType,
    pub date: String,
    pub time: String,
    pub source: String,
    pub category: String,
    pub event_id: u32,
    pub user: String,
    pub computer: String,
    pub description: String,
    pub data: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverwritePolicy {
    OverwriteAsNeeded,
    OverwriteOlderThanDays(u32),
    DoNotOverwrite,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogSettings {
    pub display_name: String,
    pub file_path: String,
    pub max_size_kb: u32,
    pub overwrite_policy: OverwritePolicy,
    pub low_speed_connection: bool,
    pub created: String,
    pub modified: String,
    pub accessed: String,
}

impl LogSettings {
    pub fn default_for(kind: EventLogKind) -> Self {
        Self {
            display_name: kind.as_str().to_string(),
            file_path: kind.default_path().to_string(),
            max_size_kb: 512,
            overwrite_policy: OverwritePolicy::OverwriteOlderThanDays(7),
            low_speed_connection: false,
            created: "12/14/2026 08:00:00 AM".to_string(),
            modified: "12/14/2026 01:45:12 PM".to_string(),
            accessed: "12/14/2026 02:00:00 PM".to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EventFilter {
    pub information: bool,
    pub warning: bool,
    pub error: bool,
    pub success_audit: bool,
    pub failure_audit: bool,
    pub source: String,
    pub category: String,
    pub event_id: Option<u32>,
    pub user: String,
    pub computer: String,
}

impl Default for EventFilter {
    fn default() -> Self {
        Self {
            information: true,
            warning: true,
            error: true,
            success_audit: true,
            failure_audit: true,
            source: "(All)".to_string(),
            category: "(All)".to_string(),
            event_id: None,
            user: String::new(),
            computer: String::new(),
        }
    }
}

impl EventFilter {
    pub fn is_active(&self) -> bool {
        !(self.information
            && self.warning
            && self.error
            && self.success_audit
            && self.failure_audit
            && self.source == "(All)"
            && self.category == "(All)"
            && self.event_id.is_none()
            && self.user.is_empty()
            && self.computer.is_empty())
    }

    pub fn matches(&self, ev: &EventRecord) -> bool {
        let type_ok = match ev.event_type {
            EventType::Information => self.information,
            EventType::Warning => self.warning,
            EventType::Error => self.error,
            EventType::SuccessAudit => self.success_audit,
            EventType::FailureAudit => self.failure_audit,
        };
        if !type_ok {
            return false;
        }
        if self.source != "(All)" && !ev.source.eq_ignore_ascii_case(&self.source) {
            return false;
        }
        if self.category != "(All)" && !ev.category.eq_ignore_ascii_case(&self.category) {
            return false;
        }
        if let Some(id) = self.event_id {
            if ev.event_id != id {
                return false;
            }
        }
        if !self.user.is_empty()
            && !ev
                .user
                .to_ascii_lowercase()
                .contains(&self.user.to_ascii_lowercase())
        {
            return false;
        }
        if !self.computer.is_empty()
            && !ev
                .computer
                .to_ascii_lowercase()
                .contains(&self.computer.to_ascii_lowercase())
        {
            return false;
        }
        true
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FindCriteria {
    pub filter: EventFilter,
    pub description_substring: String,
    pub search_down: bool,
}

impl Default for FindCriteria {
    fn default() -> Self {
        Self {
            filter: EventFilter::default(),
            description_substring: String::new(),
            search_down: true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventSortOrder {
    NewestFirst,
    OldestFirst,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventDataDisplayMode {
    Bytes,
    Words,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventvwrActiveDialog {
    MainConsole,
    EventProperties,
    LogPropertiesGeneral,
    LogPropertiesFilter,
    FindEvent,
    ClearLogConfirm,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
    Closed,
}

#[derive(Clone, Debug)]
pub struct EventLogStore {
    pub kind: EventLogKind,
    pub settings: LogSettings,
    pub filter: EventFilter,
    pub records: Vec<EventRecord>,
    pub next_record_number: u32,
}

impl EventLogStore {
    pub fn new(kind: EventLogKind, records: Vec<EventRecord>) -> Self {
        let next_record_number = records
            .iter()
            .map(|r| r.record_number)
            .max()
            .unwrap_or(0)
            + 1;
        Self {
            kind,
            settings: LogSettings::default_for(kind),
            filter: EventFilter::default(),
            records,
            next_record_number,
        }
    }

    pub fn estimated_bytes(&self) -> usize {
        65536 + self.records.len() * 512
    }
}

// ============================================================================
// Helper Functions
// ============================================================================

pub const fn make_wparam(id: u16, notify_code: u16) -> usize {
    ((notify_code as usize) << 16) | (id as usize)
}

pub const fn make_lparam(low: u16, high: u16) -> isize {
    (((high as u32) << 16) | (low as u32)) as isize
}

pub const fn make_notify_lparam(code: i32, index: u16) -> isize {
    let lo = (code as i16) as u16;
    (((index as u32) << 16) | (lo as u32)) as isize
}

fn unpack_notify(lparam: isize) -> (i32, usize) {
    let raw = lparam as u32;
    let code = (raw & 0xFFFF) as u16 as i16 as i32;
    let index = ((raw >> 16) & 0xFFFF) as usize;
    (code, index)
}

/// Formats binary event payload bytes in authentic XP Event Properties hex/ASCII layout.
pub fn format_event_data(data: &[u8], mode: EventDataDisplayMode) -> String {
    if data.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for (row_idx, (offset, hex_part, ascii_part)) in
        format_event_data_rows(data, mode).into_iter().enumerate()
    {
        if row_idx > 0 {
            out.push_str("\r\n");
        }
        out.push_str(&offset);
        out.push_str(&hex_part);
        out.push_str(&ascii_part);
    }
    out
}

/// Splits binary event payload into `(offset_prefix, hex_columns, ascii_column)` rows
/// for both text formatting and crisp color-coded RGBA32 rendering.
fn format_event_data_rows(data: &[u8], mode: EventDataDisplayMode) -> Vec<(String, String, String)> {
    let mut rows = Vec::new();
    match mode {
        EventDataDisplayMode::Bytes => {
            for (row_idx, chunk) in data.chunks(8).enumerate() {
                let offset = format!("{:04x}: ", row_idx * 8);
                let mut hex_part = String::with_capacity(24);
                for b in chunk {
                    hex_part.push_str(&format!("{:02x} ", b));
                }
                for _ in chunk.len()..8 {
                    hex_part.push_str("   ");
                }
                let mut ascii_part = String::with_capacity(8);
                for &b in chunk {
                    let ch = if (0x20..=0x7E).contains(&b) {
                        b as char
                    } else {
                        '.'
                    };
                    ascii_part.push(ch);
                }
                rows.push((offset, hex_part, ascii_part));
            }
        }
        EventDataDisplayMode::Words => {
            for (row_idx, chunk) in data.chunks(16).enumerate() {
                let offset = format!("{:04x}: ", row_idx * 16);
                let mut hex_part = String::with_capacity(36);
                let mut byte_off = 0;
                while byte_off < chunk.len() {
                    let b0 = chunk[byte_off] as u32;
                    let b1 = *chunk.get(byte_off + 1).unwrap_or(&0) as u32;
                    let b2 = *chunk.get(byte_off + 2).unwrap_or(&0) as u32;
                    let b3 = *chunk.get(byte_off + 3).unwrap_or(&0) as u32;
                    let dword = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
                    if byte_off > 0 {
                        hex_part.push(' ');
                    }
                    hex_part.push_str(&format!("{:08x}", dword));
                    byte_off += 4;
                }
                rows.push((offset, hex_part, String::new()));
            }
        }
    }
    rows
}

fn seed_application_events() -> Vec<EventRecord> {
    vec![
        EventRecord {
            record_number: 1,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "08:01:12 AM".to_string(),
            source: "ESENT".to_string(),
            category: "General".to_string(),
            event_id: 100,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "wuauclt (412) The database engine 5.01.2600.5512 started.".to_string(),
            data: vec![0x45, 0x53, 0x45, 0x4E, 0x54, 0x00, 0x01, 0x00],
        },
        EventRecord {
            record_number: 2,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "08:04:40 AM".to_string(),
            source: "SceCli".to_string(),
            category: "None".to_string(),
            event_id: 1704,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Security policy in the Group policy objects has been applied successfully.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 3,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "09:15:03 AM".to_string(),
            source: "SecurityCenter".to_string(),
            category: "None".to_string(),
            event_id: 1800,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "The Windows Security Center Service has started.".to_string(),
            data: vec![0x00, 0x07, 0x00, 0x00],
        },
        EventRecord {
            record_number: 4,
            event_type: EventType::Warning,
            date: "12/14/2026".to_string(),
            time: "10:22:19 AM".to_string(),
            source: "Userenv".to_string(),
            category: "None".to_string(),
            event_id: 1517,
            user: "SYSTEM".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Windows saved user VIBEOS-XP\\Administrator registry while an application or service was still using the registry during log off.".to_string(),
            data: vec![0x05, 0x00, 0x00, 0x00, 0xED, 0x05, 0x00, 0x00],
        },
        EventRecord {
            record_number: 5,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "11:08:55 AM".to_string(),
            source: "MsiInstaller".to_string(),
            category: "None".to_string(),
            event_id: 11707,
            user: "Administrator".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Product: Windows Resource Kit Tools -- Installation operation completed successfully.".to_string(),
            data: vec![0x7B, 0x38, 0x41, 0x39, 0x30, 0x43, 0x32, 0x7D],
        },
        EventRecord {
            record_number: 6,
            event_type: EventType::Error,
            date: "12/14/2026".to_string(),
            time: "12:30:44 PM".to_string(),
            source: "Application Error".to_string(),
            category: "None".to_string(),
            event_id: 1000,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Faulting application sample.exe, version 1.0.0.0, faulting module ntdll.dll, version 5.1.2600.5512, fault address 0x00010f29.".to_string(),
            data: vec![
                0x41, 0x70, 0x70, 0x6C, 0x69, 0x63, 0x61, 0x74, 0x69, 0x6F, 0x6E, 0x20, 0x46,
                0x61, 0x69, 0x6C,
            ],
        },
        EventRecord {
            record_number: 7,
            event_type: EventType::Warning,
            date: "12/14/2026".to_string(),
            time: "01:12:08 PM".to_string(),
            source: "WinMgmt".to_string(),
            category: "None".to_string(),
            event_id: 5603,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "A provider, HiPerfCooker_v1, has been registered in the WMI namespace, Root\\WMI, to use the LocalSystem account.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 8,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "01:45:12 PM".to_string(),
            source: "EventSystem".to_string(),
            category: "None".to_string(),
            event_id: 4354,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "The COM+ Event System completed subscription synchronization for SENS.".to_string(),
            data: vec![0x02, 0x11, 0x00, 0x00],
        },
    ]
}

fn seed_security_events() -> Vec<EventRecord> {
    vec![
        EventRecord {
            record_number: 1,
            event_type: EventType::SuccessAudit,
            date: "12/14/2026".to_string(),
            time: "08:00:05 AM".to_string(),
            source: "Security".to_string(),
            category: "System Event".to_string(),
            event_id: 512,
            user: "SYSTEM".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Windows NT is starting up.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 2,
            event_type: EventType::SuccessAudit,
            date: "12/14/2026".to_string(),
            time: "08:02:14 AM".to_string(),
            source: "Security".to_string(),
            category: "Logon/Logoff".to_string(),
            event_id: 528,
            user: "Administrator".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Successful Logon: User Name: Administrator, Domain: VIBEOS-XP, Logon Type: 2 (Interactive).".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 3,
            event_type: EventType::SuccessAudit,
            date: "12/14/2026".to_string(),
            time: "08:02:15 AM".to_string(),
            source: "Security".to_string(),
            category: "Privilege Use".to_string(),
            event_id: 576,
            user: "Administrator".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Special privileges assigned to new logon: SeSecurityPrivilege, SeBackupPrivilege, SeRestorePrivilege, SeDebugPrivilege.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 4,
            event_type: EventType::FailureAudit,
            date: "12/14/2026".to_string(),
            time: "11:41:27 AM".to_string(),
            source: "Security".to_string(),
            category: "Logon/Logoff".to_string(),
            event_id: 529,
            user: "SYSTEM".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Logon Failure: Unknown user name or bad password. User Name: Guest, Logon Type: 3.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 5,
            event_type: EventType::SuccessAudit,
            date: "12/14/2026".to_string(),
            time: "12:10:00 PM".to_string(),
            source: "Security".to_string(),
            category: "Policy Change".to_string(),
            event_id: 612,
            user: "SYSTEM".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Audit Policy Change: Logon events and Account Logon events auditing enabled.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 6,
            event_type: EventType::SuccessAudit,
            date: "12/14/2026".to_string(),
            time: "01:30:11 PM".to_string(),
            source: "Security".to_string(),
            category: "Logon/Logoff".to_string(),
            event_id: 538,
            user: "Administrator".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "User Logoff: User Name: Administrator, Domain: VIBEOS-XP, Logon Type: 3.".to_string(),
            data: Vec::new(),
        },
    ]
}

fn seed_system_events() -> Vec<EventRecord> {
    vec![
        EventRecord {
            record_number: 1,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "08:00:02 AM".to_string(),
            source: "EventLog".to_string(),
            category: "None".to_string(),
            event_id: 6009,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Microsoft (R) Windows (R) 5.01. 2600 Service Pack 3 Uniprocessor Free.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 2,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "08:00:03 AM".to_string(),
            source: "EventLog".to_string(),
            category: "None".to_string(),
            event_id: 6005,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "The Event log service was started.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 3,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "08:00:18 AM".to_string(),
            source: "Service Control Manager".to_string(),
            category: "None".to_string(),
            event_id: 7036,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "The Print Spooler service entered the running state.".to_string(),
            data: vec![0x53, 0x70, 0x6F, 0x6F, 0x6C, 0x65, 0x72, 0x00],
        },
        EventRecord {
            record_number: 4,
            event_type: EventType::Warning,
            date: "12/14/2026".to_string(),
            time: "08:01:09 AM".to_string(),
            source: "Dhcp".to_string(),
            category: "None".to_string(),
            event_id: 1003,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "Your computer was not able to renew its address from the network (from the DHCP Server) for the Network Card with network address 000C29A1B2C3.".to_string(),
            data: vec![0x79, 0x00, 0x00, 0x00],
        },
        EventRecord {
            record_number: 5,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "08:01:20 AM".to_string(),
            source: "Tcpip".to_string(),
            category: "None".to_string(),
            event_id: 4201,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "The system detected that network adapter \\DEVICE\\TCPIP_{A1B2C3D4} was connected to the network.".to_string(),
            data: vec![0x00, 0x00, 0x04, 0x00, 0x02, 0x00, 0x54, 0x00],
        },
        EventRecord {
            record_number: 6,
            event_type: EventType::Error,
            date: "12/14/2026".to_string(),
            time: "10:15:32 AM".to_string(),
            source: "Disk".to_string(),
            category: "None".to_string(),
            event_id: 11,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "The driver detected a controller error on \\Device\\Harddisk0\\D.".to_string(),
            data: vec![0x03, 0x00, 0x68, 0x00, 0x01, 0x00, 0x00, 0x00],
        },
        EventRecord {
            record_number: 7,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "12:00:01 PM".to_string(),
            source: "W32Time".to_string(),
            category: "None".to_string(),
            event_id: 35,
            user: "N/A".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "The time service is now synchronizing the system time with the time source time.windows.com.".to_string(),
            data: Vec::new(),
        },
        EventRecord {
            record_number: 8,
            event_type: EventType::Information,
            date: "12/14/2026".to_string(),
            time: "01:40:00 PM".to_string(),
            source: "Service Control Manager".to_string(),
            category: "None".to_string(),
            event_id: 7035,
            user: "Administrator".to_string(),
            computer: "VIBEOS-XP".to_string(),
            description: "The Windows Management Instrumentation service was successfully sent a start control.".to_string(),
            data: Vec::new(),
        },
    ]
}

// ============================================================================
// Live Event Viewer State Machine (EventvwrMscRecomp)
// ============================================================================

#[derive(Clone, Debug)]
pub struct EventvwrMscRecomp {
    pub active_dialog: EventvwrActiveDialog,
    pub dialog_tree: RecompDialogTree,
    pub base_hwnd: u32,
    pub base_units: DialogBaseUnits,
    pub logs: [EventLogStore; 3],
    pub active_log: EventLogKind,
    pub selected_visible_index: usize,
    pub sort_order: EventSortOrder,
    pub data_display_mode: EventDataDisplayMode,
    pub draft_settings: LogSettings,
    pub draft_filter: EventFilter,
    pub find_criteria: FindCriteria,
    pub clipboard_text: String,
    pub saved_archives: Vec<String>,
    pub exported_lists: Vec<String>,
    pub refresh_count: u32,
    pub clear_count: u32,
    pub status_message: String,
    pub last_error: String,
    pub closed: bool,
}

impl Default for EventvwrMscRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl EventvwrMscRecomp {
    pub fn new() -> Self {
        let base_hwnd = 0x0007_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let dialog_tree = RecompDialogTree::from_spec(&DLG_EVENTVWR_CONSOLE, base_hwnd, base_units);
        let logs = [
            EventLogStore::new(EventLogKind::Application, seed_application_events()),
            EventLogStore::new(EventLogKind::Security, seed_security_events()),
            EventLogStore::new(EventLogKind::System, seed_system_events()),
        ];
        let draft_settings = logs[0].settings.clone();
        let draft_filter = logs[0].filter.clone();
        let mut state = Self {
            active_dialog: EventvwrActiveDialog::MainConsole,
            dialog_tree,
            base_hwnd,
            base_units,
            logs,
            active_log: EventLogKind::Application,
            selected_visible_index: 0,
            sort_order: EventSortOrder::NewestFirst,
            data_display_mode: EventDataDisplayMode::Bytes,
            draft_settings,
            draft_filter,
            find_criteria: FindCriteria::default(),
            clipboard_text: String::new(),
            saved_archives: Vec::new(),
            exported_lists: Vec::new(),
            refresh_count: 0,
            clear_count: 0,
            status_message: String::new(),
            last_error: String::new(),
            closed: false,
        };
        state.sync_active_dialog_controls();
        state
    }

    pub fn current_log(&self) -> &EventLogStore {
        &self.logs[self.active_log.scope_index()]
    }

    pub fn current_log_mut(&mut self) -> &mut EventLogStore {
        &mut self.logs[self.active_log.scope_index()]
    }

    pub fn log_store(&self, kind: EventLogKind) -> &EventLogStore {
        &self.logs[kind.scope_index()]
    }

    /// Returns filtered and sorted event indices into `current_log().records`.
    pub fn visible_record_indices(&self) -> Vec<usize> {
        let store = self.current_log();
        let mut indices: Vec<usize> = store
            .records
            .iter()
            .enumerate()
            .filter(|(_, ev)| store.filter.matches(ev))
            .map(|(idx, _)| idx)
            .collect();
        match self.sort_order {
            EventSortOrder::NewestFirst => {
                indices.sort_by(|&a, &b| {
                    store.records[b]
                        .record_number
                        .cmp(&store.records[a].record_number)
                });
            }
            EventSortOrder::OldestFirst => {
                indices.sort_by(|&a, &b| {
                    store.records[a]
                        .record_number
                        .cmp(&store.records[b].record_number)
                });
            }
        }
        indices
    }

    pub fn visible_events(&self) -> Vec<&EventRecord> {
        let store = self.current_log();
        self.visible_record_indices()
            .into_iter()
            .map(|idx| &store.records[idx])
            .collect()
    }

    pub fn selected_event(&self) -> Option<&EventRecord> {
        let indices = self.visible_record_indices();
        let rec_idx = *indices.get(self.selected_visible_index)?;
        self.current_log().records.get(rec_idx)
    }

    pub fn select_log(&mut self, kind: EventLogKind) {
        self.active_log = kind;
        self.selected_visible_index = 0;
        self.last_error.clear();
        self.sync_active_dialog_controls();
    }

    pub fn distinct_sources(&self) -> Vec<String> {
        let mut sources = vec!["(All)".to_string()];
        for ev in &self.current_log().records {
            if !sources.iter().any(|s| s.eq_ignore_ascii_case(&ev.source)) {
                sources.push(ev.source.clone());
            }
        }
        sources
    }

    pub fn distinct_categories(&self) -> Vec<String> {
        let mut cats = vec!["(All)".to_string()];
        for ev in &self.current_log().records {
            if !cats.iter().any(|c| c.eq_ignore_ascii_case(&ev.category)) {
                cats.push(ev.category.clone());
            }
        }
        cats
    }

    /// Appends a live event record to the target log, enforcing `max_size_kb` and
    /// `OverwritePolicy`. Returns the assigned record number, or 0 if the log is full
    /// under `OverwritePolicy::DoNotOverwrite`.
    #[allow(clippy::too_many_arguments)]
    pub fn append_event(
        &mut self,
        kind: EventLogKind,
        event_type: EventType,
        source: impl Into<String>,
        category: impl Into<String>,
        event_id: u32,
        user: impl Into<String>,
        description: impl Into<String>,
        data: Vec<u8>,
    ) -> u32 {
        let idx = kind.scope_index();
        let max_bytes = (self.logs[idx].settings.max_size_kb as usize).saturating_mul(1024);
        if self.logs[idx].estimated_bytes() >= max_bytes {
            match self.logs[idx].settings.overwrite_policy {
                OverwritePolicy::DoNotOverwrite => {
                    self.last_error = format!(
                        "The {} event log file is full.",
                        self.logs[idx].settings.display_name
                    );
                    return 0;
                }
                OverwritePolicy::OverwriteAsNeeded | OverwritePolicy::OverwriteOlderThanDays(_) => {
                    while self.logs[idx].estimated_bytes() >= max_bytes
                        && !self.logs[idx].records.is_empty()
                    {
                        self.logs[idx].records.remove(0);
                    }
                }
            }
        }
        let rec_no = self.logs[idx].next_record_number;
        self.logs[idx].next_record_number += 1;
        let mins = (rec_no % 60) as u32;
        let secs = ((rec_no * 7) % 60) as u32;
        let time = format!("02:{:02}:{:02} PM", mins, secs);
        let date = "12/14/2026".to_string();
        self.logs[idx].settings.modified = format!("{} {}", date, time);
        self.logs[idx].records.push(EventRecord {
            record_number: rec_no,
            event_type,
            date,
            time,
            source: source.into(),
            category: category.into(),
            event_id,
            user: user.into(),
            computer: "VIBEOS-XP".to_string(),
            description: description.into(),
            data,
        });
        self.last_error.clear();
        if kind == self.active_log {
            self.sync_active_dialog_controls();
        }
        rec_no
    }

    /// Returns `[Information, Warning, Error, SuccessAudit, FailureAudit]` counts for a log.
    pub fn log_level_counts(&self, kind: EventLogKind) -> [usize; 5] {
        let mut counts = [0usize; 5];
        for ev in &self.logs[kind.scope_index()].records {
            match ev.event_type {
                EventType::Information => counts[0] += 1,
                EventType::Warning => counts[1] += 1,
                EventType::Error => counts[2] += 1,
                EventType::SuccessAudit => counts[3] += 1,
                EventType::FailureAudit => counts[4] += 1,
            }
        }
        counts
    }

    /// Returns how many records in the active log match the current `draft_filter`.
    pub fn draft_filter_match_count(&self) -> usize {
        self.current_log()
            .records
            .iter()
            .filter(|ev| self.draft_filter.matches(ev))
            .count()
    }

    /// Updates event level checkboxes in the active log filter and refreshes the view.
    pub fn set_filter_levels(
        &mut self,
        information: bool,
        warning: bool,
        error: bool,
        success_audit: bool,
        failure_audit: bool,
    ) {
        self.draft_filter.information = information;
        self.draft_filter.warning = warning;
        self.draft_filter.error = error;
        self.draft_filter.success_audit = success_audit;
        self.draft_filter.failure_audit = failure_audit;
        self.current_log_mut().filter = self.draft_filter.clone();
        self.selected_visible_index = 0;
        self.sync_active_dialog_controls();
    }

    /// Filters the active log by event source (pass `"(All)"` to match all sources).
    pub fn set_filter_source(&mut self, source: &str) {
        let normalized = if source.trim().is_empty() {
            "(All)".to_string()
        } else {
            source.trim().to_string()
        };
        self.draft_filter.source = normalized;
        self.current_log_mut().filter = self.draft_filter.clone();
        self.selected_visible_index = 0;
        self.sync_active_dialog_controls();
    }

    /// Filters the active log by event category (pass `"(All)"` to match all categories).
    pub fn set_filter_category(&mut self, category: &str) {
        let normalized = if category.trim().is_empty() {
            "(All)".to_string()
        } else {
            category.trim().to_string()
        };
        self.draft_filter.category = normalized;
        self.current_log_mut().filter = self.draft_filter.clone();
        self.selected_visible_index = 0;
        self.sync_active_dialog_controls();
    }

    /// Applies a full `EventFilter` to the active log immediately.
    pub fn apply_filter(&mut self, filter: EventFilter) {
        self.draft_filter = filter.clone();
        self.current_log_mut().filter = filter;
        self.selected_visible_index = 0;
        self.sync_active_dialog_controls();
    }

    /// Resets the active log filter to show all records.
    pub fn clear_filter(&mut self) {
        self.apply_filter(EventFilter::default());
    }

    pub fn open_dialog(&mut self, dlg: EventvwrActiveDialog) {
        let spec = match dlg {
            EventvwrActiveDialog::MainConsole => &DLG_EVENTVWR_CONSOLE,
            EventvwrActiveDialog::EventProperties => &DLG_EVENT_PROPERTIES,
            EventvwrActiveDialog::LogPropertiesGeneral => &DLG_LOG_PROPERTIES_GENERAL,
            EventvwrActiveDialog::LogPropertiesFilter => &DLG_LOG_PROPERTIES_FILTER,
            EventvwrActiveDialog::FindEvent => &DLG_FIND_EVENT,
            EventvwrActiveDialog::ClearLogConfirm => &DLG_CLEAR_LOG_CONFIRM,
        };
        if matches!(
            dlg,
            EventvwrActiveDialog::LogPropertiesGeneral | EventvwrActiveDialog::LogPropertiesFilter
        ) && !matches!(
            self.active_dialog,
            EventvwrActiveDialog::LogPropertiesGeneral | EventvwrActiveDialog::LogPropertiesFilter
        ) {
            self.draft_settings = self.current_log().settings.clone();
            self.draft_filter = self.current_log().filter.clone();
        }
        self.active_dialog = dlg;
        self.dialog_tree = RecompDialogTree::from_spec(spec, self.base_hwnd, self.base_units);
        self.sync_active_dialog_controls();
    }

    fn set_ctrl_checked(&mut self, id: u32, checked: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == id)
        {
            c.checked = checked;
        }
    }

    fn set_ctrl_enabled(&mut self, id: u32, enabled: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == id)
        {
            c.enabled = enabled;
        }
    }

    pub fn sync_active_dialog_controls(&mut self) {
        let visible_count = self.visible_record_indices().len();
        if visible_count == 0 {
            self.selected_visible_index = 0;
        } else if self.selected_visible_index >= visible_count {
            self.selected_visible_index = visible_count - 1;
        }

        match self.active_dialog {
            EventvwrActiveDialog::MainConsole => {
                let log_name = self.current_log().settings.display_name.clone();
                let filter_suffix = if self.current_log().filter.is_active() {
                    " (Filter active)"
                } else {
                    ""
                };
                self.dialog_tree.title = format!("Event Viewer - {}", log_name);
                self.status_message = format!(
                    "{}: {} event(s){}",
                    log_name, visible_count, filter_suffix
                );
                self.dialog_tree
                    .set_dlg_item_text(IDC_EV_STATUSBAR, self.status_message.clone());
                self.dialog_tree.set_dlg_item_text(
                    IDC_EV_SCOPE_TREE,
                    format!("Event Viewer (Local) > {}", log_name),
                );
                let list_summary = match self.selected_event() {
                    Some(ev) => format!(
                        "{} | {} {} | {} | Event {}",
                        ev.event_type.as_str(),
                        ev.date,
                        ev.time,
                        ev.source,
                        ev.event_id
                    ),
                    None => "(No events match current filter)".to_string(),
                };
                self.dialog_tree
                    .set_dlg_item_text(IDC_EV_EVENT_LIST, list_summary);
                self.set_ctrl_enabled(IDC_EV_BTN_PROPERTIES, visible_count > 0);
            }
            EventvwrActiveDialog::EventProperties => {
                self.dialog_tree.title = "Event Properties".to_string();
                let total = visible_count;
                let idx = self.selected_visible_index;
                self.set_ctrl_enabled(IDC_EV_PROP_PREV, total > 0 && idx > 0);
                self.set_ctrl_enabled(IDC_EV_PROP_NEXT, total > 0 && idx + 1 < total);
                self.set_ctrl_checked(
                    IDC_EV_PROP_BYTES_RADIO,
                    self.data_display_mode == EventDataDisplayMode::Bytes,
                );
                self.set_ctrl_checked(
                    IDC_EV_PROP_WORDS_RADIO,
                    self.data_display_mode == EventDataDisplayMode::Words,
                );
                if let Some(ev) = self.selected_event().cloned() {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_PROP_DATE, ev.date.clone());
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_PROP_TIME, ev.time.clone());
                    self.dialog_tree.set_dlg_item_text(
                        IDC_EV_PROP_TYPE,
                        ev.event_type.as_str().to_string(),
                    );
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_PROP_USER, ev.user.clone());
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_PROP_COMPUTER, ev.computer.clone());
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_PROP_SOURCE, ev.source.clone());
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_PROP_CATEGORY, ev.category.clone());
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_PROP_EVENT_ID, ev.event_id.to_string());
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_PROP_DESCRIPTION, ev.description.clone());
                    let dump = format_event_data(&ev.data, self.data_display_mode);
                    self.dialog_tree.set_dlg_item_text(IDC_EV_PROP_DATA, dump);
                }
            }
            EventvwrActiveDialog::LogPropertiesGeneral => {
                let s = self.draft_settings.clone();
                let bytes = self.current_log().estimated_bytes();
                self.dialog_tree.title = format!("{} Properties", s.display_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_LOG_DISPLAY_NAME, s.display_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_LOG_FILE_PATH, s.file_path);
                self.dialog_tree.set_dlg_item_text(
                    IDC_LOG_SIZE,
                    format!("{:.1} KB ({} bytes)", (bytes as f64) / 1024.0, bytes),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDC_LOG_CREATED, s.created);
                self.dialog_tree
                    .set_dlg_item_text(IDC_LOG_MODIFIED, s.modified);
                self.dialog_tree
                    .set_dlg_item_text(IDC_LOG_ACCESSED, s.accessed);
                self.dialog_tree
                    .set_dlg_item_text(IDC_LOG_MAX_SIZE, s.max_size_kb.to_string());
                self.set_ctrl_checked(
                    IDC_LOG_OVERWRITE_AS_NEEDED,
                    matches!(s.overwrite_policy, OverwritePolicy::OverwriteAsNeeded),
                );
                let (older_checked, days) = match s.overwrite_policy {
                    OverwritePolicy::OverwriteOlderThanDays(d) => (true, d),
                    _ => (false, 7),
                };
                self.set_ctrl_checked(IDC_LOG_OVERWRITE_OLDER, older_checked);
                self.dialog_tree
                    .set_dlg_item_text(IDC_LOG_OVERWRITE_DAYS, days.to_string());
                self.set_ctrl_enabled(IDC_LOG_OVERWRITE_DAYS, older_checked);
                self.set_ctrl_checked(
                    IDC_LOG_DO_NOT_OVERWRITE,
                    matches!(s.overwrite_policy, OverwritePolicy::DoNotOverwrite),
                );
                self.set_ctrl_checked(IDC_LOG_LOW_SPEED, s.low_speed_connection);
            }
            EventvwrActiveDialog::LogPropertiesFilter => {
                let f = self.draft_filter.clone();
                self.dialog_tree.title =
                    format!("{} Filter", self.current_log().settings.display_name);
                self.set_ctrl_checked(IDC_FLT_INFORMATION, f.information);
                self.set_ctrl_checked(IDC_FLT_WARNING, f.warning);
                self.set_ctrl_checked(IDC_FLT_ERROR, f.error);
                self.set_ctrl_checked(IDC_FLT_SUCCESS_AUDIT, f.success_audit);
                self.set_ctrl_checked(IDC_FLT_FAILURE_AUDIT, f.failure_audit);
                self.dialog_tree
                    .set_dlg_item_text(IDC_FLT_SOURCE, f.source);
                self.dialog_tree
                    .set_dlg_item_text(IDC_FLT_CATEGORY, f.category);
                self.dialog_tree.set_dlg_item_text(
                    IDC_FLT_EVENT_ID,
                    f.event_id.map(|id| id.to_string()).unwrap_or_default(),
                );
                self.dialog_tree.set_dlg_item_text(IDC_FLT_USER, f.user);
                self.dialog_tree
                    .set_dlg_item_text(IDC_FLT_COMPUTER, f.computer);
            }
            EventvwrActiveDialog::FindEvent => {
                let fc = self.find_criteria.clone();
                self.dialog_tree.title =
                    format!("Find in local {}", self.current_log().settings.display_name);
                self.set_ctrl_checked(IDC_FIND_INFORMATION, fc.filter.information);
                self.set_ctrl_checked(IDC_FIND_WARNING, fc.filter.warning);
                self.set_ctrl_checked(IDC_FIND_ERROR, fc.filter.error);
                self.set_ctrl_checked(IDC_FIND_SUCCESS_AUDIT, fc.filter.success_audit);
                self.set_ctrl_checked(IDC_FIND_FAILURE_AUDIT, fc.filter.failure_audit);
                self.dialog_tree
                    .set_dlg_item_text(IDC_FIND_SOURCE, fc.filter.source);
                self.dialog_tree
                    .set_dlg_item_text(IDC_FIND_CATEGORY, fc.filter.category);
                self.dialog_tree.set_dlg_item_text(
                    IDC_FIND_EVENT_ID,
                    fc.filter
                        .event_id
                        .map(|id| id.to_string())
                        .unwrap_or_default(),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDC_FIND_USER, fc.filter.user);
                self.dialog_tree
                    .set_dlg_item_text(IDC_FIND_COMPUTER, fc.filter.computer);
                self.dialog_tree
                    .set_dlg_item_text(IDC_FIND_DESCRIPTION, fc.description_substring);
                self.set_ctrl_checked(IDC_FIND_DIR_UP, !fc.search_down);
                self.set_ctrl_checked(IDC_FIND_DIR_DOWN, fc.search_down);
            }
            EventvwrActiveDialog::ClearLogConfirm => {
                let log_name = self.current_log().settings.display_name.clone();
                self.dialog_tree.title = "Event Viewer".to_string();
                self.dialog_tree.set_dlg_item_text(
                    IDC_CLEAR_MSG,
                    format!("Do you want to save \"{}\" before clearing it?", log_name),
                );
            }
        }
    }

    pub fn copy_selected_event_to_clipboard(&mut self) -> bool {
        let Some(ev) = self.selected_event().cloned() else {
            return false;
        };
        let mut text = format!(
            "Event Type:\t{}\r\nEvent Source:\t{}\r\nEvent Category:\t{}\r\nEvent ID:\t{}\r\nDate:\t\t{}\r\nTime:\t\t{}\r\nUser:\t\t{}\r\nComputer:\t{}\r\nDescription:\r\n{}\r\n",
            ev.event_type.as_str(),
            ev.source,
            ev.category,
            ev.event_id,
            ev.date,
            ev.time,
            ev.user,
            ev.computer,
            ev.description
        );
        if !ev.data.is_empty() {
            text.push_str("Data:\r\n");
            text.push_str(&format_event_data(&ev.data, self.data_display_mode));
            text.push_str("\r\n");
        }
        self.clipboard_text = text;
        true
    }

    pub fn clear_active_log(&mut self, save_before_clear: bool) {
        let kind = self.active_log;
        let log_name = self.current_log().settings.display_name.clone();
        if save_before_clear {
            let count = self.current_log().records.len();
            self.saved_archives
                .push(format!("{}_{}.evt ({} events)", log_name, self.clear_count + 1, count));
        }
        let store = self.current_log_mut();
        store.records.clear();
        if kind == EventLogKind::Security {
            let rec_no = store.next_record_number;
            store.next_record_number += 1;
            store.records.push(EventRecord {
                record_number: rec_no,
                event_type: EventType::SuccessAudit,
                date: "12/14/2026".to_string(),
                time: "02:04:00 PM".to_string(),
                source: "Security".to_string(),
                category: "System Event".to_string(),
                event_id: 517,
                user: "Administrator".to_string(),
                computer: "VIBEOS-XP".to_string(),
                description: "The audit log was cleared.".to_string(),
                data: Vec::new(),
            });
        }
        self.clear_count += 1;
        self.selected_visible_index = 0;
        self.open_dialog(EventvwrActiveDialog::MainConsole);
    }

    pub fn save_active_log_archive(&mut self, filename: &str) {
        let count = self.current_log().records.len();
        self.saved_archives
            .push(format!("{} ({} events)", filename, count));
    }

    pub fn export_visible_list(&mut self) -> String {
        let mut csv = String::from("Type\tDate\tTime\tSource\tCategory\tEvent\tUser\tComputer\n");
        for ev in self.visible_events() {
            csv.push_str(&format!(
                "{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                ev.event_type.as_str(),
                ev.date,
                ev.time,
                ev.source,
                ev.category,
                ev.event_id,
                ev.user,
                ev.computer
            ));
        }
        self.exported_lists.push(csv.clone());
        csv
    }

    pub fn set_filter_event_id_text(&mut self, text: &str) {
        let trimmed = text.trim();
        self.draft_filter.event_id = if trimmed.is_empty() {
            None
        } else {
            trimmed.parse::<u32>().ok()
        };
        self.sync_active_dialog_controls();
    }

    pub fn set_find_description(&mut self, text: &str) {
        self.find_criteria.description_substring = text.to_string();
        self.sync_active_dialog_controls();
    }

    pub fn find_next(&mut self) -> bool {
        let indices = self.visible_record_indices();
        if indices.is_empty() {
            self.last_error = "No matching events found.".to_string();
            return false;
        }
        let store = self.current_log();
        let needle = self.find_criteria.description_substring.to_ascii_lowercase();
        let len = indices.len();
        let step: isize = if self.find_criteria.search_down { 1 } else { -1 };
        let mut cursor = self.selected_visible_index as isize;

        for _ in 0..len {
            cursor += step;
            if cursor < 0 {
                cursor = (len - 1) as isize;
            } else if cursor >= len as isize {
                cursor = 0;
            }
            let vis_idx = cursor as usize;
            let ev = &store.records[indices[vis_idx]];
            let desc_ok = needle.is_empty() || ev.description.to_ascii_lowercase().contains(&needle);
            if self.find_criteria.filter.matches(ev) && desc_ok {
                self.selected_visible_index = vis_idx;
                self.last_error.clear();
                return true;
            }
        }
        self.last_error = "Event Viewer has reached the end of the log without finding a match.".to_string();
        false
    }

    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        for accel in ACCEL_EVENTVWR {
            if accel.virt == virt && accel.key == key {
                return self.wnd_proc(WM_COMMAND, accel.cmd as usize, 0);
            }
        }
        WndProcResult::Unhandled
    }

    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            WM_LBUTTONDOWN => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.hit_test_click(x, y, false)
            }
            WM_LBUTTONDBLCLK => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.hit_test_click(x, y, true)
            }
            WM_CLOSE => {
                if self.active_dialog == EventvwrActiveDialog::MainConsole {
                    self.closed = true;
                    WndProcResult::Closed
                } else {
                    self.open_dialog(EventvwrActiveDialog::MainConsole);
                    WndProcResult::Handled
                }
            }
            WM_SIZE => {
                let w = (lparam as u32 & 0xFFFF) as i32;
                let h = ((lparam as u32 >> 16) & 0xFFFF) as i32;
                if w > 0 && h > 0 {
                    self.dialog_tree.client_size = PxRect { x: 0, y: 0, w, h };
                    if self.active_dialog == EventvwrActiveDialog::MainConsole {
                        let tree_w = (w / 4).clamp(130, 220);
                        let list_x = tree_w + 14;
                        let list_w = (w - list_x - 10).max(160);
                        let body_h = (h - 62).max(80);
                        for c in &mut self.dialog_tree.children {
                            match c.control_id {
                                IDC_EV_SCOPE_TREE => {
                                    c.rect = PxRect {
                                        x: 10,
                                        y: 40,
                                        w: tree_w,
                                        h: body_h,
                                    };
                                }
                                IDC_EV_EVENT_LIST => {
                                    c.rect = PxRect {
                                        x: list_x,
                                        y: 40,
                                        w: list_w,
                                        h: body_h,
                                    };
                                }
                                IDC_EV_STATUSBAR => {
                                    c.rect = PxRect {
                                        x: 10,
                                        y: h - 18,
                                        w: (w - 20).max(80),
                                        h: 16,
                                    };
                                }
                                _ => {}
                            }
                        }
                    }
                }
                WndProcResult::Handled
            }
            WM_NOTIFY => {
                let ctrl_id = wparam as u32;
                let (code, index) = unpack_notify(lparam);
                match (ctrl_id, code) {
                    (IDC_EV_SCOPE_TREE, TVN_SELCHANGED) => {
                        if let Some(kind) = EventLogKind::from_scope_index(index) {
                            self.select_log(kind);
                            return WndProcResult::Handled;
                        }
                        WndProcResult::Unhandled
                    }
                    (IDC_EV_EVENT_LIST, LVN_ITEMCHANGED) => {
                        let count = self.visible_record_indices().len();
                        if index < count {
                            self.selected_visible_index = index;
                            self.sync_active_dialog_controls();
                            return WndProcResult::Handled;
                        }
                        WndProcResult::Unhandled
                    }
                    (IDC_EV_EVENT_LIST, NM_DBLCLK) => {
                        let count = self.visible_record_indices().len();
                        if index < count {
                            self.selected_visible_index = index;
                            self.open_dialog(EventvwrActiveDialog::EventProperties);
                            return WndProcResult::Handled;
                        }
                        WndProcResult::Unhandled
                    }
                    (_, PSN_APPLY) => self.commit_properties(false),
                    (_, PSN_RESET) => {
                        self.open_dialog(EventvwrActiveDialog::MainConsole);
                        WndProcResult::Handled
                    }
                    _ => WndProcResult::Unhandled,
                }
            }
            WM_COMMAND => {
                let ctrl_id = (wparam & 0xFFFF) as u32;
                let notify = ((wparam >> 16) & 0xFFFF) as u16;
                self.handle_command(ctrl_id, notify, lparam)
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn commit_properties(&mut self, close_after: bool) -> WndProcResult {
        let settings = self.draft_settings.clone();
        let filter = self.draft_filter.clone();
        {
            let store = self.current_log_mut();
            store.settings = settings;
            store.filter = filter;
        }
        self.selected_visible_index = 0;
        if close_after {
            self.open_dialog(EventvwrActiveDialog::MainConsole);
        } else {
            self.sync_active_dialog_controls();
        }
        WndProcResult::Handled
    }

    fn handle_command(&mut self, id: u32, notify: u16, lparam: isize) -> WndProcResult {
        // Global menu & accelerator commands
        match id {
            IDM_FILE_EXIT => {
                self.closed = true;
                return WndProcResult::Closed;
            }
            IDM_VIEW_REFRESH | IDC_EV_BTN_REFRESH => {
                self.refresh_count += 1;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_ACTION_PROPERTIES | IDC_EV_BTN_PROPERTIES => {
                if self.selected_event().is_some() {
                    self.open_dialog(EventvwrActiveDialog::EventProperties);
                } else {
                    self.open_dialog(EventvwrActiveDialog::LogPropertiesGeneral);
                }
                return WndProcResult::Handled;
            }
            IDM_ACTION_LOG_PROPERTIES => {
                self.open_dialog(EventvwrActiveDialog::LogPropertiesGeneral);
                return WndProcResult::Handled;
            }
            IDM_VIEW_FILTER | IDC_EV_BTN_FILTER => {
                self.open_dialog(EventvwrActiveDialog::LogPropertiesFilter);
                return WndProcResult::Handled;
            }
            IDM_VIEW_ALL_RECORDS => {
                self.current_log_mut().filter = EventFilter::default();
                self.draft_filter = EventFilter::default();
                self.selected_visible_index = 0;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_NEWEST_FIRST => {
                self.sort_order = EventSortOrder::NewestFirst;
                self.selected_visible_index = 0;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_OLDEST_FIRST => {
                self.sort_order = EventSortOrder::OldestFirst;
                self.selected_visible_index = 0;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_FIND | IDC_EV_BTN_FIND => {
                self.open_dialog(EventvwrActiveDialog::FindEvent);
                return WndProcResult::Handled;
            }
            IDM_ACTION_CLEAR_LOG | IDC_EV_BTN_CLEAR | IDC_LOG_CLEAR_BTN => {
                self.open_dialog(EventvwrActiveDialog::ClearLogConfirm);
                return WndProcResult::Handled;
            }
            IDM_ACTION_SAVE_LOG | IDC_EV_BTN_SAVE => {
                let name = format!("{}.evt", self.current_log().settings.display_name);
                self.save_active_log_archive(&name);
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_ACTION_EXPORT_LIST => {
                self.export_visible_list();
                return WndProcResult::Handled;
            }
            IDM_FILE_OPTIONS => {
                self.status_message =
                    "Console Options: User mode (full access), Event Viewer (Local)".to_string();
                self.dialog_tree
                    .set_dlg_item_text(IDC_EV_STATUSBAR, self.status_message.clone());
                return WndProcResult::Handled;
            }
            IDM_ACTION_OPEN_LOG => {
                if let Some(latest) = self.saved_archives.last().cloned() {
                    self.status_message = format!("Opened archived log: {}", latest);
                } else {
                    self.status_message = format!(
                        "Open Log File: {}",
                        self.current_log().settings.file_path
                    );
                }
                self.dialog_tree
                    .set_dlg_item_text(IDC_EV_STATUSBAR, self.status_message.clone());
                return WndProcResult::Handled;
            }
            IDM_ACTION_NEW_VIEW => {
                let log_name = self.current_log().settings.display_name.clone();
                let count = self.visible_record_indices().len();
                self.status_message = format!("New Log View: {} ({} event(s))", log_name, count);
                self.dialog_tree
                    .set_dlg_item_text(IDC_EV_STATUSBAR, self.status_message.clone());
                return WndProcResult::Handled;
            }
            IDM_HELP_TOPICS => {
                self.status_message = match self.active_dialog {
                    EventvwrActiveDialog::MainConsole => format!(
                        "Help: Event Viewer (els.dll) viewing {} log",
                        self.current_log().settings.display_name
                    ),
                    EventvwrActiveDialog::EventProperties => {
                        "Help: Event Properties - use Up/Down to browse, Bytes/Words for hex data"
                            .to_string()
                    }
                    EventvwrActiveDialog::LogPropertiesGeneral => {
                        "Help: Log Properties - configure maximum log size and overwrite policy"
                            .to_string()
                    }
                    EventvwrActiveDialog::LogPropertiesFilter => {
                        "Help: Filter - restrict displayed events by type, source, category, or ID"
                            .to_string()
                    }
                    EventvwrActiveDialog::FindEvent => {
                        "Help: Find - search events by type, source, ID, or description text"
                            .to_string()
                    }
                    EventvwrActiveDialog::ClearLogConfirm => {
                        "Help: Save an archive (.evt) before clearing the active event log"
                            .to_string()
                    }
                };
                if self.active_dialog == EventvwrActiveDialog::MainConsole {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_EV_STATUSBAR, self.status_message.clone());
                }
                return WndProcResult::Handled;
            }
            IDM_HELP_ABOUT => {
                self.status_message =
                    "Microsoft Management Console 2.0: Event Viewer Snap-In (els.dll 5.1.2600.5512)"
                        .to_string();
                self.dialog_tree
                    .set_dlg_item_text(IDC_EV_STATUSBAR, self.status_message.clone());
                return WndProcResult::Handled;
            }
            _ => {}
        }

        // Active-dialog specific controls
        match self.active_dialog {
            EventvwrActiveDialog::EventProperties => match id {
                IDC_EV_PROP_PREV => {
                    if self.selected_visible_index > 0 {
                        self.selected_visible_index -= 1;
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_EV_PROP_NEXT => {
                    let total = self.visible_record_indices().len();
                    if self.selected_visible_index + 1 < total {
                        self.selected_visible_index += 1;
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_EV_PROP_COPY => {
                    self.copy_selected_event_to_clipboard();
                    WndProcResult::Handled
                }
                IDC_EV_PROP_BYTES_RADIO => {
                    self.data_display_mode = EventDataDisplayMode::Bytes;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_EV_PROP_WORDS_RADIO => {
                    self.data_display_mode = EventDataDisplayMode::Words;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDOK | IDCANCEL => {
                    self.open_dialog(EventvwrActiveDialog::MainConsole);
                    WndProcResult::Handled
                }
                IDHELP => {
                    self.status_message =
                        "Help: Event Properties - use Up/Down to browse, Bytes/Words for hex data"
                            .to_string();
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            EventvwrActiveDialog::LogPropertiesGeneral => match id {
                IDC_LOG_DISPLAY_NAME if notify == EN_CHANGE => {
                    if let Some(txt) = self.dialog_tree.get_dlg_item_text(IDC_LOG_DISPLAY_NAME) {
                        let trimmed = txt.trim();
                        if !trimmed.is_empty() {
                            self.draft_settings.display_name = trimmed.to_string();
                            self.dialog_tree.title =
                                format!("{} Properties", self.draft_settings.display_name);
                        }
                    }
                    WndProcResult::Handled
                }
                IDC_LOG_OVERWRITE_AS_NEEDED => {
                    self.draft_settings.overwrite_policy = OverwritePolicy::OverwriteAsNeeded;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_LOG_OVERWRITE_OLDER => {
                    let days = match self.draft_settings.overwrite_policy {
                        OverwritePolicy::OverwriteOlderThanDays(d) => d,
                        _ => 7,
                    };
                    self.draft_settings.overwrite_policy =
                        OverwritePolicy::OverwriteOlderThanDays(days);
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_LOG_DO_NOT_OVERWRITE => {
                    self.draft_settings.overwrite_policy = OverwritePolicy::DoNotOverwrite;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_LOG_MAX_SIZE if notify == EN_CHANGE || notify == BN_CLICKED => {
                    if lparam >= 64 {
                        self.draft_settings.max_size_kb = lparam as u32;
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_LOG_OVERWRITE_DAYS if notify == EN_CHANGE || notify == BN_CLICKED => {
                    if lparam >= 1 {
                        self.draft_settings.overwrite_policy =
                            OverwritePolicy::OverwriteOlderThanDays(lparam as u32);
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_LOG_LOW_SPEED => {
                    self.draft_settings.low_speed_connection =
                        !self.draft_settings.low_speed_connection;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_LOG_RESTORE_DEFAULTS => {
                    self.draft_settings = LogSettings::default_for(self.active_log);
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_TAB_FILTER => {
                    self.open_dialog(EventvwrActiveDialog::LogPropertiesFilter);
                    WndProcResult::Handled
                }
                IDAPPLY => self.commit_properties(false),
                IDOK => self.commit_properties(true),
                IDCANCEL => {
                    self.open_dialog(EventvwrActiveDialog::MainConsole);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            EventvwrActiveDialog::LogPropertiesFilter => match id {
                IDC_FLT_INFORMATION => {
                    self.draft_filter.information = !self.draft_filter.information;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FLT_WARNING => {
                    self.draft_filter.warning = !self.draft_filter.warning;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FLT_ERROR => {
                    self.draft_filter.error = !self.draft_filter.error;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FLT_SUCCESS_AUDIT => {
                    self.draft_filter.success_audit = !self.draft_filter.success_audit;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FLT_FAILURE_AUDIT => {
                    self.draft_filter.failure_audit = !self.draft_filter.failure_audit;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FLT_SOURCE if notify == CBN_SELCHANGE => {
                    let sources = self.distinct_sources();
                    if let Some(src) = sources.get(lparam as usize) {
                        self.draft_filter.source = src.clone();
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_FLT_SOURCE if notify == BN_CLICKED => {
                    let sources = self.distinct_sources();
                    if !sources.is_empty() {
                        let cur = sources
                            .iter()
                            .position(|s| s.eq_ignore_ascii_case(&self.draft_filter.source))
                            .unwrap_or(0);
                        let next = (cur + 1) % sources.len();
                        self.draft_filter.source = sources[next].clone();
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_FLT_CATEGORY if notify == CBN_SELCHANGE => {
                    let cats = self.distinct_categories();
                    if let Some(cat) = cats.get(lparam as usize) {
                        self.draft_filter.category = cat.clone();
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_FLT_CATEGORY if notify == BN_CLICKED => {
                    let cats = self.distinct_categories();
                    if !cats.is_empty() {
                        let cur = cats
                            .iter()
                            .position(|c| c.eq_ignore_ascii_case(&self.draft_filter.category))
                            .unwrap_or(0);
                        let next = (cur + 1) % cats.len();
                        self.draft_filter.category = cats[next].clone();
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_FLT_EVENT_ID if notify == EN_CHANGE || notify == BN_CLICKED => {
                    self.draft_filter.event_id = if lparam <= 0 {
                        None
                    } else {
                        Some(lparam as u32)
                    };
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FLT_USER if notify == EN_CHANGE => {
                    if let Some(txt) = self.dialog_tree.get_dlg_item_text(IDC_FLT_USER) {
                        self.draft_filter.user = txt.trim().to_string();
                    }
                    WndProcResult::Handled
                }
                IDC_FLT_COMPUTER if notify == EN_CHANGE => {
                    if let Some(txt) = self.dialog_tree.get_dlg_item_text(IDC_FLT_COMPUTER) {
                        self.draft_filter.computer = txt.trim().to_string();
                    }
                    WndProcResult::Handled
                }
                IDC_FLT_FROM_MODE if notify == CBN_SELCHANGE || notify == BN_CLICKED => {
                    let mode_text = if lparam == 1 {
                        "Events on"
                    } else if notify == BN_CLICKED
                        && self.dialog_tree.get_dlg_item_text(IDC_FLT_FROM_MODE)
                            == Some("First event")
                    {
                        "Events on"
                    } else {
                        "First event"
                    };
                    self.dialog_tree
                        .set_dlg_item_text(IDC_FLT_FROM_MODE, mode_text.to_string());
                    WndProcResult::Handled
                }
                IDC_FLT_TO_MODE if notify == CBN_SELCHANGE || notify == BN_CLICKED => {
                    let mode_text = if lparam == 1 {
                        "Events on"
                    } else if notify == BN_CLICKED
                        && self.dialog_tree.get_dlg_item_text(IDC_FLT_TO_MODE) == Some("Last event")
                    {
                        "Events on"
                    } else {
                        "Last event"
                    };
                    self.dialog_tree
                        .set_dlg_item_text(IDC_FLT_TO_MODE, mode_text.to_string());
                    WndProcResult::Handled
                }
                IDC_FLT_RESTORE_DEFAULTS => {
                    self.draft_filter = EventFilter::default();
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_TAB_GENERAL => {
                    self.open_dialog(EventvwrActiveDialog::LogPropertiesGeneral);
                    WndProcResult::Handled
                }
                IDAPPLY => self.commit_properties(false),
                IDOK => self.commit_properties(true),
                IDCANCEL => {
                    self.open_dialog(EventvwrActiveDialog::MainConsole);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            EventvwrActiveDialog::FindEvent => match id {
                IDC_FIND_INFORMATION => {
                    self.find_criteria.filter.information = !self.find_criteria.filter.information;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FIND_WARNING => {
                    self.find_criteria.filter.warning = !self.find_criteria.filter.warning;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FIND_ERROR => {
                    self.find_criteria.filter.error = !self.find_criteria.filter.error;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FIND_SUCCESS_AUDIT => {
                    self.find_criteria.filter.success_audit =
                        !self.find_criteria.filter.success_audit;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FIND_FAILURE_AUDIT => {
                    self.find_criteria.filter.failure_audit =
                        !self.find_criteria.filter.failure_audit;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FIND_SOURCE if notify == CBN_SELCHANGE => {
                    let sources = self.distinct_sources();
                    if let Some(src) = sources.get(lparam as usize) {
                        self.find_criteria.filter.source = src.clone();
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_FIND_SOURCE if notify == BN_CLICKED => {
                    let sources = self.distinct_sources();
                    if !sources.is_empty() {
                        let cur = sources
                            .iter()
                            .position(|s| {
                                s.eq_ignore_ascii_case(&self.find_criteria.filter.source)
                            })
                            .unwrap_or(0);
                        let next = (cur + 1) % sources.len();
                        self.find_criteria.filter.source = sources[next].clone();
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_FIND_CATEGORY if notify == CBN_SELCHANGE => {
                    let cats = self.distinct_categories();
                    if let Some(cat) = cats.get(lparam as usize) {
                        self.find_criteria.filter.category = cat.clone();
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_FIND_CATEGORY if notify == BN_CLICKED => {
                    let cats = self.distinct_categories();
                    if !cats.is_empty() {
                        let cur = cats
                            .iter()
                            .position(|c| {
                                c.eq_ignore_ascii_case(&self.find_criteria.filter.category)
                            })
                            .unwrap_or(0);
                        let next = (cur + 1) % cats.len();
                        self.find_criteria.filter.category = cats[next].clone();
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                IDC_FIND_EVENT_ID if notify == EN_CHANGE || notify == BN_CLICKED => {
                    self.find_criteria.filter.event_id = if lparam <= 0 {
                        None
                    } else {
                        Some(lparam as u32)
                    };
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FIND_USER if notify == EN_CHANGE => {
                    if let Some(txt) = self.dialog_tree.get_dlg_item_text(IDC_FIND_USER) {
                        self.find_criteria.filter.user = txt.trim().to_string();
                    }
                    WndProcResult::Handled
                }
                IDC_FIND_COMPUTER if notify == EN_CHANGE => {
                    if let Some(txt) = self.dialog_tree.get_dlg_item_text(IDC_FIND_COMPUTER) {
                        self.find_criteria.filter.computer = txt.trim().to_string();
                    }
                    WndProcResult::Handled
                }
                IDC_FIND_DESCRIPTION if notify == EN_CHANGE => {
                    if let Some(txt) = self.dialog_tree.get_dlg_item_text(IDC_FIND_DESCRIPTION) {
                        self.find_criteria.description_substring = txt.to_string();
                    }
                    WndProcResult::Handled
                }
                IDC_FIND_DIR_UP => {
                    self.find_criteria.search_down = false;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FIND_DIR_DOWN => {
                    self.find_criteria.search_down = true;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_FIND_NEXT => {
                    self.find_next();
                    WndProcResult::Handled
                }
                IDC_FIND_CLEAR => {
                    self.find_criteria = FindCriteria::default();
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDCANCEL => {
                    self.open_dialog(EventvwrActiveDialog::MainConsole);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            EventvwrActiveDialog::ClearLogConfirm => match id {
                IDYES => {
                    self.clear_active_log(true);
                    WndProcResult::Handled
                }
                IDNO => {
                    self.clear_active_log(false);
                    WndProcResult::Handled
                }
                IDCANCEL => {
                    self.open_dialog(EventvwrActiveDialog::MainConsole);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
            EventvwrActiveDialog::MainConsole => WndProcResult::Unhandled,
        }
    }

    /// Dispatches a pointer click (or double click) at client pixel `(x, y)` against
    /// the active dialog's controls, scope tree, and event list.
    pub fn hit_test_click(&mut self, x: i32, y: i32, double_click: bool) -> WndProcResult {
        if self.active_dialog == EventvwrActiveDialog::MainConsole {
            if let Some(tree) = self
                .dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_EV_SCOPE_TREE)
            {
                let r = tree.rect;
                if rect_contains(r, x, y) {
                    for (i, _) in EventLogKind::ALL.iter().enumerate() {
                        let row_y = r.y + 24 + (i as i32) * 18;
                        if y >= row_y - 1 && y < row_y + 16 {
                            return self.wnd_proc(
                                WM_NOTIFY,
                                IDC_EV_SCOPE_TREE as usize,
                                make_notify_lparam(TVN_SELCHANGED, i as u16),
                            );
                        }
                    }
                    return WndProcResult::Handled;
                }
            }

            if let Some(list) = self
                .dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_EV_EVENT_LIST)
            {
                let r = list.rect;
                if rect_contains(r, x, y) {
                    if y < r.y + 20 {
                        let cmd = match self.sort_order {
                            EventSortOrder::NewestFirst => IDM_VIEW_OLDEST_FIRST,
                            EventSortOrder::OldestFirst => IDM_VIEW_NEWEST_FIRST,
                        };
                        return self.wnd_proc(WM_COMMAND, cmd as usize, 0);
                    }
                    let row_idx = ((y - (r.y + 21)) / 17).max(0) as usize;
                    let count = self.visible_record_indices().len();
                    if row_idx < count {
                        let code = if double_click {
                            NM_DBLCLK
                        } else {
                            LVN_ITEMCHANGED
                        };
                        return self.wnd_proc(
                            WM_NOTIFY,
                            IDC_EV_EVENT_LIST as usize,
                            make_notify_lparam(code, row_idx as u16),
                        );
                    }
                    return WndProcResult::Handled;
                }
            }
        }

        let hit = self.dialog_tree.children.iter().find_map(|c| {
            if c.enabled
                && c.control_id != IDC_STATIC
                && matches!(c.class_name, "BUTTON" | "COMBOBOX")
                && rect_contains(c.rect, x, y)
            {
                Some(c.control_id)
            } else {
                None
            }
        });
        if let Some(ctrl_id) = hit {
            return self.wnd_proc(
                WM_COMMAND,
                make_wparam(ctrl_id as u16, BN_CLICKED),
                0,
            );
        }
        WndProcResult::Unhandled
    }

    /// Renders the active Event Viewer dialog tree and live log panes to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, XP_DIALOG_BG_RGBA);
        let w = width as usize;
        let h = height as usize;
        let xp_border = [0x7F, 0x9D, 0xB9, 0xFF];

        match self.active_dialog {
            EventvwrActiveDialog::MainConsole => {
                // Render scope tree nodes inside IDC_EV_SCOPE_TREE
                if let Some(tree) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_EV_SCOPE_TREE)
                {
                    let r = tree.rect;
                    fill_rect_rgba(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    stroke_rect_rgba(&mut buf, w, h, r, xp_border);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 6,
                        r.y + 6,
                        "Event Viewer (Local)",
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                    for (i, kind) in EventLogKind::ALL.iter().enumerate() {
                        let row_y = r.y + 24 + (i as i32) * 18;
                        if row_y + 16 >= r.y + r.h {
                            break;
                        }
                        // Tree connector lines
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect {
                                x: r.x + 10,
                                y: row_y - 6,
                                w: 1,
                                h: 14,
                            },
                            [0x99, 0x99, 0x99, 0xFF],
                        );
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect {
                                x: r.x + 10,
                                y: row_y + 7,
                                w: 6,
                                h: 1,
                            },
                            [0x99, 0x99, 0x99, 0xFF],
                        );
                        let selected = *kind == self.active_log;
                        if selected {
                            fill_rect_rgba(
                                &mut buf,
                                w,
                                h,
                                PxRect {
                                    x: r.x + 16,
                                    y: row_y - 1,
                                    w: (r.w - 20).max(0),
                                    h: 16,
                                },
                                [0x31, 0x6A, 0xC5, 0xFF],
                            );
                        }
                        // Miniature log icon
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect {
                                x: r.x + 19,
                                y: row_y + 2,
                                w: 8,
                                h: 10,
                            },
                            [0xF2, 0xF5, 0xFA, 0xFF],
                        );
                        stroke_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PxRect {
                                x: r.x + 19,
                                y: row_y + 2,
                                w: 8,
                                h: 10,
                            },
                            [0x4A, 0x6B, 0x9A, 0xFF],
                        );
                        let fg = if selected {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            [0x00, 0x00, 0x00, 0xFF]
                        };
                        let store = self.log_store(*kind);
                        let label = format!("{} ({})", store.settings.display_name, store.records.len());
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 31,
                            row_y + 1,
                            &label,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                    }
                }

                // Render event list header and rows inside IDC_EV_EVENT_LIST
                if let Some(list) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_EV_EVENT_LIST)
                {
                    let r = list.rect;
                    fill_rect_rgba(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    stroke_rect_rgba(&mut buf, w, h, r, xp_border);
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 1,
                            y: r.y + 1,
                            w: (r.w - 2).max(0),
                            h: 18,
                        },
                        [0xEB, 0xEA, 0xDB, 0xFF],
                    );
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 1,
                            y: r.y + 19,
                            w: (r.w - 2).max(0),
                            h: 1,
                        },
                        [0xCB, 0xC7, 0xB8, 0xFF],
                    );
                    let sort_mark = match self.sort_order {
                        EventSortOrder::NewestFirst => "v",
                        EventSortOrder::OldestFirst => "^",
                    };
                    let header_text = format!(
                        "Type        Date {}      Time         Source              Event",
                        sort_mark
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 6,
                        r.y + 4,
                        &header_text,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                    let visible = self.visible_events();
                    if visible.is_empty() {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 16,
                            r.y + 32,
                            "(No events match the current filter)",
                            [0x66, 0x66, 0x66, 0xFF],
                            TextStyle::regular(11.0),
                            r.x + r.w - 8,
                        );
                    } else {
                        for (row_idx, ev) in visible.iter().enumerate() {
                            let row_y = r.y + 21 + (row_idx as i32) * 17;
                            if row_y + 16 >= r.y + r.h {
                                break;
                            }
                            let selected = row_idx == self.selected_visible_index;
                            if selected {
                                fill_rect_rgba(
                                    &mut buf,
                                    w,
                                    h,
                                    PxRect {
                                        x: r.x + 1,
                                        y: row_y,
                                        w: (r.w - 2).max(0),
                                        h: 16,
                                    },
                                    [0x31, 0x6A, 0xC5, 0xFF],
                                );
                            } else if row_idx % 2 == 1 {
                                fill_rect_rgba(
                                    &mut buf,
                                    w,
                                    h,
                                    PxRect {
                                        x: r.x + 1,
                                        y: row_y,
                                        w: (r.w - 2).max(0),
                                        h: 16,
                                    },
                                    [0xF7, 0xF7, 0xF5, 0xFF],
                                );
                            }
                            draw_event_type_badge(&mut buf, w, h, r.x + 4, row_y + 3, ev.event_type);
                            let fg = if selected {
                                [0xFF, 0xFF, 0xFF, 0xFF]
                            } else {
                                [0x00, 0x00, 0x00, 0xFF]
                            };
                            let line = format!(
                                "{:<11} {} {} {:<18} {}",
                                ev.event_type.as_str(),
                                ev.date,
                                ev.time,
                                ev.source,
                                ev.event_id
                            );
                            draw_text_rgba32(
                                &mut buf,
                                w,
                                r.x + 18,
                                row_y + 2,
                                &line,
                                fg,
                                TextStyle::regular(11.0),
                                r.x + r.w - 4,
                            );
                        }
                    }
                }
            }
            EventvwrActiveDialog::EventProperties => {
                if let Some(ev) = self.selected_event() {
                    // Draw crisp event type badge next to Type field
                    if let Some(type_ctrl) = self
                        .dialog_tree
                        .children
                        .iter()
                        .find(|c| c.control_id == IDC_EV_PROP_TYPE)
                    {
                        draw_event_type_badge(
                            &mut buf,
                            w,
                            h,
                            type_ctrl.rect.x + type_ctrl.rect.w - 13,
                            type_ctrl.rect.y + 2,
                            ev.event_type,
                        );
                    }

                    // Render wrapped Description inside IDC_EV_PROP_DESCRIPTION
                    if let Some(desc_ctrl) = self
                        .dialog_tree
                        .children
                        .iter()
                        .find(|c| c.control_id == IDC_EV_PROP_DESCRIPTION)
                    {
                        let r = desc_ctrl.rect;
                        fill_rect_rgba(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                        stroke_rect_rgba(&mut buf, w, h, r, xp_border);
                        let max_chars = ((r.w - 12) / 6).max(16) as usize;
                        for (line_idx, line) in
                            wrap_text_lines(&ev.description, max_chars).iter().enumerate()
                        {
                            let ly = r.y + 4 + (line_idx as i32) * 13;
                            if ly + 12 >= r.y + r.h {
                                break;
                            }
                            draw_text_rgba32(
                                &mut buf,
                                w,
                                r.x + 5,
                                ly,
                                line,
                                [0x10, 0x10, 0x10, 0xFF],
                                TextStyle::regular(10.5),
                                r.x + r.w - 4,
                            );
                        }
                    }

                    // Render color-coded Bytes / Words hex view inside IDC_EV_PROP_DATA
                    if let Some(data_ctrl) = self
                        .dialog_tree
                        .children
                        .iter()
                        .find(|c| c.control_id == IDC_EV_PROP_DATA)
                    {
                        let r = data_ctrl.rect;
                        fill_rect_rgba(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                        stroke_rect_rgba(&mut buf, w, h, r, xp_border);
                        if ev.data.is_empty() {
                            draw_text_rgba32(
                                &mut buf,
                                w,
                                r.x + 6,
                                r.y + 6,
                                "(No binary data)",
                                [0x70, 0x70, 0x70, 0xFF],
                                TextStyle::regular(10.5),
                                r.x + r.w - 4,
                            );
                        } else {
                            let rows = format_event_data_rows(&ev.data, self.data_display_mode);
                            for (row_idx, (offset, hex_part, ascii_part)) in
                                rows.iter().enumerate()
                            {
                                let ly = r.y + 4 + (row_idx as i32) * 13;
                                if ly + 12 >= r.y + r.h {
                                    break;
                                }
                                draw_text_rgba32(
                                    &mut buf,
                                    w,
                                    r.x + 5,
                                    ly,
                                    offset,
                                    [0x4A, 0x5A, 0x7A, 0xFF],
                                    TextStyle::regular(10.0),
                                    r.x + r.w - 4,
                                );
                                let hex_x = r.x + 42;
                                draw_text_rgba32(
                                    &mut buf,
                                    w,
                                    hex_x,
                                    ly,
                                    hex_part,
                                    [0x10, 0x10, 0x10, 0xFF],
                                    TextStyle::regular(10.0),
                                    r.x + r.w - 4,
                                );
                                if !ascii_part.is_empty() {
                                    let ascii_x = hex_x + 150;
                                    if ascii_x < r.x + r.w - 8 {
                                        draw_text_rgba32(
                                            &mut buf,
                                            w,
                                            ascii_x,
                                            ly,
                                            ascii_part,
                                            [0x00, 0x4E, 0x98, 0xFF],
                                            TextStyle::regular(10.0),
                                            r.x + r.w - 4,
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
            EventvwrActiveDialog::LogPropertiesFilter => {
                let matched = self.draft_filter_match_count();
                let total = self.current_log().records.len();
                let preview = format!("Matching events: {} of {}", matched, total);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    12,
                    (height as i32 - 38).max(8),
                    &preview,
                    [0x1F, 0x4E, 0x79, 0xFF],
                    TextStyle::regular(10.5),
                    (width as i32 - 12).max(40),
                );
            }
            EventvwrActiveDialog::LogPropertiesGeneral
            | EventvwrActiveDialog::FindEvent
            | EventvwrActiveDialog::ClearLogConfirm => {}
        }

        buf
    }
}

fn rect_contains(rect: PxRect, x: i32, y: i32) -> bool {
    x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h
}

fn fill_rect_rgba(buf: &mut [u8], width: usize, height: usize, rect: PxRect, color: [u8; 4]) {
    let x0 = rect.x.max(0) as usize;
    let y0 = rect.y.max(0) as usize;
    let x1 = (rect.x + rect.w).min(width as i32).max(0) as usize;
    let y1 = (rect.y + rect.h).min(height as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * width;
        for x in x0..x1 {
            let off = (row + x) * 4;
            if off + 4 <= buf.len() {
                buf[off..off + 4].copy_from_slice(&color);
            }
        }
    }
}

fn stroke_rect_rgba(buf: &mut [u8], width: usize, height: usize, rect: PxRect, color: [u8; 4]) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    fill_rect_rgba(
        buf,
        width,
        height,
        PxRect {
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: 1,
        },
        color,
    );
    fill_rect_rgba(
        buf,
        width,
        height,
        PxRect {
            x: rect.x,
            y: rect.y + rect.h - 1,
            w: rect.w,
            h: 1,
        },
        color,
    );
    fill_rect_rgba(
        buf,
        width,
        height,
        PxRect {
            x: rect.x,
            y: rect.y,
            w: 1,
            h: rect.h,
        },
        color,
    );
    fill_rect_rgba(
        buf,
        width,
        height,
        PxRect {
            x: rect.x + rect.w - 1,
            y: rect.y,
            w: 1,
            h: rect.h,
        },
        color,
    );
}

fn draw_event_type_badge(
    buf: &mut [u8],
    width: usize,
    height: usize,
    x: i32,
    y: i32,
    event_type: EventType,
) {
    let bg = event_type.badge_rgba();
    let white = [0xFF, 0xFF, 0xFF, 0xFF];
    fill_rect_rgba(buf, width, height, PxRect { x, y, w: 10, h: 10 }, bg);
    match event_type {
        EventType::Information => {
            fill_rect_rgba(buf, width, height, PxRect { x: x + 4, y: y + 2, w: 2, h: 2 }, white);
            fill_rect_rgba(buf, width, height, PxRect { x: x + 4, y: y + 5, w: 2, h: 3 }, white);
        }
        EventType::Warning => {
            fill_rect_rgba(buf, width, height, PxRect { x: x + 4, y: y + 2, w: 2, h: 4 }, white);
            fill_rect_rgba(buf, width, height, PxRect { x: x + 4, y: y + 7, w: 2, h: 1 }, white);
        }
        EventType::Error => {
            for d in 0..6 {
                fill_rect_rgba(
                    buf,
                    width,
                    height,
                    PxRect { x: x + 2 + d, y: y + 2 + d, w: 1, h: 1 },
                    white,
                );
                fill_rect_rgba(
                    buf,
                    width,
                    height,
                    PxRect { x: x + 7 - d, y: y + 2 + d, w: 1, h: 1 },
                    white,
                );
            }
        }
        EventType::SuccessAudit => {
            fill_rect_rgba(buf, width, height, PxRect { x: x + 2, y: y + 4, w: 3, h: 3 }, white);
            fill_rect_rgba(buf, width, height, PxRect { x: x + 5, y: y + 5, w: 3, h: 1 }, white);
        }
        EventType::FailureAudit => {
            fill_rect_rgba(buf, width, height, PxRect { x: x + 3, y: y + 4, w: 4, h: 4 }, white);
            fill_rect_rgba(buf, width, height, PxRect { x: x + 4, y: y + 2, w: 2, h: 2 }, white);
        }
    }
}

fn wrap_text_lines(text: &str, max_chars: usize) -> Vec<String> {
    let mut lines = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        if current.is_empty() {
            current.push_str(word);
        } else if current.len() + 1 + word.len() <= max_chars {
            current.push(' ');
            current.push_str(word);
        } else {
            lines.push(std::mem::take(&mut current));
            current.push_str(word);
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    lines
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_counts_and_pe_metadata() {
        assert_eq!(PE_FILE_NAME, "eventvwr.msc");
        assert_eq!(PE_SNAPIN_DLL, "els.dll");
        assert_eq!(EVENTVWR_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(EVENTVWR_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_EVENTVWR.len(), PE_ACCEL_COUNT);
        assert_eq!(MENU_EVENTVWR_MAIN.len(), 4);
        assert_eq!(MENU_EVENTVWR_CONTEXT.len(), 9);
        assert_eq!(DLG_EVENTVWR_CONSOLE.controls.len(), 9);
        assert_eq!(DLG_EVENT_PROPERTIES.controls.len(), 28);
        assert_eq!(DLG_LOG_PROPERTIES_GENERAL.controls.len(), 29);
        assert_eq!(DLG_LOG_PROPERTIES_FILTER.controls.len(), 25);
        assert_eq!(DLG_FIND_EVENT.controls.len(), 24);
        assert_eq!(DLG_CLEAR_LOG_CONFIRM.controls.len(), 4);
    }

    #[test]
    fn dialog_tree_hwnd_order_matches_specs() {
        let base_hwnd = 0x0007_0000;
        for spec in EVENTVWR_DIALOGS {
            let tree =
                RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.root_hwnd, base_hwnd);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (child, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(child.hwnd, base_hwnd + 1 + i as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn scope_tree_switches_application_security_system_logs() {
        let mut ev = EventvwrMscRecomp::new();
        assert_eq!(ev.active_log, EventLogKind::Application);
        assert_eq!(ev.visible_events().len(), 8);

        // Select Security log via TVN_SELCHANGED (index 1)
        assert_eq!(
            ev.wnd_proc(
                WM_NOTIFY,
                IDC_EV_SCOPE_TREE as usize,
                make_notify_lparam(TVN_SELCHANGED, 1),
            ),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_log, EventLogKind::Security);
        assert_eq!(ev.visible_events().len(), 6);
        assert!(ev
            .dialog_tree
            .get_dlg_item_text(IDC_EV_STATUSBAR)
            .unwrap()
            .contains("Security: 6 event(s)"));

        // Select System log via TVN_SELCHANGED (index 2)
        assert_eq!(
            ev.wnd_proc(
                WM_NOTIFY,
                IDC_EV_SCOPE_TREE as usize,
                make_notify_lparam(TVN_SELCHANGED, 2),
            ),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_log, EventLogKind::System);
        assert_eq!(ev.visible_events().len(), 8);
    }

    #[test]
    fn event_properties_modal_navigation_hex_modes_and_copy() {
        let mut ev = EventvwrMscRecomp::new();

        // Double-click row 2 (Event 1000 Application Error, since NewestFirst: 8, 7, 6)
        assert_eq!(
            ev.wnd_proc(
                WM_NOTIFY,
                IDC_EV_EVENT_LIST as usize,
                make_notify_lparam(NM_DBLCLK, 2),
            ),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::EventProperties);
        assert_eq!(
            ev.dialog_tree.get_dlg_item_text(IDC_EV_PROP_EVENT_ID),
            Some("1000")
        );
        assert_eq!(
            ev.dialog_tree.get_dlg_item_text(IDC_EV_PROP_TYPE),
            Some("Error")
        );
        let bytes_dump = ev
            .dialog_tree
            .get_dlg_item_text(IDC_EV_PROP_DATA)
            .unwrap()
            .to_string();
        assert!(bytes_dump.contains("0000: 41 70 70 6c 69 63 61 74 Applicat"));

        // Switch data view to Words
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_EV_PROP_WORDS_RADIO as usize, 0),
            WndProcResult::Handled
        );
        let words_dump = ev
            .dialog_tree
            .get_dlg_item_text(IDC_EV_PROP_DATA)
            .unwrap()
            .to_string();
        assert!(words_dump.contains("0000: 6c707041"));

        // Copy to clipboard
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_EV_PROP_COPY as usize, 0),
            WndProcResult::Handled
        );
        assert!(ev.clipboard_text.contains("Event ID:\t1000"));
        assert!(ev.clipboard_text.contains("Application Error"));

        // Navigate Next and Prev
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_EV_PROP_NEXT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.selected_visible_index, 3);
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_EV_PROP_PREV as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.selected_visible_index, 2);

        // Close modal via IDOK
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::MainConsole);
    }

    #[test]
    fn filter_and_sort_commands_and_all_records_reset() {
        let mut ev = EventvwrMscRecomp::new();

        // Open Filter via Ctrl+L accelerator
        assert_eq!(
            ev.dispatch_accel(FVIRTKEY | FCONTROL, b'L' as u16),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::LogPropertiesFilter);

        // Uncheck Information and Warning so only Error remains
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_FLT_INFORMATION as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_FLT_WARNING as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::MainConsole);
        assert_eq!(ev.visible_events().len(), 1);
        assert_eq!(ev.visible_events()[0].event_id, 1000);
        assert!(ev
            .dialog_tree
            .get_dlg_item_text(IDC_EV_STATUSBAR)
            .unwrap()
            .contains("(Filter active)"));

        // Reset via View -> All Records
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_VIEW_ALL_RECORDS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.visible_events().len(), 8);

        // Sort Oldest First vs Newest First
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_VIEW_OLDEST_FIRST as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.visible_events()[0].record_number, 1);
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_VIEW_NEWEST_FIRST as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.visible_events()[0].record_number, 8);
    }

    #[test]
    fn clear_log_confirmation_and_security_audit_517() {
        let mut ev = EventvwrMscRecomp::new();

        // Clear Application log with Save (IDYES)
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_EV_BTN_CLEAR as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::ClearLogConfirm);
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDYES as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::MainConsole);
        assert_eq!(ev.visible_events().len(), 0);
        assert_eq!(ev.saved_archives.len(), 1);
        assert_eq!(ev.clear_count, 1);

        // Switch to Security log and clear without save (IDNO) -> Event 517 recorded
        ev.select_log(EventLogKind::Security);
        assert_eq!(
            ev.dispatch_accel(FVIRTKEY | FCONTROL, b'E' as u16),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::ClearLogConfirm);
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDNO as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.visible_events().len(), 1);
        assert_eq!(ev.visible_events()[0].event_id, 517);
        assert!(ev.visible_events()[0]
            .description
            .contains("audit log was cleared"));
    }

    #[test]
    fn log_properties_find_wm_size_and_render_rgba32() {
        let mut ev = EventvwrMscRecomp::new();

        // Log Properties General tab: change policy and max size
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_ACTION_LOG_PROPERTIES as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::LogPropertiesGeneral);
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_LOG_OVERWRITE_AS_NEEDED as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            ev.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_LOG_MAX_SIZE as u16, EN_CHANGE),
                2048,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.current_log().settings.max_size_kb, 2048);
        assert_eq!(
            ev.current_log().settings.overwrite_policy,
            OverwritePolicy::OverwriteAsNeeded
        );

        // Find Event via Ctrl+F
        assert_eq!(
            ev.dispatch_accel(FVIRTKEY | FCONTROL, b'F' as u16),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::FindEvent);
        ev.set_find_description("ntdll.dll");
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_FIND_NEXT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.selected_event().unwrap().event_id, 1000);
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDCANCEL as usize, 0),
            WndProcResult::Handled
        );

        // Resize and render console + Event Properties modal
        assert_eq!(
            ev.wnd_proc(WM_SIZE, 0, make_lparam(760, 460)),
            WndProcResult::Handled
        );
        assert_eq!(ev.dialog_tree.client_size.w, 760);
        assert_eq!(ev.dialog_tree.client_size.h, 460);

        let console_frame = ev.render_rgba32(760, 460);
        assert_eq!(console_frame.len(), 760 * 460 * 4);
        assert!(console_frame
            .chunks_exact(4)
            .any(|px| px != XP_DIALOG_BG_RGBA));

        // Alt+Enter opens Event Properties and renders cleanly
        assert_eq!(
            ev.dispatch_accel(FVIRTKEY | FALT, VK_RETURN),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::EventProperties);
        let prop_frame = ev.render_rgba32(400, 420);
        assert_eq!(prop_frame.len(), 400 * 420 * 4);
        assert!(prop_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        // Refresh accelerator
        assert_eq!(
            ev.dispatch_accel(FVIRTKEY, VK_F5),
            WndProcResult::Handled
        );
        assert_eq!(ev.refresh_count, 1);
    }

    #[test]
    fn live_append_event_across_logs_and_retention_policies() {
        let mut ev = EventvwrMscRecomp::new();
        let app_rec = ev.append_event(
            EventLogKind::Application,
            EventType::Error,
            "MyApp",
            "Runtime",
            4242,
            "Administrator",
            "Unhandled exception in worker thread.",
            vec![0xDE, 0xAD, 0xBE, 0xEF, 0x41, 0x42, 0x43, 0x44],
        );
        assert_eq!(app_rec, 9);
        assert_eq!(ev.visible_events().len(), 9);
        assert_eq!(ev.visible_events()[0].event_id, 4242);

        let sec_rec = ev.append_event(
            EventLogKind::Security,
            EventType::FailureAudit,
            "Security",
            "Logon/Logoff",
            529,
            "Guest",
            "Interactive logon failure.",
            Vec::new(),
        );
        assert_eq!(sec_rec, 7);
        let sec_counts = ev.log_level_counts(EventLogKind::Security);
        assert_eq!(sec_counts[3], 5); // SuccessAudit
        assert_eq!(sec_counts[4], 2); // FailureAudit

        let sys_rec = ev.append_event(
            EventLogKind::System,
            EventType::Warning,
            "Service Control Manager",
            "None",
            7031,
            "SYSTEM",
            "Spooler service terminated unexpectedly.",
            vec![0x01, 0x02, 0x03, 0x04],
        );
        assert_eq!(sys_rec, 9);
        assert_eq!(ev.log_store(EventLogKind::System).records.len(), 9);

        // Enforce DoNotOverwrite when log exceeds max_size_kb (64 KB = 65536 bytes)
        ev.current_log_mut().settings.max_size_kb = 64;
        ev.current_log_mut().settings.overwrite_policy = OverwritePolicy::DoNotOverwrite;
        let blocked = ev.append_event(
            EventLogKind::Application,
            EventType::Information,
            "MyApp",
            "None",
            101,
            "N/A",
            "Should be rejected when full.",
            Vec::new(),
        );
        assert_eq!(blocked, 0);
        assert!(ev.last_error.contains("full"));

        // OverwriteAsNeeded evicts oldest records and accepts the new entry
        ev.current_log_mut().settings.overwrite_policy = OverwritePolicy::OverwriteAsNeeded;
        let accepted = ev.append_event(
            EventLogKind::Application,
            EventType::Information,
            "MyApp",
            "None",
            102,
            "N/A",
            "Accepted after eviction.",
            Vec::new(),
        );
        assert_eq!(accepted, 10);
        assert!(ev.last_error.is_empty());
    }

    #[test]
    fn filter_by_level_source_category_and_dialog_controls() {
        let mut ev = EventvwrMscRecomp::new();
        ev.select_log(EventLogKind::System);

        // Filter by source "Service Control Manager"
        ev.set_filter_source("Service Control Manager");
        assert_eq!(ev.visible_events().len(), 2);
        assert!(ev
            .visible_events()
            .iter()
            .all(|r| r.source == "Service Control Manager"));

        // Narrow by level to Error only (no SCM errors)
        ev.set_filter_levels(false, false, true, false, false);
        assert_eq!(ev.visible_events().len(), 0);

        // Clear source to match System Error ("Disk", Event 11)
        ev.set_filter_source("(All)");
        assert_eq!(ev.visible_events().len(), 1);
        assert_eq!(ev.visible_events()[0].source, "Disk");
        assert_eq!(ev.visible_events()[0].event_id, 11);

        // Reset filter
        ev.clear_filter();
        assert_eq!(ev.visible_events().len(), 8);

        // Open Filter dialog and cycle source/category + From/To + User/Computer
        ev.open_dialog(EventvwrActiveDialog::LogPropertiesFilter);
        assert_eq!(ev.draft_filter_match_count(), 8);
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, make_wparam(IDC_FLT_SOURCE as u16, BN_CLICKED), 0),
            WndProcResult::Handled
        );
        assert_ne!(ev.draft_filter.source, "(All)");
        assert!(ev.draft_filter_match_count() < 8);

        assert_eq!(
            ev.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_FLT_FROM_MODE as u16, CBN_SELCHANGE),
                1,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            ev.dialog_tree.get_dlg_item_text(IDC_FLT_FROM_MODE),
            Some("Events on")
        );
        assert_eq!(
            ev.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_FLT_TO_MODE as u16, CBN_SELCHANGE),
                1,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            ev.dialog_tree.get_dlg_item_text(IDC_FLT_TO_MODE),
            Some("Events on")
        );

        let filter_frame = ev.render_rgba32(420, 380);
        assert_eq!(filter_frame.len(), 420 * 380 * 4);
        assert!(filter_frame
            .chunks_exact(4)
            .any(|px| px != XP_DIALOG_BG_RGBA));

        // Find dialog source and event ID dispatch
        ev.open_dialog(EventvwrActiveDialog::FindEvent);
        assert_eq!(
            ev.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_FIND_EVENT_ID as u16, EN_CHANGE),
                7036,
            ),
            WndProcResult::Handled
        );
        assert_eq!(ev.find_criteria.filter.event_id, Some(7036));
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDC_FIND_NEXT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(ev.selected_event().unwrap().event_id, 7036);
    }

    #[test]
    fn menu_commands_update_status_and_hit_test_hex_view() {
        let mut ev = EventvwrMscRecomp::new();

        // Previously no-op menu commands now update real status text
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_FILE_OPTIONS as usize, 0),
            WndProcResult::Handled
        );
        assert!(ev.status_message.contains("Console Options"));

        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_ACTION_NEW_VIEW as usize, 0),
            WndProcResult::Handled
        );
        assert!(ev.status_message.contains("New Log View"));

        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_HELP_ABOUT as usize, 0),
            WndProcResult::Handled
        );
        assert!(ev.status_message.contains("els.dll"));

        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_ACTION_SAVE_LOG as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDM_ACTION_OPEN_LOG as usize, 0),
            WndProcResult::Handled
        );
        assert!(ev.status_message.contains("Opened archived log"));

        // Resize console and hit-test scope tree + list sort + double-click Event Properties
        assert_eq!(
            ev.wnd_proc(WM_SIZE, 0, make_lparam(760, 460)),
            WndProcResult::Handled
        );
        let list_rect = ev
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_EV_EVENT_LIST)
            .unwrap()
            .rect;

        // Click list header to toggle sort order
        assert_eq!(
            ev.hit_test_click(list_rect.x + 20, list_rect.y + 8, false),
            WndProcResult::Handled
        );
        assert_eq!(ev.sort_order, EventSortOrder::OldestFirst);

        // Toggle back to NewestFirst
        assert_eq!(
            ev.hit_test_click(list_rect.x + 20, list_rect.y + 8, false),
            WndProcResult::Handled
        );
        assert_eq!(ev.sort_order, EventSortOrder::NewestFirst);

        // Double-click row 2 (Event 1000, has 16-byte ASCII payload "Application Fail")
        assert_eq!(
            ev.hit_test_click(list_rect.x + 30, list_rect.y + 21 + 2 * 17 + 4, true),
            WndProcResult::Handled
        );
        assert_eq!(ev.active_dialog, EventvwrActiveDialog::EventProperties);
        assert_eq!(ev.selected_event().unwrap().event_id, 1000);

        let bytes_frame = ev.render_rgba32(420, 420);
        // Click Words radio via hit_test_click
        let words_rect = ev
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_EV_PROP_WORDS_RADIO)
            .unwrap()
            .rect;
        assert_eq!(
            ev.hit_test_click(words_rect.x + 4, words_rect.y + 4, false),
            WndProcResult::Handled
        );
        assert_eq!(ev.data_display_mode, EventDataDisplayMode::Words);
        let words_frame = ev.render_rgba32(420, 420);
        assert_ne!(bytes_frame, words_frame);

        // Help button inside Event Properties updates status_message
        assert_eq!(
            ev.wnd_proc(WM_COMMAND, IDHELP as usize, 0),
            WndProcResult::Handled
        );
        assert!(ev.status_message.contains("Bytes/Words"));
    }

    #[test]
    fn wm_lbuttondown_switches_log_and_selects_event_with_frame_update() {
        let mut ev = EventvwrMscRecomp::new();
        ev.wnd_proc(WM_SIZE, 0, ((420isize) << 16) | 680isize);
        let frame_app = ev.render_rgba32(680, 420);

        let tree_rect = ev
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_EV_SCOPE_TREE)
            .unwrap()
            .rect;
        // Click System log (index 2 in EventLogKind::ALL)
        let click_x = tree_rect.x + 24;
        let click_y = tree_rect.y + 24 + 2 * 18 + 6;
        let lp = (((click_y as u16) as isize) << 16) | ((click_x as u16) as isize);
        assert_eq!(ev.wnd_proc(WM_LBUTTONDOWN, 1, lp), WndProcResult::Handled);
        assert_eq!(ev.active_log, EventLogKind::System);

        let frame_sys = ev.render_rgba32(680, 420);
        assert_ne!(frame_app, frame_sys);
    }
}
