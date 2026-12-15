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

// System > Sound and System > About interactive control IDs.
pub const IDC_SOUND_MUTE_TOGGLE: u32 = 1700;
pub const IDC_SOUND_VOL_DEC: u32 = 1701;
pub const IDC_SOUND_VOL_INC: u32 = 1702;
pub const IDC_SOUND_OUTPUT_DEVICE: u32 = 1703;
pub const IDC_SOUND_ENHANCEMENTS: u32 = 1704;
pub const IDC_SOUND_SPATIAL: u32 = 1705;
pub const IDC_SOUND_INPUT_MUTE: u32 = 1706;

pub const IDC_ABOUT_COPY_SPECS: u32 = 1710;
pub const IDC_ABOUT_BITLOCKER: u32 = 1711;

// Personalization sub-page interactive control IDs.
pub const IDC_PERS_BG_MODE: u32 = 1720;
pub const IDC_PERS_BG_FIT: u32 = 1721;
pub const IDC_PERS_ACCENT_START: u32 = 1722;
pub const IDC_PERS_ACCENT_TITLEBAR: u32 = 1723;
pub const IDC_PERS_TASKBAR_ALIGN: u32 = 1724;
pub const IDC_PERS_TASKBAR_WIDGETS: u32 = 1725;
pub const IDC_PERS_TASKBAR_TASKVIEW: u32 = 1726;
pub const IDC_PERS_TASKBAR_AUTOHIDE: u32 = 1727;

// Bluetooth & devices control IDs.
pub const IDC_BT_MASTER_TOGGLE: u32 = 1740;
pub const IDC_BT_DEVICE_0: u32 = 1741;
pub const IDC_BT_DEVICE_1: u32 = 1742;
pub const IDC_BT_DEVICE_2: u32 = 1743;
pub const IDC_BT_TOUCHPAD_TOGGLE: u32 = 1744;
pub const IDC_BT_PRINTER_CARD: u32 = 1745;

// Network & internet control IDs.
pub const IDC_NET_WIFI_TOGGLE: u32 = 1750;
pub const IDC_NET_AIRPLANE_TOGGLE: u32 = 1751;
pub const IDC_NET_VPN_TOGGLE: u32 = 1752;
pub const IDC_NET_HOTSPOT_TOGGLE: u32 = 1753;
pub const IDC_NET_METERED_TOGGLE: u32 = 1754;
pub const IDC_NET_PROXY_TOGGLE: u32 = 1755;

// Apps category control IDs.
pub const IDC_APPS_SORT_CYCLE: u32 = 1760;
pub const IDC_APPS_STORE_ONLY: u32 = 1761;
pub const IDC_APPS_ITEM_BASE: u32 = 1762;

// Accounts (Darcy Reed) extended control IDs.
pub const IDC_ACCT_MSA_TOGGLE: u32 = 1780;
pub const IDC_ACCT_AVATAR_CYCLE: u32 = 1781;
pub const IDC_ACCT_LOCK_BTN: u32 = 1782;
pub const IDC_ACCT_FAMILY_TOGGLE: u32 = 1783;
pub const IDC_ACCT_OTHER_USERS_ADD: u32 = 1784;

// Time & language control IDs.
pub const IDC_TIME_AUTO_TIME: u32 = 1790;
pub const IDC_TIME_AUTO_TZ: u32 = 1791;
pub const IDC_TIME_TZ_CYCLE: u32 = 1792;
pub const IDC_TIME_24H_TOGGLE: u32 = 1793;
pub const IDC_TIME_LANG_CYCLE: u32 = 1794;

// Gaming control IDs.
pub const IDC_GAME_BAR_TOGGLE: u32 = 1800;
pub const IDC_GAME_CAPTURES_TOGGLE: u32 = 1801;
pub const IDC_GAME_MODE_TOGGLE: u32 = 1802;
pub const IDC_GAME_HAGS_TOGGLE: u32 = 1803;

// Accessibility control IDs.
pub const IDC_ACC_TEXT_SIZE_CYCLE: u32 = 1810;
pub const IDC_ACC_CONTRAST_TOGGLE: u32 = 1811;
pub const IDC_ACC_NARRATOR_TOGGLE: u32 = 1812;
pub const IDC_ACC_MAGNIFIER_TOGGLE: u32 = 1813;
pub const IDC_ACC_CAPTIONS_TOGGLE: u32 = 1814;
pub const IDC_ACC_MONO_AUDIO_TOGGLE: u32 = 1815;

// Privacy & security control IDs.
pub const IDC_PRIV_DEFENDER_TOGGLE: u32 = 1820;
pub const IDC_PRIV_FIREWALL_TOGGLE: u32 = 1821;
pub const IDC_PRIV_FIND_DEVICE_TOGGLE: u32 = 1822;
pub const IDC_PRIV_LOCATION_TOGGLE: u32 = 1823;
pub const IDC_PRIV_CAMERA_TOGGLE: u32 = 1824;
pub const IDC_PRIV_MIC_TOGGLE: u32 = 1825;
pub const IDC_PRIV_DIAGNOSTICS_TOGGLE: u32 = 1826;

// Windows Update control IDs.
pub const IDC_WU_CHECK_BTN: u32 = 1830;
pub const IDC_WU_PAUSE_TOGGLE: u32 = 1831;
pub const IDC_WU_GET_LATEST_TOGGLE: u32 = 1832;
pub const IDC_WU_ACTIVE_HOURS_TOGGLE: u32 = 1833;
pub const IDC_WU_HISTORY_CARD: u32 = 1834;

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
    pub profile_path: String,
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
            profile_path: "C:\\Users\\user".to_string(),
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

pub const SOUND_OUTPUT_DEVICES: [&str; 3] = [
    "Speakers (vibeOS HD Audio)",
    "Headphones (WH-1000XM5 Stereo)",
    "Digital Output (HDMI Display 1)",
];

pub const WALLPAPER_MODES: [&str; 3] = ["Picture", "Solid color", "Slideshow"];

pub const WALLPAPER_FITS: [&str; 6] = ["Fill", "Fit", "Stretch", "Tile", "Center", "Span"];

pub const TIMEZONES: [&str; 5] = [
    "(UTC-05:00) Eastern Time (US & Canada)",
    "(UTC-08:00) Pacific Time (US & Canada)",
    "(UTC+00:00) Dublin, Edinburgh, Lisbon, London",
    "(UTC+01:00) Amsterdam, Berlin, Rome, Vienna",
    "(UTC+09:00) Osaka, Sapporo, Tokyo",
];

pub const DISPLAY_LANGUAGES: [&str; 4] = [
    "English (United States)",
    "English (United Kingdom)",
    "Japanese (Japan)",
    "German (Germany)",
];

pub const ACCESSIBILITY_TEXT_SCALES: [u16; 4] = [100, 115, 125, 150];

/// Paired Bluetooth device entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BluetoothDevice {
    pub name: String,
    pub kind: String,
    pub connected: bool,
    pub battery_pct: u8,
}

/// Bluetooth & devices category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BluetoothState {
    pub enabled: bool,
    pub touchpad_enabled: bool,
    pub default_printer: String,
    pub devices: Vec<BluetoothDevice>,
}

impl Default for BluetoothState {
    fn default() -> Self {
        Self {
            enabled: true,
            touchpad_enabled: true,
            default_printer: "Microsoft Print to PDF".to_string(),
            devices: vec![
                BluetoothDevice {
                    name: "Surface Precision Mouse".to_string(),
                    kind: "Mouse".to_string(),
                    connected: true,
                    battery_pct: 84,
                },
                BluetoothDevice {
                    name: "WH-1000XM5 Headphones".to_string(),
                    kind: "Audio".to_string(),
                    connected: true,
                    battery_pct: 92,
                },
                BluetoothDevice {
                    name: "Keychron K2 Keyboard".to_string(),
                    kind: "Keyboard".to_string(),
                    connected: false,
                    battery_pct: 61,
                },
            ],
        }
    }
}

impl BluetoothState {
    pub fn connected_count(&self) -> usize {
        if !self.enabled {
            return 0;
        }
        self.devices.iter().filter(|d| d.connected).count()
    }
}

/// Network & internet category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkState {
    pub wifi_enabled: bool,
    pub wifi_ssid: String,
    pub signal_bars: u8,
    pub airplane_mode: bool,
    pub vpn_connected: bool,
    pub hotspot_enabled: bool,
    pub metered_connection: bool,
    pub proxy_enabled: bool,
    saved_wifi_before_airplane: bool,
}

impl Default for NetworkState {
    fn default() -> Self {
        Self {
            wifi_enabled: true,
            wifi_ssid: "vibeOS-5G".to_string(),
            signal_bars: 4,
            airplane_mode: false,
            vpn_connected: false,
            hotspot_enabled: false,
            metered_connection: false,
            proxy_enabled: false,
            saved_wifi_before_airplane: true,
        }
    }
}

impl NetworkState {
    pub fn connection_summary(&self) -> String {
        if self.airplane_mode {
            "Airplane mode enabled".to_string()
        } else if self.wifi_enabled {
            if self.vpn_connected {
                format!("{} (Connected, VPN active)", self.wifi_ssid)
            } else {
                format!("{} (Connected, secured)", self.wifi_ssid)
            }
        } else {
            "Not connected".to_string()
        }
    }
}

/// Sort order for Installed apps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppsSortMode {
    NameAsc,
    SizeDesc,
    PublisherAsc,
}

impl AppsSortMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::NameAsc => "Name (A to Z)",
            Self::SizeDesc => "Size (Large to small)",
            Self::PublisherAsc => "Publisher (A to Z)",
        }
    }
}

/// Installed app record in Apps > Installed apps.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledAppEntry {
    pub id: u32,
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub size_mb: u32,
    pub installed: bool,
}

/// Apps category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppsState {
    pub sort_mode: AppsSortMode,
    pub store_only_mode: bool,
    pub installed_apps: Vec<InstalledAppEntry>,
}

impl Default for AppsState {
    fn default() -> Self {
        Self {
            sort_mode: AppsSortMode::NameAsc,
            store_only_mode: false,
            installed_apps: vec![
                InstalledAppEntry {
                    id: IDC_APPS_ITEM_BASE,
                    name: "Microsoft Edge".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "131.0.2903.51".to_string(),
                    size_mb: 612,
                    installed: true,
                },
                InstalledAppEntry {
                    id: IDC_APPS_ITEM_BASE + 1,
                    name: "Windows Terminal".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "1.21.2911.0".to_string(),
                    size_mb: 48,
                    installed: true,
                },
                InstalledAppEntry {
                    id: IDC_APPS_ITEM_BASE + 2,
                    name: "Notepad".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "11.2409.9.0".to_string(),
                    size_mb: 24,
                    installed: true,
                },
                InstalledAppEntry {
                    id: IDC_APPS_ITEM_BASE + 3,
                    name: "Paint".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "11.2408.30.0".to_string(),
                    size_mb: 62,
                    installed: true,
                },
                InstalledAppEntry {
                    id: IDC_APPS_ITEM_BASE + 4,
                    name: "Calculator".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "11.2405.2.0".to_string(),
                    size_mb: 19,
                    installed: true,
                },
                InstalledAppEntry {
                    id: IDC_APPS_ITEM_BASE + 5,
                    name: "Snipping Tool".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "11.2408.15.0".to_string(),
                    size_mb: 41,
                    installed: true,
                },
            ],
        }
    }
}

impl AppsState {
    pub fn installed_count(&self) -> usize {
        self.installed_apps.iter().filter(|a| a.installed).count()
    }

    pub fn installed_total_mb(&self) -> u32 {
        self.installed_apps
            .iter()
            .filter(|a| a.installed)
            .map(|a| a.size_mb)
            .sum()
    }
}

/// Time & language category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TimeLanguageState {
    pub auto_time: bool,
    pub auto_timezone: bool,
    pub timezone_index: usize,
    pub use_24h_clock: bool,
    pub language_index: usize,
}

impl Default for TimeLanguageState {
    fn default() -> Self {
        Self {
            auto_time: true,
            auto_timezone: true,
            timezone_index: 0,
            use_24h_clock: false,
            language_index: 0,
        }
    }
}

impl TimeLanguageState {
    pub fn current_timezone(&self) -> &'static str {
        TIMEZONES[self.timezone_index % TIMEZONES.len()]
    }

    pub fn current_language(&self) -> &'static str {
        DISPLAY_LANGUAGES[self.language_index % DISPLAY_LANGUAGES.len()]
    }
}

/// Gaming category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GamingState {
    pub game_bar_enabled: bool,
    pub background_recording: bool,
    pub game_mode_enabled: bool,
    pub hardware_gpu_scheduling: bool,
}

impl Default for GamingState {
    fn default() -> Self {
        Self {
            game_bar_enabled: true,
            background_recording: false,
            game_mode_enabled: true,
            hardware_gpu_scheduling: true,
        }
    }
}

/// Accessibility category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccessibilityState {
    pub text_scale_index: usize,
    pub high_contrast: bool,
    pub narrator_enabled: bool,
    pub magnifier_enabled: bool,
    pub live_captions: bool,
    pub mono_audio: bool,
}

impl Default for AccessibilityState {
    fn default() -> Self {
        Self {
            text_scale_index: 0,
            high_contrast: false,
            narrator_enabled: false,
            magnifier_enabled: false,
            live_captions: false,
            mono_audio: false,
        }
    }
}

impl AccessibilityState {
    pub fn current_text_scale_pct(&self) -> u16 {
        ACCESSIBILITY_TEXT_SCALES[self.text_scale_index % ACCESSIBILITY_TEXT_SCALES.len()]
    }
}

/// Privacy & security category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrivacySecurityState {
    pub realtime_protection: bool,
    pub firewall_enabled: bool,
    pub find_my_device: bool,
    pub location_enabled: bool,
    pub camera_access: bool,
    pub microphone_access: bool,
    pub optional_diagnostics: bool,
}

impl Default for PrivacySecurityState {
    fn default() -> Self {
        Self {
            realtime_protection: true,
            firewall_enabled: true,
            find_my_device: true,
            location_enabled: true,
            camera_access: true,
            microphone_access: true,
            optional_diagnostics: false,
        }
    }
}

/// Windows Update lifecycle state machine.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowsUpdateStatus {
    UpToDate,
    Checking,
    UpdateAvailable,
    Downloading(u8),
    RestartRequired,
    Paused,
}

/// Windows Update category state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowsUpdateState {
    pub status: WindowsUpdateStatus,
    pub paused: bool,
    pub get_latest_updates: bool,
    pub auto_active_hours: bool,
    pub last_checked: String,
    pub pending_kb: Option<String>,
    pub installed_history: Vec<String>,
}

impl Default for WindowsUpdateState {
    fn default() -> Self {
        Self {
            status: WindowsUpdateStatus::UpToDate,
            paused: false,
            get_latest_updates: true,
            auto_active_hours: true,
            last_checked: "Today, 4:15 PM".to_string(),
            pending_kb: None,
            installed_history: vec![
                "2026-11 Cumulative Update for Windows 11 23H2 (KB5044285)".to_string(),
                "Security Intelligence Update for Microsoft Defender (KB2267602)".to_string(),
            ],
        }
    }
}

impl WindowsUpdateState {
    pub fn heading(&self) -> String {
        match self.status {
            WindowsUpdateStatus::UpToDate => "You're up to date".to_string(),
            WindowsUpdateStatus::Checking => "Checking for updates...".to_string(),
            WindowsUpdateStatus::UpdateAvailable => "Updates are available".to_string(),
            WindowsUpdateStatus::Downloading(pct) => format!("Downloading updates ({pct}%)"),
            WindowsUpdateStatus::RestartRequired => "Restart required".to_string(),
            WindowsUpdateStatus::Paused => "Updates paused for 7 days".to_string(),
        }
    }

    pub fn action_label(&self) -> &'static str {
        match self.status {
            WindowsUpdateStatus::UpToDate => "Check for updates",
            WindowsUpdateStatus::Checking => "Cancel check",
            WindowsUpdateStatus::UpdateAvailable => "Download & install",
            WindowsUpdateStatus::Downloading(_) => "Finish install",
            WindowsUpdateStatus::RestartRequired => "Restart now",
            WindowsUpdateStatus::Paused => "Resume updates",
        }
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
        title: "Bluetooth & devices",
        subtitle: "Mouse, headphones, keyboard, touchpad, printers",
        target_page: SettingsPage::Category(SettingsCategory::Bluetooth),
    },
    SettingsSearchResult {
        title: "Network & internet",
        subtitle: "Wi-Fi, airplane mode, VPN, mobile hotspot, proxy",
        target_page: SettingsPage::Category(SettingsCategory::Network),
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
        subtitle: "Background image, color, slideshow, wallpaper fit",
        target_page: SettingsPage::PersonalizationBackground,
    },
    SettingsSearchResult {
        title: "Taskbar",
        subtitle: "Taskbar behaviors, center alignment, widgets, auto-hide",
        target_page: SettingsPage::PersonalizationTaskbar,
    },
    SettingsSearchResult {
        title: "Apps & installed apps",
        subtitle: "Uninstall, repair, sort installed apps, Store settings",
        target_page: SettingsPage::Category(SettingsCategory::Apps),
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
        title: "Time & language",
        subtitle: "Date, time zone, 24-hour clock, display language",
        target_page: SettingsPage::Category(SettingsCategory::TimeLanguage),
    },
    SettingsSearchResult {
        title: "Gaming",
        subtitle: "Game Bar, captures, Game Mode, GPU scheduling",
        target_page: SettingsPage::Category(SettingsCategory::Gaming),
    },
    SettingsSearchResult {
        title: "Accessibility",
        subtitle: "Text size, high contrast, Narrator, Magnifier, captions",
        target_page: SettingsPage::Category(SettingsCategory::Accessibility),
    },
    SettingsSearchResult {
        title: "Privacy & security",
        subtitle: "Windows Security, firewall, location, camera, microphone",
        target_page: SettingsPage::Category(SettingsCategory::PrivacySecurity),
    },
    SettingsSearchResult {
        title: "Windows Update",
        subtitle: "Check for updates, pause updates, update history",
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
    SearchResult(usize),
    NavCategory(SettingsCategory),
    BreadcrumbParent,
    RenamePcButton,
    IdentifyDisplayButton,
    DisplayKeepChanges,
    DisplayRevertChanges,
    BrightnessDecrease,
    BrightnessIncrease,
    BrightnessSlider(u8),
    SoundVolumeDecrease,
    SoundVolumeIncrease,
    SoundVolumeSlider(u8),
    WindowsUpdateAction,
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
    pub search_results: Vec<(usize, PxRect)>,
    pub nav_items: Vec<(SettingsCategory, PxRect)>,
    pub content_pane: PxRect,
    pub breadcrumb: PxRect,
    pub hero_rect: Option<PxRect>,
    pub rename_button: Option<PxRect>,
    pub identify_button: Option<PxRect>,
    pub display_keep_button: Option<PxRect>,
    pub display_revert_button: Option<PxRect>,
    pub brightness_dec: Option<PxRect>,
    pub brightness_inc: Option<PxRect>,
    pub brightness_bar: Option<PxRect>,
    pub sound_vol_dec: Option<PxRect>,
    pub sound_vol_inc: Option<PxRect>,
    pub sound_vol_bar: Option<PxRect>,
    pub wu_action_button: Option<PxRect>,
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
    pub bluetooth: BluetoothState,
    pub network: NetworkState,
    pub apps: AppsState,
    pub time_language: TimeLanguageState,
    pub gaming: GamingState,
    pub accessibility: AccessibilityState,
    pub privacy: PrivacySecurityState,
    pub windows_update: WindowsUpdateState,
    pub sound_output_index: usize,
    pub sound_enhancements: bool,
    pub sound_spatial_audio: bool,
    pub sound_input_muted: bool,
    pub focus_assist_enabled: bool,
    pub storage_sense_enabled: bool,
    pub bitlocker_enabled: bool,
    pub wallpaper_mode_index: usize,
    pub wallpaper_fit_index: usize,
    pub accent_on_taskbar: bool,
    pub accent_on_titlebar: bool,
    pub taskbar_autohide: bool,
    pub account_avatar_color_index: usize,
    pub account_session_locked: bool,
    pub family_safety_enabled: bool,
    pub guest_account_enabled: bool,
    pub pinned_to_start: Vec<SettingsCategory>,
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
            bluetooth: BluetoothState::default(),
            network: NetworkState::default(),
            apps: AppsState::default(),
            time_language: TimeLanguageState::default(),
            gaming: GamingState::default(),
            accessibility: AccessibilityState::default(),
            privacy: PrivacySecurityState::default(),
            windows_update: WindowsUpdateState::default(),
            sound_output_index: 0,
            sound_enhancements: true,
            sound_spatial_audio: false,
            sound_input_muted: false,
            focus_assist_enabled: false,
            storage_sense_enabled: true,
            bitlocker_enabled: true,
            wallpaper_mode_index: 0,
            wallpaper_fit_index: 0,
            accent_on_taskbar: false,
            accent_on_titlebar: false,
            taskbar_autohide: false,
            account_avatar_color_index: 0,
            account_session_locked: false,
            family_safety_enabled: false,
            guest_account_enabled: false,
            pinned_to_start: Vec::new(),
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

    /// Sets System > Sound volume percentage directly (clamped 0 to 100).
    pub fn set_sound_volume(&mut self, pct: u8) {
        self.system.sound_volume_pct = pct.min(100);
        if self.system.sound_volume_pct > 0 {
            self.system.sound_muted = false;
        }
        self.last_status_message = format!("Volume set to {}%", self.system.sound_volume_pct);
        self.sync_dialog_trees();
    }

    /// Adjusts System > Sound volume percentage (clamped 0 to 100) and unmutes on positive delta.
    pub fn adjust_sound_volume(&mut self, delta: i16) {
        let next = (self.system.sound_volume_pct as i16 + delta).clamp(0, 100) as u8;
        self.system.sound_volume_pct = next;
        if delta > 0 && next > 0 {
            self.system.sound_muted = false;
        }
        self.last_status_message = format!("Volume set to {}%", self.system.sound_volume_pct);
        self.sync_dialog_trees();
    }

    pub fn toggle_sound_mute(&mut self) {
        self.system.sound_muted = !self.system.sound_muted;
        self.last_status_message = if self.system.sound_muted {
            "Audio muted".to_string()
        } else {
            format!("Audio unmuted ({}%)", self.system.sound_volume_pct)
        };
        self.sync_dialog_trees();
    }

    pub fn current_sound_output(&self) -> &'static str {
        SOUND_OUTPUT_DEVICES[self.sound_output_index % SOUND_OUTPUT_DEVICES.len()]
    }

    pub fn cycle_sound_output(&mut self) {
        self.sound_output_index = (self.sound_output_index + 1) % SOUND_OUTPUT_DEVICES.len();
        self.last_status_message = format!("Output device: {}", self.current_sound_output());
    }

    pub fn current_wallpaper_mode(&self) -> &'static str {
        WALLPAPER_MODES[self.wallpaper_mode_index % WALLPAPER_MODES.len()]
    }

    pub fn current_wallpaper_fit(&self) -> &'static str {
        WALLPAPER_FITS[self.wallpaper_fit_index % WALLPAPER_FITS.len()]
    }

    pub fn cycle_wallpaper_mode(&mut self) {
        self.wallpaper_mode_index = (self.wallpaper_mode_index + 1) % WALLPAPER_MODES.len();
        self.last_status_message = format!("Background mode: {}", self.current_wallpaper_mode());
    }

    pub fn cycle_wallpaper_fit(&mut self) {
        self.wallpaper_fit_index = (self.wallpaper_fit_index + 1) % WALLPAPER_FITS.len();
        self.last_status_message = format!("Wallpaper fit: {}", self.current_wallpaper_fit());
    }

    pub fn toggle_bluetooth(&mut self) {
        self.bluetooth.enabled = !self.bluetooth.enabled;
        self.last_status_message = if self.bluetooth.enabled {
            format!(
                "Bluetooth enabled ({} connected)",
                self.bluetooth.connected_count()
            )
        } else {
            "Bluetooth turned off".to_string()
        };
    }

    pub fn toggle_bluetooth_device(&mut self, index: usize) -> bool {
        let Some(dev) = self.bluetooth.devices.get_mut(index) else {
            return false;
        };
        if !self.bluetooth.enabled {
            self.bluetooth.enabled = true;
        }
        dev.connected = !dev.connected;
        let state = if dev.connected {
            "Connected"
        } else {
            "Disconnected"
        };
        self.last_status_message = format!("{}: {}", dev.name, state);
        true
    }

    pub fn toggle_wifi(&mut self) {
        if self.network.airplane_mode && !self.network.wifi_enabled {
            self.network.airplane_mode = false;
        }
        self.network.wifi_enabled = !self.network.wifi_enabled;
        if !self.network.wifi_enabled {
            self.network.vpn_connected = false;
            self.network.hotspot_enabled = false;
        }
        self.last_status_message = self.network.connection_summary();
    }

    pub fn toggle_airplane_mode(&mut self) {
        self.network.airplane_mode = !self.network.airplane_mode;
        if self.network.airplane_mode {
            self.network.saved_wifi_before_airplane = self.network.wifi_enabled;
            self.network.wifi_enabled = false;
            self.network.vpn_connected = false;
            self.network.hotspot_enabled = false;
            self.bluetooth.enabled = false;
        } else {
            self.network.wifi_enabled = self.network.saved_wifi_before_airplane;
            self.bluetooth.enabled = true;
        }
        self.last_status_message = self.network.connection_summary();
    }

    pub fn cycle_apps_sort(&mut self) {
        self.apps.sort_mode = match self.apps.sort_mode {
            AppsSortMode::NameAsc => AppsSortMode::SizeDesc,
            AppsSortMode::SizeDesc => AppsSortMode::PublisherAsc,
            AppsSortMode::PublisherAsc => AppsSortMode::NameAsc,
        };
        match self.apps.sort_mode {
            AppsSortMode::NameAsc => self.apps.installed_apps.sort_by(|a, b| a.name.cmp(&b.name)),
            AppsSortMode::SizeDesc => self
                .apps
                .installed_apps
                .sort_by(|a, b| b.size_mb.cmp(&a.size_mb).then_with(|| a.name.cmp(&b.name))),
            AppsSortMode::PublisherAsc => self
                .apps
                .installed_apps
                .sort_by(|a, b| a.publisher.cmp(&b.publisher).then_with(|| a.name.cmp(&b.name))),
        }
        self.last_status_message = format!("Sorted apps by {}", self.apps.sort_mode.label());
    }

    pub fn toggle_app_installed(&mut self, app_id: u32) -> bool {
        let Some(entry) = self.apps.installed_apps.iter_mut().find(|a| a.id == app_id) else {
            return false;
        };
        entry.installed = !entry.installed;
        self.last_status_message = if entry.installed {
            format!("Reinstalled {} ({})", entry.name, entry.version)
        } else {
            format!("Uninstalled {}", entry.name)
        };
        true
    }

    /// Advances the Windows Update state machine through Check -> Available -> Downloading -> Restart -> UpToDate.
    pub fn advance_windows_update(&mut self) {
        match self.windows_update.status {
            WindowsUpdateStatus::Paused => {
                self.windows_update.paused = false;
                self.windows_update.status = WindowsUpdateStatus::UpToDate;
                self.last_status_message = "Resumed Windows Update".to_string();
            }
            WindowsUpdateStatus::UpToDate => {
                self.windows_update.status = WindowsUpdateStatus::UpdateAvailable;
                self.windows_update.last_checked = "Just now".to_string();
                self.windows_update.pending_kb =
                    Some("2026-12 Cumulative Update for Windows 11 23H2 (KB5046633)".to_string());
                self.last_status_message = "Found update KB5046633".to_string();
            }
            WindowsUpdateStatus::Checking => {
                self.windows_update.status = WindowsUpdateStatus::UpToDate;
                self.last_status_message = "Update check cancelled".to_string();
            }
            WindowsUpdateStatus::UpdateAvailable => {
                self.windows_update.status = WindowsUpdateStatus::Downloading(65);
                self.last_status_message = "Downloading KB5046633 (65%)".to_string();
            }
            WindowsUpdateStatus::Downloading(_) => {
                self.windows_update.status = WindowsUpdateStatus::RestartRequired;
                self.last_status_message = "KB5046633 installed; restart required".to_string();
            }
            WindowsUpdateStatus::RestartRequired => {
                if let Some(kb) = self.windows_update.pending_kb.take() {
                    self.windows_update.installed_history.insert(0, kb);
                }
                self.system.os_build = "22631.4460".to_string();
                self.windows_update.status = WindowsUpdateStatus::UpToDate;
                self.windows_update.last_checked = "Just now".to_string();
                self.last_status_message =
                    format!("Restart complete; OS Build {}", self.system.os_build);
            }
        }
        self.sync_dialog_trees();
    }

    pub fn toggle_pause_updates(&mut self) {
        self.windows_update.paused = !self.windows_update.paused;
        if self.windows_update.paused {
            self.windows_update.status = WindowsUpdateStatus::Paused;
            self.last_status_message = "Windows Update paused for 1 week".to_string();
        } else {
            self.windows_update.status = if self.windows_update.pending_kb.is_some() {
                WindowsUpdateStatus::UpdateAvailable
            } else {
                WindowsUpdateStatus::UpToDate
            };
            self.last_status_message = "Windows Update resumed".to_string();
        }
    }

    pub fn avatar_rgba(&self) -> [u8; 4] {
        let swatch =
            WIN11_ACCENT_SWATCHES[self.account_avatar_color_index % WIN11_ACCENT_SWATCHES.len()];
        if self.personalization.dark_mode {
            swatch.2
        } else {
            swatch.1
        }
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
        if cmd_id >= IDC_APPS_ITEM_BASE
            && cmd_id < IDC_APPS_ITEM_BASE + self.apps.installed_apps.len() as u32
        {
            return self.toggle_app_installed(cmd_id);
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
                if self.active_page == SettingsPage::SystemSound {
                    self.toggle_sound_mute();
                } else {
                    self.navigate_to(SettingsPage::SystemSound);
                }
                true
            }
            IDC_SOUND_MUTE_TOGGLE => {
                self.toggle_sound_mute();
                true
            }
            IDC_SOUND_VOL_DEC => {
                self.adjust_sound_volume(-10);
                true
            }
            IDC_SOUND_VOL_INC => {
                self.adjust_sound_volume(10);
                true
            }
            IDC_SOUND_OUTPUT_DEVICE => {
                self.cycle_sound_output();
                true
            }
            IDC_SOUND_ENHANCEMENTS => {
                self.sound_enhancements = !self.sound_enhancements;
                self.last_status_message = format!(
                    "Audio enhancements: {}",
                    if self.sound_enhancements { "On" } else { "Off" }
                );
                true
            }
            IDC_SOUND_SPATIAL => {
                self.sound_spatial_audio = !self.sound_spatial_audio;
                self.last_status_message = format!(
                    "Spatial sound (Windows Sonic): {}",
                    if self.sound_spatial_audio { "On" } else { "Off" }
                );
                true
            }
            IDC_SOUND_INPUT_MUTE => {
                self.sound_input_muted = !self.sound_input_muted;
                self.last_status_message = if self.sound_input_muted {
                    "Microphone input muted".to_string()
                } else {
                    "Microphone input active".to_string()
                };
                true
            }
            IDC_SYS_CARD_NOTIFICATIONS => {
                self.system.notifications_enabled = !self.system.notifications_enabled;
                self.last_status_message = format!(
                    "Notifications {}",
                    if self.system.notifications_enabled {
                        "enabled"
                    } else {
                        "disabled"
                    }
                );
                self.sync_dialog_trees();
                true
            }
            IDC_SYS_CARD_FOCUS => {
                self.focus_assist_enabled = !self.focus_assist_enabled;
                self.last_status_message = format!(
                    "Focus session {}",
                    if self.focus_assist_enabled {
                        "active"
                    } else {
                        "ended"
                    }
                );
                true
            }
            IDC_SYS_CARD_STORAGE => {
                self.storage_sense_enabled = !self.storage_sense_enabled;
                if self.storage_sense_enabled && self.system.storage_used_gb > 58 {
                    self.system.storage_used_gb -= 2;
                }
                self.last_status_message = format!(
                    "Storage Sense {} ({} GB used of {} GB)",
                    if self.storage_sense_enabled { "On" } else { "Off" },
                    self.system.storage_used_gb,
                    self.system.storage_total_gb
                );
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
            IDC_SYS_CARD_ACTIVATION => {
                self.last_status_message =
                    "Windows 11 Pro is activated with a digital license".to_string();
                true
            }
            IDC_SYS_CARD_TROUBLESHOOT => {
                self.last_status_message =
                    "Troubleshooter completed: no issues detected".to_string();
                true
            }
            IDC_SYS_CARD_RECOVERY => {
                self.last_status_message =
                    "Recovery options ready (Reset this PC / Advanced startup)".to_string();
                true
            }
            IDC_SYS_CARD_POWER => {
                self.system.power_mode = match self.system.power_mode {
                    PowerMode::BestPowerEfficiency => PowerMode::Balanced,
                    PowerMode::Balanced => PowerMode::BestPerformance,
                    PowerMode::BestPerformance => PowerMode::BestPowerEfficiency,
                };
                self.last_status_message =
                    format!("Power mode: {}", self.system.power_mode.label());
                self.sync_dialog_trees();
                true
            }
            IDC_SYS_CARD_ABOUT => {
                if self.active_page == SettingsPage::SystemAbout {
                    self.last_status_message = format!(
                        "{} | {} {} (Build {})",
                        self.system.pc_name,
                        self.system.os_edition,
                        self.system.os_version,
                        self.system.os_build
                    );
                } else {
                    self.navigate_to(SettingsPage::SystemAbout);
                }
                true
            }
            IDC_ABOUT_COPY_SPECS => {
                self.last_status_message = format!(
                    "Copied device specs: {} / {} {} ({})",
                    self.system.pc_name,
                    self.system.os_edition,
                    self.system.os_version,
                    self.system.os_build
                );
                true
            }
            IDC_ABOUT_BITLOCKER => {
                self.bitlocker_enabled = !self.bitlocker_enabled;
                self.last_status_message = format!(
                    "Device encryption (BitLocker): {}",
                    if self.bitlocker_enabled { "On" } else { "Off" }
                );
                true
            }
            IDC_DISP_IDENTIFY_BTN | IDM_DISP_IDENTIFY => {
                self.display.identify_banner_visible = !self.display.identify_banner_visible;
                self.last_status_message = "Identified Display 1".to_string();
                true
            }
            IDM_DISP_DETECT => {
                self.last_status_message = "Detected 1 active display (Display 1)".to_string();
                true
            }
            IDM_DISP_ADVANCED => {
                self.display.refresh_rate_hz = match self.display.refresh_rate_hz {
                    60 => 120,
                    120 => 144,
                    _ => 60,
                };
                self.last_status_message =
                    format!("Refresh rate set to {} Hz", self.display.refresh_rate_hz);
                true
            }
            IDM_DISP_GRAPHICS => {
                self.gaming.hardware_gpu_scheduling = !self.gaming.hardware_gpu_scheduling;
                self.last_status_message = format!(
                    "Hardware-accelerated GPU scheduling: {}",
                    if self.gaming.hardware_gpu_scheduling {
                        "On"
                    } else {
                        "Off"
                    }
                );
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
            IDM_THEME_APPLY => {
                self.apply_theme_preset(self.personalization.selected_theme_index);
                true
            }
            IDM_THEME_SAVE => {
                self.last_status_message = format!(
                    "Saved custom theme based on {}",
                    self.personalization.active_theme().name
                );
                true
            }
            IDM_THEME_DELETE => {
                self.apply_theme_preset(0);
                self.last_status_message = "Reset to Windows (light) default theme".to_string();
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
                if self.active_page == SettingsPage::PersonalizationBackground {
                    self.cycle_wallpaper_mode();
                } else {
                    self.navigate_to(SettingsPage::PersonalizationBackground);
                }
                true
            }
            IDC_PERS_BG_MODE => {
                self.cycle_wallpaper_mode();
                true
            }
            IDC_PERS_BG_FIT => {
                self.cycle_wallpaper_fit();
                true
            }
            IDC_PERS_CARD_COLORS | IDM_THEME_CUSTOMIZE => {
                self.navigate_to(SettingsPage::PersonalizationColors);
                true
            }
            IDC_PERS_ACCENT_START => {
                self.accent_on_taskbar = !self.accent_on_taskbar;
                self.last_status_message = format!(
                    "Accent color on Start and taskbar: {}",
                    if self.accent_on_taskbar { "On" } else { "Off" }
                );
                true
            }
            IDC_PERS_ACCENT_TITLEBAR => {
                self.accent_on_titlebar = !self.accent_on_titlebar;
                self.last_status_message = format!(
                    "Accent color on title bars: {}",
                    if self.accent_on_titlebar { "On" } else { "Off" }
                );
                true
            }
            IDC_PERS_CARD_THEMES => {
                self.navigate_to(SettingsPage::Category(SettingsCategory::Personalization));
                true
            }
            IDC_PERS_CARD_LOCKSCREEN => {
                self.last_status_message = "Lock screen: Windows Spotlight active".to_string();
                true
            }
            IDC_PERS_CARD_START => {
                self.last_status_message = "Start layout: Default (More pins)".to_string();
                true
            }
            IDC_PERS_CARD_TASKBAR => {
                if self.active_page == SettingsPage::PersonalizationTaskbar {
                    self.personalization.taskbar_alignment =
                        match self.personalization.taskbar_alignment {
                            TaskbarAlignment::Center => TaskbarAlignment::Left,
                            TaskbarAlignment::Left => TaskbarAlignment::Center,
                        };
                    self.last_status_message = format!(
                        "Taskbar alignment: {}",
                        self.personalization.taskbar_alignment.label()
                    );
                } else {
                    self.navigate_to(SettingsPage::PersonalizationTaskbar);
                }
                true
            }
            IDC_PERS_TASKBAR_ALIGN => {
                self.personalization.taskbar_alignment =
                    match self.personalization.taskbar_alignment {
                        TaskbarAlignment::Center => TaskbarAlignment::Left,
                        TaskbarAlignment::Left => TaskbarAlignment::Center,
                    };
                self.last_status_message = format!(
                    "Taskbar alignment: {}",
                    self.personalization.taskbar_alignment.label()
                );
                true
            }
            IDC_PERS_TASKBAR_WIDGETS => {
                self.personalization.show_widgets = !self.personalization.show_widgets;
                self.last_status_message = format!(
                    "Taskbar Widgets: {}",
                    if self.personalization.show_widgets {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_PERS_TASKBAR_TASKVIEW => {
                self.personalization.show_task_view = !self.personalization.show_task_view;
                self.last_status_message = format!(
                    "Task View button: {}",
                    if self.personalization.show_task_view {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_PERS_TASKBAR_AUTOHIDE => {
                self.taskbar_autohide = !self.taskbar_autohide;
                self.last_status_message = format!(
                    "Auto-hide taskbar: {}",
                    if self.taskbar_autohide { "On" } else { "Off" }
                );
                true
            }
            // Bluetooth & devices.
            IDC_BT_MASTER_TOGGLE => {
                self.toggle_bluetooth();
                true
            }
            IDC_BT_DEVICE_0 => self.toggle_bluetooth_device(0),
            IDC_BT_DEVICE_1 => self.toggle_bluetooth_device(1),
            IDC_BT_DEVICE_2 => self.toggle_bluetooth_device(2),
            IDC_BT_TOUCHPAD_TOGGLE => {
                self.bluetooth.touchpad_enabled = !self.bluetooth.touchpad_enabled;
                self.last_status_message = format!(
                    "Touchpad: {}",
                    if self.bluetooth.touchpad_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_BT_PRINTER_CARD => {
                self.last_status_message =
                    format!("Default printer: {}", self.bluetooth.default_printer);
                true
            }
            // Network & internet.
            IDC_NET_WIFI_TOGGLE => {
                self.toggle_wifi();
                true
            }
            IDC_NET_AIRPLANE_TOGGLE => {
                self.toggle_airplane_mode();
                true
            }
            IDC_NET_VPN_TOGGLE => {
                if self.network.wifi_enabled && !self.network.airplane_mode {
                    self.network.vpn_connected = !self.network.vpn_connected;
                    self.last_status_message = if self.network.vpn_connected {
                        "VPN connected (vibeOS WireGuard)".to_string()
                    } else {
                        "VPN disconnected".to_string()
                    };
                } else {
                    self.last_status_message = "Connect Wi-Fi before enabling VPN".to_string();
                }
                true
            }
            IDC_NET_HOTSPOT_TOGGLE => {
                if self.network.wifi_enabled && !self.network.airplane_mode {
                    self.network.hotspot_enabled = !self.network.hotspot_enabled;
                    self.last_status_message = format!(
                        "Mobile hotspot: {}",
                        if self.network.hotspot_enabled {
                            "On"
                        } else {
                            "Off"
                        }
                    );
                } else {
                    self.last_status_message = "Mobile hotspot requires active Wi-Fi".to_string();
                }
                true
            }
            IDC_NET_METERED_TOGGLE => {
                self.network.metered_connection = !self.network.metered_connection;
                self.last_status_message = format!(
                    "Metered connection: {}",
                    if self.network.metered_connection {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_NET_PROXY_TOGGLE => {
                self.network.proxy_enabled = !self.network.proxy_enabled;
                self.last_status_message = format!(
                    "Automatic proxy setup: {}",
                    if self.network.proxy_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            // Apps.
            IDC_APPS_SORT_CYCLE => {
                self.cycle_apps_sort();
                true
            }
            IDC_APPS_STORE_ONLY => {
                self.apps.store_only_mode = !self.apps.store_only_mode;
                self.last_status_message = if self.apps.store_only_mode {
                    "App installs restricted to Microsoft Store only".to_string()
                } else {
                    "App installs allowed from anywhere".to_string()
                };
                true
            }
            // Accounts (Darcy Reed).
            IDC_ACCT_CARD_YOUR_INFO | IDM_ACCT_CHANGE_SETTINGS => {
                self.navigate_to(SettingsPage::AccountsYourInfo);
                true
            }
            IDC_ACCT_CARD_BACKUP => {
                self.account.windows_backup_enabled = !self.account.windows_backup_enabled;
                self.last_status_message = format!(
                    "Windows backup for {}: {}",
                    self.account.display_name,
                    if self.account.windows_backup_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                self.sync_dialog_trees();
                true
            }
            IDC_ACCT_CARD_SIGNIN => {
                self.account.sign_in_pin_enabled = !self.account.sign_in_pin_enabled;
                self.last_status_message = format!(
                    "Windows Hello PIN for {}: {}",
                    self.account.display_name,
                    if self.account.sign_in_pin_enabled {
                        "Enabled"
                    } else {
                        "Disabled"
                    }
                );
                self.sync_dialog_trees();
                true
            }
            IDC_ACCT_MSA_TOGGLE => {
                self.account.microsoft_account_linked = !self.account.microsoft_account_linked;
                self.last_status_message = if self.account.microsoft_account_linked {
                    format!("Linked Microsoft account ({})", self.account.email)
                } else {
                    format!("Switched {} to local account", self.account.display_name)
                };
                true
            }
            IDC_ACCT_AVATAR_CYCLE => {
                self.account_avatar_color_index =
                    (self.account_avatar_color_index + 1) % WIN11_ACCENT_SWATCHES.len();
                self.last_status_message = format!(
                    "{} avatar tint: {}",
                    self.account.display_name,
                    WIN11_ACCENT_SWATCHES[self.account_avatar_color_index].0
                );
                true
            }
            IDC_ACCT_LOCK_BTN => {
                self.account_session_locked = !self.account_session_locked;
                self.last_status_message = if self.account_session_locked {
                    format!("Session locked for {}", self.account.display_name)
                } else {
                    format!("Session active for {}", self.account.display_name)
                };
                true
            }
            IDC_ACCT_CARD_EMAIL => {
                self.last_status_message = format!(
                    "Primary account: {} ({})",
                    self.account.email,
                    if self.account.microsoft_account_linked {
                        "Microsoft account"
                    } else {
                        "Local account"
                    }
                );
                true
            }
            IDC_ACCT_CARD_FAMILY | IDC_ACCT_FAMILY_TOGGLE => {
                self.family_safety_enabled = !self.family_safety_enabled;
                self.last_status_message = format!(
                    "Family safety reporting: {}",
                    if self.family_safety_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_ACCT_CARD_OTHER_USERS | IDC_ACCT_OTHER_USERS_ADD => {
                self.guest_account_enabled = !self.guest_account_enabled;
                self.last_status_message = if self.guest_account_enabled {
                    "Added local Guest account".to_string()
                } else {
                    "Removed local Guest account".to_string()
                };
                true
            }
            // Time & language.
            IDC_TIME_AUTO_TIME => {
                self.time_language.auto_time = !self.time_language.auto_time;
                self.last_status_message = format!(
                    "Set time automatically: {}",
                    if self.time_language.auto_time {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_TIME_AUTO_TZ => {
                self.time_language.auto_timezone = !self.time_language.auto_timezone;
                self.last_status_message = format!(
                    "Set time zone automatically: {}",
                    if self.time_language.auto_timezone {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_TIME_TZ_CYCLE => {
                self.time_language.timezone_index =
                    (self.time_language.timezone_index + 1) % TIMEZONES.len();
                self.last_status_message =
                    format!("Time zone: {}", self.time_language.current_timezone());
                true
            }
            IDC_TIME_24H_TOGGLE => {
                self.time_language.use_24h_clock = !self.time_language.use_24h_clock;
                self.last_status_message = if self.time_language.use_24h_clock {
                    "Clock format: 24-hour".to_string()
                } else {
                    "Clock format: 12-hour (AM/PM)".to_string()
                };
                true
            }
            IDC_TIME_LANG_CYCLE => {
                self.time_language.language_index =
                    (self.time_language.language_index + 1) % DISPLAY_LANGUAGES.len();
                self.last_status_message = format!(
                    "Windows display language: {}",
                    self.time_language.current_language()
                );
                true
            }
            // Gaming.
            IDC_GAME_BAR_TOGGLE => {
                self.gaming.game_bar_enabled = !self.gaming.game_bar_enabled;
                self.last_status_message = format!(
                    "Game Bar: {}",
                    if self.gaming.game_bar_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_GAME_CAPTURES_TOGGLE => {
                self.gaming.background_recording = !self.gaming.background_recording;
                self.last_status_message = format!(
                    "Background recording: {}",
                    if self.gaming.background_recording {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_GAME_MODE_TOGGLE => {
                self.gaming.game_mode_enabled = !self.gaming.game_mode_enabled;
                self.last_status_message = format!(
                    "Game Mode: {}",
                    if self.gaming.game_mode_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_GAME_HAGS_TOGGLE => {
                self.gaming.hardware_gpu_scheduling = !self.gaming.hardware_gpu_scheduling;
                self.last_status_message = format!(
                    "Hardware-accelerated GPU scheduling: {}",
                    if self.gaming.hardware_gpu_scheduling {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            // Accessibility.
            IDC_ACC_TEXT_SIZE_CYCLE => {
                self.accessibility.text_scale_index =
                    (self.accessibility.text_scale_index + 1) % ACCESSIBILITY_TEXT_SCALES.len();
                self.last_status_message = format!(
                    "Text size: {}%",
                    self.accessibility.current_text_scale_pct()
                );
                true
            }
            IDC_ACC_CONTRAST_TOGGLE => {
                self.accessibility.high_contrast = !self.accessibility.high_contrast;
                self.last_status_message = format!(
                    "High contrast theme: {}",
                    if self.accessibility.high_contrast {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_ACC_NARRATOR_TOGGLE => {
                self.accessibility.narrator_enabled = !self.accessibility.narrator_enabled;
                self.last_status_message = format!(
                    "Narrator: {}",
                    if self.accessibility.narrator_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_ACC_MAGNIFIER_TOGGLE => {
                self.accessibility.magnifier_enabled = !self.accessibility.magnifier_enabled;
                self.last_status_message = format!(
                    "Magnifier: {}",
                    if self.accessibility.magnifier_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_ACC_CAPTIONS_TOGGLE => {
                self.accessibility.live_captions = !self.accessibility.live_captions;
                self.last_status_message = format!(
                    "Live captions: {}",
                    if self.accessibility.live_captions {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_ACC_MONO_AUDIO_TOGGLE => {
                self.accessibility.mono_audio = !self.accessibility.mono_audio;
                self.last_status_message = format!(
                    "Mono audio: {}",
                    if self.accessibility.mono_audio {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            // Privacy & security.
            IDC_PRIV_DEFENDER_TOGGLE => {
                self.privacy.realtime_protection = !self.privacy.realtime_protection;
                self.last_status_message = format!(
                    "Windows Security real-time protection: {}",
                    if self.privacy.realtime_protection {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_PRIV_FIREWALL_TOGGLE => {
                self.privacy.firewall_enabled = !self.privacy.firewall_enabled;
                self.last_status_message = format!(
                    "Windows Defender Firewall: {}",
                    if self.privacy.firewall_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_PRIV_FIND_DEVICE_TOGGLE => {
                self.privacy.find_my_device = !self.privacy.find_my_device;
                self.last_status_message = format!(
                    "Find my device: {}",
                    if self.privacy.find_my_device {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_PRIV_LOCATION_TOGGLE => {
                self.privacy.location_enabled = !self.privacy.location_enabled;
                self.last_status_message = format!(
                    "Location services: {}",
                    if self.privacy.location_enabled {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_PRIV_CAMERA_TOGGLE => {
                self.privacy.camera_access = !self.privacy.camera_access;
                self.last_status_message = format!(
                    "Camera access: {}",
                    if self.privacy.camera_access {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_PRIV_MIC_TOGGLE => {
                self.privacy.microphone_access = !self.privacy.microphone_access;
                self.last_status_message = format!(
                    "Microphone access: {}",
                    if self.privacy.microphone_access {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_PRIV_DIAGNOSTICS_TOGGLE => {
                self.privacy.optional_diagnostics = !self.privacy.optional_diagnostics;
                self.last_status_message = format!(
                    "Optional diagnostic data: {}",
                    if self.privacy.optional_diagnostics {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            // Windows Update.
            IDC_WU_CHECK_BTN => {
                self.advance_windows_update();
                true
            }
            IDC_WU_PAUSE_TOGGLE => {
                self.toggle_pause_updates();
                true
            }
            IDC_WU_GET_LATEST_TOGGLE => {
                self.windows_update.get_latest_updates = !self.windows_update.get_latest_updates;
                self.last_status_message = format!(
                    "Get latest updates early: {}",
                    if self.windows_update.get_latest_updates {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_WU_ACTIVE_HOURS_TOGGLE => {
                self.windows_update.auto_active_hours = !self.windows_update.auto_active_hours;
                self.last_status_message = format!(
                    "Automatic active hours: {}",
                    if self.windows_update.auto_active_hours {
                        "On"
                    } else {
                        "Off"
                    }
                );
                true
            }
            IDC_WU_HISTORY_CARD => {
                self.last_status_message = format!(
                    "Update history: {} installed ({})",
                    self.windows_update.installed_history.len(),
                    self.windows_update
                        .installed_history
                        .first()
                        .map(String::as_str)
                        .unwrap_or("None")
                );
                true
            }
            // Account flyout & Nav rail context menu commands.
            IDM_ACCT_MANAGE => {
                self.navigate_to(SettingsPage::AccountsYourInfo);
                self.last_status_message = "Opened Darcy Reed account management".to_string();
                self.account_flyout_open = false;
                true
            }
            IDM_ACCT_LOCK => {
                self.account_session_locked = true;
                self.last_status_message = "Session locked for Darcy Reed".to_string();
                self.account_flyout_open = false;
                true
            }
            IDM_ACCT_SIGN_OUT => {
                self.account_session_locked = true;
                self.last_status_message = "Sign out requested for Darcy Reed".to_string();
                self.account_flyout_open = false;
                true
            }
            IDM_NAV_PIN_START => {
                let cat = self.active_page.parent_category();
                if !self.pinned_to_start.contains(&cat) {
                    self.pinned_to_start.push(cat);
                }
                self.last_status_message = format!("Pinned {} to Start", cat.label());
                true
            }
            IDM_NAV_NEW_WINDOW => {
                self.last_status_message =
                    format!("Opened {} in new window", self.active_page.breadcrumb());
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
                    value_badge: Some(self.windows_update.heading()),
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
                    id: IDC_SYS_CARD_FOCUS,
                    title: "Focus".to_string(),
                    subtitle: "Reduce distractions with timed focus sessions".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.focus_assist_enabled),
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
                        "{} GB used of {} GB on Local Disk (C:) (Storage Sense)",
                        self.system.storage_used_gb, self.system.storage_total_gb
                    ),
                    value_badge: None,
                    toggle_state: Some(self.storage_sense_enabled),
                    chevron: false,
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
            SettingsPage::SystemSound => vec![
                SettingsCardDescriptor {
                    id: IDC_SOUND_OUTPUT_DEVICE,
                    title: "Choose where to play sound".to_string(),
                    subtitle: self.current_sound_output().to_string(),
                    value_badge: Some("Switch".to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_SOUND_MUTE_TOGGLE,
                    title: "Output audio".to_string(),
                    subtitle: if self.system.sound_muted {
                        "Audio output is currently muted".to_string()
                    } else {
                        format!("Playing at {}% volume", self.system.sound_volume_pct)
                    },
                    value_badge: None,
                    toggle_state: Some(!self.system.sound_muted),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_SOUND_ENHANCEMENTS,
                    title: "Audio enhancements".to_string(),
                    subtitle: "Device default effects for clearer playback".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.sound_enhancements),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_SOUND_SPATIAL,
                    title: "Spatial audio".to_string(),
                    subtitle: "Windows Sonic for Headphones".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.sound_spatial_audio),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_SOUND_INPUT_MUTE,
                    title: "Microphone array (vibeOS Audio)".to_string(),
                    subtitle: "Input device active state".to_string(),
                    value_badge: None,
                    toggle_state: Some(!self.sound_input_muted),
                    chevron: false,
                },
            ],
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
                    id: IDC_ABOUT_COPY_SPECS,
                    title: "Device specifications".to_string(),
                    subtitle: "AMD Ryzen 9 7950X 16-Core | 32.0 GB RAM | 64-bit OS".to_string(),
                    value_badge: Some("Copy".to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_SYS_CARD_ABOUT,
                    title: "Windows specifications".to_string(),
                    subtitle: format!(
                        "{}, Version {}, OS build {} | Registered to {} ({})",
                        self.system.os_edition,
                        self.system.os_version,
                        self.system.os_build,
                        self.account.display_name,
                        self.account.profile_path
                    ),
                    value_badge: Some("Activated".to_string()),
                    toggle_state: None,
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ABOUT_BITLOCKER,
                    title: "Device encryption (BitLocker)".to_string(),
                    subtitle: "Protect Local Disk (C:) with hardware encryption".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.bitlocker_enabled),
                    chevron: false,
                },
            ],
            SettingsPage::Category(SettingsCategory::Bluetooth) => {
                let mut cards = vec![SettingsCardDescriptor {
                    id: IDC_BT_MASTER_TOGGLE,
                    title: "Bluetooth".to_string(),
                    subtitle: if self.bluetooth.enabled {
                        format!(
                            "Discoverable as {} ({} connected)",
                            self.system.pc_name,
                            self.bluetooth.connected_count()
                        )
                    } else {
                        "Bluetooth is turned off".to_string()
                    },
                    value_badge: None,
                    toggle_state: Some(self.bluetooth.enabled),
                    chevron: false,
                }];
                let dev_ids = [IDC_BT_DEVICE_0, IDC_BT_DEVICE_1, IDC_BT_DEVICE_2];
                for (idx, dev) in self.bluetooth.devices.iter().enumerate() {
                    if let Some(&cid) = dev_ids.get(idx) {
                        let is_conn = self.bluetooth.enabled && dev.connected;
                        cards.push(SettingsCardDescriptor {
                            id: cid,
                            title: dev.name.clone(),
                            subtitle: format!(
                                "{} | {} | Battery {}%",
                                dev.kind,
                                if is_conn { "Connected" } else { "Paired" },
                                dev.battery_pct
                            ),
                            value_badge: None,
                            toggle_state: Some(is_conn),
                            chevron: false,
                        });
                    }
                }
                cards.push(SettingsCardDescriptor {
                    id: IDC_BT_TOUCHPAD_TOGGLE,
                    title: "Touchpad".to_string(),
                    subtitle: "Taps, gestures, scrolling, and sensitivity".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.bluetooth.touchpad_enabled),
                    chevron: false,
                });
                cards.push(SettingsCardDescriptor {
                    id: IDC_BT_PRINTER_CARD,
                    title: "Printers & scanners".to_string(),
                    subtitle: format!("Default: {}", self.bluetooth.default_printer),
                    value_badge: Some("Ready".to_string()),
                    toggle_state: None,
                    chevron: true,
                });
                cards
            }
            SettingsPage::Category(SettingsCategory::Network) => vec![
                SettingsCardDescriptor {
                    id: IDC_NET_WIFI_TOGGLE,
                    title: "Wi-Fi".to_string(),
                    subtitle: if self.network.wifi_enabled {
                        format!("Connected to {}", self.network.wifi_ssid)
                    } else {
                        "Connect, manage known networks, metered network".to_string()
                    },
                    value_badge: None,
                    toggle_state: Some(self.network.wifi_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_NET_AIRPLANE_TOGGLE,
                    title: "Airplane mode".to_string(),
                    subtitle: "Stop all wireless communication (Wi-Fi and Bluetooth)".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.network.airplane_mode),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_NET_VPN_TOGGLE,
                    title: "VPN".to_string(),
                    subtitle: "vibeOS WireGuard tunnel".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.network.vpn_connected),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_NET_HOTSPOT_TOGGLE,
                    title: "Mobile hotspot".to_string(),
                    subtitle: "Share your internet connection with other devices".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.network.hotspot_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_NET_METERED_TOGGLE,
                    title: "Metered connection".to_string(),
                    subtitle: "Limit background downloads on this network".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.network.metered_connection),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_NET_PROXY_TOGGLE,
                    title: "Proxy".to_string(),
                    subtitle: "Automatically detect proxy server settings".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.network.proxy_enabled),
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
                    subtitle: format!(
                        "{} ({}) | {}",
                        self.current_wallpaper_mode(),
                        self.current_wallpaper_fit(),
                        self.personalization.active_theme().name
                    ),
                    value_badge: Some(self.current_wallpaper_mode().to_string()),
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
                SettingsCardDescriptor {
                    id: IDC_PERS_ACCENT_START,
                    title: "Show accent color on Start and taskbar".to_string(),
                    subtitle: format!("Current accent: {}", self.personalization.accent_name()),
                    value_badge: None,
                    toggle_state: Some(self.accent_on_taskbar),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_ACCENT_TITLEBAR,
                    title: "Show accent color on title bars and window borders".to_string(),
                    subtitle: "Apply accent tint to active window chrome".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.accent_on_titlebar),
                    chevron: false,
                },
            ],
            SettingsPage::PersonalizationBackground => vec![
                SettingsCardDescriptor {
                    id: IDC_PERS_BG_MODE,
                    title: "Personalize your background".to_string(),
                    subtitle: format!(
                        "Active wallpaper: {}",
                        self.personalization.active_theme().name
                    ),
                    value_badge: Some(self.current_wallpaper_mode().to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_BG_FIT,
                    title: "Choose a fit for your desktop image".to_string(),
                    subtitle: "How the wallpaper scales across your monitor".to_string(),
                    value_badge: Some(self.current_wallpaper_fit().to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_DARK_MODE_CHK,
                    title: "Dark mode".to_string(),
                    subtitle: "Match system chrome to dark wallpaper".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.personalization.dark_mode),
                    chevron: false,
                },
            ],
            SettingsPage::PersonalizationTaskbar => vec![
                SettingsCardDescriptor {
                    id: IDC_PERS_TASKBAR_ALIGN,
                    title: "Taskbar alignment".to_string(),
                    subtitle: format!(
                        "Current: {} (toggle between Center and Left)",
                        self.personalization.taskbar_alignment.label()
                    ),
                    value_badge: None,
                    toggle_state: Some(
                        self.personalization.taskbar_alignment == TaskbarAlignment::Center,
                    ),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_TASKBAR_WIDGETS,
                    title: "Widgets".to_string(),
                    subtitle: "Show the Widgets entry point on the taskbar".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.personalization.show_widgets),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_TASKBAR_TASKVIEW,
                    title: "Task view".to_string(),
                    subtitle: "Show the virtual desktops switcher button".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.personalization.show_task_view),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PERS_TASKBAR_AUTOHIDE,
                    title: "Automatically hide the taskbar".to_string(),
                    subtitle: "Slide taskbar out of view until pointer reaches bottom".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.taskbar_autohide),
                    chevron: false,
                },
            ],
            SettingsPage::Category(SettingsCategory::Apps) => {
                let mut cards = vec![
                    SettingsCardDescriptor {
                        id: IDC_APPS_SORT_CYCLE,
                        title: "Sort installed apps".to_string(),
                        subtitle: format!(
                            "{} installed ({} MB total)",
                            self.apps.installed_count(),
                            self.apps.installed_total_mb()
                        ),
                        value_badge: Some(self.apps.sort_mode.label().to_string()),
                        toggle_state: None,
                        chevron: true,
                    },
                    SettingsCardDescriptor {
                        id: IDC_APPS_STORE_ONLY,
                        title: "Choose where to get apps".to_string(),
                        subtitle: if self.apps.store_only_mode {
                            "The Microsoft Store only (Recommended)"
                        } else {
                            "Anywhere (allow Win32 and Store apps)"
                        }
                        .to_string(),
                        value_badge: None,
                        toggle_state: Some(self.apps.store_only_mode),
                        chevron: false,
                    },
                ];
                for app in &self.apps.installed_apps {
                    cards.push(SettingsCardDescriptor {
                        id: app.id,
                        title: app.name.clone(),
                        subtitle: format!("{} | v{} | {} MB", app.publisher, app.version, app.size_mb),
                        value_badge: None,
                        toggle_state: Some(app.installed),
                        chevron: false,
                    });
                }
                cards
            }
            SettingsPage::Category(SettingsCategory::Accounts) => vec![
                SettingsCardDescriptor {
                    id: IDC_ACCT_CARD_YOUR_INFO,
                    title: "Your info".to_string(),
                    subtitle: format!(
                        "{} ({}) | {} | {}",
                        self.account.display_name,
                        self.account.role,
                        self.account.email,
                        self.account.profile_path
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
                    subtitle: format!(
                        "Sync {} settings, apps, and preferences",
                        self.account.display_name
                    ),
                    value_badge: None,
                    toggle_state: Some(self.account.windows_backup_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ACCT_CARD_EMAIL,
                    title: "Email & accounts".to_string(),
                    subtitle: format!("Primary: {}", self.account.email),
                    value_badge: Some("1 account".to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_ACCT_CARD_FAMILY,
                    title: "Family".to_string(),
                    subtitle: "Manage family group safety and activity reporting".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.family_safety_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ACCT_CARD_OTHER_USERS,
                    title: "Other users".to_string(),
                    subtitle: if self.guest_account_enabled {
                        "Local Guest account enabled".to_string()
                    } else {
                        "Only Darcy Reed has an account on this PC".to_string()
                    },
                    value_badge: None,
                    toggle_state: Some(self.guest_account_enabled),
                    chevron: false,
                },
            ],
            SettingsPage::AccountsYourInfo => vec![
                SettingsCardDescriptor {
                    id: IDC_ACCT_MSA_TOGGLE,
                    title: "Microsoft account link".to_string(),
                    subtitle: if self.account.microsoft_account_linked {
                        format!(
                            "Signed in as {} ({})",
                            self.account.email, self.account.profile_path
                        )
                    } else {
                        format!(
                            "Using a local Administrator account ({})",
                            self.account.profile_path
                        )
                    },
                    value_badge: None,
                    toggle_state: Some(self.account.microsoft_account_linked),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ACCT_AVATAR_CYCLE,
                    title: "Profile avatar badge color".to_string(),
                    subtitle: format!(
                        "Initials {} | Tint: {}",
                        self.account.avatar_initials,
                        WIN11_ACCENT_SWATCHES[self.account_avatar_color_index].0
                    ),
                    value_badge: Some("Cycle".to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_ACCT_CARD_SIGNIN,
                    title: "Windows Hello PIN".to_string(),
                    subtitle: "Fast sign-in for Darcy Reed".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.account.sign_in_pin_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ACCT_LOCK_BTN,
                    title: "Session lock status".to_string(),
                    subtitle: if self.account_session_locked {
                        "Session locked (click to unlock)".to_string()
                    } else {
                        "Signed in and active (Administrator)".to_string()
                    },
                    value_badge: None,
                    toggle_state: Some(self.account_session_locked),
                    chevron: false,
                },
            ],
            SettingsPage::Category(SettingsCategory::TimeLanguage) => vec![
                SettingsCardDescriptor {
                    id: IDC_TIME_AUTO_TIME,
                    title: "Set time automatically".to_string(),
                    subtitle: "Synchronize system clock with time.windows.com".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.time_language.auto_time),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_TIME_AUTO_TZ,
                    title: "Set time zone automatically".to_string(),
                    subtitle: "Adjust time zone based on network location".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.time_language.auto_timezone),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_TIME_TZ_CYCLE,
                    title: "Time zone".to_string(),
                    subtitle: self.time_language.current_timezone().to_string(),
                    value_badge: Some("Change".to_string()),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_TIME_24H_TOGGLE,
                    title: "24-hour clock format".to_string(),
                    subtitle: if self.time_language.use_24h_clock {
                        "Taskbar clock displays 16:35".to_string()
                    } else {
                        "Taskbar clock displays 4:35 PM".to_string()
                    },
                    value_badge: None,
                    toggle_state: Some(self.time_language.use_24h_clock),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_TIME_LANG_CYCLE,
                    title: "Windows display language".to_string(),
                    subtitle: self.time_language.current_language().to_string(),
                    value_badge: Some("Switch".to_string()),
                    toggle_state: None,
                    chevron: true,
                },
            ],
            SettingsPage::Category(SettingsCategory::Gaming) => vec![
                SettingsCardDescriptor {
                    id: IDC_GAME_BAR_TOGGLE,
                    title: "Game Bar".to_string(),
                    subtitle: "Open Game Bar with Win+G for performance overlay and clips"
                        .to_string(),
                    value_badge: None,
                    toggle_state: Some(self.gaming.game_bar_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_GAME_CAPTURES_TOGGLE,
                    title: "Captures (background recording)".to_string(),
                    subtitle: "Record what happened in the last 30 seconds of gameplay".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.gaming.background_recording),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_GAME_MODE_TOGGLE,
                    title: "Game Mode".to_string(),
                    subtitle: "Optimize your PC for play by turning background tasks off"
                        .to_string(),
                    value_badge: None,
                    toggle_state: Some(self.gaming.game_mode_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_GAME_HAGS_TOGGLE,
                    title: "Hardware-accelerated GPU scheduling".to_string(),
                    subtitle: "Reduce frame latency and improve graphics throughput".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.gaming.hardware_gpu_scheduling),
                    chevron: false,
                },
            ],
            SettingsPage::Category(SettingsCategory::Accessibility) => vec![
                SettingsCardDescriptor {
                    id: IDC_ACC_TEXT_SIZE_CYCLE,
                    title: "Text size".to_string(),
                    subtitle: "Make text larger across Windows and WinUI apps".to_string(),
                    value_badge: Some(format!("{}%", self.accessibility.current_text_scale_pct())),
                    toggle_state: None,
                    chevron: true,
                },
                SettingsCardDescriptor {
                    id: IDC_ACC_CONTRAST_TOGGLE,
                    title: "Contrast themes".to_string(),
                    subtitle: "High contrast color palette for clearer visual legibility"
                        .to_string(),
                    value_badge: None,
                    toggle_state: Some(self.accessibility.high_contrast),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ACC_NARRATOR_TOGGLE,
                    title: "Narrator".to_string(),
                    subtitle: "Screen reader that describes text and controls aloud".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.accessibility.narrator_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ACC_MAGNIFIER_TOGGLE,
                    title: "Magnifier".to_string(),
                    subtitle: "Enlarge part or all of your screen".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.accessibility.magnifier_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ACC_CAPTIONS_TOGGLE,
                    title: "Live captions".to_string(),
                    subtitle: "Automatically transcribe spoken audio on screen".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.accessibility.live_captions),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_ACC_MONO_AUDIO_TOGGLE,
                    title: "Mono audio".to_string(),
                    subtitle: "Combine left and right audio channels into one".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.accessibility.mono_audio),
                    chevron: false,
                },
            ],
            SettingsPage::Category(SettingsCategory::PrivacySecurity) => vec![
                SettingsCardDescriptor {
                    id: IDC_PRIV_DEFENDER_TOGGLE,
                    title: "Windows Security real-time protection".to_string(),
                    subtitle: "Locate and stop malware from installing or running".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.privacy.realtime_protection),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PRIV_FIREWALL_TOGGLE,
                    title: "Firewall & network protection".to_string(),
                    subtitle: "Block unauthorized inbound network traffic".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.privacy.firewall_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PRIV_FIND_DEVICE_TOGGLE,
                    title: "Find my device".to_string(),
                    subtitle: "Track this PC if it is lost or stolen".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.privacy.find_my_device),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PRIV_LOCATION_TOGGLE,
                    title: "Location services".to_string(),
                    subtitle: "Allow Windows and apps to access device location".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.privacy.location_enabled),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PRIV_CAMERA_TOGGLE,
                    title: "Camera access".to_string(),
                    subtitle: "Allow apps to access your camera".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.privacy.camera_access),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PRIV_MIC_TOGGLE,
                    title: "Microphone access".to_string(),
                    subtitle: "Allow apps to access your microphone".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.privacy.microphone_access),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_PRIV_DIAGNOSTICS_TOGGLE,
                    title: "Send optional diagnostic data".to_string(),
                    subtitle: "Share browsing and app usage diagnostics".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.privacy.optional_diagnostics),
                    chevron: false,
                },
            ],
            SettingsPage::Category(SettingsCategory::WindowsUpdate) => vec![
                SettingsCardDescriptor {
                    id: IDC_WU_GET_LATEST_TOGGLE,
                    title: "Get the latest updates as soon as they're available".to_string(),
                    subtitle: "Receive non-security updates and fixes early".to_string(),
                    value_badge: None,
                    toggle_state: Some(self.windows_update.get_latest_updates),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_WU_PAUSE_TOGGLE,
                    title: "Pause updates".to_string(),
                    subtitle: if self.windows_update.paused {
                        "Updates are paused for 1 week".to_string()
                    } else {
                        "Temporarily pause updates for 1 week".to_string()
                    },
                    value_badge: None,
                    toggle_state: Some(self.windows_update.paused),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_WU_ACTIVE_HOURS_TOGGLE,
                    title: "Active hours".to_string(),
                    subtitle: "Automatically adjust active hours based on device activity"
                        .to_string(),
                    value_badge: None,
                    toggle_state: Some(self.windows_update.auto_active_hours),
                    chevron: false,
                },
                SettingsCardDescriptor {
                    id: IDC_WU_HISTORY_CARD,
                    title: "Update history".to_string(),
                    subtitle: self
                        .windows_update
                        .installed_history
                        .first()
                        .cloned()
                        .unwrap_or_else(|| "No updates installed yet".to_string()),
                    value_badge: Some(format!(
                        "{} installed",
                        self.windows_update.installed_history.len()
                    )),
                    toggle_state: None,
                    chevron: true,
                },
            ],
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

        let mut search_results = Vec::new();
        if self.search_focused && !self.search_query.trim().is_empty() {
            let matches = self.filtered_search_results();
            for (idx, _) in matches.iter().take(6).enumerate() {
                search_results.push((
                    idx,
                    PxRect {
                        x: search_box.x,
                        y: search_box.y + search_box.h + 4 + (idx as i32) * 34,
                        w: search_box.w,
                        h: 32,
                    },
                ));
            }
        }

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
        let mut display_keep_button = None;
        let mut display_revert_button = None;
        let mut brightness_dec = None;
        let mut brightness_inc = None;
        let mut brightness_bar = None;
        let mut sound_vol_dec = None;
        let mut sound_vol_inc = None;
        let mut sound_vol_bar = None;
        let mut wu_action_button = None;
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
                if self.display.pending_changes {
                    display_keep_button = Some(PxRect {
                        x: hero.x + 14,
                        y: hero.y + hero.h - 38,
                        w: 102,
                        h: 28,
                    });
                    display_revert_button = Some(PxRect {
                        x: hero.x + 124,
                        y: hero.y + hero.h - 38,
                        w: 74,
                        h: 28,
                    });
                }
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
            SettingsPage::SystemSound => {
                let hero = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: inner_w,
                    h: 64,
                };
                sound_vol_dec = Some(PxRect {
                    x: hero.x + hero.w - 82,
                    y: hero.y + 19,
                    w: 30,
                    h: 26,
                });
                sound_vol_inc = Some(PxRect {
                    x: hero.x + hero.w - 46,
                    y: hero.y + 19,
                    w: 30,
                    h: 26,
                });
                sound_vol_bar = Some(PxRect {
                    x: hero.x + 132,
                    y: hero.y + 24,
                    w: (hero.w - 228).max(60),
                    h: 16,
                });
                hero_rect = Some(hero);
                cursor_y += hero.h + 14;
            }
            SettingsPage::Category(SettingsCategory::Bluetooth)
            | SettingsPage::Category(SettingsCategory::Network)
            | SettingsPage::Category(SettingsCategory::Apps) => {
                let hero = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: inner_w,
                    h: 70,
                };
                hero_rect = Some(hero);
                cursor_y += hero.h + 14;
            }
            SettingsPage::Category(SettingsCategory::Personalization)
            | SettingsPage::PersonalizationBackground => {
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
            SettingsPage::Category(SettingsCategory::WindowsUpdate) => {
                let hero = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: inner_w,
                    h: 88,
                };
                wu_action_button = Some(PxRect {
                    x: hero.x + hero.w - 148,
                    y: hero.y + 26,
                    w: 132,
                    h: 34,
                });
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
            search_results,
            nav_items,
            content_pane,
            breadcrumb,
            hero_rect,
            rename_button,
            identify_button,
            display_keep_button,
            display_revert_button,
            brightness_dec,
            brightness_inc,
            brightness_bar,
            sound_vol_dec,
            sound_vol_inc,
            sound_vol_bar,
            wu_action_button,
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
        // Floating search dropdown sits above the nav rail when open.
        for (idx, rect) in &layout.search_results {
            if rect.contains(x, y) {
                return Some(SettingsHitTarget::SearchResult(*idx));
            }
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
        if let Some(r) = layout.display_keep_button {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::DisplayKeepChanges);
            }
        }
        if let Some(r) = layout.display_revert_button {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::DisplayRevertChanges);
            }
        }
        if let Some(r) = layout.brightness_bar {
            if r.contains(x, y) {
                let pct = (((x - r.x) * 100) / r.w.max(1)).clamp(0, 100) as u8;
                return Some(SettingsHitTarget::BrightnessSlider(pct));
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
        if let Some(r) = layout.sound_vol_bar {
            if r.contains(x, y) {
                let pct = (((x - r.x) * 100) / r.w.max(1)).clamp(0, 100) as u8;
                return Some(SettingsHitTarget::SoundVolumeSlider(pct));
            }
        }
        if let Some(r) = layout.sound_vol_dec {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::SoundVolumeDecrease);
            }
        }
        if let Some(r) = layout.sound_vol_inc {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::SoundVolumeIncrease);
            }
        }
        if let Some(r) = layout.wu_action_button {
            if r.contains(x, y) {
                return Some(SettingsHitTarget::WindowsUpdateAction);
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
            SettingsHitTarget::SearchResult(idx) => {
                let results = self.filtered_search_results();
                if let Some(item) = results.get(idx) {
                    let page = item.target_page;
                    self.search_focused = false;
                    self.navigate_to(page);
                    self.last_status_message = format!("Navigated to {}", item.title);
                    true
                } else {
                    false
                }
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
            SettingsHitTarget::DisplayKeepChanges => self.handle_wm_command(IDC_DISP_APPLY_BTN),
            SettingsHitTarget::DisplayRevertChanges => self.handle_wm_command(IDC_DISP_REVERT_BTN),
            SettingsHitTarget::BrightnessDecrease => {
                self.handle_wm_command(IDC_DISP_BRIGHTNESS_DEC)
            }
            SettingsHitTarget::BrightnessIncrease => {
                self.handle_wm_command(IDC_DISP_BRIGHTNESS_INC)
            }
            SettingsHitTarget::BrightnessSlider(pct) => {
                self.set_brightness(pct);
                true
            }
            SettingsHitTarget::SoundVolumeDecrease => self.handle_wm_command(IDC_SOUND_VOL_DEC),
            SettingsHitTarget::SoundVolumeIncrease => self.handle_wm_command(IDC_SOUND_VOL_INC),
            SettingsHitTarget::SoundVolumeSlider(pct) => {
                self.set_sound_volume(pct);
                true
            }
            SettingsHitTarget::WindowsUpdateAction => self.handle_wm_command(IDC_WU_CHECK_BTN),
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
        fill_circle(&mut buf, w, h, avatar_cx, avatar_cy, 20, self.avatar_rgba());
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
                fill_rounded_rect(&mut buf, w, h, pill, accent, 1);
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
                    if self.display.identify_banner_visible {
                        let badge = PxRect {
                            x: hero.x + 14,
                            y: hero.y + 14,
                            w: 152,
                            h: 24,
                        };
                        fill_rounded_rect(&mut buf, w, h, badge, accent, 4);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            badge.x + 8,
                            badge.y + 6,
                            &format!(
                                "Display 1 ({} Hz)",
                                self.display.refresh_rate_hz
                            ),
                            [0xFF, 0xFF, 0xFF, 0xFF],
                            TextStyle::bold(11.0),
                            badge.x + badge.w - 6,
                        );
                    }
                    if let Some(btn) = layout.display_keep_button {
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::Button,
                            ControlState::Defaulted,
                            to_theme_rect(btn),
                            Some("Keep changes"),
                            0,
                        );
                    }
                    if let Some(btn) = layout.display_revert_button {
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::Button,
                            ControlState::Normal,
                            to_theme_rect(btn),
                            Some("Revert"),
                            0,
                        );
                    }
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
                        let thumb_x =
                            bar.x + (bar.w * self.display.brightness_pct as i32) / 100;
                        let thumb_y = bar.y + bar.h / 2;
                        fill_circle(&mut buf, w, h, thumb_x, thumb_y, 7, [0xFF, 0xFF, 0xFF, 0xFF]);
                        fill_circle(&mut buf, w, h, thumb_x, thumb_y, 5, accent);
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
                SettingsPage::SystemSound => {
                    let vol_label = if self.system.sound_muted {
                        "Volume: Muted".to_string()
                    } else {
                        format!("Volume: {}%", self.system.sound_volume_pct)
                    };
                    if let Some(bar) = layout.sound_vol_bar {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            hero.x + 16,
                            bar.y,
                            &vol_label,
                            text_primary,
                            TextStyle::bold(12.0),
                            bar.x - 8,
                        );
                        let effective_vol = if self.system.sound_muted {
                            0
                        } else {
                            self.system.sound_volume_pct
                        };
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::ProgressBar,
                            ControlState::Normal,
                            to_theme_rect(bar),
                            None,
                            effective_vol,
                        );
                        let thumb_x = bar.x + (bar.w * effective_vol as i32) / 100;
                        let thumb_y = bar.y + bar.h / 2;
                        fill_circle(&mut buf, w, h, thumb_x, thumb_y, 7, [0xFF, 0xFF, 0xFF, 0xFF]);
                        fill_circle(&mut buf, w, h, thumb_x, thumb_y, 5, accent);
                    }
                    if let Some(dec) = layout.sound_vol_dec {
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
                    if let Some(inc) = layout.sound_vol_inc {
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
                SettingsPage::Category(SettingsCategory::Bluetooth) => {
                    let status_col = if self.bluetooth.enabled {
                        accent
                    } else {
                        card_border
                    };
                    fill_circle(&mut buf, w, h, hero.x + 32, hero.y + 35, 18, status_col);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 28,
                        hero.y + 29,
                        "B",
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        TextStyle::bold(13.0),
                        hero.x + 50,
                    );
                    let heading = if self.bluetooth.enabled {
                        format!(
                            "Bluetooth is on ({} devices connected)",
                            self.bluetooth.connected_count()
                        )
                    } else {
                        "Bluetooth is turned off".to_string()
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 62,
                        hero.y + 16,
                        &heading,
                        text_primary,
                        TextStyle::bold(14.0),
                        hero.x + hero.w - 16,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 62,
                        hero.y + 38,
                        &format!("Discoverable as {}", self.system.pc_name),
                        text_secondary,
                        TextStyle::regular(11.0),
                        hero.x + hero.w - 16,
                    );
                }
                SettingsPage::Category(SettingsCategory::Network) => {
                    // Draw 4 signal strength bars for Wi-Fi status.
                    let connected = self.network.wifi_enabled && !self.network.airplane_mode;
                    for bar_idx in 0..4i32 {
                        let bh = 8 + bar_idx * 5;
                        let br = PxRect {
                            x: hero.x + 18 + bar_idx * 8,
                            y: hero.y + 46 - bh,
                            w: 5,
                            h: bh,
                        };
                        let col = if connected && (bar_idx as u8) < self.network.signal_bars {
                            accent
                        } else {
                            card_border
                        };
                        fill_rect(&mut buf, w, h, br, col);
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 64,
                        hero.y + 16,
                        &self.network.connection_summary(),
                        text_primary,
                        TextStyle::bold(14.0),
                        hero.x + hero.w - 16,
                    );
                    let sub = if self.network.metered_connection {
                        "Private network | Metered connection"
                    } else {
                        "Private network | IPv4 & IPv6 connectivity"
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 64,
                        hero.y + 38,
                        sub,
                        text_secondary,
                        TextStyle::regular(11.0),
                        hero.x + hero.w - 16,
                    );
                }
                SettingsPage::Category(SettingsCategory::Apps) => {
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 18,
                        hero.y + 16,
                        &format!(
                            "Installed apps ({} of {})",
                            self.apps.installed_count(),
                            self.apps.installed_apps.len()
                        ),
                        text_primary,
                        TextStyle::bold(14.0),
                        hero.x + hero.w - 16,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 18,
                        hero.y + 38,
                        &format!(
                            "Total footprint: {} MB | Sort: {}",
                            self.apps.installed_total_mb(),
                            self.apps.sort_mode.label()
                        ),
                        text_secondary,
                        TextStyle::regular(11.0),
                        hero.x + hero.w - 16,
                    );
                }
                SettingsPage::Category(SettingsCategory::Personalization)
                | SettingsPage::PersonalizationBackground => {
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
                    let avatar_col = self.avatar_rgba();
                    fill_circle(&mut buf, w, h, hero.x + 38, hero.y + 38, 24, avatar_col);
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
                    let role_line = if self.account_session_locked {
                        format!(
                            "{} | {} | {} (Locked)",
                            self.account.email, self.account.role, self.account.profile_path
                        )
                    } else {
                        format!(
                            "{} | {} | {}",
                            self.account.email, self.account.role, self.account.profile_path
                        )
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 76,
                        hero.y + 40,
                        &role_line,
                        text_secondary,
                        TextStyle::regular(12.0),
                        hero.x + hero.w - 16,
                    );
                }
                SettingsPage::Category(SettingsCategory::WindowsUpdate) => {
                    let (badge_col, glyph) = match self.windows_update.status {
                        WindowsUpdateStatus::UpToDate => ([0x10, 0x7C, 0x10, 0xFF], "OK"),
                        WindowsUpdateStatus::Paused | WindowsUpdateStatus::RestartRequired => {
                            ([0xCA, 0x50, 0x10, 0xFF], "!")
                        }
                        _ => (accent, "WU"),
                    };
                    fill_circle(&mut buf, w, h, hero.x + 34, hero.y + 42, 20, badge_col);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 25,
                        hero.y + 36,
                        glyph,
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        TextStyle::bold(11.0),
                        hero.x + 54,
                    );
                    let heading = self.windows_update.heading();
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 66,
                        hero.y + 16,
                        &heading,
                        text_primary,
                        TextStyle::bold(15.0),
                        hero.x + hero.w - 160,
                    );
                    let detail = if let Some(kb) = &self.windows_update.pending_kb {
                        kb.clone()
                    } else {
                        format!("Last checked: {}", self.windows_update.last_checked)
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        hero.x + 66,
                        hero.y + 40,
                        &detail,
                        text_secondary,
                        TextStyle::regular(11.0),
                        hero.x + hero.w - 160,
                    );
                    if let WindowsUpdateStatus::Downloading(pct) = self.windows_update.status {
                        let pbar = PxRect {
                            x: hero.x + 66,
                            y: hero.y + 62,
                            w: (hero.w - 230).max(80),
                            h: 12,
                        };
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::ProgressBar,
                            ControlState::Normal,
                            to_theme_rect(pbar),
                            None,
                            pct,
                        );
                    }
                    if let Some(btn) = layout.wu_action_button {
                        fill_rounded_rect(&mut buf, w, h, btn, accent, 5);
                        let label = self.windows_update.action_label();
                        let lw = measure_text_px(label, TextStyle::bold(11.0));
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            btn.x + ((btn.w - lw) / 2).max(6),
                            btn.y + 10,
                            label,
                            [0xFF, 0xFF, 0xFF, 0xFF],
                            TextStyle::bold(11.0),
                            btn.x + btn.w - 4,
                        );
                    }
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

        // 8b. Floating search results dropdown when the search box is focused with a query.
        if !layout.search_results.is_empty() {
            let matches = self.filtered_search_results();
            let first = layout.search_results[0].1;
            let last = layout.search_results[layout.search_results.len() - 1].1;
            let panel = PxRect {
                x: first.x - 2,
                y: first.y - 2,
                w: first.w + 4,
                h: (last.y + last.h - first.y) + 4,
            };
            fill_rounded_rect(&mut buf, w, h, panel, card_bg, 6);
            stroke_rect(&mut buf, w, h, panel, card_border);
            for (idx, rect) in &layout.search_results {
                if let Some(item) = matches.get(*idx) {
                    let hovered = self.hovered_target == Some(SettingsHitTarget::SearchResult(*idx));
                    if hovered {
                        fill_rounded_rect(&mut buf, w, h, *rect, card_hover, 4);
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        rect.x + 10,
                        rect.y + 9,
                        item.title,
                        text_primary,
                        TextStyle::regular(12.0),
                        rect.x + rect.w - 8,
                    );
                }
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
    let radius = rect.h / 2;
    if on {
        fill_rounded_rect(buf, w, h, rect, accent, radius);
    } else {
        let track = if dark {
            [0x3B, 0x3B, 0x3B, 0xFF]
        } else {
            [0xE9, 0xE9, 0xE9, 0xFF]
        };
        fill_rounded_rect(buf, w, h, rect, border, radius);
        let inner = PxRect {
            x: rect.x + 1,
            y: rect.y + 1,
            w: (rect.w - 2).max(1),
            h: (rect.h - 2).max(1),
        };
        fill_rounded_rect(buf, w, h, inner, track, (radius - 1).max(0));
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

    #[test]
    fn all_eleven_categories_have_interactive_cards_and_state_transitions() {
        let mut app = Win11SettingsRecomp::new();
        let eleven = [
            SettingsCategory::System,
            SettingsCategory::Bluetooth,
            SettingsCategory::Network,
            SettingsCategory::Personalization,
            SettingsCategory::Apps,
            SettingsCategory::Accounts,
            SettingsCategory::TimeLanguage,
            SettingsCategory::Gaming,
            SettingsCategory::Accessibility,
            SettingsCategory::PrivacySecurity,
            SettingsCategory::WindowsUpdate,
        ];
        for cat in eleven {
            app.navigate_to(SettingsPage::Category(cat));
            let cards = app.active_cards();
            assert!(
                cards.len() >= 4,
                "Category {:?} should expose at least 4 interactive cards",
                cat
            );
            // Every card on the category page must dispatch a non-stub WM_COMMAND.
            for card in &cards {
                assert!(
                    app.handle_wm_command(card.id),
                    "Card id {} on {:?} returned false",
                    card.id,
                    cat
                );
                // Re-navigate back to cat in case the card drilled into a sub-page.
                app.navigate_to(SettingsPage::Category(cat));
            }
        }
    }

    #[test]
    fn system_sound_about_and_display_interactions() {
        let mut app = Win11SettingsRecomp::new();
        app.handle_wm_size(1024, 680);

        // Sound sub-page: volume +/- buttons, mute toggle, output device cycle, enhancements.
        app.navigate_to(SettingsPage::SystemSound);
        let initial_vol = app.system.sound_volume_pct;
        let layout = app.compute_layout(1024, 680);
        let dec = layout.sound_vol_dec.expect("sound vol dec");
        let inc = layout.sound_vol_inc.expect("sound vol inc");
        assert!(app.handle_mouse_click(dec.x + 5, dec.y + 5));
        assert_eq!(app.system.sound_volume_pct, initial_vol - 10);
        assert!(app.handle_wm_command(IDC_SOUND_MUTE_TOGGLE));
        assert!(app.system.sound_muted);
        assert!(app.handle_mouse_click(inc.x + 5, inc.y + 5));
        assert!(!app.system.sound_muted);
        assert_eq!(app.system.sound_volume_pct, initial_vol);

        let first_out = app.current_sound_output();
        assert!(app.handle_wm_command(IDC_SOUND_OUTPUT_DEVICE));
        assert_ne!(app.current_sound_output(), first_out);
        assert!(app.handle_wm_command(IDC_SOUND_SPATIAL));
        assert!(app.sound_spatial_audio);

        // About sub-page: copy specs and BitLocker toggle.
        app.navigate_to(SettingsPage::SystemAbout);
        assert!(app.handle_wm_command(IDC_ABOUT_COPY_SPECS));
        assert!(app.last_status_message.contains(&app.system.pc_name));
        let bl = app.bitlocker_enabled;
        assert!(app.handle_wm_command(IDC_ABOUT_BITLOCKER));
        assert_eq!(app.bitlocker_enabled, !bl);

        // Display sub-page: pending changes expose clickable Keep changes / Revert buttons.
        app.navigate_to(SettingsPage::SystemDisplay);
        app.set_display_resolution(1);
        let disp_layout = app.compute_layout(1024, 680);
        let keep = disp_layout.display_keep_button.expect("Keep changes button");
        assert_eq!(
            app.hit_test(keep.x + 5, keep.y + 5),
            Some(SettingsHitTarget::DisplayKeepChanges)
        );
        assert!(app.handle_mouse_click(keep.x + 5, keep.y + 5));
        assert!(!app.display.pending_changes);
        assert_eq!(app.display.current_resolution().0, 2560);
    }

    #[test]
    fn personalization_wallpaper_accent_and_taskbar_behaviors() {
        let mut app = Win11SettingsRecomp::new();
        app.handle_wm_size(1024, 680);

        // Wallpaper (Background) sub-page exposes all 6 clickable wallpaper swatches + mode/fit.
        app.navigate_to(SettingsPage::PersonalizationBackground);
        let bg_layout = app.compute_layout(1024, 680);
        assert_eq!(bg_layout.theme_swatches.len(), WIN11_THEME_PRESETS.len());
        let (_, swatch4) = bg_layout.theme_swatches[4];
        assert!(app.handle_mouse_click(swatch4.x + 6, swatch4.y + 6));
        assert_eq!(app.personalization.active_theme().name, "Sunrise");

        assert_eq!(app.current_wallpaper_mode(), "Picture");
        assert!(app.handle_wm_command(IDC_PERS_BG_MODE));
        assert_eq!(app.current_wallpaper_mode(), "Solid color");
        assert_eq!(app.current_wallpaper_fit(), "Fill");
        assert!(app.handle_wm_command(IDC_PERS_BG_FIT));
        assert_eq!(app.current_wallpaper_fit(), "Fit");

        // Colors sub-page: accent swatch + Start/taskbar & title bar accent toggles.
        app.navigate_to(SettingsPage::PersonalizationColors);
        assert!(app.handle_wm_command(IDC_PERS_ACCENT_START));
        assert!(app.accent_on_taskbar);
        assert!(app.handle_wm_command(IDC_PERS_ACCENT_TITLEBAR));
        assert!(app.accent_on_titlebar);

        // Taskbar sub-page: Center <-> Left alignment, Widgets, Task View, Auto-hide.
        app.navigate_to(SettingsPage::PersonalizationTaskbar);
        assert_eq!(
            app.personalization.taskbar_alignment,
            TaskbarAlignment::Center
        );
        assert!(app.handle_wm_command(IDC_PERS_TASKBAR_ALIGN));
        assert_eq!(app.personalization.taskbar_alignment, TaskbarAlignment::Left);
        assert!(app.handle_wm_command(IDC_PERS_TASKBAR_WIDGETS));
        assert!(!app.personalization.show_widgets);
        assert!(app.handle_wm_command(IDC_PERS_TASKBAR_AUTOHIDE));
        assert!(app.taskbar_autohide);
    }

    #[test]
    fn apps_category_sort_and_install_toggles() {
        let mut app = Win11SettingsRecomp::new();
        app.navigate_to(SettingsPage::Category(SettingsCategory::Apps));
        let initial_count = app.apps.installed_count();
        let initial_mb = app.apps.installed_total_mb();
        assert_eq!(initial_count, 6);

        // Uninstall Microsoft Edge (IDC_APPS_ITEM_BASE).
        assert!(app.handle_wm_command(IDC_APPS_ITEM_BASE));
        assert_eq!(app.apps.installed_count(), initial_count - 1);
        assert!(app.apps.installed_total_mb() < initial_mb);

        // Reinstall Microsoft Edge.
        assert!(app.handle_wm_command(IDC_APPS_ITEM_BASE));
        assert_eq!(app.apps.installed_count(), initial_count);
        assert_eq!(app.apps.installed_total_mb(), initial_mb);

        // Cycle sort order to Size (Large to small).
        assert!(app.handle_wm_command(IDC_APPS_SORT_CYCLE));
        assert_eq!(app.apps.sort_mode, AppsSortMode::SizeDesc);
        assert!(app.apps.installed_apps[0].size_mb >= app.apps.installed_apps[1].size_mb);

        // Toggle Store-only mode.
        assert!(app.handle_wm_command(IDC_APPS_STORE_ONLY));
        assert!(app.apps.store_only_mode);
    }

    #[test]
    fn accounts_darcy_reed_profile_and_menu_commands() {
        let mut app = Win11SettingsRecomp::new();
        app.navigate_to(SettingsPage::AccountsYourInfo);
        assert_eq!(app.account.display_name, "Darcy Reed");
        assert_eq!(app.account.email, "darcy.reed@vibeos.local");
        assert!(app.account.microsoft_account_linked);

        // Toggle Microsoft account link -> local account.
        assert!(app.handle_wm_command(IDC_ACCT_MSA_TOGGLE));
        assert!(!app.account.microsoft_account_linked);

        // Cycle Darcy Reed avatar tint color.
        let prev_idx = app.account_avatar_color_index;
        assert!(app.handle_wm_command(IDC_ACCT_AVATAR_CYCLE));
        assert_eq!(app.account_avatar_color_index, prev_idx + 1);

        // Lock session via menu command, then unlock via Your info toggle.
        assert!(app.handle_wm_command(IDM_ACCT_LOCK));
        assert!(app.account_session_locked);
        assert!(app.handle_wm_command(IDC_ACCT_LOCK_BTN));
        assert!(!app.account_session_locked);

        // Family safety and Other users (Guest account) toggles.
        assert!(app.handle_wm_command(IDC_ACCT_CARD_FAMILY));
        assert!(app.family_safety_enabled);
        assert!(app.handle_wm_command(IDC_ACCT_CARD_OTHER_USERS));
        assert!(app.guest_account_enabled);
    }

    #[test]
    fn windows_update_lifecycle_and_pause_resume() {
        let mut app = Win11SettingsRecomp::new();
        app.handle_wm_size(1024, 680);
        app.navigate_to(SettingsPage::Category(SettingsCategory::WindowsUpdate));
        assert_eq!(app.windows_update.status, WindowsUpdateStatus::UpToDate);

        let layout = app.compute_layout(1024, 680);
        let btn = layout.wu_action_button.expect("Windows Update action button");
        assert_eq!(
            app.hit_test(btn.x + 10, btn.y + 10),
            Some(SettingsHitTarget::WindowsUpdateAction)
        );

        // Step 1: Check for updates -> UpdateAvailable.
        assert!(app.handle_mouse_click(btn.x + 10, btn.y + 10));
        assert_eq!(
            app.windows_update.status,
            WindowsUpdateStatus::UpdateAvailable
        );
        assert!(app.windows_update.pending_kb.is_some());

        // Step 2: Download & install -> Downloading(65).
        assert!(app.handle_mouse_click(btn.x + 10, btn.y + 10));
        assert_eq!(
            app.windows_update.status,
            WindowsUpdateStatus::Downloading(65)
        );

        // Step 3: Finish install -> RestartRequired.
        assert!(app.handle_mouse_click(btn.x + 10, btn.y + 10));
        assert_eq!(
            app.windows_update.status,
            WindowsUpdateStatus::RestartRequired
        );

        // Step 4: Restart now -> UpToDate with bumped OS build and history entry.
        let prev_hist = app.windows_update.installed_history.len();
        assert!(app.handle_mouse_click(btn.x + 10, btn.y + 10));
        assert_eq!(app.windows_update.status, WindowsUpdateStatus::UpToDate);
        assert_eq!(app.system.os_build, "22631.4460");
        assert_eq!(app.windows_update.installed_history.len(), prev_hist + 1);

        // Pause and resume updates.
        assert!(app.handle_wm_command(IDC_WU_PAUSE_TOGGLE));
        assert!(app.windows_update.paused);
        assert_eq!(app.windows_update.status, WindowsUpdateStatus::Paused);
        assert!(app.handle_wm_command(IDC_WU_CHECK_BTN));
        assert!(!app.windows_update.paused);
        assert_eq!(app.windows_update.status, WindowsUpdateStatus::UpToDate);
    }

    #[test]
    fn bluetooth_network_time_gaming_accessibility_privacy_and_search_dropdown() {
        let mut app = Win11SettingsRecomp::new();
        app.handle_wm_size(1024, 680);

        // Bluetooth: disconnect device 0, toggle master off/on.
        app.navigate_to(SettingsPage::Category(SettingsCategory::Bluetooth));
        assert_eq!(app.bluetooth.connected_count(), 2);
        assert!(app.handle_wm_command(IDC_BT_DEVICE_0));
        assert_eq!(app.bluetooth.connected_count(), 1);
        assert!(app.handle_wm_command(IDC_BT_MASTER_TOGGLE));
        assert_eq!(app.bluetooth.connected_count(), 0);

        // Network: airplane mode suspends Wi-Fi and Bluetooth, toggling off restores Wi-Fi.
        app.navigate_to(SettingsPage::Category(SettingsCategory::Network));
        assert!(app.network.wifi_enabled);
        assert!(app.handle_wm_command(IDC_NET_AIRPLANE_TOGGLE));
        assert!(app.network.airplane_mode);
        assert!(!app.network.wifi_enabled);
        assert!(app.handle_wm_command(IDC_NET_AIRPLANE_TOGGLE));
        assert!(!app.network.airplane_mode);
        assert!(app.network.wifi_enabled);
        assert!(app.handle_wm_command(IDC_NET_VPN_TOGGLE));
        assert!(app.network.vpn_connected);

        // Time & language, Gaming, Accessibility, Privacy.
        assert!(app.handle_wm_command(IDC_TIME_24H_TOGGLE));
        assert!(app.time_language.use_24h_clock);
        assert!(app.handle_wm_command(IDC_GAME_CAPTURES_TOGGLE));
        assert!(app.gaming.background_recording);
        assert!(app.handle_wm_command(IDC_ACC_TEXT_SIZE_CYCLE));
        assert_eq!(app.accessibility.current_text_scale_pct(), 115);
        assert!(app.handle_wm_command(IDC_PRIV_DIAGNOSTICS_TOGGLE));
        assert!(app.privacy.optional_diagnostics);

        // Search dropdown: focus search box, type "bluetooth", click first result.
        let layout = app.compute_layout(1024, 680);
        assert!(app.handle_mouse_click(layout.search_box.x + 8, layout.search_box.y + 8));
        app.set_search_query("bluetooth");
        let sr_layout = app.compute_layout(1024, 680);
        assert!(!sr_layout.search_results.is_empty());
        let (_, first_r) = sr_layout.search_results[0];
        assert_eq!(
            app.hit_test(first_r.x + 8, first_r.y + 8),
            Some(SettingsHitTarget::SearchResult(0))
        );
        assert!(app.handle_mouse_click(first_r.x + 8, first_r.y + 8));
        assert_eq!(
            app.active_page,
            SettingsPage::Category(SettingsCategory::Bluetooth)
        );

        // Render all 11 categories to RGBA32 and verify distinct non-empty output.
        let mut prev_buf = Vec::new();
        for cat in SettingsCategory::ALL {
            app.navigate_to(SettingsPage::Category(cat));
            let buf = app.render_rgba32(960, 640);
            assert_eq!(buf.len(), 960 * 640 * 4);
            if !prev_buf.is_empty() {
                assert_ne!(buf, prev_buf, "Category {:?} matched previous render", cat);
            }
            prev_buf = buf;
        }
    }

    #[test]
    fn sidebar_clicks_interactive_controls_identity_and_host_truetype_rendering() {
        use std::cell::RefCell;

        thread_local! {
            static DRAW_CALLS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
            static MEASURE_CALLS: RefCell<usize> = const { RefCell::new(0) };
        }

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.borrow_mut().push(text.to_string()));
            if x >= 0 && y >= 0 && stride_px > 0 {
                let idx = (y as usize * stride_px + x as usize) * 4;
                if idx + 3 < buf.len() {
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }

        fn mock_measure(text: &str, style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| *c.borrow_mut() += 1);
            (text.chars().count() as f32 * style.size_px * 0.55).round() as i32
        }

        let _guard = crate::ported::text_render::install_host_text_renderer(
            mock_draw,
            mock_measure,
        );

        let mut app = Win11SettingsRecomp::new();
        app.handle_wm_size(1024, 680);

        // 1. Clicking all 11 Win11 sidebar categories switches pages and changes RGBA32 output.
        let eleven = [
            SettingsCategory::System,
            SettingsCategory::Bluetooth,
            SettingsCategory::Network,
            SettingsCategory::Personalization,
            SettingsCategory::Apps,
            SettingsCategory::Accounts,
            SettingsCategory::TimeLanguage,
            SettingsCategory::Gaming,
            SettingsCategory::Accessibility,
            SettingsCategory::PrivacySecurity,
            SettingsCategory::WindowsUpdate,
        ];
        let mut prev_frame = Vec::new();
        for cat in eleven {
            let layout = app.compute_layout(1024, 680);
            let (_, nav_rect) = layout
                .nav_items
                .iter()
                .find(|(c, _)| *c == cat)
                .copied()
                .expect("category present in nav rail");
            assert!(app.handle_mouse_click(nav_rect.x + 12, nav_rect.y + 12));
            assert_eq!(app.active_page, SettingsPage::Category(cat));
            let frame = app.render_rgba32(1024, 680);
            if !prev_frame.is_empty() {
                assert_ne!(frame, prev_frame, "clicked category {:?} must change pixels", cat);
            }
            prev_frame = frame;
        }

        // 2. Accounts and System > About report Darcy Reed and C:\Users\user accurately.
        assert_eq!(app.account.display_name, "Darcy Reed");
        assert_eq!(app.account.profile_path, "C:\\Users\\user");
        DRAW_CALLS.with(|c| c.borrow_mut().clear());
        MEASURE_CALLS.with(|c| *c.borrow_mut() = 0);
        app.navigate_to(SettingsPage::Category(SettingsCategory::Accounts));
        let _ = app.render_rgba32(1024, 680);
        let acct_drawn = DRAW_CALLS.with(|c| c.borrow().clone());
        assert!(
            acct_drawn.iter().any(|s| s.contains("Darcy Reed")),
            "Accounts page must draw Darcy Reed via host TrueType renderer"
        );
        assert!(
            acct_drawn.iter().any(|s| s.contains("C:\\Users\\user")),
            "Accounts page must draw C:\\Users\\user via host TrueType renderer"
        );
        assert!(
            MEASURE_CALLS.with(|c| *c.borrow()) > 0,
            "Host measure_text_px must be invoked"
        );

        DRAW_CALLS.with(|c| c.borrow_mut().clear());
        app.navigate_to(SettingsPage::SystemAbout);
        let _ = app.render_rgba32(1024, 680);
        let about_drawn = DRAW_CALLS.with(|c| c.borrow().clone());
        assert!(
            about_drawn.iter().any(|s| s.contains("Darcy Reed") && s.contains("C:\\Users\\user")),
            "System > About must report Darcy Reed and C:\\Users\\user"
        );

        // 3. Interactive controls mutate state and change rendered RGBA32 output:
        //    - Sound volume slider click
        app.navigate_to(SettingsPage::SystemSound);
        let before_vol = app.render_rgba32(1024, 680);
        let sound_layout = app.compute_layout(1024, 680);
        let vol_bar = sound_layout.sound_vol_bar.expect("sound volume slider bar");
        assert!(app.handle_mouse_click(vol_bar.x + vol_bar.w / 4, vol_bar.y + vol_bar.h / 2));
        assert!(app.system.sound_volume_pct <= 35);
        let after_vol = app.render_rgba32(1024, 680);
        assert_ne!(before_vol, after_vol);

        //    - Display brightness slider click + Fluent toggle + resolution/scale dropdowns
        app.navigate_to(SettingsPage::SystemDisplay);
        let before_disp = app.render_rgba32(1024, 680);
        let disp_layout = app.compute_layout(1024, 680);
        let b_bar = disp_layout.brightness_bar.expect("brightness slider bar");
        assert!(app.handle_mouse_click(b_bar.x + (b_bar.w * 3) / 4, b_bar.y + b_bar.h / 2));
        let prev_res = app.display.resolution_index;
        let prev_scale = app.display.scale_index;
        assert!(app.handle_wm_command(IDC_DISP_RES_COMBO));
        assert!(app.handle_wm_command(IDC_DISP_SCALE_COMBO));
        assert_ne!(app.display.resolution_index, prev_res);
        assert_ne!(app.display.scale_index, prev_scale);
        let after_disp = app.render_rgba32(1024, 680);
        assert_ne!(before_disp, after_disp);

        //    - Personalization accent color swatch & dark mode toggle
        app.navigate_to(SettingsPage::PersonalizationColors);
        let before_col = app.render_rgba32(1024, 680);
        let col_layout = app.compute_layout(1024, 680);
        let (_, swatch_rect) = col_layout.accent_swatches[4];
        assert!(app.handle_mouse_click(swatch_rect.x + 8, swatch_rect.y + 8));
        assert_eq!(app.personalization.accent_color_index, 4);
        let after_swatch = app.render_rgba32(1024, 680);
        assert_ne!(before_col, after_swatch);
        assert!(app.handle_wm_command(IDC_PERS_DARK_MODE_CHK));
        let after_dark = app.render_rgba32(1024, 680);
        assert_ne!(after_swatch, after_dark);
    }
}
