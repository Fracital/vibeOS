//! Reassembled Windows 2000 Explorer (`explorer.exe`, 243472 bytes, x86, entry 0x8188).
//!
//! All 3 `RT_DIALOG` templates (28 controls), all 4 `RT_MENU` trees (res IDs 204, 205, 207, 209),
//! the `RT_ACCELERATOR` table (res ID 251, 11 entries), and all 43 `RT_STRING` entries are
//! embedded verbatim from the authentic Windows PE `.rsrc` section.
//!
//! Entry, window class, and dialog dispatch addresses verified via IDA Pro:
//! - `start` (`0x408188`) -> `wWinMain` (`0x4082E4`) -> `SHCreateDesktop` (`0x408FB4`) + `SHDesktopMessageLoop` (`0x40AB66`)
//! - `Shell_TrayWnd` registration (`0x409004`) -> `TrayWndProc` (`0x402C70`) -> `CTray::_HandleCommand` (`0x40788D`)
//! - `TrayNotifyWnd` registration (`0x4093E1`) -> `TrayNotifyWndProc` (`0x4035AE`)
//! - `TrayClockWClass` registration (`0x40948C`) -> `ClockWndProc` (`0x4028CD`)
//! - `MSTaskSwWClass` registration (`0x409E96`) -> `TaskSwWndProc` (`0x4015A8`)
//! - `_ExplorerFakeWindow` registration (`0x4108A5`)
//! - `IDD_TRAY_GENERAL` (6) `DlgProc` (`0x40CC33`, Apply `0x40CFAC`)
//! - `IDD_TRAY_ADVANCED` (9) `DlgProc` (`0x410205`)
//! - `IDD_FILE_NAME_WARNING` (20) `DlgProc` (`0x413872`)

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    TextStyle, WindowsFontSmoothingMode, draw_text_rgba32, install_font_smoothing_mode,
    measure_text_px,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "explorer.exe";
pub const PE_IMAGE_BYTES: usize = 243_472;
pub const PE_ENTRY_RVA: u32 = 0x8188;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;

// Authentic explorer.exe WM_COMMAND identifiers (CTray::_HandleCommand at 0x40788D, Menus 204/205/207/209, Accel 251).
pub const TRAYCMD_START_BUTTON: u32 = 304;
pub const TRAYCMD_START_HOTKEY: u32 = 305;
pub const TRAYCMD_START_POPUP: u32 = 306;
pub const TRAYCMD_GROUP_RESTORE: u32 = 310;
pub const TRAYCMD_GROUP_MINIMIZE: u32 = 311;
pub const TRAYCMD_GROUP_MAXIMIZE: u32 = 312;
pub const TRAYCMD_RUN: u32 = 401;
pub const TRAYCMD_LOGOFF: u32 = 402;
pub const TRAYCMD_CASCADE: u32 = 403;
pub const TRAYCMD_TILE_HORZ: u32 = 404;
pub const TRAYCMD_TILE_VERT: u32 = 405;
pub const TRAYCMD_SHOW_DESKTOP: u32 = 407;
pub const TRAYCMD_ADJUST_TIME: u32 = 408;
pub const TRAYCMD_EJECT_PC: u32 = 410;
pub const TRAYCMD_PRINT_NOTIFY: u32 = 411;
pub const TRAYCMD_PROPERTIES: u32 = 413;
pub const TRAYCMD_MINIMIZE_ALL: u32 = 415;
pub const TRAYCMD_UNDO_MINIMIZE_ALL: u32 = 416;
pub const TRAYCMD_OPEN_ACTIVE_PRINTERS: u32 = 418;
pub const TRAYCMD_MINIMIZE_ALL_HOTKEY: u32 = 419;
pub const TRAYCMD_TASKMAN: u32 = 420;
pub const TRAYCMD_DOCUMENTS: u32 = 501;
pub const TRAYCMD_HELP: u32 = 503;
pub const TRAYCMD_PROGRAMS: u32 = 504;
pub const TRAYCMD_CONTROLS: u32 = 505;
pub const TRAYCMD_SHUTDOWN: u32 = 506;
pub const TRAYCMD_FAVORITES: u32 = 507;
pub const TRAYCMD_SETTINGS: u32 = 508;
pub const TRAYCMD_PRINTERS: u32 = 510;
pub const TRAYCMD_SEARCH_SUBMENU: u32 = 520;
pub const TRAYCMD_SEARCH_EXT_FIRST: u32 = 521;
pub const TRAYCMD_SEARCH_EXT_LAST: u32 = 550;
pub const TRAYCMD_SYNCHRONIZE: u32 = 553;
pub const TRAYCMD_NETWORK_CONNECTIONS: u32 = 557;
pub const TRAYCMD_WINSECURITY: u32 = 5001;
pub const TRAYCMD_CYCLE_FOCUS: u32 = 41008;
pub const TRAYCMD_REFRESH: u32 = 41061;
pub const TRAYCMD_FIND_FILES: u32 = 41093;
pub const TRAYCMD_FIND_COMPUTER: u32 = 41094;
pub const TRAYCMD_GROUP_CLOSE: u32 = 48913;

// Dialog resource IDs.
pub const IDD_TRAY_GENERAL: u32 = 6;
pub const IDD_TRAY_ADVANCED: u32 = 9;
pub const IDD_FILE_NAME_WARNING: u32 = 20;

// Dialog 6 (General) control IDs.
pub const IDC_TRAY_PREVIEW_FRAME: u32 = 1111;
pub const IDC_TRAY_PREVIEW_START: u32 = 1112;
pub const IDC_TRAY_PREVIEW_BAR: u32 = 1113;
pub const IDC_TRAY_PREVIEW_CLOCK: u32 = 1114;
pub const IDC_TRAY_PREVIEW_AUTOHIDE: u32 = 1115;
pub const IDC_TRAYOPTONTOP: u32 = 1101;
pub const IDC_TRAYOPTAUTOHIDE: u32 = 1102;
pub const IDC_TRAYOPTSHOWCLOCK: u32 = 1103;
pub const IDC_TRAYOPTSMALLICONS: u32 = 1130;
pub const IDC_INTELLIMENUS: u32 = 1500;

// Dialog 9 (Advanced) control IDs.
pub const IDC_STARTMENU_GROUP: u32 = 300;
pub const IDC_STARTMENU_TREE: u32 = 1123;
pub const IDC_RESORT: u32 = 1124;
pub const IDC_KILLDOCUMENTS: u32 = 1125;
pub const IDC_ADDPROGRAM: u32 = 1126;
pub const IDC_DELPROGRAM: u32 = 1127;
pub const IDC_EXPLORE: u32 = 1128;

// Dialog 20 (File Name Warning) control IDs.
pub const IDIGNORE: u32 = 5;
pub const IDC_RENAME: u32 = 1006;
pub const IDC_WARNING_TEXT: u32 = 1007;
pub const IDC_SKIP_FILENAME_CHECK: u32 = 4610;

// Tray state flags matching dword_41B03C and dword_41B0F8 in explorer.exe.
pub const TRAY_FLAG_ALWAYS_ON_TOP: u32 = 0x0000_0001;
pub const TRAY_FLAG_SMALL_ICONS: u32 = 0x0000_0002;
pub const TRAY_FLAG_HIDE_CLOCK: u32 = 0x0000_1000;
pub const TRAY_FLAG_USE_HTML_HELP: u32 = 0x0020_0000;
pub const TRAY_FLAG_MINIMIZED_ALL: u32 = 0x0200_0000;
pub const ABS_AUTOHIDE: u32 = 0x0000_0001;

// TrayNotifyWnd private messages (sub_4035AE).
pub const TNM_HIDECLOCK: u32 = 0x0402;
pub const TNM_ASYNCINFOTIP: u32 = 0x0403;

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
const WS_EX_STATICEDGE: u32 = 0x0002_0000;

pub const DLG_TRAY_GENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1111,
        class_name: "STATIC",
        text: "",
        style: 0x5400100E,
        ex_style: 0x00000000,
        x: 14,
        y: 14,
        cx: 183,
        cy: 82,
    },
    RecompControlSpec {
        id: 1112,
        class_name: "STATIC",
        text: "",
        style: 0x5400000E,
        ex_style: 0x00000000,
        x: 16,
        y: 15,
        cx: 50,
        cy: 60,
    },
    RecompControlSpec {
        id: 1113,
        class_name: "STATIC",
        text: "",
        style: 0x5400000E,
        ex_style: 0x00000000,
        x: 16,
        y: 76,
        cx: 183,
        cy: 20,
    },
    RecompControlSpec {
        id: 1115,
        class_name: "STATIC",
        text: "",
        style: 0x5400000E,
        ex_style: 0x00000000,
        x: 16,
        y: 76,
        cx: 183,
        cy: 20,
    },
    RecompControlSpec {
        id: 1114,
        class_name: "STATIC",
        text: "",
        style: 0x5400000E,
        ex_style: 0x00000000,
        x: 156,
        y: 76,
        cx: 41,
        cy: 3,
    },
    RecompControlSpec {
        id: 1101,
        class_name: "BUTTON",
        text: "Always on &top",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 107,
        cx: 122,
        cy: 10,
    },
    RecompControlSpec {
        id: 1102,
        class_name: "BUTTON",
        text: "A&uto hide",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 123,
        cx: 122,
        cy: 10,
    },
    RecompControlSpec {
        id: 1130,
        class_name: "BUTTON",
        text: "Show &small icons in Start menu",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 138,
        cx: 122,
        cy: 10,
    },
    RecompControlSpec {
        id: 1103,
        class_name: "BUTTON",
        text: "Show &clock",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 153,
        cx: 122,
        cy: 10,
    },
    RecompControlSpec {
        id: 1500,
        class_name: "BUTTON",
        text: "Use &Personalized Menus",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 168,
        cx: 180,
        cy: 10,
    },
];

pub const DLG_TRAY_GENERAL: RecompDialogSpec = RecompDialogSpec {
    res_id: 6,
    title: "General",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800CC,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 212,
    cy: 188,
    controls: DLG_TRAY_GENERAL_CONTROLS,
};

pub const DLG_TRAY_ADVANCED_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 300,
        class_name: "BUTTON",
        text: "Customize Start menu",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 8,
        y: 7,
        cx: 197,
        cy: 115,
    },
    RecompControlSpec {
        id: 650,
        class_name: "STATIC",
        text: "#107",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 19,
        y: 17,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 651,
        class_name: "STATIC",
        text: "You can customize your Start menu by adding or removing items from it.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 48,
        y: 17,
        cx: 79,
        cy: 48,
    },
    RecompControlSpec {
        id: 1126,
        class_name: "BUTTON",
        text: "A&dd...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 144,
        y: 18,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1127,
        class_name: "BUTTON",
        text: "&Remove...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 144,
        y: 33,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1128,
        class_name: "BUTTON",
        text: "Ad&vanced...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 144,
        y: 49,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1124,
        class_name: "BUTTON",
        text: "Re-&sort",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 144,
        y: 65,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 652,
        class_name: "STATIC",
        text: "#108",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 20,
        y: 83,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 653,
        class_name: "STATIC",
        text: "To remove records of recently accessed documents, programs, and Web sites,  click Clear.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 49,
        y: 83,
        cx: 90,
        cy: 33,
    },
    RecompControlSpec {
        id: 1125,
        class_name: "BUTTON",
        text: "&Clear",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 144,
        y: 102,
        cx: 53,
        cy: 14,
    },
    RecompControlSpec {
        id: 1132,
        class_name: "STATIC",
        text: "Start Menu Se&ttings",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 126,
        cx: 81,
        cy: 8,
    },
    RecompControlSpec {
        id: 1123,
        class_name: "SysTreeView32",
        text: "StartMenuSe&ttings",
        style: 0x50810001,
        ex_style: 0x00000200,
        x: 7,
        y: 136,
        cx: 198,
        cy: 45,
    },
];

pub const DLG_TRAY_ADVANCED: RecompDialogSpec = RecompDialogSpec {
    res_id: 9,
    title: "Advanced",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800CC,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 212,
    cy: 188,
    controls: DLG_TRAY_ADVANCED_CONTROLS,
};

pub const DLG_FILE_NAME_WARNING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 5,
        class_name: "BUTTON",
        text: "&Ignore",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 215,
        y: 60,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "BUTTON",
        text: "&Rename",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 159,
        y: 60,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 7,
        y: 51,
        cx: 258,
        cy: 1,
    },
    RecompControlSpec {
        id: 4610,
        class_name: "BUTTON",
        text: "&Don't perform this check at startup",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 7,
        y: 62,
        cx: 139,
        cy: 10,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "#110",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 21,
        cy: 20,
    },
    RecompControlSpec {
        id: 1007,
        class_name: "STATIC",
        text: "There is a file or folder on your computer called \"%s\" which could cause certain applications to not function correctly.  Renaming it to \"%s\" would solve this problem.  Would you like to rename it now?",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 34,
        y: 7,
        cx: 224,
        cy: 37,
    },
];

pub const DLG_FILE_NAME_WARNING: RecompDialogSpec = RecompDialogSpec {
    res_id: 20,
    title: "File Name Warning",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C808C8,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 272,
    cy: 81,
    controls: DLG_FILE_NAME_WARNING_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_TRAY_GENERAL,
    &DLG_TRAY_ADVANCED,
    &DLG_FILE_NAME_WARNING,
];

pub const MENU_START: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem {
                id: 4294967295,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 504,
                flags: 0x0000,
                text: "&Programs",
                children: &[
                    RecompMenuItem {
                        id: 513,
                        flags: 0x0003,
                        text: "(Empty)    ",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 507,
                flags: 0x0000,
                text: "F&avorites",
                children: &[
                    RecompMenuItem {
                        id: 4294967295,
                        flags: 0x0003,
                        text: "(Empty)    ",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 501,
                flags: 0x0000,
                text: "&Documents",
                children: &[
                    RecompMenuItem {
                        id: 514,
                        flags: 0x0003,
                        text: "(Empty)    ",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 508,
                flags: 0x0000,
                text: "&Settings",
                children: &[
                    RecompMenuItem {
                        id: 505,
                        flags: 0x0000,
                        text: "&Control Panel",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 4294967295,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 5001,
                        flags: 0x0000,
                        text: "&Windows Security...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 557,
                        flags: 0x0000,
                        text: "&Network and Dial-up Connections",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 510,
                        flags: 0x0000,
                        text: "&Printers",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 413,
                        flags: 0x0000,
                        text: "&Taskbar && Start Menu...",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 520,
                flags: 0x0000,
                text: "Sear&ch",
                children: &[
                    RecompMenuItem {
                        id: 4294967295,
                        flags: 0x0800,
                        text: "",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 503,
                flags: 0x0000,
                text: "&Help",
                children: &[],
            },
            RecompMenuItem {
                id: 401,
                flags: 0x0000,
                text: "&Run...",
                children: &[],
            },
            RecompMenuItem {
                id: 450,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 553,
                flags: 0x0000,
                text: "S&ynchronize",
                children: &[],
            },
            RecompMenuItem {
                id: 402,
                flags: 0x0000,
                text: "&Log Off %s...",
                children: &[],
            },
            RecompMenuItem {
                id: 410,
                flags: 0x0000,
                text: "&Eject PC",
                children: &[],
            },
            RecompMenuItem {
                id: 506,
                flags: 0x0000,
                text: "Sh&ut Down...",
                children: &[],
            },
        ],
    },
];

pub const MENU_TASKBAR_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "",
        children: &[
            RecompMenuItem {
                id: 408,
                flags: 0x0000,
                text: "&Adjust Date/Time",
                children: &[],
            },
            RecompMenuItem {
                id: 403,
                flags: 0x0000,
                text: "Ca&scade Windows",
                children: &[],
            },
            RecompMenuItem {
                id: 404,
                flags: 0x0000,
                text: "Tile Windows &Horizontally",
                children: &[],
            },
            RecompMenuItem {
                id: 405,
                flags: 0x0000,
                text: "Tile Windows V&ertically",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 415,
                flags: 0x0000,
                text: "&Minimize All Windows",
                children: &[],
            },
            RecompMenuItem {
                id: 416,
                flags: 0x0000,
                text: "&Undo",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 420,
                flags: 0x0000,
                text: "Tas&k Manager...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 413,
                flags: 0x0080,
                text: "P&roperties",
                children: &[],
            },
        ],
    },
];

pub const MENU_PRINTER_TRAY: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "",
        children: &[
            RecompMenuItem {
                id: 418,
                flags: 0x0080,
                text: "Open Active &Printers",
                children: &[],
            },
        ],
    },
];

pub const MENU_TASKBAR_GROUP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 4294967295,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem {
                id: 403,
                flags: 0x0000,
                text: "C&ascade",
                children: &[],
            },
            RecompMenuItem {
                id: 404,
                flags: 0x0000,
                text: "Tile &Horizontally",
                children: &[],
            },
            RecompMenuItem {
                id: 405,
                flags: 0x0000,
                text: "Tile &Vertically",
                children: &[],
            },
            RecompMenuItem {
                id: 4294967295,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 310,
                flags: 0x0003,
                text: "&Restore",
                children: &[],
            },
            RecompMenuItem {
                id: 311,
                flags: 0x0003,
                text: "Mi&nimize",
                children: &[],
            },
            RecompMenuItem {
                id: 312,
                flags: 0x0003,
                text: "Ma&ximize",
                children: &[],
            },
            RecompMenuItem {
                id: 4294967295,
                flags: 0x0800,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 48913,
                flags: 0x0003,
                text: "&Close",
                children: &[],
            },
        ],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (204, MENU_START),
    (205, MENU_TASKBAR_CONTEXT),
    (207, MENU_PRINTER_TRAY),
    (209, MENU_TASKBAR_GROUP),
];

pub const ACCEL_MAIN_RES_ID: u32 = 251;
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x0010, key: 0x0073, cmd: 305 },
    RecompAccel { virt: 0x0003, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0007, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x000B, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x000F, key: 0x0009, cmd: 41008 },
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: 41061 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 41008 },
    RecompAccel { virt: 0x0013, key: 0x000D, cmd: 413 },
    RecompAccel { virt: 0x000B, key: 0x005A, cmd: 416 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 41093 },
    RecompAccel { virt: 0x0093, key: 0x004D, cmd: 419 },
];

pub const STRING_TABLE: &[(u32, &str)] = &[
    (509, "Windows Explorer"),
    (513, "Windows"),
    (515, "Could not load or run '%1' specified in the registry. Make sure the file exists on your computer or remove the reference to it in the registry."),
    (516, "%1!ld! document(s) pending for %2"),
    (517, "%s (error)"),
    (518, "Taskbar"),
    (524, "Desktop"),
    (527, "Unable to run this command."),
    (529, "There is not enough memory to complete this operation."),
    (530, "Unable to run command.\nThe folder '%1' has been removed."),
    (531, "My Computer or Windows Explorer has not been properly initialized yet. Try again later."),
    (533, "Click here to begin"),
    (534, "&Undo %s"),
    (535, "Cascade"),
    (536, "Tile"),
    (537, "Minimize All"),
    (538, "Windows is running in safe mode.\n\nThis special diagnostic mode of Windows enables you to fix the problem that is keeping you from starting Windows normally."),
    (539, " The problem could be caused by your network or hardware settings. Make sure these settings are correct in Control Panel, and then try starting Windows again."),
    (540, " For more information, see the Troubleshooting section in Help. While in safe mode, some of your devices may not be available."),
    (578, "Start"),
    (579, "There was an internal error and one of the windows you were using has been closed."),
    (580, "Restrictions"),
    (581, "This operation has been cancelled due to restrictions in effect on this computer. Please contact your system administrator."),
    (603, "The application is either too busy or unable to respond to your request to close."),
    (604, "Forcing it to close may cause that application to lose data.  Do you want to force it to close?"),
    (651, "The object that '%1'\nrefers to has been removed or is inaccessible."),
    (701, "Windows was unable to change the display settings for the new configuration.  Return the computer to the previous state, shut down Windows, and restart the computer in the desired configuration."),
    (702, "There may be a problem with your display settings if you continue. To safely change to a new configuration, you should shut down Windows and restart the computer in the desired configuration. Do you want to continue anyway?"),
    (705, "A toolbar is already hidden on this side of your screen.\nYou can have only one auto-hide toolbar per side."),
    (711, "You cannot drag an item onto a button on the taskbar.\n\nHowever, if you do this without releasing the mouse button, the window will open and you can then drag the item into the window."),
    (716, " (Common)"),
    (717, "This pre-release version of \"Internet Explorer 4.0\" Desktop/Explorer has expired. Please update to the latest release of \"Internet Explorer 4.0\" from WWW.MICROSOFT.COM"),
    (718, "O&pen All Users"),
    (719, "E&xplore All Users"),
    (722, "Run"),
    (730, "&Log Off..."),
    (732, "hh.exe>%systemroot%\\help\\windows.chm"),
    (733, "Show Desktop"),
    (734, "\\Microsoft\\Internet Explorer\\Quick Launch"),
    (735, "\\Show Desktop.scf"),
    (800, "Click on the Start Button"),
    (801, "You can access all your programs, documents, and settings from the Start Menu. Click on the Start button to begin."),
    (810, "Taskbar and Start Menu"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRING_TABLE
        .iter()
        .find(|(sid, _)| *sid == id)
        .map(|(_, s)| *s)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayFocusRegion {
    StartButton,
    TaskBand,
    TrayNotify,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayUndoAction {
    Cascade,
    Tile,
    MinimizeAll,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellRestrictions {
    pub no_run: bool,
    pub no_set_taskbar: bool,
    pub no_find: bool,
    pub no_tray_context_menu: bool,
    pub no_intelli_menus: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExplorerAction {
    OpenStartMenu,
    CloseStartMenu,
    OpenRunDialog,
    OpenLogOffDialog,
    CascadeWindows,
    TileWindowsHorizontal,
    TileWindowsVertical,
    ShowDesktop,
    RunControlPanel(&'static str),
    EjectPc,
    OpenPrintNotify,
    MinimizeAllWindows,
    UndoWindowArrange(TrayUndoAction),
    OpenActivePrinters,
    LaunchProcess(&'static str),
    OpenHelp(&'static str),
    OpenShellFolder(u32),
    OpenShutDownDialog,
    OpenSearchExtension(u16),
    Synchronize,
    OpenNetworkConnections,
    OpenWindowsSecurity,
    RefreshTray,
    FindFiles,
    FindComputer,
    GroupWindowCommand(u32),
    StartMenuAddWizard,
    StartMenuRemoveWizard,
    ExploreStartMenuFolder,
    ResortStartMenu,
    ClearRecentDocuments,
    RenameFile { from: String, to: String },
    BroadcastSettingChange,
}

/// Authentic Windows 2000 "Windows Standard" color palette (RGBA32).
pub struct Win2kPalette;

impl Win2kPalette {
    pub const DESKTOP_BG: [u8; 4] = [0x3A, 0x6E, 0xA5, 0xFF];
    pub const BTN_FACE: [u8; 4] = [0xD4, 0xD0, 0xC8, 0xFF];
    pub const BTN_HIGHLIGHT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    pub const BTN_LIGHT: [u8; 4] = [0xE6, 0xE3, 0xDC, 0xFF];
    pub const BTN_SHADOW: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
    pub const BTN_DARK_SHADOW: [u8; 4] = [0x40, 0x40, 0x40, 0xFF];
    pub const WINDOW_BG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    pub const WINDOW_TEXT: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
    pub const GRAY_TEXT: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
    pub const TITLEBAR_ACTIVE_LEFT: [u8; 4] = [0x0A, 0x24, 0x6A, 0xFF];
    pub const TITLEBAR_ACTIVE_RIGHT: [u8; 4] = [0xA6, 0xCA, 0xF0, 0xFF];
    pub const TITLEBAR_INACTIVE_LEFT: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
    pub const TITLEBAR_INACTIVE_RIGHT: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
    pub const CAPTION_TEXT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    pub const INACTIVE_CAPTION_TEXT: [u8; 4] = [0xD4, 0xD0, 0xC8, 0xFF];
    pub const HIGHLIGHT_BG: [u8; 4] = [0x0A, 0x24, 0x6A, 0xFF];
    pub const HIGHLIGHT_TEXT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    pub const FLAG_RED: [u8; 4] = [0xFF, 0x00, 0x00, 0xFF];
    pub const FLAG_GREEN: [u8; 4] = [0x00, 0xA8, 0x00, 0xFF];
    pub const FLAG_BLUE: [u8; 4] = [0x00, 0x66, 0xCC, 0xFF];
    pub const FLAG_YELLOW: [u8; 4] = [0xFF, 0xCC, 0x00, 0xFF];
    pub const FOLDER_FILL: [u8; 4] = [0xF2, 0xC9, 0x4C, 0xFF];
    pub const FOLDER_SHADE: [u8; 4] = [0xD9, 0xA7, 0x26, 0xFF];
    pub const FOLDER_OUTLINE: [u8; 4] = [0x8C, 0x6A, 0x11, 0xFF];
    pub const IE_BLUE: [u8; 4] = [0x1C, 0x6D, 0xD0, 0xFF];
    pub const IE_GOLD: [u8; 4] = [0xFF, 0xD2, 0x3F, 0xFF];
    pub const DESK_PAD: [u8; 4] = [0xF5, 0xF2, 0xE8, 0xFF];
    pub const DESK_GREEN: [u8; 4] = [0x2E, 0x7D, 0x32, 0xFF];
    pub const MAIL_BLUE: [u8; 4] = [0x2B, 0x6C, 0xB0, 0xFF];
    pub const WARN_YELLOW: [u8; 4] = [0xFF, 0xCC, 0x00, 0xFF];
}

pub const WIN2K_TASKBAR_HEIGHT: i32 = 28;
pub const WIN2K_TITLEBAR_HEIGHT: i32 = 18;
pub const WIN2K_MENUBAR_HEIGHT: i32 = 19;
pub const WIN2K_TOOLBAR_HEIGHT: i32 = 26;
pub const WIN2K_ADDRESSBAR_HEIGHT: i32 = 22;
pub const WIN2K_STATUSBAR_HEIGHT: i32 = 20;
pub const WIN2K_START_BANNER_WIDTH: i32 = 21;
pub const WIN2K_QUICK_LAUNCH_ICON_COUNT: usize = 3;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win2kExplorerEntry {
    pub name: String,
    pub size: String,
    pub kind: String,
    pub is_folder: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win2kExplorerChrome {
    pub title: String,
    pub address: String,
    pub active: bool,
    pub status_text: String,
    pub selected_index: usize,
    pub quick_launch_hovered: Option<usize>,
    pub entries: Vec<Win2kExplorerEntry>,
}

impl Default for Win2kExplorerChrome {
    fn default() -> Self {
        Self {
            title: "WINNT".to_string(),
            address: r"C:\WINNT".to_string(),
            active: true,
            status_text: "4 object(s)".to_string(),
            selected_index: 0,
            quick_launch_hovered: None,
            entries: vec![
                Win2kExplorerEntry {
                    name: "System32".to_string(),
                    size: String::new(),
                    kind: "File Folder".to_string(),
                    is_folder: true,
                },
                Win2kExplorerEntry {
                    name: "explorer.exe".to_string(),
                    size: "238 KB".to_string(),
                    kind: "Application".to_string(),
                    is_folder: false,
                },
                Win2kExplorerEntry {
                    name: "notepad.exe".to_string(),
                    size: "50 KB".to_string(),
                    kind: "Application".to_string(),
                    is_folder: false,
                },
                Win2kExplorerEntry {
                    name: "win.ini".to_string(),
                    size: "1 KB".to_string(),
                    kind: "Configuration Settings".to_string(),
                    is_folder: false,
                },
            ],
        }
    }
}

/// Live Windows 2000 `explorer.exe` shell state machine reassembled from
/// `TrayWndProc` (`0x402C70`), `CTray::_HandleCommand` (`0x40788D`),
/// `TrayNotifyWndProc` (`0x4035AE`), and the 3 `DlgProc`s (`0x40CC33`, `0x410205`, `0x413872`).
#[derive(Clone, Debug)]
pub struct Win2kExplorerRecomp {
    pub shell_tray_hwnd: RecompHwnd,
    pub start_button_hwnd: RecompHwnd,
    pub task_switch_hwnd: RecompHwnd,
    pub tray_notify_hwnd: RecompHwnd,
    pub tray_clock_hwnd: RecompHwnd,
    pub tray_flags: u32,
    pub autohide_flags: u32,
    pub personalized_menus: bool,
    pub start_menu_open: bool,
    pub focus_region: TrayFocusRegion,
    pub last_undo_action: Option<TrayUndoAction>,
    pub recent_documents: Vec<String>,
    pub start_menu_sorted: bool,
    pub restrictions: ShellRestrictions,
    pub active_dialog: Option<RecompDialogTree>,
    pub warning_paths: Option<(String, String)>,
    pub skip_filename_check: bool,
    pub last_dialog_result: Option<u32>,
    pub pending_actions: Vec<ExplorerAction>,
    pub chrome: Win2kExplorerChrome,
    next_dialog_hwnd: u32,
}

impl Default for Win2kExplorerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win2kExplorerRecomp {
    pub fn new() -> Self {
        let start_label = load_string(578).unwrap_or("Start");
        Self {
            shell_tray_hwnd: RecompHwnd {
                hwnd: 0x0001_0001,
                control_id: 0,
                class_name: "Shell_TrayWnd",
                text: String::new(),
                style: WS_POPUP | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                ex_style: WS_EX_TOOLWINDOW,
                rect: PxRect {
                    x: 0,
                    y: 572,
                    w: 800,
                    h: 28,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            start_button_hwnd: RecompHwnd {
                hwnd: 0x0001_0002,
                control_id: TRAYCMD_START_BUTTON,
                class_name: "Button",
                text: start_label.to_string(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect {
                    x: 2,
                    y: 2,
                    w: 54,
                    h: 22,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            task_switch_hwnd: RecompHwnd {
                hwnd: 0x0001_0003,
                control_id: 0,
                class_name: "MSTaskSwWClass",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                ex_style: 0,
                rect: PxRect {
                    x: 60,
                    y: 2,
                    w: 660,
                    h: 22,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            tray_notify_hwnd: RecompHwnd {
                hwnd: 0x0001_0004,
                control_id: 0,
                class_name: "TrayNotifyWnd",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                ex_style: WS_EX_STATICEDGE,
                rect: PxRect {
                    x: 724,
                    y: 2,
                    w: 74,
                    h: 22,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            tray_clock_hwnd: RecompHwnd {
                hwnd: 0x0001_0005,
                control_id: 0,
                class_name: "TrayClockWClass",
                text: "12:00 PM".to_string(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect {
                    x: 10,
                    y: 2,
                    w: 58,
                    h: 18,
                },
                visible: true,
                enabled: true,
                checked: false,
            },
            tray_flags: TRAY_FLAG_ALWAYS_ON_TOP | TRAY_FLAG_USE_HTML_HELP,
            autohide_flags: 0,
            personalized_menus: true,
            start_menu_open: false,
            focus_region: TrayFocusRegion::TaskBand,
            last_undo_action: None,
            recent_documents: vec!["ReadMe.txt".to_string()],
            start_menu_sorted: false,
            restrictions: ShellRestrictions::default(),
            active_dialog: None,
            warning_paths: None,
            skip_filename_check: false,
            last_dialog_result: None,
            pending_actions: Vec::new(),
            chrome: Win2kExplorerChrome::default(),
            next_dialog_hwnd: 0x0002_0000,
        }
    }

    pub fn always_on_top(&self) -> bool {
        (self.tray_flags & TRAY_FLAG_ALWAYS_ON_TOP) != 0
    }

    pub fn auto_hide(&self) -> bool {
        (self.autohide_flags & ABS_AUTOHIDE) != 0
    }

    pub fn small_start_icons(&self) -> bool {
        (self.tray_flags & TRAY_FLAG_SMALL_ICONS) != 0
    }

    pub fn show_clock(&self) -> bool {
        (self.tray_flags & TRAY_FLAG_HIDE_CLOCK) == 0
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

    /// Instantiates a dialog from `ALL_DIALOGS` in exact `DLGTEMPLATE` HWND order
    /// and executes its authentic `WM_INITDIALOG` setup.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);

        match res_id {
            IDD_TRAY_GENERAL => {
                // Mirrors sub_40CC33 WM_INITDIALOG (0x40CCAC..0x40CD37).
                let on_top = self.always_on_top();
                let auto_hide = self.auto_hide();
                let small_icons = self.small_start_icons();
                let show_clock = self.show_clock();
                let intelli = self.personalized_menus;
                let restrict_intelli = self.restrictions.no_intelli_menus;
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_TRAYOPTONTOP => c.checked = on_top,
                        IDC_TRAYOPTAUTOHIDE => c.checked = auto_hide,
                        IDC_TRAYOPTSMALLICONS => c.checked = small_icons,
                        IDC_TRAYOPTSHOWCLOCK => c.checked = show_clock,
                        IDC_INTELLIMENUS => {
                            if restrict_intelli {
                                c.visible = false;
                            } else {
                                c.checked = intelli;
                            }
                        }
                        _ => {}
                    }
                }
            }
            IDD_TRAY_ADVANCED => {
                // Mirrors sub_410205 / sub_41015A WM_INITDIALOG.
                let has_recent = !self.recent_documents.is_empty();
                for c in &mut tree.children {
                    if c.control_id == IDC_KILLDOCUMENTS {
                        c.enabled = has_recent;
                    }
                }
            }
            IDD_FILE_NAME_WARNING => {
                // Mirrors sub_413872 WM_INITDIALOG (0x4138D8..0x413935).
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

    /// Opens Dialog 20 (`File Name Warning`) with the conflicting and suggested paths.
    pub fn open_filename_warning(
        &mut self,
        existing_path: &str,
        suggested_path: &str,
    ) -> &RecompDialogTree {
        self.warning_paths = Some((existing_path.to_string(), suggested_path.to_string()));
        self.open_dialog(IDD_FILE_NAME_WARNING)
            .expect("IDD_FILE_NAME_WARNING is embedded")
    }

    /// Translates a keyboard event against `ACCEL_MAIN` (res ID 251).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    /// Dispatches `TrayNotifyWnd` private messages (`sub_4035AE`).
    pub fn tray_notify_message(&mut self, msg: u32, lparam: u32) -> bool {
        match msg {
            TNM_HIDECLOCK => {
                self.tray_clock_hwnd.visible = lparam == 0;
                true
            }
            TNM_ASYNCINFOTIP => true,
            _ => false,
        }
    }

    /// Reassembled `CTray::_HandleCommand` (`0x40788D`) plus Menu 204/205/207/209 dispatch.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            TRAYCMD_START_BUTTON | TRAYCMD_START_HOTKEY => {
                // 0x130 posts 0x132; 0x131 focuses tray and toggles start button state.
                self.start_button_hwnd.checked = !self.start_menu_open;
                self.wm_command(TRAYCMD_START_POPUP)
            }
            TRAYCMD_START_POPUP => {
                self.start_menu_open = !self.start_menu_open;
                self.start_button_hwnd.checked = self.start_menu_open;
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
            TRAYCMD_LOGOFF => {
                self.pending_actions.push(ExplorerAction::OpenLogOffDialog);
                true
            }
            TRAYCMD_CASCADE => {
                self.tray_flags &= !TRAY_FLAG_MINIMIZED_ALL;
                self.last_undo_action = Some(TrayUndoAction::Cascade);
                self.pending_actions.push(ExplorerAction::CascadeWindows);
                true
            }
            TRAYCMD_TILE_HORZ => {
                self.tray_flags &= !TRAY_FLAG_MINIMIZED_ALL;
                self.last_undo_action = Some(TrayUndoAction::Tile);
                self.pending_actions
                    .push(ExplorerAction::TileWindowsHorizontal);
                true
            }
            TRAYCMD_TILE_VERT => {
                self.tray_flags &= !TRAY_FLAG_MINIMIZED_ALL;
                self.last_undo_action = Some(TrayUndoAction::Tile);
                self.pending_actions
                    .push(ExplorerAction::TileWindowsVertical);
                true
            }
            TRAYCMD_SHOW_DESKTOP => {
                self.pending_actions.push(ExplorerAction::ShowDesktop);
                true
            }
            TRAYCMD_ADJUST_TIME => {
                self.pending_actions
                    .push(ExplorerAction::RunControlPanel("timedate.cpl"));
                true
            }
            TRAYCMD_EJECT_PC => {
                self.pending_actions.push(ExplorerAction::EjectPc);
                true
            }
            TRAYCMD_PRINT_NOTIFY => {
                self.pending_actions.push(ExplorerAction::OpenPrintNotify);
                true
            }
            TRAYCMD_PROPERTIES => {
                if self.restrictions.no_set_taskbar {
                    return false;
                }
                self.open_dialog(IDD_TRAY_GENERAL).is_some()
            }
            TRAYCMD_MINIMIZE_ALL | TRAYCMD_MINIMIZE_ALL_HOTKEY => {
                self.tray_flags |= TRAY_FLAG_MINIMIZED_ALL;
                self.last_undo_action = Some(TrayUndoAction::MinimizeAll);
                self.pending_actions
                    .push(ExplorerAction::MinimizeAllWindows);
                true
            }
            TRAYCMD_UNDO_MINIMIZE_ALL => {
                if let Some(undo) = self.last_undo_action.take() {
                    self.tray_flags &= !TRAY_FLAG_MINIMIZED_ALL;
                    self.pending_actions
                        .push(ExplorerAction::UndoWindowArrange(undo));
                    true
                } else {
                    false
                }
            }
            TRAYCMD_OPEN_ACTIVE_PRINTERS => {
                self.pending_actions
                    .push(ExplorerAction::OpenActivePrinters);
                true
            }
            TRAYCMD_TASKMAN => {
                // Mirrors sub_414761 -> CreateProcessW("taskmgr.exe").
                self.pending_actions
                    .push(ExplorerAction::LaunchProcess("taskmgr.exe"));
                true
            }
            TRAYCMD_HELP => {
                let target = if (self.tray_flags & TRAY_FLAG_USE_HTML_HELP) != 0 {
                    load_string(732).unwrap_or(r"hh.exe>%systemroot%\help\windows.chm")
                } else {
                    "windows.hlp"
                };
                self.pending_actions.push(ExplorerAction::OpenHelp(target));
                true
            }
            TRAYCMD_CONTROLS => {
                // CSIDL_CONTROLS = 3 (sub_4140CC).
                self.pending_actions.push(ExplorerAction::OpenShellFolder(3));
                true
            }
            TRAYCMD_PRINTERS => {
                // CSIDL_PRINTERS = 4 (sub_4140CC).
                self.pending_actions.push(ExplorerAction::OpenShellFolder(4));
                true
            }
            TRAYCMD_SHUTDOWN => {
                self.pending_actions
                    .push(ExplorerAction::OpenShutDownDialog);
                true
            }
            TRAYCMD_SYNCHRONIZE => {
                self.pending_actions.push(ExplorerAction::Synchronize);
                true
            }
            TRAYCMD_NETWORK_CONNECTIONS => {
                self.pending_actions
                    .push(ExplorerAction::OpenNetworkConnections);
                true
            }
            TRAYCMD_WINSECURITY => {
                self.pending_actions
                    .push(ExplorerAction::OpenWindowsSecurity);
                true
            }
            TRAYCMD_CYCLE_FOCUS => {
                self.focus_region = match self.focus_region {
                    TrayFocusRegion::StartButton => TrayFocusRegion::TaskBand,
                    TrayFocusRegion::TaskBand => TrayFocusRegion::TrayNotify,
                    TrayFocusRegion::TrayNotify => TrayFocusRegion::StartButton,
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
                self.pending_actions.push(ExplorerAction::FindFiles);
                true
            }
            TRAYCMD_FIND_COMPUTER => {
                if self.restrictions.no_find {
                    return false;
                }
                self.pending_actions.push(ExplorerAction::FindComputer);
                true
            }
            TRAYCMD_GROUP_RESTORE
            | TRAYCMD_GROUP_MINIMIZE
            | TRAYCMD_GROUP_MAXIMIZE
            | TRAYCMD_GROUP_CLOSE => {
                self.pending_actions
                    .push(ExplorerAction::GroupWindowCommand(cmd_id));
                true
            }
            TRAYCMD_SEARCH_EXT_FIRST..=TRAYCMD_SEARCH_EXT_LAST => {
                if self.restrictions.no_find {
                    return false;
                }
                let index = (cmd_id - TRAYCMD_SEARCH_EXT_FIRST) as u16;
                self.pending_actions
                    .push(ExplorerAction::OpenSearchExtension(index));
                true
            }
            _ => false,
        }
    }

    /// Toggles a checkbox inside Dialog 6 (`General`, `sub_40CC33` WM_COMMAND).
    pub fn dialog_general_command(&mut self, control_id: u32) -> bool {
        let Some(dlg) = self.active_dialog.as_mut() else {
            return false;
        };
        if dlg.dialog_res_id != IDD_TRAY_GENERAL {
            return false;
        }
        match control_id {
            IDC_TRAYOPTONTOP
            | IDC_TRAYOPTAUTOHIDE
            | IDC_TRAYOPTSMALLICONS
            | IDC_TRAYOPTSHOWCLOCK
            | IDC_INTELLIMENUS => {
                if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id) {
                    if c.visible && c.enabled {
                        c.checked = !c.checked;
                        return true;
                    }
                }
                false
            }
            _ => false,
        }
    }

    /// Applies Dialog 6 (`General`, `PSN_APPLY` -> `sub_40CFAC`) to the taskbar state.
    pub fn apply_general_dialog(&mut self) -> bool {
        let (on_top, auto_hide, show_clock, small_icons, intelli) = {
            let Some(dlg) = self.active_dialog.as_ref() else {
                return false;
            };
            if dlg.dialog_res_id != IDD_TRAY_GENERAL {
                return false;
            }
            let is_checked = |id: u32| -> bool {
                dlg.children
                    .iter()
                    .find(|c| c.control_id == id)
                    .map(|c| c.checked)
                    .unwrap_or(false)
            };
            (
                is_checked(IDC_TRAYOPTONTOP),
                is_checked(IDC_TRAYOPTAUTOHIDE),
                is_checked(IDC_TRAYOPTSHOWCLOCK),
                is_checked(IDC_TRAYOPTSMALLICONS),
                is_checked(IDC_INTELLIMENUS),
            )
        };

        if on_top {
            self.tray_flags |= TRAY_FLAG_ALWAYS_ON_TOP;
        } else {
            self.tray_flags &= !TRAY_FLAG_ALWAYS_ON_TOP;
        }

        if auto_hide {
            self.autohide_flags |= ABS_AUTOHIDE;
        } else {
            self.autohide_flags &= !ABS_AUTOHIDE;
        }

        if show_clock {
            self.tray_flags &= !TRAY_FLAG_HIDE_CLOCK;
        } else {
            self.tray_flags |= TRAY_FLAG_HIDE_CLOCK;
        }
        self.tray_notify_message(TNM_HIDECLOCK, u32::from(!show_clock));

        if small_icons {
            self.tray_flags |= TRAY_FLAG_SMALL_ICONS;
        } else {
            self.tray_flags &= !TRAY_FLAG_SMALL_ICONS;
        }

        if !self.restrictions.no_intelli_menus {
            self.personalized_menus = intelli;
            self.wm_command(TRAYCMD_REFRESH);
        }

        true
    }

    /// Dispatches `WM_COMMAND` inside Dialog 9 (`Advanced`, `sub_410205`).
    pub fn dialog_advanced_command(&mut self, control_id: u32) -> bool {
        let is_advanced = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_TRAY_ADVANCED)
            .unwrap_or(false);
        if !is_advanced {
            return false;
        }
        match control_id {
            IDC_RESORT => {
                self.start_menu_sorted = true;
                self.pending_actions.push(ExplorerAction::ResortStartMenu);
                true
            }
            IDC_KILLDOCUMENTS => {
                self.recent_documents.clear();
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(btn) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_KILLDOCUMENTS)
                    {
                        btn.enabled = false;
                    }
                }
                self.pending_actions
                    .push(ExplorerAction::ClearRecentDocuments);
                true
            }
            IDC_ADDPROGRAM => {
                self.pending_actions
                    .push(ExplorerAction::StartMenuAddWizard);
                true
            }
            IDC_DELPROGRAM => {
                self.pending_actions
                    .push(ExplorerAction::StartMenuRemoveWizard);
                true
            }
            IDC_EXPLORE => {
                self.pending_actions
                    .push(ExplorerAction::ExploreStartMenuFolder);
                true
            }
            _ => false,
        }
    }

    /// Applies Dialog 9 (`Advanced`, `PSN_APPLY` in `sub_410205`), broadcasting `WM_SETTINGCHANGE`.
    pub fn apply_advanced_dialog(&mut self) -> bool {
        let is_advanced = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_TRAY_ADVANCED)
            .unwrap_or(false);
        if !is_advanced {
            return false;
        }
        self.pending_actions
            .push(ExplorerAction::BroadcastSettingChange);
        true
    }

    /// Dispatches `WM_COMMAND` inside Dialog 20 (`File Name Warning`, `sub_413872`).
    pub fn dialog_filename_warning_command(&mut self, control_id: u32) -> Option<u32> {
        let is_warning = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_FILE_NAME_WARNING)
            .unwrap_or(false);
        if !is_warning {
            return None;
        }
        match control_id {
            IDC_SKIP_FILENAME_CHECK => {
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(chk) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_SKIP_FILENAME_CHECK)
                    {
                        chk.checked = !chk.checked;
                        self.skip_filename_check = chk.checked;
                    }
                }
                None
            }
            IDIGNORE => {
                self.last_dialog_result = Some(IDIGNORE);
                self.active_dialog = None;
                Some(IDIGNORE)
            }
            IDC_RENAME => {
                if let Some((from, to)) = self.warning_paths.clone() {
                    self.pending_actions
                        .push(ExplorerAction::RenameFile { from, to });
                }
                self.last_dialog_result = Some(IDC_RENAME);
                self.active_dialog = None;
                Some(IDC_RENAME)
            }
            _ => None,
        }
    }

    /// Returns the exact 18px titlebar rectangle inside the classic 3px outer window frame.
    pub fn titlebar_rect(width: u32, height: u32) -> PxRect {
        let iw = width as i32;
        let ih = height as i32;
        PxRect {
            x: 3,
            y: 3,
            w: (iw - 6).max(0),
            h: WIN2K_TITLEBAR_HEIGHT.min((ih - 6).max(0)),
        }
    }

    /// Returns the 3 authentic Windows 2000 Quick Launch button rectangles:
    /// `[Show Desktop, Launch Internet Explorer, Launch Outlook Express]`.
    pub fn quick_launch_rects(taskbar_width: u32, taskbar_height: u32) -> [PxRect; 3] {
        let ih = taskbar_height as i32;
        let btn_h = (ih - 6).clamp(16, 22);
        let btn_w = if taskbar_width >= 240 { 22 } else { 0 };
        let y = 4;
        [
            PxRect {
                x: 66,
                y,
                w: btn_w,
                h: btn_h,
            },
            PxRect {
                x: 88,
                y,
                w: btn_w,
                h: btn_h,
            },
            PxRect {
                x: 110,
                y,
                w: btn_w,
                h: btn_h,
            },
        ]
    }

    /// Returns the sunken 1px `WS_EX_STATICEDGE` `TrayNotifyWnd` rectangle on the right of the taskbar.
    pub fn tray_notify_rect(&self, taskbar_width: u32, taskbar_height: u32) -> PxRect {
        let iw = taskbar_width as i32;
        let ih = taskbar_height as i32;
        let show_clock = self.show_clock() && self.tray_clock_hwnd.visible;
        let tray_w = if show_clock {
            let text_w = measure_text_px(&self.tray_clock_hwnd.text, TextStyle::regular(11.0));
            (text_w + 34).max(78)
        } else {
            24
        };
        let min_x = if iw >= 240 { 142 } else { 60 };
        let x = (iw - tray_w - 2).max(min_x);
        let w = (iw - 2 - x).max(0);
        PxRect {
            x,
            y: 4,
            w,
            h: (ih - 6).clamp(16, 22),
        }
    }

    /// Returns the horizontally and vertically centered clock text rectangle inside `TrayNotifyWnd`.
    pub fn tray_clock_rect(&self, taskbar_width: u32, taskbar_height: u32) -> Option<PxRect> {
        if !(self.show_clock() && self.tray_clock_hwnd.visible) {
            return None;
        }
        let tray_r = self.tray_notify_rect(taskbar_width, taskbar_height);
        if tray_r.w < 30 || tray_r.h < 12 {
            return None;
        }
        let icon_reserve = if tray_r.w >= 68 { 18 } else { 4 };
        let slot_x = tray_r.x + icon_reserve;
        let slot_w = (tray_r.x + tray_r.w - 2 - slot_x).max(0);
        let text_w = measure_text_px(&self.tray_clock_hwnd.text, TextStyle::regular(11.0)).min(slot_w);
        let text_h = 11;
        let tx = slot_x + ((slot_w - text_w) / 2).max(0);
        let ty = tray_r.y + ((tray_r.h - text_h) / 2).max(1);
        Some(PxRect {
            x: tx,
            y: ty,
            w: text_w,
            h: text_h,
        })
    }

    /// Renders the active dialog if one is open, the taskbar if `height <= 36`,
    /// or the full Windows 2000 Explorer window otherwise.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg_buf) = self.render_active_dialog_rgba32(width, height) {
            return dlg_buf;
        }
        if height <= 36 {
            return self.render_taskbar_rgba32(width, height);
        }
        self.render_explorer_window_rgba32(width, height)
    }

    /// Renders the active Windows 2000 dialog (`IDD_TRAY_GENERAL`, `IDD_TRAY_ADVANCED`, or
    /// `IDD_FILE_NAME_WARNING`) with exact `#0A246A -> #A6CAF0` titlebar gradient, 3D bevels,
    /// live Dialog 6 taskbar preview, and crisp 1-bit `ported::text_render`.
    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        let dlg = self.active_dialog.as_ref()?;
        let _smoothing_guard = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return Some(buf);
        }

        let full = PxRect {
            x: 0,
            y: 0,
            w: width as i32,
            h: height as i32,
        };
        fill_rect(&mut buf, w, h, full, Win2kPalette::BTN_FACE);
        draw_window_frame_3d(&mut buf, w, h, full);

        let tb = Self::titlebar_rect(width, height);
        let (cap_left, cap_right, cap_fg) = if self.chrome.active {
            (
                Win2kPalette::TITLEBAR_ACTIVE_LEFT,
                Win2kPalette::TITLEBAR_ACTIVE_RIGHT,
                Win2kPalette::CAPTION_TEXT,
            )
        } else {
            (
                Win2kPalette::TITLEBAR_INACTIVE_LEFT,
                Win2kPalette::TITLEBAR_INACTIVE_RIGHT,
                Win2kPalette::INACTIVE_CAPTION_TEXT,
            )
        };
        fill_horizontal_gradient(&mut buf, w, h, tb, cap_left, cap_right);

        let close_r = PxRect {
            x: tb.x + tb.w - 18,
            y: tb.y + 2,
            w: 16,
            h: 14,
        };
        let help_r = PxRect {
            x: close_r.x - 18,
            y: tb.y + 2,
            w: 16,
            h: 14,
        };
        let title_max_x = (help_r.x - 4).max(tb.x + 4);
        draw_text_rgba32(
            &mut buf,
            w,
            tb.x + 5,
            tb.y + 4,
            &dlg.title,
            cap_fg,
            TextStyle::bold(11.0),
            title_max_x,
        );
        if tb.w >= 44 && tb.h >= 16 {
            draw_caption_button(&mut buf, w, h, help_r, CaptionGlyph::Help, false);
            draw_caption_button(&mut buf, w, h, close_r, CaptionGlyph::Close, false);
        }

        let origin_x = 3;
        let origin_y = tb.y + tb.h + 2;

        // Pass 1: BS_GROUPBOX frames first so child controls render cleanly on top.
        for c in &dlg.children {
            if !c.visible || !c.class_name.eq_ignore_ascii_case("BUTTON") {
                continue;
            }
            if (c.style & 0x0000_000F) != 0x07 {
                continue;
            }
            let r = offset_rect(c.rect, origin_x, origin_y);
            draw_groupbox_3d(&mut buf, w, h, r, &c.text, c.enabled);
        }

        // Pass 2: Dialog 6 live miniature monitor preview.
        if dlg.dialog_res_id == IDD_TRAY_GENERAL {
            if let Some(frame_ctrl) = dlg
                .children
                .iter()
                .find(|c| c.control_id == IDC_TRAY_PREVIEW_FRAME && c.visible)
            {
                let r = offset_rect(frame_ctrl.rect, origin_x, origin_y);
                draw_tray_general_preview(&mut buf, w, h, r, dlg);
            }
        }

        // Pass 3: All remaining dialog controls in PE DLGTEMPLATE Z-order.
        for c in &dlg.children {
            if !c.visible {
                continue;
            }
            if dlg.dialog_res_id == IDD_TRAY_GENERAL
                && matches!(
                    c.control_id,
                    IDC_TRAY_PREVIEW_FRAME
                        | IDC_TRAY_PREVIEW_START
                        | IDC_TRAY_PREVIEW_BAR
                        | IDC_TRAY_PREVIEW_CLOCK
                        | IDC_TRAY_PREVIEW_AUTOHIDE
                )
            {
                continue;
            }
            let r = offset_rect(c.rect, origin_x, origin_y);
            if c.class_name.eq_ignore_ascii_case("BUTTON") {
                let bs_type = c.style & 0x0000_000F;
                match bs_type {
                    0x07 => {}
                    0x02 | 0x03 | 0x05 | 0x06 => {
                        draw_checkbox_3d(&mut buf, w, h, r, &c.text, c.checked, c.enabled);
                    }
                    _ => {
                        let is_default = bs_type == 0x01;
                        draw_pushbutton_3d(
                            &mut buf,
                            w,
                            h,
                            r,
                            &c.text,
                            is_default,
                            c.checked,
                            c.enabled,
                        );
                    }
                }
            } else if c.class_name.eq_ignore_ascii_case("SysTreeView32") {
                draw_treeview_3d(&mut buf, w, h, r);
            } else if c.class_name.eq_ignore_ascii_case("STATIC") {
                let ss_type = c.style & 0x0000_001F;
                if ss_type == 0x10 {
                    draw_etched_hline(&mut buf, w, h, r.x, r.y, r.w);
                } else if ss_type == 0x03 {
                    match c.text.as_str() {
                        "#110" => draw_warning_icon(&mut buf, w, h, r.x, r.y),
                        "#108" => draw_document_icon(&mut buf, w, h, r.x + 2, r.y + 2),
                        _ => draw_win_flag_icon(&mut buf, w, h, r.x + 2, r.y + 2),
                    }
                } else if !c.text.is_empty() {
                    let clean = strip_mnemonic(&c.text);
                    draw_wrapped_text(
                        &mut buf,
                        w,
                        r,
                        &clean,
                        if c.enabled {
                            Win2kPalette::WINDOW_TEXT
                        } else {
                            Win2kPalette::GRAY_TEXT
                        },
                        TextStyle::regular(11.0),
                    );
                }
            } else {
                fill_rect(&mut buf, w, h, r, Win2kPalette::WINDOW_BG);
                draw_sunken_client_edge(&mut buf, w, h, r);
            }
        }

        Some(buf)
    }

    /// Renders the Windows 2000 Explorer window with exact `#0A246A -> #A6CAF0` active titlebar
    /// gradient, classic 3D frame, menu bar, Standard Buttons rebar, Address Bar, Folders tree,
    /// Details ListView, and sunken status bar.
    pub fn render_explorer_window_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _smoothing_guard = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        let iw = width as i32;
        let ih = height as i32;
        let full = PxRect {
            x: 0,
            y: 0,
            w: iw,
            h: ih,
        };

        fill_rect(&mut buf, w, h, full, Win2kPalette::BTN_FACE);
        draw_window_frame_3d(&mut buf, w, h, full);

        // 1. Exact #0A246A -> #A6CAF0 active titlebar gradient (or #808080 -> #C0C0C0 inactive).
        let tb = Self::titlebar_rect(width, height);
        let (cap_left, cap_right, cap_fg) = if self.chrome.active {
            (
                Win2kPalette::TITLEBAR_ACTIVE_LEFT,
                Win2kPalette::TITLEBAR_ACTIVE_RIGHT,
                Win2kPalette::CAPTION_TEXT,
            )
        } else {
            (
                Win2kPalette::TITLEBAR_INACTIVE_LEFT,
                Win2kPalette::TITLEBAR_INACTIVE_RIGHT,
                Win2kPalette::INACTIVE_CAPTION_TEXT,
            )
        };
        fill_horizontal_gradient(&mut buf, w, h, tb, cap_left, cap_right);

        if tb.w >= 24 && tb.h >= 14 {
            draw_folder_icon(&mut buf, w, h, tb.x + 3, tb.y + 3);
        }

        let close_r = PxRect {
            x: tb.x + tb.w - 18,
            y: tb.y + 2,
            w: 16,
            h: 14,
        };
        let max_r = PxRect {
            x: close_r.x - 18,
            y: tb.y + 2,
            w: 16,
            h: 14,
        };
        let min_r = PxRect {
            x: max_r.x - 16,
            y: tb.y + 2,
            w: 16,
            h: 14,
        };
        let title_max_x = (min_r.x - 4).max(tb.x + 20);
        draw_text_rgba32(
            &mut buf,
            w,
            tb.x + 21,
            tb.y + 4,
            &self.chrome.title,
            cap_fg,
            TextStyle::bold(11.0),
            title_max_x,
        );
        if tb.w >= 64 && tb.h >= 16 {
            draw_caption_button(&mut buf, w, h, min_r, CaptionGlyph::Minimize, false);
            draw_caption_button(&mut buf, w, h, max_r, CaptionGlyph::Maximize, false);
            draw_caption_button(&mut buf, w, h, close_r, CaptionGlyph::Close, false);
        }

        let mut cursor_y = tb.y + tb.h + 1;
        let client_x = 4;
        let client_w = (iw - 8).max(0);

        // 2. Classic Menu Bar.
        if cursor_y + WIN2K_MENUBAR_HEIGHT <= ih - 4 && client_w >= 60 {
            let menu_items = ["File", "Edit", "View", "Favorites", "Tools", "Help"];
            let mut mx = client_x + 5;
            for item in menu_items {
                let item_w = measure_text_px(item, TextStyle::regular(11.0));
                if mx + item_w > client_x + client_w - 4 {
                    break;
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    mx,
                    cursor_y + 4,
                    item,
                    Win2kPalette::WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    client_x + client_w - 4,
                );
                mx += item_w + 13;
            }
            draw_etched_hline(&mut buf, w, h, client_x, cursor_y + WIN2K_MENUBAR_HEIGHT - 2, client_w);
            cursor_y += WIN2K_MENUBAR_HEIGHT;
        }

        // 3. Standard Buttons Rebar Band + Windows flag throbber.
        if cursor_y + WIN2K_TOOLBAR_HEIGHT <= ih - 4 && client_w >= 80 {
            draw_rebar_gripper(&mut buf, w, h, client_x + 2, cursor_y + 3, WIN2K_TOOLBAR_HEIGHT - 7);
            let throbber_w = 24;
            let throbber_r = PxRect {
                x: client_x + client_w - throbber_w,
                y: cursor_y + 1,
                w: throbber_w,
                h: WIN2K_TOOLBAR_HEIGHT - 4,
            };
            let toolbar_buttons = ["Back", "Forward", "Up", "Search", "Folders"];
            let mut bx = client_x + 10;
            for (idx, label) in toolbar_buttons.iter().enumerate() {
                if idx == 3 {
                    draw_etched_vline(&mut buf, w, h, bx + 1, cursor_y + 3, WIN2K_TOOLBAR_HEIGHT - 8);
                    bx += 7;
                }
                let tw = measure_text_px(label, TextStyle::regular(11.0)) + 12;
                if bx + tw >= throbber_r.x - 4 {
                    break;
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    bx + 6,
                    cursor_y + 7,
                    label,
                    if idx == 1 {
                        Win2kPalette::GRAY_TEXT
                    } else {
                        Win2kPalette::WINDOW_TEXT
                    },
                    TextStyle::regular(11.0),
                    throbber_r.x - 4,
                );
                bx += tw + 2;
            }
            // Right-aligned Windows 2000 throbber well.
            fill_rect(&mut buf, w, h, throbber_r, Win2kPalette::WINDOW_BG);
            draw_static_edge(&mut buf, w, h, throbber_r);
            draw_win_flag_icon(&mut buf, w, h, throbber_r.x + 5, throbber_r.y + 4);
            draw_etched_hline(&mut buf, w, h, client_x, cursor_y + WIN2K_TOOLBAR_HEIGHT - 2, client_w);
            cursor_y += WIN2K_TOOLBAR_HEIGHT;
        }

        // 4. Address Bar Rebar Band.
        if cursor_y + WIN2K_ADDRESSBAR_HEIGHT <= ih - 4 && client_w >= 100 {
            draw_rebar_gripper(&mut buf, w, h, client_x + 2, cursor_y + 2, WIN2K_ADDRESSBAR_HEIGHT - 6);
            draw_text_rgba32(
                &mut buf,
                w,
                client_x + 10,
                cursor_y + 5,
                "Address",
                Win2kPalette::WINDOW_TEXT,
                TextStyle::regular(11.0),
                client_x + 62,
            );
            let go_w = 28;
            let go_r = PxRect {
                x: client_x + client_w - go_w,
                y: cursor_y + 1,
                w: go_w,
                h: 18,
            };
            let combo_r = PxRect {
                x: client_x + 58,
                y: cursor_y + 1,
                w: (go_r.x - (client_x + 62)).max(24),
                h: 18,
            };
            fill_rect(&mut buf, w, h, combo_r, Win2kPalette::WINDOW_BG);
            draw_sunken_client_edge(&mut buf, w, h, combo_r);
            draw_folder_icon(&mut buf, w, h, combo_r.x + 4, combo_r.y + 3);
            let drop_r = PxRect {
                x: combo_r.x + combo_r.w - 16,
                y: combo_r.y + 2,
                w: 14,
                h: combo_r.h - 4,
            };
            draw_text_rgba32(
                &mut buf,
                w,
                combo_r.x + 21,
                combo_r.y + 4,
                &self.chrome.address,
                Win2kPalette::WINDOW_TEXT,
                TextStyle::regular(11.0),
                drop_r.x - 2,
            );
            draw_button_bevel_3d(&mut buf, w, h, drop_r, false);
            draw_down_arrow(&mut buf, w, h, drop_r.x + 4, drop_r.y + 5, Win2kPalette::WINDOW_TEXT);

            draw_text_rgba32(
                &mut buf,
                w,
                go_r.x + 7,
                go_r.y + 4,
                "Go",
                Win2kPalette::WINDOW_TEXT,
                TextStyle::regular(11.0),
                go_r.x + go_r.w - 2,
            );
            draw_etched_hline(&mut buf, w, h, client_x, cursor_y + WIN2K_ADDRESSBAR_HEIGHT - 2, client_w);
            cursor_y += WIN2K_ADDRESSBAR_HEIGHT;
        }

        // 5. Split Folders Tree + Details ListView.
        let status_y = (ih - WIN2K_STATUSBAR_HEIGHT - 3).max(cursor_y);
        let content_h = (status_y - cursor_y - 2).max(0);
        if content_h >= 24 && client_w >= 80 {
            let tree_w = ((client_w / 3).clamp(110, 180)).min(client_w / 2);
            let tree_r = PxRect {
                x: client_x,
                y: cursor_y,
                w: tree_w,
                h: content_h,
            };
            let list_r = PxRect {
                x: client_x + tree_w + 4,
                y: cursor_y,
                w: (client_w - tree_w - 4).max(0),
                h: content_h,
            };

            // Folders TreeView pane with WS_EX_CLIENTEDGE.
            fill_rect(&mut buf, w, h, tree_r, Win2kPalette::WINDOW_BG);
            draw_sunken_client_edge(&mut buf, w, h, tree_r);
            let tree_nodes = [
                (0, "Desktop"),
                (1, "My Computer"),
                (2, "Local Disk (C:)"),
                (3, "WINNT"),
                (4, "System32"),
            ];
            for (idx, (depth, label)) in tree_nodes.iter().enumerate() {
                let ny = tree_r.y + 5 + (idx as i32) * 16;
                if ny + 14 >= tree_r.y + tree_r.h - 2 {
                    break;
                }
                let nx = tree_r.x + 6 + (*depth as i32) * 12;
                draw_folder_icon(&mut buf, w, h, nx, ny);
                let is_sel = idx == 3;
                let text_x = nx + 16;
                let text_w = measure_text_px(label, TextStyle::regular(11.0));
                if is_sel {
                    let sel_r = PxRect {
                        x: text_x - 2,
                        y: ny - 1,
                        w: (text_w + 4).min((tree_r.x + tree_r.w - 4 - (text_x - 2)).max(0)),
                        h: 14,
                    };
                    fill_rect(&mut buf, w, h, sel_r, Win2kPalette::HIGHLIGHT_BG);
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    text_x,
                    ny + 1,
                    label,
                    if is_sel {
                        Win2kPalette::HIGHLIGHT_TEXT
                    } else {
                        Win2kPalette::WINDOW_TEXT
                    },
                    TextStyle::regular(11.0),
                    tree_r.x + tree_r.w - 4,
                );
            }

            // Details ListView pane with raised column headers.
            if list_r.w >= 40 {
                fill_rect(&mut buf, w, h, list_r, Win2kPalette::WINDOW_BG);
                draw_sunken_client_edge(&mut buf, w, h, list_r);

                let inner_x = list_r.x + 2;
                let inner_y = list_r.y + 2;
                let inner_w = (list_r.w - 4).max(0);
                let hdr_h = 17;
                let col1_w = (inner_w * 48 / 100).max(40);
                let col2_w = (inner_w * 20 / 100).max(24).min((inner_w - col1_w).max(0));
                let col3_w = (inner_w - col1_w - col2_w).max(0);

                let cols = [
                    (inner_x, col1_w, "Name"),
                    (inner_x + col1_w, col2_w, "Size"),
                    (inner_x + col1_w + col2_w, col3_w, "Type"),
                ];
                for (cx, cw, title) in cols {
                    if cw <= 2 {
                        continue;
                    }
                    let hr = PxRect {
                        x: cx,
                        y: inner_y,
                        w: cw,
                        h: hdr_h,
                    };
                    fill_rect(&mut buf, w, h, hr, Win2kPalette::BTN_FACE);
                    draw_button_bevel_3d(&mut buf, w, h, hr, false);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        cx + 5,
                        inner_y + 3,
                        title,
                        Win2kPalette::WINDOW_TEXT,
                        TextStyle::regular(11.0),
                        cx + cw - 3,
                    );
                }

                for (idx, entry) in self.chrome.entries.iter().enumerate() {
                    let ry = inner_y + hdr_h + 2 + (idx as i32) * 17;
                    if ry + 15 >= list_r.y + list_r.h - 2 {
                        break;
                    }
                    let selected = idx == self.chrome.selected_index;
                    let row_r = PxRect {
                        x: inner_x + 1,
                        y: ry,
                        w: (inner_w - 2).max(0),
                        h: 16,
                    };
                    if selected {
                        fill_rect(&mut buf, w, h, row_r, Win2kPalette::HIGHLIGHT_BG);
                    }
                    let fg = if selected {
                        Win2kPalette::HIGHLIGHT_TEXT
                    } else {
                        Win2kPalette::WINDOW_TEXT
                    };
                    if entry.is_folder {
                        draw_folder_icon(&mut buf, w, h, inner_x + 4, ry + 2);
                    } else {
                        draw_document_icon(&mut buf, w, h, inner_x + 4, ry + 1);
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        inner_x + 21,
                        ry + 3,
                        &entry.name,
                        fg,
                        TextStyle::regular(11.0),
                        inner_x + col1_w - 4,
                    );
                    if col2_w > 12 {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            inner_x + col1_w + 4,
                            ry + 3,
                            &entry.size,
                            fg,
                            TextStyle::regular(11.0),
                            inner_x + col1_w + col2_w - 4,
                        );
                    }
                    if col3_w > 16 {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            inner_x + col1_w + col2_w + 4,
                            ry + 3,
                            &entry.kind,
                            fg,
                            TextStyle::regular(11.0),
                            inner_x + inner_w - 4,
                        );
                    }
                }
            }
        }

        // 6. Status Bar with 1px sunken WS_EX_STATICEDGE panes + 3-ridge diagonal grip.
        if status_y + WIN2K_STATUSBAR_HEIGHT <= ih - 3 && client_w >= 60 {
            let right_w = 104.min(client_w / 3);
            let left_r = PxRect {
                x: client_x,
                y: status_y + 1,
                w: (client_w - right_w - 3).max(20),
                h: WIN2K_STATUSBAR_HEIGHT - 3,
            };
            let right_r = PxRect {
                x: left_r.x + left_r.w + 3,
                y: status_y + 1,
                w: right_w,
                h: WIN2K_STATUSBAR_HEIGHT - 3,
            };
            draw_static_edge(&mut buf, w, h, left_r);
            draw_text_rgba32(
                &mut buf,
                w,
                left_r.x + 5,
                left_r.y + 3,
                &self.chrome.status_text,
                Win2kPalette::WINDOW_TEXT,
                TextStyle::regular(11.0),
                left_r.x + left_r.w - 4,
            );
            draw_static_edge(&mut buf, w, h, right_r);
            draw_text_rgba32(
                &mut buf,
                w,
                right_r.x + 5,
                right_r.y + 3,
                "My Computer",
                Win2kPalette::WINDOW_TEXT,
                TextStyle::regular(11.0),
                right_r.x + right_r.w - 14,
            );
            draw_size_grip(&mut buf, w, h, right_r.x + right_r.w - 12, right_r.y + right_r.h - 12);
        }

        buf
    }

    /// Renders the Windows 2000 `Shell_TrayWnd` taskbar:
    /// - `#D4D0C8` face with 2px raised top edge (`#E6E3DC` / `#FFFFFF`)
    /// - Classic Start button with 4-pane Windows flag and bold `"Start"` text
    /// - 3-icon Quick Launch bar (Show Desktop, Internet Explorer, Outlook Express) with rebar gripper
    /// - `MSTaskSwWClass` taskband with active dithered window button
    /// - Sunken 1px `WS_EX_STATICEDGE` `TrayNotifyWnd` with centered clock respecting `show_clock()`
    pub fn render_taskbar_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _smoothing_guard = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        let iw = width as i32;
        let ih = height as i32;
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: iw,
                h: ih,
            },
            Win2kPalette::BTN_FACE,
        );
        // Classic Win 2000 taskbar top 2px raised edge: y=0 #E6E3DC, y=1 #FFFFFF.
        draw_hline(&mut buf, w, h, 0, 0, iw, Win2kPalette::BTN_LIGHT);
        draw_hline(&mut buf, w, h, 0, 1, iw, Win2kPalette::BTN_HIGHLIGHT);

        let ctrl_h = (ih - 6).clamp(16, 22);

        // 1. Classic Start button (2px raised bevel, sunken when open).
        let start_r = PxRect {
            x: 2,
            y: 4,
            w: 54,
            h: ctrl_h,
        };
        let pressed = self.start_menu_open || self.start_button_hwnd.checked;
        draw_button_bevel_3d(&mut buf, w, h, start_r, pressed);
        let shift = if pressed { 1 } else { 0 };
        draw_win_flag_icon(&mut buf, w, h, start_r.x + 4 + shift, start_r.y + 3 + shift);
        draw_text_rgba32(
            &mut buf,
            w,
            start_r.x + 21 + shift,
            start_r.y + ((start_r.h - 11) / 2).max(1) + shift,
            &self.start_button_hwnd.text,
            Win2kPalette::WINDOW_TEXT,
            TextStyle::bold(11.0),
            start_r.x + start_r.w - 3,
        );
        if self.focus_region == TrayFocusRegion::StartButton && start_r.w >= 10 && start_r.h >= 10 {
            draw_dotted_focus_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: start_r.x + 3,
                    y: start_r.y + 3,
                    w: start_r.w - 6,
                    h: start_r.h - 6,
                },
                Win2kPalette::WINDOW_TEXT,
            );
        }

        // 2. Authentic 3-icon Quick Launch bar (Show Desktop, Internet Explorer, Outlook Express).
        let ql_rects = Self::quick_launch_rects(width, height);
        let has_quick_launch = ql_rects[0].w > 0;
        if has_quick_launch {
            draw_etched_vline(&mut buf, w, h, 58, 4, ctrl_h);
            draw_rebar_gripper(&mut buf, w, h, 61, 5, (ctrl_h - 2).max(12));
            for (idx, qr) in ql_rects.iter().enumerate() {
                if self.chrome.quick_launch_hovered == Some(idx) {
                    draw_flat_hover_bevel(&mut buf, w, h, *qr);
                }
                let ix = qr.x + (qr.w - 16) / 2;
                let iy = qr.y + (qr.h - 16) / 2;
                match idx {
                    0 => draw_ql_show_desktop_icon(&mut buf, w, h, ix, iy),
                    1 => draw_ql_ie_icon(&mut buf, w, h, ix, iy),
                    _ => draw_ql_outlook_icon(&mut buf, w, h, ix, iy),
                }
            }
            draw_etched_vline(&mut buf, w, h, 134, 4, ctrl_h);
            draw_rebar_gripper(&mut buf, w, h, 137, 5, (ctrl_h - 2).max(12));
        }

        // 3. Sunken 1px WS_EX_STATICEDGE TrayNotifyWnd + centered TrayClockWClass.
        let tray_r = self.tray_notify_rect(width, height);
        if tray_r.w >= 8 && tray_r.x + tray_r.w <= iw {
            draw_static_edge(&mut buf, w, h, tray_r);
            if tray_r.w >= 20 {
                draw_tray_speaker_icon(
                    &mut buf,
                    w,
                    h,
                    tray_r.x + 4,
                    tray_r.y + ((tray_r.h - 12) / 2).max(1),
                );
            }
            if let Some(clock_r) = self.tray_clock_rect(width, height) {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    clock_r.x,
                    clock_r.y,
                    &self.tray_clock_hwnd.text,
                    Win2kPalette::WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    tray_r.x + tray_r.w - 2,
                );
            }
        }

        // 4. MSTaskSwWClass active Explorer task button (dithered light fill when active).
        let band_x = if has_quick_launch { 143 } else { 62 };
        let band_right = (tray_r.x - 4).max(band_x);
        if band_right - band_x >= 44 {
            let task_w = (band_right - band_x).min(160);
            let task_r = PxRect {
                x: band_x,
                y: 4,
                w: task_w,
                h: ctrl_h,
            };
            let task_pressed = self.chrome.active;
            if task_pressed {
                fill_dithered_rect(&mut buf, w, h, task_r, Win2kPalette::BTN_FACE, Win2kPalette::BTN_HIGHLIGHT);
            }
            draw_button_bevel_3d(&mut buf, w, h, task_r, task_pressed);
            let tshift = if task_pressed { 1 } else { 0 };
            draw_folder_icon(
                &mut buf,
                w,
                h,
                task_r.x + 4 + tshift,
                task_r.y + ((task_r.h - 12) / 2).max(1) + tshift,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                task_r.x + 21 + tshift,
                task_r.y + ((task_r.h - 11) / 2).max(1) + tshift,
                &self.chrome.title,
                Win2kPalette::WINDOW_TEXT,
                if task_pressed {
                    TextStyle::bold(11.0)
                } else {
                    TextStyle::regular(11.0)
                },
                task_r.x + task_r.w - 4,
            );
        }

        buf
    }

    /// Renders a full Windows 2000 desktop (`#3A6EA5`) with Explorer window, bottom taskbar,
    /// and classic Start Menu popup with 21px vertical `#0A246A -> #A6CAF0` sidebar when open.
    pub fn render_desktop_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let _smoothing_guard = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        let iw = width as i32;
        let ih = height as i32;
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: iw,
                h: ih,
            },
            Win2kPalette::DESKTOP_BG,
        );

        let tb_h = WIN2K_TASKBAR_HEIGHT.min(ih);
        let work_h = (ih - tb_h).max(0);

        // Explorer window inset on the desktop work area.
        if iw >= 180 && work_h >= 120 {
            let win_x = 16;
            let win_y = 12;
            let win_w = (iw - 32).min(560) as u32;
            let win_h = (work_h - 24).min(360) as u32;
            let win_buf = self.render_explorer_window_rgba32(win_w, win_h);
            blit_rgba32(&mut buf, w, h, &win_buf, win_w as usize, win_h as usize, win_x, win_y);
        }

        // Bottom taskbar.
        if tb_h > 0 {
            let tb_buf = self.render_taskbar_rgba32(width, tb_h as u32);
            blit_rgba32(&mut buf, w, h, &tb_buf, w, tb_h as usize, 0, ih - tb_h);
        }

        // Classic Windows 2000 Start Menu popup anchored above the Start button.
        if self.start_menu_open && iw >= 190 && work_h >= 160 {
            let menu_w = 178;
            let menu_h = 196.min(work_h - 4);
            let menu_r = PxRect {
                x: 2,
                y: ih - tb_h - menu_h,
                w: menu_w,
                h: menu_h,
            };
            fill_rect(&mut buf, w, h, menu_r, Win2kPalette::BTN_FACE);
            draw_window_frame_3d(&mut buf, w, h, menu_r);

            // 21px vertical Windows 2000 sidebar banner (#0A246A -> #A6CAF0).
            let banner_r = PxRect {
                x: menu_r.x + 2,
                y: menu_r.y + 2,
                w: WIN2K_START_BANNER_WIDTH,
                h: (menu_r.h - 4).max(0),
            };
            fill_vertical_gradient(
                &mut buf,
                w,
                h,
                banner_r,
                Win2kPalette::TITLEBAR_ACTIVE_LEFT,
                Win2kPalette::TITLEBAR_ACTIVE_RIGHT,
            );
            draw_vertical_banner_bars(&mut buf, w, h, banner_r);

            let items = [
                "Programs",
                "Documents",
                "Settings",
                "Search",
                "Help",
                "Run...",
                "Shut Down...",
            ];
            let list_x = banner_r.x + banner_r.w + 4;
            let mut iy = menu_r.y + 6;
            for (idx, label) in items.iter().enumerate() {
                if idx == 6 {
                    draw_etched_hline(&mut buf, w, h, list_x, iy + 2, menu_r.w - WIN2K_START_BANNER_WIDTH - 10);
                    iy += 8;
                }
                if iy + 18 >= menu_r.y + menu_r.h - 2 {
                    break;
                }
                draw_folder_icon(&mut buf, w, h, list_x + 2, iy + 3);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    list_x + 20,
                    iy + 4,
                    label,
                    Win2kPalette::WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    menu_r.x + menu_r.w - 6,
                );
                iy += 24;
            }
        }

        buf
    }
}

#[derive(Clone, Copy)]
enum CaptionGlyph {
    Minimize,
    Maximize,
    Close,
    Help,
}

fn offset_rect(r: PxRect, dx: i32, dy: i32) -> PxRect {
    PxRect {
        x: r.x + dx,
        y: r.y + dy,
        w: r.w,
        h: r.h,
    }
}

fn strip_mnemonic(text: &str) -> String {
    text.replace('&', "")
}

fn set_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    if x < 0 || y < 0 || x as usize >= w || y as usize >= h {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 3 < buf.len() {
        buf[idx..idx + 4].copy_from_slice(&rgba);
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for py in y0..y1 {
        let row = py as usize * w;
        for px in x0..x1 {
            let idx = (row + px as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn fill_dithered_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, c0: [u8; 4], c1: [u8; 4]) {
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for py in y0..y1 {
        let row = py as usize * w;
        for px in x0..x1 {
            let color = if ((px + py) & 1) == 0 { c0 } else { c1 };
            let idx = (row + px as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn blit_rgba32(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    src: &[u8],
    src_w: usize,
    src_h: usize,
    dx: i32,
    dy: i32,
) {
    for sy in 0..src_h {
        let ty = dy + sy as i32;
        if ty < 0 || ty as usize >= dst_h {
            continue;
        }
        for sx in 0..src_w {
            let tx = dx + sx as i32;
            if tx < 0 || tx as usize >= dst_w {
                continue;
            }
            let sidx = (sy * src_w + sx) * 4;
            let didx = (ty as usize * dst_w + tx as usize) * 4;
            if sidx + 3 < src.len() && didx + 3 < dst.len() {
                dst[didx..didx + 4].copy_from_slice(&src[sidx..sidx + 4]);
            }
        }
    }
}

fn draw_hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
    if len <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x, y, w: len, h: 1 }, rgba);
}

fn draw_vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, rgba: [u8; 4]) {
    if len <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x, y, w: 1, h: len }, rgba);
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.y, r.w, rgba);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, rgba);
    draw_vline(buf, w, h, r.x, r.y, r.h, rgba);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, rgba);
}

fn draw_dotted_focus_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 1 || r.h <= 1 {
        return;
    }
    for px in r.x..(r.x + r.w) {
        if ((px - r.x) & 1) == 0 {
            set_px(buf, w, h, px, r.y, rgba);
            set_px(buf, w, h, px, r.y + r.h - 1, rgba);
        }
    }
    for py in r.y..(r.y + r.h) {
        if ((py - r.y) & 1) == 0 {
            set_px(buf, w, h, r.x, py, rgba);
            set_px(buf, w, h, r.x + r.w - 1, py, rgba);
        }
    }
}

/// Exact horizontal linear gradient across `r`, guaranteeing `left` at `r.x` and `right` at `r.x + r.w - 1`.
fn fill_horizontal_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    left: [u8; 4],
    right: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let span = (r.w - 1).max(1) as u32;
    let y0 = r.y.max(0);
    let y1 = (r.y + r.h).min(h as i32);
    if y0 >= y1 {
        return;
    }
    for dx in 0..r.w {
        let px = r.x + dx;
        if px < 0 || px as usize >= w {
            continue;
        }
        let i = dx as u32;
        let inv = span.saturating_sub(i);
        let color = [
            ((left[0] as u32 * inv + right[0] as u32 * i + span / 2) / span) as u8,
            ((left[1] as u32 * inv + right[1] as u32 * i + span / 2) / span) as u8,
            ((left[2] as u32 * inv + right[2] as u32 * i + span / 2) / span) as u8,
            0xFF,
        ];
        for py in y0..y1 {
            let idx = (py as usize * w + px as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

/// Exact vertical linear gradient across `r`, guaranteeing `top` at `r.y` and `bottom` at `r.y + r.h - 1`.
fn fill_vertical_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    top: [u8; 4],
    bottom: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let span = (r.h - 1).max(1) as u32;
    let x0 = r.x.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    if x0 >= x1 {
        return;
    }
    for dy in 0..r.h {
        let py = r.y + dy;
        if py < 0 || py as usize >= h {
            continue;
        }
        let i = dy as u32;
        let inv = span.saturating_sub(i);
        let color = [
            ((top[0] as u32 * inv + bottom[0] as u32 * i + span / 2) / span) as u8,
            ((top[1] as u32 * inv + bottom[1] as u32 * i + span / 2) / span) as u8,
            ((top[2] as u32 * inv + bottom[2] as u32 * i + span / 2) / span) as u8,
            0xFF,
        ];
        let row = py as usize * w;
        for px in x0..x1 {
            let idx = (row + px as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn draw_window_frame_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.y, r.w, Win2kPalette::BTN_LIGHT);
    draw_vline(buf, w, h, r.x, r.y, r.h, Win2kPalette::BTN_LIGHT);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, Win2kPalette::BTN_DARK_SHADOW);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, Win2kPalette::BTN_DARK_SHADOW);

    draw_hline(buf, w, h, r.x + 1, r.y + 1, r.w - 2, Win2kPalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, r.x + 1, r.y + 1, r.h - 2, Win2kPalette::BTN_HIGHLIGHT);
    draw_hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, Win2kPalette::BTN_SHADOW);
    draw_vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, Win2kPalette::BTN_SHADOW);
}

fn draw_button_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, sunken: bool) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    let (outer_tl, inner_tl, inner_br, outer_br) = if sunken {
        (
            Win2kPalette::BTN_DARK_SHADOW,
            Win2kPalette::BTN_SHADOW,
            Win2kPalette::BTN_LIGHT,
            Win2kPalette::BTN_HIGHLIGHT,
        )
    } else {
        (
            Win2kPalette::BTN_HIGHLIGHT,
            Win2kPalette::BTN_LIGHT,
            Win2kPalette::BTN_SHADOW,
            Win2kPalette::BTN_DARK_SHADOW,
        )
    };
    draw_hline(buf, w, h, r.x, r.y, r.w, outer_tl);
    draw_vline(buf, w, h, r.x, r.y, r.h, outer_tl);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, outer_br);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, outer_br);

    draw_hline(buf, w, h, r.x + 1, r.y + 1, r.w - 2, inner_tl);
    draw_vline(buf, w, h, r.x + 1, r.y + 1, r.h - 2, inner_tl);
    draw_hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, inner_br);
    draw_vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, inner_br);
}

fn draw_flat_hover_bevel(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.y, r.w, Win2kPalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, r.x, r.y, r.h, Win2kPalette::BTN_HIGHLIGHT);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, Win2kPalette::BTN_SHADOW);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, Win2kPalette::BTN_SHADOW);
}

/// 1px sunken `WS_EX_STATICEDGE` frame (`#808080` top/left, `#FFFFFF` bottom/right).
fn draw_static_edge(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.y, r.w, Win2kPalette::BTN_SHADOW);
    draw_vline(buf, w, h, r.x, r.y, r.h, Win2kPalette::BTN_SHADOW);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, Win2kPalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, Win2kPalette::BTN_HIGHLIGHT);
}

/// 2px sunken `WS_EX_CLIENTEDGE` frame.
fn draw_sunken_client_edge(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.y, r.w, Win2kPalette::BTN_SHADOW);
    draw_vline(buf, w, h, r.x, r.y, r.h, Win2kPalette::BTN_SHADOW);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, Win2kPalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, Win2kPalette::BTN_HIGHLIGHT);

    draw_hline(buf, w, h, r.x + 1, r.y + 1, r.w - 2, Win2kPalette::BTN_DARK_SHADOW);
    draw_vline(buf, w, h, r.x + 1, r.y + 1, r.h - 2, Win2kPalette::BTN_DARK_SHADOW);
    draw_hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, Win2kPalette::BTN_LIGHT);
    draw_vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, Win2kPalette::BTN_LIGHT);
}

fn draw_etched_hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32) {
    draw_hline(buf, w, h, x, y, len, Win2kPalette::BTN_SHADOW);
    draw_hline(buf, w, h, x, y + 1, len, Win2kPalette::BTN_HIGHLIGHT);
}

fn draw_etched_vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32) {
    draw_vline(buf, w, h, x, y, len, Win2kPalette::BTN_SHADOW);
    draw_vline(buf, w, h, x + 1, y, len, Win2kPalette::BTN_HIGHLIGHT);
}

fn draw_rebar_gripper(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32) {
    if len <= 2 {
        return;
    }
    draw_hline(buf, w, h, x, y, 3, Win2kPalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, x, y, len, Win2kPalette::BTN_HIGHLIGHT);
    draw_hline(buf, w, h, x, y + len - 1, 3, Win2kPalette::BTN_SHADOW);
    draw_vline(buf, w, h, x + 2, y, len, Win2kPalette::BTN_SHADOW);
}

fn draw_caption_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    glyph: CaptionGlyph,
    pressed: bool,
) {
    fill_rect(buf, w, h, r, Win2kPalette::BTN_FACE);
    draw_button_bevel_3d(buf, w, h, r, pressed);
    let s = if pressed { 1 } else { 0 };
    let fg = Win2kPalette::WINDOW_TEXT;
    match glyph {
        CaptionGlyph::Minimize => {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: r.x + 4 + s,
                    y: r.y + r.h - 5 + s,
                    w: 6,
                    h: 2,
                },
                fg,
            );
        }
        CaptionGlyph::Maximize => {
            let gx = r.x + 3 + s;
            let gy = r.y + 2 + s;
            draw_hline(buf, w, h, gx, gy, 9, fg);
            draw_hline(buf, w, h, gx, gy + 1, 9, fg);
            draw_hline(buf, w, h, gx, gy + 8, 9, fg);
            draw_vline(buf, w, h, gx, gy, 9, fg);
            draw_vline(buf, w, h, gx + 8, gy, 9, fg);
        }
        CaptionGlyph::Close => {
            let cx = r.x + 4 + s;
            let cy = r.y + 3 + s;
            for i in 0..7 {
                set_px(buf, w, h, cx + i, cy + i, fg);
                set_px(buf, w, h, cx + i + 1, cy + i, fg);
                set_px(buf, w, h, cx + 6 - i, cy + i, fg);
                set_px(buf, w, h, cx + 7 - i, cy + i, fg);
            }
        }
        CaptionGlyph::Help => {
            draw_text_rgba32(
                buf,
                w,
                r.x + 5 + s,
                r.y + 2 + s,
                "?",
                fg,
                TextStyle::bold(10.0),
                r.x + r.w - 2,
            );
        }
    }
}

fn draw_pushbutton_3d(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    is_default: bool,
    pressed: bool,
    enabled: bool,
) {
    fill_rect(buf, w, h, r, Win2kPalette::BTN_FACE);
    let inner = if is_default {
        draw_rect_outline(buf, w, h, r, Win2kPalette::WINDOW_TEXT);
        PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: (r.w - 2).max(0),
            h: (r.h - 2).max(0),
        }
    } else {
        r
    };
    draw_button_bevel_3d(buf, w, h, inner, pressed);
    let clean = strip_mnemonic(text);
    let tw = measure_text_px(&clean, TextStyle::regular(11.0));
    let shift = if pressed { 1 } else { 0 };
    let tx = inner.x + ((inner.w - tw) / 2).max(3) + shift;
    let ty = inner.y + ((inner.h - 11) / 2).max(2) + shift;
    if !enabled {
        draw_text_rgba32(
            buf,
            w,
            tx + 1,
            ty + 1,
            &clean,
            Win2kPalette::BTN_HIGHLIGHT,
            TextStyle::regular(11.0),
            inner.x + inner.w - 3,
        );
    }
    draw_text_rgba32(
        buf,
        w,
        tx,
        ty,
        &clean,
        if enabled {
            Win2kPalette::WINDOW_TEXT
        } else {
            Win2kPalette::GRAY_TEXT
        },
        TextStyle::regular(11.0),
        inner.x + inner.w - 3,
    );
}

fn draw_checkbox_3d(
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
            Win2kPalette::WINDOW_BG
        } else {
            Win2kPalette::BTN_FACE
        },
    );
    draw_sunken_client_edge(buf, w, h, box_r);
    if checked {
        let fg = if enabled {
            Win2kPalette::WINDOW_TEXT
        } else {
            Win2kPalette::GRAY_TEXT
        };
        let cx = box_r.x + 3;
        let cy = box_r.y + 6;
        for i in 0..3 {
            set_px(buf, w, h, cx + i, cy + i, fg);
            set_px(buf, w, h, cx + i, cy + i + 1, fg);
        }
        for i in 0..4 {
            set_px(buf, w, h, cx + 3 + i, cy + 1 - i, fg);
            set_px(buf, w, h, cx + 3 + i, cy + 2 - i, fg);
        }
    }
    let clean = strip_mnemonic(text);
    draw_text_rgba32(
        buf,
        w,
        box_r.x + 18,
        r.y + ((r.h - 11) / 2).max(0),
        &clean,
        if enabled {
            Win2kPalette::WINDOW_TEXT
        } else {
            Win2kPalette::GRAY_TEXT
        },
        TextStyle::regular(11.0),
        r.x + r.w,
    );
}

fn draw_groupbox_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str, enabled: bool) {
    if r.w < 12 || r.h < 12 {
        return;
    }
    let top_y = r.y + 5;
    let box_r = PxRect {
        x: r.x,
        y: top_y,
        w: r.w,
        h: r.h - 5,
    };
    draw_rect_outline(buf, w, h, box_r, Win2kPalette::BTN_SHADOW);
    draw_hline(buf, w, h, box_r.x + 1, box_r.y + 1, box_r.w - 2, Win2kPalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, box_r.x + 1, box_r.y + 1, box_r.h - 2, Win2kPalette::BTN_HIGHLIGHT);
    draw_hline(buf, w, h, box_r.x, box_r.y + box_r.h, box_r.w + 1, Win2kPalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, box_r.x + box_r.w, box_r.y, box_r.h + 1, Win2kPalette::BTN_HIGHLIGHT);

    let clean = strip_mnemonic(text);
    if !clean.is_empty() {
        let tw = measure_text_px(&clean, TextStyle::regular(11.0));
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 7,
                y: r.y,
                w: tw + 6,
                h: 12,
            },
            Win2kPalette::BTN_FACE,
        );
        draw_text_rgba32(
            buf,
            w,
            r.x + 10,
            r.y + 1,
            &clean,
            if enabled {
                Win2kPalette::WINDOW_TEXT
            } else {
                Win2kPalette::GRAY_TEXT
            },
            TextStyle::regular(11.0),
            r.x + r.w - 6,
        );
    }
}

fn draw_treeview_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    fill_rect(buf, w, h, r, Win2kPalette::WINDOW_BG);
    draw_sunken_client_edge(buf, w, h, r);
    let items = [
        "Display Administrative Tools",
        "Display Favorites",
        "Display Logoff",
        "Expand Control Panel",
    ];
    for (idx, item) in items.iter().enumerate() {
        let iy = r.y + 5 + (idx as i32) * 15;
        if iy + 13 >= r.y + r.h - 2 {
            break;
        }
        let chk = PxRect {
            x: r.x + 6,
            y: iy,
            w: 11,
            h: 11,
        };
        draw_rect_outline(buf, w, h, chk, Win2kPalette::BTN_DARK_SHADOW);
        draw_text_rgba32(
            buf,
            w,
            chk.x + 16,
            iy + 1,
            item,
            Win2kPalette::WINDOW_TEXT,
            TextStyle::regular(11.0),
            r.x + r.w - 4,
        );
    }
}

fn draw_tray_general_preview(
    buf: &mut [u8],
    w: usize,
    h: usize,
    frame_r: PxRect,
    dlg: &RecompDialogTree,
) {
    let is_checked = |id: u32| -> bool {
        dlg.children
            .iter()
            .find(|c| c.control_id == id)
            .map(|c| c.checked)
            .unwrap_or(false)
    };
    let auto_hide = is_checked(IDC_TRAYOPTAUTOHIDE);
    let show_clock = is_checked(IDC_TRAYOPTSHOWCLOCK);
    let small_icons = is_checked(IDC_TRAYOPTSMALLICONS);

    // Monitor screen well with Win 2000 slate blue desktop.
    fill_rect(buf, w, h, frame_r, Win2kPalette::DESKTOP_BG);
    draw_sunken_client_edge(buf, w, h, frame_r);

    let inner = PxRect {
        x: frame_r.x + 2,
        y: frame_r.y + 2,
        w: (frame_r.w - 4).max(0),
        h: (frame_r.h - 4).max(0),
    };
    if inner.w < 40 || inner.h < 36 {
        return;
    }

    // Mini Start menu preview.
    let menu_h = if small_icons { 44 } else { 58 }.min(inner.h - 20);
    let bar_h = if auto_hide { 4 } else { 18 };
    let menu_r = PxRect {
        x: inner.x + 2,
        y: inner.y + inner.h - bar_h - menu_h,
        w: 62.min(inner.w / 2),
        h: menu_h,
    };
    fill_rect(buf, w, h, menu_r, Win2kPalette::BTN_FACE);
    draw_button_bevel_3d(buf, w, h, menu_r, false);
    fill_vertical_gradient(
        buf,
        w,
        h,
        PxRect {
            x: menu_r.x + 2,
            y: menu_r.y + 2,
            w: 10,
            h: (menu_r.h - 4).max(0),
        },
        Win2kPalette::TITLEBAR_ACTIVE_LEFT,
        Win2kPalette::TITLEBAR_ACTIVE_RIGHT,
    );

    // Mini taskbar at bottom of preview monitor.
    let bar_r = PxRect {
        x: inner.x,
        y: inner.y + inner.h - bar_h,
        w: inner.w,
        h: bar_h,
    };
    fill_rect(buf, w, h, bar_r, Win2kPalette::BTN_FACE);
    draw_hline(buf, w, h, bar_r.x, bar_r.y, bar_r.w, Win2kPalette::BTN_HIGHLIGHT);

    if !auto_hide {
        let start_r = PxRect {
            x: bar_r.x + 2,
            y: bar_r.y + 2,
            w: 36,
            h: bar_r.h - 4,
        };
        draw_button_bevel_3d(buf, w, h, start_r, true);
        if show_clock && bar_r.w >= 88 {
            let clock_r = PxRect {
                x: bar_r.x + bar_r.w - 42,
                y: bar_r.y + 2,
                w: 40,
                h: bar_r.h - 4,
            };
            draw_static_edge(buf, w, h, clock_r);
            draw_text_rgba32(
                buf,
                w,
                clock_r.x + 5,
                clock_r.y + 2,
                "12:00",
                Win2kPalette::WINDOW_TEXT,
                TextStyle::regular(9.0),
                clock_r.x + clock_r.w - 2,
            );
        }
    }
}

fn draw_wrapped_text(
    buf: &mut [u8],
    w: usize,
    r: PxRect,
    text: &str,
    fg: [u8; 4],
    style: TextStyle,
) {
    let mut y = r.y;
    let line_h = 13;
    let max_w = r.w.max(16);
    let mut current = String::new();

    for word in text.split_whitespace() {
        let candidate = if current.is_empty() {
            word.to_string()
        } else {
            format!("{current} {word}")
        };
        if measure_text_px(&candidate, style) <= max_w || current.is_empty() {
            current = candidate;
        } else {
            if y + line_h > r.y + r.h + 4 {
                break;
            }
            draw_text_rgba32(buf, w, r.x, y, &current, fg, style, r.x + r.w);
            y += line_h;
            current = word.to_string();
        }
    }
    if !current.is_empty() && y <= r.y + r.h {
        draw_text_rgba32(buf, w, r.x, y, &current, fg, style, r.x + r.w);
    }
}

fn draw_down_arrow(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, fg: [u8; 4]) {
    draw_hline(buf, w, h, x, y, 7, fg);
    draw_hline(buf, w, h, x + 1, y + 1, 5, fg);
    draw_hline(buf, w, h, x + 2, y + 2, 3, fg);
    set_px(buf, w, h, x + 3, y + 3, fg);
}

fn draw_size_grip(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    for ridge in 0..3 {
        let offset = ridge * 4;
        for d in 0..(11 - offset) {
            let px = x + offset + d;
            let py = y + 10 - d;
            set_px(buf, w, h, px, py, Win2kPalette::BTN_HIGHLIGHT);
            set_px(buf, w, h, px + 1, py, Win2kPalette::BTN_SHADOW);
            set_px(buf, w, h, px + 1, py + 1, Win2kPalette::BTN_SHADOW);
        }
    }
}

fn draw_win_flag_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Classic 4-pane flying Windows flag (14x12).
    fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 1, w: 5, h: 4 }, Win2kPalette::FLAG_RED);
    fill_rect(buf, w, h, PxRect { x: x + 8, y, w: 5, h: 4 }, Win2kPalette::FLAG_GREEN);
    fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 6, w: 5, h: 4 }, Win2kPalette::FLAG_BLUE);
    fill_rect(buf, w, h, PxRect { x: x + 8, y: y + 5, w: 5, h: 4 }, Win2kPalette::FLAG_YELLOW);
    // Trailing black pixel flag fragments.
    set_px(buf, w, h, x, y + 2, Win2kPalette::WINDOW_TEXT);
    set_px(buf, w, h, x, y + 7, Win2kPalette::WINDOW_TEXT);
    set_px(buf, w, h, x + 1, y + 4, Win2kPalette::WINDOW_TEXT);
}

fn draw_folder_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Crisp 14x12 yellow manila folder icon.
    fill_rect(buf, w, h, PxRect { x: x + 1, y, w: 5, h: 2 }, Win2kPalette::FOLDER_FILL);
    draw_hline(buf, w, h, x + 1, y, 5, Win2kPalette::FOLDER_OUTLINE);
    fill_rect(buf, w, h, PxRect { x, y: y + 2, w: 14, h: 9 }, Win2kPalette::FOLDER_FILL);
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 9, w: 12, h: 2 }, Win2kPalette::FOLDER_SHADE);
    draw_rect_outline(buf, w, h, PxRect { x, y: y + 2, w: 14, h: 9 }, Win2kPalette::FOLDER_OUTLINE);
    draw_hline(buf, w, h, x + 1, y + 3, 12, Win2kPalette::BTN_HIGHLIGHT);
}

fn draw_document_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let r = PxRect { x: x + 1, y, w: 11, h: 13 };
    fill_rect(buf, w, h, r, Win2kPalette::WINDOW_BG);
    draw_rect_outline(buf, w, h, r, Win2kPalette::BTN_DARK_SHADOW);
    draw_hline(buf, w, h, x + 3, y + 3, 6, Win2kPalette::BTN_SHADOW);
    draw_hline(buf, w, h, x + 3, y + 6, 7, Win2kPalette::BTN_SHADOW);
    draw_hline(buf, w, h, x + 3, y + 9, 5, Win2kPalette::BTN_SHADOW);
}

fn draw_warning_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    for row in 0..16 {
        let half = (row * 8) / 15;
        let lx = x + 8 - half;
        let span = half * 2 + 1;
        draw_hline(buf, w, h, lx, y + row, span, Win2kPalette::WARN_YELLOW);
        set_px(buf, w, h, lx, y + row, Win2kPalette::WINDOW_TEXT);
        set_px(buf, w, h, lx + span - 1, y + row, Win2kPalette::WINDOW_TEXT);
    }
    draw_hline(buf, w, h, x, y + 16, 17, Win2kPalette::WINDOW_TEXT);
    fill_rect(buf, w, h, PxRect { x: x + 7, y: y + 5, w: 3, h: 6 }, Win2kPalette::WINDOW_TEXT);
    fill_rect(buf, w, h, PxRect { x: x + 7, y: y + 12, w: 3, h: 2 }, Win2kPalette::WINDOW_TEXT);
}

/// Quick Launch Icon #1: Show Desktop (16x16 desk blotter + blue screen + yellow pencil).
fn draw_ql_show_desktop_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let blotter = PxRect { x: x + 1, y: y + 3, w: 13, h: 11 };
    fill_rect(buf, w, h, blotter, Win2kPalette::DESK_PAD);
    draw_rect_outline(buf, w, h, blotter, Win2kPalette::BTN_DARK_SHADOW);
    // Mini Win 2000 slate-blue desktop pad area.
    fill_rect(buf, w, h, PxRect { x: x + 3, y: y + 5, w: 9, h: 6 }, Win2kPalette::DESKTOP_BG);
    // Green desk corner accent.
    fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 11, w: 4, h: 2 }, Win2kPalette::DESK_GREEN);
    // Diagonal yellow pencil across the right edge.
    for i in 0..7 {
        set_px(buf, w, h, x + 9 + i / 2, y + 2 + i, Win2kPalette::IE_GOLD);
        set_px(buf, w, h, x + 10 + i / 2, y + 2 + i, Win2kPalette::FOLDER_OUTLINE);
    }
}

/// Quick Launch Icon #2: Launch Internet Explorer (16x16 blue `e` globe + gold swoosh).
fn draw_ql_ie_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Blue stylized 'e' body.
    fill_rect(buf, w, h, PxRect { x: x + 4, y: y + 2, w: 8, h: 12 }, Win2kPalette::IE_BLUE);
    fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 4, w: 12, h: 8 }, Win2kPalette::IE_BLUE);
    // Inner 'e' crossbar cutout.
    fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 5, w: 6, h: 2 }, Win2kPalette::BTN_HIGHLIGHT);
    fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 9, w: 8, h: 2 }, Win2kPalette::BTN_FACE);
    // Gold orbital ring swoosh.
    for i in 0..10 {
        set_px(buf, w, h, x + 2 + i, y + 12 - i, Win2kPalette::IE_GOLD);
        set_px(buf, w, h, x + 3 + i, y + 12 - i, Win2kPalette::IE_GOLD);
    }
}

/// Quick Launch Icon #3: Launch Outlook Express (16x16 white envelope + blue orbital arrow).
fn draw_ql_outlook_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let env = PxRect { x: x + 1, y: y + 4, w: 14, h: 9 };
    fill_rect(buf, w, h, env, Win2kPalette::WINDOW_BG);
    draw_rect_outline(buf, w, h, env, Win2kPalette::BTN_DARK_SHADOW);
    // Envelope V-flap.
    for i in 0..6 {
        set_px(buf, w, h, x + 2 + i, y + 5 + i / 2, Win2kPalette::BTN_SHADOW);
        set_px(buf, w, h, x + 13 - i, y + 5 + i / 2, Win2kPalette::BTN_SHADOW);
    }
    // Blue Outlook Express swoosh ribbon.
    fill_rect(buf, w, h, PxRect { x: x + 3, y: y + 2, w: 10, h: 2 }, Win2kPalette::MAIL_BLUE);
    fill_rect(buf, w, h, PxRect { x: x + 11, y: y + 9, w: 4, h: 3 }, Win2kPalette::MAIL_BLUE);
}

fn draw_tray_speaker_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // 12x12 classic Windows 2000 volume speaker glyph.
    fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 4, w: 3, h: 4 }, Win2kPalette::BTN_SHADOW);
    draw_vline(buf, w, h, x + 4, y + 3, 6, Win2kPalette::BTN_DARK_SHADOW);
    draw_vline(buf, w, h, x + 5, y + 2, 8, Win2kPalette::BTN_DARK_SHADOW);
    draw_vline(buf, w, h, x + 6, y + 1, 10, Win2kPalette::WINDOW_TEXT);
    // Sound wave arcs.
    set_px(buf, w, h, x + 8, y + 4, Win2kPalette::IE_BLUE);
    set_px(buf, w, h, x + 8, y + 7, Win2kPalette::IE_BLUE);
    set_px(buf, w, h, x + 9, y + 5, Win2kPalette::IE_BLUE);
    set_px(buf, w, h, x + 9, y + 6, Win2kPalette::IE_BLUE);
}

fn draw_vertical_banner_bars(buf: &mut [u8], w: usize, h: usize, banner_r: PxRect) {
    if banner_r.w < 16 || banner_r.h < 40 {
        return;
    }
    // Stylized crisp vertical "Windows 2000" bar lettering along the 21px Start sidebar.
    let bx = banner_r.x + 5;
    let by_bottom = banner_r.y + banner_r.h - 10;
    for i in 0..6 {
        let y = by_bottom - i * 10;
        if y < banner_r.y + 8 {
            break;
        }
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: bx,
                y,
                w: 10,
                h: 2,
            },
            Win2kPalette::BTN_FACE,
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: bx + 2,
                y: y - 4,
                w: 8,
                h: 2,
            },
            Win2kPalette::CAPTION_TEXT,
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
    fn embedded_rsrc_counts_match_pe() {
        assert_eq!(ALL_DIALOGS.len(), 3);
        assert_eq!(DLG_TRAY_GENERAL.controls.len(), 10);
        assert_eq!(DLG_TRAY_ADVANCED.controls.len(), 12);
        assert_eq!(DLG_FILE_NAME_WARNING.controls.len(), 6);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 28);

        assert_eq!(ALL_MENUS.len(), 4);
        assert_eq!(count_menu_items(MENU_START), 24);
        assert_eq!(count_menu_items(MENU_TASKBAR_CONTEXT), 12);
        assert_eq!(count_menu_items(MENU_PRINTER_TRAY), 2);
        assert_eq!(count_menu_items(MENU_TASKBAR_GROUP), 10);

        assert_eq!(ACCEL_MAIN.len(), 11);
        assert_eq!(STRING_TABLE.len(), 43);
        assert_eq!(load_string(509), Some("Windows Explorer"));
        assert_eq!(load_string(578), Some("Start"));
        assert_eq!(load_string(810), Some("Taskbar and Start Menu"));
    }

    #[test]
    fn dlgtemplate_hwnd_order_and_dlu_mapping() {
        let mut exp = Win2kExplorerRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = exp.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
                assert_eq!(hwnd.ex_style, ctrl.ex_style);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn wm_command_tray_dispatch_and_restrictions() {
        let mut exp = Win2kExplorerRecomp::default();

        assert!(exp.wm_command(TRAYCMD_START_BUTTON));
        assert!(exp.start_menu_open);
        assert!(exp.start_button_hwnd.checked);
        assert!(exp.wm_command(TRAYCMD_START_HOTKEY));
        assert!(!exp.start_menu_open);

        assert!(exp.wm_command(TRAYCMD_CASCADE));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::Cascade));
        assert!(exp.wm_command(TRAYCMD_TILE_HORZ));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::Tile));
        assert!(exp.wm_command(TRAYCMD_MINIMIZE_ALL));
        assert_eq!(exp.last_undo_action, Some(TrayUndoAction::MinimizeAll));
        assert_ne!(exp.tray_flags & TRAY_FLAG_MINIMIZED_ALL, 0);
        assert!(exp.wm_command(TRAYCMD_UNDO_MINIMIZE_ALL));
        assert_eq!(exp.last_undo_action, None);
        assert_eq!(exp.tray_flags & TRAY_FLAG_MINIMIZED_ALL, 0);

        assert!(exp.wm_command(TRAYCMD_TASKMAN));
        assert!(exp.wm_command(TRAYCMD_ADJUST_TIME));
        assert!(exp.wm_command(TRAYCMD_CONTROLS));
        assert!(exp.wm_command(TRAYCMD_PRINTERS));
        assert!(exp.wm_command(TRAYCMD_HELP));
        assert!(exp.wm_command(TRAYCMD_WINSECURITY));
        assert!(exp.wm_command(TRAYCMD_SHUTDOWN));
        assert!(exp.wm_command(TRAYCMD_SEARCH_EXT_FIRST + 2));

        // Focus cycling (TRAYCMD_CYCLE_FOCUS = 41008)
        assert_eq!(exp.focus_region, TrayFocusRegion::TaskBand);
        assert!(exp.wm_command(TRAYCMD_CYCLE_FOCUS));
        assert_eq!(exp.focus_region, TrayFocusRegion::TrayNotify);
        assert!(exp.wm_command(TRAYCMD_CYCLE_FOCUS));
        assert_eq!(exp.focus_region, TrayFocusRegion::StartButton);

        // Policy restrictions (REST_NORUN, REST_NOSETTASKBAR, REST_NOFIND)
        exp.restrictions.no_run = true;
        assert!(!exp.wm_command(TRAYCMD_RUN));
        exp.restrictions.no_set_taskbar = true;
        assert!(!exp.wm_command(TRAYCMD_PROPERTIES));
        exp.restrictions.no_find = true;
        assert!(!exp.wm_command(TRAYCMD_FIND_FILES));
        assert!(!exp.wm_command(TRAYCMD_SEARCH_EXT_FIRST));
    }

    #[test]
    fn dialog_general_advanced_and_filename_warning_procs() {
        let mut exp = Win2kExplorerRecomp::default();

        // Dialog 6 (General) opened via TRAYCMD_PROPERTIES (413)
        assert!(exp.wm_command(TRAYCMD_PROPERTIES));
        assert_eq!(exp.active_dialog().unwrap().dialog_res_id, IDD_TRAY_GENERAL);
        assert!(exp.dialog_general_command(IDC_TRAYOPTAUTOHIDE));
        assert!(exp.dialog_general_command(IDC_TRAYOPTSMALLICONS));
        assert!(exp.dialog_general_command(IDC_TRAYOPTSHOWCLOCK));
        assert!(exp.dialog_general_command(IDC_INTELLIMENUS));
        assert!(exp.apply_general_dialog());
        assert!(exp.auto_hide());
        assert!(exp.small_start_icons());
        assert!(!exp.show_clock());
        assert!(!exp.tray_clock_hwnd.visible);
        assert!(!exp.personalized_menus);

        // Dialog 9 (Advanced)
        exp.open_dialog(IDD_TRAY_ADVANCED).expect("advanced opens");
        assert!(exp.dialog_advanced_command(IDC_RESORT));
        assert!(exp.start_menu_sorted);
        assert!(exp.dialog_advanced_command(IDC_KILLDOCUMENTS));
        assert!(exp.recent_documents.is_empty());
        let clear_btn = exp
            .active_dialog()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDC_KILLDOCUMENTS)
            .unwrap();
        assert!(!clear_btn.enabled);
        assert!(exp.apply_advanced_dialog());

        // Dialog 20 (File Name Warning)
        exp.open_filename_warning(r"C:\Program", r"C:\Program1");
        let text = exp
            .active_dialog()
            .unwrap()
            .get_dlg_item_text(IDC_WARNING_TEXT)
            .unwrap();
        assert!(text.contains(r#""C:\Program""#));
        assert!(text.contains(r#""C:\Program1""#));
        let rgba = exp.render_active_dialog_rgba32(420, 140).expect("renders");
        assert_eq!(rgba.len(), 420 * 140 * 4);
        assert_eq!(exp.dialog_filename_warning_command(IDC_SKIP_FILENAME_CHECK), None);
        assert!(exp.skip_filename_check);
        assert_eq!(exp.dialog_filename_warning_command(IDC_RENAME), Some(IDC_RENAME));
        assert_eq!(exp.last_dialog_result, Some(IDC_RENAME));
        assert!(exp.active_dialog().is_none());

        // Accelerators (res ID 251)
        assert_eq!(exp.translate_accelerator(0x0010, 0x0073), Some(TRAYCMD_START_HOTKEY as u16));
        assert_eq!(exp.translate_accelerator(0x0013, 0x000D), Some(TRAYCMD_PROPERTIES as u16));
        assert_eq!(exp.translate_accelerator(0x000B, 0x005A), Some(TRAYCMD_UNDO_MINIMIZE_ALL as u16));
        assert_eq!(exp.translate_accelerator(0x0003, 0x0074), Some(TRAYCMD_REFRESH as u16));
        assert_eq!(exp.translate_accelerator(0x0003, 0x0072), Some(TRAYCMD_FIND_FILES as u16));
        assert_eq!(exp.translate_accelerator(0x0093, 0x004D), Some(TRAYCMD_MINIMIZE_ALL_HOTKEY as u16));
    }

    fn px_at(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn win2k_titlebar_exact_gradient_active_and_inactive() {
        let mut exp = Win2kExplorerRecomp::default();
        let (w, h) = (520u32, 340u32);
        let tb = Win2kExplorerRecomp::titlebar_rect(w, h);
        assert_eq!(tb.h, WIN2K_TITLEBAR_HEIGHT);

        let active_buf = exp.render_explorer_window_rgba32(w, h);
        assert_eq!(active_buf.len(), (w * h * 4) as usize);

        // Exact #0A246A at left edge and #A6CAF0 at right edge of active titlebar.
        let left_px = px_at(&active_buf, w, tb.x as u32, tb.y as u32);
        let mid_px = px_at(&active_buf, w, (tb.x + tb.w / 2) as u32, tb.y as u32);
        let right_px = px_at(&active_buf, w, (tb.x + tb.w - 1) as u32, tb.y as u32);
        assert_eq!(left_px, Win2kPalette::TITLEBAR_ACTIVE_LEFT);
        assert_eq!(right_px, Win2kPalette::TITLEBAR_ACTIVE_RIGHT);
        assert!(left_px[0] < mid_px[0] && mid_px[0] < right_px[0]);
        assert!(left_px[1] < mid_px[1] && mid_px[1] < right_px[1]);
        assert!(left_px[2] < mid_px[2] && mid_px[2] < right_px[2]);

        // Inactive titlebar uses #808080 -> #C0C0C0 gradient.
        exp.chrome.active = false;
        let inactive_buf = exp.render_explorer_window_rgba32(w, h);
        assert_eq!(
            px_at(&inactive_buf, w, tb.x as u32, tb.y as u32),
            Win2kPalette::TITLEBAR_INACTIVE_LEFT
        );
        assert_eq!(
            px_at(&inactive_buf, w, (tb.x + tb.w - 1) as u32, tb.y as u32),
            Win2kPalette::TITLEBAR_INACTIVE_RIGHT
        );

        // All 3 embedded PE dialogs render with the exact #0A246A -> #A6CAF0 active titlebar.
        exp.chrome.active = true;
        for &res_id in &[IDD_TRAY_GENERAL, IDD_TRAY_ADVANCED, IDD_FILE_NAME_WARNING] {
            exp.open_dialog(res_id);
            let dlg_buf = exp.render_active_dialog_rgba32(420, 320).expect("dialog renders");
            let dtb = Win2kExplorerRecomp::titlebar_rect(420, 320);
            assert_eq!(
                px_at(&dlg_buf, 420, dtb.x as u32, dtb.y as u32),
                Win2kPalette::TITLEBAR_ACTIVE_LEFT
            );
            assert_eq!(
                px_at(&dlg_buf, 420, (dtb.x + dtb.w - 1) as u32, dtb.y as u32),
                Win2kPalette::TITLEBAR_ACTIVE_RIGHT
            );
        }
    }

    #[test]
    fn win2k_taskbar_three_icon_quick_launch_and_hover_bevel() {
        let mut exp = Win2kExplorerRecomp::default();
        let (w, h) = (640u32, 28u32);
        let ql = Win2kExplorerRecomp::quick_launch_rects(w, h);
        assert_eq!(ql.len(), WIN2K_QUICK_LAUNCH_ICON_COUNT);
        assert_eq!(ql[0].w, 22);
        assert_eq!(ql[1].w, 22);
        assert_eq!(ql[2].w, 22);
        assert_eq!(ql[0].x + ql[0].w, ql[1].x);
        assert_eq!(ql[1].x + ql[1].w, ql[2].x);

        let buf = exp.render_taskbar_rgba32(w, h);
        assert_eq!(buf.len(), (w * h * 4) as usize);

        // Raised 2px taskbar top edge (#E6E3DC over #FFFFFF).
        assert_eq!(px_at(&buf, w, 200, 0), Win2kPalette::BTN_LIGHT);
        assert_eq!(px_at(&buf, w, 200, 1), Win2kPalette::BTN_HIGHLIGHT);

        // Quick Launch rebar gripper at x = 61..63.
        assert_eq!(px_at(&buf, w, 61, 5), Win2kPalette::BTN_HIGHLIGHT);
        assert_eq!(px_at(&buf, w, 63, 10), Win2kPalette::BTN_SHADOW);

        // Verify distinct authentic colors in each of the 3 Quick Launch icon slots.
        let count_color = |r: PxRect, target: [u8; 4]| -> usize {
            let mut count = 0;
            for py in r.y..(r.y + r.h) {
                for px in r.x..(r.x + r.w) {
                    if px_at(&buf, w, px as u32, py as u32) == target {
                        count += 1;
                    }
                }
            }
            count
        };
        assert!(count_color(ql[0], Win2kPalette::DESKTOP_BG) >= 20, "Show Desktop mini screen");
        assert!(count_color(ql[0], Win2kPalette::DESK_GREEN) >= 4, "Show Desktop desk corner");
        assert!(count_color(ql[1], Win2kPalette::IE_BLUE) >= 30, "IE blue globe");
        assert!(count_color(ql[1], Win2kPalette::IE_GOLD) >= 10, "IE gold swoosh");
        assert!(count_color(ql[2], Win2kPalette::WINDOW_BG) >= 30, "Outlook Express envelope");
        assert!(count_color(ql[2], Win2kPalette::MAIL_BLUE) >= 15, "Outlook Express blue swoosh");

        // Flat-hover 1px raised bevel on Quick Launch icon #1 when hovered.
        exp.chrome.quick_launch_hovered = Some(1);
        let hover_buf = exp.render_taskbar_rgba32(w, h);
        let r1 = ql[1];
        assert_eq!(px_at(&hover_buf, w, r1.x as u32, r1.y as u32), Win2kPalette::BTN_HIGHLIGHT);
        assert_eq!(
            px_at(&hover_buf, w, (r1.x + r1.w - 1) as u32, (r1.y + r1.h - 1) as u32),
            Win2kPalette::BTN_SHADOW
        );
    }

    #[test]
    fn win2k_taskbar_centered_sunken_tray_clock_and_toggle() {
        let mut exp = Win2kExplorerRecomp::default();
        let (w, h) = (640u32, 28u32);

        let tray_r = exp.tray_notify_rect(w, h);
        let clock_r = exp.tray_clock_rect(w, h).expect("clock rect visible by default");

        // Verify clock text rect is symmetrically centered horizontally and vertically inside its slot.
        let slot_left = tray_r.x + 18;
        let slot_right = tray_r.x + tray_r.w - 2;
        let left_pad = clock_r.x - slot_left;
        let right_pad = slot_right - (clock_r.x + clock_r.w);
        assert!((left_pad - right_pad).abs() <= 1, "clock must be horizontally centered");
        let top_pad = clock_r.y - tray_r.y;
        let bottom_pad = (tray_r.y + tray_r.h) - (clock_r.y + clock_r.h);
        assert!((top_pad - bottom_pad).abs() <= 1, "clock must be vertically centered");

        let with_clock = exp.render_taskbar_rgba32(w, h);
        // Sunken 1px WS_EX_STATICEDGE border: top/left #808080, bottom/right #FFFFFF.
        assert_eq!(
            px_at(&with_clock, w, (tray_r.x + 10) as u32, tray_r.y as u32),
            Win2kPalette::BTN_SHADOW
        );
        assert_eq!(
            px_at(&with_clock, w, tray_r.x as u32, (tray_r.y + 8) as u32),
            Win2kPalette::BTN_SHADOW
        );
        assert_eq!(
            px_at(&with_clock, w, (tray_r.x + 10) as u32, (tray_r.y + tray_r.h - 1) as u32),
            Win2kPalette::BTN_HIGHLIGHT
        );
        assert_eq!(
            px_at(&with_clock, w, (tray_r.x + tray_r.w - 1) as u32, (tray_r.y + 8) as u32),
            Win2kPalette::BTN_HIGHLIGHT
        );

        // Crisp black clock digits rendered inside clock_r.
        let mut clock_px = 0usize;
        for py in clock_r.y..(clock_r.y + clock_r.h) {
            for px in clock_r.x..(clock_r.x + clock_r.w) {
                if px_at(&with_clock, w, px as u32, py as u32) == Win2kPalette::WINDOW_TEXT {
                    clock_px += 1;
                }
            }
        }
        assert!(clock_px > 15, "expected crisp clock digits inside sunken tray well");

        // Hiding the clock via Dialog 6 shrinks the tray well and removes clock digits.
        assert!(exp.wm_command(TRAYCMD_PROPERTIES));
        assert!(exp.dialog_general_command(IDC_TRAYOPTSHOWCLOCK));
        assert!(exp.apply_general_dialog());
        exp.close_dialog();
        assert!(exp.tray_clock_rect(w, h).is_none());
        assert!(exp.tray_notify_rect(w, h).w < tray_r.w);

        let without_clock = exp.render_taskbar_rgba32(w, h);
        assert_ne!(with_clock, without_clock);
        assert_eq!(
            px_at(&without_clock, w, (tray_r.x + 2) as u32, tray_r.y as u32),
            Win2kPalette::BTN_FACE
        );
    }

    #[test]
    fn win2k_desktop_start_menu_banner_and_zero_dimension_safety() {
        let mut exp = Win2kExplorerRecomp::default();
        assert!(exp.render_rgba32(0, 0).is_empty());
        assert!(exp.render_taskbar_rgba32(0, 28).is_empty());
        assert!(exp.render_desktop_rgba32(640, 0).is_empty());

        // render_rgba32 dispatches to taskbar when height <= 36 and Explorer window otherwise.
        assert_eq!(exp.render_rgba32(640, 28), exp.render_taskbar_rgba32(640, 28));
        assert_eq!(exp.render_rgba32(480, 320), exp.render_explorer_window_rgba32(480, 320));

        // Open Start menu and render desktop.
        assert!(exp.wm_command(TRAYCMD_START_BUTTON));
        let (w, h) = (640u32, 480u32);
        let buf = exp.render_desktop_rgba32(w, h);
        assert_eq!(buf.len(), (w * h * 4) as usize);

        // Authentic Windows 2000 slate blue #3A6EA5 desktop visible in top-left corner.
        assert_eq!(px_at(&buf, w, 2, 2), Win2kPalette::DESKTOP_BG);

        // 21px vertical Start menu banner uses #0A246A at top and #A6CAF0 at bottom.
        let tb_y = h - WIN2K_TASKBAR_HEIGHT as u32;
        let menu_h = 196u32;
        let banner_top_y = tb_y - menu_h + 2;
        let banner_bot_y = tb_y - 3;
        assert_eq!(px_at(&buf, w, 5, banner_top_y), Win2kPalette::TITLEBAR_ACTIVE_LEFT);
        assert_eq!(px_at(&buf, w, 5, banner_bot_y), Win2kPalette::TITLEBAR_ACTIVE_RIGHT);
    }
}
