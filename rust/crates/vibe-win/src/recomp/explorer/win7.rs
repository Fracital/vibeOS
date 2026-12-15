//! Reassembled Windows 7 Aero Explorer (`explorer.exe`, 6.1.7601.17514, MUI-split `explorer.exe.mui`).
//!
//! Embeds 6 authentic `RT_DIALOG` templates (48 controls total, `Segoe UI` 9pt),
//! 5 `RT_MENU` trees (res IDs 204, 205, 206, 210, 211), the `RT_ACCELERATOR` table
//! (res ID 251, 16 entries), and the core `RT_STRING` table matching Windows 7 SP1
//! Aero `explorer.exe` (`Shell_TrayWnd`, Start Orb, Superbar `MSTaskListWClass`,
//! `TrayNotifyWnd`, `TrayClockWClass`, `TrayShowDesktopButtonWClass`, `DV2ControlHost`,
//! and `CabinetWClass`).

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "explorer.exe";
pub const PE_VERSION: &str = "6.1.7601.17514";
pub const PE_MUI_NAME: &str = "explorer.exe.mui";

// Authentic Windows 7 explorer.exe WM_COMMAND identifiers.
pub const TRAYCMD_START_BUTTON: u32 = 304;
pub const TRAYCMD_START_HOTKEY: u32 = 305;
pub const TRAYCMD_START_POPUP: u32 = 306;
pub const TRAYCMD_GROUP_RESTORE: u32 = 310;
pub const TRAYCMD_GROUP_MINIMIZE: u32 = 311;
pub const TRAYCMD_GROUP_MAXIMIZE: u32 = 312;
pub const TRAYCMD_RUN: u32 = 401;
pub const TRAYCMD_LOGOFF: u32 = 402;
pub const TRAYCMD_CASCADE: u32 = 403;
pub const TRAYCMD_SHOW_STACKED: u32 = 404;
pub const TRAYCMD_SHOW_SIDE_BY_SIDE: u32 = 405;
pub const TRAYCMD_SHOW_DESKTOP: u32 = 407;
pub const TRAYCMD_ADJUST_TIME: u32 = 408;
pub const TRAYCMD_PROPERTIES: u32 = 413;
pub const TRAYCMD_OPEN_EXPLORER: u32 = 414;
pub const TRAYCMD_MINIMIZE_ALL: u32 = 415;
pub const TRAYCMD_UNDO_ARRANGE: u32 = 416;
pub const TRAYCMD_MINIMIZE_ALL_HOTKEY: u32 = 419;
pub const TRAYCMD_TASKMAN: u32 = 420;
pub const TRAYCMD_CUSTOMIZE_NOTIFICATIONS: u32 = 421;
pub const TRAYCMD_LOCK_TASKBAR: u32 = 424;
pub const TRAYCMD_TOGGLE_AERO_PEEK: u32 = 425;
pub const TRAYCMD_AERO_PEEK_PREVIEW: u32 = 426;
pub const TRAYCMD_SHUTDOWN: u32 = 506;
pub const TRAYCMD_TOOLBAR_ADDRESS: u32 = 540;
pub const TRAYCMD_TOOLBAR_LINKS: u32 = 541;
pub const TRAYCMD_TOOLBAR_TABLET: u32 = 542;
pub const TRAYCMD_TOOLBAR_DESKTOP: u32 = 543;
pub const TRAYCMD_TOOLBAR_NEW: u32 = 544;
pub const STARTCMD_SWITCH_USER: u32 = 5002;
pub const STARTCMD_LOCK: u32 = 5003;
pub const STARTCMD_RESTART: u32 = 5004;
pub const STARTCMD_SLEEP: u32 = 5005;
pub const STARTCMD_HIBERNATE: u32 = 5006;
pub const TRAYCMD_PIN_TASKBAR: u32 = 5386;
pub const TRAYCMD_CYCLE_FOCUS: u32 = 41008;
pub const TRAYCMD_REFRESH: u32 = 41061;
pub const TRAYCMD_FIND_FILES: u32 = 41093;
pub const TRAYCMD_GROUP_CLOSE: u32 = 48913;

// Dialog resource IDs.
pub const IDD_TASKBAR_PROPS: u32 = 6;
pub const IDD_NOTIFY_CUSTOMIZE: u32 = 7;
pub const IDD_FILE_NAME_WARNING: u32 = 20;
pub const IDD_STARTMENU_PROPS: u32 = 205;
pub const IDD_CUSTOMIZE_STARTMENU: u32 = 1135;
pub const IDD_TOOLBARS_PROPS: u32 = 1136;

// Standard dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDIGNORE: u32 = 5;
pub const IDC_STATIC: u32 = 0xFFFF;

// Dialog 6 (Taskbar) control IDs.
pub const IDC_TASKBAR_APPEARANCE_GRP: u32 = 1100;
pub const IDC_TRAYOPTAUTOHIDE: u32 = 1102;
pub const IDC_LOCK_TASKBAR: u32 = 1106;
pub const IDC_TRAYOPTSMALLICONS: u32 = 1130;
pub const IDC_TASKBAR_LOC_LABEL: u32 = 1140;
pub const IDC_TASKBAR_LOCATION: u32 = 1141;
pub const IDC_TASKBAR_COMBINE_LABEL: u32 = 1142;
pub const IDC_TASKBAR_COMBINE: u32 = 1143;
pub const IDC_NOTIFY_AREA_GRP: u32 = 1144;
pub const IDC_NOTIFY_AREA_DESC: u32 = 1145;
pub const IDC_NOTIFY_CUSTOMIZE: u32 = 1146;
pub const IDC_AERO_PEEK_GRP: u32 = 1147;
pub const IDC_AERO_PEEK_DESC: u32 = 1148;
pub const IDC_AERO_PEEK_ENABLE: u32 = 1149;

// Dialog 205 (Start Menu) control IDs.
pub const IDC_STARTMENU_DESC: u32 = 1150;
pub const IDC_STARTMENU_CUSTOMIZE: u32 = 1151;
pub const IDC_POWER_ACTION_LABEL: u32 = 1152;
pub const IDC_POWER_ACTION_COMBO: u32 = 1153;
pub const IDC_PRIVACY_GRP: u32 = 1154;
pub const IDC_STORE_RECENT_PROGS: u32 = 1155;
pub const IDC_STORE_RECENT_ITEMS: u32 = 1156;

// Dialog 1135 (Customize Start Menu) control IDs.
pub const IDC_STARTMENU_TREE: u32 = 1123;
pub const IDC_CUST_DESC: u32 = 1200;
pub const IDC_STARTMENU_SIZE_GRP: u32 = 1201;
pub const IDC_RECENT_PROGS_LABEL: u32 = 1202;
pub const IDC_RECENT_PROGS_EDIT: u32 = 1203;
pub const IDC_JUMPLIST_ITEMS_LABEL: u32 = 1204;
pub const IDC_JUMPLIST_ITEMS_EDIT: u32 = 1205;
pub const IDC_STARTMENU_DEFAULTS: u32 = 1206;

// Dialog 1136 (Toolbars) control IDs.
pub const IDC_TOOLBARS_DESC: u32 = 1250;
pub const IDC_TOOLBARS_LIST: u32 = 1251;
pub const IDC_TB_ADDRESS: u32 = 1252;
pub const IDC_TB_LINKS: u32 = 1253;
pub const IDC_TB_TABLET: u32 = 1254;
pub const IDC_TB_DESKTOP: u32 = 1255;

// Dialog 7 (Notification Area Icons) control IDs.
pub const IDC_NOTIFY_HEADER: u32 = 1300;
pub const IDC_NOTIFY_LIST: u32 = 1301;
pub const IDC_NOTIFY_ALWAYS_SHOW: u32 = 1302;
pub const IDC_NOTIFY_RESTORE: u32 = 1303;

// Dialog 20 (File Name Warning) control IDs.
pub const IDC_RENAME: u32 = 1006;
pub const IDC_WARNING_TEXT: u32 = 1007;
pub const IDC_SKIP_FILENAME_CHECK: u32 = 4610;

// Common WM_NOTIFY codes.
pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD;
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B;
pub const TVN_SELCHANGEDW: u32 = 0xFFFF_FE6D;
pub const PSN_APPLY: u32 = 0xFFFF_FF36;
pub const PSN_RESET: u32 = 0xFFFF_FF35;

// Win32 window and control style constants.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;
const DS_FIXEDSYS: u32 = 0x0000_0008;
const DS_SHELLFONT: u32 = DS_SETFONT | DS_FIXEDSYS;
const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
const ES_NUMBER: u32 = 0x0000_2000;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const SS_LEFT: u32 = 0x0000_0000;
const SS_ICON: u32 = 0x0000_0003;
const TVS_HASBUTTONS: u32 = 0x0000_0001;
const TVS_HASLINES: u32 = 0x0000_0002;
const TVS_LINESATROOT: u32 = 0x0000_0004;
const TVS_CHECKBOXES: u32 = 0x0000_0100;
const LVS_REPORT: u32 = 0x0000_0001;
const LVS_SINGLESEL: u32 = 0x0000_0004;
const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

// Menu item flags.
const MF_STRING: u32 = 0x0000_0000;
const MF_POPUP: u32 = 0x0000_0010;
const MF_END: u32 = 0x0000_0080;
const MF_SEPARATOR: u32 = 0x0000_0800;

/// Dialog 6: Taskbar property page (`Taskbar and Start Menu Properties`).
pub const DLG_TASKBAR_PROPS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TASKBAR_APPEARANCE_GRP,
        class_name: "BUTTON",
        text: "Taskbar appearance",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 96,
    },
    RecompControlSpec {
        id: IDC_LOCK_TASKBAR,
        class_name: "BUTTON",
        text: "&Lock the taskbar",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 20,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TRAYOPTAUTOHIDE,
        class_name: "BUTTON",
        text: "A&uto-hide the taskbar",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 34,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TRAYOPTSMALLICONS,
        class_name: "BUTTON",
        text: "Use s&mall icons",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 48,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TASKBAR_LOC_LABEL,
        class_name: "STATIC",
        text: "Taskbar &location on screen:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 66,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TASKBAR_LOCATION,
        class_name: "COMBOBOX",
        text: "Bottom",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 114,
        y: 64,
        cx: 123,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_TASKBAR_COMBINE_LABEL,
        class_name: "STATIC",
        text: "Taskbar &buttons:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 84,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TASKBAR_COMBINE,
        class_name: "COMBOBOX",
        text: "Always combine, hide labels",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 114,
        y: 82,
        cx: 123,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_NOTIFY_AREA_GRP,
        class_name: "BUTTON",
        text: "Notification area",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 108,
        cx: 238,
        cy: 46,
    },
    RecompControlSpec {
        id: IDC_NOTIFY_AREA_DESC,
        class_name: "STATIC",
        text: "Customize which icons and notifications appear on the taskbar.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 121,
        cx: 156,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_NOTIFY_CUSTOMIZE,
        class_name: "BUTTON",
        text: "&Customize...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 178,
        y: 122,
        cx: 59,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AERO_PEEK_GRP,
        class_name: "BUTTON",
        text: "Preview desktop with Aero Peek",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 159,
        cx: 238,
        cy: 62,
    },
    RecompControlSpec {
        id: IDC_AERO_PEEK_DESC,
        class_name: "STATIC",
        text: "Temporarily view the desktop when you move your mouse to the Show desktop button at the end of the taskbar.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 172,
        cx: 222,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_AERO_PEEK_ENABLE,
        class_name: "BUTTON",
        text: "Use Aero &Peek to preview the desktop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 202,
        cx: 220,
        cy: 10,
    },
];

pub const DLG_TASKBAR_PROPS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TASKBAR_PROPS,
    title: "Taskbar",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 228,
    controls: DLG_TASKBAR_PROPS_CONTROLS,
};

/// Dialog 205: Start Menu property page (`Taskbar and Start Menu Properties`).
pub const DLG_STARTMENU_PROPS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STARTMENU_DESC,
        class_name: "STATIC",
        text: "To customize how links, icons, and menus look and behave on the Start menu, click Customize.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 10,
        cx: 172,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_STARTMENU_CUSTOMIZE,
        class_name: "BUTTON",
        text: "&Customize...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 186,
        y: 12,
        cx: 59,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_POWER_ACTION_LABEL,
        class_name: "STATIC",
        text: "Po&wer button action:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 48,
        cx: 82,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_POWER_ACTION_COMBO,
        class_name: "COMBOBOX",
        text: "Shut down",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 94,
        y: 46,
        cx: 112,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_PRIVACY_GRP,
        class_name: "BUTTON",
        text: "Privacy",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 72,
        cx: 238,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_STORE_RECENT_PROGS,
        class_name: "BUTTON",
        text: "Store and display &recently opened programs in the Start menu",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 86,
        cx: 222,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_STORE_RECENT_ITEMS,
        class_name: "BUTTON",
        text: "Store and display recently opened &items in the Start menu and the taskbar",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 15,
        y: 106,
        cx: 222,
        cy: 16,
    },
];

pub const DLG_STARTMENU_PROPS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STARTMENU_PROPS,
    title: "Start Menu",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 228,
    controls: DLG_STARTMENU_PROPS_CONTROLS,
};

/// Dialog 1135: Customize Start Menu modal dialog.
pub const DLG_CUSTOMIZE_STARTMENU_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CUST_DESC,
        class_name: "STATIC",
        text: "You can customize how links, icons, and menus look and behave on the Start menu.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_STARTMENU_TREE,
        class_name: "SysTreeView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | TVS_HASBUTTONS
            | TVS_HASLINES
            | TVS_LINESATROOT
            | TVS_CHECKBOXES,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 28,
        cx: 238,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_STARTMENU_SIZE_GRP,
        class_name: "BUTTON",
        text: "Start menu size",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 154,
        cx: 238,
        cy: 52,
    },
    RecompControlSpec {
        id: IDC_RECENT_PROGS_LABEL,
        class_name: "STATIC",
        text: "&Number of recent programs to display:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 169,
        cx: 170,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RECENT_PROGS_EDIT,
        class_name: "EDIT",
        text: "10",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 194,
        y: 167,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_JUMPLIST_ITEMS_LABEL,
        class_name: "STATIC",
        text: "Number of recent items to display in &Jump Lists:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 187,
        cx: 170,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_JUMPLIST_ITEMS_EDIT,
        class_name: "EDIT",
        text: "10",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 194,
        y: 185,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STARTMENU_DEFAULTS,
        class_name: "BUTTON",
        text: "Use &Default Settings",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 215,
        cx: 88,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 141,
        y: 215,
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
        y: 215,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CUSTOMIZE_STARTMENU: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CUSTOMIZE_STARTMENU,
    title: "Customize Start Menu",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 236,
    controls: DLG_CUSTOMIZE_STARTMENU_CONTROLS,
};

/// Dialog 1136: Toolbars property page (`Taskbar and Start Menu Properties`).
pub const DLG_TOOLBARS_PROPS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TOOLBARS_DESC,
        class_name: "STATIC",
        text: "Select which toolbars to add to the taskbar.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 10,
        cx: 238,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_TOOLBARS_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 26,
        cx: 238,
        cy: 112,
    },
    RecompControlSpec {
        id: IDC_TB_ADDRESS,
        class_name: "BUTTON",
        text: "&Address",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 146,
        cx: 110,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TB_LINKS,
        class_name: "BUTTON",
        text: "&Links",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 160,
        cx: 110,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TB_TABLET,
        class_name: "BUTTON",
        text: "&Tablet PC Input Panel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 174,
        cx: 160,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TB_DESKTOP,
        class_name: "BUTTON",
        text: "&Desktop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 188,
        cx: 110,
        cy: 10,
    },
];

pub const DLG_TOOLBARS_PROPS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TOOLBARS_PROPS,
    title: "Toolbars",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 228,
    controls: DLG_TOOLBARS_PROPS_CONTROLS,
};

/// Dialog 7: Notification Area Icons customization dialog.
pub const DLG_NOTIFY_CUSTOMIZE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NOTIFY_HEADER,
        class_name: "STATIC",
        text: "Select which icons and notifications appear on the taskbar.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 238,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NOTIFY_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 25,
        cx: 238,
        cy: 158,
    },
    RecompControlSpec {
        id: IDC_NOTIFY_ALWAYS_SHOW,
        class_name: "BUTTON",
        text: "&Always show all icons and notifications on the taskbar",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 190,
        cx: 238,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NOTIFY_RESTORE,
        class_name: "BUTTON",
        text: "&Restore default icon behaviors",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 215,
        cx: 118,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 141,
        y: 215,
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
        y: 215,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_NOTIFY_CUSTOMIZE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NOTIFY_CUSTOMIZE,
    title: "Notification Area Icons",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 236,
    controls: DLG_NOTIFY_CUSTOMIZE_CONTROLS,
};

/// Dialog 20: File Name Warning dialog (shown on `C:\Program` conflict at startup).
pub const DLG_FILE_NAME_WARNING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_WARNING_TEXT,
        class_name: "STATIC",
        text: "There is a file or folder on your computer called \"%s\" which could cause certain applications to not function correctly.  Renaming it to \"%s\" would solve this problem.  Would you like to rename it now?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 36,
        y: 7,
        cx: 229,
        cy: 38,
    },
    RecompControlSpec {
        id: IDC_SKIP_FILENAME_CHECK,
        class_name: "BUTTON",
        text: "&Don't perform this check at startup",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 36,
        y: 49,
        cx: 229,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RENAME,
        class_name: "BUTTON",
        text: "&Rename",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 161,
        y: 65,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDIGNORE,
        class_name: "BUTTON",
        text: "&Ignore",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 215,
        y: 65,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FILE_NAME_WARNING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FILE_NAME_WARNING,
    title: "File Name Warning",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 272,
    cy: 86,
    controls: DLG_FILE_NAME_WARNING_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_TASKBAR_PROPS,
    &DLG_NOTIFY_CUSTOMIZE,
    &DLG_FILE_NAME_WARNING,
    &DLG_STARTMENU_PROPS,
    &DLG_CUSTOMIZE_STARTMENU,
    &DLG_TOOLBARS_PROPS,
];

/// Menu 204: Start Orb right-click context menu.
pub const MENU_START_ORB_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: TRAYCMD_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_OPEN_EXPLORER,
        flags: MF_STRING | MF_END,
        text: "&Open Windows Explorer",
        children: &[],
    },
];

/// Toolbars submenu inside Menu 205 (Taskbar context menu).
pub const MENU_TASKBAR_TOOLBARS_SUB: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: TRAYCMD_TOOLBAR_ADDRESS,
        flags: MF_STRING,
        text: "&Address",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TOOLBAR_LINKS,
        flags: MF_STRING,
        text: "&Links",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TOOLBAR_TABLET,
        flags: MF_STRING,
        text: "&Tablet PC Input Panel",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TOOLBAR_DESKTOP,
        flags: MF_STRING,
        text: "&Desktop",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TOOLBAR_NEW,
        flags: MF_STRING | MF_END,
        text: "&New toolbar...",
        children: &[],
    },
];

/// Menu 205: Taskbar right-click context menu (Windows 7 Aero).
pub const MENU_TASKBAR_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Toolbars",
        children: MENU_TASKBAR_TOOLBARS_SUB,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_CASCADE,
        flags: MF_STRING,
        text: "Ca&scade windows",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_SHOW_STACKED,
        flags: MF_STRING,
        text: "Show windows s&tacked",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_SHOW_SIDE_BY_SIDE,
        flags: MF_STRING,
        text: "Show windows side by s&ide",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_SHOW_DESKTOP,
        flags: MF_STRING,
        text: "&Show the desktop",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_UNDO_ARRANGE,
        flags: MF_STRING,
        text: "&Undo",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TASKMAN,
        flags: MF_STRING,
        text: "Start Tas&k Manager",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_LOCK_TASKBAR,
        flags: MF_STRING,
        text: "&Lock the taskbar",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_PROPERTIES,
        flags: MF_STRING | MF_END,
        text: "P&roperties",
        children: &[],
    },
];

/// Menu 206: Start Menu Shut Down split button flyout menu.
pub const MENU_POWER_SPLIT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: STARTCMD_SWITCH_USER,
        flags: MF_STRING,
        text: "S&witch user",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_LOGOFF,
        flags: MF_STRING,
        text: "&Log off",
        children: &[],
    },
    RecompMenuItem {
        id: STARTCMD_LOCK,
        flags: MF_STRING,
        text: "Loc&k",
        children: &[],
    },
    RecompMenuItem {
        id: STARTCMD_RESTART,
        flags: MF_STRING,
        text: "&Restart",
        children: &[],
    },
    RecompMenuItem {
        id: STARTCMD_SLEEP,
        flags: MF_STRING,
        text: "&Sleep",
        children: &[],
    },
    RecompMenuItem {
        id: STARTCMD_HIBERNATE,
        flags: MF_STRING,
        text: "&Hibernate",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_SHUTDOWN,
        flags: MF_STRING | MF_END,
        text: "Sh&ut down",
        children: &[],
    },
];

/// Menu 210: Taskbar Superbar group / Jump List window menu.
pub const MENU_TASKBAR_GROUP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: TRAYCMD_GROUP_RESTORE,
        flags: MF_STRING,
        text: "&Restore",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_GROUP_MINIMIZE,
        flags: MF_STRING,
        text: "&Minimize",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_GROUP_MAXIMIZE,
        flags: MF_STRING,
        text: "Ma&ximize",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_PIN_TASKBAR,
        flags: MF_STRING,
        text: "&Pin this program to taskbar",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_GROUP_CLOSE,
        flags: MF_STRING | MF_END,
        text: "Close &all windows",
        children: &[],
    },
];

/// Menu 211: Aero Peek Show Desktop button context menu.
pub const MENU_SHOW_DESKTOP_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: TRAYCMD_SHOW_DESKTOP,
        flags: MF_STRING,
        text: "&Show desktop",
        children: &[],
    },
    RecompMenuItem {
        id: TRAYCMD_TOGGLE_AERO_PEEK,
        flags: MF_STRING | MF_END,
        text: "&Peek at desktop",
        children: &[],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (204, MENU_START_ORB_CONTEXT),
    (205, MENU_TASKBAR_CONTEXT),
    (206, MENU_POWER_SPLIT),
    (210, MENU_TASKBAR_GROUP),
    (211, MENU_SHOW_DESKTOP_CONTEXT),
];

/// Accelerator table 251 (`RT_ACCELERATOR`) for Windows 7 `explorer.exe`.
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x0010, key: 0x0073, cmd: TRAYCMD_START_HOTKEY as u16 },
    RecompAccel { virt: 0x0003, key: 0x0009, cmd: TRAYCMD_CYCLE_FOCUS as u16 },
    RecompAccel { virt: 0x0007, key: 0x0009, cmd: TRAYCMD_CYCLE_FOCUS as u16 },
    RecompAccel { virt: 0x000B, key: 0x0009, cmd: TRAYCMD_CYCLE_FOCUS as u16 },
    RecompAccel { virt: 0x000F, key: 0x0009, cmd: TRAYCMD_CYCLE_FOCUS as u16 },
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: TRAYCMD_REFRESH as u16 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: TRAYCMD_CYCLE_FOCUS as u16 },
    RecompAccel { virt: 0x0013, key: 0x000D, cmd: TRAYCMD_PROPERTIES as u16 },
    RecompAccel { virt: 0x000B, key: 0x005A, cmd: TRAYCMD_UNDO_ARRANGE as u16 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: TRAYCMD_FIND_FILES as u16 },
    RecompAccel { virt: 0x0013, key: 0x004D, cmd: TRAYCMD_MINIMIZE_ALL_HOTKEY as u16 },
    RecompAccel { virt: 0x000F, key: 0x001B, cmd: TRAYCMD_TASKMAN as u16 },
    RecompAccel { virt: 0x0013, key: 0x0044, cmd: TRAYCMD_SHOW_DESKTOP as u16 },
    RecompAccel { virt: 0x0013, key: 0x0020, cmd: TRAYCMD_AERO_PEEK_PREVIEW as u16 },
    RecompAccel { virt: 0x0013, key: 0x0045, cmd: TRAYCMD_OPEN_EXPLORER as u16 },
    RecompAccel { virt: 0x0013, key: 0x0052, cmd: TRAYCMD_RUN as u16 },
];

/// Core Windows 7 `explorer.exe.mui` string table entries.
pub const STRING_TABLE: &[(u32, &str)] = &[
    (509, "Windows Explorer"),
    (578, "Start"),
    (580, "Notification Chevron"),
    (581, "Show desktop"),
    (732, "Search programs and files"),
    (810, "Taskbar and Start Menu Properties"),
    (811, "Shut down"),
    (812, "All Programs"),
    (813, "Running applications"),
    (814, "System Promoted Notification Area"),
    (815, "User Promoted Notification Area"),
    (816, "Aero Peek"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRING_TABLE
        .iter()
        .find_map(|&(sid, text)| if sid == id { Some(text) } else { None })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskbarEdge {
    Bottom,
    Left,
    Top,
    Right,
}

impl TaskbarEdge {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Bottom => "Bottom",
            Self::Left => "Left",
            Self::Top => "Top",
            Self::Right => "Right",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Bottom => Self::Left,
            Self::Left => Self::Top,
            Self::Top => Self::Right,
            Self::Right => Self::Bottom,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskbarCombineMode {
    AlwaysCombineHideLabels,
    CombineWhenFull,
    NeverCombine,
}

impl TaskbarCombineMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::AlwaysCombineHideLabels => "Always combine, hide labels",
            Self::CombineWhenFull => "Combine when taskbar is full",
            Self::NeverCombine => "Never combine",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::AlwaysCombineHideLabels => Self::CombineWhenFull,
            Self::CombineWhenFull => Self::NeverCombine,
            Self::NeverCombine => Self::AlwaysCombineHideLabels,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartPowerAction {
    ShutDown,
    SwitchUser,
    LogOff,
    Lock,
    Restart,
    Sleep,
    Hibernate,
}

impl StartPowerAction {
    pub const fn label(self) -> &'static str {
        match self {
            Self::ShutDown => "Shut down",
            Self::SwitchUser => "Switch user",
            Self::LogOff => "Log off",
            Self::Lock => "Lock",
            Self::Restart => "Restart",
            Self::Sleep => "Sleep",
            Self::Hibernate => "Hibernate",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::ShutDown => Self::SwitchUser,
            Self::SwitchUser => Self::LogOff,
            Self::LogOff => Self::Lock,
            Self::Lock => Self::Restart,
            Self::Restart => Self::Sleep,
            Self::Sleep => Self::Hibernate,
            Self::Hibernate => Self::ShutDown,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayFocusRegion {
    StartOrb,
    TaskList,
    TrayNotify,
    ShowDesktopButton,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayUndoAction {
    Cascade,
    Stacked,
    SideBySide,
    MinimizeAll,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellRestrictions {
    pub no_run: bool,
    pub no_set_taskbar: bool,
    pub no_find: bool,
    pub no_tray_context_menu: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExplorerAction {
    OpenStartMenu,
    CloseStartMenu,
    OpenRunDialog,
    OpenWindowsExplorer,
    CascadeWindows,
    ShowWindowsStacked,
    ShowWindowsSideBySide,
    ShowDesktop { desktop_shown: bool },
    ToggleAeroPeekPreview { active: bool },
    MinimizeAllWindows,
    UndoWindowArrange(TrayUndoAction),
    LaunchProcess(&'static str),
    RunControlPanel(&'static str),
    PowerAction(StartPowerAction),
    ToggleToolbar(&'static str, bool),
    OpenNewToolbarDialog,
    PinFocusedApp,
    CloseTaskGroup,
    RestoreTaskGroup,
    MinimizeTaskGroup,
    MaximizeTaskGroup,
    RefreshTray,
    OpenSearch,
    RenameFile { from: String, to: String },
}

/// Live Windows 7 Aero Explorer (`explorer.exe`) state machine and Win32 HWND shell tree.
#[derive(Clone, Debug)]
pub struct Win7ExplorerRecomp {
    pub screen_width: i32,
    pub screen_height: i32,
    pub tray_hwnd: RecompHwnd,
    pub start_orb_hwnd: RecompHwnd,
    pub task_list_hwnd: RecompHwnd,
    pub tray_notify_hwnd: RecompHwnd,
    pub tray_clock_hwnd: RecompHwnd,
    pub show_desktop_hwnd: RecompHwnd,
    pub lock_taskbar: bool,
    pub auto_hide: bool,
    pub small_icons: bool,
    pub edge: TaskbarEdge,
    pub combine_mode: TaskbarCombineMode,
    pub aero_peek_enabled: bool,
    pub aero_peek_active: bool,
    pub desktop_shown: bool,
    pub power_action: StartPowerAction,
    pub store_recent_programs: bool,
    pub store_recent_items: bool,
    pub recent_programs_count: u32,
    pub jumplist_items_count: u32,
    pub always_show_tray_icons: bool,
    pub toolbar_address: bool,
    pub toolbar_links: bool,
    pub toolbar_tablet: bool,
    pub toolbar_desktop: bool,
    pub start_menu_open: bool,
    pub focus_region: TrayFocusRegion,
    pub last_undo_action: Option<TrayUndoAction>,
    pub restrictions: ShellRestrictions,
    pub active_dialog: Option<RecompDialogTree>,
    pub warning_paths: Option<(String, String)>,
    pub skip_filename_check: bool,
    pub last_dialog_result: Option<u32>,
    pub last_notify_event: Option<(u32, u32)>,
    pub pending_actions: Vec<ExplorerAction>,
    next_dialog_hwnd: u32,
}

impl Default for Win7ExplorerRecomp {
    fn default() -> Self {
        Self::new(1280, 720)
    }
}

impl Win7ExplorerRecomp {
    pub fn new(screen_width: i32, screen_height: i32) -> Self {
        let mut this = Self {
            screen_width,
            screen_height,
            tray_hwnd: RecompHwnd {
                hwnd: 0x0001_0010,
                control_id: 0,
                class_name: "Shell_TrayWnd",
                text: String::new(),
                style: WS_POPUP | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 0, h: 0 },
                visible: true,
                enabled: true,
                checked: false,
            },
            start_orb_hwnd: RecompHwnd {
                hwnd: 0x0001_0011,
                control_id: TRAYCMD_START_BUTTON,
                class_name: "Button",
                text: "Start".to_string(),
                style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 54, h: 40 },
                visible: true,
                enabled: true,
                checked: false,
            },
            task_list_hwnd: RecompHwnd {
                hwnd: 0x0001_0012,
                control_id: 0,
                class_name: "MSTaskListWClass",
                text: "Running applications".to_string(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 0, h: 0 },
                visible: true,
                enabled: true,
                checked: false,
            },
            tray_notify_hwnd: RecompHwnd {
                hwnd: 0x0001_0013,
                control_id: 0,
                class_name: "TrayNotifyWnd",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 0, h: 0 },
                visible: true,
                enabled: true,
                checked: false,
            },
            tray_clock_hwnd: RecompHwnd {
                hwnd: 0x0001_0014,
                control_id: 0,
                class_name: "TrayClockWClass",
                text: "12:00 PM".to_string(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 72, h: 40 },
                visible: true,
                enabled: true,
                checked: false,
            },
            show_desktop_hwnd: RecompHwnd {
                hwnd: 0x0001_0015,
                control_id: TRAYCMD_SHOW_DESKTOP,
                class_name: "TrayShowDesktopButtonWClass",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 15, h: 40 },
                visible: true,
                enabled: true,
                checked: false,
            },
            lock_taskbar: true,
            auto_hide: false,
            small_icons: false,
            edge: TaskbarEdge::Bottom,
            combine_mode: TaskbarCombineMode::AlwaysCombineHideLabels,
            aero_peek_enabled: true,
            aero_peek_active: false,
            desktop_shown: false,
            power_action: StartPowerAction::ShutDown,
            store_recent_programs: true,
            store_recent_items: true,
            recent_programs_count: 10,
            jumplist_items_count: 10,
            always_show_tray_icons: false,
            toolbar_address: false,
            toolbar_links: false,
            toolbar_tablet: false,
            toolbar_desktop: false,
            start_menu_open: false,
            focus_region: TrayFocusRegion::TaskList,
            last_undo_action: None,
            restrictions: ShellRestrictions::default(),
            active_dialog: None,
            warning_paths: None,
            skip_filename_check: false,
            last_dialog_result: None,
            last_notify_event: None,
            pending_actions: Vec::new(),
            next_dialog_hwnd: 0x0002_0000,
        };
        this.wm_size(screen_width, screen_height);
        this
    }

    pub fn taskbar_thickness(&self) -> i32 {
        if self.small_icons { 30 } else { 40 }
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    /// Recomputes `Shell_TrayWnd` and child HWND rects for a desktop `WM_SIZE`.
    pub fn wm_size(&mut self, width: i32, height: i32) {
        self.screen_width = width.max(320);
        self.screen_height = height.max(240);
        let bar = self.taskbar_thickness();
        let orb_w = if self.small_icons { 44 } else { 54 };
        let show_desk_w = 15;
        let clock_w = 72;
        let notify_w = 148;

        match self.edge {
            TaskbarEdge::Bottom | TaskbarEdge::Top => {
                let y = if self.edge == TaskbarEdge::Bottom {
                    self.screen_height - bar
                } else {
                    0
                };
                self.tray_hwnd.rect = PxRect {
                    x: 0,
                    y,
                    w: self.screen_width,
                    h: bar,
                };
                self.start_orb_hwnd.rect = PxRect {
                    x: 0,
                    y,
                    w: orb_w,
                    h: bar,
                };
                self.show_desktop_hwnd.rect = PxRect {
                    x: self.screen_width - show_desk_w,
                    y,
                    w: show_desk_w,
                    h: bar,
                };
                self.tray_notify_hwnd.rect = PxRect {
                    x: (self.screen_width - show_desk_w - notify_w).max(orb_w),
                    y,
                    w: notify_w,
                    h: bar,
                };
                self.tray_clock_hwnd.rect = PxRect {
                    x: (self.screen_width - show_desk_w - clock_w).max(orb_w),
                    y,
                    w: clock_w,
                    h: bar,
                };
                let task_x = orb_w + 4;
                let task_w = (self.tray_notify_hwnd.rect.x - task_x - 4).max(40);
                self.task_list_hwnd.rect = PxRect {
                    x: task_x,
                    y,
                    w: task_w,
                    h: bar,
                };
            }
            TaskbarEdge::Left | TaskbarEdge::Right => {
                let side_w = if self.small_icons { 62 } else { 78 };
                let x = if self.edge == TaskbarEdge::Right {
                    self.screen_width - side_w
                } else {
                    0
                };
                self.tray_hwnd.rect = PxRect {
                    x,
                    y: 0,
                    w: side_w,
                    h: self.screen_height,
                };
                self.start_orb_hwnd.rect = PxRect {
                    x,
                    y: 0,
                    w: side_w,
                    h: bar,
                };
                self.show_desktop_hwnd.rect = PxRect {
                    x,
                    y: self.screen_height - 15,
                    w: side_w,
                    h: 15,
                };
                self.tray_notify_hwnd.rect = PxRect {
                    x,
                    y: (self.screen_height - 15 - 88).max(bar),
                    w: side_w,
                    h: 88,
                };
                self.tray_clock_hwnd.rect = PxRect {
                    x,
                    y: (self.screen_height - 15 - 38).max(bar),
                    w: side_w,
                    h: 38,
                };
                let task_y = bar + 4;
                let task_h = (self.tray_notify_hwnd.rect.y - task_y - 4).max(40);
                self.task_list_hwnd.rect = PxRect {
                    x,
                    y: task_y,
                    w: side_w,
                    h: task_h,
                };
            }
        }
    }

    /// Instantiates a Windows 7 `explorer.exe` dialog in exact `DLGTEMPLATE` HWND order
    /// using `DialogBaseUnits::SEGOE_UI_9` and runs its `WM_INITDIALOG` setup.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::SEGOE_UI_9);

        match res_id {
            IDD_TASKBAR_PROPS => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_LOCK_TASKBAR => c.checked = self.lock_taskbar,
                        IDC_TRAYOPTAUTOHIDE => c.checked = self.auto_hide,
                        IDC_TRAYOPTSMALLICONS => c.checked = self.small_icons,
                        IDC_TASKBAR_LOCATION => c.text = self.edge.label().to_string(),
                        IDC_TASKBAR_COMBINE => c.text = self.combine_mode.label().to_string(),
                        IDC_AERO_PEEK_ENABLE => c.checked = self.aero_peek_enabled,
                        _ => {}
                    }
                }
            }
            IDD_STARTMENU_PROPS => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_POWER_ACTION_COMBO => c.text = self.power_action.label().to_string(),
                        IDC_STORE_RECENT_PROGS => c.checked = self.store_recent_programs,
                        IDC_STORE_RECENT_ITEMS => c.checked = self.store_recent_items,
                        _ => {}
                    }
                }
            }
            IDD_CUSTOMIZE_STARTMENU => {
                tree.set_dlg_item_text(
                    IDC_RECENT_PROGS_EDIT,
                    self.recent_programs_count.to_string(),
                );
                tree.set_dlg_item_text(
                    IDC_JUMPLIST_ITEMS_EDIT,
                    self.jumplist_items_count.to_string(),
                );
            }
            IDD_TOOLBARS_PROPS => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_TB_ADDRESS => c.checked = self.toolbar_address,
                        IDC_TB_LINKS => c.checked = self.toolbar_links,
                        IDC_TB_TABLET => c.checked = self.toolbar_tablet,
                        IDC_TB_DESKTOP => c.checked = self.toolbar_desktop,
                        _ => {}
                    }
                }
            }
            IDD_NOTIFY_CUSTOMIZE => {
                for c in &mut tree.children {
                    if c.control_id == IDC_NOTIFY_ALWAYS_SHOW {
                        c.checked = self.always_show_tray_icons;
                    }
                }
            }
            IDD_FILE_NAME_WARNING => {
                if let Some((ref existing, ref suggested)) = self.warning_paths {
                    if let Some(fmt) = tree.get_dlg_item_text(IDC_WARNING_TEXT) {
                        let formatted = fmt
                            .replacen("%s", existing, 1)
                            .replacen("%s", suggested, 1);
                        tree.set_dlg_item_text(IDC_WARNING_TEXT, formatted);
                    }
                }
                for c in &mut tree.children {
                    if c.control_id == IDC_SKIP_FILENAME_CHECK {
                        c.checked = self.skip_filename_check;
                    }
                }
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn open_filename_warning(
        &mut self,
        existing_path: &str,
        suggested_path: &str,
    ) -> &RecompDialogTree {
        self.warning_paths = Some((existing_path.to_string(), suggested_path.to_string()));
        self.open_dialog(IDD_FILE_NAME_WARNING)
            .expect("IDD_FILE_NAME_WARNING is embedded")
    }

    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    /// Dispatches `WM_NOTIFY` notifications (`PSN_APPLY`, `PSN_RESET`, tree/list selection).
    pub fn wm_notify(&mut self, control_id: u32, code: u32) -> bool {
        self.last_notify_event = Some((control_id, code));
        match code {
            PSN_APPLY => self.apply_active_dialog(),
            PSN_RESET => {
                self.last_dialog_result = Some(IDCANCEL);
                self.active_dialog = None;
                true
            }
            TVN_SELCHANGEDW | LVN_ITEMCHANGED | NM_CLICK | NM_DBLCLK => {
                self.active_dialog
                    .as_ref()
                    .is_some_and(|d| d.children.iter().any(|c| c.control_id == control_id))
            }
            _ => false,
        }
    }

    /// Applies pending edits from the active property page or modal dialog.
    pub fn apply_active_dialog(&mut self) -> bool {
        let Some(dlg) = self.active_dialog.as_ref() else {
            return false;
        };
        let res_id = dlg.dialog_res_id;
        match res_id {
            IDD_TASKBAR_PROPS => {
                for c in &dlg.children {
                    match c.control_id {
                        IDC_LOCK_TASKBAR => self.lock_taskbar = c.checked,
                        IDC_TRAYOPTAUTOHIDE => self.auto_hide = c.checked,
                        IDC_TRAYOPTSMALLICONS => self.small_icons = c.checked,
                        IDC_AERO_PEEK_ENABLE => self.aero_peek_enabled = c.checked,
                        _ => {}
                    }
                }
                let (w, h) = (self.screen_width, self.screen_height);
                self.wm_size(w, h);
                self.last_dialog_result = Some(IDOK);
                true
            }
            IDD_STARTMENU_PROPS => {
                for c in &dlg.children {
                    match c.control_id {
                        IDC_STORE_RECENT_PROGS => self.store_recent_programs = c.checked,
                        IDC_STORE_RECENT_ITEMS => self.store_recent_items = c.checked,
                        _ => {}
                    }
                }
                self.last_dialog_result = Some(IDOK);
                true
            }
            IDD_CUSTOMIZE_STARTMENU => {
                if let Some(s) = dlg.get_dlg_item_text(IDC_RECENT_PROGS_EDIT) {
                    if let Ok(v) = s.trim().parse::<u32>() {
                        self.recent_programs_count = v.min(30);
                    }
                }
                if let Some(s) = dlg.get_dlg_item_text(IDC_JUMPLIST_ITEMS_EDIT) {
                    if let Ok(v) = s.trim().parse::<u32>() {
                        self.jumplist_items_count = v.min(60);
                    }
                }
                self.last_dialog_result = Some(IDOK);
                self.active_dialog = None;
                true
            }
            IDD_TOOLBARS_PROPS => {
                for c in &dlg.children {
                    match c.control_id {
                        IDC_TB_ADDRESS => self.toolbar_address = c.checked,
                        IDC_TB_LINKS => self.toolbar_links = c.checked,
                        IDC_TB_TABLET => self.toolbar_tablet = c.checked,
                        IDC_TB_DESKTOP => self.toolbar_desktop = c.checked,
                        _ => {}
                    }
                }
                self.last_dialog_result = Some(IDOK);
                true
            }
            IDD_NOTIFY_CUSTOMIZE => {
                for c in &dlg.children {
                    if c.control_id == IDC_NOTIFY_ALWAYS_SHOW {
                        self.always_show_tray_icons = c.checked;
                    }
                }
                self.last_dialog_result = Some(IDOK);
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_COMMAND` for both `Shell_TrayWnd` and any active Win7 Explorer dialog.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        if let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) {
            if self.dispatch_dialog_command(res_id, cmd_id) {
                return true;
            }
        }

        match cmd_id {
            TRAYCMD_START_BUTTON | TRAYCMD_START_HOTKEY => {
                self.start_orb_hwnd.checked = !self.start_menu_open;
                self.wm_command(TRAYCMD_START_POPUP)
            }
            TRAYCMD_START_POPUP => {
                self.start_menu_open = !self.start_menu_open;
                self.start_orb_hwnd.checked = self.start_menu_open;
                self.pending_actions.push(if self.start_menu_open {
                    ExplorerAction::OpenStartMenu
                } else {
                    ExplorerAction::CloseStartMenu
                });
                true
            }
            TRAYCMD_RUN => {
                if self.restrictions.no_run {
                    return false;
                }
                self.pending_actions.push(ExplorerAction::OpenRunDialog);
                true
            }
            TRAYCMD_OPEN_EXPLORER => {
                self.pending_actions
                    .push(ExplorerAction::OpenWindowsExplorer);
                true
            }
            TRAYCMD_CASCADE => {
                self.desktop_shown = false;
                self.last_undo_action = Some(TrayUndoAction::Cascade);
                self.pending_actions.push(ExplorerAction::CascadeWindows);
                true
            }
            TRAYCMD_SHOW_STACKED => {
                self.desktop_shown = false;
                self.last_undo_action = Some(TrayUndoAction::Stacked);
                self.pending_actions
                    .push(ExplorerAction::ShowWindowsStacked);
                true
            }
            TRAYCMD_SHOW_SIDE_BY_SIDE => {
                self.desktop_shown = false;
                self.last_undo_action = Some(TrayUndoAction::SideBySide);
                self.pending_actions
                    .push(ExplorerAction::ShowWindowsSideBySide);
                true
            }
            TRAYCMD_SHOW_DESKTOP => {
                self.desktop_shown = !self.desktop_shown;
                self.aero_peek_active = false;
                self.pending_actions.push(ExplorerAction::ShowDesktop {
                    desktop_shown: self.desktop_shown,
                });
                true
            }
            TRAYCMD_TOGGLE_AERO_PEEK => {
                self.aero_peek_enabled = !self.aero_peek_enabled;
                if !self.aero_peek_enabled {
                    self.aero_peek_active = false;
                }
                true
            }
            TRAYCMD_AERO_PEEK_PREVIEW => {
                if !self.aero_peek_enabled {
                    return false;
                }
                self.aero_peek_active = !self.aero_peek_active;
                self.pending_actions
                    .push(ExplorerAction::ToggleAeroPeekPreview {
                        active: self.aero_peek_active,
                    });
                true
            }
            TRAYCMD_ADJUST_TIME => {
                self.pending_actions
                    .push(ExplorerAction::RunControlPanel("timedate.cpl"));
                true
            }
            TRAYCMD_PROPERTIES => {
                if self.restrictions.no_set_taskbar {
                    return false;
                }
                self.open_dialog(IDD_TASKBAR_PROPS).is_some()
            }
            TRAYCMD_CUSTOMIZE_NOTIFICATIONS => {
                if self.restrictions.no_set_taskbar {
                    return false;
                }
                self.open_dialog(IDD_NOTIFY_CUSTOMIZE).is_some()
            }
            TRAYCMD_LOCK_TASKBAR => {
                if self.restrictions.no_set_taskbar {
                    return false;
                }
                self.lock_taskbar = !self.lock_taskbar;
                true
            }
            TRAYCMD_MINIMIZE_ALL | TRAYCMD_MINIMIZE_ALL_HOTKEY => {
                self.desktop_shown = true;
                self.last_undo_action = Some(TrayUndoAction::MinimizeAll);
                self.pending_actions
                    .push(ExplorerAction::MinimizeAllWindows);
                true
            }
            TRAYCMD_UNDO_ARRANGE => {
                if let Some(undo) = self.last_undo_action.take() {
                    self.desktop_shown = false;
                    self.pending_actions
                        .push(ExplorerAction::UndoWindowArrange(undo));
                    true
                } else {
                    false
                }
            }
            TRAYCMD_TASKMAN => {
                self.pending_actions
                    .push(ExplorerAction::LaunchProcess("taskmgr.exe"));
                true
            }
            TRAYCMD_SHUTDOWN => {
                self.pending_actions
                    .push(ExplorerAction::PowerAction(StartPowerAction::ShutDown));
                true
            }
            TRAYCMD_LOGOFF => {
                self.pending_actions
                    .push(ExplorerAction::PowerAction(StartPowerAction::LogOff));
                true
            }
            STARTCMD_SWITCH_USER => {
                self.pending_actions
                    .push(ExplorerAction::PowerAction(StartPowerAction::SwitchUser));
                true
            }
            STARTCMD_LOCK => {
                self.pending_actions
                    .push(ExplorerAction::PowerAction(StartPowerAction::Lock));
                true
            }
            STARTCMD_RESTART => {
                self.pending_actions
                    .push(ExplorerAction::PowerAction(StartPowerAction::Restart));
                true
            }
            STARTCMD_SLEEP => {
                self.pending_actions
                    .push(ExplorerAction::PowerAction(StartPowerAction::Sleep));
                true
            }
            STARTCMD_HIBERNATE => {
                self.pending_actions
                    .push(ExplorerAction::PowerAction(StartPowerAction::Hibernate));
                true
            }
            TRAYCMD_TOOLBAR_ADDRESS => {
                self.toolbar_address = !self.toolbar_address;
                self.pending_actions.push(ExplorerAction::ToggleToolbar(
                    "Address",
                    self.toolbar_address,
                ));
                true
            }
            TRAYCMD_TOOLBAR_LINKS => {
                self.toolbar_links = !self.toolbar_links;
                self.pending_actions
                    .push(ExplorerAction::ToggleToolbar("Links", self.toolbar_links));
                true
            }
            TRAYCMD_TOOLBAR_TABLET => {
                self.toolbar_tablet = !self.toolbar_tablet;
                self.pending_actions.push(ExplorerAction::ToggleToolbar(
                    "Tablet PC Input Panel",
                    self.toolbar_tablet,
                ));
                true
            }
            TRAYCMD_TOOLBAR_DESKTOP => {
                self.toolbar_desktop = !self.toolbar_desktop;
                self.pending_actions.push(ExplorerAction::ToggleToolbar(
                    "Desktop",
                    self.toolbar_desktop,
                ));
                true
            }
            TRAYCMD_TOOLBAR_NEW => {
                self.pending_actions
                    .push(ExplorerAction::OpenNewToolbarDialog);
                true
            }
            TRAYCMD_PIN_TASKBAR => {
                self.pending_actions.push(ExplorerAction::PinFocusedApp);
                true
            }
            TRAYCMD_GROUP_RESTORE => {
                self.pending_actions.push(ExplorerAction::RestoreTaskGroup);
                true
            }
            TRAYCMD_GROUP_MINIMIZE => {
                self.pending_actions.push(ExplorerAction::MinimizeTaskGroup);
                true
            }
            TRAYCMD_GROUP_MAXIMIZE => {
                self.pending_actions.push(ExplorerAction::MaximizeTaskGroup);
                true
            }
            TRAYCMD_GROUP_CLOSE => {
                self.pending_actions.push(ExplorerAction::CloseTaskGroup);
                true
            }
            TRAYCMD_CYCLE_FOCUS => {
                self.focus_region = match self.focus_region {
                    TrayFocusRegion::StartOrb => TrayFocusRegion::TaskList,
                    TrayFocusRegion::TaskList => TrayFocusRegion::TrayNotify,
                    TrayFocusRegion::TrayNotify => TrayFocusRegion::ShowDesktopButton,
                    TrayFocusRegion::ShowDesktopButton => TrayFocusRegion::StartOrb,
                };
                true
            }
            TRAYCMD_REFRESH => {
                self.pending_actions.push(ExplorerAction::RefreshTray);
                true
            }
            TRAYCMD_FIND_FILES => {
                if self.restrictions.no_find {
                    return false;
                }
                self.pending_actions.push(ExplorerAction::OpenSearch);
                true
            }
            _ => false,
        }
    }

    fn dispatch_dialog_command(&mut self, res_id: u32, cmd_id: u32) -> bool {
        match res_id {
            IDD_TASKBAR_PROPS => match cmd_id {
                IDC_LOCK_TASKBAR | IDC_TRAYOPTAUTOHIDE | IDC_TRAYOPTSMALLICONS
                | IDC_AERO_PEEK_ENABLE => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == cmd_id) {
                            c.checked = !c.checked;
                            return true;
                        }
                    }
                    false
                }
                IDC_TASKBAR_LOCATION => {
                    self.edge = self.edge.next();
                    let label = self.edge.label().to_string();
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_TASKBAR_LOCATION, label);
                    }
                    let (w, h) = (self.screen_width, self.screen_height);
                    self.wm_size(w, h);
                    true
                }
                IDC_TASKBAR_COMBINE => {
                    self.combine_mode = self.combine_mode.next();
                    let label = self.combine_mode.label().to_string();
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_TASKBAR_COMBINE, label);
                    }
                    true
                }
                IDC_NOTIFY_CUSTOMIZE => self.open_dialog(IDD_NOTIFY_CUSTOMIZE).is_some(),
                _ => false,
            },
            IDD_STARTMENU_PROPS => match cmd_id {
                IDC_STARTMENU_CUSTOMIZE => self.open_dialog(IDD_CUSTOMIZE_STARTMENU).is_some(),
                IDC_POWER_ACTION_COMBO => {
                    self.power_action = self.power_action.next();
                    let label = self.power_action.label().to_string();
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_POWER_ACTION_COMBO, label);
                    }
                    true
                }
                IDC_STORE_RECENT_PROGS | IDC_STORE_RECENT_ITEMS => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == cmd_id) {
                            c.checked = !c.checked;
                            return true;
                        }
                    }
                    false
                }
                _ => false,
            },
            IDD_CUSTOMIZE_STARTMENU => match cmd_id {
                IDC_STARTMENU_DEFAULTS => {
                    self.recent_programs_count = 10;
                    self.jumplist_items_count = 10;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_RECENT_PROGS_EDIT, "10");
                        dlg.set_dlg_item_text(IDC_JUMPLIST_ITEMS_EDIT, "10");
                    }
                    true
                }
                IDOK => self.apply_active_dialog(),
                IDCANCEL => {
                    self.last_dialog_result = Some(IDCANCEL);
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            IDD_TOOLBARS_PROPS => match cmd_id {
                IDC_TB_ADDRESS | IDC_TB_LINKS | IDC_TB_TABLET | IDC_TB_DESKTOP => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == cmd_id) {
                            c.checked = !c.checked;
                            return true;
                        }
                    }
                    false
                }
                _ => false,
            },
            IDD_NOTIFY_CUSTOMIZE => match cmd_id {
                IDC_NOTIFY_ALWAYS_SHOW => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(c) = dlg
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_NOTIFY_ALWAYS_SHOW)
                        {
                            c.checked = !c.checked;
                            return true;
                        }
                    }
                    false
                }
                IDC_NOTIFY_RESTORE => {
                    self.always_show_tray_icons = false;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(c) = dlg
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_NOTIFY_ALWAYS_SHOW)
                        {
                            c.checked = false;
                        }
                    }
                    true
                }
                IDOK => self.apply_active_dialog(),
                IDCANCEL => {
                    self.last_dialog_result = Some(IDCANCEL);
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            IDD_FILE_NAME_WARNING => match cmd_id {
                IDC_SKIP_FILENAME_CHECK => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(c) = dlg
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_SKIP_FILENAME_CHECK)
                        {
                            c.checked = !c.checked;
                            self.skip_filename_check = c.checked;
                            return true;
                        }
                    }
                    false
                }
                IDIGNORE => {
                    self.last_dialog_result = Some(IDIGNORE);
                    self.active_dialog = None;
                    true
                }
                IDC_RENAME => {
                    if let Some((from, to)) = self.warning_paths.clone() {
                        self.pending_actions
                            .push(ExplorerAction::RenameFile { from, to });
                    }
                    self.last_dialog_result = Some(IDC_RENAME);
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    /// Renders either the active Win7 Explorer dialog (Aero Glass chrome + `#F0F0F0` face)
    /// or the live Windows 7 Aero desktop, Explorer window, Start Menu, and Superbar into
    /// an RGBA32 buffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _smoothing =
            install_font_smoothing_mode(WindowsFontSmoothingMode::DirectWriteClearType);
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        // 1. Windows 7 Harmony Aero desktop wallpaper.
        draw_win7_harmony_wallpaper(&mut buf, w, h);

        // If a Win7 Explorer dialog is active, render it with full Aero Glass chrome over the backdrop.
        if let Some(dlg) = self.active_dialog.as_ref() {
            draw_win7_aero_dialog(&mut buf, w, h, dlg);
            return buf;
        }

        // 2. Desktop shortcut icons (Computer, Recycle Bin, User folder) on the left.
        let work_r = compute_work_area(self, w as i32, h as i32);
        draw_win7_desktop_icons(&mut buf, w, h, work_r);

        // 3. Windows 7 Explorer (CabinetWClass) window with translucent Aero Glass chrome.
        //    When Aero Peek is active, draw only the translucent glass Peek silhouette.
        if !self.desktop_shown && work_r.w >= 260 && work_r.h >= 180 {
            let win_r = compute_default_explorer_window_rect(work_r);
            if self.aero_peek_active {
                draw_win7_aero_peek_window_outline(&mut buf, w, h, win_r);
            } else {
                draw_win7_explorer_window(&mut buf, w, h, win_r);
            }
        }

        // 4. Windows 7 Aero Superbar (translucent glass, glowing Start orb, task tiles, tray, Aero Peek sliver).
        draw_win7_superbar(&mut buf, w, h, self);

        // 5. Windows 7 Aero Start Menu (DV2ControlHost) when open.
        if self.start_menu_open {
            draw_win7_start_menu(&mut buf, w, h, self);
        }

        buf
    }
}

// ============================================================================
// Windows 7 SP1 Aero Glass Chrome Constants, Metrics & Authentic Palette
// ============================================================================

/// Authentic Windows 7 Aero Glass left/right/bottom frame border thickness (7px).
pub const WIN7_AERO_BORDER_WIDTH: i32 = 7;
/// Authentic Windows 7 Aero Glass window titlebar height (30px).
pub const WIN7_AERO_TITLEBAR_HEIGHT: i32 = 30;
/// Outer top corner rounding radius for Windows 7 Aero Glass windows (6px).
pub const WIN7_AERO_CORNER_RADIUS: i32 = 6;
/// Height of the connected Aero Glass caption button cluster (20px).
pub const WIN7_AERO_CAPTION_BTN_H: i32 = 20;
/// Width of the Minimize button in the connected Aero caption cluster (29px).
pub const WIN7_AERO_MIN_BTN_W: i32 = 29;
/// Width of the Maximize/Restore button in the connected Aero caption cluster (27px).
pub const WIN7_AERO_MAX_BTN_W: i32 = 27;
/// Width of the wide crimson Close button in the connected Aero caption cluster (49px).
pub const WIN7_AERO_CLOSE_BTN_W: i32 = 49;
/// Total width of the connected Min + Max + Close caption button cluster (105px).
pub const WIN7_AERO_CAPTION_CLUSTER_W: i32 =
    WIN7_AERO_MIN_BTN_W + WIN7_AERO_MAX_BTN_W + WIN7_AERO_CLOSE_BTN_W;
/// Width of the Windows 7 Aero Peek "Show desktop" glass sliver (15px).
pub const WIN7_AERO_PEEK_SLIVER_W: i32 = 15;

// Authentic Windows 7 Aero colors.
const WIN7_COLOR_DIALOG_FACE: [u8; 4] = [0xF0, 0xF0, 0xF0, 0xFF];
const WIN7_COLOR_WINDOW_BG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const WIN7_COLOR_WINDOW_TEXT: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
const WIN7_COLOR_GRAY_TEXT: [u8; 4] = [0x6D, 0x6D, 0x6D, 0xFF];
const WIN7_COLOR_GROUPBOX_TEXT: [u8; 4] = [0x00, 0x33, 0x99, 0xFF];
const WIN7_COLOR_GROUPBOX_BORDER: [u8; 4] = [0xD5, 0xDF, 0xE5, 0xFF];

// Translucent DWM Aero Glass frame colors (Sky Blue default Win7 tint).
const WIN7_COLOR_AERO_GLASS_TOP: [u8; 4] = [0xB9, 0xDB, 0xF8, 0xA8];
const WIN7_COLOR_AERO_GLASS_BOT: [u8; 4] = [0x6E, 0xA8, 0xDC, 0xB8];
const WIN7_COLOR_AERO_FRAME_OUTER: [u8; 4] = [0x22, 0x3B, 0x52, 0xE8];
const WIN7_COLOR_AERO_FRAME_INNER: [u8; 4] = [0xEE, 0xF8, 0xFF, 0xD2];
const WIN7_COLOR_AERO_CLIENT_BORDER: [u8; 4] = [0x4B, 0x67, 0x82, 0xFF];

// Connected Aero caption button colors (Min/Max cool glass + crimson Close).
const WIN7_COLOR_CAP_BTN_TOP: [u8; 4] = [0xE4, 0xF1, 0xFC, 0xB8];
const WIN7_COLOR_CAP_BTN_MID: [u8; 4] = [0xA4, 0xC6, 0xE4, 0xB8];
const WIN7_COLOR_CAP_BTN_BOT: [u8; 4] = [0x7C, 0xA6, 0xCE, 0xC4];
const WIN7_COLOR_CLOSE_TOP: [u8; 4] = [0xE9, 0x84, 0x7A, 0xEC];
const WIN7_COLOR_CLOSE_MID: [u8; 4] = [0xC9, 0x3A, 0x2C, 0xF5];
const WIN7_COLOR_CLOSE_BOT: [u8; 4] = [0xA4, 0x20, 0x15, 0xF8];

// Aero Superbar & Peek sliver colors.
const WIN7_COLOR_TASKBAR_TOP: [u8; 4] = [0x20, 0x45, 0x68, 0xC8];
const WIN7_COLOR_TASKBAR_BOT: [u8; 4] = [0x0D, 0x23, 0x38, 0xDC];
// Authentic Aero glass top dual-border: 1px dark outer #000000 (~45% alpha) + 1px light inner #FFFFFF (~35% alpha).
const WIN7_COLOR_TASKBAR_OUTER_EDGE: [u8; 4] = [0x00, 0x00, 0x00, 0x73];
const WIN7_COLOR_TASKBAR_INNER_EDGE: [u8; 4] = [0xFF, 0xFF, 0xFF, 0x59];
const WIN7_COLOR_PEEK_IDLE_TOP: [u8; 4] = [0x6B, 0x99, 0xC2, 0x78];
const WIN7_COLOR_PEEK_IDLE_BOT: [u8; 4] = [0x35, 0x5B, 0x80, 0x8C];
const WIN7_COLOR_PEEK_ACTIVE_TOP: [u8; 4] = [0xB8, 0xE4, 0xFF, 0xCC];
const WIN7_COLOR_PEEK_ACTIVE_BOT: [u8; 4] = [0x6E, 0xB8, 0xF0, 0xD8];

// Aero dialog controls palette.
const WIN7_COLOR_BTN_BORDER: [u8; 4] = [0x70, 0x70, 0x70, 0xFF];
const WIN7_COLOR_BTN_DEF_BORDER: [u8; 4] = [0x3C, 0x7F, 0xB1, 0xFF];
const WIN7_COLOR_CHECK_BORDER: [u8; 4] = [0x8E, 0x8F, 0x8F, 0xFF];
const WIN7_COLOR_CHECK_MARK: [u8; 4] = [0x1B, 0x4D, 0x89, 0xFF];

// ============================================================================
// Safe RGBA32 Software Compositing Primitives
// ============================================================================

#[inline]
fn lerp_u8(a: u8, b: u8, t: f32) -> u8 {
    let t = t.clamp(0.0, 1.0);
    (a as f32 + (b as f32 - a as f32) * t + 0.5).clamp(0.0, 255.0) as u8
}

#[inline]
fn lerp_rgba(a: [u8; 4], b: [u8; 4], t: f32) -> [u8; 4] {
    [
        lerp_u8(a[0], b[0], t),
        lerp_u8(a[1], b[1], t),
        lerp_u8(a[2], b[2], t),
        lerp_u8(a[3], b[3], t),
    ]
}

#[inline]
fn put_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, col: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 3 < buf.len() {
        buf[idx..idx + 4].copy_from_slice(&col);
    }
}

#[inline]
fn blend_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, src: [u8; 4]) {
    if src[3] == 0 || x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    if src[3] == 255 {
        buf[idx..idx + 4].copy_from_slice(&src);
        return;
    }
    let sa = src[3] as u32;
    let inv = 255 - sa;
    buf[idx] = ((src[0] as u32 * sa + buf[idx] as u32 * inv + 127) / 255) as u8;
    buf[idx + 1] = ((src[1] as u32 * sa + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
    buf[idx + 2] = ((src[2] as u32 * sa + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
    buf[idx + 3] = (sa + ((buf[idx + 3] as u32 * inv + 127) / 255)).min(255) as u8;
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            if i + 3 < buf.len() {
                buf[i..i + 4].copy_from_slice(&col);
            }
        }
    }
}

fn blend_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 || col[3] == 0 {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            blend_px(buf, w, h, x, y, col);
        }
    }
}

fn fill_vgrad(buf: &mut [u8], w: usize, h: usize, r: PxRect, top: [u8; 4], bot: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let denom = (r.h - 1).max(1) as f32;
    let y0 = r.y.max(0);
    let y1 = (r.y + r.h).min(h as i32);
    let x0 = r.x.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    for y in y0..y1 {
        let t = (y - r.y) as f32 / denom;
        let col = lerp_rgba(top, bot, t);
        let row = y as usize * w * 4;
        for x in x0..x1 {
            let i = row + x as usize * 4;
            if i + 3 < buf.len() {
                buf[i..i + 4].copy_from_slice(&col);
            }
        }
    }
}

fn blend_vgrad(buf: &mut [u8], w: usize, h: usize, r: PxRect, top: [u8; 4], bot: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let denom = (r.h - 1).max(1) as f32;
    let y0 = r.y.max(0);
    let y1 = (r.y + r.h).min(h as i32);
    let x0 = r.x.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    for y in y0..y1 {
        let t = (y - r.y) as f32 / denom;
        let col = lerp_rgba(top, bot, t);
        for x in x0..x1 {
            blend_px(buf, w, h, x, y, col);
        }
    }
}

fn hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, col: [u8; 4]) {
    if len <= 0 || y < 0 || y >= h as i32 {
        return;
    }
    let x0 = x.max(0);
    let x1 = (x + len).min(w as i32);
    for px in x0..x1 {
        put_px(buf, w, h, px, y, col);
    }
}

fn vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, col: [u8; 4]) {
    if len <= 0 || x < 0 || x >= w as i32 {
        return;
    }
    let y0 = y.max(0);
    let y1 = (y + len).min(h as i32);
    for py in y0..y1 {
        put_px(buf, w, h, x, py, col);
    }
}

fn blend_hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, col: [u8; 4]) {
    if len <= 0 || y < 0 || y >= h as i32 {
        return;
    }
    let x0 = x.max(0);
    let x1 = (x + len).min(w as i32);
    for px in x0..x1 {
        blend_px(buf, w, h, px, y, col);
    }
}

fn blend_vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, col: [u8; 4]) {
    if len <= 0 || x < 0 || x >= w as i32 {
        return;
    }
    let y0 = y.max(0);
    let y1 = (y + len).min(h as i32);
    for py in y0..y1 {
        blend_px(buf, w, h, x, py, col);
    }
}

fn draw_rect_1px(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    hline(buf, w, h, r.x, r.y, r.w, col);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, col);
    vline(buf, w, h, r.x, r.y, r.h, col);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, col);
}

fn blend_rect_1px(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    blend_hline(buf, w, h, r.x, r.y, r.w, col);
    blend_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, col);
    blend_vline(buf, w, h, r.x, r.y + 1, (r.h - 2).max(0), col);
    blend_vline(buf, w, h, r.x + r.w - 1, r.y + 1, (r.h - 2).max(0), col);
}

/// Evaluates the soft-feathered diagonal DWM Aero Glass specular reflection alpha at `(px, py)`.
///
/// Produces authentic diagonal light ribbons (a broad primary band with feathered edges,
/// a crisp secondary streak, and a subtle ambient sheen) matching Windows 7 `uDWM.dll` glass.
#[inline]
fn aero_diagonal_reflection_alpha(px: i32, py: i32, peak_alpha: u8) -> u8 {
    if peak_alpha == 0 {
        return 0;
    }
    let diag = (px + py * 2).rem_euclid(180);
    // Primary broad feathered diagonal band (20..60, peak across 28..52).
    let primary = if (20..60).contains(&diag) {
        (diag - 20).min(59 - diag).min(8) as f32 / 8.0
    } else {
        0.0
    };
    // Secondary narrow crisp reflection streak (66..80).
    let secondary = if (66..80).contains(&diag) {
        ((diag - 66).min(79 - diag).min(4) as f32 / 4.0) * 0.55
    } else {
        0.0
    };
    // Subtle wide ambient reflection band (118..146).
    let ambient = if (118..146).contains(&diag) {
        ((diag - 118).min(145 - diag).min(6) as f32 / 6.0) * 0.28
    } else {
        0.0
    };
    let strength = primary.max(secondary).max(ambient);
    (strength * peak_alpha as f32).round() as u8
}

/// Blends an authentic Windows 7 DWM translucent Aero Glass surface with diagonal
/// specular reflection streaks over the existing framebuffer backdrop.
fn draw_aero_glass_surface(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    top_tint: [u8; 4],
    bot_tint: [u8; 4],
    streak_alpha: u8,
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let denom = (r.h - 1).max(1) as f32;

    for y in y0..y1 {
        let t = (y - r.y) as f32 / denom;
        let base = lerp_rgba(top_tint, bot_tint, t);
        for x in x0..x1 {
            blend_px(buf, w, h, x, y, base);
            let boost = aero_diagonal_reflection_alpha(x, y, streak_alpha);
            if boost > 0 {
                blend_px(buf, w, h, x, y, [0xFF, 0xFF, 0xFF, boost]);
            }
        }
    }
}

/// Draws Windows 7 DWM titlebar text with the signature soft translucent white glow
/// behind crisp black Segoe UI glyphs so text remains legible on any glass tint.
fn draw_aero_title_text(
    buf: &mut [u8],
    w: usize,
    x: i32,
    y: i32,
    text: &str,
    style: TextStyle,
    max_x: i32,
) {
    let halo = [0xFF, 0xFF, 0xFF, 0x88];
    for &(dx, dy) in &[(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1)] {
        draw_text_rgba32(buf, w, x + dx, y + dy, text, halo, style, max_x);
    }
    draw_text_rgba32(buf, w, x, y, text, WIN7_COLOR_WINDOW_TEXT, style, max_x);
}

// ============================================================================
// Windows 7 Harmony Wallpaper & Desktop Surface
// ============================================================================

/// Renders the iconic Windows 7 Harmony blue desktop wallpaper with a luminous cyan
/// center glow, deep sapphire outer corners, and subtle diagonal light ribbons.
fn draw_win7_harmony_wallpaper(buf: &mut [u8], w: usize, h: usize) {
    let wf = w.max(1) as f32;
    let hf = h.max(1) as f32;
    let cx = wf * 0.52;
    let cy = hf * 0.44;
    let max_d = (wf * wf + hf * hf).sqrt().max(1.0) * 0.62;

    for y in 0..h {
        let yf = y as f32;
        let v_t = yf / hf;
        let row = y * w * 4;
        for x in 0..w {
            let xf = x as f32;
            let dx = xf - cx;
            let dy = (yf - cy) * 1.15;
            let dist = ((dx * dx + dy * dy).sqrt() / max_d).clamp(0.0, 1.0);
            let radial = (1.0 - dist * dist).clamp(0.0, 1.0);

            // Deep sapphire base transitioning to luminous cyan-blue center glow.
            let mut r = 12.0 + radial * 36.0 + (1.0 - v_t) * 8.0;
            let mut g = 58.0 + radial * 102.0 + (1.0 - v_t) * 16.0;
            let mut b = 114.0 + radial * 116.0 + (1.0 - v_t) * 14.0;

            // Subtle flowing Harmony ribbon curves across the lower-right and upper-left.
            let wave_y = hf * 0.56 + (xf / wf * 4.2).sin() * hf * 0.08;
            let ribbon_d = ((yf - wave_y).abs() / (hf * 0.09).max(1.0)).clamp(0.0, 1.0);
            let ribbon = (1.0 - ribbon_d) * (1.0 - ribbon_d);
            r += ribbon * 26.0;
            g += ribbon * 44.0;
            b += ribbon * 34.0;

            let i = row + x * 4;
            buf[i] = r.clamp(0.0, 255.0) as u8;
            buf[i + 1] = g.clamp(0.0, 255.0) as u8;
            buf[i + 2] = b.clamp(0.0, 255.0) as u8;
            buf[i + 3] = 0xFF;
        }
    }
}

fn compute_work_area(exp: &Win7ExplorerRecomp, w: i32, h: i32) -> PxRect {
    let tb = effective_taskbar_rect(exp, w, h);
    match exp.edge {
        TaskbarEdge::Bottom => PxRect {
            x: 0,
            y: 0,
            w,
            h: (tb.y).max(0),
        },
        TaskbarEdge::Top => PxRect {
            x: 0,
            y: tb.y + tb.h,
            w,
            h: (h - (tb.y + tb.h)).max(0),
        },
        TaskbarEdge::Left => PxRect {
            x: tb.x + tb.w,
            y: 0,
            w: (w - (tb.x + tb.w)).max(0),
            h,
        },
        TaskbarEdge::Right => PxRect {
            x: 0,
            y: 0,
            w: tb.x.max(0),
            h,
        },
    }
}

fn effective_taskbar_rect(exp: &Win7ExplorerRecomp, w: i32, h: i32) -> PxRect {
    let bar = exp.taskbar_thickness();
    match exp.edge {
        TaskbarEdge::Bottom => PxRect {
            x: 0,
            y: (h - bar).max(0),
            w,
            h: bar.min(h),
        },
        TaskbarEdge::Top => PxRect {
            x: 0,
            y: 0,
            w,
            h: bar.min(h),
        },
        TaskbarEdge::Left => {
            let sw = if exp.small_icons { 62 } else { 78 }.min(w);
            PxRect { x: 0, y: 0, w: sw, h }
        }
        TaskbarEdge::Right => {
            let sw = if exp.small_icons { 62 } else { 78 }.min(w);
            PxRect {
                x: (w - sw).max(0),
                y: 0,
                w: sw,
                h,
            }
        }
    }
}

fn compute_default_explorer_window_rect(work_r: PxRect) -> PxRect {
    let win_w = ((work_r.w * 72) / 100).clamp(320, 760).min((work_r.w - 24).max(180));
    let win_h = ((work_r.h * 76) / 100).clamp(220, 480).min((work_r.h - 24).max(140));
    let win_x = work_r.x + ((work_r.w - win_w) / 2).max(12);
    let win_y = work_r.y + ((work_r.h - win_h) / 2).max(12);
    PxRect {
        x: win_x,
        y: win_y,
        w: win_w,
        h: win_h,
    }
}

/// Draws Windows 7 desktop icons (Computer, Recycle Bin) with crisp white Segoe UI labels
/// and subtle dark text drop shadows.
fn draw_win7_desktop_icons(buf: &mut [u8], w: usize, h: usize, work_r: PxRect) {
    if work_r.w < 96 || work_r.h < 150 {
        return;
    }
    let items = [("Computer", true), ("Recycle Bin", false)];
    let label_style = TextStyle::regular(11.0);
    for (idx, &(label, is_computer)) in items.iter().enumerate() {
        let ix = work_r.x + 18;
        let iy = work_r.y + 16 + (idx as i32) * 74;
        if iy + 58 > work_r.y + work_r.h {
            break;
        }
        // 32x32 desktop icon glyph.
        if is_computer {
            draw_win7_computer_icon_24(buf, w, h, ix + 16, iy + 4);
        } else {
            draw_win7_recycle_icon_24(buf, w, h, ix + 16, iy + 4);
        }
        let tw = measure_text_px(label, label_style);
        let tx = ix + ((56 - tw) / 2).max(0);
        let ty = iy + 34;
        draw_text_rgba32(
            buf,
            w,
            tx + 1,
            ty + 1,
            label,
            [0x00, 0x00, 0x00, 0xB8],
            label_style,
            work_r.x + work_r.w - 4,
        );
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            label,
            [0xFF, 0xFF, 0xFF, 0xFF],
            label_style,
            work_r.x + work_r.w - 4,
        );
    }
}

fn draw_win7_computer_icon_24(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let bezel = PxRect { x, y, w: 24, h: 17 };
    fill_vgrad(buf, w, h, bezel, [0x4B, 0x5E, 0x73, 0xFF], [0x24, 0x31, 0x40, 0xFF]);
    draw_rect_1px(buf, w, h, bezel, [0x17, 0x22, 0x2E, 0xFF]);
    let screen = PxRect {
        x: x + 2,
        y: y + 2,
        w: 20,
        h: 13,
    };
    fill_vgrad(buf, w, h, screen, [0x58, 0xB8, 0xF8, 0xFF], [0x1A, 0x62, 0xB5, 0xFF]);
    // Monitor stand.
    fill_rect(buf, w, h, PxRect { x: x + 9, y: y + 17, w: 6, h: 3 }, [0x7C, 0x8C, 0x9E, 0xFF]);
    fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 20, w: 14, h: 2 }, [0x46, 0x56, 0x68, 0xFF]);
}

fn draw_win7_recycle_icon_24(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Translucent glass wastebasket icon.
    let bin = PxRect {
        x: x + 3,
        y: y + 4,
        w: 18,
        h: 18,
    };
    blend_vgrad(buf, w, h, bin, [0xE4, 0xF4, 0xFF, 0xD4], [0x92, 0xB6, 0xD6, 0xD8]);
    draw_rect_1px(buf, w, h, bin, [0x52, 0x72, 0x90, 0xFF]);
    hline(buf, w, h, x + 2, y + 3, 20, [0xD4, 0xEA, 0xFF, 0xFF]);
    // Green recycling emblem mark.
    fill_rect(buf, w, h, PxRect { x: x + 9, y: y + 10, w: 6, h: 6 }, [0x3D, 0xA8, 0x4E, 0xFF]);
    put_px(buf, w, h, x + 11, y + 12, [0xE4, 0xF4, 0xFF, 0xFF]);
    put_px(buf, w, h, x + 12, y + 13, [0xE4, 0xF4, 0xFF, 0xFF]);
}

fn draw_win7_folder_icon_16(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Back tab + golden Aero folder body.
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 6, h: 3 }, [0xE6, 0xB8, 0x48, 0xFF]);
    let body = PxRect {
        x: x + 1,
        y: y + 4,
        w: 14,
        h: 10,
    };
    fill_vgrad(buf, w, h, body, [0xFF, 0xE7, 0x8F, 0xFF], [0xE0, 0xA8, 0x2E, 0xFF]);
    draw_rect_1px(buf, w, h, body, [0xB3, 0x7E, 0x16, 0xFF]);
    hline(buf, w, h, x + 2, y + 5, 12, [0xFF, 0xF6, 0xCC, 0xFF]);
}

// ============================================================================
// Translucent Aero Glass Window Frame (30px Titlebar + 7px Borders + Connected Caption Cluster)
// ============================================================================

/// Returns `(left_trim, right_trim)` pixel cut for a rounded top corner row.
#[inline]
fn aero_top_corner_trim(row: i32, radius: i32) -> i32 {
    if row >= radius {
        return 0;
    }
    let dy = (radius - row) as f32 - 0.5;
    let r = radius as f32;
    let dx = (r * r - dy * dy).max(0.0).sqrt();
    (r - dx).ceil().max(0.0) as i32
}

/// Renders an authentic Windows 7 Aero Glass window frame:
/// - Soft multi-pass outer drop shadow
/// - Rounded top corners (`WIN7_AERO_CORNER_RADIUS = 6`)
/// - Translucent 30px Aero Glass titlebar + 7px left, right, and bottom glass borders
/// - Crisp 1px dark outer border + 1px icy white inner highlight rim
/// - Connected caption button cluster (Minimize | Maximize | Crimson Close, or Close-only)
/// - Crisp 1px inner client-area frame
///
/// Returns the inner client `PxRect`.
fn draw_win7_aero_window_frame(
    buf: &mut [u8],
    w: usize,
    h: usize,
    win_r: PxRect,
    title: &str,
    show_min_max: bool,
) -> PxRect {
    let bw = WIN7_AERO_BORDER_WIDTH;
    let th = WIN7_AERO_TITLEBAR_HEIGHT;
    let rad = WIN7_AERO_CORNER_RADIUS;

    // 1. Soft DWM drop shadow behind the Aero Glass frame.
    for ring in 1..=5 {
        let alpha = (64 - ring * 11).max(6) as u8;
        let shadow_r = PxRect {
            x: win_r.x - ring + 2,
            y: win_r.y - ring + 3,
            w: win_r.w + ring * 2,
            h: win_r.h + ring * 2,
        };
        blend_rect_1px(buf, w, h, shadow_r, [0x06, 0x10, 0x1A, alpha]);
    }

    // 2. Translucent Aero Glass titlebar + 7px left/right/bottom borders with diagonal reflections.
    let client_r = PxRect {
        x: win_r.x + bw,
        y: win_r.y + th,
        w: (win_r.w - bw * 2).max(0),
        h: (win_r.h - th - bw).max(0),
    };
    let denom = (win_r.h - 1).max(1) as f32;

    for row in 0..win_r.h {
        let py = win_r.y + row;
        if py < 0 || py >= h as i32 {
            continue;
        }
        let trim = aero_top_corner_trim(row, rad);
        let x_start = win_r.x + trim;
        let x_end = win_r.x + win_r.w - trim;
        if x_end <= x_start {
            continue;
        }
        let t = row as f32 / denom;
        let glass_col = lerp_rgba(WIN7_COLOR_AERO_GLASS_TOP, WIN7_COLOR_AERO_GLASS_BOT, t);
        let in_client_band = py >= client_r.y && py < client_r.y + client_r.h;

        for px in x_start..x_end {
            if in_client_band && px >= client_r.x && px < client_r.x + client_r.w {
                continue;
            }
            blend_px(buf, w, h, px, py, glass_col);
            // Subtle upper Aero caption gloss shelf across the top half of the 30px titlebar.
            if row >= 2 && row < th / 2 {
                let gloss_t = 1.0 - ((row - 2) as f32 / ((th / 2 - 2).max(1) as f32));
                let shelf_a = (gloss_t * 34.0).round() as u8;
                if shelf_a > 0 {
                    blend_px(buf, w, h, px, py, [0xFF, 0xFF, 0xFF, shelf_a]);
                }
            }
            // Feathered diagonal DWM specular glass reflection bands.
            let streak_peak = if row < th { 0x34 } else { 0x26 };
            let boost = aero_diagonal_reflection_alpha(px, py, streak_peak);
            if boost > 0 {
                blend_px(buf, w, h, px, py, [0xFF, 0xFF, 0xFF, boost]);
            }
        }

        // Crisp 1px outer dark glass border + 1px inner white highlight border on active windows.
        let inner_white = [0xFF, 0xFF, 0xFF, 0xC8];
        if row == 0 {
            blend_hline(buf, w, h, x_start, py, x_end - x_start, WIN7_COLOR_AERO_FRAME_OUTER);
        } else if row == 1 {
            blend_px(buf, w, h, x_start, py, WIN7_COLOR_AERO_FRAME_OUTER);
            blend_px(buf, w, h, x_end - 1, py, WIN7_COLOR_AERO_FRAME_OUTER);
            blend_hline(
                buf,
                w,
                h,
                x_start + 1,
                py,
                (x_end - x_start - 2).max(0),
                inner_white,
            );
        } else if row == win_r.h - 1 {
            blend_hline(buf, w, h, x_start, py, x_end - x_start, WIN7_COLOR_AERO_FRAME_OUTER);
        } else if row == win_r.h - 2 {
            blend_px(buf, w, h, x_start, py, WIN7_COLOR_AERO_FRAME_OUTER);
            blend_px(buf, w, h, x_end - 1, py, WIN7_COLOR_AERO_FRAME_OUTER);
            blend_hline(
                buf,
                w,
                h,
                x_start + 1,
                py,
                (x_end - x_start - 2).max(0),
                inner_white,
            );
        } else {
            blend_px(buf, w, h, x_start, py, WIN7_COLOR_AERO_FRAME_OUTER);
            blend_px(buf, w, h, x_end - 1, py, WIN7_COLOR_AERO_FRAME_OUTER);
            if x_end - x_start > 2 {
                blend_px(buf, w, h, x_start + 1, py, inner_white);
                blend_px(buf, w, h, x_end - 2, py, inner_white);
                // Trace the inner 1px white highlight smoothly around rounded top corners.
                if row < rad {
                    let prev_trim = aero_top_corner_trim(row - 1, rad);
                    if prev_trim > trim {
                        let span = (prev_trim - trim).min((x_end - x_start) / 2 - 1).max(0);
                        blend_hline(buf, w, h, x_start + 1, py, span, inner_white);
                        blend_hline(buf, w, h, x_end - 1 - span, py, span, inner_white);
                    }
                }
            }
        }
    }

    // 3. Crisp 1px border framing the inner client area.
    if client_r.w > 2 && client_r.h > 2 {
        let outer_client = PxRect {
            x: client_r.x - 1,
            y: client_r.y - 1,
            w: client_r.w + 2,
            h: client_r.h + 2,
        };
        draw_rect_1px(buf, w, h, outer_client, WIN7_COLOR_AERO_CLIENT_BORDER);
    }

    // 4. Connected Windows 7 Aero caption button cluster (top-right).
    let cluster_w = if show_min_max {
        WIN7_AERO_CAPTION_CLUSTER_W
    } else {
        WIN7_AERO_CLOSE_BTN_W
    };
    let cluster_x = win_r.x + win_r.w - bw - cluster_w;
    let cluster_y = win_r.y + 1;
    if cluster_x > win_r.x + bw + 24 {
        draw_win7_caption_cluster(buf, w, h, cluster_x, cluster_y, show_min_max);
    }

    // 5. Small window icon + Aero title text with white DWM glow halo.
    let icon_x = win_r.x + bw + 2;
    let icon_y = win_r.y + (th - 16) / 2;
    draw_win7_folder_icon_16(buf, w, h, icon_x, icon_y);

    let title_x = icon_x + 21;
    let title_y = win_r.y + (th - 12) / 2;
    let title_max_x = (cluster_x - 8).max(title_x + 8);
    draw_aero_title_text(
        buf,
        w,
        title_x,
        title_y,
        title,
        TextStyle::regular(12.0),
        title_max_x,
    );

    client_r
}

/// Draws the connected Windows 7 Aero Glass caption button cluster
/// (`Minimize 29px | Maximize 27px | Close 49px`, height `20px`) with shared 1px glass
/// dividers, rounded bottom corners, upper specular gloss, and crisp white glyphs.
fn draw_win7_caption_cluster(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cluster_x: i32,
    cluster_y: i32,
    show_min_max: bool,
) {
    let ch = WIN7_AERO_CAPTION_BTN_H;
    let total_w = if show_min_max {
        WIN7_AERO_CAPTION_CLUSTER_W
    } else {
        WIN7_AERO_CLOSE_BTN_W
    };
    let close_x = if show_min_max {
        cluster_x + WIN7_AERO_MIN_BTN_W + WIN7_AERO_MAX_BTN_W
    } else {
        cluster_x
    };
    let max_x = cluster_x + WIN7_AERO_MIN_BTN_W;

    let half_h = ch / 2;
    for row in 0..ch {
        let py = cluster_y + row;
        // Rounded bottom-left and bottom-right corners on the connected capsule.
        let corner_trim = if row == ch - 1 {
            2
        } else if row == ch - 2 {
            1
        } else {
            0
        };
        let x0 = cluster_x + corner_trim;
        let x1 = cluster_x + total_w - corner_trim;

        let t_top = (row as f32 / half_h.max(1) as f32).clamp(0.0, 1.0);
        let t_bot = ((row - half_h).max(0) as f32 / (ch - half_h).max(1) as f32).clamp(0.0, 1.0);

        let cool_col = if row < half_h {
            lerp_rgba(WIN7_COLOR_CAP_BTN_TOP, WIN7_COLOR_CAP_BTN_MID, t_top)
        } else {
            lerp_rgba(WIN7_COLOR_CAP_BTN_MID, WIN7_COLOR_CAP_BTN_BOT, t_bot)
        };
        let close_col = if row < half_h {
            lerp_rgba(WIN7_COLOR_CLOSE_TOP, WIN7_COLOR_CLOSE_MID, t_top * 0.7)
        } else {
            lerp_rgba(WIN7_COLOR_CLOSE_MID, WIN7_COLOR_CLOSE_BOT, t_bot)
        };

        for px in x0..x1 {
            let col = if px >= close_x { close_col } else { cool_col };
            blend_px(buf, w, h, px, py, col);
        }

        // Crisp 1px outer glass border + inner bright highlight on left/right/bottom.
        if row == ch - 1 {
            blend_hline(buf, w, h, x0, py, x1 - x0, WIN7_COLOR_AERO_FRAME_OUTER);
        } else {
            blend_px(buf, w, h, x0, py, WIN7_COLOR_AERO_FRAME_OUTER);
            blend_px(buf, w, h, x1 - 1, py, WIN7_COLOR_AERO_FRAME_OUTER);
            if x1 - x0 > 2 {
                blend_px(buf, w, h, x0 + 1, py, [0xFF, 0xFF, 0xFF, 0x70]);
                blend_px(buf, w, h, x1 - 2, py, [0xFF, 0xFF, 0xFF, 0x60]);
            }
        }
    }

    // Shared 1px vertical glass dividers between connected Minimize | Maximize | Close buttons.
    if show_min_max {
        blend_vline(buf, w, h, max_x, cluster_y, ch - 1, WIN7_COLOR_AERO_FRAME_OUTER);
        blend_vline(buf, w, h, max_x + 1, cluster_y, ch - 2, [0xFF, 0xFF, 0xFF, 0x68]);
        blend_vline(buf, w, h, close_x, cluster_y, ch - 1, WIN7_COLOR_AERO_FRAME_OUTER);
        blend_vline(buf, w, h, close_x + 1, cluster_y, ch - 2, [0xFF, 0xB8, 0xB0, 0x78]);
    }

    // Crisp white glyphs with subtle 1px dark outer shadow.
    let glyph = [0xFF, 0xFF, 0xFF, 0xFF];
    let shadow = [0x1A, 0x26, 0x33, 0xC0];

    if show_min_max {
        // Minimize bar (9x2).
        let mx = cluster_x + (WIN7_AERO_MIN_BTN_W - 9) / 2;
        let my = cluster_y + ch - 7;
        blend_rect(buf, w, h, PxRect { x: mx - 1, y: my - 1, w: 11, h: 4 }, shadow);
        fill_rect(buf, w, h, PxRect { x: mx, y: my, w: 9, h: 2 }, glyph);

        // Maximize box (9x8 with 2px header bar).
        let rx = max_x + (WIN7_AERO_MAX_BTN_W - 9) / 2;
        let ry = cluster_y + (ch - 8) / 2;
        blend_rect_1px(buf, w, h, PxRect { x: rx - 1, y: ry - 1, w: 11, h: 10 }, shadow);
        draw_rect_1px(buf, w, h, PxRect { x: rx, y: ry, w: 9, h: 8 }, glyph);
        hline(buf, w, h, rx, ry + 1, 9, glyph);
    }

    // Close 'X' glyph (9x9 with 2px stroke thickness, centered in 49px red glass button).
    let cx = close_x + (WIN7_AERO_CLOSE_BTN_W - 9) / 2;
    let cy = cluster_y + (ch - 9) / 2;
    for i in 0..9 {
        blend_px(buf, w, h, cx + i, cy + i + 1, shadow);
        blend_px(buf, w, h, cx + 8 - i, cy + i + 1, shadow);
        put_px(buf, w, h, cx + i, cy + i, glyph);
        put_px(buf, w, h, cx + i + 1, cy + i, glyph);
        put_px(buf, w, h, cx + 8 - i, cy + i, glyph);
        put_px(buf, w, h, cx + 7 - i, cy + i, glyph);
    }
}

/// Renders the translucent Windows 7 Aero Peek glass outline of an open window when
/// hovering the Show Desktop sliver (`aero_peek_active == true`).
fn draw_win7_aero_peek_window_outline(buf: &mut [u8], w: usize, h: usize, win_r: PxRect) {
    // Faint translucent glass pane interior + crisp glowing glass rim.
    blend_rect(buf, w, h, win_r, [0xD8, 0xEE, 0xFF, 0x26]);
    blend_rect_1px(buf, w, h, win_r, [0x1C, 0x36, 0x50, 0xB0]);
    if win_r.w > 4 && win_r.h > 4 {
        blend_rect_1px(
            buf,
            w,
            h,
            PxRect {
                x: win_r.x + 1,
                y: win_r.y + 1,
                w: win_r.w - 2,
                h: win_r.h - 2,
            },
            [0xFF, 0xFF, 0xFF, 0xB8],
        );
    }
}

/// Draws an authentic Windows 7 Explorer (`CabinetWClass`) window with Aero Glass chrome,
/// Navigation Bar (Back/Forward glass orbs, Breadcrumb Address Bar, Search box), Command Bar,
/// Left Navigation Pane, Right Drives/Files Pane, and bottom Details Pane.
fn draw_win7_explorer_window(buf: &mut [u8], w: usize, h: usize, win_r: PxRect) {
    let client_r = draw_win7_aero_window_frame(buf, w, h, win_r, "Computer", true);
    if client_r.w < 120 || client_r.h < 90 {
        return;
    }

    // 1. Extended Aero Glass Navigation Bar (34px: Back/Forward circular glass buttons + Address + Search).
    let nav_h = 34.min(client_r.h);
    let nav_r = PxRect {
        x: client_r.x,
        y: client_r.y,
        w: client_r.w,
        h: nav_h,
    };
    draw_aero_glass_surface(
        buf,
        w,
        h,
        nav_r,
        [0xC6, 0xE2, 0xFA, 0xC4],
        [0x9B, 0xC4, 0xEA, 0xCC],
        0x1E,
    );
    hline(buf, w, h, nav_r.x, nav_r.y + nav_r.h - 1, nav_r.w, [0x6E, 0x8F, 0xB0, 0xFF]);

    // Circular Aero Back & Forward navigation orbs.
    let btn_cy = nav_r.y + nav_r.h / 2;
    draw_aero_nav_circle(buf, w, h, nav_r.x + 16, btn_cy, 11, true);
    draw_aero_nav_circle(buf, w, h, nav_r.x + 42, btn_cy, 11, false);

    // Breadcrumb Address Bar + right-side Search Box.
    let search_w = (nav_r.w / 4).clamp(90, 170).min((nav_r.w - 140).max(0));
    let addr_x = nav_r.x + 62;
    let addr_w = (nav_r.w - 68 - if search_w > 0 { search_w + 8 } else { 0 }).max(40);
    let addr_r = PxRect {
        x: addr_x,
        y: nav_r.y + 6,
        w: addr_w,
        h: 22,
    };
    fill_rect(buf, w, h, addr_r, [0xFF, 0xFF, 0xFF, 0xFF]);
    draw_rect_1px(buf, w, h, addr_r, [0x68, 0x88, 0xA8, 0xFF]);
    draw_win7_folder_icon_16(buf, w, h, addr_r.x + 3, addr_r.y + 3);
    draw_text_rgba32(
        buf,
        w,
        addr_r.x + 23,
        addr_r.y + 5,
        "Computer  >  Local Disk (C:)",
        WIN7_COLOR_WINDOW_TEXT,
        TextStyle::regular(11.0),
        addr_r.x + addr_r.w - 6,
    );

    if search_w >= 80 {
        let search_r = PxRect {
            x: addr_r.x + addr_r.w + 6,
            y: nav_r.y + 6,
            w: search_w,
            h: 22,
        };
        fill_rect(buf, w, h, search_r, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_rect_1px(buf, w, h, search_r, [0x68, 0x88, 0xA8, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            search_r.x + 7,
            search_r.y + 5,
            "Search Computer",
            WIN7_COLOR_GRAY_TEXT,
            TextStyle::new(11.0, false, true, false),
            search_r.x + search_r.w - 6,
        );
    }

    // 2. Win 7 Command Bar (28px light-blue metallic gradient).
    let cmd_y = nav_r.y + nav_r.h;
    let cmd_h = 28.min((client_r.y + client_r.h - cmd_y).max(0));
    if cmd_h >= 16 {
        let cmd_r = PxRect {
            x: client_r.x,
            y: cmd_y,
            w: client_r.w,
            h: cmd_h,
        };
        draw_win7_explorer_command_bar(buf, w, h, cmd_r);
    }

    // 3. Body split: Left Navigation Pane + Right Content Pane + Bottom Details Pane.
    let body_y = cmd_y + cmd_h;
    let details_h = 34.min((client_r.y + client_r.h - body_y).max(0));
    let body_h = (client_r.y + client_r.h - body_y - details_h).max(0);
    if body_h > 20 {
        let nav_pane_w = (client_r.w / 4).clamp(110, 170).min(client_r.w / 2);
        let left_r = PxRect {
            x: client_r.x,
            y: body_y,
            w: nav_pane_w,
            h: body_h,
        };
        fill_rect(buf, w, h, left_r, [0xF1, 0xF5, 0xFB, 0xFF]);

        let tree_items = [
            ("Favorites", 0),
            ("Desktop", 12),
            ("Downloads", 12),
            ("Libraries", 0),
            ("Documents", 12),
            ("Computer", 0),
            ("Local Disk (C:)", 12),
            ("Network", 0),
        ];
        let mut ty = left_r.y + 8;
        for &(label, indent) in &tree_items {
            if ty + 18 > left_r.y + left_r.h {
                break;
            }
            if label == "Computer" {
                fill_vgrad(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: left_r.x + 2,
                        y: ty - 2,
                        w: (left_r.w - 4).max(0),
                        h: 19,
                    },
                    [0xDC, 0xEC, 0xFC, 0xFF],
                    [0xC1, 0xDC, 0xFC, 0xFF],
                );
                draw_rect_1px(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: left_r.x + 2,
                        y: ty - 2,
                        w: (left_r.w - 4).max(0),
                        h: 19,
                    },
                    [0x7D, 0xA2, 0xCE, 0xFF],
                );
            }
            draw_text_rgba32(
                buf,
                w,
                left_r.x + 12 + indent,
                ty + 2,
                label,
                WIN7_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                left_r.x + left_r.w - 6,
            );
            ty += 20;
        }

        // Right Content Pane (white background + 1px splitter).
        let right_r = PxRect {
            x: left_r.x + left_r.w,
            y: body_y,
            w: (client_r.w - left_r.w).max(0),
            h: body_h,
        };
        fill_rect(buf, w, h, right_r, WIN7_COLOR_WINDOW_BG);
        vline(buf, w, h, right_r.x, right_r.y, right_r.h, [0xD6, 0xDF, 0xEC, 0xFF]);

        if right_r.w > 120 && right_r.h > 64 {
            draw_text_rgba32(
                buf,
                w,
                right_r.x + 14,
                right_r.y + 10,
                "Hard Disk Drives (1)",
                [0x1E, 0x39, 0x5B, 0xFF],
                TextStyle::regular(11.0),
                right_r.x + right_r.w - 8,
            );
            hline(
                buf,
                w,
                h,
                right_r.x + 132,
                right_r.y + 15,
                (right_r.w - 144).max(0),
                [0xDF, 0xE6, 0xEF, 0xFF],
            );

            // Local Disk (C:) drive tile with iconic Win7 blue storage usage bar.
            let tile_x = right_r.x + 18;
            let tile_y = right_r.y + 30;
            draw_win7_folder_icon_16(buf, w, h, tile_x, tile_y + 4);
            draw_text_rgba32(
                buf,
                w,
                tile_x + 24,
                tile_y,
                "Local Disk (C:)",
                WIN7_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                right_r.x + right_r.w - 8,
            );
            let bar_r = PxRect {
                x: tile_x + 24,
                y: tile_y + 15,
                w: 118.min((right_r.w - 50).max(20)),
                h: 11,
            };
            fill_rect(buf, w, h, bar_r, [0xE6, 0xE6, 0xE6, 0xFF]);
            draw_rect_1px(buf, w, h, bar_r, [0xBC, 0xBC, 0xBC, 0xFF]);
            let used_w = ((bar_r.w - 2) * 58 / 100).max(1);
            fill_vgrad(
                buf,
                w,
                h,
                PxRect {
                    x: bar_r.x + 1,
                    y: bar_r.y + 1,
                    w: used_w,
                    h: bar_r.h - 2,
                },
                [0x5A, 0xC8, 0xFA, 0xFF],
                [0x1B, 0x80, 0xCE, 0xFF],
            );
            if right_r.h > 82 {
                draw_text_rgba32(
                    buf,
                    w,
                    tile_x + 24,
                    tile_y + 29,
                    "42.8 GB free of 100 GB",
                    WIN7_COLOR_GRAY_TEXT,
                    TextStyle::regular(10.0),
                    right_r.x + right_r.w - 8,
                );
            }
        }
    }

    // 4. Bottom Details Pane (34px soft Aero blue-white gradient).
    if details_h >= 20 {
        let det_r = PxRect {
            x: client_r.x,
            y: client_r.y + client_r.h - details_h,
            w: client_r.w,
            h: details_h,
        };
        fill_vgrad(
            buf,
            w,
            h,
            det_r,
            [0xF1, 0xF5, 0xFB, 0xFF],
            [0xDC, 0xE6, 0xF4, 0xFF],
        );
        hline(buf, w, h, det_r.x, det_r.y, det_r.w, [0xCC, 0xDA, 0xEA, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            det_r.x + 12,
            det_r.y + 10,
            "Computer   |   Windows 7 SP1 (6.1.7601.17514)",
            [0x1E, 0x39, 0x5B, 0xFF],
            TextStyle::regular(11.0),
            det_r.x + det_r.w - 8,
        );
    }
}

/// Draws a crisp 5x3 downward dropdown chevron at `(x, y)`.
fn draw_small_dropdown_chevron(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, col: [u8; 4]) {
    hline(buf, w, h, x, y, 5, col);
    hline(buf, w, h, x + 1, y + 1, 3, col);
    put_px(buf, w, h, x + 2, y + 2, col);
}

/// Draws the authentic Windows 7 Explorer Command Bar:
/// - Aero blue-silver multi-stop vertical gradient with white top rim and steel-blue bottom divider
/// - Left commands: `Organize` (with subtle Aero hover bevel + dropdown chevron),
///   `Include in library`, `Share with`, `Burn`, `New folder`, separated by 1px etched ticks
/// - Right controls: view mode split-button, preview pane toggle, and circular blue Help `?` icon
fn draw_win7_explorer_command_bar(buf: &mut [u8], w: usize, h: usize, cmd_r: PxRect) {
    if cmd_r.w <= 0 || cmd_r.h < 16 {
        return;
    }

    // 1. Authentic Aero blue-silver multi-stop vertical gradient.
    let mid_y = cmd_r.h / 2;
    for row in 0..cmd_r.h {
        let py = cmd_r.y + row;
        let col = if row == 0 {
            [0xFF, 0xFF, 0xFF, 0xFF]
        } else if row == cmd_r.h - 1 {
            [0xB6, 0xC7, 0xDC, 0xFF]
        } else if row < mid_y {
            let t = (row - 1) as f32 / (mid_y - 1).max(1) as f32;
            lerp_rgba([0xF5, 0xF9, 0xFE, 0xFF], [0xE6, 0xF0, 0xFA, 0xFF], t)
        } else {
            let t = (row - mid_y) as f32 / (cmd_r.h - 1 - mid_y).max(1) as f32;
            lerp_rgba([0xDC, 0xE8, 0xF7, 0xFF], [0xE8, 0xF1, 0xFC, 0xFF], t)
        };
        hline(buf, w, h, cmd_r.x, py, cmd_r.w, col);
    }

    // 2. Right-side controls: View mode split-button | Preview pane toggle | Help '?' badge.
    let btn_h = (cmd_r.h - 6).clamp(14, 22);
    let btn_y = cmd_r.y + (cmd_r.h - btn_h) / 2;
    let mut right_limit = cmd_r.x + cmd_r.w - 6;

    // 2a. Circular blue Aero Help '?' icon (18x18 slot at far right).
    if right_limit - 22 > cmd_r.x + 80 {
        let help_x = right_limit - 18;
        let help_cx = help_x + 9;
        let help_cy = cmd_r.y + cmd_r.h / 2;
        for dy in -7i32..=7 {
            for dx in -7i32..=7 {
                let d2 = dx * dx + dy * dy;
                if d2 <= 49 {
                    let col = if d2 >= 36 {
                        [0x1D, 0x5B, 0x9C, 0xFF]
                    } else if dy < 0 {
                        [0x56, 0xA8, 0xEE, 0xFF]
                    } else {
                        [0x28, 0x76, 0xC8, 0xFF]
                    };
                    put_px(buf, w, h, help_cx + dx, help_cy + dy, col);
                }
            }
        }
        // Crisp white '?' glyph inside the circular help badge.
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        hline(buf, w, h, help_cx - 2, help_cy - 4, 4, white);
        put_px(buf, w, h, help_cx - 2, help_cy - 3, white);
        put_px(buf, w, h, help_cx + 2, help_cy - 3, white);
        put_px(buf, w, h, help_cx + 1, help_cy - 2, white);
        put_px(buf, w, h, help_cx, help_cy - 1, white);
        put_px(buf, w, h, help_cx, help_cy, white);
        put_px(buf, w, h, help_cx, help_cy + 2, white);
        put_px(buf, w, h, help_cx, help_cy + 3, white);
        right_limit = help_x - 6;
    }

    // 2b. Preview pane toggle button (22px wide with miniature split-pane icon).
    if right_limit - 26 > cmd_r.x + 80 {
        let prev_r = PxRect {
            x: right_limit - 22,
            y: btn_y,
            w: 22,
            h: btn_h,
        };
        draw_rect_1px(buf, w, h, prev_r, [0xA9, 0xC0, 0xDC, 0xFF]);
        let ic_x = prev_r.x + 4;
        let ic_y = prev_r.y + (btn_h - 10) / 2;
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: ic_x, y: ic_y, w: 14, h: 10 },
            [0xFF, 0xFF, 0xFF, 0xFF],
        );
        // Right preview pane tint inside the miniature icon.
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: ic_x + 8, y: ic_y + 1, w: 5, h: 8 },
            [0x86, 0xBD, 0xF2, 0xFF],
        );
        draw_rect_1px(
            buf,
            w,
            h,
            PxRect { x: ic_x, y: ic_y, w: 14, h: 10 },
            [0x4A, 0x6F, 0x99, 0xFF],
        );
        vline(buf, w, h, ic_x + 7, ic_y + 1, 8, [0x4A, 0x6F, 0x99, 0xFF]);
        right_limit = prev_r.x - 5;
    }

    // 2c. View mode split-button (34px wide: view icon | divider | dropdown chevron).
    if right_limit - 38 > cmd_r.x + 80 {
        let view_r = PxRect {
            x: right_limit - 34,
            y: btn_y,
            w: 34,
            h: btn_h,
        };
        fill_vgrad(
            buf,
            w,
            h,
            view_r,
            [0xF9, 0xFC, 0xFF, 0xFF],
            [0xDC, 0xE9, 0xF8, 0xFF],
        );
        draw_rect_1px(buf, w, h, view_r, [0x98, 0xB8, 0xDC, 0xFF]);
        // Miniature details/tiles view icon on the left half of the split button.
        let vx = view_r.x + 5;
        let vy = view_r.y + (btn_h - 10) / 2;
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: vx, y: vy, w: 5, h: 4 },
            [0x5E, 0x9E, 0xE2, 0xFF],
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: vx, y: vy + 6, w: 5, h: 4 },
            [0x5E, 0x9E, 0xE2, 0xFF],
        );
        hline(buf, w, h, vx + 7, vy + 1, 5, [0x3D, 0x5B, 0x7C, 0xFF]);
        hline(buf, w, h, vx + 7, vy + 3, 4, [0x7A, 0x96, 0xB4, 0xFF]);
        hline(buf, w, h, vx + 7, vy + 7, 5, [0x3D, 0x5B, 0x7C, 0xFF]);
        hline(buf, w, h, vx + 7, vy + 9, 4, [0x7A, 0x96, 0xB4, 0xFF]);
        // Vertical split divider inside the view mode button.
        vline(
            buf,
            w,
            h,
            view_r.x + 21,
            view_r.y + 2,
            (view_r.h - 4).max(0),
            [0xB2, 0xC6, 0xDD, 0xFF],
        );
        draw_small_dropdown_chevron(
            buf,
            w,
            h,
            view_r.x + 25,
            view_r.y + btn_h / 2 - 1,
            [0x1E, 0x39, 0x5B, 0xFF],
        );
        right_limit = view_r.x - 8;
    }

    // 3. Left-side command buttons with authentic Aero hover bevel, dropdown chevrons, and separator ticks.
    let items: [(&str, bool, bool); 5] = [
        ("Organize", true, true),
        ("Include in library", true, false),
        ("Share with", true, false),
        ("Burn", false, false),
        ("New folder", false, false),
    ];
    let text_style = TextStyle::regular(11.0);
    let text_col = [0x1E, 0x39, 0x5B, 0xFF];
    let text_y = cmd_r.y + ((cmd_r.h - 11) / 2).max(2);
    let mut cur_x = cmd_r.x + 8;

    for (idx, &(label, has_dropdown, show_hover_bevel)) in items.iter().enumerate() {
        let label_w = measure_text_px(label, text_style).max(label.len() as i32 * 5);
        let btn_w = label_w + if has_dropdown { 22 } else { 14 };
        if cur_x + btn_w > right_limit {
            break;
        }
        let item_r = PxRect {
            x: cur_x,
            y: btn_y,
            w: btn_w,
            h: btn_h,
        };
        if show_hover_bevel {
            // Subtle Aero glass hover bevel on the primary Organize command.
            fill_vgrad(
                buf,
                w,
                h,
                item_r,
                [0xFC, 0xFE, 0xFF, 0xFF],
                [0xD2, 0xE6, 0xFC, 0xFF],
            );
            draw_rect_1px(buf, w, h, item_r, [0x8E, 0xB3, 0xDC, 0xFF]);
            draw_rect_1px(
                buf,
                w,
                h,
                PxRect {
                    x: item_r.x + 1,
                    y: item_r.y + 1,
                    w: (item_r.w - 2).max(0),
                    h: (item_r.h - 2).max(0),
                },
                [0xF2, 0xF8, 0xFF, 0xFF],
            );
        }
        draw_text_rgba32(
            buf,
            w,
            item_r.x + 7,
            text_y,
            label,
            text_col,
            text_style,
            (item_r.x + item_r.w - 4).min(right_limit),
        );
        if has_dropdown {
            draw_small_dropdown_chevron(
                buf,
                w,
                h,
                item_r.x + item_r.w - 11,
                cmd_r.y + cmd_r.h / 2 - 1,
                text_col,
            );
        }
        cur_x += btn_w + 4;
        // Crisp 2px etched vertical separator tick between command buttons.
        if idx + 1 < items.len() && cur_x + 6 < right_limit {
            vline(
                buf,
                w,
                h,
                cur_x,
                cmd_r.y + 5,
                (cmd_r.h - 10).max(4),
                [0xB8, 0xCA, 0xDF, 0xFF],
            );
            vline(
                buf,
                w,
                h,
                cur_x + 1,
                cmd_r.y + 5,
                (cmd_r.h - 10).max(4),
                [0xF6, 0xFA, 0xFF, 0xFF],
            );
            cur_x += 6;
        }
    }
}

fn draw_aero_nav_circle(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    radius: i32,
    is_back: bool,
) {
    let r2 = (radius * radius) as f32;
    let rf = radius as f32;
    for dy in -radius..=radius {
        for dx in -radius..=radius {
            let d2 = (dx * dx + dy * dy) as f32;
            if d2 > r2 {
                continue;
            }
            let d = d2.sqrt();
            let px = cx + dx;
            let py = cy + dy;
            if d > rf - 1.1 {
                blend_px(buf, w, h, px, py, [0x26, 0x4E, 0x7A, 0xE0]);
            } else {
                let t = ((dy as f32 + rf) / (2.0 * rf)).clamp(0.0, 1.0);
                let col = if is_back {
                    lerp_rgba([0x66, 0xB8, 0xFA, 0xEE], [0x1D, 0x6A, 0xB8, 0xF4], t)
                } else {
                    lerp_rgba([0xB4, 0xD2, 0xEC, 0xC8], [0x82, 0xA8, 0xCC, 0xD0], t)
                };
                blend_px(buf, w, h, px, py, col);
                if dy < 0 {
                    blend_px(buf, w, h, px, py, [0xFF, 0xFF, 0xFF, 0x48]);
                }
            }
        }
    }
    // Crisp white directional arrow inside the nav orb.
    let arrow = [0xFF, 0xFF, 0xFF, 0xFF];
    hline(buf, w, h, cx - 4, cy, 9, arrow);
    if is_back {
        for i in 1..=3 {
            put_px(buf, w, h, cx - 4 + i, cy - i, arrow);
            put_px(buf, w, h, cx - 4 + i, cy + i, arrow);
        }
    } else {
        for i in 1..=3 {
            put_px(buf, w, h, cx + 4 - i, cy - i, arrow);
            put_px(buf, w, h, cx + 4 - i, cy + i, arrow);
        }
    }
}

// ============================================================================
// Windows 7 Aero Superbar, Glowing Start Orb & Aero Peek Sliver
// ============================================================================

/// Renders the Windows 7 Aero Superbar (`Shell_TrayWnd`) in any `TaskbarEdge` orientation,
/// including translucent glass sheen, the glowing circular Start Orb, Superbar app tiles,
/// Notification Area + clock, and the 15px Aero Peek Show Desktop glass sliver.
fn draw_win7_superbar(buf: &mut [u8], w: usize, h: usize, exp: &Win7ExplorerRecomp) {
    let wi = w as i32;
    let hi = h as i32;
    let bar_r = effective_taskbar_rect(exp, wi, hi);
    if bar_r.w <= 0 || bar_r.h <= 0 {
        return;
    }

    // 1. Translucent Aero Glass taskbar base with diagonal reflection streaks.
    draw_aero_glass_surface(
        buf,
        w,
        h,
        bar_r,
        WIN7_COLOR_TASKBAR_TOP,
        WIN7_COLOR_TASKBAR_BOT,
        0x18,
    );

    // Crisp 1px dark outer edge + 1px icy white specular inner highlight edge.
    match exp.edge {
        TaskbarEdge::Bottom => {
            blend_hline(buf, w, h, bar_r.x, bar_r.y, bar_r.w, WIN7_COLOR_TASKBAR_OUTER_EDGE);
            blend_hline(
                buf,
                w,
                h,
                bar_r.x,
                bar_r.y + 1,
                bar_r.w,
                WIN7_COLOR_TASKBAR_INNER_EDGE,
            );
        }
        TaskbarEdge::Top => {
            blend_hline(
                buf,
                w,
                h,
                bar_r.x,
                bar_r.y + bar_r.h - 1,
                bar_r.w,
                WIN7_COLOR_TASKBAR_OUTER_EDGE,
            );
            blend_hline(
                buf,
                w,
                h,
                bar_r.x,
                bar_r.y + bar_r.h - 2,
                bar_r.w,
                WIN7_COLOR_TASKBAR_INNER_EDGE,
            );
        }
        TaskbarEdge::Left => {
            blend_vline(
                buf,
                w,
                h,
                bar_r.x + bar_r.w - 1,
                bar_r.y,
                bar_r.h,
                WIN7_COLOR_TASKBAR_OUTER_EDGE,
            );
            blend_vline(
                buf,
                w,
                h,
                bar_r.x + bar_r.w - 2,
                bar_r.y,
                bar_r.h,
                WIN7_COLOR_TASKBAR_INNER_EDGE,
            );
        }
        TaskbarEdge::Right => {
            blend_vline(buf, w, h, bar_r.x, bar_r.y, bar_r.h, WIN7_COLOR_TASKBAR_OUTER_EDGE);
            blend_vline(
                buf,
                w,
                h,
                bar_r.x + 1,
                bar_r.y,
                bar_r.h,
                WIN7_COLOR_TASKBAR_INNER_EDGE,
            );
        }
    }

    // 2. Glowing circular Windows 7 Start Orb.
    let orb_r = match exp.edge {
        TaskbarEdge::Bottom | TaskbarEdge::Top => PxRect {
            x: bar_r.x,
            y: bar_r.y,
            w: (if exp.small_icons { 44 } else { 54 }).min(bar_r.w),
            h: bar_r.h,
        },
        TaskbarEdge::Left | TaskbarEdge::Right => PxRect {
            x: bar_r.x,
            y: bar_r.y,
            w: bar_r.w,
            h: exp.taskbar_thickness().min(bar_r.h),
        },
    };
    draw_win7_start_orb(buf, w, h, orb_r, exp.start_menu_open, exp.small_icons);

    // 3. Aero Peek "Show desktop" glass sliver (15px wide at far right, or 15px tall at bottom).
    let peek_r = match exp.edge {
        TaskbarEdge::Bottom | TaskbarEdge::Top => PxRect {
            x: (bar_r.x + bar_r.w - WIN7_AERO_PEEK_SLIVER_W).max(bar_r.x),
            y: bar_r.y,
            w: WIN7_AERO_PEEK_SLIVER_W.min(bar_r.w),
            h: bar_r.h,
        },
        TaskbarEdge::Left | TaskbarEdge::Right => PxRect {
            x: bar_r.x,
            y: (bar_r.y + bar_r.h - WIN7_AERO_PEEK_SLIVER_W).max(bar_r.y),
            w: bar_r.w,
            h: WIN7_AERO_PEEK_SLIVER_W.min(bar_r.h),
        },
    };
    draw_win7_aero_peek_sliver(
        buf,
        w,
        h,
        peek_r,
        exp.edge,
        exp.aero_peek_active || exp.desktop_shown,
    );

    // 4. Notification Area & TrayClockWClass.
    match exp.edge {
        TaskbarEdge::Bottom | TaskbarEdge::Top => {
            let clock_text = exp.tray_clock_hwnd.text.as_str();
            let clock_style = TextStyle::regular(11.0);
            let date_style = TextStyle::regular(10.0);
            let clock_text_w = measure_text_px(clock_text, clock_style);
            let date_text_w = if bar_r.h >= 36 {
                measure_text_px("12/14/2026", date_style)
            } else {
                0
            };
            let clock_w = clock_text_w.max(date_text_w).max(52) + 14;
            // 74px icon strip (8px left pad + 18px chevron + 20px net + 20px speaker + 8px gap).
            let notify_w = (clock_w + 74).min((bar_r.w - orb_r.w - peek_r.w - 8).max(0));
            let notify_x = peek_r.x - notify_w;
            if notify_w >= 48 {
                let notify_r = PxRect {
                    x: notify_x,
                    y: bar_r.y,
                    w: notify_w,
                    h: bar_r.h,
                };
                draw_win7_tray_notify_horizontal(buf, w, h, notify_r, exp);
            }

            // 5. Superbar task tiles between Start Orb and Notification Area.
            let task_x = orb_r.x + orb_r.w + 4;
            let task_w = (notify_x - task_x - 6).max(0);
            if task_w >= 48 {
                let task_r = PxRect {
                    x: task_x,
                    y: bar_r.y,
                    w: task_w,
                    h: bar_r.h,
                };
                draw_win7_superbar_tasks_horizontal(buf, w, h, task_r, exp);
            }
        }
        TaskbarEdge::Left | TaskbarEdge::Right => {
            let clock_h = 34.min((peek_r.y - (orb_r.y + orb_r.h)).max(0));
            if clock_h >= 20 {
                let clock_y = peek_r.y - clock_h;
                draw_text_rgba32(
                    buf,
                    w,
                    bar_r.x + 6,
                    clock_y + (clock_h - 10) / 2,
                    exp.tray_clock_hwnd.text.as_str(),
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::regular(10.0),
                    bar_r.x + bar_r.w - 4,
                );
            }
        }
    }
}

/// Renders the glowing circular Windows 7 Start Orb with radial cyan-blue bottom glow,
/// glossy upper specular crescent, crisp 1px outer/inner rims, and the 4-pane Windows flag.
fn draw_win7_start_orb(
    buf: &mut [u8],
    w: usize,
    h: usize,
    orb_r: PxRect,
    is_open: bool,
    small_icons: bool,
) {
    let cx = orb_r.x + orb_r.w / 2;
    let cy = orb_r.y + orb_r.h / 2;
    let radius = if small_icons { 13 } else { 18 };
    let rf = radius as f32;

    // Outer luminous cyan halo when Start Menu is open (and subtle ambient glow when idle).
    let halo_r = radius + if is_open { 7 } else { 3 };
    let halo_max = halo_r as f32;
    for dy in -halo_r..=halo_r {
        for dx in -halo_r..=halo_r {
            let d = ((dx * dx + dy * dy) as f32).sqrt();
            if d > rf && d <= halo_max {
                let falloff = (1.0 - (d - rf) / (halo_max - rf).max(1.0)).clamp(0.0, 1.0);
                let alpha = (falloff * falloff * if is_open { 175.0 } else { 72.0 }) as u8;
                blend_px(buf, w, h, cx + dx, cy + dy, [0x48, 0xD0, 0xFF, alpha]);
            }
        }
    }

    // Circular glass orb body with bottom radial cyan glow + curved elliptical gloss dome.
    for dy in -radius..=radius {
        for dx in -radius..=radius {
            let d = ((dx * dx + dy * dy) as f32).sqrt();
            if d > rf {
                continue;
            }
            let px = cx + dx;
            let py = cy + dy;

            if d > rf - 1.15 {
                // Crisp 1px dark outer orb rim.
                blend_px(buf, w, h, px, py, [0x0D, 0x26, 0x42, 0xF0]);
                continue;
            }
            if d > rf - 2.2 {
                // 1px bright cyan-white inner glass bevel (brighter along top arc).
                let rim_a = if dy < 0 { 0xDE } else { 0xBC };
                blend_px(buf, w, h, px, py, [0xA8, 0xE4, 0xFF, rim_a]);
                continue;
            }

            // Bottom-centered radial cyan glow.
            let gx = dx as f32 / rf;
            let gy = (dy as f32 - rf * 0.55) / rf;
            let glow_d = (gx * gx + gy * gy).sqrt().clamp(0.0, 1.25);
            let glow = (1.0 - glow_d / 1.25).clamp(0.0, 1.0);
            let boost = if is_open { 1.28 } else { 1.0 };

            let base_r = (14.0 + glow * glow * 64.0 * boost).clamp(0.0, 255.0) as u8;
            let base_g = (52.0 + glow * 165.0 * boost).clamp(0.0, 255.0) as u8;
            let base_b = (96.0 + glow * 155.0 * boost).clamp(0.0, 255.0) as u8;
            put_px(buf, w, h, px, py, [base_r, base_g, base_b, 0xFF]);

            // Authentic curved elliptical upper gloss highlight dome on the Win7 Start Orb.
            if dy < 1 {
                let ex = dx as f32 / (rf * 0.84);
                let ey = (dy as f32 + rf * 0.44) / (rf * 0.52);
                let ellipse_d = ex * ex + ey * ey;
                if ellipse_d <= 1.0 {
                    let dome = (1.0 - ellipse_d).sqrt();
                    let top_bias = ((-dy as f32) / rf).clamp(0.15, 1.0);
                    let peak = if is_open { 175.0 } else { 150.0 };
                    let spec_a = (dome * top_bias * peak).clamp(0.0, 255.0) as u8;
                    blend_px(buf, w, h, px, py, [0xF0, 0xFB, 0xFF, spec_a]);
                }
            }
        }
    }

    // Authentic 4-pane waving Windows 7 flag emblem symmetrically centered on (cx, cy).
    let p = if small_icons { 4 } else { 6 };
    let gap = 2;
    let total_w = p * 2 + gap;
    let total_h = p * 2 + gap + 1;
    let ox = cx - total_w / 2;
    let oy = cy - total_h / 2;
    let panes: [(PxRect, [u8; 4]); 4] = [
        (PxRect { x: ox, y: oy, w: p, h: p }, [0xF2, 0x50, 0x22, 0xFF]),
        (
            PxRect { x: ox + p + gap, y: oy + 1, w: p, h: p },
            [0x7F, 0xBA, 0x00, 0xFF],
        ),
        (
            PxRect { x: ox, y: oy + p + gap, w: p, h: p },
            [0x00, 0xA4, 0xEF, 0xFF],
        ),
        (
            PxRect { x: ox + p + gap, y: oy + p + gap + 1, w: p, h: p },
            [0xFF, 0xB9, 0x00, 0xFF],
        ),
    ];
    // Subtle 1px dark drop shadow under each flag pane for crisp contrast against glass.
    for &(r, _) in &panes {
        for sy in (r.y + 1)..(r.y + r.h + 1) {
            for sx in (r.x + 1)..(r.x + r.w + 1) {
                blend_px(buf, w, h, sx, sy, [0x06, 0x1A, 0x30, 0x70]);
            }
        }
    }
    for &(r, col) in &panes {
        fill_rect(buf, w, h, r, col);
    }
}

/// Renders the recessed 15px Windows 7 Aero Peek "Show desktop" glass sliver.
fn draw_win7_aero_peek_sliver(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    edge: TaskbarEdge,
    active: bool,
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    // Keep the outer 1px taskbar edge crisp while tinting the glass sliver body inside.
    let body = match edge {
        TaskbarEdge::Bottom => PxRect {
            x: r.x,
            y: r.y + 1,
            w: r.w,
            h: (r.h - 1).max(0),
        },
        TaskbarEdge::Top => PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: (r.h - 1).max(0),
        },
        TaskbarEdge::Left => PxRect {
            x: r.x,
            y: r.y,
            w: (r.w - 1).max(0),
            h: r.h,
        },
        TaskbarEdge::Right => PxRect {
            x: r.x + 1,
            y: r.y,
            w: (r.w - 1).max(0),
            h: r.h,
        },
    };
    let (top, bot) = if active {
        (WIN7_COLOR_PEEK_ACTIVE_TOP, WIN7_COLOR_PEEK_ACTIVE_BOT)
    } else {
        (WIN7_COLOR_PEEK_IDLE_TOP, WIN7_COLOR_PEEK_IDLE_BOT)
    };
    blend_vgrad(buf, w, h, body, top, bot);

    // Upper-half glass sheen + subtle hover highlight glow when active.
    let sheen_h = (body.h / 2).max(1);
    blend_rect(
        buf,
        w,
        h,
        PxRect {
            x: body.x,
            y: body.y,
            w: body.w,
            h: sheen_h,
        },
        [0xFF, 0xFF, 0xFF, if active { 0x48 } else { 0x22 }],
    );
    if active && body.w > 2 && body.h > 4 {
        let glow_h = (body.h / 3).max(2);
        blend_vgrad(
            buf,
            w,
            h,
            PxRect {
                x: body.x + 1,
                y: body.y + body.h - glow_h,
                w: (body.w - 2).max(1),
                h: glow_h,
            },
            [0xE0, 0xF6, 0xFF, 0x18],
            [0xE0, 0xF6, 0xFF, 0x5A],
        );
    }

    // Crisp 1px dark outer divider + 1px light inner highlight along leading and trailing edges.
    match edge {
        TaskbarEdge::Bottom | TaskbarEdge::Top => {
            blend_vline(buf, w, h, r.x, body.y, body.h, WIN7_COLOR_TASKBAR_OUTER_EDGE);
            if r.w > 2 {
                blend_vline(
                    buf,
                    w,
                    h,
                    r.x + 1,
                    body.y,
                    body.h,
                    [0xFF, 0xFF, 0xFF, if active { 0xA8 } else { 0x59 }],
                );
            }
            if r.w > 3 {
                blend_vline(
                    buf,
                    w,
                    h,
                    r.x + r.w - 1,
                    body.y,
                    body.h,
                    [0xFF, 0xFF, 0xFF, if active { 0x64 } else { 0x2C }],
                );
            }
        }
        TaskbarEdge::Left | TaskbarEdge::Right => {
            blend_hline(buf, w, h, body.x, r.y, body.w, WIN7_COLOR_TASKBAR_OUTER_EDGE);
            if r.h > 2 {
                blend_hline(
                    buf,
                    w,
                    h,
                    body.x,
                    r.y + 1,
                    body.w,
                    [0xFF, 0xFF, 0xFF, if active { 0xA8 } else { 0x59 }],
                );
            }
            if r.h > 3 {
                blend_hline(
                    buf,
                    w,
                    h,
                    body.x,
                    r.y + r.h - 1,
                    body.w,
                    [0xFF, 0xFF, 0xFF, if active { 0x64 } else { 0x2C }],
                );
            }
        }
    }
}

/// Blends a 1px rounded-corner Aero glass outline (omits the 4 outer corner pixels).
fn blend_rounded_rect_1px(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w < 3 || r.h < 3 {
        blend_rect_1px(buf, w, h, r, col);
        return;
    }
    blend_hline(buf, w, h, r.x + 1, r.y, r.w - 2, col);
    blend_hline(buf, w, h, r.x + 1, r.y + r.h - 1, r.w - 2, col);
    blend_vline(buf, w, h, r.x, r.y + 1, r.h - 2, col);
    blend_vline(buf, w, h, r.x + r.w - 1, r.y + 1, r.h - 2, col);
}

/// Renders an authentic Windows 7 Superbar button glass frame and bottom-centered
/// Color Hot-Track radial glow for active and pinned taskbar tiles.
fn draw_win7_taskbar_tile_glass_frame(
    buf: &mut [u8],
    w: usize,
    h: usize,
    tile_r: PxRect,
    accent: [u8; 4],
    is_active: bool,
) {
    if tile_r.w < 4 || tile_r.h < 4 {
        return;
    }
    let inner = PxRect {
        x: tile_r.x + 1,
        y: tile_r.y + 1,
        w: tile_r.w - 2,
        h: tile_r.h - 2,
    };

    if is_active {
        // Active Superbar Aero Glass tile with upper specular gloss and translucent body.
        blend_vgrad(
            buf,
            w,
            h,
            inner,
            [0xC8, 0xE6, 0xFF, 0x76],
            [0x5E, 0x9A, 0xCE, 0x7E],
        );
        blend_rect(
            buf,
            w,
            h,
            PxRect {
                x: inner.x,
                y: inner.y,
                w: inner.w,
                h: (inner.h / 2).max(1),
            },
            [0xFF, 0xFF, 0xFF, 0x26],
        );
    } else {
        // Subtle pinned tile glass sheen ready for hover radial glow.
        blend_vgrad(
            buf,
            w,
            h,
            inner,
            [0xFF, 0xFF, 0xFF, 0x1A],
            [0xD8, 0xEC, 0xFF, 0x0A],
        );
    }

    // Bottom-centered Color Hot-Track radial glow tinted by the app icon accent.
    let cx = inner.x as f32 + inner.w as f32 * 0.5;
    let cy = inner.y as f32 + inner.h as f32 * 0.92;
    let rx = (inner.w as f32 * 0.62).max(1.0);
    let ry = (inner.h as f32 * 0.78).max(1.0);
    let peak_alpha = if is_active { 92.0 } else { 26.0 };
    let y0 = inner.y.max(0);
    let y1 = (inner.y + inner.h).min(h as i32);
    let x0 = inner.x.max(0);
    let x1 = (inner.x + inner.w).min(w as i32);
    for py in y0..y1 {
        let dy = (py as f32 - cy) / ry;
        let dy2 = dy * dy;
        for px in x0..x1 {
            let dx = (px as f32 - cx) / rx;
            let dist2 = dx * dx + dy2;
            if dist2 < 1.0 {
                let falloff = 1.0 - dist2;
                let a = (falloff * falloff * peak_alpha).clamp(0.0, 255.0) as u8;
                if a > 0 {
                    blend_px(buf, w, h, px, py, [accent[0], accent[1], accent[2], a]);
                }
            }
        }
    }

    // Dual 1px Aero glass frame (soft dark outer rim + bright inner highlight bevel).
    if is_active {
        blend_rounded_rect_1px(buf, w, h, tile_r, [0x00, 0x00, 0x00, 0x73]);
        blend_rect_1px(buf, w, h, inner, [0xFF, 0xFF, 0xFF, 0x6C]);
    } else {
        blend_rounded_rect_1px(buf, w, h, tile_r, [0x00, 0x00, 0x00, 0x34]);
        blend_rect_1px(buf, w, h, inner, [0xFF, 0xFF, 0xFF, 0x2A]);
    }
}

fn draw_win7_superbar_tasks_horizontal(
    buf: &mut [u8],
    w: usize,
    h: usize,
    task_r: PxRect,
    exp: &Win7ExplorerRecomp,
) {
    let never_combine = exp.combine_mode == TaskbarCombineMode::NeverCombine;
    let tile_w = if never_combine {
        152
    } else if exp.small_icons {
        44
    } else {
        56
    };
    let tile_h = (task_r.h - 4).max(20);
    let tile_y = task_r.y + 2;

    let apps: [(&str, bool, [u8; 4]); 3] = [
        ("Internet Explorer", false, [0x2A, 0x9D, 0xF4, 0xFF]),
        ("Windows Explorer", !exp.desktop_shown, [0xF2, 0xC1, 0x4E, 0xFF]),
        ("Media Player", false, [0xF0, 0x7A, 0x26, 0xFF]),
    ];

    let mut cur_x = task_r.x;
    for &(label, is_active, accent) in &apps {
        if cur_x + tile_w > task_r.x + task_r.w {
            break;
        }
        let tile_r = PxRect {
            x: cur_x,
            y: tile_y,
            w: tile_w,
            h: tile_h,
        };
        draw_win7_taskbar_tile_glass_frame(buf, w, h, tile_r, accent, is_active);

        // App glyph inside tile.
        let icon_x = if never_combine {
            tile_r.x + 8
        } else {
            tile_r.x + (tile_r.w - 16) / 2
        };
        let icon_y = tile_r.y + (tile_r.h - 16) / 2;
        if label == "Windows Explorer" {
            draw_win7_folder_icon_16(buf, w, h, icon_x, icon_y);
        } else {
            fill_vgrad(
                buf,
                w,
                h,
                PxRect {
                    x: icon_x + 1,
                    y: icon_y + 1,
                    w: 14,
                    h: 14,
                },
                accent,
                [
                    (accent[0] / 2).max(12),
                    (accent[1] / 2).max(12),
                    (accent[2] / 2).max(12),
                    0xFF,
                ],
            );
            draw_rect_1px(
                buf,
                w,
                h,
                PxRect {
                    x: icon_x + 1,
                    y: icon_y + 1,
                    w: 14,
                    h: 14,
                },
                [0xE8, 0xF4, 0xFF, 0xFF],
            );
        }

        if never_combine {
            draw_text_rgba32(
                buf,
                w,
                icon_x + 22,
                tile_r.y + (tile_r.h - 10) / 2,
                label,
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::regular(11.0),
                tile_r.x + tile_r.w - 6,
            );
        }

        cur_x += tile_w + 3;
    }
}

fn draw_win7_tray_notify_horizontal(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    exp: &Win7ExplorerRecomp,
) {
    // Subtle dark glass tray inset preserving the top 2px taskbar dual-border.
    let inset_y = if exp.edge == TaskbarEdge::Bottom { r.y + 2 } else { r.y };
    let inset_h = (r.h - 2).max(1);
    blend_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: inset_y,
            w: r.w,
            h: inset_h,
        },
        [0x09, 0x1B, 0x2C, 0x36],
    );
    let cy = r.y + r.h / 2;

    // Evenly spaced tray icon slots (18px chevron + 20px network + 20px volume + 8px gap).
    let mut cx = r.x + 8;

    // 1. Upward notification overflow chevron (^) centered in 18px slot.
    let chev_x = cx + 5;
    for i in 0..4 {
        put_px(buf, w, h, chev_x + i, cy + 2 - i, [0xE6, 0xF4, 0xFF, 0xFF]);
        put_px(buf, w, h, chev_x + 6 - i, cy + 2 - i, [0xE6, 0xF4, 0xFF, 0xFF]);
    }
    cx += 18;

    // 2. Mini network signal bars (4 ascending bars) centered in 20px slot.
    let net_x = cx + 4;
    for bar in 0..4 {
        let bh = 3 + bar * 2;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: net_x + bar * 3,
                y: cy + 5 - bh,
                w: 2,
                h: bh,
            },
            [0xEC, 0xF6, 0xFF, 0xFF],
        );
    }
    cx += 20;

    // 3. Volume speaker + subtle sound wave arcs centered in 20px slot.
    let spk_x = cx + 5;
    fill_rect(buf, w, h, PxRect { x: spk_x, y: cy - 2, w: 3, h: 4 }, [0xEC, 0xF6, 0xFF, 0xFF]);
    vline(buf, w, h, spk_x + 3, cy - 3, 6, [0xEC, 0xF6, 0xFF, 0xFF]);
    vline(buf, w, h, spk_x + 4, cy - 4, 8, [0xEC, 0xF6, 0xFF, 0xFF]);
    blend_vline(buf, w, h, spk_x + 6, cy - 2, 4, [0xD8, 0xEE, 0xFF, 0xD0]);
    blend_vline(buf, w, h, spk_x + 8, cy - 3, 6, [0xD8, 0xEE, 0xFF, 0x98]);
    cx += 20 + 8;

    // 4. Crisp white Segoe UI clock centered in the remaining clock area before the Peek sliver.
    let clock_area_right = (r.x + r.w - 6).max(cx + 1);
    let clock_area_w = (clock_area_right - cx).max(1);
    let clock_text = exp.tray_clock_hwnd.text.as_str();
    let clock_style = TextStyle::regular(11.0);
    let clock_tw = measure_text_px(clock_text, clock_style);
    let clock_x = cx + ((clock_area_w - clock_tw) / 2).max(0);
    if r.h >= 36 {
        let date_text = "12/14/2026";
        let date_style = TextStyle::regular(10.0);
        let date_tw = measure_text_px(date_text, date_style);
        let date_x = cx + ((clock_area_w - date_tw) / 2).max(0);
        draw_text_rgba32(
            buf,
            w,
            clock_x,
            r.y + 6,
            clock_text,
            [0xFF, 0xFF, 0xFF, 0xFF],
            clock_style,
            clock_area_right,
        );
        draw_text_rgba32(
            buf,
            w,
            date_x,
            r.y + 21,
            date_text,
            [0xEB, 0xF4, 0xFF, 0xFF],
            date_style,
            clock_area_right,
        );
    } else {
        draw_text_rgba32(
            buf,
            w,
            clock_x,
            r.y + (r.h - 10) / 2,
            clock_text,
            [0xFF, 0xFF, 0xFF, 0xFF],
            clock_style,
            clock_area_right,
        );
    }
}

// ============================================================================
// Windows 7 Aero Start Menu (DV2ControlHost)
// ============================================================================

fn draw_win7_start_menu(buf: &mut [u8], w: usize, h: usize, exp: &Win7ExplorerRecomp) {
    let wi = w as i32;
    let hi = h as i32;
    let bar_r = effective_taskbar_rect(exp, wi, hi);
    let menu_w = 396.min((wi - 8).max(200));
    let menu_h = 420.min((hi - bar_r.h - 8).max(180));

    let (mx, my) = match exp.edge {
        TaskbarEdge::Bottom => (2, (bar_r.y - menu_h).max(2)),
        TaskbarEdge::Top => (2, (bar_r.y + bar_r.h).min(hi - menu_h).max(2)),
        TaskbarEdge::Left => ((bar_r.x + bar_r.w).min(wi - menu_w).max(2), 2),
        TaskbarEdge::Right => ((bar_r.x - menu_w).max(2), 2),
    };
    let menu_r = PxRect {
        x: mx,
        y: my,
        w: menu_w,
        h: menu_h,
    };

    // Translucent dark-blue Aero Glass outer shell with 7px borders.
    for ring in 1..=4 {
        let a = (56 - ring * 12).max(8) as u8;
        blend_rect_1px(
            buf,
            w,
            h,
            PxRect {
                x: menu_r.x - ring,
                y: menu_r.y - ring,
                w: menu_r.w + ring * 2,
                h: menu_r.h + ring * 2,
            },
            [0x05, 0x10, 0x1B, a],
        );
    }
    draw_aero_glass_surface(
        buf,
        w,
        h,
        menu_r,
        [0x2A, 0x4E, 0x72, 0xDC],
        [0x12, 0x29, 0x40, 0xE8],
        0x16,
    );
    blend_rect_1px(buf, w, h, menu_r, WIN7_COLOR_AERO_FRAME_OUTER);
    blend_rect_1px(
        buf,
        w,
        h,
        PxRect {
            x: menu_r.x + 1,
            y: menu_r.y + 1,
            w: menu_r.w - 2,
            h: menu_r.h - 2,
        },
        WIN7_COLOR_AERO_FRAME_INNER,
    );

    let pad = WIN7_AERO_BORDER_WIDTH;
    let left_w = ((menu_r.w - pad * 2) * 61 / 100).max(110);
    let left_r = PxRect {
        x: menu_r.x + pad,
        y: menu_r.y + pad,
        w: left_w,
        h: (menu_r.h - pad * 2 - 34).max(60),
    };
    fill_rect(buf, w, h, left_r, WIN7_COLOR_WINDOW_BG);
    draw_rect_1px(buf, w, h, left_r, [0x7F, 0x9D, 0xB9, 0xFF]);

    // Left column programs list + All Programs bar.
    let progs = [
        "Internet Explorer",
        "Windows Explorer",
        "Notepad",
        "Calculator",
        "Paint",
        "Command Prompt",
        "Snipping Tool",
    ];
    let mut py = left_r.y + 8;
    let all_progs_y = left_r.y + left_r.h - 26;
    for &prog in &progs {
        if py + 28 > all_progs_y {
            break;
        }
        draw_win7_folder_icon_16(buf, w, h, left_r.x + 8, py + 4);
        draw_text_rgba32(
            buf,
            w,
            left_r.x + 30,
            py + 7,
            prog,
            WIN7_COLOR_WINDOW_TEXT,
            TextStyle::regular(11.0),
            left_r.x + left_r.w - 6,
        );
        py += 28;
    }

    hline(buf, w, h, left_r.x + 8, all_progs_y, left_r.w - 16, [0xDC, 0xE2, 0xEA, 0xFF]);
    draw_text_rgba32(
        buf,
        w,
        left_r.x + 22,
        all_progs_y + 7,
        load_string(812).unwrap_or("All Programs"),
        WIN7_COLOR_WINDOW_TEXT,
        TextStyle::regular(11.0),
        left_r.x + left_r.w - 12,
    );

    // Instant Search edit box below the left white column.
    let search_r = PxRect {
        x: left_r.x,
        y: left_r.y + left_r.h + 6,
        w: left_r.w,
        h: 22,
    };
    fill_rect(buf, w, h, search_r, WIN7_COLOR_WINDOW_BG);
    draw_rect_1px(buf, w, h, search_r, [0x5B, 0x7B, 0x9B, 0xFF]);
    draw_text_rgba32(
        buf,
        w,
        search_r.x + 7,
        search_r.y + 5,
        load_string(732).unwrap_or("Search programs and files"),
        WIN7_COLOR_GRAY_TEXT,
        TextStyle::new(11.0, false, true, false),
        search_r.x + search_r.w - 6,
    );

    // Right translucent glass column: user places + Shut down split button.
    let right_x = left_r.x + left_r.w + 8;
    let right_w = (menu_r.x + menu_r.w - pad - right_x).max(60);
    let places = [
        "Administrator",
        "Documents",
        "Pictures",
        "Music",
        "---",
        "Computer",
        "Control Panel",
        "Devices and Printers",
        "Default Programs",
        "Help and Support",
    ];
    let mut ry = menu_r.y + pad + 18;
    let power_y = search_r.y;
    for &place in &places {
        if place == "---" {
            if ry + 6 < power_y {
                blend_hline(
                    buf,
                    w,
                    h,
                    right_x + 4,
                    ry + 2,
                    (right_w - 8).max(0),
                    [0xA4, 0xC8, 0xEA, 0x70],
                );
                ry += 8;
            }
            continue;
        }
        if ry + 22 > power_y - 4 {
            break;
        }
        draw_text_rgba32(
            buf,
            w,
            right_x + 6,
            ry + 4,
            place,
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::regular(11.0),
            right_x + right_w - 4,
        );
        ry += 22;
    }

    // Aero glass Shut down split button (`self.power_action.label()` | `>`).
    let pbtn_r = PxRect {
        x: right_x + 4,
        y: power_y,
        w: (right_w - 8).max(48),
        h: 22,
    };
    blend_vgrad(
        buf,
        w,
        h,
        pbtn_r,
        [0x8C, 0xB4, 0xD8, 0xB8],
        [0x36, 0x60, 0x8A, 0xCC],
    );
    blend_rect_1px(buf, w, h, pbtn_r, [0x14, 0x2B, 0x42, 0xE0]);
    let split_x = pbtn_r.x + pbtn_r.w - 18;
    blend_vline(buf, w, h, split_x, pbtn_r.y + 1, pbtn_r.h - 2, [0x14, 0x2B, 0x42, 0xCC]);
    draw_text_rgba32(
        buf,
        w,
        pbtn_r.x + 8,
        pbtn_r.y + 5,
        exp.power_action.label(),
        [0xFF, 0xFF, 0xFF, 0xFF],
        TextStyle::regular(11.0),
        split_x - 3,
    );
    // Split arrow triangle.
    let acy = pbtn_r.y + pbtn_r.h / 2;
    for col_i in 0..4 {
        let half = 3 - col_i;
        for dy in -half..=half {
            put_px(buf, w, h, split_x + 7 + col_i, acy + dy, [0xFF, 0xFF, 0xFF, 0xFF]);
        }
    }
}

// ============================================================================
// Active Windows 7 Aero Dialog Renderer (Aero Glass Chrome + Controls)
// ============================================================================

/// Renders an active Windows 7 Explorer dialog (`RecompDialogTree`) wrapped in an
/// authentic translucent Aero Glass frame (30px titlebar + 7px borders + connected
/// crimson Close button) over the desktop backdrop.
fn draw_win7_aero_dialog(buf: &mut [u8], w: usize, h: usize, dlg: &RecompDialogTree) {
    let wi = w as i32;
    let hi = h as i32;
    let bw = WIN7_AERO_BORDER_WIDTH;
    let th = WIN7_AERO_TITLEBAR_HEIGHT;

    let desired_w = (dlg.client_size.w + bw * 2).min(wi);
    let desired_h = (dlg.client_size.h + th + bw).min(hi);
    let win_r = PxRect {
        x: ((wi - desired_w) / 2).max(0),
        y: ((hi - desired_h) / 2).max(0),
        w: desired_w,
        h: desired_h,
    };

    let client_r = draw_win7_aero_window_frame(buf, w, h, win_r, &dlg.title, false);
    fill_rect(buf, w, h, client_r, WIN7_COLOR_DIALOG_FACE);

    // Draw groupboxes first so child controls sit cleanly on top.
    for ctrl in &dlg.children {
        if !ctrl.visible {
            continue;
        }
        let is_group = ctrl.class_name == "BUTTON" && (ctrl.style & 0x0F) == BS_GROUPBOX;
        if is_group {
            let r = PxRect {
                x: client_r.x + ctrl.rect.x,
                y: client_r.y + ctrl.rect.y,
                w: ctrl.rect.w,
                h: ctrl.rect.h,
            };
            draw_win7_groupbox(buf, w, h, r, &ctrl.text);
        }
    }

    // Draw all remaining controls.
    for ctrl in &dlg.children {
        if !ctrl.visible {
            continue;
        }
        let r = PxRect {
            x: client_r.x + ctrl.rect.x,
            y: client_r.y + ctrl.rect.y,
            w: ctrl.rect.w,
            h: ctrl.rect.h,
        };
        match ctrl.class_name {
            "BUTTON" => {
                let kind = ctrl.style & 0x0F;
                if kind == BS_GROUPBOX {
                    continue;
                } else if kind == BS_AUTOCHECKBOX {
                    draw_win7_checkbox(buf, w, h, r, &ctrl.text, ctrl.checked, ctrl.enabled);
                } else {
                    draw_win7_button(
                        buf,
                        w,
                        h,
                        r,
                        &ctrl.text,
                        ctrl.enabled,
                        kind == BS_DEFPUSHBUTTON,
                    );
                }
            }
            "COMBOBOX" => draw_win7_combobox(buf, w, h, r, &ctrl.text),
            "EDIT" => draw_win7_edit(buf, w, h, r, &ctrl.text),
            "SysTreeView32" | "SysListView32" => {
                draw_win7_list_or_tree(buf, w, h, r, ctrl.class_name == "SysTreeView32");
            }
            "STATIC" => {
                if (ctrl.style & 0x1F) == SS_ICON {
                    // Authentic yellow warning shield triangle icon.
                    fill_vgrad(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 2,
                            y: r.y + 2,
                            w: (r.w - 4).clamp(12, 28),
                            h: (r.h - 4).clamp(12, 28),
                        },
                        [0xFF, 0xDF, 0x4A, 0xFF],
                        [0xE6, 0xA8, 0x10, 0xFF],
                    );
                    draw_rect_1px(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 2,
                            y: r.y + 2,
                            w: (r.w - 4).clamp(12, 28),
                            h: (r.h - 4).clamp(12, 28),
                        },
                        [0x8C, 0x62, 0x08, 0xFF],
                    );
                } else {
                    let clean = ctrl.text.replace('&', "");
                    draw_text_rgba32(
                        buf,
                        w,
                        r.x,
                        r.y + 2,
                        &clean,
                        WIN7_COLOR_WINDOW_TEXT,
                        TextStyle::regular(11.0),
                        (r.x + r.w).min(client_r.x + client_r.w - 4),
                    );
                }
            }
            _ => {}
        }
    }
}

fn draw_win7_groupbox(buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str) {
    if r.w < 10 || r.h < 12 {
        return;
    }
    let box_r = PxRect {
        x: r.x,
        y: r.y + 5,
        w: r.w,
        h: r.h - 5,
    };
    draw_rect_1px(buf, w, h, box_r, WIN7_COLOR_GROUPBOX_BORDER);
    if !text.is_empty() {
        let clean = text.trim().replace('&', "");
        let style = TextStyle::regular(11.0);
        let tw = measure_text_px(&clean, style);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 7,
                y: r.y,
                w: (tw + 6).min((r.w - 14).max(0)),
                h: 12,
            },
            WIN7_COLOR_DIALOG_FACE,
        );
        draw_text_rgba32(
            buf,
            w,
            r.x + 10,
            r.y + 1,
            &clean,
            WIN7_COLOR_GROUPBOX_TEXT,
            style,
            r.x + r.w - 6,
        );
    }
}

fn draw_win7_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    enabled: bool,
    is_default: bool,
) {
    if r.w < 6 || r.h < 6 {
        return;
    }
    let inner = PxRect {
        x: r.x + 1,
        y: r.y + 1,
        w: r.w - 2,
        h: r.h - 2,
    };
    let half = (inner.h / 2).max(1);
    fill_vgrad(
        buf,
        w,
        h,
        PxRect {
            x: inner.x,
            y: inner.y,
            w: inner.w,
            h: half,
        },
        [0xF2, 0xF2, 0xF2, 0xFF],
        [0xEB, 0xEB, 0xEB, 0xFF],
    );
    fill_vgrad(
        buf,
        w,
        h,
        PxRect {
            x: inner.x,
            y: inner.y + half,
            w: inner.w,
            h: inner.h - half,
        },
        [0xDD, 0xDD, 0xDD, 0xFF],
        [0xCF, 0xCF, 0xCF, 0xFF],
    );
    let border = if !enabled {
        [0xAD, 0xB2, 0xB5, 0xFF]
    } else if is_default {
        WIN7_COLOR_BTN_DEF_BORDER
    } else {
        WIN7_COLOR_BTN_BORDER
    };
    draw_rect_1px(buf, w, h, r, border);
    if is_default && enabled && r.w > 6 && r.h > 6 {
        draw_rect_1px(buf, w, h, inner, [0x79, 0xC4, 0xF4, 0xFF]);
    }

    let clean = text.replace('&', "");
    let style = TextStyle::regular(11.0);
    let tw = measure_text_px(&clean, style);
    let tx = r.x + ((r.w - tw) / 2).max(4);
    let ty = r.y + ((r.h - 10) / 2).max(2);
    draw_text_rgba32(
        buf,
        w,
        tx,
        ty,
        &clean,
        if enabled {
            WIN7_COLOR_WINDOW_TEXT
        } else {
            WIN7_COLOR_GRAY_TEXT
        },
        style,
        r.x + r.w - 3,
    );
}

fn draw_win7_checkbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    checked: bool,
    enabled: bool,
) {
    let box_r = PxRect {
        x: r.x,
        y: r.y + ((r.h - 13) / 2).max(0),
        w: 13,
        h: 13,
    };
    fill_vgrad(buf, w, h, box_r, [0xF6, 0xF8, 0xFA, 0xFF], [0xE6, 0xEC, 0xF2, 0xFF]);
    draw_rect_1px(buf, w, h, box_r, WIN7_COLOR_CHECK_BORDER);
    if checked {
        // Crisp Win7 Aero checkmark.
        for i in 0..3 {
            put_px(buf, w, h, box_r.x + 3 + i, box_r.y + 6 + i, WIN7_COLOR_CHECK_MARK);
            put_px(buf, w, h, box_r.x + 3 + i, box_r.y + 7 + i, WIN7_COLOR_CHECK_MARK);
        }
        for i in 0..5 {
            put_px(buf, w, h, box_r.x + 5 + i, box_r.y + 8 - i, WIN7_COLOR_CHECK_MARK);
            put_px(buf, w, h, box_r.x + 5 + i, box_r.y + 9 - i, WIN7_COLOR_CHECK_MARK);
        }
    }
    let clean = text.replace('&', "");
    draw_text_rgba32(
        buf,
        w,
        box_r.x + 18,
        r.y + ((r.h - 10) / 2).max(0),
        &clean,
        if enabled {
            WIN7_COLOR_WINDOW_TEXT
        } else {
            WIN7_COLOR_GRAY_TEXT
        },
        TextStyle::regular(11.0),
        r.x + r.w,
    );
}

fn draw_win7_combobox(buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str) {
    let box_r = PxRect {
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h.min(22).max(16),
    };
    fill_vgrad(buf, w, h, box_r, [0xF4, 0xF4, 0xF4, 0xFF], [0xDC, 0xDC, 0xDC, 0xFF]);
    draw_rect_1px(buf, w, h, box_r, WIN7_COLOR_BTN_BORDER);
    draw_text_rgba32(
        buf,
        w,
        box_r.x + 6,
        box_r.y + (box_r.h - 10) / 2,
        text,
        WIN7_COLOR_WINDOW_TEXT,
        TextStyle::regular(11.0),
        box_r.x + box_r.w - 18,
    );
    // Dropdown arrow chevron on the right.
    let ax = box_r.x + box_r.w - 11;
    let ay = box_r.y + box_r.h / 2 - 1;
    for i in 0..3 {
        hline(buf, w, h, ax + i, ay + i, 5 - i * 2, [0x33, 0x33, 0x33, 0xFF]);
    }
}

fn draw_win7_edit(buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str) {
    fill_rect(buf, w, h, r, WIN7_COLOR_WINDOW_BG);
    draw_rect_1px(buf, w, h, r, [0xAB, 0xAD, 0xB3, 0xFF]);
    hline(buf, w, h, r.x + 1, r.y + r.h - 1, (r.w - 2).max(0), [0xE3, 0xE9, 0xEF, 0xFF]);
    draw_text_rgba32(
        buf,
        w,
        r.x + 5,
        r.y + ((r.h - 10) / 2).max(1),
        text,
        WIN7_COLOR_WINDOW_TEXT,
        TextStyle::regular(11.0),
        r.x + r.w - 4,
    );
}

fn draw_win7_list_or_tree(buf: &mut [u8], w: usize, h: usize, r: PxRect, is_tree: bool) {
    fill_rect(buf, w, h, r, WIN7_COLOR_WINDOW_BG);
    draw_rect_1px(buf, w, h, r, [0x82, 0x87, 0x90, 0xFF]);
    if !is_tree && r.h > 22 {
        let hdr = PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: (r.w - 2).max(0),
            h: 20,
        };
        fill_vgrad(buf, w, h, hdr, [0xFA, 0xFC, 0xFF, 0xFF], [0xE6, 0xEE, 0xF7, 0xFF]);
        hline(buf, w, h, hdr.x, hdr.y + hdr.h - 1, hdr.w, [0xD5, 0xDF, 0xE5, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            hdr.x + 6,
            hdr.y + 5,
            "Item",
            [0x1E, 0x39, 0x5B, 0xFF],
            TextStyle::regular(11.0),
            hdr.x + hdr.w - 4,
        );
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
    fn embedded_rsrc_counts_match_win7_explorer() {
        assert_eq!(ALL_DIALOGS.len(), 6);
        assert_eq!(DLG_TASKBAR_PROPS.controls.len(), 14);
        assert_eq!(DLG_STARTMENU_PROPS.controls.len(), 7);
        assert_eq!(DLG_CUSTOMIZE_STARTMENU.controls.len(), 10);
        assert_eq!(DLG_TOOLBARS_PROPS.controls.len(), 6);
        assert_eq!(DLG_NOTIFY_CUSTOMIZE.controls.len(), 6);
        assert_eq!(DLG_FILE_NAME_WARNING.controls.len(), 5);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 48);

        assert_eq!(ALL_MENUS.len(), 5);
        assert_eq!(count_menu_items(MENU_START_ORB_CONTEXT), 2);
        assert_eq!(count_menu_items(MENU_TASKBAR_CONTEXT), 18);
        assert_eq!(count_menu_items(MENU_POWER_SPLIT), 7);
        assert_eq!(count_menu_items(MENU_TASKBAR_GROUP), 6);
        assert_eq!(count_menu_items(MENU_SHOW_DESKTOP_CONTEXT), 2);

        assert_eq!(ACCEL_MAIN.len(), 16);
        assert_eq!(STRING_TABLE.len(), 12);
        assert_eq!(load_string(509), Some("Windows Explorer"));
        assert_eq!(load_string(578), Some("Start"));
        assert_eq!(load_string(810), Some("Taskbar and Start Menu Properties"));
        assert_eq!(load_string(816), Some("Aero Peek"));
    }

    #[test]
    fn dlgtemplate_hwnd_order_and_segoe_ui_dlu_mapping() {
        let mut exp = Win7ExplorerRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = exp.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.base_units, DialogBaseUnits::SEGOE_UI_9);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
                assert_eq!(hwnd.ex_style, ctrl.ex_style);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::SEGOE_UI_9.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn wm_command_tray_aero_peek_and_restrictions() {
        let mut exp = Win7ExplorerRecomp::default();

        assert!(exp.wm_command(TRAYCMD_START_BUTTON));
        assert!(exp.start_menu_open);
        assert!(exp.start_orb_hwnd.checked);
        assert!(exp.wm_command(TRAYCMD_START_HOTKEY));
        assert!(!exp.start_menu_open);

        assert!(exp.wm_command(TRAYCMD_CASCADE));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::Cascade));
        assert!(exp.wm_command(TRAYCMD_SHOW_STACKED));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::Stacked));
        assert!(exp.wm_command(TRAYCMD_SHOW_SIDE_BY_SIDE));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::SideBySide));
        assert!(exp.wm_command(TRAYCMD_UNDO_ARRANGE));
        assert_eq!(exp.last_undo_action, None);

        assert!(exp.wm_command(TRAYCMD_AERO_PEEK_PREVIEW));
        assert!(exp.aero_peek_active);
        assert!(exp.wm_command(TRAYCMD_SHOW_DESKTOP));
        assert!(exp.desktop_shown);
        assert!(!exp.aero_peek_active);

        assert!(exp.wm_command(TRAYCMD_TOGGLE_AERO_PEEK));
        assert!(!exp.aero_peek_enabled);
        assert!(!exp.wm_command(TRAYCMD_AERO_PEEK_PREVIEW));

        assert!(exp.wm_command(TRAYCMD_LOCK_TASKBAR));
        assert!(!exp.lock_taskbar);
        assert!(exp.wm_command(TRAYCMD_TASKMAN));
        assert!(exp.wm_command(TRAYCMD_OPEN_EXPLORER));
        assert!(exp.wm_command(STARTCMD_SLEEP));
        assert!(exp.wm_command(TRAYCMD_TOOLBAR_DESKTOP));
        assert!(exp.toolbar_desktop);

        assert_eq!(exp.focus_region, TrayFocusRegion::TaskList);
        assert!(exp.wm_command(TRAYCMD_CYCLE_FOCUS));
        assert_eq!(exp.focus_region, TrayFocusRegion::TrayNotify);
        assert!(exp.wm_command(TRAYCMD_CYCLE_FOCUS));
        assert_eq!(exp.focus_region, TrayFocusRegion::ShowDesktopButton);
        assert!(exp.wm_command(TRAYCMD_CYCLE_FOCUS));
        assert_eq!(exp.focus_region, TrayFocusRegion::StartOrb);

        exp.restrictions.no_run = true;
        assert!(!exp.wm_command(TRAYCMD_RUN));
        exp.restrictions.no_set_taskbar = true;
        assert!(!exp.wm_command(TRAYCMD_PROPERTIES));
        exp.restrictions.no_find = true;
        assert!(!exp.wm_command(TRAYCMD_FIND_FILES));
    }

    #[test]
    fn wm_size_and_dialog_notify_and_render_rgba32() {
        let mut exp = Win7ExplorerRecomp::new(1024, 768);
        assert_eq!(exp.tray_hwnd.rect, PxRect { x: 0, y: 728, w: 1024, h: 40 });
        assert_eq!(exp.show_desktop_hwnd.rect, PxRect { x: 1009, y: 728, w: 15, h: 40 });

        // Render live desktop taskbar surface.
        let desktop_rgba = exp.render_rgba32(1024, 768);
        assert_eq!(desktop_rgba.len(), 1024 * 768 * 4);

        // Open Taskbar properties dialog, toggle small icons and edge, apply via WM_NOTIFY PSN_APPLY.
        assert!(exp.wm_command(TRAYCMD_PROPERTIES));
        assert_eq!(exp.active_dialog().unwrap().dialog_res_id, IDD_TASKBAR_PROPS);
        assert!(exp.wm_command(IDC_TRAYOPTSMALLICONS));
        assert!(exp.wm_command(IDC_TASKBAR_LOCATION));
        assert_eq!(exp.edge, TaskbarEdge::Left);
        assert!(exp.wm_notify(IDD_TASKBAR_PROPS, PSN_APPLY));
        assert!(exp.small_icons);
        assert_eq!(exp.tray_hwnd.rect, PxRect { x: 0, y: 0, w: 62, h: 768 });

        // Render active dialog surface.
        let dlg_rgba = exp.render_rgba32(441, 428);
        assert_eq!(dlg_rgba.len(), 441 * 428 * 4);

        // Customize Start Menu defaults + OK.
        assert!(exp.open_dialog(IDD_STARTMENU_PROPS).is_some());
        assert!(exp.wm_command(IDC_POWER_ACTION_COMBO));
        assert_eq!(exp.power_action, StartPowerAction::SwitchUser);
        assert!(exp.wm_command(IDC_STARTMENU_CUSTOMIZE));
        assert_eq!(
            exp.active_dialog().unwrap().dialog_res_id,
            IDD_CUSTOMIZE_STARTMENU
        );
        assert!(exp.wm_notify(IDC_STARTMENU_TREE, TVN_SELCHANGEDW));
        assert!(exp.wm_command(IDC_STARTMENU_DEFAULTS));
        assert!(exp.wm_command(IDOK));
        assert!(exp.active_dialog().is_none());

        // File Name Warning dialog formatting and rename dispatch.
        exp.open_filename_warning(r"C:\Program", r"C:\Program1");
        let text = exp
            .active_dialog()
            .unwrap()
            .get_dlg_item_text(IDC_WARNING_TEXT)
            .unwrap();
        assert!(text.contains(r#""C:\Program""#));
        assert!(text.contains(r#""C:\Program1""#));
        assert!(exp.wm_command(IDC_SKIP_FILENAME_CHECK));
        assert!(exp.skip_filename_check);
        assert!(exp.wm_command(IDC_RENAME));
        assert_eq!(exp.last_dialog_result, Some(IDC_RENAME));
        assert!(exp.active_dialog().is_none());

        // Accelerators.
        assert_eq!(
            exp.translate_accelerator(0x0013, 0x0020),
            Some(TRAYCMD_AERO_PEEK_PREVIEW as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x000F, 0x001B),
            Some(TRAYCMD_TASKMAN as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0013, 0x0044),
            Some(TRAYCMD_SHOW_DESKTOP as u16)
        );
    }

    fn px_at(buf: &[u8], w: usize, x: i32, y: i32) -> [u8; 4] {
        let i = (y as usize * w + x as usize) * 4;
        [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
    }

    #[test]
    fn aero_glass_titlebar_7px_borders_and_connected_caption_cluster() {
        assert_eq!(WIN7_AERO_BORDER_WIDTH, 7);
        assert_eq!(WIN7_AERO_TITLEBAR_HEIGHT, 30);
        assert_eq!(WIN7_AERO_CAPTION_CLUSTER_W, 105);
        assert_eq!(WIN7_AERO_PEEK_SLIVER_W, 15);

        let exp = Win7ExplorerRecomp::new(1024, 768);
        let rgba = exp.render_rgba32(1024, 768);
        let work_r = compute_work_area(&exp, 1024, 768);
        let win_r = compute_default_explorer_window_rect(work_r);

        // Translucent Aero Glass titlebar + 7px left border must show non-flat glass shading.
        let mut title_colors = std::collections::HashSet::new();
        for x in (win_r.x + 36)..(win_r.x + win_r.w - WIN7_AERO_CAPTION_CLUSTER_W - 12) {
            title_colors.insert(px_at(&rgba, 1024, x, win_r.y + 8));
        }
        assert!(
            title_colors.len() >= 4,
            "Aero Glass titlebar should have translucent gradient/streak variation, got {}",
            title_colors.len()
        );

        // 7px left Aero Glass border sits immediately outside client area (which has 1px client border).
        let left_border_px = px_at(&rgba, 1024, win_r.x + 3, win_r.y + 80);
        assert!(
            left_border_px[2] > left_border_px[0],
            "7px Aero Glass left border should be blue-tinted glass: {:?}",
            left_border_px
        );

        // Connected caption cluster at top-right: Min/Max cool glass vs crimson Close button.
        let cluster_x = win_r.x + win_r.w - WIN7_AERO_BORDER_WIDTH - WIN7_AERO_CAPTION_CLUSTER_W;
        let cluster_y = win_r.y + 1;
        let min_px = px_at(&rgba, 1024, cluster_x + 4, cluster_y + 6);
        assert!(
            min_px[2] > min_px[0],
            "Minimize glass button should be cool blue-tinted: {:?}",
            min_px
        );

        let close_x = cluster_x + WIN7_AERO_MIN_BTN_W + WIN7_AERO_MAX_BTN_W;
        let close_bg_px = px_at(&rgba, 1024, close_x + 5, cluster_y + 12);
        assert!(
            close_bg_px[0] > close_bg_px[2] + 60,
            "Connected Close button should be crimson red glass: {:?}",
            close_bg_px
        );

        // Crisp white 'X' glyph inside the crimson Close button.
        let mut white_glyph_hits = 0usize;
        for y in (cluster_y + 4)..(cluster_y + WIN7_AERO_CAPTION_BTN_H - 4) {
            for x in (close_x + 16)..(close_x + WIN7_AERO_CLOSE_BTN_W - 16) {
                let p = px_at(&rgba, 1024, x, y);
                if p[0] >= 245 && p[1] >= 245 && p[2] >= 245 {
                    white_glyph_hits += 1;
                }
            }
        }
        assert!(
            white_glyph_hits >= 16,
            "Close button should contain crisp white X glyph, found {} pixels",
            white_glyph_hits
        );
    }

    #[test]
    fn glowing_start_orb_and_open_menu_halo() {
        let mut exp = Win7ExplorerRecomp::new(1024, 768);
        let closed_rgba = exp.render_rgba32(1024, 768);

        // Verify all 4 iconic Windows flag panes appear inside the circular Start Orb.
        let orb = exp.start_orb_hwnd.rect;
        let (mut has_red, mut has_green, mut has_blue, mut has_yellow) =
            (false, false, false, false);
        for y in orb.y..(orb.y + orb.h) {
            for x in orb.x..(orb.x + orb.w) {
                let p = px_at(&closed_rgba, 1024, x, y);
                if p == [0xF2, 0x50, 0x22, 0xFF] {
                    has_red = true;
                } else if p == [0x7F, 0xBA, 0x00, 0xFF] {
                    has_green = true;
                } else if p == [0x00, 0xA4, 0xEF, 0xFF] {
                    has_blue = true;
                } else if p == [0xFF, 0xB9, 0x00, 0xFF] {
                    has_yellow = true;
                }
            }
        }
        assert!(
            has_red && has_green && has_blue && has_yellow,
            "Start Orb must render all 4 Windows flag panes (r={}, g={}, b={}, y={})",
            has_red,
            has_green,
            has_blue,
            has_yellow
        );

        // Opening Start Menu brightens the Start Orb glow and draws the Aero Start Menu.
        assert!(exp.wm_command(TRAYCMD_START_BUTTON));
        let open_rgba = exp.render_rgba32(1024, 768);
        let orb_lum = |buf: &[u8]| -> u64 {
            let mut sum = 0u64;
            for y in orb.y..(orb.y + orb.h) {
                for x in orb.x..(orb.x + orb.w) {
                    let p = px_at(buf, 1024, x, y);
                    sum += p[0] as u64 + p[1] as u64 + p[2] as u64;
                }
            }
            sum
        };
        assert!(
            orb_lum(&open_rgba) > orb_lum(&closed_rgba),
            "Start Orb should glow brighter when Start Menu is open"
        );

        // Left white programs pane of the Aero Start Menu must be visible above the Start Orb.
        let menu_white_px = px_at(&open_rgba, 1024, 60, 520);
        assert_eq!(menu_white_px, [0xFF, 0xFF, 0xFF, 0xFF]);
    }

    #[test]
    fn aero_peek_sliver_and_window_outline_preview() {
        let mut exp = Win7ExplorerRecomp::new(1024, 768);
        let normal_rgba = exp.render_rgba32(1024, 768);

        assert!(exp.wm_command(TRAYCMD_AERO_PEEK_PREVIEW));
        assert!(exp.aero_peek_active);
        let peek_rgba = exp.render_rgba32(1024, 768);

        // Aero Peek sliver (15px at far right) should brighten when Aero Peek is active.
        let sliver = exp.show_desktop_hwnd.rect;
        let sliver_lum = |buf: &[u8]| -> u64 {
            let mut sum = 0u64;
            for y in sliver.y..(sliver.y + sliver.h) {
                for x in (sliver.x + 2)..(sliver.x + sliver.w) {
                    let p = px_at(buf, 1024, x, y);
                    sum += p[0] as u64 + p[1] as u64 + p[2] as u64;
                }
            }
            sum
        };
        assert!(
            sliver_lum(&peek_rgba) > sliver_lum(&normal_rgba),
            "Aero Peek sliver must glow brighter when Aero Peek preview is active"
        );

        // Under Aero Peek, the Explorer window interior becomes translucent instead of opaque white.
        let work_r = compute_work_area(&exp, 1024, 768);
        let win_r = compute_default_explorer_window_rect(work_r);
        let sample_x = win_r.x + win_r.w - 60;
        let sample_y = win_r.y + win_r.h / 2;
        let normal_interior = px_at(&normal_rgba, 1024, sample_x, sample_y);
        let peek_interior = px_at(&peek_rgba, 1024, sample_x, sample_y);
        assert_eq!(normal_interior, [0xFF, 0xFF, 0xFF, 0xFF]);
        assert!(
            peek_interior[2] > peek_interior[0] + 20,
            "Aero Peek should reveal blue Harmony wallpaper through translucent glass outline: {:?}",
            peek_interior
        );
    }

    #[test]
    fn aero_dialog_chrome_and_all_taskbar_edges_render_cleanly() {
        let mut exp = Win7ExplorerRecomp::new(800, 600);

        // Verify active dialogs render with Aero Glass crimson Close button and #F0F0F0 client face.
        for &res_id in &[
            IDD_TASKBAR_PROPS,
            IDD_CUSTOMIZE_STARTMENU,
            IDD_FILE_NAME_WARNING,
        ] {
            assert!(exp.open_dialog(res_id).is_some());
            let rgba = exp.render_rgba32(640, 480);
            assert_eq!(rgba.len(), 640 * 480 * 4);
            let has_face = rgba
                .chunks_exact(4)
                .any(|p| p == [0xF0, 0xF0, 0xF0, 0xFF]);
            let has_crimson_close = rgba
                .chunks_exact(4)
                .any(|p| p[0] > 180 && p[1] < 90 && p[2] < 80);
            assert!(has_face, "dialog {} must render #F0F0F0 client face", res_id);
            assert!(
                has_crimson_close,
                "dialog {} must render Aero crimson Close button",
                res_id
            );
        }
        exp.close_dialog();

        // Exercise all 4 taskbar edges, small icons, and NeverCombine mode.
        for &edge in &[
            TaskbarEdge::Bottom,
            TaskbarEdge::Top,
            TaskbarEdge::Left,
            TaskbarEdge::Right,
        ] {
            for &small in &[false, true] {
                exp.edge = edge;
                exp.small_icons = small;
                exp.combine_mode = TaskbarCombineMode::NeverCombine;
                exp.wm_size(800, 600);
                let rgba = exp.render_rgba32(800, 600);
                assert_eq!(rgba.len(), 800 * 600 * 4);
                assert!(
                    rgba.chunks_exact(4).all(|p| p[3] == 0xFF),
                    "edge {:?} small={} produced non-opaque output pixel",
                    edge,
                    small
                );
            }
        }
    }

    #[test]
    fn explorer_command_bar_gradient_bevels_and_right_controls() {
        let exp = Win7ExplorerRecomp::new(1024, 768);
        let rgba = exp.render_rgba32(1024, 768);
        let work_r = compute_work_area(&exp, 1024, 768);
        let win_r = compute_default_explorer_window_rect(work_r);
        let client_x = win_r.x + WIN7_AERO_BORDER_WIDTH;
        let client_w = win_r.w - WIN7_AERO_BORDER_WIDTH * 2;
        let nav_h = 34.min(win_r.h - WIN7_AERO_TITLEBAR_HEIGHT - WIN7_AERO_BORDER_WIDTH);
        let cmd_y = win_r.y + WIN7_AERO_TITLEBAR_HEIGHT + nav_h;
        let cmd_h = 28;

        // Top highlight line is pure white, bottom divider is steel blue (#B6C7DC).
        assert_eq!(px_at(&rgba, 1024, client_x + 2, cmd_y), [0xFF, 0xFF, 0xFF, 0xFF]);
        assert_eq!(
            px_at(&rgba, 1024, client_x + 2, cmd_y + cmd_h - 1),
            [0xB6, 0xC7, 0xDC, 0xFF]
        );

        // Right-side circular blue Help '?' badge renders crisp blue and white '?' pixels.
        let help_cx = client_x + client_w - 6 - 9;
        let help_cy = cmd_y + cmd_h / 2;
        let mut blue_badge_px = 0usize;
        let mut white_q_px = 0usize;
        for dy in -7..=7 {
            for dx in -7..=7 {
                let p = px_at(&rgba, 1024, help_cx + dx, help_cy + dy);
                if p == [0xFF, 0xFF, 0xFF, 0xFF] {
                    white_q_px += 1;
                } else if p[2] > p[0].saturating_add(40) {
                    blue_badge_px += 1;
                }
            }
        }
        assert!(blue_badge_px >= 60, "expected blue Help badge, got {blue_badge_px}");
        assert!(white_q_px >= 8, "expected white '?' glyph in Help badge, got {white_q_px}");

        // Active Aero Glass inner 1px white highlight border at row 1 is brighter than row 0 outer rim.
        let outer_top = px_at(&rgba, 1024, win_r.x + 40, win_r.y);
        let inner_top = px_at(&rgba, 1024, win_r.x + 40, win_r.y + 1);
        let lum = |p: [u8; 4]| p[0] as u32 + p[1] as u32 + p[2] as u32;
        assert!(
            lum(inner_top) > lum(outer_top) + 120,
            "inner 1px white highlight border should be noticeably brighter than outer rim: inner={inner_top:?} outer={outer_top:?}"
        );
    }

    #[test]
    fn superbar_aero_dual_border_pinned_tile_glow_and_tray_spacing() {
        let exp = Win7ExplorerRecomp::new(1024, 768);
        assert_eq!(exp.taskbar_thickness(), 40);
        let rgba = exp.render_rgba32(1024, 768);
        let bar_r = effective_taskbar_rect(&exp, 1024, 768);
        assert_eq!(bar_r, PxRect { x: 0, y: 728, w: 1024, h: 40 });

        // Top Aero glass dual-border: 1px dark outer (#000000 ~45% alpha) + 1px light inner (#FFFFFF ~35% alpha).
        assert_eq!(WIN7_COLOR_TASKBAR_OUTER_EDGE, [0x00, 0x00, 0x00, 0x73]);
        assert_eq!(WIN7_COLOR_TASKBAR_INNER_EDGE, [0xFF, 0xFF, 0xFF, 0x59]);
        let lum = |p: [u8; 4]| p[0] as u32 + p[1] as u32 + p[2] as u32;
        let sample_x = 420;
        let outer_px = px_at(&rgba, 1024, sample_x, bar_r.y);
        let inner_px = px_at(&rgba, 1024, sample_x, bar_r.y + 1);
        let body_px = px_at(&rgba, 1024, sample_x, bar_r.y + 4);
        assert!(
            lum(inner_px) > lum(outer_px) + 60,
            "taskbar 1px white inner border must be brighter than 1px dark outer border: inner={inner_px:?} outer={outer_px:?}"
        );
        assert!(
            lum(inner_px) > lum(body_px),
            "taskbar 1px white inner border must stand out above taskbar glass body: inner={inner_px:?} body={body_px:?}"
        );

        // Pinned taskbar tile (Internet Explorer, index 0) should show radial accent glow + glass rim.
        let tile0_x = 58;
        let tile0_top = px_at(&rgba, 1024, tile0_x + 28, bar_r.y + 4);
        let tile0_bot = px_at(&rgba, 1024, tile0_x + 28, bar_r.y + 34);
        assert_ne!(tile0_top, tile0_bot, "pinned tile should have vertical/radial glass shading");

        // Show Desktop peek sliver is 15px wide on far right with crisp leading divider.
        let peek_x = 1024 - WIN7_AERO_PEEK_SLIVER_W;
        let peek_div = px_at(&rgba, 1024, peek_x, bar_r.y + 20);
        let peek_hi = px_at(&rgba, 1024, peek_x + 1, bar_r.y + 20);
        assert!(
            lum(peek_hi) > lum(peek_div) + 40,
            "Show Desktop sliver should have dark outer divider + light inner highlight: div={peek_div:?} hi={peek_hi:?}"
        );
    }
}
