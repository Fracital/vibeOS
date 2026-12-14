//! Reassembled Windows Print Spooler UI (`spoolsv.exe` / `winspool.drv` / `printui.dll`).
//!
//! Embeds authentic Win32 `RecompDialogSpec` dialog templates (`DLG_PRINT_QUEUE`,
//! `DLG_DOCUMENT_PROPERTIES`, `DLG_PRINTER_PROPERTIES`), `RecompMenuItem` trees
//! (`MENU_PRINT_QUEUE`, `MENU_JOB_CONTEXT`), and `RecompAccel` shortcuts matching
//! the Windows Print Queue window.
//!
//! Implements:
//! - Print Queue columns: `Document Name | Status | Owner | Pages | Size | Submitted`
//! - Pre-installed virtual printers: `Microsoft Print to PDF` and `Microsoft XPS Document Writer`
//! - Job control (`Pause`, `Resume`, `Cancel`, `Restart`) and printer control
//!   (`Pause Printing`, `Cancel All Documents`, `Use Printer Offline`, `Set as Default Printer`,
//!   `Print Test Page`)
//! - Win32 `WM_COMMAND`, `WM_TIMER`, `WM_KEYDOWN`, and `WM_CLOSE` message dispatch
//! - Self-contained RGBA32 software renderer with classic Win32 chrome, ListView headers,
//!   selection highlight, status bar, and modal property sheets

#![forbid(unsafe_code)]

use std::fmt;

// ============================================================================
// PE Metadata & Win32 Resource / Spooler Constants
// ============================================================================

pub const PE_SPOOLSV_NAME: &str = "spoolsv.exe";
pub const PE_WINSPOOL_NAME: &str = "winspool.drv";
pub const PE_PRINTUI_NAME: &str = "printui.dll";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;

pub const CLASS_PRINT_QUEUE: &str = "PrintUI_PrinterQueue";
pub const CLASS_LISTVIEW: &str = "SysListView32";
pub const CLASS_STATUSBAR: &str = "msctls_statusbar32";
pub const CLASS_DIALOG: &str = "#32770";

pub const PRINTER_NAME_PDF: &str = "Microsoft Print to PDF";
pub const PRINTER_NAME_XPS: &str = "Microsoft XPS Document Writer";

// Dialog resource IDs (printui.dll)
pub const IDD_PRINT_QUEUE: u32 = 1001;
pub const IDD_DOCUMENT_PROPERTIES: u32 = 1002;
pub const IDD_PRINTER_PROPERTIES: u32 = 1003;

// Menu resource IDs
pub const IDR_PRINT_QUEUE_MENU: u32 = 2001;
pub const IDR_JOB_CONTEXT_MENU: u32 = 2002;

// Standard Win32 dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main Print Queue dialog control IDs
pub const IDC_PRINTER_COMBO: u32 = 3001;
pub const IDC_QUEUE_LISTVIEW: u32 = 3002;
pub const IDC_QUEUE_STATUSBAR: u32 = 3003;
pub const IDC_BTN_PAUSE_JOB: u32 = 3010;
pub const IDC_BTN_RESUME_JOB: u32 = 3011;
pub const IDC_BTN_RESTART_JOB: u32 = 3012;
pub const IDC_BTN_CANCEL_JOB: u32 = 3013;
pub const IDC_BTN_PAUSE_PRINTER: u32 = 3014;
pub const IDC_BTN_CANCEL_ALL: u32 = 3015;
pub const IDC_BTN_PRINT_TEST: u32 = 3016;

// Document Properties dialog control IDs
pub const IDC_DOCPROP_NAME: u32 = 3101;
pub const IDC_DOCPROP_OWNER: u32 = 3102;
pub const IDC_DOCPROP_STATUS: u32 = 3103;
pub const IDC_DOCPROP_PAGES: u32 = 3104;
pub const IDC_DOCPROP_SIZE: u32 = 3105;
pub const IDC_DOCPROP_SUBMITTED: u32 = 3106;
pub const IDC_DOCPROP_DATATYPE: u32 = 3107;
pub const IDC_DOCPROP_PRIORITY: u32 = 3108;

// Printer Properties dialog control IDs
pub const IDC_PRNPROP_NAME: u32 = 3201;
pub const IDC_PRNPROP_DRIVER: u32 = 3202;
pub const IDC_PRNPROP_PORT: u32 = 3203;
pub const IDC_PRNPROP_LOCATION: u32 = 3204;
pub const IDC_PRNPROP_COMMENT: u32 = 3205;
pub const IDC_PRNPROP_TEST_PAGE: u32 = 3206;

// Printer menu command IDs (WM_COMMAND)
pub const IDM_PRINTER_CONNECT: u32 = 40001;
pub const IDM_PRINTER_SET_DEFAULT: u32 = 40002;
pub const IDM_PRINTER_PREFERENCES: u32 = 40003;
pub const IDM_PRINTER_PAUSE: u32 = 40004;
pub const IDM_PRINTER_CANCEL_ALL: u32 = 40005;
pub const IDM_PRINTER_SHARING: u32 = 40006;
pub const IDM_PRINTER_USE_OFFLINE: u32 = 40007;
pub const IDM_PRINTER_PROPERTIES: u32 = 40008;
pub const IDM_PRINTER_PRINT_TEST_PAGE: u32 = 40009;
pub const IDM_PRINTER_SWITCH_PDF: u32 = 40010;
pub const IDM_PRINTER_SWITCH_XPS: u32 = 40011;
pub const IDM_PRINTER_CLOSE: u32 = 40012;

// Document menu command IDs (WM_COMMAND)
pub const IDM_DOC_PAUSE: u32 = 40101;
pub const IDM_DOC_RESUME: u32 = 40102;
pub const IDM_DOC_RESTART: u32 = 40103;
pub const IDM_DOC_CANCEL: u32 = 40104;
pub const IDM_DOC_PROPERTIES: u32 = 40105;

// View menu command IDs (WM_COMMAND)
pub const IDM_VIEW_REFRESH: u32 = 40201;
pub const IDM_VIEW_STATUS_BAR: u32 = 40202;

// Win32 Messages
pub const WM_CREATE: u32 = 0x0001;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;

// Win32 Virtual Keys
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_UP: u16 = 0x26;
pub const VK_DOWN: u16 = 0x28;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F5: u16 = 0x74;

// Win32 Accelerator Flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Win32 Menu Flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Win32 Window & Control Styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SHELLFONT: u32 = 0x0000_0048;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_GROUPBOX: u32 = 0x0000_0007;
pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;
pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

// winspool.drv SetJob / SetPrinter control codes
pub const JOB_CONTROL_PAUSE: u32 = 1;
pub const JOB_CONTROL_RESUME: u32 = 2;
pub const JOB_CONTROL_CANCEL: u32 = 3;
pub const JOB_CONTROL_RESTART: u32 = 4;
pub const JOB_CONTROL_DELETE: u32 = 5;

pub const PRINTER_CONTROL_PAUSE: u32 = 1;
pub const PRINTER_CONTROL_RESUME: u32 = 2;
pub const PRINTER_CONTROL_PURGE: u32 = 3;

// winspool.drv JOB_STATUS_* bitflags
pub const JOB_STATUS_PAUSED: u32 = 0x0000_0001;
pub const JOB_STATUS_ERROR: u32 = 0x0000_0002;
pub const JOB_STATUS_DELETING: u32 = 0x0000_0004;
pub const JOB_STATUS_SPOOLING: u32 = 0x0000_0008;
pub const JOB_STATUS_PRINTING: u32 = 0x0000_0010;
pub const JOB_STATUS_OFFLINE: u32 = 0x0000_0020;
pub const JOB_STATUS_PAPEROUT: u32 = 0x0000_0040;
pub const JOB_STATUS_PRINTED: u32 = 0x0000_0080;
pub const JOB_STATUS_DELETED: u32 = 0x0000_0100;
pub const JOB_STATUS_RESTART: u32 = 0x0000_0800;
pub const JOB_STATUS_COMPLETE: u32 = 0x0000_1000;

// winspool.drv PRINTER_STATUS_* bitflags
pub const PRINTER_STATUS_READY: u32 = 0x0000_0000;
pub const PRINTER_STATUS_PAUSED: u32 = 0x0000_0001;
pub const PRINTER_STATUS_ERROR: u32 = 0x0000_0002;
pub const PRINTER_STATUS_OFFLINE: u32 = 0x0000_0080;
pub const PRINTER_STATUS_PRINTING: u32 = 0x0000_0400;

// Win32 Spooler Error Codes
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_INVALID_PRINTER_NAME: u32 = 1801;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_PRINTER_NOT_FOUND: u32 = 3012;
pub const ERROR_JOB_NOT_FOUND: u32 = 3013;

// ============================================================================
// Recomp Dialog / Menu / Accelerator Spec Types (matching crate::recomp)
// ============================================================================

/// Exact Win32 `MulDiv(nNumber, nNumerator, nDenominator)` with round-to-nearest.
pub const fn mul_div(n: i32, num: i32, den: i32) -> i32 {
    if den == 0 {
        return -1;
    }
    let prod = (n as i64) * (num as i64);
    let d = den as i64;
    let half = d / 2;
    let res = if (prod >= 0) == (d >= 0) {
        (prod + half) / d
    } else {
        (prod - half) / d
    };
    res as i32
}

/// Dialog base units for a Windows dialog font.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DialogBaseUnits {
    pub x: i32,
    pub y: i32,
}

impl DialogBaseUnits {
    pub const MS_SHELL_DLG_8: Self = Self { x: 6, y: 13 };
    pub const SEGOE_UI_9: Self = Self { x: 7, y: 15 };

    /// Exact Win32 `MapDialogRect` DLU to pixel conversion.
    pub const fn map_rect(self, x: i16, y: i16, cx: i16, cy: i16) -> PxRect {
        PxRect {
            x: mul_div(x as i32, self.x, 4),
            y: mul_div(y as i32, self.y, 8),
            w: mul_div(cx as i32, self.x, 4),
            h: mul_div(cy as i32, self.y, 8),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PxRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl PxRect {
    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }
}

/// Exact extracted PE `DLGITEMTEMPLATE` / `DLGITEMTEMPLATEEX` control descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompControlSpec {
    pub id: u32,
    pub class_name: &'static str,
    pub text: &'static str,
    pub style: u32,
    pub ex_style: u32,
    pub x: i16,
    pub y: i16,
    pub cx: i16,
    pub cy: i16,
}

/// Exact extracted PE `DLGTEMPLATE` / `DLGTEMPLATEEX` descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompDialogSpec {
    pub res_id: u32,
    pub title: &'static str,
    pub font_name: &'static str,
    pub font_size: u16,
    pub style: u32,
    pub ex_style: u32,
    pub x: i16,
    pub y: i16,
    pub cx: i16,
    pub cy: i16,
    pub controls: &'static [RecompControlSpec],
}

/// Exact extracted PE `RT_MENU` item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompMenuItem {
    pub id: u32,
    pub flags: u32,
    pub text: &'static str,
    pub children: &'static [RecompMenuItem],
}

/// Exact extracted PE `RT_ACCELERATOR` entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompAccel {
    pub virt: u16,
    pub key: u16,
    pub cmd: u16,
}

/// Print Queue `SysListView32` column descriptor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct QueueColumnSpec {
    pub id: usize,
    pub title: &'static str,
    pub default_width_px: i32,
    pub right_aligned: bool,
}

pub const QUEUE_COLUMNS: &[QueueColumnSpec] = &[
    QueueColumnSpec {
        id: 0,
        title: "Document Name",
        default_width_px: 190,
        right_aligned: false,
    },
    QueueColumnSpec {
        id: 1,
        title: "Status",
        default_width_px: 105,
        right_aligned: false,
    },
    QueueColumnSpec {
        id: 2,
        title: "Owner",
        default_width_px: 85,
        right_aligned: false,
    },
    QueueColumnSpec {
        id: 3,
        title: "Pages",
        default_width_px: 60,
        right_aligned: true,
    },
    QueueColumnSpec {
        id: 4,
        title: "Size",
        default_width_px: 85,
        right_aligned: true,
    },
    QueueColumnSpec {
        id: 5,
        title: "Submitted",
        default_width_px: 145,
        right_aligned: false,
    },
];

// ============================================================================
// Embedded Win32 Dialog, Menu, and Accelerator Templates (printui.dll)
// ============================================================================

const STYLE_QUEUE_WINDOW: u32 = WS_POPUP
    | WS_CAPTION
    | WS_SYSMENU
    | WS_THICKFRAME
    | WS_MINIMIZEBOX
    | WS_MAXIMIZEBOX
    | DS_SHELLFONT;
const STYLE_MODAL_DIALOG: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT;
const STYLE_BUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON;
const STYLE_DEFBUTTON: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON;
const STYLE_STATIC: u32 = WS_CHILD | WS_VISIBLE;
const STYLE_GROUPBOX: u32 = WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX;
const STYLE_COMBO: u32 = WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST;
const STYLE_LISTVIEW: u32 =
    WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS;

const CONTROLS_PRINT_QUEUE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "Static",
        text: "Printer:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 6,
        y: 8,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRINTER_COMBO,
        class_name: "ComboBox",
        text: PRINTER_NAME_PDF,
        style: STYLE_COMBO,
        ex_style: 0,
        x: 40,
        y: 6,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_PAUSE_JOB,
        class_name: "Button",
        text: "Pause",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 196,
        y: 5,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_RESUME_JOB,
        class_name: "Button",
        text: "Resume",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 242,
        y: 5,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_RESTART_JOB,
        class_name: "Button",
        text: "Restart",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 290,
        y: 5,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_CANCEL_JOB,
        class_name: "Button",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 338,
        y: 5,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_PRINT_TEST,
        class_name: "Button",
        text: "Test Page",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 386,
        y: 5,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_QUEUE_LISTVIEW,
        class_name: CLASS_LISTVIEW,
        text: "Document Name | Status | Owner | Pages | Size | Submitted",
        style: STYLE_LISTVIEW,
        ex_style: WS_EX_CLIENTEDGE,
        x: 4,
        y: 24,
        cx: 436,
        cy: 176,
    },
    RecompControlSpec {
        id: IDC_QUEUE_STATUSBAR,
        class_name: CLASS_STATUSBAR,
        text: "0 document(s) in queue",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 0,
        y: 204,
        cx: 444,
        cy: 14,
    },
];

pub const DLG_PRINT_QUEUE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PRINT_QUEUE,
    title: PRINTER_NAME_PDF,
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_QUEUE_WINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 444,
    cy: 218,
    controls: CONTROLS_PRINT_QUEUE,
};

const CONTROLS_DOCUMENT_PROPERTIES: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "Button",
        text: "Document Details",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 226,
        cy: 122,
    },
    RecompControlSpec {
        id: IDC_DOCPROP_NAME,
        class_name: "Static",
        text: "Document Name:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 22,
        cx: 208,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DOCPROP_OWNER,
        class_name: "Static",
        text: "Owner:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 36,
        cx: 208,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DOCPROP_STATUS,
        class_name: "Static",
        text: "Status:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 50,
        cx: 208,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DOCPROP_PAGES,
        class_name: "Static",
        text: "Pages:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 64,
        cx: 208,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DOCPROP_SIZE,
        class_name: "Static",
        text: "Size:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 78,
        cx: 208,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DOCPROP_SUBMITTED,
        class_name: "Static",
        text: "Submitted:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 92,
        cx: 208,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DOCPROP_DATATYPE,
        class_name: "Static",
        text: "Datatype:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 106,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_DOCPROP_PRIORITY,
        class_name: "Static",
        text: "Priority: 1",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 140,
        y: 106,
        cx: 84,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "Button",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 126,
        y: 136,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "Button",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 183,
        y: 136,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_DOCUMENT_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DOCUMENT_PROPERTIES,
    title: "Document Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_MODAL_DIALOG,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 158,
    controls: CONTROLS_DOCUMENT_PROPERTIES,
};

const CONTROLS_PRINTER_PROPERTIES: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "Button",
        text: "General",
        style: STYLE_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 236,
        cy: 112,
    },
    RecompControlSpec {
        id: IDC_PRNPROP_NAME,
        class_name: "Static",
        text: "Printer:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 22,
        cx: 218,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRNPROP_DRIVER,
        class_name: "Static",
        text: "Model:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 38,
        cx: 218,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRNPROP_PORT,
        class_name: "Static",
        text: "Port:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 54,
        cx: 218,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRNPROP_LOCATION,
        class_name: "Static",
        text: "Location:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 70,
        cx: 218,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRNPROP_COMMENT,
        class_name: "Static",
        text: "Comment:",
        style: STYLE_STATIC,
        ex_style: 0,
        x: 16,
        y: 86,
        cx: 218,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PRNPROP_TEST_PAGE,
        class_name: "Button",
        text: "Print Test Page",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 16,
        y: 100,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "Button",
        text: "OK",
        style: STYLE_DEFBUTTON,
        ex_style: 0,
        x: 136,
        y: 126,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "Button",
        text: "Cancel",
        style: STYLE_BUTTON,
        ex_style: 0,
        x: 193,
        y: 126,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PRINTER_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PRINTER_PROPERTIES,
    title: "Printer Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: STYLE_MODAL_DIALOG,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 250,
    cy: 148,
    controls: CONTROLS_PRINTER_PROPERTIES,
};

const MENU_PRINTER_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_PRINTER_CONNECT,
        flags: MF_STRING,
        text: "Co&nnect",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_SET_DEFAULT,
        flags: MF_STRING,
        text: "Set As De&fault Printer",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_PREFERENCES,
        flags: MF_STRING,
        text: "Printing Pr&eferences...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_PAUSE,
        flags: MF_STRING,
        text: "P&ause Printing",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_CANCEL_ALL,
        flags: MF_STRING,
        text: "Cance&l All Documents",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_SHARING,
        flags: MF_STRING,
        text: "Sha&ring...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_USE_OFFLINE,
        flags: MF_STRING,
        text: "&Use Printer Offline",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_PRINT_TEST_PAGE,
        flags: MF_STRING,
        text: "Print &Test Page",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_SWITCH_PDF,
        flags: MF_STRING,
        text: PRINTER_NAME_PDF,
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_SWITCH_XPS,
        flags: MF_STRING,
        text: PRINTER_NAME_XPS,
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PRINTER_CLOSE,
        flags: MF_STRING,
        text: "&Close",
        children: &[],
    },
];

const MENU_DOCUMENT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_DOC_PAUSE,
        flags: MF_STRING,
        text: "&Pause",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DOC_RESUME,
        flags: MF_STRING,
        text: "&Resume",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DOC_RESTART,
        flags: MF_STRING,
        text: "R&estart",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DOC_CANCEL,
        flags: MF_STRING,
        text: "&Cancel",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DOC_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_REFRESH,
        flags: MF_STRING,
        text: "&Refresh\tF5",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_STATUS_BAR,
        flags: MF_STRING,
        text: "&Status Bar",
        children: &[],
    },
];

pub const MENU_PRINT_QUEUE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Printer",
        children: MENU_PRINTER_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Document",
        children: MENU_DOCUMENT_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_VIEW_ITEMS,
    },
];

pub const MENU_JOB_CONTEXT: &[RecompMenuItem] = MENU_DOCUMENT_ITEMS;

pub const ACCEL_PRINT_QUEUE: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_VIEW_REFRESH as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE,
        cmd: IDM_DOC_CANCEL as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RETURN,
        cmd: IDM_DOC_PROPERTIES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'P' as u16,
        cmd: IDM_DOC_PAUSE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'R' as u16,
        cmd: IDM_DOC_RESUME as u16,
    },
];

// ============================================================================
// Spooler Domain Types: PrinterInfo, JobStatus, PrintJob, PrintSpoolerState
// ============================================================================

/// High-level state of a print job in the Windows spooler.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JobStatus {
    Queued,
    Spooling,
    Printing,
    Paused,
    Restarting,
    Deleting,
    Printed,
    Error,
    Offline,
}

impl JobStatus {
    /// Convert to winspool.drv `JOB_STATUS_*` bitflags.
    pub const fn to_win32_flags(self) -> u32 {
        match self {
            Self::Queued => 0,
            Self::Spooling => JOB_STATUS_SPOOLING,
            Self::Printing => JOB_STATUS_PRINTING,
            Self::Paused => JOB_STATUS_PAUSED,
            Self::Restarting => JOB_STATUS_RESTART,
            Self::Deleting => JOB_STATUS_DELETING,
            Self::Printed => JOB_STATUS_PRINTED | JOB_STATUS_COMPLETE,
            Self::Error => JOB_STATUS_ERROR,
            Self::Offline => JOB_STATUS_OFFLINE,
        }
    }

    /// Authentic Status column text shown in the Windows Print Queue window.
    pub const fn display_text(self) -> &'static str {
        match self {
            Self::Queued => "",
            Self::Spooling => "Spooling",
            Self::Printing => "Printing",
            Self::Paused => "Paused",
            Self::Restarting => "Restarting",
            Self::Deleting => "Deleting",
            Self::Printed => "Printed",
            Self::Error => "Error",
            Self::Offline => "Offline",
        }
    }
}

impl fmt::Display for JobStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.display_text())
    }
}

/// Configured printer installed in the `spoolsv.exe` print spooler.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrinterInfo {
    pub name: String,
    pub driver_name: String,
    pub port_name: String,
    pub location: String,
    pub comment: String,
    pub output_extension: String,
    pub is_default: bool,
    pub paused: bool,
    pub offline: bool,
    pub dpi: u32,
    pub color_capable: bool,
}

impl PrinterInfo {
    pub fn microsoft_print_to_pdf() -> Self {
        Self {
            name: PRINTER_NAME_PDF.to_string(),
            driver_name: "Microsoft Print To PDF".to_string(),
            port_name: "PORTPROMPT:".to_string(),
            location: "Local Virtual Port".to_string(),
            comment: "Saves printed documents as Portable Document Format (.pdf)".to_string(),
            output_extension: "pdf".to_string(),
            is_default: true,
            paused: false,
            offline: false,
            dpi: 600,
            color_capable: true,
        }
    }

    pub fn xps_document_writer() -> Self {
        Self {
            name: PRINTER_NAME_XPS.to_string(),
            driver_name: "Microsoft XPS Document Writer v4".to_string(),
            port_name: "PORTPROMPT:".to_string(),
            location: "Local Virtual Port".to_string(),
            comment: "Saves printed documents as OpenXPS (.oxps / .xps)".to_string(),
            output_extension: "oxps".to_string(),
            is_default: false,
            paused: false,
            offline: false,
            dpi: 600,
            color_capable: true,
        }
    }

    /// Compute winspool.drv `PRINTER_STATUS_*` bitflags for this printer.
    pub fn win32_status_flags(&self, has_printing_job: bool) -> u32 {
        let mut flags = PRINTER_STATUS_READY;
        if self.paused {
            flags |= PRINTER_STATUS_PAUSED;
        }
        if self.offline {
            flags |= PRINTER_STATUS_OFFLINE;
        }
        if has_printing_job && !self.paused && !self.offline {
            flags |= PRINTER_STATUS_PRINTING;
        }
        flags
    }

    /// Human-readable printer state suffix used in the Print Queue title bar.
    pub fn title_with_status(&self) -> String {
        match (self.paused, self.offline) {
            (true, true) => format!("{} - Paused - Use Printer Offline", self.name),
            (true, false) => format!("{} - Paused", self.name),
            (false, true) => format!("{} - Use Printer Offline", self.name),
            (false, false) => self.name.clone(),
        }
    }

    pub fn status_label(&self, has_printing_job: bool) -> &'static str {
        if self.offline {
            "Offline"
        } else if self.paused {
            "Paused"
        } else if has_printing_job {
            "Printing"
        } else {
            "Ready"
        }
    }
}

/// Individual print job entry in the spooler queue (maps to Win32 `JOB_INFO_2W`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrintJob {
    pub job_id: u32,
    pub printer_name: String,
    pub document_name: String,
    pub status: JobStatus,
    pub status_flags: u32,
    pub owner: String,
    pub pages_printed: u32,
    pub total_pages: u32,
    pub size_bytes: u64,
    pub bytes_spooled: u64,
    pub submitted: String,
    pub priority: u32,
    pub datatype: String,
    pub output_path: Option<String>,
}

impl PrintJob {
    pub fn new(
        job_id: u32,
        printer_name: impl Into<String>,
        document_name: impl Into<String>,
        owner: impl Into<String>,
        total_pages: u32,
        size_bytes: u64,
        submitted: impl Into<String>,
    ) -> Self {
        let printer = printer_name.into();
        let datatype = if printer == PRINTER_NAME_XPS {
            "XPS_PASS".to_string()
        } else {
            "NT EMF 1.008".to_string()
        };
        Self {
            job_id,
            printer_name: printer,
            document_name: document_name.into(),
            status: JobStatus::Spooling,
            status_flags: JobStatus::Spooling.to_win32_flags(),
            owner: owner.into(),
            pages_printed: 0,
            total_pages: total_pages.max(1),
            size_bytes: size_bytes.max(1),
            bytes_spooled: 0,
            submitted: submitted.into(),
            priority: 1,
            datatype,
            output_path: None,
        }
    }

    /// Format the `Pages` column as `"printed/total"` while printing or `"total"` otherwise.
    pub fn format_pages(&self) -> String {
        if self.pages_printed > 0 && self.pages_printed < self.total_pages {
            format!("{}/{}", self.pages_printed, self.total_pages)
        } else {
            self.total_pages.to_string()
        }
    }

    /// Format the `Size` column in Windows Explorer / Print Queue units.
    pub fn format_size(&self) -> String {
        format_bytes_win32(self.size_bytes)
    }

    /// Return the 6 ListView cell strings in exact column order:
    /// `Document Name | Status | Owner | Pages | Size | Submitted`.
    pub fn row_cells(&self) -> [String; 6] {
        [
            self.document_name.clone(),
            self.status.display_text().to_string(),
            self.owner.clone(),
            self.format_pages(),
            self.format_size(),
            self.submitted.clone(),
        ]
    }

    /// Apply a `winspool.drv` `JOB_CONTROL_*` command to this job.
    pub fn apply_control(&mut self, control: u32) -> bool {
        match control {
            JOB_CONTROL_PAUSE => {
                if self.status == JobStatus::Deleting || self.status == JobStatus::Printed {
                    return false;
                }
                self.status = JobStatus::Paused;
                self.status_flags = JOB_STATUS_PAUSED;
                true
            }
            JOB_CONTROL_RESUME => {
                if self.status != JobStatus::Paused && self.status != JobStatus::Offline {
                    return false;
                }
                if self.bytes_spooled < self.size_bytes {
                    self.status = JobStatus::Spooling;
                    self.status_flags = JOB_STATUS_SPOOLING;
                } else {
                    self.status = JobStatus::Printing;
                    self.status_flags = JOB_STATUS_PRINTING;
                }
                true
            }
            JOB_CONTROL_RESTART => {
                if self.status == JobStatus::Deleting {
                    return false;
                }
                self.pages_printed = 0;
                self.bytes_spooled = 0;
                self.status = JobStatus::Restarting;
                self.status_flags = JOB_STATUS_RESTART;
                true
            }
            JOB_CONTROL_CANCEL | JOB_CONTROL_DELETE => {
                self.status = JobStatus::Deleting;
                self.status_flags = JOB_STATUS_DELETING;
                true
            }
            _ => false,
        }
    }
}

pub fn format_bytes_win32(bytes: u64) -> String {
    const KB: u64 = 1024;
    const MB: u64 = 1024 * 1024;
    if bytes >= MB {
        let whole = bytes / MB;
        let frac = ((bytes % MB) * 100) / MB;
        format!("{}.{:02} MB", whole, frac)
    } else if bytes >= KB {
        let kb = (bytes + KB - 1) / KB;
        format!("{} KB", kb)
    } else {
        format!("{} bytes", bytes)
    }
}

/// Active modal state for the Print Queue window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActiveDialog {
    Queue,
    JobProperties(u32),
    PrinterProperties,
}

/// Result of dispatching a Win32 message to `PrintSpoolerState`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DispatchResult {
    pub handled: bool,
    pub redraw: bool,
    pub closed: bool,
    pub status_message: Option<String>,
}

impl DispatchResult {
    pub const fn unhandled() -> Self {
        Self {
            handled: false,
            redraw: false,
            closed: false,
            status_message: None,
        }
    }

    pub fn handled(msg: impl Into<String>) -> Self {
        Self {
            handled: true,
            redraw: true,
            closed: false,
            status_message: Some(msg.into()),
        }
    }

    pub const fn handled_quiet() -> Self {
        Self {
            handled: true,
            redraw: true,
            closed: false,
            status_message: None,
        }
    }
}

/// Complete runtime state for the reassembled `spoolsv.exe` / `winspool.drv` Print Queue.
#[derive(Clone, Debug)]
pub struct PrintSpoolerState {
    pub printers: Vec<PrinterInfo>,
    pub active_printer_idx: usize,
    pub jobs: Vec<PrintJob>,
    pub next_job_id: u32,
    pub selected_job_id: Option<u32>,
    pub sort_column: usize,
    pub sort_ascending: bool,
    pub show_status_bar: bool,
    pub active_dialog: ActiveDialog,
    pub window_open: bool,
    pub spooler_running: bool,
    pub last_error: u32,
    pub tick_count: u64,
    pub default_timestamp: String,
    pub dialog_spec: &'static RecompDialogSpec,
}

impl Default for PrintSpoolerState {
    fn default() -> Self {
        Self::new()
    }
}

impl PrintSpoolerState {
    /// Create a fresh spooler with `Microsoft Print to PDF` (default) and
    /// `Microsoft XPS Document Writer`.
    pub fn new() -> Self {
        Self {
            printers: vec![
                PrinterInfo::microsoft_print_to_pdf(),
                PrinterInfo::xps_document_writer(),
            ],
            active_printer_idx: 0,
            jobs: Vec::new(),
            next_job_id: 1,
            selected_job_id: None,
            sort_column: 0,
            sort_ascending: true,
            show_status_bar: true,
            active_dialog: ActiveDialog::Queue,
            window_open: true,
            spooler_running: true,
            last_error: ERROR_SUCCESS,
            tick_count: 0,
            default_timestamp: "1:59:19 PM 12/14/2026".to_string(),
            dialog_spec: &DLG_PRINT_QUEUE,
        }
    }

    /// Create a spooler pre-populated with realistic sample jobs across both virtual printers.
    pub fn with_sample_jobs() -> Self {
        let mut state = Self::new();
        let j1 = state.submit_job(
            PRINTER_NAME_PDF,
            "Quarterly_Report_2026.docx",
            "vida",
            12,
            498_688,
            "1:54:02 PM 12/14/2026",
        );
        if let Some(job) = state.job_mut(j1) {
            job.status = JobStatus::Printing;
            job.status_flags = JOB_STATUS_PRINTING;
            job.pages_printed = 4;
            job.bytes_spooled = job.size_bytes;
        }
        let j2 = state.submit_job(
            PRINTER_NAME_PDF,
            "vibeOS_Architecture.md - Notepad",
            "vida",
            3,
            73_728,
            "1:56:41 PM 12/14/2026",
        );
        if let Some(job) = state.job_mut(j2) {
            job.status = JobStatus::Paused;
            job.status_flags = JOB_STATUS_PAUSED;
            job.bytes_spooled = job.size_bytes;
        }
        let _j3 = state.submit_job(
            PRINTER_NAME_PDF,
            "Invoice_4821.pdf",
            "Administrator",
            2,
            1_520_435,
            "1:58:10 PM 12/14/2026",
        );
        let j4 = state.submit_job(
            PRINTER_NAME_XPS,
            "Network_Diagram.xps",
            "vida",
            5,
            262_144,
            "1:57:05 PM 12/14/2026",
        );
        if let Some(job) = state.job_mut(j4) {
            job.status = JobStatus::Queued;
            job.status_flags = 0;
            job.bytes_spooled = job.size_bytes;
        }
        state.selected_job_id = Some(j1);
        state
    }

    pub fn active_printer(&self) -> &PrinterInfo {
        &self.printers[self.active_printer_idx]
    }

    pub fn active_printer_mut(&mut self) -> &mut PrinterInfo {
        &mut self.printers[self.active_printer_idx]
    }

    pub fn active_dialog_spec(&self) -> &'static RecompDialogSpec {
        match self.active_dialog {
            ActiveDialog::Queue => &DLG_PRINT_QUEUE,
            ActiveDialog::JobProperties(_) => &DLG_DOCUMENT_PROPERTIES,
            ActiveDialog::PrinterProperties => &DLG_PRINTER_PROPERTIES,
        }
    }

    pub fn window_title(&self) -> String {
        self.active_printer().title_with_status()
    }

    pub fn job(&self, job_id: u32) -> Option<&PrintJob> {
        self.jobs.iter().find(|j| j.job_id == job_id)
    }

    pub fn job_mut(&mut self, job_id: u32) -> Option<&mut PrintJob> {
        self.jobs.iter_mut().find(|j| j.job_id == job_id)
    }

    /// Return jobs belonging to the currently active printer, sorted by `sort_column`.
    pub fn visible_jobs(&self) -> Vec<&PrintJob> {
        let active_name = &self.active_printer().name;
        let mut list: Vec<&PrintJob> = self
            .jobs
            .iter()
            .filter(|j| &j.printer_name == active_name)
            .collect();
        let col = self.sort_column;
        let asc = self.sort_ascending;
        list.sort_by(|a, b| {
            let ord = match col {
                0 => a.document_name.cmp(&b.document_name),
                1 => a.status.display_text().cmp(b.status.display_text()),
                2 => a.owner.cmp(&b.owner),
                3 => a.total_pages.cmp(&b.total_pages),
                4 => a.size_bytes.cmp(&b.size_bytes),
                5 => a.submitted.cmp(&b.submitted),
                _ => a.job_id.cmp(&b.job_id),
            };
            let ord = if ord == std::cmp::Ordering::Equal {
                a.job_id.cmp(&b.job_id)
            } else {
                ord
            };
            if asc {
                ord
            } else {
                ord.reverse()
            }
        });
        list
    }

    pub fn status_bar_text(&self) -> String {
        let visible = self.visible_jobs();
        let has_printing = visible.iter().any(|j| j.status == JobStatus::Printing);
        let printer = self.active_printer();
        let default_tag = if printer.is_default {
            " | Default"
        } else {
            ""
        };
        let service_tag = if self.spooler_running {
            "spoolsv: Running"
        } else {
            "spoolsv: Stopped"
        };
        format!(
            "{} document(s) in queue | {}{} | {}",
            visible.len(),
            printer.status_label(has_printing),
            default_tag,
            service_tag
        )
    }

    /// Submit a new print job to a named printer (`StartDocPrinter` / `EndDocPrinter`).
    pub fn submit_job(
        &mut self,
        printer_name: impl Into<String>,
        document_name: impl Into<String>,
        owner: impl Into<String>,
        total_pages: u32,
        size_bytes: u64,
        submitted: impl Into<String>,
    ) -> u32 {
        let pname = printer_name.into();
        let Some(printer) = self.printers.iter().find(|p| p.name == pname) else {
            self.last_error = ERROR_INVALID_PRINTER_NAME;
            return 0;
        };
        let ext = printer.output_extension.clone();
        let offline = printer.offline;
        let doc = document_name.into();
        let job_id = self.next_job_id;
        self.next_job_id = self.next_job_id.wrapping_add(1).max(1);

        let mut job = PrintJob::new(
            job_id,
            pname.clone(),
            doc.clone(),
            owner,
            total_pages,
            size_bytes,
            submitted,
        );
        let sanitized: String = doc
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        job.output_path = Some(format!("C:\\Users\\Public\\Documents\\{}.{}", sanitized, ext));
        if offline {
            job.status = JobStatus::Offline;
            job.status_flags = JOB_STATUS_OFFLINE;
        }
        self.jobs.push(job);
        if self.selected_job_id.is_none() && self.active_printer().name == pname {
            self.selected_job_id = Some(job_id);
        }
        self.last_error = ERROR_SUCCESS;
        job_id
    }

    /// Submit a Windows Printer Test Page to the currently active printer.
    pub fn print_test_page(&mut self) -> u32 {
        let printer_name = self.active_printer().name.clone();
        let ts = self.default_timestamp.clone();
        self.submit_job(printer_name, "Test Page", "SYSTEM", 1, 65_536, ts)
    }

    /// Select an installed printer by exact name.
    pub fn select_printer_by_name(&mut self, name: &str) -> bool {
        if let Some(idx) = self.printers.iter().position(|p| p.name == name) {
            self.select_printer_index(idx)
        } else {
            self.last_error = ERROR_PRINTER_NOT_FOUND;
            false
        }
    }

    /// Select an installed printer by index.
    pub fn select_printer_index(&mut self, idx: usize) -> bool {
        if idx >= self.printers.len() {
            self.last_error = ERROR_INVALID_PARAMETER;
            return false;
        }
        self.active_printer_idx = idx;
        let active_name = self.active_printer().name.clone();
        self.selected_job_id = self
            .jobs
            .iter()
            .find(|j| j.printer_name == active_name)
            .map(|j| j.job_id);
        self.last_error = ERROR_SUCCESS;
        true
    }

    /// Set the named printer as the Windows default printer (`SetDefaultPrinterW`).
    pub fn set_default_printer(&mut self, name: &str) -> bool {
        if !self.printers.iter().any(|p| p.name == name) {
            self.last_error = ERROR_PRINTER_NOT_FOUND;
            return false;
        }
        for p in &mut self.printers {
            p.is_default = p.name == name;
        }
        self.last_error = ERROR_SUCCESS;
        true
    }

    /// Execute a `winspool.drv` `SetJobW` control code on a specific job ID.
    pub fn set_job_control(&mut self, job_id: u32, control: u32) -> bool {
        if control == JOB_CONTROL_CANCEL || control == JOB_CONTROL_DELETE {
            if let Some(pos) = self.jobs.iter().position(|j| j.job_id == job_id) {
                self.jobs.remove(pos);
                if self.selected_job_id == Some(job_id) {
                    let active_name = self.active_printer().name.clone();
                    self.selected_job_id = self
                        .jobs
                        .iter()
                        .find(|j| j.printer_name == active_name)
                        .map(|j| j.job_id);
                }
                if self.active_dialog == ActiveDialog::JobProperties(job_id) {
                    self.active_dialog = ActiveDialog::Queue;
                }
                self.last_error = ERROR_SUCCESS;
                return true;
            }
            self.last_error = ERROR_JOB_NOT_FOUND;
            return false;
        }

        if let Some(job) = self.job_mut(job_id) {
            let ok = job.apply_control(control);
            self.last_error = if ok {
                ERROR_SUCCESS
            } else {
                ERROR_INVALID_PARAMETER
            };
            ok
        } else {
            self.last_error = ERROR_JOB_NOT_FOUND;
            false
        }
    }

    pub fn pause_job(&mut self, job_id: u32) -> bool {
        self.set_job_control(job_id, JOB_CONTROL_PAUSE)
    }

    pub fn resume_job(&mut self, job_id: u32) -> bool {
        self.set_job_control(job_id, JOB_CONTROL_RESUME)
    }

    pub fn restart_job(&mut self, job_id: u32) -> bool {
        self.set_job_control(job_id, JOB_CONTROL_RESTART)
    }

    pub fn cancel_job(&mut self, job_id: u32) -> bool {
        self.set_job_control(job_id, JOB_CONTROL_CANCEL)
    }

    /// Execute a `winspool.drv` `SetPrinterW` control code on the active printer.
    pub fn set_printer_control(&mut self, control: u32) -> bool {
        match control {
            PRINTER_CONTROL_PAUSE => {
                self.active_printer_mut().paused = true;
                self.last_error = ERROR_SUCCESS;
                true
            }
            PRINTER_CONTROL_RESUME => {
                self.active_printer_mut().paused = false;
                self.last_error = ERROR_SUCCESS;
                true
            }
            PRINTER_CONTROL_PURGE => {
                self.cancel_all_documents();
                self.last_error = ERROR_SUCCESS;
                true
            }
            _ => {
                self.last_error = ERROR_INVALID_PARAMETER;
                false
            }
        }
    }

    pub fn toggle_pause_printer(&mut self) -> bool {
        let now_paused = !self.active_printer().paused;
        self.active_printer_mut().paused = now_paused;
        now_paused
    }

    pub fn toggle_offline_printer(&mut self) -> bool {
        let now_offline = !self.active_printer().offline;
        self.active_printer_mut().offline = now_offline;
        let pname = self.active_printer().name.clone();
        for job in &mut self.jobs {
            if job.printer_name == pname {
                if now_offline && job.status != JobStatus::Paused {
                    job.status = JobStatus::Offline;
                    job.status_flags = JOB_STATUS_OFFLINE;
                } else if !now_offline && job.status == JobStatus::Offline {
                    job.status = JobStatus::Queued;
                    job.status_flags = 0;
                }
            }
        }
        now_offline
    }

    /// Cancel all queued documents for the active printer (`PRINTER_CONTROL_PURGE`).
    pub fn cancel_all_documents(&mut self) -> usize {
        let active_name = self.active_printer().name.clone();
        let before = self.jobs.len();
        self.jobs.retain(|j| j.printer_name != active_name);
        let removed = before - self.jobs.len();
        self.selected_job_id = None;
        if let ActiveDialog::JobProperties(id) = self.active_dialog {
            if self.job(id).is_none() {
                self.active_dialog = ActiveDialog::Queue;
            }
        }
        removed
    }

    /// Advance the print spooler by one timer tick (`spoolsv.exe` scheduler loop).
    ///
    /// - Paused or offline printers do not advance printing.
    /// - Restarting jobs reset to Spooling.
    /// - Spooling jobs finish spooling into Queued / Printing.
    /// - The front-most active job on each ready printer advances 1 page per tick
    ///   and completes when `pages_printed >= total_pages`.
    pub fn advance_spooler_tick(&mut self) {
        self.tick_count = self.tick_count.wrapping_add(1);
        if !self.spooler_running {
            return;
        }

        let mut completed_ids: Vec<u32> = Vec::new();
        let printer_states: Vec<(String, bool, bool)> = self
            .printers
            .iter()
            .map(|p| (p.name.clone(), p.paused, p.offline))
            .collect();

        for (pname, paused, offline) in printer_states {
            if paused || offline {
                continue;
            }
            let mut printed_one_this_tick = false;
            for job in &mut self.jobs {
                if job.printer_name != pname {
                    continue;
                }
                match job.status {
                    JobStatus::Restarting => {
                        job.pages_printed = 0;
                        job.bytes_spooled = job.size_bytes / 2;
                        job.status = JobStatus::Spooling;
                        job.status_flags = JOB_STATUS_SPOOLING;
                    }
                    JobStatus::Spooling => {
                        job.bytes_spooled = job.size_bytes;
                        job.status = JobStatus::Queued;
                        job.status_flags = 0;
                    }
                    JobStatus::Queued => {
                        if !printed_one_this_tick {
                            job.status = JobStatus::Printing;
                            job.status_flags = JOB_STATUS_PRINTING;
                            job.pages_printed = (job.pages_printed + 1).min(job.total_pages);
                            printed_one_this_tick = true;
                            if job.pages_printed >= job.total_pages {
                                job.status = JobStatus::Printed;
                                job.status_flags = JOB_STATUS_PRINTED | JOB_STATUS_COMPLETE;
                                completed_ids.push(job.job_id);
                            }
                        }
                    }
                    JobStatus::Printing => {
                        if !printed_one_this_tick {
                            job.pages_printed = (job.pages_printed + 1).min(job.total_pages);
                            printed_one_this_tick = true;
                            if job.pages_printed >= job.total_pages {
                                job.status = JobStatus::Printed;
                                job.status_flags = JOB_STATUS_PRINTED | JOB_STATUS_COMPLETE;
                                completed_ids.push(job.job_id);
                            }
                        }
                    }
                    JobStatus::Deleting => {
                        completed_ids.push(job.job_id);
                    }
                    JobStatus::Paused
                    | JobStatus::Printed
                    | JobStatus::Error
                    | JobStatus::Offline => {}
                }
            }
        }

        if !completed_ids.is_empty() {
            self.jobs.retain(|j| !completed_ids.contains(&j.job_id));
            if let Some(sel) = self.selected_job_id {
                if self.job(sel).is_none() {
                    let active_name = self.active_printer().name.clone();
                    self.selected_job_id = self
                        .jobs
                        .iter()
                        .find(|j| j.printer_name == active_name)
                        .map(|j| j.job_id);
                }
            }
        }
    }

    pub fn toggle_sort_column(&mut self, col: usize) {
        if col >= QUEUE_COLUMNS.len() {
            return;
        }
        if self.sort_column == col {
            self.sort_ascending = !self.sort_ascending;
        } else {
            self.sort_column = col;
            self.sort_ascending = true;
        }
    }

    pub fn move_selection(&mut self, delta: i32) {
        let visible_ids: Vec<u32> = self.visible_jobs().iter().map(|j| j.job_id).collect();
        if visible_ids.is_empty() {
            self.selected_job_id = None;
            return;
        }
        let cur_idx = self
            .selected_job_id
            .and_then(|id| visible_ids.iter().position(|&v| v == id))
            .unwrap_or(0);
        let next_idx = if delta < 0 {
            cur_idx.saturating_sub((-delta) as usize)
        } else {
            (cur_idx + delta as usize).min(visible_ids.len() - 1)
        };
        self.selected_job_id = Some(visible_ids[next_idx]);
    }

    // ========================================================================
    // Win32 Message & WM_COMMAND Dispatch
    // ========================================================================

    /// Dispatch a Win32 window/dialog message (`WndProc` / `DlgProc`).
    pub fn dispatch_message(
        &mut self,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> DispatchResult {
        match msg {
            WM_CREATE | WM_INITDIALOG => {
                self.window_open = true;
                DispatchResult::handled("Print Queue initialized")
            }
            WM_COMMAND => self.dispatch_wm_command(wparam, lparam),
            WM_TIMER => {
                self.advance_spooler_tick();
                DispatchResult::handled_quiet()
            }
            WM_KEYDOWN => self.dispatch_keydown(wparam as u16),
            WM_CLOSE => {
                if self.active_dialog != ActiveDialog::Queue {
                    self.active_dialog = ActiveDialog::Queue;
                    DispatchResult::handled("Closed modal dialog")
                } else {
                    self.window_open = false;
                    DispatchResult {
                        handled: true,
                        redraw: true,
                        closed: true,
                        status_message: Some("Print Queue closed".to_string()),
                    }
                }
            }
            WM_SIZE => DispatchResult::handled_quiet(),
            _ => DispatchResult::unhandled(),
        }
    }

    /// Dispatch Win32 `WM_COMMAND` (`LOWORD(wParam)` = command/control ID).
    pub fn dispatch_wm_command(&mut self, wparam: usize, _lparam: isize) -> DispatchResult {
        let cmd_id = (wparam & 0xFFFF) as u32;
        match cmd_id {
            // Modal OK / Cancel
            IDOK | IDCANCEL => {
                if self.active_dialog != ActiveDialog::Queue {
                    self.active_dialog = ActiveDialog::Queue;
                    DispatchResult::handled("Dialog dismissed")
                } else {
                    DispatchResult::unhandled()
                }
            }

            // Document actions (menu + toolbar buttons)
            IDM_DOC_PAUSE | IDC_BTN_PAUSE_JOB => {
                if let Some(id) = self.selected_job_id {
                    if self.pause_job(id) {
                        return DispatchResult::handled(format!("Paused job #{}", id));
                    }
                }
                DispatchResult::handled("No active job to pause")
            }
            IDM_DOC_RESUME | IDC_BTN_RESUME_JOB => {
                if let Some(id) = self.selected_job_id {
                    if self.resume_job(id) {
                        return DispatchResult::handled(format!("Resumed job #{}", id));
                    }
                }
                DispatchResult::handled("No paused job to resume")
            }
            IDM_DOC_RESTART | IDC_BTN_RESTART_JOB => {
                if let Some(id) = self.selected_job_id {
                    if self.restart_job(id) {
                        return DispatchResult::handled(format!("Restarted job #{}", id));
                    }
                }
                DispatchResult::handled("No job selected to restart")
            }
            IDM_DOC_CANCEL | IDC_BTN_CANCEL_JOB => {
                if let Some(id) = self.selected_job_id {
                    if self.cancel_job(id) {
                        return DispatchResult::handled(format!("Canceled job #{}", id));
                    }
                }
                DispatchResult::handled("No job selected to cancel")
            }
            IDM_DOC_PROPERTIES => {
                if let Some(id) = self.selected_job_id {
                    if self.job(id).is_some() {
                        self.active_dialog = ActiveDialog::JobProperties(id);
                        return DispatchResult::handled(format!(
                            "Opened properties for job #{}",
                            id
                        ));
                    }
                }
                DispatchResult::handled("Select a document to view properties")
            }

            // Printer menu actions
            IDM_PRINTER_PAUSE | IDC_BTN_PAUSE_PRINTER => {
                let paused = self.toggle_pause_printer();
                if paused {
                    DispatchResult::handled("Printer paused")
                } else {
                    DispatchResult::handled("Printer resumed")
                }
            }
            IDM_PRINTER_USE_OFFLINE => {
                let offline = self.toggle_offline_printer();
                if offline {
                    DispatchResult::handled("Printer set to offline mode")
                } else {
                    DispatchResult::handled("Printer set to online mode")
                }
            }
            IDM_PRINTER_CANCEL_ALL | IDC_BTN_CANCEL_ALL => {
                let count = self.cancel_all_documents();
                DispatchResult::handled(format!("Canceled {} document(s)", count))
            }
            IDM_PRINTER_SET_DEFAULT => {
                let name = self.active_printer().name.clone();
                self.set_default_printer(&name);
                DispatchResult::handled(format!("{} set as default printer", name))
            }
            IDM_PRINTER_PROPERTIES | IDM_PRINTER_PREFERENCES | IDM_PRINTER_SHARING => {
                self.active_dialog = ActiveDialog::PrinterProperties;
                DispatchResult::handled("Opened Printer Properties")
            }
            IDM_PRINTER_PRINT_TEST_PAGE | IDC_BTN_PRINT_TEST | IDC_PRNPROP_TEST_PAGE => {
                let id = self.print_test_page();
                DispatchResult::handled(format!("Queued Test Page (job #{})", id))
            }
            IDM_PRINTER_SWITCH_PDF => {
                self.select_printer_by_name(PRINTER_NAME_PDF);
                DispatchResult::handled(format!("Switched to {}", PRINTER_NAME_PDF))
            }
            IDM_PRINTER_SWITCH_XPS => {
                self.select_printer_by_name(PRINTER_NAME_XPS);
                DispatchResult::handled(format!("Switched to {}", PRINTER_NAME_XPS))
            }
            IDM_PRINTER_CONNECT => {
                DispatchResult::handled(format!("Connected to {}", self.active_printer().name))
            }
            IDM_PRINTER_CLOSE => {
                self.window_open = false;
                DispatchResult {
                    handled: true,
                    redraw: true,
                    closed: true,
                    status_message: Some("Print Queue closed".to_string()),
                }
            }

            // View menu actions
            IDM_VIEW_REFRESH => DispatchResult::handled("Queue refreshed"),
            IDM_VIEW_STATUS_BAR => {
                self.show_status_bar = !self.show_status_bar;
                DispatchResult::handled(if self.show_status_bar {
                    "Status bar shown"
                } else {
                    "Status bar hidden"
                })
            }

            _ => DispatchResult::unhandled(),
        }
    }

    fn dispatch_keydown(&mut self, vk: u16) -> DispatchResult {
        match vk {
            VK_F5 => self.dispatch_wm_command(IDM_VIEW_REFRESH as usize, 0),
            VK_DELETE => self.dispatch_wm_command(IDM_DOC_CANCEL as usize, 0),
            VK_UP => {
                self.move_selection(-1);
                DispatchResult::handled_quiet()
            }
            VK_DOWN => {
                self.move_selection(1);
                DispatchResult::handled_quiet()
            }
            VK_ESCAPE => {
                if self.active_dialog != ActiveDialog::Queue {
                    self.active_dialog = ActiveDialog::Queue;
                    DispatchResult::handled("Closed dialog")
                } else {
                    DispatchResult::unhandled()
                }
            }
            VK_RETURN => {
                if self.active_dialog != ActiveDialog::Queue {
                    self.active_dialog = ActiveDialog::Queue;
                    DispatchResult::handled("Confirmed dialog")
                } else {
                    self.dispatch_wm_command(IDM_DOC_PROPERTIES as usize, 0)
                }
            }
            _ => DispatchResult::unhandled(),
        }
    }

    /// Handle a left mouse click inside the rendered Print Queue window.
    pub fn handle_click(&mut self, px: i32, py: i32, width: u32, height: u32) -> DispatchResult {
        let w = width as i32;
        let h = height as i32;
        if w < 120 || h < 100 {
            return DispatchResult::unhandled();
        }

        // If modal is open, clicking OK/Cancel dismisses it.
        if self.active_dialog != ActiveDialog::Queue {
            self.active_dialog = ActiveDialog::Queue;
            return DispatchResult::handled("Dismissed modal dialog");
        }

        // Toolbar row (y: 44..72): printer switcher tabs + job action buttons.
        if (44..72).contains(&py) {
            if (8..154).contains(&px) {
                return self.dispatch_wm_command(IDM_PRINTER_SWITCH_PDF as usize, 0);
            }
            if (158..318).contains(&px) {
                return self.dispatch_wm_command(IDM_PRINTER_SWITCH_XPS as usize, 0);
            }
            if (326..378).contains(&px) {
                return self.dispatch_wm_command(IDM_DOC_PAUSE as usize, 0);
            }
            if (382..440).contains(&px) {
                return self.dispatch_wm_command(IDM_DOC_RESUME as usize, 0);
            }
            if (444..504).contains(&px) {
                return self.dispatch_wm_command(IDM_DOC_RESTART as usize, 0);
            }
            if (508..564).contains(&px) {
                return self.dispatch_wm_command(IDM_DOC_CANCEL as usize, 0);
            }
        }

        // Column header row (y: 76..98): sort by clicked column.
        let list_x = 6;
        let list_w = (w - 12).max(60);
        if (76..98).contains(&py) && px >= list_x && px < list_x + list_w {
            let col_widths = compute_column_widths(list_w);
            let mut cx = list_x;
            for (idx, cw) in col_widths.iter().enumerate() {
                if px >= cx && px < cx + *cw {
                    self.toggle_sort_column(idx);
                    return DispatchResult::handled(format!(
                        "Sorted by {}",
                        QUEUE_COLUMNS[idx].title
                    ));
                }
                cx += *cw;
            }
        }

        // ListView rows (y >= 98).
        let status_h = if self.show_status_bar { 22 } else { 0 };
        let list_bottom = h - status_h - 6;
        if py >= 98 && py < list_bottom && px >= list_x && px < list_x + list_w {
            let row_idx = ((py - 98) / 20) as usize;
            let visible_ids: Vec<u32> = self.visible_jobs().iter().map(|j| j.job_id).collect();
            if let Some(&job_id) = visible_ids.get(row_idx) {
                self.selected_job_id = Some(job_id);
                return DispatchResult::handled(format!("Selected job #{}", job_id));
            }
        }

        DispatchResult::unhandled()
    }

    // ========================================================================
    // Self-Contained RGBA32 Software Renderer
    // ========================================================================

    /// Render the Print Queue window into an RGBA32 buffer of `width * height * 4` bytes.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut fb = Framebuffer::new(width, height);
        if width == 0 || height == 0 {
            return fb.pixels;
        }

        let w = width as i32;
        let h = height as i32;

        // Classic Win32 dialog face background (#ECE9D8) and outer border.
        fb.fill_rect(0, 0, w, h, COLOR_BTNFACE);
        fb.draw_rect_outline(0, 0, w, h, COLOR_WINDOW_BORDER);

        // Title bar (classic Windows Luna blue gradient, 24px).
        fb.fill_hgradient(1, 1, w - 2, 23, COLOR_TITLE_LEFT, COLOR_TITLE_RIGHT);
        draw_printer_glyph(&mut fb, 6, 5);
        fb.draw_text(24, 9, &self.window_title(), COLOR_WHITE);

        // Caption buttons (_, [], X) on right side of title bar.
        if w >= 120 {
            draw_caption_button(&mut fb, w - 58, 4, 16, 16, "_", COLOR_BTNFACE, COLOR_BLACK);
            draw_caption_button(&mut fb, w - 40, 4, 16, 16, "[]", COLOR_BTNFACE, COLOR_BLACK);
            draw_caption_button(&mut fb, w - 22, 4, 16, 16, "X", COLOR_CLOSE_RED, COLOR_WHITE);
        }

        // Menu bar (y: 24..42): Printer | Document | View.
        fb.fill_rect(1, 24, w - 2, 18, COLOR_MENUBAR);
        fb.fill_rect(1, 41, w - 2, 1, COLOR_BTNSHADOW);
        fb.draw_text(10, 29, "Printer", COLOR_BLACK);
        fb.draw_text(64, 29, "Document", COLOR_BLACK);
        fb.draw_text(128, 29, "View", COLOR_BLACK);

        // Toolbar strip (y: 42..74): virtual printer selector + job action buttons.
        fb.fill_rect(1, 42, w - 2, 32, COLOR_BTNFACE);
        fb.fill_rect(1, 73, w - 2, 1, COLOR_BTNSHADOW);

        let pdf_active = self.active_printer().name == PRINTER_NAME_PDF;
        let xps_active = self.active_printer().name == PRINTER_NAME_XPS;
        draw_toolbar_button(&mut fb, 8, 47, 146, 22, "Print to PDF", pdf_active, true);
        draw_toolbar_button(&mut fb, 158, 47, 160, 22, "XPS Document Writer", xps_active, true);

        let has_sel = self.selected_job_id.is_some();
        draw_toolbar_button(&mut fb, 326, 47, 52, 22, "Pause", false, has_sel);
        draw_toolbar_button(&mut fb, 382, 47, 58, 22, "Resume", false, has_sel);
        draw_toolbar_button(&mut fb, 444, 47, 60, 22, "Restart", false, has_sel);
        draw_toolbar_button(&mut fb, 508, 47, 56, 22, "Cancel", false, has_sel);

        // SysListView32 container (sunken 3D edge).
        let status_h = if self.show_status_bar { 22 } else { 0 };
        let list_x = 6;
        let list_y = 76;
        let list_w = (w - 12).max(0);
        let list_h = (h - list_y - status_h - 6).max(0);

        if list_w > 4 && list_h > 24 {
            fb.fill_rect(list_x, list_y, list_w, list_h, COLOR_WHITE);
            fb.draw_sunken_edge(list_x, list_y, list_w, list_h);

            // Column headers: Document Name | Status | Owner | Pages | Size | Submitted.
            let col_widths = compute_column_widths(list_w - 2);
            let mut cx = list_x + 1;
            let header_y = list_y + 1;
            let header_h = 21;
            for (idx, col) in QUEUE_COLUMNS.iter().enumerate() {
                let cw = col_widths[idx];
                if cw <= 0 {
                    continue;
                }
                fb.fill_rect(cx, header_y, cw, header_h, COLOR_HEADER_BG);
                fb.fill_rect(cx, header_y + header_h - 1, cw, 1, COLOR_BTNSHADOW);
                fb.fill_rect(cx + cw - 1, header_y + 2, 1, header_h - 4, COLOR_BTNSHADOW);
                let label = if self.sort_column == idx {
                    if self.sort_ascending {
                        format!("{} ^", col.title)
                    } else {
                        format!("{} v", col.title)
                    }
                } else {
                    col.title.to_string()
                };
                fb.draw_text_clipped(cx + 5, header_y + 7, cw - 8, &label, COLOR_BLACK);
                cx += cw;
            }

            // Job rows.
            let visible = self.visible_jobs();
            let mut ry = header_y + header_h;
            let max_y = list_y + list_h - 1;
            for (row_idx, job) in visible.iter().enumerate() {
                if ry + 20 > max_y {
                    break;
                }
                let selected = self.selected_job_id == Some(job.job_id);
                let row_bg = if selected {
                    COLOR_SELECTION_BG
                } else if row_idx % 2 == 1 {
                    COLOR_ROW_ALT
                } else {
                    COLOR_WHITE
                };
                fb.fill_rect(list_x + 1, ry, list_w - 2, 20, row_bg);

                let cells = job.row_cells();
                let mut cell_x = list_x + 1;
                for (col_idx, cell_text) in cells.iter().enumerate() {
                    let cw = col_widths[col_idx];
                    if cw <= 0 {
                        continue;
                    }
                    let fg = if selected {
                        COLOR_WHITE
                    } else if col_idx == 1 {
                        match job.status {
                            JobStatus::Error => COLOR_STATUS_ERROR,
                            JobStatus::Paused | JobStatus::Offline => COLOR_STATUS_PAUSED,
                            JobStatus::Printing => COLOR_STATUS_PRINTING,
                            _ => COLOR_BLACK,
                        }
                    } else {
                        COLOR_BLACK
                    };
                    fb.draw_text_clipped(cell_x + 5, ry + 6, cw - 8, cell_text, fg);
                    cell_x += cw;
                }
                ry += 20;
            }
        }

        // Optional status bar at bottom.
        if self.show_status_bar && h >= 44 {
            let sb_y = h - status_h;
            fb.fill_rect(1, sb_y, w - 2, status_h - 1, COLOR_BTNFACE);
            fb.fill_rect(1, sb_y, w - 2, 1, COLOR_BTNSHADOW);
            fb.draw_text_clipped(8, sb_y + 7, w - 16, &self.status_bar_text(), COLOR_BLACK);
        }

        // Modal dialog overlay (Job Properties or Printer Properties).
        match self.active_dialog {
            ActiveDialog::Queue => {}
            ActiveDialog::JobProperties(job_id) => {
                self.render_job_properties_modal(&mut fb, job_id);
            }
            ActiveDialog::PrinterProperties => {
                self.render_printer_properties_modal(&mut fb);
            }
        }

        fb.pixels
    }

    fn render_job_properties_modal(&self, fb: &mut Framebuffer, job_id: u32) {
        let mw = 320.min(fb.width as i32 - 20).max(160);
        let mh = 180.min(fb.height as i32 - 20).max(110);
        let mx = ((fb.width as i32) - mw) / 2;
        let my = ((fb.height as i32) - mh) / 2;

        fb.fill_rect(mx + 3, my + 3, mw, mh, COLOR_MODAL_SHADOW);
        fb.fill_rect(mx, my, mw, mh, COLOR_BTNFACE);
        fb.draw_rect_outline(mx, my, mw, mh, COLOR_WINDOW_BORDER);
        fb.fill_hgradient(mx + 1, my + 1, mw - 2, 20, COLOR_TITLE_LEFT, COLOR_TITLE_RIGHT);
        fb.draw_text_clipped(mx + 8, my + 7, mw - 16, "Document Properties", COLOR_WHITE);

        if let Some(job) = self.job(job_id) {
            let lines = [
                format!("Document: {}", job.document_name),
                format!("Owner: {}", job.owner),
                format!("Status: {}", job.status.display_text()),
                format!("Pages: {}", job.format_pages()),
                format!("Size: {}", job.format_size()),
                format!("Submitted: {}", job.submitted),
                format!("Datatype: {}  Priority: {}", job.datatype, job.priority),
            ];
            for (i, line) in lines.iter().enumerate() {
                fb.draw_text_clipped(mx + 12, my + 30 + (i as i32) * 16, mw - 24, line, COLOR_BLACK);
            }
        }

        draw_toolbar_button(fb, mx + mw - 72, my + mh - 28, 60, 20, "OK", true, true);
    }

    fn render_printer_properties_modal(&self, fb: &mut Framebuffer) {
        let mw = 340.min(fb.width as i32 - 20).max(160);
        let mh = 170.min(fb.height as i32 - 20).max(110);
        let mx = ((fb.width as i32) - mw) / 2;
        let my = ((fb.height as i32) - mh) / 2;

        fb.fill_rect(mx + 3, my + 3, mw, mh, COLOR_MODAL_SHADOW);
        fb.fill_rect(mx, my, mw, mh, COLOR_BTNFACE);
        fb.draw_rect_outline(mx, my, mw, mh, COLOR_WINDOW_BORDER);
        fb.fill_hgradient(mx + 1, my + 1, mw - 2, 20, COLOR_TITLE_LEFT, COLOR_TITLE_RIGHT);
        fb.draw_text_clipped(mx + 8, my + 7, mw - 16, "Printer Properties", COLOR_WHITE);

        let p = self.active_printer();
        let lines = [
            format!("Printer: {}", p.name),
            format!("Driver: {}", p.driver_name),
            format!("Port: {}", p.port_name),
            format!("Location: {}", p.location),
            format!("Resolution: {} DPI  Default: {}", p.dpi, p.is_default),
        ];
        for (i, line) in lines.iter().enumerate() {
            fb.draw_text_clipped(mx + 12, my + 32 + (i as i32) * 18, mw - 24, line, COLOR_BLACK);
        }

        draw_toolbar_button(fb, mx + mw - 72, my + mh - 28, 60, 20, "OK", true, true);
    }
}

// ============================================================================
// Internal RGBA32 Rasterizer & 5x7 Bitmap Font
// ============================================================================

const COLOR_WHITE: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const COLOR_BLACK: [u8; 4] = [0x10, 0x10, 0x10, 0xFF];
const COLOR_BTNFACE: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];
const COLOR_BTNHIGHLIGHT: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const COLOR_BTNSHADOW: [u8; 4] = [0xAC, 0xA8, 0x99, 0xFF];
const COLOR_MENUBAR: [u8; 4] = [0xF5, 0xF3, 0xEB, 0xFF];
const COLOR_HEADER_BG: [u8; 4] = [0xEB, 0xEA, 0xDB, 0xFF];
const COLOR_WINDOW_BORDER: [u8; 4] = [0x00, 0x54, 0xE3, 0xFF];
const COLOR_TITLE_LEFT: [u8; 4] = [0x00, 0x58, 0xEE, 0xFF];
const COLOR_TITLE_RIGHT: [u8; 4] = [0x3B, 0x93, 0xFF, 0xFF];
const COLOR_CLOSE_RED: [u8; 4] = [0xD9, 0x43, 0x36, 0xFF];
const COLOR_SELECTION_BG: [u8; 4] = [0x31, 0x6A, 0xC5, 0xFF];
const COLOR_ROW_ALT: [u8; 4] = [0xF7, 0xF9, 0xFC, 0xFF];
const COLOR_ACTIVE_TAB: [u8; 4] = [0xD4, 0xE5, 0xFA, 0xFF];
const COLOR_DISABLED_TXT: [u8; 4] = [0x88, 0x86, 0x7C, 0xFF];
const COLOR_STATUS_ERROR: [u8; 4] = [0xC6, 0x28, 0x28, 0xFF];
const COLOR_STATUS_PAUSED: [u8; 4] = [0xA8, 0x64, 0x00, 0xFF];
const COLOR_STATUS_PRINTING: [u8; 4] = [0x15, 0x65, 0xC0, 0xFF];
const COLOR_MODAL_SHADOW: [u8; 4] = [0x60, 0x60, 0x60, 0xFF];

fn compute_column_widths(total_width: i32) -> [i32; 6] {
    let default_sum: i32 = QUEUE_COLUMNS.iter().map(|c| c.default_width_px).sum();
    let mut widths = [0i32; 6];
    let mut assigned = 0;
    for (i, col) in QUEUE_COLUMNS.iter().enumerate() {
        if i == QUEUE_COLUMNS.len() - 1 {
            widths[i] = (total_width - assigned).max(0);
        } else {
            let scaled = mul_div(col.default_width_px, total_width, default_sum).max(24);
            widths[i] = scaled.min((total_width - assigned).max(0));
            assigned += widths[i];
        }
    }
    widths
}

struct Framebuffer {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

impl Framebuffer {
    fn new(width: u32, height: u32) -> Self {
        let len = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        Self {
            width,
            height,
            pixels: vec![0u8; len],
        }
    }

    fn put_pixel(&mut self, x: i32, y: i32, rgba: [u8; 4]) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
        if idx + 3 < self.pixels.len() {
            self.pixels[idx] = rgba[0];
            self.pixels[idx + 1] = rgba[1];
            self.pixels[idx + 2] = rgba[2];
            self.pixels[idx + 3] = rgba[3];
        }
    }

    fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
        if w <= 0 || h <= 0 {
            return;
        }
        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = (x + w).min(self.width as i32);
        let y1 = (y + h).min(self.height as i32);
        for py in y0..y1 {
            for px in x0..x1 {
                self.put_pixel(px, py, rgba);
            }
        }
    }

    fn fill_hgradient(&mut self, x: i32, y: i32, w: i32, h: i32, left: [u8; 4], right: [u8; 4]) {
        if w <= 0 || h <= 0 {
            return;
        }
        let denom = (w - 1).max(1) as u32;
        for dx in 0..w {
            let t = dx as u32;
            let c = [
                ((left[0] as u32 * (denom - t) + right[0] as u32 * t) / denom) as u8,
                ((left[1] as u32 * (denom - t) + right[1] as u32 * t) / denom) as u8,
                ((left[2] as u32 * (denom - t) + right[2] as u32 * t) / denom) as u8,
                0xFF,
            ];
            for dy in 0..h {
                self.put_pixel(x + dx, y + dy, c);
            }
        }
    }

    fn draw_rect_outline(&mut self, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
        self.fill_rect(x, y, w, 1, rgba);
        self.fill_rect(x, y + h - 1, w, 1, rgba);
        self.fill_rect(x, y, 1, h, rgba);
        self.fill_rect(x + w - 1, y, 1, h, rgba);
    }

    fn draw_sunken_edge(&mut self, x: i32, y: i32, w: i32, h: i32) {
        self.fill_rect(x, y, w, 1, COLOR_BTNSHADOW);
        self.fill_rect(x, y, 1, h, COLOR_BTNSHADOW);
        self.fill_rect(x, y + h - 1, w, 1, COLOR_BTNHIGHLIGHT);
        self.fill_rect(x + w - 1, y, 1, h, COLOR_BTNHIGHLIGHT);
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, rgba: [u8; 4]) {
        let mut cx = x;
        for ch in text.chars() {
            let glyph = glyph_5x7(ch);
            for (row, bits) in glyph.iter().enumerate() {
                for col in 0..5 {
                    if (bits >> (4 - col)) & 1 != 0 {
                        self.put_pixel(cx + col, y + row as i32, rgba);
                    }
                }
            }
            cx += 6;
        }
    }

    fn draw_text_clipped(&mut self, x: i32, y: i32, max_w: i32, text: &str, rgba: [u8; 4]) {
        if max_w < 6 {
            return;
        }
        let max_chars = (max_w / 6) as usize;
        let char_count = text.chars().count();
        if char_count <= max_chars {
            self.draw_text(x, y, text, rgba);
        } else if max_chars >= 3 {
            let mut truncated: String = text.chars().take(max_chars - 2).collect();
            truncated.push_str("..");
            self.draw_text(x, y, &truncated, rgba);
        }
    }
}

fn draw_printer_glyph(fb: &mut Framebuffer, x: i32, y: i32) {
    // 14x14 mini printer icon in title bar.
    fb.fill_rect(x + 3, y + 1, 8, 4, COLOR_WHITE);
    fb.fill_rect(x + 1, y + 5, 12, 6, [0xD8, 0xDC, 0xE4, 0xFF]);
    fb.draw_rect_outline(x + 1, y + 5, 12, 6, COLOR_BLACK);
    fb.fill_rect(x + 3, y + 9, 8, 4, COLOR_WHITE);
    fb.fill_rect(x + 10, y + 7, 2, 1, [0x2E, 0xB8, 0x2E, 0xFF]);
}

fn draw_caption_button(
    fb: &mut Framebuffer,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    bg: [u8; 4],
    fg: [u8; 4],
) {
    fb.fill_rect(x, y, w, h, bg);
    fb.draw_rect_outline(x, y, w, h, COLOR_WHITE);
    let tx = x + ((w - (label.len() as i32 * 6)) / 2).max(1);
    fb.draw_text(tx, y + 5, label, fg);
}

fn draw_toolbar_button(
    fb: &mut Framebuffer,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    active: bool,
    enabled: bool,
) {
    let bg = if active { COLOR_ACTIVE_TAB } else { COLOR_BTNFACE };
    fb.fill_rect(x, y, w, h, bg);
    fb.fill_rect(
        x,
        y,
        w,
        1,
        if active {
            COLOR_WINDOW_BORDER
        } else {
            COLOR_BTNHIGHLIGHT
        },
    );
    fb.fill_rect(
        x,
        y,
        1,
        h,
        if active {
            COLOR_WINDOW_BORDER
        } else {
            COLOR_BTNHIGHLIGHT
        },
    );
    fb.fill_rect(
        x,
        y + h - 1,
        w,
        1,
        if active {
            COLOR_WINDOW_BORDER
        } else {
            COLOR_BTNSHADOW
        },
    );
    fb.fill_rect(
        x + w - 1,
        y,
        1,
        h,
        if active {
            COLOR_WINDOW_BORDER
        } else {
            COLOR_BTNSHADOW
        },
    );
    let fg = if enabled {
        COLOR_BLACK
    } else {
        COLOR_DISABLED_TXT
    };
    fb.draw_text_clipped(x + 6, y + 7, w - 10, label, fg);
}

/// Minimal 5x7 ASCII bitmap font covering digits, uppercase, lowercase, and punctuation.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        'A' | 'a' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' | 'b' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' | 'c' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' | 'd' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' | 'e' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' | 'f' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' | 'g' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' | 'h' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' | 'i' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' | 'j' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' | 'k' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' | 'l' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' | 'm' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' | 'n' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' | 'o' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' | 'p' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' | 'q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' | 'r' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' | 's' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' | 't' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' | 'u' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' | 'v' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' | 'w' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' | 'x' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' | 'y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' | 'z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x01, 0x0E],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '^' => [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0A, 0x1F, 0x0A, 0x0A, 0x1F, 0x0A, 0x00],
        ' ' => [0x00; 7],
        _ => [0x0E, 0x11, 0x02, 0x04, 0x04, 0x00, 0x04],
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dialog_specs_and_dlu_mapping() {
        assert_eq!(DLG_PRINT_QUEUE.res_id, IDD_PRINT_QUEUE);
        assert_eq!(DLG_PRINT_QUEUE.title, PRINTER_NAME_PDF);
        assert_eq!(DLG_PRINT_QUEUE.controls.len(), 9);
        assert_eq!(DLG_DOCUMENT_PROPERTIES.res_id, IDD_DOCUMENT_PROPERTIES);
        assert_eq!(DLG_PRINTER_PROPERTIES.res_id, IDD_PRINTER_PROPERTIES);

        let rect = DialogBaseUnits::MS_SHELL_DLG_8.map_rect(4, 24, 436, 176);
        assert_eq!(rect, PxRect { x: 6, y: 39, w: 654, h: 286 });
        assert!(rect.contains(10, 40));
        assert!(!rect.contains(0, 0));

        assert_eq!(MENU_PRINT_QUEUE.len(), 3);
        assert_eq!(MENU_PRINT_QUEUE[0].text, "&Printer");
        assert_eq!(MENU_PRINT_QUEUE[1].text, "&Document");
        assert_eq!(MENU_PRINT_QUEUE[2].text, "&View");
        assert_eq!(ACCEL_PRINT_QUEUE.len(), 5);
    }

    #[test]
    fn queue_columns_match_windows_print_queue() {
        let titles: Vec<&str> = QUEUE_COLUMNS.iter().map(|c| c.title).collect();
        assert_eq!(
            titles,
            vec![
                "Document Name",
                "Status",
                "Owner",
                "Pages",
                "Size",
                "Submitted",
            ]
        );
    }

    #[test]
    fn default_printers_include_pdf_and_xps() {
        let mut state = PrintSpoolerState::new();
        assert_eq!(state.printers.len(), 2);
        assert_eq!(state.printers[0].name, PRINTER_NAME_PDF);
        assert!(state.printers[0].is_default);
        assert_eq!(state.printers[1].name, PRINTER_NAME_XPS);
        assert!(!state.printers[1].is_default);

        assert!(state.select_printer_by_name(PRINTER_NAME_XPS));
        assert_eq!(state.active_printer().name, PRINTER_NAME_XPS);
        assert!(state.set_default_printer(PRINTER_NAME_XPS));
        assert!(!state.printers[0].is_default);
        assert!(state.printers[1].is_default);

        assert!(!state.select_printer_by_name("Nonexistent Printer"));
        assert_eq!(state.last_error, ERROR_PRINTER_NOT_FOUND);
    }

    #[test]
    fn job_lifecycle_pause_resume_restart_cancel() {
        let mut state = PrintSpoolerState::new();
        let id = state.submit_job(
            PRINTER_NAME_PDF,
            "Spec_Sheet.pdf",
            "vida",
            4,
            262_144,
            "2:00:00 PM 12/14/2026",
        );
        assert_eq!(id, 1);
        assert_eq!(state.job(id).unwrap().status, JobStatus::Spooling);

        // Tick 1: Spooling -> Queued.
        state.advance_spooler_tick();
        assert_eq!(state.job(id).unwrap().status, JobStatus::Queued);

        // Tick 2: Queued -> Printing (1/4).
        state.advance_spooler_tick();
        let job = state.job(id).unwrap();
        assert_eq!(job.status, JobStatus::Printing);
        assert_eq!(job.pages_printed, 1);
        assert_eq!(job.format_pages(), "1/4");
        assert_eq!(job.format_size(), "256 KB");

        // Pause job: ticking must not advance pages.
        assert!(state.pause_job(id));
        assert_eq!(state.job(id).unwrap().status, JobStatus::Paused);
        state.advance_spooler_tick();
        assert_eq!(state.job(id).unwrap().pages_printed, 1);

        // Resume job: returns to Printing and advances.
        assert!(state.resume_job(id));
        assert_eq!(state.job(id).unwrap().status, JobStatus::Printing);
        state.advance_spooler_tick();
        assert_eq!(state.job(id).unwrap().pages_printed, 2);

        // Restart job: resets pages_printed to 0 and enters Restarting -> Spooling.
        assert!(state.restart_job(id));
        assert_eq!(state.job(id).unwrap().status, JobStatus::Restarting);
        assert_eq!(state.job(id).unwrap().pages_printed, 0);
        state.advance_spooler_tick();
        assert_eq!(state.job(id).unwrap().status, JobStatus::Spooling);

        // Cancel job: removes from queue.
        assert!(state.cancel_job(id));
        assert!(state.job(id).is_none());
        assert!(state.visible_jobs().is_empty());
    }

    #[test]
    fn spooler_completes_job_when_all_pages_printed() {
        let mut state = PrintSpoolerState::new();
        let id = state.submit_job(
            PRINTER_NAME_XPS,
            "OnePage.xps",
            "vida",
            1,
            8_192,
            "2:01:00 PM 12/14/2026",
        );
        // Tick 1: Spooling -> Queued.
        state.advance_spooler_tick();
        assert_eq!(state.job(id).unwrap().status, JobStatus::Queued);
        // Tick 2: Queued -> Printing -> 1/1 -> Printed -> removed from queue.
        state.advance_spooler_tick();
        assert!(state.job(id).is_none());
    }

    #[test]
    fn wm_command_dispatch_covers_document_and_printer_actions() {
        let mut state = PrintSpoolerState::with_sample_jobs();
        let first_id = state.selected_job_id.unwrap();

        // Pause selected document via WM_COMMAND.
        let r = state.dispatch_message(WM_COMMAND, IDM_DOC_PAUSE as usize, 0);
        assert!(r.handled);
        assert_eq!(state.job(first_id).unwrap().status, JobStatus::Paused);

        // Resume via toolbar button ID.
        let r = state.dispatch_message(WM_COMMAND, IDC_BTN_RESUME_JOB as usize, 0);
        assert!(r.handled);
        assert_eq!(state.job(first_id).unwrap().status, JobStatus::Printing);

        // Restart via WM_COMMAND.
        let r = state.dispatch_message(WM_COMMAND, IDM_DOC_RESTART as usize, 0);
        assert!(r.handled);
        assert_eq!(state.job(first_id).unwrap().status, JobStatus::Restarting);

        // Open and close Document Properties modal.
        let r = state.dispatch_message(WM_COMMAND, IDM_DOC_PROPERTIES as usize, 0);
        assert!(r.handled);
        assert_eq!(state.active_dialog, ActiveDialog::JobProperties(first_id));
        let r = state.dispatch_message(WM_COMMAND, IDOK as usize, 0);
        assert!(r.handled);
        assert_eq!(state.active_dialog, ActiveDialog::Queue);

        // Pause printer & check window title.
        let r = state.dispatch_message(WM_COMMAND, IDM_PRINTER_PAUSE as usize, 0);
        assert!(r.handled);
        assert!(state.active_printer().paused);
        assert_eq!(state.window_title(), "Microsoft Print to PDF - Paused");

        // Offline printer & check window title.
        let r = state.dispatch_message(WM_COMMAND, IDM_PRINTER_USE_OFFLINE as usize, 0);
        assert!(r.handled);
        assert!(state.active_printer().offline);
        assert_eq!(
            state.window_title(),
            "Microsoft Print to PDF - Paused - Use Printer Offline"
        );

        // Print Test Page via WM_COMMAND.
        let before = state.visible_jobs().len();
        let r = state.dispatch_message(WM_COMMAND, IDM_PRINTER_PRINT_TEST_PAGE as usize, 0);
        assert!(r.handled);
        assert_eq!(state.visible_jobs().len(), before + 1);

        // Cancel All Documents for PDF printer.
        let r = state.dispatch_message(WM_COMMAND, IDM_PRINTER_CANCEL_ALL as usize, 0);
        assert!(r.handled);
        assert!(state.visible_jobs().is_empty());

        // Switch to XPS Document Writer (its job must still exist).
        let r = state.dispatch_message(WM_COMMAND, IDM_PRINTER_SWITCH_XPS as usize, 0);
        assert!(r.handled);
        assert_eq!(state.active_printer().name, PRINTER_NAME_XPS);
        assert_eq!(state.visible_jobs().len(), 1);

        // Toggle status bar.
        assert!(state.show_status_bar);
        state.dispatch_message(WM_COMMAND, IDM_VIEW_STATUS_BAR as usize, 0);
        assert!(!state.show_status_bar);

        // Close window via WM_COMMAND.
        let r = state.dispatch_message(WM_COMMAND, IDM_PRINTER_CLOSE as usize, 0);
        assert!(r.closed);
        assert!(!state.window_open);
    }

    #[test]
    fn keyboard_and_click_interactions_work() {
        let mut state = PrintSpoolerState::with_sample_jobs();
        let initial_sel = state.selected_job_id;
        state.dispatch_message(WM_KEYDOWN, VK_DOWN as usize, 0);
        assert_ne!(state.selected_job_id, initial_sel);

        // Click XPS printer tab in toolbar.
        let r = state.handle_click(200, 56, 720, 420);
        assert!(r.handled);
        assert_eq!(state.active_printer().name, PRINTER_NAME_XPS);

        // Click back to PDF printer tab.
        let r = state.handle_click(40, 56, 720, 420);
        assert!(r.handled);
        assert_eq!(state.active_printer().name, PRINTER_NAME_PDF);

        // Click column header to toggle sort.
        assert!(state.sort_ascending);
        let r = state.handle_click(20, 86, 720, 420);
        assert!(r.handled);
        assert!(!state.sort_ascending);

        // Delete key cancels selected job.
        let before = state.visible_jobs().len();
        state.dispatch_message(WM_KEYDOWN, VK_DELETE as usize, 0);
        assert_eq!(state.visible_jobs().len(), before - 1);
    }

    #[test]
    fn rgba32_rendering_produces_valid_and_reactive_frames() {
        let mut state = PrintSpoolerState::with_sample_jobs();
        let w = 720u32;
        let h = 420u32;

        let frame_pdf = state.render_rgba32(w, h);
        assert_eq!(frame_pdf.len(), (w * h * 4) as usize);
        assert!(frame_pdf.iter().any(|&b| b != 0));

        // Switching to XPS printer must visibly change the rendered frame.
        state.dispatch_message(WM_COMMAND, IDM_PRINTER_SWITCH_XPS as usize, 0);
        let frame_xps = state.render_rgba32(w, h);
        assert_eq!(frame_xps.len(), (w * h * 4) as usize);
        assert_ne!(frame_pdf, frame_xps);

        // Opening Printer Properties modal must visibly change the rendered frame.
        state.dispatch_message(WM_COMMAND, IDM_PRINTER_PROPERTIES as usize, 0);
        let frame_modal = state.render_rgba32(w, h);
        assert_ne!(frame_xps, frame_modal);

        // Zero and tiny viewports must not panic.
        assert!(state.render_rgba32(0, 0).is_empty());
        assert_eq!(state.render_rgba32(32, 32).len(), 32 * 32 * 4);
    }
}
