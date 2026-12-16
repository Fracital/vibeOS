//! Reassembled Windows `services.msc` (Services MMC Snap-In, `filemgmt.dll`).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_SERVICES_CONSOLE`,
//! `DLG_PROPPAGE_SERVICE_GENERAL`, `DLG_PROPPAGE_SERVICE_LOGON`,
//! `DLG_PROPPAGE_SERVICE_RECOVERY`, `DLG_PROPPAGE_SERVICE_DEPENDENCY`,
//! `DLG_SERVICE_CONTROL_PROGRESS`, `DLG_SERVICE_STOP_DEPENDENCIES`),
//! `RecompControlSpec` arrays with exact DLU geometry, `RT_MENU` hierarchies
//! (`MENU_SERVICES_MAIN`, `MENU_SERVICE_CONTEXT`), and `RT_ACCELERATOR` entries
//! (`ACCEL_SERVICES`) matching Windows XP SP3 `services.msc` / `filemgmt.dll`.
//!
//! `ServicesMscRecomp` drives live `crate::recomp::RecompDialogTree::from_spec`
//! trees in exact `DLGTEMPLATE` HWND order, implements Win32 `WM_COMMAND`,
//! `WM_NOTIFY`, `WM_SIZE`, `WM_TIMER`, `WM_INITDIALOG`, and `WM_CLOSE` dispatch,
//! manages the Windows Service Control Manager (Start, Stop, Pause, Resume,
//! Restart, Startup Type Automatic/Manual/Disabled, Log On, Recovery, and
//! transitive Dependencies), and renders RGBA32 frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (NT 5.1 services.msc / filemgmt.dll)
// ============================================================================

pub const PE_FILE_NAME: &str = "services.msc";
pub const PE_SNAPIN_DLL: &str = "filemgmt.dll";
pub const PE_SNAPIN_CLSID: &str = "{58221C66-EA27-11CF-ADCF-00AA00A80033}";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_DIALOG_COUNT: usize = 7;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 8;

// Dialog resource IDs (filemgmt.dll / services snap-in)
pub const IDD_SERVICES_CONSOLE: u32 = 1000;
pub const IDD_PROPPAGE_SERVICE_GENERAL: u32 = 104;
pub const IDD_PROPPAGE_SERVICE_LOGON: u32 = 105;
pub const IDD_PROPPAGE_SERVICE_RECOVERY: u32 = 107;
pub const IDD_PROPPAGE_SERVICE_DEPENDENCY: u32 = 108;
pub const IDD_SERVICE_CONTROL_PROGRESS: u32 = 110;
pub const IDD_SERVICE_STOP_DEPENDENCIES: u32 = 111;

// Menu resource IDs
pub const IDR_SERVICES_MAIN_MENU: u32 = 2000;
pub const IDR_SERVICE_CONTEXT_MENU: u32 = 2001;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;
pub const IDAPPLY: u32 = 12321;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main Services MMC console controls (IDD_SERVICES_CONSOLE)
pub const IDC_SVC_BTN_START: u32 = 1001;
pub const IDC_SVC_BTN_STOP: u32 = 1002;
pub const IDC_SVC_BTN_PAUSE: u32 = 1003;
pub const IDC_SVC_BTN_RESUME: u32 = 1004;
pub const IDC_SVC_BTN_RESTART: u32 = 1005;
pub const IDC_SVC_BTN_PROPERTIES: u32 = 1006;
pub const IDC_SVC_BTN_REFRESH: u32 = 1007;
pub const IDC_SVC_DESC_TITLE: u32 = 1008;
pub const IDC_SVC_DESC_LINKS: u32 = 1009;
pub const IDC_SVC_DESC_BODY: u32 = 1010;
pub const IDC_SVC_LISTVIEW: u32 = 1011;
pub const IDC_SVC_VIEW_TABS: u32 = 1012;
pub const IDC_SVC_STATUSBAR: u32 = 1013;

// Service Properties: General tab controls (IDD_PROPPAGE_SERVICE_GENERAL)
pub const IDC_EDIT_SERVICE_NAME: u32 = 1101;
pub const IDC_EDIT_DISPLAY_NAME: u32 = 1102;
pub const IDC_EDIT_DESCRIPTION: u32 = 1103;
pub const IDC_EDIT_PATH_TO_EXECUTABLE: u32 = 1104;
pub const IDC_COMBO_STARTUP_TYPE: u32 = 1105;
pub const IDC_STATIC_CURRENT_STATUS: u32 = 1106;
pub const IDC_BUTTON_START: u32 = 1107;
pub const IDC_BUTTON_STOP: u32 = 1108;
pub const IDC_BUTTON_PAUSE: u32 = 1109;
pub const IDC_BUTTON_RESUME: u32 = 1110;
pub const IDC_EDIT_STARTUP_PARAMETERS: u32 = 1111;
pub const IDC_TAB_LOGON: u32 = 1112;
pub const IDC_TAB_RECOVERY: u32 = 1113;
pub const IDC_TAB_DEPENDENCIES: u32 = 1114;

// Service Properties: Log On tab controls (IDD_PROPPAGE_SERVICE_LOGON)
pub const IDC_RADIO_LOGONAS_SYSTEMACCOUNT: u32 = 1201;
pub const IDC_CHECK_SERVICE_INTERACT_WITH_DESKTOP: u32 = 1202;
pub const IDC_RADIO_LOGONAS_THIS_ACCOUNT: u32 = 1203;
pub const IDC_EDIT_ACCOUNTNAME: u32 = 1204;
pub const IDC_BUTTON_CHOOSE_USER: u32 = 1205;
pub const IDC_EDIT_PASSWORD: u32 = 1206;
pub const IDC_EDIT_PASSWORD_CONFIRM: u32 = 1207;
pub const IDC_LIST_HARDWARE_PROFILES: u32 = 1208;
pub const IDC_BUTTON_ENABLE_HWPROFILE: u32 = 1209;
pub const IDC_BUTTON_DISABLE_HWPROFILE: u32 = 1210;
pub const IDC_TAB_GENERAL: u32 = 1211;

// Service Properties: Recovery tab controls (IDD_PROPPAGE_SERVICE_RECOVERY)
pub const IDC_COMBO_FIRST_ATTEMPT: u32 = 1301;
pub const IDC_COMBO_SECOND_ATTEMPT: u32 = 1302;
pub const IDC_COMBO_SUBSEQUENT_ATTEMPTS: u32 = 1303;
pub const IDC_EDIT_SERVICE_RESET_ABEND_COUNT: u32 = 1304;
pub const IDC_EDIT_SERVICE_RESTART_DELAY: u32 = 1305;
pub const IDC_GRP_RUN_PROGRAM: u32 = 1306;
pub const IDC_EDIT_RUNFILE_FILENAME: u32 = 1307;
pub const IDC_BUTTON_BROWSE_PROGRAM: u32 = 1308;
pub const IDC_EDIT_RUNFILE_PARAMETERS: u32 = 1309;
pub const IDC_CHECK_APPEND_ABENDNO: u32 = 1310;

// Service Properties: Dependencies tab controls (IDD_PROPPAGE_SERVICE_DEPENDENCY)
pub const IDC_TREE_DEPENDS_ON: u32 = 1401;
pub const IDC_TREE_DEPENDED_BY: u32 = 1402;
pub const IDC_STATIC_DEPENDENCY_SUMMARY: u32 = 1403;

// Service Control Progress controls (IDD_SERVICE_CONTROL_PROGRESS)
pub const IDC_SVC_CTRL_MSG: u32 = 1501;
pub const IDC_SVC_CTRL_NAME: u32 = 1502;
pub const IDC_SVC_CTRL_PROGRESS: u32 = 1503;

// Stop Other Services (Dependents confirmation) controls (IDD_SERVICE_STOP_DEPENDENCIES)
pub const IDC_STOP_DEP_MSG: u32 = 1601;
pub const IDC_STOP_DEP_LIST: u32 = 1602;

// Menu & Accelerator command IDs
pub const IDM_FILE_OPTIONS: u32 = 41001;
pub const IDM_FILE_EXIT: u32 = 41002;
pub const IDM_SVC_START: u32 = 41010;
pub const IDM_SVC_STOP: u32 = 41011;
pub const IDM_SVC_PAUSE: u32 = 41012;
pub const IDM_SVC_RESUME: u32 = 41013;
pub const IDM_SVC_RESTART: u32 = 41014;
pub const IDM_SVC_PROPERTIES: u32 = 41015;
pub const IDM_ACTION_EXPORT_LIST: u32 = 41016;
pub const IDM_VIEW_LARGE_ICONS: u32 = 41020;
pub const IDM_VIEW_SMALL_ICONS: u32 = 41021;
pub const IDM_VIEW_LIST: u32 = 41022;
pub const IDM_VIEW_DETAIL: u32 = 41023;
pub const IDM_VIEW_EXTENDED: u32 = 41024;
pub const IDM_VIEW_STANDARD: u32 = 41025;
pub const IDM_VIEW_REFRESH: u32 = 41026;
pub const IDM_HELP_TOPICS: u32 = 41030;
pub const IDM_HELP_ABOUT: u32 = 41031;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;

// Win32 Notification codes
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;
pub const TCN_SELCHANGE: i32 = -551;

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
pub const ES_PASSWORD: u32 = 0x0000_0020;
pub const ES_AUTOVSCROLL: u32 = 0x0000_0040;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;
pub const ES_READONLY: u32 = 0x0000_0800;
pub const ES_NUMBER: u32 = 0x0000_2000;

pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

pub const LBS_NOINTEGRALHEIGHT: u32 = 0x0000_0100;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

pub const TVS_HASBUTTONS: u32 = 0x0000_0001;
pub const TVS_HASLINES: u32 = 0x0000_0002;
pub const TVS_LINESATROOT: u32 = 0x0000_0004;

pub const TCS_BOTTOM: u32 = 0x0000_0002;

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
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_END: u16 = 0x23;
pub const VK_HOME: u16 = 0x24;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_F1: u16 = 0x70;
pub const VK_F5: u16 = 0x74;

// Windows XP Luna dialog face background color (#ECE9D8)
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry)
// ============================================================================

pub const CONTROLS_SERVICES_CONSOLE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SVC_BTN_START,
        class_name: "BUTTON",
        text: "&Start",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 6,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_BTN_STOP,
        class_name: "BUTTON",
        text: "S&top",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 59,
        y: 6,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_BTN_PAUSE,
        class_name: "BUTTON",
        text: "&Pause",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 111,
        y: 6,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_BTN_RESUME,
        class_name: "BUTTON",
        text: "Resu&me",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 163,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_BTN_RESTART,
        class_name: "BUTTON",
        text: "&Restart",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 217,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_BTN_PROPERTIES,
        class_name: "BUTTON",
        text: "Pr&operties",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 271,
        y: 6,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_BTN_REFRESH,
        class_name: "BUTTON",
        text: "Re&fresh",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 333,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_DESC_TITLE,
        class_name: "STATIC",
        text: "Remote Procedure Call (RPC)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 26,
        cx: 118,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_DESC_LINKS,
        class_name: "STATIC",
        text: "Start | Stop | Pause | Restart",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 42,
        cx: 118,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_SVC_DESC_BODY,
        class_name: "STATIC",
        text: "Description: Provides the endpoint mapper and other miscellaneous RPC services.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 68,
        cx: 118,
        cy: 154,
    },
    RecompControlSpec {
        id: IDC_SVC_LISTVIEW,
        class_name: "SysListView32",
        text: "Services (Local)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 130,
        y: 26,
        cx: 315,
        cy: 202,
    },
    RecompControlSpec {
        id: IDC_SVC_VIEW_TABS,
        class_name: "SysTabControl32",
        text: "Extended\tStandard",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TCS_BOTTOM,
        ex_style: 0,
        x: 7,
        y: 230,
        cx: 438,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SVC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "16 service(s)",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 246,
        cx: 452,
        cy: 14,
    },
];

pub const DLG_SERVICES_CONSOLE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SERVICES_CONSOLE,
    title: "Services",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 452,
    cy: 260,
    controls: CONTROLS_SERVICES_CONSOLE,
};

pub const CONTROLS_PROPPAGE_SERVICE_GENERAL: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Service name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 10,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_SERVICE_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 70,
        y: 10,
        cx: 175,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Display name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 26,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_DISPLAY_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 24,
        cx: 175,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Description:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 44,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_DESCRIPTION,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | ES_LEFT
            | ES_MULTILINE | ES_AUTOVSCROLL | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 42,
        cx: 175,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Path to executable:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 74,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_PATH_TO_EXECUTABLE,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 7,
        y: 84,
        cx: 238,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Startup type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 102,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_COMBO_STARTUP_TYPE,
        class_name: "COMBOBOX",
        text: "Automatic",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 70,
        y: 100,
        cx: 120,
        cy: 54,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Service status:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 120,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC_CURRENT_STATUS,
        class_name: "STATIC",
        text: "Started",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 120,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_BUTTON_START,
        class_name: "BUTTON",
        text: "&Start",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 134,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BUTTON_STOP,
        class_name: "BUTTON",
        text: "S&top",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 68,
        y: 134,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BUTTON_PAUSE,
        class_name: "BUTTON",
        text: "&Pause",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 129,
        y: 134,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BUTTON_RESUME,
        class_name: "BUTTON",
        text: "Resu&me",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 189,
        y: 134,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Start &parameters:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 156,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_STARTUP_PARAMETERS,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 154,
        cx: 175,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TAB_LOGON,
        class_name: "BUTTON",
        text: "Log &On >",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 176,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TAB_RECOVERY,
        class_name: "BUTTON",
        text: "Reco&very >",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 74,
        y: 176,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TAB_DEPENDENCIES,
        class_name: "BUTTON",
        text: "&Dependencies >",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 145,
        y: 176,
        cx: 76,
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
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 197,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PROPPAGE_SERVICE_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGE_SERVICE_GENERAL,
    title: "Service Properties - General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: CONTROLS_PROPPAGE_SERVICE_GENERAL,
};

pub const CONTROLS_PROPPAGE_SERVICE_LOGON: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Log on as:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_RADIO_LOGONAS_SYSTEMACCOUNT,
        class_name: "BUTTON",
        text: "&Local System account",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 20,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CHECK_SERVICE_INTERACT_WITH_DESKTOP,
        class_name: "BUTTON",
        text: "Allo&w service to interact with desktop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 26,
        y: 34,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RADIO_LOGONAS_THIS_ACCOUNT,
        class_name: "BUTTON",
        text: "&This account:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 50,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EDIT_ACCOUNTNAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 84,
        y: 48,
        cx: 105,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BUTTON_CHOOSE_USER,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 48,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Password:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 68,
        cx: 56,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_PASSWORD,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_PASSWORD | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 84,
        y: 66,
        cx: 105,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Confirm password:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 86,
        cx: 58,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_PASSWORD_CONFIRM,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_PASSWORD | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 84,
        y: 84,
        cx: 105,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Hardware profiles:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 106,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_LIST_HARDWARE_PROFILES,
        class_name: "SysListView32",
        text: "Profile 1 (Current) - Enabled",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | LVS_REPORT | LVS_SINGLESEL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 118,
        cx: 238,
        cy: 50,
    },
    RecompControlSpec {
        id: IDC_BUTTON_ENABLE_HWPROFILE,
        class_name: "BUTTON",
        text: "&Enable",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 139,
        y: 173,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BUTTON_DISABLE_HWPROFILE,
        class_name: "BUTTON",
        text: "&Disable",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 173,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TAB_GENERAL,
        class_name: "BUTTON",
        text: "< &General",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 197,
        cx: 58,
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
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 197,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PROPPAGE_SERVICE_LOGON: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGE_SERVICE_LOGON,
    title: "Service Properties - Log On",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: CONTROLS_PROPPAGE_SERVICE_LOGON,
};

pub const CONTROLS_PROPPAGE_SERVICE_RECOVERY: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select the computer's response if this service fails.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&First failure:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 23,
        cx: 74,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_COMBO_FIRST_ATTEMPT,
        class_name: "COMBOBOX",
        text: "Restart the Service",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 84,
        y: 21,
        cx: 161,
        cy: 54,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Second failure:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 41,
        cx: 74,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_COMBO_SECOND_ATTEMPT,
        class_name: "COMBOBOX",
        text: "Restart the Service",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 84,
        y: 39,
        cx: 161,
        cy: 54,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "S&ubsequent failures:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 59,
        cx: 74,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_COMBO_SUBSEQUENT_ATTEMPTS,
        class_name: "COMBOBOX",
        text: "Take No Action",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 84,
        y: 57,
        cx: 161,
        cy: 54,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Reset fail &count after:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 79,
        cx: 74,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_SERVICE_RESET_ABEND_COUNT,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 84,
        y: 77,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "days",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 124,
        y: 79,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Restart ser&vice after:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 97,
        cx: 74,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_SERVICE_RESTART_DELAY,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 84,
        y: 95,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "minutes",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 124,
        y: 97,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_GRP_RUN_PROGRAM,
        class_name: "BUTTON",
        text: "Run program",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 115,
        cx: 238,
        cy: 74,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Program:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 129,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_RUNFILE_FILENAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 58,
        y: 127,
        cx: 126,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BUTTON_BROWSE_PROGRAM,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 188,
        y: 127,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Command line param&eters:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 149,
        cx: 90,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_EDIT_RUNFILE_PARAMETERS,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 108,
        y: 147,
        cx: 130,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CHECK_APPEND_ABENDNO,
        class_name: "BUTTON",
        text: "Append fail count to &end of command line (/fail=%1%)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 169,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TAB_GENERAL,
        class_name: "BUTTON",
        text: "< &General",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 197,
        cx: 58,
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
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED | BS_PUSHBUTTON,
        ex_style: 0,
        x: 195,
        y: 197,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PROPPAGE_SERVICE_RECOVERY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGE_SERVICE_RECOVERY,
    title: "Service Properties - Recovery",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: CONTROLS_PROPPAGE_SERVICE_RECOVERY,
};

pub const CONTROLS_PROPPAGE_SERVICE_DEPENDENCY: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Some services depend on other services, system drivers, and load order groups.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&This service depends on the following system components:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 28,
        cx: 238,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TREE_DEPENDS_ON,
        class_name: "SysTreeView32",
        text: "<No Dependencies>",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | TVS_HASBUTTONS | TVS_HASLINES
            | TVS_LINESATROOT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 40,
        cx: 238,
        cy: 62,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "The &following system components depend on this service:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 108,
        cx: 238,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TREE_DEPENDED_BY,
        class_name: "SysTreeView32",
        text: "<No Dependencies>",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | TVS_HASBUTTONS | TVS_HASLINES
            | TVS_LINESATROOT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 120,
        cx: 238,
        cy: 62,
    },
    RecompControlSpec {
        id: IDC_STATIC_DEPENDENCY_SUMMARY,
        class_name: "STATIC",
        text: "0 upstream, 0 downstream",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 185,
        cx: 238,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TAB_GENERAL,
        class_name: "BUTTON",
        text: "< &General",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 197,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 141,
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
        x: 195,
        y: 197,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PROPPAGE_SERVICE_DEPENDENCY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPPAGE_SERVICE_DEPENDENCY,
    title: "Service Properties - Dependencies",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 218,
    controls: CONTROLS_PROPPAGE_SERVICE_DEPENDENCY,
};

pub const CONTROLS_SERVICE_CONTROL_PROGRESS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SVC_CTRL_MSG,
        class_name: "STATIC",
        text: "Windows is attempting to control the following service on Local Computer...",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 216,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SVC_CTRL_NAME,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 26,
        cx: 216,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SVC_CTRL_PROGRESS,
        class_name: "msctls_progress32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER,
        ex_style: 0,
        x: 7,
        y: 40,
        cx: 216,
        cy: 12,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "&Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 173,
        y: 55,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_SERVICE_CONTROL_PROGRESS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SERVICE_CONTROL_PROGRESS,
    title: "Service Control",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 230,
    cy: 75,
    controls: CONTROLS_SERVICE_CONTROL_PROGRESS,
};

pub const CONTROLS_SERVICE_STOP_DEPENDENCIES: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STOP_DEP_MSG,
        class_name: "STATIC",
        text: "When you stop this service, these other services will also stop.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 230,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_STOP_DEP_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | WS_BORDER | LBS_NOINTEGRALHEIGHT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 28,
        cx: 230,
        cy: 94,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Do you want to stop these services?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 128,
        cx: 230,
        cy: 10,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 133,
        y: 141,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 187,
        y: 141,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_SERVICE_STOP_DEPENDENCIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SERVICE_STOP_DEPENDENCIES,
    title: "Stop Other Services",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 244,
    cy: 162,
    controls: CONTROLS_SERVICE_STOP_DEPENDENCIES,
};

/// All 7 embedded Win32 `RT_DIALOG` templates for `services.msc`.
pub const SERVICES_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_SERVICES_CONSOLE,
    &DLG_PROPPAGE_SERVICE_GENERAL,
    &DLG_PROPPAGE_SERVICE_LOGON,
    &DLG_PROPPAGE_SERVICE_RECOVERY,
    &DLG_PROPPAGE_SERVICE_DEPENDENCY,
    &DLG_SERVICE_CONTROL_PROGRESS,
    &DLG_SERVICE_STOP_DEPENDENCIES,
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
        id: IDM_SVC_START,
        flags: MF_STRING,
        text: "&Start",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_STOP,
        flags: MF_STRING,
        text: "S&top",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_PAUSE,
        flags: MF_STRING,
        text: "&Pause",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_RESUME,
        flags: MF_STRING,
        text: "Resu&me",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_RESTART,
        flags: MF_STRING,
        text: "&Restart",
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
        id: IDM_SVC_PROPERTIES,
        flags: MF_STRING,
        text: "Pr&operties\tAlt+Enter",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_LARGE_ICONS,
        flags: MF_STRING,
        text: "&Large Icons",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SMALL_ICONS,
        flags: MF_STRING,
        text: "&Small Icons",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_LIST,
        flags: MF_STRING,
        text: "&List",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_DETAIL,
        flags: MF_STRING,
        text: "&Detail",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_EXTENDED,
        flags: MF_STRING,
        text: "&Extended View",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_STANDARD,
        flags: MF_STRING,
        text: "&Standard View",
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

/// Top-level menu bar for the `services.msc` MMC console.
pub const MENU_SERVICES_MAIN: &[RecompMenuItem] = &[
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

/// Context menu shown on right-click of a service row in `SysListView32`.
pub const MENU_SERVICE_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SVC_START,
        flags: MF_STRING,
        text: "&Start",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_STOP,
        flags: MF_STRING,
        text: "S&top",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_PAUSE,
        flags: MF_STRING,
        text: "&Pause",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_RESUME,
        flags: MF_STRING,
        text: "Resu&me",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_RESTART,
        flags: MF_STRING,
        text: "&Restart",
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
        text: "Re&fresh",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SVC_PROPERTIES,
        flags: MF_STRING,
        text: "Pr&operties",
        children: &[],
    },
];

pub const SERVICES_MENUS: &[&[RecompMenuItem]] = &[MENU_SERVICES_MAIN, MENU_SERVICE_CONTEXT];

/// Authentic `RT_ACCELERATOR` table for the Services MMC snap-in.
pub const ACCEL_SERVICES: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_VIEW_REFRESH as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RETURN,
        cmd: IDM_SVC_PROPERTIES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'W' as u16,
        cmd: IDM_FILE_EXIT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'S' as u16,
        cmd: IDM_SVC_START as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'T' as u16,
        cmd: IDM_SVC_STOP as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'P' as u16,
        cmd: IDM_SVC_PAUSE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'R' as u16,
        cmd: IDM_SVC_RESTART as u16,
    },
];

// ============================================================================
// Domain Model: Windows Service Control Manager (SCM) State & Dependencies
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceStatus {
    Stopped,
    StartPending,
    StopPending,
    Running,
    PausePending,
    Paused,
}

impl ServiceStatus {
    pub const fn as_column_str(self) -> &'static str {
        match self {
            Self::Stopped => "",
            Self::StartPending => "Starting",
            Self::StopPending => "Stopping",
            Self::Running => "Started",
            Self::PausePending => "Pausing",
            Self::Paused => "Paused",
        }
    }

    pub const fn as_detail_str(self) -> &'static str {
        match self {
            Self::Stopped => "Stopped",
            Self::StartPending => "Starting",
            Self::StopPending => "Stopping",
            Self::Running => "Started",
            Self::PausePending => "Pausing",
            Self::Paused => "Paused",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartupType {
    Automatic,
    Manual,
    Disabled,
}

impl StartupType {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Automatic => "Automatic",
            Self::Manual => "Manual",
            Self::Disabled => "Disabled",
        }
    }

    pub const fn from_combo_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::Automatic),
            1 => Some(Self::Manual),
            2 => Some(Self::Disabled),
            _ => None,
        }
    }

    pub const fn to_combo_index(self) -> usize {
        match self {
            Self::Automatic => 0,
            Self::Manual => 1,
            Self::Disabled => 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecoveryAction {
    TakeNoAction,
    RestartService,
    RunProgram,
    RestartComputer,
}

impl RecoveryAction {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::TakeNoAction => "Take No Action",
            Self::RestartService => "Restart the Service",
            Self::RunProgram => "Run a Program",
            Self::RestartComputer => "Restart the Computer",
        }
    }

    pub const fn from_combo_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::TakeNoAction),
            1 => Some(Self::RestartService),
            2 => Some(Self::RunProgram),
            3 => Some(Self::RestartComputer),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServiceRecoveryConfig {
    pub first_failure: RecoveryAction,
    pub second_failure: RecoveryAction,
    pub subsequent_failures: RecoveryAction,
    pub reset_fail_count_days: u32,
    pub restart_delay_minutes: u32,
    pub run_program: String,
    pub run_parameters: String,
    pub append_fail_count: bool,
}

impl Default for ServiceRecoveryConfig {
    fn default() -> Self {
        Self {
            first_failure: RecoveryAction::RestartService,
            second_failure: RecoveryAction::RestartService,
            subsequent_failures: RecoveryAction::TakeNoAction,
            reset_fail_count_days: 1,
            restart_delay_minutes: 1,
            run_program: String::new(),
            run_parameters: String::new(),
            append_fail_count: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServiceLogOnConfig {
    pub local_system: bool,
    pub interact_with_desktop: bool,
    pub account_name: String,
    pub hw_profile_enabled: bool,
}

impl ServiceLogOnConfig {
    pub fn display_account(&self) -> &str {
        if self.local_system {
            "LocalSystem"
        } else if self.account_name.is_empty() {
            "LocalSystem"
        } else {
            &self.account_name
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WinServiceRecord {
    pub service_name: String,
    pub display_name: String,
    pub description: String,
    pub binary_path: String,
    pub status: ServiceStatus,
    pub startup_type: StartupType,
    pub can_stop: bool,
    pub can_pause: bool,
    pub start_parameters: String,
    pub log_on: ServiceLogOnConfig,
    pub recovery: ServiceRecoveryConfig,
    pub depends_on: Vec<String>,
}

impl WinServiceRecord {
    pub fn can_start(&self) -> bool {
        self.status == ServiceStatus::Stopped && self.startup_type != StartupType::Disabled
    }

    pub fn can_stop_now(&self) -> bool {
        self.can_stop
            && matches!(self.status, ServiceStatus::Running | ServiceStatus::Paused)
    }

    pub fn can_pause_now(&self) -> bool {
        self.can_pause && self.status == ServiceStatus::Running
    }

    pub fn can_resume_now(&self) -> bool {
        self.status == ServiceStatus::Paused
    }

    pub fn can_restart_now(&self) -> bool {
        self.can_stop_now() && self.startup_type != StartupType::Disabled
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServicesViewMode {
    Extended,
    Standard,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServicesListStyle {
    LargeIcons,
    SmallIcons,
    List,
    Detail,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServicesActiveDialog {
    MainConsole,
    PropertiesGeneral,
    PropertiesLogOn,
    PropertiesRecovery,
    PropertiesDependencies,
    ControlProgress,
    StopDependencies,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ControlOperation {
    Start,
    Stop,
    Pause,
    Resume,
    Restart,
}

impl ControlOperation {
    pub const fn verb(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
            Self::Pause => "pause",
            Self::Resume => "resume",
            Self::Restart => "restart",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
    CloseRequested,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingServiceEdits {
    pub display_name: String,
    pub startup_type: StartupType,
    pub start_parameters: String,
    pub log_on: ServiceLogOnConfig,
    pub recovery: ServiceRecoveryConfig,
    pub dirty: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceSortColumn {
    None,
    Name,
    Status,
    StartupType,
    LogOnAs,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServiceStateTransition {
    pub service_name: String,
    pub from: ServiceStatus,
    pub to: ServiceStatus,
    pub op: ControlOperation,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DependencyTreeNode {
    pub service_name: String,
    pub display_name: String,
    pub status: ServiceStatus,
    pub startup_type: StartupType,
    pub depth: usize,
    pub has_children: bool,
    pub expanded: bool,
    pub is_last_sibling: bool,
}

// ============================================================================
// Helper: Packing Win32 wParam / lParam
// ============================================================================

pub const fn make_wparam(control_id: u16, notify_code: u16) -> usize {
    ((notify_code as usize) << 16) | (control_id as usize)
}

pub const fn make_lparam(lo: u16, hi: u16) -> isize {
    (((hi as u32) << 16) | (lo as u32)) as isize
}

pub const fn make_notify_lparam(code: i32, item_index: i16) -> isize {
    (((item_index as u16) as u32) << 16 | ((code as i16) as u16) as u32) as isize
}

// ============================================================================
// Default Windows XP SP3 Service Control Manager Database
// ============================================================================

fn build_default_services() -> Vec<WinServiceRecord> {
    vec![
        WinServiceRecord {
            service_name: "RpcSs".to_string(),
            display_name: "Remote Procedure Call (RPC)".to_string(),
            description: "Provides the endpoint mapper and other miscellaneous RPC services."
                .to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost -k rpcss".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: false,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: false,
                interact_with_desktop: false,
                account_name: r"NT AUTHORITY\NetworkService".to_string(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig {
                first_failure: RecoveryAction::RestartComputer,
                second_failure: RecoveryAction::RestartComputer,
                subsequent_failures: RecoveryAction::RestartComputer,
                ..ServiceRecoveryConfig::default()
            },
            depends_on: Vec::new(),
        },
        WinServiceRecord {
            service_name: "Eventlog".to_string(),
            display_name: "Event Log".to_string(),
            description:
                "Enables event log messages issued by Windows-based programs and components to be viewed in Event Viewer."
                    .to_string(),
            binary_path: r"C:\WINDOWS\system32\services.exe".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: false,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: Vec::new(),
        },
        WinServiceRecord {
            service_name: "PlugPlay".to_string(),
            display_name: "Plug and Play".to_string(),
            description:
                "Enables a computer to recognize and adapt to hardware changes with little or no user input."
                    .to_string(),
            binary_path: r"C:\WINDOWS\system32\services.exe".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: false,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: Vec::new(),
        },
        WinServiceRecord {
            service_name: "Tcpip".to_string(),
            display_name: "TCP/IP Protocol Driver".to_string(),
            description: "Provides core TCP/IP networking transport support.".to_string(),
            binary_path: r"C:\WINDOWS\system32\drivers\tcpip.sys".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: Vec::new(),
        },
        WinServiceRecord {
            service_name: "Dhcp".to_string(),
            display_name: "DHCP Client".to_string(),
            description:
                "Manages network configuration by registering and updating IP addresses and DNS names."
                    .to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["Tcpip".to_string()],
        },
        WinServiceRecord {
            service_name: "Dnscache".to_string(),
            display_name: "DNS Client".to_string(),
            description: "Resolves and caches Domain Name System (DNS) names for this computer."
                .to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k NetworkService".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: false,
                interact_with_desktop: false,
                account_name: r"NT AUTHORITY\NetworkService".to_string(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["Tcpip".to_string()],
        },
        WinServiceRecord {
            service_name: "LanmanWorkstation".to_string(),
            display_name: "Workstation".to_string(),
            description: "Creates and maintains client network connections to remote servers."
                .to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: true,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["RpcSs".to_string(), "Tcpip".to_string()],
        },
        WinServiceRecord {
            service_name: "LanmanServer".to_string(),
            display_name: "Server".to_string(),
            description: "Supports file, print, and named-pipe sharing over the network for this computer."
                .to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: true,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["RpcSs".to_string()],
        },
        WinServiceRecord {
            service_name: "Browser".to_string(),
            display_name: "Computer Browser".to_string(),
            description:
                "Maintains an updated list of computers on the network and supplies this list to computers designated as browsers."
                    .to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["LanmanWorkstation".to_string(), "LanmanServer".to_string()],
        },
        WinServiceRecord {
            service_name: "Netlogon".to_string(),
            display_name: "Net Logon".to_string(),
            description:
                "Supports pass-through authentication of account logon events for computers in a domain."
                    .to_string(),
            binary_path: r"C:\WINDOWS\system32\lsass.exe".to_string(),
            status: ServiceStatus::Stopped,
            startup_type: StartupType::Manual,
            can_stop: true,
            can_pause: true,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["LanmanWorkstation".to_string()],
        },
        WinServiceRecord {
            service_name: "Spooler".to_string(),
            display_name: "Print Spooler".to_string(),
            description: "Loads files to memory for later printing.".to_string(),
            binary_path: r"C:\WINDOWS\system32\spoolsv.exe".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: true,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["RpcSs".to_string()],
        },
        WinServiceRecord {
            service_name: "AudioSrv".to_string(),
            display_name: "Windows Audio".to_string(),
            description: "Manages audio devices for Windows-based programs.".to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["RpcSs".to_string(), "PlugPlay".to_string()],
        },
        WinServiceRecord {
            service_name: "Themes".to_string(),
            display_name: "Themes".to_string(),
            description: "Provides user experience theme management.".to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: Vec::new(),
        },
        WinServiceRecord {
            service_name: "wuauserv".to_string(),
            display_name: "Automatic Updates".to_string(),
            description:
                "Enables the download and installation of Windows updates.".to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["RpcSs".to_string(), "Eventlog".to_string()],
        },
        WinServiceRecord {
            service_name: "Schedule".to_string(),
            display_name: "Task Scheduler".to_string(),
            description:
                "Enables a user to configure and schedule automated tasks on this computer."
                    .to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Running,
            startup_type: StartupType::Automatic,
            can_stop: true,
            can_pause: true,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["RpcSs".to_string()],
        },
        WinServiceRecord {
            service_name: "Messenger".to_string(),
            display_name: "Messenger".to_string(),
            description:
                "Transmits net send and Alerter service messages between clients and servers."
                    .to_string(),
            binary_path: r"C:\WINDOWS\system32\svchost.exe -k netsvcs".to_string(),
            status: ServiceStatus::Stopped,
            startup_type: StartupType::Disabled,
            can_stop: true,
            can_pause: false,
            start_parameters: String::new(),
            log_on: ServiceLogOnConfig {
                local_system: true,
                interact_with_desktop: false,
                account_name: String::new(),
                hw_profile_enabled: true,
            },
            recovery: ServiceRecoveryConfig::default(),
            depends_on: vec!["LanmanWorkstation".to_string(), "RpcSs".to_string()],
        },
    ]
}

// ============================================================================
// Live Reassembled State Machine: ServicesMscRecomp
// ============================================================================

#[derive(Clone, Debug)]
pub struct ServicesMscRecomp {
    pub services: Vec<WinServiceRecord>,
    pub selected_index: usize,
    pub active_dialog: ServicesActiveDialog,
    pub return_dialog: ServicesActiveDialog,
    pub dialog_tree: RecompDialogTree,
    pub base_units: DialogBaseUnits,
    pub view_mode: ServicesViewMode,
    pub list_style: ServicesListStyle,
    pub pending_edits: Option<PendingServiceEdits>,
    pub pending_stop_dependents: Vec<String>,
    pub pending_restart_after_stop: bool,
    pub active_control_op: Option<ControlOperation>,
    pub control_progress_pct: u8,
    pub last_error: String,
    pub refresh_count: u32,
    pub export_count: u32,
    pub restart_count: u32,
    pub close_requested: bool,
    pub startup_dropdown_open: bool,
    pub sort_column: ServiceSortColumn,
    pub sort_ascending: bool,
    pub status_notice: String,
    pub last_export_tsv: String,
    pub transition_log: Vec<ServiceStateTransition>,
    pub collapsed_upstream: Vec<String>,
    pub collapsed_downstream: Vec<String>,
    pub selected_dep_upstream: Option<usize>,
    pub selected_dep_downstream: Option<usize>,
}

impl Default for ServicesMscRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl ServicesMscRecomp {
    pub fn new() -> Self {
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let dialog_tree =
            RecompDialogTree::from_spec(&DLG_SERVICES_CONSOLE, 0x0002_0000, base_units);
        let mut this = Self {
            services: build_default_services(),
            selected_index: 0,
            active_dialog: ServicesActiveDialog::MainConsole,
            return_dialog: ServicesActiveDialog::MainConsole,
            dialog_tree,
            base_units,
            view_mode: ServicesViewMode::Extended,
            list_style: ServicesListStyle::Detail,
            pending_edits: None,
            pending_stop_dependents: Vec::new(),
            pending_restart_after_stop: false,
            active_control_op: None,
            control_progress_pct: 0,
            last_error: String::new(),
            refresh_count: 0,
            export_count: 0,
            restart_count: 0,
            close_requested: false,
            startup_dropdown_open: false,
            sort_column: ServiceSortColumn::None,
            sort_ascending: true,
            status_notice: String::new(),
            last_export_tsv: String::new(),
            transition_log: Vec::new(),
            collapsed_upstream: Vec::new(),
            collapsed_downstream: Vec::new(),
            selected_dep_upstream: None,
            selected_dep_downstream: None,
        };
        this.sync_active_dialog_controls();
        this
    }

    pub fn current_service(&self) -> &WinServiceRecord {
        &self.services[self.selected_index.min(self.services.len().saturating_sub(1))]
    }

    pub fn current_service_mut(&mut self) -> &mut WinServiceRecord {
        let idx = self.selected_index.min(self.services.len().saturating_sub(1));
        &mut self.services[idx]
    }

    pub fn find_service_index(&self, service_name: &str) -> Option<usize> {
        self.services
            .iter()
            .position(|s| s.service_name.eq_ignore_ascii_case(service_name))
    }

    pub fn select_service_by_name(&mut self, service_name: &str) -> bool {
        if let Some(idx) = self.find_service_index(service_name) {
            self.selected_index = idx;
            self.sync_active_dialog_controls();
            true
        } else {
            false
        }
    }

    /// Returns all direct and transitive upstream dependencies (services this service depends on).
    pub fn upstream_dependencies(&self, service_name: &str) -> Vec<String> {
        let mut visited = Vec::new();
        let mut stack = Vec::new();
        if let Some(idx) = self.find_service_index(service_name) {
            for dep in self.services[idx].depends_on.iter().rev() {
                stack.push(dep.clone());
            }
        }
        while let Some(name) = stack.pop() {
            if visited.iter().any(|v: &String| v.eq_ignore_ascii_case(&name)) {
                continue;
            }
            visited.push(name.clone());
            if let Some(idx) = self.find_service_index(&name) {
                for dep in self.services[idx].depends_on.iter().rev() {
                    if !visited.iter().any(|v| v.eq_ignore_ascii_case(dep)) {
                        stack.push(dep.clone());
                    }
                }
            }
        }
        visited
    }

    /// Returns all direct and transitive downstream dependents (services that depend on this service).
    pub fn downstream_dependents(&self, service_name: &str) -> Vec<String> {
        let mut visited = Vec::new();
        let mut stack = vec![service_name.to_string()];
        while let Some(target) = stack.pop() {
            for svc in &self.services {
                let depends = svc
                    .depends_on
                    .iter()
                    .any(|d| d.eq_ignore_ascii_case(&target));
                if depends
                    && !visited
                        .iter()
                        .any(|v: &String| v.eq_ignore_ascii_case(&svc.service_name))
                {
                    visited.push(svc.service_name.clone());
                    stack.push(svc.service_name.clone());
                }
            }
        }
        visited
    }

    /// Returns currently running or paused downstream dependents of `service_name`.
    pub fn active_downstream_dependents(&self, service_name: &str) -> Vec<String> {
        self.downstream_dependents(service_name)
            .into_iter()
            .filter(|name| {
                self.find_service_index(name)
                    .map(|idx| {
                        matches!(
                            self.services[idx].status,
                            ServiceStatus::Running | ServiceStatus::Paused
                        )
                    })
                    .unwrap_or(false)
            })
            .collect()
    }

    pub fn is_dependency_node_expanded(&self, upstream: bool, service_name: &str) -> bool {
        let collapsed = if upstream {
            &self.collapsed_upstream
        } else {
            &self.collapsed_downstream
        };
        !collapsed
            .iter()
            .any(|name| name.eq_ignore_ascii_case(service_name))
    }

    /// Toggles expand/collapse state of a node in the upstream or downstream dependency tree.
    /// Returns the new expanded state (`true` if expanded, `false` if collapsed).
    pub fn toggle_dependency_node(&mut self, upstream: bool, service_name: &str) -> bool {
        let collapsed = if upstream {
            &mut self.collapsed_upstream
        } else {
            &mut self.collapsed_downstream
        };
        let now_expanded = if let Some(pos) = collapsed
            .iter()
            .position(|name| name.eq_ignore_ascii_case(service_name))
        {
            collapsed.remove(pos);
            true
        } else {
            collapsed.push(service_name.to_string());
            false
        };
        self.sync_active_dialog_controls();
        now_expanded
    }

    /// Builds a flattened hierarchical tree of upstream dependencies (services `service_name`
    /// depends on), respecting expand/collapse state and preventing cycles.
    pub fn build_upstream_tree(&self, service_name: &str) -> Vec<DependencyTreeNode> {
        let mut out = Vec::new();
        let Some(root_idx) = self.find_service_index(service_name) else {
            return out;
        };
        let mut ancestors = vec![self.services[root_idx].service_name.clone()];
        let direct = self.services[root_idx].depends_on.clone();
        self.collect_upstream_nodes(&direct, 0, &mut ancestors, &mut out);
        out
    }

    fn collect_upstream_nodes(
        &self,
        deps: &[String],
        depth: usize,
        ancestors: &mut Vec<String>,
        out: &mut Vec<DependencyTreeNode>,
    ) {
        let filtered: Vec<&String> = deps
            .iter()
            .filter(|d| !ancestors.iter().any(|a| a.eq_ignore_ascii_case(d)))
            .collect();
        let count = filtered.len();
        for (i, dep_name) in filtered.into_iter().enumerate() {
            let is_last = i + 1 == count;
            if let Some(idx) = self.find_service_index(dep_name) {
                let svc = &self.services[idx];
                let child_deps: Vec<String> = svc
                    .depends_on
                    .iter()
                    .filter(|c| {
                        !ancestors.iter().any(|a| a.eq_ignore_ascii_case(c))
                            && !c.eq_ignore_ascii_case(&svc.service_name)
                    })
                    .cloned()
                    .collect();
                let has_children = !child_deps.is_empty();
                let expanded = !has_children || self.is_dependency_node_expanded(true, &svc.service_name);
                out.push(DependencyTreeNode {
                    service_name: svc.service_name.clone(),
                    display_name: svc.display_name.clone(),
                    status: svc.status,
                    startup_type: svc.startup_type,
                    depth,
                    has_children,
                    expanded,
                    is_last_sibling: is_last,
                });
                if has_children && expanded {
                    ancestors.push(svc.service_name.clone());
                    self.collect_upstream_nodes(&child_deps, depth + 1, ancestors, out);
                    ancestors.pop();
                }
            } else {
                out.push(DependencyTreeNode {
                    service_name: dep_name.clone(),
                    display_name: dep_name.clone(),
                    status: ServiceStatus::Stopped,
                    startup_type: StartupType::Manual,
                    depth,
                    has_children: false,
                    expanded: true,
                    is_last_sibling: is_last,
                });
            }
        }
    }

    /// Builds a flattened hierarchical tree of downstream dependents (services that depend on
    /// `service_name`), respecting expand/collapse state and preventing cycles.
    pub fn build_downstream_tree(&self, service_name: &str) -> Vec<DependencyTreeNode> {
        let mut out = Vec::new();
        let mut ancestors = vec![service_name.to_string()];
        self.collect_downstream_nodes(service_name, 0, &mut ancestors, &mut out);
        out
    }

    fn direct_dependents(&self, target: &str, ancestors: &[String]) -> Vec<usize> {
        self.services
            .iter()
            .enumerate()
            .filter(|(_, svc)| {
                svc.depends_on.iter().any(|d| d.eq_ignore_ascii_case(target))
                    && !ancestors
                        .iter()
                        .any(|a| a.eq_ignore_ascii_case(&svc.service_name))
            })
            .map(|(idx, _)| idx)
            .collect()
    }

    fn collect_downstream_nodes(
        &self,
        target: &str,
        depth: usize,
        ancestors: &mut Vec<String>,
        out: &mut Vec<DependencyTreeNode>,
    ) {
        let direct = self.direct_dependents(target, ancestors);
        let count = direct.len();
        for (i, idx) in direct.into_iter().enumerate() {
            let is_last = i + 1 == count;
            let svc = &self.services[idx];
            ancestors.push(svc.service_name.clone());
            let has_children = !self.direct_dependents(&svc.service_name, ancestors).is_empty();
            let expanded =
                !has_children || self.is_dependency_node_expanded(false, &svc.service_name);
            out.push(DependencyTreeNode {
                service_name: svc.service_name.clone(),
                display_name: svc.display_name.clone(),
                status: svc.status,
                startup_type: svc.startup_type,
                depth,
                has_children,
                expanded,
                is_last_sibling: is_last,
            });
            if has_children && expanded {
                self.collect_downstream_nodes(&svc.service_name, depth + 1, ancestors, out);
            }
            ancestors.pop();
        }
    }

    /// Exports the current service list in Windows MMC tab-separated format.
    pub fn export_services_tsv(&self) -> String {
        let mut out = String::from("Name\tDescription\tStatus\tStartup Type\tLog On As\n");
        for svc in &self.services {
            out.push_str(&svc.display_name);
            out.push('\t');
            out.push_str(&svc.description);
            out.push('\t');
            out.push_str(svc.status.as_column_str());
            out.push('\t');
            out.push_str(svc.startup_type.as_str());
            out.push('\t');
            out.push_str(svc.log_on.display_account());
            out.push('\n');
        }
        out
    }

    /// Sorts the service list by `column`, toggling direction when clicking the active column.
    pub fn sort_by_column(&mut self, column: ServiceSortColumn) {
        if column == ServiceSortColumn::None {
            return;
        }
        let selected_name = self.current_service().service_name.clone();
        if self.sort_column == column {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = column;
            self.sort_ascending = true;
        }
        let asc = self.sort_ascending;
        self.services.sort_by(|a, b| {
            let ord = match column {
                ServiceSortColumn::None => std::cmp::Ordering::Equal,
                ServiceSortColumn::Name => a
                    .display_name
                    .to_ascii_lowercase()
                    .cmp(&b.display_name.to_ascii_lowercase()),
                ServiceSortColumn::Status => a
                    .status
                    .as_column_str()
                    .cmp(b.status.as_column_str())
                    .then_with(|| {
                        a.display_name
                            .to_ascii_lowercase()
                            .cmp(&b.display_name.to_ascii_lowercase())
                    }),
                ServiceSortColumn::StartupType => a
                    .startup_type
                    .as_str()
                    .cmp(b.startup_type.as_str())
                    .then_with(|| {
                        a.display_name
                            .to_ascii_lowercase()
                            .cmp(&b.display_name.to_ascii_lowercase())
                    }),
                ServiceSortColumn::LogOnAs => a
                    .log_on
                    .display_account()
                    .to_ascii_lowercase()
                    .cmp(&b.log_on.display_account().to_ascii_lowercase())
                    .then_with(|| {
                        a.display_name
                            .to_ascii_lowercase()
                            .cmp(&b.display_name.to_ascii_lowercase())
                    }),
            };
            if asc { ord } else { ord.reverse() }
        });
        if let Some(new_idx) = self.find_service_index(&selected_name) {
            self.selected_index = new_idx;
        }
        self.sync_active_dialog_controls();
    }

    pub fn spec_for_dialog(dialog: ServicesActiveDialog) -> &'static RecompDialogSpec {
        match dialog {
            ServicesActiveDialog::MainConsole => &DLG_SERVICES_CONSOLE,
            ServicesActiveDialog::PropertiesGeneral => &DLG_PROPPAGE_SERVICE_GENERAL,
            ServicesActiveDialog::PropertiesLogOn => &DLG_PROPPAGE_SERVICE_LOGON,
            ServicesActiveDialog::PropertiesRecovery => &DLG_PROPPAGE_SERVICE_RECOVERY,
            ServicesActiveDialog::PropertiesDependencies => &DLG_PROPPAGE_SERVICE_DEPENDENCY,
            ServicesActiveDialog::ControlProgress => &DLG_SERVICE_CONTROL_PROGRESS,
            ServicesActiveDialog::StopDependencies => &DLG_SERVICE_STOP_DEPENDENCIES,
        }
    }

    pub fn open_dialog(&mut self, dialog: ServicesActiveDialog) {
        let base_hwnd = match dialog {
            ServicesActiveDialog::MainConsole => 0x0002_0000,
            ServicesActiveDialog::PropertiesGeneral => 0x0002_1000,
            ServicesActiveDialog::PropertiesLogOn => 0x0002_2000,
            ServicesActiveDialog::PropertiesRecovery => 0x0002_3000,
            ServicesActiveDialog::PropertiesDependencies => 0x0002_4000,
            ServicesActiveDialog::ControlProgress => 0x0002_5000,
            ServicesActiveDialog::StopDependencies => 0x0002_6000,
        };
        if matches!(
            dialog,
            ServicesActiveDialog::PropertiesGeneral
                | ServicesActiveDialog::PropertiesLogOn
                | ServicesActiveDialog::PropertiesRecovery
                | ServicesActiveDialog::PropertiesDependencies
        ) && self.pending_edits.is_none()
        {
            let svc = self.current_service().clone();
            self.pending_edits = Some(PendingServiceEdits {
                display_name: svc.display_name,
                startup_type: svc.startup_type,
                start_parameters: svc.start_parameters,
                log_on: svc.log_on,
                recovery: svc.recovery,
                dirty: false,
            });
        }
        if dialog == ServicesActiveDialog::MainConsole {
            self.pending_edits = None;
        }
        self.startup_dropdown_open = false;
        if dialog == ServicesActiveDialog::PropertiesDependencies {
            self.selected_dep_upstream = None;
            self.selected_dep_downstream = None;
        }
        let spec = Self::spec_for_dialog(dialog);
        self.dialog_tree = RecompDialogTree::from_spec(spec, base_hwnd, self.base_units);
        self.active_dialog = dialog;
        self.sync_active_dialog_controls();
    }

    /// Dispatches a Win32 message (`WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, `WM_TIMER`,
    /// `WM_KEYDOWN`, `WM_LBUTTONDOWN`, `WM_LBUTTONDBLCLK`, `WM_INITDIALOG`, `WM_CLOSE`)
    /// to the active dialog procedure.
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            WM_COMMAND => self.wm_command(wparam, lparam),
            WM_NOTIFY => {
                let code = (lparam as u32 & 0xFFFF) as i16 as i32;
                let item = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_notify(wparam as u32, code, item)
            }
            WM_SIZE => {
                let width = (lparam as u32 & 0xFFFF) as i32;
                let height = ((lparam as u32 >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height)
            }
            WM_KEYDOWN => self.wm_keydown((wparam & 0xFFFF) as u16),
            WM_LBUTTONDOWN => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondown(x, y)
            }
            WM_LBUTTONDBLCLK => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondblclk(x, y)
            }
            WM_TIMER => self.wm_timer(wparam as u32),
            WM_CLOSE => self.wm_close(),
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        for accel in ACCEL_SERVICES {
            if accel.virt == virt && accel.key == key {
                return self.wm_command(accel.cmd as usize, 0);
            }
        }
        WndProcResult::Unhandled
    }

    pub fn wm_command(&mut self, wparam: usize, lparam: isize) -> WndProcResult {
        let cmd_id = (wparam & 0xFFFF) as u32;
        let notify_code = ((wparam >> 16) & 0xFFFF) as u16;

        match cmd_id {
            IDM_FILE_EXIT => {
                self.close_requested = true;
                return WndProcResult::CloseRequested;
            }
            IDM_FILE_OPTIONS => {
                self.status_notice =
                    "Console options: Local Computer Service Control Manager".to_string();
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_HELP_TOPICS => {
                self.status_notice =
                    "Services Help: Use Action menu or toolbar to control Windows services."
                        .to_string();
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_HELP_ABOUT => {
                self.status_notice =
                    "Microsoft Management Console 2.0 - Services Snap-In (filemgmt.dll)"
                        .to_string();
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_REFRESH | IDC_SVC_BTN_REFRESH => {
                self.refresh_count = self.refresh_count.saturating_add(1);
                self.status_notice.clear();
                self.last_error.clear();
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_ACTION_EXPORT_LIST => {
                self.export_count = self.export_count.saturating_add(1);
                self.last_export_tsv = self.export_services_tsv();
                self.status_notice =
                    format!("Exported {} service(s) to tab-delimited list", self.services.len());
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_LARGE_ICONS => {
                self.list_style = ServicesListStyle::LargeIcons;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_SMALL_ICONS => {
                self.list_style = ServicesListStyle::SmallIcons;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_LIST => {
                self.list_style = ServicesListStyle::List;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_DETAIL => {
                self.list_style = ServicesListStyle::Detail;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_EXTENDED => {
                self.view_mode = ServicesViewMode::Extended;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_VIEW_STANDARD => {
                self.view_mode = ServicesViewMode::Standard;
                self.sync_active_dialog_controls();
                return WndProcResult::Handled;
            }
            IDM_SVC_START | IDC_SVC_BTN_START | IDC_BUTTON_START => {
                self.request_start_selected();
                return WndProcResult::Handled;
            }
            IDM_SVC_STOP | IDC_SVC_BTN_STOP | IDC_BUTTON_STOP => {
                self.request_stop_selected(false);
                return WndProcResult::Handled;
            }
            IDM_SVC_PAUSE | IDC_SVC_BTN_PAUSE | IDC_BUTTON_PAUSE => {
                self.request_pause_selected();
                return WndProcResult::Handled;
            }
            IDM_SVC_RESUME | IDC_SVC_BTN_RESUME | IDC_BUTTON_RESUME => {
                self.request_resume_selected();
                return WndProcResult::Handled;
            }
            IDM_SVC_RESTART | IDC_SVC_BTN_RESTART => {
                self.request_restart_selected();
                return WndProcResult::Handled;
            }
            IDM_SVC_PROPERTIES | IDC_SVC_BTN_PROPERTIES => {
                self.open_dialog(ServicesActiveDialog::PropertiesGeneral);
                return WndProcResult::Handled;
            }
            _ => {}
        }

        match self.active_dialog {
            ServicesActiveDialog::MainConsole => WndProcResult::Unhandled,
            ServicesActiveDialog::PropertiesGeneral => {
                self.handle_general_command(cmd_id, notify_code, lparam)
            }
            ServicesActiveDialog::PropertiesLogOn => {
                self.handle_logon_command(cmd_id, notify_code)
            }
            ServicesActiveDialog::PropertiesRecovery => {
                self.handle_recovery_command(cmd_id, notify_code, lparam)
            }
            ServicesActiveDialog::PropertiesDependencies => self.handle_dependencies_command(cmd_id),
            ServicesActiveDialog::ControlProgress => {
                if cmd_id == IDCANCEL || cmd_id == IDOK {
                    self.finish_control_progress();
                    let back = self.return_dialog;
                    self.open_dialog(back);
                    WndProcResult::Handled
                } else {
                    WndProcResult::Unhandled
                }
            }
            ServicesActiveDialog::StopDependencies => match cmd_id {
                IDYES => {
                    self.confirm_stop_with_dependents();
                    WndProcResult::Handled
                }
                IDNO | IDCANCEL => {
                    self.pending_stop_dependents.clear();
                    self.pending_restart_after_stop = false;
                    let back = self.return_dialog;
                    self.open_dialog(back);
                    WndProcResult::Handled
                }
                _ => WndProcResult::Unhandled,
            },
        }
    }

    fn handle_general_command(
        &mut self,
        cmd_id: u32,
        notify_code: u16,
        lparam: isize,
    ) -> WndProcResult {
        match cmd_id {
            IDC_COMBO_STARTUP_TYPE if notify_code == CBN_SELCHANGE => {
                if let Some(st) = StartupType::from_combo_index(lparam as usize) {
                    if let Some(edits) = self.pending_edits.as_mut() {
                        edits.startup_type = st;
                        edits.dirty = true;
                    }
                    self.startup_dropdown_open = false;
                    self.sync_active_dialog_controls();
                }
                WndProcResult::Handled
            }
            IDC_COMBO_STARTUP_TYPE if notify_code == BN_CLICKED => {
                self.startup_dropdown_open = !self.startup_dropdown_open;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_TAB_LOGON => {
                self.open_dialog(ServicesActiveDialog::PropertiesLogOn);
                WndProcResult::Handled
            }
            IDC_TAB_RECOVERY => {
                self.open_dialog(ServicesActiveDialog::PropertiesRecovery);
                WndProcResult::Handled
            }
            IDC_TAB_DEPENDENCIES => {
                self.open_dialog(ServicesActiveDialog::PropertiesDependencies);
                WndProcResult::Handled
            }
            IDAPPLY => {
                self.apply_pending_edits();
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDOK => {
                self.apply_pending_edits();
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.pending_edits = None;
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_logon_command(&mut self, cmd_id: u32, _notify_code: u16) -> WndProcResult {
        match cmd_id {
            IDC_RADIO_LOGONAS_SYSTEMACCOUNT => {
                if let Some(edits) = self.pending_edits.as_mut() {
                    edits.log_on.local_system = true;
                    edits.dirty = true;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_RADIO_LOGONAS_THIS_ACCOUNT => {
                if let Some(edits) = self.pending_edits.as_mut() {
                    edits.log_on.local_system = false;
                    if edits.log_on.account_name.is_empty() {
                        edits.log_on.account_name = r".\Administrator".to_string();
                    }
                    edits.dirty = true;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_BUTTON_CHOOSE_USER => {
                const BUILTIN_ACCOUNTS: &[&str] = &[
                    r"NT AUTHORITY\LocalService",
                    r"NT AUTHORITY\NetworkService",
                    r".\Administrator",
                ];
                if let Some(edits) = self.pending_edits.as_mut() {
                    edits.log_on.local_system = false;
                    let next = BUILTIN_ACCOUNTS
                        .iter()
                        .position(|a| a.eq_ignore_ascii_case(&edits.log_on.account_name))
                        .map(|i| BUILTIN_ACCOUNTS[(i + 1) % BUILTIN_ACCOUNTS.len()])
                        .unwrap_or(BUILTIN_ACCOUNTS[0]);
                    edits.log_on.account_name = next.to_string();
                    edits.dirty = true;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_CHECK_SERVICE_INTERACT_WITH_DESKTOP => {
                if let Some(edits) = self.pending_edits.as_mut() {
                    edits.log_on.interact_with_desktop = !edits.log_on.interact_with_desktop;
                    edits.dirty = true;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_BUTTON_ENABLE_HWPROFILE => {
                if let Some(edits) = self.pending_edits.as_mut() {
                    edits.log_on.hw_profile_enabled = true;
                    edits.dirty = true;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_BUTTON_DISABLE_HWPROFILE => {
                if let Some(edits) = self.pending_edits.as_mut() {
                    edits.log_on.hw_profile_enabled = false;
                    edits.dirty = true;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_TAB_GENERAL => {
                self.open_dialog(ServicesActiveDialog::PropertiesGeneral);
                WndProcResult::Handled
            }
            IDAPPLY => {
                self.apply_pending_edits();
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDOK => {
                self.apply_pending_edits();
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.pending_edits = None;
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_recovery_command(
        &mut self,
        cmd_id: u32,
        notify_code: u16,
        lparam: isize,
    ) -> WndProcResult {
        match cmd_id {
            IDC_COMBO_FIRST_ATTEMPT if notify_code == CBN_SELCHANGE => {
                if let Some(act) = RecoveryAction::from_combo_index(lparam as usize) {
                    if let Some(edits) = self.pending_edits.as_mut() {
                        edits.recovery.first_failure = act;
                        edits.dirty = true;
                    }
                    self.sync_active_dialog_controls();
                }
                WndProcResult::Handled
            }
            IDC_COMBO_SECOND_ATTEMPT if notify_code == CBN_SELCHANGE => {
                if let Some(act) = RecoveryAction::from_combo_index(lparam as usize) {
                    if let Some(edits) = self.pending_edits.as_mut() {
                        edits.recovery.second_failure = act;
                        edits.dirty = true;
                    }
                    self.sync_active_dialog_controls();
                }
                WndProcResult::Handled
            }
            IDC_COMBO_SUBSEQUENT_ATTEMPTS if notify_code == CBN_SELCHANGE => {
                if let Some(act) = RecoveryAction::from_combo_index(lparam as usize) {
                    if let Some(edits) = self.pending_edits.as_mut() {
                        edits.recovery.subsequent_failures = act;
                        edits.dirty = true;
                    }
                    self.sync_active_dialog_controls();
                }
                WndProcResult::Handled
            }
            IDC_BUTTON_BROWSE_PROGRAM => {
                if let Some(edits) = self.pending_edits.as_mut() {
                    if edits.recovery.run_program.is_empty() {
                        edits.recovery.run_program = r"C:\WINDOWS\system32\cmd.exe".to_string();
                    }
                    edits.dirty = true;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_CHECK_APPEND_ABENDNO => {
                if let Some(edits) = self.pending_edits.as_mut() {
                    edits.recovery.append_fail_count = !edits.recovery.append_fail_count;
                    edits.dirty = true;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_TAB_GENERAL => {
                self.open_dialog(ServicesActiveDialog::PropertiesGeneral);
                WndProcResult::Handled
            }
            IDAPPLY => {
                self.apply_pending_edits();
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDOK => {
                self.apply_pending_edits();
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.pending_edits = None;
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    fn handle_dependencies_command(&mut self, cmd_id: u32) -> WndProcResult {
        match cmd_id {
            IDC_TAB_GENERAL => {
                self.open_dialog(ServicesActiveDialog::PropertiesGeneral);
                WndProcResult::Handled
            }
            IDOK => {
                self.apply_pending_edits();
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.pending_edits = None;
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, code: i32, item: i32) -> WndProcResult {
        match (control_id, code) {
            (IDC_SVC_LISTVIEW, LVN_ITEMCHANGED) => {
                if item >= 0 && (item as usize) < self.services.len() {
                    self.selected_index = item as usize;
                    self.sync_active_dialog_controls();
                }
                WndProcResult::Handled
            }
            (IDC_SVC_LISTVIEW, NM_DBLCLK) => {
                if item >= 0 && (item as usize) < self.services.len() {
                    self.selected_index = item as usize;
                }
                self.open_dialog(ServicesActiveDialog::PropertiesGeneral);
                WndProcResult::Handled
            }
            (IDC_SVC_VIEW_TABS, TCN_SELCHANGE) => {
                self.view_mode = if item == 1 {
                    ServicesViewMode::Standard
                } else {
                    ServicesViewMode::Extended
                };
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            (_, PSN_APPLY) => {
                self.apply_pending_edits();
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            (_, PSN_RESET) => {
                self.pending_edits = None;
                self.open_dialog(ServicesActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> WndProcResult {
        let w = width.max(240);
        let h = height.max(180);
        self.dialog_tree.client_size = PxRect { x: 0, y: 0, w, h };

        if self.active_dialog == ServicesActiveDialog::MainConsole {
            let status_h = 22;
            let tab_h = 20;
            let top_y = 38;
            let body_h = (h - top_y - status_h - tab_h - 8).max(60);
            let extended = self.view_mode == ServicesViewMode::Extended;
            let desc_w = if extended { (w / 4).clamp(130, 210) } else { 0 };
            let list_x = if extended { desc_w + 14 } else { 10 };
            let list_w = (w - list_x - 10).max(120);

            for child in &mut self.dialog_tree.children {
                match child.control_id {
                    IDC_SVC_DESC_TITLE => {
                        child.visible = extended;
                        child.rect = PxRect {
                            x: 10,
                            y: top_y,
                            w: (desc_w - 6).max(0),
                            h: 18,
                        };
                    }
                    IDC_SVC_DESC_LINKS => {
                        child.visible = extended;
                        child.rect = PxRect {
                            x: 10,
                            y: top_y + 22,
                            w: (desc_w - 6).max(0),
                            h: 30,
                        };
                    }
                    IDC_SVC_DESC_BODY => {
                        child.visible = extended;
                        child.rect = PxRect {
                            x: 10,
                            y: top_y + 56,
                            w: (desc_w - 6).max(0),
                            h: (body_h - 56).max(20),
                        };
                    }
                    IDC_SVC_LISTVIEW => {
                        child.rect = PxRect {
                            x: list_x,
                            y: top_y,
                            w: list_w,
                            h: body_h,
                        };
                    }
                    IDC_SVC_VIEW_TABS => {
                        child.rect = PxRect {
                            x: 10,
                            y: top_y + body_h + 2,
                            w: w - 20,
                            h: tab_h,
                        };
                    }
                    IDC_SVC_STATUSBAR => {
                        child.rect = PxRect {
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
        WndProcResult::Handled
    }

    pub fn wm_keydown(&mut self, vk: u16) -> WndProcResult {
        match self.active_dialog {
            ServicesActiveDialog::MainConsole => match vk {
                VK_UP => {
                    if self.selected_index > 0 {
                        self.selected_index -= 1;
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                VK_DOWN => {
                    if self.selected_index + 1 < self.services.len() {
                        self.selected_index += 1;
                        self.sync_active_dialog_controls();
                    }
                    WndProcResult::Handled
                }
                VK_HOME => {
                    self.selected_index = 0;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                VK_END => {
                    self.selected_index = self.services.len().saturating_sub(1);
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                VK_RETURN => {
                    self.open_dialog(ServicesActiveDialog::PropertiesGeneral);
                    WndProcResult::Handled
                }
                VK_F5 => self.wm_command(IDM_VIEW_REFRESH as usize, 0),
                _ => WndProcResult::Unhandled,
            },
            ServicesActiveDialog::PropertiesGeneral => {
                if self.startup_dropdown_open {
                    let cur = self
                        .pending_edits
                        .as_ref()
                        .map(|e| e.startup_type)
                        .unwrap_or_else(|| self.current_service().startup_type)
                        .to_combo_index();
                    match vk {
                        VK_UP => {
                            let next = cur.saturating_sub(1);
                            if let Some(st) = StartupType::from_combo_index(next) {
                                self.set_pending_startup_type(st);
                            }
                            return WndProcResult::Handled;
                        }
                        VK_DOWN => {
                            let next = (cur + 1).min(2);
                            if let Some(st) = StartupType::from_combo_index(next) {
                                self.set_pending_startup_type(st);
                            }
                            return WndProcResult::Handled;
                        }
                        VK_RETURN | VK_ESCAPE => {
                            self.startup_dropdown_open = false;
                            self.sync_active_dialog_controls();
                            return WndProcResult::Handled;
                        }
                        _ => {}
                    }
                }
                match vk {
                    VK_RETURN => self.wm_command(IDOK as usize, 0),
                    VK_ESCAPE => self.wm_command(IDCANCEL as usize, 0),
                    _ => WndProcResult::Unhandled,
                }
            }
            ServicesActiveDialog::PropertiesLogOn
            | ServicesActiveDialog::PropertiesRecovery
            | ServicesActiveDialog::PropertiesDependencies => match vk {
                VK_RETURN => self.wm_command(IDOK as usize, 0),
                VK_ESCAPE => self.wm_command(IDCANCEL as usize, 0),
                _ => WndProcResult::Unhandled,
            },
            ServicesActiveDialog::StopDependencies => match vk {
                VK_RETURN => self.wm_command(IDYES as usize, 0),
                VK_ESCAPE => self.wm_command(IDNO as usize, 0),
                _ => WndProcResult::Unhandled,
            },
            ServicesActiveDialog::ControlProgress => match vk {
                VK_RETURN | VK_ESCAPE => self.wm_command(IDCANCEL as usize, 0),
                _ => WndProcResult::Unhandled,
            },
        }
    }

    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> WndProcResult {
        // Handle open Startup Type dropdown popup first so it overlays controls beneath it.
        if self.active_dialog == ServicesActiveDialog::PropertiesGeneral
            && self.startup_dropdown_open
        {
            if let Some(combo) = self
                .dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_COMBO_STARTUP_TYPE)
            {
                let drop_rect = PxRect {
                    x: combo.rect.x,
                    y: combo.rect.y + 20,
                    w: combo.rect.w,
                    h: 52,
                };
                if point_in_rect(x, y, drop_rect) {
                    let idx = ((y - (drop_rect.y + 2)) / 16).clamp(0, 2) as usize;
                    if let Some(st) = StartupType::from_combo_index(idx) {
                        self.set_pending_startup_type(st);
                    }
                    self.startup_dropdown_open = false;
                    self.sync_active_dialog_controls();
                    return WndProcResult::Handled;
                }
            }
            self.startup_dropdown_open = false;
        }

        // Hit-test controls in reverse order (topmost first).
        let hit = self.dialog_tree.children.iter().rev().find_map(|c| {
            if !c.visible || !c.enabled {
                return None;
            }
            let rect = if c.class_name == "COMBOBOX" {
                PxRect {
                    x: c.rect.x,
                    y: c.rect.y,
                    w: c.rect.w,
                    h: c.rect.h.min(22),
                }
            } else {
                c.rect
            };
            if point_in_rect(x, y, rect) {
                Some((c.control_id, c.class_name, rect))
            } else {
                None
            }
        });

        let Some((control_id, class_name, rect)) = hit else {
            return WndProcResult::Unhandled;
        };

        match self.active_dialog {
            ServicesActiveDialog::MainConsole => match control_id {
                IDC_SVC_BTN_START
                | IDC_SVC_BTN_STOP
                | IDC_SVC_BTN_PAUSE
                | IDC_SVC_BTN_RESUME
                | IDC_SVC_BTN_RESTART
                | IDC_SVC_BTN_PROPERTIES
                | IDC_SVC_BTN_REFRESH => self.wm_command(control_id as usize, 0),
                IDC_SVC_DESC_LINKS => self.handle_desc_links_click(x, rect),
                IDC_SVC_LISTVIEW => self.handle_listview_click(x, y, rect, false),
                IDC_SVC_VIEW_TABS => {
                    let tab_item = if x < rect.x + rect.w / 2 { 0 } else { 1 };
                    self.wm_notify(IDC_SVC_VIEW_TABS, TCN_SELCHANGE, tab_item)
                }
                _ => WndProcResult::Unhandled,
            },
            ServicesActiveDialog::PropertiesGeneral => match control_id {
                IDC_COMBO_STARTUP_TYPE => {
                    self.startup_dropdown_open = !self.startup_dropdown_open;
                    self.sync_active_dialog_controls();
                    WndProcResult::Handled
                }
                IDC_BUTTON_START
                | IDC_BUTTON_STOP
                | IDC_BUTTON_PAUSE
                | IDC_BUTTON_RESUME
                | IDC_TAB_LOGON
                | IDC_TAB_RECOVERY
                | IDC_TAB_DEPENDENCIES
                | IDOK
                | IDCANCEL
                | IDAPPLY => self.wm_command(control_id as usize, 0),
                _ => WndProcResult::Unhandled,
            },
            ServicesActiveDialog::PropertiesLogOn => {
                if class_name == "BUTTON" {
                    self.wm_command(control_id as usize, 0)
                } else {
                    WndProcResult::Unhandled
                }
            }
            ServicesActiveDialog::PropertiesRecovery => match control_id {
                IDC_COMBO_FIRST_ATTEMPT => {
                    let next = self
                        .pending_edits
                        .as_ref()
                        .map(|e| e.recovery.first_failure)
                        .unwrap_or_else(|| self.current_service().recovery.first_failure);
                    let next_idx = (recovery_to_combo_index(next) + 1) % 4;
                    self.wm_command(
                        make_wparam(IDC_COMBO_FIRST_ATTEMPT as u16, CBN_SELCHANGE),
                        next_idx as isize,
                    )
                }
                IDC_COMBO_SECOND_ATTEMPT => {
                    let next = self
                        .pending_edits
                        .as_ref()
                        .map(|e| e.recovery.second_failure)
                        .unwrap_or_else(|| self.current_service().recovery.second_failure);
                    let next_idx = (recovery_to_combo_index(next) + 1) % 4;
                    self.wm_command(
                        make_wparam(IDC_COMBO_SECOND_ATTEMPT as u16, CBN_SELCHANGE),
                        next_idx as isize,
                    )
                }
                IDC_COMBO_SUBSEQUENT_ATTEMPTS => {
                    let next = self
                        .pending_edits
                        .as_ref()
                        .map(|e| e.recovery.subsequent_failures)
                        .unwrap_or_else(|| self.current_service().recovery.subsequent_failures);
                    let next_idx = (recovery_to_combo_index(next) + 1) % 4;
                    self.wm_command(
                        make_wparam(IDC_COMBO_SUBSEQUENT_ATTEMPTS as u16, CBN_SELCHANGE),
                        next_idx as isize,
                    )
                }
                _ if class_name == "BUTTON" => self.wm_command(control_id as usize, 0),
                _ => WndProcResult::Unhandled,
            },
            ServicesActiveDialog::PropertiesDependencies => match control_id {
                IDC_TREE_DEPENDS_ON => self.handle_dep_tree_click(true, y, rect),
                IDC_TREE_DEPENDED_BY => self.handle_dep_tree_click(false, y, rect),
                IDC_TAB_GENERAL | IDOK | IDCANCEL => self.wm_command(control_id as usize, 0),
                _ => WndProcResult::Unhandled,
            },
            ServicesActiveDialog::ControlProgress => {
                if control_id == IDCANCEL {
                    self.wm_command(IDCANCEL as usize, 0)
                } else {
                    WndProcResult::Unhandled
                }
            }
            ServicesActiveDialog::StopDependencies => {
                if control_id == IDYES || control_id == IDNO {
                    self.wm_command(control_id as usize, 0)
                } else {
                    WndProcResult::Unhandled
                }
            }
        }
    }

    pub fn wm_lbuttondblclk(&mut self, x: i32, y: i32) -> WndProcResult {
        if self.active_dialog == ServicesActiveDialog::MainConsole {
            if let Some(list) = self
                .dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_SVC_LISTVIEW && c.visible)
            {
                let rect = list.rect;
                if point_in_rect(x, y, rect) {
                    return self.handle_listview_click(x, y, rect, true);
                }
            }
        }
        self.wm_lbuttondown(x, y)
    }

    fn handle_desc_links_click(&mut self, x: i32, rect: PxRect) -> WndProcResult {
        let svc = self.current_service().clone();
        if svc.status == ServiceStatus::Stopped {
            if svc.startup_type != StartupType::Disabled {
                self.request_start_selected();
                return WndProcResult::Handled;
            }
            return WndProcResult::Handled;
        }
        let rel_x = (x - rect.x).max(0);
        let third = (rect.w / 3).max(1);
        if svc.status == ServiceStatus::Paused {
            if rel_x < third {
                self.request_stop_selected(false);
            } else if rel_x < third * 2 {
                self.request_resume_selected();
            } else {
                self.request_restart_selected();
            }
            return WndProcResult::Handled;
        }
        if svc.can_pause {
            if rel_x < third {
                self.request_stop_selected(false);
            } else if rel_x < third * 2 {
                self.request_pause_selected();
            } else {
                self.request_restart_selected();
            }
            return WndProcResult::Handled;
        }
        if svc.can_stop {
            if rel_x < rect.w / 2 {
                self.request_stop_selected(false);
            } else {
                self.request_restart_selected();
            }
            return WndProcResult::Handled;
        }
        WndProcResult::Handled
    }

    fn handle_listview_click(
        &mut self,
        x: i32,
        y: i32,
        r: PxRect,
        double_click: bool,
    ) -> WndProcResult {
        if self.list_style == ServicesListStyle::Detail && y < r.y + 22 {
            let (col_status, col_startup, col_logon) = Self::detail_column_x(r);
            let col = if x < col_status {
                ServiceSortColumn::Name
            } else if x < col_startup {
                ServiceSortColumn::Status
            } else if x < col_logon {
                ServiceSortColumn::StartupType
            } else {
                ServiceSortColumn::LogOnAs
            };
            self.sort_by_column(col);
            return WndProcResult::Handled;
        }

        let row_idx = match self.list_style {
            ServicesListStyle::Detail => {
                let row_h = 16;
                let rel_y = y - (r.y + 22);
                if rel_y < 0 {
                    return WndProcResult::Handled;
                }
                (rel_y / row_h) as usize
            }
            ServicesListStyle::List | ServicesListStyle::SmallIcons => {
                let row_h = 16;
                let rel_y = y - (r.y + 4);
                if rel_y < 0 {
                    return WndProcResult::Handled;
                }
                (rel_y / row_h) as usize
            }
            ServicesListStyle::LargeIcons => {
                let cell_w = 110;
                let cell_h = 44;
                let cols = ((r.w - 8) / cell_w).max(1);
                let col = ((x - (r.x + 4)).max(0) / cell_w).min(cols - 1);
                let row = (y - (r.y + 4)).max(0) / cell_h;
                (row * cols + col) as usize
            }
        };

        if row_idx < self.services.len() {
            if double_click {
                return self.wm_notify(IDC_SVC_LISTVIEW, NM_DBLCLK, row_idx as i32);
            }
            return self.wm_notify(IDC_SVC_LISTVIEW, LVN_ITEMCHANGED, row_idx as i32);
        }
        WndProcResult::Handled
    }

    fn handle_dep_tree_click(&mut self, upstream: bool, y: i32, r: PxRect) -> WndProcResult {
        let svc_name = self.current_service().service_name.clone();
        let nodes = if upstream {
            self.build_upstream_tree(&svc_name)
        } else {
            self.build_downstream_tree(&svc_name)
        };
        let row_h = 14;
        let rel_y = y - (r.y + 3);
        if rel_y < 0 {
            return WndProcResult::Handled;
        }
        let idx = (rel_y / row_h) as usize;
        if let Some(node) = nodes.get(idx) {
            if upstream {
                self.selected_dep_upstream = Some(idx);
            } else {
                self.selected_dep_downstream = Some(idx);
            }
            if node.has_children {
                self.toggle_dependency_node(upstream, &node.service_name);
            } else {
                self.sync_active_dialog_controls();
            }
        }
        WndProcResult::Handled
    }

    pub fn wm_timer(&mut self, _timer_id: u32) -> WndProcResult {
        if self.active_dialog == ServicesActiveDialog::ControlProgress {
            self.control_progress_pct = self.control_progress_pct.saturating_add(25).min(100);
            if self.active_control_op == Some(ControlOperation::Restart)
                && self.control_progress_pct >= 50
                && self.control_progress_pct < 100
                && self.current_service().status == ServiceStatus::StopPending
            {
                let svc_name = self.current_service().service_name.clone();
                self.record_transition(
                    &svc_name,
                    ServiceStatus::StopPending,
                    ServiceStatus::StartPending,
                    ControlOperation::Restart,
                );
                self.current_service_mut().status = ServiceStatus::StartPending;
            }
            if self.control_progress_pct >= 100 {
                self.finish_control_progress();
                let back = self.return_dialog;
                self.open_dialog(back);
            } else {
                self.sync_active_dialog_controls();
            }
            return WndProcResult::Handled;
        }
        WndProcResult::Unhandled
    }

    pub fn wm_close(&mut self) -> WndProcResult {
        if self.active_dialog == ServicesActiveDialog::MainConsole {
            self.close_requested = true;
            WndProcResult::CloseRequested
        } else {
            self.pending_edits = None;
            self.pending_stop_dependents.clear();
            self.pending_restart_after_stop = false;
            self.open_dialog(ServicesActiveDialog::MainConsole);
            WndProcResult::Handled
        }
    }

    // ------------------------------------------------------------------------
    // Service Control Operations (Start / Stop / Pause / Resume / Restart)
    // ------------------------------------------------------------------------

    fn ensure_pending_edits(&mut self) -> &mut PendingServiceEdits {
        if self.pending_edits.is_none() {
            let svc = self.current_service().clone();
            self.pending_edits = Some(PendingServiceEdits {
                display_name: svc.display_name,
                startup_type: svc.startup_type,
                start_parameters: svc.start_parameters,
                log_on: svc.log_on,
                recovery: svc.recovery,
                dirty: false,
            });
        }
        self.pending_edits.as_mut().unwrap()
    }

    pub fn set_pending_startup_type(&mut self, startup_type: StartupType) {
        let edits = self.ensure_pending_edits();
        edits.startup_type = startup_type;
        edits.dirty = true;
        self.sync_active_dialog_controls();
    }

    pub fn set_pending_display_name(&mut self, display_name: impl Into<String>) {
        let edits = self.ensure_pending_edits();
        edits.display_name = display_name.into();
        edits.dirty = true;
        self.sync_active_dialog_controls();
    }

    pub fn set_pending_start_parameters(&mut self, params: impl Into<String>) {
        let edits = self.ensure_pending_edits();
        edits.start_parameters = params.into();
        edits.dirty = true;
        self.sync_active_dialog_controls();
    }

    pub fn set_pending_logon_account(
        &mut self,
        account_name: impl Into<String>,
        password: &str,
        confirm_password: &str,
    ) -> bool {
        if password != confirm_password {
            self.last_error = "The passwords entered do not match.".to_string();
            return false;
        }
        self.last_error.clear();
        let edits = self.ensure_pending_edits();
        edits.log_on.local_system = false;
        edits.log_on.account_name = account_name.into();
        edits.dirty = true;
        self.sync_active_dialog_controls();
        true
    }

    pub fn set_pending_recovery_delays(&mut self, reset_days: u32, restart_minutes: u32) {
        let edits = self.ensure_pending_edits();
        edits.recovery.reset_fail_count_days = reset_days;
        edits.recovery.restart_delay_minutes = restart_minutes;
        edits.dirty = true;
        self.sync_active_dialog_controls();
    }

    pub fn set_pending_recovery_program(
        &mut self,
        program: impl Into<String>,
        parameters: impl Into<String>,
    ) {
        let edits = self.ensure_pending_edits();
        edits.recovery.run_program = program.into();
        edits.recovery.run_parameters = parameters.into();
        edits.dirty = true;
        self.sync_active_dialog_controls();
    }

    pub fn set_startup_type_immediate(&mut self, service_name: &str, startup_type: StartupType) -> bool {
        if let Some(idx) = self.find_service_index(service_name) {
            self.services[idx].startup_type = startup_type;
            self.sync_active_dialog_controls();
            true
        } else {
            false
        }
    }

    fn record_transition(
        &mut self,
        service_name: &str,
        from: ServiceStatus,
        to: ServiceStatus,
        op: ControlOperation,
    ) {
        if from != to {
            self.transition_log.push(ServiceStateTransition {
                service_name: service_name.to_string(),
                from,
                to,
                op,
            });
        }
    }

    fn apply_pending_edits(&mut self) {
        if let Some(mut edits) = self.pending_edits.take() {
            let svc = self.current_service_mut();
            if !edits.display_name.trim().is_empty() {
                svc.display_name = edits.display_name.clone();
            }
            svc.startup_type = edits.startup_type;
            svc.start_parameters = edits.start_parameters.clone();
            svc.log_on = edits.log_on.clone();
            svc.recovery = edits.recovery.clone();
            edits.dirty = false;
            self.pending_edits = Some(edits);
        }
    }

    pub fn request_start_selected(&mut self) -> bool {
        self.last_error.clear();
        let svc_name = self.current_service().service_name.clone();
        if self.current_service().startup_type == StartupType::Disabled {
            self.last_error = format!(
                "Error 1058: The {} service cannot be started because it is disabled.",
                self.current_service().display_name
            );
            self.sync_active_dialog_controls();
            return false;
        }
        let cur_status = self.current_service().status;
        if !matches!(cur_status, ServiceStatus::Stopped | ServiceStatus::StartPending) {
            self.last_error = format!(
                "Error 1056: An instance of the {} service is already running.",
                self.current_service().display_name
            );
            self.sync_active_dialog_controls();
            return false;
        }

        // Check upstream dependencies first; fail if any is Disabled.
        let upstream = self.upstream_dependencies(&svc_name);
        for dep_name in &upstream {
            if let Some(idx) = self.find_service_index(dep_name) {
                if self.services[idx].startup_type == StartupType::Disabled {
                    self.last_error = format!(
                        "Error 1068: The dependency service {} failed to start because it is disabled.",
                        self.services[idx].display_name
                    );
                    self.sync_active_dialog_controls();
                    return false;
                }
            }
        }

        // Start stopped upstream dependencies in reverse discovery order (deepest first).
        for dep_name in upstream.iter().rev() {
            if let Some(idx) = self.find_service_index(dep_name) {
                let prev = self.services[idx].status;
                if matches!(prev, ServiceStatus::Stopped | ServiceStatus::StartPending) {
                    self.services[idx].status = ServiceStatus::Running;
                    let dep_svc = self.services[idx].service_name.clone();
                    self.record_transition(
                        &dep_svc,
                        prev,
                        ServiceStatus::Running,
                        ControlOperation::Start,
                    );
                }
            }
        }

        self.current_service_mut().status = ServiceStatus::Running;
        self.record_transition(
            &svc_name,
            cur_status,
            ServiceStatus::Running,
            ControlOperation::Start,
        );
        self.active_control_op = Some(ControlOperation::Start);
        self.control_progress_pct = 100;
        self.status_notice.clear();
        self.sync_active_dialog_controls();
        true
    }

    pub fn request_stop_selected(&mut self, restart_after: bool) -> bool {
        self.last_error.clear();
        let svc = self.current_service().clone();
        if !svc.can_stop_now() {
            self.last_error = format!(
                "The {} service cannot be stopped.",
                svc.display_name
            );
            self.sync_active_dialog_controls();
            return false;
        }

        let active_deps = self.active_downstream_dependents(&svc.service_name);
        for dep_name in &active_deps {
            if let Some(idx) = self.find_service_index(dep_name) {
                if !self.services[idx].can_stop {
                    self.last_error = format!(
                        "Error 1051: Cannot stop {} because dependent service {} cannot be stopped.",
                        svc.display_name, self.services[idx].display_name
                    );
                    self.sync_active_dialog_controls();
                    return false;
                }
            }
        }

        if !active_deps.is_empty() {
            self.return_dialog = self.active_dialog;
            self.pending_stop_dependents = active_deps;
            self.pending_restart_after_stop = restart_after;
            self.open_dialog(ServicesActiveDialog::StopDependencies);
            return true;
        }

        let prev = svc.status;
        self.current_service_mut().status = ServiceStatus::Stopped;
        if restart_after {
            self.record_transition(
                &svc.service_name,
                prev,
                ServiceStatus::Stopped,
                ControlOperation::Restart,
            );
            self.current_service_mut().status = ServiceStatus::Running;
            self.record_transition(
                &svc.service_name,
                ServiceStatus::Stopped,
                ServiceStatus::Running,
                ControlOperation::Restart,
            );
            self.restart_count = self.restart_count.saturating_add(1);
            self.active_control_op = Some(ControlOperation::Restart);
        } else {
            self.record_transition(
                &svc.service_name,
                prev,
                ServiceStatus::Stopped,
                ControlOperation::Stop,
            );
            self.active_control_op = Some(ControlOperation::Stop);
        }
        self.control_progress_pct = 100;
        self.status_notice.clear();
        self.sync_active_dialog_controls();
        true
    }

    pub fn confirm_stop_with_dependents(&mut self) {
        let deps = std::mem::take(&mut self.pending_stop_dependents);
        let restart_after = self.pending_restart_after_stop;
        self.pending_restart_after_stop = false;
        let op = if restart_after {
            ControlOperation::Restart
        } else {
            ControlOperation::Stop
        };

        // Stop dependents first (reverse topological order).
        for dep_name in deps.iter().rev() {
            if let Some(idx) = self.find_service_index(dep_name) {
                let prev = self.services[idx].status;
                self.services[idx].status = ServiceStatus::Stopped;
                let name = self.services[idx].service_name.clone();
                self.record_transition(&name, prev, ServiceStatus::Stopped, op);
            }
        }
        let target_name = self.current_service().service_name.clone();
        let target_prev = self.current_service().status;
        self.current_service_mut().status = ServiceStatus::Stopped;
        self.record_transition(&target_name, target_prev, ServiceStatus::Stopped, op);

        if restart_after {
            self.current_service_mut().status = ServiceStatus::Running;
            self.record_transition(
                &target_name,
                ServiceStatus::Stopped,
                ServiceStatus::Running,
                ControlOperation::Restart,
            );
            for dep_name in &deps {
                if let Some(idx) = self.find_service_index(dep_name) {
                    if self.services[idx].startup_type != StartupType::Disabled {
                        self.services[idx].status = ServiceStatus::Running;
                        let name = self.services[idx].service_name.clone();
                        self.record_transition(
                            &name,
                            ServiceStatus::Stopped,
                            ServiceStatus::Running,
                            ControlOperation::Restart,
                        );
                    }
                }
            }
            self.restart_count = self.restart_count.saturating_add(1);
            self.active_control_op = Some(ControlOperation::Restart);
        } else {
            self.active_control_op = Some(ControlOperation::Stop);
        }
        self.control_progress_pct = 100;
        let back = self.return_dialog;
        self.open_dialog(back);
    }

    pub fn request_pause_selected(&mut self) -> bool {
        self.last_error.clear();
        let svc = self.current_service().clone();
        if !svc.can_pause
            || !matches!(svc.status, ServiceStatus::Running | ServiceStatus::PausePending)
        {
            self.last_error = format!(
                "The {} service does not support Pause.",
                svc.display_name
            );
            self.sync_active_dialog_controls();
            return false;
        }
        self.current_service_mut().status = ServiceStatus::Paused;
        self.record_transition(
            &svc.service_name,
            svc.status,
            ServiceStatus::Paused,
            ControlOperation::Pause,
        );
        self.active_control_op = Some(ControlOperation::Pause);
        self.control_progress_pct = 100;
        self.status_notice.clear();
        self.sync_active_dialog_controls();
        true
    }

    pub fn request_resume_selected(&mut self) -> bool {
        self.last_error.clear();
        let svc = self.current_service().clone();
        if !matches!(svc.status, ServiceStatus::Paused | ServiceStatus::StartPending) {
            return false;
        }
        self.current_service_mut().status = ServiceStatus::Running;
        self.record_transition(
            &svc.service_name,
            svc.status,
            ServiceStatus::Running,
            ControlOperation::Resume,
        );
        self.active_control_op = Some(ControlOperation::Resume);
        self.control_progress_pct = 100;
        self.status_notice.clear();
        self.sync_active_dialog_controls();
        true
    }

    pub fn request_restart_selected(&mut self) -> bool {
        self.last_error.clear();
        if !self.current_service().can_restart_now() {
            self.last_error = format!(
                "The {} service cannot be restarted.",
                self.current_service().display_name
            );
            self.sync_active_dialog_controls();
            return false;
        }
        self.request_stop_selected(true)
    }

    pub fn open_control_progress(&mut self, op: ControlOperation) {
        self.return_dialog = self.active_dialog;
        self.active_control_op = Some(op);
        self.control_progress_pct = 25;
        let svc = self.current_service().clone();
        match op {
            ControlOperation::Start if svc.can_start() => {
                self.current_service_mut().status = ServiceStatus::StartPending;
                self.record_transition(
                    &svc.service_name,
                    svc.status,
                    ServiceStatus::StartPending,
                    op,
                );
            }
            ControlOperation::Stop if svc.can_stop_now() => {
                self.current_service_mut().status = ServiceStatus::StopPending;
                self.record_transition(
                    &svc.service_name,
                    svc.status,
                    ServiceStatus::StopPending,
                    op,
                );
            }
            ControlOperation::Pause if svc.can_pause_now() => {
                self.current_service_mut().status = ServiceStatus::PausePending;
                self.record_transition(
                    &svc.service_name,
                    svc.status,
                    ServiceStatus::PausePending,
                    op,
                );
            }
            ControlOperation::Resume if svc.can_resume_now() => {
                self.current_service_mut().status = ServiceStatus::StartPending;
                self.record_transition(
                    &svc.service_name,
                    svc.status,
                    ServiceStatus::StartPending,
                    op,
                );
            }
            ControlOperation::Restart if svc.can_restart_now() => {
                self.current_service_mut().status = ServiceStatus::StopPending;
                self.record_transition(
                    &svc.service_name,
                    svc.status,
                    ServiceStatus::StopPending,
                    op,
                );
            }
            _ => {}
        }
        self.open_dialog(ServicesActiveDialog::ControlProgress);
    }

    pub fn finish_control_progress(&mut self) {
        if let Some(op) = self.active_control_op.take() {
            self.control_progress_pct = 100;
            let svc = self.current_service().clone();
            match op {
                ControlOperation::Start => {
                    let _ = self.request_start_selected();
                }
                ControlOperation::Stop => {
                    if svc.can_stop
                        && matches!(
                            svc.status,
                            ServiceStatus::Running | ServiceStatus::Paused | ServiceStatus::StopPending
                        )
                    {
                        let active_deps = self.active_downstream_dependents(&svc.service_name);
                        for dep_name in active_deps.iter().rev() {
                            if let Some(idx) = self.find_service_index(dep_name) {
                                let prev = self.services[idx].status;
                                self.services[idx].status = ServiceStatus::Stopped;
                                let name = self.services[idx].service_name.clone();
                                self.record_transition(
                                    &name,
                                    prev,
                                    ServiceStatus::Stopped,
                                    ControlOperation::Stop,
                                );
                            }
                        }
                        self.current_service_mut().status = ServiceStatus::Stopped;
                        self.record_transition(
                            &svc.service_name,
                            svc.status,
                            ServiceStatus::Stopped,
                            ControlOperation::Stop,
                        );
                    }
                }
                ControlOperation::Pause => {
                    let _ = self.request_pause_selected();
                }
                ControlOperation::Resume => {
                    let _ = self.request_resume_selected();
                }
                ControlOperation::Restart => {
                    if svc.can_stop
                        && svc.startup_type != StartupType::Disabled
                        && matches!(
                            svc.status,
                            ServiceStatus::Running
                                | ServiceStatus::Paused
                                | ServiceStatus::StopPending
                                | ServiceStatus::StartPending
                        )
                    {
                        self.current_service_mut().status = ServiceStatus::Running;
                        self.record_transition(
                            &svc.service_name,
                            svc.status,
                            ServiceStatus::Running,
                            ControlOperation::Restart,
                        );
                        self.restart_count = self.restart_count.saturating_add(1);
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // Dialog Tree Control Synchronization
    // ------------------------------------------------------------------------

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

    pub fn sync_active_dialog_controls(&mut self) {
        let svc = self.current_service().clone();
        match self.active_dialog {
            ServicesActiveDialog::MainConsole => {
                let extended = self.view_mode == ServicesViewMode::Extended;
                self.set_control_enabled(IDC_SVC_BTN_START, svc.can_start());
                self.set_control_enabled(IDC_SVC_BTN_STOP, svc.can_stop_now());
                self.set_control_enabled(IDC_SVC_BTN_PAUSE, svc.can_pause_now());
                self.set_control_enabled(IDC_SVC_BTN_RESUME, svc.can_resume_now());
                self.set_control_enabled(IDC_SVC_BTN_RESTART, svc.can_restart_now());

                self.set_control_visible(IDC_SVC_DESC_TITLE, extended);
                self.set_control_visible(IDC_SVC_DESC_LINKS, extended);
                self.set_control_visible(IDC_SVC_DESC_BODY, extended);

                self.dialog_tree
                    .set_dlg_item_text(IDC_SVC_DESC_TITLE, svc.display_name.clone());
                let links = if svc.status == ServiceStatus::Stopped {
                    if svc.startup_type == StartupType::Disabled {
                        "Service is disabled".to_string()
                    } else {
                        "Start the service".to_string()
                    }
                } else if svc.status == ServiceStatus::Paused {
                    "Stop | Resume | Restart".to_string()
                } else if svc.can_pause {
                    "Stop | Pause | Restart".to_string()
                } else if svc.can_stop {
                    "Stop | Restart".to_string()
                } else {
                    "Service cannot be stopped".to_string()
                };
                self.dialog_tree.set_dlg_item_text(IDC_SVC_DESC_LINKS, links);
                self.dialog_tree.set_dlg_item_text(
                    IDC_SVC_DESC_BODY,
                    format!("Description: {}", svc.description),
                );
                let running_count = self
                    .services
                    .iter()
                    .filter(|s| s.status == ServiceStatus::Running)
                    .count();
                let status_text = if !self.last_error.is_empty() {
                    self.last_error.clone()
                } else if !self.status_notice.is_empty() {
                    self.status_notice.clone()
                } else {
                    format!(
                        "{} service(s) ({} started) | Selected: {}",
                        self.services.len(),
                        running_count,
                        svc.display_name
                    )
                };
                self.dialog_tree
                    .set_dlg_item_text(IDC_SVC_STATUSBAR, status_text);
            }
            ServicesActiveDialog::PropertiesGeneral => {
                let edits = self.pending_edits.clone();
                let display_name = edits
                    .as_ref()
                    .map(|e| e.display_name.clone())
                    .unwrap_or_else(|| svc.display_name.clone());
                let startup_type = edits
                    .as_ref()
                    .map(|e| e.startup_type)
                    .unwrap_or(svc.startup_type);
                let start_params = edits
                    .as_ref()
                    .map(|e| e.start_parameters.clone())
                    .unwrap_or_else(|| svc.start_parameters.clone());
                let dirty = edits.as_ref().map(|e| e.dirty).unwrap_or(false);

                self.dialog_tree.title = format!("{} Properties (Local Computer)", display_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_SERVICE_NAME, svc.service_name.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_DISPLAY_NAME, display_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_DESCRIPTION, svc.description.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_PATH_TO_EXECUTABLE, svc.binary_path.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_COMBO_STARTUP_TYPE, startup_type.as_str());
                self.dialog_tree
                    .set_dlg_item_text(IDC_STATIC_CURRENT_STATUS, svc.status.as_detail_str());
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_STARTUP_PARAMETERS, start_params);

                self.set_control_enabled(IDC_BUTTON_START, svc.can_start());
                self.set_control_enabled(IDC_BUTTON_STOP, svc.can_stop_now());
                self.set_control_enabled(IDC_BUTTON_PAUSE, svc.can_pause_now());
                self.set_control_enabled(IDC_BUTTON_RESUME, svc.can_resume_now());
                self.set_control_enabled(IDC_EDIT_STARTUP_PARAMETERS, svc.can_start());
                self.set_control_enabled(IDAPPLY, dirty);
            }
            ServicesActiveDialog::PropertiesLogOn => {
                let edits = self.pending_edits.clone();
                let log_on = edits
                    .as_ref()
                    .map(|e| e.log_on.clone())
                    .unwrap_or_else(|| svc.log_on.clone());
                let dirty = edits.as_ref().map(|e| e.dirty).unwrap_or(false);

                self.dialog_tree.title = format!("{} Properties - Log On", svc.display_name);
                self.set_control_checked(IDC_RADIO_LOGONAS_SYSTEMACCOUNT, log_on.local_system);
                self.set_control_checked(IDC_RADIO_LOGONAS_THIS_ACCOUNT, !log_on.local_system);
                self.set_control_checked(
                    IDC_CHECK_SERVICE_INTERACT_WITH_DESKTOP,
                    log_on.interact_with_desktop,
                );
                self.set_control_enabled(
                    IDC_CHECK_SERVICE_INTERACT_WITH_DESKTOP,
                    log_on.local_system,
                );
                self.set_control_enabled(IDC_EDIT_ACCOUNTNAME, !log_on.local_system);
                self.set_control_enabled(IDC_BUTTON_CHOOSE_USER, !log_on.local_system);
                self.set_control_enabled(IDC_EDIT_PASSWORD, !log_on.local_system);
                self.set_control_enabled(IDC_EDIT_PASSWORD_CONFIRM, !log_on.local_system);
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_ACCOUNTNAME, log_on.account_name.clone());
                let profile_text = if log_on.hw_profile_enabled {
                    "Profile 1 (Current) - Enabled"
                } else {
                    "Profile 1 (Current) - Disabled"
                };
                self.dialog_tree
                    .set_dlg_item_text(IDC_LIST_HARDWARE_PROFILES, profile_text);
                self.set_control_enabled(IDC_BUTTON_ENABLE_HWPROFILE, !log_on.hw_profile_enabled);
                self.set_control_enabled(IDC_BUTTON_DISABLE_HWPROFILE, log_on.hw_profile_enabled);
                self.set_control_enabled(IDAPPLY, dirty);
            }
            ServicesActiveDialog::PropertiesRecovery => {
                let edits = self.pending_edits.clone();
                let rec = edits
                    .as_ref()
                    .map(|e| e.recovery.clone())
                    .unwrap_or_else(|| svc.recovery.clone());
                let dirty = edits.as_ref().map(|e| e.dirty).unwrap_or(false);

                self.dialog_tree.title = format!("{} Properties - Recovery", svc.display_name);
                self.dialog_tree
                    .set_dlg_item_text(IDC_COMBO_FIRST_ATTEMPT, rec.first_failure.as_str());
                self.dialog_tree
                    .set_dlg_item_text(IDC_COMBO_SECOND_ATTEMPT, rec.second_failure.as_str());
                self.dialog_tree.set_dlg_item_text(
                    IDC_COMBO_SUBSEQUENT_ATTEMPTS,
                    rec.subsequent_failures.as_str(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_EDIT_SERVICE_RESET_ABEND_COUNT,
                    rec.reset_fail_count_days.to_string(),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_EDIT_SERVICE_RESTART_DELAY,
                    rec.restart_delay_minutes.to_string(),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_RUNFILE_FILENAME, rec.run_program.clone());
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_RUNFILE_PARAMETERS, rec.run_parameters.clone());
                self.set_control_checked(IDC_CHECK_APPEND_ABENDNO, rec.append_fail_count);
                let run_prog_active = matches!(
                    (rec.first_failure, rec.second_failure, rec.subsequent_failures),
                    (RecoveryAction::RunProgram, _, _)
                        | (_, RecoveryAction::RunProgram, _)
                        | (_, _, RecoveryAction::RunProgram)
                );
                self.set_control_enabled(IDC_EDIT_RUNFILE_FILENAME, run_prog_active);
                self.set_control_enabled(IDC_BUTTON_BROWSE_PROGRAM, run_prog_active);
                self.set_control_enabled(IDC_EDIT_RUNFILE_PARAMETERS, run_prog_active);
                self.set_control_enabled(IDC_CHECK_APPEND_ABENDNO, run_prog_active);
                self.set_control_enabled(IDAPPLY, dirty);
            }
            ServicesActiveDialog::PropertiesDependencies => {
                self.dialog_tree.title = format!("{} Properties - Dependencies", svc.display_name);
                let upstream_all = self.upstream_dependencies(&svc.service_name);
                let downstream_all = self.downstream_dependents(&svc.service_name);
                let up_nodes = self.build_upstream_tree(&svc.service_name);
                let down_nodes = self.build_downstream_tree(&svc.service_name);

                let up_text = format_dependency_tree_text(&up_nodes);
                let down_text = format_dependency_tree_text(&down_nodes);

                self.dialog_tree
                    .set_dlg_item_text(IDC_TREE_DEPENDS_ON, up_text);
                self.dialog_tree
                    .set_dlg_item_text(IDC_TREE_DEPENDED_BY, down_text);
                self.dialog_tree.set_dlg_item_text(
                    IDC_STATIC_DEPENDENCY_SUMMARY,
                    format!(
                        "{} upstream dependency(ies), {} dependent service(s)",
                        upstream_all.len(),
                        downstream_all.len()
                    ),
                );
            }
            ServicesActiveDialog::ControlProgress => {
                let verb = self
                    .active_control_op
                    .map(|op| op.verb())
                    .unwrap_or("control");
                self.dialog_tree.set_dlg_item_text(
                    IDC_SVC_CTRL_MSG,
                    format!(
                        "Windows is attempting to {} the following service on Local Computer...",
                        verb
                    ),
                );
                self.dialog_tree
                    .set_dlg_item_text(IDC_SVC_CTRL_NAME, svc.display_name.clone());
                self.dialog_tree.set_dlg_item_text(
                    IDC_SVC_CTRL_PROGRESS,
                    format!("{}%", self.control_progress_pct),
                );
            }
            ServicesActiveDialog::StopDependencies => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_STOP_DEP_MSG,
                    format!(
                        "When you stop {}, these other services will also stop.",
                        svc.display_name
                    ),
                );
                let dep_list = self
                    .pending_stop_dependents
                    .iter()
                    .map(|name| self.display_name_for(name))
                    .collect::<Vec<_>>()
                    .join("\n");
                self.dialog_tree
                    .set_dlg_item_text(IDC_STOP_DEP_LIST, dep_list);
            }
        }
    }

    fn display_name_for(&self, service_name: &str) -> String {
        self.find_service_index(service_name)
            .map(|idx| self.services[idx].display_name.clone())
            .unwrap_or_else(|| service_name.to_string())
    }

    // ------------------------------------------------------------------------
    // RGBA32 Rendering
    // ------------------------------------------------------------------------

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, XP_DIALOG_BG_RGBA);
        let w = width as usize;
        let h = height as usize;

        match self.active_dialog {
            ServicesActiveDialog::MainConsole => {
                if self.view_mode == ServicesViewMode::Extended {
                    if let (Some(title), Some(links), Some(body)) = (
                        self.dialog_tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_SVC_DESC_TITLE),
                        self.dialog_tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_SVC_DESC_LINKS),
                        self.dialog_tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_SVC_DESC_BODY),
                    ) {
                        let pane = PxRect {
                            x: title.rect.x - 2,
                            y: title.rect.y - 2,
                            w: title.rect.w + 4,
                            h: (body.rect.y + body.rect.h - title.rect.y + 4).max(0),
                        };
                        fill_rect(&mut buf, w, h, pane, [0xF7, 0xF9, 0xFD, 0xFF]);
                        stroke_rect(&mut buf, w, h, pane, [0xA0, 0xB4, 0xCC, 0xFF]);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            title.rect.x + 2,
                            title.rect.y + 2,
                            &title.text,
                            [0x15, 0x3D, 0x7A, 0xFF],
                            TextStyle::regular(11.0),
                            title.rect.x + title.rect.w - 2,
                        );
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            links.rect.x + 2,
                            links.rect.y + 2,
                            &links.text,
                            [0x00, 0x4E, 0x98, 0xFF],
                            TextStyle::regular(10.0),
                            links.rect.x + links.rect.w - 2,
                        );
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            body.rect.x + 2,
                            body.rect.y + 2,
                            &body.text,
                            [0x22, 0x22, 0x22, 0xFF],
                            TextStyle::regular(10.0),
                            body.rect.x + body.rect.w - 2,
                        );
                    }
                }

                if let Some(list) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_SVC_LISTVIEW)
                {
                    self.render_listview_main(&mut buf, w, h, list.rect);
                }
            }
            ServicesActiveDialog::PropertiesGeneral => {
                if let Some(st) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_STATIC_CURRENT_STATUS)
                {
                    let dot_color = service_status_color(
                        self.current_service().status,
                        self.current_service().startup_type,
                    );
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: st.rect.x - 10,
                            y: st.rect.y + 3,
                            w: 7,
                            h: 7,
                        },
                        dot_color,
                    );
                }

                if let Some(combo) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_COMBO_STARTUP_TYPE)
                {
                    let r = PxRect {
                        x: combo.rect.x,
                        y: combo.rect.y,
                        w: combo.rect.w,
                        h: 20,
                    };
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    stroke_rect(&mut buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
                    let btn = PxRect {
                        x: r.x + r.w - 17,
                        y: r.y + 1,
                        w: 16,
                        h: r.h - 2,
                    };
                    fill_rect(&mut buf, w, h, btn, [0xD4, 0xE2, 0xF4, 0xFF]);
                    stroke_rect(&mut buf, w, h, btn, [0x7F, 0x9D, 0xB9, 0xFF]);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 5,
                        r.y + 4,
                        &combo.text,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        btn.x - 2,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        btn.x + 4,
                        btn.y + 3,
                        "v",
                        [0x20, 0x38, 0x64, 0xFF],
                        TextStyle::regular(10.0),
                        btn.x + btn.w,
                    );

                    if self.startup_dropdown_open {
                        let selected = self
                            .pending_edits
                            .as_ref()
                            .map(|e| e.startup_type)
                            .unwrap_or_else(|| self.current_service().startup_type);
                        let drop_rect = PxRect {
                            x: r.x,
                            y: r.y + 20,
                            w: r.w,
                            h: 52,
                        };
                        fill_rect(&mut buf, w, h, drop_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
                        stroke_rect(&mut buf, w, h, drop_rect, [0x50, 0x6A, 0x8A, 0xFF]);
                        for (idx, st_opt) in [
                            StartupType::Automatic,
                            StartupType::Manual,
                            StartupType::Disabled,
                        ]
                        .iter()
                        .enumerate()
                        {
                            let iy = drop_rect.y + 2 + (idx as i32) * 16;
                            let is_sel = *st_opt == selected;
                            let fg = if is_sel {
                                fill_rect(
                                    &mut buf,
                                    w,
                                    h,
                                    PxRect {
                                        x: drop_rect.x + 1,
                                        y: iy,
                                        w: (drop_rect.w - 2).max(0),
                                        h: 16,
                                    },
                                    [0x31, 0x6A, 0xC5, 0xFF],
                                );
                                [0xFF, 0xFF, 0xFF, 0xFF]
                            } else {
                                [0x00, 0x00, 0x00, 0xFF]
                            };
                            draw_text_rgba32(
                                &mut buf,
                                w,
                                drop_rect.x + 6,
                                iy + 2,
                                st_opt.as_str(),
                                fg,
                                TextStyle::regular(11.0),
                                drop_rect.x + drop_rect.w - 4,
                            );
                        }
                    }
                }
            }
            ServicesActiveDialog::PropertiesDependencies => {
                let svc_name = self.current_service().service_name.clone();
                if let Some(tree_up) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_TREE_DEPENDS_ON)
                {
                    let nodes = self.build_upstream_tree(&svc_name);
                    render_dependency_tree(
                        &mut buf,
                        w,
                        h,
                        tree_up.rect,
                        &nodes,
                        self.selected_dep_upstream,
                    );
                }
                if let Some(tree_down) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_TREE_DEPENDED_BY)
                {
                    let nodes = self.build_downstream_tree(&svc_name);
                    render_dependency_tree(
                        &mut buf,
                        w,
                        h,
                        tree_down.rect,
                        &nodes,
                        self.selected_dep_downstream,
                    );
                }
            }
            ServicesActiveDialog::StopDependencies => {
                if let Some(list) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_STOP_DEP_LIST)
                {
                    let r = list.rect;
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    stroke_rect(&mut buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
                    let row_h = 15;
                    for (idx, dep_name) in self.pending_stop_dependents.iter().enumerate() {
                        let ry = r.y + 4 + (idx as i32) * row_h;
                        if ry + row_h > r.y + r.h - 2 {
                            break;
                        }
                        let label = self.display_name_for(dep_name);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 6,
                            ry,
                            &label,
                            [0x00, 0x00, 0x00, 0xFF],
                            TextStyle::regular(11.0),
                            r.x + r.w - 6,
                        );
                    }
                }
            }
            ServicesActiveDialog::ControlProgress => {
                if let Some(bar) = self
                    .dialog_tree
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_SVC_CTRL_PROGRESS)
                {
                    fill_rect(&mut buf, w, h, bar.rect, [0xFF, 0xFF, 0xFF, 0xFF]);
                    stroke_rect(&mut buf, w, h, bar.rect, [0x68, 0x7A, 0x90, 0xFF]);
                    let inner_w = (bar.rect.w - 4).max(0);
                    let fill_w = (inner_w * (self.control_progress_pct as i32)) / 100;
                    let mut seg_x = bar.rect.x + 2;
                    let seg_end = bar.rect.x + 2 + fill_w;
                    while seg_x < seg_end {
                        let sw = (seg_end - seg_x).min(8);
                        fill_rect(
                            &mut buf,
                            w,
                            h,
                            PxRect {
                                x: seg_x,
                                y: bar.rect.y + 2,
                                w: sw,
                                h: (bar.rect.h - 4).max(0),
                            },
                            [0x28, 0xB4, 0x46, 0xFF],
                        );
                        seg_x += 10;
                    }
                }
            }
            _ => {}
        }

        buf
    }

    fn detail_column_x(r: PxRect) -> (i32, i32, i32) {
        if r.w < 360 {
            let col_status = r.x + (r.w * 36 / 100).max(80);
            let col_startup = col_status + (r.w * 14 / 100).max(40);
            let col_logon = col_startup + (r.w * 22 / 100).max(60);
            return (col_status, col_startup, col_logon);
        }
        let status_w = (r.w * 12 / 100).max(52);
        let startup_w = (r.w * 20 / 100).max(86);
        let logon_w = (r.w * 32 / 100).max(128);
        let name_w = (r.w - status_w - startup_w - logon_w).max(100);
        let col_status = r.x + name_w;
        let col_startup = col_status + status_w;
        let col_logon = col_startup + startup_w;
        (col_status, col_startup, col_logon)
    }

    fn render_listview_main(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        stroke_rect(buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);

        match self.list_style {
            ServicesListStyle::Detail => {
                let header_rect = PxRect {
                    x: r.x + 2,
                    y: r.y + 2,
                    w: (r.w - 4).max(0),
                    h: 18,
                };
                fill_rect(buf, w, h, header_rect, [0xE4, 0xE2, 0xD8, 0xFF]);
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 2,
                        y: r.y + 20,
                        w: (r.w - 4).max(0),
                        h: 1,
                    },
                    [0xB5, 0xB2, 0xA6, 0xFF],
                );
                let col_name = r.x + 16;
                let (col_status, col_startup, col_logon) = Self::detail_column_x(r);

                for divider_x in [col_status - 4, col_startup - 4, col_logon - 4] {
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: divider_x,
                            y: r.y + 3,
                            w: 1,
                            h: 16,
                        },
                        [0xB5, 0xB2, 0xA6, 0xFF],
                    );
                }

                let sort_suffix = if self.sort_ascending { " ^" } else { " v" };
                let name_hdr = if self.sort_column == ServiceSortColumn::Name {
                    format!("Name{sort_suffix}")
                } else {
                    "Name".to_string()
                };
                let status_hdr = if self.sort_column == ServiceSortColumn::Status {
                    format!("Status{sort_suffix}")
                } else {
                    "Status".to_string()
                };
                let startup_hdr = if self.sort_column == ServiceSortColumn::StartupType {
                    format!("Startup Type{sort_suffix}")
                } else {
                    "Startup Type".to_string()
                };
                let logon_hdr = if self.sort_column == ServiceSortColumn::LogOnAs {
                    format!("Log On As{sort_suffix}")
                } else {
                    "Log On As".to_string()
                };

                draw_text_rgba32(
                    buf,
                    w,
                    r.x + 6,
                    r.y + 5,
                    &name_hdr,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    col_status - 6,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    col_status,
                    r.y + 5,
                    &status_hdr,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    col_startup - 6,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    col_startup,
                    r.y + 5,
                    &startup_hdr,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    col_logon - 6,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    col_logon,
                    r.y + 5,
                    &logon_hdr,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    r.x + r.w - 4,
                );

                let row_h = 16;
                let max_rows = ((r.h - 22) / row_h).max(0) as usize;
                for (idx, svc) in self.services.iter().take(max_rows).enumerate() {
                    let ry = r.y + 22 + (idx as i32) * row_h;
                    let selected = idx == self.selected_index;
                    let fg = if selected {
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
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        [0x00, 0x00, 0x00, 0xFF]
                    };
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 6,
                            y: ry + 5,
                            w: 6,
                            h: 6,
                        },
                        service_status_color(svc.status, svc.startup_type),
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        col_name,
                        ry + 2,
                        &svc.display_name,
                        fg,
                        TextStyle::regular(11.0),
                        col_status - 4,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        col_status,
                        ry + 2,
                        svc.status.as_column_str(),
                        fg,
                        TextStyle::regular(11.0),
                        col_startup - 4,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        col_startup,
                        ry + 2,
                        svc.startup_type.as_str(),
                        fg,
                        TextStyle::regular(11.0),
                        col_logon - 4,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        col_logon,
                        ry + 2,
                        svc.log_on.display_account(),
                        fg,
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
            }
            ServicesListStyle::List | ServicesListStyle::SmallIcons => {
                let row_h = 16;
                let max_rows = ((r.h - 6) / row_h).max(0) as usize;
                for (idx, svc) in self.services.iter().take(max_rows).enumerate() {
                    let ry = r.y + 4 + (idx as i32) * row_h;
                    let selected = idx == self.selected_index;
                    let fg = if selected {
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
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        [0x00, 0x00, 0x00, 0xFF]
                    };
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 6,
                            y: ry + 4,
                            w: 8,
                            h: 8,
                        },
                        service_status_color(svc.status, svc.startup_type),
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x + 18,
                        ry + 2,
                        &svc.display_name,
                        fg,
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
            }
            ServicesListStyle::LargeIcons => {
                let cell_w = 110;
                let cell_h = 44;
                let cols = ((r.w - 8) / cell_w).max(1) as usize;
                let max_rows = ((r.h - 8) / cell_h).max(1) as usize;
                for (idx, svc) in self.services.iter().take(cols * max_rows).enumerate() {
                    let col = (idx % cols) as i32;
                    let row = (idx / cols) as i32;
                    let cx = r.x + 4 + col * cell_w;
                    let cy = r.y + 4 + row * cell_h;
                    let selected = idx == self.selected_index;
                    let fg = if selected {
                        fill_rect(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: cx,
                                y: cy,
                                w: cell_w - 4,
                                h: cell_h - 4,
                            },
                            [0x31, 0x6A, 0xC5, 0xFF],
                        );
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        [0x00, 0x00, 0x00, 0xFF]
                    };
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: cx + cell_w / 2 - 10,
                            y: cy + 4,
                            w: 18,
                            h: 18,
                        },
                        service_status_color(svc.status, svc.startup_type),
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        cx + 4,
                        cy + 25,
                        &svc.display_name,
                        fg,
                        TextStyle::regular(10.0),
                        cx + cell_w - 6,
                    );
                }
            }
        }
    }
}

fn point_in_rect(x: i32, y: i32, r: PxRect) -> bool {
    x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h
}

fn recovery_to_combo_index(act: RecoveryAction) -> usize {
    match act {
        RecoveryAction::TakeNoAction => 0,
        RecoveryAction::RestartService => 1,
        RecoveryAction::RunProgram => 2,
        RecoveryAction::RestartComputer => 3,
    }
}

fn format_dependency_tree_text(nodes: &[DependencyTreeNode]) -> String {
    if nodes.is_empty() {
        return "<No Dependencies>".to_string();
    }
    nodes
        .iter()
        .map(|node| {
            let indent = "  ".repeat(node.depth);
            let glyph = if node.has_children {
                if node.expanded { "[-] " } else { "[+] " }
            } else {
                "    "
            };
            format!(
                "{}{}{} ({})",
                indent,
                glyph,
                node.display_name,
                node.status.as_detail_str()
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn service_status_color(status: ServiceStatus, startup: StartupType) -> [u8; 4] {
    match status {
        ServiceStatus::Running => [0x28, 0x9E, 0x42, 0xFF],
        ServiceStatus::StartPending | ServiceStatus::StopPending | ServiceStatus::PausePending => {
            [0x33, 0x7A, 0xB7, 0xFF]
        }
        ServiceStatus::Paused => [0xD9, 0x9B, 0x1E, 0xFF],
        ServiceStatus::Stopped => {
            if startup == StartupType::Disabled {
                [0xC0, 0x39, 0x2B, 0xFF]
            } else {
                [0x88, 0x88, 0x88, 0xFF]
            }
        }
    }
}

fn render_dependency_tree(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    nodes: &[DependencyTreeNode],
    selected: Option<usize>,
) {
    fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
    stroke_rect(buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
    if nodes.is_empty() {
        draw_text_rgba32(
            buf,
            w,
            r.x + 6,
            r.y + 6,
            "<No Dependencies>",
            [0x66, 0x66, 0x66, 0xFF],
            TextStyle::regular(11.0),
            r.x + r.w - 6,
        );
        return;
    }

    let row_h = 14;
    let max_rows = ((r.h - 6) / row_h).max(0) as usize;
    for (idx, node) in nodes.iter().take(max_rows).enumerate() {
        let ry = r.y + 3 + (idx as i32) * row_h;
        let indent_px = (node.depth as i32) * 16;
        let gx = r.x + 6 + indent_px;
        let mid_y = ry + row_h / 2;

        // Tree connector line from parent level
        if node.depth > 0 {
            let parent_x = gx - 12;
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: parent_x,
                    y: ry,
                    w: 1,
                    h: if node.is_last_sibling { row_h / 2 + 1 } else { row_h },
                },
                [0x99, 0x99, 0x99, 0xFF],
            );
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: parent_x,
                    y: mid_y,
                    w: 10,
                    h: 1,
                },
                [0x99, 0x99, 0x99, 0xFF],
            );
        }

        // Expand/collapse [+] / [-] box
        if node.has_children {
            let box_rect = PxRect {
                x: gx,
                y: mid_y - 4,
                w: 9,
                h: 9,
            };
            fill_rect(buf, w, h, box_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect(buf, w, h, box_rect, [0x66, 0x66, 0x66, 0xFF]);
            // Minus bar
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: gx + 2,
                    y: mid_y,
                    w: 5,
                    h: 1,
                },
                [0x22, 0x22, 0x22, 0xFF],
            );
            if !node.expanded {
                // Vertical bar for plus
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: gx + 4,
                        y: mid_y - 2,
                        w: 1,
                        h: 5,
                    },
                    [0x22, 0x22, 0x22, 0xFF],
                );
            }
        }

        let is_sel = selected == Some(idx);
        let text_x = gx + 20;
        let fg = if is_sel {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: text_x - 2,
                    y: ry,
                    w: (r.x + r.w - text_x).max(0),
                    h: row_h,
                },
                [0x31, 0x6A, 0xC5, 0xFF],
            );
            [0xFF, 0xFF, 0xFF, 0xFF]
        } else {
            [0x00, 0x00, 0x00, 0xFF]
        };

        // Status indicator square
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: gx + 12,
                y: ry + 4,
                w: 6,
                h: 6,
            },
            service_status_color(node.status, node.startup_type),
        );

        let label = format!("{} [{}]", node.display_name, node.status.as_detail_str());
        draw_text_rgba32(
            buf,
            w,
            text_x,
            ry + 1,
            &label,
            fg,
            TextStyle::regular(10.0),
            r.x + r.w - 4,
        );
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, rgba);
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
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, rgba);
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

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            let off = (row + x) * 4;
            if off + 4 <= buf.len() {
                buf[off..off + 4].copy_from_slice(&rgba);
            }
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_counts_and_metadata_match_services_msc() {
        assert_eq!(PE_FILE_NAME, "services.msc");
        assert_eq!(PE_SNAPIN_DLL, "filemgmt.dll");
        assert_eq!(SERVICES_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(SERVICES_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_SERVICES.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_SERVICES_CONSOLE.controls.len(), 13);
        assert_eq!(DLG_PROPPAGE_SERVICE_GENERAL.controls.len(), 24);
        assert_eq!(DLG_PROPPAGE_SERVICE_LOGON.controls.len(), 18);
        assert_eq!(DLG_PROPPAGE_SERVICE_RECOVERY.controls.len(), 24);
        assert_eq!(DLG_PROPPAGE_SERVICE_DEPENDENCY.controls.len(), 9);
        assert_eq!(DLG_SERVICE_CONTROL_PROGRESS.controls.len(), 4);
        assert_eq!(DLG_SERVICE_STOP_DEPENDENCIES.controls.len(), 5);

        assert_eq!(MENU_SERVICES_MAIN.len(), 4);
        assert_eq!(MENU_ACTION_ITEMS.len(), 10);
        assert_eq!(MENU_VIEW_ITEMS.len(), 9);
        assert_eq!(MENU_SERVICE_CONTEXT.len(), 9);
    }

    #[test]
    fn hwnd_creation_order_matches_dlgtemplate_for_every_dialog() {
        for spec in SERVICES_DIALOGS {
            let tree = RecompDialogTree::from_spec(spec, 0x0002_0000, DialogBaseUnits::MS_SHELL_DLG_8);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (child, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(child.hwnd, 0x0002_0000 + 1 + idx as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn start_stop_pause_resume_restart_live_dispatch() {
        let mut msc = ServicesMscRecomp::new();
        assert!(msc.select_service_by_name("Schedule"));
        assert_eq!(msc.current_service().status, ServiceStatus::Running);

        // Pause via WM_COMMAND
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_SVC_BTN_PAUSE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().status, ServiceStatus::Paused);

        // Resume via WM_COMMAND
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_SVC_BTN_RESUME as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().status, ServiceStatus::Running);

        // Stop via WM_COMMAND
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_SVC_BTN_STOP as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().status, ServiceStatus::Stopped);

        // Start via Ctrl+S accelerator
        assert_eq!(
            msc.dispatch_accel(FVIRTKEY | FCONTROL, b'S' as u16),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().status, ServiceStatus::Running);

        // Restart via Ctrl+R accelerator
        assert_eq!(
            msc.dispatch_accel(FVIRTKEY | FCONTROL, b'R' as u16),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().status, ServiceStatus::Running);
        assert_eq!(msc.restart_count, 1);
    }

    #[test]
    fn startup_type_auto_manual_disabled_and_disabled_start_rejection() {
        let mut msc = ServicesMscRecomp::new();
        assert!(msc.select_service_by_name("Themes"));

        // Stop Themes first
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDM_SVC_STOP as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().status, ServiceStatus::Stopped);

        // Open Properties via Alt+Enter accelerator
        assert_eq!(
            msc.dispatch_accel(FVIRTKEY | FALT, VK_RETURN),
            WndProcResult::Handled
        );
        assert_eq!(msc.active_dialog, ServicesActiveDialog::PropertiesGeneral);

        // Change Startup Type to Disabled (index 2) via CBN_SELCHANGE
        assert_eq!(
            msc.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_COMBO_STARTUP_TYPE as u16, CBN_SELCHANGE),
                2,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.dialog_tree.get_dlg_item_text(IDC_COMBO_STARTUP_TYPE),
            Some("Disabled")
        );

        // Commit via IDOK
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.active_dialog, ServicesActiveDialog::MainConsole);
        assert_eq!(msc.current_service().startup_type, StartupType::Disabled);

        // Starting a Disabled service must fail with Error 1058
        assert!(!msc.request_start_selected());
        assert!(msc.last_error.contains("1058"));
        assert_eq!(msc.current_service().status, ServiceStatus::Stopped);

        // Change to Manual, then start succeeds
        assert!(msc.set_startup_type_immediate("Themes", StartupType::Manual));
        assert!(msc.request_start_selected());
        assert_eq!(msc.current_service().status, ServiceStatus::Running);
    }

    #[test]
    fn dependency_tree_and_cascading_stop_confirmation() {
        let mut msc = ServicesMscRecomp::new();
        assert!(msc.select_service_by_name("LanmanWorkstation"));

        // Verify upstream and downstream dependencies
        let upstream = msc.upstream_dependencies("LanmanWorkstation");
        assert!(upstream.iter().any(|s| s == "RpcSs"));
        assert!(upstream.iter().any(|s| s == "Tcpip"));

        let downstream = msc.downstream_dependents("LanmanWorkstation");
        assert!(downstream.iter().any(|s| s == "Browser"));
        assert!(downstream.iter().any(|s| s == "Netlogon"));

        // Open Properties -> Dependencies tab and verify text populated
        msc.open_dialog(ServicesActiveDialog::PropertiesDependencies);
        let up_text = msc
            .dialog_tree
            .get_dlg_item_text(IDC_TREE_DEPENDS_ON)
            .unwrap();
        assert!(up_text.contains("Remote Procedure Call (RPC)"));
        assert!(up_text.contains("TCP/IP Protocol Driver"));
        let down_text = msc
            .dialog_tree
            .get_dlg_item_text(IDC_TREE_DEPENDED_BY)
            .unwrap();
        assert!(down_text.contains("Computer Browser"));

        // Return to console and stop LanmanWorkstation -> prompts StopDependencies because Browser is running
        msc.open_dialog(ServicesActiveDialog::MainConsole);
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_SVC_BTN_STOP as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.active_dialog, ServicesActiveDialog::StopDependencies);
        assert!(msc.pending_stop_dependents.iter().any(|s| s == "Browser"));

        // Confirm IDYES -> both Browser and LanmanWorkstation stop
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDYES as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.active_dialog, ServicesActiveDialog::MainConsole);
        assert_eq!(msc.current_service().status, ServiceStatus::Stopped);
        let browser_idx = msc.find_service_index("Browser").unwrap();
        assert_eq!(msc.services[browser_idx].status, ServiceStatus::Stopped);

        // Starting Browser automatically starts LanmanWorkstation first
        assert!(msc.select_service_by_name("Browser"));
        assert!(msc.request_start_selected());
        assert_eq!(msc.current_service().status, ServiceStatus::Running);
        let wksta_idx = msc.find_service_index("LanmanWorkstation").unwrap();
        assert_eq!(msc.services[wksta_idx].status, ServiceStatus::Running);
    }

    #[test]
    fn logon_recovery_and_control_progress_dispatch() {
        let mut msc = ServicesMscRecomp::new();
        assert!(msc.select_service_by_name("Spooler"));
        msc.open_dialog(ServicesActiveDialog::PropertiesGeneral);

        // Switch to Log On tab and select This Account
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_TAB_LOGON as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.active_dialog, ServicesActiveDialog::PropertiesLogOn);
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_RADIO_LOGONAS_THIS_ACCOUNT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDAPPLY as usize, 0),
            WndProcResult::Handled
        );
        assert!(!msc.current_service().log_on.local_system);

        // Switch to General -> Recovery tab and change first failure to Run a Program
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_TAB_GENERAL as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_TAB_RECOVERY as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_COMBO_FIRST_ATTEMPT as u16, CBN_SELCHANGE),
                2,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.current_service().recovery.first_failure,
            RecoveryAction::RunProgram
        );

        // Control Progress dialog ticks via WM_TIMER and completes
        msc.open_control_progress(ControlOperation::Restart);
        assert_eq!(msc.active_dialog, ServicesActiveDialog::ControlProgress);
        for _ in 0..3 {
            assert_eq!(msc.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        }
        assert_eq!(msc.active_dialog, ServicesActiveDialog::MainConsole);
        assert_eq!(msc.restart_count, 1);
    }

    #[test]
    fn wm_notify_wm_size_and_render_rgba32() {
        let mut msc = ServicesMscRecomp::new();

        // Select row 4 via WM_NOTIFY LVN_ITEMCHANGED
        assert_eq!(
            msc.wnd_proc(
                WM_NOTIFY,
                IDC_SVC_LISTVIEW as usize,
                make_notify_lparam(LVN_ITEMCHANGED, 4),
            ),
            WndProcResult::Handled
        );
        assert_eq!(msc.selected_index, 4);

        // Switch to Standard view via TCN_SELCHANGE
        assert_eq!(
            msc.wnd_proc(
                WM_NOTIFY,
                IDC_SVC_VIEW_TABS as usize,
                make_notify_lparam(TCN_SELCHANGE, 1),
            ),
            WndProcResult::Handled
        );
        assert_eq!(msc.view_mode, ServicesViewMode::Standard);

        // Switch back to Extended view via menu command and resize
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDM_VIEW_EXTENDED as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.wnd_proc(WM_SIZE, 0, make_lparam(720, 460)),
            WndProcResult::Handled
        );
        assert_eq!(msc.dialog_tree.client_size.w, 720);
        assert_eq!(msc.dialog_tree.client_size.h, 460);

        let frame = msc.render_rgba32(720, 460);
        assert_eq!(frame.len(), 720 * 460 * 4);
        assert!(frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        // Double-click row opens PropertiesGeneral and renders cleanly
        assert_eq!(
            msc.wnd_proc(
                WM_NOTIFY,
                IDC_SVC_LISTVIEW as usize,
                make_notify_lparam(NM_DBLCLK, 4),
            ),
            WndProcResult::Handled
        );
        assert_eq!(msc.active_dialog, ServicesActiveDialog::PropertiesGeneral);
        let prop_frame = msc.render_rgba32(420, 380);
        assert_eq!(prop_frame.len(), 420 * 380 * 4);
        assert!(prop_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        // Refresh accelerator increments refresh_count
        assert_eq!(
            msc.dispatch_accel(FVIRTKEY, VK_F5),
            WndProcResult::Handled
        );
        assert_eq!(msc.refresh_count, 1);
    }

    #[test]
    fn live_pending_state_transitions_and_audit_log() {
        let mut msc = ServicesMscRecomp::new();
        assert!(msc.select_service_by_name("Schedule"));

        // Restart through ControlProgress steps StopPending -> StartPending -> Running
        msc.open_control_progress(ControlOperation::Restart);
        assert_eq!(msc.current_service().status, ServiceStatus::StopPending);
        assert_eq!(msc.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        assert_eq!(msc.current_service().status, ServiceStatus::StartPending);
        let mid_frame = msc.render_rgba32(420, 160);
        assert_eq!(mid_frame.len(), 420 * 160 * 4);
        assert_eq!(msc.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        assert_eq!(msc.current_service().status, ServiceStatus::StartPending);
        assert_eq!(msc.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        assert_eq!(msc.active_dialog, ServicesActiveDialog::MainConsole);
        assert_eq!(msc.current_service().status, ServiceStatus::Running);
        assert_eq!(msc.restart_count, 1);

        // Pause -> PausePending -> Paused, then Resume -> StartPending -> Running
        msc.open_control_progress(ControlOperation::Pause);
        assert_eq!(msc.current_service().status, ServiceStatus::PausePending);
        for _ in 0..3 {
            assert_eq!(msc.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        }
        assert_eq!(msc.current_service().status, ServiceStatus::Paused);

        msc.open_control_progress(ControlOperation::Resume);
        assert_eq!(msc.current_service().status, ServiceStatus::StartPending);
        for _ in 0..3 {
            assert_eq!(msc.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        }
        assert_eq!(msc.current_service().status, ServiceStatus::Running);

        // Starting an already-running service fails with Error 1056
        assert!(!msc.request_start_selected());
        assert!(msc.last_error.contains("1056"));

        // Stop -> StopPending -> Stopped, then Start -> StartPending -> Running
        msc.open_control_progress(ControlOperation::Stop);
        assert_eq!(msc.current_service().status, ServiceStatus::StopPending);
        for _ in 0..3 {
            assert_eq!(msc.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        }
        assert_eq!(msc.current_service().status, ServiceStatus::Stopped);

        msc.open_control_progress(ControlOperation::Start);
        assert_eq!(msc.current_service().status, ServiceStatus::StartPending);
        for _ in 0..3 {
            assert_eq!(msc.wnd_proc(WM_TIMER, 1, 0), WndProcResult::Handled);
        }
        assert_eq!(msc.current_service().status, ServiceStatus::Running);
        assert!(msc.transition_log.len() >= 10);

        // Disabled upstream dependency blocks start with Error 1068
        assert!(msc.select_service_by_name("Dhcp"));
        assert!(msc.request_stop_selected(false));
        assert!(msc.set_startup_type_immediate("Tcpip", StartupType::Disabled));
        assert!(!msc.request_start_selected());
        assert!(msc.last_error.contains("1068"));
    }

    #[test]
    fn startup_type_dropdown_mouse_and_keyboard_dialog_flow() {
        let mut msc = ServicesMscRecomp::new();
        assert!(msc.select_service_by_name("Themes"));
        msc.open_dialog(ServicesActiveDialog::PropertiesGeneral);

        // While Running, Start Parameters edit box is disabled
        let params_enabled_running = msc
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_EDIT_STARTUP_PARAMETERS)
            .unwrap()
            .enabled;
        assert!(!params_enabled_running);

        let closed_frame = msc.render_rgba32(420, 380);

        // Click Startup Type combobox to open dropdown
        let combo_rect = msc
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_COMBO_STARTUP_TYPE)
            .unwrap()
            .rect;
        assert_eq!(
            msc.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((combo_rect.x + 10) as u16, (combo_rect.y + 8) as u16),
            ),
            WndProcResult::Handled
        );
        assert!(msc.startup_dropdown_open);

        let open_frame = msc.render_rgba32(420, 380);
        assert_ne!(closed_frame, open_frame);

        // Click the 3rd option (Disabled) inside the dropdown popup
        assert_eq!(
            msc.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((combo_rect.x + 12) as u16, (combo_rect.y + 20 + 38) as u16),
            ),
            WndProcResult::Handled
        );
        assert!(!msc.startup_dropdown_open);
        assert_eq!(
            msc.dialog_tree.get_dlg_item_text(IDC_COMBO_STARTUP_TYPE),
            Some("Disabled")
        );
        assert!(
            msc.dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == IDAPPLY)
                .unwrap()
                .enabled
        );

        // Apply commits Startup Type and clears dirty flag
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDAPPLY as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().startup_type, StartupType::Disabled);
        assert!(
            !msc.dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == IDAPPLY)
                .unwrap()
                .enabled
        );

        // Reopen dropdown via BN_CLICKED, navigate with VK_UP to Manual, cancel discards
        assert_eq!(
            msc.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_COMBO_STARTUP_TYPE as u16, BN_CLICKED),
                0,
            ),
            WndProcResult::Handled
        );
        assert!(msc.startup_dropdown_open);
        assert_eq!(
            msc.wnd_proc(WM_KEYDOWN, VK_UP as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.dialog_tree.get_dlg_item_text(IDC_COMBO_STARTUP_TYPE),
            Some("Manual")
        );
        assert_eq!(
            msc.wnd_proc(WM_KEYDOWN, VK_ESCAPE as usize, 0),
            WndProcResult::Handled
        );
        assert!(!msc.startup_dropdown_open);
        assert_eq!(
            msc.wnd_proc(WM_KEYDOWN, VK_ESCAPE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.active_dialog, ServicesActiveDialog::MainConsole);
        assert_eq!(msc.current_service().startup_type, StartupType::Disabled);
    }

    #[test]
    fn hierarchical_dependency_tree_expand_collapse_and_render() {
        let mut msc = ServicesMscRecomp::new();
        assert!(msc.select_service_by_name("Browser"));
        msc.open_dialog(ServicesActiveDialog::PropertiesDependencies);

        // Browser depends on LanmanWorkstation (which depends on RpcSs, Tcpip) and LanmanServer (RpcSs)
        let up_expanded = msc.build_upstream_tree("Browser");
        assert_eq!(up_expanded.len(), 5);
        assert_eq!(up_expanded[0].service_name, "LanmanWorkstation");
        assert_eq!(up_expanded[0].depth, 0);
        assert!(up_expanded[0].has_children);
        assert!(up_expanded[0].expanded);
        assert_eq!(up_expanded[1].depth, 1);

        let expanded_frame = msc.render_rgba32(420, 380);
        assert_eq!(expanded_frame.len(), 420 * 380 * 4);

        // Click first node in IDC_TREE_DEPENDS_ON to collapse LanmanWorkstation
        let tree_rect = msc
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_TREE_DEPENDS_ON)
            .unwrap()
            .rect;
        assert_eq!(
            msc.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((tree_rect.x + 12) as u16, (tree_rect.y + 8) as u16),
            ),
            WndProcResult::Handled
        );
        let up_collapsed = msc.build_upstream_tree("Browser");
        assert_eq!(up_collapsed.len(), 3);
        assert!(!up_collapsed[0].expanded);
        let up_text = msc
            .dialog_tree
            .get_dlg_item_text(IDC_TREE_DEPENDS_ON)
            .unwrap();
        assert!(up_text.contains("[+] Workstation"));

        let collapsed_frame = msc.render_rgba32(420, 380);
        assert_ne!(expanded_frame, collapsed_frame);

        // Downstream tree for Tcpip has 2 levels (LanmanWorkstation -> Browser, Netlogon, Messenger)
        let down_tcpip = msc.build_downstream_tree("Tcpip");
        assert!(down_tcpip.iter().any(|n| n.service_name == "LanmanWorkstation" && n.depth == 0 && n.has_children));
        assert!(down_tcpip.iter().any(|n| n.service_name == "Browser" && n.depth == 1));
    }

    #[test]
    fn interactive_mouse_keyboard_sorting_export_and_view_styles() {
        let mut msc = ServicesMscRecomp::new();
        assert_eq!(msc.wnd_proc(WM_SIZE, 0, make_lparam(720, 460)), WndProcResult::Handled);

        // Keyboard navigation in MainConsole
        assert_eq!(msc.wnd_proc(WM_KEYDOWN, VK_DOWN as usize, 0), WndProcResult::Handled);
        assert_eq!(msc.selected_index, 1);
        assert_eq!(msc.wnd_proc(WM_KEYDOWN, VK_END as usize, 0), WndProcResult::Handled);
        assert_eq!(msc.selected_index, msc.services.len() - 1);
        assert_eq!(msc.wnd_proc(WM_KEYDOWN, VK_HOME as usize, 0), WndProcResult::Handled);
        assert_eq!(msc.selected_index, 0);

        // Click Name column header to sort ascending while keeping RpcSs selected
        let list_rect = msc
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SVC_LISTVIEW)
            .unwrap()
            .rect;
        assert_eq!(
            msc.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((list_rect.x + 20) as u16, (list_rect.y + 10) as u16),
            ),
            WndProcResult::Handled
        );
        assert_eq!(msc.sort_column, ServiceSortColumn::Name);
        assert!(msc.sort_ascending);
        assert_eq!(msc.current_service().service_name, "RpcSs");
        assert_eq!(msc.services[0].display_name, "Automatic Updates");

        // Export list produces TSV with header and all services
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDM_ACTION_EXPORT_LIST as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(msc.export_count, 1);
        assert!(msc.last_export_tsv.starts_with("Name\tDescription\tStatus\tStartup Type\tLog On As\n"));
        assert!(msc.last_export_tsv.contains("Remote Procedure Call (RPC)"));

        // Help / Options update status bar notice instead of no-op
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDM_HELP_ABOUT as usize, 0),
            WndProcResult::Handled
        );
        assert!(
            msc.dialog_tree
                .get_dlg_item_text(IDC_SVC_STATUSBAR)
                .unwrap()
                .contains("Microsoft Management Console")
        );

        // All 4 list styles render cleanly
        for cmd in [
            IDM_VIEW_LARGE_ICONS,
            IDM_VIEW_SMALL_ICONS,
            IDM_VIEW_LIST,
            IDM_VIEW_DETAIL,
        ] {
            assert_eq!(msc.wnd_proc(WM_COMMAND, cmd as usize, 0), WndProcResult::Handled);
            let frame = msc.render_rgba32(720, 460);
            assert_eq!(frame.len(), 720 * 460 * 4);
        }

        // Log On account browse + password validation + Recovery browse program
        msc.open_dialog(ServicesActiveDialog::PropertiesLogOn);
        assert!(!msc.set_pending_logon_account(r".\Admin", "secret1", "secret2"));
        assert!(msc.last_error.contains("do not match"));
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_BUTTON_CHOOSE_USER as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.dialog_tree.get_dlg_item_text(IDC_EDIT_ACCOUNTNAME),
            Some(r".\Administrator")
        );
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_BUTTON_CHOOSE_USER as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.dialog_tree.get_dlg_item_text(IDC_EDIT_ACCOUNTNAME),
            Some(r"NT AUTHORITY\LocalService")
        );
        msc.open_dialog(ServicesActiveDialog::PropertiesRecovery);
        assert_eq!(
            msc.wnd_proc(WM_COMMAND, IDC_BUTTON_BROWSE_PROGRAM as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            msc.dialog_tree.get_dlg_item_text(IDC_EDIT_RUNFILE_FILENAME),
            Some(r"C:\WINDOWS\system32\cmd.exe")
        );
    }

    #[test]
    fn interactive_row_click_toolbar_and_action_links_rgba32_diffs() {
        let mut msc = ServicesMscRecomp::new();
        let w = 720u32;
        let h = 460u32;
        assert_eq!(
            msc.wnd_proc(WM_SIZE, 0, make_lparam(w as u16, h as u16)),
            WndProcResult::Handled
        );

        let frame_initial = msc.render_rgba32(w, h);
        let initial_name = msc.current_service().service_name.clone();

        // Find a running service that supports Stop + Pause + Restart and has no active dependents
        let target_idx = msc
            .services
            .iter()
            .position(|s| {
                s.service_name != initial_name
                    && s.status == ServiceStatus::Running
                    && s.can_pause
                    && s.can_stop
                    && msc.active_downstream_dependents(&s.service_name).is_empty()
            })
            .expect("expected pausable/stoppable running service without active dependents");

        // 1. Click that service row in IDC_SVC_LISTVIEW
        let list_rect = msc
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SVC_LISTVIEW)
            .unwrap()
            .rect;
        let row_y = list_rect.y + 22 + (target_idx as i32) * 16 + 8;
        assert_eq!(
            msc.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((list_rect.x + 40) as u16, row_y as u16),
            ),
            WndProcResult::Handled
        );
        assert_eq!(msc.selected_index, target_idx);
        let target_display = msc.current_service().display_name.clone();
        assert_eq!(
            msc.dialog_tree.get_dlg_item_text(IDC_SVC_DESC_TITLE),
            Some(target_display.as_str())
        );
        assert!(msc
            .dialog_tree
            .get_dlg_item_text(IDC_SVC_DESC_BODY)
            .unwrap()
            .contains(&msc.current_service().description));
        let frame_selected = msc.render_rgba32(w, h);
        assert_ne!(frame_selected, frame_initial);

        let click_ctrl = |app: &mut ServicesMscRecomp, ctrl_id: u32| {
            let r = app
                .dialog_tree
                .children
                .iter()
                .find(|c| c.control_id == ctrl_id)
                .unwrap()
                .rect;
            app.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((r.x + r.w / 2) as u16, (r.y + r.h / 2) as u16),
            )
        };

        // 2. Click Pause toolbar button -> Running -> Paused + RGBA32 diff
        assert_eq!(click_ctrl(&mut msc, IDC_SVC_BTN_PAUSE), WndProcResult::Handled);
        assert_eq!(msc.current_service().status, ServiceStatus::Paused);
        let frame_paused = msc.render_rgba32(w, h);
        assert_ne!(frame_paused, frame_selected);

        // 3. Click Resume via description action link (middle third of IDC_SVC_DESC_LINKS)
        let links_rect = msc
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SVC_DESC_LINKS)
            .unwrap()
            .rect;
        assert_eq!(
            msc.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam(
                    (links_rect.x + links_rect.w / 2) as u16,
                    (links_rect.y + links_rect.h / 2) as u16,
                ),
            ),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().status, ServiceStatus::Running);
        let frame_resumed = msc.render_rgba32(w, h);
        assert_ne!(frame_resumed, frame_paused);

        // 4. Click Stop toolbar button -> Running -> Stopped + RGBA32 diff
        assert_eq!(click_ctrl(&mut msc, IDC_SVC_BTN_STOP), WndProcResult::Handled);
        assert_eq!(msc.current_service().status, ServiceStatus::Stopped);
        let frame_stopped = msc.render_rgba32(w, h);
        assert_ne!(frame_stopped, frame_resumed);

        // 5. Click Start via description action link -> Stopped -> Running + RGBA32 diff
        assert_eq!(
            msc.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam(
                    (links_rect.x + 12) as u16,
                    (links_rect.y + links_rect.h / 2) as u16,
                ),
            ),
            WndProcResult::Handled
        );
        assert_eq!(msc.current_service().status, ServiceStatus::Running);
        let frame_restarted_up = msc.render_rgba32(w, h);
        assert_ne!(frame_restarted_up, frame_stopped);

        // 6. Click Restart toolbar button -> increments restart_count and stays Running
        let restarts_before = msc.restart_count;
        assert_eq!(click_ctrl(&mut msc, IDC_SVC_BTN_RESTART), WndProcResult::Handled);
        assert_eq!(msc.current_service().status, ServiceStatus::Running);
        assert_eq!(msc.restart_count, restarts_before + 1);
    }

    #[test]
    fn detail_columns_leave_unclipped_headers_and_logon() {
        let msc = ServicesMscRecomp::new();
        let list_rect = msc
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SVC_LISTVIEW)
            .expect("services listview")
            .rect;
        let (col_status, col_startup, col_logon) = ServicesMscRecomp::detail_column_x(list_rect);
        let status_w = col_startup - col_status;
        let startup_w = col_logon - col_startup;
        let logon_w = (list_rect.x + list_rect.w) - col_logon;
        assert!(status_w >= 52, "Status column too narrow: {status_w}");
        assert!(startup_w >= 86, "Startup Type column too narrow: {startup_w}");
        assert!(logon_w >= 128, "Log On As column too narrow: {logon_w}");
    }
}
