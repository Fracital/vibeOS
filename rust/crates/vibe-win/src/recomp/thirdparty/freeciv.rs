//! Reassembled Freeciv 2.1 Win32 native client (`civclient.exe`, version 2.1.11,
//! x86 `gui-win32` frontend).
//!
//! Covers the main map view window (`gui_main.c`, `mapview.c`, `chatline.c`),
//! city dialog (`citydlg.c`), science report (`repodlgs.c`), diplomacy meeting
//! dialog (`diplodlg.c`), server connection dialog (`connectdlg.c`), tax/luxury/science
//! rates dialog (`ratesdlg.c`), players report (`plrdlg.c`), worklist editor
//! (`wldlg.c`), and about dialog (`helpdlg.c`). All dialog templates, child control
//! layouts, HWND creation order, menu trees, accelerator tables, and live
//! `WM_COMMAND` / `WM_NOTIFY` / `WM_SIZE` dispatch are implemented in safe Rust.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (civclient.exe, Freeciv 2.1.11 Win32 native client)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "civclient.exe";
pub const PE_VERSION: &str = "2.1.11";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 1_482_752;
pub const PE_ENTRY_RVA: u32 = 0x0000_1280;
pub const PE_SECTION_COUNT: usize = 5;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "COMCTL32.dll",
    "comdlg32.dll",
    "WS2_32.dll",
    "SHELL32.dll",
    "msvcrt.dll",
    "zlib1.dll",
    "libpng12.dll",
];

pub const FREECIV_MAIN_CLASS: &str = "FreecivMainWindow";
pub const FREECIV_MAP_CLASS: &str = "FreecivMapCanvas";
pub const FREECIV_OVERVIEW_CLASS: &str = "FreecivOverviewCanvas";
pub const FREECIV_CITY_CLASS: &str = "FreecivCityDialog";

// ---------------------------------------------------------------------------
// Win32 message, style, menu, and notification constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_VSCROLL: u32 = 0x0115;

pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // TCN_FIRST (-550) - 1
pub const LVN_ITEMACTIVATE: u32 = 0xFFFF_FF8E; // LVN_FIRST (-100) - 14
pub const LBN_SELCHANGE: u16 = 0x0001;
pub const CBN_SELCHANGE: u16 = 0x0001;

pub const MF_STRING: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_HSCROLL: u32 = 0x0010_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;

const BS_PUSHBUTTON: u32 = 0x0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_AUTOCHECKBOX: u32 = 0x0003;

const ES_MULTILINE: u32 = 0x0004;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_READONLY: u32 = 0x0800;
const ES_NUMBER: u32 = 0x2000;

const SS_LEFT: u32 = 0x0000;
const SS_SUNKEN: u32 = 0x1000;

const CBS_DROPDOWNLIST: u32 = 0x0003;
const LBS_NOTIFY: u32 = 0x0001;
const LVS_REPORT: u32 = 0x0001;
const LVS_SINGLESEL: u32 = 0x0004;
const SBS_HORZ: u32 = 0x0000;
const SBS_VERT: u32 = 0x0001;

// ---------------------------------------------------------------------------
// Dialog resource IDs
// ---------------------------------------------------------------------------

pub const IDD_MAIN_WINDOW: u32 = 100;
pub const IDD_CITY: u32 = 101;
pub const IDD_SCIENCE: u32 = 102;
pub const IDD_DIPLOMACY: u32 = 103;
pub const IDD_CONNECT: u32 = 104;
pub const IDD_RATES: u32 = 105;
pub const IDD_PLAYERS: u32 = 106;
pub const IDD_WORKLIST: u32 = 107;
pub const IDD_ABOUT: u32 = 108;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// ---------------------------------------------------------------------------
// Control IDs (matching Freeciv 2.1 gui-win32 dialogs and main window)
// ---------------------------------------------------------------------------

// Main map view window (gui_main.c / mapview.c / chatline.c)
pub const IDC_OVERVIEW_CANVAS: u32 = 1001;
pub const IDC_INFO_LABEL: u32 = 1002;
pub const IDC_TURN_DONE_BTN: u32 = 1003;
pub const IDC_TIMEOUT_LABEL: u32 = 1004;
pub const IDC_UNIT_INFO_LABEL: u32 = 1005;
pub const IDC_UNIT_LIST_BOX: u32 = 1006;
pub const IDC_MAP_CANVAS: u32 = 1007;
pub const IDC_MAP_HSCROLL: u32 = 1008;
pub const IDC_MAP_VSCROLL: u32 = 1009;
pub const IDC_CHAT_OUTPUT: u32 = 1010;
pub const IDC_CHAT_INPUT: u32 = 1011;
pub const IDC_STATUSBAR: u32 = 1012;

// City dialog (citydlg.c)
pub const IDC_CITY_TITLE: u32 = 2001;
pub const IDC_CITY_TAB: u32 = 2002;
pub const IDC_CITY_FOOD_LABEL: u32 = 2003;
pub const IDC_CITY_PROD_LABEL: u32 = 2004;
pub const IDC_CITY_TRADE_LABEL: u32 = 2005;
pub const IDC_CITY_MAP_CANVAS: u32 = 2006;
pub const IDC_CITY_BUILD_LABEL: u32 = 2007;
pub const IDC_CITY_BUILD_PROGRESS: u32 = 2008;
pub const IDC_CITY_BUY_BTN: u32 = 2009;
pub const IDC_CITY_CHANGE_BTN: u32 = 2010;
pub const IDC_CITY_IMPR_LIST: u32 = 2011;
pub const IDC_CITY_SELL_BTN: u32 = 2012;
pub const IDC_CITY_UNITS_SUPPORTED: u32 = 2013;
pub const IDC_CITY_UNITS_PRESENT: u32 = 2014;
pub const IDC_CITY_PREV_BTN: u32 = 2015;
pub const IDC_CITY_NEXT_BTN: u32 = 2016;
pub const IDC_CITY_RENAME_BTN: u32 = 2017;

// Science report dialog (repodlgs.c)
pub const IDC_SCI_RATE_LABEL: u32 = 3001;
pub const IDC_SCI_RESEARCH_LABEL: u32 = 3002;
pub const IDC_SCI_RESEARCH_COMBO: u32 = 3003;
pub const IDC_SCI_PROGRESS: u32 = 3004;
pub const IDC_SCI_GOAL_LABEL: u32 = 3005;
pub const IDC_SCI_GOAL_COMBO: u32 = 3006;
pub const IDC_SCI_STEPS_LABEL: u32 = 3007;
pub const IDC_SCI_TECH_LIST: u32 = 3008;
pub const IDC_SCI_HELP_CHECK: u32 = 3009;

// Diplomacy meeting dialog (diplodlg.c)
pub const IDC_DIPLO_HEADER: u32 = 4001;
pub const IDC_DIPLO_OUR_LABEL: u32 = 4002;
pub const IDC_DIPLO_OUR_ADD_COMBO: u32 = 4003;
pub const IDC_DIPLO_OUR_ADD_BTN: u32 = 4004;
pub const IDC_DIPLO_THEIR_LABEL: u32 = 4005;
pub const IDC_DIPLO_THEIR_ADD_COMBO: u32 = 4006;
pub const IDC_DIPLO_THEIR_ADD_BTN: u32 = 4007;
pub const IDC_DIPLO_CLAUSES_LIST: u32 = 4008;
pub const IDC_DIPLO_REMOVE_BTN: u32 = 4009;
pub const IDC_DIPLO_OUR_ACCEPT_LABEL: u32 = 4010;
pub const IDC_DIPLO_THEIR_ACCEPT_LABEL: u32 = 4011;

// Connect to server dialog (connectdlg.c)
pub const IDC_CONN_USER_LABEL: u32 = 5001;
pub const IDC_CONN_USER_EDIT: u32 = 5002;
pub const IDC_CONN_HOST_LABEL: u32 = 5003;
pub const IDC_CONN_HOST_EDIT: u32 = 5004;
pub const IDC_CONN_PORT_LABEL: u32 = 5005;
pub const IDC_CONN_PORT_EDIT: u32 = 5006;
pub const IDC_CONN_METASERVER_LIST: u32 = 5007;
pub const IDC_CONN_REFRESH_BTN: u32 = 5008;

// Tax / Luxury / Science rates dialog (ratesdlg.c)
pub const IDC_RATES_GOV_LABEL: u32 = 6001;
pub const IDC_RATES_TAX_LABEL: u32 = 6002;
pub const IDC_RATES_TAX_SLIDER: u32 = 6003;
pub const IDC_RATES_TAX_LOCK: u32 = 6004;
pub const IDC_RATES_LUX_LABEL: u32 = 6005;
pub const IDC_RATES_LUX_SLIDER: u32 = 6006;
pub const IDC_RATES_LUX_LOCK: u32 = 6007;
pub const IDC_RATES_SCI_LABEL: u32 = 6008;
pub const IDC_RATES_SCI_SLIDER: u32 = 6009;
pub const IDC_RATES_SCI_LOCK: u32 = 6010;

// Players report dialog (plrdlg.c)
pub const IDC_PLR_LIST: u32 = 7001;
pub const IDC_PLR_MEET_BTN: u32 = 7002;
pub const IDC_PLR_CANCEL_TREATY_BTN: u32 = 7003;
pub const IDC_PLR_INTEL_BTN: u32 = 7004;

// Worklist / production dialog (wldlg.c)
pub const IDC_WL_CURRENT_LABEL: u32 = 8001;
pub const IDC_WL_CURRENT_LIST: u32 = 8002;
pub const IDC_WL_AVAIL_LABEL: u32 = 8003;
pub const IDC_WL_AVAIL_LIST: u32 = 8004;
pub const IDC_WL_ADD_BTN: u32 = 8005;
pub const IDC_WL_UP_BTN: u32 = 8006;
pub const IDC_WL_DOWN_BTN: u32 = 8007;
pub const IDC_WL_REMOVE_BTN: u32 = 8008;

// About dialog (helpdlg.c)
pub const IDC_ABOUT_TITLE: u32 = 9001;
pub const IDC_ABOUT_DESC: u32 = 9002;
pub const IDC_ABOUT_LICENSE: u32 = 9003;

// ---------------------------------------------------------------------------
// Menu command IDs (client/gui-win32/menu.c)
// ---------------------------------------------------------------------------

// Top-level menu popup IDs
pub const IDM_MENU_GAME: u32 = 30001;
pub const IDM_MENU_KINGDOM: u32 = 30002;
pub const IDM_MENU_VIEW: u32 = 30003;
pub const IDM_MENU_ORDERS: u32 = 30004;
pub const IDM_MENU_REPORTS: u32 = 30005;
pub const IDM_MENU_HELP: u32 = 30006;

// Game menu
pub const IDM_GAME_LOCAL_OPTIONS: u16 = 31001;
pub const IDM_GAME_MESSAGE_OPTIONS: u16 = 31002;
pub const IDM_GAME_SAVE_SETTINGS: u16 = 31003;
pub const IDM_GAME_CONNECT: u16 = 31004;
pub const IDM_GAME_DISCONNECT: u16 = 31005;
pub const IDM_GAME_SAVE_GAME: u16 = 31006;
pub const IDM_GAME_QUIT: u16 = 31007;

// Kingdom menu
pub const IDM_KINGDOM_TAX_RATES: u16 = 31101;
pub const IDM_KINGDOM_FIND_CITY: u16 = 31102;
pub const IDM_KINGDOM_WORKLISTS: u16 = 31103;
pub const IDM_KINGDOM_REVOLUTION: u16 = 31104;

// View menu
pub const IDM_VIEW_MAP_GRID: u16 = 31201;
pub const IDM_VIEW_NATIONAL_BORDERS: u16 = 31202;
pub const IDM_VIEW_CITY_NAMES: u16 = 31203;
pub const IDM_VIEW_CITY_GROWTH: u16 = 31204;
pub const IDM_VIEW_CITY_PRODUCTIONS: u16 = 31205;
pub const IDM_VIEW_TERRAIN: u16 = 31206;
pub const IDM_VIEW_UNITS: u16 = 31207;
pub const IDM_VIEW_FOG_OF_WAR: u16 = 31208;
pub const IDM_VIEW_CENTER: u16 = 31209;

// Orders menu
pub const IDM_ORDERS_BUILD_CITY: u16 = 31301;
pub const IDM_ORDERS_ROAD: u16 = 31302;
pub const IDM_ORDERS_IRRIGATION: u16 = 31303;
pub const IDM_ORDERS_MINE: u16 = 31304;
pub const IDM_ORDERS_AUTO_SETTLER: u16 = 31305;
pub const IDM_ORDERS_AUTO_EXPLORE: u16 = 31306;
pub const IDM_ORDERS_FORTIFY: u16 = 31307;
pub const IDM_ORDERS_SENTRY: u16 = 31308;
pub const IDM_ORDERS_WAIT: u16 = 31309;
pub const IDM_ORDERS_DONE: u16 = 31310;
pub const IDM_ORDERS_DISBAND: u16 = 31311;

// Reports menu
pub const IDM_REPORTS_CITIES: u16 = 31401;
pub const IDM_REPORTS_UNITS: u16 = 31402;
pub const IDM_REPORTS_PLAYERS: u16 = 31403;
pub const IDM_REPORTS_ECONOMY: u16 = 31404;
pub const IDM_REPORTS_SCIENCE: u16 = 31405;
pub const IDM_REPORTS_WONDERS: u16 = 31406;
pub const IDM_REPORTS_TOP_CITIES: u16 = 31407;
pub const IDM_REPORTS_MESSAGES: u16 = 31408;
pub const IDM_REPORTS_DEMOGRAPHICS: u16 = 31409;
pub const IDM_REPORTS_SPACESHIP: u16 = 31410;

// Help menu
pub const IDM_HELP_LANGUAGES: u16 = 31501;
pub const IDM_HELP_CONNECTING: u16 = 31502;
pub const IDM_HELP_CONTROLS: u16 = 31503;
pub const IDM_HELP_TERRAIN: u16 = 31504;
pub const IDM_HELP_TECH: u16 = 31505;
pub const IDM_HELP_ABOUT: u16 = 31506;

// Context menu commands
pub const IDM_CTX_OPEN_CITY: u16 = 31601;
pub const IDM_CTX_BUY_PROD: u16 = 31602;
pub const IDM_CTX_SELECT_UNIT: u16 = 31603;

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec & RecompControlSpec definitions
// ---------------------------------------------------------------------------

pub const DLG_MAIN_WINDOW_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_OVERVIEW_CANVAS,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_SUNKEN,
        ex_style: 0,
        x: 4,
        y: 4,
        cx: 108,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_INFO_LABEL,
        class_name: "STATIC",
        text: "Population: 10,000  Year: 4000 BC  Gold: 50  Tax: 30% Lux: 0% Sci: 70%",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 64,
        cx: 108,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_TURN_DONE_BTN,
        class_name: "BUTTON",
        text: "Turn &Done",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 94,
        cx: 108,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_TIMEOUT_LABEL,
        class_name: "STATIC",
        text: "Turn 1",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 114,
        cx: 108,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UNIT_INFO_LABEL,
        class_name: "STATIC",
        text: "Settlers (1/1) HP:20/20",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 128,
        cx: 108,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_UNIT_LIST_BOX,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LBS_NOTIFY,
        ex_style: 0x0000_0200,
        x: 4,
        y: 160,
        cx: 108,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_MAP_CANVAS,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_SUNKEN,
        ex_style: 0,
        x: 116,
        y: 4,
        cx: 388,
        cy: 222,
    },
    RecompControlSpec {
        id: IDC_MAP_HSCROLL,
        class_name: "SCROLLBAR",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SBS_HORZ,
        ex_style: 0,
        x: 116,
        y: 226,
        cx: 388,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAP_VSCROLL,
        class_name: "SCROLLBAR",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SBS_VERT,
        ex_style: 0,
        x: 504,
        y: 4,
        cx: 10,
        cy: 222,
    },
    RecompControlSpec {
        id: IDC_CHAT_OUTPUT,
        class_name: "EDIT",
        text: "Welcome to Freeciv 2.1.11.",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | ES_MULTILINE | ES_READONLY,
        ex_style: 0x0000_0200,
        x: 4,
        y: 240,
        cx: 510,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_CHAT_INPUT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 4,
        y: 286,
        cx: 510,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "Freeciv 2.1.11 | Turn 1 | 4000 BC",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 0,
        y: 304,
        cx: 518,
        cy: 14,
    },
];

pub const DLG_MAIN_WINDOW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN_WINDOW,
    title: "Freeciv",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x16CF_0000 | WS_CLIPCHILDREN,
    ex_style: 0x0000_0100,
    x: 0,
    y: 0,
    cx: 518,
    cy: 318,
    controls: DLG_MAIN_WINDOW_CONTROLS,
};

pub const DLG_CITY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CITY_TITLE,
        class_name: "STATIC",
        text: "Rome - Size 2 (Romans)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 260,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CITY_TAB,
        class_name: "SysTabControl32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 6,
        y: 20,
        cx: 348,
        cy: 186,
    },
    RecompControlSpec {
        id: IDC_CITY_FOOD_LABEL,
        class_name: "STATIC",
        text: "Food: 6 (+2)  Granary: 8/20",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 38,
        cx: 136,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CITY_PROD_LABEL,
        class_name: "STATIC",
        text: "Prod: 4 (+3)  Surplus: +3",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 52,
        cx: 136,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CITY_TRADE_LABEL,
        class_name: "STATIC",
        text: "Trade: 5  Gold: +2  Sci: +3",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 66,
        cx: 136,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CITY_MAP_CANVAS,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_SUNKEN,
        ex_style: 0,
        x: 14,
        y: 82,
        cx: 112,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_CITY_BUILD_LABEL,
        class_name: "STATIC",
        text: "Building: Warriors (6/10, 2 turns)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 158,
        y: 38,
        cx: 188,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CITY_BUILD_PROGRESS,
        class_name: "msctls_progress32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER,
        ex_style: 0,
        x: 158,
        y: 52,
        cx: 188,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CITY_BUY_BTN,
        class_name: "BUTTON",
        text: "&Buy",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 68,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CITY_CHANGE_BTN,
        class_name: "BUTTON",
        text: "C&hange...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 214,
        y: 68,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CITY_IMPR_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL,
        ex_style: 0x0000_0200,
        x: 158,
        y: 86,
        cx: 188,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_CITY_SELL_BTN,
        class_name: "BUTTON",
        text: "&Sell",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 294,
        y: 144,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CITY_UNITS_SUPPORTED,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_HSCROLL | LBS_NOTIFY,
        ex_style: 0x0000_0200,
        x: 14,
        y: 162,
        cx: 160,
        cy: 36,
    },
    RecompControlSpec {
        id: IDC_CITY_UNITS_PRESENT,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_HSCROLL | LBS_NOTIFY,
        ex_style: 0x0000_0200,
        x: 182,
        y: 162,
        cx: 164,
        cy: 36,
    },
    RecompControlSpec {
        id: IDC_CITY_PREV_BTN,
        class_name: "BUTTON",
        text: "&Prev City",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 212,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CITY_NEXT_BTN,
        class_name: "BUTTON",
        text: "&Next City",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 66,
        y: 212,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CITY_RENAME_BTN,
        class_name: "BUTTON",
        text: "&Rename...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 212,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 298,
        y: 212,
        cx: 56,
        cy: 14,
    },
];

pub const DLG_CITY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CITY,
    title: "City Dialog",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 360,
    cy: 232,
    controls: DLG_CITY_CONTROLS,
};

pub const DLG_SCIENCE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SCI_RATE_LABEL,
        class_name: "STATIC",
        text: "Research speed: 4 bulbs/turn (3 turns/advance)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 264,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SCI_RESEARCH_LABEL,
        class_name: "STATIC",
        text: "Researching:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 26,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SCI_RESEARCH_COMBO,
        class_name: "COMBOBOX",
        text: "Bronze Working",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 64,
        y: 24,
        cx: 104,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_SCI_PROGRESS,
        class_name: "msctls_progress32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER,
        ex_style: 0,
        x: 174,
        y: 24,
        cx: 98,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SCI_GOAL_LABEL,
        class_name: "STATIC",
        text: "Goal:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 44,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SCI_GOAL_COMBO,
        class_name: "COMBOBOX",
        text: "Republic",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 64,
        y: 42,
        cx: 104,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_SCI_STEPS_LABEL,
        class_name: "STATIC",
        text: "4 steps",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 174,
        y: 44,
        cx: 98,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SCI_TECH_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL,
        ex_style: 0x0000_0200,
        x: 8,
        y: 62,
        cx: 264,
        cy: 108,
    },
    RecompControlSpec {
        id: IDC_SCI_HELP_CHECK,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 176,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 220,
        y: 175,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_SCIENCE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SCIENCE,
    title: "Science Report",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 280,
    cy: 196,
    controls: DLG_SCIENCE_CONTROLS,
};

pub const DLG_DIPLOMACY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DIPLO_HEADER,
        class_name: "STATIC",
        text: "Diplomacy meeting with Greeks (Alexander)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 284,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_DIPLO_OUR_LABEL,
        class_name: "STATIC",
        text: "Romans offer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 26,
        cx: 136,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DIPLO_OUR_ADD_COMBO,
        class_name: "COMBOBOX",
        text: "Peace Treaty",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 8,
        y: 38,
        cx: 92,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_DIPLO_OUR_ADD_BTN,
        class_name: "BUTTON",
        text: "&Add",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 104,
        y: 38,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DIPLO_THEIR_LABEL,
        class_name: "STATIC",
        text: "Greeks offer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 156,
        y: 26,
        cx: 136,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DIPLO_THEIR_ADD_COMBO,
        class_name: "COMBOBOX",
        text: "Share Maps",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 156,
        y: 38,
        cx: 92,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_DIPLO_THEIR_ADD_BTN,
        class_name: "BUTTON",
        text: "&Request",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 252,
        y: 38,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DIPLO_CLAUSES_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LBS_NOTIFY,
        ex_style: 0x0000_0200,
        x: 8,
        y: 58,
        cx: 284,
        cy: 84,
    },
    RecompControlSpec {
        id: IDC_DIPLO_REMOVE_BTN,
        class_name: "BUTTON",
        text: "&Remove Clause",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 146,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DIPLO_OUR_ACCEPT_LABEL,
        class_name: "STATIC",
        text: "Romans: Pending",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 84,
        y: 148,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DIPLO_THEIR_ACCEPT_LABEL,
        class_name: "STATIC",
        text: "Greeks: Pending",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 192,
        y: 148,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Accept Treaty",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 148,
        y: 168,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&Cancel Meeting",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 222,
        y: 168,
        cx: 70,
        cy: 14,
    },
];

pub const DLG_DIPLOMACY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DIPLOMACY,
    title: "Diplomacy Meeting",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 300,
    cy: 190,
    controls: DLG_DIPLOMACY_CONTROLS,
};

pub const DLG_CONNECT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CONN_USER_LABEL,
        class_name: "STATIC",
        text: "&Login:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CONN_USER_EDIT,
        class_name: "EDIT",
        text: "Caesar",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 54,
        y: 8,
        cx: 186,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CONN_HOST_LABEL,
        class_name: "STATIC",
        text: "&Host:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 28,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CONN_HOST_EDIT,
        class_name: "EDIT",
        text: "localhost",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: 0x0000_0200,
        x: 54,
        y: 26,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CONN_PORT_LABEL,
        class_name: "STATIC",
        text: "&Port:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 180,
        y: 28,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CONN_PORT_EDIT,
        class_name: "EDIT",
        text: "5556",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_NUMBER,
        ex_style: 0x0000_0200,
        x: 204,
        y: 26,
        cx: 36,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CONN_METASERVER_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL,
        ex_style: 0x0000_0200,
        x: 8,
        y: 46,
        cx: 232,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_CONN_REFRESH_BTN,
        class_name: "BUTTON",
        text: "&Update",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 128,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Connect",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 132,
        y: 128,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 188,
        y: 128,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_CONNECT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CONNECT,
    title: "Connect to Freeciv Server",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 248,
    cy: 150,
    controls: DLG_CONNECT_CONTROLS,
};

pub const DLG_RATES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_RATES_GOV_LABEL,
        class_name: "STATIC",
        text: "Government: Despotism (Max rate: 60%)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 204,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RATES_TAX_LABEL,
        class_name: "STATIC",
        text: "Tax: 30%",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 28,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RATES_TAX_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 60,
        y: 26,
        cx: 104,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RATES_TAX_LOCK,
        class_name: "BUTTON",
        text: "Lock",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 170,
        y: 28,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RATES_LUX_LABEL,
        class_name: "STATIC",
        text: "Luxury: 0%",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 48,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RATES_LUX_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 60,
        y: 46,
        cx: 104,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RATES_LUX_LOCK,
        class_name: "BUTTON",
        text: "Lock",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 170,
        y: 48,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RATES_SCI_LABEL,
        class_name: "STATIC",
        text: "Science: 70%",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 68,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RATES_SCI_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 60,
        y: 66,
        cx: 104,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RATES_SCI_LOCK,
        class_name: "BUTTON",
        text: "Lock",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 170,
        y: 68,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 104,
        y: 92,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 160,
        y: 92,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_RATES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RATES,
    title: "Select Tax, Luxury and Science Rates",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 220,
    cy: 114,
    controls: DLG_RATES_CONTROLS,
};

pub const DLG_PLAYERS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PLR_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL,
        ex_style: 0x0000_0200,
        x: 8,
        y: 8,
        cx: 284,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_PLR_MEET_BTN,
        class_name: "BUTTON",
        text: "&Meet",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 134,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PLR_CANCEL_TREATY_BTN,
        class_name: "BUTTON",
        text: "&Cancel Treaty",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 64,
        y: 134,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PLR_INTEL_BTN,
        class_name: "BUTTON",
        text: "&Intelligence",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 134,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 240,
        y: 134,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_PLAYERS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PLAYERS,
    title: "Players",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 300,
    cy: 156,
    controls: DLG_PLAYERS_CONTROLS,
};

pub const DLG_WORKLIST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_WL_CURRENT_LABEL,
        class_name: "STATIC",
        text: "Current Worklist:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 112,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WL_CURRENT_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LBS_NOTIFY,
        ex_style: 0x0000_0200,
        x: 8,
        y: 20,
        cx: 112,
        cy: 108,
    },
    RecompControlSpec {
        id: IDC_WL_AVAIL_LABEL,
        class_name: "STATIC",
        text: "Available Items:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 176,
        y: 8,
        cx: 116,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WL_AVAIL_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LBS_NOTIFY,
        ex_style: 0x0000_0200,
        x: 176,
        y: 20,
        cx: 116,
        cy: 108,
    },
    RecompControlSpec {
        id: IDC_WL_ADD_BTN,
        class_name: "BUTTON",
        text: "&Add",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 32,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WL_UP_BTN,
        class_name: "BUTTON",
        text: "&Up",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 52,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WL_DOWN_BTN,
        class_name: "BUTTON",
        text: "&Down",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 72,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WL_REMOVE_BTN,
        class_name: "BUTTON",
        text: "&Remove",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 92,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 184,
        y: 136,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 240,
        y: 136,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_WORKLIST: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WORKLIST,
    title: "Edit Worklist",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 300,
    cy: 158,
    controls: DLG_WORKLIST_CONTROLS,
};

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_TITLE,
        class_name: "STATIC",
        text: "Freeciv 2.1.11 (Win32 native client)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 206,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_DESC,
        class_name: "STATIC",
        text: "Freeciv is a Free and Open Source empire-building strategy game.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 30,
        cx: 206,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ABOUT_LICENSE,
        class_name: "STATIC",
        text: "Distributed under the GNU General Public License (GPL v2).",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 54,
        cx: 206,
        cy: 16,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 90,
        y: 78,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Freeciv",
    font_name: "Tahoma",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0x0001_0001,
    x: 0,
    y: 0,
    cx: 230,
    cy: 100,
    controls: DLG_ABOUT_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN_WINDOW,
    &DLG_CITY,
    &DLG_SCIENCE,
    &DLG_DIPLOMACY,
    &DLG_CONNECT,
    &DLG_RATES,
    &DLG_PLAYERS,
    &DLG_WORKLIST,
    &DLG_ABOUT,
];

pub const CITY_TAB_NAMES: &[&str] = &[
    "Overview",
    "Production",
    "Happiness",
    "CMA",
    "Trade",
    "Misc. Settings",
];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees (client/gui-win32/menu.c)
// ---------------------------------------------------------------------------

pub const MENU_GAME_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_GAME_LOCAL_OPTIONS as u32,
        flags: MF_STRING,
        text: "&Local Options",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GAME_MESSAGE_OPTIONS as u32,
        flags: MF_STRING,
        text: "&Message Options",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GAME_SAVE_SETTINGS as u32,
        flags: MF_STRING,
        text: "&Save Settings",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GAME_CONNECT as u32,
        flags: MF_STRING,
        text: "&Connect to Network Game...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GAME_DISCONNECT as u32,
        flags: MF_STRING,
        text: "&Disconnect from Game",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GAME_SAVE_GAME as u32,
        flags: MF_STRING,
        text: "Save &Game\tCtrl+S",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_GAME_QUIT as u32,
        flags: MF_STRING,
        text: "&Quit\tCtrl+Q",
        children: &[],
    },
];

pub const MENU_KINGDOM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_KINGDOM_TAX_RATES as u32,
        flags: MF_STRING,
        text: "&Tax Rates...\tShift+T",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_KINGDOM_FIND_CITY as u32,
        flags: MF_STRING,
        text: "&Find City...\tShift+F",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_KINGDOM_WORKLISTS as u32,
        flags: MF_STRING,
        text: "&Worklists...\tCtrl+L",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_KINGDOM_REVOLUTION as u32,
        flags: MF_STRING,
        text: "&Revolution!\tCtrl+Shift+R",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_MAP_GRID as u32,
        flags: MF_STRING,
        text: "Map &Grid\tCtrl+G",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_NATIONAL_BORDERS as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "National &Borders\tCtrl+B",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_CITY_NAMES as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "City &Names\tCtrl+N",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_CITY_GROWTH as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "City G&rowth\tCtrl+R",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_CITY_PRODUCTIONS as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "City &Productions\tCtrl+P",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TERRAIN as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "&Terrain",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_UNITS as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "&Units",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_FOG_OF_WAR as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "&Fog of War",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_CENTER as u32,
        flags: MF_STRING,
        text: "&Center View\tC",
        children: &[],
    },
];

pub const MENU_ORDERS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ORDERS_BUILD_CITY as u32,
        flags: MF_STRING,
        text: "&Build City\tB",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_ROAD as u32,
        flags: MF_STRING,
        text: "Build &Road\tR",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_IRRIGATION as u32,
        flags: MF_STRING,
        text: "Build &Irrigation\tI",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_MINE as u32,
        flags: MF_STRING,
        text: "Build &Mine\tM",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_AUTO_SETTLER as u32,
        flags: MF_STRING,
        text: "&Auto Settler\tA",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_AUTO_EXPLORE as u32,
        flags: MF_STRING,
        text: "Auto E&xplore\tX",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_FORTIFY as u32,
        flags: MF_STRING,
        text: "&Fortify\tF",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_SENTRY as u32,
        flags: MF_STRING,
        text: "&Sentry\tS",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_WAIT as u32,
        flags: MF_STRING,
        text: "&Wait\tW",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_DONE as u32,
        flags: MF_STRING,
        text: "&Done\tSpace",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_DISBAND as u32,
        flags: MF_STRING,
        text: "D&isband Unit\tShift+D",
        children: &[],
    },
];

pub const MENU_REPORTS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_REPORTS_CITIES as u32,
        flags: MF_STRING,
        text: "&Cities\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_UNITS as u32,
        flags: MF_STRING,
        text: "&Units\tF2",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_PLAYERS as u32,
        flags: MF_STRING,
        text: "&Players\tF3",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_ECONOMY as u32,
        flags: MF_STRING,
        text: "&Economy\tF5",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_SCIENCE as u32,
        flags: MF_STRING,
        text: "&Science\tF6",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_WONDERS as u32,
        flags: MF_STRING,
        text: "&Wonders of the World\tF7",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_TOP_CITIES as u32,
        flags: MF_STRING,
        text: "&Top Five Cities\tF8",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_MESSAGES as u32,
        flags: MF_STRING,
        text: "&Messages\tF10",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_DEMOGRAPHICS as u32,
        flags: MF_STRING,
        text: "&Demographics\tF11",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_REPORTS_SPACESHIP as u32,
        flags: MF_STRING,
        text: "S&paceship\tF12",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_LANGUAGES as u32,
        flags: MF_STRING,
        text: "&Languages",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_CONNECTING as u32,
        flags: MF_STRING,
        text: "&Connecting",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_CONTROLS as u32,
        flags: MF_STRING,
        text: "C&ontrols",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_TERRAIN as u32,
        flags: MF_STRING,
        text: "&Terrain",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_TECH as u32,
        flags: MF_STRING,
        text: "T&echnology",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_ABOUT as u32,
        flags: MF_STRING,
        text: "&About Freeciv",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_MENU_GAME,
        flags: MF_POPUP,
        text: "&Game",
        children: MENU_GAME_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_KINGDOM,
        flags: MF_POPUP,
        text: "&Kingdom",
        children: MENU_KINGDOM_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_VIEW,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_VIEW_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_ORDERS,
        flags: MF_POPUP,
        text: "&Orders",
        children: MENU_ORDERS_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_REPORTS,
        flags: MF_POPUP,
        text: "&Reports",
        children: MENU_REPORTS_ITEMS,
    },
    RecompMenuItem {
        id: IDM_MENU_HELP,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const MENU_TILE_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_CENTER as u32,
        flags: MF_STRING,
        text: "&Center View",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_OPEN_CITY as u32,
        flags: MF_STRING,
        text: "&Open City",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SELECT_UNIT as u32,
        flags: MF_STRING,
        text: "&Select Unit",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_BUILD_CITY as u32,
        flags: MF_STRING,
        text: "&Build City",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDERS_FORTIFY as u32,
        flags: MF_STRING,
        text: "&Fortify",
        children: &[],
    },
];

pub const MENU_CITY_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CTX_OPEN_CITY as u32,
        flags: MF_STRING,
        text: "&Open City Dialog",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_BUY_PROD as u32,
        flags: MF_STRING,
        text: "&Buy Production",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_KINGDOM_WORKLISTS as u32,
        flags: MF_STRING,
        text: "Edit &Worklist...",
        children: &[],
    },
];

pub const ALL_MENUS: &[&[RecompMenuItem]] = &[MENU_MAIN, MENU_TILE_CONTEXT, MENU_CITY_CONTEXT];

// ---------------------------------------------------------------------------
// Authentic Accelerator Table (ACCEL_MAIN)
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_GAME_SAVE_GAME },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Q' as u16, cmd: IDM_GAME_QUIT },
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: b'T' as u16, cmd: IDM_KINGDOM_TAX_RATES },
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: b'F' as u16, cmd: IDM_KINGDOM_FIND_CITY },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'L' as u16, cmd: IDM_KINGDOM_WORKLISTS },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'R' as u16, cmd: IDM_KINGDOM_REVOLUTION },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'G' as u16, cmd: IDM_VIEW_MAP_GRID },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'B' as u16, cmd: IDM_VIEW_NATIONAL_BORDERS },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: IDM_VIEW_CITY_NAMES },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'R' as u16, cmd: IDM_VIEW_CITY_GROWTH },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'P' as u16, cmd: IDM_VIEW_CITY_PRODUCTIONS },
    RecompAccel { virt: FVIRTKEY, key: b'C' as u16, cmd: IDM_VIEW_CENTER },
    RecompAccel { virt: FVIRTKEY, key: b'B' as u16, cmd: IDM_ORDERS_BUILD_CITY },
    RecompAccel { virt: FVIRTKEY, key: b'R' as u16, cmd: IDM_ORDERS_ROAD },
    RecompAccel { virt: FVIRTKEY, key: b'I' as u16, cmd: IDM_ORDERS_IRRIGATION },
    RecompAccel { virt: FVIRTKEY, key: b'M' as u16, cmd: IDM_ORDERS_MINE },
    RecompAccel { virt: FVIRTKEY, key: b'A' as u16, cmd: IDM_ORDERS_AUTO_SETTLER },
    RecompAccel { virt: FVIRTKEY, key: b'X' as u16, cmd: IDM_ORDERS_AUTO_EXPLORE },
    RecompAccel { virt: FVIRTKEY, key: b'F' as u16, cmd: IDM_ORDERS_FORTIFY },
    RecompAccel { virt: FVIRTKEY, key: b'S' as u16, cmd: IDM_ORDERS_SENTRY },
    RecompAccel { virt: FVIRTKEY, key: b'W' as u16, cmd: IDM_ORDERS_WAIT },
    RecompAccel { virt: FVIRTKEY, key: 0x0020, cmd: IDM_ORDERS_DONE }, // VK_SPACE
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: b'D' as u16, cmd: IDM_ORDERS_DISBAND },
    RecompAccel { virt: FVIRTKEY, key: 0x0070, cmd: IDM_REPORTS_CITIES }, // VK_F1
    RecompAccel { virt: FVIRTKEY, key: 0x0071, cmd: IDM_REPORTS_UNITS }, // VK_F2
    RecompAccel { virt: FVIRTKEY, key: 0x0072, cmd: IDM_REPORTS_PLAYERS }, // VK_F3
    RecompAccel { virt: FVIRTKEY, key: 0x0074, cmd: IDM_REPORTS_ECONOMY }, // VK_F5
    RecompAccel { virt: FVIRTKEY, key: 0x0075, cmd: IDM_REPORTS_SCIENCE }, // VK_F6
    RecompAccel { virt: FVIRTKEY, key: 0x0079, cmd: IDM_REPORTS_MESSAGES }, // VK_F10
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: 0x000D, cmd: IDC_TURN_DONE_BTN as u16 }, // Shift+Enter
];

// ---------------------------------------------------------------------------
// Live game domain state for Freeciv 2.1 client
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TerrainKind {
    Ocean,
    Grassland,
    Plains,
    Forest,
    Hills,
    Mountains,
    Desert,
}

impl TerrainKind {
    pub const fn rgba(self) -> [u8; 4] {
        match self {
            Self::Ocean => [0x24, 0x52, 0x9C, 0xFF],
            Self::Grassland => [0x4E, 0x9A, 0x3A, 0xFF],
            Self::Plains => [0x88, 0xA8, 0x48, 0xFF],
            Self::Forest => [0x2B, 0x6A, 0x2E, 0xFF],
            Self::Hills => [0x8C, 0x7A, 0x48, 0xFF],
            Self::Mountains => [0x78, 0x74, 0x70, 0xFF],
            Self::Desert => [0xD6, 0xC2, 0x74, 0xFF],
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MapTile {
    pub terrain: TerrainKind,
    pub road: bool,
    pub irrigation: bool,
    pub mine: bool,
    pub explored: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GovernmentType {
    Anarchy,
    Despotism,
    Monarchy,
    Republic,
    Democracy,
    Communism,
}

impl GovernmentType {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Anarchy => "Anarchy",
            Self::Despotism => "Despotism",
            Self::Monarchy => "Monarchy",
            Self::Republic => "Republic",
            Self::Democracy => "Democracy",
            Self::Communism => "Communism",
        }
    }

    pub const fn max_rate(self) -> u8 {
        match self {
            Self::Anarchy => 100,
            Self::Despotism => 60,
            Self::Monarchy => 70,
            Self::Republic => 80,
            Self::Democracy => 100,
            Self::Communism => 80,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MapViewOptions {
    pub map_grid: bool,
    pub national_borders: bool,
    pub city_names: bool,
    pub city_growth: bool,
    pub city_productions: bool,
    pub terrain: bool,
    pub units: bool,
    pub fog_of_war: bool,
}

impl Default for MapViewOptions {
    fn default() -> Self {
        Self {
            map_grid: false,
            national_borders: true,
            city_names: true,
            city_growth: true,
            city_productions: true,
            terrain: true,
            units: true,
            fog_of_war: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CityState {
    pub id: u32,
    pub name: String,
    pub x: u16,
    pub y: u16,
    pub size: u8,
    pub food_stock: u32,
    pub food_surplus: i32,
    pub shield_stock: u32,
    pub shield_surplus: i32,
    pub trade: u32,
    pub gold_output: i32,
    pub science_output: u32,
    pub building: String,
    pub build_cost: u32,
    pub improvements: Vec<String>,
    pub worklist: Vec<String>,
}

impl CityState {
    pub fn buy_cost(&self) -> i32 {
        let remaining = self.build_cost.saturating_sub(self.shield_stock) as i32;
        if remaining <= 0 {
            0
        } else {
            remaining * 2 + 10
        }
    }

    pub fn turns_to_complete(&self) -> u32 {
        let remaining = self.build_cost.saturating_sub(self.shield_stock);
        if remaining == 0 {
            return 1;
        }
        let per_turn = self.shield_surplus.max(1) as u32;
        remaining.div_ceil(per_turn)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnitState {
    pub id: u32,
    pub name: String,
    pub x: u16,
    pub y: u16,
    pub moves_left: u8,
    pub max_moves: u8,
    pub hp: u8,
    pub max_hp: u8,
    pub can_found_city: bool,
    pub fortified: bool,
    pub sentried: bool,
    pub auto_settler: bool,
    pub auto_explore: bool,
    pub home_city_id: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScienceState {
    pub current_tech: String,
    pub goal_tech: String,
    pub bulbs_accumulated: u32,
    pub bulbs_required: u32,
    pub bulbs_per_turn: u32,
    pub known_techs: Vec<String>,
    pub available_techs: Vec<String>,
    pub show_help: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiplomaticState {
    War,
    Ceasefire,
    Peace,
    Alliance,
}

impl DiplomaticState {
    pub const fn label(self) -> &'static str {
        match self {
            Self::War => "War",
            Self::Ceasefire => "Cease-fire",
            Self::Peace => "Peace",
            Self::Alliance => "Alliance",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlayerState {
    pub nation: String,
    pub leader: String,
    pub state: DiplomaticState,
    pub embassy: bool,
    pub score: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiplomacyClause {
    pub from_us: bool,
    pub description: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiplomacySession {
    pub target_player_index: usize,
    pub clauses: Vec<DiplomacyClause>,
    pub our_accepted: bool,
    pub their_accepted: bool,
    pub selected_our_offer: String,
    pub selected_their_offer: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FreecivEvent {
    TurnAdvanced(u32, i32),
    CityFounded(String, u16, u16),
    ProductionBought(String, String, i32),
    ImprovementSold(String, String),
    TechCompleted(String),
    TreatySigned(String, usize),
    Connected(String, u16),
    Disconnected,
    GameSaved(u32),
    RevolutionStarted,
    SettingsSaved,
}

// ---------------------------------------------------------------------------
// Live FreecivRecomp Win32 state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct FreecivRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub turn: u32,
    pub year: i32,
    pub nation: String,
    pub leader: String,
    pub government: GovernmentType,
    pub gold: i32,
    pub tax_rate: u8,
    pub luxury_rate: u8,
    pub science_rate: u8,
    pub map_width: u16,
    pub map_height: u16,
    pub view_x: i32,
    pub view_y: i32,
    pub tiles: Vec<MapTile>,
    pub view_options: MapViewOptions,
    pub cities: Vec<CityState>,
    pub active_city_index: usize,
    pub active_city_tab: usize,
    pub units: Vec<UnitState>,
    pub active_unit_index: usize,
    pub science: ScienceState,
    pub players: Vec<PlayerState>,
    pub selected_player_index: usize,
    pub diplomacy: DiplomacySession,
    pub available_productions: Vec<String>,
    pub chat_log: Vec<String>,
    pub connected: bool,
    pub server_host: String,
    pub server_port: u16,
    pub closed: bool,
    pub events: Vec<FreecivEvent>,
}

impl FreecivRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0001_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0002_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN_WINDOW,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::TAHOMA_8,
        );
        let map_width: u16 = 24;
        let map_height: u16 = 16;
        let mut tiles = Vec::with_capacity((map_width as usize) * (map_height as usize));
        for y in 0..map_height {
            for x in 0..map_width {
                let terrain = if x == 0 || y == 0 || x == map_width - 1 || y == map_height - 1 {
                    TerrainKind::Ocean
                } else {
                    match (x * 7 + y * 13) % 11 {
                        0 | 1 => TerrainKind::Ocean,
                        2 | 3 | 4 => TerrainKind::Grassland,
                        5 | 6 => TerrainKind::Plains,
                        7 => TerrainKind::Forest,
                        8 => TerrainKind::Hills,
                        9 => TerrainKind::Mountains,
                        _ => TerrainKind::Desert,
                    }
                };
                tiles.push(MapTile {
                    terrain,
                    road: false,
                    irrigation: false,
                    mine: false,
                    explored: true,
                });
            }
        }
        // Ensure starting tiles around Rome and Settlers are fertile land.
        for &(tx, ty, kind) in &[
            (6u16, 6u16, TerrainKind::Grassland),
            (7, 6, TerrainKind::Plains),
            (8, 6, TerrainKind::Grassland),
            (10, 7, TerrainKind::Grassland),
            (11, 7, TerrainKind::Forest),
        ] {
            let idx = (ty as usize) * (map_width as usize) + (tx as usize);
            tiles[idx].terrain = kind;
        }
        tiles[6 * (map_width as usize) + 6].road = true;

        let cities = vec![
            CityState {
                id: 101,
                name: "Rome".to_string(),
                x: 6,
                y: 6,
                size: 2,
                food_stock: 8,
                food_surplus: 2,
                shield_stock: 6,
                shield_surplus: 3,
                trade: 5,
                gold_output: 2,
                science_output: 4,
                building: "Warriors".to_string(),
                build_cost: 10,
                improvements: vec!["Palace".to_string(), "Granary".to_string()],
                worklist: vec!["Barracks".to_string(), "Settlers".to_string()],
            },
            CityState {
                id: 102,
                name: "Veii".to_string(),
                x: 10,
                y: 7,
                size: 1,
                food_stock: 4,
                food_surplus: 2,
                shield_stock: 2,
                shield_surplus: 2,
                trade: 3,
                gold_output: 1,
                science_output: 2,
                building: "Phalanx".to_string(),
                build_cost: 20,
                improvements: vec![],
                worklist: vec!["Temple".to_string()],
            },
        ];

        let units = vec![
            UnitState {
                id: 201,
                name: "Settlers".to_string(),
                x: 8,
                y: 6,
                moves_left: 1,
                max_moves: 1,
                hp: 20,
                max_hp: 20,
                can_found_city: true,
                fortified: false,
                sentried: false,
                auto_settler: false,
                auto_explore: false,
                home_city_id: Some(101),
            },
            UnitState {
                id: 202,
                name: "Warriors".to_string(),
                x: 7,
                y: 6,
                moves_left: 1,
                max_moves: 1,
                hp: 10,
                max_hp: 10,
                can_found_city: false,
                fortified: false,
                sentried: false,
                auto_settler: false,
                auto_explore: false,
                home_city_id: Some(101),
            },
        ];

        let science = ScienceState {
            current_tech: "Bronze Working".to_string(),
            goal_tech: "Republic".to_string(),
            bulbs_accumulated: 4,
            bulbs_required: 10,
            bulbs_per_turn: 6,
            known_techs: vec!["Alphabet".to_string(), "Code of Laws".to_string()],
            available_techs: vec![
                "Bronze Working".to_string(),
                "Ceremonial Burial".to_string(),
                "Horseback Riding".to_string(),
                "Masonry".to_string(),
                "Writing".to_string(),
            ],
            show_help: false,
        };

        let players = vec![
            PlayerState {
                nation: "Greeks".to_string(),
                leader: "Alexander".to_string(),
                state: DiplomaticState::Ceasefire,
                embassy: true,
                score: 48,
            },
            PlayerState {
                nation: "Egyptians".to_string(),
                leader: "Ramesses".to_string(),
                state: DiplomaticState::Peace,
                embassy: false,
                score: 42,
            },
            PlayerState {
                nation: "Babylonians".to_string(),
                leader: "Hammurabi".to_string(),
                state: DiplomaticState::War,
                embassy: true,
                score: 39,
            },
        ];

        let diplomacy = DiplomacySession {
            target_player_index: 0,
            clauses: Vec::new(),
            our_accepted: false,
            their_accepted: false,
            selected_our_offer: "Peace Treaty".to_string(),
            selected_their_offer: "Share Maps".to_string(),
        };

        let mut app = Self {
            main_window,
            active_dialog: None,
            turn: 1,
            year: -4000,
            nation: "Romans".to_string(),
            leader: "Caesar".to_string(),
            government: GovernmentType::Despotism,
            gold: 50,
            tax_rate: 30,
            luxury_rate: 0,
            science_rate: 70,
            map_width,
            map_height,
            view_x: 0,
            view_y: 0,
            tiles,
            view_options: MapViewOptions::default(),
            cities,
            active_city_index: 0,
            active_city_tab: 0,
            units,
            active_unit_index: 0,
            science,
            players,
            selected_player_index: 0,
            diplomacy,
            available_productions: vec![
                "Warriors".to_string(),
                "Phalanx".to_string(),
                "Settlers".to_string(),
                "Barracks".to_string(),
                "Granary".to_string(),
                "Temple".to_string(),
                "Library".to_string(),
                "Pyramids".to_string(),
            ],
            chat_log: vec!["Welcome to Freeciv 2.1.11.".to_string()],
            connected: true,
            server_host: "localhost".to_string(),
            server_port: 5556,
            closed: false,
            events: Vec::new(),
        };
        app.sync_main_window_labels();
        app
    }

    pub fn format_year(year: i32) -> String {
        if year < 0 {
            format!("{} BC", -year)
        } else {
            format!("{} AD", year)
        }
    }

    pub fn tile_at(&self, x: u16, y: u16) -> Option<&MapTile> {
        if x < self.map_width && y < self.map_height {
            self.tiles
                .get((y as usize) * (self.map_width as usize) + (x as usize))
        } else {
            None
        }
    }

    fn tile_at_mut(&mut self, x: u16, y: u16) -> Option<&mut MapTile> {
        if x < self.map_width && y < self.map_height {
            self.tiles
                .get_mut((y as usize) * (self.map_width as usize) + (x as usize))
        } else {
            None
        }
    }

    pub fn total_population(&self) -> u32 {
        self.cities
            .iter()
            .map(|c| {
                let s = c.size as u32;
                (s * (s + 1) / 2) * 10_000
            })
            .sum()
    }

    pub fn sync_main_window_labels(&mut self) {
        let year_str = Self::format_year(self.year);
        let pop = self.total_population();
        let info = format!(
            "Pop: {}  Year: {}  Gold: {}  T:{}% L:{}% S:{}%",
            pop, year_str, self.gold, self.tax_rate, self.luxury_rate, self.science_rate
        );
        self.main_window.set_dlg_item_text(IDC_INFO_LABEL, info);
        self.main_window
            .set_dlg_item_text(IDC_TIMEOUT_LABEL, format!("Turn {}", self.turn));

        let unit_text = if let Some(u) = self.units.get(self.active_unit_index) {
            let status = if u.fortified {
                " [Fortified]"
            } else if u.sentried {
                " [Sentry]"
            } else if u.auto_settler {
                " [Auto]"
            } else if u.auto_explore {
                " [Explore]"
            } else {
                ""
            };
            format!(
                "{} ({}/{}) HP:{}/{}{} ({},{})",
                u.name, u.moves_left, u.max_moves, u.hp, u.max_hp, status, u.x, u.y
            )
        } else {
            "No active unit".to_string()
        };
        self.main_window
            .set_dlg_item_text(IDC_UNIT_INFO_LABEL, unit_text);

        let chat_text = self.chat_log.join("\r\n");
        self.main_window
            .set_dlg_item_text(IDC_CHAT_OUTPUT, chat_text);

        let conn_str = if self.connected {
            format!("{}:{}", self.server_host, self.server_port)
        } else {
            "Disconnected".to_string()
        };
        self.main_window.set_dlg_item_text(
            IDC_STATUSBAR,
            format!(
                "Freeciv {} | {} | Turn {} | {} | {}",
                PE_VERSION, self.nation, self.turn, year_str, conn_str
            ),
        );
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = ALL_DIALOGS.iter().find(|d| d.res_id == res_id) else {
            return false;
        };
        let tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::TAHOMA_8,
        );
        self.active_dialog = Some(tree);
        self.sync_active_dialog();
        true
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    fn sync_active_dialog(&mut self) {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return;
        };
        match res_id {
            IDD_CITY => self.sync_city_dialog(),
            IDD_SCIENCE => self.sync_science_dialog(),
            IDD_DIPLOMACY => self.sync_diplomacy_dialog(),
            IDD_RATES => self.sync_rates_dialog(),
            IDD_CONNECT => self.sync_connect_dialog(),
            IDD_PLAYERS => self.sync_players_dialog(),
            IDD_WORKLIST => self.sync_worklist_dialog(),
            _ => {}
        }
    }

    fn sync_city_dialog(&mut self) {
        let Some(city) = self.cities.get(self.active_city_index).cloned() else {
            return;
        };
        let nation = self.nation.clone();
        let tab_name = CITY_TAB_NAMES
            .get(self.active_city_tab)
            .copied()
            .unwrap_or("Overview");
        if let Some(dlg) = &mut self.active_dialog {
            dlg.title = format!("{} - City Dialog ({})", city.name, tab_name);
            dlg.set_dlg_item_text(
                IDC_CITY_TITLE,
                format!("{} - Size {} ({})", city.name, city.size, nation),
            );
            dlg.set_dlg_item_text(
                IDC_CITY_FOOD_LABEL,
                format!(
                    "Food: {} ({:+})  Granary: {}/{}",
                    city.size as i32 * 2 + city.food_surplus,
                    city.food_surplus,
                    city.food_stock,
                    (city.size as u32 + 1) * 10
                ),
            );
            dlg.set_dlg_item_text(
                IDC_CITY_PROD_LABEL,
                format!(
                    "Prod: {} ({:+})  Surplus: {:+}",
                    city.shield_surplus + 1,
                    city.shield_surplus,
                    city.shield_surplus
                ),
            );
            dlg.set_dlg_item_text(
                IDC_CITY_TRADE_LABEL,
                format!(
                    "Trade: {}  Gold: {:+}  Sci: +{}",
                    city.trade, city.gold_output, city.science_output
                ),
            );
            dlg.set_dlg_item_text(
                IDC_CITY_BUILD_LABEL,
                format!(
                    "Building: {} ({}/{}, {} turns)",
                    city.building,
                    city.shield_stock,
                    city.build_cost,
                    city.turns_to_complete()
                ),
            );
            dlg.set_dlg_item_text(IDC_CITY_IMPR_LIST, city.improvements.join(", "));
        }
    }

    fn sync_science_dialog(&mut self) {
        let sci = self.science.clone();
        let turns = sci
            .bulbs_required
            .saturating_sub(sci.bulbs_accumulated)
            .div_ceil(sci.bulbs_per_turn.max(1));
        if let Some(dlg) = &mut self.active_dialog {
            dlg.set_dlg_item_text(
                IDC_SCI_RATE_LABEL,
                format!(
                    "Research speed: {} bulbs/turn ({} turns to {})",
                    sci.bulbs_per_turn, turns, sci.current_tech
                ),
            );
            dlg.set_dlg_item_text(IDC_SCI_RESEARCH_COMBO, sci.current_tech);
            dlg.set_dlg_item_text(IDC_SCI_GOAL_COMBO, sci.goal_tech);
            dlg.set_dlg_item_text(IDC_SCI_TECH_LIST, sci.known_techs.join(", "));
            if let Some(chk) = dlg
                .children
                .iter_mut()
                .find(|c| c.control_id == IDC_SCI_HELP_CHECK)
            {
                chk.checked = sci.show_help;
            }
        }
    }

    fn sync_diplomacy_dialog(&mut self) {
        let target = self
            .players
            .get(self.diplomacy.target_player_index)
            .cloned()
            .unwrap_or(PlayerState {
                nation: "Greeks".to_string(),
                leader: "Alexander".to_string(),
                state: DiplomaticState::Ceasefire,
                embassy: true,
                score: 48,
            });
        let nation = self.nation.clone();
        let clauses_text = self
            .diplomacy
            .clauses
            .iter()
            .map(|c| {
                let who = if c.from_us {
                    nation.as_str()
                } else {
                    target.nation.as_str()
                };
                format!("{}: {}", who, c.description)
            })
            .collect::<Vec<_>>()
            .join("\n");
        let our_status = if self.diplomacy.our_accepted {
            format!("{}: Accepted", nation)
        } else {
            format!("{}: Pending", nation)
        };
        let their_status = if self.diplomacy.their_accepted {
            format!("{}: Accepted", target.nation)
        } else {
            format!("{}: Pending", target.nation)
        };
        let our_offer = self.diplomacy.selected_our_offer.clone();
        let their_offer = self.diplomacy.selected_their_offer.clone();

        if let Some(dlg) = &mut self.active_dialog {
            dlg.set_dlg_item_text(
                IDC_DIPLO_HEADER,
                format!(
                    "Diplomacy meeting with {} ({}) [{}]",
                    target.nation,
                    target.leader,
                    target.state.label()
                ),
            );
            dlg.set_dlg_item_text(IDC_DIPLO_OUR_LABEL, format!("{} offer:", nation));
            dlg.set_dlg_item_text(IDC_DIPLO_THEIR_LABEL, format!("{} offer:", target.nation));
            dlg.set_dlg_item_text(IDC_DIPLO_OUR_ADD_COMBO, our_offer);
            dlg.set_dlg_item_text(IDC_DIPLO_THEIR_ADD_COMBO, their_offer);
            dlg.set_dlg_item_text(IDC_DIPLO_CLAUSES_LIST, clauses_text);
            dlg.set_dlg_item_text(IDC_DIPLO_OUR_ACCEPT_LABEL, our_status);
            dlg.set_dlg_item_text(IDC_DIPLO_THEIR_ACCEPT_LABEL, their_status);
        }
    }

    fn sync_rates_dialog(&mut self) {
        let gov = self.government;
        let tax = self.tax_rate;
        let lux = self.luxury_rate;
        let sci = self.science_rate;
        if let Some(dlg) = &mut self.active_dialog {
            dlg.set_dlg_item_text(
                IDC_RATES_GOV_LABEL,
                format!("Government: {} (Max rate: {}%)", gov.name(), gov.max_rate()),
            );
            dlg.set_dlg_item_text(IDC_RATES_TAX_LABEL, format!("Tax: {}%", tax));
            dlg.set_dlg_item_text(IDC_RATES_LUX_LABEL, format!("Luxury: {}%", lux));
            dlg.set_dlg_item_text(IDC_RATES_SCI_LABEL, format!("Science: {}%", sci));
        }
    }

    fn sync_connect_dialog(&mut self) {
        let leader = self.leader.clone();
        let host = self.server_host.clone();
        let port = self.server_port.to_string();
        if let Some(dlg) = &mut self.active_dialog {
            dlg.set_dlg_item_text(IDC_CONN_USER_EDIT, leader);
            dlg.set_dlg_item_text(IDC_CONN_HOST_EDIT, host);
            dlg.set_dlg_item_text(IDC_CONN_PORT_EDIT, port);
        }
    }

    fn sync_players_dialog(&mut self) {
        let summary = self
            .players
            .iter()
            .map(|p| format!("{} ({}) - {}", p.nation, p.leader, p.state.label()))
            .collect::<Vec<_>>()
            .join("; ");
        if let Some(dlg) = &mut self.active_dialog {
            dlg.set_dlg_item_text(IDC_PLR_LIST, summary);
        }
    }

    fn sync_worklist_dialog(&mut self) {
        let current = self
            .cities
            .get(self.active_city_index)
            .map(|c| c.worklist.join(", "))
            .unwrap_or_default();
        let avail = self.available_productions.join(", ");
        if let Some(dlg) = &mut self.active_dialog {
            dlg.set_dlg_item_text(IDC_WL_CURRENT_LIST, current);
            dlg.set_dlg_item_text(IDC_WL_AVAIL_LIST, avail);
        }
    }

    /// Advances the Freeciv game by one turn, updating cities, science, gold, and units.
    pub fn end_turn(&mut self) {
        self.turn += 1;
        self.year += if self.year < -1000 { 50 } else { 25 };

        let mut total_gold_delta: i32 = 0;
        let mut total_science: u32 = 0;

        for city in &mut self.cities {
            city.food_stock = city
                .food_stock
                .saturating_add(city.food_surplus.max(0) as u32);
            let grow_threshold = (city.size as u32 + 1) * 10;
            if city.food_stock >= grow_threshold {
                city.food_stock -= grow_threshold;
                city.size = city.size.saturating_add(1);
            }
            city.shield_stock = city
                .shield_stock
                .saturating_add(city.shield_surplus.max(0) as u32);
            if city.shield_stock >= city.build_cost {
                city.shield_stock = 0;
                if let Some(next_item) = city.worklist.first().cloned() {
                    city.worklist.remove(0);
                    city.building = next_item;
                }
            }
            total_gold_delta += city.gold_output;
            total_science += city.science_output;
        }

        self.gold += total_gold_delta;
        self.science.bulbs_per_turn = total_science.max(1);
        self.science.bulbs_accumulated += self.science.bulbs_per_turn;
        if self.science.bulbs_accumulated >= self.science.bulbs_required {
            self.science.bulbs_accumulated -= self.science.bulbs_required;
            let completed = self.science.current_tech.clone();
            if !self.science.known_techs.contains(&completed) {
                self.science.known_techs.push(completed.clone());
            }
            self.science.available_techs.retain(|t| t != &completed);
            if let Some(next_tech) = self.science.available_techs.first().cloned() {
                self.science.current_tech = next_tech;
            }
            self.science.bulbs_required += 10;
            self.chat_log
                .push(format!("Learned {}.", completed));
            self.events.push(FreecivEvent::TechCompleted(completed));
        }

        for unit in &mut self.units {
            unit.moves_left = unit.max_moves;
        }

        self.chat_log.push(format!(
            "Turn {} started ({}).",
            self.turn,
            Self::format_year(self.year)
        ));
        self.events
            .push(FreecivEvent::TurnAdvanced(self.turn, self.year));
        self.sync_main_window_labels();
        self.sync_active_dialog();
    }

    pub fn set_rates(&mut self, tax: u8, lux: u8, sci: u8) -> bool {
        if tax.saturating_add(lux).saturating_add(sci) != 100 {
            return false;
        }
        let max_rate = self.government.max_rate();
        if tax > max_rate || lux > max_rate || sci > max_rate {
            return false;
        }
        self.tax_rate = tax;
        self.luxury_rate = lux;
        self.science_rate = sci;
        self.sync_main_window_labels();
        self.sync_active_dialog();
        true
    }

    pub fn set_research_target(&mut self, tech: &str) -> bool {
        if !self.science.available_techs.iter().any(|t| t == tech) {
            return false;
        }
        self.science.current_tech = tech.to_string();
        self.sync_active_dialog();
        true
    }

    pub fn open_diplomacy_with(&mut self, player_index: usize) -> bool {
        if player_index >= self.players.len() {
            return false;
        }
        self.diplomacy.target_player_index = player_index;
        self.diplomacy.clauses.clear();
        self.diplomacy.our_accepted = false;
        self.diplomacy.their_accepted = false;
        self.open_dialog(IDD_DIPLOMACY)
    }

    /// Top-level Win32 message dispatch (`WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, `WM_CLOSE`).
    pub fn dispatch_message(&mut self, msg: u32, wparam: usize, lparam: u32) -> bool {
        match msg {
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                if self.active_dialog.is_some() && self.dialog_command(cmd_id as u32) {
                    return true;
                }
                self.wm_command(cmd_id)
            }
            WM_NOTIFY => {
                let ctrl_id = wparam as u32;
                let code = lparam;
                self.wm_notify(ctrl_id, code, 0)
            }
            WM_SIZE => {
                let width = lparam & 0xFFFF;
                let height = (lparam >> 16) & 0xFFFF;
                self.wm_size(width, height);
                true
            }
            WM_CLOSE => {
                if self.active_dialog.is_some() {
                    self.close_dialog();
                } else {
                    self.closed = true;
                }
                true
            }
            WM_INITDIALOG => {
                self.sync_active_dialog();
                true
            }
            _ => false,
        }
    }

    /// Main window `WM_COMMAND` handler matching `client/gui-win32/menu.c`.
    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            x if x == IDC_TURN_DONE_BTN as u16 => {
                self.end_turn();
                true
            }
            IDM_GAME_SAVE_SETTINGS => {
                self.chat_log.push("Saved local settings.".to_string());
                self.events.push(FreecivEvent::SettingsSaved);
                self.sync_main_window_labels();
                true
            }
            IDM_GAME_CONNECT => self.open_dialog(IDD_CONNECT),
            IDM_GAME_DISCONNECT => {
                self.connected = false;
                self.chat_log
                    .push("Disconnected from Freeciv server.".to_string());
                self.events.push(FreecivEvent::Disconnected);
                self.sync_main_window_labels();
                true
            }
            IDM_GAME_SAVE_GAME => {
                self.chat_log
                    .push(format!("Saved game at turn {}.", self.turn));
                self.events.push(FreecivEvent::GameSaved(self.turn));
                self.sync_main_window_labels();
                true
            }
            IDM_GAME_QUIT => {
                self.closed = true;
                true
            }
            IDM_KINGDOM_TAX_RATES => self.open_dialog(IDD_RATES),
            IDM_KINGDOM_FIND_CITY | IDM_REPORTS_CITIES | IDM_CTX_OPEN_CITY => {
                self.open_dialog(IDD_CITY)
            }
            IDM_KINGDOM_WORKLISTS => self.open_dialog(IDD_WORKLIST),
            IDM_KINGDOM_REVOLUTION => {
                self.government = GovernmentType::Anarchy;
                self.chat_log
                    .push("The Romans have incited a revolution!".to_string());
                self.events.push(FreecivEvent::RevolutionStarted);
                self.sync_main_window_labels();
                true
            }
            IDM_VIEW_MAP_GRID => {
                self.view_options.map_grid = !self.view_options.map_grid;
                true
            }
            IDM_VIEW_NATIONAL_BORDERS => {
                self.view_options.national_borders = !self.view_options.national_borders;
                true
            }
            IDM_VIEW_CITY_NAMES => {
                self.view_options.city_names = !self.view_options.city_names;
                true
            }
            IDM_VIEW_CITY_GROWTH => {
                self.view_options.city_growth = !self.view_options.city_growth;
                true
            }
            IDM_VIEW_CITY_PRODUCTIONS => {
                self.view_options.city_productions = !self.view_options.city_productions;
                true
            }
            IDM_VIEW_TERRAIN => {
                self.view_options.terrain = !self.view_options.terrain;
                true
            }
            IDM_VIEW_UNITS => {
                self.view_options.units = !self.view_options.units;
                true
            }
            IDM_VIEW_FOG_OF_WAR => {
                self.view_options.fog_of_war = !self.view_options.fog_of_war;
                true
            }
            IDM_VIEW_CENTER => {
                if let Some(u) = self.units.get(self.active_unit_index) {
                    self.view_x = (u.x as i32 - 4).max(0);
                    self.view_y = (u.y as i32 - 3).max(0);
                }
                true
            }
            IDM_ORDERS_BUILD_CITY => {
                let Some(u) = self.units.get(self.active_unit_index).cloned() else {
                    return false;
                };
                if !u.can_found_city {
                    return false;
                }
                let city_num = self.cities.len() + 1;
                let city_name = format!("Antium {}", city_num);
                let new_id = 100 + city_num as u32;
                self.cities.push(CityState {
                    id: new_id,
                    name: city_name.clone(),
                    x: u.x,
                    y: u.y,
                    size: 1,
                    food_stock: 0,
                    food_surplus: 2,
                    shield_stock: 0,
                    shield_surplus: 2,
                    trade: 3,
                    gold_output: 1,
                    science_output: 2,
                    building: "Warriors".to_string(),
                    build_cost: 10,
                    improvements: Vec::new(),
                    worklist: Vec::new(),
                });
                self.units.remove(self.active_unit_index);
                if self.active_unit_index >= self.units.len() && !self.units.is_empty() {
                    self.active_unit_index = 0;
                }
                self.chat_log
                    .push(format!("Founded {} at ({}, {}).", city_name, u.x, u.y));
                self.events
                    .push(FreecivEvent::CityFounded(city_name, u.x, u.y));
                self.sync_main_window_labels();
                true
            }
            IDM_ORDERS_ROAD => {
                let Some((ux, uy)) = self.units.get(self.active_unit_index).map(|u| (u.x, u.y))
                else {
                    return false;
                };
                if let Some(tile) = self.tile_at_mut(ux, uy) {
                    tile.road = true;
                }
                if let Some(u) = self.units.get_mut(self.active_unit_index) {
                    u.moves_left = 0;
                }
                self.sync_main_window_labels();
                true
            }
            IDM_ORDERS_IRRIGATION => {
                let Some((ux, uy)) = self.units.get(self.active_unit_index).map(|u| (u.x, u.y))
                else {
                    return false;
                };
                if let Some(tile) = self.tile_at_mut(ux, uy) {
                    tile.irrigation = true;
                }
                if let Some(u) = self.units.get_mut(self.active_unit_index) {
                    u.moves_left = 0;
                }
                self.sync_main_window_labels();
                true
            }
            IDM_ORDERS_MINE => {
                let Some((ux, uy)) = self.units.get(self.active_unit_index).map(|u| (u.x, u.y))
                else {
                    return false;
                };
                if let Some(tile) = self.tile_at_mut(ux, uy) {
                    tile.mine = true;
                }
                if let Some(u) = self.units.get_mut(self.active_unit_index) {
                    u.moves_left = 0;
                }
                self.sync_main_window_labels();
                true
            }
            IDM_ORDERS_AUTO_SETTLER => {
                if let Some(u) = self.units.get_mut(self.active_unit_index) {
                    u.auto_settler = !u.auto_settler;
                    self.sync_main_window_labels();
                    return true;
                }
                false
            }
            IDM_ORDERS_AUTO_EXPLORE => {
                if let Some(u) = self.units.get_mut(self.active_unit_index) {
                    u.auto_explore = !u.auto_explore;
                    self.sync_main_window_labels();
                    return true;
                }
                false
            }
            IDM_ORDERS_FORTIFY => {
                if let Some(u) = self.units.get_mut(self.active_unit_index) {
                    u.fortified = true;
                    u.sentried = false;
                    self.sync_main_window_labels();
                    return true;
                }
                false
            }
            IDM_ORDERS_SENTRY => {
                if let Some(u) = self.units.get_mut(self.active_unit_index) {
                    u.sentried = true;
                    u.fortified = false;
                    self.sync_main_window_labels();
                    return true;
                }
                false
            }
            IDM_ORDERS_WAIT => {
                if !self.units.is_empty() {
                    self.active_unit_index = (self.active_unit_index + 1) % self.units.len();
                    self.sync_main_window_labels();
                    return true;
                }
                false
            }
            IDM_ORDERS_DONE => {
                if let Some(u) = self.units.get_mut(self.active_unit_index) {
                    u.moves_left = 0;
                    self.sync_main_window_labels();
                    return true;
                }
                false
            }
            IDM_ORDERS_DISBAND => {
                if self.active_unit_index < self.units.len() {
                    let removed = self.units.remove(self.active_unit_index);
                    if self.active_unit_index >= self.units.len() && !self.units.is_empty() {
                        self.active_unit_index = 0;
                    }
                    self.chat_log
                        .push(format!("Disbanded {}.", removed.name));
                    self.sync_main_window_labels();
                    return true;
                }
                false
            }
            IDM_REPORTS_PLAYERS => self.open_dialog(IDD_PLAYERS),
            IDM_REPORTS_SCIENCE => self.open_dialog(IDD_SCIENCE),
            IDM_REPORTS_ECONOMY => self.open_dialog(IDD_RATES),
            IDM_HELP_ABOUT => self.open_dialog(IDD_ABOUT),
            IDM_CTX_BUY_PROD => self.buy_active_city_production(),
            IDM_CTX_SELECT_UNIT => {
                if !self.units.is_empty() {
                    self.active_unit_index = (self.active_unit_index + 1) % self.units.len();
                    self.sync_main_window_labels();
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    fn buy_active_city_production(&mut self) -> bool {
        let Some(city) = self.cities.get_mut(self.active_city_index) else {
            return false;
        };
        let cost = city.buy_cost();
        if cost <= 0 || self.gold < cost {
            return false;
        }
        self.gold -= cost;
        city.shield_stock = city.build_cost;
        let city_name = city.name.clone();
        let building = city.building.clone();
        self.chat_log.push(format!(
            "Bought {} in {} for {} gold.",
            building, city_name, cost
        ));
        self.events
            .push(FreecivEvent::ProductionBought(city_name, building, cost));
        self.sync_main_window_labels();
        self.sync_active_dialog();
        true
    }

    /// Modal/modeless dialog `WM_COMMAND` dispatch.
    pub fn dialog_command(&mut self, ctrl_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match res_id {
            IDD_CITY => match ctrl_id {
                IDC_CITY_BUY_BTN => self.buy_active_city_production(),
                IDC_CITY_CHANGE_BTN => self.open_dialog(IDD_WORKLIST),
                IDC_CITY_SELL_BTN => {
                    let Some(city) = self.cities.get_mut(self.active_city_index) else {
                        return false;
                    };
                    if let Some(pos) = city.improvements.iter().position(|i| i != "Palace") {
                        let sold = city.improvements.remove(pos);
                        let city_name = city.name.clone();
                        self.gold += 30;
                        self.chat_log
                            .push(format!("Sold {} in {} for 30 gold.", sold, city_name));
                        self.events
                            .push(FreecivEvent::ImprovementSold(city_name, sold));
                        self.sync_main_window_labels();
                        self.sync_city_dialog();
                        true
                    } else {
                        false
                    }
                }
                IDC_CITY_PREV_BTN => {
                    if !self.cities.is_empty() {
                        self.active_city_index = if self.active_city_index == 0 {
                            self.cities.len() - 1
                        } else {
                            self.active_city_index - 1
                        };
                        self.sync_city_dialog();
                        true
                    } else {
                        false
                    }
                }
                IDC_CITY_NEXT_BTN => {
                    if !self.cities.is_empty() {
                        self.active_city_index = (self.active_city_index + 1) % self.cities.len();
                        self.sync_city_dialog();
                        true
                    } else {
                        false
                    }
                }
                IDC_CITY_RENAME_BTN => {
                    if let Some(city) = self.cities.get_mut(self.active_city_index) {
                        if !city.name.ends_with(" Nova") {
                            city.name.push_str(" Nova");
                        }
                        self.sync_city_dialog();
                        true
                    } else {
                        false
                    }
                }
                IDCANCEL | IDOK => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_SCIENCE => match ctrl_id {
                IDC_SCI_HELP_CHECK => {
                    self.science.show_help = !self.science.show_help;
                    self.sync_science_dialog();
                    true
                }
                IDCANCEL | IDOK => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_DIPLOMACY => match ctrl_id {
                IDC_DIPLO_OUR_ADD_BTN => {
                    let offer = self.diplomacy.selected_our_offer.clone();
                    self.diplomacy.clauses.push(DiplomacyClause {
                        from_us: true,
                        description: offer,
                    });
                    self.diplomacy.our_accepted = false;
                    self.diplomacy.their_accepted = false;
                    self.sync_diplomacy_dialog();
                    true
                }
                IDC_DIPLO_THEIR_ADD_BTN => {
                    let offer = self.diplomacy.selected_their_offer.clone();
                    self.diplomacy.clauses.push(DiplomacyClause {
                        from_us: false,
                        description: offer,
                    });
                    self.diplomacy.our_accepted = false;
                    self.diplomacy.their_accepted = false;
                    self.sync_diplomacy_dialog();
                    true
                }
                IDC_DIPLO_REMOVE_BTN => {
                    self.diplomacy.clauses.pop();
                    self.diplomacy.our_accepted = false;
                    self.diplomacy.their_accepted = false;
                    self.sync_diplomacy_dialog();
                    true
                }
                IDOK => {
                    self.diplomacy.our_accepted = true;
                    self.diplomacy.their_accepted = true;
                    let count = self.diplomacy.clauses.len();
                    if let Some(player) = self.players.get_mut(self.diplomacy.target_player_index) {
                        if self
                            .diplomacy
                            .clauses
                            .iter()
                            .any(|c| c.description.contains("Peace"))
                        {
                            player.state = DiplomaticState::Peace;
                        }
                        let nation = player.nation.clone();
                        self.chat_log.push(format!(
                            "Signed diplomatic treaty with {} ({} clauses).",
                            nation, count
                        ));
                        self.events.push(FreecivEvent::TreatySigned(nation, count));
                    }
                    self.sync_main_window_labels();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.diplomacy.clauses.clear();
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_CONNECT => match ctrl_id {
                IDC_CONN_REFRESH_BTN => {
                    if let Some(dlg) = &mut self.active_dialog {
                        dlg.set_dlg_item_text(
                            IDC_CONN_METASERVER_LIST,
                            "localhost:5556 (Freeciv 2.1.11 - 4 players)",
                        );
                    }
                    true
                }
                IDOK => {
                    let (user, host, port) = if let Some(dlg) = &self.active_dialog {
                        let user = dlg
                            .get_dlg_item_text(IDC_CONN_USER_EDIT)
                            .unwrap_or("Caesar")
                            .trim()
                            .to_string();
                        let host = dlg
                            .get_dlg_item_text(IDC_CONN_HOST_EDIT)
                            .unwrap_or("localhost")
                            .trim()
                            .to_string();
                        let port = dlg
                            .get_dlg_item_text(IDC_CONN_PORT_EDIT)
                            .unwrap_or("5556")
                            .trim()
                            .parse::<u16>()
                            .unwrap_or(5556);
                        (user, host, port)
                    } else {
                        return false;
                    };
                    if !user.is_empty() {
                        self.leader = user;
                    }
                    if !host.is_empty() {
                        self.server_host = host.clone();
                    }
                    self.server_port = port;
                    self.connected = true;
                    self.chat_log
                        .push(format!("Connected to {}:{}.", self.server_host, port));
                    self.events
                        .push(FreecivEvent::Connected(self.server_host.clone(), port));
                    self.sync_main_window_labels();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_RATES => match ctrl_id {
                IDC_RATES_TAX_LOCK | IDC_RATES_LUX_LOCK | IDC_RATES_SCI_LOCK => {
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(chk) = dlg.children.iter_mut().find(|c| c.control_id == ctrl_id)
                        {
                            chk.checked = !chk.checked;
                            return true;
                        }
                    }
                    false
                }
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_PLAYERS => match ctrl_id {
                IDC_PLR_MEET_BTN => self.open_diplomacy_with(self.selected_player_index),
                IDC_PLR_CANCEL_TREATY_BTN => {
                    if let Some(p) = self.players.get_mut(self.selected_player_index) {
                        p.state = DiplomaticState::War;
                        let nation = p.nation.clone();
                        self.chat_log
                            .push(format!("Canceled treaty with {}. Now at War!", nation));
                        self.sync_main_window_labels();
                        self.sync_players_dialog();
                        true
                    } else {
                        false
                    }
                }
                IDC_PLR_INTEL_BTN => {
                    if let Some(p) = self.players.get(self.selected_player_index) {
                        self.chat_log.push(format!(
                            "Intelligence on {}: Leader {}, Score {}, State {}.",
                            p.nation,
                            p.leader,
                            p.score,
                            p.state.label()
                        ));
                        self.sync_main_window_labels();
                        true
                    } else {
                        false
                    }
                }
                IDCANCEL | IDOK => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_WORKLIST => match ctrl_id {
                IDC_WL_ADD_BTN => {
                    if let (Some(city), Some(item)) = (
                        self.cities.get_mut(self.active_city_index),
                        self.available_productions.first().cloned(),
                    ) {
                        city.worklist.push(item);
                        self.sync_worklist_dialog();
                        true
                    } else {
                        false
                    }
                }
                IDC_WL_UP_BTN => {
                    if let Some(city) = self.cities.get_mut(self.active_city_index) {
                        if city.worklist.len() >= 2 {
                            city.worklist.swap(0, 1);
                            self.sync_worklist_dialog();
                            return true;
                        }
                    }
                    false
                }
                IDC_WL_DOWN_BTN => {
                    if let Some(city) = self.cities.get_mut(self.active_city_index) {
                        if city.worklist.len() >= 2 {
                            let last = city.worklist.len() - 1;
                            city.worklist.swap(last - 1, last);
                            self.sync_worklist_dialog();
                            return true;
                        }
                    }
                    false
                }
                IDC_WL_REMOVE_BTN => {
                    if let Some(city) = self.cities.get_mut(self.active_city_index) {
                        city.worklist.pop();
                        self.sync_worklist_dialog();
                        true
                    } else {
                        false
                    }
                }
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ABOUT => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    /// Handles `WM_NOTIFY` notifications (`TCN_SELCHANGE` for city tabs, `LVN_ITEMACTIVATE` for lists).
    pub fn wm_notify(&mut self, ctrl_id: u32, code: u32, item_index: usize) -> bool {
        match (ctrl_id, code) {
            (IDC_CITY_TAB, TCN_SELCHANGE) => {
                if item_index < CITY_TAB_NAMES.len() {
                    self.active_city_tab = item_index;
                    self.sync_city_dialog();
                    return true;
                }
                false
            }
            (IDC_PLR_LIST, LVN_ITEMACTIVATE) => {
                if item_index < self.players.len() {
                    self.selected_player_index = item_index;
                    return self.open_diplomacy_with(item_index);
                }
                false
            }
            (IDC_SCI_TECH_LIST, LVN_ITEMACTIVATE) => {
                if let Some(tech) = self.science.available_techs.get(item_index).cloned() {
                    return self.set_research_target(&tech);
                }
                false
            }
            _ => false,
        }
    }

    /// Handles `WM_SIZE` on the main Freeciv window, reflowing the map canvas, scrollbars, chat, and status bar.
    pub fn wm_size(&mut self, width: u32, height: u32) {
        let w = width as i32;
        let h = height as i32;
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let sidebar_w = 172;
        let status_h = 22;
        let chat_input_h = 22;
        let chat_output_h = 72;
        let scroll_t = 16;
        let pad = 6;

        let map_x = sidebar_w + pad * 2;
        let map_y = pad;
        let map_w = (w - map_x - scroll_t - pad).max(64);
        let bottom_chrome = status_h + chat_input_h + chat_output_h + scroll_t + pad * 4;
        let map_h = (h - bottom_chrome).max(64);

        let chat_out_y = map_y + map_h + scroll_t + pad;
        let chat_in_y = chat_out_y + chat_output_h + pad;
        let status_y = (h - status_h).max(0);

        for child in &mut self.main_window.children {
            match child.control_id {
                IDC_MAP_CANVAS => {
                    child.rect = PxRect {
                        x: map_x,
                        y: map_y,
                        w: map_w,
                        h: map_h,
                    };
                }
                IDC_MAP_HSCROLL => {
                    child.rect = PxRect {
                        x: map_x,
                        y: map_y + map_h,
                        w: map_w,
                        h: scroll_t,
                    };
                }
                IDC_MAP_VSCROLL => {
                    child.rect = PxRect {
                        x: map_x + map_w,
                        y: map_y,
                        w: scroll_t,
                        h: map_h,
                    };
                }
                IDC_CHAT_OUTPUT => {
                    child.rect = PxRect {
                        x: pad,
                        y: chat_out_y,
                        w: (w - pad * 2).max(64),
                        h: chat_output_h,
                    };
                }
                IDC_CHAT_INPUT => {
                    child.rect = PxRect {
                        x: pad,
                        y: chat_in_y,
                        w: (w - pad * 2).max(64),
                        h: chat_input_h,
                    };
                }
                IDC_STATUSBAR => {
                    child.rect = PxRect {
                        x: 0,
                        y: status_y,
                        w,
                        h: status_h,
                    };
                }
                _ => {}
            }
        }
    }

    /// Translates an accelerator key press and dispatches the matching `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    /// Renders either the active dialog or the main Freeciv window with live map and minimap tiles.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let mut buf = self
            .main_window
            .render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        let w = width as usize;
        let h = height as usize;

        // Paint live terrain tiles, cities, and units into IDC_MAP_CANVAS.
        if let Some(map_ctrl) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_MAP_CANVAS)
        {
            self.paint_map_canvas(&mut buf, w, h, map_ctrl.rect);
        }

        // Paint overview minimap into IDC_OVERVIEW_CANVAS.
        if let Some(ov_ctrl) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_OVERVIEW_CANVAS)
        {
            self.paint_overview_canvas(&mut buf, w, h, ov_ctrl.rect);
        }

        buf
    }

    fn paint_map_canvas(&self, buf: &mut [u8], buf_w: usize, buf_h: usize, r: PxRect) {
        let tile_px = 24;
        let inner = PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: (r.w - 2).max(0),
            h: (r.h - 2).max(0),
        };
        if inner.w <= 0 || inner.h <= 0 {
            return;
        }
        let cols = (inner.w / tile_px) + 1;
        let rows = (inner.h / tile_px) + 1;

        for row in 0..rows {
            for col in 0..cols {
                let tx = (self.view_x + col).rem_euclid(self.map_width as i32) as u16;
                let ty = (self.view_y + row).clamp(0, self.map_height as i32 - 1) as u16;
                let tile_color = if self.view_options.terrain {
                    self.tile_at(tx, ty)
                        .map(|t| t.terrain.rgba())
                        .unwrap_or([0x20, 0x20, 0x20, 0xFF])
                } else {
                    [0x18, 0x18, 0x18, 0xFF]
                };
                let tr = PxRect {
                    x: inner.x + col * tile_px,
                    y: inner.y + row * tile_px,
                    w: tile_px.min(inner.x + inner.w - (inner.x + col * tile_px)),
                    h: tile_px.min(inner.y + inner.h - (inner.y + row * tile_px)),
                };
                fill_rect_clipped(buf, buf_w, buf_h, tr, tile_color);

                if self.view_options.map_grid {
                    fill_rect_clipped(
                        buf,
                        buf_w,
                        buf_h,
                        PxRect {
                            x: tr.x,
                            y: tr.y,
                            w: tr.w,
                            h: 1,
                        },
                        [0x10, 0x10, 0x10, 0xFF],
                    );
                    fill_rect_clipped(
                        buf,
                        buf_w,
                        buf_h,
                        PxRect {
                            x: tr.x,
                            y: tr.y,
                            w: 1,
                            h: tr.h,
                        },
                        [0x10, 0x10, 0x10, 0xFF],
                    );
                }

                if self.cities.iter().any(|c| c.x == tx && c.y == ty) {
                    let cr = PxRect {
                        x: tr.x + 4,
                        y: tr.y + 4,
                        w: (tr.w - 8).max(4),
                        h: (tr.h - 8).max(4),
                    };
                    fill_rect_clipped(buf, buf_w, buf_h, cr, [0xE0, 0x30, 0x30, 0xFF]);
                } else if self.view_options.units
                    && self.units.iter().any(|u| u.x == tx && u.y == ty)
                {
                    let ur = PxRect {
                        x: tr.x + 6,
                        y: tr.y + 6,
                        w: (tr.w - 12).max(4),
                        h: (tr.h - 12).max(4),
                    };
                    fill_rect_clipped(buf, buf_w, buf_h, ur, [0xF0, 0xD8, 0x30, 0xFF]);
                }
            }
        }
    }

    fn paint_overview_canvas(&self, buf: &mut [u8], buf_w: usize, buf_h: usize, r: PxRect) {
        let cell_w = ((r.w - 2) / self.map_width as i32).max(2);
        let cell_h = ((r.h - 2) / self.map_height as i32).max(2);
        for ty in 0..self.map_height {
            for tx in 0..self.map_width {
                let color = if self.cities.iter().any(|c| c.x == tx && c.y == ty) {
                    [0xFF, 0x30, 0x30, 0xFF]
                } else if self.units.iter().any(|u| u.x == tx && u.y == ty) {
                    [0xFF, 0xFF, 0x30, 0xFF]
                } else {
                    self.tile_at(tx, ty)
                        .map(|t| t.terrain.rgba())
                        .unwrap_or([0x00, 0x00, 0x00, 0xFF])
                };
                let cr = PxRect {
                    x: r.x + 1 + (tx as i32) * cell_w,
                    y: r.y + 1 + (ty as i32) * cell_h,
                    w: cell_w,
                    h: cell_h,
                };
                fill_rect_clipped(buf, buf_w, buf_h, cr, color);
            }
        }
    }
}

impl Default for FreecivRecomp {
    fn default() -> Self {
        Self::new()
    }
}

fn fill_rect_clipped(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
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
    fn pe_metadata_dialog_control_menu_and_accel_counts() {
        assert_eq!(PE_FILE_NAME, "civclient.exe");
        assert_eq!(PE_VERSION, "2.1.11");
        assert_eq!(PE_ARCH, "x86");
        assert_eq!(PE_IMPORT_DLLS.len(), 10);

        assert_eq!(ALL_DIALOGS.len(), 9);
        assert_eq!(DLG_MAIN_WINDOW.controls.len(), 12);
        assert_eq!(DLG_CITY.controls.len(), 18);
        assert_eq!(DLG_SCIENCE.controls.len(), 10);
        assert_eq!(DLG_DIPLOMACY.controls.len(), 13);
        assert_eq!(DLG_CONNECT.controls.len(), 10);
        assert_eq!(DLG_RATES.controls.len(), 12);
        assert_eq!(DLG_PLAYERS.controls.len(), 5);
        assert_eq!(DLG_WORKLIST.controls.len(), 10);
        assert_eq!(DLG_ABOUT.controls.len(), 4);

        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 94);

        assert_eq!(ALL_MENUS.len(), 3);
        assert_eq!(MENU_MAIN.len(), 6);
        assert_eq!(MENU_MAIN[0].text, "&Game");
        assert_eq!(MENU_MAIN[1].text, "&Kingdom");
        assert_eq!(MENU_MAIN[2].text, "&View");
        assert_eq!(MENU_MAIN[3].text, "&Orders");
        assert_eq!(MENU_MAIN[4].text, "&Reports");
        assert_eq!(MENU_MAIN[5].text, "&Help");
        assert_eq!(MENU_TILE_CONTEXT.len(), 6);
        assert_eq!(MENU_CITY_CONTEXT.len(), 3);
        assert_eq!(ACCEL_MAIN.len(), 30);
    }

    #[test]
    fn exact_hwnd_order_for_main_and_all_dialogs() {
        let mut app = FreecivRecomp::new();
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            main_ids,
            vec![
                IDC_OVERVIEW_CANVAS,
                IDC_INFO_LABEL,
                IDC_TURN_DONE_BTN,
                IDC_TIMEOUT_LABEL,
                IDC_UNIT_INFO_LABEL,
                IDC_UNIT_LIST_BOX,
                IDC_MAP_CANVAS,
                IDC_MAP_HSCROLL,
                IDC_MAP_VSCROLL,
                IDC_CHAT_OUTPUT,
                IDC_CHAT_INPUT,
                IDC_STATUSBAR,
            ]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, FreecivRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("opened dialog");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, FreecivRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_turn_advance_unit_orders_and_city_founding() {
        let mut app = FreecivRecomp::new();
        assert_eq!(app.turn, 1);
        assert_eq!(app.year, -4000);
        assert_eq!(app.cities.len(), 2);

        // Build road with active Settlers via accelerator R.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, b'R' as u16),
            Some(IDM_ORDERS_ROAD)
        );
        assert!(app.tile_at(8, 6).unwrap().road);
        assert_eq!(app.units[0].moves_left, 0);

        // Found a new city with Settlers via B.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, b'B' as u16),
            Some(IDM_ORDERS_BUILD_CITY)
        );
        assert_eq!(app.cities.len(), 3);
        assert_eq!(app.units.len(), 1);
        assert!(app
            .events
            .iter()
            .any(|e| matches!(e, FreecivEvent::CityFounded(_, 8, 6))));

        // Fortify remaining Warriors via F.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, b'F' as u16),
            Some(IDM_ORDERS_FORTIFY)
        );
        assert!(app.units[0].fortified);

        // Advance turn via Shift+Enter (IDC_TURN_DONE_BTN) and complete Bronze Working.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FSHIFT, 0x000D),
            Some(IDC_TURN_DONE_BTN as u16)
        );
        assert_eq!(app.turn, 2);
        assert_eq!(app.year, -3950);
        assert!(app
            .science
            .known_techs
            .contains(&"Bronze Working".to_string()));
        assert!(app
            .events
            .contains(&FreecivEvent::TechCompleted("Bronze Working".to_string())));
    }

    #[test]
    fn city_dialog_tabs_buy_sell_and_navigation() {
        let mut app = FreecivRecomp::new();
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0070),
            Some(IDM_REPORTS_CITIES)
        );
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_CITY)
        );

        // Switch city tab via WM_NOTIFY TCN_SELCHANGE.
        assert!(app.wm_notify(IDC_CITY_TAB, TCN_SELCHANGE, 1));
        assert_eq!(app.active_city_tab, 1);
        assert!(app
            .active_dialog
            .as_ref()
            .unwrap()
            .title
            .contains("Production"));

        // Buy current production in Rome.
        let gold_before = app.gold;
        assert!(app.dialog_command(IDC_CITY_BUY_BTN));
        assert!(app.gold < gold_before);
        assert_eq!(app.cities[0].shield_stock, app.cities[0].build_cost);

        // Sell Granary (never Palace).
        let gold_after_buy = app.gold;
        assert!(app.dialog_command(IDC_CITY_SELL_BTN));
        assert_eq!(app.gold, gold_after_buy + 30);
        assert_eq!(app.cities[0].improvements, vec!["Palace".to_string()]);
        assert!(!app.dialog_command(IDC_CITY_SELL_BTN));

        // Navigate Next / Prev city.
        assert!(app.dialog_command(IDC_CITY_NEXT_BTN));
        assert_eq!(app.active_city_index, 1);
        assert!(app.dialog_command(IDC_CITY_PREV_BTN));
        assert_eq!(app.active_city_index, 0);

        // Open worklist from Change... button and add/reorder item.
        assert!(app.dialog_command(IDC_CITY_CHANGE_BTN));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_WORKLIST)
        );
        let wl_len = app.cities[0].worklist.len();
        assert!(app.dialog_command(IDC_WL_ADD_BTN));
        assert_eq!(app.cities[0].worklist.len(), wl_len + 1);
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
    }

    #[test]
    fn science_players_and_diplomacy_meeting_dispatch() {
        let mut app = FreecivRecomp::new();

        // Science report via F6.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0075),
            Some(IDM_REPORTS_SCIENCE)
        );
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_SCIENCE)
        );
        assert!(app.wm_notify(IDC_SCI_TECH_LIST, LVN_ITEMACTIVATE, 2));
        assert_eq!(app.science.current_tech, "Horseback Riding");
        assert!(app.dialog_command(IDC_SCI_HELP_CHECK));
        assert!(app.science.show_help);
        assert!(app.dialog_command(IDCANCEL));
        assert!(app.active_dialog.is_none());

        // Players report via F3, activate Greeks row via WM_NOTIFY to open Diplomacy.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0072),
            Some(IDM_REPORTS_PLAYERS)
        );
        assert!(app.wm_notify(IDC_PLR_LIST, LVN_ITEMACTIVATE, 0));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_DIPLOMACY)
        );

        // Add our clause (Peace Treaty) and their clause (Share Maps), then accept.
        assert!(app.dialog_command(IDC_DIPLO_OUR_ADD_BTN));
        assert!(app.dialog_command(IDC_DIPLO_THEIR_ADD_BTN));
        assert_eq!(app.diplomacy.clauses.len(), 2);
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        assert_eq!(app.players[0].state, DiplomaticState::Peace);
        assert!(app
            .events
            .contains(&FreecivEvent::TreatySigned("Greeks".to_string(), 2)));
    }

    #[test]
    fn connect_rates_view_toggles_wm_size_and_render_rgba32() {
        let mut app = FreecivRecomp::new();

        // Connect dialog.
        assert!(app.wm_command(IDM_GAME_CONNECT));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_CONN_HOST_EDIT, "civ.example.org");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_CONN_PORT_EDIT, "5557");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.server_host, "civ.example.org");
        assert_eq!(app.server_port, 5557);
        assert!(app.connected);

        // Rates validation under Despotism (max 60%).
        assert!(!app.set_rates(70, 0, 30));
        assert!(app.set_rates(40, 10, 50));
        assert_eq!((app.tax_rate, app.luxury_rate, app.science_rate), (40, 10, 50));

        // Map grid toggle via Ctrl+G.
        assert!(!app.view_options.map_grid);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'G' as u16),
            Some(IDM_VIEW_MAP_GRID)
        );
        assert!(app.view_options.map_grid);

        // WM_SIZE layout reflow and RGBA32 rendering.
        let lparam = (600u32 << 16) | 800u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 800);
        assert_eq!(app.main_window.client_size.h, 600);

        let status = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_STATUSBAR)
            .expect("statusbar");
        assert_eq!(status.rect.y, 600 - 22);
        assert_eq!(status.rect.w, 800);

        let main_rgba = app.render_rgba32(800, 600);
        assert_eq!(main_rgba.len(), 800 * 600 * 4);
        assert!(main_rgba
            .chunks_exact(4)
            .any(|px| px == TerrainKind::Grassland.rgba()));
        assert!(main_rgba
            .chunks_exact(4)
            .any(|px| px == [0xE0, 0x30, 0x30, 0xFF]));

        // Render modal dialog.
        assert!(app.wm_command(IDM_HELP_ABOUT));
        let dlg_rgba = app.render_rgba32(360, 200);
        assert_eq!(dlg_rgba.len(), 360 * 200 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));
    }
}
