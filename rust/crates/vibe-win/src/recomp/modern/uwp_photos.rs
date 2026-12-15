#![forbid(unsafe_code)]

//! Reassembled Windows 11 Photos UWP (`Microsoft.Photos.exe`,
//! `Microsoft.Windows.Photos_8wekyb3d8bbwe`, v2024.11070.11002.0).
//!
//! Direct 1:1 Rust port of `recomp-c/uwp/uwp_photos.c` covering:
//! - Sidebar navigation (All Photos, Favorites, Folders: Pictures / Camera Roll / Screenshots)
//! - Viewer toolbar (Zoom, Rotate CW/CCW, Flip H/V, Crop, Favorite, Filmstrip, EXIF Drawer)
//! - Crop mode with aspect ratio presets (Free, 1:1, 4:3, 16:9, Original) and non-destructive edits
//! - Bottom filmstrip thumbnail bar and right-hand EXIF metadata info drawer
//! - `RecompDialogSpec` / `RecompMenuItem` / `RecompAccel` / `RecompDialogTree` resource tables
//! - Crisp Windows 11 WinUI 3 / Fluent RGBA32 rendering via `recomp::uxtheme`

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// PE / MSIX Package Metadata & Window Classes
// ---------------------------------------------------------------------------

pub const PHOTOS_PE_FILE_NAME: &str = "Microsoft.Photos.exe";
pub const PHOTOS_PACKAGE_FAMILY: &str = "Microsoft.Windows.Photos_8wekyb3d8bbwe";
pub const PHOTOS_APP_VERSION: &str = "2024.11070.11002.0";
pub const PHOTOS_MAIN_WND_CLASS: &str = "ApplicationFrameWindow";
pub const PHOTOS_CORE_WND_CLASS: &str = "Windows.UI.Core.CoreWindow";
pub const PHOTOS_XAML_ISLAND_CLASS: &str = "Windows.UI.Composition.DesktopWindowContentBridge";

// ---------------------------------------------------------------------------
// Dialog, Menu, and Accelerator Resource IDs
// ---------------------------------------------------------------------------

pub const IDD_PHOTOS_MAIN: u32 = 100;
pub const IDD_PHOTOS_CROP_PANEL: u32 = 101;
pub const IDD_PHOTOS_EXIF_DRAWER: u32 = 102;
pub const IDD_PHOTOS_SETTINGS: u32 = 103;
pub const IDD_PHOTOS_RESIZE: u32 = 104;

pub const IDM_MENU_MAIN: u32 = 200;
pub const IDM_MENU_PHOTO_CTX: u32 = 201;
pub const IDA_PHOTOS_ACCEL: u32 = 300;

// ---------------------------------------------------------------------------
// Win32 Message & Virtual Key Constants
// ---------------------------------------------------------------------------

pub const WM_COMMAND: u32 = 0x0111;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_MOUSEWHEEL: u32 = 0x020A;

pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_SPACE: u32 = 0x20;
pub const VK_LEFT: u32 = 0x25;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DELETE: u32 = 0x2E;
pub const VK_OEM_PLUS: u32 = 0xBB;
pub const VK_OEM_MINUS: u32 = 0xBD;
pub const VK_F11: u32 = 0x7A;
pub const VK_KEY_0: u32 = 0x30;
pub const VK_KEY_1: u32 = 0x31;
pub const VK_KEY_C: u32 = 0x43;
pub const VK_KEY_F: u32 = 0x46;
pub const VK_KEY_I: u32 = 0x49;
pub const VK_KEY_R: u32 = 0x52;

// ---------------------------------------------------------------------------
// Control & Command IDs (exact 1:1 with recomp-c/uwp/uwp_photos.c)
// ---------------------------------------------------------------------------

pub const ID_OK: u32 = 1;
pub const ID_CANCEL: u32 = 2;

// Sidebar navigation controls
pub const ID_NAV_TOGGLE: u32 = 1001;
pub const ID_NAV_ALL_PHOTOS: u32 = 1002;
pub const ID_NAV_FAVORITES: u32 = 1003;
pub const ID_NAV_FOLDERS: u32 = 1004;
pub const ID_NAV_FOLDER_PICTURES: u32 = 1005;
pub const ID_NAV_FOLDER_CAMERA_ROLL: u32 = 1006;
pub const ID_NAV_FOLDER_SCREENSHOTS: u32 = 1007;
pub const ID_NAV_SETTINGS: u32 = 1008;
pub const ID_SEARCH_BOX: u32 = 1009;

// Top viewer toolbar controls
pub const ID_TB_BACK: u32 = 1101;
pub const ID_TB_ZOOM_OUT: u32 = 1102;
pub const ID_TB_ZOOM_IN: u32 = 1103;
pub const ID_TB_ZOOM_FIT: u32 = 1104;
pub const ID_TB_ROTATE_CW: u32 = 1105;
pub const ID_TB_ROTATE_CCW: u32 = 1106;
pub const ID_TB_FLIP_H: u32 = 1107;
pub const ID_TB_FLIP_V: u32 = 1108;
pub const ID_TB_CROP_TOGGLE: u32 = 1109;
pub const ID_TB_FAVORITE: u32 = 1110;
pub const ID_TB_INFO_DRAWER: u32 = 1111;
pub const ID_TB_FILMSTRIP: u32 = 1112;
pub const ID_TB_SLIDESHOW: u32 = 1113;
pub const ID_TB_DELETE: u32 = 1114;
pub const ID_TB_THEME: u32 = 1115;

// Crop toolbar controls
pub const ID_CROP_FREE: u32 = 1201;
pub const ID_CROP_SQUARE: u32 = 1202;
pub const ID_CROP_4_3: u32 = 1203;
pub const ID_CROP_16_9: u32 = 1204;
pub const ID_CROP_ORIGINAL: u32 = 1205;
pub const ID_CROP_APPLY: u32 = 1206;
pub const ID_CROP_RESET: u32 = 1207;
pub const ID_CROP_CANCEL: u32 = 1208;

// Viewer prev/next chevrons
pub const ID_VIEW_PREV: u32 = 1301;
pub const ID_VIEW_NEXT: u32 = 1302;

// EXIF info drawer controls
pub const ID_EXIF_CLOSE: u32 = 1401;
pub const ID_EXIF_TITLE: u32 = 1402;
pub const ID_EXIF_DATE: u32 = 1403;
pub const ID_EXIF_DIMENSIONS: u32 = 1404;
pub const ID_EXIF_FILESIZE: u32 = 1405;
pub const ID_EXIF_CAMERA: u32 = 1406;
pub const ID_EXIF_LENS: u32 = 1407;
pub const ID_EXIF_EXPOSURE: u32 = 1408;
pub const ID_EXIF_LOCATION: u32 = 1409;
pub const ID_EXIF_PATH: u32 = 1410;

// Settings dialog controls
pub const ID_SET_THEME_DARK: u32 = 1501;
pub const ID_SET_THEME_LIGHT: u32 = 1502;
pub const ID_SET_FILMSTRIP_DEFAULT: u32 = 1503;
pub const ID_SET_WHEEL_ZOOM: u32 = 1504;
pub const ID_SET_CLOSE: u32 = 1505;

// Dynamic item ID bases
pub const ID_GALLERY_ITEM_BASE: u32 = 2000;
pub const ID_FILMSTRIP_ITEM_BASE: u32 = 2100;

// ---------------------------------------------------------------------------
// Layout Constants (exact 1:1 with recomp-c/uwp/uwp_photos.c)
// ---------------------------------------------------------------------------

pub const PHOTOS_MAX_ITEMS: usize = 16;
pub const PHOTOS_TITLEBAR_H: i32 = 32;
pub const PHOTOS_TOOLBAR_H: i32 = 44;
pub const PHOTOS_SIDEBAR_W_EXPANDED: i32 = 220;
pub const PHOTOS_SIDEBAR_W_COLLAPSED: i32 = 48;
pub const PHOTOS_EXIF_DRAWER_W: i32 = 280;
pub const PHOTOS_FILMSTRIP_H: i32 = 72;
pub const PHOTOS_STATUSBAR_H: i32 = 26;
pub const PHOTOS_CROP_BAR_H: i32 = 40;

pub const PHOTOS_GALLERY_TILE_W: i32 = 156;
pub const PHOTOS_GALLERY_TILE_H: i32 = 124;
pub const PHOTOS_GALLERY_GAP: i32 = 12;
pub const PHOTOS_GALLERY_PAD: i32 = 16;

pub const PHOTOS_FILMSTRIP_ITEM_W: i32 = 52;
pub const PHOTOS_FILMSTRIP_ITEM_H: i32 = 52;
pub const PHOTOS_FILMSTRIP_GAP: i32 = 8;

pub const PHOTOS_ZOOM_MIN: i32 = 25;
pub const PHOTOS_ZOOM_MAX: i32 = 800;
pub const PHOTOS_ZOOM_STEP: i32 = 25;
pub const PHOTOS_ZOOM_DEFAULT: i32 = 100;

// ---------------------------------------------------------------------------
// Win32 Style Flags for Resource Tables
// ---------------------------------------------------------------------------

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const SS_LEFT: u32 = 0x0000_0000;

const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;
const FALT: u16 = 0x0010;

// ---------------------------------------------------------------------------
// Authentic PE / UWP Resource Tables
// ---------------------------------------------------------------------------

const MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_NAV_TOGGLE,
        class_name: "BUTTON",
        text: "Menu",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 24,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_NAV_ALL_PHOTOS,
        class_name: "BUTTON",
        text: "All Photos",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 28,
        cx: 90,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_NAV_FAVORITES,
        class_name: "BUTTON",
        text: "Favorites",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 50,
        cx: 90,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_NAV_FOLDERS,
        class_name: "BUTTON",
        text: "Folders",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 72,
        cx: 90,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_TB_ZOOM_OUT,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 110,
        y: 6,
        cx: 20,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_ZOOM_IN,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 6,
        cx: 20,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_ROTATE_CW,
        class_name: "BUTTON",
        text: "Rotate",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 6,
        cx: 38,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_CROP_TOGGLE,
        class_name: "BUTTON",
        text: "Crop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 200,
        y: 6,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_INFO_DRAWER,
        class_name: "BUTTON",
        text: "Info",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 238,
        y: 6,
        cx: 32,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_FILMSTRIP,
        class_name: "BUTTON",
        text: "Filmstrip",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 274,
        y: 6,
        cx: 44,
        cy: 16,
    },
];

pub const DIALOG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PHOTOS_MAIN,
    title: "Photos",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 480,
    cy: 320,
    controls: MAIN_CONTROLS,
};

const CROP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_CROP_FREE,
        class_name: "BUTTON",
        text: "Free",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 38,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_CROP_SQUARE,
        class_name: "BUTTON",
        text: "1:1",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 50,
        y: 10,
        cx: 30,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_CROP_4_3,
        class_name: "BUTTON",
        text: "4:3",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 84,
        y: 10,
        cx: 30,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_CROP_16_9,
        class_name: "BUTTON",
        text: "16:9",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 10,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_CROP_ORIGINAL,
        class_name: "BUTTON",
        text: "Original",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 156,
        y: 10,
        cx: 44,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_CROP_APPLY,
        class_name: "BUTTON",
        text: "Apply",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 34,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_CROP_RESET,
        class_name: "BUTTON",
        text: "Reset",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 62,
        y: 34,
        cx: 48,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_CROP_CANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 116,
        y: 34,
        cx: 48,
        cy: 16,
    },
];

pub const DIALOG_CROP_PANEL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PHOTOS_CROP_PANEL,
    title: "Crop & Rotate",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 210,
    cy: 60,
    controls: CROP_CONTROLS,
};

const EXIF_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_EXIF_TITLE,
        class_name: "STATIC",
        text: "File Info",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_EXIF_CLOSE,
        class_name: "BUTTON",
        text: "X",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 136,
        y: 8,
        cx: 16,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_EXIF_DATE,
        class_name: "STATIC",
        text: "Date taken",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 28,
        cx: 142,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_EXIF_DIMENSIONS,
        class_name: "STATIC",
        text: "Dimensions",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 142,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_EXIF_FILESIZE,
        class_name: "STATIC",
        text: "Size",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 60,
        cx: 142,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_EXIF_CAMERA,
        class_name: "STATIC",
        text: "Camera",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 78,
        cx: 142,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_EXIF_LENS,
        class_name: "STATIC",
        text: "Lens",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 94,
        cx: 142,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_EXIF_EXPOSURE,
        class_name: "STATIC",
        text: "Exposure",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 110,
        cx: 142,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_EXIF_LOCATION,
        class_name: "STATIC",
        text: "Location",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 126,
        cx: 142,
        cy: 12,
    },
    RecompControlSpec {
        id: ID_EXIF_PATH,
        class_name: "STATIC",
        text: "Path",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 142,
        cx: 142,
        cy: 16,
    },
];

pub const DIALOG_EXIF_DRAWER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PHOTOS_EXIF_DRAWER,
    title: "File Info",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 160,
    cy: 170,
    controls: EXIF_CONTROLS,
};

const SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_SET_THEME_DARK,
        class_name: "BUTTON",
        text: "Dark mode",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 12,
        y: 16,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_THEME_LIGHT,
        class_name: "BUTTON",
        text: "Light mode",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 12,
        y: 34,
        cx: 96,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_FILMSTRIP_DEFAULT,
        class_name: "BUTTON",
        text: "Show filmstrip in viewer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 56,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_WHEEL_ZOOM,
        class_name: "BUTTON",
        text: "Mouse wheel zooms photo",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 74,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_CLOSE,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 112,
        y: 98,
        cx: 48,
        cy: 16,
    },
];

pub const DIALOG_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PHOTOS_SETTINGS,
    title: "Photos Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 172,
    cy: 124,
    controls: SETTINGS_CONTROLS,
};

const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_NAV_ALL_PHOTOS,
        flags: MF_STRING,
        text: "&All Photos",
        children: &[],
    },
    RecompMenuItem {
        id: ID_NAV_FAVORITES,
        flags: MF_STRING,
        text: "&Favorites",
        children: &[],
    },
    RecompMenuItem {
        id: ID_NAV_FOLDERS,
        flags: MF_STRING,
        text: "F&olders",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: ID_NAV_SETTINGS,
        flags: MF_STRING,
        text: "&Settings",
        children: &[],
    },
];

const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_TB_CROP_TOGGLE,
        flags: MF_STRING,
        text: "&Crop && Edit\tC",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_ROTATE_CW,
        flags: MF_STRING,
        text: "Rotate &Clockwise\tR",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_ROTATE_CCW,
        flags: MF_STRING,
        text: "Rotate Counter-Clockwise",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_FLIP_H,
        flags: MF_STRING,
        text: "Flip &Horizontal",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_FLIP_V,
        flags: MF_STRING,
        text: "Flip &Vertical",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: ID_CROP_RESET,
        flags: MF_STRING,
        text: "Reset &Edits",
        children: &[],
    },
];

const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_TB_ZOOM_IN,
        flags: MF_STRING,
        text: "Zoom &In\t+",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_ZOOM_OUT,
        flags: MF_STRING,
        text: "Zoom &Out\t-",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_ZOOM_FIT,
        flags: MF_STRING,
        text: "Zoom to &Fit\t0",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_FILMSTRIP,
        flags: MF_STRING,
        text: "Toggle &Filmstrip\tF",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_INFO_DRAWER,
        flags: MF_STRING,
        text: "File &Info (EXIF)\tI",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_SLIDESHOW,
        flags: MF_STRING,
        text: "&Slideshow\tF11",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Library",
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
];

pub const MENU_PHOTO_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_TB_FAVORITE,
        flags: MF_STRING,
        text: "Toggle &Favorite",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_ROTATE_CW,
        flags: MF_STRING,
        text: "&Rotate 90 CW",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_CROP_TOGGLE,
        flags: MF_STRING,
        text: "&Crop",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_INFO_DRAWER,
        flags: MF_STRING,
        text: "File &Info",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_DELETE,
        flags: MF_STRING,
        text: "&Delete",
        children: &[],
    },
];

pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_OEM_PLUS as u16,
        cmd: ID_TB_ZOOM_IN as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_OEM_MINUS as u16,
        cmd: ID_TB_ZOOM_OUT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_0 as u16,
        cmd: ID_TB_ZOOM_FIT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_R as u16,
        cmd: ID_TB_ROTATE_CW as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_C as u16,
        cmd: ID_TB_CROP_TOGGLE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_KEY_I as u16,
        cmd: ID_TB_INFO_DRAWER as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F11 as u16,
        cmd: ID_TB_SLIDESHOW as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_LEFT as u16,
        cmd: ID_VIEW_PREV as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_RIGHT as u16,
        cmd: ID_VIEW_NEXT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE as u16,
        cmd: ID_TB_DELETE as u16,
    },
];

pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    match res_id {
        IDD_PHOTOS_MAIN => Some(&DIALOG_MAIN),
        IDD_PHOTOS_CROP_PANEL => Some(&DIALOG_CROP_PANEL),
        IDD_PHOTOS_EXIF_DRAWER => Some(&DIALOG_EXIF_DRAWER),
        IDD_PHOTOS_SETTINGS => Some(&DIALOG_SETTINGS),
        _ => None,
    }
}

pub fn build_dialog_tree(res_id: u32, base_hwnd: u32) -> Option<RecompDialogTree> {
    let spec = dialog_spec_by_id(res_id)?;
    Some(RecompDialogTree::from_spec(
        spec,
        base_hwnd,
        DialogBaseUnits::SEGOE_UI_9,
    ))
}

// ---------------------------------------------------------------------------
// Enumerations & Data Structures (exact 1:1 with recomp-c/uwp/uwp_photos.c)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhotosSection {
    AllPhotos = 0,
    Favorites = 1,
    Folders = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhotosFolder {
    All = 0,
    Pictures = 1,
    CameraRoll = 2,
    Screenshots = 3,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhotosViewMode {
    Gallery = 0,
    Single = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhotosCropAspect {
    Free = 0,
    Square = 1,
    Ratio4x3 = 2,
    Ratio16x9 = 3,
    Original = 4,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhotosTheme {
    Dark = 0,
    Light = 1,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PhotosRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl PhotosRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        self.w > 0
            && self.h > 0
            && px >= self.x
            && py >= self.y
            && px < (self.x + self.w)
            && py < (self.y + self.h)
    }

    pub const fn to_theme_rect(self) -> ThemeRect {
        ThemeRect::new(self.x, self.y, self.w, self.h)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PhotosExif {
    pub filename: &'static str,
    pub folder_path: &'static str,
    pub date_taken: &'static str,
    pub width_px: i32,
    pub height_px: i32,
    pub file_size_kb: u32,
    pub camera_make: &'static str,
    pub camera_model: &'static str,
    pub lens: &'static str,
    pub aperture: &'static str,
    pub shutter: &'static str,
    pub iso: u32,
    pub focal_mm: u32,
    pub location: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PhotosItem {
    pub id: u32,
    pub folder: PhotosFolder,
    pub exif: PhotosExif,
    pub favorite: bool,
    pub deleted: bool,
    pub rotation_deg: i32,
    pub flip_h: bool,
    pub flip_v: bool,
    pub crop_applied: bool,
    pub crop_aspect: PhotosCropAspect,
    pub crop_x_pct: i32,
    pub crop_y_pct: i32,
    pub crop_w_pct: i32,
    pub crop_h_pct: i32,
    pub preview_seed: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PhotosLayout {
    pub window: PhotosRect,
    pub titlebar: PhotosRect,
    pub toolbar: PhotosRect,
    pub sidebar: PhotosRect,
    pub crop_bar: PhotosRect,
    pub exif_drawer: PhotosRect,
    pub filmstrip: PhotosRect,
    pub statusbar: PhotosRect,
    pub content: PhotosRect,
    pub photo_canvas: PhotosRect,
    pub crop_rect: PhotosRect,
    pub prev_btn: PhotosRect,
    pub next_btn: PhotosRect,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PhotosState {
    pub items: Vec<PhotosItem>,
    pub selected_index: i32,
    pub section: PhotosSection,
    pub active_folder: PhotosFolder,
    pub view_mode: PhotosViewMode,
    pub theme: PhotosTheme,
    pub sidebar_expanded: bool,
    pub exif_open: bool,
    pub filmstrip_visible: bool,
    pub crop_mode: bool,
    pub pending_crop_aspect: PhotosCropAspect,
    pub slideshow_active: bool,
    pub settings_open: bool,
    pub wheel_zooms: bool,
    pub zoom_pct: i32,
    pub gallery_scroll_y: i32,
    pub last_command: u32,
}

impl Default for PhotosState {
    fn default() -> Self {
        photos_init()
    }
}

// ---------------------------------------------------------------------------
// Geometry Helpers
// ---------------------------------------------------------------------------

#[inline]
pub const fn photos_rect_contains(r: PhotosRect, px: i32, py: i32) -> bool {
    r.contains(px, py)
}

#[inline]
pub const fn photos_clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

// ---------------------------------------------------------------------------
// Library Filtering & Selection Helpers
// ---------------------------------------------------------------------------

pub fn photos_item_matches_filter(st: &PhotosState, idx: i32) -> bool {
    if idx < 0 || (idx as usize) >= st.items.len() {
        return false;
    }
    let it = &st.items[idx as usize];
    if it.deleted {
        return false;
    }
    if st.section == PhotosSection::Favorites {
        return it.favorite;
    }
    if st.section == PhotosSection::Folders && st.active_folder != PhotosFolder::All {
        return it.folder == st.active_folder;
    }
    true
}

pub fn photos_visible_count(st: &PhotosState) -> i32 {
    let mut count = 0i32;
    for i in 0..st.items.len() {
        if photos_item_matches_filter(st, i as i32) {
            count += 1;
        }
    }
    count
}

pub fn photos_visible_nth(st: &PhotosState, n: i32) -> i32 {
    if n < 0 {
        return -1;
    }
    let mut seen = 0i32;
    for i in 0..st.items.len() {
        if photos_item_matches_filter(st, i as i32) {
            if seen == n {
                return i as i32;
            }
            seen += 1;
        }
    }
    -1
}

pub fn photos_visible_position(st: &PhotosState, item_idx: i32) -> i32 {
    if item_idx < 0 || (item_idx as usize) >= st.items.len() {
        return -1;
    }
    let mut pos = 0i32;
    for i in 0..st.items.len() {
        if photos_item_matches_filter(st, i as i32) {
            if i as i32 == item_idx {
                return pos;
            }
            pos += 1;
        }
    }
    -1
}

fn photos_ensure_valid_selection(st: &mut PhotosState) {
    if photos_item_matches_filter(st, st.selected_index) {
        return;
    }
    let first = photos_visible_nth(st, 0);
    st.selected_index = first;
    if first < 0 {
        st.view_mode = PhotosViewMode::Gallery;
        st.crop_mode = false;
        st.slideshow_active = false;
    }
}

fn photos_step_selection(st: &mut PhotosState, delta: i32) {
    let total = photos_visible_count(st);
    if total <= 0 {
        st.selected_index = -1;
        return;
    }
    let mut cur_pos = photos_visible_position(st, st.selected_index);
    if cur_pos < 0 {
        cur_pos = 0;
    }
    let mut next_pos = (cur_pos + delta) % total;
    if next_pos < 0 {
        next_pos += total;
    }
    st.selected_index = photos_visible_nth(st, next_pos);
}

// ---------------------------------------------------------------------------
// Initialization with Built-in Sample Library
// ---------------------------------------------------------------------------

pub fn photos_init() -> PhotosState {
    let items = vec![
        PhotosItem {
            id: 1,
            folder: PhotosFolder::Pictures,
            exif: PhotosExif {
                filename: "IMG_2024_Bloom.jpg",
                folder_path: r"C:\Users\User\Pictures",
                date_taken: "2024-05-14 09:42",
                width_px: 3840,
                height_px: 2160,
                file_size_kb: 4120,
                camera_make: "Nikon",
                camera_model: "Z 8",
                lens: "NIKKOR Z 24-70mm f/2.8 S",
                aperture: "f/2.8",
                shutter: "1/500 s",
                iso: 100,
                focal_mm: 50,
                location: "Seattle, WA",
            },
            favorite: true,
            deleted: false,
            rotation_deg: 0,
            flip_h: false,
            flip_v: false,
            crop_applied: false,
            crop_aspect: PhotosCropAspect::Original,
            crop_x_pct: 0,
            crop_y_pct: 0,
            crop_w_pct: 100,
            crop_h_pct: 100,
            preview_seed: 0x10A1,
        },
        PhotosItem {
            id: 2,
            folder: PhotosFolder::CameraRoll,
            exif: PhotosExif {
                filename: "IMG_2024_Coastline.jpg",
                folder_path: r"C:\Users\User\Pictures\Camera Roll",
                date_taken: "2024-06-02 18:15",
                width_px: 4032,
                height_px: 3024,
                file_size_kb: 5380,
                camera_make: "Sony",
                camera_model: "ILCE-7M4",
                lens: "FE 35mm F1.4 GM",
                aperture: "f/4.0",
                shutter: "1/1000 s",
                iso: 200,
                focal_mm: 35,
                location: "Big Sur, CA",
            },
            favorite: true,
            deleted: false,
            rotation_deg: 0,
            flip_h: false,
            flip_v: false,
            crop_applied: false,
            crop_aspect: PhotosCropAspect::Original,
            crop_x_pct: 0,
            crop_y_pct: 0,
            crop_w_pct: 100,
            crop_h_pct: 100,
            preview_seed: 0x20B2,
        },
        PhotosItem {
            id: 3,
            folder: PhotosFolder::CameraRoll,
            exif: PhotosExif {
                filename: "IMG_2024_AlpinePeak.jpg",
                folder_path: r"C:\Users\User\Pictures\Camera Roll",
                date_taken: "2024-07-19 07:28",
                width_px: 5120,
                height_px: 2880,
                file_size_kb: 6240,
                camera_make: "Canon",
                camera_model: "EOS R5",
                lens: "RF 70-200mm f/2.8L",
                aperture: "f/5.6",
                shutter: "1/1250 s",
                iso: 160,
                focal_mm: 135,
                location: "Banff, AB",
            },
            favorite: false,
            deleted: false,
            rotation_deg: 0,
            flip_h: false,
            flip_v: false,
            crop_applied: false,
            crop_aspect: PhotosCropAspect::Original,
            crop_x_pct: 0,
            crop_y_pct: 0,
            crop_w_pct: 100,
            crop_h_pct: 100,
            preview_seed: 0x30C3,
        },
        PhotosItem {
            id: 4,
            folder: PhotosFolder::Screenshots,
            exif: PhotosExif {
                filename: "Screenshot_2024-08-01.png",
                folder_path: r"C:\Users\User\Pictures\Screenshots",
                date_taken: "2024-08-01 14:05",
                width_px: 2560,
                height_px: 1440,
                file_size_kb: 1180,
                camera_make: "Microsoft",
                camera_model: "Windows 11 Snipping Tool",
                lens: "Screen Capture",
                aperture: "f/1.0",
                shutter: "1/60 s",
                iso: 100,
                focal_mm: 24,
                location: "Local Desktop",
            },
            favorite: false,
            deleted: false,
            rotation_deg: 0,
            flip_h: false,
            flip_v: false,
            crop_applied: false,
            crop_aspect: PhotosCropAspect::Original,
            crop_x_pct: 0,
            crop_y_pct: 0,
            crop_w_pct: 100,
            crop_h_pct: 100,
            preview_seed: 0x40D4,
        },
        PhotosItem {
            id: 5,
            folder: PhotosFolder::Pictures,
            exif: PhotosExif {
                filename: "IMG_2024_NeonRain.jpg",
                folder_path: r"C:\Users\User\Pictures",
                date_taken: "2024-09-11 21:50",
                width_px: 4000,
                height_px: 2667,
                file_size_kb: 4890,
                camera_make: "Fujifilm",
                camera_model: "X-T5",
                lens: "XF 23mm F1.4 R LM WR",
                aperture: "f/1.4",
                shutter: "1/125 s",
                iso: 800,
                focal_mm: 23,
                location: "Tokyo, JP",
            },
            favorite: true,
            deleted: false,
            rotation_deg: 0,
            flip_h: false,
            flip_v: false,
            crop_applied: false,
            crop_aspect: PhotosCropAspect::Original,
            crop_x_pct: 0,
            crop_y_pct: 0,
            crop_w_pct: 100,
            crop_h_pct: 100,
            preview_seed: 0x50E5,
        },
        PhotosItem {
            id: 6,
            folder: PhotosFolder::CameraRoll,
            exif: PhotosExif {
                filename: "IMG_2024_DesertDunes.jpg",
                folder_path: r"C:\Users\User\Pictures\Camera Roll",
                date_taken: "2024-10-03 17:33",
                width_px: 4608,
                height_px: 3072,
                file_size_kb: 5110,
                camera_make: "Leica",
                camera_model: "Q3",
                lens: "Summilux 28mm f/1.7 ASPH",
                aperture: "f/8.0",
                shutter: "1/640 s",
                iso: 100,
                focal_mm: 28,
                location: "White Sands, NM",
            },
            favorite: false,
            deleted: false,
            rotation_deg: 0,
            flip_h: false,
            flip_v: false,
            crop_applied: false,
            crop_aspect: PhotosCropAspect::Original,
            crop_x_pct: 0,
            crop_y_pct: 0,
            crop_w_pct: 100,
            crop_h_pct: 100,
            preview_seed: 0x60F6,
        },
        PhotosItem {
            id: 7,
            folder: PhotosFolder::Screenshots,
            exif: PhotosExif {
                filename: "Screenshot_2024-10-20.png",
                folder_path: r"C:\Users\User\Pictures\Screenshots",
                date_taken: "2024-10-20 11:22",
                width_px: 1920,
                height_px: 1080,
                file_size_kb: 940,
                camera_make: "Microsoft",
                camera_model: "Windows 11 Snipping Tool",
                lens: "Screen Capture",
                aperture: "f/1.0",
                shutter: "1/60 s",
                iso: 100,
                focal_mm: 24,
                location: "Local Desktop",
            },
            favorite: false,
            deleted: false,
            rotation_deg: 0,
            flip_h: false,
            flip_v: false,
            crop_applied: false,
            crop_aspect: PhotosCropAspect::Original,
            crop_x_pct: 0,
            crop_y_pct: 0,
            crop_w_pct: 100,
            crop_h_pct: 100,
            preview_seed: 0x7107,
        },
        PhotosItem {
            id: 8,
            folder: PhotosFolder::Pictures,
            exif: PhotosExif {
                filename: "IMG_2024_AuroraSky.jpg",
                folder_path: r"C:\Users\User\Pictures",
                date_taken: "2024-11-08 23:14",
                width_px: 6000,
                height_px: 4000,
                file_size_kb: 7850,
                camera_make: "Sony",
                camera_model: "ILCE-7RM5",
                lens: "FE 14mm F1.8 GM",
                aperture: "f/1.8",
                shutter: "6.0 s",
                iso: 1600,
                focal_mm: 14,
                location: "Tromso, NO",
            },
            favorite: false,
            deleted: false,
            rotation_deg: 0,
            flip_h: false,
            flip_v: false,
            crop_applied: false,
            crop_aspect: PhotosCropAspect::Original,
            crop_x_pct: 0,
            crop_y_pct: 0,
            crop_w_pct: 100,
            crop_h_pct: 100,
            preview_seed: 0x8118,
        },
    ];

    PhotosState {
        items,
        selected_index: 0,
        section: PhotosSection::AllPhotos,
        active_folder: PhotosFolder::All,
        view_mode: PhotosViewMode::Gallery,
        theme: PhotosTheme::Dark,
        sidebar_expanded: true,
        exif_open: false,
        filmstrip_visible: true,
        crop_mode: false,
        pending_crop_aspect: PhotosCropAspect::Original,
        slideshow_active: false,
        settings_open: false,
        wheel_zooms: true,
        zoom_pct: PHOTOS_ZOOM_DEFAULT,
        gallery_scroll_y: 0,
        last_command: 0,
    }
}

// ---------------------------------------------------------------------------
// Layout Computation (exact 1:1 with recomp-c/uwp/uwp_photos.c)
// ---------------------------------------------------------------------------

pub fn photos_compute_crop_rect(canvas: PhotosRect, aspect: PhotosCropAspect) -> PhotosRect {
    if canvas.w <= 8 || canvas.h <= 8 {
        return canvas;
    }

    let mut cw = (canvas.w * 80) / 100;
    let mut ch = (canvas.h * 80) / 100;

    match aspect {
        PhotosCropAspect::Square => {
            let side = cw.min(ch);
            cw = side;
            ch = side;
        }
        PhotosCropAspect::Ratio4x3 => {
            if cw * 3 > ch * 4 {
                cw = (ch * 4) / 3;
            } else {
                ch = (cw * 3) / 4;
            }
        }
        PhotosCropAspect::Ratio16x9 => {
            if cw * 9 > ch * 16 {
                cw = (ch * 16) / 9;
            } else {
                ch = (cw * 9) / 16;
            }
        }
        PhotosCropAspect::Original => {
            cw = (canvas.w * 90) / 100;
            ch = (canvas.h * 90) / 100;
        }
        PhotosCropAspect::Free => {}
    }

    if cw < 16 {
        cw = 16;
    }
    if ch < 16 {
        ch = 16;
    }

    PhotosRect {
        x: canvas.x + (canvas.w - cw) / 2,
        y: canvas.y + (canvas.h - ch) / 2,
        w: cw,
        h: ch,
    }
}

pub fn photos_compute_layout(st: &PhotosState, win_w: i32, win_h: i32) -> PhotosLayout {
    let mut out = PhotosLayout::default();

    let w = win_w.max(320);
    let h = win_h.max(240);

    out.window = PhotosRect::new(0, 0, w, h);

    if st.slideshow_active {
        out.content = out.window;
    } else {
        out.titlebar = PhotosRect::new(0, 0, w, PHOTOS_TITLEBAR_H);
        out.toolbar = PhotosRect::new(0, PHOTOS_TITLEBAR_H, w, PHOTOS_TOOLBAR_H);
        out.statusbar = PhotosRect::new(0, h - PHOTOS_STATUSBAR_H, w, PHOTOS_STATUSBAR_H);

        let body_y = PHOTOS_TITLEBAR_H + PHOTOS_TOOLBAR_H;
        let body_h = (h - body_y - PHOTOS_STATUSBAR_H).max(40);

        let mut sidebar_w = 0;
        if st.view_mode == PhotosViewMode::Gallery {
            sidebar_w = if st.sidebar_expanded {
                PHOTOS_SIDEBAR_W_EXPANDED
            } else {
                PHOTOS_SIDEBAR_W_COLLAPSED
            };
            if sidebar_w > w / 2 {
                sidebar_w = PHOTOS_SIDEBAR_W_COLLAPSED;
            }
            out.sidebar = PhotosRect::new(0, body_y, sidebar_w, body_h);
        }

        let mut exif_w = 0;
        if st.exif_open && (w - sidebar_w) >= (PHOTOS_EXIF_DRAWER_W + 200) {
            exif_w = PHOTOS_EXIF_DRAWER_W;
            out.exif_drawer = PhotosRect::new(w - exif_w, body_y, exif_w, body_h);
        }

        let center_x = sidebar_w;
        let center_w = (w - sidebar_w - exif_w).max(80);

        let mut crop_h = 0;
        if st.view_mode == PhotosViewMode::Single && st.crop_mode {
            crop_h = PHOTOS_CROP_BAR_H;
            out.crop_bar = PhotosRect::new(center_x, body_y, center_w, crop_h);
        }

        let mut film_h = 0;
        if st.view_mode == PhotosViewMode::Single && st.filmstrip_visible && !st.crop_mode {
            film_h = PHOTOS_FILMSTRIP_H;
            out.filmstrip = PhotosRect::new(center_x, body_y + body_h - film_h, center_w, film_h);
        }

        out.content = PhotosRect::new(
            center_x,
            body_y + crop_h,
            center_w,
            (body_h - crop_h - film_h).max(40),
        );
    }

    if st.view_mode == PhotosViewMode::Single
        && st.selected_index >= 0
        && (st.selected_index as usize) < st.items.len()
    {
        let it = &st.items[st.selected_index as usize];
        let mut src_w = it.exif.width_px;
        let mut src_h = it.exif.height_px;
        if it.rotation_deg == 90 || it.rotation_deg == 270 {
            core::mem::swap(&mut src_w, &mut src_h);
        }
        if src_w <= 0 {
            src_w = 1600;
        }
        if src_h <= 0 {
            src_h = 900;
        }

        let mut avail_w = out.content.w - 48;
        let mut avail_h = out.content.h - 32;
        if avail_w < 64 {
            avail_w = out.content.w;
        }
        if avail_h < 64 {
            avail_h = out.content.h;
        }

        let mut fit_w = avail_w;
        let mut fit_h = ((avail_w as i64 * src_h as i64) / src_w as i64) as i32;
        if fit_h > avail_h {
            fit_h = avail_h;
            fit_w = ((avail_h as i64 * src_w as i64) / src_h as i64) as i32;
        }

        let scaled_w = ((fit_w * st.zoom_pct) / 100).max(32);
        let scaled_h = ((fit_h * st.zoom_pct) / 100).max(32);

        out.photo_canvas = PhotosRect::new(
            out.content.x + (out.content.w - scaled_w) / 2,
            out.content.y + (out.content.h - scaled_h) / 2,
            scaled_w,
            scaled_h,
        );

        if st.crop_mode {
            out.crop_rect = photos_compute_crop_rect(out.photo_canvas, st.pending_crop_aspect);
        }

        out.prev_btn = PhotosRect::new(
            out.content.x + 12,
            out.content.y + (out.content.h - 44) / 2,
            36,
            44,
        );
        out.next_btn = PhotosRect::new(
            out.content.x + out.content.w - 48,
            out.content.y + (out.content.h - 44) / 2,
            36,
            44,
        );
    }

    out
}

pub fn photos_compute_gallery_tile_rect(
    lay: &PhotosLayout,
    visible_index: i32,
    scroll_y: i32,
) -> PhotosRect {
    if visible_index < 0 || lay.content.w <= 0 {
        return PhotosRect::default();
    }
    let usable_w = lay.content.w - (PHOTOS_GALLERY_PAD * 2);
    let cols =
        ((usable_w + PHOTOS_GALLERY_GAP) / (PHOTOS_GALLERY_TILE_W + PHOTOS_GALLERY_GAP)).max(1);
    let col = visible_index % cols;
    let row = visible_index / cols;

    PhotosRect::new(
        lay.content.x + PHOTOS_GALLERY_PAD + col * (PHOTOS_GALLERY_TILE_W + PHOTOS_GALLERY_GAP),
        lay.content.y
            + PHOTOS_GALLERY_PAD
            + 28
            + row * (PHOTOS_GALLERY_TILE_H + PHOTOS_GALLERY_GAP)
            - scroll_y,
        PHOTOS_GALLERY_TILE_W,
        PHOTOS_GALLERY_TILE_H,
    )
}

pub fn photos_compute_filmstrip_item_rect(
    lay: &PhotosLayout,
    visible_index: i32,
    visible_total: i32,
) -> PhotosRect {
    if visible_index < 0 || visible_total <= 0 || lay.filmstrip.w <= 0 {
        return PhotosRect::default();
    }
    let total_w =
        visible_total * PHOTOS_FILMSTRIP_ITEM_W + (visible_total - 1) * PHOTOS_FILMSTRIP_GAP;
    let start_x = (lay.filmstrip.x + (lay.filmstrip.w - total_w) / 2).max(lay.filmstrip.x + 8);
    PhotosRect::new(
        start_x + visible_index * (PHOTOS_FILMSTRIP_ITEM_W + PHOTOS_FILMSTRIP_GAP),
        lay.filmstrip.y + (lay.filmstrip.h - PHOTOS_FILMSTRIP_ITEM_H) / 2,
        PHOTOS_FILMSTRIP_ITEM_W,
        PHOTOS_FILMSTRIP_ITEM_H,
    )
}

// ---------------------------------------------------------------------------
// Hit-Testing (exact 1:1 with recomp-c/uwp/uwp_photos.c)
// ---------------------------------------------------------------------------

const VIEWER_TOOLBAR_BUTTONS: &[(u32, i32, &str)] = &[
    (ID_TB_BACK, 64, "< Back"),
    (ID_TB_ZOOM_OUT, 34, "-"),
    (ID_TB_ZOOM_IN, 34, "+"),
    (ID_TB_ZOOM_FIT, 56, "Fit"),
    (ID_TB_ROTATE_CCW, 38, "CCW"),
    (ID_TB_ROTATE_CW, 38, "CW"),
    (ID_TB_FLIP_H, 46, "Flip"),
    (ID_TB_CROP_TOGGLE, 56, "Crop"),
    (ID_TB_FAVORITE, 40, "Fav"),
    (ID_TB_INFO_DRAWER, 48, "Info"),
    (ID_TB_FILMSTRIP, 68, "Strip"),
    (ID_TB_SLIDESHOW, 46, "Play"),
    (ID_TB_DELETE, 40, "Del"),
    (ID_TB_THEME, 52, "Theme"),
];

const CROP_TOOLBAR_BUTTONS: &[(u32, i32, &str)] = &[
    (ID_CROP_FREE, 56, "Free"),
    (ID_CROP_SQUARE, 46, "1:1"),
    (ID_CROP_4_3, 46, "4:3"),
    (ID_CROP_16_9, 48, "16:9"),
    (ID_CROP_ORIGINAL, 64, "Orig"),
    (ID_CROP_APPLY, 58, "Apply"),
    (ID_CROP_RESET, 56, "Reset"),
    (ID_CROP_CANCEL, 60, "Cancel"),
];

const SIDEBAR_NAV_ITEMS: &[(u32, &str, &str)] = &[
    (ID_NAV_ALL_PHOTOS, "All Photos", "All"),
    (ID_NAV_FAVORITES, "Favorites", "Fav"),
    (ID_NAV_FOLDERS, "Folders", "Fld"),
    (ID_NAV_FOLDER_PICTURES, "  Pictures", "Pic"),
    (ID_NAV_FOLDER_CAMERA_ROLL, "  Camera Roll", "Cam"),
    (ID_NAV_FOLDER_SCREENSHOTS, "  Screenshots", "Scr"),
];

pub fn photos_hit_test(st: &PhotosState, lay: &PhotosLayout, px: i32, py: i32) -> u32 {
    if st.slideshow_active {
        if photos_rect_contains(lay.prev_btn, px, py) {
            return ID_VIEW_PREV;
        }
        if photos_rect_contains(lay.next_btn, px, py) {
            return ID_VIEW_NEXT;
        }
        return ID_TB_SLIDESHOW;
    }

    if photos_rect_contains(lay.toolbar, px, py) {
        let y0 = lay.toolbar.y + 6;
        let bh = lay.toolbar.h - 12;

        if st.view_mode == PhotosViewMode::Single {
            let mut cx = lay.toolbar.x + 10;
            for &(id, w, _) in VIEWER_TOOLBAR_BUTTONS {
                let br = PhotosRect::new(cx, y0, w, bh);
                if photos_rect_contains(br, px, py) {
                    return id;
                }
                cx += w + 6;
            }
        } else {
            let nav_btn = PhotosRect::new(lay.toolbar.x + 8, y0, 34, bh);
            if photos_rect_contains(nav_btn, px, py) {
                return ID_NAV_TOGGLE;
            }
            let info_btn = PhotosRect::new(lay.toolbar.x + lay.toolbar.w - 170, y0, 48, bh);
            if photos_rect_contains(info_btn, px, py) {
                return ID_TB_INFO_DRAWER;
            }
            let theme_btn = PhotosRect::new(lay.toolbar.x + lay.toolbar.w - 116, y0, 52, bh);
            if photos_rect_contains(theme_btn, px, py) {
                return ID_TB_THEME;
            }
            let set_btn = PhotosRect::new(lay.toolbar.x + lay.toolbar.w - 58, y0, 50, bh);
            if photos_rect_contains(set_btn, px, py) {
                return ID_NAV_SETTINGS;
            }
        }
    }

    if photos_rect_contains(lay.sidebar, px, py) {
        let mut ny = lay.sidebar.y + 10;
        for &(id, _, _) in SIDEBAR_NAV_ITEMS {
            let nr = PhotosRect::new(lay.sidebar.x + 6, ny, lay.sidebar.w - 12, 34);
            if photos_rect_contains(nr, px, py) {
                return id;
            }
            ny += 38;
        }
        let set_r = PhotosRect::new(
            lay.sidebar.x + 6,
            lay.sidebar.y + lay.sidebar.h - 42,
            lay.sidebar.w - 12,
            34,
        );
        if photos_rect_contains(set_r, px, py) {
            return ID_NAV_SETTINGS;
        }
    }

    if photos_rect_contains(lay.crop_bar, px, py) {
        let mut cx = lay.crop_bar.x + 12;
        let cy = lay.crop_bar.y + 6;
        let ch = lay.crop_bar.h - 12;
        for &(id, w, _) in CROP_TOOLBAR_BUTTONS {
            let br = PhotosRect::new(cx, cy, w, ch);
            if photos_rect_contains(br, px, py) {
                return id;
            }
            cx += w + 6;
        }
    }

    if photos_rect_contains(lay.exif_drawer, px, py) {
        let close_r = PhotosRect::new(
            lay.exif_drawer.x + lay.exif_drawer.w - 34,
            lay.exif_drawer.y + 8,
            26,
            26,
        );
        if photos_rect_contains(close_r, px, py) {
            return ID_EXIF_CLOSE;
        }
    }

    if photos_rect_contains(lay.filmstrip, px, py) {
        let vis = photos_visible_count(st);
        for i in 0..vis {
            let fr = photos_compute_filmstrip_item_rect(lay, i, vis);
            if photos_rect_contains(fr, px, py) {
                return ID_FILMSTRIP_ITEM_BASE + (i as u32);
            }
        }
    }

    if st.view_mode == PhotosViewMode::Single {
        if photos_rect_contains(lay.prev_btn, px, py) {
            return ID_VIEW_PREV;
        }
        if photos_rect_contains(lay.next_btn, px, py) {
            return ID_VIEW_NEXT;
        }
    }

    if st.view_mode == PhotosViewMode::Gallery && photos_rect_contains(lay.content, px, py) {
        let vis = photos_visible_count(st);
        for i in 0..vis {
            let tr = photos_compute_gallery_tile_rect(lay, i, st.gallery_scroll_y);
            if photos_rect_contains(tr, px, py) {
                return ID_GALLERY_ITEM_BASE + (i as u32);
            }
        }
    }

    0
}

// ---------------------------------------------------------------------------
// Command & WndProc Dispatch (exact 1:1 with recomp-c/uwp/uwp_photos.c)
// ---------------------------------------------------------------------------

pub fn photos_dispatch_command(st: &mut PhotosState, cmd_id: u32) -> bool {
    if cmd_id == 0 {
        return false;
    }
    st.last_command = cmd_id;

    if (ID_GALLERY_ITEM_BASE..ID_FILMSTRIP_ITEM_BASE).contains(&cmd_id) {
        let vis_idx = (cmd_id - ID_GALLERY_ITEM_BASE) as i32;
        let real_idx = photos_visible_nth(st, vis_idx);
        if real_idx >= 0 {
            st.selected_index = real_idx;
            st.view_mode = PhotosViewMode::Single;
            st.zoom_pct = PHOTOS_ZOOM_DEFAULT;
            st.crop_mode = false;
            return true;
        }
        return false;
    }

    if (ID_FILMSTRIP_ITEM_BASE..(ID_FILMSTRIP_ITEM_BASE + PHOTOS_MAX_ITEMS as u32))
        .contains(&cmd_id)
    {
        let vis_idx = (cmd_id - ID_FILMSTRIP_ITEM_BASE) as i32;
        let real_idx = photos_visible_nth(st, vis_idx);
        if real_idx >= 0 {
            st.selected_index = real_idx;
            st.zoom_pct = PHOTOS_ZOOM_DEFAULT;
            st.crop_mode = false;
            return true;
        }
        return false;
    }

    match cmd_id {
        ID_NAV_TOGGLE => {
            st.sidebar_expanded = !st.sidebar_expanded;
            true
        }
        ID_NAV_ALL_PHOTOS => {
            st.section = PhotosSection::AllPhotos;
            st.active_folder = PhotosFolder::All;
            st.view_mode = PhotosViewMode::Gallery;
            st.crop_mode = false;
            st.gallery_scroll_y = 0;
            photos_ensure_valid_selection(st);
            true
        }
        ID_NAV_FAVORITES => {
            st.section = PhotosSection::Favorites;
            st.active_folder = PhotosFolder::All;
            st.view_mode = PhotosViewMode::Gallery;
            st.crop_mode = false;
            st.gallery_scroll_y = 0;
            photos_ensure_valid_selection(st);
            true
        }
        ID_NAV_FOLDERS => {
            st.section = PhotosSection::Folders;
            st.active_folder = PhotosFolder::All;
            st.view_mode = PhotosViewMode::Gallery;
            st.crop_mode = false;
            st.gallery_scroll_y = 0;
            photos_ensure_valid_selection(st);
            true
        }
        ID_NAV_FOLDER_PICTURES => {
            st.section = PhotosSection::Folders;
            st.active_folder = PhotosFolder::Pictures;
            st.view_mode = PhotosViewMode::Gallery;
            st.crop_mode = false;
            st.gallery_scroll_y = 0;
            photos_ensure_valid_selection(st);
            true
        }
        ID_NAV_FOLDER_CAMERA_ROLL => {
            st.section = PhotosSection::Folders;
            st.active_folder = PhotosFolder::CameraRoll;
            st.view_mode = PhotosViewMode::Gallery;
            st.crop_mode = false;
            st.gallery_scroll_y = 0;
            photos_ensure_valid_selection(st);
            true
        }
        ID_NAV_FOLDER_SCREENSHOTS => {
            st.section = PhotosSection::Folders;
            st.active_folder = PhotosFolder::Screenshots;
            st.view_mode = PhotosViewMode::Gallery;
            st.crop_mode = false;
            st.gallery_scroll_y = 0;
            photos_ensure_valid_selection(st);
            true
        }
        ID_NAV_SETTINGS => {
            st.settings_open = !st.settings_open;
            true
        }
        ID_TB_BACK => {
            st.view_mode = PhotosViewMode::Gallery;
            st.crop_mode = false;
            st.slideshow_active = false;
            true
        }
        ID_TB_ZOOM_IN => {
            st.zoom_pct =
                photos_clamp_i32(st.zoom_pct + PHOTOS_ZOOM_STEP, PHOTOS_ZOOM_MIN, PHOTOS_ZOOM_MAX);
            true
        }
        ID_TB_ZOOM_OUT => {
            st.zoom_pct =
                photos_clamp_i32(st.zoom_pct - PHOTOS_ZOOM_STEP, PHOTOS_ZOOM_MIN, PHOTOS_ZOOM_MAX);
            true
        }
        ID_TB_ZOOM_FIT => {
            st.zoom_pct = if st.zoom_pct == PHOTOS_ZOOM_DEFAULT {
                200
            } else {
                PHOTOS_ZOOM_DEFAULT
            };
            true
        }
        ID_TB_ROTATE_CW => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                let it = &mut st.items[st.selected_index as usize];
                it.rotation_deg = (it.rotation_deg + 90) % 360;
                true
            } else {
                false
            }
        }
        ID_TB_ROTATE_CCW => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                let it = &mut st.items[st.selected_index as usize];
                it.rotation_deg = (it.rotation_deg + 270) % 360;
                true
            } else {
                false
            }
        }
        ID_TB_FLIP_H => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                let it = &mut st.items[st.selected_index as usize];
                it.flip_h = !it.flip_h;
                true
            } else {
                false
            }
        }
        ID_TB_FLIP_V => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                let it = &mut st.items[st.selected_index as usize];
                it.flip_v = !it.flip_v;
                true
            } else {
                false
            }
        }
        ID_TB_CROP_TOGGLE => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                st.view_mode = PhotosViewMode::Single;
                st.crop_mode = !st.crop_mode;
                if st.crop_mode {
                    st.pending_crop_aspect = st.items[st.selected_index as usize].crop_aspect;
                }
                true
            } else {
                false
            }
        }
        ID_TB_FAVORITE => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                let idx = st.selected_index as usize;
                st.items[idx].favorite = !st.items[idx].favorite;
                photos_ensure_valid_selection(st);
                true
            } else {
                false
            }
        }
        ID_TB_INFO_DRAWER => {
            st.exif_open = !st.exif_open;
            true
        }
        ID_EXIF_CLOSE => {
            st.exif_open = false;
            true
        }
        ID_TB_FILMSTRIP => {
            st.filmstrip_visible = !st.filmstrip_visible;
            true
        }
        ID_TB_SLIDESHOW => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                st.view_mode = PhotosViewMode::Single;
                st.crop_mode = false;
                st.slideshow_active = !st.slideshow_active;
                true
            } else {
                false
            }
        }
        ID_TB_DELETE => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                let idx = st.selected_index as usize;
                st.items[idx].deleted = true;
                photos_ensure_valid_selection(st);
                true
            } else {
                false
            }
        }
        ID_TB_THEME => {
            st.theme = if st.theme == PhotosTheme::Dark {
                PhotosTheme::Light
            } else {
                PhotosTheme::Dark
            };
            true
        }
        ID_CROP_FREE => {
            st.pending_crop_aspect = PhotosCropAspect::Free;
            true
        }
        ID_CROP_SQUARE => {
            st.pending_crop_aspect = PhotosCropAspect::Square;
            true
        }
        ID_CROP_4_3 => {
            st.pending_crop_aspect = PhotosCropAspect::Ratio4x3;
            true
        }
        ID_CROP_16_9 => {
            st.pending_crop_aspect = PhotosCropAspect::Ratio16x9;
            true
        }
        ID_CROP_ORIGINAL => {
            st.pending_crop_aspect = PhotosCropAspect::Original;
            true
        }
        ID_CROP_APPLY => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                let it = &mut st.items[st.selected_index as usize];
                it.crop_applied = true;
                it.crop_aspect = st.pending_crop_aspect;
                it.crop_x_pct = 10;
                it.crop_y_pct = 10;
                it.crop_w_pct = 80;
                it.crop_h_pct = 80;
                st.crop_mode = false;
                true
            } else {
                false
            }
        }
        ID_CROP_RESET => {
            if st.selected_index >= 0 && (st.selected_index as usize) < st.items.len() {
                let it = &mut st.items[st.selected_index as usize];
                it.rotation_deg = 0;
                it.flip_h = false;
                it.flip_v = false;
                it.crop_applied = false;
                it.crop_aspect = PhotosCropAspect::Original;
                it.crop_x_pct = 0;
                it.crop_y_pct = 0;
                it.crop_w_pct = 100;
                it.crop_h_pct = 100;
                st.pending_crop_aspect = PhotosCropAspect::Original;
                true
            } else {
                false
            }
        }
        ID_CROP_CANCEL => {
            st.crop_mode = false;
            true
        }
        ID_VIEW_PREV => {
            photos_step_selection(st, -1);
            st.zoom_pct = PHOTOS_ZOOM_DEFAULT;
            st.crop_mode = false;
            true
        }
        ID_VIEW_NEXT => {
            photos_step_selection(st, 1);
            st.zoom_pct = PHOTOS_ZOOM_DEFAULT;
            st.crop_mode = false;
            true
        }
        ID_SET_THEME_DARK => {
            st.theme = PhotosTheme::Dark;
            true
        }
        ID_SET_THEME_LIGHT => {
            st.theme = PhotosTheme::Light;
            true
        }
        ID_SET_FILMSTRIP_DEFAULT => {
            st.filmstrip_visible = !st.filmstrip_visible;
            true
        }
        ID_SET_WHEEL_ZOOM => {
            st.wheel_zooms = !st.wheel_zooms;
            true
        }
        ID_SET_CLOSE => {
            st.settings_open = false;
            true
        }
        _ => false,
    }
}

pub fn photos_wnd_proc(
    st: &mut PhotosState,
    msg: u32,
    wparam: usize,
    lparam: isize,
    win_w: i32,
    win_h: i32,
) -> isize {
    match msg {
        WM_COMMAND => {
            if photos_dispatch_command(st, (wparam & 0xFFFF) as u32) {
                1
            } else {
                0
            }
        }
        WM_LBUTTONDOWN => {
            let px = (lparam & 0xFFFF) as i16 as i32;
            let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            let lay = photos_compute_layout(st, win_w, win_h);
            let hit = photos_hit_test(st, &lay, px, py);
            if hit != 0 && photos_dispatch_command(st, hit) {
                1
            } else {
                0
            }
        }
        WM_MOUSEWHEEL => {
            let delta = ((wparam >> 16) & 0xFFFF) as u16 as i16;
            if st.view_mode == PhotosViewMode::Single {
                let cmd = if st.wheel_zooms {
                    if delta > 0 {
                        ID_TB_ZOOM_IN
                    } else {
                        ID_TB_ZOOM_OUT
                    }
                } else if delta > 0 {
                    ID_VIEW_PREV
                } else {
                    ID_VIEW_NEXT
                };
                return if photos_dispatch_command(st, cmd) {
                    1
                } else {
                    0
                };
            }
            st.gallery_scroll_y =
                photos_clamp_i32(st.gallery_scroll_y - if delta > 0 { 48 } else { -48 }, 0, 600);
            1
        }
        WM_KEYDOWN => match wparam as u32 {
            VK_LEFT => i32::from(photos_dispatch_command(st, ID_VIEW_PREV)) as isize,
            VK_RIGHT => i32::from(photos_dispatch_command(st, ID_VIEW_NEXT)) as isize,
            VK_OEM_PLUS => i32::from(photos_dispatch_command(st, ID_TB_ZOOM_IN)) as isize,
            VK_OEM_MINUS => i32::from(photos_dispatch_command(st, ID_TB_ZOOM_OUT)) as isize,
            VK_KEY_0 => {
                st.zoom_pct = PHOTOS_ZOOM_DEFAULT;
                1
            }
            VK_KEY_1 => {
                st.zoom_pct = 200;
                1
            }
            VK_KEY_R => i32::from(photos_dispatch_command(st, ID_TB_ROTATE_CW)) as isize,
            VK_KEY_C => i32::from(photos_dispatch_command(st, ID_TB_CROP_TOGGLE)) as isize,
            VK_KEY_I => i32::from(photos_dispatch_command(st, ID_TB_INFO_DRAWER)) as isize,
            VK_KEY_F => i32::from(photos_dispatch_command(st, ID_TB_FILMSTRIP)) as isize,
            VK_SPACE => i32::from(photos_dispatch_command(st, ID_TB_FAVORITE)) as isize,
            VK_DELETE => i32::from(photos_dispatch_command(st, ID_TB_DELETE)) as isize,
            VK_F11 => i32::from(photos_dispatch_command(st, ID_TB_SLIDESHOW)) as isize,
            VK_ESCAPE => {
                if st.slideshow_active {
                    st.slideshow_active = false;
                    return 1;
                }
                if st.crop_mode {
                    st.crop_mode = false;
                    return 1;
                }
                if st.settings_open {
                    st.settings_open = false;
                    return 1;
                }
                if st.view_mode == PhotosViewMode::Single {
                    st.view_mode = PhotosViewMode::Gallery;
                    return 1;
                }
                0
            }
            _ => 0,
        },
        _ => 0,
    }
}

// ---------------------------------------------------------------------------
// Ergonomic Methods & RGBA32 Software Renderer
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct PhotosPalette {
    bg: [u8; 4],
    chrome: [u8; 4],
    sidebar: [u8; 4],
    card: [u8; 4],
    card_active: [u8; 4],
    border: [u8; 4],
    text: [u8; 4],
    text_muted: [u8; 4],
    accent: [u8; 4],
    accent_text: [u8; 4],
}

impl PhotosTheme {
    const fn palette(self) -> PhotosPalette {
        match self {
            PhotosTheme::Dark => PhotosPalette {
                bg: [0x1C, 0x1C, 0x1E, 0xFF],
                chrome: [0x24, 0x24, 0x28, 0xFF],
                sidebar: [0x20, 0x20, 0x24, 0xFF],
                card: [0x2C, 0x2C, 0x32, 0xFF],
                card_active: [0x35, 0x35, 0x3E, 0xFF],
                border: [0x3D, 0x3D, 0x45, 0xFF],
                text: [0xF5, 0xF5, 0xF7, 0xFF],
                text_muted: [0xA8, 0xA8, 0xB2, 0xFF],
                accent: [0x4C, 0xC2, 0xFF, 0xFF],
                accent_text: [0x10, 0x10, 0x12, 0xFF],
            },
            PhotosTheme::Light => PhotosPalette {
                bg: [0xF3, 0xF3, 0xF5, 0xFF],
                chrome: [0xFA, 0xFA, 0xFC, 0xFF],
                sidebar: [0xEF, 0xEF, 0xF3, 0xFF],
                card: [0xFF, 0xFF, 0xFF, 0xFF],
                card_active: [0xE6, 0xEE, 0xF8, 0xFF],
                border: [0xD4, 0xD4, 0xDC, 0xFF],
                text: [0x1A, 0x1A, 0x1E, 0xFF],
                text_muted: [0x5E, 0x5E, 0x68, 0xFF],
                accent: [0x00, 0x67, 0xC0, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
            },
        }
    }
}

fn fill_rect_rgba(buf: &mut [u8], stride: usize, height: usize, r: PhotosRect, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 || stride == 0 || height == 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(stride as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(height as i32).max(0) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row = y * stride * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            if color[3] == 0xFF {
                buf[idx..idx + 4].copy_from_slice(&color);
            } else {
                let a = color[3] as u32;
                let inv = 255 - a;
                buf[idx] = ((color[0] as u32 * a + buf[idx] as u32 * inv) / 255) as u8;
                buf[idx + 1] = ((color[1] as u32 * a + buf[idx + 1] as u32 * inv) / 255) as u8;
                buf[idx + 2] = ((color[2] as u32 * a + buf[idx + 2] as u32 * inv) / 255) as u8;
                buf[idx + 3] = 0xFF;
            }
        }
    }
}

fn stroke_rect_rgba(
    buf: &mut [u8],
    stride: usize,
    height: usize,
    r: PhotosRect,
    thickness: i32,
    color: [u8; 4],
) {
    let t = thickness.max(1);
    fill_rect_rgba(buf, stride, height, PhotosRect::new(r.x, r.y, r.w, t), color);
    fill_rect_rgba(
        buf,
        stride,
        height,
        PhotosRect::new(r.x, r.y + r.h - t, r.w, t),
        color,
    );
    fill_rect_rgba(buf, stride, height, PhotosRect::new(r.x, r.y, t, r.h), color);
    fill_rect_rgba(
        buf,
        stride,
        height,
        PhotosRect::new(r.x + r.w - t, r.y, t, r.h),
        color,
    );
}

fn render_procedural_photo(
    buf: &mut [u8],
    stride: usize,
    height: usize,
    rect: PhotosRect,
    item: &PhotosItem,
) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    let seed = item.preview_seed;
    let r_base = ((seed & 0xFF) as i32 * 180 / 255 + 40).min(240);
    let g_base = (((seed >> 4) & 0xFF) as i32 * 180 / 255 + 45).min(240);
    let b_base = (((seed >> 8) & 0xFF) as i32 * 180 / 255 + 60).min(245);

    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = (rect.x + rect.w).min(stride as i32);
    let y1 = (rect.y + rect.h).min(height as i32);

    for py in y0..y1 {
        let mut ny = ((py - rect.y) * 255) / rect.h.max(1);
        if item.flip_v {
            ny = 255 - ny;
        }
        let row = (py as usize) * stride * 4;
        for px in x0..x1 {
            let mut nx = ((px - rect.x) * 255) / rect.w.max(1);
            if item.flip_h {
                nx = 255 - nx;
            }
            let (u, v) = match item.rotation_deg {
                90 => (ny, 255 - nx),
                180 => (255 - nx, 255 - ny),
                270 => (255 - ny, nx),
                _ => (nx, ny),
            };
            // Horizon + sun/mountain stylized photo gradient
            let horizon = 148 + ((u - 128).abs() / 6);
            let (r, g, b) = if v < horizon {
                let sky_r = (r_base + (v * 50) / 255).clamp(20, 250);
                let sky_g = (g_base + (v * 65) / 255).clamp(25, 250);
                let sky_b = (b_base + ((255 - v) * 40) / 255).clamp(40, 255);
                let dx = u - 178;
                let dy = v - 68;
                if dx * dx + dy * dy < 324 {
                    (255, 238, 175)
                } else {
                    (sky_r, sky_g, sky_b)
                }
            } else {
                let ground_r = (r_base / 2 + ((v - horizon) * 40) / 255).clamp(15, 220);
                let ground_g = (g_base / 2 + 28).clamp(20, 220);
                let ground_b = (b_base / 2 + 18).clamp(20, 220);
                (ground_r, ground_g, ground_b)
            };

            let idx = row + (px as usize) * 4;
            buf[idx] = r as u8;
            buf[idx + 1] = g as u8;
            buf[idx + 2] = b as u8;
            buf[idx + 3] = 0xFF;
        }
    }
}

impl PhotosState {
    pub fn new() -> Self {
        photos_init()
    }

    pub fn selected_item(&self) -> Option<&PhotosItem> {
        if self.selected_index >= 0 && (self.selected_index as usize) < self.items.len() {
            Some(&self.items[self.selected_index as usize])
        } else {
            None
        }
    }

    pub fn compute_layout(&self, win_w: i32, win_h: i32) -> PhotosLayout {
        photos_compute_layout(self, win_w, win_h)
    }

    pub fn hit_test(&self, win_w: i32, win_h: i32, px: i32, py: i32) -> u32 {
        let lay = photos_compute_layout(self, win_w, win_h);
        photos_hit_test(self, &lay, px, py)
    }

    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        photos_dispatch_command(self, cmd_id)
    }

    pub fn wnd_proc(
        &mut self,
        msg: u32,
        wparam: usize,
        lparam: isize,
        win_w: i32,
        win_h: i32,
    ) -> isize {
        photos_wnd_proc(self, msg, wparam, lparam, win_w, win_h)
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let pal = self.theme.palette();
        let lay = photos_compute_layout(self, width as i32, height as i32);

        fill_rect_rgba(&mut buf, w, h, lay.window, pal.bg);

        if !self.slideshow_active {
            // Titlebar
            fill_rect_rgba(&mut buf, w, h, lay.titlebar, pal.chrome);
            let title_text = match (self.view_mode, self.selected_item()) {
                (PhotosViewMode::Single, Some(it)) => format!("Photos - {}", it.exif.filename),
                _ => "Photos".to_string(),
            };
            draw_text_rgba32(
                &mut buf,
                w,
                14,
                9,
                &title_text,
                pal.text,
                TextStyle::regular(12.0),
                lay.titlebar.w - 16,
            );
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PhotosRect::new(0, lay.titlebar.y + lay.titlebar.h - 1, lay.titlebar.w, 1),
                pal.border,
            );

            // Toolbar
            fill_rect_rgba(&mut buf, w, h, lay.toolbar, pal.chrome);
            let y0 = lay.toolbar.y + 6;
            let bh = lay.toolbar.h - 12;
            if self.view_mode == PhotosViewMode::Single {
                let mut cx = lay.toolbar.x + 10;
                for &(id, bw, label) in VIEWER_TOOLBAR_BUTTONS {
                    let br = PhotosRect::new(cx, y0, bw, bh);
                    let active = (id == ID_TB_CROP_TOGGLE && self.crop_mode)
                        || (id == ID_TB_INFO_DRAWER && self.exif_open)
                        || (id == ID_TB_FILMSTRIP && self.filmstrip_visible)
                        || (id == ID_TB_FAVORITE
                            && self.selected_item().is_some_and(|it| it.favorite));
                    let fill = if active { pal.accent } else { pal.card };
                    let fg = if active { pal.accent_text } else { pal.text };
                    if self.theme == PhotosTheme::Light && !active {
                        draw_theme_background_rgba32(
                            &mut buf,
                            w,
                            h,
                            ThemeEra::Win11WinUi3,
                            ThemePart::Button,
                            ControlState::Normal,
                            br.to_theme_rect(),
                            Some(label),
                            0,
                        );
                    } else {
                        fill_rect_rgba(&mut buf, w, h, br, fill);
                        stroke_rect_rgba(&mut buf, w, h, br, 1, pal.border);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            br.x + 6,
                            br.y + 9,
                            label,
                            fg,
                            TextStyle::regular(11.0),
                            br.x + br.w - 4,
                        );
                    }
                    cx += bw + 6;
                }
            } else {
                let nav_btn = PhotosRect::new(lay.toolbar.x + 8, y0, 34, bh);
                fill_rect_rgba(&mut buf, w, h, nav_btn, pal.card);
                stroke_rect_rgba(&mut buf, w, h, nav_btn, 1, pal.border);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    nav_btn.x + 10,
                    nav_btn.y + 8,
                    "=",
                    pal.text,
                    TextStyle::regular(13.0),
                    nav_btn.x + nav_btn.w - 4,
                );

                let sec_label = match (self.section, self.active_folder) {
                    (PhotosSection::AllPhotos, _) => "All Photos",
                    (PhotosSection::Favorites, _) => "Favorites",
                    (PhotosSection::Folders, PhotosFolder::All) => "Folders",
                    (PhotosSection::Folders, PhotosFolder::Pictures) => "Folders / Pictures",
                    (PhotosSection::Folders, PhotosFolder::CameraRoll) => "Folders / Camera Roll",
                    (PhotosSection::Folders, PhotosFolder::Screenshots) => "Folders / Screenshots",
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    lay.toolbar.x + 54,
                    y0 + 8,
                    sec_label,
                    pal.text,
                    TextStyle::regular(13.0),
                    lay.toolbar.w - 180,
                );

                let right_btns = [
                    (lay.toolbar.w - 170, 48, "Info", self.exif_open),
                    (
                        lay.toolbar.w - 116,
                        52,
                        if self.theme == PhotosTheme::Dark {
                            "Light"
                        } else {
                            "Dark"
                        },
                        false,
                    ),
                    (lay.toolbar.w - 58, 50, "Opts", self.settings_open),
                ];
                for (bx, bw, label, active) in right_btns {
                    let br = PhotosRect::new(lay.toolbar.x + bx, y0, bw, bh);
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        br,
                        if active { pal.accent } else { pal.card },
                    );
                    stroke_rect_rgba(&mut buf, w, h, br, 1, pal.border);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        br.x + 8,
                        br.y + 9,
                        label,
                        if active { pal.accent_text } else { pal.text },
                        TextStyle::regular(11.0),
                        br.x + br.w - 4,
                    );
                }
            }
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PhotosRect::new(0, lay.toolbar.y + lay.toolbar.h - 1, lay.toolbar.w, 1),
                pal.border,
            );

            // Sidebar (Gallery mode)
            if lay.sidebar.w > 0 {
                fill_rect_rgba(&mut buf, w, h, lay.sidebar, pal.sidebar);
                let mut ny = lay.sidebar.y + 10;
                for &(id, full_label, short_label) in SIDEBAR_NAV_ITEMS {
                    let nr = PhotosRect::new(lay.sidebar.x + 6, ny, lay.sidebar.w - 12, 34);
                    let active = match id {
                        ID_NAV_ALL_PHOTOS => self.section == PhotosSection::AllPhotos,
                        ID_NAV_FAVORITES => self.section == PhotosSection::Favorites,
                        ID_NAV_FOLDERS => {
                            self.section == PhotosSection::Folders
                                && self.active_folder == PhotosFolder::All
                        }
                        ID_NAV_FOLDER_PICTURES => {
                            self.section == PhotosSection::Folders
                                && self.active_folder == PhotosFolder::Pictures
                        }
                        ID_NAV_FOLDER_CAMERA_ROLL => {
                            self.section == PhotosSection::Folders
                                && self.active_folder == PhotosFolder::CameraRoll
                        }
                        ID_NAV_FOLDER_SCREENSHOTS => {
                            self.section == PhotosSection::Folders
                                && self.active_folder == PhotosFolder::Screenshots
                        }
                        _ => false,
                    };
                    if active {
                        fill_rect_rgba(&mut buf, w, h, nr, pal.card_active);
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            PhotosRect::new(nr.x, nr.y + 6, 3, nr.h - 12),
                            pal.accent,
                        );
                    }
                    let text = if self.sidebar_expanded {
                        full_label
                    } else {
                        short_label
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        nr.x + 10,
                        nr.y + 10,
                        text,
                        pal.text,
                        TextStyle::regular(12.0),
                        nr.x + nr.w - 6,
                    );
                    ny += 38;
                }

                let set_r = PhotosRect::new(
                    lay.sidebar.x + 6,
                    lay.sidebar.y + lay.sidebar.h - 42,
                    lay.sidebar.w - 12,
                    34,
                );
                fill_rect_rgba(&mut buf, w, h, set_r, pal.card);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    set_r.x + 10,
                    set_r.y + 10,
                    if self.sidebar_expanded {
                        "Settings"
                    } else {
                        "Set"
                    },
                    pal.text,
                    TextStyle::regular(11.0),
                    set_r.x + set_r.w - 6,
                );
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PhotosRect::new(
                        lay.sidebar.x + lay.sidebar.w - 1,
                        lay.sidebar.y,
                        1,
                        lay.sidebar.h,
                    ),
                    pal.border,
                );
            }

            // Crop toolbar
            if lay.crop_bar.h > 0 {
                fill_rect_rgba(&mut buf, w, h, lay.crop_bar, pal.chrome);
                let mut cx = lay.crop_bar.x + 12;
                let cy = lay.crop_bar.y + 6;
                let ch = lay.crop_bar.h - 12;
                for &(id, bw, label) in CROP_TOOLBAR_BUTTONS {
                    let br = PhotosRect::new(cx, cy, bw, ch);
                    let active = matches!(
                        (id, self.pending_crop_aspect),
                        (ID_CROP_FREE, PhotosCropAspect::Free)
                            | (ID_CROP_SQUARE, PhotosCropAspect::Square)
                            | (ID_CROP_4_3, PhotosCropAspect::Ratio4x3)
                            | (ID_CROP_16_9, PhotosCropAspect::Ratio16x9)
                            | (ID_CROP_ORIGINAL, PhotosCropAspect::Original)
                    );
                    let fill = if active || id == ID_CROP_APPLY {
                        pal.accent
                    } else {
                        pal.card
                    };
                    let fg = if active || id == ID_CROP_APPLY {
                        pal.accent_text
                    } else {
                        pal.text
                    };
                    fill_rect_rgba(&mut buf, w, h, br, fill);
                    stroke_rect_rgba(&mut buf, w, h, br, 1, pal.border);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        br.x + 8,
                        br.y + 7,
                        label,
                        fg,
                        TextStyle::regular(11.0),
                        br.x + br.w - 4,
                    );
                    cx += bw + 6;
                }
            }
        }

        // Main Content Viewport
        if self.view_mode == PhotosViewMode::Gallery {
            let vis = photos_visible_count(self);
            let header = format!("{vis} photos");
            draw_text_rgba32(
                &mut buf,
                w,
                lay.content.x + PHOTOS_GALLERY_PAD,
                lay.content.y + 12,
                &header,
                pal.text_muted,
                TextStyle::regular(12.0),
                lay.content.x + lay.content.w - 12,
            );

            for i in 0..vis {
                let real_idx = photos_visible_nth(self, i);
                if real_idx < 0 {
                    continue;
                }
                let item = &self.items[real_idx as usize];
                let tr = photos_compute_gallery_tile_rect(&lay, i, self.gallery_scroll_y);
                if tr.y + tr.h < lay.content.y || tr.y >= lay.content.y + lay.content.h {
                    continue;
                }
                let selected = real_idx == self.selected_index;
                fill_rect_rgba(&mut buf, w, h, tr, pal.card);
                let thumb = PhotosRect::new(tr.x + 4, tr.y + 4, tr.w - 8, tr.h - 26);
                render_procedural_photo(&mut buf, w, h, thumb, item);
                stroke_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    tr,
                    if selected { 2 } else { 1 },
                    if selected { pal.accent } else { pal.border },
                );
                if item.favorite {
                    let badge = PhotosRect::new(tr.x + tr.w - 20, tr.y + 8, 12, 12);
                    fill_rect_rgba(&mut buf, w, h, badge, [0xE8, 0x3B, 0x5B, 0xFF]);
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    tr.x + 6,
                    tr.y + tr.h - 17,
                    item.exif.filename,
                    pal.text,
                    TextStyle::regular(10.0),
                    tr.x + tr.w - 6,
                );
            }
        } else if let Some(item) = self.selected_item() {
            render_procedural_photo(&mut buf, w, h, lay.photo_canvas, item);
            stroke_rect_rgba(&mut buf, w, h, lay.photo_canvas, 1, pal.border);

            // Crop overlay with dimmed border + rule-of-thirds grid
            if self.crop_mode && lay.crop_rect.w > 0 && lay.crop_rect.h > 0 {
                let dim = [0x00, 0x00, 0x00, 0x88];
                let c = lay.photo_canvas;
                let cr = lay.crop_rect;
                fill_rect_rgba(&mut buf, w, h, PhotosRect::new(c.x, c.y, c.w, cr.y - c.y), dim);
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PhotosRect::new(c.x, cr.y + cr.h, c.w, (c.y + c.h) - (cr.y + cr.h)),
                    dim,
                );
                fill_rect_rgba(&mut buf, w, h, PhotosRect::new(c.x, cr.y, cr.x - c.x, cr.h), dim);
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PhotosRect::new(cr.x + cr.w, cr.y, (c.x + c.w) - (cr.x + cr.w), cr.h),
                    dim,
                );

                stroke_rect_rgba(&mut buf, w, h, cr, 2, [0xFF, 0xFF, 0xFF, 0xFF]);
                let third_w = cr.w / 3;
                let third_h = cr.h / 3;
                let grid_col = [0xFF, 0xFF, 0xFF, 0x77];
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PhotosRect::new(cr.x + third_w, cr.y, 1, cr.h),
                    grid_col,
                );
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PhotosRect::new(cr.x + third_w * 2, cr.y, 1, cr.h),
                    grid_col,
                );
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PhotosRect::new(cr.x, cr.y + third_h, cr.w, 1),
                    grid_col,
                );
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    PhotosRect::new(cr.x, cr.y + third_h * 2, cr.w, 1),
                    grid_col,
                );
            }

            // Prev / Next chevrons
            fill_rect_rgba(&mut buf, w, h, lay.prev_btn, [0x00, 0x00, 0x00, 0x70]);
            draw_text_rgba32(
                &mut buf,
                w,
                lay.prev_btn.x + 12,
                lay.prev_btn.y + 14,
                "<",
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::regular(14.0),
                lay.prev_btn.x + lay.prev_btn.w - 4,
            );
            fill_rect_rgba(&mut buf, w, h, lay.next_btn, [0x00, 0x00, 0x00, 0x70]);
            draw_text_rgba32(
                &mut buf,
                w,
                lay.next_btn.x + 12,
                lay.next_btn.y + 14,
                ">",
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::regular(14.0),
                lay.next_btn.x + lay.next_btn.w - 4,
            );
        }

        // Filmstrip bar
        if !self.slideshow_active && lay.filmstrip.h > 0 {
            fill_rect_rgba(&mut buf, w, h, lay.filmstrip, pal.chrome);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PhotosRect::new(lay.filmstrip.x, lay.filmstrip.y, lay.filmstrip.w, 1),
                pal.border,
            );
            let vis = photos_visible_count(self);
            for i in 0..vis {
                let real_idx = photos_visible_nth(self, i);
                if real_idx < 0 {
                    continue;
                }
                let fr = photos_compute_filmstrip_item_rect(&lay, i, vis);
                render_procedural_photo(&mut buf, w, h, fr, &self.items[real_idx as usize]);
                let active = real_idx == self.selected_index;
                stroke_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    fr,
                    if active { 2 } else { 1 },
                    if active { pal.accent } else { pal.border },
                );
            }
        }

        // EXIF Info Drawer
        if !self.slideshow_active && lay.exif_drawer.w > 0 {
            let ex = lay.exif_drawer;
            fill_rect_rgba(&mut buf, w, h, ex, pal.sidebar);
            fill_rect_rgba(&mut buf, w, h, PhotosRect::new(ex.x, ex.y, 1, ex.h), pal.border);
            draw_text_rgba32(
                &mut buf,
                w,
                ex.x + 14,
                ex.y + 14,
                "File Info",
                pal.text,
                TextStyle::regular(13.0),
                ex.x + ex.w - 42,
            );
            let close_r = PhotosRect::new(ex.x + ex.w - 34, ex.y + 8, 26, 26);
            fill_rect_rgba(&mut buf, w, h, close_r, pal.card);
            draw_text_rgba32(
                &mut buf,
                w,
                close_r.x + 9,
                close_r.y + 6,
                "X",
                pal.text,
                TextStyle::regular(11.0),
                close_r.x + close_r.w - 4,
            );

            if let Some(it) = self.selected_item() {
                let rows = [
                    ("Name", it.exif.filename.to_string()),
                    ("Date", it.exif.date_taken.to_string()),
                    (
                        "Size",
                        format!(
                            "{}x{} ({} KB)",
                            it.exif.width_px, it.exif.height_px, it.exif.file_size_kb
                        ),
                    ),
                    (
                        "Camera",
                        format!("{} {}", it.exif.camera_make, it.exif.camera_model),
                    ),
                    ("Lens", it.exif.lens.to_string()),
                    (
                        "Shot",
                        format!(
                            "{}  {}  ISO {}  {}mm",
                            it.exif.aperture, it.exif.shutter, it.exif.iso, it.exif.focal_mm
                        ),
                    ),
                    ("Place", it.exif.location.to_string()),
                    ("Folder", it.exif.folder_path.to_string()),
                ];
                let mut ry = ex.y + 44;
                for (k, v) in rows {
                    if ry + 30 >= ex.y + ex.h {
                        break;
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        ex.x + 14,
                        ry,
                        k,
                        pal.text_muted,
                        TextStyle::regular(10.0),
                        ex.x + ex.w - 12,
                    );
                    draw_theme_text_rgba32(
                        &mut buf,
                        w,
                        ThemeEra::Win11WinUi3,
                        ControlState::Normal,
                        ex.x + 14,
                        ry + 13,
                        &v,
                        Some(pal.text),
                        ex.x + ex.w - 12,
                    );
                    ry += 34;
                }
            }
        }

        // Statusbar
        if !self.slideshow_active && lay.statusbar.h > 0 {
            fill_rect_rgba(&mut buf, w, h, lay.statusbar, pal.chrome);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                PhotosRect::new(lay.statusbar.x, lay.statusbar.y, lay.statusbar.w, 1),
                pal.border,
            );
            let vis = photos_visible_count(self);
            let status = if let Some(it) = self.selected_item() {
                format!(
                    "{} | {}x{} | {}% | Rot {} deg | {vis} items",
                    it.exif.filename,
                    it.exif.width_px,
                    it.exif.height_px,
                    self.zoom_pct,
                    it.rotation_deg
                )
            } else {
                format!("{vis} items")
            };
            draw_text_rgba32(
                &mut buf,
                w,
                12,
                lay.statusbar.y + 7,
                &status,
                pal.text_muted,
                TextStyle::regular(11.0),
                lay.statusbar.w - 12,
            );
        }

        buf
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_tables_and_dialog_tree_build() {
        assert_eq!(PHOTOS_PE_FILE_NAME, "Microsoft.Photos.exe");
        assert!(!MENU_MAIN.is_empty());
        assert!(!MENU_PHOTO_CTX.is_empty());
        assert!(!ACCEL_TABLE.is_empty());

        for id in [
            IDD_PHOTOS_MAIN,
            IDD_PHOTOS_CROP_PANEL,
            IDD_PHOTOS_EXIF_DRAWER,
            IDD_PHOTOS_SETTINGS,
        ] {
            let tree = build_dialog_tree(id, 0x4000).expect("dialog tree");
            assert_eq!(tree.dialog_res_id, id);
            assert!(!tree.children.is_empty());
        }
        assert!(build_dialog_tree(9999, 0x4000).is_none());
    }

    #[test]
    fn sidebar_filtering_all_favorites_and_folders() {
        let mut st = photos_init();
        assert_eq!(photos_visible_count(&st), 8);

        assert!(photos_dispatch_command(&mut st, ID_NAV_FAVORITES));
        assert_eq!(st.section, PhotosSection::Favorites);
        assert_eq!(photos_visible_count(&st), 3);

        assert!(photos_dispatch_command(&mut st, ID_NAV_FOLDER_PICTURES));
        assert_eq!(st.section, PhotosSection::Folders);
        assert_eq!(st.active_folder, PhotosFolder::Pictures);
        assert_eq!(photos_visible_count(&st), 3);

        assert!(photos_dispatch_command(&mut st, ID_NAV_FOLDER_CAMERA_ROLL));
        assert_eq!(photos_visible_count(&st), 3);

        assert!(photos_dispatch_command(&mut st, ID_NAV_FOLDER_SCREENSHOTS));
        assert_eq!(photos_visible_count(&st), 2);

        assert!(photos_dispatch_command(&mut st, ID_NAV_ALL_PHOTOS));
        assert_eq!(photos_visible_count(&st), 8);
    }

    #[test]
    fn zoom_rotate_flip_and_crop_state_transitions() {
        let mut st = photos_init();
        assert!(photos_dispatch_command(&mut st, ID_GALLERY_ITEM_BASE));
        assert_eq!(st.view_mode, PhotosViewMode::Single);
        assert_eq!(st.zoom_pct, 100);

        assert!(photos_dispatch_command(&mut st, ID_TB_ZOOM_IN));
        assert_eq!(st.zoom_pct, 125);
        assert!(photos_dispatch_command(&mut st, ID_TB_ZOOM_OUT));
        assert_eq!(st.zoom_pct, 100);
        assert!(photos_dispatch_command(&mut st, ID_TB_ZOOM_FIT));
        assert_eq!(st.zoom_pct, 200);
        assert!(photos_dispatch_command(&mut st, ID_TB_ZOOM_FIT));
        assert_eq!(st.zoom_pct, 100);

        assert!(photos_dispatch_command(&mut st, ID_TB_ROTATE_CW));
        assert_eq!(st.items[0].rotation_deg, 90);
        assert!(photos_dispatch_command(&mut st, ID_TB_ROTATE_CCW));
        assert_eq!(st.items[0].rotation_deg, 0);

        assert!(photos_dispatch_command(&mut st, ID_TB_FLIP_H));
        assert!(st.items[0].flip_h);
        assert!(photos_dispatch_command(&mut st, ID_TB_FLIP_V));
        assert!(st.items[0].flip_v);

        assert!(photos_dispatch_command(&mut st, ID_TB_CROP_TOGGLE));
        assert!(st.crop_mode);
        assert!(photos_dispatch_command(&mut st, ID_CROP_SQUARE));
        assert_eq!(st.pending_crop_aspect, PhotosCropAspect::Square);
        assert!(photos_dispatch_command(&mut st, ID_CROP_APPLY));
        assert!(!st.crop_mode);
        assert!(st.items[0].crop_applied);
        assert_eq!(st.items[0].crop_aspect, PhotosCropAspect::Square);

        assert!(photos_dispatch_command(&mut st, ID_CROP_RESET));
        assert!(!st.items[0].crop_applied);
        assert!(!st.items[0].flip_h);
        assert!(!st.items[0].flip_v);
        assert_eq!(st.items[0].rotation_deg, 0);
    }

    #[test]
    fn layout_geometry_and_crop_aspect_ratios() {
        let mut st = photos_init();
        let lay_gallery = st.compute_layout(1280, 720);
        assert_eq!(lay_gallery.sidebar.w, PHOTOS_SIDEBAR_W_EXPANDED);
        assert_eq!(lay_gallery.exif_drawer.w, 0);

        assert!(photos_dispatch_command(&mut st, ID_NAV_TOGGLE));
        let lay_collapsed = st.compute_layout(1280, 720);
        assert_eq!(lay_collapsed.sidebar.w, PHOTOS_SIDEBAR_W_COLLAPSED);

        assert!(photos_dispatch_command(&mut st, ID_GALLERY_ITEM_BASE));
        assert!(photos_dispatch_command(&mut st, ID_TB_INFO_DRAWER));
        let lay_viewer = st.compute_layout(1280, 720);
        assert_eq!(lay_viewer.sidebar.w, 0);
        assert_eq!(lay_viewer.exif_drawer.w, PHOTOS_EXIF_DRAWER_W);
        assert_eq!(lay_viewer.filmstrip.h, PHOTOS_FILMSTRIP_H);

        let sq = photos_compute_crop_rect(lay_viewer.photo_canvas, PhotosCropAspect::Square);
        assert_eq!(sq.w, sq.h);
        let r16_9 = photos_compute_crop_rect(lay_viewer.photo_canvas, PhotosCropAspect::Ratio16x9);
        assert!(r16_9.w > r16_9.h);
    }

    #[test]
    fn hit_testing_and_wndproc_input_routing() {
        let mut st = photos_init();
        let lay = st.compute_layout(1280, 720);

        // Click Favorites in sidebar
        let fav_hit = photos_hit_test(&st, &lay, lay.sidebar.x + 40, lay.sidebar.y + 10 + 38 + 10);
        assert_eq!(fav_hit, ID_NAV_FAVORITES);

        // Click first gallery tile via WM_LBUTTONDOWN
        let tile0 = photos_compute_gallery_tile_rect(&lay, 0, 0);
        let lp = (((tile0.y + 10) as isize) << 16) | ((tile0.x + 10) as isize & 0xFFFF);
        assert_eq!(st.wnd_proc(WM_LBUTTONDOWN, 0, lp, 1280, 720), 1);
        assert_eq!(st.view_mode, PhotosViewMode::Single);

        // Keyboard navigation + mouse wheel zoom + Escape cascade
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_RIGHT as usize, 0, 1280, 720), 1);
        assert_eq!(st.selected_index, 1);

        let wheel_up = (120i16 as u16 as usize) << 16;
        assert_eq!(st.wnd_proc(WM_MOUSEWHEEL, wheel_up, 0, 1280, 720), 1);
        assert_eq!(st.zoom_pct, 125);

        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_KEY_I as usize, 0, 1280, 720), 1);
        assert!(st.exif_open);

        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_KEY_C as usize, 0, 1280, 720), 1);
        assert!(st.crop_mode);
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_ESCAPE as usize, 0, 1280, 720), 1);
        assert!(!st.crop_mode);
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_ESCAPE as usize, 0, 1280, 720), 1);
        assert_eq!(st.view_mode, PhotosViewMode::Gallery);
    }

    #[test]
    fn filmstrip_and_delete_fallback() {
        let mut st = photos_init();
        assert!(photos_dispatch_command(&mut st, ID_GALLERY_ITEM_BASE));
        let lay = st.compute_layout(1280, 720);
        let fs2 = photos_compute_filmstrip_item_rect(&lay, 2, 8);
        assert_eq!(
            photos_hit_test(&st, &lay, fs2.x + 10, fs2.y + 10),
            ID_FILMSTRIP_ITEM_BASE + 2
        );
        assert!(photos_dispatch_command(&mut st, ID_FILMSTRIP_ITEM_BASE + 2));
        assert_eq!(st.selected_index, 2);

        assert!(photos_dispatch_command(&mut st, ID_TB_DELETE));
        assert!(st.items[2].deleted);
        assert_eq!(photos_visible_count(&st), 7);
        assert_ne!(st.selected_index, 2);
    }

    #[test]
    fn rgba32_renders_gallery_viewer_crop_exif_and_themes() {
        let mut st = photos_init();
        let dark_gallery = st.render_rgba32(960, 600);
        assert_eq!(dark_gallery.len(), 960 * 600 * 4);

        assert!(photos_dispatch_command(&mut st, ID_TB_THEME));
        let light_gallery = st.render_rgba32(960, 600);
        assert_ne!(dark_gallery, light_gallery);

        assert!(photos_dispatch_command(&mut st, ID_GALLERY_ITEM_BASE));
        assert!(photos_dispatch_command(&mut st, ID_TB_INFO_DRAWER));
        let viewer_exif = st.render_rgba32(960, 600);
        assert_ne!(light_gallery, viewer_exif);

        assert!(photos_dispatch_command(&mut st, ID_TB_CROP_TOGGLE));
        let crop_frame = st.render_rgba32(960, 600);
        assert_ne!(viewer_exif, crop_frame);

        assert!(photos_dispatch_command(&mut st, ID_TB_SLIDESHOW));
        let slide_frame = st.render_rgba32(320, 240);
        assert_eq!(slide_frame.len(), 320 * 240 * 4);
    }

    #[test]
    fn interactive_nav_zoom_rotate_pixel_diffs_and_host_truetype_render() {
        use std::cell::Cell;
        use crate::ported::text_render::install_host_text_renderer;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            (text.len() as i32) * 7
        }

        let mut st = photos_init();
        assert!(photos_dispatch_command(&mut st, ID_GALLERY_ITEM_BASE));
        assert_eq!(st.view_mode, PhotosViewMode::Single);
        let frame0 = st.render_rgba32(960, 600);

        // Next / Prev image navigation via keyboard
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_RIGHT as usize, 0, 960, 600), 1);
        assert_eq!(st.selected_index, 1);
        let frame_next = st.render_rgba32(960, 600);
        assert_ne!(frame0, frame_next);

        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_LEFT as usize, 0, 960, 600), 1);
        assert_eq!(st.selected_index, 0);

        // Zoom In / Out via keyboard with pixel diff
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_OEM_PLUS as usize, 0, 960, 600), 1);
        assert_eq!(st.zoom_pct, 125);
        let frame_zoom = st.render_rgba32(960, 600);
        assert_ne!(frame0, frame_zoom);
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_OEM_MINUS as usize, 0, 960, 600), 1);
        assert_eq!(st.zoom_pct, 100);

        // Rotate 90 degrees via keyboard with pixel diff
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_KEY_R as usize, 0, 960, 600), 1);
        assert_eq!(st.items[0].rotation_deg, 90);
        let frame_rot = st.render_rgba32(960, 600);
        assert_ne!(frame0, frame_rot);

        // Host TrueType text renderer invocation
        DRAW_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = st.render_rgba32(960, 600);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
    }
}
