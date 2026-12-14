//! Reassembled Windows Logon & Lock Screen (`logonui.exe` / `msgina.dll`, Win2K through Win11).
//!
//! Covers authentic per-edition Windows Logon and Lock Screen experiences for Darcy Reed:
//! - Windows 2000 Professional: Classic Ctrl+Alt+Del Secure Attention Sequence (SAS),
//!   Log On to Windows dialog with expandable Domain/Dial-up options, Windows Security
//!   dialog, and Shut Down Windows dialog (`ThemeEra::Classic9x2k`).
//! - Windows XP Professional: Luna Blue Welcome Screen with user tiles, password box,
//!   green arrow submit, password hint popup, and Turn Off Computer modal (`ThemeEra::WinXpLuna`).
//! - Windows 7 Ultimate: Aero glass user picture frame, translucent password input,
//!   Switch User flow, Aero orb branding, Ease of Access, and red Shut down split-button
//!   (`ThemeEra::Win7Aero`).
//! - Windows 10 Pro: Spotlight lock screen curtain with bottom-left clock/date, acrylic
//!   sign-in screen with Windows Hello PIN / Password toggle, reveal button, and flyouts
//!   (`ThemeEra::Win10Fluent`).
//! - Windows 11 Pro: WinUI 3 / Mica Bloom lock screen curtain with top-centered clock/date,
//!   frosted sign-in screen with Windows Hello PIN / Password / Face sign-in options, and
//!   rounded system flyouts (`ThemeEra::Win11WinUi3`).
//!
//! Embeds authentic `RecompDialogSpec` templates (13 dialogs), `RecompControlSpec` arrays,
//! `RecompMenuItem` trees (5 menus), `RecompAccel` shortcuts, and an interactive
//! `LogonUiRecomp` state machine with `RecompDialogTree` layout, hit-testing, and `uxtheme`
//! RGBA32 rendering.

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
// PE metadata and Win32 window/style constants
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "LogonUI.exe";
pub const PE_COMPANION_DLL: &str = "msgina.dll";
pub const PE_EDITION_SPAN: &str = "Win2K-Win11";
pub const DEFAULT_USER_NAME: &str = "Darcy Reed";
pub const DEFAULT_DOMAIN_NAME: &str = "VIBEOS-PC";
pub const DEFAULT_USER_ROLE: &str = "Administrator";
pub const DEFAULT_PASSWORD_HINT: &str = "Our favorite OS";
pub const MAX_FAILED_ATTEMPTS: u32 = 5;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;
const DS_CENTER: u32 = 0x0000_0800;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const ES_PASSWORD: u32 = 0x0000_0020;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

const STYLE_DLG_MODAL: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_CENTER;
const STYLE_DLG_FULL: u32 = WS_POPUP | WS_VISIBLE | DS_SETFONT;

const STYLE_BTN: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBTN: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_CHK: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_GRP: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_EDIT: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL;
const STYLE_PASS: u32 = STYLE_EDIT | ES_PASSWORD;
const STYLE_COMBO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST;

pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes used by dispatch_key.
pub const VK_BACK: u16 = 0x08;
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_UP: u16 = 0x26;
pub const VK_DOWN: u16 = 0x28;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;

// ---------------------------------------------------------------------------
// Dialog Resource IDs (aligned with msgina.dll and LogonUI.exe conventions)
// ---------------------------------------------------------------------------

pub const IDD_WIN2K_CAD: u32 = 1400;
pub const IDD_WIN2K_LOGON: u32 = 1500;
pub const IDD_WIN2K_SECURITY: u32 = 1600;
pub const IDD_WIN2K_SHUTDOWN: u32 = 2200;
pub const IDD_XP_WELCOME: u32 = 3001;
pub const IDD_XP_TURNOFF: u32 = 3002;
pub const IDD_WIN7_AERO_LOGON: u32 = 4001;
pub const IDD_WIN10_LOCK_CURTAIN: u32 = 5001;
pub const IDD_WIN10_SIGNIN: u32 = 5002;
pub const IDD_WIN11_LOCK_CURTAIN: u32 = 6001;
pub const IDD_WIN11_SIGNIN: u32 = 6002;
pub const IDD_EASE_OF_ACCESS: u32 = 7001;
pub const IDD_CHANGE_PASSWORD: u32 = 7002;

// ---------------------------------------------------------------------------
// Control and Command IDs
// ---------------------------------------------------------------------------

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;

// Win2K CAD / Logon / Security / Shutdown controls.
pub const IDC_W2K_BANNER: u32 = 1401;
pub const IDC_W2K_CAD_PROMPT: u32 = 1402;
pub const IDC_W2K_CAD_TRIGGER: u32 = 1403;
pub const IDC_W2K_USERNAME_LABEL: u32 = 1501;
pub const IDC_W2K_USERNAME: u32 = 1502;
pub const IDC_W2K_PASSWORD_LABEL: u32 = 1503;
pub const IDC_W2K_PASSWORD: u32 = 1504;
pub const IDC_W2K_DOMAIN_LABEL: u32 = 1505;
pub const IDC_W2K_DOMAIN: u32 = 1506;
pub const IDC_W2K_DIALUP: u32 = 1507;
pub const IDC_W2K_OPTIONS: u32 = 1508;
pub const IDC_W2K_SHUTDOWN_BTN: u32 = 1509;
pub const IDC_W2K_STATUS: u32 = 1510;

pub const IDC_W2K_SEC_INFO: u32 = 1601;
pub const IDC_W2K_SEC_LOCK: u32 = 1602;
pub const IDC_W2K_SEC_LOGOFF: u32 = 1603;
pub const IDC_W2K_SEC_SHUTDOWN: u32 = 1604;
pub const IDC_W2K_SEC_CHANGEPW: u32 = 1605;
pub const IDC_W2K_SEC_TASKMGR: u32 = 1606;

pub const IDC_W2K_SD_PROMPT: u32 = 2201;
pub const IDC_W2K_SD_COMBO: u32 = 2202;
pub const IDC_W2K_SD_DESC: u32 = 2203;

// WinXP Welcome & Turn Off controls.
pub const IDC_XP_INSTRUCTION: u32 = 3010;
pub const IDC_XP_USER_TILE_0: u32 = 3011;
pub const IDC_XP_USER_TILE_1: u32 = 3012;
pub const IDC_XP_PASSWORD: u32 = 3013;
pub const IDC_XP_SUBMIT_ARROW: u32 = 3014;
pub const IDC_XP_HINT_BTN: u32 = 3015;
pub const IDC_XP_TURNOFF_BTN: u32 = 3016;
pub const IDC_XP_FOOTER_INFO: u32 = 3017;
pub const IDC_XP_STATUS: u32 = 3018;

pub const IDC_XP_TO_STANDBY: u32 = 3021;
pub const IDC_XP_TO_TURNOFF: u32 = 3022;
pub const IDC_XP_TO_RESTART: u32 = 3023;

// Win7 Aero Logon controls.
pub const IDC_W7_AVATAR: u32 = 4010;
pub const IDC_W7_USERNAME: u32 = 4011;
pub const IDC_W7_PASSWORD: u32 = 4012;
pub const IDC_W7_SUBMIT_ARROW: u32 = 4013;
pub const IDC_W7_SWITCH_USER: u32 = 4014;
pub const IDC_W7_EASE_BTN: u32 = 4015;
pub const IDC_W7_POWER_BTN: u32 = 4016;
pub const IDC_W7_POWER_MENU_BTN: u32 = 4017;
pub const IDC_W7_BRANDING: u32 = 4018;
pub const IDC_W7_STATUS: u32 = 4019;

// Win10 / Win11 Spotlight Lock Curtain & Sign-in controls.
pub const IDC_LOCK_CLOCK: u32 = 5010;
pub const IDC_LOCK_DATE: u32 = 5011;
pub const IDC_LOCK_SPOTLIGHT_BADGE: u32 = 5012;
pub const IDC_LOCK_DISMISS_HINT: u32 = 5013;
pub const IDC_LOCK_NET_STATUS: u32 = 5014;

pub const IDC_MODERN_AVATAR: u32 = 5020;
pub const IDC_MODERN_USERNAME: u32 = 5021;
pub const IDC_MODERN_CRED_INPUT: u32 = 5022;
pub const IDC_MODERN_REVEAL_BTN: u32 = 5023;
pub const IDC_MODERN_SUBMIT_BTN: u32 = 5024;
pub const IDC_MODERN_FORGOT_LINK: u32 = 5025;
pub const IDC_MODERN_SIGNIN_OPTS: u32 = 5026;
pub const IDC_MODERN_USER_0: u32 = 5027;
pub const IDC_MODERN_USER_1: u32 = 5028;
pub const IDC_MODERN_NET_BTN: u32 = 5029;
pub const IDC_MODERN_EASE_BTN: u32 = 5030;
pub const IDC_MODERN_POWER_BTN: u32 = 5031;
pub const IDC_MODERN_KBD_BTN: u32 = 5032;
pub const IDC_MODERN_STATUS: u32 = 5033;

// Ease of Access dialog controls.
pub const IDC_EOA_NARRATOR: u32 = 7010;
pub const IDC_EOA_MAGNIFIER: u32 = 7011;
pub const IDC_EOA_OSK: u32 = 7012;
pub const IDC_EOA_HIGH_CONTRAST: u32 = 7013;
pub const IDC_EOA_STICKY_KEYS: u32 = 7014;
pub const IDC_EOA_FILTER_KEYS: u32 = 7015;
pub const IDC_EOA_APPLY: u32 = 7016;

// Change Password dialog controls.
pub const IDC_CPW_USER_LABEL: u32 = 7020;
pub const IDC_CPW_OLD: u32 = 7021;
pub const IDC_CPW_NEW: u32 = 7022;
pub const IDC_CPW_CONFIRM: u32 = 7023;

// Menu & Accelerator command IDs.
pub const IDM_POWER_SLEEP: u32 = 8001;
pub const IDM_POWER_HIBERNATE: u32 = 8002;
pub const IDM_POWER_SHUTDOWN: u32 = 8003;
pub const IDM_POWER_RESTART: u32 = 8004;
pub const IDM_POWER_LOCK: u32 = 8005;
pub const IDM_POWER_SWITCH_USER: u32 = 8006;
pub const IDM_POWER_LOGOFF: u32 = 8007;

pub const IDM_AUTH_PIN: u32 = 8101;
pub const IDM_AUTH_PASSWORD: u32 = 8102;
pub const IDM_AUTH_HELLO_FACE: u32 = 8103;
pub const IDM_AUTH_SMARTCARD: u32 = 8104;

pub const IDM_EOA_NARRATOR: u32 = 8201;
pub const IDM_EOA_MAGNIFIER: u32 = 8202;
pub const IDM_EOA_OSK: u32 = 8203;
pub const IDM_EOA_HIGH_CONTRAST: u32 = 8204;
pub const IDM_EOA_STICKY_KEYS: u32 = 8205;
pub const IDM_EOA_FILTER_KEYS: u32 = 8206;

pub const IDM_KBD_US: u32 = 8301;
pub const IDM_KBD_UK: u32 = 8302;
pub const IDM_KBD_DE: u32 = 8303;
pub const IDM_KBD_JP: u32 = 8304;

pub const IDM_EDITION_WIN2K: u32 = 8401;
pub const IDM_EDITION_WINXP: u32 = 8402;
pub const IDM_EDITION_WIN7: u32 = 8403;
pub const IDM_EDITION_WIN10: u32 = 8404;
pub const IDM_EDITION_WIN11: u32 = 8405;

pub const IDM_SAS_CAD: u32 = 8501;
pub const IDM_LOCK_WORKSTATION: u32 = 8502;
pub const IDM_SHOW_HINT: u32 = 8503;

// ---------------------------------------------------------------------------
// Authentic PE RecompDialogSpec & RecompControlSpec tables (13 dialogs)
// ---------------------------------------------------------------------------

pub static CONTROLS_WIN2K_CAD: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_W2K_BANNER,
        class_name: "STATIC",
        text: "Microsoft Windows 2000 Professional",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 274,
        cy: 36,
    },
    RecompControlSpec {
        id: IDC_W2K_CAD_PROMPT,
        class_name: "STATIC",
        text: "Press Ctrl-Alt-Delete to begin.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 42,
        y: 50,
        cx: 210,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_W2K_CAD_TRIGGER,
        class_name: "BUTTON",
        text: "Send &Ctrl+Alt+Del",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 82,
        y: 78,
        cx: 110,
        cy: 16,
    },
];

pub static DLG_WIN2K_CAD: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN2K_CAD,
    title: "Welcome to Windows",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_DLG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 274,
    cy: 108,
    controls: CONTROLS_WIN2K_CAD,
};

pub static CONTROLS_WIN2K_LOGON: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_W2K_BANNER,
        class_name: "STATIC",
        text: "Microsoft Windows 2000 Professional",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 274,
        cy: 36,
    },
    RecompControlSpec {
        id: IDC_W2K_USERNAME_LABEL,
        class_name: "STATIC",
        text: "&User name:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 46,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_W2K_USERNAME,
        class_name: "EDIT",
        text: DEFAULT_USER_NAME,
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 44,
        cx: 192,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_W2K_PASSWORD_LABEL,
        class_name: "STATIC",
        text: "&Password:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 66,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_W2K_PASSWORD,
        class_name: "EDIT",
        text: "",
        style: STYLE_PASS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 64,
        cx: 192,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_W2K_DOMAIN_LABEL,
        class_name: "STATIC",
        text: "&Log on to:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 86,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_W2K_DOMAIN,
        class_name: "COMBOBOX",
        text: "VIBEOS-PC (this computer)",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 70,
        y: 84,
        cx: 192,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_W2K_DIALUP,
        class_name: "BUTTON",
        text: "Log on using &dial-up connection",
        style: STYLE_CHK,
        ex_style: 0,
        x: 70,
        y: 104,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_W2K_STATUS,
        class_name: "STATIC",
        text: "",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 120,
        cx: 252,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 34,
        y: 138,
        cx: 52,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BTN,
        ex_style: 0,
        x: 92,
        y: 138,
        cx: 52,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_W2K_SHUTDOWN_BTN,
        class_name: "BUTTON",
        text: "&Shutdown...",
        style: STYLE_BTN,
        ex_style: 0,
        x: 150,
        y: 138,
        cx: 56,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_W2K_OPTIONS,
        class_name: "BUTTON",
        text: "&Options <<",
        style: STYLE_BTN,
        ex_style: 0,
        x: 212,
        y: 138,
        cx: 52,
        cy: 15,
    },
];

pub static DLG_WIN2K_LOGON: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN2K_LOGON,
    title: "Log On to Windows",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_DLG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 274,
    cy: 162,
    controls: CONTROLS_WIN2K_LOGON,
};

pub static CONTROLS_WIN2K_SECURITY: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_W2K_SEC_INFO,
        class_name: "STATIC",
        text: "You are logged on as VIBEOS-PC\\Darcy Reed.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 248,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_W2K_SEC_LOCK,
        class_name: "BUTTON",
        text: "&Lock Computer",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 12,
        y: 44,
        cx: 78,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_W2K_SEC_LOGOFF,
        class_name: "BUTTON",
        text: "Log &Off...",
        style: STYLE_BTN,
        ex_style: 0,
        x: 98,
        y: 44,
        cx: 78,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_W2K_SEC_SHUTDOWN,
        class_name: "BUTTON",
        text: "&Shut Down...",
        style: STYLE_BTN,
        ex_style: 0,
        x: 184,
        y: 44,
        cx: 78,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_W2K_SEC_CHANGEPW,
        class_name: "BUTTON",
        text: "Change &Password...",
        style: STYLE_BTN,
        ex_style: 0,
        x: 12,
        y: 68,
        cx: 78,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_W2K_SEC_TASKMGR,
        class_name: "BUTTON",
        text: "&Task Manager",
        style: STYLE_BTN,
        ex_style: 0,
        x: 98,
        y: 68,
        cx: 78,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BTN,
        ex_style: 0,
        x: 184,
        y: 68,
        cx: 78,
        cy: 16,
    },
];

pub static DLG_WIN2K_SECURITY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN2K_SECURITY,
    title: "Windows Security",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_DLG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 274,
    cy: 96,
    controls: CONTROLS_WIN2K_SECURITY,
};

pub static CONTROLS_WIN2K_SHUTDOWN: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_W2K_SD_PROMPT,
        class_name: "STATIC",
        text: "What do you want the computer to do?",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 42,
        y: 12,
        cx: 210,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_W2K_SD_COMBO,
        class_name: "COMBOBOX",
        text: "Shut down",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 42,
        y: 28,
        cx: 210,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_W2K_SD_DESC,
        class_name: "STATIC",
        text: "Ends your session and shuts down Windows so that you can safely turn off power.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 42,
        y: 48,
        cx: 210,
        cy: 24,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 88,
        y: 82,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BTN,
        ex_style: 0,
        x: 144,
        y: 82,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDHELP,
        class_name: "BUTTON",
        text: "&Help",
        style: STYLE_BTN,
        ex_style: 0,
        x: 200,
        y: 82,
        cx: 50,
        cy: 15,
    },
];

pub static DLG_WIN2K_SHUTDOWN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN2K_SHUTDOWN,
    title: "Shut Down Windows",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_DLG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 264,
    cy: 108,
    controls: CONTROLS_WIN2K_SHUTDOWN,
};

pub static CONTROLS_XP_WELCOME: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_XP_INSTRUCTION,
        class_name: "STATIC",
        text: "To begin, click your user name",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 44,
        y: 126,
        cx: 156,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_XP_USER_TILE_0,
        class_name: "BUTTON",
        text: DEFAULT_USER_NAME,
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 224,
        y: 84,
        cx: 170,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_XP_PASSWORD,
        class_name: "EDIT",
        text: "",
        style: STYLE_PASS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 266,
        y: 122,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_XP_SUBMIT_ARROW,
        class_name: "BUTTON",
        text: "->",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 366,
        y: 122,
        cx: 18,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_XP_HINT_BTN,
        class_name: "BUTTON",
        text: "?",
        style: STYLE_BTN,
        ex_style: 0,
        x: 388,
        y: 122,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_XP_USER_TILE_1,
        class_name: "BUTTON",
        text: "Guest",
        style: STYLE_BTN,
        ex_style: 0,
        x: 224,
        y: 154,
        cx: 170,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_XP_STATUS,
        class_name: "STATIC",
        text: "",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 224,
        y: 192,
        cx: 188,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_XP_TURNOFF_BTN,
        class_name: "BUTTON",
        text: "Turn off computer",
        style: STYLE_BTN,
        ex_style: 0,
        x: 18,
        y: 238,
        cx: 108,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_XP_FOOTER_INFO,
        class_name: "STATIC",
        text: "After you log on, you can add or change accounts in Control Panel.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 220,
        y: 238,
        cx: 200,
        cy: 18,
    },
];

pub static DLG_XP_WELCOME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XP_WELCOME,
    title: "Windows XP Welcome",
    font_name: "Tahoma",
    font_size: 8,
    style: STYLE_DLG_FULL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 436,
    cy: 266,
    controls: CONTROLS_XP_WELCOME,
};

pub static CONTROLS_XP_TURNOFF: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_XP_TO_STANDBY,
        class_name: "BUTTON",
        text: "&Stand By",
        style: STYLE_BTN,
        ex_style: 0,
        x: 22,
        y: 38,
        cx: 56,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_XP_TO_TURNOFF,
        class_name: "BUTTON",
        text: "Turn &Off",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 92,
        y: 38,
        cx: 56,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_XP_TO_RESTART,
        class_name: "BUTTON",
        text: "&Restart",
        style: STYLE_BTN,
        ex_style: 0,
        x: 162,
        y: 38,
        cx: 56,
        cy: 22,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BTN,
        ex_style: 0,
        x: 168,
        y: 78,
        cx: 52,
        cy: 15,
    },
];

pub static DLG_XP_TURNOFF: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XP_TURNOFF,
    title: "Turn off computer",
    font_name: "Tahoma",
    font_size: 8,
    style: STYLE_DLG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 104,
    controls: CONTROLS_XP_TURNOFF,
};

pub static CONTROLS_WIN7_AERO: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_W7_AVATAR,
        class_name: "STATIC",
        text: "Avatar",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 168,
        y: 44,
        cx: 64,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_W7_USERNAME,
        class_name: "STATIC",
        text: DEFAULT_USER_NAME,
        style: STYLE_STATIC,
        ex_style: 0,
        x: 140,
        y: 92,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_W7_PASSWORD,
        class_name: "EDIT",
        text: "",
        style: STYLE_PASS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 132,
        y: 112,
        cx: 112,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_W7_SUBMIT_ARROW,
        class_name: "BUTTON",
        text: "->",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 248,
        y: 112,
        cx: 20,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_W7_STATUS,
        class_name: "STATIC",
        text: "",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 112,
        y: 134,
        cx: 176,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_W7_SWITCH_USER,
        class_name: "BUTTON",
        text: "Switch User",
        style: STYLE_BTN,
        ex_style: 0,
        x: 164,
        y: 156,
        cx: 72,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_W7_EASE_BTN,
        class_name: "BUTTON",
        text: "Ease",
        style: STYLE_BTN,
        ex_style: 0,
        x: 16,
        y: 212,
        cx: 40,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_W7_BRANDING,
        class_name: "STATIC",
        text: "Windows 7 Ultimate",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 148,
        y: 214,
        cx: 110,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_W7_POWER_BTN,
        class_name: "BUTTON",
        text: "Shut down",
        style: STYLE_BTN,
        ex_style: 0,
        x: 316,
        y: 212,
        cx: 50,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_W7_POWER_MENU_BTN,
        class_name: "BUTTON",
        text: "^",
        style: STYLE_BTN,
        ex_style: 0,
        x: 368,
        y: 212,
        cx: 16,
        cy: 18,
    },
];

pub static DLG_WIN7_AERO_LOGON: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN7_AERO_LOGON,
    title: "Windows 7 Logon",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DLG_FULL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 242,
    controls: CONTROLS_WIN7_AERO,
};

pub static CONTROLS_WIN10_LOCK: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_LOCK_SPOTLIGHT_BADGE,
        class_name: "BUTTON",
        text: "Like what you see?",
        style: STYLE_BTN,
        ex_style: 0,
        x: 280,
        y: 16,
        cx: 104,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_LOCK_CLOCK,
        class_name: "STATIC",
        text: "13:53",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 24,
        y: 148,
        cx: 140,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_LOCK_DATE,
        class_name: "STATIC",
        text: "Monday, December 14",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 24,
        y: 186,
        cx: 180,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_LOCK_DISMISS_HINT,
        class_name: "BUTTON",
        text: "Click or press any key to unlock",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 24,
        y: 208,
        cx: 150,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_LOCK_NET_STATUS,
        class_name: "STATIC",
        text: "vibeOS-5G",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 320,
        y: 210,
        cx: 64,
        cy: 14,
    },
];

pub static DLG_WIN10_LOCK_CURTAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN10_LOCK_CURTAIN,
    title: "Windows 10 Lock Screen",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DLG_FULL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 242,
    controls: CONTROLS_WIN10_LOCK,
};

pub static CONTROLS_MODERN_SIGNIN: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_MODERN_AVATAR,
        class_name: "STATIC",
        text: "DR",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 168,
        y: 34,
        cx: 64,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_MODERN_USERNAME,
        class_name: "STATIC",
        text: DEFAULT_USER_NAME,
        style: STYLE_STATIC,
        ex_style: 0,
        x: 136,
        y: 82,
        cx: 128,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MODERN_CRED_INPUT,
        class_name: "EDIT",
        text: "",
        style: STYLE_PASS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 126,
        y: 104,
        cx: 112,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MODERN_REVEAL_BTN,
        class_name: "BUTTON",
        text: "o",
        style: STYLE_BTN,
        ex_style: 0,
        x: 240,
        y: 104,
        cx: 16,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MODERN_SUBMIT_BTN,
        class_name: "BUTTON",
        text: "->",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 258,
        y: 104,
        cx: 18,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MODERN_STATUS,
        class_name: "STATIC",
        text: "",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 104,
        y: 126,
        cx: 192,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_MODERN_FORGOT_LINK,
        class_name: "BUTTON",
        text: "I forgot my PIN",
        style: STYLE_BTN,
        ex_style: 0,
        x: 152,
        y: 144,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_MODERN_SIGNIN_OPTS,
        class_name: "BUTTON",
        text: "Sign-in options",
        style: STYLE_BTN,
        ex_style: 0,
        x: 152,
        y: 162,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_MODERN_USER_0,
        class_name: "BUTTON",
        text: DEFAULT_USER_NAME,
        style: STYLE_BTN,
        ex_style: 0,
        x: 14,
        y: 194,
        cx: 92,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MODERN_USER_1,
        class_name: "BUTTON",
        text: "Other user",
        style: STYLE_BTN,
        ex_style: 0,
        x: 14,
        y: 214,
        cx: 92,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MODERN_KBD_BTN,
        class_name: "BUTTON",
        text: "ENG",
        style: STYLE_BTN,
        ex_style: 0,
        x: 252,
        y: 212,
        cx: 28,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_MODERN_NET_BTN,
        class_name: "BUTTON",
        text: "Net",
        style: STYLE_BTN,
        ex_style: 0,
        x: 284,
        y: 212,
        cx: 28,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_MODERN_EASE_BTN,
        class_name: "BUTTON",
        text: "Acc",
        style: STYLE_BTN,
        ex_style: 0,
        x: 316,
        y: 212,
        cx: 28,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_MODERN_POWER_BTN,
        class_name: "BUTTON",
        text: "Pwr",
        style: STYLE_BTN,
        ex_style: 0,
        x: 348,
        y: 212,
        cx: 36,
        cy: 18,
    },
];

pub static DLG_WIN10_SIGNIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN10_SIGNIN,
    title: "Windows 10 Sign-in",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DLG_FULL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 242,
    controls: CONTROLS_MODERN_SIGNIN,
};

pub static CONTROLS_WIN11_LOCK: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_LOCK_CLOCK,
        class_name: "STATIC",
        text: "13:53",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 130,
        y: 34,
        cx: 140,
        cy: 36,
    },
    RecompControlSpec {
        id: IDC_LOCK_DATE,
        class_name: "STATIC",
        text: "Monday, December 14",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 110,
        y: 74,
        cx: 180,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_LOCK_SPOTLIGHT_BADGE,
        class_name: "BUTTON",
        text: "Windows Spotlight",
        style: STYLE_BTN,
        ex_style: 0,
        x: 284,
        y: 16,
        cx: 100,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_LOCK_DISMISS_HINT,
        class_name: "BUTTON",
        text: "Click or press Space to sign in",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 126,
        y: 196,
        cx: 148,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_LOCK_NET_STATUS,
        class_name: "STATIC",
        text: "vibeOS-5G",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 320,
        y: 212,
        cx: 64,
        cy: 14,
    },
];

pub static DLG_WIN11_LOCK_CURTAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN11_LOCK_CURTAIN,
    title: "Windows 11 Lock Screen",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DLG_FULL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 242,
    controls: CONTROLS_WIN11_LOCK,
};

pub static DLG_WIN11_SIGNIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN11_SIGNIN,
    title: "Windows 11 Sign-in",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DLG_FULL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 400,
    cy: 242,
    controls: CONTROLS_MODERN_SIGNIN,
};

pub static CONTROLS_EASE_OF_ACCESS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 7009,
        class_name: "BUTTON",
        text: "Accessibility tools",
        style: STYLE_GRP,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 184,
        cy: 102,
    },
    RecompControlSpec {
        id: IDC_EOA_NARRATOR,
        class_name: "BUTTON",
        text: "&Narrator",
        style: STYLE_CHK,
        ex_style: 0,
        x: 18,
        y: 22,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EOA_MAGNIFIER,
        class_name: "BUTTON",
        text: "&Magnifier",
        style: STYLE_CHK,
        ex_style: 0,
        x: 18,
        y: 36,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EOA_OSK,
        class_name: "BUTTON",
        text: "&On-Screen Keyboard",
        style: STYLE_CHK,
        ex_style: 0,
        x: 18,
        y: 50,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EOA_HIGH_CONTRAST,
        class_name: "BUTTON",
        text: "&High Contrast",
        style: STYLE_CHK,
        ex_style: 0,
        x: 18,
        y: 64,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EOA_STICKY_KEYS,
        class_name: "BUTTON",
        text: "&Sticky Keys",
        style: STYLE_CHK,
        ex_style: 0,
        x: 18,
        y: 78,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EOA_FILTER_KEYS,
        class_name: "BUTTON",
        text: "&Filter Keys",
        style: STYLE_CHK,
        ex_style: 0,
        x: 18,
        y: 92,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 28,
        y: 118,
        cx: 48,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BTN,
        ex_style: 0,
        x: 82,
        y: 118,
        cx: 48,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_EOA_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: STYLE_BTN,
        ex_style: 0,
        x: 136,
        y: 118,
        cx: 48,
        cy: 15,
    },
];

pub static DLG_EASE_OF_ACCESS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EASE_OF_ACCESS,
    title: "Ease of Access",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DLG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 200,
    cy: 142,
    controls: CONTROLS_EASE_OF_ACCESS,
};

pub static CONTROLS_CHANGE_PASSWORD: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CPW_USER_LABEL,
        class_name: "STATIC",
        text: "Account: Darcy Reed (VIBEOS-PC)",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 200,
        cy: 12,
    },
    RecompControlSpec {
        id: 7024,
        class_name: "STATIC",
        text: "&Old password:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 28,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CPW_OLD,
        class_name: "EDIT",
        text: "",
        style: STYLE_PASS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 82,
        y: 26,
        cx: 128,
        cy: 14,
    },
    RecompControlSpec {
        id: 7025,
        class_name: "STATIC",
        text: "&New password:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 48,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CPW_NEW,
        class_name: "EDIT",
        text: "",
        style: STYLE_PASS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 82,
        y: 46,
        cx: 128,
        cy: 14,
    },
    RecompControlSpec {
        id: 7026,
        class_name: "STATIC",
        text: "&Confirm:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 68,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CPW_CONFIRM,
        class_name: "EDIT",
        text: "",
        style: STYLE_PASS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 82,
        y: 66,
        cx: 128,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBTN,
        ex_style: 0,
        x: 100,
        y: 90,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BTN,
        ex_style: 0,
        x: 156,
        y: 90,
        cx: 50,
        cy: 15,
    },
];

pub static DLG_CHANGE_PASSWORD: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CHANGE_PASSWORD,
    title: "Change a Password",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_DLG_MODAL,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 220,
    cy: 114,
    controls: CONTROLS_CHANGE_PASSWORD,
};

pub static ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_WIN2K_CAD,
    &DLG_WIN2K_LOGON,
    &DLG_WIN2K_SECURITY,
    &DLG_WIN2K_SHUTDOWN,
    &DLG_XP_WELCOME,
    &DLG_XP_TURNOFF,
    &DLG_WIN7_AERO_LOGON,
    &DLG_WIN10_LOCK_CURTAIN,
    &DLG_WIN10_SIGNIN,
    &DLG_WIN11_LOCK_CURTAIN,
    &DLG_WIN11_SIGNIN,
    &DLG_EASE_OF_ACCESS,
    &DLG_CHANGE_PASSWORD,
];

// ---------------------------------------------------------------------------
// Authentic PE RecompMenuItem trees (5 menus)
// ---------------------------------------------------------------------------

pub static MENU_POWER_FLYOUT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_POWER_SWITCH_USER, flags: MF_STRING, text: "Switch &user", children: &[] },
    RecompMenuItem { id: IDM_POWER_LOGOFF, flags: MF_STRING, text: "&Log off", children: &[] },
    RecompMenuItem { id: IDM_POWER_LOCK, flags: MF_STRING, text: "Loc&k", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_POWER_SLEEP, flags: MF_STRING, text: "&Sleep", children: &[] },
    RecompMenuItem { id: IDM_POWER_HIBERNATE, flags: MF_STRING, text: "&Hibernate", children: &[] },
    RecompMenuItem { id: IDM_POWER_SHUTDOWN, flags: MF_STRING, text: "Sh&ut down", children: &[] },
    RecompMenuItem { id: IDM_POWER_RESTART, flags: MF_STRING, text: "&Restart", children: &[] },
];

pub static MENU_SIGNIN_OPTIONS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_AUTH_PIN, flags: MF_STRING, text: "Windows Hello &PIN", children: &[] },
    RecompMenuItem { id: IDM_AUTH_PASSWORD, flags: MF_STRING, text: "&Password", children: &[] },
    RecompMenuItem { id: IDM_AUTH_HELLO_FACE, flags: MF_STRING, text: "Windows Hello &Face", children: &[] },
    RecompMenuItem { id: IDM_AUTH_SMARTCARD, flags: MF_STRING, text: "&Smart Card", children: &[] },
];

pub static MENU_EASE_OF_ACCESS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EOA_NARRATOR, flags: MF_STRING, text: "&Narrator", children: &[] },
    RecompMenuItem { id: IDM_EOA_MAGNIFIER, flags: MF_STRING, text: "&Magnifier", children: &[] },
    RecompMenuItem { id: IDM_EOA_OSK, flags: MF_STRING, text: "&On-Screen Keyboard", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EOA_HIGH_CONTRAST, flags: MF_STRING, text: "&High Contrast", children: &[] },
    RecompMenuItem { id: IDM_EOA_STICKY_KEYS, flags: MF_STRING, text: "&Sticky Keys", children: &[] },
    RecompMenuItem { id: IDM_EOA_FILTER_KEYS, flags: MF_STRING, text: "&Filter Keys", children: &[] },
];

pub static MENU_KEYBOARD_LAYOUT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_KBD_US, flags: MF_STRING, text: "ENG US - United States", children: &[] },
    RecompMenuItem { id: IDM_KBD_UK, flags: MF_STRING, text: "ENG UK - United Kingdom", children: &[] },
    RecompMenuItem { id: IDM_KBD_DE, flags: MF_STRING, text: "DEU - German", children: &[] },
    RecompMenuItem { id: IDM_KBD_JP, flags: MF_STRING, text: "JPN - Japanese IME", children: &[] },
];

pub static MENU_EDITION_SWITCHER: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EDITION_WIN2K, flags: MF_STRING, text: "Windows &2000 Professional", children: &[] },
    RecompMenuItem { id: IDM_EDITION_WINXP, flags: MF_STRING, text: "Windows &XP Professional", children: &[] },
    RecompMenuItem { id: IDM_EDITION_WIN7, flags: MF_STRING, text: "Windows &7 Ultimate", children: &[] },
    RecompMenuItem { id: IDM_EDITION_WIN10, flags: MF_STRING, text: "Windows 1&0 Pro", children: &[] },
    RecompMenuItem { id: IDM_EDITION_WIN11, flags: MF_STRING, text: "Windows 1&1 Pro", children: &[] },
];

pub static ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("PowerFlyout", MENU_POWER_FLYOUT),
    ("SignInOptions", MENU_SIGNIN_OPTIONS),
    ("EaseOfAccess", MENU_EASE_OF_ACCESS),
    ("KeyboardLayout", MENU_KEYBOARD_LAYOUT),
    ("EditionSwitcher", MENU_EDITION_SWITCHER),
];

pub static ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL | FALT, key: VK_DELETE, cmd: IDM_SAS_CAD as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'L' as u16, cmd: IDM_LOCK_WORKSTATION as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'P' as u16, cmd: IDC_MODERN_POWER_BTN as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'U' as u16, cmd: IDC_MODERN_EASE_BTN as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'O' as u16, cmd: IDC_MODERN_SIGNIN_OPTS as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F1, cmd: IDM_SHOW_HINT as u16 },
];

// ---------------------------------------------------------------------------
// State Machine Types
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LogonEdition {
    Win2k,
    WinXp,
    Win7,
    Win10,
    Win11,
}

impl LogonEdition {
    pub const ALL: [LogonEdition; 5] = [
        Self::Win2k,
        Self::WinXp,
        Self::Win7,
        Self::Win10,
        Self::Win11,
    ];

    pub const fn theme_era(self) -> ThemeEra {
        match self {
            Self::Win2k => ThemeEra::Classic9x2k,
            Self::WinXp => ThemeEra::WinXpLuna,
            Self::Win7 => ThemeEra::Win7Aero,
            Self::Win10 => ThemeEra::Win10Fluent,
            Self::Win11 => ThemeEra::Win11WinUi3,
        }
    }

    pub const fn base_units(self) -> DialogBaseUnits {
        match self {
            Self::Win2k => DialogBaseUnits::MS_SHELL_DLG_8,
            Self::WinXp => DialogBaseUnits::TAHOMA_8,
            Self::Win7 | Self::Win10 | Self::Win11 => DialogBaseUnits::SEGOE_UI_9,
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win2k => "Windows 2000 Professional",
            Self::WinXp => "Windows XP Professional",
            Self::Win7 => "Windows 7 Ultimate",
            Self::Win10 => "Windows 10 Pro",
            Self::Win11 => "Windows 11 Pro",
        }
    }

    pub const fn default_screen(self) -> LogonScreen {
        match self {
            Self::Win2k => LogonScreen::CtrlAltDel,
            Self::WinXp => LogonScreen::UserSelect,
            Self::Win7 => LogonScreen::CredentialPrompt,
            Self::Win10 | Self::Win11 => LogonScreen::LockCurtain,
        }
    }

    pub const fn default_auth_method(self) -> AuthMethod {
        match self {
            Self::Win2k | Self::WinXp | Self::Win7 => AuthMethod::Password,
            Self::Win10 | Self::Win11 => AuthMethod::Pin,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PowerActionKind {
    Sleep,
    Hibernate,
    ShutDown,
    Restart,
    Lock,
    SwitchUser,
    LogOff,
}

impl PowerActionKind {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Sleep => "Stand by / Sleep",
            Self::Hibernate => "Hibernate",
            Self::ShutDown => "Shut down",
            Self::Restart => "Restart",
            Self::Lock => "Lock",
            Self::SwitchUser => "Switch user",
            Self::LogOff => "Log off",
        }
    }

    pub const fn description(self) -> &'static str {
        match self {
            Self::LogOff => "Ends your session, leaving the computer running on full power.",
            Self::ShutDown => "Ends your session and shuts down Windows so that you can safely turn off power.",
            Self::Restart => "Ends your session, shuts down Windows, and starts Windows again.",
            Self::Sleep => "Keeps your session in memory and puts the computer in a low-power state.",
            Self::Hibernate => "Saves your session to disk so that you can safely turn off power.",
            Self::Lock => "Locks the workstation while keeping your programs running.",
            Self::SwitchUser => "Switches to another user account without closing your programs.",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LogonScreen {
    CtrlAltDel,
    LockCurtain,
    UserSelect,
    CredentialPrompt,
    WindowsSecurity,
    SigningIn,
    SignedIn,
    PowerAction(PowerActionKind),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AuthMethod {
    Password,
    Pin,
    WindowsHelloFace,
    SmartCard,
}

impl AuthMethod {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Password => "Password",
            Self::Pin => "PIN",
            Self::WindowsHelloFace => "Windows Hello Face",
            Self::SmartCard => "Smart Card",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ActiveFlyout {
    None,
    PowerMenu,
    EaseOfAccess,
    Network,
    SignInOptions,
    KeyboardLayout,
    TurnOffModal,
    Win2kShutdownModal,
    ChangePassword,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UserAccount {
    pub username: String,
    pub domain: String,
    pub role: String,
    pub password_hash: u64,
    pub pin_hash: u64,
    pub password_hint: String,
    pub avatar_accent: [u8; 4],
    pub signed_in: bool,
    pub locked_out: bool,
    pub failed_attempts: u32,
}

impl UserAccount {
    pub fn darcy_reed() -> Self {
        Self {
            username: DEFAULT_USER_NAME.to_string(),
            domain: DEFAULT_DOMAIN_NAME.to_string(),
            role: DEFAULT_USER_ROLE.to_string(),
            password_hash: fnv1a_hash("vibeos"),
            pin_hash: fnv1a_hash("2026"),
            password_hint: DEFAULT_PASSWORD_HINT.to_string(),
            avatar_accent: [0x6A, 0x3F, 0xB5, 0xFF],
            signed_in: false,
            locked_out: false,
            failed_attempts: 0,
        }
    }

    pub fn guest() -> Self {
        Self {
            username: "Guest".to_string(),
            domain: DEFAULT_DOMAIN_NAME.to_string(),
            role: "Guest account".to_string(),
            password_hash: fnv1a_hash(""),
            pin_hash: fnv1a_hash(""),
            password_hint: "No password required".to_string(),
            avatar_accent: [0x3B, 0x8E, 0xA5, 0xFF],
            signed_in: false,
            locked_out: false,
            failed_attempts: 0,
        }
    }

    pub fn verify_password(&self, candidate: &str) -> bool {
        fnv1a_hash(candidate) == self.password_hash
    }

    pub fn verify_pin(&self, candidate: &str) -> bool {
        fnv1a_hash(candidate) == self.pin_hash
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AccessibilityState {
    pub narrator: bool,
    pub magnifier: bool,
    pub on_screen_keyboard: bool,
    pub high_contrast: bool,
    pub sticky_keys: bool,
    pub filter_keys: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkState {
    pub connected: bool,
    pub ssid: String,
    pub signal_pct: u8,
    pub airplane_mode: bool,
}

impl Default for NetworkState {
    fn default() -> Self {
        Self {
            connected: true,
            ssid: "vibeOS-5G".to_string(),
            signal_pct: 92,
            airplane_mode: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClockDisplay {
    pub hour: u8,
    pub minute: u8,
    pub date_label: String,
}

impl Default for ClockDisplay {
    fn default() -> Self {
        Self {
            hour: 13,
            minute: 53,
            date_label: "Monday, December 14".to_string(),
        }
    }
}

impl ClockDisplay {
    pub fn time_text(&self) -> String {
        format!("{:02}:{:02}", self.hour % 24, self.minute % 60)
    }
}

const WIN2K_SHUTDOWN_OPTIONS: [PowerActionKind; 5] = [
    PowerActionKind::LogOff,
    PowerActionKind::ShutDown,
    PowerActionKind::Restart,
    PowerActionKind::Sleep,
    PowerActionKind::Hibernate,
];

const WIN2K_DOMAINS: [&str; 3] = [
    "VIBEOS-PC (this computer)",
    "WORKGROUP",
    "CORP.VIBEOS.LOCAL",
];

// ---------------------------------------------------------------------------
// Main LogonUI State Machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct LogonUiRecomp {
    pub edition: LogonEdition,
    pub screen: LogonScreen,
    pub active_flyout: ActiveFlyout,
    pub auth_method: AuthMethod,
    pub accounts: Vec<UserAccount>,
    pub selected_account: usize,
    pub username_input: String,
    pub credential_input: String,
    pub domain_index: usize,
    pub reveal_credential: bool,
    pub caps_lock_on: bool,
    pub win2k_options_expanded: bool,
    pub win2k_dialup_checked: bool,
    pub win2k_shutdown_index: usize,
    pub status_message: String,
    pub last_error: Option<String>,
    pub show_password_hint: bool,
    pub spotlight_liked: Option<bool>,
    pub spotlight_caption: String,
    pub keyboard_layout: String,
    pub accessibility: AccessibilityState,
    pub network: NetworkState,
    pub clock: ClockDisplay,
    pub viewport: PxRect,
    pub focused_control: Option<u32>,
    pub hovered_control: Option<u32>,
    pub pressed_control: Option<u32>,
    pub tree: RecompDialogTree,
    pub auth_log: Vec<String>,
}

impl LogonUiRecomp {
    pub fn new(edition: LogonEdition) -> Self {
        Self::with_viewport(edition, 800, 500)
    }

    pub fn with_viewport(edition: LogonEdition, width: i32, height: i32) -> Self {
        let accounts = vec![UserAccount::darcy_reed(), UserAccount::guest()];
        let screen = edition.default_screen();
        let auth_method = edition.default_auth_method();
        let spec = Self::dialog_spec_for(edition, screen, ActiveFlyout::None);
        let tree = RecompDialogTree::from_spec(spec, 0x0001_0000, edition.base_units());
        let mut instance = Self {
            edition,
            screen,
            active_flyout: ActiveFlyout::None,
            auth_method,
            accounts,
            selected_account: 0,
            username_input: DEFAULT_USER_NAME.to_string(),
            credential_input: String::new(),
            domain_index: 0,
            reveal_credential: false,
            caps_lock_on: false,
            win2k_options_expanded: true,
            win2k_dialup_checked: false,
            win2k_shutdown_index: 1, // Shut down
            status_message: String::new(),
            last_error: None,
            show_password_hint: false,
            spotlight_liked: None,
            spotlight_caption: "Lake Louise dawn mist, Banff National Park".to_string(),
            keyboard_layout: "ENG".to_string(),
            accessibility: AccessibilityState::default(),
            network: NetworkState::default(),
            clock: ClockDisplay::default(),
            viewport: PxRect { x: 0, y: 0, w: width.max(320), h: height.max(240) },
            focused_control: None,
            hovered_control: None,
            pressed_control: None,
            tree,
            auth_log: Vec::new(),
        };
        instance.rebuild_tree();
        instance
    }

    pub fn set_edition(&mut self, edition: LogonEdition) {
        self.edition = edition;
        self.screen = edition.default_screen();
        self.active_flyout = ActiveFlyout::None;
        self.auth_method = edition.default_auth_method();
        self.credential_input.clear();
        self.last_error = None;
        self.status_message.clear();
        self.show_password_hint = false;
        self.rebuild_tree();
    }

    pub fn set_viewport(&mut self, width: i32, height: i32) {
        self.viewport = PxRect {
            x: 0,
            y: 0,
            w: width.max(320),
            h: height.max(240),
        };
    }

    pub fn current_account(&self) -> &UserAccount {
        &self.accounts[self.selected_account.min(self.accounts.len().saturating_sub(1))]
    }

    pub fn current_account_mut(&mut self) -> &mut UserAccount {
        let idx = self.selected_account.min(self.accounts.len().saturating_sub(1));
        &mut self.accounts[idx]
    }

    pub fn dialog_spec_for(
        edition: LogonEdition,
        screen: LogonScreen,
        flyout: ActiveFlyout,
    ) -> &'static RecompDialogSpec {
        match flyout {
            ActiveFlyout::EaseOfAccess => return &DLG_EASE_OF_ACCESS,
            ActiveFlyout::TurnOffModal => return &DLG_XP_TURNOFF,
            ActiveFlyout::Win2kShutdownModal => return &DLG_WIN2K_SHUTDOWN,
            ActiveFlyout::ChangePassword => return &DLG_CHANGE_PASSWORD,
            _ => {}
        }

        match (edition, screen) {
            (LogonEdition::Win2k, LogonScreen::CtrlAltDel) => &DLG_WIN2K_CAD,
            (LogonEdition::Win2k, LogonScreen::WindowsSecurity) => &DLG_WIN2K_SECURITY,
            (LogonEdition::Win2k, _) => &DLG_WIN2K_LOGON,
            (LogonEdition::WinXp, _) => &DLG_XP_WELCOME,
            (LogonEdition::Win7, _) => &DLG_WIN7_AERO_LOGON,
            (LogonEdition::Win10, LogonScreen::LockCurtain) => &DLG_WIN10_LOCK_CURTAIN,
            (LogonEdition::Win10, _) => &DLG_WIN10_SIGNIN,
            (LogonEdition::Win11, LogonScreen::LockCurtain) => &DLG_WIN11_LOCK_CURTAIN,
            (LogonEdition::Win11, _) => &DLG_WIN11_SIGNIN,
        }
    }

    pub fn active_dialog_spec(&self) -> &'static RecompDialogSpec {
        Self::dialog_spec_for(self.edition, self.screen, self.active_flyout)
    }

    /// Rebuilds `self.tree` from the active `RecompDialogSpec` in exact `DLGTEMPLATE` order
    /// and synchronizes live control texts, visibility, and checkbox states.
    pub fn rebuild_tree(&mut self) {
        let spec = self.active_dialog_spec();
        let mut tree = RecompDialogTree::from_spec(spec, 0x0001_0000, self.edition.base_units());
        let masked = self.displayed_credential();
        let active_user = self.current_account().username.clone();
        let time_str = self.clock.time_text();
        let date_str = self.clock.date_label.clone();
        let status = self
            .last_error
            .clone()
            .unwrap_or_else(|| self.status_message.clone());

        for child in &mut tree.children {
            match child.control_id {
                IDC_W2K_USERNAME => child.text = self.username_input.clone(),
                IDC_W2K_PASSWORD | IDC_XP_PASSWORD | IDC_W7_PASSWORD | IDC_MODERN_CRED_INPUT => {
                    child.text = if self.credential_input.is_empty() {
                        match self.auth_method {
                            AuthMethod::Pin => "PIN".to_string(),
                            AuthMethod::Password => "Password".to_string(),
                            AuthMethod::WindowsHelloFace => "Looking for you...".to_string(),
                            AuthMethod::SmartCard => "Insert Smart Card".to_string(),
                        }
                    } else {
                        masked.clone()
                    };
                }
                IDC_W2K_DOMAIN => {
                    child.text = WIN2K_DOMAINS[self.domain_index % WIN2K_DOMAINS.len()].to_string();
                    child.visible = self.win2k_options_expanded;
                }
                IDC_W2K_DOMAIN_LABEL => {
                    child.visible = self.win2k_options_expanded;
                }
                IDC_W2K_DIALUP => {
                    child.visible = self.win2k_options_expanded;
                    child.checked = self.win2k_dialup_checked;
                }
                IDC_W2K_OPTIONS => {
                    child.text = if self.win2k_options_expanded {
                        "&Options <<".to_string()
                    } else {
                        "&Options >>".to_string()
                    };
                }
                IDC_W2K_SD_COMBO => {
                    let opt = WIN2K_SHUTDOWN_OPTIONS[self.win2k_shutdown_index % WIN2K_SHUTDOWN_OPTIONS.len()];
                    child.text = opt.label().to_string();
                }
                IDC_W2K_SD_DESC => {
                    let opt = WIN2K_SHUTDOWN_OPTIONS[self.win2k_shutdown_index % WIN2K_SHUTDOWN_OPTIONS.len()];
                    child.text = opt.description().to_string();
                }
                IDC_W2K_SEC_INFO => {
                    child.text = format!(
                        "You are logged on as {}\\{}.",
                        self.current_account().domain,
                        active_user
                    );
                }
                IDC_XP_USER_TILE_0 | IDC_MODERN_USER_0 => {
                    if let Some(acc) = self.accounts.first() {
                        child.text = acc.username.clone();
                        child.checked = self.selected_account == 0;
                    }
                }
                IDC_XP_USER_TILE_1 | IDC_MODERN_USER_1 => {
                    if let Some(acc) = self.accounts.get(1) {
                        child.text = acc.username.clone();
                        child.checked = self.selected_account == 1;
                    }
                }
                IDC_W7_USERNAME | IDC_MODERN_USERNAME => {
                    child.text = active_user.clone();
                }
                IDC_LOCK_CLOCK => child.text = time_str.clone(),
                IDC_LOCK_DATE => child.text = date_str.clone(),
                IDC_LOCK_NET_STATUS => {
                    child.text = if self.network.airplane_mode {
                        "Airplane".to_string()
                    } else if self.network.connected {
                        self.network.ssid.clone()
                    } else {
                        "Offline".to_string()
                    };
                }
                IDC_MODERN_FORGOT_LINK => {
                    child.text = match self.auth_method {
                        AuthMethod::Pin => "I forgot my PIN".to_string(),
                        _ => "Reset password".to_string(),
                    };
                }
                IDC_MODERN_KBD_BTN => child.text = self.keyboard_layout.clone(),
                IDC_W2K_STATUS | IDC_XP_STATUS | IDC_W7_STATUS | IDC_MODERN_STATUS => {
                    child.text = status.clone();
                }
                IDC_EOA_NARRATOR => child.checked = self.accessibility.narrator,
                IDC_EOA_MAGNIFIER => child.checked = self.accessibility.magnifier,
                IDC_EOA_OSK => child.checked = self.accessibility.on_screen_keyboard,
                IDC_EOA_HIGH_CONTRAST => child.checked = self.accessibility.high_contrast,
                IDC_EOA_STICKY_KEYS => child.checked = self.accessibility.sticky_keys,
                IDC_EOA_FILTER_KEYS => child.checked = self.accessibility.filter_keys,
                _ => {}
            }
        }
        self.tree = tree;
    }

    pub fn displayed_credential(&self) -> String {
        if self.reveal_credential {
            self.credential_input.clone()
        } else {
            "*".repeat(self.credential_input.chars().count())
        }
    }

    /// Computes the pixel origin of `self.tree` inside `self.viewport`.
    /// Modal dialogs (Win2K, Turn Off, Ease of Access) are centered; full-screen
    /// logon screens are centered horizontally and vertically within the viewport.
    pub fn dialog_origin(&self) -> (i32, i32) {
        let ox = ((self.viewport.w - self.tree.client_size.w) / 2).max(0);
        let oy = ((self.viewport.h - self.tree.client_size.h) / 2).max(0);
        (ox, oy)
    }

    pub fn control_viewport_rect(&self, control_id: u32) -> Option<PxRect> {
        let (ox, oy) = self.dialog_origin();
        self.tree
            .children
            .iter()
            .find(|c| c.control_id == control_id && c.visible)
            .map(|c| PxRect {
                x: ox + c.rect.x,
                y: oy + c.rect.y,
                w: c.rect.w,
                h: c.rect.h,
            })
    }

    pub fn trigger_ctrl_alt_del(&mut self) {
        self.active_flyout = ActiveFlyout::None;
        self.last_error = None;
        match self.screen {
            LogonScreen::CtrlAltDel | LogonScreen::LockCurtain => {
                self.screen = LogonScreen::CredentialPrompt;
                self.focused_control = Some(self.credential_control_id());
                self.auth_log.push("SAS Ctrl+Alt+Del -> CredentialPrompt".to_string());
            }
            LogonScreen::SignedIn => {
                self.screen = LogonScreen::WindowsSecurity;
                self.auth_log.push("SAS Ctrl+Alt+Del -> WindowsSecurity".to_string());
            }
            _ => {}
        }
        self.rebuild_tree();
    }

    pub fn dismiss_lock_curtain(&mut self) {
        if self.screen == LogonScreen::LockCurtain {
            self.screen = LogonScreen::CredentialPrompt;
            self.focused_control = Some(self.credential_control_id());
            self.auth_log.push("Lock curtain dismissed -> CredentialPrompt".to_string());
            self.rebuild_tree();
        }
    }

    pub fn lock_workstation(&mut self) {
        self.active_flyout = ActiveFlyout::None;
        self.credential_input.clear();
        self.last_error = None;
        self.status_message = "Workstation locked.".to_string();
        self.screen = self.edition.default_screen();
        self.auth_log.push(format!("Workstation locked ({})", self.edition.display_name()));
        self.rebuild_tree();
    }

    pub fn select_account(&mut self, index: usize) -> bool {
        if index >= self.accounts.len() {
            return false;
        }
        self.selected_account = index;
        self.username_input = self.accounts[index].username.clone();
        self.credential_input.clear();
        self.last_error = None;
        self.show_password_hint = false;
        if self.screen == LogonScreen::UserSelect {
            self.screen = LogonScreen::CredentialPrompt;
        }
        self.focused_control = Some(self.credential_control_id());
        self.rebuild_tree();
        true
    }

    pub fn set_auth_method(&mut self, method: AuthMethod) {
        self.auth_method = method;
        self.credential_input.clear();
        self.last_error = None;
        self.status_message = format!("Sign-in option: {}", method.label());
        self.active_flyout = ActiveFlyout::None;
        self.rebuild_tree();
    }

    pub fn type_char(&mut self, ch: char) {
        if self.screen == LogonScreen::LockCurtain {
            self.dismiss_lock_curtain();
            return;
        }
        if ch.is_control() {
            return;
        }
        if self.auth_method == AuthMethod::Pin && !ch.is_ascii_digit() {
            self.last_error = Some("PIN accepts digits 0-9 only.".to_string());
            self.rebuild_tree();
            return;
        }
        if self.credential_input.len() < 64 {
            self.credential_input.push(ch);
            self.last_error = None;
            self.rebuild_tree();
        }
    }

    pub fn backspace(&mut self) {
        self.credential_input.pop();
        self.last_error = None;
        self.rebuild_tree();
    }

    pub fn clear_credential(&mut self) {
        self.credential_input.clear();
        self.last_error = None;
        self.rebuild_tree();
    }

    pub fn toggle_reveal_credential(&mut self) {
        self.reveal_credential = !self.reveal_credential;
        self.rebuild_tree();
    }

    pub fn submit_credentials(&mut self) -> bool {
        if self.screen == LogonScreen::LockCurtain {
            self.dismiss_lock_curtain();
            return false;
        }
        if self.screen == LogonScreen::CtrlAltDel {
            self.trigger_ctrl_alt_del();
            return false;
        }

        // On Win2K, match username_input against known accounts.
        if self.edition == LogonEdition::Win2k {
            if let Some(idx) = self
                .accounts
                .iter()
                .position(|a| a.username.eq_ignore_ascii_case(self.username_input.trim()))
            {
                self.selected_account = idx;
            } else {
                self.last_error = Some("The system could not log you on. Check user name.".to_string());
                self.rebuild_tree();
                return false;
            }
        }

        let candidate = self.credential_input.clone();
        let method = self.auth_method;
        let acc = self.current_account_mut();

        if acc.locked_out {
            self.last_error = Some("Account locked after too many failed attempts.".to_string());
            self.rebuild_tree();
            return false;
        }

        let valid = match method {
            AuthMethod::Password => acc.verify_password(&candidate),
            AuthMethod::Pin => acc.verify_pin(&candidate),
            AuthMethod::WindowsHelloFace => true,
            AuthMethod::SmartCard => !candidate.is_empty(),
        };

        if valid {
            acc.failed_attempts = 0;
            acc.signed_in = true;
            let user_name = acc.username.clone();
            self.credential_input.clear();
            self.last_error = None;
            self.active_flyout = ActiveFlyout::None;
            self.screen = LogonScreen::SigningIn;
            self.status_message = format!("Welcome, {}...", user_name);
            self.auth_log.push(format!(
                "Authenticated {} via {} ({})",
                user_name,
                method.label(),
                self.edition.display_name()
            ));
            self.rebuild_tree();
            true
        } else {
            acc.failed_attempts += 1;
            let attempts = acc.failed_attempts;
            if attempts >= MAX_FAILED_ATTEMPTS {
                acc.locked_out = true;
                self.last_error = Some("Account locked. Try again later.".to_string());
            } else {
                self.last_error = Some(match method {
                    AuthMethod::Pin => "The PIN is incorrect. Try again.".to_string(),
                    _ => "The user name or password is incorrect.".to_string(),
                });
            }
            self.credential_input.clear();
            self.auth_log.push(format!("Failed sign-in attempt {}", attempts));
            self.rebuild_tree();
            false
        }
    }

    pub fn complete_sign_in(&mut self) -> bool {
        if self.screen == LogonScreen::SigningIn {
            self.screen = LogonScreen::SignedIn;
            self.status_message = format!("Signed in as {}", self.current_account().username);
            self.rebuild_tree();
            return true;
        }
        false
    }

    pub fn change_password(
        &mut self,
        old_pw: &str,
        new_pw: &str,
        confirm_pw: &str,
    ) -> Result<(), &'static str> {
        if new_pw.is_empty() {
            return Err("New password cannot be empty.");
        }
        if new_pw != confirm_pw {
            return Err("New password and confirmation do not match.");
        }
        let acc = self.current_account_mut();
        if !acc.verify_password(old_pw) {
            return Err("Current password is incorrect.");
        }
        acc.password_hash = fnv1a_hash(new_pw);
        self.active_flyout = ActiveFlyout::None;
        self.status_message = "Your password has been changed.".to_string();
        self.last_error = None;
        self.auth_log.push("Password updated".to_string());
        self.rebuild_tree();
        Ok(())
    }

    pub fn execute_power_action(&mut self, action: PowerActionKind) {
        self.active_flyout = ActiveFlyout::None;
        self.last_error = None;
        match action {
            PowerActionKind::Lock => self.lock_workstation(),
            PowerActionKind::SwitchUser => {
                self.credential_input.clear();
                self.screen = match self.edition {
                    LogonEdition::WinXp => LogonScreen::UserSelect,
                    _ => LogonScreen::CredentialPrompt,
                };
                self.status_message = "Select a user account.".to_string();
                self.rebuild_tree();
            }
            PowerActionKind::LogOff => {
                self.current_account_mut().signed_in = false;
                self.lock_workstation();
            }
            other => {
                self.screen = LogonScreen::PowerAction(other);
                self.status_message = format!("{}...", other.label());
                self.auth_log.push(format!("Power action: {}", other.label()));
                self.rebuild_tree();
            }
        }
    }

    fn credential_control_id(&self) -> u32 {
        match self.edition {
            LogonEdition::Win2k => IDC_W2K_PASSWORD,
            LogonEdition::WinXp => IDC_XP_PASSWORD,
            LogonEdition::Win7 => IDC_W7_PASSWORD,
            LogonEdition::Win10 | LogonEdition::Win11 => IDC_MODERN_CRED_INPUT,
        }
    }

    pub fn dispatch_command(&mut self, id: u32) -> bool {
        match id {
            IDM_SAS_CAD | IDC_W2K_CAD_TRIGGER => {
                self.trigger_ctrl_alt_del();
                true
            }
            IDM_LOCK_WORKSTATION | IDC_W2K_SEC_LOCK | IDM_POWER_LOCK => {
                self.lock_workstation();
                true
            }
            IDC_LOCK_DISMISS_HINT => {
                self.dismiss_lock_curtain();
                true
            }
            IDC_LOCK_SPOTLIGHT_BADGE => {
                self.spotlight_liked = Some(!self.spotlight_liked.unwrap_or(false));
                self.status_message = if self.spotlight_liked == Some(true) {
                    format!("Liked: {}", self.spotlight_caption)
                } else {
                    "We will show different Spotlight photos.".to_string()
                };
                self.rebuild_tree();
                true
            }
            IDOK | IDC_XP_SUBMIT_ARROW | IDC_W7_SUBMIT_ARROW | IDC_MODERN_SUBMIT_BTN => {
                match self.active_flyout {
                    ActiveFlyout::Win2kShutdownModal => {
                        let opt = WIN2K_SHUTDOWN_OPTIONS
                            [self.win2k_shutdown_index % WIN2K_SHUTDOWN_OPTIONS.len()];
                        self.execute_power_action(opt);
                        true
                    }
                    ActiveFlyout::EaseOfAccess => {
                        self.active_flyout = ActiveFlyout::None;
                        self.rebuild_tree();
                        true
                    }
                    ActiveFlyout::ChangePassword => {
                        self.active_flyout = ActiveFlyout::None;
                        self.rebuild_tree();
                        true
                    }
                    _ => {
                        self.submit_credentials();
                        true
                    }
                }
            }
            IDCANCEL => {
                if self.active_flyout != ActiveFlyout::None {
                    self.active_flyout = ActiveFlyout::None;
                    self.rebuild_tree();
                    return true;
                }
                match self.screen {
                    LogonScreen::WindowsSecurity => {
                        self.screen = LogonScreen::SignedIn;
                        self.rebuild_tree();
                    }
                    LogonScreen::CredentialPrompt if self.edition == LogonEdition::Win2k => {
                        self.screen = LogonScreen::CtrlAltDel;
                        self.rebuild_tree();
                    }
                    LogonScreen::CredentialPrompt
                        if matches!(self.edition, LogonEdition::Win10 | LogonEdition::Win11) =>
                    {
                        self.screen = LogonScreen::LockCurtain;
                        self.rebuild_tree();
                    }
                    _ => {}
                }
                true
            }
            IDC_W2K_OPTIONS => {
                self.win2k_options_expanded = !self.win2k_options_expanded;
                self.rebuild_tree();
                true
            }
            IDC_W2K_DIALUP => {
                self.win2k_dialup_checked = !self.win2k_dialup_checked;
                self.rebuild_tree();
                true
            }
            IDC_W2K_DOMAIN => {
                self.domain_index = (self.domain_index + 1) % WIN2K_DOMAINS.len();
                self.rebuild_tree();
                true
            }
            IDC_W2K_SHUTDOWN_BTN | IDC_W2K_SEC_SHUTDOWN => {
                self.active_flyout = ActiveFlyout::Win2kShutdownModal;
                self.rebuild_tree();
                true
            }
            IDC_W2K_SD_COMBO => {
                self.win2k_shutdown_index = (self.win2k_shutdown_index + 1) % WIN2K_SHUTDOWN_OPTIONS.len();
                self.rebuild_tree();
                true
            }
            IDC_W2K_SEC_LOGOFF | IDM_POWER_LOGOFF => {
                self.execute_power_action(PowerActionKind::LogOff);
                true
            }
            IDC_W2K_SEC_CHANGEPW => {
                self.active_flyout = ActiveFlyout::ChangePassword;
                self.rebuild_tree();
                true
            }
            IDC_W2K_SEC_TASKMGR => {
                self.status_message = "Launching Task Manager...".to_string();
                self.auth_log.push("Task Manager requested from Windows Security".to_string());
                self.rebuild_tree();
                true
            }
            IDC_XP_USER_TILE_0 | IDC_MODERN_USER_0 => self.select_account(0),
            IDC_XP_USER_TILE_1 | IDC_MODERN_USER_1 => self.select_account(1),
            IDC_XP_HINT_BTN | IDM_SHOW_HINT | IDC_MODERN_FORGOT_LINK => {
                self.show_password_hint = true;
                let hint = self.current_account().password_hint.clone();
                self.status_message = format!("Password hint: {}", hint);
                self.last_error = None;
                self.rebuild_tree();
                true
            }
            IDC_XP_TURNOFF_BTN => {
                self.active_flyout = ActiveFlyout::TurnOffModal;
                self.rebuild_tree();
                true
            }
            IDC_XP_TO_STANDBY | IDM_POWER_SLEEP => {
                self.execute_power_action(PowerActionKind::Sleep);
                true
            }
            IDC_XP_TO_TURNOFF | IDM_POWER_SHUTDOWN | IDC_W7_POWER_BTN => {
                self.execute_power_action(PowerActionKind::ShutDown);
                true
            }
            IDC_XP_TO_RESTART | IDM_POWER_RESTART => {
                self.execute_power_action(PowerActionKind::Restart);
                true
            }
            IDM_POWER_HIBERNATE => {
                self.execute_power_action(PowerActionKind::Hibernate);
                true
            }
            IDM_POWER_SWITCH_USER | IDC_W7_SWITCH_USER => {
                let next = (self.selected_account + 1) % self.accounts.len().max(1);
                self.select_account(next)
            }
            IDC_W7_POWER_MENU_BTN | IDC_MODERN_POWER_BTN => {
                self.active_flyout = if self.active_flyout == ActiveFlyout::PowerMenu {
                    ActiveFlyout::None
                } else {
                    ActiveFlyout::PowerMenu
                };
                self.rebuild_tree();
                true
            }
            IDC_W7_EASE_BTN | IDC_MODERN_EASE_BTN => {
                self.active_flyout = if self.active_flyout == ActiveFlyout::EaseOfAccess {
                    ActiveFlyout::None
                } else {
                    ActiveFlyout::EaseOfAccess
                };
                self.rebuild_tree();
                true
            }
            IDC_MODERN_NET_BTN => {
                self.active_flyout = if self.active_flyout == ActiveFlyout::Network {
                    ActiveFlyout::None
                } else {
                    ActiveFlyout::Network
                };
                self.rebuild_tree();
                true
            }
            IDC_MODERN_SIGNIN_OPTS => {
                self.active_flyout = if self.active_flyout == ActiveFlyout::SignInOptions {
                    ActiveFlyout::None
                } else {
                    ActiveFlyout::SignInOptions
                };
                self.rebuild_tree();
                true
            }
            IDC_MODERN_KBD_BTN => {
                self.active_flyout = if self.active_flyout == ActiveFlyout::KeyboardLayout {
                    ActiveFlyout::None
                } else {
                    ActiveFlyout::KeyboardLayout
                };
                self.rebuild_tree();
                true
            }
            IDC_MODERN_REVEAL_BTN => {
                self.toggle_reveal_credential();
                true
            }
            IDC_EOA_NARRATOR | IDM_EOA_NARRATOR => {
                self.accessibility.narrator = !self.accessibility.narrator;
                self.rebuild_tree();
                true
            }
            IDC_EOA_MAGNIFIER | IDM_EOA_MAGNIFIER => {
                self.accessibility.magnifier = !self.accessibility.magnifier;
                self.rebuild_tree();
                true
            }
            IDC_EOA_OSK | IDM_EOA_OSK => {
                self.accessibility.on_screen_keyboard = !self.accessibility.on_screen_keyboard;
                self.rebuild_tree();
                true
            }
            IDC_EOA_HIGH_CONTRAST | IDM_EOA_HIGH_CONTRAST => {
                self.accessibility.high_contrast = !self.accessibility.high_contrast;
                self.rebuild_tree();
                true
            }
            IDC_EOA_STICKY_KEYS | IDM_EOA_STICKY_KEYS => {
                self.accessibility.sticky_keys = !self.accessibility.sticky_keys;
                self.rebuild_tree();
                true
            }
            IDC_EOA_FILTER_KEYS | IDM_EOA_FILTER_KEYS => {
                self.accessibility.filter_keys = !self.accessibility.filter_keys;
                self.rebuild_tree();
                true
            }
            IDC_EOA_APPLY => {
                self.status_message = "Accessibility settings applied.".to_string();
                self.rebuild_tree();
                true
            }
            IDM_AUTH_PIN => {
                self.set_auth_method(AuthMethod::Pin);
                true
            }
            IDM_AUTH_PASSWORD => {
                self.set_auth_method(AuthMethod::Password);
                true
            }
            IDM_AUTH_HELLO_FACE => {
                self.set_auth_method(AuthMethod::WindowsHelloFace);
                true
            }
            IDM_AUTH_SMARTCARD => {
                self.set_auth_method(AuthMethod::SmartCard);
                true
            }
            IDM_KBD_US => {
                self.keyboard_layout = "ENG".to_string();
                self.active_flyout = ActiveFlyout::None;
                self.rebuild_tree();
                true
            }
            IDM_KBD_UK => {
                self.keyboard_layout = "EN-GB".to_string();
                self.active_flyout = ActiveFlyout::None;
                self.rebuild_tree();
                true
            }
            IDM_KBD_DE => {
                self.keyboard_layout = "DEU".to_string();
                self.active_flyout = ActiveFlyout::None;
                self.rebuild_tree();
                true
            }
            IDM_KBD_JP => {
                self.keyboard_layout = "JPN".to_string();
                self.active_flyout = ActiveFlyout::None;
                self.rebuild_tree();
                true
            }
            IDM_EDITION_WIN2K => {
                self.set_edition(LogonEdition::Win2k);
                true
            }
            IDM_EDITION_WINXP => {
                self.set_edition(LogonEdition::WinXp);
                true
            }
            IDM_EDITION_WIN7 => {
                self.set_edition(LogonEdition::Win7);
                true
            }
            IDM_EDITION_WIN10 => {
                self.set_edition(LogonEdition::Win10);
                true
            }
            IDM_EDITION_WIN11 => {
                self.set_edition(LogonEdition::Win11);
                true
            }
            _ => false,
        }
    }

    pub fn dispatch_key(&mut self, vk: u16, ctrl: bool, alt: bool, shift: bool) -> bool {
        let mut mask = FVIRTKEY;
        if ctrl {
            mask |= FCONTROL;
        }
        if alt {
            mask |= FALT;
        }
        if shift {
            mask |= FSHIFT;
        }
        for acc in ACCEL_TABLE {
            if acc.key == vk && acc.virt == mask {
                return self.dispatch_command(acc.cmd as u32);
            }
        }
        match vk {
            VK_RETURN => self.dispatch_command(IDOK),
            VK_ESCAPE => self.dispatch_command(IDCANCEL),
            VK_SPACE | VK_UP if self.screen == LogonScreen::LockCurtain => {
                self.dismiss_lock_curtain();
                true
            }
            VK_BACK => {
                self.backspace();
                true
            }
            VK_TAB => {
                self.cycle_focus();
                true
            }
            _ => false,
        }
    }

    fn cycle_focus(&mut self) {
        let focusable: Vec<u32> = self
            .tree
            .children
            .iter()
            .filter(|c| c.visible && c.enabled && (c.style & WS_TABSTOP) != 0)
            .map(|c| c.control_id)
            .collect();
        if focusable.is_empty() {
            self.focused_control = None;
            return;
        }
        let next = match self.focused_control {
            Some(cur) => {
                let idx = focusable.iter().position(|&id| id == cur).unwrap_or(0);
                focusable[(idx + 1) % focusable.len()]
            }
            None => focusable[0],
        };
        self.focused_control = Some(next);
    }

    /// Computes popup menu item hit rectangles for the currently open flyout menu.
    pub fn flyout_menu_rects(&self) -> Vec<(u32, &'static str, PxRect)> {
        let items: &[RecompMenuItem] = match self.active_flyout {
            ActiveFlyout::PowerMenu => MENU_POWER_FLYOUT,
            ActiveFlyout::SignInOptions => MENU_SIGNIN_OPTIONS,
            ActiveFlyout::KeyboardLayout => MENU_KEYBOARD_LAYOUT,
            _ => return Vec::new(),
        };
        let row_h = 22;
        let menu_w = 156;
        let total_h: i32 = items
            .iter()
            .map(|it| if (it.flags & MF_SEPARATOR) != 0 { 8 } else { row_h })
            .sum::<i32>()
            + 8;
        let mx = (self.viewport.w - menu_w - 18).max(8);
        let my = (self.viewport.h - total_h - 46).max(8);
        let mut y = my + 4;
        let mut out = Vec::new();
        for it in items {
            if (it.flags & MF_SEPARATOR) != 0 {
                y += 8;
                continue;
            }
            out.push((
                it.id,
                it.text,
                PxRect {
                    x: mx + 2,
                    y,
                    w: menu_w - 4,
                    h: row_h,
                },
            ));
            y += row_h;
        }
        out
    }

    pub fn hit_test(&self, x: i32, y: i32) -> Option<u32> {
        // Check open popup menu flyouts first.
        for (id, _, rect) in self.flyout_menu_rects() {
            if rect.contains(x, y) {
                return Some(id);
            }
        }
        let (ox, oy) = self.dialog_origin();
        self.tree.hit_test_control(x - ox, y - oy)
    }

    pub fn mouse_move(&mut self, x: i32, y: i32) -> Option<u32> {
        let hit = self.hit_test(x, y);
        self.hovered_control = hit;
        hit
    }

    pub fn mouse_down(&mut self, x: i32, y: i32) -> Option<u32> {
        let hit = self.hit_test(x, y);
        self.pressed_control = hit;
        if let Some(id) = hit {
            self.focused_control = Some(id);
        } else if self.screen == LogonScreen::LockCurtain {
            self.dismiss_lock_curtain();
        }
        hit
    }

    pub fn mouse_up(&mut self, x: i32, y: i32) -> Option<u32> {
        let pressed = self.pressed_control.take();
        let hit = self.hit_test(x, y);
        if let (Some(p), Some(h)) = (pressed, hit) {
            if p == h {
                self.dispatch_command(h);
                return Some(h);
            }
        }
        None
    }

    // -----------------------------------------------------------------------
    // Per-edition RGBA32 Rendering via uxtheme + text_render
    // -----------------------------------------------------------------------

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        let era = self.edition.theme_era();
        let hc = self.accessibility.high_contrast;

        // 1. Draw edition-authentic full-screen backdrop.
        self.render_backdrop(&mut buf, w, h, hc);

        // 2. Compute dialog origin centered in the target framebuffer.
        let ox = ((width as i32 - self.tree.client_size.w) / 2).max(0);
        let oy = ((height as i32 - self.tree.client_size.h) / 2).max(0);

        // 3. Draw edition-specific dialog frame / chrome.
        self.render_edition_chrome(&mut buf, w, h, ox, oy, hc);

        // 4. Render every visible RecompDialogTree control in exact DLGTEMPLATE Z-order.
        for child in &self.tree.children {
            if !child.visible {
                continue;
            }
            let r = ThemeRect::new(ox + child.rect.x, oy + child.rect.y, child.rect.w, child.rect.h);
            let state = if !child.enabled {
                ControlState::Disabled
            } else if self.pressed_control == Some(child.control_id) {
                ControlState::Pressed
            } else if self.hovered_control == Some(child.control_id) {
                ControlState::Hot
            } else if child.checked {
                ControlState::Checked
            } else if (child.style & BS_DEFPUSHBUTTON) == BS_DEFPUSHBUTTON
                && child.class_name == "BUTTON"
                && (child.style & 0x0F) == BS_DEFPUSHBUTTON
            {
                ControlState::Defaulted
            } else {
                ControlState::Normal
            };

            self.render_control(&mut buf, w, h, era, child.control_id, child.class_name, &child.text, child.style, r, state, hc);
        }

        // 5. Render Caps Lock notice when active on credential prompt screens.
        if self.caps_lock_on && self.screen == LogonScreen::CredentialPrompt {
            self.render_caps_lock_notice(&mut buf, w, h, ox, oy, hc);
        }

        // 6. Render popup menu flyout overlay if open.
        self.render_flyout_overlay(&mut buf, w, h, era, hc);

        // 7. Render SigningIn / PowerAction status banner if active.
        if matches!(self.screen, LogonScreen::SigningIn | LogonScreen::PowerAction(_)) {
            self.render_status_banner(&mut buf, w, h, width as i32, height as i32, hc);
        }

        buf
    }

    fn render_caps_lock_notice(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        ox: i32,
        oy: i32,
        hc: bool,
    ) {
        let cred_id = self.credential_control_id();
        let Some(ctrl) = self.tree.children.iter().find(|c| c.control_id == cred_id && c.visible) else {
            return;
        };
        let badge = PxRect {
            x: ox + ctrl.rect.x,
            y: oy + ctrl.rect.y + ctrl.rect.h + 4,
            w: 124,
            h: 16,
        };
        let (bg, border, fg) = if hc {
            ([0x00, 0x00, 0x00, 0xFF], [0xFF, 0xFF, 0x00, 0xFF], [0xFF, 0xFF, 0x00, 0xFF])
        } else if matches!(self.edition, LogonEdition::Win2k) {
            ([0xFF, 0xFF, 0xE1, 0xFF], [0x40, 0x40, 0x40, 0xFF], [0x00, 0x00, 0x00, 0xFF])
        } else {
            ([0x1A, 0x22, 0x32, 0xDC], [0xFF, 0xC8, 0x45, 0xDD], [0xFF, 0xE8, 0xA0, 0xFF])
        };
        if matches!(self.edition, LogonEdition::Win11) && !hc {
            fill_rounded_rect_alpha(buf, w, h, badge, 4, bg);
            draw_rounded_rect_outline(buf, w, h, badge, 4, border);
        } else {
            fill_rect_alpha(buf, w, h, badge, bg);
            draw_rect_outline(buf, w, h, badge, border);
        }
        draw_text_rgba32(
            buf,
            w,
            badge.x + 6,
            badge.y + 3,
            "Caps Lock is on",
            fg,
            TextStyle::bold(10.0),
            badge.x + badge.w - 4,
        );
    }

    fn render_status_banner(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        width: i32,
        height: i32,
        hc: bool,
    ) {
        let banner = PxRect {
            x: (width - 296) / 2,
            y: height - 56,
            w: 296,
            h: 36,
        };
        let (bg, border, fg, accent) = if hc {
            (
                [0x00, 0x00, 0x00, 0xFF],
                [0xFF, 0xFF, 0x00, 0xFF],
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0xFF, 0xFF, 0x00, 0xFF],
            )
        } else {
            match self.edition {
                LogonEdition::Win2k => (
                    [0xD4, 0xD0, 0xC8, 0xFF],
                    [0x40, 0x40, 0x40, 0xFF],
                    [0x00, 0x00, 0x00, 0xFF],
                    [0x0A, 0x24, 0x6A, 0xFF],
                ),
                LogonEdition::WinXp => (
                    [0x0C, 0x38, 0x9C, 0xF0],
                    [0x8C, 0xB8, 0xFF, 0xFF],
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0xF0, 0xA8, 0x30, 0xFF],
                ),
                LogonEdition::Win7 => (
                    [0x0B, 0x2E, 0x56, 0xD8],
                    [0x8A, 0xD8, 0xFF, 0xDD],
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x64, 0xD8, 0xFF, 0xFF],
                ),
                LogonEdition::Win10 => (
                    [0x12, 0x1A, 0x28, 0xE2],
                    [0x00, 0x78, 0xD7, 0xFF],
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x78, 0xD7, 0xFF],
                ),
                LogonEdition::Win11 => (
                    [0x1E, 0x24, 0x34, 0xE6],
                    [0x60, 0xCD, 0xFF, 0xCC],
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x60, 0xCD, 0xFF, 0xFF],
                ),
            }
        };

        match self.edition {
            LogonEdition::Win2k if !hc => {
                fill_rect_solid(buf, w, h, banner, bg);
                draw_bevel_3d(buf, w, h, banner, false);
            }
            LogonEdition::Win11 if !hc => {
                fill_rounded_rect_alpha(buf, w, h, banner, 8, bg);
                draw_rounded_rect_outline(buf, w, h, banner, 8, border);
            }
            LogonEdition::Win7 | LogonEdition::WinXp if !hc => {
                fill_rounded_rect_alpha(buf, w, h, banner, 5, bg);
                draw_rounded_rect_outline(buf, w, h, banner, 5, border);
            }
            _ => {
                fill_rect_alpha(buf, w, h, banner, bg);
                draw_rect_outline(buf, w, h, banner, border);
            }
        }

        // Crisp progress spinner ring on left of status banner.
        let scx = banner.x + 18;
        let scy = banner.y + banner.h / 2;
        let offsets = [(0, -6), (4, -4), (6, 0), (4, 4), (0, 6), (-4, 4)];
        for (i, (dx, dy)) in offsets.iter().enumerate() {
            let alpha = 0x55u8.saturating_add((i as u8) * 0x20);
            draw_filled_circle(
                buf,
                w,
                h,
                scx + dx,
                scy + dy,
                1,
                [accent[0], accent[1], accent[2], alpha],
            );
        }

        let msg = if self.status_message.is_empty() {
            "Please wait..."
        } else {
            &self.status_message
        };
        draw_text_rgba32(
            buf,
            w,
            banner.x + 34,
            banner.y + 11,
            msg,
            fg,
            TextStyle::regular(12.0),
            banner.x + banner.w - 10,
        );
    }

    fn render_backdrop(&self, buf: &mut [u8], w: usize, h: usize, hc: bool) {
        if hc {
            fill_solid(buf, [0x00, 0x00, 0x00, 0xFF]);
            return;
        }
        match self.edition {
            LogonEdition::Win2k => {
                // Classic Windows 2000 desktop teal-blue (#3A6EA5).
                fill_solid(buf, [0x3A, 0x6E, 0xA5, 0xFF]);
            }
            LogonEdition::WinXp => {
                // Authentic XP Luna Welcome Screen: dark royal blue top/bottom bars + glowing Luna middle band.
                let top_h = (h * 15) / 100;
                let bot_y = h.saturating_sub((h * 15) / 100);
                fill_vertical_gradient(
                    buf,
                    w,
                    h,
                    top_h,
                    bot_y,
                    [0x5A, 0x7E, 0xDC, 0xFF],
                    [0x4B, 0x70, 0xD2, 0xFF],
                );
                // Signature top-left radial glow in the XP Welcome mid-band.
                draw_radial_glow(
                    buf,
                    w,
                    h,
                    (w / 5) as i32,
                    (top_h + (bot_y.saturating_sub(top_h)) / 5) as i32,
                    (w / 3) as i32,
                    (h / 3) as i32,
                    [0x9A, 0xBC, 0xFF, 0x78],
                );
                // Top and bottom deep royal blue Luna bars (#00309C -> #002888).
                fill_rect_vertical_gradient(
                    buf,
                    w,
                    h,
                    PxRect { x: 0, y: 0, w: w as i32, h: top_h as i32 },
                    [0x00, 0x30, 0x9C, 0xFF],
                    [0x00, 0x30, 0x9C, 0xFF],
                );
                fill_rect_vertical_gradient(
                    buf,
                    w,
                    h,
                    PxRect { x: 0, y: bot_y as i32, w: w as i32, h: (h - bot_y) as i32 },
                    [0x00, 0x30, 0x9C, 0xFF],
                    [0x00, 0x24, 0x7A, 0xFF],
                );
                // Top glowing white-cyan horizontal accent line (fading at edges).
                draw_xp_glow_divider_h(
                    buf,
                    w,
                    h,
                    top_h as i32,
                    [0x30, 0x5C, 0xC8, 0xFF],
                    [0xD8, 0xEA, 0xFF, 0xFF],
                );
                // Bottom glowing orange-gold horizontal accent line (signature XP bar).
                draw_xp_glow_divider_h(
                    buf,
                    w,
                    h,
                    bot_y as i32,
                    [0x28, 0x48, 0xA8, 0xFF],
                    [0xF2, 0x9E, 0x32, 0xFF],
                );
                // Center vertical divider line fading cleanly at top and bottom.
                let mid_x = (w / 2) as i32;
                let y_start = top_h as i32 + 14;
                let y_end = (bot_y as i32).saturating_sub(14);
                let span = (y_end - y_start).max(1);
                for y in y_start..y_end {
                    let dist_mid = ((y - (y_start + span / 2)).abs() * 2) as u32;
                    let fade = 255u32.saturating_sub((dist_mid * 220) / (span as u32).max(1));
                    blend_pixel(buf, w, h, mid_x, y, [0x9A, 0xBA, 0xF8, fade as u8]);
                }
            }
            LogonEdition::Win7 => {
                // Authentic Windows 7 Aero aurora backdrop with curved light ribbons.
                draw_win7_aurora(buf, w, h);
            }
            LogonEdition::Win10 => {
                // Authentic Windows 10 Spotlight alpine twilight backdrop.
                let dimmed = self.screen != LogonScreen::LockCurtain;
                draw_spotlight_mountains(buf, w, h, dimmed);
            }
            LogonEdition::Win11 => {
                // Authentic Windows 11 Bloom cobalt-indigo layered petals backdrop.
                let dimmed = self.screen != LogonScreen::LockCurtain;
                draw_win11_bloom(buf, w, h, dimmed);
            }
        }
    }

    fn render_edition_chrome(&self, buf: &mut [u8], w: usize, h: usize, ox: i32, oy: i32, hc: bool) {
        let spec = self.active_dialog_spec();
        let is_modal = (spec.style & DS_MODALFRAME) != 0;

        // Edition-specific full-screen decorative branding when not in a modal.
        if !is_modal && !hc {
            match self.edition {
                LogonEdition::WinXp => {
                    // Authentic XP left-side branding emblem above "To begin, click your user name".
                    let bx = ox + 76;
                    let by = oy + 82;
                    draw_windows_flag_4pane(buf, w, h, bx + 54, by - 4, 22);
                    draw_text_shadowed(
                        buf,
                        w,
                        bx,
                        by + 20,
                        "Microsoft",
                        [0xE6, 0xF0, 0xFF, 0xFF],
                        [0x16, 0x36, 0x80, 0xAA],
                        TextStyle::regular(11.0),
                        bx + 120,
                    );
                    draw_text_shadowed(
                        buf,
                        w,
                        bx,
                        by + 33,
                        "Windows",
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        [0x10, 0x2C, 0x70, 0xCC],
                        TextStyle::bold(22.0),
                        bx + 150,
                    );
                    draw_text_shadowed(
                        buf,
                        w,
                        bx + 104,
                        by + 29,
                        "xp",
                        [0xFF, 0x8C, 0x24, 0xFF],
                        [0x30, 0x18, 0x04, 0xAA],
                        TextStyle::bold(14.0),
                        bx + 150,
                    );
                }
                LogonEdition::Win7 => {
                    // Glowing 4-color Windows 7 Aero orb next to bottom-center branding.
                    if let Some(brand) = self.tree.children.iter().find(|c| c.control_id == IDC_W7_BRANDING) {
                        let orb_x = ox + brand.rect.x - 16;
                        let orb_y = oy + brand.rect.y + brand.rect.h / 2;
                        draw_win7_aero_orb(buf, w, h, orb_x, orb_y, 11);
                    }
                }
                LogonEdition::Win10 | LogonEdition::Win11 => {
                    if self.screen == LogonScreen::LockCurtain {
                        // Subtle bottom scrim for lock-screen legibility.
                        let scrim_h = (h / 3) as i32;
                        let scrim_y = (h as i32) - scrim_h;
                        for dy in 0..scrim_h {
                            let alpha = ((dy * 86) / scrim_h.max(1)) as u8;
                            fill_rect_alpha(
                                buf,
                                w,
                                h,
                                PxRect { x: 0, y: scrim_y + dy, w: w as i32, h: 1 },
                                [0x04, 0x08, 0x14, alpha],
                            );
                        }
                    }
                }
                LogonEdition::Win2k => {}
            }
        }

        if !is_modal {
            return;
        }

        // Special authentic Windows XP Turn Off Computer modal styling.
        if spec.res_id == IDD_XP_TURNOFF && !hc {
            let dlg = PxRect {
                x: ox - 4,
                y: oy - 34,
                w: self.tree.client_size.w + 8,
                h: self.tree.client_size.h + 38,
            };
            // Drop shadow.
            fill_rect_alpha(
                buf,
                w,
                h,
                PxRect { x: dlg.x + 4, y: dlg.y + 4, w: dlg.w, h: dlg.h },
                [0x00, 0x00, 0x00, 0x66],
            );
            // Mid-blue XP body gradient.
            fill_rect_vertical_gradient(buf, w, h, dlg, [0x6A, 0x8E, 0xE6, 0xFF], [0x50, 0x76, 0xD4, 0xFF]);
            // Dark navy header bar.
            let header = PxRect { x: dlg.x + 1, y: dlg.y + 1, w: dlg.w - 2, h: 32 };
            fill_rect_solid(buf, w, h, header, [0x00, 0x30, 0x9C, 0xFF]);
            draw_xp_glow_divider_h(
                buf,
                w,
                h,
                header.y + header.h,
                [0x2A, 0x52, 0xBC, 0xFF],
                [0xD0, 0xE6, 0xFF, 0xFF],
            );
            draw_text_shadowed(
                buf,
                w,
                header.x + 12,
                header.y + 9,
                "Turn off computer",
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0x00, 0x16, 0x50, 0xAA],
                TextStyle::bold(13.0),
                header.x + header.w - 38,
            );
            draw_windows_flag_4pane(buf, w, h, header.x + header.w - 26, header.y + 6, 18);
            // Dark navy footer bar.
            let footer_h = 34;
            let footer = PxRect {
                x: dlg.x + 1,
                y: dlg.y + dlg.h - footer_h - 1,
                w: dlg.w - 2,
                h: footer_h,
            };
            fill_rect_solid(buf, w, h, footer, [0x00, 0x30, 0x9C, 0xFF]);
            draw_xp_glow_divider_h(
                buf,
                w,
                h,
                footer.y,
                [0x28, 0x48, 0xA8, 0xFF],
                [0xF0, 0x9C, 0x30, 0xFF],
            );
            draw_rect_outline(buf, w, h, dlg, [0x00, 0x1E, 0x6C, 0xFF]);
            return;
        }

        let dlg = PxRect {
            x: ox - 4,
            y: oy - 24,
            w: self.tree.client_size.w + 8,
            h: self.tree.client_size.h + 28,
        };

        if hc {
            fill_rect_solid(buf, w, h, dlg, [0x00, 0x00, 0x00, 0xFF]);
            draw_rect_outline(buf, w, h, dlg, [0xFF, 0xFF, 0x00, 0xFF]);
            let title_rect = PxRect { x: dlg.x + 2, y: dlg.y + 2, w: dlg.w - 4, h: 20 };
            fill_rect_solid(buf, w, h, title_rect, [0x00, 0x00, 0x80, 0xFF]);
            draw_text_rgba32(
                buf,
                w,
                title_rect.x + 6,
                title_rect.y + 4,
                &self.tree.title,
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::bold(11.0),
                title_rect.x + title_rect.w - 4,
            );
            return;
        }

        match self.edition {
            LogonEdition::Win2k => {
                // Authentic Win2K 3D chisel dialog box (#D4D0C8 face + 2px bevel).
                fill_rect_solid(buf, w, h, dlg, [0xD4, 0xD0, 0xC8, 0xFF]);
                draw_bevel_3d(buf, w, h, dlg, false);
                // Authentic Win2K horizontal ActiveCaption -> GradientActiveCaption title bar.
                let title_rect = PxRect {
                    x: dlg.x + 3,
                    y: dlg.y + 3,
                    w: dlg.w - 6,
                    h: 19,
                };
                fill_rect_horizontal_gradient(
                    buf,
                    w,
                    h,
                    title_rect,
                    [0x0A, 0x24, 0x6A, 0xFF],
                    [0xA6, 0xCA, 0xF0, 0xFF],
                );
                draw_text_rgba32(
                    buf,
                    w,
                    title_rect.x + 5,
                    title_rect.y + 4,
                    &self.tree.title,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::bold(11.0),
                    title_rect.x + title_rect.w - 22,
                );
                // Classic caption close button (3D bevel square on right).
                let close_btn = PxRect {
                    x: title_rect.x + title_rect.w - 17,
                    y: title_rect.y + 2,
                    w: 15,
                    h: 14,
                };
                fill_rect_solid(buf, w, h, close_btn, [0xD4, 0xD0, 0xC8, 0xFF]);
                draw_bevel_3d(buf, w, h, close_btn, false);
                let x_color = if matches!(spec.res_id, IDD_WIN2K_CAD | IDD_WIN2K_LOGON) {
                    [0x80, 0x80, 0x80, 0xFF]
                } else {
                    [0x00, 0x00, 0x00, 0xFF]
                };
                draw_close_x_glyph(buf, w, h, close_btn.x + 7, close_btn.y + 7, x_color);

                // Authentic Win2K dialog-specific left-side icons.
                if spec.res_id == IDD_WIN2K_CAD {
                    draw_cad_keys_icon(buf, w, h, ox + 12, oy + 72);
                } else if spec.res_id == IDD_WIN2K_SHUTDOWN {
                    draw_computer_icon(buf, w, h, ox + 12, oy + 18);
                }
            }
            LogonEdition::WinXp => {
                // Luna Blue modal frame.
                fill_rect_alpha(
                    buf,
                    w,
                    h,
                    PxRect { x: dlg.x + 3, y: dlg.y + 3, w: dlg.w, h: dlg.h },
                    [0x00, 0x00, 0x00, 0x44],
                );
                fill_rounded_rect_alpha(buf, w, h, dlg, 5, [0xEC, 0xE9, 0xD8, 0xFF]);
                let title_rect = PxRect { x: dlg.x + 1, y: dlg.y + 1, w: dlg.w - 2, h: 22 };
                fill_rect_vertical_gradient(
                    buf,
                    w,
                    h,
                    title_rect,
                    [0x3C, 0x8E, 0xF8, 0xFF],
                    [0x00, 0x54, 0xE3, 0xFF],
                );
                draw_rounded_rect_outline(buf, w, h, dlg, 5, [0x00, 0x3C, 0xA8, 0xFF]);
                draw_text_shadowed(
                    buf,
                    w,
                    title_rect.x + 8,
                    title_rect.y + 5,
                    &self.tree.title,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x24, 0x70, 0xAA],
                    TextStyle::bold(11.0),
                    title_rect.x + title_rect.w - 24,
                );
                let close_btn = PxRect {
                    x: title_rect.x + title_rect.w - 19,
                    y: title_rect.y + 3,
                    w: 16,
                    h: 16,
                };
                fill_rounded_rect_alpha(buf, w, h, close_btn, 3, [0xDC, 0x4C, 0x34, 0xFF]);
                draw_rounded_rect_outline(buf, w, h, close_btn, 3, [0xFF, 0xFF, 0xFF, 0xCC]);
                draw_close_x_glyph(buf, w, h, close_btn.x + 8, close_btn.y + 8, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
            LogonEdition::Win7 => {
                // Aero Glass modal frame.
                let glass = PxRect {
                    x: dlg.x - 4,
                    y: dlg.y - 4,
                    w: dlg.w + 8,
                    h: dlg.h + 8,
                };
                fill_rounded_rect_alpha(buf, w, h, glass, 6, [0x58, 0x9C, 0xC8, 0xB8]);
                draw_rounded_rect_outline(buf, w, h, glass, 6, [0x14, 0x2C, 0x42, 0xDD]);
                draw_rounded_rect_outline(
                    buf,
                    w,
                    h,
                    PxRect { x: glass.x + 1, y: glass.y + 1, w: glass.w - 2, h: glass.h - 2 },
                    5,
                    [0xFF, 0xFF, 0xFF, 0x99],
                );
                let client = PxRect {
                    x: ox - 1,
                    y: oy - 1,
                    w: self.tree.client_size.w + 2,
                    h: self.tree.client_size.h + 2,
                };
                fill_rect_solid(buf, w, h, client, [0xF0, 0xF0, 0xF0, 0xFF]);
                draw_rect_outline(buf, w, h, client, [0x48, 0x62, 0x7A, 0xFF]);
                draw_text_shadowed(
                    buf,
                    w,
                    dlg.x + 6,
                    dlg.y + 4,
                    &self.tree.title,
                    [0x0C, 0x16, 0x22, 0xFF],
                    [0xFF, 0xFF, 0xFF, 0xCC],
                    TextStyle::regular(11.0),
                    dlg.x + dlg.w - 28,
                );
                let close_btn = PxRect { x: dlg.x + dlg.w - 22, y: dlg.y, w: 20, h: 16 };
                fill_rounded_rect_alpha(buf, w, h, close_btn, 2, [0xC8, 0x48, 0x38, 0xEE]);
                draw_close_x_glyph(buf, w, h, close_btn.x + 10, close_btn.y + 8, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
            LogonEdition::Win10 => {
                // Fluent crisp 1px accent modal frame.
                fill_rect_alpha(
                    buf,
                    w,
                    h,
                    PxRect { x: dlg.x + 3, y: dlg.y + 4, w: dlg.w, h: dlg.h },
                    [0x00, 0x00, 0x00, 0x55],
                );
                fill_rect_solid(buf, w, h, dlg, [0xF3, 0xF3, 0xF3, 0xFF]);
                let title_rect = PxRect { x: dlg.x + 1, y: dlg.y + 1, w: dlg.w - 2, h: 22 };
                fill_rect_solid(buf, w, h, title_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
                draw_rect_outline(buf, w, h, dlg, [0x00, 0x78, 0xD7, 0xFF]);
                draw_text_rgba32(
                    buf,
                    w,
                    title_rect.x + 8,
                    title_rect.y + 5,
                    &self.tree.title,
                    [0x1A, 0x1A, 0x1A, 0xFF],
                    TextStyle::regular(11.0),
                    title_rect.x + title_rect.w - 24,
                );
                draw_close_x_glyph(buf, w, h, title_rect.x + title_rect.w - 12, title_rect.y + 11, [0x33, 0x33, 0x33, 0xFF]);
            }
            LogonEdition::Win11 => {
                // WinUI 3 rounded Mica modal frame.
                fill_rounded_rect_alpha(
                    buf,
                    w,
                    h,
                    PxRect { x: dlg.x + 2, y: dlg.y + 4, w: dlg.w, h: dlg.h },
                    8,
                    [0x00, 0x00, 0x00, 0x60],
                );
                fill_rounded_rect_alpha(buf, w, h, dlg, 8, [0xF5, 0xF7, 0xFA, 0xFA]);
                draw_rounded_rect_outline(buf, w, h, dlg, 8, [0x60, 0xCD, 0xFF, 0x99]);
                draw_text_rgba32(
                    buf,
                    w,
                    dlg.x + 10,
                    dlg.y + 6,
                    &self.tree.title,
                    [0x1A, 0x1E, 0x28, 0xFF],
                    TextStyle::bold(11.0),
                    dlg.x + dlg.w - 26,
                );
                draw_close_x_glyph(buf, w, h, dlg.x + dlg.w - 14, dlg.y + 12, [0x30, 0x34, 0x40, 0xFF]);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_control(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        era: ThemeEra,
        id: u32,
        class_name: &str,
        text: &str,
        style: u32,
        rect: ThemeRect,
        state: ControlState,
        hc: bool,
    ) {
        let pr = PxRect { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
        let focused = self.focused_control == Some(id);
        let hot = matches!(state, ControlState::Hot);
        let pressed = matches!(state, ControlState::Pressed);

        // Edition-authentic custom control chrome replacing any generic flat boxes.
        match id {
            IDC_W2K_BANNER => {
                if hc {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x80, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                    draw_text_rgba32(buf, w, pr.x + 12, pr.y + 14, text, [0xFF, 0xFF, 0xFF, 0xFF], TextStyle::bold(13.0), pr.x + pr.w - 8);
                    return;
                }
                // Authentic msgina.dll Windows 2000 Professional header banner.
                fill_rect_horizontal_gradient(
                    buf,
                    w,
                    h,
                    pr,
                    [0x0A, 0x24, 0x6A, 0xFF],
                    [0x54, 0x8A, 0xD0, 0xFF],
                );
                // Subtle architectural vertical bands on right half of Win2K banner.
                for step in 0..7 {
                    let gx = pr.x + (pr.w * 55) / 100 + step * 18;
                    fill_rect_alpha(
                        buf,
                        w,
                        h,
                        PxRect { x: gx, y: pr.y, w: 6, h: pr.h - 4 },
                        [0xFF, 0xFF, 0xFF, 0x16],
                    );
                }
                draw_windows_flag_4pane(buf, w, h, pr.x + 12, pr.y + 10, 24);
                draw_text_rgba32(
                    buf,
                    w,
                    pr.x + 44,
                    pr.y + 6,
                    "Microsoft",
                    [0xD8, 0xE6, 0xFF, 0xFF],
                    TextStyle::regular(10.0),
                    pr.x + pr.w - 8,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    pr.x + 44,
                    pr.y + 17,
                    "Windows 2000",
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::bold(15.0),
                    pr.x + pr.w - 8,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    pr.x + 174,
                    pr.y + 20,
                    "Professional",
                    [0xE6, 0xF0, 0xFF, 0xFF],
                    TextStyle::regular(11.0),
                    pr.x + pr.w - 8,
                );
                // Signature 4-segment gradient bar at bottom of Win2K banner.
                let bar_y = pr.y + pr.h - 4;
                let seg_w = (pr.w / 4).max(1);
                fill_rect_horizontal_gradient(buf, w, h, PxRect { x: pr.x, y: bar_y, w: seg_w, h: 3 }, [0xC8, 0x38, 0x20, 0xFF], [0xE8, 0x90, 0x24, 0xFF]);
                fill_rect_horizontal_gradient(buf, w, h, PxRect { x: pr.x + seg_w, y: bar_y, w: seg_w, h: 3 }, [0xE8, 0x90, 0x24, 0xFF], [0x74, 0xB8, 0x34, 0xFF]);
                fill_rect_horizontal_gradient(buf, w, h, PxRect { x: pr.x + seg_w * 2, y: bar_y, w: seg_w, h: 3 }, [0x74, 0xB8, 0x34, 0xFF], [0x38, 0x96, 0xE0, 0xFF]);
                fill_rect_horizontal_gradient(buf, w, h, PxRect { x: pr.x + seg_w * 3, y: bar_y, w: pr.w - seg_w * 3, h: 3 }, [0x38, 0x96, 0xE0, 0xFF], [0x14, 0x44, 0x98, 0xFF]);
                fill_rect_solid(buf, w, h, PxRect { x: pr.x, y: pr.y + pr.h - 1, w: pr.w, h: 1 }, [0x10, 0x24, 0x54, 0xFF]);
                return;
            }
            IDC_XP_USER_TILE_0 | IDC_XP_USER_TILE_1 => {
                let idx = if id == IDC_XP_USER_TILE_0 { 0 } else { 1 };
                let selected = self.selected_account == idx;
                let acc = self.accounts.get(idx);
                let accent = acc.map(|a| a.avatar_accent).unwrap_or([0x4A, 0x7A, 0xC8, 0xFF]);
                let role = acc.map(|a| a.role.as_str()).unwrap_or("");
                if hc {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x00, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, if selected { [0xFF, 0xFF, 0x00, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] });
                    draw_text_rgba32(buf, w, pr.x + 10, pr.y + 10, text, [0xFF, 0xFF, 0xFF, 0xFF], TextStyle::bold(13.0), pr.x + pr.w - 6);
                    return;
                }
                if selected {
                    fill_rounded_rect_alpha(buf, w, h, pr, 6, [0x12, 0x3E, 0xA2, 0xE8]);
                    draw_rounded_rect_outline(buf, w, h, pr, 6, [0xFF, 0xFF, 0xFF, 0xCC]);
                    // Subtle top highlight stripe.
                    fill_rect_alpha(buf, w, h, PxRect { x: pr.x + 4, y: pr.y + 1, w: pr.w - 8, h: 1 }, [0xFF, 0xFF, 0xFF, 0x70]);
                } else if hot {
                    fill_rounded_rect_alpha(buf, w, h, pr, 6, [0x24, 0x52, 0xB8, 0xA8]);
                    draw_rounded_rect_outline(buf, w, h, pr, 6, [0xA8, 0xCE, 0xFF, 0xAA]);
                } else {
                    fill_rounded_rect_alpha(buf, w, h, pr, 6, [0x30, 0x5A, 0xB8, 0x58]);
                }
                // Glossy XP square user picture frame on left of tile.
                let pic_s = (pr.h - 10).clamp(24, 44);
                let pic = PxRect { x: pr.x + 6, y: pr.y + (pr.h - pic_s) / 2, w: pic_s, h: pic_s };
                let frame_col = if selected { [0xF0, 0xB8, 0x38, 0xFF] } else { [0xD8, 0xE6, 0xFF, 0xCC] };
                fill_rounded_rect_alpha(buf, w, h, PxRect { x: pic.x - 2, y: pic.y - 2, w: pic.w + 4, h: pic.h + 4 }, 4, frame_col);
                fill_rect_solid(buf, w, h, pic, accent);
                draw_user_silhouette(buf, w, h, pic.x + pic.w / 2, pic.y + pic.h / 2 + 2, pic.w / 2 - 2, [0xFF, 0xFF, 0xFF, 0x48]);
                let initials = account_initials(text);
                let itw = measure_text_px(&initials, TextStyle::bold(12.0));
                draw_text_shadowed(
                    buf,
                    w,
                    pic.x + (pic.w - itw) / 2,
                    pic.y + (pic.h - 12) / 2,
                    &initials,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x00, 0x00, 0x80],
                    TextStyle::bold(12.0),
                    pic.x + pic.w,
                );
                // Username and role subtitle.
                let tx = pic.x + pic.w + 10;
                draw_text_shadowed(
                    buf,
                    w,
                    tx,
                    pr.y + 8,
                    text,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x08, 0x20, 0x60, 0xAA],
                    TextStyle::bold(14.0),
                    pr.x + pr.w - 8,
                );
                if !role.is_empty() {
                    draw_text_rgba32(
                        buf,
                        w,
                        tx,
                        pr.y + 26,
                        role,
                        if selected { [0xC6, 0xDE, 0xFF, 0xFF] } else { [0xA8, 0xC4, 0xF0, 0xDD] },
                        TextStyle::regular(10.0),
                        pr.x + pr.w - 8,
                    );
                }
                return;
            }
            IDC_XP_SUBMIT_ARROW => {
                if hc {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x80, 0x00, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                } else {
                    let (top, bot) = if pressed {
                        ([0x24, 0x7A, 0x24, 0xFF], [0x38, 0xA8, 0x38, 0xFF])
                    } else if hot {
                        ([0x64, 0xD2, 0x58, 0xFF], [0x28, 0x98, 0x24, 0xFF])
                    } else {
                        ([0x4C, 0xC0, 0x44, 0xFF], [0x1C, 0x7C, 0x1C, 0xFF])
                    };
                    fill_rounded_rect_gradient(buf, w, h, pr, 4, top, bot);
                    draw_rounded_rect_outline(buf, w, h, pr, 4, [0xFF, 0xFF, 0xFF, 0xCC]);
                }
                draw_arrow_right_glyph(buf, w, h, pr.x + pr.w / 2, pr.y + pr.h / 2, [0xFF, 0xFF, 0xFF, 0xFF]);
                return;
            }
            IDC_XP_HINT_BTN => {
                if hc {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x80, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                } else {
                    let (top, bot) = if pressed {
                        ([0x18, 0x52, 0xA8, 0xFF], [0x38, 0x86, 0xE8, 0xFF])
                    } else if hot {
                        ([0x5A, 0xA8, 0xFF, 0xFF], [0x22, 0x6A, 0xCC, 0xFF])
                    } else {
                        ([0x40, 0x90, 0xF0, 0xFF], [0x18, 0x56, 0xB8, 0xFF])
                    };
                    fill_rounded_rect_gradient(buf, w, h, pr, 4, top, bot);
                    draw_rounded_rect_outline(buf, w, h, pr, 4, [0xFF, 0xFF, 0xFF, 0xCC]);
                }
                let qw = measure_text_px("?", TextStyle::bold(12.0));
                draw_text_rgba32(
                    buf,
                    w,
                    pr.x + (pr.w - qw) / 2,
                    pr.y + (pr.h - 12) / 2,
                    "?",
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::bold(12.0),
                    pr.x + pr.w,
                );
                return;
            }
            IDC_XP_TURNOFF_BTN => {
                if hot && !hc {
                    fill_rounded_rect_alpha(buf, w, h, pr, 4, [0xFF, 0xFF, 0xFF, 0x24]);
                }
                let icon_s = (pr.h - 4).clamp(16, 22);
                let icon_r = PxRect { x: pr.x + 2, y: pr.y + (pr.h - icon_s) / 2, w: icon_s, h: icon_s };
                fill_rounded_rect_gradient(buf, w, h, icon_r, 4, [0xE8, 0x58, 0x3C, 0xFF], [0xA8, 0x1C, 0x10, 0xFF]);
                draw_rounded_rect_outline(buf, w, h, icon_r, 4, [0xFF, 0xFF, 0xFF, 0xCC]);
                draw_power_glyph(buf, w, h, icon_r.x + icon_r.w / 2, icon_r.y + icon_r.h / 2, 5, [0xFF, 0xFF, 0xFF, 0xFF]);
                draw_text_shadowed(
                    buf,
                    w,
                    icon_r.x + icon_r.w + 8,
                    pr.y + (pr.h - 11) / 2,
                    "Turn off computer",
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x14, 0x48, 0xAA],
                    TextStyle::bold(11.0),
                    pr.x + pr.w + 24,
                );
                return;
            }
            IDC_XP_TO_STANDBY | IDC_XP_TO_TURNOFF | IDC_XP_TO_RESTART => {
                if hc {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x00, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                    draw_text_rgba32(buf, w, pr.x + 6, pr.y + 8, &text.replace('&', ""), [0xFF, 0xFF, 0xFF, 0xFF], TextStyle::bold(11.0), pr.x + pr.w - 4);
                    return;
                }
                if hot || pressed {
                    fill_rounded_rect_alpha(buf, w, h, pr, 5, [0xFF, 0xFF, 0xFF, if pressed { 0x38 } else { 0x22 }]);
                }
                let icon_s = 24;
                let icon_r = PxRect {
                    x: pr.x + (pr.w - icon_s) / 2,
                    y: pr.y + 2,
                    w: icon_s,
                    h: icon_s,
                };
                let (top, bot) = match id {
                    IDC_XP_TO_STANDBY => ([0xF4, 0xC2, 0x38, 0xFF], [0xC8, 0x84, 0x10, 0xFF]),
                    IDC_XP_TO_TURNOFF => ([0xE8, 0x54, 0x3C, 0xFF], [0xA8, 0x1A, 0x10, 0xFF]),
                    _ => ([0x56, 0xC4, 0x4C, 0xFF], [0x20, 0x82, 0x20, 0xFF]),
                };
                fill_rounded_rect_gradient(buf, w, h, icon_r, 5, top, bot);
                draw_rounded_rect_outline(buf, w, h, icon_r, 5, [0xFF, 0xFF, 0xFF, 0xCC]);
                let icx = icon_r.x + icon_r.w / 2;
                let icy = icon_r.y + icon_r.h / 2;
                match id {
                    IDC_XP_TO_STANDBY => draw_moon_glyph(buf, w, h, icx, icy, [0xFF, 0xFF, 0xFF, 0xFF]),
                    IDC_XP_TO_TURNOFF => draw_power_glyph(buf, w, h, icx, icy, 6, [0xFF, 0xFF, 0xFF, 0xFF]),
                    _ => draw_restart_glyph(buf, w, h, icx, icy, [0xFF, 0xFF, 0xFF, 0xFF]),
                }
                let clean = text.replace('&', "");
                let tw = measure_text_px(&clean, TextStyle::bold(10.0));
                draw_text_shadowed(
                    buf,
                    w,
                    pr.x + (pr.w - tw) / 2,
                    icon_r.y + icon_r.h + 4,
                    &clean,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x0C, 0x24, 0x64, 0xAA],
                    TextStyle::bold(10.0),
                    pr.x + pr.w + 8,
                );
                return;
            }
            IDC_W7_AVATAR | IDC_MODERN_AVATAR => {
                let cx = rect.x + rect.w / 2;
                let cy = rect.y + rect.h / 2;
                let radius = (rect.w.min(rect.h) / 2).max(16);
                let accent = self.current_account().avatar_accent;
                if id == IDC_W7_AVATAR {
                    // Authentic Win7 Aero glass double-bevel picture frame with specular diagonal sheen.
                    let outer = PxRect {
                        x: cx - radius - 6,
                        y: cy - radius - 6,
                        w: (radius + 6) * 2,
                        h: (radius + 6) * 2,
                    };
                    fill_rounded_rect_alpha(
                        buf,
                        w,
                        h,
                        PxRect { x: outer.x + 2, y: outer.y + 3, w: outer.w, h: outer.h },
                        7,
                        [0x00, 0x0A, 0x18, 0x70],
                    );
                    fill_rounded_rect_alpha(buf, w, h, outer, 7, [0xC8, 0xEC, 0xFF, 0x54]);
                    draw_rounded_rect_outline(buf, w, h, outer, 7, [0x14, 0x34, 0x54, 0xCC]);
                    draw_rounded_rect_outline(
                        buf,
                        w,
                        h,
                        PxRect { x: outer.x + 1, y: outer.y + 1, w: outer.w - 2, h: outer.h - 2 },
                        6,
                        [0xFF, 0xFF, 0xFF, 0xBB],
                    );
                    let inner = PxRect {
                        x: cx - radius,
                        y: cy - radius,
                        w: radius * 2,
                        h: radius * 2,
                    };
                    fill_rect_vertical_gradient(
                        buf,
                        w,
                        h,
                        inner,
                        lighten_color(accent, 22),
                        darken_color(accent, 24),
                    );
                    draw_user_silhouette(buf, w, h, cx, cy + 4, radius - 3, [0xFF, 0xFF, 0xFF, 0x44]);
                    // Aero diagonal glass reflection highlight across top-left.
                    for dy in 0..(inner.h / 2) {
                        let span_w = (inner.w - dy * 2).max(0);
                        fill_rect_alpha(
                            buf,
                            w,
                            h,
                            PxRect { x: inner.x, y: inner.y + dy, w: span_w, h: 1 },
                            [0xFF, 0xFF, 0xFF, 0x26],
                        );
                    }
                    draw_rect_outline(buf, w, h, inner, [0x18, 0x38, 0x58, 0xBB]);
                } else {
                    // Win10 / Win11 circular avatar with luminous ring and silhouette.
                    draw_filled_circle(buf, w, h, cx, cy + 2, radius + 3, [0x00, 0x00, 0x00, 0x44]);
                    let ring = if self.edition == LogonEdition::Win11 {
                        [0x80, 0xDC, 0xFF, 0xB8]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0xB0]
                    };
                    draw_filled_circle(buf, w, h, cx, cy, radius + 2, ring);
                    draw_filled_circle(buf, w, h, cx, cy, radius, accent);
                    draw_user_silhouette(buf, w, h, cx, cy + 4, radius - 3, [0xFF, 0xFF, 0xFF, 0x38]);
                }
                let initials = account_initials(&self.current_account().username);
                let tw = measure_text_px(&initials, TextStyle::bold(16.0));
                draw_text_shadowed(
                    buf,
                    w,
                    cx - (tw / 2),
                    cy - 8,
                    &initials,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x00, 0x00, 0x80],
                    TextStyle::bold(16.0),
                    cx + radius,
                );
                return;
            }
            IDC_W7_USERNAME | IDC_MODERN_USERNAME => {
                let style_t = if self.edition == LogonEdition::Win7 {
                    TextStyle::regular(16.0)
                } else {
                    TextStyle::bold(18.0)
                };
                let tw = measure_text_px(text, style_t);
                let tx = pr.x + (pr.w - tw) / 2;
                draw_text_shadowed(
                    buf,
                    w,
                    tx,
                    pr.y + 2,
                    text,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x08, 0x18, 0xA8],
                    style_t,
                    pr.x + pr.w + 24,
                );
                return;
            }
            IDC_W7_SUBMIT_ARROW => {
                if !hc {
                    let (top, bot) = if pressed {
                        ([0x18, 0x5C, 0x9C, 0xEE], [0x38, 0x92, 0xD8, 0xEE])
                    } else if hot {
                        ([0x74, 0xD0, 0xFF, 0xF0], [0x22, 0x7C, 0xC8, 0xF0])
                    } else {
                        ([0x4E, 0xAE, 0xEC, 0xE0], [0x18, 0x62, 0xA8, 0xE8])
                    };
                    fill_rounded_rect_gradient(buf, w, h, pr, 3, top, bot);
                    // Aero split-glass top half sheen.
                    fill_rect_alpha(buf, w, h, PxRect { x: pr.x + 1, y: pr.y + 1, w: pr.w - 2, h: pr.h / 2 }, [0xFF, 0xFF, 0xFF, 0x34]);
                    draw_rounded_rect_outline(buf, w, h, pr, 3, [0xA8, 0xE4, 0xFF, 0xDD]);
                } else {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x80, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                }
                draw_arrow_right_glyph(buf, w, h, pr.x + pr.w / 2, pr.y + pr.h / 2, [0xFF, 0xFF, 0xFF, 0xFF]);
                return;
            }
            IDC_W7_SWITCH_USER => {
                if !hc {
                    let bg = if pressed {
                        [0x0E, 0x36, 0x64, 0xC8]
                    } else if hot {
                        [0x2A, 0x7A, 0xBA, 0xB8]
                    } else {
                        [0x12, 0x42, 0x74, 0x9C]
                    };
                    fill_rounded_rect_alpha(buf, w, h, pr, 4, bg);
                    fill_rect_alpha(buf, w, h, PxRect { x: pr.x + 2, y: pr.y + 1, w: pr.w - 4, h: pr.h / 2 - 1 }, [0xFF, 0xFF, 0xFF, 0x26]);
                    draw_rounded_rect_outline(buf, w, h, pr, 4, [0x0A, 0x26, 0x44, 0xCC]);
                    draw_rounded_rect_outline(buf, w, h, PxRect { x: pr.x + 1, y: pr.y + 1, w: pr.w - 2, h: pr.h - 2 }, 3, [0xD4, 0xF0, 0xFF, 0x99]);
                } else {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x00, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                }
                let tw = measure_text_px(text, TextStyle::regular(11.0));
                draw_text_shadowed(
                    buf,
                    w,
                    pr.x + (pr.w - tw) / 2,
                    pr.y + (pr.h - 11) / 2,
                    text,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x0A, 0x18, 0x99],
                    TextStyle::regular(11.0),
                    pr.x + pr.w - 4,
                );
                return;
            }
            IDC_W7_EASE_BTN => {
                if !hc {
                    let bg = if hot { [0x2C, 0x7E, 0xBE, 0xC4] } else { [0x14, 0x48, 0x7C, 0xA4] };
                    fill_rounded_rect_alpha(buf, w, h, pr, 4, bg);
                    fill_rect_alpha(buf, w, h, PxRect { x: pr.x + 2, y: pr.y + 1, w: pr.w - 4, h: pr.h / 2 }, [0xFF, 0xFF, 0xFF, 0x28]);
                    draw_rounded_rect_outline(buf, w, h, pr, 4, [0xC6, 0xEA, 0xFF, 0xAA]);
                } else {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x00, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                }
                draw_accessibility_glyph(buf, w, h, pr.x + pr.w / 2, pr.y + pr.h / 2, [0xFF, 0xFF, 0xFF, 0xFF]);
                return;
            }
            IDC_W7_POWER_BTN | IDC_W7_POWER_MENU_BTN => {
                if !hc {
                    let (top, bot) = if pressed {
                        ([0x98, 0x18, 0x10, 0xF0], [0xC8, 0x3C, 0x2C, 0xF0])
                    } else if hot {
                        ([0xF2, 0x62, 0x4E, 0xF4], [0xB8, 0x22, 0x16, 0xF4])
                    } else {
                        ([0xDC, 0x4C, 0x3A, 0xEC], [0x9A, 0x18, 0x10, 0xEC])
                    };
                    fill_rounded_rect_gradient(buf, w, h, pr, 3, top, bot);
                    fill_rect_alpha(buf, w, h, PxRect { x: pr.x + 1, y: pr.y + 1, w: pr.w - 2, h: pr.h / 2 }, [0xFF, 0xFF, 0xFF, 0x2C]);
                    draw_rounded_rect_outline(buf, w, h, pr, 3, [0xFF, 0xD0, 0xC8, 0xBB]);
                } else {
                    fill_rect_solid(buf, w, h, pr, [0x80, 0x00, 0x00, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                }
                if id == IDC_W7_POWER_BTN {
                    draw_power_glyph(buf, w, h, pr.x + 13, pr.y + pr.h / 2, 5, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_text_shadowed(
                        buf,
                        w,
                        pr.x + 23,
                        pr.y + (pr.h - 10) / 2,
                        "Shut down",
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        [0x40, 0x08, 0x04, 0xAA],
                        TextStyle::regular(10.0),
                        pr.x + pr.w - 2,
                    );
                } else {
                    // Upward/right triangle chevron on Win7 split power menu button.
                    let cx = pr.x + pr.w / 2;
                    let cy = pr.y + pr.h / 2;
                    for dy in -2i32..=2 {
                        let span = 2 - dy.abs();
                        for dx in 0..=span {
                            blend_pixel(buf, w, h, cx - 1 + dx, cy + dy, [0xFF, 0xFF, 0xFF, 0xFF]);
                        }
                    }
                }
                return;
            }
            IDC_W7_BRANDING => {
                draw_text_shadowed(
                    buf,
                    w,
                    pr.x + 4,
                    pr.y + 2,
                    text,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x0C, 0x1E, 0xB8],
                    TextStyle::bold(13.0),
                    pr.x + pr.w + 32,
                );
                return;
            }
            IDC_LOCK_CLOCK => {
                let is_win11 = self.edition == LogonEdition::Win11;
                let style_t = TextStyle::bold(if is_win11 { 38.0 } else { 36.0 });
                let tw = measure_text_px(text, style_t);
                let tx = if is_win11 {
                    pr.x + (pr.w - tw) / 2
                } else {
                    pr.x
                };
                draw_text_shadowed(
                    buf,
                    w,
                    tx,
                    pr.y + 4,
                    text,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x08, 0x18, 0xA0],
                    style_t,
                    pr.x + pr.w + 48,
                );
                return;
            }
            IDC_LOCK_DATE => {
                let is_win11 = self.edition == LogonEdition::Win11;
                let style_t = TextStyle::regular(16.0);
                let tw = measure_text_px(text, style_t);
                let tx = if is_win11 {
                    pr.x + (pr.w - tw) / 2
                } else {
                    pr.x
                };
                draw_text_shadowed(
                    buf,
                    w,
                    tx,
                    pr.y + 2,
                    text,
                    [0xEE, 0xF4, 0xFF, 0xFF],
                    [0x00, 0x08, 0x18, 0x90],
                    style_t,
                    pr.x + pr.w + 48,
                );
                return;
            }
            IDC_LOCK_SPOTLIGHT_BADGE => {
                let is_win11 = self.edition == LogonEdition::Win11;
                let radius = if is_win11 { 6 } else { 2 };
                let liked = self.spotlight_liked == Some(true);
                let bg = if hc {
                    [0x00, 0x00, 0x00, 0xFF]
                } else if liked {
                    [0x00, 0x67, 0xC0, 0xCC]
                } else if hot {
                    [0x1E, 0x2A, 0x3E, 0xCC]
                } else {
                    [0x10, 0x18, 0x28, 0xA8]
                };
                let border = if hc {
                    [0xFF, 0xFF, 0x00, 0xFF]
                } else {
                    [0xFF, 0xFF, 0xFF, 0x48]
                };
                fill_rounded_rect_alpha(buf, w, h, pr, radius, bg);
                draw_rounded_rect_outline(buf, w, h, pr, radius, border);
                let label = if liked { "Liked Spotlight" } else { text };
                let tw = measure_text_px(label, TextStyle::regular(11.0));
                draw_text_rgba32(
                    buf,
                    w,
                    pr.x + (pr.w - tw) / 2,
                    pr.y + (pr.h - 11) / 2,
                    label,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::regular(11.0),
                    pr.x + pr.w - 4,
                );
                return;
            }
            IDC_LOCK_DISMISS_HINT => {
                let is_win11 = self.edition == LogonEdition::Win11;
                let radius = if is_win11 { 8 } else { 2 };
                let bg = if hc {
                    [0x00, 0x00, 0x00, 0xFF]
                } else if hot {
                    [0xFF, 0xFF, 0xFF, 0x34]
                } else {
                    [0x10, 0x18, 0x28, 0x88]
                };
                let border = if hc { [0xFF, 0xFF, 0x00, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0x44] };
                fill_rounded_rect_alpha(buf, w, h, pr, radius, bg);
                draw_rounded_rect_outline(buf, w, h, pr, radius, border);
                let tw = measure_text_px(text, TextStyle::regular(11.0));
                draw_text_rgba32(
                    buf,
                    w,
                    pr.x + (pr.w - tw) / 2,
                    pr.y + (pr.h - 11) / 2,
                    text,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::regular(11.0),
                    pr.x + pr.w - 4,
                );
                return;
            }
            IDC_LOCK_NET_STATUS => {
                draw_wifi_glyph(
                    buf,
                    w,
                    h,
                    pr.x + 8,
                    pr.y + pr.h / 2 + 2,
                    self.network.connected,
                    self.network.airplane_mode,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                );
                draw_text_shadowed(
                    buf,
                    w,
                    pr.x + 20,
                    pr.y + 3,
                    text,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x08, 0x18, 0x99],
                    TextStyle::regular(11.0),
                    pr.x + pr.w + 16,
                );
                return;
            }
            IDC_MODERN_CRED_INPUT => {
                let is_win11 = self.edition == LogonEdition::Win11;
                let placeholder = self.credential_input.is_empty();
                if hc {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x00, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                    draw_text_rgba32(buf, w, pr.x + 6, pr.y + (pr.h - 11) / 2, text, [0xFF, 0xFF, 0xFF, 0xFF], TextStyle::regular(11.0), pr.x + pr.w - 4);
                    return;
                }
                if is_win11 {
                    // WinUI 3 frosted rounded input with #60CDFF bottom accent bar on focus.
                    fill_rounded_rect_alpha(buf, w, h, pr, 4, [0x1C, 0x22, 0x30, 0xDC]);
                    draw_rounded_rect_outline(buf, w, h, pr, 4, [0xFF, 0xFF, 0xFF, if focused { 0x66 } else { 0x38 }]);
                    let accent_col = if focused { [0x60, 0xCD, 0xFF, 0xFF] } else { [0x90, 0xA0, 0xB8, 0xAA] };
                    fill_rect_solid(buf, w, h, PxRect { x: pr.x + 3, y: pr.y + pr.h - 2, w: pr.w - 6, h: 2 }, accent_col);
                    let fg = if placeholder { [0xA8, 0xB4, 0xC8, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
                    draw_text_rgba32(buf, w, pr.x + 8, pr.y + (pr.h - 11) / 2, text, fg, TextStyle::regular(11.0), pr.x + pr.w - 6);
                } else {
                    // Win10 Fluent sharp input with crisp 2px border.
                    fill_rect_alpha(buf, w, h, pr, [0xFF, 0xFF, 0xFF, 0xEE]);
                    let border = if focused { [0x00, 0x78, 0xD7, 0xFF] } else { [0xCC, 0xD4, 0xE0, 0xFF] };
                    draw_rect_outline(buf, w, h, pr, border);
                    draw_rect_outline(buf, w, h, PxRect { x: pr.x + 1, y: pr.y + 1, w: pr.w - 2, h: pr.h - 2 }, border);
                    let fg = if placeholder { [0x66, 0x6E, 0x7A, 0xFF] } else { [0x14, 0x18, 0x20, 0xFF] };
                    draw_text_rgba32(buf, w, pr.x + 7, pr.y + (pr.h - 11) / 2, text, fg, TextStyle::regular(11.0), pr.x + pr.w - 6);
                }
                return;
            }
            IDC_MODERN_REVEAL_BTN => {
                let is_win11 = self.edition == LogonEdition::Win11;
                let radius = if is_win11 { 4 } else { 0 };
                let bg = if hc {
                    [0x00, 0x00, 0x00, 0xFF]
                } else if is_win11 {
                    if hot || self.reveal_credential { [0x32, 0x3C, 0x52, 0xE8] } else { [0x1C, 0x22, 0x30, 0xCC] }
                } else if hot || self.reveal_credential {
                    [0xE6, 0xEE, 0xF8, 0xF2]
                } else {
                    [0xF0, 0xF4, 0xFA, 0xE0]
                };
                let fg = if hc || is_win11 { [0xFF, 0xFF, 0xFF, 0xFF] } else { [0x1E, 0x26, 0x32, 0xFF] };
                fill_rounded_rect_alpha(buf, w, h, pr, radius, bg);
                draw_rounded_rect_outline(
                    buf,
                    w,
                    h,
                    pr,
                    radius,
                    if hc { [0xFF, 0xFF, 0x00, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0x44] },
                );
                draw_eye_glyph(buf, w, h, pr.x + pr.w / 2, pr.y + pr.h / 2, self.reveal_credential, fg);
                return;
            }
            IDC_MODERN_SUBMIT_BTN => {
                let is_win11 = self.edition == LogonEdition::Win11;
                let radius = if is_win11 { 4 } else { 0 };
                let bg = if hc {
                    [0x00, 0x00, 0x80, 0xFF]
                } else if is_win11 {
                    if pressed { [0x00, 0x52, 0x9C, 0xFF] } else if hot { [0x18, 0x84, 0xE0, 0xFF] } else { [0x00, 0x67, 0xC0, 0xFF] }
                } else if pressed {
                    [0x00, 0x5A, 0xA8, 0xFF]
                } else if hot {
                    [0x1A, 0x8E, 0xEC, 0xFF]
                } else {
                    [0x00, 0x78, 0xD7, 0xFF]
                };
                fill_rounded_rect_alpha(buf, w, h, pr, radius, bg);
                if hc {
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                } else {
                    draw_rounded_rect_outline(buf, w, h, pr, radius, [0xFF, 0xFF, 0xFF, 0x44]);
                }
                draw_arrow_right_glyph(buf, w, h, pr.x + pr.w / 2, pr.y + pr.h / 2, [0xFF, 0xFF, 0xFF, 0xFF]);
                return;
            }
            IDC_MODERN_FORGOT_LINK | IDC_MODERN_SIGNIN_OPTS => {
                let is_win11 = self.edition == LogonEdition::Win11;
                if hot || pressed {
                    fill_rounded_rect_alpha(buf, w, h, pr, if is_win11 { 4 } else { 0 }, [0xFF, 0xFF, 0xFF, 0x26]);
                }
                let tw = measure_text_px(text, TextStyle::regular(11.0));
                let tx = pr.x + (pr.w - tw) / 2;
                let ty = pr.y + (pr.h - 11) / 2;
                let fg = if hot && is_win11 && !hc {
                    [0x80, 0xDC, 0xFF, 0xFF]
                } else {
                    [0xEE, 0xF4, 0xFF, 0xFF]
                };
                draw_text_shadowed(buf, w, tx, ty, text, fg, [0x00, 0x08, 0x18, 0x88], TextStyle::regular(11.0), pr.x + pr.w + 16);
                if hot {
                    fill_rect_alpha(buf, w, h, PxRect { x: tx, y: ty + 12, w: tw, h: 1 }, fg);
                }
                return;
            }
            IDC_MODERN_USER_0 | IDC_MODERN_USER_1 => {
                let idx = if id == IDC_MODERN_USER_0 { 0 } else { 1 };
                let selected = self.selected_account == idx;
                let is_win11 = self.edition == LogonEdition::Win11;
                let radius = if is_win11 { 6 } else { 0 };
                let bg = if hc {
                    [0x00, 0x00, 0x00, 0xFF]
                } else if selected {
                    [0xFF, 0xFF, 0xFF, 0x30]
                } else if hot {
                    [0xFF, 0xFF, 0xFF, 0x1E]
                } else {
                    [0x08, 0x10, 0x20, 0x58]
                };
                fill_rounded_rect_alpha(buf, w, h, pr, radius, bg);
                if hc {
                    draw_rect_outline(buf, w, h, pr, if selected { [0xFF, 0xFF, 0x00, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] });
                } else if selected {
                    let bar_col = if is_win11 { [0x60, 0xCD, 0xFF, 0xFF] } else { [0x00, 0x78, 0xD7, 0xFF] };
                    fill_rect_solid(buf, w, h, PxRect { x: pr.x + 2, y: pr.y + 4, w: 3, h: pr.h - 8 }, bar_col);
                }
                let accent = self.accounts.get(idx).map(|a| a.avatar_accent).unwrap_or([0x50, 0x68, 0x90, 0xFF]);
                draw_filled_circle(buf, w, h, pr.x + 15, pr.y + pr.h / 2, 8, accent);
                draw_user_silhouette(buf, w, h, pr.x + 15, pr.y + pr.h / 2 + 1, 6, [0xFF, 0xFF, 0xFF, 0xB8]);
                draw_text_shadowed(
                    buf,
                    w,
                    pr.x + 28,
                    pr.y + (pr.h - 11) / 2,
                    text,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    [0x00, 0x08, 0x18, 0x88],
                    if selected { TextStyle::bold(11.0) } else { TextStyle::regular(11.0) },
                    pr.x + pr.w - 4,
                );
                return;
            }
            IDC_MODERN_KBD_BTN | IDC_MODERN_NET_BTN | IDC_MODERN_EASE_BTN | IDC_MODERN_POWER_BTN => {
                let is_win11 = self.edition == LogonEdition::Win11;
                let radius = if is_win11 { 4 } else { 0 };
                let active_btn = matches!(
                    (id, self.active_flyout),
                    (IDC_MODERN_KBD_BTN, ActiveFlyout::KeyboardLayout)
                        | (IDC_MODERN_NET_BTN, ActiveFlyout::Network)
                        | (IDC_MODERN_EASE_BTN, ActiveFlyout::EaseOfAccess)
                        | (IDC_MODERN_POWER_BTN, ActiveFlyout::PowerMenu)
                );
                if hc {
                    fill_rect_solid(buf, w, h, pr, [0x00, 0x00, 0x00, 0xFF]);
                    draw_rect_outline(buf, w, h, pr, [0xFF, 0xFF, 0x00, 0xFF]);
                } else if active_btn || hot || pressed {
                    fill_rounded_rect_alpha(
                        buf,
                        w,
                        h,
                        pr,
                        radius,
                        [0xFF, 0xFF, 0xFF, if active_btn || pressed { 0x3C } else { 0x24 }],
                    );
                }
                let cx = pr.x + pr.w / 2;
                let cy = pr.y + pr.h / 2;
                match id {
                    IDC_MODERN_KBD_BTN => {
                        let tw = measure_text_px(text, TextStyle::bold(10.0));
                        draw_text_shadowed(
                            buf,
                            w,
                            pr.x + (pr.w - tw) / 2,
                            pr.y + (pr.h - 10) / 2,
                            text,
                            [0xFF, 0xFF, 0xFF, 0xFF],
                            [0x00, 0x08, 0x18, 0x88],
                            TextStyle::bold(10.0),
                            pr.x + pr.w - 2,
                        );
                    }
                    IDC_MODERN_NET_BTN => {
                        draw_wifi_glyph(buf, w, h, cx, cy + 2, self.network.connected, self.network.airplane_mode, [0xFF, 0xFF, 0xFF, 0xFF]);
                    }
                    IDC_MODERN_EASE_BTN => {
                        draw_accessibility_glyph(buf, w, h, cx, cy, [0xFF, 0xFF, 0xFF, 0xFF]);
                    }
                    _ => {
                        draw_power_glyph(buf, w, h, cx, cy, 6, [0xFF, 0xFF, 0xFF, 0xFF]);
                    }
                }
                return;
            }
            IDC_W2K_STATUS | IDC_XP_STATUS | IDC_W7_STATUS | IDC_MODERN_STATUS => {
                if text.is_empty() {
                    return;
                }
                let is_err = self.last_error.is_some();
                let color = if hc {
                    if is_err { [0xFF, 0x80, 0x80, 0xFF] } else { [0xFF, 0xFF, 0x00, 0xFF] }
                } else if id == IDC_W2K_STATUS {
                    if is_err { [0xB0, 0x00, 0x00, 0xFF] } else { [0x0A, 0x24, 0x6A, 0xFF] }
                } else if is_err {
                    [0xFF, 0xB8, 0xB0, 0xFF]
                } else {
                    [0xD8, 0xEC, 0xFF, 0xFF]
                };
                draw_text_rgba32(buf, w, pr.x, pr.y + 2, text, color, TextStyle::bold(11.0), pr.x + pr.w);
                return;
            }
            _ => {}
        }

        let is_dark_surface = !hc
            && !matches!(self.edition, LogonEdition::Win2k)
            && (self.active_dialog_spec().style & DS_MODALFRAME) == 0;

        match class_name {
            "BUTTON" => {
                let kind = style & 0x0F;
                let part = match kind {
                    BS_AUTOCHECKBOX => ThemePart::CheckBox,
                    BS_GROUPBOX => ThemePart::GroupBox,
                    _ => ThemePart::Button,
                };
                draw_theme_background_rgba32(buf, w, h, era, part, state, rect, Some(text), 0);
            }
            "EDIT" => {
                draw_theme_background_rgba32(buf, w, h, era, ThemePart::Edit, state, rect, Some(text), 0);
            }
            "COMBOBOX" => {
                draw_theme_background_rgba32(buf, w, h, era, ThemePart::ComboBox, state, rect, Some(text), 0);
            }
            _ => {
                let color = if hc {
                    Some([0xFF, 0xFF, 0xFF, 0xFF])
                } else if is_dark_surface {
                    Some([0xFF, 0xFF, 0xFF, 0xFF])
                } else {
                    None
                };
                draw_theme_text_rgba32(buf, w, era, state, rect.x, rect.y + 2, text, color, rect.right());
            }
        }
    }

    fn render_flyout_overlay(&self, buf: &mut [u8], w: usize, h: usize, era: ThemeEra, hc: bool) {
        let rects = self.flyout_menu_rects();
        if rects.is_empty() {
            return;
        }
        let first = rects[0].2;
        let last = rects[rects.len() - 1].2;
        let frame = PxRect {
            x: first.x - 2,
            y: first.y - 4,
            w: first.w + 4,
            h: (last.y + last.h) - first.y + 8,
        };
        let is_modern = matches!(self.edition, LogonEdition::Win10 | LogonEdition::Win11);
        let is_win11 = self.edition == LogonEdition::Win11;
        let radius = if is_win11 { 6 } else if self.edition == LogonEdition::Win7 { 3 } else { 0 };

        // Soft elevation shadow behind flyout.
        if !hc {
            fill_rounded_rect_alpha(
                buf,
                w,
                h,
                PxRect { x: frame.x + 2, y: frame.y + 3, w: frame.w, h: frame.h },
                radius,
                [0x00, 0x00, 0x00, 0x58],
            );
        }

        let bg = if hc {
            [0x00, 0x00, 0x00, 0xFF]
        } else if is_win11 {
            [0x22, 0x28, 0x36, 0xF0]
        } else if is_modern {
            [0x1E, 0x22, 0x2C, 0xF0]
        } else {
            era.palette().window_bg
        };
        let border = if hc {
            [0xFF, 0xFF, 0x00, 0xFF]
        } else if is_win11 {
            [0xFF, 0xFF, 0xFF, 0x38]
        } else if is_modern {
            [0x50, 0x5A, 0x6C, 0xFF]
        } else {
            [0x68, 0x78, 0x8C, 0xFF]
        };

        fill_rounded_rect_alpha(buf, w, h, frame, radius, bg);
        draw_rounded_rect_outline(buf, w, h, frame, radius, border);

        for (id, label, r) in rects {
            let hot = self.hovered_control == Some(id);
            let active_item = matches!(
                (id, self.auth_method),
                (IDM_AUTH_PIN, AuthMethod::Pin)
                    | (IDM_AUTH_PASSWORD, AuthMethod::Password)
                    | (IDM_AUTH_HELLO_FACE, AuthMethod::WindowsHelloFace)
                    | (IDM_AUTH_SMARTCARD, AuthMethod::SmartCard)
            ) || (id == IDM_KBD_US && self.keyboard_layout == "ENG")
                || (id == IDM_KBD_UK && self.keyboard_layout == "EN-GB")
                || (id == IDM_KBD_DE && self.keyboard_layout == "DEU")
                || (id == IDM_KBD_JP && self.keyboard_layout == "JPN");

            if hot {
                let row_r = PxRect { x: r.x + 2, y: r.y + 1, w: r.w - 4, h: r.h - 2 };
                if is_win11 && !hc {
                    fill_rounded_rect_alpha(buf, w, h, row_r, 4, [0xFF, 0xFF, 0xFF, 0x24]);
                    fill_rect_solid(buf, w, h, PxRect { x: row_r.x + 1, y: row_r.y + 4, w: 3, h: row_r.h - 8 }, [0x60, 0xCD, 0xFF, 0xFF]);
                } else {
                    fill_rect_solid(buf, w, h, row_r, era.palette().accent);
                }
            }
            let fg = if hot || hc || is_modern {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                era.palette().control_text
            };
            if active_item {
                let chk_col = if is_win11 && !hc { [0x60, 0xCD, 0xFF, 0xFF] } else { fg };
                draw_checkmark_glyph(buf, w, h, r.x + 6, r.y + 7, chk_col);
            }
            let clean = label.replace('&', "");
            draw_text_rgba32(
                buf,
                w,
                r.x + 18,
                r.y + 5,
                &clean,
                fg,
                TextStyle::regular(11.0),
                r.x + r.w - 4,
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers (hashing, initials, RGBA32 raster primitives & vector glyphs)
// ---------------------------------------------------------------------------

pub const fn fnv1a_hash(input: &str) -> u64 {
    let bytes = input.as_bytes();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut i = 0;
    while i < bytes.len() {
        hash ^= bytes[i] as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        i += 1;
    }
    hash
}

fn account_initials(name: &str) -> String {
    let mut out = String::new();
    for part in name.split_whitespace().take(2) {
        if let Some(ch) = part.chars().next() {
            out.push(ch.to_ascii_uppercase());
        }
    }
    if out.is_empty() {
        "U".to_string()
    } else {
        out
    }
}

fn lighten_color(c: [u8; 4], delta: u8) -> [u8; 4] {
    [
        c[0].saturating_add(delta),
        c[1].saturating_add(delta),
        c[2].saturating_add(delta),
        c[3],
    ]
}

fn darken_color(c: [u8; 4], delta: u8) -> [u8; 4] {
    [
        c[0].saturating_sub(delta),
        c[1].saturating_sub(delta),
        c[2].saturating_sub(delta),
        c[3],
    ]
}

fn fill_solid(buf: &mut [u8], color: [u8; 4]) {
    for px in buf.chunks_exact_mut(4) {
        px.copy_from_slice(&color);
    }
}

fn blend_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, color: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let a = color[3] as u32;
    if a == 0 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    if a == 255 {
        buf[idx..idx + 4].copy_from_slice(&color);
    } else {
        let inv = 255 - a;
        buf[idx] = ((color[0] as u32 * a + buf[idx] as u32 * inv) / 255) as u8;
        buf[idx + 1] = ((color[1] as u32 * a + buf[idx + 1] as u32 * inv) / 255) as u8;
        buf[idx + 2] = ((color[2] as u32 * a + buf[idx + 2] as u32 * inv) / 255) as u8;
        buf[idx + 3] = 0xFF;
    }
}

fn fill_vertical_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    y0: usize,
    y1: usize,
    top: [u8; 4],
    bot: [u8; 4],
) {
    let span = y1.saturating_sub(y0).max(1);
    for y in y0..y1.min(h) {
        let t = (y - y0) as u32;
        let denom = span as u32;
        let color = [
            lerp_u8(top[0], bot[0], t, denom),
            lerp_u8(top[1], bot[1], t, denom),
            lerp_u8(top[2], bot[2], t, denom),
            0xFF,
        ];
        let row_start = y * w * 4;
        for x in 0..w {
            let idx = row_start + x * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn fill_rect_vertical_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    top: [u8; 4],
    bot: [u8; 4],
) {
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let span = (r.h.max(1)) as u32;
    for y in y0..y1 {
        let t = (y - r.y).max(0) as u32;
        let c = [
            lerp_u8(top[0], bot[0], t, span),
            lerp_u8(top[1], bot[1], t, span),
            lerp_u8(top[2], bot[2], t, span),
            lerp_u8(top[3], bot[3], t, span),
        ];
        for x in x0..x1 {
            blend_pixel(buf, w, h, x, y, c);
        }
    }
}

fn fill_rect_horizontal_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    left: [u8; 4],
    right: [u8; 4],
) {
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let span = (r.w.max(1)) as u32;
    for x in x0..x1 {
        let t = (x - r.x).max(0) as u32;
        let c = [
            lerp_u8(left[0], right[0], t, span),
            lerp_u8(left[1], right[1], t, span),
            lerp_u8(left[2], right[2], t, span),
            lerp_u8(left[3], right[3], t, span),
        ];
        for y in y0..y1 {
            blend_pixel(buf, w, h, x, y, c);
        }
    }
}

fn lerp_u8(a: u8, b: u8, num: u32, den: u32) -> u8 {
    let a = a as i32;
    let b = b as i32;
    (a + ((b - a) * (num as i32)) / (den.max(1) as i32)).clamp(0, 255) as u8
}

fn fill_rect_solid(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn fill_rect_alpha(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let a = color[3] as u32;
    if a == 255 {
        fill_rect_solid(buf, w, h, r, color);
        return;
    }
    let inv = 255 - a;
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            buf[idx] = ((color[0] as u32 * a + buf[idx] as u32 * inv) / 255) as u8;
            buf[idx + 1] = ((color[1] as u32 * a + buf[idx + 1] as u32 * inv) / 255) as u8;
            buf[idx + 2] = ((color[2] as u32 * a + buf[idx + 2] as u32 * inv) / 255) as u8;
            buf[idx + 3] = 0xFF;
        }
    }
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect_alpha(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, color);
    fill_rect_alpha(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, color);
    fill_rect_alpha(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, color);
    fill_rect_alpha(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, color);
}

fn in_rounded_rect(x: i32, y: i32, r: PxRect, rad: i32) -> bool {
    if x < r.x || y < r.y || x >= r.x + r.w || y >= r.y + r.h {
        return false;
    }
    if rad <= 0 {
        return true;
    }
    let rad = rad.min(r.w / 2).min(r.h / 2);
    let lx = r.x + rad;
    let rx = r.x + r.w - 1 - rad;
    let ty = r.y + rad;
    let by = r.y + r.h - 1 - rad;
    let cx = if x < lx { lx } else if x > rx { rx } else { return true };
    let cy = if y < ty { ty } else if y > by { by } else { return true };
    let dx = x - cx;
    let dy = y - cy;
    dx * dx + dy * dy <= rad * rad
}

fn fill_rounded_rect_alpha(buf: &mut [u8], w: usize, h: usize, r: PxRect, rad: i32, color: [u8; 4]) {
    if rad <= 0 {
        fill_rect_alpha(buf, w, h, r, color);
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            if in_rounded_rect(x, y, r, rad) {
                blend_pixel(buf, w, h, x, y, color);
            }
        }
    }
}

fn fill_rounded_rect_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    rad: i32,
    top: [u8; 4],
    bot: [u8; 4],
) {
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let span = r.h.max(1) as u32;
    for y in y0..y1 {
        let t = (y - r.y).max(0) as u32;
        let c = [
            lerp_u8(top[0], bot[0], t, span),
            lerp_u8(top[1], bot[1], t, span),
            lerp_u8(top[2], bot[2], t, span),
            lerp_u8(top[3], bot[3], t, span),
        ];
        for x in x0..x1 {
            if in_rounded_rect(x, y, r, rad) {
                blend_pixel(buf, w, h, x, y, c);
            }
        }
    }
}

fn draw_rounded_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, rad: i32, color: [u8; 4]) {
    if rad <= 0 {
        draw_rect_outline(buf, w, h, r, color);
        return;
    }
    let inner = PxRect {
        x: r.x + 1,
        y: r.y + 1,
        w: (r.w - 2).max(0),
        h: (r.h - 2).max(0),
    };
    let inner_rad = (rad - 1).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            if in_rounded_rect(x, y, r, rad) && !in_rounded_rect(x, y, inner, inner_rad) {
                blend_pixel(buf, w, h, x, y, color);
            }
        }
    }
}

fn draw_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, sunken: bool) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    let (tl_outer, tl_inner, br_inner, br_outer) = if sunken {
        (
            [0x80, 0x80, 0x80, 0xFF],
            [0x40, 0x40, 0x40, 0xFF],
            [0xD4, 0xD0, 0xC8, 0xFF],
            [0xFF, 0xFF, 0xFF, 0xFF],
        )
    } else {
        (
            [0xD4, 0xD0, 0xC8, 0xFF],
            [0xFF, 0xFF, 0xFF, 0xFF],
            [0x80, 0x80, 0x80, 0xFF],
            [0x40, 0x40, 0x40, 0xFF],
        )
    };
    // Outer top/left.
    fill_rect_solid(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w - 1, h: 1 }, tl_outer);
    fill_rect_solid(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h - 1 }, tl_outer);
    // Outer bottom/right.
    fill_rect_solid(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, br_outer);
    fill_rect_solid(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, br_outer);
    // Inner top/left.
    fill_rect_solid(buf, w, h, PxRect { x: r.x + 1, y: r.y + 1, w: r.w - 3, h: 1 }, tl_inner);
    fill_rect_solid(buf, w, h, PxRect { x: r.x + 1, y: r.y + 1, w: 1, h: r.h - 3 }, tl_inner);
    // Inner bottom/right.
    fill_rect_solid(buf, w, h, PxRect { x: r.x + 1, y: r.y + r.h - 2, w: r.w - 2, h: 1 }, br_inner);
    fill_rect_solid(buf, w, h, PxRect { x: r.x + r.w - 2, y: r.y + 1, w: 1, h: r.h - 2 }, br_inner);
}

#[allow(clippy::too_many_arguments)]
fn draw_text_shadowed(
    buf: &mut [u8],
    w: usize,
    x: i32,
    y: i32,
    text: &str,
    fg: [u8; 4],
    shadow: [u8; 4],
    style: TextStyle,
    max_x: i32,
) {
    draw_text_rgba32(buf, w, x + 1, y + 1, text, shadow, style, max_x + 1);
    draw_text_rgba32(buf, w, x, y, text, fg, style, max_x);
}

fn draw_filled_circle(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, radius: i32, color: [u8; 4]) {
    let r2 = radius * radius;
    let y0 = (cy - radius).max(0);
    let y1 = (cy + radius).min(h as i32 - 1);
    let x0 = (cx - radius).max(0);
    let x1 = (cx + radius).min(w as i32 - 1);
    for y in y0..=y1 {
        let dy = y - cy;
        for x in x0..=x1 {
            let dx = x - cx;
            if dx * dx + dy * dy <= r2 {
                blend_pixel(buf, w, h, x, y, color);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_radial_glow(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    rx: i32,
    ry: i32,
    color: [u8; 4],
) {
    let rx = rx.max(1);
    let ry = ry.max(1);
    let y0 = (cy - ry).max(0);
    let y1 = (cy + ry).min(h as i32 - 1);
    let x0 = (cx - rx).max(0);
    let x1 = (cx + rx).min(w as i32 - 1);
    let max_a = color[3] as i64;
    let rx2 = (rx as i64) * (rx as i64);
    let ry2 = (ry as i64) * (ry as i64);
    for y in y0..=y1 {
        let dy = (y - cy) as i64;
        let dy_term = (dy * dy * 1024) / ry2;
        if dy_term >= 1024 {
            continue;
        }
        for x in x0..=x1 {
            let dx = (x - cx) as i64;
            let dist_sq = dy_term + (dx * dx * 1024) / rx2;
            if dist_sq < 1024 {
                let falloff = 1024 - dist_sq;
                let alpha = ((max_a * falloff * falloff) / (1024 * 1024)) as u8;
                if alpha > 0 {
                    blend_pixel(buf, w, h, x, y, [color[0], color[1], color[2], alpha]);
                }
            }
        }
    }
}

fn draw_xp_glow_divider_h(
    buf: &mut [u8],
    w: usize,
    h: usize,
    y: i32,
    edge: [u8; 4],
    peak: [u8; 4],
) {
    let half = (w / 2).max(1) as u32;
    for x in 0..w {
        let dist = (x as i32 - (w as i32) / 2).unsigned_abs();
        let t = half.saturating_sub(dist);
        let c = [
            lerp_u8(edge[0], peak[0], t, half),
            lerp_u8(edge[1], peak[1], t, half),
            lerp_u8(edge[2], peak[2], t, half),
            0xFF,
        ];
        blend_pixel(buf, w, h, x as i32, y, c);
        blend_pixel(buf, w, h, x as i32, y + 1, darken_color(c, 28));
    }
}

fn draw_windows_flag_4pane(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, size: i32) {
    let half = (size / 2).max(4);
    let gap = 2;
    let panes = [
        (0, 0, [0xF2, 0x50, 0x22, 0xFF]),
        (half + gap, -1, [0x7F, 0xBA, 0x00, 0xFF]),
        (-1, half + gap, [0x00, 0xA4, 0xEF, 0xFF]),
        (half + gap - 1, half + gap - 1, [0xFF, 0xB9, 0x00, 0xFF]),
    ];
    for (px, py, col) in panes {
        for dy in 0..half {
            let wave = if dy < half / 2 { 0 } else { 1 };
            for dx in 0..half {
                let shear = (dx / 3) - 1;
                blend_pixel(buf, w, h, x + px + dx - wave, y + py + dy - shear, col);
            }
        }
    }
}

fn draw_win7_aurora(buf: &mut [u8], w: usize, h: usize) {
    // Rich Aero sapphire-to-teal base gradient.
    fill_vertical_gradient(buf, w, h, 0, h, [0x06, 0x28, 0x56, 0xFF], [0x0E, 0x5C, 0x94, 0xFF]);
    // Soft luminous aurora glows across upper-right and mid-left.
    draw_radial_glow(buf, w, h, (w * 3 / 4) as i32, (h / 4) as i32, (w / 2) as i32, (h / 3) as i32, [0x38, 0xC4, 0xF8, 0x70]);
    draw_radial_glow(buf, w, h, (w / 4) as i32, (h * 2 / 3) as i32, (w / 2) as i32, (h / 3) as i32, [0x22, 0xA8, 0xC8, 0x58]);
    // Subtle curved diagonal aurora ribbon sweep.
    for x in 0..w {
        let xf = x as i32;
        let curve_y = (h as i32 * 38) / 100 + ((xf * 18) / (w.max(1) as i32)) - ((xf * xf * 22) / ((w * w).max(1) as i32));
        for dy in -18i32..=18 {
            let alpha = (34 - (dy.abs() * 34) / 19).max(0) as u8;
            blend_pixel(buf, w, h, xf, curve_y + dy, [0x90, 0xEC, 0xFF, alpha]);
        }
    }
}

fn draw_win7_aero_orb(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, r: i32) {
    // Luminous cyan Aero outer glow.
    draw_radial_glow(buf, w, h, cx, cy, r + 6, r + 6, [0x78, 0xE0, 0xFF, 0xAA]);
    draw_filled_circle(buf, w, h, cx, cy, r + 1, [0xD0, 0xF4, 0xFF, 0xDD]);
    draw_filled_circle(buf, w, h, cx, cy, r, [0x10, 0x42, 0x78, 0xFF]);
    // 4-color glowing Windows flag panes inside the orb.
    let q = (r / 2).max(3);
    fill_rect_solid(buf, w, h, PxRect { x: cx - q, y: cy - q, w: q - 1, h: q - 1 }, [0xF2, 0x50, 0x22, 0xFF]);
    fill_rect_solid(buf, w, h, PxRect { x: cx + 1, y: cy - q, w: q - 1, h: q - 1 }, [0x7F, 0xBA, 0x00, 0xFF]);
    fill_rect_solid(buf, w, h, PxRect { x: cx - q, y: cy + 1, w: q - 1, h: q - 1 }, [0x00, 0xA4, 0xEF, 0xFF]);
    fill_rect_solid(buf, w, h, PxRect { x: cx + 1, y: cy + 1, w: q - 1, h: q - 1 }, [0xFF, 0xB9, 0x00, 0xFF]);
    // Top glass crescent specular sheen.
    draw_radial_glow(buf, w, h, cx, cy - r / 2, r - 2, (r / 2).max(2), [0xFF, 0xFF, 0xFF, 0x90]);
}

fn draw_spotlight_mountains(buf: &mut [u8], w: usize, h: usize, dimmed: bool) {
    let (sky_top, sky_bot, ridge_far, ridge_near) = if dimmed {
        (
            [0x0A, 0x24, 0x44, 0xFF],
            [0x1C, 0x4E, 0x72, 0xFF],
            [0x12, 0x30, 0x50, 0xFF],
            [0x0A, 0x1D, 0x34, 0xFF],
        )
    } else {
        (
            [0x0E, 0x34, 0x64, 0xFF],
            [0x2C, 0x76, 0xA4, 0xFF],
            [0x1A, 0x44, 0x6C, 0xFF],
            [0x0E, 0x28, 0x46, 0xFF],
        )
    };
    fill_vertical_gradient(buf, w, h, 0, h, sky_top, sky_bot);
    // Warm dawn mist glow near the alpine horizon.
    draw_radial_glow(
        buf,
        w,
        h,
        (w * 2 / 3) as i32,
        (h * 56 / 100) as i32,
        (w / 2) as i32,
        (h / 4) as i32,
        [0x88, 0xC8, 0xE8, if dimmed { 0x38 } else { 0x74 }],
    );
    // Distant alpine ridge silhouette.
    let base_far = (h * 62 / 100) as i32;
    let base_near = (h * 74 / 100) as i32;
    let wi = w.max(1) as i32;
    for x in 0..w {
        let xi = x as i32;
        let peak1 = (xi - wi / 4).abs();
        let peak2 = (xi - (wi * 3) / 4).abs();
        let far_y = base_far - ((wi / 7 - peak1 / 2).max(0) * (h as i32)) / (wi * 2).max(1)
            - ((wi / 6 - peak2 / 2).max(0) * (h as i32)) / (wi * 2).max(1);
        for y in far_y.max(0)..(h as i32) {
            blend_pixel(buf, w, h, xi, y, ridge_far);
        }
        let peak3 = (xi - (wi * 55) / 100).abs();
        let near_y = base_near - ((wi / 5 - peak3 / 2).max(0) * (h as i32)) / (wi * 2).max(1);
        for y in near_y.max(0)..(h as i32) {
            blend_pixel(buf, w, h, xi, y, ridge_near);
        }
    }
    if dimmed {
        // Subtle Win10 acrylic sign-in dark frost overlay.
        fill_rect_alpha(buf, w, h, PxRect { x: 0, y: 0, w: w as i32, h: h as i32 }, [0x06, 0x10, 0x1E, 0x58]);
    }
}

fn draw_win11_bloom(buf: &mut [u8], w: usize, h: usize, dimmed: bool) {
    let (top, bot) = if dimmed {
        ([0x07, 0x12, 0x2C, 0xFF], [0x0F, 0x2B, 0x5C, 0xFF])
    } else {
        ([0x08, 0x18, 0x3E, 0xFF], [0x14, 0x3E, 0x8A, 0xFF])
    };
    fill_vertical_gradient(buf, w, h, 0, h, top, bot);
    let cx = (w / 2) as i32;
    let cy = (h / 2) as i32;
    let scale = if dimmed { 75 } else { 100 };
    // Layered translucent Windows 11 Bloom petals with smooth radial falloff.
    draw_radial_glow(
        buf,
        w,
        h,
        cx - (w as i32) / 10,
        cy + (h as i32) / 14,
        (w as i32) / 3,
        (h as i32) / 3,
        [0x1E, 0x6C, 0xE8, ((0x90 * scale) / 100) as u8],
    );
    draw_radial_glow(
        buf,
        w,
        h,
        cx + (w as i32) / 10,
        cy - (h as i32) / 16,
        (w as i32) / 4,
        (h as i32) / 3,
        [0x48, 0xB8, 0xFF, ((0x84 * scale) / 100) as u8],
    );
    draw_radial_glow(
        buf,
        w,
        h,
        cx + (w as i32) / 18,
        cy + (h as i32) / 12,
        (w as i32) / 5,
        (h as i32) / 4,
        [0x6C, 0x7A, 0xF8, ((0x64 * scale) / 100) as u8],
    );
    draw_radial_glow(
        buf,
        w,
        h,
        cx,
        cy,
        (w as i32) / 7,
        (h as i32) / 7,
        [0xA0, 0xE8, 0xFF, ((0x58 * scale) / 100) as u8],
    );
    if dimmed {
        fill_rect_alpha(buf, w, h, PxRect { x: 0, y: 0, w: w as i32, h: h as i32 }, [0x08, 0x0E, 0x1C, 0x54]);
    }
}

fn draw_cad_keys_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let keys = [(0, 0, "C"), (11, 2, "A"), (22, 0, "D")];
    for (dx, dy, lbl) in keys {
        let r = PxRect { x: x + dx, y: y + dy, w: 12, h: 12 };
        fill_rect_solid(buf, w, h, r, [0xE8, 0xE4, 0xDC, 0xFF]);
        draw_bevel_3d(buf, w, h, r, false);
        draw_text_rgba32(buf, w, r.x + 3, r.y + 2, lbl, [0x0A, 0x24, 0x6A, 0xFF], TextStyle::bold(8.0), r.x + r.w);
    }
}

fn draw_computer_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let monitor = PxRect { x, y, w: 28, h: 22 };
    fill_rect_solid(buf, w, h, monitor, [0xD4, 0xD0, 0xC8, 0xFF]);
    draw_bevel_3d(buf, w, h, monitor, false);
    fill_rect_solid(buf, w, h, PxRect { x: x + 4, y: y + 4, w: 20, h: 14 }, [0x1C, 0x5C, 0x98, 0xFF]);
    fill_rect_solid(buf, w, h, PxRect { x: x + 10, y: y + 22, w: 8, h: 3 }, [0x80, 0x80, 0x80, 0xFF]);
    fill_rect_solid(buf, w, h, PxRect { x: x + 5, y: y + 25, w: 18, h: 3 }, [0xD4, 0xD0, 0xC8, 0xFF]);
    draw_rect_outline(buf, w, h, PxRect { x: x + 5, y: y + 25, w: 18, h: 3 }, [0x40, 0x40, 0x40, 0xFF]);
}

fn draw_close_x_glyph(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, color: [u8; 4]) {
    for d in -3..=3 {
        blend_pixel(buf, w, h, cx + d, cy + d, color);
        blend_pixel(buf, w, h, cx + d, cy - d, color);
    }
}

fn draw_arrow_right_glyph(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, color: [u8; 4]) {
    for dx in -4..=3 {
        blend_pixel(buf, w, h, cx + dx, cy, color);
        blend_pixel(buf, w, h, cx + dx, cy - 1, color);
    }
    for step in 0..=3 {
        blend_pixel(buf, w, h, cx + 4 - step, cy - step, color);
        blend_pixel(buf, w, h, cx + 4 - step, cy + step, color);
        blend_pixel(buf, w, h, cx + 3 - step, cy - step, color);
        blend_pixel(buf, w, h, cx + 3 - step, cy + step, color);
    }
}

fn draw_power_glyph(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, r: i32, color: [u8; 4]) {
    let r_out = r * r;
    let r_in = (r - 2).max(1) * (r - 2).max(1);
    for dy in -r..=r {
        for dx in -r..=r {
            let d2 = dx * dx + dy * dy;
            if d2 <= r_out && d2 >= r_in && !(dy < -1 && dx.abs() <= 1) {
                blend_pixel(buf, w, h, cx + dx, cy + dy, color);
            }
        }
    }
    for dy in -(r + 1)..=0 {
        blend_pixel(buf, w, h, cx, cy + dy, color);
    }
}

fn draw_moon_glyph(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, color: [u8; 4]) {
    let r = 6;
    for dy in -r..=r {
        for dx in -r..=r {
            let in_main = dx * dx + dy * dy <= r * r;
            let in_cut = (dx - 3) * (dx - 3) + (dy + 1) * (dy + 1) <= (r - 1) * (r - 1);
            if in_main && !in_cut {
                blend_pixel(buf, w, h, cx + dx, cy + dy, color);
            }
        }
    }
}

fn draw_restart_glyph(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, color: [u8; 4]) {
    let r = 6;
    let r_out = r * r;
    let r_in = (r - 2) * (r - 2);
    for dy in -r..=r {
        for dx in -r..=r {
            let d2 = dx * dx + dy * dy;
            if d2 <= r_out && d2 >= r_in && !(dx > 1 && dy < 0) {
                blend_pixel(buf, w, h, cx + dx, cy + dy, color);
            }
        }
    }
    // Arrowhead at top-right.
    for d in 0..=3 {
        blend_pixel(buf, w, h, cx + 2 + d, cy - 4 + d, color);
        blend_pixel(buf, w, h, cx + 2, cy - 4 + d, color);
    }
}

fn draw_eye_glyph(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, open: bool, color: [u8; 4]) {
    for dx in -5..=5 {
        let curve = (25 - dx * dx).max(0) / 8;
        blend_pixel(buf, w, h, cx + dx, cy - curve, color);
        blend_pixel(buf, w, h, cx + dx, cy + curve, color);
    }
    draw_filled_circle(buf, w, h, cx, cy, if open { 2 } else { 1 }, color);
}

fn draw_wifi_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    connected: bool,
    airplane: bool,
    color: [u8; 4],
) {
    if airplane {
        for d in -4..=4 {
            blend_pixel(buf, w, h, cx + d, cy - 2, color);
            blend_pixel(buf, w, h, cx, cy - 2 + d, color);
        }
        return;
    }
    draw_filled_circle(buf, w, h, cx, cy + 2, 1, color);
    for r in [4i32, 7] {
        for dx in -r..=r {
            for dy in -r..=0 {
                let d2 = dx * dx + dy * dy;
                if d2 <= r * r && d2 >= (r - 1) * (r - 1) && dx.abs() <= -dy + 1 {
                    blend_pixel(buf, w, h, cx + dx, cy + 2 + dy, color);
                }
            }
        }
    }
    if !connected {
        for d in -4..=4 {
            blend_pixel(buf, w, h, cx + d, cy - 2 + d, [0xFF, 0x60, 0x60, 0xFF]);
        }
    }
}

fn draw_accessibility_glyph(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, color: [u8; 4]) {
    // Head dot.
    draw_filled_circle(buf, w, h, cx, cy - 4, 1, color);
    // Outstretched arms.
    for dx in -4..=4 {
        blend_pixel(buf, w, h, cx + dx, cy - 1, color);
    }
    // Torso and legs.
    for dy in -1..=2 {
        blend_pixel(buf, w, h, cx, cy + dy, color);
    }
    for d in 1..=3 {
        blend_pixel(buf, w, h, cx - d, cy + 2 + d, color);
        blend_pixel(buf, w, h, cx + d, cy + 2 + d, color);
    }
}

fn draw_checkmark_glyph(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, color: [u8; 4]) {
    for d in 0..=2 {
        blend_pixel(buf, w, h, x + d, y + 3 + d, color);
    }
    for d in 0..=4 {
        blend_pixel(buf, w, h, x + 2 + d, y + 5 - d, color);
    }
}

fn draw_user_silhouette(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, radius: i32, color: [u8; 4]) {
    let head_r = (radius / 3).max(2);
    draw_filled_circle(buf, w, h, cx, cy - head_r, head_r, color);
    let sh_r = (radius * 2 / 3).max(4);
    let y0 = cy;
    let y1 = (cy + radius - 2).min(h as i32 - 1);
    for y in y0..=y1 {
        let dy = y - (cy + sh_r);
        for x in (cx - sh_r)..=(cx + sh_r) {
            let dx = x - cx;
            if dx * dx + dy * dy <= sh_r * sh_r {
                blend_pixel(buf, w, h, x, y, color);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel_at(fb: &[u8], w: usize, x: usize, y: usize) -> [u8; 4] {
        let idx = (y * w + x) * 4;
        [fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]]
    }

    #[test]
    fn dialog_and_menu_tables_are_well_formed() {
        assert_eq!(ALL_DIALOGS.len(), 13);
        assert_eq!(ALL_MENUS.len(), 5);
        for dlg in ALL_DIALOGS {
            assert!(dlg.cx > 0 && dlg.cy > 0);
            assert!(!dlg.controls.is_empty());
        }
        for (_, items) in ALL_MENUS {
            assert!(!items.is_empty());
        }
    }

    #[test]
    fn win2k_ctrl_alt_del_to_sign_in_and_security_flow() {
        let mut ui = LogonUiRecomp::new(LogonEdition::Win2k);
        assert_eq!(ui.screen, LogonScreen::CtrlAltDel);
        assert_eq!(ui.tree.dialog_res_id, IDD_WIN2K_CAD);

        // Send Ctrl+Alt+Del via accelerator dispatch.
        assert!(ui.dispatch_key(VK_DELETE, true, true, false));
        assert_eq!(ui.screen, LogonScreen::CredentialPrompt);
        assert_eq!(ui.tree.dialog_res_id, IDD_WIN2K_LOGON);
        assert_eq!(ui.tree.get_dlg_item_text(IDC_W2K_USERNAME), Some(DEFAULT_USER_NAME));

        // Collapse and re-expand Options>>.
        assert!(ui.win2k_options_expanded);
        assert!(ui.dispatch_command(IDC_W2K_OPTIONS));
        assert!(!ui.win2k_options_expanded);
        assert!(!ui.tree.children.iter().find(|c| c.control_id == IDC_W2K_DOMAIN).unwrap().visible);
        assert!(ui.dispatch_command(IDC_W2K_OPTIONS));
        assert!(ui.win2k_options_expanded);

        // Wrong password fails.
        for ch in "wrong".chars() {
            ui.type_char(ch);
        }
        assert!(!ui.submit_credentials());
        assert!(ui.last_error.is_some());

        // Correct password authenticates Darcy Reed.
        for ch in "vibeos".chars() {
            ui.type_char(ch);
        }
        assert!(ui.submit_credentials());
        assert_eq!(ui.screen, LogonScreen::SigningIn);
        assert!(ui.complete_sign_in());
        assert_eq!(ui.screen, LogonScreen::SignedIn);

        // Ctrl+Alt+Del while signed in opens Windows Security dialog.
        ui.trigger_ctrl_alt_del();
        assert_eq!(ui.screen, LogonScreen::WindowsSecurity);
        assert_eq!(ui.tree.dialog_res_id, IDD_WIN2K_SECURITY);
    }

    #[test]
    fn winxp_welcome_user_tile_hint_and_turnoff_modal() {
        let mut ui = LogonUiRecomp::new(LogonEdition::WinXp);
        assert_eq!(ui.screen, LogonScreen::UserSelect);
        assert_eq!(ui.tree.dialog_res_id, IDD_XP_WELCOME);

        // Select Darcy Reed tile.
        assert!(ui.dispatch_command(IDC_XP_USER_TILE_0));
        assert_eq!(ui.screen, LogonScreen::CredentialPrompt);

        // Request password hint via F1.
        assert!(ui.dispatch_key(VK_F1, false, false, false));
        assert!(ui.status_message.contains(DEFAULT_PASSWORD_HINT));

        // Open Turn Off modal and trigger Restart.
        assert!(ui.dispatch_command(IDC_XP_TURNOFF_BTN));
        assert_eq!(ui.active_flyout, ActiveFlyout::TurnOffModal);
        assert_eq!(ui.tree.dialog_res_id, IDD_XP_TURNOFF);
        assert!(ui.dispatch_command(IDC_XP_TO_RESTART));
        assert_eq!(ui.screen, LogonScreen::PowerAction(PowerActionKind::Restart));
    }

    #[test]
    fn win7_aero_switch_user_and_power_flyout() {
        let mut ui = LogonUiRecomp::new(LogonEdition::Win7);
        assert_eq!(ui.screen, LogonScreen::CredentialPrompt);
        assert_eq!(ui.tree.dialog_res_id, IDD_WIN7_AERO_LOGON);
        assert_eq!(ui.current_account().username, DEFAULT_USER_NAME);

        // Switch user cycles to Guest (passwordless).
        assert!(ui.dispatch_command(IDC_W7_SWITCH_USER));
        assert_eq!(ui.current_account().username, "Guest");
        assert!(ui.submit_credentials());
        assert_eq!(ui.screen, LogonScreen::SigningIn);

        // Open power menu flyout and verify hit-testable menu rects.
        ui.lock_workstation();
        assert!(ui.dispatch_command(IDC_W7_POWER_MENU_BTN));
        assert_eq!(ui.active_flyout, ActiveFlyout::PowerMenu);
        let rects = ui.flyout_menu_rects();
        assert_eq!(rects.len(), 7);
        let (sleep_id, _, sleep_rect) = rects.iter().find(|(id, _, _)| *id == IDM_POWER_SLEEP).unwrap();
        assert_eq!(ui.hit_test(sleep_rect.x + 4, sleep_rect.y + 4), Some(*sleep_id));
    }

    #[test]
    fn win10_and_win11_spotlight_lock_pin_and_password_switch() {
        for edition in [LogonEdition::Win10, LogonEdition::Win11] {
            let mut ui = LogonUiRecomp::new(edition);
            assert_eq!(ui.screen, LogonScreen::LockCurtain);
            assert_eq!(ui.auth_method, AuthMethod::Pin);

            // Space dismisses lock curtain to Sign-in.
            assert!(ui.dispatch_key(VK_SPACE, false, false, false));
            assert_eq!(ui.screen, LogonScreen::CredentialPrompt);

            // PIN rejects non-digits.
            ui.type_char('a');
            assert!(ui.credential_input.is_empty());
            assert!(ui.last_error.is_some());

            // Reveal toggle shows/hides PIN.
            for ch in "2026".chars() {
                ui.type_char(ch);
            }
            assert_eq!(ui.displayed_credential(), "****");
            ui.toggle_reveal_credential();
            assert_eq!(ui.displayed_credential(), "2026");

            // Valid PIN signs Darcy Reed in.
            assert!(ui.submit_credentials());
            assert_eq!(ui.screen, LogonScreen::SigningIn);
            assert!(ui.complete_sign_in());
            assert_eq!(ui.screen, LogonScreen::SignedIn);

            // Lock and switch sign-in option to Password.
            ui.lock_workstation();
            ui.dismiss_lock_curtain();
            assert!(ui.dispatch_command(IDM_AUTH_PASSWORD));
            assert_eq!(ui.auth_method, AuthMethod::Password);
            for ch in "vibeos".chars() {
                ui.type_char(ch);
            }
            assert!(ui.submit_credentials());
        }
    }

    #[test]
    fn account_lockout_and_password_change() {
        let mut ui = LogonUiRecomp::new(LogonEdition::Win7);
        for _ in 0..MAX_FAILED_ATTEMPTS {
            for ch in "bad".chars() {
                ui.type_char(ch);
            }
            assert!(!ui.submit_credentials());
        }
        assert!(ui.current_account().locked_out);

        // Fresh instance tests password change.
        let mut ui2 = LogonUiRecomp::new(LogonEdition::Win2k);
        assert!(ui2.change_password("wrong", "newpw", "newpw").is_err());
        assert!(ui2.change_password("vibeos", "newpw", "mismatch").is_err());
        assert!(ui2.change_password("vibeos", "newpw123", "newpw123").is_ok());
        ui2.trigger_ctrl_alt_del();
        for ch in "newpw123".chars() {
            ui2.type_char(ch);
        }
        assert!(ui2.submit_credentials());
    }

    #[test]
    fn layout_geometry_hit_testing_and_mouse_click() {
        let mut ui = LogonUiRecomp::with_viewport(LogonEdition::Win2k, 800, 600);
        let btn_rect = ui.control_viewport_rect(IDC_W2K_CAD_TRIGGER).unwrap();
        let cx = btn_rect.x + btn_rect.w / 2;
        let cy = btn_rect.y + btn_rect.h / 2;

        assert_eq!(ui.hit_test(cx, cy), Some(IDC_W2K_CAD_TRIGGER));
        assert_eq!(ui.mouse_move(cx, cy), Some(IDC_W2K_CAD_TRIGGER));
        assert_eq!(ui.mouse_down(cx, cy), Some(IDC_W2K_CAD_TRIGGER));
        assert_eq!(ui.mouse_up(cx, cy), Some(IDC_W2K_CAD_TRIGGER));
        assert_eq!(ui.screen, LogonScreen::CredentialPrompt);
    }

    #[test]
    fn ease_of_access_and_high_contrast_toggles() {
        let mut ui = LogonUiRecomp::new(LogonEdition::Win11);
        ui.dismiss_lock_curtain();
        assert!(ui.dispatch_command(IDC_MODERN_EASE_BTN));
        assert_eq!(ui.active_flyout, ActiveFlyout::EaseOfAccess);
        assert_eq!(ui.tree.dialog_res_id, IDD_EASE_OF_ACCESS);

        assert!(ui.dispatch_command(IDC_EOA_HIGH_CONTRAST));
        assert!(ui.dispatch_command(IDC_EOA_NARRATOR));
        assert!(ui.accessibility.high_contrast);
        assert!(ui.accessibility.narrator);

        let fb = ui.render_rgba32(640, 400);
        assert_eq!(fb.len(), 640 * 400 * 4);
        // High contrast background corner pixel is pure black.
        assert_eq!(&fb[0..4], &[0x00, 0x00, 0x00, 0xFF]);
    }

    #[test]
    fn renders_all_five_editions_with_distinct_frames() {
        let mut frames = Vec::new();
        for edition in LogonEdition::ALL {
            let mut ui = LogonUiRecomp::with_viewport(edition, 640, 400);
            let fb = ui.render_rgba32(640, 400);
            assert_eq!(fb.len(), 640 * 400 * 4);
            // Verify opaque output and non-uniform pixels.
            assert_eq!(fb[3], 0xFF);
            assert!(fb.chunks_exact(4).any(|px| px != &fb[0..4]));
            frames.push(fb);

            // Also render Sign-in screen if started on a curtain/CAD screen.
            if matches!(ui.screen, LogonScreen::LockCurtain | LogonScreen::CtrlAltDel) {
                ui.trigger_ctrl_alt_del();
                let fb2 = ui.render_rgba32(640, 400);
                assert_eq!(fb2.len(), 640 * 400 * 4);
                assert_ne!(fb2, *frames.last().unwrap());
            }
        }
        // Every edition must produce a visually distinct framebuffer.
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(frames[i], frames[j], "editions {} and {} rendered identically", i, j);
            }
        }
    }

    #[test]
    fn win2k_chrome_renders_classic_teal_gradient_titlebar_and_bevel() {
        let ui = LogonUiRecomp::with_viewport(LogonEdition::Win2k, 800, 500);
        let fb = ui.render_rgba32(800, 500);
        // Classic Windows 2000 desktop teal-blue (#3A6EA5) at corner.
        assert_eq!(pixel_at(&fb, 800, 4, 4), [0x3A, 0x6E, 0xA5, 0xFF]);
        let (ox, oy) = ui.dialog_origin();
        // Title bar gradient transitions from deep navy on left to light sky blue on right.
        let left_cap = pixel_at(&fb, 800, (ox + 2) as usize, (oy - 14) as usize);
        let right_cap = pixel_at(&fb, 800, (ox + ui.tree.client_size.w - 30) as usize, (oy - 14) as usize);
        assert!(right_cap[2] > left_cap[2], "expected Win2K titlebar gradient");
        // Outer bottom-right bevel shadow is dark gray (#404040).
        let br = pixel_at(
            &fb,
            800,
            (ox + ui.tree.client_size.w + 3) as usize,
            (oy + ui.tree.client_size.h + 3) as usize,
        );
        assert_eq!(br, [0x40, 0x40, 0x40, 0xFF]);
    }

    #[test]
    fn winxp_welcome_and_turnoff_modal_render_luna_palette_and_glossy_buttons() {
        let mut ui = LogonUiRecomp::with_viewport(LogonEdition::WinXp, 800, 500);
        let fb = ui.render_rgba32(800, 500);
        // Top Luna bar is authentic royal blue #00309C.
        assert_eq!(pixel_at(&fb, 800, 10, 10), [0x00, 0x30, 0x9C, 0xFF]);
        // Green submit arrow button has dominant green channel.
        let submit_r = ui.control_viewport_rect(IDC_XP_SUBMIT_ARROW).unwrap();
        let submit_px = pixel_at(&fb, 800, (submit_r.x + 3) as usize, (submit_r.y + 3) as usize);
        assert!(submit_px[1] > submit_px[0] && submit_px[1] > submit_px[2]);

        // Turn Off modal renders distinct amber/red/green button icons.
        assert!(ui.dispatch_command(IDC_XP_TURNOFF_BTN));
        let fb_modal = ui.render_rgba32(800, 500);
        assert_ne!(fb_modal, fb);
        let turnoff_r = ui.control_viewport_rect(IDC_XP_TO_TURNOFF).unwrap();
        let red_px = pixel_at(&fb_modal, 800, (turnoff_r.x + turnoff_r.w / 2) as usize, (turnoff_r.y + 5) as usize);
        assert!(red_px[0] > red_px[2], "expected red Turn Off icon on XP modal");
    }

    #[test]
    fn win7_aero_renders_aurora_orb_and_crimson_shutdown_split_button() {
        let ui = LogonUiRecomp::with_viewport(LogonEdition::Win7, 800, 500);
        let fb = ui.render_rgba32(800, 500);
        // Shut down button is glossy Aero crimson (red > blue).
        let pwr_r = ui.control_viewport_rect(IDC_W7_POWER_BTN).unwrap();
        let pwr_px = pixel_at(&fb, 800, (pwr_r.x + 4) as usize, (pwr_r.y + 4) as usize);
        assert!(pwr_px[0] > pwr_px[2], "expected crimson Win7 Shut down button");
        // Aero orb next to branding renders non-background glowing pixels.
        let brand_r = ui.control_viewport_rect(IDC_W7_BRANDING).unwrap();
        let orb_px = pixel_at(&fb, 800, (brand_r.x - 16) as usize, (brand_r.y + brand_r.h / 2) as usize);
        assert_ne!(orb_px, pixel_at(&fb, 800, 4, 4));
    }

    #[test]
    fn win10_and_win11_signin_render_accent_controls_caps_lock_and_flyout() {
        for edition in [LogonEdition::Win10, LogonEdition::Win11] {
            let mut ui = LogonUiRecomp::with_viewport(edition, 800, 500);
            let lock_fb = ui.render_rgba32(800, 500);
            ui.dismiss_lock_curtain();
            let signin_fb = ui.render_rgba32(800, 500);
            assert_ne!(lock_fb, signin_fb);

            // Submit button has authentic blue Fluent/WinUI3 accent (blue > red).
            let sub_r = ui.control_viewport_rect(IDC_MODERN_SUBMIT_BTN).unwrap();
            let sub_px = pixel_at(&signin_fb, 800, (sub_r.x + 3) as usize, (sub_r.y + 3) as usize);
            assert!(sub_px[2] > sub_px[0], "expected blue accent submit button");

            // Enabling Caps Lock visibly renders the Caps Lock badge.
            ui.caps_lock_on = true;
            let caps_fb = ui.render_rgba32(800, 500);
            assert_ne!(caps_fb, signin_fb);

            // Opening Sign-in options flyout visibly renders the overlay menu.
            assert!(ui.dispatch_command(IDC_MODERN_SIGNIN_OPTS));
            let flyout_fb = ui.render_rgba32(800, 500);
            assert_ne!(flyout_fb, caps_fb);
        }
    }
}
