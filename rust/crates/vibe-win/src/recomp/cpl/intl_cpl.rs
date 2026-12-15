//! Reassembled Windows `intl.cpl` (Regional and Language Options Control Panel Applet).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates extracted from `intl.cpl`
//! (`DLG_INTL_PROPSHEET`, `DLG_GENERALPAGE`, `DLG_LANGUAGESPAGE`, `DLG_ADVANCEDPAGE`,
//! `DLG_NUMBERSPAGE`, `DLG_CURRENCYPAGE`, `DLG_TIMEPAGE`, `DLG_DATEPAGE`,
//! `DLG_INPUT_LOCALES`), `RecompControlSpec` arrays with exact DLU geometry,
//! `RT_MENU` hierarchies (`MENU_INTL_SYSTEM`, `MENU_CODEPAGE_CONTEXT`), and
//! `RT_ACCELERATOR` entries (`ACCEL_INTL_CPL`).
//!
//! `IntlCplRecomp` drives live `crate::recomp::RecompDialogTree::from_spec` trees in
//! exact `DLGTEMPLATE` HWND order, implements Win32 `WM_COMMAND`, `WM_NOTIFY`,
//! `WM_SIZE`, `WM_INITDIALOG`, and `WM_CLOSE` dispatch across the Regional Options,
//! Languages, and Advanced tabs plus Customize and Input Languages sub-dialogs,
//! dynamically formats number/currency/time/date previews, and renders RGBA32 frames
//! via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (intl.cpl)
// ============================================================================

pub const PE_FILE_NAME: &str = "intl.cpl";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const CPL_ENTRY_EXPORT: &str = "CPlApplet";
pub const PE_DIALOG_COUNT: usize = 9;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 8;

// Dialog resource IDs (intl.cpl)
pub const IDD_INTL_PROPSHEET: u32 = 100;
pub const IDD_GENERALPAGE: u32 = 101;
pub const IDD_LANGUAGESPAGE: u32 = 102;
pub const IDD_ADVANCEDPAGE: u32 = 103;
pub const IDD_NUMBERSPAGE: u32 = 104;
pub const IDD_CURRENCYPAGE: u32 = 105;
pub const IDD_TIMEPAGE: u32 = 106;
pub const IDD_DATEPAGE: u32 = 107;
pub const IDD_INPUT_LOCALES: u32 = 108;

// Menu resource IDs
pub const IDR_INTL_SYSTEM_MENU: u32 = 300;
pub const IDR_CODEPAGE_CONTEXT_MENU: u32 = 301;

// Standard dialog & property sheet button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;
pub const IDC_PROPSHEET_TAB: u32 = 12320;
pub const IDC_APPLY: u32 = 12321;
pub const IDC_STATIC: u32 = 0xFFFF_FFFF;

// Regional Options tab controls (IDD_GENERALPAGE = 101)
pub const IDC_LANGUAGELIST: u32 = 1021;
pub const IDC_SETUP_BUTTON: u32 = 1022;
pub const IDC_NUMSAMPLE_EDIT: u32 = 1023;
pub const IDC_CURRSAMPLE_EDIT: u32 = 1024;
pub const IDC_TIMESAMPLE_EDIT: u32 = 1025;
pub const IDC_SHORTTIMESAMPLE_EDIT: u32 = 1026;
pub const IDC_FULLTIMESAMPLE_EDIT: u32 = 1027;
pub const IDC_LOCATION_COMBO: u32 = 1028;

// Languages tab controls (IDD_LANGUAGESPAGE = 102)
pub const IDC_DETAILS_BUTTON: u32 = 1031;
pub const IDC_INST_FILES_FOR_RTOL_LANG: u32 = 1032;
pub const IDC_INST_FILES_FOR_ASIAN: u32 = 1033;
pub const IDC_UI_LANGUAGE_COMBO: u32 = 1034;

// Advanced tab controls (IDD_ADVANCEDPAGE = 103)
pub const IDC_NONUNICODE_COMBO: u32 = 1041;
pub const IDC_CONV_TABLES_LIST: u32 = 1042;
pub const IDC_APPLY_CUR_USER_DEF_PROFILE: u32 = 1043;

// Customize: Numbers sub-dialog controls (IDD_NUMBERSPAGE = 104)
pub const IDC_NUMBERSPOSSAMPLE: u32 = 1051;
pub const IDC_NUMBERSNEGSAMPLE: u32 = 1052;
pub const IDC_NUMBERDSYMBOL: u32 = 1053;
pub const IDC_NUMBERSNDIGDEC: u32 = 1054;
pub const IDC_NUMBERSDIGITGRSYM: u32 = 1055;
pub const IDC_NUMBERSDGROUPING: u32 = 1056;
pub const IDC_NUMBERSNSIGNSYM: u32 = 1057;
pub const IDC_NUMBERSNNUMFMT: u32 = 1058;
pub const IDC_NUMBERSDISPLEADZER: u32 = 1059;
pub const IDC_NUMBERSLSEP: u32 = 1060;
pub const IDC_NUMBERSMEASSYS: u32 = 1061;
pub const IDC_CUST_TAB_CURRENCY: u32 = 1062;
pub const IDC_CUST_TAB_TIME: u32 = 1063;
pub const IDC_CUST_TAB_DATE: u32 = 1064;

// Customize: Currency sub-dialog controls (IDD_CURRENCYPAGE = 105)
pub const IDC_CURRENCYPOSSAMPLE: u32 = 1071;
pub const IDC_CURRENCYNEGSAMPLE: u32 = 1072;
pub const IDC_CURRENCYSYMBOL: u32 = 1073;
pub const IDC_CURRENCYPOSVALUE: u32 = 1074;
pub const IDC_CURRENCYNEGVALUE: u32 = 1075;
pub const IDC_CURRENCYDECSEP: u32 = 1076;
pub const IDC_CURRENCYDECNUM: u32 = 1077;
pub const IDC_CURRENCYGRPSEP: u32 = 1078;
pub const IDC_CURRENCYGRPNUM: u32 = 1079;

// Customize: Time sub-dialog controls (IDD_TIMEPAGE = 106)
pub const IDC_TIMESAMPLE: u32 = 1081;
pub const IDC_TIMEFORMAT: u32 = 1082;
pub const IDC_TIMESEPARATOR: u32 = 1083;
pub const IDC_TIMEAMSYMBOL: u32 = 1084;
pub const IDC_TIMEPMSYMBOL: u32 = 1085;

// Customize: Date sub-dialog controls (IDD_DATEPAGE = 107)
pub const IDC_SHRTDATE_YEAR_EDIT: u32 = 1091;
pub const IDC_SHRTDATE_YEAR_UPDOWN: u32 = 1092;
pub const IDC_SHRTDATESAMPLE_EDIT: u32 = 1093;
pub const IDC_SHRTDATEFMT_COMBO: u32 = 1094;
pub const IDC_SHRTDATESEP_COMBO: u32 = 1095;
pub const IDC_LONGDATESAMPLE_EDIT: u32 = 1096;
pub const IDC_LONGDATEFMT_COMBO: u32 = 1097;

// Text Services and Input Languages modal controls (IDD_INPUT_LOCALES = 108)
pub const IDC_DEFAULT_INPUT_COMBO: u32 = 1101;
pub const IDC_INSTALLED_SERVICES_LIST: u32 = 1102;
pub const IDC_INPUT_ADD_BTN: u32 = 1103;
pub const IDC_INPUT_REMOVE_BTN: u32 = 1104;
pub const IDC_INPUT_PROPS_BTN: u32 = 1105;
pub const IDC_LANG_BAR_BTN: u32 = 1106;
pub const IDC_KEY_SETTINGS_BTN: u32 = 1107;

// Menu & Accelerator command IDs
pub const IDM_SYS_RESTORE: u32 = 42001;
pub const IDM_SYS_MOVE: u32 = 42002;
pub const IDM_SYS_CLOSE: u32 = 42003;
pub const IDM_HELP_TOPICS: u32 = 42004;
pub const IDM_HELP_WHATS_THIS: u32 = 42005;
pub const IDM_TAB_NEXT: u32 = 42010;
pub const IDM_TAB_PREV: u32 = 42011;
pub const IDM_CP_TOGGLE: u32 = 42020;
pub const IDM_CP_SELECT_ALL: u32 = 42021;
pub const IDM_CP_RESET_DEFAULTS: u32 = 42022;
pub const IDM_CP_PROPERTIES: u32 = 42023;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;

// Win32 Control Notification codes
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;
pub const NM_CLICK: i32 = -2;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;
pub const TCN_SELCHANGE: i32 = -551;
pub const UDN_DELTAPOS: i32 = -722;

// NLS / Registry commit event IDs emitted on Apply/OK
pub const NLS_EVENT_USER_LOCALE: u32 = 0x1001;
pub const NLS_EVENT_GEO_LOCATION: u32 = 0x1002;
pub const NLS_EVENT_NUMBER_FORMAT: u32 = 0x1003;
pub const NLS_EVENT_CURRENCY_FORMAT: u32 = 0x1004;
pub const NLS_EVENT_TIME_FORMAT: u32 = 0x1005;
pub const NLS_EVENT_DATE_FORMAT: u32 = 0x1006;
pub const NLS_EVENT_COMPLEX_SCRIPT: u32 = 0x1007;
pub const NLS_EVENT_EAST_ASIAN: u32 = 0x1008;
pub const NLS_EVENT_UI_LANGUAGE: u32 = 0x1009;
pub const NLS_EVENT_INPUT_LOCALES: u32 = 0x100A;
pub const NLS_EVENT_NONUNICODE_LOCALE: u32 = 0x100B;
pub const NLS_EVENT_CODEPAGE_TABLES: u32 = 0x100C;
pub const NLS_EVENT_DEFAULT_PROFILE: u32 = 0x100D;

// Win32 Window & Control Styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SHELLFONT: u32 = 0x0000_0048;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;
pub const BS_TOP: u32 = 0x0000_0400;
pub const BS_MULTILINE: u32 = 0x0000_2000;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const SS_RIGHT: u32 = 0x0000_0002;

pub const ES_LEFT: u32 = 0x0000_0000;
pub const ES_RIGHT: u32 = 0x0000_0002;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;
pub const ES_READONLY: u32 = 0x0000_0800;
pub const ES_NUMBER: u32 = 0x0000_2000;

pub const CBS_DROPDOWN: u32 = 0x0000_0002;
pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
pub const CBS_SORT: u32 = 0x0000_0100;

pub const UDS_SETBUDDYINT: u32 = 0x0000_0002;
pub const UDS_ALIGNRIGHT: u32 = 0x0000_0004;
pub const UDS_AUTOBUDDY: u32 = 0x0000_0010;
pub const UDS_ARROWKEYS: u32 = 0x0000_0020;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

// Menu flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_A: u16 = 0x41;
pub const VK_C: u16 = 0x43;
pub const VK_D: u16 = 0x44;
pub const VK_F1: u16 = 0x70;

// Windows XP Luna dialog face background color (#ECE9D8)
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];

// ============================================================================
// Embedded Authentic Win32 RT_DIALOG Templates (intl.cpl)
// ============================================================================

/// `IDD_INTL_PROPSHEET` (100): Regional and Language Options property sheet frame.
pub const CONTROLS_INTL_PROPSHEET: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROPSHEET_TAB,
        class_name: "SysTabControl32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 250,
        cy: 228,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 99,
        y: 241,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 153,
        y: 241,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 207,
        y: 241,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_INTL_PROPSHEET: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_INTL_PROPSHEET,
    title: "Regional and Language Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 264,
    cy: 262,
    controls: CONTROLS_INTL_PROPSHEET,
};

/// `IDD_GENERALPAGE` (101): Regional Options tab (Standards and formats, Location).
pub const CONTROLS_GENERALPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Standards and formats",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 236,
        cy: 154,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "This option affects how some programs format numbers, currencies, dates, and time.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 17,
        cx: 220,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select an item to match its preferences, or click Customize to choose your own formats:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 37,
        cx: 220,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_LANGUAGELIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST | CBS_SORT,
        ex_style: 0,
        x: 14,
        y: 56,
        cx: 160,
        cy: 85,
    },
    RecompControlSpec {
        id: IDC_SETUP_BUTTON,
        class_name: "BUTTON",
        text: "&Customize...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 178,
        y: 56,
        cx: 55,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Samples",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 74,
        cx: 220,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Number:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 86,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMSAMPLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 66,
        y: 84,
        cx: 167,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Currency:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 100,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRSAMPLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 66,
        y: 98,
        cx: 167,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Time:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 114,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TIMESAMPLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 66,
        y: 112,
        cx: 167,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Short date:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 128,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SHORTTIMESAMPLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 66,
        y: 126,
        cx: 167,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Long date:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 142,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FULLTIMESAMPLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 66,
        y: 140,
        cx: 167,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Location",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 163,
        cx: 236,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "To help services provide you with local information, such as news and weather, select your present location:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 174,
        cx: 219,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_LOCATION_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST | CBS_SORT,
        ex_style: 0,
        x: 14,
        y: 194,
        cx: 219,
        cy: 80,
    },
];

pub const DLG_GENERALPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GENERALPAGE,
    title: "Regional Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 215,
    controls: CONTROLS_GENERALPAGE,
};

/// `IDD_LANGUAGESPAGE` (102): Languages tab (Input languages, Supplemental support, MUI).
pub const CONTROLS_LANGUAGESPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Text services and input languages",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 236,
        cy: 62,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "To view or change the languages and methods you can use to enter text, click Details.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 19,
        cx: 219,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_DETAILS_BUTTON,
        class_name: "BUTTON",
        text: "&Details...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 178,
        y: 46,
        cx: 55,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Supplemental language support",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 74,
        cx: 236,
        cy: 84,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Most languages are installed by default. To install additional languages, select the appropriate check box below.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 86,
        cx: 219,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_INST_FILES_FOR_RTOL_LANG,
        class_name: "BUTTON",
        text: "Install files for &complex script and right-to-left languages (including Thai)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX | BS_MULTILINE | BS_TOP,
        ex_style: 0,
        x: 14,
        y: 110,
        cx: 219,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_INST_FILES_FOR_ASIAN,
        class_name: "BUTTON",
        text: "Install files for East &Asian languages",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 134,
        cx: 219,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Language used in menus and dialogs",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 164,
        cx: 236,
        cy: 46,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select a language for menus and dialogs:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 176,
        cx: 219,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UI_LANGUAGE_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 14,
        y: 190,
        cx: 219,
        cy: 60,
    },
];

pub const DLG_LANGUAGESPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LANGUAGESPAGE,
    title: "Languages",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 215,
    controls: CONTROLS_LANGUAGESPAGE,
};

/// `IDD_ADVANCEDPAGE` (103): Advanced tab (Non-Unicode language, Code page conversion tables).
pub const CONTROLS_ADVANCEDPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Language for non-Unicode programs",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 236,
        cy: 66,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select a language to match the language version of the non-Unicode programs you want to use:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 17,
        cx: 219,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_NONUNICODE_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST | CBS_SORT,
        ex_style: 0,
        x: 14,
        y: 42,
        cx: 219,
        cy: 85,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Code page conversion tables",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 76,
        cx: 236,
        cy: 90,
    },
    RecompControlSpec {
        id: IDC_CONV_TABLES_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_VSCROLL
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 14,
        y: 89,
        cx: 219,
        cy: 70,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Default user account settings",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 170,
        cx: 236,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_APPLY_CUR_USER_DEF_PROFILE,
        class_name: "BUTTON",
        text: "Apply all settings to the &current user account and to the default user profile",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX | BS_MULTILINE | BS_TOP,
        ex_style: 0,
        x: 14,
        y: 182,
        cx: 219,
        cy: 22,
    },
];

pub const DLG_ADVANCEDPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADVANCEDPAGE,
    title: "Advanced",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 215,
    controls: CONTROLS_ADVANCEDPAGE,
};

/// `IDD_NUMBERSPAGE` (104): Customize Regional Options -> Numbers tab.
pub const CONTROLS_NUMBERSPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Sample",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 232,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Positive:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 20,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSPOSSAMPLE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 48,
        y: 18,
        cx: 68,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Negative:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 122,
        y: 20,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSNEGSAMPLE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 158,
        y: 18,
        cx: 74,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Decimal symbol:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 48,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERDSYMBOL,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 132,
        y: 46,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "No. of digits af&ter decimal:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 64,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSNDIGDEC,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 62,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Digit &grouping symbol:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 80,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSDIGITGRSYM,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 132,
        y: 78,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "D&igit grouping:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 96,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSDGROUPING,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 94,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "N&egative sign symbol:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 112,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSNSIGNSYM,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 132,
        y: 110,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Negative number &format:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 128,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSNNUMFMT,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 126,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Display leading &zeros:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 144,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSDISPLEADZER,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 142,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&List separator:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 160,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSLSEP,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 132,
        y: 158,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Measurement system:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 176,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NUMBERSMEASSYS,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 174,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_CUST_TAB_CURRENCY,
        class_name: "BUTTON",
        text: "Currency",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 196,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CUST_TAB_TIME,
        class_name: "BUTTON",
        text: "Time",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 50,
        y: 196,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CUST_TAB_DATE,
        class_name: "BUTTON",
        text: "Date",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 87,
        y: 196,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 135,
        y: 196,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 189,
        y: 196,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_NUMBERSPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NUMBERSPAGE,
    title: "Customize Regional Options - Numbers",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 218,
    controls: CONTROLS_NUMBERSPAGE,
};

/// `IDD_CURRENCYPAGE` (105): Customize Regional Options -> Currency tab.
pub const CONTROLS_CURRENCYPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Sample",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 232,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Positive:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 20,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYPOSSAMPLE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 48,
        y: 18,
        cx: 68,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Negative:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 122,
        y: 20,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYNEGSAMPLE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 158,
        y: 18,
        cx: 74,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Currency symbol:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 50,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYSYMBOL,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 132,
        y: 48,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Positive currency format:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 68,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYPOSVALUE,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 66,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Negative currency format:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 86,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYNEGVALUE,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 84,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Decimal symbol:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 104,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYDECSEP,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 132,
        y: 102,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "No. of digits &after decimal:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 122,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYDECNUM,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 120,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Digit &grouping symbol:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 140,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYGRPSEP,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 132,
        y: 138,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "D&igit grouping:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 158,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CURRENCYGRPNUM,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 156,
        cx: 107,
        cy: 60,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 135,
        y: 196,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 189,
        y: 196,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CURRENCYPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CURRENCYPAGE,
    title: "Customize Regional Options - Currency",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 218,
    controls: CONTROLS_CURRENCYPAGE,
};

/// `IDD_TIMEPAGE` (106): Customize Regional Options -> Time tab.
pub const CONTROLS_TIMEPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Sample",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 232,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Time sample:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 20,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TIMESAMPLE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 74,
        y: 18,
        cx: 158,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Time format:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 52,
        cx: 95,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TIMEFORMAT,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 112,
        y: 50,
        cx: 127,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Time &separator:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 70,
        cx: 95,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TIMESEPARATOR,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 112,
        y: 68,
        cx: 127,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "A&M symbol:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 88,
        cx: 95,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TIMEAMSYMBOL,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 112,
        y: 86,
        cx: 127,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&PM symbol:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 106,
        cx: 95,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TIMEPMSYMBOL,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 112,
        y: 104,
        cx: 127,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Time format notation: h = hour, m = minute, s = second, t = AM or PM (H = 24-hour clock).",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 132,
        cx: 232,
        cy: 22,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 135,
        y: 196,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 189,
        y: 196,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_TIMEPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TIMEPAGE,
    title: "Customize Regional Options - Time",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 218,
    controls: CONTROLS_TIMEPAGE,
};

/// `IDD_DATEPAGE` (107): Customize Regional Options -> Date tab.
pub const CONTROLS_DATEPAGE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Calendar",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 232,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "When a two-digit year is entered, interpret it as a year between 1930 and:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 18,
        cx: 165,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SHRTDATE_YEAR_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_RIGHT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 184,
        y: 20,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_SHRTDATE_YEAR_UPDOWN,
        class_name: "MSCTLS_UPDOWN32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | UDS_SETBUDDYINT
            | UDS_ALIGNRIGHT
            | UDS_AUTOBUDDY
            | UDS_ARROWKEYS,
        ex_style: 0,
        x: 222,
        y: 20,
        cx: 11,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Short date",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 54,
        cx: 232,
        cy: 72,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Short date sample:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 68,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SHRTDATESAMPLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 94,
        y: 66,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Short date &format:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 86,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SHRTDATEFMT_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 94,
        y: 84,
        cx: 138,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Date &separator:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 104,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SHRTDATESEP_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 94,
        y: 102,
        cx: 60,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Long date",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 131,
        cx: 232,
        cy: 58,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Long date sample:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 146,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LONGDATESAMPLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_LEFT | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 94,
        y: 144,
        cx: 138,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Long date format:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 164,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LONGDATEFMT_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWN,
        ex_style: 0,
        x: 94,
        y: 162,
        cx: 138,
        cy: 60,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 135,
        y: 196,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 189,
        y: 196,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_DATEPAGE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DATEPAGE,
    title: "Customize Regional Options - Date",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 218,
    controls: CONTROLS_DATEPAGE,
};

/// `IDD_INPUT_LOCALES` (108): Text Services and Input Languages dialog.
pub const CONTROLS_INPUT_LOCALES: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Default input language",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 232,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select one of the installed input languages to use when you start your computer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 18,
        cx: 218,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DEFAULT_INPUT_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 14,
        y: 36,
        cx: 218,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Installed services",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 60,
        cx: 232,
        cy: 100,
    },
    RecompControlSpec {
        id: IDC_INSTALLED_SERVICES_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_VSCROLL
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 14,
        y: 72,
        cx: 158,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_INPUT_ADD_BTN,
        class_name: "BUTTON",
        text: "A&dd...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 178,
        y: 72,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_INPUT_REMOVE_BTN,
        class_name: "BUTTON",
        text: "&Remove",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 178,
        y: 90,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_INPUT_PROPS_BTN,
        class_name: "BUTTON",
        text: "&Properties...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 178,
        y: 108,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_LANG_BAR_BTN,
        class_name: "BUTTON",
        text: "&Language Bar...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 168,
        cx: 74,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_KEY_SETTINGS_BTN,
        class_name: "BUTTON",
        text: "&Key Settings...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 86,
        y: 168,
        cx: 74,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 135,
        y: 196,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 189,
        y: 196,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_INPUT_LOCALES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_INPUT_LOCALES,
    title: "Text Services and Input Languages",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 218,
    controls: CONTROLS_INPUT_LOCALES,
};

pub const INTL_CPL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_INTL_PROPSHEET,
    &DLG_GENERALPAGE,
    &DLG_LANGUAGESPAGE,
    &DLG_ADVANCEDPAGE,
    &DLG_NUMBERSPAGE,
    &DLG_CURRENCYPAGE,
    &DLG_TIMEPAGE,
    &DLG_DATEPAGE,
    &DLG_INPUT_LOCALES,
];

// ============================================================================
// Embedded Authentic Win32 RT_MENU Hierarchies (intl.cpl)
// ============================================================================

pub const MENU_SYSTEM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SYS_RESTORE,
        flags: MF_STRING,
        text: "&Restore",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SYS_MOVE,
        flags: MF_STRING,
        text: "&Move",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SYS_CLOSE,
        flags: MF_STRING,
        text: "&Close\tAlt+F4",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_TOPICS,
        flags: MF_STRING,
        text: "&Regional and Language Help\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_WHATS_THIS,
        flags: MF_STRING,
        text: "&What's This?",
        children: &[],
    },
];

pub const MENU_INTL_SYSTEM: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&System",
        children: MENU_SYSTEM_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const MENU_CODEPAGE_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CP_TOGGLE,
        flags: MF_STRING,
        text: "&Toggle Code Page",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CP_SELECT_ALL,
        flags: MF_STRING,
        text: "Select &All Tables",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CP_RESET_DEFAULTS,
        flags: MF_STRING,
        text: "&Reset Default Tables",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CP_PROPERTIES,
        flags: MF_STRING,
        text: "&Properties...",
        children: &[],
    },
];

pub const INTL_CPL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDR_INTL_SYSTEM_MENU, MENU_INTL_SYSTEM),
    (IDR_CODEPAGE_CONTEXT_MENU, MENU_CODEPAGE_CONTEXT),
];

// ============================================================================
// Embedded Authentic Win32 RT_ACCELERATOR Entries (intl.cpl)
// ============================================================================

pub const ACCEL_INTL_CPL: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_TAB,
        cmd: IDM_TAB_NEXT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: VK_TAB,
        cmd: IDM_TAB_PREV as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_C,
        cmd: IDC_SETUP_BUTTON as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_D,
        cmd: IDC_DETAILS_BUTTON as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_A,
        cmd: IDC_APPLY as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_RETURN,
        cmd: IDOK as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDCANCEL as u16,
    },
];

// ============================================================================
// Authentic Win32 Locale, Location, Code Page & Input Language Models
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IntlTab {
    RegionalOptions = 0,
    Languages = 1,
    Advanced = 2,
}

impl IntlTab {
    pub const ALL: [Self; 3] = [Self::RegionalOptions, Self::Languages, Self::Advanced];

    pub const fn from_index(index: usize) -> Option<Self> {
        match index {
            0 => Some(Self::RegionalOptions),
            1 => Some(Self::Languages),
            2 => Some(Self::Advanced),
            _ => None,
        }
    }

    pub const fn index(self) -> usize {
        self as usize
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::RegionalOptions => "Regional Options",
            Self::Languages => "Languages",
            Self::Advanced => "Advanced",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::RegionalOptions => Self::Languages,
            Self::Languages => Self::Advanced,
            Self::Advanced => Self::RegionalOptions,
        }
    }

    pub const fn prev(self) -> Self {
        match self {
            Self::RegionalOptions => Self::Advanced,
            Self::Languages => Self::RegionalOptions,
            Self::Advanced => Self::Languages,
        }
    }

    pub const fn active_dialog(self) -> IntlCplActiveDialog {
        match self {
            Self::RegionalOptions => IntlCplActiveDialog::RegionalOptions,
            Self::Languages => IntlCplActiveDialog::Languages,
            Self::Advanced => IntlCplActiveDialog::Advanced,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IntlCplActiveDialog {
    PropertySheet,
    RegionalOptions,
    Languages,
    Advanced,
    CustomizeNumbers,
    CustomizeCurrency,
    CustomizeTime,
    CustomizeDate,
    InputLocales,
}

impl IntlCplActiveDialog {
    pub const fn res_id(self) -> u32 {
        match self {
            Self::PropertySheet => IDD_INTL_PROPSHEET,
            Self::RegionalOptions => IDD_GENERALPAGE,
            Self::Languages => IDD_LANGUAGESPAGE,
            Self::Advanced => IDD_ADVANCEDPAGE,
            Self::CustomizeNumbers => IDD_NUMBERSPAGE,
            Self::CustomizeCurrency => IDD_CURRENCYPAGE,
            Self::CustomizeTime => IDD_TIMEPAGE,
            Self::CustomizeDate => IDD_DATEPAGE,
            Self::InputLocales => IDD_INPUT_LOCALES,
        }
    }

    pub const fn spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::PropertySheet => &DLG_INTL_PROPSHEET,
            Self::RegionalOptions => &DLG_GENERALPAGE,
            Self::Languages => &DLG_LANGUAGESPAGE,
            Self::Advanced => &DLG_ADVANCEDPAGE,
            Self::CustomizeNumbers => &DLG_NUMBERSPAGE,
            Self::CustomizeCurrency => &DLG_CURRENCYPAGE,
            Self::CustomizeTime => &DLG_TIMEPAGE,
            Self::CustomizeDate => &DLG_DATEPAGE,
            Self::InputLocales => &DLG_INPUT_LOCALES,
        }
    }

    pub const fn is_modal(self) -> bool {
        matches!(
            self,
            Self::CustomizeNumbers
                | Self::CustomizeCurrency
                | Self::CustomizeTime
                | Self::CustomizeDate
                | Self::InputLocales
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeasurementSystem {
    Metric = 0,
    US = 1,
}

impl MeasurementSystem {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Metric => "Metric",
            Self::US => "U.S.",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocaleProfile {
    pub lcid: u32,
    pub name: &'static str,
    pub ansi_codepage: u32,
    pub decimal_symbol: &'static str,
    pub decimal_digits: u8,
    pub digit_grouping_symbol: &'static str,
    pub digit_grouping: &'static str,
    pub negative_sign: &'static str,
    pub negative_number_format: u8,
    pub leading_zero: bool,
    pub list_separator: &'static str,
    pub measurement: MeasurementSystem,
    pub currency_symbol: &'static str,
    pub currency_pos_format: u8,
    pub currency_neg_format: u8,
    pub currency_decimal_symbol: &'static str,
    pub currency_decimal_digits: u8,
    pub currency_group_symbol: &'static str,
    pub currency_grouping: &'static str,
    pub time_format: &'static str,
    pub time_separator: &'static str,
    pub am_symbol: &'static str,
    pub pm_symbol: &'static str,
    pub short_date_format: &'static str,
    pub date_separator: &'static str,
    pub long_date_format: &'static str,
}

pub const LOCALE_PROFILES: &[LocaleProfile] = &[
    LocaleProfile {
        lcid: 0x0409,
        name: "English (United States)",
        ansi_codepage: 1252,
        decimal_symbol: ".",
        decimal_digits: 2,
        digit_grouping_symbol: ",",
        digit_grouping: "123,456,789",
        negative_sign: "-",
        negative_number_format: 1,
        leading_zero: true,
        list_separator: ",",
        measurement: MeasurementSystem::US,
        currency_symbol: "$",
        currency_pos_format: 0,
        currency_neg_format: 0,
        currency_decimal_symbol: ".",
        currency_decimal_digits: 2,
        currency_group_symbol: ",",
        currency_grouping: "123,456,789",
        time_format: "h:mm:ss tt",
        time_separator: ":",
        am_symbol: "AM",
        pm_symbol: "PM",
        short_date_format: "M/d/yyyy",
        date_separator: "/",
        long_date_format: "dddd, MMMM dd, yyyy",
    },
    LocaleProfile {
        lcid: 0x0809,
        name: "English (United Kingdom)",
        ansi_codepage: 1252,
        decimal_symbol: ".",
        decimal_digits: 2,
        digit_grouping_symbol: ",",
        digit_grouping: "123,456,789",
        negative_sign: "-",
        negative_number_format: 1,
        leading_zero: true,
        list_separator: ",",
        measurement: MeasurementSystem::Metric,
        currency_symbol: "GBP ",
        currency_pos_format: 0,
        currency_neg_format: 1,
        currency_decimal_symbol: ".",
        currency_decimal_digits: 2,
        currency_group_symbol: ",",
        currency_grouping: "123,456,789",
        time_format: "HH:mm:ss",
        time_separator: ":",
        am_symbol: "AM",
        pm_symbol: "PM",
        short_date_format: "dd/MM/yyyy",
        date_separator: "/",
        long_date_format: "dd MMMM yyyy",
    },
    LocaleProfile {
        lcid: 0x0407,
        name: "German (Germany)",
        ansi_codepage: 1252,
        decimal_symbol: ",",
        decimal_digits: 2,
        digit_grouping_symbol: ".",
        digit_grouping: "123.456.789",
        negative_sign: "-",
        negative_number_format: 1,
        leading_zero: true,
        list_separator: ";",
        measurement: MeasurementSystem::Metric,
        currency_symbol: "EUR",
        currency_pos_format: 3,
        currency_neg_format: 8,
        currency_decimal_symbol: ",",
        currency_decimal_digits: 2,
        currency_group_symbol: ".",
        currency_grouping: "123.456.789",
        time_format: "HH:mm:ss",
        time_separator: ":",
        am_symbol: "",
        pm_symbol: "",
        short_date_format: "dd.MM.yyyy",
        date_separator: ".",
        long_date_format: "dddd, d. MMMM yyyy",
    },
    LocaleProfile {
        lcid: 0x040C,
        name: "French (France)",
        ansi_codepage: 1252,
        decimal_symbol: ",",
        decimal_digits: 2,
        digit_grouping_symbol: " ",
        digit_grouping: "123 456 789",
        negative_sign: "-",
        negative_number_format: 1,
        leading_zero: true,
        list_separator: ";",
        measurement: MeasurementSystem::Metric,
        currency_symbol: "EUR",
        currency_pos_format: 3,
        currency_neg_format: 8,
        currency_decimal_symbol: ",",
        currency_decimal_digits: 2,
        currency_group_symbol: " ",
        currency_grouping: "123 456 789",
        time_format: "HH:mm:ss",
        time_separator: ":",
        am_symbol: "",
        pm_symbol: "",
        short_date_format: "dd/MM/yyyy",
        date_separator: "/",
        long_date_format: "dddd d MMMM yyyy",
    },
    LocaleProfile {
        lcid: 0x0411,
        name: "Japanese (Japan)",
        ansi_codepage: 932,
        decimal_symbol: ".",
        decimal_digits: 2,
        digit_grouping_symbol: ",",
        digit_grouping: "123,456,789",
        negative_sign: "-",
        negative_number_format: 1,
        leading_zero: true,
        list_separator: ",",
        measurement: MeasurementSystem::Metric,
        currency_symbol: "JPY ",
        currency_pos_format: 0,
        currency_neg_format: 1,
        currency_decimal_symbol: ".",
        currency_decimal_digits: 0,
        currency_group_symbol: ",",
        currency_grouping: "123,456,789",
        time_format: "H:mm:ss",
        time_separator: ":",
        am_symbol: "AM",
        pm_symbol: "PM",
        short_date_format: "yyyy/MM/dd",
        date_separator: "/",
        long_date_format: "yyyy/MM/dd dddd",
    },
    LocaleProfile {
        lcid: 0x0419,
        name: "Russian (Russia)",
        ansi_codepage: 1251,
        decimal_symbol: ",",
        decimal_digits: 2,
        digit_grouping_symbol: " ",
        digit_grouping: "123 456 789",
        negative_sign: "-",
        negative_number_format: 1,
        leading_zero: true,
        list_separator: ";",
        measurement: MeasurementSystem::Metric,
        currency_symbol: "RUB",
        currency_pos_format: 3,
        currency_neg_format: 8,
        currency_decimal_symbol: ",",
        currency_decimal_digits: 2,
        currency_group_symbol: " ",
        currency_grouping: "123 456 789",
        time_format: "H:mm:ss",
        time_separator: ":",
        am_symbol: "",
        pm_symbol: "",
        short_date_format: "dd.MM.yyyy",
        date_separator: ".",
        long_date_format: "d MMMM yyyy",
    },
    LocaleProfile {
        lcid: 0x0804,
        name: "Chinese (PRC)",
        ansi_codepage: 936,
        decimal_symbol: ".",
        decimal_digits: 2,
        digit_grouping_symbol: ",",
        digit_grouping: "123,456,789",
        negative_sign: "-",
        negative_number_format: 1,
        leading_zero: true,
        list_separator: ",",
        measurement: MeasurementSystem::Metric,
        currency_symbol: "CNY ",
        currency_pos_format: 0,
        currency_neg_format: 1,
        currency_decimal_symbol: ".",
        currency_decimal_digits: 2,
        currency_group_symbol: ",",
        currency_grouping: "123,456,789",
        time_format: "H:mm:ss",
        time_separator: ":",
        am_symbol: "AM",
        pm_symbol: "PM",
        short_date_format: "yyyy-M-d",
        date_separator: "-",
        long_date_format: "yyyy-MM-dd",
    },
    LocaleProfile {
        lcid: 0x0412,
        name: "Korean (Korea)",
        ansi_codepage: 949,
        decimal_symbol: ".",
        decimal_digits: 2,
        digit_grouping_symbol: ",",
        digit_grouping: "123,456,789",
        negative_sign: "-",
        negative_number_format: 1,
        leading_zero: true,
        list_separator: ",",
        measurement: MeasurementSystem::Metric,
        currency_symbol: "KRW ",
        currency_pos_format: 0,
        currency_neg_format: 1,
        currency_decimal_symbol: ".",
        currency_decimal_digits: 0,
        currency_group_symbol: ",",
        currency_grouping: "123,456,789",
        time_format: "tt h:mm:ss",
        time_separator: ":",
        am_symbol: "AM",
        pm_symbol: "PM",
        short_date_format: "yyyy-MM-dd",
        date_separator: "-",
        long_date_format: "yyyy-MM-dd dddd",
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GeoLocation {
    pub geo_id: u32,
    pub name: &'static str,
}

pub const GEO_LOCATIONS: &[GeoLocation] = &[
    GeoLocation { geo_id: 244, name: "United States" },
    GeoLocation { geo_id: 242, name: "United Kingdom" },
    GeoLocation { geo_id: 94, name: "Germany" },
    GeoLocation { geo_id: 84, name: "France" },
    GeoLocation { geo_id: 122, name: "Japan" },
    GeoLocation { geo_id: 203, name: "Russia" },
    GeoLocation { geo_id: 45, name: "China" },
    GeoLocation { geo_id: 134, name: "Korea" },
    GeoLocation { geo_id: 39, name: "Canada" },
    GeoLocation { geo_id: 12, name: "Australia" },
];

pub const UI_LANGUAGES: &[&str] = &[
    "English (United States)",
    "German (Germany)",
    "French (France)",
    "Japanese (Japan)",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CodePageEntry {
    pub code_page: u32,
    pub description: String,
    pub installed: bool,
    pub required: bool,
}

impl CodePageEntry {
    pub fn default_tables() -> Vec<Self> {
        vec![
            Self {
                code_page: 437,
                description: "437  (OEM - United States)".to_string(),
                installed: true,
                required: true,
            },
            Self {
                code_page: 850,
                description: "850  (OEM - Multilingual Latin I)".to_string(),
                installed: true,
                required: false,
            },
            Self {
                code_page: 852,
                description: "852  (OEM - Latin II)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 932,
                description: "932  (ANSI/OEM - Japanese Shift-JIS)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 936,
                description: "936  (ANSI/OEM - Simplified Chinese GBK)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 949,
                description: "949  (ANSI/OEM - Korean)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 950,
                description: "950  (ANSI/OEM - Traditional Chinese Big5)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 1250,
                description: "1250 (ANSI - Central Europe)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 1251,
                description: "1251 (ANSI - Cyrillic)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 1252,
                description: "1252 (ANSI - Latin I)".to_string(),
                installed: true,
                required: true,
            },
            Self {
                code_page: 1253,
                description: "1253 (ANSI - Greek)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 1254,
                description: "1254 (ANSI - Turkish)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 1255,
                description: "1255 (ANSI - Hebrew)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 1256,
                description: "1256 (ANSI - Arabic)".to_string(),
                installed: false,
                required: false,
            },
            Self {
                code_page: 20127,
                description: "20127 (US-ASCII 7-bit)".to_string(),
                installed: true,
                required: false,
            },
            Self {
                code_page: 28591,
                description: "28591 (ISO 8859-1 Latin I)".to_string(),
                installed: true,
                required: false,
            },
            Self {
                code_page: 65001,
                description: "65001 (UTF-8)".to_string(),
                installed: true,
                required: true,
            },
        ]
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InputLocaleEntry {
    pub klid: String,
    pub language: String,
    pub layout: String,
}

impl InputLocaleEntry {
    pub fn default_installed() -> Vec<Self> {
        vec![
            Self {
                klid: "0409:00000409".to_string(),
                language: "English (United States)".to_string(),
                layout: "US".to_string(),
            },
            Self {
                klid: "0409:00020409".to_string(),
                language: "English (United States)".to_string(),
                layout: "United States-International".to_string(),
            },
        ]
    }

    pub fn display_label(&self) -> String {
        format!("{} - {}", self.language, self.layout)
    }
}

pub const ADDITIONAL_INPUT_LOCALES: &[(&str, &str, &str)] = &[
    ("0809:00000809", "English (United Kingdom)", "United Kingdom"),
    ("0407:00000407", "German (Germany)", "German"),
    ("040C:0000040C", "French (France)", "French"),
    ("0411:E0010411", "Japanese (Japan)", "Microsoft IME Standard 2002"),
    ("0419:00000419", "Russian (Russia)", "Russian"),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IntlSettings {
    // Regional Options tab
    pub locale_index: usize,
    pub location_index: usize,

    // Customized Numbers
    pub decimal_symbol: String,
    pub decimal_digits: u8,
    pub digit_grouping_symbol: String,
    pub digit_grouping: String,
    pub negative_sign: String,
    pub negative_number_format: u8,
    pub leading_zero: bool,
    pub list_separator: String,
    pub measurement: MeasurementSystem,

    // Customized Currency
    pub currency_symbol: String,
    pub currency_pos_format: u8,
    pub currency_neg_format: u8,
    pub currency_decimal_symbol: String,
    pub currency_decimal_digits: u8,
    pub currency_group_symbol: String,
    pub currency_grouping: String,

    // Customized Time
    pub time_format: String,
    pub time_separator: String,
    pub am_symbol: String,
    pub pm_symbol: String,

    // Customized Date
    pub two_digit_year_max: u32,
    pub short_date_format: String,
    pub date_separator: String,
    pub long_date_format: String,

    // Languages tab
    pub install_complex_script: bool,
    pub install_east_asian: bool,
    pub ui_language_index: usize,
    pub input_locales: Vec<InputLocaleEntry>,
    pub default_input_index: usize,

    // Advanced tab
    pub non_unicode_locale_index: usize,
    pub code_pages: Vec<CodePageEntry>,
    pub apply_to_default_profile: bool,
}

impl Default for IntlSettings {
    fn default() -> Self {
        let mut s = Self {
            locale_index: 0,
            location_index: 0,
            decimal_symbol: String::new(),
            decimal_digits: 2,
            digit_grouping_symbol: String::new(),
            digit_grouping: String::new(),
            negative_sign: String::new(),
            negative_number_format: 1,
            leading_zero: true,
            list_separator: String::new(),
            measurement: MeasurementSystem::US,
            currency_symbol: String::new(),
            currency_pos_format: 0,
            currency_neg_format: 0,
            currency_decimal_symbol: String::new(),
            currency_decimal_digits: 2,
            currency_group_symbol: String::new(),
            currency_grouping: String::new(),
            time_format: String::new(),
            time_separator: String::new(),
            am_symbol: String::new(),
            pm_symbol: String::new(),
            two_digit_year_max: 2029,
            short_date_format: String::new(),
            date_separator: String::new(),
            long_date_format: String::new(),
            install_complex_script: false,
            install_east_asian: false,
            ui_language_index: 0,
            input_locales: InputLocaleEntry::default_installed(),
            default_input_index: 0,
            non_unicode_locale_index: 0,
            code_pages: CodePageEntry::default_tables(),
            apply_to_default_profile: false,
        };
        s.apply_locale_profile(0);
        s
    }
}

impl IntlSettings {
    pub fn apply_locale_profile(&mut self, index: usize) {
        let idx = index.min(LOCALE_PROFILES.len() - 1);
        let p = &LOCALE_PROFILES[idx];
        self.locale_index = idx;
        self.decimal_symbol = p.decimal_symbol.to_string();
        self.decimal_digits = p.decimal_digits;
        self.digit_grouping_symbol = p.digit_grouping_symbol.to_string();
        self.digit_grouping = p.digit_grouping.to_string();
        self.negative_sign = p.negative_sign.to_string();
        self.negative_number_format = p.negative_number_format;
        self.leading_zero = p.leading_zero;
        self.list_separator = p.list_separator.to_string();
        self.measurement = p.measurement;
        self.currency_symbol = p.currency_symbol.to_string();
        self.currency_pos_format = p.currency_pos_format;
        self.currency_neg_format = p.currency_neg_format;
        self.currency_decimal_symbol = p.currency_decimal_symbol.to_string();
        self.currency_decimal_digits = p.currency_decimal_digits;
        self.currency_group_symbol = p.currency_group_symbol.to_string();
        self.currency_grouping = p.currency_grouping.to_string();
        self.time_format = p.time_format.to_string();
        self.time_separator = p.time_separator.to_string();
        self.am_symbol = p.am_symbol.to_string();
        self.pm_symbol = p.pm_symbol.to_string();
        self.short_date_format = p.short_date_format.to_string();
        self.date_separator = p.date_separator.to_string();
        self.long_date_format = p.long_date_format.to_string();
    }

    pub fn current_locale(&self) -> &'static LocaleProfile {
        &LOCALE_PROFILES[self.locale_index.min(LOCALE_PROFILES.len() - 1)]
    }

    pub fn current_non_unicode_locale(&self) -> &'static LocaleProfile {
        &LOCALE_PROFILES[self.non_unicode_locale_index.min(LOCALE_PROFILES.len() - 1)]
    }

    pub fn current_location(&self) -> &'static GeoLocation {
        &GEO_LOCATIONS[self.location_index.min(GEO_LOCATIONS.len() - 1)]
    }

    pub fn format_positive_number(&self) -> String {
        let grouped = format!(
            "123{}456{}789",
            self.digit_grouping_symbol, self.digit_grouping_symbol
        );
        if self.decimal_digits == 0 {
            grouped
        } else {
            let zeros = "0".repeat(self.decimal_digits as usize);
            format!("{}{}{}", grouped, self.decimal_symbol, zeros)
        }
    }

    pub fn format_negative_number(&self) -> String {
        let pos = self.format_positive_number();
        match self.negative_number_format {
            0 => format!("({})", pos),
            1 => format!("{}{}", self.negative_sign, pos),
            2 => format!("{} {}", self.negative_sign, pos),
            3 => format!("{}{}", pos, self.negative_sign),
            _ => format!("{} {}", pos, self.negative_sign),
        }
    }

    pub fn format_positive_currency(&self) -> String {
        let grouped = format!(
            "123{}456{}789",
            self.currency_group_symbol, self.currency_group_symbol
        );
        let amount = if self.currency_decimal_digits == 0 {
            grouped
        } else {
            let zeros = "0".repeat(self.currency_decimal_digits as usize);
            format!("{}{}{}", grouped, self.currency_decimal_symbol, zeros)
        };
        match self.currency_pos_format {
            0 => format!("{}{}", self.currency_symbol, amount),
            1 => format!("{}{}", amount, self.currency_symbol),
            2 => format!("{} {}", self.currency_symbol, amount),
            _ => format!("{} {}", amount, self.currency_symbol),
        }
    }

    pub fn format_negative_currency(&self) -> String {
        let grouped = format!(
            "123{}456{}789",
            self.currency_group_symbol, self.currency_group_symbol
        );
        let amount = if self.currency_decimal_digits == 0 {
            grouped
        } else {
            let zeros = "0".repeat(self.currency_decimal_digits as usize);
            format!("{}{}{}", grouped, self.currency_decimal_symbol, zeros)
        };
        match self.currency_neg_format {
            0 => format!("({}{})", self.currency_symbol, amount),
            1 => format!("{}{}{}", self.negative_sign, self.currency_symbol, amount),
            8 => format!(
                "{}{} {}",
                self.negative_sign, amount, self.currency_symbol
            ),
            _ => format!("{}{}{}", self.negative_sign, self.currency_symbol, amount),
        }
    }

    pub fn format_time_sample(&self) -> String {
        // Sample time: 14:05:09 (2:05:09 PM)
        let sep = &self.time_separator;
        let fmt = self.time_format.as_str();
        if fmt.contains("HH") {
            format!("14{}05{}09", sep, sep)
        } else if fmt.contains('H') {
            format!("14{}05{}09", sep, sep)
        } else if fmt.starts_with("tt") {
            let pm = if self.pm_symbol.is_empty() {
                "PM"
            } else {
                self.pm_symbol.as_str()
            };
            format!("{} 2{}05{}09", pm, sep, sep)
        } else if fmt.contains("tt") {
            let pm = if self.pm_symbol.is_empty() {
                "PM"
            } else {
                self.pm_symbol.as_str()
            };
            format!("2{}05{}09 {}", sep, sep, pm)
        } else {
            format!("2{}05{}09", sep, sep)
        }
    }

    pub fn format_short_date_sample(&self) -> String {
        // Sample date: Monday, December 14, 2026
        let sep = &self.date_separator;
        match self.short_date_format.as_str() {
            "dd/MM/yyyy" | "dd.MM.yyyy" => format!("14{}12{}2026", sep, sep),
            "yyyy/MM/dd" | "yyyy-MM-dd" => format!("2026{}12{}14", sep, sep),
            "yyyy-M-d" => format!("2026{}12{}14", sep, sep),
            _ => format!("12{}14{}2026", sep, sep),
        }
    }

    pub fn format_long_date_sample(&self) -> String {
        match self.long_date_format.as_str() {
            "dd MMMM yyyy" => "14 December 2026".to_string(),
            "dddd, d. MMMM yyyy" => "Monday, 14. December 2026".to_string(),
            "dddd d MMMM yyyy" => "Monday 14 December 2026".to_string(),
            "yyyy/MM/dd dddd" => "2026/12/14 Monday".to_string(),
            "d MMMM yyyy" => "14 December 2026".to_string(),
            "yyyy-MM-dd" => "2026-12-14".to_string(),
            "yyyy-MM-dd dddd" => "2026-12-14 Monday".to_string(),
            _ => "Monday, December 14, 2026".to_string(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
}

// ============================================================================
// Live IntlCplRecomp State Machine
// ============================================================================

pub struct IntlCplRecomp {
    pub active_dialog: IntlCplActiveDialog,
    pub active_tab: IntlTab,
    pub base_hwnd: u32,
    pub sheet_tree: RecompDialogTree,
    pub dialog_tree: RecompDialogTree,
    pub committed: IntlSettings,
    pub pending: IntlSettings,
    pub modal_snapshot: Option<IntlSettings>,
    pub selected_codepage_index: usize,
    pub selected_input_service_index: usize,
    pub next_additional_input_idx: usize,
    pub dirty: bool,
    pub closed: bool,
    pub accepted: bool,
    pub reboot_required: bool,
    pub apply_count: u32,
    pub help_requests: u32,
    pub lang_bar_requests: u32,
    pub key_settings_requests: u32,
    pub input_props_requests: u32,
    pub cp_props_requests: u32,
    pub last_nls_events: Vec<u32>,
    pub setting_change_broadcasts: u32,
}

impl Default for IntlCplRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl IntlCplRecomp {
    pub const DEFAULT_BASE_HWND: u32 = 0x0004_0000;

    pub fn new() -> Self {
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let sheet_tree = RecompDialogTree::from_spec(
            &DLG_INTL_PROPSHEET,
            Self::DEFAULT_BASE_HWND,
            base_units,
        );
        let dialog_tree = RecompDialogTree::from_spec(
            &DLG_GENERALPAGE,
            Self::DEFAULT_BASE_HWND + 0x0100,
            base_units,
        );
        let committed = IntlSettings::default();
        let pending = committed.clone();
        let mut this = Self {
            active_dialog: IntlCplActiveDialog::RegionalOptions,
            active_tab: IntlTab::RegionalOptions,
            base_hwnd: Self::DEFAULT_BASE_HWND,
            sheet_tree,
            dialog_tree,
            committed,
            pending,
            modal_snapshot: None,
            selected_codepage_index: 0,
            selected_input_service_index: 0,
            next_additional_input_idx: 0,
            dirty: false,
            closed: false,
            accepted: false,
            reboot_required: false,
            apply_count: 0,
            help_requests: 0,
            lang_bar_requests: 0,
            key_settings_requests: 0,
            input_props_requests: 0,
            cp_props_requests: 0,
            last_nls_events: Vec::new(),
            setting_change_broadcasts: 0,
        };
        this.sync_active_tree();
        this
    }

    pub fn open_dialog(&mut self, dlg: IntlCplActiveDialog) {
        let prev_size = self.dialog_tree.client_size;
        if dlg.is_modal() && self.modal_snapshot.is_none() {
            self.modal_snapshot = Some(self.pending.clone());
        }
        self.active_dialog = dlg;
        let page_base = self.base_hwnd + 0x0100;
        self.dialog_tree =
            RecompDialogTree::from_spec(dlg.spec(), page_base, DialogBaseUnits::MS_SHELL_DLG_8);
        if prev_size.w > 0 && prev_size.h > 0 {
            self.dialog_tree.client_size = prev_size;
        }
        self.sync_active_tree();
    }

    pub fn select_tab(&mut self, tab: IntlTab) {
        self.modal_snapshot = None;
        self.active_tab = tab;
        self.open_dialog(tab.active_dialog());
    }

    fn set_control_checked(&mut self, control_id: u32, checked: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.checked = checked;
        }
    }

    fn set_control_enabled(&mut self, control_id: u32, enabled: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.enabled = enabled;
        }
    }

    fn set_sheet_enabled(&mut self, control_id: u32, enabled: bool) {
        if let Some(c) = self
            .sheet_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.enabled = enabled;
        }
    }

    fn mark_dirty(&mut self) {
        self.dirty = true;
        self.set_sheet_enabled(IDC_APPLY, true);
    }

    /// Synchronizes all live `RecompHwnd` control states with `self.pending`.
    pub fn sync_active_tree(&mut self) {
        self.set_sheet_enabled(IDC_APPLY, self.dirty);

        match self.active_dialog {
            IntlCplActiveDialog::PropertySheet => {}
            IntlCplActiveDialog::RegionalOptions => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_LANGUAGELIST,
                    self.pending.current_locale().name,
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMSAMPLE_EDIT,
                    self.pending.format_positive_number(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRSAMPLE_EDIT,
                    self.pending.format_positive_currency(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_TIMESAMPLE_EDIT,
                    self.pending.format_time_sample(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SHORTTIMESAMPLE_EDIT,
                    self.pending.format_short_date_sample(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_FULLTIMESAMPLE_EDIT,
                    self.pending.format_long_date_sample(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_LOCATION_COMBO,
                    self.pending.current_location().name,
                );
            }
            IntlCplActiveDialog::Languages => {
                self.set_control_checked(
                    IDC_INST_FILES_FOR_RTOL_LANG,
                    self.pending.install_complex_script,
                );
                self.set_control_checked(
                    IDC_INST_FILES_FOR_ASIAN,
                    self.pending.install_east_asian,
                );
                let ui_idx = self
                    .pending
                    .ui_language_index
                    .min(UI_LANGUAGES.len() - 1);
                self.dialog_tree
                    .set_dlg_item_text(IDC_UI_LANGUAGE_COMBO, UI_LANGUAGES[ui_idx]);
            }
            IntlCplActiveDialog::Advanced => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_NONUNICODE_COMBO,
                    self.pending.current_non_unicode_locale().name,
                );
                let cp_idx = self
                    .selected_codepage_index
                    .min(self.pending.code_pages.len().saturating_sub(1));
                if let Some(cp) = self.pending.code_pages.get(cp_idx) {
                    let marker = if cp.installed { "[x] " } else { "[ ] " };
                    self.dialog_tree.set_dlg_item_text(
                        IDC_CONV_TABLES_LIST,
                        format!("{}{}", marker, cp.description),
                    );
                }
                self.set_control_checked(
                    IDC_APPLY_CUR_USER_DEF_PROFILE,
                    self.pending.apply_to_default_profile,
                );
            }
            IntlCplActiveDialog::CustomizeNumbers => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSPOSSAMPLE,
                    self.pending.format_positive_number(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSNEGSAMPLE,
                    self.pending.format_negative_number(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERDSYMBOL,
                    self.pending.decimal_symbol.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSNDIGDEC,
                    format!("{}", self.pending.decimal_digits),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSDIGITGRSYM,
                    self.pending.digit_grouping_symbol.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSDGROUPING,
                    self.pending.digit_grouping.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSNSIGNSYM,
                    self.pending.negative_sign.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSNNUMFMT,
                    format!("{}", self.pending.negative_number_format),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSDISPLEADZER,
                    if self.pending.leading_zero { "0.7" } else { ".7" },
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSLSEP,
                    self.pending.list_separator.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_NUMBERSMEASSYS,
                    self.pending.measurement.label(),
                );
            }
            IntlCplActiveDialog::CustomizeCurrency => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYPOSSAMPLE,
                    self.pending.format_positive_currency(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYNEGSAMPLE,
                    self.pending.format_negative_currency(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYSYMBOL,
                    self.pending.currency_symbol.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYPOSVALUE,
                    format!("{}", self.pending.currency_pos_format),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYNEGVALUE,
                    format!("{}", self.pending.currency_neg_format),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYDECSEP,
                    self.pending.currency_decimal_symbol.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYDECNUM,
                    format!("{}", self.pending.currency_decimal_digits),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYGRPSEP,
                    self.pending.currency_group_symbol.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_CURRENCYGRPNUM,
                    self.pending.currency_grouping.clone(),
                );
            }
            IntlCplActiveDialog::CustomizeTime => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_TIMESAMPLE,
                    self.pending.format_time_sample(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_TIMEFORMAT,
                    self.pending.time_format.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_TIMESEPARATOR,
                    self.pending.time_separator.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_TIMEAMSYMBOL,
                    self.pending.am_symbol.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_TIMEPMSYMBOL,
                    self.pending.pm_symbol.clone(),
                );
            }
            IntlCplActiveDialog::CustomizeDate => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_SHRTDATE_YEAR_EDIT,
                    format!("{}", self.pending.two_digit_year_max),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SHRTDATESAMPLE_EDIT,
                    self.pending.format_short_date_sample(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SHRTDATEFMT_COMBO,
                    self.pending.short_date_format.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SHRTDATESEP_COMBO,
                    self.pending.date_separator.clone(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_LONGDATESAMPLE_EDIT,
                    self.pending.format_long_date_sample(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_LONGDATEFMT_COMBO,
                    self.pending.long_date_format.clone(),
                );
            }
            IntlCplActiveDialog::InputLocales => {
                let def_idx = self
                    .pending
                    .default_input_index
                    .min(self.pending.input_locales.len().saturating_sub(1));
                if let Some(entry) = self.pending.input_locales.get(def_idx) {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_DEFAULT_INPUT_COMBO, entry.display_label());
                }
                let sel_idx = self
                    .selected_input_service_index
                    .min(self.pending.input_locales.len().saturating_sub(1));
                if let Some(entry) = self.pending.input_locales.get(sel_idx) {
                    self.dialog_tree
                        .set_dlg_item_text(IDC_INSTALLED_SERVICES_LIST, entry.display_label());
                }
                let can_remove = self.pending.input_locales.len() > 1;
                self.set_control_enabled(IDC_INPUT_REMOVE_BTN, can_remove);
            }
        }
    }

    /// Commits `self.pending` into `self.committed` and emits Win32 NLS update events.
    pub fn apply_pending(&mut self) {
        self.last_nls_events.clear();
        if self.pending.locale_index != self.committed.locale_index {
            self.last_nls_events.push(NLS_EVENT_USER_LOCALE);
        }
        if self.pending.location_index != self.committed.location_index {
            self.last_nls_events.push(NLS_EVENT_GEO_LOCATION);
        }
        if self.pending.decimal_symbol != self.committed.decimal_symbol
            || self.pending.decimal_digits != self.committed.decimal_digits
            || self.pending.digit_grouping_symbol != self.committed.digit_grouping_symbol
            || self.pending.negative_sign != self.committed.negative_sign
            || self.pending.negative_number_format != self.committed.negative_number_format
            || self.pending.leading_zero != self.committed.leading_zero
            || self.pending.list_separator != self.committed.list_separator
            || self.pending.measurement != self.committed.measurement
        {
            self.last_nls_events.push(NLS_EVENT_NUMBER_FORMAT);
        }
        if self.pending.currency_symbol != self.committed.currency_symbol
            || self.pending.currency_pos_format != self.committed.currency_pos_format
            || self.pending.currency_neg_format != self.committed.currency_neg_format
            || self.pending.currency_decimal_symbol != self.committed.currency_decimal_symbol
            || self.pending.currency_decimal_digits != self.committed.currency_decimal_digits
            || self.pending.currency_group_symbol != self.committed.currency_group_symbol
        {
            self.last_nls_events.push(NLS_EVENT_CURRENCY_FORMAT);
        }
        if self.pending.time_format != self.committed.time_format
            || self.pending.time_separator != self.committed.time_separator
            || self.pending.am_symbol != self.committed.am_symbol
            || self.pending.pm_symbol != self.committed.pm_symbol
        {
            self.last_nls_events.push(NLS_EVENT_TIME_FORMAT);
        }
        if self.pending.two_digit_year_max != self.committed.two_digit_year_max
            || self.pending.short_date_format != self.committed.short_date_format
            || self.pending.date_separator != self.committed.date_separator
            || self.pending.long_date_format != self.committed.long_date_format
        {
            self.last_nls_events.push(NLS_EVENT_DATE_FORMAT);
        }
        if self.pending.install_complex_script != self.committed.install_complex_script {
            self.last_nls_events.push(NLS_EVENT_COMPLEX_SCRIPT);
            self.reboot_required = true;
        }
        if self.pending.install_east_asian != self.committed.install_east_asian {
            self.last_nls_events.push(NLS_EVENT_EAST_ASIAN);
            self.reboot_required = true;
        }
        if self.pending.ui_language_index != self.committed.ui_language_index {
            self.last_nls_events.push(NLS_EVENT_UI_LANGUAGE);
        }
        if self.pending.input_locales != self.committed.input_locales
            || self.pending.default_input_index != self.committed.default_input_index
        {
            self.last_nls_events.push(NLS_EVENT_INPUT_LOCALES);
        }
        if self.pending.non_unicode_locale_index != self.committed.non_unicode_locale_index {
            self.last_nls_events.push(NLS_EVENT_NONUNICODE_LOCALE);
            self.reboot_required = true;
        }
        if self.pending.code_pages != self.committed.code_pages {
            self.last_nls_events.push(NLS_EVENT_CODEPAGE_TABLES);
        }
        if self.pending.apply_to_default_profile != self.committed.apply_to_default_profile
            && self.pending.apply_to_default_profile
        {
            self.last_nls_events.push(NLS_EVENT_DEFAULT_PROFILE);
        }

        if !self.last_nls_events.is_empty() {
            self.setting_change_broadcasts += 1;
        }
        self.committed = self.pending.clone();
        self.dirty = false;
        self.apply_count += 1;
        self.sync_active_tree();
    }

    /// Discards uncommitted edits and restores `self.pending` from `self.committed`.
    pub fn cancel_pending(&mut self) {
        self.pending = self.committed.clone();
        self.modal_snapshot = None;
        self.dirty = false;
        self.sync_active_tree();
    }

    pub fn toggle_codepage(&mut self, index: usize) -> bool {
        if let Some(entry) = self.pending.code_pages.get_mut(index) {
            if entry.required {
                return false;
            }
            entry.installed = !entry.installed;
            self.selected_codepage_index = index;
            self.mark_dirty();
            self.sync_active_tree();
            return true;
        }
        false
    }

    pub fn set_custom_decimal_symbol(&mut self, symbol: &str) {
        if !symbol.is_empty() {
            self.pending.decimal_symbol = symbol.to_string();
            self.mark_dirty();
            self.sync_active_tree();
        }
    }

    pub fn set_custom_currency_symbol(&mut self, symbol: &str) {
        if !symbol.is_empty() {
            self.pending.currency_symbol = symbol.to_string();
            self.mark_dirty();
            self.sync_active_tree();
        }
    }

    pub fn set_custom_time_format(&mut self, fmt: &str, sep: &str) {
        if !fmt.is_empty() {
            self.pending.time_format = fmt.to_string();
        }
        if !sep.is_empty() {
            self.pending.time_separator = sep.to_string();
        }
        self.mark_dirty();
        self.sync_active_tree();
    }

    pub fn set_custom_short_date(&mut self, fmt: &str, sep: &str) {
        if !fmt.is_empty() {
            self.pending.short_date_format = fmt.to_string();
        }
        if !sep.is_empty() {
            self.pending.date_separator = sep.to_string();
        }
        self.mark_dirty();
        self.sync_active_tree();
    }

    pub fn installed_codepage_count(&self) -> usize {
        self.pending.code_pages.iter().filter(|c| c.installed).count()
    }

    /// Dispatches an accelerator key combination through `ACCEL_INTL_CPL`.
    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        for accel in ACCEL_INTL_CPL {
            if accel.virt == virt && accel.key == key {
                return self.wm_command(accel.cmd as u32, BN_CLICKED, 0);
            }
        }
        WndProcResult::Unhandled
    }

    /// Main Win32 dialog/window procedure for `intl.cpl`.
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_active_tree();
                WndProcResult::Handled
            }
            WM_COMMAND => {
                let control_id = (wparam & 0xFFFF) as u32;
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                self.wm_command(control_id, notify_code, lparam)
            }
            WM_NOTIFY => {
                let control_id = wparam as u32;
                let notify_code = (lparam as u64 & 0xFFFF_FFFF) as u32 as i32;
                let item_param = ((lparam as u64) >> 32) as u32 as i32;
                self.wm_notify(control_id, notify_code, item_param)
            }
            WM_SIZE => {
                let width = (lparam as usize & 0xFFFF) as i32;
                let height = ((lparam as usize >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height)
            }
            WM_LBUTTONDOWN => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondown(x, y)
            }
            WM_SETTINGCHANGE => {
                self.setting_change_broadcasts += 1;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            WM_CLOSE => {
                self.cancel_pending();
                self.closed = true;
                self.accepted = false;
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_command(&mut self, control_id: u32, notify_code: u16, lparam: isize) -> WndProcResult {
        match control_id {
            // Sheet & modal OK/Cancel/Apply
            IDOK => {
                if self.active_dialog.is_modal() {
                    self.modal_snapshot = None;
                    self.mark_dirty();
                    self.open_dialog(self.active_tab.active_dialog());
                } else {
                    self.apply_pending();
                    self.closed = true;
                    self.accepted = true;
                }
                WndProcResult::Handled
            }
            IDCANCEL => {
                if self.active_dialog.is_modal() {
                    if let Some(snapshot) = self.modal_snapshot.take() {
                        self.pending = snapshot;
                    }
                    self.open_dialog(self.active_tab.active_dialog());
                } else {
                    self.cancel_pending();
                    self.closed = true;
                    self.accepted = false;
                }
                WndProcResult::Handled
            }
            IDC_APPLY => {
                self.apply_pending();
                WndProcResult::Handled
            }
            IDHELP | IDM_HELP_TOPICS | IDM_HELP_WHATS_THIS => {
                self.help_requests += 1;
                WndProcResult::Handled
            }
            IDM_SYS_CLOSE => {
                self.cancel_pending();
                self.closed = true;
                self.accepted = false;
                WndProcResult::Handled
            }
            IDM_SYS_RESTORE | IDM_SYS_MOVE => WndProcResult::Handled,
            IDM_TAB_NEXT => {
                let next = self.active_tab.next();
                self.select_tab(next);
                WndProcResult::Handled
            }
            IDM_TAB_PREV => {
                let prev = self.active_tab.prev();
                self.select_tab(prev);
                WndProcResult::Handled
            }

            // Regional Options tab
            IDC_LANGUAGELIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(LOCALE_PROFILES.len() - 1);
                self.pending.apply_locale_profile(idx);
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_LOCATION_COMBO if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(GEO_LOCATIONS.len() - 1);
                self.pending.location_index = idx;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_SETUP_BUTTON => {
                self.open_dialog(IntlCplActiveDialog::CustomizeNumbers);
                WndProcResult::Handled
            }

            // Customize sub-dialog navigation
            IDC_CUST_TAB_CURRENCY => {
                self.open_dialog(IntlCplActiveDialog::CustomizeCurrency);
                WndProcResult::Handled
            }
            IDC_CUST_TAB_TIME => {
                self.open_dialog(IntlCplActiveDialog::CustomizeTime);
                WndProcResult::Handled
            }
            IDC_CUST_TAB_DATE => {
                self.open_dialog(IntlCplActiveDialog::CustomizeDate);
                WndProcResult::Handled
            }

            // Customize: Numbers combos
            IDC_NUMBERSNDIGDEC if notify_code == CBN_SELCHANGE => {
                let digits = (lparam.clamp(0, 9)) as u8;
                self.pending.decimal_digits = digits;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_NUMBERSNNUMFMT if notify_code == CBN_SELCHANGE => {
                self.pending.negative_number_format = (lparam.clamp(0, 4)) as u8;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_NUMBERSDISPLEADZER if notify_code == CBN_SELCHANGE => {
                self.pending.leading_zero = lparam != 0;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_NUMBERSMEASSYS if notify_code == CBN_SELCHANGE => {
                self.pending.measurement = if lparam == 0 {
                    MeasurementSystem::Metric
                } else {
                    MeasurementSystem::US
                };
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Customize: Currency combos
            IDC_CURRENCYPOSVALUE if notify_code == CBN_SELCHANGE => {
                self.pending.currency_pos_format = (lparam.clamp(0, 3)) as u8;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_CURRENCYNEGVALUE if notify_code == CBN_SELCHANGE => {
                self.pending.currency_neg_format = (lparam.clamp(0, 15)) as u8;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_CURRENCYDECNUM if notify_code == CBN_SELCHANGE => {
                self.pending.currency_decimal_digits = (lparam.clamp(0, 9)) as u8;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Customize: Date year edit
            IDC_SHRTDATE_YEAR_EDIT if notify_code == EN_CHANGE => {
                let year = (lparam as u32).clamp(1999, 2999);
                self.pending.two_digit_year_max = year;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Languages tab
            IDC_DETAILS_BUTTON => {
                self.open_dialog(IntlCplActiveDialog::InputLocales);
                WndProcResult::Handled
            }
            IDC_INST_FILES_FOR_RTOL_LANG => {
                self.pending.install_complex_script = !self.pending.install_complex_script;
                // Enabling complex script also enables Hebrew (1255) and Arabic (1256) code pages.
                if self.pending.install_complex_script {
                    for cp in &mut self.pending.code_pages {
                        if cp.code_page == 1255 || cp.code_page == 1256 {
                            cp.installed = true;
                        }
                    }
                }
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_INST_FILES_FOR_ASIAN => {
                self.pending.install_east_asian = !self.pending.install_east_asian;
                // Enabling East Asian support enables CJK code pages 932, 936, 949, 950.
                if self.pending.install_east_asian {
                    for cp in &mut self.pending.code_pages {
                        if matches!(cp.code_page, 932 | 936 | 949 | 950) {
                            cp.installed = true;
                        }
                    }
                }
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_UI_LANGUAGE_COMBO if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(UI_LANGUAGES.len() - 1);
                self.pending.ui_language_index = idx;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Input Locales modal
            IDC_DEFAULT_INPUT_COMBO if notify_code == CBN_SELCHANGE => {
                let max_idx = self.pending.input_locales.len().saturating_sub(1);
                self.pending.default_input_index = (lparam.max(0) as usize).min(max_idx);
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_INPUT_ADD_BTN => {
                if self.next_additional_input_idx < ADDITIONAL_INPUT_LOCALES.len() {
                    let (klid, lang, layout) =
                        ADDITIONAL_INPUT_LOCALES[self.next_additional_input_idx];
                    self.next_additional_input_idx += 1;
                    self.pending.input_locales.push(InputLocaleEntry {
                        klid: klid.to_string(),
                        language: lang.to_string(),
                        layout: layout.to_string(),
                    });
                    self.selected_input_service_index =
                        self.pending.input_locales.len().saturating_sub(1);
                    self.mark_dirty();
                    self.sync_active_tree();
                }
                WndProcResult::Handled
            }
            IDC_INPUT_REMOVE_BTN => {
                if self.pending.input_locales.len() > 1 {
                    let idx = self
                        .selected_input_service_index
                        .min(self.pending.input_locales.len() - 1);
                    self.pending.input_locales.remove(idx);
                    if self.pending.default_input_index >= self.pending.input_locales.len() {
                        self.pending.default_input_index = 0;
                    }
                    if self.selected_input_service_index >= self.pending.input_locales.len() {
                        self.selected_input_service_index =
                            self.pending.input_locales.len().saturating_sub(1);
                    }
                    self.mark_dirty();
                    self.sync_active_tree();
                }
                WndProcResult::Handled
            }
            IDC_INPUT_PROPS_BTN => {
                self.input_props_requests += 1;
                WndProcResult::Handled
            }
            IDC_LANG_BAR_BTN => {
                self.lang_bar_requests += 1;
                WndProcResult::Handled
            }
            IDC_KEY_SETTINGS_BTN => {
                self.key_settings_requests += 1;
                WndProcResult::Handled
            }

            // Advanced tab
            IDC_NONUNICODE_COMBO if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(LOCALE_PROFILES.len() - 1);
                self.pending.non_unicode_locale_index = idx;
                let ansi_cp = LOCALE_PROFILES[idx].ansi_codepage;
                for cp in &mut self.pending.code_pages {
                    if cp.code_page == ansi_cp {
                        cp.installed = true;
                    }
                }
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDC_APPLY_CUR_USER_DEF_PROFILE => {
                self.pending.apply_to_default_profile = !self.pending.apply_to_default_profile;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Code page context menu commands
            IDM_CP_TOGGLE => {
                let idx = self.selected_codepage_index;
                self.toggle_codepage(idx);
                WndProcResult::Handled
            }
            IDM_CP_SELECT_ALL => {
                for cp in &mut self.pending.code_pages {
                    cp.installed = true;
                }
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_CP_RESET_DEFAULTS => {
                self.pending.code_pages = CodePageEntry::default_tables();
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            IDM_CP_PROPERTIES => {
                self.cp_props_requests += 1;
                WndProcResult::Handled
            }

            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, notify_code: i32, item_param: i32) -> WndProcResult {
        match (control_id, notify_code) {
            (IDC_PROPSHEET_TAB, TCN_SELCHANGE) => {
                if let Some(tab) = IntlTab::from_index(item_param.max(0) as usize) {
                    self.select_tab(tab);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_CONV_TABLES_LIST, LVN_ITEMCHANGED) => {
                let idx = (item_param.max(0) as usize)
                    .min(self.pending.code_pages.len().saturating_sub(1));
                self.selected_codepage_index = idx;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (IDC_CONV_TABLES_LIST, NM_CLICK) => {
                let idx = (item_param.max(0) as usize)
                    .min(self.pending.code_pages.len().saturating_sub(1));
                self.toggle_codepage(idx);
                WndProcResult::Handled
            }
            (IDC_INSTALLED_SERVICES_LIST, LVN_ITEMCHANGED) => {
                let idx = (item_param.max(0) as usize)
                    .min(self.pending.input_locales.len().saturating_sub(1));
                self.selected_input_service_index = idx;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (IDC_SHRTDATE_YEAR_UPDOWN, UDN_DELTAPOS) => {
                let next = (self.pending.two_digit_year_max as i32 + item_param).clamp(1999, 2999);
                self.pending.two_digit_year_max = next as u32;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (_, PSN_APPLY) => {
                self.apply_pending();
                WndProcResult::Handled
            }
            (_, PSN_RESET) => {
                self.cancel_pending();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> WndProcResult {
        if width <= 0 || height <= 0 {
            return WndProcResult::Unhandled;
        }
        self.dialog_tree.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        if self.active_dialog == IntlCplActiveDialog::PropertySheet {
            self.sheet_tree.client_size = self.dialog_tree.client_size;
        }
        WndProcResult::Handled
    }

    /// Renders the active `intl.cpl` dialog to an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, XP_DIALOG_BG_RGBA);
        let w = width as usize;
        let h = height as usize;

        for child in &self.dialog_tree.children {
            if !child.visible {
                continue;
            }
            let r = child.rect;
            match child.class_name {
                "SysTabControl32" => self.render_tab_strip(&mut buf, w, h, r),
                "COMBOBOX" => self.render_combobox(&mut buf, w, h, r, &child.text),
                "SysListView32" => {
                    if child.control_id == IDC_CONV_TABLES_LIST {
                        self.render_codepage_listview(&mut buf, w, h, r);
                    } else if child.control_id == IDC_INSTALLED_SERVICES_LIST {
                        self.render_input_locales_listview(&mut buf, w, h, r);
                    }
                }
                "BUTTON" => {
                    let is_checkbox = (child.style & 0x000F) == BS_AUTOCHECKBOX;
                    if is_checkbox {
                        fill_rect(&mut buf, w, h, r, XP_DIALOG_BG_RGBA);
                        self.render_checkbox(&mut buf, w, h, r, &child.text, child.checked);
                    }
                }
                _ => {}
            }
        }

        // Overlay PropertySheet tab strip and OK/Cancel/Apply buttons on top-level tab pages
        if !self.active_dialog.is_modal()
            && self.active_dialog != IntlCplActiveDialog::PropertySheet
        {
            let tab_r = PxRect {
                x: 8,
                y: 4,
                w: (width as i32 - 16).max(180),
                h: 22,
            };
            self.render_tab_strip(&mut buf, w, h, tab_r);

            let (ok_r, cancel_r, apply_r) = self.sheet_button_rects(width as i32, height as i32);
            for (br, lbl, en) in [
                (ok_r, "OK", true),
                (cancel_r, "Cancel", true),
                (apply_r, "Apply", self.dirty),
            ] {
                fill_rect(&mut buf, w, h, br, [0xE4, 0xE1, 0xD5, 0xFF]);
                draw_border(&mut buf, w, h, br, [0x70, 0x70, 0x70, 0xFF]);
                let tx = br.x + ((br.w - (lbl.len() as i32 * 6)) / 2).max(4);
                let ty = br.y + ((br.h - 11) / 2).max(2);
                let fg = if en {
                    [0x00, 0x00, 0x00, 0xFF]
                } else {
                    [0x88, 0x84, 0x7C, 0xFF]
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tx,
                    ty,
                    lbl,
                    fg,
                    TextStyle::regular(11.0),
                    br.x + br.w - 2,
                );
            }
        }
        buf
    }

    fn sheet_button_rects(&self, w: i32, h: i32) -> (PxRect, PxRect, PxRect) {
        let bw = 70;
        let bh = 22;
        let by = (h - 28).max(8);
        let apply_x = (w - bw - 8).max(8);
        let cancel_x = (apply_x - bw - 6).max(8);
        let ok_x = (cancel_x - bw - 6).max(8);
        (
            PxRect { x: ok_x, y: by, w: bw, h: bh },
            PxRect { x: cancel_x, y: by, w: bw, h: bh },
            PxRect { x: apply_x, y: by, w: bw, h: bh },
        )
    }

    /// Handles left mouse clicks on PropertySheet tabs, OK/Cancel/Apply, comboboxes, lists, and buttons.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> WndProcResult {
        if !self.active_dialog.is_modal() {
            let tab_w = ((self.dialog_tree.client_size.w - 16).max(180) / 3).max(60);
            for (idx, tab) in IntlTab::ALL.iter().enumerate() {
                let tr = PxRect {
                    x: 8 + (idx as i32) * tab_w,
                    y: 4,
                    w: tab_w - 2,
                    h: 20,
                };
                if tr.contains(x, y) {
                    self.select_tab(*tab);
                    return WndProcResult::Handled;
                }
            }

            if self.active_dialog != IntlCplActiveDialog::PropertySheet {
                let (ok_r, cancel_r, apply_r) = self.sheet_button_rects(
                    self.dialog_tree.client_size.w,
                    self.dialog_tree.client_size.h,
                );
                if ok_r.contains(x, y) {
                    return self.wm_command(IDOK, 0, 0);
                }
                if cancel_r.contains(x, y) {
                    return self.wm_command(IDCANCEL, 0, 0);
                }
                if apply_r.contains(x, y) && self.dirty {
                    return self.wm_command(IDC_APPLY, 0, 0);
                }
            }
        }

        let hit = self
            .dialog_tree
            .children
            .iter()
            .rev()
            .find(|c| {
                if !c.visible || !c.enabled {
                    return false;
                }
                if c.class_name == "BUTTON" && (c.style & 0x000F) == BS_GROUPBOX {
                    return false;
                }
                if c.class_name == "STATIC" {
                    return false;
                }
                let r = if c.class_name == "COMBOBOX" {
                    PxRect {
                        x: c.rect.x,
                        y: c.rect.y,
                        w: c.rect.w,
                        h: 20.min(c.rect.h.max(16)),
                    }
                } else {
                    c.rect
                };
                r.contains(x, y)
            })
            .map(|c| (c.control_id, c.class_name, c.rect));

        let Some((cid, class_name, rect)) = hit else {
            return WndProcResult::Unhandled;
        };

        match class_name {
            "COMBOBOX" => {
                let next_idx = match cid {
                    IDC_LANGUAGELIST => {
                        (self.pending.locale_index + 1) % LOCALE_PROFILES.len().max(1)
                    }
                    IDC_LOCATION_COMBO => {
                        (self.pending.location_index + 1) % GEO_LOCATIONS.len().max(1)
                    }
                    IDC_NONUNICODE_COMBO => {
                        (self.pending.non_unicode_locale_index + 1) % LOCALE_PROFILES.len().max(1)
                    }
                    IDC_NUMBERSMEASSYS => (self.pending.measurement as usize + 1) % 2,
                    IDC_NUMBERSNDIGDEC => (self.pending.decimal_digits as usize + 1) % 10,
                    _ => 0,
                };
                self.wm_command(cid, CBN_SELCHANGE, next_idx as isize)
            }
            "SysListView32" => {
                let row = ((y - (rect.y + 18)).max(0) / 16) as i32;
                self.wm_notify(cid, LVN_ITEMCHANGED, row)
            }
            _ => self.wm_command(cid, 0, 0),
        }
    }

    fn render_tab_strip(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        draw_border(buf, w, h, r, [0x91, 0x9B, 0x9C, 0xFF]);
        let tab_w = (r.w / 3).max(60);
        for (idx, tab) in IntlTab::ALL.iter().enumerate() {
            let tx = r.x + (idx as i32) * tab_w;
            let active = *tab == self.active_tab;
            let bg = if active {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0xE4, 0xE1, 0xD5, 0xFF]
            };
            let tr = PxRect {
                x: tx,
                y: r.y,
                w: tab_w - 2,
                h: 20,
            };
            fill_rect(buf, w, h, tr, bg);
            draw_border(buf, w, h, tr, [0x91, 0x9B, 0x9C, 0xFF]);
            draw_text_rgba32(
                buf,
                w,
                tr.x + 6,
                tr.y + 4,
                tab.label(),
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                tr.x + tr.w - 2,
            );
        }
    }

    fn render_combobox(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str) {
        let box_h = 20.min(r.h.max(16));
        let field = PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: box_h,
        };
        fill_rect(buf, w, h, field, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, field, [0x7F, 0x9D, 0xB9, 0xFF]);
        let btn = PxRect {
            x: field.x + field.w - 16,
            y: field.y + 1,
            w: 15,
            h: (field.h - 2).max(1),
        };
        fill_rect(buf, w, h, btn, [0xD4, 0xD0, 0xC8, 0xFF]);
        draw_border(buf, w, h, btn, [0x7F, 0x9D, 0xB9, 0xFF]);
        if !text.is_empty() {
            draw_text_rgba32(
                buf,
                w,
                field.x + 4,
                field.y + 4,
                text,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                btn.x - 2,
            );
        }
    }

    fn render_checkbox(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        text: &str,
        checked: bool,
    ) {
        fill_rect(buf, w, h, r, XP_DIALOG_BG_RGBA);
        let box_r = PxRect {
            x: r.x + 1,
            y: r.y + 2,
            w: 12,
            h: 12,
        };
        fill_rect(buf, w, h, box_r, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, box_r, [0x1C, 0x51, 0x80, 0xFF]);
        if checked {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: box_r.x + 3,
                    y: box_r.y + 3,
                    w: 6,
                    h: 6,
                },
                [0x21, 0xA1, 0x21, 0xFF],
            );
        }
        let clean = text.replace('&', "");
        draw_text_rgba32(
            buf,
            w,
            r.x + 17,
            r.y + 2,
            &clean,
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(11.0),
            r.x + r.w - 2,
        );
    }

    fn render_codepage_listview(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
        let row_h = 15;
        for (idx, cp) in self.pending.code_pages.iter().enumerate() {
            let ry = r.y + 2 + (idx as i32) * row_h;
            if ry + row_h >= r.y + r.h {
                break;
            }
            let selected = idx == self.selected_codepage_index;
            if selected {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 2,
                        y: ry,
                        w: (r.w - 4).max(0),
                        h: row_h,
                    },
                    [0x31, 0x6A, 0xC5, 0xFF],
                );
            }
            let fg = if selected {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else if cp.required {
                [0x66, 0x66, 0x66, 0xFF]
            } else {
                [0x00, 0x00, 0x00, 0xFF]
            };
            let prefix = if cp.installed { "[x] " } else { "[ ] " };
            let line = format!("{}{}", prefix, cp.description);
            draw_text_rgba32(
                buf,
                w,
                r.x + 5,
                ry + 2,
                &line,
                fg,
                TextStyle::regular(11.0),
                r.x + r.w - 4,
            );
        }
    }

    fn render_input_locales_listview(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
        let row_h = 16;
        for (idx, entry) in self.pending.input_locales.iter().enumerate() {
            let ry = r.y + 2 + (idx as i32) * row_h;
            if ry + row_h >= r.y + r.h {
                break;
            }
            let selected = idx == self.selected_input_service_index;
            if selected {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 2,
                        y: ry,
                        w: (r.w - 4).max(0),
                        h: row_h,
                    },
                    [0x31, 0x6A, 0xC5, 0xFF],
                );
            }
            let fg = if selected {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x00, 0x00, 0x00, 0xFF]
            };
            let line = entry.display_label();
            draw_text_rgba32(
                buf,
                w,
                r.x + 5,
                ry + 2,
                &line,
                fg,
                TextStyle::regular(11.0),
                r.x + r.w - 4,
            );
        }
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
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

fn draw_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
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
        col,
    );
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
        col,
    );
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn make_wparam(lo: u16, hi: u16) -> usize {
        (lo as usize) | ((hi as usize) << 16)
    }

    fn make_lparam(lo: i16, hi: i16) -> isize {
        ((lo as u16 as usize) | ((hi as u16 as usize) << 16)) as isize
    }

    fn make_notify_lparam(notify_code: i32, item_param: i32) -> isize {
        let lo = (notify_code as u32) as u64;
        let hi = (item_param as u32) as u64;
        (lo | (hi << 32)) as isize
    }

    #[test]
    fn embedded_resource_counts_match_metadata() {
        assert_eq!(INTL_CPL_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(INTL_CPL_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_INTL_CPL.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_INTL_PROPSHEET.controls.len(), 4);
        assert_eq!(DLG_GENERALPAGE.controls.len(), 19);
        assert_eq!(DLG_LANGUAGESPAGE.controls.len(), 10);
        assert_eq!(DLG_ADVANCEDPAGE.controls.len(), 7);
        assert_eq!(DLG_NUMBERSPAGE.controls.len(), 28);
        assert_eq!(DLG_CURRENCYPAGE.controls.len(), 21);
        assert_eq!(DLG_TIMEPAGE.controls.len(), 14);
        assert_eq!(DLG_DATEPAGE.controls.len(), 18);
        assert_eq!(DLG_INPUT_LOCALES.controls.len(), 12);

        assert_eq!(MENU_INTL_SYSTEM.len(), 2);
        assert_eq!(MENU_SYSTEM_ITEMS.len(), 4);
        assert_eq!(MENU_HELP_ITEMS.len(), 2);
        assert_eq!(MENU_CODEPAGE_CONTEXT.len(), 6);
        assert_eq!(LOCALE_PROFILES.len(), 8);
        assert_eq!(GEO_LOCATIONS.len(), 10);
    }

    #[test]
    fn all_dialogs_instantiate_in_exact_hwnd_order() {
        let base_hwnd = 0x0004_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        for spec in INTL_CPL_DIALOGS {
            let tree = RecompDialogTree::from_spec(spec, base_hwnd, base_units);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.root_hwnd, base_hwnd);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (child, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(child.hwnd, base_hwnd + 1 + idx as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
                assert_eq!(child.style, ctrl.style);
            }
        }
    }

    #[test]
    fn regional_options_locale_location_and_live_samples() {
        let mut cpl = IntlCplRecomp::new();
        assert_eq!(cpl.active_dialog, IntlCplActiveDialog::RegionalOptions);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_LANGUAGELIST),
            Some("English (United States)")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_NUMSAMPLE_EDIT),
            Some("123,456,789.00")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_CURRSAMPLE_EDIT),
            Some("$123,456,789.00")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_SHORTTIMESAMPLE_EDIT),
            Some("12/14/2026")
        );

        // Select German (Germany) (index 2) via CBN_SELCHANGE
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_LANGUAGELIST as u16, CBN_SELCHANGE),
                2,
            ),
            WndProcResult::Handled
        );
        assert!(cpl.dirty);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_LANGUAGELIST),
            Some("German (Germany)")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_NUMSAMPLE_EDIT),
            Some("123.456.789,00")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_CURRSAMPLE_EDIT),
            Some("123.456.789,00 EUR")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_TIMESAMPLE_EDIT),
            Some("14:05:09")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_SHORTTIMESAMPLE_EDIT),
            Some("14.12.2026")
        );

        // Select Germany location (index 2)
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_LOCATION_COMBO as u16, CBN_SELCHANGE),
                2,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_LOCATION_COMBO),
            Some("Germany")
        );

        // Apply emits NLS_EVENT_USER_LOCALE and NLS_EVENT_GEO_LOCATION
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_APPLY as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.dirty);
        assert_eq!(cpl.apply_count, 1);
        assert_eq!(cpl.setting_change_broadcasts, 1);
        assert!(cpl.last_nls_events.contains(&NLS_EVENT_USER_LOCALE));
        assert!(cpl.last_nls_events.contains(&NLS_EVENT_GEO_LOCATION));
    }

    #[test]
    fn customize_numbers_currency_time_and_date_modals() {
        let mut cpl = IntlCplRecomp::new();

        // Open Customize -> Numbers
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_SETUP_BUTTON as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, IntlCplActiveDialog::CustomizeNumbers);

        // Change decimal digits to 3 and measurement to Metric
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_NUMBERSNDIGDEC as u16, CBN_SELCHANGE),
                3,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_NUMBERSMEASSYS as u16, CBN_SELCHANGE),
                0,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_NUMBERSPOSSAMPLE),
            Some("123,456,789.000")
        );
        assert_eq!(cpl.pending.measurement, MeasurementSystem::Metric);

        // Navigate to Currency, customize symbol
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_CUST_TAB_CURRENCY as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, IntlCplActiveDialog::CustomizeCurrency);
        cpl.set_custom_currency_symbol("USD ");
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_CURRENCYPOSSAMPLE),
            Some("USD 123,456,789.00")
        );

        // Navigate to Time, customize 24-hour format
        cpl.open_dialog(IntlCplActiveDialog::CustomizeTime);
        cpl.set_custom_time_format("HH:mm:ss", ":");
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_TIMESAMPLE),
            Some("14:05:09")
        );

        // Navigate to Date, increment two-digit year max via UDN_DELTAPOS
        cpl.open_dialog(IntlCplActiveDialog::CustomizeDate);
        assert_eq!(
            cpl.wm_notify(IDC_SHRTDATE_YEAR_UPDOWN, UDN_DELTAPOS, 10),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.two_digit_year_max, 2039);
        cpl.set_custom_short_date("yyyy-MM-dd", "-");
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_SHRTDATESAMPLE_EDIT),
            Some("2026-12-14")
        );

        // Accept modal with IDOK -> returns to Regional Options with customized samples
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, IntlCplActiveDialog::RegionalOptions);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_NUMSAMPLE_EDIT),
            Some("123,456,789.000")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_SHORTTIMESAMPLE_EDIT),
            Some("2026-12-14")
        );
    }

    #[test]
    fn languages_tab_supplemental_support_and_input_locales_modal() {
        let mut cpl = IntlCplRecomp::new();

        // Switch to Languages tab via WM_NOTIFY TCN_SELCHANGE
        assert_eq!(
            cpl.wnd_proc(
                WM_NOTIFY,
                IDC_PROPSHEET_TAB as usize,
                make_notify_lparam(TCN_SELCHANGE, IntlTab::Languages.index() as i32),
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, IntlCplActiveDialog::Languages);
        assert_eq!(cpl.active_tab, IntlTab::Languages);

        // Enable complex script and East Asian language packs
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_INST_FILES_FOR_RTOL_LANG as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_INST_FILES_FOR_ASIAN as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.install_complex_script);
        assert!(cpl.pending.install_east_asian);

        // Open Text Services and Input Languages modal via Details...
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_DETAILS_BUTTON as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, IntlCplActiveDialog::InputLocales);
        let initial_count = cpl.pending.input_locales.len();
        assert_eq!(initial_count, 2);

        // Add an input locale and remove one
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_INPUT_ADD_BTN as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.input_locales.len(), 3);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_INPUT_REMOVE_BTN as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.input_locales.len(), 2);

        // Language Bar and Key Settings buttons
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_LANG_BAR_BTN as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_KEY_SETTINGS_BTN as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.lang_bar_requests, 1);
        assert_eq!(cpl.key_settings_requests, 1);

        // Close modal with IDOK and apply -> reboot_required set
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.wm_notify(0, PSN_APPLY, 0), WndProcResult::Handled);
        assert!(cpl.reboot_required);
        assert!(cpl.last_nls_events.contains(&NLS_EVENT_COMPLEX_SCRIPT));
        assert!(cpl.last_nls_events.contains(&NLS_EVENT_EAST_ASIAN));
    }

    #[test]
    fn advanced_tab_non_unicode_and_codepage_conversion_tables() {
        let mut cpl = IntlCplRecomp::new();
        cpl.select_tab(IntlTab::Advanced);
        assert_eq!(cpl.active_dialog, IntlCplActiveDialog::Advanced);

        // Select Japanese (Japan) (index 4, CP 932) for non-Unicode programs
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_NONUNICODE_COMBO as u16, CBN_SELCHANGE),
                4,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_NONUNICODE_COMBO),
            Some("Japanese (Japan)")
        );
        assert!(cpl
            .pending
            .code_pages
            .iter()
            .any(|c| c.code_page == 932 && c.installed));

        // Required code page 437 (index 0) cannot be unchecked
        assert!(!cpl.toggle_codepage(0));
        assert!(cpl.pending.code_pages[0].installed);

        // Optional code page 852 (index 2) toggles via NM_CLICK
        assert!(!cpl.pending.code_pages[2].installed);
        assert_eq!(
            cpl.wm_notify(IDC_CONV_TABLES_LIST, NM_CLICK, 2),
            WndProcResult::Handled
        );
        assert!(cpl.pending.code_pages[2].installed);

        // Context menu Select All installs every code page
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDM_CP_SELECT_ALL as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.installed_codepage_count(), cpl.pending.code_pages.len());

        // Toggle default user profile checkbox and apply
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_APPLY_CUR_USER_DEF_PROFILE as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.apply_to_default_profile);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_APPLY as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.reboot_required);
        assert!(cpl.last_nls_events.contains(&NLS_EVENT_NONUNICODE_LOCALE));
        assert!(cpl.last_nls_events.contains(&NLS_EVENT_CODEPAGE_TABLES));
        assert!(cpl.last_nls_events.contains(&NLS_EVENT_DEFAULT_PROFILE));
    }

    #[test]
    fn accelerators_cancel_wm_size_and_render_rgba32() {
        let mut cpl = IntlCplRecomp::new();

        // Ctrl+Tab cycles RegionalOptions -> Languages -> Advanced
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, IntlTab::Languages);
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, IntlTab::Advanced);

        // Ctrl+Shift+Tab returns Advanced -> Languages
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL | FSHIFT, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, IntlTab::Languages);

        // F1 triggers Help
        assert_eq!(cpl.dispatch_accel(FVIRTKEY, VK_F1), WndProcResult::Handled);
        assert_eq!(cpl.help_requests, 1);

        // Cancel reverts uncommitted edits and closes dialog
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_INST_FILES_FOR_ASIAN as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.install_east_asian);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDCANCEL as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.closed);
        assert!(!cpl.accepted);
        assert!(!cpl.pending.install_east_asian);

        // WM_SIZE and render_rgba32 produce valid non-blank frames
        cpl.select_tab(IntlTab::Advanced);
        assert_eq!(
            cpl.wnd_proc(WM_SIZE, 0, make_lparam(420, 380)),
            WndProcResult::Handled
        );
        assert_eq!(cpl.dialog_tree.client_size.w, 420);
        assert_eq!(cpl.dialog_tree.client_size.h, 380);

        let adv_frame = cpl.render_rgba32(420, 380);
        assert_eq!(adv_frame.len(), 420 * 380 * 4);
        assert!(adv_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        cpl.open_dialog(IntlCplActiveDialog::PropertySheet);
        let sheet_frame = cpl.render_rgba32(420, 440);
        assert_eq!(sheet_frame.len(), 420 * 440 * 4);
        assert!(sheet_frame
            .chunks_exact(4)
            .any(|px| px != XP_DIALOG_BG_RGBA));
    }

    #[test]
    fn mouse_clicks_switch_tabs_cycle_locale_toggle_asian_and_apply() {
        let mut cpl = IntlCplRecomp::new();
        cpl.wnd_proc(WM_SIZE, 0, make_lparam(420, 400));
        let frame_reg = cpl.render_rgba32(420, 400);

        // Click locale combobox to cycle locale profile
        let combo_rect = cpl
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_LANGUAGELIST)
            .unwrap()
            .rect;
        let orig_locale = cpl.pending.locale_index;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((combo_rect.x + 12) as i16, (combo_rect.y + 8) as i16),
            ),
            WndProcResult::Handled
        );
        assert_ne!(cpl.pending.locale_index, orig_locale);
        assert!(cpl.dirty);

        // Click Languages tab (index 1)
        let tab_w = ((420 - 16) / 3).max(60);
        assert_eq!(
            cpl.wnd_proc(WM_LBUTTONDOWN, 1, make_lparam((8 + tab_w + 10) as i16, 10)),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, IntlTab::Languages);
        let frame_lang = cpl.render_rgba32(420, 400);
        assert_ne!(frame_reg, frame_lang);

        // Click "Install files for East Asian languages" checkbox
        let cb_rect = cpl
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_INST_FILES_FOR_ASIAN)
            .unwrap()
            .rect;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((cb_rect.x + 6) as i16, (cb_rect.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert!(cpl.pending.install_east_asian);

        // Click Apply button
        let (_, _, apply_r) = cpl.sheet_button_rects(420, 400);
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((apply_r.x + 10) as i16, (apply_r.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert!(!cpl.dirty);
        assert!(cpl.committed.install_east_asian);
    }
}
