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

    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        self.active_dialog
            .as_ref()
            .map(|d| d.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]))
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
}
