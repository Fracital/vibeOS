#![forbid(unsafe_code)]

//! Reassembled Windows 7 Paint (`mspaint.exe`, version 6.1.7601.17514, Aero Scenic Ribbon).
//!
//! Windows 7 replaced the classic Win95/XP toolbox and menu bar with the Scenic Ribbon
//! (`UIRibbon.dll` / `IUIFramework`), featuring the Aero blue Paint application button,
//! Quick Access Toolbar, Home/View/Text tabs, 9 realistic brush tips, 23 geometric shapes,
//! a 20+10 color palette with Color 1 / Color 2 slots, and a status bar zoom slider
//! spanning 12.5% to 800% with a 100% center detent.
//!
//! Embeds authentic `RecompDialogSpec`s, `RecompControlSpec`s, `RecompMenuItem` trees,
//! `RecompAccel` entries, a complete interactive `Win7PaintRecomp` state machine with
//! pixel canvas and undo/redo history, layout geometry, hit-testing, and Windows 7 Aero
//! RGBA32 rendering backed by `RecompDialogTree` and `recomp::uxtheme`.

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "mspaint.exe";
pub const PE_VERSION: &str = "6.1.7601.17514";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_IMAGE_BASE: u32 = 0x0100_0000;

pub const APP_WND_CLASS: &str = "MSPaintApp";
pub const VIEW_WND_CLASS: &str = "MSPaintView";
pub const RIBBON_DOCK_CLASS: &str = "UIRibbonCommandBarDock";
pub const STATUS_BAR_CLASS: &str = "msctls_statusbar32";
pub const REGISTRY_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Applets\Paint";

// Default Windows 7 Paint canvas dimensions.
pub const DEFAULT_CANVAS_WIDTH: u32 = 819;
pub const DEFAULT_CANVAS_HEIGHT: u32 = 460;
pub const MAX_CANVAS_DIM: u32 = 4096;
pub const MAX_UNDO_DEPTH: usize = 32;

// Standard Win32 dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// File / Paint Application Menu command IDs.
pub const ID_FILE_NEW: u32 = 57600;
pub const ID_FILE_OPEN: u32 = 57601;
pub const ID_FILE_SAVE: u32 = 57603;
pub const ID_FILE_SAVE_AS: u32 = 57604;
pub const ID_FILE_PAGE_SETUP: u32 = 57605;
pub const ID_FILE_PRINT: u32 = 57607;
pub const ID_FILE_PRINT_PREVIEW: u32 = 57609;
pub const ID_FILE_SEND_MAIL: u32 = 57612;
pub const ID_APP_ABOUT: u32 = 57664;
pub const ID_APP_EXIT: u32 = 57665;
pub const ID_HELP_TOPICS: u32 = 57670;

pub const ID_FILE_SAVE_PNG: u32 = 37801;
pub const ID_FILE_SAVE_JPG: u32 = 37802;
pub const ID_FILE_SAVE_BMP: u32 = 37803;
pub const ID_FILE_SAVE_GIF: u32 = 37804;
pub const ID_FILE_SAVE_OTHER: u32 = 37805;
pub const ID_FILE_SCANNER: u32 = 37810;
pub const ID_FILE_WALLPAPER: u32 = 37820;
pub const ID_FILE_WALLPAPER_FILL: u32 = 37821;
pub const ID_FILE_WALLPAPER_TILE: u32 = 37822;
pub const ID_FILE_WALLPAPER_CENTER: u32 = 37823;

// Clipboard / Edit command IDs.
pub const ID_EDIT_DELETE: u32 = 57632;
pub const ID_EDIT_COPY: u32 = 57634;
pub const ID_EDIT_CUT: u32 = 57635;
pub const ID_EDIT_PASTE: u32 = 57637;
pub const ID_EDIT_PASTE_FROM: u32 = 37830;
pub const ID_EDIT_SELECT_ALL: u32 = 57642;
pub const ID_EDIT_UNDO: u32 = 57643;
pub const ID_EDIT_REDO: u32 = 57644;

// Image group command IDs.
pub const ID_IMAGE_SELECT_RECT: u32 = 37840;
pub const ID_IMAGE_SELECT_FREEFORM: u32 = 37841;
pub const ID_IMAGE_INVERT_SELECTION: u32 = 37842;
pub const ID_IMAGE_TRANSPARENT_SEL: u32 = 37843;
pub const ID_IMAGE_CROP: u32 = 37844;
pub const ID_IMAGE_RESIZE_SKEW: u32 = 37681;
pub const ID_IMAGE_INVERT_COLORS: u32 = 37682;
pub const ID_IMAGE_PROPERTIES: u32 = 37683;
pub const ID_IMAGE_ROTATE_90_RIGHT: u32 = 37850;
pub const ID_IMAGE_ROTATE_90_LEFT: u32 = 37851;
pub const ID_IMAGE_ROTATE_180: u32 = 37852;
pub const ID_IMAGE_FLIP_VERTICAL: u32 = 37853;
pub const ID_IMAGE_FLIP_HORIZONTAL: u32 = 37854;

// Ribbon navigation & QAT command IDs.
pub const ID_RIBBON_PAINT_MENU: u32 = 20000;
pub const ID_QAT_CUSTOMIZE: u32 = 20001;
pub const ID_RIBBON_MINIMIZE: u32 = 20002;
pub const ID_RIBBON_QAT_BELOW: u32 = 20003;
pub const ID_TAB_HOME: u32 = 20100;
pub const ID_TAB_VIEW: u32 = 20101;
pub const ID_TAB_TEXT: u32 = 20102;

// Home -> Tools command IDs.
pub const ID_TOOL_PENCIL: u32 = 636;
pub const ID_TOOL_FILL: u32 = 623;
pub const ID_TOOL_TEXT: u32 = 622;
pub const ID_TOOL_ERASER: u32 = 637;
pub const ID_TOOL_PICKER: u32 = 639;
pub const ID_TOOL_MAGNIFIER: u32 = 638;
pub const ID_TOOL_BRUSH: u32 = 640;
pub const ID_TOOL_SHAPE: u32 = 641;

// Home -> Brushes gallery command IDs (9 Windows 7 brushes).
pub const ID_BRUSH_STANDARD: u32 = 20200;
pub const ID_BRUSH_CALLIGRAPHY_1: u32 = 20201;
pub const ID_BRUSH_CALLIGRAPHY_2: u32 = 20202;
pub const ID_BRUSH_AIRBRUSH: u32 = 20203;
pub const ID_BRUSH_OIL: u32 = 20204;
pub const ID_BRUSH_CRAYON: u32 = 20205;
pub const ID_BRUSH_MARKER: u32 = 20206;
pub const ID_BRUSH_NATURAL_PENCIL: u32 = 20207;
pub const ID_BRUSH_WATERCOLOR: u32 = 20208;

// Home -> Size command IDs.
pub const ID_SIZE_1PX: u32 = 20300;
pub const ID_SIZE_3PX: u32 = 20301;
pub const ID_SIZE_5PX: u32 = 20302;
pub const ID_SIZE_8PX: u32 = 20303;

// Home -> Colors command IDs.
pub const ID_COLOR_SLOT_1: u32 = 20400;
pub const ID_COLOR_SLOT_2: u32 = 20401;
pub const ID_EDIT_COLORS: u32 = 6869;

// View tab command IDs.
pub const ID_VIEW_ZOOM_IN: u32 = 6811;
pub const ID_VIEW_ZOOM_OUT: u32 = 6810;
pub const ID_VIEW_ZOOM_100: u32 = 37670;
pub const ID_VIEW_RULERS: u32 = 37675;
pub const ID_VIEW_GRIDLINES: u32 = 37677;
pub const ID_VIEW_STATUSBAR: u32 = 59393;
pub const ID_VIEW_FULLSCREEN: u32 = 37673;
pub const ID_VIEW_THUMBNAIL: u32 = 37676;

// Text contextual tab command IDs.
pub const ID_TEXT_BOLD: u32 = 20500;
pub const ID_TEXT_ITALIC: u32 = 20501;
pub const ID_TEXT_UNDERLINE: u32 = 20502;
pub const ID_TEXT_STRIKETHROUGH: u32 = 20503;
pub const ID_TEXT_OPAQUE: u32 = 20504;
pub const ID_TEXT_TRANSPARENT: u32 = 20505;

// Menu resource IDs.
pub const IDM_PAINT_MENU: u32 = 1001;
pub const IDM_CANVAS_CONTEXT: u32 = 1002;
pub const IDM_QAT_MENU: u32 = 1003;

// Dialog resource IDs.
pub const IDD_IMAGE_PROPERTIES: u32 = 105;
pub const IDD_RESIZE_SKEW: u32 = 113;
pub const IDD_EDIT_COLORS: u32 = 132;
pub const IDD_PAGE_SETUP: u32 = 133;
pub const IDD_ABOUT_PAINT: u32 = 140;

// Resize and Skew dialog control IDs.
pub const IDC_RS_BY_PERCENT: u32 = 1015;
pub const IDC_RS_BY_PIXELS: u32 = 1016;
pub const IDC_RS_RESIZE_H: u32 = 1019;
pub const IDC_RS_RESIZE_V: u32 = 1020;
pub const IDC_RS_ASPECT: u32 = 1023;
pub const IDC_RS_SKEW_H: u32 = 1021;
pub const IDC_RS_SKEW_V: u32 = 1022;

// Image Properties dialog control IDs.
pub const IDC_PROP_LAST_SAVED: u32 = 1025;
pub const IDC_PROP_DISK_SIZE: u32 = 1026;
pub const IDC_PROP_RESOLUTION: u32 = 1027;
pub const IDC_PROP_UNIT_INCHES: u32 = 1028;
pub const IDC_PROP_UNIT_CM: u32 = 1029;
pub const IDC_PROP_UNIT_PIXELS: u32 = 1030;
pub const IDC_PROP_COLOR_BW: u32 = 1079;
pub const IDC_PROP_COLOR_FULL: u32 = 1080;
pub const IDC_PROP_WIDTH: u32 = 264;
pub const IDC_PROP_HEIGHT: u32 = 266;
pub const IDC_PROP_DEFAULT: u32 = 1081;

// Page Setup dialog control IDs.
pub const IDC_PS_PAPER_SIZE: u32 = 1137;
pub const IDC_PS_PAPER_SOURCE: u32 = 1138;
pub const IDC_PS_PORTRAIT: u32 = 1056;
pub const IDC_PS_LANDSCAPE: u32 = 1057;
pub const IDC_PS_MARGIN_LEFT: u32 = 1155;
pub const IDC_PS_MARGIN_RIGHT: u32 = 1157;
pub const IDC_PS_MARGIN_TOP: u32 = 1156;
pub const IDC_PS_MARGIN_BOTTOM: u32 = 1158;
pub const IDC_PS_CENTER_H: u32 = 1160;
pub const IDC_PS_CENTER_V: u32 = 1161;
pub const IDC_PS_SCALE_PCT_RADIO: u32 = 1162;
pub const IDC_PS_SCALE_PCT: u32 = 1163;
pub const IDC_PS_FIT_RADIO: u32 = 1164;
pub const IDC_PS_FIT_W: u32 = 1165;
pub const IDC_PS_FIT_H: u32 = 1166;

// Edit Colors dialog control IDs.
pub const IDC_EC_RED: u32 = 706;
pub const IDC_EC_GREEN: u32 = 707;
pub const IDC_EC_BLUE: u32 = 708;
pub const IDC_EC_HUE: u32 = 703;
pub const IDC_EC_SAT: u32 = 704;
pub const IDC_EC_LUM: u32 = 705;
pub const IDC_EC_ADD_CUSTOM: u32 = 712;

// About Paint dialog control IDs.
pub const IDC_ABOUT_TITLE: u32 = 1401;
pub const IDC_ABOUT_VERSION: u32 = 1402;
pub const IDC_ABOUT_COPYRIGHT: u32 = 1403;

// Authentic Windows 7 Paint 20-color default palette (Row 1: 10 colors, Row 2: 10 colors).
pub const WIN7_DEFAULT_PALETTE: [[u8; 4]; 20] = [
    // Row 1: Black, Gray-50%, Dark red, Red, Orange, Yellow, Green, Turquoise, Indigo, Purple
    [0x00, 0x00, 0x00, 0xFF],
    [0x7F, 0x7F, 0x7F, 0xFF],
    [0x88, 0x00, 0x15, 0xFF],
    [0xED, 0x1C, 0x24, 0xFF],
    [0xFF, 0x7F, 0x27, 0xFF],
    [0xFF, 0xF2, 0x00, 0xFF],
    [0x22, 0xB1, 0x4C, 0xFF],
    [0x00, 0xA2, 0xE8, 0xFF],
    [0x3F, 0x48, 0xCC, 0xFF],
    [0xA3, 0x49, 0xA4, 0xFF],
    // Row 2: White, Gray-25%, Brown, Rose, Gold, Light yellow, Lime, Light turquoise, Blue-gray, Lavender
    [0xFF, 0xFF, 0xFF, 0xFF],
    [0xC3, 0xC3, 0xC3, 0xFF],
    [0xB9, 0x7A, 0x57, 0xFF],
    [0xFF, 0xAE, 0xC9, 0xFF],
    [0xFF, 0xC9, 0x0E, 0xFF],
    [0xEF, 0xE4, 0xB0, 0xFF],
    [0xB5, 0xE6, 0x1D, 0xFF],
    [0x99, 0xD9, 0xEA, 0xFF],
    [0x70, 0x92, 0xBE, 0xFF],
    [0xC8, 0xBF, 0xE7, 0xFF],
];

// Zoom stops in tenths of a percent (125 = 12.5%, 1000 = 100%, 8000 = 800%).
pub const ZOOM_STOPS_TENTHS: [u32; 11] = [
    125, 250, 500, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000,
];

// Authentic Windows 7 Paint dialog templates (Segoe UI 9pt).
pub const DLG_RESIZE_SKEW_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Resize",
        style: 0x5000_0007,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 176,
        cy: 86,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "By:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 22,
        cx: 18,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RS_BY_PERCENT,
        class_name: "BUTTON",
        text: "&Percentage",
        style: 0x5003_0009,
        ex_style: 0,
        x: 42,
        y: 21,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RS_BY_PIXELS,
        class_name: "BUTTON",
        text: "P&ixels",
        style: 0x5000_0009,
        ex_style: 0,
        x: 104,
        y: 21,
        cx: 46,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Horizontal:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 40,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RS_RESIZE_H,
        class_name: "EDIT",
        text: "100",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 66,
        y: 38,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Vertical:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 58,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RS_RESIZE_V,
        class_name: "EDIT",
        text: "100",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 66,
        y: 56,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RS_ASPECT,
        class_name: "BUTTON",
        text: "&Maintain aspect ratio",
        style: 0x5001_0003,
        ex_style: 0,
        x: 15,
        y: 76,
        cx: 112,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Skew (Degrees)",
        style: 0x5000_0007,
        ex_style: 0,
        x: 7,
        y: 98,
        cx: 176,
        cy: 56,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "H&orizontal:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 115,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RS_SKEW_H,
        class_name: "EDIT",
        text: "0",
        style: 0x5081_0080,
        ex_style: 0x0000_0200,
        x: 66,
        y: 113,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "V&ertical:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 133,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RS_SKEW_V,
        class_name: "EDIT",
        text: "0",
        style: 0x5081_0080,
        ex_style: 0x0000_0200,
        x: 66,
        y: 131,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0,
        x: 78,
        y: 162,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 133,
        y: 162,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_RESIZE_SKEW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RESIZE_SKEW,
    title: "Resize and Skew",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00C8,
    ex_style: 0x0000_0001,
    x: 0,
    y: 0,
    cx: 190,
    cy: 183,
    controls: DLG_RESIZE_SKEW_CONTROLS,
};

pub const DLG_IMAGE_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "File Attributes",
        style: 0x5000_0007,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 204,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_PROP_LAST_SAVED,
        class_name: "STATIC",
        text: "Last saved: Not Available",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 19,
        cx: 188,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_DISK_SIZE,
        class_name: "STATIC",
        text: "Size on disk: Not Available",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 30,
        cx: 188,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_RESOLUTION,
        class_name: "STATIC",
        text: "Resolution: 96 DPI",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 41,
        cx: 188,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Units",
        style: 0x5000_0007,
        ex_style: 0,
        x: 7,
        y: 60,
        cx: 204,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_PROP_UNIT_INCHES,
        class_name: "BUTTON",
        text: "&Inches",
        style: 0x5003_0009,
        ex_style: 0,
        x: 15,
        y: 72,
        cx: 44,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_UNIT_CM,
        class_name: "BUTTON",
        text: "C&entimeters",
        style: 0x5000_0009,
        ex_style: 0,
        x: 68,
        y: 72,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_UNIT_PIXELS,
        class_name: "BUTTON",
        text: "&Pixels",
        style: 0x5000_0009,
        ex_style: 0,
        x: 138,
        y: 72,
        cx: 44,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Colors",
        style: 0x5000_0007,
        ex_style: 0,
        x: 7,
        y: 93,
        cx: 204,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_PROP_COLOR_BW,
        class_name: "BUTTON",
        text: "&Black and white",
        style: 0x5003_0009,
        ex_style: 0,
        x: 15,
        y: 105,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_COLOR_FULL,
        class_name: "BUTTON",
        text: "&Color",
        style: 0x5000_0009,
        ex_style: 0,
        x: 104,
        y: 105,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Width:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 7,
        y: 130,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_WIDTH,
        class_name: "EDIT",
        text: "819",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 38,
        y: 128,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Height:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 92,
        y: 130,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_HEIGHT,
        class_name: "EDIT",
        text: "460",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 123,
        y: 128,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROP_DEFAULT,
        class_name: "BUTTON",
        text: "&Default",
        style: 0x5001_0000,
        ex_style: 0,
        x: 173,
        y: 128,
        cx: 38,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0,
        x: 106,
        y: 152,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 161,
        y: 152,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_IMAGE_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_IMAGE_PROPERTIES,
    title: "Image Properties",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00C8,
    ex_style: 0x0000_0001,
    x: 0,
    y: 0,
    cx: 218,
    cy: 173,
    controls: DLG_IMAGE_PROPERTIES_CONTROLS,
};

pub const DLG_PAGE_SETUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Paper",
        style: 0x5000_0007,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 216,
        cy: 46,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Si&ze:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 20,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PS_PAPER_SIZE,
        class_name: "COMBOBOX",
        text: "Letter",
        style: 0x5021_0003,
        ex_style: 0,
        x: 56,
        y: 18,
        cx: 158,
        cy: 60,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Source:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 15,
        y: 36,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PS_PAPER_SOURCE,
        class_name: "COMBOBOX",
        text: "Automatically Select",
        style: 0x5021_0003,
        ex_style: 0,
        x: 56,
        y: 34,
        cx: 158,
        cy: 60,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Orientation",
        style: 0x5000_0007,
        ex_style: 0,
        x: 7,
        y: 58,
        cx: 76,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_PS_PORTRAIT,
        class_name: "BUTTON",
        text: "P&ortrait",
        style: 0x5003_0009,
        ex_style: 0,
        x: 15,
        y: 72,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PS_LANDSCAPE,
        class_name: "BUTTON",
        text: "L&andscape",
        style: 0x5000_0009,
        ex_style: 0,
        x: 15,
        y: 86,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Margins (inches)",
        style: 0x5000_0007,
        ex_style: 0,
        x: 89,
        y: 58,
        cx: 134,
        cy: 44,
    },
    RecompControlSpec {
        id: IDC_PS_MARGIN_LEFT,
        class_name: "EDIT",
        text: "0.75",
        style: 0x5081_0080,
        ex_style: 0x0000_0200,
        x: 118,
        y: 70,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PS_MARGIN_RIGHT,
        class_name: "EDIT",
        text: "0.75",
        style: 0x5081_0080,
        ex_style: 0x0000_0200,
        x: 182,
        y: 70,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PS_MARGIN_TOP,
        class_name: "EDIT",
        text: "0.75",
        style: 0x5081_0080,
        ex_style: 0x0000_0200,
        x: 118,
        y: 86,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PS_MARGIN_BOTTOM,
        class_name: "EDIT",
        text: "0.75",
        style: 0x5081_0080,
        ex_style: 0x0000_0200,
        x: 182,
        y: 86,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PS_CENTER_H,
        class_name: "BUTTON",
        text: "Center &Horizontal",
        style: 0x5001_0003,
        ex_style: 0,
        x: 15,
        y: 110,
        cx: 82,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PS_CENTER_V,
        class_name: "BUTTON",
        text: "Center &Vertical",
        style: 0x5001_0003,
        ex_style: 0,
        x: 15,
        y: 124,
        cx: 82,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PS_SCALE_PCT_RADIO,
        class_name: "BUTTON",
        text: "Adjust to:",
        style: 0x5003_0009,
        ex_style: 0,
        x: 104,
        y: 110,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PS_SCALE_PCT,
        class_name: "EDIT",
        text: "100",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 156,
        y: 108,
        cx: 32,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PS_FIT_RADIO,
        class_name: "BUTTON",
        text: "Fit to:",
        style: 0x5000_0009,
        ex_style: 0,
        x: 104,
        y: 124,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PS_FIT_W,
        class_name: "EDIT",
        text: "1",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 146,
        y: 122,
        cx: 24,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PS_FIT_H,
        class_name: "EDIT",
        text: "1",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 184,
        y: 122,
        cx: 24,
        cy: 13,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0,
        x: 118,
        y: 144,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 173,
        y: 144,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PAGE_SETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_SETUP,
    title: "Page Setup",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00C8,
    ex_style: 0x0000_0001,
    x: 0,
    y: 0,
    cx: 230,
    cy: 165,
    controls: DLG_PAGE_SETUP_CONTROLS,
};

pub const DLG_EDIT_COLORS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Hue:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 10,
        y: 14,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EC_HUE,
        class_name: "EDIT",
        text: "160",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 38,
        y: 12,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Sat:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EC_SAT,
        class_name: "EDIT",
        text: "0",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 38,
        y: 30,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Lum:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 10,
        y: 50,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EC_LUM,
        class_name: "EDIT",
        text: "0",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 38,
        y: 48,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Red:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 86,
        y: 14,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EC_RED,
        class_name: "EDIT",
        text: "0",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 116,
        y: 12,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Green:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 86,
        y: 32,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EC_GREEN,
        class_name: "EDIT",
        text: "0",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 116,
        y: 30,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Bl&ue:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 86,
        y: 50,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EC_BLUE,
        class_name: "EDIT",
        text: "0",
        style: 0x5081_2080,
        ex_style: 0x0000_0200,
        x: 116,
        y: 48,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EC_ADD_CUSTOM,
        class_name: "BUTTON",
        text: "&Add to Custom Colors",
        style: 0x5001_0000,
        ex_style: 0,
        x: 10,
        y: 72,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0,
        x: 46,
        y: 94,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 100,
        y: 94,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_EDIT_COLORS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EDIT_COLORS,
    title: "Edit Colors",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00C8,
    ex_style: 0x0000_0001,
    x: 0,
    y: 0,
    cx: 162,
    cy: 116,
    controls: DLG_EDIT_COLORS_CONTROLS,
};

pub const DLG_ABOUT_PAINT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_TITLE,
        class_name: "STATIC",
        text: "Windows 7 Paint",
        style: 0x5002_0000,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 186,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "STATIC",
        text: "Version 6.1 (Build 7601: Service Pack 1)",
        style: 0x5002_0000,
        ex_style: 0,
        x: 12,
        y: 28,
        cx: 186,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_COPYRIGHT,
        class_name: "STATIC",
        text: "Copyright (c) 2009 Microsoft Corporation. All rights reserved.",
        style: 0x5002_0000,
        ex_style: 0,
        x: 12,
        y: 44,
        cx: 186,
        cy: 18,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0,
        x: 148,
        y: 70,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ABOUT_PAINT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT_PAINT,
    title: "About Paint",
    font_name: "Segoe UI",
    font_size: 9,
    style: 0x90C8_00C8,
    ex_style: 0x0000_0001,
    x: 0,
    y: 0,
    cx: 210,
    cy: 92,
    controls: DLG_ABOUT_PAINT_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_RESIZE_SKEW,
    DLG_IMAGE_PROPERTIES,
    DLG_PAGE_SETUP,
    DLG_EDIT_COLORS,
    DLG_ABOUT_PAINT,
];

// Authentic Windows 7 Paint Scenic Ribbon Application Menu & Context Menu trees.
pub const MENU_SAVE_AS_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_FILE_SAVE_PNG,
        flags: 0x0000,
        text: "&PNG picture",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SAVE_JPG,
        flags: 0x0000,
        text: "&JPEG picture",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SAVE_BMP,
        flags: 0x0000,
        text: "&BMP picture",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SAVE_GIF,
        flags: 0x0000,
        text: "&GIF picture",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SAVE_OTHER,
        flags: 0x0000,
        text: "&Other formats",
        children: &[],
    },
];

pub const MENU_PRINT_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_FILE_PRINT,
        flags: 0x0000,
        text: "&Print",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_PAGE_SETUP,
        flags: 0x0000,
        text: "Page &setup",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_PRINT_PREVIEW,
        flags: 0x0000,
        text: "Print pre&view",
        children: &[],
    },
];

pub const MENU_WALLPAPER_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_FILE_WALLPAPER_FILL,
        flags: 0x0000,
        text: "&Fill",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_WALLPAPER_TILE,
        flags: 0x0000,
        text: "&Tile",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_WALLPAPER_CENTER,
        flags: 0x0000,
        text: "&Center",
        children: &[],
    },
];

pub const MENU_PAINT_APP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_FILE_NEW,
        flags: 0x0000,
        text: "&New",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_OPEN,
        flags: 0x0000,
        text: "&Open",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SAVE,
        flags: 0x0000,
        text: "&Save",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SAVE_AS,
        flags: 0x0010,
        text: "Save &as",
        children: MENU_SAVE_AS_CHILDREN,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0800,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_PRINT,
        flags: 0x0010,
        text: "&Print",
        children: MENU_PRINT_CHILDREN,
    },
    RecompMenuItem {
        id: ID_FILE_SCANNER,
        flags: 0x0000,
        text: "From scanner or ca&mera",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SEND_MAIL,
        flags: 0x0000,
        text: "Send in &e-mail",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_WALLPAPER,
        flags: 0x0010,
        text: "Set as desktop &background",
        children: MENU_WALLPAPER_CHILDREN,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0800,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: ID_IMAGE_PROPERTIES,
        flags: 0x0000,
        text: "Prope&rties",
        children: &[],
    },
    RecompMenuItem {
        id: ID_APP_ABOUT,
        flags: 0x0000,
        text: "Abou&t Paint",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0800,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: ID_APP_EXIT,
        flags: 0x0000,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_ROTATE_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_IMAGE_ROTATE_90_RIGHT,
        flags: 0x0000,
        text: "Rotate right 90",
        children: &[],
    },
    RecompMenuItem {
        id: ID_IMAGE_ROTATE_90_LEFT,
        flags: 0x0000,
        text: "Rotate left 90",
        children: &[],
    },
    RecompMenuItem {
        id: ID_IMAGE_ROTATE_180,
        flags: 0x0000,
        text: "Rotate 180",
        children: &[],
    },
    RecompMenuItem {
        id: ID_IMAGE_FLIP_VERTICAL,
        flags: 0x0000,
        text: "Flip vertical",
        children: &[],
    },
    RecompMenuItem {
        id: ID_IMAGE_FLIP_HORIZONTAL,
        flags: 0x0000,
        text: "Flip horizontal",
        children: &[],
    },
];

pub const MENU_CANVAS_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_EDIT_CUT,
        flags: 0x0000,
        text: "Cu&t",
        children: &[],
    },
    RecompMenuItem {
        id: ID_EDIT_COPY,
        flags: 0x0000,
        text: "&Copy",
        children: &[],
    },
    RecompMenuItem {
        id: ID_EDIT_PASTE,
        flags: 0x0000,
        text: "&Paste",
        children: &[],
    },
    RecompMenuItem {
        id: ID_IMAGE_CROP,
        flags: 0x0000,
        text: "C&rop",
        children: &[],
    },
    RecompMenuItem {
        id: ID_EDIT_SELECT_ALL,
        flags: 0x0000,
        text: "Select &all",
        children: &[],
    },
    RecompMenuItem {
        id: ID_IMAGE_INVERT_COLORS,
        flags: 0x0000,
        text: "&Invert color",
        children: &[],
    },
    RecompMenuItem {
        id: ID_EDIT_DELETE,
        flags: 0x0000,
        text: "&Delete",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "R&otate",
        children: MENU_ROTATE_CHILDREN,
    },
    RecompMenuItem {
        id: ID_IMAGE_RESIZE_SKEW,
        flags: 0x0000,
        text: "Re&size",
        children: &[],
    },
];

pub const MENU_QAT_CUSTOMIZE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_FILE_NEW,
        flags: 0x0000,
        text: "New",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_OPEN,
        flags: 0x0000,
        text: "Open",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SAVE,
        flags: 0x0008,
        text: "Save",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_PRINT,
        flags: 0x0000,
        text: "Print",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_PRINT_PREVIEW,
        flags: 0x0000,
        text: "Print preview",
        children: &[],
    },
    RecompMenuItem {
        id: ID_FILE_SEND_MAIL,
        flags: 0x0000,
        text: "Send in e-mail",
        children: &[],
    },
    RecompMenuItem {
        id: ID_EDIT_UNDO,
        flags: 0x0008,
        text: "Undo",
        children: &[],
    },
    RecompMenuItem {
        id: ID_EDIT_REDO,
        flags: 0x0008,
        text: "Redo",
        children: &[],
    },
    RecompMenuItem {
        id: ID_RIBBON_QAT_BELOW,
        flags: 0x0000,
        text: "Show below the Ribbon",
        children: &[],
    },
    RecompMenuItem {
        id: ID_RIBBON_MINIMIZE,
        flags: 0x0000,
        text: "Minimize the Ribbon",
        children: &[],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDM_PAINT_MENU, MENU_PAINT_APP),
    (IDM_CANVAS_CONTEXT, MENU_CANVAS_CONTEXT),
    (IDM_QAT_MENU, MENU_QAT_CUSTOMIZE),
];

// Authentic Windows 7 Paint keyboard accelerators (FVIRTKEY=0x01, FCONTROL=0x08, FSHIFT=0x04).
pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel { virt: 0x09, key: b'N' as u16, cmd: ID_FILE_NEW as u16 },
    RecompAccel { virt: 0x09, key: b'O' as u16, cmd: ID_FILE_OPEN as u16 },
    RecompAccel { virt: 0x09, key: b'S' as u16, cmd: ID_FILE_SAVE as u16 },
    RecompAccel { virt: 0x09, key: b'P' as u16, cmd: ID_FILE_PRINT as u16 },
    RecompAccel { virt: 0x09, key: b'Z' as u16, cmd: ID_EDIT_UNDO as u16 },
    RecompAccel { virt: 0x09, key: b'Y' as u16, cmd: ID_EDIT_REDO as u16 },
    RecompAccel { virt: 0x09, key: b'X' as u16, cmd: ID_EDIT_CUT as u16 },
    RecompAccel { virt: 0x09, key: b'C' as u16, cmd: ID_EDIT_COPY as u16 },
    RecompAccel { virt: 0x09, key: b'V' as u16, cmd: ID_EDIT_PASTE as u16 },
    RecompAccel { virt: 0x09, key: b'A' as u16, cmd: ID_EDIT_SELECT_ALL as u16 },
    RecompAccel { virt: 0x09, key: b'W' as u16, cmd: ID_IMAGE_RESIZE_SKEW as u16 },
    RecompAccel { virt: 0x09, key: b'E' as u16, cmd: ID_IMAGE_PROPERTIES as u16 },
    RecompAccel { virt: 0x09, key: b'R' as u16, cmd: ID_VIEW_RULERS as u16 },
    RecompAccel { virt: 0x09, key: b'G' as u16, cmd: ID_VIEW_GRIDLINES as u16 },
    RecompAccel { virt: 0x09, key: 0x00BB, cmd: ID_VIEW_ZOOM_IN as u16 }, // Ctrl+=
    RecompAccel { virt: 0x09, key: 0x00BD, cmd: ID_VIEW_ZOOM_OUT as u16 }, // Ctrl+-
    RecompAccel { virt: 0x01, key: 0x007A, cmd: ID_VIEW_FULLSCREEN as u16 }, // F11
    RecompAccel { virt: 0x01, key: 0x0070, cmd: ID_HELP_TOPICS as u16 }, // F1
    RecompAccel { virt: 0x09, key: 0x0070, cmd: ID_RIBBON_MINIMIZE as u16 }, // Ctrl+F1
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RibbonTab {
    Home,
    View,
    Text,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaintTool {
    SelectRect,
    SelectFreeform,
    Pencil,
    FillWithColor,
    Text,
    Eraser,
    ColorPicker,
    Magnifier,
    Brush,
    Shape,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrushKind {
    Brush,
    Calligraphy1,
    Calligraphy2,
    Airbrush,
    Oil,
    Crayon,
    Marker,
    NaturalPencil,
    Watercolor,
}

impl BrushKind {
    pub const ALL: [BrushKind; 9] = [
        Self::Brush,
        Self::Calligraphy1,
        Self::Calligraphy2,
        Self::Airbrush,
        Self::Oil,
        Self::Crayon,
        Self::Marker,
        Self::NaturalPencil,
        Self::Watercolor,
    ];

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Brush => "Brush",
            Self::Calligraphy1 => "Calligraphy brush 1",
            Self::Calligraphy2 => "Calligraphy brush 2",
            Self::Airbrush => "Airbrush",
            Self::Oil => "Oil brush",
            Self::Crayon => "Crayon",
            Self::Marker => "Marker",
            Self::NaturalPencil => "Natural pencil",
            Self::Watercolor => "Watercolor brush",
        }
    }

    pub const fn command_id(self) -> u32 {
        match self {
            Self::Brush => ID_BRUSH_STANDARD,
            Self::Calligraphy1 => ID_BRUSH_CALLIGRAPHY_1,
            Self::Calligraphy2 => ID_BRUSH_CALLIGRAPHY_2,
            Self::Airbrush => ID_BRUSH_AIRBRUSH,
            Self::Oil => ID_BRUSH_OIL,
            Self::Crayon => ID_BRUSH_CRAYON,
            Self::Marker => ID_BRUSH_MARKER,
            Self::NaturalPencil => ID_BRUSH_NATURAL_PENCIL,
            Self::Watercolor => ID_BRUSH_WATERCOLOR,
        }
    }

    pub const fn radius_multiplier(self) -> u32 {
        match self {
            Self::Brush => 1,
            Self::Calligraphy1 | Self::Calligraphy2 => 2,
            Self::Airbrush => 3,
            Self::Oil | Self::Watercolor => 2,
            Self::Crayon | Self::Marker => 2,
            Self::NaturalPencil => 1,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeKind {
    Line,
    Curve,
    Oval,
    Rectangle,
    RoundedRectangle,
    Polygon,
    Triangle,
    RightTriangle,
    Diamond,
    Pentagon,
    Hexagon,
    RightArrow,
    LeftArrow,
    UpArrow,
    DownArrow,
    FourPointStar,
    FivePointStar,
    SixPointStar,
    RoundedRectCallout,
    OvalCallout,
    CloudCallout,
    Heart,
    Lightning,
}

impl ShapeKind {
    pub const ALL: [ShapeKind; 23] = [
        Self::Line,
        Self::Curve,
        Self::Oval,
        Self::Rectangle,
        Self::RoundedRectangle,
        Self::Polygon,
        Self::Triangle,
        Self::RightTriangle,
        Self::Diamond,
        Self::Pentagon,
        Self::Hexagon,
        Self::RightArrow,
        Self::LeftArrow,
        Self::UpArrow,
        Self::DownArrow,
        Self::FourPointStar,
        Self::FivePointStar,
        Self::SixPointStar,
        Self::RoundedRectCallout,
        Self::OvalCallout,
        Self::CloudCallout,
        Self::Heart,
        Self::Lightning,
    ];

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Line => "Line",
            Self::Curve => "Curve",
            Self::Oval => "Oval",
            Self::Rectangle => "Rectangle",
            Self::RoundedRectangle => "Rounded rectangle",
            Self::Polygon => "Polygon",
            Self::Triangle => "Triangle",
            Self::RightTriangle => "Right triangle",
            Self::Diamond => "Diamond",
            Self::Pentagon => "Pentagon",
            Self::Hexagon => "Hexagon",
            Self::RightArrow => "Right arrow",
            Self::LeftArrow => "Left arrow",
            Self::UpArrow => "Up arrow",
            Self::DownArrow => "Down arrow",
            Self::FourPointStar => "Four-point star",
            Self::FivePointStar => "Five-point star",
            Self::SixPointStar => "Six-point star",
            Self::RoundedRectCallout => "Rounded rectangular callout",
            Self::OvalCallout => "Oval callout",
            Self::CloudCallout => "Cloud callout",
            Self::Heart => "Heart",
            Self::Lightning => "Lightning",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeMedium {
    None,
    SolidColor,
    Crayon,
    Marker,
    Oil,
    NaturalPencil,
    Watercolor,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ColorSlot {
    Color1,
    Color2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeasureUnit {
    Inches,
    Centimeters,
    Pixels,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImageSaveFormat {
    Png,
    Jpeg,
    Bmp,
    Gif,
}

impl ImageSaveFormat {
    pub const fn extension(self) -> &'static str {
        match self {
            Self::Png => ".png",
            Self::Jpeg => ".jpg",
            Self::Bmp => ".bmp",
            Self::Gif => ".gif",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WallpaperStyle {
    Fill,
    Tile,
    Center,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PageSetupState {
    pub landscape: bool,
    pub margin_left_hundredths: u32,
    pub margin_right_hundredths: u32,
    pub margin_top_hundredths: u32,
    pub margin_bottom_hundredths: u32,
    pub center_horizontal: bool,
    pub center_vertical: bool,
    pub fit_to_page: bool,
    pub scale_percent: u32,
    pub fit_width_pages: u32,
    pub fit_height_pages: u32,
}

impl Default for PageSetupState {
    fn default() -> Self {
        Self {
            landscape: false,
            margin_left_hundredths: 75,
            margin_right_hundredths: 75,
            margin_top_hundredths: 75,
            margin_bottom_hundredths: 75,
            center_horizontal: false,
            center_vertical: false,
            fit_to_page: false,
            scale_percent: 100,
            fit_width_pages: 1,
            fit_height_pages: 1,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextToolState {
    pub font_size: u16,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strikethrough: bool,
    pub opaque_background: bool,
}

impl Default for TextToolState {
    fn default() -> Self {
        Self {
            font_size: 11,
            bold: false,
            italic: false,
            underline: false,
            strikethrough: false,
            opaque_background: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveTextBox {
    pub rect: PxRect,
    pub text: String,
    pub right_button: bool,
}

#[derive(Clone, Debug)]
struct CanvasSnapshot {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

/// Interactive hit-tested UI region in the Windows 7 Paint window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitRegion {
    QatSave,
    QatUndo,
    QatRedo,
    PaintButton,
    PaintMenuItem(u32),
    TabHome,
    TabView,
    TabText,
    RibbonMinimize,
    HomePaste,
    HomeCut,
    HomeCopy,
    HomeSelect,
    HomeCrop,
    HomeResize,
    HomeRotate,
    Tool(PaintTool),
    BrushesButton,
    BrushGalleryItem(BrushKind),
    ShapeGalleryItem(ShapeKind),
    SizeButton,
    Color1Button,
    Color2Button,
    PaletteSwatch(usize),
    EditColorsButton,
    ViewZoomIn,
    ViewZoomOut,
    ViewZoom100,
    ViewRulers,
    ViewGridlines,
    ViewStatusBar,
    ViewFullScreen,
    ViewThumbnail,
    StatusZoomOut,
    StatusZoomSlider,
    StatusZoomIn,
    Canvas { cx: i32, cy: i32 },
    DialogControl(u32),
}

/// Computed pixel rectangles for the Windows 7 Scenic Ribbon Paint layout.
#[derive(Clone, Debug)]
pub struct Win7PaintLayout {
    pub window_w: i32,
    pub window_h: i32,
    pub title_bar: PxRect,
    pub qat_save: PxRect,
    pub qat_undo: PxRect,
    pub qat_redo: PxRect,
    pub tab_strip: PxRect,
    pub paint_button: PxRect,
    pub tab_home: PxRect,
    pub tab_view: PxRect,
    pub tab_text: Option<PxRect>,
    pub ribbon_minimize: PxRect,
    pub ribbon_body: PxRect,
    pub workspace: PxRect,
    pub canvas_viewport: PxRect,
    pub status_bar: PxRect,
    pub status_zoom_out: PxRect,
    pub status_zoom_slider: PxRect,
    pub status_zoom_in: PxRect,
    pub paint_menu_panel: PxRect,
    pub paint_menu_items: Vec<(u32, &'static str, PxRect)>,
    pub brush_gallery_panel: PxRect,
    pub brush_gallery_items: Vec<(BrushKind, PxRect)>,
    // Home tab controls
    pub home_paste: PxRect,
    pub home_cut: PxRect,
    pub home_copy: PxRect,
    pub home_select: PxRect,
    pub home_crop: PxRect,
    pub home_resize: PxRect,
    pub home_rotate: PxRect,
    pub tool_buttons: [(PaintTool, PxRect); 6],
    pub brushes_button: PxRect,
    pub shape_cells: Vec<(ShapeKind, PxRect)>,
    pub size_button: PxRect,
    pub color1_button: PxRect,
    pub color2_button: PxRect,
    pub palette_swatches: Vec<(usize, PxRect)>,
    pub edit_colors_button: PxRect,
    // View tab controls
    pub view_zoom_in: PxRect,
    pub view_zoom_out: PxRect,
    pub view_zoom_100: PxRect,
    pub view_rulers: PxRect,
    pub view_gridlines: PxRect,
    pub view_statusbar: PxRect,
    pub view_fullscreen: PxRect,
    pub view_thumbnail: PxRect,
}

/// Complete interactive Windows 7 Aero Scenic Ribbon Paint state machine.
#[derive(Clone, Debug)]
pub struct Win7PaintRecomp {
    pub document_name: String,
    pub dirty: bool,
    pub closed: bool,
    pub active_tab: RibbonTab,
    pub ribbon_minimized: bool,
    pub qat_below_ribbon: bool,
    pub paint_menu_open: bool,
    pub brush_gallery_open: bool,

    pub active_tool: PaintTool,
    pub active_brush: BrushKind,
    pub active_shape: ShapeKind,
    pub shape_outline: ShapeMedium,
    pub shape_fill: ShapeMedium,
    pub stroke_width_px: u32,

    pub active_color_slot: ColorSlot,
    pub color1: [u8; 4],
    pub color2: [u8; 4],
    pub palette: [[u8; 4]; 30],
    pub next_custom_color_slot: usize,

    pub zoom_tenths: u32,
    pub show_rulers: bool,
    pub show_gridlines: bool,
    pub show_status_bar: bool,
    pub full_screen: bool,
    pub show_thumbnail: bool,
    pub transparent_selection: bool,

    pub units: MeasureUnit,
    pub black_and_white: bool,
    pub page_setup: PageSetupState,
    pub text_state: TextToolState,
    pub last_save_format: ImageSaveFormat,
    pub last_wallpaper_style: Option<WallpaperStyle>,
    pub recent_pictures: Vec<String>,

    pub canvas_width: u32,
    pub canvas_height: u32,
    pub canvas_rgba: Vec<u8>,
    pub cursor_canvas_pos: Option<(i32, i32)>,
    pub selection_rect: Option<PxRect>,
    pub clipboard_rgba: Option<(u32, u32, Vec<u8>)>,

    undo_stack: Vec<CanvasSnapshot>,
    redo_stack: Vec<CanvasSnapshot>,
    drag_start: Option<(i32, i32)>,
    drag_last: Option<(i32, i32)>,
    drag_base: Option<CanvasSnapshot>,
    drag_right_button: bool,
    active_text: Option<ActiveTextBox>,
    previous_tool: PaintTool,
    active_dialog: Option<RecompDialogTree>,
    next_hwnd: u32,
    pub help_invoked_count: u32,
    pub print_invoked_count: u32,
}

impl Default for Win7PaintRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win7PaintRecomp {
    pub fn new() -> Self {
        let mut palette = [[0xFF, 0xFF, 0xFF, 0xFF]; 30];
        palette[..20].copy_from_slice(&WIN7_DEFAULT_PALETTE);
        let w = DEFAULT_CANVAS_WIDTH;
        let h = DEFAULT_CANVAS_HEIGHT;
        let canvas_rgba = vec![0xFF; (w as usize) * (h as usize) * 4];
        Self {
            document_name: "Untitled".to_string(),
            dirty: false,
            closed: false,
            active_tab: RibbonTab::Home,
            ribbon_minimized: false,
            qat_below_ribbon: false,
            paint_menu_open: false,
            brush_gallery_open: false,
            active_tool: PaintTool::Brush,
            active_brush: BrushKind::Brush,
            active_shape: ShapeKind::Rectangle,
            shape_outline: ShapeMedium::SolidColor,
            shape_fill: ShapeMedium::None,
            stroke_width_px: 3,
            active_color_slot: ColorSlot::Color1,
            color1: WIN7_DEFAULT_PALETTE[0], // Black
            color2: WIN7_DEFAULT_PALETTE[10], // White
            palette,
            next_custom_color_slot: 20,
            zoom_tenths: 1000, // 100%
            show_rulers: false,
            show_gridlines: false,
            show_status_bar: true,
            full_screen: false,
            show_thumbnail: false,
            transparent_selection: false,
            units: MeasureUnit::Pixels,
            black_and_white: false,
            page_setup: PageSetupState::default(),
            text_state: TextToolState::default(),
            last_save_format: ImageSaveFormat::Png,
            last_wallpaper_style: None,
            recent_pictures: Vec::new(),
            canvas_width: w,
            canvas_height: h,
            canvas_rgba,
            cursor_canvas_pos: None,
            selection_rect: None,
            clipboard_rgba: None,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            drag_start: None,
            drag_last: None,
            drag_base: None,
            drag_right_button: false,
            active_text: None,
            previous_tool: PaintTool::Brush,
            active_dialog: None,
            next_hwnd: 0x0007_0000,
            help_invoked_count: 0,
            print_invoked_count: 0,
        }
    }

    pub fn window_title(&self) -> String {
        format!("{} - Paint", self.document_name)
    }

    pub fn zoom_percent_label(&self) -> String {
        if self.zoom_tenths % 10 == 0 {
            format!("{}%", self.zoom_tenths / 10)
        } else {
            format!("{}.{}%", self.zoom_tenths / 10, self.zoom_tenths % 10)
        }
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_TABLE
            .iter()
            .find(|a| a.virt == virt && a.key == key)
            .map(|a| a.cmd)
    }

    /// Translates and dispatches a keyboard accelerator (such as Ctrl+Z / Ctrl+Y / Ctrl+C / Ctrl+V).
    pub fn handle_accelerator(&mut self, virt: u16, key: u16) -> bool {
        if let Some(cmd) = self.translate_accelerator(virt, key) {
            return self.wm_command(cmd as u32);
        }
        false
    }

    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.next_hwnd;
        self.next_hwnd += (spec.controls.len() as u32) + 8;
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::SEGOE_UI_9);
        match res_id {
            IDD_RESIZE_SKEW => {
                set_checked(&mut tree, IDC_RS_BY_PERCENT, true);
                set_checked(&mut tree, IDC_RS_BY_PIXELS, false);
                set_checked(&mut tree, IDC_RS_ASPECT, true);
                tree.set_dlg_item_text(IDC_RS_RESIZE_H, "100");
                tree.set_dlg_item_text(IDC_RS_RESIZE_V, "100");
                tree.set_dlg_item_text(IDC_RS_SKEW_H, "0");
                tree.set_dlg_item_text(IDC_RS_SKEW_V, "0");
            }
            IDD_IMAGE_PROPERTIES => {
                tree.set_dlg_item_text(IDC_PROP_WIDTH, self.canvas_width.to_string());
                tree.set_dlg_item_text(IDC_PROP_HEIGHT, self.canvas_height.to_string());
                set_checked(&mut tree, IDC_PROP_UNIT_INCHES, self.units == MeasureUnit::Inches);
                set_checked(&mut tree, IDC_PROP_UNIT_CM, self.units == MeasureUnit::Centimeters);
                set_checked(&mut tree, IDC_PROP_UNIT_PIXELS, self.units == MeasureUnit::Pixels);
                set_checked(&mut tree, IDC_PROP_COLOR_BW, self.black_and_white);
                set_checked(&mut tree, IDC_PROP_COLOR_FULL, !self.black_and_white);
            }
            IDD_PAGE_SETUP => {
                set_checked(&mut tree, IDC_PS_PORTRAIT, !self.page_setup.landscape);
                set_checked(&mut tree, IDC_PS_LANDSCAPE, self.page_setup.landscape);
                set_checked(&mut tree, IDC_PS_CENTER_H, self.page_setup.center_horizontal);
                set_checked(&mut tree, IDC_PS_CENTER_V, self.page_setup.center_vertical);
                set_checked(&mut tree, IDC_PS_SCALE_PCT_RADIO, !self.page_setup.fit_to_page);
                set_checked(&mut tree, IDC_PS_FIT_RADIO, self.page_setup.fit_to_page);
                tree.set_dlg_item_text(IDC_PS_SCALE_PCT, self.page_setup.scale_percent.to_string());
                tree.set_dlg_item_text(IDC_PS_FIT_W, self.page_setup.fit_width_pages.to_string());
                tree.set_dlg_item_text(IDC_PS_FIT_H, self.page_setup.fit_height_pages.to_string());
            }
            IDD_EDIT_COLORS => {
                let col = self.active_color();
                tree.set_dlg_item_text(IDC_EC_RED, col[0].to_string());
                tree.set_dlg_item_text(IDC_EC_GREEN, col[1].to_string());
                tree.set_dlg_item_text(IDC_EC_BLUE, col[2].to_string());
            }
            _ => {}
        }
        self.paint_menu_open = false;
        self.brush_gallery_open = false;
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn dlg_command(&mut self, control_id: u32) -> Option<i32> {
        let dialog_id = self.active_dialog.as_ref()?.dialog_res_id;
        if control_id == IDCANCEL {
            self.active_dialog = None;
            return Some(IDCANCEL as i32);
        }
        match dialog_id {
            IDD_RESIZE_SKEW => {
                if let Some(tree) = self.active_dialog.as_mut() {
                    match control_id {
                        IDC_RS_BY_PERCENT => {
                            set_checked(tree, IDC_RS_BY_PERCENT, true);
                            set_checked(tree, IDC_RS_BY_PIXELS, false);
                            tree.set_dlg_item_text(IDC_RS_RESIZE_H, "100");
                            tree.set_dlg_item_text(IDC_RS_RESIZE_V, "100");
                            return None;
                        }
                        IDC_RS_BY_PIXELS => {
                            set_checked(tree, IDC_RS_BY_PERCENT, false);
                            set_checked(tree, IDC_RS_BY_PIXELS, true);
                            tree.set_dlg_item_text(IDC_RS_RESIZE_H, self.canvas_width.to_string());
                            tree.set_dlg_item_text(IDC_RS_RESIZE_V, self.canvas_height.to_string());
                            return None;
                        }
                        IDC_RS_ASPECT => {
                            toggle_checked(tree, IDC_RS_ASPECT);
                            return None;
                        }
                        IDOK => {
                            let by_pixels = is_checked(tree, IDC_RS_BY_PIXELS);
                            let h_val = tree
                                .get_dlg_item_text(IDC_RS_RESIZE_H)
                                .and_then(|s| s.trim().parse::<u32>().ok())
                                .unwrap_or(if by_pixels { self.canvas_width } else { 100 });
                            let v_val = tree
                                .get_dlg_item_text(IDC_RS_RESIZE_V)
                                .and_then(|s| s.trim().parse::<u32>().ok())
                                .unwrap_or(if by_pixels { self.canvas_height } else { 100 });
                            let (new_w, new_h) = if by_pixels {
                                (h_val.clamp(1, MAX_CANVAS_DIM), v_val.clamp(1, MAX_CANVAS_DIM))
                            } else {
                                let nw = ((self.canvas_width as u64 * h_val.clamp(1, 500) as u64)
                                    / 100)
                                    .clamp(1, MAX_CANVAS_DIM as u64)
                                    as u32;
                                let nh = ((self.canvas_height as u64 * v_val.clamp(1, 500) as u64)
                                    / 100)
                                    .clamp(1, MAX_CANVAS_DIM as u64)
                                    as u32;
                                (nw, nh)
                            };
                            self.active_dialog = None;
                            self.resize_canvas_scaled(new_w, new_h);
                            return Some(IDOK as i32);
                        }
                        _ => return None,
                    }
                }
            }
            IDD_IMAGE_PROPERTIES => {
                if let Some(tree) = self.active_dialog.as_mut() {
                    match control_id {
                        IDC_PROP_UNIT_INCHES => {
                            set_checked(tree, IDC_PROP_UNIT_INCHES, true);
                            set_checked(tree, IDC_PROP_UNIT_CM, false);
                            set_checked(tree, IDC_PROP_UNIT_PIXELS, false);
                            return None;
                        }
                        IDC_PROP_UNIT_CM => {
                            set_checked(tree, IDC_PROP_UNIT_INCHES, false);
                            set_checked(tree, IDC_PROP_UNIT_CM, true);
                            set_checked(tree, IDC_PROP_UNIT_PIXELS, false);
                            return None;
                        }
                        IDC_PROP_UNIT_PIXELS => {
                            set_checked(tree, IDC_PROP_UNIT_INCHES, false);
                            set_checked(tree, IDC_PROP_UNIT_CM, false);
                            set_checked(tree, IDC_PROP_UNIT_PIXELS, true);
                            return None;
                        }
                        IDC_PROP_COLOR_BW => {
                            set_checked(tree, IDC_PROP_COLOR_BW, true);
                            set_checked(tree, IDC_PROP_COLOR_FULL, false);
                            return None;
                        }
                        IDC_PROP_COLOR_FULL => {
                            set_checked(tree, IDC_PROP_COLOR_BW, false);
                            set_checked(tree, IDC_PROP_COLOR_FULL, true);
                            return None;
                        }
                        IDC_PROP_DEFAULT => {
                            tree.set_dlg_item_text(IDC_PROP_WIDTH, DEFAULT_CANVAS_WIDTH.to_string());
                            tree.set_dlg_item_text(
                                IDC_PROP_HEIGHT,
                                DEFAULT_CANVAS_HEIGHT.to_string(),
                            );
                            return None;
                        }
                        IDOK => {
                            let new_w = tree
                                .get_dlg_item_text(IDC_PROP_WIDTH)
                                .and_then(|s| s.trim().parse::<u32>().ok())
                                .unwrap_or(self.canvas_width)
                                .clamp(1, MAX_CANVAS_DIM);
                            let new_h = tree
                                .get_dlg_item_text(IDC_PROP_HEIGHT)
                                .and_then(|s| s.trim().parse::<u32>().ok())
                                .unwrap_or(self.canvas_height)
                                .clamp(1, MAX_CANVAS_DIM);
                            self.units = if is_checked(tree, IDC_PROP_UNIT_INCHES) {
                                MeasureUnit::Inches
                            } else if is_checked(tree, IDC_PROP_UNIT_CM) {
                                MeasureUnit::Centimeters
                            } else {
                                MeasureUnit::Pixels
                            };
                            self.black_and_white = is_checked(tree, IDC_PROP_COLOR_BW);
                            self.active_dialog = None;
                            if new_w != self.canvas_width || new_h != self.canvas_height {
                                self.resize_canvas_crop_or_pad(new_w, new_h);
                            }
                            return Some(IDOK as i32);
                        }
                        _ => return None,
                    }
                }
            }
            IDD_PAGE_SETUP => {
                if let Some(tree) = self.active_dialog.as_mut() {
                    match control_id {
                        IDC_PS_PORTRAIT => {
                            set_checked(tree, IDC_PS_PORTRAIT, true);
                            set_checked(tree, IDC_PS_LANDSCAPE, false);
                            return None;
                        }
                        IDC_PS_LANDSCAPE => {
                            set_checked(tree, IDC_PS_PORTRAIT, false);
                            set_checked(tree, IDC_PS_LANDSCAPE, true);
                            return None;
                        }
                        IDC_PS_CENTER_H => {
                            toggle_checked(tree, IDC_PS_CENTER_H);
                            return None;
                        }
                        IDC_PS_CENTER_V => {
                            toggle_checked(tree, IDC_PS_CENTER_V);
                            return None;
                        }
                        IDC_PS_SCALE_PCT_RADIO => {
                            set_checked(tree, IDC_PS_SCALE_PCT_RADIO, true);
                            set_checked(tree, IDC_PS_FIT_RADIO, false);
                            return None;
                        }
                        IDC_PS_FIT_RADIO => {
                            set_checked(tree, IDC_PS_SCALE_PCT_RADIO, false);
                            set_checked(tree, IDC_PS_FIT_RADIO, true);
                            return None;
                        }
                        IDOK => {
                            self.page_setup.landscape = is_checked(tree, IDC_PS_LANDSCAPE);
                            self.page_setup.center_horizontal = is_checked(tree, IDC_PS_CENTER_H);
                            self.page_setup.center_vertical = is_checked(tree, IDC_PS_CENTER_V);
                            self.page_setup.fit_to_page = is_checked(tree, IDC_PS_FIT_RADIO);
                            if let Some(pct) = tree
                                .get_dlg_item_text(IDC_PS_SCALE_PCT)
                                .and_then(|s| s.trim().parse::<u32>().ok())
                            {
                                self.page_setup.scale_percent = pct.clamp(10, 400);
                            }
                            self.active_dialog = None;
                            return Some(IDOK as i32);
                        }
                        _ => return None,
                    }
                }
            }
            IDD_EDIT_COLORS => {
                if let Some(tree) = self.active_dialog.as_ref() {
                    let r = tree
                        .get_dlg_item_text(IDC_EC_RED)
                        .and_then(|s| s.trim().parse::<u8>().ok())
                        .unwrap_or(0);
                    let g = tree
                        .get_dlg_item_text(IDC_EC_GREEN)
                        .and_then(|s| s.trim().parse::<u8>().ok())
                        .unwrap_or(0);
                    let b = tree
                        .get_dlg_item_text(IDC_EC_BLUE)
                        .and_then(|s| s.trim().parse::<u8>().ok())
                        .unwrap_or(0);
                    let chosen = [r, g, b, 0xFF];
                    match control_id {
                        IDC_EC_ADD_CUSTOM => {
                            let slot = self.next_custom_color_slot;
                            self.palette[slot] = chosen;
                            self.next_custom_color_slot = 20 + ((slot - 20 + 1) % 10);
                            return None;
                        }
                        IDOK => {
                            self.set_active_color(chosen);
                            let slot = self.next_custom_color_slot;
                            self.palette[slot] = chosen;
                            self.next_custom_color_slot = 20 + ((slot - 20 + 1) % 10);
                            self.active_dialog = None;
                            return Some(IDOK as i32);
                        }
                        _ => return None,
                    }
                }
            }
            IDD_ABOUT_PAINT => {
                if control_id == IDOK {
                    self.active_dialog = None;
                    return Some(IDOK as i32);
                }
            }
            _ => {}
        }
        None
    }

    pub fn active_color(&self) -> [u8; 4] {
        match self.active_color_slot {
            ColorSlot::Color1 => self.color1,
            ColorSlot::Color2 => self.color2,
        }
    }

    pub fn set_active_color(&mut self, color: [u8; 4]) {
        match self.active_color_slot {
            ColorSlot::Color1 => self.color1 = color,
            ColorSlot::Color2 => self.color2 = color,
        }
    }

    pub fn select_palette_swatch(&mut self, index: usize) -> bool {
        if index >= self.palette.len() {
            return false;
        }
        let c = self.palette[index];
        self.set_active_color(c);
        true
    }

    pub fn select_tool(&mut self, tool: PaintTool) {
        if self.active_tool == PaintTool::Text && tool != PaintTool::Text {
            let _ = self.commit_text();
        }
        if self.active_tool != PaintTool::ColorPicker && self.active_tool != tool {
            self.previous_tool = self.active_tool;
        }
        self.active_tool = tool;
        self.brush_gallery_open = false;
        if tool == PaintTool::Text {
            self.active_tab = RibbonTab::Text;
        } else if self.active_tab == RibbonTab::Text {
            self.active_tab = RibbonTab::Home;
        }
    }

    pub fn select_brush(&mut self, brush: BrushKind) {
        if self.active_tool == PaintTool::Text {
            let _ = self.commit_text();
        }
        self.active_brush = brush;
        self.active_tool = PaintTool::Brush;
        self.previous_tool = PaintTool::Brush;
        self.brush_gallery_open = false;
        if self.active_tab == RibbonTab::Text {
            self.active_tab = RibbonTab::Home;
        }
    }

    pub fn select_shape(&mut self, shape: ShapeKind) {
        if self.active_tool == PaintTool::Text {
            let _ = self.commit_text();
        }
        self.active_shape = shape;
        self.active_tool = PaintTool::Shape;
        self.previous_tool = PaintTool::Shape;
        self.brush_gallery_open = false;
        if self.active_tab == RibbonTab::Text {
            self.active_tab = RibbonTab::Home;
        }
    }

    /// Sets the stroke width in pixels (clamped to 1..=32).
    pub fn set_stroke_width(&mut self, px: u32) -> u32 {
        self.stroke_width_px = px.clamp(1, 32);
        self.stroke_width_px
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

    /// Commits the active text box onto the canvas and pushes an undo snapshot.
    pub fn commit_text(&mut self) -> bool {
        let Some(tb) = self.active_text.take() else {
            return false;
        };
        if tb.text.is_empty() {
            return false;
        }
        self.draw_text_at(tb.rect.x, tb.rect.y, &tb.text, tb.right_button)
    }

    /// Cancels an active drag preview (restoring pre-drag pixels) or uncommitted text box.
    pub fn cancel_interaction(&mut self) -> bool {
        let mut cancelled = false;
        if let Some(base) = self.drag_base.take() {
            self.canvas_width = base.width;
            self.canvas_height = base.height;
            self.canvas_rgba = base.rgba;
            cancelled = true;
        }
        if self.drag_start.take().is_some() {
            cancelled = true;
        }
        self.drag_last = None;
        if self.active_text.take().is_some() {
            cancelled = true;
        }
        cancelled
    }

    /// Maps the current zoom level to a normalized `[0.0, 1.0]` slider position with
    /// 100% centered at `0.5` (authentic Windows 7 Scenic Ribbon zoom slider curve).
    pub fn zoom_slider_normalized(&self) -> f32 {
        let z = self.zoom_tenths.clamp(125, 8000) as f32;
        if z <= 1000.0 {
            ((z - 125.0) / (1000.0 - 125.0)) * 0.5
        } else {
            0.5 + ((z - 1000.0) / (8000.0 - 1000.0)) * 0.5
        }
    }

    /// Sets zoom from a normalized `[0.0, 1.0]` slider position, snapping near `0.5` to 100%.
    pub fn set_zoom_from_slider(&mut self, norm: f32) {
        let t = norm.clamp(0.0, 1.0);
        if (t - 0.5).abs() <= 0.03 {
            self.zoom_tenths = 1000;
            return;
        }
        let target = if t < 0.5 {
            125.0 + (t / 0.5) * (1000.0 - 125.0)
        } else {
            1000.0 + ((t - 0.5) / 0.5) * (8000.0 - 1000.0)
        };
        // Snap to nearest authentic Win7 Paint zoom stop.
        let mut best = ZOOM_STOPS_TENTHS[0];
        let mut best_dist = f32::MAX;
        for &stop in &ZOOM_STOPS_TENTHS {
            let d = (stop as f32 - target).abs();
            if d < best_dist {
                best_dist = d;
                best = stop;
            }
        }
        self.zoom_tenths = best;
    }

    pub fn zoom_in(&mut self) -> bool {
        if let Some(&next) = ZOOM_STOPS_TENTHS.iter().find(|&&s| s > self.zoom_tenths) {
            self.zoom_tenths = next;
            return true;
        }
        false
    }

    pub fn zoom_out(&mut self) -> bool {
        if let Some(&prev) = ZOOM_STOPS_TENTHS
            .iter()
            .rev()
            .find(|&&s| s < self.zoom_tenths)
        {
            self.zoom_tenths = prev;
            if self.zoom_tenths <= 1000 {
                self.show_thumbnail = false;
            }
            return true;
        }
        false
    }

    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            ID_RIBBON_PAINT_MENU => {
                self.paint_menu_open = !self.paint_menu_open;
                self.brush_gallery_open = false;
                true
            }
            ID_RIBBON_MINIMIZE => {
                self.ribbon_minimized = !self.ribbon_minimized;
                self.paint_menu_open = false;
                true
            }
            ID_RIBBON_QAT_BELOW => {
                self.qat_below_ribbon = !self.qat_below_ribbon;
                true
            }
            ID_TAB_HOME => {
                self.active_tab = RibbonTab::Home;
                self.paint_menu_open = false;
                true
            }
            ID_TAB_VIEW => {
                self.active_tab = RibbonTab::View;
                self.paint_menu_open = false;
                self.brush_gallery_open = false;
                true
            }
            ID_TAB_TEXT => {
                self.active_tool = PaintTool::Text;
                self.active_tab = RibbonTab::Text;
                self.paint_menu_open = false;
                true
            }
            ID_FILE_NEW => {
                self.paint_menu_open = false;
                self.push_undo();
                self.document_name = "Untitled".to_string();
                self.canvas_width = DEFAULT_CANVAS_WIDTH;
                self.canvas_height = DEFAULT_CANVAS_HEIGHT;
                self.canvas_rgba =
                    vec![0xFF; (self.canvas_width as usize) * (self.canvas_height as usize) * 4];
                self.selection_rect = None;
                self.dirty = false;
                true
            }
            ID_FILE_OPEN => {
                self.paint_menu_open = false;
                if let Some(first) = self.recent_pictures.first().cloned() {
                    let name = first.rsplit('\\').next().unwrap_or("Untitled.png");
                    self.document_name = name.to_string();
                }
                self.dirty = false;
                true
            }
            ID_FILE_SAVE => {
                self.paint_menu_open = false;
                self.dirty = false;
                if self.document_name == "Untitled" {
                    self.document_name = format!("Untitled{}", self.last_save_format.extension());
                }
                let saved_path = format!("C:\\Users\\User\\Pictures\\{}", self.document_name);
                self.recent_pictures.retain(|p| p != &saved_path);
                self.recent_pictures.insert(0, saved_path);
                self.recent_pictures.truncate(8);
                true
            }
            ID_FILE_SAVE_AS | ID_FILE_SAVE_OTHER => {
                self.paint_menu_open = false;
                self.dirty = false;
                true
            }
            ID_FILE_SAVE_PNG => {
                self.last_save_format = ImageSaveFormat::Png;
                self.document_name = "Untitled.png".to_string();
                self.dirty = false;
                self.paint_menu_open = false;
                let saved_path = format!("C:\\Users\\User\\Pictures\\{}", self.document_name);
                self.recent_pictures.retain(|p| p != &saved_path);
                self.recent_pictures.insert(0, saved_path);
                self.recent_pictures.truncate(8);
                true
            }
            ID_FILE_SAVE_JPG => {
                self.last_save_format = ImageSaveFormat::Jpeg;
                self.document_name = "Untitled.jpg".to_string();
                self.dirty = false;
                self.paint_menu_open = false;
                let saved_path = format!("C:\\Users\\User\\Pictures\\{}", self.document_name);
                self.recent_pictures.retain(|p| p != &saved_path);
                self.recent_pictures.insert(0, saved_path);
                self.recent_pictures.truncate(8);
                true
            }
            ID_FILE_SAVE_BMP => {
                self.last_save_format = ImageSaveFormat::Bmp;
                self.document_name = "Untitled.bmp".to_string();
                self.dirty = false;
                self.paint_menu_open = false;
                true
            }
            ID_FILE_SAVE_GIF => {
                self.last_save_format = ImageSaveFormat::Gif;
                self.document_name = "Untitled.gif".to_string();
                self.dirty = false;
                self.paint_menu_open = false;
                true
            }
            ID_FILE_PRINT | ID_FILE_PRINT_PREVIEW => {
                self.paint_menu_open = false;
                self.print_invoked_count += 1;
                true
            }
            ID_FILE_PAGE_SETUP => {
                self.open_dialog(IDD_PAGE_SETUP).is_some()
            }
            ID_FILE_WALLPAPER_FILL => {
                self.last_wallpaper_style = Some(WallpaperStyle::Fill);
                self.paint_menu_open = false;
                true
            }
            ID_FILE_WALLPAPER_TILE => {
                self.last_wallpaper_style = Some(WallpaperStyle::Tile);
                self.paint_menu_open = false;
                true
            }
            ID_FILE_WALLPAPER_CENTER => {
                self.last_wallpaper_style = Some(WallpaperStyle::Center);
                self.paint_menu_open = false;
                true
            }
            ID_IMAGE_PROPERTIES => self.open_dialog(IDD_IMAGE_PROPERTIES).is_some(),
            ID_IMAGE_RESIZE_SKEW => self.open_dialog(IDD_RESIZE_SKEW).is_some(),
            ID_EDIT_COLORS => self.open_dialog(IDD_EDIT_COLORS).is_some(),
            ID_APP_ABOUT => self.open_dialog(IDD_ABOUT_PAINT).is_some(),
            ID_APP_EXIT => {
                self.paint_menu_open = false;
                self.closed = true;
                true
            }
            ID_HELP_TOPICS => {
                self.help_invoked_count += 1;
                true
            }
            ID_EDIT_UNDO => self.undo(),
            ID_EDIT_REDO => self.redo(),
            ID_EDIT_SELECT_ALL => {
                self.selection_rect = Some(PxRect {
                    x: 0,
                    y: 0,
                    w: self.canvas_width as i32,
                    h: self.canvas_height as i32,
                });
                true
            }
            ID_EDIT_COPY => self.copy_selection(),
            ID_EDIT_CUT => {
                if self.copy_selection() {
                    self.delete_selection();
                    true
                } else {
                    false
                }
            }
            ID_EDIT_PASTE | ID_EDIT_PASTE_FROM => self.paste_clipboard(),
            ID_EDIT_DELETE => self.delete_selection(),
            ID_IMAGE_SELECT_RECT => {
                self.select_tool(PaintTool::SelectRect);
                true
            }
            ID_IMAGE_SELECT_FREEFORM => {
                self.select_tool(PaintTool::SelectFreeform);
                true
            }
            ID_IMAGE_TRANSPARENT_SEL => {
                self.transparent_selection = !self.transparent_selection;
                true
            }
            ID_IMAGE_CROP => self.crop_to_selection(),
            ID_IMAGE_INVERT_COLORS => {
                self.invert_colors();
                true
            }
            ID_IMAGE_ROTATE_90_RIGHT => {
                self.rotate_90_cw();
                true
            }
            ID_IMAGE_ROTATE_90_LEFT => {
                self.rotate_90_ccw();
                true
            }
            ID_IMAGE_ROTATE_180 => {
                self.rotate_180();
                true
            }
            ID_IMAGE_FLIP_VERTICAL => {
                self.flip_vertical();
                true
            }
            ID_IMAGE_FLIP_HORIZONTAL => {
                self.flip_horizontal();
                true
            }
            ID_TOOL_PENCIL => {
                self.select_tool(PaintTool::Pencil);
                true
            }
            ID_TOOL_FILL => {
                self.select_tool(PaintTool::FillWithColor);
                true
            }
            ID_TOOL_TEXT => {
                self.select_tool(PaintTool::Text);
                true
            }
            ID_TOOL_ERASER => {
                self.select_tool(PaintTool::Eraser);
                true
            }
            ID_TOOL_PICKER => {
                self.select_tool(PaintTool::ColorPicker);
                true
            }
            ID_TOOL_MAGNIFIER => {
                self.select_tool(PaintTool::Magnifier);
                true
            }
            ID_TOOL_BRUSH => {
                self.select_tool(PaintTool::Brush);
                true
            }
            ID_TOOL_SHAPE => {
                self.select_tool(PaintTool::Shape);
                true
            }
            ID_BRUSH_STANDARD => {
                self.select_brush(BrushKind::Brush);
                true
            }
            ID_BRUSH_CALLIGRAPHY_1 => {
                self.select_brush(BrushKind::Calligraphy1);
                true
            }
            ID_BRUSH_CALLIGRAPHY_2 => {
                self.select_brush(BrushKind::Calligraphy2);
                true
            }
            ID_BRUSH_AIRBRUSH => {
                self.select_brush(BrushKind::Airbrush);
                true
            }
            ID_BRUSH_OIL => {
                self.select_brush(BrushKind::Oil);
                true
            }
            ID_BRUSH_CRAYON => {
                self.select_brush(BrushKind::Crayon);
                true
            }
            ID_BRUSH_MARKER => {
                self.select_brush(BrushKind::Marker);
                true
            }
            ID_BRUSH_NATURAL_PENCIL => {
                self.select_brush(BrushKind::NaturalPencil);
                true
            }
            ID_BRUSH_WATERCOLOR => {
                self.select_brush(BrushKind::Watercolor);
                true
            }
            ID_SIZE_1PX => {
                self.stroke_width_px = 1;
                true
            }
            ID_SIZE_3PX => {
                self.stroke_width_px = 3;
                true
            }
            ID_SIZE_5PX => {
                self.stroke_width_px = 5;
                true
            }
            ID_SIZE_8PX => {
                self.stroke_width_px = 8;
                true
            }
            ID_COLOR_SLOT_1 => {
                self.active_color_slot = ColorSlot::Color1;
                true
            }
            ID_COLOR_SLOT_2 => {
                self.active_color_slot = ColorSlot::Color2;
                true
            }
            ID_VIEW_ZOOM_IN => self.zoom_in(),
            ID_VIEW_ZOOM_OUT => self.zoom_out(),
            ID_VIEW_ZOOM_100 => {
                self.zoom_tenths = 1000;
                self.show_thumbnail = false;
                true
            }
            ID_VIEW_RULERS => {
                self.show_rulers = !self.show_rulers;
                true
            }
            ID_VIEW_GRIDLINES => {
                self.show_gridlines = !self.show_gridlines;
                true
            }
            ID_VIEW_STATUSBAR => {
                self.show_status_bar = !self.show_status_bar;
                true
            }
            ID_VIEW_FULLSCREEN => {
                self.full_screen = !self.full_screen;
                true
            }
            ID_VIEW_THUMBNAIL => {
                if self.zoom_tenths > 1000 {
                    self.show_thumbnail = !self.show_thumbnail;
                    true
                } else {
                    false
                }
            }
            ID_TEXT_BOLD => {
                self.text_state.bold = !self.text_state.bold;
                true
            }
            ID_TEXT_ITALIC => {
                self.text_state.italic = !self.text_state.italic;
                true
            }
            ID_TEXT_UNDERLINE => {
                self.text_state.underline = !self.text_state.underline;
                true
            }
            ID_TEXT_STRIKETHROUGH => {
                self.text_state.strikethrough = !self.text_state.strikethrough;
                true
            }
            ID_TEXT_OPAQUE => {
                self.text_state.opaque_background = true;
                true
            }
            ID_TEXT_TRANSPARENT => {
                self.text_state.opaque_background = false;
                true
            }
            _ => false,
        }
    }

    // ---- Pixel canvas operations ----

    pub fn get_pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        if x >= self.canvas_width || y >= self.canvas_height {
            return None;
        }
        let idx = ((y as usize) * (self.canvas_width as usize) + (x as usize)) * 4;
        Some([
            self.canvas_rgba[idx],
            self.canvas_rgba[idx + 1],
            self.canvas_rgba[idx + 2],
            self.canvas_rgba[idx + 3],
        ])
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, color: [u8; 4]) {
        if x < 0 || y < 0 || x >= self.canvas_width as i32 || y >= self.canvas_height as i32 {
            return;
        }
        let idx = ((y as usize) * (self.canvas_width as usize) + (x as usize)) * 4;
        self.canvas_rgba[idx..idx + 4].copy_from_slice(&color);
    }

    fn push_undo(&mut self) {
        if self.undo_stack.len() >= MAX_UNDO_DEPTH {
            self.undo_stack.remove(0);
        }
        self.undo_stack.push(CanvasSnapshot {
            width: self.canvas_width,
            height: self.canvas_height,
            rgba: self.canvas_rgba.clone(),
        });
        self.redo_stack.clear();
    }

    pub fn undo(&mut self) -> bool {
        let _ = self.cancel_interaction();
        let Some(prev) = self.undo_stack.pop() else {
            return false;
        };
        self.redo_stack.push(CanvasSnapshot {
            width: self.canvas_width,
            height: self.canvas_height,
            rgba: self.canvas_rgba.clone(),
        });
        self.canvas_width = prev.width;
        self.canvas_height = prev.height;
        self.canvas_rgba = prev.rgba;
        self.selection_rect = None;
        true
    }

    pub fn redo(&mut self) -> bool {
        let _ = self.cancel_interaction();
        let Some(next) = self.redo_stack.pop() else {
            return false;
        };
        self.undo_stack.push(CanvasSnapshot {
            width: self.canvas_width,
            height: self.canvas_height,
            rgba: self.canvas_rgba.clone(),
        });
        self.canvas_width = next.width;
        self.canvas_height = next.height;
        self.canvas_rgba = next.rgba;
        self.selection_rect = None;
        true
    }

    pub fn canvas_pointer_down(&mut self, cx: i32, cy: i32, right_button: bool) {
        self.cursor_canvas_pos = Some((cx, cy));
        self.drag_right_button = right_button;

        // Clicking outside an active text box commits it first.
        if let Some(ref tb) = self.active_text {
            if !tb.rect.contains(cx, cy) {
                let _ = self.commit_text();
            } else if self.active_tool == PaintTool::Text {
                return;
            }
        }

        let draw_color = if right_button { self.color2 } else { self.color1 };
        match self.active_tool {
            PaintTool::ColorPicker => {
                if cx >= 0 && cy >= 0 {
                    if let Some(sampled) = self.get_pixel(cx as u32, cy as u32) {
                        if right_button {
                            self.color2 = sampled;
                        } else {
                            self.color1 = sampled;
                        }
                    }
                }
                self.drag_start = Some((cx, cy));
                self.drag_last = Some((cx, cy));
            }
            PaintTool::Magnifier => {
                if right_button {
                    self.zoom_out();
                } else {
                    self.zoom_in();
                }
            }
            PaintTool::FillWithColor => {
                self.push_undo();
                self.flood_fill(cx, cy, draw_color);
                self.dirty = true;
            }
            PaintTool::Pencil => {
                self.push_undo();
                self.stamp_disc(cx, cy, (self.stroke_width_px / 2) as i32, draw_color);
                self.drag_start = Some((cx, cy));
                self.drag_last = Some((cx, cy));
                self.dirty = true;
            }
            PaintTool::Brush => {
                self.push_undo();
                let rad = ((self.stroke_width_px * self.active_brush.radius_multiplier()) / 2)
                    .max(1) as i32;
                self.stamp_brush(cx, cy, rad, draw_color);
                self.drag_start = Some((cx, cy));
                self.drag_last = Some((cx, cy));
                self.dirty = true;
            }
            PaintTool::Eraser => {
                self.push_undo();
                let rad = (self.stroke_width_px + 2) as i32;
                self.stamp_square(cx, cy, rad, self.color2);
                self.drag_start = Some((cx, cy));
                self.drag_last = Some((cx, cy));
                self.dirty = true;
            }
            PaintTool::SelectRect | PaintTool::SelectFreeform => {
                self.drag_start = Some((cx, cy));
                self.drag_last = Some((cx, cy));
                self.selection_rect = Some(PxRect {
                    x: cx,
                    y: cy,
                    w: 1,
                    h: 1,
                });
            }
            PaintTool::Shape => {
                let base = CanvasSnapshot {
                    width: self.canvas_width,
                    height: self.canvas_height,
                    rgba: self.canvas_rgba.clone(),
                };
                self.drag_base = Some(base);
                self.drag_start = Some((cx, cy));
                self.drag_last = Some((cx, cy));
                let outline = if right_button { self.color2 } else { self.color1 };
                let fill = if right_button { self.color1 } else { self.color2 };
                self.commit_shape(cx, cy, cx, cy, outline, fill);
            }
            PaintTool::Text => {
                self.drag_start = Some((cx, cy));
                self.drag_last = Some((cx, cy));
            }
        }
    }

    pub fn canvas_pointer_move(&mut self, cx: i32, cy: i32, right_button: bool) {
        self.cursor_canvas_pos = Some((cx, cy));
        let Some((lx, ly)) = self.drag_last else {
            return;
        };
        let eff_right = right_button || self.drag_right_button;
        let draw_color = if eff_right { self.color2 } else { self.color1 };
        match self.active_tool {
            PaintTool::Pencil => {
                let rad = (self.stroke_width_px / 2) as i32;
                self.draw_line_stamped(lx, ly, cx, cy, rad, draw_color, false);
                self.drag_last = Some((cx, cy));
            }
            PaintTool::Brush => {
                let rad = ((self.stroke_width_px * self.active_brush.radius_multiplier()) / 2)
                    .max(1) as i32;
                self.draw_line_stamped(lx, ly, cx, cy, rad, draw_color, false);
                self.drag_last = Some((cx, cy));
            }
            PaintTool::Eraser => {
                let rad = (self.stroke_width_px + 2) as i32;
                self.draw_line_stamped(lx, ly, cx, cy, rad, self.color2, true);
                self.drag_last = Some((cx, cy));
            }
            PaintTool::ColorPicker => {
                if cx >= 0 && cy >= 0 {
                    if let Some(sampled) = self.get_pixel(cx as u32, cy as u32) {
                        if eff_right {
                            self.color2 = sampled;
                        } else {
                            self.color1 = sampled;
                        }
                    }
                }
                self.drag_last = Some((cx, cy));
            }
            PaintTool::SelectRect | PaintTool::SelectFreeform => {
                if let Some((sx, sy)) = self.drag_start {
                    let x0 = sx.min(cx).clamp(0, self.canvas_width as i32);
                    let y0 = sy.min(cy).clamp(0, self.canvas_height as i32);
                    let x1 = sx.max(cx).clamp(0, self.canvas_width as i32);
                    let y1 = sy.max(cy).clamp(0, self.canvas_height as i32);
                    self.selection_rect = Some(PxRect {
                        x: x0,
                        y: y0,
                        w: (x1 - x0).max(1),
                        h: (y1 - y0).max(1),
                    });
                }
                self.drag_last = Some((cx, cy));
            }
            PaintTool::Shape => {
                if let (Some((sx, sy)), Some(ref base)) = (self.drag_start, self.drag_base.as_ref())
                {
                    self.canvas_rgba.copy_from_slice(&base.rgba);
                    let outline = if eff_right { self.color2 } else { self.color1 };
                    let fill = if eff_right { self.color1 } else { self.color2 };
                    self.commit_shape(sx, sy, cx, cy, outline, fill);
                }
                self.drag_last = Some((cx, cy));
            }
            PaintTool::Text => {
                self.drag_last = Some((cx, cy));
            }
            _ => {}
        }
    }

    pub fn canvas_pointer_up(&mut self, cx: i32, cy: i32, right_button: bool) {
        self.cursor_canvas_pos = Some((cx, cy));
        let eff_right = right_button || self.drag_right_button;
        if let Some((sx, sy)) = self.drag_start {
            if self.active_tool == PaintTool::Shape {
                if let Some(base) = self.drag_base.take() {
                    self.canvas_rgba.copy_from_slice(&base.rgba);
                    if self.undo_stack.len() >= 32 {
                        self.undo_stack.remove(0);
                    }
                    self.undo_stack.push(base);
                    self.redo_stack.clear();
                } else {
                    self.push_undo();
                }
                let outline = if eff_right { self.color2 } else { self.color1 };
                let fill = if eff_right { self.color1 } else { self.color2 };
                self.commit_shape(sx, sy, cx, cy, outline, fill);
                self.dirty = true;
            } else if self.active_tool == PaintTool::ColorPicker {
                if cx >= 0 && cy >= 0 {
                    if let Some(sampled) = self.get_pixel(cx as u32, cy as u32) {
                        if eff_right {
                            self.color2 = sampled;
                        } else {
                            self.color1 = sampled;
                        }
                    }
                }
                self.active_tool = self.previous_tool;
            } else if self.active_tool == PaintTool::Text {
                let x0 = sx.min(cx).clamp(0, self.canvas_width.saturating_sub(1) as i32);
                let y0 = sy.min(cy).clamp(0, self.canvas_height.saturating_sub(1) as i32);
                let rw = (sx - cx).abs().max(80).min(self.canvas_width as i32 - x0).max(16);
                let rh = (sy - cy).abs().max(24).min(self.canvas_height as i32 - y0).max(16);
                self.active_text = Some(ActiveTextBox {
                    rect: PxRect {
                        x: x0,
                        y: y0,
                        w: rw,
                        h: rh,
                    },
                    text: String::new(),
                    right_button: eff_right,
                });
                self.active_tab = RibbonTab::Text;
            }
        }
        self.drag_start = None;
        self.drag_last = None;
        self.drag_base = None;
        self.drag_right_button = false;
    }

    /// Stamps anti-aliased host TrueType text onto the canvas at `(cx, cy)` using
    /// `draw_text_rgba32` and the current `text_state` styling.
    pub fn draw_text_at(&mut self, cx: i32, cy: i32, text: &str, right_button: bool) -> bool {
        if text.is_empty()
            || cx < 0
            || cy < 0
            || cx >= self.canvas_width as i32
            || cy >= self.canvas_height as i32
        {
            return false;
        }
        self.push_undo();
        let color = if right_button { self.color2 } else { self.color1 };
        let style = TextStyle {
            size_px: (self.text_state.font_size as f32).clamp(9.0, 72.0),
            bold: self.text_state.bold,
            italic: self.text_state.italic,
            mono: false,
        };
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        if self.text_state.opaque_background {
            let text_w = (text.chars().count() as i32 * (style.size_px * 0.62).ceil() as i32 + 6)
                .max(12);
            let text_h = (style.size_px.ceil() as i32 + 4).max(12);
            fill_rect(
                &mut self.canvas_rgba,
                w,
                h,
                PxRect {
                    x: cx,
                    y: cy,
                    w: text_w.min(self.canvas_width as i32 - cx),
                    h: text_h.min(self.canvas_height as i32 - cy),
                },
                self.color2,
            );
        }
        draw_text_rgba32(
            &mut self.canvas_rgba,
            w,
            cx,
            cy,
            text,
            color,
            style,
            self.canvas_width as i32,
        );
        if self.text_state.underline {
            let uy = (cy + style.size_px.round() as i32).min(self.canvas_height as i32 - 1);
            let uw = (text.chars().count() as i32 * (style.size_px * 0.56).round() as i32)
                .min(self.canvas_width as i32 - cx);
            draw_aa_segment(
                &mut self.canvas_rgba,
                w,
                h,
                cx as f32,
                uy as f32,
                (cx + uw) as f32,
                uy as f32,
                0.6,
                color,
            );
        }
        self.dirty = true;
        true
    }

    fn stamp_disc(&mut self, cx: i32, cy: i32, radius: i32, color: [u8; 4]) {
        if radius <= 0 {
            self.set_pixel(cx, cy, color);
            return;
        }
        let r2 = radius * radius;
        for dy in -radius..=radius {
            for dx in -radius..=radius {
                if dx * dx + dy * dy <= r2 {
                    self.set_pixel(cx + dx, cy + dy, color);
                }
            }
        }
    }

    fn stamp_square(&mut self, cx: i32, cy: i32, half: i32, color: [u8; 4]) {
        for dy in -half..=half {
            for dx in -half..=half {
                self.set_pixel(cx + dx, cy + dy, color);
            }
        }
    }

    fn stamp_brush(&mut self, cx: i32, cy: i32, radius: i32, color: [u8; 4]) {
        match self.active_brush {
            BrushKind::Calligraphy1 => {
                for d in -radius..=radius {
                    self.set_pixel(cx + d, cy - d, color);
                    self.set_pixel(cx + d + 1, cy - d, color);
                }
            }
            BrushKind::Calligraphy2 => {
                for d in -radius..=radius {
                    self.set_pixel(cx + d, cy + d, color);
                    self.set_pixel(cx + d + 1, cy + d, color);
                }
            }
            BrushKind::Airbrush => {
                // Deterministic speckle pattern inside the spray disc.
                let r2 = radius * radius;
                for dy in -radius..=radius {
                    for dx in -radius..=radius {
                        if dx * dx + dy * dy <= r2 && ((cx + dx) ^ (cy + dy)) & 3 == 0 {
                            self.set_pixel(cx + dx, cy + dy, color);
                        }
                    }
                }
            }
            _ => self.stamp_disc(cx, cy, radius, color),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_line_stamped(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        rad: i32,
        color: [u8; 4],
        square: bool,
    ) {
        let mut x = x0;
        let mut y = y0;
        let dx = (x1 - x0).abs();
        let dy = -(y1 - y0).abs();
        let sx = if x0 < x1 { 1 } else { -1 };
        let sy = if y0 < y1 { 1 } else { -1 };
        let mut err = dx + dy;
        loop {
            if square {
                self.stamp_square(x, y, rad, color);
            } else {
                self.stamp_disc(x, y, rad, color);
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
    }

    fn flood_fill(&mut self, start_x: i32, start_y: i32, fill_color: [u8; 4]) {
        if start_x < 0
            || start_y < 0
            || start_x >= self.canvas_width as i32
            || start_y >= self.canvas_height as i32
        {
            return;
        }
        let target = self
            .get_pixel(start_x as u32, start_y as u32)
            .unwrap_or([0xFF, 0xFF, 0xFF, 0xFF]);
        if target == fill_color {
            return;
        }
        let w = self.canvas_width as i32;
        let h = self.canvas_height as i32;
        let mut stack = vec![(start_x, start_y)];
        while let Some((x, y)) = stack.pop() {
            if x < 0 || y < 0 || x >= w || y >= h {
                continue;
            }
            if self.get_pixel(x as u32, y as u32) != Some(target) {
                continue;
            }
            self.set_pixel(x, y, fill_color);
            stack.push((x + 1, y));
            stack.push((x - 1, y));
            stack.push((x, y + 1));
            stack.push((x, y - 1));
        }
    }

    fn commit_shape(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        outline_color: [u8; 4],
        fill_color: [u8; 4],
    ) {
        let w = self.canvas_width as usize;
        let h = self.canvas_height as usize;
        let half_w = (self.stroke_width_px.max(1) as f32 * 0.5).max(0.55);
        let outline_opt = if self.shape_outline != ShapeMedium::None {
            Some(outline_color)
        } else {
            None
        };
        let fill_opt = if self.shape_fill != ShapeMedium::None {
            Some(fill_color)
        } else {
            None
        };
        render_win7_shape_aa(
            &mut self.canvas_rgba,
            w,
            h,
            self.active_shape,
            x0 as f32 + 0.5,
            y0 as f32 + 0.5,
            x1 as f32 + 0.5,
            y1 as f32 + 0.5,
            half_w,
            outline_opt,
            fill_opt,
        );
    }

    pub fn copy_selection(&mut self) -> bool {
        let Some(sel) = self.selection_rect else {
            return false;
        };
        let x0 = sel.x.clamp(0, self.canvas_width as i32) as u32;
        let y0 = sel.y.clamp(0, self.canvas_height as i32) as u32;
        let x1 = (sel.x + sel.w).clamp(0, self.canvas_width as i32) as u32;
        let y1 = (sel.y + sel.h).clamp(0, self.canvas_height as i32) as u32;
        if x1 <= x0 || y1 <= y0 {
            return false;
        }
        let cw = x1 - x0;
        let ch = y1 - y0;
        let mut out = vec![0u8; (cw as usize) * (ch as usize) * 4];
        for y in 0..ch {
            for x in 0..cw {
                if let Some(px) = self.get_pixel(x0 + x, y0 + y) {
                    let i = ((y as usize) * (cw as usize) + (x as usize)) * 4;
                    out[i..i + 4].copy_from_slice(&px);
                }
            }
        }
        self.clipboard_rgba = Some((cw, ch, out));
        true
    }

    pub fn delete_selection(&mut self) -> bool {
        let Some(sel) = self.selection_rect else {
            return false;
        };
        self.push_undo();
        for y in sel.y..(sel.y + sel.h) {
            for x in sel.x..(sel.x + sel.w) {
                self.set_pixel(x, y, self.color2);
            }
        }
        self.dirty = true;
        true
    }

    pub fn paste_clipboard(&mut self) -> bool {
        let Some((cw, ch, data)) = self.clipboard_rgba.clone() else {
            return false;
        };
        self.push_undo();
        for y in 0..ch {
            for x in 0..cw {
                let i = ((y as usize) * (cw as usize) + (x as usize)) * 4;
                let px = [data[i], data[i + 1], data[i + 2], data[i + 3]];
                if self.transparent_selection && px == self.color2 {
                    continue;
                }
                self.set_pixel(x as i32, y as i32, px);
            }
        }
        self.selection_rect = Some(PxRect {
            x: 0,
            y: 0,
            w: cw as i32,
            h: ch as i32,
        });
        self.dirty = true;
        true
    }

    pub fn crop_to_selection(&mut self) -> bool {
        let Some(sel) = self.selection_rect else {
            return false;
        };
        let x0 = sel.x.clamp(0, self.canvas_width as i32) as u32;
        let y0 = sel.y.clamp(0, self.canvas_height as i32) as u32;
        let x1 = (sel.x + sel.w).clamp(0, self.canvas_width as i32) as u32;
        let y1 = (sel.y + sel.h).clamp(0, self.canvas_height as i32) as u32;
        if x1 <= x0 || y1 <= y0 {
            return false;
        }
        self.push_undo();
        let nw = x1 - x0;
        let nh = y1 - y0;
        let mut next = vec![0xFFu8; (nw as usize) * (nh as usize) * 4];
        for y in 0..nh {
            for x in 0..nw {
                if let Some(px) = self.get_pixel(x0 + x, y0 + y) {
                    let i = ((y as usize) * (nw as usize) + (x as usize)) * 4;
                    next[i..i + 4].copy_from_slice(&px);
                }
            }
        }
        self.canvas_width = nw;
        self.canvas_height = nh;
        self.canvas_rgba = next;
        self.selection_rect = None;
        self.dirty = true;
        true
    }

    pub fn invert_colors(&mut self) {
        self.push_undo();
        let area = self.selection_rect.unwrap_or(PxRect {
            x: 0,
            y: 0,
            w: self.canvas_width as i32,
            h: self.canvas_height as i32,
        });
        for y in area.y..(area.y + area.h) {
            for x in area.x..(area.x + area.w) {
                if x >= 0 && y >= 0 {
                    if let Some([r, g, b, a]) = self.get_pixel(x as u32, y as u32) {
                        self.set_pixel(x, y, [255 - r, 255 - g, 255 - b, a]);
                    }
                }
            }
        }
        self.dirty = true;
    }

    pub fn resize_canvas_scaled(&mut self, new_w: u32, new_h: u32) {
        let nw = new_w.clamp(1, MAX_CANVAS_DIM);
        let nh = new_h.clamp(1, MAX_CANVAS_DIM);
        self.push_undo();
        let mut next = vec![0xFFu8; (nw as usize) * (nh as usize) * 4];
        for y in 0..nh {
            let sy = ((y as u64 * self.canvas_height as u64) / nh as u64) as u32;
            for x in 0..nw {
                let sx = ((x as u64 * self.canvas_width as u64) / nw as u64) as u32;
                if let Some(px) = self.get_pixel(sx, sy) {
                    let i = ((y as usize) * (nw as usize) + (x as usize)) * 4;
                    next[i..i + 4].copy_from_slice(&px);
                }
            }
        }
        self.canvas_width = nw;
        self.canvas_height = nh;
        self.canvas_rgba = next;
        self.selection_rect = None;
        self.dirty = true;
    }

    pub fn resize_canvas_crop_or_pad(&mut self, new_w: u32, new_h: u32) {
        let nw = new_w.clamp(1, MAX_CANVAS_DIM);
        let nh = new_h.clamp(1, MAX_CANVAS_DIM);
        self.push_undo();
        let mut next = vec![0u8; (nw as usize) * (nh as usize) * 4];
        for px in next.chunks_exact_mut(4) {
            px.copy_from_slice(&self.color2);
        }
        let copy_w = self.canvas_width.min(nw);
        let copy_h = self.canvas_height.min(nh);
        for y in 0..copy_h {
            for x in 0..copy_w {
                if let Some(px) = self.get_pixel(x, y) {
                    let i = ((y as usize) * (nw as usize) + (x as usize)) * 4;
                    next[i..i + 4].copy_from_slice(&px);
                }
            }
        }
        self.canvas_width = nw;
        self.canvas_height = nh;
        self.canvas_rgba = next;
        self.selection_rect = None;
        self.dirty = true;
    }

    pub fn rotate_90_cw(&mut self) {
        self.push_undo();
        let nw = self.canvas_height;
        let nh = self.canvas_width;
        let mut next = vec![0xFFu8; (nw as usize) * (nh as usize) * 4];
        for y in 0..self.canvas_height {
            for x in 0..self.canvas_width {
                if let Some(px) = self.get_pixel(x, y) {
                    let dx = self.canvas_height - 1 - y;
                    let dy = x;
                    let i = ((dy as usize) * (nw as usize) + (dx as usize)) * 4;
                    next[i..i + 4].copy_from_slice(&px);
                }
            }
        }
        self.canvas_width = nw;
        self.canvas_height = nh;
        self.canvas_rgba = next;
        self.selection_rect = None;
        self.dirty = true;
    }

    pub fn rotate_90_ccw(&mut self) {
        self.push_undo();
        let nw = self.canvas_height;
        let nh = self.canvas_width;
        let mut next = vec![0xFFu8; (nw as usize) * (nh as usize) * 4];
        for y in 0..self.canvas_height {
            for x in 0..self.canvas_width {
                if let Some(px) = self.get_pixel(x, y) {
                    let dx = y;
                    let dy = self.canvas_width - 1 - x;
                    let i = ((dy as usize) * (nw as usize) + (dx as usize)) * 4;
                    next[i..i + 4].copy_from_slice(&px);
                }
            }
        }
        self.canvas_width = nw;
        self.canvas_height = nh;
        self.canvas_rgba = next;
        self.selection_rect = None;
        self.dirty = true;
    }

    pub fn rotate_180(&mut self) {
        self.push_undo();
        let w = self.canvas_width;
        let h = self.canvas_height;
        let mut next = vec![0xFFu8; (w as usize) * (h as usize) * 4];
        for y in 0..h {
            for x in 0..w {
                if let Some(px) = self.get_pixel(x, y) {
                    let dx = w - 1 - x;
                    let dy = h - 1 - y;
                    let i = ((dy as usize) * (w as usize) + (dx as usize)) * 4;
                    next[i..i + 4].copy_from_slice(&px);
                }
            }
        }
        self.canvas_rgba = next;
        self.selection_rect = None;
        self.dirty = true;
    }

    pub fn flip_horizontal(&mut self) {
        self.push_undo();
        let w = self.canvas_width;
        let h = self.canvas_height;
        for y in 0..h {
            for x in 0..(w / 2) {
                let left = self.get_pixel(x, y).unwrap_or([0xFF; 4]);
                let right = self.get_pixel(w - 1 - x, y).unwrap_or([0xFF; 4]);
                self.set_pixel(x as i32, y as i32, right);
                self.set_pixel((w - 1 - x) as i32, y as i32, left);
            }
        }
        self.dirty = true;
    }

    pub fn flip_vertical(&mut self) {
        self.push_undo();
        let w = self.canvas_width;
        let h = self.canvas_height;
        for y in 0..(h / 2) {
            for x in 0..w {
                let top = self.get_pixel(x, y).unwrap_or([0xFF; 4]);
                let bot = self.get_pixel(x, h - 1 - y).unwrap_or([0xFF; 4]);
                self.set_pixel(x as i32, y as i32, bot);
                self.set_pixel(x as i32, (h - 1 - y) as i32, top);
            }
        }
        self.dirty = true;
    }

    // ---- Layout geometry & hit-testing ----

    pub fn compute_layout(&self, width: u32, height: u32) -> Win7PaintLayout {
        let w = (width as i32).max(320);
        let h = (height as i32).max(240);

        let title_h = if self.full_screen { 0 } else { 28 };
        let tab_h = if self.full_screen { 0 } else { 24 };
        let ribbon_h = if self.full_screen || self.ribbon_minimized {
            0
        } else {
            92
        };
        let status_h = if self.full_screen || !self.show_status_bar {
            0
        } else {
            24
        };

        let title_bar = PxRect { x: 0, y: 0, w, h: title_h };
        let qat_save = PxRect { x: 8, y: 4, w: 20, h: 20 };
        let qat_undo = PxRect { x: 30, y: 4, w: 20, h: 20 };
        let qat_redo = PxRect { x: 52, y: 4, w: 20, h: 20 };

        let tab_y = title_h;
        let tab_strip = PxRect { x: 0, y: tab_y, w, h: tab_h };
        let paint_button = PxRect { x: 4, y: tab_y + 1, w: 56, h: 22 };
        let tab_home = PxRect { x: 64, y: tab_y + 1, w: 56, h: 22 };
        let tab_view = PxRect { x: 122, y: tab_y + 1, w: 54, h: 22 };
        let tab_text = if self.active_tool == PaintTool::Text {
            Some(PxRect { x: 178, y: tab_y + 1, w: 54, h: 22 })
        } else {
            None
        };
        let ribbon_minimize = PxRect { x: w - 26, y: tab_y + 3, w: 20, h: 18 };

        let ribbon_y = tab_y + tab_h;
        let ribbon_body = PxRect { x: 0, y: ribbon_y, w, h: ribbon_h };

        let ws_y = ribbon_y + ribbon_h;
        let ws_h = (h - ws_y - status_h).max(16);
        let workspace = PxRect { x: 0, y: ws_y, w, h: ws_h };

        let ruler_pad = if self.show_rulers { 20 } else { 0 };
        let scaled_w = ((self.canvas_width as u64 * self.zoom_tenths as u64) / 1000).max(1) as i32;
        let scaled_h =
            ((self.canvas_height as u64 * self.zoom_tenths as u64) / 1000).max(1) as i32;
        let canvas_viewport = PxRect {
            x: workspace.x + ruler_pad + 8,
            y: workspace.y + ruler_pad + 8,
            w: scaled_w.min((workspace.w - ruler_pad - 16).max(1)),
            h: scaled_h.min((workspace.h - ruler_pad - 16).max(1)),
        };

        let status_y = h - status_h;
        let status_bar = PxRect { x: 0, y: status_y, w, h: status_h };
        let status_zoom_in = PxRect { x: w - 24, y: status_y + 4, w: 16, h: 16 };
        let status_zoom_slider = PxRect { x: w - 134, y: status_y + 4, w: 106, h: 16 };
        let status_zoom_out = PxRect { x: w - 154, y: status_y + 4, w: 16, h: 16 };

        // Paint Application Menu panel (dropdown below Paint button).
        let paint_menu_panel = PxRect {
            x: 4,
            y: tab_y + tab_h,
            w: 320.min(w - 8),
            h: 296.min((h - tab_y - tab_h - 4).max(40)),
        };
        let mut paint_menu_items = Vec::new();
        let mut my = paint_menu_panel.y + 6;
        for item in MENU_PAINT_APP {
            if (item.flags & 0x0800) != 0 {
                my += 6;
                continue;
            }
            paint_menu_items.push((
                item.id,
                item.text,
                PxRect {
                    x: paint_menu_panel.x + 6,
                    y: my,
                    w: 168,
                    h: 24,
                },
            ));
            my += 25;
        }

        // Home tab groups layout.
        let ry = ribbon_y + 4;
        let home_paste = PxRect { x: 6, y: ry, w: 42, h: 66 };
        let home_cut = PxRect { x: 52, y: ry + 2, w: 44, h: 20 };
        let home_copy = PxRect { x: 52, y: ry + 24, w: 44, h: 20 };

        let home_select = PxRect { x: 106, y: ry, w: 44, h: 66 };
        let home_crop = PxRect { x: 154, y: ry + 2, w: 50, h: 20 };
        let home_resize = PxRect { x: 154, y: ry + 24, w: 50, h: 20 };
        let home_rotate = PxRect { x: 154, y: ry + 46, w: 50, h: 20 };

        // 2x3 Tools grid.
        let tx = 214;
        let tool_buttons = [
            (PaintTool::Pencil, PxRect { x: tx, y: ry + 4, w: 24, h: 24 }),
            (PaintTool::FillWithColor, PxRect { x: tx + 26, y: ry + 4, w: 24, h: 24 }),
            (PaintTool::Text, PxRect { x: tx + 52, y: ry + 4, w: 24, h: 24 }),
            (PaintTool::Eraser, PxRect { x: tx, y: ry + 32, w: 24, h: 24 }),
            (PaintTool::ColorPicker, PxRect { x: tx + 26, y: ry + 32, w: 24, h: 24 }),
            (PaintTool::Magnifier, PxRect { x: tx + 52, y: ry + 32, w: 24, h: 24 }),
        ];

        // Brushes split button + gallery popup.
        let brushes_button = PxRect { x: 298, y: ry, w: 48, h: 66 };
        let brush_gallery_panel = PxRect {
            x: brushes_button.x,
            y: ribbon_y + ribbon_h,
            w: 176,
            h: 112,
        };
        let mut brush_gallery_items = Vec::with_capacity(BrushKind::ALL.len());
        for (i, &bk) in BrushKind::ALL.iter().enumerate() {
            let col = (i % 4) as i32;
            let row = (i / 4) as i32;
            brush_gallery_items.push((
                bk,
                PxRect {
                    x: brush_gallery_panel.x + 6 + col * 42,
                    y: brush_gallery_panel.y + 6 + row * 34,
                    w: 38,
                    h: 30,
                },
            ));
        }

        // Shapes gallery (3 rows x 7 columns = 21 visible slots in the box, covering first 21 shapes;
        // remaining shapes accessible via command/API).
        let sx = 356;
        let mut shape_cells = Vec::with_capacity(ShapeKind::ALL.len());
        for (i, &sk) in ShapeKind::ALL.iter().enumerate() {
            let col = (i % 8) as i32;
            let row = (i / 8) as i32;
            shape_cells.push((
                sk,
                PxRect {
                    x: sx + col * 18,
                    y: ry + 4 + row * 20,
                    w: 16,
                    h: 18,
                },
            ));
        }

        // Size selector.
        let size_button = PxRect { x: 508, y: ry, w: 40, h: 66 };

        // Colors group: Color 1, Color 2, 3x10 palette grid, Edit colors.
        let color1_button = PxRect { x: 556, y: ry, w: 40, h: 66 };
        let color2_button = PxRect { x: 598, y: ry, w: 40, h: 66 };
        let mut palette_swatches = Vec::with_capacity(30);
        let px_start = 644;
        for idx in 0..30 {
            let col = (idx % 10) as i32;
            let row = (idx / 10) as i32;
            palette_swatches.push((
                idx,
                PxRect {
                    x: px_start + col * 20,
                    y: ry + 4 + row * 20,
                    w: 18,
                    h: 18,
                },
            ));
        }
        let edit_colors_button = PxRect { x: 848, y: ry, w: 44, h: 66 };

        // View tab controls.
        let view_zoom_in = PxRect { x: 8, y: ry, w: 46, h: 66 };
        let view_zoom_out = PxRect { x: 58, y: ry, w: 46, h: 66 };
        let view_zoom_100 = PxRect { x: 108, y: ry, w: 46, h: 66 };
        let view_rulers = PxRect { x: 168, y: ry + 4, w: 92, h: 18 };
        let view_gridlines = PxRect { x: 168, y: ry + 26, w: 92, h: 18 };
        let view_statusbar = PxRect { x: 168, y: ry + 48, w: 92, h: 18 };
        let view_fullscreen = PxRect { x: 274, y: ry, w: 58, h: 66 };
        let view_thumbnail = PxRect { x: 336, y: ry, w: 58, h: 66 };

        Win7PaintLayout {
            window_w: w,
            window_h: h,
            title_bar,
            qat_save,
            qat_undo,
            qat_redo,
            tab_strip,
            paint_button,
            tab_home,
            tab_view,
            tab_text,
            ribbon_minimize,
            ribbon_body,
            workspace,
            canvas_viewport,
            status_bar,
            status_zoom_out,
            status_zoom_slider,
            status_zoom_in,
            paint_menu_panel,
            paint_menu_items,
            brush_gallery_panel,
            brush_gallery_items,
            home_paste,
            home_cut,
            home_copy,
            home_select,
            home_crop,
            home_resize,
            home_rotate,
            tool_buttons,
            brushes_button,
            shape_cells,
            size_button,
            color1_button,
            color2_button,
            palette_swatches,
            edit_colors_button,
            view_zoom_in,
            view_zoom_out,
            view_zoom_100,
            view_rulers,
            view_gridlines,
            view_statusbar,
            view_fullscreen,
            view_thumbnail,
        }
    }

    pub fn dialog_origin(&self, width: u32, height: u32) -> Option<(i32, i32)> {
        let dlg = self.active_dialog.as_ref()?;
        let ox = ((width as i32 - dlg.client_size.w) / 2).max(8);
        let oy = ((height as i32 - (dlg.client_size.h + 26)) / 2).max(8);
        Some((ox, oy))
    }

    pub fn hit_test(&self, x: i32, y: i32, width: u32, height: u32) -> Option<HitRegion> {
        // 1. Modal dialog intercepts all pointer hits when open.
        if let (Some(dlg), Some((ox, oy))) = (self.active_dialog.as_ref(), self.dialog_origin(width, height)) {
            let local_x = x - ox;
            let local_y = y - (oy + 26);
            if let Some(ctrl_id) = dlg.hit_test_control(local_x, local_y) {
                return Some(HitRegion::DialogControl(ctrl_id));
            }
            return None;
        }

        let layout = self.compute_layout(width, height);

        // 2. Paint Application Menu overlay.
        if self.paint_menu_open {
            for &(id, _, rect) in &layout.paint_menu_items {
                if rect.contains(x, y) {
                    return Some(HitRegion::PaintMenuItem(id));
                }
            }
        }

        // 3. Brush gallery dropdown overlay.
        if self.brush_gallery_open {
            for &(bk, rect) in &layout.brush_gallery_items {
                if rect.contains(x, y) {
                    return Some(HitRegion::BrushGalleryItem(bk));
                }
            }
        }

        // 4. Title bar QAT.
        if !self.full_screen {
            if layout.qat_save.contains(x, y) {
                return Some(HitRegion::QatSave);
            }
            if layout.qat_undo.contains(x, y) {
                return Some(HitRegion::QatUndo);
            }
            if layout.qat_redo.contains(x, y) {
                return Some(HitRegion::QatRedo);
            }
            // Tab strip.
            if layout.paint_button.contains(x, y) {
                return Some(HitRegion::PaintButton);
            }
            if layout.tab_home.contains(x, y) {
                return Some(HitRegion::TabHome);
            }
            if layout.tab_view.contains(x, y) {
                return Some(HitRegion::TabView);
            }
            if let Some(r) = layout.tab_text {
                if r.contains(x, y) {
                    return Some(HitRegion::TabText);
                }
            }
            if layout.ribbon_minimize.contains(x, y) {
                return Some(HitRegion::RibbonMinimize);
            }
        }

        // 5. Ribbon body controls.
        if !self.full_screen && !self.ribbon_minimized && layout.ribbon_body.contains(x, y) {
            match self.active_tab {
                RibbonTab::Home | RibbonTab::Text => {
                    if layout.home_paste.contains(x, y) {
                        return Some(HitRegion::HomePaste);
                    }
                    if layout.home_cut.contains(x, y) {
                        return Some(HitRegion::HomeCut);
                    }
                    if layout.home_copy.contains(x, y) {
                        return Some(HitRegion::HomeCopy);
                    }
                    if layout.home_select.contains(x, y) {
                        return Some(HitRegion::HomeSelect);
                    }
                    if layout.home_crop.contains(x, y) {
                        return Some(HitRegion::HomeCrop);
                    }
                    if layout.home_resize.contains(x, y) {
                        return Some(HitRegion::HomeResize);
                    }
                    if layout.home_rotate.contains(x, y) {
                        return Some(HitRegion::HomeRotate);
                    }
                    for &(tool, rect) in &layout.tool_buttons {
                        if rect.contains(x, y) {
                            return Some(HitRegion::Tool(tool));
                        }
                    }
                    if layout.brushes_button.contains(x, y) {
                        return Some(HitRegion::BrushesButton);
                    }
                    for &(shape, rect) in &layout.shape_cells {
                        if rect.contains(x, y) {
                            return Some(HitRegion::ShapeGalleryItem(shape));
                        }
                    }
                    if layout.size_button.contains(x, y) {
                        return Some(HitRegion::SizeButton);
                    }
                    if layout.color1_button.contains(x, y) {
                        return Some(HitRegion::Color1Button);
                    }
                    if layout.color2_button.contains(x, y) {
                        return Some(HitRegion::Color2Button);
                    }
                    for &(idx, rect) in &layout.palette_swatches {
                        if rect.contains(x, y) {
                            return Some(HitRegion::PaletteSwatch(idx));
                        }
                    }
                    if layout.edit_colors_button.contains(x, y) {
                        return Some(HitRegion::EditColorsButton);
                    }
                }
                RibbonTab::View => {
                    if layout.view_zoom_in.contains(x, y) {
                        return Some(HitRegion::ViewZoomIn);
                    }
                    if layout.view_zoom_out.contains(x, y) {
                        return Some(HitRegion::ViewZoomOut);
                    }
                    if layout.view_zoom_100.contains(x, y) {
                        return Some(HitRegion::ViewZoom100);
                    }
                    if layout.view_rulers.contains(x, y) {
                        return Some(HitRegion::ViewRulers);
                    }
                    if layout.view_gridlines.contains(x, y) {
                        return Some(HitRegion::ViewGridlines);
                    }
                    if layout.view_statusbar.contains(x, y) {
                        return Some(HitRegion::ViewStatusBar);
                    }
                    if layout.view_fullscreen.contains(x, y) {
                        return Some(HitRegion::ViewFullScreen);
                    }
                    if layout.view_thumbnail.contains(x, y) {
                        return Some(HitRegion::ViewThumbnail);
                    }
                }
            }
        }

        // 6. Status bar zoom controls.
        if !self.full_screen && self.show_status_bar && layout.status_bar.contains(x, y) {
            if layout.status_zoom_out.contains(x, y) {
                return Some(HitRegion::StatusZoomOut);
            }
            if layout.status_zoom_slider.contains(x, y) {
                return Some(HitRegion::StatusZoomSlider);
            }
            if layout.status_zoom_in.contains(x, y) {
                return Some(HitRegion::StatusZoomIn);
            }
        }

        // 7. Canvas viewport.
        if layout.canvas_viewport.contains(x, y) {
            let dx = x - layout.canvas_viewport.x;
            let dy = y - layout.canvas_viewport.y;
            let cx = ((dx as i64 * 1000) / self.zoom_tenths as i64) as i32;
            let cy = ((dy as i64 * 1000) / self.zoom_tenths as i64) as i32;
            return Some(HitRegion::Canvas { cx, cy });
        }

        None
    }

    pub fn handle_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> Option<HitRegion> {
        let region = self.hit_test(x, y, width, height);
        let Some(hit) = region else {
            self.paint_menu_open = false;
            self.brush_gallery_open = false;
            return None;
        };

        match hit {
            HitRegion::DialogControl(id) => {
                self.dlg_command(id);
            }
            HitRegion::QatSave => {
                self.wm_command(ID_FILE_SAVE);
            }
            HitRegion::QatUndo => {
                self.wm_command(ID_EDIT_UNDO);
            }
            HitRegion::QatRedo => {
                self.wm_command(ID_EDIT_REDO);
            }
            HitRegion::PaintButton => {
                self.wm_command(ID_RIBBON_PAINT_MENU);
            }
            HitRegion::PaintMenuItem(id) => {
                self.wm_command(id);
            }
            HitRegion::TabHome => {
                self.wm_command(ID_TAB_HOME);
            }
            HitRegion::TabView => {
                self.wm_command(ID_TAB_VIEW);
            }
            HitRegion::TabText => {
                self.wm_command(ID_TAB_TEXT);
            }
            HitRegion::RibbonMinimize => {
                self.wm_command(ID_RIBBON_MINIMIZE);
            }
            HitRegion::HomePaste => {
                self.wm_command(ID_EDIT_PASTE);
            }
            HitRegion::HomeCut => {
                self.wm_command(ID_EDIT_CUT);
            }
            HitRegion::HomeCopy => {
                self.wm_command(ID_EDIT_COPY);
            }
            HitRegion::HomeSelect => {
                self.wm_command(ID_IMAGE_SELECT_RECT);
            }
            HitRegion::HomeCrop => {
                self.wm_command(ID_IMAGE_CROP);
            }
            HitRegion::HomeResize => {
                self.wm_command(ID_IMAGE_RESIZE_SKEW);
            }
            HitRegion::HomeRotate => {
                self.wm_command(ID_IMAGE_ROTATE_90_RIGHT);
            }
            HitRegion::Tool(tool) => {
                self.select_tool(tool);
            }
            HitRegion::BrushesButton => {
                self.brush_gallery_open = !self.brush_gallery_open;
                self.paint_menu_open = false;
            }
            HitRegion::BrushGalleryItem(bk) => {
                self.select_brush(bk);
            }
            HitRegion::ShapeGalleryItem(sk) => {
                self.select_shape(sk);
            }
            HitRegion::SizeButton => {
                self.stroke_width_px = match self.stroke_width_px {
                    1 => 3,
                    3 => 5,
                    5 => 8,
                    _ => 1,
                };
            }
            HitRegion::Color1Button => {
                self.active_color_slot = ColorSlot::Color1;
            }
            HitRegion::Color2Button => {
                self.active_color_slot = ColorSlot::Color2;
            }
            HitRegion::PaletteSwatch(idx) => {
                self.select_palette_swatch(idx);
            }
            HitRegion::EditColorsButton => {
                self.wm_command(ID_EDIT_COLORS);
            }
            HitRegion::ViewZoomIn | HitRegion::StatusZoomIn => {
                self.wm_command(ID_VIEW_ZOOM_IN);
            }
            HitRegion::ViewZoomOut | HitRegion::StatusZoomOut => {
                self.wm_command(ID_VIEW_ZOOM_OUT);
            }
            HitRegion::ViewZoom100 => {
                self.wm_command(ID_VIEW_ZOOM_100);
            }
            HitRegion::ViewRulers => {
                self.wm_command(ID_VIEW_RULERS);
            }
            HitRegion::ViewGridlines => {
                self.wm_command(ID_VIEW_GRIDLINES);
            }
            HitRegion::ViewStatusBar => {
                self.wm_command(ID_VIEW_STATUSBAR);
            }
            HitRegion::ViewFullScreen => {
                self.wm_command(ID_VIEW_FULLSCREEN);
            }
            HitRegion::ViewThumbnail => {
                self.wm_command(ID_VIEW_THUMBNAIL);
            }
            HitRegion::StatusZoomSlider => {
                let layout = self.compute_layout(width, height);
                let norm = (x - layout.status_zoom_slider.x) as f32
                    / (layout.status_zoom_slider.w.max(1) as f32);
                self.set_zoom_from_slider(norm);
            }
            HitRegion::Canvas { cx, cy } => {
                self.paint_menu_open = false;
                self.brush_gallery_open = false;
                self.canvas_pointer_down(cx, cy, false);
                self.canvas_pointer_up(cx, cy, false);
            }
        }
        Some(hit)
    }

    /// Processes a secondary (right-button) click at window coordinates `(x, y)`
    /// for Color 2 palette selection, secondary canvas painting, and magnifier zoom-out.
    pub fn handle_secondary_click(
        &mut self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    ) -> Option<HitRegion> {
        let hit = self.hit_test(x, y, width, height)?;
        self.paint_menu_open = false;
        self.brush_gallery_open = false;
        match hit {
            HitRegion::PaletteSwatch(idx) => {
                if let Some(&col) = self.palette.get(idx) {
                    self.color2 = col;
                }
            }
            HitRegion::Canvas { cx, cy } => {
                self.canvas_pointer_down(cx, cy, true);
                self.canvas_pointer_up(cx, cy, true);
            }
            _ => {}
        }
        Some(hit)
    }

    /// Begins a pointer press / drag gesture at window coordinates `(x, y)`.
    pub fn handle_pointer_down(
        &mut self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        right_button: bool,
    ) -> Option<HitRegion> {
        let hit = self.hit_test(x, y, width, height)?;
        match hit {
            HitRegion::Canvas { cx, cy } => {
                self.paint_menu_open = false;
                self.brush_gallery_open = false;
                self.canvas_pointer_down(cx, cy, right_button);
                Some(hit)
            }
            HitRegion::PaletteSwatch(idx) if right_button => {
                if let Some(&col) = self.palette.get(idx) {
                    self.color2 = col;
                }
                Some(hit)
            }
            _ => self.handle_click(x, y, width, height),
        }
    }

    /// Continues a pointer move / drag gesture at window coordinates `(x, y)`.
    pub fn handle_pointer_move(&mut self, x: i32, y: i32, width: u32, height: u32) {
        if let Some(HitRegion::Canvas { cx, cy }) = self.hit_test(x, y, width, height) {
            if self.drag_last.is_some() {
                self.canvas_pointer_move(cx, cy, self.drag_right_button);
            } else {
                self.cursor_canvas_pos = Some((cx, cy));
            }
        }
    }

    /// Completes an active pointer drag gesture at window coordinates `(x, y)`.
    pub fn handle_pointer_up(&mut self, x: i32, y: i32, width: u32, height: u32) {
        if self.drag_start.is_none() {
            return;
        }
        let (cx, cy) = match self.hit_test(x, y, width, height) {
            Some(HitRegion::Canvas { cx, cy }) => (cx, cy),
            _ => self.drag_last.unwrap_or((0, 0)),
        };
        self.canvas_pointer_up(cx, cy, self.drag_right_button);
    }

    // ---- Windows 7 Aero Scenic Ribbon RGBA32 Rendering ----

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let layout = self.compute_layout(width, height);

        // Workspace background (Windows 7 Aero Paint blue-gray #CFDCEF).
        fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: 0, w: w as i32, h: h as i32 },
            [0xCF, 0xDC, 0xEF, 0xFF],
        );

        if !self.full_screen {
            self.render_title_bar(&mut buf, w, h, &layout);
            self.render_tab_strip(&mut buf, w, h, &layout);
            if !self.ribbon_minimized {
                self.render_ribbon_body(&mut buf, w, h, &layout);
            }
        }

        self.render_workspace_and_canvas(&mut buf, w, h, &layout);

        if !self.full_screen && self.show_status_bar {
            self.render_status_bar(&mut buf, w, h, &layout);
        }

        if self.paint_menu_open {
            self.render_paint_menu(&mut buf, w, h, &layout);
        } else if self.brush_gallery_open {
            self.render_brush_gallery(&mut buf, w, h, &layout);
        }

        if let (Some(dlg), Some((ox, oy))) = (self.active_dialog.as_ref(), self.dialog_origin(width, height)) {
            self.render_modal_dialog(&mut buf, w, h, dlg, ox, oy);
        }

        buf
    }

    fn render_title_bar(&self, buf: &mut [u8], w: usize, h: usize, layout: &Win7PaintLayout) {
        // Aero glass title bar vertical gradient.
        fill_vgrad(
            buf,
            w,
            h,
            layout.title_bar,
            [0xC2, 0xDA, 0xF2, 0xFF],
            [0xA4, 0xC6, 0xE7, 0xFF],
        );
        // QAT buttons (Save, Undo, Redo).
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win7Aero,
            ThemePart::Button,
            ControlState::Normal,
            to_theme_rect(layout.qat_save),
            Some("S"),
            0,
        );
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win7Aero,
            ThemePart::Button,
            if self.can_undo() {
                ControlState::Normal
            } else {
                ControlState::Disabled
            },
            to_theme_rect(layout.qat_undo),
            Some("<"),
            0,
        );
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win7Aero,
            ThemePart::Button,
            if self.can_redo() {
                ControlState::Normal
            } else {
                ControlState::Disabled
            },
            to_theme_rect(layout.qat_redo),
            Some(">"),
            0,
        );
        let title = self.window_title();
        draw_theme_text_rgba32(
            buf,
            w,
            ThemeEra::Win7Aero,
            ControlState::Normal,
            84,
            7,
            &title,
            Some([0x14, 0x24, 0x3B, 0xFF]),
            layout.window_w - 12,
        );
    }

    fn render_tab_strip(&self, buf: &mut [u8], w: usize, h: usize, layout: &Win7PaintLayout) {
        fill_vgrad(
            buf,
            w,
            h,
            layout.tab_strip,
            [0xD8, 0xE6, 0xF6, 0xFF],
            [0xC6, 0xDA, 0xF0, 0xFF],
        );
        // Aero Blue Paint Application Button.
        fill_vgrad(
            buf,
            w,
            h,
            layout.paint_button,
            if self.paint_menu_open {
                [0x1A, 0x5B, 0xA8, 0xFF]
            } else {
                [0x33, 0x7A, 0xC6, 0xFF]
            },
            [0x19, 0x53, 0x99, 0xFF],
        );
        stroke_rect(buf, w, h, layout.paint_button, [0x15, 0x42, 0x8B, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            layout.paint_button.x + 8,
            layout.paint_button.y + 5,
            "Paint",
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::regular(11.0),
            layout.paint_button.x + layout.paint_button.w - 2,
        );

        // Home, View, and optional Text tabs via uxtheme Win7Aero TabItem.
        let home_state = if self.active_tab == RibbonTab::Home {
            ControlState::Pressed
        } else {
            ControlState::Normal
        };
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win7Aero,
            ThemePart::TabItem,
            home_state,
            to_theme_rect(layout.tab_home),
            Some("Home"),
            0,
        );
        let view_state = if self.active_tab == RibbonTab::View {
            ControlState::Pressed
        } else {
            ControlState::Normal
        };
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win7Aero,
            ThemePart::TabItem,
            view_state,
            to_theme_rect(layout.tab_view),
            Some("View"),
            0,
        );
        if let Some(text_rect) = layout.tab_text {
            let text_state = if self.active_tab == RibbonTab::Text {
                ControlState::Pressed
            } else {
                ControlState::Hot
            };
            draw_theme_background_rgba32(
                buf,
                w,
                h,
                ThemeEra::Win7Aero,
                ThemePart::TabItem,
                text_state,
                to_theme_rect(text_rect),
                Some("Text"),
                0,
            );
        }

        // Minimize ribbon button.
        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win7Aero,
            ThemePart::Button,
            ControlState::Normal,
            to_theme_rect(layout.ribbon_minimize),
            Some(if self.ribbon_minimized { "v" } else { "^" }),
            0,
        );
    }

    fn render_ribbon_body(&self, buf: &mut [u8], w: usize, h: usize, layout: &Win7PaintLayout) {
        // Windows 7 Scenic Ribbon body gradient.
        fill_vgrad(
            buf,
            w,
            h,
            layout.ribbon_body,
            [0xF6, 0xF9, 0xFD, 0xFF],
            [0xE2, 0xEC, 0xF7, 0xFF],
        );
        // Bottom separator border.
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: 0,
                y: layout.ribbon_body.y + layout.ribbon_body.h - 1,
                w: layout.window_w,
                h: 1,
            },
            [0x9B, 0xB5, 0xD3, 0xFF],
        );

        let label_y = layout.ribbon_body.y + layout.ribbon_body.h - 15;
        let label_col = [0x3E, 0x6A, 0xA0, 0xFF];

        match self.active_tab {
            RibbonTab::Home | RibbonTab::Text => {
                // Clipboard group: Paste clipboard icon + Cut (scissors) & Copy (dual sheets) mini icons.
                draw_win7_paste_button(buf, w, h, layout.home_paste, self.clipboard_rgba.is_some());
                draw_win7_cut_button(buf, w, h, layout.home_cut, self.selection_rect.is_some());
                draw_win7_copy_button(buf, w, h, layout.home_copy, self.selection_rect.is_some());
                draw_text_rgba32(buf, w, 24, label_y, "Clipboard", label_col, TextStyle::regular(10.0), 100);
                draw_ribbon_divider(buf, w, h, 100, layout.ribbon_body.y + 4, layout.ribbon_body.h - 8);

                // Image group.
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    if matches!(self.active_tool, PaintTool::SelectRect | PaintTool::SelectFreeform) {
                        ControlState::Pressed
                    } else {
                        ControlState::Normal
                    },
                    to_theme_rect(layout.home_select),
                    Some("Select"),
                    0,
                );
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    if self.selection_rect.is_some() {
                        ControlState::Normal
                    } else {
                        ControlState::Disabled
                    },
                    to_theme_rect(layout.home_crop),
                    Some("Crop"),
                    0,
                );
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(layout.home_resize),
                    Some("Resize"),
                    0,
                );
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(layout.home_rotate),
                    Some("Rotate"),
                    0,
                );
                draw_text_rgba32(buf, w, 138, label_y, "Image", label_col, TextStyle::regular(10.0), 206);
                draw_ribbon_divider(buf, w, h, 208, layout.ribbon_body.y + 4, layout.ribbon_body.h - 8);

                // Tools group (6 tools with crisp anti-aliased 14-16px glyphs & rounded Aero pills).
                for &(tool, rect) in &layout.tool_buttons {
                    let is_sel = self.active_tool == tool;
                    let fill_col = if is_sel {
                        [0xC9, 0xE2, 0xFC, 0xFF]
                    } else {
                        [0xF7, 0xFA, 0xFE, 0xFF]
                    };
                    let border_col = if is_sel {
                        [0x33, 0x99, 0xFF, 0xFF]
                    } else {
                        [0xB9, 0xCB, 0xDF, 0xFF]
                    };
                    draw_aa_rounded_rect(
                        buf,
                        w,
                        h,
                        rect.x as f32,
                        rect.y as f32,
                        (rect.x + rect.w - 1) as f32,
                        (rect.y + rect.h - 1) as f32,
                        3.5,
                        0.6,
                        Some(border_col),
                        Some(fill_col),
                    );
                    draw_win7_tool_icon(buf, w, h, tool, rect);
                }
                draw_text_rgba32(buf, w, 236, label_y, "Tools", label_col, TextStyle::regular(10.0), 292);
                draw_ribbon_divider(buf, w, h, 294, layout.ribbon_body.y + 4, layout.ribbon_body.h - 8);

                // Brushes button with rounded pill & crisp brush icon.
                let brush_sel = self.active_tool == PaintTool::Brush || self.brush_gallery_open;
                draw_aa_rounded_rect(
                    buf,
                    w,
                    h,
                    layout.brushes_button.x as f32,
                    layout.brushes_button.y as f32,
                    (layout.brushes_button.x + layout.brushes_button.w - 1) as f32,
                    (layout.brushes_button.y + layout.brushes_button.h - 1) as f32,
                    4.0,
                    0.6,
                    Some(if brush_sel {
                        [0x33, 0x99, 0xFF, 0xFF]
                    } else {
                        [0xB9, 0xCB, 0xDF, 0xFF]
                    }),
                    Some(if brush_sel {
                        [0xC9, 0xE2, 0xFC, 0xFF]
                    } else {
                        [0xF7, 0xFA, 0xFE, 0xFF]
                    }),
                );
                draw_win7_tool_icon(
                    buf,
                    w,
                    h,
                    PaintTool::Brush,
                    PxRect {
                        x: layout.brushes_button.x + 12,
                        y: layout.brushes_button.y + 8,
                        w: 24,
                        h: 24,
                    },
                );
                draw_text_rgba32(
                    buf,
                    w,
                    layout.brushes_button.x + 8,
                    layout.brushes_button.y + 40,
                    "Brush",
                    [0x1E, 0x39, 0x5B, 0xFF],
                    TextStyle::regular(10.0),
                    layout.brushes_button.x + layout.brushes_button.w - 2,
                );
                draw_text_rgba32(buf, w, 302, label_y, "Brushes", label_col, TextStyle::regular(10.0), 350);
                draw_ribbon_divider(buf, w, h, 350, layout.ribbon_body.y + 4, layout.ribbon_body.h - 8);

                // Shapes gallery (all 23 shapes rendered with crisp anti-aliased glyphs).
                for &(shape, rect) in &layout.shape_cells {
                    let is_sel = self.active_tool == PaintTool::Shape && self.active_shape == shape;
                    draw_aa_rounded_rect(
                        buf,
                        w,
                        h,
                        rect.x as f32,
                        rect.y as f32,
                        (rect.x + rect.w - 1) as f32,
                        (rect.y + rect.h - 1) as f32,
                        2.5,
                        0.55,
                        Some(if is_sel {
                            [0x33, 0x99, 0xFF, 0xFF]
                        } else {
                            [0xC2, 0xD2, 0xE4, 0xFF]
                        }),
                        Some(if is_sel {
                            [0xC9, 0xE2, 0xFC, 0xFF]
                        } else {
                            [0xFA, 0xFC, 0xFF, 0xFF]
                        }),
                    );
                    let glyph_col = if is_sel {
                        [0x0E, 0x3D, 0x7A, 0xFF]
                    } else {
                        [0x2C, 0x4E, 0x78, 0xFF]
                    };
                    render_win7_shape_aa(
                        buf,
                        w,
                        h,
                        shape,
                        (rect.x + 3) as f32,
                        (rect.y + 3) as f32,
                        (rect.x + rect.w - 4) as f32,
                        (rect.y + rect.h - 4) as f32,
                        0.65,
                        Some(glyph_col),
                        None,
                    );
                }
                draw_text_rgba32(buf, w, 408, label_y, "Shapes", label_col, TextStyle::regular(10.0), 500);
                draw_ribbon_divider(buf, w, h, 504, layout.ribbon_body.y + 4, layout.ribbon_body.h - 8);

                // Size selector: 4 graduated horizontal stroke-thickness bars (1px, 3px, 5px, 8px)
                // with active selection highlight.
                draw_win7_size_selector(buf, w, h, layout.size_button, self.stroke_width_px);
                draw_text_rgba32(buf, w, 518, label_y, "Size", label_col, TextStyle::regular(10.0), 550);
                draw_ribbon_divider(buf, w, h, 552, layout.ribbon_body.y + 4, layout.ribbon_body.h - 8);

                // Colors group: Color 1, Color 2, 30 swatches, Edit colors.
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    if self.active_color_slot == ColorSlot::Color1 {
                        ControlState::Pressed
                    } else {
                        ControlState::Normal
                    },
                    to_theme_rect(layout.color1_button),
                    Some("C1"),
                    0,
                );
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: layout.color1_button.x + 8,
                        y: layout.color1_button.y + 6,
                        w: 24,
                        h: 22,
                    },
                    self.color1,
                );
                stroke_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: layout.color1_button.x + 8,
                        y: layout.color1_button.y + 6,
                        w: 24,
                        h: 22,
                    },
                    [0x60, 0x60, 0x60, 0xFF],
                );

                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    if self.active_color_slot == ColorSlot::Color2 {
                        ControlState::Pressed
                    } else {
                        ControlState::Normal
                    },
                    to_theme_rect(layout.color2_button),
                    Some("C2"),
                    0,
                );
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: layout.color2_button.x + 8,
                        y: layout.color2_button.y + 6,
                        w: 24,
                        h: 22,
                    },
                    self.color2,
                );
                stroke_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: layout.color2_button.x + 8,
                        y: layout.color2_button.y + 6,
                        w: 24,
                        h: 22,
                    },
                    [0x60, 0x60, 0x60, 0xFF],
                );

                for &(idx, rect) in &layout.palette_swatches {
                    if rect.x + rect.w < layout.window_w {
                        fill_rect(buf, w, h, rect, self.palette[idx]);
                        stroke_rect(buf, w, h, rect, [0x88, 0x99, 0xAA, 0xFF]);
                    }
                }
                if layout.edit_colors_button.x + layout.edit_colors_button.w < layout.window_w {
                    draw_theme_background_rgba32(
                        buf,
                        w,
                        h,
                        ThemeEra::Win7Aero,
                        ThemePart::Button,
                        ControlState::Normal,
                        to_theme_rect(layout.edit_colors_button),
                        Some("Edit"),
                        0,
                    );
                }
                draw_text_rgba32(buf, w, 720, label_y, "Colors", label_col, TextStyle::regular(10.0), layout.window_w - 4);
            }
            RibbonTab::View => {
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(layout.view_zoom_in),
                    Some("Zoom+"),
                    0,
                );
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(layout.view_zoom_out),
                    Some("Zoom-"),
                    0,
                );
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(layout.view_zoom_100),
                    Some("100%"),
                    0,
                );
                draw_text_rgba32(buf, w, 64, label_y, "Zoom", label_col, TextStyle::regular(10.0), 156);
                draw_ribbon_divider(buf, w, h, 160, layout.ribbon_body.y + 4, layout.ribbon_body.h - 8);

                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::CheckBox,
                    if self.show_rulers {
                        ControlState::Checked
                    } else {
                        ControlState::Normal
                    },
                    to_theme_rect(layout.view_rulers),
                    Some("Rulers"),
                    0,
                );
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::CheckBox,
                    if self.show_gridlines {
                        ControlState::Checked
                    } else {
                        ControlState::Normal
                    },
                    to_theme_rect(layout.view_gridlines),
                    Some("Gridlines"),
                    0,
                );
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::CheckBox,
                    if self.show_status_bar {
                        ControlState::Checked
                    } else {
                        ControlState::Normal
                    },
                    to_theme_rect(layout.view_statusbar),
                    Some("Status bar"),
                    0,
                );
                draw_text_rgba32(buf, w, 180, label_y, "Show or hide", label_col, TextStyle::regular(10.0), 266);
                draw_ribbon_divider(buf, w, h, 268, layout.ribbon_body.y + 4, layout.ribbon_body.h - 8);

                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    ControlState::Normal,
                    to_theme_rect(layout.view_fullscreen),
                    Some("Full"),
                    0,
                );
                draw_theme_background_rgba32(
                    buf,
                    w,
                    h,
                    ThemeEra::Win7Aero,
                    ThemePart::Button,
                    if self.zoom_tenths > 1000 {
                        if self.show_thumbnail {
                            ControlState::Pressed
                        } else {
                            ControlState::Normal
                        }
                    } else {
                        ControlState::Disabled
                    },
                    to_theme_rect(layout.view_thumbnail),
                    Some("Thumb"),
                    0,
                );
                draw_text_rgba32(buf, w, 316, label_y, "Display", label_col, TextStyle::regular(10.0), 400);
            }
        }
    }

    fn render_workspace_and_canvas(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &Win7PaintLayout,
    ) {
        if self.show_rulers {
            let top_ruler = PxRect {
                x: layout.workspace.x + 20,
                y: layout.workspace.y,
                w: layout.workspace.w - 20,
                h: 20,
            };
            let left_ruler = PxRect {
                x: layout.workspace.x,
                y: layout.workspace.y + 20,
                w: 20,
                h: layout.workspace.h - 20,
            };
            fill_rect(buf, w, h, top_ruler, [0xF5, 0xF7, 0xFA, 0xFF]);
            fill_rect(buf, w, h, left_ruler, [0xF5, 0xF7, 0xFA, 0xFF]);
            for tx in (0..top_ruler.w).step_by(10) {
                let tick_h = if tx % 50 == 0 { 10 } else { 5 };
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: top_ruler.x + tx,
                        y: top_ruler.y + top_ruler.h - tick_h,
                        w: 1,
                        h: tick_h,
                    },
                    [0x7A, 0x8A, 0x99, 0xFF],
                );
            }
            for ty in (0..left_ruler.h).step_by(10) {
                let tick_w = if ty % 50 == 0 { 10 } else { 5 };
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: left_ruler.x + left_ruler.w - tick_w,
                        y: left_ruler.y + ty,
                        w: tick_w,
                        h: 1,
                    },
                    [0x7A, 0x8A, 0x99, 0xFF],
                );
            }
        }

        // Subtle Aero drop shadow behind the canvas.
        let cv = layout.canvas_viewport;
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: cv.x + 3, y: cv.y + 3, w: cv.w, h: cv.h },
            [0xAE, 0xBE, 0xD2, 0xFF],
        );

        // Blit scaled pixel canvas.
        let x0 = cv.x.max(0);
        let y0 = cv.y.max(0);
        let x1 = (cv.x + cv.w).min(w as i32);
        let y1 = (cv.y + cv.h).min(h as i32);
        for py in y0..y1 {
            let cy = (((py - cv.y) as u64 * 1000) / self.zoom_tenths as u64)
                .min(self.canvas_height.saturating_sub(1) as u64) as u32;
            for px in x0..x1 {
                let cx = (((px - cv.x) as u64 * 1000) / self.zoom_tenths as u64)
                    .min(self.canvas_width.saturating_sub(1) as u64) as u32;
                if let Some(col) = self.get_pixel(cx, cy) {
                    let dst = ((py as usize) * w + (px as usize)) * 4;
                    buf[dst..dst + 4].copy_from_slice(&col);
                }
            }
        }

        // Optional gridlines when enabled and zoom >= 200%.
        if self.show_gridlines && self.zoom_tenths >= 2000 {
            let step = ((self.zoom_tenths / 1000) as i32).max(2);
            let grid_col = [0xC8, 0xD2, 0xDC, 0xFF];
            let mut gx = cv.x + step;
            while gx < cv.x + cv.w {
                fill_rect(buf, w, h, PxRect { x: gx, y: cv.y, w: 1, h: cv.h }, grid_col);
                gx += step;
            }
            let mut gy = cv.y + step;
            while gy < cv.y + cv.h {
                fill_rect(buf, w, h, PxRect { x: cv.x, y: gy, w: cv.w, h: 1 }, grid_col);
                gy += step;
            }
        }

        stroke_rect(buf, w, h, cv, [0x89, 0x9D, 0xB6, 0xFF]);

        let draw_dashed_canvas_rect = |buf: &mut [u8], rect: PxRect| {
            let sx0 = cv.x + ((rect.x as i64 * self.zoom_tenths as i64) / 1000) as i32;
            let sy0 = cv.y + ((rect.y as i64 * self.zoom_tenths as i64) / 1000) as i32;
            let sx1 = cv.x + (((rect.x + rect.w) as i64 * self.zoom_tenths as i64) / 1000) as i32 - 1;
            let sy1 = cv.y + (((rect.y + rect.h) as i64 * self.zoom_tenths as i64) / 1000) as i32 - 1;
            let mut put_dash = |px: i32, py: i32| {
                if px >= cv.x && py >= cv.y && px < cv.x + cv.w && py < cv.y + cv.h
                    && px >= 0 && py >= 0 && (px as usize) < w && (py as usize) < h
                {
                    let c = if ((px + py) / 3) % 2 == 0 {
                        [0x1E, 0x4E, 0x8C, 0xFF]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    };
                    let idx = ((py as usize) * w + (px as usize)) * 4;
                    buf[idx..idx + 4].copy_from_slice(&c);
                }
            };
            for px in sx0..=sx1 {
                put_dash(px, sy0);
                put_dash(px, sy1);
            }
            for py in sy0..=sy1 {
                put_dash(sx0, py);
                put_dash(sx1, py);
            }
        };

        if let Some(sel) = self.selection_rect {
            draw_dashed_canvas_rect(buf, sel);
        }

        if let Some(ref tb) = self.active_text {
            let sx0 = (cv.x + ((tb.rect.x as i64 * self.zoom_tenths as i64) / 1000) as i32)
                .clamp(cv.x, cv.x + cv.w);
            let sy0 = (cv.y + ((tb.rect.y as i64 * self.zoom_tenths as i64) / 1000) as i32)
                .clamp(cv.y, cv.y + cv.h);
            let sx1 = (cv.x + (((tb.rect.x + tb.rect.w) as i64 * self.zoom_tenths as i64) / 1000) as i32)
                .clamp(sx0, cv.x + cv.w);
            let sy1 = (cv.y + (((tb.rect.y + tb.rect.h) as i64 * self.zoom_tenths as i64) / 1000) as i32)
                .clamp(sy0, cv.y + cv.h);
            if self.text_state.opaque_background {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: sx0,
                        y: sy0,
                        w: sx1 - sx0,
                        h: sy1 - sy0,
                    },
                    self.color2,
                );
            }
            let scale = (self.zoom_tenths as f32 / 1000.0).max(0.25);
            let style = TextStyle {
                size_px: (self.text_state.font_size as f32 * scale).clamp(8.0, 96.0),
                bold: self.text_state.bold,
                italic: self.text_state.italic,
                mono: false,
            };
            let color = if tb.right_button { self.color2 } else { self.color1 };
            let line_h = (style.size_px.round() as i32).max(10) + 2;
            for (i, line) in tb.text.split('\n').enumerate() {
                let ly = sy0 + 2 + (i as i32) * line_h;
                if ly >= sy1 {
                    break;
                }
                draw_text_rgba32(buf, w, sx0 + 2, ly, line, color, style, (sx1 - 2).max(sx0 + 2));
            }
            draw_dashed_canvas_rect(buf, tb.rect);
        }
    }

    fn render_status_bar(&self, buf: &mut [u8], w: usize, h: usize, layout: &Win7PaintLayout) {
        fill_vgrad(
            buf,
            w,
            h,
            layout.status_bar,
            [0xF0, 0xF4, 0xFA, 0xFF],
            [0xE1, 0xE8, 0xF2, 0xFF],
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: 0, y: layout.status_bar.y, w: layout.window_w, h: 1 },
            [0xB5, 0xC4, 0xD8, 0xFF],
        );

        let text_y = layout.status_bar.y + 6;
        let text_col = [0x22, 0x33, 0x48, 0xFF];
        if let Some((cx, cy)) = self.cursor_canvas_pos {
            let coords = format!("{}, {}px", cx, cy);
            draw_text_rgba32(buf, w, 10, text_y, &coords, text_col, TextStyle::regular(11.0), 140);
        }
        if let Some(sel) = self.selection_rect {
            let sel_txt = format!("{} x {}px", sel.w, sel.h);
            draw_text_rgba32(buf, w, 150, text_y, &sel_txt, text_col, TextStyle::regular(11.0), 270);
        }
        let dim_txt = format!("{} x {}px", self.canvas_width, self.canvas_height);
        draw_text_rgba32(buf, w, 280, text_y, &dim_txt, text_col, TextStyle::regular(11.0), 420);

        // Zoom readout + Aero zoom slider.
        let zoom_lbl = self.zoom_percent_label();
        draw_text_rgba32(
            buf,
            w,
            layout.status_zoom_out.x - 44,
            text_y,
            &zoom_lbl,
            text_col,
            TextStyle::regular(11.0),
            layout.status_zoom_out.x - 4,
        );

        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win7Aero,
            ThemePart::Button,
            ControlState::Normal,
            to_theme_rect(layout.status_zoom_out),
            Some("-"),
            0,
        );

        // Slider groove + 100% center notch + glossy Aero blue thumb.
        let sl = layout.status_zoom_slider;
        let track_y = sl.y + sl.h / 2 - 1;
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: sl.x + 2, y: track_y, w: sl.w - 4, h: 3 },
            [0xA4, 0xB7, 0xCC, 0xFF],
        );
        // 100% center tick mark.
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: sl.x + sl.w / 2, y: sl.y + 2, w: 1, h: sl.h - 4 },
            [0x6A, 0x82, 0x9E, 0xFF],
        );
        let norm = self.zoom_slider_normalized();
        let thumb_x = sl.x + ((norm * (sl.w - 10) as f32).round() as i32);
        let thumb_rect = PxRect { x: thumb_x, y: sl.y + 2, w: 10, h: sl.h - 4 };
        fill_vgrad(
            buf,
            w,
            h,
            thumb_rect,
            [0x66, 0xB2, 0xF5, 0xFF],
            [0x24, 0x6F, 0xBD, 0xFF],
        );
        stroke_rect(buf, w, h, thumb_rect, [0x17, 0x4A, 0x82, 0xFF]);

        draw_theme_background_rgba32(
            buf,
            w,
            h,
            ThemeEra::Win7Aero,
            ThemePart::Button,
            ControlState::Normal,
            to_theme_rect(layout.status_zoom_in),
            Some("+"),
            0,
        );
    }

    fn render_paint_menu(&self, buf: &mut [u8], w: usize, h: usize, layout: &Win7PaintLayout) {
        let p = layout.paint_menu_panel;
        fill_rect(buf, w, h, p, [0xFA, 0xFC, 0xFF, 0xFF]);
        stroke_rect(buf, w, h, p, [0x82, 0x9B, 0xB8, 0xFF]);

        // Right-hand Recent Pictures pane.
        let recent_pane = PxRect {
            x: p.x + 178,
            y: p.y + 4,
            w: (p.w - 182).max(10),
            h: p.h - 8,
        };
        fill_rect(buf, w, h, recent_pane, [0xF2, 0xF5, 0xFA, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            recent_pane.x + 6,
            recent_pane.y + 6,
            "Recent Pictures",
            [0x1E, 0x39, 0x5B, 0xFF],
            TextStyle::regular(11.0),
            recent_pane.x + recent_pane.w - 4,
        );
        if self.recent_pictures.is_empty() {
            draw_text_rgba32(
                buf,
                w,
                recent_pane.x + 8,
                recent_pane.y + 26,
                "(No recent pictures)",
                [0x6E, 0x76, 0x82, 0xFF],
                TextStyle::regular(11.0),
                recent_pane.x + recent_pane.w - 4,
            );
        }
        for (i, path) in self.recent_pictures.iter().enumerate() {
            let short = path.rsplit('\\').next().unwrap_or(path);
            let label = format!("{} {}", i + 1, short);
            draw_text_rgba32(
                buf,
                w,
                recent_pane.x + 8,
                recent_pane.y + 26 + (i as i32) * 18,
                &label,
                [0x22, 0x22, 0x22, 0xFF],
                TextStyle::regular(11.0),
                recent_pane.x + recent_pane.w - 4,
            );
        }

        // Left-hand Paint command items.
        for &(_, text, rect) in &layout.paint_menu_items {
            if rect.y + rect.h <= p.y + p.h {
                let clean = text.replace('&', "");
                draw_text_rgba32(
                    buf,
                    w,
                    rect.x + 8,
                    rect.y + 6,
                    &clean,
                    [0x15, 0x22, 0x33, 0xFF],
                    TextStyle::regular(11.0),
                    rect.x + rect.w - 4,
                );
            }
        }
    }

    fn render_brush_gallery(&self, buf: &mut [u8], w: usize, h: usize, layout: &Win7PaintLayout) {
        let p = layout.brush_gallery_panel;
        fill_rect(buf, w, h, p, [0xFC, 0xFD, 0xFF, 0xFF]);
        stroke_rect(buf, w, h, p, [0x7C, 0x97, 0xB8, 0xFF]);
        for &(bk, rect) in &layout.brush_gallery_items {
            let st = if self.active_brush == bk {
                ControlState::Pressed
            } else {
                ControlState::Normal
            };
            draw_theme_background_rgba32(
                buf,
                w,
                h,
                ThemeEra::Win7Aero,
                ThemePart::Button,
                st,
                to_theme_rect(rect),
                Some(&bk.display_name()[..3]),
                0,
            );
        }
    }

    fn render_modal_dialog(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        dlg: &RecompDialogTree,
        ox: i32,
        oy: i32,
    ) {
        let dw = dlg.client_size.w.max(120);
        let dh = dlg.client_size.h.max(60);
        let frame = PxRect { x: ox - 2, y: oy - 2, w: dw + 4, h: dh + 30 };
        fill_rect(buf, w, h, frame, [0xF0, 0xF0, 0xF0, 0xFF]);
        stroke_rect(buf, w, h, frame, [0x50, 0x74, 0x9C, 0xFF]);

        // Aero dialog title bar.
        let title_rect = PxRect { x: ox, y: oy, w: dw, h: 24 };
        fill_vgrad(
            buf,
            w,
            h,
            title_rect,
            [0xC2, 0xDA, 0xF2, 0xFF],
            [0x9D, 0xC1, 0xE4, 0xFF],
        );
        draw_text_rgba32(
            buf,
            w,
            ox + 8,
            oy + 6,
            &dlg.title,
            [0x10, 0x20, 0x35, 0xFF],
            TextStyle::regular(11.0),
            ox + dw - 6,
        );

        let body = dlg.render_rgba32(dw as u32, dh as u32, [0xF0, 0xF0, 0xF0, 0xFF]);
        for dy in 0..dh {
            let dst_y = oy + 26 + dy;
            if dst_y < 0 || dst_y >= h as i32 {
                continue;
            }
            for dx in 0..dw {
                let dst_x = ox + dx;
                if dst_x < 0 || dst_x >= w as i32 {
                    continue;
                }
                let src_i = ((dy as usize) * (dw as usize) + (dx as usize)) * 4;
                let dst_i = ((dst_y as usize) * w + (dst_x as usize)) * 4;
                buf[dst_i..dst_i + 4].copy_from_slice(&body[src_i..src_i + 4]);
            }
        }
    }
}

fn to_theme_rect(r: PxRect) -> ThemeRect {
    ThemeRect::new(r.x, r.y, r.w, r.h)
}

fn set_checked(tree: &mut RecompDialogTree, id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == id) {
        c.checked = checked;
    }
}

fn toggle_checked(tree: &mut RecompDialogTree, id: u32) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == id) {
        c.checked = !c.checked;
    }
}

fn is_checked(tree: &RecompDialogTree, id: u32) -> bool {
    tree.children
        .iter()
        .find(|c| c.control_id == id)
        .map(|c| c.checked)
        .unwrap_or(false)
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

fn fill_vgrad(buf: &mut [u8], w: usize, h: usize, r: PxRect, top: [u8; 4], bot: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    let denom = (r.h - 1).max(1) as f32;
    for y in y0..y1 {
        let t = ((y as i32 - r.y) as f32 / denom).clamp(0.0, 1.0);
        let col = [
            (top[0] as f32 + (bot[0] as f32 - top[0] as f32) * t).round() as u8,
            (top[1] as f32 + (bot[1] as f32 - top[1] as f32) * t).round() as u8,
            (top[2] as f32 + (bot[2] as f32 - top[2] as f32) * t).round() as u8,
            0xFF,
        ];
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
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

fn draw_ribbon_divider(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, height: i32) {
    fill_rect(buf, w, h, PxRect { x, y, w: 1, h: height }, [0xC5, 0xD4, 0xE6, 0xFF]);
    fill_rect(buf, w, h, PxRect { x: x + 1, y, w: 1, h: height }, [0xF7, 0xFA, 0xFE, 0xFF]);
}

#[inline]
fn blend_pixel_aa(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, col: [u8; 4], cov: f32) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 || cov <= 0.001 {
        return;
    }
    let alpha = ((col[3] as f32 / 255.0) * cov.clamp(0.0, 1.0)).clamp(0.0, 1.0);
    let idx = (y as usize * w + x as usize) * 4;
    if idx + 3 >= buf.len() {
        return;
    }
    let inv = 1.0 - alpha;
    buf[idx] = (col[0] as f32 * alpha + buf[idx] as f32 * inv).round() as u8;
    buf[idx + 1] = (col[1] as f32 * alpha + buf[idx + 1] as f32 * inv).round() as u8;
    buf[idx + 2] = (col[2] as f32 * alpha + buf[idx + 2] as f32 * inv).round() as u8;
    buf[idx + 3] = 0xFF;
}

#[inline]
fn dist_to_segment(px: f32, py: f32, x0: f32, y0: f32, x1: f32, y1: f32) -> f32 {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let len2 = dx * dx + dy * dy;
    if len2 <= 1e-6 {
        return (px - x0).hypot(py - y0);
    }
    let t = (((px - x0) * dx + (py - y0) * dy) / len2).clamp(0.0, 1.0);
    let proj_x = x0 + t * dx;
    let proj_y = y0 + t * dy;
    (px - proj_x).hypot(py - proj_y)
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_segment(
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
            let d = dist_to_segment(px, py, x0, y0, x1, y1);
            let cov = (half_w + 0.5 - d).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_aa(buf, w, h, x, y, col, cov);
            }
        }
    }
}

fn draw_aa_polyline(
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
                let d = dist_to_segment(px, py, seg[0].0, seg[0].1, seg[1].0, seg[1].1);
                if d < min_d {
                    min_d = d;
                }
            }
            let cov = (half_w + 0.5 - min_d).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_aa(buf, w, h, x, y, col, cov);
            }
        }
    }
}

fn point_in_polygon(px: f32, py: f32, pts: &[(f32, f32)]) -> bool {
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
fn draw_aa_polygon(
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
                let d = dist_to_segment(px, py, x0, y0, x1, y1);
                if d < min_d {
                    min_d = d;
                }
            }
            if let Some(fc) = fill {
                let inside = point_in_polygon(px, py, pts);
                let sd = if inside { -min_d } else { min_d };
                let fcov = (0.5 - sd).clamp(0.0, 1.0);
                if fcov > 0.0 {
                    blend_pixel_aa(buf, w, h, x, y, fc, fcov);
                }
            }
            if let Some(oc) = outline {
                let scov = (half_w + 0.5 - min_d).clamp(0.0, 1.0);
                if scov > 0.0 {
                    blend_pixel_aa(buf, w, h, x, y, oc, scov);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_ellipse(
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
                    blend_pixel_aa(buf, w, h, x, y, fc, fcov);
                }
            }
            if let Some(oc) = outline {
                let scov = (half_w + 0.5 - sd.abs()).clamp(0.0, 1.0);
                if scov > 0.0 {
                    blend_pixel_aa(buf, w, h, x, y, oc, scov);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_aa_rounded_rect(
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
                    blend_pixel_aa(buf, w, h, x, y, fc, fcov);
                }
            }
            if let Some(oc) = outline {
                let scov = (half_w + 0.5 - sd.abs()).clamp(0.0, 1.0);
                if scov > 0.0 {
                    blend_pixel_aa(buf, w, h, x, y, oc, scov);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn render_win7_shape_aa(
    buf: &mut [u8],
    w: usize,
    h: usize,
    shape: ShapeKind,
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
        ShapeKind::Line => {
            if let Some(oc) = outline {
                draw_aa_segment(buf, w, h, x0, y0, x1, y1, half_w, oc);
            }
        }
        ShapeKind::Curve => {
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
                draw_aa_polyline(buf, w, h, &pts, half_w, oc);
            }
        }
        ShapeKind::Oval => {
            draw_aa_ellipse(buf, w, h, min_x, min_y, max_x, max_y, half_w, outline, fill);
        }
        ShapeKind::Rectangle => {
            draw_aa_rounded_rect(buf, w, h, min_x, min_y, max_x, max_y, 0.0, half_w, outline, fill);
        }
        ShapeKind::RoundedRectangle => {
            let radius = (bw.min(bh) * 0.24).clamp(1.5, 22.0);
            draw_aa_rounded_rect(buf, w, h, min_x, min_y, max_x, max_y, radius, half_w, outline, fill);
        }
        ShapeKind::Triangle => {
            let pts = [(cx, min_y), (max_x, max_y), (min_x, max_y)];
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::RightTriangle => {
            let pts = [(min_x, min_y), (max_x, max_y), (min_x, max_y)];
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::Diamond => {
            let pts = [(cx, min_y), (max_x, cy), (cx, max_y), (min_x, cy)];
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::Polygon | ShapeKind::Pentagon => {
            let rx = bw * 0.5;
            let ry = bh * 0.5;
            let mut pts = Vec::with_capacity(5);
            for i in 0..5 {
                let a = -std::f32::consts::FRAC_PI_2 + (i as f32) * std::f32::consts::TAU / 5.0;
                pts.push((cx + rx * a.cos(), cy + ry * a.sin()));
            }
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::Hexagon => {
            let rx = bw * 0.5;
            let ry = bh * 0.5;
            let mut pts = Vec::with_capacity(6);
            for i in 0..6 {
                let a = -std::f32::consts::FRAC_PI_2 + (i as f32) * std::f32::consts::TAU / 6.0;
                pts.push((cx + rx * a.cos(), cy + ry * a.sin()));
            }
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::RightArrow => {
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
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::LeftArrow => {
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
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::UpArrow => {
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
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::DownArrow => {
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
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::FourPointStar | ShapeKind::FivePointStar | ShapeKind::SixPointStar => {
            let tips = match shape {
                ShapeKind::FourPointStar => 4,
                ShapeKind::FivePointStar => 5,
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
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::RoundedRectCallout => {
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
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::OvalCallout => {
            let body_h = bh * 0.72;
            let rx = bw * 0.5;
            let ry = body_h * 0.5;
            let ocy = min_y + ry;
            let mut pts = Vec::with_capacity(24);
            for i in 0..20 {
                let a = (i as f32 / 20.0) * std::f32::consts::TAU;
                // Insert speech tail around bottom-left (angle ~ 2.1..2.4 rad).
                if i == 7 {
                    pts.push((min_x + bw * 0.20, max_y));
                }
                pts.push((cx + rx * a.cos(), ocy + ry * a.sin()));
            }
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::CloudCallout => {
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
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
            // Two small thought bubbles leading toward bottom-left.
            let b1r = (bw.min(bh) * 0.065).clamp(1.2, 7.0);
            let b2r = (bw.min(bh) * 0.04).clamp(1.0, 4.5);
            draw_aa_ellipse(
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
            draw_aa_ellipse(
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
        ShapeKind::Heart => {
            let mut pts = Vec::with_capacity(24);
            for i in 0..24 {
                let t = (i as f32 / 24.0) * std::f32::consts::TAU;
                let hx = 16.0 * t.sin().powi(3);
                let hy = -(13.0 * t.cos()
                    - 5.0 * (2.0 * t).cos()
                    - 2.0 * (3.0 * t).cos()
                    - (4.0 * t).cos());
                pts.push((cx + (hx / 17.0) * (bw * 0.5), cy + (hy / 16.0) * (bh * 0.48)));
            }
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
        ShapeKind::Lightning => {
            let pts = [
                (min_x + bw * 0.58, min_y),
                (min_x + bw * 0.18, min_y + bh * 0.52),
                (min_x + bw * 0.48, min_y + bh * 0.52),
                (min_x + bw * 0.34, max_y),
                (min_x + bw * 0.84, min_y + bh * 0.42),
                (min_x + bw * 0.54, min_y + bh * 0.42),
            ];
            draw_aa_polygon(buf, w, h, &pts, half_w, outline, fill);
        }
    }
}

fn draw_win7_tool_icon(buf: &mut [u8], w: usize, h: usize, tool: PaintTool, rect: PxRect) {
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let ink = [0x1F, 0x39, 0x5A, 0xFF];
    match tool {
        PaintTool::Pencil => {
            // Angled yellow pencil with graphite tip.
            draw_aa_segment(buf, w, h, cx - 4.0, cy + 4.0, cx + 4.5, cy - 4.5, 2.0, [0xE6, 0xB4, 0x22, 0xFF]);
            draw_aa_segment(buf, w, h, cx - 4.0, cy + 4.0, cx + 4.5, cy - 4.5, 0.55, ink);
            draw_aa_segment(buf, w, h, cx - 6.0, cy + 6.0, cx - 3.5, cy + 3.5, 0.9, ink);
        }
        PaintTool::FillWithColor => {
            // Tilted paint bucket + blue paint drop.
            let bucket = [
                (cx - 5.0, cy - 1.0),
                (cx + 1.0, cy - 6.0),
                (cx + 6.0, cy - 1.0),
                (cx, cy + 4.5),
            ];
            draw_aa_polygon(buf, w, h, &bucket, 0.7, Some(ink), Some([0xD4, 0xE2, 0xF2, 0xFF]));
            draw_aa_ellipse(buf, w, h, cx - 6.5, cy + 1.0, cx - 2.5, cy + 6.5, 0.4, None, Some([0x24, 0x7A, 0xE0, 0xFF]));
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
            draw_aa_polygon(buf, w, h, &body, 0.65, Some(ink), Some([0xF2, 0xA8, 0xB8, 0xFF]));
            draw_aa_segment(buf, w, h, cx - 2.0, cy - 1.0, cx + 2.5, cy + 2.5, 0.6, ink);
        }
        PaintTool::ColorPicker => {
            draw_aa_segment(buf, w, h, cx - 5.0, cy + 5.0, cx + 2.0, cy - 2.0, 1.3, [0x6A, 0x8C, 0xB0, 0xFF]);
            draw_aa_segment(buf, w, h, cx - 5.5, cy + 5.5, cx - 3.5, cy + 3.5, 0.7, ink);
            draw_aa_segment(buf, w, h, cx + 1.5, cy - 1.5, cx + 5.0, cy - 5.0, 2.1, ink);
        }
        PaintTool::Magnifier => {
            draw_aa_ellipse(
                buf,
                w,
                h,
                cx - 6.0,
                cy - 6.0,
                cx + 2.5,
                cy + 2.5,
                0.9,
                Some(ink),
                Some([0xD4, 0xEC, 0xFF, 0xFF]),
            );
            draw_aa_segment(buf, w, h, cx + 1.5, cy + 1.5, cx + 6.0, cy + 6.0, 1.2, ink);
        }
        PaintTool::Brush => {
            draw_aa_segment(buf, w, h, cx - 1.0, cy + 1.0, cx + 5.5, cy - 5.5, 1.4, [0x9C, 0x5B, 0x26, 0xFF]);
            draw_aa_ellipse(
                buf,
                w,
                h,
                cx - 6.5,
                cy + 0.5,
                cx - 0.5,
                cy + 6.5,
                0.6,
                Some(ink),
                Some([0x24, 0x7A, 0xE0, 0xFF]),
            );
        }
        _ => {}
    }
}

fn draw_win7_paste_button(buf: &mut [u8], w: usize, h: usize, rect: PxRect, enabled: bool) {
    let fill = if enabled {
        [0xF7, 0xFA, 0xFE, 0xFF]
    } else {
        [0xF0, 0xF4, 0xFA, 0xFF]
    };
    let border = if enabled {
        [0xB9, 0xCB, 0xDF, 0xFF]
    } else {
        [0xCC, 0xD6, 0xE2, 0xFF]
    };
    draw_aa_rounded_rect(
        buf,
        w,
        h,
        rect.x as f32,
        rect.y as f32,
        (rect.x + rect.w - 1) as f32,
        (rect.y + rect.h - 1) as f32,
        3.5,
        0.6,
        Some(border),
        Some(fill),
    );
    // Clipboard board
    let bx = rect.x + 8;
    let by = rect.y + 9;
    let board = PxRect { x: bx, y: by, w: 20, h: 25 };
    draw_aa_rounded_rect(
        buf,
        w,
        h,
        board.x as f32,
        board.y as f32,
        (board.x + board.w - 1) as f32,
        (board.y + board.h - 1) as f32,
        2.0,
        0.7,
        Some([0x7A, 0x4A, 0x20, 0xFF]),
        Some([0xD4, 0xA1, 0x5A, 0xFF]),
    );
    // Metallic clip at top center
    let clip = PxRect { x: bx + 5, y: by - 3, w: 10, h: 6 };
    fill_rect(buf, w, h, clip, [0xC6, 0xCE, 0xD6, 0xFF]);
    stroke_rect(buf, w, h, clip, [0x4E, 0x5B, 0x68, 0xFF]);
    // Overlapping white paper sheet with text lines
    let paper = PxRect { x: bx + 6, y: by + 7, w: 18, h: 21 };
    fill_rect(buf, w, h, paper, [0xFF, 0xFF, 0xFF, 0xFF]);
    stroke_rect(buf, w, h, paper, [0x4A, 0x60, 0x7A, 0xFF]);
    let line_col = [0x6E, 0x8F, 0xB8, 0xFF];
    for row in 0..4 {
        let lw = if row == 3 { 8 } else { 12 };
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: paper.x + 3, y: paper.y + 4 + row * 4, w: lw, h: 1 },
            line_col,
        );
    }
    let text_col = if enabled {
        [0x1E, 0x39, 0x5B, 0xFF]
    } else {
        [0x5A, 0x6E, 0x86, 0xFF]
    };
    draw_text_rgba32(
        buf,
        w,
        rect.x + 7,
        rect.y + 44,
        "Paste",
        text_col,
        TextStyle::regular(10.0),
        rect.x + rect.w - 2,
    );
}

fn draw_win7_cut_button(buf: &mut [u8], w: usize, h: usize, rect: PxRect, enabled: bool) {
    let fill = [0xF7, 0xFA, 0xFE, 0xFF];
    let border = [0xB9, 0xCB, 0xDF, 0xFF];
    draw_aa_rounded_rect(
        buf,
        w,
        h,
        rect.x as f32,
        rect.y as f32,
        (rect.x + rect.w - 1) as f32,
        (rect.y + rect.h - 1) as f32,
        3.0,
        0.55,
        Some(border),
        Some(fill),
    );
    // Mini scissors icon on left side
    let cx = rect.x as f32 + 10.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let blade = [0x46, 0x52, 0x60, 0xFF];
    let loop_col = [0x1B, 0x6E, 0xC2, 0xFF];
    draw_aa_segment(buf, w, h, cx - 2.0, cy - 2.5, cx + 5.0, cy + 3.5, 0.65, blade);
    draw_aa_segment(buf, w, h, cx - 2.0, cy + 2.5, cx + 5.0, cy - 3.5, 0.65, blade);
    draw_aa_ellipse(buf, w, h, cx - 6.5, cy - 5.0, cx - 2.0, cy - 0.5, 0.65, Some(loop_col), None);
    draw_aa_ellipse(buf, w, h, cx - 6.5, cy + 0.5, cx - 2.0, cy + 5.0, 0.65, Some(loop_col), None);
    let text_col = if enabled {
        [0x1E, 0x39, 0x5B, 0xFF]
    } else {
        [0x5A, 0x6E, 0x86, 0xFF]
    };
    draw_text_rgba32(
        buf,
        w,
        rect.x + 19,
        rect.y + 4,
        "Cut",
        text_col,
        TextStyle::regular(10.0),
        rect.x + rect.w - 2,
    );
}

fn draw_win7_copy_button(buf: &mut [u8], w: usize, h: usize, rect: PxRect, enabled: bool) {
    let fill = [0xF7, 0xFA, 0xFE, 0xFF];
    let border = [0xB9, 0xCB, 0xDF, 0xFF];
    draw_aa_rounded_rect(
        buf,
        w,
        h,
        rect.x as f32,
        rect.y as f32,
        (rect.x + rect.w - 1) as f32,
        (rect.y + rect.h - 1) as f32,
        3.0,
        0.55,
        Some(border),
        Some(fill),
    );
    // Dual overlapping document sheets on left side
    let sx = rect.x + 4;
    let sy = rect.y + 3;
    let bd = [0x46, 0x5B, 0x76, 0xFF];
    let back = PxRect { x: sx, y: sy, w: 8, h: 10 };
    let front = PxRect { x: sx + 4, y: sy + 3, w: 8, h: 10 };
    fill_rect(buf, w, h, back, [0xEE, 0xF4, 0xFC, 0xFF]);
    stroke_rect(buf, w, h, back, bd);
    fill_rect(buf, w, h, front, [0xFF, 0xFF, 0xFF, 0xFF]);
    stroke_rect(buf, w, h, front, bd);
    let line_col = [0x6E, 0x8F, 0xB8, 0xFF];
    fill_rect(buf, w, h, PxRect { x: front.x + 2, y: front.y + 3, w: 4, h: 1 }, line_col);
    fill_rect(buf, w, h, PxRect { x: front.x + 2, y: front.y + 6, w: 4, h: 1 }, line_col);
    let text_col = if enabled {
        [0x1E, 0x39, 0x5B, 0xFF]
    } else {
        [0x5A, 0x6E, 0x86, 0xFF]
    };
    draw_text_rgba32(
        buf,
        w,
        rect.x + 18,
        rect.y + 4,
        "Copy",
        text_col,
        TextStyle::regular(10.0),
        rect.x + rect.w - 2,
    );
}

fn draw_win7_size_selector(buf: &mut [u8], w: usize, h: usize, rect: PxRect, stroke_width_px: u32) {
    draw_aa_rounded_rect(
        buf,
        w,
        h,
        rect.x as f32,
        rect.y as f32,
        (rect.x + rect.w - 1) as f32,
        (rect.y + rect.h - 1) as f32,
        3.5,
        0.6,
        Some([0xB9, 0xCB, 0xDF, 0xFF]),
        Some([0xF7, 0xFA, 0xFE, 0xFF]),
    );
    let sizes: [u32; 4] = [1, 3, 5, 8];
    let active_idx = sizes
        .iter()
        .enumerate()
        .min_by_key(|&(_, &s)| s.abs_diff(stroke_width_px))
        .map(|(i, _)| i)
        .unwrap_or(0);
    let pad = 3;
    let row_h = ((rect.h - pad * 2) / 4).max(10);
    let y0 = rect.y + (rect.h - row_h * 4) / 2;
    for (idx, &sz) in sizes.iter().enumerate() {
        let ry = y0 + idx as i32 * row_h;
        let row_r = PxRect {
            x: rect.x + 3,
            y: ry + 1,
            w: (rect.w - 6).max(8),
            h: (row_h - 2).max(8),
        };
        let is_active = idx == active_idx;
        if is_active {
            draw_aa_rounded_rect(
                buf,
                w,
                h,
                row_r.x as f32,
                row_r.y as f32,
                (row_r.x + row_r.w - 1) as f32,
                (row_r.y + row_r.h - 1) as f32,
                2.5,
                0.6,
                Some([0x33, 0x99, 0xFF, 0xFF]),
                Some([0xC9, 0xE2, 0xFC, 0xFF]),
            );
        }
        let bar_h = (sz as i32).min((row_r.h - 2).max(1));
        let bar_w = (row_r.w - 6).max(4);
        let bar_x = row_r.x + (row_r.w - bar_w) / 2;
        let bar_y = row_r.y + (row_r.h - bar_h) / 2;
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: bar_x, y: bar_y, w: bar_w, h: bar_h },
            if is_active {
                [0x0E, 0x3D, 0x7A, 0xFF]
            } else {
                [0x22, 0x2B, 0x38, 0xFF]
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_palette_menus_and_accelerators_are_authentic() {
        assert_eq!(PE_FILE_NAME, "mspaint.exe");
        assert_eq!(PE_VERSION, "6.1.7601.17514");
        assert_eq!(WIN7_DEFAULT_PALETTE.len(), 20);
        assert_eq!(WIN7_DEFAULT_PALETTE[0], [0x00, 0x00, 0x00, 0xFF]); // Black
        assert_eq!(WIN7_DEFAULT_PALETTE[10], [0xFF, 0xFF, 0xFF, 0xFF]); // White
        assert_eq!(BrushKind::ALL.len(), 9);
        assert_eq!(ShapeKind::ALL.len(), 23);
        assert_eq!(ALL_DIALOGS.len(), 5);
        assert_eq!(ALL_MENUS.len(), 3);
        assert_eq!(ALL_MENUS[0].0, IDM_PAINT_MENU);
        assert_eq!(ALL_MENUS[1].0, IDM_CANVAS_CONTEXT);
        assert_eq!(ALL_MENUS[2].0, IDM_QAT_MENU);

        let app = Win7PaintRecomp::new();
        assert_eq!(app.translate_accelerator(0x09, b'Z' as u16), Some(ID_EDIT_UNDO as u16));
        assert_eq!(app.translate_accelerator(0x09, b'Y' as u16), Some(ID_EDIT_REDO as u16));
        assert_eq!(app.translate_accelerator(0x09, b'W' as u16), Some(ID_IMAGE_RESIZE_SKEW as u16));
        assert_eq!(app.translate_accelerator(0x09, b'E' as u16), Some(ID_IMAGE_PROPERTIES as u16));
        assert_eq!(app.translate_accelerator(0x01, 0x007A), Some(ID_VIEW_FULLSCREEN as u16));
    }

    #[test]
    fn all_dialogs_instantiate_in_exact_dlgtemplate_order_and_render() {
        let mut app = Win7PaintRecomp::new();
        for spec in ALL_DIALOGS {
            let tree = app.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.title, spec.title);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
            }
            let buf = tree.render_rgba32(
                tree.client_size.w.max(1) as u32,
                tree.client_size.h.max(1) as u32,
                [0xF0, 0xF0, 0xF0, 0xFF],
            );
            assert_eq!(
                buf.len(),
                (tree.client_size.w.max(1) as usize) * (tree.client_size.h.max(1) as usize) * 4
            );
        }
    }

    #[test]
    fn ribbon_tabs_paint_menu_brushes_shapes_and_colors_state_transitions() {
        let mut app = Win7PaintRecomp::new();
        assert_eq!(app.active_tab, RibbonTab::Home);
        assert_eq!(app.window_title(), "Untitled - Paint");

        // Paint button menu toggle.
        assert!(app.wm_command(ID_RIBBON_PAINT_MENU));
        assert!(app.paint_menu_open);
        assert!(app.wm_command(ID_FILE_SAVE_PNG));
        assert!(!app.paint_menu_open);
        assert_eq!(app.document_name, "Untitled.png");
        assert_eq!(app.last_save_format, ImageSaveFormat::Png);

        // Switch to View tab and toggle Rulers, Gridlines, Status bar, Full screen.
        assert!(app.wm_command(ID_TAB_VIEW));
        assert_eq!(app.active_tab, RibbonTab::View);
        assert!(app.wm_command(ID_VIEW_RULERS));
        assert!(app.show_rulers);
        assert!(app.wm_command(ID_VIEW_GRIDLINES));
        assert!(app.show_gridlines);
        assert!(app.wm_command(ID_VIEW_STATUSBAR));
        assert!(!app.show_status_bar);
        assert!(app.wm_command(ID_VIEW_STATUSBAR));
        assert!(app.show_status_bar);

        // Selecting Text tool activates contextual Text tab.
        assert!(app.wm_command(ID_TOOL_TEXT));
        assert_eq!(app.active_tool, PaintTool::Text);
        assert_eq!(app.active_tab, RibbonTab::Text);
        assert!(app.wm_command(ID_TEXT_BOLD));
        assert!(app.text_state.bold);
        assert!(app.wm_command(ID_TEXT_OPAQUE));
        assert!(app.text_state.opaque_background);

        // Switching to a brush returns from Text tab to Home tab.
        assert!(app.wm_command(ID_BRUSH_WATERCOLOR));
        assert_eq!(app.active_tool, PaintTool::Brush);
        assert_eq!(app.active_brush, BrushKind::Watercolor);
        assert_eq!(app.active_tab, RibbonTab::Home);

        // Shapes and stroke sizes.
        app.select_shape(ShapeKind::FivePointStar);
        assert_eq!(app.active_tool, PaintTool::Shape);
        assert_eq!(app.active_shape, ShapeKind::FivePointStar);
        assert!(app.wm_command(ID_SIZE_8PX));
        assert_eq!(app.stroke_width_px, 8);

        // Color 1 and Color 2 palette slot assignment.
        assert!(app.select_palette_swatch(3)); // Red -> Color 1
        assert_eq!(app.color1, WIN7_DEFAULT_PALETTE[3]);
        assert!(app.wm_command(ID_COLOR_SLOT_2));
        assert!(app.select_palette_swatch(7)); // Turquoise -> Color 2
        assert_eq!(app.color2, WIN7_DEFAULT_PALETTE[7]);
    }

    #[test]
    fn zoom_slider_stops_and_thumbnail_enablement() {
        let mut app = Win7PaintRecomp::new();
        assert_eq!(app.zoom_tenths, 1000);
        assert_eq!(app.zoom_percent_label(), "100%");
        assert!((app.zoom_slider_normalized() - 0.5).abs() < 0.001);

        // Thumbnail is disabled at 100%.
        assert!(!app.wm_command(ID_VIEW_THUMBNAIL));

        // Zoom in to 200%, enabling thumbnail.
        assert!(app.wm_command(ID_VIEW_ZOOM_IN));
        assert_eq!(app.zoom_tenths, 2000);
        assert_eq!(app.zoom_percent_label(), "200%");
        assert!(app.wm_command(ID_VIEW_THUMBNAIL));
        assert!(app.show_thumbnail);

        // Slider extremes: 0.0 -> 12.5%, 1.0 -> 800%, 0.5 -> 100%.
        app.set_zoom_from_slider(0.0);
        assert_eq!(app.zoom_tenths, 125);
        assert_eq!(app.zoom_percent_label(), "12.5%");
        app.set_zoom_from_slider(1.0);
        assert_eq!(app.zoom_tenths, 8000);
        assert_eq!(app.zoom_percent_label(), "800%");
        app.set_zoom_from_slider(0.5);
        assert_eq!(app.zoom_tenths, 1000);
    }

    #[test]
    fn canvas_drawing_flood_fill_shapes_clipboard_crop_and_undo_redo() {
        let mut app = Win7PaintRecomp::new();
        app.resize_canvas_crop_or_pad(64, 48);
        assert_eq!((app.canvas_width, app.canvas_height), (64, 48));

        // Draw a red rectangle outline and fill.
        app.select_palette_swatch(3); // Red
        app.select_shape(ShapeKind::Rectangle);
        app.shape_fill = ShapeMedium::SolidColor;
        app.color2 = WIN7_DEFAULT_PALETTE[5]; // Yellow fill
        app.stroke_width_px = 1;
        app.canvas_pointer_down(4, 4, false);
        app.canvas_pointer_up(20, 20, false);
        assert_eq!(app.get_pixel(4, 4), Some(WIN7_DEFAULT_PALETTE[3]));
        assert_eq!(app.get_pixel(10, 10), Some(WIN7_DEFAULT_PALETTE[5]));

        // Color picker samples yellow into Color 1.
        app.select_tool(PaintTool::ColorPicker);
        app.canvas_pointer_down(10, 10, false);
        assert_eq!(app.color1, WIN7_DEFAULT_PALETTE[5]);

        // Flood fill the outer white background with Green.
        app.select_palette_swatch(6); // Green
        app.select_tool(PaintTool::FillWithColor);
        app.canvas_pointer_down(0, 0, false);
        assert_eq!(app.get_pixel(0, 0), Some(WIN7_DEFAULT_PALETTE[6]));
        assert_eq!(app.get_pixel(63, 47), Some(WIN7_DEFAULT_PALETTE[6]));

        // Undo restores white outer background, Redo reapplies green.
        assert!(app.undo());
        assert_eq!(app.get_pixel(0, 0), Some([0xFF, 0xFF, 0xFF, 0xFF]));
        assert!(app.redo());
        assert_eq!(app.get_pixel(0, 0), Some(WIN7_DEFAULT_PALETTE[6]));

        // Select and crop to 16x16.
        app.select_tool(PaintTool::SelectRect);
        app.canvas_pointer_down(4, 4, false);
        app.canvas_pointer_move(20, 20, false);
        app.canvas_pointer_up(20, 20, false);
        assert!(app.wm_command(ID_EDIT_COPY));
        assert!(app.clipboard_rgba.is_some());
        assert!(app.wm_command(ID_IMAGE_CROP));
        assert_eq!((app.canvas_width, app.canvas_height), (16, 16));

        // Rotate 90 CW and Invert colors.
        assert!(app.wm_command(ID_IMAGE_ROTATE_90_RIGHT));
        assert_eq!((app.canvas_width, app.canvas_height), (16, 16));
        let before = app.get_pixel(0, 0).unwrap();
        assert!(app.wm_command(ID_IMAGE_INVERT_COLORS));
        let after = app.get_pixel(0, 0).unwrap();
        assert_eq!(after[0], 255 - before[0]);
    }

    #[test]
    fn modal_dialogs_apply_resize_properties_page_setup_and_custom_colors() {
        let mut app = Win7PaintRecomp::new();
        app.resize_canvas_crop_or_pad(200, 100);

        // Resize and Skew by 50%.
        assert!(app.wm_command(ID_IMAGE_RESIZE_SKEW));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_RESIZE_SKEW);
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_RS_RESIZE_H, "50");
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_RS_RESIZE_V, "50");
        assert_eq!(app.dlg_command(IDOK), Some(IDOK as i32));
        assert_eq!((app.canvas_width, app.canvas_height), (100, 50));

        // Image Properties: switch to Centimeters and resize to 120x80.
        assert!(app.wm_command(ID_IMAGE_PROPERTIES));
        assert_eq!(app.dlg_command(IDC_PROP_UNIT_CM), None);
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PROP_WIDTH, "120");
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PROP_HEIGHT, "80");
        assert_eq!(app.dlg_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.units, MeasureUnit::Centimeters);
        assert_eq!((app.canvas_width, app.canvas_height), (120, 80));

        // Page Setup: Landscape + Fit to page.
        assert!(app.wm_command(ID_FILE_PAGE_SETUP));
        assert_eq!(app.dlg_command(IDC_PS_LANDSCAPE), None);
        assert_eq!(app.dlg_command(IDC_PS_FIT_RADIO), None);
        assert_eq!(app.dlg_command(IDOK), Some(IDOK as i32));
        assert!(app.page_setup.landscape);
        assert!(app.page_setup.fit_to_page);

        // Edit Colors: set RGB(18, 52, 86) and confirm custom slot 20 receives it.
        assert!(app.wm_command(ID_EDIT_COLORS));
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_EC_RED, "18");
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_EC_GREEN, "52");
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_EC_BLUE, "86");
        assert_eq!(app.dlg_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.color1, [18, 52, 86, 0xFF]);
        assert_eq!(app.palette[20], [18, 52, 86, 0xFF]);
    }

    #[test]
    fn layout_geometry_and_hit_testing_cover_ribbon_menu_palette_canvas_and_slider() {
        let mut app = Win7PaintRecomp::new();
        let (w, h) = (960, 640);
        let layout = app.compute_layout(w, h);

        // Verify non-overlapping vertical bands: title -> tab strip -> ribbon -> workspace -> status.
        assert_eq!(layout.title_bar.y, 0);
        assert_eq!(layout.tab_strip.y, layout.title_bar.h);
        assert_eq!(layout.ribbon_body.y, layout.tab_strip.y + layout.tab_strip.h);
        assert_eq!(layout.workspace.y, layout.ribbon_body.y + layout.ribbon_body.h);
        assert_eq!(layout.status_bar.y + layout.status_bar.h, h as i32);

        // Hit-test Paint button and click to open Paint menu.
        let pb = layout.paint_button;
        assert_eq!(app.handle_click(pb.x + 5, pb.y + 5, w, h), Some(HitRegion::PaintButton));
        assert!(app.paint_menu_open);

        // Click first Paint menu item (New).
        let (new_id, _, new_rect) = layout.paint_menu_items[0];
        assert_eq!(new_id, ID_FILE_NEW);
        assert_eq!(
            app.handle_click(new_rect.x + 5, new_rect.y + 5, w, h),
            Some(HitRegion::PaintMenuItem(ID_FILE_NEW))
        );
        assert!(!app.paint_menu_open);

        // Click Brushes button -> opens brush gallery -> click Oil brush.
        let bb = layout.brushes_button;
        assert_eq!(app.handle_click(bb.x + 5, bb.y + 5, w, h), Some(HitRegion::BrushesButton));
        assert!(app.brush_gallery_open);
        let (oil_kind, oil_rect) = layout.brush_gallery_items[4];
        assert_eq!(oil_kind, BrushKind::Oil);
        assert_eq!(
            app.handle_click(oil_rect.x + 4, oil_rect.y + 4, w, h),
            Some(HitRegion::BrushGalleryItem(BrushKind::Oil))
        );
        assert_eq!(app.active_brush, BrushKind::Oil);
        assert!(!app.brush_gallery_open);

        // Click palette swatch 6 (Green).
        let (_, sw_rect) = layout.palette_swatches[6];
        assert_eq!(
            app.handle_click(sw_rect.x + 4, sw_rect.y + 4, w, h),
            Some(HitRegion::PaletteSwatch(6))
        );
        assert_eq!(app.color1, WIN7_DEFAULT_PALETTE[6]);

        // Click View tab -> click Rulers checkbox.
        let vt = layout.tab_view;
        assert_eq!(app.handle_click(vt.x + 5, vt.y + 5, w, h), Some(HitRegion::TabView));
        assert_eq!(app.active_tab, RibbonTab::View);
        let vr = layout.view_rulers;
        assert_eq!(app.handle_click(vr.x + 5, vr.y + 5, w, h), Some(HitRegion::ViewRulers));
        assert!(app.show_rulers);

        // Click Status bar zoom-in button and zoom slider right edge (800%).
        let zin = layout.status_zoom_in;
        assert_eq!(app.handle_click(zin.x + 4, zin.y + 4, w, h), Some(HitRegion::StatusZoomIn));
        assert_eq!(app.zoom_tenths, 2000);
        let zsl = layout.status_zoom_slider;
        assert_eq!(
            app.handle_click(zsl.x + zsl.w - 2, zsl.y + 4, w, h),
            Some(HitRegion::StatusZoomSlider)
        );
        assert_eq!(app.zoom_tenths, 8000);
    }

    #[test]
    fn aero_rgba32_rendering_produces_distinct_valid_frames() {
        let mut app = Win7PaintRecomp::new();
        let (w, h) = (920u32, 560u32);

        let home_frame = app.render_rgba32(w, h);
        assert_eq!(home_frame.len(), (w as usize) * (h as usize) * 4);
        // Verify alpha channel is opaque across the entire framebuffer.
        assert!(home_frame.chunks_exact(4).all(|px| px[3] == 0xFF));

        // View tab with rulers and gridlines produces a distinct frame.
        app.wm_command(ID_TAB_VIEW);
        app.wm_command(ID_VIEW_RULERS);
        app.wm_command(ID_VIEW_ZOOM_IN);
        app.wm_command(ID_VIEW_GRIDLINES);
        let view_frame = app.render_rgba32(w, h);
        assert_ne!(home_frame, view_frame);

        // Paint application menu overlay produces a distinct frame.
        app.wm_command(ID_RIBBON_PAINT_MENU);
        let menu_frame = app.render_rgba32(w, h);
        assert_ne!(view_frame, menu_frame);

        // Modal dialog overlay (Resize and Skew) produces a distinct frame.
        app.wm_command(ID_IMAGE_RESIZE_SKEW);
        let dlg_frame = app.render_rgba32(w, h);
        assert_ne!(menu_frame, dlg_frame);
    }

    #[test]
    fn all_shapes_drag_fill_eraser_text_and_undo_redo_mutate_canvas_cleanly() {
        let mut app = Win7PaintRecomp::new();
        app.resize_canvas_crop_or_pad(160, 120);
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        let count_non_white = |a: &Win7PaintRecomp| -> usize {
            a.canvas_rgba
                .chunks_exact(4)
                .filter(|px| *px != white)
                .count()
        };

        app.color1 = [0x14, 0x48, 0xB8, 0xFF];
        app.stroke_width_px = 2;
        for &shape in &ShapeKind::ALL {
            let before = app.canvas_rgba.clone();
            app.select_shape(shape);
            app.canvas_pointer_down(16, 16, false);
            app.canvas_pointer_move(80, 64, false);
            // Live preview must mutate canvas BEFORE pointer_up!
            assert_ne!(
                app.canvas_rgba, before,
                "live preview while dragging {:?} must mutate canvas before mouse-up",
                shape
            );
            // Cancelling mid-drag restores exact pre-drag pixels.
            assert!(app.cancel_interaction());
            assert_eq!(app.canvas_rgba, before, "cancel_interaction must restore pre-drag pixels");

            // Now complete the drag and commit.
            app.canvas_pointer_down(16, 16, false);
            app.canvas_pointer_move(80, 64, false);
            app.canvas_pointer_up(80, 64, false);
            assert_ne!(
                app.canvas_rgba, before,
                "dragging {:?} must mutate canvas pixels",
                shape
            );
            assert!(app.undo(), "undo after {:?} must succeed", shape);
            assert_eq!(app.canvas_rgba, before, "undo must restore exact pixels");
            assert!(app.redo(), "redo after {:?} must succeed", shape);
            assert_ne!(app.canvas_rgba, before, "redo must reapply {:?}", shape);
            assert!(app.undo());
        }

        // Verify all 3 callout shapes produce distinct geometry.
        let mut callout_frames = Vec::new();
        for shape in [
            ShapeKind::RoundedRectCallout,
            ShapeKind::OvalCallout,
            ShapeKind::CloudCallout,
        ] {
            app.select_shape(shape);
            app.canvas_pointer_down(12, 12, false);
            app.canvas_pointer_move(110, 96, false);
            app.canvas_pointer_up(110, 96, false);
            callout_frames.push(app.canvas_rgba.clone());
            assert!(app.undo());
        }
        assert_ne!(callout_frames[0], callout_frames[1]);
        assert_ne!(callout_frames[1], callout_frames[2]);
        assert_ne!(callout_frames[0], callout_frames[2]);

        // Stroke size selector (1px/3px/5px/8px) and thicker stroke pixel count.
        let layout = app.compute_layout(960, 600);
        app.set_stroke_width(1);
        app.select_shape(ShapeKind::Line);
        app.canvas_pointer_down(10, 20, false);
        app.canvas_pointer_move(100, 20, false);
        app.canvas_pointer_up(100, 20, false);
        let thin_px = count_non_white(&app);
        assert!(app.undo());

        let sb = layout.size_button;
        assert_eq!(app.handle_click(sb.x + sb.w / 2, sb.y + sb.h / 2, 960, 600), Some(HitRegion::SizeButton));
        assert_eq!(app.stroke_width_px, 3);
        assert_eq!(app.handle_click(sb.x + sb.w / 2, sb.y + sb.h / 2, 960, 600), Some(HitRegion::SizeButton));
        assert_eq!(app.stroke_width_px, 5);
        assert_eq!(app.handle_click(sb.x + sb.w / 2, sb.y + sb.h / 2, 960, 600), Some(HitRegion::SizeButton));
        assert_eq!(app.stroke_width_px, 8);
        app.canvas_pointer_down(10, 20, false);
        app.canvas_pointer_move(100, 20, false);
        app.canvas_pointer_up(100, 20, false);
        let thick_px = count_non_white(&app);
        assert!(thick_px > thin_px * 2, "8px stroke must produce more pixels than 1px");
        assert!(app.undo());

        // Right-click palette swatch sets Color 2 directly.
        let (sw_idx, sw_rect) = layout.palette_swatches[5];
        assert_eq!(
            app.handle_secondary_click(sw_rect.x + 2, sw_rect.y + 2, 960, 600),
            Some(HitRegion::PaletteSwatch(sw_idx))
        );
        assert_eq!(app.color2, app.palette[sw_idx]);
        app.color2 = white;

        // Fill bucket mutates canvas, Eyedropper picks Color 1 & Color 2, Eraser restores to Color 2 (white).
        let red = [0xD0, 0x20, 0x20, 0xFF];
        app.color1 = red;
        app.select_tool(PaintTool::FillWithColor);
        app.canvas_pointer_down(10, 10, false);
        assert!(count_non_white(&app) > 10_000, "fill bucket must fill canvas");

        app.color1 = [0x00, 0x00, 0x00, 0xFF];
        app.select_tool(PaintTool::ColorPicker);
        app.canvas_pointer_down(10, 10, false);
        app.canvas_pointer_up(10, 10, false);
        assert_eq!(app.color1, red, "eyedropper left-click must sample into Color 1");
        assert_eq!(app.active_tool, PaintTool::FillWithColor, "eyedropper must revert to previous tool");

        app.select_tool(PaintTool::ColorPicker);
        app.canvas_pointer_down(10, 10, true);
        app.canvas_pointer_up(10, 10, true);
        assert_eq!(app.color2, red, "eyedropper right-click must sample into Color 2");
        app.color2 = white;

        let filled = app.canvas_rgba.clone();
        app.select_tool(PaintTool::Eraser);
        app.canvas_pointer_down(20, 20, false);
        app.canvas_pointer_move(50, 20, false);
        app.canvas_pointer_up(50, 20, false);
        assert_ne!(app.canvas_rgba, filled, "eraser drag must mutate canvas");
        assert_eq!(app.get_pixel(30, 20), Some(white));

        // Undo back to clean white canvas and test interactive Text tool (place + live typing + commit + undo).
        assert!(app.undo());
        assert!(app.undo());
        assert_eq!(count_non_white(&app), 0);

        app.color1 = [0x10, 0x10, 0x10, 0xFF];
        app.text_state.font_size = 16;
        app.select_tool(PaintTool::Text);
        app.canvas_pointer_down(12, 24, false);
        app.canvas_pointer_up(12, 24, false);
        assert!(app.active_text().is_some(), "Text tool click must open interactive text box");
        for ch in "Helo\x08lo".chars() {
            assert!(app.key_char(ch));
        }
        assert_eq!(app.active_text().map(|t| t.text.as_str()), Some("Hello"));
        assert!(app.commit_text());
        assert!(app.active_text().is_none());
        let text_pixels = count_non_white(&app);
        assert!(
            text_pixels >= 12,
            "Committed interactive text must render crisp TrueType glyphs (got {} pixels)",
            text_pixels
        );
        assert!(app.draw_text_at(12, 56, "Paint7", false));
        assert!(count_non_white(&app) > text_pixels);
        assert!(app.undo());
        assert_eq!(count_non_white(&app), text_pixels);
    }
}
