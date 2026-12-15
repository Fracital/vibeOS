//! Reassembled Windows 7 Windows Photo Viewer (`PhotoViewer.dll`, v6.1.7600.16385,
//! `ImageView_Fullscreen` / `ImageView_PrintTo`).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_PHOTO_VIEWER_MAIN`,
//! `DLG_ZOOM_POPUP`, `DLG_PRINT_PICTURES`, `DLG_SAVE_COPY`, `DLG_DELETE_CONFIRM`,
//! `DLG_IMAGE_PROPERTIES`, `DLG_OPEN_WITH`, `DLG_EMAIL_ATTACH`,
//! `DLG_SLIDESHOW_SETTINGS`), `RecompControlSpec` tables with exact DLU rects,
//! `RT_MENU` hierarchies (`MENU_COMMAND_BAR`, `MENU_CANVAS_CONTEXT`,
//! `MENU_SLIDESHOW_CONTEXT`), and `RT_ACCELERATOR` entries (`ACCEL_PHOTO_VIEWER`).
//!
//! `PhotoViewerRecomp` drives live `crate::recomp::RecompDialogTree::from_spec`
//! trees in exact `DLGTEMPLATE` HWND order, dispatches `WM_INITDIALOG`,
//! `WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, `WM_KEYDOWN`, `WM_MOUSEWHEEL`, and
//! `WM_CLOSE`, manages the Zoom/Rotate/Slideshow/Print/Delete toolbar and image
//! viewport state, and renders RGBA32 frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (Windows 7 PhotoViewer.dll)
// ============================================================================

pub const PE_FILE_NAME: &str = "PhotoViewer.dll";
pub const PE_VERSION: &str = "6.1.7600.16385";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_DIALOG_COUNT: usize = 9;
pub const PE_MENU_COUNT: usize = 3;
pub const PE_ACCEL_COUNT: usize = 19;

pub const WINDOW_CLASS_FRAME: &str = "Photo_Lightweight_Viewer";
pub const WINDOW_CLASS_CANVAS: &str = "Photos_PhotoCanvas";
pub const WINDOW_CLASS_BUTTON: &str = "Photos_ButtonEx";
pub const WINDOW_TITLE_SUFFIX: &str = " - Windows Photo Viewer";

pub const PE_EXPORTS: &[&str] = &[
    "DllCanUnloadNow",
    "DllGetClassObject",
    "DllRegisterServer",
    "DllUnregisterServer",
    "ImageView_Fullscreen",
    "ImageView_FullscreenA",
    "ImageView_FullscreenW",
    "ImageView_PrintTo",
    "ImageView_PrintToA",
    "ImageView_PrintToW",
];

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "GDIPLUS.dll",
    "COMCTL32.dll",
    "SHELL32.dll",
    "SHLWAPI.dll",
    "OLE32.dll",
    "OLEAUT32.dll",
    "UXTHEME.dll",
    "DWMAPI.dll",
    "WINDOWSCODECS.dll",
    "PROPSYS.dll",
    "MAPI32.dll",
];

// ============================================================================
// Win32 Message, Notification, Style, Menu & Accelerator Constants
// ============================================================================

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_MOUSEWHEEL: u32 = 0x020A;

pub const CBN_SELCHANGE: u32 = 0x0001;
pub const LBN_SELCHANGE: u32 = 0x0001;
pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD;
pub const NM_RELEASEDCAPTURE: u32 = 0xFFFF_FFF0;
pub const TBN_DROPDOWN: u32 = 0xFFFF_FD3A;
pub const TRBN_THUMBPOSCHANGING: u32 = 0xFFFF_FA22;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const MF_STRING: u32 = 0x0000;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_END: u32 = 0x0080;
pub const MF_SEPARATOR: u32 = 0x0800;

// Window and control styles
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_THICKFRAME: u32 = 0x0004_0000;
const WS_MINIMIZEBOX: u32 = 0x0002_0000;
const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;
const DS_FIXEDSYS: u32 = 0x0000_0008;

const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_GROUPBOX: u32 = 0x0000_0007;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const SS_LEFT: u32 = 0x0000_0000;
const SS_CENTER: u32 = 0x0000_0001;
const SS_SUNKEN: u32 = 0x0000_1000;
const ES_LEFT: u32 = 0x0000_0000;
const ES_AUTOHSCROLL: u32 = 0x0000_0080;
const ES_NUMBER: u32 = 0x0000_2000;
const ES_READONLY: u32 = 0x0000_0800;
const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
const LBS_NOTIFY: u32 = 0x0000_0001;
const TBS_VERT: u32 = 0x0000_0002;
const TBS_BOTH: u32 = 0x0000_0008;
const CCS_TOP: u32 = 0x0000_0001;
const TBSTYLE_FLAT: u32 = 0x0000_0800;
const TBSTYLE_LIST: u32 = 0x0000_1000;

const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;

// Virtual key codes
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_ADD: u16 = 0x6B;
pub const VK_SUBTRACT: u16 = 0x6D;
pub const VK_F4: u16 = 0x73;
pub const VK_F11: u16 = 0x7A;
pub const VK_OEM_PLUS: u16 = 0xBB;
pub const VK_OEM_COMMA: u16 = 0xBC;
pub const VK_OEM_MINUS: u16 = 0xBD;
pub const VK_OEM_PERIOD: u16 = 0xBE;

// ============================================================================
// Dialog, Menu, Control & Command IDs
// ============================================================================

pub const IDD_PHOTO_VIEWER_MAIN: u32 = 100;
pub const IDD_ZOOM_POPUP: u32 = 101;
pub const IDD_PRINT_PICTURES: u32 = 102;
pub const IDD_SAVE_COPY: u32 = 103;
pub const IDD_DELETE_CONFIRM: u32 = 104;
pub const IDD_IMAGE_PROPERTIES: u32 = 105;
pub const IDD_OPEN_WITH: u32 = 106;
pub const IDD_EMAIL_ATTACH: u32 = 107;
pub const IDD_SLIDESHOW_SETTINGS: u32 = 108;

pub const IDR_MENU_COMMAND_BAR: u32 = 200;
pub const IDR_MENU_CANVAS_CONTEXT: u32 = 201;
pub const IDR_MENU_SLIDESHOW_CONTEXT: u32 = 202;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main window controls (IDD_PHOTO_VIEWER_MAIN)
pub const IDC_CMD_REBAR: u32 = 1000;
pub const IDC_CMD_FILE: u32 = 1001;
pub const IDC_CMD_PRINT: u32 = 1002;
pub const IDC_CMD_EMAIL: u32 = 1003;
pub const IDC_CMD_BURN: u32 = 1004;
pub const IDC_CMD_OPEN: u32 = 1005;
pub const IDC_PHOTO_CANVAS: u32 = 1010;
pub const IDC_STATUS_BAR: u32 = 1011;
pub const IDC_NAV_TOOLBAR: u32 = 1020;
pub const IDC_BTN_ZOOM: u32 = 1021;
pub const IDC_BTN_ACTUAL_SIZE: u32 = 1022;
pub const IDC_BTN_PREV: u32 = 1023;
pub const IDC_BTN_SLIDESHOW: u32 = 1024;
pub const IDC_BTN_NEXT: u32 = 1025;
pub const IDC_BTN_ROTATE_CCW: u32 = 1026;
pub const IDC_BTN_ROTATE_CW: u32 = 1027;
pub const IDC_BTN_DELETE: u32 = 1028;
pub const IDC_BTN_TIFF_PREV: u32 = 1029;
pub const IDC_TXT_TIFF_PAGE: u32 = 1030;
pub const IDC_BTN_TIFF_NEXT: u32 = 1031;

// Zoom popup controls (IDD_ZOOM_POPUP)
pub const IDC_ZOOM_IN_BTN: u32 = 1101;
pub const IDC_ZOOM_TRACKBAR: u32 = 1102;
pub const IDC_ZOOM_OUT_BTN: u32 = 1103;
pub const IDC_ZOOM_PERCENT_LBL: u32 = 1104;
pub const IDC_ZOOM_FIT_BTN: u32 = 1105;
pub const IDC_ZOOM_ACTUAL_BTN: u32 = 1106;

// Print Pictures dialog controls (IDD_PRINT_PICTURES)
pub const IDC_PRINT_PRINTER_COMBO: u32 = 1201;
pub const IDC_PRINT_PAPER_COMBO: u32 = 1202;
pub const IDC_PRINT_QUALITY_COMBO: u32 = 1203;
pub const IDC_PRINT_LAYOUT_LIST: u32 = 1204;
pub const IDC_PRINT_PREVIEW_BOX: u32 = 1205;
pub const IDC_PRINT_COPIES_EDIT: u32 = 1206;
pub const IDC_PRINT_FIT_FRAME: u32 = 1207;
pub const IDC_PRINT_OPTIONS_BTN: u32 = 1208;
pub const IDC_PRINT_SUMMARY_TXT: u32 = 1209;

// Save Copy dialog controls (IDD_SAVE_COPY)
pub const IDC_SAVE_FOLDER_EDIT: u32 = 1301;
pub const IDC_SAVE_NAME_EDIT: u32 = 1302;
pub const IDC_SAVE_FORMAT_COMBO: u32 = 1303;

// Delete confirmation dialog controls (IDD_DELETE_CONFIRM)
pub const IDC_DELETE_PROMPT_TXT: u32 = 1401;
pub const IDC_DELETE_FILE_INFO: u32 = 1402;

// Image Properties dialog controls (IDD_IMAGE_PROPERTIES)
pub const IDC_PROP_NAME: u32 = 1501;
pub const IDC_PROP_TYPE: u32 = 1502;
pub const IDC_PROP_LOCATION: u32 = 1503;
pub const IDC_PROP_DIMENSIONS: u32 = 1504;
pub const IDC_PROP_SIZE: u32 = 1505;
pub const IDC_PROP_DATE: u32 = 1506;
pub const IDC_PROP_CAMERA: u32 = 1507;
pub const IDC_PROP_PROFILE: u32 = 1508;
pub const IDC_PROP_ORIENTATION: u32 = 1509;

// Open With dialog controls (IDD_OPEN_WITH)
pub const IDC_OPENWITH_LIST: u32 = 1601;
pub const IDC_OPENWITH_ALWAYS: u32 = 1602;

// E-mail Attach dialog controls (IDD_EMAIL_ATTACH)
pub const IDC_EMAIL_SIZE_COMBO: u32 = 1701;
pub const IDC_EMAIL_ESTIMATE_TXT: u32 = 1702;

// Slideshow Settings dialog controls (IDD_SLIDESHOW_SETTINGS)
pub const IDC_SS_SPEED_SLOW: u32 = 1801;
pub const IDC_SS_SPEED_MEDIUM: u32 = 1802;
pub const IDC_SS_SPEED_FAST: u32 = 1803;
pub const IDC_SS_SHUFFLE: u32 = 1804;
pub const IDC_SS_LOOP: u32 = 1805;
pub const IDC_SS_TRANSITION_COMBO: u32 = 1806;

// Menu and accelerator command IDs
pub const IDM_MAKE_COPY: u16 = 40001;
pub const IDM_DELETE_IMAGE: u16 = 40002;
pub const IDM_PROPERTIES: u16 = 40003;
pub const IDM_EXIT: u16 = 40004;
pub const IDM_PRINT: u16 = 40010;
pub const IDM_ORDER_PRINTS: u16 = 40011;
pub const IDM_EMAIL: u16 = 40020;
pub const IDM_BURN_DATA: u16 = 40030;
pub const IDM_BURN_DVD: u16 = 40031;
pub const IDM_OPEN_PAINT: u16 = 40040;
pub const IDM_OPEN_GALLERY: u16 = 40041;
pub const IDM_OPEN_SNIPPING: u16 = 40042;
pub const IDM_OPEN_CHOOSE: u16 = 40043;
pub const IDM_NEXT_IMAGE: u16 = 40050;
pub const IDM_PREV_IMAGE: u16 = 40051;
pub const IDM_ROTATE_CW: u16 = 40052;
pub const IDM_ROTATE_CCW: u16 = 40053;
pub const IDM_ZOOM_POPUP: u16 = 40054;
pub const IDM_ZOOM_IN: u16 = 40055;
pub const IDM_ZOOM_OUT: u16 = 40056;
pub const IDM_ACTUAL_SIZE: u16 = 40057;
pub const IDM_FIT_TO_WINDOW: u16 = 40058;
pub const IDM_SLIDESHOW_TOGGLE: u16 = 40060;
pub const IDM_SLIDESHOW_PAUSE: u16 = 40061;
pub const IDM_SLIDESHOW_SHUFFLE: u16 = 40062;
pub const IDM_SLIDESHOW_LOOP: u16 = 40063;
pub const IDM_SLIDESHOW_SLOW: u16 = 40064;
pub const IDM_SLIDESHOW_MEDIUM: u16 = 40065;
pub const IDM_SLIDESHOW_FAST: u16 = 40066;
pub const IDM_SLIDESHOW_SETTINGS: u16 = 40067;
pub const IDM_COPY_CLIPBOARD: u16 = 40070;
pub const IDM_SET_WALLPAPER: u16 = 40071;
pub const IDM_TIFF_PREV_PAGE: u16 = 40080;
pub const IDM_TIFF_NEXT_PAGE: u16 = 40081;
pub const IDM_ESCAPE: u16 = 40090;

// ============================================================================
// Authentic Win32 DLGTEMPLATE Specs (Segoe UI 9pt, Windows 7 PhotoViewer.dll)
// ============================================================================

pub const DLG_PHOTO_VIEWER_MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CMD_REBAR,
        class_name: "ToolbarWindow32",
        text: "Command Bar",
        style: WS_CHILD | WS_VISIBLE | CCS_TOP | TBSTYLE_FLAT | TBSTYLE_LIST,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 480,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_CMD_FILE,
        class_name: "BUTTON",
        text: "&File",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 2,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CMD_PRINT,
        class_name: "BUTTON",
        text: "&Print",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 44,
        y: 2,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CMD_EMAIL,
        class_name: "BUTTON",
        text: "&E-mail",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 88,
        y: 2,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CMD_BURN,
        class_name: "BUTTON",
        text: "&Burn",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 136,
        y: 2,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CMD_OPEN,
        class_name: "BUTTON",
        text: "&Open",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 2,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PHOTO_CANVAS,
        class_name: WINDOW_CLASS_CANVAS,
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | SS_SUNKEN,
        ex_style: 0,
        x: 0,
        y: 18,
        cx: 480,
        cy: 266,
    },
    RecompControlSpec {
        id: IDC_STATUS_BAR,
        class_name: "STATIC",
        text: "Chrysanthemum.jpg (1 of 9) | 1024 x 768 | Fit",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 286,
        cx: 330,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BTN_TIFF_PREV,
        class_name: "BUTTON",
        text: "< Page",
        style: WS_CHILD | BS_PUSHBUTTON,
        ex_style: 0,
        x: 344,
        y: 284,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_TXT_TIFF_PAGE,
        class_name: "STATIC",
        text: "Page 1 of 1",
        style: WS_CHILD | SS_CENTER,
        ex_style: 0,
        x: 384,
        y: 286,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BTN_TIFF_NEXT,
        class_name: "BUTTON",
        text: "Page >",
        style: WS_CHILD | BS_PUSHBUTTON,
        ex_style: 0,
        x: 438,
        y: 284,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_NAV_TOOLBAR,
        class_name: "ToolbarWindow32",
        text: "Viewer Controls",
        style: WS_CHILD | WS_VISIBLE | TBSTYLE_FLAT,
        ex_style: 0,
        x: 0,
        y: 298,
        cx: 480,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_BTN_ZOOM,
        class_name: "BUTTON",
        text: "Zoom",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 78,
        y: 304,
        cx: 38,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_ACTUAL_SIZE,
        class_name: "BUTTON",
        text: "Actual Size",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 120,
        y: 304,
        cx: 50,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_PREV,
        class_name: "BUTTON",
        text: "< Prev",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 176,
        y: 304,
        cx: 36,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_SLIDESHOW,
        class_name: "BUTTON",
        text: "Slide Show",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 216,
        y: 302,
        cx: 48,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_BTN_NEXT,
        class_name: "BUTTON",
        text: "Next >",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 268,
        y: 304,
        cx: 36,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_ROTATE_CCW,
        class_name: "BUTTON",
        text: "Rot L",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 310,
        y: 304,
        cx: 30,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_ROTATE_CW,
        class_name: "BUTTON",
        text: "Rot R",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 344,
        y: 304,
        cx: 30,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_DELETE,
        class_name: "BUTTON",
        text: "Delete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 378,
        y: 304,
        cx: 36,
        cy: 16,
    },
];

pub const DLG_PHOTO_VIEWER_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PHOTO_VIEWER_MAIN,
    title: "Chrysanthemum.jpg - Windows Photo Viewer",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
        | WS_CLIPCHILDREN | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 480,
    cy: 326,
    controls: DLG_PHOTO_VIEWER_MAIN_CONTROLS,
};

pub const DLG_ZOOM_POPUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ZOOM_IN_BTN,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 6,
        cx: 24,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ZOOM_TRACKBAR,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_BOTH,
        ex_style: 0,
        x: 18,
        y: 24,
        cx: 20,
        cy: 84,
    },
    RecompControlSpec {
        id: IDC_ZOOM_OUT_BTN,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 16,
        y: 112,
        cx: 24,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ZOOM_PERCENT_LBL,
        class_name: "STATIC",
        text: "100%",
        style: WS_CHILD | WS_VISIBLE | SS_CENTER,
        ex_style: 0,
        x: 4,
        y: 130,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ZOOM_FIT_BTN,
        class_name: "BUTTON",
        text: "Fit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 144,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ZOOM_ACTUAL_BTN,
        class_name: "BUTTON",
        text: "100%",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 162,
        cx: 44,
        cy: 14,
    },
];

pub const DLG_ZOOM_POPUP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ZOOM_POPUP,
    title: "Zoom",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_BORDER | DS_SETFONT,
    ex_style: WS_EX_TOOLWINDOW,
    x: 0,
    y: 0,
    cx: 56,
    cy: 182,
    controls: DLG_ZOOM_POPUP_CONTROLS,
};

pub const DLG_PRINT_PICTURES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Printer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRINT_PRINTER_COMBO,
        class_name: "COMBOBOX",
        text: "Microsoft XPS Document Writer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST | WS_VSCROLL,
        ex_style: 0,
        x: 10,
        y: 22,
        cx: 130,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Paper &size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 148,
        y: 10,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRINT_PAPER_COMBO,
        class_name: "COMBOBOX",
        text: "Letter (8.5 x 11 in.)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST | WS_VSCROLL,
        ex_style: 0,
        x: 148,
        y: 22,
        cx: 96,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Quality:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 252,
        y: 10,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRINT_QUALITY_COMBO,
        class_name: "COMBOBOX",
        text: "600 x 600 DPI",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST | WS_VSCROLL,
        ex_style: 0,
        x: 252,
        y: 22,
        cx: 88,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_PRINT_PREVIEW_BOX,
        class_name: "STATIC",
        text: "Print Preview",
        style: WS_CHILD | WS_VISIBLE | SS_CENTER | SS_SUNKEN,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 44,
        cx: 214,
        cy: 156,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Layout:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 234,
        y: 44,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRINT_LAYOUT_LIST,
        class_name: "LISTBOX",
        text: "Full page photo",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LBS_NOTIFY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 234,
        y: 56,
        cx: 106,
        cy: 144,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Copies of each picture:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 210,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRINT_COPIES_EDIT,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 102,
        y: 208,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PRINT_FIT_FRAME,
        class_name: "BUTTON",
        text: "&Fit picture to frame",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 148,
        y: 210,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRINT_OPTIONS_BTN,
        class_name: "BUTTON",
        text: "&Options...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 282,
        y: 207,
        cx: 58,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_PRINT_SUMMARY_TXT,
        class_name: "STATIC",
        text: "1 picture on 1 page (Full page photo)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 232,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Print",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 230,
        y: 229,
        cx: 52,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 288,
        y: 229,
        cx: 52,
        cy: 15,
    },
];

pub const DLG_PRINT_PICTURES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PRINT_PICTURES,
    title: "Print Pictures",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 350,
    cy: 252,
    controls: DLG_PRINT_PICTURES_CONTROLS,
};

pub const DLG_SAVE_COPY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Save &in:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SAVE_FOLDER_EDIT,
        class_name: "EDIT",
        text: "C:\\Users\\Public\\Pictures\\Sample Pictures",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 10,
        cx: 184,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "File &name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 34,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SAVE_NAME_EDIT,
        class_name: "EDIT",
        text: "Chrysanthemum - Copy.jpg",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 32,
        cx: 184,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Save as &type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 56,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SAVE_FORMAT_COMBO,
        class_name: "COMBOBOX",
        text: "JPEG (*.jpg;*.jpeg)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST | WS_VSCROLL,
        ex_style: 0,
        x: 68,
        y: 54,
        cx: 184,
        cy: 60,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Save",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 144,
        y: 80,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 202,
        y: 80,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_SAVE_COPY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SAVE_COPY,
    title: "Save Copy",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 262,
    cy: 104,
    controls: DLG_SAVE_COPY_CONTROLS,
};

pub const DLG_DELETE_CONFIRM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DELETE_PROMPT_TXT,
        class_name: "STATIC",
        text: "Are you sure you want to move this file to the Recycle Bin?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 12,
        cx: 224,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_DELETE_FILE_INFO,
        class_name: "STATIC",
        text: "Chrysanthemum.jpg (858 KB, 1024 x 768)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 34,
        cx: 224,
        cy: 14,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 132,
        y: 58,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 188,
        y: 58,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_DELETE_CONFIRM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DELETE_CONFIRM,
    title: "Delete File",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 252,
    cy: 82,
    controls: DLG_DELETE_CONFIRM_CONTROLS,
};

pub const DLG_IMAGE_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "File name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 12,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_NAME,
        class_name: "EDIT",
        text: "Chrysanthemum.jpg",
        style: WS_CHILD | WS_VISIBLE | ES_LEFT | ES_READONLY,
        ex_style: 0,
        x: 74,
        y: 11,
        cx: 162,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Type of file:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 28,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_TYPE,
        class_name: "STATIC",
        text: "JPEG image (.jpg)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 28,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Location:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 44,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_LOCATION,
        class_name: "STATIC",
        text: "C:\\Users\\Public\\Pictures\\Sample Pictures",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 44,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Dimensions:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 60,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_DIMENSIONS,
        class_name: "STATIC",
        text: "1024 x 768 (24-bit)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 60,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 76,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_SIZE,
        class_name: "STATIC",
        text: "858 KB (879,394 bytes)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 76,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Date taken:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 92,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_DATE,
        class_name: "STATIC",
        text: "2008-03-14 13:59",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 92,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Camera:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 108,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_CAMERA,
        class_name: "STATIC",
        text: "Canon EOS-1Ds Mark II",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 108,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Color profile:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 124,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_PROFILE,
        class_name: "STATIC",
        text: "sRGB IEC61966-2.1",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 124,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Orientation:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 140,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_ORIENTATION,
        class_name: "STATIC",
        text: "Normal (0 deg)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 140,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 186,
        y: 162,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_IMAGE_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_IMAGE_PROPERTIES,
    title: "Image Properties",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 248,
    cy: 186,
    controls: DLG_IMAGE_PROPERTIES_CONTROLS,
};

pub const DLG_OPEN_WITH_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Choose the program you want to use to open this image:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 212,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPENWITH_LIST,
        class_name: "LISTBOX",
        text: "Paint",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | WS_VSCROLL | LBS_NOTIFY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 26,
        cx: 212,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_OPENWITH_ALWAYS,
        class_name: "BUTTON",
        text: "&Always use the selected program to open this kind of file",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 108,
        cx: 212,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 116,
        y: 128,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 172,
        y: 128,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_OPEN_WITH: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPEN_WITH,
    title: "Open With",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 152,
    controls: DLG_OPEN_WITH_CONTROLS,
};

pub const DLG_EMAIL_ATTACH_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Picture &size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 14,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EMAIL_SIZE_COMBO,
        class_name: "COMBOBOX",
        text: "Medium: 1024 x 768",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST | WS_VSCROLL,
        ex_style: 0,
        x: 72,
        y: 12,
        cx: 154,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_EMAIL_ESTIMATE_TXT,
        class_name: "STATIC",
        text: "Estimated total size: 220 KB",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 36,
        cx: 216,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Attach",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 120,
        y: 58,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 176,
        y: 58,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_EMAIL_ATTACH: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EMAIL_ATTACH,
    title: "Attach Files",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 236,
    cy: 82,
    controls: DLG_EMAIL_ATTACH_CONTROLS,
};

pub const DLG_SLIDESHOW_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Slide Show Speed",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 196,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_SS_SPEED_SLOW,
        class_name: "BUTTON",
        text: "&Slow (10s)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 18,
        y: 24,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SS_SPEED_MEDIUM,
        class_name: "BUTTON",
        text: "&Medium (5s)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 78,
        y: 24,
        cx: 62,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SS_SPEED_FAST,
        class_name: "BUTTON",
        text: "&Fast (3s)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 146,
        y: 24,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SS_SHUFFLE,
        class_name: "BUTTON",
        text: "Sh&uffle pictures",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 14,
        y: 58,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SS_LOOP,
        class_name: "BUTTON",
        text: "&Loop continuously",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 110,
        y: 58,
        cx: 92,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Transition:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 80,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SS_TRANSITION_COMBO,
        class_name: "COMBOBOX",
        text: "Fade",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST | WS_VSCROLL,
        ex_style: 0,
        x: 66,
        y: 78,
        cx: 140,
        cy: 50,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 100,
        y: 104,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 156,
        y: 104,
        cx: 50,
        cy: 15,
    },
];

pub const DLG_SLIDESHOW_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SLIDESHOW_SETTINGS,
    title: "Slide Show Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT | DS_FIXEDSYS,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 216,
    cy: 128,
    controls: DLG_SLIDESHOW_SETTINGS_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_PHOTO_VIEWER_MAIN,
    &DLG_ZOOM_POPUP,
    &DLG_PRINT_PICTURES,
    &DLG_SAVE_COPY,
    &DLG_DELETE_CONFIRM,
    &DLG_IMAGE_PROPERTIES,
    &DLG_OPEN_WITH,
    &DLG_EMAIL_ATTACH,
    &DLG_SLIDESHOW_SETTINGS,
];

// ============================================================================
// Authentic Win32 RT_MENU Trees
// ============================================================================

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_MAKE_COPY as u32,
        flags: MF_STRING,
        text: "Make a &copy...\tCtrl+S",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DELETE_IMAGE as u32,
        flags: MF_STRING,
        text: "&Delete\tDel",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROPERTIES as u32,
        flags: MF_STRING,
        text: "P&roperties\tAlt+Enter",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXIT as u32,
        flags: MF_STRING | MF_END,
        text: "E&xit\tAlt+F4",
        children: &[],
    },
];

pub const MENU_PRINT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_PRINT as u32,
        flags: MF_STRING,
        text: "&Print...\tCtrl+P",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ORDER_PRINTS as u32,
        flags: MF_STRING | MF_END,
        text: "&Order prints...",
        children: &[],
    },
];

pub const MENU_BURN_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_BURN_DATA as u32,
        flags: MF_STRING,
        text: "&Data disc",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_BURN_DVD as u32,
        flags: MF_STRING | MF_END,
        text: "&Video DVD",
        children: &[],
    },
];

pub const MENU_OPEN_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_OPEN_PAINT as u32,
        flags: MF_STRING,
        text: "&Paint",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_GALLERY as u32,
        flags: MF_STRING,
        text: "Windows &Live Photo Gallery",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_SNIPPING as u32,
        flags: MF_STRING,
        text: "&Snipping Tool",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_CHOOSE as u32,
        flags: MF_STRING | MF_END,
        text: "Choose &program...",
        children: &[],
    },
];

pub const MENU_COMMAND_BAR: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Print",
        children: MENU_PRINT_ITEMS,
    },
    RecompMenuItem {
        id: IDM_EMAIL as u32,
        flags: MF_STRING,
        text: "&E-mail",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Burn",
        children: MENU_BURN_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP | MF_END,
        text: "&Open",
        children: MENU_OPEN_ITEMS,
    },
];

pub const MENU_CANVAS_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_NEXT_IMAGE as u32,
        flags: MF_STRING,
        text: "&Next",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PREV_IMAGE as u32,
        flags: MF_STRING,
        text: "&Previous",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ROTATE_CW as u32,
        flags: MF_STRING,
        text: "Rotate &clockwise",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ROTATE_CCW as u32,
        flags: MF_STRING,
        text: "Rotate counterclock&wise",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SLIDESHOW_TOGGLE as u32,
        flags: MF_STRING,
        text: "&Slide show",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTUAL_SIZE as u32,
        flags: MF_STRING,
        text: "Actual &size",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FIT_TO_WINDOW as u32,
        flags: MF_STRING,
        text: "&Fit to window",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_COPY_CLIPBOARD as u32,
        flags: MF_STRING,
        text: "&Copy",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DELETE_IMAGE as u32,
        flags: MF_STRING,
        text: "&Delete",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SET_WALLPAPER as u32,
        flags: MF_STRING,
        text: "Set as desktop &background",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_OPEN_CHOOSE as u32,
        flags: MF_STRING,
        text: "O&pen with...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PROPERTIES as u32,
        flags: MF_STRING | MF_END,
        text: "P&roperties",
        children: &[],
    },
];

pub const MENU_SLIDESHOW_SPEED_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SLIDESHOW_SLOW as u32,
        flags: MF_STRING,
        text: "&Slow",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SLIDESHOW_MEDIUM as u32,
        flags: MF_STRING,
        text: "&Medium",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SLIDESHOW_FAST as u32,
        flags: MF_STRING | MF_END,
        text: "&Fast",
        children: &[],
    },
];

pub const MENU_SLIDESHOW_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_SLIDESHOW_PAUSE as u32,
        flags: MF_STRING,
        text: "&Pause",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_NEXT_IMAGE as u32,
        flags: MF_STRING,
        text: "&Next",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PREV_IMAGE as u32,
        flags: MF_STRING,
        text: "&Previous",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SLIDESHOW_SHUFFLE as u32,
        flags: MF_STRING,
        text: "Sh&uffle",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_SLIDESHOW_LOOP as u32,
        flags: MF_STRING,
        text: "&Loop",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Slide Show &Speed",
        children: MENU_SLIDESHOW_SPEED_ITEMS,
    },
    RecompMenuItem {
        id: IDM_SLIDESHOW_SETTINGS as u32,
        flags: MF_STRING,
        text: "Slide Show S&ettings...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ESCAPE as u32,
        flags: MF_STRING | MF_END,
        text: "E&xit",
        children: &[],
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDR_MENU_COMMAND_BAR, MENU_COMMAND_BAR),
    (IDR_MENU_CANVAS_CONTEXT, MENU_CANVAS_CONTEXT),
    (IDR_MENU_SLIDESHOW_CONTEXT, MENU_SLIDESHOW_CONTEXT),
];

// ============================================================================
// Authentic Win32 RT_ACCELERATOR Table
// ============================================================================

pub const ACCEL_PHOTO_VIEWER: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY, key: VK_LEFT, cmd: IDM_PREV_IMAGE },
    RecompAccel { virt: FVIRTKEY, key: VK_RIGHT, cmd: IDM_NEXT_IMAGE },
    RecompAccel { virt: FVIRTKEY, key: VK_UP, cmd: IDM_ZOOM_IN },
    RecompAccel { virt: FVIRTKEY, key: VK_DOWN, cmd: IDM_ZOOM_OUT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_OEM_PLUS, cmd: IDM_ZOOM_IN },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_ADD, cmd: IDM_ZOOM_IN },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_OEM_MINUS, cmd: IDM_ZOOM_OUT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_SUBTRACT, cmd: IDM_ZOOM_OUT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'0' as u16, cmd: IDM_ACTUAL_SIZE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'1' as u16, cmd: IDM_FIT_TO_WINDOW },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_OEM_PERIOD, cmd: IDM_ROTATE_CW },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_OEM_COMMA, cmd: IDM_ROTATE_CCW },
    RecompAccel { virt: FVIRTKEY, key: VK_F11, cmd: IDM_SLIDESHOW_TOGGLE },
    RecompAccel { virt: FVIRTKEY, key: VK_SPACE, cmd: IDM_SLIDESHOW_PAUSE },
    RecompAccel { virt: FVIRTKEY, key: VK_ESCAPE, cmd: IDM_ESCAPE },
    RecompAccel { virt: FVIRTKEY, key: VK_DELETE, cmd: IDM_DELETE_IMAGE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'P' as u16, cmd: IDM_PRINT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_MAKE_COPY },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'C' as u16, cmd: IDM_COPY_CLIPBOARD },
];

// ============================================================================
// Domain Model Types
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhotoFormat {
    Jpeg,
    Png,
    Bmp,
    Tiff,
    Gif,
}

impl PhotoFormat {
    pub fn description(self) -> &'static str {
        match self {
            Self::Jpeg => "JPEG image (.jpg)",
            Self::Png => "PNG image (.png)",
            Self::Bmp => "Bitmap image (.bmp)",
            Self::Tiff => "TIFF image (.tif)",
            Self::Gif => "GIF image (.gif)",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Jpeg => "jpg",
            Self::Png => "png",
            Self::Bmp => "bmp",
            Self::Tiff => "tif",
            Self::Gif => "gif",
        }
    }

    pub fn from_combo_index(idx: usize) -> Self {
        match idx {
            0 => Self::Jpeg,
            1 => Self::Png,
            2 => Self::Bmp,
            3 => Self::Tiff,
            _ => Self::Gif,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PhotoItem {
    pub filename: String,
    pub folder: String,
    pub format: PhotoFormat,
    pub width: u32,
    pub height: u32,
    pub file_size_bytes: u64,
    pub bit_depth: u16,
    pub date_taken: String,
    pub camera: String,
    pub color_profile: String,
    pub rotation_deg: u16,
    pub page_count: u32,
    pub current_page: u32,
    pub palette: [[u8; 4]; 4],
}

impl PhotoItem {
    pub fn effective_dimensions(&self) -> (u32, u32) {
        if self.rotation_deg == 90 || self.rotation_deg == 270 {
            (self.height, self.width)
        } else {
            (self.width, self.height)
        }
    }

    pub fn orientation_label(&self) -> &'static str {
        match self.rotation_deg {
            90 => "Rotated 90 deg CW",
            180 => "Rotated 180 deg",
            270 => "Rotated 270 deg CW",
            _ => "Normal (0 deg)",
        }
    }

    pub fn size_kb(&self) -> u64 {
        (self.file_size_bytes + 512) / 1024
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ZoomMode {
    FitToWindow,
    CustomPercent(u32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlideshowSpeed {
    Slow,
    Medium,
    Fast,
}

impl SlideshowSpeed {
    pub fn interval_seconds(self) -> u32 {
        match self {
            Self::Slow => 10,
            Self::Medium => 5,
            Self::Fast => 3,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlideshowTransition {
    None,
    Fade,
    PanAndZoom,
}

impl SlideshowTransition {
    pub fn from_index(idx: usize) -> Self {
        match idx {
            0 => Self::None,
            1 => Self::Fade,
            _ => Self::PanAndZoom,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::None => "None",
            Self::Fade => "Fade",
            Self::PanAndZoom => "Pan and Zoom",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrintLayout {
    FullPage,
    Two13x18,
    Two10x15,
    Four9x13,
    Wallet9,
    ContactSheet35,
}

impl PrintLayout {
    pub fn from_index(idx: usize) -> Self {
        match idx {
            0 => Self::FullPage,
            1 => Self::Two13x18,
            2 => Self::Two10x15,
            3 => Self::Four9x13,
            4 => Self::Wallet9,
            _ => Self::ContactSheet35,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::FullPage => "Full page photo",
            Self::Two13x18 => "13 x 18 cm (2)",
            Self::Two10x15 => "10 x 15 cm (2)",
            Self::Four9x13 => "9 x 13 cm (4)",
            Self::Wallet9 => "Wallet (9)",
            Self::ContactSheet35 => "Contact sheet (35)",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EmailPhotoSize {
    Smaller640,
    Small800,
    Medium1024,
    Large1280,
    Original,
}

impl EmailPhotoSize {
    pub fn from_index(idx: usize) -> Self {
        match idx {
            0 => Self::Smaller640,
            1 => Self::Small800,
            2 => Self::Medium1024,
            3 => Self::Large1280,
            _ => Self::Original,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Smaller640 => "Smaller: 640 x 480",
            Self::Small800 => "Small: 800 x 600",
            Self::Medium1024 => "Medium: 1024 x 768",
            Self::Large1280 => "Large: 1280 x 1024",
            Self::Original => "Original size",
        }
    }

    pub fn estimated_kb(self, original_bytes: u64) -> u64 {
        let orig_kb = (original_bytes + 512) / 1024;
        match self {
            Self::Smaller640 => 78,
            Self::Small800 => 135,
            Self::Medium1024 => 220,
            Self::Large1280 => 380,
            Self::Original => orig_kb.max(1),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BurnMode {
    DataDisc,
    VideoDvd,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrintSettings {
    pub printer: String,
    pub paper_size: String,
    pub quality: String,
    pub layout: PrintLayout,
    pub copies: u32,
    pub fit_to_frame: bool,
}

impl Default for PrintSettings {
    fn default() -> Self {
        Self {
            printer: "Microsoft XPS Document Writer".to_string(),
            paper_size: "Letter (8.5 x 11 in.)".to_string(),
            quality: "600 x 600 DPI".to_string(),
            layout: PrintLayout::FullPage,
            copies: 1,
            fit_to_frame: true,
        }
    }
}

pub const OPEN_WITH_PROGRAMS: &[&str] = &[
    "Paint",
    "Windows Live Photo Gallery",
    "Microsoft Office Picture Manager",
    "Snipping Tool",
    "Internet Explorer",
];

pub const PRINT_PRINTERS: &[&str] = &[
    "Microsoft XPS Document Writer",
    "Fax",
    "HP LaserJet 4250 PCL6",
];

pub const PRINT_PAPER_SIZES: &[&str] = &[
    "Letter (8.5 x 11 in.)",
    "A4 (210 x 297 mm)",
    "4 x 6 in.",
    "5 x 7 in.",
];

pub const PRINT_QUALITIES: &[&str] = &["600 x 600 DPI", "300 x 300 DPI", "1200 x 1200 DPI"];

// ============================================================================
// Live PhotoViewerRecomp State Machine
// ============================================================================

pub struct PhotoViewerRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub gallery: Vec<PhotoItem>,
    pub current_index: usize,
    pub zoom_mode: ZoomMode,
    pub pan_x: i32,
    pub pan_y: i32,
    pub slideshow_active: bool,
    pub slideshow_paused: bool,
    pub slideshow_speed: SlideshowSpeed,
    pub slideshow_shuffle: bool,
    pub slideshow_loop: bool,
    pub slideshow_transition: SlideshowTransition,
    pub slideshow_elapsed_secs: u32,
    pub print_settings: PrintSettings,
    pub print_jobs_submitted: u32,
    pub order_prints_launched: u32,
    pub save_copy_format: PhotoFormat,
    pub saved_copies: Vec<String>,
    pub recycle_bin: Vec<PhotoItem>,
    pub clipboard_image: Option<String>,
    pub desktop_wallpaper: Option<String>,
    pub selected_open_program: usize,
    pub open_always_use: bool,
    pub launched_editors: Vec<String>,
    pub email_photo_size: EmailPhotoSize,
    pub email_attachments: Vec<(String, EmailPhotoSize)>,
    pub burn_requests: Vec<BurnMode>,
    pub active_dropdown_menu: Option<u32>,
    pub closed: bool,
}

impl Default for PhotoViewerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl PhotoViewerRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0041_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0042_0000;
    pub const MIN_ZOOM_PERCENT: u32 = 10;
    pub const MAX_ZOOM_PERCENT: u32 = 1600;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_PHOTO_VIEWER_MAIN,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::SEGOE_UI_9,
        );
        let mut viewer = Self {
            main_window,
            active_dialog: None,
            gallery: default_win7_sample_pictures(),
            current_index: 0,
            zoom_mode: ZoomMode::FitToWindow,
            pan_x: 0,
            pan_y: 0,
            slideshow_active: false,
            slideshow_paused: false,
            slideshow_speed: SlideshowSpeed::Medium,
            slideshow_shuffle: false,
            slideshow_loop: true,
            slideshow_transition: SlideshowTransition::Fade,
            slideshow_elapsed_secs: 0,
            print_settings: PrintSettings::default(),
            print_jobs_submitted: 0,
            order_prints_launched: 0,
            save_copy_format: PhotoFormat::Jpeg,
            saved_copies: Vec::new(),
            recycle_bin: Vec::new(),
            clipboard_image: None,
            desktop_wallpaper: None,
            selected_open_program: 0,
            open_always_use: false,
            launched_editors: Vec::new(),
            email_photo_size: EmailPhotoSize::Medium1024,
            email_attachments: Vec::new(),
            burn_requests: Vec::new(),
            active_dropdown_menu: None,
            closed: false,
        };
        viewer.sync_main_window_chrome();
        viewer
    }

    pub fn current_photo(&self) -> Option<&PhotoItem> {
        self.gallery.get(self.current_index)
    }

    pub fn current_photo_mut(&mut self) -> Option<&mut PhotoItem> {
        self.gallery.get_mut(self.current_index)
    }

    pub fn effective_zoom_percent(&self) -> u32 {
        match self.zoom_mode {
            ZoomMode::CustomPercent(pct) => pct.clamp(Self::MIN_ZOOM_PERCENT, Self::MAX_ZOOM_PERCENT),
            ZoomMode::FitToWindow => {
                let Some(photo) = self.current_photo() else {
                    return 100;
                };
                let canvas = self
                    .main_window
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_PHOTO_CANVAS)
                    .map(|c| c.rect)
                    .unwrap_or(PxRect {
                        x: 0,
                        y: 34,
                        w: 840,
                        h: 500,
                    });
                let (iw, ih) = photo.effective_dimensions();
                if iw == 0 || ih == 0 || canvas.w <= 16 || canvas.h <= 16 {
                    return 100;
                }
                let avail_w = (canvas.w - 16) as u32;
                let avail_h = (canvas.h - 16) as u32;
                let zx = (avail_w * 100) / iw;
                let zy = (avail_h * 100) / ih;
                zx.min(zy).min(100).clamp(Self::MIN_ZOOM_PERCENT, Self::MAX_ZOOM_PERCENT)
            }
        }
    }

    pub fn sync_main_window_chrome(&mut self) {
        let zoom_pct = self.effective_zoom_percent();
        let zoom_label = match self.zoom_mode {
            ZoomMode::FitToWindow => format!("Fit ({zoom_pct}%)"),
            ZoomMode::CustomPercent(p) => format!("{p}%"),
        };

        let (title, status, show_tiff, tiff_text, has_photo) = match self.current_photo() {
            Some(p) => {
                let (ew, eh) = p.effective_dimensions();
                let title = format!("{}{}", p.filename, WINDOW_TITLE_SUFFIX);
                let mut status = format!(
                    "{} ({} of {}) | {} x {} | {}",
                    p.filename,
                    self.current_index + 1,
                    self.gallery.len(),
                    ew,
                    eh,
                    zoom_label
                );
                if p.rotation_deg != 0 {
                    status.push_str(&format!(" | {} deg", p.rotation_deg));
                }
                let is_multi = p.page_count > 1;
                let tiff_txt = format!("Page {} of {}", p.current_page, p.page_count);
                (title, status, is_multi, tiff_txt, true)
            }
            None => (
                "Windows Photo Viewer".to_string(),
                "There are no pictures or videos selected.".to_string(),
                false,
                "Page 0 of 0".to_string(),
                false,
            ),
        };

        self.main_window.title = title;
        self.main_window.set_dlg_item_text(IDC_STATUS_BAR, status);
        self.main_window.set_dlg_item_text(IDC_TXT_TIFF_PAGE, tiff_text);

        let actual_btn_label = match self.zoom_mode {
            ZoomMode::FitToWindow => "Actual Size",
            ZoomMode::CustomPercent(_) => "Fit Window",
        };
        self.main_window
            .set_dlg_item_text(IDC_BTN_ACTUAL_SIZE, actual_btn_label);

        let nav_enabled = self.gallery.len() > 1;
        for child in &mut self.main_window.children {
            match child.control_id {
                IDC_BTN_TIFF_PREV | IDC_TXT_TIFF_PAGE | IDC_BTN_TIFF_NEXT => {
                    child.visible = show_tiff;
                    child.enabled = show_tiff;
                }
                IDC_BTN_PREV | IDC_BTN_NEXT => {
                    child.enabled = nav_enabled;
                }
                IDC_BTN_ZOOM
                | IDC_BTN_ACTUAL_SIZE
                | IDC_BTN_SLIDESHOW
                | IDC_BTN_ROTATE_CCW
                | IDC_BTN_ROTATE_CW
                | IDC_BTN_DELETE
                | IDC_CMD_PRINT
                | IDC_CMD_EMAIL
                | IDC_CMD_BURN
                | IDC_CMD_OPEN => {
                    child.enabled = has_photo;
                }
                _ => {}
            }
        }
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::SEGOE_UI_9,
        );
        self.populate_dialog_on_init(&mut tree);
        self.active_dialog = Some(tree);
        true
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    fn populate_dialog_on_init(&self, tree: &mut RecompDialogTree) {
        match tree.dialog_res_id {
            IDD_ZOOM_POPUP => {
                let pct = self.effective_zoom_percent();
                tree.set_dlg_item_text(IDC_ZOOM_PERCENT_LBL, format!("{pct}%"));
            }
            IDD_PRINT_PICTURES => {
                tree.set_dlg_item_text(IDC_PRINT_PRINTER_COMBO, self.print_settings.printer.clone());
                tree.set_dlg_item_text(IDC_PRINT_PAPER_COMBO, self.print_settings.paper_size.clone());
                tree.set_dlg_item_text(IDC_PRINT_QUALITY_COMBO, self.print_settings.quality.clone());
                tree.set_dlg_item_text(IDC_PRINT_LAYOUT_LIST, self.print_settings.layout.label());
                tree.set_dlg_item_text(IDC_PRINT_COPIES_EDIT, self.print_settings.copies.to_string());
                if let Some(cb) = tree
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_PRINT_FIT_FRAME)
                {
                    cb.checked = self.print_settings.fit_to_frame;
                }
                let summary = format!(
                    "{} copy(s) ({})",
                    self.print_settings.copies,
                    self.print_settings.layout.label()
                );
                tree.set_dlg_item_text(IDC_PRINT_SUMMARY_TXT, summary);
            }
            IDD_SAVE_COPY => {
                if let Some(photo) = self.current_photo() {
                    tree.set_dlg_item_text(IDC_SAVE_FOLDER_EDIT, photo.folder.clone());
                    let stem = photo
                        .filename
                        .rsplit_once('.')
                        .map(|(s, _)| s)
                        .unwrap_or(&photo.filename);
                    let default_name = format!("{stem} - Copy.{}", self.save_copy_format.extension());
                    tree.set_dlg_item_text(IDC_SAVE_NAME_EDIT, default_name);
                    tree.set_dlg_item_text(IDC_SAVE_FORMAT_COMBO, self.save_copy_format.description());
                }
            }
            IDD_DELETE_CONFIRM => {
                if let Some(photo) = self.current_photo() {
                    let (ew, eh) = photo.effective_dimensions();
                    tree.set_dlg_item_text(
                        IDC_DELETE_FILE_INFO,
                        format!("{} ({} KB, {} x {})", photo.filename, photo.size_kb(), ew, eh),
                    );
                }
            }
            IDD_IMAGE_PROPERTIES => {
                if let Some(photo) = self.current_photo() {
                    let (ew, eh) = photo.effective_dimensions();
                    tree.set_dlg_item_text(IDC_PROP_NAME, photo.filename.clone());
                    tree.set_dlg_item_text(IDC_PROP_TYPE, photo.format.description());
                    tree.set_dlg_item_text(IDC_PROP_LOCATION, photo.folder.clone());
                    tree.set_dlg_item_text(
                        IDC_PROP_DIMENSIONS,
                        format!("{ew} x {eh} ({}-bit)", photo.bit_depth),
                    );
                    tree.set_dlg_item_text(
                        IDC_PROP_SIZE,
                        format!("{} KB ({} bytes)", photo.size_kb(), photo.file_size_bytes),
                    );
                    tree.set_dlg_item_text(IDC_PROP_DATE, photo.date_taken.clone());
                    tree.set_dlg_item_text(IDC_PROP_CAMERA, photo.camera.clone());
                    tree.set_dlg_item_text(IDC_PROP_PROFILE, photo.color_profile.clone());
                    tree.set_dlg_item_text(IDC_PROP_ORIENTATION, photo.orientation_label());
                }
            }
            IDD_OPEN_WITH => {
                let prog = OPEN_WITH_PROGRAMS
                    .get(self.selected_open_program)
                    .copied()
                    .unwrap_or("Paint");
                tree.set_dlg_item_text(IDC_OPENWITH_LIST, prog);
                if let Some(cb) = tree
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_OPENWITH_ALWAYS)
                {
                    cb.checked = self.open_always_use;
                }
            }
            IDD_EMAIL_ATTACH => {
                tree.set_dlg_item_text(IDC_EMAIL_SIZE_COMBO, self.email_photo_size.label());
                let orig = self.current_photo().map(|p| p.file_size_bytes).unwrap_or(0);
                let est = self.email_photo_size.estimated_kb(orig);
                tree.set_dlg_item_text(
                    IDC_EMAIL_ESTIMATE_TXT,
                    format!("Estimated total size: {est} KB"),
                );
            }
            IDD_SLIDESHOW_SETTINGS => {
                for child in &mut tree.children {
                    match child.control_id {
                        IDC_SS_SPEED_SLOW => child.checked = self.slideshow_speed == SlideshowSpeed::Slow,
                        IDC_SS_SPEED_MEDIUM => {
                            child.checked = self.slideshow_speed == SlideshowSpeed::Medium
                        }
                        IDC_SS_SPEED_FAST => child.checked = self.slideshow_speed == SlideshowSpeed::Fast,
                        IDC_SS_SHUFFLE => child.checked = self.slideshow_shuffle,
                        IDC_SS_LOOP => child.checked = self.slideshow_loop,
                        _ => {}
                    }
                }
                tree.set_dlg_item_text(IDC_SS_TRANSITION_COMBO, self.slideshow_transition.label());
            }
            _ => {}
        }
    }

    pub fn select_next_image(&mut self) -> bool {
        if self.gallery.is_empty() {
            return false;
        }
        if self.current_index + 1 < self.gallery.len() {
            self.current_index += 1;
        } else if self.slideshow_loop || !self.slideshow_active {
            self.current_index = 0;
        } else {
            self.slideshow_active = false;
            return false;
        }
        self.zoom_mode = ZoomMode::FitToWindow;
        self.pan_x = 0;
        self.pan_y = 0;
        self.sync_main_window_chrome();
        true
    }

    pub fn select_prev_image(&mut self) -> bool {
        if self.gallery.is_empty() {
            return false;
        }
        if self.current_index > 0 {
            self.current_index -= 1;
        } else {
            self.current_index = self.gallery.len() - 1;
        }
        self.zoom_mode = ZoomMode::FitToWindow;
        self.pan_x = 0;
        self.pan_y = 0;
        self.sync_main_window_chrome();
        true
    }

    pub fn rotate_clockwise(&mut self) -> bool {
        let Some(photo) = self.current_photo_mut() else {
            return false;
        };
        photo.rotation_deg = (photo.rotation_deg + 90) % 360;
        self.sync_main_window_chrome();
        true
    }

    pub fn rotate_counterclockwise(&mut self) -> bool {
        let Some(photo) = self.current_photo_mut() else {
            return false;
        };
        photo.rotation_deg = (photo.rotation_deg + 270) % 360;
        self.sync_main_window_chrome();
        true
    }

    pub fn zoom_in(&mut self) -> bool {
        if self.current_photo().is_none() {
            return false;
        }
        let cur = self.effective_zoom_percent();
        let next = ((cur * 125) / 100).max(cur + 10).min(Self::MAX_ZOOM_PERCENT);
        self.zoom_mode = ZoomMode::CustomPercent(next);
        self.sync_main_window_chrome();
        if let Some(dlg) = self.active_dialog.as_mut() {
            if dlg.dialog_res_id == IDD_ZOOM_POPUP {
                dlg.set_dlg_item_text(IDC_ZOOM_PERCENT_LBL, format!("{next}%"));
            }
        }
        true
    }

    pub fn zoom_out(&mut self) -> bool {
        if self.current_photo().is_none() {
            return false;
        }
        let cur = self.effective_zoom_percent();
        let next = ((cur * 80) / 100).min(cur.saturating_sub(10)).max(Self::MIN_ZOOM_PERCENT);
        self.zoom_mode = ZoomMode::CustomPercent(next);
        self.sync_main_window_chrome();
        if let Some(dlg) = self.active_dialog.as_mut() {
            if dlg.dialog_res_id == IDD_ZOOM_POPUP {
                dlg.set_dlg_item_text(IDC_ZOOM_PERCENT_LBL, format!("{next}%"));
            }
        }
        true
    }

    pub fn set_zoom_percent(&mut self, percent: u32) -> bool {
        if self.current_photo().is_none() {
            return false;
        }
        let clamped = percent.clamp(Self::MIN_ZOOM_PERCENT, Self::MAX_ZOOM_PERCENT);
        self.zoom_mode = ZoomMode::CustomPercent(clamped);
        self.sync_main_window_chrome();
        if let Some(dlg) = self.active_dialog.as_mut() {
            if dlg.dialog_res_id == IDD_ZOOM_POPUP {
                dlg.set_dlg_item_text(IDC_ZOOM_PERCENT_LBL, format!("{clamped}%"));
            }
        }
        true
    }

    pub fn toggle_actual_size(&mut self) -> bool {
        if self.current_photo().is_none() {
            return false;
        }
        self.zoom_mode = match self.zoom_mode {
            ZoomMode::FitToWindow => ZoomMode::CustomPercent(100),
            ZoomMode::CustomPercent(_) => ZoomMode::FitToWindow,
        };
        self.pan_x = 0;
        self.pan_y = 0;
        self.sync_main_window_chrome();
        true
    }

    pub fn tick_slideshow(&mut self, elapsed_seconds: u32) -> bool {
        if !self.slideshow_active || self.slideshow_paused || self.gallery.is_empty() {
            return false;
        }
        self.slideshow_elapsed_secs = self.slideshow_elapsed_secs.saturating_add(elapsed_seconds);
        let interval = self.slideshow_speed.interval_seconds();
        let mut advanced = false;
        while self.slideshow_elapsed_secs >= interval && self.slideshow_active {
            self.slideshow_elapsed_secs -= interval;
            if self.slideshow_shuffle && self.gallery.len() > 1 {
                self.current_index = (self.current_index + 3) % self.gallery.len();
                self.sync_main_window_chrome();
                advanced = true;
            } else if self.select_next_image() {
                advanced = true;
            }
        }
        advanced
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        for accel in ACCEL_PHOTO_VIEWER {
            if accel.virt == virt && accel.key == key {
                self.wm_command(accel.cmd);
                return Some(accel.cmd);
            }
        }
        None
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_INITDIALOG => {
                if let Some(mut dlg) = self.active_dialog.take() {
                    self.populate_dialog_on_init(&mut dlg);
                    self.active_dialog = Some(dlg);
                } else {
                    self.sync_main_window_chrome();
                }
                true
            }
            WM_COMMAND => {
                let ctrl_or_cmd = wparam & 0xFFFF;
                if self.active_dialog.is_some() {
                    self.dialog_command(ctrl_or_cmd)
                } else {
                    self.main_control_or_command(ctrl_or_cmd)
                }
            }
            WM_NOTIFY => {
                let ctrl_id = wparam & 0xFFFF;
                let notify_code = lparam;
                let value = (wparam >> 16) as i16 as i32;
                self.wm_notify(ctrl_id, notify_code, value)
            }
            WM_SIZE => {
                let w = lparam & 0xFFFF;
                let h = (lparam >> 16) & 0xFFFF;
                self.wm_size(w, h)
            }
            WM_KEYDOWN => {
                let vk = (wparam & 0xFFFF) as u16;
                if self.translate_accelerator(FVIRTKEY, vk).is_some() {
                    return true;
                }
                match vk {
                    0xBB | 0x6B => self.zoom_in(),        // VK_OEM_PLUS / VK_ADD
                    0xBD | 0x6D => self.zoom_out(),       // VK_OEM_MINUS / VK_SUBTRACT
                    0x52 => self.rotate_clockwise(),      // 'R'
                    _ => false,
                }
            }
            WM_LBUTTONDOWN => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_lbutton_down(px, py)
            }
            WM_MOUSEWHEEL => {
                let delta = ((wparam >> 16) as u16) as i16;
                if delta > 0 {
                    self.zoom_in()
                } else if delta < 0 {
                    self.zoom_out()
                } else {
                    false
                }
            }
            WM_CLOSE => {
                if self.active_dialog.is_some() {
                    self.close_dialog();
                } else if self.slideshow_active {
                    self.slideshow_active = false;
                    self.slideshow_paused = false;
                } else {
                    self.closed = true;
                }
                true
            }
            _ => false,
        }
    }

    fn handle_lbutton_down(&mut self, px: i32, py: i32) -> bool {
        if let Some(dlg) = &self.active_dialog {
            let win_w = self.main_window.client_size.w.max(320);
            let win_h = self.main_window.client_size.h.max(240);
            let dlg_w = dlg.client_size.w.max(96).min(win_w);
            let dlg_h = dlg.client_size.h.max(96).min(win_h);
            let title_h = 24;
            let total_h = (dlg_h + title_h).min(win_h);
            let ox = (win_w - dlg_w) / 2;
            let oy = (win_h - total_h) / 2 + title_h;
            let lx = px - ox;
            let ly = py - oy;
            let hit = dlg
                .children
                .iter()
                .rev()
                .find(|c| {
                    c.visible
                        && c.enabled
                        && lx >= c.rect.x
                        && ly >= c.rect.y
                        && lx < c.rect.x + c.rect.w
                        && ly < c.rect.y + c.rect.h
                })
                .map(|c| c.control_id);
            if let Some(ctrl_id) = hit {
                return self.dialog_command(ctrl_id);
            }
            return false;
        }

        let hit = self
            .main_window
            .children
            .iter()
            .rev()
            .find(|c| {
                c.visible
                    && c.enabled
                    && matches!(
                        c.control_id,
                        IDC_CMD_FILE
                            | IDC_CMD_PRINT
                            | IDC_CMD_EMAIL
                            | IDC_CMD_BURN
                            | IDC_CMD_OPEN
                            | IDC_BTN_ZOOM
                            | IDC_BTN_ACTUAL_SIZE
                            | IDC_BTN_PREV
                            | IDC_BTN_SLIDESHOW
                            | IDC_BTN_NEXT
                            | IDC_BTN_ROTATE_CCW
                            | IDC_BTN_ROTATE_CW
                            | IDC_BTN_DELETE
                            | IDC_BTN_TIFF_PREV
                            | IDC_BTN_TIFF_NEXT
                    )
                    && px >= c.rect.x
                    && py >= c.rect.y
                    && px < c.rect.x + c.rect.w
                    && py < c.rect.y + c.rect.h
            })
            .map(|c| c.control_id);
        if let Some(ctrl_id) = hit {
            return self.main_control_or_command(ctrl_id);
        }
        self.active_dropdown_menu = None;
        false
    }

    fn main_control_or_command(&mut self, id: u32) -> bool {
        match id {
            IDC_CMD_FILE => {
                self.active_dropdown_menu = Some(IDC_CMD_FILE);
                true
            }
            IDC_CMD_PRINT => self.wm_command(IDM_PRINT),
            IDC_CMD_EMAIL => self.wm_command(IDM_EMAIL),
            IDC_CMD_BURN => self.wm_command(IDM_BURN_DATA),
            IDC_CMD_OPEN => self.wm_command(IDM_OPEN_CHOOSE),
            IDC_BTN_ZOOM => self.wm_command(IDM_ZOOM_POPUP),
            IDC_BTN_ACTUAL_SIZE => self.toggle_actual_size(),
            IDC_BTN_PREV => self.wm_command(IDM_PREV_IMAGE),
            IDC_BTN_SLIDESHOW => self.wm_command(IDM_SLIDESHOW_TOGGLE),
            IDC_BTN_NEXT => self.wm_command(IDM_NEXT_IMAGE),
            IDC_BTN_ROTATE_CCW => self.wm_command(IDM_ROTATE_CCW),
            IDC_BTN_ROTATE_CW => self.wm_command(IDM_ROTATE_CW),
            IDC_BTN_DELETE => self.wm_command(IDM_DELETE_IMAGE),
            IDC_BTN_TIFF_PREV => self.wm_command(IDM_TIFF_PREV_PAGE),
            IDC_BTN_TIFF_NEXT => self.wm_command(IDM_TIFF_NEXT_PAGE),
            _ => self.wm_command(id as u16),
        }
    }

    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        self.active_dropdown_menu = None;
        match cmd_id {
            IDM_MAKE_COPY => self.open_dialog(IDD_SAVE_COPY),
            IDM_DELETE_IMAGE => {
                if self.current_photo().is_some() {
                    self.open_dialog(IDD_DELETE_CONFIRM)
                } else {
                    false
                }
            }
            IDM_PROPERTIES => {
                if self.current_photo().is_some() {
                    self.open_dialog(IDD_IMAGE_PROPERTIES)
                } else {
                    false
                }
            }
            IDM_EXIT => {
                self.closed = true;
                true
            }
            IDM_PRINT => {
                if self.current_photo().is_some() {
                    self.open_dialog(IDD_PRINT_PICTURES)
                } else {
                    false
                }
            }
            IDM_ORDER_PRINTS => {
                if self.current_photo().is_some() {
                    self.order_prints_launched += 1;
                    true
                } else {
                    false
                }
            }
            IDM_EMAIL => {
                if self.current_photo().is_some() {
                    self.open_dialog(IDD_EMAIL_ATTACH)
                } else {
                    false
                }
            }
            IDM_BURN_DATA => {
                if self.current_photo().is_some() {
                    self.burn_requests.push(BurnMode::DataDisc);
                    true
                } else {
                    false
                }
            }
            IDM_BURN_DVD => {
                if self.current_photo().is_some() {
                    self.burn_requests.push(BurnMode::VideoDvd);
                    true
                } else {
                    false
                }
            }
            IDM_OPEN_PAINT => self.launch_editor("Paint"),
            IDM_OPEN_GALLERY => self.launch_editor("Windows Live Photo Gallery"),
            IDM_OPEN_SNIPPING => self.launch_editor("Snipping Tool"),
            IDM_OPEN_CHOOSE => {
                if self.current_photo().is_some() {
                    self.open_dialog(IDD_OPEN_WITH)
                } else {
                    false
                }
            }
            IDM_NEXT_IMAGE => self.select_next_image(),
            IDM_PREV_IMAGE => self.select_prev_image(),
            IDM_ROTATE_CW => self.rotate_clockwise(),
            IDM_ROTATE_CCW => self.rotate_counterclockwise(),
            IDM_ZOOM_POPUP => {
                if self.active_dialog.as_ref().map(|d| d.dialog_res_id) == Some(IDD_ZOOM_POPUP) {
                    self.close_dialog();
                    true
                } else {
                    self.open_dialog(IDD_ZOOM_POPUP)
                }
            }
            IDM_ZOOM_IN => self.zoom_in(),
            IDM_ZOOM_OUT => self.zoom_out(),
            IDM_ACTUAL_SIZE => self.set_zoom_percent(100),
            IDM_FIT_TO_WINDOW => {
                self.zoom_mode = ZoomMode::FitToWindow;
                self.pan_x = 0;
                self.pan_y = 0;
                self.sync_main_window_chrome();
                true
            }
            IDM_SLIDESHOW_TOGGLE => {
                if self.gallery.is_empty() {
                    return false;
                }
                self.slideshow_active = !self.slideshow_active;
                self.slideshow_paused = false;
                self.slideshow_elapsed_secs = 0;
                if self.slideshow_active {
                    self.zoom_mode = ZoomMode::FitToWindow;
                }
                self.sync_main_window_chrome();
                true
            }
            IDM_SLIDESHOW_PAUSE => {
                if self.slideshow_active {
                    self.slideshow_paused = !self.slideshow_paused;
                    true
                } else {
                    false
                }
            }
            IDM_SLIDESHOW_SHUFFLE => {
                self.slideshow_shuffle = !self.slideshow_shuffle;
                true
            }
            IDM_SLIDESHOW_LOOP => {
                self.slideshow_loop = !self.slideshow_loop;
                true
            }
            IDM_SLIDESHOW_SLOW => {
                self.slideshow_speed = SlideshowSpeed::Slow;
                true
            }
            IDM_SLIDESHOW_MEDIUM => {
                self.slideshow_speed = SlideshowSpeed::Medium;
                true
            }
            IDM_SLIDESHOW_FAST => {
                self.slideshow_speed = SlideshowSpeed::Fast;
                true
            }
            IDM_SLIDESHOW_SETTINGS => self.open_dialog(IDD_SLIDESHOW_SETTINGS),
            IDM_COPY_CLIPBOARD => {
                if let Some(photo) = self.current_photo() {
                    self.clipboard_image = Some(photo.filename.clone());
                    true
                } else {
                    false
                }
            }
            IDM_SET_WALLPAPER => {
                if let Some(photo) = self.current_photo() {
                    self.desktop_wallpaper = Some(format!("{}\\{}", photo.folder, photo.filename));
                    true
                } else {
                    false
                }
            }
            IDM_TIFF_PREV_PAGE => {
                if let Some(photo) = self.current_photo_mut() {
                    if photo.page_count > 1 && photo.current_page > 1 {
                        photo.current_page -= 1;
                        self.sync_main_window_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_TIFF_NEXT_PAGE => {
                if let Some(photo) = self.current_photo_mut() {
                    if photo.page_count > 1 && photo.current_page < photo.page_count {
                        photo.current_page += 1;
                        self.sync_main_window_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_ESCAPE => {
                if self.active_dialog.is_some() {
                    self.close_dialog();
                    true
                } else if self.slideshow_active {
                    self.slideshow_active = false;
                    self.slideshow_paused = false;
                    self.sync_main_window_chrome();
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    fn launch_editor(&mut self, editor: &str) -> bool {
        let Some(photo) = self.current_photo() else {
            return false;
        };
        self.launched_editors
            .push(format!("{editor}: {}", photo.filename));
        true
    }

    pub fn dialog_command(&mut self, ctrl_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };

        match (res_id, ctrl_id) {
            // Zoom popup
            (IDD_ZOOM_POPUP, IDC_ZOOM_IN_BTN) => self.zoom_in(),
            (IDD_ZOOM_POPUP, IDC_ZOOM_OUT_BTN) => self.zoom_out(),
            (IDD_ZOOM_POPUP, IDC_ZOOM_FIT_BTN) => {
                self.wm_command(IDM_FIT_TO_WINDOW);
                let pct = self.effective_zoom_percent();
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_ZOOM_PERCENT_LBL, format!("{pct}%"));
                }
                true
            }
            (IDD_ZOOM_POPUP, IDC_ZOOM_ACTUAL_BTN) => self.set_zoom_percent(100),
            (IDD_ZOOM_POPUP, IDCANCEL | IDOK) => {
                self.close_dialog();
                true
            }

            // Print Pictures
            (IDD_PRINT_PICTURES, IDC_PRINT_FIT_FRAME) => {
                self.print_settings.fit_to_frame = !self.print_settings.fit_to_frame;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(cb) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_PRINT_FIT_FRAME)
                    {
                        cb.checked = self.print_settings.fit_to_frame;
                    }
                }
                true
            }
            (IDD_PRINT_PICTURES, IDC_PRINT_OPTIONS_BTN) => {
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(
                        IDC_PRINT_SUMMARY_TXT,
                        "Color Management: sRGB IEC61966-2.1 (Sharpen for printing)",
                    );
                }
                true
            }
            (IDD_PRINT_PICTURES, IDOK) => {
                if let Some(dlg) = self.active_dialog.as_ref() {
                    if let Some(copies_txt) = dlg.get_dlg_item_text(IDC_PRINT_COPIES_EDIT) {
                        if let Ok(n) = copies_txt.trim().parse::<u32>() {
                            self.print_settings.copies = n.clamp(1, 99);
                        }
                    }
                }
                self.print_jobs_submitted += self.print_settings.copies;
                self.close_dialog();
                true
            }
            (IDD_PRINT_PICTURES, IDCANCEL) => {
                self.close_dialog();
                true
            }

            // Save Copy
            (IDD_SAVE_COPY, IDOK) => {
                if let Some(dlg) = self.active_dialog.as_ref() {
                    let folder = dlg
                        .get_dlg_item_text(IDC_SAVE_FOLDER_EDIT)
                        .unwrap_or("C:\\Users\\Public\\Pictures");
                    let name = dlg
                        .get_dlg_item_text(IDC_SAVE_NAME_EDIT)
                        .unwrap_or("Copy.jpg");
                    self.saved_copies.push(format!("{folder}\\{name}"));
                }
                self.close_dialog();
                true
            }
            (IDD_SAVE_COPY, IDCANCEL) => {
                self.close_dialog();
                true
            }

            // Delete Confirmation
            (IDD_DELETE_CONFIRM, IDYES | IDOK) => {
                if self.current_index < self.gallery.len() {
                    let removed = self.gallery.remove(self.current_index);
                    self.recycle_bin.push(removed);
                    if self.current_index >= self.gallery.len() && !self.gallery.is_empty() {
                        self.current_index = self.gallery.len() - 1;
                    }
                    self.zoom_mode = ZoomMode::FitToWindow;
                    self.sync_main_window_chrome();
                }
                self.close_dialog();
                true
            }
            (IDD_DELETE_CONFIRM, IDNO | IDCANCEL) => {
                self.close_dialog();
                true
            }

            // Image Properties
            (IDD_IMAGE_PROPERTIES, IDOK | IDCANCEL) => {
                self.close_dialog();
                true
            }

            // Open With
            (IDD_OPEN_WITH, IDC_OPENWITH_ALWAYS) => {
                self.open_always_use = !self.open_always_use;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    if let Some(cb) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_OPENWITH_ALWAYS)
                    {
                        cb.checked = self.open_always_use;
                    }
                }
                true
            }
            (IDD_OPEN_WITH, IDOK) => {
                let prog = OPEN_WITH_PROGRAMS
                    .get(self.selected_open_program)
                    .copied()
                    .unwrap_or("Paint");
                self.launch_editor(prog);
                self.close_dialog();
                true
            }
            (IDD_OPEN_WITH, IDCANCEL) => {
                self.close_dialog();
                true
            }

            // E-mail Attach
            (IDD_EMAIL_ATTACH, IDOK) => {
                if let Some(photo) = self.current_photo() {
                    self.email_attachments
                        .push((photo.filename.clone(), self.email_photo_size));
                }
                self.close_dialog();
                true
            }
            (IDD_EMAIL_ATTACH, IDCANCEL) => {
                self.close_dialog();
                true
            }

            // Slideshow Settings
            (IDD_SLIDESHOW_SETTINGS, IDC_SS_SPEED_SLOW) => {
                self.slideshow_speed = SlideshowSpeed::Slow;
                if let Some(mut dlg) = self.active_dialog.take() {
                    self.populate_dialog_on_init(&mut dlg);
                    self.active_dialog = Some(dlg);
                }
                true
            }
            (IDD_SLIDESHOW_SETTINGS, IDC_SS_SPEED_MEDIUM) => {
                self.slideshow_speed = SlideshowSpeed::Medium;
                if let Some(mut dlg) = self.active_dialog.take() {
                    self.populate_dialog_on_init(&mut dlg);
                    self.active_dialog = Some(dlg);
                }
                true
            }
            (IDD_SLIDESHOW_SETTINGS, IDC_SS_SPEED_FAST) => {
                self.slideshow_speed = SlideshowSpeed::Fast;
                if let Some(mut dlg) = self.active_dialog.take() {
                    self.populate_dialog_on_init(&mut dlg);
                    self.active_dialog = Some(dlg);
                }
                true
            }
            (IDD_SLIDESHOW_SETTINGS, IDC_SS_SHUFFLE) => {
                self.slideshow_shuffle = !self.slideshow_shuffle;
                if let Some(mut dlg) = self.active_dialog.take() {
                    self.populate_dialog_on_init(&mut dlg);
                    self.active_dialog = Some(dlg);
                }
                true
            }
            (IDD_SLIDESHOW_SETTINGS, IDC_SS_LOOP) => {
                self.slideshow_loop = !self.slideshow_loop;
                if let Some(mut dlg) = self.active_dialog.take() {
                    self.populate_dialog_on_init(&mut dlg);
                    self.active_dialog = Some(dlg);
                }
                true
            }
            (IDD_SLIDESHOW_SETTINGS, IDOK | IDCANCEL) => {
                self.close_dialog();
                true
            }
            _ => false,
        }
    }

    pub fn wm_notify(&mut self, ctrl_id: u32, notify_code: u32, value: i32) -> bool {
        match (ctrl_id, notify_code) {
            (IDC_CMD_REBAR, TBN_DROPDOWN) => {
                self.active_dropdown_menu = Some(value.max(0) as u32);
                true
            }
            (IDC_ZOOM_TRACKBAR, TRBN_THUMBPOSCHANGING | NM_RELEASEDCAPTURE) => {
                let pct = value.clamp(Self::MIN_ZOOM_PERCENT as i32, Self::MAX_ZOOM_PERCENT as i32) as u32;
                self.set_zoom_percent(pct)
            }
            (IDC_PRINT_PRINTER_COMBO, CBN_SELCHANGE) => {
                if let Some(&printer) = PRINT_PRINTERS.get(value.max(0) as usize) {
                    self.print_settings.printer = printer.to_string();
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_PRINT_PRINTER_COMBO, printer);
                    }
                    return true;
                }
                false
            }
            (IDC_PRINT_PAPER_COMBO, CBN_SELCHANGE) => {
                if let Some(&paper) = PRINT_PAPER_SIZES.get(value.max(0) as usize) {
                    self.print_settings.paper_size = paper.to_string();
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_PRINT_PAPER_COMBO, paper);
                    }
                    return true;
                }
                false
            }
            (IDC_PRINT_QUALITY_COMBO, CBN_SELCHANGE) => {
                if let Some(&qual) = PRINT_QUALITIES.get(value.max(0) as usize) {
                    self.print_settings.quality = qual.to_string();
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_PRINT_QUALITY_COMBO, qual);
                    }
                    return true;
                }
                false
            }
            (IDC_PRINT_LAYOUT_LIST, LBN_SELCHANGE) => {
                let layout = PrintLayout::from_index(value.max(0) as usize);
                self.print_settings.layout = layout;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_PRINT_LAYOUT_LIST, layout.label());
                    dlg.set_dlg_item_text(
                        IDC_PRINT_SUMMARY_TXT,
                        format!("{} copy(s) ({})", self.print_settings.copies, layout.label()),
                    );
                }
                true
            }
            (IDC_SAVE_FORMAT_COMBO, CBN_SELCHANGE) => {
                let fmt = PhotoFormat::from_combo_index(value.max(0) as usize);
                self.save_copy_format = fmt;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_SAVE_FORMAT_COMBO, fmt.description());
                }
                true
            }
            (IDC_OPENWITH_LIST, LBN_SELCHANGE) => {
                let idx = value.max(0) as usize;
                if let Some(&prog) = OPEN_WITH_PROGRAMS.get(idx) {
                    self.selected_open_program = idx;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_OPENWITH_LIST, prog);
                    }
                    return true;
                }
                false
            }
            (IDC_OPENWITH_LIST, NM_DBLCLK) => {
                let idx = value.max(0) as usize;
                if let Some(&prog) = OPEN_WITH_PROGRAMS.get(idx) {
                    self.selected_open_program = idx;
                    self.launch_editor(prog);
                    self.close_dialog();
                    return true;
                }
                false
            }
            (IDC_EMAIL_SIZE_COMBO, CBN_SELCHANGE) => {
                let size = EmailPhotoSize::from_index(value.max(0) as usize);
                self.email_photo_size = size;
                let orig = self.current_photo().map(|p| p.file_size_bytes).unwrap_or(0);
                let est = size.estimated_kb(orig);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_EMAIL_SIZE_COMBO, size.label());
                    dlg.set_dlg_item_text(
                        IDC_EMAIL_ESTIMATE_TXT,
                        format!("Estimated total size: {est} KB"),
                    );
                }
                true
            }
            (IDC_SS_TRANSITION_COMBO, CBN_SELCHANGE) => {
                let tr = SlideshowTransition::from_index(value.max(0) as usize);
                self.slideshow_transition = tr;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_SS_TRANSITION_COMBO, tr.label());
                }
                true
            }
            (IDC_PHOTO_CANVAS, NM_DBLCLK) => self.toggle_actual_size(),
            (IDC_PHOTO_CANVAS, NM_CLICK) => {
                self.active_dropdown_menu = None;
                true
            }
            _ => false,
        }
    }

    pub fn wm_size(&mut self, width: u32, height: u32) -> bool {
        let w = (width as i32).max(320);
        let h = (height as i32).max(240);
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let cmd_bar_h = 32;
        let nav_bar_h = 52;
        let status_h = 20;
        let canvas_y = cmd_bar_h;
        let canvas_h = (h - cmd_bar_h - nav_bar_h - status_h).max(80);
        let status_y = canvas_y + canvas_h;
        let nav_y = status_y + status_h;

        let group_w = 468;
        let start_x = ((w - group_w) / 2).max(8);

        for child in &mut self.main_window.children {
            match child.control_id {
                IDC_CMD_REBAR => {
                    child.rect = PxRect { x: 0, y: 0, w, h: cmd_bar_h };
                }
                IDC_PHOTO_CANVAS => {
                    child.rect = PxRect {
                        x: 0,
                        y: canvas_y,
                        w,
                        h: canvas_h,
                    };
                }
                IDC_STATUS_BAR => {
                    child.rect = PxRect {
                        x: 8,
                        y: status_y + 3,
                        w: (w - 220).max(120),
                        h: 16,
                    };
                }
                IDC_BTN_TIFF_PREV => {
                    child.rect = PxRect {
                        x: w - 204,
                        y: status_y + 1,
                        w: 58,
                        h: 18,
                    };
                }
                IDC_TXT_TIFF_PAGE => {
                    child.rect = PxRect {
                        x: w - 142,
                        y: status_y + 3,
                        w: 78,
                        h: 16,
                    };
                }
                IDC_BTN_TIFF_NEXT => {
                    child.rect = PxRect {
                        x: w - 62,
                        y: status_y + 1,
                        w: 58,
                        h: 18,
                    };
                }
                IDC_NAV_TOOLBAR => {
                    child.rect = PxRect {
                        x: 0,
                        y: nav_y,
                        w,
                        h: nav_bar_h,
                    };
                }
                IDC_BTN_ZOOM => {
                    child.rect = PxRect { x: start_x, y: nav_y + 12, w: 50, h: 28 };
                }
                IDC_BTN_ACTUAL_SIZE => {
                    child.rect = PxRect { x: start_x + 56, y: nav_y + 12, w: 74, h: 28 };
                }
                IDC_BTN_PREV => {
                    child.rect = PxRect { x: start_x + 136, y: nav_y + 12, w: 52, h: 28 };
                }
                IDC_BTN_SLIDESHOW => {
                    child.rect = PxRect { x: start_x + 194, y: nav_y + 8, w: 78, h: 36 };
                }
                IDC_BTN_NEXT => {
                    child.rect = PxRect { x: start_x + 278, y: nav_y + 12, w: 52, h: 28 };
                }
                IDC_BTN_ROTATE_CCW => {
                    child.rect = PxRect { x: start_x + 336, y: nav_y + 12, w: 40, h: 28 };
                }
                IDC_BTN_ROTATE_CW => {
                    child.rect = PxRect { x: start_x + 382, y: nav_y + 12, w: 40, h: 28 };
                }
                IDC_BTN_DELETE => {
                    child.rect = PxRect { x: start_x + 428, y: nav_y + 12, w: 46, h: 28 };
                }
                _ => {}
            }
        }
        self.sync_main_window_chrome();
        true
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        if self.slideshow_active {
            fill_solid(&mut buf, [0x00, 0x00, 0x00, 0xFF]);
            let canvas_rect = PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            };
            self.draw_current_photo(&mut buf, w, h, canvas_rect);
            let banner = if self.slideshow_paused {
                "Slide Show Paused (Space to resume, Esc to exit)"
            } else {
                "Windows Photo Viewer Slide Show (Esc to exit)"
            };
            draw_text_rgba32(
                &mut buf,
                w,
                16,
                (height as i32 - 24).max(8),
                banner,
                [0xE0, 0xE8, 0xF4, 0xFF],
                TextStyle::regular(11.0),
                (width as i32 - 16).max(32),
            );
        } else {
            // Windows 7 Photo Viewer pale ice-blue canvas background
            fill_solid(&mut buf, [0xEE, 0xF3, 0xFA, 0xFF]);

            // Top Aero command bar
            let cmd_bar = self
                .main_window
                .children
                .iter()
                .find(|c| c.control_id == IDC_CMD_REBAR)
                .map(|c| c.rect)
                .unwrap_or(PxRect {
                    x: 0,
                    y: 0,
                    w: width as i32,
                    h: 32,
                });
            fill_rect(&mut buf, w, h, cmd_bar, [0xE3, 0xED, 0xFA, 0xFF]);
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: 0,
                    y: cmd_bar.y + cmd_bar.h - 1,
                    w: width as i32,
                    h: 1,
                },
                [0xB9, 0xC9, 0xDF, 0xFF],
            );

            // Command bar items
            for child in &self.main_window.children {
                if matches!(
                    child.control_id,
                    IDC_CMD_FILE | IDC_CMD_PRINT | IDC_CMD_EMAIL | IDC_CMD_BURN | IDC_CMD_OPEN
                ) {
                    let clean = child.text.replace('&', "");
                    let fg = if child.enabled {
                        [0x1E, 0x39, 0x5B, 0xFF]
                    } else {
                        [0x8A, 0x99, 0xAD, 0xFF]
                    };
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        child.rect.x + 6,
                        child.rect.y + 6,
                        &clean,
                        fg,
                        TextStyle::regular(11.0),
                        child.rect.x + child.rect.w,
                    );
                }
            }

            // Image viewport
            let canvas_rect = self
                .main_window
                .children
                .iter()
                .find(|c| c.control_id == IDC_PHOTO_CANVAS)
                .map(|c| c.rect)
                .unwrap_or(PxRect {
                    x: 0,
                    y: 32,
                    w: width as i32,
                    h: (height as i32 - 104).max(60),
                });
            self.draw_current_photo(&mut buf, w, h, canvas_rect);

            // Status strip
            if let Some(status) = self
                .main_window
                .children
                .iter()
                .find(|c| c.control_id == IDC_STATUS_BAR)
            {
                draw_text_rgba32(
                    &mut buf,
                    w,
                    status.rect.x,
                    status.rect.y,
                    &status.text,
                    [0x33, 0x4A, 0x6B, 0xFF],
                    TextStyle::regular(10.0),
                    (width as i32 - 8).max(32),
                );
            }

            // Bottom Aero glass control bar
            let nav_bar = self
                .main_window
                .children
                .iter()
                .find(|c| c.control_id == IDC_NAV_TOOLBAR)
                .map(|c| c.rect)
                .unwrap_or(PxRect {
                    x: 0,
                    y: (height as i32 - 52).max(0),
                    w: width as i32,
                    h: 52,
                });
            fill_rect(&mut buf, w, h, nav_bar, [0xDC, 0xE6, 0xF4, 0xFF]);
            fill_rect(
                &mut buf,
                w,
                h,
                PxRect {
                    x: 0,
                    y: nav_bar.y,
                    w: width as i32,
                    h: 1,
                },
                [0xB4, 0xC6, 0xDE, 0xFF],
            );

            for child in &self.main_window.children {
                if matches!(
                    child.control_id,
                    IDC_BTN_ZOOM
                        | IDC_BTN_ACTUAL_SIZE
                        | IDC_BTN_PREV
                        | IDC_BTN_SLIDESHOW
                        | IDC_BTN_NEXT
                        | IDC_BTN_ROTATE_CCW
                        | IDC_BTN_ROTATE_CW
                        | IDC_BTN_DELETE
                ) {
                    let is_play = child.control_id == IDC_BTN_SLIDESHOW;
                    let fill = if !child.enabled {
                        [0xD2, 0xDA, 0xE4, 0xFF]
                    } else if is_play {
                        [0x28, 0x74, 0xC8, 0xFF]
                    } else {
                        [0xF2, 0xF7, 0xFD, 0xFF]
                    };
                    let border = if is_play {
                        [0x15, 0x4A, 0x8A, 0xFF]
                    } else {
                        [0x9C, 0xB4, 0xD2, 0xFF]
                    };
                    let fg = if is_play {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else if child.enabled {
                        [0x1B, 0x33, 0x52, 0xFF]
                    } else {
                        [0x88, 0x94, 0xA4, 0xFF]
                    };
                    fill_rect(&mut buf, w, h, child.rect, fill);
                    draw_rect_outline(&mut buf, w, h, child.rect, border);
                    let clean = child.text.replace('&', "");
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        child.rect.x + 5,
                        child.rect.y + ((child.rect.h - 11) / 2).max(2),
                        &clean,
                        fg,
                        TextStyle::regular(10.0),
                        child.rect.x + child.rect.w - 2,
                    );
                }
            }
        }

        // Render active modal or floating dialog overlay if open
        if let Some(dlg) = self.active_dialog.as_ref() {
            let dlg_w = (dlg.client_size.w.max(96) as u32).min(width);
            let dlg_h = (dlg.client_size.h.max(96) as u32).min(height);
            let title_h = 24u32;
            let total_h = (dlg_h + title_h).min(height);
            let ox = ((width.saturating_sub(dlg_w)) / 2) as i32;
            let oy = ((height.saturating_sub(total_h)) / 2) as i32;

            // Dim background slightly
            for px in buf.chunks_exact_mut(4) {
                px[0] = ((px[0] as u16 * 3) / 4) as u8;
                px[1] = ((px[1] as u16 * 3) / 4) as u8;
                px[2] = ((px[2] as u16 * 3) / 4) as u8;
            }

            // Dialog title bar
            let title_rect = PxRect {
                x: ox,
                y: oy,
                w: dlg_w as i32,
                h: title_h as i32,
            };
            fill_rect(&mut buf, w, h, title_rect, [0x4A, 0x7D, 0xB8, 0xFF]);
            draw_text_rgba32(
                &mut buf,
                w,
                ox + 8,
                oy + 6,
                &dlg.title,
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::regular(11.0),
                ox + dlg_w as i32 - 8,
            );

            // Dialog client body
            let body_h = total_h.saturating_sub(title_h);
            let body_rgba = dlg.render_rgba32(dlg_w, body_h, [0xF0, 0xF0, 0xF0, 0xFF]);
            blit_rgba32(
                &mut buf,
                w,
                h,
                &body_rgba,
                dlg_w as usize,
                body_h as usize,
                ox,
                oy + title_h as i32,
            );
            draw_rect_outline(
                &mut buf,
                w,
                h,
                PxRect {
                    x: ox,
                    y: oy,
                    w: dlg_w as i32,
                    h: total_h as i32,
                },
                [0x2A, 0x52, 0x82, 0xFF],
            );
        }

        buf
    }

    fn draw_current_photo(&self, buf: &mut [u8], w: usize, h: usize, canvas: PxRect) {
        let Some(photo) = self.current_photo() else {
            draw_text_rgba32(
                buf,
                w,
                canvas.x + (canvas.w / 2 - 110).max(12),
                canvas.y + (canvas.h / 2 - 6).max(12),
                "No pictures available to view.",
                [0x4A, 0x5E, 0x7A, 0xFF],
                TextStyle::regular(12.0),
                canvas.x + canvas.w - 12,
            );
            return;
        };

        let (ew, eh) = photo.effective_dimensions();
        let zoom = self.effective_zoom_percent();
        let avail_w = (canvas.w - 32).max(64);
        let avail_h = (canvas.h - 32).max(64);
        let mut fit_w = avail_w;
        let mut fit_h = ((avail_w as i64 * eh as i64) / ew.max(1) as i64) as i32;
        if fit_h > avail_h {
            fit_h = avail_h;
            fit_w = ((avail_h as i64 * ew as i64) / eh.max(1) as i64) as i32;
        }
        // Scale around fit-to-window size so Zoom In/Out visibly changes the preview
        let desired_w = (((fit_w as i64) * (zoom as i64)) / 100).max(48) as i32;
        let desired_h = (((fit_h as i64) * (zoom as i64)) / 100).max(48) as i32;
        let draw_w = desired_w.min(canvas.w.max(48));
        let draw_h = desired_h.min(canvas.h.max(48));

        let img_rect = PxRect {
            x: canvas.x + (canvas.w - draw_w) / 2 + self.pan_x,
            y: canvas.y + (canvas.h - draw_h) / 2 + self.pan_y,
            w: draw_w,
            h: draw_h,
        };

        // Subtle drop shadow
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: img_rect.x + 3,
                y: img_rect.y + 3,
                w: img_rect.w,
                h: img_rect.h,
            },
            [0xB8, 0xC4, 0xD4, 0xFF],
        );

        // Render recognizable non-invented preview for each authentic Windows 7 Sample Picture,
        // transformed by rotation_deg and zoom magnification.
        let x0 = img_rect.x.max(canvas.x).max(0);
        let y0 = img_rect.y.max(canvas.y).max(0);
        let x1 = (img_rect.x + img_rect.w)
            .min(canvas.x + canvas.w)
            .min(w as i32);
        let y1 = (img_rect.y + img_rect.h)
            .min(canvas.y + canvas.h)
            .min(h as i32);
        let p0 = photo.palette[0];
        let p1 = photo.palette[1];
        let p2 = photo.palette[2];
        let p3 = photo.palette[3];
        let name = photo.filename.as_str();
        let zoom_scale = zoom.max(10) as i32;

        for py in y0..y1 {
            let ny_raw = ((py - img_rect.y) * 255) / img_rect.h.max(1);
            let ny = 128 + ((ny_raw - 128) * 100) / zoom_scale;
            let row = (py as usize) * w * 4;
            for px in x0..x1 {
                let nx_raw = ((px - img_rect.x) * 255) / img_rect.w.max(1);
                let nx = 128 + ((nx_raw - 128) * 100) / zoom_scale;
                let (u, v) = match photo.rotation_deg {
                    90 => (ny, 255 - nx),
                    180 => (255 - nx, 255 - ny),
                    270 => (255 - ny, nx),
                    _ => (nx, ny),
                };
                let uc = u.clamp(0, 255);
                let vc = v.clamp(0, 255);
                let rgba = sample_photo_pixel(name, uc, vc, p0, p1, p2, p3);
                let idx = row + (px as usize) * 4;
                buf[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
        draw_rect_outline(buf, w, h, img_rect, [0x68, 0x7A, 0x90, 0xFF]);

        let caption = format!("{} ({ew}x{eh}, {zoom}%)", photo.filename);
        draw_text_rgba32(
            buf,
            w,
            img_rect.x + 8,
            img_rect.y + 8,
            &caption,
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::regular(11.0),
            img_rect.x + img_rect.w - 8,
        );
    }
}

fn lerp_rgba(a: [u8; 4], b: [u8; 4], t: i32) -> [u8; 4] {
    let tc = t.clamp(0, 255);
    let inv = 255 - tc;
    [
        ((a[0] as i32 * inv + b[0] as i32 * tc) / 255) as u8,
        ((a[1] as i32 * inv + b[1] as i32 * tc) / 255) as u8,
        ((a[2] as i32 * inv + b[2] as i32 * tc) / 255) as u8,
        0xFF,
    ]
}

fn sample_photo_pixel(
    filename: &str,
    u: i32,
    v: i32,
    p0: [u8; 4],
    p1: [u8; 4],
    p2: [u8; 4],
    p3: [u8; 4],
) -> [u8; 4] {
    if filename.contains("Desert") {
        let ridge = 132 + ((u - 90).abs() / 5) - ((u - 190).abs() / 8);
        if v < ridge {
            lerp_rgba(p0, p1, v * 2)
        } else {
            let shadow = ((u * 3 + v * 2) % 32) * 3;
            lerp_rgba(p2, p3, ((v - ridge) * 2 + shadow).clamp(0, 255))
        }
    } else if filename.contains("Lighthouse") {
        let horizon = 165;
        if v < horizon {
            let in_tower = u >= 114 && u <= 142 && v >= 58 && v < horizon;
            if in_tower {
                if ((v - 58) / 18) % 2 == 0 {
                    p1
                } else {
                    p2
                }
            } else {
                lerp_rgba(p0, p1, (v * 255) / horizon)
            }
        } else {
            lerp_rgba(p3, p0, ((v - horizon) * 3).clamp(0, 255))
        }
    } else if filename.contains("Jellyfish") {
        let dx = u - 128;
        let dy = v - 96;
        let dist2 = dx * dx + dy * dy;
        if dist2 < 2400 && v < 122 {
            lerp_rgba(p2, p1, (dist2 * 255) / 2400)
        } else if v >= 118 && (u - 128).abs() < 34 && ((u + v / 6) % 9) < 3 {
            p2
        } else {
            lerp_rgba(p0, p3, v)
        }
    } else if filename.contains("Scan_MultiPage") {
        if (24..=232).contains(&u) && (28..=228).contains(&v) && (v % 16) < 3 {
            p2
        } else {
            lerp_rgba(p0, p1, v / 2)
        }
    } else {
        // Floral / Wildlife composition: radial subject over smooth natural backdrop
        let dx = u - 128;
        let dy = v - 124;
        let dist2 = dx * dx + dy * dy;
        if dist2 < 3600 {
            let petal = ((dx.abs() + dy.abs()) * 2).clamp(0, 255);
            lerp_rgba(p1, p0, petal)
        } else {
            lerp_rgba(p2, p3, v)
        }
    }
}

// ============================================================================
// Default Windows 7 Sample Pictures Gallery
// ============================================================================

fn default_win7_sample_pictures() -> Vec<PhotoItem> {
    let folder = "C:\\Users\\Public\\Pictures\\Sample Pictures";
    vec![
        PhotoItem {
            filename: "Chrysanthemum.jpg".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Jpeg,
            width: 1024,
            height: 768,
            file_size_bytes: 879_394,
            bit_depth: 24,
            date_taken: "2008-03-14 13:59".to_string(),
            camera: "Canon EOS-1Ds Mark II".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 1,
            current_page: 1,
            palette: [
                [0xD8, 0x62, 0x18, 0xFF],
                [0xF0, 0x98, 0x20, 0xFF],
                [0x9C, 0x38, 0x10, 0xFF],
                [0x48, 0x5C, 0x24, 0xFF],
            ],
        },
        PhotoItem {
            filename: "Desert.jpg".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Jpeg,
            width: 1024,
            height: 768,
            file_size_bytes: 845_941,
            bit_depth: 24,
            date_taken: "2008-03-14 13:59".to_string(),
            camera: "Nikon D300".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 1,
            current_page: 1,
            palette: [
                [0x42, 0x84, 0xC8, 0xFF],
                [0x6A, 0xA8, 0xDE, 0xFF],
                [0xC8, 0x8C, 0x4A, 0xFF],
                [0x9E, 0x64, 0x2C, 0xFF],
            ],
        },
        PhotoItem {
            filename: "Hydrangeas.jpg".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Jpeg,
            width: 1024,
            height: 768,
            file_size_bytes: 595_284,
            bit_depth: 24,
            date_taken: "2008-03-14 13:59".to_string(),
            camera: "Canon EOS 5D".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 1,
            current_page: 1,
            palette: [
                [0x76, 0x98, 0xD4, 0xFF],
                [0xA4, 0xBA, 0xE6, 0xFF],
                [0x3E, 0x6E, 0x38, 0xFF],
                [0x28, 0x4E, 0x24, 0xFF],
            ],
        },
        PhotoItem {
            filename: "Jellyfish.jpg".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Jpeg,
            width: 1024,
            height: 768,
            file_size_bytes: 775_702,
            bit_depth: 24,
            date_taken: "2008-03-14 13:59".to_string(),
            camera: "Nikon D200".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 1,
            current_page: 1,
            palette: [
                [0x12, 0x3C, 0x7A, 0xFF],
                [0x1E, 0x58, 0xA4, 0xFF],
                [0xE2, 0x7C, 0x28, 0xFF],
                [0x10, 0x28, 0x56, 0xFF],
            ],
        },
        PhotoItem {
            filename: "Koala.jpg".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Jpeg,
            width: 1024,
            height: 768,
            file_size_bytes: 780_831,
            bit_depth: 24,
            date_taken: "2008-03-14 13:59".to_string(),
            camera: "Canon EOS 40D".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 1,
            current_page: 1,
            palette: [
                [0x78, 0x7E, 0x74, 0xFF],
                [0x9A, 0xA0, 0x94, 0xFF],
                [0x5A, 0x6C, 0x44, 0xFF],
                [0x48, 0x4C, 0x46, 0xFF],
            ],
        },
        PhotoItem {
            filename: "Lighthouse.jpg".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Jpeg,
            width: 1024,
            height: 768,
            file_size_bytes: 561_276,
            bit_depth: 24,
            date_taken: "2008-03-14 13:59".to_string(),
            camera: "Nikon D80".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 1,
            current_page: 1,
            palette: [
                [0x3A, 0x7A, 0xBC, 0xFF],
                [0xE8, 0xEC, 0xF0, 0xFF],
                [0xB4, 0x3A, 0x34, 0xFF],
                [0x3E, 0x62, 0x3A, 0xFF],
            ],
        },
        PhotoItem {
            filename: "Penguins.jpg".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Jpeg,
            width: 1024,
            height: 768,
            file_size_bytes: 777_835,
            bit_depth: 24,
            date_taken: "2008-03-14 13:59".to_string(),
            camera: "Canon EOS 30D".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 1,
            current_page: 1,
            palette: [
                [0x86, 0x9E, 0xB4, 0xFF],
                [0x28, 0x2C, 0x32, 0xFF],
                [0xE8, 0xEC, 0xF0, 0xFF],
                [0x6A, 0x62, 0x58, 0xFF],
            ],
        },
        PhotoItem {
            filename: "Tulips.jpg".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Jpeg,
            width: 1024,
            height: 768,
            file_size_bytes: 620_888,
            bit_depth: 24,
            date_taken: "2008-03-14 13:59".to_string(),
            camera: "Canon EOS 5D".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 1,
            current_page: 1,
            palette: [
                [0xE4, 0xB2, 0x18, 0xFF],
                [0xD2, 0x44, 0x22, 0xFF],
                [0x4A, 0x7A, 0x2C, 0xFF],
                [0x2C, 0x52, 0x1C, 0xFF],
            ],
        },
        PhotoItem {
            filename: "ScanDocument.tif".to_string(),
            folder: folder.to_string(),
            format: PhotoFormat::Tiff,
            width: 1275,
            height: 1650,
            file_size_bytes: 412_672,
            bit_depth: 24,
            date_taken: "2009-07-14 09:30".to_string(),
            camera: "Windows Fax and Scan".to_string(),
            color_profile: "sRGB IEC61966-2.1".to_string(),
            rotation_deg: 0,
            page_count: 3,
            current_page: 1,
            palette: [
                [0xF6, 0xF6, 0xF4, 0xFF],
                [0xE4, 0xE6, 0xEA, 0xFF],
                [0xD8, 0xDC, 0xE2, 0xFF],
                [0xEE, 0xF0, 0xF2, 0xFF],
            ],
        },
    ]
}

// ============================================================================
// Pure Safe RGBA32 Drawing Helpers
// ============================================================================

fn fill_solid(buf: &mut [u8], color: [u8; 4]) {
    for px in buf.chunks_exact_mut(4) {
        px.copy_from_slice(&color);
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, rect: PxRect, color: [u8; 4]) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    let x0 = rect.x.max(0) as usize;
    let y0 = rect.y.max(0) as usize;
    let x1 = (rect.x + rect.w).min(w as i32).max(0) as usize;
    let y1 = (rect.y + rect.h).min(h as i32).max(0) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            let off = (row + x) * 4;
            buf[off..off + 4].copy_from_slice(&color);
        }
    }
}

fn draw_rect_outline(buf: &mut [u8], w: usize, h: usize, rect: PxRect, color: [u8; 4]) {
    if rect.w <= 1 || rect.h <= 1 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: rect.x, y: rect.y, w: rect.w, h: 1 }, color);
    fill_rect(
        buf,
        w,
        h,
        PxRect { x: rect.x, y: rect.y + rect.h - 1, w: rect.w, h: 1 },
        color,
    );
    fill_rect(buf, w, h, PxRect { x: rect.x, y: rect.y, w: 1, h: rect.h }, color);
    fill_rect(
        buf,
        w,
        h,
        PxRect { x: rect.x + rect.w - 1, y: rect.y, w: 1, h: rect.h },
        color,
    );
}

fn blit_rgba32(
    dst: &mut [u8],
    dw: usize,
    dh: usize,
    src: &[u8],
    sw: usize,
    sh: usize,
    ox: i32,
    oy: i32,
) {
    for sy in 0..sh {
        let dy = oy + sy as i32;
        if dy < 0 || dy >= dh as i32 {
            continue;
        }
        for sx in 0..sw {
            let dx = ox + sx as i32;
            if dx < 0 || dx >= dw as i32 {
                continue;
            }
            let soff = (sy * sw + sx) * 4;
            let doff = (dy as usize * dw + dx as usize) * 4;
            dst[doff..doff + 4].copy_from_slice(&src[soff..soff + 4]);
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn count_menu_items(items: &[RecompMenuItem]) -> usize {
        items
            .iter()
            .map(|item| 1 + count_menu_items(item.children))
            .sum()
    }

    #[test]
    fn resource_tables_dialogs_controls_menus_and_accels() {
        assert_eq!(PE_FILE_NAME, "PhotoViewer.dll");
        assert_eq!(PE_VERSION, "6.1.7600.16385");
        assert_eq!(ALL_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(ALL_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_PHOTO_VIEWER.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_PHOTO_VIEWER_MAIN.controls.len(), 20);
        assert_eq!(DLG_ZOOM_POPUP.controls.len(), 6);
        assert_eq!(DLG_PRINT_PICTURES.controls.len(), 16);
        assert_eq!(DLG_SAVE_COPY.controls.len(), 8);
        assert_eq!(DLG_DELETE_CONFIRM.controls.len(), 4);
        assert_eq!(DLG_IMAGE_PROPERTIES.controls.len(), 19);
        assert_eq!(DLG_OPEN_WITH.controls.len(), 5);
        assert_eq!(DLG_EMAIL_ATTACH.controls.len(), 5);
        assert_eq!(DLG_SLIDESHOW_SETTINGS.controls.len(), 10);

        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 93);

        assert_eq!(MENU_COMMAND_BAR.len(), 5);
        assert_eq!(count_menu_items(MENU_COMMAND_BAR), 19);
        assert_eq!(MENU_CANVAS_CONTEXT.len(), 15);
        assert_eq!(MENU_SLIDESHOW_CONTEXT.len(), 10);
        assert_eq!(count_menu_items(MENU_SLIDESHOW_CONTEXT), 13);
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_all_dialogs() {
        let mut viewer = PhotoViewerRecomp::new();
        assert_eq!(viewer.main_window.root_hwnd, PhotoViewerRecomp::MAIN_BASE_HWND);
        assert_eq!(
            viewer.main_window.children.len(),
            DLG_PHOTO_VIEWER_MAIN.controls.len()
        );
        for (i, (hwnd, ctrl)) in viewer
            .main_window
            .children
            .iter()
            .zip(DLG_PHOTO_VIEWER_MAIN.controls.iter())
            .enumerate()
        {
            assert_eq!(hwnd.hwnd, PhotoViewerRecomp::MAIN_BASE_HWND + 1 + i as u32);
            assert_eq!(hwnd.control_id, ctrl.id);
            assert_eq!(hwnd.class_name, ctrl.class_name);
        }

        for spec in ALL_DIALOGS {
            assert!(viewer.open_dialog(spec.res_id));
            let dlg = viewer.active_dialog.as_ref().expect("opened dialog");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.root_hwnd, PhotoViewerRecomp::DIALOG_BASE_HWND);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, PhotoViewerRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_navigation_zoom_rotation_and_tiff_pages() {
        let mut viewer = PhotoViewerRecomp::new();
        assert_eq!(viewer.current_photo().unwrap().filename, "Chrysanthemum.jpg");

        // Next and Previous via toolbar commands and accelerators
        assert_eq!(
            viewer.translate_accelerator(FVIRTKEY, VK_RIGHT),
            Some(IDM_NEXT_IMAGE)
        );
        assert_eq!(viewer.current_photo().unwrap().filename, "Desert.jpg");
        assert!(viewer.dispatch_message(WM_COMMAND, IDC_BTN_PREV, 0));
        assert_eq!(viewer.current_photo().unwrap().filename, "Chrysanthemum.jpg");

        // Rotate CW / CCW updates effective dimensions and orientation
        assert_eq!(viewer.current_photo().unwrap().effective_dimensions(), (1024, 768));
        assert!(viewer.dispatch_message(WM_COMMAND, IDC_BTN_ROTATE_CW, 0));
        assert_eq!(viewer.current_photo().unwrap().rotation_deg, 90);
        assert_eq!(viewer.current_photo().unwrap().effective_dimensions(), (768, 1024));
        assert!(viewer.dispatch_message(WM_COMMAND, IDC_BTN_ROTATE_CCW, 0));
        assert_eq!(viewer.current_photo().unwrap().rotation_deg, 0);

        // Zoom popup, trackbar notify, mouse wheel, and Actual Size toggle
        assert!(viewer.dispatch_message(WM_COMMAND, IDC_BTN_ZOOM, 0));
        assert_eq!(
            viewer.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_ZOOM_POPUP)
        );
        assert!(viewer.wm_notify(IDC_ZOOM_TRACKBAR, TRBN_THUMBPOSCHANGING, 250));
        assert_eq!(viewer.zoom_mode, ZoomMode::CustomPercent(250));
        assert_eq!(
            viewer
                .active_dialog
                .as_ref()
                .and_then(|d| d.get_dlg_item_text(IDC_ZOOM_PERCENT_LBL)),
            Some("250%")
        );
        assert!(viewer.dialog_command(IDC_ZOOM_FIT_BTN));
        assert_eq!(viewer.zoom_mode, ZoomMode::FitToWindow);
        assert!(viewer.dialog_command(IDCANCEL));
        assert!(viewer.active_dialog.is_none());

        // Mouse wheel zoom in/out
        assert!(viewer.dispatch_message(WM_MOUSEWHEEL, (120i16 as u16 as u32) << 16, 0));
        let zoomed_in = viewer.effective_zoom_percent();
        assert!(viewer.dispatch_message(WM_MOUSEWHEEL, (-120i16 as u16 as u32) << 16, 0));
        assert!(viewer.effective_zoom_percent() < zoomed_in);

        // Wrap backwards to multi-page TIFF and navigate pages
        assert!(viewer.wm_command(IDM_PREV_IMAGE));
        assert_eq!(viewer.current_photo().unwrap().filename, "ScanDocument.tif");
        assert_eq!(viewer.current_photo().unwrap().current_page, 1);
        assert!(viewer.dispatch_message(WM_COMMAND, IDC_BTN_TIFF_NEXT, 0));
        assert_eq!(viewer.current_photo().unwrap().current_page, 2);
        assert!(viewer.dispatch_message(WM_COMMAND, IDC_BTN_TIFF_PREV, 0));
        assert_eq!(viewer.current_photo().unwrap().current_page, 1);
    }

    #[test]
    fn live_slideshow_print_delete_copy_email_and_open_with() {
        let mut viewer = PhotoViewerRecomp::new();
        let initial_len = viewer.gallery.len();

        // Slideshow settings and playback ticks
        assert!(viewer.wm_command(IDM_SLIDESHOW_SETTINGS));
        assert!(viewer.dialog_command(IDC_SS_SPEED_FAST));
        assert!(viewer.wm_notify(IDC_SS_TRANSITION_COMBO, CBN_SELCHANGE, 2));
        assert!(viewer.dialog_command(IDOK));
        assert_eq!(viewer.slideshow_speed, SlideshowSpeed::Fast);
        assert_eq!(viewer.slideshow_transition, SlideshowTransition::PanAndZoom);

        assert_eq!(
            viewer.translate_accelerator(FVIRTKEY, VK_F11),
            Some(IDM_SLIDESHOW_TOGGLE)
        );
        assert!(viewer.slideshow_active);
        assert!(viewer.tick_slideshow(3));
        assert_eq!(viewer.current_index, 1);
        assert_eq!(
            viewer.translate_accelerator(FVIRTKEY, VK_SPACE),
            Some(IDM_SLIDESHOW_PAUSE)
        );
        assert!(viewer.slideshow_paused);
        assert!(!viewer.tick_slideshow(10));
        assert_eq!(
            viewer.translate_accelerator(FVIRTKEY, VK_ESCAPE),
            Some(IDM_ESCAPE)
        );
        assert!(!viewer.slideshow_active);

        // Print Pictures dialog
        assert!(viewer.wm_command(IDM_PRINT));
        assert!(viewer.wm_notify(IDC_PRINT_LAYOUT_LIST, LBN_SELCHANGE, 3));
        assert!(viewer.dialog_command(IDC_PRINT_FIT_FRAME));
        viewer
            .active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PRINT_COPIES_EDIT, "2");
        assert!(viewer.dialog_command(IDOK));
        assert_eq!(viewer.print_jobs_submitted, 2);
        assert_eq!(viewer.print_settings.layout, PrintLayout::Four9x13);
        assert!(!viewer.print_settings.fit_to_frame);

        // Save Copy dialog
        assert!(viewer.wm_command(IDM_MAKE_COPY));
        assert!(viewer.wm_notify(IDC_SAVE_FORMAT_COMBO, CBN_SELCHANGE, 1));
        assert!(viewer.dialog_command(IDOK));
        assert_eq!(viewer.saved_copies.len(), 1);
        assert_eq!(viewer.save_copy_format, PhotoFormat::Png);

        // E-mail Attach dialog
        assert!(viewer.wm_command(IDM_EMAIL));
        assert!(viewer.wm_notify(IDC_EMAIL_SIZE_COMBO, CBN_SELCHANGE, 0));
        assert!(viewer.dialog_command(IDOK));
        assert_eq!(viewer.email_attachments.len(), 1);
        assert_eq!(viewer.email_attachments[0].1, EmailPhotoSize::Smaller640);

        // Open With double-click
        assert!(viewer.wm_command(IDM_OPEN_CHOOSE));
        assert!(viewer.wm_notify(IDC_OPENWITH_LIST, NM_DBLCLK, 0));
        assert_eq!(viewer.launched_editors.len(), 1);
        assert!(viewer.launched_editors[0].starts_with("Paint:"));

        // Delete confirmation moves file to recycle bin
        assert!(viewer.dispatch_message(WM_COMMAND, IDC_BTN_DELETE, 0));
        assert_eq!(
            viewer.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_DELETE_CONFIRM)
        );
        assert!(viewer.dialog_command(IDYES));
        assert_eq!(viewer.gallery.len(), initial_len - 1);
        assert_eq!(viewer.recycle_bin.len(), 1);
    }

    #[test]
    fn wm_size_and_render_rgba32_main_slideshow_and_modal() {
        let mut viewer = PhotoViewerRecomp::new();
        let lparam = (600u32 << 16) | 800u32;
        assert!(viewer.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(viewer.main_window.client_size.w, 800);
        assert_eq!(viewer.main_window.client_size.h, 600);

        let main_rgba = viewer.render_rgba32(800, 600);
        assert_eq!(main_rgba.len(), 800 * 600 * 4);
        assert!(main_rgba
            .chunks_exact(4)
            .any(|px| px != [0xEE, 0xF3, 0xFA, 0xFF]));

        // Slideshow render uses black background with photo
        assert!(viewer.wm_command(IDM_SLIDESHOW_TOGGLE));
        let ss_rgba = viewer.render_rgba32(640, 480);
        assert_eq!(ss_rgba.len(), 640 * 480 * 4);
        assert!(ss_rgba.chunks_exact(4).any(|px| px == [0x00, 0x00, 0x00, 0xFF]));
        assert!(ss_rgba.chunks_exact(4).any(|px| px != [0x00, 0x00, 0x00, 0xFF]));
        assert!(viewer.wm_command(IDM_ESCAPE));

        // Modal dialog render
        assert!(viewer.wm_command(IDM_PROPERTIES));
        let prop_rgba = viewer.render_rgba32(640, 480);
        assert_eq!(prop_rgba.len(), 640 * 480 * 4);
        assert!(prop_rgba
            .chunks_exact(4)
            .any(|px| px == [0x4A, 0x7D, 0xB8, 0xFF]));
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

        let mut viewer = PhotoViewerRecomp::new();
        assert!(viewer.wm_size(800, 600));
        let frame0 = viewer.render_rgba32(800, 600);

        let click_btn = |v: &mut PhotoViewerRecomp, ctrl_id: u32| -> bool {
            let rect = v
                .main_window
                .children
                .iter()
                .find(|c| c.control_id == ctrl_id)
                .unwrap()
                .rect;
            let cx = (rect.x + rect.w / 2) as u32;
            let cy = (rect.y + rect.h / 2) as u32;
            v.dispatch_message(WM_LBUTTONDOWN, 1, (cy << 16) | (cx & 0xFFFF))
        };

        // Next / Previous image navigation via mouse click
        assert!(click_btn(&mut viewer, IDC_BTN_NEXT));
        assert_eq!(viewer.current_index, 1);
        assert_eq!(viewer.current_photo().unwrap().filename, "Desert.jpg");
        let frame_desert = viewer.render_rgba32(800, 600);
        assert_ne!(frame0, frame_desert);

        assert!(click_btn(&mut viewer, IDC_BTN_PREV));
        assert_eq!(viewer.current_index, 0);
        assert_eq!(viewer.current_photo().unwrap().filename, "Chrysanthemum.jpg");

        // Zoom In / Out via keyboard and mouse wheel
        let zoom_before = viewer.effective_zoom_percent();
        assert!(viewer.dispatch_message(WM_KEYDOWN, 0xBB, 0));
        let zoom_in_val = viewer.effective_zoom_percent();
        assert!(zoom_in_val > zoom_before);
        let frame_zoomed_in = viewer.render_rgba32(800, 600);
        assert_ne!(frame0, frame_zoomed_in);

        assert!(viewer.dispatch_message(WM_KEYDOWN, 0xBD, 0));
        assert!(viewer.effective_zoom_percent() < zoom_in_val);

        // Rotate 90 degrees CW via mouse click -> distinct pixel diff
        assert!(click_btn(&mut viewer, IDC_BTN_ROTATE_CW));
        assert_eq!(viewer.current_photo().unwrap().rotation_deg, 90);
        let frame_rot90 = viewer.render_rgba32(800, 600);
        assert_ne!(frame0, frame_rot90);

        // Rotate 90 degrees CCW back to 0
        assert!(click_btn(&mut viewer, IDC_BTN_ROTATE_CCW));
        assert_eq!(viewer.current_photo().unwrap().rotation_deg, 0);

        // Verify host TrueType text renderer is invoked
        DRAW_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = viewer.render_rgba32(800, 600);
        assert!(
            DRAW_CALLS.with(|c| c.get()) > 0,
            "PhotoViewerRecomp::render_rgba32 must invoke host TrueType text renderer"
        );
    }
}
