//! Reassembled Windows XP Paint (`mspaint.exe`, 343040 bytes, x86, entry 0x34BBF).
//!
//! All 8 `RT_DIALOG` templates, all 6 `RT_MENU` trees (res IDs 2, 4, 5, 113, 118, 119),
//! all 3 `RT_ACCELERATOR` tables (res IDs 2, 4, 5), and all 214 `RT_STRING` entries are
//! embedded verbatim from the authentic Windows XP PE `.rsrc` section.

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "mspaint.exe";
pub const PE_IMAGE_BYTES: usize = 343_040;
pub const PE_ENTRY_RVA: u32 = 0x34BBF;

// Authentic mspaint.exe WM_COMMAND identifiers (Menu 2/4/5/113/118/119).
pub const ID_FILE_NEW: u32 = 57600;
pub const ID_FILE_OPEN: u32 = 57601;
pub const ID_FILE_SAVE: u32 = 57603;
pub const ID_FILE_SAVE_AS: u32 = 57604;
pub const ID_FILE_PAGE_SETUP: u32 = 57605;
pub const ID_FILE_PRINT: u32 = 57607;
pub const ID_FILE_PRINT_PREVIEW: u32 = 57609;
pub const ID_APP_ABOUT: u32 = 57664;
pub const ID_APP_EXIT: u32 = 57665;
pub const ID_HELP_TOPICS: u32 = 57670;

pub const ID_EDIT_CLEAR: u32 = 57632;
pub const ID_EDIT_COPY: u32 = 57634;
pub const ID_EDIT_CUT: u32 = 57635;
pub const ID_EDIT_PASTE: u32 = 57637;
pub const ID_EDIT_SELECT_ALL: u32 = 57642;
pub const ID_EDIT_UNDO: u32 = 57643;
pub const ID_EDIT_REDO: u32 = 57644;

pub const ID_VIEW_STATUSBAR: u32 = 59393;
pub const ID_VIEW_TOOLBOX: u32 = 59415;
pub const ID_VIEW_COLORBOX: u32 = 59416;
pub const ID_VIEW_ZOOM_100: u32 = 37670;
pub const ID_VIEW_ZOOM_400: u32 = 37671;
pub const ID_VIEW_ZOOM_CUSTOM: u32 = 37672;
pub const ID_VIEW_BITMAP: u32 = 37673;
pub const ID_VIEW_THUMBNAIL: u32 = 37676;
pub const ID_VIEW_GRID: u32 = 37677;
pub const ID_VIEW_TEXT_TOOLBAR: u32 = 37678;

pub const ID_IMAGE_FLIP_ROTATE: u32 = 37680;
pub const ID_IMAGE_STRETCH_SKEW: u32 = 37681;
pub const ID_IMAGE_INVERT_COLORS: u32 = 37682;
pub const ID_IMAGE_ATTRIBUTES: u32 = 37683;
pub const ID_IMAGE_CLEAR: u32 = 37684;

pub const IDM_ZOOM_OUT: u32 = 6810;
pub const IDM_ZOOM_IN: u32 = 6811;
pub const IDM_TGLOPAQUE: u32 = 6868;
pub const IDM_EDITCOLORS: u32 = 6869;

// Authentic mspaint.exe tool selection command IDs (RT_STRING 620..643).
pub const IDMB_PICKTOOL: u32 = 620;
pub const IDMB_PICKRGNTOOL: u32 = 621;
pub const IDMB_TEXTTOOL: u32 = 622;
pub const IDMB_FILLTOOL: u32 = 623;
pub const IDMB_LINETOOL: u32 = 624;
pub const IDMB_AIRBTOOL: u32 = 627;
pub const IDMB_CURVETOOL: u32 = 628;
pub const IDMB_POLYTOOL: u32 = 632;
pub const IDMB_RNDRECTTOOL: u32 = 634;
pub const IDMB_PENCILTOOL: u32 = 636;
pub const IDMB_ERASERTOOL: u32 = 637;
pub const IDMB_ZOOMTOOL: u32 = 638;
pub const IDMB_EDROPPTOOL: u32 = 639;
pub const IDMB_BRUSHTOOL: u32 = 640;
pub const IDMB_RECTTOOL: u32 = 641;
pub const IDMB_ELLIPSETOOL: u32 = 643;

// Dialog resource IDs.
pub const IDD_TEXT_TOOLBAR: u32 = 37;
pub const IDD_ATTRIBUTES: u32 = 105;
pub const IDD_CUSTOM_ZOOM: u32 = 108;
pub const IDD_FLIP_ROTATE: u32 = 112;
pub const IDD_STRETCH_SKEW: u32 = 113;
pub const IDD_COLOR_TABLE: u32 = 132;
pub const IDD_PAGE_SETUP: u32 = 133;
pub const IDD_GRID_SETTINGS: u32 = 4001;

// Dialog control IDs.
pub const IDC_ATTR_WIDTH: u32 = 264;
pub const IDC_ATTR_HEIGHT: u32 = 266;
pub const IDC_ATTR_INCHES: u32 = 1028;
pub const IDC_ATTR_CM: u32 = 1029;
pub const IDC_ATTR_PIXELS: u32 = 1030;
pub const IDC_ATTR_BW: u32 = 1079;
pub const IDC_ATTR_COLORS: u32 = 1080;

pub const IDC_ZOOM_CURRENT: u32 = 1081;
pub const IDC_ZOOM_100: u32 = 1082;
pub const IDC_ZOOM_200: u32 = 1083;
pub const IDC_ZOOM_400: u32 = 1084;
pub const IDC_ZOOM_600: u32 = 1085;
pub const IDC_ZOOM_800: u32 = 1086;

pub const IDC_FLIP_HORZ: u32 = 1087;
pub const IDC_FLIP_VERT: u32 = 1088;
pub const IDC_ROTATE_BY_ANGLE: u32 = 1089;
pub const IDC_ROTATE_90: u32 = 1090;
pub const IDC_ROTATE_180: u32 = 1091;
pub const IDC_ROTATE_270: u32 = 1092;

pub const IDC_STRETCH_HORZ: u32 = 1019;
pub const IDC_STRETCH_VERT: u32 = 1020;
pub const IDC_SKEW_HORZ: u32 = 1021;
pub const IDC_SKEW_VERT: u32 = 1022;

pub const IDC_GRID_TILE: u32 = 727;
pub const IDC_GRID_PIXEL: u32 = 728;

pub const DLG_TEXT_TOOLBAR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 104,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210313,
        ex_style: 0x00000000,
        x: 0,
        y: 0,
        cx: 110,
        cy: 130,
    },
    RecompControlSpec {
        id: 103,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210102,
        ex_style: 0x00000000,
        x: 115,
        y: 0,
        cx: 35,
        cy: 130,
    },
    RecompControlSpec {
        id: 140,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210103,
        ex_style: 0x00000000,
        x: 155,
        y: 0,
        cx: 80,
        cy: 130,
    },
];

pub const DLG_TEXT_TOOLBAR: RecompDialogSpec = RecompDialogSpec {
    res_id: 37,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 235,
    cy: 13,
    controls: DLG_TEXT_TOOLBAR_CONTROLS,
};

pub const DLG_ATTRIBUTES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1071,
        class_name: "STATIC",
        text: "",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 7,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 1072,
        class_name: "STATIC",
        text: "",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 17,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 1073,
        class_name: "STATIC",
        text: "",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 27,
        cx: 144,
        cy: 8,
    },
    RecompControlSpec {
        id: 1050,
        class_name: "STATIC",
        text: "&Width:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 44,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: 264,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 42,
        y: 42,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1051,
        class_name: "STATIC",
        text: "&Height:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 92,
        y: 44,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: 266,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 123,
        y: 42,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Units",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 7,
        y: 58,
        cx: 154,
        cy: 28,
    },
    RecompControlSpec {
        id: 1028,
        class_name: "BUTTON",
        text: "&Inches",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 13,
        y: 70,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: 1029,
        class_name: "BUTTON",
        text: "C&m",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 63,
        y: 70,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: 1030,
        class_name: "BUTTON",
        text: "&Pixels",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 105,
        y: 70,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Colors",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 7,
        y: 90,
        cx: 154,
        cy: 28,
    },
    RecompControlSpec {
        id: 1079,
        class_name: "BUTTON",
        text: "&Black and white",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 13,
        y: 102,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: 1080,
        class_name: "BUTTON",
        text: "Co&lors",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 105,
        y: 102,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Transparency",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 7,
        y: 122,
        cx: 154,
        cy: 48,
    },
    RecompControlSpec {
        id: 1068,
        class_name: "BUTTON",
        text: "Use &Transparent background color",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 13,
        y: 134,
        cx: 126,
        cy: 10,
    },
    RecompControlSpec {
        id: 1069,
        class_name: "BUTTON",
        text: "Select &Color...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 33,
        y: 148,
        cx: 73,
        cy: 14,
    },
    RecompControlSpec {
        id: 1070,
        class_name: "STATIC",
        text: "",
        style: 0x5000100B,
        ex_style: 0x00000000,
        x: 119,
        y: 148,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 176,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 176,
        y: 24,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 280,
        class_name: "BUTTON",
        text: "&Default",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 176,
        y: 41,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ATTRIBUTES: RecompDialogSpec = RecompDialogSpec {
    res_id: 105,
    title: "Attributes",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 234,
    cy: 122,
    controls: DLG_ATTRIBUTES_CONTROLS,
};

pub const DLG_CUSTOM_ZOOM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1065,
        class_name: "STATIC",
        text: "Current zoom:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 7,
        cx: 47,
        cy: 7,
    },
    RecompControlSpec {
        id: 1081,
        class_name: "STATIC",
        text: "",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 61,
        y: 7,
        cx: 49,
        cy: 9,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Zoom to",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 7,
        y: 20,
        cx: 127,
        cy: 57,
    },
    RecompControlSpec {
        id: 1082,
        class_name: "BUTTON",
        text: "&100%",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 13,
        y: 38,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 1083,
        class_name: "BUTTON",
        text: "&200%",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 13,
        y: 57,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 1084,
        class_name: "BUTTON",
        text: "&400%",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 56,
        y: 38,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 1085,
        class_name: "BUTTON",
        text: "&600%",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 56,
        y: 57,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 1086,
        class_name: "BUTTON",
        text: "&800%",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 94,
        y: 38,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 142,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 142,
        y: 24,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CUSTOM_ZOOM: RecompDialogSpec = RecompDialogSpec {
    res_id: 108,
    title: "Custom Zoom",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 16,
    y: 16,
    cx: 200,
    cy: 83,
    controls: DLG_CUSTOM_ZOOM_CONTROLS,
};

pub const DLG_FLIP_ROTATE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Flip or rotate",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 127,
        cy: 94,
    },
    RecompControlSpec {
        id: 1087,
        class_name: "BUTTON",
        text: "&Flip horizontal",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 13,
        y: 20,
        cx: 77,
        cy: 9,
    },
    RecompControlSpec {
        id: 1088,
        class_name: "BUTTON",
        text: "Flip &vertical",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 13,
        y: 33,
        cx: 72,
        cy: 9,
    },
    RecompControlSpec {
        id: 1089,
        class_name: "BUTTON",
        text: "&Rotate by angle",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 13,
        y: 46,
        cx: 72,
        cy: 9,
    },
    RecompControlSpec {
        id: 1090,
        class_name: "BUTTON",
        text: "&90°",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 49,
        y: 60,
        cx: 30,
        cy: 10,
    },
    RecompControlSpec {
        id: 1091,
        class_name: "BUTTON",
        text: "&180°",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 49,
        y: 73,
        cx: 31,
        cy: 10,
    },
    RecompControlSpec {
        id: 1092,
        class_name: "BUTTON",
        text: "&270°",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 49,
        y: 86,
        cx: 33,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 142,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 142,
        y: 24,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FLIP_ROTATE: RecompDialogSpec = RecompDialogSpec {
    res_id: 112,
    title: "Flip and Rotate",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 32,
    y: 16,
    cx: 200,
    cy: 107,
    controls: DLG_FLIP_ROTATE_CONTROLS,
};

pub const DLG_STRETCH_SKEW_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Stretch",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 160,
        cy: 67,
    },
    RecompControlSpec {
        id: 1055,
        class_name: "STATIC",
        text: "#114",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 15,
        y: 20,
        cx: 18,
        cy: 20,
    },
    RecompControlSpec {
        id: 1093,
        class_name: "STATIC",
        text: "&Horizontal:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 53,
        y: 27,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1019,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 95,
        y: 26,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1061,
        class_name: "STATIC",
        text: "%",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 130,
        y: 28,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 1056,
        class_name: "STATIC",
        text: "#115",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 15,
        y: 45,
        cx: 18,
        cy: 20,
    },
    RecompControlSpec {
        id: 1094,
        class_name: "STATIC",
        text: "&Vertical:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 53,
        y: 51,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1020,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 95,
        y: 50,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1062,
        class_name: "STATIC",
        text: "%",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 130,
        y: 52,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Skew",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 7,
        y: 77,
        cx: 160,
        cy: 67,
    },
    RecompControlSpec {
        id: 1057,
        class_name: "STATIC",
        text: "#116",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 15,
        y: 90,
        cx: 18,
        cy: 20,
    },
    RecompControlSpec {
        id: 1095,
        class_name: "STATIC",
        text: "H&orizontal:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 53,
        y: 97,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1021,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 95,
        y: 96,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1063,
        class_name: "STATIC",
        text: "Degrees",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 130,
        y: 98,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: 1058,
        class_name: "STATIC",
        text: "#117",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 15,
        y: 115,
        cx: 18,
        cy: 20,
    },
    RecompControlSpec {
        id: 1096,
        class_name: "STATIC",
        text: "V&ertical:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 53,
        y: 121,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 1022,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 95,
        y: 120,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1064,
        class_name: "STATIC",
        text: "Degrees",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 130,
        y: 122,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 175,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 175,
        y: 24,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_STRETCH_SKEW: RecompDialogSpec = RecompDialogSpec {
    res_id: 113,
    title: "Stretch and Skew",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 18,
    y: 48,
    cx: 232,
    cy: 150,
    controls: DLG_STRETCH_SKEW_CONTROLS,
};

pub const DLG_COLOR_TABLE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 73,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 73,
        y: 23,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1099,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A10111,
        ex_style: 0x00000000,
        x: 3,
        y: 2,
        cx: 63,
        cy: 90,
    },
];

pub const DLG_COLOR_TABLE: RecompDialogSpec = RecompDialogSpec {
    res_id: 132,
    title: "Color Table",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 129,
    cy: 95,
    controls: DLG_COLOR_TABLE_CONTROLS,
};

pub const DLG_PAGE_SETUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Preview",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 8,
        y: 8,
        cx: 102,
        cy: 176,
    },
    RecompControlSpec {
        id: 1080,
        class_name: "STATIC",
        text: "",
        style: 0x50020006,
        ex_style: 0x00000000,
        x: 16,
        y: 54,
        cx: 80,
        cy: 80,
    },
    RecompControlSpec {
        id: 1081,
        class_name: "STATIC",
        text: "",
        style: 0x50020005,
        ex_style: 0x00000000,
        x: 96,
        y: 58,
        cx: 4,
        cy: 80,
    },
    RecompControlSpec {
        id: 1082,
        class_name: "STATIC",
        text: "",
        style: 0x50020005,
        ex_style: 0x00000000,
        x: 30,
        y: 138,
        cx: 80,
        cy: 4,
    },
    RecompControlSpec {
        id: 1073,
        class_name: "BUTTON",
        text: "Paper",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 118,
        y: 8,
        cx: 224,
        cy: 56,
    },
    RecompControlSpec {
        id: 1089,
        class_name: "STATIC",
        text: "Si&ze:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 126,
        y: 24,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1137,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50230103,
        ex_style: 0x00000000,
        x: 174,
        y: 22,
        cx: 160,
        cy: 160,
    },
    RecompControlSpec {
        id: 1090,
        class_name: "STATIC",
        text: "&Source:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 126,
        y: 44,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1138,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50230103,
        ex_style: 0x00000000,
        x: 174,
        y: 42,
        cx: 160,
        cy: 160,
    },
    RecompControlSpec {
        id: 1072,
        class_name: "BUTTON",
        text: "Orientation",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 118,
        y: 68,
        cx: 64,
        cy: 56,
    },
    RecompControlSpec {
        id: 1056,
        class_name: "BUTTON",
        text: "P&ortrait",
        style: 0x50030004,
        ex_style: 0x00000000,
        x: 126,
        y: 82,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1057,
        class_name: "BUTTON",
        text: "L&andscape",
        style: 0x50000004,
        ex_style: 0x00000000,
        x: 126,
        y: 102,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1075,
        class_name: "BUTTON",
        text: "Margins",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 190,
        y: 68,
        cx: 152,
        cy: 56,
    },
    RecompControlSpec {
        id: 1102,
        class_name: "STATIC",
        text: "&Left:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 198,
        y: 84,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1155,
        class_name: "EDIT",
        text: "",
        style: 0x50830000,
        ex_style: 0x00000000,
        x: 230,
        y: 82,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1103,
        class_name: "STATIC",
        text: "&Right:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 272,
        y: 84,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1157,
        class_name: "EDIT",
        text: "",
        style: 0x50830000,
        ex_style: 0x00000000,
        x: 304,
        y: 82,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1104,
        class_name: "STATIC",
        text: "&Top:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 198,
        y: 104,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1156,
        class_name: "EDIT",
        text: "",
        style: 0x50830000,
        ex_style: 0x00000000,
        x: 230,
        y: 102,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1105,
        class_name: "STATIC",
        text: "&Bottom:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 272,
        y: 104,
        cx: 32,
        cy: 8,
    },
    RecompControlSpec {
        id: 1158,
        class_name: "EDIT",
        text: "",
        style: 0x50830000,
        ex_style: 0x00000000,
        x: 304,
        y: 102,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: 1210,
        class_name: "BUTTON",
        text: "Centering",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 118,
        y: 128,
        cx: 64,
        cy: 56,
    },
    RecompControlSpec {
        id: 1211,
        class_name: "BUTTON",
        text: "&Horizontal",
        style: 0x50010002,
        ex_style: 0x00000000,
        x: 126,
        y: 142,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1212,
        class_name: "BUTTON",
        text: "&Vertical",
        style: 0x50010002,
        ex_style: 0x00000000,
        x: 126,
        y: 162,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 1213,
        class_name: "BUTTON",
        text: "Scaling",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 190,
        y: 128,
        cx: 152,
        cy: 56,
    },
    RecompControlSpec {
        id: 1214,
        class_name: "BUTTON",
        text: "A&djust to:",
        style: 0x50030004,
        ex_style: 0x00000000,
        x: 198,
        y: 142,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: 1215,
        class_name: "BUTTON",
        text: "&Fit to:",
        style: 0x50000004,
        ex_style: 0x00000000,
        x: 198,
        y: 162,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: 1216,
        class_name: "EDIT",
        text: "",
        style: 0x50832000,
        ex_style: 0x00000000,
        x: 248,
        y: 142,
        cx: 20,
        cy: 12,
    },
    RecompControlSpec {
        id: 1217,
        class_name: "STATIC",
        text: "% normal size",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 270,
        y: 144,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 1218,
        class_name: "EDIT",
        text: "",
        style: 0x50832000,
        ex_style: 0x00000000,
        x: 248,
        y: 162,
        cx: 20,
        cy: 12,
    },
    RecompControlSpec {
        id: 1219,
        class_name: "STATIC",
        text: "by",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 270,
        y: 164,
        cx: 8,
        cy: 8,
    },
    RecompControlSpec {
        id: 1220,
        class_name: "EDIT",
        text: "",
        style: 0x50812000,
        ex_style: 0x00000000,
        x: 280,
        y: 162,
        cx: 20,
        cy: 12,
    },
    RecompControlSpec {
        id: 1221,
        class_name: "STATIC",
        text: "page(s)",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 302,
        y: 164,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 190,
        y: 192,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 242,
        y: 192,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 1026,
        class_name: "BUTTON",
        text: "&Printer...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 294,
        y: 192,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: 1038,
        class_name: "BUTTON",
        text: "&Help",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 118,
        y: 192,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_PAGE_SETUP: RecompDialogSpec = RecompDialogSpec {
    res_id: 133,
    title: "Page Setup",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C4,
    ex_style: 0x00000000,
    x: 32,
    y: 32,
    cx: 350,
    cy: 215,
    controls: DLG_PAGE_SETUP_CONTROLS,
};

pub const DLG_GRID_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "                  ",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 20,
        cx: 127,
        cy: 58,
    },
    RecompControlSpec {
        id: 728,
        class_name: "BUTTON",
        text: "&Pixel Grid",
        style: 0x50010002,
        ex_style: 0x00000000,
        x: 13,
        y: 7,
        cx: 44,
        cy: 10,
    },
    RecompControlSpec {
        id: 727,
        class_name: "BUTTON",
        text: "&Tile Grid",
        style: 0x50010002,
        ex_style: 0x00000000,
        x: 13,
        y: 20,
        cx: 41,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Width:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 15,
        y: 35,
        cx: 22,
        cy: 9,
    },
    RecompControlSpec {
        id: 264,
        class_name: "EDIT",
        text: "",
        style: 0x50812080,
        ex_style: 0x00000000,
        x: 42,
        y: 33,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "pixels",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 80,
        y: 35,
        cx: 20,
        cy: 9,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "H&eight:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 14,
        y: 57,
        cx: 25,
        cy: 9,
    },
    RecompControlSpec {
        id: 266,
        class_name: "EDIT",
        text: "",
        style: 0x50812080,
        ex_style: 0x00000000,
        x: 42,
        y: 55,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "pixels",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 80,
        y: 57,
        cx: 20,
        cy: 9,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 142,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 142,
        y: 24,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_GRID_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: 4001,
    title: "Grid Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 50,
    y: 40,
    cx: 200,
    cy: 85,
    controls: DLG_GRID_SETTINGS_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[
    DLG_TEXT_TOOLBAR,
    DLG_ATTRIBUTES,
    DLG_CUSTOM_ZOOM,
    DLG_FLIP_ROTATE,
    DLG_STRETCH_SKEW,
    DLG_COLOR_TABLE,
    DLG_PAGE_SETUP,
    DLG_GRID_SETTINGS,
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 57600,
                flags: 0x0000,
                text: "&New\tCtrl+N",
                children: &[],
            },
            RecompMenuItem {
                id: 57601,
                flags: 0x0000,
                text: "&Open...\tCtrl+O",
                children: &[],
            },
            RecompMenuItem {
                id: 57603,
                flags: 0x0000,
                text: "&Save\tCtrl+S",
                children: &[],
            },
            RecompMenuItem {
                id: 57604,
                flags: 0x0000,
                text: "Save &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 37666,
                flags: 0x0000,
                text: "From Scanner or &Camera...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57609,
                flags: 0x0000,
                text: "Print Pre&view",
                children: &[],
            },
            RecompMenuItem {
                id: 57605,
                flags: 0x0000,
                text: "Page Set&up...",
                children: &[],
            },
            RecompMenuItem {
                id: 57607,
                flags: 0x0000,
                text: "&Print...\tCtrl+P",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 37662,
                flags: 0x0000,
                text: "S&end...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57677,
                flags: 0x0000,
                text: "Set As &Background (Tiled)",
                children: &[],
            },
            RecompMenuItem {
                id: 57675,
                flags: 0x0000,
                text: "Set As Bac&kground (Centered)",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57616,
                flags: 0x0001,
                text: "Recent File",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57665,
                flags: 0x0080,
                text: "E&xit\tAlt+F4",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 57643,
                flags: 0x0000,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: 57644,
                flags: 0x0000,
                text: "&Repeat\tCtrl+Y",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: 57632,
                flags: 0x0000,
                text: "C&lear Selection\tDel",
                children: &[],
            },
            RecompMenuItem {
                id: 57642,
                flags: 0x0000,
                text: "Select &All\tCtrl+A",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 37663,
                flags: 0x0000,
                text: "C&opy To...",
                children: &[],
            },
            RecompMenuItem {
                id: 37664,
                flags: 0x0080,
                text: "Paste &From...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: 59415,
                flags: 0x0000,
                text: "&Tool Box\tCtrl+T",
                children: &[],
            },
            RecompMenuItem {
                id: 59416,
                flags: 0x0000,
                text: "&Color Box\tCtrl+L",
                children: &[],
            },
            RecompMenuItem {
                id: 59393,
                flags: 0x0000,
                text: "&Status Bar",
                children: &[],
            },
            RecompMenuItem {
                id: 37678,
                flags: 0x0000,
                text: "T&ext Toolbar",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Zoom",
                children: &[
                    RecompMenuItem {
                        id: 37670,
                        flags: 0x0000,
                        text: "&Normal Size\tCtrl+PgUp",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37671,
                        flags: 0x0000,
                        text: "&Large Size\tCtrl+PgDn",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37672,
                        flags: 0x0000,
                        text: "C&ustom...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0000,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37677,
                        flags: 0x0000,
                        text: "Show &Grid\tCtrl+G",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37676,
                        flags: 0x0080,
                        text: "Show T&humbnail",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 37673,
                flags: 0x0080,
                text: "&View Bitmap\tCtrl+F",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Image",
        children: &[
            RecompMenuItem {
                id: 37680,
                flags: 0x0000,
                text: "&Flip/Rotate...\tCtrl+R",
                children: &[],
            },
            RecompMenuItem {
                id: 37681,
                flags: 0x0000,
                text: "&Stretch/Skew...\tCtrl+W",
                children: &[],
            },
            RecompMenuItem {
                id: 37682,
                flags: 0x0000,
                text: "&Invert Colors\tCtrl+I",
                children: &[],
            },
            RecompMenuItem {
                id: 37683,
                flags: 0x0000,
                text: "&Attributes...\tCtrl+E",
                children: &[],
            },
            RecompMenuItem {
                id: 37684,
                flags: 0x0000,
                text: "&Clear Image\tCtrl+Shft+N",
                children: &[],
            },
            RecompMenuItem {
                id: 6868,
                flags: 0x0080,
                text: "&Draw Opaque",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Colors",
        children: &[
            RecompMenuItem {
                id: 6869,
                flags: 0x0080,
                text: "&Edit Colors...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: 57670,
                flags: 0x0000,
                text: "&Help Topics",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57664,
                flags: 0x0080,
                text: "&About Paint",
                children: &[],
            },
        ],
    },
];

pub const MENU_INPLACE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 57643,
                flags: 0x0000,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: 57644,
                flags: 0x0000,
                text: "&Repeat\tCtrl+Y",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: 37664,
                flags: 0x0000,
                text: "Paste &From...",
                children: &[],
            },
            RecompMenuItem {
                id: 57632,
                flags: 0x0000,
                text: "C&lear Selection\tDel",
                children: &[],
            },
            RecompMenuItem {
                id: 57642,
                flags: 0x0080,
                text: "Select &All\tCtrl+A",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: 59415,
                flags: 0x0000,
                text: "&Tool Box\tCtrl+T",
                children: &[],
            },
            RecompMenuItem {
                id: 59416,
                flags: 0x0000,
                text: "&Color Box\tCtrl+L",
                children: &[],
            },
            RecompMenuItem {
                id: 59393,
                flags: 0x0000,
                text: "&Status Bar",
                children: &[],
            },
            RecompMenuItem {
                id: 37678,
                flags: 0x0000,
                text: "T&ext Toolbar",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Zoom",
                children: &[
                    RecompMenuItem {
                        id: 37670,
                        flags: 0x0000,
                        text: "&Normal Size\tCtrl+PgUp",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37671,
                        flags: 0x0000,
                        text: "&Large Size\tCtrl+PgDn",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37672,
                        flags: 0x0000,
                        text: "C&ustom...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0000,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37677,
                        flags: 0x0000,
                        text: "Show &Grid\tCtrl+G",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37676,
                        flags: 0x0080,
                        text: "Show T&humbnail",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 37673,
                flags: 0x0080,
                text: "&View Bitmap\tCtrl+F",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Image",
        children: &[
            RecompMenuItem {
                id: 37680,
                flags: 0x0000,
                text: "&Flip/Rotate...\tCtrl+R",
                children: &[],
            },
            RecompMenuItem {
                id: 37681,
                flags: 0x0000,
                text: "&Stretch/Skew...\tCtrl+W",
                children: &[],
            },
            RecompMenuItem {
                id: 37682,
                flags: 0x0000,
                text: "&Invert Colors\tCtrl+I",
                children: &[],
            },
            RecompMenuItem {
                id: 37683,
                flags: 0x0000,
                text: "&Attributes...\tCtrl+E",
                children: &[],
            },
            RecompMenuItem {
                id: 37684,
                flags: 0x0000,
                text: "&Clear Image\tCtrl+Shft+N",
                children: &[],
            },
            RecompMenuItem {
                id: 6868,
                flags: 0x0080,
                text: "&Draw Opaque",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Colors",
        children: &[
            RecompMenuItem {
                id: 6869,
                flags: 0x0080,
                text: "&Edit Colors...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: 57666,
                flags: 0x0000,
                text: "&Help Topics",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57664,
                flags: 0x0080,
                text: "&About Paint",
                children: &[],
            },
        ],
    },
];

pub const MENU_EMBEDDED: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem {
                id: 57610,
                flags: 0x0000,
                text: "Update",
                children: &[],
            },
            RecompMenuItem {
                id: 57611,
                flags: 0x0000,
                text: "Save Copy &As...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 37666,
                flags: 0x0000,
                text: "From Scanner or &Camera...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57609,
                flags: 0x0000,
                text: "Print Pre&view",
                children: &[],
            },
            RecompMenuItem {
                id: 57605,
                flags: 0x0000,
                text: "Page &Setup...",
                children: &[],
            },
            RecompMenuItem {
                id: 57607,
                flags: 0x0000,
                text: "&Print...\tCtrl+P",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 37662,
                flags: 0x0000,
                text: "S&end...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57665,
                flags: 0x0080,
                text: "E&xit",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 57643,
                flags: 0x0000,
                text: "&Undo\tCtrl+Z",
                children: &[],
            },
            RecompMenuItem {
                id: 57644,
                flags: 0x0000,
                text: "&Repeat\tCtrl+Y",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cu&t\tCtrl+X",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "&Copy\tCtrl+C",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "&Paste\tCtrl+V",
                children: &[],
            },
            RecompMenuItem {
                id: 37664,
                flags: 0x0000,
                text: "Paste &From...",
                children: &[],
            },
            RecompMenuItem {
                id: 57632,
                flags: 0x0000,
                text: "C&lear Selection\tDel",
                children: &[],
            },
            RecompMenuItem {
                id: 57642,
                flags: 0x0080,
                text: "Select &All\tCtrl+A",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem {
                id: 59415,
                flags: 0x0000,
                text: "&Tool Box\tCtrl+T",
                children: &[],
            },
            RecompMenuItem {
                id: 59416,
                flags: 0x0000,
                text: "&Color Box\tCtrl+L",
                children: &[],
            },
            RecompMenuItem {
                id: 59393,
                flags: 0x0000,
                text: "&Status Bar",
                children: &[],
            },
            RecompMenuItem {
                id: 37678,
                flags: 0x0000,
                text: "T&ext Toolbar",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Zoom",
                children: &[
                    RecompMenuItem {
                        id: 37670,
                        flags: 0x0000,
                        text: "&Normal Size\tCtrl+PgUp",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37671,
                        flags: 0x0000,
                        text: "&Large Size\tCtrl+PgDn",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37672,
                        flags: 0x0000,
                        text: "C&ustom...",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 0,
                        flags: 0x0000,
                        text: "",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37677,
                        flags: 0x0000,
                        text: "Show &Grid\tCtrl+G",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 37676,
                        flags: 0x0080,
                        text: "Show T&humbnail",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 37673,
                flags: 0x0080,
                text: "&View Bitmap\tCtrl+F",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Image",
        children: &[
            RecompMenuItem {
                id: 37680,
                flags: 0x0000,
                text: "&Flip/Rotate...\tCtrl+R",
                children: &[],
            },
            RecompMenuItem {
                id: 37681,
                flags: 0x0000,
                text: "&Stretch/Skew...\tCtrl+W",
                children: &[],
            },
            RecompMenuItem {
                id: 37682,
                flags: 0x0000,
                text: "&Invert Colors\tCtrl+I",
                children: &[],
            },
            RecompMenuItem {
                id: 37683,
                flags: 0x0000,
                text: "&Attributes...\tCtrl+E",
                children: &[],
            },
            RecompMenuItem {
                id: 37684,
                flags: 0x0000,
                text: "&Clear Image\tCtrl+Shft+N",
                children: &[],
            },
            RecompMenuItem {
                id: 6868,
                flags: 0x0080,
                text: "&Draw Opaque",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Colors",
        children: &[
            RecompMenuItem {
                id: 6869,
                flags: 0x0080,
                text: "&Edit Colors...",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: 57670,
                flags: 0x0000,
                text: "&Help Topics",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57664,
                flags: 0x0080,
                text: "&About Paint",
                children: &[],
            },
        ],
    },
];

pub const MENU_TEXT_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Text",
        children: &[
            RecompMenuItem {
                id: 57643,
                flags: 0x0000,
                text: "Undo",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cut",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "Copy",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "Paste",
                children: &[],
            },
            RecompMenuItem {
                id: 57632,
                flags: 0x0000,
                text: "Clear Selection",
                children: &[],
            },
            RecompMenuItem {
                id: 57642,
                flags: 0x0000,
                text: "Select All",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 37678,
                flags: 0x0080,
                text: "Text Toolbar",
                children: &[],
            },
        ],
    },
];

pub const MENU_SELECTION_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Selection",
        children: &[
            RecompMenuItem {
                id: 57635,
                flags: 0x0000,
                text: "Cu&t",
                children: &[],
            },
            RecompMenuItem {
                id: 57634,
                flags: 0x0000,
                text: "&Copy",
                children: &[],
            },
            RecompMenuItem {
                id: 57637,
                flags: 0x0000,
                text: "&Paste",
                children: &[],
            },
            RecompMenuItem {
                id: 57632,
                flags: 0x0000,
                text: "C&lear Selection",
                children: &[],
            },
            RecompMenuItem {
                id: 57642,
                flags: 0x0000,
                text: "Select &All",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 37663,
                flags: 0x0000,
                text: "C&opy To...",
                children: &[],
            },
            RecompMenuItem {
                id: 37664,
                flags: 0x0000,
                text: "Paste &From...",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 37680,
                flags: 0x0000,
                text: "Flip/&Rotate...",
                children: &[],
            },
            RecompMenuItem {
                id: 37681,
                flags: 0x0000,
                text: "&Stretch/Skew...",
                children: &[],
            },
            RecompMenuItem {
                id: 37682,
                flags: 0x0080,
                text: "&Invert Colors",
                children: &[],
            },
        ],
    },
];

pub const MENU_THUMBNAIL_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "Thumbnail",
        children: &[
            RecompMenuItem {
                id: 57689,
                flags: 0x0080,
                text: "Thumbnail",
                children: &[],
            },
        ],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (2, MENU_MAIN),
    (4, MENU_INPLACE),
    (5, MENU_EMBEDDED),
    (113, MENU_TEXT_CTX),
    (118, MENU_SELECTION_CTX),
    (119, MENU_THUMBNAIL_CTX),
];

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x0B, key: 0x0041, cmd: 57642 },
    RecompAccel { virt: 0x0B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x0B, key: 0x0045, cmd: 37683 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 37673 },
    RecompAccel { virt: 0x0B, key: 0x0047, cmd: 37677 },
    RecompAccel { virt: 0x0B, key: 0x0049, cmd: 37682 },
    RecompAccel { virt: 0x0B, key: 0x004C, cmd: 59416 },
    RecompAccel { virt: 0x0B, key: 0x004E, cmd: 57600 },
    RecompAccel { virt: 0x0F, key: 0x004E, cmd: 37684 },
    RecompAccel { virt: 0x0B, key: 0x004F, cmd: 57601 },
    RecompAccel { virt: 0x0B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x0B, key: 0x0052, cmd: 37680 },
    RecompAccel { virt: 0x0B, key: 0x0053, cmd: 57603 },
    RecompAccel { virt: 0x0B, key: 0x0054, cmd: 59415 },
    RecompAccel { virt: 0x0B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x0B, key: 0x006B, cmd: 6811 },
    RecompAccel { virt: 0x13, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x03, key: 0x002E, cmd: 57632 },
    RecompAccel { virt: 0x07, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x03, key: 0x001B, cmd: 57692 },
    RecompAccel { virt: 0x0B, key: 0x0059, cmd: 57644 },
    RecompAccel { virt: 0x0B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x07, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x0B, key: 0x0022, cmd: 37671 },
    RecompAccel { virt: 0x0B, key: 0x0021, cmd: 37670 },
    RecompAccel { virt: 0x0B, key: 0x006D, cmd: 6810 },
    RecompAccel { virt: 0x0B, key: 0x0057, cmd: 37681 },
    RecompAccel { virt: 0x0B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x8B, key: 0x005A, cmd: 57643 },
];

pub const ACCEL_INPLACE: &[RecompAccel] = &[
    RecompAccel { virt: 0x0B, key: 0x0041, cmd: 57642 },
    RecompAccel { virt: 0x0B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x0B, key: 0x0045, cmd: 37683 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 37673 },
    RecompAccel { virt: 0x0B, key: 0x0047, cmd: 37677 },
    RecompAccel { virt: 0x0B, key: 0x0049, cmd: 37682 },
    RecompAccel { virt: 0x0B, key: 0x004C, cmd: 59416 },
    RecompAccel { virt: 0x0F, key: 0x004E, cmd: 37684 },
    RecompAccel { virt: 0x0B, key: 0x0052, cmd: 37680 },
    RecompAccel { virt: 0x0B, key: 0x0054, cmd: 59415 },
    RecompAccel { virt: 0x0B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x0B, key: 0x006B, cmd: 6811 },
    RecompAccel { virt: 0x13, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x03, key: 0x002E, cmd: 57632 },
    RecompAccel { virt: 0x07, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x03, key: 0x001B, cmd: 57693 },
    RecompAccel { virt: 0x03, key: 0x0070, cmd: 57666 },
    RecompAccel { virt: 0x0B, key: 0x0059, cmd: 57644 },
    RecompAccel { virt: 0x0B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x07, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x0B, key: 0x0022, cmd: 37671 },
    RecompAccel { virt: 0x0B, key: 0x0021, cmd: 37670 },
    RecompAccel { virt: 0x0B, key: 0x006D, cmd: 6810 },
    RecompAccel { virt: 0x0B, key: 0x0057, cmd: 37681 },
    RecompAccel { virt: 0x0B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x8B, key: 0x005A, cmd: 57643 },
];

pub const ACCEL_EMBEDDED: &[RecompAccel] = &[
    RecompAccel { virt: 0x0B, key: 0x0041, cmd: 57642 },
    RecompAccel { virt: 0x0B, key: 0x0043, cmd: 57634 },
    RecompAccel { virt: 0x0B, key: 0x0045, cmd: 37683 },
    RecompAccel { virt: 0x0B, key: 0x0046, cmd: 37673 },
    RecompAccel { virt: 0x0B, key: 0x0047, cmd: 37677 },
    RecompAccel { virt: 0x0B, key: 0x0049, cmd: 37682 },
    RecompAccel { virt: 0x0B, key: 0x004C, cmd: 59416 },
    RecompAccel { virt: 0x0B, key: 0x0050, cmd: 57607 },
    RecompAccel { virt: 0x0B, key: 0x0052, cmd: 37680 },
    RecompAccel { virt: 0x0B, key: 0x0053, cmd: 57610 },
    RecompAccel { virt: 0x0B, key: 0x0054, cmd: 59415 },
    RecompAccel { virt: 0x0B, key: 0x0056, cmd: 57637 },
    RecompAccel { virt: 0x0B, key: 0x006B, cmd: 6811 },
    RecompAccel { virt: 0x13, key: 0x0008, cmd: 57643 },
    RecompAccel { virt: 0x03, key: 0x002E, cmd: 57632 },
    RecompAccel { virt: 0x07, key: 0x002E, cmd: 57635 },
    RecompAccel { virt: 0x03, key: 0x001B, cmd: 57692 },
    RecompAccel { virt: 0x03, key: 0x0070, cmd: 57670 },
    RecompAccel { virt: 0x0B, key: 0x0059, cmd: 57644 },
    RecompAccel { virt: 0x0B, key: 0x002D, cmd: 57634 },
    RecompAccel { virt: 0x07, key: 0x002D, cmd: 57637 },
    RecompAccel { virt: 0x0B, key: 0x0022, cmd: 37671 },
    RecompAccel { virt: 0x0B, key: 0x0021, cmd: 37670 },
    RecompAccel { virt: 0x0B, key: 0x006D, cmd: 6810 },
    RecompAccel { virt: 0x0B, key: 0x0057, cmd: 37681 },
    RecompAccel { virt: 0x0B, key: 0x0058, cmd: 57635 },
    RecompAccel { virt: 0x8B, key: 0x005A, cmd: 57643 },
];

pub const ALL_ACCELS: &[(u32, &[RecompAccel])] = &[
    (2, ACCEL_MAIN),
    (4, ACCEL_INPLACE),
    (5, ACCEL_EMBEDDED),
];

pub const STRINGS: &[(u32, &str)] = &[
    (2, "Paint\nuntitled\nBitmap Image\nBitmap Files (*.bmp)\n.bmp\nPaint.Picture\nBitmap Image"),
    (6, ".bmp"),
    (7, ".gif"),
    (8, ".jpg"),
    (9, ".ico"),
    (10, ".pcx"),
    (11, "PCX Files"),
    (12, "Icon Files"),
    (13, "Monochrome Bitmap (*.bmp;*.dib)"),
    (14, "16 Color Bitmap (*.bmp;*.dib)"),
    (15, "256 Color Bitmap (*.bmp;*.dib)"),
    (16, "24-bit Bitmap (*.bmp;*.dib)"),
    (17, ".pcd"),
    (18, ".pic"),
    (19, "All Files"),
    (20, "Palette|*.pal|"),
    (21, ".png"),
    (22, ".tga"),
    (23, ".tif"),
    (24, ".pal"),
    (25, "untitled.pal"),
    (28, ".dib"),
    (29, ".rle"),
    (30, "OLE 2.0 was unable to start.\nMake sure that you are using the correct version of the OLE libraries."),
    (33, "All Picture Files"),
    (110, "Places the text."),
    (620, "Selects a rectangular part of the picture to move, copy, or edit.\nSelect"),
    (621, "Selects a free-form part of the picture to move, copy, or edit.\nFree-Form Select"),
    (622, "Inserts text into the picture.\nText"),
    (623, "Fills an area with the current drawing color.\nFill With Color"),
    (624, "Draws a straight line with the selected line width.\nLine"),
    (627, "Draws using an airbrush of the selected size.\nAirbrush"),
    (628, "Draws a curved line with the selected line width.\nCurve"),
    (632, "Draws a polygon with the selected fill style.\nPolygon"),
    (634, "Draws a rounded rectangle with the selected fill style.\nRounded Rectangle"),
    (636, "Draws a free-form line one pixel wide.\nPencil"),
    (637, "Erases a portion of the picture, using the selected eraser shape.\nEraser/Color Eraser"),
    (638, "Changes the magnification.\nMagnifier"),
    (639, "Picks up a color from the picture for drawing.\nPick Color"),
    (640, "Draws using a brush with the selected shape and size.\nBrush"),
    (641, "Draws a rectangle with the selected fill style.\nRectangle"),
    (642, "Draws a filled rectangle."),
    (643, "Draws an ellipse with the selected fill style.\nEllipse"),
    (644, "Draws a filled ellipse."),
    (1000, "Not enough room to paste text.\nEnlarge the text area and try again."),
    (2051, "Paint cannot open this file."),
    (2052, "Paint cannot read this file."),
    (2054, "This file is read-only.\nTo save your changes, use a different filename."),
    (2056, "This file is already open."),
    (2064, "This is not a valid .PCS file."),
    (2067, "This file is open for editing and cannot be overwritten.\nUse a different filename to save your changes."),
    (2083, "This is not a valid bitmap file, or its format is not currently supported."),
    (2084, "This is not a valid icon."),
    (2085, "This is not a valid cursor."),
    (2090, "Save was interrupted, so your file has not been saved."),
    (2092, "You cannot save to a read-only file.\nUse a different file name."),
    (2096, "This file is already in use.\nClose the program, and then try again."),
    (2110, "Paint cannot save this file."),
    (2152, "Paint cannot save to the same filename with a different file type.\nUse a different filename to save your changes."),
    (2210, "The grid spacing must be an integer between %d and %d."),
    (2240, "There is not enough memory or resources to complete operation.\nClose some programs, and then try again."),
    (2241, "Low on memory or resources.\nClose some programs, and then try again."),
    (2247, "Group error."),
    (2248, "Paint was unable to print your document. Please make sure you have sufficient disk space and that your printer is working correctly."),
    (2297, "Saving into this format may cause some loss of color information.\nDo you want to continue?"),
    (2298, "Converting to black and white cannot be undone.  This action affects the current file and may cause some loss of color information.\nDo you want to continue?"),
    (2299, "Bitmaps must be greater than one pixel on a side."),
    (2300, "CFileException"),
    (2301, "Generic error."),
    (2302, "File not found."),
    (2303, "Bad path."),
    (2304, "Too many open files."),
    (2305, "Access denied."),
    (2306, "Invalid file."),
    (2307, "Remove current folder."),
    (2308, "Folder full."),
    (2309, "Bad seek."),
    (2310, "Hard IO error."),
    (2311, "Sharing violation."),
    (2312, "Lock violation."),
    (2313, "Disk full."),
    (2314, "End of file."),
    (2445, "Error getting the Clipboard Data!"),
    (2446, "No Printer Found @ page setup"),
    (2447, "Unable to communicate with the device. Verify the device is properly connected and try again."),
    (2448, "Unable to retrieve image from device. Verify the device is properly connected and try again."),
    (2449, "Downloading picture"),
    (2450, "Reading data from the device (%d%% complete)"),
    (2451, "Processing data (%d%% complete)"),
    (2452, "Transferring data (%d%% complete)"),
    (3550, "            "),
    (3551, "            "),
    (6868, "Makes the current selection either opaque or transparent."),
    (6869, "Creates a new color."),
    (6870, "Uses a previously saved palette of colors."),
    (6871, "Saves the current palette of colors to a file."),
    (7057, "You must save the file before choosing it as background."),
    (9233, "The selection is now larger than the bitmap.\nWould you like the bitmap enlarged?"),
    (9234, "The image in the clipboard is larger than the bitmap.\nWould you like the bitmap enlarged?"),
    (10015, "The file is not in the correct format."),
    (32776, "Resets the text to be without any attributes."),
    (32777, "Sets or clears the text bold attribute."),
    (32778, "Sets or clears the text italic attribute."),
    (32780, "Selects the font used by the text."),
    (32781, "Selects the point size of the text."),
    (32789, "Sets or clears the text underline attribute."),
    (32791, "Shows or hides the tooltips."),
    (32792, "Show Paint Help."),
    (37662, "Sends a picture by using mail or fax."),
    (37663, "Copies the selection to a file."),
    (37664, "Pastes a file into the selection."),
    (37665, "Selects the scanner or camera device."),
    (37666, "Downloads a new document from a scanner or camera."),
    (37670, "Zooms the picture to 100%."),
    (37671, "Zooms the picture to 400%."),
    (37672, "Zooms the picture."),
    (37673, "Displays the entire picture."),
    (37676, "Shows or hides the thumbnail view of the picture."),
    (37677, "Shows or hides the grid."),
    (37678, "Shows or hides the text toolbar."),
    (37680, "Flips or rotates the picture or a selection."),
    (37681, "Stretches or skews the picture or a selection."),
    (37682, "Inverts the colors of the picture or a selection."),
    (37683, "Changes the attributes of the picture."),
    (37684, "Clears the picture or selection."),
    (37685, "The font size must be a numeric value."),
    (37686, "Contains commands for working with the selected item(s)."),
    (37687, "Contains commands for selecting and transferring items."),
    (37688, "Contains commands for customizing this window."),
    (37689, "Contains commands for manipulating pictures and setting attributes."),
    (37690, "Contains commands for using custom colors and drawing options."),
    (37691, "Contains commands for displaying Help for and information about Paint."),
    (41747, "Cannot save file."),
    (41748, "Error removing temporary file."),
    (41749, "Get Colors"),
    (41750, "Save Colors"),
    (41751, "Edit Colors"),
    (41752, "Copy To"),
    (41753, "Paste From"),
    (41754, "Select Color"),
    (41755, "File last saved:\tNot Available"),
    (41756, "Size on disk:\tNot Available"),
    (41757, "File last saved:\t%s"),
    (41758, "Size on disk:\t%s bytes"),
    (41759, "Resolution:\tNot Available"),
    (41760, "Resolution:\t%d x %d dots per inch"),
    (42047, "Painting"),
    (44036, "Bitmap"),
    (44108, "Colors"),
    (44109, "Fonts"),
    (44111, "Thumbnail"),
    (44112, "Tools"),
    (44227, " "),
    (44700, "x"),
    (44701, ","),
    (57344, "Paint"),
    (57345, "For Help, click Help Topics on the Help Menu."),
    (57346, "Select an area on which to get Help."),
    (57600, "Creates a new document."),
    (57601, "Opens an existing document."),
    (57602, "Closes the active document."),
    (57603, "Saves the active document."),
    (57604, "Saves the active document with a new name."),
    (57605, "Changes the page layout."),
    (57606, "Specifies the default printer setup."),
    (57607, "Prints the active document and sets printing options."),
    (57609, "Displays full pages."),
    (57616, "Opens this document."),
    (57617, "Opens this document."),
    (57618, "Opens this document."),
    (57619, "Opens this document."),
    (57632, "Deletes the selection."),
    (57633, "Erases everything."),
    (57634, "Copies the selection and puts it on the Clipboard."),
    (57635, "Cuts the selection and puts it on the Clipboard."),
    (57636, "Finds the specified text."),
    (57637, "Inserts the contents of the Clipboard."),
    (57640, "Repeats the last action."),
    (57641, "Replaces specific text with different text."),
    (57642, "Selects everything."),
    (57643, "Undoes the last action."),
    (57644, "Redoes the previously undone action."),
    (57664, "Displays program information, version number, and copyright."),
    (57665, "Quits Paint."),
    (57666, "Opens Paint Help."),
    (57668, "Displays instructions about how to use Help."),
    (57669, "Displays Help for areas you click on."),
    (57670, "Displays Help for the current task or command."),
    (57675, "Centers this bitmap as the desktop background."),
    (57677, "Tiles this bitmap as the desktop background."),
    (57683, "Sends the selection using mail or fax."),
    (57684, "Prints the selection."),
    (57689, "Shows or hides the thumbnail."),
    (57690, "Shows Paint Help."),
    (57691, "Microsoft\\Windows\\CurrentVersion\\Applets"),
    (59393, "Shows or hides the status bar."),
    (59415, "Shows or hides the tool box."),
    (59416, "Shows or hides the color box."),
    (59417, "To vertically edit text, you must use an East Asian font."),
    (59418, "Paintbrush Picture"),
    (59419, "Bitmap Image"),
    (59420, "&Edit"),
    (59421, "&Open"),
    (59500, "%s\n%s\n%s"),
    (59501, "%s\n%s"),
    (61184, "Changes the window size."),
    (61185, "Changes the window position."),
    (61186, "Reduces the window to an icon."),
    (61187, "Enlarges the window to full size."),
    (61188, "Switches to the next document window."),
    (61189, "Switches to the previous document window."),
    (61190, "Closes the active window and asks if you want to save changes."),
    (61202, "Restores the window to normal size."),
    (61203, "Activates the task list."),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS
        .binary_search_by_key(&id, |(sid, _)| *sid)
        .ok()
        .map(|idx| STRINGS[idx].1)
}

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().find(|d| d.res_id == res_id)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaintTool {
    FreeFormSelect,
    Select,
    Eraser,
    FillWithColor,
    PickColor,
    Magnifier,
    Pencil,
    Brush,
    Airbrush,
    Text,
    Line,
    Curve,
    Rectangle,
    Polygon,
    Ellipse,
    RoundedRectangle,
}

impl PaintTool {
    pub const fn from_command_id(id: u32) -> Option<Self> {
        match id {
            IDMB_PICKTOOL => Some(Self::Select),
            IDMB_PICKRGNTOOL => Some(Self::FreeFormSelect),
            IDMB_TEXTTOOL => Some(Self::Text),
            IDMB_FILLTOOL => Some(Self::FillWithColor),
            IDMB_LINETOOL => Some(Self::Line),
            IDMB_AIRBTOOL => Some(Self::Airbrush),
            IDMB_CURVETOOL => Some(Self::Curve),
            IDMB_POLYTOOL => Some(Self::Polygon),
            IDMB_RNDRECTTOOL => Some(Self::RoundedRectangle),
            IDMB_PENCILTOOL => Some(Self::Pencil),
            IDMB_ERASERTOOL => Some(Self::Eraser),
            IDMB_ZOOMTOOL => Some(Self::Magnifier),
            IDMB_EDROPPTOOL => Some(Self::PickColor),
            IDMB_BRUSHTOOL => Some(Self::Brush),
            IDMB_RECTTOOL => Some(Self::Rectangle),
            IDMB_ELLIPSETOOL => Some(Self::Ellipse),
            _ => None,
        }
    }

    pub const fn command_id(self) -> u32 {
        match self {
            Self::Select => IDMB_PICKTOOL,
            Self::FreeFormSelect => IDMB_PICKRGNTOOL,
            Self::Text => IDMB_TEXTTOOL,
            Self::FillWithColor => IDMB_FILLTOOL,
            Self::Line => IDMB_LINETOOL,
            Self::Airbrush => IDMB_AIRBTOOL,
            Self::Curve => IDMB_CURVETOOL,
            Self::Polygon => IDMB_POLYTOOL,
            Self::RoundedRectangle => IDMB_RNDRECTTOOL,
            Self::Pencil => IDMB_PENCILTOOL,
            Self::Eraser => IDMB_ERASERTOOL,
            Self::Magnifier => IDMB_ZOOMTOOL,
            Self::PickColor => IDMB_EDROPPTOOL,
            Self::Brush => IDMB_BRUSHTOOL,
            Self::Rectangle => IDMB_RECTTOOL,
            Self::Ellipse => IDMB_ELLIPSETOOL,
        }
    }
}

/// Authentic 28-color Windows XP Paint palette (two rows of 14 colors).
pub const XP_PAINT_PALETTE: [[u8; 4]; 28] = [
    [0x00, 0x00, 0x00, 0xFF],
    [0x80, 0x80, 0x80, 0xFF],
    [0x80, 0x00, 0x00, 0xFF],
    [0x80, 0x80, 0x00, 0xFF],
    [0x00, 0x80, 0x00, 0xFF],
    [0x00, 0x80, 0x80, 0xFF],
    [0x00, 0x00, 0x80, 0xFF],
    [0x80, 0x00, 0x80, 0xFF],
    [0x80, 0x80, 0x40, 0xFF],
    [0x00, 0x40, 0x40, 0xFF],
    [0x00, 0x80, 0xFF, 0xFF],
    [0x00, 0x40, 0x80, 0xFF],
    [0x40, 0x00, 0xFF, 0xFF],
    [0x80, 0x40, 0x00, 0xFF],
    [0xFF, 0xFF, 0xFF, 0xFF],
    [0xC0, 0xC0, 0xC0, 0xFF],
    [0xFF, 0x00, 0x00, 0xFF],
    [0xFF, 0xFF, 0x00, 0xFF],
    [0x00, 0xFF, 0x00, 0xFF],
    [0x00, 0xFF, 0xFF, 0xFF],
    [0x00, 0x00, 0xFF, 0xFF],
    [0xFF, 0x00, 0xFF, 0xFF],
    [0xFF, 0xFF, 0x80, 0xFF],
    [0x00, 0xFF, 0x80, 0xFF],
    [0x80, 0xFF, 0xFF, 0xFF],
    [0x80, 0x80, 0xFF, 0xFF],
    [0xFF, 0x00, 0x80, 0xFF],
    [0xFF, 0x80, 0x40, 0xFF],
];

/// Mouse button used for interactive Paint canvas operations.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaintButton {
    Left,
    Right,
}

/// Brush tip geometry matching Windows XP Paint's 4 brush shapes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrushShape {
    Circle,
    Square,
    SlashForward,
    SlashBackward,
}

/// Fill style for closed shape tools (Rectangle, RoundedRectangle, Ellipse, Polygon).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeFillMode {
    Outline,
    FillAndOutline,
    FillOnly,
}

/// In-progress interactive text insertion box created by `PaintTool::Text`.
#[derive(Clone, Debug, PartialEq)]
pub struct ActiveTextBox {
    pub rect: PxRect,
    pub text: String,
    pub font_size_px: f32,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CanvasSnapshot {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

#[derive(Clone, Debug)]
struct DragState {
    tool: PaintTool,
    button: PaintButton,
    start: (i32, i32),
    current: (i32, i32),
    base_snapshot: Option<CanvasSnapshot>,
}

fn normalized_rect(x0: i32, y0: i32, x1: i32, y1: i32) -> PxRect {
    let min_x = x0.min(x1);
    let min_y = y0.min(y1);
    let max_x = x0.max(x1);
    let max_y = y0.max(y1);
    PxRect {
        x: min_x,
        y: min_y,
        w: (max_x - min_x) + 1,
        h: (max_y - min_y) + 1,
    }
}

fn clamp_rect_to_canvas(rect: PxRect, canvas_w: u32, canvas_h: u32) -> Option<PxRect> {
    let x0 = rect.x.clamp(0, canvas_w as i32);
    let y0 = rect.y.clamp(0, canvas_h as i32);
    let x1 = (rect.x + rect.w).clamp(0, canvas_w as i32);
    let y1 = (rect.y + rect.h).clamp(0, canvas_h as i32);
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    Some(PxRect {
        x: x0,
        y: y0,
        w: x1 - x0,
        h: y1 - y0,
    })
}

/// Live reassembled Windows XP Paint runtime.
#[derive(Clone, Debug)]
pub struct WinXpMsPaintRecomp {
    pub root_hwnd: u32,
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
    pub fg_color: [u8; 4],
    pub bg_color: [u8; 4],
    pub active_tool: PaintTool,
    pub zoom_percent: u32,
    pub show_toolbox: bool,
    pub show_colorbox: bool,
    pub show_statusbar: bool,
    pub show_text_toolbar: bool,
    pub show_grid: bool,
    pub show_thumbnail: bool,
    pub view_bitmap_fullscreen: bool,
    pub draw_opaque: bool,
    pub monochrome: bool,
    pub selection: Option<PxRect>,
    pub exit_requested: bool,
    pub last_command: Option<u32>,
    pub brush_shape: BrushShape,
    pub brush_size: u32,
    pub eraser_size: u32,
    pub line_width: u32,
    pub shape_fill_mode: ShapeFillMode,
    pub text_font_size: f32,
    pub text_bold: bool,
    pub text_italic: bool,
    pub text_underline: bool,
    pub viewport_origin: (i32, i32),
    pub cursor_pos: Option<(i32, i32)>,
    pub status_text: String,
    pub dirty: bool,
    previous_tool: PaintTool,
    max_undo_levels: usize,
    undo_stack: Vec<CanvasSnapshot>,
    redo_stack: Vec<CanvasSnapshot>,
    clipboard: Option<CanvasSnapshot>,
    active_drag: Option<DragState>,
    active_text: Option<ActiveTextBox>,
    curve_points: Vec<(i32, i32)>,
    curve_base: Option<CanvasSnapshot>,
    curve_button: PaintButton,
    polygon_points: Vec<(i32, i32)>,
    polygon_base: Option<CanvasSnapshot>,
    polygon_button: PaintButton,
    spray_seed: u32,
    active_dialog: Option<RecompDialogTree>,
    next_dialog_hwnd: u32,
}

impl Default for WinXpMsPaintRecomp {
    fn default() -> Self {
        Self::new(0x0002_0000, 64, 64)
    }
}

impl WinXpMsPaintRecomp {
    pub fn new(root_hwnd: u32, width: u32, height: u32) -> Self {
        let w = width.max(1);
        let h = height.max(1);
        let bg = [0xFF, 0xFF, 0xFF, 0xFF];
        let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }
        Self {
            root_hwnd,
            width: w,
            height: h,
            pixels,
            fg_color: [0x00, 0x00, 0x00, 0xFF],
            bg_color: bg,
            active_tool: PaintTool::Pencil,
            zoom_percent: 100,
            show_toolbox: true,
            show_colorbox: true,
            show_statusbar: true,
            show_text_toolbar: false,
            show_grid: false,
            show_thumbnail: false,
            view_bitmap_fullscreen: false,
            draw_opaque: true,
            monochrome: false,
            selection: None,
            exit_requested: false,
            last_command: None,
            brush_shape: BrushShape::Circle,
            brush_size: 3,
            eraser_size: 4,
            line_width: 1,
            shape_fill_mode: ShapeFillMode::Outline,
            text_font_size: 11.0,
            text_bold: false,
            text_italic: false,
            text_underline: false,
            viewport_origin: (0, 0),
            cursor_pos: None,
            status_text: load_string(57345)
                .unwrap_or("For Help, click Help Topics on the Help Menu.")
                .to_string(),
            dirty: false,
            previous_tool: PaintTool::Pencil,
            max_undo_levels: 32,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            clipboard: None,
            active_drag: None,
            active_text: None,
            curve_points: Vec::new(),
            curve_base: None,
            curve_button: PaintButton::Left,
            polygon_points: Vec::new(),
            polygon_base: None,
            polygon_button: PaintButton::Left,
            spray_seed: 0x5EED_1234,
            active_dialog: None,
            next_dialog_hwnd: root_hwnd + 0x100,
        }
    }

    fn snapshot_current(&self) -> CanvasSnapshot {
        CanvasSnapshot {
            width: self.width,
            height: self.height,
            pixels: self.pixels.clone(),
        }
    }

    fn push_undo_snapshot(&mut self, snap: CanvasSnapshot) {
        let cap = self.max_undo_levels.max(1);
        while self.undo_stack.len() >= cap {
            self.undo_stack.remove(0);
        }
        self.undo_stack.push(snap);
        self.redo_stack.clear();
        self.dirty = true;
    }

    fn push_undo(&mut self) {
        let snap = self.snapshot_current();
        self.push_undo_snapshot(snap);
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo_depth(&self) -> usize {
        self.undo_stack.len()
    }

    pub fn redo_depth(&self) -> usize {
        self.redo_stack.len()
    }

    pub fn set_max_undo_levels(&mut self, max_levels: usize) {
        self.max_undo_levels = max_levels.max(1);
        while self.undo_stack.len() > self.max_undo_levels {
            self.undo_stack.remove(0);
        }
    }

    pub fn undo(&mut self) -> bool {
        self.cancel_interaction();
        if let Some(prev) = self.undo_stack.pop() {
            let cur = self.snapshot_current();
            self.redo_stack.push(cur);
            self.width = prev.width;
            self.height = prev.height;
            self.pixels = prev.pixels;
            self.selection = None;
            return true;
        }
        false
    }

    pub fn redo(&mut self) -> bool {
        self.cancel_interaction();
        if let Some(next) = self.redo_stack.pop() {
            let cur = self.snapshot_current();
            self.undo_stack.push(cur);
            self.width = next.width;
            self.height = next.height;
            self.pixels = next.pixels;
            self.selection = None;
            return true;
        }
        false
    }

    pub fn active_text(&self) -> Option<&ActiveTextBox> {
        self.active_text.as_ref()
    }

    pub fn set_tool(&mut self, tool: PaintTool) {
        if self.active_tool == PaintTool::Text && tool != PaintTool::Text {
            let _ = self.commit_text();
        }
        if self.active_tool == PaintTool::Polygon && tool != PaintTool::Polygon {
            let _ = self.finish_polygon();
        }
        if self.active_tool == PaintTool::Curve && tool != PaintTool::Curve {
            if let Some(base) = self.curve_base.take() {
                self.pixels.copy_from_slice(&base.pixels);
            }
            self.curve_points.clear();
        }
        if self.active_tool != tool {
            if self.active_tool != PaintTool::PickColor {
                self.previous_tool = self.active_tool;
            }
            self.active_tool = tool;
            if let Some(desc) = load_string(tool.command_id()) {
                self.status_text = desc.lines().next().unwrap_or(desc).to_string();
            }
        }
    }

    pub fn select_palette_color(&mut self, index: usize, button: PaintButton) -> Option<[u8; 4]> {
        let color = *XP_PAINT_PALETTE.get(index)?;
        match button {
            PaintButton::Left => self.fg_color = color,
            PaintButton::Right => self.bg_color = color,
        }
        Some(color)
    }

    /// Sets the stroke line width in pixels (clamped to 1..=16).
    pub fn set_line_width(&mut self, width: u32) -> u32 {
        self.line_width = width.clamp(1, 16);
        self.line_width
    }

    /// Cycles stroke width across the standard 1px, 3px, 5px, 8px presets.
    pub fn cycle_stroke_size(&mut self) -> u32 {
        self.line_width = match self.line_width {
            1 => 3,
            3 => 5,
            5 => 8,
            _ => 1,
        };
        self.line_width
    }

    /// Computes `(tool_w, color_h, status_h, canvas_h)` for window chrome hit-testing.
    fn chrome_metrics(&self, w: u32, h: u32) -> (i32, i32, i32, i32) {
        let iw = w.max(1) as i32;
        let ih = h.max(1) as i32;
        let status_h = if self.show_statusbar && ih > 40 { 20 } else { 0 };
        let color_h = if self.show_colorbox && ih > status_h + 60 {
            36
        } else {
            0
        };
        let tool_w = if self.show_toolbox && iw > 80 { 56 } else { 0 };
        let canvas_h = (ih - status_h - color_h).max(1);
        (tool_w, color_h, status_h, canvas_h)
    }

    /// Dispatches a window-coordinate pointer press across the toolbox, tool options box,
    /// bottom 28-color palette (left = Color 1, right = Color 2), and zoomed canvas viewport.
    pub fn handle_window_pointer_down(
        &mut self,
        x: i32,
        y: i32,
        w: u32,
        h: u32,
        button: PaintButton,
    ) -> bool {
        const TOOLS: [PaintTool; 16] = [
            PaintTool::FreeFormSelect,
            PaintTool::Select,
            PaintTool::Eraser,
            PaintTool::FillWithColor,
            PaintTool::PickColor,
            PaintTool::Magnifier,
            PaintTool::Pencil,
            PaintTool::Brush,
            PaintTool::Airbrush,
            PaintTool::Text,
            PaintTool::Line,
            PaintTool::Curve,
            PaintTool::Rectangle,
            PaintTool::Polygon,
            PaintTool::Ellipse,
            PaintTool::RoundedRectangle,
        ];
        let ih = h.max(1) as i32;
        let (tool_w, color_h, status_h, canvas_h) = self.chrome_metrics(w, h);

        // 1. Left toolbox (16 tools, 2x8 grid at y=4..196).
        if tool_w > 0 && x >= 4 && x < 52 && y >= 4 && y < 196.min(canvas_h) {
            let col = (x - 4) / 24;
            let row = (y - 4) / 24;
            if (0..2).contains(&col) && (0..8).contains(&row) {
                let idx = (row * 2 + col) as usize;
                if let Some(&tool) = TOOLS.get(idx) {
                    self.set_tool(tool);
                    return true;
                }
            }
        }

        // 2. Left toolbox options well (y=200..266): stroke widths, fill mode, eraser/brush/zoom.
        if tool_w > 0 && x >= 4 && x < 50 && y >= 200 && y < 266.min(canvas_h) {
            let rel_y = y - 202;
            match self.active_tool {
                PaintTool::Line | PaintTool::Curve => {
                    const WIDTHS: [u32; 4] = [1, 3, 5, 8];
                    let slot = (rel_y / 15).clamp(0, 3) as usize;
                    self.set_line_width(WIDTHS[slot]);
                    return true;
                }
                PaintTool::Rectangle
                | PaintTool::RoundedRectangle
                | PaintTool::Ellipse
                | PaintTool::Polygon => {
                    let slot = (rel_y / 20).clamp(0, 2);
                    self.shape_fill_mode = match slot {
                        0 => ShapeFillMode::Outline,
                        1 => ShapeFillMode::FillAndOutline,
                        _ => ShapeFillMode::FillOnly,
                    };
                    return true;
                }
                PaintTool::Eraser => {
                    const SIZES: [u32; 4] = [4, 6, 8, 10];
                    let slot = (rel_y / 15).clamp(0, 3) as usize;
                    self.eraser_size = SIZES[slot];
                    return true;
                }
                PaintTool::Brush => {
                    let slot = (rel_y / 15).clamp(0, 3);
                    self.brush_shape = match slot {
                        0 => BrushShape::Circle,
                        1 => BrushShape::Square,
                        2 => BrushShape::SlashForward,
                        _ => BrushShape::SlashBackward,
                    };
                    return true;
                }
                PaintTool::Magnifier => {
                    const ZOOMS: [u32; 4] = [100, 200, 600, 800];
                    let slot = (rel_y / 15).clamp(0, 3) as usize;
                    self.set_zoom(ZOOMS[slot]);
                    return true;
                }
                PaintTool::Select | PaintTool::FreeFormSelect | PaintTool::Text => {
                    self.draw_opaque = rel_y < 30;
                    return true;
                }
                _ => {}
            }
        }

        // 3. Bottom 28-color palette (left = Color 1, right = Color 2).
        if color_h > 0 {
            let cy = ih - status_h - color_h;
            if y >= cy + 4 && y < cy + 34 && x >= 40 {
                let col = (x - 40) / 16;
                let row = (y - (cy + 4)) / 15;
                if (0..14).contains(&col) && (0..2).contains(&row) {
                    let idx = (row * 14 + col) as usize;
                    return self.select_palette_color(idx, button).is_some();
                }
            }
        }

        // 4. Canvas viewport.
        if x >= tool_w && y >= 0 && y < canvas_h {
            let (cx, cy) = self.screen_to_canvas(x - tool_w, y);
            return self.pointer_down(cx, cy, button);
        }

        false
    }

    /// Dispatches a window-coordinate pointer move (hover or active drag).
    pub fn handle_window_pointer_move(&mut self, x: i32, y: i32, w: u32, h: u32) -> bool {
        let (tool_w, _, _, canvas_h) = self.chrome_metrics(w, h);
        if x >= tool_w && y >= 0 && y < canvas_h {
            let (cx, cy) = self.screen_to_canvas(x - tool_w, y);
            if self.active_drag.is_some() {
                return self.pointer_move(cx, cy);
            }
            self.cursor_pos = Some((cx, cy));
            return true;
        }
        false
    }

    /// Dispatches a window-coordinate pointer release.
    pub fn handle_window_pointer_up(&mut self, x: i32, y: i32, w: u32, h: u32) -> bool {
        let (tool_w, _, _, _) = self.chrome_metrics(w, h);
        let (cx, cy) = self.screen_to_canvas((x - tool_w).max(0), y.max(0));
        self.pointer_up(cx, cy)
    }

    /// Dispatches a complete window-coordinate click (press + release).
    pub fn handle_window_click(
        &mut self,
        x: i32,
        y: i32,
        w: u32,
        h: u32,
        button: PaintButton,
    ) -> bool {
        let down = self.handle_window_pointer_down(x, y, w, h, button);
        let up = if self.active_drag.is_some() {
            self.handle_window_pointer_up(x, y, w, h)
        } else {
            false
        };
        down || up
    }

    pub fn set_zoom(&mut self, percent: u32) -> u32 {
        let snapped = match percent {
            0..=149 => 100,
            150..=299 => 200,
            300..=499 => 400,
            500..=699 => 600,
            _ => 800,
        };
        self.zoom_percent = snapped;
        if snapped == 100 {
            self.viewport_origin = (0, 0);
        }
        snapped
    }

    pub fn screen_to_canvas(&self, sx: i32, sy: i32) -> (i32, i32) {
        let scale = (self.zoom_percent / 100).max(1) as i32;
        let cx = self.viewport_origin.0 + sx.div_euclid(scale);
        let cy = self.viewport_origin.1 + sy.div_euclid(scale);
        (cx, cy)
    }

    pub fn get_pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let i = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        Some([
            self.pixels[i],
            self.pixels[i + 1],
            self.pixels[i + 2],
            self.pixels[i + 3],
        ])
    }

    pub fn set_pixel(&mut self, x: u32, y: u32, rgba: [u8; 4]) -> bool {
        if x >= self.width || y >= self.height {
            return false;
        }
        let i = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        self.pixels[i..i + 4].copy_from_slice(&rgba);
        true
    }

    fn set_pixel_i32(&mut self, x: i32, y: i32, rgba: [u8; 4]) {
        if x >= 0 && y >= 0 {
            self.set_pixel(x as u32, y as u32, rgba);
        }
    }

    fn get_pixel_i32(&self, x: i32, y: i32) -> Option<[u8; 4]> {
        if x >= 0 && y >= 0 {
            self.get_pixel(x as u32, y as u32)
        } else {
            None
        }
    }

    fn bresenham_points(x0: i32, y0: i32, x1: i32, y1: i32, mut plot: impl FnMut(i32, i32)) {
        let dx = (x1 - x0).abs();
        let sx = if x0 < x1 { 1 } else { -1 };
        let dy = -(y1 - y0).abs();
        let sy = if y0 < y1 { 1 } else { -1 };
        let mut err = dx + dy;
        let mut x = x0;
        let mut y = y0;
        loop {
            plot(x, y);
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

    fn stamp_disc(&mut self, cx: i32, cy: i32, diameter: u32, color: [u8; 4]) {
        let d = diameter.clamp(1, 32) as i32;
        if d <= 1 {
            self.set_pixel_i32(cx, cy, color);
            return;
        }
        let r = d / 2;
        let r_sq = r * r;
        for dy in -r..=r {
            for dx in -r..=r {
                if dx * dx + dy * dy <= r_sq {
                    self.set_pixel_i32(cx + dx, cy + dy, color);
                }
            }
        }
    }

    fn stamp_brush(&mut self, cx: i32, cy: i32, color: [u8; 4]) {
        let size = self.brush_size.clamp(1, 16) as i32;
        let half = size / 2;
        match self.brush_shape {
            BrushShape::Circle => self.stamp_disc(cx, cy, size as u32, color),
            BrushShape::Square => {
                let start_x = cx - half;
                let start_y = cy - half;
                for dy in 0..size {
                    for dx in 0..size {
                        self.set_pixel_i32(start_x + dx, start_y + dy, color);
                    }
                }
            }
            BrushShape::SlashForward => {
                for i in 0..size {
                    let off = i - half;
                    self.set_pixel_i32(cx + off, cy - off, color);
                }
            }
            BrushShape::SlashBackward => {
                for i in 0..size {
                    let off = i - half;
                    self.set_pixel_i32(cx + off, cy + off, color);
                }
            }
        }
    }

    fn stamp_eraser(&mut self, cx: i32, cy: i32, color_eraser: bool) {
        let size = self.eraser_size.clamp(1, 32) as i32;
        let half = size / 2;
        let start_x = cx - half;
        let start_y = cy - half;
        let fg = self.fg_color;
        let bg = self.bg_color;
        for dy in 0..size {
            for dx in 0..size {
                let px = start_x + dx;
                let py = start_y + dy;
                if color_eraser {
                    if self.get_pixel_i32(px, py) == Some(fg) {
                        self.set_pixel_i32(px, py, bg);
                    }
                } else {
                    self.set_pixel_i32(px, py, bg);
                }
            }
        }
    }

    fn stamp_airbrush(&mut self, cx: i32, cy: i32, color: [u8; 4]) {
        let radius = (self.brush_size.clamp(1, 16) as i32) + 2;
        let r_sq = radius * radius;
        let span = (radius * 2 + 1) as u32;
        for _ in 0..12 {
            self.spray_seed = self
                .spray_seed
                .wrapping_mul(1_664_525)
                .wrapping_add(1_013_904_223);
            let dx = ((self.spray_seed >> 16) % span) as i32 - radius;
            self.spray_seed = self
                .spray_seed
                .wrapping_mul(1_664_525)
                .wrapping_add(1_013_904_223);
            let dy = ((self.spray_seed >> 16) % span) as i32 - radius;
            if dx * dx + dy * dy <= r_sq {
                self.set_pixel_i32(cx + dx, cy + dy, color);
            }
        }
    }

    /// Draws a 1-pixel Bresenham pencil segment directly onto the canvas.
    pub fn draw_pencil_stroke(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, color: [u8; 4]) {
        Self::bresenham_points(x0, y0, x1, y1, |x, y| {
            self.set_pixel_i32(x, y, color);
        });
    }

    /// Draws a brush stroke using the current `brush_shape` and `brush_size`.
    pub fn draw_brush_stroke(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, color: [u8; 4]) {
        Self::bresenham_points(x0, y0, x1, y1, |x, y| {
            self.stamp_brush(x, y, color);
        });
    }

    /// Erases along a segment using `eraser_size`. When `color_eraser` is true,
    /// only pixels matching `fg_color` are replaced with `bg_color`.
    pub fn erase_stroke(&mut self, x0: i32, y0: i32, x1: i32, y1: i32, color_eraser: bool) {
        Self::bresenham_points(x0, y0, x1, y1, |x, y| {
            self.stamp_eraser(x, y, color_eraser);
        });
    }

    /// 4-connected iterative flood fill starting at `(x, y)`. Returns the count of filled pixels.
    pub fn flood_fill(&mut self, x: i32, y: i32, fill_color: [u8; 4]) -> usize {
        let Some(target) = self.get_pixel_i32(x, y) else {
            return 0;
        };
        if target == fill_color {
            return 0;
        }
        self.push_undo();
        let w = self.width;
        let h = self.height;
        let sx = x as u32;
        let sy = y as u32;
        let mut stack = vec![(sx, sy)];
        self.set_pixel(sx, sy, fill_color);
        let mut filled = 1usize;

        while let Some((px, py)) = stack.pop() {
            if px > 0 && self.get_pixel(px - 1, py) == Some(target) {
                self.set_pixel(px - 1, py, fill_color);
                stack.push((px - 1, py));
                filled += 1;
            }
            if px + 1 < w && self.get_pixel(px + 1, py) == Some(target) {
                self.set_pixel(px + 1, py, fill_color);
                stack.push((px + 1, py));
                filled += 1;
            }
            if py > 0 && self.get_pixel(px, py - 1) == Some(target) {
                self.set_pixel(px, py - 1, fill_color);
                stack.push((px, py - 1));
                filled += 1;
            }
            if py + 1 < h && self.get_pixel(px, py + 1) == Some(target) {
                self.set_pixel(px, py + 1, fill_color);
                stack.push((px, py + 1));
                filled += 1;
            }
        }
        filled
    }

    /// Eyedropper color sampling: updates `fg_color` on Left or `bg_color` on Right.
    pub fn pick_color(&mut self, x: i32, y: i32, button: PaintButton) -> Option<[u8; 4]> {
        let color = self.get_pixel_i32(x, y)?;
        match button {
            PaintButton::Left => self.fg_color = color,
            PaintButton::Right => self.bg_color = color,
        }
        Some(color)
    }

    /// Draws a straight line with the given pixel thickness.
    pub fn draw_line(
        &mut self,
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        color: [u8; 4],
        thickness: u32,
    ) {
        let t = thickness.clamp(1, 16);
        Self::bresenham_points(x0, y0, x1, y1, |x, y| {
            self.stamp_disc(x, y, t, color);
        });
    }

    /// Draws an axis-aligned rectangle with outline and/or fill.
    pub fn draw_rect(
        &mut self,
        rect: PxRect,
        outline: [u8; 4],
        fill: [u8; 4],
        mode: ShapeFillMode,
        thickness: u32,
    ) {
        if rect.w <= 0 || rect.h <= 0 {
            return;
        }
        let x0 = rect.x;
        let y0 = rect.y;
        let x1 = rect.x + rect.w - 1;
        let y1 = rect.y + rect.h - 1;
        let t = thickness.clamp(1, 16) as i32;

        if matches!(mode, ShapeFillMode::FillAndOutline | ShapeFillMode::FillOnly) {
            let body = if mode == ShapeFillMode::FillOnly {
                outline
            } else {
                fill
            };
            for y in y0..=y1 {
                for x in x0..=x1 {
                    self.set_pixel_i32(x, y, body);
                }
            }
        }
        if matches!(mode, ShapeFillMode::Outline | ShapeFillMode::FillAndOutline) {
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let on_border = (x - x0) < t || (x1 - x) < t || (y - y0) < t || (y1 - y) < t;
                    if on_border {
                        self.set_pixel_i32(x, y, outline);
                    }
                }
            }
        }
    }

    /// Draws a rounded rectangle with outline and/or fill.
    pub fn draw_rounded_rect(
        &mut self,
        rect: PxRect,
        outline: [u8; 4],
        fill: [u8; 4],
        mode: ShapeFillMode,
        thickness: u32,
    ) {
        if rect.w <= 0 || rect.h <= 0 {
            return;
        }
        let r = (rect.w.min(rect.h) / 4).clamp(1, 8);
        let t = thickness.clamp(1, 16) as i32;
        let x0 = rect.x;
        let y0 = rect.y;
        let x1 = rect.x + rect.w - 1;
        let y1 = rect.y + rect.h - 1;

        let inside_rounded = |px: i32, py: i32, inset: i32| -> bool {
            let ix0 = x0 + inset;
            let iy0 = y0 + inset;
            let ix1 = x1 - inset;
            let iy1 = y1 - inset;
            if px < ix0 || px > ix1 || py < iy0 || py > iy1 {
                return false;
            }
            let cr = (r - inset).max(0);
            if cr == 0 {
                return true;
            }
            let cx = if px < ix0 + cr {
                ix0 + cr
            } else if px > ix1 - cr {
                ix1 - cr
            } else {
                return true;
            };
            let cy = if py < iy0 + cr {
                iy0 + cr
            } else if py > iy1 - cr {
                iy1 - cr
            } else {
                return true;
            };
            let dx = px - cx;
            let dy = py - cy;
            dx * dx + dy * dy <= cr * cr
        };

        for y in y0..=y1 {
            for x in x0..=x1 {
                if !inside_rounded(x, y, 0) {
                    continue;
                }
                let in_interior = inside_rounded(x, y, t);
                match mode {
                    ShapeFillMode::FillOnly => self.set_pixel_i32(x, y, outline),
                    ShapeFillMode::Outline => {
                        if !in_interior {
                            self.set_pixel_i32(x, y, outline);
                        }
                    }
                    ShapeFillMode::FillAndOutline => {
                        self.set_pixel_i32(x, y, if in_interior { fill } else { outline });
                    }
                }
            }
        }
    }

    /// Draws an axis-aligned ellipse inside `rect` with outline and/or fill.
    pub fn draw_ellipse(
        &mut self,
        rect: PxRect,
        outline: [u8; 4],
        fill: [u8; 4],
        mode: ShapeFillMode,
        thickness: u32,
    ) {
        if rect.w <= 0 || rect.h <= 0 {
            return;
        }
        let x0 = rect.x;
        let y0 = rect.y;
        let x1 = rect.x + rect.w - 1;
        let y1 = rect.y + rect.h - 1;
        let cx = (x0 as f64 + x1 as f64) * 0.5;
        let cy = (y0 as f64 + y1 as f64) * 0.5;
        let rx = ((rect.w as f64) * 0.5).max(0.5);
        let ry = ((rect.h as f64) * 0.5).max(0.5);
        let t = thickness.clamp(1, 16) as f64;
        let inner_rx = (rx - t).max(0.0);
        let inner_ry = (ry - t).max(0.0);

        for y in y0..=y1 {
            for x in x0..=x1 {
                let dx = x as f64 - cx;
                let dy = y as f64 - cy;
                let outer = (dx / rx) * (dx / rx) + (dy / ry) * (dy / ry);
                if outer > 1.0 {
                    continue;
                }
                let in_interior = inner_rx > 0.0
                    && inner_ry > 0.0
                    && ((dx / inner_rx) * (dx / inner_rx) + (dy / inner_ry) * (dy / inner_ry)
                        <= 1.0);
                match mode {
                    ShapeFillMode::FillOnly => self.set_pixel_i32(x, y, outline),
                    ShapeFillMode::Outline => {
                        if !in_interior {
                            self.set_pixel_i32(x, y, outline);
                        }
                    }
                    ShapeFillMode::FillAndOutline => {
                        self.set_pixel_i32(x, y, if in_interior { fill } else { outline });
                    }
                }
            }
        }
    }

    /// Draws a 4-point cubic Bezier curve onto the canvas using adaptive polyline segments.
    pub fn draw_cubic_bezier(
        &mut self,
        p0: (i32, i32),
        p1: (i32, i32),
        p2: (i32, i32),
        p3: (i32, i32),
        color: [u8; 4],
        width: u32,
    ) {
        let seg_len = |a: (i32, i32), b: (i32, i32)| -> i32 {
            (b.0 - a.0).abs().max((b.1 - a.1).abs())
        };
        let poly_len = seg_len(p0, p1) + seg_len(p1, p2) + seg_len(p2, p3);
        let steps = (poly_len / 4).clamp(32, 256);
        let mut prev = p0;
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            let u = 1.0 - t;
            let x = u * u * u * p0.0 as f64
                + 3.0 * u * u * t * p1.0 as f64
                + 3.0 * u * t * t * p2.0 as f64
                + t * t * t * p3.0 as f64;
            let y = u * u * u * p0.1 as f64
                + 3.0 * u * u * t * p1.1 as f64
                + 3.0 * u * t * t * p2.1 as f64
                + t * t * t * p3.1 as f64;
            let cur = (x.round() as i32, y.round() as i32);
            self.draw_line(prev.0, prev.1, cur.0, cur.1, color, width);
            prev = cur;
        }
    }

    /// Draws a closed polygon with scanline even-odd fill and Bresenham outline.
    pub fn draw_polygon(
        &mut self,
        points: &[(i32, i32)],
        outline: [u8; 4],
        fill: [u8; 4],
        mode: ShapeFillMode,
        line_width: u32,
    ) {
        if points.len() < 2 {
            if let Some(&(x, y)) = points.first() {
                let c = if mode == ShapeFillMode::FillOnly { fill } else { outline };
                self.set_pixel_i32(x, y, c);
            }
            return;
        }
        let filled = matches!(mode, ShapeFillMode::FillAndOutline | ShapeFillMode::FillOnly);
        let bordered = matches!(mode, ShapeFillMode::Outline | ShapeFillMode::FillAndOutline);
        let fill_col = if mode == ShapeFillMode::FillOnly { outline } else { fill };
        if filled && points.len() >= 3 {
            let min_y = points.iter().map(|p| p.1).min().unwrap_or(0).max(0);
            let max_y = points
                .iter()
                .map(|p| p.1)
                .max()
                .unwrap_or(0)
                .min((self.height as i32) - 1);
            let mut nodes = Vec::new();
            for y in min_y..=max_y {
                nodes.clear();
                let mut j = points.len() - 1;
                for i in 0..points.len() {
                    let (xi, yi) = points[i];
                    let (xj, yj) = points[j];
                    if (yi < y && yj >= y) || (yj < y && yi >= y) {
                        let x = xi + ((y - yi) * (xj - xi)) / (yj - yi);
                        nodes.push(x);
                    }
                    j = i;
                }
                nodes.sort_unstable();
                let mut idx = 0;
                while idx + 1 < nodes.len() {
                    let x0 = nodes[idx].max(0);
                    let x1 = nodes[idx + 1].min((self.width as i32) - 1);
                    for x in x0..=x1 {
                        self.set_pixel_i32(x, y, fill_col);
                    }
                    idx += 2;
                }
            }
        }
        if bordered {
            let sw = line_width.max(1);
            for i in 0..points.len() {
                let (x0, y0) = points[i];
                let (x1, y1) = points[(i + 1) % points.len()];
                self.draw_line(x0, y0, x1, y1, outline, sw);
            }
        }
    }

    /// Closes and commits an active multi-vertex Polygon with an undo snapshot.
    pub fn finish_polygon(&mut self) -> bool {
        if self.polygon_points.is_empty() {
            return false;
        }
        let pts = std::mem::take(&mut self.polygon_points);
        let base = self.polygon_base.take();
        if let Some(snap) = base {
            self.pixels.copy_from_slice(&snap.pixels);
            if pts.len() >= 2 {
                self.push_undo_snapshot(snap);
            }
        }
        if pts.len() >= 2 {
            let (outline, fill) = match self.polygon_button {
                PaintButton::Left => (self.fg_color, self.bg_color),
                PaintButton::Right => (self.bg_color, self.fg_color),
            };
            self.draw_polygon(&pts, outline, fill, self.shape_fill_mode, self.line_width);
            true
        } else {
            false
        }
    }

    /// Renders multi-line text directly onto the canvas at `(x, y)` using `draw_text_rgba32`.
    pub fn draw_text_at(&mut self, x: i32, y: i32, text: &str, color: [u8; 4]) -> PxRect {
        let style = TextStyle {
            size_px: self.text_font_size.clamp(6.0, 72.0),
            bold: self.text_bold,
            italic: self.text_italic,
            mono: false,
        };
        let line_h = (style.size_px.round() as i32).max(8) + 2;
        let lines: Vec<&str> = text.split('\n').collect();
        let max_w = lines
            .iter()
            .map(|l| measure_text_px(l, style))
            .max()
            .unwrap_or(0);
        let est_w = (max_w + 4).max(8);
        let est_h = (lines.len() as i32 * line_h + 4).max(line_h);
        let bounds = PxRect {
            x,
            y,
            w: est_w,
            h: est_h,
        };

        if !text.is_empty() {
            self.push_undo();
            self.rasterize_text_box(bounds, text, color, style, self.text_underline);
        }
        bounds
    }

    fn rasterize_text_box(
        &mut self,
        rect: PxRect,
        text: &str,
        color: [u8; 4],
        style: TextStyle,
        underline: bool,
    ) {
        if self.draw_opaque {
            self.draw_rect(
                rect,
                self.bg_color,
                self.bg_color,
                ShapeFillMode::FillOnly,
                1,
            );
        }
        let pad_x = if rect.w >= 6 { 2 } else { 0 };
        let pad_y = if rect.h >= 8 { 2 } else { 0 };
        let tx = rect.x + pad_x;
        let ty = rect.y + pad_y;
        let line_h = (style.size_px.round() as i32).max(8) + 2;
        let max_x = (rect.x + rect.w - pad_x).min(self.width as i32);
        let stride = self.width as usize;
        for (idx, line) in text.split('\n').enumerate() {
            let ly = ty + (idx as i32) * line_h;
            if ly >= self.height as i32 || ly >= rect.y + rect.h {
                break;
            }
            draw_text_rgba32(
                &mut self.pixels,
                stride,
                tx,
                ly,
                line,
                color,
                style,
                max_x,
            );
            if underline && !line.is_empty() {
                let uy = ly + line_h - 2;
                let uw = measure_text_px(line, style).min((max_x - tx).max(0)).max(0);
                for ux in tx..(tx + uw) {
                    self.set_pixel_i32(ux, uy, color);
                }
            }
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
        self.push_undo();
        let style = TextStyle {
            size_px: tb.font_size_px.clamp(6.0, 72.0),
            bold: tb.bold,
            italic: tb.italic,
            mono: false,
        };
        self.rasterize_text_box(tb.rect, &tb.text, self.fg_color, style, tb.underline);
        true
    }

    /// Handles a typed character when an interactive text box is active.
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

    /// Applies a Magnifier (Zoom) click at canvas coordinates `(x, y)`.
    pub fn apply_zoom_click(&mut self, x: i32, y: i32, button: PaintButton) -> u32 {
        let next = match button {
            PaintButton::Left => match self.zoom_percent {
                0..=100 => 200,
                101..=200 => 400,
                201..=400 => 600,
                _ => 800,
            },
            PaintButton::Right => 100,
        };
        self.zoom_percent = next;
        if next == 100 {
            self.viewport_origin = (0, 0);
        } else {
            let cx = x.clamp(0, (self.width as i32) - 1);
            let cy = y.clamp(0, (self.height as i32) - 1);
            let scale = (next / 100).max(1) as i32;
            let half_w = (self.width as i32 / scale) / 2;
            let half_h = (self.height as i32 / scale) / 2;
            self.viewport_origin = ((cx - half_w).max(0), (cy - half_h).max(0));
        }
        next
    }

    fn apply_shape_preview(
        &mut self,
        tool: PaintTool,
        button: PaintButton,
        start: (i32, i32),
        end: (i32, i32),
    ) {
        let (outline, fill) = match button {
            PaintButton::Left => (self.fg_color, self.bg_color),
            PaintButton::Right => (self.bg_color, self.fg_color),
        };
        let rect = normalized_rect(start.0, start.1, end.0, end.1);
        match tool {
            PaintTool::Line | PaintTool::Curve => {
                self.draw_line(start.0, start.1, end.0, end.1, outline, self.line_width);
            }
            PaintTool::Rectangle | PaintTool::Polygon => {
                self.draw_rect(rect, outline, fill, self.shape_fill_mode, self.line_width);
            }
            PaintTool::RoundedRectangle => {
                self.draw_rounded_rect(rect, outline, fill, self.shape_fill_mode, self.line_width);
            }
            PaintTool::Ellipse => {
                self.draw_ellipse(rect, outline, fill, self.shape_fill_mode, self.line_width);
            }
            _ => {}
        }
    }

    /// Begins an interactive mouse press at canvas pixel coordinates `(x, y)`.
    pub fn pointer_down(&mut self, x: i32, y: i32, button: PaintButton) -> bool {
        self.cursor_pos = Some((x, y));
        let draw_color = match button {
            PaintButton::Left => self.fg_color,
            PaintButton::Right => self.bg_color,
        };

        // Clicking outside an active text box commits it first.
        if let Some(ref tb) = self.active_text {
            if !tb.rect.contains(x, y) {
                let _ = self.commit_text();
            } else if self.active_tool == PaintTool::Text {
                return true;
            }
        }

        match self.active_tool {
            PaintTool::Pencil => {
                self.push_undo();
                self.draw_pencil_stroke(x, y, x, y, draw_color);
                self.active_drag = Some(DragState {
                    tool: PaintTool::Pencil,
                    button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                true
            }
            PaintTool::Brush => {
                self.push_undo();
                self.draw_brush_stroke(x, y, x, y, draw_color);
                self.active_drag = Some(DragState {
                    tool: PaintTool::Brush,
                    button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                true
            }
            PaintTool::Airbrush => {
                self.push_undo();
                self.stamp_airbrush(x, y, draw_color);
                self.active_drag = Some(DragState {
                    tool: PaintTool::Airbrush,
                    button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                true
            }
            PaintTool::Eraser => {
                self.push_undo();
                let color_eraser = button == PaintButton::Right;
                self.erase_stroke(x, y, x, y, color_eraser);
                self.active_drag = Some(DragState {
                    tool: PaintTool::Eraser,
                    button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                true
            }
            PaintTool::FillWithColor => self.flood_fill(x, y, draw_color) > 0,
            PaintTool::PickColor => {
                let picked = self.pick_color(x, y, button).is_some();
                self.active_drag = Some(DragState {
                    tool: PaintTool::PickColor,
                    button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                picked
            }
            PaintTool::Magnifier => {
                self.apply_zoom_click(x, y, button);
                true
            }
            PaintTool::Curve => {
                if self.curve_points.is_empty() {
                    self.curve_base = Some(self.snapshot_current());
                    self.curve_button = button;
                    self.curve_points.push((x, y));
                    self.curve_points.push((x, y));
                } else if self.curve_points.len() == 2 {
                    self.curve_points.push((x, y));
                } else if self.curve_points.len() == 3 {
                    self.curve_points.push((x, y));
                }
                self.render_curve_preview();
                self.active_drag = Some(DragState {
                    tool: PaintTool::Curve,
                    button: self.curve_button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                true
            }
            PaintTool::Polygon => {
                if self.polygon_points.is_empty() {
                    self.polygon_base = Some(self.snapshot_current());
                    self.polygon_button = button;
                    self.polygon_points.push((x, y));
                    self.polygon_points.push((x, y));
                } else {
                    self.polygon_points.push((x, y));
                }
                self.render_polygon_preview();
                self.active_drag = Some(DragState {
                    tool: PaintTool::Polygon,
                    button: self.polygon_button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                true
            }
            PaintTool::Line
            | PaintTool::Rectangle
            | PaintTool::RoundedRectangle
            | PaintTool::Ellipse => {
                let base = self.snapshot_current();
                let tool = self.active_tool;
                self.apply_shape_preview(tool, button, (x, y), (x, y));
                self.active_drag = Some(DragState {
                    tool,
                    button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: Some(base),
                });
                true
            }
            PaintTool::Select | PaintTool::FreeFormSelect => {
                self.selection = clamp_rect_to_canvas(
                    normalized_rect(x, y, x, y),
                    self.width,
                    self.height,
                );
                self.active_drag = Some(DragState {
                    tool: self.active_tool,
                    button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                true
            }
            PaintTool::Text => {
                self.show_text_toolbar = true;
                self.active_drag = Some(DragState {
                    tool: PaintTool::Text,
                    button,
                    start: (x, y),
                    current: (x, y),
                    base_snapshot: None,
                });
                true
            }
        }
    }

    /// Updates an in-progress mouse drag at canvas pixel coordinates `(x, y)`.
    pub fn pointer_move(&mut self, x: i32, y: i32) -> bool {
        self.cursor_pos = Some((x, y));
        let Some(drag) = self.active_drag.as_mut() else {
            return false;
        };
        let prev = drag.current;
        let start = drag.start;
        let tool = drag.tool;
        let button = drag.button;
        drag.current = (x, y);

        let draw_color = match button {
            PaintButton::Left => self.fg_color,
            PaintButton::Right => self.bg_color,
        };

        match tool {
            PaintTool::Pencil => {
                self.draw_pencil_stroke(prev.0, prev.1, x, y, draw_color);
                true
            }
            PaintTool::Brush => {
                self.draw_brush_stroke(prev.0, prev.1, x, y, draw_color);
                true
            }
            PaintTool::Airbrush => {
                self.stamp_airbrush(x, y, draw_color);
                true
            }
            PaintTool::Eraser => {
                self.erase_stroke(prev.0, prev.1, x, y, button == PaintButton::Right);
                true
            }
            PaintTool::PickColor => self.pick_color(x, y, button).is_some(),
            PaintTool::Curve => {
                if let Some(last) = self.curve_points.last_mut() {
                    *last = (x, y);
                }
                self.render_curve_preview();
                true
            }
            PaintTool::Polygon => {
                if let Some(last) = self.polygon_points.last_mut() {
                    *last = (x, y);
                }
                self.render_polygon_preview();
                true
            }
            PaintTool::Line
            | PaintTool::Rectangle
            | PaintTool::RoundedRectangle
            | PaintTool::Ellipse => {
                if let Some(base) = self
                    .active_drag
                    .as_ref()
                    .and_then(|d| d.base_snapshot.as_ref())
                {
                    self.pixels.copy_from_slice(&base.pixels);
                }
                self.apply_shape_preview(tool, button, start, (x, y));
                true
            }
            PaintTool::Select | PaintTool::FreeFormSelect => {
                self.selection = clamp_rect_to_canvas(
                    normalized_rect(start.0, start.1, x, y),
                    self.width,
                    self.height,
                );
                true
            }
            PaintTool::Text => true,
            PaintTool::FillWithColor | PaintTool::Magnifier => false,
        }
    }

    /// Finishes an interactive mouse drag at canvas pixel coordinates `(x, y)`.
    pub fn pointer_up(&mut self, x: i32, y: i32) -> bool {
        self.cursor_pos = Some((x, y));
        let Some(drag) = self.active_drag.take() else {
            return false;
        };
        let draw_color = match drag.button {
            PaintButton::Left => self.fg_color,
            PaintButton::Right => self.bg_color,
        };

        match drag.tool {
            PaintTool::Pencil => {
                self.draw_pencil_stroke(drag.current.0, drag.current.1, x, y, draw_color);
                true
            }
            PaintTool::Brush => {
                self.draw_brush_stroke(drag.current.0, drag.current.1, x, y, draw_color);
                true
            }
            PaintTool::Airbrush => {
                self.stamp_airbrush(x, y, draw_color);
                true
            }
            PaintTool::Eraser => {
                self.erase_stroke(
                    drag.current.0,
                    drag.current.1,
                    x,
                    y,
                    drag.button == PaintButton::Right,
                );
                true
            }
            PaintTool::PickColor => {
                let _ = self.pick_color(x, y, drag.button);
                self.active_tool = self.previous_tool;
                true
            }
            PaintTool::Curve => {
                if let Some(last) = self.curve_points.last_mut() {
                    *last = (x, y);
                }
                if self.curve_points.len() == 4 {
                    let p0 = self.curve_points[0];
                    let p3 = self.curve_points[1];
                    let p1 = self.curve_points[2];
                    let p2 = self.curve_points[3];
                    self.curve_points.clear();
                    if let Some(base) = self.curve_base.take() {
                        self.pixels.copy_from_slice(&base.pixels);
                        self.push_undo_snapshot(base);
                    }
                    let color = match self.curve_button {
                        PaintButton::Left => self.fg_color,
                        PaintButton::Right => self.bg_color,
                    };
                    self.draw_cubic_bezier(p0, p1, p2, p3, color, self.line_width);
                } else {
                    self.render_curve_preview();
                }
                true
            }
            PaintTool::Polygon => {
                if let Some(last) = self.polygon_points.last_mut() {
                    *last = (x, y);
                }
                if self.polygon_points.len() >= 3 {
                    let first = self.polygon_points[0];
                    if (first.0 - x).abs() <= 2 && (first.1 - y).abs() <= 2 {
                        self.finish_polygon();
                        return true;
                    }
                }
                self.render_polygon_preview();
                true
            }
            PaintTool::Line
            | PaintTool::Rectangle
            | PaintTool::RoundedRectangle
            | PaintTool::Ellipse => {
                if let Some(base) = drag.base_snapshot {
                    self.pixels.copy_from_slice(&base.pixels);
                    self.push_undo_snapshot(base);
                }
                self.apply_shape_preview(drag.tool, drag.button, drag.start, (x, y));
                true
            }
            PaintTool::Select | PaintTool::FreeFormSelect => {
                let r = normalized_rect(drag.start.0, drag.start.1, x, y);
                if r.w <= 1 && r.h <= 1 {
                    self.selection = None;
                } else {
                    self.selection = clamp_rect_to_canvas(r, self.width, self.height);
                }
                true
            }
            PaintTool::Text => {
                let dragged = normalized_rect(drag.start.0, drag.start.1, x, y);
                let rect = if dragged.w < 8 || dragged.h < 8 {
                    let default_w = ((self.width as i32) - drag.start.0).clamp(16, 120);
                    let default_h = ((self.height as i32) - drag.start.1).clamp(16, 32);
                    PxRect {
                        x: drag.start.0.clamp(0, (self.width as i32) - 1),
                        y: drag.start.1.clamp(0, (self.height as i32) - 1),
                        w: default_w,
                        h: default_h,
                    }
                } else {
                    dragged
                };
                self.active_text = Some(ActiveTextBox {
                    rect,
                    text: String::new(),
                    font_size_px: self.text_font_size,
                    bold: self.text_bold,
                    italic: self.text_italic,
                    underline: self.text_underline,
                });
                true
            }
            PaintTool::FillWithColor | PaintTool::Magnifier => false,
        }
    }

    fn render_curve_preview(&mut self) {
        if let Some(ref base) = self.curve_base {
            self.pixels.copy_from_slice(&base.pixels);
        }
        let color = match self.curve_button {
            PaintButton::Left => self.fg_color,
            PaintButton::Right => self.bg_color,
        };
        match self.curve_points.len() {
            2 => {
                let p0 = self.curve_points[0];
                let p3 = self.curve_points[1];
                self.draw_line(p0.0, p0.1, p3.0, p3.1, color, self.line_width);
            }
            3 => {
                let p0 = self.curve_points[0];
                let p3 = self.curve_points[1];
                let p1 = self.curve_points[2];
                self.draw_cubic_bezier(p0, p1, p1, p3, color, self.line_width);
            }
            4 => {
                let p0 = self.curve_points[0];
                let p3 = self.curve_points[1];
                let p1 = self.curve_points[2];
                let p2 = self.curve_points[3];
                self.draw_cubic_bezier(p0, p1, p2, p3, color, self.line_width);
            }
            _ => {}
        }
    }

    fn render_polygon_preview(&mut self) {
        if let Some(ref base) = self.polygon_base {
            self.pixels.copy_from_slice(&base.pixels);
        }
        if self.polygon_points.len() >= 2 {
            let color = match self.polygon_button {
                PaintButton::Left => self.fg_color,
                PaintButton::Right => self.bg_color,
            };
            let sw = self.line_width.max(1);
            let pts = self.polygon_points.clone();
            for pair in pts.windows(2) {
                self.draw_line(pair[0].0, pair[0].1, pair[1].0, pair[1].1, color, sw);
            }
        }
    }

    /// Cancels an active drag preview (restoring the pre-drag canvas) or uncommitted text box.
    pub fn cancel_interaction(&mut self) -> bool {
        let mut cancelled = false;
        if let Some(drag) = self.active_drag.take() {
            if let Some(base) = drag.base_snapshot {
                self.width = base.width;
                self.height = base.height;
                self.pixels = base.pixels;
            }
            cancelled = true;
        }
        if let Some(base) = self.curve_base.take() {
            self.width = base.width;
            self.height = base.height;
            self.pixels = base.pixels;
            cancelled = true;
        }
        if !self.curve_points.is_empty() {
            self.curve_points.clear();
            cancelled = true;
        }
        if let Some(base) = self.polygon_base.take() {
            self.width = base.width;
            self.height = base.height;
            self.pixels = base.pixels;
            cancelled = true;
        }
        if !self.polygon_points.is_empty() {
            self.polygon_points.clear();
            cancelled = true;
        }
        if self.active_text.take().is_some() {
            cancelled = true;
        }
        cancelled
    }

    fn copy_region_to_clipboard(&mut self, cut: bool) -> bool {
        let rect = self.selection.unwrap_or(PxRect {
            x: 0,
            y: 0,
            w: self.width as i32,
            h: self.height as i32,
        });
        let Some(clamped) = clamp_rect_to_canvas(rect, self.width, self.height) else {
            return false;
        };
        let cw = clamped.w as usize;
        let ch = clamped.h as usize;
        let mut buf = vec![0u8; cw * ch * 4];
        for row in 0..ch {
            let sy = clamped.y as usize + row;
            let src_off = (sy * (self.width as usize) + clamped.x as usize) * 4;
            let dst_off = row * cw * 4;
            buf[dst_off..dst_off + cw * 4]
                .copy_from_slice(&self.pixels[src_off..src_off + cw * 4]);
        }
        self.clipboard = Some(CanvasSnapshot {
            width: clamped.w as u32,
            height: clamped.h as u32,
            pixels: buf,
        });
        if cut {
            self.push_undo();
            self.draw_rect(
                clamped,
                self.bg_color,
                self.bg_color,
                ShapeFillMode::FillOnly,
                1,
            );
        }
        true
    }

    fn paste_from_clipboard(&mut self) -> bool {
        let Some(clip) = self.clipboard.clone() else {
            return false;
        };
        self.push_undo();
        let origin_x = self.selection.map(|s| s.x.max(0)).unwrap_or(0) as usize;
        let origin_y = self.selection.map(|s| s.y.max(0)).unwrap_or(0) as usize;
        let cw = clip.width as usize;
        let ch = clip.height as usize;
        let w = self.width as usize;
        let h = self.height as usize;

        for row in 0..ch {
            let dy = origin_y + row;
            if dy >= h {
                break;
            }
            for col in 0..cw {
                let dx = origin_x + col;
                if dx >= w {
                    break;
                }
                let src = (row * cw + col) * 4;
                let px = [
                    clip.pixels[src],
                    clip.pixels[src + 1],
                    clip.pixels[src + 2],
                    clip.pixels[src + 3],
                ];
                if !self.draw_opaque && px == self.bg_color {
                    continue;
                }
                let dst = (dy * w + dx) * 4;
                self.pixels[dst..dst + 4].copy_from_slice(&px);
            }
        }
        self.selection = clamp_rect_to_canvas(
            PxRect {
                x: origin_x as i32,
                y: origin_y as i32,
                w: clip.width as i32,
                h: clip.height as i32,
            },
            self.width,
            self.height,
        );
        true
    }

    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base = self.next_dialog_hwnd;
        self.next_dialog_hwnd += 0x100;
        let mut tree = RecompDialogTree::from_spec(spec, base, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_ATTRIBUTES => {
                tree.set_dlg_item_text(IDC_ATTR_WIDTH, self.width.to_string());
                tree.set_dlg_item_text(IDC_ATTR_HEIGHT, self.height.to_string());
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_ATTR_PIXELS => c.checked = true,
                        IDC_ATTR_COLORS => c.checked = !self.monochrome,
                        IDC_ATTR_BW => c.checked = self.monochrome,
                        _ => {}
                    }
                }
            }
            IDD_CUSTOM_ZOOM => {
                tree.set_dlg_item_text(IDC_ZOOM_CURRENT, format!("{}%", self.zoom_percent));
                let target_id = match self.zoom_percent {
                    100 => IDC_ZOOM_100,
                    200 => IDC_ZOOM_200,
                    400 => IDC_ZOOM_400,
                    600 => IDC_ZOOM_600,
                    _ => IDC_ZOOM_800,
                };
                for c in &mut tree.children {
                    if c.control_id == target_id {
                        c.checked = true;
                    }
                }
            }
            IDD_FLIP_ROTATE => {
                for c in &mut tree.children {
                    if c.control_id == IDC_FLIP_HORZ {
                        c.checked = true;
                    }
                }
            }
            IDD_STRETCH_SKEW => {
                tree.set_dlg_item_text(IDC_STRETCH_HORZ, "100");
                tree.set_dlg_item_text(IDC_STRETCH_VERT, "100");
                tree.set_dlg_item_text(IDC_SKEW_HORZ, "0");
                tree.set_dlg_item_text(IDC_SKEW_VERT, "0");
            }
            IDD_GRID_SETTINGS => {
                tree.set_dlg_item_text(IDC_ATTR_WIDTH, "1");
                tree.set_dlg_item_text(IDC_ATTR_HEIGHT, "1");
                for c in &mut tree.children {
                    if c.control_id == IDC_GRID_PIXEL {
                        c.checked = self.show_grid;
                    }
                }
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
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

    pub fn resize_canvas(&mut self, new_w: u32, new_h: u32) {
        let nw = new_w.clamp(1, 4096);
        let nh = new_h.clamp(1, 4096);
        self.push_undo();
        let mut next = vec![0u8; (nw as usize) * (nh as usize) * 4];
        for px in next.chunks_exact_mut(4) {
            px.copy_from_slice(&self.bg_color);
        }
        let copy_w = self.width.min(nw) as usize;
        let copy_h = self.height.min(nh) as usize;
        for y in 0..copy_h {
            let src_off = y * (self.width as usize) * 4;
            let dst_off = y * (nw as usize) * 4;
            next[dst_off..dst_off + copy_w * 4]
                .copy_from_slice(&self.pixels[src_off..src_off + copy_w * 4]);
        }
        self.width = nw;
        self.height = nh;
        self.pixels = next;
    }

    pub fn invert_colors(&mut self) {
        self.push_undo();
        if let Some(sel) = self
            .selection
            .and_then(|r| clamp_rect_to_canvas(r, self.width, self.height))
        {
            for y in sel.y..(sel.y + sel.h) {
                for x in sel.x..(sel.x + sel.w) {
                    let i = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
                    self.pixels[i] = 255 - self.pixels[i];
                    self.pixels[i + 1] = 255 - self.pixels[i + 1];
                    self.pixels[i + 2] = 255 - self.pixels[i + 2];
                }
            }
        } else {
            for px in self.pixels.chunks_exact_mut(4) {
                px[0] = 255 - px[0];
                px[1] = 255 - px[1];
                px[2] = 255 - px[2];
            }
        }
    }

    pub fn clear_image(&mut self) {
        self.push_undo();
        for px in self.pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&self.bg_color);
        }
    }

    pub fn flip_horizontal(&mut self) {
        self.push_undo();
        let w = self.width as usize;
        let h = self.height as usize;
        for y in 0..h {
            let row = y * w * 4;
            for x in 0..(w / 2) {
                let a = row + x * 4;
                let b = row + (w - 1 - x) * 4;
                for c in 0..4 {
                    self.pixels.swap(a + c, b + c);
                }
            }
        }
    }

    pub fn flip_vertical(&mut self) {
        self.push_undo();
        let row_bytes = (self.width as usize) * 4;
        let h = self.height as usize;
        for y in 0..(h / 2) {
            let top = y * row_bytes;
            let bot = (h - 1 - y) * row_bytes;
            for i in 0..row_bytes {
                self.pixels.swap(top + i, bot + i);
            }
        }
    }

    pub fn rotate_90(&mut self) {
        self.push_undo();
        let old_w = self.width as usize;
        let old_h = self.height as usize;
        let new_w = old_h;
        let new_h = old_w;
        let mut next = vec![0u8; new_w * new_h * 4];
        for y in 0..old_h {
            for x in 0..old_w {
                let src = (y * old_w + x) * 4;
                let nx = old_h - 1 - y;
                let ny = x;
                let dst = (ny * new_w + nx) * 4;
                next[dst..dst + 4].copy_from_slice(&self.pixels[src..src + 4]);
            }
        }
        self.width = new_w as u32;
        self.height = new_h as u32;
        self.pixels = next;
    }

    pub fn rotate_180(&mut self) {
        self.push_undo();
        let total = (self.width as usize) * (self.height as usize);
        for i in 0..(total / 2) {
            let a = i * 4;
            let b = (total - 1 - i) * 4;
            for c in 0..4 {
                self.pixels.swap(a + c, b + c);
            }
        }
    }

    pub fn rotate_270(&mut self) {
        self.push_undo();
        let old_w = self.width as usize;
        let old_h = self.height as usize;
        let new_w = old_h;
        let new_h = old_w;
        let mut next = vec![0u8; new_w * new_h * 4];
        for y in 0..old_h {
            for x in 0..old_w {
                let src = (y * old_w + x) * 4;
                let nx = y;
                let ny = old_w - 1 - x;
                let dst = (ny * new_w + nx) * 4;
                next[dst..dst + 4].copy_from_slice(&self.pixels[src..src + 4]);
            }
        }
        self.width = new_w as u32;
        self.height = new_h as u32;
        self.pixels = next;
    }

    pub fn stretch_and_skew(&mut self, h_pct: u32, v_pct: u32, h_deg: i32, v_deg: i32) {
        let hp = h_pct.clamp(1, 500);
        let vp = v_pct.clamp(1, 500);
        let hd = h_deg.clamp(-89, 89);
        let vd = v_deg.clamp(-89, 89);
        self.push_undo();

        let sw = ((self.width as u64 * hp as u64) / 100).clamp(1, 4096) as usize;
        let sh = ((self.height as u64 * vp as u64) / 100).clamp(1, 4096) as usize;
        let old_w = self.width as usize;
        let old_h = self.height as usize;

        let mut stretched = vec![0u8; sw * sh * 4];
        for y in 0..sh {
            let sy = (y * old_h) / sh;
            for x in 0..sw {
                let sx = (x * old_w) / sw;
                let src = (sy * old_w + sx) * 4;
                let dst = (y * sw + x) * 4;
                stretched[dst..dst + 4].copy_from_slice(&self.pixels[src..src + 4]);
            }
        }

        if hd == 0 && vd == 0 {
            self.width = sw as u32;
            self.height = sh as u32;
            self.pixels = stretched;
            return;
        }

        let tan_h = (hd as f64).to_radians().tan();
        let tan_v = (vd as f64).to_radians().tan();
        let extra_x = (tan_h.abs() * sh as f64).ceil() as usize;
        let extra_y = (tan_v.abs() * sw as f64).ceil() as usize;
        let out_w = (sw + extra_x).clamp(1, 4096);
        let out_h = (sh + extra_y).clamp(1, 4096);
        let mut out = vec![0u8; out_w * out_h * 4];
        for px in out.chunks_exact_mut(4) {
            px.copy_from_slice(&self.bg_color);
        }

        for y in 0..sh {
            let dx = if tan_h >= 0.0 {
                (tan_h * (sh - 1 - y) as f64).round() as usize
            } else {
                (tan_h.abs() * y as f64).round() as usize
            };
            for x in 0..sw {
                let dy = if tan_v >= 0.0 {
                    (tan_v * (sw - 1 - x) as f64).round() as usize
                } else {
                    (tan_v.abs() * x as f64).round() as usize
                };
                let nx = x + dx;
                let ny = y + dy;
                if nx < out_w && ny < out_h {
                    let src = (y * sw + x) * 4;
                    let dst = (ny * out_w + nx) * 4;
                    out[dst..dst + 4].copy_from_slice(&stretched[src..src + 4]);
                }
            }
        }
        self.width = out_w as u32;
        self.height = out_h as u32;
        self.pixels = out;
    }

    pub fn confirm_attributes_dialog(&mut self) -> Result<(u32, u32), &'static str> {
        let dlg = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_ATTRIBUTES)
            .ok_or("Attributes dialog not open")?;
        let w: u32 = dlg
            .get_dlg_item_text(IDC_ATTR_WIDTH)
            .ok_or("Missing width edit")?
            .trim()
            .parse()
            .map_err(|_| "Invalid width")?;
        let h: u32 = dlg
            .get_dlg_item_text(IDC_ATTR_HEIGHT)
            .ok_or("Missing height edit")?
            .trim()
            .parse()
            .map_err(|_| "Invalid height")?;
        let bw = dlg
            .children
            .iter()
            .find(|c| c.control_id == IDC_ATTR_BW)
            .map(|c| c.checked)
            .unwrap_or(false);
        self.monochrome = bw;
        self.active_dialog = None;
        self.resize_canvas(w, h);
        Ok((self.width, self.height))
    }

    pub fn confirm_flip_rotate_dialog(&mut self) -> bool {
        let Some(dlg) = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_FLIP_ROTATE)
        else {
            return false;
        };
        let checked = |id: u32| {
            dlg.children
                .iter()
                .find(|c| c.control_id == id)
                .map(|c| c.checked)
                .unwrap_or(false)
        };
        let is_fh = checked(IDC_FLIP_HORZ);
        let is_fv = checked(IDC_FLIP_VERT);
        let is_rot = checked(IDC_ROTATE_BY_ANGLE);
        let r90 = checked(IDC_ROTATE_90);
        let r180 = checked(IDC_ROTATE_180);
        let r270 = checked(IDC_ROTATE_270);
        self.active_dialog = None;

        if is_rot {
            if r180 {
                self.rotate_180();
            } else if r270 {
                self.rotate_270();
            } else if r90 {
                self.rotate_90();
            } else {
                self.rotate_90();
            }
        } else if is_fv {
            self.flip_vertical();
        } else if is_fh {
            self.flip_horizontal();
        }
        true
    }

    pub fn confirm_stretch_skew_dialog(&mut self) -> Result<(u32, u32), &'static str> {
        let dlg = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_STRETCH_SKEW)
            .ok_or("Stretch and Skew dialog not open")?;
        let hp: u32 = dlg
            .get_dlg_item_text(IDC_STRETCH_HORZ)
            .unwrap_or("100")
            .trim()
            .parse()
            .map_err(|_| "Invalid horizontal stretch")?;
        let vp: u32 = dlg
            .get_dlg_item_text(IDC_STRETCH_VERT)
            .unwrap_or("100")
            .trim()
            .parse()
            .map_err(|_| "Invalid vertical stretch")?;
        let hd: i32 = dlg
            .get_dlg_item_text(IDC_SKEW_HORZ)
            .unwrap_or("0")
            .trim()
            .parse()
            .map_err(|_| "Invalid horizontal skew")?;
        let vd: i32 = dlg
            .get_dlg_item_text(IDC_SKEW_VERT)
            .unwrap_or("0")
            .trim()
            .parse()
            .map_err(|_| "Invalid vertical skew")?;
        self.active_dialog = None;
        self.stretch_and_skew(hp, vp, hd, vd);
        Ok((self.width, self.height))
    }

    pub fn confirm_custom_zoom_dialog(&mut self) -> Option<u32> {
        let dlg = self
            .active_dialog
            .as_ref()
            .filter(|d| d.dialog_res_id == IDD_CUSTOM_ZOOM)?;
        let mut chosen = self.zoom_percent;
        for c in &dlg.children {
            if c.checked {
                chosen = match c.control_id {
                    IDC_ZOOM_100 => 100,
                    IDC_ZOOM_200 => 200,
                    IDC_ZOOM_400 => 400,
                    IDC_ZOOM_600 => 600,
                    IDC_ZOOM_800 => 800,
                    _ => chosen,
                };
            }
        }
        self.set_zoom(chosen);
        self.active_dialog = None;
        Some(self.zoom_percent)
    }

    /// Dispatches an authentic `mspaint.exe` `WM_COMMAND` identifier.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        if let Some(tool) = PaintTool::from_command_id(cmd_id) {
            self.set_tool(tool);
            return true;
        }
        match cmd_id {
            ID_FILE_NEW => {
                self.cancel_interaction();
                self.clear_image();
                self.selection = None;
                self.dirty = false;
                if let Some(s) = load_string(ID_FILE_NEW) {
                    self.status_text = s.to_string();
                }
                true
            }
            ID_FILE_SAVE | ID_FILE_SAVE_AS => {
                let _ = self.commit_text();
                self.dirty = false;
                if let Some(s) = load_string(cmd_id) {
                    self.status_text = s.to_string();
                }
                true
            }
            ID_FILE_OPEN | ID_FILE_PRINT | ID_FILE_PRINT_PREVIEW | ID_APP_ABOUT
            | ID_HELP_TOPICS => {
                if let Some(s) = load_string(cmd_id) {
                    self.status_text = s.to_string();
                }
                true
            }
            ID_FILE_PAGE_SETUP => {
                self.open_dialog(IDD_PAGE_SETUP);
                true
            }
            ID_APP_EXIT => {
                self.exit_requested = true;
                true
            }
            ID_EDIT_UNDO => {
                self.undo();
                true
            }
            ID_EDIT_REDO => {
                self.redo();
                true
            }
            ID_EDIT_COPY => self.copy_region_to_clipboard(false),
            ID_EDIT_CUT => self.copy_region_to_clipboard(true),
            ID_EDIT_PASTE => {
                self.paste_from_clipboard();
                true
            }
            ID_EDIT_SELECT_ALL => {
                self.selection = Some(PxRect {
                    x: 0,
                    y: 0,
                    w: self.width as i32,
                    h: self.height as i32,
                });
                true
            }
            ID_EDIT_CLEAR => {
                if let Some(sel) = self
                    .selection
                    .and_then(|r| clamp_rect_to_canvas(r, self.width, self.height))
                {
                    self.push_undo();
                    self.draw_rect(
                        sel,
                        self.bg_color,
                        self.bg_color,
                        ShapeFillMode::FillOnly,
                        1,
                    );
                }
                true
            }
            ID_VIEW_TOOLBOX => {
                self.show_toolbox = !self.show_toolbox;
                true
            }
            ID_VIEW_COLORBOX => {
                self.show_colorbox = !self.show_colorbox;
                true
            }
            ID_VIEW_STATUSBAR => {
                self.show_statusbar = !self.show_statusbar;
                true
            }
            ID_VIEW_TEXT_TOOLBAR => {
                self.show_text_toolbar = !self.show_text_toolbar;
                true
            }
            ID_VIEW_ZOOM_100 => {
                self.set_zoom(100);
                true
            }
            ID_VIEW_ZOOM_400 => {
                self.set_zoom(400);
                true
            }
            ID_VIEW_ZOOM_CUSTOM => {
                self.open_dialog(IDD_CUSTOM_ZOOM);
                true
            }
            ID_VIEW_GRID => {
                self.show_grid = !self.show_grid;
                true
            }
            ID_VIEW_THUMBNAIL => {
                self.show_thumbnail = !self.show_thumbnail;
                true
            }
            ID_VIEW_BITMAP => {
                self.view_bitmap_fullscreen = !self.view_bitmap_fullscreen;
                true
            }
            IDM_ZOOM_IN => {
                let next = match self.zoom_percent {
                    0..=100 => 200,
                    101..=200 => 400,
                    201..=400 => 600,
                    _ => 800,
                };
                self.set_zoom(next);
                true
            }
            IDM_ZOOM_OUT => {
                let next = match self.zoom_percent {
                    0..=200 => 100,
                    201..=400 => 200,
                    401..=600 => 400,
                    _ => 600,
                };
                self.set_zoom(next);
                true
            }
            ID_IMAGE_FLIP_ROTATE => {
                self.open_dialog(IDD_FLIP_ROTATE);
                true
            }
            ID_IMAGE_STRETCH_SKEW => {
                self.open_dialog(IDD_STRETCH_SKEW);
                true
            }
            ID_IMAGE_INVERT_COLORS => {
                self.invert_colors();
                true
            }
            ID_IMAGE_ATTRIBUTES => {
                self.open_dialog(IDD_ATTRIBUTES);
                true
            }
            ID_IMAGE_CLEAR => {
                self.clear_image();
                true
            }
            IDM_TGLOPAQUE => {
                self.draw_opaque = !self.draw_opaque;
                true
            }
            IDM_EDITCOLORS => {
                self.open_dialog(IDD_COLOR_TABLE);
                true
            }
            _ => false,
        }
    }

    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        self.active_dialog
            .as_ref()
            .map(|d| d.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]))
    }

    /// Renders the zoomed canvas viewport into a crisp RGBA32 buffer, including
    /// pixel gridlines (at 400%+ zoom when `show_grid` is set), active selection
    /// marquee, and uncommitted text box preview.
    pub fn render_canvas_rgba32(&self, viewport_w: u32, viewport_h: u32) -> Vec<u8> {
        let vw = viewport_w.max(1) as usize;
        let vh = viewport_h.max(1) as usize;
        let workspace_bg = [0x80, 0x80, 0x80, 0xFF];
        let mut out = vec![0u8; vw * vh * 4];
        for px in out.chunks_exact_mut(4) {
            px.copy_from_slice(&workspace_bg);
        }

        let scale = (self.zoom_percent / 100).max(1) as usize;
        let ox = self.viewport_origin.0.max(0) as usize;
        let oy = self.viewport_origin.1.max(0) as usize;
        let cw = self.width as usize;
        let ch = self.height as usize;
        let grid_active = self.show_grid && self.zoom_percent >= 400;
        let grid_color = [0xC0, 0xC0, 0xC0, 0xFF];

        for sy in 0..vh {
            let cy = oy + sy / scale;
            if cy >= ch {
                break;
            }
            let on_h_grid = grid_active && (sy % scale == 0);
            for sx in 0..vw {
                let cx = ox + sx / scale;
                if cx >= cw {
                    break;
                }
                let on_v_grid = grid_active && (sx % scale == 0);
                let dst = (sy * vw + sx) * 4;
                if on_h_grid || on_v_grid {
                    out[dst..dst + 4].copy_from_slice(&grid_color);
                } else {
                    let src = (cy * cw + cx) * 4;
                    out[dst..dst + 4].copy_from_slice(&self.pixels[src..src + 4]);
                }
            }
        }

        let draw_dashed_rect = |buf: &mut [u8], rect: PxRect| {
            let sx0 = (rect.x - ox as i32) * scale as i32;
            let sy0 = (rect.y - oy as i32) * scale as i32;
            let sx1 = ((rect.x + rect.w) - ox as i32) * scale as i32 - 1;
            let sy1 = ((rect.y + rect.h) - oy as i32) * scale as i32 - 1;
            let mut put_dash = |px: i32, py: i32| {
                if px >= 0 && py >= 0 && (px as usize) < vw && (py as usize) < vh {
                    let color = if ((px + py) / 3) % 2 == 0 {
                        [0x00, 0x00, 0x80, 0xFF]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    };
                    let idx = ((py as usize) * vw + (px as usize)) * 4;
                    buf[idx..idx + 4].copy_from_slice(&color);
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

        if let Some(sel) = self.selection {
            draw_dashed_rect(&mut out, sel);
        }

        if let Some(ref tb) = self.active_text {
            let sx0 = ((tb.rect.x - ox as i32) * scale as i32).max(0);
            let sy0 = ((tb.rect.y - oy as i32) * scale as i32).max(0);
            let sx1 = (((tb.rect.x + tb.rect.w) - ox as i32) * scale as i32).min(vw as i32);
            let sy1 = (((tb.rect.y + tb.rect.h) - oy as i32) * scale as i32).min(vh as i32);
            if self.draw_opaque {
                for py in sy0..sy1 {
                    for px in sx0..sx1 {
                        let idx = ((py as usize) * vw + (px as usize)) * 4;
                        out[idx..idx + 4].copy_from_slice(&self.bg_color);
                    }
                }
            }
            let style = TextStyle {
                size_px: (tb.font_size_px * scale as f32).clamp(6.0, 96.0),
                bold: tb.bold,
                italic: tb.italic,
                mono: false,
            };
            let pad_x = if tb.rect.w >= 6 { 2 * scale as i32 } else { 0 };
            let pad_y = if tb.rect.h >= 8 { 2 * scale as i32 } else { 0 };
            let line_h = (style.size_px.round() as i32).max(8) + 2;
            for (idx, line) in tb.text.split('\n').enumerate() {
                let ly = sy0 + pad_y + (idx as i32) * line_h;
                if ly >= sy1 {
                    break;
                }
                draw_text_rgba32(
                    &mut out,
                    vw,
                    sx0 + pad_x,
                    ly,
                    line,
                    self.fg_color,
                    style,
                    (sx1 - pad_x).max(sx0 + pad_x),
                );
            }
            draw_dashed_rect(&mut out, tb.rect);
        }

        out
    }

    /// Renders the complete Windows XP Paint client surface (toolbox, color palette,
    /// zoomed canvas viewport, status bar, and any open modal dialog) into RGBA32.
    pub fn render_window_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let chrome_bg = [0xEC, 0xE9, 0xD8, 0xFF];
        let shadow = [0x80, 0x80, 0x80, 0xFF];
        let hilite = [0xFF, 0xFF, 0xFF, 0xFF];
        let mut out = vec![0u8; w * h * 4];
        for px in out.chunks_exact_mut(4) {
            px.copy_from_slice(&chrome_bg);
        }

        let fill_rect = |buf: &mut [u8], x: usize, y: usize, rw: usize, rh: usize, c: [u8; 4]| {
            let x_end = (x + rw).min(w);
            let y_end = (y + rh).min(h);
            for py in y..y_end {
                for px in x..x_end {
                    let idx = (py * w + px) * 4;
                    buf[idx..idx + 4].copy_from_slice(&c);
                }
            }
        };

        let status_h = if self.show_statusbar && h > 40 { 20 } else { 0 };
        let color_h = if self.show_colorbox && h > status_h + 60 {
            36
        } else {
            0
        };
        let tool_w = if self.show_toolbox && w > 80 { 56 } else { 0 };

        // Canvas viewport in center.
        let canvas_w = w.saturating_sub(tool_w).max(1);
        let canvas_h = h.saturating_sub(status_h + color_h).max(1);
        let canvas_buf = self.render_canvas_rgba32(canvas_w as u32, canvas_h as u32);
        for row in 0..canvas_h {
            let src = row * canvas_w * 4;
            let dst = (row * w + tool_w) * 4;
            out[dst..dst + canvas_w * 4].copy_from_slice(&canvas_buf[src..src + canvas_w * 4]);
        }

        // Left toolbox: 16 tools arranged in 2 columns x 8 rows.
        if tool_w > 0 {
            const TOOLS: [PaintTool; 16] = [
                PaintTool::FreeFormSelect,
                PaintTool::Select,
                PaintTool::Eraser,
                PaintTool::FillWithColor,
                PaintTool::PickColor,
                PaintTool::Magnifier,
                PaintTool::Pencil,
                PaintTool::Brush,
                PaintTool::Airbrush,
                PaintTool::Text,
                PaintTool::Line,
                PaintTool::Curve,
                PaintTool::Rectangle,
                PaintTool::Polygon,
                PaintTool::Ellipse,
                PaintTool::RoundedRectangle,
            ];
            for (idx, &tool) in TOOLS.iter().enumerate() {
                let col = idx % 2;
                let row = idx / 2;
                let bx = 4 + col * 24;
                let by = 4 + row * 24;
                if by + 22 > canvas_h {
                    break;
                }
                let active = tool == self.active_tool;
                let bg = if active { hilite } else { chrome_bg };
                fill_rect(&mut out, bx, by, 22, 22, bg);
                let top_c = if active { shadow } else { hilite };
                let bot_c = if active { hilite } else { shadow };
                fill_rect(&mut out, bx, by, 22, 1, top_c);
                fill_rect(&mut out, bx, by, 1, 22, top_c);
                fill_rect(&mut out, bx, by + 21, 22, 1, bot_c);
                fill_rect(&mut out, bx + 21, by, 1, 22, bot_c);
                let clip = crate::ported::edition_app_variants::Rect::new(
                    (bx + 1) as i32,
                    (by + 1) as i32,
                    20,
                    20,
                );
                crate::ported::edition_app_variants::paint_variants::draw_paint_tool_icon_rgba32(
                    &mut out,
                    w as u32,
                    h as u32,
                    idx as u16,
                    (bx + 3) as i32,
                    (by + 3) as i32,
                    clip,
                );
            }

            // Sunken tool options well below the 16 tool icons (stroke width, fill mode, etc.).
            if canvas_h >= 268 {
                let ox = 4usize;
                let oy = 200usize;
                let ow = 46usize;
                let oh = 66usize;
                let sel_blue = [0x0A, 0x24, 0x6A, 0xFF];
                let black = [0x00, 0x00, 0x00, 0xFF];
                fill_rect(&mut out, ox, oy, ow, oh, chrome_bg);
                fill_rect(&mut out, ox, oy, ow, 1, shadow);
                fill_rect(&mut out, ox, oy, 1, oh, shadow);
                fill_rect(&mut out, ox, oy + oh - 1, ow, 1, hilite);
                fill_rect(&mut out, ox + ow - 1, oy, 1, oh, hilite);

                match self.active_tool {
                    PaintTool::Line | PaintTool::Curve => {
                        const WIDTHS: [u32; 4] = [1, 3, 5, 8];
                        for (i, &lw) in WIDTHS.iter().enumerate() {
                            let ry = oy + 3 + i * 15;
                            let active = self.line_width == lw;
                            if active {
                                fill_rect(&mut out, ox + 3, ry, ow - 6, 13, sel_blue);
                            }
                            let bar_h = (lw as usize).min(9);
                            let bar_y = ry + (13 - bar_h) / 2;
                            fill_rect(
                                &mut out,
                                ox + 7,
                                bar_y,
                                ow - 14,
                                bar_h,
                                if active { hilite } else { black },
                            );
                        }
                    }
                    PaintTool::Rectangle
                    | PaintTool::RoundedRectangle
                    | PaintTool::Ellipse
                    | PaintTool::Polygon => {
                        let modes = [
                            ShapeFillMode::Outline,
                            ShapeFillMode::FillAndOutline,
                            ShapeFillMode::FillOnly,
                        ];
                        for (i, &m) in modes.iter().enumerate() {
                            let ry = oy + 4 + i * 20;
                            let active = self.shape_fill_mode == m;
                            if active {
                                fill_rect(&mut out, ox + 3, ry, ow - 6, 17, sel_blue);
                            }
                            let fg = if active { hilite } else { black };
                            let inner = if active { [0xC0, 0xC0, 0xC0, 0xFF] } else { shadow };
                            if m != ShapeFillMode::Outline {
                                fill_rect(&mut out, ox + 9, ry + 3, ow - 18, 11, inner);
                            }
                            if m != ShapeFillMode::FillOnly {
                                fill_rect(&mut out, ox + 9, ry + 3, ow - 18, 1, fg);
                                fill_rect(&mut out, ox + 9, ry + 13, ow - 18, 1, fg);
                                fill_rect(&mut out, ox + 9, ry + 3, 1, 11, fg);
                                fill_rect(&mut out, ox + ow - 10, ry + 3, 1, 11, fg);
                            }
                        }
                    }
                    PaintTool::Eraser => {
                        const SIZES: [u32; 4] = [4, 6, 8, 10];
                        for (i, &sz) in SIZES.iter().enumerate() {
                            let ry = oy + 3 + i * 15;
                            let active = self.eraser_size == sz;
                            if active {
                                fill_rect(&mut out, ox + 3, ry, ow - 6, 13, sel_blue);
                            }
                            let sq = (sz as usize).min(10);
                            let sx = ox + (ow - sq) / 2;
                            let sy = ry + (13 - sq) / 2;
                            fill_rect(&mut out, sx, sy, sq, sq, if active { hilite } else { black });
                        }
                    }
                    PaintTool::Brush => {
                        let shapes = [
                            BrushShape::Circle,
                            BrushShape::Square,
                            BrushShape::SlashForward,
                            BrushShape::SlashBackward,
                        ];
                        for (i, &sh) in shapes.iter().enumerate() {
                            let ry = oy + 3 + i * 15;
                            let active = self.brush_shape == sh;
                            if active {
                                fill_rect(&mut out, ox + 3, ry, ow - 6, 13, sel_blue);
                            }
                            fill_rect(
                                &mut out,
                                ox + 19,
                                ry + 4,
                                8,
                                5,
                                if active { hilite } else { black },
                            );
                        }
                    }
                    PaintTool::Magnifier => {
                        const ZOOMS: [(u32, &str); 4] =
                            [(100, "1x"), (200, "2x"), (600, "6x"), (800, "8x")];
                        let zstyle = TextStyle::regular(10.0);
                        for (i, &(zp, lbl)) in ZOOMS.iter().enumerate() {
                            let ry = oy + 3 + i * 15;
                            let active = self.zoom_percent == zp;
                            if active {
                                fill_rect(&mut out, ox + 3, ry, ow - 6, 13, sel_blue);
                            }
                            draw_text_rgba32(
                                &mut out,
                                w,
                                (ox + 14) as i32,
                                (ry + 2) as i32,
                                lbl,
                                if active { hilite } else { black },
                                zstyle,
                                (ox + ow - 3) as i32,
                            );
                        }
                    }
                    PaintTool::Select | PaintTool::FreeFormSelect | PaintTool::Text => {
                        for (i, &opaque) in [true, false].iter().enumerate() {
                            let ry = oy + 4 + i * 30;
                            let active = self.draw_opaque == opaque;
                            if active {
                                fill_rect(&mut out, ox + 3, ry, ow - 6, 26, sel_blue);
                            }
                            fill_rect(
                                &mut out,
                                ox + 10,
                                ry + 5,
                                26,
                                16,
                                if opaque { hilite } else { [0xB0, 0xC4, 0xDE, 0xFF] },
                            );
                        }
                    }
                    _ => {}
                }
            }
        }

        // Bottom color box: active fg/bg swatch + 28 XP palette wells.
        if color_h > 0 {
            let cy = h - status_h - color_h;
            fill_rect(&mut out, 0, cy, w, 1, shadow);
            fill_rect(&mut out, 6, cy + 4, 28, 28, hilite);
            fill_rect(&mut out, 16, cy + 14, 14, 14, self.bg_color);
            fill_rect(&mut out, 10, cy + 8, 14, 14, self.fg_color);
            for (i, &swatch) in XP_PAINT_PALETTE.iter().enumerate() {
                let col = i % 14;
                let row = i / 14;
                let sx = 40 + col * 16;
                let sy = cy + 4 + row * 15;
                if sx + 14 <= w {
                    fill_rect(&mut out, sx, sy, 14, 13, shadow);
                    fill_rect(&mut out, sx + 1, sy + 1, 12, 11, swatch);
                }
            }
        }

        // Bottom status bar (help text | cursor coordinates | canvas/drag size).
        if status_h > 0 {
            let sy = h - status_h;
            fill_rect(&mut out, 0, sy, w, 1, shadow);
            let style = TextStyle {
                size_px: 10.0,
                bold: false,
                italic: false,
                mono: false,
            };
            let right_pane_w = 156usize.min(w / 2);
            let mid_x = w.saturating_sub(right_pane_w);
            let size_x = w.saturating_sub(right_pane_w / 2);
            draw_text_rgba32(
                &mut out,
                w,
                4,
                (sy + 4) as i32,
                &self.status_text,
                [0x00, 0x00, 0x00, 0xFF],
                style,
                mid_x.saturating_sub(6) as i32,
            );
            if mid_x > 20 {
                fill_rect(&mut out, mid_x, sy + 2, 1, status_h - 4, shadow);
            }
            if let Some((cx, cy)) = self.cursor_pos {
                let coord = format!("{}, {}px", cx, cy);
                draw_text_rgba32(
                    &mut out,
                    w,
                    (mid_x + 4) as i32,
                    (sy + 4) as i32,
                    &coord,
                    [0x00, 0x00, 0x00, 0xFF],
                    style,
                    size_x.saturating_sub(4) as i32,
                );
            }
            if size_x > mid_x + 12 {
                fill_rect(&mut out, size_x, sy + 2, 1, status_h - 4, shadow);
                let dim = if let Some(ref drag) = self.active_drag {
                    let r = normalized_rect(drag.start.0, drag.start.1, drag.current.0, drag.current.1);
                    format!("{} x {}px", r.w, r.h)
                } else if let Some(sel) = self.selection {
                    format!("{} x {}px", sel.w, sel.h)
                } else {
                    format!("{} x {}px", self.width, self.height)
                };
                draw_text_rgba32(
                    &mut out,
                    w,
                    (size_x + 4) as i32,
                    (sy + 4) as i32,
                    &dim,
                    [0x00, 0x00, 0x00, 0xFF],
                    style,
                    w as i32,
                );
            }
        }

        // Overlay active modal dialog if open.
        if let Some(dlg_buf) = self.render_active_dialog_rgba32(width, height) {
            if dlg_buf.len() == out.len() {
                out = dlg_buf;
            }
        }

        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_mspaint_exe() {
        assert_eq!(ALL_DIALOGS.len(), 8);
        assert_eq!(DLG_TEXT_TOOLBAR.controls.len(), 3);
        assert_eq!(DLG_ATTRIBUTES.controls.len(), 21);
        assert_eq!(DLG_CUSTOM_ZOOM.controls.len(), 10);
        assert_eq!(DLG_FLIP_ROTATE.controls.len(), 9);
        assert_eq!(DLG_STRETCH_SKEW.controls.len(), 20);
        assert_eq!(DLG_COLOR_TABLE.controls.len(), 3);
        assert_eq!(DLG_PAGE_SETUP.controls.len(), 37);
        assert_eq!(DLG_GRID_SETTINGS.controls.len(), 11);
        let total_ctrls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_ctrls, 114);

        assert_eq!(ALL_MENUS.len(), 6);
        assert_eq!(MENU_MAIN.len(), 6);
        assert_eq!(MENU_INPLACE.len(), 7);
        assert_eq!(MENU_EMBEDDED.len(), 6);
        assert_eq!(MENU_TEXT_CTX.len(), 1);
        assert_eq!(MENU_SELECTION_CTX.len(), 1);
        assert_eq!(MENU_THUMBNAIL_CTX.len(), 1);

        assert_eq!(ALL_ACCELS.len(), 3);
        assert_eq!(ACCEL_MAIN.len(), 29);
        assert_eq!(ACCEL_INPLACE.len(), 26);
        assert_eq!(ACCEL_EMBEDDED.len(), 27);

        assert_eq!(STRINGS.len(), 214);
        assert_eq!(load_string(6), Some(".bmp"));
        assert_eq!(load_string(59418), Some("Paintbrush Picture"));
    }

    #[test]
    fn all_eight_dialogs_instantiate_in_exact_dlgtemplate_order() {
        let mut paint = WinXpMsPaintRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = paint.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn commands_attributes_flip_rotate_stretch_skew_invert_clear_tools_zoom() {
        let mut paint = WinXpMsPaintRecomp::new(0x0002_0000, 8, 4);
        paint.set_pixel(0, 0, [0xFF, 0x00, 0x00, 0xFF]);

        // Tool selection via real XP command IDs
        assert!(paint.wm_command(IDMB_BRUSHTOOL));
        assert_eq!(paint.active_tool, PaintTool::Brush);
        assert!(paint.wm_command(IDMB_FILLTOOL));
        assert_eq!(paint.active_tool, PaintTool::FillWithColor);

        // Zoom commands + Custom Zoom dialog
        assert!(paint.wm_command(ID_VIEW_ZOOM_400));
        assert_eq!(paint.zoom_percent, 400);
        assert!(paint.wm_command(IDM_ZOOM_IN));
        assert_eq!(paint.zoom_percent, 600);
        assert!(paint.wm_command(ID_VIEW_ZOOM_CUSTOM));
        assert_eq!(paint.active_dialog().unwrap().dialog_res_id, IDD_CUSTOM_ZOOM);
        for c in &mut paint.active_dialog_mut().unwrap().children {
            c.checked = c.control_id == IDC_ZOOM_800;
        }
        assert_eq!(paint.confirm_custom_zoom_dialog(), Some(800));
        assert_eq!(paint.zoom_percent, 800);

        // Invert Colors (Ctrl+I / ID_IMAGE_INVERT_COLORS)
        assert!(paint.wm_command(ID_IMAGE_INVERT_COLORS));
        assert_eq!(paint.get_pixel(0, 0), Some([0x00, 0xFF, 0xFF, 0xFF]));
        assert!(paint.wm_command(ID_EDIT_UNDO));
        assert_eq!(paint.get_pixel(0, 0), Some([0xFF, 0x00, 0x00, 0xFF]));

        // Flip and Rotate dialog (IDD_FLIP_ROTATE = 112): Rotate 90 clockwise
        assert!(paint.wm_command(ID_IMAGE_FLIP_ROTATE));
        assert_eq!(paint.active_dialog().unwrap().dialog_res_id, IDD_FLIP_ROTATE);
        for c in &mut paint.active_dialog_mut().unwrap().children {
            c.checked = matches!(c.control_id, IDC_ROTATE_BY_ANGLE | IDC_ROTATE_90);
        }
        assert!(paint.confirm_flip_rotate_dialog());
        assert_eq!((paint.width, paint.height), (4, 8));
        // (0, 0) rotated 90 deg CW on 8x4 -> (3, 0) on 4x8
        assert_eq!(paint.get_pixel(3, 0), Some([0xFF, 0x00, 0x00, 0xFF]));

        // Stretch and Skew dialog (IDD_STRETCH_SKEW = 113): 200% horizontal, 150% vertical
        assert!(paint.wm_command(ID_IMAGE_STRETCH_SKEW));
        assert_eq!(paint.active_dialog().unwrap().dialog_res_id, IDD_STRETCH_SKEW);
        paint
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_STRETCH_HORZ, "200");
        paint
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_STRETCH_VERT, "150");
        assert_eq!(paint.confirm_stretch_skew_dialog(), Ok((8, 12)));
        assert_eq!((paint.width, paint.height), (8, 12));

        // Attributes dialog (IDD_ATTRIBUTES = 105): resize to 16x10
        assert!(paint.wm_command(ID_IMAGE_ATTRIBUTES));
        assert_eq!(paint.active_dialog().unwrap().dialog_res_id, IDD_ATTRIBUTES);
        paint
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_ATTR_WIDTH, "16");
        paint
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_ATTR_HEIGHT, "10");
        assert_eq!(paint.confirm_attributes_dialog(), Ok((16, 10)));
        assert_eq!((paint.width, paint.height), (16, 10));

        // Clear Image (Ctrl+Shift+N / ID_IMAGE_CLEAR)
        assert!(paint.wm_command(ID_IMAGE_CLEAR));
        assert_eq!(paint.get_pixel(0, 0), Some([0xFF, 0xFF, 0xFF, 0xFF]));

        // Accelerator translation (Ctrl+E -> ID_IMAGE_ATTRIBUTES)
        assert_eq!(
            paint.translate_accelerator(0x0B, 0x0045),
            Some(ID_IMAGE_ATTRIBUTES as u16)
        );
    }

    #[test]
    fn interactive_pencil_brush_and_eraser_tools() {
        let mut paint = WinXpMsPaintRecomp::new(0x0002_0000, 32, 32);
        let red = [0xFF, 0x00, 0x00, 0xFF];
        let blue = [0x00, 0x00, 0xFF, 0xFF];
        paint.fg_color = red;

        // Pencil diagonal stroke (0,0) -> (5,5)
        paint.set_tool(PaintTool::Pencil);
        assert!(paint.pointer_down(0, 0, PaintButton::Left));
        assert!(paint.pointer_move(5, 5));
        assert!(paint.pointer_up(5, 5));
        for i in 0..=5 {
            assert_eq!(paint.get_pixel(i, i), Some(red));
        }
        assert_eq!(paint.get_pixel(0, 2), Some(paint.bg_color));

        // Brush square stroke
        paint.set_tool(PaintTool::Brush);
        paint.brush_shape = BrushShape::Square;
        paint.brush_size = 3;
        paint.fg_color = blue;
        assert!(paint.pointer_down(16, 16, PaintButton::Left));
        assert!(paint.pointer_up(16, 16));
        for dy in 15..=17 {
            for dx in 15..=17 {
                assert_eq!(paint.get_pixel(dx, dy), Some(blue));
            }
        }

        // Color Eraser (right-click Eraser) replaces only fg_color (red) with bg_color, leaving blue intact
        paint.fg_color = red;
        paint.set_tool(PaintTool::Eraser);
        paint.eraser_size = 6;
        assert!(paint.pointer_down(2, 2, PaintButton::Right));
        assert!(paint.pointer_move(16, 16));
        assert!(paint.pointer_up(16, 16));
        assert_eq!(paint.get_pixel(2, 2), Some(paint.bg_color));
        assert_eq!(paint.get_pixel(16, 16), Some(blue));

        // Regular Eraser (left-click) erases blue back to bg_color
        assert!(paint.pointer_down(16, 16, PaintButton::Left));
        assert!(paint.pointer_up(16, 16));
        assert_eq!(paint.get_pixel(16, 16), Some(paint.bg_color));
    }

    #[test]
    fn interactive_flood_fill_and_eyedropper() {
        let mut paint = WinXpMsPaintRecomp::new(0x0002_0000, 16, 16);
        let border = [0x00, 0x00, 0x00, 0xFF];
        let green = [0x00, 0xFF, 0x00, 0xFF];

        // Draw a closed 8x8 box from (2,2) to (9,9)
        paint.draw_rect(
            PxRect {
                x: 2,
                y: 2,
                w: 8,
                h: 8,
            },
            border,
            paint.bg_color,
            ShapeFillMode::Outline,
            1,
        );

        // Flood fill interior at (5,5) with green
        paint.fg_color = green;
        paint.set_tool(PaintTool::FillWithColor);
        assert!(paint.pointer_down(5, 5, PaintButton::Left));
        // Interior is 6x6 = 36 pixels
        assert_eq!(paint.get_pixel(5, 5), Some(green));
        assert_eq!(paint.get_pixel(3, 3), Some(green));
        assert_eq!(paint.get_pixel(8, 8), Some(green));
        // Outside remains white
        assert_eq!(paint.get_pixel(0, 0), Some([0xFF, 0xFF, 0xFF, 0xFF]));
        // Filling same color again is a no-op and does not push undo
        let depth_before = paint.undo_depth();
        assert_eq!(paint.flood_fill(5, 5, green), 0);
        assert_eq!(paint.undo_depth(), depth_before);

        // Eyedropper samples green into bg_color (Right) and border into fg_color (Left),
        // then restores previous tool on pointer_up.
        paint.set_tool(PaintTool::Pencil);
        paint.set_tool(PaintTool::PickColor);
        assert!(paint.pointer_down(5, 5, PaintButton::Right));
        assert_eq!(paint.bg_color, green);
        assert!(paint.pointer_up(5, 5));
        assert_eq!(paint.active_tool, PaintTool::Pencil);

        paint.set_tool(PaintTool::PickColor);
        assert!(paint.pointer_down(2, 2, PaintButton::Left));
        assert_eq!(paint.fg_color, border);
        assert!(paint.pointer_up(2, 2));
        assert_eq!(paint.active_tool, PaintTool::Pencil);
    }

    #[test]
    fn interactive_line_rect_ellipse_preview_cancel_and_commit() {
        let mut paint = WinXpMsPaintRecomp::new(0x0002_0000, 32, 32);
        let red = [0xFF, 0x00, 0x00, 0xFF];
        let yellow = [0xFF, 0xFF, 0x00, 0xFF];
        paint.fg_color = red;
        paint.bg_color = yellow;

        // Line preview + cancel restores canvas cleanly with 0 undo entries
        paint.set_tool(PaintTool::Line);
        assert!(paint.pointer_down(0, 0, PaintButton::Left));
        assert!(paint.pointer_move(10, 0));
        assert_eq!(paint.get_pixel(5, 0), Some(red));
        assert!(paint.cancel_interaction());
        assert_eq!(paint.get_pixel(5, 0), Some([0xFF, 0xFF, 0xFF, 0xFF]));
        assert_eq!(paint.undo_depth(), 0);

        // Line commit
        assert!(paint.pointer_down(0, 0, PaintButton::Left));
        assert!(paint.pointer_move(0, 10));
        assert!(paint.pointer_up(10, 0));
        assert_eq!(paint.get_pixel(5, 0), Some(red));
        assert_eq!(paint.get_pixel(0, 5), Some([0xFF, 0xFF, 0xFF, 0xFF]));
        assert_eq!(paint.undo_depth(), 1);

        // Rectangle FillAndOutline
        paint.set_tool(PaintTool::Rectangle);
        paint.shape_fill_mode = ShapeFillMode::FillAndOutline;
        paint.line_width = 1;
        assert!(paint.pointer_down(4, 4, PaintButton::Left));
        assert!(paint.pointer_up(12, 12));
        assert_eq!(paint.get_pixel(4, 4), Some(red));
        assert_eq!(paint.get_pixel(8, 8), Some(yellow));

        // Ellipse FillAndOutline
        paint.set_tool(PaintTool::Ellipse);
        assert!(paint.pointer_down(16, 16, PaintButton::Left));
        assert!(paint.pointer_up(28, 28));
        // Center is filled with yellow, bounding box corner is untouched white
        assert_eq!(paint.get_pixel(22, 22), Some(yellow));
        assert_eq!(paint.get_pixel(16, 16), Some([0xFF, 0xFF, 0xFF, 0xFF]));
        // Top/bottom/left/right cardinal points are outline red
        assert_eq!(paint.get_pixel(22, 16), Some(red));
        assert_eq!(paint.get_pixel(22, 28), Some(red));
    }

    #[test]
    fn interactive_text_tool_zoom_and_rgba32_rendering() {
        let mut paint = WinXpMsPaintRecomp::new(0x0002_0000, 64, 32);
        paint.fg_color = [0x00, 0x00, 0x00, 0xFF];
        paint.bg_color = [0xFF, 0xFF, 0xE0, 0xFF];
        paint.draw_opaque = true;

        // Text tool drag + type + backspace + commit
        paint.set_tool(PaintTool::Text);
        assert!(paint.pointer_down(4, 4, PaintButton::Left));
        assert!(paint.pointer_up(56, 24));
        assert!(paint.show_text_toolbar);
        assert!(paint.active_text().is_some());
        for ch in "XP!".chars() {
            assert!(paint.key_char(ch));
        }
        assert!(paint.key_char('\x08'));
        assert_eq!(paint.active_text().unwrap().text, "XP");
        assert!(paint.commit_text());
        assert!(paint.active_text().is_none());

        // Verify opaque background fill and dark glyph pixels were written
        let has_dark_glyph = (4..56).any(|x| {
            (4..24).any(|y| {
                paint
                    .get_pixel(x, y)
                    .map(|px| px[0] < 0x80 && px[1] < 0x80 && px[2] < 0x80)
                    .unwrap_or(false)
            })
        });
        assert!(has_dark_glyph, "committed text should render glyph pixels");

        // Magnifier zoom click + grid + coordinate mapping + full window RGBA32 render
        paint.set_tool(PaintTool::Magnifier);
        assert!(paint.pointer_down(10, 8, PaintButton::Left));
        assert_eq!(paint.zoom_percent, 200);
        assert!(paint.pointer_down(10, 8, PaintButton::Left));
        assert_eq!(paint.zoom_percent, 400);
        paint.show_grid = true;

        let canvas_rgba = paint.render_canvas_rgba32(64, 64);
        assert_eq!(canvas_rgba.len(), 64 * 64 * 4);
        // At 400% zoom with show_grid, (0,0) is a gridline pixel [0xC0, 0xC0, 0xC0, 0xFF]
        assert_eq!(&canvas_rgba[0..4], &[0xC0, 0xC0, 0xC0, 0xFF]);

        let (cx, cy) = paint.screen_to_canvas(8, 12);
        assert_eq!((cx, cy), (paint.viewport_origin.0 + 2, paint.viewport_origin.1 + 3));

        // Right-click magnifier resets to 100%
        assert!(paint.pointer_down(0, 0, PaintButton::Right));
        assert_eq!(paint.zoom_percent, 100);
        assert_eq!(paint.viewport_origin, (0, 0));

        let win_rgba = paint.render_window_rgba32(320, 240);
        assert_eq!(win_rgba.len(), 320 * 240 * 4);
    }

    #[test]
    fn undo_redo_stack_and_clipboard_selection_ops() {
        let mut paint = WinXpMsPaintRecomp::new(0x0002_0000, 16, 16);
        let c1 = [0xFF, 0x00, 0x00, 0xFF];
        let c2 = [0x00, 0xFF, 0x00, 0xFF];
        let c3 = [0x00, 0x00, 0xFF, 0xFF];

        // 3 sequential strokes -> undo all 3 -> redo 2 -> new edit clears redo
        paint.set_tool(PaintTool::Pencil);
        paint.fg_color = c1;
        paint.pointer_down(0, 0, PaintButton::Left);
        paint.pointer_up(0, 0);
        paint.fg_color = c2;
        paint.pointer_down(1, 0, PaintButton::Left);
        paint.pointer_up(1, 0);
        paint.fg_color = c3;
        paint.pointer_down(2, 0, PaintButton::Left);
        paint.pointer_up(2, 0);

        assert_eq!(paint.undo_depth(), 3);
        assert!(paint.undo());
        assert_eq!(paint.get_pixel(2, 0), Some(paint.bg_color));
        assert!(paint.undo());
        assert_eq!(paint.get_pixel(1, 0), Some(paint.bg_color));
        assert!(paint.undo());
        assert_eq!(paint.get_pixel(0, 0), Some(paint.bg_color));
        assert!(!paint.undo());
        assert_eq!(paint.redo_depth(), 3);

        assert!(paint.redo());
        assert!(paint.redo());
        assert_eq!(paint.get_pixel(0, 0), Some(c1));
        assert_eq!(paint.get_pixel(1, 0), Some(c2));
        assert_eq!(paint.redo_depth(), 1);

        // New edit clears redo stack
        paint.fg_color = c3;
        paint.pointer_down(3, 0, PaintButton::Left);
        paint.pointer_up(3, 0);
        assert!(!paint.can_redo());

        // Select 2x1 region at (0,0), Cut, move selection to (0,4), Paste
        paint.selection = Some(PxRect {
            x: 0,
            y: 0,
            w: 2,
            h: 1,
        });
        assert!(paint.wm_command(ID_EDIT_CUT));
        assert_eq!(paint.get_pixel(0, 0), Some(paint.bg_color));
        assert_eq!(paint.get_pixel(1, 0), Some(paint.bg_color));

        paint.selection = Some(PxRect {
            x: 0,
            y: 4,
            w: 2,
            h: 1,
        });
        assert!(paint.wm_command(ID_EDIT_PASTE));
        assert_eq!(paint.get_pixel(0, 4), Some(c1));
        assert_eq!(paint.get_pixel(1, 4), Some(c2));
    }

    #[test]
    fn curve_bezier_polygon_and_text_alignment_with_undo_redo() {
        let mut paint = WinXpMsPaintRecomp::new(0x0002_0000, 64, 64);
        let red = [0xFF, 0x00, 0x00, 0xFF];
        let blue = [0x00, 0x00, 0xFF, 0xFF];
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        paint.fg_color = red;
        paint.bg_color = blue;

        // 1. 4-point cubic Bezier Curve tool with undo/redo
        let base_pixels = paint.pixels.clone();
        paint.set_tool(PaintTool::Curve);
        assert!(paint.pointer_down(4, 32, PaintButton::Left));
        assert!(paint.pointer_move(60, 32));
        assert!(paint.pointer_up(60, 32));
        // Bend 1 (upward)
        assert!(paint.pointer_down(20, 4, PaintButton::Left));
        assert!(paint.pointer_up(20, 4));
        // Bend 2 (downward) commits curve + undo snapshot
        assert!(paint.pointer_down(44, 60, PaintButton::Left));
        assert!(paint.pointer_up(44, 60));
        assert_eq!(paint.get_pixel(4, 32), Some(red));
        assert_eq!(paint.get_pixel(60, 32), Some(red));
        let curve_pixels = paint.pixels.clone();
        assert_ne!(curve_pixels, base_pixels);
        assert!(paint.undo());
        assert_eq!(paint.pixels, base_pixels);
        assert!(paint.redo());
        assert_eq!(paint.pixels, curve_pixels);

        // 2. Multi-vertex Polygon tool with FillAndOutline + undo/redo
        let before_poly = paint.pixels.clone();
        paint.shape_fill_mode = ShapeFillMode::FillAndOutline;
        paint.set_tool(PaintTool::Polygon);
        assert!(paint.pointer_down(32, 6, PaintButton::Left));
        assert!(paint.pointer_move(10, 52));
        assert!(paint.pointer_up(10, 52));
        assert!(paint.pointer_down(54, 52, PaintButton::Left));
        assert!(paint.pointer_up(54, 52));
        assert!(paint.finish_polygon());
        assert_eq!(paint.get_pixel(32, 36), Some(blue));
        assert_eq!(paint.get_pixel(32, 6), Some(red));
        let poly_pixels = paint.pixels.clone();
        assert!(paint.undo());
        assert_eq!(paint.pixels, before_poly);
        assert!(paint.redo());
        assert_eq!(paint.pixels, poly_pixels);

        // 3. Text box alignment + draw_text_at measurement + undo/redo
        let mut tpaint = WinXpMsPaintRecomp::new(0x0002_0001, 80, 40);
        tpaint.fg_color = [0x00, 0x00, 0x00, 0xFF];
        tpaint.draw_opaque = false;
        let bounds = tpaint.draw_text_at(6, 6, "Paint", [0x00, 0x00, 0x00, 0xFF]);
        assert!(bounds.w >= 30 && bounds.h >= 12);
        // Inner 2px padding keeps border pixels at (6, 6) clean.
        assert_eq!(tpaint.get_pixel(6, 6), Some(white));
        assert!(tpaint.pixels.chunks_exact(4).any(|p| p == [0x00, 0x00, 0x00, 0xFF]));
        assert!(tpaint.undo());
        assert!(tpaint.pixels.chunks_exact(4).all(|p| p == white));
        assert!(tpaint.redo());
        assert!(tpaint.pixels.chunks_exact(4).any(|p| p == [0x00, 0x00, 0x00, 0xFF]));
    }

    #[test]
    fn window_toolbox_options_stroke_sizes_palette_color2_and_status_bar() {
        let mut paint = WinXpMsPaintRecomp::new(0x0002_0002, 160, 120);
        let (win_w, win_h) = (400u32, 340u32);

        // Select Line tool and click the tool options well for 1px, 3px, 5px, 8px.
        paint.set_tool(PaintTool::Line);
        assert!(paint.handle_window_click(20, 205, win_w, win_h, PaintButton::Left));
        assert_eq!(paint.line_width, 1);
        assert!(paint.handle_window_click(20, 220, win_w, win_h, PaintButton::Left));
        assert_eq!(paint.line_width, 3);
        assert!(paint.handle_window_click(20, 235, win_w, win_h, PaintButton::Left));
        assert_eq!(paint.line_width, 5);
        assert!(paint.handle_window_click(20, 250, win_w, win_h, PaintButton::Left));
        assert_eq!(paint.line_width, 8);

        // Verify stroke size affects drawn pixel count.
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        paint.fg_color = [0x00, 0x00, 0x00, 0xFF];
        paint.set_line_width(1);
        paint.pointer_down(10, 20, PaintButton::Left);
        paint.pointer_move(80, 20);
        paint.pointer_up(80, 20);
        let thin_px = paint.pixels.chunks_exact(4).filter(|p| *p != white).count();
        assert!(paint.undo());

        paint.set_line_width(8);
        paint.pointer_down(10, 20, PaintButton::Left);
        paint.pointer_move(80, 20);
        paint.pointer_up(80, 20);
        let thick_px = paint.pixels.chunks_exact(4).filter(|p| *p != white).count();
        assert!(thick_px > thin_px * 3, "8px line must draw significantly more pixels than 1px");

        // Left-click bottom palette swatch 16 (red) -> Color 1; right-click swatch 20 (blue) -> Color 2.
        let color_y = (win_h as i32) - 20 - 36;
        assert!(paint.handle_window_click(40 + 2 * 16 + 4, color_y + 4 + 15 + 4, win_w, win_h, PaintButton::Left));
        assert_eq!(paint.fg_color, XP_PAINT_PALETTE[16]);
        assert!(paint.handle_window_click(40 + 6 * 16 + 4, color_y + 4 + 15 + 4, win_w, win_h, PaintButton::Right));
        assert_eq!(paint.bg_color, XP_PAINT_PALETTE[20]);

        // Hover updates live cursor_pos and renders distinct status bar frames.
        let frame_before = paint.render_window_rgba32(win_w, win_h);
        assert!(paint.handle_window_pointer_move(56 + 42, 33, win_w, win_h));
        assert_eq!(paint.cursor_pos, Some((42, 33)));
        let frame_after = paint.render_window_rgba32(win_w, win_h);
        assert_ne!(frame_before, frame_after);
    }
}
