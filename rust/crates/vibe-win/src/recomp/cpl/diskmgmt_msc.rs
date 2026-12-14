//! Reassembled Windows `diskmgmt.msc` (Disk Management MMC Snap-In, `dmdskmgr.dll`).
//!
//! Embeds authentic Win32 `RT_DIALOG` templates (`DLG_DISKMGMT_CONSOLE`,
//! `DLG_FORMAT_VOLUME`, `DLG_CHANGE_DRIVE_LETTER`, `DLG_ASSIGN_DRIVE_LETTER`,
//! `DLG_NEW_PARTITION`, `DLG_VOLUME_PROPERTIES`, `DLG_CONFIRM_DELETE_PARTITION`),
//! `RecompControlSpec` arrays with exact DLU geometry, `RT_MENU` hierarchies
//! (`MENU_DISKMGMT_MAIN`, `MENU_VOLUME_CONTEXT`, `MENU_UNALLOCATED_CONTEXT`),
//! and `RT_ACCELERATOR` entries (`ACCEL_DISKMGMT`) matching Windows XP SP3
//! `diskmgmt.msc` / `dmdskmgr.dll` / `dmdskres.dll`.
//!
//! `DiskMgmtMscRecomp` drives live `crate::recomp::RecompDialogTree::from_spec`
//! trees in exact `DLGTEMPLATE` HWND order, implements Win32 `WM_COMMAND`,
//! `WM_NOTIFY`, `WM_SIZE`, `WM_INITDIALOG`, and `WM_CLOSE` dispatch, manages
//! the Volume list and Disk 0 graphical partition bars (Format, Change Drive
//! Letter and Paths, New Partition, Delete Partition, Mark Partition Active,
//! Volume Properties, Rescan Disks), and renders RGBA32 frames via `render_rgba32`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ============================================================================
// PE Metadata & Win32 Resource Constants (NT 5.1 diskmgmt.msc / dmdskmgr.dll)
// ============================================================================

pub const PE_FILE_NAME: &str = "diskmgmt.msc";
pub const PE_SNAPIN_DLL: &str = "dmdskmgr.dll";
pub const PE_RESOURCE_DLL: &str = "dmdskres.dll";
pub const PE_SNAPIN_CLSID: &str = "{53D6AB1D-2488-11D1-A28C-00C04FB94F17}";
pub const PE_ARCH: &str = "x86";
pub const PE_MACHINE: u16 = 0x014C;
pub const PE_DIALOG_COUNT: usize = 7;
pub const PE_MENU_COUNT: usize = 3;
pub const PE_ACCEL_COUNT: usize = 8;

// Dialog resource IDs (dmdskres.dll / Disk Management snap-in)
pub const IDD_DISKMGMT_CONSOLE: u32 = 1000;
pub const IDD_FORMAT_VOLUME: u32 = 2001;
pub const IDD_CHANGE_DRIVE_LETTER: u32 = 2002;
pub const IDD_ASSIGN_DRIVE_LETTER: u32 = 2003;
pub const IDD_NEW_PARTITION: u32 = 2004;
pub const IDD_VOLUME_PROPERTIES: u32 = 2005;
pub const IDD_CONFIRM_DELETE_PARTITION: u32 = 2006;

// Menu resource IDs
pub const IDR_DISKMGMT_MAIN_MENU: u32 = 3000;
pub const IDR_VOLUME_CONTEXT_MENU: u32 = 3001;
pub const IDR_UNALLOCATED_CONTEXT_MENU: u32 = 3002;

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;
pub const IDAPPLY: u32 = 12321;
pub const IDC_STATIC: u32 = 0xFFFF;

// Main Disk Management MMC console controls (IDD_DISKMGMT_CONSOLE)
pub const IDC_DM_BTN_RESCAN: u32 = 1001;
pub const IDC_DM_BTN_REFRESH: u32 = 1002;
pub const IDC_DM_BTN_FORMAT: u32 = 1003;
pub const IDC_DM_BTN_DRIVE_LETTER: u32 = 1004;
pub const IDC_DM_BTN_NEW_PART: u32 = 1005;
pub const IDC_DM_BTN_DELETE: u32 = 1006;
pub const IDC_DM_BTN_MARK_ACTIVE: u32 = 1007;
pub const IDC_DM_BTN_PROPERTIES: u32 = 1008;
pub const IDC_DM_VOLUME_LIST: u32 = 1009;
pub const IDC_DM_SPLITTER: u32 = 1010;
pub const IDC_DM_GRAPHICAL_VIEW: u32 = 1011;
pub const IDC_DM_LEGEND_BAR: u32 = 1012;
pub const IDC_DM_STATUSBAR: u32 = 1013;

// Format dialog controls (IDD_FORMAT_VOLUME)
pub const IDC_FMT_LABEL: u32 = 2101;
pub const IDC_FMT_FILESYSTEM: u32 = 2102;
pub const IDC_FMT_ALLOC_SIZE: u32 = 2103;
pub const IDC_FMT_QUICK: u32 = 2104;
pub const IDC_FMT_COMPRESS: u32 = 2105;
pub const IDC_FMT_WARNING: u32 = 2106;

// Change Drive Letter and Paths dialog controls (IDD_CHANGE_DRIVE_LETTER)
pub const IDC_CDL_HEADER: u32 = 2201;
pub const IDC_CDL_LIST: u32 = 2202;
pub const IDC_CDL_BTN_ADD: u32 = 2203;
pub const IDC_CDL_BTN_CHANGE: u32 = 2204;
pub const IDC_CDL_BTN_REMOVE: u32 = 2205;

// Assign / Change Drive Letter sub-dialog controls (IDD_ASSIGN_DRIVE_LETTER)
pub const IDC_ADL_RADIO_LETTER: u32 = 2301;
pub const IDC_ADL_COMBO_LETTER: u32 = 2302;
pub const IDC_ADL_RADIO_MOUNT: u32 = 2303;
pub const IDC_ADL_EDIT_MOUNT: u32 = 2304;
pub const IDC_ADL_BTN_BROWSE: u32 = 2305;

// New Partition dialog controls (IDD_NEW_PARTITION)
pub const IDC_NP_RADIO_PRIMARY: u32 = 2401;
pub const IDC_NP_RADIO_EXTENDED: u32 = 2402;
pub const IDC_NP_RADIO_LOGICAL: u32 = 2403;
pub const IDC_NP_MAX_SPACE: u32 = 2404;
pub const IDC_NP_MIN_SPACE: u32 = 2405;
pub const IDC_NP_EDIT_SIZE_MB: u32 = 2406;
pub const IDC_NP_COMBO_LETTER: u32 = 2407;
pub const IDC_NP_COMBO_FS: u32 = 2408;
pub const IDC_NP_EDIT_LABEL: u32 = 2409;
pub const IDC_NP_CHECK_QUICK: u32 = 2410;

// Volume Properties dialog controls (IDD_VOLUME_PROPERTIES)
pub const IDC_VP_EDIT_LABEL: u32 = 2501;
pub const IDC_VP_STATIC_TYPE: u32 = 2502;
pub const IDC_VP_STATIC_FS: u32 = 2503;
pub const IDC_VP_STATIC_USED: u32 = 2504;
pub const IDC_VP_STATIC_FREE: u32 = 2505;
pub const IDC_VP_STATIC_CAPACITY: u32 = 2506;
pub const IDC_VP_PIE_CHART: u32 = 2507;
pub const IDC_VP_BTN_CLEANUP: u32 = 2508;
pub const IDC_VP_CHECK_COMPRESS: u32 = 2509;
pub const IDC_VP_CHECK_INDEX: u32 = 2510;

// Delete Partition confirmation controls (IDD_CONFIRM_DELETE_PARTITION)
pub const IDC_DEL_WARNING_MSG: u32 = 2601;
pub const IDC_DEL_TARGET_INFO: u32 = 2602;

// Menu & Accelerator command IDs
pub const IDM_FILE_OPTIONS: u32 = 42001;
pub const IDM_FILE_EXIT: u32 = 42002;
pub const IDM_ACTION_RESCAN: u32 = 42010;
pub const IDM_ACTION_REFRESH: u32 = 42011;
pub const IDM_TASK_OPEN: u32 = 42020;
pub const IDM_TASK_EXPLORE: u32 = 42021;
pub const IDM_TASK_MARK_ACTIVE: u32 = 42022;
pub const IDM_TASK_CHANGE_DRIVE_LETTER: u32 = 42023;
pub const IDM_TASK_FORMAT: u32 = 42024;
pub const IDM_TASK_NEW_PARTITION: u32 = 42025;
pub const IDM_TASK_DELETE_PARTITION: u32 = 42026;
pub const IDM_TASK_PROPERTIES: u32 = 42027;
pub const IDM_VIEW_TOP_VOLUME_LIST: u32 = 42030;
pub const IDM_VIEW_TOP_DISK_LIST: u32 = 42031;
pub const IDM_VIEW_TOP_GRAPHICAL: u32 = 42032;
pub const IDM_VIEW_TOP_HIDDEN: u32 = 42033;
pub const IDM_VIEW_BOTTOM_GRAPHICAL: u32 = 42034;
pub const IDM_VIEW_BOTTOM_VOLUME_LIST: u32 = 42035;
pub const IDM_VIEW_BOTTOM_DISK_LIST: u32 = 42036;
pub const IDM_VIEW_BOTTOM_HIDDEN: u32 = 42037;
pub const IDM_VIEW_SETTINGS: u32 = 42038;
pub const IDM_HELP_TOPICS: u32 = 42040;
pub const IDM_HELP_ABOUT: u32 = 42041;

// Win32 Messages
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;

// Win32 Notification codes
pub const BN_CLICKED: u16 = 0;
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;
pub const NM_DBLCLK: i32 = -3;
pub const LVN_ITEMCHANGED: i32 = -101;

// Win32 Window & Control Styles
pub const WS_POPUP: u32 = 0x8000_0000;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

pub const DS_MODALFRAME: u32 = 0x0000_0080;
pub const DS_SHELLFONT: u32 = 0x0000_0048;

pub const BS_PUSHBUTTON: u32 = 0x0000_0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0000_0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
pub const BS_GROUPBOX: u32 = 0x0000_0007;
pub const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;

pub const SS_LEFT: u32 = 0x0000_0000;
pub const SS_SUNKEN: u32 = 0x0000_1000;
pub const SS_ETCHEDHORZ: u32 = 0x0000_0010;

pub const ES_LEFT: u32 = 0x0000_0000;
pub const ES_AUTOHSCROLL: u32 = 0x0000_0080;
pub const ES_NUMBER: u32 = 0x0000_2000;

pub const CBS_DROPDOWNLIST: u32 = 0x0000_0003;

pub const LBS_NOINTEGRALHEIGHT: u32 = 0x0000_0100;

pub const LVS_REPORT: u32 = 0x0000_0001;
pub const LVS_SINGLESEL: u32 = 0x0000_0004;
pub const LVS_SHOWSELALWAYS: u32 = 0x0000_0008;

// Menu flags
pub const MF_STRING: u32 = 0x0000_0000;
pub const MF_POPUP: u32 = 0x0000_0010;
pub const MF_SEPARATOR: u32 = 0x0000_0800;

// Accelerator flags
pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

// Virtual key codes
pub const VK_RETURN: u16 = 0x0D;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;
pub const VK_F5: u16 = 0x74;

// Windows XP Luna dialog face background color (#ECE9D8)
pub const XP_DIALOG_BG_RGBA: [u8; 4] = [0xEC, 0xE9, 0xD8, 0xFF];

// Classic Disk Management graphical bar legend colors
pub const COLOR_PRIMARY_PARTITION: [u8; 4] = [0x00, 0x00, 0x80, 0xFF];
pub const COLOR_LOGICAL_DRIVE: [u8; 4] = [0x00, 0x80, 0x80, 0xFF];
pub const COLOR_EXTENDED_BORDER: [u8; 4] = [0x00, 0x80, 0x00, 0xFF];
pub const COLOR_UNALLOCATED: [u8; 4] = [0x00, 0x00, 0x00, 0xFF];
pub const COLOR_SELECTION_BLUE: [u8; 4] = [0x31, 0x6A, 0xC5, 0xFF];

// ============================================================================
// Authentic Win32 RT_DIALOG Templates (Exact DLU Geometry)
// ============================================================================

pub const CONTROLS_DISKMGMT_CONSOLE: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DM_BTN_RESCAN,
        class_name: "BUTTON",
        text: "Resca&n",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 6,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DM_BTN_REFRESH,
        class_name: "BUTTON",
        text: "Re&fresh",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 56,
        y: 6,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DM_BTN_FORMAT,
        class_name: "BUTTON",
        text: "&Format...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 108,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DM_BTN_DRIVE_LETTER,
        class_name: "BUTTON",
        text: "&Drive Letter...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 161,
        y: 6,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DM_BTN_NEW_PART,
        class_name: "BUTTON",
        text: "&New Partition...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 230,
        y: 6,
        cx: 68,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DM_BTN_DELETE,
        class_name: "BUTTON",
        text: "Dele&te",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 301,
        y: 6,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DM_BTN_MARK_ACTIVE,
        class_name: "BUTTON",
        text: "Mark &Active",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 350,
        y: 6,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DM_BTN_PROPERTIES,
        class_name: "BUTTON",
        text: "&Properties",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 409,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_DM_VOLUME_LIST,
        class_name: "SysListView32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | LVS_REPORT | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 25,
        cx: 456,
        cy: 98,
    },
    RecompControlSpec {
        id: IDC_DM_SPLITTER,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ETCHEDHORZ,
        ex_style: 0,
        x: 7,
        y: 126,
        cx: 456,
        cy: 3,
    },
    RecompControlSpec {
        id: IDC_DM_GRAPHICAL_VIEW,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_SUNKEN,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 132,
        cx: 456,
        cy: 124,
    },
    RecompControlSpec {
        id: IDC_DM_LEGEND_BAR,
        class_name: "STATIC",
        text: "Primary partition | Logical drive | Unallocated",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 259,
        cx: 456,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_DM_STATUSBAR,
        class_name: "STATIC",
        text: "Ready",
        style: WS_CHILD | WS_VISIBLE | SS_SUNKEN | SS_LEFT,
        ex_style: 0,
        x: 0,
        y: 273,
        cx: 470,
        cy: 13,
    },
];

pub const DLG_DISKMGMT_CONSOLE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DISKMGMT_CONSOLE,
    title: "Disk Management",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 470,
    cy: 286,
    controls: CONTROLS_DISKMGMT_CONSOLE,
};

pub const CONTROLS_FORMAT_VOLUME: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Volume label:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 10,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FMT_LABEL,
        class_name: "EDIT",
        text: "New Volume",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 88,
        y: 8,
        cx: 135,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&File system:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 30,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FMT_FILESYSTEM,
        class_name: "COMBOBOX",
        text: "NTFS",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 88,
        y: 28,
        cx: 135,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Allocation unit size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 50,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FMT_ALLOC_SIZE,
        class_name: "COMBOBOX",
        text: "Default",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 88,
        y: 48,
        cx: 135,
        cy: 72,
    },
    RecompControlSpec {
        id: IDC_FMT_QUICK,
        class_name: "BUTTON",
        text: "Perform a &quick format",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 72,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FMT_COMPRESS,
        class_name: "BUTTON",
        text: "&Enable file and folder compression",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 86,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FMT_WARNING,
        class_name: "STATIC",
        text: "WARNING: Formatting this volume will erase all data on it.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 104,
        cx: 216,
        cy: 18,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 128,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 173,
        y: 128,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FORMAT_VOLUME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FORMAT_VOLUME,
    title: "Format",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 230,
    cy: 149,
    controls: CONTROLS_FORMAT_VOLUME,
};

pub const CONTROLS_CHANGE_DRIVE_LETTER: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CDL_HEADER,
        class_name: "STATIC",
        text: "Allow access to this volume by using the following drive letter and paths:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 226,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_CDL_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOINTEGRALHEIGHT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 7,
        y: 28,
        cx: 226,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_CDL_BTN_ADD,
        class_name: "BUTTON",
        text: "&Add...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 110,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CDL_BTN_CHANGE,
        class_name: "BUTTON",
        text: "&Change...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 62,
        y: 110,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_CDL_BTN_REMOVE,
        class_name: "BUTTON",
        text: "&Remove",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 117,
        y: 110,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 183,
        y: 132,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CHANGE_DRIVE_LETTER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CHANGE_DRIVE_LETTER,
    title: "Change Drive Letter and Paths",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 153,
    controls: CONTROLS_CHANGE_DRIVE_LETTER,
};

pub const CONTROLS_ASSIGN_DRIVE_LETTER: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Enter a mount point path or select a drive letter:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 222,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADL_RADIO_LETTER,
        class_name: "BUTTON",
        text: "&Assign the following drive letter:",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 7,
        y: 24,
        cx: 154,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ADL_COMBO_LETTER,
        class_name: "COMBOBOX",
        text: "F:",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 168,
        y: 22,
        cx: 48,
        cy: 80,
    },
    RecompControlSpec {
        id: IDC_ADL_RADIO_MOUNT,
        class_name: "BUTTON",
        text: "&Mount in the following empty NTFS folder:",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 7,
        y: 44,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ADL_EDIT_MOUNT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 19,
        y: 58,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ADL_BTN_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 174,
        y: 58,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 120,
        y: 84,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 175,
        y: 84,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ASSIGN_DRIVE_LETTER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ASSIGN_DRIVE_LETTER,
    title: "Change Drive Letter or Path",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 105,
    controls: CONTROLS_ASSIGN_DRIVE_LETTER,
};

pub const CONTROLS_NEW_PARTITION: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Select Partition Type",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 236,
        cy: 52,
    },
    RecompControlSpec {
        id: IDC_NP_RADIO_PRIMARY,
        class_name: "BUTTON",
        text: "&Primary partition",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 15,
        y: 19,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NP_RADIO_EXTENDED,
        class_name: "BUTTON",
        text: "&Extended partition",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 15,
        y: 31,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NP_RADIO_LOGICAL,
        class_name: "BUTTON",
        text: "&Logical drive",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 15,
        y: 43,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NP_MAX_SPACE,
        class_name: "STATIC",
        text: "Maximum disk space in MB: 7168",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 66,
        cx: 236,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NP_MIN_SPACE,
        class_name: "STATIC",
        text: "Minimum disk space in MB: 8",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 78,
        cx: 236,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Partition &size in MB:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 94,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NP_EDIT_SIZE_MB,
        class_name: "EDIT",
        text: "7168",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 100,
        y: 92,
        cx: 70,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Assign drive &letter:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 112,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NP_COMBO_LETTER,
        class_name: "COMBOBOX",
        text: "F:",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 110,
        cx: 70,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&File system:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 130,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NP_COMBO_FS,
        class_name: "COMBOBOX",
        text: "NTFS",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 100,
        y: 128,
        cx: 96,
        cy: 56,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Volume la&bel:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 148,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NP_EDIT_LABEL,
        class_name: "EDIT",
        text: "New Volume",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 100,
        y: 146,
        cx: 143,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NP_CHECK_QUICK,
        class_name: "BUTTON",
        text: "Perform a &quick format",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 166,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Finish",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 138,
        y: 184,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 193,
        y: 184,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_NEW_PARTITION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NEW_PARTITION,
    title: "New Partition Wizard",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 250,
    cy: 205,
    controls: CONTROLS_NEW_PARTITION,
};

pub const CONTROLS_VOLUME_PROPERTIES: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Label:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 10,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VP_EDIT_LABEL,
        class_name: "EDIT",
        text: "Local Disk",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 62,
        y: 8,
        cx: 162,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 28,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VP_STATIC_TYPE,
        class_name: "STATIC",
        text: "Local Disk",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 62,
        y: 28,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "File system:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 41,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VP_STATIC_FS,
        class_name: "STATIC",
        text: "NTFS",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 62,
        y: 41,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Used space:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 58,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VP_STATIC_USED,
        class_name: "STATIC",
        text: "6.00 GB",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 62,
        y: 58,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Free space:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 71,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VP_STATIC_FREE,
        class_name: "STATIC",
        text: "14.00 GB",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 62,
        y: 71,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Capacity:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 84,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VP_STATIC_CAPACITY,
        class_name: "STATIC",
        text: "20.00 GB",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 62,
        y: 84,
        cx: 162,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VP_PIE_CHART,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_SUNKEN,
        ex_style: 0,
        x: 7,
        y: 98,
        cx: 150,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_VP_BTN_CLEANUP,
        class_name: "BUTTON",
        text: "&Disk Cleanup",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 164,
        y: 108,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_VP_CHECK_COMPRESS,
        class_name: "BUTTON",
        text: "&Compress drive to save disk space",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 140,
        cx: 216,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VP_CHECK_INDEX,
        class_name: "BUTTON",
        text: "Allow &Indexing Service to index this disk for fast file searching",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 7,
        y: 154,
        cx: 216,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 64,
        y: 174,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 119,
        y: 174,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDAPPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 174,
        y: 174,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_VOLUME_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_VOLUME_PROPERTIES,
    title: "Local Disk Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 232,
    cy: 195,
    controls: CONTROLS_VOLUME_PROPERTIES,
};

pub const CONTROLS_CONFIRM_DELETE_PARTITION: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_DEL_WARNING_MSG,
        class_name: "STATIC",
        text: "Deleting this partition will erase all data on it. Back up any data you want to keep before deleting. Do you want to continue?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 226,
        cy: 28,
    },
    RecompControlSpec {
        id: IDC_DEL_TARGET_INFO,
        class_name: "STATIC",
        text: "Target: Data (D:) - 12.00 GB NTFS",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 7,
        y: 38,
        cx: 226,
        cy: 12,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 128,
        y: 58,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 183,
        y: 58,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CONFIRM_DELETE_PARTITION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CONFIRM_DELETE_PARTITION,
    title: "Delete Primary Partition",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SHELLFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 79,
    controls: CONTROLS_CONFIRM_DELETE_PARTITION,
};

pub const DISKMGMT_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_DISKMGMT_CONSOLE,
    &DLG_FORMAT_VOLUME,
    &DLG_CHANGE_DRIVE_LETTER,
    &DLG_ASSIGN_DRIVE_LETTER,
    &DLG_NEW_PARTITION,
    &DLG_VOLUME_PROPERTIES,
    &DLG_CONFIRM_DELETE_PARTITION,
];

// ============================================================================
// Authentic Win32 RT_MENU Hierarchies
// ============================================================================

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_OPTIONS,
        flags: MF_STRING,
        text: "&Options...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EXIT,
        flags: MF_STRING,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_ALL_TASKS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TASK_OPEN,
        flags: MF_STRING,
        text: "&Open",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_EXPLORE,
        flags: MF_STRING,
        text: "&Explore",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_MARK_ACTIVE,
        flags: MF_STRING,
        text: "Mark Partition as &Active",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_CHANGE_DRIVE_LETTER,
        flags: MF_STRING,
        text: "&Change Drive Letter and Paths...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_FORMAT,
        flags: MF_STRING,
        text: "&Format...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_NEW_PARTITION,
        flags: MF_STRING,
        text: "&New Partition...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_DELETE_PARTITION,
        flags: MF_STRING,
        text: "&Delete Partition...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

pub const MENU_ACTION_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_ACTION_RESCAN,
        flags: MF_STRING,
        text: "Resca&n Disks",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ACTION_REFRESH,
        flags: MF_STRING,
        text: "Re&fresh\tF5",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "All &Tasks",
        children: MENU_ALL_TASKS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_TOPICS,
        flags: MF_STRING,
        text: "&Help",
        children: &[],
    },
];

pub const MENU_VIEW_TOP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_TOP_VOLUME_LIST,
        flags: MF_STRING,
        text: "&Volume List",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TOP_DISK_LIST,
        flags: MF_STRING,
        text: "&Disk List",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TOP_GRAPHICAL,
        flags: MF_STRING,
        text: "&Graphical View",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_TOP_HIDDEN,
        flags: MF_STRING,
        text: "&Hidden",
        children: &[],
    },
];

pub const MENU_VIEW_BOTTOM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_BOTTOM_GRAPHICAL,
        flags: MF_STRING,
        text: "&Graphical View",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_BOTTOM_VOLUME_LIST,
        flags: MF_STRING,
        text: "&Volume List",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_BOTTOM_DISK_LIST,
        flags: MF_STRING,
        text: "&Disk List",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_BOTTOM_HIDDEN,
        flags: MF_STRING,
        text: "&Hidden",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Top",
        children: MENU_VIEW_TOP_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Bottom",
        children: MENU_VIEW_BOTTOM_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SETTINGS,
        flags: MF_STRING,
        text: "&Settings...",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_TOPICS,
        flags: MF_STRING,
        text: "&Help Topics\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_ABOUT,
        flags: MF_STRING,
        text: "&About Disk Management...",
        children: &[],
    },
];

pub const MENU_DISKMGMT_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Action",
        children: MENU_ACTION_ITEMS,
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
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const MENU_VOLUME_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TASK_OPEN,
        flags: MF_STRING,
        text: "&Open",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_EXPLORE,
        flags: MF_STRING,
        text: "&Explore",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_MARK_ACTIVE,
        flags: MF_STRING,
        text: "Mark Partition as &Active",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_CHANGE_DRIVE_LETTER,
        flags: MF_STRING,
        text: "&Change Drive Letter and Paths...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_FORMAT,
        flags: MF_STRING,
        text: "&Format...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_DELETE_PARTITION,
        flags: MF_STRING,
        text: "&Delete Partition...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

pub const MENU_UNALLOCATED_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TASK_NEW_PARTITION,
        flags: MF_STRING,
        text: "&New Partition...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TASK_PROPERTIES,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_TOPICS,
        flags: MF_STRING,
        text: "&Help",
        children: &[],
    },
];

pub const DISKMGMT_MENUS: &[(u32, &[RecompMenuItem])] = &[
    (IDR_DISKMGMT_MAIN_MENU, MENU_DISKMGMT_MAIN),
    (IDR_VOLUME_CONTEXT_MENU, MENU_VOLUME_CONTEXT),
    (IDR_UNALLOCATED_CONTEXT_MENU, MENU_UNALLOCATED_CONTEXT),
];

// ============================================================================
// Authentic Win32 RT_ACCELERATOR Table
// ============================================================================

pub const ACCEL_DISKMGMT: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_ACTION_REFRESH as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_F5,
        cmd: IDM_ACTION_RESCAN as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RETURN,
        cmd: IDM_TASK_PROPERTIES as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'L' as u16,
        cmd: IDM_TASK_CHANGE_DRIVE_LETTER as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'F' as u16,
        cmd: IDM_TASK_FORMAT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'N' as u16,
        cmd: IDM_TASK_NEW_PARTITION as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_DELETE,
        cmd: IDM_TASK_DELETE_PARTITION as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_HELP_TOPICS as u16,
    },
];

// ============================================================================
// Disk Management Domain Model
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartitionKind {
    Primary,
    Logical,
    Unallocated,
}

impl PartitionKind {
    pub const fn as_layout_str(self) -> &'static str {
        match self {
            Self::Primary | Self::Logical => "Partition",
            Self::Unallocated => "Unallocated",
        }
    }

    pub const fn legend_color(self) -> [u8; 4] {
        match self {
            Self::Primary => COLOR_PRIMARY_PARTITION,
            Self::Logical => COLOR_LOGICAL_DRIVE,
            Self::Unallocated => COLOR_UNALLOCATED,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileSystemKind {
    Ntfs,
    Fat32,
    Fat,
    Raw,
}

impl FileSystemKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ntfs => "NTFS",
            Self::Fat32 => "FAT32",
            Self::Fat => "FAT",
            Self::Raw => "RAW",
        }
    }

    pub const fn from_format_combo_index(idx: usize) -> Self {
        match idx {
            0 => Self::Ntfs,
            1 => Self::Fat32,
            _ => Self::Fat,
        }
    }

    pub const fn from_new_partition_combo_index(idx: usize) -> Self {
        match idx {
            0 => Self::Ntfs,
            1 => Self::Fat32,
            _ => Self::Raw,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AllocationUnitSize {
    Default,
    Bytes512,
    Bytes1024,
    Bytes2048,
    Bytes4096,
    Bytes8192,
    Kb16,
    Kb32,
    Kb64,
}

impl AllocationUnitSize {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Default => "Default",
            Self::Bytes512 => "512 bytes",
            Self::Bytes1024 => "1024 bytes",
            Self::Bytes2048 => "2048 bytes",
            Self::Bytes4096 => "4096 bytes",
            Self::Bytes8192 => "8192 bytes",
            Self::Kb16 => "16K",
            Self::Kb32 => "32K",
            Self::Kb64 => "64K",
        }
    }

    pub const fn from_combo_index(idx: usize) -> Self {
        match idx {
            0 => Self::Default,
            1 => Self::Bytes512,
            2 => Self::Bytes1024,
            3 => Self::Bytes2048,
            4 => Self::Bytes4096,
            5 => Self::Bytes8192,
            6 => Self::Kb16,
            7 => Self::Kb32,
            _ => Self::Kb64,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiskRegion {
    pub id: u32,
    pub kind: PartitionKind,
    pub label: String,
    pub drive_letter: Option<char>,
    pub mount_paths: Vec<String>,
    pub file_system: Option<FileSystemKind>,
    pub capacity_mb: u32,
    pub free_mb: u32,
    pub is_system: bool,
    pub is_boot: bool,
    pub is_active: bool,
    pub compressed: bool,
    pub indexed: bool,
}

impl DiskRegion {
    pub fn is_volume(&self) -> bool {
        self.kind != PartitionKind::Unallocated
    }

    pub fn display_volume_name(&self) -> String {
        if !self.is_volume() {
            return "Unallocated".to_string();
        }
        match self.drive_letter {
            Some(letter) if !self.label.is_empty() => format!("{} ({}:)", self.label, letter),
            Some(letter) => format!("({}:)", letter),
            None if !self.label.is_empty() => self.label.clone(),
            None => "New Volume".to_string(),
        }
    }

    pub fn status_text(&self) -> &'static str {
        if !self.is_volume() {
            return "Unallocated";
        }
        if self.is_system && self.is_boot {
            "Healthy (System)"
        } else if self.is_system {
            "Healthy (System)"
        } else if self.is_active {
            "Healthy (Active)"
        } else {
            "Healthy"
        }
    }

    pub fn free_percent(&self) -> u32 {
        if self.capacity_mb == 0 {
            return 0;
        }
        (self.free_mb.saturating_mul(100)) / self.capacity_mb
    }

    pub fn used_mb(&self) -> u32 {
        self.capacity_mb.saturating_sub(self.free_mb)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PhysicalDisk {
    pub disk_number: u32,
    pub disk_type: &'static str,
    pub online: bool,
    pub total_mb: u32,
    pub regions: Vec<DiskRegion>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpticalDrive {
    pub number: u32,
    pub kind: &'static str,
    pub drive_letter: Option<char>,
    pub media_present: bool,
    pub label: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiskMgmtPaneView {
    VolumeList,
    DiskList,
    GraphicalView,
    Hidden,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiskMgmtActiveDialog {
    MainConsole,
    FormatVolume,
    ChangeDriveLetter,
    AssignDriveLetter,
    NewPartition,
    VolumeProperties,
    ConfirmDeletePartition,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WndProcResult {
    Handled,
    Ignored,
    Closed,
}

#[derive(Clone, Debug)]
pub struct PendingFormatState {
    pub label: String,
    pub file_system: FileSystemKind,
    pub alloc_size: AllocationUnitSize,
    pub quick_format: bool,
    pub enable_compression: bool,
}

#[derive(Clone, Debug)]
pub struct PendingAssignLetterState {
    pub use_letter: bool,
    pub selected_letter: char,
    pub mount_path: String,
    pub is_adding: bool,
}

#[derive(Clone, Debug)]
pub struct PendingNewPartitionState {
    pub kind: PartitionKind,
    pub size_mb: u32,
    pub max_mb: u32,
    pub drive_letter: Option<char>,
    pub file_system: FileSystemKind,
    pub label: String,
    pub quick_format: bool,
}

#[derive(Clone, Debug)]
pub struct PendingPropertiesState {
    pub label: String,
    pub compressed: bool,
    pub indexed: bool,
}

// ============================================================================
// Live Disk Management State Machine
// ============================================================================

pub struct DiskMgmtMscRecomp {
    pub active_dialog: DiskMgmtActiveDialog,
    pub dialog_tree: RecompDialogTree,
    pub disks: Vec<PhysicalDisk>,
    pub optical_drives: Vec<OpticalDrive>,
    pub selected_disk_idx: usize,
    pub selected_region_idx: usize,
    pub top_pane_view: DiskMgmtPaneView,
    pub bottom_pane_view: DiskMgmtPaneView,
    pub pending_format: PendingFormatState,
    pub pending_assign: PendingAssignLetterState,
    pub pending_new_part: PendingNewPartitionState,
    pub pending_props: PendingPropertiesState,
    pub status_text: String,
    pub last_error: String,
    pub rescan_count: u32,
    pub refresh_count: u32,
    pub format_count: u32,
    pub drive_letter_changes: u32,
    pub open_requests: Vec<String>,
    pub closed: bool,
    next_region_id: u32,
}

impl Default for DiskMgmtMscRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl DiskMgmtMscRecomp {
    pub fn new() -> Self {
        let dialog_tree = RecompDialogTree::from_spec(
            &DLG_DISKMGMT_CONSOLE,
            0x0003_0000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let disks = vec![PhysicalDisk {
            disk_number: 0,
            disk_type: "Basic",
            online: true,
            total_mb: 39_936,
            regions: vec![
                DiskRegion {
                    id: 1,
                    kind: PartitionKind::Primary,
                    label: "Local Disk".to_string(),
                    drive_letter: Some('C'),
                    mount_paths: Vec::new(),
                    file_system: Some(FileSystemKind::Ntfs),
                    capacity_mb: 20_480,
                    free_mb: 14_336,
                    is_system: true,
                    is_boot: true,
                    is_active: true,
                    compressed: false,
                    indexed: true,
                },
                DiskRegion {
                    id: 2,
                    kind: PartitionKind::Primary,
                    label: "Data".to_string(),
                    drive_letter: Some('D'),
                    mount_paths: Vec::new(),
                    file_system: Some(FileSystemKind::Ntfs),
                    capacity_mb: 12_288,
                    free_mb: 10_240,
                    is_system: false,
                    is_boot: false,
                    is_active: false,
                    compressed: false,
                    indexed: true,
                },
                DiskRegion {
                    id: 3,
                    kind: PartitionKind::Unallocated,
                    label: String::new(),
                    drive_letter: None,
                    mount_paths: Vec::new(),
                    file_system: None,
                    capacity_mb: 7_168,
                    free_mb: 7_168,
                    is_system: false,
                    is_boot: false,
                    is_active: false,
                    compressed: false,
                    indexed: false,
                },
            ],
        }];
        let optical_drives = vec![OpticalDrive {
            number: 0,
            kind: "DVD",
            drive_letter: Some('E'),
            media_present: false,
            label: "CD-ROM 0".to_string(),
        }];

        let mut app = Self {
            active_dialog: DiskMgmtActiveDialog::MainConsole,
            dialog_tree,
            disks,
            optical_drives,
            selected_disk_idx: 0,
            selected_region_idx: 0,
            top_pane_view: DiskMgmtPaneView::VolumeList,
            bottom_pane_view: DiskMgmtPaneView::GraphicalView,
            pending_format: PendingFormatState {
                label: "New Volume".to_string(),
                file_system: FileSystemKind::Ntfs,
                alloc_size: AllocationUnitSize::Default,
                quick_format: true,
                enable_compression: false,
            },
            pending_assign: PendingAssignLetterState {
                use_letter: true,
                selected_letter: 'F',
                mount_path: String::new(),
                is_adding: false,
            },
            pending_new_part: PendingNewPartitionState {
                kind: PartitionKind::Primary,
                size_mb: 7_168,
                max_mb: 7_168,
                drive_letter: Some('F'),
                file_system: FileSystemKind::Ntfs,
                label: "New Volume".to_string(),
                quick_format: true,
            },
            pending_props: PendingPropertiesState {
                label: "Local Disk".to_string(),
                compressed: false,
                indexed: true,
            },
            status_text: "Ready".to_string(),
            last_error: String::new(),
            rescan_count: 0,
            refresh_count: 0,
            format_count: 0,
            drive_letter_changes: 0,
            open_requests: Vec::new(),
            closed: false,
            next_region_id: 4,
        };
        app.sync_active_dialog_controls();
        app
    }

    pub fn spec_for_dialog(dialog: DiskMgmtActiveDialog) -> &'static RecompDialogSpec {
        match dialog {
            DiskMgmtActiveDialog::MainConsole => &DLG_DISKMGMT_CONSOLE,
            DiskMgmtActiveDialog::FormatVolume => &DLG_FORMAT_VOLUME,
            DiskMgmtActiveDialog::ChangeDriveLetter => &DLG_CHANGE_DRIVE_LETTER,
            DiskMgmtActiveDialog::AssignDriveLetter => &DLG_ASSIGN_DRIVE_LETTER,
            DiskMgmtActiveDialog::NewPartition => &DLG_NEW_PARTITION,
            DiskMgmtActiveDialog::VolumeProperties => &DLG_VOLUME_PROPERTIES,
            DiskMgmtActiveDialog::ConfirmDeletePartition => &DLG_CONFIRM_DELETE_PARTITION,
        }
    }

    pub fn open_dialog(&mut self, dialog: DiskMgmtActiveDialog) {
        self.active_dialog = dialog;
        let base_hwnd = match dialog {
            DiskMgmtActiveDialog::MainConsole => 0x0003_0000,
            DiskMgmtActiveDialog::FormatVolume => 0x0003_1000,
            DiskMgmtActiveDialog::ChangeDriveLetter => 0x0003_2000,
            DiskMgmtActiveDialog::AssignDriveLetter => 0x0003_3000,
            DiskMgmtActiveDialog::NewPartition => 0x0003_4000,
            DiskMgmtActiveDialog::VolumeProperties => 0x0003_5000,
            DiskMgmtActiveDialog::ConfirmDeletePartition => 0x0003_6000,
        };
        self.dialog_tree = RecompDialogTree::from_spec(
            Self::spec_for_dialog(dialog),
            base_hwnd,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        self.sync_active_dialog_controls();
    }

    /// Returns all allocated volumes across all disks as `(disk_idx, region_idx, &DiskRegion)`.
    pub fn volumes(&self) -> Vec<(usize, usize, &DiskRegion)> {
        let mut out = Vec::new();
        for (di, disk) in self.disks.iter().enumerate() {
            for (ri, reg) in disk.regions.iter().enumerate() {
                if reg.is_volume() {
                    out.push((di, ri, reg));
                }
            }
        }
        out
    }

    pub fn current_region(&self) -> &DiskRegion {
        &self.disks[self.selected_disk_idx].regions[self.selected_region_idx]
    }

    pub fn current_region_mut(&mut self) -> &mut DiskRegion {
        &mut self.disks[self.selected_disk_idx].regions[self.selected_region_idx]
    }

    pub fn select_region(&mut self, disk_idx: usize, region_idx: usize) -> bool {
        if disk_idx < self.disks.len() && region_idx < self.disks[disk_idx].regions.len() {
            self.selected_disk_idx = disk_idx;
            self.selected_region_idx = region_idx;
            self.sync_active_dialog_controls();
            return true;
        }
        false
    }

    pub fn select_volume_by_letter(&mut self, letter: char) -> bool {
        let upper = letter.to_ascii_uppercase();
        for (di, disk) in self.disks.iter().enumerate() {
            for (ri, reg) in disk.regions.iter().enumerate() {
                if reg.drive_letter == Some(upper) {
                    return self.select_region(di, ri);
                }
            }
        }
        false
    }

    pub fn select_unallocated_on_disk(&mut self, disk_idx: usize) -> bool {
        if let Some(disk) = self.disks.get(disk_idx) {
            for (ri, reg) in disk.regions.iter().enumerate() {
                if reg.kind == PartitionKind::Unallocated {
                    return self.select_region(disk_idx, ri);
                }
            }
        }
        false
    }

    pub fn available_drive_letters(&self) -> Vec<char> {
        let mut used = [false; 26];
        for disk in &self.disks {
            for reg in &disk.regions {
                if let Some(ch) = reg.drive_letter {
                    let idx = (ch.to_ascii_uppercase() as u8).saturating_sub(b'A') as usize;
                    if idx < 26 {
                        used[idx] = true;
                    }
                }
            }
        }
        for opt in &self.optical_drives {
            if let Some(ch) = opt.drive_letter {
                let idx = (ch.to_ascii_uppercase() as u8).saturating_sub(b'A') as usize;
                if idx < 26 {
                    used[idx] = true;
                }
            }
        }
        // Skip A: and B: (reserved for floppy drives by default in Windows Disk Management)
        let mut free = Vec::new();
        for i in 2..26 {
            if !used[i] {
                free.push((b'A' + i as u8) as char);
            }
        }
        free
    }

    // ------------------------------------------------------------------------
    // Win32 Message Dispatch
    // ------------------------------------------------------------------------

    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> WndProcResult {
        match msg {
            WM_INITDIALOG => {
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            WM_COMMAND => self.wm_command(wparam, lparam),
            WM_NOTIFY => {
                let control_id = wparam as u32;
                let code = ((lparam as i64) >> 32) as i32;
                let item = (lparam as i64 & 0xFFFF_FFFF) as i32;
                self.wm_notify(control_id, code, item)
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height)
            }
            WM_CLOSE => self.wm_close(),
            _ => WndProcResult::Ignored,
        }
    }

    pub fn dispatch_accel(&mut self, virt: u16, key: u16) -> WndProcResult {
        for acc in ACCEL_DISKMGMT {
            if acc.virt == virt && acc.key == key {
                return self.wm_command(acc.cmd as usize, 0);
            }
        }
        WndProcResult::Ignored
    }

    pub fn wm_command(&mut self, wparam: usize, lparam: isize) -> WndProcResult {
        let cmd_id = (wparam & 0xFFFF) as u32;
        let notify_code = ((wparam >> 16) & 0xFFFF) as u16;

        match self.active_dialog {
            DiskMgmtActiveDialog::MainConsole => self.handle_main_command(cmd_id),
            DiskMgmtActiveDialog::FormatVolume => {
                self.handle_format_command(cmd_id, notify_code, lparam)
            }
            DiskMgmtActiveDialog::ChangeDriveLetter => self.handle_change_letter_command(cmd_id),
            DiskMgmtActiveDialog::AssignDriveLetter => {
                self.handle_assign_letter_command(cmd_id, notify_code, lparam)
            }
            DiskMgmtActiveDialog::NewPartition => {
                self.handle_new_partition_command(cmd_id, notify_code, lparam)
            }
            DiskMgmtActiveDialog::VolumeProperties => self.handle_properties_command(cmd_id),
            DiskMgmtActiveDialog::ConfirmDeletePartition => self.handle_delete_confirm(cmd_id),
        }
    }

    fn handle_main_command(&mut self, cmd_id: u32) -> WndProcResult {
        match cmd_id {
            IDC_DM_BTN_RESCAN | IDM_ACTION_RESCAN => {
                self.rescan_count += 1;
                self.status_text = format!(
                    "Rescan Disks complete ({} disk, {} volumes)",
                    self.disks.len(),
                    self.volumes().len()
                );
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_DM_BTN_REFRESH | IDM_ACTION_REFRESH => {
                self.refresh_count += 1;
                self.status_text = "Disk Management view refreshed.".to_string();
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_DM_BTN_FORMAT | IDM_TASK_FORMAT => {
                self.begin_format_selected();
                WndProcResult::Handled
            }
            IDC_DM_BTN_DRIVE_LETTER | IDM_TASK_CHANGE_DRIVE_LETTER => {
                self.begin_change_drive_letter();
                WndProcResult::Handled
            }
            IDC_DM_BTN_NEW_PART | IDM_TASK_NEW_PARTITION => {
                self.begin_new_partition();
                WndProcResult::Handled
            }
            IDC_DM_BTN_DELETE | IDM_TASK_DELETE_PARTITION => {
                self.begin_delete_partition();
                WndProcResult::Handled
            }
            IDC_DM_BTN_MARK_ACTIVE | IDM_TASK_MARK_ACTIVE => {
                self.mark_selected_active();
                WndProcResult::Handled
            }
            IDC_DM_BTN_PROPERTIES | IDM_TASK_PROPERTIES => {
                self.begin_volume_properties();
                WndProcResult::Handled
            }
            IDM_TASK_OPEN | IDM_TASK_EXPLORE => {
                if let Some(letter) = self.current_region().drive_letter {
                    let path = format!("{}:\\", letter);
                    self.open_requests.push(path.clone());
                    self.status_text = format!("Opened {}", path);
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_VIEW_TOP_VOLUME_LIST => {
                self.top_pane_view = DiskMgmtPaneView::VolumeList;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_VIEW_TOP_DISK_LIST => {
                self.top_pane_view = DiskMgmtPaneView::DiskList;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_VIEW_TOP_GRAPHICAL => {
                self.top_pane_view = DiskMgmtPaneView::GraphicalView;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_VIEW_TOP_HIDDEN => {
                self.top_pane_view = DiskMgmtPaneView::Hidden;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_VIEW_BOTTOM_GRAPHICAL => {
                self.bottom_pane_view = DiskMgmtPaneView::GraphicalView;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_VIEW_BOTTOM_VOLUME_LIST => {
                self.bottom_pane_view = DiskMgmtPaneView::VolumeList;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_VIEW_BOTTOM_DISK_LIST => {
                self.bottom_pane_view = DiskMgmtPaneView::DiskList;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_VIEW_BOTTOM_HIDDEN => {
                self.bottom_pane_view = DiskMgmtPaneView::Hidden;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_HELP_TOPICS | IDM_HELP_ABOUT => {
                self.status_text = "Disk Management Snap-In (dmdskmgr.dll)".to_string();
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDM_FILE_EXIT => self.wm_close(),
            _ => WndProcResult::Ignored,
        }
    }

    fn handle_format_command(
        &mut self,
        cmd_id: u32,
        notify_code: u16,
        lparam: isize,
    ) -> WndProcResult {
        match cmd_id {
            IDC_FMT_FILESYSTEM if notify_code == CBN_SELCHANGE => {
                let fs = FileSystemKind::from_format_combo_index(lparam.max(0) as usize);
                self.pending_format.file_system = fs;
                if fs != FileSystemKind::Ntfs {
                    self.pending_format.enable_compression = false;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_FMT_ALLOC_SIZE if notify_code == CBN_SELCHANGE => {
                self.pending_format.alloc_size =
                    AllocationUnitSize::from_combo_index(lparam.max(0) as usize);
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_FMT_QUICK => {
                self.pending_format.quick_format = !self.pending_format.quick_format;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_FMT_COMPRESS => {
                if self.pending_format.file_system == FileSystemKind::Ntfs {
                    self.pending_format.enable_compression =
                        !self.pending_format.enable_compression;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDOK => {
                self.commit_format();
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Ignored,
        }
    }

    fn handle_change_letter_command(&mut self, cmd_id: u32) -> WndProcResult {
        match cmd_id {
            IDC_CDL_BTN_ADD => {
                let next_letter = self.available_drive_letters().into_iter().next().unwrap_or('Z');
                self.pending_assign = PendingAssignLetterState {
                    use_letter: self.current_region().drive_letter.is_none(),
                    selected_letter: next_letter,
                    mount_path: String::new(),
                    is_adding: true,
                };
                self.open_dialog(DiskMgmtActiveDialog::AssignDriveLetter);
                WndProcResult::Handled
            }
            IDC_CDL_BTN_CHANGE => {
                if self.current_region().is_system || self.current_region().is_boot {
                    self.last_error =
                        "Windows cannot modify the drive letter of your system volume or boot volume."
                            .to_string();
                    self.status_text = self.last_error.clone();
                    return WndProcResult::Handled;
                }
                let next_letter = self.available_drive_letters().into_iter().next().unwrap_or('Z');
                self.pending_assign = PendingAssignLetterState {
                    use_letter: true,
                    selected_letter: next_letter,
                    mount_path: String::new(),
                    is_adding: false,
                };
                self.open_dialog(DiskMgmtActiveDialog::AssignDriveLetter);
                WndProcResult::Handled
            }
            IDC_CDL_BTN_REMOVE => {
                if self.current_region().is_system || self.current_region().is_boot {
                    self.last_error =
                        "Windows cannot modify the drive letter of your system volume or boot volume."
                            .to_string();
                    self.status_text = self.last_error.clone();
                    return WndProcResult::Handled;
                }
                let reg = self.current_region_mut();
                if reg.drive_letter.is_some() {
                    reg.drive_letter = None;
                    self.drive_letter_changes += 1;
                    self.status_text = "Drive letter removed.".to_string();
                } else if !reg.mount_paths.is_empty() {
                    reg.mount_paths.pop();
                    self.drive_letter_changes += 1;
                    self.status_text = "Mount path removed.".to_string();
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDOK | IDCANCEL => {
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Ignored,
        }
    }

    fn handle_assign_letter_command(
        &mut self,
        cmd_id: u32,
        notify_code: u16,
        lparam: isize,
    ) -> WndProcResult {
        match cmd_id {
            IDC_ADL_RADIO_LETTER => {
                self.pending_assign.use_letter = true;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_ADL_RADIO_MOUNT => {
                self.pending_assign.use_letter = false;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_ADL_COMBO_LETTER if notify_code == CBN_SELCHANGE => {
                let avail = self.available_drive_letters();
                let idx = lparam.max(0) as usize;
                if let Some(&ch) = avail.get(idx) {
                    self.pending_assign.selected_letter = ch;
                }
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDOK => {
                if self.pending_assign.use_letter {
                    let letter = self.pending_assign.selected_letter;
                    if self.available_drive_letters().contains(&letter) {
                        self.current_region_mut().drive_letter = Some(letter);
                        self.drive_letter_changes += 1;
                        self.status_text = format!("Assigned drive letter {}:", letter);
                        self.last_error.clear();
                    } else {
                        self.last_error = format!("Drive letter {}: is already in use.", letter);
                    }
                } else if !self.pending_assign.mount_path.trim().is_empty() {
                    let path = self.pending_assign.mount_path.trim().to_string();
                    self.current_region_mut().mount_paths.push(path.clone());
                    self.drive_letter_changes += 1;
                    self.status_text = format!("Mounted volume at {}", path);
                    self.last_error.clear();
                }
                self.open_dialog(DiskMgmtActiveDialog::ChangeDriveLetter);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.open_dialog(DiskMgmtActiveDialog::ChangeDriveLetter);
                WndProcResult::Handled
            }
            _ => WndProcResult::Ignored,
        }
    }

    fn handle_new_partition_command(
        &mut self,
        cmd_id: u32,
        notify_code: u16,
        lparam: isize,
    ) -> WndProcResult {
        match cmd_id {
            IDC_NP_RADIO_PRIMARY => {
                self.pending_new_part.kind = PartitionKind::Primary;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_NP_RADIO_EXTENDED | IDC_NP_RADIO_LOGICAL => {
                self.pending_new_part.kind = PartitionKind::Logical;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_NP_COMBO_LETTER if notify_code == CBN_SELCHANGE => {
                let avail = self.available_drive_letters();
                let idx = lparam.max(0) as usize;
                self.pending_new_part.drive_letter = avail.get(idx).copied();
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_NP_COMBO_FS if notify_code == CBN_SELCHANGE => {
                self.pending_new_part.file_system =
                    FileSystemKind::from_new_partition_combo_index(lparam.max(0) as usize);
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_NP_CHECK_QUICK => {
                self.pending_new_part.quick_format = !self.pending_new_part.quick_format;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDOK => {
                self.commit_new_partition();
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Ignored,
        }
    }

    fn handle_properties_command(&mut self, cmd_id: u32) -> WndProcResult {
        match cmd_id {
            IDC_VP_CHECK_COMPRESS => {
                self.pending_props.compressed = !self.pending_props.compressed;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_VP_CHECK_INDEX => {
                self.pending_props.indexed = !self.pending_props.indexed;
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDC_VP_BTN_CLEANUP => {
                let reg = self.current_region_mut();
                let reclaimed = reg.used_mb().min(128);
                reg.free_mb = (reg.free_mb + reclaimed).min(reg.capacity_mb);
                self.status_text = format!("Disk Cleanup freed {} MB.", reclaimed);
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDAPPLY => {
                self.commit_properties();
                self.sync_active_dialog_controls();
                WndProcResult::Handled
            }
            IDOK => {
                self.commit_properties();
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            IDCANCEL => {
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Ignored,
        }
    }

    fn handle_delete_confirm(&mut self, cmd_id: u32) -> WndProcResult {
        match cmd_id {
            IDYES => {
                self.commit_delete_partition();
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            IDNO | IDCANCEL => {
                self.open_dialog(DiskMgmtActiveDialog::MainConsole);
                WndProcResult::Handled
            }
            _ => WndProcResult::Ignored,
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, code: i32, item: i32) -> WndProcResult {
        if self.active_dialog == DiskMgmtActiveDialog::MainConsole
            && control_id == IDC_DM_VOLUME_LIST
        {
            let vols: Vec<(usize, usize)> = self
                .volumes()
                .into_iter()
                .map(|(di, ri, _)| (di, ri))
                .collect();
            if item >= 0 && (item as usize) < vols.len() {
                let (di, ri) = vols[item as usize];
                match code {
                    LVN_ITEMCHANGED => {
                        self.select_region(di, ri);
                        return WndProcResult::Handled;
                    }
                    NM_DBLCLK => {
                        self.select_region(di, ri);
                        self.begin_volume_properties();
                        return WndProcResult::Handled;
                    }
                    _ => {}
                }
            }
        }
        WndProcResult::Ignored
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> WndProcResult {
        if width <= 0 || height <= 0 {
            return WndProcResult::Ignored;
        }
        self.dialog_tree.client_size.w = width;
        self.dialog_tree.client_size.h = height;

        if self.active_dialog == DiskMgmtActiveDialog::MainConsole {
            let margin = 10;
            let top_y = 38;
            let status_h = 20;
            let legend_h = 18;
            let splitter_h = 5;
            let avail_h = (height - top_y - status_h - legend_h - splitter_h - 12).max(80);
            let list_h = (avail_h * 44) / 100;
            let graph_y = top_y + list_h + splitter_h + 4;
            let graph_h = (avail_h - list_h).max(40);
            let inner_w = (width - margin * 2).max(120);

            for child in &mut self.dialog_tree.children {
                match child.control_id {
                    IDC_DM_VOLUME_LIST => {
                        child.rect = PxRect {
                            x: margin,
                            y: top_y,
                            w: inner_w,
                            h: list_h,
                        };
                        child.visible = self.top_pane_view != DiskMgmtPaneView::Hidden;
                    }
                    IDC_DM_SPLITTER => {
                        child.rect = PxRect {
                            x: margin,
                            y: top_y + list_h + 2,
                            w: inner_w,
                            h: splitter_h,
                        };
                    }
                    IDC_DM_GRAPHICAL_VIEW => {
                        child.rect = PxRect {
                            x: margin,
                            y: graph_y,
                            w: inner_w,
                            h: graph_h,
                        };
                        child.visible = self.bottom_pane_view != DiskMgmtPaneView::Hidden;
                    }
                    IDC_DM_LEGEND_BAR => {
                        child.rect = PxRect {
                            x: margin,
                            y: height - status_h - legend_h - 2,
                            w: inner_w,
                            h: legend_h,
                        };
                    }
                    IDC_DM_STATUSBAR => {
                        child.rect = PxRect {
                            x: 0,
                            y: height - status_h,
                            w: width,
                            h: status_h,
                        };
                    }
                    _ => {}
                }
            }
        }
        WndProcResult::Handled
    }

    pub fn wm_close(&mut self) -> WndProcResult {
        if self.active_dialog != DiskMgmtActiveDialog::MainConsole {
            self.open_dialog(DiskMgmtActiveDialog::MainConsole);
            return WndProcResult::Handled;
        }
        self.closed = true;
        WndProcResult::Closed
    }

    // ------------------------------------------------------------------------
    // Disk Management Operations
    // ------------------------------------------------------------------------

    pub fn begin_format_selected(&mut self) -> bool {
        let reg = self.current_region().clone();
        if !reg.is_volume() {
            self.last_error = "Cannot format unallocated disk space.".to_string();
            self.status_text = self.last_error.clone();
            return false;
        }
        if reg.is_system || reg.is_boot {
            self.last_error =
                "Windows cannot format the system partition on this disk.".to_string();
            self.status_text = self.last_error.clone();
            return false;
        }
        self.pending_format = PendingFormatState {
            label: if reg.label.is_empty() {
                "New Volume".to_string()
            } else {
                reg.label
            },
            file_system: reg.file_system.unwrap_or(FileSystemKind::Ntfs),
            alloc_size: AllocationUnitSize::Default,
            quick_format: true,
            enable_compression: reg.compressed,
        };
        self.last_error.clear();
        self.open_dialog(DiskMgmtActiveDialog::FormatVolume);
        true
    }

    pub fn set_pending_format_label(&mut self, label: impl Into<String>) {
        self.pending_format.label = label.into();
        if self.active_dialog == DiskMgmtActiveDialog::FormatVolume {
            self.dialog_tree
                .set_dlg_item_text(IDC_FMT_LABEL, self.pending_format.label.clone());
        }
    }

    fn commit_format(&mut self) {
        let fs = self.pending_format.file_system;
        let label = self.pending_format.label.trim().to_string();
        let compressed = fs == FileSystemKind::Ntfs && self.pending_format.enable_compression;
        let reg = self.current_region_mut();
        reg.file_system = Some(fs);
        reg.label = label;
        reg.compressed = compressed;
        // Reserve ~1% metadata overhead after format
        let overhead = (reg.capacity_mb / 100).max(16).min(reg.capacity_mb);
        reg.free_mb = reg.capacity_mb.saturating_sub(overhead);
        let name = reg.display_volume_name();
        self.format_count += 1;
        self.status_text = format!("Formatted {} as {}.", name, fs.as_str());
        self.last_error.clear();
    }

    pub fn begin_change_drive_letter(&mut self) -> bool {
        if !self.current_region().is_volume() {
            self.last_error = "Select a formatted partition to change its drive letter.".to_string();
            self.status_text = self.last_error.clone();
            return false;
        }
        self.last_error.clear();
        self.open_dialog(DiskMgmtActiveDialog::ChangeDriveLetter);
        true
    }

    pub fn set_pending_mount_path(&mut self, path: impl Into<String>) {
        self.pending_assign.mount_path = path.into();
        if self.active_dialog == DiskMgmtActiveDialog::AssignDriveLetter {
            self.dialog_tree
                .set_dlg_item_text(IDC_ADL_EDIT_MOUNT, self.pending_assign.mount_path.clone());
        }
    }

    pub fn begin_new_partition(&mut self) -> bool {
        let reg = self.current_region().clone();
        if reg.kind != PartitionKind::Unallocated {
            self.last_error = "Select an unallocated region to create a new partition.".to_string();
            self.status_text = self.last_error.clone();
            return false;
        }
        let next_letter = self.available_drive_letters().into_iter().next();
        self.pending_new_part = PendingNewPartitionState {
            kind: PartitionKind::Primary,
            size_mb: reg.capacity_mb,
            max_mb: reg.capacity_mb,
            drive_letter: next_letter,
            file_system: FileSystemKind::Ntfs,
            label: "New Volume".to_string(),
            quick_format: true,
        };
        self.last_error.clear();
        self.open_dialog(DiskMgmtActiveDialog::NewPartition);
        true
    }

    pub fn set_pending_new_partition_size_mb(&mut self, size_mb: u32) {
        self.pending_new_part.size_mb = size_mb.clamp(8, self.pending_new_part.max_mb.max(8));
        if self.active_dialog == DiskMgmtActiveDialog::NewPartition {
            self.dialog_tree.set_dlg_item_text(
                IDC_NP_EDIT_SIZE_MB,
                self.pending_new_part.size_mb.to_string(),
            );
        }
    }

    pub fn set_pending_new_partition_label(&mut self, label: impl Into<String>) {
        self.pending_new_part.label = label.into();
        if self.active_dialog == DiskMgmtActiveDialog::NewPartition {
            self.dialog_tree
                .set_dlg_item_text(IDC_NP_EDIT_LABEL, self.pending_new_part.label.clone());
        }
    }

    fn commit_new_partition(&mut self) {
        let di = self.selected_disk_idx;
        let ri = self.selected_region_idx;
        let avail_mb = self.disks[di].regions[ri].capacity_mb;
        let req_mb = self.pending_new_part.size_mb.clamp(8, avail_mb);
        let remainder_mb = avail_mb.saturating_sub(req_mb);

        let fs = self.pending_new_part.file_system;
        let overhead = if fs == FileSystemKind::Raw {
            0
        } else {
            (req_mb / 100).max(8).min(req_mb)
        };
        let new_id = self.next_region_id;
        self.next_region_id += 1;

        let new_part = DiskRegion {
            id: new_id,
            kind: if self.pending_new_part.kind == PartitionKind::Unallocated {
                PartitionKind::Primary
            } else {
                self.pending_new_part.kind
            },
            label: self.pending_new_part.label.trim().to_string(),
            drive_letter: self.pending_new_part.drive_letter,
            mount_paths: Vec::new(),
            file_system: Some(fs),
            capacity_mb: req_mb,
            free_mb: req_mb.saturating_sub(overhead),
            is_system: false,
            is_boot: false,
            is_active: false,
            compressed: false,
            indexed: fs == FileSystemKind::Ntfs,
        };
        let created_name = new_part.display_volume_name();

        self.disks[di].regions[ri] = new_part;
        if remainder_mb >= 8 {
            let rem_id = self.next_region_id;
            self.next_region_id += 1;
            self.disks[di].regions.insert(
                ri + 1,
                DiskRegion {
                    id: rem_id,
                    kind: PartitionKind::Unallocated,
                    label: String::new(),
                    drive_letter: None,
                    mount_paths: Vec::new(),
                    file_system: None,
                    capacity_mb: remainder_mb,
                    free_mb: remainder_mb,
                    is_system: false,
                    is_boot: false,
                    is_active: false,
                    compressed: false,
                    indexed: false,
                },
            );
        }
        self.status_text = format!("Created partition {} ({} MB).", created_name, req_mb);
        self.last_error.clear();
    }

    pub fn begin_delete_partition(&mut self) -> bool {
        let reg = self.current_region().clone();
        if !reg.is_volume() {
            self.last_error = "Unallocated space cannot be deleted.".to_string();
            self.status_text = self.last_error.clone();
            return false;
        }
        if reg.is_system || reg.is_boot {
            self.last_error =
                "Windows cannot delete the active system partition on this disk.".to_string();
            self.status_text = self.last_error.clone();
            return false;
        }
        self.last_error.clear();
        self.open_dialog(DiskMgmtActiveDialog::ConfirmDeletePartition);
        true
    }

    fn commit_delete_partition(&mut self) {
        let di = self.selected_disk_idx;
        let ri = self.selected_region_idx;
        let cap = self.disks[di].regions[ri].capacity_mb;
        let old_name = self.disks[di].regions[ri].display_volume_name();

        let id = self.next_region_id;
        self.next_region_id += 1;
        self.disks[di].regions[ri] = DiskRegion {
            id,
            kind: PartitionKind::Unallocated,
            label: String::new(),
            drive_letter: None,
            mount_paths: Vec::new(),
            file_system: None,
            capacity_mb: cap,
            free_mb: cap,
            is_system: false,
            is_boot: false,
            is_active: false,
            compressed: false,
            indexed: false,
        };

        // Coalesce adjacent unallocated regions on the same disk
        let regions = &mut self.disks[di].regions;
        let mut idx = 0;
        while idx + 1 < regions.len() {
            if regions[idx].kind == PartitionKind::Unallocated
                && regions[idx + 1].kind == PartitionKind::Unallocated
            {
                let add_mb = regions[idx + 1].capacity_mb;
                regions[idx].capacity_mb += add_mb;
                regions[idx].free_mb += add_mb;
                regions.remove(idx + 1);
                if self.selected_region_idx > idx {
                    self.selected_region_idx -= 1;
                }
            } else {
                idx += 1;
            }
        }

        self.status_text = format!("Deleted partition {}.", old_name);
        self.last_error.clear();
    }

    pub fn mark_selected_active(&mut self) -> bool {
        let di = self.selected_disk_idx;
        let ri = self.selected_region_idx;
        if self.disks[di].regions[ri].kind != PartitionKind::Primary {
            self.last_error = "Only primary partitions can be marked as active.".to_string();
            self.status_text = self.last_error.clone();
            return false;
        }
        for (idx, reg) in self.disks[di].regions.iter_mut().enumerate() {
            reg.is_active = idx == ri;
        }
        let name = self.disks[di].regions[ri].display_volume_name();
        self.status_text = format!("Marked {} as active.", name);
        self.last_error.clear();
        self.sync_active_dialog_controls();
        true
    }

    pub fn begin_volume_properties(&mut self) -> bool {
        let reg = self.current_region().clone();
        if !reg.is_volume() {
            self.last_error = "Properties are available for formatted volumes.".to_string();
            self.status_text = self.last_error.clone();
            return false;
        }
        self.pending_props = PendingPropertiesState {
            label: reg.label,
            compressed: reg.compressed,
            indexed: reg.indexed,
        };
        self.last_error.clear();
        self.open_dialog(DiskMgmtActiveDialog::VolumeProperties);
        true
    }

    pub fn set_pending_properties_label(&mut self, label: impl Into<String>) {
        self.pending_props.label = label.into();
        if self.active_dialog == DiskMgmtActiveDialog::VolumeProperties {
            self.dialog_tree
                .set_dlg_item_text(IDC_VP_EDIT_LABEL, self.pending_props.label.clone());
        }
    }

    fn commit_properties(&mut self) {
        let label = self.pending_props.label.trim().to_string();
        let compressed = self.pending_props.compressed;
        let indexed = self.pending_props.indexed;
        let reg = self.current_region_mut();
        reg.label = label;
        reg.compressed = compressed;
        reg.indexed = indexed;
        let name = reg.display_volume_name();
        self.status_text = format!("Updated properties for {}.", name);
    }

    // ------------------------------------------------------------------------
    // Dialog Control Synchronization
    // ------------------------------------------------------------------------

    pub fn sync_active_dialog_controls(&mut self) {
        match self.active_dialog {
            DiskMgmtActiveDialog::MainConsole => {
                let reg = self.current_region().clone();
                let is_vol = reg.is_volume();
                let can_mutate = is_vol && !reg.is_system && !reg.is_boot;
                let can_new = reg.kind == PartitionKind::Unallocated;
                let can_active = reg.kind == PartitionKind::Primary && !reg.is_active;

                for child in &mut self.dialog_tree.children {
                    match child.control_id {
                        IDC_DM_BTN_FORMAT | IDC_DM_BTN_DELETE => child.enabled = can_mutate,
                        IDC_DM_BTN_DRIVE_LETTER | IDC_DM_BTN_PROPERTIES => child.enabled = is_vol,
                        IDC_DM_BTN_NEW_PART => child.enabled = can_new,
                        IDC_DM_BTN_MARK_ACTIVE => child.enabled = can_active,
                        IDC_DM_STATUSBAR => child.text = self.status_text.clone(),
                        _ => {}
                    }
                }
            }
            DiskMgmtActiveDialog::FormatVolume => {
                let reg = self.current_region().clone();
                self.dialog_tree.title = format!("Format {}", reg.display_volume_name());
                let is_ntfs = self.pending_format.file_system == FileSystemKind::Ntfs;
                for child in &mut self.dialog_tree.children {
                    match child.control_id {
                        IDC_FMT_LABEL => child.text = self.pending_format.label.clone(),
                        IDC_FMT_FILESYSTEM => {
                            child.text = self.pending_format.file_system.as_str().to_string();
                        }
                        IDC_FMT_ALLOC_SIZE => {
                            child.text = self.pending_format.alloc_size.as_str().to_string();
                        }
                        IDC_FMT_QUICK => child.checked = self.pending_format.quick_format,
                        IDC_FMT_COMPRESS => {
                            child.enabled = is_ntfs;
                            child.checked = is_ntfs && self.pending_format.enable_compression;
                        }
                        _ => {}
                    }
                }
            }
            DiskMgmtActiveDialog::ChangeDriveLetter => {
                let reg = self.current_region().clone();
                self.dialog_tree.title =
                    format!("Change Drive Letter and Paths for {}", reg.display_volume_name());
                let mut entries = Vec::new();
                if let Some(letter) = reg.drive_letter {
                    entries.push(format!("{}:", letter));
                }
                for p in &reg.mount_paths {
                    entries.push(p.clone());
                }
                let list_text = entries.join("\n");
                let has_any = !entries.is_empty();
                let has_letter = reg.drive_letter.is_some();
                for child in &mut self.dialog_tree.children {
                    match child.control_id {
                        IDC_CDL_LIST => child.text = list_text.clone(),
                        IDC_CDL_BTN_ADD => child.enabled = !has_letter || reg.mount_paths.len() < 4,
                        IDC_CDL_BTN_CHANGE => child.enabled = has_letter,
                        IDC_CDL_BTN_REMOVE => child.enabled = has_any,
                        _ => {}
                    }
                }
            }
            DiskMgmtActiveDialog::AssignDriveLetter => {
                let letter_text = format!("{}:", self.pending_assign.selected_letter);
                for child in &mut self.dialog_tree.children {
                    match child.control_id {
                        IDC_ADL_RADIO_LETTER => child.checked = self.pending_assign.use_letter,
                        IDC_ADL_COMBO_LETTER => {
                            child.enabled = self.pending_assign.use_letter;
                            child.text = letter_text.clone();
                        }
                        IDC_ADL_RADIO_MOUNT => child.checked = !self.pending_assign.use_letter,
                        IDC_ADL_EDIT_MOUNT => {
                            child.enabled = !self.pending_assign.use_letter;
                            child.text = self.pending_assign.mount_path.clone();
                        }
                        IDC_ADL_BTN_BROWSE => child.enabled = !self.pending_assign.use_letter,
                        _ => {}
                    }
                }
            }
            DiskMgmtActiveDialog::NewPartition => {
                let letter_text = self
                    .pending_new_part
                    .drive_letter
                    .map(|c| format!("{}:", c))
                    .unwrap_or_else(|| "None".to_string());
                for child in &mut self.dialog_tree.children {
                    match child.control_id {
                        IDC_NP_RADIO_PRIMARY => {
                            child.checked = self.pending_new_part.kind == PartitionKind::Primary;
                        }
                        IDC_NP_RADIO_EXTENDED => child.checked = false,
                        IDC_NP_RADIO_LOGICAL => {
                            child.checked = self.pending_new_part.kind == PartitionKind::Logical;
                        }
                        IDC_NP_MAX_SPACE => {
                            child.text =
                                format!("Maximum disk space in MB: {}", self.pending_new_part.max_mb);
                        }
                        IDC_NP_EDIT_SIZE_MB => {
                            child.text = self.pending_new_part.size_mb.to_string();
                        }
                        IDC_NP_COMBO_LETTER => child.text = letter_text.clone(),
                        IDC_NP_COMBO_FS => {
                            child.text = self.pending_new_part.file_system.as_str().to_string();
                        }
                        IDC_NP_EDIT_LABEL => child.text = self.pending_new_part.label.clone(),
                        IDC_NP_CHECK_QUICK => child.checked = self.pending_new_part.quick_format,
                        _ => {}
                    }
                }
            }
            DiskMgmtActiveDialog::VolumeProperties => {
                let reg = self.current_region().clone();
                self.dialog_tree.title = format!("{} Properties", reg.display_volume_name());
                let fs_name = reg
                    .file_system
                    .map(FileSystemKind::as_str)
                    .unwrap_or("RAW");
                for child in &mut self.dialog_tree.children {
                    match child.control_id {
                        IDC_VP_EDIT_LABEL => child.text = self.pending_props.label.clone(),
                        IDC_VP_STATIC_TYPE => child.text = "Local Disk".to_string(),
                        IDC_VP_STATIC_FS => child.text = fs_name.to_string(),
                        IDC_VP_STATIC_USED => child.text = format_mb_gb(reg.used_mb()),
                        IDC_VP_STATIC_FREE => child.text = format_mb_gb(reg.free_mb),
                        IDC_VP_STATIC_CAPACITY => child.text = format_mb_gb(reg.capacity_mb),
                        IDC_VP_CHECK_COMPRESS => child.checked = self.pending_props.compressed,
                        IDC_VP_CHECK_INDEX => child.checked = self.pending_props.indexed,
                        _ => {}
                    }
                }
            }
            DiskMgmtActiveDialog::ConfirmDeletePartition => {
                let reg = self.current_region().clone();
                let fs_name = reg
                    .file_system
                    .map(FileSystemKind::as_str)
                    .unwrap_or("RAW");
                let info = format!(
                    "Target: {} - {} {}",
                    reg.display_volume_name(),
                    format_mb_gb(reg.capacity_mb),
                    fs_name
                );
                self.dialog_tree.set_dlg_item_text(IDC_DEL_TARGET_INFO, info);
            }
        }
    }

    // ------------------------------------------------------------------------
    // RGBA32 Rendering (Volume List + Disk 0 Graphical Partition Bars)
    // ------------------------------------------------------------------------

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let mut buf = self
            .dialog_tree
            .render_rgba32(width, height, XP_DIALOG_BG_RGBA);
        let w = width as usize;
        let h = height as usize;

        match self.active_dialog {
            DiskMgmtActiveDialog::MainConsole => {
                self.render_volume_list(&mut buf, w, h);
                self.render_graphical_disks(&mut buf, w, h);
                self.render_legend(&mut buf, w, h);
            }
            DiskMgmtActiveDialog::VolumeProperties => {
                self.render_properties_bar(&mut buf, w, h);
            }
            _ => {}
        }

        buf
    }

    fn render_volume_list(&self, buf: &mut [u8], w: usize, h: usize) {
        let Some(list) = self
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_DM_VOLUME_LIST && c.visible)
        else {
            return;
        };
        let r = list.rect;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 2,
                y: r.y + 2,
                w: (r.w - 4).max(0),
                h: 18,
            },
            [0xE4, 0xE2, 0xD8, 0xFF],
        );

        let c_vol = r.x + 6;
        let c_layout = r.x + (r.w * 20 / 100).max(95);
        let c_type = r.x + (r.w * 32 / 100).max(150);
        let c_fs = r.x + (r.w * 42 / 100).max(195);
        let c_status = r.x + (r.w * 54 / 100).max(245);
        let c_cap = r.x + (r.w * 72 / 100).max(335);
        let c_free = r.x + (r.w * 84 / 100).max(395);
        let c_pct = r.x + (r.w * 93 / 100).max(445);

        let headers = [
            (c_vol, "Volume", c_layout - 4),
            (c_layout, "Layout", c_type - 4),
            (c_type, "Type", c_fs - 4),
            (c_fs, "File System", c_status - 4),
            (c_status, "Status", c_cap - 4),
            (c_cap, "Capacity", c_free - 4),
            (c_free, "Free Space", c_pct - 4),
            (c_pct, "% Free", r.x + r.w - 4),
        ];
        for (hx, label, max_x) in headers {
            draw_text_rgba32(
                buf,
                w,
                hx,
                r.y + 5,
                label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                max_x,
            );
        }

        let row_h = 16;
        let max_rows = ((r.h - 22) / row_h).max(0) as usize;
        for (idx, (di, ri, reg)) in self.volumes().into_iter().take(max_rows).enumerate() {
            let ry = r.y + 22 + (idx as i32) * row_h;
            let selected = di == self.selected_disk_idx && ri == self.selected_region_idx;
            let fg = if selected {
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
                    COLOR_SELECTION_BLUE,
                );
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x00, 0x00, 0x00, 0xFF]
            };

            let name = reg.display_volume_name();
            let fs = reg.file_system.map(FileSystemKind::as_str).unwrap_or("");
            let cap = format_mb_gb(reg.capacity_mb);
            let free = format_mb_gb(reg.free_mb);
            let pct = format!("{} %", reg.free_percent());

            draw_text_rgba32(buf, w, c_vol, ry + 2, &name, fg, TextStyle::regular(11.0), c_layout - 4);
            draw_text_rgba32(
                buf,
                w,
                c_layout,
                ry + 2,
                reg.kind.as_layout_str(),
                fg,
                TextStyle::regular(11.0),
                c_type - 4,
            );
            draw_text_rgba32(buf, w, c_type, ry + 2, "Basic", fg, TextStyle::regular(11.0), c_fs - 4);
            draw_text_rgba32(buf, w, c_fs, ry + 2, fs, fg, TextStyle::regular(11.0), c_status - 4);
            draw_text_rgba32(
                buf,
                w,
                c_status,
                ry + 2,
                reg.status_text(),
                fg,
                TextStyle::regular(11.0),
                c_cap - 4,
            );
            draw_text_rgba32(buf, w, c_cap, ry + 2, &cap, fg, TextStyle::regular(11.0), c_free - 4);
            draw_text_rgba32(buf, w, c_free, ry + 2, &free, fg, TextStyle::regular(11.0), c_pct - 4);
            draw_text_rgba32(
                buf,
                w,
                c_pct,
                ry + 2,
                &pct,
                fg,
                TextStyle::regular(11.0),
                r.x + r.w - 4,
            );
        }
    }

    fn render_graphical_disks(&self, buf: &mut [u8], w: usize, h: usize) {
        let Some(pane) = self
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_DM_GRAPHICAL_VIEW && c.visible)
        else {
            return;
        };
        let r = pane.rect;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 2,
                y: r.y + 2,
                w: (r.w - 4).max(0),
                h: (r.h - 4).max(0),
            },
            [0xFF, 0xFF, 0xFF, 0xFF],
        );

        let header_w = 104;
        let row_h = 68;
        let mut cur_y = r.y + 8;

        for (di, disk) in self.disks.iter().enumerate() {
            if cur_y + row_h > r.y + r.h - 4 {
                break;
            }
            // Left disk header card (Disk 0 / Basic / 39.00 GB / Online)
            let hdr_rect = PxRect {
                x: r.x + 8,
                y: cur_y,
                w: header_w,
                h: row_h,
            };
            fill_rect(buf, w, h, hdr_rect, [0xD4, 0xD0, 0xC8, 0xFF]);
            stroke_rect(buf, w, h, hdr_rect, [0x80, 0x80, 0x80, 0xFF]);

            let disk_title = format!("Disk {}", disk.disk_number);
            let disk_cap = format_mb_gb(disk.total_mb);
            let disk_state = if disk.online { "Online" } else { "Offline" };
            draw_text_rgba32(
                buf,
                w,
                hdr_rect.x + 6,
                hdr_rect.y + 6,
                &disk_title,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                hdr_rect.x + hdr_rect.w - 4,
            );
            draw_text_rgba32(
                buf,
                w,
                hdr_rect.x + 6,
                hdr_rect.y + 20,
                disk.disk_type,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                hdr_rect.x + hdr_rect.w - 4,
            );
            draw_text_rgba32(
                buf,
                w,
                hdr_rect.x + 6,
                hdr_rect.y + 34,
                &disk_cap,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                hdr_rect.x + hdr_rect.w - 4,
            );
            draw_text_rgba32(
                buf,
                w,
                hdr_rect.x + 6,
                hdr_rect.y + 48,
                disk_state,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                hdr_rect.x + hdr_rect.w - 4,
            );

            // Right graphical partition bars proportional to capacity_mb
            let bars_x = hdr_rect.x + hdr_rect.w + 6;
            let bars_w = (r.x + r.w - 8 - bars_x).max(60);
            let total_mb = disk.total_mb.max(1) as i64;
            let mut cursor_x = bars_x;

            for (ri, reg) in disk.regions.iter().enumerate() {
                let remaining_w = (bars_x + bars_w - cursor_x).max(0);
                let seg_w = if ri + 1 == disk.regions.len() {
                    remaining_w
                } else {
                    (((reg.capacity_mb as i64) * (bars_w as i64)) / total_mb)
                        .max(48)
                        .min(remaining_w as i64) as i32
                };
                if seg_w <= 4 {
                    continue;
                }
                let seg_rect = PxRect {
                    x: cursor_x,
                    y: cur_y,
                    w: seg_w - 2,
                    h: row_h,
                };
                let selected = di == self.selected_disk_idx && ri == self.selected_region_idx;

                fill_rect(buf, w, h, seg_rect, [0xFA, 0xFA, 0xFA, 0xFF]);
                // Top legend color stripe (12px tall)
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect {
                        x: seg_rect.x + 1,
                        y: seg_rect.y + 1,
                        w: (seg_rect.w - 2).max(0),
                        h: 12,
                    },
                    reg.kind.legend_color(),
                );
                // Logical drive outer green border
                if reg.kind == PartitionKind::Logical {
                    stroke_rect(buf, w, h, seg_rect, COLOR_EXTENDED_BORDER);
                } else {
                    stroke_rect(
                        buf,
                        w,
                        h,
                        seg_rect,
                        if selected {
                            COLOR_SELECTION_BLUE
                        } else {
                            [0x80, 0x80, 0x80, 0xFF]
                        },
                    );
                }

                // Selection highlight inner frame
                if selected {
                    stroke_rect(
                        buf,
                        w,
                        h,
                        PxRect {
                            x: seg_rect.x + 1,
                            y: seg_rect.y + 13,
                            w: (seg_rect.w - 2).max(0),
                            h: (seg_rect.h - 14).max(0),
                        },
                        COLOR_SELECTION_BLUE,
                    );
                }

                let line1 = reg.display_volume_name();
                let line2 = match reg.file_system {
                    Some(fs) => format!("{} {}", format_mb_gb(reg.capacity_mb), fs.as_str()),
                    None => format_mb_gb(reg.capacity_mb),
                };
                let line3 = reg.status_text();
                let tx = seg_rect.x + 6;
                let max_x = seg_rect.x + seg_rect.w - 4;

                draw_text_rgba32(
                    buf,
                    w,
                    tx,
                    seg_rect.y + 18,
                    &line1,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(11.0),
                    max_x,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    tx,
                    seg_rect.y + 34,
                    &line2,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(10.0),
                    max_x,
                );
                draw_text_rgba32(
                    buf,
                    w,
                    tx,
                    seg_rect.y + 49,
                    line3,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(10.0),
                    max_x,
                );

                cursor_x += seg_w;
            }

            cur_y += row_h + 10;
        }

        // Optical drives row (CD-ROM 0)
        for opt in &self.optical_drives {
            let opt_h = 44;
            if cur_y + opt_h > r.y + r.h - 4 {
                break;
            }
            let hdr_rect = PxRect {
                x: r.x + 8,
                y: cur_y,
                w: header_w,
                h: opt_h,
            };
            fill_rect(buf, w, h, hdr_rect, [0xD4, 0xD0, 0xC8, 0xFF]);
            stroke_rect(buf, w, h, hdr_rect, [0x80, 0x80, 0x80, 0xFF]);
            let title = format!("CD-ROM {}", opt.number);
            let sub = match opt.drive_letter {
                Some(ch) => format!("{} ({}:)", opt.kind, ch),
                None => opt.kind.to_string(),
            };
            let media = if opt.media_present { "Online" } else { "No Media" };
            draw_text_rgba32(
                buf,
                w,
                hdr_rect.x + 6,
                hdr_rect.y + 5,
                &title,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                hdr_rect.x + hdr_rect.w - 4,
            );
            draw_text_rgba32(
                buf,
                w,
                hdr_rect.x + 6,
                hdr_rect.y + 18,
                &sub,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                hdr_rect.x + hdr_rect.w - 4,
            );
            draw_text_rgba32(
                buf,
                w,
                hdr_rect.x + 6,
                hdr_rect.y + 30,
                media,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                hdr_rect.x + hdr_rect.w - 4,
            );
            cur_y += opt_h + 8;
        }
    }

    fn render_legend(&self, buf: &mut [u8], w: usize, h: usize) {
        let Some(legend) = self
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_DM_LEGEND_BAR && c.visible)
        else {
            return;
        };
        let r = legend.rect;
        fill_rect(buf, w, h, r, XP_DIALOG_BG_RGBA);

        let items = [
            (COLOR_PRIMARY_PARTITION, "Primary partition"),
            (COLOR_LOGICAL_DRIVE, "Logical drive"),
            (COLOR_UNALLOCATED, "Unallocated"),
        ];
        let mut x = r.x + 2;
        for (color, label) in items {
            fill_rect(
                buf,
                w,
                h,
                PxRect {
                    x,
                    y: r.y + 3,
                    w: 12,
                    h: 10,
                },
                color,
            );
            draw_text_rgba32(
                buf,
                w,
                x + 16,
                r.y + 2,
                label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                r.x + r.w - 4,
            );
            x += 120;
        }
    }

    fn render_properties_bar(&self, buf: &mut [u8], w: usize, h: usize) {
        let Some(chart) = self
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_VP_PIE_CHART)
        else {
            return;
        };
        let r = chart.rect;
        let reg = self.current_region();
        let cap = reg.capacity_mb.max(1);
        let used_w = (((r.w - 4).max(0) as u64) * (reg.used_mb() as u64) / (cap as u64)) as i32;
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 2,
                y: r.y + 2,
                w: used_w,
                h: (r.h - 4).max(0),
            },
            [0x00, 0x00, 0xFF, 0xFF],
        );
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 2 + used_w,
                y: r.y + 2,
                w: (r.w - 4 - used_w).max(0),
                h: (r.h - 4).max(0),
            },
            [0xFF, 0x00, 0xFF, 0xFF],
        );
    }
}

pub fn format_mb_gb(mb: u32) -> String {
    if mb >= 1024 {
        let whole = mb / 1024;
        let frac = ((mb % 1024) * 100) / 1024;
        format!("{}.{:02} GB", whole, frac)
    } else {
        format!("{} MB", mb)
    }
}

pub const fn make_wparam(control_id: u16, notify_code: u16) -> usize {
    ((notify_code as usize) << 16) | (control_id as usize)
}

pub const fn make_lparam(lo: i32, hi: i32) -> isize {
    (((hi as u32 & 0xFFFF) << 16) | (lo as u32 & 0xFFFF)) as isize
}

pub const fn make_notify_lparam(code: i32, item: i32) -> isize {
    (((code as i64) << 32) | ((item as u32) as i64)) as isize
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w;
        for x in x0..x1 {
            let off = (row + x) * 4;
            if off + 4 <= buf.len() {
                buf[off..off + 4].copy_from_slice(&rgba);
            }
        }
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, rgba: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, rgba);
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
        rgba,
    );
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, rgba);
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
        rgba,
    );
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_counts_and_metadata_match_diskmgmt_msc() {
        assert_eq!(PE_FILE_NAME, "diskmgmt.msc");
        assert_eq!(PE_SNAPIN_DLL, "dmdskmgr.dll");
        assert_eq!(PE_RESOURCE_DLL, "dmdskres.dll");
        assert_eq!(DISKMGMT_DIALOGS.len(), PE_DIALOG_COUNT);
        assert_eq!(DISKMGMT_MENUS.len(), PE_MENU_COUNT);
        assert_eq!(ACCEL_DISKMGMT.len(), PE_ACCEL_COUNT);

        assert_eq!(DLG_DISKMGMT_CONSOLE.controls.len(), 13);
        assert_eq!(DLG_FORMAT_VOLUME.controls.len(), 11);
        assert_eq!(DLG_CHANGE_DRIVE_LETTER.controls.len(), 6);
        assert_eq!(DLG_ASSIGN_DRIVE_LETTER.controls.len(), 8);
        assert_eq!(DLG_NEW_PARTITION.controls.len(), 17);
        assert_eq!(DLG_VOLUME_PROPERTIES.controls.len(), 19);
        assert_eq!(DLG_CONFIRM_DELETE_PARTITION.controls.len(), 4);

        assert_eq!(MENU_DISKMGMT_MAIN.len(), 4);
        assert_eq!(MENU_ACTION_ITEMS.len(), 6);
        assert_eq!(MENU_ALL_TASKS_ITEMS.len(), 10);
        assert_eq!(MENU_VOLUME_CONTEXT.len(), 10);
        assert_eq!(MENU_UNALLOCATED_CONTEXT.len(), 4);
    }

    #[test]
    fn hwnd_creation_order_matches_dlgtemplate_for_every_dialog() {
        for spec in DISKMGMT_DIALOGS {
            let tree =
                RecompDialogTree::from_spec(spec, 0x0003_0000, DialogBaseUnits::MS_SHELL_DLG_8);
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (child, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(child.hwnd, 0x0003_0000 + 1 + idx as u32);
                assert_eq!(child.control_id, ctrl.id);
                assert_eq!(child.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn system_volume_protects_format_delete_and_drive_letter() {
        let mut dm = DiskMgmtMscRecomp::new();
        assert!(dm.select_volume_by_letter('C'));
        assert!(dm.current_region().is_system);

        // Format on C: must be rejected
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDC_DM_BTN_FORMAT as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::MainConsole);
        assert!(dm.last_error.contains("system partition"));

        // Delete on C: must be rejected
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDC_DM_BTN_DELETE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::MainConsole);
        assert!(dm.last_error.contains("system partition"));

        // Change Drive Letter on C: opens list dialog, but Change/Remove is rejected
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDC_DM_BTN_DRIVE_LETTER as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::ChangeDriveLetter);
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDC_CDL_BTN_CHANGE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::ChangeDriveLetter);
        assert!(dm.last_error.contains("system volume"));
    }

    #[test]
    fn format_volume_workflow_updates_filesystem_and_freespace() {
        let mut dm = DiskMgmtMscRecomp::new();
        assert!(dm.select_volume_by_letter('D'));

        // Open Format via Ctrl+F accelerator
        assert_eq!(
            dm.dispatch_accel(FVIRTKEY | FCONTROL, b'F' as u16),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::FormatVolume);

        // Change label and switch to FAT32 (index 1) -> compression checkbox disables
        dm.set_pending_format_label("Archive");
        assert_eq!(
            dm.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_FMT_FILESYSTEM as u16, CBN_SELCHANGE),
                1,
            ),
            WndProcResult::Handled
        );
        let compress_ctrl = dm
            .dialog_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_FMT_COMPRESS)
            .unwrap();
        assert!(!compress_ctrl.enabled);

        // Commit format via IDOK
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::MainConsole);
        assert_eq!(dm.format_count, 1);
        assert_eq!(dm.current_region().label, "Archive");
        assert_eq!(dm.current_region().file_system, Some(FileSystemKind::Fat32));
        assert!(dm.current_region().free_percent() >= 98);
    }

    #[test]
    fn change_drive_letter_and_remove_workflow() {
        let mut dm = DiskMgmtMscRecomp::new();
        assert!(dm.select_volume_by_letter('D'));

        // Open Change Drive Letter via Ctrl+L accelerator
        assert_eq!(
            dm.dispatch_accel(FVIRTKEY | FCONTROL, b'L' as u16),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::ChangeDriveLetter);

        // Click Change... -> opens AssignDriveLetter with first free letter ('F')
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDC_CDL_BTN_CHANGE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::AssignDriveLetter);

        // Select second available letter ('G') via CBN_SELCHANGE
        assert_eq!(
            dm.wnd_proc(
                WM_COMMAND,
                make_wparam(IDC_ADL_COMBO_LETTER as u16, CBN_SELCHANGE),
                1,
            ),
            WndProcResult::Handled
        );
        assert_eq!(dm.pending_assign.selected_letter, 'G');

        // Commit via IDOK -> returns to ChangeDriveLetter with G:
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::ChangeDriveLetter);
        assert_eq!(dm.current_region().drive_letter, Some('G'));
        assert_eq!(dm.drive_letter_changes, 1);

        // Remove drive letter -> becomes unlettered
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDC_CDL_BTN_REMOVE as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.current_region().drive_letter, None);
        assert_eq!(dm.drive_letter_changes, 2);

        // Close back to MainConsole
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDCANCEL as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::MainConsole);
    }

    #[test]
    fn new_partition_split_and_delete_coalesce_workflow() {
        let mut dm = DiskMgmtMscRecomp::new();
        assert!(dm.select_unallocated_on_disk(0));
        assert_eq!(dm.disks[0].regions.len(), 3);

        // Open New Partition Wizard via Ctrl+N
        assert_eq!(
            dm.dispatch_accel(FVIRTKEY | FCONTROL, b'N' as u16),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::NewPartition);

        // Create a 4096 MB logical drive labeled "Games"
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDC_NP_RADIO_LOGICAL as usize, 0),
            WndProcResult::Handled
        );
        dm.set_pending_new_partition_size_mb(4096);
        dm.set_pending_new_partition_label("Games");
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::MainConsole);
        // Disk 0 now has C:, D:, F: (4096 MB), and Unallocated (3072 MB)
        assert_eq!(dm.disks[0].regions.len(), 4);
        assert_eq!(dm.current_region().label, "Games");
        assert_eq!(dm.current_region().drive_letter, Some('F'));
        assert_eq!(dm.current_region().kind, PartitionKind::Logical);
        assert_eq!(dm.disks[0].regions[3].kind, PartitionKind::Unallocated);
        assert_eq!(dm.disks[0].regions[3].capacity_mb, 3072);

        // Delete F: via Delete accelerator -> confirms and coalesces with trailing 3072 MB
        assert_eq!(
            dm.dispatch_accel(FVIRTKEY, VK_DELETE),
            WndProcResult::Handled
        );
        assert_eq!(
            dm.active_dialog,
            DiskMgmtActiveDialog::ConfirmDeletePartition
        );
        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDYES as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::MainConsole);
        assert_eq!(dm.disks[0].regions.len(), 3);
        assert_eq!(dm.disks[0].regions[2].kind, PartitionKind::Unallocated);
        assert_eq!(dm.disks[0].regions[2].capacity_mb, 7168);
    }

    #[test]
    fn wm_notify_wm_size_properties_and_render_rgba32() {
        let mut dm = DiskMgmtMscRecomp::new();

        // Select second volume (D:) via WM_NOTIFY LVN_ITEMCHANGED
        assert_eq!(
            dm.wnd_proc(
                WM_NOTIFY,
                IDC_DM_VOLUME_LIST as usize,
                make_notify_lparam(LVN_ITEMCHANGED, 1),
            ),
            WndProcResult::Handled
        );
        assert_eq!(dm.current_region().drive_letter, Some('D'));

        // Resize main console via WM_SIZE and render RGBA32
        assert_eq!(
            dm.wnd_proc(WM_SIZE, 0, make_lparam(760, 480)),
            WndProcResult::Handled
        );
        assert_eq!(dm.dialog_tree.client_size.w, 760);
        assert_eq!(dm.dialog_tree.client_size.h, 480);

        let frame = dm.render_rgba32(760, 480);
        assert_eq!(frame.len(), 760 * 480 * 4);
        // Verify graphical partition bar primary color (#000080) is rendered
        assert!(frame.chunks_exact(4).any(|px| px == COLOR_PRIMARY_PARTITION));
        // Verify unallocated black legend color is rendered
        assert!(frame.chunks_exact(4).any(|px| px == COLOR_UNALLOCATED));

        // Double-click volume opens Volume Properties and renders capacity bar
        assert_eq!(
            dm.wnd_proc(
                WM_NOTIFY,
                IDC_DM_VOLUME_LIST as usize,
                make_notify_lparam(NM_DBLCLK, 1),
            ),
            WndProcResult::Handled
        );
        assert_eq!(dm.active_dialog, DiskMgmtActiveDialog::VolumeProperties);
        dm.set_pending_properties_label("WorkData");
        let prop_frame = dm.render_rgba32(400, 340);
        assert_eq!(prop_frame.len(), 400 * 340 * 4);
        assert!(prop_frame.chunks_exact(4).any(|px| px != XP_DIALOG_BG_RGBA));

        assert_eq!(
            dm.wnd_proc(WM_COMMAND, IDOK as usize, 0),
            WndProcResult::Handled
        );
        assert_eq!(dm.current_region().label, "WorkData");

        // Rescan & Refresh accelerators
        assert_eq!(dm.dispatch_accel(FVIRTKEY, VK_F5), WndProcResult::Handled);
        assert_eq!(
            dm.dispatch_accel(FVIRTKEY | FCONTROL, VK_F5),
            WndProcResult::Handled
        );
        assert_eq!(dm.refresh_count, 1);
        assert_eq!(dm.rescan_count, 1);
    }
}
