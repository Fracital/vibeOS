//! Reassembled Windows 11 Settings (`SystemSettings.exe`, WinUI 3 Mica edition).
//!
//! Embeds authentic Win32 `RecompDialogSpec` templates (6 dialogs, 76 controls),
//! `RecompMenuItem` trees (4 menus covering the Darcy Reed account flyout,
//! Personalization theme context menu, Display overflow menu, and navigation rail
//! context menu), `RecompAccel` keyboard shortcuts (12 entries), and `RT_STRING`
//! localized string table entries.
//!
//! Drives a live `Win11SettingsRecomp` state machine over `RecompDialogTree::from_spec`
//! in exact `DLGTEMPLATE` HWND order with `WM_COMMAND`, `WM_SIZE`, accelerator
//! dispatch, `ms-settings:` URI routing, Darcy Reed account profile state,
//! Personalization/Display/System cards, hit-testing, layout geometry, and WinUI 3
//! Mica + `uxtheme` RGBA32 rendering.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 / WinUI 3 window class and message constants
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "SystemSettings.exe";
pub const PE_EDITION_TAG: &str = "Win11 23H2 WinUI3 Mica";
pub const PE_OS_BUILD: &str = "10.0.22631";
pub const PE_PACKAGE_FAMILY: &str = "windows.immersivecontrolpanel_cw5n1h2txyewy";

pub const CLASS_APP_FRAME: &str = "ApplicationFrameWindow";
pub const CLASS_CORE_WINDOW: &str = "Windows.UI.Core.CoreWindow";
pub const CLASS_XAML_BRIDGE: &str = "Microsoft.UI.Content.DesktopChildSiteBridge";
pub const CLASS_NAV_VIEW: &str = "SettingsNavigationView";
pub const CLASS_EXPANDER_CARD: &str = "SettingsExpanderCard";

// Standard Win32 messages and notification codes.
pub const WM_SIZE: u32 = 0x0005;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;

pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const BN_CLICKED: u32 = 0;
pub const EN_CHANGE: u32 = 0x0300;
pub const CBN_SELCHANGE: u32 = 1;
pub const PSN_APPLY: u32 = 0xFFFF_FF36;

// Win32 control style bitmasks.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

const STYLE_DIALOG_MAIN: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_SETFONT;
const STYLE_DIALOG_CHILD: u32 = WS_CHILD | WS_VISIBLE | DS_SETFONT;
const STYLE_DIALOG_MODAL: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT;

const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_CHECKBOX: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_EDIT: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL;
const STYLE_COMBO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST;
const STYLE_PROGRESS: u32 = WS_CHILD | WS_VISIBLE;

// Win32 menu item flags.
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Win32 accelerator flags.
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes used in accelerators.
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_LEFT: u16 = 0x25;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_F5: u16 = 0x74;

// ---------------------------------------------------------------------------
// Dialog resource IDs
// ---------------------------------------------------------------------------

pub const IDD_SETTINGS_SHELL: u32 = 1001;
pub const IDD_SETTINGS_SYSTEM: u32 = 1010;
pub const IDD_SETTINGS_DISPLAY: u32 = 1011;
pub const IDD_SETTINGS_PERSONALIZATION: u32 = 1020;
pub const IDD_SETTINGS_ACCOUNTS: u32 = 1030;
pub const IDD_SETTINGS_RENAME_PC: u32 = 1040;

// Standard modal button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Shell dialog (IDD_SETTINGS_SHELL = 1001) control IDs.
pub const IDC_NAV_BACK: u32 = 1100;
pub const IDC_NAV_FORWARD: u32 = 1101;
pub const IDC_ACCOUNT_AVATAR: u32 = 1102;
pub const IDC_ACCOUNT_NAME: u32 = 1103;
pub const IDC_ACCOUNT_EMAIL: u32 = 1104;
pub const IDC_SEARCH_BOX: u32 = 1105;
pub const IDC_NAV_HOME: u32 = 1110;
pub const IDC_NAV_SYSTEM: u32 = 1111;
pub const IDC_NAV_BLUETOOTH: u32 = 1112;
pub const IDC_NAV_NETWORK: u32 = 1113;
pub const IDC_NAV_PERSONALIZATION: u32 = 1114;
pub const IDC_NAV_APPS: u32 = 1115;
pub const IDC_NAV_ACCOUNTS: u32 = 1116;
pub const IDC_NAV_TIME_LANGUAGE: u32 = 1117;
pub const IDC_NAV_GAMING: u32 = 1118;
pub const IDC_NAV_ACCESSIBILITY: u32 = 1119;
pub const IDC_NAV_PRIVACY: u32 = 1120;
pub const IDC_NAV_WINDOWS_UPDATE: u32 = 1121;
pub const IDC_BREADCRUMB_TITLE: u32 = 1130;
pub const IDC_CONTENT_HOST: u32 = 1131;

// System page (IDD_SETTINGS_SYSTEM = 1010) control IDs.
pub const IDC_SYS_DEVICE_NAME: u32 = 1200;
pub const IDC_SYS_DEVICE_MODEL: u32 = 1201;
pub const IDC_SYS_RENAME_BTN: u32 = 1202;
pub const IDC_SYS_CARD_DISPLAY: u32 = 1210;
pub const IDC_SYS_CARD_SOUND: u32 = 1211;
pub const IDC_SYS_CARD_NOTIFICATIONS: u32 = 1212;
pub const IDC_SYS_CARD_FOCUS: u32 = 1213;
pub const IDC_SYS_CARD_POWER: u32 = 1214;
pub const IDC_SYS_CARD_STORAGE: u32 = 1215;
pub const IDC_SYS_CARD_NEARBY: u32 = 1216;
pub const IDC_SYS_CARD_MULTITASKING: u32 = 1217;
pub const IDC_SYS_CARD_ACTIVATION: u32 = 1218;
pub const IDC_SYS_CARD_TROUBLESHOOT: u32 = 1219;
pub const IDC_SYS_CARD_RECOVERY: u32 = 1220;
pub const IDC_SYS_CARD_ABOUT: u32 = 1221;

// Display page (IDD_SETTINGS_DISPLAY = 1011) control IDs.
pub const IDC_DISP_MONITOR_BOX: u32 = 1300;
pub const IDC_DISP_IDENTIFY_BTN: u32 = 1301;
pub const IDC_DISP_BRIGHTNESS_LABEL: u32 = 1302;
pub const IDC_DISP_BRIGHTNESS_BAR: u32 = 1303;
pub const IDC_DISP_BRIGHTNESS_DEC: u32 = 1304;
pub const IDC_DISP_BRIGHTNESS_INC: u32 = 1305;
pub const IDC_DISP_NIGHT_LIGHT: u32 = 1306;
pub const IDC_DISP_HDR: u32 = 1307;
pub const IDC_DISP_SCALE_COMBO: u32 = 1308;
pub const IDC_DISP_RES_COMBO: u32 = 1309;
pub const IDC_DISP_ORIENT_COMBO: u32 = 1310;
pub const IDC_DISP_APPLY_BTN: u32 = 1311;
pub const IDC_DISP_REVERT_BTN: u32 = 1312;

// Personalization page (IDD_SETTINGS_PERSONALIZATION = 1020) control IDs.
pub const IDC_PERS_PREVIEW_BOX: u32 = 1400;
pub const IDC_PERS_THEME_LIGHT: u32 = 1401;
pub const IDC_PERS_THEME_DARK: u32 = 1402;
pub const IDC_PERS_THEME_GLOW: u32 = 1403;
pub const IDC_PERS_THEME_MOTION: u32 = 1404;
pub const IDC_PERS_THEME_SUNRISE: u32 = 1405;
pub const IDC_PERS_THEME_FLOW: u32 = 1406;
pub const IDC_PERS_DARK_MODE_CHK: u32 = 1410;
pub const IDC_PERS_MICA_CHK: u32 = 1411;
pub const IDC_PERS_CARD_BACKGROUND: u32 = 1412;
pub const IDC_PERS_CARD_COLORS: u32 = 1413;
pub const IDC_PERS_CARD_THEMES: u32 = 1414;
pub const IDC_PERS_CARD_LOCKSCREEN: u32 = 1415;
pub const IDC_PERS_CARD_START: u32 = 1416;
pub const IDC_PERS_CARD_TASKBAR: u32 = 1417;

// Accounts page (IDD_SETTINGS_ACCOUNTS = 1030) control IDs.
pub const IDC_ACCT_HEADER_NAME: u32 = 1500;
pub const IDC_ACCT_HEADER_ROLE: u32 = 1501;
pub const IDC_ACCT_HEADER_EMAIL: u32 = 1502;
pub const IDC_ACCT_CARD_YOUR_INFO: u32 = 1510;
pub const IDC_ACCT_CARD_SIGNIN: u32 = 1511;
pub const IDC_ACCT_CARD_BACKUP: u32 = 1512;
pub const IDC_ACCT_CARD_EMAIL: u32 = 1513;
pub const IDC_ACCT_CARD_FAMILY: u32 = 1514;
pub const IDC_ACCT_CARD_OTHER_USERS: u32 = 1515;

// Rename PC modal (IDD_SETTINGS_RENAME_PC = 1040) control IDs.
pub const IDC_RENAME_CURRENT_LABEL: u32 = 1600;
pub const IDC_RENAME_EDIT: u32 = 1601;
pub const IDC_RENAME_HINT: u32 = 1602;

// Menu command IDs.
pub const IDM_ACCT_MANAGE: u32 = 40001;
pub const IDM_ACCT_CHANGE_SETTINGS: u32 = 40002;
pub const IDM_ACCT_LOCK: u32 = 40003;
pub const IDM_ACCT_SIGN_OUT: u32 = 40004;

pub const IDM_THEME_APPLY: u32 = 40010;
pub const IDM_THEME_CUSTOMIZE: u32 = 40011;
pub const IDM_THEME_SAVE: u32 = 40012;
pub const IDM_THEME_DELETE: u32 = 40013;

pub const IDM_DISP_IDENTIFY: u32 = 40020;
pub const IDM_DISP_DETECT: u32 = 40021;
pub const IDM_DISP_ADVANCED: u32 = 40022;
pub const IDM_DISP_GRAPHICS: u32 = 40023;

pub const IDM_NAV_PIN_START: u32 = 40030;
pub const IDM_NAV_NEW_WINDOW: u32 = 40031;
pub const IDM_NAV_COPY_URI: u32 = 40032;

// Accelerator command IDs.
pub const IDM_ACCEL_BACK: u16 = 41001;
pub const IDM_ACCEL_FORWARD: u16 = 41002;
pub const IDM_ACCEL_FOCUS_SEARCH: u16 = 41003;
pub const IDM_ACCEL_ESCAPE: u16 = 41004;
pub const IDM_ACCEL_REFRESH: u16 = 41005;
pub const IDM_ACCEL_TOGGLE_DARK: u16 = 41006;
pub const IDM_ACCEL_HOME: u16 = 41010;
pub const IDM_ACCEL_SYSTEM: u16 = 41011;
pub const IDM_ACCEL_PERSONALIZATION: u16 = 41012;
pub const IDM_ACCEL_ACCOUNTS: u16 = 41013;
pub const IDM_ACCEL_WINDOWS_UPDATE: u16 = 41014;

// ---------------------------------------------------------------------------
// Authentic PE RT_DIALOG specifications
// ---------------------------------------------------------------------------

pub const DLG_SETTINGS_SHELL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NAV_BACK,
        class_name: "BUTTON",
        text: "Back",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 6,
        y: 4,
        cx: 24,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NAV_FORWARD,
        class_name: "BUTTON",
        text: "Forward",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 34,
        y: 4,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ACCOUNT_AVATAR,
        class_name: "STATIC",
        text: "DR",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 26,
        cx: 26,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_ACCOUNT_NAME,
        class_name: "STATIC",
        text: "Darcy Reed",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 42,
        y: 27,
        cx: 108,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ACCOUNT_EMAIL,
        class_name: "STATIC",
        text: "darcy.reed@vibeos.local",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 42,
        y: 38,
        cx: 108,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SEARCH_BOX,
        class_name: "EDIT",
        text: "Find a setting",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 54,
        cx: 140,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 78,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_SYSTEM,
        class_name: "BUTTON",
        text: "System",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 98,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_BLUETOOTH,
        class_name: "BUTTON",
        text: "Bluetooth & devices",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 118,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_NETWORK,
        class_name: "BUTTON",
        text: "Network & internet",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 138,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_PERSONALIZATION,
        class_name: "BUTTON",
        text: "Personalization",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 158,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_APPS,
        class_name: "BUTTON",
        text: "Apps",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 178,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_ACCOUNTS,
        class_name: "BUTTON",
        text: "Accounts",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 198,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_TIME_LANGUAGE,
        class_name: "BUTTON",
        text: "Time & language",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 218,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_GAMING,
        class_name: "BUTTON",
        text: "Gaming",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 238,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_ACCESSIBILITY,
        class_name: "BUTTON",
        text: "Accessibility",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 258,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_PRIVACY,
        class_name: "BUTTON",
        text: "Privacy & security",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 278,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_NAV_WINDOWS_UPDATE,
        class_name: "BUTTON",
        text: "Windows Update",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 10,
        y: 298,
        cx: 140,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_BREADCRUMB_TITLE,
        class_name: "STATIC",
        text: "System",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 168,
        y: 26,
        cx: 360,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_CONTENT_HOST,
        class_name: "STATIC",
        text: "",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 168,
        y: 48,
        cx: 384,
        cy: 280,
    },
];

pub const DLG_SETTINGS_SHELL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_SHELL,
    title: "Settings",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_DIALOG_MAIN,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 564,
    cy: 340,
    controls: DLG_SETTINGS_SHELL_CONTROLS,
};

pub const DLG_SETTINGS_SYSTEM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SYS_DEVICE_NAME,
        class_name: "STATIC",
        text: "VIBEOS-PC",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 10,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SYS_DEVICE_MODEL,
        class_name: "STATIC",
        text: "Windows 11 Pro 23H2",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 23,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SYS_RENAME_BTN,
        class_name: "BUTTON",
        text: "Rename",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 296,
        y: 12,
        cx: 66,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_DISPLAY,
        class_name: "BUTTON",
        text: "Display",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 44,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_SOUND,
        class_name: "BUTTON",
        text: "Sound",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 66,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_NOTIFICATIONS,
        class_name: "BUTTON",
        text: "Notifications",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 88,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_FOCUS,
        class_name: "BUTTON",
        text: "Focus",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 110,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_POWER,
        class_name: "BUTTON",
        text: "Power & battery",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 132,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_STORAGE,
        class_name: "BUTTON",
        text: "Storage",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 154,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_NEARBY,
        class_name: "BUTTON",
        text: "Nearby sharing",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 176,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_MULTITASKING,
        class_name: "BUTTON",
        text: "Multitasking",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 198,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_ACTIVATION,
        class_name: "BUTTON",
        text: "Activation",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 220,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_TROUBLESHOOT,
        class_name: "BUTTON",
        text: "Troubleshoot",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 242,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_RECOVERY,
        class_name: "BUTTON",
        text: "Recovery",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 264,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_SYS_CARD_ABOUT,
        class_name: "BUTTON",
        text: "About",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 286,
        cx: 348,
        cy: 20,
    },
];

pub const DLG_SETTINGS_SYSTEM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_SYSTEM,
    title: "System",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_DIALOG_CHILD,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 376,
    cy: 316,
    controls: DLG_SETTINGS_SYSTEM_CONTROLS,
};

pub const DLG_SETTINGS_DISPLAY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DISP_MONITOR_BOX,
        class_name: "BUTTON",
        text: "Display 1",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 14,
        y: 8,
        cx: 348,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_DISP_IDENTIFY_BTN,
        class_name: "BUTTON",
        text: "Identify",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 294,
        y: 44,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DISP_BRIGHTNESS_LABEL,
        class_name: "STATIC",
        text: "Brightness: 80%",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 74,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_DISP_BRIGHTNESS_BAR,
        class_name: "msctls_progress32",
        text: "80",
        style: STYLE_PROGRESS,
        ex_style: 0,
        x: 140,
        y: 74,
        cx: 150,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_DISP_BRIGHTNESS_DEC,
        class_name: "BUTTON",
        text: "-",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 298,
        y: 72,
        cx: 28,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DISP_BRIGHTNESS_INC,
        class_name: "BUTTON",
        text: "+",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 332,
        y: 72,
        cx: 28,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DISP_NIGHT_LIGHT,
        class_name: "BUTTON",
        text: "Night light",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 14,
        y: 98,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DISP_HDR,
        class_name: "BUTTON",
        text: "Use HDR",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 190,
        y: 98,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DISP_SCALE_COMBO,
        class_name: "COMBOBOX",
        text: "100% (Recommended)",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 14,
        y: 124,
        cx: 160,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DISP_RES_COMBO,
        class_name: "COMBOBOX",
        text: "1920 x 1080 (Recommended)",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 190,
        y: 124,
        cx: 172,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DISP_ORIENT_COMBO,
        class_name: "COMBOBOX",
        text: "Landscape",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 14,
        y: 150,
        cx: 160,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DISP_APPLY_BTN,
        class_name: "BUTTON",
        text: "Keep changes",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 204,
        y: 184,
        cx: 74,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_DISP_REVERT_BTN,
        class_name: "BUTTON",
        text: "Revert",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 288,
        y: 184,
        cx: 74,
        cy: 16,
    },
];

pub const DLG_SETTINGS_DISPLAY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_DISPLAY,
    title: "System > Display",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_DIALOG_CHILD,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 376,
    cy: 216,
    controls: DLG_SETTINGS_DISPLAY_CONTROLS,
};

pub const DLG_SETTINGS_PERSONALIZATION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PERS_PREVIEW_BOX,
        class_name: "BUTTON",
        text: "Windows (light)",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 14,
        y: 8,
        cx: 148,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_PERS_THEME_LIGHT,
        class_name: "BUTTON",
        text: "Windows (light)",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 174,
        y: 12,
        cx: 58,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_PERS_THEME_DARK,
        class_name: "BUTTON",
        text: "Windows (dark)",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 238,
        y: 12,
        cx: 58,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_PERS_THEME_GLOW,
        class_name: "BUTTON",
        text: "Glow",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 302,
        y: 12,
        cx: 58,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_PERS_THEME_MOTION,
        class_name: "BUTTON",
        text: "Captured Motion",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 174,
        y: 48,
        cx: 58,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_PERS_THEME_SUNRISE,
        class_name: "BUTTON",
        text: "Sunrise",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 238,
        y: 48,
        cx: 58,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_PERS_THEME_FLOW,
        class_name: "BUTTON",
        text: "Flow",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 302,
        y: 48,
        cx: 58,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_PERS_DARK_MODE_CHK,
        class_name: "BUTTON",
        text: "Dark mode",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 14,
        y: 94,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERS_MICA_CHK,
        class_name: "BUTTON",
        text: "Transparency effects (Mica)",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 174,
        y: 94,
        cx: 186,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PERS_CARD_BACKGROUND,
        class_name: "BUTTON",
        text: "Background",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 116,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_PERS_CARD_COLORS,
        class_name: "BUTTON",
        text: "Colors",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 138,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_PERS_CARD_THEMES,
        class_name: "BUTTON",
        text: "Themes",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 160,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_PERS_CARD_LOCKSCREEN,
        class_name: "BUTTON",
        text: "Lock screen",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 182,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_PERS_CARD_START,
        class_name: "BUTTON",
        text: "Start",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 204,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_PERS_CARD_TASKBAR,
        class_name: "BUTTON",
        text: "Taskbar",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 226,
        cx: 348,
        cy: 20,
    },
];

pub const DLG_SETTINGS_PERSONALIZATION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_PERSONALIZATION,
    title: "Personalization",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_DIALOG_CHILD,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 376,
    cy: 260,
    controls: DLG_SETTINGS_PERSONALIZATION_CONTROLS,
};

pub const DLG_SETTINGS_ACCOUNTS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ACCT_HEADER_NAME,
        class_name: "STATIC",
        text: "Darcy Reed",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 56,
        y: 10,
        cx: 200,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ACCT_HEADER_EMAIL,
        class_name: "STATIC",
        text: "darcy.reed@vibeos.local",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 56,
        y: 24,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ACCT_HEADER_ROLE,
        class_name: "STATIC",
        text: "Administrator",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 56,
        y: 36,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ACCT_CARD_YOUR_INFO,
        class_name: "BUTTON",
        text: "Your info",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 56,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ACCT_CARD_SIGNIN,
        class_name: "BUTTON",
        text: "Sign-in options",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 78,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ACCT_CARD_BACKUP,
        class_name: "BUTTON",
        text: "Windows backup",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 100,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ACCT_CARD_EMAIL,
        class_name: "BUTTON",
        text: "Email & accounts",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 122,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ACCT_CARD_FAMILY,
        class_name: "BUTTON",
        text: "Family",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 144,
        cx: 348,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ACCT_CARD_OTHER_USERS,
        class_name: "BUTTON",
        text: "Other users",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 166,
        cx: 348,
        cy: 20,
    },
];

pub const DLG_SETTINGS_ACCOUNTS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_ACCOUNTS,
    title: "Accounts",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_DIALOG_CHILD,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 376,
    cy: 200,
    controls: DLG_SETTINGS_ACCOUNTS_CONTROLS,
};

pub const DLG_SETTINGS_RENAME_PC_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_RENAME_CURRENT_LABEL,
        class_name: "STATIC",
        text: "Current PC name: VIBEOS-PC",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 12,
        cx: 212,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RENAME_EDIT,
        class_name: "EDIT",
        text: "VIBEOS-PC",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 14,
        y: 30,
        cx: 212,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_RENAME_HINT,
        class_name: "STATIC",
        text: "Use letters, numbers, and hyphens (1 to 15 characters).",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 52,
        cx: 212,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Next",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 112,
        y: 74,
        cx: 54,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 172,
        y: 74,
        cx: 54,
        cy: 16,
    },
];

pub const DLG_SETTINGS_RENAME_PC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS_RENAME_PC,
    title: "Rename your PC",
    font_name: "Segoe UI Variable",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 102,
    controls: DLG_SETTINGS_RENAME_PC_CONTROLS,
};

/// All embedded `SystemSettings.exe` dialog specifications.
pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_SETTINGS_SHELL,
    &DLG_SETTINGS_SYSTEM,
    &DLG_SETTINGS_DISPLAY,
    &DLG_SETTINGS_PERSONALIZATION,
    &DLG_SETTINGS_ACCOUNTS,
    &DLG_SETTINGS_RENAME_PC,
];

// ---------------------------------------------------------------------------
// Authentic PE RT_MENU trees
// ---------------------------------------------------------------------------

pub const MENU_ACCOUNT_FLYOUT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ACCT_MANAGE,
        flags: MF_STRING,
        text: "Manage my Microsoft account",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACCT_CHANGE_SETTINGS,
        flags: MF_STRING,
        text: "Change account settings",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACCT_LOCK,
        flags: MF_STRING,
        text: "Lock",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACCT_SIGN_OUT,
        flags: MF_STRING,
        text: "Sign out",
        children: &[],
    },
];

pub const MENU_THEME_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_THEME_APPLY,
        flags: MF_STRING,
        text: "Apply theme",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_THEME_CUSTOMIZE,
        flags: MF_STRING,
        text: "Customize colors",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_THEME_SAVE,
        flags: MF_STRING,
        text: "Save theme",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_THEME_DELETE,
        flags: MF_STRING,
        text: "Delete theme",
        children: &[],
    },
];

pub const MENU_DISPLAY_OPTIONS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_DISP_IDENTIFY,
        flags: MF_STRING,
        text: "Identify monitors",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DISP_DETECT,
        flags: MF_STRING,
        text: "Detect displays",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DISP_ADVANCED,
        flags: MF_STRING,
        text: "Advanced display",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DISP_GRAPHICS,
        flags: MF_STRING,
        text: "Graphics",
        children: &[],
    },
];

pub const MENU_NAV_RAIL_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NAV_PIN_START,
        flags: MF_STRING,
        text: "Pin to Start",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NAV_NEW_WINDOW,
        flags: MF_STRING,
        text: "Open in new window",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NAV_COPY_URI,
        flags: MF_STRING,
        text: "Copy ms-settings: URI",
        children: &[],
    },
];

pub const MENU_ROOT_BAR: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 2001,
        flags: MF_POPUP,
        text: "Account",
        children: MENU_ACCOUNT_FLYOUT,
    },
    RecompMenuItem {
        id: 2002,
        flags: MF_POPUP,
        text: "Theme",
        children: MENU_THEME_CONTEXT,
    },
    RecompMenuItem {
        id: 2003,
        flags: MF_POPUP,
        text: "Display",
        children: MENU_DISPLAY_OPTIONS,
    },
    RecompMenuItem {
        id: 2004,
        flags: MF_POPUP,
        text: "Navigation",
        children: MENU_NAV_RAIL_CONTEXT,
    },
];

/// All named menu trees embedded in `SystemSettings.exe`.
pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("AccountFlyout", MENU_ACCOUNT_FLYOUT),
    ("ThemeContext", MENU_THEME_CONTEXT),
    ("DisplayOptions", MENU_DISPLAY_OPTIONS),
    ("NavRailContext", MENU_NAV_RAIL_CONTEXT),
];

// ---------------------------------------------------------------------------
// Authentic RT_ACCELERATOR table and RT_STRING table
// ---------------------------------------------------------------------------

pub const ACCELERATORS: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_LEFT,
        cmd: IDM_ACCEL_BACK,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RIGHT,
        cmd: IDM_ACCEL_FORWARD,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'F' as u16,
        cmd: IDM_ACCEL_FOCUS_SEARCH,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'E' as u16,
        cmd: IDM_ACCEL_FOCUS_SEARCH,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDM_ACCEL_ESCAPE,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_ACCEL_REFRESH,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'D' as u16,
        cmd: IDM_ACCEL_TOGGLE_DARK,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'1' as u16,
        cmd: IDM_ACCEL_HOME,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'2' as u16,
        cmd: IDM_ACCEL_SYSTEM,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'3' as u16,
        cmd: IDM_ACCEL_PERSONALIZATION,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'4' as u16,
        cmd: IDM_ACCEL_ACCOUNTS,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'5' as u16,
        cmd: IDM_ACCEL_WINDOWS_UPDATE,
    },
];

pub const STRING_TABLE: &[(u32, &str)] = &[
    (100, "Settings"),
    (101, "Darcy Reed"),
    (102, "darcy.reed@vibeos.local"),
    (103, "Administrator"),
    (104, "VIBEOS-PC"),
    (105, "Windows 11 Pro"),
    (106, "23H2"),
    (107, "22631.4317"),
    (108, "Find a setting"),
    (109, "Transparency effects"),
    (110, "You're up to date"),
    (111, "Windows Security is active"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, s)| *s)
}

// ---------------------------------------------------------------------------
// Domain types: categories, pages, themes, accents, cards, and state
// ---------------------------------------------------------------------------

/// Top-level Windows 11 Settings Mica left navigation rail category.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SettingsCategory {
    Home,
    System,
    Bluetooth,
    Network,
    Personalization,
    Apps,
    Accounts,
    TimeLanguage,
    Gaming,
    Accessibility,
    PrivacySecurity,
    WindowsUpdate,
}

impl SettingsCategory {
    pub const ALL: [SettingsCategory; 12] = [
        Self::Home,
        Self::System,
        Self::Bluetooth,
        Self::Network,
        Self::Personalization,
        Self::Apps,
        Self::Accounts,
        Self::TimeLanguage,
        Self::Gaming,
        Self::Accessibility,
        Self::PrivacySecurity,
        Self::WindowsUpdate,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Home => "Home",
            Self::System => "System",
            Self::Bluetooth => "Bluetooth & devices",
            Self::Network => "Network & internet",
            Self::Personalization => "Personalization",
            Self::Apps => "Apps",
            Self::Accounts => "Accounts",
            Self::TimeLanguage => "Time & language",
            Self::Gaming => "Gaming",
            Self::Accessibility => "Accessibility",
            Self::PrivacySecurity => "Privacy & security",
            Self::WindowsUpdate => "Windows Update",
        }
    }

    pub const fn control_id(self) -> u32 {
        match self {
            Self::Home => IDC_NAV_HOME,
            Self::System => IDC_NAV_SYSTEM,
            Self::Bluetooth => IDC_NAV_BLUETOOTH,
            Self::Network => IDC_NAV_NETWORK,
            Self::Personalization => IDC_NAV_PERSONALIZATION,
            Self::Apps => IDC_NAV_APPS,
            Self::Accounts => IDC_NAV_ACCOUNTS,
            Self::TimeLanguage => IDC_NAV_TIME_LANGUAGE,
            Self::Gaming => IDC_NAV_GAMING,
            Self::Accessibility => IDC_NAV_ACCESSIBILITY,
            Self::PrivacySecurity => IDC_NAV_PRIVACY,
            Self::WindowsUpdate => IDC_NAV_WINDOWS_UPDATE,
        }
    }

    pub const fn uri(self) -> &'static str {
        match self {
            Self::Home => "ms-settings:home",
            Self::System => "ms-settings:system",
            Self::Bluetooth => "ms-settings:bluetooth",
            Self::Network => "ms-settings:network",
            Self::Personalization => "ms-settings:personalization",
            Self::Apps => "ms-settings:appsfeatures",
            Self::Accounts => "ms-settings:yourinfo",
            Self::TimeLanguage => "ms-settings:dateandtime",
            Self::Gaming => "ms-settings:gaming-gamebar",
            Self::Accessibility => "ms-settings:easeofaccess-display",
            Self::PrivacySecurity => "ms-settings:privacy",
            Self::WindowsUpdate => "ms-settings:windowsupdate",
        }
    }

    pub const fn icon_glyph(self) -> &'static str {
        match self {
            Self::Home => "H",
            Self::System => "S",
            Self::Bluetooth => "B",
            Self::Network => "N",
            Self::Personalization => "P",
            Self::Apps => "A",
            Self::Accounts => "U",
            Self::TimeLanguage => "T",
            Self::Gaming => "G",
            Self::Accessibility => "E",
            Self::PrivacySecurity => "V",
            Self::WindowsUpdate => "W",
        }
    }

    pub const fn from_control_id(id: u32) -> Option<Self> {
        match id {
            IDC_NAV_HOME => Some(Self::Home),
            IDC_NAV_SYSTEM => Some(Self::System),
            IDC_NAV_BLUETOOTH => Some(Self::Bluetooth),
            IDC_NAV_NETWORK => Some(Self::Network),
            IDC_NAV_PERSONALIZATION => Some(Self::Personalization),
            IDC_NAV_APPS => Some(Self::Apps),
            IDC_NAV_ACCOUNTS => Some(Self::Accounts),
            IDC_NAV_TIME_LANGUAGE => Some(Self::TimeLanguage),
            IDC_NAV_GAMING => Some(Self::Gaming),
            IDC_NAV_ACCESSIBILITY => Some(Self::Accessibility),
            IDC_NAV_PRIVACY => Some(Self::PrivacySecurity),
            IDC_NAV_WINDOWS_UPDATE => Some(Self::WindowsUpdate),
            _ => None,
        }
    }
}

/// Active Settings page, including nested breadcrumb sub-pages.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SettingsPage {
    Category(SettingsCategory),
    SystemDisplay,
    SystemSound,
    SystemAbout,
    PersonalizationColors,
    PersonalizationBackground,
    PersonalizationTaskbar,
    AccountsYourInfo,
}

impl SettingsPage {
    pub const fn parent_category(self) -> SettingsCategory {
        match self {
            Self::Category(cat) => cat,
            Self::SystemDisplay | Self::SystemSound | Self::SystemAbout => SettingsCategory::System,
            Self::PersonalizationColors
            | Self::PersonalizationBackground
            | Self::PersonalizationTaskbar => SettingsCategory::Personalization,
            Self::AccountsYourInfo => SettingsCategory::Accounts,
        }
    }

    pub const fn breadcrumb(self) -> &'static str {
        match self {
            Self::Category(cat) => cat.label(),
            Self::SystemDisplay => "System > Display",
            Self::SystemSound => "System > Sound",
            Self::SystemAbout => "System > About",
            Self::PersonalizationColors => "Personalization > Colors",
            Self::PersonalizationBackground => "Personalization > Background",
            Self::PersonalizationTaskbar => "Personalization > Taskbar",
            Self::AccountsYourInfo => "Accounts > Your info",
        }
    }

    pub const fn uri(self) -> &'static str {
        match self {
            Self::Category(cat) => cat.uri(),
            Self::SystemDisplay => "ms-settings:display",
            Self::SystemSound => "ms-settings:sound",
            Self::SystemAbout => "ms-settings:about",
            Self::PersonalizationColors => "ms-settings:colors",
            Self::PersonalizationBackground => "ms-settings:personalization-background",
            Self::PersonalizationTaskbar => "ms-settings:taskbar",
            Self::AccountsYourInfo => "ms-settings:yourinfo",
        }
    }
}

/// Authentic Windows 11 Personalization theme preset.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Win11ThemePreset {
    pub name: &'static str,
    pub dark_mode: bool,
    pub accent_index: usize,
    pub wallpaper_top: [u8; 4],
    pub wallpaper_bottom: [u8; 4],
}

pub const WIN11_THEME_PRESETS: [Win11ThemePreset; 6] = [
    Win11ThemePreset {
        name: "Windows (light)",
        dark_mode: false,
        accent_index: 0,
        wallpaper_top: [0xD6, 0xEC, 0xFF, 0xFF],
        wallpaper_bottom: [0x6A, 0xB4, 0xF5, 0xFF],
    },
    Win11ThemePreset {
        name: "Windows (dark)",
        dark_mode: true,
        accent_index: 0,
        wallpaper_top: [0x0D, 0x22, 0x45, 0xFF],
        wallpaper_bottom: [0x09, 0x4C, 0x9F, 0xFF],
    },
    Win11ThemePreset {
        name: "Glow",
        dark_mode: true,
        accent_index: 3,
        wallpaper_top: [0x1C, 0x16, 0x33, 0xFF],
        wallpaper_bottom: [0x6B, 0x2E, 0x8C, 0xFF],
    },
    Win11ThemePreset {
        name: "Captured Motion",
        dark_mode: true,
        accent_index: 2,
        wallpaper_top: [0x14, 0x29, 0x38, 0xFF],
        wallpaper_bottom: [0x1E, 0x7A, 0x8C, 0xFF],
    },
    Win11ThemePreset {
        name: "Sunrise",
        dark_mode: false,
        accent_index: 4,
        wallpaper_top: [0xFA, 0xD2, 0xB8, 0xFF],
        wallpaper_bottom: [0xD9, 0x6B, 0x43, 0xFF],
    },
    Win11ThemePreset {
        name: "Flow",
        dark_mode: false,
        accent_index: 1,
        wallpaper_top: [0xC9, 0xE8, 0xF8, 0xFF],
        wallpaper_bottom: [0x3B, 0x8B, 0xD4, 0xFF],
    },
];

/// Windows 11 Fluent accent swatches (name, light-mode RGBA, dark-mode RGBA).
pub const WIN11_ACCENT_SWATCHES: [(&str, [u8; 4], [u8; 4]); 8] = [
    ("Default blue", [0x00, 0x67, 0xC0, 0xFF], [0x60, 0xCD, 0xFF, 0xFF]),
    ("Sky blue", [0x00, 0x78, 0xD4, 0xFF], [0x4C, 0xC2, 0xFF, 0xFF]),
    ("Teal", [0x00, 0x82, 0x72, 0xFF], [0x4D, 0xD0, 0xE1, 0xFF]),
    ("Iris", [0x6B, 0x69, 0xD6, 0xFF], [0xA8, 0xA6, 0xFF, 0xFF]),
    ("Coral", [0xC4, 0x3E, 0x1C, 0xFF], [0xFF, 0x8C, 0x69, 0xFF]),
    ("Rose", [0xC2, 0x39, 0xB3, 0xFF], [0xF0, 0x8C, 0xE2, 0xFF]),
    ("Emerald", [0x10, 0x7C, 0x10, 0xFF], [0x6C, 0xCB, 0x5F, 0xFF]),
    ("Amber", [0xCA, 0x50, 0x10, 0xFF], [0xFC, 0xB9, 0x00, 0xFF]),
];

pub const DISPLAY_SCALES: [u16; 4] = [100, 125, 150, 175];

pub const DISPLAY_RESOLUTIONS: [(u32, u32, &str); 4] = [
    (1920, 1080, "1920 x 1080 (Recommended)"),
    (2560, 1440, "2560 x 1440"),
    (3840, 2160, "3840 x 2160"),
    (1280, 720, "1280 x 720"),
];

pub const DISPLAY_ORIENTATIONS: [&str; 4] = [
    "Landscape",
    "Portrait",
    "Landscape (flipped)",
    "Portrait (flipped)",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskbarAlignment {
    Center,
    Left,
}

impl TaskbarAlignment {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Center => "Center",
            Self::Left => "Left",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PowerMode {
    BestPowerEfficiency,
    Balanced,
    BestPerformance,
}

impl PowerMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::BestPowerEfficiency => "Best power efficiency",
            Self::Balanced => "Balanced",
            Self::BestPerformance => "Best performance",
        }
    }
}

/// Darcy Reed account profile state displayed in the Mica left rail and Accounts page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccountProfile {
    pub display_name: String,
    pub email: String,
    pub role: String,
    pub avatar_initials: String,
    pub microsoft_account_linked: bool,
    pub windows_backup_enabled: bool,
    pub sign_in_pin_enabled: bool,
}

impl Default for AccountProfile {
    fn default() -> Self {
        Self {
            display_name: "Darcy Reed".to_string(),
            email: "darcy.reed@vibeos.local".to_string(),
            role: "Administrator".to_string(),
            avatar_initials: "DR".to_string(),
            microsoft_account_linked: true,
            windows_backup_enabled: true,
            sign_in_pin_enabled: true,
        }
    }
}

/// System category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SystemState {
    pub pc_name: String,
    pub os_edition: String,
    pub os_version: String,
    pub os_build: String,
    pub notifications_enabled: bool,
    pub nearby_sharing_enabled: bool,
    pub snap_windows_enabled: bool,
    pub storage_used_gb: u32,
    pub storage_total_gb: u32,
    pub power_mode: PowerMode,
    pub sound_volume_pct: u8,
    pub sound_muted: bool,
}

impl Default for SystemState {
    fn default() -> Self {
        Self {
            pc_name: "VIBEOS-PC".to_string(),
            os_edition: "Windows 11 Pro".to_string(),
            os_version: "23H2".to_string(),
            os_build: "22631.4317".to_string(),
            notifications_enabled: true,
            nearby_sharing_enabled: false,
            snap_windows_enabled: true,
            storage_used_gb: 64,
            storage_total_gb: 256,
            power_mode: PowerMode::Balanced,
            sound_volume_pct: 72,
            sound_muted: false,
        }
    }
}

/// System > Display sub-page state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DisplayState {
    pub brightness_pct: u8,
    pub night_light: bool,
    pub hdr_enabled: bool,
    pub scale_index: usize,
    pub resolution_index: usize,
    pub orientation_index: usize,
    pub refresh_rate_hz: u32,
    pub identify_banner_visible: bool,
    pub pending_changes: bool,
    saved_scale_index: usize,
    saved_resolution_index: usize,
    saved_orientation_index: usize,
}

impl Default for DisplayState {
    fn default() -> Self {
        Self {
            brightness_pct: 80,
            night_light: false,
            hdr_enabled: false,
            scale_index: 0,
            resolution_index: 0,
            orientation_index: 0,
            refresh_rate_hz: 60,
            identify_banner_visible: false,
            pending_changes: false,
            saved_scale_index: 0,
            saved_resolution_index: 0,
            saved_orientation_index: 0,
        }
    }
}

impl DisplayState {
    pub fn current_scale_pct(&self) -> u16 {
        DISPLAY_SCALES[self.scale_index.min(DISPLAY_SCALES.len() - 1)]
    }

    pub fn current_resolution(&self) -> (u32, u32, &'static str) {
        DISPLAY_RESOLUTIONS[self.resolution_index.min(DISPLAY_RESOLUTIONS.len() - 1)]
    }

    pub fn current_orientation(&self) -> &'static str {
        DISPLAY_ORIENTATIONS[self.orientation_index.min(DISPLAY_ORIENTATIONS.len() - 1)]
    }
}

/// Personalization category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PersonalizationState {
    pub dark_mode: bool,
    pub mica_transparency: bool,
    pub accent_color_index: usize,
    pub selected_theme_index: usize,
    pub taskbar_alignment: TaskbarAlignment,
    pub show_widgets: bool,
    pub show_task_view: bool,
}

impl Default for PersonalizationState {
    fn default() -> Self {
        Self {
            dark_mode: false,
            mica_transparency: true,
            accent_color_index: 0,
            selected_theme_index: 0,
            taskbar_alignment: TaskbarAlignment::Center,
            show_widgets: true,
            show_task_view: true,
        }
    }
}

impl PersonalizationState {
    pub fn accent_rgba(&self) -> [u8; 4] {
        let swatch = WIN11_ACCENT_SWATCHES[self.accent_color_index % WIN11_ACCENT_SWATCHES.len()];
        if self.dark_mode {
            swatch.2
        } else {
            swatch.1
        }
    }

    pub fn accent_name(&self) -> &'static str {
        WIN11_ACCENT_SWATCHES[self.accent_color_index % WIN11_ACCENT_SWATCHES.len()].0
    }

    pub fn active_theme(&self) -> Win11ThemePreset {
        WIN11_THEME_PRESETS[self.selected_theme_index % WIN11_THEME_PRESETS.len()]
    }
}

/// Describes a rendered WinUI 3 settings card in the active content pane.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettingsCardDescriptor {
    pub id: u32,
    pub title: String,
    pub subtitle: String,
    pub value_badge: Option<String>,
    pub toggle_state: Option<bool>,
    pub chevron: bool,
}

/// Search match returned by the WinUI 3 Find a setting box.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettingsSearchResult {
    pub title: &'static str,
    pub subtitle: &'static str,
    pub target_page: SettingsPage,
}

const SEARCH_INDEX: &[SettingsSearchResult] = &[
    SettingsSearchResult {
        title: "Display",
        subtitle: "Monitors, brightness, night light, display profile",
        target_page: SettingsPage::SystemDisplay,
    },
    SettingsSearchResult {
        title: "Brightness & color",
        subtitle: "Adjust brightness, Night light, and HDR",
        target_page: SettingsPage::SystemDisplay,
    },
    SettingsSearchResult {
        title: "Display resolution",
        subtitle: "Change scale, resolution, and orientation",
        target_page: SettingsPage::SystemDisplay,
    },
    SettingsSearchResult {
        title: "Sound",
        subtitle: "Volume levels, output, input, sound devices",
        target_page: SettingsPage::SystemSound,
    },
    SettingsSearchResult {
        title: "About",
        subtitle: "Device specifications, rename PC, Windows specifications",
        target_page: SettingsPage::SystemAbout,
    },
    SettingsSearchResult {
        title: "Personalization",
        subtitle: "Themes, background, colors, Mica transparency",
        target_page: SettingsPage::Category(SettingsCategory::Personalization),
    },
    SettingsSearchResult {
        title: "Colors & Dark mode",
        subtitle: "Accent color, transparency effects, color theme",
        target_page: SettingsPage::PersonalizationColors,
    },
    SettingsSearchResult {
        title: "Background & wallpaper",
        subtitle: "Background image, color, slideshow",
        target_page: SettingsPage::PersonalizationBackground,
    },
    SettingsSearchResult {
        title: "Taskbar",
        subtitle: "Taskbar behaviors, center alignment, widgets",
        target_page: SettingsPage::PersonalizationTaskbar,
    },
    SettingsSearchResult {
        title: "Accounts (Darcy Reed)",
        subtitle: "Your info, sign-in options, Windows backup",
        target_page: SettingsPage::Category(SettingsCategory::Accounts),
    },
    SettingsSearchResult {
        title: "Your info",
        subtitle: "Darcy Reed Administrator profile and avatar",
        target_page: SettingsPage::AccountsYourInfo,
    },
    SettingsSearchResult {
        title: "Windows Update",
        subtitle: "Check for updates, update history",
        target_page: SettingsPage::Category(SettingsCategory::WindowsUpdate),
    },
];

// ---------------------------------------------------------------------------
// Computed WinUI 3 layout geometry and hit-testing
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SettingsHitTarget {
    BackButton,
    AccountHeader,
    SearchBox,
    NavCategory(SettingsCategory),
    BreadcrumbParent,
    RenamePcButton,
    IdentifyDisplayButton,
    BrightnessDecrease,
    BrightnessIncrease,
    ThemePreset(usize),
    AccentSwatch(usize),
    Card(u32),
    CardToggle(u32),
    ModalConfirm,
    ModalCancel,
}

#[derive(Clone, Debug)]
pub struct SettingsLayout {
    pub viewport: PxRect,
    pub titlebar: PxRect,
    pub back_button: PxRect,
    pub nav_rail: PxRect,
    pub account_header: PxRect,
    pub search_box: PxRect,
    pub nav_items: Vec<(SettingsCategory, PxRect)>,
    pub content_pane: PxRect,
    pub breadcrumb: PxRect,
    pub hero_rect: Option<PxRect>,
    pub rename_button: Option<PxRect>,
    pub identify_button: Option<PxRect>,
    pub brightness_dec: Option<PxRect>,
    pub brightness_inc: Option<PxRect>,
    pub brightness_bar: Option<PxRect>,
    pub theme_swatches: Vec<(usize, PxRect)>,
    pub accent_swatches: Vec<(usize, PxRect)>,
    pub cards: Vec<(u32, PxRect, Option<PxRect>)>,
    pub modal_rect: Option<PxRect>,
    pub modal_ok: Option<PxRect>,
    pub modal_cancel: Option<PxRect>,
}

// ---------------------------------------------------------------------------
// Interactive Win11SettingsRecomp state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct Win11SettingsRecomp {
    pub active_page: SettingsPage,
    pub back_stack: Vec<SettingsPage>,
    pub forward_stack: Vec<SettingsPage>,
    pub account: AccountProfile,
    pub system: SystemState,
    pub display: DisplayState,
    pub personalization: PersonalizationState,
    pub search_query: String,
    pub search_focused: bool,
    pub hovered_target: Option<SettingsHitTarget>,
    pub account_flyout_open: bool,
    pub rename_dialog_open: bool,
    pub rename_draft: String,
    pub rename_error: Option<String>,
    pub last_status_message: String,
    pub viewport_w: u32,
    pub viewport_h: u32,
    pub shell_tree: RecompDialogTree,
    pub active_page_tree: RecompDialogTree,
    pub modal_tree: Option<RecompDialogTree>,
}

impl Default for Win11SettingsRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win11SettingsRecomp {
    pub fn new() -> Self {
        let shell_tree =
            RecompDialogTree::from_spec(&DLG_SETTINGS_SHELL, 0x1000, DialogBaseUnits::SEGOE_UI_9);
        let active_page_tree =
            RecompDialogTree::from_spec(&DLG_SETTINGS_SYSTEM, 0x2000, DialogBaseUnits::SEGOE_UI_9);
        let mut this = Self {
            active_page: SettingsPage::Category(SettingsCategory::System),
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            account: AccountProfile::default(),
            system: SystemState::default(),
            display: DisplayState::default(),
            personalization: PersonalizationState::default(),
            search_query: String::new(),
            search_focused: false,
            hovered_target: None,
            account_flyout_open: false,
            rename_dialog_open: false,
            rename_draft: "VIBEOS-PC".to_string(),
            rename_error: None,
            last_status_message: "Ready".to_string(),
            viewport_w: 1024,
            viewport_h: 680,
            shell_tree,
            active_page_tree,
            modal_tree: None,
        };
        this.sync_dialog_trees();
        this
    }

    /// Navigates to `page`, pushing the current page onto the back stack.
    pub fn navigate_to(&mut self, page: SettingsPage) {
        if self.active_page == page {
            return;
        }
        self.back_stack.push(self.active_page);
        self.forward_stack.clear();
        self.active_page = page;
        self.account_flyout_open = false;
        self.rebuild_active_page_tree();
        self.sync_dialog_trees();
    }

    pub fn can_go_back(&self) -> bool {
        !self.back_stack.is_empty()
    }

    pub fn can_go_forward(&self) -> bool {
        !self.forward_stack.is_empty()
    }

    pub fn go_back(&mut self) -> bool {
        if let Some(prev) = self.back_stack.pop() {
            self.forward_stack.push(self.active_page);
            self.active_page = prev;
            self.rebuild_active_page_tree();
            self.sync_dialog_trees();
            true
        } else {
            false
        }
    }

    pub fn go_forward(&mut self) -> bool {
        if let Some(next) = self.forward_stack.pop() {
            self.back_stack.push(self.active_page);
            self.active_page = next;
            self.rebuild_active_page_tree();
            self.sync_dialog_trees();
            true
        } else {
            false
        }
    }

    /// Routes authentic Windows 11 `ms-settings:` URIs to the matching page.
    pub fn navigate_uri(&mut self, uri: &str) -> bool {
        let normalized = uri.trim().to_ascii_lowercase();
        let target = match normalized.as_str() {
            "ms-settings:" | "ms-settings:home" => SettingsPage::Category(SettingsCategory::Home),
            "ms-settings:system" => SettingsPage::Category(SettingsCategory::System),
            "ms-settings:display" => SettingsPage::SystemDisplay,
            "ms-settings:sound" => SettingsPage::SystemSound,
            "ms-settings:about" => SettingsPage::SystemAbout,
            "ms-settings:bluetooth" => SettingsPage::Category(SettingsCategory::Bluetooth),
            "ms-settings:network" => SettingsPage::Category(SettingsCategory::Network),
            "ms-settings:personalization" | "ms-settings:themes" => {
                SettingsPage::Category(SettingsCategory::Personalization)
            }
            "ms-settings:colors" | "ms-settings:personalization-colors" => {
                SettingsPage::PersonalizationColors
            }
            "ms-settings:personalization-background" => SettingsPage::PersonalizationBackground,
            "ms-settings:taskbar" => SettingsPage::PersonalizationTaskbar,
            "ms-settings:appsfeatures" => SettingsPage::Category(SettingsCategory::Apps),
            "ms-settings:accounts" => SettingsPage::Category(SettingsCategory::Accounts),
            "ms-settings:yourinfo" => SettingsPage::AccountsYourInfo,
            "ms-settings:dateandtime" => SettingsPage::Category(SettingsCategory::TimeLanguage),
            "ms-settings:gaming-gamebar" => SettingsPage::Category(SettingsCategory::Gaming),
            "ms-settings:easeofaccess-display" => {
                SettingsPage::Category(SettingsCategory::Accessibility)
            }
            "ms-settings:privacy" => SettingsPage::Category(SettingsCategory::PrivacySecurity),
            "ms-settings:windowsupdate" => SettingsPage::Category(SettingsCategory::WindowsUpdate),
            _ => return false,
        };
        self.navigate_to(target);
        true
    }

    /// Filters indexed settings by the current search query (case-insensitive).
    pub fn filtered_search_results(&self) -> Vec<SettingsSearchResult> {
        let q = self.search_query.trim().to_ascii_lowercase();
        if q.is_empty() {
            return Vec::new();
        }
        SEARCH_INDEX
            .iter()
            .filter(|entry| {
                entry.title.to_ascii_lowercase().contains(&q)
                    || entry.subtitle.to_ascii_lowercase().contains(&q)
            })
            .cloned()
            .collect()
    }

    pub fn set_search_query(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
        self.sync_dialog_trees();
    }

    /// Applies one of the 6 Windows 11 Personalization theme presets.
    pub fn apply_theme_preset(&mut self, index: usize) {
        let idx = index % WIN11_THEME_PRESETS.len();
        let preset = WIN11_THEME_PRESETS[idx];
        self.personalization.selected_theme_index = idx;
        self.personalization.dark_mode = preset.dark_mode;
        self.personalization.accent_color_index = preset.accent_index;
        self.last_status_message = format!("Applied theme {}", preset.name);
        self.sync_dialog_trees();
    }

    pub fn set_dark_mode(&mut self, dark: bool) {
        self.personalization.dark_mode = dark;
        self.last_status_message = if dark {
            "Switched app mode to Dark".to_string()
        } else {
            "Switched app mode to Light".to_string()
        };
        self.sync_dialog_trees();
    }

    pub fn set_mica_transparency(&mut self, enabled: bool) {
        self.personalization.mica_transparency = enabled;
        self.last_status_message = if enabled {
            "Transparency effects (Mica) enabled".to_string()
        } else {
            "Transparency effects (Mica) disabled".to_string()
        };
        self.sync_dialog_trees();
    }

    pub fn set_accent_color(&mut self, index: usize) {
        self.personalization.accent_color_index = index % WIN11_ACCENT_SWATCHES.len();
        self.last_status_message = format!("Accent color: {}", self.personalization.accent_name());
        self.sync_dialog_trees();
    }

    pub fn set_brightness(&mut self, pct: u8) {
        self.display.brightness_pct = pct.min(100);
        self.last_status_message = format!("Brightness set to {}%", self.display.brightness_pct);
        self.sync_dialog_trees();
    }

    pub fn adjust_brightness(&mut self, delta: i16) {
        let next = (self.display.brightness_pct as i16 + delta).clamp(0, 100) as u8;
        self.set_brightness(next);
    }

    pub fn set_display_scale(&mut self, scale_index: usize) {
        if scale_index < DISPLAY_SCALES.len() {
            self.display.scale_index = scale_index;
            self.display.pending_changes = true;
            self.sync_dialog_trees();
        }
    }

    pub fn set_display_resolution(&mut self, res_index: usize) {
        if res_index < DISPLAY_RESOLUTIONS.len() {
            self.display.resolution_index = res_index;
            self.display.pending_changes = true;
            self.sync_dialog_trees();
        }
    }

    pub fn set_display_orientation(&mut self, orient_index: usize) {
        if orient_index < DISPLAY_ORIENTATIONS.len() {
            self.display.orientation_index = orient_index;
            self.display.pending_changes = true;
            self.sync_dialog_trees();
        }
    }

    pub fn commit_display_changes(&mut self) {
        self.display.saved_scale_index = self.display.scale_index;
        self.display.saved_resolution_index = self.display.resolution_index;
        self.display.saved_orientation_index = self.display.orientation_index;
        self.display.pending_changes = false;
        self.last_status_message = format!(
            "Display applied: {} at {}%",
            self.display.current_resolution().2,
            self.display.current_scale_pct()
        );
        self.sync_dialog_trees();
    }

    pub fn revert_display_changes(&mut self) {
        self.display.scale_index = self.display.saved_scale_index;
        self.display.resolution_index = self.display.saved_resolution_index;
        self.display.orientation_index = self.display.saved_orientation_index;
        self.display.pending_changes = false;
        self.last_status_message = "Reverted display settings".to_string();
        self.sync_dialog_trees();
    }

    pub fn open_rename_dialog(&mut self) {
        self.rename_dialog_open = true;
        self.rename_draft = self.system.pc_name.clone();
        self.rename_error = None;
        self.modal_tree = Some(RecompDialogTree::from_spec(
            &DLG_SETTINGS_RENAME_PC,
            0x3000,
            DialogBaseUnits::SEGOE_UI_9,
        ));
        self.sync_dialog_trees();
    }

    pub fn set_rename_draft(&mut self, draft: impl Into<String>) {
        self.rename_draft = draft.into();
        self.rename_error = None;
        self.sync_dialog_trees();
    }

    /// Validates and commits the new PC name using Windows NetBIOS hostname rules.
    pub fn commit_rename_dialog(&mut self) -> Result<(), &'static str> {
        let trimmed = self.rename_draft.trim();
        if trimmed.is_empty() || trimmed.len() > 15 {
            let msg = "PC name must be 1 to 15 characters.";
            self.rename_error = Some(msg.to_string());
            return Err(msg);
        }
        if !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
            || trimmed.starts_with('-')
            || trimmed.ends_with('-')
        {
            let msg = "Use only letters, numbers, and interior hyphens.";
            self.rename_error = Some(msg.to_string());
            return Err(msg);
        }
        self.system.pc_name = trimmed.to_ascii_uppercase();
        self.rename_dialog_open = false;
        self.rename_error = None;
        self.modal_tree = None;
        self.last_status_message = format!("PC renamed to {}", self.system.pc_name);
        self.sync_dialog_trees();
        Ok(())
    }

    pub fn cancel_rename_dialog(&mut self) {
        self.rename_dialog_open = false;
        self.rename_error = None;
        self.modal_tree = None;
    }

    /// Dispatches a Win32 `WM_SIZE` resize event.
    pub fn handle_wm_size(&mut self, width: u32, height: u32) {
        self.viewport_w = width.max(320);
        self.viewport_h = height.max(240);
    }

    /// Dispatches a Win32 `WM_COMMAND` control or menu identifier.
    pub fn handle_wm_command(&mut self, cmd_id: u32) -> bool {
        if let Some(cat) = SettingsCategory::from_control_id(cmd_id) {
            self.navigate_to(SettingsPage::Category(cat));
            return true;
        }
        match cmd_id {
            IDC_NAV_BACK => self.go_back(),
            IDC_NAV_FORWARD => self.go_forward(),
            IDC_SYS_RENAME_BTN => {
                self.open_rename_dialog();
                true
            }
            IDC_SYS_CARD_DISPLAY => {
                self.navigate_to(SettingsPage::SystemDisplay);
                true
            }
            IDC_SYS_CARD_SOUND => {
                self.navigate_to(SettingsPage::SystemSound);
                true
            }
            IDC_SYS_CARD_NOTIFICATIONS => {
                self.system.notifications_enabled = !self.system.notifications_enabled;
                self.sync_dialog_trees();
                true
            }
            IDC_SYS_CARD_NEARBY => {
                self.system.nearby_sharing_enabled = !self.system.nearby_sharing_enabled;
                self.sync_dialog_trees();
                true
            }
            IDC_SYS_CARD_MULTITASKING => {
                self.system.snap_windows_enabled = !self.system.snap_windows_enabled;
                self.sync_dialog_trees();
                true
            }
            IDC_SYS_CARD_POWER => {
                self.system.power_mode = match self.system.power_mode {
                    PowerMode::BestPowerEfficiency => PowerMode::Balanced,
                    PowerMode::Balanced => PowerMode::BestPerformance,
                    PowerMode::BestPerformance => PowerMode::BestPowerEfficiency,
                };
                self.sync_dialog_trees();
                true
            }
            IDC_SYS_CARD_ABOUT => {
                self.navigate_to(SettingsPage::SystemAbout);
                true
            }
            IDC_DISP_IDENTIFY_BTN | IDM_DISP_IDENTIFY => {
                self.display.identify_banner_visible = !self.display.identify_banner_visible;
                self.last_status_message = "Identified Display 1".to_string();
                true
            }
            IDC_DISP_BRIGHTNESS_DEC => {
                self.adjust_brightness(-10);
                true
            }
            IDC_DISP_BRIGHTNESS_INC => {
                self.adjust_brightness(10);
                true
            }
            IDC_DISP_NIGHT_LIGHT => {
                self.display.night_light = !self.display.night_light;
                self.sync_dialog_trees();
                true
            }
            IDC_DISP_HDR => {
                self.display.hdr_enabled = !self.display.hdr_enabled;
                self.sync_dialog_trees();
                true
            }
            IDC_DISP_SCALE_COMBO => {
                let next = (self.display.scale_index + 1) % DISPLAY_SCALES.len();
                self.set_display_scale(next);
                true
            }
            IDC_DISP_RES_COMBO => {
                let next = (self.display.resolution_index + 1) % DISPLAY_RESOLUTIONS.len();
                self.set_display_resolution(next);
                true
            }
            IDC_DISP_ORIENT_COMBO => {
                let next = (self.display.orientation_index + 1) % DISPLAY_ORIENTATIONS.len();
                self.set_display_orientation(next);
                true
            }
            IDC_DISP_APPLY_BTN => {
                self.commit_display_changes();
                true
            }
            IDC_DISP_REVERT_BTN => {
                self.revert_display_changes();
                true
            }
            IDC_PERS_THEME_LIGHT => {
                self.apply_theme_preset(0);
                true
            }
            IDC_PERS_THEME_DARK => {
                self.apply_theme_preset(1);
                true
            }
            IDC_PERS_THEME_GLOW => {
                self.apply_theme_preset(2);
                true
            }
            IDC_PERS_THEME_MOTION => {
                self.apply_theme_preset(3);
                true
            }
            IDC_PERS_THEME_SUNRISE => {
                self.apply_theme_preset(4);
                true
            }
            IDC_PERS_THEME_FLOW => {
                self.apply_theme_preset(5);
                true
            }
            IDC_PERS_DARK_MODE_CHK => {
                self.set_dark_mode(!self.personalization.dark_mode);
                true
            }
            IDC_PERS_MICA_CHK => {
                self.set_mica_transparency(!self.personalization.mica_transparency);
                true
            }
            IDC_PERS_CARD_BACKGROUND => {
                self.navigate_to(SettingsPage::PersonalizationBackground);
                true
            }
            IDC_PERS_CARD_COLORS | IDM_THEME_CUSTOMIZE => {
                self.navigate_to(SettingsPage::PersonalizationColors);
                true
            }
            IDC_PERS_CARD_TASKBAR => {
                self.navigate_to(SettingsPage::PersonalizationTaskbar);
                true
            }
            IDC_ACCT_CARD_YOUR_INFO | IDM_ACCT_CHANGE_SETTINGS => {
                self.navigate_to(SettingsPage::AccountsYourInfo);
                true
            }
            IDC_ACCT_CARD_BACKUP => {
                self.account.windows_backup_enabled = !self.account.windows_backup_enabled;
                self.sync_dialog_trees();
                true
            }
            IDC_ACCT_CARD_SIGNIN => {
                self.account.sign_in_pin_enabled = !self.account.sign_in_pin_enabled;
                self.sync_dialog_trees();
                true
            }
            IDM_ACCT_MANAGE => {
                self.last_status_message = "Opened Darcy Reed account management".to_string();
                self.account_flyout_open = false;
                true
            }
            IDM_ACCT_LOCK => {
                self.last_status_message = "Session locked for Darcy Reed".to_string();
                self.account_flyout_open = false;
                true
            }
            IDM_ACCT_SIGN_OUT => {
                self.last_status_message = "Sign out requested for Darcy Reed".to_string();
                self.account_flyout_open = false;
                true
            }
            IDM_NAV_COPY_URI => {
                self.last_status_message = format!("Copied {}", self.active_page.uri());
                true
            }
            IDOK if self.rename_dialog_open => self.commit_rename_dialog().is_ok(),
            IDCANCEL if self.rename_dialog_open => {
                self.cancel_rename_dialog();
                true
            }
            _ => false,
        }
    }

    /// Translates a keyboard shortcut through `ACCELERATORS`.
    pub fn handle_accelerator(&mut self, virt_mods: u16, key: u16) -> bool {
        let required = virt_mods | FVIRTKEY;
        let Some(accel) = ACCELERATORS
            .iter()
            .find(|a| a.virt == required && a.key == key)
        else {
            return false;
        };
        match accel.cmd {
            IDM_ACCEL_BACK => self.go_back(),
            IDM_ACCEL_FORWARD => self.go_forward(),
            IDM_ACCEL_FOCUS_SEARCH => {
                self.search_focused = true;
                true
            }
            IDM_ACCEL_ESCAPE => {
                if self.rename_dialog_open {
                    self.cancel_rename_dialog();
                    true
                } else if self.account_flyout_open {
                    self.account_flyout_open = false;
                    true
                } else if !self.search_query.is_empty() {
                    self.set_search_query("");
                    self.search_focused = false;
                    true
                } else {
                    false
                }
            }
            IDM_ACCEL_REFRESH => {
                self.sync_dialog_trees();
                self.last_status_message = format!("Refreshed {}", self.active_page.breadcrumb());
                true
            }
            IDM_ACCEL_TOGGLE_DARK => {
                self.set_dark_mode(!self.personalization.dark_mode);
                true
            }
            IDM_ACCEL_HOME => {
                self.navigate_to(SettingsPage::Category(SettingsCategory::Home));
                true
            }
            IDM_ACCEL_SYSTEM => {
                self.navigate_to(SettingsPage::Category(SettingsCategory::System));
                true
            }
            IDM_ACCEL_PERSONALIZATION => {
                self.navigate_to(SettingsPage::Category(SettingsCategory::Personalization));
                true
            }
            IDM_ACCEL_ACCOUNTS => {
                self.navigate_to(SettingsPage::Category(SettingsCategory::Accounts));
                true
            }
            IDM_ACCEL_WINDOWS_UPDATE => {
                self.navigate_to(SettingsPage::Category(SettingsCategory::WindowsUpdate));
                true
            }
            _ => false,
        }
    }

    /// Returns the list of WinUI 3 settings cards for the currently active page.
    pub fn active_cards(&self) -> Vec<SettingsCardDescriptor> {
        match self.active_page {
            SettingsPage::Category(SettingsCategory::Home) => vec![
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_DISPLAY,
                    title: "Display".to_string(),
                    subtitle: format!(
                        "{}, {}% scale, brightness {}%",
                        self.display.current_resolution().2,
                        self.display.current_scale_pct(),
                        self.display.brightness_pct
                    ),
                    value_badge: None,
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_CARD_COLORS,
                    title: "Personalize your device".to_string(),
                    subtitle: format!(
                        "Theme: {}, Accent: {}",
                        self.personalization.active_theme().name,
                        self.personalization.accent_name()
                    ),
                    value_badge: Some(if self.personalization.dark_mode {
                        "Dark".to_string()
                    } else {
                        "Light".to_string()
                    }),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_ACCT_CARD_YOUR_INFO,
                    title: format!("Account: {}", self.account.display_name),
                    subtitle: format!("{} ({})", self.account.email, self.account.role),
                    value_badge: None,
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_NAV_WINDOWS_UPDATE,
                    title: "Windows Update".to_string(),
                    subtitle: format!(
                        "{} {} (OS Build {})",
                        self.system.os_edition, self.system.os_version, self.system.os_build
                    ),
                    value_badge: Some("Up to date".to_string()),
                    toggle_state: None,
                    chevron: true,
                },
            ],
            SettingsPage::Category(SettingsCategory::System) => vec![
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_DISPLAY,
                    title: "Display".to_string(),
                    subtitle: "Monitors, brightness, night light, display profile".to_string(),
                    value_badge: Some(format!("{}%", self.display.brightness_pct)),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_SOUND,
                    title: "Sound".to_string(),
                    subtitle: "Volume levels, output, input, sound devices".to_string(),
                    value_badge: Some(if self.system.sound_muted {
                        "Muted".to_string()
                    } else {
                        format!("{}%", self.system.sound_volume_pct)
                    }),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_NOTIFICATIONS,
                    title: "Notifications".to_string(),
                    subtitle: "Alerts from apps and system, do not disturb".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.system.notifications_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_POWER,
                    title: "Power & battery".to_string(),
                    subtitle: "Sleep, battery usage, power mode".to_string(),
                    value_badge: Some(self.system.power_mode.label().to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_STORAGE,
                    title: "Storage".to_string(),
                    subtitle: format!(
                        "{} GB used of {} GB on Local Disk (C:)",
                        self.system.storage_used_gb, self.system.storage_total_gb
                    ),
                    value_badge: None,
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_NEARBY,
                    title: "Nearby sharing".to_string(),
                    subtitle: "Discoverability, received files location".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.system.nearby_sharing_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_MULTITASKING,
                    title: "Multitasking".to_string(),
                    subtitle: "Snap windows, desktops, task switching".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.system.snap_windows_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_ABOUT,
                    title: "About".to_string(),
                    subtitle: format!(
                        "{} ({} {})",
                        self.system.pc_name, self.system.os_edition, self.system.os_version
                    ),
                    value_badge: None,
                    toggle_state: None,
                    chevron: true,
                },
            ],
            SettingsPage::SystemDisplay => vec![
                SettingsCardDescriptor {
                    id: IDC_DISP_NIGHT_LIGHT,
                    title: "Night light".to_string(),
                    subtitle: "Use warmer colors to help block blue light".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.display.night_light),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_DISP_HDR,
                    title: "HDR".to_string(),
                    subtitle: "More about HDR and display capabilities".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.display.hdr_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_DISP_SCALE_COMBO,
                    title: "Scale".to_string(),
                    subtitle: "Change the size of text, apps, and other items".to_string(),
                    value_badge: Some(format!("{}%", self.display.current_scale_pct())),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_DISP_RES_COMBO,
                    title: "Display resolution".to_string(),
                    subtitle: "Adjust the resolution to fit your connected monitor".to_string(),
                    value_badge: Some(self.display.current_resolution().2.to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_DISP_ORIENT_COMBO,
                    title: "Display orientation".to_string(),
                    subtitle: "Landscape or Portrait monitor rotation".to_string(),
                    value_badge: Some(self.display.current_orientation().to_string()),
                    toggle_state: None,
                    chevron: true,
                },
            ],
            SettingsPage::SystemSound => vec![SettingsCardDescriptor {
                id: IDC_SYS_CARD_SOUND,
                title: "Speakers (vibeOS HD Audio)".to_string(),
                subtitle: "Output volume and audio enhancements".to_string(),
                value_badge: Some(format!("{}%", self.system.sound_volume_pct)),
                toggle_state: Some(!self.system.sound_muted),
                chevron: false,
            }],
            SettingsPage::SystemAbout => vec![
                SettingsCardDescriptor {
                    id: IDC_SYS_RENAME_BTN,
                    title: "Device name".to_string(),
                    subtitle: format!("{} (click Rename to change)", self.system.pc_name),
                    value_badge: Some("Rename".to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_ABOUT,
                    title: "Windows specifications".to_string(),
                    subtitle: format!(
                        "{}, Version {}, OS build {}",
                        self.system.os_edition, self.system.os_version, self.system.os_build
                    ),
                    value_badge: None,
                    toggle_state: None,
                    chevron: false,
                },
            ],
            SettingsPage::Category(SettingsCategory::Personalization) => vec![
                SettingsCardDescriptor {
                    id: IDC_PERS_DARK_MODE_CHK,
                    title: "Dark mode".to_string(),
                    subtitle: "Switch Windows and app surfaces between Light and Dark".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.personalization.dark_mode),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_MICA_CHK,
                    title: "Transparency effects".to_string(),
                    subtitle: "Mica and Acrylic backdrop translucency in windows".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.personalization.mica_transparency),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_CARD_BACKGROUND,
                    title: "Background".to_string(),
                    subtitle: "Background image, color, slideshow".to_string(),
                    value_badge: Some(self.personalization.active_theme().name.to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_CARD_COLORS,
                    title: "Colors".to_string(),
                    subtitle: "Accent color, transparency effects, color theme".to_string(),
                    value_badge: Some(self.personalization.accent_name().to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_CARD_TASKBAR,
                    title: "Taskbar".to_string(),
                    subtitle: "Taskbar behaviors, system pins, alignment".to_string(),
                    value_badge: Some(self.personalization.taskbar_alignment.label().to_string()),
                    toggle_state: None,
                    chevron: true,
                },
            ],
            SettingsPage::PersonalizationColors => vec![
                SettingsCardDescriptor {
                    id: IDC_PERS_DARK_MODE_CHK,
                    title: "Choose your mode".to_string(),
                    subtitle: "Toggle Light and Dark WinUI 3 surfaces".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.personalization.dark_mode),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_MICA_CHK,
                    title: "Transparency effects".to_string(),
                    subtitle: "Windows and surfaces appear translucent with Mica".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.personalization.mica_transparency),
                    chevron: false,
                },
            ],
            SettingsPage::PersonalizationBackground => vec![SettingsCardDescriptor {
                id: IDC_PERS_CARD_BACKGROUND,
                title: "Personalize your background".to_string(),
                subtitle: format!("Active theme: {}", self.personalization.active_theme().name),
                value_badge: Some("Picture".to_string()),
                toggle_state: None,
                chevron: false,
            }],
            SettingsPage::PersonalizationTaskbar => vec![SettingsCardDescriptor {
                id: IDC_PERS_CARD_TASKBAR,
                title: "Taskbar alignment".to_string(),
                subtitle: "Align Start and pinned icons on the taskbar".to_string(),
                value_badge: Some(self.personalization.taskbar_alignment.label().to_string()),
                toggle_state: Some(self.personalization.taskbar_alignment == TaskbarAlignment::Center),
                chevron: false,
            }],
            SettingsPage::Category(SettingsCategory::Accounts) | SettingsPage::AccountsYourInfo => {
                vec![
                    SettingsCardDescriptor {
                        id: IDC_ACCT_CARD_YOUR_INFO,
                        title: "Your info".to_string(),
                        subtitle: format!(
                            "{} ({}) - {}",
                            self.account.display_name, self.account.role, self.account.email
                        ),
                        value_badge: None,
                        toggle_state: None,
                        chevron: true,
                    },
                    SettingsCardDescriptor {
                        id: IDC_ACCT_CARD_SIGNIN,
                        title: "Sign-in options".to_string(),
                        subtitle: "Windows Hello PIN, security key, password".to_string(),
                        value_badge: None,
                        toggle_state: Some(self.account.sign_in_pin_enabled),
                        chevron: false,
                    },
                    SettingsCardDescriptor {
                        id: IDC_ACCT_CARD_BACKUP,
                        title: "Windows backup".to_string(),
                        subtitle: "Sync Darcy Reed settings, apps, and preferences".to_string(),
                        value_badge: None,
                        toggle_state: Some(self.account.windows_backup_enabled),
                        chevron: false,
                    },
                    SettingsCardDescriptor {
                        id: IDC_ACCT_CARD_EMAIL,
                        title: "Email & accounts".to_string(),
                        subtitle: "Accounts used by email, calendar, and contacts".to_string(),
                        value_badge: Some("1 account".to_string()),
                        toggle_state: None,
                        chevron: true,
                    },
                ]
            }
            SettingsPage::Category(cat) => vec![SettingsCardDescriptor {
                id: cat.control_id(),
                title: cat.label().to_string(),
                subtitle: format!("Configure {} preferences ({})", cat.label(), cat.uri()),
                value_badge: Some("Ready".to_string()),
                toggle_state: None,
                chevron: true,
            }],
        }
    }

    /// Computes WinUI 3 Mica layout geometry for the given viewport dimensions.
    pub fn compute_layout(&self, width: u32, height: u32) -> SettingsLayout {
        let w = width as i32;
        let h = height as i32;
        let title_h = 36;
        let rail_w = if w >= 900 { 268 } else { 220 }.min((w / 3).max(180));

        let viewport = PxRect { x: 0, y: 0, w, h };
        let titlebar = PxRect {
            x: 0,
            y: 0,
            w,
            h: title_h,
        };
        let back_button = PxRect {
            x: 8,
            y: 4,
            w: 36,
            h: 28,
        };
        let nav_rail = PxRect {
            x: 0,
            y: title_h,
            w: rail_w,
            h: (h - title_h).max(0),
        };
        let account_header = PxRect {
            x: 12,
            y: title_h + 8,
            w: (rail_w - 24).max(80),
            h: 58,
        };
        let search_box = PxRect {
            x: 12,
            y: account_header.y + account_header.h + 10,
            w: (rail_w - 24).max(80),
            h: 32,
        };

        let mut nav_items = Vec::with_capacity(SettingsCategory::ALL.len());
        let mut ny = search_box.y + search_box.h + 14;
        for &cat in &SettingsCategory::ALL {
            let rect = PxRect {
                x: 10,
                y: ny,
                w: (rail_w - 20).max(80),
                h: 34,
            };
            nav_items.push((cat, rect));
            ny += 38;
        }

        let content_pane = PxRect {
            x: rail_w,
            y: title_h,
            w: (w - rail_w).max(0),
            h: (h - title_h).max(0),
        };
        let pad_x = 28;
        let inner_x = content_pane.x + pad_x;
        let inner_w = (content_pane.w - pad_x * 2).max(160);

        let breadcrumb = PxRect {
            x: inner_x,
            y: title_h + 16,
            w: inner_w,
            h: 34,
        };

        let mut cursor_y = breadcrumb.y + breadcrumb.h + 12;
        let mut hero_rect = None;
        let mut rename_button = None;
        let mut identify_button = None;
        let mut brightness_dec = None;
        let mut brightness_inc = None;
        let mut brightness_bar = None;
        let mut theme_swatches = Vec::new();
        let mut accent_swatches = Vec::new();

        match self.active_page {
            SettingsPage::Category(SettingsCategory::System) => {
                let hero = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: inner_w,
                    h: 76,
                };
                rename_button = Some(PxRect {
                    x: hero.x + hero.w - 104,
                    y: hero.y + 22,
                    w: 88,
                    h: 32,
                });
                hero_rect = Some(hero);
                cursor_y += hero.h + 14;
            }
            SettingsPage::SystemDisplay => {
                let hero = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: inner_w,
                    h: 112,
                };
                identify_button = Some(PxRect {
                    x: hero.x + hero.w - 96,
                    y: hero.y + hero.h - 38,
                    w: 82,
                    h: 28,
                });
                hero_rect = Some(hero);
                cursor_y += hero.h + 12;

                // Brightness control strip.
                let bar_y = cursor_y;
                brightness_dec = Some(PxRect {
                    x: inner_x + inner_w - 72,
                    y: bar_y + 10,
                    w: 30,
                    h: 26,
                });
                brightness_inc = Some(PxRect {
                    x: inner_x + inner_w - 36,
                    y: bar_y + 10,
                    w: 30,
                    h: 26,
                });
                brightness_bar = Some(PxRect {
                    x: inner_x + 124,
                    y: bar_y + 15,
                    w: (inner_w - 210).max(60),
                    h: 16,
                });
                cursor_y += 50;
            }
            SettingsPage::Category(SettingsCategory::Personalization) => {
                let hero = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: inner_w,
                    h: 116,
                };
                let swatch_start_x = hero.x + 180;
                let swatch_w = ((hero.w - 196) / 3).clamp(64, 120);
                for idx in 0..WIN11_THEME_PRESETS.len() {
                    let col = (idx % 3) as i32;
                    let row = (idx / 3) as i32;
                    theme_swatches.push((
                        idx,
                        PxRect {
                            x: swatch_start_x + col * (swatch_w + 8),
                            y: hero.y + 10 + row * 48,
                            w: swatch_w,
                            h: 40,
                        },
                    ));
                }
                hero_rect = Some(hero);
                cursor_y += hero.h + 14;
            }
            SettingsPage::PersonalizationColors => {
                let hero = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: inner_w,
                    h: 64,
                };
                for idx in 0..WIN11_ACCENT_SWATCHES.len() {
                    accent_swatches.push((
                        idx,
                        PxRect {
                            x: hero.x + 14 + (idx as i32) * 44,
                            y: hero.y + 14,
                            w: 36,
                            h: 36,
                        },
                    ));
                }
                hero_rect = Some(hero);
                cursor_y += hero.h + 14;
            }
            SettingsPage::Category(SettingsCategory::Accounts) | SettingsPage::AccountsYourInfo => {
                let hero = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: inner_w,
                    h: 76,
                };
                hero_rect = Some(hero);
                cursor_y += hero.h + 14;
            }
            _ => {}
        }

        let card_defs = self.active_cards();
        let mut cards = Vec::with_capacity(card_defs.len());
        for card in &card_defs {
            let rect = PxRect {
                x: inner_x,
                y: cursor_y,
                w: inner_w,
                h: 56,
            };
            let toggle_rect = card.toggle_state.map(|_| PxRect {
                x: rect.x + rect.w - 60,
                y: rect.y + 17,
                w: 44,
                h: 22,
            });
            cards.push((card.id, rect, toggle_rect));
            cursor_y += 62;
        }

        let (modal_rect, modal_ok, modal_cancel) = if self.rename_dialog_open {
            let mw = 360.min(w - 40);
            let mh = 180;
            let mr = PxRect {
                x: (w - mw) / 2,
                y: (h - mh) / 2,
                w: mw,
                h: mh,
            };
            let ok = PxRect {
                x: mr.x + mr.w - 196,
                y: mr.y + mr.h - 46,
                w: 88,
                h: 30,
            };
            let cancel = PxRect {
                x: mr.x + mr.w - 100,
                y: mr.y + mr.h - 46,
                w: 88,
                h: 30,
            };
            (Some(mr), Some(ok), Some(cancel))
        } else {
            (None, None, None)
        };

        SettingsLayout {
            viewport,
            titlebar,
            back_button,
            nav_rail,
            account_header,
            search_box,
            nav_items,
            content_pane,
            breadcrumb,
            hero_rect,
            rename_button,
            identify_button,
            brightness_dec,
            brightness_inc,
            brightness_bar,
            theme_swatches,
            accent_swatches,
            cards,
            modal_rect,
            modal_ok,
            modal_cancel,
        }
    }

    /// Performs interactive WinUI 3 hit-testing at `(x, y)` in viewport coordinates.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<SettingsHitTarget> {
        let layout = self.compute_layout(self.viewport_w, self.viewport_h);
        if self.rename_dialog_open {
            if let Some(ok) = layout.modal_ok {
                if ok.contains(x, y) {
                    return Some(SettingsHitTarget::ModalConfirm);
                }
            }
            if let Some(cancel) = layout.modal_cancel {
                if cancel.contains(x, y) {
                    return Some(SettingsHitTarget::ModalCancel);
                }
            }
            return None;
        }
        if layout.back_button.contains(x, y) {
            return Some(SettingsHitTarget::BackButton);
        }
        if layout.account_header.contains(x, y) {
            return Some(SettingsHitTarget::AccountHeader);
        }
        if layout.search_box.contains(x, y) {
            return Some(SettingsHitTarget::SearchBox);
        }
        for (cat, rect) in &layout.nav_items {
            if rect.contains(x, y) {
                return Some(SettingsHitTarget::NavCategory(*cat));
            }
        }
        if layout.breadcrumb.contains(x, y)
            && !matches!(self.active_page, SettingsPage::Category(_))
        {
            return Some(SettingsHitTarget::BreadcrumbParent);
        }
        if let Some(r) = layout.rename_button {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::RenamePcButton);
            }
        }
        if let Some(r) = layout.identify_button {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::IdentifyDisplayButton);
            }
        }
        if let Some(r) = layout.brightness_dec {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::BrightnessDecrease);
            }
        }
        if let Some(r) = layout.brightness_inc {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::BrightnessIncrease);
            }
        }
        for (idx, rect) in &layout.theme_swatches {
            if rect.contains(x, y) {
                return Some(SettingsHitTarget::ThemePreset(*idx));
            }
        }
        for (idx, rect) in &layout.accent_swatches {
            if rect.contains(x, y) {
                return Some(SettingsHitTarget::AccentSwatch(*idx));
            }
        }
        for (id, rect, toggle_rect) in &layout.cards {
            if let Some(tr) = toggle_rect {
                if tr.contains(x, y) {
                    return Some(SettingsHitTarget::CardToggle(*id));
                }
            }
            if rect.contains(x, y) {
                return Some(SettingsHitTarget::Card(*id));
            }
        }
        None
    }

    pub fn handle_mouse_move(&mut self, x: i32, y: i32) {
        self.hovered_target = self.hit_test(x, y);
    }

    pub fn handle_mouse_click(&mut self, x: i32, y: i32) -> bool {
        let Some(target) = self.hit_test(x, y) else {
            self.search_focused = false;
            self.account_flyout_open = false;
            return false;
        };
        match target {
            SettingsHitTarget::BackButton => self.go_back(),
            SettingsHitTarget::AccountHeader => {
                self.account_flyout_open = !self.account_flyout_open;
                self.navigate_to(SettingsPage::Category(SettingsCategory::Accounts));
                true
            }
            SettingsHitTarget::SearchBox => {
                self.search_focused = true;
                true
            }
            SettingsHitTarget::NavCategory(cat) => {
                self.search_focused = false;
                self.navigate_to(SettingsPage::Category(cat));
                true
            }
            SettingsHitTarget::BreadcrumbParent => {
                let parent = self.active_page.parent_category();
                self.navigate_to(SettingsPage::Category(parent));
                true
            }
            SettingsHitTarget::RenamePcButton => {
                self.open_rename_dialog();
                true
            }
            SettingsHitTarget::IdentifyDisplayButton => {
                self.handle_wm_command(IDC_DISP_IDENTIFY_BTN)
            }
            SettingsHitTarget::BrightnessDecrease => {
                self.handle_wm_command(IDC_DISP_BRIGHTNESS_DEC)
            }
            SettingsHitTarget::BrightnessIncrease => {
                self.handle_wm_command(IDC_DISP_BRIGHTNESS_INC)
            }
            SettingsHitTarget::ThemePreset(idx) => {
                self.apply_theme_preset(idx);
                true
            }
            SettingsHitTarget::AccentSwatch(idx) => {
                self.set_accent_color(idx);
                true
            }
            SettingsHitTarget::Card(id) | SettingsHitTarget::CardToggle(id) => {
                self.handle_wm_command(id)
            }
            SettingsHitTarget::ModalConfirm => self.commit_rename_dialog().is_ok(),
            SettingsHitTarget::ModalCancel => {
                self.cancel_rename_dialog();
                true
            }
        }
    }

    // -----------------------------------------------------------------------
    // RecompDialogTree synchronization
    // -----------------------------------------------------------------------

    fn rebuild_active_page_tree(&mut self) {
        let spec = match self.active_page {
            SettingsPage::SystemDisplay => &DLG_SETTINGS_DISPLAY,
            SettingsPage::Category(SettingsCategory::Personalization)
            | SettingsPage::PersonalizationColors
            | SettingsPage::PersonalizationBackground
            | SettingsPage::PersonalizationTaskbar => &DLG_SETTINGS_PERSONALIZATION,
            SettingsPage::Category(SettingsCategory::Accounts)
            | SettingsPage::AccountsYourInfo => &DLG_SETTINGS_ACCOUNTS,
            _ => &DLG_SETTINGS_SYSTEM,
        };
        self.active_page_tree =
            RecompDialogTree::from_spec(spec, 0x2000, DialogBaseUnits::SEGOE_UI_9);
    }

    fn sync_dialog_trees(&mut self) {
        self.shell_tree
            .set_dlg_item_text(IDC_ACCOUNT_NAME, self.account.display_name.clone());
        self.shell_tree
            .set_dlg_item_text(IDC_ACCOUNT_EMAIL, self.account.email.clone());
        self.shell_tree.set_dlg_item_text(
            IDC_SEARCH_BOX,
            if self.search_query.is_empty() {
                "Find a setting".to_string()
            } else {
                self.search_query.clone()
            },
        );
        self.shell_tree
            .set_dlg_item_text(IDC_BREADCRUMB_TITLE, self.active_page.breadcrumb());

        self.active_page_tree
            .set_dlg_item_text(IDC_SYS_DEVICE_NAME, self.system.pc_name.clone());
        self.active_page_tree.set_dlg_item_text(
            IDC_DISP_BRIGHTNESS_LABEL,
            format!("Brightness: {}%", self.display.brightness_pct),
        );
        self.active_page_tree.set_dlg_item_text(
            IDC_DISP_SCALE_COMBO,
            format!("{}%", self.display.current_scale_pct()),
        );
        self.active_page_tree.set_dlg_item_text(
            IDC_DISP_RES_COMBO,
            self.display.current_resolution().2,
        );
        self.active_page_tree.set_dlg_item_text(
            IDC_DISP_ORIENT_COMBO,
            self.display.current_orientation(),
        );
        self.active_page_tree.set_dlg_item_text(
            IDC_PERS_PREVIEW_BOX,
            self.personalization.active_theme().name,
        );

        for child in &mut self.active_page_tree.children {
            match child.control_id {
                IDC_DISP_NIGHT_LIGHT => child.checked = self.display.night_light,
                IDC_DISP_HDR => child.checked = self.display.hdr_enabled,
                IDC_PERS_DARK_MODE_CHK => child.checked = self.personalization.dark_mode,
                IDC_PERS_MICA_CHK => child.checked = self.personalization.mica_transparency,
                _ => {}
            }
        }

        if let Some(modal) = &mut self.modal_tree {
            modal.set_dlg_item_text(
                IDC_RENAME_CURRENT_LABEL,
                format!("Current PC name: {}", self.system.pc_name),
            );
            modal.set_dlg_item_text(IDC_RENAME_EDIT, self.rename_draft.clone());
        }
    }

    // -----------------------------------------------------------------------
    // WinUI 3 Mica + uxtheme RGBA32 rendering
    // -----------------------------------------------------------------------

    /// Renders the underlying `RecompDialogTree` directly via `RecompDialogTree::render_rgba32`.
    pub fn render_dialog_tree_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = if self.personalization.dark_mode {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            ThemeEra::Win11WinUi3.palette().window_bg
        };
        self.shell_tree.render_rgba32(width, height, bg)
    }

    /// Renders the full Windows 11 Settings WinUI 3 Mica interface into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        if w == 0 || h == 0 {
            return buf;
        }

        let dark = self.personalization.dark_mode;
        let accent = self.personalization.accent_rgba();
        let theme = self.personalization.active_theme();
        let layout = self.compute_layout(width, height);

        let content_bg = if dark {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            [0xF3, 0xF3, 0xF3, 0xFF]
        };
        let card_bg = if dark {
            [0x2B, 0x2B, 0x2B, 0xFF]
        } else {
            [0xFB, 0xFB, 0xFB, 0xFF]
        };
        let card_hover = if dark {
            [0x33, 0x33, 0x33, 0xFF]
        } else {
            [0xF6, 0xF6, 0xF6, 0xFF]
        };
        let card_border = if dark {
            [0x3A, 0x3A, 0x3A, 0xFF]
        } else {
            [0xE5, 0xE5, 0xE5, 0xFF]
        };
        let text_primary = if dark {
            [0xFF, 0xFF, 0xFF, 0xFF]
        } else {
            [0x1B, 0x1B, 0x1B, 0xFF]
        };
        let text_secondary = if dark {
            [0xC5, 0xC5, 0xC5, 0xFF]
        } else {
            [0x5D, 0x5D, 0x5D, 0xFF]
        };

        // 1. Fill base window and render Mica tinted gradient on left nav rail + title bar.
        fill_rect(&mut buf, w, h, layout.viewport, content_bg);
        self.render_mica_backdrop(&mut buf, w, h, layout.nav_rail, theme, dark);
        self.render_mica_backdrop(&mut buf, w, h, layout.titlebar, theme, dark);

        // 2. Title bar: Back button and Settings caption.
        let back_state = if !self.can_go_back() {
            ControlState::Disabled
        } else if self.hovered_target == Some(SettingsHitTarget::BackButton) {
            ControlState::Hot
        } else {
            ControlState::Normal
        };
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            ThemeEra::Win11WinUi3,
            ThemePart::Button,
            back_state,
            to_theme_rect(layout.back_button),
            Some("<-"),
            0,
        );
        draw_theme_text_rgba32(
            &mut buf,
            w,
            ThemeEra::Win11WinUi3,
            ControlState::Normal,
            layout.back_button.x + layout.back_button.w + 10,
            11,
            "Settings",
            Some(text_primary),
            w as i32 - 16,
        );

        // 3. Darcy Reed account header in the Mica left rail.
        let acct_hover = self.hovered_target == Some(SettingsHitTarget::AccountHeader);
        if acct_hover {
            fill_rounded_rect(&mut buf, w, h, layout.account_header, card_hover, 6);
        }
        let avatar_cx = layout.account_header.x + 26;
        let avatar_cy = layout.account_header.y + 29;
        fill_circle(&mut buf, w, h, avatar_cx, avatar_cy, 20, accent);
        draw_text_rgba32(
            &mut buf,
            w,
            avatar_cx - 9,
            avatar_cy - 6,
            &self.account.avatar_initials,
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::bold(12.0),
            avatar_cx + 16,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            layout.account_header.x + 56,
            layout.account_header.y + 12,
            &self.account.display_name,
            text_primary,
            TextStyle::bold(13.0),
            layout.account_header.x + layout.account_header.w - 6,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            layout.account_header.x + 56,
            layout.account_header.y + 30,
            &self.account.email,
            text_secondary,
            TextStyle::regular(11.0),
            layout.account_header.x + layout.account_header.w - 6,
        );

        // 4. Search box ("Find a setting") via uxtheme Win11WinUi3 Edit.
        let search_text = if self.search_query.is_empty() {
            "Find a setting"
        } else {
            &self.search_query
        };
        let search_state = if self.search_focused {
            ControlState::Defaulted
        } else {
            ControlState::Normal
        };
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            ThemeEra::Win11WinUi3,
            ThemePart::Edit,
            search_state,
            to_theme_rect(layout.search_box),
            Some(search_text),
            0,
        );
        if self.search_focused {
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: layout.search_box.x + 2,
                    y: layout.search_box.y + layout.search_box.h - 2,
                    w: (layout.search_box.w - 4).max(0),
                    h: 2,
                },
                accent,
            );
        }

        // 5. Mica left navigation rail items + 3px Win11 accent selection pill.
        let active_cat = self.active_page.parent_category();
        for (cat, rect) in &layout.nav_items {
            if rect.y + rect.h > h as i32 {
                break;
            }
            let selected = *cat == active_cat;
            let hovered = self.hovered_target == Some(SettingsHitTarget::NavCategory(*cat));
            if selected {
                fill_rounded_rect(&mut buf, w, h, *rect, card_bg, 5);
                // Signature Win11 3x16 vertical accent indicator pill.
                let pill = PxRect {
                    x: rect.x + 2,
                    y: rect.y + (rect.h - 16) / 2,
                    w: 3,
                    h: 16,
                };
                fill_rect(&mut buf, w, h, pill, accent);
            } else if hovered {
                fill_rounded_rect(&mut buf, w, h, *rect, card_hover, 5);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                rect.x + 14,
                rect.y + 10,
                cat.icon_glyph(),
                if selected { accent } else { text_secondary },
                TextStyle::bold(11.0),
                rect.x + 30,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                rect.x + 34,
                rect.y + 10,
                cat.label(),
                text_primary,
                if selected {
                    TextStyle::bold(12.0)
                } else {
                    TextStyle::regular(12.0)
                },
                rect.x + rect.w - 8,
            );
        }

        // 6. Content pane breadcrumb header.
        draw_text_rgba32(
            &mut buf,
            w,
            layout.breadcrumb.x,
            layout.breadcrumb.y + 4,
            self.active_page.breadcrumb(),
            text_primary,
            TextStyle::bold(20.0),
            layout.breadcrumb.x + layout.breadcrumb.w,
        );

        // 7. Page-specific hero card (System PC banner, Display monitor box, Personalization preview, Accounts profile).
        if let Some(hero) = layout.hero_rect {
            fill_rounded_rect(&mut buf, w, h, hero, card_bg, 6);
            stroke_rect(&mut buf, w, h, hero, card_border);
            match self.active_page {
                SettingsPage::Category(SettingsCategory::System) => {
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 18,
                        hero.y + 16,
                        &self.system.pc_name,
                        text_primary,
                        TextStyle::bold(15.0),
                        hero.x + hero.w - 120,
                    );
                    let spec_line = format!(
                        "{} {} (Build {})",
                        self.system.os_edition, self.system.os_version, self.system.os_build
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 18,
                        hero.y + 40,
                        &spec_line,
                        text_secondary,
                        TextStyle::regular(12.0),
                        hero.x + hero.w - 120,
                    );
                    if let Some(btn) = layout.rename_button {
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::Button,
                            ControlState::Normal,
                            to_theme_rect(btn),
                            Some("Rename"),
                            0,
                        );
                    }
                }
                SettingsPage::SystemDisplay => {
                    let monitor = PxRect {
                        x: hero.x + (hero.w - 140) / 2,
                        y: hero.y + 14,
                        w: 140,
                        h: 72,
                    };
                    fill_rounded_rect(&mut buf, w, h, monitor, accent, 5);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        monitor.x + 64,
                        monitor.y + 26,
                        "1",
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        TextStyle::bold(18.0),
                        monitor.x + monitor.w - 6,
                    );
                    if let Some(btn) = layout.identify_button {
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::Button,
                            ControlState::Normal,
                            to_theme_rect(btn),
                            Some("Identify"),
                            0,
                        );
                    }
                    if let Some(bar) = layout.brightness_bar {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            hero.x,
                            bar.y,
                            &format!("Brightness {}%", self.display.brightness_pct),
                            text_primary,
                            TextStyle::regular(12.0),
                            bar.x - 8,
                        );
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::ProgressBar,
                            ControlState::Normal,
                            to_theme_rect(bar),
                            None,
                            self.display.brightness_pct,
                        );
                    }
                    if let Some(dec) = layout.brightness_dec {
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::Button,
                            ControlState::Normal,
                            to_theme_rect(dec),
                            Some("-"),
                            0,
                        );
                    }
                    if let Some(inc) = layout.brightness_inc {
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::Button,
                            ControlState::Normal,
                            to_theme_rect(inc),
                            Some("+"),
                            0,
                        );
                    }
                }
                SettingsPage::Category(SettingsCategory::Personalization) => {
                    let preview = PxRect {
                        x: hero.x + 12,
                        y: hero.y + 12,
                        w: 154,
                        h: hero.h - 24,
                    };
                    fill_vertical_gradient(
                        &mut buf,
                        w,
                        h,
                        preview,
                        theme.wallpaper_top,
                        theme.wallpaper_bottom,
                    );
                    stroke_rect(&mut buf, w, h, preview, accent);
                    for (idx, r) in &layout.theme_swatches {
                        let preset = WIN11_THEME_PRESETS[*idx];
                        fill_vertical_gradient(
                            &mut buf,
                            w,
                            h,
                            *r,
                            preset.wallpaper_top,
                            preset.wallpaper_bottom,
                        );
                        let border_col = if *idx == self.personalization.selected_theme_index {
                            accent
                        } else {
                            card_border
                        };
                        stroke_rect(&mut buf, w, h, *r, border_col);
                    }
                }
                SettingsPage::PersonalizationColors => {
                    for (idx, r) in &layout.accent_swatches {
                        let sw = WIN11_ACCENT_SWATCHES[*idx];
                        let col = if dark { sw.2 } else { sw.1 };
                        fill_rounded_rect(&mut buf, w, h, *r, col, 4);
                        if *idx == self.personalization.accent_color_index {
                            stroke_rect(&mut buf, w, h, *r, text_primary);
                        }
                    }
                }
                SettingsPage::Category(SettingsCategory::Accounts)
                | SettingsPage::AccountsYourInfo => {
                    fill_circle(&mut buf, w, h, hero.x + 38, hero.y + 38, 24, accent);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 29,
                        hero.y + 32,
                        &self.account.avatar_initials,
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        TextStyle::bold(14.0),
                        hero.x + 62,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 76,
                        hero.y + 16,
                        &self.account.display_name,
                        text_primary,
                        TextStyle::bold(15.0),
                        hero.x + hero.w - 16,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 76,
                        hero.y + 40,
                        &format!("{} | {}", self.account.email, self.account.role),
                        text_secondary,
                        TextStyle::regular(12.0),
                        hero.x + hero.w - 16,
                    );
                }
                _ => {}
            }
        }

        // 8. WinUI 3 settings expander cards.
        let card_defs = self.active_cards();
        for (card_def, (id, rect, toggle_rect)) in card_defs.iter().zip(layout.cards.iter()) {
            if rect.y + rect.h > h as i32 {
                break;
            }
            let hovered = matches!(
                self.hovered_target,
                Some(SettingsHitTarget::Card(hid)) | Some(SettingsHitTarget::CardToggle(hid)) if hid == *id
            );
            fill_rounded_rect(
                &mut buf,
                w,
                h,
                *rect,
                if hovered { card_hover } else { card_bg },
                6,
            );
            stroke_rect(&mut buf, w, h, *rect, card_border);

            draw_text_rgba32(
                &mut buf,
                w,
                rect.x + 16,
                rect.y + 11,
                &card_def.title,
                text_primary,
                TextStyle::bold(13.0),
                rect.x + rect.w - 110,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                rect.x + 16,
                rect.y + 31,
                &card_def.subtitle,
                text_secondary,
                TextStyle::regular(11.0),
                rect.x + rect.w - 110,
            );

            if let (Some(on), Some(tr)) = (card_def.toggle_state, toggle_rect) {
                draw_win11_toggle_switch(&mut buf, w, h, *tr, on, accent, card_border, dark);
            } else if let Some(badge) = &card_def.value_badge {
                let bw = measure_text_px(badge, TextStyle::regular(11.0)).max(24);
                let bx = rect.x + rect.w - bw - if card_def.chevron { 28 } else { 14 };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    bx,
                    rect.y + 21,
                    badge,
                    text_secondary,
                    TextStyle::regular(11.0),
                    rect.x + rect.w - 12,
                );
            }
            if card_def.chevron {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    rect.x + rect.w - 20,
                    rect.y + 20,
                    ">",
                    text_secondary,
                    TextStyle::regular(12.0),
                    rect.x + rect.w - 6,
                );
            }
        }

        // 9. Optional modal Rename PC WinUI 3 content dialog overlay.
        if let Some(mr) = layout.modal_rect {
            dim_framebuffer(&mut buf, 110);
            fill_rounded_rect(&mut buf, w, h, mr, card_bg, 8);
            stroke_rect(&mut buf, w, h, mr, card_border);
            draw_text_rgba32(
                &mut buf,
                w,
                mr.x + 20,
                mr.y + 18,
                "Rename your PC",
                text_primary,
                TextStyle::bold(15.0),
                mr.x + mr.w - 20,
            );
            let edit_r = PxRect {
                x: mr.x + 20,
                y: mr.y + 58,
                w: mr.w - 40,
                h: 32,
            };
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                ThemeEra::Win11WinUi3,
                ThemePart::Edit,
                ControlState::Defaulted,
                to_theme_rect(edit_r),
                Some(&self.rename_draft),
                0,
            );
            if let Some(err) = &self.rename_error {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    mr.x + 20,
                    mr.y + 98,
                    err,
                    [0xC4, 0x2B, 0x1C, 0xFF],
                    TextStyle::regular(11.0),
                    mr.x + mr.w - 20,
                );
            }
            if let Some(ok) = layout.modal_ok {
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    ThemeEra::Win11WinUi3,
                    ThemePart::Button,
                    ControlState::Defaulted,
                    to_theme_rect(ok),
                    Some("Next"),
                    0,
                );
            }
            if let Some(cancel) = layout.modal_cancel {
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    ThemeEra::Win11WinUi3,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(cancel),
                    Some("Cancel"),
                    0,
                );
            }
        }

        buf
    }

    fn render_mica_backdrop(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        rect: PxRect,
        theme: Win11ThemePreset,
        dark: bool,
    ) {
        let base = if dark {
            [0x20, 0x20, 0x20, 0xFF]
        } else {
            [0xEE, 0xEE, 0xF2, 0xFF]
        };
        if !self.personalization.mica_transparency {
            fill_rect(buf, w, h, rect, base);
            return;
        }
        // Subtle 14% wallpaper tint blended into the Win11 Mica base.
        let top = blend_rgba(base, theme.wallpaper_top, 36);
        let bottom = blend_rgba(base, theme.wallpaper_bottom, 28);
        fill_vertical_gradient(buf, w, h, rect, top, bottom);
    }
}

// ---------------------------------------------------------------------------
// Software RGBA32 drawing helpers
// ---------------------------------------------------------------------------

const fn to_theme_rect(r: PxRect) -> ThemeRect {
    ThemeRect::new(r.x, r.y, r.w, r.h)
}

fn blend_rgba(base: [u8; 4], tint: [u8; 4], alpha: u8) -> [u8; 4] {
    let a = alpha as u16;
    let inv = 255 - a;
    [
        ((base[0] as u16 * inv + tint[0] as u16 * a) / 255) as u8,
        ((base[1] as u16 * inv + tint[1] as u16 * a) / 255) as u8,
        ((base[2] as u16 * inv + tint[2] as u16 * a) / 255) as u8,
        0xFF,
    ]
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0).min(w as i32) as usize;
    let y0 = r.y.max(0).min(h as i32) as usize;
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

fn fill_vertical_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    top: [u8; 4],
    bottom: [u8; 4],
) {
    let x0 = r.x.max(0).min(w as i32) as usize;
    let y0 = r.y.max(0).min(h as i32) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    let span = (y1.saturating_sub(y0)).max(1) as u32;
    for y in y0..y1 {
        let t = ((y - y0) as u32 * 255 / span) as u8;
        let col = blend_rgba(top, bottom, t);
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn fill_rounded_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4], radius: i32) {
    let rad = radius.max(0).min(r.w / 2).min(r.h / 2);
    let x0 = r.x.max(0).min(w as i32);
    let y0 = r.y.max(0).min(h as i32);
    let x1 = (r.x + r.w).max(0).min(w as i32);
    let y1 = (r.y + r.h).max(0).min(h as i32);
    let r2 = rad * rad;
    for y in y0..y1 {
        let dy = if y < r.y + rad {
            r.y + rad - y
        } else if y >= r.y + r.h - rad {
            y - (r.y + r.h - rad - 1)
        } else {
            0
        };
        let row = (y as usize) * w * 4;
        for x in x0..x1 {
            let dx = if x < r.x + rad {
                r.x + rad - x
            } else if x >= r.x + r.w - rad {
                x - (r.x + r.w - rad - 1)
            } else {
                0
            };
            if dx > 0 && dy > 0 && dx * dx + dy * dy > r2 {
                continue;
            }
            let i = row + (x as usize) * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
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
        col,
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
        col,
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

fn fill_circle(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, radius: i32, col: [u8; 4]) {
    let x0 = (cx - radius).max(0).min(w as i32);
    let y0 = (cy - radius).max(0).min(h as i32);
    let x1 = (cx + radius + 1).max(0).min(w as i32);
    let y1 = (cy + radius + 1).max(0).min(h as i32);
    let r2 = radius * radius;
    for y in y0..y1 {
        let dy = y - cy;
        let row = (y as usize) * w * 4;
        for x in x0..x1 {
            let dx = x - cx;
            if dx * dx + dy * dy <= r2 {
                let i = row + (x as usize) * 4;
                buf[i..i + 4].copy_from_slice(&col);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_win11_toggle_switch(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: PxRect,
    on: bool,
    accent: [u8; 4],
    border: [u8; 4],
    dark: bool,
) {
    let track = if on {
        accent
    } else if dark {
        [0x3B, 0x3B, 0x3B, 0xFF]
    } else {
        [0xE9, 0xE9, 0xE9, 0xFF]
    };
    fill_rounded_rect(buf, w, h, rect, track, rect.h / 2);
    if !on {
        stroke_rect(buf, w, h, rect, border);
    }
    let knob_cx = if on {
        rect.x + rect.w - rect.h / 2
    } else {
        rect.x + rect.h / 2
    };
    let knob_cy = rect.y + rect.h / 2;
    let knob_col = if on {
        if dark {
            [0x12, 0x12, 0x12, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        }
    } else if dark {
        [0xD0, 0xD0, 0xD0, 0xFF]
    } else {
        [0x5A, 0x5A, 0x5A, 0xFF]
    };
    fill_circle(buf, w, h, knob_cx, knob_cy, (rect.h / 2 - 4).max(4), knob_col);
}

fn dim_framebuffer(buf: &mut [u8], factor: u8) {
    let keep = 255u16.saturating_sub(factor as u16);
    for px in buf.chunks_exact_mut(4) {
        px[0] = ((px[0] as u16 * keep) / 255) as u8;
        px[1] = ((px[1] as u16 * keep) / 255) as u8;
        px[2] = ((px[2] as u16 * keep) / 255) as u8;
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_pe_resources_are_complete() {
        assert_eq!(ALL_DIALOGS.len(), 6);
        assert_eq!(ALL_MENUS.len(), 4);
        assert_eq!(MENU_ROOT_BAR.len(), 4);
        assert_eq!(ACCELERATORS.len(), 12);

        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 77);
        assert_eq!(load_string(101), Some("Darcy Reed"));
        assert_eq!(load_string(102), Some("darcy.reed@vibeos.local"));
        assert_eq!(load_string(104), Some("VIBEOS-PC"));
    }

    #[test]
    fn dialog_tree_instantiation_and_hit_test() {
        let app = Win11SettingsRecomp::new();
        assert_eq!(app.shell_tree.dialog_res_id, IDD_SETTINGS_SHELL);
        assert_eq!(
            app.shell_tree.get_dlg_item_text(IDC_ACCOUNT_NAME),
            Some("Darcy Reed")
        );
        assert_eq!(
            app.shell_tree.get_dlg_item_text(IDC_ACCOUNT_EMAIL),
            Some("darcy.reed@vibeos.local")
        );

        let nav_sys = app
            .shell_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_NAV_SYSTEM)
            .expect("System nav control");
        let hit = app
            .shell_tree
            .hit_test_control(nav_sys.rect.x + 4, nav_sys.rect.y + 4);
        assert_eq!(hit, Some(IDC_NAV_SYSTEM));
    }

    #[test]
    fn navigation_history_and_uri_routing() {
        let mut app = Win11SettingsRecomp::new();
        assert_eq!(
            app.active_page,
            SettingsPage::Category(SettingsCategory::System)
        );
        assert!(!app.can_go_back());

        assert!(app.navigate_uri("ms-settings:display"));
        assert_eq!(app.active_page, SettingsPage::SystemDisplay);
        assert_eq!(app.active_page_tree.dialog_res_id, IDD_SETTINGS_DISPLAY);
        assert!(app.can_go_back());

        assert!(app.navigate_uri("ms-settings:personalization"));
        assert_eq!(
            app.active_page,
            SettingsPage::Category(SettingsCategory::Personalization)
        );
        assert_eq!(
            app.active_page_tree.dialog_res_id,
            IDD_SETTINGS_PERSONALIZATION
        );

        assert!(app.go_back());
        assert_eq!(app.active_page, SettingsPage::SystemDisplay);
        assert!(app.can_go_forward());

        assert!(app.go_forward());
        assert_eq!(
            app.active_page,
            SettingsPage::Category(SettingsCategory::Personalization)
        );
        assert!(!app.navigate_uri("ms-settings:nonexistent-page"));
    }

    #[test]
    fn display_state_transitions_and_revert() {
        let mut app = Win11SettingsRecomp::new();
        app.navigate_to(SettingsPage::SystemDisplay);

        app.adjust_brightness(30);
        assert_eq!(app.display.brightness_pct, 100);
        app.adjust_brightness(-150);
        assert_eq!(app.display.brightness_pct, 0);
        app.set_brightness(75);
        assert_eq!(
            app.active_page_tree
                .get_dlg_item_text(IDC_DISP_BRIGHTNESS_LABEL),
            Some("Brightness: 75%")
        );

        assert!(app.handle_wm_command(IDC_DISP_NIGHT_LIGHT));
        assert!(app.display.night_light);
        assert!(app.handle_wm_command(IDC_DISP_HDR));
        assert!(app.display.hdr_enabled);

        app.set_display_resolution(2);
        app.set_display_scale(2);
        assert!(app.display.pending_changes);
        assert_eq!(app.display.current_scale_pct(), 150);
        assert_eq!(app.display.current_resolution().0, 3840);

        app.revert_display_changes();
        assert!(!app.display.pending_changes);
        assert_eq!(app.display.current_scale_pct(), 100);
        assert_eq!(app.display.current_resolution().0, 1920);

        app.set_display_resolution(1);
        app.commit_display_changes();
        assert!(!app.display.pending_changes);
        assert_eq!(app.display.current_resolution().0, 2560);
    }

    #[test]
    fn personalization_theme_mica_and_accent_transitions() {
        let mut app = Win11SettingsRecomp::new();
        app.navigate_to(SettingsPage::Category(SettingsCategory::Personalization));
        assert!(!app.personalization.dark_mode);
        assert!(app.personalization.mica_transparency);

        // Apply "Glow" preset (dark mode + Iris accent).
        assert!(app.handle_wm_command(IDC_PERS_THEME_GLOW));
        assert!(app.personalization.dark_mode);
        assert_eq!(app.personalization.active_theme().name, "Glow");
        assert_eq!(app.personalization.accent_name(), "Iris");

        // Toggle Mica off via WM_COMMAND.
        assert!(app.handle_wm_command(IDC_PERS_MICA_CHK));
        assert!(!app.personalization.mica_transparency);

        // Switch accent swatch.
        app.set_accent_color(6);
        assert_eq!(app.personalization.accent_name(), "Emerald");
    }

    #[test]
    fn rename_pc_modal_validation_and_commit() {
        let mut app = Win11SettingsRecomp::new();
        assert!(app.handle_wm_command(IDC_SYS_RENAME_BTN));
        assert!(app.rename_dialog_open);
        assert!(app.modal_tree.is_some());

        app.set_rename_draft("");
        assert!(app.commit_rename_dialog().is_err());
        assert!(app.rename_error.is_some());

        app.set_rename_draft("-BADNAME");
        assert!(app.commit_rename_dialog().is_err());

        app.set_rename_draft("TOO-LONG-COMPUTER-NAME-99");
        assert!(app.commit_rename_dialog().is_err());

        app.set_rename_draft("darcy-win11");
        assert!(app.commit_rename_dialog().is_ok());
        assert!(!app.rename_dialog_open);
        assert_eq!(app.system.pc_name, "DARCY-WIN11");
        assert_eq!(
            app.active_page_tree.get_dlg_item_text(IDC_SYS_DEVICE_NAME),
            Some("DARCY-WIN11")
        );
    }

    #[test]
    fn search_and_accelerators_work() {
        let mut app = Win11SettingsRecomp::new();
        app.set_search_query("darcy");
        let results = app.filtered_search_results();
        assert!(results.iter().any(|r| r.title.contains("Darcy Reed")));

        app.set_search_query("brightness");
        let disp = app.filtered_search_results();
        assert!(disp.iter().any(|r| r.target_page == SettingsPage::SystemDisplay));

        // Escape clears search query.
        assert!(app.handle_accelerator(0, VK_ESCAPE));
        assert!(app.search_query.is_empty());

        // Ctrl+D toggles Dark mode.
        assert!(!app.personalization.dark_mode);
        assert!(app.handle_accelerator(FCONTROL, b'D' as u16));
        assert!(app.personalization.dark_mode);

        // Ctrl+3 navigates to Personalization, Alt+Left goes back.
        assert!(app.handle_accelerator(FCONTROL, b'3' as u16));
        assert_eq!(
            app.active_page,
            SettingsPage::Category(SettingsCategory::Personalization)
        );
        assert!(app.handle_accelerator(FALT, VK_LEFT));
        assert_eq!(
            app.active_page,
            SettingsPage::Category(SettingsCategory::System)
        );
    }

    #[test]
    fn layout_geometry_invariants_narrow_and_wide() {
        let app = Win11SettingsRecomp::new();
        for (w, h) in [(800u32, 600u32), (1280u32, 800u32)] {
            let layout = app.compute_layout(w, h);
            assert_eq!(layout.nav_items.len(), SettingsCategory::ALL.len());
            assert!(layout.account_header.w > 0 && layout.account_header.h > 0);
            assert!(layout.search_box.y >= layout.account_header.y + layout.account_header.h);
            // Nav items must be strictly ordered vertically without overlap.
            for pair in layout.nav_items.windows(2) {
                let a = pair[0].1;
                let b = pair[1].1;
                assert!(b.y >= a.y + a.h);
                assert!(a.x + a.w <= layout.nav_rail.x + layout.nav_rail.w);
            }
            // Cards must sit inside content_pane horizontally.
            assert!(!layout.cards.is_empty());
            for (_, r, _) in &layout.cards {
                assert!(r.x >= layout.content_pane.x);
                assert!(r.x + r.w <= layout.content_pane.x + layout.content_pane.w);
            }
        }
    }

    #[test]
    fn interactive_hit_testing_and_clicks() {
        let mut app = Win11SettingsRecomp::new();
        app.handle_wm_size(1024, 680);
        let layout = app.compute_layout(1024, 680);

        // Click Darcy Reed account header -> navigates to Accounts.
        let ah = layout.account_header;
        assert_eq!(
            app.hit_test(ah.x + 10, ah.y + 10),
            Some(SettingsHitTarget::AccountHeader)
        );
        assert!(app.handle_mouse_click(ah.x + 10, ah.y + 10));
        assert_eq!(
            app.active_page,
            SettingsPage::Category(SettingsCategory::Accounts)
        );

        // Click Personalization nav item.
        let pers_rect = layout
            .nav_items
            .iter()
            .find(|(c, _)| *c == SettingsCategory::Personalization)
            .expect("Personalization nav")
            .1;
        assert!(app.handle_mouse_click(pers_rect.x + 12, pers_rect.y + 12));
        assert_eq!(
            app.active_page,
            SettingsPage::Category(SettingsCategory::Personalization)
        );

        // Click Dark mode toggle switch on Personalization page.
        let pers_layout = app.compute_layout(1024, 680);
        let (_, _, toggle) = pers_layout
            .cards
            .iter()
            .find(|(id, _, _)| *id == IDC_PERS_DARK_MODE_CHK)
            .expect("Dark mode card");
        let tr = toggle.expect("Dark mode toggle rect");
        assert_eq!(
            app.hit_test(tr.x + 4, tr.y + 4),
            Some(SettingsHitTarget::CardToggle(IDC_PERS_DARK_MODE_CHK))
        );
        assert!(app.handle_mouse_click(tr.x + 4, tr.y + 4));
        assert!(app.personalization.dark_mode);
    }

    #[test]
    fn rgba32_rendering_mica_light_dark_and_dialog_tree() {
        let mut app = Win11SettingsRecomp::new();
        let light_buf = app.render_rgba32(960, 640);
        assert_eq!(light_buf.len(), 960 * 640 * 4);
        // Active System nav pill should carry the default Win11 accent blue.
        let layout = app.compute_layout(960, 640);
        let sys_rect = layout
            .nav_items
            .iter()
            .find(|(c, _)| *c == SettingsCategory::System)
            .expect("System nav")
            .1;
        let pill_x = (sys_rect.x + 3) as usize;
        let pill_y = (sys_rect.y + sys_rect.h / 2) as usize;
        let idx = (pill_y * 960 + pill_x) * 4;
        assert_eq!(&light_buf[idx..idx + 4], &app.personalization.accent_rgba());

        // Switching to Dark mode must materially change rendered pixels.
        app.set_dark_mode(true);
        let dark_buf = app.render_rgba32(960, 640);
        assert_ne!(light_buf, dark_buf);

        // Display, Personalization, Accounts, and Rename PC modal all render cleanly.
        app.navigate_to(SettingsPage::SystemDisplay);
        assert_eq!(app.render_rgba32(960, 640).len(), 960 * 640 * 4);
        app.navigate_to(SettingsPage::Category(SettingsCategory::Personalization));
        assert_eq!(app.render_rgba32(960, 640).len(), 960 * 640 * 4);
        app.navigate_to(SettingsPage::PersonalizationColors);
        assert_eq!(app.render_rgba32(960, 640).len(), 960 * 640 * 4);
        app.open_rename_dialog();
        assert_eq!(app.render_rgba32(960, 640).len(), 960 * 640 * 4);

        // Raw RecompDialogTree rendering works too.
        let tree_buf = app.render_dialog_tree_rgba32(640, 480);
        assert_eq!(tree_buf.len(), 640 * 480 * 4);
    }
}
