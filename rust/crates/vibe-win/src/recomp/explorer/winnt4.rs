//! Reassembled Windows NT 4.0 Explorer (`explorer.exe`).
//!
//! All 4 `RT_DIALOG` templates (34 controls), 6 `RT_MENU` trees, 3 `RT_ACCELERATOR`
//! tables (34 entries), and 83 `RT_STRING` entries are embedded verbatim from the
//! authentic Windows NT 4.0 x86 `explorer.exe` `.rsrc` section (`234,256` bytes,
//! entry RVA `0x7E4C`, imagebase `0x01580000`).
//!
//! Window and dialog procedures (`WinMain` at `0x1587EF9`, `CabinetWndProc` at
//! `0x1592E6A`, `Cabinet_OnCreate` at `0x158ABA0`, `Cabinet_OnCommand` at `0x159DA75`,
//! `TrayWndProc` at `0x1581A4E`, `Tray_OnCommand` at `0x1596A45`, `DesktopWndProc` at
//! `0x158188B`, `TaskbarOptionsDlgProc` at `0x1594745` + `Apply` at `0x15943F9`,
//! `FolderOptionsDlgProc` at `0x159C980`, `ViewOptionsDlgProc` at `0x159CD68`, and
//! `StartMenuProgramsDlgProc` at `0x159F473`) are reassembled directly from the IDA Pro
//! decompilation and drive `crate::recomp::RecompDialogTree` in exact `DLGTEMPLATE`
//! HWND creation order.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 resource/message/command identifiers
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "explorer.exe";
pub const PE_BYTES: usize = 234_256;
pub const PE_ENTRY_RVA: u32 = 0x7E4C;
pub const PE_IMAGE_BASE: u32 = 0x0158_0000;

// Authentic Explorer window class names registered via RegisterClassW / RegisterClassExW
pub const SHELL_TRAY_CLASS_NAME: &str = "Shell_TrayWnd";
pub const TRAY_NOTIFY_CLASS_NAME: &str = "TrayNotifyWnd";
pub const TRAY_CLOCK_CLASS_NAME: &str = "TrayClockWClass";
pub const TASK_SW_CLASS_NAME: &str = "MSTaskSwWClass";
pub const PROGMAN_CLASS_NAME: &str = "Progman";
pub const CABINET_CLASS_NAME: &str = "CabinetWClass";
pub const EXPLORE_CLASS_NAME: &str = "ExploreWClass";

// Win32 window and dialog messages handled in CabinetWndProc / TrayWndProc / DlgProcs
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_ENDSESSION: u32 = 0x0016;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_HOTKEY: u32 = 0x0312;

// Property sheet notification code (PSN_APPLY = -202i32 as u32)
pub const PSN_APPLY: u32 = 0xFFFF_FF36;

// RT_DIALOG resource IDs (all 4 dialogs)
pub const IDD_TASKBAR_OPTIONS: u32 = 6;
pub const IDD_FOLDER_OPTIONS: u32 = 7;
pub const IDD_VIEW_OPTIONS: u32 = 8;
pub const IDD_STARTMENU_PROGRAMS: u32 = 9;

// RT_MENU resource IDs (all 6 menus)
pub const IDM_EXPLORE: u32 = 201;
pub const IDM_CABINET: u32 = 202;
pub const IDM_STARTMENU: u32 = 204;
pub const IDM_TRAY_CONTEXT: u32 = 205;
pub const IDM_CLOSE_CONTEXT: u32 = 206;
pub const IDM_PRINTER_CONTEXT: u32 = 207;

// RT_ACCELERATOR resource IDs (all 3 tables)
pub const IDA_CABINET: u32 = 250;
pub const IDA_TRAY: u32 = 251;
pub const IDA_DESKTOP: u32 = 252;

// Cabinet_OnCreate (0x158ABA0) child HWND control IDs
pub const IDC_CABINET_TOOLBAR: u32 = 40960;
pub const IDC_CABINET_STATUSBAR: u32 = 40961;
pub const IDC_CABINET_DRIVECOMBO: u32 = 40962;
pub const IDC_CABINET_TREEVIEW: u32 = 40963;
pub const IDC_CABINET_SHELLVIEW: u32 = 40964;

// Shell_TrayWnd child HWND control IDs
pub const IDC_TRAY_START_BUTTON: u32 = 304;
pub const IDC_TRAY_TASKSW: u32 = 305;
pub const IDC_TRAY_NOTIFY: u32 = 306;
pub const IDC_TRAY_CLOCK: u32 = 307;

// Dialog control IDs (exact PE DLGITEMTEMPLATE IDs)
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Dialog 6 (Taskbar Options)
pub const IDC_TASKBAR_ALWAYSONTOP: u32 = 1101;
pub const IDC_TASKBAR_AUTOHIDE: u32 = 1102;
pub const IDC_TASKBAR_SHOWCLOCK: u32 = 1103;
pub const IDC_TASKBAR_SMALLICONS: u32 = 1130;

// Dialog 7 (Folder)
pub const IDC_FOLDER_SEPARATE_WINDOW: u32 = 700;
pub const IDC_FOLDER_SINGLE_WINDOW: u32 = 701;

// Dialog 8 (View)
pub const IDC_VIEW_SHOW_ALL_FILES: u32 = 750;
pub const IDC_VIEW_HIDE_FILES: u32 = 751;
pub const IDC_VIEW_HIDDEN_LIST: u32 = 752;
pub const IDC_VIEW_FULL_PATH_TITLE: u32 = 753;
pub const IDC_VIEW_HIDE_EXTENSIONS: u32 = 754;
pub const IDC_VIEW_DESC_BAR: u32 = 755;
pub const IDC_VIEW_COMPRESSED_COLOR: u32 = 756;

// Dialog 9 (Start Menu Programs)
pub const IDC_STARTMENU_CLEAR: u32 = 1125;
pub const IDC_STARTMENU_ADD: u32 = 1126;
pub const IDC_STARTMENU_REMOVE: u32 = 1127;
pub const IDC_STARTMENU_ADVANCED: u32 = 1128;

// Authentic Cabinet_OnCommand (0x159DA75) WM_COMMAND IDs
pub const FCIDM_DRIVECOMBO: u16 = 40962;
pub const FCIDM_CLOSE: u16 = 40993;
pub const FCIDM_PREVIOUSFOLDER: u16 = 40994;
pub const FCIDM_DELETE: u16 = 40995;
pub const FCIDM_RENAME: u16 = 40996;
pub const FCIDM_PROPERTIES: u16 = 40997;
pub const FCIDM_NEXTCTL: u16 = 41008;
pub const FCIDM_DROPDRIVELIST: u16 = 41009;
pub const FCIDM_MOVE: u16 = 41025;
pub const FCIDM_COPY: u16 = 41026;
pub const FCIDM_LINK: u16 = 41027;
pub const FCIDM_PASTE: u16 = 41028;
pub const FCIDM_TOOLBAR: u16 = 41058;
pub const FCIDM_STATUSBAR: u16 = 41059;
pub const FCIDM_OPTIONS: u16 = 41060;
pub const FCIDM_REFRESH: u16 = 41061;
pub const FCIDM_CONNECT: u16 = 41089;
pub const FCIDM_DISCONNECT: u16 = 41090;
pub const FCIDM_GOTO: u16 = 41092;
pub const FCIDM_FINDFILES: u16 = 41093;
pub const FCIDM_FINDCOMPUTER: u16 = 41094;
pub const FCIDM_ABOUT: u16 = 41218;

// Authentic Tray_OnCommand (0x1596A45) WM_COMMAND IDs
pub const TRAYCMD_START_CLICK: u16 = 304;
pub const TRAYCMD_START_HOTKEY: u16 = 305;
pub const TRAYCMD_START_OPEN: u16 = 306;
pub const TRAYCMD_RUN: u16 = 401;
pub const TRAYCMD_CASCADE: u16 = 403;
pub const TRAYCMD_TILE_HORZ: u16 = 404;
pub const TRAYCMD_TILE_VERT: u16 = 405;
pub const TRAYCMD_DATETIME: u16 = 408;
pub const TRAYCMD_SUSPEND: u16 = 409;
pub const TRAYCMD_EJECT_PC: u16 = 410;
pub const TRAYCMD_PROPERTIES: u16 = 413;
pub const TRAYCMD_MINIMIZE_ALL: u16 = 415;
pub const TRAYCMD_UNDO_MINIMIZE_ALL: u16 = 416;
pub const TRAYCMD_ACTIVATE_FOCUSED: u16 = 417;
pub const TRAYCMD_OPEN_ACTIVE_PRINTERS: u16 = 418;
pub const TRAYCMD_MINIMIZE_ALL_HOTKEY: u16 = 419;
pub const TRAYCMD_TASKMGR: u16 = 420;
pub const TRAYCMD_HELP: u16 = 503;
pub const TRAYCMD_CONTROLS: u16 = 505;
pub const TRAYCMD_SHUTDOWN: u16 = 506;
pub const TRAYCMD_PRINTERS: u16 = 510;

// Key RT_STRING resource IDs
pub const IDS_EXPLORING: u32 = 500;
pub const IDS_WINDOWS_EXPLORER: u32 = 509;
pub const IDS_WINDOWS_NT: u32 = 513;
pub const IDS_TASKBAR: u32 = 518;
pub const IDS_ALL_FOLDERS: u32 = 522;
pub const IDS_DESKTOP: u32 = 524;
pub const IDS_CASCADE: u32 = 535;
pub const IDS_TILE: u32 = 536;
pub const IDS_MINIMIZE_ALL: u32 = 537;
pub const IDS_START: u32 = 578;
pub const IDS_GOTO_FOLDER: u32 = 599;
pub const IDS_OPTIONS: u32 = 601;

/// Extracted PE `RT_MENU` descriptor with its resource ID and root item slice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompMenuSpec {
    pub res_id: u32,
    pub items: &'static [RecompMenuItem],
}

/// Extracted PE `RT_ACCELERATOR` table descriptor with its resource ID and entry slice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompAccelTableSpec {
    pub res_id: u32,
    pub entries: &'static [RecompAccel],
}

// ---------------------------------------------------------------------------
// Synthetic main Explorer and Taskbar frame specs matching OnCreate HWND order
// ---------------------------------------------------------------------------

const MAIN_EXPLORER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CABINET_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "Desktop",
        style: 0x5400_0100,
        ex_style: 0,
        x: 0,
        y: 226,
        cx: 360,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CABINET_TREEVIEW,
        class_name: "SysTreeView32",
        text: " All Folders",
        style: 0x5020_0027,
        ex_style: 0x0000_0200,
        x: 0,
        y: 18,
        cx: 120,
        cy: 208,
    },
    RecompControlSpec {
        id: IDC_CABINET_DRIVECOMBO,
        class_name: "COMBOBOX",
        text: "Desktop",
        style: 0x5021_0003,
        ex_style: 0,
        x: 2,
        y: 2,
        cx: 116,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CABINET_TOOLBAR,
        class_name: "ToolbarWindow32",
        text: "",
        style: 0x5600_084C,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 360,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_CABINET_SHELLVIEW,
        class_name: "SysListView32",
        text: " Contents of 'Desktop'",
        style: 0x5000_0001,
        ex_style: 0x0000_0200,
        x: 122,
        y: 18,
        cx: 238,
        cy: 208,
    },
];

pub const MAIN_EXPLORER_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: 0,
    title: "Exploring - Desktop",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x10CF_0000,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 360,
    cy: 240,
    controls: MAIN_EXPLORER_CONTROLS,
};

const TRAY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TRAY_START_BUTTON,
        class_name: "BUTTON",
        text: "Start",
        style: 0x5400_0000,
        ex_style: 0,
        x: 2,
        y: 2,
        cx: 38,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TRAY_TASKSW,
        class_name: "MSTaskSwWClass",
        text: "",
        style: 0x5600_0000,
        ex_style: 0,
        x: 42,
        y: 2,
        cx: 260,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TRAY_NOTIFY,
        class_name: "TrayNotifyWnd",
        text: "",
        style: 0x5600_0000,
        ex_style: 0x0002_0000,
        x: 304,
        y: 2,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TRAY_CLOCK,
        class_name: "TrayClockWClass",
        text: "12:00 PM",
        style: 0x5000_0000,
        ex_style: 0,
        x: 320,
        y: 3,
        cx: 36,
        cy: 12,
    },
];

pub const TRAY_WINDOW_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: 1,
    title: "Taskbar",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x9600_0000,
    ex_style: 0x0000_0088,
    x: 0,
    y: 0,
    cx: 360,
    cy: 18,
    controls: TRAY_CONTROLS,
};

// ---------------------------------------------------------------------------
// All 4 authentic RT_DIALOG templates (34 controls total)
// ---------------------------------------------------------------------------

pub const DIALOG_TASKBAR_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1111, class_name: "STATIC", text: "", style: 0x5400100E, ex_style: 0x00000000, x: 14, y: 14, cx: 183, cy: 82 },
    RecompControlSpec { id: 1112, class_name: "STATIC", text: "", style: 0x5400000E, ex_style: 0x00000000, x: 16, y: 15, cx: 50, cy: 60 },
    RecompControlSpec { id: 1113, class_name: "STATIC", text: "", style: 0x5400000E, ex_style: 0x00000000, x: 16, y: 76, cx: 183, cy: 20 },
    RecompControlSpec { id: 1115, class_name: "STATIC", text: "", style: 0x5400000E, ex_style: 0x00000000, x: 16, y: 76, cx: 183, cy: 20 },
    RecompControlSpec { id: 1114, class_name: "STATIC", text: "", style: 0x5400000E, ex_style: 0x00000000, x: 156, y: 76, cx: 41, cy: 3 },
    RecompControlSpec { id: 1101, class_name: "BUTTON", text: "Always on &top", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 107, cx: 122, cy: 10 },
    RecompControlSpec { id: 1102, class_name: "BUTTON", text: "A&uto hide", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 126, cx: 122, cy: 10 },
    RecompControlSpec { id: 1130, class_name: "BUTTON", text: "Show &small icons in Start menu", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 145, cx: 122, cy: 10 },
    RecompControlSpec { id: 1103, class_name: "BUTTON", text: "Show &Clock", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 164, cx: 122, cy: 10 },
];

pub const DIALOG_FOLDER_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 300, class_name: "BUTTON", text: "Browsing options", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 212, cy: 184 },
    RecompControlSpec { id: 700, class_name: "BUTTON", text: "Browse folders using a &separate window for each folder.", style: 0x50002409, ex_style: 0x00000000, x: 14, y: 24, cx: 189, cy: 24 },
    RecompControlSpec { id: 701, class_name: "BUTTON", text: "Browse folders by using a si&ngle window that changes as you open each folder.", style: 0x50002409, ex_style: 0x00000000, x: 14, y: 93, cx: 190, cy: 24 },
    RecompControlSpec { id: 650, class_name: "STATIC", text: "Example:", style: 0x50020000, ex_style: 0x00000000, x: 26, y: 55, cx: 32, cy: 9 },
    RecompControlSpec { id: 651, class_name: "STATIC", text: "#144", style: 0x5000000E, ex_style: 0x00000000, x: 68, y: 52, cx: 22, cy: 22 },
    RecompControlSpec { id: 652, class_name: "STATIC", text: "Example:", style: 0x50020000, ex_style: 0x00000000, x: 26, y: 124, cx: 32, cy: 9 },
    RecompControlSpec { id: 653, class_name: "STATIC", text: "#145", style: 0x5000000E, ex_style: 0x00000000, x: 68, y: 121, cx: 22, cy: 22 },
];

pub const DIALOG_VIEW_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 300, class_name: "BUTTON", text: "Hidden files:", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 212, cy: 97 },
    RecompControlSpec { id: 750, class_name: "BUTTON", text: "&Show all files", style: 0x50000009, ex_style: 0x00000000, x: 13, y: 21, cx: 118, cy: 10 },
    RecompControlSpec { id: 751, class_name: "BUTTON", text: "Hide files of these &types:", style: 0x50000009, ex_style: 0x00000000, x: 13, y: 34, cx: 151, cy: 10 },
    RecompControlSpec { id: 752, class_name: "LISTBOX", text: "", style: 0x50B10181, ex_style: 0x00000000, x: 25, y: 48, cx: 185, cy: 48 },
    RecompControlSpec { id: 753, class_name: "BUTTON", text: "Display the full &path in the title bar", style: 0x50012403, ex_style: 0x00000000, x: 7, y: 113, cx: 154, cy: 10 },
    RecompControlSpec { id: 754, class_name: "BUTTON", text: "Hide file &extensions for known file types", style: 0x50012403, ex_style: 0x00000000, x: 7, y: 129, cx: 212, cy: 10 },
    RecompControlSpec { id: 756, class_name: "BUTTON", text: "Display &compressed files and folders with alternate color", style: 0x50012403, ex_style: 0x00000000, x: 7, y: 145, cx: 212, cy: 10 },
    RecompControlSpec { id: 755, class_name: "BUTTON", text: "Include &description bar for right and left panes", style: 0x50012403, ex_style: 0x00000000, x: 7, y: 161, cx: 170, cy: 10 },
];

pub const DIALOG_STARTMENU_PROGRAMS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 300, class_name: "BUTTON", text: "Customize Start Menu", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 197, cy: 87 },
    RecompControlSpec { id: 301, class_name: "BUTTON", text: "Documents Menu", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 97, cx: 197, cy: 66 },
    RecompControlSpec { id: 650, class_name: "STATIC", text: "#107", style: 0x50000003, ex_style: 0x00000000, x: 20, y: 25, cx: 18, cy: 20 },
    RecompControlSpec { id: 651, class_name: "STATIC", text: "You may customize your Start Menu by adding or removing items from it.", style: 0x50020000, ex_style: 0x00000000, x: 52, y: 25, cx: 131, cy: 20 },
    RecompControlSpec { id: 1126, class_name: "BUTTON", text: "&Add...", style: 0x50010000, ex_style: 0x00000000, x: 23, y: 71, cx: 52, cy: 14 },
    RecompControlSpec { id: 1127, class_name: "BUTTON", text: "&Remove...", style: 0x50010000, ex_style: 0x00000000, x: 79, y: 71, cx: 53, cy: 14 },
    RecompControlSpec { id: 1128, class_name: "BUTTON", text: "A&dvanced...", style: 0x50010000, ex_style: 0x00000000, x: 136, y: 71, cx: 52, cy: 14 },
    RecompControlSpec { id: 652, class_name: "STATIC", text: "#108", style: 0x50000003, ex_style: 0x00000000, x: 20, y: 115, cx: 18, cy: 20 },
    RecompControlSpec { id: 653, class_name: "STATIC", text: "Click the Clear button to remove the contents of the Documents Menu.", style: 0x50020000, ex_style: 0x00000000, x: 52, y: 115, cx: 131, cy: 20 },
    RecompControlSpec { id: 1125, class_name: "BUTTON", text: "&Clear", style: 0x50010000, ex_style: 0x00000000, x: 136, y: 141, cx: 52, cy: 14 },
];

pub const DIALOGS: &[RecompDialogSpec] = &[
    RecompDialogSpec {
        res_id: IDD_TASKBAR_OPTIONS,
        title: "Taskbar Options",
        font_name: "MS Shell Dlg",
        font_size: 8,
        style: 0x90C800C4,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 212,
        cy: 188,
        controls: DIALOG_TASKBAR_OPTIONS_CONTROLS,
    },
    RecompDialogSpec {
        res_id: IDD_FOLDER_OPTIONS,
        title: "Folder",
        font_name: "MS Shell Dlg",
        font_size: 8,
        style: 0x90C800C4,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 227,
        cy: 200,
        controls: DIALOG_FOLDER_OPTIONS_CONTROLS,
    },
    RecompDialogSpec {
        res_id: IDD_VIEW_OPTIONS,
        title: "View",
        font_name: "MS Shell Dlg",
        font_size: 8,
        style: 0x90C800C4,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 227,
        cy: 200,
        controls: DIALOG_VIEW_OPTIONS_CONTROLS,
    },
    RecompDialogSpec {
        res_id: IDD_STARTMENU_PROGRAMS,
        title: "Start Menu Programs",
        font_name: "MS Shell Dlg",
        font_size: 8,
        style: 0x90C800C4,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 212,
        cy: 188,
        controls: DIALOG_STARTMENU_PROGRAMS_CONTROLS,
    },
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    DIALOGS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// All 6 authentic RT_MENU trees
// ---------------------------------------------------------------------------

pub const MENU_EXPLORE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 32768,
        flags: 0x0000,
        text: "&File",
        children: &[
            RecompMenuItem { id: 41027, flags: 0x0003, text: "Create &Shortcut", children: &[] },
            RecompMenuItem { id: 40995, flags: 0x0000, text: "&Delete", children: &[] },
            RecompMenuItem { id: 40996, flags: 0x0000, text: "Rena&me", children: &[] },
            RecompMenuItem { id: 40997, flags: 0x0000, text: "P&roperties", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 40993, flags: 0x0000, text: "&Close", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 32832,
        flags: 0x0000,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 41025, flags: 0x0000, text: "Cu&t\tCtrl+X", children: &[] },
            RecompMenuItem { id: 41026, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 32896,
        flags: 0x0000,
        text: "&View",
        children: &[
            RecompMenuItem { id: 41058, flags: 0x0000, text: "&Toolbar", children: &[] },
            RecompMenuItem { id: 41059, flags: 0x0000, text: "Status &Bar", children: &[] },
            RecompMenuItem { id: 32897, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 41061, flags: 0x0000, text: "&Refresh", children: &[] },
            RecompMenuItem { id: 41060, flags: 0x0000, text: "&Options...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 32960,
        flags: 0x0000,
        text: "&Tools",
        children: &[
            RecompMenuItem {
                id: 33088,
                flags: 0x0000,
                text: "&Find",
                children: &[
                    RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
                ],
            },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 41089, flags: 0x0000, text: "&Map Network Drive...", children: &[] },
            RecompMenuItem { id: 41090, flags: 0x0000, text: "&Disconnect Network Drive...", children: &[] },
            RecompMenuItem { id: 32961, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 41092, flags: 0x0000, text: "&Go to...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 33024,
        flags: 0x0000,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 41218, flags: 0x0000, text: "&About Windows NT", children: &[] },
        ],
    },
];

pub const MENU_CABINET_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 32768,
        flags: 0x0000,
        text: "&File",
        children: &[
            RecompMenuItem { id: 40993, flags: 0x0000, text: "&Close", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 32832,
        flags: 0x0000,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 32896,
        flags: 0x0000,
        text: "&View",
        children: &[
            RecompMenuItem { id: 41058, flags: 0x0000, text: "&Toolbar", children: &[] },
            RecompMenuItem { id: 41059, flags: 0x0000, text: "Status &Bar", children: &[] },
            RecompMenuItem { id: 32897, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 41061, flags: 0x0000, text: "&Refresh", children: &[] },
            RecompMenuItem { id: 41060, flags: 0x0000, text: "&Options...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 32960,
        flags: 0x0000,
        text: "&Tools",
        children: &[
            RecompMenuItem {
                id: 33088,
                flags: 0x0000,
                text: "&Find",
                children: &[
                    RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
                ],
            },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 41089, flags: 0x0000, text: "&Map Network Drive...", children: &[] },
            RecompMenuItem { id: 41090, flags: 0x0000, text: "&Disconnect Network Drive...", children: &[] },
            RecompMenuItem { id: 32961, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 41092, flags: 0x0000, text: "&Go to...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 33024,
        flags: 0x0000,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 41218, flags: 0x0000, text: "&About Windows NT", children: &[] },
        ],
    },
];

pub const MENU_STARTMENU_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "&Programs",
                children: &[
                    RecompMenuItem { id: 513, flags: 0x0003, text: "(Empty)    ", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "&Documents",
                children: &[
                    RecompMenuItem { id: 514, flags: 0x0003, text: "(Empty)    ", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "&Settings",
                children: &[
                    RecompMenuItem { id: 505, flags: 0x0000, text: "&Control Panel", children: &[] },
                    RecompMenuItem { id: 510, flags: 0x0000, text: "&Printers", children: &[] },
                    RecompMenuItem { id: 413, flags: 0x0000, text: "&Taskbar...", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 520,
                flags: 0x0000,
                text: "&Find",
                children: &[
                    RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
                ],
            },
            RecompMenuItem { id: 503, flags: 0x0000, text: "&Help", children: &[] },
            RecompMenuItem { id: 401, flags: 0x0000, text: "&Run...", children: &[] },
            RecompMenuItem { id: 450, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 409, flags: 0x0000, text: "Suspe&nd", children: &[] },
            RecompMenuItem { id: 410, flags: 0x0000, text: "&Eject PC", children: &[] },
            RecompMenuItem { id: 506, flags: 0x0000, text: "Sh&ut Down...", children: &[] },
        ],
    },
];

pub const MENU_TRAY_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "",
        children: &[
            RecompMenuItem { id: 408, flags: 0x0000, text: "&Adjust Date/Time", children: &[] },
            RecompMenuItem { id: 403, flags: 0x0000, text: "&Cascade Windows", children: &[] },
            RecompMenuItem { id: 404, flags: 0x0000, text: "Tile Windows &Horizontally", children: &[] },
            RecompMenuItem { id: 405, flags: 0x0000, text: "Tile Windows &Vertically", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 415, flags: 0x0000, text: "&Minimize All Windows", children: &[] },
            RecompMenuItem { id: 416, flags: 0x0000, text: "&Undo", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 420, flags: 0x0000, text: "&Task Manager...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 413, flags: 0x0080, text: "P&roperties", children: &[] },
        ],
    },
];

pub const MENU_CLOSE_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem { id: 1, flags: 0x1000, text: "&Close", children: &[] },
        ],
    },
];

pub const MENU_PRINTER_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "",
        children: &[
            RecompMenuItem { id: 418, flags: 0x0080, text: "Open Active &Printers", children: &[] },
        ],
    },
];

pub const MENUS: &[RecompMenuSpec] = &[
    RecompMenuSpec { res_id: IDM_EXPLORE, items: MENU_EXPLORE_ITEMS },
    RecompMenuSpec { res_id: IDM_CABINET, items: MENU_CABINET_ITEMS },
    RecompMenuSpec { res_id: IDM_STARTMENU, items: MENU_STARTMENU_ITEMS },
    RecompMenuSpec { res_id: IDM_TRAY_CONTEXT, items: MENU_TRAY_CONTEXT_ITEMS },
    RecompMenuSpec { res_id: IDM_CLOSE_CONTEXT, items: MENU_CLOSE_CONTEXT_ITEMS },
    RecompMenuSpec { res_id: IDM_PRINTER_CONTEXT, items: MENU_PRINTER_CONTEXT_ITEMS },
];

pub fn menu_by_id(res_id: u32) -> Option<&'static RecompMenuSpec> {
    MENUS.iter().find(|m| m.res_id == res_id)
}

// ---------------------------------------------------------------------------
// All 3 authentic RT_ACCELERATOR tables (34 entries total)
// ---------------------------------------------------------------------------

pub const ACCEL_CABINET: &[RecompAccel] = &[
    RecompAccel { virt: 0x0003, key: 0x0073, cmd: 41009 },
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: 41061 },
    RecompAccel { virt: 0x0003, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0007, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 41008 },
    RecompAccel { virt: 0x0003, key: 0x0008, cmd: 40994 },
    RecompAccel { virt: 0x000B, key: 0x0058, cmd: 41025 },
    RecompAccel { virt: 0x000B, key: 0x0043, cmd: 41026 },
    RecompAccel { virt: 0x000B, key: 0x0056, cmd: 41028 },
    RecompAccel { virt: 0x000B, key: 0x0047, cmd: 41092 },
    RecompAccel { virt: 0x000B, key: 0x0046, cmd: 41093 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 41093 },
    RecompAccel { virt: 0x0003, key: 0x0071, cmd: 40996 },
    RecompAccel { virt: 0x000B, key: 0x002D, cmd: 41026 },
    RecompAccel { virt: 0x0007, key: 0x002D, cmd: 41028 },
    RecompAccel { virt: 0x0003, key: 0x002E, cmd: 40995 },
    RecompAccel { virt: 0x0007, key: 0x002E, cmd: 40995 },
    RecompAccel { virt: 0x0093, key: 0x000D, cmd: 40997 },
];

pub const ACCEL_TRAY: &[RecompAccel] = &[
    RecompAccel { virt: 0x0010, key: 0x0073, cmd: 305 },
    RecompAccel { virt: 0x0003, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0007, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 41008 },
    RecompAccel { virt: 0x0013, key: 0x000D, cmd: 413 },
    RecompAccel { virt: 0x000B, key: 0x005A, cmd: 416 },
    RecompAccel { virt: 0x0003, key: 0x000D, cmd: 417 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 41093 },
    RecompAccel { virt: 0x0093, key: 0x004D, cmd: 419 },
];

pub const ACCEL_DESKTOP: &[RecompAccel] = &[
    RecompAccel { virt: 0x0010, key: 0x0073, cmd: 305 },
    RecompAccel { virt: 0x0003, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0007, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: 41061 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 41008 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 41093 },
    RecompAccel { virt: 0x0093, key: 0x0073, cmd: 48913 },
];

pub const ACCELERATORS: &[RecompAccelTableSpec] = &[
    RecompAccelTableSpec { res_id: IDA_CABINET, entries: ACCEL_CABINET },
    RecompAccelTableSpec { res_id: IDA_TRAY, entries: ACCEL_TRAY },
    RecompAccelTableSpec { res_id: IDA_DESKTOP, entries: ACCEL_DESKTOP },
];

pub fn accel_table_by_id(res_id: u32) -> Option<&'static RecompAccelTableSpec> {
    ACCELERATORS.iter().find(|a| a.res_id == res_id)
}

// ---------------------------------------------------------------------------
// All 83 authentic RT_STRING entries
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (500, "Exploring"),
    (504, "File menu"),
    (505, "Edit menu"),
    (506, "View menu"),
    (507, "Tools menu"),
    (508, "Help menu"),
    (509, "Windows Explorer"),
    (510, "Can't find the specified folder (%1).\n\n%2\n\nClick OK to browse the network."),
    (511, "The server does not exist, or not available at this moment."),
    (512, "The folder '%1' does not exist."),
    (513, "Windows NT (R)"),
    (515, "Could not load or run '%1' specified in the registry. Make sure the file exists on your computer or remove the reference to it in the registry."),
    (516, "%1!ld! document(s) pending for %2"),
    (517, "%s (error)"),
    (518, "Taskbar"),
    (520, "Problem with Shortcut"),
    (521, "The file '%1' that shortcut '%2' refers to cannot be found."),
    (522, " All Folders"),
    (523, " Contents of '%s'"),
    (524, "Desktop"),
    (528, "You are at the top level and cannot go up another level.\nTo see the desktop, minimize any open windows."),
    (529, "There is not enough memory to complete this operation."),
    (530, "Unable to run command.\nThe folder '%1' has been removed."),
    (531, "My Computer or Windows Explorer has not been properly initialized yet. Try again later."),
    (532, "The path '%1' does not exist or is not a directory."),
    (533, "Click here to begin"),
    (534, "&Undo %s"),
    (535, "Cascade"),
    (536, "Tile"),
    (537, "Minimize All"),
    (538, "Windows is running in safe mode.\n\nThis special diagnostic mode of Windows enables you to fix the problem that is keeping you from starting Windows normally."),
    (539, " The problem could be caused by your network or hardware settings. Make sure these settings are correct in Control Panel, and then try starting Windows again."),
    (540, " For more information, see the Troubleshooting section in Help. While in safe mode, some of your devices may not be available."),
    (544, "Click here to begin."),
    (576, "Disconnect Net Drive"),
    (577, "The network provider %2 reported the following error: %3(%1)."),
    (578, "Start"),
    (579, "There was an internal error and one of the windows you were using has been closed. It is recommended that you save your work and close all programs, and then restart your computer."),
    (580, "Restrictions"),
    (581, "This operation has been cancelled due to restrictions in effect on this computer. Please contact your system administrator."),
    (598, "Open With"),
    (599, "Go To Folder"),
    (600, "Type the name and path of the folder you want to open."),
    (601, "Options"),
    (602, "Go to a different folder"),
    (603, "The application is either too busy or unable to respond to your request to close."),
    (604, "Forcing it to close may cause that application to lose data.  Do you wish to force it to close?"),
    (701, "Windows was unable to change the display settings for the new configuration.  Return the computer to the previous state, shut down Windows, and restart the computer in the desired configuration."),
    (702, "There may be a problem with your display settings if you continue. To safely change to a new configuration, you should shut down Windows and restart the computer in the desired configuration. Do you wish to continue anyway?"),
    (705, "A toolbar is already hidden on this side of your screen.\nYou can have only one auto-hide toolbar per side."),
    (710, "Cannot find '%1'. Make sure the path and filename are correct."),
    (711, "You cannot drag an item onto a button on the Taskbar.\n\nHowever, if you do this without releasing the mouse button, the window will open and you can then drag the item into the window."),
    (712, "Critical information about the desktop could not be retrieved from the registry. You registry may be corrupted."),
    (713, "Hidden Files"),
    (716, " (Common)"),
    (717, "Run"),
    (718, "O&pen All Users"),
    (719, "E&xplore All Users"),
    (800, "Contains commands for working with the selected items."),
    (864, "Contains commands for selecting and transferring items."),
    (928, "Contains commands for customizing this window."),
    (992, "Contains extra commands for files and folders."),
    (1056, "Contains commands for displaying Help."),
    (1120, "Lists commands for finding items."),
    (8994, "Folder List"),
    (9025, "Closes the window."),
    (9026, "Goes to the folder one level up."),
    (9027, "Deletes the selected items."),
    (9028, "Renames the selected item."),
    (9029, "Displays the properties of the selected items."),
    (9057, "Removes the selected items and copies them to the Clipboard."),
    (9058, "Copies the selected items to the Clipboard. Use Paste to put them in the new location."),
    (9059, "Creates a shortcut to the selected item."),
    (9089, "View Menu"),
    (9090, "Shows or hides the toolbar."),
    (9091, "Shows or hides the status bar."),
    (9092, "Changes the display options for this window."),
    (9093, "Refresh item information."),
    (9121, "Assigns a drive letter to a network drive."),
    (9122, "Disconnects a network drive."),
    (9124, "Opens a different folder."),
    (9250, "Displays program information, version number, and copyright."),
    (58434, "Up One Level"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS
        .binary_search_by_key(&id, |&(k, _)| k)
        .ok()
        .map(|idx| STRINGS[idx].1)
}

// ---------------------------------------------------------------------------
// Reassembled Windows NT 4.0 Explorer runtime (Cabinet + Tray + 4 DlgProcs)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExplorerFocusPane {
    ShellView,
    TreeView,
    DriveCombo,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayFocusTarget {
    StartButton,
    TaskSwitcher,
    Desktop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowArrangement {
    Normal,
    Cascaded,
    TiledHorizontal,
    TiledVertical,
    MinimizedAll,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExplorerEvent {
    CloseRequested,
    NavigatedUp(String),
    ClipboardVerb(&'static str),
    RenameRequested,
    PropertiesRequested,
    Refreshed(String),
    MapNetworkDriveRequested,
    DisconnectNetworkDriveRequested,
    GoToFolderRequested,
    FindFilesRequested(String),
    FindComputerRequested,
    AboutWindowsNtRequested,
    StartMenuToggled(bool),
    RunDialogRequested,
    WindowsArranged(WindowArrangement),
    UndoArrangement(WindowArrangement),
    DateTimeCplRequested,
    TaskManagerRequested,
    WindowsHelpRequested,
    ControlPanelRequested,
    PrintersFolderRequested,
    ShutDownRequested,
    SuspendRequested,
    EjectPcRequested,
    ActivePrintersRequested,
    RecentDocsCleared,
    StartMenuAddShortcutRequested,
    StartMenuRemoveShortcutRequested,
    StartMenuAdvancedExploreRequested,
    TaskbarOptionsApplied,
    FolderOptionsApplied,
    ViewOptionsApplied,
}

/// Authentic `dword_15A4168` / `dword_15A4210` taskbar option flags from `TaskbarOptionsDlgProc` (`0x1594745`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TaskbarOptionsState {
    pub always_on_top: bool,
    pub auto_hide: bool,
    pub small_start_icons: bool,
    pub show_clock: bool,
}

impl Default for TaskbarOptionsState {
    fn default() -> Self {
        Self {
            always_on_top: true,
            auto_hide: false,
            small_start_icons: false,
            show_clock: true,
        }
    }
}

/// Authentic `pcs` (`0x15A4000`) and `SHELLSTATE` folder/view flags from `FolderOptionsDlgProc`
/// (`0x159C980`) and `ViewOptionsDlgProc` (`0x159CD68`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FolderViewState {
    pub separate_window_mode: bool,
    pub show_all_files: bool,
    pub full_path_in_title: bool,
    pub hide_known_extensions: bool,
    pub show_description_bar: bool,
    pub compressed_alt_color: bool,
    pub toolbar_visible: bool,
    pub status_bar_visible: bool,
}

impl Default for FolderViewState {
    fn default() -> Self {
        Self {
            separate_window_mode: false,
            show_all_files: false,
            full_path_in_title: false,
            hide_known_extensions: true,
            show_description_bar: true,
            compressed_alt_color: false,
            toolbar_visible: true,
            status_bar_visible: true,
        }
    }
}

/// Live reassembled Windows NT 4.0 `explorer.exe` shell and cabinet instance.
#[derive(Clone, Debug)]
pub struct WinNt4ExplorerRecomp {
    pub main_window: RecompDialogTree,
    pub tray_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub taskbar_options: TaskbarOptionsState,
    pub folder_view: FolderViewState,
    pub explorer_focus: ExplorerFocusPane,
    pub tray_focus: TrayFocusTarget,
    pub current_folder: String,
    pub folder_stack: Vec<String>,
    pub start_menu_open: bool,
    pub arrangement: WindowArrangement,
    pub previous_arrangement: Option<WindowArrangement>,
    pub undo_label_id: Option<u32>,
    pub recent_docs_count: usize,
    pub refresh_count: u32,
    pub clipboard_verb: Option<&'static str>,
    pub dialog_dirty: bool,
    pub closed: bool,
    pub events: Vec<ExplorerEvent>,
}

impl Default for WinNt4ExplorerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinNt4ExplorerRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0001_0000;
    pub const TRAY_BASE_HWND: u32 = 0x0002_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0003_0000;

    /// Initializes the NT 4.0 Explorer shell (`WinMain` `0x1587EF9`, `Cabinet_OnCreate` `0x158ABA0`).
    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &MAIN_EXPLORER_SPEC,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let tray_window = RecompDialogTree::from_spec(
            &TRAY_WINDOW_SPEC,
            Self::TRAY_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        Self {
            main_window,
            tray_window,
            active_dialog: None,
            taskbar_options: TaskbarOptionsState::default(),
            folder_view: FolderViewState::default(),
            explorer_focus: ExplorerFocusPane::ShellView,
            tray_focus: TrayFocusTarget::StartButton,
            current_folder: "C:\\WINNT\\System32".to_string(),
            folder_stack: vec![
                "Desktop".to_string(),
                "My Computer".to_string(),
                "C:\\".to_string(),
                "C:\\WINNT".to_string(),
                "C:\\WINNT\\System32".to_string(),
            ],
            start_menu_open: false,
            arrangement: WindowArrangement::Normal,
            previous_arrangement: None,
            undo_label_id: None,
            recent_docs_count: 3,
            refresh_count: 0,
            clipboard_verb: None,
            dialog_dirty: false,
            closed: false,
            events: Vec::new(),
        }
    }

    /// Instantiates any of the 4 authentic PE dialogs (`6`, `7`, `8`, `9`) in exact
    /// `DLGTEMPLATE` HWND order and executes its `WM_INITDIALOG` handler.
    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = dialog_by_id(res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        self.dialog_dirty = false;

        match res_id {
            IDD_TASKBAR_OPTIONS => {
                // TaskbarOptionsDlgProc (0x1594745) WM_INITDIALOG
                set_checked(&mut tree, IDC_TASKBAR_ALWAYSONTOP, self.taskbar_options.always_on_top);
                set_checked(&mut tree, IDC_TASKBAR_AUTOHIDE, self.taskbar_options.auto_hide);
                set_checked(&mut tree, IDC_TASKBAR_SMALLICONS, self.taskbar_options.small_start_icons);
                set_checked(&mut tree, IDC_TASKBAR_SHOWCLOCK, self.taskbar_options.show_clock);
            }
            IDD_FOLDER_OPTIONS => {
                // FolderOptionsDlgProc (0x159C980) WM_INITDIALOG
                set_checked(
                    &mut tree,
                    IDC_FOLDER_SEPARATE_WINDOW,
                    self.folder_view.separate_window_mode,
                );
                set_checked(
                    &mut tree,
                    IDC_FOLDER_SINGLE_WINDOW,
                    !self.folder_view.separate_window_mode,
                );
            }
            IDD_VIEW_OPTIONS => {
                // ViewOptionsDlgProc (0x159CD68) WM_INITDIALOG
                set_checked(&mut tree, IDC_VIEW_SHOW_ALL_FILES, self.folder_view.show_all_files);
                set_checked(&mut tree, IDC_VIEW_HIDE_FILES, !self.folder_view.show_all_files);
                set_checked(
                    &mut tree,
                    IDC_VIEW_FULL_PATH_TITLE,
                    self.folder_view.full_path_in_title,
                );
                set_checked(
                    &mut tree,
                    IDC_VIEW_HIDE_EXTENSIONS,
                    self.folder_view.hide_known_extensions,
                );
                set_checked(&mut tree, IDC_VIEW_DESC_BAR, self.folder_view.show_description_bar);
                set_checked(
                    &mut tree,
                    IDC_VIEW_COMPRESSED_COLOR,
                    self.folder_view.compressed_alt_color,
                );
            }
            IDD_STARTMENU_PROGRAMS => {
                // StartMenuProgramsDlgProc (0x159F473) WM_INITDIALOG -> sub_159F3AE
                set_enabled(&mut tree, IDC_STARTMENU_CLEAR, self.recent_docs_count > 0);
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        true
    }

    /// Reassembled `CabinetWndProc` (`0x1592E6A`).
    pub fn dispatch_cabinet_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_SIZE => {
                let w = (lparam & 0xFFFF) as i32;
                let h = ((lparam >> 16) & 0xFFFF) as i32;
                self.resize_cabinet(w.max(160), h.max(120));
                true
            }
            WM_COMMAND => self.cabinet_command((wparam & 0xFFFF) as u16),
            WM_CLOSE | WM_DESTROY => {
                self.closed = true;
                self.events.push(ExplorerEvent::CloseRequested);
                true
            }
            WM_ACTIVATE | WM_SETFOCUS => true,
            _ => false,
        }
    }

    /// Reassembled `Cabinet_OnCommand` (`0x159DA75`).
    pub fn cabinet_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            FCIDM_CLOSE => {
                self.closed = true;
                self.events.push(ExplorerEvent::CloseRequested);
                true
            }
            FCIDM_DRIVECOMBO => {
                self.explorer_focus = ExplorerFocusPane::DriveCombo;
                true
            }
            FCIDM_PREVIOUSFOLDER => {
                if self.folder_stack.len() > 1 {
                    self.folder_stack.pop();
                    if let Some(parent) = self.folder_stack.last().cloned() {
                        self.current_folder = parent.clone();
                        self.update_cabinet_bars();
                        self.events.push(ExplorerEvent::NavigatedUp(parent));
                    }
                }
                true
            }
            FCIDM_DELETE => {
                self.clipboard_verb = Some("delete");
                self.events.push(ExplorerEvent::ClipboardVerb("delete"));
                true
            }
            FCIDM_RENAME => {
                self.events.push(ExplorerEvent::RenameRequested);
                true
            }
            FCIDM_PROPERTIES => {
                self.clipboard_verb = Some("properties");
                self.events.push(ExplorerEvent::PropertiesRequested);
                true
            }
            FCIDM_NEXTCTL => {
                // sub_15918D0: cycle focus ShellView -> TreeView -> DriveCombo -> ShellView
                self.explorer_focus = match self.explorer_focus {
                    ExplorerFocusPane::ShellView => ExplorerFocusPane::TreeView,
                    ExplorerFocusPane::TreeView => ExplorerFocusPane::DriveCombo,
                    ExplorerFocusPane::DriveCombo => ExplorerFocusPane::ShellView,
                };
                true
            }
            FCIDM_DROPDRIVELIST => {
                self.explorer_focus = ExplorerFocusPane::DriveCombo;
                true
            }
            FCIDM_MOVE => {
                self.clipboard_verb = Some("cut");
                self.events.push(ExplorerEvent::ClipboardVerb("cut"));
                true
            }
            FCIDM_COPY => {
                self.clipboard_verb = Some("copy");
                self.events.push(ExplorerEvent::ClipboardVerb("copy"));
                true
            }
            FCIDM_LINK => {
                self.clipboard_verb = Some("link");
                self.events.push(ExplorerEvent::ClipboardVerb("link"));
                true
            }
            FCIDM_PASTE => {
                self.clipboard_verb = Some("paste");
                self.events.push(ExplorerEvent::ClipboardVerb("paste"));
                true
            }
            FCIDM_TOOLBAR => {
                self.folder_view.toolbar_visible = !self.folder_view.toolbar_visible;
                set_visible(
                    &mut self.main_window,
                    IDC_CABINET_TOOLBAR,
                    self.folder_view.toolbar_visible,
                );
                set_visible(
                    &mut self.main_window,
                    IDC_CABINET_DRIVECOMBO,
                    self.folder_view.toolbar_visible,
                );
                true
            }
            FCIDM_STATUSBAR => {
                self.folder_view.status_bar_visible = !self.folder_view.status_bar_visible;
                set_visible(
                    &mut self.main_window,
                    IDC_CABINET_STATUSBAR,
                    self.folder_view.status_bar_visible,
                );
                true
            }
            FCIDM_OPTIONS => {
                // sub_159D18C: opens Folder/View Options property sheet (Dialogs 7 & 8)
                self.open_dialog(IDD_VIEW_OPTIONS)
            }
            FCIDM_REFRESH => {
                self.refresh_count += 1;
                self.update_cabinet_bars();
                self.events
                    .push(ExplorerEvent::Refreshed(self.current_folder.clone()));
                true
            }
            FCIDM_CONNECT => {
                self.events.push(ExplorerEvent::MapNetworkDriveRequested);
                true
            }
            FCIDM_DISCONNECT => {
                self.events
                    .push(ExplorerEvent::DisconnectNetworkDriveRequested);
                true
            }
            FCIDM_GOTO => {
                self.events.push(ExplorerEvent::GoToFolderRequested);
                true
            }
            FCIDM_FINDFILES => {
                self.events
                    .push(ExplorerEvent::FindFilesRequested(self.current_folder.clone()));
                true
            }
            FCIDM_ABOUT => {
                self.events.push(ExplorerEvent::AboutWindowsNtRequested);
                true
            }
            _ => false,
        }
    }

    /// Reassembled `TrayWndProc` (`0x1581A4E`).
    pub fn dispatch_tray_message(&mut self, msg: u32, wparam: u32, _lparam: u32) -> bool {
        match msg {
            WM_COMMAND => self.tray_command((wparam & 0xFFFF) as u16),
            WM_HOTKEY => self.tray_command(TRAYCMD_START_HOTKEY),
            WM_ENDSESSION => {
                self.closed = true;
                true
            }
            _ => false,
        }
    }

    /// Reassembled `Tray_OnCommand` (`0x1596A45`).
    pub fn tray_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            TRAYCMD_START_CLICK | TRAYCMD_START_HOTKEY | TRAYCMD_START_OPEN => {
                self.start_menu_open = !self.start_menu_open;
                self.tray_focus = TrayFocusTarget::StartButton;
                self.events
                    .push(ExplorerEvent::StartMenuToggled(self.start_menu_open));
                true
            }
            TRAYCMD_RUN => {
                self.start_menu_open = false;
                self.events.push(ExplorerEvent::RunDialogRequested);
                true
            }
            TRAYCMD_CASCADE => {
                self.apply_arrangement(WindowArrangement::Cascaded, IDS_CASCADE);
                true
            }
            TRAYCMD_TILE_HORZ => {
                self.apply_arrangement(WindowArrangement::TiledHorizontal, IDS_TILE);
                true
            }
            TRAYCMD_TILE_VERT => {
                self.apply_arrangement(WindowArrangement::TiledVertical, IDS_TILE);
                true
            }
            TRAYCMD_DATETIME => {
                self.events.push(ExplorerEvent::DateTimeCplRequested);
                true
            }
            TRAYCMD_SUSPEND => {
                self.events.push(ExplorerEvent::SuspendRequested);
                true
            }
            TRAYCMD_EJECT_PC => {
                self.events.push(ExplorerEvent::EjectPcRequested);
                true
            }
            TRAYCMD_PROPERTIES => {
                // sub_1595C49 -> sub_15948A3: Taskbar Properties sheet (Dialogs 6 & 9)
                self.start_menu_open = false;
                self.open_dialog(IDD_TASKBAR_OPTIONS)
            }
            TRAYCMD_MINIMIZE_ALL | TRAYCMD_MINIMIZE_ALL_HOTKEY => {
                self.apply_arrangement(WindowArrangement::MinimizedAll, IDS_MINIMIZE_ALL);
                true
            }
            TRAYCMD_UNDO_MINIMIZE_ALL => {
                if let Some(prev) = self.previous_arrangement.take() {
                    self.arrangement = prev;
                    self.undo_label_id = None;
                    self.events.push(ExplorerEvent::UndoArrangement(prev));
                }
                true
            }
            TRAYCMD_ACTIVATE_FOCUSED => {
                if self.tray_focus == TrayFocusTarget::StartButton {
                    return self.tray_command(TRAYCMD_START_HOTKEY);
                }
                true
            }
            TRAYCMD_OPEN_ACTIVE_PRINTERS => {
                self.events.push(ExplorerEvent::ActivePrintersRequested);
                true
            }
            TRAYCMD_TASKMGR => {
                self.events.push(ExplorerEvent::TaskManagerRequested);
                true
            }
            TRAYCMD_HELP => {
                self.start_menu_open = false;
                self.events.push(ExplorerEvent::WindowsHelpRequested);
                true
            }
            TRAYCMD_CONTROLS => {
                self.start_menu_open = false;
                self.events.push(ExplorerEvent::ControlPanelRequested);
                true
            }
            TRAYCMD_SHUTDOWN => {
                self.start_menu_open = false;
                self.events.push(ExplorerEvent::ShutDownRequested);
                true
            }
            TRAYCMD_PRINTERS => {
                self.start_menu_open = false;
                self.events.push(ExplorerEvent::PrintersFolderRequested);
                true
            }
            FCIDM_NEXTCTL => {
                // Tray_OnCommand 41008: StartButton -> TaskSwitcher -> Desktop -> StartButton
                self.tray_focus = match self.tray_focus {
                    TrayFocusTarget::StartButton => TrayFocusTarget::TaskSwitcher,
                    TrayFocusTarget::TaskSwitcher => TrayFocusTarget::Desktop,
                    TrayFocusTarget::Desktop => TrayFocusTarget::StartButton,
                };
                true
            }
            FCIDM_REFRESH => {
                self.refresh_count += 1;
                self.events
                    .push(ExplorerEvent::Refreshed("Desktop".to_string()));
                true
            }
            FCIDM_FINDFILES => {
                self.events
                    .push(ExplorerEvent::FindFilesRequested("Desktop".to_string()));
                true
            }
            FCIDM_FINDCOMPUTER => {
                self.events.push(ExplorerEvent::FindComputerRequested);
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_COMMAND` to whichever of the 4 authentic PE dialogs is currently open.
    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match res_id {
            IDD_TASKBAR_OPTIONS => {
                // TaskbarOptionsDlgProc (0x1594745) WM_COMMAND
                match control_id {
                    IDC_TASKBAR_ALWAYSONTOP
                    | IDC_TASKBAR_AUTOHIDE
                    | IDC_TASKBAR_SMALLICONS
                    | IDC_TASKBAR_SHOWCLOCK => {
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            toggle_checked(dlg, control_id);
                        }
                        self.dialog_dirty = true;
                        true
                    }
                    IDOK => {
                        self.dialog_apply();
                        self.active_dialog = None;
                        true
                    }
                    IDCANCEL => {
                        self.active_dialog = None;
                        true
                    }
                    _ => false,
                }
            }
            IDD_FOLDER_OPTIONS => {
                // FolderOptionsDlgProc (0x159C980) WM_COMMAND
                match control_id {
                    IDC_FOLDER_SEPARATE_WINDOW | IDC_FOLDER_SINGLE_WINDOW => {
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            set_checked(
                                dlg,
                                IDC_FOLDER_SEPARATE_WINDOW,
                                control_id == IDC_FOLDER_SEPARATE_WINDOW,
                            );
                            set_checked(
                                dlg,
                                IDC_FOLDER_SINGLE_WINDOW,
                                control_id == IDC_FOLDER_SINGLE_WINDOW,
                            );
                        }
                        self.dialog_dirty = true;
                        true
                    }
                    IDOK => {
                        self.dialog_apply();
                        self.active_dialog = None;
                        true
                    }
                    IDCANCEL => {
                        self.active_dialog = None;
                        true
                    }
                    _ => false,
                }
            }
            IDD_VIEW_OPTIONS => {
                // ViewOptionsDlgProc (0x159CD68) WM_COMMAND
                match control_id {
                    IDC_VIEW_SHOW_ALL_FILES | IDC_VIEW_HIDE_FILES => {
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            set_checked(
                                dlg,
                                IDC_VIEW_SHOW_ALL_FILES,
                                control_id == IDC_VIEW_SHOW_ALL_FILES,
                            );
                            set_checked(
                                dlg,
                                IDC_VIEW_HIDE_FILES,
                                control_id == IDC_VIEW_HIDE_FILES,
                            );
                        }
                        self.dialog_dirty = true;
                        true
                    }
                    IDC_VIEW_FULL_PATH_TITLE
                    | IDC_VIEW_HIDE_EXTENSIONS
                    | IDC_VIEW_DESC_BAR
                    | IDC_VIEW_COMPRESSED_COLOR => {
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            toggle_checked(dlg, control_id);
                        }
                        self.dialog_dirty = true;
                        true
                    }
                    IDOK => {
                        self.dialog_apply();
                        self.active_dialog = None;
                        true
                    }
                    IDCANCEL => {
                        self.active_dialog = None;
                        true
                    }
                    _ => false,
                }
            }
            IDD_STARTMENU_PROGRAMS => {
                // StartMenuProgramsDlgProc (0x159F473) WM_COMMAND
                match control_id {
                    IDC_STARTMENU_CLEAR => {
                        self.recent_docs_count = 0;
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            set_enabled(dlg, IDC_STARTMENU_CLEAR, false);
                        }
                        self.events.push(ExplorerEvent::RecentDocsCleared);
                        true
                    }
                    IDC_STARTMENU_ADD => {
                        self.events
                            .push(ExplorerEvent::StartMenuAddShortcutRequested);
                        true
                    }
                    IDC_STARTMENU_REMOVE => {
                        self.events
                            .push(ExplorerEvent::StartMenuRemoveShortcutRequested);
                        true
                    }
                    IDC_STARTMENU_ADVANCED => {
                        self.events
                            .push(ExplorerEvent::StartMenuAdvancedExploreRequested);
                        true
                    }
                    IDOK | IDCANCEL => {
                        self.active_dialog = None;
                        true
                    }
                    _ => false,
                }
            }
            _ => false,
        }
    }

    /// Reassembled `WM_NOTIFY` / `PSN_APPLY (-202)` across the 3 property sheet option pages.
    pub fn dialog_apply(&mut self) -> bool {
        let Some(dlg) = self.active_dialog.as_ref() else {
            return false;
        };
        match dlg.dialog_res_id {
            IDD_TASKBAR_OPTIONS => {
                // sub_15943F9
                self.taskbar_options.always_on_top = is_checked(dlg, IDC_TASKBAR_ALWAYSONTOP);
                self.taskbar_options.auto_hide = is_checked(dlg, IDC_TASKBAR_AUTOHIDE);
                self.taskbar_options.small_start_icons = is_checked(dlg, IDC_TASKBAR_SMALLICONS);
                self.taskbar_options.show_clock = is_checked(dlg, IDC_TASKBAR_SHOWCLOCK);
                set_visible(
                    &mut self.tray_window,
                    IDC_TRAY_CLOCK,
                    self.taskbar_options.show_clock,
                );
                self.dialog_dirty = false;
                self.events.push(ExplorerEvent::TaskbarOptionsApplied);
                true
            }
            IDD_FOLDER_OPTIONS => {
                // sub_159C980 PSN_APPLY
                self.folder_view.separate_window_mode =
                    !is_checked(dlg, IDC_FOLDER_SINGLE_WINDOW);
                self.dialog_dirty = false;
                self.events.push(ExplorerEvent::FolderOptionsApplied);
                true
            }
            IDD_VIEW_OPTIONS => {
                // sub_159CD68 PSN_APPLY
                self.folder_view.show_all_files = is_checked(dlg, IDC_VIEW_SHOW_ALL_FILES);
                self.folder_view.full_path_in_title = is_checked(dlg, IDC_VIEW_FULL_PATH_TITLE);
                self.folder_view.hide_known_extensions = is_checked(dlg, IDC_VIEW_HIDE_EXTENSIONS);
                self.folder_view.show_description_bar = is_checked(dlg, IDC_VIEW_DESC_BAR);
                self.folder_view.compressed_alt_color = is_checked(dlg, IDC_VIEW_COMPRESSED_COLOR);
                self.update_cabinet_bars();
                self.dialog_dirty = false;
                self.events.push(ExplorerEvent::ViewOptionsApplied);
                true
            }
            _ => false,
        }
    }

    /// Translates an accelerator against `IDA_CABINET` (250) and dispatches `Cabinet_OnCommand`.
    pub fn translate_cabinet_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_CABINET
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)?;
        self.cabinet_command(entry.cmd);
        Some(entry.cmd)
    }

    /// Translates an accelerator against `IDA_TRAY` (251) and dispatches `Tray_OnCommand`.
    pub fn translate_tray_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_TRAY
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)?;
        self.tray_command(entry.cmd);
        Some(entry.cmd)
    }

    /// Translates an accelerator against `IDA_DESKTOP` (252) and dispatches `Tray_OnCommand`.
    pub fn translate_desktop_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_DESKTOP
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)?;
        self.tray_command(entry.cmd);
        Some(entry.cmd)
    }

    fn apply_arrangement(&mut self, next: WindowArrangement, undo_str_id: u32) {
        self.previous_arrangement = Some(self.arrangement);
        self.arrangement = next;
        self.undo_label_id = Some(undo_str_id);
        self.events.push(ExplorerEvent::WindowsArranged(next));
    }

    fn resize_cabinet(&mut self, width: i32, height: i32) {
        self.main_window.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        let tb_h = if self.folder_view.toolbar_visible { 26 } else { 0 };
        let sb_h = if self.folder_view.status_bar_visible { 20 } else { 0 };
        let body_h = (height - tb_h - sb_h).max(20);
        let tree_w = (width / 3).clamp(100, 260);
        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_CABINET_TOOLBAR => {
                    c.rect = PxRect { x: 0, y: 0, w: width, h: tb_h };
                }
                IDC_CABINET_DRIVECOMBO => {
                    c.rect = PxRect { x: 4, y: 3, w: (tree_w - 8).max(80), h: 20 };
                }
                IDC_CABINET_TREEVIEW => {
                    c.rect = PxRect { x: 0, y: tb_h, w: tree_w, h: body_h };
                }
                IDC_CABINET_SHELLVIEW => {
                    c.rect = PxRect {
                        x: tree_w + 3,
                        y: tb_h,
                        w: (width - tree_w - 3).max(40),
                        h: body_h,
                    };
                }
                IDC_CABINET_STATUSBAR => {
                    c.rect = PxRect {
                        x: 0,
                        y: height - sb_h,
                        w: width,
                        h: sb_h,
                    };
                }
                _ => {}
            }
        }
    }

    fn update_cabinet_bars(&mut self) {
        let label = if self.folder_view.full_path_in_title {
            self.current_folder.clone()
        } else {
            self.current_folder
                .rsplit('\\')
                .find(|s| !s.is_empty())
                .unwrap_or(&self.current_folder)
                .to_string()
        };
        self.main_window.title = format!("Exploring - {label}");
        self.main_window
            .set_dlg_item_text(IDC_CABINET_STATUSBAR, label.clone());
        self.main_window
            .set_dlg_item_text(IDC_CABINET_DRIVECOMBO, label);
    }

    /// Renders either the active modal PE dialog or the main Explorer cabinet window.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = [0xC0, 0xC0, 0xC0, 0xFF];
        if let Some(dlg) = &self.active_dialog {
            dlg.render_rgba32(width, height, bg)
        } else {
            self.main_window.render_rgba32(width, height, bg)
        }
    }
}

fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

fn toggle_checked(tree: &mut RecompDialogTree, control_id: u32) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = !c.checked;
    }
}

fn is_checked(tree: &RecompDialogTree, control_id: u32) -> bool {
    tree.children
        .iter()
        .find(|c| c.control_id == control_id)
        .is_some_and(|c| c.checked)
}

fn set_enabled(tree: &mut RecompDialogTree, control_id: u32, enabled: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.enabled = enabled;
    }
}

fn set_visible(tree: &mut RecompDialogTree, control_id: u32, visible: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.visible = visible;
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
    fn extracted_pe_resource_counts_and_strings() {
        assert_eq!(DIALOGS.len(), 4);
        let total_controls: usize = DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 34);

        assert_eq!(MENUS.len(), 6);
        for id in [
            IDM_EXPLORE,
            IDM_CABINET,
            IDM_STARTMENU,
            IDM_TRAY_CONTEXT,
            IDM_CLOSE_CONTEXT,
            IDM_PRINTER_CONTEXT,
        ] {
            let m = menu_by_id(id).expect("missing menu");
            assert!(count_menu_items(m.items) > 0, "menu {id} empty");
        }

        assert_eq!(ACCELERATORS.len(), 3);
        assert_eq!(ACCEL_CABINET.len(), 18);
        assert_eq!(ACCEL_TRAY.len(), 9);
        assert_eq!(ACCEL_DESKTOP.len(), 7);
        let total_accels: usize = ACCELERATORS.iter().map(|a| a.entries.len()).sum();
        assert_eq!(total_accels, 34);

        assert_eq!(STRINGS.len(), 83);
        assert_eq!(load_string(IDS_EXPLORING), Some("Exploring"));
        assert_eq!(load_string(IDS_WINDOWS_EXPLORER), Some("Windows Explorer"));
        assert_eq!(load_string(IDS_WINDOWS_NT), Some("Windows NT (R)"));
        assert_eq!(load_string(IDS_TASKBAR), Some("Taskbar"));
        assert_eq!(load_string(IDS_START), Some("Start"));
        assert_eq!(load_string(IDS_OPTIONS), Some("Options"));
    }

    #[test]
    fn exact_hwnd_creation_order_for_all_dialogs_and_frames() {
        let mut app = WinNt4ExplorerRecomp::new();

        // Cabinet_OnCreate child HWND order
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            main_ids,
            vec![
                IDC_CABINET_STATUSBAR,
                IDC_CABINET_TREEVIEW,
                IDC_CABINET_DRIVECOMBO,
                IDC_CABINET_TOOLBAR,
                IDC_CABINET_SHELLVIEW,
            ]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, WinNt4ExplorerRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        // Shell_TrayWnd child HWND order
        let tray_ids: Vec<u32> = app
            .tray_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            tray_ids,
            vec![
                IDC_TRAY_START_BUTTON,
                IDC_TRAY_TASKSW,
                IDC_TRAY_NOTIFY,
                IDC_TRAY_CLOCK,
            ]
        );
        for (i, child) in app.tray_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, WinNt4ExplorerRecomp::TRAY_BASE_HWND + 1 + i as u32);
        }

        // Dialog 6 (Taskbar Options): 9 controls in exact PE DLGTEMPLATE order
        assert!(app.open_dialog(IDD_TASKBAR_OPTIONS));
        let dlg = app.active_dialog.as_ref().expect("taskbar options dialog");
        assert_eq!(dlg.dialog_res_id, IDD_TASKBAR_OPTIONS);
        let ids: Vec<u32> = dlg.children.iter().map(|c| c.control_id).collect();
        assert_eq!(ids, vec![1111, 1112, 1113, 1115, 1114, 1101, 1102, 1130, 1103]);
        for (i, child) in dlg.children.iter().enumerate() {
            assert_eq!(child.hwnd, WinNt4ExplorerRecomp::DIALOG_BASE_HWND + 1 + i as u32);
        }

        // Dialog 7 (Folder): 7 controls in exact PE DLGTEMPLATE order
        assert!(app.open_dialog(IDD_FOLDER_OPTIONS));
        let dlg = app.active_dialog.as_ref().expect("folder dialog");
        let ids: Vec<u32> = dlg.children.iter().map(|c| c.control_id).collect();
        assert_eq!(ids, vec![300, 700, 701, 650, 651, 652, 653]);

        // Dialog 8 (View): 8 controls in exact PE DLGTEMPLATE order
        assert!(app.open_dialog(IDD_VIEW_OPTIONS));
        let dlg = app.active_dialog.as_ref().expect("view dialog");
        let ids: Vec<u32> = dlg.children.iter().map(|c| c.control_id).collect();
        assert_eq!(ids, vec![300, 750, 751, 752, 753, 754, 756, 755]);

        // Dialog 9 (Start Menu Programs): 10 controls in exact PE DLGTEMPLATE order
        assert!(app.open_dialog(IDD_STARTMENU_PROGRAMS));
        let dlg = app.active_dialog.as_ref().expect("start menu programs dialog");
        let ids: Vec<u32> = dlg.children.iter().map(|c| c.control_id).collect();
        assert_eq!(ids, vec![300, 301, 650, 651, 1126, 1127, 1128, 652, 653, 1125]);
    }

    #[test]
    fn live_cabinet_wm_command_and_accelerators() {
        let mut app = WinNt4ExplorerRecomp::new();

        // WM_SIZE lays out Toolbar, TreeView, ShellView, StatusBar
        let lparam = (480u32 << 16) | 640u32;
        assert!(app.dispatch_cabinet_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 640);
        assert_eq!(app.main_window.client_size.h, 480);

        // Toggle Toolbar (FCIDM_TOOLBAR = 41058) and Status Bar (FCIDM_STATUSBAR = 41059)
        assert!(app.folder_view.toolbar_visible);
        assert!(app.cabinet_command(FCIDM_TOOLBAR));
        assert!(!app.folder_view.toolbar_visible);
        assert!(app.cabinet_command(FCIDM_TOOLBAR));
        assert!(app.folder_view.toolbar_visible);

        assert!(app.folder_view.status_bar_visible);
        assert!(app.cabinet_command(FCIDM_STATUSBAR));
        assert!(!app.folder_view.status_bar_visible);

        // Focus cycling (FCIDM_NEXTCTL = 41008)
        assert_eq!(app.explorer_focus, ExplorerFocusPane::ShellView);
        assert!(app.cabinet_command(FCIDM_NEXTCTL));
        assert_eq!(app.explorer_focus, ExplorerFocusPane::TreeView);
        assert!(app.cabinet_command(FCIDM_NEXTCTL));
        assert_eq!(app.explorer_focus, ExplorerFocusPane::DriveCombo);
        assert!(app.cabinet_command(FCIDM_NEXTCTL));
        assert_eq!(app.explorer_focus, ExplorerFocusPane::ShellView);

        // Navigate up one level (FCIDM_PREVIOUSFOLDER = 40994)
        assert!(app.cabinet_command(FCIDM_PREVIOUSFOLDER));
        assert_eq!(app.current_folder, "C:\\WINNT");

        // Clipboard verbs and Refresh via IDA_CABINET accelerators (Ctrl+C, F5)
        assert_eq!(app.translate_cabinet_accelerator(0x000B, 0x0043), Some(FCIDM_COPY));
        assert_eq!(app.clipboard_verb, Some("copy"));
        assert_eq!(app.translate_cabinet_accelerator(0x0003, 0x0074), Some(FCIDM_REFRESH));
        assert_eq!(app.refresh_count, 1);

        // Close command via WM_COMMAND
        assert!(!app.closed);
        assert!(app.dispatch_cabinet_message(WM_COMMAND, FCIDM_CLOSE as u32, 0));
        assert!(app.closed);
    }

    #[test]
    fn live_tray_wm_command_and_all_four_dlgprocs() {
        let mut app = WinNt4ExplorerRecomp::new();

        // Start Menu toggle (304 / 305)
        assert!(!app.start_menu_open);
        assert!(app.dispatch_tray_message(WM_COMMAND, TRAYCMD_START_CLICK as u32, 0));
        assert!(app.start_menu_open);

        // Cascade + Undo via Tray_OnCommand and IDA_TRAY accelerator (Ctrl+Z -> 416)
        assert!(app.tray_command(TRAYCMD_CASCADE));
        assert_eq!(app.arrangement, WindowArrangement::Cascaded);
        assert_eq!(app.undo_label_id, Some(IDS_CASCADE));
        assert_eq!(
            app.translate_tray_accelerator(0x000B, 0x005A),
            Some(TRAYCMD_UNDO_MINIMIZE_ALL)
        );
        assert_eq!(app.arrangement, WindowArrangement::Normal);

        // Taskbar Properties -> Dialog 6 (Taskbar Options) -> toggle Show Clock off & apply
        assert!(app.tray_command(TRAYCMD_PROPERTIES));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_TASKBAR_OPTIONS)
        );
        assert!(app.dialog_command(IDC_TASKBAR_SHOWCLOCK));
        assert!(app.dialog_command(IDC_TASKBAR_AUTOHIDE));
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        assert!(!app.taskbar_options.show_clock);
        assert!(app.taskbar_options.auto_hide);

        // Dialog 7 (Folder Options) -> select Separate Window & apply
        assert!(app.open_dialog(IDD_FOLDER_OPTIONS));
        assert!(app.dialog_command(IDC_FOLDER_SEPARATE_WINDOW));
        assert!(app.dialog_command(IDOK));
        assert!(app.folder_view.separate_window_mode);

        // Dialog 8 (View Options) -> Show All Files + Full Path in Title & apply
        assert!(app.cabinet_command(FCIDM_OPTIONS));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_VIEW_OPTIONS)
        );
        assert!(app.dialog_command(IDC_VIEW_SHOW_ALL_FILES));
        assert!(app.dialog_command(IDC_VIEW_FULL_PATH_TITLE));
        assert!(app.dialog_command(IDOK));
        assert!(app.folder_view.show_all_files);
        assert!(app.folder_view.full_path_in_title);
        assert!(app.main_window.title.contains("C:\\WINNT\\System32"));

        // Dialog 9 (Start Menu Programs) -> Clear Recent Documents disables button 1125
        assert!(app.open_dialog(IDD_STARTMENU_PROGRAMS));
        assert!(app.recent_docs_count > 0);
        assert!(app.dialog_command(IDC_STARTMENU_CLEAR));
        assert_eq!(app.recent_docs_count, 0);
        let clear_btn = app
            .active_dialog
            .as_ref()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDC_STARTMENU_CLEAR)
            .unwrap();
        assert!(!clear_btn.enabled);
        assert!(app.dialog_command(IDOK));

        // Desktop accelerator F5 -> Refresh
        let before = app.refresh_count;
        assert_eq!(app.translate_desktop_accelerator(0x0003, 0x0074), Some(FCIDM_REFRESH));
        assert_eq!(app.refresh_count, before + 1);

        // RGBA32 rendering check
        let rgba = app.render_rgba32(360, 240);
        assert_eq!(rgba.len(), 360 * 240 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px != [0xC0, 0xC0, 0xC0, 0xFF]));
    }
}

