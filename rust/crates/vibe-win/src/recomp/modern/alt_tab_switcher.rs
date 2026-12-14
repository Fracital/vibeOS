//! Reassembled Windows Task Switcher (`TaskSwitcher`, Windows 95 through Windows 11).
//!
//! Covers per-edition Alt+Tab and Win+Tab Task View switching in `#![forbid(unsafe_code)]` Rust:
//! - Windows 95, 98, 2000, and XP (`#32771` `TaskSwitcherWnd`): classic 32x32 icon grid (7 columns),
//!   3D beveled or Luna-framed container, selection outline, and sunken active title bar.
//! - Windows 7 (`TaskSwitcherWnd` + `dwm.exe` Flip 3D): Aero Glass translucent frame, live window
//!   thumbnail previews, Aero Peek glass-outline desktop preview, Show Desktop tile, and Win+Tab
//!   Flip 3D cascading preview stack.
//! - Windows 8.1 (`twinui.dll`): flat Metro dark slate container with sharp selection frame and
//!   live thumbnails.
//! - Windows 10 and Windows 11 (`MultitaskingViewFrame` / `XamlExplorerHostIslandWindow`): Acrylic
//!   and Mica floating cards, hover close buttons, Snap Group badges, and full-screen Win+Tab Task
//!   View with Virtual Desktop management (create, switch, rename, reorder, close, move window,
//!   pin across all desktops).
//!
//! Embeds authentic `RecompDialogSpec` templates (5 dialogs, 42 controls), `RecompMenuItem` trees
//! (3 menus covering card context, virtual desktop context, and switcher options), `RecompAccel`
//! keyboard shortcuts (17 entries), `RT_STRING` table entries, and a complete interactive
//! `TaskSwitcherRecomp` state machine with `RecompDialogTree` and `uxtheme` RGBA32 rendering.

#![forbid(unsafe_code)]

use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 window class / message constants
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "explorer.exe";
pub const PE_SECONDARY_DLL: &str = "twinui.dll";
pub const PE_DWM_HOST: &str = "dwm.exe";
pub const PE_EDITION_SPAN: &str = "Windows 95 through Windows 11 (23H2)";

/// Authentic Win32 window class names across Windows eras.
pub const CLASS_TASK_SWITCHER_CLASSIC: &str = "#32771";
pub const CLASS_TASK_SWITCHER_WND: &str = "TaskSwitcherWnd";
pub const CLASS_TASK_SWITCHER_OVERLAY: &str = "TaskSwitcherOverlayWnd";
pub const CLASS_FLIP_3D: &str = "Flip3D";
pub const CLASS_MULTITASKING_VIEW: &str = "MultitaskingViewFrame";
pub const CLASS_XAML_HOST_ISLAND: &str = "XamlExplorerHostIslandWindow";

/// Primary PE import DLLs across Win95-11 task switchers.
pub const IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "uxtheme.dll",
    "dwmapi.dll",
    "SHELL32.dll",
    "twinui.dll",
    "twinui.appcore.dll",
];

// Standard Win32 messages.
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_SYSKEYDOWN: u32 = 0x0104;
pub const WM_SYSKEYUP: u32 = 0x0105;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_RBUTTONDOWN: u32 = 0x0204;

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
const WS_EX_TOPMOST: u32 = 0x0000_0008;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
const WS_EX_LAYERED: u32 = 0x0008_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;
const DS_CENTER: u32 = 0x0000_0800;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
const SS_SUNKEN: u32 = 0x0000_1000;
const SS_CENTER: u32 = 0x0000_0001;

const STYLE_DIALOG_POPUP: u32 = WS_POPUP | WS_BORDER | DS_SETFONT | DS_CENTER;
const STYLE_DIALOG_MODAL: u32 =
    WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_CENTER;

const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_CHECKBOX: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_STATIC_SUNKEN: u32 = WS_CHILD | WS_VISIBLE | SS_SUNKEN | SS_CENTER;
const STYLE_EDIT: u32 = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL;
const STYLE_COMBO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST;
const STYLE_LISTVIEW: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER;

// Win32 menu item flags.
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Win32 accelerator flags.
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;
pub const FWIN: u16 = 0x0020;

// Virtual key codes.
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_END: u16 = 0x23;
pub const VK_HOME: u16 = 0x24;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_KEY_D: u16 = 0x44;
pub const VK_F4: u16 = 0x73;

// ---------------------------------------------------------------------------
// Dialog, control, and command resource IDs
// ---------------------------------------------------------------------------

pub const IDD_ALT_TAB_CLASSIC: u32 = 32771;
pub const IDD_ALT_TAB_AERO: u32 = 32772;
pub const IDD_ALT_TAB_MODERN: u32 = 32773;
pub const IDD_TASK_VIEW: u32 = 32774;
pub const IDD_SWITCHER_SETTINGS: u32 = 32775;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDAPPLY: u32 = 3;

// Classic Alt+Tab control IDs.
pub const IDC_CLASSIC_ICON_GRID: u32 = 1001;
pub const IDC_CLASSIC_SELECTION_BOX: u32 = 1002;
pub const IDC_CLASSIC_TITLE_BANNER: u32 = 1003;
pub const IDC_CLASSIC_HINT_LABEL: u32 = 1004;

// Win7 Aero Alt+Tab control IDs.
pub const IDC_AERO_GLASS_FRAME: u32 = 1101;
pub const IDC_AERO_THUMB_GRID: u32 = 1102;
pub const IDC_AERO_TITLE_LABEL: u32 = 1103;
pub const IDC_AERO_PEEK_CHECK: u32 = 1104;
pub const IDC_AERO_SHOW_DESKTOP_BTN: u32 = 1105;
pub const IDC_AERO_FLIP3D_BTN: u32 = 1106;
pub const IDC_AERO_STATUS_TEXT: u32 = 1107;

// Win10/11 Modern Acrylic Alt+Tab control IDs.
pub const IDC_MODERN_ACRYLIC_PANEL: u32 = 1201;
pub const IDC_MODERN_CARD_GRID: u32 = 1202;
pub const IDC_MODERN_ACTIVE_HEADER: u32 = 1203;
pub const IDC_MODERN_SNAP_BADGE: u32 = 1204;
pub const IDC_MODERN_CLOSE_CARD_BTN: u32 = 1205;
pub const IDC_MODERN_TASK_VIEW_BTN: u32 = 1206;
pub const IDC_MODERN_SETTINGS_BTN: u32 = 1207;

// Win10/11 Task View (Win+Tab) control IDs.
pub const IDC_TV_HEADER_TITLE: u32 = 1301;
pub const IDC_TV_ACTIVE_DESKTOP_LABEL: u32 = 1302;
pub const IDC_TV_WINDOW_STAGE: u32 = 1303;
pub const IDC_TV_DESKTOP_STRIP: u32 = 1304;
pub const IDC_TV_NEW_DESKTOP_BTN: u32 = 1305;
pub const IDC_TV_RENAME_EDIT: u32 = 1306;
pub const IDC_TV_RENAME_APPLY_BTN: u32 = 1307;
pub const IDC_TV_CLOSE_DESKTOP_BTN: u32 = 1308;
pub const IDC_TV_DISMISS_BTN: u32 = 1309;

// Multitasking Settings dialog control IDs.
pub const IDC_SET_GROUP_EDITION: u32 = 1401;
pub const IDC_SET_EDITION_LABEL: u32 = 1402;
pub const IDC_SET_EDITION_COMBO: u32 = 1403;
pub const IDC_SET_GROUP_BEHAVIOR: u32 = 1404;
pub const IDC_SET_TABS_LABEL: u32 = 1405;
pub const IDC_SET_TABS_COMBO: u32 = 1406;
pub const IDC_SET_SCOPE_LABEL: u32 = 1407;
pub const IDC_SET_SCOPE_COMBO: u32 = 1408;
pub const IDC_SET_AERO_PEEK_CHECK: u32 = 1409;
pub const IDC_SET_SNAP_GROUPS_CHECK: u32 = 1410;
pub const IDC_SET_SHOW_DESKTOP_TILE_CHECK: u32 = 1411;
pub const IDC_SET_STICKY_DEFAULT_CHECK: u32 = 1412;

// Menu and accelerator command IDs.
pub const IDM_CARD_SWITCH_TO: u32 = 41001;
pub const IDM_CARD_SNAP_LEFT: u32 = 41002;
pub const IDM_CARD_SNAP_RIGHT: u32 = 41003;
pub const IDM_CARD_MOVE_DESKTOP_1: u32 = 41011;
pub const IDM_CARD_MOVE_DESKTOP_2: u32 = 41012;
pub const IDM_CARD_MOVE_DESKTOP_3: u32 = 41013;
pub const IDM_CARD_MOVE_NEW_DESKTOP: u32 = 41019;
pub const IDM_CARD_PIN_ALL_DESKTOPS: u32 = 41020;
pub const IDM_CARD_PIN_APP_ALL_DESKTOPS: u32 = 41021;
pub const IDM_CARD_CLOSE_WINDOW: u32 = 41022;

pub const IDM_DESKTOP_SWITCH: u32 = 41101;
pub const IDM_DESKTOP_RENAME: u32 = 41102;
pub const IDM_DESKTOP_MOVE_LEFT: u32 = 41103;
pub const IDM_DESKTOP_MOVE_RIGHT: u32 = 41104;
pub const IDM_DESKTOP_CLOSE: u32 = 41105;
pub const IDM_DESKTOP_NEW: u32 = 41106;
pub const IDM_DESKTOP_PREV: u32 = 41107;
pub const IDM_DESKTOP_NEXT: u32 = 41108;

pub const IDM_MODE_ALT_TAB: u32 = 41201;
pub const IDM_MODE_TASK_VIEW: u32 = 41202;
pub const IDM_MODE_FLIP_3D: u32 = 41203;
pub const IDM_TOGGLE_STICKY: u32 = 41204;
pub const IDM_TOGGLE_AERO_PEEK: u32 = 41205;
pub const IDM_OPEN_SETTINGS: u32 = 41206;
pub const IDM_DISMISS: u32 = 41207;

pub const IDM_NAV_NEXT: u32 = 41301;
pub const IDM_NAV_PREV: u32 = 41302;
pub const IDM_NAV_LEFT: u32 = 41303;
pub const IDM_NAV_RIGHT: u32 = 41304;
pub const IDM_NAV_UP: u32 = 41305;
pub const IDM_NAV_DOWN: u32 = 41306;
pub const IDM_NAV_HOME: u32 = 41307;
pub const IDM_NAV_END: u32 = 41308;
pub const IDM_NAV_COMMIT: u32 = 41309;
pub const IDM_OPEN_STICKY_ALT_TAB: u32 = 41310;

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec / RecompControlSpec definitions (5 dialogs, 42 controls)
// ---------------------------------------------------------------------------

pub const CONTROLS_ALT_TAB_CLASSIC: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CLASSIC_ICON_GRID,
        class_name: "SysListView32",
        text: "Task Icons",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 224,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_CLASSIC_SELECTION_BOX,
        class_name: "STATIC",
        text: "",
        style: STYLE_STATIC | WS_BORDER,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 28,
        cy: 26,
    },
    RecompControlSpec {
        id: IDC_CLASSIC_TITLE_BANNER,
        class_name: "STATIC",
        text: "File Explorer",
        style: STYLE_STATIC_SUNKEN,
        ex_style: WS_EX_CLIENTEDGE,
        x: 8,
        y: 78,
        cx: 224,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_CLASSIC_HINT_LABEL,
        class_name: "STATIC",
        text: "Release Alt to switch, Esc to cancel",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 8,
        y: 98,
        cx: 224,
        cy: 10,
    },
];

pub const DLG_ALT_TAB_CLASSIC: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ALT_TAB_CLASSIC,
    title: "Task Switcher",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_DIALOG_POPUP,
    ex_style: WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
    x: 0,
    y: 0,
    cx: 240,
    cy: 114,
    controls: CONTROLS_ALT_TAB_CLASSIC,
};

pub const CONTROLS_ALT_TAB_AERO: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_AERO_GLASS_FRAME,
        class_name: "TaskSwitcherOverlayWnd",
        text: "Aero Glass Container",
        style: STYLE_STATIC,
        ex_style: WS_EX_LAYERED,
        x: 4,
        y: 4,
        cx: 352,
        cy: 138,
    },
    RecompControlSpec {
        id: IDC_AERO_TITLE_LABEL,
        class_name: "STATIC",
        text: "Documents - Windows Explorer",
        style: STYLE_STATIC | SS_CENTER,
        ex_style: 0,
        x: 12,
        y: 10,
        cx: 336,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AERO_THUMB_GRID,
        class_name: "SysListView32",
        text: "Live Thumbnails",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 12,
        y: 28,
        cx: 336,
        cy: 84,
    },
    RecompControlSpec {
        id: IDC_AERO_PEEK_CHECK,
        class_name: "BUTTON",
        text: "Aero &Peek preview",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 12,
        y: 118,
        cx: 94,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AERO_SHOW_DESKTOP_BTN,
        class_name: "BUTTON",
        text: "Show &Desktop",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 112,
        y: 117,
        cx: 66,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_AERO_FLIP3D_BTN,
        class_name: "BUTTON",
        text: "&Flip 3D",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 184,
        y: 117,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_AERO_STATUS_TEXT,
        class_name: "STATIC",
        text: "DWM composition active",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 240,
        y: 119,
        cx: 108,
        cy: 12,
    },
];

pub const DLG_ALT_TAB_AERO: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ALT_TAB_AERO,
    title: "Aero Task Switcher",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_POPUP,
    ex_style: WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED,
    x: 0,
    y: 0,
    cx: 360,
    cy: 146,
    controls: CONTROLS_ALT_TAB_AERO,
};

pub const CONTROLS_ALT_TAB_MODERN: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_MODERN_ACRYLIC_PANEL,
        class_name: "MultitaskingViewFrame",
        text: "Acrylic Switcher Backdrop",
        style: STYLE_STATIC,
        ex_style: WS_EX_LAYERED,
        x: 4,
        y: 4,
        cx: 392,
        cy: 152,
    },
    RecompControlSpec {
        id: IDC_MODERN_ACTIVE_HEADER,
        class_name: "STATIC",
        text: "File Explorer",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 10,
        cx: 220,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_MODERN_SNAP_BADGE,
        class_name: "STATIC",
        text: "Snap Group",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 240,
        y: 10,
        cx: 74,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_MODERN_CARD_GRID,
        class_name: "SysListView32",
        text: "Acrylic Cards",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 14,
        y: 28,
        cx: 372,
        cy: 98,
    },
    RecompControlSpec {
        id: IDC_MODERN_CLOSE_CARD_BTN,
        class_name: "BUTTON",
        text: "&Close Window",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 14,
        y: 132,
        cx: 72,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MODERN_TASK_VIEW_BTN,
        class_name: "BUTTON",
        text: "&Task View",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 92,
        y: 132,
        cx: 64,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_MODERN_SETTINGS_BTN,
        class_name: "BUTTON",
        text: "&Settings...",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 322,
        y: 132,
        cx: 64,
        cy: 16,
    },
];

pub const DLG_ALT_TAB_MODERN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ALT_TAB_MODERN,
    title: "Multitasking Switcher",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_POPUP,
    ex_style: WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED,
    x: 0,
    y: 0,
    cx: 400,
    cy: 160,
    controls: CONTROLS_ALT_TAB_MODERN,
};

pub const CONTROLS_TASK_VIEW: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TV_HEADER_TITLE,
        class_name: "STATIC",
        text: "Task View",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 14,
        y: 8,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TV_ACTIVE_DESKTOP_LABEL,
        class_name: "STATIC",
        text: "Desktop 1",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 140,
        y: 8,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TV_DISMISS_BTN,
        class_name: "BUTTON",
        text: "Close Task View",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 368,
        y: 6,
        cx: 78,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_TV_WINDOW_STAGE,
        class_name: "SysListView32",
        text: "Active Desktop Windows",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 14,
        y: 28,
        cx: 432,
        cy: 132,
    },
    RecompControlSpec {
        id: IDC_TV_DESKTOP_STRIP,
        class_name: "SysListView32",
        text: "Virtual Desktops",
        style: STYLE_LISTVIEW,
        ex_style: 0,
        x: 14,
        y: 168,
        cx: 344,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_TV_NEW_DESKTOP_BTN,
        class_name: "BUTTON",
        text: "+ &New desktop",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 364,
        y: 168,
        cx: 82,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_TV_CLOSE_DESKTOP_BTN,
        class_name: "BUTTON",
        text: "Close &desktop",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 364,
        y: 192,
        cx: 82,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_TV_RENAME_EDIT,
        class_name: "EDIT",
        text: "Desktop 1",
        style: STYLE_EDIT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 14,
        y: 218,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TV_RENAME_APPLY_BTN,
        class_name: "BUTTON",
        text: "&Rename",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 180,
        y: 217,
        cx: 56,
        cy: 16,
    },
];

pub const DLG_TASK_VIEW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TASK_VIEW,
    title: "Task View",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_POPUP,
    ex_style: WS_EX_TOPMOST | WS_EX_LAYERED,
    x: 0,
    y: 0,
    cx: 460,
    cy: 240,
    controls: CONTROLS_TASK_VIEW,
};

pub const CONTROLS_SWITCHER_SETTINGS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SET_GROUP_EDITION,
        class_name: "BUTTON",
        text: "Visual Edition",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 244,
        cy: 40,
    },
    RecompControlSpec {
        id: IDC_SET_EDITION_LABEL,
        class_name: "STATIC",
        text: "Windows &edition:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 24,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_EDITION_COMBO,
        class_name: "COMBOBOX",
        text: "Windows 11",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 96,
        y: 22,
        cx: 146,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_SET_GROUP_BEHAVIOR,
        class_name: "BUTTON",
        text: "Alt+Tab and Virtual Desktops",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 54,
        cx: 244,
        cy: 112,
    },
    RecompControlSpec {
        id: IDC_SET_TABS_LABEL,
        class_name: "STATIC",
        text: "Alt+Tab &tabs:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 70,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_TABS_COMBO,
        class_name: "COMBOBOX",
        text: "Open windows only",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 96,
        y: 68,
        cx: 146,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_SET_SCOPE_LABEL,
        class_name: "STATIC",
        text: "Desktop &scope:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 90,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_SCOPE_COMBO,
        class_name: "COMBOBOX",
        text: "Only the desktop I'm using",
        style: STYLE_COMBO,
        ex_style: 0,
        x: 96,
        y: 88,
        cx: 146,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_SET_AERO_PEEK_CHECK,
        class_name: "BUTTON",
        text: "Enable Aero &Peek live desktop preview (Win7)",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 110,
        cx: 224,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_SNAP_GROUPS_CHECK,
        class_name: "BUTTON",
        text: "Show &Snap Groups in Alt+Tab and Task View (Win11)",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 124,
        cx: 224,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_SHOW_DESKTOP_TILE_CHECK,
        class_name: "BUTTON",
        text: "Include Show &Desktop tile in Alt+Tab (Win7+)",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 138,
        cx: 224,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SET_STICKY_DEFAULT_CHECK,
        class_name: "BUTTON",
        text: "Keep switcher open until click or Enter (&sticky)",
        style: STYLE_CHECKBOX,
        ex_style: 0,
        x: 16,
        y: 152,
        cx: 224,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 82,
        y: 174,
        cx: 52,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 140,
        y: 174,
        cx: 52,
        cy: 16,
    },
    RecompControlSpec {
        id: IDAPPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 198,
        y: 174,
        cx: 52,
        cy: 16,
    },
];

pub const DLG_SWITCHER_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SWITCHER_SETTINGS,
    title: "Multitasking Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: STYLE_DIALOG_MODAL,
    ex_style: WS_EX_TOPMOST,
    x: 0,
    y: 0,
    cx: 260,
    cy: 198,
    controls: CONTROLS_SWITCHER_SETTINGS,
};

pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DLG_ALT_TAB_CLASSIC,
    &DLG_ALT_TAB_AERO,
    &DLG_ALT_TAB_MODERN,
    &DLG_TASK_VIEW,
    &DLG_SWITCHER_SETTINGS,
];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees (3 menus)
// ---------------------------------------------------------------------------

pub const SUBMENU_MOVE_TO_DESKTOP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CARD_MOVE_DESKTOP_1,
        flags: MF_STRING,
        text: "Desktop &1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CARD_MOVE_DESKTOP_2,
        flags: MF_STRING,
        text: "Desktop &2",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CARD_MOVE_DESKTOP_3,
        flags: MF_STRING,
        text: "Desktop &3",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CARD_MOVE_NEW_DESKTOP,
        flags: MF_STRING,
        text: "&New desktop",
        children: &[],
    },
];

pub const MENU_WINDOW_CARD_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CARD_SWITCH_TO,
        flags: MF_STRING,
        text: "&Switch to",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CARD_SNAP_LEFT,
        flags: MF_STRING,
        text: "Snap &left",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CARD_SNAP_RIGHT,
        flags: MF_STRING,
        text: "Snap &right",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Move to",
        children: SUBMENU_MOVE_TO_DESKTOP,
    },
    RecompMenuItem {
        id: IDM_CARD_PIN_ALL_DESKTOPS,
        flags: MF_STRING,
        text: "Show this window on &all desktops",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CARD_PIN_APP_ALL_DESKTOPS,
        flags: MF_STRING,
        text: "Show windows from this a&pp on all desktops",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CARD_CLOSE_WINDOW,
        flags: MF_STRING,
        text: "&Close",
        children: &[],
    },
];

pub const MENU_DESKTOP_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_DESKTOP_SWITCH,
        flags: MF_STRING,
        text: "&Switch to desktop",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DESKTOP_RENAME,
        flags: MF_STRING,
        text: "&Rename",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DESKTOP_MOVE_LEFT,
        flags: MF_STRING,
        text: "Move &left",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DESKTOP_MOVE_RIGHT,
        flags: MF_STRING,
        text: "Move ri&ght",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DESKTOP_CLOSE,
        flags: MF_STRING,
        text: "&Close",
        children: &[],
    },
];

pub const MENU_SWITCHER_SYSTEM: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_MODE_ALT_TAB,
        flags: MF_STRING,
        text: "&Alt+Tab Switcher",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MODE_TASK_VIEW,
        flags: MF_STRING,
        text: "&Task View (Win+Tab)",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MODE_FLIP_3D,
        flags: MF_STRING,
        text: "&Flip 3D (Windows 7)",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOGGLE_STICKY,
        flags: MF_STRING,
        text: "&Sticky Mode (Ctrl+Alt+Tab)",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOGGLE_AERO_PEEK,
        flags: MF_STRING,
        text: "Aero &Peek Preview",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_SETTINGS,
        flags: MF_STRING,
        text: "Multitasking S&ettings...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DISMISS,
        flags: MF_STRING,
        text: "&Dismiss\tEsc",
        children: &[],
    },
];

pub const ALL_MENU_TREES: &[(&str, &[RecompMenuItem])] = &[
    ("IDR_WINDOW_CARD_CONTEXT", MENU_WINDOW_CARD_CONTEXT),
    ("IDR_DESKTOP_CONTEXT", MENU_DESKTOP_CONTEXT),
    ("IDR_SWITCHER_SYSTEM", MENU_SWITCHER_SYSTEM),
];

// ---------------------------------------------------------------------------
// Authentic RecompAccel table (17 entries)
// ---------------------------------------------------------------------------

pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_TAB,
        cmd: IDM_NAV_NEXT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT | FSHIFT,
        key: VK_TAB,
        cmd: IDM_NAV_PREV as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FALT,
        key: VK_TAB,
        cmd: IDM_OPEN_STICKY_ALT_TAB as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FWIN,
        key: VK_TAB,
        cmd: IDM_MODE_TASK_VIEW as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_TAB,
        cmd: IDM_NAV_NEXT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FSHIFT,
        key: VK_TAB,
        cmd: IDM_NAV_PREV as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_LEFT,
        cmd: IDM_NAV_LEFT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_RIGHT,
        cmd: IDM_NAV_RIGHT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_UP,
        cmd: IDM_NAV_UP as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DOWN,
        cmd: IDM_NAV_DOWN as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_HOME,
        cmd: IDM_NAV_HOME as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_END,
        cmd: IDM_NAV_END as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_RETURN,
        cmd: IDM_NAV_COMMIT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDM_DISMISS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE,
        cmd: IDM_CARD_CLOSE_WINDOW as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FWIN,
        key: VK_KEY_D,
        cmd: IDM_DESKTOP_NEW as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FWIN,
        key: VK_F4,
        cmd: IDM_DESKTOP_CLOSE as u16,
    },
];

/// Localized `RT_STRING` table entries for Task Switcher and Task View.
pub const STRING_TABLE: &[(u32, &str)] = &[
    (100, "Task Switcher"),
    (101, "Desktop"),
    (102, "Task View"),
    (103, "New desktop"),
    (104, "Show desktop"),
    (105, "Aero Peek"),
    (106, "Flip 3D"),
    (107, "No open windows"),
    (108, "Snap Group"),
    (109, "Pinned on all desktops"),
    (110, "Open windows only"),
    (111, "Open windows and 3 most recent tabs"),
    (112, "Open windows and 5 most recent tabs"),
    (113, "Only the desktop I'm using"),
    (114, "All desktops"),
];

pub fn lookup_string(id: u32) -> Option<&'static str> {
    STRING_TABLE.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

// ---------------------------------------------------------------------------
// Edition, Mode, Settings, and Data Model
// ---------------------------------------------------------------------------

/// Windows edition controlling visual appearance, layout, and available modes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SwitcherEdition {
    Win95,
    Win98,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl SwitcherEdition {
    pub const ALL: [SwitcherEdition; 8] = [
        Self::Win95,
        Self::Win98,
        Self::Win2000,
        Self::WinXp,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Win95 => "Windows 95",
            Self::Win98 => "Windows 98",
            Self::Win2000 => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }

    pub const fn theme_era(self) -> ThemeEra {
        match self {
            Self::Win95 | Self::Win98 | Self::Win2000 => ThemeEra::Classic9x2k,
            Self::WinXp => ThemeEra::WinXpLuna,
            Self::Win7 => ThemeEra::Win7Aero,
            Self::Win81 => ThemeEra::Win81Metro,
            Self::Win10 => ThemeEra::Win10Fluent,
            Self::Win11 => ThemeEra::Win11WinUi3,
        }
    }

    pub const fn window_class(self) -> &'static str {
        match self {
            Self::Win95 | Self::Win98 | Self::Win2000 | Self::WinXp => CLASS_TASK_SWITCHER_CLASSIC,
            Self::Win7 => CLASS_TASK_SWITCHER_WND,
            Self::Win81 | Self::Win10 => CLASS_MULTITASKING_VIEW,
            Self::Win11 => CLASS_XAML_HOST_ISLAND,
        }
    }

    pub const fn base_units(self) -> DialogBaseUnits {
        match self {
            Self::Win95 | Self::Win98 | Self::Win2000 => DialogBaseUnits::MS_SHELL_DLG_8,
            Self::WinXp => DialogBaseUnits::TAHOMA_8,
            Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => DialogBaseUnits::SEGOE_UI_9,
        }
    }

    /// True for Win95, Win98, Win2000, and WinXP classic 32x32 icon grid switchers.
    pub const fn uses_icon_box(self) -> bool {
        matches!(self, Self::Win95 | Self::Win98 | Self::Win2000 | Self::WinXp)
    }

    /// True for Win7 Aero Glass thumbnail switcher with Aero Peek and Flip 3D.
    pub const fn supports_aero_peek(self) -> bool {
        matches!(self, Self::Win7)
    }

    /// True for Win10 and Win11 Acrylic/Mica cards and Win+Tab Virtual Desktops.
    pub const fn supports_task_view(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    /// True for Win11 rounded corners and Snap Group badges.
    pub const fn supports_snap_groups(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// True when the switcher includes a trailing Show Desktop tile in Alt+Tab.
    pub const fn supports_show_desktop_tile(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    /// True when cards expose an interactive close button on hover.
    pub const fn has_card_close_button(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::Win95 | Self::Win98 | Self::Win2000 | Self::WinXp => &DLG_ALT_TAB_CLASSIC,
            Self::Win7 => &DLG_ALT_TAB_AERO,
            Self::Win81 | Self::Win10 | Self::Win11 => &DLG_ALT_TAB_MODERN,
        }
    }

    pub const fn max_columns(self) -> usize {
        match self {
            Self::Win95 | Self::Win98 | Self::Win2000 | Self::WinXp => 7,
            Self::Win7 => 6,
            Self::Win81 | Self::Win10 | Self::Win11 => 5,
        }
    }

    const fn font_smoothing_mode(self) -> WindowsFontSmoothingMode {
        match self {
            Self::Win95 | Self::Win98 | Self::Win2000 => WindowsFontSmoothingMode::Aliased1Bit,
            Self::WinXp => WindowsFontSmoothingMode::ClearTypeGdiRgb,
            Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => {
                WindowsFontSmoothingMode::DirectWriteClearType
            }
        }
    }
}

/// Active switcher overlay mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SwitcherMode {
    Closed,
    AltTab,
    TaskView,
    Flip3D,
    SettingsModal,
}

/// Alt+Tab browser tab inclusion setting (Win10/11 Multitasking Settings).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AltTabBrowserTabs {
    WindowsOnly,
    Recent3Tabs,
    Recent5Tabs,
}

impl AltTabBrowserTabs {
    pub const fn label(self) -> &'static str {
        match self {
            Self::WindowsOnly => "Open windows only",
            Self::Recent3Tabs => "Open windows and 3 most recent tabs",
            Self::Recent5Tabs => "Open windows and 5 most recent tabs",
        }
    }

    pub const fn cycle(self) -> Self {
        match self {
            Self::WindowsOnly => Self::Recent3Tabs,
            Self::Recent3Tabs => Self::Recent5Tabs,
            Self::Recent5Tabs => Self::WindowsOnly,
        }
    }
}

/// Virtual desktop filtering scope for Alt+Tab.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DesktopFilterScope {
    CurrentDesktopOnly,
    AllDesktops,
}

impl DesktopFilterScope {
    pub const fn label(self) -> &'static str {
        match self {
            Self::CurrentDesktopOnly => "Only the desktop I'm using",
            Self::AllDesktops => "All desktops",
        }
    }

    pub const fn toggle(self) -> Self {
        match self {
            Self::CurrentDesktopOnly => Self::AllDesktops,
            Self::AllDesktops => Self::CurrentDesktopOnly,
        }
    }
}

/// Snap placement state for a window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SnapState {
    None,
    Left,
    Right,
}

/// A live top-level window tracked by the switcher.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SwitcherWindowItem {
    pub hwnd: u32,
    pub title: String,
    pub app_name: String,
    pub desktop_id: u32,
    pub pinned_all_desktops: bool,
    pub minimized: bool,
    pub snap_state: SnapState,
    pub snap_group_id: Option<u32>,
    pub icon_color: [u8; 4],
    pub icon_glyph: char,
    pub preview_accent: [u8; 4],
    pub preview_bg: [u8; 4],
    pub preview_lines: Vec<String>,
    pub is_show_desktop: bool,
    pub mru_rank: u32,
}

/// A virtual desktop in Windows 10/11 Task View.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VirtualDesktop {
    pub id: u32,
    pub name: String,
    pub wallpaper_tint: [u8; 4],
}

/// Windows 7 Aero Peek live desktop preview state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AeroPeekState {
    pub enabled: bool,
    pub active: bool,
    pub peeked_hwnd: Option<u32>,
    pub glass_outline_alpha: u8,
}

/// Computed layout for a single window tile or thumbnail card.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TileLayout {
    pub visible_index: usize,
    pub hwnd: u32,
    pub rect: PxRect,
    pub preview_rect: PxRect,
    pub close_rect: Option<PxRect>,
    pub row: usize,
    pub col: usize,
}

/// Computed layout for a virtual desktop tile in Win+Tab Task View.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DesktopTileLayout {
    pub index: usize,
    pub desktop_id: u32,
    pub rect: PxRect,
    pub close_rect: Option<PxRect>,
}

/// Full geometry snapshot for the active switcher mode and viewport.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SwitcherLayout {
    pub viewport_w: u32,
    pub viewport_h: u32,
    pub container_rect: PxRect,
    pub title_banner_rect: PxRect,
    pub columns: usize,
    pub rows: usize,
    pub tiles: Vec<TileLayout>,
    pub desktop_strip_rect: Option<PxRect>,
    pub desktop_tiles: Vec<DesktopTileLayout>,
    pub new_desktop_btn_rect: Option<PxRect>,
}

/// Hit-test target inside the switcher viewport.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SwitcherHitTarget {
    None,
    WindowTile(usize),
    WindowCloseButton(usize),
    DesktopTile(usize),
    DesktopCloseButton(usize),
    NewDesktopButton,
    DialogControl(u32),
    BackdropOutside,
}

/// Outcome returned by state machine interactions.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SwitcherAction {
    None,
    Opened(SwitcherMode),
    SelectionChanged(u32),
    ActivateWindow(u32),
    ShowDesktop,
    ClosedWindow(u32),
    SwitchedDesktop(u32),
    CreatedDesktop(u32),
    ClosedDesktop(u32),
    RenamedDesktop(u32, String),
    MovedWindowToDesktop { hwnd: u32, desktop_id: u32 },
    SnappedWindow { hwnd: u32, snap: SnapState },
    Dismissed,
    SettingsApplied,
}

// ---------------------------------------------------------------------------
// Complete interactive TaskSwitcherRecomp state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct TaskSwitcherRecomp {
    pub edition: SwitcherEdition,
    pub mode: SwitcherMode,
    pub sticky: bool,
    pub sticky_by_default: bool,
    pub alt_held: bool,
    pub windows: Vec<SwitcherWindowItem>,
    pub desktops: Vec<VirtualDesktop>,
    pub active_desktop_id: u32,
    pub next_desktop_id: u32,
    pub selected_index: usize,
    pub hovered_index: Option<usize>,
    pub hovered_close_index: Option<usize>,
    pub hovered_desktop_index: Option<usize>,
    pub active_hwnd: Option<u32>,
    pub aero_peek: AeroPeekState,
    pub browser_tabs_mode: AltTabBrowserTabs,
    pub desktop_scope: DesktopFilterScope,
    pub show_snap_groups: bool,
    pub include_show_desktop_tile: bool,
    pub active_context_menu: Option<&'static str>,
    pub rename_draft: String,
    pub status_message: String,
    pub dialog_tree: RecompDialogTree,
    pub task_view_tree: RecompDialogTree,
    pub settings_tree: RecompDialogTree,
    mru_counter: u32,
}

impl TaskSwitcherRecomp {
    /// Creates a new `TaskSwitcherRecomp` pre-populated with realistic desktop windows and
    /// virtual desktops for the chosen Windows edition.
    pub fn new(edition: SwitcherEdition) -> Self {
        let base_units = edition.base_units();
        let dialog_tree = RecompDialogTree::from_spec(edition.dialog_spec(), 0x8000, base_units);
        let task_view_tree =
            RecompDialogTree::from_spec(&DLG_TASK_VIEW, 0x8100, DialogBaseUnits::SEGOE_UI_9);
        let settings_tree = RecompDialogTree::from_spec(
            &DLG_SWITCHER_SETTINGS,
            0x8200,
            DialogBaseUnits::SEGOE_UI_9,
        );

        let desktops = vec![
            VirtualDesktop {
                id: 1,
                name: "Desktop 1".to_string(),
                wallpaper_tint: [0x14, 0x3A, 0x6E, 0xFF],
            },
            VirtualDesktop {
                id: 2,
                name: "Work".to_string(),
                wallpaper_tint: [0x1C, 0x4A, 0x4E, 0xFF],
            },
        ];

        let windows = Self::default_windows();
        let active_hwnd = windows.first().map(|w| w.hwnd);

        let mut this = Self {
            edition,
            mode: SwitcherMode::Closed,
            sticky: false,
            sticky_by_default: false,
            alt_held: false,
            windows,
            desktops,
            active_desktop_id: 1,
            next_desktop_id: 3,
            selected_index: 0,
            hovered_index: None,
            hovered_close_index: None,
            hovered_desktop_index: None,
            active_hwnd,
            aero_peek: AeroPeekState {
                enabled: edition.supports_aero_peek(),
                active: false,
                peeked_hwnd: None,
                glass_outline_alpha: 0x38,
            },
            browser_tabs_mode: AltTabBrowserTabs::WindowsOnly,
            desktop_scope: DesktopFilterScope::CurrentDesktopOnly,
            show_snap_groups: edition.supports_snap_groups(),
            include_show_desktop_tile: edition.supports_show_desktop_tile(),
            active_context_menu: None,
            rename_draft: "Desktop 1".to_string(),
            status_message: format!("Ready ({})", edition.display_name()),
            dialog_tree,
            task_view_tree,
            settings_tree,
            mru_counter: 100,
        };
        this.sync_dialog_trees();
        this
    }

    fn default_windows() -> Vec<SwitcherWindowItem> {
        vec![
            SwitcherWindowItem {
                hwnd: 0x1001,
                title: "Documents - File Explorer".to_string(),
                app_name: "File Explorer".to_string(),
                desktop_id: 1,
                pinned_all_desktops: false,
                minimized: false,
                snap_state: SnapState::Left,
                snap_group_id: Some(1),
                icon_color: [0xE8, 0xB8, 0x38, 0xFF],
                icon_glyph: 'E',
                preview_accent: [0xD9, 0xA4, 0x22, 0xFF],
                preview_bg: [0xFA, 0xFA, 0xFC, 0xFF],
                preview_lines: vec![
                    "Quick access  >  Documents".to_string(),
                    "Projects/   Notes.txt   Specs.pdf".to_string(),
                ],
                is_show_desktop: false,
                mru_rank: 60,
            },
            SwitcherWindowItem {
                hwnd: 0x1002,
                title: "notes.txt - Notepad".to_string(),
                app_name: "Notepad".to_string(),
                desktop_id: 1,
                pinned_all_desktops: false,
                minimized: false,
                snap_state: SnapState::Right,
                snap_group_id: Some(1),
                icon_color: [0x3B, 0x8E, 0xD0, 0xFF],
                icon_glyph: 'N',
                preview_accent: [0x2B, 0x6C, 0xB0, 0xFF],
                preview_bg: [0xFF, 0xFF, 0xFF, 0xFF],
                preview_lines: vec![
                    "vibeOS Task Switcher Notes".to_string(),
                    "- Alt+Tab MRU ordering verified".to_string(),
                ],
                is_show_desktop: false,
                mru_rank: 50,
            },
            SwitcherWindowItem {
                hwnd: 0x1003,
                title: "Command Prompt".to_string(),
                app_name: "Command Prompt".to_string(),
                desktop_id: 1,
                pinned_all_desktops: false,
                minimized: false,
                snap_state: SnapState::None,
                snap_group_id: None,
                icon_color: [0x22, 0x22, 0x26, 0xFF],
                icon_glyph: '>',
                preview_accent: [0x14, 0x14, 0x18, 0xFF],
                preview_bg: [0x0C, 0x0C, 0x0E, 0xFF],
                preview_lines: vec![
                    "C:\\Users\\Darcy> dir".to_string(),
                    "12 File(s)  48,192 bytes".to_string(),
                ],
                is_show_desktop: false,
                mru_rank: 40,
            },
            SwitcherWindowItem {
                hwnd: 0x1004,
                title: "vibeOS Documentation - Browser".to_string(),
                app_name: "Browser".to_string(),
                desktop_id: 1,
                pinned_all_desktops: false,
                minimized: false,
                snap_state: SnapState::None,
                snap_group_id: None,
                icon_color: [0x1A, 0x73, 0xE8, 0xFF],
                icon_glyph: 'W',
                preview_accent: [0x00, 0x67, 0xC0, 0xFF],
                preview_bg: [0xF5, 0xF7, 0xFA, 0xFF],
                preview_lines: vec![
                    "https://vibeos.local/docs".to_string(),
                    "Desktop Window Manager & Shell".to_string(),
                ],
                is_show_desktop: false,
                mru_rank: 30,
            },
            SwitcherWindowItem {
                hwnd: 0x1005,
                title: "Calculator".to_string(),
                app_name: "Calculator".to_string(),
                desktop_id: 1,
                pinned_all_desktops: false,
                minimized: false,
                snap_state: SnapState::None,
                snap_group_id: None,
                icon_color: [0x4B, 0x55, 0x63, 0xFF],
                icon_glyph: '=',
                preview_accent: [0x37, 0x41, 0x51, 0xFF],
                preview_bg: [0xF3, 0xF4, 0xF6, 0xFF],
                preview_lines: vec!["Standard   42.0".to_string(), "7  8  9  /  4  5  6".to_string()],
                is_show_desktop: false,
                mru_rank: 20,
            },
            SwitcherWindowItem {
                hwnd: 0x1006,
                title: "Task Manager".to_string(),
                app_name: "Task Manager".to_string(),
                desktop_id: 2,
                pinned_all_desktops: false,
                minimized: false,
                snap_state: SnapState::None,
                snap_group_id: None,
                icon_color: [0x18, 0x8A, 0x42, 0xFF],
                icon_glyph: 'T',
                preview_accent: [0x15, 0x7A, 0x3A, 0xFF],
                preview_bg: [0xFA, 0xFC, 0xFA, 0xFF],
                preview_lines: vec![
                    "CPU 12%   Memory 41%".to_string(),
                    "explorer.exe  dwm.exe".to_string(),
                ],
                is_show_desktop: false,
                mru_rank: 10,
            },
        ]
    }

    /// Switches the active Windows visual edition and rebuilds the primary `RecompDialogTree`.
    pub fn set_edition(&mut self, edition: SwitcherEdition) {
        self.edition = edition;
        self.dialog_tree =
            RecompDialogTree::from_spec(edition.dialog_spec(), 0x8000, edition.base_units());
        self.aero_peek.enabled = edition.supports_aero_peek();
        if !edition.supports_aero_peek() {
            self.aero_peek.active = false;
            self.aero_peek.peeked_hwnd = None;
        }
        self.show_snap_groups = edition.supports_snap_groups();
        self.include_show_desktop_tile = edition.supports_show_desktop_tile();
        self.status_message = format!("Edition switched to {}", edition.display_name());
        self.clamp_selection();
        self.sync_dialog_trees();
    }

    /// Returns the ordered list of window items visible in the current mode and desktop scope.
    pub fn visible_items(&self) -> Vec<SwitcherWindowItem> {
        let mut list: Vec<SwitcherWindowItem> = self
            .windows
            .iter()
            .filter(|w| {
                if self.edition.supports_task_view() {
                    if self.mode == SwitcherMode::TaskView {
                        w.desktop_id == self.active_desktop_id || w.pinned_all_desktops
                    } else {
                        match self.desktop_scope {
                            DesktopFilterScope::CurrentDesktopOnly => {
                                w.desktop_id == self.active_desktop_id || w.pinned_all_desktops
                            }
                            DesktopFilterScope::AllDesktops => true,
                        }
                    }
                } else {
                    true
                }
            })
            .cloned()
            .collect();

        // Most recently used first, matching authentic Windows Alt+Tab Z-order.
        list.sort_by(|a, b| b.mru_rank.cmp(&a.mru_rank).then_with(|| a.hwnd.cmp(&b.hwnd)));

        // Win7+ Alt+Tab includes a trailing "Desktop" tile to minimize all windows.
        if self.mode == SwitcherMode::AltTab
            && self.edition.supports_show_desktop_tile()
            && self.include_show_desktop_tile
        {
            list.push(SwitcherWindowItem {
                hwnd: 0,
                title: "Desktop".to_string(),
                app_name: "Desktop".to_string(),
                desktop_id: self.active_desktop_id,
                pinned_all_desktops: true,
                minimized: false,
                snap_state: SnapState::None,
                snap_group_id: None,
                icon_color: [0x22, 0x66, 0xB8, 0xFF],
                icon_glyph: 'D',
                preview_accent: [0x1C, 0x52, 0x99, 0xFF],
                preview_bg: [0x1B, 0x4C, 0x8A, 0xFF],
                preview_lines: vec!["Show Desktop".to_string()],
                is_show_desktop: true,
                mru_rank: 0,
            });
        }

        list
    }

    /// Returns the currently selected visible window item, if any.
    pub fn selected_item(&self) -> Option<SwitcherWindowItem> {
        let items = self.visible_items();
        if items.is_empty() {
            return None;
        }
        let idx = self.selected_index.min(items.len() - 1);
        Some(items[idx].clone())
    }

    fn clamp_selection(&mut self) {
        let count = self.visible_items().len();
        if count == 0 {
            self.selected_index = 0;
        } else if self.selected_index >= count {
            self.selected_index = count - 1;
        }
    }

    fn update_aero_peek(&mut self) {
        if self.edition.supports_aero_peek()
            && self.aero_peek.enabled
            && matches!(self.mode, SwitcherMode::AltTab | SwitcherMode::Flip3D)
        {
            if let Some(item) = self.selected_item() {
                self.aero_peek.active = true;
                self.aero_peek.peeked_hwnd = if item.is_show_desktop {
                    None
                } else {
                    Some(item.hwnd)
                };
            }
        } else {
            self.aero_peek.active = false;
            self.aero_peek.peeked_hwnd = None;
        }
    }

    /// Starts or advances Alt+Tab switching. When closed, opens Alt+Tab and advances immediately
    /// to the second MRU window (index 1, or last item if `reverse`).
    pub fn begin_or_step_alt_tab(&mut self, reverse: bool) -> SwitcherAction {
        let was_closed = self.mode != SwitcherMode::AltTab;
        if was_closed {
            self.mode = SwitcherMode::AltTab;
            self.alt_held = true;
            self.sticky = self.sticky_by_default;
            self.hovered_index = None;
            self.hovered_close_index = None;
            let count = self.visible_items().len();
            if count > 1 {
                self.selected_index = if reverse { count - 1 } else { 1 };
            } else {
                self.selected_index = 0;
            }
            self.update_aero_peek();
            self.sync_dialog_trees();
            return SwitcherAction::Opened(SwitcherMode::AltTab);
        }

        self.step_selection(if reverse { -1 } else { 1 })
    }

    /// Opens sticky Alt+Tab (`Ctrl+Alt+Tab`), which stays open after releasing Alt.
    pub fn begin_sticky_alt_tab(&mut self) -> SwitcherAction {
        let action = self.begin_or_step_alt_tab(false);
        self.sticky = true;
        self.alt_held = false;
        self.status_message = "Sticky Alt+Tab active".to_string();
        self.sync_dialog_trees();
        action
    }

    /// Toggles Win+Tab: opens Task View on Win10/11, Flip 3D on Win7, or sticky Alt+Tab on
    /// Win95/98/2000/XP/8.1.
    pub fn toggle_task_view(&mut self) -> SwitcherAction {
        let target_mode = if self.edition.supports_task_view() {
            SwitcherMode::TaskView
        } else if self.edition.supports_aero_peek() {
            SwitcherMode::Flip3D
        } else {
            SwitcherMode::AltTab
        };

        if self.mode == target_mode {
            return self.dismiss();
        }

        self.mode = target_mode;
        self.sticky = true;
        self.alt_held = false;
        self.selected_index = 0;
        self.hovered_index = None;
        self.hovered_close_index = None;
        self.update_aero_peek();
        self.sync_dialog_trees();
        SwitcherAction::Opened(target_mode)
    }

    /// Opens the Multitasking Settings modal dialog.
    pub fn open_settings(&mut self) -> SwitcherAction {
        self.mode = SwitcherMode::SettingsModal;
        self.aero_peek.active = false;
        self.sync_dialog_trees();
        SwitcherAction::Opened(SwitcherMode::SettingsModal)
    }

    /// Steps selection forward or backward with wrap-around.
    pub fn step_selection(&mut self, delta: isize) -> SwitcherAction {
        let items = self.visible_items();
        if items.is_empty() {
            return SwitcherAction::None;
        }
        let len = items.len() as isize;
        let next = ((self.selected_index as isize) + delta).rem_euclid(len) as usize;
        self.selected_index = next;
        self.update_aero_peek();
        self.sync_dialog_trees();
        SwitcherAction::SelectionChanged(items[next].hwnd)
    }

    /// Moves selection in 2D grid coordinates (Up/Down/Left/Right).
    pub fn move_selection_grid(&mut self, dx: isize, dy: isize) -> SwitcherAction {
        let items = self.visible_items();
        if items.is_empty() {
            return SwitcherAction::None;
        }
        let cols = self.edition.max_columns().min(items.len()).max(1);
        let len = items.len();
        let next = if dy != 0 {
            let candidate = (self.selected_index as isize) + dy * (cols as isize);
            if candidate < 0 {
                let col = self.selected_index % cols;
                let last_row = (len - 1) / cols;
                (last_row * cols + col).min(len - 1)
            } else if candidate >= len as isize {
                self.selected_index % cols
            } else {
                candidate as usize
            }
        } else {
            ((self.selected_index as isize) + dx).rem_euclid(len as isize) as usize
        };
        self.selected_index = next;
        self.update_aero_peek();
        self.sync_dialog_trees();
        SwitcherAction::SelectionChanged(items[next].hwnd)
    }

    /// Releases the Alt key: commits the selected window in non-sticky Alt+Tab mode.
    pub fn release_alt(&mut self) -> SwitcherAction {
        self.alt_held = false;
        if self.mode == SwitcherMode::AltTab && !self.sticky {
            return self.commit_selection();
        }
        SwitcherAction::None
    }

    /// Commits the currently selected tile, promotes it to top of MRU order, and closes the
    /// switcher.
    pub fn commit_selection(&mut self) -> SwitcherAction {
        let Some(item) = self.selected_item() else {
            return self.dismiss();
        };

        self.mode = SwitcherMode::Closed;
        self.sticky = false;
        self.alt_held = false;
        self.aero_peek.active = false;
        self.aero_peek.peeked_hwnd = None;

        if item.is_show_desktop {
            for w in &mut self.windows {
                w.minimized = true;
            }
            self.active_hwnd = None;
            self.status_message = "Showing desktop".to_string();
            self.sync_dialog_trees();
            return SwitcherAction::ShowDesktop;
        }

        self.mru_counter += 1;
        let rank = self.mru_counter;
        if let Some(win) = self.windows.iter_mut().find(|w| w.hwnd == item.hwnd) {
            win.mru_rank = rank;
            win.minimized = false;
            if !win.pinned_all_desktops {
                self.active_desktop_id = win.desktop_id;
            }
        }
        self.active_hwnd = Some(item.hwnd);
        self.status_message = format!("Activated {}", item.title);
        self.sync_dialog_trees();
        SwitcherAction::ActivateWindow(item.hwnd)
    }

    /// Dismisses the switcher without changing the active window.
    pub fn dismiss(&mut self) -> SwitcherAction {
        if self.mode == SwitcherMode::Closed {
            return SwitcherAction::None;
        }
        self.mode = SwitcherMode::Closed;
        self.sticky = false;
        self.alt_held = false;
        self.hovered_index = None;
        self.hovered_close_index = None;
        self.hovered_desktop_index = None;
        self.aero_peek.active = false;
        self.aero_peek.peeked_hwnd = None;
        self.active_context_menu = None;
        self.status_message = "Switcher dismissed".to_string();
        self.sync_dialog_trees();
        SwitcherAction::Dismissed
    }

    /// Closes a window by HWND from the switcher or Task View.
    pub fn close_window(&mut self, hwnd: u32) -> SwitcherAction {
        if hwnd == 0 {
            return SwitcherAction::None;
        }
        let before = self.windows.len();
        self.windows.retain(|w| w.hwnd != hwnd);
        if self.windows.len() == before {
            return SwitcherAction::None;
        }
        if self.active_hwnd == Some(hwnd) {
            self.active_hwnd = self.visible_items().first().map(|w| w.hwnd);
        }
        self.clamp_selection();
        self.update_aero_peek();
        self.status_message = format!("Closed window 0x{:04X}", hwnd);
        self.sync_dialog_trees();
        SwitcherAction::ClosedWindow(hwnd)
    }

    /// Adds a new virtual desktop and switches to it.
    pub fn new_desktop(&mut self) -> SwitcherAction {
        let id = self.next_desktop_id;
        self.next_desktop_id += 1;
        let palette = [
            [0x14, 0x3A, 0x6E, 0xFF],
            [0x1C, 0x4A, 0x4E, 0xFF],
            [0x3B, 0x26, 0x5E, 0xFF],
            [0x54, 0x2C, 0x3A, 0xFF],
        ];
        let tint = palette[(id as usize) % palette.len()];
        let name = format!("Desktop {}", self.desktops.len() + 1);
        self.desktops.push(VirtualDesktop {
            id,
            name: name.clone(),
            wallpaper_tint: tint,
        });
        self.active_desktop_id = id;
        self.rename_draft = name;
        self.clamp_selection();
        self.status_message = format!("Created desktop {}", id);
        self.sync_dialog_trees();
        SwitcherAction::CreatedDesktop(id)
    }

    /// Switches to an existing virtual desktop by ID.
    pub fn switch_desktop(&mut self, desktop_id: u32) -> SwitcherAction {
        let Some(desk) = self.desktops.iter().find(|d| d.id == desktop_id).cloned() else {
            return SwitcherAction::None;
        };
        self.active_desktop_id = desktop_id;
        self.rename_draft = desk.name.clone();
        self.selected_index = 0;
        self.clamp_selection();
        self.status_message = format!("Switched to {}", desk.name);
        self.sync_dialog_trees();
        SwitcherAction::SwitchedDesktop(desktop_id)
    }

    /// Renames a virtual desktop.
    pub fn rename_desktop(&mut self, desktop_id: u32, new_name: impl Into<String>) -> SwitcherAction {
        let cleaned = new_name.into().trim().to_string();
        if cleaned.is_empty() {
            return SwitcherAction::None;
        }
        if let Some(d) = self.desktops.iter_mut().find(|d| d.id == desktop_id) {
            d.name = cleaned.clone();
            if desktop_id == self.active_desktop_id {
                self.rename_draft = cleaned.clone();
            }
            self.status_message = format!("Renamed desktop {} to {}", desktop_id, cleaned);
            self.sync_dialog_trees();
            return SwitcherAction::RenamedDesktop(desktop_id, cleaned);
        }
        SwitcherAction::None
    }

    /// Reorders the active virtual desktop left or right.
    pub fn reorder_desktop(&mut self, desktop_id: u32, delta: isize) -> bool {
        let Some(idx) = self.desktops.iter().position(|d| d.id == desktop_id) else {
            return false;
        };
        let target = (idx as isize) + delta;
        if target < 0 || target >= self.desktops.len() as isize {
            return false;
        }
        self.desktops.swap(idx, target as usize);
        self.sync_dialog_trees();
        true
    }

    /// Closes a virtual desktop (keeping at least one) and migrates its windows to an adjacent
    /// desktop so no window is lost.
    pub fn close_desktop(&mut self, desktop_id: u32) -> SwitcherAction {
        if self.desktops.len() <= 1 {
            return SwitcherAction::None;
        }
        let Some(idx) = self.desktops.iter().position(|d| d.id == desktop_id) else {
            return SwitcherAction::None;
        };
        let fallback_idx = if idx > 0 { idx - 1 } else { 1 };
        let fallback_id = self.desktops[fallback_idx].id;

        for w in &mut self.windows {
            if w.desktop_id == desktop_id {
                w.desktop_id = fallback_id;
            }
        }
        self.desktops.remove(idx);
        if self.active_desktop_id == desktop_id {
            self.active_desktop_id = fallback_id;
            if let Some(d) = self.desktops.iter().find(|d| d.id == fallback_id) {
                self.rename_draft = d.name.clone();
            }
        }
        self.clamp_selection();
        self.status_message = format!("Closed desktop {}, migrated to {}", desktop_id, fallback_id);
        self.sync_dialog_trees();
        SwitcherAction::ClosedDesktop(desktop_id)
    }

    /// Moves a window to a target virtual desktop.
    pub fn move_window_to_desktop(&mut self, hwnd: u32, desktop_id: u32) -> SwitcherAction {
        if !self.desktops.iter().any(|d| d.id == desktop_id) {
            return SwitcherAction::None;
        }
        if let Some(w) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
            w.desktop_id = desktop_id;
            w.pinned_all_desktops = false;
            self.clamp_selection();
            self.status_message = format!("Moved 0x{:04X} to desktop {}", hwnd, desktop_id);
            self.sync_dialog_trees();
            return SwitcherAction::MovedWindowToDesktop { hwnd, desktop_id };
        }
        SwitcherAction::None
    }

    /// Toggles pinning a window across all virtual desktops.
    pub fn toggle_pin_window_all_desktops(&mut self, hwnd: u32) -> bool {
        let mut pinned = None;
        if let Some(w) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
            w.pinned_all_desktops = !w.pinned_all_desktops;
            pinned = Some(w.pinned_all_desktops);
        }
        if let Some(val) = pinned {
            self.sync_dialog_trees();
            return val;
        }
        false
    }

    /// Snaps a window left or right.
    pub fn snap_window(&mut self, hwnd: u32, snap: SnapState) -> SwitcherAction {
        if let Some(w) = self.windows.iter_mut().find(|w| w.hwnd == hwnd) {
            w.snap_state = snap;
            self.sync_dialog_trees();
            return SwitcherAction::SnappedWindow { hwnd, snap };
        }
        SwitcherAction::None
    }

    /// Dispatches a Win32 `WM_COMMAND` ID from menus, accelerators, or dialog controls.
    pub fn dispatch_command(&mut self, cmd_id: u32) -> SwitcherAction {
        match cmd_id {
            IDM_NAV_NEXT => self.begin_or_step_alt_tab(false),
            IDM_NAV_PREV => self.begin_or_step_alt_tab(true),
            IDM_OPEN_STICKY_ALT_TAB => self.begin_sticky_alt_tab(),
            IDM_NAV_LEFT => self.move_selection_grid(-1, 0),
            IDM_NAV_RIGHT => self.move_selection_grid(1, 0),
            IDM_NAV_UP => self.move_selection_grid(0, -1),
            IDM_NAV_DOWN => self.move_selection_grid(0, 1),
            IDM_NAV_HOME => {
                self.selected_index = 0;
                self.update_aero_peek();
                self.sync_dialog_trees();
                self.selected_item()
                    .map(|w| SwitcherAction::SelectionChanged(w.hwnd))
                    .unwrap_or(SwitcherAction::None)
            }
            IDM_NAV_END => {
                let len = self.visible_items().len();
                if len > 0 {
                    self.selected_index = len - 1;
                    self.update_aero_peek();
                    self.sync_dialog_trees();
                    SwitcherAction::SelectionChanged(self.visible_items()[self.selected_index].hwnd)
                } else {
                    SwitcherAction::None
                }
            }
            IDM_NAV_COMMIT | IDM_CARD_SWITCH_TO => self.commit_selection(),
            IDM_DISMISS | IDC_TV_DISMISS_BTN | IDCANCEL => self.dismiss(),
            IDM_MODE_ALT_TAB => self.begin_sticky_alt_tab(),
            IDM_MODE_TASK_VIEW | IDC_MODERN_TASK_VIEW_BTN => self.toggle_task_view(),
            IDM_MODE_FLIP_3D | IDC_AERO_FLIP3D_BTN => {
                self.mode = SwitcherMode::Flip3D;
                self.sticky = true;
                self.update_aero_peek();
                self.sync_dialog_trees();
                SwitcherAction::Opened(SwitcherMode::Flip3D)
            }
            IDM_TOGGLE_STICKY | IDC_SET_STICKY_DEFAULT_CHECK => {
                self.sticky_by_default = !self.sticky_by_default;
                self.sticky = self.sticky_by_default;
                self.sync_dialog_trees();
                SwitcherAction::None
            }
            IDM_TOGGLE_AERO_PEEK | IDC_AERO_PEEK_CHECK | IDC_SET_AERO_PEEK_CHECK => {
                self.aero_peek.enabled = !self.aero_peek.enabled;
                self.update_aero_peek();
                self.sync_dialog_trees();
                SwitcherAction::None
            }
            IDC_AERO_SHOW_DESKTOP_BTN => {
                for w in &mut self.windows {
                    w.minimized = true;
                }
                self.mode = SwitcherMode::Closed;
                self.active_hwnd = None;
                self.sync_dialog_trees();
                SwitcherAction::ShowDesktop
            }
            IDM_OPEN_SETTINGS | IDC_MODERN_SETTINGS_BTN => self.open_settings(),
            IDM_CARD_CLOSE_WINDOW | IDC_MODERN_CLOSE_CARD_BTN => {
                if let Some(item) = self.selected_item() {
                    self.close_window(item.hwnd)
                } else {
                    SwitcherAction::None
                }
            }
            IDM_CARD_SNAP_LEFT => {
                if let Some(item) = self.selected_item() {
                    self.snap_window(item.hwnd, SnapState::Left)
                } else {
                    SwitcherAction::None
                }
            }
            IDM_CARD_SNAP_RIGHT => {
                if let Some(item) = self.selected_item() {
                    self.snap_window(item.hwnd, SnapState::Right)
                } else {
                    SwitcherAction::None
                }
            }
            IDM_CARD_MOVE_DESKTOP_1 => {
                if let Some(item) = self.selected_item() {
                    self.move_window_to_desktop(item.hwnd, 1)
                } else {
                    SwitcherAction::None
                }
            }
            IDM_CARD_MOVE_DESKTOP_2 => {
                if let Some(item) = self.selected_item() {
                    self.move_window_to_desktop(item.hwnd, 2)
                } else {
                    SwitcherAction::None
                }
            }
            IDM_CARD_MOVE_DESKTOP_3 => {
                if let Some(item) = self.selected_item() {
                    self.move_window_to_desktop(item.hwnd, 3)
                } else {
                    SwitcherAction::None
                }
            }
            IDM_CARD_MOVE_NEW_DESKTOP => {
                if let Some(item) = self.selected_item() {
                    let prev_desktop = self.active_desktop_id;
                    if let SwitcherAction::CreatedDesktop(new_id) = self.new_desktop() {
                        self.active_desktop_id = prev_desktop;
                        return self.move_window_to_desktop(item.hwnd, new_id);
                    }
                }
                SwitcherAction::None
            }
            IDM_CARD_PIN_ALL_DESKTOPS => {
                if let Some(item) = self.selected_item() {
                    self.toggle_pin_window_all_desktops(item.hwnd);
                }
                SwitcherAction::None
            }
            IDM_CARD_PIN_APP_ALL_DESKTOPS => {
                if let Some(item) = self.selected_item() {
                    let app = item.app_name;
                    let target_pin = !item.pinned_all_desktops;
                    for w in &mut self.windows {
                        if w.app_name == app {
                            w.pinned_all_desktops = target_pin;
                        }
                    }
                    self.sync_dialog_trees();
                }
                SwitcherAction::None
            }
            IDM_DESKTOP_NEW | IDC_TV_NEW_DESKTOP_BTN => self.new_desktop(),
            IDM_DESKTOP_CLOSE | IDC_TV_CLOSE_DESKTOP_BTN => {
                self.close_desktop(self.active_desktop_id)
            }
            IDM_DESKTOP_MOVE_LEFT => {
                self.reorder_desktop(self.active_desktop_id, -1);
                SwitcherAction::None
            }
            IDM_DESKTOP_MOVE_RIGHT => {
                self.reorder_desktop(self.active_desktop_id, 1);
                SwitcherAction::None
            }
            IDM_DESKTOP_PREV => {
                if let Some(pos) = self
                    .desktops
                    .iter()
                    .position(|d| d.id == self.active_desktop_id)
                {
                    if pos > 0 {
                        let id = self.desktops[pos - 1].id;
                        return self.switch_desktop(id);
                    }
                }
                SwitcherAction::None
            }
            IDM_DESKTOP_NEXT => {
                if let Some(pos) = self
                    .desktops
                    .iter()
                    .position(|d| d.id == self.active_desktop_id)
                {
                    if pos + 1 < self.desktops.len() {
                        let id = self.desktops[pos + 1].id;
                        return self.switch_desktop(id);
                    }
                }
                SwitcherAction::None
            }
            IDM_DESKTOP_RENAME | IDC_TV_RENAME_APPLY_BTN => {
                let draft = self.rename_draft.clone();
                self.rename_desktop(self.active_desktop_id, draft)
            }
            IDC_SET_EDITION_COMBO => {
                let idx = SwitcherEdition::ALL
                    .iter()
                    .position(|e| *e == self.edition)
                    .unwrap_or(0);
                let next = SwitcherEdition::ALL[(idx + 1) % SwitcherEdition::ALL.len()];
                self.set_edition(next);
                SwitcherAction::None
            }
            IDC_SET_TABS_COMBO => {
                self.browser_tabs_mode = self.browser_tabs_mode.cycle();
                self.sync_dialog_trees();
                SwitcherAction::None
            }
            IDC_SET_SCOPE_COMBO => {
                self.desktop_scope = self.desktop_scope.toggle();
                self.sync_dialog_trees();
                SwitcherAction::None
            }
            IDC_SET_SNAP_GROUPS_CHECK => {
                self.show_snap_groups = !self.show_snap_groups;
                self.sync_dialog_trees();
                SwitcherAction::None
            }
            IDC_SET_SHOW_DESKTOP_TILE_CHECK => {
                self.include_show_desktop_tile = !self.include_show_desktop_tile;
                self.sync_dialog_trees();
                SwitcherAction::None
            }
            IDOK => {
                self.mode = SwitcherMode::Closed;
                self.sync_dialog_trees();
                SwitcherAction::SettingsApplied
            }
            IDAPPLY => {
                self.sync_dialog_trees();
                SwitcherAction::SettingsApplied
            }
            _ => SwitcherAction::None,
        }
    }

    /// Dispatches a keyboard event through `ACCEL_TABLE` and active mode navigation rules.
    pub fn handle_key_down(
        &mut self,
        vk: u16,
        shift: bool,
        ctrl: bool,
        alt: bool,
        win: bool,
    ) -> SwitcherAction {
        let mut virt = FVIRTKEY;
        if shift {
            virt |= FSHIFT;
        }
        if ctrl {
            virt |= FCONTROL;
        }
        if alt {
            virt |= FALT;
        }
        if win {
            virt |= FWIN;
        }

        // Ctrl+Win+Left / Right virtual desktop switching works even when closed.
        if ctrl && win && vk == VK_LEFT {
            return self.dispatch_command(IDM_DESKTOP_PREV);
        }
        if ctrl && win && vk == VK_RIGHT {
            return self.dispatch_command(IDM_DESKTOP_NEXT);
        }

        for accel in ACCEL_TABLE {
            if accel.virt == virt && accel.key == vk {
                // Only process non-modifier navigation keys when a switcher is open.
                let is_open_shortcut = matches!(
                    accel.cmd as u32,
                    IDM_NAV_NEXT
                        | IDM_NAV_PREV
                        | IDM_OPEN_STICKY_ALT_TAB
                        | IDM_MODE_TASK_VIEW
                        | IDM_DESKTOP_NEW
                        | IDM_DESKTOP_CLOSE
                );
                if self.mode == SwitcherMode::Closed && !is_open_shortcut {
                    return SwitcherAction::None;
                }
                if self.mode == SwitcherMode::Closed
                    && !alt
                    && !win
                    && matches!(accel.cmd as u32, IDM_NAV_NEXT | IDM_NAV_PREV)
                {
                    return SwitcherAction::None;
                }
                return self.dispatch_command(accel.cmd as u32);
            }
        }
        SwitcherAction::None
    }

    /// Computes pixel-exact layout geometry for the current edition, mode, and viewport size.
    pub fn compute_layout(&self, viewport_w: u32, viewport_h: u32) -> SwitcherLayout {
        let vw = viewport_w.max(320) as i32;
        let vh = viewport_h.max(240) as i32;
        let items = self.visible_items();

        match self.mode {
            SwitcherMode::Closed => SwitcherLayout {
                viewport_w,
                viewport_h,
                container_rect: PxRect {
                    x: 0,
                    y: 0,
                    w: 0,
                    h: 0,
                },
                title_banner_rect: PxRect {
                    x: 0,
                    y: 0,
                    w: 0,
                    h: 0,
                },
                columns: 0,
                rows: 0,
                tiles: Vec::new(),
                desktop_strip_rect: None,
                desktop_tiles: Vec::new(),
                new_desktop_btn_rect: None,
            },
            SwitcherMode::SettingsModal => {
                let cw = self.settings_tree.client_size.w.min(vw - 24).max(240);
                let ch = self.settings_tree.client_size.h.min(vh - 24).max(180);
                let cx = (vw - cw) / 2;
                let cy = (vh - ch) / 2;
                SwitcherLayout {
                    viewport_w,
                    viewport_h,
                    container_rect: PxRect {
                        x: cx,
                        y: cy,
                        w: cw,
                        h: ch,
                    },
                    title_banner_rect: PxRect {
                        x: cx,
                        y: cy,
                        w: cw,
                        h: 26,
                    },
                    columns: 1,
                    rows: 1,
                    tiles: Vec::new(),
                    desktop_strip_rect: None,
                    desktop_tiles: Vec::new(),
                    new_desktop_btn_rect: None,
                }
            }
            SwitcherMode::Flip3D => {
                let count = items.len();
                let card_w = (vw * 42 / 100).clamp(180, 420);
                let card_h = (vh * 44 / 100).clamp(120, 280);
                let container_rect = PxRect {
                    x: 24,
                    y: 24,
                    w: vw - 48,
                    h: vh - 48,
                };
                let title_banner_rect = PxRect {
                    x: (vw - 320) / 2,
                    y: vh - 46,
                    w: 320.min(vw - 32),
                    h: 26,
                };
                let mut tiles = Vec::with_capacity(count);
                let base_x = (vw - card_w) / 2 + 40;
                let base_y = (vh - card_h) / 2 + 24;
                for (vis_idx, item) in items.iter().enumerate() {
                    // Cascade from front (selected) to back.
                    let depth = (vis_idx + count - self.selected_index.min(count.saturating_sub(1)))
                        % count.max(1);
                    let dx = -(depth as i32) * 34;
                    let dy = -(depth as i32) * 20;
                    let scale_shrink = (depth as i32) * 10;
                    let w = (card_w - scale_shrink).max(120);
                    let h = (card_h - scale_shrink * 2 / 3).max(80);
                    let rect = PxRect {
                        x: (base_x + dx).clamp(16, vw - w - 16),
                        y: (base_y + dy).clamp(16, vh - h - 52),
                        w,
                        h,
                    };
                    tiles.push(TileLayout {
                        visible_index: vis_idx,
                        hwnd: item.hwnd,
                        rect,
                        preview_rect: PxRect {
                            x: rect.x + 4,
                            y: rect.y + 22,
                            w: rect.w - 8,
                            h: rect.h - 26,
                        },
                        close_rect: None,
                        row: 0,
                        col: vis_idx,
                    });
                }
                SwitcherLayout {
                    viewport_w,
                    viewport_h,
                    container_rect,
                    title_banner_rect,
                    columns: count.max(1),
                    rows: 1,
                    tiles,
                    desktop_strip_rect: None,
                    desktop_tiles: Vec::new(),
                    new_desktop_btn_rect: None,
                }
            }
            SwitcherMode::TaskView => {
                let container_rect = PxRect {
                    x: 0,
                    y: 0,
                    w: vw,
                    h: vh,
                };
                let title_banner_rect = PxRect {
                    x: 24,
                    y: 16,
                    w: vw - 48,
                    h: 28,
                };
                let strip_h = 104.min(vh / 3);
                let desktop_strip_rect = PxRect {
                    x: 0,
                    y: vh - strip_h,
                    w: vw,
                    h: strip_h,
                };

                let stage_x = 28;
                let stage_y = 56;
                let stage_w = (vw - 56).max(200);
                let stage_h = (vh - strip_h - 72).max(100);
                let max_cols = if stage_w >= 880 {
                    4
                } else if stage_w >= 620 {
                    3
                } else {
                    2
                };
                let cols = items.len().clamp(1, max_cols);
                let rows = items.len().max(1).div_ceil(cols);
                let gap = 16;
                let card_w = ((stage_w - gap * (cols as i32 - 1)) / cols as i32).clamp(110, 260);
                let card_h = ((stage_h - gap * (rows as i32 - 1)) / rows as i32).clamp(84, 180);
                let total_grid_w = cols as i32 * card_w + (cols as i32 - 1) * gap;
                let total_grid_h = rows as i32 * card_h + (rows as i32 - 1) * gap;
                let start_x = stage_x + (stage_w - total_grid_w).max(0) / 2;
                let start_y = stage_y + (stage_h - total_grid_h).max(0) / 2;

                let mut tiles = Vec::with_capacity(items.len());
                for (idx, item) in items.iter().enumerate() {
                    let row = idx / cols;
                    let col = idx % cols;
                    let x = start_x + col as i32 * (card_w + gap);
                    let y = start_y + row as i32 * (card_h + gap);
                    let rect = PxRect {
                        x,
                        y,
                        w: card_w,
                        h: card_h,
                    };
                    let preview_rect = PxRect {
                        x: x + 6,
                        y: y + 26,
                        w: (card_w - 12).max(16),
                        h: (card_h - 32).max(16),
                    };
                    let close_rect = Some(PxRect {
                        x: x + card_w - 24,
                        y: y + 4,
                        w: 20,
                        h: 18,
                    });
                    tiles.push(TileLayout {
                        visible_index: idx,
                        hwnd: item.hwnd,
                        rect,
                        preview_rect,
                        close_rect,
                        row,
                        col,
                    });
                }

                // Virtual desktop strip tiles at the bottom.
                let desk_w = 136.min((vw - 120) / (self.desktops.len().max(1) as i32 + 1)).max(88);
                let desk_h = (strip_h - 24).max(52);
                let desk_gap = 12;
                let total_desk_w = (self.desktops.len() as i32 + 1) * desk_w
                    + (self.desktops.len() as i32) * desk_gap;
                let mut dx = (vw - total_desk_w).max(16) / 2;
                let dy = desktop_strip_rect.y + (strip_h - desk_h) / 2;

                let mut desktop_tiles = Vec::with_capacity(self.desktops.len());
                for (i, d) in self.desktops.iter().enumerate() {
                    let rect = PxRect {
                        x: dx,
                        y: dy,
                        w: desk_w,
                        h: desk_h,
                    };
                    let close_rect = if self.desktops.len() > 1 {
                        Some(PxRect {
                            x: dx + desk_w - 20,
                            y: dy + 4,
                            w: 16,
                            h: 16,
                        })
                    } else {
                        None
                    };
                    desktop_tiles.push(DesktopTileLayout {
                        index: i,
                        desktop_id: d.id,
                        rect,
                        close_rect,
                    });
                    dx += desk_w + desk_gap;
                }

                let new_desktop_btn_rect = Some(PxRect {
                    x: dx,
                    y: dy,
                    w: desk_w,
                    h: desk_h,
                });

                SwitcherLayout {
                    viewport_w,
                    viewport_h,
                    container_rect,
                    title_banner_rect,
                    columns: cols,
                    rows,
                    tiles,
                    desktop_strip_rect: Some(desktop_strip_rect),
                    desktop_tiles,
                    new_desktop_btn_rect,
                }
            }
            SwitcherMode::AltTab => {
                if self.edition.uses_icon_box() {
                    self.compute_classic_icon_layout(vw, vh, &items)
                } else {
                    self.compute_thumbnail_card_layout(vw, vh, &items)
                }
            }
        }
    }

    fn compute_classic_icon_layout(
        &self,
        vw: i32,
        vh: i32,
        items: &[SwitcherWindowItem],
    ) -> SwitcherLayout {
        let max_cols = self.edition.max_columns();
        let cols = items.len().clamp(1, max_cols);
        let rows = items.len().max(1).div_ceil(cols);
        let cell = 44;
        let gap = 4;
        let pad_x = 16;
        let pad_top = 16;
        let banner_h = 26;
        let pad_bottom = 14;

        let grid_w = cols as i32 * cell + (cols as i32 - 1) * gap;
        let grid_h = rows as i32 * cell + (rows as i32 - 1) * gap;
        let cw = (grid_w + pad_x * 2).max(260).min(vw - 16);
        let ch = (pad_top + grid_h + 12 + banner_h + pad_bottom).min(vh - 16);
        let cx = (vw - cw) / 2;
        let cy = (vh - ch) / 2;

        let start_x = cx + (cw - grid_w) / 2;
        let start_y = cy + pad_top;
        let mut tiles = Vec::with_capacity(items.len());
        for (idx, item) in items.iter().enumerate() {
            let row = idx / cols;
            let col = idx % cols;
            let x = start_x + col as i32 * (cell + gap);
            let y = start_y + row as i32 * (cell + gap);
            let rect = PxRect {
                x,
                y,
                w: cell,
                h: cell,
            };
            let preview_rect = PxRect {
                x: x + 6,
                y: y + 6,
                w: 32,
                h: 32,
            };
            tiles.push(TileLayout {
                visible_index: idx,
                hwnd: item.hwnd,
                rect,
                preview_rect,
                close_rect: None,
                row,
                col,
            });
        }

        let title_banner_rect = PxRect {
            x: cx + 14,
            y: cy + ch - banner_h - pad_bottom,
            w: cw - 28,
            h: banner_h,
        };

        SwitcherLayout {
            viewport_w: vw as u32,
            viewport_h: vh as u32,
            container_rect: PxRect {
                x: cx,
                y: cy,
                w: cw,
                h: ch,
            },
            title_banner_rect,
            columns: cols,
            rows,
            tiles,
            desktop_strip_rect: None,
            desktop_tiles: Vec::new(),
            new_desktop_btn_rect: None,
        }
    }

    fn compute_thumbnail_card_layout(
        &self,
        vw: i32,
        vh: i32,
        items: &[SwitcherWindowItem],
    ) -> SwitcherLayout {
        let max_cols = self.edition.max_columns();
        let avail_w = (vw - 48).max(260);
        let fit_cols = ((avail_w - 24) / 156).clamp(1, max_cols as i32) as usize;
        let cols = items.len().clamp(1, fit_cols);
        let rows = items.len().max(1).div_ceil(cols);

        let gap = 12;
        let pad = 18;
        let header_h = if self.edition == SwitcherEdition::Win7 {
            28
        } else {
            16
        };
        let card_w = ((avail_w - pad * 2 - gap * (cols as i32 - 1)) / cols as i32).clamp(124, 196);
        let card_h = (card_w * 72 / 100).clamp(96, 146);

        let grid_w = cols as i32 * card_w + (cols as i32 - 1) * gap;
        let grid_h = rows as i32 * card_h + (rows as i32 - 1) * gap;
        let cw = (grid_w + pad * 2).min(vw - 20);
        let ch = (header_h + pad + grid_h + pad).min(vh - 20);
        let cx = (vw - cw) / 2;
        let cy = (vh - ch) / 2;

        let start_x = cx + (cw - grid_w) / 2;
        let start_y = cy + header_h + pad / 2;

        let mut tiles = Vec::with_capacity(items.len());
        for (idx, item) in items.iter().enumerate() {
            let row = idx / cols;
            let col = idx % cols;
            let x = start_x + col as i32 * (card_w + gap);
            let y = start_y + row as i32 * (card_h + gap);
            let rect = PxRect {
                x,
                y,
                w: card_w,
                h: card_h,
            };
            let preview_rect = PxRect {
                x: x + 6,
                y: y + 26,
                w: (card_w - 12).max(16),
                h: (card_h - 32).max(16),
            };
            let close_rect = if self.edition.has_card_close_button() && !item.is_show_desktop {
                Some(PxRect {
                    x: x + card_w - 22,
                    y: y + 4,
                    w: 18,
                    h: 18,
                })
            } else {
                None
            };
            tiles.push(TileLayout {
                visible_index: idx,
                hwnd: item.hwnd,
                rect,
                preview_rect,
                close_rect,
                row,
                col,
            });
        }

        let title_banner_rect = PxRect {
            x: cx + pad,
            y: cy + 8,
            w: cw - pad * 2,
            h: 22,
        };

        SwitcherLayout {
            viewport_w: vw as u32,
            viewport_h: vh as u32,
            container_rect: PxRect {
                x: cx,
                y: cy,
                w: cw,
                h: ch,
            },
            title_banner_rect,
            columns: cols,
            rows,
            tiles,
            desktop_strip_rect: None,
            desktop_tiles: Vec::new(),
            new_desktop_btn_rect: None,
        }
    }

    /// Hit-tests a pointer coordinate `(x, y)` against the active switcher layout.
    pub fn hit_test(&self, x: i32, y: i32, viewport_w: u32, viewport_h: u32) -> SwitcherHitTarget {
        if self.mode == SwitcherMode::Closed {
            return SwitcherHitTarget::None;
        }
        let layout = self.compute_layout(viewport_w, viewport_h);

        if self.mode == SwitcherMode::SettingsModal {
            if !layout.container_rect.contains(x, y) {
                return SwitcherHitTarget::BackdropOutside;
            }
            let local_x = x - layout.container_rect.x;
            let local_y = y - layout.container_rect.y - 24;
            if let Some(ctrl_id) = self.settings_tree.hit_test_control(local_x, local_y) {
                return SwitcherHitTarget::DialogControl(ctrl_id);
            }
            return SwitcherHitTarget::None;
        }

        // Check Task View virtual desktop controls first.
        if let Some(btn_r) = layout.new_desktop_btn_rect {
            if btn_r.contains(x, y) {
                return SwitcherHitTarget::NewDesktopButton;
            }
        }
        for dt in &layout.desktop_tiles {
            if let Some(cr) = dt.close_rect {
                if cr.contains(x, y) {
                    return SwitcherHitTarget::DesktopCloseButton(dt.index);
                }
            }
            if dt.rect.contains(x, y) {
                return SwitcherHitTarget::DesktopTile(dt.index);
            }
        }

        // Check window tiles (in reverse order so front-most Flip 3D card wins).
        for tile in layout.tiles.iter().rev() {
            if let Some(cr) = tile.close_rect {
                if cr.contains(x, y) {
                    return SwitcherHitTarget::WindowCloseButton(tile.visible_index);
                }
            }
            if tile.rect.contains(x, y) {
                return SwitcherHitTarget::WindowTile(tile.visible_index);
            }
        }

        if !layout.container_rect.contains(x, y) {
            return SwitcherHitTarget::BackdropOutside;
        }
        SwitcherHitTarget::None
    }

    /// Handles pointer motion (`WM_MOUSEMOVE`): updates hover state and Win7 Aero Peek preview.
    pub fn handle_mouse_move(&mut self, x: i32, y: i32, viewport_w: u32, viewport_h: u32) {
        self.hovered_index = None;
        self.hovered_close_index = None;
        self.hovered_desktop_index = None;

        match self.hit_test(x, y, viewport_w, viewport_h) {
            SwitcherHitTarget::WindowCloseButton(idx) => {
                self.hovered_index = Some(idx);
                self.hovered_close_index = Some(idx);
            }
            SwitcherHitTarget::WindowTile(idx) => {
                self.hovered_index = Some(idx);
                if self.edition.supports_aero_peek() && self.aero_peek.enabled {
                    self.selected_index = idx;
                    self.update_aero_peek();
                }
            }
            SwitcherHitTarget::DesktopTile(idx) | SwitcherHitTarget::DesktopCloseButton(idx) => {
                self.hovered_desktop_index = Some(idx);
            }
            _ => {}
        }
    }

    /// Handles primary mouse click (`WM_LBUTTONDOWN`).
    pub fn handle_mouse_down(
        &mut self,
        x: i32,
        y: i32,
        viewport_w: u32,
        viewport_h: u32,
    ) -> SwitcherAction {
        match self.hit_test(x, y, viewport_w, viewport_h) {
            SwitcherHitTarget::WindowCloseButton(idx) => {
                let items = self.visible_items();
                if let Some(item) = items.get(idx) {
                    return self.close_window(item.hwnd);
                }
                SwitcherAction::None
            }
            SwitcherHitTarget::WindowTile(idx) => {
                self.selected_index = idx;
                self.commit_selection()
            }
            SwitcherHitTarget::DesktopCloseButton(idx) => {
                if let Some(d) = self.desktops.get(idx) {
                    let id = d.id;
                    return self.close_desktop(id);
                }
                SwitcherAction::None
            }
            SwitcherHitTarget::DesktopTile(idx) => {
                if let Some(d) = self.desktops.get(idx) {
                    let id = d.id;
                    return self.switch_desktop(id);
                }
                SwitcherAction::None
            }
            SwitcherHitTarget::NewDesktopButton => self.new_desktop(),
            SwitcherHitTarget::DialogControl(ctrl_id) => self.dispatch_command(ctrl_id),
            SwitcherHitTarget::BackdropOutside => self.dismiss(),
            SwitcherHitTarget::None => SwitcherAction::None,
        }
    }

    /// Synchronizes live state into the instantiated `RecompDialogTree`s.
    pub fn sync_dialog_trees(&mut self) {
        let selected_title = self
            .selected_item()
            .map(|w| w.title)
            .unwrap_or_else(|| "No open windows".to_string());
        let active_desktop_name = self
            .desktops
            .iter()
            .find(|d| d.id == self.active_desktop_id)
            .map(|d| d.name.clone())
            .unwrap_or_else(|| "Desktop 1".to_string());

        self.dialog_tree
            .set_dlg_item_text(IDC_CLASSIC_TITLE_BANNER, selected_title.clone());
        self.dialog_tree
            .set_dlg_item_text(IDC_AERO_TITLE_LABEL, selected_title.clone());
        self.dialog_tree
            .set_dlg_item_text(IDC_MODERN_ACTIVE_HEADER, selected_title);
        self.dialog_tree.set_dlg_item_text(
            IDC_AERO_STATUS_TEXT,
            if self.aero_peek.active {
                "Aero Peek active"
            } else {
                "DWM composition active"
            },
        );
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_AERO_PEEK_CHECK)
        {
            c.checked = self.aero_peek.enabled;
        }

        self.task_view_tree
            .set_dlg_item_text(IDC_TV_ACTIVE_DESKTOP_LABEL, active_desktop_name);
        self.task_view_tree
            .set_dlg_item_text(IDC_TV_RENAME_EDIT, self.rename_draft.clone());

        self.settings_tree
            .set_dlg_item_text(IDC_SET_EDITION_COMBO, self.edition.display_name());
        self.settings_tree
            .set_dlg_item_text(IDC_SET_TABS_COMBO, self.browser_tabs_mode.label());
        self.settings_tree
            .set_dlg_item_text(IDC_SET_SCOPE_COMBO, self.desktop_scope.label());

        for c in &mut self.settings_tree.children {
            match c.control_id {
                IDC_SET_AERO_PEEK_CHECK => c.checked = self.aero_peek.enabled,
                IDC_SET_SNAP_GROUPS_CHECK => c.checked = self.show_snap_groups,
                IDC_SET_SHOW_DESKTOP_TILE_CHECK => c.checked = self.include_show_desktop_tile,
                IDC_SET_STICKY_DEFAULT_CHECK => c.checked = self.sticky_by_default,
                _ => {}
            }
        }
    }

    /// Renders the complete per-edition switcher into a straight-alpha RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        let _font_guard = install_font_smoothing_mode(self.edition.font_smoothing_mode());

        // 1. Render edition-authentic desktop wallpaper and background window layer.
        self.render_desktop_backdrop(&mut buf, w, h);

        if self.mode == SwitcherMode::Closed {
            return buf;
        }

        let layout = self.compute_layout(width, height);
        match self.mode {
            SwitcherMode::Closed => {}
            SwitcherMode::SettingsModal => {
                self.render_settings_modal(&mut buf, w, h, &layout);
            }
            SwitcherMode::Flip3D => {
                self.render_flip_3d(&mut buf, w, h, &layout);
            }
            SwitcherMode::TaskView => {
                self.render_task_view(&mut buf, w, h, &layout);
            }
            SwitcherMode::AltTab => {
                if self.edition.uses_icon_box() {
                    self.render_classic_alt_tab(&mut buf, w, h, &layout);
                } else if self.edition == SwitcherEdition::Win7 {
                    self.render_win7_aero_alt_tab(&mut buf, w, h, &layout);
                } else {
                    self.render_modern_acrylic_alt_tab(&mut buf, w, h, &layout);
                }
            }
        }

        buf
    }

    fn render_desktop_backdrop(&self, buf: &mut [u8], w: usize, h: usize) {
        let (top_rgb, bot_rgb) = match self.edition {
            SwitcherEdition::Win95 | SwitcherEdition::Win98 => {
                ([0x00, 0x80, 0x80], [0x00, 0x7A, 0x7A])
            }
            SwitcherEdition::Win2000 => ([0x3A, 0x6E, 0xA5], [0x33, 0x62, 0x94]),
            SwitcherEdition::WinXp => ([0x24, 0x6E, 0xC6], [0x4B, 0x9B, 0x3C]),
            SwitcherEdition::Win7 => ([0x12, 0x52, 0x98], [0x2B, 0x8F, 0xC9]),
            SwitcherEdition::Win81 => ([0x0E, 0x3A, 0x66], [0x1C, 0x5E, 0x99]),
            SwitcherEdition::Win10 => ([0x0A, 0x2A, 0x52], [0x17, 0x5E, 0x9E]),
            SwitcherEdition::Win11 => {
                let tint = self
                    .desktops
                    .iter()
                    .find(|d| d.id == self.active_desktop_id)
                    .map(|d| d.wallpaper_tint)
                    .unwrap_or([0x14, 0x3A, 0x6E, 0xFF]);
                (
                    [tint[0], tint[1], tint[2]],
                    [
                        tint[0].saturating_add(28),
                        tint[1].saturating_add(44),
                        tint[2].saturating_add(62),
                    ],
                )
            }
        };

        fill_vertical_gradient(
            buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: w as i32,
                h: h as i32,
            },
            [top_rgb[0], top_rgb[1], top_rgb[2], 0xFF],
            [bot_rgb[0], bot_rgb[1], bot_rgb[2], 0xFF],
        );

        // Win7 Aero Peek: render non-peeked windows as translucent glass sheets with crisp
        // 1px outer/inner glass rims and diagonal reflections, and render the peeked window
        // with full Aero Glass titlebar chrome, caption buttons, and live client preview.
        if self.edition == SwitcherEdition::Win7 && self.aero_peek.active {
            let items = self.visible_items();
            let peek_windows: Vec<&SwitcherWindowItem> =
                items.iter().filter(|it| !it.is_show_desktop).collect();

            // First pass: translucent glass sheets for non-peeked windows.
            for (i, item) in peek_windows.iter().enumerate() {
                if self.aero_peek.peeked_hwnd == Some(item.hwnd) {
                    continue;
                }
                let wr = Self::aero_peek_window_rect(w as i32, h as i32, i);
                self.render_aero_peek_glass_sheet(buf, w, h, wr);
            }

            // Second pass: opaque live window for the peeked HWND so it rises above all sheets.
            for (i, item) in peek_windows.iter().enumerate() {
                if self.aero_peek.peeked_hwnd == Some(item.hwnd) {
                    let wr = Self::aero_peek_window_rect(w as i32, h as i32, i);
                    self.render_aero_peek_live_window(buf, w, h, wr, item);
                }
            }
        }
    }

    fn aero_peek_window_rect(vw: i32, vh: i32, index: usize) -> PxRect {
        let wx = 36 + (index as i32 % 3) * 64;
        let wy = 28 + (index as i32 % 2) * 42;
        let ww = (vw / 2).clamp(180, (vw - wx - 20).max(180));
        let wh = (vh / 2).clamp(120, (vh - wy - 20).max(120));
        PxRect {
            x: wx,
            y: wy,
            w: ww,
            h: wh,
        }
    }

    fn render_aero_peek_glass_sheet(&self, buf: &mut [u8], w: usize, h: usize, wr: PxRect) {
        let sheet_alpha = self.aero_peek.glass_outline_alpha.clamp(0x1E, 0x58);
        blend_rounded_rect(buf, w, h, wr, 6, [0xD6, 0xEC, 0xFF, sheet_alpha]);
        // Subtle diagonal Aero reflection streaks across the glass sheet.
        draw_aero_diagonal_sheen(buf, w, h, wr, 0x26);
        // Faint glass caption bar silhouette so the sheet reads as a window outline.
        let cap_r = PxRect {
            x: wr.x + 2,
            y: wr.y + 2,
            w: (wr.w - 4).max(0),
            h: 22.min((wr.h - 4).max(0)),
        };
        blend_rect(buf, w, h, cap_r, [0xFF, 0xFF, 0xFF, 0x24]);
        // Crisp 1px outer slate glass rim + 1px inner bright glass highlight.
        stroke_rounded_rect(buf, w, h, wr, 6, 1, [0x1C, 0x3C, 0x5C, 0xB8]);
        if wr.w > 4 && wr.h > 4 {
            stroke_rounded_rect(
                buf,
                w,
                h,
                PxRect {
                    x: wr.x + 1,
                    y: wr.y + 1,
                    w: wr.w - 2,
                    h: wr.h - 2,
                },
                5,
                1,
                [0xF2, 0xFA, 0xFF, 0xCC],
            );
        }
    }

    fn render_aero_peek_live_window(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        wr: PxRect,
        item: &SwitcherWindowItem,
    ) {
        draw_soft_shadow(buf, w, h, wr, 7, 3);
        // Outer Aero Glass window frame.
        blend_rounded_vertical_gradient(
            buf,
            w,
            h,
            wr,
            6,
            [0xC2, 0xDE, 0xF6, 0xE8],
            [0x8B, 0xB8, 0xDE, 0xE2],
        );
        draw_aero_diagonal_sheen(buf, w, h, wr, 0x28);

        // Aero titlebar gloss band (top 26px).
        let tb_h = 26.min(wr.h);
        blend_rect(
            buf,
            w,
            h,
            PxRect {
                x: wr.x + 2,
                y: wr.y + 2,
                w: (wr.w - 4).max(0),
                h: (tb_h / 2).max(1),
            },
            [0xFF, 0xFF, 0xFF, 0x48],
        );

        // 16x16 app icon and glowing Aero window title.
        let icon_r = PxRect {
            x: wr.x + 8,
            y: wr.y + 5,
            w: 16,
            h: 16,
        };
        draw_authentic_app_icon(buf, w, h, icon_r, item);

        let cap_right = wr.x + wr.w - 72;
        draw_aero_glow_text(
            buf,
            w,
            wr.x + 28,
            wr.y + 7,
            &item.title,
            [0x0A, 0x1E, 0x36, 0xFF],
            TextStyle::regular(11.0),
            cap_right,
        );

        // Win7 Aero right-aligned caption button cluster (Min, Max, Red Close).
        if wr.w >= 120 {
            draw_win7_caption_buttons(buf, w, h, wr.x + wr.w - 68, wr.y + 2);
        }

        // Client area with 1px inner window frame border.
        let client = PxRect {
            x: wr.x + 6,
            y: wr.y + tb_h,
            w: (wr.w - 12).max(16),
            h: (wr.h - tb_h - 6).max(16),
        };
        fill_rect_solid(buf, w, h, client, item.preview_bg);
        stroke_rect(buf, w, h, client, 1, [0x4B, 0x6E, 0x8C, 0xFF]);

        let text_fg = if item.preview_bg[0] < 0x40 {
            [0xD4, 0xF4, 0xDD, 0xFF]
        } else {
            [0x1E, 0x24, 0x2E, 0xFF]
        };
        for (idx, line) in item.preview_lines.iter().take(3).enumerate() {
            let ly = client.y + 8 + idx as i32 * 16;
            if ly + 12 < client.y + client.h {
                let style = if item.icon_glyph == '>' {
                    TextStyle::mono(10.5)
                } else {
                    TextStyle::regular(11.0)
                };
                draw_text_rgba32(
                    buf,
                    w,
                    client.x + 8,
                    ly,
                    line,
                    text_fg,
                    style,
                    client.x + client.w - 6,
                );
            }
        }

        // Crisp 1px outer dark rim + 1px inner white glass highlight.
        stroke_rounded_rect(buf, w, h, wr, 6, 1, [0x1C, 0x3B, 0x5A, 0xF4]);
        if wr.w > 4 && wr.h > 4 {
            stroke_rounded_rect(
                buf,
                w,
                h,
                PxRect {
                    x: wr.x + 1,
                    y: wr.y + 1,
                    w: wr.w - 2,
                    h: wr.h - 2,
                },
                5,
                1,
                [0xF0, 0xF8, 0xFF, 0xDC],
            );
        }
    }

    fn render_classic_alt_tab(&self, buf: &mut [u8], w: usize, h: usize, layout: &SwitcherLayout) {
        let era = self.edition.theme_era();
        let pal = era.palette();
        let cr = layout.container_rect;

        // Edition-authentic classic dialog face color.
        let face_bg = match self.edition {
            SwitcherEdition::Win95 | SwitcherEdition::Win98 => [0xC0, 0xC0, 0xC0, 0xFF],
            SwitcherEdition::Win2000 => [0xD4, 0xD0, 0xC8, 0xFF],
            SwitcherEdition::WinXp => [0xEC, 0xE9, 0xD8, 0xFF],
            _ => pal.window_bg,
        };

        fill_rect_solid(buf, w, h, cr, face_bg);
        if self.edition == SwitcherEdition::WinXp {
            // Authentic Windows XP Luna Alt+Tab container: 1px outer navy border,
            // 1px inner Luna blue rim, and 1px inner cream-white highlight.
            stroke_rect(buf, w, h, cr, 1, [0x00, 0x3C, 0x74, 0xFF]);
            stroke_rect(
                buf,
                w,
                h,
                PxRect {
                    x: cr.x + 1,
                    y: cr.y + 1,
                    w: cr.w - 2,
                    h: cr.h - 2,
                },
                1,
                [0x6A, 0x97, 0xCC, 0xFF],
            );
            stroke_rect(
                buf,
                w,
                h,
                PxRect {
                    x: cr.x + 2,
                    y: cr.y + 2,
                    w: cr.w - 4,
                    h: cr.h - 4,
                },
                1,
                [0xFF, 0xFF, 0xFF, 0xFF],
            );
        } else {
            // Authentic Win95/98/2000 2px raised 3D dialog border.
            draw_classic_bevel_2px(buf, w, h, cr, true);
        }

        let items = self.visible_items();
        for tile in &layout.tiles {
            let item = &items[tile.visible_index];
            let selected = tile.visible_index == self.selected_index;
            let hovered = self.hovered_index == Some(tile.visible_index);

            if selected {
                if self.edition == SwitcherEdition::WinXp {
                    // XP Luna blue selection box with soft tint + 2px crisp border.
                    blend_rect(buf, w, h, tile.rect, [0x31, 0x6A, 0xC5, 0x26]);
                    stroke_rect(buf, w, h, tile.rect, 2, [0x31, 0x6A, 0xC5, 0xFF]);
                    stroke_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: tile.rect.x + 2,
                            y: tile.rect.y + 2,
                            w: tile.rect.w - 4,
                            h: tile.rect.h - 4,
                        },
                        1,
                        [0xC6, 0xDC, 0xF8, 0xFF],
                    );
                } else {
                    // Win95/98 (#000080) / Win2000 (#0A246A) 2px crisp navy selection box.
                    let frame_color = if self.edition == SwitcherEdition::Win2000 {
                        [0x0A, 0x24, 0x6A, 0xFF]
                    } else {
                        [0x00, 0x00, 0x80, 0xFF]
                    };
                    stroke_rect(buf, w, h, tile.rect, 2, frame_color);
                }
            } else if hovered {
                let hover_color = if self.edition == SwitcherEdition::WinXp {
                    [0x7F, 0x9D, 0xB9, 0xFF]
                } else {
                    [0x80, 0x80, 0x80, 0xFF]
                };
                stroke_rect(buf, w, h, tile.rect, 1, hover_color);
            }

            // Crisp 32x32 application icon (authentic miniature Windows iconography).
            draw_authentic_app_icon(buf, w, h, tile.preview_rect, item);
        }

        // Sunken bottom title box showing the selected window's title.
        let br = layout.title_banner_rect;
        if self.edition == SwitcherEdition::WinXp {
            fill_rect_solid(buf, w, h, br, [0xFF, 0xFF, 0xFF, 0xFF]);
            stroke_rect(buf, w, h, br, 1, [0x7F, 0x9D, 0xB9, 0xFF]);
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: br.x + 1,
                    y: br.y + 1,
                    w: (br.w - 2).max(0),
                    h: 1,
                },
                [0xE6, 0xEE, 0xF7, 0xFF],
            );
        } else {
            fill_rect_solid(buf, w, h, br, face_bg);
            draw_classic_bevel_2px(buf, w, h, br, false);
        }

        let title = self
            .selected_item()
            .map(|it| it.title)
            .unwrap_or_else(|| "No open windows".to_string());
        let style = TextStyle::bold(11.0);
        let tw = measure_text_px(&title, style);
        let tx = br.x + ((br.w - tw) / 2).max(6);
        let ty = br.y + ((br.h - 11) / 2).max(2);
        draw_text_rgba32(
            buf,
            w,
            tx,
            ty,
            &title,
            [0x00, 0x00, 0x00, 0xFF],
            style,
            br.x + br.w - 5,
        );
    }

    fn render_win7_aero_alt_tab(&self, buf: &mut [u8], w: usize, h: usize, layout: &SwitcherLayout) {
        let cr = layout.container_rect;

        // Soft Aero drop shadow behind the glass container.
        draw_soft_shadow(buf, w, h, cr, 8, 4);

        // Translucent Aero Glass sky-blue vertical gradient inside rounded container.
        blend_rounded_vertical_gradient(
            buf,
            w,
            h,
            cr,
            8,
            [0xD8, 0xEB, 0xFA, 0xD2],
            [0xA2, 0xC8, 0xE6, 0xCC],
        );

        // Top glass specular band + diagonal Aero reflection streaks.
        let gloss_r = PxRect {
            x: cr.x + 2,
            y: cr.y + 2,
            w: (cr.w - 4).max(0),
            h: (cr.h * 34 / 100).max(16),
        };
        blend_rounded_vertical_gradient(
            buf,
            w,
            h,
            gloss_r,
            6,
            [0xFF, 0xFF, 0xFF, 0x52],
            [0xFF, 0xFF, 0xFF, 0x10],
        );
        draw_aero_diagonal_sheen(buf, w, h, cr, 0x24);

        // Crisp 1px rounded outer dark-slate rim + 1px inner bright glass highlight.
        stroke_rounded_rect(buf, w, h, cr, 8, 1, [0x1F, 0x3F, 0x61, 0xF0]);
        stroke_rounded_rect(
            buf,
            w,
            h,
            PxRect {
                x: cr.x + 1,
                y: cr.y + 1,
                w: cr.w - 2,
                h: cr.h - 2,
            },
            7,
            1,
            [0xF2, 0xFA, 0xFF, 0xD8],
        );

        // Centered Win7 Segoe UI active window title with authentic 4-way white Aero glow.
        let title = self
            .selected_item()
            .map(|it| it.title)
            .unwrap_or_else(|| "No open windows".to_string());
        let style = TextStyle::bold(12.0);
        let tw = measure_text_px(&title, style);
        let tx = layout.title_banner_rect.x + ((layout.title_banner_rect.w - tw) / 2).max(4);
        let ty = layout.title_banner_rect.y + 4;
        draw_aero_glow_text(
            buf,
            w,
            tx,
            ty,
            &title,
            [0x0A, 0x1E, 0x36, 0xFF],
            style,
            layout.title_banner_rect.x + layout.title_banner_rect.w,
        );

        let items = self.visible_items();
        for tile in &layout.tiles {
            let item = &items[tile.visible_index];
            let selected = tile.visible_index == self.selected_index;
            let hovered = self.hovered_index == Some(tile.visible_index);
            if selected {
                // Glossy Aero blue selection plate with crisp 1px outer + 1px inner bevel.
                blend_rounded_vertical_gradient(
                    buf,
                    w,
                    h,
                    tile.rect,
                    5,
                    [0xB8, 0xE0, 0xFF, 0xC0],
                    [0x5A, 0xAE, 0xF8, 0xB8],
                );
                stroke_rounded_rect(buf, w, h, tile.rect, 5, 1, [0x1A, 0x67, 0xB8, 0xFF]);
                stroke_rounded_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: tile.rect.x + 1,
                        y: tile.rect.y + 1,
                        w: tile.rect.w - 2,
                        h: tile.rect.h - 2,
                    },
                    4,
                    1,
                    [0xE6, 0xF6, 0xFF, 0xE8],
                );
            } else if hovered {
                blend_rounded_vertical_gradient(
                    buf,
                    w,
                    h,
                    tile.rect,
                    5,
                    [0xF0, 0xF8, 0xFF, 0x9C],
                    [0xC8, 0xE4, 0xFA, 0x84],
                );
                stroke_rounded_rect(buf, w, h, tile.rect, 5, 1, [0x5A, 0xA2, 0xE0, 0xE0]);
            } else {
                blend_rounded_rect(buf, w, h, tile.rect, 5, [0xEE, 0xF6, 0xFC, 0x56]);
                stroke_rounded_rect(buf, w, h, tile.rect, 5, 1, [0xFF, 0xFF, 0xFF, 0x58]);
            }
            self.render_live_thumbnail_card(buf, w, h, tile, item, false, [0x0D, 0x22, 0x3A, 0xFF]);
        }
    }

    fn render_modern_acrylic_alt_tab(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &SwitcherLayout,
    ) {
        let cr = layout.container_rect;
        let is_win11 = self.edition == SwitcherEdition::Win11;
        let is_win81 = self.edition == SwitcherEdition::Win81;
        let radius = if is_win11 { 12 } else { 0 };

        if is_win11 {
            draw_soft_shadow(buf, w, h, cr, radius, 5);
        }

        let panel_bg = if is_win11 {
            [0x20, 0x24, 0x2C, 0xDC]
        } else if is_win81 {
            [0x1D, 0x22, 0x2B, 0xF2]
        } else {
            [0x1C, 0x1F, 0x26, 0xDF]
        };

        blend_rounded_rect(buf, w, h, cr, radius, panel_bg);
        if !is_win81 {
            // Subtle deterministic Acrylic noise grain texture (Win10/Win11).
            apply_acrylic_grain(buf, w, h, cr, radius, 4);
        }

        if is_win11 {
            stroke_rounded_rect(buf, w, h, cr, radius, 1, [0x00, 0x00, 0x00, 0x58]);
            stroke_rounded_rect(
                buf,
                w,
                h,
                PxRect {
                    x: cr.x + 1,
                    y: cr.y + 1,
                    w: cr.w - 2,
                    h: cr.h - 2,
                },
                radius - 1,
                1,
                [0xFF, 0xFF, 0xFF, 0x24],
            );
        } else if is_win81 {
            stroke_rect(buf, w, h, cr, 1, [0x4C, 0x54, 0x62, 0xE0]);
        } else {
            stroke_rect(buf, w, h, cr, 1, [0xFF, 0xFF, 0xFF, 0x2A]);
        }

        // Subtle top active-window context strip when space permits.
        if let Some(sel) = self.selected_item() {
            let hdr = layout.title_banner_rect;
            let style = TextStyle::regular(10.5);
            let label = if is_win11 && self.show_snap_groups && sel.snap_group_id.is_some() {
                format!("{}  |  Snap Group", sel.title)
            } else {
                sel.title
            };
            let tw = measure_text_px(&label, style);
            let tx = hdr.x + ((hdr.w - tw) / 2).max(2);
            draw_text_rgba32(
                buf,
                w,
                tx,
                hdr.y + 2,
                &label,
                [0xD8, 0xE0, 0xEC, 0xFF],
                style,
                hdr.x + hdr.w,
            );
        }

        let items = self.visible_items();
        for tile in &layout.tiles {
            let item = &items[tile.visible_index];
            let selected = tile.visible_index == self.selected_index;
            let hovered = self.hovered_index == Some(tile.visible_index);
            let card_radius = if is_win11 { 8 } else { 0 };

            let card_bg = if selected {
                if is_win11 {
                    [0x32, 0x38, 0x45, 0xEC]
                } else {
                    [0x36, 0x3C, 0x48, 0xEA]
                }
            } else if hovered {
                [0x2C, 0x32, 0x3E, 0xDC]
            } else {
                [0x24, 0x28, 0x32, 0xC6]
            };
            blend_rounded_rect(buf, w, h, tile.rect, card_radius, card_bg);

            if selected {
                let focus_color = if is_win11 {
                    [0x60, 0xCD, 0xFF, 0xFF]
                } else {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                };
                stroke_rounded_rect(buf, w, h, tile.rect, card_radius, 2, focus_color);
            } else if hovered {
                stroke_rounded_rect(
                    buf,
                    w,
                    h,
                    tile.rect,
                    card_radius,
                    1,
                    [0x9A, 0xA4, 0xB6, 0xD0],
                );
            } else {
                stroke_rounded_rect(
                    buf,
                    w,
                    h,
                    tile.rect,
                    card_radius,
                    1,
                    [0xFF, 0xFF, 0xFF, 0x1A],
                );
            }

            self.render_live_thumbnail_card(
                buf,
                w,
                h,
                tile,
                item,
                is_win11 && self.show_snap_groups && item.snap_group_id.is_some(),
                [0xF4, 0xF6, 0xFA, 0xFF],
            );

            // Render close button on Win10/11 when selected or hovered.
            if let Some(close_r) = tile.close_rect {
                if selected || hovered {
                    let close_hot = self.hovered_close_index == Some(tile.visible_index);
                    let close_bg = if close_hot {
                        [0xE8, 0x11, 0x23, 0xFF]
                    } else {
                        [0x3E, 0x45, 0x54, 0xD4]
                    };
                    let cr_rad = if is_win11 { 4 } else { 0 };
                    blend_rounded_rect(buf, w, h, close_r, cr_rad, close_bg);
                    stroke_rounded_rect(
                        buf,
                        w,
                        h,
                        close_r,
                        cr_rad,
                        1,
                        if close_hot {
                            [0xFF, 0x6A, 0x76, 0xCC]
                        } else {
                            [0xFF, 0xFF, 0xFF, 0x28]
                        },
                    );
                    draw_close_x_glyph(buf, w, h, close_r, [0xFF, 0xFF, 0xFF, 0xFF]);
                }
            }
        }
    }

    fn render_task_view(&self, buf: &mut [u8], w: usize, h: usize, layout: &SwitcherLayout) {
        let is_win11 = self.edition == SwitcherEdition::Win11;
        // Full-screen Acrylic/Mica scrim over desktop wallpaper with subtle grain.
        blend_rect(
            buf,
            w,
            h,
            layout.container_rect,
            if is_win11 {
                [0x12, 0x16, 0x20, 0xC8]
            } else {
                [0x10, 0x14, 0x1C, 0xD6]
            },
        );
        apply_acrylic_grain(buf, w, h, layout.container_rect, 0, 3);

        let desk_name = self
            .desktops
            .iter()
            .find(|d| d.id == self.active_desktop_id)
            .map(|d| d.name.as_str())
            .unwrap_or("Desktop 1");
        let items = self.visible_items();
        let win_count_str = if items.len() == 1 {
            "1 window".to_string()
        } else {
            format!("{} windows", items.len())
        };
        let heading = format!("Task View  |  {}  ({})", desk_name, win_count_str);
        draw_text_rgba32(
            buf,
            w,
            layout.title_banner_rect.x,
            layout.title_banner_rect.y + 4,
            &heading,
            [0xF5, 0xF7, 0xFA, 0xFF],
            TextStyle::bold(13.5),
            layout.title_banner_rect.x + layout.title_banner_rect.w,
        );

        if layout.title_banner_rect.w >= 480 {
            let hint = "Esc to close  |  Ctrl+Win+D new desktop";
            let hint_style = TextStyle::regular(10.5);
            let hw = measure_text_px(hint, hint_style);
            let hx = layout.title_banner_rect.x + layout.title_banner_rect.w - hw;
            if hx > layout.title_banner_rect.x + 240 {
                draw_text_rgba32(
                    buf,
                    w,
                    hx,
                    layout.title_banner_rect.y + 6,
                    hint,
                    [0xB4, 0xC0, 0xD2, 0xFF],
                    hint_style,
                    layout.title_banner_rect.x + layout.title_banner_rect.w,
                );
            }
        }

        if items.is_empty() {
            let empty_msg = format!("No open windows on {}", desk_name);
            let style = TextStyle::regular(13.0);
            let tw = measure_text_px(&empty_msg, style);
            let strip_top = layout
                .desktop_strip_rect
                .map(|r| r.y)
                .unwrap_or(h as i32 - 80);
            let cx = ((w as i32) - tw) / 2;
            let cy = (56 + strip_top) / 2 - 8;
            draw_text_rgba32(
                buf,
                w,
                cx.max(16),
                cy.max(64),
                &empty_msg,
                [0xC2, 0xCC, 0xDC, 0xFF],
                style,
                w as i32 - 16,
            );
        }

        for tile in &layout.tiles {
            let item = &items[tile.visible_index];
            let selected = tile.visible_index == self.selected_index;
            let hovered = self.hovered_index == Some(tile.visible_index);
            let card_radius = if is_win11 { 8 } else { 0 };
            if is_win11 {
                draw_soft_shadow(buf, w, h, tile.rect, card_radius, 3);
            }
            blend_rounded_rect(
                buf,
                w,
                h,
                tile.rect,
                card_radius,
                if selected {
                    [0x34, 0x3C, 0x4A, 0xEE]
                } else if hovered {
                    [0x2C, 0x33, 0x42, 0xE4]
                } else {
                    [0x24, 0x2A, 0x36, 0xDC]
                },
            );
            if selected {
                stroke_rounded_rect(
                    buf,
                    w,
                    h,
                    tile.rect,
                    card_radius,
                    2,
                    if is_win11 {
                        [0x60, 0xCD, 0xFF, 0xFF]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    },
                );
            } else if hovered {
                stroke_rounded_rect(
                    buf,
                    w,
                    h,
                    tile.rect,
                    card_radius,
                    1,
                    [0xA0, 0xAA, 0xBA, 0xCC],
                );
            } else {
                stroke_rounded_rect(
                    buf,
                    w,
                    h,
                    tile.rect,
                    card_radius,
                    1,
                    [0xFF, 0xFF, 0xFF, 0x1E],
                );
            }

            self.render_live_thumbnail_card(
                buf,
                w,
                h,
                tile,
                item,
                is_win11 && self.show_snap_groups && item.snap_group_id.is_some(),
                [0xF2, 0xF5, 0xFA, 0xFF],
            );

            if let Some(close_r) = tile.close_rect {
                let close_hot = self.hovered_close_index == Some(tile.visible_index);
                let cr_rad = if is_win11 { 4 } else { 0 };
                blend_rounded_rect(
                    buf,
                    w,
                    h,
                    close_r,
                    cr_rad,
                    if close_hot {
                        [0xE8, 0x11, 0x23, 0xFF]
                    } else {
                        [0x38, 0x3F, 0x4E, 0xCC]
                    },
                );
                draw_close_x_glyph(buf, w, h, close_r, [0xFF, 0xFF, 0xFF, 0xFF]);
            }
        }

        // Virtual Desktop strip dock at the bottom.
        if let Some(strip_r) = layout.desktop_strip_rect {
            blend_rect(buf, w, h, strip_r, [0x0E, 0x11, 0x18, 0xE2]);
            apply_acrylic_grain(buf, w, h, strip_r, 0, 3);
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: strip_r.x,
                    y: strip_r.y,
                    w: strip_r.w,
                    h: 1,
                },
                [0x38, 0x40, 0x4E, 0xFF],
            );

            for dt in &layout.desktop_tiles {
                let desk = &self.desktops[dt.index];
                let active = desk.id == self.active_desktop_id;
                let hovered = self.hovered_desktop_index == Some(dt.index);
                let radius = if is_win11 { 6 } else { 0 };

                // Live miniature desktop thumbnail: wallpaper gradient + mini windows + taskbar.
                let top_c = desk.wallpaper_tint;
                let bot_c = [
                    top_c[0].saturating_add(24),
                    top_c[1].saturating_add(36),
                    top_c[2].saturating_add(48),
                    0xFF,
                ];
                blend_rounded_vertical_gradient(buf, w, h, dt.rect, radius, top_c, bot_c);

                // Miniature windows belonging to this virtual desktop.
                let desk_wins: Vec<&SwitcherWindowItem> = self
                    .windows
                    .iter()
                    .filter(|win| win.desktop_id == desk.id || win.pinned_all_desktops)
                    .collect();
                let preview_h = (dt.rect.h - 22).max(16);
                for (wi, win) in desk_wins.iter().take(3).enumerate() {
                    let mw = (dt.rect.w * 44 / 100).max(20);
                    let mh = (preview_h * 56 / 100).max(12);
                    let mx = dt.rect.x + 8 + (wi as i32) * 14;
                    let my = dt.rect.y + 6 + (wi as i32) * 5;
                    let clamped_w = mw.min((dt.rect.x + dt.rect.w - 6 - mx).max(8));
                    let clamped_h = mh.min((dt.rect.y + preview_h - 2 - my).max(8));
                    let mini_r = PxRect {
                        x: mx,
                        y: my,
                        w: clamped_w,
                        h: clamped_h,
                    };
                    fill_rect_solid(buf, w, h, mini_r, win.preview_bg);
                    fill_rect_solid(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: mini_r.x,
                            y: mini_r.y,
                            w: mini_r.w,
                            h: 3.min(mini_r.h),
                        },
                        win.preview_accent,
                    );
                    stroke_rect(buf, w, h, mini_r, 1, [0x00, 0x00, 0x00, 0x50]);
                }

                // Bottom label bar over desktop thumbnail with desktop name and window count.
                let label_bar = PxRect {
                    x: dt.rect.x + 1,
                    y: dt.rect.y + dt.rect.h - 20,
                    w: (dt.rect.w - 2).max(0),
                    h: 19,
                };
                blend_rect(buf, w, h, label_bar, [0x10, 0x14, 0x1C, 0xC4]);
                draw_text_rgba32(
                    buf,
                    w,
                    dt.rect.x + 7,
                    dt.rect.y + dt.rect.h - 16,
                    &desk.name,
                    [0xFF, 0xFF, 0xFF, 0xFF],
                    TextStyle::bold(10.5),
                    dt.rect.x + dt.rect.w - 22,
                );
                let cnt = desk_wins.len().to_string();
                let cw = measure_text_px(&cnt, TextStyle::regular(9.5));
                draw_text_rgba32(
                    buf,
                    w,
                    dt.rect.x + dt.rect.w - cw - 6,
                    dt.rect.y + dt.rect.h - 15,
                    &cnt,
                    [0xB8, 0xC6, 0xD8, 0xFF],
                    TextStyle::regular(9.5),
                    dt.rect.x + dt.rect.w - 3,
                );

                // Crisp border: active desktop highlight vs hover vs resting hairline.
                if active {
                    stroke_rounded_rect(
                        buf,
                        w,
                        h,
                        dt.rect,
                        radius,
                        2,
                        if is_win11 {
                            [0x60, 0xCD, 0xFF, 0xFF]
                        } else {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        },
                    );
                } else if hovered {
                    stroke_rounded_rect(buf, w, h, dt.rect, radius, 1, [0xB8, 0xC6, 0xD8, 0xE6]);
                } else {
                    stroke_rounded_rect(buf, w, h, dt.rect, radius, 1, [0xFF, 0xFF, 0xFF, 0x38]);
                }

                if let Some(cr) = dt.close_rect {
                    let cr_rad = if is_win11 { 3 } else { 0 };
                    blend_rounded_rect(buf, w, h, cr, cr_rad, [0x1E, 0x22, 0x2C, 0xD8]);
                    stroke_rounded_rect(buf, w, h, cr, cr_rad, 1, [0xFF, 0xFF, 0xFF, 0x30]);
                    draw_close_x_glyph(buf, w, h, cr, [0xFF, 0xFF, 0xFF, 0xFF]);
                }
            }

            if let Some(new_r) = layout.new_desktop_btn_rect {
                let rad = if is_win11 { 6 } else { 0 };
                blend_rounded_rect(buf, w, h, new_r, rad, [0x24, 0x2A, 0x36, 0xD8]);
                stroke_rounded_rect(buf, w, h, new_r, rad, 1, [0xFF, 0xFF, 0xFF, 0x40]);

                // Centered crisp geometric '+' symbol above "New desktop" label.
                let plus_cx = new_r.x + new_r.w / 2;
                let plus_cy = new_r.y + (new_r.h - 20) / 2;
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: plus_cx - 6,
                        y: plus_cy,
                        w: 13,
                        h: 1,
                    },
                    [0xF0, 0xF4, 0xFA, 0xFF],
                );
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: plus_cx,
                        y: plus_cy - 6,
                        w: 1,
                        h: 13,
                    },
                    [0xF0, 0xF4, 0xFA, 0xFF],
                );

                let lbl = "New desktop";
                let lw = measure_text_px(lbl, TextStyle::bold(10.5));
                let lx = new_r.x + ((new_r.w - lw) / 2).max(4);
                draw_text_rgba32(
                    buf,
                    w,
                    lx,
                    new_r.y + new_r.h - 18,
                    lbl,
                    [0xF0, 0xF4, 0xFA, 0xFF],
                    TextStyle::bold(10.5),
                    new_r.x + new_r.w - 4,
                );
            }
        }
    }

    fn render_flip_3d(&self, buf: &mut [u8], w: usize, h: usize, layout: &SwitcherLayout) {
        // Dimmed Win7 Flip 3D Aero stage.
        blend_rect(buf, w, h, layout.container_rect, [0x0A, 0x1A, 0x30, 0x86]);

        let items = self.visible_items();
        // Draw back-to-front by sorting descending distance from selected_index.
        let mut draw_order: Vec<&TileLayout> = layout.tiles.iter().collect();
        let count = items.len().max(1);
        draw_order.sort_by_key(|t| {
            let depth = (t.visible_index + count - self.selected_index.min(count - 1)) % count;
            std::cmp::Reverse(depth)
        });

        for tile in draw_order {
            let item = &items[tile.visible_index];
            let is_front = tile.visible_index == self.selected_index;
            draw_soft_shadow(buf, w, h, tile.rect, 6, if is_front { 4 } else { 2 });

            let (top_glass, bot_glass) = if is_front {
                ([0xDF, 0xF0, 0xFF, 0xF0], [0xAE, 0xD2, 0xEE, 0xEA])
            } else {
                ([0xB6, 0xD4, 0xEE, 0xCE], [0x8A, 0xB2, 0xD4, 0xC2])
            };
            blend_rounded_vertical_gradient(buf, w, h, tile.rect, 6, top_glass, bot_glass);
            draw_aero_diagonal_sheen(buf, w, h, tile.rect, if is_front { 0x26 } else { 0x18 });

            // Mini Win7 caption buttons on the right of each Flip 3D window frame.
            if tile.rect.w >= 140 {
                draw_win7_caption_buttons(buf, w, h, tile.rect.x + tile.rect.w - 66, tile.rect.y + 2);
            }

            // Crisp 1px rounded outer border + 1px inner glass highlight.
            stroke_rounded_rect(
                buf,
                w,
                h,
                tile.rect,
                6,
                if is_front { 2 } else { 1 },
                if is_front {
                    [0x33, 0x99, 0xFF, 0xFF]
                } else {
                    [0x2C, 0x52, 0x76, 0xD4]
                },
            );
            if tile.rect.w > 6 && tile.rect.h > 6 {
                stroke_rounded_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: tile.rect.x + 1,
                        y: tile.rect.y + 1,
                        w: tile.rect.w - 2,
                        h: tile.rect.h - 2,
                    },
                    5,
                    1,
                    [0xF2, 0xFA, 0xFF, if is_front { 0xE0 } else { 0x90 }],
                );
            }

            self.render_live_thumbnail_card(buf, w, h, tile, item, false, [0x0D, 0x22, 0x3A, 0xFF]);
        }

        // Bottom Aero Glass title pill.
        let br = layout.title_banner_rect;
        draw_soft_shadow(buf, w, h, br, 6, 3);
        blend_rounded_vertical_gradient(
            buf,
            w,
            h,
            br,
            6,
            [0x1A, 0x38, 0x5A, 0xE2],
            [0x0C, 0x20, 0x38, 0xE6],
        );
        stroke_rounded_rect(buf, w, h, br, 6, 1, [0x78, 0xB8, 0xEE, 0xB8]);
        let title = self
            .selected_item()
            .map(|it| format!("Flip 3D: {}", it.title))
            .unwrap_or_else(|| "Flip 3D".to_string());
        let style = TextStyle::bold(12.0);
        let tw = measure_text_px(&title, style);
        let tx = br.x + ((br.w - tw) / 2).max(10);
        draw_text_rgba32(
            buf,
            w,
            tx,
            br.y + 6,
            &title,
            [0xFF, 0xFF, 0xFF, 0xFF],
            style,
            br.x + br.w - 8,
        );
    }

    fn render_settings_modal(&self, buf: &mut [u8], w: usize, h: usize, layout: &SwitcherLayout) {
        let era = self.edition.theme_era();
        let pal = era.palette();
        let cr = layout.container_rect;

        blend_rect(
            buf,
            w,
            h,
            PxRect {
                x: 0,
                y: 0,
                w: w as i32,
                h: h as i32,
            },
            [0x00, 0x00, 0x00, 0x70],
        );

        let modal_radius = match self.edition {
            SwitcherEdition::Win7 => 6,
            SwitcherEdition::Win11 => 8,
            _ => 0,
        };
        if matches!(
            self.edition,
            SwitcherEdition::Win7 | SwitcherEdition::Win10 | SwitcherEdition::Win11
        ) {
            draw_soft_shadow(buf, w, h, cr, modal_radius, 4);
        }

        fill_rect_solid(buf, w, h, cr, pal.window_bg);

        // Edition-authentic title bar.
        let tb = layout.title_banner_rect;
        match self.edition {
            SwitcherEdition::Win95 | SwitcherEdition::Win98 | SwitcherEdition::Win2000 => {
                fill_horizontal_gradient(
                    buf,
                    w,
                    h,
                    tb,
                    [0x0A, 0x24, 0x6A, 0xFF],
                    [0xA6, 0xCA, 0xF0, 0xFF],
                );
            }
            SwitcherEdition::WinXp => {
                fill_vertical_gradient(
                    buf,
                    w,
                    h,
                    tb,
                    [0x0A, 0x66, 0xE6, 0xFF],
                    [0x00, 0x4A, 0xC4, 0xFF],
                );
            }
            SwitcherEdition::Win7 => {
                fill_vertical_gradient(
                    buf,
                    w,
                    h,
                    tb,
                    [0xB8, 0xDA, 0xF4, 0xFF],
                    [0x86, 0xB8, 0xE2, 0xFF],
                );
            }
            _ => {
                fill_rect_solid(buf, w, h, tb, pal.accent);
            }
        }

        let title_fg = if self.edition == SwitcherEdition::Win7 {
            [0x0A, 0x1E, 0x36, 0xFF]
        } else {
            pal.accent_text
        };
        draw_text_rgba32(
            buf,
            w,
            tb.x + 10,
            tb.y + 6,
            &self.settings_tree.title,
            title_fg,
            TextStyle::bold(12.0),
            tb.x + tb.w - 28,
        );

        // Titlebar close button glyph.
        let close_box = PxRect {
            x: tb.x + tb.w - 22,
            y: tb.y + 4,
            w: 18,
            h: 18,
        };
        if self.edition == SwitcherEdition::WinXp {
            fill_rect_solid(buf, w, h, close_box, [0xD9, 0x45, 0x2E, 0xFF]);
            stroke_rect(buf, w, h, close_box, 1, [0xFF, 0xFF, 0xFF, 0xCC]);
            draw_close_x_glyph(buf, w, h, close_box, [0xFF, 0xFF, 0xFF, 0xFF]);
        } else if self.edition.uses_icon_box() {
            fill_rect_solid(buf, w, h, close_box, pal.control_face);
            draw_bevel_3d(buf, w, h, close_box, true);
            draw_close_x_glyph(buf, w, h, close_box, [0x00, 0x00, 0x00, 0xFF]);
        } else {
            draw_close_x_glyph(buf, w, h, close_box, title_fg);
        }

        // Outer frame border.
        if matches!(
            self.edition,
            SwitcherEdition::Win95 | SwitcherEdition::Win98 | SwitcherEdition::Win2000
        ) {
            draw_classic_bevel_2px(buf, w, h, cr, true);
        } else {
            stroke_rect(buf, w, h, cr, 1, pal.border);
        }

        // Render every visible RecompDialogTree control using uxtheme.
        for ctrl in &self.settings_tree.children {
            if !ctrl.visible {
                continue;
            }
            let r = ThemeRect::new(
                cr.x + ctrl.rect.x,
                cr.y + 24 + ctrl.rect.y,
                ctrl.rect.w,
                ctrl.rect.h,
            );
            let state = if !ctrl.enabled {
                ControlState::Disabled
            } else if ctrl.checked {
                ControlState::Checked
            } else if (ctrl.style & BS_DEFPUSHBUTTON) != 0 && ctrl.class_name == "BUTTON" {
                ControlState::Defaulted
            } else {
                ControlState::Normal
            };

            match ctrl.class_name {
                "BUTTON" => {
                    let part = if (ctrl.style & BS_GROUPBOX) == BS_GROUPBOX {
                        ThemePart::GroupBox
                    } else if (ctrl.style & BS_AUTOCHECKBOX) == BS_AUTOCHECKBOX {
                        ThemePart::CheckBox
                    } else {
                        ThemePart::Button
                    };
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        part,
                        state,
                        r,
                        Some(&ctrl.text),
                        0,
                    );
                }
                "COMBOBOX" => {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::ComboBox,
                        state,
                        r,
                        Some(&ctrl.text),
                        0,
                    );
                }
                "EDIT" => {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        era,
                        ThemePart::Edit,
                        state,
                        r,
                        Some(&ctrl.text),
                        0,
                    );
                }
                _ => {
                    draw_theme_text_rgba32(
                        buf,
                        w,
                        era,
                        state,
                        r.x,
                        r.y + 2,
                        &ctrl.text,
                        None,
                        r.right(),
                    );
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_live_thumbnail_card(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        tile: &TileLayout,
        item: &SwitcherWindowItem,
        show_snap_badge: bool,
        header_fg: [u8; 4],
    ) {
        // Authentic 16x16 app icon in card header.
        let icon_r = PxRect {
            x: tile.rect.x + 6,
            y: tile.rect.y + 5,
            w: 16,
            h: 16,
        };
        draw_authentic_app_icon(buf, w, h, icon_r, item);

        let title_max_x = tile
            .close_rect
            .map(|cr| cr.x - 4)
            .unwrap_or(tile.rect.x + tile.rect.w - 6);
        draw_text_rgba32(
            buf,
            w,
            tile.rect.x + 26,
            tile.rect.y + 7,
            &item.title,
            header_fg,
            TextStyle::regular(11.0),
            title_max_x,
        );

        // Miniature live window surface.
        let pr = tile.preview_rect;
        if item.is_show_desktop {
            self.render_show_desktop_thumbnail(buf, w, h, pr);
            return;
        }

        fill_rect_solid(buf, w, h, pr, item.preview_bg);

        // Era-authentic miniature window titlebar inside the live thumbnail.
        let tb_h = 13.min(pr.h);
        let mini_tb = PxRect {
            x: pr.x,
            y: pr.y,
            w: pr.w,
            h: tb_h,
        };
        if self.edition == SwitcherEdition::Win7 {
            let light_top = [
                item.preview_accent[0].saturating_add(44),
                item.preview_accent[1].saturating_add(44),
                item.preview_accent[2].saturating_add(44),
                0xFF,
            ];
            fill_vertical_gradient(buf, w, h, mini_tb, light_top, item.preview_accent);
            // Tiny Aero caption buttons (min, max, red close).
            if pr.w >= 48 && tb_h >= 8 {
                let bx = pr.x + pr.w - 28;
                let by = pr.y + 2;
                fill_rect_solid(buf, w, h, PxRect { x: bx, y: by, w: 7, h: 6 }, [0xD4, 0xE8, 0xF8, 0xFF]);
                fill_rect_solid(buf, w, h, PxRect { x: bx + 8, y: by, w: 7, h: 6 }, [0xD4, 0xE8, 0xF8, 0xFF]);
                fill_rect_solid(buf, w, h, PxRect { x: bx + 16, y: by, w: 10, h: 6 }, [0xC9, 0x3A, 0x2B, 0xFF]);
            }
        } else {
            fill_rect_solid(buf, w, h, mini_tb, item.preview_accent);
            if pr.w >= 44 && tb_h >= 8 {
                let bx = pr.x + pr.w - 22;
                let by = pr.y + 4;
                blend_rect(buf, w, h, PxRect { x: bx, y: by + 3, w: 4, h: 1 }, [0xFF, 0xFF, 0xFF, 0xB8]);
                stroke_rect(buf, w, h, PxRect { x: bx + 7, y: by, w: 4, h: 4 }, 1, [0xFF, 0xFF, 0xFF, 0xB8]);
                blend_rect(buf, w, h, PxRect { x: bx + 14, y: by, w: 4, h: 4 }, [0xE8, 0x11, 0x23, 0xE0]);
            }
        }

        // App-specific miniature UI chrome inside the client area.
        let body = PxRect {
            x: pr.x + 1,
            y: pr.y + tb_h,
            w: (pr.w - 2).max(0),
            h: (pr.h - tb_h - 1).max(0),
        };
        if body.w >= 32 && body.h >= 20 {
            self.render_mini_app_chrome(buf, w, h, body, item);
        }

        // Crisp 1px thumbnail border.
        let border_col = if self.edition == SwitcherEdition::Win7 {
            [0x30, 0x52, 0x74, 0xB0]
        } else {
            [0x00, 0x00, 0x00, 0x52]
        };
        stroke_rect(buf, w, h, pr, 1, border_col);

        // Pinned-on-all-desktops indicator pill (Win10/11).
        if item.pinned_all_desktops && self.edition.supports_task_view() && pr.w >= 64 && pr.h >= 28 {
            let pin_r = PxRect {
                x: pr.x + 4,
                y: pr.y + pr.h - 15,
                w: 32,
                h: 12,
            };
            blend_rounded_rect(buf, w, h, pin_r, 3, [0x1E, 0x24, 0x30, 0xDC]);
            stroke_rounded_rect(buf, w, h, pin_r, 3, 1, [0xFF, 0xFF, 0xFF, 0x38]);
            draw_text_rgba32(
                buf,
                w,
                pin_r.x + 5,
                pin_r.y + 2,
                "Pin",
                [0xE6, 0xEE, 0xFA, 0xFF],
                TextStyle::bold(8.5),
                pin_r.x + pin_r.w - 2,
            );
        }

        // Win11 Snap Group split-pane badge.
        if show_snap_badge && pr.w >= 68 && pr.h >= 26 {
            let badge = PxRect {
                x: pr.x + pr.w - 56,
                y: pr.y + pr.h - 17,
                w: 52,
                h: 14,
            };
            blend_rounded_rect(buf, w, h, badge, 4, [0x00, 0x67, 0xC0, 0xEE]);
            stroke_rounded_rect(buf, w, h, badge, 4, 1, [0x82, 0xD2, 0xFF, 0xCC]);

            // Tiny 2-pane split-screen icon reflecting SnapState::Left / Right.
            let lp = PxRect {
                x: badge.x + 4,
                y: badge.y + 3,
                w: 5,
                h: 8,
            };
            let rp = PxRect {
                x: badge.x + 10,
                y: badge.y + 3,
                w: 5,
                h: 8,
            };
            let hi = [0xFF, 0xFF, 0xFF, 0xFF];
            let dim = [0xFF, 0xFF, 0xFF, 0x68];
            blend_rect(
                buf,
                w,
                h,
                lp,
                if item.snap_state == SnapState::Left { hi } else { dim },
            );
            blend_rect(
                buf,
                w,
                h,
                rp,
                if item.snap_state == SnapState::Right { hi } else { dim },
            );

            draw_text_rgba32(
                buf,
                w,
                badge.x + 18,
                badge.y + 3,
                "Snap",
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::bold(9.0),
                badge.x + badge.w - 2,
            );
        }
    }

    fn render_show_desktop_thumbnail(&self, buf: &mut [u8], w: usize, h: usize, pr: PxRect) {
        let (top_c, bot_c) = match self.edition {
            SwitcherEdition::Win7 => ([0x16, 0x5B, 0xA8, 0xFF], [0x38, 0x9C, 0xD8, 0xFF]),
            SwitcherEdition::Win81 => ([0x10, 0x42, 0x74, 0xFF], [0x22, 0x6C, 0xAA, 0xFF]),
            _ => ([0x0D, 0x34, 0x68, 0xFF], [0x1F, 0x6A, 0xB2, 0xFF]),
        };
        fill_vertical_gradient(buf, w, h, pr, top_c, bot_c);

        // Miniature desktop icon in upper-left.
        if pr.w >= 40 && pr.h >= 30 {
            let ic = PxRect {
                x: pr.x + 8,
                y: pr.y + 8,
                w: 8,
                h: 9,
            };
            fill_rect_solid(buf, w, h, ic, [0xE8, 0xC0, 0x48, 0xFF]);
            stroke_rect(buf, w, h, ic, 1, [0x88, 0x62, 0x10, 0xFF]);
        }

        // Era-authentic miniature taskbar at bottom of thumbnail.
        let tb_h = 10.min(pr.h / 3).max(4);
        let tb = PxRect {
            x: pr.x,
            y: pr.y + pr.h - tb_h,
            w: pr.w,
            h: tb_h,
        };
        if self.edition == SwitcherEdition::Win7 {
            blend_rect(buf, w, h, tb, [0x12, 0x2C, 0x4A, 0xCC]);
            // Round Win7 Start orb on left.
            blend_rounded_rect(
                buf,
                w,
                h,
                PxRect {
                    x: tb.x + 3,
                    y: tb.y + 1,
                    w: (tb_h - 2).max(4),
                    h: (tb_h - 2).max(4),
                },
                4,
                [0x4C, 0xB8, 0xFF, 0xFF],
            );
        } else {
            blend_rect(buf, w, h, tb, [0x12, 0x16, 0x1F, 0xE6]);
            // Win11 centered taskbar icons vs Win10 left Start square.
            let start_x = if self.edition == SwitcherEdition::Win11 {
                tb.x + tb.w / 2 - 10
            } else {
                tb.x + 4
            };
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: start_x,
                    y: tb.y + 2,
                    w: 6,
                    h: (tb_h - 4).max(2),
                },
                [0x60, 0xCD, 0xFF, 0xFF],
            );
            if self.edition == SwitcherEdition::Win11 {
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: start_x + 9,
                        y: tb.y + 2,
                        w: 6,
                        h: (tb_h - 4).max(2),
                    },
                    [0xE8, 0xB8, 0x38, 0xFF],
                );
            }
        }
        stroke_rect(buf, w, h, pr, 1, [0xFF, 0xFF, 0xFF, 0x48]);
    }

    fn render_mini_app_chrome(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        body: PxRect,
        item: &SwitcherWindowItem,
    ) {
        let text_fg = if item.preview_bg[0] < 0x40 {
            [0xD4, 0xF4, 0xDD, 0xFF]
        } else {
            [0x22, 0x26, 0x2E, 0xFF]
        };
        let mut text_x = body.x + 5;
        let mut text_y = body.y + 4;

        match item.icon_glyph {
            'E' => {
                // File Explorer: address bar + left navigation pane + divider.
                let addr = PxRect {
                    x: body.x,
                    y: body.y,
                    w: body.w,
                    h: 10.min(body.h),
                };
                fill_rect_solid(buf, w, h, addr, [0xEC, 0xF0, 0xF6, 0xFF]);
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: body.x,
                        y: addr.y + addr.h - 1,
                        w: body.w,
                        h: 1,
                    },
                    [0xD0, 0xD8, 0xE2, 0xFF],
                );
                let nav_w = (body.w / 4).clamp(16, 36);
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: body.x,
                        y: addr.y + addr.h,
                        w: nav_w,
                        h: (body.h - addr.h).max(0),
                    },
                    [0xF2, 0xF5, 0xFA, 0xFF],
                );
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: body.x + nav_w,
                        y: addr.y + addr.h,
                        w: 1,
                        h: (body.h - addr.h).max(0),
                    },
                    [0xD8, 0xDF, 0xE8, 0xFF],
                );
                text_x = body.x + nav_w + 5;
                text_y = addr.y + addr.h + 4;
            }
            'W' => {
                // Browser: address bar pill + subtle bottom border.
                let url_bar = PxRect {
                    x: body.x + 4,
                    y: body.y + 2,
                    w: (body.w - 8).max(12),
                    h: 9.min(body.h),
                };
                fill_rect_solid(buf, w, h, url_bar, [0xE6, 0xEC, 0xF4, 0xFF]);
                stroke_rect(buf, w, h, url_bar, 1, [0xC4, 0xCF, 0xDC, 0xFF]);
                text_y = body.y + 14;
            }
            'T' => {
                // Task Manager: subtle CPU utilization grid + live waveform polyline.
                let gx0 = body.x + 4;
                let gy0 = body.y + 4;
                let gw = (body.w - 8).max(16);
                let gh = (body.h / 2).clamp(12, 28);
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: gx0,
                        y: gy0,
                        w: gw,
                        h: gh,
                    },
                    [0xF0, 0xFA, 0xF2, 0xFF],
                );
                stroke_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: gx0,
                        y: gy0,
                        w: gw,
                        h: gh,
                    },
                    1,
                    [0xA6, 0xD4, 0xB2, 0xFF],
                );
                let samples = [4, 7, 5, 9, 6, 8, 10, 7];
                for i in 0..samples.len().saturating_sub(1) {
                    let x0 = gx0 + 2 + (i as i32 * (gw - 4)) / (samples.len() as i32 - 1);
                    let x1 = gx0 + 2 + ((i as i32 + 1) * (gw - 4)) / (samples.len() as i32 - 1);
                    let y0 = gy0 + gh - 2 - (samples[i] * (gh - 4) / 12);
                    let y1 = gy0 + gh - 2 - (samples[i + 1] * (gh - 4) / 12);
                    draw_line_1px(buf, w, h, x0, y0, x1, y1, [0x15, 0x8A, 0x3E, 0xFF]);
                }
                text_y = gy0 + gh + 4;
            }
            '=' => {
                // Calculator: LCD display bar + miniature keypad tiles.
                let lcd = PxRect {
                    x: body.x + 5,
                    y: body.y + 3,
                    w: (body.w - 10).max(16),
                    h: 12.min(body.h),
                };
                fill_rect_solid(buf, w, h, lcd, [0xE4, 0xEA, 0xF0, 0xFF]);
                stroke_rect(buf, w, h, lcd, 1, [0xB8, 0xC2, 0xCE, 0xFF]);
                let ky0 = lcd.y + lcd.h + 4;
                if ky0 + 12 < body.y + body.h {
                    let cols = 4;
                    let bw = ((body.w - 16) / cols).clamp(8, 22);
                    let bh = 7;
                    for row in 0..2 {
                        for col in 0..cols {
                            let kr = PxRect {
                                x: body.x + 5 + col * (bw + 2),
                                y: ky0 + row * (bh + 2),
                                w: bw,
                                h: bh,
                            };
                            if kr.y + kr.h < body.y + body.h {
                                fill_rect_solid(buf, w, h, kr, [0xFF, 0xFF, 0xFF, 0xFF]);
                                stroke_rect(buf, w, h, kr, 1, [0xCC, 0xD2, 0xDA, 0xFF]);
                            }
                        }
                    }
                }
                text_y = body.y + 4;
            }
            'N' => {
                // Notepad: thin menu hairline + right scrollbar track.
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: body.x,
                        y: body.y + 7,
                        w: body.w,
                        h: 1,
                    },
                    [0xE2, 0xE6, 0xEC, 0xFF],
                );
                if body.w > 20 {
                    fill_rect_solid(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: body.x + body.w - 6,
                            y: body.y + 8,
                            w: 5,
                            h: (body.h - 9).max(0),
                        },
                        [0xF0, 0xF2, 0xF6, 0xFF],
                    );
                }
                text_y = body.y + 10;
            }
            _ => {}
        }

        let style = if item.icon_glyph == '>' {
            TextStyle::mono(9.5)
        } else {
            TextStyle::regular(9.5)
        };
        for (line_idx, line) in item.preview_lines.iter().take(2).enumerate() {
            let ly = text_y + line_idx as i32 * 12;
            if ly + 9 < body.y + body.h {
                draw_text_rgba32(
                    buf,
                    w,
                    text_x,
                    ly,
                    line,
                    text_fg,
                    style,
                    body.x + body.w - 4,
                );
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Pure-Rust RGBA32 drawing primitives (zero unsafe)
// ---------------------------------------------------------------------------

fn lerp_u8(a: u8, b: u8, t_0_255: usize) -> u8 {
    let a = a as usize;
    let b = b as usize;
    ((a * (255 - t_0_255) + b * t_0_255) / 255) as u8
}

fn blend_pixel(dst: &mut [u8], src: [u8; 4]) {
    let sa = src[3] as u32;
    if sa == 0 {
        return;
    }
    if sa == 255 {
        dst.copy_from_slice(&src);
        return;
    }
    let inv = 255 - sa;
    dst[0] = ((src[0] as u32 * sa + dst[0] as u32 * inv) / 255) as u8;
    dst[1] = ((src[1] as u32 * sa + dst[1] as u32 * inv) / 255) as u8;
    dst[2] = ((src[2] as u32 * sa + dst[2] as u32 * inv) / 255) as u8;
    dst[3] = 0xFF;
}

fn fill_rect_solid(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let o = row + x * 4;
            buf[o..o + 4].copy_from_slice(&color);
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
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    let span = (r.h - 1).max(1) as usize;
    for y in y0..y1 {
        let t = (((y as i32 - r.y).max(0) as usize) * 255 / span).min(255);
        let c = [
            lerp_u8(top[0], bottom[0], t),
            lerp_u8(top[1], bottom[1], t),
            lerp_u8(top[2], bottom[2], t),
            lerp_u8(top[3], bottom[3], t),
        ];
        let row = y * w * 4;
        for x in x0..x1 {
            let o = row + x * 4;
            blend_pixel(&mut buf[o..o + 4], c);
        }
    }
}

fn fill_horizontal_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    left: [u8; 4],
    right: [u8; 4],
) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    let span = (r.w - 1).max(1) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let t = (((x as i32 - r.x).max(0) as usize) * 255 / span).min(255);
            let c = [
                lerp_u8(left[0], right[0], t),
                lerp_u8(left[1], right[1], t),
                lerp_u8(left[2], right[2], t),
                lerp_u8(left[3], right[3], t),
            ];
            let o = row + x * 4;
            blend_pixel(&mut buf[o..o + 4], c);
        }
    }
}

fn blend_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(w as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(h as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let o = row + x * 4;
            blend_pixel(&mut buf[o..o + 4], color);
        }
    }
}

fn point_in_rounded_rect(r: PxRect, rad: i32, px: i32, py: i32) -> bool {
    if px < r.x || px >= r.x + r.w || py < r.y || py >= r.y + r.h {
        return false;
    }
    if rad <= 0 {
        return true;
    }
    let dx = if px < r.x + rad {
        r.x + rad - px
    } else if px >= r.x + r.w - rad {
        px - (r.x + r.w - rad - 1)
    } else {
        0
    };
    let dy = if py < r.y + rad {
        r.y + rad - py
    } else if py >= r.y + r.h - rad {
        py - (r.y + r.h - rad - 1)
    } else {
        0
    };
    dx * dx + dy * dy <= rad * rad
}

fn blend_rounded_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    color: [u8; 4],
) {
    if radius <= 0 {
        blend_rect(buf, w, h, r, color);
        return;
    }
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);

    for py in y0..y1 {
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            if point_in_rounded_rect(r, rad, px, py) {
                let o = row + (px as usize) * 4;
                blend_pixel(&mut buf[o..o + 4], color);
            }
        }
    }
}

fn blend_rounded_vertical_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    top: [u8; 4],
    bottom: [u8; 4],
) {
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let span = (r.h - 1).max(1) as usize;

    for py in y0..y1 {
        let t = (((py - r.y).max(0) as usize) * 255 / span).min(255);
        let c = [
            lerp_u8(top[0], bottom[0], t),
            lerp_u8(top[1], bottom[1], t),
            lerp_u8(top[2], bottom[2], t),
            lerp_u8(top[3], bottom[3], t),
        ];
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            if point_in_rounded_rect(r, rad, px, py) {
                let o = row + (px as usize) * 4;
                blend_pixel(&mut buf[o..o + 4], c);
            }
        }
    }
}

fn stroke_rounded_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    thickness: i32,
    color: [u8; 4],
) {
    let t = thickness.max(1);
    if radius <= 0 {
        stroke_rect(buf, w, h, r, t, color);
        return;
    }
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let inner = PxRect {
        x: r.x + t,
        y: r.y + t,
        w: (r.w - t * 2).max(0),
        h: (r.h - t * 2).max(0),
    };
    let inner_rad = (rad - t).max(0).min(inner.w / 2).min(inner.h / 2);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);

    for py in y0..y1 {
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            if point_in_rounded_rect(r, rad, px, py)
                && !point_in_rounded_rect(inner, inner_rad, px, py)
            {
                let o = row + (px as usize) * 4;
                blend_pixel(&mut buf[o..o + 4], color);
            }
        }
    }
}

fn draw_soft_shadow(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    layers: i32,
) {
    for i in (1..=layers).rev() {
        let alpha = (0x34 / (i as u32 + 1)).min(0x28) as u8;
        let sr = PxRect {
            x: r.x - i + 1,
            y: r.y - i + 2,
            w: r.w + i * 2 - 2,
            h: r.h + i * 2 - 1,
        };
        blend_rounded_rect(buf, w, h, sr, radius + i, [0x00, 0x00, 0x00, alpha]);
    }
}

fn draw_aero_diagonal_sheen(buf: &mut [u8], w: usize, h: usize, r: PxRect, alpha: u8) {
    let x0 = (r.x + 2).max(0);
    let y0 = (r.y + 2).max(0);
    let x1 = (r.x + r.w - 2).min(w as i32);
    let y1 = (r.y + r.h - 2).min(h as i32);
    if x1 <= x0 || y1 <= y0 {
        return;
    }
    let b1 = r.w / 4;
    let b2 = r.w * 2 / 3;
    for py in y0..y1 {
        let ly = py - r.y;
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            let lx = px - r.x;
            let diag = lx + ly;
            if (diag >= b1 && diag <= b1 + 26) || (diag >= b2 && diag <= b2 + 14) {
                let o = row + (px as usize) * 4;
                blend_pixel(&mut buf[o..o + 4], [0xFF, 0xFF, 0xFF, alpha]);
            }
        }
    }
}

fn apply_acrylic_grain(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    radius: i32,
    amplitude: i16,
) {
    let rad = radius.min(r.w / 2).min(r.h / 2).max(0);
    let x0 = r.x.max(0);
    let y0 = r.y.max(0);
    let x1 = (r.x + r.w).min(w as i32);
    let y1 = (r.y + r.h).min(h as i32);
    let span = (amplitude * 2 + 1).max(1) as u32;
    for py in y0..y1 {
        let row = (py as usize) * w * 4;
        for px in x0..x1 {
            if rad > 0 && !point_in_rounded_rect(r, rad, px, py) {
                continue;
            }
            let hash = (px as u32).wrapping_mul(374_761_393)
                ^ (py as u32).wrapping_mul(668_265_263);
            let mixed = (hash ^ (hash >> 13)).wrapping_mul(1_274_126_177);
            let delta = ((mixed >> 24) % span) as i16 - amplitude;
            let o = row + (px as usize) * 4;
            buf[o] = (buf[o] as i16 + delta).clamp(0, 255) as u8;
            buf[o + 1] = (buf[o + 1] as i16 + delta).clamp(0, 255) as u8;
            buf[o + 2] = (buf[o + 2] as i16 + delta).clamp(0, 255) as u8;
        }
    }
}

fn draw_aero_glow_text(
    buf: &mut [u8],
    w: usize,
    x: i32,
    y: i32,
    text: &str,
    fg: [u8; 4],
    style: TextStyle,
    max_x: i32,
) {
    let halo = [0xFF, 0xFF, 0xFF, 0xA8];
    for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
        draw_text_rgba32(buf, w, x + dx, y + dy, text, halo, style, max_x);
    }
    draw_text_rgba32(buf, w, x, y, text, fg, style, max_x);
}

fn draw_win7_caption_buttons(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
    // Minimize (18x14), Maximize (18x14), Red Close (26x14).
    let min_r = PxRect { x, y, w: 18, h: 14 };
    let max_r = PxRect {
        x: x + 19,
        y,
        w: 18,
        h: 14,
    };
    let cls_r = PxRect {
        x: x + 38,
        y,
        w: 26,
        h: 14,
    };

    blend_rounded_vertical_gradient(
        buf,
        w,
        h,
        min_r,
        2,
        [0xE4, 0xF2, 0xFC, 0xB8],
        [0x98, 0xBC, 0xDC, 0xB0],
    );
    stroke_rect(buf, w, h, min_r, 1, [0x3C, 0x5E, 0x80, 0xCC]);
    fill_rect_solid(
        buf,
        w,
        h,
        PxRect {
            x: min_r.x + 5,
            y: min_r.y + 9,
            w: 8,
            h: 2,
        },
        [0xFF, 0xFF, 0xFF, 0xFF],
    );

    blend_rounded_vertical_gradient(
        buf,
        w,
        h,
        max_r,
        2,
        [0xE4, 0xF2, 0xFC, 0xB8],
        [0x98, 0xBC, 0xDC, 0xB0],
    );
    stroke_rect(buf, w, h, max_r, 1, [0x3C, 0x5E, 0x80, 0xCC]);
    stroke_rect(
        buf,
        w,
        h,
        PxRect {
            x: max_r.x + 5,
            y: max_r.y + 3,
            w: 8,
            h: 7,
        },
        1,
        [0xFF, 0xFF, 0xFF, 0xFF],
    );

    blend_rounded_vertical_gradient(
        buf,
        w,
        h,
        cls_r,
        2,
        [0xE8, 0x7A, 0x6C, 0xE8],
        [0xB8, 0x26, 0x1A, 0xEC],
    );
    stroke_rect(buf, w, h, cls_r, 1, [0x58, 0x1C, 0x18, 0xDC]);
    draw_close_x_glyph(buf, w, h, cls_r, [0xFF, 0xFF, 0xFF, 0xFF]);
}

fn draw_close_x_glyph(buf: &mut [u8], w: usize, h: usize, r: PxRect, color: [u8; 4]) {
    let half = ((r.w.min(r.h)) / 4).clamp(2, 5);
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    draw_line_1px(buf, w, h, cx - half, cy - half, cx + half, cy + half, color);
    draw_line_1px(buf, w, h, cx + half, cy - half, cx - half, cy + half, color);
}

fn draw_line_1px(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    color: [u8; 4],
) {
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let mut cx = x0;
    let mut cy = y0;
    loop {
        if cx >= 0 && cy >= 0 && (cx as usize) < w && (cy as usize) < h {
            let o = (cy as usize * w + cx as usize) * 4;
            blend_pixel(&mut buf[o..o + 4], color);
        }
        if cx == x1 && cy == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            cx += sx;
        }
        if e2 <= dx {
            err += dx;
            cy += sy;
        }
    }
}

/// Renders authentic miniature Windows application icons (works at both 16x16 and 32x32).
fn draw_authentic_app_icon(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    item: &SwitcherWindowItem,
) {
    if r.w < 10 || r.h < 10 {
        fill_rect_solid(buf, w, h, r, item.icon_color);
        return;
    }

    if item.is_show_desktop || item.icon_glyph == 'D' {
        // Desktop monitor with blue wallpaper and bottom taskbar strip.
        let screen = PxRect {
            x: r.x + 1,
            y: r.y + 2,
            w: r.w - 2,
            h: r.h - 5,
        };
        fill_vertical_gradient(
            buf,
            w,
            h,
            screen,
            [0x28, 0x7E, 0xD4, 0xFF],
            [0x14, 0x4A, 0x8E, 0xFF],
        );
        fill_rect_solid(
            buf,
            w,
            h,
            PxRect {
                x: screen.x + 1,
                y: screen.y + screen.h - 4,
                w: screen.w - 2,
                h: 3,
            },
            [0xE6, 0xEE, 0xF8, 0xFF],
        );
        stroke_rect(buf, w, h, screen, 1, [0x1C, 0x2E, 0x44, 0xFF]);
        let stand_w = (r.w / 3).max(4);
        fill_rect_solid(
            buf,
            w,
            h,
            PxRect {
                x: r.x + (r.w - stand_w) / 2,
                y: screen.y + screen.h,
                w: stand_w,
                h: 3,
            },
            [0x60, 0x6C, 0x7A, 0xFF],
        );
        return;
    }

    match item.icon_glyph {
        'E' => {
            // File Explorer manila folder with tab, front flap, and crisp 1px outline.
            let tab = PxRect {
                x: r.x + 2,
                y: r.y + 3,
                w: (r.w * 42 / 100).max(5),
                h: (r.h / 5).max(3),
            };
            let body = PxRect {
                x: r.x + 1,
                y: tab.y + tab.h - 1,
                w: r.w - 2,
                h: r.h - (tab.y - r.y) - tab.h - 1,
            };
            fill_rect_solid(buf, w, h, tab, [0xDC, 0xA6, 0x26, 0xFF]);
            stroke_rect(buf, w, h, tab, 1, [0x94, 0x68, 0x12, 0xFF]);
            fill_vertical_gradient(
                buf,
                w,
                h,
                body,
                [0xFB, 0xDC, 0x6C, 0xFF],
                [0xE0, 0xA8, 0x28, 0xFF],
            );
            stroke_rect(buf, w, h, body, 1, [0x94, 0x68, 0x12, 0xFF]);
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: body.x + 1,
                    y: body.y + 1,
                    w: (body.w - 2).max(0),
                    h: 1,
                },
                [0xFF, 0xF4, 0xB8, 0xFF],
            );
        }
        'N' => {
            // Notepad: white lined sheet with blue binding strip at top.
            let page = PxRect {
                x: r.x + 2,
                y: r.y + 1,
                w: r.w - 4,
                h: r.h - 2,
            };
            fill_rect_solid(buf, w, h, page, [0xFF, 0xFF, 0xFF, 0xFF]);
            let head_h = (page.h / 4).max(3);
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: page.x,
                    y: page.y,
                    w: page.w,
                    h: head_h,
                },
                [0x2B, 0x7A, 0xC2, 0xFF],
            );
            let mut ly = page.y + head_h + 3;
            while ly < page.y + page.h - 2 {
                fill_rect_solid(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: page.x + 2,
                        y: ly,
                        w: (page.w - 4).max(0),
                        h: 1,
                    },
                    [0xA4, 0xC0, 0xDC, 0xFF],
                );
                ly += 3;
            }
            stroke_rect(buf, w, h, page, 1, [0x48, 0x60, 0x78, 0xFF]);
        }
        '>' => {
            // Command Prompt: dark terminal window with blue titlebar and crisp prompt.
            let win_r = PxRect {
                x: r.x + 1,
                y: r.y + 2,
                w: r.w - 2,
                h: r.h - 4,
            };
            fill_rect_solid(buf, w, h, win_r, [0x0E, 0x10, 0x14, 0xFF]);
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: win_r.x + 1,
                    y: win_r.y + 1,
                    w: win_r.w - 2,
                    h: (win_r.h / 4).max(3),
                },
                [0x2B, 0x5C, 0x98, 0xFF],
            );
            stroke_rect(buf, w, h, win_r, 1, [0x78, 0x84, 0x96, 0xFF]);
            let px = win_r.x + 3;
            let py = win_r.y + (win_r.h / 2);
            draw_line_1px(buf, w, h, px, py - 2, px + 2, py, [0xE6, 0xF0, 0xFA, 0xFF]);
            draw_line_1px(buf, w, h, px + 2, py, px, py + 2, [0xE6, 0xF0, 0xFA, 0xFF]);
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: px + 4,
                    y: py + 2,
                    w: 4.min((win_r.w - 8).max(2)),
                    h: 1,
                },
                [0xE6, 0xF0, 0xFA, 0xFF],
            );
        }
        'W' => {
            // Browser globe with latitude/longitude bands and highlight.
            let rad = (r.w.min(r.h) / 2 - 1).max(4);
            let gr = PxRect {
                x: r.x + 1,
                y: r.y + 1,
                w: r.w - 2,
                h: r.h - 2,
            };
            blend_rounded_vertical_gradient(
                buf,
                w,
                h,
                gr,
                rad,
                [0x46, 0xA6, 0xF8, 0xFF],
                [0x12, 0x52, 0xB8, 0xFF],
            );
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: gr.x + 2,
                    y: gr.y + gr.h / 2,
                    w: gr.w - 4,
                    h: 1,
                },
                [0xB8, 0xE2, 0xFF, 0xFF],
            );
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: gr.x + gr.w / 2,
                    y: gr.y + 2,
                    w: 1,
                    h: gr.h - 4,
                },
                [0xB8, 0xE2, 0xFF, 0xFF],
            );
            stroke_rounded_rect(buf, w, h, gr, rad, 1, [0x0E, 0x38, 0x7A, 0xFF]);
        }
        '=' => {
            // Calculator chassis with LCD display and miniature button grid.
            let cr = PxRect {
                x: r.x + 2,
                y: r.y + 1,
                w: r.w - 4,
                h: r.h - 2,
            };
            fill_vertical_gradient(
                buf,
                w,
                h,
                cr,
                [0x6A, 0x74, 0x84, 0xFF],
                [0x3E, 0x46, 0x54, 0xFF],
            );
            stroke_rect(buf, w, h, cr, 1, [0x22, 0x28, 0x32, 0xFF]);
            let lcd_h = (cr.h / 4).max(3);
            fill_rect_solid(
                buf,
                w,
                h,
                PxRect {
                    x: cr.x + 2,
                    y: cr.y + 2,
                    w: cr.w - 4,
                    h: lcd_h,
                },
                [0xD2, 0xEC, 0xD6, 0xFF],
            );
            let mut by = cr.y + lcd_h + 4;
            while by + 2 < cr.y + cr.h - 1 {
                let mut bx = cr.x + 2;
                while bx + 2 < cr.x + cr.w - 1 {
                    fill_rect_solid(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: bx,
                            y: by,
                            w: 2,
                            h: 2,
                        },
                        [0xEC, 0xF0, 0xF6, 0xFF],
                    );
                    bx += 4;
                }
                by += 4;
            }
        }
        'T' => {
            // Task Manager: dark green waveform monitor icon.
            let mr = PxRect {
                x: r.x + 1,
                y: r.y + 2,
                w: r.w - 2,
                h: r.h - 4,
            };
            fill_rect_solid(buf, w, h, mr, [0x0C, 0x26, 0x16, 0xFF]);
            stroke_rect(buf, w, h, mr, 1, [0x58, 0x72, 0x62, 0xFF]);
            let mid = mr.y + mr.h / 2;
            draw_line_1px(buf, w, h, mr.x + 2, mid + 2, mr.x + mr.w / 3, mid - 2, [0x38, 0xE6, 0x68, 0xFF]);
            draw_line_1px(buf, w, h, mr.x + mr.w / 3, mid - 2, mr.x + mr.w * 2 / 3, mid + 1, [0x38, 0xE6, 0x68, 0xFF]);
            draw_line_1px(buf, w, h, mr.x + mr.w * 2 / 3, mid + 1, mr.x + mr.w - 3, mid - 3, [0x38, 0xE6, 0x68, 0xFF]);
        }
        _ => {
            // Custom app window badge with mini titlebar and centered glyph.
            fill_vertical_gradient(
                buf,
                w,
                h,
                r,
                item.icon_color,
                [
                    item.icon_color[0].saturating_sub(28),
                    item.icon_color[1].saturating_sub(28),
                    item.icon_color[2].saturating_sub(28),
                    0xFF,
                ],
            );
            stroke_rect(buf, w, h, r, 1, [0x20, 0x24, 0x2C, 0xCC]);
            let glyph = item.icon_glyph.to_string();
            let style = TextStyle::bold(if r.h >= 24 { 12.0 } else { 9.5 });
            let gw = measure_text_px(&glyph, style);
            let gx = r.x + (r.w - gw) / 2;
            let gy = r.y + (r.h - (style.size_px as i32)) / 2;
            draw_text_rgba32(
                buf,
                w,
                gx,
                gy,
                &glyph,
                [0xFF, 0xFF, 0xFF, 0xFF],
                style,
                r.x + r.w - 1,
            );
        }
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, thickness: i32, color: [u8; 4]) {
    let t = thickness.max(1);
    blend_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: t,
        },
        color,
    );
    blend_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - t,
            w: r.w,
            h: t,
        },
        color,
    );
    blend_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + t,
            w: t,
            h: (r.h - t * 2).max(0),
        },
        color,
    );
    blend_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x + r.w - t,
            y: r.y + t,
            w: t,
            h: (r.h - t * 2).max(0),
        },
        color,
    );
}

fn draw_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, raised: bool) {
    let (hi, lo) = if raised {
        ([0xFF, 0xFF, 0xFF, 0xFF], [0x80, 0x80, 0x80, 0xFF])
    } else {
        ([0x80, 0x80, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
    };
    fill_rect_solid(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: 1,
        },
        hi,
    );
    fill_rect_solid(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y,
            w: 1,
            h: r.h,
        },
        hi,
    );
    fill_rect_solid(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        lo,
    );
    fill_rect_solid(
        buf,
        w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        lo,
    );
}

/// Authentic Windows 95/98/2000 2px 3D dialog/sunken bevel (`EDGE_RAISED` / `EDGE_SUNKEN`).
fn draw_classic_bevel_2px(buf: &mut [u8], w: usize, h: usize, r: PxRect, raised: bool) {
    let (outer_hi, outer_lo, inner_hi, inner_lo) = if raised {
        (
            [0xDF, 0xDF, 0xDF, 0xFF],
            [0x00, 0x00, 0x00, 0xFF],
            [0xFF, 0xFF, 0xFF, 0xFF],
            [0x80, 0x80, 0x80, 0xFF],
        )
    } else {
        (
            [0x80, 0x80, 0x80, 0xFF],
            [0xFF, 0xFF, 0xFF, 0xFF],
            [0x40, 0x40, 0x40, 0xFF],
            [0xDF, 0xDF, 0xDF, 0xFF],
        )
    };

    // Outer 1px ring.
    fill_rect_solid(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, outer_hi);
    fill_rect_solid(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, outer_hi);
    fill_rect_solid(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, outer_lo);
    fill_rect_solid(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, outer_lo);

    // Inner 1px ring.
    if r.w > 2 && r.h > 2 {
        let ir = PxRect {
            x: r.x + 1,
            y: r.y + 1,
            w: r.w - 2,
            h: r.h - 2,
        };
        fill_rect_solid(buf, w, h, PxRect { x: ir.x, y: ir.y, w: ir.w, h: 1 }, inner_hi);
        fill_rect_solid(buf, w, h, PxRect { x: ir.x, y: ir.y, w: 1, h: ir.h }, inner_hi);
        fill_rect_solid(buf, w, h, PxRect { x: ir.x, y: ir.y + ir.h - 1, w: ir.w, h: 1 }, inner_lo);
        fill_rect_solid(buf, w, h, PxRect { x: ir.x + ir.w - 1, y: ir.y, w: 1, h: ir.h }, inner_lo);
    }
}

// ---------------------------------------------------------------------------
// Comprehensive unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dialog_specs_and_menu_trees_are_authentic() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 5);
        assert_eq!(ALL_MENU_TREES.len(), 3);
        assert_eq!(ACCEL_TABLE.len(), 17);

        let total_controls: usize = ALL_DIALOG_SPECS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 42);

        for spec in ALL_DIALOG_SPECS {
            let tree = RecompDialogTree::from_spec(spec, 0x9000, DialogBaseUnits::SEGOE_UI_9);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
        }

        // Verify Move To popup submenu inside card context menu.
        let move_to = MENU_WINDOW_CARD_CONTEXT
            .iter()
            .find(|m| m.flags == MF_POPUP && m.text.contains("Move to"))
            .expect("Move to submenu must exist");
        assert_eq!(move_to.children.len(), 5);
        assert_eq!(lookup_string(102), Some("Task View"));
    }

    #[test]
    fn test_edition_capabilities_and_theme_mapping() {
        assert!(SwitcherEdition::Win95.uses_icon_box());
        assert!(SwitcherEdition::WinXp.uses_icon_box());
        assert!(!SwitcherEdition::Win7.uses_icon_box());
        assert!(SwitcherEdition::Win7.supports_aero_peek());
        assert!(!SwitcherEdition::Win10.supports_aero_peek());
        assert!(SwitcherEdition::Win10.supports_task_view());
        assert!(SwitcherEdition::Win11.supports_task_view());
        assert!(SwitcherEdition::Win11.supports_snap_groups());
        assert!(!SwitcherEdition::Win10.supports_snap_groups());

        assert_eq!(SwitcherEdition::Win95.window_class(), "#32771");
        assert_eq!(SwitcherEdition::Win7.window_class(), "TaskSwitcherWnd");
        assert_eq!(SwitcherEdition::Win10.window_class(), "MultitaskingViewFrame");
        assert_eq!(
            SwitcherEdition::Win11.window_class(),
            "XamlExplorerHostIslandWindow"
        );
    }

    #[test]
    fn test_alt_tab_mru_cycle_and_commit() {
        let mut sw = TaskSwitcherRecomp::new(SwitcherEdition::WinXp);
        assert_eq!(sw.mode, SwitcherMode::Closed);

        // First Alt+Tab opens switcher and highlights 2nd MRU window (Notepad, 0x1002).
        let opened = sw.begin_or_step_alt_tab(false);
        assert_eq!(opened, SwitcherAction::Opened(SwitcherMode::AltTab));
        assert_eq!(sw.selected_index, 1);
        assert_eq!(sw.selected_item().unwrap().hwnd, 0x1002);

        // Stepping forward selects Command Prompt (0x1003).
        let stepped = sw.begin_or_step_alt_tab(false);
        assert_eq!(stepped, SwitcherAction::SelectionChanged(0x1003));
        assert_eq!(sw.selected_index, 2);

        // Releasing Alt commits 0x1003 and promotes it to MRU index 0.
        let committed = sw.release_alt();
        assert_eq!(committed, SwitcherAction::ActivateWindow(0x1003));
        assert_eq!(sw.mode, SwitcherMode::Closed);
        assert_eq!(sw.active_hwnd, Some(0x1003));
        assert_eq!(sw.visible_items()[0].hwnd, 0x1003);
    }

    #[test]
    fn test_sticky_alt_tab_stays_open_on_alt_release() {
        let mut sw = TaskSwitcherRecomp::new(SwitcherEdition::Win10);
        let action = sw.begin_sticky_alt_tab();
        assert_eq!(action, SwitcherAction::Opened(SwitcherMode::AltTab));
        assert!(sw.sticky);

        // Releasing Alt does not close sticky switcher.
        assert_eq!(sw.release_alt(), SwitcherAction::None);
        assert_eq!(sw.mode, SwitcherMode::AltTab);

        // Escape dismisses without changing active window.
        assert_eq!(sw.dismiss(), SwitcherAction::Dismissed);
        assert_eq!(sw.mode, SwitcherMode::Closed);
    }

    #[test]
    fn test_win7_aero_peek_and_flip_3d_transitions() {
        let mut sw = TaskSwitcherRecomp::new(SwitcherEdition::Win7);
        assert!(sw.aero_peek.enabled);

        sw.begin_or_step_alt_tab(false);
        assert!(sw.aero_peek.active);
        assert_eq!(sw.aero_peek.peeked_hwnd, Some(0x1002));

        // Win7 includes trailing Show Desktop tile in Alt+Tab.
        let items = sw.visible_items();
        assert!(items.last().unwrap().is_show_desktop);

        // Win+Tab on Win7 launches Flip 3D.
        let flip = sw.toggle_task_view();
        assert_eq!(flip, SwitcherAction::Opened(SwitcherMode::Flip3D));
        assert_eq!(sw.mode, SwitcherMode::Flip3D);
        assert!(sw.aero_peek.active);

        // Toggling Win+Tab again dismisses Flip 3D.
        assert_eq!(sw.toggle_task_view(), SwitcherAction::Dismissed);
        assert!(!sw.aero_peek.active);
    }

    #[test]
    fn test_win11_task_view_virtual_desktop_lifecycle() {
        let mut sw = TaskSwitcherRecomp::new(SwitcherEdition::Win11);
        assert_eq!(sw.desktops.len(), 2);
        assert_eq!(sw.active_desktop_id, 1);

        // Win+Tab opens Task View.
        assert_eq!(
            sw.toggle_task_view(),
            SwitcherAction::Opened(SwitcherMode::TaskView)
        );

        // Create a 3rd desktop and rename it.
        assert_eq!(sw.new_desktop(), SwitcherAction::CreatedDesktop(3));
        assert_eq!(sw.desktops.len(), 3);
        assert_eq!(sw.active_desktop_id, 3);
        assert_eq!(
            sw.rename_desktop(3, "Gaming"),
            SwitcherAction::RenamedDesktop(3, "Gaming".to_string())
        );

        // Move Notepad (0x1002) onto Desktop 3 and verify visibility.
        assert_eq!(
            sw.move_window_to_desktop(0x1002, 3),
            SwitcherAction::MovedWindowToDesktop {
                hwnd: 0x1002,
                desktop_id: 3,
            }
        );
        assert_eq!(sw.visible_items().len(), 1);
        assert_eq!(sw.visible_items()[0].hwnd, 0x1002);

        // Reorder Desktop 3 left, then close it and verify 0x1002 migrates cleanly.
        assert!(sw.reorder_desktop(3, -1));
        assert_eq!(sw.close_desktop(3), SwitcherAction::ClosedDesktop(3));
        assert_eq!(sw.desktops.len(), 2);
        assert!(sw.windows.iter().any(|w| w.hwnd == 0x1002));
    }

    #[test]
    fn test_pin_window_all_desktops_and_close_window() {
        let mut sw = TaskSwitcherRecomp::new(SwitcherEdition::Win11);
        sw.toggle_task_view();
        assert!(sw.toggle_pin_window_all_desktops(0x1001));

        // Switch to Desktop 2: 0x1001 must remain visible alongside 0x1006.
        sw.switch_desktop(2);
        let hwnds: Vec<u32> = sw.visible_items().iter().map(|w| w.hwnd).collect();
        assert!(hwnds.contains(&0x1001));
        assert!(hwnds.contains(&0x1006));

        // Close 0x1006.
        assert_eq!(sw.close_window(0x1006), SwitcherAction::ClosedWindow(0x1006));
        assert!(!sw.windows.iter().any(|w| w.hwnd == 0x1006));
    }

    #[test]
    fn test_keyboard_dispatch_and_grid_navigation() {
        let mut sw = TaskSwitcherRecomp::new(SwitcherEdition::Win10);

        // Alt+Tab via keyboard opens switcher.
        assert_eq!(
            sw.handle_key_down(VK_TAB, false, false, true, false),
            SwitcherAction::Opened(SwitcherMode::AltTab)
        );
        // End jumps to last item, Home jumps back to index 0.
        sw.handle_key_down(VK_END, false, false, false, false);
        assert_eq!(sw.selected_index, sw.visible_items().len() - 1);
        sw.handle_key_down(VK_HOME, false, false, false, false);
        assert_eq!(sw.selected_index, 0);

        // Right arrow moves to index 1, Enter commits.
        sw.handle_key_down(VK_RIGHT, false, false, false, false);
        assert_eq!(sw.selected_index, 1);
        let expected_hwnd = sw.selected_item().unwrap().hwnd;
        assert_eq!(
            sw.handle_key_down(VK_RETURN, false, false, false, false),
            SwitcherAction::ActivateWindow(expected_hwnd)
        );

        // Ctrl+Win+Right switches to Desktop 2 even while closed.
        assert_eq!(
            sw.handle_key_down(VK_RIGHT, false, true, false, true),
            SwitcherAction::SwitchedDesktop(2)
        );
    }

    #[test]
    fn test_layout_geometry_and_hit_testing_across_modes() {
        // 1. Classic icon box layout fits within narrow and wide viewports.
        let mut classic = TaskSwitcherRecomp::new(SwitcherEdition::Win95);
        classic.begin_sticky_alt_tab();
        for (vw, vh) in [(480u32, 320u32), (1024u32, 768u32)] {
            let layout = classic.compute_layout(vw, vh);
            assert!(layout.container_rect.x >= 0 && layout.container_rect.y >= 0);
            assert!(layout.container_rect.x + layout.container_rect.w <= vw as i32);
            assert!(layout.container_rect.y + layout.container_rect.h <= vh as i32);
            assert_eq!(layout.tiles.len(), classic.visible_items().len());

            // Hit-testing center of tile 0 returns WindowTile(0).
            let t0 = layout.tiles[0].rect;
            assert_eq!(
                classic.hit_test(t0.x + t0.w / 2, t0.y + t0.h / 2, vw, vh),
                SwitcherHitTarget::WindowTile(0)
            );
            // Clicking outside container returns BackdropOutside.
            assert_eq!(classic.hit_test(2, 2, vw, vh), SwitcherHitTarget::BackdropOutside);
        }

        // 2. Win11 Task View hit-testing for card close button, desktop tile, and + New desktop.
        let mut modern = TaskSwitcherRecomp::new(SwitcherEdition::Win11);
        modern.toggle_task_view();
        let tv = modern.compute_layout(1024, 720);
        assert!(tv.desktop_strip_rect.is_some());
        assert_eq!(tv.desktop_tiles.len(), 2);

        let close_r = tv.tiles[0].close_rect.expect("Win11 card has close button");
        assert_eq!(
            modern.hit_test(close_r.x + 4, close_r.y + 4, 1024, 720),
            SwitcherHitTarget::WindowCloseButton(0)
        );

        let new_btn = tv.new_desktop_btn_rect.expect("+ New desktop button rect");
        assert_eq!(
            modern.hit_test(new_btn.x + 10, new_btn.y + 10, 1024, 720),
            SwitcherHitTarget::NewDesktopButton
        );
        assert_eq!(
            modern.handle_mouse_down(new_btn.x + 10, new_btn.y + 10, 1024, 720),
            SwitcherAction::CreatedDesktop(3)
        );
    }

    #[test]
    fn test_settings_modal_dialog_interaction() {
        let mut sw = TaskSwitcherRecomp::new(SwitcherEdition::Win11);
        assert_eq!(
            sw.open_settings(),
            SwitcherAction::Opened(SwitcherMode::SettingsModal)
        );
        assert_eq!(
            sw.settings_tree.get_dlg_item_text(IDC_SET_EDITION_COMBO),
            Some("Windows 11")
        );

        // Cycle edition via WM_COMMAND and verify dialog tree updates.
        sw.dispatch_command(IDC_SET_EDITION_COMBO);
        assert_eq!(sw.edition, SwitcherEdition::Win95);
        assert_eq!(
            sw.settings_tree.get_dlg_item_text(IDC_SET_EDITION_COMBO),
            Some("Windows 95")
        );

        // Apply and close with IDOK.
        assert_eq!(sw.dispatch_command(IDOK), SwitcherAction::SettingsApplied);
        assert_eq!(sw.mode, SwitcherMode::Closed);
    }

    #[test]
    fn test_rgba32_rendering_all_editions_and_modes() {
        // Render every edition in Alt+Tab mode and verify non-blank, distinct frames.
        let mut frames = Vec::new();
        for edition in SwitcherEdition::ALL {
            let mut sw = TaskSwitcherRecomp::new(edition);
            sw.begin_sticky_alt_tab();
            let buf = sw.render_rgba32(640, 420);
            assert_eq!(buf.len(), 640 * 420 * 4);
            assert!(buf.chunks_exact(4).all(|px| px[3] == 0xFF));
            frames.push((edition, buf));
        }

        // Win95 classic icon box must differ visually from Win7 Aero and Win11 Acrylic.
        assert_ne!(frames[0].1, frames[4].1);
        assert_ne!(frames[4].1, frames[7].1);

        // Render Win7 Flip 3D, Win11 Task View, and Settings modal without panics.
        let mut win7 = TaskSwitcherRecomp::new(SwitcherEdition::Win7);
        win7.toggle_task_view();
        let flip_buf = win7.render_rgba32(640, 420);
        assert_eq!(flip_buf.len(), 640 * 420 * 4);

        let mut win11 = TaskSwitcherRecomp::new(SwitcherEdition::Win11);
        win11.toggle_task_view();
        let tv_buf = win11.render_rgba32(800, 520);
        assert_eq!(tv_buf.len(), 800 * 520 * 4);

        win11.open_settings();
        let modal_buf = win11.render_rgba32(640, 420);
        assert_eq!(modal_buf.len(), 640 * 420 * 4);
        assert_ne!(modal_buf, frames[7].1);
    }

    fn px_at(buf: &[u8], w: usize, x: i32, y: i32) -> [u8; 4] {
        let o = (y as usize * w + x as usize) * 4;
        [buf[o], buf[o + 1], buf[o + 2], buf[o + 3]]
    }

    #[test]
    fn test_classic_icon_box_bevels_xp_luna_and_authentic_icons() {
        // Win95: 2px raised 3D dialog border + classic #C0C0C0 face + non-flat 32x32 app icons.
        let mut w95 = TaskSwitcherRecomp::new(SwitcherEdition::Win95);
        w95.begin_sticky_alt_tab();
        let layout95 = w95.compute_layout(640, 420);
        let buf95 = w95.render_rgba32(640, 420);
        let cr = layout95.container_rect;

        assert_eq!(px_at(&buf95, 640, cr.x, cr.y), [0xDF, 0xDF, 0xDF, 0xFF]);
        assert_eq!(px_at(&buf95, 640, cr.x + 1, cr.y + 1), [0xFF, 0xFF, 0xFF, 0xFF]);
        assert_eq!(
            px_at(&buf95, 640, cr.x + cr.w - 1, cr.y + cr.h - 1),
            [0x00, 0x00, 0x00, 0xFF]
        );
        assert_eq!(
            px_at(&buf95, 640, cr.x + cr.w - 2, cr.y + cr.h - 2),
            [0x80, 0x80, 0x80, 0xFF]
        );

        // Every classic 32x32 icon tile must have multiple distinct colors (no flat boxes).
        for tile in &layout95.tiles {
            let ir = tile.preview_rect;
            let mut colors = std::collections::HashSet::new();
            for y in ir.y..(ir.y + ir.h) {
                for x in ir.x..(ir.x + ir.w) {
                    colors.insert(px_at(&buf95, 640, x, y));
                }
            }
            assert!(
                colors.len() >= 3,
                "classic icon tile {} should not be a flat box (found {} colors)",
                tile.visible_index,
                colors.len()
            );
        }

        // WinXP Luna: #003C74 outer rim, #6A97CC mid rim, #FFFFFF inner highlight.
        let mut xp = TaskSwitcherRecomp::new(SwitcherEdition::WinXp);
        xp.begin_sticky_alt_tab();
        let layout_xp = xp.compute_layout(640, 420);
        let buf_xp = xp.render_rgba32(640, 420);
        let xcr = layout_xp.container_rect;
        assert_eq!(px_at(&buf_xp, 640, xcr.x, xcr.y), [0x00, 0x3C, 0x74, 0xFF]);
        assert_eq!(
            px_at(&buf_xp, 640, xcr.x + 1, xcr.y + 1),
            [0x6A, 0x97, 0xCC, 0xFF]
        );
        assert_eq!(
            px_at(&buf_xp, 640, xcr.x + 2, xcr.y + 2),
            [0xFF, 0xFF, 0xFF, 0xFF]
        );
        assert_ne!(buf95, buf_xp);
    }

    #[test]
    fn test_win7_aero_peek_glass_sheets_live_window_and_show_desktop() {
        let mut sw = TaskSwitcherRecomp::new(SwitcherEdition::Win7);
        sw.begin_sticky_alt_tab();
        assert!(sw.aero_peek.active);
        let peek_on = sw.render_rgba32(720, 460);

        // Disabling Aero Peek removes glass sheets and live peeked window from backdrop.
        sw.dispatch_command(IDM_TOGGLE_AERO_PEEK);
        assert!(!sw.aero_peek.active);
        let peek_off = sw.render_rgba32(720, 460);
        assert_ne!(peek_on, peek_off);

        // Re-enable Aero Peek and jump to the trailing Show Desktop tile:
        // peeked_hwnd becomes None so all windows render as glass sheets.
        sw.dispatch_command(IDM_TOGGLE_AERO_PEEK);
        sw.dispatch_command(IDM_NAV_END);
        assert!(sw.aero_peek.active);
        assert_eq!(sw.aero_peek.peeked_hwnd, None);
        let peek_desktop = sw.render_rgba32(720, 460);
        assert_ne!(peek_on, peek_desktop);
        assert!(peek_desktop.chunks_exact(4).all(|px| px[3] == 0xFF));
    }

    #[test]
    fn test_modern_acrylic_win81_win10_win11_snap_badge_and_close_hover() {
        let mut w81 = TaskSwitcherRecomp::new(SwitcherEdition::Win81);
        w81.begin_sticky_alt_tab();
        let buf81 = w81.render_rgba32(720, 460);

        let mut w10 = TaskSwitcherRecomp::new(SwitcherEdition::Win10);
        w10.begin_sticky_alt_tab();
        let buf10 = w10.render_rgba32(720, 460);

        let mut w11 = TaskSwitcherRecomp::new(SwitcherEdition::Win11);
        w11.begin_sticky_alt_tab();
        let buf11_snap = w11.render_rgba32(720, 460);

        assert_ne!(buf81, buf10);
        assert_ne!(buf10, buf11_snap);

        // Toggling Snap Groups off visibly removes the split-pane Snap badge on Win11.
        w11.show_snap_groups = false;
        let buf11_nosnap = w11.render_rgba32(720, 460);
        assert_ne!(buf11_snap, buf11_nosnap);

        // Hovering the selected card's close button renders red (#E81123) highlight.
        let layout = w11.compute_layout(720, 460);
        let close_r = layout.tiles[w11.selected_index]
            .close_rect
            .expect("Win11 selected tile must have close_rect");
        w11.handle_mouse_move(close_r.x + 4, close_r.y + 4, 720, 460);
        assert_eq!(w11.hovered_close_index, Some(w11.selected_index));
        let buf11_hot = w11.render_rgba32(720, 460);
        assert_eq!(
            px_at(&buf11_hot, 720, close_r.x + 2, close_r.y + 2),
            [0xE8, 0x11, 0x23, 0xFF]
        );
    }

    #[test]
    fn test_task_view_virtual_desktop_miniature_previews_and_empty_state() {
        let mut w10 = TaskSwitcherRecomp::new(SwitcherEdition::Win10);
        w10.toggle_task_view();
        let tv10 = w10.render_rgba32(840, 540);

        let mut w11 = TaskSwitcherRecomp::new(SwitcherEdition::Win11);
        w11.toggle_task_view();
        let tv11_d1 = w11.render_rgba32(840, 540);
        assert_ne!(tv10, tv11_d1);

        // Creating and switching to an empty Desktop 3 renders empty state cleanly.
        assert_eq!(w11.new_desktop(), SwitcherAction::CreatedDesktop(3));
        assert!(w11.visible_items().is_empty());
        let tv11_d3 = w11.render_rgba32(840, 540);
        assert_ne!(tv11_d1, tv11_d3);
        assert!(tv11_d3.chunks_exact(4).all(|px| px[3] == 0xFF));
    }

    #[test]
    fn test_settings_modal_and_flip3d_across_editions() {
        let mut w7 = TaskSwitcherRecomp::new(SwitcherEdition::Win7);
        w7.toggle_task_view();
        assert_eq!(w7.mode, SwitcherMode::Flip3D);
        let flip_a = w7.render_rgba32(680, 440);
        w7.step_selection(1);
        let flip_b = w7.render_rgba32(680, 440);
        assert_ne!(flip_a, flip_b);
        assert!(flip_b.chunks_exact(4).all(|px| px[3] == 0xFF));

        let mut modals = Vec::new();
        for ed in [
            SwitcherEdition::Win95,
            SwitcherEdition::WinXp,
            SwitcherEdition::Win7,
            SwitcherEdition::Win11,
        ] {
            let mut sw = TaskSwitcherRecomp::new(ed);
            sw.open_settings();
            let buf = sw.render_rgba32(640, 420);
            assert!(buf.chunks_exact(4).all(|px| px[3] == 0xFF));
            modals.push(buf);
        }
        assert_ne!(modals[0], modals[1]);
        assert_ne!(modals[1], modals[2]);
        assert_ne!(modals[2], modals[3]);
    }
}
