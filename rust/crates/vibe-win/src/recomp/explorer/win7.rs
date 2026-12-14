//! Reassembled Windows 7 Aero Explorer (`explorer.exe`, 6.1.7601.17514, MUI-split `explorer.exe.mui`).
//!
//! Embeds 6 authentic `RT_DIALOG` templates (48 controls total, `Segoe UI` 9pt),
//! 5 `RT_MENU` trees (res IDs 204, 205, 206, 210, 211), the `RT_ACCELERATOR` table
//! (res ID 251, 16 entries), and the core `RT_STRING` table matching Windows 7 SP1
//! Aero `explorer.exe` (`Shell_TrayWnd`, Start Orb, Superbar `MSTaskListWClass`,
//! `TrayNotifyWnd`, `TrayClockWClass`, `TrayShowDesktopButtonWClass`, `DV2ControlHost`,
//! and `CabinetWClass`).

#![forbid(unsafe_code)]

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

    /// Renders either the active Win7 Explorer dialog (Aero `#F0F0F0` face) or the live
    /// Windows 7 Aero taskbar shell surface into an RGBA32 buffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = self.active_dialog.as_ref() {
            return dlg.render_rgba32(width, height, [0xF0, 0xF0, 0xF0, 0xFF]);
        }

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        // Windows 7 Aero desktop backdrop (#1F5C99).
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&[0x1F, 0x5C, 0x99, 0xFF]);
        }

        // Translucent Aero Glass taskbar surface (#1E3852).
        fill_rect_rgba32(&mut buf, w, h, self.tray_hwnd.rect, [0x1E, 0x38, 0x52, 0xFF]);
        // Start Orb highlight (#2C74B3 when closed, #4CA0E0 when open).
        let orb_col = if self.start_menu_open {
            [0x4C, 0xA0, 0xE0, 0xFF]
        } else {
            [0x2C, 0x74, 0xB3, 0xFF]
        };
        fill_rect_rgba32(&mut buf, w, h, self.start_orb_hwnd.rect, orb_col);
        // Taskbar notification area (#183047).
        fill_rect_rgba32(
            &mut buf,
            w,
            h,
            self.tray_notify_hwnd.rect,
            [0x18, 0x30, 0x47, 0xFF],
        );
        // Aero Peek Show desktop glass button (#4F7496).
        let peek_col = if self.aero_peek_active {
            [0x80, 0xB8, 0xE8, 0xFF]
        } else {
            [0x4F, 0x74, 0x96, 0xFF]
        };
        fill_rect_rgba32(&mut buf, w, h, self.show_desktop_hwnd.rect, peek_col);
        buf
    }
}

fn fill_rect_rgba32(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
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
}
