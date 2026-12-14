//! Reassembled Windows Millennium Edition Explorer (`EXPLORER.EXE`, 225280 bytes, x86, entry 0xA2BF).
//!
//! All 3 `RT_DIALOG` templates (28 controls), all 4 `RT_MENU` trees (res IDs 204, 205, 207, 209),
//! the `RT_ACCELERATOR` table (res ID 251, 11 entries), and all 36 `RT_STRING` entries are
//! embedded verbatim from the authentic Windows PE `.rsrc` section.
//!
//! Entry, window class, and dialog dispatch addresses verified via IDA Pro:
//! - `start` (`0x40A2BF`) -> `WinMain` (`0x40A352`) -> `sub_408DFC` (`SHCreateDesktop` `0x407F86`) + `SHDesktopMessageLoop` (`0x406E09`)
//! - `Shell_TrayWnd` registration (`0x408E4C`) -> `TrayWndProc` (`0x40254A`) -> `CTray::_HandleCommand` (`0x4034BF`)
//! - `TrayNotifyWnd` registration (`0x4093A2`) -> `TrayNotifyWndProc` (`0x40AA83`)
//! - `TrayClockWClass` registration (`0x40944D`) -> `ClockWndProc` (`0x40AF13`)
//! - `MSTaskSwWClass` registration (`0x407A19`) -> `TaskSwWndProc` (`0x40155C`)
//! - `RegAppsWait` registration (`0x4097B8`) -> `RegAppsWaitWndProc` (`0x40989E`)
//! - `IDD_TRAY_GENERAL` (6) `DlgProc` (`0x410080`, Apply `0x40FCF7`)
//! - `IDD_TRAY_ADVANCED` (9) `DlgProc` (`0x40D82B`, Init `0x40D713`)
//! - `IDD_FILE_NAME_WARNING` (20) `DlgProc` (`0x4114A1`)

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

/// Authentic Windows Millennium Edition (Classic 2000/ME) RGBA32 system colors.
pub struct WinMePalette;

impl WinMePalette {
    /// Active titlebar horizontal gradient start (`#0A246A`).
    pub const TITLEBAR_ACTIVE_LEFT: [u8; 4] = [0x0A, 0x24, 0x6A, 0xFF];
    /// Active titlebar horizontal gradient end (`#A6CAF0`).
    pub const TITLEBAR_ACTIVE_RIGHT: [u8; 4] = [0xA6, 0xCA, 0xF0, 0xFF];
    /// Inactive titlebar horizontal gradient start (`#808080`).
    pub const TITLEBAR_INACTIVE_LEFT: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
    /// Inactive titlebar horizontal gradient end (`#C0C0C0`).
    pub const TITLEBAR_INACTIVE_RIGHT: [u8; 4] = [0xC0, 0xC0, 0xC0, 0xFF];
    /// Active caption text (`#FFFFFF`).
    pub const CAPTION_TEXT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    /// Inactive caption text (`#D4D0C8`).
    pub const INACTIVE_CAPTION_TEXT: [u8; 4] = [0xD4, 0xD0, 0xC8, 0xFF];
    /// Classic Win ME 3D face (`#D4D0C8`).
    pub const BTN_FACE: [u8; 4] = [0xD4, 0xD0, 0xC8, 0xFF];
    /// Classic 3D outer highlight (`#FFFFFF`).
    pub const BTN_HIGHLIGHT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    /// Classic 3D inner light (`#DFDDD8`).
    pub const BTN_LIGHT: [u8; 4] = [0xDF, 0xDD, 0xD8, 0xFF];
    /// Classic 3D inner shadow (`#808080`).
    pub const BTN_SHADOW: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
    /// Classic 3D outer dark shadow (`#404040`).
    pub const BTN_DKSHADOW: [u8; 4] = [0x40, 0x40, 0x40, 0xFF];
    /// Window client interior (`#FFFFFF`).
    pub const WINDOW_BG: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    /// Window and control foreground text (`#000000`).
    pub const WINDOW_TEXT: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
    /// Disabled / grayed text (`#808080`).
    pub const GRAY_TEXT: [u8; 4] = [0x80, 0x80, 0x80, 0xFF];
    /// Selection and menu highlight (`#0A246A`).
    pub const HIGHLIGHT: [u8; 4] = [0x0A, 0x24, 0x6A, 0xFF];
    /// Selection and menu highlighted text (`#FFFFFF`).
    pub const HIGHLIGHT_TEXT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
    /// Default Win ME desktop background (`#3A6EA5`).
    pub const DESKTOP_BG: [u8; 4] = [0x3A, 0x6E, 0xA5, 0xFF];
    /// Classic yellow folder fill (`#F8DC78`) and outline (`#9C7820`).
    pub const FOLDER_FILL: [u8; 4] = [0xF8, 0xDC, 0x78, 0xFF];
    pub const FOLDER_EDGE: [u8; 4] = [0x9C, 0x78, 0x20, 0xFF];
    /// Classic icon accent colors.
    pub const ICON_GREEN: [u8; 4] = [0x2C, 0x8C, 0x3C, 0xFF];
    pub const ICON_BLUE: [u8; 4] = [0x1E, 0x5A, 0xA8, 0xFF];
    pub const ICON_RED: [u8; 4] = [0xD0, 0x30, 0x20, 0xFF];
    pub const ICON_YELLOW: [u8; 4] = [0xF0, 0xC8, 0x20, 0xFF];
}

// Win ME Standard Buttons toolbar command IDs.
pub const TB_CMD_BACK: u32 = 1001;
pub const TB_CMD_FORWARD: u32 = 1002;
pub const TB_CMD_UP: u32 = 1003;
pub const TB_CMD_SEARCH: u32 = 1004;
pub const TB_CMD_FOLDERS: u32 = 1005;
pub const TB_CMD_HISTORY: u32 = 1006;
pub const TB_CMD_VIEWS: u32 = 1007;

/// Visual state for a Win ME `TBSTYLE_FLAT` toolbar button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolbarButtonState {
    /// Blends flat into the `#D4D0C8` rebar band with no border.
    Normal,
    /// Mouse hover: crisp 1px raised bevel (`#FFFFFF` top/left, `#808080` bottom/right).
    Hot,
    /// Pressed or toggled: crisp 1px sunken bevel (`#808080` top/left, `#FFFFFF` bottom/right), content shifted +1px.
    Pressed,
    /// Disabled: flat with embossed `#FFFFFF`/`#808080` icon and label.
    Disabled,
}

/// Crisp vector/pixel icon drawn inside a Win ME Explorer toolbar button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolbarIconKind {
    Back,
    Forward,
    Up,
    Search,
    Folders,
    History,
    Views,
    Go,
}

/// Descriptor for a single Win ME Explorer Standard Buttons toolbar item.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WinMeToolbarButton {
    pub id: u32,
    pub label: String,
    pub icon: ToolbarIconKind,
    pub state: ToolbarButtonState,
    pub has_dropdown: bool,
    pub separator_before: bool,
}

/// Single details-view row in the Win ME Explorer right pane.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WinMeFileRow {
    pub name: String,
    pub size: String,
    pub file_type: String,
    pub modified: String,
    pub is_folder: bool,
    pub selected: bool,
}

/// Interactive visual chrome state for the Win ME Explorer window.
#[derive(Clone, Debug)]
pub struct WinMeExplorerChrome {
    pub active: bool,
    pub title: String,
    pub address: String,
    pub status_text: String,
    pub hovered_menu_index: Option<usize>,
    pub hovered_toolbar_id: Option<u32>,
    pub pressed_toolbar_id: Option<u32>,
    pub toolbar_buttons: Vec<WinMeToolbarButton>,
    pub folders_pane_visible: bool,
    pub files: Vec<WinMeFileRow>,
}

impl Default for WinMeExplorerChrome {
    fn default() -> Self {
        Self {
            active: true,
            title: load_string(509).unwrap_or("Windows Explorer").to_string(),
            address: r"C:\WINDOWS".to_string(),
            status_text: "4 object(s) (Disk free space: 1.84 GB)".to_string(),
            hovered_menu_index: None,
            hovered_toolbar_id: None,
            pressed_toolbar_id: None,
            toolbar_buttons: vec![
                WinMeToolbarButton {
                    id: TB_CMD_BACK,
                    label: "Back".to_string(),
                    icon: ToolbarIconKind::Back,
                    state: ToolbarButtonState::Normal,
                    has_dropdown: true,
                    separator_before: false,
                },
                WinMeToolbarButton {
                    id: TB_CMD_FORWARD,
                    label: "Forward".to_string(),
                    icon: ToolbarIconKind::Forward,
                    state: ToolbarButtonState::Disabled,
                    has_dropdown: true,
                    separator_before: false,
                },
                WinMeToolbarButton {
                    id: TB_CMD_UP,
                    label: "Up".to_string(),
                    icon: ToolbarIconKind::Up,
                    state: ToolbarButtonState::Normal,
                    has_dropdown: false,
                    separator_before: false,
                },
                WinMeToolbarButton {
                    id: TB_CMD_SEARCH,
                    label: "Search".to_string(),
                    icon: ToolbarIconKind::Search,
                    state: ToolbarButtonState::Normal,
                    has_dropdown: false,
                    separator_before: true,
                },
                WinMeToolbarButton {
                    id: TB_CMD_FOLDERS,
                    label: "Folders".to_string(),
                    icon: ToolbarIconKind::Folders,
                    state: ToolbarButtonState::Pressed,
                    has_dropdown: false,
                    separator_before: false,
                },
                WinMeToolbarButton {
                    id: TB_CMD_HISTORY,
                    label: "History".to_string(),
                    icon: ToolbarIconKind::History,
                    state: ToolbarButtonState::Normal,
                    has_dropdown: false,
                    separator_before: false,
                },
                WinMeToolbarButton {
                    id: TB_CMD_VIEWS,
                    label: "Views".to_string(),
                    icon: ToolbarIconKind::Views,
                    state: ToolbarButtonState::Normal,
                    has_dropdown: true,
                    separator_before: true,
                },
            ],
            folders_pane_visible: true,
            files: vec![
                WinMeFileRow {
                    name: "Desktop".to_string(),
                    size: String::new(),
                    file_type: "File Folder".to_string(),
                    modified: "6/8/2000 5:00 PM".to_string(),
                    is_folder: true,
                    selected: false,
                },
                WinMeFileRow {
                    name: "SYSTEM".to_string(),
                    size: String::new(),
                    file_type: "File Folder".to_string(),
                    modified: "6/8/2000 5:00 PM".to_string(),
                    is_folder: true,
                    selected: false,
                },
                WinMeFileRow {
                    name: "EXPLORER.EXE".to_string(),
                    size: "220 KB".to_string(),
                    file_type: "Application".to_string(),
                    modified: "6/8/2000 5:00 PM".to_string(),
                    is_folder: false,
                    selected: true,
                },
                WinMeFileRow {
                    name: "WIN.INI".to_string(),
                    size: "4 KB".to_string(),
                    file_type: "Configuration Settings".to_string(),
                    modified: "6/8/2000 5:02 PM".to_string(),
                    is_folder: false,
                    selected: false,
                },
            ],
        }
    }
}

pub const PE_FILE_NAME: &str = "EXPLORER.EXE";
pub const PE_IMAGE_BYTES: usize = 225_280;
pub const PE_ENTRY_RVA: u32 = 0xA2BF;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;

// Authentic EXPLORER.EXE WM_COMMAND identifiers (CTray::_HandleCommand at 0x4034BF, Menus 204/205/207/209, Accel 251).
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
pub const TRAYCMD_DIALUP_NETWORKING: u32 = 557;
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
pub const IDC_STARTMENU_OPTIONS_LABEL: u32 = 1132;

// Dialog 20 (File Name Warning) control IDs.
pub const IDIGNORE: u32 = 5;
pub const IDC_RENAME: u32 = 1006;
pub const IDC_WARNING_TEXT: u32 = 1007;
pub const IDC_SKIP_FILENAME_CHECK: u32 = 4610;

// Tray state flags mirroring dword_419044, dword_419048, dword_419070, dword_419094, dword_4190A4, and dword_419164.
pub const TRAY_FLAG_ALWAYS_ON_TOP: u32 = 0x0000_0001;
pub const TRAY_FLAG_SMALL_ICONS: u32 = 0x0000_0002;
pub const TRAY_FLAG_HIDE_CLOCK: u32 = 0x0000_1000;
pub const TRAY_FLAG_USE_HELPCTR: u32 = 0x0020_0000;
pub const TRAY_FLAG_MINIMIZED_ALL: u32 = 0x0200_0000;
pub const ABS_AUTOHIDE: u32 = 0x0000_0001;

// TrayNotifyWnd (sub_40AA83) and TrayWndProc (sub_40254A) private messages.
pub const TNM_HIDECLOCK: u32 = 0x0402;
pub const TNM_ASYNCINFOTIP: u32 = 0x0403;
pub const TM_REFRESH: u32 = 0x0561;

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
        text: "Use &personalized menus",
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
        text: "Start menu",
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
        text: "S&tart menu and Taskbar options",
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
                        id: 557,
                        flags: 0x0000,
                        text: "Dial-Up &Networking",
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
                        text: "&Taskbar and Start Menu",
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
    (516, "%1!ld! document(s) pending for %2"),
    (517, "%s (error)"),
    (518, "Taskbar"),
    (524, "Desktop"),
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
    (701, "Windows was unable to change the display settings for the new configuration.  Return the computer to the previous state, shut down Windows, and restart the computer in the desired configuration."),
    (702, "There may be a problem with your display settings if you continue. To safely change to a new configuration, you should shut down Windows and restart the computer in the desired configuration. Do you want to continue anyway?"),
    (705, "A toolbar is already hidden on this side of your screen.\nYou can have only one auto-hide toolbar per side."),
    (711, "You cannot drag an item onto a button on the taskbar.\n\nHowever, if you do this without releasing the mouse button, the window will open and you can then drag the item into the window."),
    (716, " (Common)"),
    (717, "This pre-release version of \"Internet Explorer 4.0\" Desktop/Explorer has expired. Please update to the latest release of \"Internet Explorer 4.0\" from WWW.MICROSOFT.COM"),
    (722, "Run"),
    (730, "&Log Off..."),
    (732, "helpctr.exe"),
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
    OpenHelp(&'static str),
    OpenShellFolder(u32),
    OpenShutDownDialog,
    OpenSearchExtension(u16),
    Synchronize,
    OpenDialUpNetworking,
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

/// Live Windows Millennium Edition `EXPLORER.EXE` shell state machine reassembled from
/// `TrayWndProc` (`0x40254A`), `CTray::_HandleCommand` (`0x4034BF`),
/// `TrayNotifyWndProc` (`0x40AA83`), and the 3 `DlgProc`s (`0x410080`, `0x40D82B`, `0x4114A1`).
#[derive(Clone, Debug)]
pub struct WinMeExplorerRecomp {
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
    pub chrome: WinMeExplorerChrome,
    next_dialog_hwnd: u32,
}

impl Default for WinMeExplorerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinMeExplorerRecomp {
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
            tray_flags: TRAY_FLAG_ALWAYS_ON_TOP | TRAY_FLAG_USE_HELPCTR,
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
            chrome: WinMeExplorerChrome::default(),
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
                // Mirrors sub_410080 WM_INITDIALOG (0x4100F5..0x4101A4).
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
                // Mirrors sub_40D82B / sub_40D713 WM_INITDIALOG.
                let has_recent = !self.recent_documents.is_empty();
                for c in &mut tree.children {
                    if c.control_id == IDC_KILLDOCUMENTS {
                        c.enabled = has_recent;
                    }
                }
            }
            IDD_FILE_NAME_WARNING => {
                // Mirrors sub_4114A1 WM_INITDIALOG (0x411507..0x411564).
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

    /// Dispatches `TrayNotifyWnd` private messages (`sub_40AA83`).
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

    /// Dispatches `Shell_TrayWnd` private messages (`sub_40254A`).
    pub fn tray_private_message(&mut self, msg: u32) -> bool {
        match msg {
            TM_REFRESH => self.wm_command(TRAYCMD_REFRESH),
            _ => false,
        }
    }

    /// Reassembled `CTray::_HandleCommand` (`0x4034BF`) plus Menu 204/205/207/209 dispatch.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            TRAYCMD_START_BUTTON | TRAYCMD_START_HOTKEY => {
                // 0x130 posts 0x132; 0x131 focuses tray and toggles Start button state.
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
            TRAYCMD_HELP => {
                // Mirrors 0x4128E1..0x412909: Help and Support Center ("helpctr.exe", res 732) or windows.hlp.
                let target = if (self.tray_flags & TRAY_FLAG_USE_HELPCTR) != 0 {
                    load_string(732).unwrap_or("helpctr.exe")
                } else {
                    "windows.hlp"
                };
                self.pending_actions.push(ExplorerAction::OpenHelp(target));
                true
            }
            TRAYCMD_CONTROLS => {
                // CSIDL_CONTROLS = 3 (sub_4120C1).
                self.pending_actions.push(ExplorerAction::OpenShellFolder(3));
                true
            }
            TRAYCMD_PRINTERS => {
                // CSIDL_PRINTERS = 4 (sub_4120C1).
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
            TRAYCMD_DIALUP_NETWORKING => {
                self.pending_actions
                    .push(ExplorerAction::OpenDialUpNetworking);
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

    /// Toggles a checkbox inside Dialog 6 (`General`, `sub_410080` WM_COMMAND).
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

    /// Applies Dialog 6 (`General`, `PSN_APPLY` -> `sub_40FCF7`) to the taskbar state.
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
            self.tray_private_message(TM_REFRESH);
        }

        true
    }

    /// Dispatches `WM_COMMAND` inside Dialog 9 (`Advanced`, `sub_40D82B`).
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

    /// Applies Dialog 9 (`Advanced`, `PSN_APPLY` in `sub_40D82B`), posting `TM_REFRESH` (`0x561`).
    pub fn apply_advanced_dialog(&mut self) -> bool {
        let is_advanced = self
            .active_dialog
            .as_ref()
            .map(|d| d.dialog_res_id == IDD_TRAY_ADVANCED)
            .unwrap_or(false);
        if !is_advanced {
            return false;
        }
        self.tray_private_message(TM_REFRESH);
        self.pending_actions
            .push(ExplorerAction::BroadcastSettingChange);
        true
    }

    /// Dispatches `WM_COMMAND` inside Dialog 20 (`File Name Warning`, `sub_4114A1`).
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

    /// Sets which Standard Buttons toolbar item is currently hovered (`TBSTYLE_FLAT` hot state).
    pub fn set_toolbar_hover(&mut self, button_id: Option<u32>) {
        self.chrome.hovered_toolbar_id = button_id;
    }

    /// Sets which Standard Buttons toolbar item is currently pressed.
    pub fn set_toolbar_pressed(&mut self, button_id: Option<u32>) {
        self.chrome.pressed_toolbar_id = button_id;
    }

    /// Sets whether the Explorer window caption bar renders in active (`#0A246A -> #A6CAF0`)
    /// or inactive (`#808080 -> #C0C0C0`) state.
    pub fn set_window_active(&mut self, active: bool) {
        self.chrome.active = active;
    }

    /// Returns the exact titlebar rectangle for a Win ME Explorer window of `(width, height)`.
    pub fn titlebar_rect(width: u32, height: u32) -> PxRect {
        let w = (width as i32 - 6).max(0);
        let h = if height >= 24 { 18 } else { (height as i32 - 6).max(0) };
        PxRect { x: 3, y: 3, w, h }
    }

    /// Computes exact bounding rectangles for each Standard Buttons toolbar item at `width`.
    pub fn toolbar_button_rects(&self, width: u32) -> Vec<(u32, PxRect)> {
        let mut rects = Vec::with_capacity(self.chrome.toolbar_buttons.len());
        let band_y = 43; // 3px border + 18px titlebar + 1px gap + 19px menubar + 2px etched rule
        let max_right = (width as i32 - 36).max(16); // Reserve right throbber box
        let mut x = 14; // 3px frame + 11px rebar gripper
        for btn in &self.chrome.toolbar_buttons {
            if btn.separator_before {
                x += 8;
            }
            let text_w = measure_text_px(&btn.label, TextStyle::regular(11.0));
            let base_w = (text_w + 14).max(40);
            let btn_w = if btn.has_dropdown { base_w + 10 } else { base_w };
            if x + btn_w > max_right {
                break;
            }
            rects.push((
                btn.id,
                PxRect {
                    x,
                    y: band_y + 2,
                    w: btn_w,
                    h: 32,
                },
            ));
            x += btn_w + 1;
        }
        rects
    }

    /// Renders the active dialog if one is open, otherwise renders the Win ME Explorer window.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg_buf) = self.render_active_dialog_rgba32(width, height) {
            return dlg_buf;
        }
        self.render_explorer_window_rgba32(width, height)
    }

    /// Renders the currently open Win ME dialog (`IDD_TRAY_GENERAL`, `IDD_TRAY_ADVANCED`, or
    /// `IDD_FILE_NAME_WARNING`) with authentic Win ME `#0A246A -> #A6CAF0` titlebar gradient,
    /// classic 3D bevels, live Dialog 6 taskbar preview, and crisp 1-bit `ported::text_render`.
    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        let dlg = self.active_dialog.as_ref()?;
        let _smoothing_guard = install_font_smoothing_mode(WindowsFontSmoothingMode::Aliased1Bit);

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return Some(buf);
        }

        // Fill classic Win ME #D4D0C8 dialog surface and outer 3D raised frame.
        let full = PxRect {
            x: 0,
            y: 0,
            w: width as i32,
            h: height as i32,
        };
        fill_rect(&mut buf, w, h, full, WinMePalette::BTN_FACE);
        draw_window_frame_3d(&mut buf, w, h, full);

        // Authentic 18px Win ME horizontal titlebar gradient (#0A246A -> #A6CAF0).
        let tb = Self::titlebar_rect(width, height);
        let (cap_left, cap_right, cap_fg) = if self.chrome.active {
            (
                WinMePalette::TITLEBAR_ACTIVE_LEFT,
                WinMePalette::TITLEBAR_ACTIVE_RIGHT,
                WinMePalette::CAPTION_TEXT,
            )
        } else {
            (
                WinMePalette::TITLEBAR_INACTIVE_LEFT,
                WinMePalette::TITLEBAR_INACTIVE_RIGHT,
                WinMePalette::INACTIVE_CAPTION_TEXT,
            )
        };
        fill_horizontal_gradient(&mut buf, w, h, tb, cap_left, cap_right);

        // Dialog title text and right-aligned `?` + `X` caption buttons.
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

        // Offset dialog client coordinates below titlebar + 3px border.
        let origin_x = 3;
        let origin_y = tb.y + tb.h + 2;

        // Pass 1: Draw BS_GROUPBOX (style & 0xF == 7) frames first so inner controls sit cleanly inside.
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

        // Pass 2: Draw Dialog 6 live preview monitor frame if present.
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

        // Pass 3: Draw all remaining dialog controls in authentic PE DLGTEMPLATE Z-order.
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
                    0x07 => {} // Already drawn in Pass 1.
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
                    // SS_ETCHEDHORZ
                    draw_etched_hline(&mut buf, w, h, r.x, r.y, r.w);
                } else if ss_type == 0x03 {
                    // SS_ICON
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
                            WinMePalette::WINDOW_TEXT
                        } else {
                            WinMePalette::GRAY_TEXT
                        },
                        TextStyle::regular(11.0),
                    );
                }
            } else {
                fill_rect(&mut buf, w, h, r, WinMePalette::WINDOW_BG);
                draw_sunken_client_edge(&mut buf, w, h, r);
            }
        }

        Some(buf)
    }

    /// Renders the full Windows Millennium Edition Explorer window chrome:
    /// - Classic 3D raised outer frame (`#D4D0C8`/`#FFFFFF`/`#808080`/`#404040`)
    /// - Exact `#0A246A -> #A6CAF0` active titlebar gradient + crisp Min/Max/Close caption buttons
    /// - Classic menu bar (`File`, `Edit`, `View`, `Favorites`, `Tools`, `Help`)
    /// - Rebar Standard Buttons toolbar with `TBSTYLE_FLAT` flat-hover buttons + Windows flag throbber
    /// - Address Bar rebar band with sunken white combo box and flat-hover `Go` button
    /// - Split Folders tree + Details ListView with `WS_EX_CLIENTEDGE` 3D bevels and raised headers
    /// - Status bar with `WS_EX_STATICEDGE` 1px sunken panes and 3-ridge diagonal resize grip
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

        // 1. Classic Win ME window face + 2px raised outer 3D frame + 1px sizing edge.
        fill_rect(&mut buf, w, h, full, WinMePalette::BTN_FACE);
        draw_window_frame_3d(&mut buf, w, h, full);

        // 2. Active (#0A246A -> #A6CAF0) or inactive (#808080 -> #C0C0C0) titlebar gradient.
        let tb = Self::titlebar_rect(width, height);
        let (cap_left, cap_right, cap_fg) = if self.chrome.active {
            (
                WinMePalette::TITLEBAR_ACTIVE_LEFT,
                WinMePalette::TITLEBAR_ACTIVE_RIGHT,
                WinMePalette::CAPTION_TEXT,
            )
        } else {
            (
                WinMePalette::TITLEBAR_INACTIVE_LEFT,
                WinMePalette::TITLEBAR_INACTIVE_RIGHT,
                WinMePalette::INACTIVE_CAPTION_TEXT,
            )
        };
        fill_horizontal_gradient(&mut buf, w, h, tb, cap_left, cap_right);

        if tb.w >= 24 && tb.h >= 14 {
            draw_folder_icon(&mut buf, w, h, tb.x + 3, tb.y + 3);
        }

        // Classic 16x14 caption buttons (Min, Max, 2px gap, Close).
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

        let inner_x = 3;
        let inner_w = (iw - 6).max(0);
        let mut cursor_y = tb.y + tb.h + 1;

        // 3. Classic Win ME Menu Bar (19px) + 2px etched separator.
        if cursor_y + 21 < ih {
            let menu_items = ["File", "Edit", "View", "Favorites", "Tools", "Help"];
            let mut mx = inner_x + 4;
            for (idx, label) in menu_items.iter().enumerate() {
                let tw = measure_text_px(label, TextStyle::regular(11.0));
                let item_w = tw + 12;
                let item_r = PxRect {
                    x: mx,
                    y: cursor_y + 1,
                    w: item_w,
                    h: 17,
                };
                if mx + item_w > inner_x + inner_w - 2 {
                    break;
                }
                let is_hot = self.chrome.hovered_menu_index == Some(idx);
                if is_hot {
                    fill_rect(&mut buf, w, h, item_r, WinMePalette::HIGHLIGHT);
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    item_r.x + 6,
                    item_r.y + 3,
                    label,
                    if is_hot {
                        WinMePalette::HIGHLIGHT_TEXT
                    } else {
                        WinMePalette::WINDOW_TEXT
                    },
                    TextStyle::regular(11.0),
                    item_r.x + item_r.w - 2,
                );
                mx += item_w;
            }
            cursor_y += 19;
            draw_etched_hline(&mut buf, w, h, inner_x, cursor_y, inner_w);
            cursor_y += 2;
        }

        // 4. Standard Buttons Rebar Band (36px) with TBSTYLE_FLAT flat-hover buttons + Windows throbber.
        if cursor_y + 38 < ih {
            draw_rebar_gripper(&mut buf, w, h, inner_x + 3, cursor_y + 3, 30);

            let btn_rects = self.toolbar_button_rects(width);
            for (btn, (_, rect)) in self.chrome.toolbar_buttons.iter().zip(btn_rects.iter()) {
                if btn.separator_before {
                    draw_etched_vline(&mut buf, w, h, rect.x - 5, cursor_y + 4, 28);
                }
                let effective_state = if btn.state == ToolbarButtonState::Disabled {
                    ToolbarButtonState::Disabled
                } else if self.chrome.pressed_toolbar_id == Some(btn.id)
                    || btn.state == ToolbarButtonState::Pressed
                {
                    ToolbarButtonState::Pressed
                } else if self.chrome.hovered_toolbar_id == Some(btn.id)
                    || btn.state == ToolbarButtonState::Hot
                {
                    ToolbarButtonState::Hot
                } else {
                    ToolbarButtonState::Normal
                };
                draw_flat_hover_toolbar_button(&mut buf, w, h, *rect, btn, effective_state);
            }

            // Right-side sunken Windows flag throbber box (28x32).
            if inner_w >= 40 {
                let throb_r = PxRect {
                    x: inner_x + inner_w - 30,
                    y: cursor_y + 2,
                    w: 28,
                    h: 32,
                };
                fill_rect(&mut buf, w, h, throb_r, WinMePalette::WINDOW_BG);
                draw_static_edge(&mut buf, w, h, throb_r);
                draw_win_flag_icon(&mut buf, w, h, throb_r.x + 6, throb_r.y + 8);
            }

            cursor_y += 36;
            draw_etched_hline(&mut buf, w, h, inner_x, cursor_y, inner_w);
            cursor_y += 2;
        }

        // 5. Address Bar Rebar Band (24px) with gripper, sunken white combo box, and flat-hover Go button.
        if cursor_y + 26 < ih {
            draw_rebar_gripper(&mut buf, w, h, inner_x + 3, cursor_y + 3, 18);
            draw_text_rgba32(
                &mut buf,
                w,
                inner_x + 11,
                cursor_y + 6,
                "Address",
                WinMePalette::WINDOW_TEXT,
                TextStyle::regular(11.0),
                inner_x + 60,
            );
            let go_w = 34;
            let combo_x = inner_x + 60;
            let combo_w = (inner_x + inner_w - go_w - 4 - combo_x).max(0);
            if combo_w >= 36 {
                let combo_r = PxRect {
                    x: combo_x,
                    y: cursor_y + 2,
                    w: combo_w,
                    h: 20,
                };
                fill_rect(&mut buf, w, h, combo_r, WinMePalette::WINDOW_BG);
                draw_sunken_client_edge(&mut buf, w, h, combo_r);
                draw_folder_icon(&mut buf, w, h, combo_r.x + 4, combo_r.y + 4);
                let drop_r = PxRect {
                    x: combo_r.x + combo_r.w - 17,
                    y: combo_r.y + 2,
                    w: 15,
                    h: 16,
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    combo_r.x + 22,
                    combo_r.y + 5,
                    &self.chrome.address,
                    WinMePalette::WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    (drop_r.x - 3).max(combo_r.x + 22),
                );
                fill_rect(&mut buf, w, h, drop_r, WinMePalette::BTN_FACE);
                draw_button_bevel_3d(&mut buf, w, h, drop_r, false);
                draw_dropdown_arrow(
                    &mut buf,
                    w,
                    h,
                    drop_r.x + 5,
                    drop_r.y + 6,
                    WinMePalette::WINDOW_TEXT,
                );

                let go_r = PxRect {
                    x: combo_r.x + combo_r.w + 2,
                    y: cursor_y + 2,
                    w: go_w,
                    h: 20,
                };
                draw_toolbar_glyph(&mut buf, w, h, go_r.x + 3, go_r.y + 4, ToolbarIconKind::Go, false);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    go_r.x + 17,
                    go_r.y + 5,
                    "Go",
                    WinMePalette::WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    go_r.x + go_r.w - 2,
                );
            }
            cursor_y += 24;
            draw_etched_hline(&mut buf, w, h, inner_x, cursor_y, inner_w);
            cursor_y += 2;
        }

        // 6. Main Split Body (Folders tree pane + 4px splitter + Details ListView) above 20px status bar.
        let status_h = 20;
        let body_bottom = (ih - 3 - status_h).max(cursor_y);
        let body_h = (body_bottom - cursor_y).max(0);
        if body_h >= 24 && inner_w >= 40 {
            let left_w = if self.chrome.folders_pane_visible && inner_w >= 260 {
                (inner_w / 3).clamp(130, 190)
            } else {
                0
            };

            if left_w > 0 {
                let left_r = PxRect {
                    x: inner_x,
                    y: cursor_y,
                    w: left_w,
                    h: body_h,
                };
                draw_folders_pane(&mut buf, w, h, left_r);
            }

            let list_x = if left_w > 0 {
                inner_x + left_w + 4
            } else {
                inner_x
            };
            let list_w = (inner_x + inner_w - list_x).max(0);
            if list_w >= 40 {
                let list_r = PxRect {
                    x: list_x,
                    y: cursor_y,
                    w: list_w,
                    h: body_h,
                };
                draw_details_listview(&mut buf, w, h, list_r, &self.chrome.files);
            }
        }

        // 7. Classic 20px Win ME Status Bar with WS_EX_STATICEDGE sunken panes + resize grip.
        if body_bottom + status_h <= ih - 3 && inner_w >= 32 {
            let sb_y = body_bottom + 2;
            let sb_h = status_h - 2;
            let zone_w = (inner_w / 4).clamp(70, 140);
            let main_w = (inner_w - zone_w - 4).max(16);

            let main_pane = PxRect {
                x: inner_x,
                y: sb_y,
                w: main_w,
                h: sb_h,
            };
            draw_static_edge(&mut buf, w, h, main_pane);
            draw_text_rgba32(
                &mut buf,
                w,
                main_pane.x + 5,
                main_pane.y + 4,
                &self.chrome.status_text,
                WinMePalette::WINDOW_TEXT,
                TextStyle::regular(11.0),
                main_pane.x + main_pane.w - 4,
            );

            let zone_pane = PxRect {
                x: main_pane.x + main_pane.w + 3,
                y: sb_y,
                w: (inner_x + inner_w - (main_pane.x + main_pane.w + 3)).max(0),
                h: sb_h,
            };
            if zone_pane.w >= 24 {
                draw_static_edge(&mut buf, w, h, zone_pane);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    zone_pane.x + 5,
                    zone_pane.y + 4,
                    "My Computer",
                    WinMePalette::WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    (zone_pane.x + zone_pane.w - 16).max(zone_pane.x + 5),
                );
                draw_resize_grip(
                    &mut buf,
                    w,
                    h,
                    zone_pane.x + zone_pane.w - 13,
                    zone_pane.y + zone_pane.h - 13,
                );
            }
        }

        buf
    }

    /// Renders the authentic 28px Windows Millennium Edition `Shell_TrayWnd` taskbar:
    /// - `#D4D0C8` face with crisp top 2px `#D4D0C8` / `#FFFFFF` raised edge
    /// - Raised (or sunken when `start_menu_open`) Start button with 4-color flag + bold `"Start"`
    /// - Quick Launch rebar gripper + Show Desktop flat icon
    /// - `MSTaskSwWClass` task band
    /// - Sunken 1px `WS_EX_STATICEDGE` `TrayNotifyWnd` with clock respecting `show_clock()`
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
            WinMePalette::BTN_FACE,
        );
        // Classic Win ME taskbar top 2px border: y=0 #D4D0C8, y=1 #FFFFFF.
        draw_hline(&mut buf, w, h, 0, 1, iw, WinMePalette::BTN_HIGHLIGHT);

        // Start button (2px raised bevel, sunken when start_menu_open).
        let start_r = PxRect {
            x: 2,
            y: 4,
            w: 54,
            h: (ih - 6).clamp(16, 22),
        };
        let pressed = self.start_menu_open || self.start_button_hwnd.checked;
        draw_button_bevel_3d(&mut buf, w, h, start_r, pressed);
        let shift = if pressed { 1 } else { 0 };
        draw_win_flag_icon(&mut buf, w, h, start_r.x + 4 + shift, start_r.y + 3 + shift);
        draw_text_rgba32(
            &mut buf,
            w,
            start_r.x + 21 + shift,
            start_r.y + 6 + shift,
            &self.start_button_hwnd.text,
            WinMePalette::WINDOW_TEXT,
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
                WinMePalette::WINDOW_TEXT,
            );
        }

        // Quick Launch gripper + separator.
        if iw >= 180 {
            draw_rebar_gripper(&mut buf, w, h, 60, 5, (ih - 8).max(12));
            draw_document_icon(&mut buf, w, h, 67, 6);
            draw_etched_vline(&mut buf, w, h, 86, 5, (ih - 8).max(12));
        }

        // TrayNotifyWnd (sunken 1px WS_EX_STATICEDGE) + TrayClockWClass.
        let show_clock = self.show_clock() && self.tray_clock_hwnd.visible;
        let tray_w = if show_clock { 74 } else { 26 };
        let tray_r = PxRect {
            x: (iw - tray_w - 2).max(90),
            y: 4,
            w: tray_w,
            h: (ih - 6).clamp(16, 22),
        };
        if tray_r.x + tray_r.w <= iw {
            draw_static_edge(&mut buf, w, h, tray_r);
            if show_clock {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tray_r.x + 12,
                    tray_r.y + 6,
                    &self.tray_clock_hwnd.text,
                    WinMePalette::WINDOW_TEXT,
                    TextStyle::regular(11.0),
                    tray_r.x + tray_r.w - 4,
                );
            }
        }

        // Active Explorer task button inside MSTaskSwWClass.
        let band_x = 92;
        let band_right = (tray_r.x - 6).max(band_x);
        if band_right - band_x >= 48 {
            let task_w = (band_right - band_x).min(160);
            let task_r = PxRect {
                x: band_x,
                y: 4,
                w: task_w,
                h: (ih - 6).clamp(16, 22),
            };
            let task_pressed = self.chrome.active;
            if task_pressed {
                fill_rect(&mut buf, w, h, task_r, WinMePalette::BTN_LIGHT);
            }
            draw_button_bevel_3d(&mut buf, w, h, task_r, task_pressed);
            let tshift = if task_pressed { 1 } else { 0 };
            draw_folder_icon(&mut buf, w, h, task_r.x + 4 + tshift, task_r.y + 4 + tshift);
            draw_text_rgba32(
                &mut buf,
                w,
                task_r.x + 22 + tshift,
                task_r.y + 6 + tshift,
                &self.chrome.title,
                WinMePalette::WINDOW_TEXT,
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
    let y0 = r.y.max(0);
    let y1 = (r.y + r.h).min(h as i32);
    if y0 >= y1 {
        return;
    }
    let span = (r.w - 1).max(1) as u32;
    for dx in 0..r.w {
        let px = r.x + dx;
        if px < 0 || px as usize >= w {
            continue;
        }
        let c = if r.w == 1 {
            left
        } else {
            let t = dx as u32;
            let inv = span - t;
            let half = span / 2;
            [
                ((left[0] as u32 * inv + right[0] as u32 * t + half) / span) as u8,
                ((left[1] as u32 * inv + right[1] as u32 * t + half) / span) as u8,
                ((left[2] as u32 * inv + right[2] as u32 * t + half) / span) as u8,
                0xFF,
            ]
        };
        for py in y0..y1 {
            let idx = (py as usize * w + px as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&c);
        }
    }
}

/// Classic 2px raised outer window frame (`#D4D0C8`/`#404040` outer, `#FFFFFF`/`#808080` inner).
fn draw_window_frame_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    // Outer 1px: top/left BTN_FACE, bottom/right BTN_DKSHADOW.
    draw_hline(buf, w, h, r.x, r.y, r.w, WinMePalette::BTN_FACE);
    draw_vline(buf, w, h, r.x, r.y, r.h, WinMePalette::BTN_FACE);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WinMePalette::BTN_DKSHADOW);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WinMePalette::BTN_DKSHADOW);

    // Inner 1px: top/left BTN_HIGHLIGHT, bottom/right BTN_SHADOW.
    draw_hline(buf, w, h, r.x + 1, r.y + 1, r.w - 2, WinMePalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, r.x + 1, r.y + 1, r.h - 2, WinMePalette::BTN_HIGHLIGHT);
    draw_hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, WinMePalette::BTN_SHADOW);
    draw_vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, WinMePalette::BTN_SHADOW);
}

/// Classic 2px 3D button bevel (raised or pressed).
fn draw_button_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, pressed: bool) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    let (outer_tl, outer_br, inner_tl, inner_br) = if pressed {
        (
            WinMePalette::BTN_DKSHADOW,
            WinMePalette::BTN_HIGHLIGHT,
            WinMePalette::BTN_SHADOW,
            WinMePalette::BTN_LIGHT,
        )
    } else {
        (
            WinMePalette::BTN_HIGHLIGHT,
            WinMePalette::BTN_DKSHADOW,
            WinMePalette::BTN_LIGHT,
            WinMePalette::BTN_SHADOW,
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

/// Classic 2px sunken `WS_EX_CLIENTEDGE` bevel (`#808080`/`#FFFFFF` outer, `#404040`/`#D4D0C8` inner).
fn draw_sunken_client_edge(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.y, r.w, WinMePalette::BTN_SHADOW);
    draw_vline(buf, w, h, r.x, r.y, r.h, WinMePalette::BTN_SHADOW);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WinMePalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WinMePalette::BTN_HIGHLIGHT);

    draw_hline(buf, w, h, r.x + 1, r.y + 1, r.w - 2, WinMePalette::BTN_DKSHADOW);
    draw_vline(buf, w, h, r.x + 1, r.y + 1, r.h - 2, WinMePalette::BTN_DKSHADOW);
    draw_hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, WinMePalette::BTN_FACE);
    draw_vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, WinMePalette::BTN_FACE);
}

/// Classic 1px sunken `WS_EX_STATICEDGE` border (`#808080` top/left, `#FFFFFF` bottom/right).
fn draw_static_edge(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.y, r.w, WinMePalette::BTN_SHADOW);
    draw_vline(buf, w, h, r.x, r.y, r.h, WinMePalette::BTN_SHADOW);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WinMePalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WinMePalette::BTN_HIGHLIGHT);
}

/// Classic 1px raised bevel (`#FFFFFF` top/left, `#808080` bottom/right) for flat-hover hot buttons.
fn draw_thin_raised_bevel(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    if r.w < 2 || r.h < 2 {
        return;
    }
    draw_hline(buf, w, h, r.x, r.y, r.w, WinMePalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, r.x, r.y, r.h, WinMePalette::BTN_HIGHLIGHT);
    draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, WinMePalette::BTN_SHADOW);
    draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, WinMePalette::BTN_SHADOW);
}

fn draw_etched_hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32) {
    draw_hline(buf, w, h, x, y, len, WinMePalette::BTN_SHADOW);
    draw_hline(buf, w, h, x, y + 1, len, WinMePalette::BTN_HIGHLIGHT);
}

fn draw_etched_vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32) {
    draw_vline(buf, w, h, x, y, len, WinMePalette::BTN_SHADOW);
    draw_vline(buf, w, h, x + 1, y, len, WinMePalette::BTN_HIGHLIGHT);
}

fn draw_rebar_gripper(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, height: i32) {
    if height < 4 {
        return;
    }
    draw_hline(buf, w, h, x, y, 3, WinMePalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, x, y, height, WinMePalette::BTN_HIGHLIGHT);
    draw_vline(buf, w, h, x + 2, y, height, WinMePalette::BTN_SHADOW);
    draw_hline(buf, w, h, x, y + height - 1, 3, WinMePalette::BTN_SHADOW);
}

fn draw_caption_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    glyph: CaptionGlyph,
    pressed: bool,
) {
    fill_rect(buf, w, h, r, WinMePalette::BTN_FACE);
    draw_button_bevel_3d(buf, w, h, r, pressed);
    let s = if pressed { 1 } else { 0 };
    let fg = WinMePalette::WINDOW_TEXT;
    match glyph {
        CaptionGlyph::Minimize => {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: r.x + 4 + s,
                    y: r.y + 9 + s,
                    w: 6,
                    h: 2,
                },
                fg,
            );
        }
        CaptionGlyph::Maximize => {
            let bx = r.x + 3 + s;
            let by = r.y + 3 + s;
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: bx,
                    y: by,
                    w: 9,
                    h: 2,
                },
                fg,
            );
            draw_rect_outline(
                buf,
                w,
                h,
                PxRect {
                    x: bx,
                    y: by,
                    w: 9,
                    h: 8,
                },
                fg,
            );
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
                r.y + 3 + s,
                "?",
                fg,
                TextStyle::bold(10.0),
                r.x + r.w - 2,
            );
        }
    }
}

fn draw_flat_hover_toolbar_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    btn: &WinMeToolbarButton,
    state: ToolbarButtonState,
) {
    match state {
        ToolbarButtonState::Hot => draw_thin_raised_bevel(buf, w, h, r),
        ToolbarButtonState::Pressed => draw_static_edge(buf, w, h, r),
        ToolbarButtonState::Normal | ToolbarButtonState::Disabled => {}
    }
    let shift = if state == ToolbarButtonState::Pressed { 1 } else { 0 };
    let disabled = state == ToolbarButtonState::Disabled;
    let body_w = if btn.has_dropdown { r.w - 9 } else { r.w };

    // Crisp 12x12 toolbar icon centered horizontally in upper half.
    let icon_x = r.x + (body_w - 12) / 2 + shift;
    let icon_y = r.y + 4 + shift;
    draw_toolbar_glyph(buf, w, h, icon_x, icon_y, btn.icon, disabled);

    // Label centered in lower half via ported::text_render.
    let text_w = measure_text_px(&btn.label, TextStyle::regular(11.0));
    let tx = r.x + ((body_w - text_w) / 2).max(2) + shift;
    let ty = r.y + 19 + shift;
    if disabled {
        draw_text_rgba32(
            buf,
            w,
            tx + 1,
            ty + 1,
            &btn.label,
            WinMePalette::BTN_HIGHLIGHT,
            TextStyle::regular(11.0),
            r.x + body_w - 1,
        );
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            &btn.label,
            WinMePalette::GRAY_TEXT,
            TextStyle::regular(11.0),
            r.x + body_w - 1,
        );
    } else {
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            &btn.label,
            WinMePalette::WINDOW_TEXT,
            TextStyle::regular(11.0),
            r.x + body_w - 1,
        );
    }

    // Optional split dropdown chevron.
    if btn.has_dropdown {
        let arrow_color = if disabled {
            WinMePalette::GRAY_TEXT
        } else {
            WinMePalette::WINDOW_TEXT
        };
        draw_dropdown_arrow(
            buf,
            w,
            h,
            r.x + r.w - 8 + shift,
            r.y + 14 + shift,
            arrow_color,
        );
    }
}

fn draw_toolbar_glyph(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    icon: ToolbarIconKind,
    disabled: bool,
) {
    let green = if disabled {
        WinMePalette::GRAY_TEXT
    } else {
        WinMePalette::ICON_GREEN
    };
    let blue = if disabled {
        WinMePalette::GRAY_TEXT
    } else {
        WinMePalette::ICON_BLUE
    };
    let folder_fill = if disabled {
        WinMePalette::BTN_FACE
    } else {
        WinMePalette::FOLDER_FILL
    };
    let folder_edge = if disabled {
        WinMePalette::GRAY_TEXT
    } else {
        WinMePalette::FOLDER_EDGE
    };

    match icon {
        ToolbarIconKind::Back => {
            // Left-pointing crisp arrow.
            for row in 0..7 {
                let half = if row <= 3 { row } else { 6 - row };
                draw_hline(buf, w, h, x + 5 - half, y + 2 + row, half + 1, green);
            }
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: x + 6,
                    y: y + 4,
                    w: 5,
                    h: 3,
                },
                green,
            );
        }
        ToolbarIconKind::Forward | ToolbarIconKind::Go => {
            // Right-pointing crisp arrow.
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: x + 1,
                    y: y + 4,
                    w: 5,
                    h: 3,
                },
                green,
            );
            for row in 0..7 {
                let half = if row <= 3 { row } else { 6 - row };
                draw_hline(buf, w, h, x + 6, y + 2 + row, half + 1, green);
            }
        }
        ToolbarIconKind::Up => {
            // Classic folder with green up-arrow.
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: x + 1,
                    y: y + 3,
                    w: 10,
                    h: 8,
                },
                folder_fill,
            );
            draw_rect_outline(
                buf,
                w,
                h,
                PxRect {
                    x: x + 1,
                    y: y + 3,
                    w: 10,
                    h: 8,
                },
                folder_edge,
            );
            draw_vline(buf, w, h, x + 6, y + 4, 6, green);
            draw_hline(buf, w, h, x + 5, y + 5, 3, green);
            draw_hline(buf, w, h, x + 4, y + 6, 5, green);
        }
        ToolbarIconKind::Search => {
            // Crisp magnifying glass.
            draw_rect_outline(
                buf,
                w,
                h,
                PxRect {
                    x: x + 1,
                    y: y + 1,
                    w: 7,
                    h: 7,
                },
                blue,
            );
            for i in 0..4 {
                set_px(buf, w, h, x + 7 + i, y + 7 + i, WinMePalette::BTN_DKSHADOW);
                set_px(buf, w, h, x + 8 + i, y + 7 + i, WinMePalette::BTN_DKSHADOW);
            }
        }
        ToolbarIconKind::Folders => {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: x + 1,
                    y: y + 2,
                    w: 10,
                    h: 8,
                },
                folder_fill,
            );
            draw_rect_outline(
                buf,
                w,
                h,
                PxRect {
                    x: x + 1,
                    y: y + 2,
                    w: 10,
                    h: 8,
                },
                folder_edge,
            );
            draw_hline(buf, w, h, x + 2, y + 1, 4, folder_edge);
        }
        ToolbarIconKind::History => {
            draw_rect_outline(
                buf,
                w,
                h,
                PxRect {
                    x: x + 1,
                    y: y + 1,
                    w: 10,
                    h: 10,
                },
                blue,
            );
            draw_vline(buf, w, h, x + 6, y + 3, 4, green);
            draw_hline(buf, w, h, x + 6, y + 6, 3, green);
        }
        ToolbarIconKind::Views => {
            draw_rect_outline(
                buf,
                w,
                h,
                PxRect {
                    x: x + 1,
                    y: y + 1,
                    w: 10,
                    h: 10,
                },
                blue,
            );
            draw_hline(buf, w, h, x + 3, y + 4, 6, WinMePalette::BTN_DKSHADOW);
            draw_hline(buf, w, h, x + 3, y + 6, 6, WinMePalette::BTN_DKSHADOW);
            draw_hline(buf, w, h, x + 3, y + 8, 6, WinMePalette::BTN_DKSHADOW);
        }
    }
}

fn draw_dropdown_arrow(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgba: [u8; 4]) {
    draw_hline(buf, w, h, x, y, 5, rgba);
    draw_hline(buf, w, h, x + 1, y + 1, 3, rgba);
    set_px(buf, w, h, x + 2, y + 2, rgba);
}

fn draw_win_flag_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Authentic 4-color Windows ME flag (14x12).
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 1,
            y: y + 1,
            w: 5,
            h: 4,
        },
        WinMePalette::ICON_RED,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 7,
            y: y + 2,
            w: 5,
            h: 4,
        },
        WinMePalette::ICON_GREEN,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 1,
            y: y + 6,
            w: 5,
            h: 4,
        },
        WinMePalette::ICON_BLUE,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 7,
            y: y + 7,
            w: 5,
            h: 4,
        },
        WinMePalette::ICON_YELLOW,
    );
    draw_vline(buf, w, h, x, y + 1, 10, WinMePalette::WINDOW_TEXT);
    draw_vline(buf, w, h, x + 6, y + 1, 10, WinMePalette::WINDOW_TEXT);
}

fn draw_folder_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 1,
            y: y + 1,
            w: 5,
            h: 2,
        },
        WinMePalette::FOLDER_FILL,
    );
    draw_hline(buf, w, h, x + 1, y, 5, WinMePalette::FOLDER_EDGE);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x,
            y: y + 2,
            w: 13,
            h: 9,
        },
        WinMePalette::FOLDER_FILL,
    );
    draw_rect_outline(
        buf,
        w,
        h,
        PxRect {
            x,
            y: y + 2,
            w: 13,
            h: 9,
        },
        WinMePalette::FOLDER_EDGE,
    );
    draw_hline(buf, w, h, x + 1, y + 3, 11, WinMePalette::BTN_HIGHLIGHT);
}

fn draw_document_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    let r = PxRect {
        x,
        y,
        w: 11,
        h: 13,
    };
    fill_rect(buf, w, h, r, WinMePalette::WINDOW_BG);
    draw_rect_outline(buf, w, h, r, WinMePalette::BTN_DKSHADOW);
    draw_hline(buf, w, h, x + 2, y + 4, 7, WinMePalette::ICON_BLUE);
    draw_hline(buf, w, h, x + 2, y + 7, 7, WinMePalette::BTN_SHADOW);
    draw_hline(buf, w, h, x + 2, y + 10, 5, WinMePalette::BTN_SHADOW);
}

fn draw_warning_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Classic yellow triangle with crisp black outline and `!`.
    for row in 0..16 {
        let half = (row * 9) / 15;
        let x0 = x + 9 - half;
        let span = half * 2 + 1;
        draw_hline(buf, w, h, x0, y + row, span, WinMePalette::ICON_YELLOW);
        set_px(buf, w, h, x0, y + row, WinMePalette::WINDOW_TEXT);
        set_px(buf, w, h, x0 + span - 1, y + row, WinMePalette::WINDOW_TEXT);
    }
    draw_hline(buf, w, h, x, y + 16, 19, WinMePalette::WINDOW_TEXT);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 9,
            y: y + 5,
            w: 2,
            h: 6,
        },
        WinMePalette::WINDOW_TEXT,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: x + 9,
            y: y + 13,
            w: 2,
            h: 2,
        },
        WinMePalette::WINDOW_TEXT,
    );
}

fn draw_resize_grip(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    for ridge in 0..3 {
        let start = ridge * 4;
        for step in 0..(11 - start) {
            let px = x + start + step;
            let py = y + 10 - step;
            set_px(buf, w, h, px, py, WinMePalette::BTN_HIGHLIGHT);
            set_px(buf, w, h, px + 1, py, WinMePalette::BTN_SHADOW);
        }
    }
}

fn draw_folders_pane(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    // Header bar ("Folders" + flat close `x` button).
    let hdr_h = 20.min(r.h);
    let hdr_r = PxRect {
        x: r.x,
        y: r.y,
        w: r.w,
        h: hdr_h,
    };
    fill_rect(buf, w, h, hdr_r, WinMePalette::BTN_FACE);
    draw_thin_raised_bevel(buf, w, h, hdr_r);
    draw_text_rgba32(
        buf,
        w,
        hdr_r.x + 6,
        hdr_r.y + 4,
        "Folders",
        WinMePalette::WINDOW_TEXT,
        TextStyle::regular(11.0),
        (hdr_r.x + hdr_r.w - 18).max(hdr_r.x + 6),
    );
    if hdr_r.w >= 24 && hdr_r.h >= 14 {
        let cx = hdr_r.x + hdr_r.w - 12;
        let cy = hdr_r.y + 6;
        for i in 0..6 {
            set_px(buf, w, h, cx + i, cy + i, WinMePalette::WINDOW_TEXT);
            set_px(buf, w, h, cx + 5 - i, cy + i, WinMePalette::WINDOW_TEXT);
        }
    }

    // Sunken white tree area.
    let tree_r = PxRect {
        x: r.x,
        y: r.y + hdr_h,
        w: r.w,
        h: (r.h - hdr_h).max(0),
    };
    if tree_r.h < 12 {
        return;
    }
    fill_rect(buf, w, h, tree_r, WinMePalette::WINDOW_BG);
    draw_sunken_client_edge(buf, w, h, tree_r);

    let nodes = [
        (0, "Desktop", false),
        (1, "My Computer", false),
        (2, "Local Disk (C:)", false),
        (3, "WINDOWS", true),
        (3, "Program Files", false),
    ];
    for (i, (depth, label, selected)) in nodes.iter().enumerate() {
        let ny = tree_r.y + 6 + (i as i32 * 18);
        if ny + 14 >= tree_r.y + tree_r.h - 2 {
            break;
        }
        let nx = tree_r.x + 8 + (*depth * 14);
        // Expand/collapse box `[+]` / `[-]`.
        let box_r = PxRect {
            x: nx,
            y: ny + 3,
            w: 9,
            h: 9,
        };
        draw_rect_outline(buf, w, h, box_r, WinMePalette::BTN_SHADOW);
        draw_hline(buf, w, h, box_r.x + 2, box_r.y + 4, 5, WinMePalette::WINDOW_TEXT);
        if *depth >= 3 && !*selected {
            draw_vline(buf, w, h, box_r.x + 4, box_r.y + 2, 5, WinMePalette::WINDOW_TEXT);
        }
        draw_folder_icon(buf, w, h, nx + 12, ny + 2);
        let tw = measure_text_px(label, TextStyle::regular(11.0));
        let lbl_x = nx + 28;
        if *selected {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: lbl_x - 2,
                    y: ny + 1,
                    w: (tw + 4).min((tree_r.x + tree_r.w - 4 - lbl_x).max(0)),
                    h: 14,
                },
                WinMePalette::HIGHLIGHT,
            );
        }
        draw_text_rgba32(
            buf,
            w,
            lbl_x,
            ny + 3,
            label,
            if *selected {
                WinMePalette::HIGHLIGHT_TEXT
            } else {
                WinMePalette::WINDOW_TEXT
            },
            TextStyle::regular(11.0),
            tree_r.x + tree_r.w - 4,
        );
    }
}

fn draw_details_listview(buf: &mut [u8], w: usize, h: usize, r: PxRect, files: &[WinMeFileRow]) {
    fill_rect(buf, w, h, r, WinMePalette::WINDOW_BG);
    draw_sunken_client_edge(buf, w, h, r);

    let inner = PxRect {
        x: r.x + 2,
        y: r.y + 2,
        w: (r.w - 4).max(0),
        h: (r.h - 4).max(0),
    };
    if inner.w < 24 || inner.h < 22 {
        return;
    }

    // Classic 18px raised 3D column headers (`Name`, `Size`, `Type`, `Modified`).
    let col_name_w = (inner.w * 38 / 100).max(70);
    let col_size_w = (inner.w * 16 / 100).max(40);
    let col_type_w = (inner.w * 24 / 100).max(56);
    let col_mod_w = (inner.w - col_name_w - col_size_w - col_type_w).max(0);
    let cols = [
        ("Name", inner.x, col_name_w),
        ("Size", inner.x + col_name_w, col_size_w),
        ("Type", inner.x + col_name_w + col_size_w, col_type_w),
        (
            "Modified",
            inner.x + col_name_w + col_size_w + col_type_w,
            col_mod_w,
        ),
    ];
    for (title, cx, cw) in cols {
        if cw < 8 {
            continue;
        }
        let cr = PxRect {
            x: cx,
            y: inner.y,
            w: cw,
            h: 18,
        };
        fill_rect(buf, w, h, cr, WinMePalette::BTN_FACE);
        draw_button_bevel_3d(buf, w, h, cr, false);
        draw_text_rgba32(
            buf,
            w,
            cr.x + 5,
            cr.y + 4,
            title,
            WinMePalette::WINDOW_TEXT,
            TextStyle::regular(11.0),
            cr.x + cr.w - 3,
        );
    }

    // Crisp file/folder rows.
    for (i, row) in files.iter().enumerate() {
        let ry = inner.y + 20 + (i as i32 * 18);
        if ry + 16 > inner.y + inner.h {
            break;
        }
        if row.is_folder {
            draw_folder_icon(buf, w, h, inner.x + 4, ry + 2);
        } else {
            draw_document_icon(buf, w, h, inner.x + 5, ry + 1);
        }
        let name_x = inner.x + 22;
        if row.selected {
            let sel_w = (measure_text_px(&row.name, TextStyle::regular(11.0)) + 6)
                .min((col_name_w - 22).max(0));
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: name_x - 2,
                    y: ry + 1,
                    w: sel_w,
                    h: 15,
                },
                WinMePalette::HIGHLIGHT,
            );
        }
        draw_text_rgba32(
            buf,
            w,
            name_x,
            ry + 3,
            &row.name,
            if row.selected {
                WinMePalette::HIGHLIGHT_TEXT
            } else {
                WinMePalette::WINDOW_TEXT
            },
            TextStyle::regular(11.0),
            inner.x + col_name_w - 3,
        );
        draw_text_rgba32(
            buf,
            w,
            inner.x + col_name_w + 4,
            ry + 3,
            &row.size,
            WinMePalette::WINDOW_TEXT,
            TextStyle::regular(11.0),
            inner.x + col_name_w + col_size_w - 3,
        );
        draw_text_rgba32(
            buf,
            w,
            inner.x + col_name_w + col_size_w + 4,
            ry + 3,
            &row.file_type,
            WinMePalette::WINDOW_TEXT,
            TextStyle::regular(11.0),
            inner.x + col_name_w + col_size_w + col_type_w - 3,
        );
        if col_mod_w >= 24 {
            draw_text_rgba32(
                buf,
                w,
                inner.x + col_name_w + col_size_w + col_type_w + 4,
                ry + 3,
                &row.modified,
                WinMePalette::WINDOW_TEXT,
                TextStyle::regular(11.0),
                inner.x + inner.w - 3,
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
    let mut inner = r;
    if is_default && r.w >= 8 && r.h >= 8 {
        draw_rect_outline(buf, w, h, r, WinMePalette::WINDOW_TEXT);
        inner = PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: r.w - 2,
            h: r.h - 2,
        };
    }
    fill_rect(buf, w, h, inner, WinMePalette::BTN_FACE);
    draw_button_bevel_3d(buf, w, h, inner, pressed);

    let clean = strip_mnemonic(text);
    let tw = measure_text_px(&clean, TextStyle::regular(11.0));
    let shift = if pressed { 1 } else { 0 };
    let tx = inner.x + ((inner.w - tw) / 2).max(3) + shift;
    let ty = inner.y + ((inner.h - 11) / 2).max(2) + shift;
    if enabled {
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            &clean,
            WinMePalette::WINDOW_TEXT,
            TextStyle::regular(11.0),
            inner.x + inner.w - 3,
        );
        if is_default && inner.w >= 12 && inner.h >= 10 {
            draw_dotted_focus_rect(
                buf,
                w,
                h,
                PxRect {
                    x: inner.x + 3,
                    y: inner.y + 3,
                    w: inner.w - 6,
                    h: inner.h - 6,
                },
                WinMePalette::WINDOW_TEXT,
            );
        }
    } else {
        draw_text_rgba32(
            buf,
            w,
            tx + 1,
            ty + 1,
            &clean,
            WinMePalette::BTN_HIGHLIGHT,
            TextStyle::regular(11.0),
            inner.x + inner.w - 3,
        );
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            &clean,
            WinMePalette::GRAY_TEXT,
            TextStyle::regular(11.0),
            inner.x + inner.w - 3,
        );
    }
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
            WinMePalette::WINDOW_BG
        } else {
            WinMePalette::BTN_FACE
        },
    );
    draw_sunken_client_edge(buf, w, h, box_r);

    if checked {
        let fg = if enabled {
            WinMePalette::WINDOW_TEXT
        } else {
            WinMePalette::GRAY_TEXT
        };
        let cx = box_r.x + 3;
        let cy = box_r.y + 5;
        for step in 0..3 {
            set_px(buf, w, h, cx + step, cy + step, fg);
            set_px(buf, w, h, cx + step, cy + step + 1, fg);
        }
        for step in 0..4 {
            set_px(buf, w, h, cx + 3 + step, cy + 1 - step, fg);
            set_px(buf, w, h, cx + 3 + step, cy + 2 - step, fg);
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
            WinMePalette::WINDOW_TEXT
        } else {
            WinMePalette::GRAY_TEXT
        },
        TextStyle::regular(11.0),
        r.x + r.w,
    );
}

fn draw_groupbox_3d(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    text: &str,
    enabled: bool,
) {
    if r.w < 10 || r.h < 10 {
        return;
    }
    let frame = PxRect {
        x: r.x,
        y: r.y + 5,
        w: r.w,
        h: r.h - 5,
    };
    draw_rect_outline(
        buf,
        w,
        h,
        PxRect {
            x: frame.x + 1,
            y: frame.y + 1,
            w: frame.w - 1,
            h: frame.h - 1,
        },
        WinMePalette::BTN_HIGHLIGHT,
    );
    draw_rect_outline(
        buf,
        w,
        h,
        PxRect {
            x: frame.x,
            y: frame.y,
            w: frame.w - 1,
            h: frame.h - 1,
        },
        WinMePalette::BTN_SHADOW,
    );
    if !text.is_empty() {
        let clean = strip_mnemonic(text);
        let tw = measure_text_px(&clean, TextStyle::regular(11.0));
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 8,
                y: r.y,
                w: tw + 6,
                h: 12,
            },
            WinMePalette::BTN_FACE,
        );
        draw_text_rgba32(
            buf,
            w,
            r.x + 11,
            r.y + 1,
            &clean,
            if enabled {
                WinMePalette::WINDOW_TEXT
            } else {
                WinMePalette::GRAY_TEXT
            },
            TextStyle::regular(11.0),
            r.x + r.w - 6,
        );
    }
}

fn draw_treeview_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect) {
    fill_rect(buf, w, h, r, WinMePalette::WINDOW_BG);
    draw_sunken_client_edge(buf, w, h, r);
    let items = [
        ("Display Administrative Tools", false),
        ("Display Favorites", true),
        ("Display Logoff", true),
        ("Expand Control Panel", false),
    ];
    for (i, (label, checked)) in items.iter().enumerate() {
        let iy = r.y + 5 + (i as i32 * 16);
        if iy + 13 >= r.y + r.h - 2 {
            break;
        }
        draw_checkbox_3d(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 6,
                y: iy,
                w: (r.w - 12).max(0),
                h: 13,
            },
            label,
            *checked,
            true,
        );
    }
}

fn draw_tray_general_preview(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    dlg: &RecompDialogTree,
) {
    fill_rect(buf, w, h, r, WinMePalette::DESKTOP_BG);
    draw_sunken_client_edge(buf, w, h, r);

    let is_checked = |id: u32| {
        dlg.children
            .iter()
            .find(|c| c.control_id == id)
            .map(|c| c.checked)
            .unwrap_or(false)
    };
    let auto_hide = is_checked(IDC_TRAYOPTAUTOHIDE);
    let show_clock = is_checked(IDC_TRAYOPTSHOWCLOCK);

    // Mini classic Start menu popup inside preview.
    let menu_r = PxRect {
        x: r.x + 6,
        y: r.y + 8,
        w: 66.min((r.w - 12).max(0)),
        h: (r.h - 32).max(16),
    };
    if menu_r.w >= 24 && menu_r.h >= 16 {
        fill_rect(buf, w, h, menu_r, WinMePalette::BTN_FACE);
        draw_button_bevel_3d(buf, w, h, menu_r, false);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: menu_r.x + 2,
                y: menu_r.y + 2,
                w: 12,
                h: menu_r.h - 4,
            },
            WinMePalette::TITLEBAR_ACTIVE_LEFT,
        );
    }

    // Mini taskbar along bottom of preview (thin 4px strip if auto-hide is checked).
    let bar_h = if auto_hide { 4 } else { 18 };
    let bar_r = PxRect {
        x: r.x + 2,
        y: r.y + r.h - 2 - bar_h,
        w: (r.w - 4).max(0),
        h: bar_h,
    };
    fill_rect(buf, w, h, bar_r, WinMePalette::BTN_FACE);
    draw_hline(buf, w, h, bar_r.x, bar_r.y, bar_r.w, WinMePalette::BTN_HIGHLIGHT);
    if !auto_hide && bar_r.w >= 64 {
        let start_r = PxRect {
            x: bar_r.x + 3,
            y: bar_r.y + 2,
            w: 32,
            h: 14,
        };
        draw_button_bevel_3d(buf, w, h, start_r, false);
        if show_clock {
            let clk_r = PxRect {
                x: bar_r.x + bar_r.w - 38,
                y: bar_r.y + 2,
                w: 35,
                h: 14,
            };
            draw_static_edge(buf, w, h, clk_r);
        }
    }
}

fn draw_wrapped_text(
    buf: &mut [u8],
    w: usize,
    r: PxRect,
    text: &str,
    rgba: [u8; 4],
    style: TextStyle,
) {
    if r.w <= 4 || r.h <= 4 {
        return;
    }
    let mut line = String::new();
    let mut y = r.y + 1;
    let line_h = 13;
    for word in text.split_whitespace() {
        let candidate = if line.is_empty() {
            word.to_string()
        } else {
            format!("{} {}", line, word)
        };
        if !line.is_empty() && measure_text_px(&candidate, style) > r.w {
            draw_text_rgba32(buf, w, r.x, y, &line, rgba, style, r.x + r.w);
            y += line_h;
            if y + 10 > r.y + r.h {
                return;
            }
            line = word.to_string();
        } else {
            line = candidate;
        }
    }
    if !line.is_empty() && y < r.y + r.h {
        draw_text_rgba32(buf, w, r.x, y, &line, rgba, style, r.x + r.w);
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
        assert_eq!(count_menu_items(MENU_START), 23);
        assert_eq!(count_menu_items(MENU_TASKBAR_CONTEXT), 10);
        assert_eq!(count_menu_items(MENU_PRINTER_TRAY), 2);
        assert_eq!(count_menu_items(MENU_TASKBAR_GROUP), 10);

        assert_eq!(ACCEL_MAIN.len(), 11);
        assert_eq!(STRING_TABLE.len(), 36);
        assert_eq!(load_string(509), Some("Windows Explorer"));
        assert_eq!(load_string(578), Some("Start"));
        assert_eq!(load_string(732), Some("helpctr.exe"));
        assert_eq!(load_string(810), Some("Taskbar and Start Menu"));
    }

    #[test]
    fn dlgtemplate_hwnd_order_and_dlu_mapping() {
        let mut exp = WinMeExplorerRecomp::default();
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
        let mut exp = WinMeExplorerRecomp::default();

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

        assert!(exp.wm_command(TRAYCMD_ADJUST_TIME));
        assert!(exp.wm_command(TRAYCMD_CONTROLS));
        assert!(exp.wm_command(TRAYCMD_PRINTERS));
        assert!(exp.wm_command(TRAYCMD_DIALUP_NETWORKING));
        assert!(exp.wm_command(TRAYCMD_SYNCHRONIZE));
        assert!(exp.wm_command(TRAYCMD_HELP));
        assert!(exp
            .pending_actions
            .contains(&ExplorerAction::OpenHelp("helpctr.exe")));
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
        let mut exp = WinMeExplorerRecomp::default();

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
        assert!(exp
            .pending_actions
            .contains(&ExplorerAction::RefreshTray));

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
        assert_eq!(
            exp.dialog_filename_warning_command(IDC_SKIP_FILENAME_CHECK),
            None
        );
        assert!(exp.skip_filename_check);
        assert_eq!(
            exp.dialog_filename_warning_command(IDC_RENAME),
            Some(IDC_RENAME)
        );
        assert_eq!(exp.last_dialog_result, Some(IDC_RENAME));
        assert!(exp.active_dialog().is_none());

        // Accelerators (res ID 251)
        assert_eq!(
            exp.translate_accelerator(0x0010, 0x0073),
            Some(TRAYCMD_START_HOTKEY as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0013, 0x000D),
            Some(TRAYCMD_PROPERTIES as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x000B, 0x005A),
            Some(TRAYCMD_UNDO_MINIMIZE_ALL as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0003, 0x0074),
            Some(TRAYCMD_REFRESH as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0003, 0x0072),
            Some(TRAYCMD_FIND_FILES as u16)
        );
        assert_eq!(
            exp.translate_accelerator(0x0093, 0x004D),
            Some(TRAYCMD_MINIMIZE_ALL_HOTKEY as u16)
        );
    }

    fn pixel_at(buf: &[u8], width: u32, x: i32, y: i32) -> [u8; 4] {
        let idx = (y as usize * width as usize + x as usize) * 4;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn winme_titlebar_exact_gradient_active_and_inactive() {
        let mut exp = WinMeExplorerRecomp::default();
        let (w, h) = (640, 420);
        let tb = WinMeExplorerRecomp::titlebar_rect(w, h);
        assert_eq!(tb, PxRect { x: 3, y: 3, w: 634, h: 18 });

        let fb = exp.render_explorer_window_rgba32(w, h);
        assert_eq!(fb.len(), (w * h * 4) as usize);

        // Top row of titlebar (y = tb.y = 3) is clear of icon/text/caption buttons.
        let left_px = pixel_at(&fb, w, tb.x, tb.y);
        let right_px = pixel_at(&fb, w, tb.x + tb.w - 1, tb.y);
        let mid_px = pixel_at(&fb, w, tb.x + tb.w / 2, tb.y);
        assert_eq!(left_px, WinMePalette::TITLEBAR_ACTIVE_LEFT);
        assert_eq!(left_px, [0x0A, 0x24, 0x6A, 0xFF]);
        assert_eq!(right_px, WinMePalette::TITLEBAR_ACTIVE_RIGHT);
        assert_eq!(right_px, [0xA6, 0xCA, 0xF0, 0xFF]);

        // Smooth monotonic horizontal interpolation from #0A246A to #A6CAF0.
        assert!(left_px[0] < mid_px[0] && mid_px[0] < right_px[0]);
        assert!(left_px[1] < mid_px[1] && mid_px[1] < right_px[1]);
        assert!(left_px[2] < mid_px[2] && mid_px[2] < right_px[2]);

        // Inactive titlebar uses #808080 -> #C0C0C0.
        exp.set_window_active(false);
        let inactive_fb = exp.render_explorer_window_rgba32(w, h);
        assert_eq!(
            pixel_at(&inactive_fb, w, tb.x, tb.y),
            WinMePalette::TITLEBAR_INACTIVE_LEFT
        );
        assert_eq!(
            pixel_at(&inactive_fb, w, tb.x + tb.w - 1, tb.y),
            WinMePalette::TITLEBAR_INACTIVE_RIGHT
        );
    }

    #[test]
    fn winme_flat_hover_toolbar_button_states() {
        let mut exp = WinMeExplorerRecomp::default();
        let (w, h) = (640, 420);
        let rects = exp.toolbar_button_rects(w);
        assert!(rects.len() >= 5);

        let back_r = rects.iter().find(|(id, _)| *id == TB_CMD_BACK).unwrap().1;
        let fwd_r = rects.iter().find(|(id, _)| *id == TB_CMD_FORWARD).unwrap().1;
        let folders_r = rects.iter().find(|(id, _)| *id == TB_CMD_FOLDERS).unwrap().1;

        // Normal button (Back): flat border matching #D4D0C8 rebar face.
        let fb_normal = exp.render_explorer_window_rgba32(w, h);
        assert_eq!(pixel_at(&fb_normal, w, back_r.x, back_r.y), WinMePalette::BTN_FACE);
        assert_eq!(
            pixel_at(&fb_normal, w, back_r.x + back_r.w - 1, back_r.y + back_r.h - 1),
            WinMePalette::BTN_FACE
        );

        // Disabled button (Forward): also flat border matching #D4D0C8.
        assert_eq!(pixel_at(&fb_normal, w, fwd_r.x, fwd_r.y), WinMePalette::BTN_FACE);

        // Pressed/toggled button (Folders): 1px sunken bevel (#808080 top/left, #FFFFFF bottom/right).
        assert_eq!(
            pixel_at(&fb_normal, w, folders_r.x, folders_r.y),
            WinMePalette::BTN_SHADOW
        );
        assert_eq!(
            pixel_at(&fb_normal, w, folders_r.x + folders_r.w - 1, folders_r.y + folders_r.h - 1),
            WinMePalette::BTN_HIGHLIGHT
        );

        // Hot (hovered) button (Back): 1px raised bevel (#FFFFFF top/left, #808080 bottom/right).
        exp.set_toolbar_hover(Some(TB_CMD_BACK));
        let fb_hot = exp.render_explorer_window_rgba32(w, h);
        assert_eq!(
            pixel_at(&fb_hot, w, back_r.x, back_r.y),
            WinMePalette::BTN_HIGHLIGHT
        );
        assert_eq!(
            pixel_at(&fb_hot, w, back_r.x + back_r.w - 1, back_r.y + back_r.h - 1),
            WinMePalette::BTN_SHADOW
        );

        // Pressed button (Back): 1px sunken bevel (#808080 top/left, #FFFFFF bottom/right).
        exp.set_toolbar_pressed(Some(TB_CMD_BACK));
        let fb_pressed = exp.render_explorer_window_rgba32(w, h);
        assert_eq!(
            pixel_at(&fb_pressed, w, back_r.x, back_r.y),
            WinMePalette::BTN_SHADOW
        );
        assert_eq!(
            pixel_at(&fb_pressed, w, back_r.x + back_r.w - 1, back_r.y + back_r.h - 1),
            WinMePalette::BTN_HIGHLIGHT
        );
    }

    #[test]
    fn winme_classic_3d_bevels_dialogs_and_taskbar() {
        let mut exp = WinMeExplorerRecomp::default();
        let (w, h) = (640, 420);
        let fb = exp.render_rgba32(w, h);

        // Outer 2px raised window frame:
        // (0,0) = #D4D0C8, (1,1) = #FFFFFF, (w-2,h-2) = #808080, (w-1,h-1) = #404040.
        assert_eq!(pixel_at(&fb, w, 0, 0), WinMePalette::BTN_FACE);
        assert_eq!(pixel_at(&fb, w, 1, 1), WinMePalette::BTN_HIGHLIGHT);
        assert_eq!(
            pixel_at(&fb, w, w as i32 - 2, h as i32 - 2),
            WinMePalette::BTN_SHADOW
        );
        assert_eq!(
            pixel_at(&fb, w, w as i32 - 1, h as i32 - 1),
            WinMePalette::BTN_DKSHADOW
        );

        // All 3 embedded PE dialogs render with exact #0A246A -> #A6CAF0 titlebar gradient.
        for spec in ALL_DIALOGS {
            exp.open_dialog(spec.res_id).expect("dialog opens");
            let dlg_fb = exp.render_active_dialog_rgba32(420, 320).expect("renders");
            assert_eq!(dlg_fb.len(), 420 * 320 * 4);
            let tb = WinMeExplorerRecomp::titlebar_rect(420, 320);
            assert_eq!(
                pixel_at(&dlg_fb, 420, tb.x, tb.y),
                WinMePalette::TITLEBAR_ACTIVE_LEFT
            );
            assert_eq!(
                pixel_at(&dlg_fb, 420, tb.x + tb.w - 1, tb.y),
                WinMePalette::TITLEBAR_ACTIVE_RIGHT
            );
        }

        // Dialog 6 live preview updates visibly when Auto hide toggles.
        exp.open_dialog(IDD_TRAY_GENERAL).expect("general opens");
        let before = exp.render_active_dialog_rgba32(360, 320).expect("renders");
        assert!(exp.dialog_general_command(IDC_TRAYOPTAUTOHIDE));
        let after = exp.render_active_dialog_rgba32(360, 320).expect("renders");
        assert_ne!(before, after);

        // Taskbar rendering: top highlight row y=1 is #FFFFFF; Start button bevel flips when Start opens.
        let tb_closed = exp.render_taskbar_rgba32(800, 28);
        assert_eq!(pixel_at(&tb_closed, 800, 400, 1), WinMePalette::BTN_HIGHLIGHT);
        assert_eq!(pixel_at(&tb_closed, 800, 2, 4), WinMePalette::BTN_HIGHLIGHT);
        assert_eq!(pixel_at(&tb_closed, 800, 55, 25), WinMePalette::BTN_DKSHADOW);

        assert!(exp.wm_command(TRAYCMD_START_BUTTON));
        let tb_open = exp.render_taskbar_rgba32(800, 28);
        assert_eq!(pixel_at(&tb_open, 800, 2, 4), WinMePalette::BTN_DKSHADOW);
        assert_eq!(pixel_at(&tb_open, 800, 55, 25), WinMePalette::BTN_HIGHLIGHT);

        // Hiding clock via TNM_HIDECLOCK changes the rendered taskbar.
        assert!(exp.tray_notify_message(TNM_HIDECLOCK, 1));
        let tb_no_clock = exp.render_taskbar_rgba32(800, 28);
        assert_ne!(tb_open, tb_no_clock);

        // Edge cases: zero and tiny viewports do not panic.
        assert!(exp.render_explorer_window_rgba32(0, 0).is_empty());
        assert_eq!(exp.render_explorer_window_rgba32(16, 16).len(), 16 * 16 * 4);
        assert!(exp.render_taskbar_rgba32(0, 0).is_empty());
    }
}
