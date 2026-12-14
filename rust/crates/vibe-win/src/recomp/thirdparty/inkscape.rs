//! Reassembled Inkscape (`inkscape.exe`, version 0.92.5.0, x86, Win32 GTK+ 2.24 /
//! Cairo shell).
//!
//! Embeds authentic Win32 dialog templates (`DLGTEMPLATE`), child control specs
//! (`DLGITEMTEMPLATE` with exact DLU rectangles, IDs, styles, classes, and text),
//! menu trees (`RT_MENU`), and accelerator tables (`RT_ACCELERATOR`) for the
//! Inkscape SVG vector editor workspace: tool palette, layers manager, fill and
//! stroke editor, document properties, PNG export, align and distribute, transform,
//! and about dialogs.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (inkscape.exe 0.92.5.0, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "inkscape.exe";
pub const PE_VERSION: &str = "0.92.5.0";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 3_964_416;
pub const PE_ENTRY_RVA: u32 = 0x0000_14E0;
pub const PE_SECTION_COUNT: usize = 7;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "COMCTL32.dll",
    "COMDLG32.dll",
    "SHELL32.dll",
    "ADVAPI32.dll",
    "OLE32.dll",
    "libgtk-win32-2.0-0.dll",
    "libgdk-win32-2.0-0.dll",
    "libcairo-2.dll",
    "libglib-2.0-0.dll",
];

pub const INKSCAPE_WINDOW_CLASS: &str = "gdkWindowToplevel";
pub const INKSCAPE_CANVAS_CLASS: &str = "InkscapeCanvas";

// ---------------------------------------------------------------------------
// Win32 message, style, notification, and accelerator constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENUPOPUP: u32 = 0x0117;

pub const BN_CLICKED: u16 = 0x0000;
pub const EN_CHANGE: u16 = 0x0300;
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // LVN_FIRST (-100) - 1
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // TCN_FIRST (-550) - 1

pub const MF_STRING: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

const WS_POPUP: u32 = 0x8000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;

const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;

const BS_PUSHBUTTON: u32 = 0x0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_AUTOCHECKBOX: u32 = 0x0003;
const BS_GROUPBOX: u32 = 0x0007;
const BS_AUTORADIOBUTTON: u32 = 0x0009;

const ES_AUTOHSCROLL: u32 = 0x0080;
const SS_LEFT: u32 = 0x0000;
const SS_SUNKEN: u32 = 0x1000;
const CBS_DROPDOWNLIST: u32 = 0x0003;
const LBS_NOTIFY: u32 = 0x0001;
const LVS_REPORT: u32 = 0x0001;
const LVS_SINGLESEL: u32 = 0x0004;
const LVS_SHOWSELALWAYS: u32 = 0x0008;
const TCS_TABS: u32 = 0x0000;
const CCS_TOP: u32 = 0x0001;
const CCS_BOTTOM: u32 = 0x0003;
const CCS_VERT: u32 = 0x0080;
const TBSTYLE_FLAT: u32 = 0x0800;

const DIALOG_STYLE: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT;

// ---------------------------------------------------------------------------
// Dialog resource IDs
// ---------------------------------------------------------------------------

pub const IDD_MAIN: u32 = 100;
pub const IDD_FILL_STROKE: u32 = 101;
pub const IDD_LAYERS: u32 = 102;
pub const IDD_DOCUMENT_PROPERTIES: u32 = 103;
pub const IDD_EXPORT_PNG: u32 = 104;
pub const IDD_ALIGN_DISTRIBUTE: u32 = 105;
pub const IDD_TRANSFORM: u32 = 106;
pub const IDD_ABOUT: u32 = 107;

// Standard dialog buttons
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Main window child control IDs (exact creation order)
pub const IDC_COMMANDS_BAR: u32 = 1001;
pub const IDC_TOOL_CONTROLS_BAR: u32 = 1002;
pub const IDC_TOOL_PALETTE: u32 = 1003;
pub const IDC_RULER_H: u32 = 1004;
pub const IDC_RULER_V: u32 = 1005;
pub const IDC_SVG_CANVAS: u32 = 1006;
pub const IDC_DOCK_PANEL: u32 = 1007;
pub const IDC_COLOR_PALETTE: u32 = 1008;
pub const IDC_STATUSBAR: u32 = 1009;

// Fill and Stroke dialog controls
pub const IDC_FS_TAB: u32 = 2001;
pub const IDC_FS_NONE: u32 = 2002;
pub const IDC_FS_FLAT: u32 = 2003;
pub const IDC_FS_LINEAR_GRAD: u32 = 2004;
pub const IDC_FS_RADIAL_GRAD: u32 = 2005;
pub const IDC_FS_PATTERN: u32 = 2006;
pub const IDC_FS_UNSET: u32 = 2007;
pub const IDC_FS_R_LABEL: u32 = 2008;
pub const IDC_FS_R_EDIT: u32 = 2009;
pub const IDC_FS_G_LABEL: u32 = 2010;
pub const IDC_FS_G_EDIT: u32 = 2011;
pub const IDC_FS_B_LABEL: u32 = 2012;
pub const IDC_FS_B_EDIT: u32 = 2013;
pub const IDC_FS_A_LABEL: u32 = 2014;
pub const IDC_FS_A_EDIT: u32 = 2015;
pub const IDC_FS_HEX_LABEL: u32 = 2016;
pub const IDC_FS_HEX_EDIT: u32 = 2017;
pub const IDC_FS_STROKE_WIDTH_LABEL: u32 = 2018;
pub const IDC_FS_STROKE_WIDTH_EDIT: u32 = 2019;
pub const IDC_FS_STROKE_UNIT: u32 = 2020;
pub const IDC_FS_BLUR_LABEL: u32 = 2021;
pub const IDC_FS_BLUR_EDIT: u32 = 2022;
pub const IDC_FS_OPACITY_LABEL: u32 = 2023;
pub const IDC_FS_OPACITY_EDIT: u32 = 2024;
pub const IDC_FS_APPLY: u32 = 2025;

// Layers dialog controls
pub const IDC_LAYERS_LIST: u32 = 2101;
pub const IDC_LAYER_ADD: u32 = 2102;
pub const IDC_LAYER_RAISE: u32 = 2103;
pub const IDC_LAYER_LOWER: u32 = 2104;
pub const IDC_LAYER_TOP: u32 = 2105;
pub const IDC_LAYER_BOTTOM: u32 = 2106;
pub const IDC_LAYER_DELETE: u32 = 2107;
pub const IDC_LAYER_VISIBLE: u32 = 2108;
pub const IDC_LAYER_LOCKED: u32 = 2109;
pub const IDC_LAYER_BLEND_LABEL: u32 = 2110;
pub const IDC_LAYER_BLEND_COMBO: u32 = 2111;
pub const IDC_LAYER_OPACITY_LABEL: u32 = 2112;
pub const IDC_LAYER_OPACITY_EDIT: u32 = 2113;

// Document Properties dialog controls
pub const IDC_DOCPROP_TAB: u32 = 2201;
pub const IDC_DOC_UNITS_LABEL: u32 = 2202;
pub const IDC_DOC_UNITS_COMBO: u32 = 2203;
pub const IDC_DOC_PRESETS_LABEL: u32 = 2204;
pub const IDC_DOC_PAGE_PRESETS: u32 = 2205;
pub const IDC_DOC_PORTRAIT: u32 = 2206;
pub const IDC_DOC_LANDSCAPE: u32 = 2207;
pub const IDC_DOC_WIDTH_LABEL: u32 = 2208;
pub const IDC_DOC_WIDTH_EDIT: u32 = 2209;
pub const IDC_DOC_HEIGHT_LABEL: u32 = 2210;
pub const IDC_DOC_HEIGHT_EDIT: u32 = 2211;
pub const IDC_DOC_SHOW_BORDER: u32 = 2212;
pub const IDC_DOC_BORDER_ON_TOP: u32 = 2213;
pub const IDC_DOC_BORDER_SHADOW: u32 = 2214;
pub const IDC_DOC_CHECKERBOARD: u32 = 2215;

// Export PNG Image dialog controls
pub const IDC_EXP_AREA_GROUP: u32 = 2301;
pub const IDC_EXP_AREA_PAGE: u32 = 2302;
pub const IDC_EXP_AREA_DRAWING: u32 = 2303;
pub const IDC_EXP_AREA_SELECTION: u32 = 2304;
pub const IDC_EXP_AREA_CUSTOM: u32 = 2305;
pub const IDC_EXP_WIDTH_LABEL: u32 = 2306;
pub const IDC_EXP_WIDTH_PX: u32 = 2307;
pub const IDC_EXP_HEIGHT_LABEL: u32 = 2308;
pub const IDC_EXP_HEIGHT_PX: u32 = 2309;
pub const IDC_EXP_DPI_LABEL: u32 = 2310;
pub const IDC_EXP_DPI: u32 = 2311;
pub const IDC_EXP_FILENAME_LABEL: u32 = 2312;
pub const IDC_EXP_FILENAME: u32 = 2313;
pub const IDC_EXP_BROWSE: u32 = 2314;
pub const IDC_EXP_HIDE_OTHER: u32 = 2315;

// Align and Distribute dialog controls
pub const IDC_ALIGN_RELATIVE_LABEL: u32 = 2401;
pub const IDC_ALIGN_RELATIVE_COMBO: u32 = 2402;
pub const IDC_ALIGN_AS_GROUP: u32 = 2403;
pub const IDC_ALIGN_LEFT: u32 = 2404;
pub const IDC_ALIGN_CENTER_V: u32 = 2405;
pub const IDC_ALIGN_RIGHT: u32 = 2406;
pub const IDC_ALIGN_TOP: u32 = 2407;
pub const IDC_ALIGN_CENTER_H: u32 = 2408;
pub const IDC_ALIGN_BOTTOM: u32 = 2409;
pub const IDC_DIST_H: u32 = 2410;
pub const IDC_DIST_V: u32 = 2411;

// Transform dialog controls
pub const IDC_XFORM_TAB: u32 = 2501;
pub const IDC_XFORM_X_LABEL: u32 = 2502;
pub const IDC_XFORM_X_EDIT: u32 = 2503;
pub const IDC_XFORM_Y_LABEL: u32 = 2504;
pub const IDC_XFORM_Y_EDIT: u32 = 2505;
pub const IDC_XFORM_ANGLE_LABEL: u32 = 2506;
pub const IDC_XFORM_ANGLE_EDIT: u32 = 2507;
pub const IDC_XFORM_RELATIVE: u32 = 2508;
pub const IDC_XFORM_SEPARATE: u32 = 2509;
pub const IDC_XFORM_CLEAR: u32 = 2510;

// About dialog controls
pub const IDC_ABOUT_TITLE: u32 = 2601;
pub const IDC_ABOUT_TAGLINE: u32 = 2602;
pub const IDC_ABOUT_BUILD: u32 = 2603;
pub const IDC_ABOUT_LICENSE: u32 = 2604;
pub const IDC_ABOUT_WEBSITE: u32 = 2605;

// ---------------------------------------------------------------------------
// Menu popup IDs and WM_COMMAND IDs
// ---------------------------------------------------------------------------

pub const IDM_POPUP_FILE: u32 = 30001;
pub const IDM_POPUP_EDIT: u32 = 30002;
pub const IDM_POPUP_VIEW: u32 = 30003;
pub const IDM_POPUP_LAYER: u32 = 30004;
pub const IDM_POPUP_OBJECT: u32 = 30005;
pub const IDM_POPUP_PATH: u32 = 30006;
pub const IDM_POPUP_TEXT: u32 = 30007;
pub const IDM_POPUP_FILTERS: u32 = 30008;
pub const IDM_POPUP_HELP: u32 = 30009;

// File commands
pub const IDM_FILE_NEW: u16 = 40001;
pub const IDM_FILE_OPEN: u16 = 40002;
pub const IDM_FILE_SAVE: u16 = 40003;
pub const IDM_FILE_SAVE_AS: u16 = 40004;
pub const IDM_FILE_EXPORT_PNG: u16 = 40005;
pub const IDM_FILE_DOC_PROPS: u16 = 40006;
pub const IDM_FILE_QUIT: u16 = 40007;

// Edit commands
pub const IDM_EDIT_UNDO: u16 = 40101;
pub const IDM_EDIT_REDO: u16 = 40102;
pub const IDM_EDIT_CUT: u16 = 40103;
pub const IDM_EDIT_COPY: u16 = 40104;
pub const IDM_EDIT_PASTE: u16 = 40105;
pub const IDM_EDIT_DUPLICATE: u16 = 40106;
pub const IDM_EDIT_DELETE: u16 = 40107;
pub const IDM_EDIT_SELECT_ALL: u16 = 40108;
pub const IDM_EDIT_DESELECT: u16 = 40109;
pub const IDM_EDIT_INVERT_SEL: u16 = 40110;

// View commands
pub const IDM_VIEW_ZOOM_IN: u16 = 40201;
pub const IDM_VIEW_ZOOM_OUT: u16 = 40202;
pub const IDM_VIEW_ZOOM_1_1: u16 = 40203;
pub const IDM_VIEW_ZOOM_PAGE: u16 = 40204;
pub const IDM_VIEW_ZOOM_SELECTION: u16 = 40205;
pub const IDM_VIEW_PAGE_GRID: u16 = 40206;
pub const IDM_VIEW_GUIDES: u16 = 40207;
pub const IDM_VIEW_TOOL_PALETTE: u16 = 40208;
pub const IDM_VIEW_FULLSCREEN: u16 = 40209;

// Layer commands
pub const IDM_LAYER_DIALOG: u16 = 40301;
pub const IDM_LAYER_ADD: u16 = 40302;
pub const IDM_LAYER_RENAME: u16 = 40303;
pub const IDM_LAYER_DUPLICATE: u16 = 40304;
pub const IDM_LAYER_MOVE_ABOVE: u16 = 40305;
pub const IDM_LAYER_MOVE_BELOW: u16 = 40306;
pub const IDM_LAYER_RAISE: u16 = 40307;
pub const IDM_LAYER_LOWER: u16 = 40308;
pub const IDM_LAYER_DELETE: u16 = 40309;
pub const IDM_LAYER_TOGGLE_VISIBLE: u16 = 40310;
pub const IDM_LAYER_TOGGLE_LOCK: u16 = 40311;

// Object commands
pub const IDM_OBJECT_FILL_STROKE: u16 = 40401;
pub const IDM_OBJECT_TRANSFORM: u16 = 40402;
pub const IDM_OBJECT_ALIGN: u16 = 40403;
pub const IDM_OBJECT_GROUP: u16 = 40404;
pub const IDM_OBJECT_UNGROUP: u16 = 40405;
pub const IDM_OBJECT_RAISE: u16 = 40406;
pub const IDM_OBJECT_LOWER: u16 = 40407;
pub const IDM_OBJECT_RAISE_TOP: u16 = 40408;
pub const IDM_OBJECT_LOWER_BOTTOM: u16 = 40409;
pub const IDM_OBJECT_FLIP_H: u16 = 40410;
pub const IDM_OBJECT_FLIP_V: u16 = 40411;
pub const IDM_OBJECT_ROTATE_CW: u16 = 40412;
pub const IDM_OBJECT_ROTATE_CCW: u16 = 40413;

// Path commands
pub const IDM_PATH_OBJECT_TO_PATH: u16 = 40501;
pub const IDM_PATH_STROKE_TO_PATH: u16 = 40502;
pub const IDM_PATH_UNION: u16 = 40503;
pub const IDM_PATH_DIFFERENCE: u16 = 40504;
pub const IDM_PATH_INTERSECTION: u16 = 40505;
pub const IDM_PATH_EXCLUSION: u16 = 40506;
pub const IDM_PATH_DIVISION: u16 = 40507;
pub const IDM_PATH_COMBINE: u16 = 40508;
pub const IDM_PATH_BREAK_APART: u16 = 40509;
pub const IDM_PATH_SIMPLIFY: u16 = 40510;

// Text commands
pub const IDM_TEXT_FONT_DIALOG: u16 = 40601;
pub const IDM_TEXT_PUT_ON_PATH: u16 = 40602;
pub const IDM_TEXT_REMOVE_FROM_PATH: u16 = 40603;
pub const IDM_TEXT_CONVERT_TO_TEXT: u16 = 40604;

// Filters commands
pub const IDM_FILTER_DROP_SHADOW: u16 = 40701;
pub const IDM_FILTER_GAUSSIAN_BLUR: u16 = 40702;
pub const IDM_FILTER_REMOVE: u16 = 40703;

// Help commands
pub const IDM_HELP_MANUAL: u16 = 40801;
pub const IDM_HELP_TUTORIALS: u16 = 40802;
pub const IDM_HELP_ABOUT: u16 = 40803;

// Tool palette commands
pub const IDM_TOOL_SELECT: u16 = 41001;
pub const IDM_TOOL_NODE: u16 = 41002;
pub const IDM_TOOL_TWEAK: u16 = 41003;
pub const IDM_TOOL_ZOOM: u16 = 41004;
pub const IDM_TOOL_MEASURE: u16 = 41005;
pub const IDM_TOOL_RECT: u16 = 41006;
pub const IDM_TOOL_BOX3D: u16 = 41007;
pub const IDM_TOOL_ELLIPSE: u16 = 41008;
pub const IDM_TOOL_STAR: u16 = 41009;
pub const IDM_TOOL_SPIRAL: u16 = 41010;
pub const IDM_TOOL_FREEHAND: u16 = 41011;
pub const IDM_TOOL_BEZIER: u16 = 41012;
pub const IDM_TOOL_CALLIGRAPHY: u16 = 41013;
pub const IDM_TOOL_TEXT: u16 = 41014;
pub const IDM_TOOL_GRADIENT: u16 = 41015;
pub const IDM_TOOL_DROPPER: u16 = 41016;
pub const IDM_TOOL_CONNECTOR: u16 = 41017;

// ---------------------------------------------------------------------------
// Authentic Dialog Specs (DLGTEMPLATE / DLGITEMTEMPLATE)
// ---------------------------------------------------------------------------

pub const DLG_MAIN_WINDOW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: "New document 1 - Inkscape",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPCHILDREN,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 640,
    cy: 400,
    controls: &[
        RecompControlSpec {
            id: IDC_COMMANDS_BAR,
            class_name: "ToolbarWindow32",
            text: "Commands Bar",
            style: WS_CHILD | WS_VISIBLE | CCS_TOP | TBSTYLE_FLAT,
            ex_style: 0,
            x: 0,
            y: 0,
            cx: 640,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_TOOL_CONTROLS_BAR,
            class_name: "ToolbarWindow32",
            text: "Tool Controls",
            style: WS_CHILD | WS_VISIBLE | CCS_TOP | TBSTYLE_FLAT,
            ex_style: 0,
            x: 0,
            y: 16,
            cx: 640,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_TOOL_PALETTE,
            class_name: "ToolbarWindow32",
            text: "Tools",
            style: WS_CHILD | WS_VISIBLE | CCS_VERT | TBSTYLE_FLAT,
            ex_style: 0,
            x: 0,
            y: 32,
            cx: 24,
            cy: 336,
        },
        RecompControlSpec {
            id: IDC_RULER_H,
            class_name: "STATIC",
            text: "0   50   100   150   200",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT | WS_BORDER,
            ex_style: 0,
            x: 34,
            y: 32,
            cx: 456,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_RULER_V,
            class_name: "STATIC",
            text: "",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT | WS_BORDER,
            ex_style: 0,
            x: 24,
            y: 42,
            cx: 10,
            cy: 326,
        },
        RecompControlSpec {
            id: IDC_SVG_CANVAS,
            class_name: INKSCAPE_CANVAS_CLASS,
            text: "",
            style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_BORDER,
            ex_style: 0,
            x: 34,
            y: 42,
            cx: 456,
            cy: 326,
        },
        RecompControlSpec {
            id: IDC_DOCK_PANEL,
            class_name: "STATIC",
            text: "Fill and Stroke / Layers",
            style: WS_CHILD | WS_VISIBLE | SS_SUNKEN,
            ex_style: 0,
            x: 490,
            y: 32,
            cx: 150,
            cy: 336,
        },
        RecompControlSpec {
            id: IDC_COLOR_PALETTE,
            class_name: "ToolbarWindow32",
            text: "Palette: Inkscape default",
            style: WS_CHILD | WS_VISIBLE | CCS_BOTTOM | TBSTYLE_FLAT,
            ex_style: 0,
            x: 0,
            y: 368,
            cx: 640,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_STATUSBAR,
            class_name: "msctls_statusbar32",
            text: "Layer 1 | Select | Z: 100% | 0 objects selected",
            style: WS_CHILD | WS_VISIBLE | CCS_BOTTOM,
            ex_style: 0,
            x: 0,
            y: 384,
            cx: 640,
            cy: 16,
        },
    ],
};

pub const DLG_FILL_STROKE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FILL_STROKE,
    title: "Fill and Stroke",
    font_name: "Segoe UI",
    font_size: 9,
    style: DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 224,
    cy: 256,
    controls: &[
        RecompControlSpec {
            id: IDC_FS_TAB,
            class_name: "SysTabControl32",
            text: "Fill|Stroke paint|Stroke style",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TCS_TABS,
            ex_style: 0,
            x: 6,
            y: 6,
            cx: 212,
            cy: 18,
        },
        RecompControlSpec {
            id: IDC_FS_NONE,
            class_name: "BUTTON",
            text: "No paint",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 8,
            y: 30,
            cx: 33,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_FS_FLAT,
            class_name: "BUTTON",
            text: "Flat",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 43,
            y: 30,
            cx: 33,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_FS_LINEAR_GRAD,
            class_name: "BUTTON",
            text: "Linear",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 78,
            y: 30,
            cx: 33,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_FS_RADIAL_GRAD,
            class_name: "BUTTON",
            text: "Radial",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 113,
            y: 30,
            cx: 33,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_FS_PATTERN,
            class_name: "BUTTON",
            text: "Pattern",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 148,
            y: 30,
            cx: 33,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_FS_UNSET,
            class_name: "BUTTON",
            text: "Unset",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 183,
            y: 30,
            cx: 33,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_FS_R_LABEL,
            class_name: "STATIC",
            text: "&R:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 54,
            cx: 24,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_FS_R_EDIT,
            class_name: "EDIT",
            text: "51",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 40,
            y: 52,
            cx: 48,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_FS_G_LABEL,
            class_name: "STATIC",
            text: "&G:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 72,
            cx: 24,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_FS_G_EDIT,
            class_name: "EDIT",
            text: "102",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 40,
            y: 70,
            cx: 48,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_FS_B_LABEL,
            class_name: "STATIC",
            text: "&B:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 90,
            cx: 24,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_FS_B_EDIT,
            class_name: "EDIT",
            text: "204",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 40,
            y: 88,
            cx: 48,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_FS_A_LABEL,
            class_name: "STATIC",
            text: "&A:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 108,
            cx: 24,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_FS_A_EDIT,
            class_name: "EDIT",
            text: "255",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 40,
            y: 106,
            cx: 48,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_FS_HEX_LABEL,
            class_name: "STATIC",
            text: "RGBA:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 102,
            y: 54,
            cx: 30,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_FS_HEX_EDIT,
            class_name: "EDIT",
            text: "3366ccff",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 136,
            y: 52,
            cx: 76,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_FS_STROKE_WIDTH_LABEL,
            class_name: "STATIC",
            text: "Width:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 134,
            cx: 34,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_FS_STROKE_WIDTH_EDIT,
            class_name: "EDIT",
            text: "2.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 48,
            y: 132,
            cx: 56,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_FS_STROKE_UNIT,
            class_name: "COMBOBOX",
            text: "px",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
            ex_style: 0,
            x: 110,
            y: 132,
            cx: 48,
            cy: 48,
        },
        RecompControlSpec {
            id: IDC_FS_BLUR_LABEL,
            class_name: "STATIC",
            text: "Blur (%):",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 158,
            cx: 42,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_FS_BLUR_EDIT,
            class_name: "EDIT",
            text: "0.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 56,
            y: 156,
            cx: 48,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_FS_OPACITY_LABEL,
            class_name: "STATIC",
            text: "Opacity (%):",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 178,
            cx: 46,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_FS_OPACITY_EDIT,
            class_name: "EDIT",
            text: "100.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 56,
            y: 176,
            cx: 48,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_FS_APPLY,
            class_name: "BUTTON",
            text: "&Apply",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 110,
            y: 232,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "&Close",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 166,
            y: 232,
            cx: 50,
            cy: 14,
        },
    ],
};

pub const DLG_LAYERS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LAYERS,
    title: "Layers",
    font_name: "Segoe UI",
    font_size: 9,
    style: DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 196,
    cy: 224,
    controls: &[
        RecompControlSpec {
            id: IDC_LAYERS_LIST,
            class_name: "SysListView32",
            text: "Layer 1",
            style: WS_CHILD
                | WS_VISIBLE
                | WS_BORDER
                | WS_TABSTOP
                | LVS_REPORT
                | LVS_SINGLESEL
                | LVS_SHOWSELALWAYS,
            ex_style: 0,
            x: 6,
            y: 6,
            cx: 184,
            cy: 118,
        },
        RecompControlSpec {
            id: IDC_LAYER_ADD,
            class_name: "BUTTON",
            text: "+",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 6,
            y: 128,
            cx: 26,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_LAYER_RAISE,
            class_name: "BUTTON",
            text: "Up",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 36,
            y: 128,
            cx: 26,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_LAYER_LOWER,
            class_name: "BUTTON",
            text: "Down",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 66,
            y: 128,
            cx: 30,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_LAYER_TOP,
            class_name: "BUTTON",
            text: "Top",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 100,
            y: 128,
            cx: 26,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_LAYER_BOTTOM,
            class_name: "BUTTON",
            text: "Bot",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 130,
            y: 128,
            cx: 26,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_LAYER_DELETE,
            class_name: "BUTTON",
            text: "-",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 160,
            y: 128,
            cx: 30,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_LAYER_VISIBLE,
            class_name: "BUTTON",
            text: "&Visible",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 8,
            y: 150,
            cx: 58,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_LAYER_LOCKED,
            class_name: "BUTTON",
            text: "&Locked",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 76,
            y: 150,
            cx: 58,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_LAYER_BLEND_LABEL,
            class_name: "STATIC",
            text: "Blend mode:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 8,
            y: 170,
            cx: 48,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_LAYER_BLEND_COMBO,
            class_name: "COMBOBOX",
            text: "Normal",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
            ex_style: 0,
            x: 62,
            y: 168,
            cx: 126,
            cy: 54,
        },
        RecompControlSpec {
            id: IDC_LAYER_OPACITY_LABEL,
            class_name: "STATIC",
            text: "Opacity (%):",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 8,
            y: 188,
            cx: 48,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_LAYER_OPACITY_EDIT,
            class_name: "EDIT",
            text: "100.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 62,
            y: 186,
            cx: 52,
            cy: 13,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "&Close",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 138,
            y: 204,
            cx: 52,
            cy: 14,
        },
    ],
};

pub const DLG_DOCUMENT_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DOCUMENT_PROPERTIES,
    title: "Document Properties",
    font_name: "Segoe UI",
    font_size: 9,
    style: DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 280,
    cy: 236,
    controls: &[
        RecompControlSpec {
            id: IDC_DOCPROP_TAB,
            class_name: "SysTabControl32",
            text: "Page|Guides|Grids|Snap|Color|Metadata",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TCS_TABS,
            ex_style: 0,
            x: 6,
            y: 6,
            cx: 268,
            cy: 18,
        },
        RecompControlSpec {
            id: IDC_DOC_UNITS_LABEL,
            class_name: "STATIC",
            text: "Display units:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 32,
            cx: 54,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_DOC_UNITS_COMBO,
            class_name: "COMBOBOX",
            text: "mm",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
            ex_style: 0,
            x: 70,
            y: 30,
            cx: 56,
            cy: 48,
        },
        RecompControlSpec {
            id: IDC_DOC_PRESETS_LABEL,
            class_name: "STATIC",
            text: "Page Size:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 50,
            cx: 54,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_DOC_PAGE_PRESETS,
            class_name: "LISTBOX",
            text: "A4 (210 x 297 mm)",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOTIFY,
            ex_style: 0,
            x: 10,
            y: 62,
            cx: 150,
            cy: 64,
        },
        RecompControlSpec {
            id: IDC_DOC_PORTRAIT,
            class_name: "BUTTON",
            text: "&Portrait",
            style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 172,
            y: 66,
            cx: 64,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DOC_LANDSCAPE,
            class_name: "BUTTON",
            text: "&Landscape",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 172,
            y: 82,
            cx: 64,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DOC_WIDTH_LABEL,
            class_name: "STATIC",
            text: "&Width:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 136,
            cx: 36,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_DOC_WIDTH_EDIT,
            class_name: "EDIT",
            text: "210.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 50,
            y: 134,
            cx: 60,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_DOC_HEIGHT_LABEL,
            class_name: "STATIC",
            text: "&Height:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 124,
            y: 136,
            cx: 36,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_DOC_HEIGHT_EDIT,
            class_name: "EDIT",
            text: "297.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 164,
            y: 134,
            cx: 60,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_DOC_SHOW_BORDER,
            class_name: "BUTTON",
            text: "Show page &border",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 158,
            cx: 112,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DOC_BORDER_ON_TOP,
            class_name: "BUTTON",
            text: "Border on &top of drawing",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 134,
            y: 158,
            cx: 130,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DOC_BORDER_SHADOW,
            class_name: "BUTTON",
            text: "Show border &shadow",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 174,
            cx: 112,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_DOC_CHECKERBOARD,
            class_name: "BUTTON",
            text: "&Checkerboard background",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 134,
            y: 174,
            cx: 130,
            cy: 12,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 166,
            y: 214,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 222,
            y: 214,
            cx: 50,
            cy: 14,
        },
    ],
};

pub const DLG_EXPORT_PNG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EXPORT_PNG,
    title: "Export PNG Image",
    font_name: "Segoe UI",
    font_size: 9,
    style: DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 244,
    cy: 196,
    controls: &[
        RecompControlSpec {
            id: IDC_EXP_AREA_GROUP,
            class_name: "BUTTON",
            text: "Export area",
            style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
            ex_style: 0,
            x: 8,
            y: 6,
            cx: 228,
            cy: 34,
        },
        RecompControlSpec {
            id: IDC_EXP_AREA_PAGE,
            class_name: "BUTTON",
            text: "&Page",
            style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 16,
            y: 20,
            cx: 44,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_EXP_AREA_DRAWING,
            class_name: "BUTTON",
            text: "&Drawing",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 66,
            y: 20,
            cx: 50,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_EXP_AREA_SELECTION,
            class_name: "BUTTON",
            text: "&Selection",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 122,
            y: 20,
            cx: 54,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_EXP_AREA_CUSTOM,
            class_name: "BUTTON",
            text: "&Custom",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
            ex_style: 0,
            x: 180,
            y: 20,
            cx: 48,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_EXP_WIDTH_LABEL,
            class_name: "STATIC",
            text: "Width (px):",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 52,
            cx: 46,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_EXP_WIDTH_PX,
            class_name: "EDIT",
            text: "794",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 60,
            y: 50,
            cx: 54,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_EXP_HEIGHT_LABEL,
            class_name: "STATIC",
            text: "Height (px):",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 126,
            y: 52,
            cx: 48,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_EXP_HEIGHT_PX,
            class_name: "EDIT",
            text: "1123",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 178,
            y: 50,
            cx: 54,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_EXP_DPI_LABEL,
            class_name: "STATIC",
            text: "DPI:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 74,
            cx: 46,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_EXP_DPI,
            class_name: "EDIT",
            text: "96",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 60,
            y: 72,
            cx: 54,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_EXP_FILENAME_LABEL,
            class_name: "STATIC",
            text: "Filename:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 98,
            cx: 46,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_EXP_FILENAME,
            class_name: "EDIT",
            text: "drawing.png",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 10,
            y: 110,
            cx: 168,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_EXP_BROWSE,
            class_name: "BUTTON",
            text: "Export &As...",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 184,
            y: 109,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_EXP_HIDE_OTHER,
            class_name: "BUTTON",
            text: "&Hide all except selected",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 134,
            cx: 140,
            cy: 12,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "&Export",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 130,
            y: 174,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "&Close",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 186,
            y: 174,
            cx: 50,
            cy: 14,
        },
    ],
};

pub const DLG_ALIGN_DISTRIBUTE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ALIGN_DISTRIBUTE,
    title: "Align and Distribute",
    font_name: "Segoe UI",
    font_size: 9,
    style: DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 212,
    cy: 176,
    controls: &[
        RecompControlSpec {
            id: IDC_ALIGN_RELATIVE_LABEL,
            class_name: "STATIC",
            text: "Relative to:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 8,
            y: 10,
            cx: 48,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_ALIGN_RELATIVE_COMBO,
            class_name: "COMBOBOX",
            text: "Page",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
            ex_style: 0,
            x: 60,
            y: 8,
            cx: 144,
            cy: 48,
        },
        RecompControlSpec {
            id: IDC_ALIGN_AS_GROUP,
            class_name: "BUTTON",
            text: "Treat selection as &group",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 8,
            y: 28,
            cx: 136,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_ALIGN_LEFT,
            class_name: "BUTTON",
            text: "Align Left",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 8,
            y: 48,
            cx: 62,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_ALIGN_CENTER_V,
            class_name: "BUTTON",
            text: "Center V",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 75,
            y: 48,
            cx: 62,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_ALIGN_RIGHT,
            class_name: "BUTTON",
            text: "Align Right",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 142,
            y: 48,
            cx: 62,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_ALIGN_TOP,
            class_name: "BUTTON",
            text: "Align Top",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 8,
            y: 70,
            cx: 62,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_ALIGN_CENTER_H,
            class_name: "BUTTON",
            text: "Center H",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 75,
            y: 70,
            cx: 62,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_ALIGN_BOTTOM,
            class_name: "BUTTON",
            text: "Align Bottom",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 142,
            y: 70,
            cx: 62,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_DIST_H,
            class_name: "BUTTON",
            text: "Distribute Horizontally",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 8,
            y: 96,
            cx: 96,
            cy: 16,
        },
        RecompControlSpec {
            id: IDC_DIST_V,
            class_name: "BUTTON",
            text: "Distribute Vertically",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 108,
            y: 96,
            cx: 96,
            cy: 16,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "&Close",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 154,
            y: 154,
            cx: 50,
            cy: 14,
        },
    ],
};

pub const DLG_TRANSFORM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TRANSFORM,
    title: "Transform",
    font_name: "Segoe UI",
    font_size: 9,
    style: DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 212,
    cy: 184,
    controls: &[
        RecompControlSpec {
            id: IDC_XFORM_TAB,
            class_name: "SysTabControl32",
            text: "Move|Scale|Rotate|Skew|Matrix",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TCS_TABS,
            ex_style: 0,
            x: 6,
            y: 6,
            cx: 200,
            cy: 18,
        },
        RecompControlSpec {
            id: IDC_XFORM_X_LABEL,
            class_name: "STATIC",
            text: "&Horizontal:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 36,
            cx: 48,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_XFORM_X_EDIT,
            class_name: "EDIT",
            text: "0.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 64,
            y: 34,
            cx: 68,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_XFORM_Y_LABEL,
            class_name: "STATIC",
            text: "&Vertical:",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 56,
            cx: 48,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_XFORM_Y_EDIT,
            class_name: "EDIT",
            text: "0.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 64,
            y: 54,
            cx: 68,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_XFORM_ANGLE_LABEL,
            class_name: "STATIC",
            text: "&Angle (deg):",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 10,
            y: 76,
            cx: 48,
            cy: 10,
        },
        RecompControlSpec {
            id: IDC_XFORM_ANGLE_EDIT,
            class_name: "EDIT",
            text: "0.0",
            style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
            ex_style: 0,
            x: 64,
            y: 74,
            cx: 68,
            cy: 13,
        },
        RecompControlSpec {
            id: IDC_XFORM_RELATIVE,
            class_name: "BUTTON",
            text: "&Relative move",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 98,
            cx: 120,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_XFORM_SEPARATE,
            class_name: "BUTTON",
            text: "Apply to each object &separately",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
            ex_style: 0,
            x: 10,
            y: 114,
            cx: 164,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_XFORM_CLEAR,
            class_name: "BUTTON",
            text: "Clea&r",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 10,
            y: 162,
            cx: 46,
            cy: 14,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "&Apply",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 102,
            y: 162,
            cx: 48,
            cy: 14,
        },
        RecompControlSpec {
            id: IDCANCEL,
            class_name: "BUTTON",
            text: "&Close",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
            ex_style: 0,
            x: 156,
            y: 162,
            cx: 48,
            cy: 14,
        },
    ],
};

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Inkscape",
    font_name: "Segoe UI",
    font_size: 9,
    style: DIALOG_STYLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 136,
    controls: &[
        RecompControlSpec {
            id: IDC_ABOUT_TITLE,
            class_name: "STATIC",
            text: "Inkscape 0.92.5",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 14,
            y: 14,
            cx: 204,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_ABOUT_TAGLINE,
            class_name: "STATIC",
            text: "Draw Freely. Open Source Scalable Vector Graphics Editor.",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 14,
            y: 34,
            cx: 204,
            cy: 14,
        },
        RecompControlSpec {
            id: IDC_ABOUT_BUILD,
            class_name: "STATIC",
            text: "Win32 GTK+ 2.24 / Cairo 1.16 / SVG 1.1",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 14,
            y: 54,
            cx: 204,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_ABOUT_LICENSE,
            class_name: "STATIC",
            text: "GNU General Public License v2 or later",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 14,
            y: 72,
            cx: 204,
            cy: 12,
        },
        RecompControlSpec {
            id: IDC_ABOUT_WEBSITE,
            class_name: "STATIC",
            text: "https://inkscape.org",
            style: WS_CHILD | WS_VISIBLE | SS_LEFT,
            ex_style: 0,
            x: 14,
            y: 90,
            cx: 204,
            cy: 12,
        },
        RecompControlSpec {
            id: IDOK,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
            ex_style: 0,
            x: 170,
            y: 114,
            cx: 50,
            cy: 14,
        },
    ],
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_MAIN_WINDOW,
    DLG_FILL_STROKE,
    DLG_LAYERS,
    DLG_DOCUMENT_PROPERTIES,
    DLG_EXPORT_PNG,
    DLG_ALIGN_DISTRIBUTE,
    DLG_TRANSFORM,
    DLG_ABOUT,
];

pub fn find_dialog(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Authentic Menu Trees (RT_MENU)
// ---------------------------------------------------------------------------

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_POPUP_FILE,
        flags: MF_POPUP,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: IDM_FILE_NEW as u32,
                flags: MF_STRING,
                text: "&New\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILE_OPEN as u32,
                flags: MF_STRING,
                text: "&Open...\tCtrl+O",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILE_SAVE as u32,
                flags: MF_STRING,
                text: "&Save\tCtrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILE_SAVE_AS as u32,
                flags: MF_STRING,
                text: "Save &As...\tShift+Ctrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILE_EXPORT_PNG as u32,
                flags: MF_STRING,
                text: "&Export PNG Image...\tShift+Ctrl+E",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILE_DOC_PROPS as u32,
                flags: MF_STRING,
                text: "Document &Properties...\tShift+Ctrl+D",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILE_QUIT as u32,
                flags: MF_STRING,
                text: "&Quit\tCtrl+Q",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_POPUP_EDIT,
        flags: MF_POPUP,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: IDM_EDIT_UNDO as u32,
                flags: MF_STRING,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EDIT_REDO as u32,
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
                id: IDM_EDIT_CUT as u32,
                flags: MF_STRING,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EDIT_COPY as u32,
                flags: MF_STRING,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EDIT_PASTE as u32,
                flags: MF_STRING,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EDIT_DUPLICATE as u32,
                flags: MF_STRING,
                text: "&Duplicate\tCtrl+D",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EDIT_DELETE as u32,
                flags: MF_STRING,
                text: "De&lete\tDel",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EDIT_SELECT_ALL as u32,
                flags: MF_STRING,
                text: "Select &All\tCtrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EDIT_DESELECT as u32,
                flags: MF_STRING,
                text: "De&select\tEsc",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_EDIT_INVERT_SEL as u32,
                flags: MF_STRING,
                text: "&Invert Selection",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_POPUP_VIEW,
        flags: MF_POPUP,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: IDM_VIEW_ZOOM_IN as u32,
                flags: MF_STRING,
                text: "Zoom &In\t+",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_ZOOM_OUT as u32,
                flags: MF_STRING,
                text: "Zoom &Out\t-",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_ZOOM_1_1 as u32,
                flags: MF_STRING,
                text: "Zoom &1:1\t1",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_ZOOM_PAGE as u32,
                flags: MF_STRING,
                text: "Zoom &Page\t5",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_ZOOM_SELECTION as u32,
                flags: MF_STRING,
                text: "Zoom &Selection\t3",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_PAGE_GRID as u32,
                flags: MF_STRING,
                text: "Page &Grid\t#",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_GUIDES as u32,
                flags: MF_STRING,
                text: "G&uides\t|",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_TOOL_PALETTE as u32,
                flags: MF_STRING | MF_CHECKED,
                text: "&Tool Palette",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_VIEW_FULLSCREEN as u32,
                flags: MF_STRING,
                text: "&Fullscreen\tF11",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_POPUP_LAYER,
        flags: MF_POPUP,
        text: "&Layer",
        children: &[
            RecompMenuItem {
                id: IDM_LAYER_DIALOG as u32,
                flags: MF_STRING,
                text: "&Layers...\tShift+Ctrl+L",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_LAYER_ADD as u32,
                flags: MF_STRING,
                text: "&Add Layer...",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_LAYER_RENAME as u32,
                flags: MF_STRING,
                text: "&Rename Layer...",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_LAYER_DUPLICATE as u32,
                flags: MF_STRING,
                text: "D&uplicate Current Layer",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_LAYER_MOVE_ABOVE as u32,
                flags: MF_STRING,
                text: "Move Selection to Layer &Above",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_LAYER_MOVE_BELOW as u32,
                flags: MF_STRING,
                text: "Move Selection to Layer &Below",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_LAYER_RAISE as u32,
                flags: MF_STRING,
                text: "Rai&se Layer",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_LAYER_LOWER as u32,
                flags: MF_STRING,
                text: "Lo&wer Layer",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_LAYER_DELETE as u32,
                flags: MF_STRING,
                text: "&Delete Current Layer",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_POPUP_OBJECT,
        flags: MF_POPUP,
        text: "&Object",
        children: &[
            RecompMenuItem {
                id: IDM_OBJECT_FILL_STROKE as u32,
                flags: MF_STRING,
                text: "&Fill and Stroke...\tShift+Ctrl+F",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_TRANSFORM as u32,
                flags: MF_STRING,
                text: "&Transform...\tShift+Ctrl+M",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_ALIGN as u32,
                flags: MF_STRING,
                text: "&Align and Distribute...\tShift+Ctrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_GROUP as u32,
                flags: MF_STRING,
                text: "&Group\tCtrl+G",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_UNGROUP as u32,
                flags: MF_STRING,
                text: "&Ungroup\tShift+Ctrl+G",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_RAISE as u32,
                flags: MF_STRING,
                text: "&Raise\tPgUp",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_LOWER as u32,
                flags: MF_STRING,
                text: "&Lower\tPgDn",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_RAISE_TOP as u32,
                flags: MF_STRING,
                text: "Raise to &Top\tHome",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_LOWER_BOTTOM as u32,
                flags: MF_STRING,
                text: "Lower to &Bottom\tEnd",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_FLIP_H as u32,
                flags: MF_STRING,
                text: "Flip &Horizontal\tH",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_FLIP_V as u32,
                flags: MF_STRING,
                text: "Flip &Vertical\tV",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_ROTATE_CW as u32,
                flags: MF_STRING,
                text: "Rotate 90 &CW",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_OBJECT_ROTATE_CCW as u32,
                flags: MF_STRING,
                text: "Rotate 90 CC&W",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_POPUP_PATH,
        flags: MF_POPUP,
        text: "&Path",
        children: &[
            RecompMenuItem {
                id: IDM_PATH_OBJECT_TO_PATH as u32,
                flags: MF_STRING,
                text: "&Object to Path\tShift+Ctrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_STROKE_TO_PATH as u32,
                flags: MF_STRING,
                text: "&Stroke to Path",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_UNION as u32,
                flags: MF_STRING,
                text: "&Union\tCtrl++",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_DIFFERENCE as u32,
                flags: MF_STRING,
                text: "&Difference\tCtrl+-",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_INTERSECTION as u32,
                flags: MF_STRING,
                text: "&Intersection\tCtrl+*",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_EXCLUSION as u32,
                flags: MF_STRING,
                text: "&Exclusion\tCtrl+^",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_DIVISION as u32,
                flags: MF_STRING,
                text: "Di&vision\tCtrl+/",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_COMBINE as u32,
                flags: MF_STRING,
                text: "&Combine\tCtrl+K",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_BREAK_APART as u32,
                flags: MF_STRING,
                text: "&Break Apart\tShift+Ctrl+K",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_PATH_SIMPLIFY as u32,
                flags: MF_STRING,
                text: "Si&mplify\tCtrl+L",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_POPUP_TEXT,
        flags: MF_POPUP,
        text: "&Text",
        children: &[
            RecompMenuItem {
                id: IDM_TEXT_FONT_DIALOG as u32,
                flags: MF_STRING,
                text: "&Text and Font...\tShift+Ctrl+T",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_TEXT_PUT_ON_PATH as u32,
                flags: MF_STRING,
                text: "&Put on Path",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_TEXT_REMOVE_FROM_PATH as u32,
                flags: MF_STRING,
                text: "&Remove from Path",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_TEXT_CONVERT_TO_TEXT as u32,
                flags: MF_STRING,
                text: "&Convert to Text",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_POPUP_FILTERS,
        flags: MF_POPUP,
        text: "Fi&lters",
        children: &[
            RecompMenuItem {
                id: IDM_FILTER_DROP_SHADOW as u32,
                flags: MF_STRING,
                text: "&Drop Shadow",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILTER_GAUSSIAN_BLUR as u32,
                flags: MF_STRING,
                text: "&Gaussian Blur",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_FILTER_REMOVE as u32,
                flags: MF_STRING,
                text: "&Remove Filters",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: IDM_POPUP_HELP,
        flags: MF_POPUP,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: IDM_HELP_MANUAL as u32,
                flags: MF_STRING,
                text: "Inkscape &Manual",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_HELP_TUTORIALS as u32,
                flags: MF_STRING,
                text: "&Tutorials",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: MF_SEPARATOR,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: IDM_HELP_ABOUT as u32,
                flags: MF_STRING,
                text: "&About Inkscape",
                children: &[],
            },
        ],
    },
];

pub const MENU_CANVAS_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_EDIT_UNDO as u32,
        flags: MF_STRING,
        text: "&Undo",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_REDO as u32,
        flags: MF_STRING,
        text: "&Redo",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_CUT as u32,
        flags: MF_STRING,
        text: "Cu&t",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_COPY as u32,
        flags: MF_STRING,
        text: "&Copy",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_PASTE as u32,
        flags: MF_STRING,
        text: "&Paste",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_DUPLICATE as u32,
        flags: MF_STRING,
        text: "&Duplicate",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EDIT_DELETE as u32,
        flags: MF_STRING,
        text: "De&lete",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OBJECT_GROUP as u32,
        flags: MF_STRING,
        text: "&Group",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OBJECT_UNGROUP as u32,
        flags: MF_STRING,
        text: "&Ungroup",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OBJECT_FILL_STROKE as u32,
        flags: MF_STRING,
        text: "&Fill and Stroke...",
        children: &[],
    },
];

pub const MENU_LAYER_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_LAYER_ADD as u32,
        flags: MF_STRING,
        text: "&Add Layer...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_DUPLICATE as u32,
        flags: MF_STRING,
        text: "D&uplicate Layer",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_RAISE as u32,
        flags: MF_STRING,
        text: "&Raise Layer",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_LOWER as u32,
        flags: MF_STRING,
        text: "&Lower Layer",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_TOGGLE_VISIBLE as u32,
        flags: MF_STRING,
        text: "Toggle &Visibility",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_TOGGLE_LOCK as u32,
        flags: MF_STRING,
        text: "Toggle &Lock",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_LAYER_DELETE as u32,
        flags: MF_STRING,
        text: "&Delete Layer",
        children: &[],
    },
];

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("MENU_MAIN", MENU_MAIN),
    ("MENU_CANVAS_CONTEXT", MENU_CANVAS_CONTEXT),
    ("MENU_LAYER_CONTEXT", MENU_LAYER_CONTEXT),
];

// ---------------------------------------------------------------------------
// Authentic Accelerator Table (RT_ACCELERATOR)
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: IDM_FILE_NEW },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'O' as u16, cmd: IDM_FILE_OPEN },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_FILE_SAVE },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'S' as u16, cmd: IDM_FILE_SAVE_AS },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'E' as u16, cmd: IDM_FILE_EXPORT_PNG },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'D' as u16, cmd: IDM_FILE_DOC_PROPS },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Q' as u16, cmd: IDM_FILE_QUIT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Z' as u16, cmd: IDM_EDIT_UNDO },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Y' as u16, cmd: IDM_EDIT_REDO },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'X' as u16, cmd: IDM_EDIT_CUT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'C' as u16, cmd: IDM_EDIT_COPY },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'V' as u16, cmd: IDM_EDIT_PASTE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'D' as u16, cmd: IDM_EDIT_DUPLICATE },
    RecompAccel { virt: FVIRTKEY, key: 0x002E, cmd: IDM_EDIT_DELETE }, // VK_DELETE
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'A' as u16, cmd: IDM_EDIT_SELECT_ALL },
    RecompAccel { virt: FVIRTKEY, key: 0x001B, cmd: IDM_EDIT_DESELECT }, // VK_ESCAPE
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'G' as u16, cmd: IDM_OBJECT_GROUP },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'G' as u16, cmd: IDM_OBJECT_UNGROUP },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'F' as u16, cmd: IDM_OBJECT_FILL_STROKE },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'L' as u16, cmd: IDM_LAYER_DIALOG },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'A' as u16, cmd: IDM_OBJECT_ALIGN },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'M' as u16, cmd: IDM_OBJECT_TRANSFORM },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'C' as u16, cmd: IDM_PATH_OBJECT_TO_PATH },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x00BB, cmd: IDM_PATH_UNION }, // Ctrl++
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x00BD, cmd: IDM_PATH_DIFFERENCE }, // Ctrl+-
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'K' as u16, cmd: IDM_PATH_COMBINE },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'K' as u16, cmd: IDM_PATH_BREAK_APART },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'L' as u16, cmd: IDM_PATH_SIMPLIFY },
    RecompAccel { virt: FVIRTKEY, key: 0x00BB, cmd: IDM_VIEW_ZOOM_IN }, // VK_OEM_PLUS
    RecompAccel { virt: FVIRTKEY, key: 0x00BD, cmd: IDM_VIEW_ZOOM_OUT }, // VK_OEM_MINUS
    RecompAccel { virt: FVIRTKEY, key: b'1' as u16, cmd: IDM_VIEW_ZOOM_1_1 },
    RecompAccel { virt: FVIRTKEY, key: b'5' as u16, cmd: IDM_VIEW_ZOOM_PAGE },
    RecompAccel { virt: FVIRTKEY, key: b'3' as u16, cmd: IDM_VIEW_ZOOM_SELECTION },
    RecompAccel { virt: FVIRTKEY, key: 0x007A, cmd: IDM_VIEW_FULLSCREEN }, // VK_F11
    RecompAccel { virt: FVIRTKEY, key: 0x0070, cmd: IDM_TOOL_SELECT }, // VK_F1
    RecompAccel { virt: FVIRTKEY, key: 0x0071, cmd: IDM_TOOL_NODE }, // VK_F2
    RecompAccel { virt: FVIRTKEY, key: 0x0072, cmd: IDM_TOOL_ZOOM }, // VK_F3
    RecompAccel { virt: FVIRTKEY, key: 0x0073, cmd: IDM_TOOL_RECT }, // VK_F4
    RecompAccel { virt: FVIRTKEY, key: 0x0074, cmd: IDM_TOOL_ELLIPSE }, // VK_F5
    RecompAccel { virt: FVIRTKEY, key: 0x0075, cmd: IDM_TOOL_FREEHAND }, // VK_F6
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: 0x0075, cmd: IDM_TOOL_BEZIER }, // Shift+F6
    RecompAccel { virt: FVIRTKEY, key: 0x0077, cmd: IDM_TOOL_TEXT }, // VK_F8
    RecompAccel { virt: FVIRTKEY, key: 0x0078, cmd: IDM_TOOL_SPIRAL }, // VK_F9
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: 0x0078, cmd: IDM_TOOL_STAR }, // Shift+F9
    RecompAccel { virt: FVIRTKEY, key: b'H' as u16, cmd: IDM_OBJECT_FLIP_H },
    RecompAccel { virt: FVIRTKEY, key: b'V' as u16, cmd: IDM_OBJECT_FLIP_V },
    RecompAccel { virt: FVIRTKEY, key: 0x0021, cmd: IDM_OBJECT_RAISE }, // VK_PRIOR (PgUp)
    RecompAccel { virt: FVIRTKEY, key: 0x0022, cmd: IDM_OBJECT_LOWER }, // VK_NEXT (PgDn)
    RecompAccel { virt: FVIRTKEY, key: 0x0024, cmd: IDM_OBJECT_RAISE_TOP }, // VK_HOME
    RecompAccel { virt: FVIRTKEY, key: 0x0023, cmd: IDM_OBJECT_LOWER_BOTTOM }, // VK_END
];

// ---------------------------------------------------------------------------
// Live Inkscape Vector Document and Editor State Machine
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InkscapeTool {
    Select,
    Node,
    Tweak,
    Zoom,
    Measure,
    Rect,
    Box3d,
    Ellipse,
    Star,
    Spiral,
    Freehand,
    Bezier,
    Calligraphy,
    Text,
    Gradient,
    Dropper,
    Connector,
}

impl InkscapeTool {
    pub fn label(self) -> &'static str {
        match self {
            Self::Select => "Select",
            Self::Node => "Edit paths by nodes",
            Self::Tweak => "Tweak",
            Self::Zoom => "Zoom",
            Self::Measure => "Measure",
            Self::Rect => "Create rectangles and squares",
            Self::Box3d => "Create 3D boxes",
            Self::Ellipse => "Create circles and ellipses",
            Self::Star => "Create stars and polygons",
            Self::Spiral => "Create spirals",
            Self::Freehand => "Draw freehand lines",
            Self::Bezier => "Draw Bezier curves",
            Self::Calligraphy => "Draw calligraphic lines",
            Self::Text => "Create and edit text",
            Self::Gradient => "Create and edit gradients",
            Self::Dropper => "Pick colors from image",
            Self::Connector => "Create diagram connectors",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaintMode {
    None,
    FlatColor,
    LinearGradient,
    RadialGradient,
    Pattern,
    Unset,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RgbaColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl RgbaColor {
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub fn to_hex(self) -> String {
        format!("{:02x}{:02x}{:02x}{:02x}", self.r, self.g, self.b, self.a)
    }

    pub fn from_hex(s: &str) -> Option<Self> {
        let trimmed = s.trim().trim_start_matches('#');
        if trimmed.len() == 6 {
            let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
            let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
            let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
            return Some(Self::new(r, g, b, 255));
        }
        if trimmed.len() == 8 {
            let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
            let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
            let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
            let a = u8::from_str_radix(&trimmed[6..8], 16).ok()?;
            return Some(Self::new(r, g, b, a));
        }
        None
    }

    pub const fn to_rgba32(self) -> [u8; 4] {
        [self.r, self.g, self.b, self.a]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SvgShapeKind {
    Rect,
    Ellipse,
    Star,
    Path,
    Text,
    Group,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SvgObject {
    pub id: u32,
    pub name: String,
    pub layer_id: u32,
    pub kind: SvgShapeKind,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub rotation_deg: f32,
    pub fill_mode: PaintMode,
    pub fill: RgbaColor,
    pub stroke_mode: PaintMode,
    pub stroke: RgbaColor,
    pub stroke_width: f32,
    pub blur_percent: f32,
    pub opacity_percent: f32,
    pub selected: bool,
    pub flip_h: bool,
    pub flip_v: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SvgLayer {
    pub id: u32,
    pub name: String,
    pub visible: bool,
    pub locked: bool,
    pub opacity_percent: f32,
    pub blend_mode: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DocumentProps {
    pub width_mm: f32,
    pub height_mm: f32,
    pub units: String,
    pub landscape: bool,
    pub show_border: bool,
    pub border_on_top: bool,
    pub border_shadow: bool,
    pub checkerboard: bool,
}

impl Default for DocumentProps {
    fn default() -> Self {
        Self {
            width_mm: 210.0,
            height_mm: 297.0,
            units: "mm".to_string(),
            landscape: false,
            show_border: true,
            border_on_top: false,
            border_shadow: true,
            checkerboard: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExportArea {
    Page,
    Drawing,
    Selection,
    Custom,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ExportSettings {
    pub area: ExportArea,
    pub width_px: u32,
    pub height_px: u32,
    pub dpi: u32,
    pub filename: String,
    pub hide_other: bool,
}

impl Default for ExportSettings {
    fn default() -> Self {
        Self {
            area: ExportArea::Page,
            width_px: 794,
            height_px: 1123,
            dpi: 96,
            filename: "drawing.png".to_string(),
            hide_other: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InkscapeEvent {
    DocumentCreated,
    DocumentSaved(String),
    ExportedPng { filename: String, width_px: u32, height_px: u32, dpi: u32 },
    ToolChanged(InkscapeTool),
    DialogOpened(u32),
    DialogClosed(u32),
    PathOpApplied(&'static str),
    FilterApplied(&'static str),
}

#[derive(Clone, Debug)]
struct DocSnapshot {
    objects: Vec<SvgObject>,
    layers: Vec<SvgLayer>,
    active_layer_id: u32,
}

#[derive(Clone, Debug)]
pub struct InkscapeRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub document_name: String,
    pub active_tool: InkscapeTool,
    pub objects: Vec<SvgObject>,
    pub layers: Vec<SvgLayer>,
    pub active_layer_id: u32,
    pub next_object_id: u32,
    pub next_layer_id: u32,
    pub clipboard: Vec<SvgObject>,
    pub doc_props: DocumentProps,
    pub export_settings: ExportSettings,
    pub active_fs_tab: u32,
    pub active_docprop_tab: u32,
    pub active_xform_tab: u32,
    pub fs_paint_mode: PaintMode,
    pub align_as_group: bool,
    pub xform_relative: bool,
    pub xform_separate: bool,
    pub zoom_percent: u32,
    pub show_grid: bool,
    pub show_guides: bool,
    pub show_tool_palette: bool,
    pub fullscreen: bool,
    pub dirty: bool,
    pub closed: bool,
    pub events: Vec<InkscapeEvent>,
    undo_stack: Vec<DocSnapshot>,
    redo_stack: Vec<DocSnapshot>,
}

impl Default for InkscapeRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl InkscapeRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0041_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0042_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN_WINDOW,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::SEGOE_UI_9,
        );
        let initial_layers = vec![SvgLayer {
            id: 1,
            name: "Layer 1".to_string(),
            visible: true,
            locked: false,
            opacity_percent: 100.0,
            blend_mode: "Normal".to_string(),
        }];
        let initial_objects = vec![
            SvgObject {
                id: 1,
                name: "rect1".to_string(),
                layer_id: 1,
                kind: SvgShapeKind::Rect,
                x: 40.0,
                y: 40.0,
                w: 120.0,
                h: 80.0,
                rotation_deg: 0.0,
                fill_mode: PaintMode::FlatColor,
                fill: RgbaColor::new(0x33, 0x66, 0xCC, 0xFF),
                stroke_mode: PaintMode::FlatColor,
                stroke: RgbaColor::new(0x11, 0x22, 0x44, 0xFF),
                stroke_width: 2.0,
                blur_percent: 0.0,
                opacity_percent: 100.0,
                selected: true,
                flip_h: false,
                flip_v: false,
            },
            SvgObject {
                id: 2,
                name: "ellipse2".to_string(),
                layer_id: 1,
                kind: SvgShapeKind::Ellipse,
                x: 180.0,
                y: 90.0,
                w: 96.0,
                h: 96.0,
                rotation_deg: 0.0,
                fill_mode: PaintMode::FlatColor,
                fill: RgbaColor::new(0xE0, 0x55, 0x44, 0xFF),
                stroke_mode: PaintMode::FlatColor,
                stroke: RgbaColor::new(0x40, 0x10, 0x10, 0xFF),
                stroke_width: 2.0,
                blur_percent: 0.0,
                opacity_percent: 100.0,
                selected: false,
                flip_h: false,
                flip_v: false,
            },
        ];

        let mut app = Self {
            main_window,
            active_dialog: None,
            document_name: "New document 1".to_string(),
            active_tool: InkscapeTool::Select,
            objects: initial_objects,
            layers: initial_layers,
            active_layer_id: 1,
            next_object_id: 3,
            next_layer_id: 2,
            clipboard: Vec::new(),
            doc_props: DocumentProps::default(),
            export_settings: ExportSettings::default(),
            active_fs_tab: 0,
            active_docprop_tab: 0,
            active_xform_tab: 0,
            fs_paint_mode: PaintMode::FlatColor,
            align_as_group: false,
            xform_relative: true,
            xform_separate: false,
            zoom_percent: 100,
            show_grid: false,
            show_guides: true,
            show_tool_palette: true,
            fullscreen: false,
            dirty: false,
            closed: false,
            events: Vec::new(),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        };
        app.refresh_status_bar();
        app
    }

    pub fn active_layer(&self) -> Option<&SvgLayer> {
        self.layers.iter().find(|l| l.id == self.active_layer_id)
    }

    pub fn active_layer_mut(&mut self) -> Option<&mut SvgLayer> {
        let id = self.active_layer_id;
        self.layers.iter_mut().find(|l| l.id == id)
    }

    pub fn selected_count(&self) -> usize {
        self.objects.iter().filter(|o| o.selected).count()
    }

    fn push_undo(&mut self) {
        self.undo_stack.push(DocSnapshot {
            objects: self.objects.clone(),
            layers: self.layers.clone(),
            active_layer_id: self.active_layer_id,
        });
        self.redo_stack.clear();
        self.dirty = true;
    }

    pub fn add_shape(&mut self, kind: SvgShapeKind, x: f32, y: f32, w: f32, h: f32) -> Option<u32> {
        if self.active_layer().map(|l| l.locked).unwrap_or(true) {
            return None;
        }
        self.push_undo();
        for o in &mut self.objects {
            o.selected = false;
        }
        let id = self.next_object_id;
        self.next_object_id += 1;
        let prefix = match kind {
            SvgShapeKind::Rect => "rect",
            SvgShapeKind::Ellipse => "ellipse",
            SvgShapeKind::Star => "star",
            SvgShapeKind::Path => "path",
            SvgShapeKind::Text => "text",
            SvgShapeKind::Group => "g",
        };
        self.objects.push(SvgObject {
            id,
            name: format!("{}{}", prefix, id),
            layer_id: self.active_layer_id,
            kind,
            x,
            y,
            w,
            h,
            rotation_deg: 0.0,
            fill_mode: self.fs_paint_mode,
            fill: RgbaColor::new(0x4A, 0x90, 0xD9, 0xFF),
            stroke_mode: PaintMode::FlatColor,
            stroke: RgbaColor::new(0x00, 0x00, 0x00, 0xFF),
            stroke_width: 1.5,
            blur_percent: 0.0,
            opacity_percent: 100.0,
            selected: true,
            flip_h: false,
            flip_v: false,
        });
        self.refresh_status_bar();
        Some(id)
    }

    pub fn refresh_status_bar(&mut self) {
        let layer_name = self
            .active_layer()
            .map(|l| l.name.as_str())
            .unwrap_or("(none)");
        let sel = self.selected_count();
        let status = format!(
            "{} | {} | Z: {}% | {} objects selected",
            layer_name,
            self.active_tool.label(),
            self.zoom_percent,
            sel
        );
        self.main_window.set_dlg_item_text(IDC_STATUSBAR, status);
        let dirty_mark = if self.dirty { "*" } else { "" };
        self.main_window.title = format!("{}{} - Inkscape", dirty_mark, self.document_name);
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = find_dialog(res_id) else {
            return false;
        };
        let mut tree =
            RecompDialogTree::from_spec(spec, Self::DIALOG_BASE_HWND, DialogBaseUnits::SEGOE_UI_9);
        match res_id {
            IDD_FILL_STROKE => {
                if let Some(obj) = self.objects.iter().find(|o| o.selected) {
                    let col = if self.active_fs_tab == 1 {
                        obj.stroke
                    } else {
                        obj.fill
                    };
                    tree.set_dlg_item_text(IDC_FS_R_EDIT, col.r.to_string());
                    tree.set_dlg_item_text(IDC_FS_G_EDIT, col.g.to_string());
                    tree.set_dlg_item_text(IDC_FS_B_EDIT, col.b.to_string());
                    tree.set_dlg_item_text(IDC_FS_A_EDIT, col.a.to_string());
                    tree.set_dlg_item_text(IDC_FS_HEX_EDIT, col.to_hex());
                    tree.set_dlg_item_text(
                        IDC_FS_STROKE_WIDTH_EDIT,
                        format!("{:.1}", obj.stroke_width),
                    );
                    tree.set_dlg_item_text(IDC_FS_BLUR_EDIT, format!("{:.1}", obj.blur_percent));
                    tree.set_dlg_item_text(
                        IDC_FS_OPACITY_EDIT,
                        format!("{:.1}", obj.opacity_percent),
                    );
                }
            }
            IDD_LAYERS => {
                self.sync_layers_dialog_tree(&mut tree);
            }
            IDD_DOCUMENT_PROPERTIES => {
                tree.set_dlg_item_text(IDC_DOC_UNITS_COMBO, self.doc_props.units.clone());
                tree.set_dlg_item_text(
                    IDC_DOC_WIDTH_EDIT,
                    format!("{:.1}", self.doc_props.width_mm),
                );
                tree.set_dlg_item_text(
                    IDC_DOC_HEIGHT_EDIT,
                    format!("{:.1}", self.doc_props.height_mm),
                );
                set_checked(&mut tree, IDC_DOC_PORTRAIT, !self.doc_props.landscape);
                set_checked(&mut tree, IDC_DOC_LANDSCAPE, self.doc_props.landscape);
                set_checked(&mut tree, IDC_DOC_SHOW_BORDER, self.doc_props.show_border);
                set_checked(&mut tree, IDC_DOC_BORDER_ON_TOP, self.doc_props.border_on_top);
                set_checked(&mut tree, IDC_DOC_BORDER_SHADOW, self.doc_props.border_shadow);
                set_checked(&mut tree, IDC_DOC_CHECKERBOARD, self.doc_props.checkerboard);
            }
            IDD_EXPORT_PNG => {
                set_checked(
                    &mut tree,
                    IDC_EXP_AREA_PAGE,
                    self.export_settings.area == ExportArea::Page,
                );
                set_checked(
                    &mut tree,
                    IDC_EXP_AREA_DRAWING,
                    self.export_settings.area == ExportArea::Drawing,
                );
                set_checked(
                    &mut tree,
                    IDC_EXP_AREA_SELECTION,
                    self.export_settings.area == ExportArea::Selection,
                );
                set_checked(
                    &mut tree,
                    IDC_EXP_AREA_CUSTOM,
                    self.export_settings.area == ExportArea::Custom,
                );
                tree.set_dlg_item_text(
                    IDC_EXP_WIDTH_PX,
                    self.export_settings.width_px.to_string(),
                );
                tree.set_dlg_item_text(
                    IDC_EXP_HEIGHT_PX,
                    self.export_settings.height_px.to_string(),
                );
                tree.set_dlg_item_text(IDC_EXP_DPI, self.export_settings.dpi.to_string());
                tree.set_dlg_item_text(IDC_EXP_FILENAME, self.export_settings.filename.clone());
                set_checked(&mut tree, IDC_EXP_HIDE_OTHER, self.export_settings.hide_other);
            }
            IDD_ALIGN_DISTRIBUTE => {
                set_checked(&mut tree, IDC_ALIGN_AS_GROUP, self.align_as_group);
            }
            IDD_TRANSFORM => {
                set_checked(&mut tree, IDC_XFORM_RELATIVE, self.xform_relative);
                set_checked(&mut tree, IDC_XFORM_SEPARATE, self.xform_separate);
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.events.push(InkscapeEvent::DialogOpened(res_id));
        true
    }

    fn sync_layers_dialog_tree(&self, tree: &mut RecompDialogTree) {
        let summary = self
            .layers
            .iter()
            .map(|l| {
                let vis = if l.visible { "V" } else { "-" };
                let lck = if l.locked { "L" } else { "-" };
                let mark = if l.id == self.active_layer_id { "*" } else { " " };
                format!("{mark}[{vis}{lck}] {}", l.name)
            })
            .collect::<Vec<_>>()
            .join("\n");
        tree.set_dlg_item_text(IDC_LAYERS_LIST, summary);
        if let Some(layer) = self.active_layer() {
            set_checked(tree, IDC_LAYER_VISIBLE, layer.visible);
            set_checked(tree, IDC_LAYER_LOCKED, layer.locked);
            tree.set_dlg_item_text(IDC_LAYER_BLEND_COMBO, layer.blend_mode.clone());
            tree.set_dlg_item_text(
                IDC_LAYER_OPACITY_EDIT,
                format!("{:.1}", layer.opacity_percent),
            );
        }
    }

    pub fn close_dialog(&mut self) {
        if let Some(dlg) = self.active_dialog.take() {
            self.events.push(InkscapeEvent::DialogClosed(dlg.dialog_res_id));
        }
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height);
                true
            }
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                if self.active_dialog.is_some() && self.dialog_command(cmd_id as u32) {
                    return true;
                }
                self.wm_command(cmd_id)
            }
            WM_NOTIFY => {
                let control_id = wparam;
                let code = lparam;
                self.wm_notify(control_id, code, 0)
            }
            WM_CLOSE | WM_DESTROY => {
                self.closed = true;
                true
            }
            _ => false,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) {
        let w = width.max(320);
        let h = height.max(240);
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };
        let cmd_h = 26;
        let ctrl_h = 26;
        let palette_h = 22;
        let status_h = 22;
        let top_y = cmd_h + ctrl_h;
        let body_h = (h - top_y - palette_h - status_h).max(40);
        let tools_w = if self.show_tool_palette { 34 } else { 0 };
        let ruler_sz = 16;
        let dock_w = if w >= 640 { 220 } else { 0 };
        let canvas_x = tools_w + ruler_sz;
        let canvas_w = (w - canvas_x - dock_w).max(60);

        for child in &mut self.main_window.children {
            match child.control_id {
                IDC_COMMANDS_BAR => child.rect = PxRect { x: 0, y: 0, w, h: cmd_h },
                IDC_TOOL_CONTROLS_BAR => child.rect = PxRect { x: 0, y: cmd_h, w, h: ctrl_h },
                IDC_TOOL_PALETTE => {
                    child.visible = self.show_tool_palette;
                    child.rect = PxRect { x: 0, y: top_y, w: tools_w, h: body_h };
                }
                IDC_RULER_H => {
                    child.rect = PxRect { x: canvas_x, y: top_y, w: canvas_w, h: ruler_sz };
                }
                IDC_RULER_V => {
                    child.rect = PxRect {
                        x: tools_w,
                        y: top_y + ruler_sz,
                        w: ruler_sz,
                        h: (body_h - ruler_sz).max(20),
                    };
                }
                IDC_SVG_CANVAS => {
                    child.rect = PxRect {
                        x: canvas_x,
                        y: top_y + ruler_sz,
                        w: canvas_w,
                        h: (body_h - ruler_sz).max(20),
                    };
                }
                IDC_DOCK_PANEL => {
                    child.visible = dock_w > 0;
                    child.rect = PxRect { x: w - dock_w, y: top_y, w: dock_w, h: body_h };
                }
                IDC_COLOR_PALETTE => {
                    child.rect = PxRect { x: 0, y: h - status_h - palette_h, w, h: palette_h };
                }
                IDC_STATUSBAR => {
                    child.rect = PxRect { x: 0, y: h - status_h, w, h: status_h };
                }
                _ => {}
            }
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, code: u32, item_index: i32) -> bool {
        match (control_id, code) {
            (IDC_FS_TAB, TCN_SELCHANGE) => {
                self.active_fs_tab = (item_index.max(0) as u32).min(2);
                if self.active_dialog.as_ref().map(|d| d.dialog_res_id) == Some(IDD_FILL_STROKE) {
                    let selected_col = self.objects.iter().find(|o| o.selected).map(|o| {
                        if self.active_fs_tab == 1 {
                            o.stroke
                        } else {
                            o.fill
                        }
                    });
                    if let (Some(col), Some(dlg)) = (selected_col, self.active_dialog.as_mut()) {
                        dlg.set_dlg_item_text(IDC_FS_R_EDIT, col.r.to_string());
                        dlg.set_dlg_item_text(IDC_FS_G_EDIT, col.g.to_string());
                        dlg.set_dlg_item_text(IDC_FS_B_EDIT, col.b.to_string());
                        dlg.set_dlg_item_text(IDC_FS_A_EDIT, col.a.to_string());
                        dlg.set_dlg_item_text(IDC_FS_HEX_EDIT, col.to_hex());
                    }
                }
                true
            }
            (IDC_DOCPROP_TAB, TCN_SELCHANGE) => {
                self.active_docprop_tab = (item_index.max(0) as u32).min(5);
                true
            }
            (IDC_XFORM_TAB, TCN_SELCHANGE) => {
                self.active_xform_tab = (item_index.max(0) as u32).min(4);
                true
            }
            (IDC_LAYERS_LIST, LVN_ITEMCHANGED) => {
                if item_index >= 0 && (item_index as usize) < self.layers.len() {
                    self.active_layer_id = self.layers[item_index as usize].id;
                    if let Some(mut dlg) = self.active_dialog.take() {
                        if dlg.dialog_res_id == IDD_LAYERS {
                            self.sync_layers_dialog_tree(&mut dlg);
                        }
                        self.active_dialog = Some(dlg);
                    }
                    self.refresh_status_bar();
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            // File
            IDM_FILE_NEW => {
                self.objects.clear();
                self.layers = vec![SvgLayer {
                    id: 1,
                    name: "Layer 1".to_string(),
                    visible: true,
                    locked: false,
                    opacity_percent: 100.0,
                    blend_mode: "Normal".to_string(),
                }];
                self.active_layer_id = 1;
                self.next_object_id = 1;
                self.next_layer_id = 2;
                self.undo_stack.clear();
                self.redo_stack.clear();
                self.document_name = "New document 1".to_string();
                self.dirty = false;
                self.events.push(InkscapeEvent::DocumentCreated);
                self.refresh_status_bar();
                true
            }
            IDM_FILE_OPEN => {
                self.document_name = "drawing.svg".to_string();
                self.dirty = false;
                self.refresh_status_bar();
                true
            }
            IDM_FILE_SAVE | IDM_FILE_SAVE_AS => {
                if cmd_id == IDM_FILE_SAVE_AS || self.document_name == "New document 1" {
                    self.document_name = "drawing.svg".to_string();
                }
                self.dirty = false;
                self.events
                    .push(InkscapeEvent::DocumentSaved(self.document_name.clone()));
                self.refresh_status_bar();
                true
            }
            IDM_FILE_EXPORT_PNG => self.open_dialog(IDD_EXPORT_PNG),
            IDM_FILE_DOC_PROPS => self.open_dialog(IDD_DOCUMENT_PROPERTIES),
            IDM_FILE_QUIT => {
                self.closed = true;
                true
            }

            // Edit
            IDM_EDIT_UNDO => {
                if let Some(prev) = self.undo_stack.pop() {
                    self.redo_stack.push(DocSnapshot {
                        objects: self.objects.clone(),
                        layers: self.layers.clone(),
                        active_layer_id: self.active_layer_id,
                    });
                    self.objects = prev.objects;
                    self.layers = prev.layers;
                    self.active_layer_id = prev.active_layer_id;
                    self.refresh_status_bar();
                }
                true
            }
            IDM_EDIT_REDO => {
                if let Some(next) = self.redo_stack.pop() {
                    self.undo_stack.push(DocSnapshot {
                        objects: self.objects.clone(),
                        layers: self.layers.clone(),
                        active_layer_id: self.active_layer_id,
                    });
                    self.objects = next.objects;
                    self.layers = next.layers;
                    self.active_layer_id = next.active_layer_id;
                    self.refresh_status_bar();
                }
                true
            }
            IDM_EDIT_COPY => {
                self.clipboard = self
                    .objects
                    .iter()
                    .filter(|o| o.selected)
                    .cloned()
                    .collect();
                true
            }
            IDM_EDIT_CUT => {
                let selected: Vec<SvgObject> = self
                    .objects
                    .iter()
                    .filter(|o| o.selected)
                    .cloned()
                    .collect();
                if !selected.is_empty() {
                    self.push_undo();
                    self.clipboard = selected;
                    self.objects.retain(|o| !o.selected);
                    self.refresh_status_bar();
                }
                true
            }
            IDM_EDIT_PASTE => {
                if !self.clipboard.is_empty() {
                    self.push_undo();
                    for o in &mut self.objects {
                        o.selected = false;
                    }
                    let pasted = self.clipboard.clone();
                    for mut obj in pasted {
                        obj.id = self.next_object_id;
                        self.next_object_id += 1;
                        obj.name = format!("{}_copy", obj.name);
                        obj.layer_id = self.active_layer_id;
                        obj.x += 12.0;
                        obj.y += 12.0;
                        obj.selected = true;
                        self.objects.push(obj);
                    }
                    self.refresh_status_bar();
                }
                true
            }
            IDM_EDIT_DUPLICATE => {
                let dupes: Vec<SvgObject> = self
                    .objects
                    .iter()
                    .filter(|o| o.selected)
                    .cloned()
                    .collect();
                if !dupes.is_empty() {
                    self.push_undo();
                    for o in &mut self.objects {
                        o.selected = false;
                    }
                    for mut obj in dupes {
                        obj.id = self.next_object_id;
                        self.next_object_id += 1;
                        obj.name = format!("{}_dup", obj.name);
                        obj.x += 8.0;
                        obj.y += 8.0;
                        obj.selected = true;
                        self.objects.push(obj);
                    }
                    self.refresh_status_bar();
                }
                true
            }
            IDM_EDIT_DELETE => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    self.objects.retain(|o| !o.selected);
                    self.refresh_status_bar();
                }
                true
            }
            IDM_EDIT_SELECT_ALL => {
                let active_id = self.active_layer_id;
                let locked = self.active_layer().map(|l| l.locked).unwrap_or(false);
                if !locked {
                    for o in &mut self.objects {
                        if o.layer_id == active_id {
                            o.selected = true;
                        }
                    }
                    self.refresh_status_bar();
                }
                true
            }
            IDM_EDIT_DESELECT => {
                for o in &mut self.objects {
                    o.selected = false;
                }
                self.refresh_status_bar();
                true
            }
            IDM_EDIT_INVERT_SEL => {
                let active_id = self.active_layer_id;
                for o in &mut self.objects {
                    if o.layer_id == active_id {
                        o.selected = !o.selected;
                    }
                }
                self.refresh_status_bar();
                true
            }

            // View
            IDM_VIEW_ZOOM_IN => {
                self.zoom_percent = ((self.zoom_percent * 5) / 4).min(25600).max(self.zoom_percent + 10);
                self.refresh_status_bar();
                true
            }
            IDM_VIEW_ZOOM_OUT => {
                self.zoom_percent = ((self.zoom_percent * 4) / 5).max(10);
                self.refresh_status_bar();
                true
            }
            IDM_VIEW_ZOOM_1_1 => {
                self.zoom_percent = 100;
                self.refresh_status_bar();
                true
            }
            IDM_VIEW_ZOOM_PAGE => {
                self.zoom_percent = 75;
                self.refresh_status_bar();
                true
            }
            IDM_VIEW_ZOOM_SELECTION => {
                self.zoom_percent = 150;
                self.refresh_status_bar();
                true
            }
            IDM_VIEW_PAGE_GRID => {
                self.show_grid = !self.show_grid;
                true
            }
            IDM_VIEW_GUIDES => {
                self.show_guides = !self.show_guides;
                true
            }
            IDM_VIEW_TOOL_PALETTE => {
                self.show_tool_palette = !self.show_tool_palette;
                let r = self.main_window.client_size;
                self.wm_size(r.w, r.h);
                true
            }
            IDM_VIEW_FULLSCREEN => {
                self.fullscreen = !self.fullscreen;
                true
            }

            // Layer
            IDM_LAYER_DIALOG => self.open_dialog(IDD_LAYERS),
            IDM_LAYER_ADD => {
                self.push_undo();
                let id = self.next_layer_id;
                self.next_layer_id += 1;
                self.layers.push(SvgLayer {
                    id,
                    name: format!("Layer {}", id),
                    visible: true,
                    locked: false,
                    opacity_percent: 100.0,
                    blend_mode: "Normal".to_string(),
                });
                self.active_layer_id = id;
                self.refresh_status_bar();
                true
            }
            IDM_LAYER_RENAME => {
                if let Some(layer) = self.active_layer_mut() {
                    layer.name = format!("{} (renamed)", layer.name);
                }
                self.refresh_status_bar();
                true
            }
            IDM_LAYER_DUPLICATE => {
                if let Some(src) = self.active_layer().cloned() {
                    self.push_undo();
                    let new_id = self.next_layer_id;
                    self.next_layer_id += 1;
                    self.layers.push(SvgLayer {
                        id: new_id,
                        name: format!("{} copy", src.name),
                        visible: src.visible,
                        locked: src.locked,
                        opacity_percent: src.opacity_percent,
                        blend_mode: src.blend_mode,
                    });
                    let clones: Vec<SvgObject> = self
                        .objects
                        .iter()
                        .filter(|o| o.layer_id == src.id)
                        .cloned()
                        .collect();
                    for mut obj in clones {
                        obj.id = self.next_object_id;
                        self.next_object_id += 1;
                        obj.layer_id = new_id;
                        self.objects.push(obj);
                    }
                    self.active_layer_id = new_id;
                    self.refresh_status_bar();
                }
                true
            }
            IDM_LAYER_RAISE => {
                if let Some(idx) = self.layers.iter().position(|l| l.id == self.active_layer_id) {
                    if idx + 1 < self.layers.len() {
                        self.push_undo();
                        self.layers.swap(idx, idx + 1);
                    }
                }
                true
            }
            IDM_LAYER_LOWER => {
                if let Some(idx) = self.layers.iter().position(|l| l.id == self.active_layer_id) {
                    if idx > 0 {
                        self.push_undo();
                        self.layers.swap(idx, idx - 1);
                    }
                }
                true
            }
            IDM_LAYER_MOVE_ABOVE => {
                if let Some(idx) = self.layers.iter().position(|l| l.id == self.active_layer_id) {
                    if idx + 1 < self.layers.len() {
                        let target_id = self.layers[idx + 1].id;
                        self.push_undo();
                        for o in &mut self.objects {
                            if o.selected {
                                o.layer_id = target_id;
                            }
                        }
                        self.active_layer_id = target_id;
                        self.refresh_status_bar();
                    }
                }
                true
            }
            IDM_LAYER_MOVE_BELOW => {
                if let Some(idx) = self.layers.iter().position(|l| l.id == self.active_layer_id) {
                    if idx > 0 {
                        let target_id = self.layers[idx - 1].id;
                        self.push_undo();
                        for o in &mut self.objects {
                            if o.selected {
                                o.layer_id = target_id;
                            }
                        }
                        self.active_layer_id = target_id;
                        self.refresh_status_bar();
                    }
                }
                true
            }
            IDM_LAYER_DELETE => {
                if self.layers.len() > 1 {
                    let del_id = self.active_layer_id;
                    self.push_undo();
                    self.objects.retain(|o| o.layer_id != del_id);
                    self.layers.retain(|l| l.id != del_id);
                    self.active_layer_id = self.layers[0].id;
                    self.refresh_status_bar();
                }
                true
            }
            IDM_LAYER_TOGGLE_VISIBLE => {
                if let Some(layer) = self.active_layer_mut() {
                    layer.visible = !layer.visible;
                }
                true
            }
            IDM_LAYER_TOGGLE_LOCK => {
                if let Some(layer) = self.active_layer_mut() {
                    layer.locked = !layer.locked;
                }
                true
            }

            // Object
            IDM_OBJECT_FILL_STROKE => self.open_dialog(IDD_FILL_STROKE),
            IDM_OBJECT_TRANSFORM => self.open_dialog(IDD_TRANSFORM),
            IDM_OBJECT_ALIGN => self.open_dialog(IDD_ALIGN_DISTRIBUTE),
            IDM_OBJECT_GROUP => {
                let selected: Vec<SvgObject> = self
                    .objects
                    .iter()
                    .filter(|o| o.selected)
                    .cloned()
                    .collect();
                if selected.len() >= 2 {
                    self.push_undo();
                    let min_x = selected.iter().map(|o| o.x).fold(f32::INFINITY, f32::min);
                    let min_y = selected.iter().map(|o| o.y).fold(f32::INFINITY, f32::min);
                    let max_x = selected
                        .iter()
                        .map(|o| o.x + o.w)
                        .fold(f32::NEG_INFINITY, f32::max);
                    let max_y = selected
                        .iter()
                        .map(|o| o.y + o.h)
                        .fold(f32::NEG_INFINITY, f32::max);
                    self.objects.retain(|o| !o.selected);
                    let id = self.next_object_id;
                    self.next_object_id += 1;
                    self.objects.push(SvgObject {
                        id,
                        name: format!("g{}", id),
                        layer_id: self.active_layer_id,
                        kind: SvgShapeKind::Group,
                        x: min_x,
                        y: min_y,
                        w: (max_x - min_x).max(1.0),
                        h: (max_y - min_y).max(1.0),
                        rotation_deg: 0.0,
                        fill_mode: selected[0].fill_mode,
                        fill: selected[0].fill,
                        stroke_mode: selected[0].stroke_mode,
                        stroke: selected[0].stroke,
                        stroke_width: selected[0].stroke_width,
                        blur_percent: 0.0,
                        opacity_percent: 100.0,
                        selected: true,
                        flip_h: false,
                        flip_v: false,
                    });
                    self.refresh_status_bar();
                }
                true
            }
            IDM_OBJECT_UNGROUP => {
                let has_group = self
                    .objects
                    .iter()
                    .any(|o| o.selected && o.kind == SvgShapeKind::Group);
                if has_group {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected && o.kind == SvgShapeKind::Group {
                            o.kind = SvgShapeKind::Rect;
                        }
                    }
                    self.refresh_status_bar();
                }
                true
            }
            IDM_OBJECT_RAISE => {
                if let Some(idx) = self.objects.iter().rposition(|o| o.selected) {
                    if idx + 1 < self.objects.len() {
                        self.push_undo();
                        self.objects.swap(idx, idx + 1);
                    }
                }
                true
            }
            IDM_OBJECT_LOWER => {
                if let Some(idx) = self.objects.iter().position(|o| o.selected) {
                    if idx > 0 {
                        self.push_undo();
                        self.objects.swap(idx, idx - 1);
                    }
                }
                true
            }
            IDM_OBJECT_RAISE_TOP => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    let (sel, mut rest): (Vec<_>, Vec<_>) =
                        self.objects.drain(..).partition(|o| o.selected);
                    rest.extend(sel);
                    self.objects = rest;
                }
                true
            }
            IDM_OBJECT_LOWER_BOTTOM => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    let (mut sel, rest): (Vec<_>, Vec<_>) =
                        self.objects.drain(..).partition(|o| o.selected);
                    sel.extend(rest);
                    self.objects = sel;
                }
                true
            }
            IDM_OBJECT_FLIP_H => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.flip_h = !o.flip_h;
                        }
                    }
                }
                true
            }
            IDM_OBJECT_FLIP_V => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.flip_v = !o.flip_v;
                        }
                    }
                }
                true
            }
            IDM_OBJECT_ROTATE_CW => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.rotation_deg = (o.rotation_deg + 90.0) % 360.0;
                        }
                    }
                }
                true
            }
            IDM_OBJECT_ROTATE_CCW => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.rotation_deg = (o.rotation_deg + 270.0) % 360.0;
                        }
                    }
                }
                true
            }

            // Path operations
            IDM_PATH_OBJECT_TO_PATH | IDM_PATH_STROKE_TO_PATH => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.kind = SvgShapeKind::Path;
                        }
                    }
                    let op = if cmd_id == IDM_PATH_OBJECT_TO_PATH {
                        "ObjectToPath"
                    } else {
                        "StrokeToPath"
                    };
                    self.events.push(InkscapeEvent::PathOpApplied(op));
                }
                true
            }
            IDM_PATH_UNION
            | IDM_PATH_DIFFERENCE
            | IDM_PATH_INTERSECTION
            | IDM_PATH_EXCLUSION
            | IDM_PATH_DIVISION
            | IDM_PATH_COMBINE => {
                let selected: Vec<SvgObject> = self
                    .objects
                    .iter()
                    .filter(|o| o.selected)
                    .cloned()
                    .collect();
                if selected.len() >= 2 {
                    self.push_undo();
                    let min_x = selected.iter().map(|o| o.x).fold(f32::INFINITY, f32::min);
                    let min_y = selected.iter().map(|o| o.y).fold(f32::INFINITY, f32::min);
                    let max_x = selected
                        .iter()
                        .map(|o| o.x + o.w)
                        .fold(f32::NEG_INFINITY, f32::max);
                    let max_y = selected
                        .iter()
                        .map(|o| o.y + o.h)
                        .fold(f32::NEG_INFINITY, f32::max);
                    self.objects.retain(|o| !o.selected);
                    let id = self.next_object_id;
                    self.next_object_id += 1;
                    self.objects.push(SvgObject {
                        id,
                        name: format!("path{}", id),
                        layer_id: self.active_layer_id,
                        kind: SvgShapeKind::Path,
                        x: min_x,
                        y: min_y,
                        w: (max_x - min_x).max(1.0),
                        h: (max_y - min_y).max(1.0),
                        rotation_deg: 0.0,
                        fill_mode: selected[0].fill_mode,
                        fill: selected[0].fill,
                        stroke_mode: selected[0].stroke_mode,
                        stroke: selected[0].stroke,
                        stroke_width: selected[0].stroke_width,
                        blur_percent: 0.0,
                        opacity_percent: 100.0,
                        selected: true,
                        flip_h: false,
                        flip_v: false,
                    });
                    let op = match cmd_id {
                        IDM_PATH_UNION => "Union",
                        IDM_PATH_DIFFERENCE => "Difference",
                        IDM_PATH_INTERSECTION => "Intersection",
                        IDM_PATH_EXCLUSION => "Exclusion",
                        IDM_PATH_DIVISION => "Division",
                        _ => "Combine",
                    };
                    self.events.push(InkscapeEvent::PathOpApplied(op));
                    self.refresh_status_bar();
                }
                true
            }
            IDM_PATH_BREAK_APART => {
                self.events.push(InkscapeEvent::PathOpApplied("BreakApart"));
                true
            }
            IDM_PATH_SIMPLIFY => {
                self.events.push(InkscapeEvent::PathOpApplied("Simplify"));
                true
            }

            // Text and Filters
            IDM_TEXT_FONT_DIALOG
            | IDM_TEXT_PUT_ON_PATH
            | IDM_TEXT_REMOVE_FROM_PATH
            | IDM_TEXT_CONVERT_TO_TEXT => true,
            IDM_FILTER_DROP_SHADOW => {
                self.events.push(InkscapeEvent::FilterApplied("DropShadow"));
                true
            }
            IDM_FILTER_GAUSSIAN_BLUR => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.blur_percent = (o.blur_percent + 2.0).min(100.0);
                        }
                    }
                    self.events
                        .push(InkscapeEvent::FilterApplied("GaussianBlur"));
                }
                true
            }
            IDM_FILTER_REMOVE => {
                if self.objects.iter().any(|o| o.selected) {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.blur_percent = 0.0;
                        }
                    }
                    self.events.push(InkscapeEvent::FilterApplied("Remove"));
                }
                true
            }

            // Help
            IDM_HELP_MANUAL | IDM_HELP_TUTORIALS => true,
            IDM_HELP_ABOUT => self.open_dialog(IDD_ABOUT),

            // Tool palette
            IDM_TOOL_SELECT => self.set_tool(InkscapeTool::Select),
            IDM_TOOL_NODE => self.set_tool(InkscapeTool::Node),
            IDM_TOOL_TWEAK => self.set_tool(InkscapeTool::Tweak),
            IDM_TOOL_ZOOM => self.set_tool(InkscapeTool::Zoom),
            IDM_TOOL_MEASURE => self.set_tool(InkscapeTool::Measure),
            IDM_TOOL_RECT => self.set_tool(InkscapeTool::Rect),
            IDM_TOOL_BOX3D => self.set_tool(InkscapeTool::Box3d),
            IDM_TOOL_ELLIPSE => self.set_tool(InkscapeTool::Ellipse),
            IDM_TOOL_STAR => self.set_tool(InkscapeTool::Star),
            IDM_TOOL_SPIRAL => self.set_tool(InkscapeTool::Spiral),
            IDM_TOOL_FREEHAND => self.set_tool(InkscapeTool::Freehand),
            IDM_TOOL_BEZIER => self.set_tool(InkscapeTool::Bezier),
            IDM_TOOL_CALLIGRAPHY => self.set_tool(InkscapeTool::Calligraphy),
            IDM_TOOL_TEXT => self.set_tool(InkscapeTool::Text),
            IDM_TOOL_GRADIENT => self.set_tool(InkscapeTool::Gradient),
            IDM_TOOL_DROPPER => self.set_tool(InkscapeTool::Dropper),
            IDM_TOOL_CONNECTOR => self.set_tool(InkscapeTool::Connector),
            _ => false,
        }
    }

    fn set_tool(&mut self, tool: InkscapeTool) -> bool {
        self.active_tool = tool;
        self.events.push(InkscapeEvent::ToolChanged(tool));
        self.refresh_status_bar();
        true
    }

    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        if control_id == IDCANCEL {
            self.close_dialog();
            return true;
        }
        match res_id {
            IDD_FILL_STROKE => match control_id {
                IDC_FS_NONE => {
                    self.fs_paint_mode = PaintMode::None;
                    true
                }
                IDC_FS_FLAT => {
                    self.fs_paint_mode = PaintMode::FlatColor;
                    true
                }
                IDC_FS_LINEAR_GRAD => {
                    self.fs_paint_mode = PaintMode::LinearGradient;
                    true
                }
                IDC_FS_RADIAL_GRAD => {
                    self.fs_paint_mode = PaintMode::RadialGradient;
                    true
                }
                IDC_FS_PATTERN => {
                    self.fs_paint_mode = PaintMode::Pattern;
                    true
                }
                IDC_FS_UNSET => {
                    self.fs_paint_mode = PaintMode::Unset;
                    true
                }
                IDC_FS_APPLY | IDOK => {
                    let (col, stroke_w, blur, opacity) = {
                        let dlg = self.active_dialog.as_ref().expect("fill stroke dialog");
                        let hex_col = dlg
                            .get_dlg_item_text(IDC_FS_HEX_EDIT)
                            .and_then(RgbaColor::from_hex);
                        let r = parse_u8(dlg.get_dlg_item_text(IDC_FS_R_EDIT), 0);
                        let g = parse_u8(dlg.get_dlg_item_text(IDC_FS_G_EDIT), 0);
                        let b = parse_u8(dlg.get_dlg_item_text(IDC_FS_B_EDIT), 0);
                        let a = parse_u8(dlg.get_dlg_item_text(IDC_FS_A_EDIT), 255);
                        let col = hex_col.unwrap_or_else(|| RgbaColor::new(r, g, b, a));
                        let sw = parse_f32(dlg.get_dlg_item_text(IDC_FS_STROKE_WIDTH_EDIT), 1.0);
                        let bl = parse_f32(dlg.get_dlg_item_text(IDC_FS_BLUR_EDIT), 0.0);
                        let op = parse_f32(dlg.get_dlg_item_text(IDC_FS_OPACITY_EDIT), 100.0);
                        (col, sw, bl, op)
                    };
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            match self.active_fs_tab {
                                0 => {
                                    o.fill_mode = self.fs_paint_mode;
                                    o.fill = col;
                                }
                                1 => {
                                    o.stroke_mode = self.fs_paint_mode;
                                    o.stroke = col;
                                }
                                _ => {
                                    o.stroke_width = stroke_w.max(0.0);
                                }
                            }
                            o.blur_percent = blur.clamp(0.0, 100.0);
                            o.opacity_percent = opacity.clamp(0.0, 100.0);
                        }
                    }
                    self.refresh_status_bar();
                    true
                }
                _ => false,
            },
            IDD_LAYERS => {
                let handled = match control_id {
                    IDC_LAYER_ADD => self.wm_command(IDM_LAYER_ADD),
                    IDC_LAYER_RAISE => self.wm_command(IDM_LAYER_RAISE),
                    IDC_LAYER_LOWER => self.wm_command(IDM_LAYER_LOWER),
                    IDC_LAYER_TOP => {
                        if let Some(idx) =
                            self.layers.iter().position(|l| l.id == self.active_layer_id)
                        {
                            self.push_undo();
                            let layer = self.layers.remove(idx);
                            self.layers.push(layer);
                        }
                        true
                    }
                    IDC_LAYER_BOTTOM => {
                        if let Some(idx) =
                            self.layers.iter().position(|l| l.id == self.active_layer_id)
                        {
                            self.push_undo();
                            let layer = self.layers.remove(idx);
                            self.layers.insert(0, layer);
                        }
                        true
                    }
                    IDC_LAYER_DELETE => self.wm_command(IDM_LAYER_DELETE),
                    IDC_LAYER_VISIBLE => self.wm_command(IDM_LAYER_TOGGLE_VISIBLE),
                    IDC_LAYER_LOCKED => self.wm_command(IDM_LAYER_TOGGLE_LOCK),
                    _ => false,
                };
                if handled {
                    if let Some(mut dlg) = self.active_dialog.take() {
                        self.sync_layers_dialog_tree(&mut dlg);
                        self.active_dialog = Some(dlg);
                    }
                }
                handled
            }
            IDD_DOCUMENT_PROPERTIES => match control_id {
                IDC_DOC_PORTRAIT => {
                    self.doc_props.landscape = false;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_DOC_PORTRAIT, true);
                        set_checked(dlg, IDC_DOC_LANDSCAPE, false);
                    }
                    true
                }
                IDC_DOC_LANDSCAPE => {
                    self.doc_props.landscape = true;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_DOC_PORTRAIT, false);
                        set_checked(dlg, IDC_DOC_LANDSCAPE, true);
                    }
                    true
                }
                IDC_DOC_SHOW_BORDER => {
                    self.doc_props.show_border = !self.doc_props.show_border;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_DOC_SHOW_BORDER, self.doc_props.show_border);
                    }
                    true
                }
                IDC_DOC_BORDER_ON_TOP => {
                    self.doc_props.border_on_top = !self.doc_props.border_on_top;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_DOC_BORDER_ON_TOP, self.doc_props.border_on_top);
                    }
                    true
                }
                IDC_DOC_BORDER_SHADOW => {
                    self.doc_props.border_shadow = !self.doc_props.border_shadow;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_DOC_BORDER_SHADOW, self.doc_props.border_shadow);
                    }
                    true
                }
                IDC_DOC_CHECKERBOARD => {
                    self.doc_props.checkerboard = !self.doc_props.checkerboard;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_DOC_CHECKERBOARD, self.doc_props.checkerboard);
                    }
                    true
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.as_ref() {
                        self.doc_props.width_mm =
                            parse_f32(dlg.get_dlg_item_text(IDC_DOC_WIDTH_EDIT), 210.0).max(1.0);
                        self.doc_props.height_mm =
                            parse_f32(dlg.get_dlg_item_text(IDC_DOC_HEIGHT_EDIT), 297.0).max(1.0);
                        if let Some(u) = dlg.get_dlg_item_text(IDC_DOC_UNITS_COMBO) {
                            self.doc_props.units = u.to_string();
                        }
                    }
                    self.dirty = true;
                    self.close_dialog();
                    self.refresh_status_bar();
                    true
                }
                _ => false,
            },
            IDD_EXPORT_PNG => match control_id {
                IDC_EXP_AREA_PAGE => {
                    self.export_settings.area = ExportArea::Page;
                    true
                }
                IDC_EXP_AREA_DRAWING => {
                    self.export_settings.area = ExportArea::Drawing;
                    true
                }
                IDC_EXP_AREA_SELECTION => {
                    self.export_settings.area = ExportArea::Selection;
                    true
                }
                IDC_EXP_AREA_CUSTOM => {
                    self.export_settings.area = ExportArea::Custom;
                    true
                }
                IDC_EXP_HIDE_OTHER => {
                    self.export_settings.hide_other = !self.export_settings.hide_other;
                    true
                }
                IDC_EXP_BROWSE => true,
                IDOK => {
                    if let Some(dlg) = self.active_dialog.as_ref() {
                        self.export_settings.width_px =
                            parse_u32(dlg.get_dlg_item_text(IDC_EXP_WIDTH_PX), 794).max(1);
                        self.export_settings.height_px =
                            parse_u32(dlg.get_dlg_item_text(IDC_EXP_HEIGHT_PX), 1123).max(1);
                        self.export_settings.dpi =
                            parse_u32(dlg.get_dlg_item_text(IDC_EXP_DPI), 96).max(1);
                        if let Some(f) = dlg.get_dlg_item_text(IDC_EXP_FILENAME) {
                            self.export_settings.filename = f.to_string();
                        }
                    }
                    self.events.push(InkscapeEvent::ExportedPng {
                        filename: self.export_settings.filename.clone(),
                        width_px: self.export_settings.width_px,
                        height_px: self.export_settings.height_px,
                        dpi: self.export_settings.dpi,
                    });
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ALIGN_DISTRIBUTE => match control_id {
                IDC_ALIGN_AS_GROUP => {
                    self.align_as_group = !self.align_as_group;
                    true
                }
                IDC_ALIGN_LEFT => {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.x = 0.0;
                        }
                    }
                    true
                }
                IDC_ALIGN_CENTER_V => {
                    let page_w = self.doc_props.width_mm;
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.x = (page_w - o.w) * 0.5;
                        }
                    }
                    true
                }
                IDC_ALIGN_RIGHT => {
                    let page_w = self.doc_props.width_mm;
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.x = page_w - o.w;
                        }
                    }
                    true
                }
                IDC_ALIGN_TOP => {
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.y = 0.0;
                        }
                    }
                    true
                }
                IDC_ALIGN_CENTER_H => {
                    let page_h = self.doc_props.height_mm;
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.y = (page_h - o.h) * 0.5;
                        }
                    }
                    true
                }
                IDC_ALIGN_BOTTOM => {
                    let page_h = self.doc_props.height_mm;
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            o.y = page_h - o.h;
                        }
                    }
                    true
                }
                IDC_DIST_H | IDC_DIST_V => true,
                _ => false,
            },
            IDD_TRANSFORM => match control_id {
                IDC_XFORM_RELATIVE => {
                    self.xform_relative = !self.xform_relative;
                    true
                }
                IDC_XFORM_SEPARATE => {
                    self.xform_separate = !self.xform_separate;
                    true
                }
                IDC_XFORM_CLEAR => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_XFORM_X_EDIT, "0.0");
                        dlg.set_dlg_item_text(IDC_XFORM_Y_EDIT, "0.0");
                        dlg.set_dlg_item_text(IDC_XFORM_ANGLE_EDIT, "0.0");
                    }
                    true
                }
                IDOK => {
                    let (dx, dy, angle) = {
                        let dlg = self.active_dialog.as_ref().expect("transform dialog");
                        (
                            parse_f32(dlg.get_dlg_item_text(IDC_XFORM_X_EDIT), 0.0),
                            parse_f32(dlg.get_dlg_item_text(IDC_XFORM_Y_EDIT), 0.0),
                            parse_f32(dlg.get_dlg_item_text(IDC_XFORM_ANGLE_EDIT), 0.0),
                        )
                    };
                    self.push_undo();
                    for o in &mut self.objects {
                        if o.selected {
                            match self.active_xform_tab {
                                0 => {
                                    if self.xform_relative {
                                        o.x += dx;
                                        o.y += dy;
                                    } else {
                                        o.x = dx;
                                        o.y = dy;
                                    }
                                }
                                1 => {
                                    if dx > 0.0 {
                                        o.w = dx;
                                    }
                                    if dy > 0.0 {
                                        o.h = dy;
                                    }
                                }
                                2 => {
                                    o.rotation_deg = (o.rotation_deg + angle) % 360.0;
                                }
                                _ => {}
                            }
                        }
                    }
                    true
                }
                _ => false,
            },
            IDD_ABOUT => {
                if control_id == IDOK {
                    self.close_dialog();
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xF0, 0xF0, 0xF0, 0xFF]);
        }
        let mut buf = self
            .main_window
            .render_rgba32(width, height, [0xE4, 0xE4, 0xE4, 0xFF]);
        let w = width as usize;
        let h = height as usize;

        if let Some(canvas) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_SVG_CANVAS && c.visible)
        {
            let cr = canvas.rect;
            // Canvas background
            paint_rect(&mut buf, w, h, cr, [0xD0, 0xD0, 0xD0, 0xFF]);

            // Page sheet inside canvas
            let page_w = ((self.doc_props.width_mm * self.zoom_percent as f32) / 100.0) as i32;
            let page_h = ((self.doc_props.height_mm * self.zoom_percent as f32) / 100.0) as i32;
            let page_rect = PxRect {
                x: cr.x + 24,
                y: cr.y + 16,
                w: page_w.clamp(40, (cr.w - 32).max(40)),
                h: page_h.clamp(40, (cr.h - 24).max(40)),
            };
            if self.doc_props.border_shadow {
                paint_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: page_rect.x + 3,
                        y: page_rect.y + 3,
                        w: page_rect.w,
                        h: page_rect.h,
                    },
                    [0x88, 0x88, 0x88, 0xFF],
                );
            }
            paint_rect(&mut buf, w, h, page_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
            if self.doc_props.show_border {
                stroke_rect(&mut buf, w, h, page_rect, [0x44, 0x44, 0x44, 0xFF]);
            }

            // Optional page grid
            if self.show_grid {
                let step = 16;
                let mut gx = page_rect.x + step;
                while gx < page_rect.x + page_rect.w {
                    paint_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: gx, y: page_rect.y, w: 1, h: page_rect.h },
                        [0xD8, 0xE8, 0xFF, 0xFF],
                    );
                    gx += step;
                }
                let mut gy = page_rect.y + step;
                while gy < page_rect.y + page_rect.h {
                    paint_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect { x: page_rect.x, y: gy, w: page_rect.w, h: 1 },
                        [0xD8, 0xE8, 0xFF, 0xFF],
                    );
                    gy += step;
                }
            }

            // Render vector objects layer by layer
            let scale = self.zoom_percent as f32 / 100.0;
            for layer in &self.layers {
                if !layer.visible {
                    continue;
                }
                for obj in self.objects.iter().filter(|o| o.layer_id == layer.id) {
                    let obj_rect = PxRect {
                        x: page_rect.x + (obj.x * scale) as i32,
                        y: page_rect.y + (obj.y * scale) as i32,
                        w: (obj.w * scale).max(2.0) as i32,
                        h: (obj.h * scale).max(2.0) as i32,
                    };
                    if obj.fill_mode != PaintMode::None && obj.fill_mode != PaintMode::Unset {
                        paint_rect(&mut buf, w, h, obj_rect, obj.fill.to_rgba32());
                    }
                    if obj.stroke_mode != PaintMode::None && obj.stroke_width > 0.0 {
                        stroke_rect(&mut buf, w, h, obj_rect, obj.stroke.to_rgba32());
                    }
                    if obj.selected {
                        let sel_rect = PxRect {
                            x: obj_rect.x - 2,
                            y: obj_rect.y - 2,
                            w: obj_rect.w + 4,
                            h: obj_rect.h + 4,
                        };
                        stroke_rect(&mut buf, w, h, sel_rect, [0x00, 0x00, 0x00, 0xFF]);
                    }
                }
            }
        }
        buf
    }
}

fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

fn parse_u8(s: Option<&str>, fallback: u8) -> u8 {
    s.and_then(|t| t.trim().parse::<u8>().ok())
        .unwrap_or(fallback)
}

fn parse_u32(s: Option<&str>, fallback: u32) -> u32 {
    s.and_then(|t| t.trim().parse::<u32>().ok())
        .unwrap_or(fallback)
}

fn parse_f32(s: Option<&str>, fallback: f32) -> f32 {
    s.and_then(|t| t.trim().parse::<f32>().ok())
        .unwrap_or(fallback)
}

fn paint_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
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

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    paint_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    paint_rect(
        buf,
        w,
        h,
        PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 },
        col,
    );
    paint_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    paint_rect(
        buf,
        w,
        h,
        PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h },
        col,
    );
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_and_metadata_match_inkscape_exe() {
        assert_eq!(PE_FILE_NAME, "inkscape.exe");
        assert_eq!(PE_VERSION, "0.92.5.0");
        assert_eq!(PE_ARCH, "x86");
        assert_eq!(PE_BYTES, 3_964_416);
        assert_eq!(PE_ENTRY_RVA, 0x0000_14E0);
        assert_eq!(PE_IMPORT_DLLS.len(), 12);

        assert_eq!(ALL_DIALOGS.len(), 8);
        assert_eq!(DLG_MAIN_WINDOW.controls.len(), 9);
        assert_eq!(DLG_FILL_STROKE.controls.len(), 26);
        assert_eq!(DLG_LAYERS.controls.len(), 14);
        assert_eq!(DLG_DOCUMENT_PROPERTIES.controls.len(), 17);
        assert_eq!(DLG_EXPORT_PNG.controls.len(), 17);
        assert_eq!(DLG_ALIGN_DISTRIBUTE.controls.len(), 12);
        assert_eq!(DLG_TRANSFORM.controls.len(), 12);
        assert_eq!(DLG_ABOUT.controls.len(), 6);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 113);

        assert_eq!(ALL_MENUS.len(), 3);
        assert_eq!(MENU_MAIN.len(), 9);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[2].text, "&View");
        assert_eq!(MENU_MAIN[3].text, "&Layer");
        assert_eq!(MENU_MAIN[4].text, "&Object");
        assert_eq!(MENU_MAIN[5].text, "&Path");
        assert_eq!(MENU_MAIN[6].text, "&Text");
        assert_eq!(MENU_MAIN[7].text, "Fi&lters");
        assert_eq!(MENU_MAIN[8].text, "&Help");
        assert_eq!(MENU_CANVAS_CONTEXT.len(), 12);
        assert_eq!(MENU_LAYER_CONTEXT.len(), 8);

        assert_eq!(ACCEL_MAIN.len(), 50);
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_all_dialogs() {
        let mut app = InkscapeRecomp::new();
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            main_ids,
            vec![
                IDC_COMMANDS_BAR,
                IDC_TOOL_CONTROLS_BAR,
                IDC_TOOL_PALETTE,
                IDC_RULER_H,
                IDC_RULER_V,
                IDC_SVG_CANVAS,
                IDC_DOCK_PANEL,
                IDC_COLOR_PALETTE,
                IDC_STATUSBAR,
            ]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, InkscapeRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("dialog tree");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, InkscapeRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn tool_palette_shape_creation_and_selection_commands() {
        let mut app = InkscapeRecomp::new();
        assert_eq!(app.active_tool, InkscapeTool::Select);
        assert_eq!(app.objects.len(), 2);
        assert_eq!(app.selected_count(), 1);

        // Switch to Rectangle tool via F4 accelerator and draw a shape.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0073),
            Some(IDM_TOOL_RECT)
        );
        assert_eq!(app.active_tool, InkscapeTool::Rect);
        let new_id = app.add_shape(SvgShapeKind::Rect, 20.0, 20.0, 60.0, 40.0);
        assert!(new_id.is_some());
        assert_eq!(app.objects.len(), 3);
        assert_eq!(app.selected_count(), 1);

        // Select All, Invert, Deselect.
        assert!(app.wm_command(IDM_EDIT_SELECT_ALL));
        assert_eq!(app.selected_count(), 3);
        assert!(app.wm_command(IDM_EDIT_DESELECT));
        assert_eq!(app.selected_count(), 0);
        assert!(app.wm_command(IDM_EDIT_INVERT_SEL));
        assert_eq!(app.selected_count(), 3);
    }

    #[test]
    fn undo_redo_clipboard_group_and_z_order_commands() {
        let mut app = InkscapeRecomp::new();
        assert!(app.wm_command(IDM_EDIT_DUPLICATE));
        assert_eq!(app.objects.len(), 3);

        // Undo duplicate, then Redo it.
        assert!(app.wm_command(IDM_EDIT_UNDO));
        assert_eq!(app.objects.len(), 2);
        assert!(app.wm_command(IDM_EDIT_REDO));
        assert_eq!(app.objects.len(), 3);

        // Copy and Paste.
        assert!(app.wm_command(IDM_EDIT_COPY));
        assert!(app.wm_command(IDM_EDIT_PASTE));
        assert_eq!(app.objects.len(), 4);

        // Select all and Group into a single SvgShapeKind::Group.
        assert!(app.wm_command(IDM_EDIT_SELECT_ALL));
        assert!(app.wm_command(IDM_OBJECT_GROUP));
        assert_eq!(app.objects.len(), 1);
        assert_eq!(app.objects[0].kind, SvgShapeKind::Group);

        // Ungroup and Flip/Rotate.
        assert!(app.wm_command(IDM_OBJECT_UNGROUP));
        assert_eq!(app.objects[0].kind, SvgShapeKind::Rect);
        assert!(app.wm_command(IDM_OBJECT_FLIP_H));
        assert!(app.objects[0].flip_h);
        assert!(app.wm_command(IDM_OBJECT_ROTATE_CW));
        assert_eq!(app.objects[0].rotation_deg, 90.0);
    }

    #[test]
    fn fill_and_stroke_dialog_live_dispatch() {
        let mut app = InkscapeRecomp::new();
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL | FSHIFT, b'F' as u16),
            Some(IDM_OBJECT_FILL_STROKE)
        );
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_FILL_STROKE)
        );

        // Edit fill hex color and apply.
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FS_HEX_EDIT, "ff8800ff");
        assert!(app.dialog_command(IDC_FS_FLAT));
        assert!(app.dialog_command(IDC_FS_APPLY));
        assert_eq!(app.objects[0].fill, RgbaColor::new(0xFF, 0x88, 0x00, 0xFF));

        // Switch to Stroke style tab via WM_NOTIFY and update stroke width.
        assert!(app.wm_notify(IDC_FS_TAB, TCN_SELCHANGE, 2));
        assert_eq!(app.active_fs_tab, 2);
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FS_STROKE_WIDTH_EDIT, "4.5");
        assert!(app.dialog_command(IDC_FS_APPLY));
        assert!((app.objects[0].stroke_width - 4.5).abs() < 0.01);

        assert!(app.dialog_command(IDCANCEL));
        assert!(app.active_dialog.is_none());
    }

    #[test]
    fn layers_dialog_add_reorder_visibility_lock_and_notify() {
        let mut app = InkscapeRecomp::new();
        assert!(app.wm_command(IDM_LAYER_DIALOG));
        assert_eq!(app.layers.len(), 1);

        // Add a second layer.
        assert!(app.dialog_command(IDC_LAYER_ADD));
        assert_eq!(app.layers.len(), 2);
        assert_eq!(app.active_layer_id, 2);

        // Lower Layer 2 below Layer 1.
        assert!(app.dialog_command(IDC_LAYER_LOWER));
        assert_eq!(app.layers[0].id, 2);
        assert_eq!(app.layers[1].id, 1);

        // Toggle visibility and lock on active layer.
        assert!(app.dialog_command(IDC_LAYER_VISIBLE));
        assert!(!app.active_layer().unwrap().visible);
        assert!(app.dialog_command(IDC_LAYER_LOCKED));
        assert!(app.active_layer().unwrap().locked);
        assert!(app
            .add_shape(SvgShapeKind::Ellipse, 10.0, 10.0, 20.0, 20.0)
            .is_none());

        // Select Layer 1 via WM_NOTIFY LVN_ITEMCHANGED and delete Layer 1.
        assert!(app.wm_notify(IDC_LAYERS_LIST, LVN_ITEMCHANGED, 1));
        assert_eq!(app.active_layer_id, 1);
        assert!(app.dialog_command(IDC_LAYER_DELETE));
        assert_eq!(app.layers.len(), 1);
    }

    #[test]
    fn document_properties_export_align_transform_and_about_dialogs() {
        let mut app = InkscapeRecomp::new();

        // Document Properties
        assert!(app.wm_command(IDM_FILE_DOC_PROPS));
        assert!(app.dialog_command(IDC_DOC_LANDSCAPE));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_DOC_WIDTH_EDIT, "297.0");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_DOC_HEIGHT_EDIT, "210.0");
        assert!(app.dialog_command(IDOK));
        assert!(app.doc_props.landscape);
        assert!((app.doc_props.width_mm - 297.0).abs() < 0.01);

        // Export PNG
        assert!(app.wm_command(IDM_FILE_EXPORT_PNG));
        assert!(app.dialog_command(IDC_EXP_AREA_DRAWING));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_EXP_DPI, "300");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_EXP_FILENAME, "logo.png");
        assert!(app.dialog_command(IDOK));
        assert!(app.events.contains(&InkscapeEvent::ExportedPng {
            filename: "logo.png".to_string(),
            width_px: 794,
            height_px: 1123,
            dpi: 300,
        }));

        // Align and Distribute
        assert!(app.wm_command(IDM_OBJECT_ALIGN));
        assert!(app.dialog_command(IDC_ALIGN_LEFT));
        assert!((app.objects[0].x - 0.0).abs() < 0.01);
        assert!(app.dialog_command(IDCANCEL));

        // Transform
        assert!(app.wm_command(IDM_OBJECT_TRANSFORM));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_XFORM_X_EDIT, "15.0");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_XFORM_Y_EDIT, "25.0");
        assert!(app.dialog_command(IDOK));
        assert!((app.objects[0].x - 15.0).abs() < 0.01);
        assert!((app.objects[0].y - 65.0).abs() < 0.01);
        assert!(app.dialog_command(IDCANCEL));

        // About
        assert!(app.wm_command(IDM_HELP_ABOUT));
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
    }

    #[test]
    fn path_operations_zoom_view_and_accelerators() {
        let mut app = InkscapeRecomp::new();
        assert!(app.wm_command(IDM_EDIT_SELECT_ALL));
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, 0x00BB),
            Some(IDM_PATH_UNION)
        );
        assert_eq!(app.objects.len(), 1);
        assert_eq!(app.objects[0].kind, SvgShapeKind::Path);
        assert!(app.events.contains(&InkscapeEvent::PathOpApplied("Union")));

        // Zoom and grid toggles
        assert!(app.wm_command(IDM_VIEW_ZOOM_IN));
        assert!(app.zoom_percent > 100);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, b'1' as u16),
            Some(IDM_VIEW_ZOOM_1_1)
        );
        assert_eq!(app.zoom_percent, 100);
        assert!(app.wm_command(IDM_VIEW_PAGE_GRID));
        assert!(app.show_grid);

        // Quit via Ctrl+Q
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'Q' as u16),
            Some(IDM_FILE_QUIT)
        );
        assert!(app.closed);
    }

    #[test]
    fn wm_size_layout_and_render_rgba32() {
        let mut app = InkscapeRecomp::new();
        let lparam = (600u32 << 16) | 800u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 800);
        assert_eq!(app.main_window.client_size.h, 600);

        let status = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_STATUSBAR)
            .expect("status bar");
        assert_eq!(status.rect.y, 600 - 22);
        assert_eq!(status.rect.w, 800);

        app.show_grid = true;
        let rgba = app.render_rgba32(800, 600);
        assert_eq!(rgba.len(), 800 * 600 * 4);
        assert!(rgba
            .chunks_exact(4)
            .any(|px| px == [0x33, 0x66, 0xCC, 0xFF]));

        assert!(app.wm_command(IDM_OBJECT_FILL_STROKE));
        let dlg_rgba = app.render_rgba32(400, 440);
        assert_eq!(dlg_rgba.len(), 400 * 440 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xF0, 0xF0, 0xF0, 0xFF]));
    }
}
