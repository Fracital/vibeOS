//! Reassembled Windows 2000/XP HyperTerminal (`hypertrm.exe` v5.0.2195.6684,
//! 6,416 bytes, x86, entry RVA `0x1110`, and `hypertrm.dll` v5.0.2195.6684,
//! 574,224 bytes, x86, entry RVA `0x1E010`).
//!
//! `hypertrm.exe` is a thin launcher stub that delegates initialization, the
//! message loop, and session UI to `hypertrm.dll`. All 39 `RT_DIALOG` templates
//! (including Connection Description `IDD_NEWCONNECTION`, Connect To
//! `IDD_TAB_PHONENUMBER` / `IDD_CNCT_NEWPHONE`, Settings `IDD_TAB_TERMINAL`,
//! ASCII Setup `IDD_ASCII_SETUP`, Terminal Settings, Connect/Dial, Send/Receive
//! File, Capture Text, Printing, Page Setup, Default Telnet, and About), all 4
//! `RT_MENU` trees (`MAINMENU`, `MENUCAPTURE`, `PRINTCAPTURE`,
//! `SESSIONCONTEXTMENU`), the `RT_ACCELERATOR` table, exact `InitializeSessionHandle`
//! child HWND creation order, and `WM_COMMAND` / `WM_NOTIFY` / `WM_SIZE` dispatch
//! are reassembled directly from the authentic Windows 2000 PE binaries.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (hypertrm.exe & hypertrm.dll 5.0.2195.6684, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "hypertrm.exe";
pub const PE_VERSION: &str = "5.0.2195.6684";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 6_416;
pub const PE_ENTRY_RVA: u32 = 0x0000_1110;
pub const PE_SECTION_COUNT: usize = 3;

pub const PE_IMPORT_DLLS: &[&str] = &["MSVCRT.dll", "KERNEL32.dll", "HYPERTRM.dll"];

pub const DLL_PE_FILE_NAME: &str = "hypertrm.dll";
pub const DLL_PE_BYTES: usize = 574_224;
pub const DLL_PE_ENTRY_RVA: u32 = 0x0001_E010;
pub const DLL_PE_SECTION_COUNT: usize = 4;

pub const DLL_PE_IMPORT_DLLS: &[&str] = &[
    "MSVCRT.dll",
    "KERNEL32.dll",
    "USER32.dll",
    "ADVAPI32.dll",
    "COMCTL32.dll",
    "SHELL32.dll",
    "comdlg32.dll",
    "WINSPOOL.DRV",
    "TAPI32.dll",
    "GDI32.dll",
    "WSOCK32.dll",
    "ole32.dll",
];

pub const SESSION_CLASS_NAME: &str = "SESSION_WINDOW";
pub const TERM_CLASS_NAME: &str = "Term Class";

// ---------------------------------------------------------------------------
// Win32 message, notification, accelerator, and menu constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENUPOPUP: u32 = 0x0117;

pub const CBN_SELCHANGE: u32 = 0x0001;
pub const EN_CHANGE: u32 = 0x0300;
pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // TCN_FIRST (-550) - 1
pub const PSN_APPLY: u32 = 0xFFFF_FF36; // PSN_FIRST (-200) - 2

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const VK_RETURN: u16 = 0x000D;
pub const VK_ESCAPE: u16 = 0x001B;
pub const VK_F4: u16 = 0x0073;
pub const VK_F10: u16 = 0x0079;

pub const MF_STRING: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_END: u32 = 0x0080;
pub const MF_SEPARATOR: u32 = 0x0800;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_HSCROLL: u32 = 0x0010_0000;
const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
const WS_EX_WINDOWEDGE: u32 = 0x0000_0100;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

// ---------------------------------------------------------------------------
// Authentic HyperTerminal child control, menu, and dialog control IDs
// ---------------------------------------------------------------------------

// Main session window child controls (exact InitializeSessionHandle order in sesshdl.c)
pub const IDC_STATUS_WIN: u32 = 1;
pub const IDC_TOOLBAR_WIN: u32 = 2;
pub const IDC_TERMINAL_WIN: u32 = 3;

// Standard dialog buttons
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// MAINMENU command IDs (exact hypertrm.dll RT_MENU MAINMENU)
pub const IDM_NEW: u32 = 100;
pub const IDM_OPEN: u32 = 101;
pub const IDM_SAVE: u32 = 102;
pub const IDM_SAVE_AS: u32 = 103;
pub const IDM_PAGESETUP: u32 = 104;
pub const IDM_PRINT: u32 = 106;
pub const IDM_PROPERTIES: u32 = 107;
pub const IDM_EXIT: u32 = 108;

pub const IDM_COPY: u32 = 200;
pub const IDM_PASTE: u32 = 201;
pub const IDM_SELECT_ALL: u32 = 202;

pub const IDM_VIEW_TOOLBAR: u32 = 300;
pub const IDM_VIEW_STATUSBAR: u32 = 301;
pub const IDM_VIEW_FONTS: u32 = 302;
pub const IDM_VIEW_SNAP: u32 = 303;

pub const IDM_ACTIONS_DIAL: u32 = 400;
pub const IDM_ACTIONS_HANGUP: u32 = 401;
pub const IDM_ACTIONS_SEND: u32 = 402;
pub const IDM_ACTIONS_RCV: u32 = 403;
pub const IDM_ACTIONS_CAP: u32 = 404;
pub const IDM_ACTIONS_PRINT: u32 = 405;
pub const IDM_ACTIONS_SEND_TEXT: u32 = 406;
pub const IDM_ACTIONS_WAIT_FOR_CALL: u32 = 407;
pub const IDM_ACTIONS_STOP_WAITING: u32 = 408;

// MENUCAPTURE / PRINTCAPTURE command IDs
pub const IDM_CAPTURE_STOP: u32 = 420;
pub const IDM_CAPTURE_PAUSE: u32 = 421;
pub const IDM_CAPTURE_RESUME: u32 = 422;
pub const IDM_PRNECHO_STOP: u32 = 424;
pub const IDM_PRNECHO_PAUSE: u32 = 425;
pub const IDM_PRNECHO_RESUME: u32 = 426;

// Help menu IDs
pub const IDM_HELPTOPICS: u32 = 501;
pub const IDM_ABOUT: u32 = 502;

// SESSIONCONTEXTMENU command IDs
pub const IDM_CONTEXT_SEND: u32 = 800;
pub const IDM_CONTEXT_RECEIVE: u32 = 801;
pub const IDM_CONTEXT_PRINT: u32 = 802;
pub const IDM_CONTEXT_COPY: u32 = 803;
pub const IDM_CONTEXT_PASTE: u32 = 804;
pub const IDM_CONTEXT_SELECT_ALL: u32 = 805;
pub const IDM_CONTEXT_SNAP: u32 = 807;

// RT_ACCELERATOR ID 100 command ID (Shift+F10 -> session context menu)
pub const IDM_CONTEXT_MENU: u32 = 1792;

// IDD_NEWCONNECTION (600) Connection Description control IDs
pub const IDC_NC_ICON_PREVIEW: u32 = 101;
pub const IDC_NC_HEADER: u32 = 102;
pub const IDC_NC_NAME_EDIT: u32 = 106;
pub const IDC_NC_ICON_LIST: u32 = 108;

// IDD_TAB_PHONENUMBER (2400) & IDD_CNCT_NEWPHONE (2900) Connect To control IDs
pub const IDC_CNCT_SYSTEM_NAME: u32 = 103;
pub const IDC_CNCT_AREA_LABEL: u32 = 106;
pub const IDC_CNCT_AREA_EDIT: u32 = 107;
pub const IDC_CNCT_PHONE_LABEL: u32 = 108;
pub const IDC_CNCT_PHONE_EDIT: u32 = 109;
pub const IDC_CNCT_DEVICE_COMBO: u32 = 111;
pub const IDC_CNCT_COUNTRY_LABEL: u32 = 113;
pub const IDC_CNCT_COUNTRY_COMBO: u32 = 114;
pub const IDC_CNCT_CONFIGURE: u32 = 115;
pub const IDC_CNCT_USE_COUNTRY: u32 = 116;
pub const IDC_CNCT_CHANGE_ICON: u32 = 117;
pub const IDC_CNCT_REDIAL_BUSY: u32 = 119;
pub const IDC_CNCT_PORT_LABEL: u32 = 206;
pub const IDC_CNCT_PORT_EDIT: u32 = 207;
pub const IDC_CNCT_HOST_LABEL: u32 = 213;
pub const IDC_CNCT_HOST_EDIT: u32 = 214;

// IDD_TAB_TERMINAL (2500) Settings property page control IDs
pub const IDC_TERMINAL_CK_SOUND: u32 = 304;
pub const IDC_TERMINAL_CB_EMULATION: u32 = 322;
pub const IDC_TERMINAL_RB_TERMKEYS: u32 = 324;
pub const IDC_TERMINAL_RB_WINDKEYS: u32 = 325;
pub const IDC_TERMINAL_PB_TERMINAL: u32 = 326;
pub const IDC_TERMINAL_PB_ASCII: u32 = 327;
pub const IDC_TERMINAL_EF_BACKSCRL: u32 = 328;
pub const IDC_TERMINAL_PB_TRANSLATE: u32 = 330;
pub const IDC_TERMINAL_RB_CTRLH: u32 = 332;
pub const IDC_TERMINAL_RB_DEL: u32 = 333;
pub const IDC_TERMINAL_RB_CTRLHSPACE: u32 = 334;
pub const IDC_TERMINAL_EF_TELNETID: u32 = 336;

// IDD_ASCII_SETUP (2700) control IDs
pub const IDC_ASCII_SEND_LF: u32 = 401;
pub const IDC_ASCII_LOCAL_ECHO: u32 = 402;
pub const IDC_ASCII_APPEND_LF: u32 = 404;
pub const IDC_ASCII_FORCE_7BIT: u32 = 405;
pub const IDC_ASCII_WRAP_LINES: u32 = 406;
pub const IDC_ASCII_LINE_DELAY: u32 = 408;
pub const IDC_ASCII_CHAR_DELAY: u32 = 411;

// IDD_ANSI_SETTINGS (3500) / IDD_VT100_SETTINGS (3600) control IDs
pub const IDC_EMU_KEYPAD_APP: u32 = 104;
pub const IDC_EMU_CURSOR_KEYPAD: u32 = 106;
pub const IDC_EMU_132_COLS: u32 = 107;
pub const IDC_EMU_CHARSET: u32 = 110;
pub const IDC_EMU_CURSOR_BLOCK: u32 = 112;
pub const IDC_EMU_CURSOR_UNDERLINE: u32 = 113;
pub const IDC_EMU_CURSOR_BLINK: u32 = 114;

// IDD_XFER_SEND (100) / IDD_XFER_RECEIVE (200) / IDD_CAPTURE (2300) control IDs
pub const IDC_XFER_PATH_EDIT: u32 = 101;
pub const IDC_XFER_BROWSE: u32 = 102;
pub const IDC_XFER_PROTOCOL_COMBO: u32 = 104;
pub const IDC_XFER_RCV_CLOSE: u32 = 105;
pub const IDC_XFER_RCV_RECEIVE: u32 = 106;
pub const IDC_XFER_SEND_GO: u32 = 108;
pub const IDC_CAP_FILE_EDIT: u32 = 105;
pub const IDC_CAP_BROWSE: u32 = 123;
pub const IDC_CAP_START: u32 = 124;

// IDD_CNCT_CONFIRM (2800) / IDD_ABOUT (2750) / IDD_DEFAULT_TELNET (2753)
pub const IDC_DIAL_PHONE_EDIT: u32 = 105;
pub const IDC_DIAL_MODIFY: u32 = 106;
pub const IDC_DIAL_LOCATION_COMBO: u32 = 108;
pub const IDC_DIAL_PROPERTIES: u32 = 109;
pub const IDC_DIAL_NOW: u32 = 117;
pub const IDC_ABOUT_UPGRADE: u32 = 100;
pub const IDC_TELNET_DONT_ASK: u32 = 200;

// ---------------------------------------------------------------------------
// Main session window spec (exact InitializeSessionHandle child HWND order)
// ---------------------------------------------------------------------------

static DLG_MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATUS_WIN,
        class_name: "msctls_statusbar32",
        text: "Disconnected",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 226,
        cx: 380,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TOOLBAR_WIN,
        class_name: "ToolbarWindow32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 380,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_TERMINAL_WIN,
        class_name: TERM_CLASS_NAME,
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_HSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 0,
        y: 18,
        cx: 380,
        cy: 208,
    },
];

pub static DLG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: "New Connection - HyperTerminal",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
    ex_style: WS_EX_WINDOWEDGE,
    x: 0,
    y: 0,
    cx: 380,
    cy: 240,
    controls: DLG_MAIN_CONTROLS,
};

// ---------------------------------------------------------------------------
// Authentic accelerator table (RT_ACCELERATOR ID 100 + MAINMENU shortcuts)
// ---------------------------------------------------------------------------

pub static PE_ACCEL_TABLE: &[RecompAccel] = &[RecompAccel {
    virt: FVIRTKEY | FSHIFT,
    key: VK_F10,
    cmd: IDM_CONTEXT_MENU as u16,
}];

pub static ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FSHIFT,
        key: VK_F10,
        cmd: IDM_CONTEXT_MENU as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'C' as u16,
        cmd: IDM_COPY as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'V' as u16,
        cmd: IDM_PASTE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_F4,
        cmd: IDM_EXIT as u16,
    },
];

// Authentic dialog resource IDs extracted from hypertrm.dll (v5.0.2195.6684)
pub const IDD_MAIN: u32 = 1;
pub const IDD_XFER_SEND: u32 = 100;
pub const IDD_XFER_RECEIVE: u32 = 200;
pub const IDD_XFER_RCV_NAME: u32 = 300;
pub const IDD_XFER_RCV_NAME_ALT: u32 = 400;
pub const IDD_XFER_DISPLAY_SMALL: u32 = 500;
pub const IDD_NEWCONNECTION: u32 = 600;
pub const IDD_XFER_ZMDM_SND: u32 = 700;
pub const IDD_XFER_ZMDM_RCV: u32 = 800;
pub const IDD_XFER_XMDM_SND: u32 = 900;
pub const IDD_XFER_XMDM_RCV: u32 = 1000;
pub const IDD_XFER_YMDM_SND: u32 = 1100;
pub const IDD_XFER_YMDM_RCV: u32 = 1200;
pub const IDD_XFER_KRM_SND: u32 = 1300;
pub const IDD_XFER_KRM_RCV: u32 = 1400;
pub const IDD_XFER_CSB_RCV: u32 = 1500;
pub const IDD_XFER_HPR_SND: u32 = 1600;
pub const IDD_XFER_HPR_RCV: u32 = 1700;
pub const IDD_XFER_MDMX_SND: u32 = 1800;
pub const IDD_CAPTURE: u32 = 2300;
pub const IDD_TAB_PHONENUMBER: u32 = 2400;
pub const IDD_TAB_TERMINAL: u32 = 2500;
pub const IDD_PRINTABORT: u32 = 2600;
pub const IDD_PAGESETUP: u32 = 2601;
pub const IDD_ASCII_SETUP: u32 = 2700;
pub const IDD_ABOUT: u32 = 2750;
pub const IDD_UPGRADE_INFO: u32 = 2751;
pub const IDD_DEFAULT_TELNET: u32 = 2753;
pub const IDD_CNCT_CONFIRM: u32 = 2800;
pub const IDD_CNCT_NEWPHONE: u32 = 2900;
pub const IDD_DIALING: u32 = 3000;
pub const IDD_HYPERTERMINAL_MSG: u32 = 3100;
pub const IDD_ANSI_SETTINGS: u32 = 3500;
pub const IDD_VT100_SETTINGS: u32 = 3600;
pub const IDD_VT100J_SETTINGS: u32 = 3650;
pub const IDD_VT52_SETTINGS: u32 = 3700;
pub const IDD_TTY_SETTINGS: u32 = 3800;
pub const IDD_MINITEL_SETTINGS: u32 = 3900;
pub const IDD_VIEWDATA_SETTINGS: u32 = 3950;
pub const IDD_REGISTRATION_REMINDER: u32 = 4000;

static DLG_XFER_SEND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 106, class_name: "STATIC", text: "Folder:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 7, cx: 33, cy: 8 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "", style: 0x5002_0080, ex_style: 0x0000_0000, x: 32, y: 7, cx: 188, cy: 8 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "&Send", style: 0x5001_0001, ex_style: 0x0000_0000, x: 70, y: 79, cx: 50, cy: 14 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "&Close", style: 0x5001_0000, ex_style: 0x0000_0000, x: 122, y: 79, cx: 49, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 173, y: 79, cx: 50, cy: 14 },
    RecompControlSpec { id: 100, class_name: "STATIC", text: "&Filename:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 19, cx: 32, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 7, y: 28, cx: 162, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 172, y: 27, cx: 50, cy: 14 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "&Protocol:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 46, cx: 31, cy: 8 },
    RecompControlSpec { id: 104, class_name: "COMBOBOX", text: "", style: 0x5021_0103, ex_style: 0x0000_0000, x: 7, y: 55, cx: 215, cy: 73 },
];

pub static DLG_XFER_SEND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_SEND,
    title: "Send File",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_2040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 229,
    cy: 98,
    controls: DLG_XFER_SEND_CONTROLS,
};

static DLG_XFER_RECEIVE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&Receive", style: 0x5001_0001, ex_style: 0x0000_0000, x: 69, y: 67, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "&Close", style: 0x5001_0000, ex_style: 0x0000_0000, x: 121, y: 67, cx: 49, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 173, y: 67, cx: 50, cy: 14 },
    RecompControlSpec { id: 100, class_name: "STATIC", text: "&Place received file in the following folder:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 7, cx: 182, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 7, y: 16, cx: 162, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 172, y: 15, cx: 50, cy: 14 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "&Use receiving protocol:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 34, cx: 164, cy: 8 },
    RecompControlSpec { id: 104, class_name: "COMBOBOX", text: "", style: 0x5021_0103, ex_style: 0x0000_0000, x: 7, y: 43, cx: 215, cy: 73 },
];

pub static DLG_XFER_RECEIVE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_RECEIVE,
    title: "Receive File",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_2040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 229,
    cy: 87,
    controls: DLG_XFER_RECEIVE_CONTROLS,
};

static DLG_XFER_RCV_NAME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "STATIC", text: "Folder:", style: 0x5000_0000, ex_style: 0x0000_0000, x: 7, y: 7, cx: 33, cy: 10 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "", style: 0x5000_0080, ex_style: 0x0000_0000, x: 41, y: 6, cx: 154, cy: 10 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "&Filename:", style: 0x5000_0000, ex_style: 0x0000_0000, x: 7, y: 23, cx: 32, cy: 10 },
    RecompControlSpec { id: 104, class_name: "EDIT", text: "", style: 0x5081_0000, ex_style: 0x0000_0000, x: 41, y: 22, cx: 161, cy: 12 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0080, ex_style: 0x0000_0000, x: 7, y: 43, cx: 194, cy: 23 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 98, y: 77, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 152, y: 77, cx: 50, cy: 14 },
];

pub static DLG_XFER_RCV_NAME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_RCV_NAME,
    title: "Receive Filename",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_2040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 210,
    cy: 98,
    controls: DLG_XFER_RCV_NAME_CONTROLS,
};

static DLG_XFER_RCV_NAME_ALT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 100, class_name: "STATIC", text: "Xmodem never sends a filename, so you must specify a filename for storing the received file.", style: 0x5000_0000, ex_style: 0x0000_0000, x: 7, y: 7, cx: 174, cy: 18 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "Folder:", style: 0x5000_0000, ex_style: 0x0000_0000, x: 7, y: 32, cx: 32, cy: 10 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "&Filename:", style: 0x5000_0000, ex_style: 0x0000_0000, x: 7, y: 47, cx: 32, cy: 10 },
    RecompControlSpec { id: 104, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 40, y: 46, cx: 150, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 86, y: 68, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 140, y: 68, cx: 50, cy: 14 },
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x5001_0880, ex_style: 0x0000_0000, x: 40, y: 32, cx: 150, cy: 12 },
];

pub static DLG_XFER_RCV_NAME_ALT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_RCV_NAME_ALT,
    title: "Receive Filename",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_2040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 197,
    cy: 90,
    controls: DLG_XFER_RCV_NAME_ALT_CONTROLS,
};

static DLG_XFER_DISPLAY_SMALL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1090, class_name: "STATIC", text: "File &Name:", style: 0x5002_0000, ex_style: 0x0000_0000, x: -10, y: -10, cx: 1, cy: 1 },
    RecompControlSpec { id: 1152, class_name: "EDIT", text: "", style: 0x5080_0090, ex_style: 0x0000_0000, x: -10, y: -10, cx: 1, cy: 1 },
    RecompControlSpec { id: 1120, class_name: "LISTBOX", text: "", style: 0x50A0_0053, ex_style: 0x0000_0000, x: -10, y: -10, cx: 1, cy: 1 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Folders:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 6, cx: 92, cy: 9 },
    RecompControlSpec { id: 1088, class_name: "STATIC", text: "", style: 0x5000_0080, ex_style: 0x0000_0000, x: 7, y: 17, cx: 92, cy: 9 },
    RecompControlSpec { id: 1121, class_name: "LISTBOX", text: "", style: 0x50A1_0053, ex_style: 0x0000_0000, x: 7, y: 33, cx: 96, cy: 68 },
    RecompControlSpec { id: 1047, class_name: "BUTTON", text: "", style: 0x5000_0003, ex_style: 0x0000_0000, x: -10, y: -10, cx: 1, cy: 1 },
    RecompControlSpec { id: 1089, class_name: "STATIC", text: "List Files of &Type:", style: 0x5002_0000, ex_style: 0x0000_0000, x: -10, y: -10, cx: 1, cy: 1 },
    RecompControlSpec { id: 1136, class_name: "COMBOBOX", text: "", style: 0x50A0_0043, ex_style: 0x0000_0000, x: -10, y: -10, cx: 1, cy: 1 },
    RecompControlSpec { id: 1091, class_name: "STATIC", text: "Dri&ves:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 99, cx: 24, cy: 8 },
    RecompControlSpec { id: 1137, class_name: "COMBOBOX", text: "", style: 0x50A1_0353, ex_style: 0x0000_0000, x: 7, y: 109, cx: 96, cy: 68 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5003_0001, ex_style: 0x0000_0000, x: 110, y: 6, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5003_0000, ex_style: 0x0000_0000, x: 110, y: 23, cx: 50, cy: 14 },
    RecompControlSpec { id: 1040, class_name: "BUTTON", text: "&Read Only", style: 0x5002_0003, ex_style: 0x0000_0000, x: -10, y: -10, cx: 1, cy: 1 },
];

pub static DLG_XFER_DISPLAY_SMALL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_DISPLAY_SMALL,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 168,
    cy: 133,
    controls: DLG_XFER_DISPLAY_SMALL_CONTROLS,
};

static DLG_NEWCONNECTION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x5000_0003, ex_style: 0x0000_0000, x: 7, y: 7, cx: 18, cy: 20 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "New Connection", style: 0x5002_0080, ex_style: 0x0000_0000, x: 32, y: 15, cx: 172, cy: 8 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 7, y: 132, cx: 203, cy: 2 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "Enter a name and choose an icon for the connection:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 41, cx: 175, cy: 8 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "&Name:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 55, cx: 22, cy: 8 },
    RecompControlSpec { id: 106, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 7, y: 64, cx: 203, cy: 12 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "&Icon:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 81, cx: 18, cy: 8 },
    RecompControlSpec { id: 108, class_name: "LISTBOX", text: "", style: 0x5091_1311, ex_style: 0x0000_0000, x: 7, y: 90, cx: 203, cy: 35 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 107, y: 141, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 160, y: 141, cx: 50, cy: 14 },
];

pub static DLG_NEWCONNECTION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NEWCONNECTION,
    title: "Connection Description",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 217,
    cy: 164,
    controls: DLG_NEWCONNECTION_CONTROLS,
};

static DLG_XFER_ZMDM_SND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 178, y: 150, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 150, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 5, y: 70, cx: 277, cy: 2 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Sending:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 10, cx: 30, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 8, cx: 237, cy: 12 },
    RecompControlSpec { id: 135, class_name: "STATIC", text: "Last event:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 31, cx: 38, cy: 8 },
    RecompControlSpec { id: 136, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 29, cx: 144, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 215, y: 31, cx: 19, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 29, cx: 47, cy: 12 },
    RecompControlSpec { id: 150, class_name: "STATIC", text: "Status:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 24, cy: 8 },
    RecompControlSpec { id: 151, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 51, cx: 144, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 207, y: 53, cx: 27, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 51, cx: 47, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 81, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 45, y: 79, cx: 149, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 199, y: 79, cx: 69, cy: 12 },
    RecompControlSpec { id: 165, class_name: "STATIC", text: "Total:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 101, cx: 20, cy: 8 },
    RecompControlSpec { id: 166, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 45, y: 99, cx: 149, cy: 12 },
    RecompControlSpec { id: 167, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 199, y: 99, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 120, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 118, cx: 47, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 103, y: 120, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 142, y: 118, cx: 47, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 194, y: 120, cx: 41, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 118, cx: 47, cy: 12 },
];

pub static DLG_XFER_ZMDM_SND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_ZMDM_SND,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 10,
    y: 15,
    cx: 289,
    cy: 172,
    controls: DLG_XFER_ZMDM_SND_CONTROLS,
};

static DLG_XFER_ZMDM_RCV_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 178, y: 130, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 130, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 72, cx: 277, cy: 2 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Sending:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 10, cx: 30, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 8, cx: 236, cy: 12 },
    RecompControlSpec { id: 135, class_name: "STATIC", text: "Last event:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 31, cx: 38, cy: 8 },
    RecompControlSpec { id: 136, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 29, cx: 142, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 215, y: 31, cx: 21, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 29, cx: 47, cy: 12 },
    RecompControlSpec { id: 150, class_name: "STATIC", text: "Status:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 24, cy: 8 },
    RecompControlSpec { id: 151, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 51, cx: 142, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 207, y: 53, cx: 29, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 51, cx: 47, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 82, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 46, y: 80, cx: 149, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 199, y: 80, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 102, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 100, cx: 47, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 100, y: 102, cx: 41, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 141, y: 100, cx: 47, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 193, y: 102, cx: 43, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 100, cx: 47, cy: 12 },
];

pub static DLG_XFER_ZMDM_RCV: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_ZMDM_RCV,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 10,
    y: 17,
    cx: 289,
    cy: 153,
    controls: DLG_XFER_ZMDM_RCV_CONTROLS,
};

static DLG_XFER_XMDM_SND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 124, y: 170, cx: 50, cy: 14 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Skip file", style: 0x5001_0000, ex_style: 0x0000_0000, x: 178, y: 170, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 170, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 92, cx: 277, cy: 2 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "Receiving:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 13, cx: 39, cy: 8 },
    RecompControlSpec { id: 111, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 47, y: 11, cx: 235, cy: 12 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Storing as:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 33, cx: 39, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 47, y: 31, cx: 142, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 217, y: 33, cx: 19, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 236, y: 31, cx: 46, cy: 12 },
    RecompControlSpec { id: 135, class_name: "STATIC", text: "Last event:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 39, cy: 8 },
    RecompControlSpec { id: 136, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 47, y: 51, cx: 142, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 209, y: 53, cx: 27, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 236, y: 51, cx: 46, cy: 12 },
    RecompControlSpec { id: 150, class_name: "STATIC", text: "Status:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 74, cx: 25, cy: 8 },
    RecompControlSpec { id: 151, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 47, y: 72, cx: 142, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 103, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 47, y: 101, cx: 151, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 203, y: 101, cx: 69, cy: 12 },
    RecompControlSpec { id: 165, class_name: "STATIC", text: "Total:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 122, cx: 20, cy: 8 },
    RecompControlSpec { id: 166, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 47, y: 120, cx: 151, cy: 12 },
    RecompControlSpec { id: 167, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 203, y: 120, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 143, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 47, y: 141, cx: 46, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 100, y: 143, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 139, y: 141, cx: 46, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 194, y: 143, cx: 43, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 236, y: 141, cx: 46, cy: 12 },
];

pub static DLG_XFER_XMDM_SND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_XMDM_SND,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 9,
    y: 15,
    cx: 289,
    cy: 191,
    controls: DLG_XFER_XMDM_SND_CONTROLS,
};

static DLG_XFER_XMDM_RCV_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 124, y: 152, cx: 50, cy: 14 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Skip file", style: 0x5001_0000, ex_style: 0x0000_0000, x: 178, y: 152, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 152, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 93, cx: 277, cy: 2 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "Receiving:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 12, cx: 39, cy: 8 },
    RecompControlSpec { id: 111, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 10, cx: 236, cy: 12 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Storing as:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 33, cx: 39, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 31, cx: 137, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 215, y: 33, cx: 19, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 31, cx: 47, cy: 12 },
    RecompControlSpec { id: 135, class_name: "STATIC", text: "Last event:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 39, cy: 8 },
    RecompControlSpec { id: 136, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 51, cx: 137, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 207, y: 53, cx: 27, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 51, cx: 47, cy: 12 },
    RecompControlSpec { id: 150, class_name: "STATIC", text: "Status:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 74, cx: 25, cy: 8 },
    RecompControlSpec { id: 151, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 72, cx: 137, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 104, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 46, y: 102, cx: 151, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 201, y: 102, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 123, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 46, y: 121, cx: 47, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 98, y: 123, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 137, y: 121, cx: 47, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 188, y: 123, cx: 41, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 229, y: 121, cx: 47, cy: 12 },
];

pub static DLG_XFER_XMDM_RCV: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_XMDM_RCV,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 14,
    y: 18,
    cx: 289,
    cy: 173,
    controls: DLG_XFER_XMDM_RCV_CONTROLS,
};

static DLG_XFER_YMDM_SND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 179, y: 173, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 173, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 93, cx: 277, cy: 2 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Sending:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 10, cx: 30, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 8, cx: 238, cy: 12 },
    RecompControlSpec { id: 140, class_name: "STATIC", text: "Packet:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 31, cx: 27, cy: 8 },
    RecompControlSpec { id: 141, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 29, cx: 44, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 218, y: 52, cx: 21, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 238, y: 51, cx: 44, cy: 12 },
    RecompControlSpec { id: 200, class_name: "STATIC", text: "Last error:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 74, cx: 36, cy: 8 },
    RecompControlSpec { id: 201, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 72, cx: 151, cy: 12 },
    RecompControlSpec { id: 185, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 27, cy: 8 },
    RecompControlSpec { id: 186, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 51, cx: 44, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 104, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 44, y: 102, cx: 151, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 201, y: 102, cx: 69, cy: 12 },
    RecompControlSpec { id: 165, class_name: "STATIC", text: "Total:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 124, cx: 20, cy: 8 },
    RecompControlSpec { id: 166, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 44, y: 122, cx: 151, cy: 12 },
    RecompControlSpec { id: 167, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 201, y: 122, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 145, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 143, cx: 44, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 112, y: 145, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 151, y: 143, cx: 44, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 197, y: 145, cx: 41, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 238, y: 143, cx: 44, cy: 12 },
    RecompControlSpec { id: 190, class_name: "STATIC", text: "Error checking:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 98, y: 31, cx: 54, cy: 8 },
    RecompControlSpec { id: 191, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 151, y: 29, cx: 44, cy: 12 },
    RecompControlSpec { id: 195, class_name: "STATIC", text: "File size:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 206, y: 31, cx: 33, cy: 8 },
    RecompControlSpec { id: 196, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 238, y: 29, cx: 44, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Total retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 106, y: 53, cx: 46, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 151, y: 51, cx: 44, cy: 12 },
];

pub static DLG_XFER_YMDM_SND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_YMDM_SND,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 8,
    y: 17,
    cx: 289,
    cy: 196,
    controls: DLG_XFER_YMDM_SND_CONTROLS,
};

static DLG_XFER_YMDM_RCV_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 180, y: 153, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 234, y: 153, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 94, cx: 277, cy: 2 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Sending:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 11, cx: 30, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 9, cx: 237, cy: 12 },
    RecompControlSpec { id: 140, class_name: "STATIC", text: "Packet:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 32, cx: 27, cy: 8 },
    RecompControlSpec { id: 141, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 30, cx: 47, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 216, y: 53, cx: 21, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 52, cx: 47, cy: 12 },
    RecompControlSpec { id: 200, class_name: "STATIC", text: "Last error:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 74, cx: 36, cy: 8 },
    RecompControlSpec { id: 201, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 72, cx: 153, cy: 12 },
    RecompControlSpec { id: 185, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 27, cy: 8 },
    RecompControlSpec { id: 186, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 51, cx: 47, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 105, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0084, ex_style: 0x0000_0000, x: 45, y: 103, cx: 153, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 201, y: 103, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 124, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 122, cx: 47, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 108, y: 124, cx: 41, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 147, y: 122, cx: 47, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 195, y: 124, cx: 41, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 122, cx: 47, cy: 12 },
    RecompControlSpec { id: 190, class_name: "STATIC", text: "Error checking:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 96, y: 32, cx: 54, cy: 8 },
    RecompControlSpec { id: 191, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 148, y: 30, cx: 47, cy: 12 },
    RecompControlSpec { id: 195, class_name: "STATIC", text: "File size:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 204, y: 32, cx: 33, cy: 8 },
    RecompControlSpec { id: 196, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 30, cx: 47, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Total retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 104, y: 53, cx: 46, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 148, y: 51, cx: 47, cy: 12 },
];

pub static DLG_XFER_YMDM_RCV: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_YMDM_RCV,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 13,
    y: 18,
    cx: 289,
    cy: 174,
    controls: DLG_XFER_YMDM_RCV_CONTROLS,
};

static DLG_XFER_KRM_SND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 179, y: 174, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 174, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 113, cx: 277, cy: 2 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "Receiving:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 10, cx: 39, cy: 8 },
    RecompControlSpec { id: 111, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 8, cx: 237, cy: 12 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Storing as:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 32, cx: 39, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 30, cx: 237, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 219, y: 74, cx: 21, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 239, y: 72, cx: 43, cy: 12 },
    RecompControlSpec { id: 140, class_name: "STATIC", text: "Packet:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 28, cy: 8 },
    RecompControlSpec { id: 141, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 51, cx: 43, cy: 12 },
    RecompControlSpec { id: 185, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 74, cx: 26, cy: 8 },
    RecompControlSpec { id: 186, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 72, cx: 43, cy: 12 },
    RecompControlSpec { id: 200, class_name: "STATIC", text: "Last error:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 95, cx: 38, cy: 8 },
    RecompControlSpec { id: 201, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 93, cx: 149, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 126, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 45, y: 124, cx: 149, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 200, y: 124, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 145, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 143, cx: 43, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 112, y: 145, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 151, y: 143, cx: 43, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 198, y: 145, cx: 41, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 239, y: 143, cx: 43, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Total retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 106, y: 75, cx: 46, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 151, y: 72, cx: 43, cy: 12 },
    RecompControlSpec { id: 190, class_name: "STATIC", text: "Error checking:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 98, y: 53, cx: 54, cy: 8 },
    RecompControlSpec { id: 191, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 151, y: 51, cx: 43, cy: 12 },
    RecompControlSpec { id: 195, class_name: "STATIC", text: "File size:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 207, y: 53, cx: 33, cy: 8 },
    RecompControlSpec { id: 196, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 239, y: 51, cx: 43, cy: 12 },
];

pub static DLG_XFER_KRM_SND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_KRM_SND,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 12,
    y: 20,
    cx: 289,
    cy: 194,
    controls: DLG_XFER_KRM_SND_CONTROLS,
};

static DLG_XFER_KRM_RCV_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 180, y: 152, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 233, y: 152, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 93, cx: 277, cy: 2 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Sending:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 10, cx: 30, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 8, cx: 238, cy: 12 },
    RecompControlSpec { id: 140, class_name: "STATIC", text: "Packet:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 33, cx: 27, cy: 8 },
    RecompControlSpec { id: 141, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 31, cx: 43, cy: 12 },
    RecompControlSpec { id: 200, class_name: "STATIC", text: "Last error:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 75, cx: 36, cy: 8 },
    RecompControlSpec { id: 201, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 73, cx: 148, cy: 12 },
    RecompControlSpec { id: 185, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 54, cx: 27, cy: 8 },
    RecompControlSpec { id: 186, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 52, cx: 43, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 105, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 44, y: 103, cx: 149, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 199, y: 103, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 125, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 123, cx: 43, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 106, y: 125, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 145, y: 123, cx: 43, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 197, y: 125, cx: 41, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 239, y: 123, cx: 43, cy: 12 },
    RecompControlSpec { id: 190, class_name: "STATIC", text: "Error checking:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 96, y: 33, cx: 54, cy: 8 },
    RecompControlSpec { id: 191, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 149, y: 31, cx: 133, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Total retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 104, y: 54, cx: 46, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 149, y: 52, cx: 43, cy: 12 },
];

pub static DLG_XFER_KRM_RCV: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_KRM_RCV,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 20,
    y: 20,
    cx: 289,
    cy: 173,
    controls: DLG_XFER_KRM_RCV_CONTROLS,
};

static DLG_XFER_CSB_RCV_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 177, y: 133, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 133, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 94, cx: 277, cy: 2 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Storing as:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 11, cx: 39, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 48, y: 9, cx: 234, cy: 12 },
    RecompControlSpec { id: 140, class_name: "STATIC", text: "Packet:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 31, cx: 28, cy: 8 },
    RecompControlSpec { id: 141, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 48, y: 29, cx: 43, cy: 12 },
    RecompControlSpec { id: 185, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 26, cy: 8 },
    RecompControlSpec { id: 186, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 48, y: 51, cx: 43, cy: 12 },
    RecompControlSpec { id: 200, class_name: "STATIC", text: "Last error:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 74, cx: 38, cy: 8 },
    RecompControlSpec { id: 201, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 48, y: 72, cx: 141, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 106, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 48, y: 104, cx: 43, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 193, y: 75, cx: 43, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 73, cx: 47, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Total retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 100, y: 53, cx: 46, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 146, y: 51, cx: 43, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 219, y: 53, cx: 17, cy: 8 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 51, cx: 47, cy: 12 },
    RecompControlSpec { id: 190, class_name: "STATIC", text: "Error checking:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 99, y: 30, cx: 54, cy: 8 },
    RecompControlSpec { id: 191, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 152, y: 29, cx: 130, cy: 12 },
];

pub static DLG_XFER_CSB_RCV: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_CSB_RCV,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 9,
    y: 18,
    cx: 290,
    cy: 154,
    controls: DLG_XFER_CSB_RCV_CONTROLS,
};

static DLG_XFER_HPR_SND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 178, y: 171, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 171, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 93, cx: 277, cy: 2 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Sending:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 9, cx: 30, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 8, cx: 237, cy: 12 },
    RecompControlSpec { id: 140, class_name: "STATIC", text: "Packet:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 32, cx: 27, cy: 8 },
    RecompControlSpec { id: 141, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 30, cx: 46, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 124, y: 32, cx: 19, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 144, y: 30, cx: 46, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Total retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 99, y: 53, cx: 46, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 144, y: 51, cx: 46, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 104, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 42, y: 102, cx: 149, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 199, y: 102, cx: 69, cy: 12 },
    RecompControlSpec { id: 165, class_name: "STATIC", text: "Total:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 123, cx: 20, cy: 8 },
    RecompControlSpec { id: 166, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 42, y: 121, cx: 149, cy: 12 },
    RecompControlSpec { id: 167, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 199, y: 121, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 143, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 42, y: 141, cx: 43, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 95, y: 143, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 135, y: 141, cx: 43, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 193, y: 143, cx: 43, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 235, y: 141, cx: 47, cy: 12 },
    RecompControlSpec { id: 185, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 29, cy: 8 },
    RecompControlSpec { id: 186, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 51, cx: 46, cy: 12 },
    RecompControlSpec { id: 200, class_name: "STATIC", text: "Last error:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 74, cx: 35, cy: 8 },
    RecompControlSpec { id: 201, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 45, y: 72, cx: 145, cy: 12 },
];

pub static DLG_XFER_HPR_SND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_HPR_SND,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 19,
    y: 18,
    cx: 289,
    cy: 191,
    controls: DLG_XFER_HPR_SND_CONTROLS,
};

static DLG_XFER_HPR_RCV_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 177, y: 153, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 232, y: 153, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 92, cx: 277, cy: 2 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Sending:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 11, cx: 30, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 43, y: 9, cx: 239, cy: 12 },
    RecompControlSpec { id: 140, class_name: "STATIC", text: "Packet:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 32, cx: 27, cy: 8 },
    RecompControlSpec { id: 141, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 43, y: 30, cx: 43, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 122, y: 32, cx: 21, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 142, y: 30, cx: 43, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Total retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 97, y: 53, cx: 46, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 142, y: 51, cx: 43, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 104, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 43, y: 102, cx: 149, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 198, y: 102, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 126, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 43, y: 124, cx: 46, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 95, y: 126, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 135, y: 124, cx: 46, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 192, y: 126, cx: 41, cy: 8 },
    RecompControlSpec { id: 181, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 234, y: 124, cx: 46, cy: 12 },
    RecompControlSpec { id: 185, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 29, cy: 8 },
    RecompControlSpec { id: 186, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 43, y: 51, cx: 43, cy: 12 },
    RecompControlSpec { id: 200, class_name: "STATIC", text: "Last error:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 74, cx: 35, cy: 8 },
    RecompControlSpec { id: 201, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 43, y: 72, cx: 109, cy: 12 },
];

pub static DLG_XFER_HPR_RCV: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_HPR_RCV,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 25,
    y: 17,
    cx: 289,
    cy: 174,
    controls: DLG_XFER_HPR_RCV_CONTROLS,
};

static DLG_XFER_MDMX_SND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Skip File", style: 0x5001_0000, ex_style: 0x0000_0000, x: 180, y: 174, cx: 49, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&cps/bps", style: 0x5001_0000, ex_style: 0x0000_0000, x: 233, y: 174, cx: 49, cy: 14 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 5, y: 112, cx: 277, cy: 2 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "Receiving:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 10, cx: 39, cy: 8 },
    RecompControlSpec { id: 111, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 8, cx: 238, cy: 12 },
    RecompControlSpec { id: 125, class_name: "STATIC", text: "Storing as:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 32, cx: 39, cy: 8 },
    RecompControlSpec { id: 126, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 30, cx: 238, cy: 12 },
    RecompControlSpec { id: 130, class_name: "STATIC", text: "Files:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 214, y: 73, cx: 19, cy: 8 },
    RecompControlSpec { id: 131, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 234, y: 71, cx: 48, cy: 12 },
    RecompControlSpec { id: 140, class_name: "STATIC", text: "Packet:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 53, cx: 28, cy: 8 },
    RecompControlSpec { id: 141, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 51, cx: 30, cy: 12 },
    RecompControlSpec { id: 145, class_name: "STATIC", text: "Total retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 84, y: 73, cx: 46, cy: 8 },
    RecompControlSpec { id: 146, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 129, y: 71, cx: 41, cy: 12 },
    RecompControlSpec { id: 160, class_name: "STATIC", text: "File:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 124, cx: 15, cy: 8 },
    RecompControlSpec { id: 161, class_name: "VuMeterDisplay", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 44, y: 122, cx: 139, cy: 12 },
    RecompControlSpec { id: 162, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 189, y: 122, cx: 69, cy: 12 },
    RecompControlSpec { id: 170, class_name: "STATIC", text: "Elapsed:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 147, cx: 30, cy: 8 },
    RecompControlSpec { id: 171, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 145, cx: 40, cy: 12 },
    RecompControlSpec { id: 175, class_name: "STATIC", text: "Remaining:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 91, y: 147, cx: 38, cy: 8 },
    RecompControlSpec { id: 176, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 130, y: 145, cx: 40, cy: 12 },
    RecompControlSpec { id: 180, class_name: "STATIC", text: "Throughput:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 192, y: 147, cx: 41, cy: 8 },
    RecompControlSpec { id: 181, class_name: "STATIC", text: "", style: 0x5000_1000, ex_style: 0x0000_0000, x: 234, y: 145, cx: 48, cy: 12 },
    RecompControlSpec { id: 185, class_name: "STATIC", text: "Retries:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 73, cx: 25, cy: 8 },
    RecompControlSpec { id: 186, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 71, cx: 30, cy: 12 },
    RecompControlSpec { id: 195, class_name: "STATIC", text: "File size:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 97, y: 53, cx: 33, cy: 8 },
    RecompControlSpec { id: 196, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 129, y: 51, cx: 41, cy: 12 },
    RecompControlSpec { id: 200, class_name: "STATIC", text: "Last error:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 6, y: 93, cx: 37, cy: 8 },
    RecompControlSpec { id: 201, class_name: "EDIT", text: "", style: 0x5081_0880, ex_style: 0x0000_0000, x: 44, y: 92, cx: 126, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 127, y: 174, cx: 49, cy: 14 },
];

pub static DLG_XFER_MDMX_SND: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XFER_MDMX_SND,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_00C0,
    ex_style: 0x0000_0000,
    x: 11,
    y: 17,
    cx: 288,
    cy: 194,
    controls: DLG_XFER_MDMX_SND_CONTROLS,
};

static DLG_CAPTURE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 106, class_name: "STATIC", text: "Folder:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 7, cx: 33, cy: 8 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "", style: 0x5002_0080, ex_style: 0x0000_0000, x: 43, y: 7, cx: 170, cy: 8 },
    RecompControlSpec { id: 100, class_name: "STATIC", text: "&File:", style: 0x5000_0000, ex_style: 0x0000_0000, x: 7, y: 20, cx: 15, cy: 10 },
    RecompControlSpec { id: 105, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 43, y: 19, cx: 137, cy: 12 },
    RecompControlSpec { id: 123, class_name: "BUTTON", text: "&Browse...", style: 0x5003_0000, ex_style: 0x0000_0000, x: 184, y: 18, cx: 50, cy: 14 },
    RecompControlSpec { id: 124, class_name: "BUTTON", text: "Start", style: 0x5003_0001, ex_style: 0x0000_0000, x: 130, y: 41, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 184, y: 41, cx: 50, cy: 14 },
];

pub static DLG_CAPTURE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CAPTURE,
    title: "Capture Text",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_28C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 241,
    cy: 62,
    controls: DLG_CAPTURE_CONTROLS,
};

static DLG_TAB_PHONENUMBER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x5000_0003, ex_style: 0x0000_0000, x: 7, y: 7, cx: 18, cy: 20 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "System Name", style: 0x5002_0080, ex_style: 0x0000_0000, x: 32, y: 15, cx: 72, cy: 8 },
    RecompControlSpec { id: 117, class_name: "BUTTON", text: "Change &Icon...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 112, y: 12, cx: 70, cy: 14 },
    RecompControlSpec { id: 112, class_name: "STATIC", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 7, y: 40, cx: 176, cy: 2 },
    RecompControlSpec { id: 113, class_name: "STATIC", text: "&Country/region:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 47, cx: 50, cy: 8 },
    RecompControlSpec { id: 213, class_name: "STATIC", text: "&Host address:", style: 0x4802_0000, ex_style: 0x0000_0000, x: 7, y: 47, cx: 47, cy: 8 },
    RecompControlSpec { id: 114, class_name: "COMBOBOX", text: "", style: 0x5021_0103, ex_style: 0x0000_0000, x: 60, y: 45, cx: 122, cy: 59 },
    RecompControlSpec { id: 214, class_name: "EDIT", text: "", style: 0x4881_0080, ex_style: 0x0000_0000, x: 60, y: 45, cx: 122, cy: 12 },
    RecompControlSpec { id: 106, class_name: "STATIC", text: "Ar&ea code:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 81, cx: 37, cy: 8 },
    RecompControlSpec { id: 206, class_name: "STATIC", text: "Port nu&mber:", style: 0x4802_0000, ex_style: 0x0000_0000, x: 7, y: 81, cx: 55, cy: 8 },
    RecompControlSpec { id: 107, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 60, y: 79, cx: 46, cy: 12 },
    RecompControlSpec { id: 207, class_name: "EDIT", text: "", style: 0x4881_0080, ex_style: 0x0000_0000, x: 60, y: 79, cx: 122, cy: 12 },
    RecompControlSpec { id: 108, class_name: "STATIC", text: "&Phone number:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 99, cx: 51, cy: 8 },
    RecompControlSpec { id: 109, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 60, y: 97, cx: 122, cy: 12 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "Co&nnect using:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 117, cx: 51, cy: 8 },
    RecompControlSpec { id: 111, class_name: "COMBOBOX", text: "", style: 0x5021_0103, ex_style: 0x0000_0000, x: 60, y: 115, cx: 122, cy: 72 },
    RecompControlSpec { id: 115, class_name: "BUTTON", text: "Con&figure...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 60, y: 136, cx: 70, cy: 14 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: "&Use country/region code and area code", style: 0x5001_0003, ex_style: 0x0000_0000, x: 7, y: 157, cx: 140, cy: 10 },
    RecompControlSpec { id: 119, class_name: "BUTTON", text: "&Redial on busy", style: 0x5001_0003, ex_style: 0x0000_0000, x: 7, y: 168, cx: 142, cy: 10 },
    RecompControlSpec { id: 118, class_name: "STATIC", text: "Enter the area code without the long-distance prefix.", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 64, cx: 172, cy: 12 },
];

pub static DLG_TAB_PHONENUMBER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TAB_PHONENUMBER,
    title: "Connect To",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_2040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 190,
    cy: 181,
    controls: DLG_TAB_PHONENUMBER_CONTROLS,
};

static DLG_TAB_TERMINAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 323, class_name: "BUTTON", text: " Function, arrow, and ctrl keys act as ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 5, cx: 177, cy: 29 },
    RecompControlSpec { id: 324, class_name: "BUTTON", text: " &Terminal keys", style: 0x5002_0009, ex_style: 0x0000_0000, x: 15, y: 17, cx: 72, cy: 10 },
    RecompControlSpec { id: 325, class_name: "BUTTON", text: " &Windows keys", style: 0x5000_0009, ex_style: 0x0000_0000, x: 92, y: 17, cx: 79, cy: 10 },
    RecompControlSpec { id: 331, class_name: "BUTTON", text: " Backspace key sends", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 38, cx: 177, cy: 29 },
    RecompControlSpec { id: 332, class_name: "BUTTON", text: " &Ctrl+H", style: 0x5002_0009, ex_style: 0x0000_0000, x: 15, y: 50, cx: 34, cy: 10 },
    RecompControlSpec { id: 333, class_name: "BUTTON", text: " &Del", style: 0x5000_0009, ex_style: 0x0000_0000, x: 57, y: 50, cx: 27, cy: 10 },
    RecompControlSpec { id: 334, class_name: "BUTTON", text: " Ctrl+&H, Space, Ctrl+H", style: 0x5000_0009, ex_style: 0x0000_0000, x: 92, y: 50, cx: 84, cy: 10 },
    RecompControlSpec { id: 321, class_name: "STATIC", text: "&Emulation:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 71, cx: 35, cy: 8 },
    RecompControlSpec { id: 322, class_name: "COMBOBOX", text: "", style: 0x5021_0103, ex_style: 0x0000_0000, x: 7, y: 81, cx: 101, cy: 72 },
    RecompControlSpec { id: 326, class_name: "BUTTON", text: "Terminal &Setup...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 111, y: 81, cx: 73, cy: 14 },
    RecompControlSpec { id: 335, class_name: "STATIC", text: "Tel&net terminal ID:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 104, cx: 58, cy: 8 },
    RecompControlSpec { id: 336, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 83, y: 102, cx: 101, cy: 12 },
    RecompControlSpec { id: 308, class_name: "STATIC", text: "&Backscroll buffer lines:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 123, cx: 76, cy: 8 },
    RecompControlSpec { id: 328, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 83, y: 121, cx: 101, cy: 12 },
    RecompControlSpec { id: 304, class_name: "BUTTON", text: " &Play sound when connecting or disconnecting", style: 0x5001_0003, ex_style: 0x0000_0000, x: 7, y: 139, cx: 177, cy: 10 },
    RecompControlSpec { id: 327, class_name: "BUTTON", text: "&ASCII Setup...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 115, y: 165, cx: 73, cy: 14 },
    RecompControlSpec { id: 330, class_name: "BUTTON", text: "&Input Translation...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 18, y: 163, cx: 73, cy: 14 },
];

pub static DLG_TAB_TERMINAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TAB_TERMINAL,
    title: "Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_2040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 190,
    cy: 198,
    controls: DLG_TAB_TERMINAL_CONTROLS,
};

static DLG_PRINTABORT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x5002_0001, ex_style: 0x0000_0000, x: 1, y: 9, cx: 140, cy: 8 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "", style: 0x5002_0001, ex_style: 0x0000_0000, x: 1, y: 19, cx: 140, cy: 8 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "", style: 0x5002_0001, ex_style: 0x0000_0000, x: 2, y: 29, cx: 140, cy: 8 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 45, y: 49, cx: 50, cy: 14 },
];

pub static DLG_PRINTABORT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PRINTABORT,
    title: "Printing",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 142,
    cy: 70,
    controls: DLG_PRINTABORT_CONTROLS,
};

static DLG_PAGESETUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1089, class_name: "STATIC", text: "Si&ze:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 16, y: 112, cx: 36, cy: 8 },
    RecompControlSpec { id: 1137, class_name: "COMBOBOX", text: "", style: 0x5023_0103, ex_style: 0x0000_0000, x: 64, y: 110, cx: 160, cy: 160 },
    RecompControlSpec { id: 1090, class_name: "STATIC", text: "&Source:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 16, y: 132, cx: 36, cy: 8 },
    RecompControlSpec { id: 1138, class_name: "COMBOBOX", text: "", style: 0x5023_0103, ex_style: 0x0000_0000, x: 64, y: 130, cx: 160, cy: 160 },
    RecompControlSpec { id: 1056, class_name: "BUTTON", text: "P&ortrait", style: 0x5003_0009, ex_style: 0x0000_0000, x: 16, y: 170, cx: 52, cy: 12 },
    RecompControlSpec { id: 1057, class_name: "BUTTON", text: "L&andscape", style: 0x5000_0009, ex_style: 0x0000_0000, x: 16, y: 190, cx: 52, cy: 12 },
    RecompControlSpec { id: 1102, class_name: "STATIC", text: "&Left:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 88, y: 172, cx: 32, cy: 8 },
    RecompControlSpec { id: 1155, class_name: "EDIT", text: "", style: 0x5083_0000, ex_style: 0x0000_0000, x: 120, y: 170, cx: 28, cy: 12 },
    RecompControlSpec { id: 1103, class_name: "STATIC", text: "&Right:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 164, y: 172, cx: 32, cy: 8 },
    RecompControlSpec { id: 1157, class_name: "EDIT", text: "", style: 0x5083_0000, ex_style: 0x0000_0000, x: 196, y: 170, cx: 28, cy: 12 },
    RecompControlSpec { id: 1104, class_name: "STATIC", text: "&Top:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 88, y: 192, cx: 32, cy: 8 },
    RecompControlSpec { id: 1156, class_name: "EDIT", text: "", style: 0x5083_0000, ex_style: 0x0000_0000, x: 120, y: 190, cx: 28, cy: 12 },
    RecompControlSpec { id: 1105, class_name: "STATIC", text: "&Bottom:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 164, y: 192, cx: 32, cy: 8 },
    RecompControlSpec { id: 1158, class_name: "EDIT", text: "", style: 0x5083_0000, ex_style: 0x0000_0000, x: 196, y: 190, cx: 28, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5003_0001, ex_style: 0x0000_0000, x: 9, y: 219, cx: 48, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 68, y: 219, cx: 48, cy: 14 },
    RecompControlSpec { id: 1026, class_name: "BUTTON", text: "&Printer...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 127, y: 219, cx: 48, cy: 14 },
    RecompControlSpec { id: 1027, class_name: "BUTTON", text: "&Font...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 186, y: 219, cx: 48, cy: 14 },
    RecompControlSpec { id: 1080, class_name: "STATIC", text: "", style: 0x5002_0006, ex_style: 0x0000_0000, x: 80, y: 8, cx: 80, cy: 80 },
    RecompControlSpec { id: 1081, class_name: "STATIC", text: "", style: 0x5002_0005, ex_style: 0x0000_0000, x: 160, y: 12, cx: 4, cy: 80 },
    RecompControlSpec { id: 1082, class_name: "STATIC", text: "", style: 0x5002_0005, ex_style: 0x0000_0000, x: 84, y: 88, cx: 80, cy: 4 },
    RecompControlSpec { id: 1073, class_name: "BUTTON", text: "Paper", style: 0x5002_0007, ex_style: 0x0000_0000, x: 8, y: 96, cx: 224, cy: 56 },
    RecompControlSpec { id: 1072, class_name: "BUTTON", text: "Orientation", style: 0x5002_0007, ex_style: 0x0000_0000, x: 8, y: 156, cx: 64, cy: 56 },
    RecompControlSpec { id: 1075, class_name: "BUTTON", text: "Margins", style: 0x5002_0007, ex_style: 0x0000_0000, x: 80, y: 156, cx: 152, cy: 56 },
];

pub static DLG_PAGESETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGESETUP,
    title: "Page Setup",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_00C4,
    ex_style: 0x0000_0000,
    x: 32,
    y: 32,
    cx: 240,
    cy: 240,
    controls: DLG_PAGESETUP_CONTROLS,
};

static DLG_ASCII_SETUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 60, y: 155, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 114, y: 155, cx: 50, cy: 14 },
    RecompControlSpec { id: 400, class_name: "BUTTON", text: " ASCII Sending ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 5, cx: 157, cy: 75 },
    RecompControlSpec { id: 401, class_name: "BUTTON", text: " &Send line ends with line feeds", style: 0x5001_0003, ex_style: 0x0000_0000, x: 14, y: 18, cx: 109, cy: 10 },
    RecompControlSpec { id: 402, class_name: "BUTTON", text: " &Echo typed characters locally", style: 0x5001_0003, ex_style: 0x0000_0000, x: 14, y: 31, cx: 108, cy: 10 },
    RecompControlSpec { id: 407, class_name: "STATIC", text: "&Line delay:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 15, y: 46, cx: 39, cy: 11 },
    RecompControlSpec { id: 408, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 54, y: 44, cx: 28, cy: 12 },
    RecompControlSpec { id: 409, class_name: "STATIC", text: "milliseconds.", style: 0x5002_0000, ex_style: 0x0000_0000, x: 85, y: 46, cx: 47, cy: 7 },
    RecompControlSpec { id: 410, class_name: "STATIC", text: "&Character delay:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 15, y: 62, cx: 54, cy: 11 },
    RecompControlSpec { id: 411, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 70, y: 60, cx: 28, cy: 12 },
    RecompControlSpec { id: 412, class_name: "STATIC", text: "milliseconds.", style: 0x5002_0000, ex_style: 0x0000_0000, x: 102, y: 62, cx: 47, cy: 7 },
    RecompControlSpec { id: 403, class_name: "BUTTON", text: " ASCII Receiving ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 89, cx: 157, cy: 59 },
    RecompControlSpec { id: 404, class_name: "BUTTON", text: " &Append line feeds to incoming line ends", style: 0x5001_0003, ex_style: 0x0000_0000, x: 14, y: 103, cx: 141, cy: 10 },
    RecompControlSpec { id: 405, class_name: "BUTTON", text: " &Force incoming data to 7-bit ASCII", style: 0x5001_0003, ex_style: 0x0000_0000, x: 14, y: 116, cx: 123, cy: 10 },
    RecompControlSpec { id: 406, class_name: "BUTTON", text: " &Wrap lines that exceed terminal width", style: 0x5001_0003, ex_style: 0x0000_0000, x: 14, y: 129, cx: 133, cy: 10 },
];

pub static DLG_ASCII_SETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ASCII_SETUP,
    title: "ASCII Setup",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 171,
    cy: 175,
    controls: DLG_ASCII_SETUP_CONTROLS,
};

static DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 52, y: 190, cx: 50, cy: 14 },
    RecompControlSpec { id: 100, class_name: "BUTTON", text: "&Upgrade Information...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 118, y: 190, cx: 75, cy: 14 },
];

pub static DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About HyperTerminal",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x92C8_08C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 246,
    cy: 210,
    controls: DLG_ABOUT_CONTROLS,
};

static DLG_UPGRADE_INFO_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 137, y: 163, cx: 50, cy: 14 },
    RecompControlSpec { id: 100, class_name: "RichEdit", text: "", style: 0x5020_4844, ex_style: 0x0000_0000, x: 13, y: 9, cx: 297, cy: 144 },
];

pub static DLG_UPGRADE_INFO: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UPGRADE_INFO,
    title: "Upgrade Information",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_08C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 324,
    cy: 183,
    controls: DLG_UPGRADE_INFO_CONTROLS,
};

static DLG_DEFAULT_TELNET_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "&Yes", style: 0x5001_0001, ex_style: 0x0000_0000, x: 105, y: 56, cx: 49, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "&No", style: 0x5001_0000, ex_style: 0x0000_0000, x: 159, y: 56, cx: 50, cy: 14 },
    RecompControlSpec { id: 200, class_name: "BUTTON", text: "&Stop asking me this question", style: 0x5001_0003, ex_style: 0x0000_0000, x: 50, y: 38, cx: 213, cy: 10 },
    RecompControlSpec { id: 201, class_name: "STATIC", text: "Do you want Netscape Navigator and/or Microsoft Internet Explorer to use HyperTerminal as its default telnet application?  We recommend Yes.", style: 0x5002_0000, ex_style: 0x0000_0000, x: 50, y: 7, cx: 213, cy: 28 },
    RecompControlSpec { id: 202, class_name: "STATIC", text: "#32515", style: 0x5000_0003, ex_style: 0x0000_0000, x: 7, y: 7, cx: 16, cy: 16 },
];

pub static DLG_DEFAULT_TELNET: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DEFAULT_TELNET,
    title: "Default Telnet Application?",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_28C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 270,
    cy: 77,
    controls: DLG_DEFAULT_TELNET_CONTROLS,
};

static DLG_CNCT_CONFIRM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 117, class_name: "BUTTON", text: "Dial", style: 0x5001_0001, ex_style: 0x0000_0000, x: 115, y: 112, cx: 49, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 168, y: 112, cx: 50, cy: 14 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "#102", style: 0x5000_0003, ex_style: 0x0000_0000, x: 7, y: 7, cx: 18, cy: 20 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "", style: 0x5002_0080, ex_style: 0x0000_0000, x: 33, y: 13, cx: 155, cy: 8 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "Phone number:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 43, cx: 51, cy: 8 },
    RecompControlSpec { id: 105, class_name: "EDIT", text: "", style: 0x5001_0880, ex_style: 0x0000_0000, x: 60, y: 43, cx: 80, cy: 8 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&Modify...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 148, y: 40, cx: 70, cy: 14 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "Your &location:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 69, cx: 49, cy: 8 },
    RecompControlSpec { id: 108, class_name: "COMBOBOX", text: "", style: 0x5021_0102, ex_style: 0x0000_0000, x: 60, y: 67, cx: 84, cy: 59 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "&Dialing Properties...", style: 0x5001_0000, ex_style: 0x0000_0000, x: 148, y: 66, cx: 70, cy: 14 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "", style: 0x5002_0080, ex_style: 0x0000_0000, x: 60, y: 86, cx: 137, cy: 8 },
    RecompControlSpec { id: 111, class_name: "STATIC", text: "Calling card:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 86, cx: 42, cy: 8 },
    RecompControlSpec { id: 114, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 7, y: 59, cx: 211, cy: 2 },
    RecompControlSpec { id: 116, class_name: "STATIC", text: "", style: 0x5000_0010, ex_style: 0x0000_0000, x: 7, y: 103, cx: 211, cy: 2 },
];

pub static DLG_CNCT_CONFIRM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CNCT_CONFIRM,
    title: "Connect",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 12,
    cx: 225,
    cy: 134,
    controls: DLG_CNCT_CONFIRM_CONTROLS,
};

static DLG_CNCT_NEWPHONE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x5000_0003, ex_style: 0x0000_0000, x: 7, y: 7, cx: 18, cy: 20 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "", style: 0x5002_0080, ex_style: 0x0000_0000, x: 32, y: 15, cx: 155, cy: 8 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "", style: 0x5000_0000, ex_style: 0x0000_0000, x: 7, y: 135, cx: 179, cy: 2 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "Enter details for the phone number that you want to dial:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 41, cx: 184, cy: 8 },
    RecompControlSpec { id: 205, class_name: "STATIC", text: "Enter details for the host that you want to call:", style: 0x4002_0000, ex_style: 0x0000_0000, x: 7, y: 41, cx: 184, cy: 8 },
    RecompControlSpec { id: 113, class_name: "STATIC", text: "&Country/region:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 63, cx: 50, cy: 8 },
    RecompControlSpec { id: 213, class_name: "STATIC", text: "&Host address:", style: 0x4802_0000, ex_style: 0x0000_0000, x: 7, y: 61, cx: 47, cy: 8 },
    RecompControlSpec { id: 114, class_name: "COMBOBOX", text: "", style: 0x5021_0143, ex_style: 0x0000_0000, x: 60, y: 59, cx: 126, cy: 54 },
    RecompControlSpec { id: 214, class_name: "EDIT", text: "", style: 0x4881_0080, ex_style: 0x0000_0000, x: 60, y: 59, cx: 126, cy: 12 },
    RecompControlSpec { id: 106, class_name: "STATIC", text: "Ar&ea code:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 80, cx: 37, cy: 8 },
    RecompControlSpec { id: 206, class_name: "STATIC", text: "Port nu&mber:", style: 0x4802_0000, ex_style: 0x0000_0000, x: 7, y: 80, cx: 48, cy: 8 },
    RecompControlSpec { id: 107, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 60, y: 78, cx: 46, cy: 12 },
    RecompControlSpec { id: 207, class_name: "EDIT", text: "", style: 0x4881_0080, ex_style: 0x0000_0000, x: 60, y: 78, cx: 126, cy: 12 },
    RecompControlSpec { id: 108, class_name: "STATIC", text: "&Phone number:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 99, cx: 50, cy: 8 },
    RecompControlSpec { id: 109, class_name: "EDIT", text: "", style: 0x5081_0080, ex_style: 0x0000_0000, x: 60, y: 97, cx: 126, cy: 12 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "Co&nnect using:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 118, cx: 50, cy: 8 },
    RecompControlSpec { id: 111, class_name: "COMBOBOX", text: "", style: 0x5021_0103, ex_style: 0x0000_0000, x: 60, y: 116, cx: 126, cy: 72 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 83, y: 144, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 136, y: 144, cx: 50, cy: 14 },
];

pub static DLG_CNCT_NEWPHONE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CNCT_NEWPHONE,
    title: "Connect To",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 1,
    y: 12,
    cx: 193,
    cy: 165,
    controls: DLG_CNCT_NEWPHONE_CONTROLS,
};

static DLG_DIALING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "STATIC", text: "#102", style: 0x5000_0003, ex_style: 0x0000_0000, x: 7, y: 10, cx: 18, cy: 20 },
    RecompControlSpec { id: 103, class_name: "EDIT", text: "", style: 0x5000_0880, ex_style: 0x0000_0000, x: 32, y: 13, cx: 143, cy: 8 },
    RecompControlSpec { id: 104, class_name: "EDIT", text: "", style: 0x5000_0880, ex_style: 0x0000_0000, x: 32, y: 25, cx: 143, cy: 8 },
    RecompControlSpec { id: 105, class_name: "EDIT", text: "", style: 0x5000_0880, ex_style: 0x0000_0000, x: 32, y: 37, cx: 143, cy: 8 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: " Status ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 51, cx: 173, cy: 44 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "Dial Now", style: 0x5001_0000, ex_style: 0x0000_0000, x: 76, y: 103, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0001, ex_style: 0x0000_0000, x: 130, y: 103, cx: 50, cy: 14 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "Connecting", style: 0x5002_0081, ex_style: 0x0000_0000, x: 10, y: 72, cx: 166, cy: 8 },
];

pub static DLG_DIALING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DIALING,
    title: "Connect",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C0_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 187,
    cy: 124,
    controls: DLG_DIALING_CONTROLS,
};

static DLG_HYPERTERMINAL_MSG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0001, ex_style: 0x0000_0000, x: 50, y: 37, cx: 50, cy: 14 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "Please insert your modem now.  Click Cancel to quit dialing.", style: 0x5002_0000, ex_style: 0x0000_0000, x: 38, y: 6, cx: 100, cy: 25 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "#32516", style: 0x5000_0003, ex_style: 0x0000_0000, x: 9, y: 7, cx: 18, cy: 20 },
];

pub static DLG_HYPERTERMINAL_MSG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_HYPERTERMINAL_MSG,
    title: "HyperTerminal",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_00C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 151,
    cy: 57,
    controls: DLG_HYPERTERMINAL_MSG_CONTROLS,
};

static DLG_ANSI_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 67, y: 45, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 120, y: 45, cx: 50, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: " Cursor ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 5, cx: 163, cy: 33 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: " &Block", style: 0x5001_0009, ex_style: 0x0000_0000, x: 15, y: 19, cx: 38, cy: 10 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: " &Underline", style: 0x5001_0009, ex_style: 0x0000_0000, x: 58, y: 19, cx: 57, cy: 10 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: " Bli&nk", style: 0x5001_0003, ex_style: 0x0000_0000, x: 123, y: 19, cx: 40, cy: 10 },
];

pub static DLG_ANSI_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ANSI_SETTINGS,
    title: "Terminal Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 177,
    cy: 66,
    controls: DLG_ANSI_SETTINGS_CONTROLS,
};

static DLG_VT100_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 67, y: 139, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 120, y: 139, cx: 50, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: " Cursor ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 5, cx: 163, cy: 33 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: " &Block", style: 0x5003_0009, ex_style: 0x0000_0000, x: 15, y: 19, cx: 36, cy: 10 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: " &Underline", style: 0x5001_0009, ex_style: 0x0000_0000, x: 58, y: 19, cx: 57, cy: 10 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: " Bli&nk", style: 0x5001_0003, ex_style: 0x0000_0000, x: 123, y: 19, cx: 41, cy: 10 },
    RecompControlSpec { id: 118, class_name: "BUTTON", text: " Terminal Modes ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 42, cx: 163, cy: 58 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: " &Keypad application mode", style: 0x5001_0003, ex_style: 0x0000_0000, x: 16, y: 56, cx: 139, cy: 10 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: " &Cursor keypad mode", style: 0x5001_0003, ex_style: 0x0000_0000, x: 16, y: 69, cx: 139, cy: 10 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: " &132 column mode", style: 0x5001_0003, ex_style: 0x0000_0000, x: 16, y: 82, cx: 139, cy: 10 },
    RecompControlSpec { id: 109, class_name: "STATIC", text: "C&haracter set:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 106, cx: 48, cy: 8 },
    RecompControlSpec { id: 110, class_name: "COMBOBOX", text: "", style: 0x5021_0103, ex_style: 0x0000_0000, x: 7, y: 115, cx: 163, cy: 43 },
];

pub static DLG_VT100_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_VT100_SETTINGS,
    title: "Terminal Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 178,
    cy: 161,
    controls: DLG_VT100_SETTINGS_CONTROLS,
};

static DLG_VT100J_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 67, y: 139, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 120, y: 139, cx: 50, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: " Cursor ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 5, cx: 163, cy: 33 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: " &Block", style: 0x5003_0009, ex_style: 0x0000_0000, x: 15, y: 19, cx: 36, cy: 10 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: " &Underline", style: 0x5001_0009, ex_style: 0x0000_0000, x: 58, y: 19, cx: 57, cy: 10 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: " Bli&nk", style: 0x5001_0003, ex_style: 0x0000_0000, x: 123, y: 19, cx: 41, cy: 10 },
    RecompControlSpec { id: 118, class_name: "BUTTON", text: " Terminal Modes ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 42, cx: 163, cy: 58 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: " &Keypad application mode", style: 0x5001_0003, ex_style: 0x0000_0000, x: 16, y: 56, cx: 139, cy: 10 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: " &Cursor keypad mode", style: 0x5001_0003, ex_style: 0x0000_0000, x: 16, y: 69, cx: 139, cy: 10 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: " &132 column mode", style: 0x5001_0003, ex_style: 0x0000_0000, x: 16, y: 82, cx: 139, cy: 10 },
    RecompControlSpec { id: 109, class_name: "STATIC", text: "C&haracter set:", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 106, cx: 48, cy: 8 },
    RecompControlSpec { id: 110, class_name: "COMBOBOX", text: "", style: 0x5021_0103, ex_style: 0x0000_0000, x: 7, y: 115, cx: 163, cy: 43 },
];

pub static DLG_VT100J_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_VT100J_SETTINGS,
    title: "Terminal Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 178,
    cy: 161,
    controls: DLG_VT100J_SETTINGS_CONTROLS,
};

static DLG_VT52_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 67, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 120, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: " Cursor ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 5, cx: 163, cy: 33 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: " &Block", style: 0x5001_0009, ex_style: 0x0000_0000, x: 15, y: 19, cx: 37, cy: 10 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: " &Underline", style: 0x5001_0009, ex_style: 0x0000_0000, x: 58, y: 19, cx: 58, cy: 10 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: " Bli&nk", style: 0x5001_0003, ex_style: 0x0000_0000, x: 123, y: 19, cx: 39, cy: 10 },
    RecompControlSpec { id: 117, class_name: "BUTTON", text: " &Alternate keypad mode", style: 0x5001_0003, ex_style: 0x0000_0000, x: 7, y: 44, cx: 126, cy: 10 },
];

pub static DLG_VT52_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_VT52_SETTINGS,
    title: "Terminal Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 177,
    cy: 85,
    controls: DLG_VT52_SETTINGS_CONTROLS,
};

static DLG_TTY_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 67, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 120, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: " Cursor ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 5, cx: 163, cy: 33 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: " &Block", style: 0x5001_0009, ex_style: 0x0000_0000, x: 15, y: 19, cx: 36, cy: 10 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: " &Underline", style: 0x5001_0009, ex_style: 0x0000_0000, x: 58, y: 19, cx: 55, cy: 10 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: " Bli&nk", style: 0x5001_0003, ex_style: 0x0000_0000, x: 123, y: 19, cx: 40, cy: 10 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: " Use &destructive backspace", style: 0x5001_0003, ex_style: 0x0000_0000, x: 7, y: 44, cx: 157, cy: 10 },
];

pub static DLG_TTY_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TTY_SETTINGS,
    title: "Terminal Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 177,
    cy: 85,
    controls: DLG_TTY_SETTINGS_CONTROLS,
};

static DLG_MINITEL_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 67, y: 45, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 120, y: 45, cx: 50, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: " Cursor ", style: 0x5000_0007, ex_style: 0x0000_0000, x: 7, y: 5, cx: 163, cy: 33 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: " &Block", style: 0x5001_0009, ex_style: 0x0000_0000, x: 15, y: 19, cx: 38, cy: 10 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: " &Underline", style: 0x5001_0009, ex_style: 0x0000_0000, x: 58, y: 19, cx: 57, cy: 10 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: " Bli&nk", style: 0x5001_0003, ex_style: 0x0000_0000, x: 123, y: 19, cx: 40, cy: 10 },
];

pub static DLG_MINITEL_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MINITEL_SETTINGS,
    title: "Terminal Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 177,
    cy: 66,
    controls: DLG_MINITEL_SETTINGS_CONTROLS,
};

static DLG_VIEWDATA_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 67, y: 45, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x5001_0000, ex_style: 0x0000_0000, x: 120, y: 45, cx: 50, cy: 14 },
    RecompControlSpec { id: 119, class_name: "BUTTON", text: "&Hide cursor", style: 0x5001_0003, ex_style: 0x0000_0000, x: 14, y: 8, cx: 130, cy: 10 },
    RecompControlSpec { id: 122, class_name: "BUTTON", text: "&Enter key sends #", style: 0x5001_0003, ex_style: 0x0000_0000, x: 14, y: 23, cx: 130, cy: 10 },
];

pub static DLG_VIEWDATA_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_VIEWDATA_SETTINGS,
    title: "Terminal Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C8_20C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 10,
    cx: 177,
    cy: 66,
    controls: DLG_VIEWDATA_SETTINGS_CONTROLS,
};

static DLG_REGISTRATION_REMINDER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x5001_0001, ex_style: 0x0000_0000, x: 68, y: 81, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Please register your copy of HyperTerminal. Registration is easy, and allows you to receive notifications of product news and updates.", style: 0x5002_0000, ex_style: 0x0000_0000, x: 7, y: 7, cx: 173, cy: 31 },
    RecompControlSpec { id: 1349, class_name: "BUTTON", text: "&Register now", style: 0x5003_0009, ex_style: 0x0000_0000, x: 50, y: 39, cx: 57, cy: 10 },
    RecompControlSpec { id: 1350, class_name: "BUTTON", text: "Re&mind me to register later", style: 0x5000_0009, ex_style: 0x0000_0000, x: 50, y: 51, cx: 96, cy: 10 },
    RecompControlSpec { id: 1351, class_name: "BUTTON", text: "&Don't remind me again", style: 0x5000_0009, ex_style: 0x0000_0000, x: 50, y: 63, cx: 83, cy: 10 },
];

pub static DLG_REGISTRATION_REMINDER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_REGISTRATION_REMINDER,
    title: "Please Register Now",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_28C0,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 187,
    cy: 102,
    controls: DLG_REGISTRATION_REMINDER_CONTROLS,
};

pub static ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN,
    &DLG_XFER_SEND,
    &DLG_XFER_RECEIVE,
    &DLG_XFER_RCV_NAME,
    &DLG_XFER_RCV_NAME_ALT,
    &DLG_XFER_DISPLAY_SMALL,
    &DLG_NEWCONNECTION,
    &DLG_XFER_ZMDM_SND,
    &DLG_XFER_ZMDM_RCV,
    &DLG_XFER_XMDM_SND,
    &DLG_XFER_XMDM_RCV,
    &DLG_XFER_YMDM_SND,
    &DLG_XFER_YMDM_RCV,
    &DLG_XFER_KRM_SND,
    &DLG_XFER_KRM_RCV,
    &DLG_XFER_CSB_RCV,
    &DLG_XFER_HPR_SND,
    &DLG_XFER_HPR_RCV,
    &DLG_XFER_MDMX_SND,
    &DLG_CAPTURE,
    &DLG_TAB_PHONENUMBER,
    &DLG_TAB_TERMINAL,
    &DLG_PRINTABORT,
    &DLG_PAGESETUP,
    &DLG_ASCII_SETUP,
    &DLG_ABOUT,
    &DLG_UPGRADE_INFO,
    &DLG_DEFAULT_TELNET,
    &DLG_CNCT_CONFIRM,
    &DLG_CNCT_NEWPHONE,
    &DLG_DIALING,
    &DLG_HYPERTERMINAL_MSG,
    &DLG_ANSI_SETTINGS,
    &DLG_VT100_SETTINGS,
    &DLG_VT100J_SETTINGS,
    &DLG_VT52_SETTINGS,
    &DLG_TTY_SETTINGS,
    &DLG_MINITEL_SETTINGS,
    &DLG_VIEWDATA_SETTINGS,
    &DLG_REGISTRATION_REMINDER,
];

pub static MAIN_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 100, flags: 0x0000, text: "&New Connection", children: &[] },
            RecompMenuItem { id: 101, flags: 0x0000, text: "&Open...", children: &[] },
            RecompMenuItem { id: 102, flags: 0x0000, text: "&Save", children: &[] },
            RecompMenuItem { id: 103, flags: 0x0000, text: "Save &As...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 104, flags: 0x0000, text: "Page Set&up...", children: &[] },
            RecompMenuItem { id: 106, flags: 0x0000, text: "&Print...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 107, flags: 0x0000, text: "P&roperties", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 108, flags: 0x0080, text: "E&xit\tAlt+F4", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 200, flags: 0x0001, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 201, flags: 0x0001, text: "&Paste to Host\tCtrl+V", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 202, flags: 0x0080, text: "&Select All", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 300, flags: 0x0000, text: "&Tool Bar", children: &[] },
            RecompMenuItem { id: 301, flags: 0x0000, text: "&Status Bar", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 302, flags: 0x0000, text: "&Font...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 303, flags: 0x0080, text: "Sna&p", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Call",
        children: &[
            RecompMenuItem { id: 400, flags: 0x0000, text: "&Call", children: &[] },
            RecompMenuItem { id: 407, flags: 0x0000, text: "&Wait for a Call", children: &[] },
            RecompMenuItem { id: 408, flags: 0x0000, text: "&Stop Waiting", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 401, flags: 0x0080, text: "&Disconnect", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Transfer",
        children: &[
            RecompMenuItem { id: 402, flags: 0x0000, text: "&Send File...", children: &[] },
            RecompMenuItem { id: 403, flags: 0x0000, text: "&Receive File...", children: &[] },
            RecompMenuItem { id: 404, flags: 0x0000, text: "&Capture File...", children: &[] },
            RecompMenuItem { id: 406, flags: 0x0000, text: "Send &Text File...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 405, flags: 0x0080, text: "Capture to &Printer", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 501, flags: 0x0000, text: "&Help Topics", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 502, flags: 0x0080, text: "&About HyperTerminal", children: &[] },
        ],
    },
];

pub static MENU_CAPTURE: &[RecompMenuItem] = &[
    RecompMenuItem { id: 420, flags: 0x0000, text: "&Stop", children: &[] },
    RecompMenuItem { id: 421, flags: 0x0000, text: "&Pause", children: &[] },
    RecompMenuItem { id: 422, flags: 0x0080, text: "&Resume", children: &[] },
];

pub static MENU_PRINT_CAPTURE: &[RecompMenuItem] = &[
    RecompMenuItem { id: 424, flags: 0x0000, text: "&Stop", children: &[] },
    RecompMenuItem { id: 425, flags: 0x0000, text: "&Pause", children: &[] },
    RecompMenuItem { id: 426, flags: 0x0080, text: "&Resume", children: &[] },
];

pub static MENU_SESSION_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Dummy popup",
        children: &[
            RecompMenuItem { id: 800, flags: 0x0000, text: "Send File...", children: &[] },
            RecompMenuItem { id: 801, flags: 0x0000, text: "Receive File...", children: &[] },
            RecompMenuItem { id: 802, flags: 0x0000, text: "Print...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 803, flags: 0x0001, text: "Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 804, flags: 0x0001, text: "Paste to Host\tCtrl+V", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 805, flags: 0x0000, text: "Select All", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 807, flags: 0x0080, text: "Snap", children: &[] },
        ],
    },
];

pub static ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("MAINMENU", MAIN_MENU),
    ("MENUCAPTURE", MENU_CAPTURE),
    ("PRINTCAPTURE", MENU_PRINT_CAPTURE),
    ("SESSIONCONTEXTMENU", MENU_SESSION_CONTEXT),
];
// ---------------------------------------------------------------------------
// HyperTerminal domain types and connection/emulation state
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConnectionMedium {
    ComPort(u8),
    TcpIpWinsock,
    Modem,
}

impl ConnectionMedium {
    pub fn from_combo_index(index: u32) -> Self {
        match index {
            0 => Self::ComPort(1),
            1 => Self::ComPort(2),
            2 => Self::TcpIpWinsock,
            _ => Self::Modem,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::ComPort(1) => "COM1",
            Self::ComPort(2) => "COM2",
            Self::ComPort(3) => "COM3",
            Self::ComPort(4) => "COM4",
            Self::ComPort(_) => "COM1",
            Self::TcpIpWinsock => "TCP/IP (Winsock)",
            Self::Modem => "Standard Modem",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EmulationType {
    AutoDetect,
    Ansi,
    AnsiW,
    Minitel,
    Tty,
    Viewdata,
    Vt100,
    Vt100J,
    Vt52,
}

impl EmulationType {
    pub fn from_combo_index(index: u32) -> Self {
        match index {
            0 => Self::AutoDetect,
            1 => Self::Ansi,
            2 => Self::AnsiW,
            3 => Self::Minitel,
            4 => Self::Tty,
            5 => Self::Viewdata,
            6 => Self::Vt100,
            7 => Self::Vt100J,
            _ => Self::Vt52,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::AutoDetect => "Auto detect",
            Self::Ansi => "ANSI",
            Self::AnsiW => "ANSIW",
            Self::Minitel => "Minitel",
            Self::Tty => "TTY",
            Self::Viewdata => "Viewdata",
            Self::Vt100 => "VT100",
            Self::Vt100J => "VT100J",
            Self::Vt52 => "VT52",
        }
    }

    pub fn settings_dialog_id(self) -> u32 {
        match self {
            Self::AutoDetect | Self::Ansi | Self::AnsiW => IDD_ANSI_SETTINGS,
            Self::Vt100 => IDD_VT100_SETTINGS,
            Self::Vt100J => IDD_VT100J_SETTINGS,
            Self::Vt52 => IDD_VT52_SETTINGS,
            Self::Tty => IDD_TTY_SETTINGS,
            Self::Minitel => IDD_MINITEL_SETTINGS,
            Self::Viewdata => IDD_VIEWDATA_SETTINGS,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeysMode {
    TerminalKeys,
    WindowsKeys,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BackspaceMode {
    CtrlH,
    Del,
    CtrlHSpaceCtrlH,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CursorStyle {
    Block,
    Underline,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransferProtocol {
    OneKXmodem,
    Kermit,
    Xmodem,
    Ymodem,
    YmodemG,
    Zmodem,
    ZmodemCrashRecovery,
}

impl TransferProtocol {
    pub fn from_combo_index(index: u32) -> Self {
        match index {
            0 => Self::OneKXmodem,
            1 => Self::Kermit,
            2 => Self::Xmodem,
            3 => Self::Ymodem,
            4 => Self::YmodemG,
            5 => Self::Zmodem,
            _ => Self::ZmodemCrashRecovery,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::OneKXmodem => "1K Xmodem",
            Self::Kermit => "Kermit",
            Self::Xmodem => "Xmodem",
            Self::Ymodem => "Ymodem",
            Self::YmodemG => "Ymodem-G",
            Self::Zmodem => "Zmodem",
            Self::ZmodemCrashRecovery => "Zmodem with Crash Recovery",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConnectionState {
    Disconnected,
    Dialing,
    WaitingForCall,
    Connected,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CaptureState {
    Idle,
    Capturing,
    Paused,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AsciiSettings {
    pub send_line_ends_with_lf: bool,
    pub echo_locally: bool,
    pub line_delay_ms: u32,
    pub char_delay_ms: u32,
    pub append_lf_incoming: bool,
    pub force_7bit_ascii: bool,
    pub wrap_lines: bool,
}

impl Default for AsciiSettings {
    fn default() -> Self {
        Self {
            send_line_ends_with_lf: false,
            echo_locally: false,
            line_delay_ms: 0,
            char_delay_ms: 0,
            append_lf_incoming: false,
            force_7bit_ascii: false,
            wrap_lines: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalSettings {
    pub cursor_style: CursorStyle,
    pub cursor_blink: bool,
    pub keypad_app_mode: bool,
    pub cursor_keypad_mode: bool,
    pub mode_132_columns: bool,
    pub charset: String,
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            cursor_style: CursorStyle::Underline,
            cursor_blink: true,
            keypad_app_mode: false,
            cursor_keypad_mode: false,
            mode_132_columns: false,
            charset: "ASCII".to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectionProfile {
    pub name: String,
    pub icon_index: usize,
    pub medium: ConnectionMedium,
    pub country_code: String,
    pub area_code: String,
    pub phone_number: String,
    pub host_address: String,
    pub port_number: u16,
    pub use_country_and_area: bool,
    pub redial_on_busy: bool,
    pub baud_rate: u32,
    pub data_bits: u8,
    pub parity: char,
    pub stop_bits: u8,
    pub keys_mode: KeysMode,
    pub backspace_mode: BackspaceMode,
    pub emulation: EmulationType,
    pub telnet_terminal_id: String,
    pub backscroll_lines: u32,
    pub play_sound: bool,
    pub ascii: AsciiSettings,
    pub terminal: TerminalSettings,
}

impl Default for ConnectionProfile {
    fn default() -> Self {
        Self {
            name: "New Connection".to_string(),
            icon_index: 0,
            medium: ConnectionMedium::ComPort(1),
            country_code: "United States of America (1)".to_string(),
            area_code: String::new(),
            phone_number: String::new(),
            host_address: String::new(),
            port_number: 23,
            use_country_and_area: true,
            redial_on_busy: false,
            baud_rate: 9600,
            data_bits: 8,
            parity: 'N',
            stop_bits: 1,
            keys_mode: KeysMode::TerminalKeys,
            backspace_mode: BackspaceMode::CtrlH,
            emulation: EmulationType::AutoDetect,
            telnet_terminal_id: "ANSI".to_string(),
            backscroll_lines: 500,
            play_sound: false,
            ascii: AsciiSettings::default(),
            terminal: TerminalSettings::default(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HyperTrmEvent {
    DialogOpened(u32),
    DialogClosed(u32),
    Connected(String),
    Disconnected,
    WaitingForCall,
    FileTransferStarted { sending: bool, path: String, protocol: TransferProtocol },
    CaptureStarted(String),
    CaptureStopped,
    PrintStarted,
    SessionSaved(String),
    ContextMenuOpened,
}

// ---------------------------------------------------------------------------
// Live HyperTerminal Win32 state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct HyperTrmRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub properties_tab: usize,
    pub profile: ConnectionProfile,
    pub connection_state: ConnectionState,
    pub capture_state: CaptureState,
    pub capture_file: String,
    pub print_capture: CaptureState,
    pub toolbar_visible: bool,
    pub statusbar_visible: bool,
    pub snap_enabled: bool,
    pub terminal_lines: Vec<String>,
    pub clipboard_text: String,
    pub selected_all: bool,
    pub last_send_file: String,
    pub last_receive_dir: String,
    pub transfer_protocol: TransferProtocol,
    pub default_telnet_prompt_suppressed: bool,
    pub is_default_telnet: bool,
    pub context_menu_open: bool,
    pub closed: bool,
    pub events: Vec<HyperTrmEvent>,
    wizard_active: bool,
    return_to_properties: bool,
}

impl Default for HyperTrmRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl HyperTrmRecomp {
    pub fn new() -> Self {
        let main_window =
            RecompDialogTree::from_spec(&DLG_MAIN, 0x0010_0000, DialogBaseUnits::MS_SHELL_DLG_8);
        let mut app = Self {
            main_window,
            active_dialog: None,
            properties_tab: 0,
            profile: ConnectionProfile::default(),
            connection_state: ConnectionState::Disconnected,
            capture_state: CaptureState::Idle,
            capture_file: "C:\\CAPTURE.TXT".to_string(),
            print_capture: CaptureState::Idle,
            toolbar_visible: true,
            statusbar_visible: true,
            snap_enabled: false,
            terminal_lines: vec![String::new()],
            clipboard_text: String::new(),
            selected_all: false,
            last_send_file: String::new(),
            last_receive_dir: "C:\\Program Files\\Windows NT".to_string(),
            transfer_protocol: TransferProtocol::Zmodem,
            default_telnet_prompt_suppressed: false,
            is_default_telnet: false,
            context_menu_open: false,
            closed: false,
            events: Vec::new(),
            wizard_active: false,
            return_to_properties: false,
        };
        app.sync_main_window_chrome();
        app.wm_size(640, 440);
        app
    }

    pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
        ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = Self::dialog_spec(res_id) else {
            return false;
        };
        let mut tree =
            RecompDialogTree::from_spec(spec, 0x0020_0000, DialogBaseUnits::MS_SHELL_DLG_8);
        self.populate_dialog(&mut tree);
        self.active_dialog = Some(tree);
        self.events.push(HyperTrmEvent::DialogOpened(res_id));
        true
    }

    pub fn close_dialog(&mut self) {
        if let Some(dlg) = self.active_dialog.take() {
            self.events.push(HyperTrmEvent::DialogClosed(dlg.dialog_res_id));
        }
    }

    fn populate_dialog(&self, dlg: &mut RecompDialogTree) {
        match dlg.dialog_res_id {
            IDD_NEWCONNECTION => {
                dlg.set_dlg_item_text(IDC_NC_NAME_EDIT, self.profile.name.clone());
            }
            IDD_TAB_PHONENUMBER | IDD_CNCT_NEWPHONE => {
                dlg.set_dlg_item_text(IDC_CNCT_SYSTEM_NAME, self.profile.name.clone());
                dlg.set_dlg_item_text(IDC_CNCT_COUNTRY_COMBO, self.profile.country_code.clone());
                dlg.set_dlg_item_text(IDC_CNCT_AREA_EDIT, self.profile.area_code.clone());
                dlg.set_dlg_item_text(IDC_CNCT_PHONE_EDIT, self.profile.phone_number.clone());
                dlg.set_dlg_item_text(IDC_CNCT_HOST_EDIT, self.profile.host_address.clone());
                dlg.set_dlg_item_text(IDC_CNCT_PORT_EDIT, self.profile.port_number.to_string());
                dlg.set_dlg_item_text(IDC_CNCT_DEVICE_COMBO, self.profile.medium.label());
                set_checked(dlg, IDC_CNCT_USE_COUNTRY, self.profile.use_country_and_area);
                set_checked(dlg, IDC_CNCT_REDIAL_BUSY, self.profile.redial_on_busy);
                apply_connect_medium_visibility(dlg, self.profile.medium);
            }
            IDD_TAB_TERMINAL => {
                set_checked(
                    dlg,
                    IDC_TERMINAL_RB_TERMKEYS,
                    self.profile.keys_mode == KeysMode::TerminalKeys,
                );
                set_checked(
                    dlg,
                    IDC_TERMINAL_RB_WINDKEYS,
                    self.profile.keys_mode == KeysMode::WindowsKeys,
                );
                set_checked(
                    dlg,
                    IDC_TERMINAL_RB_CTRLH,
                    self.profile.backspace_mode == BackspaceMode::CtrlH,
                );
                set_checked(
                    dlg,
                    IDC_TERMINAL_RB_DEL,
                    self.profile.backspace_mode == BackspaceMode::Del,
                );
                set_checked(
                    dlg,
                    IDC_TERMINAL_RB_CTRLHSPACE,
                    self.profile.backspace_mode == BackspaceMode::CtrlHSpaceCtrlH,
                );
                dlg.set_dlg_item_text(IDC_TERMINAL_CB_EMULATION, self.profile.emulation.label());
                dlg.set_dlg_item_text(
                    IDC_TERMINAL_EF_TELNETID,
                    self.profile.telnet_terminal_id.clone(),
                );
                dlg.set_dlg_item_text(
                    IDC_TERMINAL_EF_BACKSCRL,
                    self.profile.backscroll_lines.to_string(),
                );
                set_checked(dlg, IDC_TERMINAL_CK_SOUND, self.profile.play_sound);
            }
            IDD_ASCII_SETUP => {
                set_checked(dlg, IDC_ASCII_SEND_LF, self.profile.ascii.send_line_ends_with_lf);
                set_checked(dlg, IDC_ASCII_LOCAL_ECHO, self.profile.ascii.echo_locally);
                dlg.set_dlg_item_text(
                    IDC_ASCII_LINE_DELAY,
                    self.profile.ascii.line_delay_ms.to_string(),
                );
                dlg.set_dlg_item_text(
                    IDC_ASCII_CHAR_DELAY,
                    self.profile.ascii.char_delay_ms.to_string(),
                );
                set_checked(dlg, IDC_ASCII_APPEND_LF, self.profile.ascii.append_lf_incoming);
                set_checked(dlg, IDC_ASCII_FORCE_7BIT, self.profile.ascii.force_7bit_ascii);
                set_checked(dlg, IDC_ASCII_WRAP_LINES, self.profile.ascii.wrap_lines);
            }
            IDD_ANSI_SETTINGS
            | IDD_VT100_SETTINGS
            | IDD_VT100J_SETTINGS
            | IDD_VT52_SETTINGS
            | IDD_TTY_SETTINGS
            | IDD_MINITEL_SETTINGS
            | IDD_VIEWDATA_SETTINGS => {
                set_checked(
                    dlg,
                    IDC_EMU_CURSOR_BLOCK,
                    self.profile.terminal.cursor_style == CursorStyle::Block,
                );
                set_checked(
                    dlg,
                    IDC_EMU_CURSOR_UNDERLINE,
                    self.profile.terminal.cursor_style == CursorStyle::Underline,
                );
                set_checked(dlg, IDC_EMU_CURSOR_BLINK, self.profile.terminal.cursor_blink);
                set_checked(dlg, IDC_EMU_KEYPAD_APP, self.profile.terminal.keypad_app_mode);
                set_checked(
                    dlg,
                    IDC_EMU_CURSOR_KEYPAD,
                    self.profile.terminal.cursor_keypad_mode,
                );
                set_checked(dlg, IDC_EMU_132_COLS, self.profile.terminal.mode_132_columns);
                dlg.set_dlg_item_text(IDC_EMU_CHARSET, self.profile.terminal.charset.clone());
            }
            IDD_XFER_SEND => {
                dlg.set_dlg_item_text(IDC_XFER_PATH_EDIT, self.last_send_file.clone());
                dlg.set_dlg_item_text(IDC_XFER_PROTOCOL_COMBO, self.transfer_protocol.label());
            }
            IDD_XFER_RECEIVE => {
                dlg.set_dlg_item_text(IDC_XFER_PATH_EDIT, self.last_receive_dir.clone());
                dlg.set_dlg_item_text(IDC_XFER_PROTOCOL_COMBO, self.transfer_protocol.label());
            }
            IDD_CAPTURE => {
                dlg.set_dlg_item_text(IDC_CAP_FILE_EDIT, self.capture_file.clone());
            }
            IDD_CNCT_CONFIRM => {
                dlg.set_dlg_item_text(IDC_CNCT_SYSTEM_NAME, self.profile.name.clone());
                let target = self.connection_target_label();
                dlg.set_dlg_item_text(IDC_DIAL_PHONE_EDIT, target);
            }
            IDD_DEFAULT_TELNET => {
                set_checked(dlg, IDC_TELNET_DONT_ASK, self.default_telnet_prompt_suppressed);
            }
            _ => {}
        }
    }

    pub fn connection_target_label(&self) -> String {
        match self.profile.medium {
            ConnectionMedium::TcpIpWinsock => {
                let host = if self.profile.host_address.is_empty() {
                    "localhost"
                } else {
                    self.profile.host_address.as_str()
                };
                format!("{}:{}", host, self.profile.port_number)
            }
            ConnectionMedium::ComPort(_) => format!(
                "{} {}-{}-{}-{}",
                self.profile.medium.label(),
                self.profile.baud_rate,
                self.profile.data_bits,
                self.profile.parity,
                self.profile.stop_bits
            ),
            ConnectionMedium::Modem => {
                if self.profile.area_code.is_empty() {
                    self.profile.phone_number.clone()
                } else {
                    format!("({}) {}", self.profile.area_code, self.profile.phone_number)
                }
            }
        }
    }

    pub fn status_text(&self) -> String {
        let state = match self.connection_state {
            ConnectionState::Disconnected => "Disconnected",
            ConnectionState::Dialing => "Dialing",
            ConnectionState::WaitingForCall => "Waiting for call",
            ConnectionState::Connected => "Connected",
        };
        let cap = match self.capture_state {
            CaptureState::Idle => "",
            CaptureState::Capturing => " | CAPTURE",
            CaptureState::Paused => " | CAPTURE (Paused)",
        };
        let prn = match self.print_capture {
            CaptureState::Idle => "",
            CaptureState::Capturing => " | PRINT",
            CaptureState::Paused => " | PRINT (Paused)",
        };
        format!(
            "{} | {} | {}{}{}",
            state,
            self.profile.emulation.label(),
            self.connection_target_label(),
            cap,
            prn
        )
    }

    fn sync_main_window_chrome(&mut self) {
        self.main_window.title = format!("{} - HyperTerminal", self.profile.name);
        let status = self.status_text();
        self.main_window.set_dlg_item_text(IDC_STATUS_WIN, status);
        for c in &mut self.main_window.children {
            if c.control_id == IDC_TOOLBAR_WIN {
                c.visible = self.toolbar_visible;
            } else if c.control_id == IDC_STATUS_WIN {
                c.visible = self.statusbar_visible;
            }
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) {
        let w = width.max(160);
        let h = height.max(120);
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let tb_h = if self.toolbar_visible { 28 } else { 0 };
        let sb_h = if self.statusbar_visible { 20 } else { 0 };
        let term_h = (h - tb_h - sb_h).max(20);

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_STATUS_WIN => {
                    c.visible = self.statusbar_visible;
                    c.rect = PxRect { x: 0, y: h - sb_h, w, h: sb_h };
                }
                IDC_TOOLBAR_WIN => {
                    c.visible = self.toolbar_visible;
                    c.rect = PxRect { x: 0, y: 0, w, h: tb_h };
                }
                IDC_TERMINAL_WIN => {
                    c.rect = PxRect { x: 0, y: tb_h, w, h: term_h };
                }
                _ => {}
            }
        }
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_SIZE => {
                let w = (lparam & 0xFFFF) as i16 as i32;
                let h = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.wm_size(w, h);
                true
            }
            WM_COMMAND => {
                let cmd_id = wparam & 0xFFFF;
                let notify_code = (wparam >> 16) & 0xFFFF;
                if self.active_dialog.is_some() {
                    if notify_code == CBN_SELCHANGE {
                        return self.wm_notify(cmd_id, CBN_SELCHANGE, lparam);
                    }
                    self.dialog_command(cmd_id)
                } else {
                    self.wm_command(cmd_id)
                }
            }
            WM_NOTIFY => {
                let ctrl_id = wparam;
                let code = lparam;
                self.wm_notify(ctrl_id, code, 0)
            }
            WM_CONTEXTMENU => {
                self.context_menu_open = true;
                self.events.push(HyperTrmEvent::ContextMenuOpened);
                true
            }
            WM_CHAR => {
                if let Some(ch) = char::from_u32(wparam) {
                    let s = ch.to_string();
                    self.send_terminal_input(&s);
                    true
                } else {
                    false
                }
            }
            WM_CLOSE | WM_DESTROY => {
                self.connection_state = ConnectionState::Disconnected;
                self.closed = true;
                true
            }
            _ => false,
        }
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u32> {
        for acc in ACCEL_TABLE {
            if acc.virt == virt && acc.key == key {
                let cmd = acc.cmd as u32;
                self.wm_command(cmd);
                return Some(cmd);
            }
        }
        None
    }

    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_NEW => {
                self.wizard_active = true;
                self.open_dialog(IDD_NEWCONNECTION)
            }
            IDM_OPEN => {
                self.events.push(HyperTrmEvent::SessionSaved("open".to_string()));
                true
            }
            IDM_SAVE | IDM_SAVE_AS => {
                self.events
                    .push(HyperTrmEvent::SessionSaved(format!("{}.ht", self.profile.name)));
                true
            }
            IDM_PAGESETUP => self.open_dialog(IDD_PAGESETUP),
            IDM_PRINT | IDM_CONTEXT_PRINT => {
                self.events.push(HyperTrmEvent::PrintStarted);
                self.open_dialog(IDD_PRINTABORT)
            }
            IDM_PROPERTIES => {
                self.properties_tab = 0;
                self.open_dialog(IDD_TAB_PHONENUMBER)
            }
            IDM_EXIT => {
                self.connection_state = ConnectionState::Disconnected;
                self.closed = true;
                true
            }
            IDM_COPY | IDM_CONTEXT_COPY => {
                self.clipboard_text = self.terminal_lines.join("\n");
                true
            }
            IDM_PASTE | IDM_CONTEXT_PASTE => {
                let clip = self.clipboard_text.clone();
                if !clip.is_empty() {
                    self.send_terminal_input(&clip);
                }
                true
            }
            IDM_SELECT_ALL | IDM_CONTEXT_SELECT_ALL => {
                self.selected_all = true;
                true
            }
            IDM_VIEW_TOOLBAR => {
                self.toolbar_visible = !self.toolbar_visible;
                let (w, h) = (self.main_window.client_size.w, self.main_window.client_size.h);
                self.wm_size(w, h);
                true
            }
            IDM_VIEW_STATUSBAR => {
                self.statusbar_visible = !self.statusbar_visible;
                let (w, h) = (self.main_window.client_size.w, self.main_window.client_size.h);
                self.wm_size(w, h);
                true
            }
            IDM_VIEW_FONTS => true,
            IDM_VIEW_SNAP | IDM_CONTEXT_SNAP => {
                self.snap_enabled = !self.snap_enabled;
                true
            }
            IDM_ACTIONS_DIAL => {
                if self.profile.medium == ConnectionMedium::Modem {
                    self.open_dialog(IDD_CNCT_CONFIRM)
                } else {
                    self.connect_now();
                    true
                }
            }
            IDM_ACTIONS_WAIT_FOR_CALL => {
                self.connection_state = ConnectionState::WaitingForCall;
                self.events.push(HyperTrmEvent::WaitingForCall);
                self.sync_main_window_chrome();
                true
            }
            IDM_ACTIONS_STOP_WAITING | IDM_ACTIONS_HANGUP => {
                self.connection_state = ConnectionState::Disconnected;
                self.events.push(HyperTrmEvent::Disconnected);
                self.sync_main_window_chrome();
                true
            }
            IDM_ACTIONS_SEND | IDM_CONTEXT_SEND => self.open_dialog(IDD_XFER_SEND),
            IDM_ACTIONS_RCV | IDM_CONTEXT_RECEIVE => self.open_dialog(IDD_XFER_RECEIVE),
            IDM_ACTIONS_CAP => self.open_dialog(IDD_CAPTURE),
            IDM_ACTIONS_SEND_TEXT => {
                self.events.push(HyperTrmEvent::FileTransferStarted {
                    sending: true,
                    path: self.last_send_file.clone(),
                    protocol: TransferProtocol::Zmodem,
                });
                true
            }
            IDM_ACTIONS_PRINT => {
                self.print_capture = match self.print_capture {
                    CaptureState::Idle => CaptureState::Capturing,
                    CaptureState::Capturing | CaptureState::Paused => CaptureState::Idle,
                };
                self.sync_main_window_chrome();
                true
            }
            IDM_CAPTURE_STOP => {
                self.capture_state = CaptureState::Idle;
                self.events.push(HyperTrmEvent::CaptureStopped);
                self.sync_main_window_chrome();
                true
            }
            IDM_CAPTURE_PAUSE => {
                if self.capture_state == CaptureState::Capturing {
                    self.capture_state = CaptureState::Paused;
                    self.sync_main_window_chrome();
                }
                true
            }
            IDM_CAPTURE_RESUME => {
                if self.capture_state == CaptureState::Paused {
                    self.capture_state = CaptureState::Capturing;
                    self.sync_main_window_chrome();
                }
                true
            }
            IDM_PRNECHO_STOP => {
                self.print_capture = CaptureState::Idle;
                self.sync_main_window_chrome();
                true
            }
            IDM_PRNECHO_PAUSE => {
                if self.print_capture == CaptureState::Capturing {
                    self.print_capture = CaptureState::Paused;
                    self.sync_main_window_chrome();
                }
                true
            }
            IDM_PRNECHO_RESUME => {
                if self.print_capture == CaptureState::Paused {
                    self.print_capture = CaptureState::Capturing;
                    self.sync_main_window_chrome();
                }
                true
            }
            IDM_HELPTOPICS => true,
            IDM_ABOUT => self.open_dialog(IDD_ABOUT),
            IDM_CONTEXT_MENU => {
                self.context_menu_open = true;
                self.events.push(HyperTrmEvent::ContextMenuOpened);
                true
            }
            _ => false,
        }
    }

    pub fn wm_notify(&mut self, ctrl_id: u32, code: u32, param: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match (res_id, ctrl_id, code) {
            (IDD_TAB_PHONENUMBER, _, TCN_SELCHANGE) | (IDD_TAB_TERMINAL, _, TCN_SELCHANGE) => {
                self.commit_active_dialog_fields();
                self.properties_tab = if param == 0 { 0 } else { 1 };
                let next_id = if self.properties_tab == 0 {
                    IDD_TAB_PHONENUMBER
                } else {
                    IDD_TAB_TERMINAL
                };
                self.open_dialog(next_id)
            }
            (IDD_TAB_PHONENUMBER, IDC_CNCT_DEVICE_COMBO, CBN_SELCHANGE)
            | (IDD_CNCT_NEWPHONE, IDC_CNCT_DEVICE_COMBO, CBN_SELCHANGE) => {
                let medium = ConnectionMedium::from_combo_index(param);
                self.profile.medium = medium;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_CNCT_DEVICE_COMBO, medium.label());
                    apply_connect_medium_visibility(dlg, medium);
                }
                true
            }
            (IDD_TAB_TERMINAL, IDC_TERMINAL_CB_EMULATION, CBN_SELCHANGE) => {
                let emu = EmulationType::from_combo_index(param);
                self.profile.emulation = emu;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_TERMINAL_CB_EMULATION, emu.label());
                }
                true
            }
            (IDD_XFER_SEND, IDC_XFER_PROTOCOL_COMBO, CBN_SELCHANGE)
            | (IDD_XFER_RECEIVE, IDC_XFER_PROTOCOL_COMBO, CBN_SELCHANGE) => {
                let proto = TransferProtocol::from_combo_index(param);
                self.transfer_protocol = proto;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_XFER_PROTOCOL_COMBO, proto.label());
                }
                true
            }
            (IDD_TAB_PHONENUMBER, _, PSN_APPLY) | (IDD_TAB_TERMINAL, _, PSN_APPLY) => {
                self.commit_active_dialog_fields();
                self.sync_main_window_chrome();
                true
            }
            _ => false,
        }
    }

    pub fn dialog_command(&mut self, ctrl_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match res_id {
            IDD_NEWCONNECTION => match ctrl_id {
                IDOK => {
                    if let Some(name) = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_NC_NAME_EDIT))
                        .map(|s| s.trim().to_string())
                    {
                        if !name.is_empty() {
                            self.profile.name = name;
                        }
                    }
                    self.close_dialog();
                    self.sync_main_window_chrome();
                    if self.wizard_active {
                        self.open_dialog(IDD_CNCT_NEWPHONE);
                    } else if self.return_to_properties {
                        self.return_to_properties = false;
                        self.open_dialog(IDD_TAB_PHONENUMBER);
                    }
                    true
                }
                IDCANCEL => {
                    self.wizard_active = false;
                    self.close_dialog();
                    if self.return_to_properties {
                        self.return_to_properties = false;
                        self.open_dialog(IDD_TAB_PHONENUMBER);
                    }
                    true
                }
                IDC_NC_ICON_LIST => {
                    self.profile.icon_index = (self.profile.icon_index + 1) % 16;
                    true
                }
                _ => false,
            },
            IDD_CNCT_NEWPHONE => match ctrl_id {
                IDOK => {
                    self.commit_active_dialog_fields();
                    self.wizard_active = false;
                    self.close_dialog();
                    if self.profile.medium == ConnectionMedium::Modem {
                        self.open_dialog(IDD_CNCT_CONFIRM);
                    } else {
                        self.connect_now();
                    }
                    true
                }
                IDCANCEL => {
                    self.wizard_active = false;
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_TAB_PHONENUMBER => match ctrl_id {
                IDC_CNCT_CHANGE_ICON => {
                    self.commit_active_dialog_fields();
                    self.return_to_properties = true;
                    self.open_dialog(IDD_NEWCONNECTION)
                }
                IDC_CNCT_USE_COUNTRY => {
                    toggle_checked(self.active_dialog.as_mut(), IDC_CNCT_USE_COUNTRY);
                    true
                }
                IDC_CNCT_REDIAL_BUSY => {
                    toggle_checked(self.active_dialog.as_mut(), IDC_CNCT_REDIAL_BUSY);
                    true
                }
                IDC_CNCT_CONFIGURE => true,
                IDOK => {
                    self.commit_active_dialog_fields();
                    self.close_dialog();
                    self.sync_main_window_chrome();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_TAB_TERMINAL => match ctrl_id {
                IDC_TERMINAL_RB_TERMKEYS | IDC_TERMINAL_RB_WINDKEYS => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_TERMINAL_RB_TERMKEYS, ctrl_id == IDC_TERMINAL_RB_TERMKEYS);
                        set_checked(dlg, IDC_TERMINAL_RB_WINDKEYS, ctrl_id == IDC_TERMINAL_RB_WINDKEYS);
                    }
                    true
                }
                IDC_TERMINAL_RB_CTRLH | IDC_TERMINAL_RB_DEL | IDC_TERMINAL_RB_CTRLHSPACE => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_TERMINAL_RB_CTRLH, ctrl_id == IDC_TERMINAL_RB_CTRLH);
                        set_checked(dlg, IDC_TERMINAL_RB_DEL, ctrl_id == IDC_TERMINAL_RB_DEL);
                        set_checked(
                            dlg,
                            IDC_TERMINAL_RB_CTRLHSPACE,
                            ctrl_id == IDC_TERMINAL_RB_CTRLHSPACE,
                        );
                    }
                    true
                }
                IDC_TERMINAL_CK_SOUND => {
                    toggle_checked(self.active_dialog.as_mut(), IDC_TERMINAL_CK_SOUND);
                    true
                }
                IDC_TERMINAL_PB_ASCII => {
                    self.commit_active_dialog_fields();
                    self.return_to_properties = true;
                    self.open_dialog(IDD_ASCII_SETUP)
                }
                IDC_TERMINAL_PB_TERMINAL => {
                    self.commit_active_dialog_fields();
                    self.return_to_properties = true;
                    let emu_dlg = self.profile.emulation.settings_dialog_id();
                    self.open_dialog(emu_dlg)
                }
                IDC_TERMINAL_PB_TRANSLATE => true,
                IDOK => {
                    self.commit_active_dialog_fields();
                    self.close_dialog();
                    self.sync_main_window_chrome();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ASCII_SETUP => match ctrl_id {
                IDC_ASCII_SEND_LF
                | IDC_ASCII_LOCAL_ECHO
                | IDC_ASCII_APPEND_LF
                | IDC_ASCII_FORCE_7BIT
                | IDC_ASCII_WRAP_LINES => {
                    toggle_checked(self.active_dialog.as_mut(), ctrl_id);
                    true
                }
                IDOK => {
                    self.commit_active_dialog_fields();
                    self.close_dialog();
                    if self.return_to_properties {
                        self.return_to_properties = false;
                        self.open_dialog(IDD_TAB_TERMINAL);
                    }
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    if self.return_to_properties {
                        self.return_to_properties = false;
                        self.open_dialog(IDD_TAB_TERMINAL);
                    }
                    true
                }
                _ => false,
            },
            IDD_ANSI_SETTINGS
            | IDD_VT100_SETTINGS
            | IDD_VT100J_SETTINGS
            | IDD_VT52_SETTINGS
            | IDD_TTY_SETTINGS
            | IDD_MINITEL_SETTINGS
            | IDD_VIEWDATA_SETTINGS => match ctrl_id {
                IDC_EMU_CURSOR_BLOCK | IDC_EMU_CURSOR_UNDERLINE => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_EMU_CURSOR_BLOCK, ctrl_id == IDC_EMU_CURSOR_BLOCK);
                        set_checked(
                            dlg,
                            IDC_EMU_CURSOR_UNDERLINE,
                            ctrl_id == IDC_EMU_CURSOR_UNDERLINE,
                        );
                    }
                    true
                }
                IDC_EMU_CURSOR_BLINK
                | IDC_EMU_KEYPAD_APP
                | IDC_EMU_CURSOR_KEYPAD
                | IDC_EMU_132_COLS => {
                    toggle_checked(self.active_dialog.as_mut(), ctrl_id);
                    true
                }
                IDOK => {
                    self.commit_active_dialog_fields();
                    self.close_dialog();
                    if self.return_to_properties {
                        self.return_to_properties = false;
                        self.open_dialog(IDD_TAB_TERMINAL);
                    }
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    if self.return_to_properties {
                        self.return_to_properties = false;
                        self.open_dialog(IDD_TAB_TERMINAL);
                    }
                    true
                }
                _ => false,
            },
            IDD_CNCT_CONFIRM => match ctrl_id {
                IDC_DIAL_NOW | IDOK => {
                    self.close_dialog();
                    self.connect_now();
                    true
                }
                IDC_DIAL_MODIFY => self.open_dialog(IDD_TAB_PHONENUMBER),
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_XFER_SEND => match ctrl_id {
                IDC_XFER_SEND_GO => {
                    if let Some(path) = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_XFER_PATH_EDIT))
                        .map(|s| s.to_string())
                    {
                        self.last_send_file = path.clone();
                        self.events.push(HyperTrmEvent::FileTransferStarted {
                            sending: true,
                            path,
                            protocol: self.transfer_protocol,
                        });
                    }
                    self.close_dialog();
                    true
                }
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_XFER_RECEIVE => match ctrl_id {
                IDC_XFER_RCV_RECEIVE => {
                    if let Some(dir) = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_XFER_PATH_EDIT))
                        .map(|s| s.to_string())
                    {
                        self.last_receive_dir = dir.clone();
                        self.events.push(HyperTrmEvent::FileTransferStarted {
                            sending: false,
                            path: dir,
                            protocol: self.transfer_protocol,
                        });
                    }
                    self.close_dialog();
                    true
                }
                IDC_XFER_RCV_CLOSE | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_CAPTURE => match ctrl_id {
                IDC_CAP_START => {
                    if let Some(path) = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_CAP_FILE_EDIT))
                        .map(|s| s.to_string())
                    {
                        if !path.is_empty() {
                            self.capture_file = path;
                        }
                    }
                    self.capture_state = CaptureState::Capturing;
                    self.events
                        .push(HyperTrmEvent::CaptureStarted(self.capture_file.clone()));
                    self.close_dialog();
                    self.sync_main_window_chrome();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ABOUT => match ctrl_id {
                IDC_ABOUT_UPGRADE => self.open_dialog(IDD_UPGRADE_INFO),
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_DEFAULT_TELNET => match ctrl_id {
                IDC_TELNET_DONT_ASK => {
                    toggle_checked(self.active_dialog.as_mut(), IDC_TELNET_DONT_ASK);
                    true
                }
                IDOK => {
                    self.is_default_telnet = true;
                    self.default_telnet_prompt_suppressed =
                        is_checked(self.active_dialog.as_ref(), IDC_TELNET_DONT_ASK);
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.is_default_telnet = false;
                    self.default_telnet_prompt_suppressed =
                        is_checked(self.active_dialog.as_ref(), IDC_TELNET_DONT_ASK);
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            _ => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
        }
    }

    fn commit_active_dialog_fields(&mut self) {
        let Some(dlg) = self.active_dialog.as_ref() else {
            return;
        };
        match dlg.dialog_res_id {
            IDD_TAB_PHONENUMBER | IDD_CNCT_NEWPHONE => {
                if let Some(s) = dlg.get_dlg_item_text(IDC_CNCT_AREA_EDIT) {
                    self.profile.area_code = s.to_string();
                }
                if let Some(s) = dlg.get_dlg_item_text(IDC_CNCT_PHONE_EDIT) {
                    self.profile.phone_number = s.to_string();
                }
                if let Some(s) = dlg.get_dlg_item_text(IDC_CNCT_HOST_EDIT) {
                    self.profile.host_address = s.to_string();
                }
                if let Some(s) = dlg.get_dlg_item_text(IDC_CNCT_PORT_EDIT) {
                    if let Ok(port) = s.trim().parse::<u16>() {
                        self.profile.port_number = port;
                    }
                }
                if dlg.dialog_res_id == IDD_TAB_PHONENUMBER {
                    self.profile.use_country_and_area = is_checked(Some(dlg), IDC_CNCT_USE_COUNTRY);
                    self.profile.redial_on_busy = is_checked(Some(dlg), IDC_CNCT_REDIAL_BUSY);
                }
            }
            IDD_TAB_TERMINAL => {
                self.profile.keys_mode = if is_checked(Some(dlg), IDC_TERMINAL_RB_WINDKEYS) {
                    KeysMode::WindowsKeys
                } else {
                    KeysMode::TerminalKeys
                };
                self.profile.backspace_mode = if is_checked(Some(dlg), IDC_TERMINAL_RB_DEL) {
                    BackspaceMode::Del
                } else if is_checked(Some(dlg), IDC_TERMINAL_RB_CTRLHSPACE) {
                    BackspaceMode::CtrlHSpaceCtrlH
                } else {
                    BackspaceMode::CtrlH
                };
                if let Some(s) = dlg.get_dlg_item_text(IDC_TERMINAL_EF_TELNETID) {
                    if !s.trim().is_empty() {
                        self.profile.telnet_terminal_id = s.trim().to_string();
                    }
                }
                if let Some(s) = dlg.get_dlg_item_text(IDC_TERMINAL_EF_BACKSCRL) {
                    if let Ok(lines) = s.trim().parse::<u32>() {
                        self.profile.backscroll_lines = lines.min(500);
                    }
                }
                self.profile.play_sound = is_checked(Some(dlg), IDC_TERMINAL_CK_SOUND);
            }
            IDD_ASCII_SETUP => {
                self.profile.ascii.send_line_ends_with_lf = is_checked(Some(dlg), IDC_ASCII_SEND_LF);
                self.profile.ascii.echo_locally = is_checked(Some(dlg), IDC_ASCII_LOCAL_ECHO);
                if let Some(s) = dlg.get_dlg_item_text(IDC_ASCII_LINE_DELAY) {
                    if let Ok(ms) = s.trim().parse::<u32>() {
                        self.profile.ascii.line_delay_ms = ms;
                    }
                }
                if let Some(s) = dlg.get_dlg_item_text(IDC_ASCII_CHAR_DELAY) {
                    if let Ok(ms) = s.trim().parse::<u32>() {
                        self.profile.ascii.char_delay_ms = ms;
                    }
                }
                self.profile.ascii.append_lf_incoming = is_checked(Some(dlg), IDC_ASCII_APPEND_LF);
                self.profile.ascii.force_7bit_ascii = is_checked(Some(dlg), IDC_ASCII_FORCE_7BIT);
                self.profile.ascii.wrap_lines = is_checked(Some(dlg), IDC_ASCII_WRAP_LINES);
            }
            IDD_ANSI_SETTINGS
            | IDD_VT100_SETTINGS
            | IDD_VT100J_SETTINGS
            | IDD_VT52_SETTINGS
            | IDD_TTY_SETTINGS
            | IDD_MINITEL_SETTINGS
            | IDD_VIEWDATA_SETTINGS => {
                self.profile.terminal.cursor_style = if is_checked(Some(dlg), IDC_EMU_CURSOR_BLOCK) {
                    CursorStyle::Block
                } else {
                    CursorStyle::Underline
                };
                self.profile.terminal.cursor_blink = is_checked(Some(dlg), IDC_EMU_CURSOR_BLINK);
                if dlg.children.iter().any(|c| c.control_id == IDC_EMU_KEYPAD_APP) {
                    self.profile.terminal.keypad_app_mode =
                        is_checked(Some(dlg), IDC_EMU_KEYPAD_APP);
                    self.profile.terminal.cursor_keypad_mode =
                        is_checked(Some(dlg), IDC_EMU_CURSOR_KEYPAD);
                    self.profile.terminal.mode_132_columns =
                        is_checked(Some(dlg), IDC_EMU_132_COLS);
                }
            }
            _ => {}
        }
    }

    fn connect_now(&mut self) {
        self.connection_state = ConnectionState::Connected;
        let target = self.connection_target_label();
        self.events.push(HyperTrmEvent::Connected(target));
        self.sync_main_window_chrome();
    }

    pub fn send_terminal_input(&mut self, text: &str) {
        if self.profile.ascii.echo_locally {
            self.append_terminal_text(text);
        }
    }

    pub fn receive_remote_data(&mut self, text: &str) {
        if self.profile.ascii.force_7bit_ascii {
            let masked: String = text.chars().map(|c| ((c as u32) & 0x7F) as u8 as char).collect();
            self.append_terminal_text(&masked);
        } else {
            self.append_terminal_text(text);
        }
    }

    fn append_terminal_text(&mut self, text: &str) {
        for ch in text.chars() {
            if ch == '\n' || (ch == '\r' && self.profile.ascii.append_lf_incoming) {
                self.terminal_lines.push(String::new());
            } else if ch != '\r' {
                if self.terminal_lines.is_empty() {
                    self.terminal_lines.push(String::new());
                }
                if let Some(last) = self.terminal_lines.last_mut() {
                    last.push(ch);
                }
            }
        }
        let max_lines = (self.profile.backscroll_lines as usize).max(24) + 24;
        if self.terminal_lines.len() > max_lines {
            let excess = self.terminal_lines.len() - max_lines;
            self.terminal_lines.drain(0..excess);
        }
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&[0xD4, 0xD0, 0xC8, 0xFF]);
        }

        // Toolbar strip
        let mut top_y = 0i32;
        if self.toolbar_visible {
            fill_rgba(&mut buf, w, h, PxRect { x: 0, y: 0, w: width as i32, h: 28 }, [0xD4, 0xD0, 0xC8, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                8,
                8,
                "New  Open  Call  Disconnect  Send  Receive  Properties",
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                width as i32 - 8,
            );
            top_y = 28;
        }

        // Status bar strip
        let sb_h = if self.statusbar_visible { 20 } else { 0 };
        let term_h = (height as i32 - top_y - sb_h).max(16);

        // Terminal viewport (white background, black fixed-style text like Win2K HyperTerminal)
        fill_rgba(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: top_y, w: width as i32, h: term_h },
            [0xFF, 0xFF, 0xFF, 0xFF],
        );
        let mut line_y = top_y + 6;
        for line in &self.terminal_lines {
            if line_y + 14 > top_y + term_h {
                break;
            }
            if !line.is_empty() {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    8,
                    line_y,
                    line,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(12.0),
                    width as i32 - 8,
                );
            }
            line_y += 14;
        }
        // Cursor bar/block at current line
        let cursor_h = match self.profile.terminal.cursor_style {
            CursorStyle::Block => 12,
            CursorStyle::Underline => 2,
        };
        let cursor_y = (line_y - 14 + (12 - cursor_h)).max(top_y + 2);
        fill_rgba(
            &mut buf,
            w,
            h,
            PxRect { x: 8, y: cursor_y, w: 7, h: cursor_h },
            [0x00, 0x00, 0x00, 0xFF],
        );

        if self.statusbar_visible {
            let sb_y = height as i32 - sb_h;
            fill_rgba(
                &mut buf,
                w,
                h,
                PxRect { x: 0, y: sb_y, w: width as i32, h: sb_h },
                [0xD4, 0xD0, 0xC8, 0xFF],
            );
            draw_text_rgba32(
                &mut buf,
                w,
                6,
                sb_y + 4,
                &self.status_text(),
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                width as i32 - 6,
            );
        }

        buf
    }
}

fn set_checked(dlg: &mut RecompDialogTree, ctrl_id: u32, checked: bool) {
    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == ctrl_id) {
        c.checked = checked;
    }
}

fn toggle_checked(dlg: Option<&mut RecompDialogTree>, ctrl_id: u32) {
    if let Some(d) = dlg {
        if let Some(c) = d.children.iter_mut().find(|c| c.control_id == ctrl_id) {
            c.checked = !c.checked;
        }
    }
}

fn is_checked(dlg: Option<&RecompDialogTree>, ctrl_id: u32) -> bool {
    dlg.and_then(|d| d.children.iter().find(|c| c.control_id == ctrl_id))
        .map(|c| c.checked)
        .unwrap_or(false)
}

fn apply_connect_medium_visibility(dlg: &mut RecompDialogTree, medium: ConnectionMedium) {
    let is_tcp = medium == ConnectionMedium::TcpIpWinsock;
    let is_modem = medium == ConnectionMedium::Modem;
    for c in &mut dlg.children {
        match c.control_id {
            IDC_CNCT_HOST_LABEL | IDC_CNCT_HOST_EDIT | IDC_CNCT_PORT_LABEL | IDC_CNCT_PORT_EDIT => {
                c.visible = is_tcp;
                c.enabled = is_tcp;
            }
            IDC_CNCT_COUNTRY_LABEL
            | IDC_CNCT_COUNTRY_COMBO
            | IDC_CNCT_AREA_LABEL
            | IDC_CNCT_AREA_EDIT
            | IDC_CNCT_PHONE_LABEL
            | IDC_CNCT_PHONE_EDIT => {
                c.visible = !is_tcp;
                c.enabled = is_modem;
            }
            _ => {}
        }
    }
}

fn fill_rgba(buf: &mut [u8], w: usize, h: usize, rect: PxRect, color: [u8; 4]) {
    let x0 = rect.x.max(0) as usize;
    let y0 = rect.y.max(0) as usize;
    let x1 = (rect.x + rect.w).min(w as i32).max(0) as usize;
    let y1 = (rect.y + rect.h).min(h as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            let off = (row + x) * 4;
            if off + 4 <= buf.len() {
                buf[off..off + 4].copy_from_slice(&color);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn count_menu_items(items: &[RecompMenuItem]) -> usize {
        items
            .iter()
            .map(|it| 1 + count_menu_items(it.children))
            .sum()
    }

    #[test]
    fn pe_metadata_and_resource_counts() {
        assert_eq!(PE_FILE_NAME, "hypertrm.exe");
        assert_eq!(PE_BYTES, 6_416);
        assert_eq!(DLL_PE_FILE_NAME, "hypertrm.dll");
        assert_eq!(DLL_PE_BYTES, 574_224);

        // 1 main session window + 39 authentic hypertrm.dll RT_DIALOG templates = 40
        assert_eq!(ALL_DIALOGS.len(), 40);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 572);

        // Every dialog resource ID is unique
        let ids: HashSet<u32> = ALL_DIALOGS.iter().map(|d| d.res_id).collect();
        assert_eq!(ids.len(), ALL_DIALOGS.len());

        // 4 authentic RT_MENU resources
        assert_eq!(ALL_MENUS.len(), 4);
        assert_eq!(MAIN_MENU.len(), 6);
        assert!(count_menu_items(MAIN_MENU) >= 38);
        assert_eq!(MENU_CAPTURE.len(), 3);
        assert_eq!(MENU_PRINT_CAPTURE.len(), 3);
        assert_eq!(MENU_SESSION_CONTEXT.len(), 1);
        assert_eq!(PE_ACCEL_TABLE.len(), 1);
        assert_eq!(PE_ACCEL_TABLE[0].cmd, IDM_CONTEXT_MENU as u16);
    }

    #[test]
    fn main_window_hwnd_order_and_wm_size() {
        let mut app = HyperTrmRecomp::new();
        let child_ids: Vec<u32> = app.main_window.children.iter().map(|c| c.control_id).collect();
        assert_eq!(
            child_ids,
            vec![IDC_STATUS_WIN, IDC_TOOLBAR_WIN, IDC_TERMINAL_WIN]
        );
        let hwnds: Vec<u32> = app.main_window.children.iter().map(|c| c.hwnd).collect();
        assert_eq!(hwnds, vec![0x0010_0001, 0x0010_0002, 0x0010_0003]);

        // WM_SIZE 800x600
        let lparam = (600u32 << 16) | 800u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 800);
        assert_eq!(app.main_window.client_size.h, 600);
        assert_eq!(app.main_window.children[0].rect.y, 580); // status bar at bottom
        assert_eq!(app.main_window.children[1].rect.h, 28); // toolbar at top
        assert_eq!(app.main_window.children[2].rect.y, 28); // terminal below toolbar
        assert_eq!(app.main_window.children[2].rect.h, 552);

        // Toggle toolbar off -> terminal grows to y=0
        assert!(app.wm_command(IDM_VIEW_TOOLBAR));
        assert!(!app.toolbar_visible);
        assert_eq!(app.main_window.children[2].rect.y, 0);
        assert_eq!(app.main_window.children[2].rect.h, 580);
    }

    #[test]
    fn connection_description_and_new_connection_wizard() {
        let mut app = HyperTrmRecomp::new();
        assert!(app.wm_command(IDM_NEW));
        let dlg = app.active_dialog.as_ref().expect("Connection Description");
        assert_eq!(dlg.dialog_res_id, IDD_NEWCONNECTION);
        assert_eq!(dlg.title, "Connection Description");
        assert_eq!(dlg.children.len(), 10);

        // Enter connection name and pick icon
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_NC_NAME_EDIT, "Lab Router");
        assert!(app.dialog_command(IDC_NC_ICON_LIST));
        assert_eq!(app.profile.icon_index, 1);
        assert!(app.dialog_command(IDOK));

        // Wizard advances to Connect To (IDD_CNCT_NEWPHONE = 2900)
        let cnct = app.active_dialog.as_ref().expect("Connect To wizard");
        assert_eq!(cnct.dialog_res_id, IDD_CNCT_NEWPHONE);
        assert_eq!(app.profile.name, "Lab Router");

        // Switch Connect using -> TCP/IP (Winsock) (index 2)
        assert!(app.wm_notify(IDC_CNCT_DEVICE_COMBO, CBN_SELCHANGE, 2));
        let host_ctrl = app
            .active_dialog
            .as_ref()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDC_CNCT_HOST_EDIT)
            .unwrap();
        assert!(host_ctrl.visible && host_ctrl.enabled);

        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_CNCT_HOST_EDIT, "10.0.0.1");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_CNCT_PORT_EDIT, "2323");
        assert!(app.dialog_command(IDOK));

        assert!(app.active_dialog.is_none());
        assert_eq!(app.connection_state, ConnectionState::Connected);
        assert_eq!(app.profile.medium, ConnectionMedium::TcpIpWinsock);
        assert_eq!(app.profile.host_address, "10.0.0.1");
        assert_eq!(app.profile.port_number, 2323);
        assert!(app.status_text().contains("10.0.0.1:2323"));
    }

    #[test]
    fn properties_dialog_connect_to_settings_ascii_and_vt100() {
        let mut app = HyperTrmRecomp::new();
        assert!(app.wm_command(IDM_PROPERTIES));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_TAB_PHONENUMBER)
        );
        assert_eq!(app.active_dialog.as_ref().unwrap().children.len(), 20);

        // Switch to Settings tab (IDD_TAB_TERMINAL = 2500)
        assert!(app.wm_notify(0, TCN_SELCHANGE, 1));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_TAB_TERMINAL)
        );
        assert_eq!(app.active_dialog.as_ref().unwrap().children.len(), 17);

        // Configure Settings tab controls
        assert!(app.dialog_command(IDC_TERMINAL_RB_WINDKEYS));
        assert!(app.dialog_command(IDC_TERMINAL_RB_DEL));
        assert!(app.dialog_command(IDC_TERMINAL_CK_SOUND));
        assert!(app.wm_notify(IDC_TERMINAL_CB_EMULATION, CBN_SELCHANGE, 6)); // VT100
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_TERMINAL_EF_TELNETID, "vt100");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_TERMINAL_EF_BACKSCRL, "250");

        // Open ASCII Setup sub-dialog (2700)
        assert!(app.dialog_command(IDC_TERMINAL_PB_ASCII));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_ASCII_SETUP)
        );
        assert!(app.dialog_command(IDC_ASCII_LOCAL_ECHO));
        assert!(app.dialog_command(IDC_ASCII_APPEND_LF));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_ASCII_LINE_DELAY, "15");
        assert!(app.dialog_command(IDOK));
        // Returns to Settings tab
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_TAB_TERMINAL)
        );

        // Open VT100 Terminal Settings sub-dialog (3600)
        assert!(app.dialog_command(IDC_TERMINAL_PB_TERMINAL));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_VT100_SETTINGS)
        );
        assert!(app.dialog_command(IDC_EMU_CURSOR_BLOCK));
        assert!(app.dialog_command(IDC_EMU_132_COLS));
        assert!(app.dialog_command(IDOK));

        // Commit Properties
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        assert_eq!(app.profile.keys_mode, KeysMode::WindowsKeys);
        assert_eq!(app.profile.backspace_mode, BackspaceMode::Del);
        assert_eq!(app.profile.emulation, EmulationType::Vt100);
        assert_eq!(app.profile.telnet_terminal_id, "vt100");
        assert_eq!(app.profile.backscroll_lines, 250);
        assert!(app.profile.play_sound);
        assert!(app.profile.ascii.echo_locally);
        assert!(app.profile.ascii.append_lf_incoming);
        assert_eq!(app.profile.ascii.line_delay_ms, 15);
        assert_eq!(app.profile.terminal.cursor_style, CursorStyle::Block);
        assert!(app.profile.terminal.mode_132_columns);
    }

    #[test]
    fn call_wait_capture_transfer_and_terminal_io() {
        let mut app = HyperTrmRecomp::new();
        app.profile.ascii.echo_locally = true;

        assert!(app.wm_command(IDM_ACTIONS_WAIT_FOR_CALL));
        assert_eq!(app.connection_state, ConnectionState::WaitingForCall);
        assert!(app.wm_command(IDM_ACTIONS_STOP_WAITING));
        assert_eq!(app.connection_state, ConnectionState::Disconnected);

        assert!(app.wm_command(IDM_ACTIONS_DIAL));
        assert_eq!(app.connection_state, ConnectionState::Connected);

        assert!(app.dispatch_message(WM_CHAR, b'A' as u32, 0));
        assert!(app.dispatch_message(WM_CHAR, b'T' as u32, 0));
        app.receive_remote_data("\nOK\n");
        assert!(app.wm_command(IDM_COPY));
        assert!(app.clipboard_text.contains("AT"));
        assert!(app.clipboard_text.contains("OK"));

        // Capture Text dialog and Pause/Resume/Stop
        assert!(app.wm_command(IDM_ACTIONS_CAP));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_CAP_FILE_EDIT, "C:\\SESSION.LOG");
        assert!(app.dialog_command(IDC_CAP_START));
        assert_eq!(app.capture_state, CaptureState::Capturing);
        assert!(app.wm_command(IDM_CAPTURE_PAUSE));
        assert_eq!(app.capture_state, CaptureState::Paused);
        assert!(app.wm_command(IDM_CAPTURE_RESUME));
        assert_eq!(app.capture_state, CaptureState::Capturing);
        assert!(app.wm_command(IDM_CAPTURE_STOP));
        assert_eq!(app.capture_state, CaptureState::Idle);

        // Send File dialog with Zmodem
        assert!(app.wm_command(IDM_ACTIONS_SEND));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_XFER_PATH_EDIT, "C:\\BOOT.BIN");
        assert!(app.wm_notify(IDC_XFER_PROTOCOL_COMBO, CBN_SELCHANGE, 1)); // Kermit
        assert!(app.dialog_command(IDC_XFER_SEND_GO));
        assert_eq!(app.transfer_protocol, TransferProtocol::Kermit);
        assert_eq!(app.last_send_file, "C:\\BOOT.BIN");
    }

    #[test]
    fn accelerators_about_default_telnet_and_render_rgba32() {
        let mut app = HyperTrmRecomp::new();
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FSHIFT, VK_F10),
            Some(IDM_CONTEXT_MENU)
        );
        assert!(app.context_menu_open);

        assert!(app.wm_command(IDM_ABOUT));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_ABOUT)
        );
        assert!(app.dialog_command(IDOK));

        assert!(app.open_dialog(IDD_DEFAULT_TELNET));
        assert!(app.dialog_command(IDC_TELNET_DONT_ASK));
        assert!(app.dialog_command(IDOK));
        assert!(app.is_default_telnet);
        assert!(app.default_telnet_prompt_suppressed);

        // Render main window
        app.receive_remote_data("Welcome to HyperTerminal\n");
        let main_rgba = app.render_rgba32(640, 440);
        assert_eq!(main_rgba.len(), 640 * 440 * 4);
        assert!(main_rgba
            .chunks_exact(4)
            .any(|px| px != [0xFF, 0xFF, 0xFF, 0xFF]));

        // Render modal Connection Description dialog
        assert!(app.wm_command(IDM_NEW));
        let dlg_rgba = app.render_rgba32(400, 300);
        assert_eq!(dlg_rgba.len(), 400 * 300 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));

        // Alt+F4 closes
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FALT, VK_F4),
            Some(IDM_EXIT)
        );
        assert!(app.closed);
    }
}
