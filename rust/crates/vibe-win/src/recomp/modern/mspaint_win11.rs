#![forbid(unsafe_code)]

//! Reassembled Windows 11 Fluent Paint (`mspaint.exe`, WinUI 3 / XAML Islands, v11.2404).
//!
//! Models the Windows 11 Paint command surface, Mica title and toolbar chrome,
//! multi-layer compositing engine with per-layer visibility and opacity, Dark/Light/System
//! Fluent theme switching, zoom viewport controls, authentic `RecompDialogSpec` templates,
//! `RecompMenuItem` hierarchies, and RGBA32 rendering through `recomp::uxtheme`.

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// PE / MSIX Package Metadata & Window Classes
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "mspaint.exe";
pub const APPX_PACKAGE_FAMILY: &str = "Microsoft.Paint_8wekyb3d8bbwe";
pub const APP_VERSION: &str = "11.2404.1020.0";
pub const MAIN_WND_CLASS: &str = "MSPaintApp";
pub const VIEW_WND_CLASS: &str = "MSPaintView";
pub const XAML_ISLAND_CLASS: &str = "Windows.UI.Composition.DesktopWindowContentBridge";
pub const REGISTRY_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Applets\Paint";

// ---------------------------------------------------------------------------
// Dialog, Menu, and Accelerator Resource IDs
// ---------------------------------------------------------------------------

pub const IDD_IMAGE_PROPERTIES: u32 = 101;
pub const IDD_RESIZE_SKEW: u32 = 102;
pub const IDD_EDIT_COLORS: u32 = 103;
pub const IDD_LAYER_PROPERTIES: u32 = 104;
pub const IDD_SETTINGS: u32 = 105;

pub const IDM_MENU_MAIN: u32 = 200;
pub const IDM_MENU_LAYER_CTX: u32 = 201;
pub const IDM_MENU_CANVAS_CTX: u32 = 202;
pub const IDM_MENU_ZOOM_POPUP: u32 = 203;

pub const IDA_MAIN_ACCEL: u32 = 300;

// ---------------------------------------------------------------------------
// WM_COMMAND Identifiers
// ---------------------------------------------------------------------------

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// File commands
pub const IDM_FILE_NEW: u32 = 40001;
pub const IDM_FILE_OPEN: u32 = 40002;
pub const IDM_FILE_SAVE: u32 = 40003;
pub const IDM_FILE_SAVE_AS_PNG: u32 = 40004;
pub const IDM_FILE_SAVE_AS_JPG: u32 = 40005;
pub const IDM_FILE_SAVE_AS_BMP: u32 = 40006;
pub const IDM_FILE_IMPORT_LAYER: u32 = 40007;
pub const IDM_FILE_PROPERTIES: u32 = 40008;
pub const IDM_FILE_EXIT: u32 = 40009;

// Edit commands
pub const IDM_EDIT_UNDO: u32 = 40101;
pub const IDM_EDIT_REDO: u32 = 40102;
pub const IDM_EDIT_CUT: u32 = 40103;
pub const IDM_EDIT_COPY: u32 = 40104;
pub const IDM_EDIT_PASTE: u32 = 40105;
pub const IDM_EDIT_SELECT_ALL: u32 = 40106;
pub const IDM_EDIT_RESIZE_SKEW: u32 = 40107;
pub const IDM_EDIT_ROTATE_90_CW: u32 = 40108;
pub const IDM_EDIT_ROTATE_90_CCW: u32 = 40109;
pub const IDM_EDIT_FLIP_H: u32 = 40110;
pub const IDM_EDIT_FLIP_V: u32 = 40111;
pub const IDM_EDIT_REMOVE_BG: u32 = 40112;
pub const IDM_EDIT_COLORS: u32 = 40113;

// View commands
pub const IDM_VIEW_ZOOM_IN: u32 = 40201;
pub const IDM_VIEW_ZOOM_OUT: u32 = 40202;
pub const IDM_VIEW_ZOOM_25: u32 = 40203;
pub const IDM_VIEW_ZOOM_50: u32 = 40204;
pub const IDM_VIEW_ZOOM_100: u32 = 40205;
pub const IDM_VIEW_ZOOM_200: u32 = 40206;
pub const IDM_VIEW_ZOOM_400: u32 = 40207;
pub const IDM_VIEW_ZOOM_800: u32 = 40208;
pub const IDM_VIEW_ZOOM_FIT: u32 = 40209;
pub const IDM_VIEW_RULERS: u32 = 40210;
pub const IDM_VIEW_GRIDLINES: u32 = 40211;
pub const IDM_VIEW_STATUS_BAR: u32 = 40212;
pub const IDM_VIEW_LAYERS_PANEL: u32 = 40213;
pub const IDM_VIEW_FULLSCREEN: u32 = 40214;

// Layer commands
pub const IDM_LAYER_ADD: u32 = 40301;
pub const IDM_LAYER_DUPLICATE: u32 = 40302;
pub const IDM_LAYER_DELETE: u32 = 40303;
pub const IDM_LAYER_MERGE_DOWN: u32 = 40304;
pub const IDM_LAYER_FLATTEN: u32 = 40305;
pub const IDM_LAYER_MOVE_UP: u32 = 40306;
pub const IDM_LAYER_MOVE_DOWN: u32 = 40307;
pub const IDM_LAYER_TOGGLE_VISIBILITY: u32 = 40308;
pub const IDM_LAYER_PROPERTIES: u32 = 40309;

// Settings / Theme commands
pub const IDM_SETTINGS_OPEN: u32 = 40401;
pub const IDM_THEME_LIGHT: u32 = 40402;
pub const IDM_THEME_DARK: u32 = 40403;
pub const IDM_THEME_SYSTEM: u32 = 40404;
pub const IDM_ABOUT: u32 = 40405;

// Dialog control IDs
pub const IDC_PROP_UNITS_INCHES: u32 = 1001;
pub const IDC_PROP_UNITS_CM: u32 = 1002;
pub const IDC_PROP_UNITS_PX: u32 = 1003;
pub const IDC_PROP_WIDTH: u32 = 1004;
pub const IDC_PROP_HEIGHT: u32 = 1005;
pub const IDC_PROP_DEFAULT: u32 = 1006;

pub const IDC_RESIZE_BY_PCT: u32 = 1101;
pub const IDC_RESIZE_BY_PX: u32 = 1102;
pub const IDC_RESIZE_H: u32 = 1103;
pub const IDC_RESIZE_V: u32 = 1104;
pub const IDC_RESIZE_ASPECT: u32 = 1105;
pub const IDC_SKEW_H: u32 = 1106;
pub const IDC_SKEW_V: u32 = 1107;

pub const IDC_COLOR_HEX: u32 = 1201;
pub const IDC_COLOR_R: u32 = 1202;
pub const IDC_COLOR_G: u32 = 1203;
pub const IDC_COLOR_B: u32 = 1204;
pub const IDC_COLOR_ALPHA: u32 = 1205;

pub const IDC_LAYER_NAME: u32 = 1301;
pub const IDC_LAYER_OPACITY: u32 = 1302;
pub const IDC_LAYER_VISIBLE: u32 = 1303;
pub const IDC_LAYER_LOCKED: u32 = 1304;

pub const IDC_SETTINGS_THEME_LIGHT: u32 = 1401;
pub const IDC_SETTINGS_THEME_DARK: u32 = 1402;
pub const IDC_SETTINGS_THEME_SYSTEM: u32 = 1403;
pub const IDC_SETTINGS_TRANSPARENT_BG: u32 = 1404;

// Win32 style constants for dialog templates
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;

// Menu flags
const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

// Accelerator flags
const FVIRTKEY: u16 = 0x0001;
const FSHIFT: u16 = 0x0004;
const FCONTROL: u16 = 0x0008;

// ---------------------------------------------------------------------------
// Embedded Win11 Paint Dialog Templates (`RecompDialogSpec`)
// ---------------------------------------------------------------------------

pub const DLG_IMAGE_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "File attributes: 96 DPI, RGBA32",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 196,
        cy: 12,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "BUTTON",
        text: "Units",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 24,
        cx: 196,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_PROP_UNITS_INCHES,
        class_name: "BUTTON",
        text: "&Inches",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 18,
        y: 36,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PROP_UNITS_CM,
        class_name: "BUTTON",
        text: "&Centimeters",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 72,
        y: 36,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PROP_UNITS_PX,
        class_name: "BUTTON",
        text: "&Pixels",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 144,
        y: 36,
        cx: 50,
        cy: 12,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "&Width:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 10,
        y: 64,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PROP_WIDTH,
        class_name: "EDIT",
        text: "640",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 52,
        y: 62,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "&Height:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 108,
        y: 64,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PROP_HEIGHT,
        class_name: "EDIT",
        text: "480",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 150,
        y: 62,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROP_DEFAULT,
        class_name: "BUTTON",
        text: "&Default",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 10,
        y: 88,
        cx: 54,
        cy: 16,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 98,
        y: 88,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 154,
        y: 88,
        cx: 52,
        cy: 16,
    },
];

pub const DLG_IMAGE_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_IMAGE_PROPERTIES,
    title: "Image properties",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 216,
    cy: 112,
    controls: DLG_IMAGE_PROPERTIES_CONTROLS,
};

pub const DLG_RESIZE_SKEW_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "BUTTON",
        text: "Resize",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 196,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_RESIZE_BY_PCT,
        class_name: "BUTTON",
        text: "&Percentage",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 18,
        y: 20,
        cx: 66,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RESIZE_BY_PX,
        class_name: "BUTTON",
        text: "Pi&xels",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 96,
        y: 20,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "&Horizontal:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 18,
        y: 38,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RESIZE_H,
        class_name: "EDIT",
        text: "100",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 68,
        y: 36,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "&Vertical:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 114,
        y: 38,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RESIZE_V,
        class_name: "EDIT",
        text: "100",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 158,
        y: 36,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RESIZE_ASPECT,
        class_name: "BUTTON",
        text: "&Maintain aspect ratio",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 18,
        y: 54,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "BUTTON",
        text: "Skew (Degrees)",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 78,
        cx: 196,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_SKEW_H,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 68,
        y: 92,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SKEW_V,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 158,
        y: 92,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 98,
        y: 120,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 154,
        y: 120,
        cx: 52,
        cy: 16,
    },
];

pub const DLG_RESIZE_SKEW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RESIZE_SKEW,
    title: "Resize and skew",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 216,
    cy: 144,
    controls: DLG_RESIZE_SKEW_CONTROLS,
};

pub const DLG_EDIT_COLORS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "Hex:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COLOR_HEX,
        class_name: "EDIT",
        text: "#000000",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 46,
        y: 10,
        cx: 64,
        cy: 14,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "Red:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 10,
        y: 34,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COLOR_R,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 46,
        y: 32,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "Green:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 96,
        y: 34,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COLOR_G,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 134,
        y: 32,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "Blue:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 10,
        y: 54,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COLOR_B,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 46,
        y: 52,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "Alpha:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 96,
        y: 54,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_COLOR_ALPHA,
        class_name: "EDIT",
        text: "255",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 134,
        y: 52,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 74,
        y: 78,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 128,
        y: 78,
        cx: 48,
        cy: 16,
    },
];

pub const DLG_EDIT_COLORS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EDIT_COLORS,
    title: "Edit colors",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 186,
    cy: 102,
    controls: DLG_EDIT_COLORS_CONTROLS,
};

pub const DLG_LAYER_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "Layer &name:",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LAYER_NAME,
        class_name: "EDIT",
        text: "Layer 1",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 66,
        y: 10,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "STATIC",
        text: "&Opacity (%):",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 10,
        y: 34,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LAYER_OPACITY,
        class_name: "EDIT",
        text: "100",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 66,
        y: 32,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_LAYER_VISIBLE,
        class_name: "BUTTON",
        text: "&Visible",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 54,
        cx: 74,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LAYER_LOCKED,
        class_name: "BUTTON",
        text: "&Lock layer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 92,
        y: 54,
        cx: 74,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 82,
        y: 76,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 136,
        y: 76,
        cx: 50,
        cy: 16,
    },
];

pub const DLG_LAYER_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LAYER_PROPERTIES,
    title: "Layer properties",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 196,
    cy: 100,
    controls: DLG_LAYER_PROPERTIES_CONTROLS,
};

pub const DLG_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 0xFFFF,
        class_name: "BUTTON",
        text: "App theme",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 184,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_SETTINGS_THEME_LIGHT,
        class_name: "BUTTON",
        text: "&Light",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 18,
        y: 22,
        cx: 70,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SETTINGS_THEME_DARK,
        class_name: "BUTTON",
        text: "&Dark",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 18,
        y: 36,
        cx: 70,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SETTINGS_THEME_SYSTEM,
        class_name: "BUTTON",
        text: "&Use system setting",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 18,
        y: 50,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SETTINGS_TRANSPARENT_BG,
        class_name: "BUTTON",
        text: "Start new canvas with &transparent background",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 72,
        cx: 184,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 90,
        y: 92,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 144,
        y: 92,
        cx: 50,
        cy: 16,
    },
];

pub const DLG_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETTINGS,
    title: "Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 204,
    cy: 116,
    controls: DLG_SETTINGS_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_IMAGE_PROPERTIES,
    DLG_RESIZE_SKEW,
    DLG_EDIT_COLORS,
    DLG_LAYER_PROPERTIES,
    DLG_SETTINGS,
];

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Embedded Win11 Paint Menu Hierarchies (`RecompMenuItem`)
// ---------------------------------------------------------------------------

const MENU_SAVE_AS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_SAVE_AS_PNG,
        flags: MF_STRING,
        text: "&PNG picture",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE_AS_JPG,
        flags: MF_STRING,
        text: "&JPEG picture",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE_AS_BMP,
        flags: MF_STRING,
        text: "&BMP picture",
        children: &[],
    },
];

const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_NEW,
        flags: MF_STRING,
        text: "&New\tCtrl+N",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_OPEN,
        flags: MF_STRING,
        text: "&Open\tCtrl+O",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE,
        flags: MF_STRING,
        text: "&Save\tCtrl+S",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Save &as",
        children: MENU_SAVE_AS_ITEMS,
    },
    RecompMenuItem {
        id: IDM_FILE_IMPORT_LAYER,
        flags: MF_STRING,
        text: "&Import to canvas",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PROPERTIES,
        flags: MF_STRING,
        text: "Image &properties\tCtrl+E",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EXIT,
        flags: MF_STRING,
        text: "E&xit",
        children: &[],
    },
];

const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_EDIT_UNDO,
        flags: MF_STRING,
        text: "&Undo\tCtrl+Z",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_REDO,
        flags: MF_STRING,
        text: "&Redo\tCtrl+Y",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_CUT,
        flags: MF_STRING,
        text: "Cu&t\tCtrl+X",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_COPY,
        flags: MF_STRING,
        text: "&Copy\tCtrl+C",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_PASTE,
        flags: MF_STRING,
        text: "&Paste\tCtrl+V",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_SELECT_ALL,
        flags: MF_STRING,
        text: "Select &all\tCtrl+A",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_RESIZE_SKEW,
        flags: MF_STRING,
        text: "&Resize and skew\tCtrl+W",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FLIP_H,
        flags: MF_STRING,
        text: "Flip &horizontal",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FLIP_V,
        flags: MF_STRING,
        text: "Flip &vertical",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_REMOVE_BG,
        flags: MF_STRING,
        text: "Remove &background",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_COLORS,
        flags: MF_STRING,
        text: "Edit c&olors...",
        children: &[],
    },
];

pub const MENU_ZOOM_POPUP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_IN,
        flags: MF_STRING,
        text: "Zoom &in\tCtrl++",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_OUT,
        flags: MF_STRING,
        text: "Zoom &out\tCtrl+-",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_25,
        flags: MF_STRING,
        text: "25%",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_50,
        flags: MF_STRING,
        text: "50%",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_100,
        flags: MF_STRING,
        text: "100%\tCtrl+0",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_200,
        flags: MF_STRING,
        text: "200%",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_400,
        flags: MF_STRING,
        text: "400%",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_800,
        flags: MF_STRING,
        text: "800%",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_FIT,
        flags: MF_STRING,
        text: "&Fit to window",
        children: &[],
    },
];

const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Zoom",
        children: MENU_ZOOM_POPUP,
    },
    RecompMenuItem {
        id: IDM_VIEW_RULERS,
        flags: MF_STRING,
        text: "&Rulers\tCtrl+R",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_GRIDLINES,
        flags: MF_STRING,
        text: "&Gridlines\tCtrl+G",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_STATUS_BAR,
        flags: MF_STRING,
        text: "&Status bar",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_LAYERS_PANEL,
        flags: MF_STRING,
        text: "&Layers\tCtrl+Shift+L",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_FULLSCREEN,
        flags: MF_STRING,
        text: "&Full screen\tF11",
        children: &[],
    },
];

const MENU_LAYERS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_LAYER_ADD,
        flags: MF_STRING,
        text: "&Add layer\tCtrl+Shift+N",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_DUPLICATE,
        flags: MF_STRING,
        text: "&Duplicate layer",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_DELETE,
        flags: MF_STRING,
        text: "D&elete layer",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_MOVE_UP,
        flags: MF_STRING,
        text: "Move &up",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_MOVE_DOWN,
        flags: MF_STRING,
        text: "Move &down",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_MERGE_DOWN,
        flags: MF_STRING,
        text: "&Merge down",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_FLATTEN,
        flags: MF_STRING,
        text: "&Flatten image",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_TOGGLE_VISIBILITY,
        flags: MF_STRING,
        text: "Toggle &visibility",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_PROPERTIES,
        flags: MF_STRING,
        text: "Layer &properties...",
        children: &[],
    },
];

const MENU_SETTINGS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_THEME_LIGHT,
        flags: MF_STRING,
        text: "&Light theme",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_THEME_DARK,
        flags: MF_STRING,
        text: "&Dark theme",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_THEME_SYSTEM,
        flags: MF_STRING,
        text: "Use &system setting",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SETTINGS_OPEN,
        flags: MF_STRING,
        text: "&Settings...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ABOUT,
        flags: MF_STRING,
        text: "&About Paint",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Edit",
        children: MENU_EDIT_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_VIEW_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Layers",
        children: MENU_LAYERS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Settings",
        children: MENU_SETTINGS_ITEMS,
    },
];

pub const MENU_LAYER_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_LAYER_DUPLICATE,
        flags: MF_STRING,
        text: "&Duplicate layer",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_MERGE_DOWN,
        flags: MF_STRING,
        text: "&Merge down",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_MOVE_UP,
        flags: MF_STRING,
        text: "Move &up",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_MOVE_DOWN,
        flags: MF_STRING,
        text: "Move &down",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_TOGGLE_VISIBILITY,
        flags: MF_STRING,
        text: "Hide / &Show layer",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_PROPERTIES,
        flags: MF_STRING,
        text: "Layer &properties...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_DELETE,
        flags: MF_STRING,
        text: "D&elete layer",
        children: &[],
    },
];

pub const MENU_CANVAS_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_EDIT_CUT,
        flags: MF_STRING,
        text: "Cu&t",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_COPY,
        flags: MF_STRING,
        text: "&Copy",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_PASTE,
        flags: MF_STRING,
        text: "&Paste",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_SELECT_ALL,
        flags: MF_STRING,
        text: "Select &all",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_RESIZE_SKEW,
        flags: MF_STRING,
        text: "&Resize and skew...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FLIP_H,
        flags: MF_STRING,
        text: "Flip &horizontal",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_FLIP_V,
        flags: MF_STRING,
        text: "Flip &vertical",
        children: &[],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDM_MENU_MAIN, MENU_MAIN),
    (IDM_MENU_LAYER_CTX, MENU_LAYER_CTX),
    (IDM_MENU_CANVAS_CTX, MENU_CANVAS_CTX),
    (IDM_MENU_ZOOM_POPUP, MENU_ZOOM_POPUP),
];

pub fn menu_spec(res_id: u32) -> Option<&'static [RecompMenuItem]> {
    ALL_MENUS
        .iter()
        .find(|(id, _)| *id == res_id)
        .map(|(_, items)| *items)
}

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'N' as u16,
        cmd: IDM_FILE_NEW as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'S' as u16,
        cmd: IDM_FILE_SAVE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'Z' as u16,
        cmd: IDM_EDIT_UNDO as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'Y' as u16,
        cmd: IDM_EDIT_REDO as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'W' as u16,
        cmd: IDM_EDIT_RESIZE_SKEW as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'E' as u16,
        cmd: IDM_FILE_PROPERTIES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'G' as u16,
        cmd: IDM_VIEW_GRIDLINES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'R' as u16,
        cmd: IDM_VIEW_RULERS as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'L' as u16,
        cmd: IDM_VIEW_LAYERS_PANEL as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'N' as u16,
        cmd: IDM_LAYER_ADD as u16,
    },
];

// ---------------------------------------------------------------------------
// Theme, Palette, Tools, Brushes, and Zoom Presets
// ---------------------------------------------------------------------------

/// Windows 11 Paint app theme selection.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PaintTheme {
    Light,
    Dark,
    System,
}

/// Resolved RGBA32 colors for Windows 11 Mica / Fluent chrome.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FluentPalette {
    pub mica_top: [u8; 4],
    pub mica_bottom: [u8; 4],
    pub toolbar_bg: [u8; 4],
    pub card_bg: [u8; 4],
    pub card_selected: [u8; 4],
    pub canvas_surround: [u8; 4],
    pub panel_bg: [u8; 4],
    pub status_bg: [u8; 4],
    pub border: [u8; 4],
    pub text_primary: [u8; 4],
    pub text_secondary: [u8; 4],
    pub accent: [u8; 4],
    pub accent_text: [u8; 4],
}

impl FluentPalette {
    pub const LIGHT: Self = Self {
        mica_top: [0xEE, 0xF3, 0xF9, 0xFF],
        mica_bottom: [0xF5, 0xF6, 0xF8, 0xFF],
        toolbar_bg: [0xF9, 0xFA, 0xFC, 0xFF],
        card_bg: [0xFF, 0xFF, 0xFF, 0xFF],
        card_selected: [0xE3, 0xF0, 0xFC, 0xFF],
        canvas_surround: [0xE8, 0xEC, 0xF2, 0xFF],
        panel_bg: [0xF6, 0xF7, 0xF9, 0xFF],
        status_bg: [0xF3, 0xF3, 0xF3, 0xFF],
        border: [0xDC, 0xDF, 0xE4, 0xFF],
        text_primary: [0x1B, 0x1B, 0x1B, 0xFF],
        text_secondary: [0x5E, 0x5E, 0x5E, 0xFF],
        accent: [0x00, 0x67, 0xC0, 0xFF],
        accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
    };

    pub const DARK: Self = Self {
        mica_top: [0x20, 0x24, 0x2C, 0xFF],
        mica_bottom: [0x24, 0x24, 0x26, 0xFF],
        toolbar_bg: [0x2B, 0x2B, 0x2D, 0xFF],
        card_bg: [0x33, 0x33, 0x36, 0xFF],
        card_selected: [0x2A, 0x42, 0x5A, 0xFF],
        canvas_surround: [0x1A, 0x1A, 0x1C, 0xFF],
        panel_bg: [0x26, 0x26, 0x29, 0xFF],
        status_bg: [0x20, 0x20, 0x22, 0xFF],
        border: [0x40, 0x40, 0x45, 0xFF],
        text_primary: [0xF5, 0xF5, 0xF5, 0xFF],
        text_secondary: [0xB0, 0xB0, 0xB6, 0xFF],
        accent: [0x60, 0xCD, 0xFF, 0xFF],
        accent_text: [0x11, 0x11, 0x11, 0xFF],
    };
}

/// Interactive drawing tools in the Windows 11 Fluent toolbar.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PaintTool {
    SelectRect,
    Pencil,
    Fill,
    Text,
    Eraser,
    ColorPicker,
    Magnifier,
    Brush,
    Line,
    Rectangle,
    Ellipse,
}

impl PaintTool {
    pub const ALL: [PaintTool; 11] = [
        Self::SelectRect,
        Self::Pencil,
        Self::Fill,
        Self::Text,
        Self::Eraser,
        Self::ColorPicker,
        Self::Magnifier,
        Self::Brush,
        Self::Line,
        Self::Rectangle,
        Self::Ellipse,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::SelectRect => "Sel",
            Self::Pencil => "Pen",
            Self::Fill => "Fill",
            Self::Text => "Txt",
            Self::Eraser => "Ers",
            Self::ColorPicker => "Pick",
            Self::Magnifier => "Zoom",
            Self::Brush => "Brsh",
            Self::Line => "Line",
            Self::Rectangle => "Rect",
            Self::Ellipse => "Oval",
        }
    }
}

/// Windows 11 Paint brush tip styles.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum BrushKind {
    Brush,
    Calligraphy,
    Airbrush,
    Oil,
    Crayon,
    Marker,
    NaturalPencil,
    Watercolor,
}

/// Supported discrete zoom steps in percent.
pub const ZOOM_LEVELS: &[u16] = &[12, 25, 50, 100, 200, 300, 400, 600, 800];

/// Authentic 20-color Windows 11 Paint swatch palette (2 rows x 10 columns).
pub const FLUENT_PALETTE: [[u8; 4]; 20] = [
    // Row 1
    [0x00, 0x00, 0x00, 0xFF], // Black
    [0x7F, 0x7F, 0x7F, 0xFF], // Gray-50%
    [0x88, 0x00, 0x15, 0xFF], // Dark red
    [0xED, 0x1C, 0x24, 0xFF], // Red
    [0xFF, 0x7F, 0x27, 0xFF], // Orange
    [0xFF, 0xF2, 0x00, 0xFF], // Yellow
    [0x22, 0xB1, 0x4C, 0xFF], // Green
    [0x00, 0xA2, 0xE8, 0xFF], // Turquoise
    [0x3F, 0x48, 0xCC, 0xFF], // Indigo
    [0xA3, 0x49, 0xA4, 0xFF], // Purple
    // Row 2
    [0xFF, 0xFF, 0xFF, 0xFF], // White
    [0xC3, 0xC3, 0xC3, 0xFF], // Gray-25%
    [0xB9, 0x7A, 0x57, 0xFF], // Brown
    [0xFF, 0xAE, 0xC9, 0xFF], // Rose
    [0xFF, 0xC9, 0x0E, 0xFF], // Gold
    [0xEF, 0xE4, 0xB0, 0xFF], // Light yellow
    [0xB5, 0xE6, 0x1D, 0xFF], // Lime
    [0x99, 0xD9, 0xEA, 0xFF], // Light turquoise
    [0x70, 0x92, 0xBE, 0xFF], // Blue-gray
    [0xC8, 0xBF, 0xE7, 0xFF], // Lavender
];

// ---------------------------------------------------------------------------
// Multi-Layer Canvas Data Structures
// ---------------------------------------------------------------------------

/// A single RGBA32 raster layer in the Windows 11 Paint layer stack.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PaintLayer {
    pub id: u32,
    pub name: String,
    pub visible: bool,
    /// Layer opacity in percent (0..=100).
    pub opacity: u8,
    pub locked: bool,
    /// Straight-alpha RGBA32 pixel buffer (`width * height * 4`).
    pub pixels: Vec<u8>,
}

impl PaintLayer {
    pub fn new_solid(id: u32, name: impl Into<String>, width: u32, height: u32, rgba: [u8; 4]) -> Self {
        let count = (width as usize).saturating_mul(height as usize);
        let mut pixels = vec![0u8; count * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&rgba);
        }
        Self {
            id,
            name: name.into(),
            visible: true,
            opacity: 100,
            locked: false,
            pixels,
        }
    }

    pub fn new_transparent(id: u32, name: impl Into<String>, width: u32, height: u32) -> Self {
        Self::new_solid(id, name, width, height, [0, 0, 0, 0])
    }
}

#[derive(Clone, Debug)]
struct CanvasSnapshot {
    canvas_width: u32,
    canvas_height: u32,
    layers: Vec<PaintLayer>,
    active_layer: usize,
}

// ---------------------------------------------------------------------------
// Layout Geometry & Hit-Testing
// ---------------------------------------------------------------------------

/// Computed geometry of a single layer card inside the Layers side panel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LayerCardLayout {
    pub layer_index: usize,
    pub card_rect: PxRect,
    pub thumb_rect: PxRect,
    pub visibility_rect: PxRect,
    pub opacity_slider_rect: PxRect,
    pub move_up_rect: PxRect,
    pub move_down_rect: PxRect,
    pub merge_rect: PxRect,
    pub delete_rect: PxRect,
}

/// Complete deterministic pixel layout for the Windows 11 Paint window.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win11PaintLayout {
    pub window_w: i32,
    pub window_h: i32,
    pub title_bar: PxRect,
    pub menu_bar: PxRect,
    pub menu_rects: Vec<PxRect>,
    pub mica_toolbar: PxRect,
    pub tool_rects: Vec<(PaintTool, PxRect)>,
    pub swatch_rects: Vec<(usize, PxRect)>,
    pub theme_toggle_rect: PxRect,
    pub layers_toggle_rect: PxRect,
    pub layers_panel: Option<PxRect>,
    pub add_layer_rect: Option<PxRect>,
    pub layer_cards: Vec<LayerCardLayout>,
    pub canvas_viewport: PxRect,
    pub canvas_rect: PxRect,
    pub status_bar: Option<PxRect>,
    pub zoom_out_rect: Option<PxRect>,
    pub zoom_slider_rect: Option<PxRect>,
    pub zoom_in_rect: Option<PxRect>,
    pub dialog_origin: Option<(i32, i32)>,
}

/// Interactive hit-test target returned by [`Win11MsPaintRecomp::hit_test`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitRegion {
    MenuItem(usize),
    ToolButton(PaintTool),
    ColorSwatch(usize),
    ThemeToggle,
    LayersPanelToggle,
    AddLayerButton,
    LayerSelect(usize),
    LayerVisibilityToggle(usize),
    LayerOpacitySlider { index: usize, opacity_pct: u8 },
    LayerMoveUp(usize),
    LayerMoveDown(usize),
    LayerMergeDown(usize),
    LayerDelete(usize),
    ZoomOutButton,
    ZoomInButton,
    ZoomSlider(u16),
    Canvas { cx: i32, cy: i32 },
    DialogControl { dialog_id: u32, control_id: u32 },
    Background,
    Outside,
}

// ---------------------------------------------------------------------------
// Interactive Windows 11 Fluent Paint State Machine
// ---------------------------------------------------------------------------

/// Complete interactive state machine for Windows 11 Fluent Paint (`mspaint.exe`).
#[derive(Clone, Debug)]
pub struct Win11MsPaintRecomp {
    pub document_name: String,
    pub modified: bool,
    pub theme: PaintTheme,
    pub system_dark_mode: bool,
    pub active_tool: PaintTool,
    pub brush_kind: BrushKind,
    pub stroke_size: u8,
    pub color1: [u8; 4],
    pub color2: [u8; 4],
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub layers: Vec<PaintLayer>,
    pub active_layer: usize,
    pub next_layer_id: u32,
    pub zoom_pct: u16,
    pub show_rulers: bool,
    pub show_gridlines: bool,
    pub show_status_bar: bool,
    pub show_layers_panel: bool,
    pub fullscreen: bool,
    pub transparent_new_canvas: bool,
    pub cursor_canvas_pos: Option<(i32, i32)>,
    pub open_menu_index: Option<usize>,
    pub active_dialog: Option<RecompDialogTree>,
    pub status_message: String,
    pub exit_requested: bool,
    undo_stack: Vec<CanvasSnapshot>,
    redo_stack: Vec<CanvasSnapshot>,
}

impl Default for Win11MsPaintRecomp {
    fn default() -> Self {
        Self::new(320, 200)
    }
}

impl Win11MsPaintRecomp {
    /// Creates a new Windows 11 Paint session with a single opaque white background layer.
    pub fn new(canvas_width: u32, canvas_height: u32) -> Self {
        let w = canvas_width.max(1);
        let h = canvas_height.max(1);
        let base = PaintLayer::new_solid(1, "Layer 1", w, h, [0xFF, 0xFF, 0xFF, 0xFF]);
        Self {
            document_name: "Untitled".to_string(),
            modified: false,
            theme: PaintTheme::Light,
            system_dark_mode: false,
            active_tool: PaintTool::Brush,
            brush_kind: BrushKind::Brush,
            stroke_size: 4,
            color1: FLUENT_PALETTE[0],
            color2: FLUENT_PALETTE[10],
            canvas_width: w,
            canvas_height: h,
            layers: vec![base],
            active_layer: 0,
            next_layer_id: 2,
            zoom_pct: 100,
            show_rulers: false,
            show_gridlines: false,
            show_status_bar: true,
            show_layers_panel: true,
            fullscreen: false,
            transparent_new_canvas: false,
            cursor_canvas_pos: None,
            open_menu_index: None,
            active_dialog: None,
            status_message: "Ready".to_string(),
            exit_requested: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        }
    }

    /// Returns whether dark mode is currently active after resolving `PaintTheme::System`.
    pub fn effective_is_dark(&self) -> bool {
        match self.theme {
            PaintTheme::Light => false,
            PaintTheme::Dark => true,
            PaintTheme::System => self.system_dark_mode,
        }
    }

    /// Returns the active Fluent Mica color palette.
    pub fn palette(&self) -> FluentPalette {
        if self.effective_is_dark() {
            FluentPalette::DARK
        } else {
            FluentPalette::LIGHT
        }
    }

    /// Switches between Light and Dark themes directly (quick toggle in title bar).
    pub fn toggle_theme(&mut self) {
        self.theme = if self.effective_is_dark() {
            PaintTheme::Light
        } else {
            PaintTheme::Dark
        };
        self.status_message = if self.effective_is_dark() {
            "Theme: Dark".to_string()
        } else {
            "Theme: Light".to_string()
        };
    }

    /// Sets the active theme explicitly.
    pub fn set_theme(&mut self, theme: PaintTheme) {
        self.theme = theme;
        self.status_message = match theme {
            PaintTheme::Light => "Theme: Light".to_string(),
            PaintTheme::Dark => "Theme: Dark".to_string(),
            PaintTheme::System => "Theme: System".to_string(),
        };
    }

    // -----------------------------------------------------------------------
    // Undo / Redo Management
    // -----------------------------------------------------------------------

    fn push_undo(&mut self) {
        self.undo_stack.push(CanvasSnapshot {
            canvas_width: self.canvas_width,
            canvas_height: self.canvas_height,
            layers: self.layers.clone(),
            active_layer: self.active_layer,
        });
        if self.undo_stack.len() > 32 {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        let Some(prev) = self.undo_stack.pop() else {
            return false;
        };
        self.redo_stack.push(CanvasSnapshot {
            canvas_width: self.canvas_width,
            canvas_height: self.canvas_height,
            layers: self.layers.clone(),
            active_layer: self.active_layer,
        });
        self.canvas_width = prev.canvas_width;
        self.canvas_height = prev.canvas_height;
        self.layers = prev.layers;
        self.active_layer = prev.active_layer.min(self.layers.len().saturating_sub(1));
        self.status_message = "Undid last action".to_string();
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(next) = self.redo_stack.pop() else {
            return false;
        };
        self.undo_stack.push(CanvasSnapshot {
            canvas_width: self.canvas_width,
            canvas_height: self.canvas_height,
            layers: self.layers.clone(),
            active_layer: self.active_layer,
        });
        self.canvas_width = next.canvas_width;
        self.canvas_height = next.canvas_height;
        self.layers = next.layers;
        self.active_layer = next.active_layer.min(self.layers.len().saturating_sub(1));
        self.status_message = "Redid action".to_string();
        true
    }

    // -----------------------------------------------------------------------
    // Layer Operations
    // -----------------------------------------------------------------------

    /// Adds a new transparent layer directly above the active layer and selects it.
    pub fn add_layer(&mut self) -> u32 {
        self.push_undo();
        let id = self.next_layer_id;
        self.next_layer_id += 1;
        let name = format!("Layer {}", id);
        let layer = PaintLayer::new_transparent(id, name, self.canvas_width, self.canvas_height);
        let insert_idx = (self.active_layer + 1).min(self.layers.len());
        self.layers.insert(insert_idx, layer);
        self.active_layer = insert_idx;
        self.modified = true;
        self.status_message = format!("Added Layer {}", id);
        id
    }

    /// Duplicates the currently active layer directly above it.
    pub fn duplicate_active_layer(&mut self) -> Option<u32> {
        let src = self.layers.get(self.active_layer)?.clone();
        self.push_undo();
        let id = self.next_layer_id;
        self.next_layer_id += 1;
        let dup = PaintLayer {
            id,
            name: format!("{} Copy", src.name),
            visible: src.visible,
            opacity: src.opacity,
            locked: false,
            pixels: src.pixels,
        };
        let insert_idx = self.active_layer + 1;
        self.layers.insert(insert_idx, dup);
        self.active_layer = insert_idx;
        self.modified = true;
        self.status_message = format!("Duplicated layer as {}", self.layers[insert_idx].name);
        Some(id)
    }

    /// Deletes the layer at `index` if more than one layer exists.
    pub fn delete_layer(&mut self, index: usize) -> bool {
        if self.layers.len() <= 1 || index >= self.layers.len() {
            return false;
        }
        self.push_undo();
        let removed = self.layers.remove(index);
        if self.active_layer >= self.layers.len() {
            self.active_layer = self.layers.len() - 1;
        }
        self.modified = true;
        self.status_message = format!("Deleted {}", removed.name);
        true
    }

    pub fn select_layer(&mut self, index: usize) -> bool {
        if index >= self.layers.len() {
            return false;
        }
        self.active_layer = index;
        self.status_message = format!("Selected {}", self.layers[index].name);
        true
    }

    pub fn toggle_layer_visibility(&mut self, index: usize) -> bool {
        let Some(layer) = self.layers.get_mut(index) else {
            return false;
        };
        layer.visible = !layer.visible;
        let vis = if layer.visible { "Shown" } else { "Hidden" };
        let name = layer.name.clone();
        self.modified = true;
        self.status_message = format!("{}: {}", name, vis);
        true
    }

    pub fn set_layer_opacity(&mut self, index: usize, opacity_pct: u8) -> bool {
        let clamped = opacity_pct.min(100);
        let Some(layer) = self.layers.get_mut(index) else {
            return false;
        };
        layer.opacity = clamped;
        let name = layer.name.clone();
        self.modified = true;
        self.status_message = format!("{} opacity: {}%", name, clamped);
        true
    }

    /// Moves a layer upward in Z-order (closer to the top of the stack).
    pub fn move_layer_up(&mut self, index: usize) -> bool {
        if index + 1 >= self.layers.len() {
            return false;
        }
        self.push_undo();
        self.layers.swap(index, index + 1);
        if self.active_layer == index {
            self.active_layer = index + 1;
        } else if self.active_layer == index + 1 {
            self.active_layer = index;
        }
        self.modified = true;
        true
    }

    /// Moves a layer downward in Z-order (closer to the bottom of the stack).
    pub fn move_layer_down(&mut self, index: usize) -> bool {
        if index == 0 || index >= self.layers.len() {
            return false;
        }
        self.push_undo();
        self.layers.swap(index, index - 1);
        if self.active_layer == index {
            self.active_layer = index - 1;
        } else if self.active_layer == index - 1 {
            self.active_layer = index;
        }
        self.modified = true;
        true
    }

    /// Alpha-composites layer `index` onto `index - 1` and removes layer `index`.
    pub fn merge_down(&mut self, index: usize) -> bool {
        if index == 0 || index >= self.layers.len() {
            return false;
        }
        self.push_undo();
        let top = self.layers.remove(index);
        let bottom = &mut self.layers[index - 1];
        if top.visible && top.opacity > 0 {
            let len = bottom.pixels.len().min(top.pixels.len());
            for i in (0..len).step_by(4) {
                let src = [
                    top.pixels[i],
                    top.pixels[i + 1],
                    top.pixels[i + 2],
                    ((top.pixels[i + 3] as u32 * top.opacity as u32 + 50) / 100) as u8,
                ];
                let dst = [
                    bottom.pixels[i],
                    bottom.pixels[i + 1],
                    bottom.pixels[i + 2],
                    bottom.pixels[i + 3],
                ];
                let out = blend_straight_rgba(dst, src);
                bottom.pixels[i..i + 4].copy_from_slice(&out);
            }
        }
        self.active_layer = index - 1;
        self.modified = true;
        self.status_message = format!("Merged {} down", top.name);
        true
    }

    /// Flattens all visible layers into a single base layer.
    pub fn flatten_layers(&mut self) {
        if self.layers.len() <= 1 {
            return;
        }
        self.push_undo();
        let merged = self.composite_layers_raw();
        let id = self.next_layer_id;
        self.next_layer_id += 1;
        self.layers = vec![PaintLayer {
            id,
            name: "Background".to_string(),
            visible: true,
            opacity: 100,
            locked: false,
            pixels: merged,
        }];
        self.active_layer = 0;
        self.modified = true;
        self.status_message = "Flattened image".to_string();
    }

    /// Composites all visible layers bottom-to-top onto a transparent RGBA32 buffer.
    pub fn composite_layers_raw(&self) -> Vec<u8> {
        let count = (self.canvas_width as usize).saturating_mul(self.canvas_height as usize);
        let mut out = vec![0u8; count * 4];
        for layer in &self.layers {
            if !layer.visible || layer.opacity == 0 {
                continue;
            }
            let len = out.len().min(layer.pixels.len());
            for i in (0..len).step_by(4) {
                let eff_a = ((layer.pixels[i + 3] as u32 * layer.opacity as u32 + 50) / 100) as u8;
                if eff_a == 0 {
                    continue;
                }
                let src = [
                    layer.pixels[i],
                    layer.pixels[i + 1],
                    layer.pixels[i + 2],
                    eff_a,
                ];
                let dst = [out[i], out[i + 1], out[i + 2], out[i + 3]];
                let blended = blend_straight_rgba(dst, src);
                out[i..i + 4].copy_from_slice(&blended);
            }
        }
        out
    }

    /// Composites all visible layers onto a transparency checkerboard for display.
    pub fn composite_canvas(&self) -> Vec<u8> {
        let raw = self.composite_layers_raw();
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        let mut out = vec![0u8; w * h * 4];
        let (c_light, c_dark) = if self.effective_is_dark() {
            ([0x46, 0x46, 0x4A, 0xFF], [0x36, 0x36, 0x3A, 0xFF])
        } else {
            ([0xFF, 0xFF, 0xFF, 0xFF], [0xDD, 0xDD, 0xDD, 0xFF])
        };
        for y in 0..h {
            for x in 0..w {
                let idx = (y * w + x) * 4;
                let bg = if ((x / 8) + (y / 8)) % 2 == 0 {
                    c_light
                } else {
                    c_dark
                };
                let src = [raw[idx], raw[idx + 1], raw[idx + 2], raw[idx + 3]];
                let blended = blend_straight_rgba(bg, src);
                out[idx..idx + 4].copy_from_slice(&blended);
            }
        }
        out
    }

    // -----------------------------------------------------------------------
    // Canvas Drawing & Transform Operations
    // -----------------------------------------------------------------------

    fn active_stroke_color(&self, use_secondary: bool) -> [u8; 4] {
        if self.active_tool == PaintTool::Eraser {
            if self.active_layer == 0 && !self.transparent_new_canvas {
                self.color2
            } else {
                [0, 0, 0, 0]
            }
        } else if use_secondary {
            self.color2
        } else {
            self.color1
        }
    }

    /// Paints a brush stamp at canvas coordinates `(cx, cy)` on the active layer.
    pub fn paint_at(&mut self, cx: i32, cy: i32, use_secondary: bool) -> bool {
        if cx < 0 || cy < 0 || cx >= self.canvas_width as i32 || cy >= self.canvas_height as i32 {
            return false;
        }
        self.cursor_canvas_pos = Some((cx, cy));
        match self.active_tool {
            PaintTool::ColorPicker => {
                let comp = self.composite_canvas();
                let idx = (cy as usize * self.canvas_width as usize + cx as usize) * 4;
                let picked = [comp[idx], comp[idx + 1], comp[idx + 2], 0xFF];
                if use_secondary {
                    self.color2 = picked;
                } else {
                    self.color1 = picked;
                }
                self.status_message = format!(
                    "Picked #{:02X}{:02X}{:02X}",
                    picked[0], picked[1], picked[2]
                );
                return true;
            }
            PaintTool::Magnifier => {
                if use_secondary {
                    self.zoom_out();
                } else {
                    self.zoom_in();
                }
                return true;
            }
            PaintTool::Fill => {
                return self.flood_fill(cx, cy, use_secondary);
            }
            _ => {}
        }

        if self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            self.status_message = "Active layer is locked".to_string();
            return false;
        }
        self.push_undo();
        let color = self.active_stroke_color(use_secondary);
        let radius = if self.active_tool == PaintTool::Pencil {
            0i32
        } else {
            (self.stroke_size.max(1) as i32) / 2
        };
        let w = self.canvas_width as i32;
        let h = self.canvas_height as i32;
        let layer = &mut self.layers[self.active_layer];
        for dy in -radius..=radius {
            for dx in -radius..=radius {
                if dx * dx + dy * dy > radius * radius + radius {
                    continue;
                }
                let px = cx + dx;
                let py = cy + dy;
                if px >= 0 && py >= 0 && px < w && py < h {
                    let idx = (py as usize * w as usize + px as usize) * 4;
                    layer.pixels[idx..idx + 4].copy_from_slice(&color);
                }
            }
        }
        self.modified = true;
        true
    }

    /// Draws a Bresenham line on the active layer.
    pub fn draw_line(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, use_secondary: bool) -> bool {
        if self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            return false;
        }
        self.push_undo();
        let color = self.active_stroke_color(use_secondary);
        let w = self.canvas_width as i32;
        let h = self.canvas_height as i32;
        let layer = &mut self.layers[self.active_layer];

        let mut x = x0;
        let mut y = y0;
        let dx = (x1 - x0).abs();
        let sx = if x0 < x1 { 1 } else { -1 };
        let dy = -(y1 - y0).abs();
        let sy = if y0 < y1 { 1 } else { -1 };
        let mut err = dx + dy;

        loop {
            if x >= 0 && y >= 0 && x < w && y < h {
                let idx = (y as usize * w as usize + x as usize) * 4;
                layer.pixels[idx..idx + 4].copy_from_slice(&color);
            }
            if x == x1 && y == y1 {
                break;
            }
            let e2 = 2 * err;
            if e2 >= dy {
                err += dy;
                x += sx;
            }
            if e2 <= dx {
                err += dx;
                y += sy;
            }
        }
        self.modified = true;
        true
    }

    /// Flood-fills contiguous matching pixels on the active layer.
    pub fn flood_fill(&mut self, start_x: i32, start_y: i32, use_secondary: bool) -> bool {
        let w = self.canvas_width as i32;
        let h = self.canvas_height as i32;
        if start_x < 0 || start_y < 0 || start_x >= w || start_y >= h {
            return false;
        }
        if self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            return false;
        }
        let replacement = self.active_stroke_color(use_secondary);
        let start_idx = (start_y as usize * w as usize + start_x as usize) * 4;
        let target = [
            self.layers[self.active_layer].pixels[start_idx],
            self.layers[self.active_layer].pixels[start_idx + 1],
            self.layers[self.active_layer].pixels[start_idx + 2],
            self.layers[self.active_layer].pixels[start_idx + 3],
        ];
        if target == replacement {
            return false;
        }
        self.push_undo();
        let layer = &mut self.layers[self.active_layer];
        let mut stack = vec![(start_x, start_y)];
        while let Some((x, y)) = stack.pop() {
            if x < 0 || y < 0 || x >= w || y >= h {
                continue;
            }
            let idx = (y as usize * w as usize + x as usize) * 4;
            let cur = &layer.pixels[idx..idx + 4];
            if cur != target {
                continue;
            }
            layer.pixels[idx..idx + 4].copy_from_slice(&replacement);
            stack.push((x + 1, y));
            stack.push((x - 1, y));
            stack.push((x, y + 1));
            stack.push((x, y - 1));
        }
        self.modified = true;
        true
    }

    /// Resizes the canvas and all layers using nearest-neighbor scaling.
    pub fn resize_canvas(&mut self, new_width: u32, new_height: u32) {
        let nw = new_width.clamp(1, 4096);
        let nh = new_height.clamp(1, 4096);
        if nw == self.canvas_width && nh == self.canvas_height {
            return;
        }
        self.push_undo();
        let old_w = self.canvas_width as usize;
        let old_h = self.canvas_height as usize;
        for layer in &mut self.layers {
            let mut next = vec![0u8; (nw as usize) * (nh as usize) * 4];
            for y in 0..(nh as usize) {
                let sy = (y * old_h) / (nh as usize);
                for x in 0..(nw as usize) {
                    let sx = (x * old_w) / (nw as usize);
                    let src_i = (sy * old_w + sx) * 4;
                    let dst_i = (y * (nw as usize) + x) * 4;
                    next[dst_i..dst_i + 4].copy_from_slice(&layer.pixels[src_i..src_i + 4]);
                }
            }
            layer.pixels = next;
        }
        self.canvas_width = nw;
        self.canvas_height = nh;
        self.modified = true;
        self.status_message = format!("Resized canvas to {} x {} px", nw, nh);
    }

    /// Flips all layers horizontally.
    pub fn flip_horizontal(&mut self) {
        self.push_undo();
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        for layer in &mut self.layers {
            for y in 0..h {
                for x in 0..(w / 2) {
                    let a = (y * w + x) * 4;
                    let b = (y * w + (w - 1 - x)) * 4;
                    for c in 0..4 {
                        layer.pixels.swap(a + c, b + c);
                    }
                }
            }
        }
        self.modified = true;
        self.status_message = "Flipped horizontal".to_string();
    }

    /// Flips all layers vertically.
    pub fn flip_vertical(&mut self) {
        self.push_undo();
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        let row_bytes = w * 4;
        for layer in &mut self.layers {
            for y in 0..(h / 2) {
                let top = y * row_bytes;
                let bot = (h - 1 - y) * row_bytes;
                for i in 0..row_bytes {
                    layer.pixels.swap(top + i, bot + i);
                }
            }
        }
        self.modified = true;
        self.status_message = "Flipped vertical".to_string();
    }

    // -----------------------------------------------------------------------
    // Zoom Operations
    // -----------------------------------------------------------------------

    pub fn set_zoom(&mut self, zoom_pct: u16) {
        self.zoom_pct = zoom_pct.clamp(12, 800);
        self.status_message = format!("Zoom: {}%", self.zoom_pct);
    }

    pub fn zoom_in(&mut self) -> u16 {
        let next = ZOOM_LEVELS
            .iter()
            .copied()
            .find(|&z| z > self.zoom_pct)
            .unwrap_or(800);
        self.set_zoom(next);
        self.zoom_pct
    }

    pub fn zoom_out(&mut self) -> u16 {
        let prev = ZOOM_LEVELS
            .iter()
            .rev()
            .copied()
            .find(|&z| z < self.zoom_pct)
            .unwrap_or(12);
        self.set_zoom(prev);
        self.zoom_pct
    }

    pub fn fit_to_window(&mut self, window_w: u32, window_h: u32) -> u16 {
        let layout = self.compute_layout(window_w, window_h);
        let avail_w = (layout.canvas_viewport.w - 32).max(16) as u32;
        let avail_h = (layout.canvas_viewport.h - 32).max(16) as u32;
        let zx = (avail_w * 100) / self.canvas_width.max(1);
        let zy = (avail_h * 100) / self.canvas_height.max(1);
        let fit = zx.min(zy).clamp(12, 800) as u16;
        self.set_zoom(fit);
        self.zoom_pct
    }

    // -----------------------------------------------------------------------
    // Dialog Management & Command Dispatch
    // -----------------------------------------------------------------------

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = dialog_spec(res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(spec, 0x5000 + res_id * 0x100, DialogBaseUnits::SEGOE_UI_9);
        match res_id {
            IDD_IMAGE_PROPERTIES => {
                tree.set_dlg_item_text(IDC_PROP_WIDTH, self.canvas_width.to_string());
                tree.set_dlg_item_text(IDC_PROP_HEIGHT, self.canvas_height.to_string());
            }
            IDD_LAYER_PROPERTIES => {
                if let Some(layer) = self.layers.get(self.active_layer) {
                    tree.set_dlg_item_text(IDC_LAYER_NAME, layer.name.clone());
                    tree.set_dlg_item_text(IDC_LAYER_OPACITY, layer.opacity.to_string());
                    for c in &mut tree.children {
                        if c.control_id == IDC_LAYER_VISIBLE {
                            c.checked = layer.visible;
                        } else if c.control_id == IDC_LAYER_LOCKED {
                            c.checked = layer.locked;
                        }
                    }
                }
            }
            IDD_EDIT_COLORS => {
                let [r, g, b, a] = self.color1;
                tree.set_dlg_item_text(IDC_COLOR_HEX, format!("#{:02X}{:02X}{:02X}", r, g, b));
                tree.set_dlg_item_text(IDC_COLOR_R, r.to_string());
                tree.set_dlg_item_text(IDC_COLOR_G, g.to_string());
                tree.set_dlg_item_text(IDC_COLOR_B, b.to_string());
                tree.set_dlg_item_text(IDC_COLOR_ALPHA, a.to_string());
            }
            IDD_SETTINGS => {
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_SETTINGS_THEME_LIGHT => c.checked = self.theme == PaintTheme::Light,
                        IDC_SETTINGS_THEME_DARK => c.checked = self.theme == PaintTheme::Dark,
                        IDC_SETTINGS_THEME_SYSTEM => c.checked = self.theme == PaintTheme::System,
                        IDC_SETTINGS_TRANSPARENT_BG => c.checked = self.transparent_new_canvas,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        true
    }

    pub fn handle_dialog_control(&mut self, control_id: u32) -> bool {
        let Some(dlg) = self.active_dialog.as_mut() else {
            return false;
        };
        let dlg_id = dlg.dialog_res_id;
        match control_id {
            IDCANCEL => {
                self.active_dialog = None;
                return true;
            }
            IDOK => {
                match dlg_id {
                    IDD_IMAGE_PROPERTIES => {
                        let w = dlg
                            .get_dlg_item_text(IDC_PROP_WIDTH)
                            .and_then(|s| s.parse::<u32>().ok())
                            .unwrap_or(self.canvas_width);
                        let h = dlg
                            .get_dlg_item_text(IDC_PROP_HEIGHT)
                            .and_then(|s| s.parse::<u32>().ok())
                            .unwrap_or(self.canvas_height);
                        self.active_dialog = None;
                        self.resize_canvas(w, h);
                    }
                    IDD_RESIZE_SKEW => {
                        let pct_h = dlg
                            .get_dlg_item_text(IDC_RESIZE_H)
                            .and_then(|s| s.parse::<u32>().ok())
                            .unwrap_or(100);
                        let pct_v = dlg
                            .get_dlg_item_text(IDC_RESIZE_V)
                            .and_then(|s| s.parse::<u32>().ok())
                            .unwrap_or(100);
                        let nw = (self.canvas_width * pct_h / 100).max(1);
                        let nh = (self.canvas_height * pct_v / 100).max(1);
                        self.active_dialog = None;
                        self.resize_canvas(nw, nh);
                    }
                    IDD_LAYER_PROPERTIES => {
                        let name = dlg
                            .get_dlg_item_text(IDC_LAYER_NAME)
                            .unwrap_or("Layer")
                            .to_string();
                        let opacity = dlg
                            .get_dlg_item_text(IDC_LAYER_OPACITY)
                            .and_then(|s| s.parse::<u8>().ok())
                            .unwrap_or(100)
                            .min(100);
                        let visible = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_LAYER_VISIBLE)
                            .map(|c| c.checked)
                            .unwrap_or(true);
                        let locked = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_LAYER_LOCKED)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        self.active_dialog = None;
                        if let Some(layer) = self.layers.get_mut(self.active_layer) {
                            layer.name = name;
                            layer.opacity = opacity;
                            layer.visible = visible;
                            layer.locked = locked;
                            self.modified = true;
                        }
                    }
                    IDD_EDIT_COLORS => {
                        let r = dlg
                            .get_dlg_item_text(IDC_COLOR_R)
                            .and_then(|s| s.parse::<u8>().ok())
                            .unwrap_or(self.color1[0]);
                        let g = dlg
                            .get_dlg_item_text(IDC_COLOR_G)
                            .and_then(|s| s.parse::<u8>().ok())
                            .unwrap_or(self.color1[1]);
                        let b = dlg
                            .get_dlg_item_text(IDC_COLOR_B)
                            .and_then(|s| s.parse::<u8>().ok())
                            .unwrap_or(self.color1[2]);
                        let a = dlg
                            .get_dlg_item_text(IDC_COLOR_ALPHA)
                            .and_then(|s| s.parse::<u8>().ok())
                            .unwrap_or(255);
                        self.active_dialog = None;
                        self.color1 = [r, g, b, a];
                    }
                    IDD_SETTINGS => {
                        let mut next_theme = self.theme;
                        let mut transparent = self.transparent_new_canvas;
                        for c in &dlg.children {
                            if c.control_id == IDC_SETTINGS_THEME_LIGHT && c.checked {
                                next_theme = PaintTheme::Light;
                            } else if c.control_id == IDC_SETTINGS_THEME_DARK && c.checked {
                                next_theme = PaintTheme::Dark;
                            } else if c.control_id == IDC_SETTINGS_THEME_SYSTEM && c.checked {
                                next_theme = PaintTheme::System;
                            } else if c.control_id == IDC_SETTINGS_TRANSPARENT_BG {
                                transparent = c.checked;
                            }
                        }
                        self.active_dialog = None;
                        self.set_theme(next_theme);
                        self.transparent_new_canvas = transparent;
                    }
                    _ => {
                        self.active_dialog = None;
                    }
                }
                return true;
            }
            IDC_PROP_DEFAULT => {
                dlg.set_dlg_item_text(IDC_PROP_WIDTH, "640");
                dlg.set_dlg_item_text(IDC_PROP_HEIGHT, "480");
                return true;
            }
            IDC_SETTINGS_THEME_LIGHT | IDC_SETTINGS_THEME_DARK | IDC_SETTINGS_THEME_SYSTEM => {
                for c in &mut dlg.children {
                    if matches!(
                        c.control_id,
                        IDC_SETTINGS_THEME_LIGHT
                            | IDC_SETTINGS_THEME_DARK
                            | IDC_SETTINGS_THEME_SYSTEM
                    ) {
                        c.checked = c.control_id == control_id;
                    }
                }
                return true;
            }
            IDC_SETTINGS_TRANSPARENT_BG | IDC_LAYER_VISIBLE | IDC_LAYER_LOCKED => {
                if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id) {
                    c.checked = !c.checked;
                    return true;
                }
            }
            _ => {}
        }
        false
    }

    /// Dispatches a Win32 `WM_COMMAND` identifier.
    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        self.open_menu_index = None;
        match cmd_id {
            IDM_FILE_NEW => {
                self.push_undo();
                let bg = if self.transparent_new_canvas {
                    [0, 0, 0, 0]
                } else {
                    [0xFF, 0xFF, 0xFF, 0xFF]
                };
                self.layers = vec![PaintLayer::new_solid(
                    1,
                    "Layer 1",
                    self.canvas_width,
                    self.canvas_height,
                    bg,
                )];
                self.active_layer = 0;
                self.next_layer_id = 2;
                self.document_name = "Untitled".to_string();
                self.modified = false;
                self.status_message = "Created new canvas".to_string();
                true
            }
            IDM_FILE_SAVE | IDM_FILE_SAVE_AS_PNG | IDM_FILE_SAVE_AS_JPG | IDM_FILE_SAVE_AS_BMP => {
                self.modified = false;
                self.status_message = format!("Saved {}", self.document_name);
                true
            }
            IDM_FILE_IMPORT_LAYER => {
                self.add_layer();
                true
            }
            IDM_FILE_PROPERTIES => self.open_dialog(IDD_IMAGE_PROPERTIES),
            IDM_FILE_EXIT => {
                self.exit_requested = true;
                true
            }
            IDM_EDIT_UNDO => self.undo(),
            IDM_EDIT_REDO => self.redo(),
            IDM_EDIT_RESIZE_SKEW => self.open_dialog(IDD_RESIZE_SKEW),
            IDM_EDIT_FLIP_H => {
                self.flip_horizontal();
                true
            }
            IDM_EDIT_FLIP_V => {
                self.flip_vertical();
                true
            }
            IDM_EDIT_COLORS => self.open_dialog(IDD_EDIT_COLORS),
            IDM_VIEW_ZOOM_IN => {
                self.zoom_in();
                true
            }
            IDM_VIEW_ZOOM_OUT => {
                self.zoom_out();
                true
            }
            IDM_VIEW_ZOOM_25 => {
                self.set_zoom(25);
                true
            }
            IDM_VIEW_ZOOM_50 => {
                self.set_zoom(50);
                true
            }
            IDM_VIEW_ZOOM_100 => {
                self.set_zoom(100);
                true
            }
            IDM_VIEW_ZOOM_200 => {
                self.set_zoom(200);
                true
            }
            IDM_VIEW_ZOOM_400 => {
                self.set_zoom(400);
                true
            }
            IDM_VIEW_ZOOM_800 => {
                self.set_zoom(800);
                true
            }
            IDM_VIEW_ZOOM_FIT => {
                self.fit_to_window(1024, 680);
                true
            }
            IDM_VIEW_RULERS => {
                self.show_rulers = !self.show_rulers;
                true
            }
            IDM_VIEW_GRIDLINES => {
                self.show_gridlines = !self.show_gridlines;
                true
            }
            IDM_VIEW_STATUS_BAR => {
                self.show_status_bar = !self.show_status_bar;
                true
            }
            IDM_VIEW_LAYERS_PANEL => {
                self.show_layers_panel = !self.show_layers_panel;
                true
            }
            IDM_VIEW_FULLSCREEN => {
                self.fullscreen = !self.fullscreen;
                true
            }
            IDM_LAYER_ADD => {
                self.add_layer();
                true
            }
            IDM_LAYER_DUPLICATE => self.duplicate_active_layer().is_some(),
            IDM_LAYER_DELETE => self.delete_layer(self.active_layer),
            IDM_LAYER_MOVE_UP => self.move_layer_up(self.active_layer),
            IDM_LAYER_MOVE_DOWN => self.move_layer_down(self.active_layer),
            IDM_LAYER_MERGE_DOWN => self.merge_down(self.active_layer),
            IDM_LAYER_FLATTEN => {
                self.flatten_layers();
                true
            }
            IDM_LAYER_TOGGLE_VISIBILITY => self.toggle_layer_visibility(self.active_layer),
            IDM_LAYER_PROPERTIES => self.open_dialog(IDD_LAYER_PROPERTIES),
            IDM_SETTINGS_OPEN => self.open_dialog(IDD_SETTINGS),
            IDM_THEME_LIGHT => {
                self.set_theme(PaintTheme::Light);
                true
            }
            IDM_THEME_DARK => {
                self.set_theme(PaintTheme::Dark);
                true
            }
            IDM_THEME_SYSTEM => {
                self.set_theme(PaintTheme::System);
                true
            }
            IDM_ABOUT => {
                self.status_message = format!("Paint {} (Win11 Fluent)", APP_VERSION);
                true
            }
            _ => false,
        }
    }

    // -----------------------------------------------------------------------
    // Deterministic Layout Computation & Hit-Testing
    // -----------------------------------------------------------------------

    pub fn compute_layout(&self, width: u32, height: u32) -> Win11PaintLayout {
        let w = width as i32;
        let h = height as i32;

        let title_bar = PxRect { x: 0, y: 0, w, h: 32 };
        let menu_bar = PxRect { x: 0, y: 32, w, h: 28 };
        let mica_toolbar = PxRect { x: 0, y: 60, w, h: 76 };

        let mut menu_rects = Vec::with_capacity(MENU_MAIN.len());
        let mut mx = 10;
        for item in MENU_MAIN {
            let label_len = item.text.replace('&', "").len() as i32;
            let mw = (label_len * 8 + 18).max(46);
            menu_rects.push(PxRect {
                x: mx,
                y: menu_bar.y + 3,
                w: mw,
                h: 22,
            });
            mx += mw + 4;
        }

        // Theme toggle button in right side of title bar
        let theme_toggle_rect = PxRect {
            x: (w - 94).max(160),
            y: 4,
            w: 84,
            h: 24,
        };

        // Tool buttons in Mica toolbar (2 rows)
        let mut tool_rects = Vec::with_capacity(PaintTool::ALL.len());
        for (idx, &tool) in PaintTool::ALL.iter().enumerate() {
            let col = (idx % 6) as i32;
            let row = (idx / 6) as i32;
            tool_rects.push((
                tool,
                PxRect {
                    x: 12 + col * 42,
                    y: mica_toolbar.y + 8 + row * 31,
                    w: 38,
                    h: 27,
                },
            ));
        }

        // 20-swatch Fluent color grid (10 columns x 2 rows)
        let swatch_origin_x = 280;
        let mut swatch_rects = Vec::with_capacity(FLUENT_PALETTE.len());
        for idx in 0..FLUENT_PALETTE.len() {
            let col = (idx % 10) as i32;
            let row = (idx / 10) as i32;
            swatch_rects.push((
                idx,
                PxRect {
                    x: swatch_origin_x + col * 24,
                    y: mica_toolbar.y + 14 + row * 24,
                    w: 20,
                    h: 20,
                },
            ));
        }

        // Layers side panel toggle button on right of Mica toolbar
        let layers_toggle_rect = PxRect {
            x: (w - 86).max(540),
            y: mica_toolbar.y + 18,
            w: 74,
            h: 40,
        };

        let status_h = if self.show_status_bar { 28 } else { 0 };
        let status_bar = if self.show_status_bar {
            Some(PxRect {
                x: 0,
                y: (h - status_h).max(mica_toolbar.y + mica_toolbar.h),
                w,
                h: status_h,
            })
        } else {
            None
        };

        let (zoom_out_rect, zoom_slider_rect, zoom_in_rect) = if let Some(sb) = status_bar {
            let z_in = PxRect {
                x: (sb.w - 30).max(160),
                y: sb.y + 4,
                w: 22,
                h: 20,
            };
            let z_slider = PxRect {
                x: (z_in.x - 108).max(52),
                y: sb.y + 6,
                w: 100,
                h: 16,
            };
            let z_out = PxRect {
                x: (z_slider.x - 28).max(20),
                y: sb.y + 4,
                w: 22,
                h: 20,
            };
            (Some(z_out), Some(z_slider), Some(z_in))
        } else {
            (None, None, None)
        };

        let body_y = mica_toolbar.y + mica_toolbar.h;
        let body_h = (h - body_y - status_h).max(40);

        let panel_w = if self.show_layers_panel && w >= 520 {
            240
        } else {
            0
        };
        let layers_panel = if panel_w > 0 {
            Some(PxRect {
                x: w - panel_w,
                y: body_y,
                w: panel_w,
                h: body_h,
            })
        } else {
            None
        };

        let mut add_layer_rect = None;
        let mut layer_cards = Vec::new();
        if let Some(lp) = layers_panel {
            add_layer_rect = Some(PxRect {
                x: lp.x + lp.w - 36,
                y: lp.y + 8,
                w: 26,
                h: 24,
            });

            // Display layers top-to-bottom (highest Z-index first)
            let mut cy = lp.y + 42;
            let card_h = 68;
            for layer_index in (0..self.layers.len()).rev() {
                if cy + card_h > lp.y + lp.h - 4 {
                    break;
                }
                let card_rect = PxRect {
                    x: lp.x + 10,
                    y: cy,
                    w: lp.w - 20,
                    h: card_h,
                };
                let thumb_rect = PxRect {
                    x: card_rect.x + 8,
                    y: card_rect.y + 8,
                    w: 44,
                    h: 34,
                };
                let visibility_rect = PxRect {
                    x: card_rect.x + card_rect.w - 30,
                    y: card_rect.y + 8,
                    w: 22,
                    h: 20,
                };
                let opacity_slider_rect = PxRect {
                    x: card_rect.x + 60,
                    y: card_rect.y + 28,
                    w: card_rect.w - 98,
                    h: 12,
                };
                let btn_y = card_rect.y + 46;
                let move_up_rect = PxRect {
                    x: card_rect.x + 8,
                    y: btn_y,
                    w: 24,
                    h: 16,
                };
                let move_down_rect = PxRect {
                    x: card_rect.x + 36,
                    y: btn_y,
                    w: 24,
                    h: 16,
                };
                let merge_rect = PxRect {
                    x: card_rect.x + 66,
                    y: btn_y,
                    w: 46,
                    h: 16,
                };
                let delete_rect = PxRect {
                    x: card_rect.x + card_rect.w - 34,
                    y: btn_y,
                    w: 26,
                    h: 16,
                };
                layer_cards.push(LayerCardLayout {
                    layer_index,
                    card_rect,
                    thumb_rect,
                    visibility_rect,
                    opacity_slider_rect,
                    move_up_rect,
                    move_down_rect,
                    merge_rect,
                    delete_rect,
                });
                cy += card_h + 8;
            }
        }

        let canvas_viewport = PxRect {
            x: 0,
            y: body_y,
            w: (w - panel_w).max(60),
            h: body_h,
        };

        let scaled_w = ((self.canvas_width as i64 * self.zoom_pct as i64) / 100).max(1) as i32;
        let scaled_h = ((self.canvas_height as i64 * self.zoom_pct as i64) / 100).max(1) as i32;
        let canvas_rect = PxRect {
            x: canvas_viewport.x + (canvas_viewport.w - scaled_w) / 2,
            y: canvas_viewport.y + (canvas_viewport.h - scaled_h) / 2,
            w: scaled_w,
            h: scaled_h,
        };

        let dialog_origin = self.active_dialog.as_ref().map(|dlg| {
            let ox = (w - dlg.client_size.w) / 2;
            let oy = (h - dlg.client_size.h) / 2;
            (ox.max(8), oy.max(36))
        });

        Win11PaintLayout {
            window_w: w,
            window_h: h,
            title_bar,
            menu_bar,
            menu_rects,
            mica_toolbar,
            tool_rects,
            swatch_rects,
            theme_toggle_rect,
            layers_toggle_rect,
            layers_panel,
            add_layer_rect,
            layer_cards,
            canvas_viewport,
            canvas_rect,
            status_bar,
            zoom_out_rect,
            zoom_slider_rect,
            zoom_in_rect,
            dialog_origin,
        }
    }

    /// Hit-tests window coordinates `(x, y)` against every interactive control and canvas pixel.
    pub fn hit_test(&self, width: u32, height: u32, x: i32, y: i32) -> HitRegion {
        if x < 0 || y < 0 || x >= width as i32 || y >= height as i32 {
            return HitRegion::Outside;
        }
        let layout = self.compute_layout(width, height);

        // Modal dialog takes top priority
        if let (Some(dlg), Some((ox, oy))) = (&self.active_dialog, layout.dialog_origin) {
            if let Some(ctrl_id) = dlg.hit_test_control(x - ox, y - oy) {
                return HitRegion::DialogControl {
                    dialog_id: dlg.dialog_res_id,
                    control_id: ctrl_id,
                };
            }
            return HitRegion::Background;
        }

        if layout.theme_toggle_rect.contains(x, y) {
            return HitRegion::ThemeToggle;
        }
        for (idx, r) in layout.menu_rects.iter().enumerate() {
            if r.contains(x, y) {
                return HitRegion::MenuItem(idx);
            }
        }
        for &(tool, r) in &layout.tool_rects {
            if r.contains(x, y) {
                return HitRegion::ToolButton(tool);
            }
        }
        for &(idx, r) in &layout.swatch_rects {
            if r.contains(x, y) {
                return HitRegion::ColorSwatch(idx);
            }
        }
        if layout.layers_toggle_rect.contains(x, y) {
            return HitRegion::LayersPanelToggle;
        }
        if let Some(add_r) = layout.add_layer_rect {
            if add_r.contains(x, y) {
                return HitRegion::AddLayerButton;
            }
        }
        for card in &layout.layer_cards {
            if card.visibility_rect.contains(x, y) {
                return HitRegion::LayerVisibilityToggle(card.layer_index);
            }
            if card.opacity_slider_rect.contains(x, y) {
                let rel = (x - card.opacity_slider_rect.x).clamp(0, card.opacity_slider_rect.w);
                let pct = ((rel * 100) / card.opacity_slider_rect.w.max(1)).clamp(0, 100) as u8;
                return HitRegion::LayerOpacitySlider {
                    index: card.layer_index,
                    opacity_pct: pct,
                };
            }
            if card.move_up_rect.contains(x, y) {
                return HitRegion::LayerMoveUp(card.layer_index);
            }
            if card.move_down_rect.contains(x, y) {
                return HitRegion::LayerMoveDown(card.layer_index);
            }
            if card.merge_rect.contains(x, y) {
                return HitRegion::LayerMergeDown(card.layer_index);
            }
            if card.delete_rect.contains(x, y) {
                return HitRegion::LayerDelete(card.layer_index);
            }
            if card.card_rect.contains(x, y) {
                return HitRegion::LayerSelect(card.layer_index);
            }
        }
        if let Some(r) = layout.zoom_out_rect {
            if r.contains(x, y) {
                return HitRegion::ZoomOutButton;
            }
        }
        if let Some(r) = layout.zoom_in_rect {
            if r.contains(x, y) {
                return HitRegion::ZoomInButton;
            }
        }
        if let Some(r) = layout.zoom_slider_rect {
            if r.contains(x, y) {
                let rel = (x - r.x).clamp(0, r.w);
                let zoom = (12 + (rel * (800 - 12)) / r.w.max(1)).clamp(12, 800) as u16;
                return HitRegion::ZoomSlider(zoom);
            }
        }
        if layout.canvas_viewport.contains(x, y) && layout.canvas_rect.contains(x, y) {
            let cx = (((x - layout.canvas_rect.x) as i64 * self.canvas_width as i64)
                / layout.canvas_rect.w.max(1) as i64)
                .clamp(0, self.canvas_width as i64 - 1) as i32;
            let cy = (((y - layout.canvas_rect.y) as i64 * self.canvas_height as i64)
                / layout.canvas_rect.h.max(1) as i64)
                .clamp(0, self.canvas_height as i64 - 1) as i32;
            return HitRegion::Canvas { cx, cy };
        }
        HitRegion::Background
    }

    /// Processes a primary-button click at `(x, y)` and updates the state machine.
    pub fn handle_click(&mut self, width: u32, height: u32, x: i32, y: i32) -> HitRegion {
        let hit = self.hit_test(width, height, x, y);
        match hit {
            HitRegion::DialogControl { control_id, .. } => {
                self.handle_dialog_control(control_id);
            }
            HitRegion::ThemeToggle => {
                self.toggle_theme();
            }
            HitRegion::MenuItem(idx) => {
                if self.open_menu_index == Some(idx) {
                    self.open_menu_index = None;
                } else {
                    self.open_menu_index = Some(idx);
                }
            }
            HitRegion::ToolButton(tool) => {
                self.active_tool = tool;
                self.status_message = format!("Tool: {}", tool.label());
            }
            HitRegion::ColorSwatch(idx) => {
                if let Some(&col) = FLUENT_PALETTE.get(idx) {
                    self.color1 = col;
                    self.status_message =
                        format!("Color 1: #{:02X}{:02X}{:02X}", col[0], col[1], col[2]);
                }
            }
            HitRegion::LayersPanelToggle => {
                self.show_layers_panel = !self.show_layers_panel;
            }
            HitRegion::AddLayerButton => {
                self.add_layer();
            }
            HitRegion::LayerSelect(idx) => {
                self.select_layer(idx);
            }
            HitRegion::LayerVisibilityToggle(idx) => {
                self.toggle_layer_visibility(idx);
            }
            HitRegion::LayerOpacitySlider { index, opacity_pct } => {
                self.set_layer_opacity(index, opacity_pct);
            }
            HitRegion::LayerMoveUp(idx) => {
                self.move_layer_up(idx);
            }
            HitRegion::LayerMoveDown(idx) => {
                self.move_layer_down(idx);
            }
            HitRegion::LayerMergeDown(idx) => {
                self.merge_down(idx);
            }
            HitRegion::LayerDelete(idx) => {
                self.delete_layer(idx);
            }
            HitRegion::ZoomOutButton => {
                self.zoom_out();
            }
            HitRegion::ZoomInButton => {
                self.zoom_in();
            }
            HitRegion::ZoomSlider(z) => {
                self.set_zoom(z);
            }
            HitRegion::Canvas { cx, cy } => {
                self.open_menu_index = None;
                self.paint_at(cx, cy, false);
            }
            HitRegion::Background | HitRegion::Outside => {
                self.open_menu_index = None;
            }
        }
        hit
    }

    // -----------------------------------------------------------------------
    // Windows 11 Mica / Fluent + uxtheme RGBA32 Renderer
    // -----------------------------------------------------------------------

    /// Renders the complete Windows 11 Fluent Paint window into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        if w == 0 || h == 0 {
            return buf;
        }

        let pal = self.palette();
        let layout = self.compute_layout(width, height);
        let era = ThemeEra::Win11WinUi3;

        // Fill window surround
        fill_rect(&mut buf, w, h, PxRect { x: 0, y: 0, w: w as i32, h: h as i32 }, pal.canvas_surround);

        // 1. Mica Title Bar (subtle vertical gradient)
        fill_vertical_gradient(&mut buf, w, h, layout.title_bar, pal.mica_top, pal.mica_bottom);
        let title_str = if self.modified {
            format!("{}* - Paint", self.document_name)
        } else {
            format!("{} - Paint", self.document_name)
        };
        draw_theme_text_rgba32(
            &mut buf,
            w,
            era,
            ControlState::Normal,
            14,
            9,
            &title_str,
            Some(pal.text_primary),
            layout.theme_toggle_rect.x - 8,
        );

        // Theme toggle pill button in title bar
        let theme_label = if self.effective_is_dark() { "Dark" } else { "Light" };
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            to_theme_rect(layout.theme_toggle_rect),
            Some(theme_label),
            0,
        );

        // 2. Menu Bar
        fill_rect(&mut buf, w, h, layout.menu_bar, pal.mica_bottom);
        for (idx, (item, &r)) in MENU_MAIN.iter().zip(layout.menu_rects.iter()).enumerate() {
            if self.open_menu_index == Some(idx) {
                fill_rect(&mut buf, w, h, r, pal.card_selected);
            }
            draw_theme_text_rgba32(
                &mut buf,
                w,
                era,
                ControlState::Normal,
                r.x + 8,
                r.y + 4,
                item.text,
                Some(pal.text_primary),
                r.x + r.w - 4,
            );
        }
        draw_hline(&mut buf, w, h, 0, layout.menu_bar.y + layout.menu_bar.h - 1, w as i32, pal.border);

        // 3. Mica Fluent Toolbar
        fill_rect(&mut buf, w, h, layout.mica_toolbar, pal.toolbar_bg);
        draw_hline(
            &mut buf,
            w,
            h,
            0,
            layout.mica_toolbar.y + layout.mica_toolbar.h - 1,
            w as i32,
            pal.border,
        );

        // Tool buttons
        for &(tool, r) in &layout.tool_rects {
            let state = if self.active_tool == tool {
                ControlState::Checked
            } else {
                ControlState::Normal
            };
            draw_theme_background_rgba32(
                &mut buf,
                w,
                h,
                era,
                ThemePart::Button,
                state,
                to_theme_rect(r),
                Some(tool.label()),
                0,
            );
            if self.active_tool == tool {
                draw_rect_outline(&mut buf, w, h, r, pal.accent);
            }
        }

        // Color 1 / Color 2 active swatch indicator + 20-swatch Fluent grid
        for &(idx, r) in &layout.swatch_rects {
            let col = FLUENT_PALETTE[idx];
            fill_rect(&mut buf, w, h, r, col);
            let border = if col == self.color1 {
                pal.accent
            } else {
                pal.border
            };
            draw_rect_outline(&mut buf, w, h, r, border);
        }

        // Layers side panel toggle button
        let layers_btn_state = if self.show_layers_panel {
            ControlState::Checked
        } else {
            ControlState::Normal
        };
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            era,
            ThemePart::Button,
            layers_btn_state,
            to_theme_rect(layout.layers_toggle_rect),
            Some("Layers"),
            0,
        );
        if self.show_layers_panel {
            draw_rect_outline(&mut buf, w, h, layout.layers_toggle_rect, pal.accent);
        }

        // 4. Canvas Viewport & Zoomed Composited Multi-Layer Canvas
        let composited = self.composite_canvas();
        blit_scaled_clipped(
            &mut buf,
            w,
            h,
            &composited,
            self.canvas_width as usize,
            self.canvas_height as usize,
            layout.canvas_rect,
            layout.canvas_viewport,
        );
        draw_rect_outline(&mut buf, w, h, layout.canvas_rect, pal.border);

        // Optional gridlines when zoomed >= 200%
        if self.show_gridlines && self.zoom_pct >= 200 {
            let step = (self.zoom_pct as i32 / 100).max(2);
            let grid_col = [0x80, 0x80, 0x80, 0xFF];
            let mut gx = layout.canvas_rect.x;
            while gx < layout.canvas_rect.x + layout.canvas_rect.w {
                if gx >= layout.canvas_viewport.x
                    && gx < layout.canvas_viewport.x + layout.canvas_viewport.w
                {
                    draw_vline(
                        &mut buf,
                        w,
                        h,
                        gx,
                        layout.canvas_rect.y.max(layout.canvas_viewport.y),
                        (layout.canvas_rect.y + layout.canvas_rect.h)
                            .min(layout.canvas_viewport.y + layout.canvas_viewport.h),
                        grid_col,
                    );
                }
                gx += step;
            }
        }

        // 5. Layers Side Panel (Docked right)
        if let Some(lp) = layout.layers_panel {
            fill_rect(&mut buf, w, h, lp, pal.panel_bg);
            draw_vline(&mut buf, w, h, lp.x, lp.y, lp.y + lp.h, pal.border);
            draw_theme_text_rgba32(
                &mut buf,
                w,
                era,
                ControlState::Normal,
                lp.x + 12,
                lp.y + 12,
                "Layers",
                Some(pal.text_primary),
                lp.x + lp.w - 44,
            );
            if let Some(add_r) = layout.add_layer_rect {
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(add_r),
                    Some("+"),
                    0,
                );
            }

            for card in &layout.layer_cards {
                let layer = &self.layers[card.layer_index];
                let is_active = card.layer_index == self.active_layer;
                let bg = if is_active {
                    pal.card_selected
                } else {
                    pal.card_bg
                };
                fill_rect(&mut buf, w, h, card.card_rect, bg);
                draw_rect_outline(
                    &mut buf,
                    w,
                    h,
                    card.card_rect,
                    if is_active { pal.accent } else { pal.border },
                );

                // Mini thumbnail of layer
                blit_scaled_clipped(
                    &mut buf,
                    w,
                    h,
                    &layer.pixels,
                    self.canvas_width as usize,
                    self.canvas_height as usize,
                    card.thumb_rect,
                    card.thumb_rect,
                );
                draw_rect_outline(&mut buf, w, h, card.thumb_rect, pal.border);

                // Layer name & opacity label
                let label = format!("{} ({}%)", layer.name, layer.opacity);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    card.card_rect.x + 60,
                    card.card_rect.y + 8,
                    &label,
                    pal.text_primary,
                    TextStyle::regular(11.0),
                    card.visibility_rect.x - 4,
                );

                // Visibility eye toggle button
                let vis_text = if layer.visible { "V" } else { "-" };
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    if layer.visible {
                        ControlState::Checked
                    } else {
                        ControlState::Normal
                    },
                    to_theme_rect(card.visibility_rect),
                    Some(vis_text),
                    0,
                );

                // Opacity slider bar
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::ProgressBar,
                    ControlState::Normal,
                    to_theme_rect(card.opacity_slider_rect),
                    None,
                    layer.opacity,
                );

                // Layer action buttons (Up / Down / Merge / Delete)
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(card.move_up_rect),
                    Some("^"),
                    0,
                );
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(card.move_down_rect),
                    Some("v"),
                    0,
                );
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(card.merge_rect),
                    Some("Mrg"),
                    0,
                );
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(card.delete_rect),
                    Some("X"),
                    0,
                );
            }
        }

        // 6. Status Bar with Zoom Controls
        if let Some(sb) = layout.status_bar {
            fill_rect(&mut buf, w, h, sb, pal.status_bg);
            draw_hline(&mut buf, w, h, 0, sb.y, sb.w, pal.border);
            let coords = match self.cursor_canvas_pos {
                Some((cx, cy)) => format!("{}, {}px", cx, cy),
                None => String::new(),
            };
            let info = format!(
                "{} x {}px  |  {} layers  |  {}  {}",
                self.canvas_width,
                self.canvas_height,
                self.layers.len(),
                self.status_message,
                coords
            );
            let max_info_x = layout
                .zoom_out_rect
                .map(|r| r.x - 52)
                .unwrap_or(sb.w - 10);
            draw_theme_text_rgba32(
                &mut buf,
                w,
                era,
                ControlState::Normal,
                10,
                sb.y + 7,
                &info,
                Some(pal.text_secondary),
                max_info_x,
            );

            if let (Some(z_out), Some(z_slider), Some(z_in)) =
                (layout.zoom_out_rect, layout.zoom_slider_rect, layout.zoom_in_rect)
            {
                let z_text = format!("{}%", self.zoom_pct);
                draw_theme_text_rgba32(
                    &mut buf,
                    w,
                    era,
                    ControlState::Normal,
                    z_out.x - 44,
                    sb.y + 7,
                    &z_text,
                    Some(pal.text_primary),
                    z_out.x - 4,
                );
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(z_out),
                    Some("-"),
                    0,
                );
                let pct = (((self.zoom_pct as u32).saturating_sub(12) * 100) / (800 - 12))
                    .min(100) as u8;
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::ProgressBar,
                    ControlState::Normal,
                    to_theme_rect(z_slider),
                    None,
                    pct,
                );
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    era,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(z_in),
                    Some("+"),
                    0,
                );
            }
        }

        // 7. Modal RecompDialogTree Overlay (if open)
        if let (Some(dlg), Some((ox, oy))) = (&self.active_dialog, layout.dialog_origin) {
            let dw = dlg.client_size.w.max(1) as u32;
            let dh = dlg.client_size.h.max(1) as u32;
            let frame_rect = PxRect {
                x: ox - 2,
                y: oy - 26,
                w: dw as i32 + 4,
                h: dh as i32 + 28,
            };
            fill_rect(&mut buf, w, h, frame_rect, pal.card_bg);
            draw_rect_outline(&mut buf, w, h, frame_rect, pal.accent);
            draw_theme_text_rgba32(
                &mut buf,
                w,
                era,
                ControlState::Normal,
                ox + 6,
                oy - 20,
                &dlg.title,
                Some(pal.text_primary),
                ox + dw as i32 - 6,
            );
            let dlg_rgba = dlg.render_rgba32(dw, dh, pal.card_bg);
            blit_rgba(&mut buf, w, h, &dlg_rgba, dw as usize, dh as usize, ox, oy);
        }

        buf
    }
}

// ---------------------------------------------------------------------------
// Pixel & Compositing Helpers
// ---------------------------------------------------------------------------

fn to_theme_rect(r: PxRect) -> ThemeRect {
    ThemeRect::new(r.x, r.y, r.w, r.h)
}

fn blend_straight_rgba(dst: [u8; 4], src: [u8; 4]) -> [u8; 4] {
    let sa = src[3] as u32;
    if sa == 0 {
        return dst;
    }
    if sa == 255 {
        return src;
    }
    let da = dst[3] as u32;
    let inv_sa = 255 - sa;
    let out_a = sa + (da * inv_sa + 127) / 255;
    if out_a == 0 {
        return [0, 0, 0, 0];
    }
    let blend_ch = |sc: u8, dc: u8| -> u8 {
        let num = (sc as u32) * sa * 255 + (dc as u32) * da * inv_sa;
        ((num + (out_a * 255) / 2) / (out_a * 255)).min(255) as u8
    };
    [
        blend_ch(src[0], dst[0]),
        blend_ch(src[1], dst[1]),
        blend_ch(src[2], dst[2]),
        out_a.min(255) as u8,
    ]
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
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
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    let span = r.h.max(1) as u32;
    for y in y0..y1 {
        let t = ((y as i32 - r.y).max(0) as u32).min(span);
        let lerp = |a: u8, b: u8| -> u8 {
            ((a as u32 * (span - t) + b as u32 * t) / span).min(255) as u8
        };
        let col = [
            lerp(top[0], bottom[0]),
            lerp(top[1], bottom[1]),
            lerp(top[2], bottom[2]),
            0xFF,
        ];
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn draw_hline(buf: &mut [u8], w: usize, h: usize, x0: i32, y: i32, len: i32, col: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x: x0, y, w: len, h: 1 }, col);
}

fn draw_vline(buf: &mut [u8], w: usize, h: usize, x: i32, y0: i32, y1: i32, col: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x, y: y0, w: 1, h: (y1 - y0).max(0) }, col);
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

fn blit_rgba(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    src: &[u8],
    src_w: usize,
    src_h: usize,
    ox: i32,
    oy: i32,
) {
    for sy in 0..src_h {
        let dy = oy + sy as i32;
        if dy < 0 || dy >= dst_h as i32 {
            continue;
        }
        for sx in 0..src_w {
            let dx = ox + sx as i32;
            if dx < 0 || dx >= dst_w as i32 {
                continue;
            }
            let si = (sy * src_w + sx) * 4;
            let di = (dy as usize * dst_w + dx as usize) * 4;
            dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn blit_scaled_clipped(
    dst: &mut [u8],
    dst_w: usize,
    dst_h: usize,
    src: &[u8],
    src_w: usize,
    src_h: usize,
    dest_rect: PxRect,
    clip: PxRect,
) {
    if src_w == 0 || src_h == 0 || dest_rect.w <= 0 || dest_rect.h <= 0 {
        return;
    }
    let x0 = dest_rect.x.max(clip.x).max(0);
    let y0 = dest_rect.y.max(clip.y).max(0);
    let x1 = (dest_rect.x + dest_rect.w)
        .min(clip.x + clip.w)
        .min(dst_w as i32);
    let y1 = (dest_rect.y + dest_rect.h)
        .min(clip.y + clip.h)
        .min(dst_h as i32);

    for dy in y0..y1 {
        let sy = (((dy - dest_rect.y) as usize) * src_h) / (dest_rect.h as usize);
        let sy = sy.min(src_h - 1);
        for dx in x0..x1 {
            let sx = (((dx - dest_rect.x) as usize) * src_w) / (dest_rect.w as usize);
            let sx = sx.min(src_w - 1);
            let si = (sy * src_w + sx) * 4;
            let di = (dy as usize * dst_w + dx as usize) * 4;
            let s_px = [src[si], src[si + 1], src[si + 2], src[si + 3]];
            let d_px = [dst[di], dst[di + 1], dst[di + 2], dst[di + 3]];
            let out = blend_straight_rgba(d_px, s_px);
            dst[di..di + 4].copy_from_slice(&out);
        }
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_dialogs_and_menus_are_valid() {
        assert_eq!(ALL_DIALOGS.len(), 5);
        assert_eq!(ALL_MENUS.len(), 4);
        for spec in ALL_DIALOGS {
            assert!(dialog_spec(spec.res_id).is_some());
            assert!(!spec.controls.is_empty());
            let tree = RecompDialogTree::from_spec(spec, 0x1000, DialogBaseUnits::SEGOE_UI_9);
            assert_eq!(tree.children.len(), spec.controls.len());
            assert!(tree.client_size.w > 0 && tree.client_size.h > 0);
        }
        for &(id, items) in ALL_MENUS {
            assert_eq!(menu_spec(id), Some(items));
            assert!(!items.is_empty());
        }
        assert!(ACCEL_MAIN.len() >= 8);
    }

    #[test]
    fn theme_switching_dark_light_system() {
        let mut app = Win11MsPaintRecomp::default();
        assert_eq!(app.theme, PaintTheme::Light);
        assert!(!app.effective_is_dark());
        assert_eq!(app.palette(), FluentPalette::LIGHT);

        app.toggle_theme();
        assert_eq!(app.theme, PaintTheme::Dark);
        assert!(app.effective_is_dark());
        assert_eq!(app.palette(), FluentPalette::DARK);

        app.set_theme(PaintTheme::System);
        app.system_dark_mode = true;
        assert!(app.effective_is_dark());
        app.system_dark_mode = false;
        assert!(!app.effective_is_dark());
    }

    #[test]
    fn layer_stack_opacity_visibility_and_compositing() {
        let mut app = Win11MsPaintRecomp::new(32, 32);
        assert_eq!(app.layers.len(), 1);

        // Add transparent layer 2 on top and paint pure red at (4, 4)
        let id2 = app.add_layer();
        assert_eq!(id2, 2);
        assert_eq!(app.layers.len(), 2);
        assert_eq!(app.active_layer, 1);

        app.active_tool = PaintTool::Pencil;
        app.color1 = [0xFF, 0x00, 0x00, 0xFF];
        assert!(app.paint_at(4, 4, false));

        // Full opacity -> pixel (4, 4) is pure red
        let comp_full = app.composite_canvas();
        let idx = (4 * 32 + 4) * 4;
        assert_eq!(&comp_full[idx..idx + 4], &[0xFF, 0x00, 0x00, 0xFF]);

        // 50% opacity -> red blended with white background (~255, 127, 127)
        assert!(app.set_layer_opacity(1, 50));
        let comp_half = app.composite_canvas();
        assert_eq!(comp_half[idx], 0xFF);
        assert!((120..=135).contains(&comp_half[idx + 1]));
        assert!((120..=135).contains(&comp_half[idx + 2]));

        // Hide layer 2 -> pixel reverts to white background
        assert!(app.toggle_layer_visibility(1));
        let comp_hidden = app.composite_canvas();
        assert_eq!(&comp_hidden[idx..idx + 4], &[0xFF, 0xFF, 0xFF, 0xFF]);

        // Show again and merge down into base layer
        assert!(app.toggle_layer_visibility(1));
        assert!(app.merge_down(1));
        assert_eq!(app.layers.len(), 1);
        assert_eq!(app.active_layer, 0);
        let merged = app.composite_canvas();
        assert_eq!(merged[idx], 0xFF);
        assert!((120..=135).contains(&merged[idx + 1]));
    }

    #[test]
    fn layer_reorder_duplicate_delete_and_flatten() {
        let mut app = Win11MsPaintRecomp::new(16, 16);
        app.add_layer();
        assert!(app.duplicate_active_layer().is_some());
        assert_eq!(app.layers.len(), 3);

        let top_id = app.layers[2].id;
        assert!(app.move_layer_down(2));
        assert_eq!(app.layers[1].id, top_id);
        assert!(app.move_layer_up(1));
        assert_eq!(app.layers[2].id, top_id);

        assert!(app.delete_layer(2));
        assert_eq!(app.layers.len(), 2);

        app.flatten_layers();
        assert_eq!(app.layers.len(), 1);
        // Deleting the last remaining layer is refused
        assert!(!app.delete_layer(0));
    }

    #[test]
    fn drawing_undo_redo_flood_fill_and_transforms() {
        let mut app = Win11MsPaintRecomp::new(16, 16);
        app.active_tool = PaintTool::Pencil;
        app.color1 = [0x00, 0x00, 0xFF, 0xFF];
        assert!(app.draw_line(0, 0, 15, 0, false));
        assert!(app.can_undo());

        let idx0 = 0;
        assert_eq!(&app.layers[0].pixels[idx0..idx0 + 4], &[0x00, 0x00, 0xFF, 0xFF]);

        assert!(app.undo());
        assert_eq!(&app.layers[0].pixels[idx0..idx0 + 4], &[0xFF, 0xFF, 0xFF, 0xFF]);
        assert!(app.can_redo());

        assert!(app.redo());
        assert_eq!(&app.layers[0].pixels[idx0..idx0 + 4], &[0x00, 0x00, 0xFF, 0xFF]);

        // Flood fill the rest of the white canvas with green
        app.active_tool = PaintTool::Fill;
        app.color1 = [0x00, 0xFF, 0x00, 0xFF];
        assert!(app.paint_at(8, 8, false));
        let mid_idx = (8 * 16 + 8) * 4;
        assert_eq!(&app.layers[0].pixels[mid_idx..mid_idx + 4], &[0x00, 0xFF, 0x00, 0xFF]);

        // Flip vertical moves top blue row to bottom row (y = 15)
        app.flip_vertical();
        let bot_idx = (15 * 16) * 4;
        assert_eq!(&app.layers[0].pixels[bot_idx..bot_idx + 4], &[0x00, 0x00, 0xFF, 0xFF]);
    }

    #[test]
    fn zoom_steps_and_fit_to_window() {
        let mut app = Win11MsPaintRecomp::new(200, 100);
        assert_eq!(app.zoom_pct, 100);
        assert_eq!(app.zoom_in(), 200);
        assert_eq!(app.zoom_in(), 300);
        assert_eq!(app.zoom_out(), 200);
        assert_eq!(app.zoom_out(), 100);
        assert_eq!(app.zoom_out(), 50);

        let fit = app.fit_to_window(900, 600);
        assert!(fit >= 100 && fit <= 800);
    }

    #[test]
    fn layout_geometry_and_hit_testing() {
        let mut app = Win11MsPaintRecomp::new(120, 80);
        let w = 900u32;
        let h = 600u32;
        let layout = app.compute_layout(w, h);

        assert_eq!(layout.title_bar.h, 32);
        assert_eq!(layout.menu_bar.h, 28);
        assert_eq!(layout.mica_toolbar.h, 76);
        assert!(layout.layers_panel.is_some());
        assert_eq!(layout.layer_cards.len(), 1);
        assert!(layout.status_bar.is_some());

        // Hit-test theme toggle
        let tr = layout.theme_toggle_rect;
        assert_eq!(
            app.handle_click(w, h, tr.x + 5, tr.y + 5),
            HitRegion::ThemeToggle
        );
        assert!(app.effective_is_dark());

        // Hit-test Add Layer button
        let add_r = layout.add_layer_rect.unwrap();
        assert_eq!(
            app.handle_click(w, h, add_r.x + 4, add_r.y + 4),
            HitRegion::AddLayerButton
        );
        assert_eq!(app.layers.len(), 2);

        // Hit-test opacity slider on newly added top layer
        let layout2 = app.compute_layout(w, h);
        let top_card = layout2.layer_cards[0];
        assert_eq!(top_card.layer_index, 1);
        let sr = top_card.opacity_slider_rect;
        let hit = app.handle_click(w, h, sr.x + sr.w / 2, sr.y + sr.h / 2);
        assert!(matches!(hit, HitRegion::LayerOpacitySlider { index: 1, .. }));
        assert!((45..=55).contains(&app.layers[1].opacity));

        // Hit-test zoom in button
        let z_in = layout2.zoom_in_rect.unwrap();
        assert_eq!(
            app.handle_click(w, h, z_in.x + 4, z_in.y + 4),
            HitRegion::ZoomInButton
        );
        assert_eq!(app.zoom_pct, 200);

        // Hit-test canvas click paints on active layer
        let layout3 = app.compute_layout(w, h);
        let cr = layout3.canvas_rect;
        let canvas_hit = app.handle_click(w, h, cr.x + cr.w / 2, cr.y + cr.h / 2);
        assert!(matches!(canvas_hit, HitRegion::Canvas { .. }));
    }

    #[test]
    fn modal_dialog_command_and_ok_dispatch() {
        let mut app = Win11MsPaintRecomp::new(100, 100);
        assert!(app.dispatch_command(IDM_SETTINGS_OPEN));
        assert!(app.active_dialog.is_some());

        // Select Dark theme radio and confirm OK
        assert!(app.handle_dialog_control(IDC_SETTINGS_THEME_DARK));
        assert!(app.handle_dialog_control(IDOK));
        assert!(app.active_dialog.is_none());
        assert_eq!(app.theme, PaintTheme::Dark);
    }

    #[test]
    fn rgba32_rendering_light_dark_and_dialog_overlay() {
        let mut app = Win11MsPaintRecomp::new(64, 48);
        app.add_layer();
        app.color1 = [0xED, 0x1C, 0x24, 0xFF];
        app.paint_at(10, 10, false);

        let light_frame = app.render_rgba32(800, 520);
        assert_eq!(light_frame.len(), 800 * 520 * 4);
        assert!(light_frame.chunks_exact(4).all(|px| px[3] == 0xFF));

        app.set_theme(PaintTheme::Dark);
        let dark_frame = app.render_rgba32(800, 520);
        assert_eq!(dark_frame.len(), 800 * 520 * 4);
        assert_ne!(light_frame, dark_frame);

        app.open_dialog(IDD_LAYER_PROPERTIES);
        let dlg_frame = app.render_rgba32(800, 520);
        assert_eq!(dlg_frame.len(), 800 * 520 * 4);
        assert_ne!(dark_frame, dlg_frame);
    }
}
