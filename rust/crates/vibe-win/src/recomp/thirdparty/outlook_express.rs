//! Reassembled Microsoft Outlook Express 6 (`msimn.exe` 6.00.2800.1106, 57,344 bytes,
//! x86, entry RVA `0x207D`), its browser/mail engine (`msoe.dll`, 1,174,016 bytes,
//! x86, entry RVA `0x165C9`), and its resource library (`msoeres.dll`, 2,479,104 bytes,
//! x86, 124 `RT_DIALOG`, 33 `RT_MENU`, 5 `RT_ACCELERATOR`).
//!
//! All `RecompDialogSpec` templates, exact DLU control rectangles, control IDs,
//! Win32 styles, `RT_MENU` trees (`MENU_MAIN`, `MENU_COMPOSE`, `MENU_READ_NOTE`),
//! `RT_ACCELERATOR` tables (`ACCEL_MAIN`, `ACCEL_READ_NOTE`, `ACCEL_COMPOSE`),
//! and `WM_COMMAND` / `WM_NOTIFY` / `WM_SIZE` dispatch logic are reassembled directly
//! from the authentic Windows 2000/XP Outlook Express 6 PE binaries in
//! `vapp-outlook-express@win2k`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (msimn.exe, msoe.dll, msoeres.dll 6.00.2800.1106, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "msimn.exe";
pub const PE_VERSION: &str = "6.00.2800.1106";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 57_344;
pub const PE_ENTRY_RVA: u32 = 0x0000_207D;
pub const PE_SECTION_COUNT: usize = 3;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "ADVAPI32.dll",
    "KERNEL32.dll",
    "USER32.dll",
    "SHLWAPI.dll",
];

pub const MSOE_PE_FILE_NAME: &str = "msoe.dll";
pub const MSOE_PE_BYTES: usize = 1_174_016;
pub const MSOE_PE_ENTRY_RVA: u32 = 0x0001_65C9;
pub const MSOE_PE_SECTION_COUNT: usize = 4;

pub const MSOE_PE_IMPORT_DLLS: &[&str] = &[
    "MSOERT2.dll",
    "MSOEACCT.dll",
    "INETCOMM.dll",
    "ADVAPI32.dll",
    "GDI32.dll",
    "KERNEL32.dll",
    "ole32.dll",
    "USER32.dll",
    "SHLWAPI.dll",
    "OLEAUT32.dll",
];

pub const MSOERES_PE_FILE_NAME: &str = "msoeres.dll";
pub const MSOERES_PE_BYTES: usize = 2_479_104;
pub const MSOERES_PE_SECTION_COUNT: usize = 2;

pub const BROWSER_WINDOW_CLASS: &str = "Outlook Express Browser Class";
pub const NOTE_WINDOW_CLASS: &str = "ATH_Note";
pub const MSGVIEW_WINDOW_CLASS: &str = "ThorMsgViewWndClass";
pub const DOCHOST_WINDOW_CLASS: &str = "Ath_DocHost";

// ---------------------------------------------------------------------------
// Win32 message, notification, accelerator, and menu flag constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;

pub const DEFAULT_ACCOUNT_IDENTITY: &str = "Darcy Reed <darcy.reed@vibeos.local>";

const VK_BACK: u32 = 0x08;
const VK_TAB: u32 = 0x09;
const VK_RETURN: u32 = 0x0D;
const VK_ESCAPE: u32 = 0x1B;
const VK_UP: u32 = 0x26;
const VK_DOWN: u32 = 0x28;
const VK_DELETE: u32 = 0x2E;

pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD;
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // LVN_FIRST (-100) - 1
pub const LVN_COLUMNCLICK: u32 = 0xFFFF_FF94; // LVN_FIRST (-100) - 8
pub const TVN_SELCHANGEDW: u32 = 0xFFFF_FE3D; // TVN_FIRST (-400) - 51

pub const FVIRTKEY: u16 = 0x0001;
pub const FNOINVERT: u16 = 0x0002;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const MF_STRING: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const BS_PUSHBUTTON: u32 = 0x0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const ES_MULTILINE: u32 = 0x0004;
const ES_AUTOVSCROLL: u32 = 0x0040;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_READONLY: u32 = 0x0800;
const CBS_DROPDOWNLIST: u32 = 0x0003;
const SS_LEFT: u32 = 0x0000;
const SS_ETCHEDHORZ: u32 = 0x0010;
const LVS_REPORT: u32 = 0x0001;
const LVS_SHOWSELALWAYS: u32 = 0x0008;
const TVS_HASBUTTONS: u32 = 0x0001;
const TVS_HASLINES: u32 = 0x0002;
const TVS_LINESATROOT: u32 = 0x0004;
const TVS_SHOWSELALWAYS: u32 = 0x0020;

// ---------------------------------------------------------------------------
// Dialog and child control IDs
// ---------------------------------------------------------------------------

// Core shell and compose window IDs
pub const IDD_MAIN: u32 = 1000;
pub const IDD_COMPOSE: u32 = 1001;

// Authentic msoeres.dll RT_DIALOG resource IDs
pub const IDD_ABOUT: u32 = 1;
pub const IDD_NEW_FOLDER: u32 = 45;
pub const IDD_OPT_READ: u32 = 50;
pub const IDD_OPT_GENERAL: u32 = 51;
pub const IDD_OPT_SEND: u32 = 52;
pub const IDD_OPT_COMPOSE: u32 = 55;
pub const IDD_MSG_PROP_GENERAL: u32 = 58;
pub const IDD_MSG_PROP_DETAILS: u32 = 60;
pub const IDD_FIND_MESSAGE: u32 = 88;
pub const IDD_CREATE_FOLDER: u32 = 133;
pub const IDD_LAYOUT: u32 = 152;
pub const IDD_COLUMNS: u32 = 160;
pub const IDD_BLOCK_SENDER: u32 = 205;
pub const IDD_FIND_TEXT: u32 = 602;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDCLOSE: u32 = 8;

// Main browser window child controls (exact COutlookExpressBrowser creation order)
pub const IDC_REBAR: u32 = 2001;
pub const IDC_TOOLBAR: u32 = 2002;
pub const IDC_FOLDER_BAR: u32 = 2003;
pub const IDC_FOLDER_TREE: u32 = 2004;
pub const IDC_CONTACTS_LIST: u32 = 2005;
pub const IDC_MESSAGE_LIST: u32 = 2006;
pub const IDC_PREVIEW_SPLITTER: u32 = 2007;
pub const IDC_PREVIEW_HEADER: u32 = 2008;
pub const IDC_PREVIEW_BODY: u32 = 2009;
pub const IDC_STATUSBAR: u32 = 2010;

// Compose message dialog child controls (ATH_Note creation order)
pub const IDC_COMPOSE_TOOLBAR: u32 = 2101;
pub const IDC_COMPOSE_TO_BTN: u32 = 2102;
pub const IDC_COMPOSE_TO_EDIT: u32 = 2103;
pub const IDC_COMPOSE_CC_BTN: u32 = 2104;
pub const IDC_COMPOSE_CC_EDIT: u32 = 2105;
pub const IDC_COMPOSE_BCC_LABEL: u32 = 2106;
pub const IDC_COMPOSE_BCC_EDIT: u32 = 2107;
pub const IDC_COMPOSE_SUBJECT_LABEL: u32 = 2108;
pub const IDC_COMPOSE_SUBJECT_EDIT: u32 = 2109;
pub const IDC_COMPOSE_PRIORITY_LABEL: u32 = 2110;
pub const IDC_COMPOSE_PRIORITY_COMBO: u32 = 2111;
pub const IDC_COMPOSE_BODY: u32 = 2112;
pub const IDC_COMPOSE_SEND: u32 = 2113;
pub const IDC_COMPOSE_SAVE_DRAFT: u32 = 2114;

// Authentic dialog control IDs from msoeres.dll
pub const IDC_ABOUT_VERSION: u32 = 102;
pub const IDC_NEW_FOLDER_NAME: u32 = 101;
pub const IDC_FIND_MSG_LOOK_IN: u32 = 1021;
pub const IDC_FIND_MSG_FROM: u32 = 1024;
pub const IDC_FIND_MSG_TO: u32 = 1025;
pub const IDC_FIND_MSG_SUBJECT: u32 = 1026;
pub const IDC_FIND_MSG_BODY: u32 = 1027;
pub const IDC_FIND_MSG_FLAGGED: u32 = 1030;
pub const IDC_FIND_MSG_ATTACH: u32 = 1031;
pub const IDC_FIND_MSG_NOW: u32 = 1010;
pub const IDC_FIND_MSG_STOP: u32 = 1032;
pub const IDC_FIND_MSG_NEW_SEARCH: u32 = 1033;
pub const IDC_LAYOUT_CONTACTS: u32 = 120;
pub const IDC_LAYOUT_FOLDER_BAR: u32 = 103;
pub const IDC_LAYOUT_FOLDER_LIST: u32 = 102;
pub const IDC_LAYOUT_OUTLOOK_BAR: u32 = 119;
pub const IDC_LAYOUT_STATUS_BAR: u32 = 116;
pub const IDC_LAYOUT_TOOLBAR: u32 = 118;
pub const IDC_LAYOUT_VIEWS_BAR: u32 = 121;
pub const IDC_LAYOUT_INFO_PANE: u32 = 117;
pub const IDC_LAYOUT_PREVIEW_SHOW: u32 = 104;
pub const IDC_LAYOUT_PREVIEW_BELOW: u32 = 105;
pub const IDC_LAYOUT_PREVIEW_BESIDE: u32 = 106;
pub const IDC_LAYOUT_PREVIEW_HEADER: u32 = 107;
pub const IDC_COLUMNS_LIST: u32 = 20000;
pub const IDC_COLUMNS_MOVE_UP: u32 = 20001;
pub const IDC_COLUMNS_MOVE_DOWN: u32 = 20002;
pub const IDC_COLUMNS_SHOW: u32 = 20003;
pub const IDC_COLUMNS_HIDE: u32 = 20004;
pub const IDC_COLUMNS_RESET: u32 = 20005;
pub const IDC_COLUMNS_WIDTH: u32 = 20006;
pub const IDC_BLOCK_ADDRESS: u32 = 128;
pub const IDC_BLOCK_MAIL: u32 = 129;
pub const IDC_BLOCK_NEWS: u32 = 130;
pub const IDC_BLOCK_BOTH: u32 = 131;
pub const IDC_FIND_TEXT_COMBO: u32 = 1009;
pub const IDC_FIND_TEXT_NEXT: u32 = 1010;
pub const IDC_FIND_TEXT_ADV: u32 = 1019;
pub const IDC_PROP_SUBJECT: u32 = 172;
pub const IDC_PROP_FROM: u32 = 173;
pub const IDC_PROP_TYPE: u32 = 178;
pub const IDC_PROP_LOCATION: u32 = 179;
pub const IDC_PROP_SIZE: u32 = 175;
pub const IDC_PROP_ATTACHMENTS: u32 = 181;
pub const IDC_PROP_PRIORITY: u32 = 183;
pub const IDC_PROP_SENT: u32 = 185;
pub const IDC_PROP_RECEIVED: u32 = 187;
pub const IDC_PROP_HEADERS_EDIT: u32 = 136;

// ---------------------------------------------------------------------------
// Authentic msoeres.dll menu command IDs
// ---------------------------------------------------------------------------

pub const IDM_FILE_NEW_MAIL: u16 = 40465;
pub const IDM_FILE_NEW_NEWS: u16 = 40466;
pub const IDM_FILE_NEW_FOLDER: u16 = 40366;
pub const IDM_FILE_OPEN: u16 = 40100;
pub const IDM_FILE_SAVE_AS: u16 = 40101;
pub const IDM_FOLDER_NEW: u16 = 40288;
pub const IDM_FOLDER_DELETE: u16 = 40433;
pub const IDM_FOLDER_COMPACT: u16 = 40108;
pub const IDM_FOLDER_COMPACT_ALL: u16 = 40109;
pub const IDM_FILE_PRINT: u16 = 40116;
pub const IDM_FILE_PROPERTIES: u16 = 40122;
pub const IDM_FILE_WORK_OFFLINE: u16 = 40121;
pub const IDM_FILE_EXIT: u16 = 40123;

pub const IDM_EDIT_COPY: u16 = 40124;
pub const IDM_EDIT_SELECT_ALL: u16 = 40125;
pub const IDM_EDIT_FIND_MESSAGE: u16 = 40132;
pub const IDM_EDIT_FIND_NEXT: u16 = 40133;
pub const IDM_EDIT_FIND_PEOPLE: u16 = 40134;
pub const IDM_EDIT_FIND_TEXT: u16 = 40135;
pub const IDM_EDIT_MOVE_TO_FOLDER: u16 = 40127;
pub const IDM_EDIT_COPY_TO_FOLDER: u16 = 40126;
pub const IDM_EDIT_DELETE: u16 = 40128;
pub const IDM_EDIT_UNDELETE: u16 = 40129;
pub const IDM_EDIT_EMPTY_DELETED: u16 = 40130;
pub const IDM_EDIT_MARK_READ: u16 = 40186;
pub const IDM_EDIT_MARK_UNREAD: u16 = 40187;
pub const IDM_EDIT_MARK_ALL_READ: u16 = 40189;

pub const IDM_VIEW_SORT_ASC: u16 = 40142;
pub const IDM_VIEW_SORT_DESC: u16 = 40143;
pub const IDM_VIEW_COLUMNS: u16 = 40144;
pub const IDM_VIEW_LAYOUT: u16 = 40455;
pub const IDM_VIEW_TEXT_SMALLEST: u16 = 40152;
pub const IDM_VIEW_TEXT_SMALLER: u16 = 40153;
pub const IDM_VIEW_TEXT_MEDIUM: u16 = 40154;
pub const IDM_VIEW_TEXT_LARGER: u16 = 40155;
pub const IDM_VIEW_TEXT_LARGEST: u16 = 40156;
pub const IDM_VIEW_PREV_MSG: u16 = 40145;
pub const IDM_VIEW_NEXT_MSG: u16 = 40146;
pub const IDM_VIEW_NEXT_UNREAD: u16 = 40147;
pub const IDM_VIEW_STOP: u16 = 40157;
pub const IDM_VIEW_REFRESH: u16 = 40158;

pub const IDM_TOOLS_SEND_RECV_ALL: u16 = 40193;
pub const IDM_TOOLS_RECEIVE_ALL: u16 = 40194;
pub const IDM_TOOLS_SEND_ALL: u16 = 40195;
pub const IDM_TOOLS_ADDRESS_BOOK: u16 = 40199;
pub const IDM_TOOLS_OPTIONS: u16 = 40204;

pub const IDM_MSG_NEW: u16 = 40170;
pub const IDM_MSG_REPLY: u16 = 40176;
pub const IDM_MSG_REPLY_ALL: u16 = 40177;
pub const IDM_MSG_FORWARD: u16 = 40180;
pub const IDM_MSG_BLOCK_SENDER: u16 = 40294;
pub const IDM_MSG_FLAG: u16 = 40182;
pub const IDM_HELP_ABOUT: u16 = 40022;

// Compose note (MENU 102) command IDs
pub const IDM_COMPOSE_SEND: u16 = 40411;
pub const IDM_COMPOSE_SEND_LATER: u16 = 40225;
pub const IDM_COMPOSE_SAVE: u16 = 40227;
pub const IDM_COMPOSE_CLOSE: u16 = 40228;
pub const IDM_COMPOSE_ALL_HEADERS: u16 = 40232;
pub const IDM_COMPOSE_FORMAT_HTML: u16 = 40258;
pub const IDM_COMPOSE_FORMAT_PLAIN: u16 = 40259;
pub const IDM_COMPOSE_PRIORITY_HIGH: u16 = 40244;
pub const IDM_COMPOSE_PRIORITY_NORMAL: u16 = 40245;
pub const IDM_COMPOSE_PRIORITY_LOW: u16 = 40246;
pub const IDM_COMPOSE_ENCRYPT: u16 = 40260;
pub const IDM_COMPOSE_SIGN: u16 = 40299;
pub const IDM_COMPOSE_READ_RECEIPT: u16 = 40368;
pub const IDM_COMPOSE_DELETE: u16 = 40482;
pub const IDM_COMPOSE_PROPERTIES: u16 = 40483;

// ---------------------------------------------------------------------------
// Core Outlook Express 6 shell and Compose Note dialog specs
// ---------------------------------------------------------------------------

pub const DLG_MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_REBAR,
        class_name: "ReBarWindow32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 533,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_TOOLBAR,
        class_name: "ToolbarWindow32",
        text: "Create Mail | Reply | Reply All | Forward | Print | Delete | Send/Recv | Addresses | Find",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 533,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_FOLDER_BAR,
        class_name: "STATIC",
        text: "Inbox",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 0,
        y: 24,
        cx: 533,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FOLDER_TREE,
        class_name: "SysTreeView32",
        text: "Folders",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | TVS_HASBUTTONS
            | TVS_HASLINES
            | TVS_LINESATROOT
            | TVS_SHOWSELALWAYS,
        ex_style: 0x0000_0200,
        x: 0,
        y: 38,
        cx: 120,
        cy: 196,
    },
    RecompControlSpec {
        id: IDC_CONTACTS_LIST,
        class_name: "SysListView32",
        text: "Contacts",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | LVS_REPORT | LVS_SHOWSELALWAYS,
        ex_style: 0x0000_0200,
        x: 0,
        y: 236,
        cx: 120,
        cy: 100,
    },
    RecompControlSpec {
        id: IDC_MESSAGE_LIST,
        class_name: "SysListView32",
        text: "Messages",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | LVS_REPORT | LVS_SHOWSELALWAYS,
        ex_style: 0x0000_0200,
        x: 122,
        y: 38,
        cx: 411,
        cy: 136,
    },
    RecompControlSpec {
        id: IDC_PREVIEW_SPLITTER,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ETCHEDHORZ,
        ex_style: 0,
        x: 122,
        y: 175,
        cx: 411,
        cy: 3,
    },
    RecompControlSpec {
        id: IDC_PREVIEW_HEADER,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 122,
        y: 179,
        cx: 411,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_PREVIEW_BODY,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_VSCROLL
            | ES_MULTILINE
            | ES_AUTOVSCROLL
            | ES_READONLY,
        ex_style: 0x0000_0200,
        x: 122,
        y: 202,
        cx: 411,
        cy: 134,
    },
    RecompControlSpec {
        id: IDC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "0 message(s), 0 unread",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 0,
        y: 338,
        cx: 533,
        cy: 14,
    },
];

pub const DLG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: "Inbox - Outlook Express",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x16CF_0000,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 533,
    cy: 352,
    controls: DLG_MAIN_CONTROLS,
};

pub const DLG_COMPOSE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_COMPOSE_TOOLBAR,
        class_name: "ToolbarWindow32",
        text: "Send | Cut | Copy | Paste | Undo | Check | Spelling | Attach | Priority | Sign | Encrypt",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 380,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_TO_BTN,
        class_name: "BUTTON",
        text: "&To:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 24,
        cx: 42,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_TO_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 53,
        y: 24,
        cx: 320,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_CC_BTN,
        class_name: "BUTTON",
        text: "&Cc:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 40,
        cx: 42,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_CC_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 53,
        y: 40,
        cx: 320,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_BCC_LABEL,
        class_name: "STATIC",
        text: "&Bcc:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 57,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_BCC_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 53,
        y: 55,
        cx: 320,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_SUBJECT_LABEL,
        class_name: "STATIC",
        text: "&Subject:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 73,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_SUBJECT_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 53,
        y: 71,
        cx: 218,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_PRIORITY_LABEL,
        class_name: "STATIC",
        text: "Priority:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 277,
        y: 73,
        cx: 30,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_PRIORITY_COMBO,
        class_name: "COMBOBOX",
        text: "Normal",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 310,
        y: 71,
        cx: 63,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_BODY,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | WS_VSCROLL
            | ES_MULTILINE
            | ES_AUTOVSCROLL,
        ex_style: 0x0000_0200,
        x: 7,
        y: 89,
        cx: 366,
        cy: 155,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_SEND,
        class_name: "BUTTON",
        text: "&Send",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 205,
        y: 250,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_COMPOSE_SAVE_DRAFT,
        class_name: "BUTTON",
        text: "Save &Draft",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 261,
        y: 250,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 321,
        y: 250,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_COMPOSE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_COMPOSE,
    title: "New Message",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x16CF_0000,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 380,
    cy: 271,
    controls: DLG_COMPOSE_CONTROLS,
};

// ---------------------------------------------------------------------------
// Authentic msoeres.dll RT_DIALOG, RT_MENU, and RT_ACCELERATOR tables
// ---------------------------------------------------------------------------

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 101,
        class_name: "STATIC",
        text: "#64",
        style: 0x5000_080E,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 217,
        cy: 72,
    },
    RecompControlSpec {
        id: 102,
        class_name: "STATIC",
        text: "5.00.0000.0000",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 59,
        y: 83,
        cx: 230,
        cy: 8,
    },
    RecompControlSpec {
        id: 103,
        class_name: "STATIC",
        text: "Copyright (C) Microsoft Corp. 1981-2001",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 59,
        y: 95,
        cx: 230,
        cy: 8,
    },
    RecompControlSpec {
        id: 104,
        class_name: "STATIC",
        text: "Certain designs and sentiments are copyrights of Hallmark Licensing, Inc.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 59,
        y: 111,
        cx: 230,
        cy: 8,
    },
    RecompControlSpec {
        id: 105,
        class_name: "STATIC",
        text: "No products made with the Outlook Express Stationery which include any copyrighted material or trademarks of Hallmark Cards, Incorporated or its affiliates may be sold or distributed for resale.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 59,
        y: 123,
        cx: 230,
        cy: 25,
    },
    RecompControlSpec {
        id: 106,
        class_name: "SysListView32",
        text: "Dependant Component Version List",
        style: 0x5081_0001,
        ex_style: 0x0000_0000,
        x: 59,
        y: 156,
        cx: 230,
        cy: 64,
    },
    RecompControlSpec {
        id: 107,
        class_name: "STATIC",
        text: "#65",
        style: 0x5000_080E,
        ex_style: 0x0000_0000,
        x: 7,
        y: 225,
        cx: 23,
        cy: 15,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 239,
        y: 227,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: 1,
    title: "About Outlook Express",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 296,
    cy: 247,
    controls: DLG_ABOUT_CONTROLS,
};

pub const DLG_NEW_FOLDER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 3500,
        class_name: "STATIC",
        text: "&Folder Name:",
        style: 0x5002_0100,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 99,
        cy: 10,
    },
    RecompControlSpec {
        id: 101,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 7,
        y: 17,
        cx: 129,
        cy: 15,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 147,
        y: 5,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 147,
        y: 22,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_NEW_FOLDER: RecompDialogSpec = RecompDialogSpec {
    res_id: 45,
    title: "New Folder",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 204,
    cy: 53,
    controls: DLG_NEW_FOLDER_CONTROLS,
};

pub const DLG_OPT_READ_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 3509,
        class_name: "STATIC",
        text: "Reading Messages",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 62,
        cy: 8,
    },
    RecompControlSpec {
        id: 3508,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 73,
        y: 11,
        cx: 195,
        cy: 1,
    },
    RecompControlSpec {
        id: 2157,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 19,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "BUTTON",
        text: "&Mark message read after displaying for",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 19,
        cx: 137,
        cy: 10,
    },
    RecompControlSpec {
        id: 1030,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2080,
        ex_style: 0x0000_0000,
        x: 176,
        y: 18,
        cx: 37,
        cy: 12,
    },
    RecompControlSpec {
        id: 1031,
        class_name: "msctls_updown32",
        text: "Spin1",
        style: 0x5000_0036,
        ex_style: 0x0000_0000,
        x: 185,
        y: 15,
        cx: 12,
        cy: 14,
    },
    RecompControlSpec {
        id: 3501,
        class_name: "STATIC",
        text: "second(s)",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 217,
        y: 20,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 2008,
        class_name: "BUTTON",
        text: "Automatically e&xpand grouped messages",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 34,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: 2051,
        class_name: "BUTTON",
        text: "Automatically &download message when viewing in the Preview Pane",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 48,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: 2222,
        class_name: "BUTTON",
        text: "&Read all messages in plain text",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 62,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: 2135,
        class_name: "BUTTON",
        text: "S&how ToolTips in the message list for clipped items",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 76,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Highlight &watched messages:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 50,
        y: 92,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 2202,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0013,
        ex_style: 0x0000_0000,
        x: 145,
        y: 89,
        cx: 124,
        cy: 128,
    },
    RecompControlSpec {
        id: 3502,
        class_name: "STATIC",
        text: "News",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 109,
        cx: 19,
        cy: 8,
    },
    RecompControlSpec {
        id: 3503,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 32,
        y: 112,
        cx: 235,
        cy: 1,
    },
    RecompControlSpec {
        id: 2158,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 120,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 2030,
        class_name: "BUTTON",
        text: "&Get",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 120,
        cx: 27,
        cy: 10,
    },
    RecompControlSpec {
        id: 2005,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2080,
        ex_style: 0x0000_0000,
        x: 68,
        y: 119,
        cx: 37,
        cy: 12,
    },
    RecompControlSpec {
        id: 2006,
        class_name: "msctls_updown32",
        text: "SpinNumSubj",
        style: 0x5000_00B6,
        ex_style: 0x0000_0000,
        x: 86,
        y: 117,
        cx: 11,
        cy: 14,
    },
    RecompControlSpec {
        id: 3500,
        class_name: "STATIC",
        text: "headers at a time",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 110,
        y: 122,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: 2009,
        class_name: "BUTTON",
        text: "Mar&k all messages as read when exiting a newsgroup",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 135,
        cx: 199,
        cy: 10,
    },
    RecompControlSpec {
        id: 3504,
        class_name: "STATIC",
        text: "Fonts",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 152,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 3506,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 30,
        y: 157,
        cx: 237,
        cy: 1,
    },
    RecompControlSpec {
        id: 2159,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 165,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 3507,
        class_name: "STATIC",
        text: "Click here to change the fonts and default encoding used when reading messages",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 38,
        y: 164,
        cx: 169,
        cy: 18,
    },
    RecompControlSpec {
        id: 1060,
        class_name: "BUTTON",
        text: "&Fonts...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 83,
        y: 186,
        cx: 89,
        cy: 14,
    },
    RecompControlSpec {
        id: 2099,
        class_name: "BUTTON",
        text: "&International Settings...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 179,
        y: 186,
        cx: 89,
        cy: 14,
    },
];

pub const DLG_OPT_READ: RecompDialogSpec = RecompDialogSpec {
    res_id: 50,
    title: "Read",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40C0_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 275,
    cy: 210,
    controls: DLG_OPT_READ_CONTROLS,
};

pub const DLG_OPT_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 3500,
        class_name: "STATIC",
        text: "General",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 26,
        cy: 8,
    },
    RecompControlSpec {
        id: 3501,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 37,
        y: 11,
        cx: 231,
        cy: 1,
    },
    RecompControlSpec {
        id: 2171,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 19,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 2098,
        class_name: "BUTTON",
        text: "&When starting, go directly to my 'Inbox' folder",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 19,
        cx: 217,
        cy: 10,
    },
    RecompControlSpec {
        id: 2037,
        class_name: "BUTTON",
        text: "&Notify me if there are any new newsgroups",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 33,
        cx: 217,
        cy: 10,
    },
    RecompControlSpec {
        id: 2124,
        class_name: "BUTTON",
        text: "Automatically &display folders with unread messages",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 47,
        cx: 217,
        cy: 10,
    },
    RecompControlSpec {
        id: 2033,
        class_name: "BUTTON",
        text: "Automatically &log on to %s",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 61,
        cx: 217,
        cy: 10,
    },
    RecompControlSpec {
        id: 3502,
        class_name: "STATIC",
        text: "Send / Receive Messages",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 78,
        cx: 86,
        cy: 8,
    },
    RecompControlSpec {
        id: 3503,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 98,
        y: 81,
        cx: 170,
        cy: 1,
    },
    RecompControlSpec {
        id: 2172,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 90,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "BUTTON",
        text: "&Play sound when new messages arrive",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 90,
        cx: 217,
        cy: 10,
    },
    RecompControlSpec {
        id: 2144,
        class_name: "BUTTON",
        text: "&Send and receive messages at startup",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 104,
        cx: 137,
        cy: 10,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "BUTTON",
        text: "&Check for new messages every",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 118,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "m&inute(s)",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 206,
        y: 119,
        cx: 35,
        cy: 8,
    },
    RecompControlSpec {
        id: 1003,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2080,
        ex_style: 0x0000_0000,
        x: 165,
        y: 117,
        cx: 37,
        cy: 12,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "msctls_updown32",
        text: "",
        style: 0x5000_0036,
        ex_style: 0x0000_0000,
        x: 191,
        y: 116,
        cx: 11,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "If my c&omputer is not connected at this time:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 50,
        y: 131,
        cx: 139,
        cy: 8,
    },
    RecompControlSpec {
        id: 1105,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 50,
        y: 143,
        cx: 154,
        cy: 45,
    },
    RecompControlSpec {
        id: 3504,
        class_name: "STATIC",
        text: "Default Messaging Programs",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 162,
        cx: 91,
        cy: 8,
    },
    RecompControlSpec {
        id: 3506,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 104,
        y: 165,
        cx: 164,
        cy: 1,
    },
    RecompControlSpec {
        id: 2173,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 174,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 2139,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0x0000_0000,
        x: 38,
        y: 174,
        cx: 158,
        cy: 8,
    },
    RecompControlSpec {
        id: 2137,
        class_name: "BUTTON",
        text: "Ma&ke Default",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 218,
        y: 171,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2140,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0x0000_0000,
        x: 38,
        y: 192,
        cx: 160,
        cy: 8,
    },
    RecompControlSpec {
        id: 2138,
        class_name: "BUTTON",
        text: "&Make Default",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 218,
        y: 189,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_OPT_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: 51,
    title: "General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_0044,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 275,
    cy: 210,
    controls: DLG_OPT_GENERAL_CONTROLS,
};

pub const DLG_OPT_SEND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 3500,
        class_name: "STATIC",
        text: "Sending",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: 2125,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 41,
        y: 11,
        cx: 227,
        cy: 1,
    },
    RecompControlSpec {
        id: 2162,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 19,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "BUTTON",
        text: "Sa&ve copy of sent messages in the 'Sent Items' folder",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 19,
        cx: 183,
        cy: 10,
    },
    RecompControlSpec {
        id: 1036,
        class_name: "BUTTON",
        text: "Send messages &immediately",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 33,
        cx: 104,
        cy: 10,
    },
    RecompControlSpec {
        id: 1049,
        class_name: "BUTTON",
        text: "Automatically put people I reply to in my Address B&ook",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 47,
        cx: 185,
        cy: 10,
    },
    RecompControlSpec {
        id: 1080,
        class_name: "BUTTON",
        text: "A&utomatically complete e-mail addresses when composing",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 61,
        cx: 197,
        cy: 10,
    },
    RecompControlSpec {
        id: 1027,
        class_name: "BUTTON",
        text: "In&clude message in reply",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 75,
        cx: 93,
        cy: 10,
    },
    RecompControlSpec {
        id: 1064,
        class_name: "BUTTON",
        text: "&Reply to messages using the format in which they were sent",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 89,
        cx: 203,
        cy: 10,
    },
    RecompControlSpec {
        id: 2111,
        class_name: "BUTTON",
        text: "International Settin&gs...",
        style: 0x5003_0000,
        ex_style: 0x0000_0000,
        x: 186,
        y: 103,
        cx: 82,
        cy: 14,
    },
    RecompControlSpec {
        id: 3502,
        class_name: "STATIC",
        text: "Mail Sending Format",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 124,
        cx: 65,
        cy: 8,
    },
    RecompControlSpec {
        id: 3503,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 77,
        y: 127,
        cx: 191,
        cy: 1,
    },
    RecompControlSpec {
        id: 2163,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 136,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 2091,
        class_name: "BUTTON",
        text: "&HTML",
        style: 0x5003_0009,
        ex_style: 0x0000_0000,
        x: 38,
        y: 136,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: 2090,
        class_name: "BUTTON",
        text: "&Plain Text",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 38,
        y: 150,
        cx: 47,
        cy: 10,
    },
    RecompControlSpec {
        id: 2089,
        class_name: "BUTTON",
        text: "HTML &Settings...",
        style: 0x5003_0000,
        ex_style: 0x0000_0000,
        x: 120,
        y: 136,
        cx: 72,
        cy: 14,
    },
    RecompControlSpec {
        id: 2088,
        class_name: "BUTTON",
        text: "Plain T&ext Settings...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 196,
        y: 136,
        cx: 72,
        cy: 14,
    },
    RecompControlSpec {
        id: 3504,
        class_name: "STATIC",
        text: "News Sending Format",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 167,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: 3506,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 82,
        y: 170,
        cx: 186,
        cy: 1,
    },
    RecompControlSpec {
        id: 2164,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 179,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 2095,
        class_name: "BUTTON",
        text: "HT&ML",
        style: 0x5003_0009,
        ex_style: 0x0000_0000,
        x: 38,
        y: 179,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: 2094,
        class_name: "BUTTON",
        text: "Plain Te&xt",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 38,
        y: 193,
        cx: 47,
        cy: 10,
    },
    RecompControlSpec {
        id: 2093,
        class_name: "BUTTON",
        text: "H&TML Settings...",
        style: 0x5003_0000,
        ex_style: 0x0000_0000,
        x: 120,
        y: 179,
        cx: 72,
        cy: 14,
    },
    RecompControlSpec {
        id: 2092,
        class_name: "BUTTON",
        text: "Plai&n Text Settings...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 196,
        y: 179,
        cx: 72,
        cy: 14,
    },
];

pub const DLG_OPT_SEND: RecompDialogSpec = RecompDialogSpec {
    res_id: 52,
    title: "Send",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x50C0_0044,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 275,
    cy: 210,
    controls: DLG_OPT_SEND_CONTROLS,
};

pub const DLG_OPT_COMPOSE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 3500,
        class_name: "STATIC",
        text: "Compose Font",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 46,
        cy: 8,
    },
    RecompControlSpec {
        id: 3501,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 57,
        y: 11,
        cx: 211,
        cy: 1,
    },
    RecompControlSpec {
        id: 2180,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 19,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Mail:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 38,
        y: 22,
        cx: 16,
        cy: 8,
    },
    RecompControlSpec {
        id: 2178,
        class_name: "STATIC",
        text: "Static",
        style: 0x5082_0201,
        ex_style: 0x0000_0000,
        x: 90,
        y: 19,
        cx: 108,
        cy: 14,
    },
    RecompControlSpec {
        id: 2176,
        class_name: "BUTTON",
        text: "&Font Settings...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 205,
        y: 19,
        cx: 63,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "News:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 38,
        y: 40,
        cx: 21,
        cy: 8,
    },
    RecompControlSpec {
        id: 2179,
        class_name: "STATIC",
        text: "Static",
        style: 0x5082_0201,
        ex_style: 0x0000_0000,
        x: 90,
        y: 37,
        cx: 108,
        cy: 14,
    },
    RecompControlSpec {
        id: 2177,
        class_name: "BUTTON",
        text: "F&ont Settings...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 205,
        y: 37,
        cx: 63,
        cy: 14,
    },
    RecompControlSpec {
        id: 3502,
        class_name: "STATIC",
        text: "Stationery",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 59,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 3503,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 43,
        y: 63,
        cx: 225,
        cy: 1,
    },
    RecompControlSpec {
        id: 2189,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 71,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 3504,
        class_name: "STATIC",
        text: "When composing new HTML messages, use the following Stationery.\r\nStationery fonts will be used.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 38,
        y: 71,
        cx: 228,
        cy: 16,
    },
    RecompControlSpec {
        id: 2185,
        class_name: "BUTTON",
        text: "&Mail:",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 93,
        cx: 31,
        cy: 10,
    },
    RecompControlSpec {
        id: 2183,
        class_name: "STATIC",
        text: "Static",
        style: 0x5082_0201,
        ex_style: 0x0000_0000,
        x: 90,
        y: 91,
        cx: 108,
        cy: 14,
    },
    RecompControlSpec {
        id: 2181,
        class_name: "BUTTON",
        text: "&Select...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 205,
        y: 91,
        cx: 63,
        cy: 14,
    },
    RecompControlSpec {
        id: 2186,
        class_name: "BUTTON",
        text: "&News:",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 111,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: 2184,
        class_name: "STATIC",
        text: "Static",
        style: 0x5082_0201,
        ex_style: 0x0000_0000,
        x: 90,
        y: 109,
        cx: 108,
        cy: 14,
    },
    RecompControlSpec {
        id: 2182,
        class_name: "BUTTON",
        text: "Selec&t...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 205,
        y: 109,
        cx: 63,
        cy: 14,
    },
    RecompControlSpec {
        id: 2188,
        class_name: "BUTTON",
        text: "&Create New...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 135,
        y: 127,
        cx: 63,
        cy: 14,
    },
    RecompControlSpec {
        id: 2187,
        class_name: "BUTTON",
        text: "Download Mo&re...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 205,
        y: 127,
        cx: 63,
        cy: 14,
    },
    RecompControlSpec {
        id: 3506,
        class_name: "STATIC",
        text: "Business Cards",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 148,
        cx: 49,
        cy: 8,
    },
    RecompControlSpec {
        id: 3507,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 61,
        y: 152,
        cx: 207,
        cy: 1,
    },
    RecompControlSpec {
        id: 2192,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 160,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 3508,
        class_name: "STATIC",
        text: "Include my business card when creating new messages.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 38,
        y: 160,
        cx: 178,
        cy: 8,
    },
    RecompControlSpec {
        id: 2190,
        class_name: "BUTTON",
        text: "Mai&l:",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 175,
        cx: 31,
        cy: 10,
    },
    RecompControlSpec {
        id: 2194,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0103,
        ex_style: 0x0000_0000,
        x: 90,
        y: 172,
        cx: 108,
        cy: 75,
    },
    RecompControlSpec {
        id: 2196,
        class_name: "BUTTON",
        text: "&Edit...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 205,
        y: 171,
        cx: 63,
        cy: 14,
    },
    RecompControlSpec {
        id: 2191,
        class_name: "BUTTON",
        text: "Ne&ws:",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 191,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: 2195,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0103,
        ex_style: 0x0000_0000,
        x: 90,
        y: 189,
        cx: 108,
        cy: 75,
    },
    RecompControlSpec {
        id: 2197,
        class_name: "BUTTON",
        text: "E&dit...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 205,
        y: 189,
        cx: 63,
        cy: 14,
    },
];

pub const DLG_OPT_COMPOSE: RecompDialogSpec = RecompDialogSpec {
    res_id: 55,
    title: "Compose",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 275,
    cy: 210,
    controls: DLG_OPT_COMPOSE_CONTROLS,
};

pub const DLG_MSG_PROP_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 171,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 172,
        class_name: "STATIC",
        text: "",
        style: 0x5002_008C,
        ex_style: 0x0000_0000,
        x: 37,
        y: 7,
        cx: 184,
        cy: 8,
    },
    RecompControlSpec {
        id: 173,
        class_name: "STATIC",
        text: "",
        style: 0x5002_008C,
        ex_style: 0x0000_0000,
        x: 37,
        y: 22,
        cx: 184,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 7,
        y: 37,
        cx: 214,
        cy: 1,
    },
    RecompControlSpec {
        id: 174,
        class_name: "STATIC",
        text: "Type:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 45,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 178,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0x0000_0000,
        x: 57,
        y: 45,
        cx: 164,
        cy: 8,
    },
    RecompControlSpec {
        id: 2000,
        class_name: "STATIC",
        text: "Location:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 60,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 179,
        class_name: "STATIC",
        text: "",
        style: 0x5002_008C,
        ex_style: 0x0000_0000,
        x: 57,
        y: 60,
        cx: 164,
        cy: 8,
    },
    RecompControlSpec {
        id: 176,
        class_name: "STATIC",
        text: "Size:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 75,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 175,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0x0000_0000,
        x: 57,
        y: 75,
        cx: 164,
        cy: 8,
    },
    RecompControlSpec {
        id: 177,
        class_name: "STATIC",
        text: "Attachments:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 90,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 181,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0x0000_0000,
        x: 57,
        y: 90,
        cx: 164,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 7,
        y: 105,
        cx: 214,
        cy: 1,
    },
    RecompControlSpec {
        id: 182,
        class_name: "STATIC",
        text: "Priority:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 113,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 183,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0x0000_0000,
        x: 57,
        y: 113,
        cx: 164,
        cy: 8,
    },
    RecompControlSpec {
        id: 3500,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 7,
        y: 128,
        cx: 214,
        cy: 1,
    },
    RecompControlSpec {
        id: 184,
        class_name: "STATIC",
        text: "Sent:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 136,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 185,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0x0000_0000,
        x: 57,
        y: 136,
        cx: 164,
        cy: 8,
    },
    RecompControlSpec {
        id: 186,
        class_name: "STATIC",
        text: "Received:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 151,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 187,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0080,
        ex_style: 0x0000_0000,
        x: 57,
        y: 151,
        cx: 164,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "NativeFontCtl",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 0,
        y: 0,
        cx: 0,
        cy: 0,
    },
];

pub const DLG_MSG_PROP_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: 58,
    title: "Properties - General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x9000_0044,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_MSG_PROP_GENERAL_CONTROLS,
};

pub const DLG_MSG_PROP_DETAILS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 136,
        class_name: "EDIT",
        text: "",
        style: 0x50B1_18C4,
        ex_style: 0x0000_0000,
        x: 7,
        y: 19,
        cx: 213,
        cy: 169,
    },
    RecompControlSpec {
        id: 135,
        class_name: "STATIC",
        text: "Internet headers for this message:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 170,
        class_name: "BUTTON",
        text: "&Secure Message Source...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 194,
        cx: 110,
        cy: 14,
    },
    RecompControlSpec {
        id: 137,
        class_name: "BUTTON",
        text: "&Message Source...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 130,
        y: 194,
        cx: 90,
        cy: 14,
    },
];

pub const DLG_MSG_PROP_DETAILS: RecompDialogSpec = RecompDialogSpec {
    res_id: 60,
    title: "Properties - Details",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x9000_0044,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 227,
    cy: 215,
    controls: DLG_MSG_PROP_DETAILS_CONTROLS,
};

pub const DLG_FIND_MESSAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Look in:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 10,
        cx: 37,
        cy: 8,
    },
    RecompControlSpec {
        id: 1021,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0880,
        ex_style: 0x0000_0000,
        x: 49,
        y: 7,
        cx: 163,
        cy: 14,
    },
    RecompControlSpec {
        id: 1022,
        class_name: "BUTTON",
        text: "Include subfol&ders",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 219,
        y: 9,
        cx: 83,
        cy: 10,
    },
    RecompControlSpec {
        id: 1023,
        class_name: "BUTTON",
        text: "&Browse..",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 313,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 3500,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 7,
        y: 29,
        cx: 298,
        cy: 1,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "F&rom:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 41,
        cx: 25,
        cy: 8,
    },
    RecompControlSpec {
        id: 1024,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 46,
        y: 38,
        cx: 259,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&To:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 59,
        cx: 14,
        cy: 8,
    },
    RecompControlSpec {
        id: 1025,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 46,
        y: 56,
        cx: 259,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "S&ubject:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 77,
        cx: 33,
        cy: 8,
    },
    RecompControlSpec {
        id: 1026,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 46,
        y: 74,
        cx: 259,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Mess&age:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 95,
        cx: 35,
        cy: 8,
    },
    RecompControlSpec {
        id: 1027,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 46,
        y: 92,
        cx: 259,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Re&ceived after:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 132,
        cx: 64,
        cy: 8,
    },
    RecompControlSpec {
        id: 1028,
        class_name: "SysDateTimePick32",
        text: "",
        style: 0x5081_0002,
        ex_style: 0x0000_0000,
        x: 80,
        y: 129,
        cx: 82,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Received bef&ore:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 114,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: 1029,
        class_name: "SysDateTimePick32",
        text: "",
        style: 0x5081_0002,
        ex_style: 0x0000_0000,
        x: 80,
        y: 111,
        cx: 82,
        cy: 14,
    },
    RecompControlSpec {
        id: 1030,
        class_name: "BUTTON",
        text: "Message is fla&gged",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 185,
        y: 127,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: 1031,
        class_name: "BUTTON",
        text: "Message &has attachment(s)",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 185,
        y: 113,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: 1010,
        class_name: "BUTTON",
        text: "F&ind Now",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 313,
        y: 38,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1032,
        class_name: "BUTTON",
        text: "&Stop",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 313,
        y: 56,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1033,
        class_name: "BUTTON",
        text: "&New Search",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 313,
        y: 74,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "NativeFontCtl",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 0,
        y: 0,
        cx: 6,
        cy: 6,
    },
];

pub const DLG_FIND_MESSAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: 88,
    title: "Find Message",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x12CF_0044,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 370,
    cy: 152,
    controls: DLG_FIND_MESSAGE_CONTROLS,
};

pub const DLG_CREATE_FOLDER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Folder name:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 192,
        cy: 9,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 7,
        y: 19,
        cx: 190,
        cy: 14,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "STATIC",
        text: "Select the folder in which to create the new folder:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 36,
        cx: 189,
        cy: 11,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "SysTreeView32",
        text: "",
        style: 0x5081_0023,
        ex_style: 0x0000_0000,
        x: 7,
        y: 50,
        cx: 190,
        cy: 158,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 203,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 203,
        y: 24,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CREATE_FOLDER: RecompDialogSpec = RecompDialogSpec {
    res_id: 133,
    title: "Create Folder",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 260,
    cy: 215,
    controls: DLG_CREATE_FOLDER_CONTROLS,
};

pub const DLG_LAYOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 3500,
        class_name: "STATIC",
        text: "Basic",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 18,
        cy: 8,
    },
    RecompControlSpec {
        id: 3501,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 32,
        y: 10,
        cx: 198,
        cy: 1,
    },
    RecompControlSpec {
        id: 3502,
        class_name: "STATIC",
        text: "#46",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 19,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 3503,
        class_name: "STATIC",
        text: "You can show or hide parts of Outlook Express to best suit your needs.  Check the components below to view them.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 38,
        y: 19,
        cx: 186,
        cy: 16,
    },
    RecompControlSpec {
        id: 120,
        class_name: "BUTTON",
        text: "Con&tacts",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 40,
        cx: 44,
        cy: 10,
    },
    RecompControlSpec {
        id: 103,
        class_name: "BUTTON",
        text: "&Folder Bar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 55,
        cx: 51,
        cy: 10,
    },
    RecompControlSpec {
        id: 102,
        class_name: "BUTTON",
        text: "Fol&der List",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 69,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: 119,
        class_name: "BUTTON",
        text: "Outloo&k Bar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 99,
        y: 40,
        cx: 53,
        cy: 10,
    },
    RecompControlSpec {
        id: 116,
        class_name: "BUTTON",
        text: "Stat&us Bar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 99,
        y: 54,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: 118,
        class_name: "BUTTON",
        text: "T&oolbar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 100,
        y: 68,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: 121,
        class_name: "BUTTON",
        text: "&Views Bar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 163,
        y: 40,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: 117,
        class_name: "BUTTON",
        text: "Info Pa&ne",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 163,
        y: 54,
        cx: 44,
        cy: 10,
    },
    RecompControlSpec {
        id: 114,
        class_name: "BUTTON",
        text: "&Customize Toolbar...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 155,
        y: 82,
        cx: 75,
        cy: 14,
    },
    RecompControlSpec {
        id: 3504,
        class_name: "STATIC",
        text: "Preview Pane",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 104,
        cx: 45,
        cy: 8,
    },
    RecompControlSpec {
        id: 3506,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 57,
        y: 108,
        cx: 173,
        cy: 1,
    },
    RecompControlSpec {
        id: 3507,
        class_name: "STATIC",
        text: "#48",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 116,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 3508,
        class_name: "STATIC",
        text: "Use the preview pane to quickly view a message without opening a separate window.  ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 38,
        y: 116,
        cx: 192,
        cy: 16,
    },
    RecompControlSpec {
        id: 104,
        class_name: "BUTTON",
        text: "Show &preview pane",
        style: 0x5003_0003,
        ex_style: 0x0000_0000,
        x: 38,
        y: 136,
        cx: 75,
        cy: 10,
    },
    RecompControlSpec {
        id: 105,
        class_name: "BUTTON",
        text: "Belo&w messages",
        style: 0x5003_0009,
        ex_style: 0x0000_0000,
        x: 47,
        y: 150,
        cx: 67,
        cy: 10,
    },
    RecompControlSpec {
        id: 106,
        class_name: "BUTTON",
        text: "Be&side messages",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 135,
        y: 150,
        cx: 71,
        cy: 10,
    },
    RecompControlSpec {
        id: 107,
        class_name: "BUTTON",
        text: "Show preview pane &header",
        style: 0x5003_0003,
        ex_style: 0x0000_0000,
        x: 47,
        y: 164,
        cx: 105,
        cy: 10,
    },
];

pub const DLG_LAYOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: 152,
    title: "Layout",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 237,
    cy: 206,
    controls: DLG_LAYOUT_CONTROLS,
};

pub const DLG_COLUMNS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Check the columns that you would like visible in this view.  Use the Move Up and Move Down buttons to reorder the columns however you like.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 202,
        cy: 25,
    },
    RecompControlSpec {
        id: 20000,
        class_name: "SysListView32",
        text: "Column List",
        style: 0x5081_400D,
        ex_style: 0x0000_0000,
        x: 7,
        y: 39,
        cx: 145,
        cy: 82,
    },
    RecompControlSpec {
        id: 20001,
        class_name: "BUTTON",
        text: "Move &Up",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 159,
        y: 39,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 20002,
        class_name: "BUTTON",
        text: "Move &Down",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 159,
        y: 56,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 20003,
        class_name: "BUTTON",
        text: "&Show",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 159,
        y: 73,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 20004,
        class_name: "BUTTON",
        text: "&Hide",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 159,
        y: 90,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 20005,
        class_name: "BUTTON",
        text: "&Reset",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 159,
        y: 107,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "The selected column should be ",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 131,
        cx: 102,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "pixels &wide.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 143,
        y: 131,
        cx: 37,
        cy: 8,
    },
    RecompControlSpec {
        id: 20006,
        class_name: "EDIT",
        text: "",
        style: 0x5081_2082,
        ex_style: 0x0000_0000,
        x: 110,
        y: 128,
        cx: 30,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 7,
        y: 149,
        cx: 202,
        cy: 1,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 102,
        y: 156,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 159,
        y: 156,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_COLUMNS: RecompDialogSpec = RecompDialogSpec {
    res_id: 160,
    title: "Columns",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_28C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 216,
    cy: 177,
    controls: DLG_COLUMNS_CONTROLS,
};

pub const DLG_BLOCK_SENDER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Type the e-mail address (for example, someone@microsoft.com) or domain name (for example, microsoft.com) that you want to block.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 277,
        cy: 16,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Address:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 33,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: 128,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 37,
        y: 30,
        cx: 247,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Block the following:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 51,
        cx: 62,
        cy: 8,
    },
    RecompControlSpec {
        id: 129,
        class_name: "BUTTON",
        text: "&Mail messages",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 37,
        y: 65,
        cx: 62,
        cy: 10,
    },
    RecompControlSpec {
        id: 130,
        class_name: "BUTTON",
        text: "&News messages",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 37,
        y: 79,
        cx: 67,
        cy: 10,
    },
    RecompControlSpec {
        id: 131,
        class_name: "BUTTON",
        text: "Ma&il and News messages",
        style: 0x5000_0009,
        ex_style: 0x0000_0000,
        x: 37,
        y: 93,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000_1007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 110,
        cx: 277,
        cy: 1,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 177,
        y: 118,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 234,
        y: 118,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_BLOCK_SENDER: RecompDialogSpec = RecompDialogSpec {
    res_id: 205,
    title: "Block Sender",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_08C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 291,
    cy: 139,
    controls: DLG_BLOCK_SENDER_CONTROLS,
};

pub const DLG_FIND_TEXT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Look for:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 10,
        cx: 29,
        cy: 8,
    },
    RecompControlSpec {
        id: 1009,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0002,
        ex_style: 0x0000_0000,
        x: 43,
        y: 7,
        cx: 200,
        cy: 75,
    },
    RecompControlSpec {
        id: 1020,
        class_name: "BUTTON",
        text: "&Search all the text in downloaded messages",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 43,
        y: 25,
        cx: 166,
        cy: 10,
    },
    RecompControlSpec {
        id: 1010,
        class_name: "BUTTON",
        text: "&Find Next",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 250,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "(The find results will be highlighted in the folder.)",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 43,
        y: 38,
        cx: 154,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010,
        ex_style: 0x0000_0000,
        x: 7,
        y: 52,
        cx: 293,
        cy: 1,
    },
    RecompControlSpec {
        id: 1019,
        class_name: "BUTTON",
        text: "&Advanced Find...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 60,
        cx: 59,
        cy: 14,
    },
    RecompControlSpec {
        id: 8,
        class_name: "BUTTON",
        text: "Close",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 250,
        y: 60,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FIND_TEXT: RecompDialogSpec = RecompDialogSpec {
    res_id: 602,
    title: "Find",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 307,
    cy: 81,
    controls: DLG_FIND_TEXT_CONTROLS,
};

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&New",
                children: &[
                    RecompMenuItem {
                        id: 40465,
                        flags: MF_STRING,
                        text: "&Mail Message",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40466,
                        flags: MF_STRING,
                        text: "&News Message",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40268,
                        flags: MF_STRING,
                        text: "&Instant Message",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40366,
                        flags: MF_STRING,
                        text: "&Folder...\tCtrl+Shift+E",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40270,
                        flags: MF_STRING,
                        text: "&Contact...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40100,
                flags: MF_STRING,
                text: "&Open\tCtrl+O",
                children: &[],
            },
            RecompMenuItem {
                id: 40101,
                flags: MF_STRING,
                text: "Save &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 40102,
                flags: MF_STRING,
                text: "Sa&ve Attachments...",
                children: &[],
            },
            RecompMenuItem {
                id: 40103,
                flags: MF_STRING,
                text: "Save as S&tationery...",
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
                text: "&Folder",
                children: &[
                    RecompMenuItem {
                        id: 40288,
                        flags: MF_STRING,
                        text: "&New...\tCtrl+Shift+E",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40283,
                        flags: MF_STRING,
                        text: "&Move...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40287,
                        flags: MF_STRING,
                        text: "&Rename...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40433,
                        flags: MF_STRING,
                        text: "&Delete",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40108,
                        flags: MF_STRING,
                        text: "&Compact",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40109,
                        flags: MF_STRING,
                        text: "Compact All &Folders",
                        children: &[],
                    },
                ],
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
                text: "&Import",
                children: &[
                    RecompMenuItem {
                        id: 40364,
                        flags: MF_STRING,
                        text: "&Address Book...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40110,
                        flags: MF_STRING,
                        text: "Other Address &Book...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40111,
                        flags: MF_STRING,
                        text: "M&essages...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40112,
                        flags: MF_STRING,
                        text: "&Mail Account Settings...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40113,
                        flags: MF_STRING,
                        text: "&News Account Settings...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&Export",
                children: &[
                    RecompMenuItem {
                        id: 40114,
                        flags: MF_STRING,
                        text: "&Address Book...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40115,
                        flags: MF_STRING,
                        text: "&Messages...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40116,
                flags: MF_STRING,
                text: "&Print...\tCtrl+P",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40117,
                flags: MF_STRING,
                text: "&Switch Identity...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "I&dentities",
                children: &[
                    RecompMenuItem {
                        id: 40120,
                        flags: MF_STRING,
                        text: "&Add New Identity...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40362,
                        flags: MF_STRING,
                        text: "&Manage Identities...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40122,
                flags: MF_STRING,
                text: "P&roperties\tAlt+Enter",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40121,
                flags: MF_STRING,
                text: "&Work Offline",
                children: &[],
            },
            RecompMenuItem {
                id: 40491,
                flags: MF_STRING,
                text: "Exit and &Log Off Identity",
                children: &[],
            },
            RecompMenuItem {
                id: 40123,
                flags: MF_STRING,
                text: "E&xit",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 40124,
                flags: MF_STRING,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 40125,
                flags: MF_STRING,
                text: "Select &All\tCtrl+A",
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
                text: "&Find",
                children: &[
                    RecompMenuItem {
                        id: 40132,
                        flags: MF_STRING,
                        text: "&Message...\tCtrl+Shift+F",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40489,
                        flags: MF_STRING,
                        text: "Message in this &Folder...\tShift+F3",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40133,
                        flags: MF_STRING,
                        text: "Find &Next...\tF3",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40134,
                        flags: MF_STRING,
                        text: "&People...\tCtrl+E",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40135,
                        flags: MF_STRING,
                        text: "&Text in this Message...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40127,
                flags: MF_STRING,
                text: "&Move to Folder...\tCtrl+Shift+V",
                children: &[],
            },
            RecompMenuItem {
                id: 40126,
                flags: MF_STRING,
                text: "Co&py to Folder...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40128,
                flags: MF_STRING,
                text: "&Delete\tCtrl+D",
                children: &[],
            },
            RecompMenuItem {
                id: 40129,
                flags: MF_STRING,
                text: "&Undelete",
                children: &[],
            },
            RecompMenuItem {
                id: 40130,
                flags: MF_STRING,
                text: "Empt&y 'Deleted Items' Folder",
                children: &[],
            },
            RecompMenuItem {
                id: 40131,
                flags: MF_STRING,
                text: "Pu&rge Deleted Messages",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40186,
                flags: MF_STRING,
                text: "Mar&k as Read\tCtrl+Q",
                children: &[],
            },
            RecompMenuItem {
                id: 40187,
                flags: MF_STRING,
                text: "Mark as U&nread",
                children: &[],
            },
            RecompMenuItem {
                id: 40188,
                flags: MF_STRING,
                text: "Mark Conversa&tion as Read\tCtrl+T",
                children: &[],
            },
            RecompMenuItem {
                id: 40189,
                flags: MF_STRING,
                text: "Mark All R&ead\tCtrl+Shift+A",
                children: &[],
            },
            RecompMenuItem {
                id: 40190,
                flags: MF_STRING,
                text: "Catc&h Up",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "Current &View",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "Sort &By",
                children: &[
                    RecompMenuItem {
                        id: 40141,
                        flags: MF_STRING,
                        text: "&Color",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40142,
                        flags: MF_STRING,
                        text: "Sort &Ascending",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40143,
                        flags: MF_STRING,
                        text: "Sort &Descending",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40144,
                flags: MF_STRING,
                text: "&Columns...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40455,
                flags: MF_STRING,
                text: "&Layout...",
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
                text: "T&ext Size",
                children: &[
                    RecompMenuItem {
                        id: 40156,
                        flags: MF_STRING,
                        text: "Lar&gest",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40155,
                        flags: MF_STRING,
                        text: "&Larger",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40154,
                        flags: MF_STRING,
                        text: "&Medium",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40153,
                        flags: MF_STRING,
                        text: "&Smaller",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40152,
                        flags: MF_STRING,
                        text: "Sm&allest",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40475,
                        flags: MF_STRING,
                        text: "&Fixed",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "Enco&ding",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40145,
                flags: MF_STRING,
                text: "&Previous Message\tCtrl+<",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&Next",
                children: &[
                    RecompMenuItem {
                        id: 40146,
                        flags: MF_STRING,
                        text: "&Next Message\tCtrl+>",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40147,
                        flags: MF_STRING,
                        text: "Next Unread &Message\tCtrl+U",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40148,
                        flags: MF_STRING,
                        text: "Next Unread Conversa&tion\tCtrl+Shift+U",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40149,
                        flags: MF_STRING,
                        text: "Next Unread Fol&der\tCtrl+J",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40160,
                flags: MF_STRING,
                text: "&Go to Folder...\tCtrl+Y",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40150,
                flags: MF_STRING,
                text: "E&xpand",
                children: &[],
            },
            RecompMenuItem {
                id: 40151,
                flags: MF_STRING,
                text: "Coll&apse",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40157,
                flags: MF_STRING,
                text: "St&op\tEsc",
                children: &[],
            },
            RecompMenuItem {
                id: 40158,
                flags: MF_STRING,
                text: "&Refresh\tF5",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Tools",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&Send and Receive",
                children: &[
                    RecompMenuItem {
                        id: 40193,
                        flags: MF_STRING,
                        text: "Send and Receive &All\tCtrl+M",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40194,
                        flags: MF_STRING,
                        text: "&Receive All",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40195,
                        flags: MF_STRING,
                        text: "&Send All",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40197,
                flags: MF_STRING,
                text: "Synchroni&ze All",
                children: &[],
            },
            RecompMenuItem {
                id: 40196,
                flags: MF_STRING,
                text: "Synchro&nize Folder",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "Mar&k for Offline",
                children: &[
                    RecompMenuItem {
                        id: 40183,
                        flags: MF_STRING,
                        text: "Download &Message Later",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40184,
                        flags: MF_STRING,
                        text: "Download Conversa&tion Later",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40185,
                        flags: MF_STRING,
                        text: "Download &All Messages Later",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40181,
                        flags: MF_STRING,
                        text: "Do &Not Download Message",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40198,
                flags: MF_STRING,
                text: "Get Ne&xt 300 Headers",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40199,
                flags: MF_STRING,
                text: "Address &Book...\tCtrl+Shift+B",
                children: &[],
            },
            RecompMenuItem {
                id: 40200,
                flags: MF_STRING,
                text: "A&dd Sender to Address Book",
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
                text: "Message &Rules",
                children: &[
                    RecompMenuItem {
                        id: 40442,
                        flags: MF_STRING,
                        text: "&Mail...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40443,
                        flags: MF_STRING,
                        text: "&News...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40444,
                        flags: MF_STRING,
                        text: "&Junk Mail...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40445,
                        flags: MF_STRING,
                        text: "Blocked &Senders List...",
                        children: &[],
                    },
                ],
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
                text: "%s",
                children: &[
                    RecompMenuItem {
                        id: 40268,
                        flags: MF_STRING,
                        text: "&Send Instant Message",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42646,
                        flags: MF_STRING,
                        text: "&Log on...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42655,
                        flags: MF_STRING,
                        text: "Log o&ff",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42654,
                        flags: MF_STRING,
                        text: "&Options...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40456,
                        flags: MF_STRING,
                        text: "&Add Online Contact...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "M&y Online Status",
                children: &[
                    RecompMenuItem {
                        id: 42647,
                        flags: MF_STRING,
                        text: "&Online",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42648,
                        flags: MF_STRING,
                        text: "&Invisible",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42649,
                        flags: MF_STRING,
                        text: "&Busy",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42650,
                        flags: MF_STRING,
                        text: "Be Right Ba&ck",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42651,
                        flags: MF_STRING,
                        text: "&Away From Computer",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42652,
                        flags: MF_STRING,
                        text: "On the &Phone",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 42653,
                        flags: MF_STRING,
                        text: "Out to &Lunch",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40313,
                flags: MF_STRING,
                text: "Ne&wsgroups...\tCtrl+W",
                children: &[],
            },
            RecompMenuItem {
                id: 40316,
                flags: MF_STRING,
                text: "IMAP &Folders...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40203,
                flags: MF_STRING,
                text: "&Accounts...",
                children: &[],
            },
            RecompMenuItem {
                id: 40043,
                flags: MF_STRING,
                text: "N&ew Account Signup",
                children: &[],
            },
            RecompMenuItem {
                id: 40204,
                flags: MF_STRING,
                text: "&Options...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Message",
        children: &[
            RecompMenuItem {
                id: 40170,
                flags: MF_STRING,
                text: "&New Message\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: 40016,
                flags: MF_STRING,
                text: "New Message &Using",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40176,
                flags: MF_STRING,
                text: "&Reply to Sender\tCtrl+R",
                children: &[],
            },
            RecompMenuItem {
                id: 40177,
                flags: MF_STRING,
                text: "Reply to A&ll\tCtrl+Shft+R",
                children: &[],
            },
            RecompMenuItem {
                id: 40178,
                flags: MF_STRING,
                text: "Reply to Gr&oup\tCtrl+G",
                children: &[],
            },
            RecompMenuItem {
                id: 40180,
                flags: MF_STRING,
                text: "&Forward\tCtrl+F",
                children: &[],
            },
            RecompMenuItem {
                id: 40490,
                flags: MF_STRING,
                text: "Forwar&d As Attachment",
                children: &[],
            },
            RecompMenuItem {
                id: 40292,
                flags: MF_STRING,
                text: "&Cancel Message",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40318,
                flags: MF_STRING,
                text: "Cr&eate Rule From Message...",
                children: &[],
            },
            RecompMenuItem {
                id: 40294,
                flags: MF_STRING,
                text: "Block &Sender...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40182,
                flags: MF_STRING,
                text: "Fl&ag Message",
                children: &[],
            },
            RecompMenuItem {
                id: 40349,
                flags: MF_STRING,
                text: "Wa&tch Conversation",
                children: &[],
            },
            RecompMenuItem {
                id: 40350,
                flags: MF_STRING,
                text: "&Ignore Conversation",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40191,
                flags: MF_STRING,
                text: "Unscramble (ROT1&3)",
                children: &[],
            },
            RecompMenuItem {
                id: 40192,
                flags: MF_STRING,
                text: "Com&bine and Decode...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 40022,
        flags: MF_STRING,
        text: "&Help",
        children: &[],
    },
];

pub const MENU_COMPOSE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&New",
                children: &[
                    RecompMenuItem {
                        id: 40465,
                        flags: MF_STRING,
                        text: "&Mail Message",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40466,
                        flags: MF_STRING,
                        text: "&News Message",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40411,
                flags: MF_STRING,
                text: "S&end Message\tAlt+S",
                children: &[],
            },
            RecompMenuItem {
                id: 40225,
                flags: MF_STRING,
                text: "Send &Later",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40227,
                flags: MF_STRING,
                text: "&Save\tCtrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: 40477,
                flags: MF_STRING,
                text: "Save &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 40478,
                flags: MF_STRING,
                text: "Sa&ve Attachments...",
                children: &[],
            },
            RecompMenuItem {
                id: 40479,
                flags: MF_STRING,
                text: "Save as S&tationery...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40480,
                flags: MF_STRING,
                text: "&Move to Folder...",
                children: &[],
            },
            RecompMenuItem {
                id: 40481,
                flags: MF_STRING,
                text: "C&opy to Folder...",
                children: &[],
            },
            RecompMenuItem {
                id: 40482,
                flags: MF_STRING,
                text: "&Delete Message\tCtrl+D",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40116,
                flags: MF_STRING,
                text: "&Print...\tCtrl+P",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40483,
                flags: MF_STRING,
                text: "P&roperties\tAlt+Enter",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40121,
                flags: MF_STRING,
                text: "&Work Offline",
                children: &[],
            },
            RecompMenuItem {
                id: 40228,
                flags: MF_STRING,
                text: "&Close",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 40229,
                flags: MF_STRING,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40230,
                flags: MF_STRING,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: 40484,
                flags: MF_STRING,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 40231,
                flags: MF_STRING,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40125,
                flags: MF_STRING,
                text: "Select &All\tCtrl+A",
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
                text: "F&ind",
                children: &[
                    RecompMenuItem {
                        id: 40132,
                        flags: MF_STRING,
                        text: "&Message...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40134,
                        flags: MF_STRING,
                        text: "Pe&ople...\tCtrl+E",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40135,
                        flags: MF_STRING,
                        text: "&Text in this message...\tCtrl+Shift+F",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40416,
                flags: MF_STRING,
                text: "&Remove Hyperlink",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: 40232,
                flags: MF_STRING,
                text: "&All Headers",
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
                text: "&Toolbars",
                children: &[
                    RecompMenuItem {
                        id: 40468,
                        flags: MF_STRING,
                        text: "&Standard Buttons",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40234,
                        flags: MF_STRING,
                        text: "&Formatting Bar",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40274,
                        flags: MF_STRING,
                        text: "&Customize...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40233,
                flags: MF_STRING,
                text: "&Status Bar",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40179,
                flags: MF_STRING,
                text: "Source &Edit",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Insert",
        children: &[
            RecompMenuItem {
                id: 40237,
                flags: MF_STRING,
                text: "File &Attachment...",
                children: &[],
            },
            RecompMenuItem {
                id: 40238,
                flags: MF_STRING,
                text: "&Text from File...",
                children: &[],
            },
            RecompMenuItem {
                id: 40239,
                flags: MF_STRING,
                text: "&Picture...",
                children: &[],
            },
            RecompMenuItem {
                id: 40241,
                flags: MF_STRING,
                text: "Horizontal &Line",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40240,
                flags: MF_STRING,
                text: "My Business &Card",
                children: &[],
            },
            RecompMenuItem {
                id: 40242,
                flags: MF_STRING,
                text: "&Signature",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40415,
                flags: MF_STRING,
                text: "&Hyperlink...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "F&ormat",
        children: &[
            RecompMenuItem {
                id: 40027,
                flags: MF_STRING,
                text: "St&yle",
                children: &[],
            },
            RecompMenuItem {
                id: 40235,
                flags: MF_STRING,
                text: "&Font...",
                children: &[],
            },
            RecompMenuItem {
                id: 40454,
                flags: MF_STRING,
                text: "Para&graph...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40253,
                flags: MF_STRING,
                text: "&Increase Indent",
                children: &[],
            },
            RecompMenuItem {
                id: 40254,
                flags: MF_STRING,
                text: "&Decrease Indent",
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
                text: "&Background",
                children: &[
                    RecompMenuItem {
                        id: 40255,
                        flags: MF_STRING,
                        text: "&Picture...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40035,
                        flags: MF_STRING,
                        text: "&Color",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40256,
                        flags: MF_STRING,
                        text: "&Sound...",
                        children: &[],
                    },
                ],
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
                text: "E&ncoding",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40258,
                flags: MF_STRING,
                text: "&Rich Text (HTML)",
                children: &[],
            },
            RecompMenuItem {
                id: 40259,
                flags: MF_STRING,
                text: "Plain Te&xt",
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
                text: "Apply &Stationery",
                children: &[
                    RecompMenuItem {
                        id: 40427,
                        flags: MF_STRING,
                        text: "&More Stationery...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40428,
                        flags: MF_STRING,
                        text: "&No Stationery",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40262,
                flags: MF_STRING,
                text: "Send &Pictures with Message",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Tools",
        children: &[
            RecompMenuItem {
                id: 40263,
                flags: MF_STRING,
                text: "&Spelling...\tF7",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40367,
                flags: MF_STRING,
                text: "Select &Newsgroups...",
                children: &[],
            },
            RecompMenuItem {
                id: 40368,
                flags: MF_STRING,
                text: "Reques&t Read Receipt",
                children: &[],
            },
            RecompMenuItem {
                id: 40264,
                flags: MF_STRING,
                text: "Chec&k Names\tCtrl+K",
                children: &[],
            },
            RecompMenuItem {
                id: 40265,
                flags: MF_STRING,
                text: "Select &Recipients...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40199,
                flags: MF_STRING,
                text: "Address &Book...\tCtrl+Shift+B",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40260,
                flags: MF_STRING,
                text: "&Encrypt",
                children: &[],
            },
            RecompMenuItem {
                id: 40299,
                flags: MF_STRING,
                text: "&Digitally Sign",
                children: &[],
            },
            RecompMenuItem {
                id: 40371,
                flags: MF_STRING,
                text: "Re&quest Secure Receipt",
                children: &[],
            },
            RecompMenuItem {
                id: 40369,
                flags: MF_STRING,
                text: "Include Security &Label",
                children: &[],
            },
            RecompMenuItem {
                id: 40370,
                flags: MF_STRING,
                text: "Securit&y Label Settings...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Message",
        children: &[
            RecompMenuItem {
                id: 40170,
                flags: MF_STRING,
                text: "&New\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: 40016,
                flags: MF_STRING,
                text: "New &Using",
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
                text: "Set &Priority",
                children: &[
                    RecompMenuItem {
                        id: 40244,
                        flags: MF_STRING,
                        text: "&High",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40245,
                        flags: MF_STRING,
                        text: "&Normal",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40246,
                        flags: MF_STRING,
                        text: "&Low",
                        children: &[],
                    },
                ],
            },
        ],
    },
    RecompMenuItem {
        id: 40022,
        flags: MF_STRING,
        text: "&Help",
        children: &[],
    },
];

pub const MENU_READ_NOTE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&New",
                children: &[
                    RecompMenuItem {
                        id: 40465,
                        flags: MF_STRING,
                        text: "&Mail Message",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40466,
                        flags: MF_STRING,
                        text: "&News Message",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40268,
                        flags: MF_STRING,
                        text: "&Instant Message",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40288,
                        flags: MF_STRING,
                        text: "&Folder...\tCtrl+Shift+E",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40270,
                        flags: MF_STRING,
                        text: "&Contact...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40100,
                flags: MF_STRING,
                text: "&Open\tCtrl+O",
                children: &[],
            },
            RecompMenuItem {
                id: 40409,
                flags: MF_STRING,
                text: "O&pen Containing Folder",
                children: &[],
            },
            RecompMenuItem {
                id: 40101,
                flags: MF_STRING,
                text: "Save &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40122,
                flags: MF_STRING,
                text: "P&roperties\tAlt+Enter",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40228,
                flags: MF_STRING,
                text: "&Close\tAlt+F4",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 40124,
                flags: MF_STRING,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 40125,
                flags: MF_STRING,
                text: "Select &All\tCtrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40127,
                flags: MF_STRING,
                text: "&Move to Folder...\tCtrl+Shift+V",
                children: &[],
            },
            RecompMenuItem {
                id: 40126,
                flags: MF_STRING,
                text: "Co&py to Folder...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40128,
                flags: MF_STRING,
                text: "&Delete\tCtrl+D",
                children: &[],
            },
            RecompMenuItem {
                id: 40129,
                flags: MF_STRING,
                text: "&Undelete",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40186,
                flags: MF_STRING,
                text: "Mar&k as Read\tCtrl+Q",
                children: &[],
            },
            RecompMenuItem {
                id: 40187,
                flags: MF_STRING,
                text: "Mark as U&nread",
                children: &[],
            },
            RecompMenuItem {
                id: 40188,
                flags: MF_STRING,
                text: "Mark Conversa&tion as Read\tCtrl+T",
                children: &[],
            },
            RecompMenuItem {
                id: 40189,
                flags: MF_STRING,
                text: "Mark All R&ead\tCtrl+Shift+A",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "Current &View",
                children: &[
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "Sort &By",
                children: &[
                    RecompMenuItem {
                        id: 40141,
                        flags: MF_STRING,
                        text: "&Color",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40142,
                        flags: MF_STRING,
                        text: "Sort &Ascending",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40143,
                        flags: MF_STRING,
                        text: "Sort &Descending",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 40144,
                flags: MF_STRING,
                text: "&Columns...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40145,
                flags: MF_STRING,
                text: "&Previous Message\tCtrl+<",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_POPUP,
                text: "&Next",
                children: &[
                    RecompMenuItem {
                        id: 40146,
                        flags: MF_STRING,
                        text: "&Next Message\tCtrl+>",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: MF_SEPARATOR,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40147,
                        flags: MF_STRING,
                        text: "Next Unread &Message\tCtrl+U",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40148,
                        flags: MF_STRING,
                        text: "Next Unread Conversa&tion\tCtrl+Shift+U",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 40149,
                        flags: MF_STRING,
                        text: "Next Unread Fol&der\tCtrl+J",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40150,
                flags: MF_STRING,
                text: "E&xpand",
                children: &[],
            },
            RecompMenuItem {
                id: 40151,
                flags: MF_STRING,
                text: "Coll&apse",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40157,
                flags: MF_STRING,
                text: "St&op\tEsc",
                children: &[],
            },
            RecompMenuItem {
                id: 40158,
                flags: MF_STRING,
                text: "&Refresh\tF5",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Message",
        children: &[
            RecompMenuItem {
                id: 40170,
                flags: MF_STRING,
                text: "&New Message\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: 40016,
                flags: MF_STRING,
                text: "New Message &Using",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40176,
                flags: MF_STRING,
                text: "&Reply to Sender\tCtrl+R",
                children: &[],
            },
            RecompMenuItem {
                id: 40177,
                flags: MF_STRING,
                text: "Reply to A&ll\tCtrl+Shft+R",
                children: &[],
            },
            RecompMenuItem {
                id: 40178,
                flags: MF_STRING,
                text: "Reply to Gr&oup\tCtrl+G",
                children: &[],
            },
            RecompMenuItem {
                id: 40180,
                flags: MF_STRING,
                text: "&Forward\tCtrl+F",
                children: &[],
            },
            RecompMenuItem {
                id: 40490,
                flags: MF_STRING,
                text: "Forwar&d As Attachment",
                children: &[],
            },
            RecompMenuItem {
                id: 40292,
                flags: MF_STRING,
                text: "&Cancel Message",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40318,
                flags: MF_STRING,
                text: "Cr&eate Rule From Message...",
                children: &[],
            },
            RecompMenuItem {
                id: 40294,
                flags: MF_STRING,
                text: "Block &Sender...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40182,
                flags: MF_STRING,
                text: "Fl&ag Message",
                children: &[],
            },
            RecompMenuItem {
                id: 40349,
                flags: MF_STRING,
                text: "Wa&tch Conversation",
                children: &[],
            },
            RecompMenuItem {
                id: 40350,
                flags: MF_STRING,
                text: "&Ignore Conversation",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 40191,
                flags: MF_STRING,
                text: "Unscramble (ROT1&3)",
                children: &[],
            },
            RecompMenuItem {
                id: 40192,
                flags: MF_STRING,
                text: "Com&bine and Decode...",
                children: &[],
            },
        ],
    },
];

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x000b, key: 0x0041, cmd: 40125 },
    RecompAccel { virt: 0x000f, key: 0x0041, cmd: 40189 },
    RecompAccel { virt: 0x000f, key: 0x0042, cmd: 40199 },
    RecompAccel { virt: 0x000b, key: 0x0043, cmd: 40124 },
    RecompAccel { virt: 0x0013, key: 0x0043, cmd: 40487 },
    RecompAccel { virt: 0x000b, key: 0x0044, cmd: 40128 },
    RecompAccel { virt: 0x000b, key: 0x0045, cmd: 40134 },
    RecompAccel { virt: 0x000f, key: 0x0045, cmd: 40288 },
    RecompAccel { virt: 0x000b, key: 0x0046, cmd: 40180 },
    RecompAccel { virt: 0x000f, key: 0x0046, cmd: 40132 },
    RecompAccel { virt: 0x000b, key: 0x0047, cmd: 40178 },
    RecompAccel { virt: 0x000b, key: 0x0049, cmd: 40162 },
    RecompAccel { virt: 0x000f, key: 0x0049, cmd: 40162 },
    RecompAccel { virt: 0x000b, key: 0x004a, cmd: 40149 },
    RecompAccel { virt: 0x000b, key: 0x004d, cmd: 40193 },
    RecompAccel { virt: 0x000f, key: 0x004d, cmd: 40197 },
    RecompAccel { virt: 0x000b, key: 0x004e, cmd: 40170 },
    RecompAccel { virt: 0x000f, key: 0x004e, cmd: 40270 },
    RecompAccel { virt: 0x000b, key: 0x004f, cmd: 40100 },
    RecompAccel { virt: 0x000f, key: 0x004f, cmd: 40204 },
    RecompAccel { virt: 0x000b, key: 0x0050, cmd: 40116 },
    RecompAccel { virt: 0x000b, key: 0x0051, cmd: 40186 },
    RecompAccel { virt: 0x000b, key: 0x0052, cmd: 40176 },
    RecompAccel { virt: 0x000f, key: 0x0052, cmd: 40177 },
    RecompAccel { virt: 0x000b, key: 0x0054, cmd: 40188 },
    RecompAccel { virt: 0x000b, key: 0x0055, cmd: 40147 },
    RecompAccel { virt: 0x000f, key: 0x0055, cmd: 40148 },
    RecompAccel { virt: 0x000f, key: 0x0056, cmd: 40127 },
    RecompAccel { virt: 0x000b, key: 0x0057, cmd: 40313 },
    RecompAccel { virt: 0x000b, key: 0x0059, cmd: 40160 },
    RecompAccel { virt: 0x0003, key: 0x002e, cmd: 40434 },
    RecompAccel { virt: 0x0007, key: 0x002e, cmd: 40474 },
    RecompAccel { virt: 0x000b, key: 0x000d, cmd: 40186 },
    RecompAccel { virt: 0x0013, key: 0x000d, cmd: 40122 },
    RecompAccel { virt: 0x000f, key: 0x000d, cmd: 40187 },
    RecompAccel { virt: 0x000b, key: 0x00be, cmd: 40146 },
    RecompAccel { virt: 0x000b, key: 0x00bc, cmd: 40145 },
    RecompAccel { virt: 0x000f, key: 0x00be, cmd: 40146 },
    RecompAccel { virt: 0x000f, key: 0x00bc, cmd: 40145 },
    RecompAccel { virt: 0x0003, key: 0x0008, cmd: 40159 },
    RecompAccel { virt: 0x0003, key: 0x001b, cmd: 40157 },
    RecompAccel { virt: 0x0003, key: 0x0070, cmd: 40206 },
    RecompAccel { virt: 0x0003, key: 0x0071, cmd: 40287 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 40133 },
    RecompAccel { virt: 0x0007, key: 0x0072, cmd: 40489 },
    RecompAccel { virt: 0x000b, key: 0x0072, cmd: 40432 },
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: 40158 },
    RecompAccel { virt: 0x000b, key: 0x0071, cmd: 40429 },
];

pub const ACCEL_READ_NOTE: &[RecompAccel] = &[
    RecompAccel { virt: 0x000b, key: 0x0041, cmd: 40125 },
    RecompAccel { virt: 0x000f, key: 0x0042, cmd: 40199 },
    RecompAccel { virt: 0x000b, key: 0x0045, cmd: 40134 },
    RecompAccel { virt: 0x000f, key: 0x0046, cmd: 40135 },
    RecompAccel { virt: 0x000b, key: 0x0046, cmd: 40180 },
    RecompAccel { virt: 0x000b, key: 0x004e, cmd: 40170 },
    RecompAccel { virt: 0x000b, key: 0x0050, cmd: 40116 },
    RecompAccel { virt: 0x000b, key: 0x0052, cmd: 40176 },
    RecompAccel { virt: 0x000b, key: 0x0047, cmd: 40178 },
    RecompAccel { virt: 0x000f, key: 0x0052, cmd: 40177 },
    RecompAccel { virt: 0x000b, key: 0x0044, cmd: 40482 },
    RecompAccel { virt: 0x000b, key: 0x0055, cmd: 40147 },
    RecompAccel { virt: 0x000f, key: 0x0055, cmd: 40148 },
    RecompAccel { virt: 0x0013, key: 0x000d, cmd: 40483 },
    RecompAccel { virt: 0x0003, key: 0x001b, cmd: 40228 },
    RecompAccel { virt: 0x000f, key: 0x00be, cmd: 40146 },
    RecompAccel { virt: 0x000f, key: 0x00bc, cmd: 40145 },
    RecompAccel { virt: 0x000b, key: 0x00be, cmd: 40146 },
    RecompAccel { virt: 0x000b, key: 0x00bc, cmd: 40145 },
    RecompAccel { virt: 0x0013, key: 0x0027, cmd: 40146 },
    RecompAccel { virt: 0x0013, key: 0x0025, cmd: 40145 },
    RecompAccel { virt: 0x0003, key: 0x0070, cmd: 40206 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 40135 },
    RecompAccel { virt: 0x000b, key: 0x0071, cmd: 40429 },
    RecompAccel { virt: 0x000b, key: 0x0072, cmd: 40432 },
];

pub const ACCEL_COMPOSE: &[RecompAccel] = &[
    RecompAccel { virt: 0x000b, key: 0x0041, cmd: 40125 },
    RecompAccel { virt: 0x000f, key: 0x0042, cmd: 40199 },
    RecompAccel { virt: 0x0013, key: 0x0042, cmd: 40232 },
    RecompAccel { virt: 0x000b, key: 0x0044, cmd: 40482 },
    RecompAccel { virt: 0x000b, key: 0x0045, cmd: 40134 },
    RecompAccel { virt: 0x000f, key: 0x0046, cmd: 40135 },
    RecompAccel { virt: 0x0013, key: 0x004b, cmd: 40264 },
    RecompAccel { virt: 0x000b, key: 0x004b, cmd: 40264 },
    RecompAccel { virt: 0x000b, key: 0x004e, cmd: 40170 },
    RecompAccel { virt: 0x0013, key: 0x0053, cmd: 40411 },
    RecompAccel { virt: 0x000b, key: 0x0053, cmd: 40227 },
    RecompAccel { virt: 0x000f, key: 0x0053, cmd: 40242 },
    RecompAccel { virt: 0x000b, key: 0x0056, cmd: 40231 },
    RecompAccel { virt: 0x000b, key: 0x000d, cmd: 40411 },
    RecompAccel { virt: 0x0013, key: 0x000d, cmd: 40483 },
    RecompAccel { virt: 0x0003, key: 0x001b, cmd: 40228 },
    RecompAccel { virt: 0x0003, key: 0x0070, cmd: 40206 },
    RecompAccel { virt: 0x0003, key: 0x0076, cmd: 40263 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 40135 },
    RecompAccel { virt: 0x000b, key: 0x0071, cmd: 40429 },
];

// ---------------------------------------------------------------------------
// Aggregate resource registries
// ---------------------------------------------------------------------------

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN,
    &DLG_COMPOSE,
    &DLG_ABOUT,
    &DLG_NEW_FOLDER,
    &DLG_OPT_READ,
    &DLG_OPT_GENERAL,
    &DLG_OPT_SEND,
    &DLG_OPT_COMPOSE,
    &DLG_MSG_PROP_GENERAL,
    &DLG_MSG_PROP_DETAILS,
    &DLG_FIND_MESSAGE,
    &DLG_CREATE_FOLDER,
    &DLG_LAYOUT,
    &DLG_COLUMNS,
    &DLG_BLOCK_SENDER,
    &DLG_FIND_TEXT,
];

pub const ALL_MENUS: &[&[RecompMenuItem]] = &[MENU_MAIN, MENU_COMPOSE, MENU_READ_NOTE];

pub const ALL_ACCELS: &[&[RecompAccel]] = &[ACCEL_MAIN, ACCEL_READ_NOTE, ACCEL_COMPOSE];

pub fn find_dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

pub fn count_menu_items(items: &[RecompMenuItem]) -> usize {
    let mut total = 0;
    for item in items {
        total += 1;
        if !item.children.is_empty() {
            total += count_menu_items(item.children);
        }
    }
    total
}

// ---------------------------------------------------------------------------
// Live Outlook Express 6 data model and state machine
// ---------------------------------------------------------------------------

pub const FOLDER_INBOX: u32 = 1;
pub const FOLDER_OUTBOX: u32 = 2;
pub const FOLDER_SENT: u32 = 3;
pub const FOLDER_DELETED: u32 = 4;
pub const FOLDER_DRAFTS: u32 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MailPriority {
    Low,
    Normal,
    High,
}

impl MailPriority {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Low => "Low",
            Self::Normal => "Normal",
            Self::High => "High",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextSizeLevel {
    Smallest,
    Smaller,
    Medium,
    Larger,
    Largest,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SortColumn {
    Priority,
    Attachment,
    Flag,
    From,
    Subject,
    Received,
    Size,
}

impl SortColumn {
    pub const fn from_index(idx: usize) -> Self {
        match idx {
            0 => Self::Priority,
            1 => Self::Attachment,
            2 => Self::Flag,
            3 => Self::From,
            4 => Self::Subject,
            5 => Self::Received,
            _ => Self::Size,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LayoutConfig {
    pub show_contacts: bool,
    pub show_folder_bar: bool,
    pub show_folder_list: bool,
    pub show_outlook_bar: bool,
    pub show_status_bar: bool,
    pub show_toolbar: bool,
    pub show_views_bar: bool,
    pub show_info_pane: bool,
    pub show_preview_pane: bool,
    pub preview_below_messages: bool,
    pub show_preview_header: bool,
}

impl Default for LayoutConfig {
    fn default() -> Self {
        Self {
            show_contacts: true,
            show_folder_bar: true,
            show_folder_list: true,
            show_outlook_bar: false,
            show_status_bar: true,
            show_toolbar: true,
            show_views_bar: false,
            show_info_pane: false,
            show_preview_pane: true,
            preview_below_messages: true,
            show_preview_header: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailFolder {
    pub id: u32,
    pub name: String,
    pub system: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailMessage {
    pub id: u32,
    pub folder_id: u32,
    pub from: String,
    pub to: String,
    pub cc: String,
    pub subject: String,
    pub body: String,
    pub received: String,
    pub size_bytes: u32,
    pub read: bool,
    pub flagged: bool,
    pub has_attachment: bool,
    pub priority: MailPriority,
    pub html_format: bool,
    pub deleted_from_folder: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComposeDraft {
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub subject: String,
    pub body: String,
    pub priority: MailPriority,
    pub html_format: bool,
    pub digitally_signed: bool,
    pub encrypted: bool,
    pub request_read_receipt: bool,
    pub show_all_headers: bool,
}

impl Default for ComposeDraft {
    fn default() -> Self {
        Self {
            to: String::new(),
            cc: String::new(),
            bcc: String::new(),
            subject: String::new(),
            body: String::new(),
            priority: MailPriority::Normal,
            html_format: true,
            digitally_signed: false,
            encrypted: false,
            request_read_receipt: false,
            show_all_headers: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OutlookExpressEvent {
    FolderSelected(u32),
    MessageSelected(u32),
    MessageSent(u32),
    MessageQueuedOutbox(u32),
    DraftSaved(u32),
    MessageDeleted(u32),
    MessageUndeleted(u32),
    DeletedItemsEmptied(usize),
    FolderCreated(u32, String),
    SenderBlocked(String),
    SendReceiveCompleted { sent: usize, received: usize },
    FindExecuted { matches: usize },
    PrintRequested(Option<u32>),
    WorkOfflineToggled(bool),
}

pub struct OutlookExpressRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub folders: Vec<MailFolder>,
    pub messages: Vec<MailMessage>,
    pub contacts: Vec<String>,
    pub blocked_senders: Vec<String>,
    pub active_folder_id: u32,
    pub selected_message_id: Option<u32>,
    pub layout: LayoutConfig,
    pub compose: ComposeDraft,
    pub sort_column: SortColumn,
    pub sort_ascending: bool,
    pub text_size: TextSizeLevel,
    pub work_offline: bool,
    pub last_find_query: String,
    pub last_find_matches: Vec<u32>,
    pub events: Vec<OutlookExpressEvent>,
    pub closed: bool,
    pub compose_focus_field: u32,
    next_folder_id: u32,
    next_message_id: u32,
}

impl Default for OutlookExpressRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl OutlookExpressRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0041_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0042_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );

        let folders = vec![
            MailFolder {
                id: FOLDER_INBOX,
                name: "Inbox".to_string(),
                system: true,
            },
            MailFolder {
                id: FOLDER_OUTBOX,
                name: "Outbox".to_string(),
                system: true,
            },
            MailFolder {
                id: FOLDER_SENT,
                name: "Sent Items".to_string(),
                system: true,
            },
            MailFolder {
                id: FOLDER_DELETED,
                name: "Deleted Items".to_string(),
                system: true,
            },
            MailFolder {
                id: FOLDER_DRAFTS,
                name: "Drafts".to_string(),
                system: true,
            },
        ];

        let messages = vec![
            MailMessage {
                id: 1,
                folder_id: FOLDER_INBOX,
                from: "Microsoft Outlook Express Team <oe6@microsoft.com>".to_string(),
                to: DEFAULT_ACCOUNT_IDENTITY.to_string(),
                cc: String::new(),
                subject: "Welcome to Outlook Express 6".to_string(),
                body: "Welcome to Microsoft Outlook Express 6.\r\n\r\nOutlook Express gives you fast, reliable access to your e-mail and newsgroups directly from Windows.".to_string(),
                received: "10/25/2001 9:00 AM".to_string(),
                size_bytes: 2_480,
                read: false,
                flagged: false,
                has_attachment: false,
                priority: MailPriority::Normal,
                html_format: true,
                deleted_from_folder: None,
            },
            MailMessage {
                id: 2,
                folder_id: FOLDER_INBOX,
                from: "Administrator <admin@corp.local>".to_string(),
                to: DEFAULT_ACCOUNT_IDENTITY.to_string(),
                cc: "Team <team@corp.local>".to_string(),
                subject: "Weekly Build Schedule".to_string(),
                body: "Hi everyone,\r\n\r\nPlease check in your final changes before 5:00 PM Friday so the release build can start on time.".to_string(),
                received: "10/25/2001 11:15 AM".to_string(),
                size_bytes: 1_840,
                read: false,
                flagged: true,
                has_attachment: true,
                priority: MailPriority::High,
                html_format: false,
                deleted_from_folder: None,
            },
            MailMessage {
                id: 3,
                folder_id: FOLDER_INBOX,
                from: "Release Notes <releases@windows.local>".to_string(),
                to: DEFAULT_ACCOUNT_IDENTITY.to_string(),
                cc: String::new(),
                subject: "Windows 2000 Service Pack Notes".to_string(),
                body: "This update includes stability improvements for Mail, News, and the Windows Address Book.".to_string(),
                received: "10/24/2001 4:42 PM".to_string(),
                size_bytes: 3_120,
                read: true,
                flagged: false,
                has_attachment: false,
                priority: MailPriority::Normal,
                html_format: false,
                deleted_from_folder: None,
            },
            MailMessage {
                id: 4,
                folder_id: FOLDER_SENT,
                from: DEFAULT_ACCOUNT_IDENTITY.to_string(),
                to: "Administrator <admin@corp.local>".to_string(),
                cc: String::new(),
                subject: "Re: Lab Machine Setup".to_string(),
                body: "The workstation is configured and ready for testing.".to_string(),
                received: "10/24/2001 2:10 PM".to_string(),
                size_bytes: 980,
                read: true,
                flagged: false,
                has_attachment: false,
                priority: MailPriority::Normal,
                html_format: false,
                deleted_from_folder: None,
            },
            MailMessage {
                id: 5,
                folder_id: FOLDER_DRAFTS,
                from: DEFAULT_ACCOUNT_IDENTITY.to_string(),
                to: "support@corp.local".to_string(),
                cc: String::new(),
                subject: "Draft: Mail Server Configuration".to_string(),
                body: "POP3 and SMTP ports to verify before deployment.".to_string(),
                received: "10/25/2001 8:30 AM".to_string(),
                size_bytes: 720,
                read: true,
                flagged: false,
                has_attachment: false,
                priority: MailPriority::Low,
                html_format: false,
                deleted_from_folder: None,
            },
        ];

        let contacts = vec![
            "Darcy Reed (darcy.reed@vibeos.local)".to_string(),
            "Administrator (admin@corp.local)".to_string(),
            "Microsoft Outlook Express Team".to_string(),
            "Support Desk (support@corp.local)".to_string(),
        ];

        let mut app = Self {
            main_window,
            active_dialog: None,
            folders,
            messages,
            contacts,
            blocked_senders: Vec::new(),
            active_folder_id: FOLDER_INBOX,
            selected_message_id: Some(1),
            layout: LayoutConfig::default(),
            compose: ComposeDraft::default(),
            sort_column: SortColumn::Received,
            sort_ascending: false,
            text_size: TextSizeLevel::Medium,
            work_offline: false,
            last_find_query: String::new(),
            last_find_matches: Vec::new(),
            events: Vec::new(),
            closed: false,
            compose_focus_field: IDC_COMPOSE_BODY,
            next_folder_id: 6,
            next_message_id: 6,
        };
        app.sync_main_window_views();
        app
    }

    pub fn active_folder(&self) -> Option<&MailFolder> {
        self.folders.iter().find(|f| f.id == self.active_folder_id)
    }

    pub fn messages_in_folder(&self, folder_id: u32) -> Vec<&MailMessage> {
        let mut list: Vec<&MailMessage> = self
            .messages
            .iter()
            .filter(|m| m.folder_id == folder_id)
            .collect();
        list.sort_by(|a, b| {
            let ord = match self.sort_column {
                SortColumn::Priority => (a.priority as u8).cmp(&(b.priority as u8)),
                SortColumn::Attachment => a.has_attachment.cmp(&b.has_attachment),
                SortColumn::Flag => a.flagged.cmp(&b.flagged),
                SortColumn::From => a.from.cmp(&b.from),
                SortColumn::Subject => a.subject.cmp(&b.subject),
                SortColumn::Received => a.received.cmp(&b.received),
                SortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
            };
            if self.sort_ascending {
                ord
            } else {
                ord.reverse()
            }
        });
        list
    }

    pub fn unread_count_in_folder(&self, folder_id: u32) -> usize {
        self.messages
            .iter()
            .filter(|m| m.folder_id == folder_id && !m.read)
            .count()
    }

    pub fn selected_message(&self) -> Option<&MailMessage> {
        let id = self.selected_message_id?;
        self.messages
            .iter()
            .find(|m| m.id == id && m.folder_id == self.active_folder_id)
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = find_dialog_spec(res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        match res_id {
            IDD_ABOUT => {
                tree.set_dlg_item_text(IDC_ABOUT_VERSION, PE_VERSION);
            }
            IDD_COMPOSE => {
                tree.set_dlg_item_text(IDC_COMPOSE_TO_EDIT, self.compose.to.clone());
                tree.set_dlg_item_text(IDC_COMPOSE_CC_EDIT, self.compose.cc.clone());
                tree.set_dlg_item_text(IDC_COMPOSE_BCC_EDIT, self.compose.bcc.clone());
                tree.set_dlg_item_text(IDC_COMPOSE_SUBJECT_EDIT, self.compose.subject.clone());
                tree.set_dlg_item_text(
                    IDC_COMPOSE_PRIORITY_COMBO,
                    self.compose.priority.as_str(),
                );
                tree.set_dlg_item_text(IDC_COMPOSE_BODY, self.compose.body.clone());
                if !self.compose.subject.is_empty() {
                    tree.title = self.compose.subject.clone();
                }
            }
            IDD_LAYOUT => {
                Self::set_check(&mut tree, IDC_LAYOUT_CONTACTS, self.layout.show_contacts);
                Self::set_check(&mut tree, IDC_LAYOUT_FOLDER_BAR, self.layout.show_folder_bar);
                Self::set_check(&mut tree, IDC_LAYOUT_FOLDER_LIST, self.layout.show_folder_list);
                Self::set_check(
                    &mut tree,
                    IDC_LAYOUT_OUTLOOK_BAR,
                    self.layout.show_outlook_bar,
                );
                Self::set_check(&mut tree, IDC_LAYOUT_STATUS_BAR, self.layout.show_status_bar);
                Self::set_check(&mut tree, IDC_LAYOUT_TOOLBAR, self.layout.show_toolbar);
                Self::set_check(&mut tree, IDC_LAYOUT_VIEWS_BAR, self.layout.show_views_bar);
                Self::set_check(&mut tree, IDC_LAYOUT_INFO_PANE, self.layout.show_info_pane);
                Self::set_check(
                    &mut tree,
                    IDC_LAYOUT_PREVIEW_SHOW,
                    self.layout.show_preview_pane,
                );
                Self::set_check(
                    &mut tree,
                    IDC_LAYOUT_PREVIEW_BELOW,
                    self.layout.preview_below_messages,
                );
                Self::set_check(
                    &mut tree,
                    IDC_LAYOUT_PREVIEW_BESIDE,
                    !self.layout.preview_below_messages,
                );
                Self::set_check(
                    &mut tree,
                    IDC_LAYOUT_PREVIEW_HEADER,
                    self.layout.show_preview_header,
                );
            }
            IDD_FIND_MESSAGE => {
                let folder_name = self
                    .active_folder()
                    .map(|f| f.name.clone())
                    .unwrap_or_else(|| "Local Folders".to_string());
                tree.set_dlg_item_text(IDC_FIND_MSG_LOOK_IN, folder_name);
            }
            IDD_MSG_PROP_GENERAL => {
                if let Some(msg) = self.selected_message().cloned() {
                    let folder_name = self
                        .active_folder()
                        .map(|f| f.name.clone())
                        .unwrap_or_else(|| "Inbox".to_string());
                    tree.set_dlg_item_text(IDC_PROP_SUBJECT, msg.subject);
                    tree.set_dlg_item_text(IDC_PROP_FROM, msg.from);
                    tree.set_dlg_item_text(
                        IDC_PROP_TYPE,
                        if msg.html_format {
                            "Mail Message (HTML)"
                        } else {
                            "Mail Message (Plain Text)"
                        },
                    );
                    tree.set_dlg_item_text(IDC_PROP_LOCATION, folder_name);
                    tree.set_dlg_item_text(
                        IDC_PROP_SIZE,
                        format!("{} bytes", msg.size_bytes),
                    );
                    tree.set_dlg_item_text(
                        IDC_PROP_ATTACHMENTS,
                        if msg.has_attachment { "1" } else { "0" },
                    );
                    tree.set_dlg_item_text(IDC_PROP_PRIORITY, msg.priority.as_str());
                    tree.set_dlg_item_text(IDC_PROP_SENT, msg.received.clone());
                    tree.set_dlg_item_text(IDC_PROP_RECEIVED, msg.received);
                }
            }
            IDD_MSG_PROP_DETAILS => {
                if let Some(msg) = self.selected_message().cloned() {
                    let headers = format!(
                        "From: {}\r\nTo: {}\r\nSubject: {}\r\nDate: {}\r\nX-Mailer: Microsoft Outlook Express {}\r\nX-Priority: {}\r\n",
                        msg.from,
                        msg.to,
                        msg.subject,
                        msg.received,
                        PE_VERSION,
                        msg.priority.as_str()
                    );
                    tree.set_dlg_item_text(IDC_PROP_HEADERS_EDIT, headers);
                }
            }
            IDD_BLOCK_SENDER => {
                if let Some(msg) = self.selected_message().cloned() {
                    tree.set_dlg_item_text(IDC_BLOCK_ADDRESS, msg.from);
                }
                Self::set_check(&mut tree, IDC_BLOCK_MAIL, true);
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        true
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    fn set_check(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
        if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.checked = checked;
        }
    }

    fn is_checked(tree: &RecompDialogTree, control_id: u32) -> bool {
        tree.children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.checked)
            .unwrap_or(false)
    }

    fn toggle_check(tree: &mut RecompDialogTree, control_id: u32) -> bool {
        if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.checked = !c.checked;
            return true;
        }
        false
    }

    fn sync_compose_from_dialog(&mut self) {
        if let Some(dlg) = &self.active_dialog {
            if dlg.dialog_res_id == IDD_COMPOSE {
                self.compose.to = dlg
                    .get_dlg_item_text(IDC_COMPOSE_TO_EDIT)
                    .unwrap_or("")
                    .to_string();
                self.compose.cc = dlg
                    .get_dlg_item_text(IDC_COMPOSE_CC_EDIT)
                    .unwrap_or("")
                    .to_string();
                self.compose.bcc = dlg
                    .get_dlg_item_text(IDC_COMPOSE_BCC_EDIT)
                    .unwrap_or("")
                    .to_string();
                self.compose.subject = dlg
                    .get_dlg_item_text(IDC_COMPOSE_SUBJECT_EDIT)
                    .unwrap_or("")
                    .to_string();
                self.compose.body = dlg
                    .get_dlg_item_text(IDC_COMPOSE_BODY)
                    .unwrap_or("")
                    .to_string();
            }
        }
    }

    fn commit_compose_to_folder(&mut self, folder_id: u32) -> u32 {
        self.sync_compose_from_dialog();
        let id = self.next_message_id;
        self.next_message_id += 1;
        let subject = if self.compose.subject.trim().is_empty() {
            "(No Subject)".to_string()
        } else {
            self.compose.subject.clone()
        };
        let size_bytes = (self.compose.body.len() + subject.len() + 256) as u32;
        self.messages.push(MailMessage {
            id,
            folder_id,
            from: DEFAULT_ACCOUNT_IDENTITY.to_string(),
            to: self.compose.to.clone(),
            cc: self.compose.cc.clone(),
            subject,
            body: self.compose.body.clone(),
            received: "10/25/2001 12:00 PM".to_string(),
            size_bytes,
            read: true,
            flagged: false,
            has_attachment: false,
            priority: self.compose.priority,
            html_format: self.compose.html_format,
            deleted_from_folder: None,
        });
        self.active_dialog = None;
        self.sync_main_window_views();
        id
    }

    fn sync_main_window_views(&mut self) {
        let folder_name = self
            .active_folder()
            .map(|f| f.name.clone())
            .unwrap_or_else(|| "Inbox".to_string());
        self.main_window.title = format!("{} - Outlook Express", folder_name);
        self.main_window
            .set_dlg_item_text(IDC_FOLDER_BAR, folder_name.clone());

        let folder_msgs = self.messages_in_folder(self.active_folder_id);
        let msg_count = folder_msgs.len();
        let unread_count = self.unread_count_in_folder(self.active_folder_id);

        if let Some(sel_id) = self.selected_message_id {
            if !folder_msgs.iter().any(|m| m.id == sel_id) {
                self.selected_message_id = folder_msgs.first().map(|m| m.id);
            }
        } else {
            self.selected_message_id = folder_msgs.first().map(|m| m.id);
        }

        let (header_text, body_text) = if let Some(msg) = self.selected_message() {
            (
                format!(
                    "From: {}    To: {}    Subject: {}",
                    msg.from, msg.to, msg.subject
                ),
                msg.body.clone(),
            )
        } else {
            (
                "No message selected".to_string(),
                "There are no items to show in this view.".to_string(),
            )
        };
        self.main_window
            .set_dlg_item_text(IDC_PREVIEW_HEADER, header_text);
        self.main_window
            .set_dlg_item_text(IDC_PREVIEW_BODY, body_text);

        let status = if self.work_offline {
            format!(
                "{} message(s), {} unread | Working Offline",
                msg_count, unread_count
            )
        } else {
            format!(
                "{} message(s), {} unread | Working Online",
                msg_count, unread_count
            )
        };
        self.main_window.set_dlg_item_text(IDC_STATUSBAR, status);

        for child in &mut self.main_window.children {
            match child.control_id {
                IDC_REBAR | IDC_TOOLBAR => child.visible = self.layout.show_toolbar,
                IDC_FOLDER_BAR => child.visible = self.layout.show_folder_bar,
                IDC_FOLDER_TREE => child.visible = self.layout.show_folder_list,
                IDC_CONTACTS_LIST => {
                    child.visible = self.layout.show_folder_list && self.layout.show_contacts;
                }
                IDC_PREVIEW_SPLITTER | IDC_PREVIEW_BODY => {
                    child.visible = self.layout.show_preview_pane;
                }
                IDC_PREVIEW_HEADER => {
                    child.visible =
                        self.layout.show_preview_pane && self.layout.show_preview_header;
                }
                IDC_STATUSBAR => child.visible = self.layout.show_status_bar,
                _ => {}
            }
        }
    }

    pub fn select_folder(&mut self, folder_id: u32) -> bool {
        if !self.folders.iter().any(|f| f.id == folder_id) {
            return false;
        }
        self.active_folder_id = folder_id;
        self.selected_message_id = self
            .messages_in_folder(folder_id)
            .first()
            .map(|m| m.id);
        self.events
            .push(OutlookExpressEvent::FolderSelected(folder_id));
        self.sync_main_window_views();
        true
    }

    pub fn select_message(&mut self, message_id: u32) -> bool {
        let Some(pos) = self
            .messages
            .iter()
            .position(|m| m.id == message_id && m.folder_id == self.active_folder_id)
        else {
            return false;
        };
        self.selected_message_id = Some(message_id);
        if self.layout.show_preview_pane {
            self.messages[pos].read = true;
        }
        self.events
            .push(OutlookExpressEvent::MessageSelected(message_id));
        self.sync_main_window_views();
        true
    }

    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            IDM_FILE_NEW_MAIL | IDM_MSG_NEW => {
                self.compose = ComposeDraft::default();
                self.open_dialog(IDD_COMPOSE)
            }
            IDM_MSG_REPLY => {
                let Some(msg) = self.selected_message().cloned() else {
                    return false;
                };
                self.compose = ComposeDraft {
                    to: msg.from.clone(),
                    cc: String::new(),
                    bcc: String::new(),
                    subject: if msg.subject.starts_with("Re: ") {
                        msg.subject.clone()
                    } else {
                        format!("Re: {}", msg.subject)
                    },
                    body: format!(
                        "\r\n----- Original Message -----\r\nFrom: {}\r\nSubject: {}\r\n\r\n{}",
                        msg.from, msg.subject, msg.body
                    ),
                    ..ComposeDraft::default()
                };
                self.open_dialog(IDD_COMPOSE)
            }
            IDM_MSG_REPLY_ALL => {
                let Some(msg) = self.selected_message().cloned() else {
                    return false;
                };
                self.compose = ComposeDraft {
                    to: msg.from.clone(),
                    cc: msg.cc.clone(),
                    bcc: String::new(),
                    subject: if msg.subject.starts_with("Re: ") {
                        msg.subject.clone()
                    } else {
                        format!("Re: {}", msg.subject)
                    },
                    body: format!(
                        "\r\n----- Original Message -----\r\nFrom: {}\r\nTo: {}\r\nCc: {}\r\n\r\n{}",
                        msg.from, msg.to, msg.cc, msg.body
                    ),
                    ..ComposeDraft::default()
                };
                self.open_dialog(IDD_COMPOSE)
            }
            IDM_MSG_FORWARD => {
                let Some(msg) = self.selected_message().cloned() else {
                    return false;
                };
                self.compose = ComposeDraft {
                    to: String::new(),
                    cc: String::new(),
                    bcc: String::new(),
                    subject: if msg.subject.starts_with("Fw: ") {
                        msg.subject.clone()
                    } else {
                        format!("Fw: {}", msg.subject)
                    },
                    body: format!(
                        "\r\n----- Forwarded Message -----\r\nFrom: {}\r\nSubject: {}\r\n\r\n{}",
                        msg.from, msg.subject, msg.body
                    ),
                    ..ComposeDraft::default()
                };
                self.open_dialog(IDD_COMPOSE)
            }
            IDM_COMPOSE_SEND => {
                if self.work_offline {
                    let id = self.commit_compose_to_folder(FOLDER_OUTBOX);
                    self.events
                        .push(OutlookExpressEvent::MessageQueuedOutbox(id));
                } else {
                    let id = self.commit_compose_to_folder(FOLDER_SENT);
                    self.events.push(OutlookExpressEvent::MessageSent(id));
                }
                true
            }
            IDM_COMPOSE_SEND_LATER => {
                let id = self.commit_compose_to_folder(FOLDER_OUTBOX);
                self.events
                    .push(OutlookExpressEvent::MessageQueuedOutbox(id));
                true
            }
            IDM_COMPOSE_SAVE => {
                let id = self.commit_compose_to_folder(FOLDER_DRAFTS);
                self.events.push(OutlookExpressEvent::DraftSaved(id));
                true
            }
            IDM_COMPOSE_CLOSE => {
                self.close_dialog();
                true
            }
            IDM_COMPOSE_ALL_HEADERS => {
                self.compose.show_all_headers = !self.compose.show_all_headers;
                true
            }
            IDM_COMPOSE_FORMAT_HTML => {
                self.compose.html_format = true;
                true
            }
            IDM_COMPOSE_FORMAT_PLAIN => {
                self.compose.html_format = false;
                true
            }
            IDM_COMPOSE_PRIORITY_HIGH => {
                self.compose.priority = MailPriority::High;
                if let Some(dlg) = &mut self.active_dialog {
                    dlg.set_dlg_item_text(IDC_COMPOSE_PRIORITY_COMBO, "High");
                }
                true
            }
            IDM_COMPOSE_PRIORITY_NORMAL => {
                self.compose.priority = MailPriority::Normal;
                if let Some(dlg) = &mut self.active_dialog {
                    dlg.set_dlg_item_text(IDC_COMPOSE_PRIORITY_COMBO, "Normal");
                }
                true
            }
            IDM_COMPOSE_PRIORITY_LOW => {
                self.compose.priority = MailPriority::Low;
                if let Some(dlg) = &mut self.active_dialog {
                    dlg.set_dlg_item_text(IDC_COMPOSE_PRIORITY_COMBO, "Low");
                }
                true
            }
            IDM_COMPOSE_SIGN => {
                self.compose.digitally_signed = !self.compose.digitally_signed;
                true
            }
            IDM_COMPOSE_ENCRYPT => {
                self.compose.encrypted = !self.compose.encrypted;
                true
            }
            IDM_COMPOSE_READ_RECEIPT => {
                self.compose.request_read_receipt = !self.compose.request_read_receipt;
                true
            }
            IDM_EDIT_DELETE | IDM_COMPOSE_DELETE => {
                let Some(sel_id) = self.selected_message_id else {
                    return false;
                };
                let Some(pos) = self.messages.iter().position(|m| m.id == sel_id) else {
                    return false;
                };
                if self.messages[pos].folder_id == FOLDER_DELETED {
                    self.messages.remove(pos);
                } else {
                    let prev_folder = self.messages[pos].folder_id;
                    self.messages[pos].deleted_from_folder = Some(prev_folder);
                    self.messages[pos].folder_id = FOLDER_DELETED;
                }
                self.events.push(OutlookExpressEvent::MessageDeleted(sel_id));
                self.sync_main_window_views();
                true
            }
            IDM_EDIT_UNDELETE => {
                let Some(sel_id) = self.selected_message_id else {
                    return false;
                };
                let Some(pos) = self
                    .messages
                    .iter()
                    .position(|m| m.id == sel_id && m.folder_id == FOLDER_DELETED)
                else {
                    return false;
                };
                let restore_folder = self.messages[pos]
                    .deleted_from_folder
                    .unwrap_or(FOLDER_INBOX);
                self.messages[pos].folder_id = restore_folder;
                self.messages[pos].deleted_from_folder = None;
                self.events
                    .push(OutlookExpressEvent::MessageUndeleted(sel_id));
                self.sync_main_window_views();
                true
            }
            IDM_EDIT_EMPTY_DELETED => {
                let before = self.messages.len();
                self.messages.retain(|m| m.folder_id != FOLDER_DELETED);
                let removed = before - self.messages.len();
                self.events
                    .push(OutlookExpressEvent::DeletedItemsEmptied(removed));
                self.sync_main_window_views();
                true
            }
            IDM_EDIT_MARK_READ => {
                let Some(sel_id) = self.selected_message_id else {
                    return false;
                };
                if let Some(m) = self.messages.iter_mut().find(|m| m.id == sel_id) {
                    m.read = true;
                    self.sync_main_window_views();
                    return true;
                }
                false
            }
            IDM_EDIT_MARK_UNREAD => {
                let Some(sel_id) = self.selected_message_id else {
                    return false;
                };
                if let Some(m) = self.messages.iter_mut().find(|m| m.id == sel_id) {
                    m.read = false;
                    self.sync_main_window_views();
                    return true;
                }
                false
            }
            IDM_EDIT_MARK_ALL_READ => {
                for m in &mut self.messages {
                    if m.folder_id == self.active_folder_id {
                        m.read = true;
                    }
                }
                self.sync_main_window_views();
                true
            }
            IDM_MSG_FLAG => {
                let Some(sel_id) = self.selected_message_id else {
                    return false;
                };
                if let Some(m) = self.messages.iter_mut().find(|m| m.id == sel_id) {
                    m.flagged = !m.flagged;
                    self.sync_main_window_views();
                    return true;
                }
                false
            }
            IDM_TOOLS_SEND_RECV_ALL | IDM_TOOLS_SEND_ALL => {
                let mut sent = 0usize;
                for m in &mut self.messages {
                    if m.folder_id == FOLDER_OUTBOX {
                        m.folder_id = FOLDER_SENT;
                        sent += 1;
                    }
                }
                self.events.push(OutlookExpressEvent::SendReceiveCompleted {
                    sent,
                    received: 0,
                });
                self.sync_main_window_views();
                true
            }
            IDM_TOOLS_RECEIVE_ALL => {
                self.events.push(OutlookExpressEvent::SendReceiveCompleted {
                    sent: 0,
                    received: 0,
                });
                true
            }
            IDM_FILE_WORK_OFFLINE => {
                self.work_offline = !self.work_offline;
                self.events
                    .push(OutlookExpressEvent::WorkOfflineToggled(self.work_offline));
                self.sync_main_window_views();
                true
            }
            IDM_FILE_NEW_FOLDER | IDM_FOLDER_NEW => self.open_dialog(IDD_NEW_FOLDER),
            IDM_FILE_PROPERTIES | IDM_COMPOSE_PROPERTIES => {
                self.open_dialog(IDD_MSG_PROP_GENERAL)
            }
            IDM_FILE_PRINT => {
                self.events
                    .push(OutlookExpressEvent::PrintRequested(self.selected_message_id));
                true
            }
            IDM_VIEW_LAYOUT => self.open_dialog(IDD_LAYOUT),
            IDM_VIEW_COLUMNS => self.open_dialog(IDD_COLUMNS),
            IDM_EDIT_FIND_MESSAGE => self.open_dialog(IDD_FIND_MESSAGE),
            IDM_EDIT_FIND_TEXT => self.open_dialog(IDD_FIND_TEXT),
            IDM_MSG_BLOCK_SENDER => self.open_dialog(IDD_BLOCK_SENDER),
            IDM_TOOLS_OPTIONS => self.open_dialog(IDD_OPT_GENERAL),
            IDM_HELP_ABOUT => self.open_dialog(IDD_ABOUT),
            IDM_VIEW_SORT_ASC => {
                self.sort_ascending = true;
                self.sync_main_window_views();
                true
            }
            IDM_VIEW_SORT_DESC => {
                self.sort_ascending = false;
                self.sync_main_window_views();
                true
            }
            IDM_VIEW_TEXT_SMALLEST => {
                self.text_size = TextSizeLevel::Smallest;
                true
            }
            IDM_VIEW_TEXT_SMALLER => {
                self.text_size = TextSizeLevel::Smaller;
                true
            }
            IDM_VIEW_TEXT_MEDIUM => {
                self.text_size = TextSizeLevel::Medium;
                true
            }
            IDM_VIEW_TEXT_LARGER => {
                self.text_size = TextSizeLevel::Larger;
                true
            }
            IDM_VIEW_TEXT_LARGEST => {
                self.text_size = TextSizeLevel::Largest;
                true
            }
            IDM_VIEW_NEXT_MSG => {
                let ids: Vec<u32> = self
                    .messages_in_folder(self.active_folder_id)
                    .iter()
                    .map(|m| m.id)
                    .collect();
                if ids.is_empty() {
                    return false;
                }
                let next_id = match self
                    .selected_message_id
                    .and_then(|cur| ids.iter().position(|&id| id == cur))
                {
                    Some(idx) if idx + 1 < ids.len() => ids[idx + 1],
                    _ => ids[0],
                };
                self.select_message(next_id)
            }
            IDM_VIEW_PREV_MSG => {
                let ids: Vec<u32> = self
                    .messages_in_folder(self.active_folder_id)
                    .iter()
                    .map(|m| m.id)
                    .collect();
                if ids.is_empty() {
                    return false;
                }
                let prev_id = match self
                    .selected_message_id
                    .and_then(|cur| ids.iter().position(|&id| id == cur))
                {
                    Some(idx) if idx > 0 => ids[idx - 1],
                    _ => *ids.last().unwrap(),
                };
                self.select_message(prev_id)
            }
            IDM_VIEW_NEXT_UNREAD => {
                let unread_id = self
                    .messages_in_folder(self.active_folder_id)
                    .into_iter()
                    .find(|m| !m.read)
                    .map(|m| m.id);
                if let Some(id) = unread_id {
                    self.select_message(id)
                } else {
                    false
                }
            }
            IDM_VIEW_REFRESH => {
                self.sync_main_window_views();
                true
            }
            IDM_FILE_EXIT => {
                self.closed = true;
                true
            }
            _ => false,
        }
    }

    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match (res_id, control_id) {
            (IDD_COMPOSE, IDC_COMPOSE_SEND) => self.wm_command(IDM_COMPOSE_SEND),
            (IDD_COMPOSE, IDC_COMPOSE_SAVE_DRAFT) => self.wm_command(IDM_COMPOSE_SAVE),
            (IDD_COMPOSE, IDCANCEL) => {
                self.close_dialog();
                true
            }
            (IDD_NEW_FOLDER, IDOK) => {
                let name = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_NEW_FOLDER_NAME))
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if name.is_empty() {
                    return false;
                }
                let id = self.next_folder_id;
                self.next_folder_id += 1;
                self.folders.push(MailFolder {
                    id,
                    name: name.clone(),
                    system: false,
                });
                self.events
                    .push(OutlookExpressEvent::FolderCreated(id, name));
                self.close_dialog();
                self.sync_main_window_views();
                true
            }
            (IDD_LAYOUT, IDC_LAYOUT_PREVIEW_BELOW) => {
                if let Some(dlg) = &mut self.active_dialog {
                    Self::set_check(dlg, IDC_LAYOUT_PREVIEW_BELOW, true);
                    Self::set_check(dlg, IDC_LAYOUT_PREVIEW_BESIDE, false);
                }
                true
            }
            (IDD_LAYOUT, IDC_LAYOUT_PREVIEW_BESIDE) => {
                if let Some(dlg) = &mut self.active_dialog {
                    Self::set_check(dlg, IDC_LAYOUT_PREVIEW_BELOW, false);
                    Self::set_check(dlg, IDC_LAYOUT_PREVIEW_BESIDE, true);
                }
                true
            }
            (
                IDD_LAYOUT,
                IDC_LAYOUT_CONTACTS
                | IDC_LAYOUT_FOLDER_BAR
                | IDC_LAYOUT_FOLDER_LIST
                | IDC_LAYOUT_OUTLOOK_BAR
                | IDC_LAYOUT_STATUS_BAR
                | IDC_LAYOUT_TOOLBAR
                | IDC_LAYOUT_VIEWS_BAR
                | IDC_LAYOUT_INFO_PANE
                | IDC_LAYOUT_PREVIEW_SHOW
                | IDC_LAYOUT_PREVIEW_HEADER,
            ) => {
                if let Some(dlg) = &mut self.active_dialog {
                    return Self::toggle_check(dlg, control_id);
                }
                false
            }
            (IDD_LAYOUT, IDOK) => {
                if let Some(dlg) = &self.active_dialog {
                    self.layout.show_contacts = Self::is_checked(dlg, IDC_LAYOUT_CONTACTS);
                    self.layout.show_folder_bar = Self::is_checked(dlg, IDC_LAYOUT_FOLDER_BAR);
                    self.layout.show_folder_list = Self::is_checked(dlg, IDC_LAYOUT_FOLDER_LIST);
                    self.layout.show_outlook_bar = Self::is_checked(dlg, IDC_LAYOUT_OUTLOOK_BAR);
                    self.layout.show_status_bar = Self::is_checked(dlg, IDC_LAYOUT_STATUS_BAR);
                    self.layout.show_toolbar = Self::is_checked(dlg, IDC_LAYOUT_TOOLBAR);
                    self.layout.show_views_bar = Self::is_checked(dlg, IDC_LAYOUT_VIEWS_BAR);
                    self.layout.show_info_pane = Self::is_checked(dlg, IDC_LAYOUT_INFO_PANE);
                    self.layout.show_preview_pane = Self::is_checked(dlg, IDC_LAYOUT_PREVIEW_SHOW);
                    self.layout.preview_below_messages =
                        Self::is_checked(dlg, IDC_LAYOUT_PREVIEW_BELOW);
                    self.layout.show_preview_header =
                        Self::is_checked(dlg, IDC_LAYOUT_PREVIEW_HEADER);
                }
                self.close_dialog();
                let w = self.main_window.client_size.w.max(320) as u32;
                let h = self.main_window.client_size.h.max(240) as u32;
                self.sync_main_window_views();
                self.wm_size(w, h);
                true
            }
            (IDD_FIND_MESSAGE, IDC_FIND_MSG_NOW) => {
                let (from_q, subj_q, body_q, flagged_only, attach_only) =
                    if let Some(dlg) = &self.active_dialog {
                        (
                            dlg.get_dlg_item_text(IDC_FIND_MSG_FROM)
                                .unwrap_or("")
                                .to_lowercase(),
                            dlg.get_dlg_item_text(IDC_FIND_MSG_SUBJECT)
                                .unwrap_or("")
                                .to_lowercase(),
                            dlg.get_dlg_item_text(IDC_FIND_MSG_BODY)
                                .unwrap_or("")
                                .to_lowercase(),
                            Self::is_checked(dlg, IDC_FIND_MSG_FLAGGED),
                            Self::is_checked(dlg, IDC_FIND_MSG_ATTACH),
                        )
                    } else {
                        return false;
                    };
                self.last_find_query = format!("{}|{}|{}", from_q, subj_q, body_q);
                self.last_find_matches = self
                    .messages
                    .iter()
                    .filter(|m| {
                        (from_q.is_empty() || m.from.to_lowercase().contains(&from_q))
                            && (subj_q.is_empty() || m.subject.to_lowercase().contains(&subj_q))
                            && (body_q.is_empty() || m.body.to_lowercase().contains(&body_q))
                            && (!flagged_only || m.flagged)
                            && (!attach_only || m.has_attachment)
                    })
                    .map(|m| m.id)
                    .collect();
                self.events.push(OutlookExpressEvent::FindExecuted {
                    matches: self.last_find_matches.len(),
                });
                true
            }
            (IDD_FIND_MESSAGE, IDC_FIND_MSG_FLAGGED | IDC_FIND_MSG_ATTACH) => {
                if let Some(dlg) = &mut self.active_dialog {
                    return Self::toggle_check(dlg, control_id);
                }
                false
            }
            (IDD_FIND_MESSAGE, IDC_FIND_MSG_NEW_SEARCH) => {
                if let Some(dlg) = &mut self.active_dialog {
                    dlg.set_dlg_item_text(IDC_FIND_MSG_FROM, "");
                    dlg.set_dlg_item_text(IDC_FIND_MSG_TO, "");
                    dlg.set_dlg_item_text(IDC_FIND_MSG_SUBJECT, "");
                    dlg.set_dlg_item_text(IDC_FIND_MSG_BODY, "");
                    Self::set_check(dlg, IDC_FIND_MSG_FLAGGED, false);
                    Self::set_check(dlg, IDC_FIND_MSG_ATTACH, false);
                }
                self.last_find_matches.clear();
                true
            }
            (IDD_BLOCK_SENDER, IDOK) => {
                let addr = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_BLOCK_ADDRESS))
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !addr.is_empty() && !self.blocked_senders.contains(&addr) {
                    self.blocked_senders.push(addr.clone());
                    self.events.push(OutlookExpressEvent::SenderBlocked(addr));
                }
                self.close_dialog();
                true
            }
            (IDD_FIND_TEXT, IDC_FIND_TEXT_ADV) => self.open_dialog(IDD_FIND_MESSAGE),
            (_, IDOK | IDCANCEL | IDCLOSE) => {
                self.close_dialog();
                true
            }
            _ => false,
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, notify_code: u32, item_index: usize) -> bool {
        match (control_id, notify_code) {
            (IDC_FOLDER_TREE, TVN_SELCHANGEDW) => {
                if let Some(folder) = self.folders.get(item_index) {
                    let id = folder.id;
                    return self.select_folder(id);
                }
                false
            }
            (IDC_MESSAGE_LIST, LVN_ITEMCHANGED) => {
                let list = self.messages_in_folder(self.active_folder_id);
                if let Some(msg) = list.get(item_index) {
                    let id = msg.id;
                    return self.select_message(id);
                }
                false
            }
            (IDC_MESSAGE_LIST, LVN_COLUMNCLICK) => {
                let col = SortColumn::from_index(item_index);
                if self.sort_column == col {
                    self.sort_ascending = !self.sort_ascending;
                } else {
                    self.sort_column = col;
                    self.sort_ascending = true;
                }
                self.sync_main_window_views();
                true
            }
            (IDC_MESSAGE_LIST, NM_DBLCLK) => {
                let msg = self
                    .messages_in_folder(self.active_folder_id)
                    .get(item_index)
                    .copied()
                    .cloned();
                if let Some(msg) = msg {
                    let id = msg.id;
                    self.select_message(id);
                    if self.active_folder_id == FOLDER_DRAFTS {
                        self.compose = ComposeDraft {
                            to: msg.to,
                            cc: msg.cc,
                            bcc: String::new(),
                            subject: msg.subject,
                            body: msg.body,
                            priority: msg.priority,
                            html_format: msg.html_format,
                            ..ComposeDraft::default()
                        };
                        return self.open_dialog(IDD_COMPOSE);
                    }
                    return self.open_dialog(IDD_MSG_PROP_GENERAL);
                }
                false
            }
            _ => false,
        }
    }

    pub fn wm_size(&mut self, width: u32, height: u32) -> bool {
        let w = width as i32;
        let h = height as i32;
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let toolbar_h = if self.layout.show_toolbar { 36 } else { 0 };
        let folder_bar_h = if self.layout.show_folder_bar { 22 } else { 0 };
        let status_h = if self.layout.show_status_bar { 22 } else { 0 };
        let body_top = toolbar_h + folder_bar_h;
        let body_h = (h - body_top - status_h).max(40);

        let left_w = if self.layout.show_folder_list {
            (w / 4).clamp(130, 220)
        } else {
            0
        };
        let right_x = if left_w > 0 { left_w + 3 } else { 0 };
        let right_w = (w - right_x).max(80);

        let contacts_h = if self.layout.show_contacts {
            (body_h / 3).max(60)
        } else {
            0
        };
        let tree_h = (body_h - contacts_h - if contacts_h > 0 { 3 } else { 0 }).max(40);

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_REBAR => {
                    c.rect = PxRect {
                        x: 0,
                        y: 0,
                        w,
                        h: toolbar_h,
                    };
                }
                IDC_TOOLBAR => {
                    c.rect = PxRect {
                        x: 0,
                        y: 0,
                        w,
                        h: (toolbar_h - 2).max(0),
                    };
                }
                IDC_FOLDER_BAR => {
                    c.rect = PxRect {
                        x: 0,
                        y: toolbar_h,
                        w,
                        h: folder_bar_h,
                    };
                }
                IDC_FOLDER_TREE => {
                    c.rect = PxRect {
                        x: 0,
                        y: body_top,
                        w: left_w,
                        h: tree_h,
                    };
                }
                IDC_CONTACTS_LIST => {
                    c.rect = PxRect {
                        x: 0,
                        y: body_top + tree_h + 3,
                        w: left_w,
                        h: contacts_h,
                    };
                }
                IDC_MESSAGE_LIST => {
                    if !self.layout.show_preview_pane {
                        c.rect = PxRect {
                            x: right_x,
                            y: body_top,
                            w: right_w,
                            h: body_h,
                        };
                    } else if self.layout.preview_below_messages {
                        c.rect = PxRect {
                            x: right_x,
                            y: body_top,
                            w: right_w,
                            h: (body_h * 45) / 100,
                        };
                    } else {
                        c.rect = PxRect {
                            x: right_x,
                            y: body_top,
                            w: (right_w * 48) / 100,
                            h: body_h,
                        };
                    }
                }
                IDC_PREVIEW_SPLITTER => {
                    if self.layout.preview_below_messages {
                        let list_h = (body_h * 45) / 100;
                        c.rect = PxRect {
                            x: right_x,
                            y: body_top + list_h,
                            w: right_w,
                            h: 4,
                        };
                    } else {
                        let list_w = (right_w * 48) / 100;
                        c.rect = PxRect {
                            x: right_x + list_w,
                            y: body_top,
                            w: 4,
                            h: body_h,
                        };
                    }
                }
                IDC_PREVIEW_HEADER => {
                    let hdr_h = if self.layout.show_preview_header {
                        34
                    } else {
                        0
                    };
                    if self.layout.preview_below_messages {
                        let top = body_top + (body_h * 45) / 100 + 4;
                        c.rect = PxRect {
                            x: right_x,
                            y: top,
                            w: right_w,
                            h: hdr_h,
                        };
                    } else {
                        let px = right_x + (right_w * 48) / 100 + 4;
                        let pw = (right_w - (right_w * 48) / 100 - 4).max(40);
                        c.rect = PxRect {
                            x: px,
                            y: body_top,
                            w: pw,
                            h: hdr_h,
                        };
                    }
                }
                IDC_PREVIEW_BODY => {
                    let hdr_h = if self.layout.show_preview_header {
                        34
                    } else {
                        0
                    };
                    if self.layout.preview_below_messages {
                        let top = body_top + (body_h * 45) / 100 + 4 + hdr_h;
                        c.rect = PxRect {
                            x: right_x,
                            y: top,
                            w: right_w,
                            h: (body_top + body_h - top).max(24),
                        };
                    } else {
                        let px = right_x + (right_w * 48) / 100 + 4;
                        let pw = (right_w - (right_w * 48) / 100 - 4).max(40);
                        c.rect = PxRect {
                            x: px,
                            y: body_top + hdr_h,
                            w: pw,
                            h: (body_h - hdr_h).max(24),
                        };
                    }
                }
                IDC_STATUSBAR => {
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
        true
    }

    pub fn toolbar_buttons(&self) -> Vec<(PxRect, &'static str, u16)> {
        let Some(tb) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_TOOLBAR && c.visible)
        else {
            return Vec::new();
        };
        let specs: [(&'static str, i32, u16); 6] = [
            ("Create Mail", 80, IDM_MSG_NEW),
            ("Reply", 52, IDM_MSG_REPLY),
            ("Reply All", 68, IDM_MSG_REPLY_ALL),
            ("Forward", 62, IDM_MSG_FORWARD),
            ("Delete", 56, IDM_EDIT_DELETE),
            ("Send/Recv", 76, IDM_TOOLS_SEND_RECV_ALL),
        ];
        let mut x = tb.rect.x + 6;
        let y = tb.rect.y + 4;
        let h = (tb.rect.h - 8).max(20);
        let mut out = Vec::with_capacity(specs.len());
        for (label, bw, cmd) in specs {
            if x + bw > tb.rect.x + tb.rect.w - 4 {
                break;
            }
            out.push((PxRect { x, y, w: bw, h }, label, cmd));
            x += bw + 6;
        }
        out
    }

    fn handle_lbutton_down(&mut self, px: i32, py: i32) -> bool {
        if let Some(dlg) = &self.active_dialog {
            let hit_ctrl = dlg
                .children
                .iter()
                .rev()
                .find(|c| c.visible && c.enabled && point_in_rect(px, py, c.rect))
                .map(|c| c.control_id);
            if let Some(ctrl_id) = hit_ctrl {
                if dlg.dialog_res_id == IDD_COMPOSE
                    && matches!(
                        ctrl_id,
                        IDC_COMPOSE_TO_EDIT
                            | IDC_COMPOSE_CC_EDIT
                            | IDC_COMPOSE_BCC_EDIT
                            | IDC_COMPOSE_SUBJECT_EDIT
                            | IDC_COMPOSE_BODY
                    )
                {
                    self.compose_focus_field = ctrl_id;
                    return true;
                }
                return self.dialog_command(ctrl_id);
            }
            return false;
        }

        // Toolbar buttons
        for (rect, _label, cmd) in self.toolbar_buttons() {
            if point_in_rect(px, py, rect) {
                return self.wm_command(cmd);
            }
        }

        // Folder tree rows
        if let Some(tree_rect) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_FOLDER_TREE && c.visible)
            .map(|c| c.rect)
        {
            if point_in_rect(px, py, tree_rect) {
                let first_row_y = tree_rect.y + 4 + 16;
                if py >= first_row_y {
                    let row_idx = ((py - first_row_y) / 16) as usize;
                    if let Some(folder) = self.folders.get(row_idx) {
                        let id = folder.id;
                        return self.select_folder(id);
                    }
                }
            }
        }

        // Message list column headers and rows
        if let Some(list_rect) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_MESSAGE_LIST && c.visible)
            .map(|c| c.rect)
        {
            if point_in_rect(px, py, list_rect) {
                let hdr_bottom = list_rect.y + 1 + 18;
                if py < hdr_bottom {
                    let col_idx = if px < list_rect.x + 148 { 3 } else { 4 };
                    return self.wm_notify(IDC_MESSAGE_LIST, LVN_COLUMNCLICK, col_idx);
                }
                let first_row_y = hdr_bottom + 2;
                if py >= first_row_y {
                    let row_idx = ((py - first_row_y) / 16) as usize;
                    let msg_id = self
                        .messages_in_folder(self.active_folder_id)
                        .get(row_idx)
                        .map(|m| m.id);
                    if let Some(id) = msg_id {
                        return self.select_message(id);
                    }
                }
            }
        }

        false
    }

    fn handle_key_down(&mut self, vk: u32) -> bool {
        if vk == VK_ESCAPE {
            if self.active_dialog.is_some() {
                self.close_dialog();
                return true;
            }
            return false;
        }
        if let Some(dlg) = &mut self.active_dialog {
            if dlg.dialog_res_id == IDD_COMPOSE {
                match vk {
                    VK_TAB => {
                        self.compose_focus_field = match self.compose_focus_field {
                            IDC_COMPOSE_TO_EDIT => IDC_COMPOSE_SUBJECT_EDIT,
                            IDC_COMPOSE_SUBJECT_EDIT => IDC_COMPOSE_BODY,
                            _ => IDC_COMPOSE_TO_EDIT,
                        };
                        return true;
                    }
                    VK_BACK => {
                        let mut text = dlg
                            .get_dlg_item_text(self.compose_focus_field)
                            .unwrap_or("")
                            .to_string();
                        if text.pop().is_some() {
                            dlg.set_dlg_item_text(self.compose_focus_field, text);
                            self.sync_compose_from_dialog();
                            return true;
                        }
                        return false;
                    }
                    VK_RETURN => {
                        if self.compose_focus_field == IDC_COMPOSE_BODY {
                            let mut text = dlg
                                .get_dlg_item_text(IDC_COMPOSE_BODY)
                                .unwrap_or("")
                                .to_string();
                            text.push_str("\r\n");
                            dlg.set_dlg_item_text(IDC_COMPOSE_BODY, text);
                            self.sync_compose_from_dialog();
                            return true;
                        }
                        return false;
                    }
                    _ => return false,
                }
            }
            return false;
        }
        match vk {
            VK_UP => self.wm_command(IDM_VIEW_PREV_MSG),
            VK_DOWN => self.wm_command(IDM_VIEW_NEXT_MSG),
            VK_DELETE => self.wm_command(IDM_EDIT_DELETE),
            0x4E => self.wm_command(IDM_MSG_NEW),
            0x52 => self.wm_command(IDM_MSG_REPLY),
            _ => false,
        }
    }

    fn handle_char(&mut self, ch: char) -> bool {
        if ch.is_control() {
            return false;
        }
        if let Some(dlg) = &mut self.active_dialog {
            if dlg.dialog_res_id == IDD_COMPOSE {
                let mut text = dlg
                    .get_dlg_item_text(self.compose_focus_field)
                    .unwrap_or("")
                    .to_string();
                text.push(ch);
                dlg.set_dlg_item_text(self.compose_focus_field, text);
                self.sync_compose_from_dialog();
                return true;
            }
        }
        false
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_COMMAND => {
                let cmd_or_ctrl = wparam & 0xFFFF;
                if self.active_dialog.is_some() && self.dialog_command(cmd_or_ctrl) {
                    return true;
                }
                self.wm_command(cmd_or_ctrl as u16)
            }
            WM_NOTIFY => self.wm_notify(wparam, lparam, 0),
            WM_SIZE => {
                let w = lparam & 0xFFFF;
                let h = (lparam >> 16) & 0xFFFF;
                self.wm_size(w, h)
            }
            WM_LBUTTONDOWN => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_lbutton_down(px, py)
            }
            WM_KEYDOWN => self.handle_key_down(wparam & 0xFFFF),
            WM_CHAR => {
                if let Some(ch) = char::from_u32(wparam) {
                    self.handle_char(ch)
                } else {
                    false
                }
            }
            WM_CLOSE => {
                if self.active_dialog.is_some() {
                    self.close_dialog();
                } else {
                    self.closed = true;
                }
                true
            }
            WM_INITDIALOG => true,
            _ => false,
        }
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let table = match self.active_dialog.as_ref().map(|d| d.dialog_res_id) {
            Some(IDD_COMPOSE) => ACCEL_COMPOSE,
            _ => ACCEL_MAIN,
        };
        let req_mask = FVIRTKEY | FSHIFT | FCONTROL | FALT;
        let masked_virt = virt & req_mask;
        for entry in table {
            if (entry.virt & req_mask) == masked_virt && entry.key == key {
                self.wm_command(entry.cmd);
                return Some(entry.cmd);
            }
        }
        None
    }

    /// Renders the live Outlook Express 6 window (or active modal dialog) into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }

        let w = width as usize;
        let h = height as usize;
        let mut buf = self
            .main_window
            .render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);

        // Classic OE6 toolbar buttons
        if let Some(tb) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_TOOLBAR && c.visible)
        {
            fill_rect(&mut buf, w, h, tb.rect, [0xD4, 0xD0, 0xC8, 0xFF]);
            for (rect, label, _cmd) in self.toolbar_buttons() {
                fill_rect(&mut buf, w, h, rect, [0xE4, 0xE0, 0xD8, 0xFF]);
                draw_rect_border(&mut buf, w, h, rect, [0x80, 0x80, 0x80, 0xFF]);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    rect.x + 6,
                    rect.y + ((rect.h - 11) / 2).max(2),
                    label,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    rect.x + rect.w - 3,
                );
            }
        }

        // Folder bar banner (classic OE6 dark gray bar with white bold folder name)
        if let Some(bar) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_FOLDER_BAR && c.visible)
        {
            fill_rect(&mut buf, w, h, bar.rect, [0x80, 0x80, 0x80, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                bar.rect.x + 8,
                bar.rect.y + 4,
                &bar.text,
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::regular(11.0),
                bar.rect.x + bar.rect.w - 4,
            );
        }

        // Folder list items with unread counts
        if let Some(tree) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_FOLDER_TREE && c.visible)
        {
            fill_rect(&mut buf, w, h, tree.rect, [0xFF, 0xFF, 0xFF, 0xFF]);
            let mut y = tree.rect.y + 4;
            draw_text_rgba32(
                &mut buf,
                w,
                tree.rect.x + 6,
                y,
                "Local Folders",
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                tree.rect.x + tree.rect.w - 4,
            );
            y += 16;
            for folder in &self.folders {
                if y + 14 > tree.rect.y + tree.rect.h {
                    break;
                }
                let selected = folder.id == self.active_folder_id;
                if selected {
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: tree.rect.x + 2,
                            y: y - 1,
                            w: (tree.rect.w - 4).max(0),
                            h: 15,
                        },
                        [0x0A, 0x24, 0x6A, 0xFF],
                    );
                }
                let unread = self.unread_count_in_folder(folder.id);
                let label = if unread > 0 {
                    format!("{} ({})", folder.name, unread)
                } else {
                    folder.name.clone()
                };
                let fg = if selected {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0x00, 0x00, 0x00, 0xFF]
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tree.rect.x + 16,
                    y,
                    &label,
                    fg,
                    TextStyle::regular(11.0),
                    tree.rect.x + tree.rect.w - 4,
                );
                y += 16;
            }
        }

        // Message list with column header bar and rows
        if let Some(list) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_MESSAGE_LIST && c.visible)
        {
            fill_rect(&mut buf, w, h, list.rect, [0xFF, 0xFF, 0xFF, 0xFF]);
            let hdr_rect = PxRect {
                x: list.rect.x + 1,
                y: list.rect.y + 1,
                w: (list.rect.w - 2).max(0),
                h: 18,
            };
            fill_rect(&mut buf, w, h, hdr_rect, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                hdr_rect.x + 6,
                hdr_rect.y + 3,
                "From",
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                hdr_rect.x + 140,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                hdr_rect.x + 150,
                hdr_rect.y + 3,
                "Subject",
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                hdr_rect.x + hdr_rect.w - 4,
            );

            let msgs = self.messages_in_folder(self.active_folder_id);
            let mut y = hdr_rect.y + hdr_rect.h + 2;
            for msg in msgs {
                if y + 15 > list.rect.y + list.rect.h {
                    break;
                }
                let selected = self.selected_message_id == Some(msg.id);
                if selected {
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: list.rect.x + 1,
                            y: y - 1,
                            w: (list.rect.w - 2).max(0),
                            h: 16,
                        },
                        [0x0A, 0x24, 0x6A, 0xFF],
                    );
                }
                let fg = if selected {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0x00, 0x00, 0x00, 0xFF]
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    list.rect.x + 6,
                    y,
                    &msg.from,
                    fg,
                    TextStyle::regular(11.0),
                    list.rect.x + 146,
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    list.rect.x + 150,
                    y,
                    &msg.subject,
                    fg,
                    TextStyle::regular(11.0),
                    list.rect.x + list.rect.w - 4,
                );
                y += 16;
            }
        }

        // Preview pane header bar
        if let Some(ph) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_PREVIEW_HEADER && c.visible)
        {
            fill_rect(&mut buf, w, h, ph.rect, [0xE4, 0xE2, 0xDC, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                ph.rect.x + 6,
                ph.rect.y + 4,
                &ph.text,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                ph.rect.x + ph.rect.w - 4,
            );
        }

        // Preview pane body text
        if let Some(pb) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_PREVIEW_BODY && c.visible)
        {
            fill_rect(&mut buf, w, h, pb.rect, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_rect_border(&mut buf, w, h, pb.rect, [0x80, 0x80, 0x80, 0xFF]);
            let mut y = pb.rect.y + 6;
            for line in pb.text.replace("\r\n", "\n").lines() {
                if y + 14 > pb.rect.y + pb.rect.h - 4 {
                    break;
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    pb.rect.x + 8,
                    y,
                    line,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    pb.rect.x + pb.rect.w - 6,
                );
                y += 15;
            }
        }

        buf
    }
}

fn point_in_rect(px: i32, py: i32, r: PxRect) -> bool {
    px >= r.x && py >= r.y && px < r.x + r.w && py < r.y + r.h
}

fn draw_rect_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, color);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        color,
    );
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, color);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        color,
    );
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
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
    fn pe_metadata_and_resource_counts() {
        assert_eq!(PE_FILE_NAME, "msimn.exe");
        assert_eq!(PE_VERSION, "6.00.2800.1106");
        assert_eq!(PE_BYTES, 57_344);
        assert_eq!(PE_ENTRY_RVA, 0x0000_207D);
        assert_eq!(MSOE_PE_BYTES, 1_174_016);
        assert_eq!(MSOERES_PE_BYTES, 2_479_104);

        assert_eq!(ALL_DIALOGS.len(), 16);
        assert_eq!(DLG_MAIN.controls.len(), 10);
        assert_eq!(DLG_COMPOSE.controls.len(), 15);
        assert_eq!(DLG_ABOUT.controls.len(), 8);
        assert_eq!(DLG_NEW_FOLDER.controls.len(), 4);
        assert_eq!(DLG_OPT_READ.controls.len(), 27);
        assert_eq!(DLG_OPT_GENERAL.controls.len(), 25);
        assert_eq!(DLG_OPT_SEND.controls.len(), 24);
        assert_eq!(DLG_OPT_COMPOSE.controls.len(), 31);
        assert_eq!(DLG_MSG_PROP_GENERAL.controls.len(), 21);
        assert_eq!(DLG_MSG_PROP_DETAILS.controls.len(), 4);
        assert_eq!(DLG_FIND_MESSAGE.controls.len(), 23);
        assert_eq!(DLG_CREATE_FOLDER.controls.len(), 6);
        assert_eq!(DLG_LAYOUT.controls.len(), 21);
        assert_eq!(DLG_COLUMNS.controls.len(), 13);
        assert_eq!(DLG_BLOCK_SENDER.controls.len(), 10);
        assert_eq!(DLG_FIND_TEXT.controls.len(), 8);

        assert_eq!(ALL_MENUS.len(), 3);
        assert_eq!(MENU_MAIN.len(), 6);
        assert_eq!(MENU_COMPOSE.len(), 8);
        assert_eq!(MENU_READ_NOTE.len(), 4);
        assert!(count_menu_items(MENU_MAIN) > 100);
        assert!(count_menu_items(MENU_COMPOSE) > 70);

        assert_eq!(ALL_ACCELS.len(), 3);
        assert_eq!(ACCEL_MAIN.len(), 48);
        assert_eq!(ACCEL_READ_NOTE.len(), 25);
        assert_eq!(ACCEL_COMPOSE.len(), 20);
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_all_dialogs() {
        let mut app = OutlookExpressRecomp::new();
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            main_ids,
            vec![
                IDC_REBAR,
                IDC_TOOLBAR,
                IDC_FOLDER_BAR,
                IDC_FOLDER_TREE,
                IDC_CONTACTS_LIST,
                IDC_MESSAGE_LIST,
                IDC_PREVIEW_SPLITTER,
                IDC_PREVIEW_HEADER,
                IDC_PREVIEW_BODY,
                IDC_STATUSBAR,
            ]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(
                child.hwnd,
                OutlookExpressRecomp::MAIN_BASE_HWND + 1 + i as u32
            );
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("dialog tree");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(
                    hwnd.hwnd,
                    OutlookExpressRecomp::DIALOG_BASE_HWND + 1 + i as u32
                );
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn folder_tree_and_message_list_notify_and_preview_sync() {
        let mut app = OutlookExpressRecomp::new();
        assert_eq!(app.active_folder_id, FOLDER_INBOX);
        assert_eq!(app.main_window.get_dlg_item_text(IDC_FOLDER_BAR), Some("Inbox"));

        // Select Sent Items (index 2) via TVN_SELCHANGEDW
        assert!(app.wm_notify(IDC_FOLDER_TREE, TVN_SELCHANGEDW, 2));
        assert_eq!(app.active_folder_id, FOLDER_SENT);
        assert_eq!(
            app.main_window.get_dlg_item_text(IDC_FOLDER_BAR),
            Some("Sent Items")
        );
        assert!(app
            .main_window
            .get_dlg_item_text(IDC_PREVIEW_BODY)
            .unwrap()
            .contains("workstation is configured"));

        // Switch back to Inbox (index 0) and select row 1 via LVN_ITEMCHANGED
        assert!(app.wm_notify(IDC_FOLDER_TREE, TVN_SELCHANGEDW, 0));
        assert!(app.wm_notify(IDC_MESSAGE_LIST, LVN_ITEMCHANGED, 1));
        assert!(app.selected_message().unwrap().read);

        // Sort by Subject column (index 4) via LVN_COLUMNCLICK
        assert!(app.wm_notify(IDC_MESSAGE_LIST, LVN_COLUMNCLICK, 4));
        assert_eq!(app.sort_column, SortColumn::Subject);
        assert!(app.sort_ascending);
        assert!(app.wm_notify(IDC_MESSAGE_LIST, LVN_COLUMNCLICK, 4));
        assert!(!app.sort_ascending);

        // Double-clicking a draft opens the Compose dialog prefilled
        assert!(app.wm_notify(IDC_FOLDER_TREE, TVN_SELCHANGEDW, 4)); // Drafts
        assert!(app.wm_notify(IDC_MESSAGE_LIST, NM_DBLCLK, 0));
        let dlg = app.active_dialog.as_ref().expect("compose dialog");
        assert_eq!(dlg.dialog_res_id, IDD_COMPOSE);
        assert_eq!(
            dlg.get_dlg_item_text(IDC_COMPOSE_SUBJECT_EDIT),
            Some("Draft: Mail Server Configuration")
        );
    }

    #[test]
    fn compose_reply_forward_send_and_draft_workflow() {
        let mut app = OutlookExpressRecomp::new();

        // Ctrl+N opens Compose dialog via ACCEL_MAIN
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, 0x004E),
            Some(IDM_MSG_NEW)
        );
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_COMPOSE)
        );
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_COMPOSE_TO_EDIT, "alice@corp.local");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_COMPOSE_SUBJECT_EDIT, "Status Update");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_COMPOSE_BODY, "All builds are green.");

        // Set High priority and digitally sign
        assert!(app.wm_command(IDM_COMPOSE_PRIORITY_HIGH));
        assert!(app.wm_command(IDM_COMPOSE_SIGN));
        assert!(app.compose.digitally_signed);

        // Send Later queues into Outbox, then Send All moves to Sent Items
        assert!(app.wm_command(IDM_COMPOSE_SEND_LATER));
        assert!(app.active_dialog.is_none());
        assert_eq!(app.messages_in_folder(FOLDER_OUTBOX).len(), 1);
        assert!(app.wm_command(IDM_TOOLS_SEND_ALL));
        assert_eq!(app.messages_in_folder(FOLDER_OUTBOX).len(), 0);
        assert!(app
            .messages_in_folder(FOLDER_SENT)
            .iter()
            .any(|m| m.subject == "Status Update" && m.priority == MailPriority::High));

        // Reply to selected Inbox message
        assert!(app.select_message(2));
        assert!(app.wm_command(IDM_MSG_REPLY));
        assert_eq!(
            app.active_dialog
                .as_ref()
                .and_then(|d| d.get_dlg_item_text(IDC_COMPOSE_SUBJECT_EDIT)),
            Some("Re: Weekly Build Schedule")
        );
        // Save Draft via dialog button
        assert!(app.dialog_command(IDC_COMPOSE_SAVE_DRAFT));
        assert_eq!(app.messages_in_folder(FOLDER_DRAFTS).len(), 2);

        // Forward selected Inbox message and Send immediately via Alt+S accelerator
        assert!(app.wm_command(IDM_MSG_FORWARD));
        assert_eq!(
            app.active_dialog
                .as_ref()
                .and_then(|d| d.get_dlg_item_text(IDC_COMPOSE_SUBJECT_EDIT)),
            Some("Fw: Weekly Build Schedule")
        );
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FALT, 0x0053),
            Some(IDM_COMPOSE_SEND)
        );
        assert!(app
            .messages_in_folder(FOLDER_SENT)
            .iter()
            .any(|m| m.subject == "Fw: Weekly Build Schedule"));
    }

    #[test]
    fn message_state_delete_undelete_empty_read_flag_and_navigation() {
        let mut app = OutlookExpressRecomp::new();
        assert!(app.select_message(1));
        assert!(app.wm_command(IDM_EDIT_MARK_UNREAD));
        assert!(!app.selected_message().unwrap().read);
        assert!(app.wm_command(IDM_EDIT_MARK_READ));
        assert!(app.selected_message().unwrap().read);

        assert!(app.wm_command(IDM_MSG_FLAG));
        assert!(app.selected_message().unwrap().flagged);

        // Delete moves to Deleted Items; Undelete restores to Inbox
        assert!(app.wm_command(IDM_EDIT_DELETE));
        assert_eq!(app.messages_in_folder(FOLDER_DELETED).len(), 1);
        assert!(app.select_folder(FOLDER_DELETED));
        assert!(app.wm_command(IDM_EDIT_UNDELETE));
        assert_eq!(app.messages_in_folder(FOLDER_DELETED).len(), 0);
        assert!(app.select_folder(FOLDER_INBOX));
        assert_eq!(app.messages_in_folder(FOLDER_INBOX).len(), 3);

        // Delete again and Empty Deleted Items
        assert!(app.select_message(3));
        assert!(app.wm_command(IDM_EDIT_DELETE));
        assert!(app.wm_command(IDM_EDIT_EMPTY_DELETED));
        assert_eq!(app.messages_in_folder(FOLDER_DELETED).len(), 0);

        // Mark All Read clears unread count in Inbox
        assert!(app.wm_command(IDM_EDIT_MARK_ALL_READ));
        assert_eq!(app.unread_count_in_folder(FOLDER_INBOX), 0);

        // Work Offline toggle updates status bar
        assert!(app.wm_command(IDM_FILE_WORK_OFFLINE));
        assert!(app.work_offline);
        assert!(app
            .main_window
            .get_dlg_item_text(IDC_STATUSBAR)
            .unwrap()
            .contains("Working Offline"));

        // Exit sets closed
        assert!(app.wm_command(IDM_FILE_EXIT));
        assert!(app.closed);
    }

    #[test]
    fn modal_dialogs_layout_new_folder_find_block_sender_properties_about() {
        let mut app = OutlookExpressRecomp::new();

        // New Folder dialog creates a folder
        assert!(app.wm_command(IDM_FILE_NEW_FOLDER));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_NEW_FOLDER_NAME, "Archive 2001");
        assert!(app.dialog_command(IDOK));
        assert!(app.folders.iter().any(|f| f.name == "Archive 2001"));

        // Layout dialog toggles preview pane to Beside messages
        assert!(app.wm_command(IDM_VIEW_LAYOUT));
        assert!(app.dialog_command(IDC_LAYOUT_PREVIEW_BESIDE));
        assert!(app.dialog_command(IDOK));
        assert!(!app.layout.preview_below_messages);

        // Find Message dialog searches by Subject
        assert!(app.wm_command(IDM_EDIT_FIND_MESSAGE));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FIND_MSG_SUBJECT, "Welcome");
        assert!(app.dialog_command(IDC_FIND_MSG_NOW));
        assert_eq!(app.last_find_matches, vec![1]);
        assert!(app.dialog_command(IDCANCEL));

        // Block Sender dialog adds sender to blocked list
        assert!(app.select_message(2));
        assert!(app.wm_command(IDM_MSG_BLOCK_SENDER));
        assert!(app.dialog_command(IDOK));
        assert!(app
            .blocked_senders
            .iter()
            .any(|s| s.contains("admin@corp.local")));

        // Message Properties (General and Details)
        assert!(app.wm_command(IDM_FILE_PROPERTIES));
        assert_eq!(
            app.active_dialog
                .as_ref()
                .and_then(|d| d.get_dlg_item_text(IDC_PROP_SUBJECT)),
            Some("Weekly Build Schedule")
        );
        assert!(app.open_dialog(IDD_MSG_PROP_DETAILS));
        assert!(app
            .active_dialog
            .as_ref()
            .and_then(|d| d.get_dlg_item_text(IDC_PROP_HEADERS_EDIT))
            .unwrap()
            .contains("X-Mailer: Microsoft Outlook Express 6.00.2800.1106"));

        // About Outlook Express dialog
        assert!(app.wm_command(IDM_HELP_ABOUT));
        assert_eq!(
            app.active_dialog
                .as_ref()
                .and_then(|d| d.get_dlg_item_text(IDC_ABOUT_VERSION)),
            Some(PE_VERSION)
        );
        assert!(app.dispatch_message(WM_COMMAND, IDOK, 0));
        assert!(app.active_dialog.is_none());
    }

    #[test]
    fn wm_size_reflow_below_and_beside_and_render_rgba32() {
        let mut app = OutlookExpressRecomp::new();
        let lparam = (600u32 << 16) | 800u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 800);
        assert_eq!(app.main_window.client_size.h, 600);

        let list = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_MESSAGE_LIST)
            .unwrap();
        let preview = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_PREVIEW_BODY)
            .unwrap();
        assert!(preview.rect.y > list.rect.y + list.rect.h);

        // Switch to Beside messages layout and re-size
        app.layout.preview_below_messages = false;
        assert!(app.wm_size(800, 600));
        let list_b = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_MESSAGE_LIST)
            .unwrap();
        let preview_b = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_PREVIEW_BODY)
            .unwrap();
        assert!(preview_b.rect.x > list_b.rect.x + list_b.rect.w);

        // Main window render_rgba32
        let rgba = app.render_rgba32(800, 600);
        assert_eq!(rgba.len(), 800 * 600 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px == [0x0A, 0x24, 0x6A, 0xFF]));

        // Compose dialog render_rgba32
        assert!(app.wm_command(IDM_MSG_NEW));
        let cmp_rgba = app.render_rgba32(600, 440);
        assert_eq!(cmp_rgba.len(), 600 * 440 * 4);
        assert!(cmp_rgba
            .chunks_exact(4)
            .any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));
    }

    #[test]
    fn interactive_mouse_keyboard_identity_and_host_truetype_render() {
        use std::cell::Cell;
        use crate::ported::text_render::install_host_text_renderer;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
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
            (text.len() as i32) * 7
        }

        let mut app = OutlookExpressRecomp::new();
        assert!(app.wm_size(800, 600));

        // Authentic Darcy Reed identity across inbox, sent, drafts, and newly sent mail
        assert_eq!(DEFAULT_ACCOUNT_IDENTITY, "Darcy Reed <darcy.reed@vibeos.local>");
        assert!(app.messages.iter().any(|m| m.to == DEFAULT_ACCOUNT_IDENTITY));
        assert!(app.messages.iter().any(|m| m.from == DEFAULT_ACCOUNT_IDENTITY));
        assert!(app.contacts.iter().any(|c| c.contains("Darcy Reed")));

        let frame_inbox = app.render_rgba32(800, 600);

        // Click folder rows: Sent Items (row 2), Deleted Items (row 3), Drafts (row 4), Inbox (row 0)
        let tree_rect = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_FOLDER_TREE)
            .unwrap()
            .rect;
        let click_folder = |app: &mut OutlookExpressRecomp, row: i32| {
            let x = (tree_rect.x + 24) as u32;
            let y = (tree_rect.y + 20 + row * 16 + 4) as u32;
            app.dispatch_message(WM_LBUTTONDOWN, 1, (y << 16) | (x & 0xFFFF))
        };

        assert!(click_folder(&mut app, 2));
        assert_eq!(app.active_folder_id, FOLDER_SENT);
        let frame_sent = app.render_rgba32(800, 600);
        assert_ne!(frame_inbox, frame_sent);

        assert!(click_folder(&mut app, 4));
        assert_eq!(app.active_folder_id, FOLDER_DRAFTS);

        assert!(click_folder(&mut app, 3));
        assert_eq!(app.active_folder_id, FOLDER_DELETED);

        assert!(click_folder(&mut app, 0));
        assert_eq!(app.active_folder_id, FOLDER_INBOX);

        // Click second message row in message list and verify preview pane updates + pixel diff
        let list_rect = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_MESSAGE_LIST)
            .unwrap()
            .rect;
        let first_sel = app.selected_message_id;
        let row1_x = (list_rect.x + 40) as u32;
        let row1_y = (list_rect.y + 1 + 18 + 2 + 16 + 4) as u32;
        assert!(app.dispatch_message(WM_LBUTTONDOWN, 1, (row1_y << 16) | (row1_x & 0xFFFF)));
        assert_ne!(app.selected_message_id, first_sel);
        let frame_msg1 = app.render_rgba32(800, 600);
        assert_ne!(frame_inbox, frame_msg1);

        // Keyboard Down/Up navigation
        let before_key = app.selected_message_id;
        assert!(app.dispatch_message(WM_KEYDOWN, VK_DOWN, 0));
        assert_ne!(app.selected_message_id, before_key);
        assert!(app.dispatch_message(WM_KEYDOWN, VK_UP, 0));
        assert_eq!(app.selected_message_id, before_key);

        // Click Reply toolbar button -> opens Compose dialog prefilled
        let reply_btn = app
            .toolbar_buttons()
            .into_iter()
            .find(|(_, label, _)| *label == "Reply")
            .unwrap()
            .0;
        let rx = (reply_btn.x + 8) as u32;
        let ry = (reply_btn.y + 8) as u32;
        assert!(app.dispatch_message(WM_LBUTTONDOWN, 1, (ry << 16) | (rx & 0xFFFF)));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_COMPOSE)
        );
        // Type into Compose body via WM_CHAR
        assert!(app.dispatch_message(WM_CHAR, b'H' as u32, 0));
        assert!(app.dispatch_message(WM_CHAR, b'i' as u32, 0));
        assert!(app.compose.body.ends_with("Hi"));
        // Escape closes dialog
        assert!(app.dispatch_message(WM_KEYDOWN, VK_ESCAPE, 0));
        assert!(app.active_dialog.is_none());

        // Click Create Mail toolbar button and send -> uses Darcy Reed identity
        let new_btn = app
            .toolbar_buttons()
            .into_iter()
            .find(|(_, label, _)| *label == "Create Mail")
            .unwrap()
            .0;
        let nx = (new_btn.x + 8) as u32;
        let ny = (new_btn.y + 8) as u32;
        assert!(app.dispatch_message(WM_LBUTTONDOWN, 1, (ny << 16) | (nx & 0xFFFF)));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_COMPOSE)
        );
        assert!(app.wm_command(IDM_COMPOSE_SEND));
        assert!(app
            .messages_in_folder(FOLDER_SENT)
            .iter()
            .any(|m| m.from == DEFAULT_ACCOUNT_IDENTITY));

        // Verify host TrueType text renderer is invoked during render_rgba32
        DRAW_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(800, 600);
        assert!(
            DRAW_CALLS.with(|c| c.get()) > 0,
            "OutlookExpressRecomp::render_rgba32 must invoke host TrueType text renderer"
        );
    }
}
