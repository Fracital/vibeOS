//! Reassembled Windows XP Paint (`mspaint.exe`, 343040 bytes, x86, entry 0x34BBF).
//!
//! All 8 `RT_DIALOG` templates, all 6 `RT_MENU` trees (res IDs 2, 4, 5, 113, 118, 119),
//! all 3 `RT_ACCELERATOR` tables (res IDs 2, 4, 5), and all 214 `RT_STRING` entries are
//! embedded verbatim from the authentic Windows XP PE `.rsrc` section.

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

#[derive(Clone, Debug, PartialEq, Eq)]
struct CanvasSnapshot {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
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
    undo_stack: Vec<CanvasSnapshot>,
    redo_stack: Vec<CanvasSnapshot>,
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
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            active_dialog: None,
            next_dialog_hwnd: root_hwnd + 0x100,
        }
    }

    fn push_undo(&mut self) {
        if self.undo_stack.len() >= 3 {
            self.undo_stack.remove(0);
        }
        self.undo_stack.push(CanvasSnapshot {
            width: self.width,
            height: self.height,
            pixels: self.pixels.clone(),
        });
        self.redo_stack.clear();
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
        for px in self.pixels.chunks_exact_mut(4) {
            px[0] = 255 - px[0];
            px[1] = 255 - px[1];
            px[2] = 255 - px[2];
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
        self.zoom_percent = chosen;
        self.active_dialog = None;
        Some(chosen)
    }

    /// Dispatches an authentic `mspaint.exe` `WM_COMMAND` identifier.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        if let Some(tool) = PaintTool::from_command_id(cmd_id) {
            self.active_tool = tool;
            return true;
        }
        match cmd_id {
            ID_FILE_NEW => {
                self.clear_image();
                self.selection = None;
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
                if let Some(prev) = self.undo_stack.pop() {
                    self.redo_stack.push(CanvasSnapshot {
                        width: self.width,
                        height: self.height,
                        pixels: self.pixels.clone(),
                    });
                    self.width = prev.width;
                    self.height = prev.height;
                    self.pixels = prev.pixels;
                }
                true
            }
            ID_EDIT_REDO => {
                if let Some(next) = self.redo_stack.pop() {
                    self.undo_stack.push(CanvasSnapshot {
                        width: self.width,
                        height: self.height,
                        pixels: self.pixels.clone(),
                    });
                    self.width = next.width;
                    self.height = next.height;
                    self.pixels = next.pixels;
                }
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
                if self.selection.is_some() {
                    self.clear_image();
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
                self.zoom_percent = 100;
                true
            }
            ID_VIEW_ZOOM_400 => {
                self.zoom_percent = 400;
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
                self.zoom_percent = match self.zoom_percent {
                    0..=100 => 200,
                    101..=200 => 400,
                    201..=400 => 600,
                    _ => 800,
                };
                true
            }
            IDM_ZOOM_OUT => {
                self.zoom_percent = match self.zoom_percent {
                    0..=200 => 100,
                    201..=400 => 200,
                    401..=600 => 400,
                    _ => 600,
                };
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
            ID_FILE_OPEN | ID_FILE_SAVE | ID_FILE_SAVE_AS | ID_FILE_PRINT
            | ID_FILE_PRINT_PREVIEW | ID_EDIT_COPY | ID_EDIT_CUT | ID_EDIT_PASTE
            | ID_APP_ABOUT | ID_HELP_TOPICS => true,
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
}
