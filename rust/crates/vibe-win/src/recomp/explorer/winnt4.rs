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

use crate::ported::text_render::{
    draw_text_rgba32, has_host_text_renderer, install_font_smoothing_mode, measure_text_px,
    TextStyle, WindowsFontSmoothingMode,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic Windows NT 4.0 Workstation chrome metrics and system color palette
// ---------------------------------------------------------------------------

pub const WINNT4_TITLEBAR_HEIGHT: i32 = 18;
pub const WINNT4_FRAME_BORDER: i32 = 2;
pub const WINNT4_TASKBAR_HEIGHT: i32 = 28;
pub const WINNT4_START_BANNER_WIDTH: i32 = 21;

pub const WINNT4_COLOR_DESKTOP: [u8; 4] = [0x00, 0x80, 0x80, 0xFF];
pub const WINNT4_COLOR_3DFACE: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
pub const WINNT4_COLOR_3DLIGHT: [u8; 4] = [0xDF, 0xDF, 0xDF, 0xFF];
pub const WINNT4_COLOR_3DHILIGHT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WINNT4_COLOR_3DSHADOW: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
pub const WINNT4_COLOR_3DDKSHADOW: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const WINNT4_COLOR_ACTIVE_CAPTION: [u8; 4] = [0x00, 0x00, 0x80, 0xFF];
pub const WINNT4_COLOR_CAPTION_TEXT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WINNT4_COLOR_WINDOW: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
pub const WINNT4_COLOR_WINDOW_TEXT: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const WINNT4_COLOR_START_BANNER: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
pub const WINNT4_COLOR_COMPRESSED_TEXT: [u8; 4] = [0x00, 0x00, 0xFF, 0xFF];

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

    /// Renders either the active modal PE dialog or the main Windows NT 4.0 Explorer shell,
    /// taskbar, and Workstation Start menu into an RGBA32 framebuffer using 1-bit aliased text.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let _smoothing_guard = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);
        let mut buf = vec![0u8; w * h * 4];

        if let Some(dlg) = &self.active_dialog {
            render_winnt4_dialog(&mut buf, w, h, dlg);
            return buf;
        }

        if (height as i32) <= WINNT4_TASKBAR_HEIGHT + 4 {
            draw_winnt4_taskbar(&mut buf, w, h, self, 0, height as i32, false);
            return buf;
        }

        // Fill authentic Windows NT 4.0 Workstation teal desktop surface (#008080).
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
            WINNT4_COLOR_DESKTOP,
        );

        let taskbar_h = WINNT4_TASKBAR_HEIGHT.min(height as i32);
        let taskbar_y = (height as i32 - taskbar_h).max(0);

        if taskbar_y >= 64 && width >= 160 && !self.closed {
            let margin_x = if width >= 440 { 16 } else { 6 };
            let margin_y = if taskbar_y >= 260 { 12 } else { 6 };
            let win_r = PxRect {
                x: margin_x,
                y: margin_y,
                w: (width as i32 - margin_x * 2).max(120),
                h: (taskbar_y - margin_y * 2).max(52),
            };
            draw_winnt4_explorer_window(&mut buf, w, h, self, win_r);
        }

        draw_winnt4_taskbar(&mut buf, w, h, self, taskbar_y, taskbar_h, !self.closed);

        if self.start_menu_open {
            draw_winnt4_start_menu(&mut buf, w, h, self, taskbar_y);
        }

        buf
    }
}

// ---------------------------------------------------------------------------
// Pixel-perfect Windows NT 4.0 Workstation software chrome renderer
// ---------------------------------------------------------------------------

#[inline]
fn put_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    buf[idx..idx + 4].copy_from_slice(&rgba);
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let idx = row + px * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
    if len <= 0 || y < 0 || y >= h as i32 {
        return;
    }
    let x0 = x.max(0) as usize;
    let x1 = (x + len).min(w as i32).max(0) as usize;
    if x0 >= x1 {
        return;
    }
    let row = (y as usize) * w * 4;
    for px in x0..x1 {
        let idx = row + px * 4;
        buf[idx..idx + 4].copy_from_slice(&rgba);
    }
}

fn vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
    if len <= 0 || x < 0 || x >= w as i32 {
        return;
    }
    let y0 = y.max(0) as usize;
    let y1 = (y + len).min(h as i32).max(0) as usize;
    if y0 >= y1 {
        return;
    }
    for py in y0..y1 {
        let idx = (py * w + (x as usize)) * 4;
        buf[idx..idx + 4].copy_from_slice(&rgba);
    }
}

/// Draws the classic 2px 3D raised window/menu frame (`EDGE_RAISED` outer border):
/// outer top/left `#DFDFDF`, inner top/left `#FFFFFF`,
/// outer bottom/right `#000000`, inner bottom/right `#808080`.
fn draw_raised_frame_2px(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    // Outer 1px border
    hline(buf, w, h, r.x, r.y, r.w - 1, WINNT4_COLOR_3DLIGHT);
    vline(buf, w, h, r.x, r.y, r.h - 1, WINNT4_COLOR_3DLIGHT);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WINNT4_COLOR_3DDKSHADOW);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WINNT4_COLOR_3DDKSHADOW);
    // Inner 1px border
    hline(buf, w, h, r.x + 1, r.y + 1, r.w - 3, WINNT4_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + 1, r.y + 1, r.h - 3, WINNT4_COLOR_3DHILIGHT);
    hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, WINNT4_COLOR_3DSHADOW);
    vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, WINNT4_COLOR_3DSHADOW);
}

/// Draws a classic 2px 3D push-button bevel (`DFCS_BUTTONPUSH`).
fn draw_button_bevel_2px(buf: &mut [u8], w: usize, h: usize, r: PxRect, pressed: bool) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    let (tl_out, tl_in, br_in, br_out) = if pressed {
        (
            WINNT4_COLOR_3DDKSHADOW,
            WINNT4_COLOR_3DSHADOW,
            WINNT4_COLOR_3DLIGHT,
            WINNT4_COLOR_3DHILIGHT,
        )
    } else {
        (
            WINNT4_COLOR_3DHILIGHT,
            WINNT4_COLOR_3DLIGHT,
            WINNT4_COLOR_3DSHADOW,
            WINNT4_COLOR_3DDKSHADOW,
        )
    };
    hline(buf, w, h, r.x, r.y, r.w - 1, tl_out);
    vline(buf, w, h, r.x, r.y, r.h - 1, tl_out);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, br_out);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, br_out);

    hline(buf, w, h, r.x + 1, r.y + 1, r.w - 3, tl_in);
    vline(buf, w, h, r.x + 1, r.y + 1, r.h - 3, tl_in);
    hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, br_in);
    vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, br_in);
}

/// Draws a classic 2px sunken client-edge bevel (`WS_EX_CLIENTEDGE` / `EDGE_SUNKEN`):
/// outer top/left `#808080`, inner top/left `#000000`,
/// outer bottom/right `#FFFFFF`, inner bottom/right `#DFDFDF`.
fn draw_sunken_2px(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    hline(buf, w, h, r.x, r.y, r.w - 1, WINNT4_COLOR_3DSHADOW);
    vline(buf, w, h, r.x, r.y, r.h - 1, WINNT4_COLOR_3DSHADOW);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WINNT4_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WINNT4_COLOR_3DHILIGHT);

    hline(buf, w, h, r.x + 1, r.y + 1, r.w - 3, WINNT4_COLOR_3DDKSHADOW);
    vline(buf, w, h, r.x + 1, r.y + 1, r.h - 3, WINNT4_COLOR_3DDKSHADOW);
    hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, WINNT4_COLOR_3DLIGHT);
    vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, WINNT4_COLOR_3DLIGHT);
}

/// Draws a classic 1px sunken static edge (`BDR_SUNKENOUTER`: top/left `#808080`,
/// bottom/right `#FFFFFF`) used by status bar panes and the tray clock well.
fn draw_sunken_1px_well(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    hline(buf, w, h, r.x, r.y, r.w - 1, WINNT4_COLOR_3DSHADOW);
    vline(buf, w, h, r.x, r.y, r.h - 1, WINNT4_COLOR_3DSHADOW);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WINNT4_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WINNT4_COLOR_3DHILIGHT);
}

/// Draws a classic 1x1 `#C0C0C0` / `#FFFFFF` dithered pattern for depressed taskbar buttons.
fn draw_dithered_face(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    for py in y0..y1 {
        for px in x0..x1 {
            let color = if ((px + py) & 1) == 0 {
                WINNT4_COLOR_3DFACE
            } else {
                WINNT4_COLOR_3DHILIGHT
            };
            put_px(buf, w, h, px, py, color);
        }
    }
}

/// Draws a 1px alternating dotted focus rectangle (`DrawFocusRect`).
fn draw_dotted_focus_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    for dx in (0..r.w).step_by(2) {
        put_px(buf, w, h, r.x + dx, r.y, rgba);
        put_px(buf, w, h, r.x + dx, r.y + r.h - 1, rgba);
    }
    for dy in (0..r.h).step_by(2) {
        put_px(buf, w, h, r.x, r.y + dy, rgba);
        put_px(buf, w, h, r.x + r.w - 1, r.y + dy, rgba);
    }
}

#[derive(Clone, Copy)]
enum CaptionGlyph {
    Minimize,
    Maximize,
    Close,
    Help,
}

/// Draws an authentic 16x14 Windows NT 4.0 titlebar caption button with crisp 1-bit Marlett glyph.
fn draw_caption_button(buf: &mut [u8], w: usize, h: usize, r: PxRect, glyph: CaptionGlyph) {
    fill_rect(buf, w, h, r, WINNT4_COLOR_3DFACE);
    draw_button_bevel_2px(buf, w, h, r, false);
    let fg = WINNT4_COLOR_WINDOW_TEXT;
    let ox = r.x + 4;
    let oy = r.y + 3;
    match glyph {
        CaptionGlyph::Minimize => {
            hline(buf, w, h, ox, oy + 7, 6, fg);
            hline(buf, w, h, ox, oy + 8, 6, fg);
        }
        CaptionGlyph::Maximize => {
            hline(buf, w, h, ox, oy, 8, fg);
            hline(buf, w, h, ox, oy + 1, 8, fg);
            hline(buf, w, h, ox, oy + 8, 8, fg);
            vline(buf, w, h, ox, oy, 9, fg);
            vline(buf, w, h, ox + 7, oy, 9, fg);
        }
        CaptionGlyph::Close => {
            for i in 0..7 {
                put_px(buf, w, h, ox + i, oy + i + 1, fg);
                put_px(buf, w, h, ox + i + 1, oy + i + 1, fg);
                put_px(buf, w, h, ox + 6 - i, oy + i + 1, fg);
                put_px(buf, w, h, ox + 7 - i, oy + i + 1, fg);
            }
        }
        CaptionGlyph::Help => {
            hline(buf, w, h, ox + 1, oy, 4, fg);
            put_px(buf, w, h, ox, oy + 1, fg);
            put_px(buf, w, h, ox + 1, oy + 1, fg);
            put_px(buf, w, h, ox + 4, oy + 1, fg);
            put_px(buf, w, h, ox + 5, oy + 1, fg);
            put_px(buf, w, h, ox + 4, oy + 2, fg);
            put_px(buf, w, h, ox + 5, oy + 2, fg);
            put_px(buf, w, h, ox + 3, oy + 3, fg);
            put_px(buf, w, h, ox + 4, oy + 3, fg);
            put_px(buf, w, h, ox + 2, oy + 4, fg);
            put_px(buf, w, h, ox + 3, oy + 4, fg);
            put_px(buf, w, h, ox + 2, oy + 5, fg);
            put_px(buf, w, h, ox + 3, oy + 5, fg);
            put_px(buf, w, h, ox + 2, oy + 7, fg);
            put_px(buf, w, h, ox + 3, oy + 7, fg);
        }
    }
}

/// Draws a crisp 12x12 classic Windows NT 4.0 yellow folder icon.
fn draw_folder_icon_12(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let tab = [0xFF, 0xFF, 0x00, 0xFF];
    let body = [0xFF, 0xDF, 0x40, 0xFF];
    let shade = [0x80, 0x80, 0x00, 0xFF];
    let outline = WINNT4_COLOR_3DDKSHADOW;
    hline(buf, w, h, x + 1, y + 1, 4, outline);
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 4, h: 1 }, tab);
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 3, w: 10, h: 7 }, body);
    hline(buf, w, h, x + 1, y + 3, 9, WINNT4_COLOR_3DHILIGHT);
    hline(buf, w, h, x + 1, y + 9, 10, shade);
    vline(buf, w, h, x + 10, y + 3, 7, shade);
    hline(buf, w, h, x + 5, y + 2, 6, outline);
    vline(buf, w, h, x, y + 2, 8, outline);
    vline(buf, w, h, x + 11, y + 3, 7, outline);
    hline(buf, w, h, x + 1, y + 10, 10, outline);
}

/// Draws a crisp 12x12 classic document sheet icon with folded top-right corner.
fn draw_doc_icon_12(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let blk = WINNT4_COLOR_3DDKSHADOW;
    fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 1, w: 8, h: 10 }, WINNT4_COLOR_WINDOW);
    hline(buf, w, h, x + 2, y + 1, 6, blk);
    vline(buf, w, h, x + 1, y + 1, 10, blk);
    hline(buf, w, h, x + 1, y + 11, 9, blk);
    vline(buf, w, h, x + 10, y + 4, 7, blk);
    // Folded corner
    put_px(buf, w, h, x + 8, y + 2, blk);
    put_px(buf, w, h, x + 9, y + 3, blk);
    vline(buf, w, h, x + 7, y + 1, 3, blk);
    hline(buf, w, h, x + 7, y + 4, 3, blk);
    // Crisp 1-bit text lines
    hline(buf, w, h, x + 3, y + 5, 5, WINNT4_COLOR_3DSHADOW);
    hline(buf, w, h, x + 3, y + 7, 5, WINNT4_COLOR_3DSHADOW);
    hline(buf, w, h, x + 3, y + 9, 4, WINNT4_COLOR_3DSHADOW);
}

/// Draws a crisp 12x12 classic NT 4.0 Workstation computer/monitor icon.
fn draw_computer_icon_12(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let blk = WINNT4_COLOR_3DDKSHADOW;
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 1, w: 10, h: 7 }, WINNT4_COLOR_3DFACE);
    fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 2, w: 8, h: 5 }, WINNT4_COLOR_DESKTOP);
    hline(buf, w, h, x + 1, y + 1, 10, blk);
    hline(buf, w, h, x + 1, y + 8, 10, blk);
    vline(buf, w, h, x + 1, y + 1, 8, blk);
    vline(buf, w, h, x + 10, y + 1, 8, blk);
    // Stand and keyboard base
    fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 9, w: 4, h: 1 }, WINNT4_COLOR_3DSHADOW);
    hline(buf, w, h, x + 2, y + 10, 8, blk);
}

/// Draws the authentic Windows NT 4.0 16x14 four-color flying flag icon for the Start button.
fn draw_winnt4_flag_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let red = [0xFF, 0x00, 0x00, 0xFF];
    let green = [0x00, 0x80, 0x00, 0xFF];
    let blue = [0x00, 0x00, 0xFF, 0xFF];
    let yellow = [0xFF, 0xFF, 0x00, 0xFF];
    let blk = WINNT4_COLOR_3DDKSHADOW;

    for &(dx, dy) in &[(0, 4), (1, 3), (0, 7), (2, 5), (1, 9), (2, 8), (3, 10)] {
        put_px(buf, w, h, x + dx, y + dy, blk);
    }
    fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 2, w: 11, h: 10 }, blk);
    fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 3, w: 4, h: 3 }, red);
    fill_rect(buf, w, h, PxRect { x: x + 10, y: y + 2, w: 4, h: 4 }, green);
    fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 7, w: 4, h: 4 }, blue);
    fill_rect(buf, w, h, PxRect { x: x + 10, y: y + 7, w: 4, h: 3 }, yellow);
}

/// Draws a classic 12x12 Windows NT 4.0 tray volume speaker icon inside the notification well.
fn draw_tray_speaker_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let cone = WINNT4_COLOR_3DSHADOW;
    let hi = [0xFF, 0xFF, 0x00, 0xFF];
    let blk = WINNT4_COLOR_3DDKSHADOW;
    let wave = WINNT4_COLOR_ACTIVE_CAPTION;

    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 4, w: 3, h: 4 }, cone);
    vline(buf, w, h, x + 4, y + 3, 6, cone);
    vline(buf, w, h, x + 5, y + 2, 8, hi);
    vline(buf, w, h, x + 6, y + 1, 10, blk);
    hline(buf, w, h, x + 1, y + 4, 3, blk);
    hline(buf, w, h, x + 1, y + 7, 3, blk);
    vline(buf, w, h, x + 1, y + 4, 4, blk);
    vline(buf, w, h, x + 8, y + 4, 4, wave);
    vline(buf, w, h, x + 10, y + 3, 6, wave);
}

/// Draws the exact 18px tall solid `#000080` Windows NT 4.0 active titlebar with crisp 1-bit
/// bold white caption text and authentic 16x14 raised 3D caption buttons.
fn draw_winnt4_titlebar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: PxRect,
    title: &str,
    show_min_max: bool,
    show_help: bool,
    show_icon: bool,
) {
    let bar = PxRect {
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: WINNT4_TITLEBAR_HEIGHT,
    };
    fill_rect(buf, w, h, bar, WINNT4_COLOR_ACTIVE_CAPTION);

    let btn_w = 16;
    let btn_h = 14;
    let btn_y = bar.y + 2;
    let mut right_edge = bar.x + bar.w - 2;

    if right_edge - btn_w > bar.x + 4 {
        let close_r = PxRect {
            x: right_edge - btn_w,
            y: btn_y,
            w: btn_w,
            h: btn_h,
        };
        draw_caption_button(buf, w, h, close_r, CaptionGlyph::Close);
        right_edge = close_r.x - 2;
    }

    if show_min_max {
        if right_edge - btn_w > bar.x + 4 {
            let max_r = PxRect {
                x: right_edge - btn_w,
                y: btn_y,
                w: btn_w,
                h: btn_h,
            };
            draw_caption_button(buf, w, h, max_r, CaptionGlyph::Maximize);
            right_edge = max_r.x;
        }
        if right_edge - btn_w > bar.x + 4 {
            let min_r = PxRect {
                x: right_edge - btn_w,
                y: btn_y,
                w: btn_w,
                h: btn_h,
            };
            draw_caption_button(buf, w, h, min_r, CaptionGlyph::Minimize);
            right_edge = min_r.x - 2;
        }
    } else if show_help && right_edge - btn_w > bar.x + 4 {
        let help_r = PxRect {
            x: right_edge - btn_w,
            y: btn_y,
            w: btn_w,
            h: btn_h,
        };
        draw_caption_button(buf, w, h, help_r, CaptionGlyph::Help);
        right_edge = help_r.x - 2;
    }

    let mut text_x = bar.x + 4;
    if show_icon && bar.w >= 48 {
        draw_folder_icon_12(buf, w, h, bar.x + 3, bar.y + 3);
        text_x = bar.x + 18;
    }

    if text_x < right_edge - 2 {
        draw_text_rgba32(
            buf,
            w,
            text_x,
            bar.y + 4,
            title,
            WINNT4_COLOR_CAPTION_TEXT,
            TextStyle::bold(11.0),
            right_edge - 2,
        );
    }
}

/// Draws a classic Windows NT 4.0 Explorer (`CabinetWClass`) window with 2px raised frame,
/// 18px solid `#000080` titlebar, menu bar, optional toolbar + drive combo, split folder tree
/// and contents panes with description bars, and sunken 1px status bar wells.
fn draw_winnt4_explorer_window(
    buf: &mut [u8],
    w: usize,
    h: usize,
    exp: &WinNt4ExplorerRecomp,
    r: PxRect,
) {
    fill_rect(buf, w, h, r, WINNT4_COLOR_3DFACE);
    draw_raised_frame_2px(buf, w, h, r);

    let inner_x = r.x + 3;
    let inner_w = (r.w - 6).max(0);
    let titlebar_r = PxRect {
        x: inner_x,
        y: r.y + 3,
        w: inner_w,
        h: WINNT4_TITLEBAR_HEIGHT,
    };
    draw_winnt4_titlebar(buf, w, h, titlebar_r, &exp.main_window.title, true, false, true);

    // Classic 18px menu bar
    let menu_y = titlebar_r.y + WINNT4_TITLEBAR_HEIGHT + 1;
    let menu_h = 18;
    let mut next_y = menu_y;
    if menu_y + menu_h < r.y + r.h - 24 {
        let mut mx = inner_x + 5;
        let menu_style = TextStyle::regular(11.0);
        for item in ["File", "Edit", "View", "Tools", "Help"] {
            let iw = measure_text_px(item, menu_style);
            if mx + iw < inner_x + inner_w - 4 {
                draw_text_rgba32(
                    buf,
                    w,
                    mx,
                    menu_y + 4,
                    item,
                    WINNT4_COLOR_WINDOW_TEXT,
                    menu_style,
                    inner_x + inner_w - 4,
                );
            }
            mx += iw + 12;
        }
        hline(buf, w, h, inner_x, menu_y + menu_h - 2, inner_w, WINNT4_COLOR_3DSHADOW);
        hline(buf, w, h, inner_x, menu_y + menu_h - 1, inner_w, WINNT4_COLOR_3DHILIGHT);
        next_y = menu_y + menu_h;
    }

    // Optional NT 4.0 Explorer toolbar with sunken drive combo + raised tool buttons
    if exp.folder_view.toolbar_visible && next_y + 24 < r.y + r.h - 24 {
        let tb_h = 24;
        let combo_w = ((inner_w * 38) / 100).clamp(72, 160).min((inner_w - 8).max(0));
        if combo_w >= 48 {
            let combo_r = PxRect {
                x: inner_x + 2,
                y: next_y + 2,
                w: combo_w,
                h: 19,
            };
            fill_rect(buf, w, h, combo_r, WINNT4_COLOR_WINDOW);
            draw_sunken_2px(buf, w, h, combo_r);
            // Dropdown button on right side of combo box
            let drop_r = PxRect {
                x: combo_r.x + combo_r.w - 17,
                y: combo_r.y + 2,
                w: 15,
                h: combo_r.h - 4,
            };
            fill_rect(buf, w, h, drop_r, WINNT4_COLOR_3DFACE);
            draw_button_bevel_2px(buf, w, h, drop_r, false);
            // Downward triangle glyph
            let ax = drop_r.x + 4;
            let ay = drop_r.y + 6;
            hline(buf, w, h, ax, ay, 7, WINNT4_COLOR_WINDOW_TEXT);
            hline(buf, w, h, ax + 1, ay + 1, 5, WINNT4_COLOR_WINDOW_TEXT);
            hline(buf, w, h, ax + 2, ay + 2, 3, WINNT4_COLOR_WINDOW_TEXT);
            put_px(buf, w, h, ax + 3, ay + 3, WINNT4_COLOR_WINDOW_TEXT);

            draw_folder_icon_12(buf, w, h, combo_r.x + 4, combo_r.y + 3);
            let folder_label = exp
                .current_folder
                .rsplit('\\')
                .find(|s| !s.is_empty())
                .unwrap_or(&exp.current_folder);
            draw_text_rgba32(
                buf,
                w,
                combo_r.x + 19,
                combo_r.y + 5,
                folder_label,
                WINNT4_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                drop_r.x - 2,
            );
        }

        // Raised classic toolbar buttons (Up, Cut, Copy, Paste)
        let mut bx = inner_x + combo_w + 8;
        for icon_idx in 0..4 {
            if bx + 20 > inner_x + inner_w - 2 {
                break;
            }
            let btn_r = PxRect {
                x: bx,
                y: next_y + 2,
                w: 20,
                h: 19,
            };
            fill_rect(buf, w, h, btn_r, WINNT4_COLOR_3DFACE);
            draw_button_bevel_2px(buf, w, h, btn_r, false);
            match icon_idx {
                0 => draw_folder_icon_12(buf, w, h, btn_r.x + 4, btn_r.y + 3),
                1 | 2 => draw_doc_icon_12(buf, w, h, btn_r.x + 4, btn_r.y + 3),
                _ => draw_computer_icon_12(buf, w, h, btn_r.x + 4, btn_r.y + 3),
            }
            bx += 22;
        }

        hline(buf, w, h, inner_x, next_y + tb_h - 2, inner_w, WINNT4_COLOR_3DSHADOW);
        hline(buf, w, h, inner_x, next_y + tb_h - 1, inner_w, WINNT4_COLOR_3DHILIGHT);
        next_y += tb_h;
    }

    // Optional bottom 18px status bar with classic sunken 1px wells
    let status_h = if exp.folder_view.status_bar_visible { 18 } else { 0 };
    let status_y = r.y + r.h - 3 - status_h;
    let client_top = next_y + 2;
    let client_h = (status_y - client_top - 2).max(0);

    if client_h >= 24 && inner_w >= 80 {
        let left_w = ((inner_w * 36) / 100).clamp(58, inner_w - 44);
        let split_gap = 4;
        let right_x = inner_x + left_w + split_gap;
        let right_w = (inner_w - left_w - split_gap).max(0);
        let desc_h = if exp.folder_view.show_description_bar && client_h >= 42 {
            16
        } else {
            0
        };

        // Optional NT 4.0 "All Folders" and "Contents of '...'" description bars
        if desc_h > 0 {
            let left_desc = PxRect {
                x: inner_x,
                y: client_top,
                w: left_w,
                h: desc_h,
            };
            draw_sunken_1px_well(buf, w, h, left_desc);
            draw_text_rgba32(
                buf,
                w,
                left_desc.x + 4,
                left_desc.y + 3,
                "All Folders",
                WINNT4_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                left_desc.x + left_desc.w - 3,
            );

            if right_w >= 32 {
                let right_desc = PxRect {
                    x: right_x,
                    y: client_top,
                    w: right_w,
                    h: desc_h,
                };
                draw_sunken_1px_well(buf, w, h, right_desc);
                let contents_label = format!("Contents of '{}'", exp.current_folder);
                draw_text_rgba32(
                    buf,
                    w,
                    right_desc.x + 4,
                    right_desc.y + 3,
                    &contents_label,
                    WINNT4_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    right_desc.x + right_desc.w - 3,
                );
            }
        }

        let pane_y = client_top + if desc_h > 0 { desc_h + 2 } else { 0 };
        let pane_h = (client_h - if desc_h > 0 { desc_h + 2 } else { 0 }).max(0);

        // Left folder tree pane (2px sunken white client edge)
        let left_pane = PxRect {
            x: inner_x,
            y: pane_y,
            w: left_w,
            h: pane_h,
        };
        fill_rect(buf, w, h, left_pane, WINNT4_COLOR_WINDOW);
        draw_sunken_2px(buf, w, h, left_pane);
        let tree_rows: &[(&str, i32, bool)] = &[
            ("Desktop", 0, false),
            ("My Computer", 1, false),
            ("(C:)", 2, false),
            ("WINNT", 3, false),
            ("System32", 4, true),
        ];
        for (idx, &(label, indent, selected)) in tree_rows.iter().enumerate() {
            let ry = left_pane.y + 4 + (idx as i32) * 16;
            if ry + 14 > left_pane.y + left_pane.h - 2 {
                break;
            }
            let ix = left_pane.x + 5 + indent * 8;
            if ix + 14 < left_pane.x + left_pane.w - 4 {
                if idx == 1 {
                    draw_computer_icon_12(buf, w, h, ix, ry);
                } else {
                    draw_folder_icon_12(buf, w, h, ix, ry);
                }
            }
            let tx = ix + 15;
            if tx < left_pane.x + left_pane.w - 6 {
                let text_color = if selected && exp.explorer_focus == ExplorerFocusPane::TreeView {
                    let tw = measure_text_px(label, TextStyle::regular(11.0));
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: tx - 2,
                            y: ry + 1,
                            w: (tw + 4).min((left_pane.x + left_pane.w - tx - 2).max(0)),
                            h: 12,
                        },
                        WINNT4_COLOR_ACTIVE_CAPTION,
                    );
                    WINNT4_COLOR_CAPTION_TEXT
                } else {
                    WINNT4_COLOR_WINDOW_TEXT
                };
                draw_text_rgba32(
                    buf,
                    w,
                    tx,
                    ry + 2,
                    label,
                    text_color,
                    TextStyle::regular(11.0),
                    left_pane.x + left_pane.w - 3,
                );
            }
        }

        // Right contents list pane (2px sunken white client edge + raised 18px column headers)
        if right_w >= 32 {
            let right_pane = PxRect {
                x: right_x,
                y: pane_y,
                w: right_w,
                h: pane_h,
            };
            fill_rect(buf, w, h, right_pane, WINNT4_COLOR_WINDOW);
            draw_sunken_2px(buf, w, h, right_pane);

            let hdr_h = 18.min((right_pane.h - 4).max(0));
            if hdr_h >= 12 {
                let name_w = ((right_pane.w - 4) * 58) / 100;
                let hdr_name = PxRect {
                    x: right_pane.x + 2,
                    y: right_pane.y + 2,
                    w: name_w,
                    h: hdr_h,
                };
                fill_rect(buf, w, h, hdr_name, WINNT4_COLOR_3DFACE);
                draw_button_bevel_2px(buf, w, h, hdr_name, false);
                draw_text_rgba32(
                    buf,
                    w,
                    hdr_name.x + 5,
                    hdr_name.y + 4,
                    "Name",
                    WINNT4_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    hdr_name.x + hdr_name.w - 4,
                );

                let rest_w = (right_pane.w - 4 - name_w).max(0);
                if rest_w >= 24 {
                    let hdr_type = PxRect {
                        x: hdr_name.x + hdr_name.w,
                        y: right_pane.y + 2,
                        w: rest_w,
                        h: hdr_h,
                    };
                    fill_rect(buf, w, h, hdr_type, WINNT4_COLOR_3DFACE);
                    draw_button_bevel_2px(buf, w, h, hdr_type, false);
                    draw_text_rgba32(
                        buf,
                        w,
                        hdr_type.x + 5,
                        hdr_type.y + 4,
                        "Type",
                        WINNT4_COLOR_WINDOW_TEXT,
                        TextStyle::regular(11.0),
                        hdr_type.x + hdr_type.w - 4,
                    );
                }
            }

            let items: &[(&str, &str, bool, bool)] = &[
                ("drivers", "File Folder", true, false),
                (
                    if exp.folder_view.hide_known_extensions {
                        "explorer"
                    } else {
                        "explorer.exe"
                    },
                    "Application",
                    false,
                    false,
                ),
                (
                    if exp.folder_view.hide_known_extensions {
                        "ntoskrnl"
                    } else {
                        "ntoskrnl.exe"
                    },
                    "Application",
                    false,
                    true,
                ),
            ];
            for (idx, &(name, kind, is_dir, is_compressed)) in items.iter().enumerate() {
                let ry = right_pane.y + 2 + hdr_h + 3 + (idx as i32) * 16;
                if ry + 14 > right_pane.y + right_pane.h - 2 {
                    break;
                }
                if is_dir {
                    draw_folder_icon_12(buf, w, h, right_pane.x + 6, ry);
                } else {
                    draw_doc_icon_12(buf, w, h, right_pane.x + 6, ry);
                }
                let text_color = if is_compressed && exp.folder_view.compressed_alt_color {
                    WINNT4_COLOR_COMPRESSED_TEXT
                } else {
                    WINNT4_COLOR_WINDOW_TEXT
                };
                let col2_x = right_pane.x + 2 + ((right_pane.w - 4) * 58) / 100 + 5;
                draw_text_rgba32(
                    buf,
                    w,
                    right_pane.x + 22,
                    ry + 2,
                    name,
                    text_color,
                    TextStyle::regular(11.0),
                    (col2_x - 4).min(right_pane.x + right_pane.w - 4),
                );
                if col2_x + 24 < right_pane.x + right_pane.w - 3 {
                    draw_text_rgba32(
                        buf,
                        w,
                        col2_x,
                        ry + 2,
                        kind,
                        WINNT4_COLOR_WINDOW_TEXT,
                        TextStyle::regular(11.0),
                        right_pane.x + right_pane.w - 4,
                    );
                }
            }
        }
    }

    if status_h > 0 && status_y > menu_y + menu_h && inner_w >= 60 {
        let left_well_w = (inner_w * 54) / 100;
        let left_well = PxRect {
            x: inner_x,
            y: status_y,
            w: left_well_w,
            h: status_h,
        };
        draw_sunken_1px_well(buf, w, h, left_well);
        draw_text_rgba32(
            buf,
            w,
            left_well.x + 4,
            left_well.y + 4,
            "3 object(s)",
            WINNT4_COLOR_WINDOW_TEXT,
            TextStyle::regular(11.0),
            left_well.x + left_well.w - 4,
        );

        let right_well = PxRect {
            x: inner_x + left_well_w + 2,
            y: status_y,
            w: (inner_w - left_well_w - 2).max(0),
            h: status_h,
        };
        if right_well.w >= 24 {
            draw_sunken_1px_well(buf, w, h, right_well);
            draw_text_rgba32(
                buf,
                w,
                right_well.x + 4,
                right_well.y + 4,
                &exp.current_folder,
                WINNT4_COLOR_WINDOW_TEXT,
                TextStyle::regular(11.0),
                right_well.x + right_well.w - 12,
            );
            // Classic 3-diagonal resize grip in bottom-right corner of status bar
            for d in 0..3 {
                let gx = right_well.x + right_well.w - 3 - d * 3;
                let gy = right_well.y + right_well.h - 3;
                put_px(buf, w, h, gx, gy, WINNT4_COLOR_3DSHADOW);
                put_px(buf, w, h, gx + 1, gy + 1, WINNT4_COLOR_3DHILIGHT);
            }
        }
    }
}

/// Draws the classic Windows NT 4.0 28px taskbar: raised top 2px border, Start button with
/// 4-color flying flag + bold 1-bit "Start", active Explorer task button, and sunken 1px
/// tray notification & clock well.
fn draw_winnt4_taskbar(
    buf: &mut [u8],
    w: usize,
    h: usize,
    exp: &WinNt4ExplorerRecomp,
    taskbar_y: i32,
    taskbar_h: i32,
    show_task_button: bool,
) {
    let wi = w as i32;
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: 0,
            y: taskbar_y,
            w: wi,
            h: taskbar_h,
        },
        WINNT4_COLOR_3DFACE,
    );
    // Authentic 2px raised taskbar top edge (#DFDFDF over #FFFFFF)
    hline(buf, w, h, 0, taskbar_y, wi, WINNT4_COLOR_3DLIGHT);
    if taskbar_h >= 2 {
        hline(buf, w, h, 0, taskbar_y + 1, wi, WINNT4_COLOR_3DHILIGHT);
    }

    let ctrl_y = taskbar_y + if taskbar_h >= 26 { 4 } else { 2 };
    let ctrl_h = (taskbar_h - if taskbar_h >= 26 { 6 } else { 4 }).clamp(16, 22);

    // Start button (exact 54x22 on standard 28px taskbar)
    let start_w = 54.min((wi - 4).max(0));
    let start_r = PxRect {
        x: 2,
        y: ctrl_y,
        w: start_w,
        h: ctrl_h,
    };
    let start_pressed = exp.start_menu_open;
    fill_rect(buf, w, h, start_r, WINNT4_COLOR_3DFACE);
    if start_pressed && start_r.w > 4 && start_r.h > 4 {
        draw_dithered_face(
            buf,
            w,
            h,
            PxRect {
                x: start_r.x + 2,
                y: start_r.y + 2,
                w: start_r.w - 4,
                h: start_r.h - 4,
            },
        );
    }
    draw_button_bevel_2px(buf, w, h, start_r, start_pressed);

    let shift = i32::from(start_pressed);
    if start_r.w >= 24 {
        draw_winnt4_flag_icon(
            buf,
            w,
            h,
            start_r.x + 4 + shift,
            start_r.y + ((start_r.h - 14) / 2).max(2) + shift,
        );
    }
    if start_r.w >= 44 {
        let label = load_string(IDS_START).unwrap_or("Start");
        draw_text_rgba32(
            buf,
            w,
            start_r.x + 22 + shift,
            start_r.y + ((start_r.h - 10) / 2).max(3) + shift,
            label,
            WINNT4_COLOR_WINDOW_TEXT,
            TextStyle::bold(11.0),
            start_r.x + start_r.w - 3,
        );
    }
    if start_pressed && start_r.w >= 10 && start_r.h >= 10 {
        draw_dotted_focus_rect(
            buf,
            w,
            h,
            PxRect {
                x: start_r.x + 3,
                y: start_r.y + 3,
                w: start_r.w - 6,
                h: start_r.h - 6,
            },
            WINNT4_COLOR_3DDKSHADOW,
        );
    }

    // Classic sunken 1px tray notification & clock well on the right edge.
    let clock_visible = exp.taskbar_options.show_clock;
    let clock_style = TextStyle::regular(11.0);
    let clock_text = exp
        .tray_window
        .children
        .iter()
        .find(|c| c.control_id == IDC_TRAY_CLOCK)
        .map(|c| c.text.as_str())
        .unwrap_or("12:00 PM");
    let clock_w = if clock_visible {
        measure_text_px(clock_text, clock_style).max(46)
    } else {
        0
    };
    let desired_tray_w = if clock_visible {
        (clock_w + 28).max(78)
    } else {
        24
    };
    let max_tray_w = (wi - start_r.x - start_r.w - 6).max(0);
    let tray_w = desired_tray_w.min(max_tray_w);
    let tray_r = PxRect {
        x: wi - tray_w - 2,
        y: ctrl_y,
        w: tray_w,
        h: ctrl_h,
    };

    if tray_r.w >= 18 {
        fill_rect(buf, w, h, tray_r, WINNT4_COLOR_3DFACE);
        draw_sunken_1px_well(buf, w, h, tray_r);
        let icon_y = tray_r.y + ((tray_r.h - 12) / 2).max(2);
        draw_tray_speaker_icon(buf, w, h, tray_r.x + 4, icon_y);
        if clock_visible && tray_r.w >= 40 {
            draw_text_rgba32(
                buf,
                w,
                tray_r.x + 20,
                tray_r.y + ((tray_r.h - 10) / 2).max(3),
                clock_text,
                WINNT4_COLOR_WINDOW_TEXT,
                clock_style,
                tray_r.x + tray_r.w - 3,
            );
        }
    }

    // Active window taskbar button between Start button and sunken tray well.
    let task_x = start_r.x + start_r.w + 4;
    let task_max_w = tray_r.x - task_x - 4;
    if show_task_button && task_max_w >= 84 {
        let task_r = PxRect {
            x: task_x,
            y: ctrl_y,
            w: task_max_w.min(160),
            h: ctrl_h,
        };
        let active = !exp.start_menu_open;
        if active {
            draw_dithered_face(buf, w, h, task_r);
        } else {
            fill_rect(buf, w, h, task_r, WINNT4_COLOR_3DFACE);
        }
        draw_button_bevel_2px(buf, w, h, task_r, active);
        let tshift = i32::from(active);
        draw_folder_icon_12(
            buf,
            w,
            h,
            task_r.x + 4 + tshift,
            task_r.y + ((task_r.h - 12) / 2).max(2) + tshift,
        );
        draw_text_rgba32(
            buf,
            w,
            task_r.x + 20 + tshift,
            task_r.y + ((task_r.h - 10) / 2).max(3) + tshift,
            &exp.main_window.title,
            WINNT4_COLOR_WINDOW_TEXT,
            if active {
                TextStyle::bold(11.0)
            } else {
                TextStyle::regular(11.0)
            },
            task_r.x + task_r.w - 4,
        );
    }
}

/// 5x7 rotated glyph bitmap table for vertical bottom-to-top "Windows NT Workstation"
/// Start banner lettering.
fn nt4_banner_glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'i' => [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E],
        'n' => [0x00, 0x00, 0x16, 0x19, 0x11, 0x11, 0x11],
        'd' => [0x01, 0x01, 0x0D, 0x13, 0x11, 0x11, 0x0F],
        'o' => [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'w' => [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A],
        's' => [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'r' => [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
        'k' => [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
        't' => [0x04, 0x04, 0x1F, 0x04, 0x04, 0x05, 0x02],
        'a' => [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F],
        _ => [0x00; 7],
    }
}

/// Draws a single 5x7 glyph rotated 90 degrees counter-clockwise (reading bottom-to-top)
/// at `scale` (1 or 2) into the authentic 21px Windows NT 4.0 Workstation Start banner.
#[allow(clippy::too_many_arguments)]
fn draw_vertical_banner_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    clip: PxRect,
    ch: char,
    base_x: i32,
    base_y: i32,
    scale: i32,
    rgba: [u8; 4],
    bold: bool,
) {
    let rows = nt4_banner_glyph_5x7(ch);
    for (row_idx, &bits) in rows.iter().enumerate() {
        for col_idx in 0..5 {
            if (bits & (1 << (4 - col_idx))) != 0 {
                // Rotate 90 degrees CCW: glyph row -> +X, glyph col -> -Y (bottom-to-top).
                let px = base_x + (row_idx as i32) * scale;
                let py = base_y - (col_idx as i32) * scale;
                for dy in 0..scale {
                    for dx in 0..scale {
                        let gx = px + dx;
                        let gy = py - dy;
                        if clip.contains(gx, gy) {
                            put_px(buf, w, h, gx, gy, rgba);
                            if bold && clip.contains(gx, gy - 1) {
                                put_px(buf, w, h, gx, gy - 1, rgba);
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Draws the authentic 21px vertical `#808080` Windows NT 4.0 Workstation Start menu sidebar
/// banner with rotated bottom-to-top bold `#C0C0C0` "Windows", bold `#FFFFFF` "NT", and
/// crisp 1-bit `#DFDFDF` "Workstation".
fn draw_winnt4_start_banner(buf: &mut [u8], w: usize, h: usize, banner_r: PxRect) {
    fill_rect(buf, w, h, banner_r, WINNT4_COLOR_START_BANNER);
    if banner_r.w < 14 || banner_r.h < 32 {
        return;
    }

    if has_host_text_renderer() {
        let scratch_w = banner_r.h as usize;
        let scratch_h = banner_r.w as usize;
        let mut scratch = vec![0u8; scratch_w * scratch_h * 4];
        let segments: [(&str, f32, bool, i32, [u8; 4]); 3] = [
            ("Windows ", 14.0, true, 3, WINNT4_COLOR_3DFACE),
            ("NT ", 14.0, true, 3, WINNT4_COLOR_CAPTION_TEXT),
            ("Workstation", 11.0, false, 5, WINNT4_COLOR_3DLIGHT),
        ];
        let mut cx = 6i32;
        for (text, size_px, bold, cy, rgba) in segments {
            let style = TextStyle::new(size_px, bold, false, false);
            draw_text_rgba32(
                &mut scratch,
                scratch_w,
                cx,
                cy,
                text,
                rgba,
                style,
                scratch_w as i32,
            );
            cx += measure_text_px(text, style);
        }

        // Composite horizontal scratch text rotated 90 degrees CCW onto the vertical banner.
        for sy in 0..scratch_h {
            let px = banner_r.x + sy as i32;
            if px < 0 || px >= w as i32 || px < banner_r.x || px >= banner_r.x + banner_r.w {
                continue;
            }
            for sx in 0..scratch_w {
                let sidx = (sy * scratch_w + sx) * 4;
                let sa = scratch[sidx + 3];
                if sa == 0 {
                    continue;
                }
                let py = banner_r.y + banner_r.h - 1 - sx as i32;
                if py < 0 || py >= h as i32 || py < banner_r.y || py >= banner_r.y + banner_r.h {
                    continue;
                }
                let didx = ((py as usize) * w + (px as usize)) * 4;
                if didx + 4 > buf.len() {
                    continue;
                }
                let a = sa as u32;
                let inv = 255 - a;
                buf[didx] =
                    ((scratch[sidx] as u32 * a + buf[didx] as u32 * inv + 127) / 255) as u8;
                buf[didx + 1] =
                    ((scratch[sidx + 1] as u32 * a + buf[didx + 1] as u32 * inv + 127) / 255) as u8;
                buf[didx + 2] =
                    ((scratch[sidx + 2] as u32 * a + buf[didx + 2] as u32 * inv + 127) / 255) as u8;
                buf[didx + 3] = buf[didx + 3].max(sa);
            }
        }
        return;
    }

    let base_x_2x = banner_r.x + (banner_r.w - 14) / 2;
    let base_x_1x = banner_r.x + (banner_r.w - 7) / 2;
    let mut cursor_y = banner_r.y + banner_r.h - 6;

    for ch in "Windows".chars() {
        draw_vertical_banner_glyph(
            buf,
            w,
            h,
            banner_r,
            ch,
            base_x_2x,
            cursor_y,
            2,
            WINNT4_COLOR_3DFACE,
            true,
        );
        cursor_y -= 11;
    }
    cursor_y -= 3;
    for ch in "NT".chars() {
        draw_vertical_banner_glyph(
            buf,
            w,
            h,
            banner_r,
            ch,
            base_x_2x,
            cursor_y,
            2,
            WINNT4_COLOR_CAPTION_TEXT,
            true,
        );
        cursor_y -= 11;
    }
    cursor_y -= 5;
    for ch in "Workstation".chars() {
        draw_vertical_banner_glyph(
            buf,
            w,
            h,
            banner_r,
            ch,
            base_x_1x,
            cursor_y,
            1,
            WINNT4_COLOR_3DLIGHT,
            false,
        );
        cursor_y -= 6;
    }
}

/// Draws a crisp 4x7 right-pointing submenu cascade arrow for Start menu popup items.
fn draw_submenu_arrow(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    for col in 0..4 {
        let half = 3 - col;
        for row in (3 - half)..=(3 + half) {
            put_px(buf, w, h, x + col, y + row, rgba);
        }
    }
}

/// Draws the authentic Windows NT 4.0 Workstation Start menu anchored above the Start button,
/// featuring a 2px 3D raised frame, 21px vertical `#808080` "Windows NT Workstation" banner,
/// and `MENU_STARTMENU_ITEMS` rows.
fn draw_winnt4_start_menu(
    buf: &mut [u8],
    w: usize,
    h: usize,
    exp: &WinNt4ExplorerRecomp,
    taskbar_y: i32,
) {
    let wi = w as i32;
    let small = exp.taskbar_options.small_start_icons;
    let item_h = if small { 18 } else { 22 };
    let sep_h = 6;

    let items = MENU_STARTMENU_ITEMS
        .first()
        .map(|root| root.children)
        .unwrap_or(&[]);

    let mut content_h = 4;
    for item in items {
        content_h += if (item.flags & 0x0800) != 0 {
            sep_h
        } else {
            item_h
        };
    }

    let menu_w = 176.min((wi - 4).max(64));
    let menu_h = (content_h + 4).min(taskbar_y.max(40));
    let menu_r = PxRect {
        x: 2,
        y: (taskbar_y - menu_h + 2).max(0),
        w: menu_w,
        h: menu_h,
    };

    fill_rect(buf, w, h, menu_r, WINNT4_COLOR_3DFACE);
    draw_raised_frame_2px(buf, w, h, menu_r);

    // 21px vertical Windows NT Workstation Start banner inset 2px inside the raised border.
    let banner_r = PxRect {
        x: menu_r.x + WINNT4_FRAME_BORDER,
        y: menu_r.y + WINNT4_FRAME_BORDER,
        w: WINNT4_START_BANNER_WIDTH.min((menu_r.w - 4).max(0)),
        h: (menu_r.h - WINNT4_FRAME_BORDER * 2).max(0),
    };
    draw_winnt4_start_banner(buf, w, h, banner_r);

    let list_x = banner_r.x + banner_r.w + 2;
    let list_right = menu_r.x + menu_r.w - 3;
    let mut cy = menu_r.y + 4;
    let style = TextStyle::regular(11.0);

    for item in items {
        let is_sep = (item.flags & 0x0800) != 0;
        let row_h = if is_sep { sep_h } else { item_h };
        if cy + row_h > menu_r.y + menu_r.h - 2 {
            break;
        }
        if is_sep {
            let sy = cy + 2;
            hline(
                buf,
                w,
                h,
                list_x,
                sy,
                (list_right - list_x).max(0),
                WINNT4_COLOR_3DSHADOW,
            );
            hline(
                buf,
                w,
                h,
                list_x,
                sy + 1,
                (list_right - list_x).max(0),
                WINNT4_COLOR_3DHILIGHT,
            );
        } else {
            let icon_y = cy + ((row_h - 12) / 2).max(1);
            match item.id {
                506 | 409 | 410 => draw_computer_icon_12(buf, w, h, list_x + 3, icon_y),
                503 | 401 => draw_doc_icon_12(buf, w, h, list_x + 3, icon_y),
                _ => draw_folder_icon_12(buf, w, h, list_x + 3, icon_y),
            }

            let label = item.text.replace("&&", "&").replace('&', "");
            let text_y = cy + ((row_h - 10) / 2).max(2);
            let max_text_x = if item.children.is_empty() {
                list_right - 4
            } else {
                list_right - 12
            };
            draw_text_rgba32(
                buf,
                w,
                list_x + 20,
                text_y,
                &label,
                WINNT4_COLOR_WINDOW_TEXT,
                style,
                max_text_x,
            );
            if !item.children.is_empty() && list_right - 8 > list_x + 20 {
                draw_submenu_arrow(
                    buf,
                    w,
                    h,
                    list_right - 8,
                    cy + ((row_h - 7) / 2).max(1),
                    WINNT4_COLOR_WINDOW_TEXT,
                );
            }
        }
        cy += row_h;
    }
}

/// Draws an etched Windows NT 4.0 `BS_GROUPBOX` frame with `#C0C0C0` caption cutout.
fn draw_winnt4_groupbox(buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str) {
    if r.w < 8 || r.h < 10 {
        return;
    }
    let top = r.y + 5;
    hline(buf, w, h, r.x, top, r.w - 1, WINNT4_COLOR_3DSHADOW);
    vline(buf, w, h, r.x, top, r.h - 6, WINNT4_COLOR_3DSHADOW);
    hline(buf, w, h, r.x, r.y + r.h - 2, r.w - 1, WINNT4_COLOR_3DSHADOW);
    vline(buf, w, h, r.x + r.w - 2, top, r.h - 6, WINNT4_COLOR_3DSHADOW);

    hline(buf, w, h, r.x + 1, top + 1, r.w - 3, WINNT4_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + 1, top + 1, r.h - 8, WINNT4_COLOR_3DHILIGHT);
    hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WINNT4_COLOR_3DHILIGHT);
    vline(buf, w, h, r.x + r.w - 1, top, r.h - 5, WINNT4_COLOR_3DHILIGHT);

    if !text.is_empty() {
        let clean = text.replace('&', "");
        let style = TextStyle::regular(11.0);
        let tw = measure_text_px(&clean, style);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 7,
                y: r.y,
                w: (tw + 4).min((r.w - 14).max(0)),
                h: 12,
            },
            WINNT4_COLOR_3DFACE,
        );
        draw_text_rgba32(
            buf,
            w,
            r.x + 9,
            r.y + 1,
            &clean,
            WINNT4_COLOR_WINDOW_TEXT,
            style,
            r.x + r.w - 6,
        );
    }
}

/// Draws crisp 1-bit wrapped dialog label text (with embossed disabled rendering when `!enabled`).
fn draw_wrapped_label_1bit(
    buf: &mut [u8],
    w: usize,
    r: PxRect,
    text: &str,
    enabled: bool,
) {
    let clean = text.replace('&', "");
    let style = TextStyle::regular(11.0);
    let max_w = r.w.max(12);
    let mut line = String::new();
    let mut y = r.y;
    let line_h = 12;

    let flush = |buf: &mut [u8], text_line: &str, ly: i32| {
        if text_line.is_empty() || ly + 8 > r.y + r.h + 4 {
            return;
        }
        if enabled {
            draw_text_rgba32(
                buf,
                w,
                r.x,
                ly,
                text_line,
                WINNT4_COLOR_WINDOW_TEXT,
                style,
                r.x + r.w,
            );
        } else {
            draw_text_rgba32(
                buf,
                w,
                r.x + 1,
                ly + 1,
                text_line,
                WINNT4_COLOR_3DHILIGHT,
                style,
                r.x + r.w,
            );
            draw_text_rgba32(
                buf,
                w,
                r.x,
                ly,
                text_line,
                WINNT4_COLOR_3DSHADOW,
                style,
                r.x + r.w,
            );
        }
    };

    for word in clean.split_whitespace() {
        let candidate = if line.is_empty() {
            word.to_string()
        } else {
            format!("{line} {word}")
        };
        if !line.is_empty() && measure_text_px(&candidate, style) > max_w {
            flush(buf, &line, y);
            y += line_h;
            line.clear();
            line.push_str(word);
        } else {
            line = candidate;
        }
    }
    flush(buf, &line, y);
}

/// Draws a classic 13x13 Windows NT 4.0 sunken checkbox with crisp 7x7 1-bit checkmark.
fn draw_winnt4_checkbox(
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
    fill_rect(
        buf,
        w,
        h,
        box_r,
        if enabled {
            WINNT4_COLOR_WINDOW
        } else {
            WINNT4_COLOR_3DFACE
        },
    );
    draw_sunken_2px(buf, w, h, box_r);

    if checked {
        let chk = if enabled {
            WINNT4_COLOR_WINDOW_TEXT
        } else {
            WINNT4_COLOR_3DSHADOW
        };
        let ox = box_r.x + 3;
        let oy = box_r.y + 3;
        for &(dx, dy) in &[
            (0, 2),
            (0, 3),
            (0, 4),
            (1, 3),
            (1, 4),
            (1, 5),
            (2, 4),
            (2, 5),
            (2, 6),
            (3, 3),
            (3, 4),
            (3, 5),
            (4, 2),
            (4, 3),
            (4, 4),
            (5, 1),
            (5, 2),
            (5, 3),
            (6, 0),
            (6, 1),
            (6, 2),
        ] {
            put_px(buf, w, h, ox + dx, oy + dy, chk);
        }
    }

    if !text.is_empty() {
        let label_r = PxRect {
            x: box_r.x + 18,
            y: r.y + ((r.h - 10) / 2).max(1),
            w: (r.w - 18).max(0),
            h: r.h.max(12),
        };
        draw_wrapped_label_1bit(buf, w, label_r, text, enabled);
    }
}

/// Draws a classic 12x12 Windows NT 4.0 circular 3D sunken radio button with crisp 4x4 dot.
fn draw_winnt4_radio_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    checked: bool,
    enabled: bool,
) {
    let bx = r.x;
    let by = r.y + 2;
    let fill = if enabled {
        WINNT4_COLOR_WINDOW
    } else {
        WINNT4_COLOR_3DFACE
    };

    // Inner circular white face
    fill_rect(buf, w, h, PxRect { x: bx + 2, y: by + 2, w: 8, h: 8 }, fill);
    // Outer top-left #808080 arc
    hline(buf, w, h, bx + 4, by, 4, WINNT4_COLOR_3DSHADOW);
    hline(buf, w, h, bx + 2, by + 1, 2, WINNT4_COLOR_3DSHADOW);
    hline(buf, w, h, bx + 8, by + 1, 2, WINNT4_COLOR_3DSHADOW);
    vline(buf, w, h, bx + 1, by + 2, 2, WINNT4_COLOR_3DSHADOW);
    vline(buf, w, h, bx, by + 4, 4, WINNT4_COLOR_3DSHADOW);
    vline(buf, w, h, bx + 1, by + 8, 2, WINNT4_COLOR_3DSHADOW);
    // Inner top-left #000000 arc
    hline(buf, w, h, bx + 4, by + 1, 4, WINNT4_COLOR_3DDKSHADOW);
    put_px(buf, w, h, bx + 2, by + 2, WINNT4_COLOR_3DDKSHADOW);
    put_px(buf, w, h, bx + 3, by + 2, WINNT4_COLOR_3DDKSHADOW);
    put_px(buf, w, h, bx + 8, by + 2, WINNT4_COLOR_3DDKSHADOW);
    put_px(buf, w, h, bx + 2, by + 3, WINNT4_COLOR_3DDKSHADOW);
    vline(buf, w, h, bx + 1, by + 4, 4, WINNT4_COLOR_3DDKSHADOW);
    put_px(buf, w, h, bx + 2, by + 8, WINNT4_COLOR_3DDKSHADOW);
    // Inner bottom-right #DFDFDF arc
    vline(buf, w, h, bx + 10, by + 4, 4, WINNT4_COLOR_3DLIGHT);
    put_px(buf, w, h, bx + 9, by + 8, WINNT4_COLOR_3DLIGHT);
    put_px(buf, w, h, bx + 9, by + 3, WINNT4_COLOR_3DLIGHT);
    hline(buf, w, h, bx + 4, by + 10, 4, WINNT4_COLOR_3DLIGHT);
    put_px(buf, w, h, bx + 8, by + 9, WINNT4_COLOR_3DLIGHT);
    // Outer bottom-right #FFFFFF arc
    vline(buf, w, h, bx + 11, by + 4, 4, WINNT4_COLOR_3DHILIGHT);
    vline(buf, w, h, bx + 10, by + 2, 2, WINNT4_COLOR_3DHILIGHT);
    vline(buf, w, h, bx + 10, by + 8, 2, WINNT4_COLOR_3DHILIGHT);
    hline(buf, w, h, bx + 8, by + 10, 2, WINNT4_COLOR_3DHILIGHT);
    hline(buf, w, h, bx + 2, by + 10, 2, WINNT4_COLOR_3DHILIGHT);
    hline(buf, w, h, bx + 4, by + 11, 4, WINNT4_COLOR_3DHILIGHT);

    if checked {
        let dot = if enabled {
            WINNT4_COLOR_WINDOW_TEXT
        } else {
            WINNT4_COLOR_3DSHADOW
        };
        hline(buf, w, h, bx + 5, by + 4, 2, dot);
        fill_rect(buf, w, h, PxRect { x: bx + 4, y: by + 5, w: 4, h: 2 }, dot);
        hline(buf, w, h, bx + 5, by + 7, 2, dot);
    }

    if !text.is_empty() {
        let label_r = PxRect {
            x: bx + 18,
            y: r.y + 1,
            w: (r.w - 18).max(0),
            h: r.h.max(12),
        };
        draw_wrapped_label_1bit(buf, w, label_r, text, enabled);
    }
}

/// Draws a classic 3D sunken preview graphic for Folder Options (`#144` / `#145`) and
/// Start Menu Programs (`#107` / `#108`) icon statics.
fn draw_dialog_icon_graphic(buf: &mut [u8], w: usize, h: usize, r: PxRect, tag: &str) {
    match tag {
        "#144" => {
            // Two cascading classic mini-windows
            let w1 = PxRect { x: r.x, y: r.y, w: 20, h: 16 };
            let w2 = PxRect { x: r.x + 8, y: r.y + 8, w: 20, h: 16 };
            for wr in [w1, w2] {
                fill_rect(buf, w, h, wr, WINNT4_COLOR_WINDOW);
                draw_raised_frame_2px(buf, w, h, wr);
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: wr.x + 2, y: wr.y + 2, w: wr.w - 4, h: 4 },
                    WINNT4_COLOR_ACTIVE_CAPTION,
                );
            }
        }
        "#145" => {
            // Single classic mini-window
            let wr = PxRect { x: r.x + 4, y: r.y + 4, w: 22, h: 18 };
            fill_rect(buf, w, h, wr, WINNT4_COLOR_WINDOW);
            draw_raised_frame_2px(buf, w, h, wr);
            fill_rect(
                buf,
                w,
                h,
                PxRect { x: wr.x + 2, y: wr.y + 2, w: wr.w - 4, h: 4 },
                WINNT4_COLOR_ACTIVE_CAPTION,
            );
        }
        "#107" => {
            draw_winnt4_flag_icon(buf, w, h, r.x + 4, r.y + 6);
        }
        "#108" => {
            draw_folder_icon_12(buf, w, h, r.x + 6, r.y + 8);
        }
        _ => {}
    }
}

/// Renders an active Windows NT 4.0 property page dialog inside an authentic 2px 3D raised
/// window frame with an exact 18px solid `#000080` titlebar and classic 3D dialog bevels.
fn render_winnt4_dialog(buf: &mut [u8], w: usize, h: usize, dlg: &RecompDialogTree) {
    let frame_r = PxRect {
        x: 0,
        y: 0,
        w: w as i32,
        h: h as i32,
    };
    fill_rect(buf, w, h, frame_r, WINNT4_COLOR_3DFACE);
    draw_raised_frame_2px(buf, w, h, frame_r);

    let titlebar_r = PxRect {
        x: 3,
        y: 3,
        w: (w as i32 - 6).max(0),
        h: WINNT4_TITLEBAR_HEIGHT,
    };
    draw_winnt4_titlebar(buf, w, h, titlebar_r, &dlg.title, false, true, false);

    let off_x = 3;
    let off_y = 3 + WINNT4_TITLEBAR_HEIGHT + 3;

    // Pass 1: GroupBoxes first so child controls draw cleanly on top.
    for c in &dlg.children {
        if !c.visible || !c.class_name.eq_ignore_ascii_case("BUTTON") {
            continue;
        }
        if (c.style & 0x0F) != 0x07 {
            continue;
        }
        let r = PxRect {
            x: c.rect.x + off_x,
            y: c.rect.y + off_y,
            w: c.rect.w,
            h: c.rect.h,
        };
        draw_winnt4_groupbox(buf, w, h, r, &c.text);
    }

    // Live Taskbar Options states for the interactive preview monitor.
    let preview_show_clock = dlg
        .children
        .iter()
        .find(|c| c.control_id == IDC_TASKBAR_SHOWCLOCK)
        .is_none_or(|c| c.checked);
    let preview_auto_hide = dlg
        .children
        .iter()
        .find(|c| c.control_id == IDC_TASKBAR_AUTOHIDE)
        .is_some_and(|c| c.checked);
    let preview_small_icons = dlg
        .children
        .iter()
        .find(|c| c.control_id == IDC_TASKBAR_SMALLICONS)
        .is_some_and(|c| c.checked);

    // Pass 2: Remaining controls in exact DLGTEMPLATE Z-order.
    for c in &dlg.children {
        if !c.visible {
            continue;
        }
        let r = PxRect {
            x: c.rect.x + off_x,
            y: c.rect.y + off_y,
            w: c.rect.w,
            h: c.rect.h,
        };
        if c.class_name.eq_ignore_ascii_case("BUTTON") {
            let bs_type = c.style & 0x0F;
            if bs_type == 0x07 {
                continue;
            }
            if matches!(bs_type, 0x04 | 0x09) {
                draw_winnt4_radio_button(buf, w, h, r, &c.text, c.checked, c.enabled);
            } else if matches!(bs_type, 0x02 | 0x03 | 0x05 | 0x06) {
                draw_winnt4_checkbox(buf, w, h, r, &c.text, c.checked, c.enabled);
            } else {
                fill_rect(buf, w, h, r, WINNT4_COLOR_3DFACE);
                draw_button_bevel_2px(buf, w, h, r, false);
                let clean = c.text.replace('&', "");
                let style = TextStyle::regular(11.0);
                let tw = measure_text_px(&clean, style);
                let tx = r.x + ((r.w - tw) / 2).max(4);
                let ty = r.y + ((r.h - 10) / 2).max(2);
                if c.enabled {
                    draw_text_rgba32(
                        buf,
                        w,
                        tx,
                        ty,
                        &clean,
                        WINNT4_COLOR_WINDOW_TEXT,
                        style,
                        r.x + r.w - 3,
                    );
                } else {
                    draw_text_rgba32(
                        buf,
                        w,
                        tx + 1,
                        ty + 1,
                        &clean,
                        WINNT4_COLOR_3DHILIGHT,
                        style,
                        r.x + r.w - 3,
                    );
                    draw_text_rgba32(
                        buf,
                        w,
                        tx,
                        ty,
                        &clean,
                        WINNT4_COLOR_3DSHADOW,
                        style,
                        r.x + r.w - 3,
                    );
                }
            }
        } else if c.class_name.eq_ignore_ascii_case("LISTBOX") {
            fill_rect(buf, w, h, r, WINNT4_COLOR_WINDOW);
            draw_sunken_2px(buf, w, h, r);
            // Classic raised 3D scrollbar track on right edge of LISTBOX
            if r.w > 22 && r.h > 20 {
                let sb_w = 14;
                let sb_r = PxRect {
                    x: r.x + r.w - 2 - sb_w,
                    y: r.y + 2,
                    w: sb_w,
                    h: r.h - 4,
                };
                draw_dithered_face(buf, w, h, sb_r);
                let up_r = PxRect { x: sb_r.x, y: sb_r.y, w: sb_w, h: 12 };
                let dn_r = PxRect { x: sb_r.x, y: sb_r.y + sb_r.h - 12, w: sb_w, h: 12 };
                fill_rect(buf, w, h, up_r, WINNT4_COLOR_3DFACE);
                draw_button_bevel_2px(buf, w, h, up_r, false);
                fill_rect(buf, w, h, dn_r, WINNT4_COLOR_3DFACE);
                draw_button_bevel_2px(buf, w, h, dn_r, false);
            }
            for (idx, ext) in [
                "Application Extension (.DLL)",
                "System File (.SYS)",
                "Virtual Device Driver (.VXD)",
                "Device Driver (.DRV)",
            ]
            .iter()
            .enumerate()
            {
                let ly = r.y + 4 + (idx as i32) * 13;
                if ly + 10 > r.y + r.h - 2 {
                    break;
                }
                draw_text_rgba32(
                    buf,
                    w,
                    r.x + 5,
                    ly,
                    ext,
                    WINNT4_COLOR_WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    r.x + r.w - 18,
                );
            }
        } else if c.class_name.eq_ignore_ascii_case("STATIC") {
            if dlg.dialog_res_id == IDD_TASKBAR_OPTIONS && c.control_id == 1111 {
                // Live mini-desktop preview inside Taskbar Options dialog
                fill_rect(buf, w, h, r, WINNT4_COLOR_DESKTOP);
                draw_sunken_2px(buf, w, h, r);
                if !preview_auto_hide && r.w > 24 && r.h > 24 {
                    let mini_tb = PxRect {
                        x: r.x + 2,
                        y: r.y + r.h - 16,
                        w: r.w - 4,
                        h: 14,
                    };
                    fill_rect(buf, w, h, mini_tb, WINNT4_COLOR_3DFACE);
                    hline(buf, w, h, mini_tb.x, mini_tb.y, mini_tb.w, WINNT4_COLOR_3DHILIGHT);
                    let mini_start = PxRect {
                        x: mini_tb.x + 2,
                        y: mini_tb.y + 2,
                        w: 30,
                        h: 10,
                    };
                    draw_button_bevel_2px(buf, w, h, mini_start, false);
                    if preview_show_clock && mini_tb.w > 70 {
                        let mini_tray = PxRect {
                            x: mini_tb.x + mini_tb.w - 34,
                            y: mini_tb.y + 2,
                            w: 32,
                            h: 10,
                        };
                        draw_sunken_1px_well(buf, w, h, mini_tray);
                    }
                    // Mini NT 4.0 Start menu preview popup
                    let mini_menu_h = if preview_small_icons { 44 } else { 58 };
                    if r.h > mini_menu_h + 20 {
                        let mini_menu = PxRect {
                            x: mini_tb.x + 2,
                            y: mini_tb.y - mini_menu_h,
                            w: 58.min(r.w - 12),
                            h: mini_menu_h,
                        };
                        fill_rect(buf, w, h, mini_menu, WINNT4_COLOR_3DFACE);
                        draw_raised_frame_2px(buf, w, h, mini_menu);
                        fill_rect(
                            buf,
                            w,
                            h,
                            PxRect {
                                x: mini_menu.x + 2,
                                y: mini_menu.y + 2,
                                w: 8,
                                h: mini_menu.h - 4,
                            },
                            WINNT4_COLOR_START_BANNER,
                        );
                    }
                }
            } else if c.text.starts_with('#') {
                draw_dialog_icon_graphic(buf, w, h, r, &c.text);
            } else if !c.text.is_empty() {
                draw_wrapped_label_1bit(buf, w, r, &c.text, c.enabled);
            }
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

    fn px_at(buf: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * width + x) * 4) as usize;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn winnt4_start_menu_renders_authentic_workstation_banner() {
        let mut app = WinNt4ExplorerRecomp::new();
        assert!(app.tray_command(TRAYCMD_START_CLICK));
        assert!(app.start_menu_open);

        let (w, h) = (640u32, 480u32);
        let buf = app.render_rgba32(w, h);
        assert_eq!(buf.len(), (w * h * 4) as usize);

        let taskbar_y = h - WINNT4_TASKBAR_HEIGHT as u32;
        let sample_y = taskbar_y - 24;
        // 2px raised outer frame on left edge of Start menu (x = 2: #DFDFDF, x = 3: #FFFFFF)
        assert_eq!(px_at(&buf, w, 2, sample_y), WINNT4_COLOR_3DLIGHT);
        assert_eq!(px_at(&buf, w, 3, sample_y), WINNT4_COLOR_3DHILIGHT);

        // 21px vertical Windows NT Workstation Start banner at x = 4..25
        let mut banner_gray = 0usize;
        let mut windows_silver = 0usize;
        let mut nt_white = 0usize;
        let mut workstation_light = 0usize;
        for y in (taskbar_y - 200)..(taskbar_y - 4) {
            for x in 4..(4 + WINNT4_START_BANNER_WIDTH as u32) {
                let px = px_at(&buf, w, x, y);
                if px == WINNT4_COLOR_START_BANNER {
                    banner_gray += 1;
                } else if px == WINNT4_COLOR_3DFACE {
                    windows_silver += 1;
                } else if px == WINNT4_COLOR_CAPTION_TEXT {
                    nt_white += 1;
                } else if px == WINNT4_COLOR_3DLIGHT {
                    workstation_light += 1;
                }
            }
        }
        assert!(banner_gray > 500, "expected solid #808080 21px vertical Start banner");
        assert!(windows_silver > 40, "expected #C0C0C0 vertical 'Windows' lettering");
        assert!(nt_white > 15, "expected #FFFFFF vertical 'NT' lettering");
        assert!(
            workstation_light > 25,
            "expected #DFDFDF vertical 'Workstation' lettering"
        );
    }

    #[test]
    fn winnt4_dialogs_render_classic_3d_bevels_and_crisp_1bit_labels() {
        let mut app = WinNt4ExplorerRecomp::new();
        let (w, h) = (360u32, 340u32);

        for &res_id in &[
            IDD_TASKBAR_OPTIONS,
            IDD_FOLDER_OPTIONS,
            IDD_VIEW_OPTIONS,
            IDD_STARTMENU_PROGRAMS,
        ] {
            assert!(app.open_dialog(res_id));
            let buf = app.render_rgba32(w, h);
            assert_eq!(buf.len(), (w * h * 4) as usize);

            // 2px classic 3D raised dialog outer frame
            assert_eq!(px_at(&buf, w, 0, 0), WINNT4_COLOR_3DLIGHT);
            assert_eq!(px_at(&buf, w, 1, 1), WINNT4_COLOR_3DHILIGHT);
            assert_eq!(px_at(&buf, w, w - 1, h - 1), WINNT4_COLOR_3DDKSHADOW);
            assert_eq!(px_at(&buf, w, w - 2, h - 2), WINNT4_COLOR_3DSHADOW);

            // Exact 18px solid #000080 active titlebar at y = 3..21
            assert_eq!(px_at(&buf, w, 240, 2), WINNT4_COLOR_3DFACE);
            for y in 3..(3 + WINNT4_TITLEBAR_HEIGHT as u32) {
                assert_eq!(
                    px_at(&buf, w, 240, y),
                    WINNT4_COLOR_ACTIVE_CAPTION,
                    "expected solid #000080 titlebar pixel at y={y} for dialog {res_id}"
                );
            }
            assert_eq!(
                px_at(&buf, w, 240, 3 + WINNT4_TITLEBAR_HEIGHT as u32),
                WINNT4_COLOR_3DFACE,
                "titlebar must be exactly 18px tall"
            );

            // Crisp 1-bit bi-level titlebar text: only pure #FFFFFF text on #000080 caption,
            // zero anti-aliased gray halo pixels in the titlebar text strip.
            let mut white_caption_px = 0usize;
            for y in 3..21 {
                for x in 4..200 {
                    let px = px_at(&buf, w, x, y);
                    assert!(
                        px == WINNT4_COLOR_ACTIVE_CAPTION || px == WINNT4_COLOR_CAPTION_TEXT,
                        "unexpected anti-aliased halo pixel {px:?} at ({x},{y}) in dialog {res_id}"
                    );
                    if px == WINNT4_COLOR_CAPTION_TEXT {
                        white_caption_px += 1;
                    }
                }
            }
            assert!(
                white_caption_px > 12,
                "expected crisp 1-bit white caption pixels in dialog {res_id}"
            );
        }

        // Live Taskbar Options preview updates when Auto hide is toggled
        assert!(app.open_dialog(IDD_TASKBAR_OPTIONS));
        let before_preview = app.render_rgba32(w, h);
        assert!(app.dialog_command(IDC_TASKBAR_AUTOHIDE));
        let after_preview = app.render_rgba32(w, h);
        assert_ne!(before_preview, after_preview);
    }

    #[test]
    fn winnt4_taskbar_and_explorer_chrome_fidelity_and_zero_safety() {
        let mut app = WinNt4ExplorerRecomp::new();
        assert!(app.render_rgba32(0, 0).is_empty());
        assert!(app.render_rgba32(0, 120).is_empty());

        // Standalone 28px taskbar strip: raised 2px top edge + sunken 1px tray clock well
        let (tw, th) = (640u32, 28u32);
        let with_clock = app.render_rgba32(tw, th);
        assert_eq!(px_at(&with_clock, tw, 100, 0), WINNT4_COLOR_3DLIGHT);
        assert_eq!(px_at(&with_clock, tw, 100, 1), WINNT4_COLOR_3DHILIGHT);
        let tray_right_px = tw - 3;
        assert_eq!(px_at(&with_clock, tw, tray_right_px - 10, 4), WINNT4_COLOR_3DSHADOW);
        assert_eq!(px_at(&with_clock, tw, tray_right_px, 12), WINNT4_COLOR_3DHILIGHT);
        assert_eq!(px_at(&with_clock, tw, tray_right_px - 10, 25), WINNT4_COLOR_3DHILIGHT);

        let mut clock_black_px = 0usize;
        for y in 6..23 {
            for x in (tw - 58)..(tw - 5) {
                if px_at(&with_clock, tw, x, y) == WINNT4_COLOR_WINDOW_TEXT {
                    clock_black_px += 1;
                }
            }
        }
        assert!(clock_black_px > 15, "expected crisp 1-bit clock digits inside tray well");

        // Turning off Show Clock removes clock text and shrinks tray well
        assert!(app.open_dialog(IDD_TASKBAR_OPTIONS));
        assert!(app.dialog_command(IDC_TASKBAR_SHOWCLOCK));
        assert!(app.dialog_command(IDOK));
        let without_clock = app.render_rgba32(tw, th);
        assert_ne!(with_clock, without_clock);
        assert_eq!(px_at(&without_clock, tw, tw - 50, 4), WINNT4_COLOR_3DFACE);

        // Full desktop + Explorer window chrome check
        let (w, h) = (640u32, 480u32);
        let desktop_buf = app.render_rgba32(w, h);
        assert_eq!(px_at(&desktop_buf, w, 2, 2), WINNT4_COLOR_DESKTOP);
        // Explorer window at (16, 12) has 2px raised frame and exact 18px #000080 titlebar
        assert_eq!(px_at(&desktop_buf, w, 16, 12), WINNT4_COLOR_3DLIGHT);
        assert_eq!(px_at(&desktop_buf, w, 17, 13), WINNT4_COLOR_3DHILIGHT);
        for y in 15..(15 + WINNT4_TITLEBAR_HEIGHT as u32) {
            assert_eq!(px_at(&desktop_buf, w, 260, y), WINNT4_COLOR_ACTIVE_CAPTION);
        }
        assert_eq!(
            px_at(&desktop_buf, w, 260, 15 + WINNT4_TITLEBAR_HEIGHT as u32),
            WINNT4_COLOR_3DFACE
        );
    }

    #[test]
    fn winnt4_start_banner_uses_host_truetype_renderer_rotated_90_ccw() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static BANNER_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
        static BANNER_MEASURE_CALLS: AtomicUsize = AtomicUsize::new(0);

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            max_x: i32,
        ) {
            if matches!(text, "Windows " | "NT " | "Workstation") {
                BANNER_DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
            }
            let h = (buf.len() / (stride_px * 4)) as i32;
            let span = (text.chars().count() as i32 * 6).min((max_x - x).max(0));
            for dx in 0..span {
                let px = x + dx;
                let py = y + 4;
                if px >= 0 && px < stride_px as i32 && py >= 0 && py < h {
                    let off = ((py as usize) * stride_px + (px as usize)) * 4;
                    buf[off..off + 4].copy_from_slice(&rgba);
                }
            }
        }

        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            if matches!(text, "Windows " | "NT " | "Workstation") {
                BANNER_MEASURE_CALLS.fetch_add(1, Ordering::SeqCst);
            }
            (text.chars().count() as i32) * 6
        }

        BANNER_DRAW_CALLS.store(0, Ordering::SeqCst);
        BANNER_MEASURE_CALLS.store(0, Ordering::SeqCst);

        let mut app = WinNt4ExplorerRecomp::new();
        assert!(app.tray_command(TRAYCMD_START_CLICK));

        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let (w, h) = (640u32, 480u32);
        let buf = app.render_rgba32(w, h);

        assert_eq!(BANNER_DRAW_CALLS.load(Ordering::SeqCst), 3);
        assert_eq!(BANNER_MEASURE_CALLS.load(Ordering::SeqCst), 3);

        let taskbar_y = h - WINNT4_TASKBAR_HEIGHT as u32;
        let mut windows_silver = 0usize;
        let mut nt_white = 0usize;
        let mut workstation_light = 0usize;
        for y in (taskbar_y - 200)..(taskbar_y - 4) {
            for x in 4..(4 + WINNT4_START_BANNER_WIDTH as u32) {
                let px = px_at(&buf, w, x, y);
                if px == WINNT4_COLOR_3DFACE {
                    windows_silver += 1;
                } else if px == WINNT4_COLOR_CAPTION_TEXT {
                    nt_white += 1;
                } else if px == WINNT4_COLOR_3DLIGHT {
                    workstation_light += 1;
                }
            }
        }
        assert!(windows_silver > 20, "expected rotated host TrueType 'Windows ' pixels");
        assert!(nt_white > 10, "expected rotated host TrueType 'NT ' pixels");
        assert!(
            workstation_light > 20,
            "expected rotated host TrueType 'Workstation' pixels"
        );
    }
}

