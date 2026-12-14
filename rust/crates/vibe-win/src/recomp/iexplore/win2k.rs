//! Reassembled Windows 2000 Internet Explorer 5/6 (`iexplore.exe` / `shdocvw.dll` / `browseui.dll`).
//!
//! `iexplore.exe` (91,136 bytes, x86, PE version 6.0.2800.1106, image base `0x00400000`,
//! entry RVA `0x1EE6`) is the thin WinMain stub importing `SHDOCVW.dll!IEWinMain` (ordinal 101),
//! while the browser frame (`IEFrame`), menus (`browselc.dll` res 263), context menu
//! (`shdoclc.dll` res 24641), accelerator table (`browselc.dll` res 256), dialogs
//! (`browselc.dll` Open URL 4112, `inetcpl.cpl` Internet Options General 140,
//! `shdoclc.dll` Find on Page 2500, `shdoclc.dll` About 300), and `CTravelLog` navigation
//! history live in `shdocvw.dll` and `browseui.dll`.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "iexplore.exe";
pub const PE_IMAGE_BYTES: usize = 91_136;
pub const PE_ENTRY_RVA: u32 = 0x1EE6;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;
pub const PE_FILE_VERSION: &str = "6.0.2800.1106";

// Authentic IE 5/6 WM_COMMAND identifiers (browselc.dll Menu 263, shdoclc.dll Menu 24641, Accel 256).
// File menu (FCIDM_MENU_FILE)
pub const IDM_FILE_NEW_WINDOW: u32 = 0x0113;
pub const IDM_FILE_NEW_MESSAGE: u32 = 0x0114;
pub const IDM_FILE_NEW_POST: u32 = 0x0115;
pub const IDM_FILE_NEW_CONTACT: u32 = 0x0116;
pub const IDM_FILE_NEW_CALL: u32 = 0x0117;
pub const IDM_FILE_OPEN: u32 = 0x0100;
pub const IDM_FILE_EDIT: u32 = 0x0101;
pub const IDM_FILE_SAVE: u32 = 0x0102;
pub const IDM_FILE_SAVE_AS: u32 = 0x0103;
pub const IDM_FILE_PAGE_SETUP: u32 = 0x0104;
pub const IDM_FILE_PRINT: u32 = 0x0105;
pub const IDM_FILE_PRINT_PREVIEW: u32 = 0x0106;
pub const IDM_FILE_SEND_PAGE: u32 = 0x0107;
pub const IDM_FILE_SEND_LINK: u32 = 0x0108;
pub const IDM_FILE_SEND_SHORTCUT: u32 = 0x0109;
pub const IDM_FILE_IMPORT_EXPORT: u32 = 0x010A;
pub const IDM_FILE_PROPERTIES: u32 = 0x010B;
pub const IDM_FILE_WORK_OFFLINE: u32 = 0x010C;
pub const IDM_FILE_CLOSE: u32 = 0x010D;

// Edit menu (FCIDM_MENU_EDIT)
pub const IDM_EDIT_CUT: u32 = 0x0120;
pub const IDM_EDIT_COPY: u32 = 0x0121;
pub const IDM_EDIT_PASTE: u32 = 0x0122;
pub const IDM_EDIT_SELECT_ALL: u32 = 0x0123;
pub const IDM_EDIT_FIND: u32 = 0x0124;

// View menu (FCIDM_MENU_VIEW)
pub const IDM_VIEW_TOOLBAR_STANDARD: u32 = 0x0130;
pub const IDM_VIEW_TOOLBAR_ADDRESS: u32 = 0x0131;
pub const IDM_VIEW_TOOLBAR_LINKS: u32 = 0x0132;
pub const IDM_VIEW_TOOLBAR_LOCK: u32 = 0x0133;
pub const IDM_VIEW_TOOLBAR_CUSTOMIZE: u32 = 0x0134;
pub const IDM_VIEW_STATUS_BAR: u32 = 0x0135;
pub const IDM_VIEW_EXPLORER_SEARCH: u32 = 0x0136;
pub const IDM_VIEW_EXPLORER_FAVORITES: u32 = 0x0137;
pub const IDM_VIEW_EXPLORER_HISTORY: u32 = 0x0138;
pub const IDM_VIEW_EXPLORER_FOLDERS: u32 = 0x0139;
pub const IDM_VIEW_EXPLORER_TIP: u32 = 0x013A;
pub const IDM_GOTO_BACK: u32 = 0x0140;
pub const IDM_GOTO_FORWARD: u32 = 0x0141;
pub const IDM_GOTO_HOME: u32 = 0x0142;
pub const IDM_VIEW_STOP: u32 = 0x0143;
pub const IDM_VIEW_REFRESH: u32 = 0x0144;
pub const IDM_VIEW_REFRESH_HARD: u32 = 0x0145;
pub const IDM_VIEW_TEXT_LARGEST: u32 = 0x0148;
pub const IDM_VIEW_TEXT_LARGER: u32 = 0x0149;
pub const IDM_VIEW_TEXT_MEDIUM: u32 = 0x014A;
pub const IDM_VIEW_TEXT_SMALLER: u32 = 0x014B;
pub const IDM_VIEW_TEXT_SMALLEST: u32 = 0x014C;
pub const IDM_VIEW_ENCODING_AUTO: u32 = 0x0150;
pub const IDM_VIEW_ENCODING_WIN1252: u32 = 0x0151;
pub const IDM_VIEW_ENCODING_UTF8: u32 = 0x0152;
pub const IDM_VIEW_SOURCE: u32 = 0x0153;
pub const IDM_VIEW_PRIVACY_REPORT: u32 = 0x0154;
pub const IDM_VIEW_FULLSCREEN: u32 = 0x0155;

// Favorites menu (FCIDM_MENU_FAVORITES)
pub const IDM_FAVORITES_ADD: u32 = 0x0160;
pub const IDM_FAVORITES_ORGANIZE: u32 = 0x0161;
pub const IDM_FAVORITES_LINKS: u32 = 0x0162;
pub const IDM_FAVORITES_MSN: u32 = 0x0163;
pub const IDM_FAVORITES_RADIO: u32 = 0x0164;

// Tools menu (FCIDM_MENU_TOOLS)
pub const IDM_TOOLS_MAIL_READ: u32 = 0x0170;
pub const IDM_TOOLS_MAIL_NEW: u32 = 0x0171;
pub const IDM_TOOLS_MAIL_SEND_LINK: u32 = 0x0172;
pub const IDM_TOOLS_MAIL_SEND_PAGE: u32 = 0x0173;
pub const IDM_TOOLS_NEWS_READ: u32 = 0x0174;
pub const IDM_TOOLS_SYNCHRONIZE: u32 = 0x0175;
pub const IDM_TOOLS_WINDOWS_UPDATE: u32 = 0x0176;
pub const IDM_TOOLS_RELATED_LINKS: u32 = 0x0177;
pub const IDM_TOOLS_INTERNET_OPTIONS: u32 = 0x0178;

// Help menu (FCIDM_MENU_HELP)
pub const IDM_HELP_CONTENTS: u32 = 0x0180;
pub const IDM_HELP_TIP_OF_THE_DAY: u32 = 0x0181;
pub const IDM_HELP_NETSCAPE_USERS: u32 = 0x0182;
pub const IDM_HELP_ONLINE_SUPPORT: u32 = 0x0183;
pub const IDM_HELP_SEND_FEEDBACK: u32 = 0x0184;
pub const IDM_HELP_ABOUT: u32 = 0x0185;

// Context menu extras & navigation accelerators
pub const IDM_CTX_SAVE_BACKGROUND: u32 = 0x0190;
pub const IDM_CTX_SET_WALLPAPER: u32 = 0x0191;
pub const IDM_CTX_COPY_BACKGROUND: u32 = 0x0192;
pub const IDM_CTX_SET_DESKTOP_ITEM: u32 = 0x0193;
pub const IDM_ADDRESS_DROPDOWN: u32 = 0x01A0;
pub const IDM_ADDRESS_FOCUS: u32 = 0x01A1;
pub const IDM_CYCLE_FOCUS: u32 = 0x01A2;

// Dialog resource IDs (browselc.dll / inetcpl.cpl / shdoclc.dll).
pub const IDD_OPEN_URL: u32 = 4112;
pub const IDD_INTERNET_OPTIONS: u32 = 140;
pub const IDD_FIND_ON_PAGE: u32 = 2500;
pub const IDD_ABOUT: u32 = 300;

// Common dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 0xFFFF;

// Dialog 4112 (Open URL) control IDs.
pub const IDC_OPEN_ICON: u32 = 4113;
pub const IDC_OPEN_PROMPT: u32 = 4114;
pub const IDC_OPEN_LABEL: u32 = 4115;
pub const IDC_OPEN_URL: u32 = 4148;
pub const IDC_OPEN_WEBFOLDER: u32 = 4149;
pub const IDC_OPEN_BROWSE: u32 = 4150;

// Dialog 140 (Internet Options - General) control IDs.
pub const IDC_GRP_HOMEPAGE: u32 = 1401;
pub const IDC_HOME_DESC: u32 = 1402;
pub const IDC_HOME_LABEL: u32 = 1403;
pub const IDC_HOME_EDIT: u32 = 1459;
pub const IDC_HOME_USE_CURRENT: u32 = 1460;
pub const IDC_HOME_USE_DEFAULT: u32 = 1461;
pub const IDC_HOME_USE_BLANK: u32 = 1462;
pub const IDC_GRP_TEMP_FILES: u32 = 1404;
pub const IDC_TEMP_DESC: u32 = 1405;
pub const IDC_DELETE_COOKIES: u32 = 1463;
pub const IDC_DELETE_FILES: u32 = 1464;
pub const IDC_TEMP_SETTINGS: u32 = 1465;
pub const IDC_GRP_HISTORY: u32 = 1406;
pub const IDC_HISTORY_DESC: u32 = 1407;
pub const IDC_HISTORY_DAYS_LABEL: u32 = 1408;
pub const IDC_HISTORY_DAYS_EDIT: u32 = 1466;
pub const IDC_HISTORY_DAYS_SPIN: u32 = 1467;
pub const IDC_CLEAR_HISTORY: u32 = 1468;
pub const IDC_OPT_COLORS: u32 = 1470;
pub const IDC_OPT_FONTS: u32 = 1471;
pub const IDC_OPT_LANGUAGES: u32 = 1472;
pub const IDC_OPT_ACCESSIBILITY: u32 = 1473;
pub const IDC_APPLY: u32 = 12321;

// Dialog 2500 (Find on Page) control IDs.
pub const IDC_FIND_LABEL: u32 = 2501;
pub const IDC_FIND_TEXT: u32 = 2502;
pub const IDC_FIND_WHOLE_WORD: u32 = 2503;
pub const IDC_FIND_MATCH_CASE: u32 = 2504;
pub const IDC_FIND_DIR_GROUP: u32 = 2505;
pub const IDC_FIND_DIR_UP: u32 = 2506;
pub const IDC_FIND_DIR_DOWN: u32 = 2507;
pub const IDC_FIND_NEXT: u32 = 2508;

// Dialog 300 (About Internet Explorer) control IDs.
pub const IDC_ABOUT_BANNER: u32 = 301;
pub const IDC_ABOUT_VERSION: u32 = 302;
pub const IDC_ABOUT_CIPHER: u32 = 303;
pub const IDC_ABOUT_PRODUCT_ID: u32 = 304;
pub const IDC_ABOUT_COPYRIGHT: u32 = 305;

// Win32 window and control style constants.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

// Menu flags.
const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

// Accelerator fVirt flags.
const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;
const FALT: u16 = 0x0010;
const FNOINVERT: u16 = 0x0002;

// ============================================================================
// Embedded RT_DIALOG templates (browselc.dll, inetcpl.cpl, shdoclc.dll)
// ============================================================================

pub const DLG_OPEN_URL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_OPEN_ICON,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003, // WS_CHILD | WS_VISIBLE | SS_ICON
        ex_style: 0x0000_0000,
        x: 7,
        y: 11,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_OPEN_PROMPT,
        class_name: "STATIC",
        text: "Type the Internet address of a document, folder, or Internet resource, and Internet Explorer will open it for you.",
        style: 0x5002_0000, // WS_CHILD | WS_VISIBLE | SS_LEFT | WS_GROUP
        ex_style: 0x0000_0000,
        x: 36,
        y: 11,
        cx: 185,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_OPEN_LABEL,
        class_name: "STATIC",
        text: "&Open:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 44,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPEN_URL,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0042, // WS_CHILD | WS_VISIBLE | CBS_DROPDOWN | CBS_AUTOHSCROLL | WS_VSCROLL | WS_TABSTOP
        ex_style: 0x0000_0000,
        x: 36,
        y: 42,
        cx: 185,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_OPEN_WEBFOLDER,
        class_name: "BUTTON",
        text: "Open as &Web Folder",
        style: 0x5001_0003, // WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP
        ex_style: 0x0000_0000,
        x: 36,
        y: 60,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001, // WS_CHILD | WS_VISIBLE | BS_DEFPUSHBUTTON | WS_TABSTOP
        ex_style: 0x0000_0000,
        x: 63,
        y: 78,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000, // WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON | WS_TABSTOP
        ex_style: 0x0000_0000,
        x: 117,
        y: 78,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPEN_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 171,
        y: 78,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_OPEN_URL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPEN_URL,
    title: "Open",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C4, // WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_NOIDLEMSG
    ex_style: 0x0000_0400, // WS_EX_CONTEXTHELP
    x: 0,
    y: 0,
    cx: 228,
    cy: 99,
    controls: DLG_OPEN_URL_CONTROLS,
};

pub const DLG_INTERNET_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_GRP_HOMEPAGE,
        class_name: "BUTTON",
        text: "Home page",
        style: 0x5000_0007, // BS_GROUPBOX
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 246,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_HOME_DESC,
        class_name: "STATIC",
        text: "You can change which page to use for your home page.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 44,
        y: 18,
        cx: 202,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HOME_LABEL,
        class_name: "STATIC",
        text: "A&ddress:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 14,
        y: 38,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HOME_EDIT,
        class_name: "EDIT",
        text: "http://www.msn.com/",
        style: 0x5081_0080, // WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL
        ex_style: WS_EX_CLIENTEDGE,
        x: 48,
        y: 36,
        cx: 198,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_HOME_USE_CURRENT,
        class_name: "BUTTON",
        text: "Use &Current",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 48,
        y: 53,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_HOME_USE_DEFAULT,
        class_name: "BUTTON",
        text: "Use &Default",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 116,
        y: 53,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_HOME_USE_BLANK,
        class_name: "BUTTON",
        text: "Use &Blank",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 53,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_GRP_TEMP_FILES,
        class_name: "BUTTON",
        text: "Temporary Internet files",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 76,
        cx: 246,
        cy: 52,
    },
    RecompControlSpec {
        id: IDC_TEMP_DESC,
        class_name: "STATIC",
        text: "Pages you view on the Internet are stored in a special folder for quick viewing later.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 44,
        y: 88,
        cx: 202,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_DELETE_COOKIES,
        class_name: "BUTTON",
        text: "Delete Coo&kies...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 48,
        y: 109,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DELETE_FILES,
        class_name: "BUTTON",
        text: "Delete &Files...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 116,
        y: 109,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TEMP_SETTINGS,
        class_name: "BUTTON",
        text: "&Settings...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 109,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_GRP_HISTORY,
        class_name: "BUTTON",
        text: "History",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 133,
        cx: 246,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_HISTORY_DESC,
        class_name: "STATIC",
        text: "The History folder contains links to pages you have visited, for quick access to recently viewed pages.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 44,
        y: 144,
        cx: 202,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_HISTORY_DAYS_LABEL,
        class_name: "STATIC",
        text: "Da&ys to keep pages in history:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 44,
        y: 164,
        cx: 98,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HISTORY_DAYS_EDIT,
        class_name: "EDIT",
        text: "20",
        style: 0x5081_2080, // ES_NUMBER | ES_AUTOHSCROLL | WS_BORDER | WS_TABSTOP
        ex_style: WS_EX_CLIENTEDGE,
        x: 144,
        y: 162,
        cx: 28,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_HISTORY_DAYS_SPIN,
        class_name: "msctls_updown32",
        text: "",
        style: 0x5000_0036,
        ex_style: 0x0000_0000,
        x: 172,
        y: 162,
        cx: 10,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CLEAR_HISTORY,
        class_name: "BUTTON",
        text: "Clear &History",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 162,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPT_COLORS,
        class_name: "BUTTON",
        text: "Co&lors...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 187,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPT_FONTS,
        class_name: "BUTTON",
        text: "Fo&nts...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 70,
        y: 187,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPT_LANGUAGES,
        class_name: "BUTTON",
        text: "&Languages...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 132,
        y: 187,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPT_ACCESSIBILITY,
        class_name: "BUTTON",
        text: "Acc&essibility...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 195,
        y: 187,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 94,
        y: 207,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 148,
        y: 207,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 203,
        y: 207,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_INTERNET_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_INTERNET_OPTIONS,
    title: "Internet Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C4,
    ex_style: 0x0000_0400,
    x: 0,
    y: 0,
    cx: 260,
    cy: 228,
    controls: DLG_INTERNET_OPTIONS_CONTROLS,
};

pub const DLG_FIND_ON_PAGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_FIND_LABEL,
        class_name: "STATIC",
        text: "Fi&nd what:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 10,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_TEXT,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: WS_EX_CLIENTEDGE,
        x: 52,
        y: 8,
        cx: 132,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FIND_WHOLE_WORD,
        class_name: "BUTTON",
        text: "Match &whole word only",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 30,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_MATCH_CASE,
        class_name: "BUTTON",
        text: "Match &case",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 7,
        y: 44,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_DIR_GROUP,
        class_name: "BUTTON",
        text: "Direction",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 108,
        y: 26,
        cx: 76,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_FIND_DIR_UP,
        class_name: "BUTTON",
        text: "&Up",
        style: 0x5001_0009, // BS_AUTORADIOBUTTON | WS_TABSTOP
        ex_style: 0x0000_0000,
        x: 114,
        y: 39,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_DIR_DOWN,
        class_name: "BUTTON",
        text: "&Down",
        style: 0x5001_0009,
        ex_style: 0x0000_0000,
        x: 144,
        y: 39,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FIND_NEXT,
        class_name: "BUTTON",
        text: "&Find Next",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 192,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 192,
        y: 25,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FIND_ON_PAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FIND_ON_PAGE,
    title: "Find",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C4,
    ex_style: 0x0000_0400,
    x: 0,
    y: 0,
    cx: 249,
    cy: 64,
    controls: DLG_FIND_ON_PAGE_CONTROLS,
};

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_BANNER,
        class_name: "STATIC",
        text: "Microsoft Internet Explorer 6",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 10,
        cx: 204,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "STATIC",
        text: "Version: 6.0.2800.1106 (Windows 2000)",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 30,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_CIPHER,
        class_name: "STATIC",
        text: "Cipher Strength: 128-bit",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 44,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_PRODUCT_ID,
        class_name: "STATIC",
        text: "Product ID: 55736-000-0000000-00000",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 58,
        cx: 204,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_COPYRIGHT,
        class_name: "STATIC",
        text: "Copyright (C) 1995-2002 Microsoft Corporation. All rights reserved.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 74,
        cx: 204,
        cy: 18,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 166,
        y: 98,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Internet Explorer",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C4,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 228,
    cy: 120,
    controls: DLG_ABOUT_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_OPEN_URL,
    DLG_INTERNET_OPTIONS,
    DLG_FIND_ON_PAGE,
    DLG_ABOUT,
];

// ============================================================================
// Embedded RT_MENU trees (browselc.dll res ID 263, shdoclc.dll res ID 24641)
// ============================================================================

pub const MENU_MAIN_RES_ID: u32 = 263;
pub const MENU_CONTEXT_PAGE_RES_ID: u32 = 24641;

const MENU_FILE_NEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_NEW_WINDOW,
        flags: MF_STRING,
        text: "&Window\tCtrl+N",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_NEW_MESSAGE,
        flags: MF_STRING,
        text: "&Message",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_NEW_POST,
        flags: MF_STRING,
        text: "&Post",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_NEW_CONTACT,
        flags: MF_STRING,
        text: "&Contact",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_NEW_CALL,
        flags: MF_STRING,
        text: "Internet &Call",
        children: &[],
    },
];

const MENU_FILE_SEND_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_SEND_PAGE,
        flags: MF_STRING,
        text: "&Page by E-mail...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SEND_LINK,
        flags: MF_STRING,
        text: "&Link by E-mail...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SEND_SHORTCUT,
        flags: MF_STRING,
        text: "&Shortcut to Desktop",
        children: &[],
    },
];

const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&New",
        children: MENU_FILE_NEW_ITEMS,
    },
    RecompMenuItem {
        id: IDM_FILE_OPEN,
        flags: MF_STRING,
        text: "&Open...\tCtrl+O",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EDIT,
        flags: MF_STRING,
        text: "&Edit",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE,
        flags: MF_STRING,
        text: "&Save\tCtrl+S",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE_AS,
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
        id: IDM_FILE_PAGE_SETUP,
        flags: MF_STRING,
        text: "Page Set&up...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PRINT,
        flags: MF_STRING,
        text: "&Print...\tCtrl+P",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PRINT_PREVIEW,
        flags: MF_STRING,
        text: "Print Pre&view...",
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
        text: "Sen&d",
        children: MENU_FILE_SEND_ITEMS,
    },
    RecompMenuItem {
        id: IDM_FILE_IMPORT_EXPORT,
        flags: MF_STRING,
        text: "&Import and Export...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_WORK_OFFLINE,
        flags: MF_STRING,
        text: "Work &Offline",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_CLOSE,
        flags: MF_STRING,
        text: "&Close",
        children: &[],
    },
];

const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_EDIT_CUT,
        flags: MF_STRING,
        text: "Cu&t\tCtrl+X",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_COPY,
        flags: MF_STRING,
        text: "&Copy\tCtrl+C",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_PASTE,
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
        id: IDM_EDIT_SELECT_ALL,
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
        id: IDM_EDIT_FIND,
        flags: MF_STRING,
        text: "&Find (on This Page)...\tCtrl+F",
        children: &[],
    },
];

const MENU_VIEW_TOOLBARS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_TOOLBAR_STANDARD,
        flags: MF_STRING,
        text: "&Standard Buttons",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TOOLBAR_ADDRESS,
        flags: MF_STRING,
        text: "&Address Bar",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TOOLBAR_LINKS,
        flags: MF_STRING,
        text: "&Links",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TOOLBAR_LOCK,
        flags: MF_STRING,
        text: "Lock the Toolbars",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TOOLBAR_CUSTOMIZE,
        flags: MF_STRING,
        text: "&Customize...",
        children: &[],
    },
];

const MENU_VIEW_EXPLORER_BAR_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_EXPLORER_SEARCH,
        flags: MF_STRING,
        text: "&Search\tCtrl+E",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_EXPLORER_FAVORITES,
        flags: MF_STRING,
        text: "&Favorites\tCtrl+I",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_EXPLORER_HISTORY,
        flags: MF_STRING,
        text: "&History\tCtrl+H",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_EXPLORER_FOLDERS,
        flags: MF_STRING,
        text: "F&olders",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_EXPLORER_TIP,
        flags: MF_STRING,
        text: "&Tip of the Day",
        children: &[],
    },
];

const MENU_VIEW_GOTO_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_GOTO_BACK,
        flags: MF_STRING,
        text: "&Back\tAlt+Left Arrow",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GOTO_FORWARD,
        flags: MF_STRING,
        text: "&Forward\tAlt+Right Arrow",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GOTO_HOME,
        flags: MF_STRING,
        text: "&Home Page\tAlt+Home",
        children: &[],
    },
];

const MENU_VIEW_TEXT_SIZE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_TEXT_LARGEST,
        flags: MF_STRING,
        text: "Lar&gest",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TEXT_LARGER,
        flags: MF_STRING,
        text: "&Larger",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TEXT_MEDIUM,
        flags: MF_STRING,
        text: "&Medium",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TEXT_SMALLER,
        flags: MF_STRING,
        text: "&Smaller",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TEXT_SMALLEST,
        flags: MF_STRING,
        text: "Sm&allest",
        children: &[],
    },
];

const MENU_VIEW_ENCODING_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_ENCODING_AUTO,
        flags: MF_STRING,
        text: "&Auto-Select",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ENCODING_WIN1252,
        flags: MF_STRING,
        text: "Western European (&Windows)",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ENCODING_UTF8,
        flags: MF_STRING,
        text: "&Unicode (UTF-8)",
        children: &[],
    },
];

const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Toolbars",
        children: MENU_VIEW_TOOLBARS_ITEMS,
    },
    RecompMenuItem {
        id: IDM_VIEW_STATUS_BAR,
        flags: MF_STRING,
        text: "Status &Bar",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Explorer Bar",
        children: MENU_VIEW_EXPLORER_BAR_ITEMS,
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
        text: "G&o To",
        children: MENU_VIEW_GOTO_ITEMS,
    },
    RecompMenuItem {
        id: IDM_VIEW_STOP,
        flags: MF_STRING,
        text: "Sto&p\tEsc",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_REFRESH,
        flags: MF_STRING,
        text: "&Refresh\tF5",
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
        text: "Te&xt Size",
        children: MENU_VIEW_TEXT_SIZE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Enco&ding",
        children: MENU_VIEW_ENCODING_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SOURCE,
        flags: MF_STRING,
        text: "Sour&ce",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_PRIVACY_REPORT,
        flags: MF_STRING,
        text: "Pr&ivacy Report...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_FULLSCREEN,
        flags: MF_STRING,
        text: "F&ull Screen\tF11",
        children: &[],
    },
];

const MENU_FAVORITES_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FAVORITES_ADD,
        flags: MF_STRING,
        text: "&Add to Favorites...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FAVORITES_ORGANIZE,
        flags: MF_STRING,
        text: "&Organize Favorites...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FAVORITES_LINKS,
        flags: MF_STRING,
        text: "&Links",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FAVORITES_MSN,
        flags: MF_STRING,
        text: "MSN.com",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FAVORITES_RADIO,
        flags: MF_STRING,
        text: "Radio Station Guide",
        children: &[],
    },
];

const MENU_TOOLS_MAIL_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TOOLS_MAIL_READ,
        flags: MF_STRING,
        text: "Read &Mail",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_MAIL_NEW,
        flags: MF_STRING,
        text: "New &Message...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_MAIL_SEND_LINK,
        flags: MF_STRING,
        text: "Send a &Link...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_MAIL_SEND_PAGE,
        flags: MF_STRING,
        text: "Send &Page...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_NEWS_READ,
        flags: MF_STRING,
        text: "Read &News",
        children: &[],
    },
];

const MENU_TOOLS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Mail and News",
        children: MENU_TOOLS_MAIL_ITEMS,
    },
    RecompMenuItem {
        id: IDM_TOOLS_SYNCHRONIZE,
        flags: MF_STRING,
        text: "S&ynchronize...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_WINDOWS_UPDATE,
        flags: MF_STRING,
        text: "&Windows Update",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_RELATED_LINKS,
        flags: MF_STRING,
        text: "Show &Related Links",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_INTERNET_OPTIONS,
        flags: MF_STRING,
        text: "Internet &Options...",
        children: &[],
    },
];

const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_CONTENTS,
        flags: MF_STRING,
        text: "&Contents and Index",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_TIP_OF_THE_DAY,
        flags: MF_STRING,
        text: "&Tip of the Day",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_NETSCAPE_USERS,
        flags: MF_STRING,
        text: "For &Netscape Users",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_ONLINE_SUPPORT,
        flags: MF_STRING,
        text: "Online &Support",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_SEND_FEEDBACK,
        flags: MF_STRING,
        text: "Send Feed&back",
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
        text: "&About Internet Explorer",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Edit",
        children: MENU_EDIT_ITEMS,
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
        text: "F&avorites",
        children: MENU_FAVORITES_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Tools",
        children: MENU_TOOLS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const MENU_CONTEXT_PAGE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_GOTO_BACK,
        flags: MF_STRING,
        text: "&Back",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GOTO_FORWARD,
        flags: MF_STRING,
        text: "&Forward",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SAVE_BACKGROUND,
        flags: MF_STRING,
        text: "Save &Background As...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SET_WALLPAPER,
        flags: MF_STRING,
        text: "Set as &Wallpaper",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_COPY_BACKGROUND,
        flags: MF_STRING,
        text: "Copy Back&ground",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SET_DESKTOP_ITEM,
        flags: MF_STRING,
        text: "Set as &Desktop Item...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_SELECT_ALL,
        flags: MF_STRING,
        text: "Select &All",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_PASTE,
        flags: MF_STRING,
        text: "&Paste",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SEND_SHORTCUT,
        flags: MF_STRING,
        text: "Create &Shortcut",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FAVORITES_ADD,
        flags: MF_STRING,
        text: "Add to &Favorites...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SOURCE,
        flags: MF_STRING,
        text: "View So&urce",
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
        text: "Enco&ding",
        children: MENU_VIEW_ENCODING_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PRINT,
        flags: MF_STRING,
        text: "&Print...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_REFRESH,
        flags: MF_STRING,
        text: "&Refresh",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (MENU_MAIN_RES_ID, MENU_MAIN),
    (MENU_CONTEXT_PAGE_RES_ID, MENU_CONTEXT_PAGE),
];

// ============================================================================
// Embedded RT_ACCELERATOR table (browselc.dll res ID 256)
// ============================================================================

pub const ACCEL_MAIN_RES_ID: u32 = 256;

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x004E, cmd: IDM_FILE_NEW_WINDOW as u16 }, // Ctrl+N
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x004F, cmd: IDM_FILE_OPEN as u16 },       // Ctrl+O
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x004C, cmd: IDM_FILE_OPEN as u16 },       // Ctrl+L
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0053, cmd: IDM_FILE_SAVE as u16 },       // Ctrl+S
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0050, cmd: IDM_FILE_PRINT as u16 },      // Ctrl+P
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0057, cmd: IDM_FILE_CLOSE as u16 },      // Ctrl+W
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0058, cmd: IDM_EDIT_CUT as u16 },        // Ctrl+X
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0043, cmd: IDM_EDIT_COPY as u16 },       // Ctrl+C
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0056, cmd: IDM_EDIT_PASTE as u16 },      // Ctrl+V
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0041, cmd: IDM_EDIT_SELECT_ALL as u16 }, // Ctrl+A
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0046, cmd: IDM_EDIT_FIND as u16 },       // Ctrl+F
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0045, cmd: IDM_VIEW_EXPLORER_SEARCH as u16 },    // Ctrl+E
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0049, cmd: IDM_VIEW_EXPLORER_FAVORITES as u16 }, // Ctrl+I
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0048, cmd: IDM_VIEW_EXPLORER_HISTORY as u16 },   // Ctrl+H
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0044, cmd: IDM_FAVORITES_ADD as u16 },           // Ctrl+D
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0042, cmd: IDM_FAVORITES_ORGANIZE as u16 },      // Ctrl+B
    RecompAccel { virt: FVIRTKEY | FALT | FNOINVERT, key: 0x0025, cmd: IDM_GOTO_BACK as u16 },           // Alt+Left
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: 0x0008, cmd: IDM_GOTO_BACK as u16 },                  // Backspace
    RecompAccel { virt: FVIRTKEY | FALT | FNOINVERT, key: 0x0027, cmd: IDM_GOTO_FORWARD as u16 },        // Alt+Right
    RecompAccel { virt: FVIRTKEY | FALT | FNOINVERT, key: 0x0024, cmd: IDM_GOTO_HOME as u16 },           // Alt+Home
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: 0x001B, cmd: IDM_VIEW_STOP as u16 },                  // Esc
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: 0x0074, cmd: IDM_VIEW_REFRESH as u16 },               // F5
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0052, cmd: IDM_VIEW_REFRESH as u16 },    // Ctrl+R
    RecompAccel { virt: FVIRTKEY | FCONTROL | FNOINVERT, key: 0x0074, cmd: IDM_VIEW_REFRESH_HARD as u16 }, // Ctrl+F5
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: 0x007A, cmd: IDM_VIEW_FULLSCREEN as u16 },            // F11
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: 0x0073, cmd: IDM_ADDRESS_DROPDOWN as u16 },           // F4
    RecompAccel { virt: FVIRTKEY | FALT | FNOINVERT, key: 0x0044, cmd: IDM_ADDRESS_FOCUS as u16 },       // Alt+D
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: 0x0075, cmd: IDM_CYCLE_FOCUS as u16 },                // F6
    RecompAccel { virt: FVIRTKEY | FNOINVERT, key: 0x0070, cmd: IDM_HELP_CONTENTS as u16 },              // F1
];

// ============================================================================
// Embedded RT_STRING table (IEXPLORE.EXE block 44 + browselc.dll/shdoclc.dll)
// ============================================================================

pub const STRING_TABLE: &[(u32, &str)] = &[
    // Verbatim from Win2k IEXPLORE.EXE RT_STRING block 44
    (700, "This is being run in compatibility mode and not all features are enabled."),
    (701, "Internet Explorer Compatibility mode"),
    (702, "Internet Explorer"),
    // Standard browselc.dll / shdoclc.dll strings
    (12000, "Microsoft Internet Explorer"),
    (12001, "Back"),
    (12002, "Forward"),
    (12003, "Stop"),
    (12004, "Refresh"),
    (12005, "Home"),
    (12006, "Search"),
    (12007, "Favorites"),
    (12008, "History"),
    (12009, "Mail"),
    (12010, "Print"),
    (12011, "Address"),
    (12012, "Links"),
    (12013, "Done"),
    (12014, "Opening page %s..."),
    (12015, "Internet"),
    (12016, "Local intranet"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, text)| *text)
}

// ============================================================================
// CTravelLog (shdocvw.dll ITravelLog / CTravelEntry navigation history)
// ============================================================================

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TravelEntry {
    pub url: String,
    pub title: String,
    pub scroll_y: i32,
    pub visit_id: u64,
}

/// Reassembled `shdocvw.dll!CTravelLog` managing Back/Forward navigation stacks.
#[derive(Clone, Debug)]
pub struct CTravelLog {
    entries: Vec<TravelEntry>,
    current_index: Option<usize>,
    next_visit_id: u64,
    max_entries: usize,
}

impl Default for CTravelLog {
    fn default() -> Self {
        Self::new(64)
    }
}

impl CTravelLog {
    pub fn new(max_entries: usize) -> Self {
        Self {
            entries: Vec::new(),
            current_index: None,
            next_visit_id: 1,
            max_entries: max_entries.max(1),
        }
    }

    pub fn navigate(&mut self, url: impl Into<String>, title: impl Into<String>) -> &TravelEntry {
        let url = url.into();
        let title = title.into();
        if let Some(idx) = self.current_index {
            self.entries.truncate(idx + 1);
        }
        let visit_id = self.next_visit_id;
        self.next_visit_id += 1;
        self.entries.push(TravelEntry {
            url,
            title,
            scroll_y: 0,
            visit_id,
        });
        if self.entries.len() > self.max_entries {
            let excess = self.entries.len() - self.max_entries;
            self.entries.drain(0..excess);
        }
        let new_idx = self.entries.len() - 1;
        self.current_index = Some(new_idx);
        &self.entries[new_idx]
    }

    pub fn can_go_back(&self) -> bool {
        matches!(self.current_index, Some(idx) if idx > 0)
    }

    pub fn can_go_forward(&self) -> bool {
        matches!(self.current_index, Some(idx) if idx + 1 < self.entries.len())
    }

    pub fn go_back(&mut self) -> Option<&TravelEntry> {
        let idx = self.current_index?;
        if idx == 0 {
            return None;
        }
        let target = idx - 1;
        self.current_index = Some(target);
        self.entries.get(target)
    }

    pub fn go_forward(&mut self) -> Option<&TravelEntry> {
        let idx = self.current_index?;
        if idx + 1 >= self.entries.len() {
            return None;
        }
        let target = idx + 1;
        self.current_index = Some(target);
        self.entries.get(target)
    }

    pub fn travel_offset(&mut self, offset: isize) -> Option<&TravelEntry> {
        let idx = self.current_index? as isize;
        let target = idx + offset;
        if target < 0 || (target as usize) >= self.entries.len() {
            return None;
        }
        let target_usize = target as usize;
        self.current_index = Some(target_usize);
        self.entries.get(target_usize)
    }

    pub fn current(&self) -> Option<&TravelEntry> {
        self.current_index.and_then(|i| self.entries.get(i))
    }

    pub fn current_index(&self) -> Option<usize> {
        self.current_index
    }

    pub fn back_entries(&self) -> &[TravelEntry] {
        match self.current_index {
            Some(idx) if idx > 0 => &self.entries[..idx],
            _ => &[],
        }
    }

    pub fn forward_entries(&self) -> &[TravelEntry] {
        match self.current_index {
            Some(idx) if idx + 1 < self.entries.len() => &self.entries[idx + 1..],
            _ => &[],
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.current_index = None;
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

// ============================================================================
// Win2kIeRecomp runtime (IEFrame + ReBarWindow32 + CTravelLog + Dialogs)
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExplorerBarMode {
    None,
    Search,
    Favorites,
    History,
    Folders,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextSize {
    Smallest,
    Smaller,
    Medium,
    Larger,
    Largest,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PageEncoding {
    AutoSelect,
    Windows1252,
    Utf8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FavoriteEntry {
    pub title: String,
    pub url: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IeAction {
    Navigate(String),
    Stop,
    Refresh { hard: bool },
    NewWindow,
    CloseWindow,
    Print,
    ViewSource,
    BrowseLocalFile,
    OpenUrlInWebFolder(String),
    ClearTempFiles,
    ClearCookies,
    ClearHistory,
}

/// Reassembled Windows 2000 Internet Explorer 5/6 frame and command dispatcher.
#[derive(Clone, Debug)]
pub struct Win2kIeRecomp {
    pub frame_hwnd: RecompHwnd,
    pub rebar_hwnd: RecompHwnd,
    pub toolbar_hwnd: RecompHwnd,
    pub address_bar_hwnd: RecompHwnd,
    pub viewport_hwnd: RecompHwnd,
    pub status_bar_hwnd: RecompHwnd,

    pub travel_log: CTravelLog,
    pub home_page: String,
    pub default_home_page: String,
    pub current_url: String,
    pub current_title: String,
    pub page_text: String,
    pub status_text: String,

    pub loading: bool,
    pub stop_count: u32,
    pub refresh_count: u32,
    pub hard_refresh_count: u32,

    pub work_offline: bool,
    pub full_screen: bool,
    pub toolbars_locked: bool,
    pub standard_buttons_visible: bool,
    pub address_bar_visible: bool,
    pub links_bar_visible: bool,
    pub status_bar_visible: bool,
    pub explorer_bar: ExplorerBarMode,
    pub text_size: TextSize,
    pub encoding: PageEncoding,
    pub closed: bool,

    pub history_days: u32,
    pub cookies_cleared: u32,
    pub temp_files_cleared: u32,
    pub history_cleared: u32,
    pub favorites: Vec<FavoriteEntry>,

    pub find_query: String,
    pub find_match_whole_word: bool,
    pub find_match_case: bool,
    pub find_direction_down: bool,
    pub last_find_offset: Option<usize>,

    pub active_dialog: Option<RecompDialogTree>,
    pub last_dialog_result: Option<u32>,
    pub pending_actions: Vec<IeAction>,
    next_dialog_hwnd: u32,
}

impl Default for Win2kIeRecomp {
    fn default() -> Self {
        let home = "http://www.msn.com/".to_string();
        let mut travel_log = CTravelLog::default();
        travel_log.navigate(home.clone(), "MSN.com");

        Self {
            frame_hwnd: RecompHwnd {
                hwnd: 0x0001_0000,
                control_id: 0,
                class_name: "IEFrame",
                text: "MSN.com - Microsoft Internet Explorer".to_string(),
                style: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPCHILDREN,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 800, h: 600 },
                visible: true,
                enabled: true,
                checked: false,
            },
            rebar_hwnd: RecompHwnd {
                hwnd: 0x0001_0001,
                control_id: 0xA001,
                class_name: "ReBarWindow32",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 800, h: 74 },
                visible: true,
                enabled: true,
                checked: false,
            },
            toolbar_hwnd: RecompHwnd {
                hwnd: 0x0001_0002,
                control_id: 0xA002,
                class_name: "ToolbarWindow32",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect { x: 0, y: 22, w: 800, h: 28 },
                visible: true,
                enabled: true,
                checked: false,
            },
            address_bar_hwnd: RecompHwnd {
                hwnd: 0x0001_0003,
                control_id: 0xA205,
                class_name: "ComboBoxEx32",
                text: home.clone(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: WS_EX_CLIENTEDGE,
                rect: PxRect { x: 52, y: 50, w: 740, h: 22 },
                visible: true,
                enabled: true,
                checked: false,
            },
            viewport_hwnd: RecompHwnd {
                hwnd: 0x0001_0004,
                control_id: 0xA004,
                class_name: "Internet Explorer_Server",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                ex_style: WS_EX_CLIENTEDGE,
                rect: PxRect { x: 0, y: 74, w: 800, h: 504 },
                visible: true,
                enabled: true,
                checked: false,
            },
            status_bar_hwnd: RecompHwnd {
                hwnd: 0x0001_0005,
                control_id: 0xA005,
                class_name: "msctls_statusbar32",
                text: "Done".to_string(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect { x: 0, y: 578, w: 800, h: 22 },
                visible: true,
                enabled: true,
                checked: false,
            },
            travel_log,
            home_page: home.clone(),
            default_home_page: "http://www.msn.com/".to_string(),
            current_url: home,
            current_title: "MSN.com".to_string(),
            page_text: String::new(),
            status_text: "Done".to_string(),
            loading: false,
            stop_count: 0,
            refresh_count: 0,
            hard_refresh_count: 0,
            work_offline: false,
            full_screen: false,
            toolbars_locked: false,
            standard_buttons_visible: true,
            address_bar_visible: true,
            links_bar_visible: true,
            status_bar_visible: true,
            explorer_bar: ExplorerBarMode::None,
            text_size: TextSize::Medium,
            encoding: PageEncoding::AutoSelect,
            closed: false,
            history_days: 20,
            cookies_cleared: 0,
            temp_files_cleared: 0,
            history_cleared: 0,
            favorites: vec![
                FavoriteEntry {
                    title: "MSN.com".to_string(),
                    url: "http://www.msn.com/".to_string(),
                },
                FavoriteEntry {
                    title: "Radio Station Guide".to_string(),
                    url: "http://windowsmedia.com/radiotuner/".to_string(),
                },
            ],
            find_query: String::new(),
            find_match_whole_word: false,
            find_match_case: false,
            find_direction_down: true,
            last_find_offset: None,
            active_dialog: None,
            last_dialog_result: None,
            pending_actions: Vec::new(),
            next_dialog_hwnd: 0x0002_0000,
        }
    }
}

impl Win2kIeRecomp {
    pub fn navigate(&mut self, url: impl Into<String>, title: impl Into<String>) {
        let url = url.into();
        let title = title.into();
        self.travel_log.navigate(url.clone(), title.clone());
        self.sync_current_entry(&url, &title);
        self.loading = true;
        self.status_text = format!("Opening page {}...", url);
        self.status_bar_hwnd.text = self.status_text.clone();
        self.pending_actions.push(IeAction::Navigate(url));
    }

    pub fn finish_load(&mut self, page_text: impl Into<String>) {
        self.page_text = page_text.into();
        self.loading = false;
        self.status_text = "Done".to_string();
        self.status_bar_hwnd.text = self.status_text.clone();
        self.last_find_offset = None;
    }

    pub fn go_back(&mut self) -> bool {
        let Some(entry) = self.travel_log.go_back().cloned() else {
            return false;
        };
        self.sync_current_entry(&entry.url, &entry.title);
        self.loading = true;
        self.pending_actions.push(IeAction::Navigate(entry.url));
        true
    }

    pub fn go_forward(&mut self) -> bool {
        let Some(entry) = self.travel_log.go_forward().cloned() else {
            return false;
        };
        self.sync_current_entry(&entry.url, &entry.title);
        self.loading = true;
        self.pending_actions.push(IeAction::Navigate(entry.url));
        true
    }

    pub fn stop(&mut self) {
        self.loading = false;
        self.stop_count += 1;
        self.status_text = "Done".to_string();
        self.status_bar_hwnd.text = self.status_text.clone();
        self.pending_actions.push(IeAction::Stop);
    }

    pub fn refresh(&mut self, hard: bool) {
        self.loading = true;
        self.refresh_count += 1;
        if hard {
            self.hard_refresh_count += 1;
        }
        self.status_text = format!("Opening page {}...", self.current_url);
        self.status_bar_hwnd.text = self.status_text.clone();
        self.pending_actions.push(IeAction::Refresh { hard });
    }

    pub fn go_home(&mut self) {
        let home = self.home_page.clone();
        let title = if home == "about:blank" {
            "about:blank".to_string()
        } else {
            home.clone()
        };
        self.navigate(home, title);
    }

    fn sync_current_entry(&mut self, url: &str, title: &str) {
        self.current_url = url.to_string();
        self.current_title = title.to_string();
        self.address_bar_hwnd.text = url.to_string();
        self.frame_hwnd.text = format!("{} - Microsoft Internet Explorer", title);
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd += 0x100;
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);

        match res_id {
            IDD_OPEN_URL => {
                tree.set_dlg_item_text(IDC_OPEN_URL, self.current_url.clone());
            }
            IDD_INTERNET_OPTIONS => {
                tree.set_dlg_item_text(IDC_HOME_EDIT, self.home_page.clone());
                tree.set_dlg_item_text(IDC_HISTORY_DAYS_EDIT, self.history_days.to_string());
            }
            IDD_FIND_ON_PAGE => {
                tree.set_dlg_item_text(IDC_FIND_TEXT, self.find_query.clone());
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_FIND_WHOLE_WORD => c.checked = self.find_match_whole_word,
                        IDC_FIND_MATCH_CASE => c.checked = self.find_match_case,
                        IDC_FIND_DIR_UP => c.checked = !self.find_direction_down,
                        IDC_FIND_DIR_DOWN => c.checked = self.find_direction_down,
                        _ => {}
                    }
                }
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    /// Dispatches authentic IE 5/6 `WM_COMMAND` identifiers.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_GOTO_BACK => self.go_back(),
            IDM_GOTO_FORWARD => self.go_forward(),
            IDM_GOTO_HOME => {
                self.go_home();
                true
            }
            IDM_VIEW_STOP => {
                self.stop();
                true
            }
            IDM_VIEW_REFRESH => {
                self.refresh(false);
                true
            }
            IDM_VIEW_REFRESH_HARD => {
                self.refresh(true);
                true
            }
            IDM_FILE_NEW_WINDOW => {
                self.pending_actions.push(IeAction::NewWindow);
                true
            }
            IDM_FILE_OPEN => {
                self.open_dialog(IDD_OPEN_URL);
                true
            }
            IDM_FILE_PRINT => {
                self.pending_actions.push(IeAction::Print);
                true
            }
            IDM_FILE_WORK_OFFLINE => {
                self.work_offline = !self.work_offline;
                true
            }
            IDM_FILE_CLOSE => {
                self.closed = true;
                self.pending_actions.push(IeAction::CloseWindow);
                true
            }
            IDM_EDIT_FIND => {
                self.open_dialog(IDD_FIND_ON_PAGE);
                true
            }
            IDM_VIEW_TOOLBAR_STANDARD => {
                self.standard_buttons_visible = !self.standard_buttons_visible;
                self.toolbar_hwnd.visible = self.standard_buttons_visible;
                true
            }
            IDM_VIEW_TOOLBAR_ADDRESS => {
                self.address_bar_visible = !self.address_bar_visible;
                self.address_bar_hwnd.visible = self.address_bar_visible;
                true
            }
            IDM_VIEW_TOOLBAR_LINKS => {
                self.links_bar_visible = !self.links_bar_visible;
                true
            }
            IDM_VIEW_TOOLBAR_LOCK => {
                self.toolbars_locked = !self.toolbars_locked;
                true
            }
            IDM_VIEW_STATUS_BAR => {
                self.status_bar_visible = !self.status_bar_visible;
                self.status_bar_hwnd.visible = self.status_bar_visible;
                true
            }
            IDM_VIEW_EXPLORER_SEARCH => {
                self.toggle_explorer_bar(ExplorerBarMode::Search);
                true
            }
            IDM_VIEW_EXPLORER_FAVORITES => {
                self.toggle_explorer_bar(ExplorerBarMode::Favorites);
                true
            }
            IDM_VIEW_EXPLORER_HISTORY => {
                self.toggle_explorer_bar(ExplorerBarMode::History);
                true
            }
            IDM_VIEW_EXPLORER_FOLDERS => {
                self.toggle_explorer_bar(ExplorerBarMode::Folders);
                true
            }
            IDM_VIEW_TEXT_LARGEST => {
                self.text_size = TextSize::Largest;
                true
            }
            IDM_VIEW_TEXT_LARGER => {
                self.text_size = TextSize::Larger;
                true
            }
            IDM_VIEW_TEXT_MEDIUM => {
                self.text_size = TextSize::Medium;
                true
            }
            IDM_VIEW_TEXT_SMALLER => {
                self.text_size = TextSize::Smaller;
                true
            }
            IDM_VIEW_TEXT_SMALLEST => {
                self.text_size = TextSize::Smallest;
                true
            }
            IDM_VIEW_ENCODING_AUTO => {
                self.encoding = PageEncoding::AutoSelect;
                true
            }
            IDM_VIEW_ENCODING_WIN1252 => {
                self.encoding = PageEncoding::Windows1252;
                true
            }
            IDM_VIEW_ENCODING_UTF8 => {
                self.encoding = PageEncoding::Utf8;
                true
            }
            IDM_VIEW_SOURCE => {
                self.pending_actions.push(IeAction::ViewSource);
                true
            }
            IDM_VIEW_FULLSCREEN => {
                self.full_screen = !self.full_screen;
                true
            }
            IDM_FAVORITES_ADD => {
                if !self.favorites.iter().any(|f| f.url == self.current_url) {
                    self.favorites.push(FavoriteEntry {
                        title: self.current_title.clone(),
                        url: self.current_url.clone(),
                    });
                }
                true
            }
            IDM_FAVORITES_MSN => {
                self.navigate("http://www.msn.com/", "MSN.com");
                true
            }
            IDM_FAVORITES_RADIO => {
                self.navigate("http://windowsmedia.com/radiotuner/", "Radio Station Guide");
                true
            }
            IDM_TOOLS_INTERNET_OPTIONS => {
                self.open_dialog(IDD_INTERNET_OPTIONS);
                true
            }
            IDM_HELP_ABOUT => {
                self.open_dialog(IDD_ABOUT);
                true
            }
            _ => false,
        }
    }

    fn toggle_explorer_bar(&mut self, mode: ExplorerBarMode) {
        if self.explorer_bar == mode {
            self.explorer_bar = ExplorerBarMode::None;
        } else {
            self.explorer_bar = mode;
        }
    }

    /// `DlgProc` for `IDD_OPEN_URL` (4112).
    pub fn dialog_open_url_command(&mut self, ctrl_id: u32) -> Option<u32> {
        let dlg = self.active_dialog.as_mut()?;
        if dlg.dialog_res_id != IDD_OPEN_URL {
            return None;
        }
        match ctrl_id {
            IDC_OPEN_WEBFOLDER => {
                if let Some(chk) = dlg.children.iter_mut().find(|c| c.control_id == IDC_OPEN_WEBFOLDER) {
                    chk.checked = !chk.checked;
                }
                None
            }
            IDC_OPEN_BROWSE => {
                self.pending_actions.push(IeAction::BrowseLocalFile);
                None
            }
            IDOK => {
                let url = dlg
                    .get_dlg_item_text(IDC_OPEN_URL)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let web_folder = dlg
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_OPEN_WEBFOLDER)
                    .map(|c| c.checked)
                    .unwrap_or(false);
                self.last_dialog_result = Some(IDOK);
                self.active_dialog = None;
                if !url.is_empty() {
                    if web_folder {
                        self.pending_actions.push(IeAction::OpenUrlInWebFolder(url.clone()));
                    }
                    self.navigate(url.clone(), url);
                }
                Some(IDOK)
            }
            IDCANCEL => {
                self.last_dialog_result = Some(IDCANCEL);
                self.active_dialog = None;
                Some(IDCANCEL)
            }
            _ => None,
        }
    }

    /// `DlgProc` for `IDD_INTERNET_OPTIONS` (140).
    pub fn dialog_internet_options_command(&mut self, ctrl_id: u32) -> Option<u32> {
        let dlg = self.active_dialog.as_mut()?;
        if dlg.dialog_res_id != IDD_INTERNET_OPTIONS {
            return None;
        }
        match ctrl_id {
            IDC_HOME_USE_CURRENT => {
                let cur = self.current_url.clone();
                dlg.set_dlg_item_text(IDC_HOME_EDIT, cur);
                None
            }
            IDC_HOME_USE_DEFAULT => {
                let def = self.default_home_page.clone();
                dlg.set_dlg_item_text(IDC_HOME_EDIT, def);
                None
            }
            IDC_HOME_USE_BLANK => {
                dlg.set_dlg_item_text(IDC_HOME_EDIT, "about:blank");
                None
            }
            IDC_DELETE_COOKIES => {
                self.cookies_cleared += 1;
                self.pending_actions.push(IeAction::ClearCookies);
                None
            }
            IDC_DELETE_FILES => {
                self.temp_files_cleared += 1;
                self.pending_actions.push(IeAction::ClearTempFiles);
                None
            }
            IDC_CLEAR_HISTORY => {
                self.history_cleared += 1;
                self.travel_log.clear();
                self.travel_log
                    .navigate(self.current_url.clone(), self.current_title.clone());
                self.pending_actions.push(IeAction::ClearHistory);
                None
            }
            IDC_APPLY => {
                self.apply_internet_options();
                None
            }
            IDOK => {
                self.apply_internet_options();
                self.last_dialog_result = Some(IDOK);
                self.active_dialog = None;
                Some(IDOK)
            }
            IDCANCEL => {
                self.last_dialog_result = Some(IDCANCEL);
                self.active_dialog = None;
                Some(IDCANCEL)
            }
            _ => None,
        }
    }

    fn apply_internet_options(&mut self) {
        if let Some(dlg) = self.active_dialog.as_ref() {
            if let Some(home) = dlg.get_dlg_item_text(IDC_HOME_EDIT) {
                let trimmed = home.trim();
                if !trimmed.is_empty() {
                    self.home_page = trimmed.to_string();
                }
            }
            if let Some(days_str) = dlg.get_dlg_item_text(IDC_HISTORY_DAYS_EDIT) {
                if let Ok(days) = days_str.trim().parse::<u32>() {
                    self.history_days = days.min(999);
                }
            }
        }
    }

    /// `DlgProc` for `IDD_FIND_ON_PAGE` (2500).
    pub fn dialog_find_command(&mut self, ctrl_id: u32) -> Option<u32> {
        let dlg = self.active_dialog.as_mut()?;
        if dlg.dialog_res_id != IDD_FIND_ON_PAGE {
            return None;
        }
        match ctrl_id {
            IDC_FIND_WHOLE_WORD => {
                if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == IDC_FIND_WHOLE_WORD) {
                    c.checked = !c.checked;
                    self.find_match_whole_word = c.checked;
                }
                None
            }
            IDC_FIND_MATCH_CASE => {
                if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == IDC_FIND_MATCH_CASE) {
                    c.checked = !c.checked;
                    self.find_match_case = c.checked;
                }
                None
            }
            IDC_FIND_DIR_UP => {
                self.find_direction_down = false;
                for c in &mut dlg.children {
                    if c.control_id == IDC_FIND_DIR_UP {
                        c.checked = true;
                    } else if c.control_id == IDC_FIND_DIR_DOWN {
                        c.checked = false;
                    }
                }
                None
            }
            IDC_FIND_DIR_DOWN => {
                self.find_direction_down = true;
                for c in &mut dlg.children {
                    if c.control_id == IDC_FIND_DIR_UP {
                        c.checked = false;
                    } else if c.control_id == IDC_FIND_DIR_DOWN {
                        c.checked = true;
                    }
                }
                None
            }
            IDC_FIND_NEXT => {
                let query = dlg.get_dlg_item_text(IDC_FIND_TEXT).unwrap_or("").to_string();
                self.find_query = query;
                self.last_find_offset = self.find_next_in_page();
                None
            }
            IDCANCEL => {
                self.last_dialog_result = Some(IDCANCEL);
                self.active_dialog = None;
                Some(IDCANCEL)
            }
            _ => None,
        }
    }

    pub fn find_next_in_page(&self) -> Option<usize> {
        if self.find_query.is_empty() || self.page_text.is_empty() {
            return None;
        }
        let (haystack, needle) = if self.find_match_case {
            (self.page_text.clone(), self.find_query.clone())
        } else {
            (
                self.page_text.to_ascii_lowercase(),
                self.find_query.to_ascii_lowercase(),
            )
        };

        let is_word_boundary = |start: usize, len: usize| -> bool {
            if !self.find_match_whole_word {
                return true;
            }
            let bytes = haystack.as_bytes();
            let left_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
            let right = start + len;
            let right_ok = right >= bytes.len() || !bytes[right].is_ascii_alphanumeric();
            left_ok && right_ok
        };

        if self.find_direction_down {
            let mut start = self.last_find_offset.map(|o| o + 1).unwrap_or(0);
            while start <= haystack.len() {
                let Some(rel) = haystack[start..].find(&needle) else {
                    break;
                };
                let abs = start + rel;
                if is_word_boundary(abs, needle.len()) {
                    return Some(abs);
                }
                start = abs + 1;
            }
            None
        } else {
            let end = self.last_find_offset.unwrap_or(haystack.len());
            let mut slice_end = end.min(haystack.len());
            while slice_end >= needle.len() {
                let Some(pos) = haystack[..slice_end].rfind(&needle) else {
                    break;
                };
                if is_word_boundary(pos, needle.len()) {
                    return Some(pos);
                }
                if pos == 0 {
                    break;
                }
                slice_end = pos;
            }
            None
        }
    }

    /// `DlgProc` for `IDD_ABOUT` (300).
    pub fn dialog_about_command(&mut self, ctrl_id: u32) -> Option<u32> {
        let dlg = self.active_dialog.as_ref()?;
        if dlg.dialog_res_id != IDD_ABOUT {
            return None;
        }
        match ctrl_id {
            IDOK | IDCANCEL => {
                self.last_dialog_result = Some(ctrl_id);
                self.active_dialog = None;
                Some(ctrl_id)
            }
            _ => None,
        }
    }

    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        self.active_dialog
            .as_ref()
            .map(|d| d.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]))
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
    fn embedded_rsrc_counts_and_top_level_menus() {
        assert_eq!(PE_FILE_NAME, "iexplore.exe");
        assert_eq!(PE_IMAGE_BYTES, 91_136);
        assert_eq!(PE_ENTRY_RVA, 0x1EE6);

        assert_eq!(ALL_DIALOGS.len(), 4);
        assert_eq!(DLG_OPEN_URL.controls.len(), 8);
        assert_eq!(DLG_INTERNET_OPTIONS.controls.len(), 25);
        assert_eq!(DLG_FIND_ON_PAGE.controls.len(), 9);
        assert_eq!(DLG_ABOUT.controls.len(), 6);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 48);

        assert_eq!(ALL_MENUS.len(), 2);
        let top_labels: Vec<&str> = MENU_MAIN.iter().map(|m| m.text).collect();
        assert_eq!(
            top_labels,
            vec!["&File", "&Edit", "&View", "F&avorites", "&Tools", "&Help"]
        );
        assert_eq!(count_menu_items(MENU_MAIN), 102);
        assert_eq!(count_menu_items(MENU_CONTEXT_PAGE), 25);

        assert_eq!(ACCEL_MAIN.len(), 29);
        assert_eq!(STRING_TABLE.len(), 20);
        assert_eq!(load_string(702), Some("Internet Explorer"));
        assert_eq!(load_string(12000), Some("Microsoft Internet Explorer"));
    }

    #[test]
    fn dlgtemplate_hwnd_order_and_dlu_mapping() {
        let mut ie = Win2kIeRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = ie.open_dialog(spec.res_id).expect("dialog opens");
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
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn ctravellog_and_navigation_commands() {
        let mut ie = Win2kIeRecomp::default();
        assert_eq!(ie.travel_log.len(), 1);
        assert!(!ie.travel_log.can_go_back());
        assert!(!ie.travel_log.can_go_forward());

        ie.navigate("http://example.com/", "Example Domain");
        ie.finish_load("Welcome to Example Domain. Example text here.");
        ie.navigate("http://example.com/about", "About Example");
        assert_eq!(ie.travel_log.len(), 3);
        assert!(ie.travel_log.can_go_back());
        assert!(!ie.travel_log.can_go_forward());

        // Back via WM_COMMAND
        assert!(ie.wm_command(IDM_GOTO_BACK));
        assert_eq!(ie.current_url, "http://example.com/");
        assert!(ie.travel_log.can_go_back());
        assert!(ie.travel_log.can_go_forward());

        // Forward via WM_COMMAND
        assert!(ie.wm_command(IDM_GOTO_FORWARD));
        assert_eq!(ie.current_url, "http://example.com/about");
        assert!(!ie.travel_log.can_go_forward());

        // Stop & Refresh & Hard Refresh
        assert!(ie.wm_command(IDM_VIEW_STOP));
        assert!(!ie.loading);
        assert_eq!(ie.stop_count, 1);

        assert!(ie.wm_command(IDM_VIEW_REFRESH));
        assert!(ie.loading);
        assert_eq!(ie.refresh_count, 1);
        assert_eq!(ie.hard_refresh_count, 0);

        assert!(ie.wm_command(IDM_VIEW_REFRESH_HARD));
        assert_eq!(ie.refresh_count, 2);
        assert_eq!(ie.hard_refresh_count, 1);

        // Back then new navigation truncates forward stack
        assert!(ie.wm_command(IDM_GOTO_BACK));
        assert_eq!(ie.travel_log.forward_entries().len(), 1);
        ie.navigate("http://example.org/", "Example Org");
        assert_eq!(ie.travel_log.forward_entries().len(), 0);
        assert_eq!(ie.travel_log.len(), 3);

        // Home command
        assert!(ie.wm_command(IDM_GOTO_HOME));
        assert_eq!(ie.current_url, ie.home_page);
    }

    #[test]
    fn open_url_internet_options_find_and_about_dialogs() {
        let mut ie = Win2kIeRecomp::default();

        // Open URL dialog (4112)
        assert!(ie.wm_command(IDM_FILE_OPEN));
        assert_eq!(ie.active_dialog().unwrap().dialog_res_id, IDD_OPEN_URL);
        ie.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_OPEN_URL, "http://www.w3.org/");
        assert_eq!(ie.dialog_open_url_command(IDC_OPEN_WEBFOLDER), None);
        assert_eq!(ie.dialog_open_url_command(IDOK), Some(IDOK));
        assert_eq!(ie.current_url, "http://www.w3.org/");
        assert!(ie.active_dialog().is_none());

        // Internet Options dialog (140)
        assert!(ie.wm_command(IDM_TOOLS_INTERNET_OPTIONS));
        assert_eq!(ie.active_dialog().unwrap().dialog_res_id, IDD_INTERNET_OPTIONS);
        assert_eq!(ie.dialog_internet_options_command(IDC_HOME_USE_CURRENT), None);
        assert_eq!(
            ie.active_dialog().unwrap().get_dlg_item_text(IDC_HOME_EDIT),
            Some("http://www.w3.org/")
        );
        assert_eq!(ie.dialog_internet_options_command(IDC_DELETE_COOKIES), None);
        assert_eq!(ie.dialog_internet_options_command(IDC_DELETE_FILES), None);
        assert_eq!(ie.dialog_internet_options_command(IDC_CLEAR_HISTORY), None);
        assert_eq!(ie.cookies_cleared, 1);
        assert_eq!(ie.temp_files_cleared, 1);
        assert_eq!(ie.history_cleared, 1);
        assert_eq!(ie.travel_log.len(), 1);
        ie.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_HISTORY_DAYS_EDIT, "30");
        assert_eq!(ie.dialog_internet_options_command(IDOK), Some(IDOK));
        assert_eq!(ie.home_page, "http://www.w3.org/");
        assert_eq!(ie.history_days, 30);

        // Find on Page dialog (2500)
        ie.finish_load("Hello World! hello again, world.");
        assert!(ie.wm_command(IDM_EDIT_FIND));
        assert_eq!(ie.active_dialog().unwrap().dialog_res_id, IDD_FIND_ON_PAGE);
        ie.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FIND_TEXT, "hello");
        assert_eq!(ie.dialog_find_command(IDC_FIND_NEXT), None);
        assert_eq!(ie.last_find_offset, Some(0));
        assert_eq!(ie.dialog_find_command(IDC_FIND_NEXT), None);
        assert_eq!(ie.last_find_offset, Some(13));
        // Switch direction Up
        assert_eq!(ie.dialog_find_command(IDC_FIND_DIR_UP), None);
        assert_eq!(ie.dialog_find_command(IDC_FIND_NEXT), None);
        assert_eq!(ie.last_find_offset, Some(0));
        // Render active dialog RGBA
        let rgba = ie.render_active_dialog_rgba32(400, 140).expect("renders");
        assert_eq!(rgba.len(), 400 * 140 * 4);
        assert_eq!(ie.dialog_find_command(IDCANCEL), Some(IDCANCEL));
        assert!(ie.active_dialog().is_none());

        // About dialog (300)
        assert!(ie.wm_command(IDM_HELP_ABOUT));
        assert_eq!(ie.active_dialog().unwrap().dialog_res_id, IDD_ABOUT);
        assert_eq!(ie.dialog_about_command(IDOK), Some(IDOK));
        assert!(ie.active_dialog().is_none());
    }

    #[test]
    fn accelerators_and_view_commands() {
        let mut ie = Win2kIeRecomp::default();

        assert_eq!(
            ie.translate_accelerator(FVIRTKEY | FCONTROL | FNOINVERT, 0x004F),
            Some(IDM_FILE_OPEN as u16)
        );
        assert_eq!(
            ie.translate_accelerator(FVIRTKEY | FCONTROL | FNOINVERT, 0x0046),
            Some(IDM_EDIT_FIND as u16)
        );
        assert_eq!(
            ie.translate_accelerator(FVIRTKEY | FALT | FNOINVERT, 0x0025),
            Some(IDM_GOTO_BACK as u16)
        );
        assert_eq!(
            ie.translate_accelerator(FVIRTKEY | FALT | FNOINVERT, 0x0027),
            Some(IDM_GOTO_FORWARD as u16)
        );
        assert_eq!(
            ie.translate_accelerator(FVIRTKEY | FALT | FNOINVERT, 0x0024),
            Some(IDM_GOTO_HOME as u16)
        );
        assert_eq!(
            ie.translate_accelerator(FVIRTKEY | FNOINVERT, 0x001B),
            Some(IDM_VIEW_STOP as u16)
        );
        assert_eq!(
            ie.translate_accelerator(FVIRTKEY | FNOINVERT, 0x0074),
            Some(IDM_VIEW_REFRESH as u16)
        );
        assert_eq!(
            ie.translate_accelerator(FVIRTKEY | FNOINVERT, 0x007A),
            Some(IDM_VIEW_FULLSCREEN as u16)
        );

        assert!(ie.wm_command(IDM_VIEW_EXPLORER_FAVORITES));
        assert_eq!(ie.explorer_bar, ExplorerBarMode::Favorites);
        assert!(ie.wm_command(IDM_VIEW_EXPLORER_FAVORITES));
        assert_eq!(ie.explorer_bar, ExplorerBarMode::None);

        assert!(ie.wm_command(IDM_VIEW_TEXT_LARGER));
        assert_eq!(ie.text_size, TextSize::Larger);
        assert!(ie.wm_command(IDM_VIEW_ENCODING_UTF8));
        assert_eq!(ie.encoding, PageEncoding::Utf8);
        assert!(ie.wm_command(IDM_FILE_WORK_OFFLINE));
        assert!(ie.work_offline);
        assert!(ie.wm_command(IDM_VIEW_FULLSCREEN));
        assert!(ie.full_screen);
        assert!(ie.wm_command(IDM_VIEW_STATUS_BAR));
        assert!(!ie.status_bar_visible);
        assert!(!ie.status_bar_hwnd.visible);
    }
}
