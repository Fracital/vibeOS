//! Reassembled Windows `powercfg.cpl` (Power Options Properties Control Panel Applet).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates extracted from `powercfg.cpl`
//! (`DLG_POWER_PROPSHEET`, `DLG_POWERSCHEMESPAGE_ACDC`, `DLG_POWERSCHEMESPAGE_AC`,
//! `DLG_PROPPAGEALARMS`, `DLG_PROPPAGEPOWERMETER`, `DLG_PROPPAGEADVANCED`,
//! `DLG_PROPPAGEHIBERNATE`, `DLG_PROPPAGEUPS`, `DLG_SAVEPOWERSCHEME`,
//! `DLG_ALARM_ACTION`), `RecompControlSpec` arrays with exact DLU geometry,
//! `RT_MENU` hierarchies (`MENU_POWER_SYSTEM`, `MENU_TRAY_POWER`), and
//! `RT_ACCELERATOR` entries (`ACCEL_POWERCFG_CPL`).
//!
//! `PowerCfgCplRecomp` drives live `crate::recomp::RecompDialogTree::from_spec` trees in
//! exact `DLGTEMPLATE` HWND order, implements Win32 `WM_COMMAND`, `WM_NOTIFY`,
//! `WM_HSCROLL`, `WM_SIZE`, `WM_INITDIALOG`, and `WM_CLOSE` dispatch across all Power
//! Options tabs (Power Schemes, Alarms, Power Meter, Advanced, Hibernate, UPS) plus
//! Save Scheme and Alarm Actions modal dialogs, and renders RGBA32 frames via
//! `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (powercfg.cpl)
// ============================================================================

pub const PE_FILE_NAME: &str = "powercfg.cpl";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const CPL_ENTRY_EXPORT: &str = "CPlApplet";
pub const PE_DIALOG_COUNT: usize = 10;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 9;

// Dialog resource IDs (extracted from powercfg.cpl PE .rsrc)
pub const IDD_POWERSCHEMESPAGE_ACDC: u32 = 70;
pub const IDD_POWERSCHEMESPAGE_AC: u32 = 71;
pub const IDD_PROPPAGEALARMS: u32 = 72;
pub const IDD_PROPPAGEPOWERMETER: u32 = 73;
pub const IDD_PROPPAGEADVANCED: u32 = 74;
pub const IDD_PROPPAGEHIBERNATE: u32 = 75;
pub const IDD_SAVEPOWERSCHEME: u32 = 76;
pub const IDD_PROPPAGEUPS: u32 = 77;
pub const IDD_ALARM_ACTION: u32 = 78;
pub const IDD_POWER_PROPSHEET: u32 = 100;

// Menu resource IDs
pub const IDR_POWER_SYSTEM_MENU: u32 = 300;
pub const IDR_POWER_TRAY_MENU: u32 = 301;

// Standard dialog & property sheet button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;
pub const IDC_PROPSHEET_TAB: u32 = 12320;
pub const IDC_APPLY: u32 = 12321;
pub const IDC_STATIC: u32 = 0xFFFF_FFFF;

// Icon resource IDs (powercfg.cpl)
pub const IDI_AC: u32 = 175;
pub const IDI_DC: u32 = 176;
pub const IDI_ACDC: u32 = 177;
pub const IDI_HIBERNATE: u32 = 179;
pub const IDI_UPS: u32 = 180;

// Power Schemes tab controls (IDD_POWERSCHEMESPAGE_ACDC = 70, IDD_POWERSCHEMESPAGE_AC = 71)
pub const IDC_ENERGYLIST: u32 = 200;
pub const IDC_GRPDETAIL: u32 = 201;
pub const IDC_DETSTR: u32 = 202;
pub const IDC_SAT: u32 = 203;
pub const IDC_SAC: u32 = 204;
pub const IDC_SBT: u32 = 205;
pub const IDC_SDC: u32 = 206;
pub const IDC_STANDBYACLIST: u32 = 207;
pub const IDC_STANDBYDCLIST: u32 = 208;
pub const IDC_MONITORACLIST: u32 = 209;
pub const IDC_MONITORDCLIST: u32 = 210;
pub const IDC_STANDBY: u32 = 211;
pub const IDC_MONITOR: u32 = 212;
pub const IDC_DISKACLIST: u32 = 216;
pub const IDC_DISKDCLIST: u32 = 217;
pub const IDC_DISK: u32 = 218;
pub const IDC_HYBERNACLIST: u32 = 219;
pub const IDC_HYBERNDCLIST: u32 = 220;
pub const IDC_HYBERNATE: u32 = 221;
pub const IDC_DELETE_BTN: u32 = 504;
pub const IDC_SAVEAS_BTN: u32 = 505;

// Alarms tab controls (IDD_PROPPAGEALARMS = 72)
pub const IDC_ALARMMSG1: u32 = 301;
pub const IDC_SLIDER1: u32 = 302;
pub const IDC_SLIDER2: u32 = 303;
pub const IDC_ALARMVALUE1: u32 = 304;
pub const IDC_ALARMVALUE2: u32 = 305;
pub const IDC_ALARM1: u32 = 306;
pub const IDC_ALARM2: u32 = 307;
pub const IDC_ALARMACTION_BTN1: u32 = 310;
pub const IDC_ALARMACTION_BTN2: u32 = 311;
pub const IDC_ALARMAKTION1: u32 = 320;
pub const IDC_ALARMPROG1: u32 = 322;
pub const IDC_ALARMAKTION2: u32 = 323;
pub const IDC_ALARMMSG2: u32 = 324;
pub const IDC_ALARMPROG2: u32 = 325;

// Power Meter / Battery tab controls (IDD_PROPPAGEPOWERMETER = 73)
pub const IDC_PM_SOURCE_VAL: u32 = 350;
pub const IDC_PM_TOTAL_VAL: u32 = 351;
pub const IDC_PM_SHOW_DETAILS: u32 = 352;
pub const IDC_PM_BAT1_LABEL: u32 = 353;
pub const IDC_PM_BAT1_VAL: u32 = 354;
pub const IDC_PM_BAT2_LABEL: u32 = 355;
pub const IDC_PM_BAT2_VAL: u32 = 356;
pub const IDC_PM_REFRESH: u32 = 357;

// Advanced tab controls (IDD_PROPPAGEADVANCED = 74)
pub const IDC_SYSTRAYBATTERYMETER: u32 = 400;
pub const IDC_PASSWORDLOGON: u32 = 401;
pub const IDC_VIDEODIMDISPLAY: u32 = 402;
pub const IDC_SLIDCLOSE: u32 = 403;
pub const IDC_LIDCLOSE: u32 = 404;
pub const IDC_SPOWERBUTTON: u32 = 405;
pub const IDC_POWERBUTTON: u32 = 406;
pub const IDC_SSLEEPBUTTON: u32 = 407;
pub const IDC_SLEEPBUTTON: u32 = 408;

// Hibernate tab controls (IDD_PROPPAGEHIBERNATE = 75)
pub const IDC_HIBERNATEFILE: u32 = 500;
pub const IDC_FREESPACE: u32 = 501;
pub const IDC_SPACEFORHIBERNATEFILE: u32 = 502;
pub const IDC_TOLESSFREESPACE: u32 = 503;

// Save Scheme modal control (IDD_SAVEPOWERSCHEME = 76)
pub const IDC_SCHEMENAME: u32 = 620;

// UPS tab controls (IDD_PROPPAGEUPS = 77)
pub const IDC_UPS_SOURCE_VAL: u32 = 700;
pub const IDC_UPS_RUNTIME_VAL: u32 = 701;
pub const IDC_UPS_CAPACITY_VAL: u32 = 702;
pub const IDC_UPS_CONDITION_VAL: u32 = 703;
pub const IDC_UPS_MANUFACTURER_VAL: u32 = 704;
pub const IDC_UPS_MODEL_VAL: u32 = 705;
pub const IDC_UPS_SELECT_BTN: u32 = 706;
pub const IDC_UPS_CONFIGURE_BTN: u32 = 707;
pub const IDC_UPS_STATUS_MSG: u32 = 708;

// Alarm Actions modal controls (IDD_ALARM_ACTION = 78)
pub const IDC_AA_SOUND: u32 = 800;
pub const IDC_AA_TEXT: u32 = 801;
pub const IDC_AA_ENABLE_ACTION: u32 = 802;
pub const IDC_AA_ACTION_COMBO: u32 = 803;
pub const IDC_AA_FORCE_ACTION: u32 = 804;
pub const IDC_AA_RUN_PROG: u32 = 805;
pub const IDC_AA_PROG_EDIT: u32 = 806;

// Menu & Accelerator command IDs
pub const IDM_SYS_RESTORE: u32 = 42001;
pub const IDM_SYS_MOVE: u32 = 42002;
pub const IDM_SYS_CLOSE: u32 = 42003;
pub const IDM_HELP_TOPICS: u32 = 42004;
pub const IDM_HELP_WHATS_THIS: u32 = 42005;
pub const IDM_TAB_NEXT: u32 = 42010;
pub const IDM_TAB_PREV: u32 = 42011;
pub const IDM_SCHEME_SAVEAS: u32 = 42020;
pub const IDM_SCHEME_DELETE: u32 = 42021;
pub const IDM_TRAY_ADJUST_PROPS: u32 = 42030;
pub const IDM_TRAY_OPEN_METER: u32 = 42031;
pub const IDM_TRAY_SCHEME_BASE: u32 = 42040;
pub const IDM_REFRESH_POWER: u32 = 42050;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_LBUTTONDOWN: u32 = 0x0201;

// Win32 Notification codes
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;
pub const TCN_SELCHANGE: i32 = -551;

// Win32 Trackbar (WM_HSCROLL) notification codes
pub const TB_LINEUP: u16 = 0;
pub const TB_LINEDOWN: u16 = 1;
pub const TB_PAGEUP: u16 = 2;
pub const TB_PAGEDOWN: u16 = 3;
pub const TB_THUMBPOSITION: u16 = 4;
pub const TB_THUMBTRACK: u16 = 5;
pub const TB_ENDTRACK: u16 = 8;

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
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;

pub const DS_SHELLFONT: u32 = 0x0000_0048;
pub const DS_MODALFRAME: u32 = 0x0000_0080;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const SS_ICON: u32 = 0x0000_0003;

pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;

pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
pub const CBS_AUTOHSCROLL: u32 = 0x0000_0040;
pub const CBS_SORT: u32 = 0x0000_0100;

pub const TBS_AUTOTICKS: u32 = 0x0000_0001;
pub const TCS_TABS: u32 = 0x0000_0000;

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
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;
pub const VK_F5: u16 = 0x74;

// Windows XP Luna dialog face background color (#ECE9D8)
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];

// Timeout table extracted from powercfg.cpl RT_STRING (STR 150..165)
pub const POWER_TIMEOUT_STRINGS: [&str; 16] = [
    "After 1 min",
    "After 2 mins",
    "After 3 mins",
    "After 5 mins",
    "After 10 mins",
    "After 15 mins",
    "After 20 mins",
    "After 25 mins",
    "After 30 mins",
    "After 45 mins",
    "After 1 hour",
    "After 2 hours",
    "After 3 hours",
    "After 4 hours",
    "After 5 hours",
    "Never",
];

pub const POWER_TIMEOUT_SECONDS: [u32; 16] = [
    60, 120, 180, 300, 600, 900, 1200, 1500, 1800, 2700, 3600, 7200, 10800, 14400, 18000, 0,
];

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry from powercfg.cpl)
// ============================================================================

/// `IDD_POWER_PROPSHEET` (100): Outer Property Sheet container for Power Options Properties.
pub const CONTROLS_POWER_PROPSHEET: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROPSHEET_TAB,
        class_name: "SysTabControl32",
        text: "Power Schemes|Alarms|Power Meter|Advanced|Hibernate|UPS",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP | TCS_TABS,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 252,
        cy: 228,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 52,
        y: 239,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 106,
        y: 239,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 160,
        y: 239,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "Help",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 214,
        y: 239,
        cx: 45,
        cy: 14,
    },
];

pub const DLG_POWER_PROPSHEET: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_POWER_PROPSHEET,
    title: "Power Options Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 266,
    cy: 260,
    controls: CONTROLS_POWER_PROPSHEET,
};

/// `IDD_POWERSCHEMESPAGE_ACDC` (70): Power Schemes tab (AC/DC laptop layout, 24 controls).
pub const CONTROLS_POWERSCHEMESPAGE_ACDC: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDI_ACDC,
        class_name: "STATIC",
        text: "#177",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select the power scheme with the most appropriate settings for this computer. Note that changing the settings below will modify the selected scheme.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 6,
        cx: 208,
        cy: 36,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "P&ower schemes",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 43,
        cx: 240,
        cy: 50,
    },
    RecompControlSpec {
        id: IDC_ENERGYLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_AUTOHSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 14,
        y: 54,
        cx: 224,
        cy: 92,
    },
    RecompControlSpec {
        id: IDC_SAVEAS_BTN,
        class_name: "BUTTON",
        text: "&Save As...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 85,
        y: 72,
        cx: 80,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DELETE_BTN,
        class_name: "BUTTON",
        text: "&Delete",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 173,
        y: 72,
        cx: 64,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_GRPDETAIL,
        class_name: "BUTTON",
        text: "",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 95,
        cx: 240,
        cy: 119,
    },
    RecompControlSpec {
        id: IDC_DETSTR,
        class_name: "STATIC",
        text: "When computer is:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 110,
        cx: 60,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_SAC,
        class_name: "STATIC",
        text: "Plugged in",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 100,
        y: 110,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_SAT,
        class_name: "STATIC",
        text: "#175",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 141,
        y: 122,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_SDC,
        class_name: "STATIC",
        text: "Running on batteries",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 173,
        y: 110,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_SBT,
        class_name: "STATIC",
        text: "#176",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 218,
        y: 122,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_MONITOR,
        class_name: "STATIC",
        text: "Turn off &monitor:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 148,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MONITORACLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 145,
        cx: 65,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_MONITORDCLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 173,
        y: 145,
        cx: 65,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_DISK,
        class_name: "STATIC",
        text: "Turn off hard d&isks:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 163,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DISKACLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 160,
        cx: 65,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_DISKDCLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 173,
        y: 160,
        cx: 65,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_STANDBY,
        class_name: "STATIC",
        text: "System s&tandby:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 178,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STANDBYACLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 175,
        cx: 65,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_STANDBYDCLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 173,
        y: 175,
        cx: 65,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_HYBERNATE,
        class_name: "STATIC",
        text: "System &hibernates:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 193,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HYBERNACLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 190,
        cx: 65,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_HYBERNDCLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 173,
        y: 190,
        cx: 65,
        cy: 150,
    },
];

pub const DLG_POWERSCHEMESPAGE_ACDC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_POWERSCHEMESPAGE_ACDC,
    title: "Power Schemes",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 220,
    controls: CONTROLS_POWERSCHEMESPAGE_ACDC,
};

/// `IDD_POWERSCHEMESPAGE_AC` (71): Power Schemes tab (AC-only desktop layout, 15 controls).
pub const CONTROLS_POWERSCHEMESPAGE_AC: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDI_ACDC,
        class_name: "STATIC",
        text: "#177",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select the power scheme with the most appropriate settings for this computer. Note that changing the settings below will modify the selected scheme.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 6,
        cx: 208,
        cy: 36,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "P&ower schemes",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 43,
        cx: 240,
        cy: 50,
    },
    RecompControlSpec {
        id: IDC_ENERGYLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | CBS_AUTOHSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 14,
        y: 54,
        cx: 224,
        cy: 92,
    },
    RecompControlSpec {
        id: IDC_SAVEAS_BTN,
        class_name: "BUTTON",
        text: "&Save As...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 85,
        y: 72,
        cx: 80,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DELETE_BTN,
        class_name: "BUTTON",
        text: "&Delete",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 173,
        y: 72,
        cx: 64,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_GRPDETAIL,
        class_name: "BUTTON",
        text: "",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 95,
        cx: 240,
        cy: 119,
    },
    RecompControlSpec {
        id: IDC_MONITOR,
        class_name: "STATIC",
        text: "Turn off &monitor:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 148,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MONITORACLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 145,
        cx: 140,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_DISK,
        class_name: "STATIC",
        text: "Turn off hard d&isks:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 163,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DISKACLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 160,
        cx: 140,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_STANDBY,
        class_name: "STATIC",
        text: "System s&tandby:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 178,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STANDBYACLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 175,
        cx: 140,
        cy: 150,
    },
    RecompControlSpec {
        id: IDC_HYBERNATE,
        class_name: "STATIC",
        text: "System &hibernates:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 13,
        y: 193,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HYBERNACLIST,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 190,
        cx: 140,
        cy: 150,
    },
];

pub const DLG_POWERSCHEMESPAGE_AC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_POWERSCHEMESPAGE_AC,
    title: "Power Schemes",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 220,
    controls: CONTROLS_POWERSCHEMESPAGE_AC,
};

/// `IDD_PROPPAGEALARMS` (72): Alarms tab (exact 22-control DLGTEMPLATE from `powercfg.cpl`).
pub const CONTROLS_PROPPAGEALARMS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Low battery alarm",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 7,
        cx: 239,
        cy: 99,
    },
    RecompControlSpec {
        id: IDC_ALARM1,
        class_name: "BUTTON",
        text: "Activate &low battery alarm when power level reaches:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 17,
        cx: 225,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ALARMVALUE1,
        class_name: "STATIC",
        text: "10%",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 28,
        y: 32,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SLIDER1,
        class_name: "MSCTLS_TRACKBAR32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 47,
        y: 32,
        cx: 194,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_ALARMACTION_BTN1,
        class_name: "BUTTON",
        text: "Alar&m Action...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 148,
        y: 50,
        cx: 88,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Notification:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 28,
        y: 67,
        cx: 89,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ALARMMSG1,
        class_name: "STATIC",
        text: "?",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 118,
        y: 67,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Action:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 28,
        y: 79,
        cx: 89,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ALARMAKTION1,
        class_name: "STATIC",
        text: "?",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 118,
        y: 79,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Run Program:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 28,
        y: 91,
        cx: 89,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ALARMPROG1,
        class_name: "STATIC",
        text: "?",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 118,
        y: 91,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Critical battery alarm",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 115,
        cx: 239,
        cy: 99,
    },
    RecompControlSpec {
        id: IDC_ALARM2,
        class_name: "BUTTON",
        text: "Activate &critical battery alarm when power level reaches:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 125,
        cx: 225,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ALARMVALUE2,
        class_name: "STATIC",
        text: "3%",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 28,
        y: 140,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SLIDER2,
        class_name: "MSCTLS_TRACKBAR32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 47,
        y: 140,
        cx: 194,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_ALARMACTION_BTN2,
        class_name: "BUTTON",
        text: "Alar&m Action...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 148,
        y: 158,
        cx: 88,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Notification:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 28,
        y: 175,
        cx: 89,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ALARMMSG2,
        class_name: "STATIC",
        text: "?",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 118,
        y: 175,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Action:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 28,
        y: 187,
        cx: 89,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ALARMAKTION2,
        class_name: "STATIC",
        text: "?",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 118,
        y: 187,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Run Program:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 28,
        y: 199,
        cx: 89,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ALARMPROG2,
        class_name: "STATIC",
        text: "?",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 118,
        y: 199,
        cx: 125,
        cy: 10,
    },
];

pub const DLG_PROPPAGEALARMS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGEALARMS,
    title: "Alarms",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 220,
    controls: CONTROLS_PROPPAGEALARMS,
};

/// `IDD_PROPPAGEPOWERMETER` (73): Power Meter / Battery tab (`batmeter.dll` / `powercfg.cpl`).
pub const CONTROLS_PROPPAGEPOWERMETER: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDI_DC,
        class_name: "STATIC",
        text: "#176",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Power status",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 7,
        cx: 208,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Current power source:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 22,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PM_SOURCE_VAL,
        class_name: "STATIC",
        text: "AC power",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 132,
        y: 22,
        cx: 112,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Total battery power remaining:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 35,
        cx: 110,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PM_TOTAL_VAL,
        class_name: "STATIC",
        text: "100%",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 152,
        y: 35,
        cx: 92,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PM_SHOW_DETAILS,
        class_name: "BUTTON",
        text: "Show details for each &battery.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 54,
        cx: 224,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Battery status",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 70,
        cx: 240,
        cy: 118,
    },
    RecompControlSpec {
        id: IDC_PM_BAT1_LABEL,
        class_name: "STATIC",
        text: "#1",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 20,
        y: 90,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PM_BAT1_VAL,
        class_name: "STATIC",
        text: "100% (Online, Charging)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 65,
        y: 90,
        cx: 170,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PM_BAT2_LABEL,
        class_name: "STATIC",
        text: "#2",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 20,
        y: 114,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PM_BAT2_VAL,
        class_name: "STATIC",
        text: "Not present",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 65,
        y: 114,
        cx: 170,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PM_REFRESH,
        class_name: "BUTTON",
        text: "&Refresh",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 184,
        y: 196,
        cx: 60,
        cy: 14,
    },
];

pub const DLG_PROPPAGEPOWERMETER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGEPOWERMETER,
    title: "Power Meter",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 220,
    controls: CONTROLS_PROPPAGEPOWERMETER,
};

/// `IDD_PROPPAGEADVANCED` (74): Advanced tab (exact 13-control DLGTEMPLATE from `powercfg.cpl`).
pub const CONTROLS_PROPPAGEADVANCED: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDI_ACDC,
        class_name: "STATIC",
        text: "#177",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select the power-saving settings you want to use.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 6,
        cx: 208,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Options",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 30,
        cx: 240,
        cy: 65,
    },
    RecompControlSpec {
        id: IDC_SYSTRAYBATTERYMETER,
        class_name: "BUTTON",
        text: "Alway&s show icon on the taskbar",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 17,
        y: 43,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PASSWORDLOGON,
        class_name: "BUTTON",
        text: "&Prompt for password when computer resumes from standby",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 17,
        y: 60,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VIDEODIMDISPLAY,
        class_name: "BUTTON",
        text: "&Dim display when running on batteries",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 17,
        y: 78,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Power buttons",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 101,
        cx: 240,
        cy: 110,
    },
    RecompControlSpec {
        id: IDC_SLIDCLOSE,
        class_name: "STATIC",
        text: "&When I close the lid of my portable computer:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 115,
        cx: 222,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LIDCLOSE,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_SORT | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 15,
        y: 127,
        cx: 220,
        cy: 90,
    },
    RecompControlSpec {
        id: IDC_SPOWERBUTTON,
        class_name: "STATIC",
        text: "Wh&en I press the power button on my computer:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 145,
        cx: 222,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_POWERBUTTON,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_SORT | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 15,
        y: 157,
        cx: 220,
        cy: 90,
    },
    RecompControlSpec {
        id: IDC_SSLEEPBUTTON,
        class_name: "STATIC",
        text: "Whe&n I press the sleep button on my computer:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 175,
        cx: 222,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SLEEPBUTTON,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_SORT | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 15,
        y: 187,
        cx: 220,
        cy: 90,
    },
];

pub const DLG_PROPPAGEADVANCED: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGEADVANCED,
    title: "Advanced",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 220,
    controls: CONTROLS_PROPPAGEADVANCED,
};

/// `IDD_PROPPAGEHIBERNATE` (75): Hibernate tab (exact 10-control DLGTEMPLATE from `powercfg.cpl`).
pub const CONTROLS_PROPPAGEHIBERNATE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDI_HIBERNATE,
        class_name: "STATIC",
        text: "#179",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "When your computer hibernates, it stores whatever it has in memory on your hard disk and then shuts down. When your computer comes out of hibernation, it returns to its previous state.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 6,
        cx: 208,
        cy: 35,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Hibernate",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 41,
        cx: 240,
        cy: 32,
    },
    RecompControlSpec {
        id: IDC_HIBERNATEFILE,
        class_name: "BUTTON",
        text: "Enable &hibernation",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 17,
        y: 55,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Disk space for hibernation",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 80,
        cx: 240,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Free disk space:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 95,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FREESPACE,
        class_name: "STATIC",
        text: "?",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 170,
        y: 95,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Disk space required to hibernate:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 115,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPACEFORHIBERNATEFILE,
        class_name: "STATIC",
        text: "?",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 170,
        y: 115,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TOLESSFREESPACE,
        class_name: "STATIC",
        text: "You must free some disk space before your computer can hibernate.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 135,
        cx: 224,
        cy: 20,
    },
];

pub const DLG_PROPPAGEHIBERNATE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGEHIBERNATE,
    title: "Hibernate",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 220,
    controls: CONTROLS_PROPPAGEHIBERNATE,
};

/// `IDD_PROPPAGEUPS` (77): Uninterruptible Power Supply (UPS) tab (`powercfg.cpl`).
pub const CONTROLS_PROPPAGEUPS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDI_UPS,
        class_name: "STATIC",
        text: "#180",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Status",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 7,
        cx: 240,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Current power source:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 22,
        cx: 105,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UPS_SOURCE_VAL,
        class_name: "STATIC",
        text: "Utility power",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 124,
        y: 22,
        cx: 114,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Estimated UPS runtime:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 37,
        cx: 105,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UPS_RUNTIME_VAL,
        class_name: "STATIC",
        text: "Unknown",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 124,
        y: 37,
        cx: 114,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Estimated UPS capacity:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 52,
        cx: 105,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UPS_CAPACITY_VAL,
        class_name: "STATIC",
        text: "100%",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 124,
        y: 52,
        cx: 114,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Battery condition:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 67,
        cx: 105,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UPS_CONDITION_VAL,
        class_name: "STATIC",
        text: "Good",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 124,
        y: 67,
        cx: 114,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Details",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 94,
        cx: 240,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Manufacturer:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 110,
        cx: 75,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UPS_MANUFACTURER_VAL,
        class_name: "STATIC",
        text: "(None)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 96,
        y: 110,
        cx: 142,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Model:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 126,
        cx: 75,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UPS_MODEL_VAL,
        class_name: "STATIC",
        text: "(None)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 96,
        y: 126,
        cx: 142,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_UPS_SELECT_BTN,
        class_name: "BUTTON",
        text: "&Select...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 116,
        y: 146,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UPS_CONFIGURE_BTN,
        class_name: "BUTTON",
        text: "&Configure...",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 146,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_UPS_STATUS_MSG,
        class_name: "STATIC",
        text: "The UPS service is currently stopped.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 180,
        cx: 224,
        cy: 20,
    },
];

pub const DLG_PROPPAGEUPS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGEUPS,
    title: "UPS",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 220,
    controls: CONTROLS_PROPPAGEUPS,
};

/// `IDD_SAVEPOWERSCHEME` (76): Save Scheme modal (exact 4-control DLGTEMPLATE from `powercfg.cpl`).
pub const CONTROLS_SAVEPOWERSCHEME: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Save this power scheme as:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 180,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_SCHEMENAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 7,
        y: 18,
        cx: 176,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 79,
        y: 40,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 133,
        y: 40,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_SAVEPOWERSCHEME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SAVEPOWERSCHEME,
    title: "Save Scheme",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 190,
    cy: 62,
    controls: CONTROLS_SAVEPOWERSCHEME,
};

/// `IDD_ALARM_ACTION` (78): Low / Critical Battery Alarm Actions modal dialog.
pub const CONTROLS_ALARM_ACTION: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Notification",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 214,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_AA_SOUND,
        class_name: "BUTTON",
        text: "&Sound alarm",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 20,
        cx: 190,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AA_TEXT,
        class_name: "BUTTON",
        text: "&Display message",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 34,
        cx: 190,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Alarm action",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 54,
        cx: 214,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_AA_ENABLE_ACTION,
        class_name: "BUTTON",
        text: "&When the alarm goes off, the computer will:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 67,
        cx: 196,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AA_ACTION_COMBO,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 28,
        y: 80,
        cx: 180,
        cy: 72,
    },
    RecompControlSpec {
        id: IDC_AA_FORCE_ACTION,
        class_name: "BUTTON",
        text: "&Force stand by or shutdown even if a program stops responding.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 28,
        y: 96,
        cx: 186,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AA_RUN_PROG,
        class_name: "BUTTON",
        text: "&Run a program:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 116,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AA_PROG_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 90,
        y: 114,
        cx: 131,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 117,
        y: 140,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 171,
        y: 140,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ALARM_ACTION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ALARM_ACTION,
    title: "Alarm Actions",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 228,
    cy: 162,
    controls: CONTROLS_ALARM_ACTION,
};

/// All 10 embedded Win32 `RT_DIALOG` templates for `powercfg.cpl`.
pub const POWERCFG_CPL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_POWER_PROPSHEET,
    &DLG_POWERSCHEMESPAGE_ACDC,
    &DLG_POWERSCHEMESPAGE_AC,
    &DLG_PROPPAGEALARMS,
    &DLG_PROPPAGEPOWERMETER,
    &DLG_PROPPAGEADVANCED,
    &DLG_PROPPAGEHIBERNATE,
    &DLG_PROPPAGEUPS,
    &DLG_SAVEPOWERSCHEME,
    &DLG_ALARM_ACTION,
];

// ============================================================================
// Authentic Win32 RT_MENU Trees & RT_ACCELERATOR Table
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
        text: "&Help Topics\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_WHATS_THIS,
        flags: MF_STRING,
        text: "&What's This?",
        children: &[],
    },
];

/// System and Help menu tree for the Power Options Properties sheet.
pub const MENU_POWER_SYSTEM: &[RecompMenuItem] = &[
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

/// Taskbar Power Meter notification icon context menu (`batmeter.dll` / `powercfg.cpl`).
pub const MENU_TRAY_POWER: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TRAY_ADJUST_PROPS,
        flags: MF_STRING,
        text: "&Adjust Power Properties",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_OPEN_METER,
        flags: MF_STRING,
        text: "&Open Power Meter",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_SCHEME_BASE,
        flags: MF_STRING,
        text: "Home/Office Desk",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_SCHEME_BASE + 1,
        flags: MF_STRING,
        text: "Portable/Laptop",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_SCHEME_BASE + 2,
        flags: MF_STRING,
        text: "Presentation",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_SCHEME_BASE + 3,
        flags: MF_STRING,
        text: "Always On",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_SCHEME_BASE + 4,
        flags: MF_STRING,
        text: "Minimal Power Management",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TRAY_SCHEME_BASE + 5,
        flags: MF_STRING,
        text: "Max Battery",
        children: &[],
    },
];

pub const POWERCFG_CPL_MENUS: &[&[RecompMenuItem]] = &[MENU_POWER_SYSTEM, MENU_TRAY_POWER];

/// Authentic `RT_ACCELERATOR` table for Power Options Properties (`powercfg.cpl`).
pub const ACCEL_POWERCFG_CPL: &[RecompAccel] = &[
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
        virt: FVIRTKEY | FALT,
        key: b'A' as u16,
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
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'S' as u16,
        cmd: IDM_SCHEME_SAVEAS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE,
        cmd: IDM_SCHEME_DELETE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_REFRESH_POWER as u16,
    },
];

// ============================================================================
// Domain Model: Tabs, Schemes, Alarms, Battery Meter, Advanced, Hibernate, UPS
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PowerTab {
    PowerSchemes = 0,
    Alarms = 1,
    PowerMeter = 2,
    Advanced = 3,
    Hibernate = 4,
    Ups = 5,
}

impl PowerTab {
    pub const ALL: [PowerTab; 6] = [
        PowerTab::PowerSchemes,
        PowerTab::Alarms,
        PowerTab::PowerMeter,
        PowerTab::Advanced,
        PowerTab::Hibernate,
        PowerTab::Ups,
    ];

    pub const fn from_index(index: usize) -> Option<Self> {
        match index {
            0 => Some(Self::PowerSchemes),
            1 => Some(Self::Alarms),
            2 => Some(Self::PowerMeter),
            3 => Some(Self::Advanced),
            4 => Some(Self::Hibernate),
            5 => Some(Self::Ups),
            _ => None,
        }
    }

    pub const fn index(self) -> usize {
        self as usize
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::PowerSchemes => "Power Schemes",
            Self::Alarms => "Alarms",
            Self::PowerMeter => "Power Meter",
            Self::Advanced => "Advanced",
            Self::Hibernate => "Hibernate",
            Self::Ups => "UPS",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::PowerSchemes => Self::Alarms,
            Self::Alarms => Self::PowerMeter,
            Self::PowerMeter => Self::Advanced,
            Self::Advanced => Self::Hibernate,
            Self::Hibernate => Self::Ups,
            Self::Ups => Self::PowerSchemes,
        }
    }

    pub const fn prev(self) -> Self {
        match self {
            Self::PowerSchemes => Self::Ups,
            Self::Alarms => Self::PowerSchemes,
            Self::PowerMeter => Self::Alarms,
            Self::Advanced => Self::PowerMeter,
            Self::Hibernate => Self::Advanced,
            Self::Ups => Self::Hibernate,
        }
    }

    pub const fn active_dialog(self, has_battery: bool) -> PowerCfgActiveDialog {
        match self {
            Self::PowerSchemes => {
                if has_battery {
                    PowerCfgActiveDialog::PowerSchemesAcDc
                } else {
                    PowerCfgActiveDialog::PowerSchemesAc
                }
            }
            Self::Alarms => PowerCfgActiveDialog::Alarms,
            Self::PowerMeter => PowerCfgActiveDialog::PowerMeter,
            Self::Advanced => PowerCfgActiveDialog::Advanced,
            Self::Hibernate => PowerCfgActiveDialog::Hibernate,
            Self::Ups => PowerCfgActiveDialog::Ups,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PowerCfgActiveDialog {
    PropertySheet,
    PowerSchemesAcDc,
    PowerSchemesAc,
    Alarms,
    PowerMeter,
    Advanced,
    Hibernate,
    Ups,
    SaveScheme,
    AlarmAction,
}

impl PowerCfgActiveDialog {
    pub const fn res_id(self) -> u32 {
        match self {
            Self::PropertySheet => IDD_POWER_PROPSHEET,
            Self::PowerSchemesAcDc => IDD_POWERSCHEMESPAGE_ACDC,
            Self::PowerSchemesAc => IDD_POWERSCHEMESPAGE_AC,
            Self::Alarms => IDD_PROPPAGEALARMS,
            Self::PowerMeter => IDD_PROPPAGEPOWERMETER,
            Self::Advanced => IDD_PROPPAGEADVANCED,
            Self::Hibernate => IDD_PROPPAGEHIBERNATE,
            Self::Ups => IDD_PROPPAGEUPS,
            Self::SaveScheme => IDD_SAVEPOWERSCHEME,
            Self::AlarmAction => IDD_ALARM_ACTION,
        }
    }

    pub const fn spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::PropertySheet => &DLG_POWER_PROPSHEET,
            Self::PowerSchemesAcDc => &DLG_POWERSCHEMESPAGE_ACDC,
            Self::PowerSchemesAc => &DLG_POWERSCHEMESPAGE_AC,
            Self::Alarms => &DLG_PROPPAGEALARMS,
            Self::PowerMeter => &DLG_PROPPAGEPOWERMETER,
            Self::Advanced => &DLG_PROPPAGEADVANCED,
            Self::Hibernate => &DLG_PROPPAGEHIBERNATE,
            Self::Ups => &DLG_PROPPAGEUPS,
            Self::SaveScheme => &DLG_SAVEPOWERSCHEME,
            Self::AlarmAction => &DLG_ALARM_ACTION,
        }
    }
}

/// Power button / lid / alarm action (matches `powercfg.cpl` `STR 100..121`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PowerAction {
    DoNothing = 0,
    AskMe = 1,
    StandBy = 2,
    Hibernate = 3,
    ShutDown = 4,
}

impl PowerAction {
    pub const ALL: [PowerAction; 5] = [
        PowerAction::DoNothing,
        PowerAction::AskMe,
        PowerAction::StandBy,
        PowerAction::Hibernate,
        PowerAction::ShutDown,
    ];

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::DoNothing),
            1 => Some(Self::AskMe),
            2 => Some(Self::StandBy),
            3 => Some(Self::Hibernate),
            4 => Some(Self::ShutDown),
            _ => None,
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::DoNothing => "Do nothing",
            Self::AskMe => "Ask me what to do",
            Self::StandBy => "Stand by",
            Self::Hibernate => "Hibernate",
            Self::ShutDown => "Shut down",
        }
    }

    pub const fn alarm_label(self) -> &'static str {
        match self {
            Self::DoNothing => "No action",
            Self::AskMe => "Ask me what to do",
            Self::StandBy => "Stand by",
            Self::Hibernate => "Hibernate",
            Self::ShutDown => "Shut down",
        }
    }
}

/// Timeout index into `POWER_TIMEOUT_STRINGS` / `POWER_TIMEOUT_SECONDS` (0..=15, 15 = Never).
pub fn timeout_label(index: usize) -> &'static str {
    POWER_TIMEOUT_STRINGS
        .get(index)
        .copied()
        .unwrap_or("Never")
}

pub fn timeout_seconds(index: usize) -> u32 {
    POWER_TIMEOUT_SECONDS.get(index).copied().unwrap_or(0)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PowerScheme {
    pub id: u32,
    pub name: String,
    pub is_builtin: bool,
    pub monitor_ac_idx: usize,
    pub monitor_dc_idx: usize,
    pub disk_ac_idx: usize,
    pub disk_dc_idx: usize,
    pub standby_ac_idx: usize,
    pub standby_dc_idx: usize,
    pub hibernate_ac_idx: usize,
    pub hibernate_dc_idx: usize,
}

impl PowerScheme {
    /// Authentic Windows XP SP3 default power schemes (`powrprof.dll`).
    pub fn default_schemes() -> Vec<Self> {
        vec![
            Self {
                id: 0,
                name: "Home/Office Desk".to_string(),
                is_builtin: true,
                monitor_ac_idx: 6,    // After 20 mins
                monitor_dc_idx: 3,    // After 5 mins
                disk_ac_idx: 15,      // Never
                disk_dc_idx: 4,       // After 10 mins
                standby_ac_idx: 15,   // Never
                standby_dc_idx: 3,    // After 5 mins
                hibernate_ac_idx: 15, // Never
                hibernate_dc_idx: 15, // Never
            },
            Self {
                id: 1,
                name: "Portable/Laptop".to_string(),
                is_builtin: true,
                monitor_ac_idx: 5,    // After 15 mins
                monitor_dc_idx: 3,    // After 5 mins
                disk_ac_idx: 8,       // After 30 mins
                disk_dc_idx: 3,       // After 5 mins
                standby_ac_idx: 6,    // After 20 mins
                standby_dc_idx: 3,    // After 5 mins
                hibernate_ac_idx: 15, // Never
                hibernate_dc_idx: 10, // After 1 hour
            },
            Self {
                id: 2,
                name: "Presentation".to_string(),
                is_builtin: true,
                monitor_ac_idx: 15,   // Never
                monitor_dc_idx: 15,   // Never
                disk_ac_idx: 15,      // Never
                disk_dc_idx: 3,       // After 5 mins
                standby_ac_idx: 15,   // Never
                standby_dc_idx: 5,    // After 15 mins
                hibernate_ac_idx: 15, // Never
                hibernate_dc_idx: 15, // Never
            },
            Self {
                id: 3,
                name: "Always On".to_string(),
                is_builtin: true,
                monitor_ac_idx: 6,    // After 20 mins
                monitor_dc_idx: 5,    // After 15 mins
                disk_ac_idx: 15,      // Never
                disk_dc_idx: 8,       // After 30 mins
                standby_ac_idx: 15,   // Never
                standby_dc_idx: 15,   // Never
                hibernate_ac_idx: 15, // Never
                hibernate_dc_idx: 15, // Never
            },
            Self {
                id: 4,
                name: "Minimal Power Management".to_string(),
                is_builtin: true,
                monitor_ac_idx: 5,    // After 15 mins
                monitor_dc_idx: 3,    // After 5 mins
                disk_ac_idx: 15,      // Never
                disk_dc_idx: 5,       // After 15 mins
                standby_ac_idx: 15,   // Never
                standby_dc_idx: 3,    // After 5 mins
                hibernate_ac_idx: 15, // Never
                hibernate_dc_idx: 15, // Never
            },
            Self {
                id: 5,
                name: "Max Battery".to_string(),
                is_builtin: true,
                monitor_ac_idx: 5,    // After 15 mins
                monitor_dc_idx: 0,    // After 1 min
                disk_ac_idx: 15,      // Never
                disk_dc_idx: 2,       // After 3 mins
                standby_ac_idx: 6,    // After 20 mins
                standby_dc_idx: 1,    // After 2 mins
                hibernate_ac_idx: 9,  // After 45 mins
                hibernate_dc_idx: 3,  // After 5 mins
            },
        ]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AlarmTarget {
    LowBattery,
    CriticalBattery,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatteryAlarmConfig {
    pub enabled: bool,
    pub level_percent: u32,
    pub sound_alarm: bool,
    pub display_message: bool,
    pub enable_action: bool,
    pub action: PowerAction,
    pub force_action: bool,
    pub run_program: bool,
    pub program_path: String,
}

impl BatteryAlarmConfig {
    pub fn notification_summary(&self) -> String {
        match (self.sound_alarm, self.display_message) {
            (true, true) => "Sound, Text".to_string(),
            (true, false) => "Sound".to_string(),
            (false, true) => "Text".to_string(),
            (false, false) => "None".to_string(),
        }
    }

    pub fn action_summary(&self) -> &'static str {
        if self.enable_action {
            self.action.alarm_label()
        } else {
            "No action"
        }
    }

    pub fn program_summary(&self) -> String {
        if self.run_program && !self.program_path.trim().is_empty() {
            self.program_path.clone()
        } else {
            "None".to_string()
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatterySlot {
    pub present: bool,
    pub charging: bool,
    pub percent: u32,
}

impl BatterySlot {
    pub fn status_text(&self) -> String {
        if !self.present {
            "Not present".to_string()
        } else if self.charging {
            format!("{}% (Online, Charging)", self.percent)
        } else {
            format!("{}% (Discharging)", self.percent)
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PowerMeterState {
    pub on_ac_power: bool,
    pub show_each_battery: bool,
    pub batteries: [BatterySlot; 2],
}

impl Default for PowerMeterState {
    fn default() -> Self {
        Self {
            on_ac_power: true,
            show_each_battery: true,
            batteries: [
                BatterySlot {
                    present: true,
                    charging: true,
                    percent: 94,
                },
                BatterySlot {
                    present: false,
                    charging: false,
                    percent: 0,
                },
            ],
        }
    }
}

impl PowerMeterState {
    pub fn total_battery_percent(&self) -> u32 {
        let mut sum = 0u32;
        let mut count = 0u32;
        for b in &self.batteries {
            if b.present {
                sum += b.percent;
                count += 1;
            }
        }
        if count == 0 {
            0
        } else {
            sum / count
        }
    }

    pub fn power_source_label(&self) -> &'static str {
        if self.on_ac_power {
            "AC power"
        } else {
            "Batteries"
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpsState {
    pub configured: bool,
    pub on_utility_power: bool,
    pub manufacturer: String,
    pub model: String,
    pub runtime_minutes: u32,
    pub capacity_percent: u32,
    pub battery_good: bool,
    pub service_running: bool,
}

impl Default for UpsState {
    fn default() -> Self {
        Self {
            configured: false,
            on_utility_power: true,
            manufacturer: "(None)".to_string(),
            model: "(None)".to_string(),
            runtime_minutes: 0,
            capacity_percent: 100,
            battery_good: true,
            service_running: false,
        }
    }
}

impl UpsState {
    pub fn source_text(&self) -> &'static str {
        if !self.configured {
            "Utility power"
        } else if self.on_utility_power {
            "Utility power"
        } else {
            "UPS battery"
        }
    }

    pub fn runtime_text(&self) -> String {
        if !self.configured || self.runtime_minutes == 0 {
            "Unknown".to_string()
        } else {
            format!("{} minutes", self.runtime_minutes)
        }
    }

    pub fn condition_text(&self) -> &'static str {
        if !self.configured {
            "Unknown"
        } else if self.battery_good {
            "Good"
        } else {
            "Replace battery"
        }
    }

    pub fn service_status_text(&self) -> &'static str {
        if self.service_running {
            "The UPS service is currently running."
        } else {
            "The UPS service is currently stopped."
        }
    }
}

/// Complete Power Options settings persisted via `powrprof.dll` APIs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PowerSettings {
    pub active_scheme_index: usize,
    pub low_alarm: BatteryAlarmConfig,
    pub critical_alarm: BatteryAlarmConfig,
    pub show_systray_icon: bool,
    pub prompt_password_on_resume: bool,
    pub dim_display_on_battery: bool,
    pub lid_close_action: PowerAction,
    pub power_button_action: PowerAction,
    pub sleep_button_action: PowerAction,
    pub hibernate_enabled: bool,
    pub free_disk_space_mb: u64,
    pub required_hibernate_mb: u64,
}

impl Default for PowerSettings {
    fn default() -> Self {
        Self {
            active_scheme_index: 1, // Portable/Laptop
            low_alarm: BatteryAlarmConfig {
                enabled: true,
                level_percent: 10,
                sound_alarm: false,
                display_message: true,
                enable_action: false,
                action: PowerAction::DoNothing,
                force_action: false,
                run_program: false,
                program_path: String::new(),
            },
            critical_alarm: BatteryAlarmConfig {
                enabled: true,
                level_percent: 3,
                sound_alarm: true,
                display_message: true,
                enable_action: true,
                action: PowerAction::Hibernate,
                force_action: false,
                run_program: false,
                program_path: String::new(),
            },
            show_systray_icon: true,
            prompt_password_on_resume: false,
            dim_display_on_battery: true,
            lid_close_action: PowerAction::StandBy,
            power_button_action: PowerAction::ShutDown,
            sleep_button_action: PowerAction::StandBy,
            hibernate_enabled: true,
            free_disk_space_mb: 16384,
            required_hibernate_mb: 512,
        }
    }
}

impl PowerSettings {
    pub const fn has_enough_disk_for_hibernate(&self) -> bool {
        self.free_disk_space_mb >= self.required_hibernate_mb
    }
}

/// Recorded `powrprof.dll` persistence events emitted on `Apply` / `OK`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PowerProfileEvent {
    WritePwrScheme,
    SetActivePwrScheme,
    WriteGlobalPwrPolicy,
    SetHibernateFile,
    UpdateUpsConfig,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
}

// ============================================================================
// Live Win32 State Machine: PowerCfgCplRecomp
// ============================================================================

pub struct PowerCfgCplRecomp {
    pub active_tab: PowerTab,
    pub active_dialog: PowerCfgActiveDialog,
    pub dialog_tree: RecompDialogTree,
    pub base_hwnd: u32,
    pub has_battery: bool,
    pub schemes: Vec<PowerScheme>,
    pub committed_schemes: Vec<PowerScheme>,
    pub pending: PowerSettings,
    pub committed: PowerSettings,
    pub power_meter: PowerMeterState,
    pub ups: UpsState,
    pub dirty: bool,
    pub closed: bool,
    pub accepted: bool,
    pub help_requests: u32,
    pub refresh_requests: u32,
    pub save_scheme_buffer: String,
    pub editing_alarm: AlarmTarget,
    pub alarm_modal_draft: BatteryAlarmConfig,
    pub last_power_events: Vec<PowerProfileEvent>,
    pub last_status_message: String,
}

impl Default for PowerCfgCplRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl PowerCfgCplRecomp {
    /// Creates a live `powercfg.cpl` applet instance initialized on the AC/DC Power Schemes tab.
    pub fn new() -> Self {
        Self::with_battery(true)
    }

    /// Creates a live `powercfg.cpl` applet for either portable (AC/DC) or desktop (AC-only) mode.
    pub fn with_battery(has_battery: bool) -> Self {
        let schemes = PowerScheme::default_schemes();
        let mut settings = PowerSettings::default();
        if !has_battery {
            settings.active_scheme_index = 0; // Home/Office Desk
        }
        let initial_dialog = PowerTab::PowerSchemes.active_dialog(has_battery);
        let base_hwnd = 0x0007_0000;
        let dialog_tree = RecompDialogTree::from_spec(
            initial_dialog.spec(),
            base_hwnd,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let alarm_modal_draft = settings.low_alarm.clone();
        let mut this = Self {
            active_tab: PowerTab::PowerSchemes,
            active_dialog: initial_dialog,
            dialog_tree,
            base_hwnd,
            has_battery,
            schemes: schemes.clone(),
            committed_schemes: schemes,
            pending: settings.clone(),
            committed: settings,
            power_meter: PowerMeterState::default(),
            ups: UpsState::default(),
            dirty: false,
            closed: false,
            accepted: false,
            help_requests: 0,
            refresh_requests: 0,
            save_scheme_buffer: String::new(),
            editing_alarm: AlarmTarget::LowBattery,
            alarm_modal_draft,
            last_power_events: Vec::new(),
            last_status_message: String::new(),
        };
        this.sync_dialog_controls();
        this
    }

    pub fn current_scheme(&self) -> &PowerScheme {
        let idx = self
            .pending
            .active_scheme_index
            .min(self.schemes.len().saturating_sub(1));
        &self.schemes[idx]
    }

    pub fn current_scheme_mut(&mut self) -> &mut PowerScheme {
        let idx = self
            .pending
            .active_scheme_index
            .min(self.schemes.len().saturating_sub(1));
        &mut self.schemes[idx]
    }

    /// Rebuilds `self.dialog_tree` from the exact `RecompDialogSpec` in authentic HWND order.
    pub fn open_dialog(&mut self, dialog: PowerCfgActiveDialog) {
        let prev_size = self.dialog_tree.client_size;
        self.active_dialog = dialog;
        self.dialog_tree = RecompDialogTree::from_spec(
            dialog.spec(),
            self.base_hwnd,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        if prev_size.w > 0 && prev_size.h > 0 {
            self.dialog_tree.client_size = prev_size;
        }
        self.sync_dialog_controls();
    }

    /// Switches the active PropertySheet tab and instantiates its dialog tree.
    pub fn select_tab(&mut self, tab: PowerTab) {
        self.active_tab = tab;
        let dialog = tab.active_dialog(self.has_battery);
        self.open_dialog(dialog);
    }

    /// Sets the scheme name buffer while the Save Scheme modal is active.
    pub fn set_save_scheme_name(&mut self, name: &str) {
        self.save_scheme_buffer = name.to_string();
        if self.active_dialog == PowerCfgActiveDialog::SaveScheme {
            self.dialog_tree.set_dlg_item_text(IDC_SCHEMENAME, name);
        }
    }

    /// Sets the program path in the Alarm Actions modal draft.
    pub fn set_alarm_program_path(&mut self, path: &str) {
        self.alarm_modal_draft.program_path = path.to_string();
        if self.active_dialog == PowerCfgActiveDialog::AlarmAction {
            self.dialog_tree.set_dlg_item_text(IDC_AA_PROG_EDIT, path);
        }
    }

    /// Deletes the currently selected power scheme if it is a user-created scheme.
    pub fn delete_selected_scheme(&mut self) -> bool {
        let idx = self.pending.active_scheme_index;
        if idx >= self.schemes.len() || self.schemes[idx].is_builtin {
            self.last_status_message = "Unable to delete power scheme".to_string();
            return false;
        }
        let removed_name = self.schemes.remove(idx).name;
        if self.pending.active_scheme_index >= self.schemes.len() {
            self.pending.active_scheme_index = self.schemes.len().saturating_sub(1);
        }
        self.dirty = true;
        self.last_status_message = format!("Deleted power scheme: {}", removed_name);
        self.sync_dialog_controls();
        true
    }

    /// Commits pending power settings and records `powrprof.dll` API events.
    pub fn apply_changes(&mut self) {
        self.last_power_events.clear();
        if self.schemes != self.committed_schemes {
            self.last_power_events.push(PowerProfileEvent::WritePwrScheme);
        }
        if self.pending.active_scheme_index != self.committed.active_scheme_index
            || self.schemes != self.committed_schemes
        {
            self.last_power_events
                .push(PowerProfileEvent::SetActivePwrScheme);
        }
        if self.pending.show_systray_icon != self.committed.show_systray_icon
            || self.pending.prompt_password_on_resume != self.committed.prompt_password_on_resume
            || self.pending.dim_display_on_battery != self.committed.dim_display_on_battery
            || self.pending.lid_close_action != self.committed.lid_close_action
            || self.pending.power_button_action != self.committed.power_button_action
            || self.pending.sleep_button_action != self.committed.sleep_button_action
            || self.pending.low_alarm != self.committed.low_alarm
            || self.pending.critical_alarm != self.committed.critical_alarm
        {
            self.last_power_events
                .push(PowerProfileEvent::WriteGlobalPwrPolicy);
        }
        if self.pending.hibernate_enabled != self.committed.hibernate_enabled {
            self.last_power_events
                .push(PowerProfileEvent::SetHibernateFile);
        }
        if self.ups.configured {
            self.last_power_events
                .push(PowerProfileEvent::UpdateUpsConfig);
        }
        self.committed = self.pending.clone();
        self.committed_schemes = self.schemes.clone();
        self.dirty = false;
        self.sync_dialog_controls();
    }

    /// Reverts uncommitted changes back to the last committed snapshot.
    pub fn cancel_changes(&mut self) {
        self.pending = self.committed.clone();
        self.schemes = self.committed_schemes.clone();
        self.dirty = false;
        self.closed = true;
        self.accepted = false;
        self.sync_dialog_controls();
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

    fn set_control_visible(&mut self, control_id: u32, visible: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.visible = visible;
        }
    }

    /// Synchronizes live `RecompHwnd` child controls with current domain state.
    pub fn sync_dialog_controls(&mut self) {
        match self.active_dialog {
            PowerCfgActiveDialog::PropertySheet => {
                self.set_control_enabled(IDC_APPLY, self.dirty);
            }
            PowerCfgActiveDialog::PowerSchemesAcDc | PowerCfgActiveDialog::PowerSchemesAc => {
                let scheme = self.current_scheme().clone();
                self.dialog_tree
                    .set_dlg_item_text(IDC_ENERGYLIST, scheme.name.clone());
                self.dialog_tree.set_dlg_item_text(
                    IDC_GRPDETAIL,
                    format!("Settings for {} power scheme", scheme.name),
                );
                self.set_control_enabled(IDC_SAVEAS_BTN, true);
                self.set_control_enabled(IDC_DELETE_BTN, !scheme.is_builtin);
                self.dialog_tree.set_dlg_item_text(
                    IDC_MONITORACLIST,
                    timeout_label(scheme.monitor_ac_idx),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDC_DISKACLIST, timeout_label(scheme.disk_ac_idx));
                self.dialog_tree
                    .set_dlg_item_text(IDC_STANDBYACLIST, timeout_label(scheme.standby_ac_idx));
                self.dialog_tree.set_dlg_item_text(
                    IDC_HYBERNACLIST,
                    timeout_label(scheme.hibernate_ac_idx),
                );
                self.set_control_enabled(IDC_HYBERNACLIST, self.pending.hibernate_enabled);
                if self.active_dialog == PowerCfgActiveDialog::PowerSchemesAcDc {
                    self.dialog_tree.set_dlg_item_text(
                        IDC_MONITORDCLIST,
                        timeout_label(scheme.monitor_dc_idx),
                    );
                    self.dialog_tree
                        .set_dlg_item_text(IDC_DISKDCLIST, timeout_label(scheme.disk_dc_idx));
                    self.dialog_tree.set_dlg_item_text(
                        IDC_STANDBYDCLIST,
                        timeout_label(scheme.standby_dc_idx),
                    );
                    self.dialog_tree.set_dlg_item_text(
                        IDC_HYBERNDCLIST,
                        timeout_label(scheme.hibernate_dc_idx),
                    );
                    self.set_control_enabled(IDC_HYBERNDCLIST, self.pending.hibernate_enabled);
                }
            }
            PowerCfgActiveDialog::Alarms => {
                let low = self.pending.low_alarm.clone();
                let crit = self.pending.critical_alarm.clone();
                self.set_control_checked(IDC_ALARM1, low.enabled);
                self.set_control_enabled(IDC_SLIDER1, low.enabled);
                self.set_control_enabled(IDC_ALARMACTION_BTN1, low.enabled);
                self.dialog_tree
                    .set_dlg_item_text(IDC_ALARMVALUE1, format!("{}%", low.level_percent));
                self.dialog_tree
                    .set_dlg_item_text(IDC_ALARMMSG1, low.notification_summary());
                self.dialog_tree
                    .set_dlg_item_text(IDC_ALARMAKTION1, low.action_summary());
                self.dialog_tree
                    .set_dlg_item_text(IDC_ALARMPROG1, low.program_summary());

                self.set_control_checked(IDC_ALARM2, crit.enabled);
                self.set_control_enabled(IDC_SLIDER2, crit.enabled);
                self.set_control_enabled(IDC_ALARMACTION_BTN2, crit.enabled);
                self.dialog_tree
                    .set_dlg_item_text(IDC_ALARMVALUE2, format!("{}%", crit.level_percent));
                self.dialog_tree
                    .set_dlg_item_text(IDC_ALARMMSG2, crit.notification_summary());
                self.dialog_tree
                    .set_dlg_item_text(IDC_ALARMAKTION2, crit.action_summary());
                self.dialog_tree
                    .set_dlg_item_text(IDC_ALARMPROG2, crit.program_summary());
            }
            PowerCfgActiveDialog::PowerMeter => {
                let src = self.power_meter.power_source_label();
                let total = format!("{}%", self.power_meter.total_battery_percent());
                let show_details = self.power_meter.show_each_battery;
                let bat1 = self.power_meter.batteries[0].status_text();
                let bat2 = self.power_meter.batteries[1].status_text();
                self.dialog_tree.set_dlg_item_text(IDC_PM_SOURCE_VAL, src);
                self.dialog_tree.set_dlg_item_text(IDC_PM_TOTAL_VAL, total);
                self.set_control_checked(IDC_PM_SHOW_DETAILS, show_details);
                self.set_control_visible(IDC_PM_BAT1_LABEL, show_details);
                self.set_control_visible(IDC_PM_BAT1_VAL, show_details);
                self.set_control_visible(IDC_PM_BAT2_LABEL, show_details);
                self.set_control_visible(IDC_PM_BAT2_VAL, show_details);
                self.dialog_tree.set_dlg_item_text(IDC_PM_BAT1_VAL, bat1);
                self.dialog_tree.set_dlg_item_text(IDC_PM_BAT2_VAL, bat2);
            }
            PowerCfgActiveDialog::Advanced => {
                self.set_control_checked(IDC_SYSTRAYBATTERYMETER, self.pending.show_systray_icon);
                self.set_control_checked(
                    IDC_PASSWORDLOGON,
                    self.pending.prompt_password_on_resume,
                );
                self.set_control_checked(
                    IDC_VIDEODIMDISPLAY,
                    self.pending.dim_display_on_battery,
                );
                self.set_control_enabled(IDC_VIDEODIMDISPLAY, self.has_battery);
                self.set_control_enabled(IDC_LIDCLOSE, self.has_battery);
                self.dialog_tree
                    .set_dlg_item_text(IDC_LIDCLOSE, self.pending.lid_close_action.label());
                self.dialog_tree
                    .set_dlg_item_text(IDC_POWERBUTTON, self.pending.power_button_action.label());
                self.dialog_tree
                    .set_dlg_item_text(IDC_SLEEPBUTTON, self.pending.sleep_button_action.label());
            }
            PowerCfgActiveDialog::Hibernate => {
                let enough = self.pending.has_enough_disk_for_hibernate();
                self.set_control_enabled(IDC_HIBERNATEFILE, enough);
                self.set_control_checked(
                    IDC_HIBERNATEFILE,
                    self.pending.hibernate_enabled && enough,
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_FREESPACE,
                    format!("{} MB", self.pending.free_disk_space_mb),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SPACEFORHIBERNATEFILE,
                    format!("{} MB", self.pending.required_hibernate_mb),
                );
                self.set_control_visible(IDC_TOLESSFREESPACE, !enough);
            }
            PowerCfgActiveDialog::Ups => {
                let src = self.ups.source_text();
                let runtime = self.ups.runtime_text();
                let cap = format!("{}%", self.ups.capacity_percent);
                let cond = self.ups.condition_text();
                let mfg = self.ups.manufacturer.clone();
                let model = self.ups.model.clone();
                let msg = self.ups.service_status_text();
                let configured = self.ups.configured;
                self.dialog_tree.set_dlg_item_text(IDC_UPS_SOURCE_VAL, src);
                self.dialog_tree
                    .set_dlg_item_text(IDC_UPS_RUNTIME_VAL, runtime);
                self.dialog_tree.set_dlg_item_text(IDC_UPS_CAPACITY_VAL, cap);
                self.dialog_tree
                    .set_dlg_item_text(IDC_UPS_CONDITION_VAL, cond);
                self.dialog_tree
                    .set_dlg_item_text(IDC_UPS_MANUFACTURER_VAL, mfg);
                self.dialog_tree.set_dlg_item_text(IDC_UPS_MODEL_VAL, model);
                self.set_control_enabled(IDC_UPS_CONFIGURE_BTN, configured);
                self.dialog_tree.set_dlg_item_text(IDC_UPS_STATUS_MSG, msg);
            }
            PowerCfgActiveDialog::SaveScheme => {
                let buf = self.save_scheme_buffer.clone();
                self.dialog_tree.set_dlg_item_text(IDC_SCHEMENAME, buf);
            }
            PowerCfgActiveDialog::AlarmAction => {
                let d = self.alarm_modal_draft.clone();
                self.dialog_tree.title = match self.editing_alarm {
                    AlarmTarget::LowBattery => "Low Battery Alarm Actions".to_string(),
                    AlarmTarget::CriticalBattery => "Critical Battery Alarm Actions".to_string(),
                };
                self.set_control_checked(IDC_AA_SOUND, d.sound_alarm);
                self.set_control_checked(IDC_AA_TEXT, d.display_message);
                self.set_control_checked(IDC_AA_ENABLE_ACTION, d.enable_action);
                self.set_control_enabled(IDC_AA_ACTION_COMBO, d.enable_action);
                self.set_control_enabled(IDC_AA_FORCE_ACTION, d.enable_action);
                self.dialog_tree
                    .set_dlg_item_text(IDC_AA_ACTION_COMBO, d.action.alarm_label());
                self.set_control_checked(IDC_AA_FORCE_ACTION, d.force_action);
                self.set_control_checked(IDC_AA_RUN_PROG, d.run_program);
                self.set_control_enabled(IDC_AA_PROG_EDIT, d.run_program);
                self.dialog_tree
                    .set_dlg_item_text(IDC_AA_PROG_EDIT, d.program_path);
            }
        }
    }

    /// Dispatches a Win32 message (`WM_INITDIALOG`, `WM_COMMAND`, `WM_NOTIFY`,
    /// `WM_HSCROLL`, `WM_SIZE`, `WM_CLOSE`).
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            WM_COMMAND => {
                let ctrl_id = (wparam & 0xFFFF) as u32;
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                self.wm_command(ctrl_id, notify_code, lparam)
            }
            WM_NOTIFY => {
                let ctrl_id = wparam as u32;
                let code = (lparam & 0xFFFF) as i16 as i32;
                let value = (lparam >> 16) as i32;
                self.wm_notify(ctrl_id, code, value)
            }
            WM_HSCROLL => {
                let scroll_code = (wparam & 0xFFFF) as u16;
                let pos = ((wparam >> 16) & 0xFFFF) as u32;
                let ctrl_id = lparam as u32;
                self.wm_hscroll(ctrl_id, scroll_code, pos)
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.dialog_tree.client_size = PxRect {
                    x: 0,
                    y: 0,
                    w: width.max(1),
                    h: height.max(1),
                };
                WndProcResult::Handled
            }
            WM_LBUTTONDOWN => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondown(x, y)
            }
            WM_CLOSE => {
                self.cancel_changes();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    /// Dispatches a `WM_COMMAND` notification for buttons, comboboxes, menus, and accelerators.
    pub fn wm_command(&mut self, ctrl_id: u32, notify_code: u16, lparam: isize) -> WndProcResult {
        // Modal sub-dialog command dispatch
        if self.active_dialog == PowerCfgActiveDialog::SaveScheme {
            match ctrl_id {
                IDOK => {
                    let trimmed = self.save_scheme_buffer.trim().to_string();
                    if !trimmed.is_empty() {
                        let base = self.current_scheme().clone();
                        let next_id = self
                            .schemes
                            .iter()
                            .map(|s| s.id)
                            .max()
                            .unwrap_or(0)
                            .saturating_add(1);
                        if let Some(existing_idx) = self
                            .schemes
                            .iter()
                            .position(|s| s.name.eq_ignore_ascii_case(&trimmed))
                        {
                            self.schemes[existing_idx].monitor_ac_idx = base.monitor_ac_idx;
                            self.schemes[existing_idx].monitor_dc_idx = base.monitor_dc_idx;
                            self.schemes[existing_idx].disk_ac_idx = base.disk_ac_idx;
                            self.schemes[existing_idx].disk_dc_idx = base.disk_dc_idx;
                            self.schemes[existing_idx].standby_ac_idx = base.standby_ac_idx;
                            self.schemes[existing_idx].standby_dc_idx = base.standby_dc_idx;
                            self.schemes[existing_idx].hibernate_ac_idx = base.hibernate_ac_idx;
                            self.schemes[existing_idx].hibernate_dc_idx = base.hibernate_dc_idx;
                            self.pending.active_scheme_index = existing_idx;
                        } else {
                            let mut new_scheme = base;
                            new_scheme.id = next_id;
                            new_scheme.name = trimmed;
                            new_scheme.is_builtin = false;
                            self.schemes.push(new_scheme);
                            self.pending.active_scheme_index = self.schemes.len() - 1;
                        }
                        self.dirty = true;
                    }
                    self.select_tab(PowerTab::PowerSchemes);
                    return WndProcResult::Handled;
                }
                IDCANCEL => {
                    self.select_tab(PowerTab::PowerSchemes);
                    return WndProcResult::Handled;
                }
                IDC_SCHEMENAME if notify_code == EN_CHANGE => {
                    return WndProcResult::Handled;
                }
                _ => return WndProcResult::Unhandled,
            }
        }

        if self.active_dialog == PowerCfgActiveDialog::AlarmAction {
            match ctrl_id {
                IDC_AA_SOUND => {
                    self.alarm_modal_draft.sound_alarm = !self.alarm_modal_draft.sound_alarm;
                    self.sync_dialog_controls();
                    return WndProcResult::Handled;
                }
                IDC_AA_TEXT => {
                    self.alarm_modal_draft.display_message =
                        !self.alarm_modal_draft.display_message;
                    self.sync_dialog_controls();
                    return WndProcResult::Handled;
                }
                IDC_AA_ENABLE_ACTION => {
                    self.alarm_modal_draft.enable_action = !self.alarm_modal_draft.enable_action;
                    self.sync_dialog_controls();
                    return WndProcResult::Handled;
                }
                IDC_AA_ACTION_COMBO if notify_code == CBN_SELCHANGE => {
                    if let Some(action) = PowerAction::from_index(lparam.max(0) as usize) {
                        self.alarm_modal_draft.action = action;
                        self.sync_dialog_controls();
                        return WndProcResult::Handled;
                    }
                    return WndProcResult::Unhandled;
                }
                IDC_AA_FORCE_ACTION => {
                    self.alarm_modal_draft.force_action = !self.alarm_modal_draft.force_action;
                    self.sync_dialog_controls();
                    return WndProcResult::Handled;
                }
                IDC_AA_RUN_PROG => {
                    self.alarm_modal_draft.run_program = !self.alarm_modal_draft.run_program;
                    self.sync_dialog_controls();
                    return WndProcResult::Handled;
                }
                IDOK => {
                    let draft = self.alarm_modal_draft.clone();
                    match self.editing_alarm {
                        AlarmTarget::LowBattery => self.pending.low_alarm = draft,
                        AlarmTarget::CriticalBattery => self.pending.critical_alarm = draft,
                    }
                    self.dirty = true;
                    self.select_tab(PowerTab::Alarms);
                    return WndProcResult::Handled;
                }
                IDCANCEL => {
                    self.select_tab(PowerTab::Alarms);
                    return WndProcResult::Handled;
                }
                _ => return WndProcResult::Unhandled,
            }
        }

        // Standard PropertySheet / Menu / Accelerator / Tab commands
        match ctrl_id {
            IDOK => {
                self.apply_changes();
                self.closed = true;
                self.accepted = true;
                WndProcResult::Handled
            }
            IDCANCEL | IDM_SYS_CLOSE => {
                self.cancel_changes();
                WndProcResult::Handled
            }
            IDC_APPLY => {
                self.apply_changes();
                WndProcResult::Handled
            }
            IDHELP | IDM_HELP_TOPICS | IDM_HELP_WHATS_THIS => {
                self.help_requests += 1;
                WndProcResult::Handled
            }
            IDM_TAB_NEXT => {
                self.select_tab(self.active_tab.next());
                WndProcResult::Handled
            }
            IDM_TAB_PREV => {
                self.select_tab(self.active_tab.prev());
                WndProcResult::Handled
            }
            IDM_TRAY_ADJUST_PROPS => {
                self.select_tab(PowerTab::PowerSchemes);
                WndProcResult::Handled
            }
            IDM_TRAY_OPEN_METER => {
                self.select_tab(PowerTab::PowerMeter);
                WndProcResult::Handled
            }
            IDM_REFRESH_POWER | IDC_PM_REFRESH => {
                self.refresh_requests += 1;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            id if id >= IDM_TRAY_SCHEME_BASE
                && (id - IDM_TRAY_SCHEME_BASE) < self.schemes.len() as u32 =>
            {
                self.pending.active_scheme_index = (id - IDM_TRAY_SCHEME_BASE) as usize;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }

            // Power Schemes tab
            IDC_ENERGYLIST if notify_code == CBN_SELCHANGE => {
                let idx = lparam.max(0) as usize;
                if idx < self.schemes.len() {
                    self.pending.active_scheme_index = idx;
                    self.dirty = true;
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                } else {
                    WndProcResult::Unhandled
                }
            }
            IDC_SAVEAS_BTN | IDM_SCHEME_SAVEAS => {
                self.save_scheme_buffer = self.current_scheme().name.clone();
                self.open_dialog(PowerCfgActiveDialog::SaveScheme);
                WndProcResult::Handled
            }
            IDC_DELETE_BTN | IDM_SCHEME_DELETE => {
                self.delete_selected_scheme();
                WndProcResult::Handled
            }
            IDC_MONITORACLIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(POWER_TIMEOUT_STRINGS.len() - 1);
                self.current_scheme_mut().monitor_ac_idx = idx;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_MONITORDCLIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(POWER_TIMEOUT_STRINGS.len() - 1);
                self.current_scheme_mut().monitor_dc_idx = idx;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_DISKACLIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(POWER_TIMEOUT_STRINGS.len() - 1);
                self.current_scheme_mut().disk_ac_idx = idx;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_DISKDCLIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(POWER_TIMEOUT_STRINGS.len() - 1);
                self.current_scheme_mut().disk_dc_idx = idx;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_STANDBYACLIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(POWER_TIMEOUT_STRINGS.len() - 1);
                self.current_scheme_mut().standby_ac_idx = idx;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_STANDBYDCLIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(POWER_TIMEOUT_STRINGS.len() - 1);
                self.current_scheme_mut().standby_dc_idx = idx;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_HYBERNACLIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(POWER_TIMEOUT_STRINGS.len() - 1);
                self.current_scheme_mut().hibernate_ac_idx = idx;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_HYBERNDCLIST if notify_code == CBN_SELCHANGE => {
                let idx = (lparam.max(0) as usize).min(POWER_TIMEOUT_STRINGS.len() - 1);
                self.current_scheme_mut().hibernate_dc_idx = idx;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }

            // Alarms tab
            IDC_ALARM1 => {
                self.pending.low_alarm.enabled = !self.pending.low_alarm.enabled;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_ALARM2 => {
                self.pending.critical_alarm.enabled = !self.pending.critical_alarm.enabled;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_ALARMACTION_BTN1 => {
                self.editing_alarm = AlarmTarget::LowBattery;
                self.alarm_modal_draft = self.pending.low_alarm.clone();
                self.open_dialog(PowerCfgActiveDialog::AlarmAction);
                WndProcResult::Handled
            }
            IDC_ALARMACTION_BTN2 => {
                self.editing_alarm = AlarmTarget::CriticalBattery;
                self.alarm_modal_draft = self.pending.critical_alarm.clone();
                self.open_dialog(PowerCfgActiveDialog::AlarmAction);
                WndProcResult::Handled
            }

            // Power Meter tab
            IDC_PM_SHOW_DETAILS => {
                self.power_meter.show_each_battery = !self.power_meter.show_each_battery;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }

            // Advanced tab
            IDC_SYSTRAYBATTERYMETER => {
                self.pending.show_systray_icon = !self.pending.show_systray_icon;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_PASSWORDLOGON => {
                self.pending.prompt_password_on_resume = !self.pending.prompt_password_on_resume;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_VIDEODIMDISPLAY => {
                self.pending.dim_display_on_battery = !self.pending.dim_display_on_battery;
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_LIDCLOSE if notify_code == CBN_SELCHANGE => {
                if let Some(action) = PowerAction::from_index(lparam.max(0) as usize) {
                    self.pending.lid_close_action = action;
                    self.dirty = true;
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                } else {
                    WndProcResult::Unhandled
                }
            }
            IDC_POWERBUTTON if notify_code == CBN_SELCHANGE => {
                if let Some(action) = PowerAction::from_index(lparam.max(0) as usize) {
                    self.pending.power_button_action = action;
                    self.dirty = true;
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                } else {
                    WndProcResult::Unhandled
                }
            }
            IDC_SLEEPBUTTON if notify_code == CBN_SELCHANGE => {
                if let Some(action) = PowerAction::from_index(lparam.max(0) as usize) {
                    self.pending.sleep_button_action = action;
                    self.dirty = true;
                    self.sync_dialog_controls();
                    WndProcResult::Handled
                } else {
                    WndProcResult::Unhandled
                }
            }

            // Hibernate tab
            IDC_HIBERNATEFILE => {
                if self.pending.has_enough_disk_for_hibernate() {
                    self.pending.hibernate_enabled = !self.pending.hibernate_enabled;
                    self.dirty = true;
                    self.sync_dialog_controls();
                }
                WndProcResult::Handled
            }

            // UPS tab
            IDC_UPS_SELECT_BTN => {
                if !self.ups.configured {
                    self.ups.configured = true;
                    self.ups.manufacturer = "American Power Conversion".to_string();
                    self.ups.model = "Smart-UPS 1000".to_string();
                    self.ups.runtime_minutes = 42;
                    self.ups.capacity_percent = 100;
                    self.ups.battery_good = true;
                    self.ups.service_running = true;
                } else {
                    self.ups = UpsState::default();
                }
                self.dirty = true;
                self.sync_dialog_controls();
                WndProcResult::Handled
            }
            IDC_UPS_CONFIGURE_BTN => {
                if self.ups.configured {
                    self.ups.on_utility_power = !self.ups.on_utility_power;
                    self.dirty = true;
                    self.sync_dialog_controls();
                }
                WndProcResult::Handled
            }

            _ => WndProcResult::Unhandled,
        }
    }

    /// Dispatches a `WM_NOTIFY` notification (`TCN_SELCHANGE`, `PSN_APPLY`, `PSN_RESET`).
    pub fn wm_notify(&mut self, ctrl_id: u32, code: i32, value: i32) -> WndProcResult {
        match code {
            TCN_SELCHANGE if ctrl_id == IDC_PROPSHEET_TAB => {
                if let Some(tab) = PowerTab::from_index(value.max(0) as usize) {
                    self.select_tab(tab);
                    WndProcResult::Handled
                } else {
                    WndProcResult::Unhandled
                }
            }
            PSN_APPLY => {
                self.apply_changes();
                WndProcResult::Handled
            }
            PSN_RESET => {
                self.cancel_changes();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    /// Dispatches `WM_HSCROLL` for the Low Battery and Critical Battery alarm trackbars.
    pub fn wm_hscroll(&mut self, ctrl_id: u32, scroll_code: u16, pos: u32) -> WndProcResult {
        let step_apply = |current: u32, min_v: u32, max_v: u32| -> Option<u32> {
            match scroll_code {
                TB_THUMBPOSITION | TB_THUMBTRACK | TB_ENDTRACK => Some(pos.clamp(min_v, max_v)),
                TB_LINEUP => Some(current.saturating_sub(1).max(min_v)),
                TB_LINEDOWN => Some((current + 1).min(max_v)),
                TB_PAGEUP => Some(current.saturating_sub(5).max(min_v)),
                TB_PAGEDOWN => Some((current + 5).min(max_v)),
                _ => None,
            }
        };

        match ctrl_id {
            IDC_SLIDER1 => {
                let min_v = (self.pending.critical_alarm.level_percent + 1).min(100);
                if let Some(next) = step_apply(self.pending.low_alarm.level_percent, min_v, 100) {
                    self.pending.low_alarm.level_percent = next;
                    self.dirty = true;
                    self.sync_dialog_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            IDC_SLIDER2 => {
                let max_v = self.pending.low_alarm.level_percent.saturating_sub(1);
                if let Some(next) = step_apply(self.pending.critical_alarm.level_percent, 0, max_v)
                {
                    self.pending.critical_alarm.level_percent = next;
                    self.dirty = true;
                    self.sync_dialog_controls();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    /// Translates and dispatches a Win32 accelerator entry from `ACCEL_POWERCFG_CPL`.
    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        if let Some(entry) = ACCEL_POWERCFG_CPL
            .iter()
            .find(|a| a.virt == virt && a.key == key)
        {
            self.wm_command(entry.cmd as u32, BN_CLICKED, 0)
        } else {
            WndProcResult::Unhandled
        }
    }

    /// Renders the active `powercfg.cpl` dialog tree to an RGBA32 framebuffer.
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
                "COMBOBOX" => {
                    let box_rect = PxRect {
                        x: r.x,
                        y: r.y,
                        w: r.w,
                        h: 21,
                    };
                    fill_rect(&mut buf, w, h, box_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_border(&mut buf, w, h, box_rect, [0x7F, 0x9D, 0xB9, 0xFF]);
                    let btn_rect = PxRect {
                        x: box_rect.x + box_rect.w - 17,
                        y: box_rect.y + 1,
                        w: 16,
                        h: 19,
                    };
                    fill_rect(&mut buf, w, h, btn_rect, [0xD4, 0xD0, 0xC8, 0xFF]);
                    if !child.text.is_empty() {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            box_rect.x + 4,
                            box_rect.y + 4,
                            &child.text,
                            [0x00, 0x00, 0x00, 0xFF],
                            TextStyle::regular(11.0),
                            box_rect.x + box_rect.w - 20,
                        );
                    }
                }
                "MSCTLS_TRACKBAR32" => {
                    let track = PxRect {
                        x: r.x + 4,
                        y: r.y + r.h / 2 - 2,
                        w: (r.w - 8).max(4),
                        h: 4,
                    };
                    fill_rect(&mut buf, w, h, track, [0x80, 0x80, 0x80, 0xFF]);
                    let pct = if child.control_id == IDC_SLIDER1 {
                        self.pending.low_alarm.level_percent
                    } else {
                        self.pending.critical_alarm.level_percent
                    };
                    let thumb_x = track.x + ((track.w - 10).max(0) * pct as i32) / 100;
                    let thumb = PxRect {
                        x: thumb_x,
                        y: r.y + 2,
                        w: 10,
                        h: (r.h - 4).max(8),
                    };
                    fill_rect(&mut buf, w, h, thumb, [0xD4, 0xD0, 0xC8, 0xFF]);
                    draw_border(&mut buf, w, h, thumb, [0x40, 0x40, 0x40, 0xFF]);
                }
                "SysTabControl32" => {
                    let mut tab_x = r.x + 2;
                    for tab in PowerTab::ALL {
                        let tab_w = (tab.label().len() as i32 * 6 + 14).max(44);
                        let active = tab == self.active_tab;
                        let tr = PxRect {
                            x: tab_x,
                            y: if active { r.y } else { r.y + 2 },
                            w: tab_w,
                            h: if active { 20 } else { 18 },
                        };
                        let bg = if active {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            [0xE0, 0xDC, 0xCF, 0xFF]
                        };
                        fill_rect(&mut buf, w, h, tr, bg);
                        draw_border(&mut buf, w, h, tr, [0x91, 0x9B, 0x9C, 0xFF]);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            tr.x + 5,
                            tr.y + 4,
                            tab.label(),
                            [0x00, 0x00, 0x00, 0xFF],
                            TextStyle::regular(11.0),
                            tr.x + tr.w - 2,
                        );
                        tab_x += tab_w + 2;
                    }
                }
                "BUTTON" if (child.style & 0x0F) == BS_AUTOCHECKBOX => {
                    fill_rect(&mut buf, w, h, r, XP_DIALOG_BG_RGBA);
                    let box_rect = PxRect {
                        x: r.x,
                        y: r.y + 2,
                        w: 12,
                        h: 12,
                    };
                    fill_rect(&mut buf, w, h, box_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_border(&mut buf, w, h, box_rect, [0x1C, 0x51, 0x80, 0xFF]);
                    if child.checked {
                        let inner = PxRect {
                            x: box_rect.x + 3,
                            y: box_rect.y + 3,
                            w: 6,
                            h: 6,
                        };
                        fill_rect(&mut buf, w, h, inner, [0x21, 0xA1, 0x21, 0xFF]);
                    }
                    let clean = child.text.replace('&', "");
                    let fg = if child.enabled {
                        [0x00, 0x00, 0x00, 0xFF]
                    } else {
                        [0x80, 0x80, 0x80, 0xFF]
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 17,
                        r.y + 2,
                        &clean,
                        fg,
                        TextStyle::regular(11.0),
                        r.x + r.w,
                    );
                }
                _ => {}
            }
        }

        // Power Meter battery bar overlay
        if self.active_dialog == PowerCfgActiveDialog::PowerMeter {
            let pct = self.power_meter.total_battery_percent().min(100);
            let outer = PxRect {
                x: 24,
                y: 205,
                w: 220,
                h: 16,
            };
            fill_rect(&mut buf, w, h, outer, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_border(&mut buf, w, h, outer, [0x40, 0x40, 0x40, 0xFF]);
            let fill_w = ((outer.w - 4) * pct as i32) / 100;
            let bar_color = if pct <= 10 {
                [0xCC, 0x22, 0x22, 0xFF]
            } else {
                [0x28, 0xA4, 0x28, 0xFF]
            };
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: outer.x + 2,
                    y: outer.y + 2,
                    w: fill_w,
                    h: outer.h - 4,
                },
                bar_color,
            );
        }

        // Overlay PropertySheet tab strip and OK/Cancel/Apply buttons on top-level tab pages
        if self.is_top_level_page() && self.active_dialog != PowerCfgActiveDialog::PropertySheet {
            let mut tab_x = 8;
            let tab_y = 4;
            for tab in PowerTab::ALL {
                let tab_w = (tab.label().len() as i32 * 6 + 14).max(44);
                let active = tab == self.active_tab;
                let tr = PxRect {
                    x: tab_x,
                    y: if active { tab_y } else { tab_y + 2 },
                    w: tab_w,
                    h: if active { 20 } else { 18 },
                };
                let bg = if active {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    [0xE0, 0xDC, 0xCF, 0xFF]
                };
                fill_rect(&mut buf, w, h, tr, bg);
                draw_border(&mut buf, w, h, tr, [0x91, 0x9B, 0x9C, 0xFF]);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tr.x + 5,
                    tr.y + 4,
                    tab.label(),
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    tr.x + tr.w - 2,
                );
                tab_x += tab_w + 2;
            }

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

    fn is_top_level_page(&self) -> bool {
        !matches!(
            self.active_dialog,
            PowerCfgActiveDialog::SaveScheme | PowerCfgActiveDialog::AlarmAction
        )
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

    /// Handles left mouse clicks on PropertySheet tabs, OK/Cancel/Apply, sliders, comboboxes, and buttons.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> WndProcResult {
        if self.is_top_level_page() {
            let mut tab_x = 8;
            let tab_y = 4;
            for tab in PowerTab::ALL {
                let tab_w = (tab.label().len() as i32 * 6 + 14).max(44);
                let tr = PxRect {
                    x: tab_x,
                    y: tab_y,
                    w: tab_w,
                    h: 20,
                };
                if tr.contains(x, y) {
                    self.select_tab(tab);
                    return WndProcResult::Handled;
                }
                tab_x += tab_w + 2;
            }

            if self.active_dialog != PowerCfgActiveDialog::PropertySheet {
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
                if c.class_name == "BUTTON" && (c.style & 0x0F) == BS_GROUPBOX {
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
                        h: 21,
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
            "MSCTLS_TRACKBAR32" => {
                let usable = (rect.w - 18).max(1);
                let rel = (x - (rect.x + 9)).clamp(0, usable);
                let pct = ((rel * 100 + usable / 2) / usable).clamp(0, 100) as u32;
                self.wm_hscroll(cid, TB_THUMBPOSITION, pct)
            }
            "COMBOBOX" => {
                let next_idx = if cid == IDC_ENERGYLIST {
                    (self.pending.active_scheme_index + 1) % self.schemes.len().max(1)
                } else if matches!(cid, IDC_LIDCLOSE | IDC_POWERBUTTON | IDC_SLEEPBUTTON) {
                    let cur = match cid {
                        IDC_LIDCLOSE => self.pending.lid_close_action as usize,
                        IDC_POWERBUTTON => self.pending.power_button_action as usize,
                        _ => self.pending.sleep_button_action as usize,
                    };
                    (cur + 1) % PowerAction::ALL.len()
                } else {
                    // Timeout dropdowns: cycle to next timeout entry
                    let cur_idx = match cid {
                        IDC_MONITORACLIST => self.current_scheme().monitor_ac_idx,
                        IDC_MONITORDCLIST => self.current_scheme().monitor_dc_idx,
                        IDC_DISKACLIST => self.current_scheme().disk_ac_idx,
                        IDC_DISKDCLIST => self.current_scheme().disk_dc_idx,
                        IDC_STANDBYACLIST => self.current_scheme().standby_ac_idx,
                        IDC_STANDBYDCLIST => self.current_scheme().standby_dc_idx,
                        IDC_HYBERNACLIST => self.current_scheme().hibernate_ac_idx,
                        IDC_HYBERNDCLIST => self.current_scheme().hibernate_dc_idx,
                        _ => 0,
                    };
                    (cur_idx + 1) % POWER_TIMEOUT_STRINGS.len().max(1)
                };
                self.wm_command(cid, CBN_SELCHANGE, next_idx as isize)
            }
            _ => self.wm_command(cid, 0, 0),
        }
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            let off = (row + x) * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn draw_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: 1,
        },
        rgba,
    );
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
        rgba,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y,
            w: 1,
            h: r.h,
        },
        rgba,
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
        rgba,
    );
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn make_wparam(low: u16, high: u16) -> usize {
        (low as usize) | ((high as usize) << 16)
    }

    fn make_lparam(low: i16, high: i16) -> isize {
        ((low as u16 as usize) | ((high as u16 as usize) << 16)) as isize
    }

    fn make_notify_lparam(code: i32, value: i32) -> isize {
        ((code as u16 as usize) | ((value as u16 as usize) << 16)) as isize
    }

    #[test]
    fn pe_resource_counts_and_menu_accel_integrity() {
        assert_eq!(PE_FILE_NAME, "powercfg.cpl");
        assert_eq!(CPL_ENTRY_EXPORT, "CPlApplet");
        assert_eq!(POWERCFG_CPL_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(POWERCFG_CPL_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_POWERCFG_CPL.len(), PE_ACCEL_COUNT);

        // Verify exact extracted PE control counts per dialog
        assert_eq!(DLG_POWER_PROPSHEET.controls.len(), 5);
        assert_eq!(DLG_POWERSCHEMESPAGE_ACDC.controls.len(), 24);
        assert_eq!(DLG_POWERSCHEMESPAGE_AC.controls.len(), 15);
        assert_eq!(DLG_PROPPAGEALARMS.controls.len(), 22);
        assert_eq!(DLG_PROPPAGEPOWERMETER.controls.len(), 13);
        assert_eq!(DLG_PROPPAGEADVANCED.controls.len(), 13);
        assert_eq!(DLG_PROPPAGEHIBERNATE.controls.len(), 10);
        assert_eq!(DLG_PROPPAGEUPS.controls.len(), 18);
        assert_eq!(DLG_SAVEPOWERSCHEME.controls.len(), 4);
        assert_eq!(DLG_ALARM_ACTION.controls.len(), 11);

        // Verify menu trees
        assert_eq!(MENU_POWER_SYSTEM.len(), 2);
        assert_eq!(MENU_POWER_SYSTEM[0].children.len(), 4);
        assert_eq!(MENU_POWER_SYSTEM[1].children.len(), 2);
        assert_eq!(MENU_TRAY_POWER.len(), 9);
    }

    #[test]
    fn dialog_trees_preserve_exact_dlgtemplate_hwnd_order() {
        let mut cpl = PowerCfgCplRecomp::new();
        for spec in POWERCFG_CPL_DIALOGS {
            let tree =
                RecompDialogTree::from_spec(spec, cpl.base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (child, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(child.hwnd, cpl.base_hwnd + 1 + idx as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
            }
        }

        // Verify live AC/DC Power Schemes HWND ordering on initial instance
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::PowerSchemesAcDc);
        assert_eq!(cpl.dialog_tree.children[3].control_id, IDC_ENERGYLIST);
        assert_eq!(cpl.dialog_tree.children[4].control_id, IDC_SAVEAS_BTN);
        assert_eq!(cpl.dialog_tree.children[5].control_id, IDC_DELETE_BTN);
        assert_eq!(cpl.dialog_tree.children[13].control_id, IDC_MONITORACLIST);
        assert_eq!(cpl.dialog_tree.children[23].control_id, IDC_HYBERNDCLIST);

        // Verify AC-only desktop layout variant
        cpl.has_battery = false;
        cpl.select_tab(PowerTab::PowerSchemes);
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::PowerSchemesAc);
        assert_eq!(cpl.dialog_tree.children.len(), 15);
    }

    #[test]
    fn power_schemes_select_modify_save_as_and_delete() {
        let mut cpl = PowerCfgCplRecomp::new();
        assert_eq!(cpl.current_scheme().name, "Portable/Laptop");

        // Switch scheme to "Always On" (index 3) via WM_COMMAND CBN_SELCHANGE
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_ENERGYLIST as u16, CBN_SELCHANGE),
                3,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.current_scheme().name, "Always On");
        assert!(cpl.dirty);

        // Modify AC monitor timeout to "After 30 mins" (index 8) and DC standby to "After 15 mins" (index 5)
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_MONITORACLIST as u16, CBN_SELCHANGE),
                8,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_STANDBYDCLIST as u16, CBN_SELCHANGE),
                5,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_MONITORACLIST),
            Some("After 30 mins")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_STANDBYDCLIST),
            Some("After 15 mins")
        );
        assert_eq!(timeout_seconds(8), 1800);

        // Built-in schemes cannot be deleted
        let initial_count = cpl.schemes.len();
        assert!(!cpl.delete_selected_scheme());
        assert_eq!(cpl.schemes.len(), initial_count);

        // Save As a custom scheme via modal dialog
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_SAVEAS_BTN as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::SaveScheme);
        cpl.set_save_scheme_name("Workstation Quiet");
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::PowerSchemesAcDc);
        assert_eq!(cpl.schemes.len(), initial_count + 1);
        assert_eq!(cpl.current_scheme().name, "Workstation Quiet");
        assert!(!cpl.current_scheme().is_builtin);

        // Commit via PSN_APPLY and verify powrprof events
        assert_eq!(cpl.wm_notify(0, PSN_APPLY, 0), WndProcResult::Handled);
        assert!(!cpl.dirty);
        assert!(cpl
            .last_power_events
            .contains(&PowerProfileEvent::WritePwrScheme));
        assert!(cpl
            .last_power_events
            .contains(&PowerProfileEvent::SetActivePwrScheme));

        // Delete the user scheme via WM_COMMAND
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_DELETE_BTN as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.schemes.len(), initial_count);
    }

    #[test]
    fn alarms_tab_trackbars_clamping_and_alarm_action_modal() {
        let mut cpl = PowerCfgCplRecomp::new();
        assert_eq!(
            cpl.wnd_proc(
                WM_NOTIFY,
                IDC_PROPSHEET_TAB as usize,
                make_notify_lparam(TCN_SELCHANGE, PowerTab::Alarms.index() as i32),
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::Alarms);

        // Drag Low Battery trackbar to 25%
        assert_eq!(
            cpl.wnd_proc(
                WM_HSCROLL,
                make_wparam(TB_THUMBPOSITION, 25),
                IDC_SLIDER1 as isize,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.low_alarm.level_percent, 25);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_ALARMVALUE1),
            Some("25%")
        );

        // Drag Critical Battery trackbar past Low Battery (clamps to low - 1 = 24%)
        assert_eq!(
            cpl.wnd_proc(
                WM_HSCROLL,
                make_wparam(TB_THUMBPOSITION, 40),
                IDC_SLIDER2 as isize,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.critical_alarm.level_percent, 24);

        // Open Low Battery Alarm Actions modal, enable sound + Stand by + run program
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_ALARMACTION_BTN1 as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::AlarmAction);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_AA_SOUND as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_AA_ENABLE_ACTION as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_AA_ACTION_COMBO as u16, CBN_SELCHANGE),
                PowerAction::StandBy as isize,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_AA_RUN_PROG as usize, 0),
            WndProcResult::Handled
        );
        cpl.set_alarm_program_path("C:\\Tools\\notify.exe");
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::Alarms);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_ALARMMSG1),
            Some("Sound, Text")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_ALARMAKTION1),
            Some("Stand by")
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_ALARMPROG1),
            Some("C:\\Tools\\notify.exe")
        );
    }

    #[test]
    fn advanced_hibernate_power_meter_and_ups_tabs_dispatch() {
        let mut cpl = PowerCfgCplRecomp::new();

        // Power Meter tab
        cpl.select_tab(PowerTab::PowerMeter);
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::PowerMeter);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_PM_SOURCE_VAL),
            Some("AC power")
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_PM_SHOW_DETAILS as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.power_meter.show_each_battery);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_PM_REFRESH as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.refresh_requests, 1);

        // Advanced tab
        cpl.select_tab(PowerTab::Advanced);
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::Advanced);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_PASSWORDLOGON as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.prompt_password_on_resume);
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_LIDCLOSE as u16, CBN_SELCHANGE),
                PowerAction::Hibernate as isize,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.lid_close_action, PowerAction::Hibernate);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_LIDCLOSE),
            Some("Hibernate")
        );

        // Hibernate tab
        cpl.select_tab(PowerTab::Hibernate);
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::Hibernate);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_HIBERNATEFILE as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.hibernate_enabled);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_SPACEFORHIBERNATEFILE),
            Some("512 MB")
        );

        // UPS tab: Select and Configure
        cpl.select_tab(PowerTab::Ups);
        assert_eq!(cpl.active_dialog, PowerCfgActiveDialog::Ups);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_UPS_SELECT_BTN as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.ups.configured);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_UPS_MANUFACTURER_VAL),
            Some("American Power Conversion")
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_UPS_CONFIGURE_BTN as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.ups.on_utility_power);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_UPS_SOURCE_VAL),
            Some("UPS battery")
        );

        // Apply all changes
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_APPLY as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl
            .last_power_events
            .contains(&PowerProfileEvent::WriteGlobalPwrPolicy));
        assert!(cpl
            .last_power_events
            .contains(&PowerProfileEvent::SetHibernateFile));
        assert!(cpl
            .last_power_events
            .contains(&PowerProfileEvent::UpdateUpsConfig));
    }

    #[test]
    fn accelerators_cancel_wm_size_and_render_rgba32() {
        let mut cpl = PowerCfgCplRecomp::new();

        // Ctrl+Tab advances PowerSchemes -> Alarms
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, PowerTab::Alarms);

        // Ctrl+Shift+Tab returns Alarms -> PowerSchemes
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL | FSHIFT, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, PowerTab::PowerSchemes);

        // F1 triggers help, F5 refreshes power meter
        assert_eq!(cpl.dispatch_accel(FVIRTKEY, VK_F1), WndProcResult::Handled);
        assert_eq!(cpl.help_requests, 1);
        assert_eq!(cpl.dispatch_accel(FVIRTKEY, VK_F5), WndProcResult::Handled);
        assert_eq!(cpl.refresh_requests, 1);

        // Tray menu switches scheme directly
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, (IDM_TRAY_SCHEME_BASE + 5) as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.current_scheme().name, "Max Battery");

        // Cancel reverts uncommitted scheme switch
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDCANCEL as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.closed);
        assert!(!cpl.accepted);
        assert_eq!(cpl.current_scheme().name, "Portable/Laptop");

        // WM_SIZE and render_rgba32 produce valid non-blank frames across dialogs
        cpl.select_tab(PowerTab::PowerMeter);
        assert_eq!(
            cpl.wnd_proc(WM_SIZE, 0, make_lparam(420, 400)),
            WndProcResult::Handled
        );
        assert_eq!(cpl.dialog_tree.client_size.w, 420);
        assert_eq!(cpl.dialog_tree.client_size.h, 400);

        let meter_frame = cpl.render_rgba32(420, 400);
        assert_eq!(meter_frame.len(), 420 * 400 * 4);
        assert!(meter_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        cpl.open_dialog(PowerCfgActiveDialog::PropertySheet);
        let sheet_frame = cpl.render_rgba32(420, 440);
        assert_eq!(sheet_frame.len(), 420 * 440 * 4);
        assert!(sheet_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));
    }

    #[test]
    fn mouse_clicks_switch_tabs_toggle_hibernate_slider_and_apply() {
        let mut cpl = PowerCfgCplRecomp::new();
        cpl.wnd_proc(WM_SIZE, 0, make_lparam(440, 420));
        let frame_schemes = cpl.render_rgba32(440, 420);

        // Click scheme combobox to cycle power scheme
        let combo_rect = cpl
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_ENERGYLIST)
            .unwrap()
            .rect;
        let orig_scheme = cpl.pending.active_scheme_index;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((combo_rect.x + 12) as i16, (combo_rect.y + 8) as i16),
            ),
            WndProcResult::Handled
        );
        assert_ne!(cpl.pending.active_scheme_index, orig_scheme);
        assert!(cpl.dirty);

        // Click Alarms tab (index 1)
        let tab1_x = 8 + (PowerTab::PowerSchemes.label().len() as i32 * 6 + 14).max(44) + 10;
        assert_eq!(
            cpl.wnd_proc(WM_LBUTTONDOWN, 1, make_lparam(tab1_x as i16, 10)),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, PowerTab::Alarms);
        let frame_alarms = cpl.render_rgba32(440, 420);
        assert_ne!(frame_schemes, frame_alarms);

        // Click low battery alarm slider near middle
        let slider_rect = cpl
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SLIDER1)
            .unwrap()
            .rect;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam(
                    (slider_rect.x + slider_rect.w / 2) as i16,
                    (slider_rect.y + 6) as i16,
                ),
            ),
            WndProcResult::Handled
        );
        assert!(cpl.pending.low_alarm.level_percent >= 40);

        // Click Apply button
        let (_, _, apply_r) = cpl.sheet_button_rects(440, 420);
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((apply_r.x + 10) as i16, (apply_r.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert!(!cpl.dirty);
        assert_eq!(
            cpl.committed.active_scheme_index,
            cpl.pending.active_scheme_index
        );
    }
}
