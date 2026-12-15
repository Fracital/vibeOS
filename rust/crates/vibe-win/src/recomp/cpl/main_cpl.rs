//! Reassembled Windows `main.cpl` (Mouse Properties Control Panel Applet).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates extracted from `main.cpl`
//! (`DLG_MOUSE_PROPSHEET`, `DLG_PAGE_BUTTON`, `DLG_PAGE_POINTER`, `DLG_PAGE_OPTION`,
//! `DLG_PAGE_WHEEL`, `DLG_PAGE_HARDWARE`, `DLG_CURSOR_SCHEME_SAVEAS`, `DLG_CLICK_LOCK`),
//! `RecompControlSpec` arrays with exact DLU geometry, `RT_MENU` hierarchies
//! (`MENU_MOUSE_SYSTEM`, `MENU_POINTER_CONTEXT`), and `RT_ACCELERATOR` entries
//! (`ACCEL_MAIN_CPL`).
//!
//! `MainCplRecomp` drives live `crate::recomp::RecompDialogTree::from_spec` trees in
//! exact `DLGTEMPLATE` HWND order, implements Win32 `WM_COMMAND`, `WM_NOTIFY`,
//! `WM_HSCROLL`, `WM_SIZE`, `WM_LBUTTONDBLCLK`, `WM_INITDIALOG`, and `WM_CLOSE`
//! dispatch across all five Mouse Properties tabs plus modal sub-dialogs, and renders
//! RGBA32 frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (main.cpl)
// ============================================================================

pub const PE_FILE_NAME: &str = "main.cpl";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const CPL_ENTRY_EXPORT: &str = "CPlApplet";
pub const PE_DIALOG_COUNT: usize = 8;
pub const PE_MENU_COUNT: usize = 2;
pub const PE_ACCEL_COUNT: usize = 8;

// Dialog resource IDs (main.cpl)
pub const IDD_MOUSE_PROPSHEET: u32 = 100;
pub const IDD_PAGE_BUTTON: u32 = 101;
pub const IDD_PAGE_POINTER: u32 = 102;
pub const IDD_PAGE_OPTION: u32 = 103;
pub const IDD_PAGE_WHEEL: u32 = 104;
pub const IDD_PAGE_HARDWARE: u32 = 105;
pub const IDD_CURSOR_SCHEME_SAVEAS: u32 = 107;
pub const IDD_CLICK_LOCK: u32 = 108;

// Menu resource IDs
pub const IDR_MOUSE_SYSTEM_MENU: u32 = 300;
pub const IDR_POINTER_CONTEXT_MENU: u32 = 301;

// Standard dialog & property sheet button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;
pub const IDC_PROPSHEET_TAB: u32 = 12320;
pub const IDC_APPLY: u32 = 12321;
pub const IDC_STATIC: u32 = 0xFFFF_FFFF;

// Buttons tab controls (IDD_PAGE_BUTTON = 101)
pub const IDC_SWAP_MOUSE_BUTTONS: u32 = 2000;
pub const IDC_SLIDER_DOUBLE_CLICK_SPEED: u32 = 2001;
pub const IDC_CHECK_CLICK_LOCK: u32 = 2002;
pub const IDC_BUTTON_CLICK_LOCK_SETTINGS: u32 = 2003;
pub const IDC_IMAGE_SWAP_MOUSE: u32 = 2035;
pub const IDC_IMAGE_DOUBLE_CLICK_SPEED: u32 = 2036;

// Wheel tab controls (IDD_PAGE_WHEEL = 104)
pub const IDC_RADIO_WHEEL_SCROLL_LINES: u32 = 2004;
pub const IDC_EDIT_WHEEL_SCROLL_LINES: u32 = 2005;
pub const IDC_UPDOWN_WHEEL_SCROLL_LINES: u32 = 2006;
pub const IDC_RADIO_WHEEL_SCROLL_PAGE: u32 = 2007;
pub const IDC_ICON_WHEEL: u32 = 2048;

// Pointer Options tab controls (IDD_PAGE_OPTION = 103)
pub const IDC_SLIDER_MOUSE_SPEED: u32 = 2008;
pub const IDC_CHECK_SNAP_TO: u32 = 2009;
pub const IDC_CHECK_SHOW_POINTER: u32 = 2010;
pub const IDC_CHECK_HIDE_POINTER: u32 = 2011;
pub const IDC_CHECK_POINTER_TRAIL: u32 = 2012;
pub const IDC_CHECK_POINTER_PRECISION: u32 = 2013;
pub const IDC_SLIDER_POINTER_TRAIL: u32 = 2014;
pub const IDC_ICON_MOUSE_SPEED: u32 = 2037;
pub const IDC_ICON_SNAP_TO: u32 = 2038;
pub const IDC_ICON_POINTER_TRAIL: u32 = 2039;
pub const IDC_ICON_SHOW_POINTER: u32 = 2040;
pub const IDC_ICON_HIDE_POINTER: u32 = 2041;
pub const IDC_TEXT_TRAIL_SHORT: u32 = 2057;
pub const IDC_TEXT_TRAIL_LONG: u32 = 2058;

// Pointers tab controls (IDD_PAGE_POINTER = 102)
pub const IDC_LISTBOX_CURSOR: u32 = 2015;
pub const IDC_COMBO_CURSOR_SCHEME: u32 = 2030;
pub const IDC_BUTTON_DELETE_SCHEME: u32 = 2033;
pub const IDC_CHECK_CURSOR_SHADOW: u32 = 2034;
pub const IDC_BUTTON_USE_DEFAULT_CURSOR: u32 = 2042;
pub const IDC_BUTTON_BROWSE_CURSOR: u32 = 2043;
pub const IDC_BUTTON_SAVEAS_SCHEME: u32 = 2044;
pub const IDC_IMAGE_CURRENT_CURSOR: u32 = 2049;

// Save Scheme & ClickLock modal controls (IDD_CURSOR_SCHEME_SAVEAS = 107, IDD_CLICK_LOCK = 108)
pub const IDC_EDIT_SCHEME_NAME: u32 = 2045;
pub const IDC_ICON_CLICK_LOCK: u32 = 2046;
pub const IDC_SLIDER_CLICK_LOCK: u32 = 2047;

// Hardware tab controls (IDD_PAGE_HARDWARE = 105, hosted devmgr hardware page)
pub const IDC_HW_DEVICES_LIST: u32 = 2060;
pub const IDC_HW_GRP_PROPS: u32 = 2061;
pub const IDC_HW_MANUFACTURER_VAL: u32 = 2062;
pub const IDC_HW_LOCATION_VAL: u32 = 2063;
pub const IDC_HW_STATUS_VAL: u32 = 2064;
pub const IDC_HW_TROUBLESHOOT: u32 = 2065;
pub const IDC_HW_PROPERTIES: u32 = 2066;

// Menu & Accelerator command IDs
pub const IDM_SYS_RESTORE: u32 = 41001;
pub const IDM_SYS_MOVE: u32 = 41002;
pub const IDM_SYS_CLOSE: u32 = 41003;
pub const IDM_HELP_TOPICS: u32 = 41004;
pub const IDM_HELP_WHATS_THIS: u32 = 41005;
pub const IDM_TAB_NEXT: u32 = 41010;
pub const IDM_TAB_PREV: u32 = 41011;
pub const IDM_PTR_BROWSE: u32 = 41020;
pub const IDM_PTR_USE_DEFAULT: u32 = 41021;
pub const IDM_PTR_SAVE_SCHEME: u32 = 41022;
pub const IDM_PTR_DELETE_SCHEME: u32 = 41023;
pub const IDM_PTR_TOGGLE_SHADOW: u32 = 41024;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;

// Win32 Control Notification codes
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const LBN_SELCHANGE: u16 = 1;
pub const LBN_DBLCLK: u16 = 2;
pub const EN_CHANGE: u16 = 0x0300;
pub const NM_RELEASEDCAPTURE: i32 = -16;
pub const LVN_ITEMCHANGED: i32 = -101;
pub const PSN_APPLY: i32 = -202;
pub const PSN_RESET: i32 = -203;
pub const TCN_SELCHANGE: i32 = -551;
pub const UDN_DELTAPOS: i32 = -722;

// Win32 Trackbar / Scrollbar request codes
pub const TB_LINEUP: u16 = 0;
pub const TB_LINEDOWN: u16 = 1;
pub const TB_PAGEUP: u16 = 2;
pub const TB_PAGEDOWN: u16 = 3;
pub const TB_THUMBPOSITION: u16 = 4;
pub const TB_THUMBTRACK: u16 = 5;
pub const TB_TOP: u16 = 6;
pub const TB_BOTTOM: u16 = 7;

// Win32 SystemParametersInfoW action IDs emitted on Apply/OK
pub const SPI_SETMOUSE: u32 = 0x0004;
pub const SPI_SETDOUBLECLICKTIME: u32 = 0x0020;
pub const SPI_SETMOUSEBUTTONSWAP: u32 = 0x0021;
pub const SPI_SETMOUSETRAILS: u32 = 0x005D;
pub const SPI_SETSNAPTODEFBUTTON: u32 = 0x0060;
pub const SPI_SETWHEELSCROLLLINES: u32 = 0x0069;
pub const SPI_SETMOUSESPEED: u32 = 0x0071;
pub const SPI_SETCURSORSHADOW: u32 = 0x101B;
pub const SPI_SETMOUSESONAR: u32 = 0x101D;
pub const SPI_SETMOUSECLICKLOCK: u32 = 0x101F;
pub const SPI_SETMOUSEVANISH: u32 = 0x1021;
pub const SPI_SETMOUSECLICKLOCKTIME: u32 = 0x2009;

// Win32 Window & Control Styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
pub const WS_EX_STATICEDGE: u32 = 0x0002_0000;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SHELLFONT: u32 = 0x0000_0048;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_CHECKBOX: u32 = 0x0000_0002;
pub const BS_RADIOBUTTON: u32 = 0x0000_0004;
pub const BS_GROUPBOX: u32 = 0x0000_0007;
pub const BS_MULTILINE: u32 = 0x0000_2000;
pub const BS_TOP: u32 = 0x0000_0400;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const SS_ICON: u32 = 0x0000_0003;
pub const SS_NOTIFY: u32 = 0x0000_0100;
pub const SS_CENTERIMAGE: u32 = 0x0000_0200;

pub const ES_RIGHT: u32 = 0x0000_0002;
pub const ES_NUMBER: u32 = 0x0000_2000;

pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
pub const CBS_SORT: u32 = 0x0000_0100;

pub const LBS_NOTIFY: u32 = 0x0000_0001;
pub const LBS_OWNERDRAWFIXED: u32 = 0x0000_0010;

pub const TBS_AUTOTICKS: u32 = 0x0000_0001;

pub const UDS_SETBUDDYINT: u32 = 0x0000_0002;
pub const UDS_ALIGNRIGHT: u32 = 0x0000_0004;
pub const UDS_AUTOBUDDY: u32 = 0x0000_0010;
pub const UDS_ARROWKEYS: u32 = 0x0000_0020;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

// Menu flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;

// Windows XP Luna dialog face background color (#ECE9D8)
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];

// Authentic Win32 RT_STRING cursor role labels (STRING 1016..1030)
pub const CURSOR_ROLE_COUNT: usize = 15;
pub const CURSOR_ROLE_NAMES: [&str; CURSOR_ROLE_COUNT] = [
    "Normal Select",
    "Help Select",
    "Working in Background",
    "Busy",
    "Precision Select",
    "Text Select",
    "Handwriting",
    "Unavailable",
    "Vertical Resize",
    "Horizontal Resize",
    "Diagonal Resize 1",
    "Diagonal Resize 2",
    "Move",
    "Alternative Select",
    "Link Select",
];

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry from main.cpl)
// ============================================================================

/// PropertySheet host dialog (`Mouse Properties`) containing the 5-tab bar and OK/Cancel/Apply.
pub const CONTROLS_MOUSE_PROPSHEET: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROPSHEET_TAB,
        class_name: "SysTabControl32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 252,
        cy: 244,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 96,
        y: 256,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 151,
        y: 256,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 206,
        y: 256,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_MOUSE_PROPSHEET: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MOUSE_PROPSHEET,
    title: "Mouse Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 264,
    cy: 277,
    controls: CONTROLS_MOUSE_PROPSHEET,
};

/// `IDD_PAGE_BUTTON` (101): Buttons tab (exact 14-control DLGTEMPLATE from `main.cpl`).
pub const CONTROLS_PAGE_BUTTON: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Button configuration",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 236,
        cy: 70,
    },
    RecompControlSpec {
        id: IDC_SWAP_MOUSE_BUTTONS,
        class_name: "BUTTON",
        text: "&Switch primary and secondary buttons",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 18,
        cx: 156,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_IMAGE_SWAP_MOUSE,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_CENTERIMAGE | SS_ICON,
        ex_style: WS_EX_STATICEDGE,
        x: 171,
        y: 14,
        cx: 65,
        cy: 57,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select this checkbox to make the right mouse button the one used for primary functions such as selecting and dragging.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 36,
        cx: 156,
        cy: 30,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Double-click speed",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 78,
        cx: 236,
        cy: 70,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Double-click the folder to test your settings. If the folder does not open or close, try using a slower setting.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 90,
        cx: 156,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Spee&d:   Slow",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 123,
        cx: 50,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Fast",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 136,
        y: 123,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SLIDER_DOUBLE_CLICK_SPEED,
        class_name: "MSCTLS_TRACKBAR32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 60,
        y: 123,
        cx: 70,
        cy: 17,
    },
    RecompControlSpec {
        id: IDC_IMAGE_DOUBLE_CLICK_SPEED,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_CENTERIMAGE | SS_NOTIFY | SS_ICON,
        ex_style: WS_EX_STATICEDGE,
        x: 171,
        y: 87,
        cx: 65,
        cy: 57,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "ClickLock",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 150,
        cx: 236,
        cy: 70,
    },
    RecompControlSpec {
        id: IDC_CHECK_CLICK_LOCK,
        class_name: "BUTTON",
        text: "&Turn on ClickLock",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_CHECKBOX,
        ex_style: 0,
        x: 10,
        y: 160,
        cx: 70,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_BUTTON_CLICK_LOCK_SETTINGS,
        class_name: "BUTTON",
        text: "&Settings...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 172,
        y: 161,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Enables you to highlight or drag without holding down the mouse button. To set, briefly press the mouse button. To release, click the mouse button again.",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 180,
        cx: 224,
        cy: 30,
    },
];

pub const DLG_PAGE_BUTTON: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_BUTTON,
    title: "Buttons",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 228,
    controls: CONTROLS_PAGE_BUTTON,
};

/// `IDD_PAGE_POINTER` (102): Pointers tab (exact 10-control DLGTEMPLATE from `main.cpl`).
pub const CONTROLS_PAGE_POINTER: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Scheme",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 181,
        cy: 45,
    },
    RecompControlSpec {
        id: IDC_COMBO_CURSOR_SCHEME,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_SORT | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 12,
        y: 15,
        cx: 167,
        cy: 200,
    },
    RecompControlSpec {
        id: IDC_BUTTON_SAVEAS_SCHEME,
        class_name: "BUTTON",
        text: "Sa&ve As...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 65,
        y: 31,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BUTTON_DELETE_SCHEME,
        class_name: "BUTTON",
        text: "&Delete",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 128,
        y: 31,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_IMAGE_CURRENT_CURSOR,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_CENTERIMAGE | SS_ICON,
        ex_style: WS_EX_STATICEDGE,
        x: 196,
        y: 9,
        cx: 45,
        cy: 41,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Customize",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 57,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LISTBOX_CURSOR,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_VSCROLL
            | WS_TABSTOP
            | LBS_OWNERDRAWFIXED
            | LBS_NOTIFY,
        ex_style: 0,
        x: 5,
        y: 68,
        cx: 236,
        cy: 124,
    },
    RecompControlSpec {
        id: IDC_CHECK_CURSOR_SHADOW,
        class_name: "BUTTON",
        text: "&Enable pointer shadow",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_CHECKBOX,
        ex_style: 0,
        x: 5,
        y: 198,
        cx: 105,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BUTTON_USE_DEFAULT_CURSOR,
        class_name: "BUTTON",
        text: "Use De&fault",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 117,
        y: 196,
        cx: 65,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BUTTON_BROWSE_CURSOR,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 186,
        y: 196,
        cx: 55,
        cy: 14,
    },
];

pub const DLG_PAGE_POINTER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_POINTER,
    title: "Pointers",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 228,
    controls: CONTROLS_PAGE_POINTER,
};

/// `IDD_PAGE_OPTION` (103): Pointer Options tab (exact 20-control DLGTEMPLATE from `main.cpl`).
pub const CONTROLS_PAGE_OPTION: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Motion",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 236,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Sele&ct a pointer speed:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 52,
        y: 15,
        cx: 110,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Slow",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 60,
        y: 30,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SLIDER_MOUSE_SPEED,
        class_name: "MSCTLS_TRACKBAR32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 90,
        y: 30,
        cx: 70,
        cy: 17,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Fast",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 170,
        y: 30,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ICON_MOUSE_SPEED,
        class_name: "STATIC",
        text: "#104",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 18,
        y: 20,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_CHECK_POINTER_PRECISION,
        class_name: "BUTTON",
        text: "&Enhance pointer precision",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_CHECKBOX,
        ex_style: 0,
        x: 52,
        y: 50,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Snap To",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 70,
        cx: 236,
        cy: 40,
    },
    RecompControlSpec {
        id: IDC_CHECK_SNAP_TO,
        class_name: "BUTTON",
        text: "A&utomatically move pointer to the default button in a dialog box",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_MULTILINE | BS_TOP | BS_CHECKBOX,
        ex_style: 0,
        x: 52,
        y: 84,
        cx: 183,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ICON_SNAP_TO,
        class_name: "STATIC",
        text: "#108",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 18,
        y: 83,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Visibility",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 115,
        cx: 236,
        cy: 95,
    },
    RecompControlSpec {
        id: IDC_CHECK_POINTER_TRAIL,
        class_name: "BUTTON",
        text: "&Display pointer trails:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_CHECKBOX,
        ex_style: 0,
        x: 52,
        y: 128,
        cx: 125,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TEXT_TRAIL_SHORT,
        class_name: "STATIC",
        text: "Short",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 54,
        y: 143,
        cx: 25,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TEXT_TRAIL_LONG,
        class_name: "STATIC",
        text: "Long",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 157,
        y: 143,
        cx: 30,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ICON_POINTER_TRAIL,
        class_name: "STATIC",
        text: "#600",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 20,
        y: 128,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_SLIDER_POINTER_TRAIL,
        class_name: "MSCTLS_TRACKBAR32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 80,
        y: 143,
        cx: 70,
        cy: 17,
    },
    RecompControlSpec {
        id: IDC_CHECK_HIDE_POINTER,
        class_name: "BUTTON",
        text: "&Hide pointer while typing",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_CHECKBOX,
        ex_style: 0,
        x: 52,
        y: 163,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ICON_HIDE_POINTER,
        class_name: "STATIC",
        text: "#601",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 18,
        y: 158,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_CHECK_SHOW_POINTER,
        class_name: "BUTTON",
        text: "&Show location of pointer when I press the CTRL key",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_MULTILINE | BS_TOP | BS_CHECKBOX,
        ex_style: 0,
        x: 52,
        y: 188,
        cx: 183,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ICON_SHOW_POINTER,
        class_name: "STATIC",
        text: "#602",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 18,
        y: 183,
        cx: 0,
        cy: 0,
    },
];

pub const DLG_PAGE_OPTION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_OPTION,
    title: "Pointer Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 228,
    controls: CONTROLS_PAGE_OPTION,
};

/// `IDD_PAGE_WHEEL` (104): Wheel tab (exact 7-control DLGTEMPLATE from `main.cpl`).
pub const CONTROLS_PAGE_WHEEL: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Scrolling",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 236,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_ICON_WHEEL,
        class_name: "STATIC",
        text: "#603",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 20,
        y: 20,
        cx: 0,
        cy: 0,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Roll the wheel one notch to scroll",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 60,
        y: 15,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RADIO_WHEEL_SCROLL_LINES,
        class_name: "BUTTON",
        text: "The following &number of lines at a time:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_RADIOBUTTON,
        ex_style: 0,
        x: 60,
        y: 30,
        cx: 150,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RADIO_WHEEL_SCROLL_PAGE,
        class_name: "BUTTON",
        text: "&One screen at a time",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_RADIOBUTTON,
        ex_style: 0,
        x: 60,
        y: 65,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EDIT_WHEEL_SCROLL_LINES,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_GROUP | WS_TABSTOP | ES_NUMBER | ES_RIGHT,
        ex_style: 0,
        x: 70,
        y: 45,
        cx: 60,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_UPDOWN_WHEEL_SCROLL_LINES,
        class_name: "MSCTLS_UPDOWN32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | UDS_ARROWKEYS
            | UDS_AUTOBUDDY
            | UDS_ALIGNRIGHT
            | UDS_SETBUDDYINT,
        ex_style: 0,
        x: 125,
        y: 45,
        cx: 12,
        cy: 12,
    },
];

pub const DLG_PAGE_WHEEL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_WHEEL,
    title: "Wheel",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 228,
    controls: CONTROLS_PAGE_WHEEL,
};

/// `IDD_PAGE_HARDWARE` (105): Hardware tab populated via `devmgr.dll!DeviceCreateHardwarePageEx`.
pub const CONTROLS_PAGE_HARDWARE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Devices:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 60,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HW_DEVICES_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_BORDER
            | WS_TABSTOP
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 19,
        cx: 232,
        cy: 86,
    },
    RecompControlSpec {
        id: IDC_HW_GRP_PROPS,
        class_name: "BUTTON",
        text: "Device Properties",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 112,
        cx: 232,
        cy: 108,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Manufacturer:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 127,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HW_MANUFACTURER_VAL,
        class_name: "STATIC",
        text: "(Standard mouse types)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 72,
        y: 127,
        cx: 160,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Location:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 141,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HW_LOCATION_VAL,
        class_name: "STATIC",
        text: "plugged into PS/2 mouse port",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 72,
        y: 141,
        cx: 160,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Device status:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 15,
        y: 155,
        cx: 54,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HW_STATUS_VAL,
        class_name: "STATIC",
        text: "This device is working properly.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 72,
        y: 155,
        cx: 160,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_HW_TROUBLESHOOT,
        class_name: "BUTTON",
        text: "&Troubleshoot...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 103,
        y: 196,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_HW_PROPERTIES,
        class_name: "BUTTON",
        text: "&Properties",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 170,
        y: 196,
        cx: 62,
        cy: 14,
    },
];

pub const DLG_PAGE_HARDWARE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PAGE_HARDWARE,
    title: "Hardware",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CHILD | WS_DISABLED | WS_CAPTION | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 246,
    cy: 228,
    controls: CONTROLS_PAGE_HARDWARE,
};

/// `IDD_CURSOR_SCHEME_SAVEAS` (107): Save Scheme modal (exact 4-control DLGTEMPLATE from `main.cpl`).
pub const CONTROLS_CURSOR_SCHEME_SAVEAS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Save this cursor scheme as:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 181,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EDIT_SCHEME_NAME,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_GROUP | WS_TABSTOP,
        ex_style: 0,
        x: 5,
        y: 15,
        cx: 180,
        cy: 15,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 63,
        y: 35,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 35,
        cx: 60,
        cy: 14,
    },
];

pub const DLG_CURSOR_SCHEME_SAVEAS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CURSOR_SCHEME_SAVEAS,
    title: "Save Scheme",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CAPTION | WS_SYSMENU | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 192,
    cy: 53,
    controls: CONTROLS_CURSOR_SCHEME_SAVEAS,
};

/// `IDD_CLICK_LOCK` (108): Click Lock Settings modal (exact 7-control DLGTEMPLATE from `main.cpl`).
pub const CONTROLS_CLICK_LOCK: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Short",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 50,
        y: 35,
        cx: 27,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Long",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 157,
        y: 35,
        cx: 27,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SLIDER_CLICK_LOCK,
        class_name: "MSCTLS_TRACKBAR32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 78,
        y: 35,
        cx: 70,
        cy: 17,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 110,
        y: 59,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 174,
        y: 59,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Adjust how long you need to hold down a mouse or trackball button before your click is locked",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | SS_LEFT,
        ex_style: 0,
        x: 37,
        y: 5,
        cx: 200,
        cy: 27,
    },
    RecompControlSpec {
        id: IDC_ICON_CLICK_LOCK,
        class_name: "STATIC",
        text: "#607",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 0,
        cy: 0,
    },
];

pub const DLG_CLICK_LOCK: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLICK_LOCK,
    title: "Click Lock",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_CAPTION | WS_SYSMENU | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 78,
    controls: CONTROLS_CLICK_LOCK,
};

/// All 8 embedded Win32 `RT_DIALOG` templates for `main.cpl`.
pub const MAIN_CPL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MOUSE_PROPSHEET,
    &DLG_PAGE_BUTTON,
    &DLG_PAGE_POINTER,
    &DLG_PAGE_OPTION,
    &DLG_PAGE_WHEEL,
    &DLG_PAGE_HARDWARE,
    &DLG_CURSOR_SCHEME_SAVEAS,
    &DLG_CLICK_LOCK,
];

// ============================================================================
// Authentic Win32 RT_MENU Trees & RT_ACCELERATOR Table
// ============================================================================

pub const MENU_SYSTEM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_SYS_RESTORE, flags: MF_STRING, text: "&Restore", children: &[] },
    RecompMenuItem { id: IDM_SYS_MOVE, flags: MF_STRING, text: "&Move", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_SYS_CLOSE, flags: MF_STRING, text: "&Close\tAlt+F4", children: &[] },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HELP_TOPICS, flags: MF_STRING, text: "&Help Topics\tF1", children: &[] },
    RecompMenuItem { id: IDM_HELP_WHATS_THIS, flags: MF_STRING, text: "&What's This?", children: &[] },
];

/// System and Help menu tree for the Mouse Properties sheet.
pub const MENU_MOUSE_SYSTEM: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&System", children: MENU_SYSTEM_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

/// Context menu for the Pointers tab cursor list.
pub const MENU_POINTER_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_PTR_BROWSE, flags: MF_STRING, text: "&Browse...", children: &[] },
    RecompMenuItem { id: IDM_PTR_USE_DEFAULT, flags: MF_STRING, text: "Use De&fault", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PTR_SAVE_SCHEME, flags: MF_STRING, text: "Sa&ve Scheme As...\tCtrl+S", children: &[] },
    RecompMenuItem { id: IDM_PTR_DELETE_SCHEME, flags: MF_STRING, text: "&Delete Scheme\tDel", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PTR_TOGGLE_SHADOW, flags: MF_STRING, text: "&Enable pointer shadow", children: &[] },
];

pub const MAIN_CPL_MENUS: &[&[RecompMenuItem]] = &[MENU_MOUSE_SYSTEM, MENU_POINTER_CONTEXT];

/// Authentic `RT_ACCELERATOR` table for Mouse Properties (`main.cpl`).
pub const ACCEL_MAIN_CPL: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_TAB, cmd: IDM_TAB_NEXT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: VK_TAB, cmd: IDM_TAB_PREV as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'A' as u16, cmd: IDC_APPLY as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_RETURN, cmd: IDOK as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_ESCAPE, cmd: IDCANCEL as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_F1, cmd: IDM_HELP_TOPICS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_PTR_SAVE_SCHEME as u16 },
    RecompAccel { virt: FVIRTKEY, key: VK_DELETE, cmd: IDM_PTR_DELETE_SCHEME as u16 },
];

// ============================================================================
// Domain Model: Tabs, Cursor Schemes, Wheel Mode, Hardware Devices, Settings
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MouseTab {
    Buttons = 0,
    Pointers = 1,
    PointerOptions = 2,
    Wheel = 3,
    Hardware = 4,
}

impl MouseTab {
    pub const ALL: [MouseTab; 5] = [
        MouseTab::Buttons,
        MouseTab::Pointers,
        MouseTab::PointerOptions,
        MouseTab::Wheel,
        MouseTab::Hardware,
    ];

    pub const fn from_index(index: usize) -> Option<Self> {
        match index {
            0 => Some(Self::Buttons),
            1 => Some(Self::Pointers),
            2 => Some(Self::PointerOptions),
            3 => Some(Self::Wheel),
            4 => Some(Self::Hardware),
            _ => None,
        }
    }

    pub const fn index(self) -> usize {
        self as usize
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Buttons => "Buttons",
            Self::Pointers => "Pointers",
            Self::PointerOptions => "Pointer Options",
            Self::Wheel => "Wheel",
            Self::Hardware => "Hardware",
        }
    }

    pub const fn next(self) -> Self {
        match self {
            Self::Buttons => Self::Pointers,
            Self::Pointers => Self::PointerOptions,
            Self::PointerOptions => Self::Wheel,
            Self::Wheel => Self::Hardware,
            Self::Hardware => Self::Buttons,
        }
    }

    pub const fn prev(self) -> Self {
        match self {
            Self::Buttons => Self::Hardware,
            Self::Pointers => Self::Buttons,
            Self::PointerOptions => Self::Pointers,
            Self::Wheel => Self::PointerOptions,
            Self::Hardware => Self::Wheel,
        }
    }

    pub const fn active_dialog(self) -> MainCplActiveDialog {
        match self {
            Self::Buttons => MainCplActiveDialog::Buttons,
            Self::Pointers => MainCplActiveDialog::Pointers,
            Self::PointerOptions => MainCplActiveDialog::PointerOptions,
            Self::Wheel => MainCplActiveDialog::Wheel,
            Self::Hardware => MainCplActiveDialog::Hardware,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MainCplActiveDialog {
    PropertySheet,
    Buttons,
    Pointers,
    PointerOptions,
    Wheel,
    Hardware,
    SaveScheme,
    ClickLockSettings,
}

impl MainCplActiveDialog {
    pub const fn res_id(self) -> u32 {
        match self {
            Self::PropertySheet => IDD_MOUSE_PROPSHEET,
            Self::Buttons => IDD_PAGE_BUTTON,
            Self::Pointers => IDD_PAGE_POINTER,
            Self::PointerOptions => IDD_PAGE_OPTION,
            Self::Wheel => IDD_PAGE_WHEEL,
            Self::Hardware => IDD_PAGE_HARDWARE,
            Self::SaveScheme => IDD_CURSOR_SCHEME_SAVEAS,
            Self::ClickLockSettings => IDD_CLICK_LOCK,
        }
    }

    pub const fn spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::PropertySheet => &DLG_MOUSE_PROPSHEET,
            Self::Buttons => &DLG_PAGE_BUTTON,
            Self::Pointers => &DLG_PAGE_POINTER,
            Self::PointerOptions => &DLG_PAGE_OPTION,
            Self::Wheel => &DLG_PAGE_WHEEL,
            Self::Hardware => &DLG_PAGE_HARDWARE,
            Self::SaveScheme => &DLG_CURSOR_SCHEME_SAVEAS,
            Self::ClickLockSettings => &DLG_CLICK_LOCK,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WheelScrollMode {
    Lines,
    OneScreen,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CursorScheme {
    pub name: String,
    pub is_system: bool,
    pub cursors: [String; CURSOR_ROLE_COUNT],
}

impl CursorScheme {
    fn from_prefix(name: &str, is_system: bool, prefix: &str) -> Self {
        let suffixes = [
            "arrow", "help", "appstarting", "wait", "cross", "ibeam", "pen", "no", "sizens",
            "sizewe", "sizenwse", "sizenesw", "sizeall", "uparrow", "hand",
        ];
        let cursors = std::array::from_fn(|idx| {
            if prefix.is_empty() {
                String::new()
            } else {
                format!("%SYSTEMROOT%\\Cursors\\{}_{}.cur", prefix, suffixes[idx])
            }
        });
        Self {
            name: name.to_string(),
            is_system,
            cursors,
        }
    }

    pub fn default_schemes() -> Vec<Self> {
        vec![
            Self::from_prefix("(None)", true, ""),
            Self::from_prefix("Windows Default (system scheme)", true, "aero"),
            Self::from_prefix("Windows Default (large) (system scheme)", true, "aero_l"),
            Self::from_prefix("Windows Black (system scheme)", true, "black"),
            Self::from_prefix("Windows Inverted (system scheme)", true, "inv"),
        ]
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MouseHardwareDevice {
    pub name: String,
    pub device_type: String,
    pub manufacturer: String,
    pub location: String,
    pub status: String,
}

impl MouseHardwareDevice {
    pub fn default_devices() -> Vec<Self> {
        vec![
            Self {
                name: "PS/2 Compatible Mouse".to_string(),
                device_type: "Mice and other pointing devices".to_string(),
                manufacturer: "(Standard mouse types)".to_string(),
                location: "plugged into PS/2 mouse port".to_string(),
                status: "This device is working properly.".to_string(),
            },
            Self {
                name: "HID-compliant mouse".to_string(),
                device_type: "Mice and other pointing devices".to_string(),
                manufacturer: "Microsoft".to_string(),
                location: "on USB Human Interface Device".to_string(),
                status: "This device is working properly.".to_string(),
            },
        ]
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MouseSettings {
    // Buttons tab
    pub swap_buttons: bool,
    /// Double-click slider position in 0..=10 (0 = 900 ms slow, 5 = 500 ms default, 10 = 200 ms fast).
    pub double_click_speed: u32,
    pub click_lock_enabled: bool,
    /// ClickLock hold threshold in milliseconds (200..=2200, default 1200).
    pub click_lock_time_ms: u32,

    // Pointers tab
    pub selected_scheme_index: usize,
    pub pointer_shadow: bool,
    pub active_cursors: [String; CURSOR_ROLE_COUNT],

    // Pointer Options tab
    /// Win32 SPI_SETMOUSESPEED range: 1..=20 (default 10).
    pub pointer_speed: u32,
    pub enhance_pointer_precision: bool,
    pub snap_to_default_button: bool,
    pub display_pointer_trails: bool,
    /// Win32 SPI_SETMOUSETRAILS length: 2..=7 (default 7).
    pub pointer_trail_length: u32,
    pub hide_pointer_while_typing: bool,
    pub show_pointer_on_ctrl: bool,

    // Wheel tab
    pub wheel_scroll_mode: WheelScrollMode,
    /// Lines scrolled per wheel notch when `wheel_scroll_mode == WheelScrollMode::Lines` (1..=100).
    pub wheel_scroll_lines: u32,
}

impl Default for MouseSettings {
    fn default() -> Self {
        let schemes = CursorScheme::default_schemes();
        Self {
            swap_buttons: false,
            double_click_speed: 5,
            click_lock_enabled: false,
            click_lock_time_ms: 1200,
            selected_scheme_index: 1,
            pointer_shadow: true,
            active_cursors: schemes[1].cursors.clone(),
            pointer_speed: 10,
            enhance_pointer_precision: true,
            snap_to_default_button: false,
            display_pointer_trails: false,
            pointer_trail_length: 7,
            hide_pointer_while_typing: true,
            show_pointer_on_ctrl: false,
            wheel_scroll_mode: WheelScrollMode::Lines,
            wheel_scroll_lines: 3,
        }
    }
}

impl MouseSettings {
    /// Converts double-click slider step (0..=10) to Win32 double-click time in ms (900..=200).
    pub const fn double_click_time_ms(&self) -> u32 {
        let step = if self.double_click_speed > 10 {
            10
        } else {
            self.double_click_speed
        };
        900 - step * 70
    }

    /// Returns the Win32 `SPI_SETWHEELSCROLLLINES` parameter (`0xFFFF_FFFF` for one screen).
    pub const fn spi_wheel_scroll_lines(&self) -> u32 {
        match self.wheel_scroll_mode {
            WheelScrollMode::Lines => self.wheel_scroll_lines,
            WheelScrollMode::OneScreen => 0xFFFF_FFFF,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Unhandled,
}

// ============================================================================
// Live MainCplRecomp State Machine
// ============================================================================

pub struct MainCplRecomp {
    pub active_dialog: MainCplActiveDialog,
    pub active_tab: MouseTab,
    pub base_hwnd: u32,
    pub sheet_tree: RecompDialogTree,
    pub dialog_tree: RecompDialogTree,
    pub committed: MouseSettings,
    pub pending: MouseSettings,
    pub schemes: Vec<CursorScheme>,
    pub devices: Vec<MouseHardwareDevice>,
    pub selected_cursor_role: usize,
    pub selected_device: usize,
    pub test_folder_open: bool,
    pub dirty: bool,
    pub closed: bool,
    pub accepted: bool,
    pub apply_count: u32,
    pub help_requests: u32,
    pub browse_requests: u32,
    pub troubleshoot_requests: u32,
    pub device_properties_requests: u32,
    pub save_scheme_draft: String,
    pub pending_click_lock_time_ms: u32,
    pub last_spi_events: Vec<u32>,
}

impl Default for MainCplRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl MainCplRecomp {
    pub const DEFAULT_BASE_HWND: u32 = 0x0003_0000;

    pub fn new() -> Self {
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        let sheet_tree = RecompDialogTree::from_spec(
            &DLG_MOUSE_PROPSHEET,
            Self::DEFAULT_BASE_HWND,
            base_units,
        );
        let dialog_tree = RecompDialogTree::from_spec(
            &DLG_PAGE_BUTTON,
            Self::DEFAULT_BASE_HWND + 0x0100,
            base_units,
        );
        let committed = MouseSettings::default();
        let pending = committed.clone();
        let mut this = Self {
            active_dialog: MainCplActiveDialog::Buttons,
            active_tab: MouseTab::Buttons,
            base_hwnd: Self::DEFAULT_BASE_HWND,
            sheet_tree,
            dialog_tree,
            committed,
            pending,
            schemes: CursorScheme::default_schemes(),
            devices: MouseHardwareDevice::default_devices(),
            selected_cursor_role: 0,
            selected_device: 0,
            test_folder_open: false,
            dirty: false,
            closed: false,
            accepted: false,
            apply_count: 0,
            help_requests: 0,
            browse_requests: 0,
            troubleshoot_requests: 0,
            device_properties_requests: 0,
            save_scheme_draft: String::new(),
            pending_click_lock_time_ms: 1200,
            last_spi_events: Vec::new(),
        };
        this.sync_active_tree();
        this
    }

    pub fn open_dialog(&mut self, dlg: MainCplActiveDialog) {
        self.active_dialog = dlg;
        let page_base = self.base_hwnd + 0x0100;
        self.dialog_tree =
            RecompDialogTree::from_spec(dlg.spec(), page_base, DialogBaseUnits::MS_SHELL_DLG_8);
        self.sync_active_tree();
    }

    pub fn select_tab(&mut self, tab: MouseTab) {
        self.active_tab = tab;
        self.open_dialog(tab.active_dialog());
    }

    pub fn current_scheme(&self) -> &CursorScheme {
        let idx = self
            .pending
            .selected_scheme_index
            .min(self.schemes.len().saturating_sub(1));
        &self.schemes[idx]
    }

    pub fn current_device(&self) -> &MouseHardwareDevice {
        let idx = self.selected_device.min(self.devices.len().saturating_sub(1));
        &self.devices[idx]
    }

    fn set_control_checked(&mut self, control_id: u32, checked: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.checked = checked;
        }
    }

    fn set_control_enabled(&mut self, control_id: u32, enabled: bool) {
        if let Some(c) = self
            .dialog_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.enabled = enabled;
        }
    }

    fn set_sheet_enabled(&mut self, control_id: u32, enabled: bool) {
        if let Some(c) = self
            .sheet_tree
            .children
            .iter_mut()
            .find(|c| c.control_id == control_id)
        {
            c.enabled = enabled;
        }
    }

    fn mark_dirty(&mut self) {
        self.dirty = true;
        self.set_sheet_enabled(IDC_APPLY, true);
    }

    /// Synchronizes all live `RecompHwnd` control states with `self.pending`.
    pub fn sync_active_tree(&mut self) {
        self.set_sheet_enabled(IDC_APPLY, self.dirty);

        match self.active_dialog {
            MainCplActiveDialog::PropertySheet => {}
            MainCplActiveDialog::Buttons => {
                self.set_control_checked(IDC_SWAP_MOUSE_BUTTONS, self.pending.swap_buttons);
                self.set_control_checked(IDC_CHECK_CLICK_LOCK, self.pending.click_lock_enabled);
                self.set_control_enabled(
                    IDC_BUTTON_CLICK_LOCK_SETTINGS,
                    self.pending.click_lock_enabled,
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_SLIDER_DOUBLE_CLICK_SPEED,
                    format!("{}", self.pending.double_click_speed),
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_IMAGE_SWAP_MOUSE,
                    if self.pending.swap_buttons {
                        "R-Primary"
                    } else {
                        "L-Primary"
                    },
                );
                self.dialog_tree.set_dlg_item_text(
                    IDC_IMAGE_DOUBLE_CLICK_SPEED,
                    if self.test_folder_open {
                        "[Open]"
                    } else {
                        "[Closed]"
                    },
                );
            }
            MainCplActiveDialog::Pointers => {
                let scheme_name = self.current_scheme().name.clone();
                let is_system = self.current_scheme().is_system;
                self.dialog_tree
                    .set_dlg_item_text(IDC_COMBO_CURSOR_SCHEME, scheme_name);
                self.set_control_enabled(IDC_BUTTON_DELETE_SCHEME, !is_system);
                self.set_control_checked(IDC_CHECK_CURSOR_SHADOW, self.pending.pointer_shadow);
                let role_idx = self.selected_cursor_role.min(CURSOR_ROLE_COUNT - 1);
                let role_name = CURSOR_ROLE_NAMES[role_idx];
                let cursor_path = &self.pending.active_cursors[role_idx];
                self.dialog_tree.set_dlg_item_text(
                    IDC_IMAGE_CURRENT_CURSOR,
                    if cursor_path.is_empty() {
                        "(None)".to_string()
                    } else {
                        role_name.to_string()
                    },
                );
            }
            MainCplActiveDialog::PointerOptions => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_SLIDER_MOUSE_SPEED,
                    format!("{}", self.pending.pointer_speed),
                );
                self.set_control_checked(
                    IDC_CHECK_POINTER_PRECISION,
                    self.pending.enhance_pointer_precision,
                );
                self.set_control_checked(IDC_CHECK_SNAP_TO, self.pending.snap_to_default_button);
                self.set_control_checked(
                    IDC_CHECK_POINTER_TRAIL,
                    self.pending.display_pointer_trails,
                );
                self.set_control_enabled(
                    IDC_SLIDER_POINTER_TRAIL,
                    self.pending.display_pointer_trails,
                );
                self.set_control_enabled(
                    IDC_TEXT_TRAIL_SHORT,
                    self.pending.display_pointer_trails,
                );
                self.set_control_enabled(IDC_TEXT_TRAIL_LONG, self.pending.display_pointer_trails);
                self.dialog_tree.set_dlg_item_text(
                    IDC_SLIDER_POINTER_TRAIL,
                    format!("{}", self.pending.pointer_trail_length),
                );
                self.set_control_checked(
                    IDC_CHECK_HIDE_POINTER,
                    self.pending.hide_pointer_while_typing,
                );
                self.set_control_checked(IDC_CHECK_SHOW_POINTER, self.pending.show_pointer_on_ctrl);
            }
            MainCplActiveDialog::Wheel => {
                let is_lines = self.pending.wheel_scroll_mode == WheelScrollMode::Lines;
                self.set_control_checked(IDC_RADIO_WHEEL_SCROLL_LINES, is_lines);
                self.set_control_checked(IDC_RADIO_WHEEL_SCROLL_PAGE, !is_lines);
                self.set_control_enabled(IDC_EDIT_WHEEL_SCROLL_LINES, is_lines);
                self.set_control_enabled(IDC_UPDOWN_WHEEL_SCROLL_LINES, is_lines);
                self.dialog_tree.set_dlg_item_text(
                    IDC_EDIT_WHEEL_SCROLL_LINES,
                    format!("{}", self.pending.wheel_scroll_lines),
                );
            }
            MainCplActiveDialog::Hardware => {
                let dev = self.current_device().clone();
                self.dialog_tree
                    .set_dlg_item_text(IDC_HW_MANUFACTURER_VAL, dev.manufacturer);
                self.dialog_tree
                    .set_dlg_item_text(IDC_HW_LOCATION_VAL, dev.location);
                self.dialog_tree
                    .set_dlg_item_text(IDC_HW_STATUS_VAL, dev.status);
            }
            MainCplActiveDialog::SaveScheme => {
                let draft = self.save_scheme_draft.clone();
                let can_save = !draft.trim().is_empty();
                self.dialog_tree
                    .set_dlg_item_text(IDC_EDIT_SCHEME_NAME, draft);
                self.set_control_enabled(IDOK, can_save);
            }
            MainCplActiveDialog::ClickLockSettings => {
                self.dialog_tree.set_dlg_item_text(
                    IDC_SLIDER_CLICK_LOCK,
                    format!("{}", self.pending_click_lock_time_ms),
                );
            }
        }
    }

    /// Applies `self.pending` to `self.committed` and records Win32 `SPI_*` actions.
    pub fn apply_pending(&mut self) {
        self.last_spi_events.clear();
        if self.pending.swap_buttons != self.committed.swap_buttons {
            self.last_spi_events.push(SPI_SETMOUSEBUTTONSWAP);
        }
        if self.pending.double_click_speed != self.committed.double_click_speed {
            self.last_spi_events.push(SPI_SETDOUBLECLICKTIME);
        }
        if self.pending.click_lock_enabled != self.committed.click_lock_enabled {
            self.last_spi_events.push(SPI_SETMOUSECLICKLOCK);
        }
        if self.pending.click_lock_time_ms != self.committed.click_lock_time_ms {
            self.last_spi_events.push(SPI_SETMOUSECLICKLOCKTIME);
        }
        if self.pending.pointer_shadow != self.committed.pointer_shadow {
            self.last_spi_events.push(SPI_SETCURSORSHADOW);
        }
        if self.pending.pointer_speed != self.committed.pointer_speed {
            self.last_spi_events.push(SPI_SETMOUSESPEED);
        }
        if self.pending.enhance_pointer_precision != self.committed.enhance_pointer_precision {
            self.last_spi_events.push(SPI_SETMOUSE);
        }
        if self.pending.snap_to_default_button != self.committed.snap_to_default_button {
            self.last_spi_events.push(SPI_SETSNAPTODEFBUTTON);
        }
        if self.pending.display_pointer_trails != self.committed.display_pointer_trails
            || self.pending.pointer_trail_length != self.committed.pointer_trail_length
        {
            self.last_spi_events.push(SPI_SETMOUSETRAILS);
        }
        if self.pending.hide_pointer_while_typing != self.committed.hide_pointer_while_typing {
            self.last_spi_events.push(SPI_SETMOUSEVANISH);
        }
        if self.pending.show_pointer_on_ctrl != self.committed.show_pointer_on_ctrl {
            self.last_spi_events.push(SPI_SETMOUSESONAR);
        }
        if self.pending.wheel_scroll_mode != self.committed.wheel_scroll_mode
            || self.pending.wheel_scroll_lines != self.committed.wheel_scroll_lines
        {
            self.last_spi_events.push(SPI_SETWHEELSCROLLLINES);
        }

        self.committed = self.pending.clone();
        self.dirty = false;
        self.apply_count += 1;
        self.sync_active_tree();
    }

    /// Discards uncommitted edits and restores `self.pending` from `self.committed`.
    pub fn cancel_pending(&mut self) {
        self.pending = self.committed.clone();
        self.dirty = false;
        self.sync_active_tree();
    }

    pub fn set_save_scheme_name(&mut self, name: impl Into<String>) {
        self.save_scheme_draft = name.into();
        if self.active_dialog == MainCplActiveDialog::SaveScheme {
            self.sync_active_tree();
        }
    }

    pub fn set_custom_cursor(&mut self, role_index: usize, path: impl Into<String>) {
        if role_index < CURSOR_ROLE_COUNT {
            self.pending.active_cursors[role_index] = path.into();
            self.mark_dirty();
            self.sync_active_tree();
        }
    }

    pub fn set_wheel_scroll_lines_text(&mut self, text: &str) -> bool {
        if let Ok(val) = text.trim().parse::<u32>() {
            let clamped = val.clamp(1, 100);
            self.pending.wheel_scroll_lines = clamped;
            self.pending.wheel_scroll_mode = WheelScrollMode::Lines;
            self.mark_dirty();
            self.sync_active_tree();
            return true;
        }
        false
    }

    pub fn select_scheme(&mut self, index: usize) -> bool {
        if index < self.schemes.len() {
            self.pending.selected_scheme_index = index;
            self.pending.active_cursors = self.schemes[index].cursors.clone();
            self.mark_dirty();
            self.sync_active_tree();
            return true;
        }
        false
    }

    pub fn delete_selected_scheme(&mut self) -> bool {
        let idx = self.pending.selected_scheme_index;
        if idx >= self.schemes.len() || self.schemes[idx].is_system {
            return false;
        }
        self.schemes.remove(idx);
        let fallback = 0;
        self.pending.selected_scheme_index = fallback;
        self.pending.active_cursors = self.schemes[fallback].cursors.clone();
        self.mark_dirty();
        self.sync_active_tree();
        true
    }

    pub fn commit_save_scheme(&mut self) -> bool {
        let name = self.save_scheme_draft.trim().to_string();
        if name.is_empty() {
            return false;
        }
        if let Some(pos) = self
            .schemes
            .iter()
            .position(|s| s.name.eq_ignore_ascii_case(&name))
        {
            if self.schemes[pos].is_system {
                return false;
            }
            self.schemes[pos].cursors = self.pending.active_cursors.clone();
            self.pending.selected_scheme_index = pos;
        } else {
            self.schemes.push(CursorScheme {
                name,
                is_system: false,
                cursors: self.pending.active_cursors.clone(),
            });
            self.pending.selected_scheme_index = self.schemes.len() - 1;
        }
        self.mark_dirty();
        self.open_dialog(MainCplActiveDialog::Pointers);
        true
    }

    /// Dispatches an accelerator key combination against `ACCEL_MAIN_CPL`.
    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        for accel in ACCEL_MAIN_CPL {
            if accel.virt == virt && accel.key == key {
                return self.wm_command(accel.cmd as usize, 0);
            }
        }
        WndProcResult::Unhandled
    }

    /// Top-level Win32 `WndProc` / `DlgProc` dispatcher.
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_active_tree();
                WndProcResult::Handled
            }
            WM_COMMAND => self.wm_command(wparam, lparam),
            WM_NOTIFY => {
                let control_id = wparam as u32;
                let raw = lparam as u64;
                let notify_code = (raw & 0xFFFF_FFFF) as u32 as i32;
                let item_param = ((raw >> 32) & 0xFFFF_FFFF) as u32 as i32;
                self.wm_notify(control_id, notify_code, item_param)
            }
            WM_HSCROLL => {
                let scroll_code = (wparam & 0xFFFF) as u16;
                let pos = ((wparam >> 16) & 0xFFFF) as u16;
                let control_id = lparam as u32;
                self.wm_hscroll(control_id, scroll_code, pos)
            }
            WM_SIZE => {
                let w = (lparam as usize & 0xFFFF) as i16 as i32;
                let h = ((lparam as usize >> 16) & 0xFFFF) as i16 as i32;
                self.wm_size(w, h)
            }
            WM_LBUTTONDOWN => {
                let x = (lparam as u32 & 0xFFFF) as i16 as i32;
                let y = ((lparam as u32 >> 16) & 0xFFFF) as i16 as i32;
                self.wm_lbuttondown(x, y)
            }
            WM_LBUTTONDBLCLK => {
                let control_id = wparam as u32;
                if self.active_dialog == MainCplActiveDialog::Buttons
                    && control_id == IDC_IMAGE_DOUBLE_CLICK_SPEED
                {
                    self.test_folder_open = !self.test_folder_open;
                    self.sync_active_tree();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            WM_CLOSE => {
                self.cancel_pending();
                self.closed = true;
                self.accepted = false;
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_command(&mut self, wparam: usize, lparam: isize) -> WndProcResult {
        let control_id = (wparam & 0xFFFF) as u32;
        let notify_code = ((wparam >> 16) & 0xFFFF) as u16;

        // Global / sheet-level commands and accelerators
        match control_id {
            IDM_TAB_NEXT => {
                self.select_tab(self.active_tab.next());
                return WndProcResult::Handled;
            }
            IDM_TAB_PREV => {
                self.select_tab(self.active_tab.prev());
                return WndProcResult::Handled;
            }
            IDM_HELP_TOPICS | IDM_HELP_WHATS_THIS | IDHELP => {
                self.help_requests += 1;
                return WndProcResult::Handled;
            }
            IDM_SYS_CLOSE => {
                self.cancel_pending();
                self.closed = true;
                self.accepted = false;
                return WndProcResult::Handled;
            }
            IDC_APPLY => {
                if self.dirty {
                    self.apply_pending();
                }
                return WndProcResult::Handled;
            }
            _ => {}
        }

        // Modal dialog dispatch
        match self.active_dialog {
            MainCplActiveDialog::SaveScheme => {
                return match control_id {
                    IDOK => {
                        self.commit_save_scheme();
                        WndProcResult::Handled
                    }
                    IDCANCEL => {
                        self.open_dialog(MainCplActiveDialog::Pointers);
                        WndProcResult::Handled
                    }
                    IDC_EDIT_SCHEME_NAME if notify_code == EN_CHANGE => {
                        self.sync_active_tree();
                        WndProcResult::Handled
                    }
                    _ => WndProcResult::Unhandled,
                };
            }
            MainCplActiveDialog::ClickLockSettings => {
                return match control_id {
                    IDOK => {
                        self.pending.click_lock_time_ms =
                            self.pending_click_lock_time_ms.clamp(200, 2200);
                        self.mark_dirty();
                        self.open_dialog(MainCplActiveDialog::Buttons);
                        WndProcResult::Handled
                    }
                    IDCANCEL => {
                        self.open_dialog(MainCplActiveDialog::Buttons);
                        WndProcResult::Handled
                    }
                    _ => WndProcResult::Unhandled,
                };
            }
            _ => {}
        }

        // Sheet OK / Cancel when on a tab page
        if control_id == IDOK {
            if self.dirty {
                self.apply_pending();
            }
            self.closed = true;
            self.accepted = true;
            return WndProcResult::Handled;
        }
        if control_id == IDCANCEL {
            self.cancel_pending();
            self.closed = true;
            self.accepted = false;
            return WndProcResult::Handled;
        }

        // Page-specific WM_COMMAND dispatch
        match (self.active_dialog, control_id) {
            // Buttons tab
            (MainCplActiveDialog::Buttons, IDC_SWAP_MOUSE_BUTTONS) => {
                self.pending.swap_buttons = !self.pending.swap_buttons;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Buttons, IDC_IMAGE_DOUBLE_CLICK_SPEED) => {
                self.test_folder_open = !self.test_folder_open;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Buttons, IDC_CHECK_CLICK_LOCK) => {
                self.pending.click_lock_enabled = !self.pending.click_lock_enabled;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Buttons, IDC_BUTTON_CLICK_LOCK_SETTINGS) => {
                if self.pending.click_lock_enabled {
                    self.pending_click_lock_time_ms = self.pending.click_lock_time_ms;
                    self.open_dialog(MainCplActiveDialog::ClickLockSettings);
                }
                WndProcResult::Handled
            }

            // Pointers tab
            (MainCplActiveDialog::Pointers, IDC_COMBO_CURSOR_SCHEME)
                if notify_code == CBN_SELCHANGE =>
            {
                let idx = lparam.max(0) as usize;
                self.select_scheme(idx);
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Pointers, IDC_LISTBOX_CURSOR)
                if notify_code == LBN_SELCHANGE =>
            {
                let idx = (lparam.max(0) as usize).min(CURSOR_ROLE_COUNT - 1);
                self.selected_cursor_role = idx;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Pointers, IDC_LISTBOX_CURSOR) if notify_code == LBN_DBLCLK => {
                self.browse_requests += 1;
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Pointers, IDC_CHECK_CURSOR_SHADOW)
            | (MainCplActiveDialog::Pointers, IDM_PTR_TOGGLE_SHADOW) => {
                self.pending.pointer_shadow = !self.pending.pointer_shadow;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Pointers, IDC_BUTTON_SAVEAS_SCHEME)
            | (MainCplActiveDialog::Pointers, IDM_PTR_SAVE_SCHEME) => {
                self.save_scheme_draft = self.current_scheme().name.clone();
                self.open_dialog(MainCplActiveDialog::SaveScheme);
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Pointers, IDC_BUTTON_DELETE_SCHEME)
            | (MainCplActiveDialog::Pointers, IDM_PTR_DELETE_SCHEME) => {
                self.delete_selected_scheme();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Pointers, IDC_BUTTON_USE_DEFAULT_CURSOR)
            | (MainCplActiveDialog::Pointers, IDM_PTR_USE_DEFAULT) => {
                let role = self.selected_cursor_role.min(CURSOR_ROLE_COUNT - 1);
                let default_cursor = self.schemes[1].cursors[role].clone();
                self.pending.active_cursors[role] = default_cursor;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Pointers, IDC_BUTTON_BROWSE_CURSOR)
            | (MainCplActiveDialog::Pointers, IDM_PTR_BROWSE) => {
                self.browse_requests += 1;
                WndProcResult::Handled
            }

            // Pointer Options tab
            (MainCplActiveDialog::PointerOptions, IDC_CHECK_POINTER_PRECISION) => {
                self.pending.enhance_pointer_precision = !self.pending.enhance_pointer_precision;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::PointerOptions, IDC_CHECK_SNAP_TO) => {
                self.pending.snap_to_default_button = !self.pending.snap_to_default_button;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::PointerOptions, IDC_CHECK_POINTER_TRAIL) => {
                self.pending.display_pointer_trails = !self.pending.display_pointer_trails;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::PointerOptions, IDC_CHECK_HIDE_POINTER) => {
                self.pending.hide_pointer_while_typing = !self.pending.hide_pointer_while_typing;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::PointerOptions, IDC_CHECK_SHOW_POINTER) => {
                self.pending.show_pointer_on_ctrl = !self.pending.show_pointer_on_ctrl;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Wheel tab
            (MainCplActiveDialog::Wheel, IDC_RADIO_WHEEL_SCROLL_LINES) => {
                self.pending.wheel_scroll_mode = WheelScrollMode::Lines;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Wheel, IDC_RADIO_WHEEL_SCROLL_PAGE) => {
                self.pending.wheel_scroll_mode = WheelScrollMode::OneScreen;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Wheel, IDC_EDIT_WHEEL_SCROLL_LINES)
                if notify_code == EN_CHANGE =>
            {
                let lines = (lparam.max(1) as u32).clamp(1, 100);
                self.pending.wheel_scroll_lines = lines;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }

            // Hardware tab
            (MainCplActiveDialog::Hardware, IDC_HW_TROUBLESHOOT) => {
                self.troubleshoot_requests += 1;
                WndProcResult::Handled
            }
            (MainCplActiveDialog::Hardware, IDC_HW_PROPERTIES) => {
                self.device_properties_requests += 1;
                WndProcResult::Handled
            }

            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, notify_code: i32, item_param: i32) -> WndProcResult {
        match (control_id, notify_code) {
            (IDC_PROPSHEET_TAB, TCN_SELCHANGE) => {
                if let Some(tab) = MouseTab::from_index(item_param.max(0) as usize) {
                    self.select_tab(tab);
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (_, PSN_APPLY) => {
                self.apply_pending();
                WndProcResult::Handled
            }
            (_, PSN_RESET) => {
                self.cancel_pending();
                WndProcResult::Handled
            }
            (IDC_HW_DEVICES_LIST, LVN_ITEMCHANGED) => {
                let idx = item_param.max(0) as usize;
                if idx < self.devices.len() {
                    self.selected_device = idx;
                    self.sync_active_tree();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (IDC_UPDOWN_WHEEL_SCROLL_LINES, UDN_DELTAPOS) => {
                if self.active_dialog == MainCplActiveDialog::Wheel {
                    let next = (self.pending.wheel_scroll_lines as i32 + item_param).clamp(1, 100);
                    self.pending.wheel_scroll_lines = next as u32;
                    self.pending.wheel_scroll_mode = WheelScrollMode::Lines;
                    self.mark_dirty();
                    self.sync_active_tree();
                    return WndProcResult::Handled;
                }
                WndProcResult::Unhandled
            }
            (
                IDC_SLIDER_DOUBLE_CLICK_SPEED
                | IDC_SLIDER_MOUSE_SPEED
                | IDC_SLIDER_POINTER_TRAIL
                | IDC_SLIDER_CLICK_LOCK,
                NM_RELEASEDCAPTURE,
            ) => {
                self.sync_active_tree();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_hscroll(&mut self, control_id: u32, scroll_code: u16, pos: u16) -> WndProcResult {
        match (self.active_dialog, control_id) {
            (MainCplActiveDialog::Buttons, IDC_SLIDER_DOUBLE_CLICK_SPEED) => {
                let cur = self.pending.double_click_speed;
                let next = apply_trackbar_step(cur, 0, 10, 1, 2, scroll_code, pos as u32);
                self.pending.double_click_speed = next;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::PointerOptions, IDC_SLIDER_MOUSE_SPEED) => {
                let cur = self.pending.pointer_speed;
                let next = apply_trackbar_step(cur, 1, 20, 1, 2, scroll_code, pos as u32);
                self.pending.pointer_speed = next;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::PointerOptions, IDC_SLIDER_POINTER_TRAIL) => {
                if !self.pending.display_pointer_trails {
                    return WndProcResult::Handled;
                }
                let cur = self.pending.pointer_trail_length;
                let next = apply_trackbar_step(cur, 2, 7, 1, 1, scroll_code, pos as u32);
                self.pending.pointer_trail_length = next;
                self.mark_dirty();
                self.sync_active_tree();
                WndProcResult::Handled
            }
            (MainCplActiveDialog::ClickLockSettings, IDC_SLIDER_CLICK_LOCK) => {
                let cur = self.pending_click_lock_time_ms;
                let next = apply_trackbar_step(cur, 200, 2200, 100, 400, scroll_code, pos as u32);
                self.pending_click_lock_time_ms = next;
                self.sync_active_tree();
                WndProcResult::Handled
            }
            _ => WndProcResult::Unhandled,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> WndProcResult {
        if width <= 0 || height <= 0 {
            return WndProcResult::Unhandled;
        }
        self.dialog_tree.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        self.sheet_tree.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        // Reflow SysTabControl32 and bottom action buttons on the property sheet host
        for c in &mut self.sheet_tree.children {
            match c.control_id {
                IDC_PROPSHEET_TAB => {
                    c.rect = PxRect {
                        x: 8,
                        y: 8,
                        w: (width - 16).max(60),
                        h: (height - 46).max(60),
                    };
                }
                IDOK => {
                    c.rect.x = (width - 236).max(8);
                    c.rect.y = (height - 30).max(8);
                }
                IDCANCEL => {
                    c.rect.x = (width - 158).max(8);
                    c.rect.y = (height - 30).max(8);
                }
                IDC_APPLY => {
                    c.rect.x = (width - 80).max(8);
                    c.rect.y = (height - 30).max(8);
                }
                _ => {}
            }
        }
        // Reflow list controls on Hardware / Pointers tabs
        for c in &mut self.dialog_tree.children {
            if c.control_id == IDC_LISTBOX_CURSOR || c.control_id == IDC_HW_DEVICES_LIST {
                c.rect.w = (width - c.rect.x * 2).max(40);
            }
        }
        WndProcResult::Handled
    }

    fn is_modal_dialog(&self) -> bool {
        matches!(
            self.active_dialog,
            MainCplActiveDialog::SaveScheme | MainCplActiveDialog::ClickLockSettings
        )
    }

    fn page_origin(&self) -> (i32, i32) {
        if self.is_modal_dialog() || self.active_dialog == MainCplActiveDialog::PropertySheet {
            return (0, 0);
        }
        if let Some(tab) = self
            .sheet_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_PROPSHEET_TAB)
        {
            (tab.rect.x + 4, tab.rect.y + 22)
        } else {
            (10, 28)
        }
    }

    /// Handles left mouse clicks on PropertySheet tabs, OK/Cancel/Apply, and active page controls.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32) -> WndProcResult {
        if !self.is_modal_dialog() {
            // 1. PropertySheet tab strip hit-test
            if let Some(tab_ctrl) = self
                .sheet_tree
                .children
                .iter()
                .find(|c| c.control_id == IDC_PROPSHEET_TAB && c.visible)
            {
                let r = tab_ctrl.rect;
                let tab_w = (r.w / 5).max(40);
                for (idx, tab) in MouseTab::ALL.iter().enumerate() {
                    let tr = PxRect {
                        x: r.x + (idx as i32) * tab_w,
                        y: r.y,
                        w: tab_w - 2,
                        h: 20,
                    };
                    if tr.contains(x, y) {
                        self.select_tab(*tab);
                        return WndProcResult::Handled;
                    }
                }
            }

            // 2. PropertySheet bottom OK / Cancel / Apply buttons
            let sheet_hit = self
                .sheet_tree
                .children
                .iter()
                .rev()
                .find(|c| {
                    c.visible
                        && c.enabled
                        && c.control_id != IDC_PROPSHEET_TAB
                        && c.rect.contains(x, y)
                })
                .map(|c| c.control_id);
            if let Some(cid) = sheet_hit {
                return self.wm_command(cid as usize, 0);
            }
        }

        // 3. Active tab page or modal dialog controls
        let (ox, oy) = self.page_origin();
        let px = x - ox;
        let py = y - oy;

        let hit = self
            .dialog_tree
            .children
            .iter()
            .rev()
            .find(|c| {
                if !c.visible || !c.enabled {
                    return false;
                }
                if c.class_name == "BUTTON" && (c.style & 0x000F) == BS_GROUPBOX {
                    return false;
                }
                if c.class_name == "STATIC" && c.control_id != IDC_IMAGE_DOUBLE_CLICK_SPEED {
                    return false;
                }
                let rect = if c.class_name == "COMBOBOX" {
                    PxRect {
                        x: c.rect.x,
                        y: c.rect.y,
                        w: c.rect.w,
                        h: 20,
                    }
                } else {
                    c.rect
                };
                rect.contains(px, py)
            })
            .map(|c| (c.control_id, c.class_name, c.rect));

        let Some((cid, class_name, rect)) = hit else {
            return WndProcResult::Unhandled;
        };

        match class_name {
            "MSCTLS_TRACKBAR32" => {
                let (min_v, max_v) = match cid {
                    IDC_SLIDER_DOUBLE_CLICK_SPEED => (0u32, 10u32),
                    IDC_SLIDER_MOUSE_SPEED => (1u32, 20u32),
                    IDC_SLIDER_POINTER_TRAIL => (2u32, 7u32),
                    IDC_SLIDER_CLICK_LOCK => (200u32, 2200u32),
                    _ => (0u32, 10u32),
                };
                let usable = (rect.w - 14).max(1);
                let rel = (px - (rect.x + 7)).clamp(0, usable) as u32;
                let pos = min_v + (rel * (max_v - min_v) + (usable as u32) / 2) / (usable as u32);
                self.wm_hscroll(cid, TB_THUMBPOSITION, pos as u16)
            }
            "COMBOBOX" if cid == IDC_COMBO_CURSOR_SCHEME => {
                let next = if self.schemes.is_empty() {
                    0
                } else {
                    (self.pending.selected_scheme_index + 1) % self.schemes.len()
                };
                let wp = ((CBN_SELCHANGE as usize) << 16) | (cid as usize);
                self.wm_command(wp, next as isize)
            }
            "LISTBOX" if cid == IDC_LISTBOX_CURSOR => {
                let row = ((py - (rect.y + 2)).max(0) / 16) as usize;
                let clamped = row.min(CURSOR_ROLE_COUNT.saturating_sub(1));
                let wp = ((LBN_SELCHANGE as usize) << 16) | (cid as usize);
                self.wm_command(wp, clamped as isize)
            }
            "SysListView32" if cid == IDC_HW_DEVICES_LIST => {
                let header_h = 18;
                let row = ((py - (rect.y + 1 + header_h)).max(0) / 16) as usize;
                if row < self.devices.len() {
                    self.wm_notify(IDC_HW_DEVICES_LIST, LVN_ITEMCHANGED, row as i32)
                } else {
                    WndProcResult::Handled
                }
            }
            _ => {
                let wp = ((BN_CLICKED as usize) << 16) | (cid as usize);
                self.wm_command(wp, 0)
            }
        }
    }

    /// Renders the active `main.cpl` dialog and its live Win32 controls to an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&XP_DIALOG_BG_RGBA);
        }

        // Draw PropertySheet host frame (tabs + white face + OK/Cancel/Apply) on tab pages
        if !self.is_modal_dialog() {
            for c in &self.sheet_tree.children {
                if !c.visible {
                    continue;
                }
                if c.control_id == IDC_PROPSHEET_TAB {
                    let body = PxRect {
                        x: c.rect.x,
                        y: c.rect.y + 20,
                        w: c.rect.w,
                        h: (c.rect.h - 20).max(1),
                    };
                    fill_rect(&mut buf, w, h, body, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_border(&mut buf, w, h, body, [0x91, 0x9B, 0x9C, 0xFF]);
                    self.render_tab_strip(&mut buf, w, h, c.rect);
                } else if c.class_name == "BUTTON" {
                    self.render_push_button(&mut buf, w, h, c.rect, &c.text, c.enabled);
                }
            }
        }

        if self.active_dialog == MainCplActiveDialog::PropertySheet {
            return buf;
        }

        let (ox, oy) = self.page_origin();
        let page_bg = if self.is_modal_dialog() {
            XP_DIALOG_BG_RGBA
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };

        for c in &self.dialog_tree.children {
            if !c.visible {
                continue;
            }
            let r = PxRect {
                x: c.rect.x + ox,
                y: c.rect.y + oy,
                w: c.rect.w,
                h: c.rect.h,
            };
            match c.class_name {
                "BUTTON" => {
                    let kind = c.style & 0x000F;
                    if kind == BS_GROUPBOX {
                        self.render_groupbox(&mut buf, w, h, r, &c.text, page_bg);
                    } else if kind == BS_CHECKBOX {
                        self.render_checkbox(&mut buf, w, h, r, &c.text, c.checked, c.enabled);
                    } else if kind == BS_RADIOBUTTON {
                        self.render_radio(&mut buf, w, h, r, &c.text, c.checked, c.enabled);
                    } else {
                        self.render_push_button(&mut buf, w, h, r, &c.text, c.enabled);
                    }
                }
                "STATIC" => {
                    if c.control_id == IDC_IMAGE_DOUBLE_CLICK_SPEED {
                        let bg = if self.test_folder_open {
                            [0xFD, 0xE7, 0x8F, 0xFF]
                        } else {
                            [0xEC, 0xE9, 0xD8, 0xFF]
                        };
                        fill_rect(&mut buf, w, h, r, bg);
                        draw_border(&mut buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
                        let lbl = if self.test_folder_open { "Open" } else { "Closed" };
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 4,
                            r.y + (r.h / 2 - 5).max(2),
                            lbl,
                            [0x00, 0x00, 0x00, 0xFF],
                            TextStyle::regular(11.0),
                            r.x + r.w - 2,
                        );
                    } else if !c.text.is_empty() {
                        let clean = c.text.replace('&', "");
                        let col = if c.enabled {
                            [0x00, 0x00, 0x00, 0xFF]
                        } else {
                            [0x80, 0x80, 0x80, 0xFF]
                        };
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x,
                            r.y + 1,
                            &clean,
                            col,
                            TextStyle::regular(11.0),
                            r.x + r.w,
                        );
                    }
                }
                "EDIT" => {
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_border(&mut buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
                    if !c.text.is_empty() {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 4,
                            r.y + 3,
                            &c.text,
                            [0x00, 0x00, 0x00, 0xFF],
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                    }
                }
                "MSCTLS_TRACKBAR32" => self.render_trackbar(&mut buf, w, h, c.control_id, r),
                "COMBOBOX" => self.render_combobox(&mut buf, w, h, r, &c.text),
                "LISTBOX" if c.control_id == IDC_LISTBOX_CURSOR => {
                    self.render_cursor_listbox(&mut buf, w, h, r);
                }
                "SysListView32" if c.control_id == IDC_HW_DEVICES_LIST => {
                    self.render_hardware_listview(&mut buf, w, h, r);
                }
                "SysTabControl32" if c.control_id == IDC_PROPSHEET_TAB => {
                    self.render_tab_strip(&mut buf, w, h, r);
                }
                _ => {}
            }
        }

        buf
    }

    fn render_push_button(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        text: &str,
        enabled: bool,
    ) {
        fill_rect(buf, w, h, r, [0xE4, 0xE1, 0xD5, 0xFF]);
        draw_border(buf, w, h, r, [0x70, 0x70, 0x70, 0xFF]);
        let clean = text.replace('&', "");
        let tx = r.x + ((r.w - (clean.len() as i32 * 6)) / 2).max(3);
        let ty = r.y + ((r.h - 11) / 2).max(1);
        let fg = if enabled {
            [0x00, 0x00, 0x00, 0xFF]
        } else {
            [0x88, 0x84, 0x7C, 0xFF]
        };
        draw_text_rgba32(buf, w, tx, ty, &clean, fg, TextStyle::regular(11.0), r.x + r.w - 2);
    }

    fn render_groupbox(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        text: &str,
        bg: [u8; 4],
    ) {
        let frame = PxRect {
            x: r.x,
            y: r.y + 6,
            w: r.w,
            h: (r.h - 6).max(2),
        };
        draw_border(buf, w, h, frame, [0xD0, 0xCE, 0xBF, 0xFF]);
        let clean = text.replace('&', "");
        if !clean.is_empty() {
            let lbl_w = (clean.len() as i32 * 6 + 8).min(r.w - 12).max(12);
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: r.x + 8,
                    y: r.y,
                    w: lbl_w,
                    h: 12,
                },
                bg,
            );
            draw_text_rgba32(
                buf,
                w,
                r.x + 11,
                r.y,
                &clean,
                [0x00, 0x46, 0xD5, 0xFF],
                TextStyle::regular(11.0),
                r.x + r.w - 4,
            );
        }
    }

    fn render_checkbox(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        text: &str,
        checked: bool,
        enabled: bool,
    ) {
        let bx = PxRect {
            x: r.x,
            y: r.y + 1,
            w: 13,
            h: 13,
        };
        fill_rect(buf, w, h, bx, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, bx, [0x1C, 0x51, 0x80, 0xFF]);
        if checked {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: bx.x + 3,
                    y: bx.y + 3,
                    w: 7,
                    h: 7,
                },
                [0x21, 0xA1, 0x21, 0xFF],
            );
        }
        let clean = text.replace('&', "");
        let fg = if enabled {
            [0x00, 0x00, 0x00, 0xFF]
        } else {
            [0x80, 0x80, 0x80, 0xFF]
        };
        draw_text_rgba32(
            buf,
            w,
            r.x + 18,
            r.y + 1,
            &clean,
            fg,
            TextStyle::regular(11.0),
            r.x + r.w,
        );
    }

    fn render_radio(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        r: PxRect,
        text: &str,
        checked: bool,
        enabled: bool,
    ) {
        let bx = PxRect {
            x: r.x,
            y: r.y + 1,
            w: 12,
            h: 12,
        };
        fill_rect(buf, w, h, bx, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, bx, [0x1C, 0x51, 0x80, 0xFF]);
        if checked {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x: bx.x + 3,
                    y: bx.y + 3,
                    w: 6,
                    h: 6,
                },
                [0x21, 0xA1, 0x21, 0xFF],
            );
        }
        let clean = text.replace('&', "");
        let fg = if enabled {
            [0x00, 0x00, 0x00, 0xFF]
        } else {
            [0x80, 0x80, 0x80, 0xFF]
        };
        draw_text_rgba32(
            buf,
            w,
            r.x + 17,
            r.y + 1,
            &clean,
            fg,
            TextStyle::regular(11.0),
            r.x + r.w,
        );
    }

    fn render_trackbar(&self, buf: &mut [u8], w: usize, h: usize, control_id: u32, r: PxRect) {
        let (val, min_v, max_v, enabled) = match control_id {
            IDC_SLIDER_DOUBLE_CLICK_SPEED => (self.pending.double_click_speed, 0, 10, true),
            IDC_SLIDER_MOUSE_SPEED => (self.pending.pointer_speed, 1, 20, true),
            IDC_SLIDER_POINTER_TRAIL => (
                self.pending.pointer_trail_length,
                2,
                7,
                self.pending.display_pointer_trails,
            ),
            IDC_SLIDER_CLICK_LOCK => (self.pending_click_lock_time_ms, 200, 2200, true),
            _ => (0, 0, 10, true),
        };
        let track_y = r.y + r.h / 2 - 2;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 4,
                y: track_y,
                w: (r.w - 8).max(4),
                h: 4,
            },
            [0xB0, 0xAC, 0xA4, 0xFF],
        );
        let span = (max_v - min_v).max(1);
        let clamped = val.clamp(min_v, max_v) - min_v;
        let usable = (r.w - 14).max(1);
        let thumb_x = r.x + 3 + ((clamped as i32) * usable) / (span as i32);
        let thumb_col = if enabled {
            [0x31, 0x6A, 0xC5, 0xFF]
        } else {
            [0xA0, 0x9C, 0x94, 0xFF]
        };
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: thumb_x,
                y: r.y + 2,
                w: 8,
                h: (r.h - 4).max(6),
            },
            thumb_col,
        );
    }

    fn render_combobox(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect, text: &str) {
        let box_rect = PxRect {
            x: r.x,
            y: r.y,
            w: r.w,
            h: 20,
        };
        fill_rect(buf, w, h, box_rect, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, box_rect, [0x7F, 0x9D, 0xB9, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            box_rect.x + 4,
            box_rect.y + 4,
            text,
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(11.0),
            box_rect.x + box_rect.w - 18,
        );
    }

    fn render_cursor_listbox(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
        let row_h = 16;
        for (idx, role_name) in CURSOR_ROLE_NAMES.iter().enumerate() {
            let ry = r.y + 2 + (idx as i32) * row_h;
            if ry + row_h >= r.y + r.h {
                break;
            }
            let selected = idx == self.selected_cursor_role;
            if selected {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 2,
                        y: ry,
                        w: (r.w - 4).max(0),
                        h: row_h,
                    },
                    [0x31, 0x6A, 0xC5, 0xFF],
                );
            }
            let fg = if selected {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x00, 0x00, 0x00, 0xFF]
            };
            draw_text_rgba32(
                buf,
                w,
                r.x + 6,
                ry + 2,
                role_name,
                fg,
                TextStyle::regular(11.0),
                r.x + r.w - 4,
            );
        }
    }

    fn render_hardware_listview(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border(buf, w, h, r, [0x7F, 0x9D, 0xB9, 0xFF]);
        let header_h = 18;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 1,
                y: r.y + 1,
                w: (r.w - 2).max(0),
                h: header_h,
            },
            [0xE4, 0xE1, 0xD5, 0xFF],
        );
        draw_text_rgba32(
            buf,
            w,
            r.x + 6,
            r.y + 4,
            "Name                    Type",
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(11.0),
            r.x + r.w - 4,
        );
        let row_h = 16;
        for (idx, dev) in self.devices.iter().enumerate() {
            let ry = r.y + 1 + header_h + (idx as i32) * row_h;
            if ry + row_h >= r.y + r.h {
                break;
            }
            let selected = idx == self.selected_device;
            if selected {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: r.x + 2,
                        y: ry,
                        w: (r.w - 4).max(0),
                        h: row_h,
                    },
                    [0x31, 0x6A, 0xC5, 0xFF],
                );
            }
            let fg = if selected {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x00, 0x00, 0x00, 0xFF]
            };
            let line = format!("{} | {}", dev.name, dev.device_type);
            draw_text_rgba32(
                buf,
                w,
                r.x + 6,
                ry + 2,
                &line,
                fg,
                TextStyle::regular(11.0),
                r.x + r.w - 4,
            );
        }
    }

    fn render_tab_strip(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        draw_border(buf, w, h, r, [0x91, 0x9B, 0x9C, 0xFF]);
        let tab_w = (r.w / 5).max(40);
        for (idx, tab) in MouseTab::ALL.iter().enumerate() {
            let tx = r.x + (idx as i32) * tab_w;
            let active = *tab == self.active_tab;
            let bg = if active {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0xE4, 0xE1, 0xD5, 0xFF]
            };
            let tr = PxRect {
                x: tx,
                y: r.y,
                w: tab_w - 2,
                h: 20,
            };
            fill_rect(buf, w, h, tr, bg);
            draw_border(buf, w, h, tr, [0x91, 0x9B, 0x9C, 0xFF]);
            draw_text_rgba32(
                buf,
                w,
                tr.x + 4,
                tr.y + 4,
                tab.label(),
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                tr.x + tr.w - 2,
            );
        }
    }
}

fn apply_trackbar_step(
    current: u32,
    min_v: u32,
    max_v: u32,
    line_step: u32,
    page_step: u32,
    scroll_code: u16,
    pos: u32,
) -> u32 {
    let raw = match scroll_code {
        TB_LINEUP => current.saturating_sub(line_step),
        TB_LINEDOWN => current.saturating_add(line_step),
        TB_PAGEUP => current.saturating_sub(page_step),
        TB_PAGEDOWN => current.saturating_add(page_step),
        TB_THUMBPOSITION | TB_THUMBTRACK => pos,
        TB_TOP => min_v,
        TB_BOTTOM => max_v,
        _ => current,
    };
    raw.clamp(min_v, max_v)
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

fn draw_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x,
            y: r.y + r.h - 1,
            w: r.w,
            h: 1,
        },
        col,
    );
    fill_rect(
        buf,
        w,
        h,
        PxRect {
            x: r.x + r.w - 1,
            y: r.y,
            w: 1,
            h: r.h,
        },
        col,
    );
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn make_wparam(lo: u16, hi: u16) -> usize {
        (lo as usize) | ((hi as usize) << 16)
    }

    fn make_lparam(lo: i16, hi: i16) -> isize {
        ((lo as u16 as usize) | ((hi as u16 as usize) << 16)) as isize
    }

    fn make_notify_lparam(notify_code: i32, item_param: i32) -> isize {
        let lo = (notify_code as u32) as u64;
        let hi = (item_param as u32) as u64;
        (lo | (hi << 32)) as isize
    }

    #[test]
    fn embedded_resource_counts_match_metadata() {
        assert_eq!(MAIN_CPL_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(MAIN_CPL_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_MAIN_CPL.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_MOUSE_PROPSHEET.controls.len(), 4);
        assert_eq!(DLG_PAGE_BUTTON.controls.len(), 14);
        assert_eq!(DLG_PAGE_POINTER.controls.len(), 10);
        assert_eq!(DLG_PAGE_OPTION.controls.len(), 20);
        assert_eq!(DLG_PAGE_WHEEL.controls.len(), 7);
        assert_eq!(DLG_PAGE_HARDWARE.controls.len(), 11);
        assert_eq!(DLG_CURSOR_SCHEME_SAVEAS.controls.len(), 4);
        assert_eq!(DLG_CLICK_LOCK.controls.len(), 7);

        assert_eq!(MENU_MOUSE_SYSTEM.len(), 2);
        assert_eq!(MENU_SYSTEM_ITEMS.len(), 4);
        assert_eq!(MENU_HELP_ITEMS.len(), 2);
        assert_eq!(MENU_POINTER_CONTEXT.len(), 7);
        assert_eq!(CURSOR_ROLE_NAMES.len(), 15);
    }

    #[test]
    fn all_dialogs_instantiate_in_exact_hwnd_order() {
        let base_hwnd = 0x0003_0000;
        let base_units = DialogBaseUnits::MS_SHELL_DLG_8;
        for spec in MAIN_CPL_DIALOGS {
            let tree = RecompDialogTree::from_spec(spec, base_hwnd, base_units);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.root_hwnd, base_hwnd);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (child, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(child.hwnd, base_hwnd + 1 + idx as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
                assert_eq!(child.style, ctrl.style);
            }
        }
    }

    #[test]
    fn buttons_tab_swap_double_click_and_clicklock_modal() {
        let mut cpl = MainCplRecomp::new();
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::Buttons);
        assert!(!cpl.pending.swap_buttons);
        assert!(!cpl.dirty);

        // Toggle primary/secondary mouse buttons
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_SWAP_MOUSE_BUTTONS as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.swap_buttons);
        assert!(cpl.dirty);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_IMAGE_SWAP_MOUSE),
            Some("R-Primary")
        );

        // Adjust double-click speed trackbar via WM_HSCROLL
        assert_eq!(
            cpl.wnd_proc(
                WM_HSCROLL,
                make_wparam(TB_THUMBPOSITION, 8),
                IDC_SLIDER_DOUBLE_CLICK_SPEED as isize,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.double_click_speed, 8);
        assert_eq!(cpl.pending.double_click_time_ms(), 340);

        // Double-click test folder toggles open/closed state
        assert!(!cpl.test_folder_open);
        assert_eq!(
            cpl.wnd_proc(WM_LBUTTONDBLCLK, IDC_IMAGE_DOUBLE_CLICK_SPEED as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.test_folder_open);
        assert_eq!(
            cpl.dialog_tree
                .get_dlg_item_text(IDC_IMAGE_DOUBLE_CLICK_SPEED),
            Some("[Open]")
        );

        // Enable ClickLock and open ClickLock Settings modal
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_CHECK_CLICK_LOCK as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.click_lock_enabled);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_BUTTON_CLICK_LOCK_SETTINGS as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::ClickLockSettings);

        // Slide ClickLock time to 600 ms and accept with IDOK
        assert_eq!(
            cpl.wnd_proc(
                WM_HSCROLL,
                make_wparam(TB_THUMBPOSITION, 600),
                IDC_SLIDER_CLICK_LOCK as isize,
            ),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::Buttons);
        assert_eq!(cpl.pending.click_lock_time_ms, 600);

        // Apply commits all pending settings and records SPI_* events
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_APPLY as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.dirty);
        assert_eq!(cpl.apply_count, 1);
        assert!(cpl.committed.swap_buttons);
        assert_eq!(cpl.committed.double_click_speed, 8);
        assert!(cpl.committed.click_lock_enabled);
        assert_eq!(cpl.committed.click_lock_time_ms, 600);
        assert!(cpl.last_spi_events.contains(&SPI_SETMOUSEBUTTONSWAP));
        assert!(cpl.last_spi_events.contains(&SPI_SETDOUBLECLICKTIME));
        assert!(cpl.last_spi_events.contains(&SPI_SETMOUSECLICKLOCK));
        assert!(cpl.last_spi_events.contains(&SPI_SETMOUSECLICKLOCKTIME));
    }

    #[test]
    fn pointers_tab_scheme_selection_save_delete_and_shadow() {
        let mut cpl = MainCplRecomp::new();

        // Switch to Pointers tab via WM_NOTIFY TCN_SELCHANGE
        assert_eq!(
            cpl.wnd_proc(
                WM_NOTIFY,
                IDC_PROPSHEET_TAB as usize,
                make_notify_lparam(TCN_SELCHANGE, MouseTab::Pointers.index() as i32),
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::Pointers);
        assert_eq!(cpl.active_tab, MouseTab::Pointers);

        // Select "Windows Black (system scheme)" (index 3) via CBN_SELCHANGE
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_COMBO_CURSOR_SCHEME as u16, CBN_SELCHANGE),
                3,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.selected_scheme_index, 3);
        assert!(cpl.pending.active_cursors[0].contains("black_arrow.cur"));

        // System schemes cannot be deleted
        let count_before = cpl.schemes.len();
        assert!(!cpl.delete_selected_scheme());
        assert_eq!(cpl.schemes.len(), count_before);

        // Customize Normal Select cursor and save as a new user scheme
        cpl.set_custom_cursor(0, "C:\\Cursors\\custom_arrow.cur");
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_BUTTON_SAVEAS_SCHEME as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::SaveScheme);
        cpl.set_save_scheme_name("My Custom Scheme");
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::Pointers);
        assert_eq!(cpl.schemes.len(), count_before + 1);
        assert_eq!(cpl.current_scheme().name, "My Custom Scheme");
        assert!(!cpl.current_scheme().is_system);

        // Delete the user scheme via WM_COMMAND
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_BUTTON_DELETE_SCHEME as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.schemes.len(), count_before);

        // Toggle pointer shadow and select Busy role (index 3)
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_CHECK_CURSOR_SHADOW as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.pointer_shadow);
        assert_eq!(
            cpl.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_LISTBOX_CURSOR as u16, LBN_SELCHANGE),
                3,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.selected_cursor_role, 3);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_BUTTON_USE_DEFAULT_CURSOR as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.active_cursors[3].contains("aero_wait.cur"));
    }

    #[test]
    fn pointer_options_tab_speed_precision_snap_and_visibility() {
        let mut cpl = MainCplRecomp::new();
        cpl.select_tab(MouseTab::PointerOptions);
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::PointerOptions);

        // Set pointer speed to 16
        assert_eq!(
            cpl.wnd_proc(
                WM_HSCROLL,
                make_wparam(TB_THUMBPOSITION, 16),
                IDC_SLIDER_MOUSE_SPEED as isize,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.pointer_speed, 16);

        // Toggle precision, Snap To, pointer trails, hide while typing, show on CTRL
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_CHECK_POINTER_PRECISION as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.enhance_pointer_precision);

        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_CHECK_SNAP_TO as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.snap_to_default_button);

        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_CHECK_POINTER_TRAIL as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.display_pointer_trails);

        // Adjust pointer trail length to 4
        assert_eq!(
            cpl.wnd_proc(
                WM_HSCROLL,
                make_wparam(TB_THUMBPOSITION, 4),
                IDC_SLIDER_POINTER_TRAIL as isize,
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.pointer_trail_length, 4);

        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_CHECK_HIDE_POINTER as usize, 0),
            WndProcResult::Handled
        );
        assert!(!cpl.pending.hide_pointer_while_typing);

        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_CHECK_SHOW_POINTER as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.show_pointer_on_ctrl);

        // Commit via PSN_APPLY
        assert_eq!(
            cpl.wm_notify(0, PSN_APPLY, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.committed.pointer_speed, 16);
        assert!(cpl.committed.snap_to_default_button);
        assert!(cpl.committed.display_pointer_trails);
        assert_eq!(cpl.committed.pointer_trail_length, 4);
        assert!(cpl.committed.show_pointer_on_ctrl);
        assert!(cpl.last_spi_events.contains(&SPI_SETMOUSESPEED));
        assert!(cpl.last_spi_events.contains(&SPI_SETSNAPTODEFBUTTON));
        assert!(cpl.last_spi_events.contains(&SPI_SETMOUSETRAILS));
        assert!(cpl.last_spi_events.contains(&SPI_SETMOUSESONAR));
    }

    #[test]
    fn wheel_and_hardware_tabs_dispatch() {
        let mut cpl = MainCplRecomp::new();
        cpl.select_tab(MouseTab::Wheel);
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::Wheel);
        assert_eq!(cpl.pending.wheel_scroll_lines, 3);

        // Increment wheel scroll lines via UDN_DELTAPOS
        assert_eq!(
            cpl.wm_notify(IDC_UPDOWN_WHEEL_SCROLL_LINES, UDN_DELTAPOS, 2),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.wheel_scroll_lines, 5);
        assert_eq!(
            cpl.dialog_tree
                .get_dlg_item_text(IDC_EDIT_WHEEL_SCROLL_LINES),
            Some("5")
        );

        // Switch to One screen at a time
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_RADIO_WHEEL_SCROLL_PAGE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.pending.wheel_scroll_mode, WheelScrollMode::OneScreen);
        assert_eq!(cpl.pending.spi_wheel_scroll_lines(), 0xFFFF_FFFF);

        // Switch to Hardware tab and select second device (HID-compliant mouse)
        cpl.select_tab(MouseTab::Hardware);
        assert_eq!(cpl.active_dialog, MainCplActiveDialog::Hardware);
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_HW_MANUFACTURER_VAL),
            Some("(Standard mouse types)")
        );
        assert_eq!(
            cpl.wm_notify(IDC_HW_DEVICES_LIST, LVN_ITEMCHANGED, 1),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.dialog_tree.get_dlg_item_text(IDC_HW_MANUFACTURER_VAL),
            Some("Microsoft")
        );

        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_HW_TROUBLESHOOT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_HW_PROPERTIES as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(cpl.troubleshoot_requests, 1);
        assert_eq!(cpl.device_properties_requests, 1);
    }

    #[test]
    fn accelerators_cancel_wm_size_and_render_rgba32() {
        let mut cpl = MainCplRecomp::new();

        // Ctrl+Tab advances tab Buttons -> Pointers
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, MouseTab::Pointers);

        // Ctrl+Shift+Tab returns Pointers -> Buttons
        assert_eq!(
            cpl.dispatch_accel(FVIRTKEY | FCONTROL | FSHIFT, VK_TAB),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, MouseTab::Buttons);

        // F1 triggers help
        assert_eq!(cpl.dispatch_accel(FVIRTKEY, VK_F1), WndProcResult::Handled);
        assert_eq!(cpl.help_requests, 1);

        // Edit setting then Cancel reverts uncommitted changes
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDC_SWAP_MOUSE_BUTTONS as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.pending.swap_buttons);
        assert_eq!(
            cpl.wnd_proc(WM_COMMAND, IDCANCEL as usize, 0),
            WndProcResult::Handled
        );
        assert!(cpl.closed);
        assert!(!cpl.accepted);
        assert!(!cpl.pending.swap_buttons);
        assert!(!cpl.committed.swap_buttons);

        // WM_SIZE and render_rgba32 produce valid non-blank frames
        cpl.select_tab(MouseTab::Pointers);
        assert_eq!(
            cpl.wnd_proc(WM_SIZE, 0, make_lparam(420, 400)),
            WndProcResult::Handled
        );
        assert_eq!(cpl.dialog_tree.client_size.w, 420);
        assert_eq!(cpl.dialog_tree.client_size.h, 400);

        let ptr_frame = cpl.render_rgba32(420, 400);
        assert_eq!(ptr_frame.len(), 420 * 400 * 4);
        assert!(ptr_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        cpl.open_dialog(MainCplActiveDialog::PropertySheet);
        let sheet_frame = cpl.render_rgba32(420, 460);
        assert_eq!(sheet_frame.len(), 420 * 460 * 4);
        assert!(sheet_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));
    }

    #[test]
    fn mouse_clicks_switch_tabs_toggle_controls_and_apply() {
        let mut cpl = MainCplRecomp::new();
        cpl.wnd_proc(WM_SIZE, 0, make_lparam(420, 460));
        let frame_buttons = cpl.render_rgba32(420, 460);

        // Click swap mouse buttons checkbox on Buttons tab
        let (ox, oy) = cpl.page_origin();
        let swap_rect = cpl
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SWAP_MOUSE_BUTTONS)
            .unwrap()
            .rect;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((ox + swap_rect.x + 6) as i16, (oy + swap_rect.y + 4) as i16),
            ),
            WndProcResult::Handled
        );
        assert!(cpl.pending.swap_buttons);
        assert!(cpl.dirty);
        let frame_toggled = cpl.render_rgba32(420, 460);
        assert_ne!(frame_buttons, frame_toggled);

        // Click double-click speed slider near the right end
        let slider_rect = cpl
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_SLIDER_DOUBLE_CLICK_SPEED)
            .unwrap()
            .rect;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam(
                    (ox + slider_rect.x + slider_rect.w - 4) as i16,
                    (oy + slider_rect.y + 6) as i16,
                ),
            ),
            WndProcResult::Handled
        );
        assert!(cpl.pending.double_click_speed >= 8);

        // Click Pointers tab (index 1) on the PropertySheet tab strip
        let tab_rect = cpl
            .sheet_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_PROPSHEET_TAB)
            .unwrap()
            .rect;
        let tab_w = (tab_rect.w / 5).max(40);
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((tab_rect.x + tab_w + 10) as i16, (tab_rect.y + 10) as i16),
            ),
            WndProcResult::Handled
        );
        assert_eq!(cpl.active_tab, MouseTab::Pointers);
        let frame_pointers = cpl.render_rgba32(420, 460);
        assert_ne!(frame_toggled, frame_pointers);

        // Click Apply button in PropertySheet host
        let apply_rect = cpl
            .sheet_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_APPLY)
            .unwrap()
            .rect;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((apply_rect.x + 10) as i16, (apply_rect.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert!(!cpl.dirty);
        assert!(cpl.committed.swap_buttons);

        // Click OK button to accept and close
        let ok_rect = cpl
            .sheet_tree
            .children
            .iter()
            .find(|c| c.control_id == IDOK)
            .unwrap()
            .rect;
        assert_eq!(
            cpl.wnd_proc(
                WM_LBUTTONDOWN,
                1,
                make_lparam((ok_rect.x + 10) as i16, (ok_rect.y + 6) as i16),
            ),
            WndProcResult::Handled
        );
        assert!(cpl.closed);
        assert!(cpl.accepted);
    }
}
