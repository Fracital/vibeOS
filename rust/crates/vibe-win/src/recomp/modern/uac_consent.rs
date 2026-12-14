//! Reassembled Windows User Account Control (`consent.exe`, Vista / 7 / 10 / 11).
//!
//! Embeds authentic Win32 `RecompDialogSpec` templates (5 dialogs, 51 controls),
//! `RecompMenuItem` trees (3 menus: system title menu, details context menu, and
//! credential provider "More choices" menu), `RecompAccel` keyboard shortcuts,
//! and localized string constants.
//!
//! Implements:
//! - Secure Desktop dimmer (`Winlogon` desktop scrim compositing and fade-in)
//! - Blue (verified / Windows), yellow/amber (unknown publisher), red (policy
//!   blocked), and over-the-shoulder administrator credential elevation prompts
//! - Interactive `UacConsentRecomp` state machine over `RecompDialogTree`
//! - Expandable "Show more details" panel, Publisher Certificate modal, and
//!   `UserAccountControlSettings.exe` 4-level notification slider modal
//! - Multi-era RGBA32 software rendering via `uxtheme` and `text_render`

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
// Authentic PE metadata, window classes, Win32 messages, and error codes
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "consent.exe";
pub const PE_DESCRIPTION: &str = "Consent UI for administrative applications";
pub const PE_SUBSYSTEM: &str = "Windows GUI (Secure Desktop)";
pub const DESKTOP_SECURE_NAME: &str = "Winlogon";
pub const DESKTOP_DEFAULT_NAME: &str = "Default";

pub const CLASS_CONSENT_DIALOG: &str = "#32770";
pub const CLASS_SECURE_DESKTOP: &str = "ConsentSecureDesktopDimmer";
pub const CLASS_SHIELD_BANNER: &str = "ConsentShieldBanner";

// Standard Win32 messages.
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;

// Standard Win32 dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;

// Standard Win32 elevation / consent result codes.
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_CANCELLED: u32 = 1223;
pub const ERROR_ACCESS_DISABLED_BY_POLICY: u32 = 1260;
pub const ERROR_LOGON_FAILURE: u32 = 1326;
pub const ERROR_TIMEOUT: u32 = 1460;

// Mandatory integrity level RIDs.
pub const SECURITY_MANDATORY_MEDIUM_RID: u32 = 0x2000;
pub const SECURITY_MANDATORY_HIGH_RID: u32 = 0x3000;

// Default Secure Desktop consent timeout (2 minutes, authentic consent.exe default).
pub const DEFAULT_CONSENT_TIMEOUT_MS: u32 = 120_000;

// Win32 control style bitmasks.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;
const DS_CENTER: u32 = 0x0000_0800;

const WS_EX_TOPMOST: u32 = 0x0000_0008;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_GROUPBOX: u32 = 0x0000_0007;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const ES_PASSWORD: u32 = 0x0000_0020;

const STYLE_DIALOG_MODAL: u32 =
    WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_CENTER;
const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_STATIC_HIDDEN: u32 = WS_CHILD;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_EDIT: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL;
const STYLE_EDIT_PASSWORD: u32 = STYLE_EDIT | ES_PASSWORD;

// Win32 menu flags.
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Win32 accelerator flags.
pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes.
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_F1: u16 = 0x70;
pub const VK_C: u16 = 0x43;
pub const VK_D: u16 = 0x44;
pub const VK_N: u16 = 0x4E;
pub const VK_Y: u16 = 0x59;

// ---------------------------------------------------------------------------
// Dialog resource IDs and control IDs
// ---------------------------------------------------------------------------

pub const IDD_UAC_CONSENT_VERIFIED: u32 = 1001;
pub const IDD_UAC_CONSENT_UNVERIFIED: u32 = 1002;
pub const IDD_UAC_CREDENTIAL_PROMPT: u32 = 1003;
pub const IDD_UAC_CERT_DETAILS: u32 = 1004;
pub const IDD_UAC_SETTINGS_SLIDER: u32 = 1005;

// Main consent dialog control IDs.
pub const IDC_BANNER_HEADER: u32 = 2001;
pub const IDC_SHIELD_ICON: u32 = 2002;
pub const IDC_CLOSE_BUTTON: u32 = 2003;
pub const IDC_PROMPT_HEADLINE: u32 = 2004;
pub const IDC_APP_ICON: u32 = 2005;
pub const IDC_APP_NAME: u32 = 2006;
pub const IDC_PUBLISHER_LABEL: u32 = 2007;
pub const IDC_FILE_ORIGIN_LABEL: u32 = 2008;
pub const IDC_SHOW_DETAILS: u32 = 2009;
pub const IDC_DETAILS_GROUP: u32 = 2010;
pub const IDC_PROGRAM_LOCATION: u32 = 2011;
pub const IDC_COMMAND_LINE: u32 = 2012;
pub const IDC_CLSID_LABEL: u32 = 2013;
pub const IDC_CERT_LINK: u32 = 2014;
pub const IDC_CHANGE_NOTIFY_LINK: u32 = 2015;
pub const IDC_HELP_LINK: u32 = 2016;

// Credential prompt (over-the-shoulder) control IDs.
pub const IDC_CRED_INSTRUCTION: u32 = 2101;
pub const IDC_CRED_USER_TILE: u32 = 2102;
pub const IDC_CRED_USERNAME_EDIT: u32 = 2103;
pub const IDC_CRED_PASSWORD_EDIT: u32 = 2104;
pub const IDC_CRED_DOMAIN_LABEL: u32 = 2105;
pub const IDC_CRED_MORE_CHOICES: u32 = 2106;
pub const IDC_CRED_ERROR_BANNER: u32 = 2107;

// Certificate details modal control IDs.
pub const IDC_CERT_SUBJECT: u32 = 2201;
pub const IDC_CERT_ISSUER: u32 = 2202;
pub const IDC_CERT_VALIDITY: u32 = 2203;
pub const IDC_CERT_ALGORITHM: u32 = 2204;
pub const IDC_CERT_THUMBPRINT: u32 = 2205;
pub const IDC_CERT_STATUS: u32 = 2206;

// UAC Settings slider modal control IDs.
pub const IDC_UAC_SLIDER_TITLE: u32 = 2301;
pub const IDC_UAC_SLIDER_TRACK: u32 = 2302;
pub const IDC_UAC_LEVEL_ALWAYS: u32 = 2303;
pub const IDC_UAC_LEVEL_DEFAULT: u32 = 2304;
pub const IDC_UAC_LEVEL_NO_DIM: u32 = 2305;
pub const IDC_UAC_LEVEL_NEVER: u32 = 2306;
pub const IDC_UAC_SLIDER_DESC: u32 = 2307;

// Menu resource and command IDs.
pub const IDR_UAC_SYSTEM_MENU: u32 = 3001;
pub const IDR_UAC_DETAILS_CONTEXT: u32 = 3002;
pub const IDR_UAC_MORE_CHOICES: u32 = 3003;

pub const IDM_SYS_MOVE: u32 = 3101;
pub const IDM_SYS_CLOSE: u32 = 3102;
pub const IDM_COPY_LOCATION: u32 = 3201;
pub const IDM_COPY_CMDLINE: u32 = 3202;
pub const IDM_COPY_CLSID: u32 = 3203;
pub const IDM_VIEW_CERT: u32 = 3204;
pub const IDM_CRED_ADMIN_LOCAL: u32 = 3301;
pub const IDM_CRED_DIFFERENT_USER: u32 = 3302;
pub const IDM_CRED_HELLO_PIN: u32 = 3303;
pub const IDM_CRED_SMART_CARD: u32 = 3304;

// ---------------------------------------------------------------------------
// Authentic PE RecompDialogSpec and RecompControlSpec tables
// ---------------------------------------------------------------------------

pub const CONTROLS_CONSENT_VERIFIED: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_BANNER_HEADER,
        class_name: "STATIC",
        text: "User Account Control",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 268,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_SHIELD_ICON,
        class_name: "STATIC",
        text: "[SHIELD:BLUE]",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 22,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_CLOSE_BUTTON,
        class_name: "BUTTON",
        text: "X",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 248,
        y: 4,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROMPT_HEADLINE,
        class_name: "STATIC",
        text: "Do you want to allow this app to make changes to your device?",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 44,
        cx: 244,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_APP_ICON,
        class_name: "STATIC",
        text: "[APP]",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 72,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_APP_NAME,
        class_name: "STATIC",
        text: "Registry Editor",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 38,
        y: 74,
        cx: 218,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PUBLISHER_LABEL,
        class_name: "STATIC",
        text: "Verified publisher: Microsoft Windows",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 98,
        cx: 244,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_FILE_ORIGIN_LABEL,
        class_name: "STATIC",
        text: "File origin: Hard drive on this computer",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 112,
        cx: 244,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SHOW_DETAILS,
        class_name: "BUTTON",
        text: "Show more &details",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 12,
        y: 128,
        cx: 94,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DETAILS_GROUP,
        class_name: "BUTTON",
        text: "Program details",
        style: STYLE_GROUPBOX & !WS_VISIBLE,
        ex_style: 0,
        x: 12,
        y: 146,
        cx: 244,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_PROGRAM_LOCATION,
        class_name: "STATIC",
        text: "Program location: C:\\Windows\\regedit.exe",
        style: STYLE_STATIC_HIDDEN,
        ex_style: 0,
        x: 18,
        y: 158,
        cx: 232,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COMMAND_LINE,
        class_name: "STATIC",
        text: "Command line: \"C:\\Windows\\regedit.exe\"",
        style: STYLE_STATIC_HIDDEN,
        ex_style: 0,
        x: 18,
        y: 172,
        cx: 232,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CERT_LINK,
        class_name: "BUTTON",
        text: "Show information about the publisher's certificate",
        style: STYLE_BUTTON & !WS_VISIBLE,
        ex_style: 0,
        x: 18,
        y: 186,
        cx: 196,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CHANGE_NOTIFY_LINK,
        class_name: "BUTTON",
        text: "&Change when these notifications appear",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 12,
        y: 148,
        cx: 168,
        cy: 12,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 12,
        y: 168,
        cx: 118,
        cy: 18,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 138,
        y: 168,
        cx: 118,
        cy: 18,
    },
];

pub const DLG_UAC_CONSENT_VERIFIED: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UAC_CONSENT_VERIFIED,
    title: "User Account Control",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: WS_EX_TOPMOST,
    x: 0,
    y: 0,
    cx: 268,
    cy: 196,
    controls: CONTROLS_CONSENT_VERIFIED,
};

pub const CONTROLS_CONSENT_UNVERIFIED: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_BANNER_HEADER,
        class_name: "STATIC",
        text: "User Account Control",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 268,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_SHIELD_ICON,
        class_name: "STATIC",
        text: "[SHIELD:YELLOW]",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 22,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_CLOSE_BUTTON,
        class_name: "BUTTON",
        text: "X",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 248,
        y: 4,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROMPT_HEADLINE,
        class_name: "STATIC",
        text: "Do you want to allow this app from an unknown publisher to make changes to your device?",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 44,
        cx: 244,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_APP_ICON,
        class_name: "STATIC",
        text: "[APP]",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 74,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_APP_NAME,
        class_name: "STATIC",
        text: "setup.exe",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 38,
        y: 76,
        cx: 218,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PUBLISHER_LABEL,
        class_name: "STATIC",
        text: "Publisher: Unknown",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 100,
        cx: 244,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_FILE_ORIGIN_LABEL,
        class_name: "STATIC",
        text: "File origin: Downloaded from the Internet",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 114,
        cx: 244,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SHOW_DETAILS,
        class_name: "BUTTON",
        text: "Show more &details",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 12,
        y: 130,
        cx: 94,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROGRAM_LOCATION,
        class_name: "STATIC",
        text: "Program location: C:\\Users\\Public\\Downloads\\setup.exe",
        style: STYLE_STATIC_HIDDEN,
        ex_style: 0,
        x: 18,
        y: 156,
        cx: 232,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COMMAND_LINE,
        class_name: "STATIC",
        text: "Command line: \"C:\\Users\\Public\\Downloads\\setup.exe\" /install",
        style: STYLE_STATIC_HIDDEN,
        ex_style: 0,
        x: 18,
        y: 170,
        cx: 232,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CHANGE_NOTIFY_LINK,
        class_name: "BUTTON",
        text: "&Change when these notifications appear",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 12,
        y: 148,
        cx: 168,
        cy: 12,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 12,
        y: 168,
        cx: 118,
        cy: 18,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 138,
        y: 168,
        cx: 118,
        cy: 18,
    },
];

pub const DLG_UAC_CONSENT_UNVERIFIED: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UAC_CONSENT_UNVERIFIED,
    title: "User Account Control",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: WS_EX_TOPMOST,
    x: 0,
    y: 0,
    cx: 268,
    cy: 196,
    controls: CONTROLS_CONSENT_UNVERIFIED,
};

pub const CONTROLS_CREDENTIAL_PROMPT: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_BANNER_HEADER,
        class_name: "STATIC",
        text: "User Account Control",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 268,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_SHIELD_ICON,
        class_name: "STATIC",
        text: "[SHIELD:BLUE]",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 22,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_CLOSE_BUTTON,
        class_name: "BUTTON",
        text: "X",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 248,
        y: 4,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROMPT_HEADLINE,
        class_name: "STATIC",
        text: "Do you want to allow this app to make changes to your device?",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 44,
        cx: 244,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_APP_NAME,
        class_name: "STATIC",
        text: "Command Prompt",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 68,
        cx: 244,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CRED_INSTRUCTION,
        class_name: "STATIC",
        text: "To continue, enter an admin user name and password.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 86,
        cx: 244,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CRED_USER_TILE,
        class_name: "STATIC",
        text: "Administrator",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 102,
        cx: 244,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CRED_USERNAME_EDIT,
        class_name: "EDIT",
        text: "Administrator",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 118,
        cx: 244,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CRED_PASSWORD_EDIT,
        class_name: "EDIT",
        text: "",
        style: STYLE_EDIT_PASSWORD,
        ex_style: WS_EX_CLIENTEDGE,
        x: 12,
        y: 138,
        cx: 244,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CRED_DOMAIN_LABEL,
        class_name: "STATIC",
        text: "Domain: VIBEOS-PC",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 158,
        cx: 132,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CRED_MORE_CHOICES,
        class_name: "BUTTON",
        text: "More choices",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 166,
        y: 156,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CRED_ERROR_BANNER,
        class_name: "STATIC",
        text: "",
        style: STYLE_STATIC_HIDDEN,
        ex_style: 0,
        x: 12,
        y: 172,
        cx: 244,
        cy: 12,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 12,
        y: 190,
        cx: 118,
        cy: 18,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 138,
        y: 190,
        cx: 118,
        cy: 18,
    },
];

pub const DLG_UAC_CREDENTIAL_PROMPT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UAC_CREDENTIAL_PROMPT,
    title: "User Account Control",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: WS_EX_TOPMOST,
    x: 0,
    y: 0,
    cx: 268,
    cy: 218,
    controls: CONTROLS_CREDENTIAL_PROMPT,
};

pub const CONTROLS_CERT_DETAILS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CERT_SUBJECT,
        class_name: "STATIC",
        text: "Issued to: Microsoft Windows",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 14,
        cx: 216,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CERT_ISSUER,
        class_name: "STATIC",
        text: "Issued by: Microsoft Windows Production PCA 2011",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 32,
        cx: 216,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CERT_VALIDITY,
        class_name: "STATIC",
        text: "Valid from 2024-01-01 to 2029-01-01",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 50,
        cx: 216,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CERT_ALGORITHM,
        class_name: "STATIC",
        text: "Signature algorithm: sha256RSA",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 68,
        cx: 216,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CERT_THUMBPRINT,
        class_name: "STATIC",
        text: "Thumbprint: 580A6F4CC4E4B669B9EBDC1B2B3E087B80D0678D",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 86,
        cx: 216,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CERT_STATUS,
        class_name: "STATIC",
        text: "This digital signature is OK.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 108,
        cx: 216,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 168,
        y: 132,
        cx: 60,
        cy: 16,
    },
];

pub const DLG_UAC_CERT_DETAILS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UAC_CERT_DETAILS,
    title: "Certificate Information",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: WS_EX_TOPMOST,
    x: 0,
    y: 0,
    cx: 240,
    cy: 158,
    controls: CONTROLS_CERT_DETAILS,
};

pub const CONTROLS_UAC_SETTINGS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_UAC_SLIDER_TITLE,
        class_name: "STATIC",
        text: "Choose when to be notified about changes to your computer",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 236,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_UAC_SLIDER_TRACK,
        class_name: "STATIC",
        text: "[SLIDER]",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 34,
        cx: 22,
        cy: 92,
    },
    RecompControlSpec {
        id: IDC_UAC_LEVEL_ALWAYS,
        class_name: "BUTTON",
        text: "Always notify",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 46,
        y: 34,
        cx: 196,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_UAC_LEVEL_DEFAULT,
        class_name: "BUTTON",
        text: "Notify me only when apps try to make changes (default)",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 46,
        y: 58,
        cx: 196,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_UAC_LEVEL_NO_DIM,
        class_name: "BUTTON",
        text: "Notify me only when apps make changes (do not dim desktop)",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 46,
        y: 82,
        cx: 196,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_UAC_LEVEL_NEVER,
        class_name: "BUTTON",
        text: "Never notify",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 46,
        y: 106,
        cx: 196,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_UAC_SLIDER_DESC,
        class_name: "STATIC",
        text: "Recommended if you use familiar apps and visit familiar websites.",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 12,
        y: 132,
        cx: 236,
        cy: 22,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 124,
        y: 160,
        cx: 58,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 190,
        y: 160,
        cx: 58,
        cy: 16,
    },
];

pub const DLG_UAC_SETTINGS_SLIDER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_UAC_SETTINGS_SLIDER,
    title: "User Account Control Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: WS_EX_TOPMOST,
    x: 0,
    y: 0,
    cx: 260,
    cy: 186,
    controls: CONTROLS_UAC_SETTINGS,
};

pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DLG_UAC_CONSENT_VERIFIED,
    &DLG_UAC_CONSENT_UNVERIFIED,
    &DLG_UAC_CREDENTIAL_PROMPT,
    &DLG_UAC_CERT_DETAILS,
    &DLG_UAC_SETTINGS_SLIDER,
];

// ---------------------------------------------------------------------------
// Authentic PE RecompMenuItem trees (3 menus) and RecompAccel table
// ---------------------------------------------------------------------------

pub const MENU_UAC_SYSTEM_ITEMS: &[RecompMenuItem] = &[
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

pub const MENU_UAC_SYSTEM: RecompMenuItem = RecompMenuItem {
    id: IDR_UAC_SYSTEM_MENU,
    flags: MF_POPUP,
    text: "System",
    children: MENU_UAC_SYSTEM_ITEMS,
};

pub const MENU_UAC_DETAILS_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_COPY_LOCATION,
        flags: MF_STRING,
        text: "Copy Program &Location",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_COPY_CMDLINE,
        flags: MF_STRING,
        text: "Copy &Command Line\tCtrl+C",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_COPY_CLSID,
        flags: MF_STRING,
        text: "Copy COM CL&SID",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_CERT,
        flags: MF_STRING,
        text: "Show Publisher &Certificate...",
        children: &[],
    },
];

pub const MENU_UAC_DETAILS_CONTEXT: RecompMenuItem = RecompMenuItem {
    id: IDR_UAC_DETAILS_CONTEXT,
    flags: MF_POPUP,
    text: "Details",
    children: MENU_UAC_DETAILS_CONTEXT_ITEMS,
};

pub const MENU_UAC_MORE_CHOICES_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CRED_ADMIN_LOCAL,
        flags: MF_STRING,
        text: "Administrator (Local)",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CRED_DIFFERENT_USER,
        flags: MF_STRING,
        text: "Use a different account",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CRED_HELLO_PIN,
        flags: MF_STRING,
        text: "Windows Hello PIN",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CRED_SMART_CARD,
        flags: MF_STRING,
        text: "Smart card",
        children: &[],
    },
];

pub const MENU_UAC_MORE_CHOICES: RecompMenuItem = RecompMenuItem {
    id: IDR_UAC_MORE_CHOICES,
    flags: MF_POPUP,
    text: "More choices",
    children: MENU_UAC_MORE_CHOICES_ITEMS,
};

pub const ALL_MENUS: &[&RecompMenuItem] = &[
    &MENU_UAC_SYSTEM,
    &MENU_UAC_DETAILS_CONTEXT,
    &MENU_UAC_MORE_CHOICES,
];

pub const UAC_ACCELS: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_Y,
        cmd: IDYES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_N,
        cmd: IDNO as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_D,
        cmd: IDC_SHOW_DETAILS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_C,
        cmd: IDC_CHANGE_NOTIFY_LINK as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDNO as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDC_HELP_LINK as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_C,
        cmd: IDM_COPY_CMDLINE as u16,
    },
];

// ---------------------------------------------------------------------------
// Domain types: Editions, Prompt kinds, Certificates, Dimmer, Credentials
// ---------------------------------------------------------------------------

/// Visual era of `consent.exe` (Vista Aero, Win7 Aero, Win10 Fluent, Win11 WinUI 3).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum UacEdition {
    VistaAero,
    Win7Aero,
    Win10Fluent,
    Win11WinUi3,
}

impl UacEdition {
    pub const ALL: [UacEdition; 4] = [
        Self::VistaAero,
        Self::Win7Aero,
        Self::Win10Fluent,
        Self::Win11WinUi3,
    ];

    pub const fn theme_era(self) -> ThemeEra {
        match self {
            Self::VistaAero | Self::Win7Aero => ThemeEra::Win7Aero,
            Self::Win10Fluent => ThemeEra::Win10Fluent,
            Self::Win11WinUi3 => ThemeEra::Win11WinUi3,
        }
    }

    pub const fn yes_label(self) -> &'static str {
        match self {
            Self::VistaAero => "Continue",
            Self::Win7Aero | Self::Win10Fluent | Self::Win11WinUi3 => "Yes",
        }
    }

    pub const fn no_label(self) -> &'static str {
        match self {
            Self::VistaAero => "Cancel",
            Self::Win7Aero | Self::Win10Fluent | Self::Win11WinUi3 => "No",
        }
    }

    pub const fn show_details_label(self, expanded: bool) -> &'static str {
        match (self, expanded) {
            (Self::VistaAero, false) => "Details",
            (Self::VistaAero, true) => "Hide details",
            (Self::Win7Aero, false) => "Show details",
            (Self::Win7Aero, true) => "Hide details",
            (Self::Win10Fluent | Self::Win11WinUi3, false) => "Show more details",
            (Self::Win10Fluent | Self::Win11WinUi3, true) => "Show less details",
        }
    }

    pub const fn corner_radius(self) -> i32 {
        match self {
            Self::VistaAero | Self::Win7Aero => 6,
            Self::Win10Fluent => 0,
            Self::Win11WinUi3 => 8,
        }
    }
}

/// Trust level and elevation UX variant for a UAC prompt.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum UacPromptKind {
    /// Blue banner: built-in Microsoft Windows administrative binary.
    WindowsBinary,
    /// Blue banner: Authenticode-signed third-party publisher.
    VerifiedPublisher,
    /// Yellow/amber banner: unsigned or untrusted publisher.
    UnverifiedPublisher,
    /// Red banner: blocked by administrator or Group Policy.
    BlockedByPolicy,
    /// Over-the-shoulder (OTS) administrator credential prompt for standard users.
    OverTheShoulder,
}

impl UacPromptKind {
    pub const fn is_blue_banner(self) -> bool {
        matches!(
            self,
            Self::WindowsBinary | Self::VerifiedPublisher | Self::OverTheShoulder
        )
    }

    pub const fn is_yellow_banner(self) -> bool {
        matches!(self, Self::UnverifiedPublisher)
    }

    pub const fn is_red_banner(self) -> bool {
        matches!(self, Self::BlockedByPolicy)
    }

    pub const fn headline(self, edition: UacEdition) -> &'static str {
        match (self, edition) {
            (Self::BlockedByPolicy, _) => {
                "An administrator has blocked you from running this app."
            }
            (Self::UnverifiedPublisher, UacEdition::VistaAero) => {
                "An unidentified program wants access to your computer"
            }
            (Self::UnverifiedPublisher, UacEdition::Win7Aero) => {
                "Do you want to allow the following program from an unknown publisher to make changes to this computer?"
            }
            (Self::UnverifiedPublisher, UacEdition::Win10Fluent | UacEdition::Win11WinUi3) => {
                "Do you want to allow this app from an unknown publisher to make changes to your device?"
            }
            (_, UacEdition::VistaAero) => "Windows needs your permission to continue",
            (_, UacEdition::Win7Aero) => {
                "Do you want to allow the following program to make changes to this computer?"
            }
            (_, UacEdition::Win10Fluent | UacEdition::Win11WinUi3) => {
                "Do you want to allow this app to make changes to your device?"
            }
        }
    }

    /// Top banner RGBA color matching Windows Vista/7/10/11 UAC color coding.
    pub const fn banner_color(self, edition: UacEdition) -> [u8; 4] {
        match (self, edition) {
            (
                Self::WindowsBinary | Self::VerifiedPublisher | Self::OverTheShoulder,
                UacEdition::VistaAero,
            ) => [0x00, 0x62, 0x8F, 0xFF],
            (
                Self::WindowsBinary | Self::VerifiedPublisher | Self::OverTheShoulder,
                UacEdition::Win7Aero,
            ) => [0x1B, 0x6B, 0xB8, 0xFF],
            (
                Self::WindowsBinary | Self::VerifiedPublisher | Self::OverTheShoulder,
                UacEdition::Win10Fluent,
            ) => [0x00, 0x5A, 0x9E, 0xFF],
            (
                Self::WindowsBinary | Self::VerifiedPublisher | Self::OverTheShoulder,
                UacEdition::Win11WinUi3,
            ) => [0x00, 0x67, 0xC0, 0xFF],
            (Self::UnverifiedPublisher, UacEdition::VistaAero | UacEdition::Win7Aero) => {
                [0xE5, 0xA8, 0x19, 0xFF]
            }
            (Self::UnverifiedPublisher, UacEdition::Win10Fluent) => [0xF2, 0xC8, 0x11, 0xFF],
            (Self::UnverifiedPublisher, UacEdition::Win11WinUi3) => [0xF7, 0xB5, 0x00, 0xFF],
            (Self::BlockedByPolicy, UacEdition::VistaAero | UacEdition::Win7Aero) => {
                [0xB8, 0x1D, 0x13, 0xFF]
            }
            (Self::BlockedByPolicy, UacEdition::Win10Fluent) => [0xA8, 0x00, 0x00, 0xFF],
            (Self::BlockedByPolicy, UacEdition::Win11WinUi3) => [0xC4, 0x2B, 0x1C, 0xFF],
        }
    }

    pub const fn banner_text_color(self) -> [u8; 4] {
        if self.is_yellow_banner() {
            [0x1A, 0x1A, 0x1A, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        }
    }
}

/// 4-notch `UserAccountControlSettings.exe` notification level.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum UacNotifyLevel {
    /// Notch 0: Never notify (no prompt, no dimmer).
    NeverNotify = 0,
    /// Notch 1: Notify only when apps make changes (do not dim desktop).
    NotifyNoDim = 1,
    /// Notch 2 (Windows default): Notify only when apps make changes (dim desktop).
    NotifyDefault = 2,
    /// Notch 3: Always notify on app or Windows setting changes (dim desktop).
    AlwaysNotify = 3,
}

impl UacNotifyLevel {
    pub const fn dims_desktop(self) -> bool {
        matches!(self, Self::NotifyDefault | Self::AlwaysNotify)
    }

    pub const fn description(self) -> &'static str {
        match self {
            Self::AlwaysNotify => {
                "Always notify me when apps try to install software or make changes to my computer, or when I make changes to Windows settings."
            }
            Self::NotifyDefault => {
                "Recommended if you use familiar apps and visit familiar websites. Dims the Secure Desktop."
            }
            Self::NotifyNoDim => {
                "Not recommended. Choose this only if it takes a long time to dim the desktop on your computer."
            }
            Self::NeverNotify => {
                "Not recommended. Apps can make changes to your computer without notifying you."
            }
        }
    }
}

/// Credential provider choice in Over-The-Shoulder prompts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CredProviderKind {
    LocalAdminPassword,
    DifferentAccount,
    WindowsHelloPin,
    SmartCard,
}

impl CredProviderKind {
    pub const fn label(self) -> &'static str {
        match self {
            Self::LocalAdminPassword => "Password",
            Self::DifferentAccount => "User name and password",
            Self::WindowsHelloPin => "PIN",
            Self::SmartCard => "Smart card PIN",
        }
    }
}

/// Digital signature certificate summary shown in the Publisher Certificate modal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublisherCertificate {
    pub subject: String,
    pub issuer: String,
    pub valid_from: String,
    pub valid_to: String,
    pub algorithm: String,
    pub thumbprint: String,
    pub trusted: bool,
}

/// Metadata for the elevation request handed to `consent.exe` by `appinfo.dll`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ElevationRequest {
    pub app_name: String,
    pub executable_path: String,
    pub command_line: String,
    pub publisher: Option<String>,
    pub file_origin: String,
    pub clsid: Option<String>,
    pub prompt_kind: UacPromptKind,
    pub certificate: Option<PublisherCertificate>,
}

impl ElevationRequest {
    pub fn verified_regedit() -> Self {
        Self {
            app_name: "Registry Editor".to_string(),
            executable_path: "C:\\Windows\\regedit.exe".to_string(),
            command_line: "\"C:\\Windows\\regedit.exe\"".to_string(),
            publisher: Some("Microsoft Windows".to_string()),
            file_origin: "Hard drive on this computer".to_string(),
            clsid: None,
            prompt_kind: UacPromptKind::WindowsBinary,
            certificate: Some(PublisherCertificate {
                subject: "Microsoft Windows".to_string(),
                issuer: "Microsoft Windows Production PCA 2011".to_string(),
                valid_from: "2024-01-01".to_string(),
                valid_to: "2029-01-01".to_string(),
                algorithm: "sha256RSA".to_string(),
                thumbprint: "580A6F4CC4E4B669B9EBDC1B2B3E087B80D0678D".to_string(),
                trusted: true,
            }),
        }
    }

    pub fn unverified_installer() -> Self {
        Self {
            app_name: "vibe_driver_setup.exe".to_string(),
            executable_path: "C:\\Users\\Public\\Downloads\\vibe_driver_setup.exe".to_string(),
            command_line: "\"C:\\Users\\Public\\Downloads\\vibe_driver_setup.exe\" /install /quiet"
                .to_string(),
            publisher: None,
            file_origin: "Downloaded from the Internet".to_string(),
            clsid: None,
            prompt_kind: UacPromptKind::UnverifiedPublisher,
            certificate: None,
        }
    }

    pub fn over_the_shoulder_cmd() -> Self {
        Self {
            app_name: "Windows Command Processor".to_string(),
            executable_path: "C:\\Windows\\System32\\cmd.exe".to_string(),
            command_line: "\"C:\\Windows\\System32\\cmd.exe\" /k whoami /groups".to_string(),
            publisher: Some("Microsoft Windows".to_string()),
            file_origin: "Hard drive on this computer".to_string(),
            clsid: None,
            prompt_kind: UacPromptKind::OverTheShoulder,
            certificate: Some(PublisherCertificate {
                subject: "Microsoft Windows".to_string(),
                issuer: "Microsoft Windows Production PCA 2011".to_string(),
                valid_from: "2024-01-01".to_string(),
                valid_to: "2029-01-01".to_string(),
                algorithm: "sha256RSA".to_string(),
                thumbprint: "580A6F4CC4E4B669B9EBDC1B2B3E087B80D0678D".to_string(),
                trusted: true,
            }),
        }
    }

    pub fn blocked_policy_tool() -> Self {
        Self {
            app_name: "unsigned_kernel_patcher.exe".to_string(),
            executable_path: "C:\\Temp\\unsigned_kernel_patcher.exe".to_string(),
            command_line: "\"C:\\Temp\\unsigned_kernel_patcher.exe\"".to_string(),
            publisher: None,
            file_origin: "Hard drive on this computer".to_string(),
            clsid: Some("{3AD05575-8857-4850-9277-11B85BDB8E09}".to_string()),
            prompt_kind: UacPromptKind::BlockedByPolicy,
            certificate: None,
        }
    }
}

/// Final disposition of a `consent.exe` elevation prompt.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UacOutcome {
    Pending,
    Approved {
        elevated_token_il: u32,
        admin_account: Option<String>,
    },
    Denied {
        error_code: u32,
    },
    Blocked {
        error_code: u32,
    },
    TimedOut {
        error_code: u32,
    },
}

impl UacOutcome {
    pub const fn is_terminal(&self) -> bool {
        !matches!(self, Self::Pending)
    }
}

/// Secure Desktop dimmer state (`Winlogon` desktop capture + dark scrim).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecureDesktopDimmer {
    pub enabled: bool,
    pub desktop_name: &'static str,
    pub target_alpha: u8,
    pub current_alpha: u8,
    pub fade_elapsed_ms: u32,
    pub fade_duration_ms: u32,
}

impl SecureDesktopDimmer {
    pub const DEFAULT_TARGET_ALPHA: u8 = 166; // ~65% dark scrim over desktop capture
    pub const DEFAULT_FADE_MS: u32 = 180;

    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            desktop_name: if enabled {
                DESKTOP_SECURE_NAME
            } else {
                DESKTOP_DEFAULT_NAME
            },
            target_alpha: if enabled {
                Self::DEFAULT_TARGET_ALPHA
            } else {
                0
            },
            current_alpha: if enabled {
                Self::DEFAULT_TARGET_ALPHA
            } else {
                0
            },
            fade_elapsed_ms: Self::DEFAULT_FADE_MS,
            fade_duration_ms: Self::DEFAULT_FADE_MS,
        }
    }

    pub fn start_fade_in(&mut self) {
        self.fade_elapsed_ms = 0;
        self.current_alpha = 0;
    }

    pub fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
        self.desktop_name = if enabled {
            DESKTOP_SECURE_NAME
        } else {
            DESKTOP_DEFAULT_NAME
        };
        self.target_alpha = if enabled {
            Self::DEFAULT_TARGET_ALPHA
        } else {
            0
        };
        self.current_alpha = self.target_alpha;
        self.fade_elapsed_ms = self.fade_duration_ms;
    }

    pub fn tick_ms(&mut self, delta_ms: u32) {
        if !self.enabled {
            self.current_alpha = 0;
            return;
        }
        self.fade_elapsed_ms = self
            .fade_elapsed_ms
            .saturating_add(delta_ms)
            .min(self.fade_duration_ms);
        if self.fade_duration_ms == 0 {
            self.current_alpha = self.target_alpha;
        } else {
            let scaled = (self.target_alpha as u32 * self.fade_elapsed_ms) / self.fade_duration_ms;
            self.current_alpha = scaled.min(255) as u8;
        }
    }

    /// Applies the Secure Desktop dark scrim onto an RGBA32 framebuffer in place.
    pub fn apply_scrim_rgba32(&self, buf: &mut [u8]) {
        if !self.enabled || self.current_alpha == 0 {
            return;
        }
        let inv = 255u32 - self.current_alpha as u32;
        for px in buf.chunks_exact_mut(4) {
            px[0] = ((px[0] as u32 * inv) / 255) as u8;
            px[1] = ((px[1] as u32 * inv) / 255) as u8;
            px[2] = ((px[2] as u32 * inv) / 255) as u8;
            px[3] = 0xFF;
        }
    }
}

// ---------------------------------------------------------------------------
// Interactive consent.exe state machine
// ---------------------------------------------------------------------------

/// Live interactive `consent.exe` (UAC) state machine and renderer.
#[derive(Clone, Debug)]
pub struct UacConsentRecomp {
    pub edition: UacEdition,
    pub request: ElevationRequest,
    pub dimmer: SecureDesktopDimmer,
    pub uac_level: UacNotifyLevel,
    pub details_expanded: bool,
    pub cert_dialog_open: bool,
    pub settings_dialog_open: bool,
    pub more_choices_open: bool,
    pub selected_cred_provider: CredProviderKind,
    pub admin_username: String,
    pub admin_password: String,
    pub expected_admin_password: String,
    pub auth_error: Option<String>,
    pub focused_control: u32,
    pub hovered_control: Option<u32>,
    pub pressed_control: Option<u32>,
    pub outcome: UacOutcome,
    pub timeout_remaining_ms: u32,
    pub clipboard_text: String,
    pub help_requested: bool,
    pub viewport_w: u32,
    pub viewport_h: u32,
    pub dialog_rect: PxRect,
    pub active_tree: RecompDialogTree,
    pub cert_tree: RecompDialogTree,
    pub settings_tree: RecompDialogTree,
}

impl UacConsentRecomp {
    /// Creates a new `consent.exe` elevation prompt session.
    pub fn new(edition: UacEdition, request: ElevationRequest) -> Self {
        let uac_level = UacNotifyLevel::NotifyDefault;
        let dimmer = SecureDesktopDimmer::new(uac_level.dims_desktop());
        let spec = match request.prompt_kind {
            UacPromptKind::UnverifiedPublisher | UacPromptKind::BlockedByPolicy => {
                &DLG_UAC_CONSENT_UNVERIFIED
            }
            UacPromptKind::OverTheShoulder => &DLG_UAC_CREDENTIAL_PROMPT,
            UacPromptKind::WindowsBinary | UacPromptKind::VerifiedPublisher => {
                &DLG_UAC_CONSENT_VERIFIED
            }
        };
        let active_tree = RecompDialogTree::from_spec(spec, 0x0010_0000, DialogBaseUnits::SEGOE_UI_9);
        let cert_tree = RecompDialogTree::from_spec(
            &DLG_UAC_CERT_DETAILS,
            0x0011_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        let settings_tree = RecompDialogTree::from_spec(
            &DLG_UAC_SETTINGS_SLIDER,
            0x0012_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        let default_focus = if request.prompt_kind == UacPromptKind::OverTheShoulder {
            IDC_CRED_PASSWORD_EDIT
        } else {
            IDNO
        };

        let mut inst = Self {
            edition,
            request,
            dimmer,
            uac_level,
            details_expanded: false,
            cert_dialog_open: false,
            settings_dialog_open: false,
            more_choices_open: false,
            selected_cred_provider: CredProviderKind::LocalAdminPassword,
            admin_username: "Administrator".to_string(),
            admin_password: String::new(),
            expected_admin_password: "admin".to_string(),
            auth_error: None,
            focused_control: default_focus,
            hovered_control: None,
            pressed_control: None,
            outcome: UacOutcome::Pending,
            timeout_remaining_ms: DEFAULT_CONSENT_TIMEOUT_MS,
            clipboard_text: String::new(),
            help_requested: false,
            viewport_w: 800,
            viewport_h: 600,
            dialog_rect: PxRect {
                x: 0,
                y: 0,
                w: 456,
                h: 344,
            },
            active_tree,
            cert_tree,
            settings_tree,
        };
        inst.sync_trees();
        inst.recompute_layout();
        inst
    }

    pub fn new_verified_regedit(edition: UacEdition) -> Self {
        Self::new(edition, ElevationRequest::verified_regedit())
    }

    pub fn new_unverified_installer(edition: UacEdition) -> Self {
        Self::new(edition, ElevationRequest::unverified_installer())
    }

    pub fn new_over_the_shoulder(edition: UacEdition) -> Self {
        Self::new(edition, ElevationRequest::over_the_shoulder_cmd())
    }

    pub fn new_blocked_app(edition: UacEdition) -> Self {
        Self::new(edition, ElevationRequest::blocked_policy_tool())
    }

    /// Updates viewport dimensions and re-centers the UAC prompt and modals.
    pub fn set_viewport(&mut self, width: u32, height: u32) {
        self.viewport_w = width;
        self.viewport_h = height;
        self.recompute_layout();
    }

    /// Synchronizes dynamic strings and control states into the `RecompDialogTree` instances.
    pub fn sync_trees(&mut self) {
        let headline = self.request.prompt_kind.headline(self.edition);
        self.active_tree
            .set_dlg_item_text(IDC_PROMPT_HEADLINE, headline);
        self.active_tree
            .set_dlg_item_text(IDC_APP_NAME, self.request.app_name.clone());

        let publisher_text = match &self.request.publisher {
            Some(pub_name) => format!("Verified publisher: {pub_name}"),
            None => "Publisher: Unknown".to_string(),
        };
        self.active_tree
            .set_dlg_item_text(IDC_PUBLISHER_LABEL, publisher_text);
        self.active_tree.set_dlg_item_text(
            IDC_FILE_ORIGIN_LABEL,
            format!("File origin: {}", self.request.file_origin),
        );
        self.active_tree.set_dlg_item_text(
            IDC_SHOW_DETAILS,
            self.edition.show_details_label(self.details_expanded),
        );
        self.active_tree.set_dlg_item_text(
            IDC_PROGRAM_LOCATION,
            format!("Program location: {}", self.request.executable_path),
        );
        self.active_tree.set_dlg_item_text(
            IDC_COMMAND_LINE,
            format!("Command line: {}", self.request.command_line),
        );
        self.active_tree
            .set_dlg_item_text(IDYES, self.edition.yes_label());
        self.active_tree
            .set_dlg_item_text(IDNO, self.edition.no_label());

        if self.request.prompt_kind == UacPromptKind::OverTheShoulder {
            self.active_tree
                .set_dlg_item_text(IDC_CRED_USERNAME_EDIT, self.admin_username.clone());
            self.active_tree.set_dlg_item_text(
                IDC_CRED_PASSWORD_EDIT,
                "*".repeat(self.admin_password.chars().count()),
            );
            self.active_tree.set_dlg_item_text(
                IDC_CRED_ERROR_BANNER,
                self.auth_error.clone().unwrap_or_default(),
            );
        }

        let blocked = self.request.prompt_kind == UacPromptKind::BlockedByPolicy;
        let has_cert = self.request.certificate.is_some();
        for c in &mut self.active_tree.children {
            match c.control_id {
                IDYES => {
                    c.enabled = !blocked;
                }
                IDC_DETAILS_GROUP | IDC_PROGRAM_LOCATION | IDC_COMMAND_LINE => {
                    c.visible = self.details_expanded;
                }
                IDC_CERT_LINK => {
                    c.visible = self.details_expanded && has_cert;
                }
                IDC_CRED_ERROR_BANNER => {
                    c.visible = self.auth_error.is_some();
                }
                _ => {}
            }
        }

        if let Some(cert) = &self.request.certificate {
            self.cert_tree
                .set_dlg_item_text(IDC_CERT_SUBJECT, format!("Issued to: {}", cert.subject));
            self.cert_tree
                .set_dlg_item_text(IDC_CERT_ISSUER, format!("Issued by: {}", cert.issuer));
            self.cert_tree.set_dlg_item_text(
                IDC_CERT_VALIDITY,
                format!("Valid from {} to {}", cert.valid_from, cert.valid_to),
            );
            self.cert_tree.set_dlg_item_text(
                IDC_CERT_ALGORITHM,
                format!("Signature algorithm: {}", cert.algorithm),
            );
            self.cert_tree.set_dlg_item_text(
                IDC_CERT_THUMBPRINT,
                format!("Thumbprint: {}", cert.thumbprint),
            );
            self.cert_tree.set_dlg_item_text(
                IDC_CERT_STATUS,
                if cert.trusted {
                    "This digital signature is OK."
                } else {
                    "This certificate is not trusted."
                },
            );
        }

        self.settings_tree
            .set_dlg_item_text(IDC_UAC_SLIDER_DESC, self.uac_level.description());
        for c in &mut self.settings_tree.children {
            c.checked = match c.control_id {
                IDC_UAC_LEVEL_ALWAYS => self.uac_level == UacNotifyLevel::AlwaysNotify,
                IDC_UAC_LEVEL_DEFAULT => self.uac_level == UacNotifyLevel::NotifyDefault,
                IDC_UAC_LEVEL_NO_DIM => self.uac_level == UacNotifyLevel::NotifyNoDim,
                IDC_UAC_LEVEL_NEVER => self.uac_level == UacNotifyLevel::NeverNotify,
                _ => false,
            };
        }
    }

    /// Computes exact pixel rectangles for the centered dialog and all child controls.
    pub fn recompute_layout(&mut self) {
        let dialog_w: i32 = 456;
        let is_ots = self.request.prompt_kind == UacPromptKind::OverTheShoulder;
        let dialog_h: i32 = if is_ots {
            if self.details_expanded {
                476
            } else {
                396
            }
        } else if self.details_expanded {
            428
        } else {
            336
        };

        let dx = ((self.viewport_w as i32 - dialog_w) / 2).max(0);
        let dy = ((self.viewport_h as i32 - dialog_h) / 2).max(0);
        self.dialog_rect = PxRect {
            x: dx,
            y: dy,
            w: dialog_w,
            h: dialog_h,
        };

        let banner_h = 84;
        let pad = 20;
        let inner_w = dialog_w - pad * 2;
        let btn_bar_h = 64;
        let btn_y = dy + dialog_h - btn_bar_h + 16;
        let btn_h = 32;
        let btn_gap = 12;
        let btn_w = (inner_w - btn_gap) / 2;

        let details_top = dy + banner_h + 132;
        let details_h = if self.details_expanded { 92 } else { 0 };
        let link_y = if is_ots {
            dy + dialog_h - btn_bar_h - 24
        } else {
            details_top + details_h + 6
        };

        for c in &mut self.active_tree.children {
            c.rect = match c.control_id {
                IDC_BANNER_HEADER => PxRect {
                    x: dx,
                    y: dy,
                    w: dialog_w,
                    h: banner_h,
                },
                IDC_SHIELD_ICON => PxRect {
                    x: dx + pad,
                    y: dy + 22,
                    w: 36,
                    h: 40,
                },
                IDC_CLOSE_BUTTON => PxRect {
                    x: dx + dialog_w - 36,
                    y: dy + 6,
                    w: 30,
                    h: 26,
                },
                IDC_PROMPT_HEADLINE => PxRect {
                    x: dx + pad + 46,
                    y: dy + 28,
                    w: inner_w - 76,
                    h: 44,
                },
                IDC_APP_ICON => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 16,
                    w: 32,
                    h: 32,
                },
                IDC_APP_NAME => PxRect {
                    x: dx + pad + 42,
                    y: dy + banner_h + 22,
                    w: inner_w - 42,
                    h: 22,
                },
                IDC_PUBLISHER_LABEL => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 60,
                    w: inner_w,
                    h: 18,
                },
                IDC_FILE_ORIGIN_LABEL => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 82,
                    w: inner_w,
                    h: 18,
                },
                IDC_SHOW_DETAILS => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 106,
                    w: 156,
                    h: 22,
                },
                IDC_DETAILS_GROUP => PxRect {
                    x: dx + pad,
                    y: details_top,
                    w: inner_w,
                    h: 86,
                },
                IDC_PROGRAM_LOCATION => PxRect {
                    x: dx + pad + 10,
                    y: details_top + 14,
                    w: inner_w - 20,
                    h: 18,
                },
                IDC_COMMAND_LINE => PxRect {
                    x: dx + pad + 10,
                    y: details_top + 36,
                    w: inner_w - 20,
                    h: 18,
                },
                IDC_CERT_LINK => PxRect {
                    x: dx + pad + 10,
                    y: details_top + 58,
                    w: 280,
                    h: 20,
                },
                IDC_CHANGE_NOTIFY_LINK => PxRect {
                    x: dx + pad,
                    y: link_y,
                    w: 248,
                    h: 20,
                },
                IDC_CRED_INSTRUCTION => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 54,
                    w: inner_w,
                    h: 18,
                },
                IDC_CRED_USER_TILE => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 78,
                    w: inner_w,
                    h: 22,
                },
                IDC_CRED_USERNAME_EDIT => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 104,
                    w: inner_w,
                    h: 28,
                },
                IDC_CRED_PASSWORD_EDIT => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 140,
                    w: inner_w,
                    h: 28,
                },
                IDC_CRED_DOMAIN_LABEL => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 174,
                    w: 180,
                    h: 18,
                },
                IDC_CRED_MORE_CHOICES => PxRect {
                    x: dx + dialog_w - pad - 110,
                    y: dy + banner_h + 172,
                    w: 110,
                    h: 22,
                },
                IDC_CRED_ERROR_BANNER => PxRect {
                    x: dx + pad,
                    y: dy + banner_h + 198,
                    w: inner_w,
                    h: 18,
                },
                IDYES => PxRect {
                    x: dx + pad,
                    y: btn_y,
                    w: btn_w,
                    h: btn_h,
                },
                IDNO => PxRect {
                    x: dx + pad + btn_w + btn_gap,
                    y: btn_y,
                    w: btn_w,
                    h: btn_h,
                },
                _ => c.rect,
            };
        }

        // Layout modal Certificate Details dialog centered on viewport.
        let cw = 400;
        let ch = 248;
        let cx = ((self.viewport_w as i32 - cw) / 2).max(0);
        let cy = ((self.viewport_h as i32 - ch) / 2).max(0);
        for c in &mut self.cert_tree.children {
            c.rect = match c.control_id {
                IDC_CERT_SUBJECT => PxRect { x: cx + 18, y: cy + 44, w: cw - 36, h: 18 },
                IDC_CERT_ISSUER => PxRect { x: cx + 18, y: cy + 68, w: cw - 36, h: 18 },
                IDC_CERT_VALIDITY => PxRect { x: cx + 18, y: cy + 92, w: cw - 36, h: 18 },
                IDC_CERT_ALGORITHM => PxRect { x: cx + 18, y: cy + 116, w: cw - 36, h: 18 },
                IDC_CERT_THUMBPRINT => PxRect { x: cx + 18, y: cy + 140, w: cw - 36, h: 18 },
                IDC_CERT_STATUS => PxRect { x: cx + 18, y: cy + 168, w: cw - 36, h: 18 },
                IDOK => PxRect { x: cx + cw - 104, y: cy + ch - 44, w: 86, h: 28 },
                _ => c.rect,
            };
        }

        // Layout modal UAC Settings slider dialog centered on viewport.
        let sw = 440;
        let sh = 296;
        let sx = ((self.viewport_w as i32 - sw) / 2).max(0);
        let sy = ((self.viewport_h as i32 - sh) / 2).max(0);
        for c in &mut self.settings_tree.children {
            c.rect = match c.control_id {
                IDC_UAC_SLIDER_TITLE => PxRect { x: sx + 18, y: sy + 40, w: sw - 36, h: 20 },
                IDC_UAC_SLIDER_TRACK => PxRect { x: sx + 22, y: sy + 72, w: 28, h: 124 },
                IDC_UAC_LEVEL_ALWAYS => PxRect { x: sx + 60, y: sy + 70, w: sw - 80, h: 26 },
                IDC_UAC_LEVEL_DEFAULT => PxRect { x: sx + 60, y: sy + 102, w: sw - 80, h: 26 },
                IDC_UAC_LEVEL_NO_DIM => PxRect { x: sx + 60, y: sy + 134, w: sw - 80, h: 26 },
                IDC_UAC_LEVEL_NEVER => PxRect { x: sx + 60, y: sy + 166, w: sw - 80, h: 26 },
                IDC_UAC_SLIDER_DESC => PxRect { x: sx + 18, y: sy + 204, w: sw - 36, h: 36 },
                IDOK => PxRect { x: sx + sw - 196, y: sy + sh - 44, w: 84, h: 28 },
                IDCANCEL => PxRect { x: sx + sw - 102, y: sy + sh - 44, w: 84, h: 28 },
                _ => c.rect,
            };
        }
    }

    pub fn toggle_details(&mut self) {
        self.details_expanded = !self.details_expanded;
        self.sync_trees();
        self.recompute_layout();
    }

    pub fn open_certificate_dialog(&mut self) -> bool {
        if self.request.certificate.is_none() {
            return false;
        }
        self.cert_dialog_open = true;
        self.settings_dialog_open = false;
        self.sync_trees();
        true
    }

    pub fn close_certificate_dialog(&mut self) {
        self.cert_dialog_open = false;
    }

    pub fn open_settings_dialog(&mut self) {
        self.settings_dialog_open = true;
        self.cert_dialog_open = false;
        self.sync_trees();
    }

    pub fn close_settings_dialog(&mut self) {
        self.settings_dialog_open = false;
    }

    pub fn set_uac_level(&mut self, level: UacNotifyLevel) {
        self.uac_level = level;
        self.dimmer.set_enabled(level.dims_desktop());
        self.sync_trees();
    }

    pub fn set_admin_credentials(&mut self, username: impl Into<String>, password: impl Into<String>) {
        self.admin_username = username.into();
        self.admin_password = password.into();
        self.auth_error = None;
        self.sync_trees();
    }

    pub fn select_cred_provider(&mut self, provider: CredProviderKind) {
        self.selected_cred_provider = provider;
        self.more_choices_open = false;
        self.auth_error = None;
        self.sync_trees();
    }

    /// Attempts to approve the elevation request (validating policy and OTS credentials).
    pub fn approve(&mut self) -> bool {
        if self.outcome.is_terminal() {
            return false;
        }
        if self.request.prompt_kind == UacPromptKind::BlockedByPolicy {
            self.outcome = UacOutcome::Blocked {
                error_code: ERROR_ACCESS_DISABLED_BY_POLICY,
            };
            return false;
        }
        if self.request.prompt_kind == UacPromptKind::OverTheShoulder {
            if self.admin_username.trim().is_empty()
                || self.admin_password != self.expected_admin_password
            {
                self.auth_error = Some("The user name or password is incorrect.".to_string());
                self.sync_trees();
                return false;
            }
            self.auth_error = None;
            self.outcome = UacOutcome::Approved {
                elevated_token_il: SECURITY_MANDATORY_HIGH_RID,
                admin_account: Some(self.admin_username.clone()),
            };
            return true;
        }
        self.outcome = UacOutcome::Approved {
            elevated_token_il: SECURITY_MANDATORY_HIGH_RID,
            admin_account: None,
        };
        true
    }

    /// Denies or cancels the elevation request (`ERROR_CANCELLED`).
    pub fn deny(&mut self) -> bool {
        if self.outcome.is_terminal() {
            return false;
        }
        self.outcome = if self.request.prompt_kind == UacPromptKind::BlockedByPolicy {
            UacOutcome::Blocked {
                error_code: ERROR_ACCESS_DISABLED_BY_POLICY,
            }
        } else {
            UacOutcome::Denied {
                error_code: ERROR_CANCELLED,
            }
        };
        true
    }

    /// Advances dimmer fade-in and the 120-second Secure Desktop timeout.
    pub fn tick_ms(&mut self, delta_ms: u32) {
        self.dimmer.tick_ms(delta_ms);
        if self.outcome.is_terminal() {
            return;
        }
        if delta_ms >= self.timeout_remaining_ms {
            self.timeout_remaining_ms = 0;
            self.outcome = UacOutcome::TimedOut {
                error_code: ERROR_TIMEOUT,
            };
        } else {
            self.timeout_remaining_ms -= delta_ms;
        }
    }

    /// Dispatches a `WM_COMMAND` control or menu ID.
    pub fn wm_command(&mut self, control_id: u32) -> bool {
        if self.cert_dialog_open {
            if control_id == IDOK || control_id == IDCANCEL {
                self.close_certificate_dialog();
                return true;
            }
            return false;
        }
        if self.settings_dialog_open {
            match control_id {
                IDC_UAC_LEVEL_ALWAYS => {
                    self.set_uac_level(UacNotifyLevel::AlwaysNotify);
                    return true;
                }
                IDC_UAC_LEVEL_DEFAULT => {
                    self.set_uac_level(UacNotifyLevel::NotifyDefault);
                    return true;
                }
                IDC_UAC_LEVEL_NO_DIM => {
                    self.set_uac_level(UacNotifyLevel::NotifyNoDim);
                    return true;
                }
                IDC_UAC_LEVEL_NEVER => {
                    self.set_uac_level(UacNotifyLevel::NeverNotify);
                    return true;
                }
                IDOK | IDCANCEL => {
                    self.close_settings_dialog();
                    return true;
                }
                _ => return false,
            }
        }

        match control_id {
            IDYES => self.approve(),
            IDNO | IDC_CLOSE_BUTTON | IDM_SYS_CLOSE => self.deny(),
            IDC_SHOW_DETAILS => {
                self.toggle_details();
                true
            }
            IDC_CERT_LINK | IDM_VIEW_CERT => self.open_certificate_dialog(),
            IDC_CHANGE_NOTIFY_LINK => {
                self.open_settings_dialog();
                true
            }
            IDC_CRED_MORE_CHOICES => {
                self.more_choices_open = !self.more_choices_open;
                true
            }
            IDC_HELP_LINK => {
                self.help_requested = true;
                true
            }
            IDM_COPY_LOCATION => {
                self.clipboard_text = self.request.executable_path.clone();
                true
            }
            IDM_COPY_CMDLINE => {
                self.clipboard_text = self.request.command_line.clone();
                true
            }
            IDM_COPY_CLSID => {
                self.clipboard_text = self.request.clsid.clone().unwrap_or_default();
                true
            }
            IDM_CRED_ADMIN_LOCAL => {
                self.select_cred_provider(CredProviderKind::LocalAdminPassword);
                true
            }
            IDM_CRED_DIFFERENT_USER => {
                self.select_cred_provider(CredProviderKind::DifferentAccount);
                true
            }
            IDM_CRED_HELLO_PIN => {
                self.select_cred_provider(CredProviderKind::WindowsHelloPin);
                true
            }
            IDM_CRED_SMART_CARD => {
                self.select_cred_provider(CredProviderKind::SmartCard);
                true
            }
            _ => false,
        }
    }

    /// Dispatches a `RecompAccel` match from `UAC_ACCELS`.
    pub fn handle_accel(&mut self, virt: u16, key: u16) -> bool {
        for acc in UAC_ACCELS {
            if acc.virt == virt && acc.key == key {
                return self.wm_command(acc.cmd as u32);
            }
        }
        false
    }

    /// Dispatches a `WM_KEYDOWN` keyboard event.
    pub fn wm_keydown(&mut self, vk: u16, alt: bool, ctrl: bool) -> bool {
        let mut virt = FVIRTKEY;
        if alt {
            virt |= FALT;
        }
        if ctrl {
            virt |= FCONTROL;
        }
        if self.handle_accel(virt, vk) {
            return true;
        }

        if self.cert_dialog_open {
            if vk == VK_RETURN || vk == VK_ESCAPE || vk == VK_SPACE {
                self.close_certificate_dialog();
                return true;
            }
            return false;
        }

        if self.settings_dialog_open {
            match vk {
                VK_UP => {
                    let next = match self.uac_level {
                        UacNotifyLevel::NeverNotify => UacNotifyLevel::NotifyNoDim,
                        UacNotifyLevel::NotifyNoDim => UacNotifyLevel::NotifyDefault,
                        UacNotifyLevel::NotifyDefault | UacNotifyLevel::AlwaysNotify => {
                            UacNotifyLevel::AlwaysNotify
                        }
                    };
                    self.set_uac_level(next);
                    return true;
                }
                VK_DOWN => {
                    let next = match self.uac_level {
                        UacNotifyLevel::AlwaysNotify => UacNotifyLevel::NotifyDefault,
                        UacNotifyLevel::NotifyDefault => UacNotifyLevel::NotifyNoDim,
                        UacNotifyLevel::NotifyNoDim | UacNotifyLevel::NeverNotify => {
                            UacNotifyLevel::NeverNotify
                        }
                    };
                    self.set_uac_level(next);
                    return true;
                }
                VK_RETURN | VK_ESCAPE => {
                    self.close_settings_dialog();
                    return true;
                }
                _ => return false,
            }
        }

        match vk {
            VK_TAB | VK_LEFT | VK_RIGHT => {
                self.focused_control = if self.focused_control == IDYES {
                    IDNO
                } else if self.request.prompt_kind == UacPromptKind::BlockedByPolicy {
                    IDNO
                } else {
                    IDYES
                };
                true
            }
            VK_RETURN | VK_SPACE => {
                let target = self.focused_control;
                self.wm_command(target)
            }
            _ => false,
        }
    }

    /// Hit-tests interactive controls in the active modal or consent dialog.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<u32> {
        if self.cert_dialog_open {
            return self.cert_tree.hit_test_control(x, y);
        }
        if self.settings_dialog_open {
            return self.settings_tree.hit_test_control(x, y);
        }
        if !self.dialog_rect.contains(x, y) {
            return None;
        }
        for c in self.active_tree.children.iter().rev() {
            if !c.visible || !c.enabled {
                continue;
            }
            let interactive = matches!(c.class_name, "BUTTON" | "EDIT")
                && c.control_id != IDC_DETAILS_GROUP;
            if interactive && c.rect.contains(x, y) {
                return Some(c.control_id);
            }
        }
        None
    }

    pub fn wm_mousemove(&mut self, x: i32, y: i32) -> Option<u32> {
        let hit = self.hit_test(x, y);
        self.hovered_control = hit;
        hit
    }

    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> Option<u32> {
        let hit = self.hit_test(x, y);
        self.pressed_control = hit;
        if let Some(id) = hit {
            self.focused_control = id;
        }
        hit
    }

    pub fn wm_lbuttonup(&mut self, x: i32, y: i32) -> Option<u32> {
        let hit = self.hit_test(x, y);
        let pressed = self.pressed_control.take();
        if hit.is_some() && hit == pressed {
            if let Some(id) = hit {
                self.wm_command(id);
            }
        }
        hit
    }

    /// Renders the Secure Desktop dimmer + UAC prompt into a fresh RGBA32 framebuffer.
    pub fn render_rgba32(&mut self, width: u32, height: u32) -> Vec<u8> {
        if width == 0 || height == 0 {
            return Vec::new();
        }
        let mut backdrop = synthesize_desktop_backdrop(width, height, self.edition);
        self.render_into_rgba32(&mut backdrop, width, height);
        backdrop
    }

    /// Renders the Secure Desktop dimmer + UAC prompt over an existing desktop snapshot.
    pub fn render_over_desktop_rgba32(
        &mut self,
        desktop_rgba: &[u8],
        width: u32,
        height: u32,
    ) -> Vec<u8> {
        let expected = (width as usize).saturating_mul(height as usize).saturating_mul(4);
        if expected == 0 {
            return Vec::new();
        }
        let mut buf = if desktop_rgba.len() == expected {
            desktop_rgba.to_vec()
        } else {
            synthesize_desktop_backdrop(width, height, self.edition)
        };
        self.render_into_rgba32(&mut buf, width, height);
        buf
    }

    fn render_into_rgba32(&mut self, buf: &mut [u8], width: u32, height: u32) {
        if self.viewport_w != width || self.viewport_h != height {
            self.set_viewport(width, height);
        }
        let w = width as usize;
        let h = height as usize;

        // 1. Apply Secure Desktop dimmer scrim.
        self.dimmer.apply_scrim_rgba32(buf);

        // 2. Render main UAC dialog card.
        let r = self.dialog_rect;
        let era = self.edition.theme_era();
        let radius = self.edition.corner_radius();

        // Drop shadow around the dialog card.
        for ring in 1..=6 {
            let alpha = (34 - ring * 5).max(4) as u8;
            blend_rect(
                buf,
                w,
                h,
                PxRect {
                    x: r.x - ring,
                    y: r.y - ring + 2,
                    w: r.w + ring * 2,
                    h: r.h + ring * 2,
                },
                [0x00, 0x00, 0x00, alpha],
            );
        }

        // Dialog body fill.
        let body_bg = match self.edition {
            UacEdition::VistaAero | UacEdition::Win7Aero => [0xFF, 0xFF, 0xFF, 0xFF],
            UacEdition::Win10Fluent => [0xF2, 0xF2, 0xF2, 0xFF],
            UacEdition::Win11WinUi3 => [0xF9, 0xF9, 0xF9, 0xFF],
        };
        fill_rounded_rect(buf, w, h, r, radius, body_bg);

        // Colored UAC header banner (Blue / Yellow / Red).
        let banner_color = self.request.prompt_kind.banner_color(self.edition);
        let banner_text_color = self.request.prompt_kind.banner_text_color();
        let banner_rect = PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: 84,
        };
        fill_rect(buf, w, h, banner_rect, banner_color);

        // Vista/Win7 glossy top highlight stripe on the header banner.
        if matches!(self.edition, UacEdition::VistaAero | UacEdition::Win7Aero) {
            blend_rect(
                buf,
                w,
                h,
                PxRect {
                    x: r.x,
                    y: r.y,
                    w: r.w,
                    h: 28,
                },
                [0xFF, 0xFF, 0xFF, 0x26],
            );
        }

        // Title bar text "User Account Control".
        draw_text_rgba32(
            buf,
            w,
            r.x + 14,
            r.y + 7,
            "User Account Control",
            banner_text_color,
            TextStyle::regular(11.0),
            r.x + r.w - 44,
        );

        // Close button [X] in top-right of banner.
        if let Some(close_ctrl) = self.find_control(IDC_CLOSE_BUTTON) {
            let close_bg = if self.hovered_control == Some(IDC_CLOSE_BUTTON) {
                [0xE8, 0x11, 0x23, 0xFF]
            } else {
                [0x00, 0x00, 0x00, 0x00]
            };
            if close_bg[3] > 0 {
                fill_rect(buf, w, h, close_ctrl.rect, close_bg);
            }
            draw_text_rgba32(
                buf,
                w,
                close_ctrl.rect.x + 10,
                close_ctrl.rect.y + 6,
                "X",
                if close_bg[3] > 0 {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                } else {
                    banner_text_color
                },
                TextStyle::bold(11.0),
                close_ctrl.rect.x + close_ctrl.rect.w,
            );
        }

        // Draw authentic 4-quadrant Windows UAC Shield icon.
        if let Some(shield_ctrl) = self.find_control(IDC_SHIELD_ICON) {
            draw_uac_shield_icon(buf, w, h, shield_ctrl.rect, self.request.prompt_kind);
        }

        // Headline text inside the banner.
        if let Some(hl_ctrl) = self.find_control(IDC_PROMPT_HEADLINE) {
            draw_wrapped_text(
                buf,
                w,
                hl_ctrl.rect,
                &hl_ctrl.text,
                banner_text_color,
                TextStyle::bold(13.0),
                17,
            );
        }

        // Footer button bar separator & background.
        let footer_bg = match self.edition {
            UacEdition::VistaAero | UacEdition::Win7Aero => [0xF0, 0xF0, 0xF0, 0xFF],
            UacEdition::Win10Fluent => [0xE6, 0xE6, 0xE6, 0xFF],
            UacEdition::Win11WinUi3 => [0xF3, 0xF3, 0xF3, 0xFF],
        };
        let footer_rect = PxRect {
            x: r.x,
            y: r.y + r.h - 64,
            w: r.w,
            h: 64,
        };
        fill_rect(buf, w, h, footer_rect, footer_bg);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x,
                y: footer_rect.y,
                w: r.w,
                h: 1,
            },
            [0xD0, 0xD0, 0xD0, 0xFF],
        );

        // App icon badge and body controls.
        let body_text_color = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted_text_color = [0x4D, 0x4D, 0x4D, 0xFF];
        let link_color = match self.edition {
            UacEdition::VistaAero | UacEdition::Win7Aero => [0x00, 0x66, 0xCC, 0xFF],
            UacEdition::Win10Fluent => [0x00, 0x5A, 0x9E, 0xFF],
            UacEdition::Win11WinUi3 => [0x00, 0x3E, 0x92, 0xFF],
        };

        for c in &self.active_tree.children {
            if !c.visible {
                continue;
            }
            match c.control_id {
                IDC_BANNER_HEADER | IDC_SHIELD_ICON | IDC_CLOSE_BUTTON | IDC_PROMPT_HEADLINE => {}
                IDC_APP_ICON => {
                    fill_rounded_rect(buf, w, h, c.rect, 4, [0x2B, 0x57, 0x9A, 0xFF]);
                    draw_rect_border(buf, w, h, c.rect, [0x19, 0x3A, 0x6A, 0xFF]);
                    draw_text_rgba32(
                        buf,
                        w,
                        c.rect.x + 8,
                        c.rect.y + 9,
                        "EXE",
                        [0xFF, 0xFF, 0xFF, 0xFF],
                        TextStyle::bold(9.0),
                        c.rect.x + c.rect.w - 2,
                    );
                }
                IDC_APP_NAME => {
                    draw_text_rgba32(
                        buf,
                        w,
                        c.rect.x,
                        c.rect.y,
                        &c.text,
                        body_text_color,
                        TextStyle::bold(14.0),
                        c.rect.x + c.rect.w,
                    );
                }
                IDC_PUBLISHER_LABEL
                | IDC_FILE_ORIGIN_LABEL
                | IDC_CRED_INSTRUCTION
                | IDC_CRED_USER_TILE
                | IDC_CRED_DOMAIN_LABEL => {
                    draw_text_rgba32(
                        buf,
                        w,
                        c.rect.x,
                        c.rect.y,
                        &c.text,
                        body_text_color,
                        TextStyle::regular(12.0),
                        c.rect.x + c.rect.w,
                    );
                }
                IDC_PROGRAM_LOCATION | IDC_COMMAND_LINE => {
                    draw_text_rgba32(
                        buf,
                        w,
                        c.rect.x,
                        c.rect.y,
                        &c.text,
                        muted_text_color,
                        TextStyle::regular(11.0),
                        c.rect.x + c.rect.w,
                    );
                }
                IDC_DETAILS_GROUP => {
                    fill_rect(buf, w, h, c.rect, [0xEC, 0xEC, 0xEC, 0xFF]);
                    draw_rect_border(buf, w, h, c.rect, [0xCC, 0xCC, 0xCC, 0xFF]);
                }
                IDC_SHOW_DETAILS
                | IDC_CERT_LINK
                | IDC_CHANGE_NOTIFY_LINK
                | IDC_CRED_MORE_CHOICES => {
                    let clean = c.text.replace('&', "");
                    let col = if self.hovered_control == Some(c.control_id) {
                        [0x00, 0x78, 0xD7, 0xFF]
                    } else {
                        link_color
                    };
                    draw_text_rgba32(
                        buf,
                        w,
                        c.rect.x,
                        c.rect.y + 3,
                        &clean,
                        col,
                        TextStyle::regular(11.5),
                        c.rect.x + c.rect.w,
                    );
                    let underline_w = measure_text_px(&clean, TextStyle::regular(11.5))
                        .min(c.rect.w);
                    if self.hovered_control == Some(c.control_id) {
                        fill_rect(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: c.rect.x,
                                y: c.rect.y + 17,
                                w: underline_w,
                                h: 1,
                            },
                            col,
                        );
                    }
                }
                IDC_CRED_USERNAME_EDIT | IDC_CRED_PASSWORD_EDIT => {
                    let state = self.control_state(c.control_id, c.enabled);
                    let tr = to_theme_rect(c.rect);
                    draw_theme_background_rgba32(buf, w, h, era, ThemePart::Edit, state, tr, None, 0);
                    draw_text_rgba32(
                        buf,
                        w,
                        c.rect.x + 8,
                        c.rect.y + 7,
                        &c.text,
                        body_text_color,
                        TextStyle::regular(12.0),
                        c.rect.x + c.rect.w - 8,
                    );
                }
                IDC_CRED_ERROR_BANNER => {
                    draw_text_rgba32(
                        buf,
                        w,
                        c.rect.x,
                        c.rect.y,
                        &c.text,
                        [0xC4, 0x2B, 0x1C, 0xFF],
                        TextStyle::bold(11.0),
                        c.rect.x + c.rect.w,
                    );
                }
                IDYES | IDNO => {
                    let state = self.control_state(c.control_id, c.enabled);
                    let tr = to_theme_rect(c.rect);
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::Button,
                        state,
                        tr,
                        None,
                        0,
                    );
                    let clean = c.text.replace('&', "");
                    let tw = measure_text_px(&clean, era.default_text_style());
                    let tx = c.rect.x + ((c.rect.w - tw) / 2).max(4);
                    let ty = c.rect.y + ((c.rect.h - 12) / 2).max(2);
                    draw_theme_text_rgba32(
                        buf,
                        w,
                        era,
                        state,
                        tx,
                        ty,
                        &clean,
                        None,
                        c.rect.x + c.rect.w - 4,
                    );
                    // Mini shield badge on the Yes button when enabled.
                    if c.control_id == IDYES && c.enabled {
                        draw_uac_shield_icon(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: c.rect.x + 12,
                                y: c.rect.y + 8,
                                w: 14,
                                h: 16,
                            },
                            self.request.prompt_kind,
                        );
                    }
                }
                _ => {}
            }
        }

        // Outer crisp dialog border.
        draw_rect_border(buf, w, h, r, [0x44, 0x44, 0x44, 0xFF]);

        // 3. Optional modal sub-dialogs on top.
        if self.cert_dialog_open {
            self.render_cert_modal(buf, width, height);
        } else if self.settings_dialog_open {
            self.render_settings_modal(buf, width, height);
        }
    }

    fn render_cert_modal(&self, buf: &mut [u8], width: u32, height: u32) {
        let w = width as usize;
        let h = height as usize;
        let cw = 400;
        let ch = 248;
        let cx = ((width as i32 - cw) / 2).max(0);
        let cy = ((height as i32 - ch) / 2).max(0);
        let modal = PxRect { x: cx, y: cy, w: cw, h: ch };

        blend_rect(buf, w, h, PxRect { x: 0, y: 0, w: width as i32, h: height as i32 }, [0, 0, 0, 96]);
        fill_rect(buf, w, h, modal, [0xF9, 0xF9, 0xF9, 0xFF]);
        fill_rect(buf, w, h, PxRect { x: cx, y: cy, w: cw, h: 30 }, [0x00, 0x67, 0xC0, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            cx + 12,
            cy + 8,
            "Certificate Information",
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::bold(11.5),
            cx + cw - 12,
        );
        draw_rect_border(buf, w, h, modal, [0x33, 0x33, 0x33, 0xFF]);

        let era = self.edition.theme_era();
        for c in &self.cert_tree.children {
            if c.control_id == IDOK {
                let tr = to_theme_rect(c.rect);
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    ControlState::Defaulted,
                    tr,
                    None,
                    0,
                );
                let tw = measure_text_px(&c.text, era.default_text_style());
                let tx = c.rect.x + ((c.rect.w - tw) / 2).max(4);
                let ty = c.rect.y + ((c.rect.h - 12) / 2).max(2);
                draw_theme_text_rgba32(
                    buf,
                    w,
                    era,
                    ControlState::Defaulted,
                    tx,
                    ty,
                    &c.text,
                    None,
                    c.rect.x + c.rect.w - 4,
                );
            } else {
                draw_text_rgba32(
                    buf,
                    w,
                    c.rect.x,
                    c.rect.y,
                    &c.text,
                    [0x1A, 0x1A, 0x1A, 0xFF],
                    TextStyle::regular(11.0),
                    c.rect.x + c.rect.w,
                );
            }
        }
    }

    fn render_settings_modal(&self, buf: &mut [u8], width: u32, height: u32) {
        let w = width as usize;
        let h = height as usize;
        let sw = 440;
        let sh = 296;
        let sx = ((width as i32 - sw) / 2).max(0);
        let sy = ((height as i32 - sh) / 2).max(0);
        let modal = PxRect { x: sx, y: sy, w: sw, h: sh };

        blend_rect(buf, w, h, PxRect { x: 0, y: 0, w: width as i32, h: height as i32 }, [0, 0, 0, 96]);
        fill_rect(buf, w, h, modal, [0xF5, 0xF5, 0xF5, 0xFF]);
        fill_rect(buf, w, h, PxRect { x: sx, y: sy, w: sw, h: 30 }, [0x00, 0x67, 0xC0, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            sx + 12,
            sy + 8,
            "User Account Control Settings",
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::bold(11.5),
            sx + sw - 12,
        );
        draw_rect_border(buf, w, h, modal, [0x33, 0x33, 0x33, 0xFF]);

        let era = self.edition.theme_era();
        for c in &self.settings_tree.children {
            match c.control_id {
                IDC_UAC_SLIDER_TRACK => {
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: c.rect.x + 11,
                            y: c.rect.y + 4,
                            w: 6,
                            h: c.rect.h - 8,
                        },
                        [0xC2, 0xC2, 0xC2, 0xFF],
                    );
                    let notch_idx = match self.uac_level {
                        UacNotifyLevel::AlwaysNotify => 0,
                        UacNotifyLevel::NotifyDefault => 1,
                        UacNotifyLevel::NotifyNoDim => 2,
                        UacNotifyLevel::NeverNotify => 3,
                    };
                    let thumb_y = c.rect.y + 4 + notch_idx * 32;
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: c.rect.x + 4,
                            y: thumb_y,
                            w: 20,
                            h: 12,
                        },
                        [0x00, 0x67, 0xC0, 0xFF],
                    );
                }
                IDC_UAC_LEVEL_ALWAYS
                | IDC_UAC_LEVEL_DEFAULT
                | IDC_UAC_LEVEL_NO_DIM
                | IDC_UAC_LEVEL_NEVER => {
                    let state = if c.checked {
                        ControlState::Defaulted
                    } else {
                        ControlState::Normal
                    };
                    let tr = to_theme_rect(c.rect);
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::Button,
                        state,
                        tr,
                        None,
                        0,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        c.rect.x + 8,
                        c.rect.y + 6,
                        &c.text,
                        [0x1A, 0x1A, 0x1A, 0xFF],
                        TextStyle::regular(11.0),
                        c.rect.x + c.rect.w - 6,
                    );
                }
                IDOK | IDCANCEL => {
                    let state = if c.control_id == IDOK {
                        ControlState::Defaulted
                    } else {
                        ControlState::Normal
                    };
                    let tr = to_theme_rect(c.rect);
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::Button,
                        state,
                        tr,
                        None,
                        0,
                    );
                    let tw = measure_text_px(&c.text, era.default_text_style());
                    let tx = c.rect.x + ((c.rect.w - tw) / 2).max(4);
                    let ty = c.rect.y + ((c.rect.h - 12) / 2).max(2);
                    draw_theme_text_rgba32(
                        buf,
                        w,
                        era,
                        state,
                        tx,
                        ty,
                        &c.text,
                        None,
                        c.rect.x + c.rect.w - 4,
                    );
                }
                _ => {
                    draw_wrapped_text(
                        buf,
                        w,
                        c.rect,
                        &c.text,
                        [0x1A, 0x1A, 0x1A, 0xFF],
                        TextStyle::regular(11.0),
                        15,
                    );
                }
            }
        }
    }

    fn find_control(&self, control_id: u32) -> Option<&crate::recomp::RecompHwnd> {
        self.active_tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
    }

    fn control_state(&self, control_id: u32, enabled: bool) -> ControlState {
        if !enabled {
            return ControlState::Disabled;
        }
        if self.pressed_control == Some(control_id) {
            return ControlState::Pressed;
        }
        if self.hovered_control == Some(control_id) {
            return ControlState::Hot;
        }
        if self.focused_control == control_id {
            return ControlState::Defaulted;
        }
        ControlState::Normal
    }
}

// ---------------------------------------------------------------------------
// Software RGBA32 drawing helpers
// ---------------------------------------------------------------------------

const fn to_theme_rect(r: PxRect) -> ThemeRect {
    ThemeRect::new(r.x, r.y, r.w, r.h)
}

fn synthesize_desktop_backdrop(width: u32, height: u32, edition: UacEdition) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut buf = vec![0u8; w * h * 4];
    let (top, bot) = match edition {
        UacEdition::VistaAero => ([0x1D, 0x6A, 0x8F, 0xFF], [0x0D, 0x3D, 0x5C, 0xFF]),
        UacEdition::Win7Aero => ([0x29, 0x89, 0xD8, 0xFF], [0x1E, 0x57, 0x99, 0xFF]),
        UacEdition::Win10Fluent => ([0x00, 0x63, 0xB1, 0xFF], [0x00, 0x20, 0x50, 0xFF]),
        UacEdition::Win11WinUi3 => ([0x1B, 0x6E, 0xC2, 0xFF], [0x0F, 0x29, 0x4A, 0xFF]),
    };
    let denom = h.saturating_sub(1).max(1) as isize;
    for y in 0..h {
        let yi = y as isize;
        let r = (top[0] as isize + (bot[0] as isize - top[0] as isize) * yi / denom).clamp(0, 255) as u8;
        let g = (top[1] as isize + (bot[1] as isize - top[1] as isize) * yi / denom).clamp(0, 255) as u8;
        let b = (top[2] as isize + (bot[2] as isize - top[2] as isize) * yi / denom).clamp(0, 255) as u8;
        let row = &mut buf[y * w * 4..(y + 1) * w * 4];
        for px in row.chunks_exact_mut(4) {
            px[0] = r;
            px[1] = g;
            px[2] = b;
            px[3] = 0xFF;
        }
    }
    // Synthetic taskbar strip at the bottom.
    if h > 40 {
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: h as i32 - 40,
                w: w as i32,
                h: 40,
            },
            [0x1A, 0x1A, 0x1A, 0xFF],
        );
    }
    buf
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0).min(w as i32) as usize;
    let y0 = r.y.max(0).min(h as i32) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row_start = (y * w + x0) * 4;
        let row_end = (y * w + x1) * 4;
        for px in buf[row_start..row_end].chunks_exact_mut(4) {
            px.copy_from_slice(&rgba);
        }
    }
}

fn fill_rounded_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, radius: i32, rgba: [u8; 4]) {
    if radius <= 0 {
        fill_rect(buf, w, h, r, rgba);
        return;
    }
    let rad = radius.min(r.w / 2).min(r.h / 2);
    let r2 = rad * rad;
    let x0 = r.x.max(0).min(w as i32);
    let y0 = r.y.max(0).min(h as i32);
    let x1 = (r.x + r.w).max(0).min(w as i32);
    let y1 = (r.y + r.h).max(0).min(h as i32);
    for y in y0..y1 {
        let ly = y - r.y;
        let dy = if ly < rad {
            rad - ly
        } else if ly >= r.h - rad {
            ly - (r.h - rad - 1)
        } else {
            0
        };
        for x in x0..x1 {
            let lx = x - r.x;
            let dx = if lx < rad {
                rad - lx
            } else if lx >= r.w - rad {
                lx - (r.w - rad - 1)
            } else {
                0
            };
            if dx * dx + dy * dy <= r2 {
                let idx = ((y as usize) * w + (x as usize)) * 4;
                buf[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
    }
}

fn blend_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let a = rgba[3] as u32;
    if a == 0 {
        return;
    }
    let inv = 255 - a;
    let x0 = r.x.max(0).min(w as i32) as usize;
    let y0 = r.y.max(0).min(h as i32) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row_start = (y * w + x0) * 4;
        let row_end = (y * w + x1) * 4;
        for px in buf[row_start..row_end].chunks_exact_mut(4) {
            px[0] = ((rgba[0] as u32 * a + px[0] as u32 * inv) / 255) as u8;
            px[1] = ((rgba[1] as u32 * a + px[1] as u32 * inv) / 255) as u8;
            px[2] = ((rgba[2] as u32 * a + px[2] as u32 * inv) / 255) as u8;
            px[3] = 0xFF;
        }
    }
}

fn draw_rect_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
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

/// Draws the iconic Windows 4-quadrant UAC shield (blue/yellow, yellow warning, or red block).
fn draw_uac_shield_icon(buf: &mut [u8], w: usize, h: usize, r: PxRect, kind: UacPromptKind) {
    let (tl, tr, bl, br) = match kind {
        UacPromptKind::WindowsBinary
        | UacPromptKind::VerifiedPublisher
        | UacPromptKind::OverTheShoulder => (
            [0x1E, 0x88, 0xE5, 0xFF],
            [0xFF, 0xD5, 0x00, 0xFF],
            [0xFF, 0xD5, 0x00, 0xFF],
            [0x15, 0x65, 0xC0, 0xFF],
        ),
        UacPromptKind::UnverifiedPublisher => (
            [0xFF, 0xD5, 0x4F, 0xFF],
            [0xFF, 0xB3, 0x00, 0xFF],
            [0xFF, 0xB3, 0x00, 0xFF],
            [0xE6, 0x8A, 0x00, 0xFF],
        ),
        UacPromptKind::BlockedByPolicy => (
            [0xE5, 0x39, 0x35, 0xFF],
            [0xC6, 0x28, 0x28, 0xFF],
            [0xC6, 0x28, 0x28, 0xFF],
            [0x8E, 0x00, 0x00, 0xFF],
        ),
    };
    let border = [0xFF, 0xFF, 0xFF, 0xFF];
    let half_w = r.w / 2;
    let half_h = r.h / 2;

    for ly in 0..r.h {
        // Taper the lower half of the shield into a V point.
        let inset = if ly > half_h {
            ((ly - half_h) * half_w) / (r.h - half_h).max(1)
        } else {
            0
        };
        let row_x0 = inset;
        let row_x1 = r.w - inset;
        for lx in row_x0..row_x1 {
            let px = r.x + lx;
            let py = r.y + ly;
            if px < 0 || py < 0 || px >= w as i32 || py >= h as i32 {
                continue;
            }
            let is_edge = ly == 0 || lx == row_x0 || lx == row_x1 - 1 || ly == r.h - 1;
            let color = if is_edge {
                border
            } else if ly < half_h && lx < half_w {
                tl
            } else if ly < half_h {
                tr
            } else if lx < half_w {
                bl
            } else {
                br
            };
            let idx = (py as usize * w + px as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn draw_wrapped_text(
    buf: &mut [u8],
    w: usize,
    r: PxRect,
    text: &str,
    color: [u8; 4],
    style: TextStyle,
    line_height: i32,
) {
    let mut y = r.y;
    let mut line = String::new();
    for word in text.split_whitespace() {
        let candidate = if line.is_empty() {
            word.to_string()
        } else {
            format!("{line} {word}")
        };
        if !line.is_empty() && measure_text_px(&candidate, style) > r.w {
            draw_text_rgba32(buf, w, r.x, y, &line, color, style, r.x + r.w);
            y += line_height;
            if y + line_height > r.y + r.h + line_height {
                return;
            }
            line = word.to_string();
        } else {
            line = candidate;
        }
    }
    if !line.is_empty() {
        draw_text_rgba32(buf, w, r.x, y, &line, color, style, r.x + r.w);
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_dialog_specs_and_menus_instantiate_cleanly() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 5);
        assert_eq!(ALL_MENUS.len(), 3);
        assert!(UAC_ACCELS.len() >= 7);

        let mut total_controls = 0usize;
        for (idx, spec) in ALL_DIALOG_SPECS.iter().enumerate() {
            assert!(!spec.title.is_empty());
            assert!(!spec.controls.is_empty());
            total_controls += spec.controls.len();
            let tree = RecompDialogTree::from_spec(
                spec,
                0x0020_0000 + (idx as u32) * 0x100,
                DialogBaseUnits::SEGOE_UI_9,
            );
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
        }
        assert!(total_controls >= 50);

        for menu in ALL_MENUS {
            assert!(!menu.children.is_empty());
        }
    }

    #[test]
    fn verified_prompt_approve_and_deny_transitions() {
        let mut uac = UacConsentRecomp::new_verified_regedit(UacEdition::Win11WinUi3);
        assert_eq!(uac.outcome, UacOutcome::Pending);
        assert!(uac.request.prompt_kind.is_blue_banner());
        assert!(uac.wm_command(IDYES));
        assert_eq!(
            uac.outcome,
            UacOutcome::Approved {
                elevated_token_il: SECURITY_MANDATORY_HIGH_RID,
                admin_account: None,
            }
        );
        // Terminal outcome ignores further clicks.
        assert!(!uac.wm_command(IDNO));

        let mut uac_deny = UacConsentRecomp::new_unverified_installer(UacEdition::Win10Fluent);
        assert!(uac_deny.request.prompt_kind.is_yellow_banner());
        assert!(uac_deny.wm_keydown(VK_ESCAPE, false, false));
        assert_eq!(
            uac_deny.outcome,
            UacOutcome::Denied {
                error_code: ERROR_CANCELLED,
            }
        );
    }

    #[test]
    fn blocked_policy_prompt_disables_yes_and_blocks_elevation() {
        let mut uac = UacConsentRecomp::new_blocked_app(UacEdition::Win11WinUi3);
        assert!(uac.request.prompt_kind.is_red_banner());
        let yes_ctrl = uac.find_control(IDYES).expect("Yes button exists");
        assert!(!yes_ctrl.enabled);

        assert!(!uac.approve());
        assert_eq!(
            uac.outcome,
            UacOutcome::Blocked {
                error_code: ERROR_ACCESS_DISABLED_BY_POLICY,
            }
        );
    }

    #[test]
    fn over_the_shoulder_credential_validation() {
        let mut uac = UacConsentRecomp::new_over_the_shoulder(UacEdition::Win11WinUi3);
        assert_eq!(uac.focused_control, IDC_CRED_PASSWORD_EDIT);

        // Wrong password stays pending and displays an error banner.
        uac.set_admin_credentials("Administrator", "wrong");
        assert!(!uac.approve());
        assert_eq!(uac.outcome, UacOutcome::Pending);
        assert!(uac.auth_error.is_some());
        assert!(uac.find_control(IDC_CRED_ERROR_BANNER).unwrap().visible);

        // Switching credential provider via menu command.
        assert!(uac.wm_command(IDM_CRED_HELLO_PIN));
        assert_eq!(uac.selected_cred_provider, CredProviderKind::WindowsHelloPin);

        // Correct password approves with admin account recorded.
        uac.set_admin_credentials("Administrator", "admin");
        assert!(uac.approve());
        assert_eq!(
            uac.outcome,
            UacOutcome::Approved {
                elevated_token_il: SECURITY_MANDATORY_HIGH_RID,
                admin_account: Some("Administrator".to_string()),
            }
        );
    }

    #[test]
    fn show_more_details_expands_layout_and_opens_certificate_modal() {
        let mut uac = UacConsentRecomp::new_verified_regedit(UacEdition::Win10Fluent);
        let collapsed_h = uac.dialog_rect.h;
        assert!(!uac.details_expanded);
        assert!(!uac.find_control(IDC_PROGRAM_LOCATION).unwrap().visible);

        assert!(uac.wm_keydown(VK_D, true, false)); // Alt+D accelerator
        assert!(uac.details_expanded);
        assert!(uac.dialog_rect.h > collapsed_h);
        assert!(uac.find_control(IDC_PROGRAM_LOCATION).unwrap().visible);
        assert!(uac.find_control(IDC_CERT_LINK).unwrap().visible);

        // Open certificate modal, then dismiss with OK.
        assert!(uac.wm_command(IDC_CERT_LINK));
        assert!(uac.cert_dialog_open);
        assert!(uac.wm_command(IDOK));
        assert!(!uac.cert_dialog_open);

        // Copy command line via Ctrl+C accelerator.
        assert!(uac.wm_keydown(VK_C, false, true));
        assert_eq!(uac.clipboard_text, uac.request.command_line);

        // Collapse details back.
        uac.toggle_details();
        assert!(!uac.details_expanded);
        assert_eq!(uac.dialog_rect.h, collapsed_h);
    }

    #[test]
    fn uac_settings_slider_controls_secure_desktop_dimmer() {
        let mut uac = UacConsentRecomp::new_verified_regedit(UacEdition::Win7Aero);
        assert!(uac.dimmer.enabled);
        assert_eq!(uac.dimmer.desktop_name, DESKTOP_SECURE_NAME);

        assert!(uac.wm_command(IDC_CHANGE_NOTIFY_LINK));
        assert!(uac.settings_dialog_open);
        assert!(uac.wm_command(IDC_UAC_LEVEL_NO_DIM));
        assert_eq!(uac.uac_level, UacNotifyLevel::NotifyNoDim);
        assert!(!uac.dimmer.enabled);
        assert_eq!(uac.dimmer.desktop_name, DESKTOP_DEFAULT_NAME);

        assert!(uac.wm_keydown(VK_UP, false, false));
        assert_eq!(uac.uac_level, UacNotifyLevel::NotifyDefault);
        assert!(uac.dimmer.enabled);

        assert!(uac.wm_command(IDOK));
        assert!(!uac.settings_dialog_open);
    }

    #[test]
    fn secure_desktop_dimmer_fade_and_timeout() {
        let mut uac = UacConsentRecomp::new_verified_regedit(UacEdition::Win11WinUi3);
        uac.dimmer.start_fade_in();
        assert_eq!(uac.dimmer.current_alpha, 0);

        uac.tick_ms(90);
        assert!(uac.dimmer.current_alpha > 0);
        assert!(uac.dimmer.current_alpha < SecureDesktopDimmer::DEFAULT_TARGET_ALPHA);

        uac.tick_ms(90);
        assert_eq!(
            uac.dimmer.current_alpha,
            SecureDesktopDimmer::DEFAULT_TARGET_ALPHA
        );
        assert_eq!(uac.outcome, UacOutcome::Pending);

        // Advance past the 120s timeout.
        uac.tick_ms(DEFAULT_CONSENT_TIMEOUT_MS);
        assert_eq!(
            uac.outcome,
            UacOutcome::TimedOut {
                error_code: ERROR_TIMEOUT,
            }
        );
    }

    #[test]
    fn layout_geometry_and_mouse_hit_testing() {
        let mut uac = UacConsentRecomp::new_verified_regedit(UacEdition::Win11WinUi3);
        uac.set_viewport(1280, 720);

        // Dialog should be centered horizontally and vertically.
        assert_eq!(uac.dialog_rect.x, (1280 - uac.dialog_rect.w) / 2);
        assert_eq!(uac.dialog_rect.y, (720 - uac.dialog_rect.h) / 2);

        let yes_r = uac.find_control(IDYES).unwrap().rect;
        let no_r = uac.find_control(IDNO).unwrap().rect;
        assert!(yes_r.x + yes_r.w < no_r.x, "Yes and No must not overlap");
        assert_eq!(yes_r.y, no_r.y);

        // Clicking outside the dialog hits nothing and keeps prompt open.
        assert_eq!(uac.hit_test(5, 5), None);
        assert_eq!(uac.wm_lbuttondown(5, 5), None);
        assert_eq!(uac.outcome, UacOutcome::Pending);

        // Hover and click Show more details.
        let det_r = uac.find_control(IDC_SHOW_DETAILS).unwrap().rect;
        let det_cx = det_r.x + det_r.w / 2;
        let det_cy = det_r.y + det_r.h / 2;
        assert_eq!(uac.wm_mousemove(det_cx, det_cy), Some(IDC_SHOW_DETAILS));
        assert_eq!(uac.wm_lbuttondown(det_cx, det_cy), Some(IDC_SHOW_DETAILS));
        assert_eq!(uac.wm_lbuttonup(det_cx, det_cy), Some(IDC_SHOW_DETAILS));
        assert!(uac.details_expanded);

        // Click Yes after layout shifted down.
        let yes_r2 = uac.find_control(IDYES).unwrap().rect;
        let yx = yes_r2.x + yes_r2.w / 2;
        let yy = yes_r2.y + yes_r2.h / 2;
        assert_eq!(uac.wm_lbuttondown(yx, yy), Some(IDYES));
        assert_eq!(uac.wm_lbuttonup(yx, yy), Some(IDYES));
        assert!(matches!(uac.outcome, UacOutcome::Approved { .. }));
    }

    #[test]
    fn render_rgba32_distinguishes_banner_colors_dimmer_and_editions() {
        let (w, h) = (640u32, 480u32);

        let mut verified = UacConsentRecomp::new_verified_regedit(UacEdition::Win11WinUi3);
        let mut unverified = UacConsentRecomp::new_unverified_installer(UacEdition::Win11WinUi3);
        let mut blocked = UacConsentRecomp::new_blocked_app(UacEdition::Win11WinUi3);

        let fb_blue = verified.render_rgba32(w, h);
        let fb_yellow = unverified.render_rgba32(w, h);
        let fb_red = blocked.render_rgba32(w, h);

        assert_eq!(fb_blue.len(), (w * h * 4) as usize);
        assert_ne!(fb_blue, fb_yellow);
        assert_ne!(fb_yellow, fb_red);

        // Sample banner pixel inside the top colored header (away from text/shield).
        let bx = (verified.dialog_rect.x + verified.dialog_rect.w - 60) as usize;
        let by = (verified.dialog_rect.y + 12) as usize;
        let idx = (by * w as usize + bx) * 4;
        assert!(fb_blue[idx + 2] > fb_blue[idx], "Verified banner should be blue");
        assert!(
            fb_yellow[idx] > 200 && fb_yellow[idx + 1] > 150,
            "Unverified banner should be yellow/amber"
        );
        assert!(fb_red[idx] > fb_red[idx + 2], "Blocked banner should be red");

        // Compare dimmed vs non-dimmed backdrop pixel at top-left corner (10, 10).
        let desktop = vec![0xD0u8; (w * h * 4) as usize];
        let dimmed_fb = verified.render_over_desktop_rgba32(&desktop, w, h);
        verified.set_uac_level(UacNotifyLevel::NotifyNoDim);
        let undimmed_fb = verified.render_over_desktop_rgba32(&desktop, w, h);
        let corner_idx = (10 * w as usize + 10) * 4;
        assert!(
            dimmed_fb[corner_idx] < undimmed_fb[corner_idx],
            "Secure Desktop dimmer must darken the desktop backdrop"
        );

        // Render all 4 editions and modal overlays without panics.
        for edition in UacEdition::ALL {
            let mut inst = UacConsentRecomp::new_verified_regedit(edition);
            let f1 = inst.render_rgba32(640, 480);
            inst.toggle_details();
            let f2 = inst.render_rgba32(640, 480);
            assert_ne!(f1, f2);
            inst.open_certificate_dialog();
            let _ = inst.render_rgba32(640, 480);
            inst.open_settings_dialog();
            let _ = inst.render_rgba32(640, 480);
        }

        // Zero-dimension render returns empty buffer safely.
        assert!(verified.render_rgba32(0, 0).is_empty());
    }
}
