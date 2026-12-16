#![forbid(unsafe_code)]

//! Reassembled Windows 11 Fluent Paint (`mspaint.exe`, WinUI 3 / XAML Islands, v11.2404).
//!
//! Models the Windows 11 Paint command surface, Mica title and toolbar chrome,
//! multi-layer compositing engine with per-layer visibility and opacity, Dark/Light/System
//! Fluent theme switching, zoom viewport controls, authentic `RecompDialogSpec` templates,
//! `RecompMenuItem` hierarchies, and RGBA32 rendering through `recomp::uxtheme`.

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::uxtheme::{draw_theme_text_rgba32, ControlState, ThemeEra};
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
    Curve,
    Ellipse,
    Rectangle,
    RoundedRectangle,
    Polygon,
    Triangle,
    RightTriangle,
    Diamond,
    Pentagon,
    Hexagon,
    Arrow,
    LeftArrow,
    UpArrow,
    DownArrow,
    FourPointStar,
    Star,
    SixPointStar,
    RoundedRectCallout,
    OvalCallout,
    CloudCallout,
}

impl PaintTool {
    pub const ALL: [PaintTool; 29] = [
        Self::SelectRect,
        Self::Pencil,
        Self::Fill,
        Self::Text,
        Self::Eraser,
        Self::ColorPicker,
        Self::Magnifier,
        Self::Brush,
        Self::Line,
        Self::Curve,
        Self::Ellipse,
        Self::Rectangle,
        Self::RoundedRectangle,
        Self::Polygon,
        Self::Triangle,
        Self::RightTriangle,
        Self::Diamond,
        Self::Pentagon,
        Self::Hexagon,
        Self::Arrow,
        Self::LeftArrow,
        Self::UpArrow,
        Self::DownArrow,
        Self::FourPointStar,
        Self::Star,
        Self::SixPointStar,
        Self::RoundedRectCallout,
        Self::OvalCallout,
        Self::CloudCallout,
    ];

    pub const fn is_shape(self) -> bool {
        matches!(
            self,
            Self::Line
                | Self::Curve
                | Self::Ellipse
                | Self::Rectangle
                | Self::RoundedRectangle
                | Self::Polygon
                | Self::Triangle
                | Self::RightTriangle
                | Self::Diamond
                | Self::Pentagon
                | Self::Hexagon
                | Self::Arrow
                | Self::LeftArrow
                | Self::UpArrow
                | Self::DownArrow
                | Self::FourPointStar
                | Self::Star
                | Self::SixPointStar
                | Self::RoundedRectCallout
                | Self::OvalCallout
                | Self::CloudCallout
        )
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::SelectRect => "Select",
            Self::Pencil => "Pencil",
            Self::Fill => "Fill",
            Self::Text => "Text",
            Self::Eraser => "Eraser",
            Self::ColorPicker => "Picker",
            Self::Magnifier => "Zoom",
            Self::Brush => "Brush",
            Self::Line => "Line",
            Self::Curve => "Curve",
            Self::Ellipse => "Oval",
            Self::Rectangle => "Rect",
            Self::RoundedRectangle => "Round",
            Self::Polygon => "Poly",
            Self::Triangle => "Tri",
            Self::RightTriangle => "RTri",
            Self::Diamond => "Diam",
            Self::Pentagon => "Pent",
            Self::Hexagon => "Hex",
            Self::Arrow => "Arrow",
            Self::LeftArrow => "LArr",
            Self::UpArrow => "UArr",
            Self::DownArrow => "DArr",
            Self::FourPointStar => "Star4",
            Self::Star => "Star5",
            Self::SixPointStar => "Star6",
            Self::RoundedRectCallout => "CallR",
            Self::OvalCallout => "CallO",
            Self::CloudCallout => "CallC",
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

impl BrushKind {
    pub const ALL: [BrushKind; 8] = [
        Self::Brush,
        Self::Calligraphy,
        Self::Airbrush,
        Self::Oil,
        Self::Crayon,
        Self::Marker,
        Self::NaturalPencil,
        Self::Watercolor,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Brush => "Brush",
            Self::Calligraphy => "Callig",
            Self::Airbrush => "Airbrsh",
            Self::Oil => "Oil",
            Self::Crayon => "Crayon",
            Self::Marker => "Marker",
            Self::NaturalPencil => "Pencil",
            Self::Watercolor => "Water",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Brush => Self::Calligraphy,
            Self::Calligraphy => Self::Airbrush,
            Self::Airbrush => Self::Oil,
            Self::Oil => Self::Crayon,
            Self::Crayon => Self::Marker,
            Self::Marker => Self::NaturalPencil,
            Self::NaturalPencil => Self::Watercolor,
            Self::Watercolor => Self::Brush,
        }
    }
}

/// Layer compositing blend modes supported by the multi-layer engine.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum LayerBlendMode {
    #[default]
    Normal,
    Multiply,
    Screen,
    Overlay,
    Darken,
    Lighten,
}

impl LayerBlendMode {
    pub const ALL: [LayerBlendMode; 6] = [
        Self::Normal,
        Self::Multiply,
        Self::Screen,
        Self::Overlay,
        Self::Darken,
        Self::Lighten,
    ];

    pub const fn short_label(self) -> &'static str {
        match self {
            Self::Normal => "Nrm",
            Self::Multiply => "Mul",
            Self::Screen => "Scr",
            Self::Overlay => "Ovl",
            Self::Darken => "Drk",
            Self::Lighten => "Lgt",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Normal => Self::Multiply,
            Self::Multiply => Self::Screen,
            Self::Screen => Self::Overlay,
            Self::Overlay => Self::Darken,
            Self::Darken => Self::Lighten,
            Self::Lighten => Self::Normal,
        }
    }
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

/// In-progress interactive text box placed by `PaintTool::Text`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveTextBox {
    pub rect: PxRect,
    pub text: String,
    pub use_secondary: bool,
}

#[derive(Clone, Debug)]
struct CanvasSnapshot {
    canvas_width: u32,
    canvas_height: u32,
    layers: Vec<PaintLayer>,
    active_layer: usize,
    layer_blend_modes: std::collections::BTreeMap<u32, LayerBlendMode>,
    selection: Option<PxRect>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ClipboardBuffer {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

#[derive(Clone, Copy, Debug)]
struct MicaToolbarExtras {
    color1_rect: Option<PxRect>,
    color2_rect: Option<PxRect>,
    brush_rect: Option<PxRect>,
    size_dec_rect: Option<PxRect>,
    size_label_rect: Option<PxRect>,
    size_inc_rect: Option<PxRect>,
    undo_rect: Option<PxRect>,
    redo_rect: Option<PxRect>,
    remove_bg_rect: Option<PxRect>,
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
    MenuDropdownItem(u32),
    ToolButton(PaintTool),
    ColorSwatch(usize),
    ColorSlotSelect(u8),
    BrushCycleButton,
    StrokeSizeDecrease,
    StrokeSizeCycle,
    StrokeSizeIncrease,
    UndoButton,
    RedoButton,
    RemoveBgButton,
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
    LayerLockToggle(usize),
    LayerBlendCycle(usize),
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
    active_color_slot: u8,
    layer_blend_modes: std::collections::BTreeMap<u32, LayerBlendMode>,
    selection: Option<PxRect>,
    clipboard: Option<ClipboardBuffer>,
    drag_anchor: Option<(i32, i32)>,
    drag_last: Option<(i32, i32)>,
    drag_base: Option<Vec<u8>>,
    drag_use_secondary: bool,
    active_text: Option<ActiveTextBox>,
    previous_tool: PaintTool,
    dragging_opacity_layer: Option<usize>,
    dragging_zoom: bool,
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
            active_color_slot: 1,
            layer_blend_modes: std::collections::BTreeMap::new(),
            selection: None,
            clipboard: None,
            drag_anchor: None,
            drag_last: None,
            drag_base: None,
            drag_use_secondary: false,
            active_text: None,
            previous_tool: PaintTool::Brush,
            dragging_opacity_layer: None,
            dragging_zoom: false,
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
            layer_blend_modes: self.layer_blend_modes.clone(),
            selection: self.selection,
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
            layer_blend_modes: self.layer_blend_modes.clone(),
            selection: self.selection,
        });
        self.canvas_width = prev.canvas_width;
        self.canvas_height = prev.canvas_height;
        self.layers = prev.layers;
        self.active_layer = prev.active_layer.min(self.layers.len().saturating_sub(1));
        self.layer_blend_modes = prev.layer_blend_modes;
        self.selection = prev.selection;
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
            layer_blend_modes: self.layer_blend_modes.clone(),
            selection: self.selection,
        });
        self.canvas_width = next.canvas_width;
        self.canvas_height = next.canvas_height;
        self.layers = next.layers;
        self.active_layer = next.active_layer.min(self.layers.len().saturating_sub(1));
        self.layer_blend_modes = next.layer_blend_modes;
        self.selection = next.selection;
        self.status_message = "Redid action".to_string();
        true
    }

    // -----------------------------------------------------------------------
    // Layer Operations
    // -----------------------------------------------------------------------

    /// Returns the blend mode assigned to the layer at `index`.
    pub fn layer_blend_mode(&self, index: usize) -> LayerBlendMode {
        self.layers
            .get(index)
            .and_then(|l| self.layer_blend_modes.get(&l.id).copied())
            .unwrap_or(LayerBlendMode::Normal)
    }

    /// Assigns a compositing blend mode to the layer at `index`.
    pub fn set_layer_blend_mode(&mut self, index: usize, mode: LayerBlendMode) -> bool {
        let Some(layer) = self.layers.get(index) else {
            return false;
        };
        let id = layer.id;
        let name = layer.name.clone();
        self.push_undo();
        if mode == LayerBlendMode::Normal {
            self.layer_blend_modes.remove(&id);
        } else {
            self.layer_blend_modes.insert(id, mode);
        }
        self.modified = true;
        self.status_message = format!("{} blend: {}", name, mode.short_label());
        true
    }

    /// Toggles the lock state of the layer at `index`.
    pub fn toggle_layer_lock(&mut self, index: usize) -> bool {
        if index >= self.layers.len() {
            return false;
        }
        self.push_undo();
        let layer = &mut self.layers[index];
        layer.locked = !layer.locked;
        let state = if layer.locked { "Locked" } else { "Unlocked" };
        let name = layer.name.clone();
        self.modified = true;
        self.status_message = format!("{}: {}", name, state);
        true
    }

    /// Renames the layer at `index`.
    pub fn rename_layer(&mut self, index: usize, name: impl Into<String>) -> bool {
        if index >= self.layers.len() {
            return false;
        }
        let next = name.into();
        if next.trim().is_empty() {
            return false;
        }
        self.push_undo();
        self.layers[index].name = next.clone();
        self.modified = true;
        self.status_message = format!("Renamed layer to {}", next);
        true
    }

    /// Returns the currently active rectangular selection on the canvas, if any.
    pub fn selection(&self) -> Option<PxRect> {
        self.selection
    }

    /// Returns the active color slot (1 for Color 1, 2 for Color 2).
    pub fn active_color_slot(&self) -> u8 {
        self.active_color_slot
    }

    /// Selects which color slot (`1` or `2`) palette swatch clicks update.
    pub fn set_active_color_slot(&mut self, slot: u8) {
        self.active_color_slot = if slot == 2 { 2 } else { 1 };
        self.status_message = format!("Active color slot: Color {}", self.active_color_slot);
    }

    /// Cycles to the next Windows 11 brush tip style.
    pub fn cycle_brush_kind(&mut self) -> BrushKind {
        self.brush_kind = self.brush_kind.next();
        self.status_message = format!("Brush: {}", self.brush_kind.label());
        self.brush_kind
    }

    /// Adjusts stroke size within 1..=32 px.
    pub fn set_stroke_size(&mut self, size: u8) {
        self.stroke_size = size.clamp(1, 32);
        self.status_message = format!("Size: {}px", self.stroke_size);
    }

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
        let src_blend = self.layer_blend_modes.get(&src.id).copied();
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
        if let Some(mode) = src_blend {
            self.layer_blend_modes.insert(id, mode);
        }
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
        self.layer_blend_modes.remove(&removed.id);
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
        if index >= self.layers.len() {
            return false;
        }
        self.push_undo();
        let layer = &mut self.layers[index];
        layer.visible = !layer.visible;
        let vis = if layer.visible { "Shown" } else { "Hidden" };
        let name = layer.name.clone();
        self.modified = true;
        self.status_message = format!("{}: {}", name, vis);
        true
    }

    pub fn set_layer_opacity(&mut self, index: usize, opacity_pct: u8) -> bool {
        let clamped = opacity_pct.min(100);
        if index >= self.layers.len() {
            return false;
        }
        if self.layers[index].opacity == clamped {
            return true;
        }
        self.push_undo();
        let layer = &mut self.layers[index];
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
        let top_mode = self
            .layer_blend_modes
            .remove(&top.id)
            .unwrap_or(LayerBlendMode::Normal);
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
                let out = blend_layer_rgba(dst, src, top_mode);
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
        self.layer_blend_modes.clear();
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
            let mode = self
                .layer_blend_modes
                .get(&layer.id)
                .copied()
                .unwrap_or(LayerBlendMode::Normal);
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
                let blended = blend_layer_rgba(dst, src, mode);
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
            PaintTool::Text => {
                return self.draw_text_at(cx, cy, "Text", use_secondary);
            }
            _ => {}
        }

        if self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            self.status_message = "Active layer is locked".to_string();
            return false;
        }
        self.push_undo();
        let color = self.active_stroke_color(use_secondary);
        self.stamp_on_active_layer(cx, cy, color);
        self.modified = true;
        true
    }

    fn stamp_on_active_layer(&mut self, cx: i32, cy: i32, color: [u8; 4]) {
        let w = self.canvas_width as i32;
        let h = self.canvas_height as i32;
        let is_eraser = self.active_tool == PaintTool::Eraser;
        let is_pencil = self.active_tool == PaintTool::Pencil;
        let radius = if is_pencil {
            0i32
        } else {
            (self.stroke_size.max(1) as i32) / 2
        };
        let brush_kind = self.brush_kind;
        let layer = &mut self.layers[self.active_layer];

        for dy in -radius..=radius {
            for dx in -radius..=radius {
                let px = cx + dx;
                let py = cy + dy;
                if px < 0 || py < 0 || px >= w || py >= h {
                    continue;
                }
                let idx = (py as usize * w as usize + px as usize) * 4;
                if is_pencil || is_eraser {
                    if dx * dx + dy * dy <= radius * radius + radius {
                        layer.pixels[idx..idx + 4].copy_from_slice(&color);
                    }
                    continue;
                }

                match brush_kind {
                    BrushKind::Brush | BrushKind::Oil => {
                        if dx * dx + dy * dy <= radius * radius + radius {
                            layer.pixels[idx..idx + 4].copy_from_slice(&color);
                        }
                    }
                    BrushKind::Calligraphy => {
                        // Angled 45-degree chisel nib
                        if (dx + dy).abs() <= (radius / 2).max(1)
                            && (dx - dy).abs() <= radius.max(1) * 2
                        {
                            layer.pixels[idx..idx + 4].copy_from_slice(&color);
                        }
                    }
                    BrushKind::Airbrush => {
                        if dx * dx + dy * dy <= radius * radius + radius {
                            let hash = ((px as u32).wrapping_mul(374761393)
                                ^ (py as u32).wrapping_mul(668265263))
                                .wrapping_mul(1274126177);
                            if (hash >> 24) < 110 {
                                let dst = [
                                    layer.pixels[idx],
                                    layer.pixels[idx + 1],
                                    layer.pixels[idx + 2],
                                    layer.pixels[idx + 3],
                                ];
                                let src = [color[0], color[1], color[2], (color[3] / 2).max(1)];
                                let out = blend_straight_rgba(dst, src);
                                layer.pixels[idx..idx + 4].copy_from_slice(&out);
                            }
                        }
                    }
                    BrushKind::Marker => {
                        if dx.abs() <= radius && dy.abs() <= (radius / 2).max(1) {
                            let dst = [
                                layer.pixels[idx],
                                layer.pixels[idx + 1],
                                layer.pixels[idx + 2],
                                layer.pixels[idx + 3],
                            ];
                            let src = [color[0], color[1], color[2], ((color[3] as u32 * 160) / 255) as u8];
                            let out = blend_straight_rgba(dst, src);
                            layer.pixels[idx..idx + 4].copy_from_slice(&out);
                        }
                    }
                    BrushKind::Watercolor => {
                        let d2 = dx * dx + dy * dy;
                        let r2 = (radius * radius + radius).max(1);
                        if d2 <= r2 {
                            let falloff = ((r2 - d2) * 180 / r2).clamp(24, 180) as u32;
                            let alpha = ((color[3] as u32 * falloff) / 255) as u8;
                            let dst = [
                                layer.pixels[idx],
                                layer.pixels[idx + 1],
                                layer.pixels[idx + 2],
                                layer.pixels[idx + 3],
                            ];
                            let src = [color[0], color[1], color[2], alpha];
                            let out = blend_straight_rgba(dst, src);
                            layer.pixels[idx..idx + 4].copy_from_slice(&out);
                        }
                    }
                    BrushKind::Crayon => {
                        if dx * dx + dy * dy <= radius * radius + radius
                            && ((px + py * 3) & 1 == 0 || (dx == 0 && dy == 0))
                        {
                            layer.pixels[idx..idx + 4].copy_from_slice(&color);
                        }
                    }
                    BrushKind::NaturalPencil => {
                        if dx * dx + dy * dy <= (radius / 2).max(0) * (radius / 2).max(0) + 1 {
                            layer.pixels[idx..idx + 4].copy_from_slice(&color);
                        }
                    }
                }
            }
        }
    }

    /// Draws an axis-aligned rectangle (outline or filled) on the active layer.
    pub fn draw_rect(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        filled: bool,
        use_secondary: bool,
    ) -> bool {
        self.draw_shape(PaintTool::Rectangle, x0, y0, x1, y1, filled, use_secondary)
    }

    /// Draws an anti-aliased ellipse (outline or filled) bounded by `(x0, y0)..=(x1, y1)` on the active layer.
    pub fn draw_ellipse(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        filled: bool,
        use_secondary: bool,
    ) -> bool {
        self.draw_shape(PaintTool::Ellipse, x0, y0, x1, y1, filled, use_secondary)
    }

    /// Draws any Win11 Paint shape tool (`Line`, `Curve`, `Ellipse`, `Rectangle`,
    /// `RoundedRectangle`, `Polygon`, `Triangle`, `RightTriangle`, `Diamond`, `Arrow`, `Star`)
    /// with crisp anti-aliased geometry onto the active layer.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_shape(
        &mut self,
        shape: PaintTool,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        filled: bool,
        use_secondary: bool,
    ) -> bool {
        if !shape.is_shape() || self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            return false;
        }
        self.push_undo();
        let color = self.active_stroke_color(use_secondary);
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        let half_w = (self.stroke_size.max(1) as f32 * 0.5).max(0.55);
        let fill_opt = if filled { Some(color) } else { None };
        let layer = &mut self.layers[self.active_layer];
        render_win11_shape_aa(
            &mut layer.pixels,
            w,
            h,
            shape,
            x0 as f32 + 0.5,
            y0 as f32 + 0.5,
            x1 as f32 + 0.5,
            y1 as f32 + 0.5,
            half_w,
            Some(color),
            fill_opt,
        );
        self.modified = true;
        true
    }

    /// Draws a custom closed anti-aliased polygon from explicit vertices onto the active layer.
    pub fn draw_polygon_vertices(
        &mut self,
        vertices: &[(i32, i32)],
        filled: bool,
        use_secondary: bool,
    ) -> bool {
        if vertices.len() < 3 || self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            return false;
        }
        self.push_undo();
        let color = self.active_stroke_color(use_secondary);
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        let half_w = (self.stroke_size.max(1) as f32 * 0.5).max(0.55);
        let pts: Vec<(f32, f32)> = vertices
            .iter()
            .map(|&(x, y)| (x as f32 + 0.5, y as f32 + 0.5))
            .collect();
        let fill_opt = if filled { Some(color) } else { None };
        let layer = &mut self.layers[self.active_layer];
        draw_aa_polygon_layer(&mut layer.pixels, w, h, &pts, half_w, Some(color), fill_opt);
        self.modified = true;
        true
    }

    /// Cycles stroke size through the standard 1px, 3px, 5px, 8px presets.
    pub fn cycle_stroke_size(&mut self) -> u8 {
        let next = match self.stroke_size {
            1 => 3,
            3 => 5,
            5 => 8,
            _ => 1,
        };
        self.set_stroke_size(next);
        self.stroke_size
    }

    /// Returns the uncommitted interactive text box if one is open.
    pub fn active_text(&self) -> Option<&ActiveTextBox> {
        self.active_text.as_ref()
    }

    /// Handles a typed character into an active text box (`\x08` backspace, `\r`/`\n` newline).
    pub fn key_char(&mut self, ch: char) -> bool {
        let Some(tb) = self.active_text.as_mut() else {
            return false;
        };
        match ch {
            '\x08' => {
                tb.text.pop();
                true
            }
            '\r' | '\n' => {
                tb.text.push('\n');
                true
            }
            c if !c.is_control() => {
                tb.text.push(c);
                true
            }
            _ => false,
        }
    }

    /// Commits the active text box onto the active layer and pushes an undo snapshot.
    pub fn commit_text(&mut self) -> bool {
        let Some(tb) = self.active_text.take() else {
            return false;
        };
        if tb.text.is_empty() {
            return false;
        }
        self.draw_text_at(tb.rect.x, tb.rect.y, &tb.text, tb.use_secondary)
    }

    /// Cancels an active shape drag preview (restoring pre-drag layer pixels) or uncommitted text box.
    pub fn cancel_interaction(&mut self) -> bool {
        let mut cancelled = false;
        if let Some(base) = self.drag_base.take() {
            if let Some(layer) = self.layers.get_mut(self.active_layer) {
                if layer.pixels.len() == base.len() {
                    layer.pixels.copy_from_slice(&base);
                }
            }
            cancelled = true;
        }
        if self.drag_anchor.take().is_some() {
            cancelled = true;
        }
        self.drag_last = None;
        self.drag_use_secondary = false;
        if self.active_text.take().is_some() {
            cancelled = true;
        }
        cancelled
    }

    /// Stamps anti-aliased text onto the active layer at `(cx, cy)`.
    pub fn draw_text_at(&mut self, cx: i32, cy: i32, text: &str, use_secondary: bool) -> bool {
        if text.is_empty() || self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            return false;
        }
        self.push_undo();
        let color = self.active_stroke_color(use_secondary);
        let w = self.canvas_width as usize;
        let font_px = (self.stroke_size.max(1) as f32 * 3.0).clamp(11.0, 48.0);
        let layer = &mut self.layers[self.active_layer];
        draw_text_rgba32(
            &mut layer.pixels,
            w,
            cx,
            cy,
            text,
            color,
            TextStyle::regular(font_px),
            w as i32,
        );
        self.modified = true;
        self.status_message = format!("Stamped text at ({}, {})", cx, cy);
        true
    }

    /// Sets the active rectangular selection clamped to canvas bounds.
    pub fn select_rect(&mut self, x0: i32, y0: i32, x1: i32, y1: i32) {
        let w = self.canvas_width as i32;
        let h = self.canvas_height as i32;
        let rx0 = x0.min(x1).clamp(0, w - 1);
        let ry0 = y0.min(y1).clamp(0, h - 1);
        let rx1 = x0.max(x1).clamp(0, w - 1);
        let ry1 = y0.max(y1).clamp(0, h - 1);
        let rect = PxRect {
            x: rx0,
            y: ry0,
            w: (rx1 - rx0 + 1).max(1),
            h: (ry1 - ry0 + 1).max(1),
        };
        self.selection = Some(rect);
        self.status_message = format!("Selected {} x {} px", rect.w, rect.h);
    }

    /// Clears any active canvas selection.
    pub fn clear_selection(&mut self) {
        self.selection = None;
    }

    /// Copies the active selection (or entire active layer) to the internal clipboard.
    pub fn copy_selection(&mut self) -> bool {
        let Some(layer) = self.layers.get(self.active_layer) else {
            return false;
        };
        let rect = self.selection.unwrap_or(PxRect {
            x: 0,
            y: 0,
            w: self.canvas_width as i32,
            h: self.canvas_height as i32,
        });
        let cw = self.canvas_width as usize;
        let rw = rect.w.max(1) as usize;
        let rh = rect.h.max(1) as usize;
        let mut pixels = vec![0u8; rw * rh * 4];
        for y in 0..rh {
            let sy = (rect.y as usize + y).min(self.canvas_height as usize - 1);
            for x in 0..rw {
                let sx = (rect.x as usize + x).min(cw - 1);
                let si = (sy * cw + sx) * 4;
                let di = (y * rw + x) * 4;
                pixels[di..di + 4].copy_from_slice(&layer.pixels[si..si + 4]);
            }
        }
        self.clipboard = Some(ClipboardBuffer {
            width: rw as u32,
            height: rh as u32,
            pixels,
        });
        self.status_message = format!("Copied {} x {} px", rw, rh);
        true
    }

    /// Copies the active selection to the clipboard and clears it on the active layer.
    pub fn cut_selection(&mut self) -> bool {
        if self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            self.status_message = "Active layer is locked".to_string();
            return false;
        }
        if !self.copy_selection() {
            return false;
        }
        let rect = self.selection.unwrap_or(PxRect {
            x: 0,
            y: 0,
            w: self.canvas_width as i32,
            h: self.canvas_height as i32,
        });
        self.push_undo();
        let clear_col = if self.active_layer == 0 && !self.transparent_new_canvas {
            self.color2
        } else {
            [0, 0, 0, 0]
        };
        let cw = self.canvas_width as usize;
        let layer = &mut self.layers[self.active_layer];
        for y in rect.y.max(0)..(rect.y + rect.h).min(self.canvas_height as i32) {
            for x in rect.x.max(0)..(rect.x + rect.w).min(self.canvas_width as i32) {
                let idx = (y as usize * cw + x as usize) * 4;
                layer.pixels[idx..idx + 4].copy_from_slice(&clear_col);
            }
        }
        self.modified = true;
        self.status_message = format!("Cut {} x {} px", rect.w, rect.h);
        true
    }

    /// Pastes the internal clipboard buffer onto a new layer positioned at `(0, 0)`.
    pub fn paste_clipboard(&mut self) -> bool {
        let Some(clip) = self.clipboard.clone() else {
            return false;
        };
        self.push_undo();
        let id = self.next_layer_id;
        self.next_layer_id += 1;
        let mut layer = PaintLayer::new_transparent(
            id,
            format!("Pasted Layer {}", id),
            self.canvas_width,
            self.canvas_height,
        );
        let cw = self.canvas_width as usize;
        let ch = self.canvas_height as usize;
        let copy_w = (clip.width as usize).min(cw);
        let copy_h = (clip.height as usize).min(ch);
        for y in 0..copy_h {
            for x in 0..copy_w {
                let si = (y * clip.width as usize + x) * 4;
                let di = (y * cw + x) * 4;
                layer.pixels[di..di + 4].copy_from_slice(&clip.pixels[si..si + 4]);
            }
        }
        let insert_idx = (self.active_layer + 1).min(self.layers.len());
        self.layers.insert(insert_idx, layer);
        self.active_layer = insert_idx;
        self.selection = Some(PxRect {
            x: 0,
            y: 0,
            w: copy_w as i32,
            h: copy_h as i32,
        });
        self.modified = true;
        self.status_message = format!("Pasted {} x {} px as Layer {}", copy_w, copy_h, id);
        true
    }

    /// Removes border-connected uniform background pixels on the active layer to transparent.
    pub fn remove_background(&mut self) -> bool {
        if self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
            self.status_message = "Active layer is locked".to_string();
            return false;
        }
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        if w == 0 || h == 0 {
            return false;
        }
        self.push_undo();
        let layer = &mut self.layers[self.active_layer];
        let seed_bg = [
            layer.pixels[0],
            layer.pixels[1],
            layer.pixels[2],
            layer.pixels[3],
        ];
        if seed_bg[3] == 0 {
            self.status_message = "Background already transparent".to_string();
            return true;
        }
        let tolerance: i32 = 24;
        let mut visited = vec![false; w * h];
        let mut stack = Vec::new();
        for x in 0..w {
            stack.push((x, 0));
            if h > 1 {
                stack.push((x, h - 1));
            }
        }
        for y in 1..h.saturating_sub(1) {
            stack.push((0, y));
            if w > 1 {
                stack.push((w - 1, y));
            }
        }
        let mut cleared = 0usize;
        while let Some((x, y)) = stack.pop() {
            let flat = y * w + x;
            if visited[flat] {
                continue;
            }
            visited[flat] = true;
            let idx = flat * 4;
            let px = &layer.pixels[idx..idx + 4];
            if px[3] == 0 {
                continue;
            }
            let dr = (px[0] as i32 - seed_bg[0] as i32).abs();
            let dg = (px[1] as i32 - seed_bg[1] as i32).abs();
            let db = (px[2] as i32 - seed_bg[2] as i32).abs();
            if dr <= tolerance && dg <= tolerance && db <= tolerance {
                layer.pixels[idx..idx + 4].copy_from_slice(&[0, 0, 0, 0]);
                cleared += 1;
                if x > 0 {
                    stack.push((x - 1, y));
                }
                if x + 1 < w {
                    stack.push((x + 1, y));
                }
                if y > 0 {
                    stack.push((x, y - 1));
                }
                if y + 1 < h {
                    stack.push((x, y + 1));
                }
            }
        }
        self.modified = true;
        self.status_message = format!("Removed background ({} px cleared)", cleared);
        true
    }

    /// Rotates the canvas and all layers 90 degrees clockwise.
    pub fn rotate_90_cw(&mut self) {
        self.push_undo();
        let old_w = self.canvas_width as usize;
        let old_h = self.canvas_height as usize;
        let new_w = old_h;
        let new_h = old_w;
        for layer in &mut self.layers {
            let mut next = vec![0u8; new_w * new_h * 4];
            for y in 0..old_h {
                for x in 0..old_w {
                    let nx = old_h - 1 - y;
                    let ny = x;
                    let si = (y * old_w + x) * 4;
                    let di = (ny * new_w + nx) * 4;
                    next[di..di + 4].copy_from_slice(&layer.pixels[si..si + 4]);
                }
            }
            layer.pixels = next;
        }
        self.canvas_width = new_w as u32;
        self.canvas_height = new_h as u32;
        self.selection = None;
        self.modified = true;
        self.status_message = "Rotated 90 deg CW".to_string();
    }

    /// Rotates the canvas and all layers 90 degrees counter-clockwise.
    pub fn rotate_90_ccw(&mut self) {
        self.push_undo();
        let old_w = self.canvas_width as usize;
        let old_h = self.canvas_height as usize;
        let new_w = old_h;
        let new_h = old_w;
        for layer in &mut self.layers {
            let mut next = vec![0u8; new_w * new_h * 4];
            for y in 0..old_h {
                for x in 0..old_w {
                    let nx = y;
                    let ny = old_w - 1 - x;
                    let si = (y * old_w + x) * 4;
                    let di = (ny * new_w + nx) * 4;
                    next[di..di + 4].copy_from_slice(&layer.pixels[si..si + 4]);
                }
            }
            layer.pixels = next;
        }
        self.canvas_width = new_w as u32;
        self.canvas_height = new_h as u32;
        self.selection = None;
        self.modified = true;
        self.status_message = "Rotated 90 deg CCW".to_string();
    }

    /// Applies horizontal and vertical skew (in degrees, clamped to -60..=60) to all layers.
    pub fn skew_canvas(&mut self, deg_h: i32, deg_v: i32) {
        let dh = deg_h.clamp(-60, 60);
        let dv = deg_v.clamp(-60, 60);
        if dh == 0 && dv == 0 {
            return;
        }
        self.push_undo();
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        let tan_h = (dh as f32).to_radians().tan();
        let tan_v = (dv as f32).to_radians().tan();
        let cx = w as f32 * 0.5;
        let cy = h as f32 * 0.5;
        for layer in &mut self.layers {
            let mut next = vec![0u8; w * h * 4];
            for y in 0..h {
                for x in 0..w {
                    let sx = (x as f32 - (y as f32 - cy) * tan_h).round() as i32;
                    let sy = (y as f32 - (x as f32 - cx) * tan_v).round() as i32;
                    if sx >= 0 && sy >= 0 && sx < w as i32 && sy < h as i32 {
                        let si = (sy as usize * w + sx as usize) * 4;
                        let di = (y * w + x) * 4;
                        next[di..di + 4].copy_from_slice(&layer.pixels[si..si + 4]);
                    }
                }
            }
            layer.pixels = next;
        }
        self.modified = true;
        self.status_message = format!("Skewed canvas ({} deg H, {} deg V)", dh, dv);
    }

    /// Draws an anti-aliased line segment on the active layer.
    pub fn draw_line(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, use_secondary: bool) -> bool {
        self.draw_shape(PaintTool::Line, x0, y0, x1, y1, false, use_secondary)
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
                for c in &mut tree.children {
                    c.checked = c.control_id == IDC_PROP_UNITS_PX;
                }
            }
            IDD_RESIZE_SKEW => {
                tree.set_dlg_item_text(IDC_RESIZE_H, "100");
                tree.set_dlg_item_text(IDC_RESIZE_V, "100");
                tree.set_dlg_item_text(IDC_SKEW_H, "0");
                tree.set_dlg_item_text(IDC_SKEW_V, "0");
                for c in &mut tree.children {
                    if c.control_id == IDC_RESIZE_BY_PCT || c.control_id == IDC_RESIZE_ASPECT {
                        c.checked = true;
                    } else if c.control_id == IDC_RESIZE_BY_PX {
                        c.checked = false;
                    }
                }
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
                        let is_inches = dlg
                            .children
                            .iter()
                            .any(|c| c.control_id == IDC_PROP_UNITS_INCHES && c.checked);
                        let is_cm = dlg
                            .children
                            .iter()
                            .any(|c| c.control_id == IDC_PROP_UNITS_CM && c.checked);
                        let raw_w = dlg
                            .get_dlg_item_text(IDC_PROP_WIDTH)
                            .and_then(|s| s.parse::<f32>().ok())
                            .unwrap_or(self.canvas_width as f32);
                        let raw_h = dlg
                            .get_dlg_item_text(IDC_PROP_HEIGHT)
                            .and_then(|s| s.parse::<f32>().ok())
                            .unwrap_or(self.canvas_height as f32);
                        let scale = if is_inches {
                            96.0
                        } else if is_cm {
                            96.0 / 2.54
                        } else {
                            1.0
                        };
                        let w = (raw_w * scale).round().max(1.0) as u32;
                        let h = (raw_h * scale).round().max(1.0) as u32;
                        self.active_dialog = None;
                        self.resize_canvas(w, h);
                    }
                    IDD_RESIZE_SKEW => {
                        let by_px = dlg
                            .children
                            .iter()
                            .any(|c| c.control_id == IDC_RESIZE_BY_PX && c.checked);
                        let val_h = dlg
                            .get_dlg_item_text(IDC_RESIZE_H)
                            .and_then(|s| s.parse::<u32>().ok())
                            .unwrap_or(if by_px { self.canvas_width } else { 100 });
                        let val_v = dlg
                            .get_dlg_item_text(IDC_RESIZE_V)
                            .and_then(|s| s.parse::<u32>().ok())
                            .unwrap_or(if by_px { self.canvas_height } else { 100 });
                        let skew_h = dlg
                            .get_dlg_item_text(IDC_SKEW_H)
                            .and_then(|s| s.parse::<i32>().ok())
                            .unwrap_or(0);
                        let skew_v = dlg
                            .get_dlg_item_text(IDC_SKEW_V)
                            .and_then(|s| s.parse::<i32>().ok())
                            .unwrap_or(0);
                        let (nw, nh) = if by_px {
                            (val_h.max(1), val_v.max(1))
                        } else {
                            (
                                (self.canvas_width * val_h / 100).max(1),
                                (self.canvas_height * val_v / 100).max(1),
                            )
                        };
                        self.active_dialog = None;
                        self.resize_canvas(nw, nh);
                        if skew_h != 0 || skew_v != 0 {
                            self.skew_canvas(skew_h, skew_v);
                        }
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
                        let parsed_hex = dlg
                            .get_dlg_item_text(IDC_COLOR_HEX)
                            .and_then(parse_hex_rgb);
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
                        let rgb = if let Some(h_rgb) = parsed_hex {
                            if [r, g, b] == [self.color1[0], self.color1[1], self.color1[2]]
                                && h_rgb != [r, g, b]
                            {
                                h_rgb
                            } else {
                                [r, g, b]
                            }
                        } else {
                            [r, g, b]
                        };
                        self.active_dialog = None;
                        if self.active_color_slot == 2 {
                            self.color2 = [rgb[0], rgb[1], rgb[2], a];
                        } else {
                            self.color1 = [rgb[0], rgb[1], rgb[2], a];
                        }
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
                for c in &mut dlg.children {
                    if matches!(
                        c.control_id,
                        IDC_PROP_UNITS_INCHES | IDC_PROP_UNITS_CM | IDC_PROP_UNITS_PX
                    ) {
                        c.checked = c.control_id == IDC_PROP_UNITS_PX;
                    }
                }
                return true;
            }
            IDC_PROP_UNITS_INCHES | IDC_PROP_UNITS_CM | IDC_PROP_UNITS_PX => {
                for c in &mut dlg.children {
                    if matches!(
                        c.control_id,
                        IDC_PROP_UNITS_INCHES | IDC_PROP_UNITS_CM | IDC_PROP_UNITS_PX
                    ) {
                        c.checked = c.control_id == control_id;
                    }
                }
                return true;
            }
            IDC_RESIZE_BY_PCT | IDC_RESIZE_BY_PX => {
                for c in &mut dlg.children {
                    if matches!(c.control_id, IDC_RESIZE_BY_PCT | IDC_RESIZE_BY_PX) {
                        c.checked = c.control_id == control_id;
                    }
                }
                if control_id == IDC_RESIZE_BY_PX {
                    dlg.set_dlg_item_text(IDC_RESIZE_H, self.canvas_width.to_string());
                    dlg.set_dlg_item_text(IDC_RESIZE_V, self.canvas_height.to_string());
                } else {
                    dlg.set_dlg_item_text(IDC_RESIZE_H, "100");
                    dlg.set_dlg_item_text(IDC_RESIZE_V, "100");
                }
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
            IDC_SETTINGS_TRANSPARENT_BG
            | IDC_LAYER_VISIBLE
            | IDC_LAYER_LOCKED
            | IDC_RESIZE_ASPECT => {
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
                self.layer_blend_modes.clear();
                self.selection = None;
                self.active_layer = 0;
                self.next_layer_id = 2;
                self.document_name = "Untitled".to_string();
                self.modified = false;
                self.status_message = "Created new canvas".to_string();
                true
            }
            IDM_FILE_OPEN => {
                self.push_undo();
                self.document_name = "Sample.png".to_string();
                self.modified = false;
                self.status_message = "Opened Sample.png".to_string();
                true
            }
            IDM_FILE_SAVE | IDM_FILE_SAVE_AS_PNG | IDM_FILE_SAVE_AS_JPG | IDM_FILE_SAVE_AS_BMP => {
                self.modified = false;
                let ext = match cmd_id {
                    IDM_FILE_SAVE_AS_JPG => "JPEG",
                    IDM_FILE_SAVE_AS_BMP => "BMP",
                    _ => "PNG",
                };
                self.status_message = format!("Saved {} ({})", self.document_name, ext);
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
            IDM_EDIT_CUT => self.cut_selection(),
            IDM_EDIT_COPY => self.copy_selection(),
            IDM_EDIT_PASTE => self.paste_clipboard(),
            IDM_EDIT_SELECT_ALL => {
                self.select_rect(
                    0,
                    0,
                    self.canvas_width as i32 - 1,
                    self.canvas_height as i32 - 1,
                );
                true
            }
            IDM_EDIT_RESIZE_SKEW => self.open_dialog(IDD_RESIZE_SKEW),
            IDM_EDIT_ROTATE_90_CW => {
                self.rotate_90_cw();
                true
            }
            IDM_EDIT_ROTATE_90_CCW => {
                self.rotate_90_ccw();
                true
            }
            IDM_EDIT_FLIP_H => {
                self.flip_horizontal();
                true
            }
            IDM_EDIT_FLIP_V => {
                self.flip_vertical();
                true
            }
            IDM_EDIT_REMOVE_BG => self.remove_background(),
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

    /// Dispatches a keyboard accelerator (`virt` flags + virtual key code) against `ACCEL_MAIN`
    /// and standard Win11 Paint editing shortcuts.
    pub fn handle_accelerator(&mut self, virt: u16, key: u16) -> bool {
        for accel in ACCEL_MAIN {
            if accel.virt == virt && accel.key == key {
                return self.dispatch_command(accel.cmd as u32);
            }
        }
        let ctrl_only = virt == (FVIRTKEY | FCONTROL);
        if ctrl_only {
            match key as u8 {
                b'C' => return self.dispatch_command(IDM_EDIT_COPY),
                b'X' => return self.dispatch_command(IDM_EDIT_CUT),
                b'V' => return self.dispatch_command(IDM_EDIT_PASTE),
                b'A' => return self.dispatch_command(IDM_EDIT_SELECT_ALL),
                b'O' => return self.dispatch_command(IDM_FILE_OPEN),
                b'0' => return self.dispatch_command(IDM_VIEW_ZOOM_100),
                b'+' | b'=' => return self.dispatch_command(IDM_VIEW_ZOOM_IN),
                b'-' => return self.dispatch_command(IDM_VIEW_ZOOM_OUT),
                _ => {}
            }
        }
        // F11 fullscreen toggle
        if virt == FVIRTKEY && key == 0x7A {
            return self.dispatch_command(IDM_VIEW_FULLSCREEN);
        }
        false
    }

    fn mica_toolbar_extras(&self, layout: &Win11PaintLayout) -> MicaToolbarExtras {
        let tb_y = layout.mica_toolbar.y;
        let max_x = layout.layers_toggle_rect.x - 6;

        let (color1_rect, color2_rect) = if 524 + 22 <= max_x {
            (
                Some(PxRect { x: 524, y: tb_y + 12, w: 22, h: 22 }),
                Some(PxRect { x: 524, y: tb_y + 38, w: 22, h: 22 }),
            )
        } else {
            (None, None)
        };

        let (brush_rect, size_dec_rect, size_label_rect, size_inc_rect) = if 552 + 72 <= max_x {
            (
                Some(PxRect { x: 552, y: tb_y + 12, w: 72, h: 24 }),
                Some(PxRect { x: 552, y: tb_y + 40, w: 20, h: 22 }),
                Some(PxRect { x: 574, y: tb_y + 40, w: 28, h: 22 }),
                Some(PxRect { x: 604, y: tb_y + 40, w: 20, h: 22 }),
            )
        } else {
            (None, None, None, None)
        };

        let (undo_rect, redo_rect, remove_bg_rect) = if 630 + 76 <= max_x {
            (
                Some(PxRect { x: 630, y: tb_y + 12, w: 36, h: 24 }),
                Some(PxRect { x: 670, y: tb_y + 12, w: 36, h: 24 }),
                Some(PxRect { x: 630, y: tb_y + 40, w: 76, h: 22 }),
            )
        } else {
            (None, None, None)
        };

        MicaToolbarExtras {
            color1_rect,
            color2_rect,
            brush_rect,
            size_dec_rect,
            size_label_rect,
            size_inc_rect,
            undo_rect,
            redo_rect,
            remove_bg_rect,
        }
    }

    fn layer_card_extra_rects(card: &LayerCardLayout) -> (PxRect, PxRect) {
        let btn_y = card.move_up_rect.y;
        let lock_rect = PxRect {
            x: card.card_rect.x + 116,
            y: btn_y,
            w: 24,
            h: 16,
        };
        let blend_rect = PxRect {
            x: card.card_rect.x + 144,
            y: btn_y,
            w: 38,
            h: 16,
        };
        (lock_rect, blend_rect)
    }

    fn open_menu_dropdown_rects(
        &self,
        layout: &Win11PaintLayout,
    ) -> Option<(PxRect, Vec<(PxRect, &'static RecompMenuItem)>)> {
        let idx = self.open_menu_index?;
        let menu = MENU_MAIN.get(idx)?;
        let anchor = layout.menu_rects.get(idx)?;
        let popup_w = 196;
        let popup_x = anchor.x.min((layout.window_w - popup_w - 4).max(4));
        let popup_y = layout.menu_bar.y + layout.menu_bar.h;
        let mut cy = popup_y + 4;
        let mut items = Vec::with_capacity(menu.children.len());
        for child in menu.children {
            let item_h = if (child.flags & MF_SEPARATOR) != 0 {
                8
            } else {
                22
            };
            items.push((
                PxRect {
                    x: popup_x + 4,
                    y: cy,
                    w: popup_w - 8,
                    h: item_h,
                },
                child,
            ));
            cy += item_h;
        }
        let popup_rect = PxRect {
            x: popup_x,
            y: popup_y,
            w: popup_w,
            h: (cy - popup_y) + 4,
        };
        Some((popup_rect, items))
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

        // Tool buttons (8 core tools: 4 cols x 2 rows) and Shape buttons (21 shapes: 7 cols x 3 rows)
        let mut tool_rects = Vec::with_capacity(PaintTool::ALL.len());
        let mut core_idx = 0i32;
        let mut shape_idx = 0i32;
        for &tool in &PaintTool::ALL {
            if !tool.is_shape() {
                let col = core_idx % 4;
                let row = core_idx / 4;
                tool_rects.push((
                    tool,
                    PxRect {
                        x: 10 + col * 28,
                        y: mica_toolbar.y + 6 + row * 28,
                        w: 26,
                        h: 26,
                    },
                ));
                core_idx += 1;
            } else {
                let col = shape_idx % 7;
                let row = shape_idx / 7;
                tool_rects.push((
                    tool,
                    PxRect {
                        x: 130 + col * 20,
                        y: mica_toolbar.y + 6 + row * 21,
                        w: 18,
                        h: 19,
                    },
                ));
                shape_idx += 1;
            }
        }

        // 20-swatch Fluent color grid (10 columns x 2 rows)
        let swatch_origin_x = 282;
        let mut swatch_rects = Vec::with_capacity(FLUENT_PALETTE.len());
        for idx in 0..FLUENT_PALETTE.len() {
            let col = (idx % 10) as i32;
            let row = (idx / 10) as i32;
            swatch_rects.push((
                idx,
                PxRect {
                    x: swatch_origin_x + col * 24,
                    y: mica_toolbar.y + 10 + row * 24,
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

        // Open menu dropdown takes priority over toolbar and canvas
        if let Some((popup_rect, items)) = self.open_menu_dropdown_rects(&layout) {
            if popup_rect.contains(x, y) {
                for (ir, item) in items {
                    if (item.flags & MF_SEPARATOR) == 0 && item.id != 0 && ir.contains(x, y) {
                        return HitRegion::MenuDropdownItem(item.id);
                    }
                }
                return HitRegion::Background;
            }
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
        let extras = self.mica_toolbar_extras(&layout);
        if extras.color1_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::ColorSlotSelect(1);
        }
        if extras.color2_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::ColorSlotSelect(2);
        }
        if extras.brush_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::BrushCycleButton;
        }
        if extras.size_dec_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::StrokeSizeDecrease;
        }
        if extras.size_label_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::StrokeSizeCycle;
        }
        if extras.size_inc_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::StrokeSizeIncrease;
        }
        if extras.undo_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::UndoButton;
        }
        if extras.redo_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::RedoButton;
        }
        if extras.remove_bg_rect.is_some_and(|r| r.contains(x, y)) {
            return HitRegion::RemoveBgButton;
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
            let (lock_rect, blend_rect) = Self::layer_card_extra_rects(card);
            if lock_rect.contains(x, y) {
                return HitRegion::LayerLockToggle(card.layer_index);
            }
            if blend_rect.contains(x, y) {
                return HitRegion::LayerBlendCycle(card.layer_index);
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
            HitRegion::MenuDropdownItem(cmd_id) => {
                self.dispatch_command(cmd_id);
            }
            HitRegion::ThemeToggle => {
                self.open_menu_index = None;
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
                self.open_menu_index = None;
                if self.active_tool == PaintTool::Text && tool != PaintTool::Text {
                    let _ = self.commit_text();
                }
                if self.active_tool != PaintTool::ColorPicker && self.active_tool != tool {
                    self.previous_tool = self.active_tool;
                }
                self.active_tool = tool;
                self.status_message = format!("Tool: {}", tool.label());
            }
            HitRegion::ColorSwatch(idx) => {
                self.open_menu_index = None;
                if let Some(&col) = FLUENT_PALETTE.get(idx) {
                    if self.active_color_slot == 2 {
                        self.color2 = col;
                        self.status_message =
                            format!("Color 2: #{:02X}{:02X}{:02X}", col[0], col[1], col[2]);
                    } else {
                        self.color1 = col;
                        self.status_message =
                            format!("Color 1: #{:02X}{:02X}{:02X}", col[0], col[1], col[2]);
                    }
                }
            }
            HitRegion::ColorSlotSelect(slot) => {
                self.open_menu_index = None;
                self.set_active_color_slot(slot);
            }
            HitRegion::BrushCycleButton => {
                self.open_menu_index = None;
                self.cycle_brush_kind();
            }
            HitRegion::StrokeSizeDecrease => {
                self.open_menu_index = None;
                self.set_stroke_size(self.stroke_size.saturating_sub(1).max(1));
            }
            HitRegion::StrokeSizeCycle => {
                self.open_menu_index = None;
                self.cycle_stroke_size();
            }
            HitRegion::StrokeSizeIncrease => {
                self.open_menu_index = None;
                self.set_stroke_size(self.stroke_size.saturating_add(1).min(32));
            }
            HitRegion::UndoButton => {
                self.open_menu_index = None;
                self.undo();
            }
            HitRegion::RedoButton => {
                self.open_menu_index = None;
                self.redo();
            }
            HitRegion::RemoveBgButton => {
                self.open_menu_index = None;
                self.remove_background();
            }
            HitRegion::LayersPanelToggle => {
                self.open_menu_index = None;
                self.show_layers_panel = !self.show_layers_panel;
            }
            HitRegion::AddLayerButton => {
                self.open_menu_index = None;
                self.add_layer();
            }
            HitRegion::LayerSelect(idx) => {
                self.open_menu_index = None;
                self.select_layer(idx);
            }
            HitRegion::LayerVisibilityToggle(idx) => {
                self.open_menu_index = None;
                self.toggle_layer_visibility(idx);
            }
            HitRegion::LayerOpacitySlider { index, opacity_pct } => {
                self.open_menu_index = None;
                self.set_layer_opacity(index, opacity_pct);
            }
            HitRegion::LayerMoveUp(idx) => {
                self.open_menu_index = None;
                self.move_layer_up(idx);
            }
            HitRegion::LayerMoveDown(idx) => {
                self.open_menu_index = None;
                self.move_layer_down(idx);
            }
            HitRegion::LayerMergeDown(idx) => {
                self.open_menu_index = None;
                self.merge_down(idx);
            }
            HitRegion::LayerLockToggle(idx) => {
                self.open_menu_index = None;
                self.toggle_layer_lock(idx);
            }
            HitRegion::LayerBlendCycle(idx) => {
                self.open_menu_index = None;
                let next_mode = self.layer_blend_mode(idx).next();
                self.set_layer_blend_mode(idx, next_mode);
            }
            HitRegion::LayerDelete(idx) => {
                self.open_menu_index = None;
                self.delete_layer(idx);
            }
            HitRegion::ZoomOutButton => {
                self.open_menu_index = None;
                self.zoom_out();
            }
            HitRegion::ZoomInButton => {
                self.open_menu_index = None;
                self.zoom_in();
            }
            HitRegion::ZoomSlider(z) => {
                self.open_menu_index = None;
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

    /// Processes a secondary (right-button) click at `(x, y)` for Color 2 selection,
    /// secondary painting, and magnifier zoom-out.
    pub fn handle_secondary_click(&mut self, width: u32, height: u32, x: i32, y: i32) -> HitRegion {
        let hit = self.hit_test(width, height, x, y);
        self.open_menu_index = None;
        match hit {
            HitRegion::ColorSwatch(idx) => {
                if let Some(&col) = FLUENT_PALETTE.get(idx) {
                    self.color2 = col;
                    self.status_message =
                        format!("Color 2: #{:02X}{:02X}{:02X}", col[0], col[1], col[2]);
                }
            }
            HitRegion::Canvas { cx, cy } => {
                self.paint_at(cx, cy, true);
            }
            _ => {}
        }
        hit
    }

    /// Begins a pointer press / drag gesture at window coordinates `(x, y)`.
    pub fn handle_pointer_down(&mut self, width: u32, height: u32, x: i32, y: i32) -> HitRegion {
        let hit = self.hit_test(width, height, x, y);
        self.drag_anchor = None;
        self.drag_last = None;
        self.drag_base = None;
        self.drag_use_secondary = false;
        self.dragging_opacity_layer = None;
        self.dragging_zoom = false;

        match hit {
            HitRegion::Canvas { cx, cy } => {
                self.open_menu_index = None;
                self.cursor_canvas_pos = Some((cx, cy));
                if let Some(ref tb) = self.active_text {
                    if !tb.rect.contains(cx, cy) {
                        let _ = self.commit_text();
                    } else if self.active_tool == PaintTool::Text {
                        return hit;
                    }
                }
                if self.active_tool.is_shape() {
                    if !self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
                        let base = self.layers[self.active_layer].pixels.clone();
                        self.drag_base = Some(base);
                        let color = self.active_stroke_color(false);
                        let w = self.canvas_width as usize;
                        let h = self.canvas_height as usize;
                        let half_w = (self.stroke_size.max(1) as f32 * 0.5).max(0.55);
                        let shape = self.active_tool;
                        render_win11_shape_aa(
                            &mut self.layers[self.active_layer].pixels,
                            w,
                            h,
                            shape,
                            cx as f32 + 0.5,
                            cy as f32 + 0.5,
                            cx as f32 + 0.5,
                            cy as f32 + 0.5,
                            half_w,
                            Some(color),
                            None,
                        );
                    }
                    self.drag_anchor = Some((cx, cy));
                    self.drag_last = Some((cx, cy));
                } else if matches!(self.active_tool, PaintTool::SelectRect | PaintTool::Text) {
                    self.drag_anchor = Some((cx, cy));
                    self.drag_last = Some((cx, cy));
                } else {
                    self.paint_at(cx, cy, false);
                    self.drag_anchor = Some((cx, cy));
                    self.drag_last = Some((cx, cy));
                }
                hit
            }
            HitRegion::LayerOpacitySlider { index, opacity_pct } => {
                self.dragging_opacity_layer = Some(index);
                self.set_layer_opacity(index, opacity_pct);
                hit
            }
            HitRegion::ZoomSlider(z) => {
                self.dragging_zoom = true;
                self.set_zoom(z);
                hit
            }
            _ => self.handle_click(width, height, x, y),
        }
    }

    /// Continues an active pointer drag gesture at window coordinates `(x, y)`.
    pub fn handle_pointer_move(&mut self, width: u32, height: u32, x: i32, y: i32) {
        let layout = self.compute_layout(width, height);
        if let Some(layer_idx) = self.dragging_opacity_layer {
            if let Some(card) = layout.layer_cards.iter().find(|c| c.layer_index == layer_idx) {
                let rel = (x - card.opacity_slider_rect.x).clamp(0, card.opacity_slider_rect.w);
                let pct = ((rel * 100) / card.opacity_slider_rect.w.max(1)).clamp(0, 100) as u8;
                if let Some(layer) = self.layers.get_mut(layer_idx) {
                    layer.opacity = pct;
                    self.modified = true;
                    self.status_message = format!("{} opacity: {}%", layer.name, pct);
                }
            }
            return;
        }
        if self.dragging_zoom {
            if let Some(r) = layout.zoom_slider_rect {
                let rel = (x - r.x).clamp(0, r.w);
                let zoom = (12 + (rel * (800 - 12)) / r.w.max(1)).clamp(12, 800) as u16;
                self.set_zoom(zoom);
            }
            return;
        }
        if let HitRegion::Canvas { cx, cy } = self.hit_test(width, height, x, y) {
            self.cursor_canvas_pos = Some((cx, cy));
            if let Some((lx, ly)) = self.drag_last {
                match self.active_tool {
                    PaintTool::Brush | PaintTool::Pencil | PaintTool::Eraser => {
                        if !self.layers.get(self.active_layer).is_none_or(|l| l.locked) {
                            let color = self.active_stroke_color(self.drag_use_secondary);
                            let steps = (cx - lx).abs().max((cy - ly).abs()).max(1);
                            for s in 1..=steps {
                                let ix = lx + ((cx - lx) * s) / steps;
                                let iy = ly + ((cy - ly) * s) / steps;
                                self.stamp_on_active_layer(ix, iy, color);
                            }
                            self.modified = true;
                        }
                    }
                    PaintTool::SelectRect => {
                        if let Some((ax, ay)) = self.drag_anchor {
                            self.select_rect(ax, ay, cx, cy);
                        }
                    }
                    tool if tool.is_shape() => {
                        if let (Some((ax, ay)), Some(ref base)) =
                            (self.drag_anchor, self.drag_base.as_ref())
                        {
                            if let Some(layer) = self.layers.get_mut(self.active_layer) {
                                if !layer.locked && layer.pixels.len() == base.len() {
                                    layer.pixels.copy_from_slice(base);
                                    let color = self.active_stroke_color(self.drag_use_secondary);
                                    let w = self.canvas_width as usize;
                                    let h = self.canvas_height as usize;
                                    let half_w = (self.stroke_size.max(1) as f32 * 0.5).max(0.55);
                                    render_win11_shape_aa(
                                        &mut self.layers[self.active_layer].pixels,
                                        w,
                                        h,
                                        tool,
                                        ax as f32 + 0.5,
                                        ay as f32 + 0.5,
                                        cx as f32 + 0.5,
                                        cy as f32 + 0.5,
                                        half_w,
                                        Some(color),
                                        None,
                                    );
                                }
                            }
                        }
                    }
                    _ => {}
                }
                self.drag_last = Some((cx, cy));
            }
        }
    }

    /// Completes an active pointer drag gesture at window coordinates `(x, y)`.
    pub fn handle_pointer_up(&mut self, width: u32, height: u32, x: i32, y: i32) {
        self.dragging_opacity_layer = None;
        self.dragging_zoom = false;
        let Some((ax, ay)) = self.drag_anchor.take() else {
            self.drag_last = None;
            self.drag_base = None;
            return;
        };
        let end = match self.hit_test(width, height, x, y) {
            HitRegion::Canvas { cx, cy } => (cx, cy),
            _ => self.drag_last.unwrap_or((ax, ay)),
        };
        self.drag_last = None;
        let use_sec = self.drag_use_secondary;
        self.drag_use_secondary = false;
        if self.active_tool.is_shape() {
            if let Some(base) = self.drag_base.take() {
                if let Some(layer) = self.layers.get_mut(self.active_layer) {
                    if layer.pixels.len() == base.len() {
                        layer.pixels.copy_from_slice(&base);
                    }
                }
            }
            self.draw_shape(self.active_tool, ax, ay, end.0, end.1, false, use_sec);
        } else if self.active_tool == PaintTool::SelectRect {
            self.select_rect(ax, ay, end.0, end.1);
        } else if self.active_tool == PaintTool::ColorPicker {
            self.active_tool = self.previous_tool;
        } else if self.active_tool == PaintTool::Text {
            let x0 = ax.min(end.0).clamp(0, self.canvas_width.saturating_sub(1) as i32);
            let y0 = ay.min(end.1).clamp(0, self.canvas_height.saturating_sub(1) as i32);
            let rw = (ax - end.0).abs().max(80).min(self.canvas_width as i32 - x0).max(16);
            let rh = (ay - end.1).abs().max(24).min(self.canvas_height as i32 - y0).max(16);
            self.active_text = Some(ActiveTextBox {
                rect: PxRect {
                    x: x0,
                    y: y0,
                    w: rw,
                    h: rh,
                },
                text: String::new(),
                use_secondary: use_sec,
            });
            self.status_message = format!("Text box placed at ({}, {})", x0, y0);
        }
        self.drag_base = None;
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
        let is_dark = self.effective_is_dark();
        let layout = self.compute_layout(width, height);
        let extras = self.mica_toolbar_extras(&layout);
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
        let theme_label = if is_dark { "Dark" } else { "Light" };
        draw_fluent_button(
            &mut buf,
            w,
            h,
            era,
            &pal,
            is_dark,
            layout.theme_toggle_rect,
            theme_label,
            false,
        );

        // 2. Menu Bar
        fill_rect(&mut buf, w, h, layout.menu_bar, pal.mica_bottom);
        for (idx, (item, &r)) in MENU_MAIN.iter().zip(layout.menu_rects.iter()).enumerate() {
            if self.open_menu_index == Some(idx) {
                fill_rect(&mut buf, w, h, r, pal.card_selected);
                draw_rect_outline(&mut buf, w, h, r, pal.accent);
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

        // 3. Mica Fluent Toolbar (subtle Mica elevation gradient + group dividers)
        fill_vertical_gradient(
            &mut buf,
            w,
            h,
            layout.mica_toolbar,
            pal.toolbar_bg,
            pal.mica_bottom,
        );
        draw_hline(
            &mut buf,
            w,
            h,
            0,
            layout.mica_toolbar.y + layout.mica_toolbar.h - 1,
            w as i32,
            pal.border,
        );
        // Subtle vertical dividers between Tools, Shapes, and Colors
        draw_vline(
            &mut buf,
            w,
            h,
            124,
            layout.mica_toolbar.y + 8,
            layout.mica_toolbar.y + layout.mica_toolbar.h - 8,
            pal.border,
        );
        draw_vline(
            &mut buf,
            w,
            h,
            276,
            layout.mica_toolbar.y + 8,
            layout.mica_toolbar.y + layout.mica_toolbar.h - 8,
            pal.border,
        );

        // Tool & Shape buttons with subtle rounded Fluent pills and crisp anti-aliased 14-16px glyphs
        for &(tool, r) in &layout.tool_rects {
            let active = self.active_tool == tool;
            draw_fluent_pill(&mut buf, w, h, &pal, r, active, 4.0);
            draw_win11_tool_icon(&mut buf, w, h, tool, r, &pal, active);
        }
        let group_y = layout.mica_toolbar.y + 62;
        draw_text_rgba32(
            &mut buf,
            w,
            48,
            group_y,
            "Tools",
            pal.text_secondary,
            TextStyle::regular(10.0),
            122,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            182,
            group_y,
            "Shapes",
            pal.text_secondary,
            TextStyle::regular(10.0),
            274,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            382,
            group_y,
            "Colors",
            pal.text_secondary,
            TextStyle::regular(10.0),
            518,
        );

        // 20-swatch Fluent grid
        for &(idx, r) in &layout.swatch_rects {
            let col = FLUENT_PALETTE[idx];
            fill_rect(&mut buf, w, h, r, col);
            let border = if (self.active_color_slot == 1 && col == self.color1)
                || (self.active_color_slot == 2 && col == self.color2)
            {
                pal.accent
            } else {
                pal.border
            };
            draw_rect_outline(&mut buf, w, h, r, border);
        }

        // Active Color 1 / Color 2 chips
        if let (Some(c1_r), Some(c2_r)) = (extras.color1_rect, extras.color2_rect) {
            fill_rect(&mut buf, w, h, c1_r, self.color1);
            draw_rect_outline(
                &mut buf,
                w,
                h,
                c1_r,
                if self.active_color_slot == 1 {
                    pal.accent
                } else {
                    pal.border
                },
            );
            fill_rect(&mut buf, w, h, c2_r, self.color2);
            draw_rect_outline(
                &mut buf,
                w,
                h,
                c2_r,
                if self.active_color_slot == 2 {
                    pal.accent
                } else {
                    pal.border
                },
            );
        }

        // Brush kind pill + stroke size stepper
        if let (Some(br), Some(dec_r), Some(lbl_r), Some(inc_r)) = (
            extras.brush_rect,
            extras.size_dec_rect,
            extras.size_label_rect,
            extras.size_inc_rect,
        ) {
            draw_vline(
                &mut buf,
                w,
                h,
                br.x - 4,
                layout.mica_toolbar.y + 8,
                layout.mica_toolbar.y + layout.mica_toolbar.h - 8,
                pal.border,
            );
            draw_fluent_button(
                &mut buf,
                w,
                h,
                era,
                &pal,
                is_dark,
                br,
                self.brush_kind.label(),
                false,
            );
            draw_fluent_button(&mut buf, w, h, era, &pal, is_dark, dec_r, "-", false);
            draw_win11_size_bars(&mut buf, w, h, lbl_r, &pal, self.stroke_size as u32);
            draw_fluent_button(&mut buf, w, h, era, &pal, is_dark, inc_r, "+", false);
        }

        // Quick Undo / Redo / Remove Background actions
        if let (Some(ur), Some(rr), Some(bg_r)) =
            (extras.undo_rect, extras.redo_rect, extras.remove_bg_rect)
        {
            draw_vline(
                &mut buf,
                w,
                h,
                ur.x - 4,
                layout.mica_toolbar.y + 8,
                layout.mica_toolbar.y + layout.mica_toolbar.h - 8,
                pal.border,
            );
            draw_fluent_button(&mut buf, w, h, era, &pal, is_dark, ur, "Undo", self.can_undo());
            draw_fluent_button(&mut buf, w, h, era, &pal, is_dark, rr, "Redo", self.can_redo());
            draw_fluent_button(&mut buf, w, h, era, &pal, is_dark, bg_r, "Remove BG", false);
        }

        // Layers side panel toggle button with stacked-layers diamond vector icon + active state
        draw_fluent_pill(&mut buf, w, h, &pal, layout.layers_toggle_rect, self.show_layers_panel, 5.0);
        if self.show_layers_panel {
            let bar_w = (layout.layers_toggle_rect.w / 2).max(16);
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: layout.layers_toggle_rect.x + (layout.layers_toggle_rect.w - bar_w) / 2,
                    y: layout.layers_toggle_rect.y + layout.layers_toggle_rect.h - 3,
                    w: bar_w,
                    h: 2,
                },
                pal.accent,
            );
        }
        draw_win11_layers_icon(
            &mut buf,
            w,
            h,
            PxRect {
                x: layout.layers_toggle_rect.x,
                y: layout.layers_toggle_rect.y + 2,
                w: layout.layers_toggle_rect.w,
                h: 24,
            },
            &pal,
            self.show_layers_panel,
        );
        let layers_label = format!("Layers ({})", self.layers.len());
        draw_text_rgba32(
            &mut buf,
            w,
            layout.layers_toggle_rect.x + 10,
            layout.layers_toggle_rect.y + 26,
            &layers_label,
            pal.text_primary,
            TextStyle::regular(9.5),
            layout.layers_toggle_rect.x + layout.layers_toggle_rect.w - 3,
        );

        // 4. Canvas Viewport & Zoomed Composited Multi-Layer Canvas
        let shadow_col = if is_dark {
            [0x10, 0x10, 0x12, 0xFF]
        } else {
            [0xC8, 0xCE, 0xD8, 0xFF]
        };
        let shadow_rect = PxRect {
            x: layout.canvas_rect.x + 3,
            y: layout.canvas_rect.y + 3,
            w: layout.canvas_rect.w,
            h: layout.canvas_rect.h,
        };
        fill_rect_clipped(&mut buf, w, h, shadow_rect, layout.canvas_viewport, shadow_col);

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

        // Optional gridlines (both vertical & horizontal) when zoomed >= 200%
        if self.show_gridlines && self.zoom_pct >= 200 {
            let step = (self.zoom_pct as i32 / 100).max(2);
            let grid_col = [0x80, 0x80, 0x80, 0xFF];
            let clip_y0 = layout.canvas_rect.y.max(layout.canvas_viewport.y);
            let clip_y1 = (layout.canvas_rect.y + layout.canvas_rect.h)
                .min(layout.canvas_viewport.y + layout.canvas_viewport.h);
            let mut gx = layout.canvas_rect.x;
            while gx < layout.canvas_rect.x + layout.canvas_rect.w {
                if gx >= layout.canvas_viewport.x
                    && gx < layout.canvas_viewport.x + layout.canvas_viewport.w
                {
                    draw_vline(&mut buf, w, h, gx, clip_y0, clip_y1, grid_col);
                }
                gx += step;
            }
            let clip_x0 = layout.canvas_rect.x.max(layout.canvas_viewport.x);
            let clip_x1 = (layout.canvas_rect.x + layout.canvas_rect.w)
                .min(layout.canvas_viewport.x + layout.canvas_viewport.w);
            let mut gy = layout.canvas_rect.y;
            while gy < layout.canvas_rect.y + layout.canvas_rect.h {
                if gy >= layout.canvas_viewport.y
                    && gy < layout.canvas_viewport.y + layout.canvas_viewport.h
                {
                    draw_hline(&mut buf, w, h, clip_x0, gy, clip_x1 - clip_x0, grid_col);
                }
                gy += step;
            }
        }

        // Active selection marquee overlay
        if let Some(sel) = self.selection {
            let sx = layout.canvas_rect.x
                + ((sel.x as i64 * layout.canvas_rect.w as i64) / self.canvas_width.max(1) as i64)
                    as i32;
            let sy = layout.canvas_rect.y
                + ((sel.y as i64 * layout.canvas_rect.h as i64) / self.canvas_height.max(1) as i64)
                    as i32;
            let sw = (((sel.w as i64 * layout.canvas_rect.w as i64)
                / self.canvas_width.max(1) as i64) as i32)
                .max(2);
            let sh = (((sel.h as i64 * layout.canvas_rect.h as i64)
                / self.canvas_height.max(1) as i64) as i32)
                .max(2);
            draw_dashed_rect_outline(
                &mut buf,
                w,
                h,
                PxRect { x: sx, y: sy, w: sw, h: sh },
                pal.accent,
                [0xFF, 0xFF, 0xFF, 0xFF],
            );
        }

        // Uncommitted interactive text box preview
        if let Some(ref tb) = self.active_text {
            let sx = layout.canvas_rect.x
                + ((tb.rect.x as i64 * layout.canvas_rect.w as i64)
                    / self.canvas_width.max(1) as i64) as i32;
            let sy = layout.canvas_rect.y
                + ((tb.rect.y as i64 * layout.canvas_rect.h as i64)
                    / self.canvas_height.max(1) as i64) as i32;
            let sw = (((tb.rect.w as i64 * layout.canvas_rect.w as i64)
                / self.canvas_width.max(1) as i64) as i32)
                .max(16);
            let sh = (((tb.rect.h as i64 * layout.canvas_rect.h as i64)
                / self.canvas_height.max(1) as i64) as i32)
                .max(16);
            let color = self.active_stroke_color(tb.use_secondary);
            let scale = layout.canvas_rect.w as f32 / self.canvas_width.max(1) as f32;
            let font_px = ((self.stroke_size.max(1) as f32 * 3.0).clamp(11.0, 48.0) * scale)
                .clamp(9.0, 72.0);
            let line_h = (font_px.round() as i32).max(10) + 2;
            for (i, line) in tb.text.split('\n').enumerate() {
                let ly = sy + 2 + (i as i32) * line_h;
                if ly >= sy + sh {
                    break;
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    sx + 2,
                    ly,
                    line,
                    color,
                    TextStyle::regular(font_px),
                    (sx + sw - 2).max(sx + 2),
                );
            }
            draw_dashed_rect_outline(
                &mut buf,
                w,
                h,
                PxRect { x: sx, y: sy, w: sw, h: sh },
                pal.accent,
                [0xFF, 0xFF, 0xFF, 0xFF],
            );
        }

        // Optional pixel rulers along top and left edges of canvas_viewport
        if self.show_rulers {
            let vp = layout.canvas_viewport;
            let ruler_h = 16;
            let ruler_w = 16;
            fill_rect(&mut buf, w, h, PxRect { x: vp.x, y: vp.y, w: vp.w, h: ruler_h }, pal.panel_bg);
            fill_rect(&mut buf, w, h, PxRect { x: vp.x, y: vp.y, w: ruler_w, h: vp.h }, pal.panel_bg);
            draw_hline(&mut buf, w, h, vp.x, vp.y + ruler_h - 1, vp.w, pal.border);
            draw_vline(&mut buf, w, h, vp.x + ruler_w - 1, vp.y, vp.y + vp.h, pal.border);
            let mut rx = vp.x + ruler_w;
            while rx < vp.x + vp.w {
                let tick_h = if (rx - vp.x) % 50 == 0 { 8 } else { 4 };
                draw_vline(&mut buf, w, h, rx, vp.y + ruler_h - tick_h, vp.y + ruler_h, pal.text_secondary);
                rx += 10;
            }
            let mut ry = vp.y + ruler_h;
            while ry < vp.y + vp.h {
                let tick_w = if (ry - vp.y) % 50 == 0 { 8 } else { 4 };
                draw_hline(&mut buf, w, h, vp.x + ruler_w - tick_w, ry, tick_w, pal.text_secondary);
                ry += 10;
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
                draw_fluent_pill(&mut buf, w, h, &pal, add_r, false, 4.5);
                let cx = add_r.x as f32 + add_r.w as f32 * 0.5;
                let cy = add_r.y as f32 + add_r.h as f32 * 0.5;
                draw_aa_segment_buf(&mut buf, w, h, cx - 4.5, cy, cx + 4.5, cy, 0.85, pal.text_primary);
                draw_aa_segment_buf(&mut buf, w, h, cx, cy - 4.5, cx, cy + 4.5, 0.85, pal.text_primary);
            }

            for card in &layout.layer_cards {
                let layer = &self.layers[card.layer_index];
                let is_active = card.layer_index == self.active_layer;
                let bg = if is_active {
                    pal.card_selected
                } else {
                    pal.card_bg
                };
                draw_aa_rounded_rect_buf(
                    &mut buf,
                    w,
                    h,
                    card.card_rect.x as f32,
                    card.card_rect.y as f32,
                    (card.card_rect.x + card.card_rect.w - 1) as f32,
                    (card.card_rect.y + card.card_rect.h - 1) as f32,
                    6.0,
                    0.6,
                    Some(if is_active { pal.accent } else { pal.border }),
                    Some(bg),
                );
                if is_active {
                    draw_aa_rounded_rect_buf(
                        &mut buf,
                        w,
                        h,
                        (card.card_rect.x + 2) as f32,
                        (card.card_rect.y + 10) as f32,
                        (card.card_rect.x + 4) as f32,
                        (card.card_rect.y + card.card_rect.h - 11) as f32,
                        1.5,
                        0.0,
                        None,
                        Some(pal.accent),
                    );
                }

                // Mini transparency checkerboard + thumbnail of layer
                fill_checkerboard(&mut buf, w, h, card.thumb_rect, is_dark);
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

                // Visibility eye toggle button with crisp anti-aliased eye glyph
                draw_fluent_pill(&mut buf, w, h, &pal, card.visibility_rect, layer.visible, 4.0);
                draw_win11_eye_icon(&mut buf, w, h, card.visibility_rect, pal.text_primary, layer.visible);

                // Opacity slider bar
                draw_fluent_slider(
                    &mut buf,
                    w,
                    h,
                    era,
                    &pal,
                    is_dark,
                    card.opacity_slider_rect,
                    layer.opacity,
                );

                // Layer action buttons (Up / Down / Merge / Lock / Blend / Delete)
                let (lock_rect, blend_rect) = Self::layer_card_extra_rects(card);
                let blend_mode = self.layer_blend_mode(card.layer_index);
                draw_fluent_pill(&mut buf, w, h, &pal, card.move_up_rect, false, 3.5);
                draw_win11_chevron_icon(&mut buf, w, h, card.move_up_rect, pal.text_primary, true);
                draw_fluent_pill(&mut buf, w, h, &pal, card.move_down_rect, false, 3.5);
                draw_win11_chevron_icon(&mut buf, w, h, card.move_down_rect, pal.text_primary, false);
                draw_fluent_button(&mut buf, w, h, era, &pal, is_dark, card.merge_rect, "Merge", false);
                draw_fluent_pill(&mut buf, w, h, &pal, lock_rect, layer.locked, 3.5);
                draw_win11_lock_icon(&mut buf, w, h, lock_rect, pal.text_primary, layer.locked);
                draw_fluent_button(
                    &mut buf,
                    w,
                    h,
                    era,
                    &pal,
                    is_dark,
                    blend_rect,
                    blend_mode.short_label(),
                    blend_mode != LayerBlendMode::Normal,
                );
                draw_fluent_pill(&mut buf, w, h, &pal, card.delete_rect, false, 3.5);
                draw_win11_delete_icon(&mut buf, w, h, card.delete_rect, pal.text_secondary);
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
                draw_fluent_button(&mut buf, w, h, era, &pal, is_dark, z_out, "-", false);
                let pct = (((self.zoom_pct as u32).saturating_sub(12) * 100) / (800 - 12))
                    .min(100) as u8;
                draw_fluent_slider(&mut buf, w, h, era, &pal, is_dark, z_slider, pct);
                draw_fluent_button(&mut buf, w, h, era, &pal, is_dark, z_in, "+", false);
            }
        }

        // 7. Open Menu Dropdown Overlay (if open and no modal dialog is active)
        if self.active_dialog.is_none() {
            if let Some((popup_rect, items)) = self.open_menu_dropdown_rects(&layout) {
                let drop_shadow = PxRect {
                    x: popup_rect.x + 2,
                    y: popup_rect.y + 2,
                    w: popup_rect.w,
                    h: popup_rect.h,
                };
                fill_rect(&mut buf, w, h, drop_shadow, shadow_col);
                fill_rect(&mut buf, w, h, popup_rect, pal.card_bg);
                draw_rect_outline(&mut buf, w, h, popup_rect, pal.border);

                for (ir, item) in items {
                    if (item.flags & MF_SEPARATOR) != 0 {
                        draw_hline(
                            &mut buf,
                            w,
                            h,
                            ir.x + 4,
                            ir.y + ir.h / 2,
                            ir.w - 8,
                            pal.border,
                        );
                        continue;
                    }
                    let checked = match item.id {
                        IDM_THEME_LIGHT => self.theme == PaintTheme::Light,
                        IDM_THEME_DARK => self.theme == PaintTheme::Dark,
                        IDM_THEME_SYSTEM => self.theme == PaintTheme::System,
                        IDM_VIEW_RULERS => self.show_rulers,
                        IDM_VIEW_GRIDLINES => self.show_gridlines,
                        IDM_VIEW_STATUS_BAR => self.show_status_bar,
                        IDM_VIEW_LAYERS_PANEL => self.show_layers_panel,
                        IDM_VIEW_FULLSCREEN => self.fullscreen,
                        _ => false,
                    };
                    if checked {
                        fill_rect(&mut buf, w, h, ir, pal.card_selected);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            ir.x + 4,
                            ir.y + 4,
                            "*",
                            pal.accent,
                            TextStyle::regular(11.0),
                            ir.x + 16,
                        );
                    }
                    let clean = item.text.replace('&', "");
                    let mut parts = clean.split('\t');
                    let label = parts.next().unwrap_or("");
                    let accel = parts.next();
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        ir.x + 16,
                        ir.y + 4,
                        label,
                        pal.text_primary,
                        TextStyle::regular(11.0),
                        ir.x + ir.w - 48,
                    );
                    if let Some(hint) = accel {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            ir.x + ir.w - 58,
                            ir.y + 4,
                            hint,
                            pal.text_secondary,
                            TextStyle::regular(10.0),
                            ir.x + ir.w - 4,
                        );
                    }
                }
            }
        }

        // 8. Modal RecompDialogTree Overlay (if open)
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

#[allow(clippy::too_many_arguments)]
fn draw_fluent_pill(
    buf: &mut [u8],
    w: usize,
    h: usize,
    pal: &FluentPalette,
    r: PxRect,
    active: bool,
    radius: f32,
) {
    let bg = if active { pal.card_selected } else { pal.card_bg };
    let border = if active { pal.accent } else { pal.border };
    draw_aa_rounded_rect_buf(
        buf,
        w,
        h,
        r.x as f32,
        r.y as f32,
        (r.x + r.w - 1) as f32,
        (r.y + r.h - 1) as f32,
        radius,
        0.55,
        Some(border),
        Some(bg),
    );
    if active && r.w >= 12 {
        draw_aa_segment_buf(
            buf,
            w,
            h,
            (r.x + 5) as f32,
            (r.y + r.h - 2) as f32,
            (r.x + r.w - 6) as f32,
            (r.y + r.h - 2) as f32,
            0.8,
            pal.accent,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_fluent_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    _era: ThemeEra,
    pal: &FluentPalette,
    _is_dark: bool,
    r: PxRect,
    label: &str,
    active: bool,
) {
    draw_fluent_pill(buf, w, h, pal, r, active, 4.5);
    let font_px = if r.h <= 18 { 9.5 } else { 11.0 };
    let est_w = (label.chars().count() as f32 * font_px * 0.54).round() as i32;
    let text_x = (r.x + ((r.w - est_w) / 2).max(3)).min(r.x + r.w - 2);
    let text_y = r.y + ((r.h - font_px.round() as i32).max(0)) / 2;
    draw_text_rgba32(
        buf,
        w,
        text_x,
        text_y,
        label,
        pal.text_primary,
        TextStyle::regular(font_px),
        r.x + r.w - 2,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_fluent_slider(
    buf: &mut [u8],
    w: usize,
    h: usize,
    _era: ThemeEra,
    pal: &FluentPalette,
    _is_dark: bool,
    r: PxRect,
    pct: u8,
) {
    let clamped = pct.min(100);
    let cy = r.y as f32 + r.h as f32 * 0.5;
    draw_aa_rounded_rect_buf(
        buf,
        w,
        h,
        r.x as f32,
        cy - 2.0,
        (r.x + r.w - 1) as f32,
        cy + 2.0,
        2.0,
        0.0,
        None,
        Some(pal.border),
    );
    let fill_w = ((r.w * clamped as i32) / 100).clamp(0, r.w);
    if fill_w > 1 {
        draw_aa_rounded_rect_buf(
            buf,
            w,
            h,
            r.x as f32,
            cy - 2.0,
            (r.x + fill_w) as f32,
            cy + 2.0,
            2.0,
            0.0,
            None,
            Some(pal.accent),
        );
    }
    let thumb_cx = (r.x + fill_w).clamp(r.x + 5, r.x + r.w - 5) as f32;
    let tr = ((r.h as f32 * 0.42).clamp(3.5, 5.5)).min(r.w as f32 * 0.4);
    draw_aa_ellipse_buf(
        buf,
        w,
        h,
        thumb_cx - tr,
        cy - tr,
        thumb_cx + tr,
        cy + tr,
        0.7,
        Some(pal.accent),
        Some(pal.card_bg),
    );
}

#[inline]
fn blend_pixel_layer_aa(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    col: [u8; 4],
    cov: f32,
) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 || cov <= 0.001 {
        return;
    }
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    let sa = ((col[3] as f32 / 255.0) * cov.clamp(0.0, 1.0)).clamp(0.0, 1.0);
    let da = buf[idx + 3] as f32 / 255.0;
    let out_a = sa + da * (1.0 - sa);
    if out_a <= 1e-4 {
        return;
    }
    let inv = 1.0 - sa;
    buf[idx] = ((col[0] as f32 * sa + buf[idx] as f32 * da * inv) / out_a).round() as u8;
    buf[idx + 1] = ((col[1] as f32 * sa + buf[idx + 1] as f32 * da * inv) / out_a).round() as u8;
    buf[idx + 2] = ((col[2] as f32 * sa + buf[idx + 2] as f32 * da * inv) / out_a).round() as u8;
    buf[idx + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
}

#[inline]
fn dist_to_segment_f(px: f32, py: f32, x0: f32, y0: f32, x1: f32, y1: f32) -> f32 {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let len2 = dx * dx + dy * dy;
    if len2 <= 1e-6 {
        return (px - x0).hypot(py - y0);
    }
    let t = (((px - x0) * dx + (py - y0) * dy) / len2).clamp(0.0, 1.0);
    (px - (x0 + t * dx)).hypot(py - (y0 + t * dy))
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_segment_buf(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    half_w: f32,
    col: [u8; 4],
) {
    let pad = half_w + 1.5;
    let min_x = (x0.min(x1) - pad).floor().max(0.0) as i32;
    let max_x = (x0.max(x1) + pad).ceil().min((w as i32).saturating_sub(1) as f32) as i32;
    let min_y = (y0.min(y1) - pad).floor().max(0.0) as i32;
    let max_y = (y0.max(y1) + pad).ceil().min((h as i32).saturating_sub(1) as f32) as i32;
    for y in min_y..=max_y {
        let py = y as f32 + 0.5;
        for x in min_x..=max_x {
            let px = x as f32 + 0.5;
            let d = dist_to_segment_f(px, py, x0, y0, x1, y1);
            let cov = (half_w + 0.5 - d).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_layer_aa(buf, w, h, x, y, col, cov);
            }
        }
    }
}

fn draw_aa_polyline_buf(
    buf: &mut [u8],
    w: usize,
    h: usize,
    pts: &[(f32, f32)],
    half_w: f32,
    col: [u8; 4],
) {
    if pts.len() < 2 {
        return;
    }
    let mut min_xf = f32::INFINITY;
    let mut max_xf = f32::NEG_INFINITY;
    let mut min_yf = f32::INFINITY;
    let mut max_yf = f32::NEG_INFINITY;
    for &(px, py) in pts {
        min_xf = min_xf.min(px);
        max_xf = max_xf.max(px);
        min_yf = min_yf.min(py);
        max_yf = max_yf.max(py);
    }
    let pad = half_w + 1.5;
    let min_x = (min_xf - pad).floor().max(0.0) as i32;
    let max_x = (max_xf + pad).ceil().min((w as i32).saturating_sub(1) as f32) as i32;
    let min_y = (min_yf - pad).floor().max(0.0) as i32;
    let max_y = (max_yf + pad).ceil().min((h as i32).saturating_sub(1) as f32) as i32;
    for y in min_y..=max_y {
        let py = y as f32 + 0.5;
        for x in min_x..=max_x {
            let px = x as f32 + 0.5;
            let mut min_d = f32::INFINITY;
            for seg in pts.windows(2) {
                let d = dist_to_segment_f(px, py, seg[0].0, seg[0].1, seg[1].0, seg[1].1);
                if d < min_d {
                    min_d = d;
                }
            }
            let cov = (half_w + 0.5 - min_d).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_layer_aa(buf, w, h, x, y, col, cov);
            }
        }
    }
}

fn point_in_poly_f(px: f32, py: f32, pts: &[(f32, f32)]) -> bool {
    let n = pts.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = pts[i];
        let (xj, yj) = pts[j];
        let intersects = ((yi > py) != (yj > py))
            && (px < (xj - xi) * (py - yi) / ((yj - yi).abs().max(1e-6) * (yj - yi).signum()) + xi);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_polygon_layer(
    buf: &mut [u8],
    w: usize,
    h: usize,
    pts: &[(f32, f32)],
    half_w: f32,
    outline: Option<[u8; 4]>,
    fill: Option<[u8; 4]>,
) {
    if pts.len() < 3 {
        return;
    }
    let mut min_xf = f32::INFINITY;
    let mut max_xf = f32::NEG_INFINITY;
    let mut min_yf = f32::INFINITY;
    let mut max_yf = f32::NEG_INFINITY;
    for &(px, py) in pts {
        min_xf = min_xf.min(px);
        max_xf = max_xf.max(px);
        min_yf = min_yf.min(py);
        max_yf = max_yf.max(py);
    }
    let pad = half_w + 1.5;
    let min_x = (min_xf - pad).floor().max(0.0) as i32;
    let max_x = (max_xf + pad).ceil().min((w as i32).saturating_sub(1) as f32) as i32;
    let min_y = (min_yf - pad).floor().max(0.0) as i32;
    let max_y = (max_yf + pad).ceil().min((h as i32).saturating_sub(1) as f32) as i32;
    let n = pts.len();
    for y in min_y..=max_y {
        let py = y as f32 + 0.5;
        for x in min_x..=max_x {
            let px = x as f32 + 0.5;
            let mut min_d = f32::INFINITY;
            for i in 0..n {
                let (x0, y0) = pts[i];
                let (x1, y1) = pts[(i + 1) % n];
                let d = dist_to_segment_f(px, py, x0, y0, x1, y1);
                if d < min_d {
                    min_d = d;
                }
            }
            if let Some(fc) = fill {
                let inside = point_in_poly_f(px, py, pts);
                let sd = if inside { -min_d } else { min_d };
                let fcov = (0.5 - sd).clamp(0.0, 1.0);
                if fcov > 0.0 {
                    blend_pixel_layer_aa(buf, w, h, x, y, fc, fcov);
                }
            }
            if let Some(oc) = outline {
                let scov = (half_w + 0.5 - min_d).clamp(0.0, 1.0);
                if scov > 0.0 {
                    blend_pixel_layer_aa(buf, w, h, x, y, oc, scov);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_ellipse_buf(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    half_w: f32,
    outline: Option<[u8; 4]>,
    fill: Option<[u8; 4]>,
) {
    let min_xf = x0.min(x1);
    let max_xf = x0.max(x1);
    let min_yf = y0.min(y1);
    let max_yf = y0.max(y1);
    let rx = ((max_xf - min_xf) * 0.5).max(0.75);
    let ry = ((max_yf - min_yf) * 0.5).max(0.75);
    let cx = (min_xf + max_xf) * 0.5;
    let cy = (min_yf + max_yf) * 0.5;
    let pad = half_w + 1.5;
    let min_x = (min_xf - pad).floor().max(0.0) as i32;
    let max_x = (max_xf + pad).ceil().min((w as i32).saturating_sub(1) as f32) as i32;
    let min_y = (min_yf - pad).floor().max(0.0) as i32;
    let max_y = (max_yf + pad).ceil().min((h as i32).saturating_sub(1) as f32) as i32;
    for y in min_y..=max_y {
        let ny = (y as f32 + 0.5 - cy) / ry;
        for x in min_x..=max_x {
            let nx = (x as f32 + 0.5 - cx) / rx;
            let f = nx * nx + ny * ny - 1.0;
            let gx = 2.0 * nx / rx;
            let gy = 2.0 * ny / ry;
            let grad = (gx * gx + gy * gy).sqrt().max(1e-3);
            let sd = f / grad;
            if let Some(fc) = fill {
                let fcov = (0.5 - sd).clamp(0.0, 1.0);
                if fcov > 0.0 {
                    blend_pixel_layer_aa(buf, w, h, x, y, fc, fcov);
                }
            }
            if let Some(oc) = outline {
                let scov = (half_w + 0.5 - sd.abs()).clamp(0.0, 1.0);
                if scov > 0.0 {
                    blend_pixel_layer_aa(buf, w, h, x, y, oc, scov);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_rounded_rect_buf(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    radius: f32,
    half_w: f32,
    outline: Option<[u8; 4]>,
    fill: Option<[u8; 4]>,
) {
    let min_xf = x0.min(x1);
    let max_xf = x0.max(x1);
    let min_yf = y0.min(y1);
    let max_yf = y0.max(y1);
    let hx = ((max_xf - min_xf) * 0.5).max(0.5);
    let hy = ((max_yf - min_yf) * 0.5).max(0.5);
    let cx = (min_xf + max_xf) * 0.5;
    let cy = (min_yf + max_yf) * 0.5;
    let r = radius.clamp(0.0, hx.min(hy));
    let pad = half_w + 1.5;
    let min_x = (min_xf - pad).floor().max(0.0) as i32;
    let max_x = (max_xf + pad).ceil().min((w as i32).saturating_sub(1) as f32) as i32;
    let min_y = (min_yf - pad).floor().max(0.0) as i32;
    let max_y = (max_yf + pad).ceil().min((h as i32).saturating_sub(1) as f32) as i32;
    for y in min_y..=max_y {
        let qy = (y as f32 + 0.5 - cy).abs() - (hy - r);
        for x in min_x..=max_x {
            let qx = (x as f32 + 0.5 - cx).abs() - (hx - r);
            let sd = qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - r;
            if let Some(fc) = fill {
                let fcov = (0.5 - sd).clamp(0.0, 1.0);
                if fcov > 0.0 {
                    blend_pixel_layer_aa(buf, w, h, x, y, fc, fcov);
                }
            }
            if let Some(oc) = outline {
                let scov = (half_w + 0.5 - sd.abs()).clamp(0.0, 1.0);
                if scov > 0.0 {
                    blend_pixel_layer_aa(buf, w, h, x, y, oc, scov);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn render_win11_shape_aa(
    buf: &mut [u8],
    w: usize,
    h: usize,
    shape: PaintTool,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    half_w: f32,
    outline: Option<[u8; 4]>,
    fill: Option<[u8; 4]>,
) {
    let min_x = x0.min(x1);
    let max_x = x0.max(x1);
    let min_y = y0.min(y1);
    let max_y = y0.max(y1);
    let bw = (max_x - min_x).max(1.0);
    let bh = (max_y - min_y).max(1.0);
    let cx = (min_x + max_x) * 0.5;
    let cy = (min_y + max_y) * 0.5;

    match shape {
        PaintTool::Line => {
            if let Some(oc) = outline {
                draw_aa_segment_buf(buf, w, h, x0, y0, x1, y1, half_w, oc);
            }
        }
        PaintTool::Curve => {
            if let Some(oc) = outline {
                let dx = x1 - x0;
                let dy = y1 - y0;
                let len = dx.hypot(dy).max(1.0);
                let nx = -dy / len;
                let ny = dx / len;
                let bend = (len * 0.32).clamp(2.5, 48.0);
                let p0 = (x0, y0);
                let p1 = (x0 + dx * 0.33 + nx * bend, y0 + dy * 0.33 + ny * bend);
                let p2 = (x0 + dx * 0.67 - nx * bend, y0 + dy * 0.67 - ny * bend);
                let p3 = (x1, y1);
                let steps = ((len * 0.5) as usize).clamp(16, 48);
                let mut pts = Vec::with_capacity(steps + 1);
                for i in 0..=steps {
                    let t = i as f32 / steps as f32;
                    let u = 1.0 - t;
                    let px = u * u * u * p0.0
                        + 3.0 * u * u * t * p1.0
                        + 3.0 * u * t * t * p2.0
                        + t * t * t * p3.0;
                    let py = u * u * u * p0.1
                        + 3.0 * u * u * t * p1.1
                        + 3.0 * u * t * t * p2.1
                        + t * t * t * p3.1;
                    pts.push((px, py));
                }
                draw_aa_polyline_buf(buf, w, h, &pts, half_w, oc);
            }
        }
        PaintTool::Ellipse => {
            draw_aa_ellipse_buf(buf, w, h, min_x, min_y, max_x, max_y, half_w, outline, fill);
        }
        PaintTool::Rectangle => {
            draw_aa_rounded_rect_buf(buf, w, h, min_x, min_y, max_x, max_y, 0.0, half_w, outline, fill);
        }
        PaintTool::RoundedRectangle => {
            let radius = (bw.min(bh) * 0.24).clamp(1.8, 22.0);
            draw_aa_rounded_rect_buf(buf, w, h, min_x, min_y, max_x, max_y, radius, half_w, outline, fill);
        }
        PaintTool::Polygon | PaintTool::Pentagon => {
            let rx = bw * 0.5;
            let ry = bh * 0.5;
            let mut pts = Vec::with_capacity(5);
            for i in 0..5 {
                let a = -std::f32::consts::FRAC_PI_2 + (i as f32) * std::f32::consts::TAU / 5.0;
                pts.push((cx + rx * a.cos(), cy + ry * a.sin()));
            }
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::Hexagon => {
            let rx = bw * 0.5;
            let ry = bh * 0.5;
            let mut pts = Vec::with_capacity(6);
            for i in 0..6 {
                let a = -std::f32::consts::FRAC_PI_2 + (i as f32) * std::f32::consts::TAU / 6.0;
                pts.push((cx + rx * a.cos(), cy + ry * a.sin()));
            }
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::Triangle => {
            let pts = [(cx, min_y), (max_x, max_y), (min_x, max_y)];
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::RightTriangle => {
            let pts = [(min_x, min_y), (max_x, max_y), (min_x, max_y)];
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::Diamond => {
            let pts = [(cx, min_y), (max_x, cy), (cx, max_y), (min_x, cy)];
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::Arrow => {
            let sx = min_x + bw * 0.54;
            let t1 = min_y + bh * 0.28;
            let t2 = min_y + bh * 0.72;
            let pts = [
                (min_x, t1),
                (sx, t1),
                (sx, min_y),
                (max_x, cy),
                (sx, max_y),
                (sx, t2),
                (min_x, t2),
            ];
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::LeftArrow => {
            let sx = min_x + bw * 0.46;
            let t1 = min_y + bh * 0.28;
            let t2 = min_y + bh * 0.72;
            let pts = [
                (max_x, t1),
                (sx, t1),
                (sx, min_y),
                (min_x, cy),
                (sx, max_y),
                (sx, t2),
                (max_x, t2),
            ];
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::UpArrow => {
            let sy = min_y + bh * 0.46;
            let l1 = min_x + bw * 0.28;
            let l2 = min_x + bw * 0.72;
            let pts = [
                (cx, min_y),
                (max_x, sy),
                (l2, sy),
                (l2, max_y),
                (l1, max_y),
                (l1, sy),
                (min_x, sy),
            ];
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::DownArrow => {
            let sy = min_y + bh * 0.54;
            let l1 = min_x + bw * 0.28;
            let l2 = min_x + bw * 0.72;
            let pts = [
                (l1, min_y),
                (l2, min_y),
                (l2, sy),
                (max_x, sy),
                (cx, max_y),
                (min_x, sy),
                (l1, sy),
            ];
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::FourPointStar | PaintTool::Star | PaintTool::SixPointStar => {
            let tips = match shape {
                PaintTool::FourPointStar => 4,
                PaintTool::Star => 5,
                _ => 6,
            };
            let rx = bw * 0.5;
            let ry = bh * 0.5;
            let inner = if tips == 4 { 0.34 } else { 0.42 };
            let mut pts = Vec::with_capacity(tips * 2);
            for i in 0..(tips * 2) {
                let a = -std::f32::consts::FRAC_PI_2
                    + (i as f32) * std::f32::consts::PI / (tips as f32);
                let scale = if i % 2 == 0 { 1.0 } else { inner };
                pts.push((cx + rx * scale * a.cos(), cy + ry * scale * a.sin()));
            }
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::RoundedRectCallout => {
            let body_h = bh * 0.72;
            let body_bot = min_y + body_h;
            let r = (bw.min(body_h) * 0.18).clamp(1.0, 12.0);
            let pts = [
                (min_x + r, min_y),
                (max_x - r, min_y),
                (max_x, min_y + r),
                (max_x, body_bot - r),
                (max_x - r, body_bot),
                (min_x + bw * 0.46, body_bot),
                (min_x + bw * 0.24, max_y),
                (min_x + bw * 0.28, body_bot),
                (min_x + r, body_bot),
                (min_x, body_bot - r),
                (min_x, min_y + r),
            ];
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::OvalCallout => {
            let body_h = bh * 0.72;
            let rx = bw * 0.5;
            let ry = body_h * 0.5;
            let ocy = min_y + ry;
            let mut pts = Vec::with_capacity(24);
            for i in 0..20 {
                let a = (i as f32 / 20.0) * std::f32::consts::TAU;
                if i == 7 {
                    pts.push((min_x + bw * 0.20, max_y));
                }
                pts.push((cx + rx * a.cos(), ocy + ry * a.sin()));
            }
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
        }
        PaintTool::CloudCallout => {
            let body_h = bh * 0.70;
            let rx = bw * 0.46;
            let ry = body_h * 0.46;
            let ccy = min_y + body_h * 0.50;
            let mut pts = Vec::with_capacity(32);
            for i in 0..32 {
                let a = (i as f32 / 32.0) * std::f32::consts::TAU;
                let lobe = 1.0 + 0.14 * (a * 7.0).cos().abs();
                pts.push((cx + rx * lobe * a.cos(), ccy + ry * lobe * a.sin()));
            }
            draw_aa_polygon_layer(buf, w, h, &pts, half_w, outline, fill);
            let b1r = (bw.min(bh) * 0.065).clamp(1.2, 7.0);
            let b2r = (bw.min(bh) * 0.04).clamp(1.0, 4.5);
            draw_aa_ellipse_buf(
                buf,
                w,
                h,
                min_x + bw * 0.28 - b1r,
                min_y + bh * 0.78 - b1r,
                min_x + bw * 0.28 + b1r,
                min_y + bh * 0.78 + b1r,
                half_w * 0.8,
                outline,
                fill,
            );
            draw_aa_ellipse_buf(
                buf,
                w,
                h,
                min_x + bw * 0.16 - b2r,
                max_y - b2r * 2.0,
                min_x + bw * 0.16 + b2r,
                max_y,
                half_w * 0.8,
                outline,
                fill,
            );
        }
        _ => {}
    }
}

fn draw_win11_tool_icon(
    buf: &mut [u8],
    w: usize,
    h: usize,
    tool: PaintTool,
    rect: PxRect,
    pal: &FluentPalette,
    active: bool,
) {
    let ink = if active { pal.accent } else { pal.text_primary };
    if tool.is_shape() {
        render_win11_shape_aa(
            buf,
            w,
            h,
            tool,
            (rect.x + 4) as f32,
            (rect.y + 5) as f32,
            (rect.x + rect.w - 5) as f32,
            (rect.y + rect.h - 6) as f32,
            0.7,
            Some(ink),
            None,
        );
        return;
    }
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    match tool {
        PaintTool::SelectRect => {
            let r = PxRect {
                x: rect.x + 5,
                y: rect.y + 5,
                w: (rect.w - 10).max(4),
                h: (rect.h - 10).max(4),
            };
            draw_dashed_rect_outline(buf, w, h, r, ink, pal.card_bg);
        }
        PaintTool::Pencil => {
            draw_aa_segment_buf(buf, w, h, cx - 4.0, cy + 4.0, cx + 4.5, cy - 4.5, 1.9, [0xE6, 0xB4, 0x22, 0xFF]);
            draw_aa_segment_buf(buf, w, h, cx - 4.0, cy + 4.0, cx + 4.5, cy - 4.5, 0.55, ink);
            draw_aa_segment_buf(buf, w, h, cx - 6.0, cy + 6.0, cx - 3.5, cy + 3.5, 0.9, ink);
        }
        PaintTool::Fill => {
            let bucket = [
                (cx - 5.0, cy - 1.0),
                (cx + 1.0, cy - 6.0),
                (cx + 6.0, cy - 1.0),
                (cx, cy + 4.5),
            ];
            draw_aa_polygon_layer(buf, w, h, &bucket, 0.7, Some(ink), None);
            draw_aa_ellipse_buf(buf, w, h, cx - 6.5, cy + 1.0, cx - 2.5, cy + 6.5, 0.3, None, Some(pal.accent));
        }
        PaintTool::Text => {
            draw_text_rgba32(
                buf,
                w,
                (cx - 4.5).round() as i32,
                (cy - 6.5).round() as i32,
                "A",
                ink,
                TextStyle::bold(13.0),
                rect.x + rect.w - 2,
            );
        }
        PaintTool::Eraser => {
            let body = [
                (cx - 5.5, cy + 2.0),
                (cx + 0.5, cy - 4.5),
                (cx + 6.0, cy - 0.5),
                (cx, cy + 5.5),
            ];
            draw_aa_polygon_layer(buf, w, h, &body, 0.65, Some(ink), Some([0xF0, 0xA2, 0xB4, 0xFF]));
            draw_aa_segment_buf(buf, w, h, cx - 2.0, cy - 1.0, cx + 2.5, cy + 2.5, 0.6, ink);
        }
        PaintTool::ColorPicker => {
            draw_aa_segment_buf(buf, w, h, cx - 5.0, cy + 5.0, cx + 2.0, cy - 2.0, 1.3, [0x78, 0x98, 0xC0, 0xFF]);
            draw_aa_segment_buf(buf, w, h, cx - 5.5, cy + 5.5, cx - 3.5, cy + 3.5, 0.7, ink);
            draw_aa_segment_buf(buf, w, h, cx + 1.5, cy - 1.5, cx + 5.0, cy - 5.0, 2.0, ink);
        }
        PaintTool::Magnifier => {
            draw_aa_ellipse_buf(buf, w, h, cx - 6.0, cy - 6.0, cx + 2.5, cy + 2.5, 0.9, Some(ink), None);
            draw_aa_segment_buf(buf, w, h, cx + 1.5, cy + 1.5, cx + 6.0, cy + 6.0, 1.2, ink);
        }
        PaintTool::Brush => {
            draw_aa_segment_buf(buf, w, h, cx - 1.0, cy + 1.0, cx + 5.5, cy - 5.5, 1.4, [0x9C, 0x5B, 0x26, 0xFF]);
            draw_aa_ellipse_buf(buf, w, h, cx - 6.5, cy + 0.5, cx - 0.5, cy + 6.5, 0.6, Some(ink), Some(pal.accent));
        }
        _ => {}
    }
}

fn draw_win11_eye_icon(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4], visible: bool) {
    let cx = r.x as f32 + r.w as f32 * 0.5;
    let cy = r.y as f32 + r.h as f32 * 0.5;
    draw_aa_ellipse_buf(buf, w, h, cx - 6.0, cy - 3.5, cx + 6.0, cy + 3.5, 0.7, Some(col), None);
    draw_aa_ellipse_buf(buf, w, h, cx - 2.0, cy - 2.0, cx + 2.0, cy + 2.0, 0.4, None, Some(col));
    if !visible {
        draw_aa_segment_buf(buf, w, h, cx - 5.5, cy + 4.5, cx + 5.5, cy - 4.5, 0.9, col);
    }
}

fn draw_win11_chevron_icon(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4], up: bool) {
    let cx = r.x as f32 + r.w as f32 * 0.5;
    let cy = r.y as f32 + r.h as f32 * 0.5;
    let dy = if up { -2.2 } else { 2.2 };
    draw_aa_segment_buf(buf, w, h, cx - 3.5, cy - dy, cx, cy + dy, 0.8, col);
    draw_aa_segment_buf(buf, w, h, cx, cy + dy, cx + 3.5, cy - dy, 0.8, col);
}

fn draw_win11_lock_icon(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4], locked: bool) {
    let cx = r.x as f32 + r.w as f32 * 0.5;
    let cy = r.y as f32 + r.h as f32 * 0.5;
    draw_aa_rounded_rect_buf(
        buf,
        w,
        h,
        cx - 4.0,
        cy - 0.5,
        cx + 4.0,
        cy + 4.5,
        1.2,
        0.65,
        Some(col),
        if locked { Some(col) } else { None },
    );
    let shackle_shift = if locked { 0.0 } else { 1.5 };
    draw_aa_ellipse_buf(
        buf,
        w,
        h,
        cx - 2.6 + shackle_shift,
        cy - 4.5,
        cx + 2.6 + shackle_shift,
        cy + 0.5,
        0.65,
        Some(col),
        None,
    );
}

fn draw_win11_delete_icon(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let cx = r.x as f32 + r.w as f32 * 0.5;
    let cy = r.y as f32 + r.h as f32 * 0.5;
    draw_aa_segment_buf(buf, w, h, cx - 3.2, cy - 3.2, cx + 3.2, cy + 3.2, 0.8, col);
    draw_aa_segment_buf(buf, w, h, cx + 3.2, cy - 3.2, cx - 3.2, cy + 3.2, 0.8, col);
}

fn draw_win11_size_bars(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    pal: &FluentPalette,
    stroke_size: u32,
) {
    let sizes: [u32; 4] = [1, 3, 5, 8];
    let active_idx = sizes
        .iter()
        .enumerate()
        .min_by_key(|&(_, &s)| s.abs_diff(stroke_size))
        .map(|(i, _)| i)
        .unwrap_or(0);
    let row_h = (r.h / 4).max(5);
    let y0 = r.y + (r.h - row_h * 4) / 2;
    let bar_heights: [i32; 4] = [1, 2, 3, 4];
    for (idx, &bh) in bar_heights.iter().enumerate() {
        let ry = y0 + idx as i32 * row_h;
        let is_active = idx == active_idx;
        if is_active {
            fill_rect(
                buf,
                w,
                h,
                PxRect { x: r.x + 1, y: ry, w: (r.w - 2).max(4), h: row_h },
                pal.card_selected,
            );
        }
        let bw = (r.w - 6).max(4);
        let bx = r.x + (r.w - bw) / 2;
        let by = ry + (row_h - bh) / 2;
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: bx, y: by, w: bw, h: bh },
            if is_active { pal.accent } else { pal.text_primary },
        );
    }
}

fn draw_win11_layers_icon(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    pal: &FluentPalette,
    active: bool,
) {
    let cx = r.x as f32 + r.w as f32 * 0.5;
    let cy = r.y as f32 + r.h as f32 * 0.5;
    let rx = 10.0f32;
    let ry = 4.6f32;

    let bot_col = if active {
        [0x88, 0xB6, 0xE6, 0xFF]
    } else {
        pal.border
    };
    let mid_col = if active {
        [0x4A, 0x90, 0xDC, 0xFF]
    } else {
        pal.text_secondary
    };
    let top_fill = if active {
        pal.accent
    } else {
        pal.card_bg
    };
    let top_stroke = if active {
        [0x00, 0x45, 0x82, 0xFF]
    } else {
        pal.text_primary
    };

    // Bottom sheet chevron
    let bot_pts = [
        (cx - rx, cy + 4.0),
        (cx, cy + 4.0 + ry),
        (cx + rx, cy + 4.0),
    ];
    draw_aa_polyline_buf(buf, w, h, &bot_pts, 0.9, bot_col);

    // Middle sheet chevron
    let mid_pts = [
        (cx - rx, cy + 0.5),
        (cx, cy + 0.5 + ry),
        (cx + rx, cy + 0.5),
    ];
    draw_aa_polyline_buf(buf, w, h, &mid_pts, 0.95, mid_col);

    // Top diamond sheet (filled + outlined)
    let top_cy = cy - 3.5;
    for dy_i in -4..=4 {
        let dy = dy_i as f32;
        let span = rx * (1.0 - (dy.abs() / ry)).max(0.0);
        if span > 0.2 {
            draw_aa_segment_buf(
                buf,
                w,
                h,
                cx - span,
                top_cy + dy,
                cx + span,
                top_cy + dy,
                0.55,
                top_fill,
            );
        }
    }
    let diamond = [
        (cx, top_cy - ry),
        (cx + rx, top_cy),
        (cx, top_cy + ry),
        (cx - rx, top_cy),
        (cx, top_cy - ry),
    ];
    draw_aa_polyline_buf(buf, w, h, &diamond, 0.85, top_stroke);
}

fn fill_checkerboard(buf: &mut [u8], w: usize, h: usize, r: PxRect, is_dark: bool) {
    let (c_light, c_dark) = if is_dark {
        ([0x46, 0x46, 0x4A, 0xFF], [0x36, 0x36, 0x3A, 0xFF])
    } else {
        ([0xFF, 0xFF, 0xFF, 0xFF], [0xDD, 0xDD, 0xDD, 0xFF])
    };
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let col = if (((x - x0) / 4) + ((y - y0) / 4)) % 2 == 0 {
                c_light
            } else {
                c_dark
            };
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn fill_rect_clipped(buf: &mut [u8], w: usize, h: usize, r: PxRect, clip: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(clip.x).max(0);
    let y0 = r.y.max(clip.y).max(0);
    let x1 = (r.x + r.w).min(clip.x + clip.w).min(w as i32);
    let y1 = (r.y + r.h).min(clip.y + clip.h).min(h as i32);
    if x1 > x0 && y1 > y0 {
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: x0,
                y: y0,
                w: x1 - x0,
                h: y1 - y0,
            },
            col,
        );
    }
}

fn draw_dashed_rect_outline(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    c1: [u8; 4],
    c2: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let set_px = |buf: &mut [u8], x: i32, y: i32, col: [u8; 4]| {
        if x >= 0 && y >= 0 && x < w as i32 && y < h as i32 {
            let i = (y as usize * w + x as usize) * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    };
    for x in r.x..(r.x + r.w) {
        let col = if ((x - r.x) / 3) % 2 == 0 { c1 } else { c2 };
        set_px(buf, x, r.y, col);
        set_px(buf, x, r.y + r.h - 1, col);
    }
    for y in r.y..(r.y + r.h) {
        let col = if ((y - r.y) / 3) % 2 == 0 { c1 } else { c2 };
        set_px(buf, r.x, y, col);
        set_px(buf, r.x + r.w - 1, y, col);
    }
}

fn parse_hex_rgb(s: &str) -> Option<[u8; 3]> {
    let trimmed = s.trim().trim_start_matches('#');
    if trimmed.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
    let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
    let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
    Some([r, g, b])
}

fn blend_channel_mode(d: u8, s: u8, mode: LayerBlendMode) -> u8 {
    let df = d as u32;
    let sf = s as u32;
    match mode {
        LayerBlendMode::Normal => s,
        LayerBlendMode::Multiply => ((df * sf + 127) / 255) as u8,
        LayerBlendMode::Screen => (255 - ((255 - df) * (255 - sf) + 127) / 255) as u8,
        LayerBlendMode::Overlay => {
            if df < 128 {
                ((2 * df * sf + 127) / 255).min(255) as u8
            } else {
                (255 - ((2 * (255 - df) * (255 - sf) + 127) / 255).min(255)) as u8
            }
        }
        LayerBlendMode::Darken => d.min(s),
        LayerBlendMode::Lighten => d.max(s),
    }
}

fn blend_layer_rgba(dst: [u8; 4], src: [u8; 4], mode: LayerBlendMode) -> [u8; 4] {
    if mode == LayerBlendMode::Normal || dst[3] == 0 {
        return blend_straight_rgba(dst, src);
    }
    let mixed = [
        blend_channel_mode(dst[0], src[0], mode),
        blend_channel_mode(dst[1], src[1], mode),
        blend_channel_mode(dst[2], src[2], mode),
        src[3],
    ];
    blend_straight_rgba(dst, mixed)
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

    #[test]
    fn mica_toolbar_controls_color_slots_brush_and_size() {
        let mut app = Win11MsPaintRecomp::new(64, 64);
        let w = 900u32;
        let h = 600u32;
        let layout = app.compute_layout(w, h);
        let extras = app.mica_toolbar_extras(&layout);

        // Select Color 2 slot and click red swatch
        let c2 = extras.color2_rect.unwrap();
        assert_eq!(
            app.handle_click(w, h, c2.x + 4, c2.y + 4),
            HitRegion::ColorSlotSelect(2)
        );
        assert_eq!(app.active_color_slot(), 2);
        let (_, red_swatch) = layout.swatch_rects[3];
        assert_eq!(
            app.handle_click(w, h, red_swatch.x + 4, red_swatch.y + 4),
            HitRegion::ColorSwatch(3)
        );
        assert_eq!(app.color2, FLUENT_PALETTE[3]);

        // Secondary click sets Color 2 directly even when Color 1 slot is active
        app.set_active_color_slot(1);
        let (_, green_swatch) = layout.swatch_rects[6];
        assert_eq!(
            app.handle_secondary_click(w, h, green_swatch.x + 4, green_swatch.y + 4),
            HitRegion::ColorSwatch(6)
        );
        assert_eq!(app.color2, FLUENT_PALETTE[6]);

        // Cycle brush kind and adjust stroke size via Mica toolbar buttons
        let br = extras.brush_rect.unwrap();
        assert_eq!(app.brush_kind, BrushKind::Brush);
        assert_eq!(
            app.handle_click(w, h, br.x + 6, br.y + 6),
            HitRegion::BrushCycleButton
        );
        assert_eq!(app.brush_kind, BrushKind::Calligraphy);

        let inc = extras.size_inc_rect.unwrap();
        let dec = extras.size_dec_rect.unwrap();
        let start_size = app.stroke_size;
        assert_eq!(
            app.handle_click(w, h, inc.x + 4, inc.y + 4),
            HitRegion::StrokeSizeIncrease
        );
        assert_eq!(app.stroke_size, start_size + 1);
        assert_eq!(
            app.handle_click(w, h, dec.x + 4, dec.y + 4),
            HitRegion::StrokeSizeDecrease
        );
        assert_eq!(app.stroke_size, start_size);
    }

    #[test]
    fn layer_blend_modes_lock_and_merge_down() {
        let mut app = Win11MsPaintRecomp::new(16, 16);
        // Fill base layer with mid-gray (128, 128, 128, 255)
        for px in app.layers[0].pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[128, 128, 128, 255]);
        }

        // Add top layer and paint bright red (255, 128, 0, 255) at (2, 2)
        app.add_layer();
        app.active_tool = PaintTool::Pencil;
        app.color1 = [255, 128, 0, 255];
        assert!(app.paint_at(2, 2, false));

        // Multiply: (128 * 255 / 255 = 128, 128 * 128 / 255 = 64, 0)
        assert!(app.set_layer_blend_mode(1, LayerBlendMode::Multiply));
        assert_eq!(app.layer_blend_mode(1), LayerBlendMode::Multiply);
        let idx = (2 * 16 + 2) * 4;
        let comp = app.composite_canvas();
        assert_eq!(comp[idx], 128);
        assert!((63..=65).contains(&comp[idx + 1]));
        assert_eq!(comp[idx + 2], 0);

        // Lock layer prevents painting
        assert!(app.toggle_layer_lock(1));
        assert!(app.layers[1].locked);
        assert!(!app.paint_at(3, 3, false));
        assert!(app.toggle_layer_lock(1));

        // Merge down preserves Multiply result onto base layer
        assert!(app.merge_down(1));
        assert_eq!(app.layers.len(), 1);
        assert_eq!(app.layers[0].pixels[idx], 128);
        assert!((63..=65).contains(&app.layers[0].pixels[idx + 1]));
        assert_eq!(app.layers[0].pixels[idx + 2], 0);

        // Undo restores the two-layer stack and Multiply blend mode
        assert!(app.undo());
        assert_eq!(app.layers.len(), 2);
        assert_eq!(app.layer_blend_mode(1), LayerBlendMode::Multiply);
    }

    #[test]
    fn interactive_dropdown_menu_dispatch_and_rendering() {
        let mut app = Win11MsPaintRecomp::new(80, 60);
        let w = 900u32;
        let h = 600u32;
        let layout = app.compute_layout(w, h);

        let before = app.render_rgba32(w, h);
        // Click "Settings" menu (index 4)
        let settings_r = layout.menu_rects[4];
        assert_eq!(
            app.handle_click(w, h, settings_r.x + 6, settings_r.y + 6),
            HitRegion::MenuItem(4)
        );
        assert_eq!(app.open_menu_index, Some(4));

        let with_menu = app.render_rgba32(w, h);
        assert_ne!(before, with_menu);

        // Click "Dark theme" item inside the dropdown popup
        let (_, items) = app.open_menu_dropdown_rects(&layout).unwrap();
        let (dark_rect, _) = items
            .iter()
            .find(|(_, item)| item.id == IDM_THEME_DARK)
            .copied()
            .unwrap();
        assert_eq!(
            app.handle_click(w, h, dark_rect.x + 10, dark_rect.y + 6),
            HitRegion::MenuDropdownItem(IDM_THEME_DARK)
        );
        assert_eq!(app.theme, PaintTheme::Dark);
        assert!(app.open_menu_index.is_none());
    }

    #[test]
    fn selection_clipboard_cut_copy_paste_and_remove_bg() {
        let mut app = Win11MsPaintRecomp::new(20, 20);
        // Paint an interior red square at 6..=13, 6..=13 on white canvas
        app.color1 = [0xFF, 0x00, 0x00, 0xFF];
        assert!(app.draw_rect(6, 6, 13, 13, true, false));

        // Remove background clears border white to alpha=0 while preserving red interior
        assert!(app.dispatch_command(IDM_EDIT_REMOVE_BG));
        let corner_idx = 0;
        let center_idx = (10 * 20 + 10) * 4;
        assert_eq!(app.layers[0].pixels[corner_idx + 3], 0);
        assert_eq!(&app.layers[0].pixels[center_idx..center_idx + 4], &[0xFF, 0x00, 0x00, 0xFF]);

        // Select the red square, cut it, and paste it onto a new layer
        app.select_rect(6, 6, 13, 13);
        assert!(app.selection().is_some());
        assert!(app.dispatch_command(IDM_EDIT_CUT));
        // Base layer center was cleared
        assert_ne!(&app.layers[0].pixels[center_idx..center_idx + 4], &[0xFF, 0x00, 0x00, 0xFF]);

        // Paste creates a second layer with red pixels at (0, 0)
        assert!(app.dispatch_command(IDM_EDIT_PASTE));
        assert_eq!(app.layers.len(), 2);
        assert_eq!(&app.layers[1].pixels[0..4], &[0xFF, 0x00, 0x00, 0xFF]);
    }

    #[test]
    fn pointer_drag_shapes_rotation_skew_and_accelerators() {
        let mut app = Win11MsPaintRecomp::new(40, 24);
        let w = 900u32;
        let h = 600u32;
        let layout = app.compute_layout(w, h);
        let cr = layout.canvas_rect;

        // Drag Rectangle tool across the canvas
        app.active_tool = PaintTool::Rectangle;
        app.stroke_size = 1;
        app.color1 = [0x00, 0x67, 0xC0, 0xFF];
        app.handle_pointer_down(w, h, cr.x + 2, cr.y + 2);
        app.handle_pointer_move(w, h, cr.x + 12, cr.y + 10);
        app.handle_pointer_up(w, h, cr.x + 12, cr.y + 10);
        let corner = (2 * 40 + 2) * 4;
        assert_eq!(&app.layers[0].pixels[corner..corner + 4], &[0x00, 0x67, 0xC0, 0xFF]);

        // Rotate 90 CW swaps 40x24 -> 24x40, then CCW restores 40x24
        assert!(app.dispatch_command(IDM_EDIT_ROTATE_90_CW));
        assert_eq!((app.canvas_width, app.canvas_height), (24, 40));
        assert!(app.dispatch_command(IDM_EDIT_ROTATE_90_CCW));
        assert_eq!((app.canvas_width, app.canvas_height), (40, 24));

        // Keyboard accelerators: Ctrl+Shift+N adds layer, Ctrl+R toggles rulers, Ctrl+G toggles gridlines
        assert!(app.handle_accelerator(FVIRTKEY | FCONTROL | FSHIFT, b'N' as u16));
        assert_eq!(app.layers.len(), 2);
        assert!(app.handle_accelerator(FVIRTKEY | FCONTROL, b'R' as u16));
        assert!(app.show_rulers);
        assert!(app.handle_accelerator(FVIRTKEY | FCONTROL, b'G' as u16));
        assert!(app.show_gridlines);
    }

    #[test]
    fn rulers_gridlines_and_dark_theme_rendering_contrast() {
        let mut app = Win11MsPaintRecomp::new(48, 36);
        app.set_zoom(200);
        let base_frame = app.render_rgba32(800, 520);

        app.show_rulers = true;
        app.show_gridlines = true;
        let overlay_frame = app.render_rgba32(800, 520);
        assert_ne!(base_frame, overlay_frame);

        // In Dark mode, the theme toggle button interior uses Dark Fluent card_bg, not bright white
        app.set_theme(PaintTheme::Dark);
        let layout = app.compute_layout(800, 520);
        let dark_frame = app.render_rgba32(800, 520);
        let tr = layout.theme_toggle_rect;
        let sample_idx = ((tr.y as usize + 2) * 800 + (tr.x as usize + 2)) * 4;
        assert_eq!(&dark_frame[sample_idx..sample_idx + 4], &FluentPalette::DARK.card_bg);
    }

    #[test]
    fn all_shapes_drag_fill_eraser_text_and_undo_redo_mutate_canvas_cleanly() {
        let (win_w, win_h) = (960u32, 600u32);
        let mut app = Win11MsPaintRecomp::new(160, 120);
        let layout = app.compute_layout(win_w, win_h);
        let cr = layout.canvas_rect;
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        let count_non_white = |a: &Win11MsPaintRecomp| -> usize {
            a.composite_canvas()
                .chunks_exact(4)
                .filter(|px| *px != white)
                .count()
        };

        let shapes: Vec<PaintTool> = PaintTool::ALL
            .iter()
            .copied()
            .filter(|t| t.is_shape())
            .collect();
        assert_eq!(shapes.len(), 21);

        app.color1 = [0x00, 0x67, 0xC0, 0xFF];
        app.set_stroke_size(2);
        for &shape in &shapes {
            let &(_, tool_r) = layout
                .tool_rects
                .iter()
                .find(|&&(t, _)| t == shape)
                .expect("shape button must exist in Mica toolbar");
            assert_eq!(
                app.handle_click(win_w, win_h, tool_r.x + tool_r.w / 2, tool_r.y + tool_r.h / 2),
                HitRegion::ToolButton(shape)
            );
            assert_eq!(app.active_tool, shape);

            let before = app.composite_canvas();
            app.handle_pointer_down(win_w, win_h, cr.x + 16, cr.y + 16);
            app.handle_pointer_move(win_w, win_h, cr.x + 88, cr.y + 72);
            // Live preview must mutate canvas BEFORE handle_pointer_up!
            assert_ne!(
                app.composite_canvas(),
                before,
                "live preview while dragging {:?} must mutate canvas before mouse-up",
                shape
            );
            assert!(app.cancel_interaction());
            assert_eq!(app.composite_canvas(), before, "cancel_interaction must restore pre-drag pixels");

            app.handle_pointer_down(win_w, win_h, cr.x + 16, cr.y + 16);
            app.handle_pointer_move(win_w, win_h, cr.x + 88, cr.y + 72);
            app.handle_pointer_up(win_w, win_h, cr.x + 88, cr.y + 72);
            assert_ne!(
                app.composite_canvas(),
                before,
                "dragging {:?} must mutate canvas pixels",
                shape
            );
            assert!(app.undo(), "undo after {:?} must succeed", shape);
            assert_eq!(app.composite_canvas(), before, "undo must restore exact pixels");
            assert!(app.redo(), "redo after {:?} must succeed", shape);
            assert_ne!(app.composite_canvas(), before, "redo must reapply {:?}", shape);
            assert!(app.undo());
        }

        // Stroke size presets (1px -> 3px -> 5px -> 8px) and thicker stroke pixel count.
        app.set_stroke_size(1);
        app.active_tool = PaintTool::Line;
        app.handle_pointer_down(win_w, win_h, cr.x + 10, cr.y + 20);
        app.handle_pointer_move(win_w, win_h, cr.x + 100, cr.y + 20);
        app.handle_pointer_up(win_w, win_h, cr.x + 100, cr.y + 20);
        let thin_px = count_non_white(&app);
        assert!(app.undo());

        assert_eq!(app.cycle_stroke_size(), 3);
        assert_eq!(app.cycle_stroke_size(), 5);
        assert_eq!(app.cycle_stroke_size(), 8);
        app.handle_pointer_down(win_w, win_h, cr.x + 10, cr.y + 20);
        app.handle_pointer_move(win_w, win_h, cr.x + 100, cr.y + 20);
        app.handle_pointer_up(win_w, win_h, cr.x + 100, cr.y + 20);
        let thick_px = count_non_white(&app);
        assert!(thick_px > thin_px * 2, "8px stroke must produce more pixels than 1px");
        assert!(app.undo());

        // Fill bucket + Eyedropper + Eraser + Undo/Redo.
        let red = [0xD1, 0x34, 0x38, 0xFF];
        app.color1 = red;
        app.active_tool = PaintTool::Fill;
        app.handle_pointer_down(win_w, win_h, cr.x + 20, cr.y + 20);
        app.handle_pointer_up(win_w, win_h, cr.x + 20, cr.y + 20);
        assert!(count_non_white(&app) > 10_000, "fill bucket must fill canvas");

        app.color1 = [0x00, 0x00, 0x00, 0xFF];
        app.active_tool = PaintTool::ColorPicker;
        app.handle_click(win_w, win_h, cr.x + 20, cr.y + 20);
        assert_eq!(app.color1, red, "eyedropper left-click must sample into Color 1");
        app.handle_secondary_click(win_w, win_h, cr.x + 20, cr.y + 20);
        assert_eq!(app.color2, red, "eyedropper right-click must sample into Color 2");
        app.color2 = white;

        let filled = app.composite_canvas();
        app.active_tool = PaintTool::Eraser;
        app.set_stroke_size(6);
        app.handle_pointer_down(win_w, win_h, cr.x + 24, cr.y + 24);
        app.handle_pointer_move(win_w, win_h, cr.x + 64, cr.y + 24);
        app.handle_pointer_up(win_w, win_h, cr.x + 64, cr.y + 24);
        assert_ne!(app.composite_canvas(), filled, "eraser drag must mutate canvas");

        assert!(app.undo());
        assert!(app.undo());
        assert_eq!(count_non_white(&app), 0);

        // Text tool interactive click + live typing + commit + explicit TrueType text stamping + undo/redo.
        app.color1 = [0x12, 0x12, 0x12, 0xFF];
        app.set_stroke_size(5);
        app.active_tool = PaintTool::Text;
        app.handle_pointer_down(win_w, win_h, cr.x + 12, cr.y + 20);
        app.handle_pointer_up(win_w, win_h, cr.x + 12, cr.y + 20);
        assert!(app.active_text().is_some(), "Text tool click must open interactive text box");
        for ch in "Paintt\x08".chars() {
            assert!(app.key_char(ch));
        }
        assert_eq!(app.active_text().map(|t| t.text.as_str()), Some("Paint"));
        assert!(app.commit_text());
        assert!(app.active_text().is_none());
        let after_click_text = count_non_white(&app);
        assert!(
            after_click_text >= 12,
            "Committed interactive text must render crisp TrueType glyphs (got {} pixels)",
            after_click_text
        );
        assert!(app.draw_text_at(12, 54, "Win11", false));
        assert!(count_non_white(&app) > after_click_text);
        assert!(app.undo());
        assert_eq!(count_non_white(&app), after_click_text);
    }
}
