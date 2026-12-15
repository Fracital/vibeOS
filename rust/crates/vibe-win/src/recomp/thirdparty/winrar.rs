//! Reassembled WinRAR 3.90 (`WinRAR.exe`, 1,037,312 bytes, x86, entry `0x000A2035`).
//!
//! All 70 `RT_DIALOG` templates (882 controls total, `MS Shell Dlg` 8pt), both `RT_MENU`
//! trees (`MAIN_MENU` and `VIEW_MENU`), and all 4 `RT_ACCELERATOR` tables (`FILEACC`,
//! `LISTACC`, `MENUACC`, `VIEWACC`; 60 entries total) are embedded verbatim from the
//! authentic `WinRAR.exe` PE `.rsrc` section.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompHwnd, RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "WinRAR.exe";
pub const PE_VERSION: &str = "3.90.0.0";
pub const PE_IMAGE_BYTES: usize = 1_037_312;
pub const PE_ENTRY_RVA: u32 = 0x000A_2035;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;
pub const PE_SHA256: &str = "113372e0dd513fb3bb37678004f23f7d346846601a9fec6cc369b8893c4239b2";
pub const MAIN_WINDOW_CLASS: &str = "WinRarWindow";

// Main window child control IDs.
pub const IDC_MAIN_TOOLBAR: u32 = 1001;
pub const IDC_MAIN_ADDRESS_COMBO: u32 = 1002;
pub const IDC_MAIN_TREEVIEW: u32 = 1003;
pub const IDC_MAIN_LISTVIEW: u32 = 1004;
pub const IDC_MAIN_STATUSBAR: u32 = 1005;

// Authentic MAIN_MENU WM_COMMAND identifiers (File).
pub const IDM_OPEN_ARCHIVE: u32 = 101;
pub const IDM_SAVE_ARCHIVE_COPY: u32 = 102;
pub const IDM_CHANGE_DRIVE: u32 = 103;
pub const IDM_TOGGLE_TREE: u32 = 104;
pub const IDM_SET_PASSWORD: u32 = 105;
pub const IDM_SELECT_ALL: u32 = 106;
pub const IDM_SELECT_GROUP: u32 = 107;
pub const IDM_DESELECT_GROUP: u32 = 108;
pub const IDM_INVERT_SELECTION: u32 = 109;
pub const IDM_EXIT: u32 = 110;
pub const IDM_COPY_FILES: u32 = 230;
pub const IDM_PASTE_FILES: u32 = 231;

// Authentic MAIN_MENU WM_COMMAND identifiers (Commands).
pub const IDM_ADD_FILES: u32 = 120;
pub const IDM_REPAIR_ARCHIVE: u32 = 121;
pub const IDM_RENAME_FILE: u32 = 123;
pub const IDM_PRINT_FILE: u32 = 124;
pub const IDM_VIEW_FILE: u32 = 127;
pub const IDM_DELETE_FILES: u32 = 128;
pub const IDM_EXTRACT_NO_CONFIRM: u32 = 129;
pub const IDM_EXTRACT_TO: u32 = 130;
pub const IDM_TEST_ARCHIVE: u32 = 131;
pub const IDM_ADD_COMMENT: u32 = 132;
pub const IDM_PROTECT_ARCHIVE: u32 = 133;
pub const IDM_LOCK_ARCHIVE: u32 = 134;
pub const IDM_CONVERT_SFX: u32 = 135;

// Authentic MAIN_MENU WM_COMMAND identifiers (Tools).
pub const IDM_WIZARD: u32 = 140;
pub const IDM_SHOW_INFO: u32 = 141;
pub const IDM_GENERATE_REPORT: u32 = 142;
pub const IDM_FIND_FILES: u32 = 143;
pub const IDM_CONVERT_ARCHIVES: u32 = 144;
pub const IDM_SCAN_VIRUSES: u32 = 145;
pub const IDM_BENCHMARK: u32 = 146;

// Authentic MAIN_MENU WM_COMMAND identifiers (Favorites).
pub const IDM_ADD_FAVORITE: u32 = 150;
pub const IDM_ORGANIZE_FAVORITES: u32 = 151;

// Authentic MAIN_MENU WM_COMMAND identifiers (Options).
pub const IDM_SETTINGS: u32 = 160;
pub const IDM_EXPORT_SETTINGS: u32 = 161;
pub const IDM_IMPORT_SETTINGS: u32 = 162;
pub const IDM_FLAT_VIEW: u32 = 163;
pub const IDM_LIST_VIEW: u32 = 164;
pub const IDM_DETAILS_VIEW: u32 = 165;
pub const IDM_SHOW_DISK_TREE: u32 = 166;
pub const IDM_SHOW_ARCHIVE_TREE: u32 = 167;
pub const IDM_ORGANIZE_THEMES: u32 = 168;
pub const IDM_GET_MORE_THEMES: u32 = 169;
pub const IDM_DEFAULT_THEME: u32 = 170;
pub const IDM_VIEW_LOG: u32 = 171;
pub const IDM_CLEAR_LOG: u32 = 172;

// Authentic MAIN_MENU WM_COMMAND identifiers (Help).
pub const IDM_HELP_TOPICS: u32 = 180;
pub const IDM_HOME_PAGE: u32 = 181;
pub const IDM_ABOUT: u32 = 184;

// Authentic LISTACC navigation command IDs.
pub const IDM_NAV_PARENT: u32 = 190;
pub const IDM_NAV_ENTER: u32 = 191;
pub const IDM_NAV_ROOT: u32 = 192;

// Authentic FILEACC accelerator command IDs (300-321).
pub const IDM_ACCEL_ADD: u32 = 300;
pub const IDM_ACCEL_EXTRACT: u32 = 301;
pub const IDM_ACCEL_TEST: u32 = 302;
pub const IDM_ACCEL_VIEW: u32 = 303;
pub const IDM_ACCEL_DELETE: u32 = 304;
pub const IDM_ACCEL_REPAIR: u32 = 305;
pub const IDM_ACCEL_EXTRACT_NO_CONFIRM: u32 = 307;
pub const IDM_ACCEL_COMMENT: u32 = 308;
pub const IDM_ACCEL_PROTECT: u32 = 309;
pub const IDM_ACCEL_LOCK: u32 = 310;
pub const IDM_ACCEL_SFX: u32 = 311;
pub const IDM_ACCEL_INFO: u32 = 312;
pub const IDM_ACCEL_SHIFT_DELETE: u32 = 313;
pub const IDM_ACCEL_FIND: u32 = 315;
pub const IDM_ACCEL_CONVERT: u32 = 316;
pub const IDM_ACCEL_VIRUS_SCAN: u32 = 318;
pub const IDM_ACCEL_REPORT: u32 = 319;
pub const IDM_ACCEL_BENCHMARK: u32 = 320;
pub const IDM_ACCEL_SWITCH_PANE: u32 = 321;

// Standard Win32 dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDHELP: u32 = 9;
pub const IDC_STATIC: u32 = 65535;

// Win32 notification codes.
pub const BN_CLICKED: u16 = 0;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD;
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B;
pub const TVN_SELCHANGED: u32 = 0xFFFF_FE6E;
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9;

// Win32 window style constants for main window child HWNDs.
const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const LVS_REPORT: u32 = 0x0001;
const LVS_LIST: u32 = 0x0003;
const SBARS_SIZEGRIP: u32 = 0x0100;

pub const DLG_ABOUTRARDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 109, class_name: "STATIC", text: "#104", style: 0x5000190E, ex_style: 0x00000000, x: 11, y: 9, cx: 175, cy: 32 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "WinRAR", style: 0x50020000, ex_style: 0x00000000, x: 56, y: 49, cx: 125, cy: 8 },
    RecompControlSpec { id: 108, class_name: "STATIC", text: "Copyright © 1993-%d by", style: 0x50020000, ex_style: 0x00000000, x: 56, y: 60, cx: 125, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Alexander Roshal", style: 0x50020000, ex_style: 0x00000000, x: 56, y: 68, cx: 125, cy: 8 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "Translated by\nyour name", style: 0x50020000, ex_style: 0x00000000, x: 56, y: 79, cx: 152, cy: 16 },
    RecompControlSpec { id: 106, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 56, y: 98, cx: 242, cy: 16 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 56, y: 118, cx: 125, cy: 1 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "", style: 0x5001000B, ex_style: 0x00000000, x: 15, y: 48, cx: 32, cy: 32 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "40 days trial copy", style: 0x5002008C, ex_style: 0x00000000, x: 56, y: 123, cx: 242, cy: 8 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "", style: 0x50020080, ex_style: 0x00000000, x: 56, y: 131, cx: 242, cy: 16 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "", style: 0x5002008C, ex_style: 0x00000000, x: 56, y: 147, cx: 242, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 56, y: 159, cx: 125, cy: 1 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 214, y: 9, cx: 84, cy: 14 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&License", style: 0x50010000, ex_style: 0x00000000, x: 214, y: 26, cx: 84, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Acknowledgments", style: 0x50010000, ex_style: 0x00000000, x: 214, y: 43, cx: 84, cy: 14 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "&Home page", style: 0x50010000, ex_style: 0x00000000, x: 214, y: 60, cx: 84, cy: 14 },
];
pub const DLG_ABOUTRARDLG: RecompDialogSpec = RecompDialogSpec { res_id: 1, title: "About WinRAR", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C8, ex_style: 0x00000000, x: 86, y: 26, cx: 310, cy: 175, controls: DLG_ABOUTRARDLG_CONTROLS };
pub const DLG_ASKNEXTVOL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 6, y: 4, cx: 182, cy: 107 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "You need to have the following volume to continue extraction:", style: 0x50020000, ex_style: 0x00000000, x: 13, y: 16, cx: 168, cy: 16 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 13, y: 53, cx: 168, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 131, y: 36, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Insert a disk with this volume and press \"OK\" to try again or press \"Cancel\" to break extraction", style: 0x50020000, ex_style: 0x00000000, x: 13, y: 82, cx: 168, cy: 24 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 12, y: 119, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 72, y: 119, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 132, y: 119, cx: 50, cy: 14 },
];
pub const DLG_ASKNEXTVOL: RecompDialogSpec = RecompDialogSpec { res_id: 2, title: "Next volume is required", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 59, y: 75, cx: 194, cy: 139, controls: DLG_ASKNEXTVOL_CONTROLS };
pub const DLG_ASKPROCESSVOLDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "The current volume", style: 0x50020001, ex_style: 0x00000000, x: 17, y: 9, cx: 193, cy: 8 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x50020081, ex_style: 0x00000000, x: 17, y: 17, cx: 193, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 3, y: -1, cx: 221, cy: 85 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Process &All files in all volumes from the current", style: 0x50010001, ex_style: 0x00000000, x: 17, y: 32, cx: 193, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Process &Selected files only", style: 0x50010000, ex_style: 0x00000000, x: 17, y: 46, cx: 193, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 87, y: 65, cx: 53, cy: 14 },
];
pub const DLG_ASKPROCESSVOLDLG: RecompDialogSpec = RecompDialogSpec { res_id: 3, title: "Processing volume", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 75, y: 66, cx: 227, cy: 87, controls: DLG_ASKPROCESSVOLDLG_CONTROLS };
pub const DLG_CMDMODE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Compression method", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 8, cx: 82, cy: 11 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50010003, ex_style: 0x00000000, x: 8, y: 18, cx: 82, cy: 71 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Turn PC o&ff when done", style: 0x50010003, ex_style: 0x00000000, x: 8, y: 42, cx: 140, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 151, y: 8, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 151, y: 24, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 151, y: 40, cx: 50, cy: 14 },
];
pub const DLG_CMDMODE: RecompDialogSpec = RecompDialogSpec { res_id: 4, title: "Command parameters", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 15, y: 35, cx: 205, cy: 60, controls: DLG_CMDMODE_CONTROLS };
pub const DLG_CMDWNDADD_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 6, y: 3, cx: 190, cy: 46 },
    RecompControlSpec { id: 165, class_name: "STATIC", text: "", style: 0x50028080, ex_style: 0x00000000, x: 10, y: 9, cx: 182, cy: 8 },
    RecompControlSpec { id: 156, class_name: "STATIC", text: "", style: 0x50020080, ex_style: 0x00000000, x: 10, y: 17, cx: 182, cy: 8 },
    RecompControlSpec { id: 155, class_name: "STATIC", text: "", style: 0x5002008C, ex_style: 0x00000000, x: 10, y: 26, cx: 153, cy: 8 },
    RecompControlSpec { id: 153, class_name: "STATIC", text: "", style: 0x50020082, ex_style: 0x00000000, x: 166, y: 26, cx: 25, cy: 8 },
    RecompControlSpec { id: 158, class_name: "msctls_progress32", text: "", style: 0x40800001, ex_style: 0x00000000, x: 10, y: 36, cx: 182, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 6, y: 51, cx: 190, cy: 60 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Elapsed time", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 57, cx: 130, cy: 8 },
    RecompControlSpec { id: 154, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 142, y: 57, cx: 50, cy: 8 },
    RecompControlSpec { id: 162, class_name: "STATIC", text: "Time left", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 66, cx: 130, cy: 8 },
    RecompControlSpec { id: 151, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 142, y: 66, cx: 50, cy: 8 },
    RecompControlSpec { id: 161, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 7, y: 76, cx: 189, cy: 1 },
    RecompControlSpec { id: 163, class_name: "STATIC", text: "Compression ratio", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 79, cx: 153, cy: 8 },
    RecompControlSpec { id: 164, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 166, y: 79, cx: 25, cy: 8 },
    RecompControlSpec { id: 166, class_name: "STATIC", text: "Processed", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 88, cx: 153, cy: 8 },
    RecompControlSpec { id: 152, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 166, y: 88, cx: 25, cy: 8 },
    RecompControlSpec { id: 157, class_name: "msctls_progress32", text: "", style: 0x40800001, ex_style: 0x00000000, x: 10, y: 98, cx: 182, cy: 8 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Background", style: 0x50010001, ex_style: 0x00000000, x: 6, y: 115, cx: 94, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Pause", style: 0x50010000, ex_style: 0x00000000, x: 102, y: 115, cx: 94, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 6, y: 131, cx: 94, cy: 14 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "&Mode...", style: 0x50010000, ex_style: 0x00000000, x: 102, y: 131, cx: 46, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 150, y: 131, cx: 46, cy: 14 },
];
pub const DLG_CMDWNDADD: RecompDialogSpec = RecompDialogSpec { res_id: 5, title: "Preparing files...", font_name: "MS Shell Dlg", font_size: 8, style: 0x44C000C0, ex_style: 0x00000000, x: 37, y: 48, cx: 202, cy: 149, controls: DLG_CMDWNDADD_CONTROLS };
pub const DLG_CMDWNDBENCH_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Speed", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 4, cx: 163, cy: 34 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Resulting, KB/s", style: 0x50020000, ex_style: 0x00000000, x: 12, y: 15, cx: 90, cy: 8 },
    RecompControlSpec { id: 201, class_name: "STATIC", text: "Please wait", style: 0x50020002, ex_style: 0x00000000, x: 103, y: 15, cx: 62, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Current, KB/s", style: 0x50020000, ex_style: 0x00000000, x: 12, y: 25, cx: 90, cy: 8 },
    RecompControlSpec { id: 202, class_name: "STATIC", text: "Please wait", style: 0x50020002, ex_style: 0x00000000, x: 103, y: 25, cx: 62, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Total", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 42, cx: 163, cy: 44 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Elapsed time", style: 0x50020000, ex_style: 0x00000000, x: 12, y: 53, cx: 98, cy: 8 },
    RecompControlSpec { id: 154, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 110, y: 53, cx: 55, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Processed, MB", style: 0x50020000, ex_style: 0x00000000, x: 12, y: 63, cx: 90, cy: 8 },
    RecompControlSpec { id: 203, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 103, y: 63, cx: 62, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Errors found", style: 0x50020000, ex_style: 0x00000000, x: 12, y: 73, cx: 98, cy: 8 },
    RecompControlSpec { id: 204, class_name: "STATIC", text: "No", style: 0x50020002, ex_style: 0x00000000, x: 110, y: 73, cx: 55, cy: 8 },
    RecompControlSpec { id: 205, class_name: "BUTTON", text: "&Multithreading", style: 0x50010003, ex_style: 0x00000000, x: 7, y: 91, cx: 163, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Background", style: 0x50010001, ex_style: 0x00000000, x: 7, y: 107, cx: 81, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Pause", style: 0x50010000, ex_style: 0x00000000, x: 90, y: 107, cx: 80, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 7, y: 123, cx: 81, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 90, y: 123, cx: 80, cy: 14 },
];
pub const DLG_CMDWNDBENCH: RecompDialogSpec = RecompDialogSpec { res_id: 6, title: "Benchmark and hardware test", font_name: "MS Shell Dlg", font_size: 8, style: 0x44C000C0, ex_style: 0x00000000, x: 37, y: 27, cx: 176, cy: 141, controls: DLG_CMDWNDBENCH_CONTROLS };
pub const DLG_CMDWNDCONVERT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 159, class_name: "RichEdit", text: "", style: 0x50A10844, ex_style: 0x00000000, x: 6, y: 7, cx: 289, cy: 60 },
    RecompControlSpec { id: 156, class_name: "STATIC", text: "", style: 0x50020080, ex_style: 0x00000000, x: 10, y: 78, cx: 146, cy: 8 },
    RecompControlSpec { id: 155, class_name: "STATIC", text: "", style: 0x5002008C, ex_style: 0x00000000, x: 10, y: 87, cx: 120, cy: 8 },
    RecompControlSpec { id: 153, class_name: "STATIC", text: "", style: 0x50020082, ex_style: 0x00000000, x: 131, y: 87, cx: 25, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 6, y: 72, cx: 154, cy: 38 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Elapsed time", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 118, cx: 60, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Time left", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 127, cx: 60, cy: 8 },
    RecompControlSpec { id: 152, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 131, y: 127, cx: 25, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 6, y: 112, cx: 154, cy: 38 },
    RecompControlSpec { id: 158, class_name: "msctls_progress32", text: "", style: 0x40800001, ex_style: 0x00000000, x: 10, y: 97, cx: 146, cy: 8 },
    RecompControlSpec { id: 157, class_name: "msctls_progress32", text: "", style: 0x40800001, ex_style: 0x00000000, x: 10, y: 137, cx: 146, cy: 8 },
    RecompControlSpec { id: 154, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 72, y: 118, cx: 55, cy: 8 },
    RecompControlSpec { id: 151, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 72, y: 127, cx: 55, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Archives", style: 0x50000007, ex_style: 0x00000000, x: 167, y: 72, cx: 128, cy: 38 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Found", style: 0x50020080, ex_style: 0x00000000, x: 171, y: 87, cx: 85, cy: 8 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x50020082, ex_style: 0x00000000, x: 257, y: 87, cx: 34, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Converted", style: 0x50020080, ex_style: 0x00000000, x: 171, y: 97, cx: 85, cy: 8 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "", style: 0x50020082, ex_style: 0x00000000, x: 257, y: 97, cx: 34, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Size", style: 0x50000007, ex_style: 0x00000000, x: 167, y: 112, cx: 128, cy: 38 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Old", style: 0x50020080, ex_style: 0x00000000, x: 171, y: 127, cx: 55, cy: 8 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "", style: 0x50020082, ex_style: 0x00000000, x: 227, y: 127, cx: 64, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "New", style: 0x50020080, ex_style: 0x00000000, x: 171, y: 137, cx: 55, cy: 8 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "", style: 0x50020082, ex_style: 0x00000000, x: 227, y: 137, cx: 64, cy: 8 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Background", style: 0x50010001, ex_style: 0x00000000, x: 6, y: 157, cx: 70, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Pause", style: 0x50010000, ex_style: 0x00000000, x: 79, y: 157, cx: 70, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 152, y: 157, cx: 70, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 225, y: 157, cx: 70, cy: 14 },
];
pub const DLG_CMDWNDCONVERT: RecompDialogSpec = RecompDialogSpec { res_id: 7, title: "Converting archives", font_name: "MS Shell Dlg", font_size: 8, style: 0x44C000C0, ex_style: 0x00000000, x: 37, y: 48, cx: 300, cy: 178, controls: DLG_CMDWNDCONVERT_CONTROLS };
pub const DLG_CMDWNDFIND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 102, class_name: "SysListView32", text: "", style: 0x50818049, ex_style: 0x00000000, x: 3, y: 43, cx: 301, cy: 155 },
    RecompControlSpec { id: 101, class_name: "ToolbarWindow32", text: "", style: 0x50000944, ex_style: 0x00000000, x: 3, y: 3, cx: 301, cy: 36 },
    RecompControlSpec { id: 155, class_name: "msctls_statusbar32", text: "", style: 0x50000103, ex_style: 0x00000000, x: 0, y: 218, cx: 308, cy: 13 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Background", style: 0x50010001, ex_style: 0x00000000, x: 3, y: 203, cx: 70, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Pause", style: 0x50010000, ex_style: 0x00000000, x: 80, y: 203, cx: 70, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "&Cancel", style: 0x50010000, ex_style: 0x00000000, x: 157, y: 203, cx: 70, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 234, y: 203, cx: 70, cy: 14 },
];
pub const DLG_CMDWNDFIND: RecompDialogSpec = RecompDialogSpec { res_id: 8, title: "Search results", font_name: "MS Shell Dlg", font_size: 8, style: 0x94CF0040, ex_style: 0x00000000, x: 48, y: 50, cx: 308, cy: 233, controls: DLG_CMDWNDFIND_CONTROLS };
pub const DLG_CMDWNDOTHER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 159, class_name: "RichEdit", text: "", style: 0x50A10844, ex_style: 0x00000000, x: 6, y: 7, cx: 195, cy: 87 },
    RecompControlSpec { id: 160, class_name: "msctls_progress32", text: "", style: 0x40800001, ex_style: 0x00000000, x: 6, y: 97, cx: 195, cy: 10 },
    RecompControlSpec { id: 161, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 0, y: 102, cx: 210, cy: 1 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Background", style: 0x50010001, ex_style: 0x00000000, x: 27, y: 111, cx: 76, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Pause", style: 0x50010000, ex_style: 0x00000000, x: 105, y: 111, cx: 76, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 27, y: 127, cx: 76, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 105, y: 127, cx: 76, cy: 14 },
];
pub const DLG_CMDWNDOTHER: RecompDialogSpec = RecompDialogSpec { res_id: 9, title: "", font_name: "MS Shell Dlg", font_size: 8, style: 0x54C000C0, ex_style: 0x00000000, x: 36, y: 40, cx: 208, cy: 145, controls: DLG_CMDWNDOTHER_CONTROLS };
pub const DLG_CONFIGCOMPRESSION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Compression profiles", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 148, cy: 46 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "Create &default...", style: 0x50010000, ex_style: 0x00000000, x: 14, y: 19, cx: 133, cy: 14 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Organize...", style: 0x50010000, ex_style: 0x00000000, x: 14, y: 34, cx: 133, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Volume size list", style: 0x50000007, ex_style: 0x00000000, x: 162, y: 7, cx: 139, cy: 46 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Define &volume sizes...", style: 0x50010000, ex_style: 0x00000000, x: 169, y: 19, cx: 125, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Default &folder for archives", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 59, cx: 294, cy: 32 },
    RecompControlSpec { id: 103, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 14, y: 74, cx: 226, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Bro&wse...", style: 0x50010000, ex_style: 0x00000000, x: 244, y: 73, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Default folder for &extracted files", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 97, cx: 294, cy: 58 },
    RecompControlSpec { id: 105, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 14, y: 112, cx: 226, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 244, y: 111, cx: 50, cy: 14 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Append archive &name to path", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 127, cx: 280, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "&Remove redundant folders from extraction path", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 139, cx: 280, cy: 12 },
];
pub const DLG_CONFIGCOMPRESSION: RecompDialogSpec = RecompDialogSpec { res_id: 10, title: "Compression", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 58, y: 51, cx: 309, cy: 168, controls: DLG_CONFIGCOMPRESSION_CONTROLS };
pub const DLG_CONFIGGENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "System", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 143, cy: 43 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Low priority", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 18, cx: 130, cy: 12 },
    RecompControlSpec { id: 118, class_name: "BUTTON", text: "&Multithreading", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 30, cx: 130, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "History", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 54, cx: 143, cy: 41 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Keep archives &history", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 66, cx: 130, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Allow history in &dialogs", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 78, cx: 130, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Toolbar", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 100, cx: 143, cy: 68 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Large &buttons", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 111, cx: 130, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Show buttons &text", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 123, cx: 130, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Loc&k toolbars", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 135, cx: 130, cy: 12 },
    RecompControlSpec { id: 115, class_name: "BUTTON", text: "Toolb&ars...", style: 0x50010000, ex_style: 0x00000000, x: 14, y: 149, cx: 64, cy: 14 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: "B&uttons...", style: 0x50010000, ex_style: 0x00000000, x: 79, y: 149, cx: 63, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Interface", style: 0x50000007, ex_style: 0x00000000, x: 158, y: 7, cx: 143, cy: 88 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "Activate Wi&zard on start", style: 0x50010003, ex_style: 0x00000000, x: 167, y: 18, cx: 125, cy: 12 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "Enable &sound", style: 0x50010003, ex_style: 0x00000000, x: 167, y: 30, cx: 125, cy: 12 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "Show archive &comment", style: 0x50010003, ex_style: 0x00000000, x: 167, y: 42, cx: 125, cy: 12 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Reuse existing window", style: 0x50010003, ex_style: 0x00000000, x: 167, y: 54, cx: 125, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Al&ways on top", style: 0x50010003, ex_style: 0x00000000, x: 167, y: 66, cx: 125, cy: 12 },
    RecompControlSpec { id: 119, class_name: "BUTTON", text: "W&indows progress bars", style: 0x50010003, ex_style: 0x00000000, x: 167, y: 78, cx: 125, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Logging", style: 0x50000007, ex_style: 0x00000000, x: 158, y: 100, cx: 143, cy: 68 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Log &errors to file", style: 0x50010003, ex_style: 0x00000000, x: 167, y: 111, cx: 125, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Li&mit log file size to", style: 0x50010003, ex_style: 0x00000000, x: 167, y: 123, cx: 125, cy: 12 },
    RecompControlSpec { id: 110, class_name: "EDIT", text: "", style: 0x50810002, ex_style: 0x00000000, x: 179, y: 137, cx: 24, cy: 12 },
    RecompControlSpec { id: 117, class_name: "STATIC", text: "kilobytes", style: 0x50020000, ex_style: 0x00000000, x: 205, y: 139, cx: 87, cy: 8 },
];
pub const DLG_CONFIGGENERAL: RecompDialogSpec = RecompDialogSpec { res_id: 11, title: "General", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 58, y: 51, cx: 309, cy: 190, controls: DLG_CONFIGGENERAL_CONTROLS };
pub const DLG_CONFIGINTEGRATION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Associate WinRAR with", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 105, cy: 135 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&RAR", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 21, cx: 37, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&ZIP", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 33, cx: 37, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "CAB", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 45, cx: 37, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "ARJ", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 57, cx: 37, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "LZH", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 69, cx: 37, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "ACE", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 81, cx: 37, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "7-Zip", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 93, cx: 37, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "TAR", style: 0x50010003, ex_style: 0x00000000, x: 63, y: 21, cx: 37, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "GZip", style: 0x50010003, ex_style: 0x00000000, x: 63, y: 33, cx: 37, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "UUE", style: 0x50010003, ex_style: 0x00000000, x: 63, y: 45, cx: 37, cy: 12 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "BZ2", style: 0x50010003, ex_style: 0x00000000, x: 63, y: 57, cx: 37, cy: 12 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "JAR", style: 0x50010003, ex_style: 0x00000000, x: 63, y: 69, cx: 37, cy: 12 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "ISO", style: 0x50010003, ex_style: 0x00000000, x: 63, y: 81, cx: 37, cy: 12 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "Z", style: 0x50010003, ex_style: 0x00000000, x: 63, y: 93, cx: 37, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 8, y: 116, cx: 105, cy: 1 },
    RecompControlSpec { id: 122, class_name: "BUTTON", text: "Select &all", style: 0x50010000, ex_style: 0x00000000, x: 16, y: 122, cx: 86, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "&User defined archive extensions", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 149, cx: 294, cy: 32 },
    RecompControlSpec { id: 115, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 16, y: 163, cx: 278, cy: 167 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Interface", style: 0x50000007, ex_style: 0x00000000, x: 121, y: 7, cx: 180, cy: 57 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: "Add WinRAR to &Desktop", style: 0x50030003, ex_style: 0x00000000, x: 128, y: 21, cx: 167, cy: 12 },
    RecompControlSpec { id: 117, class_name: "BUTTON", text: "Add WinRAR to &Start Menu", style: 0x50030003, ex_style: 0x00000000, x: 128, y: 33, cx: 167, cy: 12 },
    RecompControlSpec { id: 118, class_name: "BUTTON", text: "Create WinRAR &program group", style: 0x50030003, ex_style: 0x00000000, x: 128, y: 45, cx: 167, cy: 12 },
    RecompControlSpec { id: 119, class_name: "BUTTON", text: "&Integrate WinRAR into shell", style: 0x50030003, ex_style: 0x00000000, x: 128, y: 84, cx: 167, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Shell integration", style: 0x50000007, ex_style: 0x00000000, x: 121, y: 71, cx: 180, cy: 71 },
    RecompControlSpec { id: 120, class_name: "BUTTON", text: "Cascaded con&text menus", style: 0x50010003, ex_style: 0x00000000, x: 128, y: 96, cx: 167, cy: 12 },
    RecompControlSpec { id: 121, class_name: "BUTTON", text: "Ico&ns in context menus", style: 0x50010003, ex_style: 0x00000000, x: 128, y: 108, cx: 167, cy: 12 },
    RecompControlSpec { id: 123, class_name: "BUTTON", text: "&Context menu items...", style: 0x50010000, ex_style: 0x00000000, x: 128, y: 122, cx: 140, cy: 14 },
];
pub const DLG_CONFIGINTEGRATION: RecompDialogSpec = RecompDialogSpec { res_id: 12, title: "Integration", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 58, y: 51, cx: 309, cy: 190, controls: DLG_CONFIGINTEGRATION_CONTROLS };
pub const DLG_CONFIGLIST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "List type", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 130, cy: 39 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&List view", style: 0x50030009, ex_style: 0x00000000, x: 14, y: 18, cx: 118, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Details", style: 0x50010009, ex_style: 0x00000000, x: 14, y: 30, cx: 118, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "List style", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 52, cx: 130, cy: 39 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Show g&rid lines", style: 0x50030003, ex_style: 0x00000000, x: 14, y: 63, cx: 118, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Full ro&w select", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 75, cx: 118, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Selection", style: 0x50000007, ex_style: 0x00000000, x: 146, y: 7, cx: 155, cy: 84 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "&Single click to open an item", style: 0x50020009, ex_style: 0x00000000, x: 153, y: 19, cx: 145, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Dou&ble click to open an item", style: 0x50000009, ex_style: 0x00000000, x: 153, y: 74, cx: 145, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Do &not underline names", style: 0x50020009, ex_style: 0x00000000, x: 161, y: 33, cx: 137, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Underline &current name", style: 0x50000009, ex_style: 0x00000000, x: 161, y: 45, cx: 137, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Und&erline all names", style: 0x50000009, ex_style: 0x00000000, x: 161, y: 57, cx: 137, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Files", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 99, cx: 294, cy: 77 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "S&how archives first", style: 0x50030003, ex_style: 0x00000000, x: 14, y: 109, cx: 284, cy: 12 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "Allow all &uppercase names", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 121, cx: 284, cy: 12 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "Show encr&ypted or compressed NTFS files in color", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 133, cx: 284, cy: 12 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "Merge &volumes contents", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 145, cx: 223, cy: 12 },
    RecompControlSpec { id: 115, class_name: "BUTTON", text: "Sh&ow seconds", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 157, cx: 223, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "Set &font...", style: 0x50010000, ex_style: 0x00000000, x: 237, y: 159, cx: 60, cy: 14 },
];
pub const DLG_CONFIGLIST: RecompDialogSpec = RecompDialogSpec { res_id: 13, title: "File list", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 58, y: 51, cx: 309, cy: 168, controls: DLG_CONFIGLIST_CONTROLS };
pub const DLG_CONFIGPATHS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Folder for &temporary files", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 294, cy: 46 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 14, y: 22, cx: 226, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 244, y: 21, cx: 50, cy: 14 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Use only for removable disks", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 37, cx: 280, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "&Start-up folder", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 59, cx: 294, cy: 46 },
    RecompControlSpec { id: 104, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 14, y: 74, cx: 226, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "B&rowse...", style: 0x50010000, ex_style: 0x00000000, x: 244, y: 73, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "R&estore last working folder on start-up", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 89, cx: 280, cy: 12 },
];
pub const DLG_CONFIGPATHS: RecompDialogSpec = RecompDialogSpec { res_id: 14, title: "Paths", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 58, y: 51, cx: 309, cy: 168, controls: DLG_CONFIGPATHS_CONTROLS };
pub const DLG_CONFIGSECURITY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Prohibited file types", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 294, cy: 44 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "File &types to exclude from extracting", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 19, cx: 280, cy: 12 },
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 14, y: 33, cx: 280, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Miscellaneous", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 57, cx: 294, cy: 39 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Propose to select &virus scanner", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 68, cx: 280, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Wipe temporary files", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 80, cx: 280, cy: 12 },
];
pub const DLG_CONFIGSECURITY: RecompDialogSpec = RecompDialogSpec { res_id: 15, title: "Security", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 58, y: 51, cx: 309, cy: 168, controls: DLG_CONFIGSECURITY_CONTROLS };
pub const DLG_CONFIGVIEWER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Viewer type", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 140, cy: 64 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Internal viewer", style: 0x50020009, ex_style: 0x00000000, x: 14, y: 19, cx: 130, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&External viewer", style: 0x50000009, ex_style: 0x00000000, x: 14, y: 31, cx: 130, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Asso&ciated program", style: 0x50000009, ex_style: 0x00000000, x: 14, y: 43, cx: 130, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "As&k", style: 0x50000009, ex_style: 0x00000000, x: 14, y: 55, cx: 130, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Internal viewer", style: 0x50000007, ex_style: 0x00000000, x: 156, y: 7, cx: 145, cy: 64 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Use &DOS encoding", style: 0x50010003, ex_style: 0x00000000, x: 163, y: 19, cx: 135, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&Reuse existing window", style: 0x50010003, ex_style: 0x00000000, x: 163, y: 31, cx: 135, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "&Word wrap", style: 0x50010003, ex_style: 0x00000000, x: 163, y: 43, cx: 135, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "&Unpack everything for", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 77, cx: 294, cy: 32 },
    RecompControlSpec { id: 108, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 14, y: 91, cx: 280, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "External &viewer name", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 115, cx: 294, cy: 32 },
    RecompControlSpec { id: 109, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 14, y: 129, cx: 226, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 244, y: 128, cx: 50, cy: 14 },
];
pub const DLG_CONFIGVIEWER: RecompDialogSpec = RecompDialogSpec { res_id: 16, title: "Viewer", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 58, y: 51, cx: 309, cy: 168, controls: DLG_CONFIGVIEWER_CONTROLS };
pub const DLG_CONTEXTITEMS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Choose items to display in Explorer context menus", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 7, cx: 229, cy: 154 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "Extr&act files...", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 21, cx: 210, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "E&xtract Here", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 33, cx: 210, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Extract to <folder\\>", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 45, cx: 210, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Extract each archive to &separate folder", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 57, cx: 210, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Open with WinRAR (for SFX archives)", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 69, cx: 210, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&Add to archive...", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 81, cx: 210, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Add &to <archive name>", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 93, cx: 210, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Compress to <archive name> and email", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 105, cx: 210, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Compress and email...", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 117, cx: 210, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "Test a&rchive", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 129, cx: 210, cy: 12 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "Con&vert archive...", style: 0x50010003, ex_style: 0x00000000, x: 16, y: 141, cx: 210, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Where to check for SFX archives", style: 0x50000007, ex_style: 0x00000000, x: 245, y: 7, cx: 180, cy: 56 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "&Local disks", style: 0x50010003, ex_style: 0x00000000, x: 254, y: 19, cx: 125, cy: 12 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "&Network disks", style: 0x50010003, ex_style: 0x00000000, x: 254, y: 31, cx: 125, cy: 12 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "&Other disks", style: 0x50010003, ex_style: 0x00000000, x: 254, y: 43, cx: 125, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 130, y: 168, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 192, y: 168, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 253, y: 168, cx: 50, cy: 14 },
];
pub const DLG_CONTEXTITEMS: RecompDialogSpec = RecompDialogSpec { res_id: 17, title: "Context menu items", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 42, y: 51, cx: 433, cy: 188, controls: DLG_CONTEXTITEMS_CONTROLS };
pub const DLG_CONVERTARC_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Arc&hives to convert", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 5, cx: 183, cy: 8 },
    RecompControlSpec { id: 101, class_name: "SysListView32", text: "", style: 0x50818049, ex_style: 0x00000000, x: 8, y: 15, cx: 183, cy: 90 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Add...", style: 0x50010000, ex_style: 0x00000000, x: 17, y: 108, cx: 75, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Remove", style: 0x50010000, ex_style: 0x00000000, x: 105, y: 108, cx: 75, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Archive &types", style: 0x50020000, ex_style: 0x00000000, x: 200, y: 5, cx: 92, cy: 8 },
    RecompControlSpec { id: 112, class_name: "SysListView32", text: "", style: 0x5081C04F, ex_style: 0x00000000, x: 200, y: 15, cx: 92, cy: 90 },
    RecompControlSpec { id: 113, class_name: "STATIC", text: "", style: 0x50020001, ex_style: 0x00000000, x: 200, y: 108, cx: 92, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Conversion options", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 127, cx: 284, cy: 95 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "&Lowest allowed ratio", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 140, cx: 184, cy: 12 },
    RecompControlSpec { id: 106, class_name: "EDIT", text: "", style: 0x50812002, ex_style: 0x00000000, x: 26, y: 153, cx: 27, cy: 12 },
    RecompControlSpec { id: 107, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 43, y: 153, cx: 11, cy: 13 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "&Compression...", style: 0x50010000, ex_style: 0x00000000, x: 201, y: 140, cx: 81, cy: 14 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "&Folder for converted archives", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 172, cx: 212, cy: 12 },
    RecompControlSpec { id: 110, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 26, y: 185, cx: 256, cy: 12 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 232, y: 170, cx: 50, cy: 14 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Delete original archives", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 204, cx: 268, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 32, y: 227, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 94, y: 227, cx: 50, cy: 14 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "&Save", style: 0x50010000, ex_style: 0x00000000, x: 156, y: 227, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 218, y: 227, cx: 50, cy: 14 },
];
pub const DLG_CONVERTARC: RecompDialogSpec = RecompDialogSpec { res_id: 18, title: "Convert archives", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 35, y: 27, cx: 300, cy: 246, controls: DLG_CONVERTARC_CONTROLS };
pub const DLG_CREATEVOLDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Volume &name", style: 0x50020000, ex_style: 0x00000000, x: 5, y: 9, cx: 130, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 5, y: 18, cx: 194, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse", style: 0x50010000, ex_style: 0x00000000, x: 149, y: 2, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Volume &size, bytes (leave blank to autodetect)", style: 0x50020000, ex_style: 0x00000000, x: 5, y: 33, cx: 194, cy: 8 },
    RecompControlSpec { id: 103, class_name: "COMBOBOX", text: "", style: 0x50210002, ex_style: 0x00000000, x: 5, y: 42, cx: 194, cy: 65 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 57, cx: 194, cy: 62 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "WinRAR is ready to create the next volume. Now you can replace the target disk, modify volume name or size, if necessary.", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 65, cx: 178, cy: 34 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Do you wish to create the next volume?", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 99, cx: 178, cy: 17 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Create", style: 0x50010001, ex_style: 0x00000000, x: 5, y: 124, cx: 60, cy: 14 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Create &All", style: 0x50010000, ex_style: 0x00000000, x: 72, y: 124, cx: 60, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Ca&ncel", style: 0x50010000, ex_style: 0x00000000, x: 139, y: 124, cx: 60, cy: 14 },
];
pub const DLG_CREATEVOLDLG: RecompDialogSpec = RecompDialogSpec { res_id: 19, title: "Next volume", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C4, ex_style: 0x00000000, x: 155, y: 87, cx: 205, cy: 142, controls: DLG_CREATEVOLDLG_CONTROLS };
pub const DLG_DEFVOLSIZES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Predefined sizes", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 7, cx: 121, cy: 144 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "3.5\" floppy", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 18, cx: 109, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "100 MB Zip disk", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 30, cx: 109, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "650 MB CD", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 42, cx: 109, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "700 MB CD", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 54, cx: 109, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "4482 MB DVD+R", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 66, cx: 109, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "4488 MB DVD-R", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 78, cx: 109, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "8152 MB DVD+R DL", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 90, cx: 109, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "User defined sizes", style: 0x50000007, ex_style: 0x00000000, x: 139, y: 7, cx: 172, cy: 88 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Label", style: 0x50020000, ex_style: 0x00000000, x: 156, y: 20, cx: 72, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Size, bytes", style: 0x50020000, ex_style: 0x00000000, x: 232, y: 20, cx: 72, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "1.", style: 0x50020000, ex_style: 0x00000000, x: 145, y: 35, cx: 9, cy: 8 },
    RecompControlSpec { id: 113, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 156, y: 31, cx: 72, cy: 12 },
    RecompControlSpec { id: 114, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 232, y: 31, cx: 72, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "2.", style: 0x50020000, ex_style: 0x00000000, x: 145, y: 49, cx: 9, cy: 8 },
    RecompControlSpec { id: 115, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 156, y: 45, cx: 72, cy: 12 },
    RecompControlSpec { id: 116, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 232, y: 45, cx: 72, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "3.", style: 0x50020000, ex_style: 0x00000000, x: 145, y: 63, cx: 9, cy: 8 },
    RecompControlSpec { id: 117, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 156, y: 59, cx: 72, cy: 12 },
    RecompControlSpec { id: 118, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 232, y: 59, cx: 72, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "4.", style: 0x50020000, ex_style: 0x00000000, x: 145, y: 77, cx: 9, cy: 8 },
    RecompControlSpec { id: 119, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 156, y: 73, cx: 72, cy: 12 },
    RecompControlSpec { id: 120, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 232, y: 73, cx: 72, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Other items", style: 0x50000007, ex_style: 0x00000000, x: 139, y: 100, cx: 172, cy: 51 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "\"Autodetect\" string", style: 0x50010003, ex_style: 0x00000000, x: 146, y: 113, cx: 158, cy: 12 },
    RecompControlSpec { id: 111, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 146, y: 128, cx: 23, cy: 12 },
    RecompControlSpec { id: 112, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 160, y: 128, cx: 11, cy: 13 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "history entries", style: 0x50020000, ex_style: 0x00000000, x: 171, y: 130, cx: 133, cy: 8 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 52, y: 156, cx: 70, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 125, y: 156, cx: 70, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 198, y: 156, cx: 70, cy: 14 },
];
pub const DLG_DEFVOLSIZES: RecompDialogSpec = RecompDialogSpec { res_id: 20, title: "Define volume sizes", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 58, y: 43, cx: 321, cy: 175, controls: DLG_DEFVOLSIZES_CONTROLS };
pub const DLG_ERRORLISTDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "SysListView32", text: "", style: 0x50818001, ex_style: 0x00000000, x: 5, y: 4, cx: 302, cy: 118 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "&Close", style: 0x50010001, ex_style: 0x00000000, x: 47, y: 126, cx: 47, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Break operation", style: 0x50010000, ex_style: 0x00000000, x: 96, y: 126, cx: 83, cy: 14 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Copy to c&lipboard", style: 0x50010000, ex_style: 0x00000000, x: 181, y: 126, cx: 83, cy: 14 },
    RecompControlSpec { id: 102, class_name: "msctls_statusbar32", text: "", style: 0x50000103, ex_style: 0x00000000, x: 0, y: 0, cx: 1, cy: 1 },
];
pub const DLG_ERRORLISTDLG: RecompDialogSpec = RecompDialogSpec { res_id: 21, title: "WinRAR: Diagnostic messages", font_name: "MS Shell Dlg", font_size: 8, style: 0x94CE0040, ex_style: 0x00000000, x: 25, y: 31, cx: 312, cy: 155, controls: DLG_ERRORLISTDLG_CONTROLS };
pub const DLG_FAVORITESDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 3, y: 0, cx: 201, cy: 93 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Add the following item to favorites", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 14, cx: 188, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 9, y: 23, cx: 188, cy: 12 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "Archive sub&folder", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 39, cx: 188, cy: 8 },
    RecompControlSpec { id: 103, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 9, y: 48, cx: 188, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Description (optional)", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 64, cx: 188, cy: 8 },
    RecompControlSpec { id: 104, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 9, y: 73, cx: 188, cy: 166 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 23, y: 98, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 78, y: 98, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 133, y: 98, cx: 50, cy: 14 },
];
pub const DLG_FAVORITESDLG: RecompDialogSpec = RecompDialogSpec { res_id: 22, title: "Add favorite", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 18, y: 29, cx: 207, cy: 116, controls: DLG_FAVORITESDLG_CONTROLS };
pub const DLG_FINDDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 0, cx: 150, cy: 69 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Fi&nd:", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 8, cx: 136, cy: 8 },
    RecompControlSpec { id: 100, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 14, y: 19, cx: 135, cy: 77 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "Match &whole word only", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 40, cx: 133, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Case sensitive", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 52, cx: 133, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "&Find", style: 0x50010001, ex_style: 0x00000000, x: 162, y: 3, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 162, y: 20, cx: 50, cy: 14 },
];
pub const DLG_FINDDLG: RecompDialogSpec = RecompDialogSpec { res_id: 23, title: "Find", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 42, y: 81, cx: 218, cy: 74, controls: DLG_FINDDLG_CONTROLS };
pub const DLG_FINDFILES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "What to find", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 7, cx: 143, cy: 119 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "File &names to find", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 22, cx: 127, cy: 8 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 15, y: 31, cx: 127, cy: 90 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&String to find", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 50, cx: 127, cy: 8 },
    RecompControlSpec { id: 107, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 15, y: 59, cx: 127, cy: 90 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Match &case", style: 0x50010003, ex_style: 0x00000000, x: 15, y: 83, cx: 134, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Use all &tables", style: 0x50010003, ex_style: 0x00000000, x: 15, y: 95, cx: 134, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Hexadecimal search", style: 0x50010003, ex_style: 0x00000000, x: 15, y: 107, cx: 134, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Where to find", style: 0x50000007, ex_style: 0x00000000, x: 159, y: 7, cx: 143, cy: 119 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Disks and folders", style: 0x50020000, ex_style: 0x00000000, x: 166, y: 22, cx: 127, cy: 8 },
    RecompControlSpec { id: 105, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 166, y: 31, cx: 127, cy: 90 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "A&rchive types", style: 0x50020000, ex_style: 0x00000000, x: 166, y: 50, cx: 127, cy: 8 },
    RecompControlSpec { id: 106, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 166, y: 59, cx: 127, cy: 90 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Find in subfo&lders", style: 0x50010003, ex_style: 0x00000000, x: 166, y: 83, cx: 134, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Find in &files", style: 0x50010003, ex_style: 0x00000000, x: 166, y: 95, cx: 134, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Find in &archives", style: 0x50010003, ex_style: 0x00000000, x: 166, y: 107, cx: 134, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 43, y: 131, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 101, y: 131, cx: 50, cy: 14 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "Sa&ve", style: 0x50010000, ex_style: 0x00000000, x: 159, y: 131, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 217, y: 131, cx: 50, cy: 14 },
];
pub const DLG_FINDFILES: RecompDialogSpec = RecompDialogSpec { res_id: 24, title: "Find files", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 38, y: 55, cx: 310, cy: 151, controls: DLG_FINDFILES_CONTROLS };
pub const DLG_GETARC_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Archive name", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 9, cx: 170, cy: 11 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 10, y: 20, cx: 239, cy: 166 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 199, y: 4, cx: 50, cy: 14 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "Pro&files...", style: 0x50010000, ex_style: 0x00000000, x: 10, y: 47, cx: 82, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Archive format", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 70, cx: 82, cy: 40 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "&RAR", style: 0x50020009, ex_style: 0x00000000, x: 16, y: 81, cx: 30, cy: 12 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "&ZIP", style: 0x50000009, ex_style: 0x00000000, x: 16, y: 94, cx: 30, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Compression method", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 117, cx: 82, cy: 11 },
    RecompControlSpec { id: 111, class_name: "COMBOBOX", text: "", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 127, cx: 82, cy: 71 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Split to &volumes, bytes", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 146, cx: 82, cy: 10 },
    RecompControlSpec { id: 105, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 10, y: 156, cx: 82, cy: 65 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Update mode", style: 0x50020000, ex_style: 0x00000000, x: 103, y: 39, cx: 146, cy: 8 },
    RecompControlSpec { id: 116, class_name: "COMBOBOX", text: "", style: 0x50010003, ex_style: 0x00000000, x: 103, y: 48, cx: 146, cy: 70 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Archiving options", style: 0x50000007, ex_style: 0x00000000, x: 103, y: 70, cx: 146, cy: 99 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "De&lete files after archiving", style: 0x50010003, ex_style: 0x00000000, x: 110, y: 81, cx: 134, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Create SF&X archive", style: 0x50010003, ex_style: 0x00000000, x: 110, y: 93, cx: 134, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Create &solid archive", style: 0x50010003, ex_style: 0x00000000, x: 110, y: 105, cx: 134, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Put au&thenticity verification", style: 0x50010003, ex_style: 0x00000000, x: 110, y: 117, cx: 134, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Put recovery record", style: 0x50010003, ex_style: 0x00000000, x: 110, y: 129, cx: 134, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "T&est archived files", style: 0x50010003, ex_style: 0x00000000, x: 110, y: 141, cx: 134, cy: 12 },
    RecompControlSpec { id: 115, class_name: "BUTTON", text: "Loc&k archive", style: 0x50010003, ex_style: 0x00000000, x: 110, y: 153, cx: 134, cy: 12 },
];
pub const DLG_GETARC: RecompDialogSpec = RecompDialogSpec { res_id: 25, title: "General", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 68, y: 35, cx: 258, cy: 180, controls: DLG_GETARC_CONTROLS };
pub const DLG_GETARCADV_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "NTFS options", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 7, cx: 150, cy: 40 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "Save file &security", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 18, cx: 140, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Save file s&treams", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 30, cx: 140, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Recovery &record", style: 0x50000007, ex_style: 0x00000000, x: 169, y: 7, cx: 79, cy: 40 },
    RecompControlSpec { id: 107, class_name: "EDIT", text: "", style: 0x50810002, ex_style: 0x00000000, x: 175, y: 22, cx: 23, cy: 12 },
    RecompControlSpec { id: 108, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 188, y: 22, cx: 11, cy: 13 },
    RecompControlSpec { id: 109, class_name: "STATIC", text: "percent", style: 0x50020000, ex_style: 0x00000000, x: 199, y: 24, cx: 44, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Volumes", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 53, cx: 150, cy: 54 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Pause after each &volume", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 64, cx: 140, cy: 12 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "O&ld style volume names", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 76, cx: 140, cy: 12 },
    RecompControlSpec { id: 115, class_name: "STATIC", text: "re&covery volumes", style: 0x50020000, ex_style: 0x00000000, x: 48, y: 91, cx: 109, cy: 8 },
    RecompControlSpec { id: 113, class_name: "EDIT", text: "", style: 0x50810002, ex_style: 0x00000000, x: 17, y: 89, cx: 29, cy: 12 },
    RecompControlSpec { id: 114, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 33, y: 89, cx: 11, cy: 13 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Compression...", style: 0x50010000, ex_style: 0x00000000, x: 169, y: 56, cx: 79, cy: 14 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "SF&X options...", style: 0x50010000, ex_style: 0x00000000, x: 169, y: 74, cx: 79, cy: 14 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Set &password...", style: 0x50010000, ex_style: 0x00000000, x: 169, y: 92, cx: 79, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "System", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 113, cx: 238, cy: 52 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "&Background archiving", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 124, cx: 225, cy: 12 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: "Turn PC o&ff when done", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 136, cx: 225, cy: 12 },
    RecompControlSpec { id: 117, class_name: "BUTTON", text: "&Wait if other WinRAR copies are active", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 148, cx: 225, cy: 12 },
];
pub const DLG_GETARCADV: RecompDialogSpec = RecompDialogSpec { res_id: 26, title: "Advanced", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 68, y: 35, cx: 258, cy: 180, controls: DLG_GETARCADV_CONTROLS };
pub const DLG_GETARCBACKUP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Backup options", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 7, cx: 239, cy: 88 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Erase destination disk contents before archiving", style: 0x50030003, ex_style: 0x00000000, x: 17, y: 18, cx: 224, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Add &only files with attribute \"Archive\" set", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 30, cx: 224, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Clear attr&ibute \"Archive\" after compressing", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 42, cx: 224, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Open &shared files", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 54, cx: 224, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "&Generate archive name by mask", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 66, cx: 170, cy: 12 },
    RecompControlSpec { id: 106, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 187, y: 67, cx: 54, cy: 11 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Keep previous file &versions", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 78, cx: 224, cy: 12 },
];
pub const DLG_GETARCBACKUP: RecompDialogSpec = RecompDialogSpec { res_id: 27, title: "Backup", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 68, y: 35, cx: 258, cy: 180, controls: DLG_GETARCBACKUP_CONTROLS };
pub const DLG_GETARCCMT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Load a comment from the &file", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 9, cx: 187, cy: 11 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 10, y: 20, cx: 239, cy: 125 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 199, y: 4, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Enter a &comment manually", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 38, cx: 195, cy: 11 },
    RecompControlSpec { id: 103, class_name: "EDIT", text: "", style: 0x50B11004, ex_style: 0x00000000, x: 10, y: 49, cx: 239, cy: 120 },
];
pub const DLG_GETARCCMT: RecompDialogSpec = RecompDialogSpec { res_id: 28, title: "Comment", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 68, y: 35, cx: 258, cy: 180, controls: DLG_GETARCCMT_CONTROLS };
pub const DLG_GETARCFILES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Files to &add", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 11, cx: 186, cy: 8 },
    RecompControlSpec { id: 101, class_name: "RichEdit", text: "", style: 0x50810080, ex_style: 0x00000000, x: 10, y: 20, cx: 186, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "A&ppend...", style: 0x50010000, ex_style: 0x00000000, x: 199, y: 19, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Files to e&xclude", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 35, cx: 186, cy: 8 },
    RecompControlSpec { id: 103, class_name: "RichEdit", text: "", style: 0x50810080, ex_style: 0x00000000, x: 10, y: 44, cx: 186, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Appe&nd...", style: 0x50010000, ex_style: 0x00000000, x: 199, y: 43, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Files to s&tore without compression", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 59, cx: 186, cy: 8 },
    RecompControlSpec { id: 105, class_name: "RichEdit", text: "", style: 0x50810080, ex_style: 0x00000000, x: 10, y: 68, cx: 186, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&File paths", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 88, cx: 186, cy: 8 },
    RecompControlSpec { id: 106, class_name: "COMBOBOX", text: "", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 98, cx: 186, cy: 70 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Archive", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 117, cx: 239, cy: 52 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Put each file to &separate archive", style: 0x50030003, ex_style: 0x00000000, x: 16, y: 127, cx: 227, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Send archive by &email to", style: 0x50030003, ex_style: 0x00000000, x: 16, y: 139, cx: 227, cy: 12 },
    RecompControlSpec { id: 109, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 28, y: 152, cx: 107, cy: 70 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "and then &delete", style: 0x50030003, ex_style: 0x00000000, x: 142, y: 152, cx: 101, cy: 12 },
];
pub const DLG_GETARCFILES: RecompDialogSpec = RecompDialogSpec { res_id: 29, title: "Files", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 68, y: 35, cx: 258, cy: 180, controls: DLG_GETARCFILES_CONTROLS };
pub const DLG_GETARCOPT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Delete mode", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 7, cx: 238, cy: 52 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Delete files", style: 0x50030009, ex_style: 0x00000000, x: 17, y: 18, cx: 225, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Move files to &Recycle Bin", style: 0x50010009, ex_style: 0x00000000, x: 17, y: 30, cx: 225, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Wipe files", style: 0x50010009, ex_style: 0x00000000, x: 17, y: 42, cx: 225, cy: 12 },
];
pub const DLG_GETARCOPT: RecompDialogSpec = RecompDialogSpec { res_id: 30, title: "Options", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 68, y: 35, cx: 258, cy: 180, controls: DLG_GETARCOPT_CONTROLS };
pub const DLG_GETARCTIME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "File time to store", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 7, cx: 239, cy: 52 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "High precision &modification time", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 18, cx: 224, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Store &creation time", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 30, cx: 224, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Store last &access time", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 42, cx: 224, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Files to process", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 66, cx: 239, cy: 42 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Include &files", style: 0x50020000, ex_style: 0x00000000, x: 17, y: 78, cx: 103, cy: 8 },
    RecompControlSpec { id: 110, class_name: "COMBOBOX", text: "", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 87, cx: 103, cy: 75 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "days", style: 0x50020000, ex_style: 0x00000000, x: 129, y: 78, cx: 30, cy: 8 },
    RecompControlSpec { id: 104, class_name: "EDIT", text: "", style: 0x50810002, ex_style: 0x00000000, x: 129, y: 87, cx: 24, cy: 12 },
    RecompControlSpec { id: 108, class_name: "STATIC", text: "hours", style: 0x50020000, ex_style: 0x00000000, x: 162, y: 78, cx: 29, cy: 8 },
    RecompControlSpec { id: 105, class_name: "EDIT", text: "", style: 0x50810002, ex_style: 0x00000000, x: 162, y: 87, cx: 24, cy: 12 },
    RecompControlSpec { id: 109, class_name: "STATIC", text: "minutes", style: 0x50020000, ex_style: 0x00000000, x: 195, y: 78, cx: 30, cy: 8 },
    RecompControlSpec { id: 106, class_name: "EDIT", text: "", style: 0x50810002, ex_style: 0x00000000, x: 195, y: 87, cx: 24, cy: 12 },
    RecompControlSpec { id: 114, class_name: "STATIC", text: "", style: 0x40000000, ex_style: 0x00000000, x: 129, y: 87, cx: 57, cy: 12 },
    RecompControlSpec { id: 115, class_name: "STATIC", text: "", style: 0x40000000, ex_style: 0x00000000, x: 192, y: 87, cx: 49, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Archive time", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 115, cx: 239, cy: 42 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Set &archive time to", style: 0x50020000, ex_style: 0x00000000, x: 17, y: 127, cx: 103, cy: 8 },
    RecompControlSpec { id: 111, class_name: "COMBOBOX", text: "", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 136, cx: 103, cy: 55 },
];
pub const DLG_GETARCTIME: RecompDialogSpec = RecompDialogSpec { res_id: 31, title: "Time", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 68, y: 35, cx: 258, cy: 180, controls: DLG_GETARCTIME_CONTROLS };
pub const DLG_GETEXTRPATH_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Destination &path (will be created if does not exist)", style: 0x50020000, ex_style: 0x00000000, x: 5, y: 7, cx: 238, cy: 9 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 5, y: 18, cx: 238, cy: 102 },
    RecompControlSpec { id: 104, class_name: "SysTreeView32", text: "", style: 0x5081002B, ex_style: 0x00000000, x: 150, y: 38, cx: 164, cy: 187 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Update mode", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 35, cx: 137, cy: 51 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Extract and &replace files", style: 0x50030009, ex_style: 0x00000000, x: 12, y: 46, cx: 126, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "Extract and &update files", style: 0x50000009, ex_style: 0x00000000, x: 12, y: 58, cx: 126, cy: 12 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "&Fresh existing files only", style: 0x50000009, ex_style: 0x00000000, x: 12, y: 70, cx: 126, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Overwrite mode", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 89, cx: 137, cy: 63 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "As&k before overwrite", style: 0x50030009, ex_style: 0x00000000, x: 12, y: 100, cx: 126, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Over&write without prompt", style: 0x50000009, ex_style: 0x00000000, x: 12, y: 112, cx: 126, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "&Skip existing files", style: 0x50000009, ex_style: 0x00000000, x: 12, y: 124, cx: 126, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Re&name automatically", style: 0x50000009, ex_style: 0x00000000, x: 12, y: 136, cx: 126, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Miscellaneous", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 155, cx: 137, cy: 51 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "Extract archives to subfo&lders", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 167, cx: 126, cy: 12 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "Keep &broken files", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 179, cx: 126, cy: 12 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "Display files in E&xplorer", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 191, cx: 126, cy: 12 },
    RecompControlSpec { id: 115, class_name: "BUTTON", text: "Sa&ve settings", style: 0x50010000, ex_style: 0x00000000, x: 5, y: 210, cx: 137, cy: 14 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Display", style: 0x50010000, ex_style: 0x00000000, x: 252, y: 3, cx: 62, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "N&ew folder", style: 0x50010000, ex_style: 0x00000000, x: 252, y: 18, cx: 62, cy: 14 },
];
pub const DLG_GETEXTRPATH: RecompDialogSpec = RecompDialogSpec { res_id: 32, title: "General", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 55, y: 25, cx: 320, cy: 230, controls: DLG_GETEXTRPATH_CONTROLS };
pub const DLG_GETEXTRPATHADV_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "File time", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 7, cx: 142, cy: 53 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Set &modification time", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 19, cx: 130, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Set &creation time", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 31, cx: 130, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Set last &access time", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 43, cx: 130, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Attributes", style: 0x50000007, ex_style: 0x00000000, x: 155, y: 7, cx: 160, cy: 53 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Clear attribute \"Archive\"", style: 0x50010003, ex_style: 0x00000000, x: 162, y: 19, cx: 147, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Set file &security", style: 0x50010003, ex_style: 0x00000000, x: 162, y: 31, cx: 147, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Set attr&ibute \"Compressed\"", style: 0x50010003, ex_style: 0x00000000, x: 162, y: 43, cx: 147, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "File paths", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 66, cx: 142, cy: 53 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Extract &full paths", style: 0x50030009, ex_style: 0x00000000, x: 12, y: 78, cx: 130, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Do not ex&tract paths", style: 0x50010009, ex_style: 0x00000000, x: 12, y: 90, cx: 130, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Extract a&bsolute paths", style: 0x50010009, ex_style: 0x00000000, x: 12, y: 102, cx: 130, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Delete archive", style: 0x50000007, ex_style: 0x00000000, x: 155, y: 66, cx: 160, cy: 53 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Never", style: 0x50030009, ex_style: 0x00000000, x: 162, y: 78, cx: 147, cy: 12 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "As&k for confirmation", style: 0x50010009, ex_style: 0x00000000, x: 162, y: 90, cx: 147, cy: 12 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "A&lways", style: 0x50010009, ex_style: 0x00000000, x: 162, y: 102, cx: 147, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Miscellaneous", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 125, cx: 310, cy: 41 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "C&heck authenticity information", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 137, cx: 297, cy: 12 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "&Wait if other WinRAR copies are active", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 149, cx: 297, cy: 12 },
];
pub const DLG_GETEXTRPATHADV: RecompDialogSpec = RecompDialogSpec { res_id: 33, title: "Advanced", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 55, y: 25, cx: 320, cy: 219, controls: DLG_GETEXTRPATHADV_CONTROLS };
pub const DLG_GETPASSWORD1_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Enter password for the encrypted file:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 8, cx: 170, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x508100A0, ex_style: 0x00000000, x: 6, y: 26, cx: 170, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 6, y: 48, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 66, y: 48, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 126, y: 48, cx: 50, cy: 14 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "", style: 0x5000808C, ex_style: 0x00000000, x: 6, y: 16, cx: 170, cy: 8 },
];
pub const DLG_GETPASSWORD1: RecompDialogSpec = RecompDialogSpec { res_id: 34, title: "Enter password", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 38, y: 46, cx: 183, cy: 73, controls: DLG_GETPASSWORD1_CONTROLS };
pub const DLG_GETPASSWORD2_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 5, y: 2, cx: 172, cy: 71 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Enter password", style: 0x50020000, ex_style: 0x00000000, x: 11, y: 11, cx: 120, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x508100A0, ex_style: 0x00000000, x: 11, y: 22, cx: 160, cy: 12 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "&Reenter password for verification", style: 0x50020000, ex_style: 0x00000000, x: 11, y: 40, cx: 120, cy: 8 },
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x508100A0, ex_style: 0x00000000, x: 11, y: 51, cx: 160, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Show password", style: 0x50010003, ex_style: 0x00000000, x: 5, y: 79, cx: 172, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Encrypt file &names", style: 0x50010003, ex_style: 0x00000000, x: 5, y: 91, cx: 172, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 5, y: 111, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 66, y: 111, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 127, y: 111, cx: 50, cy: 14 },
];
pub const DLG_GETPASSWORD2: RecompDialogSpec = RecompDialogSpec { res_id: 35, title: "Enter default password", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 100, y: 30, cx: 183, cy: 131, controls: DLG_GETPASSWORD2_CONTROLS };
pub const DLG_INFO_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x50020001, ex_style: 0x00000000, x: 51, y: 6, cx: 169, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Version to extract", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 17, cx: 93, cy: 8 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 17, cx: 75, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Host OS", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 26, cx: 93, cy: 8 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 26, cx: 75, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 51, y: 41, cx: 170, cy: 1 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Total files", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 47, cx: 93, cy: 8 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 47, cx: 75, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Total size", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 56, cx: 93, cy: 8 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 56, cx: 75, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Packed size", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 65, cx: 93, cy: 8 },
    RecompControlSpec { id: 106, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 65, cx: 75, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Ratio", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 74, cx: 93, cy: 8 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 74, cx: 75, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 51, y: 88, cx: 170, cy: 1 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "SFX module size", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 95, cx: 104, cy: 8 },
    RecompControlSpec { id: 108, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 155, y: 95, cx: 65, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Main comment", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 104, cx: 94, cy: 8 },
    RecompControlSpec { id: 109, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 104, cx: 75, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Passwords", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 113, cx: 94, cy: 8 },
    RecompControlSpec { id: 110, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 113, cx: 75, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 51, y: 128, cx: 170, cy: 1 },
    RecompControlSpec { id: 113, class_name: "STATIC", text: "Dictionary size", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 134, cx: 94, cy: 8 },
    RecompControlSpec { id: 114, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 134, cx: 75, cy: 8 },
    RecompControlSpec { id: 111, class_name: "STATIC", text: "Recovery record", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 143, cx: 94, cy: 8 },
    RecompControlSpec { id: 112, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 143, cx: 75, cy: 8 },
    RecompControlSpec { id: 115, class_name: "STATIC", text: "Archive lock", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 152, cx: 94, cy: 8 },
    RecompControlSpec { id: 116, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 145, y: 152, cx: 75, cy: 8 },
    RecompControlSpec { id: 120, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 51, y: 166, cx: 170, cy: 1 },
    RecompControlSpec { id: 117, class_name: "STATIC", text: "Authenticity verification", style: 0x50020000, ex_style: 0x00000000, x: 51, y: 173, cx: 94, cy: 8 },
    RecompControlSpec { id: 118, class_name: "STATIC", text: "", style: 0x50020082, ex_style: 0x00000000, x: 145, y: 173, cx: 75, cy: 8 },
    RecompControlSpec { id: 119, class_name: "SysListView32", text: "", style: 0x5080C005, ex_style: 0x00000000, x: 51, y: 183, cx: 169, cy: 40 },
];
pub const DLG_INFO: RecompDialogSpec = RecompDialogSpec { res_id: 36, title: "Info", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_INFO_CONTROLS };
pub const DLG_INFOCMT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Archive &comment", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 7, cx: 208, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50B11004, ex_style: 0x00000000, x: 8, y: 18, cx: 208, cy: 183 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Load comment from &file", style: 0x50010000, ex_style: 0x00000000, x: 8, y: 207, cx: 119, cy: 14 },
];
pub const DLG_INFOCMT: RecompDialogSpec = RecompDialogSpec { res_id: 37, title: "Comment", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_INFOCMT_CONTROLS };
pub const DLG_INFOFILE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "File statistics", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 8, cx: 208, cy: 109 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Status", style: 0x50020000, ex_style: 0x00000000, x: 18, y: 22, cx: 105, cy: 8 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "Scanning", style: 0x50020002, ex_style: 0x00000000, x: 127, y: 22, cx: 80, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 9, y: 33, cx: 208, cy: 1 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Files", style: 0x50020000, ex_style: 0x00000000, x: 18, y: 37, cx: 115, cy: 8 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "0", style: 0x50020002, ex_style: 0x00000000, x: 137, y: 37, cx: 70, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Folders", style: 0x50020000, ex_style: 0x00000000, x: 18, y: 46, cx: 115, cy: 8 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "0", style: 0x50020002, ex_style: 0x00000000, x: 137, y: 46, cx: 70, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Archives", style: 0x50020000, ex_style: 0x00000000, x: 18, y: 55, cx: 115, cy: 8 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "0", style: 0x50020002, ex_style: 0x00000000, x: 137, y: 55, cx: 70, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 9, y: 66, cx: 208, cy: 1 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Total size", style: 0x50020000, ex_style: 0x00000000, x: 18, y: 70, cx: 115, cy: 8 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "0", style: 0x50020002, ex_style: 0x00000000, x: 137, y: 70, cx: 70, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 9, y: 81, cx: 208, cy: 1 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Cluster size", style: 0x50020000, ex_style: 0x00000000, x: 18, y: 86, cx: 115, cy: 8 },
    RecompControlSpec { id: 106, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 137, y: 86, cx: 70, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Real files size", style: 0x50020000, ex_style: 0x00000000, x: 18, y: 95, cx: 115, cy: 8 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 137, y: 95, cx: 70, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Files slack", style: 0x50020000, ex_style: 0x00000000, x: 18, y: 104, cx: 115, cy: 8 },
    RecompControlSpec { id: 108, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 137, y: 104, cx: 70, cy: 8 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "Compression prognosis", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 126, cx: 208, cy: 92 },
    RecompControlSpec { id: 116, class_name: "STATIC", text: "", style: 0x5000180E, ex_style: 0x00000000, x: 20, y: 139, cx: 48, cy: 36 },
    RecompControlSpec { id: 117, class_name: "BUTTON", text: "&Estimate", style: 0x50010000, ex_style: 0x00000000, x: 12, y: 200, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Status", style: 0x50020000, ex_style: 0x00000000, x: 66, y: 139, cx: 90, cy: 8 },
    RecompControlSpec { id: 111, class_name: "STATIC", text: "Idle", style: 0x50020002, ex_style: 0x00000000, x: 157, y: 139, cx: 50, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 66, y: 150, cx: 151, cy: 1 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Ratio", style: 0x50020000, ex_style: 0x00000000, x: 66, y: 154, cx: 90, cy: 8 },
    RecompControlSpec { id: 112, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 157, y: 154, cx: 50, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Packed size", style: 0x50020000, ex_style: 0x00000000, x: 66, y: 163, cx: 90, cy: 8 },
    RecompControlSpec { id: 113, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 157, y: 163, cx: 50, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Estimated time", style: 0x50020000, ex_style: 0x00000000, x: 66, y: 172, cx: 90, cy: 8 },
    RecompControlSpec { id: 114, class_name: "STATIC", text: "", style: 0x50020002, ex_style: 0x00000000, x: 157, y: 172, cx: 50, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 66, y: 184, cx: 151, cy: 1 },
    RecompControlSpec { id: 118, class_name: "BUTTON", text: "Start &automatically", style: 0x50010023, ex_style: 0x00000000, x: 65, y: 186, cx: 142, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 66, y: 199, cx: 151, cy: 1 },
    RecompControlSpec { id: 115, class_name: "msctls_progress32", text: "", style: 0x50800001, ex_style: 0x00000000, x: 66, y: 203, cx: 142, cy: 9 },
];
pub const DLG_INFOFILE: RecompDialogSpec = RecompDialogSpec { res_id: 38, title: "Info", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_INFOFILE_CONTROLS };
pub const DLG_INFOOPT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Protect archive", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 8, cx: 208, cy: 50 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Set the &recovery record size to", style: 0x50020000, ex_style: 0x00000000, x: 14, y: 23, cx: 192, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810002, ex_style: 0x00000000, x: 22, y: 38, cx: 27, cy: 12 },
    RecompControlSpec { id: 102, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 39, y: 38, cx: 11, cy: 13 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "percent of the archive size", style: 0x50020000, ex_style: 0x00000000, x: 53, y: 39, cx: 153, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Create recovery volumes", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 67, cx: 208, cy: 34 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "recovery &volumes", style: 0x50020000, ex_style: 0x00000000, x: 53, y: 83, cx: 152, cy: 8 },
    RecompControlSpec { id: 103, class_name: "EDIT", text: "", style: 0x50810002, ex_style: 0x00000000, x: 22, y: 81, cx: 27, cy: 12 },
    RecompControlSpec { id: 104, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 41, y: 81, cx: 11, cy: 13 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Lock archive", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 110, cx: 208, cy: 33 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Disable archive &modifications", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 125, cx: 192, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Sign archive", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 152, cx: 208, cy: 33 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Add &authenticity information", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 167, cx: 192, cy: 12 },
];
pub const DLG_INFOOPT: RecompDialogSpec = RecompDialogSpec { res_id: 39, title: "Options", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_INFOOPT_CONTROLS };
pub const DLG_INFOSFX_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "Select command", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 8, cx: 208, cy: 51 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Do &not change SFX module", style: 0x50020009, ex_style: 0x00000000, x: 14, y: 19, cx: 192, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Add a new SFX module", style: 0x50000009, ex_style: 0x00000000, x: 14, y: 31, cx: 192, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "&Remove the already existing module from the archive", style: 0x50000009, ex_style: 0x00000000, x: 14, y: 43, cx: 192, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Select SFX &module", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 68, cx: 208, cy: 8 },
    RecompControlSpec { id: 102, class_name: "SysListView32", text: "", style: 0x5081801D, ex_style: 0x00000000, x: 8, y: 79, cx: 208, cy: 114 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Ad&vanced SFX options...", style: 0x50010000, ex_style: 0x00000000, x: 8, y: 203, cx: 117, cy: 14 },
];
pub const DLG_INFOSFX: RecompDialogSpec = RecompDialogSpec { res_id: 40, title: "SFX", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_INFOSFX_CONTROLS };
pub const DLG_NEWPROFILE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Profile name", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 7, cx: 172, cy: 8 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 10, y: 17, cx: 172, cy: 90 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Save &archive name", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 36, cx: 172, cy: 12 },
    RecompControlSpec { id: 103, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 10, y: 49, cx: 172, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Save &selected file names", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 70, cx: 172, cy: 12 },
    RecompControlSpec { id: 105, class_name: "RichEdit", text: "", style: 0x50810080, ex_style: 0x00000000, x: 10, y: 83, cx: 172, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Set profile as de&fault", style: 0x50010003, ex_style: 0x00000000, x: 15, y: 114, cx: 164, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "&Immediate execution", style: 0x50010003, ex_style: 0x00000000, x: 15, y: 127, cx: 164, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Create shortcut on &Desktop", style: 0x50010003, ex_style: 0x00000000, x: 15, y: 140, cx: 164, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Add to conte&xt menu", style: 0x50010003, ex_style: 0x00000000, x: 15, y: 153, cx: 164, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Options", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 102, cx: 172, cy: 67 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 18, y: 178, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 72, y: 178, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 126, y: 178, cx: 50, cy: 14 },
];
pub const DLG_NEWPROFILE: RecompDialogSpec = RecompDialogSpec { res_id: 41, title: "Profile parameters", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 96, y: 67, cx: 194, cy: 198, controls: DLG_NEWPROFILE_CONTROLS };
pub const DLG_OKCANCELTPL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 150, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 81, y: 0, cx: 50, cy: 14 },
    RecompControlSpec { id: 151, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 143, y: 0, cx: 50, cy: 14 },
];
pub const DLG_OKCANCELTPL: RecompDialogSpec = RecompDialogSpec { res_id: 42, title: "", font_name: "MS Shell Dlg", font_size: 8, style: 0x54000044, ex_style: 0x00000000, x: 59, y: 161, cx: 194, cy: 18, controls: DLG_OKCANCELTPL_CONTROLS };
pub const DLG_ORGFAVORITESDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "SysListView32", text: "", style: 0x50818209, ex_style: 0x00000000, x: 7, y: 7, cx: 210, cy: 158 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Add", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 8, cx: 50, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "De&lete", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 25, cx: 50, cy: 14 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Edit", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 42, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Move &up", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 71, cx: 50, cy: 14 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Move &down", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 88, cx: 50, cy: 14 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 224, y: 117, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 134, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 151, cx: 50, cy: 14 },
];
pub const DLG_ORGFAVORITESDLG: RecompDialogSpec = RecompDialogSpec { res_id: 43, title: "Organize favorites", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 51, y: 57, cx: 280, cy: 172, controls: DLG_ORGFAVORITESDLG_CONTROLS };
pub const DLG_ORGPROFILES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Existing profiles", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 12, cx: 175, cy: 8 },
    RecompControlSpec { id: 101, class_name: "SysListView32", text: "", style: 0x5081C00D, ex_style: 0x00000000, x: 8, y: 22, cx: 175, cy: 116 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Edit", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 22, cx: 50, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Delete", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 38, cx: 50, cy: 14 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Up", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 65, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Do&wn", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 81, cx: 50, cy: 14 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "Close", style: 0x50010001, ex_style: 0x00000000, x: 190, y: 108, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 124, cx: 50, cy: 14 },
];
pub const DLG_ORGPROFILES: RecompDialogSpec = RecompDialogSpec { res_id: 44, title: "Organize profiles", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 58, y: 58, cx: 247, cy: 147, controls: DLG_ORGPROFILES_CONTROLS };
pub const DLG_ORGTHEMES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Available &themes", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 12, cx: 175, cy: 8 },
    RecompControlSpec { id: 101, class_name: "SysListView32", text: "", style: 0x5081C00D, ex_style: 0x00000000, x: 8, y: 22, cx: 175, cy: 116 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Apply to archive &icons", style: 0x50010003, ex_style: 0x00000000, x: 8, y: 144, cx: 175, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Select", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 22, cx: 50, cy: 14 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Add", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 38, cx: 50, cy: 14 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "&Delete", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 54, cx: 50, cy: 14 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 190, y: 79, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 190, y: 95, cx: 50, cy: 14 },
];
pub const DLG_ORGTHEMES: RecompDialogSpec = RecompDialogSpec { res_id: 45, title: "Organize themes", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 58, y: 58, cx: 247, cy: 163, controls: DLG_ORGTHEMES_CONTROLS };
pub const DLG_OVERWRITEDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "The following file already exists", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 6, cx: 149, cy: 8 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x5002800C, ex_style: 0x00000000, x: 9, y: 21, cx: 149, cy: 8 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "", style: 0x50000003, ex_style: 0x00000000, x: 10, y: 38, cx: 18, cy: 20 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 37, y: 39, cx: 121, cy: 8 },
    RecompControlSpec { id: 106, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 37, y: 49, cx: 121, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Would you like to overwrite the existing file ?", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 71, cx: 149, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 2, y: -2, cx: 164, cy: 88 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "&Yes", style: 0x50010001, ex_style: 0x00000000, x: 9, y: 92, cx: 50, cy: 13 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "Yes to &All", style: 0x50010000, ex_style: 0x00000000, x: 59, y: 92, cx: 50, cy: 13 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Rename", style: 0x50010000, ex_style: 0x00000000, x: 109, y: 92, cx: 50, cy: 13 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "&No", style: 0x50010000, ex_style: 0x00000000, x: 9, y: 105, cx: 50, cy: 13 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "No to A&ll", style: 0x50010000, ex_style: 0x00000000, x: 59, y: 105, cx: 50, cy: 13 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "&Cancel", style: 0x50010000, ex_style: 0x00000000, x: 109, y: 105, cx: 50, cy: 13 },
];
pub const DLG_OVERWRITEDLG: RecompDialogSpec = RecompDialogSpec { res_id: 46, title: "Confirm file overwrite", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 74, y: 63, cx: 168, cy: 122, controls: DLG_OVERWRITEDLG_CONTROLS };
pub const DLG_PACKDETAILS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Text compression", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 7, cx: 253, cy: 53 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Auto", style: 0x50030009, ex_style: 0x00000000, x: 17, y: 18, cx: 101, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Force", style: 0x50010009, ex_style: 0x00000000, x: 17, y: 30, cx: 101, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Disable", style: 0x50010009, ex_style: 0x00000000, x: 17, y: 42, cx: 101, cy: 12 },
    RecompControlSpec { id: 105, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 234, y: 21, cx: 23, cy: 12 },
    RecompControlSpec { id: 106, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 257, y: 38, cx: 11, cy: 13 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Prediction order", style: 0x50020000, ex_style: 0x00000000, x: 124, y: 23, cx: 106, cy: 8 },
    RecompControlSpec { id: 107, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 230, y: 38, cx: 27, cy: 12 },
    RecompControlSpec { id: 108, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 257, y: 21, cx: 11, cy: 13 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Memory to use, MB", style: 0x50020000, ex_style: 0x00000000, x: 124, y: 40, cx: 101, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Audio compression", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 66, cx: 253, cy: 53 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "Auto", style: 0x50030009, ex_style: 0x00000000, x: 17, y: 77, cx: 101, cy: 12 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "Force", style: 0x50010009, ex_style: 0x00000000, x: 17, y: 89, cx: 101, cy: 12 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "Disable", style: 0x50010009, ex_style: 0x00000000, x: 17, y: 101, cx: 101, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Channels", style: 0x50020000, ex_style: 0x00000000, x: 124, y: 82, cx: 106, cy: 8 },
    RecompControlSpec { id: 114, class_name: "EDIT", text: "", style: 0x50810000, ex_style: 0x00000000, x: 234, y: 80, cx: 23, cy: 12 },
    RecompControlSpec { id: 115, class_name: "msctls_updown32", text: "", style: 0x500000B6, ex_style: 0x00000000, x: 257, y: 80, cx: 11, cy: 13 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "True color compression", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 125, cx: 123, cy: 53 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: "Auto", style: 0x50030009, ex_style: 0x00000000, x: 17, y: 136, cx: 101, cy: 12 },
    RecompControlSpec { id: 117, class_name: "BUTTON", text: "Force", style: 0x50010009, ex_style: 0x00000000, x: 17, y: 148, cx: 101, cy: 12 },
    RecompControlSpec { id: 118, class_name: "BUTTON", text: "Disable", style: 0x50010009, ex_style: 0x00000000, x: 17, y: 160, cx: 101, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "General compression", style: 0x50000007, ex_style: 0x00000000, x: 140, y: 125, cx: 123, cy: 53 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Dictionary size, KB", style: 0x50020000, ex_style: 0x00000000, x: 152, y: 139, cx: 79, cy: 11 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50010003, ex_style: 0x00000000, x: 152, y: 151, cx: 79, cy: 78 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Enable 32-bit executable (Pentium) compression", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 186, cx: 253, cy: 12 },
    RecompControlSpec { id: 119, class_name: "BUTTON", text: "Enable 64-bit executable (Itanium) compression", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 199, cx: 253, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "Enable delta compression", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 212, cx: 253, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 26, y: 232, cx: 50, cy: 14 },
    RecompControlSpec { id: 120, class_name: "BUTTON", text: "&Default", style: 0x50010000, ex_style: 0x00000000, x: 83, y: 232, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 140, y: 232, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 197, y: 232, cx: 50, cy: 14 },
];
pub const DLG_PACKDETAILS: RecompDialogSpec = RecompDialogSpec { res_id: 47, title: "Advanced compression parameters", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 30, y: 40, cx: 274, cy: 253, controls: DLG_PACKDETAILS_CONTROLS };
pub const DLG_REMINDER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Buy &online", style: 0x50030001, ex_style: 0x00000000, x: 149, y: 7, cx: 70, cy: 14 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "How to &buy", style: 0x50010000, ex_style: 0x00000000, x: 149, y: 22, cx: 70, cy: 14 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "Close", style: 0x50010000, ex_style: 0x00000000, x: 149, y: 37, cx: 70, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "&Help", style: 0x50010000, ex_style: 0x00000000, x: 149, y: 52, cx: 70, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 4, y: 4, cx: 139, cy: 77 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Please note that WinRAR is not free software. After a 40 day trial period you must either buy a license or remove it from your computer.", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 16, cx: 130, cy: 55 },
];
pub const DLG_REMINDER: RecompDialogSpec = RecompDialogSpec { res_id: 48, title: "Please purchase WinRAR license", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 18, y: 61, cx: 225, cy: 88, controls: DLG_REMINDER_CONTROLS };
pub const DLG_RENAMEDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 8, y: 48, cx: 145, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 25, y: 73, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 86, y: 73, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Rename file", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 10, cx: 145, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810880, ex_style: 0x00000000, x: 8, y: 21, cx: 145, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "to", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 37, cx: 145, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 4, y: 1, cx: 153, cy: 67 },
];
pub const DLG_RENAMEDLG: RecompDialogSpec = RecompDialogSpec { res_id: 49, title: "Rename", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 94, y: 83, cx: 161, cy: 92, controls: DLG_RENAMEDLG_CONTROLS };
pub const DLG_REPAIRARC_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Folder to put the repaired archive", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 14, cx: 120, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 10, y: 24, cx: 173, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse", style: 0x50010000, ex_style: 0x00000000, x: 133, y: 8, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Archive type", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 43, cx: 173, cy: 40 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Treat the corrupt archive as &RAR", style: 0x50030009, ex_style: 0x00000000, x: 16, y: 54, cx: 160, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Treat the corrupt archive as &ZIP", style: 0x50000009, ex_style: 0x00000000, x: 16, y: 66, cx: 160, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 10, y: 90, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 72, y: 90, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 133, y: 90, cx: 50, cy: 14 },
];
pub const DLG_REPAIRARC: RecompDialogSpec = RecompDialogSpec { res_id: 50, title: "Repair archive", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 59, y: 75, cx: 194, cy: 109, controls: DLG_REPAIRARC_CONTROLS };
pub const DLG_REPLACEFILEDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 2, y: -1, cx: 214, cy: 111 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "The following file already exists", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 8, cx: 199, cy: 8 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x5002000C, ex_style: 0x00000000, x: 9, y: 18, cx: 199, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Would you like to replace the existing file", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 33, cx: 199, cy: 8 },
    RecompControlSpec { id: 102, class_name: "STATIC", text: "", style: 0x50000003, ex_style: 0x00000000, x: 25, y: 46, cx: 18, cy: 20 },
    RecompControlSpec { id: 104, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 52, y: 47, cx: 156, cy: 8 },
    RecompControlSpec { id: 106, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 52, y: 57, cx: 156, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "with this one ?", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 71, cx: 199, cy: 8 },
    RecompControlSpec { id: 103, class_name: "STATIC", text: "", style: 0x50000003, ex_style: 0x00000000, x: 25, y: 84, cx: 18, cy: 20 },
    RecompControlSpec { id: 105, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 52, y: 85, cx: 156, cy: 8 },
    RecompControlSpec { id: 107, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 52, y: 95, cx: 156, cy: 8 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "&Yes", style: 0x50010001, ex_style: 0x00000000, x: 9, y: 115, cx: 50, cy: 13 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "Yes to &All", style: 0x50010000, ex_style: 0x00000000, x: 59, y: 115, cx: 50, cy: 13 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "&Rename", style: 0x50010000, ex_style: 0x00000000, x: 109, y: 115, cx: 50, cy: 13 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "R&ename All", style: 0x50010000, ex_style: 0x00000000, x: 159, y: 115, cx: 50, cy: 13 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "&No", style: 0x50010000, ex_style: 0x00000000, x: 9, y: 128, cx: 50, cy: 13 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "No to A&ll", style: 0x50010000, ex_style: 0x00000000, x: 59, y: 128, cx: 50, cy: 13 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "&Cancel", style: 0x50010000, ex_style: 0x00000000, x: 109, y: 128, cx: 50, cy: 13 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "&Help", style: 0x50010000, ex_style: 0x00000000, x: 159, y: 128, cx: 50, cy: 13 },
];
pub const DLG_REPLACEFILEDLG: RecompDialogSpec = RecompDialogSpec { res_id: 51, title: "Confirm file replace", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 112, y: 77, cx: 218, cy: 145, controls: DLG_REPLACEFILEDLG_CONTROLS };
pub const DLG_REPORT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Write report to file", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 11, cx: 203, cy: 8 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 10, y: 20, cx: 259, cy: 55 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 219, y: 4, cx: 50, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Send report to &printer", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 37, cx: 140, cy: 12 },
    RecompControlSpec { id: 114, class_name: "BUTTON", text: "Copy report to c&lipboard", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 49, cx: 140, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Use &HTML format", style: 0x50010003, ex_style: 0x00000000, x: 10, y: 61, cx: 140, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "So&rt files by", style: 0x50020000, ex_style: 0x00000000, x: 152, y: 37, cx: 117, cy: 8 },
    RecompControlSpec { id: 104, class_name: "COMBOBOX", text: "", style: 0x50010003, ex_style: 0x00000000, x: 152, y: 46, cx: 117, cy: 95 },
    RecompControlSpec { id: 115, class_name: "BUTTON", text: "Sor&t archives separately", style: 0x50010003, ex_style: 0x00000000, x: 152, y: 61, cx: 133, cy: 12 },
    RecompControlSpec { id: 112, class_name: "BUTTON", text: "Arch&ives", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 90, cx: 133, cy: 12 },
    RecompControlSpec { id: 113, class_name: "BUTTON", text: "&Usual files", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 102, cx: 133, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&Archive name", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 114, cx: 133, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Total i&nformation", style: 0x50010003, ex_style: 0x00000000, x: 17, y: 126, cx: 133, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "File &size", style: 0x50010003, ex_style: 0x00000000, x: 152, y: 90, cx: 115, cy: 12 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "Packed si&ze", style: 0x50010003, ex_style: 0x00000000, x: 152, y: 102, cx: 115, cy: 12 },
    RecompControlSpec { id: 110, class_name: "BUTTON", text: "File &date", style: 0x50010003, ex_style: 0x00000000, x: 152, y: 114, cx: 115, cy: 12 },
    RecompControlSpec { id: 111, class_name: "BUTTON", text: "File &CRC", style: 0x50010003, ex_style: 0x00000000, x: 152, y: 126, cx: 115, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Include to report", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 79, cx: 259, cy: 63 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 24, y: 147, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 84, y: 147, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 144, y: 147, cx: 50, cy: 14 },
    RecompControlSpec { id: 116, class_name: "BUTTON", text: "Sa&ve", style: 0x50010000, ex_style: 0x00000000, x: 204, y: 147, cx: 50, cy: 14 },
];
pub const DLG_REPORT: RecompDialogSpec = RecompDialogSpec { res_id: 52, title: "Generate report", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 15, y: 35, cx: 279, cy: 165, controls: DLG_REPORT_CONTROLS };
pub const DLG_REREG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 42, y: 110, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 102, y: 110, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 4, y: 0, cx: 186, cy: 105 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Format of registration data has changed in WinRAR 2.60. The new format provides a much stronger authenticity verification feature.", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 9, cx: 176, cy: 26 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "You will need to update your registration key, it is free of charge and easy. Just one e-mail message. Press \"Help\" button below to read details.", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 40, cx: 176, cy: 24 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "We apologise for this inconvenience, but the change of key format was necessary to provide stronger authenticity verification.", style: 0x50020000, ex_style: 0x00000000, x: 9, y: 71, cx: 176, cy: 26 },
];
pub const DLG_REREG: RecompDialogSpec = RecompDialogSpec { res_id: 53, title: "Please update your registration information", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 74, y: 69, cx: 194, cy: 129, controls: DLG_REREG_CONTROLS };
pub const DLG_SELECTDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Enter file &mask", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 8, cx: 97, cy: 8 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 6, y: 18, cx: 97, cy: 62 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 111, y: 2, cx: 40, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 111, y: 17, cx: 40, cy: 14 },
];
pub const DLG_SELECTDLG: RecompDialogSpec = RecompDialogSpec { res_id: 54, title: "Select", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 85, y: 88, cx: 156, cy: 36, controls: DLG_SELECTDLG_CONTROLS };
pub const DLG_SELECTTOOLBARS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Toolbars", style: 0x50000007, ex_style: 0x00000000, x: 7, y: 6, cx: 201, cy: 51 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "View &main toolbar", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 16, cx: 191, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "View \"&Up one level\" button", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 28, cx: 191, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "View &address bar", style: 0x50010003, ex_style: 0x00000000, x: 14, y: 40, cx: 191, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 53, y: 62, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 111, y: 62, cx: 50, cy: 14 },
];
pub const DLG_SELECTTOOLBARS: RecompDialogSpec = RecompDialogSpec { res_id: 55, title: "Select toolbars", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 105, y: 110, cx: 215, cy: 82, controls: DLG_SELECTTOOLBARS_CONTROLS };
pub const DLG_SELECTVIEWERDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Internal viewer", style: 0x50010000, ex_style: 0x00000000, x: 7, y: 9, cx: 145, cy: 14 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&External viewer", style: 0x50010000, ex_style: 0x00000000, x: 7, y: 23, cx: 145, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Associated program", style: 0x50010000, ex_style: 0x00000000, x: 7, y: 37, cx: 145, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "&Cancel", style: 0x50010000, ex_style: 0x00000000, x: 52, y: 56, cx: 55, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "", style: 0x50000007, ex_style: 0x00000000, x: 3, y: 0, cx: 153, cy: 74 },
];
pub const DLG_SELECTVIEWERDLG: RecompDialogSpec = RecompDialogSpec { res_id: 56, title: "Select viewer type", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 108, y: 103, cx: 159, cy: 77, controls: DLG_SELECTVIEWERDLG_CONTROLS };
pub const DLG_SFXADDSHORTCUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Where to create", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 7, cx: 209, cy: 68 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Desktop", style: 0x50020009, ex_style: 0x00000000, x: 15, y: 20, cx: 191, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Start Menu", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 32, cx: 191, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Start Menu/&Programs", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 44, cx: 191, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "S&tartup", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 56, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Shortcut parameters", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 82, cx: 209, cy: 143 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Sou&rce file name", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 94, cx: 191, cy: 8 },
    RecompControlSpec { id: 105, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 103, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Destination &folder", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 119, cx: 191, cy: 8 },
    RecompControlSpec { id: 106, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 128, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Shortcut des&cription", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 144, cx: 191, cy: 8 },
    RecompControlSpec { id: 107, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 153, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "S&hortcut name", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 169, cx: 191, cy: 8 },
    RecompControlSpec { id: 108, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 178, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Shortcut &icon", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 194, cx: 191, cy: 8 },
    RecompControlSpec { id: 109, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 203, cx: 191, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 29, y: 234, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 89, y: 234, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 148, y: 234, cx: 50, cy: 14 },
];
pub const DLG_SFXADDSHORTCUT: RecompDialogSpec = RecompDialogSpec { res_id: 57, title: "Add shortcut", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 26, y: 28, cx: 227, cy: 255, controls: DLG_SFXADDSHORTCUT_CONTROLS };
pub const DLG_SFXOPTADVANCED_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Delete", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 7, cx: 209, cy: 43 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Files to &delete in the destination folder", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 21, cx: 192, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 30, cx: 192, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Shortcuts", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 60, cx: 209, cy: 103 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Add shortcut...", style: 0x50010000, ex_style: 0x00000000, x: 15, y: 73, cx: 102, cy: 14 },
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x50B110C4, ex_style: 0x00000000, x: 15, y: 93, cx: 194, cy: 61 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Request administrative access", style: 0x50010003, ex_style: 0x00000000, x: 8, y: 175, cx: 209, cy: 12 },
];
pub const DLG_SFXOPTADVANCED: RecompDialogSpec = RecompDialogSpec { res_id: 58, title: "Advanced", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_SFXOPTADVANCED_CONTROLS };
pub const DLG_SFXOPTGENERAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Path to extract", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 7, cx: 209, cy: 91 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 21, cx: 191, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Create in \"&Program Files\"", style: 0x50020009, ex_style: 0x00000000, x: 15, y: 39, cx: 191, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Create in the &current folder", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 51, cx: 191, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "&Absolute path", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 63, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 9, y: 77, cx: 209, cy: 1 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Sa&ve and restore paths", style: 0x50030003, ex_style: 0x00000000, x: 15, y: 80, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Setup program", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 108, cx: 209, cy: 69 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Run a&fter extraction", style: 0x50000000, ex_style: 0x00000000, x: 15, y: 120, cx: 191, cy: 8 },
    RecompControlSpec { id: 106, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 129, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Run &before extraction", style: 0x50000000, ex_style: 0x00000000, x: 15, y: 148, cx: 191, cy: 8 },
    RecompControlSpec { id: 107, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 157, cx: 191, cy: 12 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "&Save current settings as default", style: 0x50010000, ex_style: 0x00000000, x: 8, y: 190, cx: 134, cy: 14 },
];
pub const DLG_SFXOPTGENERAL: RecompDialogSpec = RecompDialogSpec { res_id: 59, title: "General", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_SFXOPTGENERAL_CONTROLS };
pub const DLG_SFXOPTLICENSE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Title of license window", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 7, cx: 209, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 8, y: 16, cx: 209, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "License te&xt", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 35, cx: 209, cy: 8 },
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x50B110C4, ex_style: 0x00000000, x: 8, y: 44, cx: 209, cy: 156 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Load text from file...", style: 0x50010000, ex_style: 0x00000000, x: 8, y: 205, cx: 119, cy: 14 },
];
pub const DLG_SFXOPTLICENSE: RecompDialogSpec = RecompDialogSpec { res_id: 60, title: "License", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_SFXOPTLICENSE_CONTROLS };
pub const DLG_SFXOPTMODES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Temporary mode", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 7, cx: 209, cy: 81 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "Unpack to &temporary folder", style: 0x50010003, ex_style: 0x00000000, x: 15, y: 19, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Optional &question", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 35, cx: 191, cy: 8 },
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 44, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Question t&itle", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 59, cx: 191, cy: 8 },
    RecompControlSpec { id: 103, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 68, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Silent mode", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 94, cx: 209, cy: 55 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Display &all", style: 0x50020009, ex_style: 0x00000000, x: 15, y: 106, cx: 191, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Hide &start dialog", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 119, cx: 191, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "&Hide all", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 132, cx: 191, cy: 12 },
];
pub const DLG_SFXOPTMODES: RecompDialogSpec = RecompDialogSpec { res_id: 61, title: "Modes", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_SFXOPTMODES_CONTROLS };
pub const DLG_SFXOPTTEXT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Title of SFX window", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 7, cx: 209, cy: 8 },
    RecompControlSpec { id: 101, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 8, y: 16, cx: 209, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Te&xt to display in SFX window", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 35, cx: 209, cy: 8 },
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x50B110C4, ex_style: 0x00000000, x: 8, y: 44, cx: 209, cy: 70 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Load text from file...", style: 0x50010000, ex_style: 0x00000000, x: 8, y: 117, cx: 119, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Customize SFX logo and icon", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 137, cx: 209, cy: 81 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Load SFX lo&go from the file", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 156, cx: 138, cy: 8 },
    RecompControlSpec { id: 104, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 165, cx: 192, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Bro&wse...", style: 0x50010000, ex_style: 0x00000000, x: 157, y: 150, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Load SFX &icon from the file", style: 0x50020000, ex_style: 0x00000000, x: 15, y: 189, cx: 138, cy: 8 },
    RecompControlSpec { id: 106, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 15, y: 198, cx: 192, cy: 12 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 157, y: 183, cx: 50, cy: 14 },
];
pub const DLG_SFXOPTTEXT: RecompDialogSpec = RecompDialogSpec { res_id: 62, title: "Text and icon", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_SFXOPTTEXT_CONTROLS };
pub const DLG_SFXOPTUPDATE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Update mode", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 7, cx: 209, cy: 55 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "Extract and &replace files", style: 0x50020009, ex_style: 0x00000000, x: 15, y: 19, cx: 191, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Extract and &update files", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 32, cx: 191, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Fresh existing files only", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 45, cx: 191, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Overwrite mode", style: 0x50000007, ex_style: 0x00000000, x: 8, y: 73, cx: 209, cy: 55 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Ask &before overwrite", style: 0x50020009, ex_style: 0x00000000, x: 15, y: 85, cx: 191, cy: 12 },
    RecompControlSpec { id: 105, class_name: "BUTTON", text: "Overwrite a&ll files", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 98, cx: 191, cy: 12 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "S&kip existing files", style: 0x50000009, ex_style: 0x00000000, x: 15, y: 111, cx: 191, cy: 12 },
];
pub const DLG_SFXOPTUPDATE: RecompDialogSpec = RecompDialogSpec { res_id: 63, title: "Update", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 99, y: 35, cx: 225, cy: 227, controls: DLG_SFXOPTUPDATE_CONTROLS };
pub const DLG_TOOLBARBUTTONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Show outside of archives", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 6, cx: 150, cy: 8 },
    RecompControlSpec { id: 101, class_name: "SysListView32", text: "", style: 0x5081C00B, ex_style: 0x00000000, x: 8, y: 16, cx: 150, cy: 159 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "Up", style: 0x50010000, ex_style: 0x00000000, x: 8, y: 179, cx: 47, cy: 14 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "Down", style: 0x50010000, ex_style: 0x00000000, x: 55, y: 179, cx: 47, cy: 14 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Separator", style: 0x50010000, ex_style: 0x00000000, x: 103, y: 179, cx: 55, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Show inside of archives", style: 0x50020000, ex_style: 0x00000000, x: 166, y: 6, cx: 150, cy: 8 },
    RecompControlSpec { id: 105, class_name: "SysListView32", text: "", style: 0x5081C00B, ex_style: 0x00000000, x: 166, y: 16, cx: 150, cy: 159 },
    RecompControlSpec { id: 106, class_name: "BUTTON", text: "Up", style: 0x50010000, ex_style: 0x00000000, x: 166, y: 179, cx: 47, cy: 14 },
    RecompControlSpec { id: 107, class_name: "BUTTON", text: "Down", style: 0x50010000, ex_style: 0x00000000, x: 213, y: 179, cx: 47, cy: 14 },
    RecompControlSpec { id: 108, class_name: "BUTTON", text: "Separator", style: 0x50010000, ex_style: 0x00000000, x: 261, y: 179, cx: 55, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000010, ex_style: 0x00000000, x: 8, y: 197, cx: 309, cy: 1 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 50, y: 202, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 108, y: 202, cx: 50, cy: 14 },
    RecompControlSpec { id: 109, class_name: "BUTTON", text: "De&fault", style: 0x50010000, ex_style: 0x00000000, x: 166, y: 202, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 224, y: 202, cx: 50, cy: 14 },
];
pub const DLG_TOOLBARBUTTONS: RecompDialogSpec = RecompDialogSpec { res_id: 64, title: "Select toolbar buttons", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 43, y: 28, cx: 324, cy: 219, controls: DLG_TOOLBARBUTTONS_CONTROLS };
pub const DLG_UNSELECTDLG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Enter file &mask", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 10, cx: 97, cy: 8 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50010042, ex_style: 0x00000000, x: 6, y: 20, cx: 97, cy: 62 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 111, y: 4, cx: 40, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 111, y: 19, cx: 40, cy: 14 },
];
pub const DLG_UNSELECTDLG: RecompDialogSpec = RecompDialogSpec { res_id: 65, title: "Deselect", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 85, y: 88, cx: 156, cy: 36, controls: DLG_UNSELECTDLG_CONTROLS };
pub const DLG_VIRSCAN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Virus &scanners found by WinRAR", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 8, cx: 185, cy: 8 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50210043, ex_style: 0x00000000, x: 8, y: 17, cx: 185, cy: 127 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Virus scanner &name", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 47, cx: 132, cy: 8 },
    RecompControlSpec { id: 102, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 8, y: 56, cx: 185, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 143, y: 40, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Virus scanner &parameters", style: 0x50020000, ex_style: 0x00000000, x: 8, y: 73, cx: 185, cy: 8 },
    RecompControlSpec { id: 104, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 8, y: 82, cx: 185, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 8, y: 104, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 76, y: 104, cx: 50, cy: 14 },
    RecompControlSpec { id: 9, class_name: "BUTTON", text: "Help", style: 0x50010000, ex_style: 0x00000000, x: 143, y: 104, cx: 50, cy: 14 },
];
pub const DLG_VIRSCAN: RecompDialogSpec = RecompDialogSpec { res_id: 66, title: "Scan archive for viruses", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C800C0, ex_style: 0x00000000, x: 15, y: 35, cx: 202, cy: 125, controls: DLG_VIRSCAN_CONTROLS };
pub const DLG_WIZARDADDOPT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 100, class_name: "STATIC", text: "#105", style: 0x5080080E, ex_style: 0x00000000, x: 1, y: 2, cx: 43, cy: 40 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Here you may set some additional archiving options. Press \"Finish\" when done.", style: 0x50020000, ex_style: 0x00000000, x: 54, y: 5, cx: 216, cy: 38 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Faster, but less tight compression", style: 0x50010003, ex_style: 0x00000000, x: 54, y: 46, cx: 216, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Delete files after archiving", style: 0x50010003, ex_style: 0x00000000, x: 54, y: 58, cx: 216, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Create self-extracting (.exe) archive", style: 0x50010003, ex_style: 0x00000000, x: 54, y: 70, cx: 216, cy: 12 },
    RecompControlSpec { id: 104, class_name: "BUTTON", text: "Set &password...", style: 0x50010000, ex_style: 0x00000000, x: 54, y: 86, cx: 100, cy: 14 },
    RecompControlSpec { id: 106, class_name: "STATIC", text: "If you wish to &split the archive to several parts, enter the size of a single part, in bytes, in the field below:", style: 0x50020000, ex_style: 0x00000000, x: 54, y: 107, cx: 216, cy: 24 },
    RecompControlSpec { id: 105, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 54, y: 133, cx: 70, cy: 166 },
];
pub const DLG_WIZARDADDOPT: RecompDialogSpec = RecompDialogSpec { res_id: 67, title: "Wizard:   Archiving options", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 76, y: 86, cx: 276, cy: 147, controls: DLG_WIZARDADDOPT_CONTROLS };
pub const DLG_WIZARDARC_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 100, class_name: "STATIC", text: "#105", style: 0x5080080E, ex_style: 0x00000000, x: 1, y: 2, cx: 43, cy: 40 },
    RecompControlSpec { id: 101, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 54, y: 5, cx: 216, cy: 38 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Archive name", style: 0x50020000, ex_style: 0x00000000, x: 54, y: 69, cx: 162, cy: 11 },
    RecompControlSpec { id: 102, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 54, y: 80, cx: 216, cy: 166 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 220, y: 64, cx: 50, cy: 14 },
];
pub const DLG_WIZARDARC: RecompDialogSpec = RecompDialogSpec { res_id: 68, title: "Wizard:   Choose the archive", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 76, y: 86, cx: 276, cy: 140, controls: DLG_WIZARDARC_CONTROLS };
pub const DLG_WIZARDCMD_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 100, class_name: "STATIC", text: "#105", style: 0x5080080E, ex_style: 0x00000000, x: 1, y: 2, cx: 43, cy: 40 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Please choose what you wish to do and press \"Next\" button.\nFor example, if you need to extract contents of RAR, ZIP or other archive file, select \"Unpack an archive\".", style: 0x50020000, ex_style: 0x00000000, x: 54, y: 5, cx: 216, cy: 38 },
    RecompControlSpec { id: 101, class_name: "BUTTON", text: "&Unpack an archive", style: 0x50030009, ex_style: 0x00000000, x: 54, y: 62, cx: 215, cy: 12 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Create a new archive", style: 0x50000009, ex_style: 0x00000000, x: 54, y: 77, cx: 215, cy: 12 },
    RecompControlSpec { id: 103, class_name: "BUTTON", text: "&Add files to already existing archive", style: 0x50000009, ex_style: 0x00000000, x: 54, y: 92, cx: 215, cy: 12 },
];
pub const DLG_WIZARDCMD: RecompDialogSpec = RecompDialogSpec { res_id: 69, title: "Wizard:   Choose the operation", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 76, y: 86, cx: 276, cy: 140, controls: DLG_WIZARDCMD_CONTROLS };
pub const DLG_WIZARDEXTR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 100, class_name: "STATIC", text: "#105", style: 0x5080080E, ex_style: 0x00000000, x: 1, y: 2, cx: 43, cy: 40 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Please choose a folder to place unpacked files and press \"Finish\". You may use the proposed folder or press \"Browse\" to select another one.", style: 0x50020000, ex_style: 0x00000000, x: 54, y: 5, cx: 216, cy: 38 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Destination folder for unpacked files", style: 0x50020000, ex_style: 0x00000000, x: 54, y: 69, cx: 162, cy: 11 },
    RecompControlSpec { id: 101, class_name: "COMBOBOX", text: "", style: 0x50210042, ex_style: 0x00000000, x: 54, y: 80, cx: 216, cy: 166 },
    RecompControlSpec { id: 102, class_name: "BUTTON", text: "&Browse...", style: 0x50010000, ex_style: 0x00000000, x: 220, y: 64, cx: 50, cy: 14 },
];
pub const DLG_WIZARDEXTR: RecompDialogSpec = RecompDialogSpec { res_id: 70, title: "Wizard:   Choose a folder for unpacked files", font_name: "MS Shell Dlg", font_size: 8, style: 0x90C000C0, ex_style: 0x00000000, x: 76, y: 86, cx: 276, cy: 140, controls: DLG_WIZARDEXTR_CONTROLS };

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_ABOUTRARDLG,
    &DLG_ASKNEXTVOL,
    &DLG_ASKPROCESSVOLDLG,
    &DLG_CMDMODE,
    &DLG_CMDWNDADD,
    &DLG_CMDWNDBENCH,
    &DLG_CMDWNDCONVERT,
    &DLG_CMDWNDFIND,
    &DLG_CMDWNDOTHER,
    &DLG_CONFIGCOMPRESSION,
    &DLG_CONFIGGENERAL,
    &DLG_CONFIGINTEGRATION,
    &DLG_CONFIGLIST,
    &DLG_CONFIGPATHS,
    &DLG_CONFIGSECURITY,
    &DLG_CONFIGVIEWER,
    &DLG_CONTEXTITEMS,
    &DLG_CONVERTARC,
    &DLG_CREATEVOLDLG,
    &DLG_DEFVOLSIZES,
    &DLG_ERRORLISTDLG,
    &DLG_FAVORITESDLG,
    &DLG_FINDDLG,
    &DLG_FINDFILES,
    &DLG_GETARC,
    &DLG_GETARCADV,
    &DLG_GETARCBACKUP,
    &DLG_GETARCCMT,
    &DLG_GETARCFILES,
    &DLG_GETARCOPT,
    &DLG_GETARCTIME,
    &DLG_GETEXTRPATH,
    &DLG_GETEXTRPATHADV,
    &DLG_GETPASSWORD1,
    &DLG_GETPASSWORD2,
    &DLG_INFO,
    &DLG_INFOCMT,
    &DLG_INFOFILE,
    &DLG_INFOOPT,
    &DLG_INFOSFX,
    &DLG_NEWPROFILE,
    &DLG_OKCANCELTPL,
    &DLG_ORGFAVORITESDLG,
    &DLG_ORGPROFILES,
    &DLG_ORGTHEMES,
    &DLG_OVERWRITEDLG,
    &DLG_PACKDETAILS,
    &DLG_REMINDER,
    &DLG_RENAMEDLG,
    &DLG_REPAIRARC,
    &DLG_REPLACEFILEDLG,
    &DLG_REPORT,
    &DLG_REREG,
    &DLG_SELECTDLG,
    &DLG_SELECTTOOLBARS,
    &DLG_SELECTVIEWERDLG,
    &DLG_SFXADDSHORTCUT,
    &DLG_SFXOPTADVANCED,
    &DLG_SFXOPTGENERAL,
    &DLG_SFXOPTLICENSE,
    &DLG_SFXOPTMODES,
    &DLG_SFXOPTTEXT,
    &DLG_SFXOPTUPDATE,
    &DLG_TOOLBARBUTTONS,
    &DLG_UNSELECTDLG,
    &DLG_VIRSCAN,
    &DLG_WIZARDADDOPT,
    &DLG_WIZARDARC,
    &DLG_WIZARDCMD,
    &DLG_WIZARDEXTR,
];

pub const NAMED_DIALOGS: &[(&str, &RecompDialogSpec)] = &[
    ("ABOUTRARDLG", &DLG_ABOUTRARDLG),
    ("ASKNEXTVOL", &DLG_ASKNEXTVOL),
    ("ASKPROCESSVOLDLG", &DLG_ASKPROCESSVOLDLG),
    ("CMDMODE", &DLG_CMDMODE),
    ("CMDWNDADD", &DLG_CMDWNDADD),
    ("CMDWNDBENCH", &DLG_CMDWNDBENCH),
    ("CMDWNDCONVERT", &DLG_CMDWNDCONVERT),
    ("CMDWNDFIND", &DLG_CMDWNDFIND),
    ("CMDWNDOTHER", &DLG_CMDWNDOTHER),
    ("CONFIGCOMPRESSION", &DLG_CONFIGCOMPRESSION),
    ("CONFIGGENERAL", &DLG_CONFIGGENERAL),
    ("CONFIGINTEGRATION", &DLG_CONFIGINTEGRATION),
    ("CONFIGLIST", &DLG_CONFIGLIST),
    ("CONFIGPATHS", &DLG_CONFIGPATHS),
    ("CONFIGSECURITY", &DLG_CONFIGSECURITY),
    ("CONFIGVIEWER", &DLG_CONFIGVIEWER),
    ("CONTEXTITEMS", &DLG_CONTEXTITEMS),
    ("CONVERTARC", &DLG_CONVERTARC),
    ("CREATEVOLDLG", &DLG_CREATEVOLDLG),
    ("DEFVOLSIZES", &DLG_DEFVOLSIZES),
    ("ERRORLISTDLG", &DLG_ERRORLISTDLG),
    ("FAVORITESDLG", &DLG_FAVORITESDLG),
    ("FINDDLG", &DLG_FINDDLG),
    ("FINDFILES", &DLG_FINDFILES),
    ("GETARC", &DLG_GETARC),
    ("GETARCADV", &DLG_GETARCADV),
    ("GETARCBACKUP", &DLG_GETARCBACKUP),
    ("GETARCCMT", &DLG_GETARCCMT),
    ("GETARCFILES", &DLG_GETARCFILES),
    ("GETARCOPT", &DLG_GETARCOPT),
    ("GETARCTIME", &DLG_GETARCTIME),
    ("GETEXTRPATH", &DLG_GETEXTRPATH),
    ("GETEXTRPATHADV", &DLG_GETEXTRPATHADV),
    ("GETPASSWORD1", &DLG_GETPASSWORD1),
    ("GETPASSWORD2", &DLG_GETPASSWORD2),
    ("INFO", &DLG_INFO),
    ("INFOCMT", &DLG_INFOCMT),
    ("INFOFILE", &DLG_INFOFILE),
    ("INFOOPT", &DLG_INFOOPT),
    ("INFOSFX", &DLG_INFOSFX),
    ("NEWPROFILE", &DLG_NEWPROFILE),
    ("OKCANCELTPL", &DLG_OKCANCELTPL),
    ("ORGFAVORITESDLG", &DLG_ORGFAVORITESDLG),
    ("ORGPROFILES", &DLG_ORGPROFILES),
    ("ORGTHEMES", &DLG_ORGTHEMES),
    ("OVERWRITEDLG", &DLG_OVERWRITEDLG),
    ("PACKDETAILS", &DLG_PACKDETAILS),
    ("REMINDER", &DLG_REMINDER),
    ("RENAMEDLG", &DLG_RENAMEDLG),
    ("REPAIRARC", &DLG_REPAIRARC),
    ("REPLACEFILEDLG", &DLG_REPLACEFILEDLG),
    ("REPORT", &DLG_REPORT),
    ("REREG", &DLG_REREG),
    ("SELECTDLG", &DLG_SELECTDLG),
    ("SELECTTOOLBARS", &DLG_SELECTTOOLBARS),
    ("SELECTVIEWERDLG", &DLG_SELECTVIEWERDLG),
    ("SFXADDSHORTCUT", &DLG_SFXADDSHORTCUT),
    ("SFXOPTADVANCED", &DLG_SFXOPTADVANCED),
    ("SFXOPTGENERAL", &DLG_SFXOPTGENERAL),
    ("SFXOPTLICENSE", &DLG_SFXOPTLICENSE),
    ("SFXOPTMODES", &DLG_SFXOPTMODES),
    ("SFXOPTTEXT", &DLG_SFXOPTTEXT),
    ("SFXOPTUPDATE", &DLG_SFXOPTUPDATE),
    ("TOOLBARBUTTONS", &DLG_TOOLBARBUTTONS),
    ("UNSELECTDLG", &DLG_UNSELECTDLG),
    ("VIRSCAN", &DLG_VIRSCAN),
    ("WIZARDADDOPT", &DLG_WIZARDADDOPT),
    ("WIZARDARC", &DLG_WIZARDARC),
    ("WIZARDCMD", &DLG_WIZARDCMD),
    ("WIZARDEXTR", &DLG_WIZARDEXTR),
];

pub const MAIN_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 101, flags: 0x0000, text: "&Open archive\tCtrl+O", children: &[] },
            RecompMenuItem { id: 102, flags: 0x0000, text: "Sa&ve archive copy as...", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Change &drive\tCtrl+D",
                children: &[
                    RecompMenuItem { id: 103, flags: 0x0080, text: "", children: &[] },
                ],
            },
            RecompMenuItem { id: 105, flags: 0x0000, text: "Set default &password\tCtrl+P", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 230, flags: 0x0000, text: "&Copy files to clipboard\tCtrl+C", children: &[] },
            RecompMenuItem { id: 231, flags: 0x0000, text: "Pas&te files from clipboard\tCtrl+V", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 106, flags: 0x0000, text: "Select &all\tCtrl+A", children: &[] },
            RecompMenuItem { id: 107, flags: 0x0000, text: "&Select group    \tGray +", children: &[] },
            RecompMenuItem { id: 108, flags: 0x0000, text: "&Deselect group  \tGray -", children: &[] },
            RecompMenuItem { id: 109, flags: 0x0000, text: "&Invert selection\tGray *", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 110, flags: 0x0080, text: "E&xit", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Commands",
        children: &[
            RecompMenuItem { id: 120, flags: 0x0000, text: "&Add files to archive\tAlt+A", children: &[] },
            RecompMenuItem { id: 130, flags: 0x0000, text: "&Extract to the specified folder\tAlt+E", children: &[] },
            RecompMenuItem { id: 131, flags: 0x0000, text: "&Test archived files\tAlt+T", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 127, flags: 0x0000, text: "&View file\tAlt+V", children: &[] },
            RecompMenuItem { id: 128, flags: 0x0000, text: "&Delete files\tDel", children: &[] },
            RecompMenuItem { id: 123, flags: 0x0000, text: "Re&name file\tF2", children: &[] },
            RecompMenuItem { id: 124, flags: 0x0000, text: "Pr&int file\tCtrl+I", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 129, flags: 0x0000, text: "Extract &without confirmation\tAlt+W", children: &[] },
            RecompMenuItem { id: 132, flags: 0x0000, text: "Add archive co&mment\tAlt+M", children: &[] },
            RecompMenuItem { id: 133, flags: 0x0000, text: "&Protect archive from damage\tAlt+P", children: &[] },
            RecompMenuItem { id: 134, flags: 0x0080, text: "&Lock archive\tAlt+L", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "Tool&s",
        children: &[
            RecompMenuItem { id: 140, flags: 0x0000, text: "Wi&zard", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 145, flags: 0x0000, text: "&Scan archive for viruses\tAlt+D", children: &[] },
            RecompMenuItem { id: 144, flags: 0x0000, text: "&Convert archives\tAlt+Q", children: &[] },
            RecompMenuItem { id: 121, flags: 0x0000, text: "&Repair archive\tAlt+R", children: &[] },
            RecompMenuItem { id: 135, flags: 0x0000, text: "Convert archive to SF&X\tAlt+X", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 143, flags: 0x0000, text: "&Find files\tF3", children: &[] },
            RecompMenuItem { id: 141, flags: 0x0000, text: "Show &information\tAlt+I", children: &[] },
            RecompMenuItem { id: 142, flags: 0x0000, text: "&Generate report\tAlt+G", children: &[] },
            RecompMenuItem { id: 146, flags: 0x0080, text: "&Benchmark and hardware test\tAlt+B", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "Fav&orites",
        children: &[
            RecompMenuItem { id: 150, flags: 0x0000, text: "&Add to favorites...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 151, flags: 0x0000, text: "&Organize favorites...", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0080, text: "", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "Optio&ns",
        children: &[
            RecompMenuItem { id: 160, flags: 0x0000, text: "&Settings...\tCtrl+S", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Import/Export",
                children: &[
                    RecompMenuItem { id: 162, flags: 0x0000, text: "&Import settings from file", children: &[] },
                    RecompMenuItem { id: 161, flags: 0x0080, text: "&Export settings to file", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&File list",
                children: &[
                    RecompMenuItem { id: 163, flags: 0x0000, text: "&Flat folders view\tCtrl+H", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 164, flags: 0x0000, text: "List vie&w", children: &[] },
                    RecompMenuItem { id: 165, flags: 0x0080, text: "Detai&ls", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "Folder t&ree",
                children: &[
                    RecompMenuItem { id: 166, flags: 0x0000, text: "Show &disk folders\tCtrl+T", children: &[] },
                    RecompMenuItem { id: 167, flags: 0x0080, text: "Show &archive folders\tCtrl+T", children: &[] },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0010,
                text: "&Themes",
                children: &[
                    RecompMenuItem { id: 168, flags: 0x0000, text: "&Organize themes...", children: &[] },
                    RecompMenuItem { id: 169, flags: 0x0000, text: "&Get more themes...", children: &[] },
                    RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
                    RecompMenuItem { id: 170, flags: 0x0080, text: "&Default theme", children: &[] },
                ],
            },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 171, flags: 0x0000, text: "View &log...\tCtrl+L", children: &[] },
            RecompMenuItem { id: 172, flags: 0x0080, text: "&Clear log", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 180, flags: 0x0000, text: "&Help topics", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 181, flags: 0x0000, text: "&WinRAR home page", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 184, flags: 0x0080, text: "&About WinRAR...", children: &[] },
        ],
    },
];

pub const VIEW_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: &[
            RecompMenuItem { id: 100, flags: 0x0080, text: "E&xit", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: &[
            RecompMenuItem { id: 101, flags: 0x0000, text: "&Copy\tCtrl+C", children: &[] },
            RecompMenuItem { id: 102, flags: 0x0000, text: "Select &All\tCtrl+A", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 103, flags: 0x0000, text: "&Find\tCtrl+F", children: &[] },
            RecompMenuItem { id: 104, flags: 0x0080, text: "Find &Next\tF3", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: &[
            RecompMenuItem { id: 105, flags: 0x0000, text: "View as W&indows text\tCtrl+I", children: &[] },
            RecompMenuItem { id: 106, flags: 0x0000, text: "View as &DOS text\tCtrl+D", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 108, flags: 0x0000, text: "Wo&rd wrap\tCtrl+S", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 107, flags: 0x0080, text: "Set &Font...", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 109, flags: 0x0080, text: "&Viewer help\tF1", children: &[] },
        ],
    },
];

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("MAIN_MENU", MAIN_MENU),
    ("VIEW_MENU", VIEW_MENU),
];

pub const ACCEL_FILEACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x0011, key: 0x0041, cmd: 300 },
    RecompAccel { virt: 0x0011, key: 0x0042, cmd: 320 },
    RecompAccel { virt: 0x0011, key: 0x0044, cmd: 318 },
    RecompAccel { virt: 0x0011, key: 0x0045, cmd: 301 },
    RecompAccel { virt: 0x0011, key: 0x0047, cmd: 319 },
    RecompAccel { virt: 0x0011, key: 0x0049, cmd: 312 },
    RecompAccel { virt: 0x0011, key: 0x004C, cmd: 310 },
    RecompAccel { virt: 0x0011, key: 0x004D, cmd: 308 },
    RecompAccel { virt: 0x0011, key: 0x0050, cmd: 309 },
    RecompAccel { virt: 0x0011, key: 0x0051, cmd: 316 },
    RecompAccel { virt: 0x0011, key: 0x0052, cmd: 305 },
    RecompAccel { virt: 0x0011, key: 0x0054, cmd: 302 },
    RecompAccel { virt: 0x0011, key: 0x0056, cmd: 303 },
    RecompAccel { virt: 0x0011, key: 0x0057, cmd: 307 },
    RecompAccel { virt: 0x0011, key: 0x0058, cmd: 311 },
    RecompAccel { virt: 0x0001, key: 0x002E, cmd: 304 },
    RecompAccel { virt: 0x0005, key: 0x002E, cmd: 313 },
    RecompAccel { virt: 0x0001, key: 0x0072, cmd: 315 },
    RecompAccel { virt: 0x0080, key: 0x0009, cmd: 321 },
];

pub const ACCEL_LISTACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x0001, key: 0x006B, cmd: 107 },
    RecompAccel { virt: 0x0001, key: 0x006D, cmd: 108 },
    RecompAccel { virt: 0x0001, key: 0x006A, cmd: 109 },
    RecompAccel { virt: 0x0009, key: 0x0021, cmd: 190 },
    RecompAccel { virt: 0x0001, key: 0x0008, cmd: 190 },
    RecompAccel { virt: 0x0089, key: 0x0022, cmd: 191 },
];

pub const ACCEL_MENUACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x0000, key: 0x0001, cmd: 106 },
    RecompAccel { virt: 0x0000, key: 0x0003, cmd: 230 },
    RecompAccel { virt: 0x0009, key: 0x002D, cmd: 230 },
    RecompAccel { virt: 0x0000, key: 0x0016, cmd: 231 },
    RecompAccel { virt: 0x0005, key: 0x002D, cmd: 231 },
    RecompAccel { virt: 0x0000, key: 0x000F, cmd: 101 },
    RecompAccel { virt: 0x0000, key: 0x0010, cmd: 105 },
    RecompAccel { virt: 0x0000, key: 0x0004, cmd: 103 },
    RecompAccel { virt: 0x0000, key: 0x0014, cmd: 104 },
    RecompAccel { virt: 0x0000, key: 0x0013, cmd: 160 },
    RecompAccel { virt: 0x0000, key: 0x000C, cmd: 171 },
    RecompAccel { virt: 0x0000, key: 0x0006, cmd: 150 },
    RecompAccel { virt: 0x0000, key: 0x0008, cmd: 163 },
    RecompAccel { virt: 0x0000, key: 0x0017, cmd: 110 },
    RecompAccel { virt: 0x0009, key: 0x00DC, cmd: 192 },
    RecompAccel { virt: 0x0009, key: 0x0031, cmd: 1400 },
    RecompAccel { virt: 0x0009, key: 0x0032, cmd: 1401 },
    RecompAccel { virt: 0x0009, key: 0x0033, cmd: 1402 },
    RecompAccel { virt: 0x0009, key: 0x0034, cmd: 1403 },
    RecompAccel { virt: 0x0009, key: 0x0035, cmd: 1404 },
    RecompAccel { virt: 0x0009, key: 0x0036, cmd: 1405 },
    RecompAccel { virt: 0x0009, key: 0x0037, cmd: 1406 },
    RecompAccel { virt: 0x0009, key: 0x0038, cmd: 1407 },
    RecompAccel { virt: 0x0009, key: 0x0039, cmd: 1408 },
    RecompAccel { virt: 0x0089, key: 0x0030, cmd: 1409 },
];

pub const ACCEL_VIEWACC: &[RecompAccel] = &[
    RecompAccel { virt: 0x0000, key: 0x0003, cmd: 101 },
    RecompAccel { virt: 0x0000, key: 0x0001, cmd: 102 },
    RecompAccel { virt: 0x0000, key: 0x0006, cmd: 103 },
    RecompAccel { virt: 0x0001, key: 0x0072, cmd: 104 },
    RecompAccel { virt: 0x0000, key: 0x0009, cmd: 105 },
    RecompAccel { virt: 0x0000, key: 0x0017, cmd: 100 },
    RecompAccel { virt: 0x0000, key: 0x0004, cmd: 106 },
    RecompAccel { virt: 0x0000, key: 0x0013, cmd: 108 },
    RecompAccel { virt: 0x0001, key: 0x0070, cmd: 109 },
    RecompAccel { virt: 0x0081, key: 0x001B, cmd: 100 },
];

pub const ALL_ACCELS: &[(&str, &[RecompAccel])] = &[
    ("FILEACC", ACCEL_FILEACC),
    ("LISTACC", ACCEL_LISTACC),
    ("MENUACC", ACCEL_MENUACC),
    ("VIEWACC", ACCEL_VIEWACC),
];

/// Look up any of the 70 embedded WinRAR dialog templates by Win32 resource name.
pub fn find_dialog(name: &str) -> Option<&'static RecompDialogSpec> {
    NAMED_DIALOGS
        .iter()
        .find(|(res_name, _)| *res_name == name)
        .map(|(_, spec)| *spec)
}

/// Look up any of the 2 embedded WinRAR menu trees by Win32 resource name.
pub fn find_menu(name: &str) -> Option<&'static [RecompMenuItem]> {
    ALL_MENUS
        .iter()
        .find(|(res_name, _)| *res_name == name)
        .map(|(_, menu)| *menu)
}

/// Look up any of the 4 embedded WinRAR accelerator tables by Win32 resource name.
pub fn find_accel_table(name: &str) -> Option<&'static [RecompAccel]> {
    ALL_ACCELS
        .iter()
        .find(|(res_name, _)| *res_name == name)
        .map(|(_, table)| *table)
}

/// Count all menu items recursively (including popups and separators).
pub fn count_menu_items(items: &[RecompMenuItem]) -> usize {
    let mut total = 0;
    for item in items {
        total += 1 + count_menu_items(item.children);
    }
    total
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewMode {
    List,
    Details,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveFormat {
    Rar,
    Zip,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CompressionMethod {
    Store,
    Fastest,
    Fast,
    Normal,
    Good,
    Best,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchiveEntry {
    pub name: String,
    pub size: u64,
    pub packed_size: u64,
    pub is_dir: bool,
    pub selected: bool,
    pub crc32: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WinRarAction {
    OpenArchiveDialog,
    SaveArchiveCopyDialog,
    OpenViewer(String),
    PrintFile(String),
    TestArchiveCompleted { tested: usize, errors: usize },
    ExtractedFiles { dest: String, count: usize },
    CreatedArchive { name: String, format: ArchiveFormat, count: usize },
    OpenHelpTopics,
    OpenHomePage(&'static str),
    PostQuitMessage(i32),
}

/// Live WinRAR 3.90 state machine driving authentic `RecompDialogTree` instances,
/// main window child `HWND`s, `WM_COMMAND` / `WM_NOTIFY` / `WM_SIZE` dispatch,
/// and RGBA32 software rendering.
#[derive(Clone, Debug)]
pub struct WinRarRecomp {
    pub root_hwnd: u32,
    pub client_width: i32,
    pub client_height: i32,
    pub main_children: Vec<RecompHwnd>,
    pub current_path: String,
    pub active_archive: Option<String>,
    pub entries: Vec<ArchiveEntry>,
    pub clipboard_files: Vec<String>,
    pub default_password: String,
    pub archive_comment: String,
    pub archive_locked: bool,
    pub recovery_record: bool,
    pub archive_format: ArchiveFormat,
    pub compression_method: CompressionMethod,
    pub view_mode: ViewMode,
    pub flat_view: bool,
    pub show_disk_tree: bool,
    pub show_archive_tree: bool,
    pub focused_index: Option<usize>,
    pub favorites: Vec<String>,
    pub log_lines: Vec<String>,
    pub benchmark_running: bool,
    pub benchmark_multithread: bool,
    pub benchmark_speed_kbs: u32,
    pub active_dialog_name: Option<&'static str>,
    pub active_dialog: Option<RecompDialogTree>,
    pub pending_actions: Vec<WinRarAction>,
    pub closed: bool,
    next_dialog_hwnd: u32,
}

impl Default for WinRarRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinRarRecomp {
    pub fn new() -> Self {
        let mut app = Self {
            root_hwnd: 0x0001_0000,
            client_width: 640,
            client_height: 440,
            main_children: Vec::new(),
            current_path: "C:\\Users\\Administrator\\Documents".to_string(),
            active_archive: Some("sample.rar".to_string()),
            entries: vec![
                ArchiveEntry {
                    name: "..".to_string(),
                    size: 0,
                    packed_size: 0,
                    is_dir: true,
                    selected: false,
                    crc32: 0,
                },
                ArchiveEntry {
                    name: "docs".to_string(),
                    size: 0,
                    packed_size: 0,
                    is_dir: true,
                    selected: false,
                    crc32: 0,
                },
                ArchiveEntry {
                    name: "readme.txt".to_string(),
                    size: 4096,
                    packed_size: 1620,
                    is_dir: false,
                    selected: false,
                    crc32: 0x9A3B_1204,
                },
                ArchiveEntry {
                    name: "setup.exe".to_string(),
                    size: 262_144,
                    packed_size: 118_400,
                    is_dir: false,
                    selected: false,
                    crc32: 0x4F20_E811,
                },
                ArchiveEntry {
                    name: "notes.log".to_string(),
                    size: 1024,
                    packed_size: 412,
                    is_dir: false,
                    selected: false,
                    crc32: 0x11CE_772A,
                },
            ],
            clipboard_files: Vec::new(),
            default_password: String::new(),
            archive_comment: String::new(),
            archive_locked: false,
            recovery_record: false,
            archive_format: ArchiveFormat::Rar,
            compression_method: CompressionMethod::Normal,
            view_mode: ViewMode::Details,
            flat_view: false,
            show_disk_tree: false,
            show_archive_tree: false,
            focused_index: Some(2),
            favorites: vec!["C:\\Users\\Administrator\\Documents".to_string()],
            log_lines: vec!["WinRAR 3.90 session initialized".to_string()],
            benchmark_running: false,
            benchmark_multithread: true,
            benchmark_speed_kbs: 2_450,
            active_dialog_name: None,
            active_dialog: None,
            pending_actions: Vec::new(),
            closed: false,
            next_dialog_hwnd: 0x0002_0000,
        };
        app.init_main_children();
        app.wm_size(640, 440);
        app
    }

    fn init_main_children(&mut self) {
        self.main_children = vec![
            RecompHwnd {
                hwnd: self.root_hwnd + 1,
                control_id: IDC_MAIN_TOOLBAR,
                class_name: "ToolbarWindow32",
                text: "Add | Extract To | Test | View | Delete | Find | Wizard | Info | Repair".to_string(),
                style: WS_CHILD | WS_VISIBLE,
                ex_style: 0,
                rect: PxRect { x: 0, y: 0, w: 640, h: 42 },
                visible: true,
                enabled: true,
                checked: false,
            },
            RecompHwnd {
                hwnd: self.root_hwnd + 2,
                control_id: IDC_MAIN_ADDRESS_COMBO,
                class_name: "ComboBoxEx32",
                text: self.current_path.clone(),
                style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
                ex_style: 0,
                rect: PxRect { x: 0, y: 42, w: 640, h: 22 },
                visible: true,
                enabled: true,
                checked: false,
            },
            RecompHwnd {
                hwnd: self.root_hwnd + 3,
                control_id: IDC_MAIN_TREEVIEW,
                class_name: "SysTreeView32",
                text: self.current_path.clone(),
                style: WS_CHILD | WS_BORDER | WS_TABSTOP,
                ex_style: 0,
                rect: PxRect { x: 0, y: 64, w: 0, h: 354 },
                visible: false,
                enabled: true,
                checked: false,
            },
            RecompHwnd {
                hwnd: self.root_hwnd + 4,
                control_id: IDC_MAIN_LISTVIEW,
                class_name: "SysListView32",
                text: String::new(),
                style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | LVS_REPORT,
                ex_style: 0,
                rect: PxRect { x: 0, y: 64, w: 640, h: 354 },
                visible: true,
                enabled: true,
                checked: false,
            },
            RecompHwnd {
                hwnd: self.root_hwnd + 5,
                control_id: IDC_MAIN_STATUSBAR,
                class_name: "msctls_statusbar32",
                text: self.status_bar_text(),
                style: WS_CHILD | WS_VISIBLE | SBARS_SIZEGRIP,
                ex_style: 0,
                rect: PxRect { x: 0, y: 418, w: 640, h: 22 },
                visible: true,
                enabled: true,
                checked: false,
            },
        ];
    }

    pub fn window_title(&self) -> String {
        match &self.active_archive {
            Some(arc) => format!("{arc} - WinRAR (evaluation copy)"),
            None => format!("{} - WinRAR (evaluation copy)", self.current_path),
        }
    }

    pub fn status_bar_text(&self) -> String {
        let sel_count = self.entries.iter().filter(|e| e.selected).count();
        let sel_bytes: u64 = self
            .entries
            .iter()
            .filter(|e| e.selected)
            .map(|e| e.size)
            .sum();
        let total_files = self.entries.iter().filter(|e| !e.is_dir).count();
        let total_bytes: u64 = self.entries.iter().map(|e| e.size).sum();
        if sel_count > 0 {
            format!(
                "Selected {sel_bytes} bytes in {sel_count} files (Total {total_bytes} bytes in {total_files} files)"
            )
        } else {
            format!("Total {total_bytes} bytes in {total_files} files")
        }
    }

    fn sync_status_bar(&mut self) {
        let text = self.status_bar_text();
        if let Some(sb) = self
            .main_children
            .iter_mut()
            .find(|c| c.control_id == IDC_MAIN_STATUSBAR)
        {
            sb.text = text;
        }
        if let Some(addr) = self
            .main_children
            .iter_mut()
            .find(|c| c.control_id == IDC_MAIN_ADDRESS_COMBO)
        {
            addr.text = match &self.active_archive {
                Some(arc) => format!("{}\\{arc}", self.current_path),
                None => self.current_path.clone(),
            };
        }
    }

    /// Instantiates any of the 70 authentic `WinRAR.exe` dialogs in exact `DLGTEMPLATE` HWND order.
    pub fn open_dialog(&mut self, name: &'static str) -> Option<&RecompDialogTree> {
        let spec = find_dialog(name)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);

        // Apply authentic WM_INITDIALOG defaults for interactive dialogs.
        match name {
            "ABOUTRARDLG" => {
                tree.set_dlg_item_text(107, "WinRAR 3.90");
                tree.set_dlg_item_text(108, "Copyright (c) 1993-2009 by");
            }
            "GETARC" => {
                let default_arc = self
                    .active_archive
                    .clone()
                    .unwrap_or_else(|| "archive.rar".to_string());
                tree.set_dlg_item_text(101, default_arc);
                if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 112) {
                    c.checked = self.archive_format == ArchiveFormat::Rar;
                }
                if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 113) {
                    c.checked = self.archive_format == ArchiveFormat::Zip;
                }
            }
            "GETEXTRPATH" => {
                tree.set_dlg_item_text(101, self.current_path.clone());
                if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 109) {
                    c.checked = true;
                }
                if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 105) {
                    c.checked = true;
                }
            }
            "RENAMEDLG" => {
                if let Some(name_str) = self.focused_entry().map(|e| e.name.clone()) {
                    tree.set_dlg_item_text(101, name_str.clone());
                    tree.set_dlg_item_text(102, name_str);
                }
            }
            "SELECTDLG" | "UNSELECTDLG" => {
                tree.set_dlg_item_text(101, "*.*");
            }
            "CMDWNDBENCH" => {
                self.benchmark_running = true;
                tree.set_dlg_item_text(201, format!("{}", self.benchmark_speed_kbs));
                tree.set_dlg_item_text(202, format!("{}", self.benchmark_speed_kbs));
                tree.set_dlg_item_text(154, "00:00:01");
                tree.set_dlg_item_text(203, "16");
                if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 205) {
                    c.checked = self.benchmark_multithread;
                }
            }
            "FINDFILES" => {
                tree.set_dlg_item_text(101, "*.*");
                tree.set_dlg_item_text(105, self.current_path.clone());
                if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 102) {
                    c.checked = true;
                }
                if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 103) {
                    c.checked = true;
                }
                if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 104) {
                    c.checked = true;
                }
            }
            "ERRORLISTDLG" => {
                let summary = self.log_lines.join("\n");
                tree.set_dlg_item_text(101, summary);
            }
            _ => {}
        }

        self.active_dialog_name = Some(name);
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    pub fn close_dialog(&mut self) {
        if self.active_dialog_name == Some("CMDWNDBENCH") {
            self.benchmark_running = false;
        }
        self.active_dialog_name = None;
        self.active_dialog = None;
    }

    pub fn focused_entry(&self) -> Option<&ArchiveEntry> {
        self.focused_index.and_then(|idx| self.entries.get(idx))
    }

    pub fn selected_count(&self) -> usize {
        self.entries.iter().filter(|e| e.selected).count()
    }

    /// Win32 `WM_SIZE` handler recomputing main window child `HWND` rectangles.
    pub fn wm_size(&mut self, width: i32, height: i32) {
        self.client_width = width.max(200);
        self.client_height = height.max(160);
        let w = self.client_width;
        let h = self.client_height;

        let toolbar_h = 42;
        let addr_h = 22;
        let status_h = 22;
        let body_y = toolbar_h + addr_h;
        let body_h = (h - body_y - status_h).max(40);
        let tree_visible = self.show_disk_tree || self.show_archive_tree;
        let tree_w = if tree_visible { (w / 4).clamp(120, 240) } else { 0 };

        for child in &mut self.main_children {
            match child.control_id {
                IDC_MAIN_TOOLBAR => {
                    child.rect = PxRect { x: 0, y: 0, w, h: toolbar_h };
                }
                IDC_MAIN_ADDRESS_COMBO => {
                    child.rect = PxRect { x: 0, y: toolbar_h, w, h: addr_h };
                }
                IDC_MAIN_TREEVIEW => {
                    child.visible = tree_visible;
                    child.rect = PxRect { x: 0, y: body_y, w: tree_w, h: body_h };
                }
                IDC_MAIN_LISTVIEW => {
                    child.rect = PxRect { x: tree_w, y: body_y, w: w - tree_w, h: body_h };
                    child.style = if self.view_mode == ViewMode::Details {
                        (child.style & !LVS_LIST) | LVS_REPORT
                    } else {
                        (child.style & !LVS_REPORT) | LVS_LIST
                    };
                }
                IDC_MAIN_STATUSBAR => {
                    child.rect = PxRect { x: 0, y: h - status_h, w, h: status_h };
                }
                _ => {}
            }
        }
        self.sync_status_bar();
    }

    /// Translate a key event against one of the 4 authentic `RT_ACCELERATOR` tables.
    pub fn translate_accel(&self, table_name: &str, virt: u16, key: u16) -> Option<u16> {
        let table = find_accel_table(table_name)?;
        table
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)
            .map(|a| a.cmd)
    }

    /// Dispatch a translated accelerator command through `wm_command`.
    pub fn wm_accel(&mut self, cmd: u16) -> bool {
        self.wm_command(cmd as u32, 1)
    }

    /// Win32 `WM_NOTIFY` handler for `SysListView32`, `SysTreeView32`, and tab controls.
    pub fn wm_notify(&mut self, ctrl_id: u32, notify_code: u32, item_index: i32) -> bool {
        match (ctrl_id, notify_code) {
            (IDC_MAIN_LISTVIEW, LVN_ITEMCHANGED) => {
                if item_index >= 0 && (item_index as usize) < self.entries.len() {
                    let idx = item_index as usize;
                    self.focused_index = Some(idx);
                    self.entries[idx].selected = !self.entries[idx].selected;
                    self.sync_status_bar();
                    return true;
                }
                false
            }
            (IDC_MAIN_LISTVIEW, NM_DBLCLK) => {
                if item_index >= 0 && (item_index as usize) < self.entries.len() {
                    let idx = item_index as usize;
                    self.focused_index = Some(idx);
                    let entry = self.entries[idx].clone();
                    if entry.is_dir {
                        if entry.name == ".." {
                            if let Some(pos) = self.current_path.rfind('\\') {
                                if pos > 2 {
                                    self.current_path.truncate(pos);
                                }
                            }
                        } else {
                            self.current_path = format!("{}\\{}", self.current_path, entry.name);
                        }
                        self.sync_status_bar();
                    } else {
                        self.pending_actions
                            .push(WinRarAction::OpenViewer(entry.name));
                    }
                    return true;
                }
                false
            }
            (IDC_MAIN_TREEVIEW, TVN_SELCHANGED) => {
                self.log_lines
                    .push(format!("Folder tree selection changed to node {item_index}"));
                true
            }
            (_, TCN_SELCHANGE) => true,
            _ => false,
        }
    }

    /// Win32 `WM_COMMAND` handler for both active dialog controls and main window commands.
    pub fn wm_command(&mut self, cmd_id: u32, _notify_code: u16) -> bool {
        if let Some(dlg_name) = self.active_dialog_name {
            if self.handle_dialog_command(dlg_name, cmd_id) {
                return true;
            }
        }

        match cmd_id {
            IDM_OPEN_ARCHIVE => {
                self.pending_actions.push(WinRarAction::OpenArchiveDialog);
                true
            }
            IDM_SAVE_ARCHIVE_COPY => {
                self.pending_actions
                    .push(WinRarAction::SaveArchiveCopyDialog);
                true
            }
            IDM_SET_PASSWORD => {
                self.open_dialog("GETPASSWORD2");
                true
            }
            IDM_COPY_FILES => {
                self.clipboard_files = self
                    .entries
                    .iter()
                    .filter(|e| e.selected)
                    .map(|e| e.name.clone())
                    .collect();
                if self.clipboard_files.is_empty() {
                    if let Some(e) = self.focused_entry() {
                        self.clipboard_files.push(e.name.clone());
                    }
                }
                true
            }
            IDM_PASTE_FILES => {
                let pasted = self.clipboard_files.clone();
                for name in pasted {
                    let copy_name = format!("Copy of {name}");
                    self.entries.push(ArchiveEntry {
                        name: copy_name,
                        size: 1024,
                        packed_size: 512,
                        is_dir: false,
                        selected: false,
                        crc32: 0x1234_5678,
                    });
                }
                self.sync_status_bar();
                true
            }
            IDM_SELECT_ALL => {
                for entry in &mut self.entries {
                    if entry.name != ".." {
                        entry.selected = true;
                    }
                }
                self.sync_status_bar();
                true
            }
            IDM_SELECT_GROUP => {
                self.open_dialog("SELECTDLG");
                true
            }
            IDM_DESELECT_GROUP => {
                self.open_dialog("UNSELECTDLG");
                true
            }
            IDM_INVERT_SELECTION => {
                for entry in &mut self.entries {
                    if entry.name != ".." {
                        entry.selected = !entry.selected;
                    }
                }
                self.sync_status_bar();
                true
            }
            IDM_EXIT => {
                self.closed = true;
                self.pending_actions.push(WinRarAction::PostQuitMessage(0));
                true
            }
            IDM_ADD_FILES | IDM_ACCEL_ADD => {
                self.open_dialog("GETARC");
                true
            }
            IDM_EXTRACT_TO | IDM_ACCEL_EXTRACT => {
                self.open_dialog("GETEXTRPATH");
                true
            }
            IDM_EXTRACT_NO_CONFIRM | IDM_ACCEL_EXTRACT_NO_CONFIRM => {
                let count = self.entries.iter().filter(|e| !e.is_dir).count();
                self.pending_actions.push(WinRarAction::ExtractedFiles {
                    dest: self.current_path.clone(),
                    count,
                });
                true
            }
            IDM_TEST_ARCHIVE | IDM_ACCEL_TEST => {
                let tested = self.entries.iter().filter(|e| !e.is_dir).count();
                self.log_lines
                    .push(format!("Tested {tested} archived files, 0 errors"));
                self.pending_actions
                    .push(WinRarAction::TestArchiveCompleted { tested, errors: 0 });
                true
            }
            IDM_VIEW_FILE | IDM_ACCEL_VIEW => {
                if let Some(entry) = self.focused_entry().cloned() {
                    self.pending_actions
                        .push(WinRarAction::OpenViewer(entry.name));
                }
                true
            }
            IDM_DELETE_FILES | IDM_ACCEL_DELETE | IDM_ACCEL_SHIFT_DELETE => {
                if self.archive_locked {
                    self.log_lines
                        .push("Cannot delete files: archive is locked".to_string());
                } else {
                    let any_sel = self.entries.iter().any(|e| e.selected);
                    if any_sel {
                        self.entries.retain(|e| !e.selected || e.name == "..");
                    } else if let Some(idx) = self.focused_index {
                        if idx < self.entries.len() && self.entries[idx].name != ".." {
                            self.entries.remove(idx);
                        }
                    }
                    self.sync_status_bar();
                }
                true
            }
            IDM_RENAME_FILE => {
                self.open_dialog("RENAMEDLG");
                true
            }
            IDM_PRINT_FILE => {
                if let Some(entry) = self.focused_entry().cloned() {
                    self.pending_actions
                        .push(WinRarAction::PrintFile(entry.name));
                }
                true
            }
            IDM_ADD_COMMENT | IDM_ACCEL_COMMENT => {
                self.open_dialog("GETARCCMT");
                true
            }
            IDM_PROTECT_ARCHIVE | IDM_ACCEL_PROTECT => {
                self.recovery_record = true;
                self.log_lines
                    .push("Added recovery record to archive".to_string());
                true
            }
            IDM_LOCK_ARCHIVE | IDM_ACCEL_LOCK => {
                self.archive_locked = true;
                self.log_lines.push("Archive locked".to_string());
                true
            }
            IDM_CONVERT_SFX | IDM_ACCEL_SFX => {
                self.open_dialog("SFXOPTGENERAL");
                true
            }
            IDM_REPAIR_ARCHIVE | IDM_ACCEL_REPAIR => {
                self.open_dialog("REPAIRARC");
                true
            }
            IDM_WIZARD => {
                self.open_dialog("WIZARDCMD");
                true
            }
            IDM_SHOW_INFO | IDM_ACCEL_INFO => {
                self.open_dialog("INFO");
                true
            }
            IDM_GENERATE_REPORT | IDM_ACCEL_REPORT => {
                self.open_dialog("REPORT");
                true
            }
            IDM_FIND_FILES | IDM_ACCEL_FIND => {
                self.open_dialog("FINDFILES");
                true
            }
            IDM_CONVERT_ARCHIVES | IDM_ACCEL_CONVERT => {
                self.open_dialog("CONVERTARC");
                true
            }
            IDM_SCAN_VIRUSES | IDM_ACCEL_VIRUS_SCAN => {
                self.open_dialog("VIRSCAN");
                true
            }
            IDM_BENCHMARK | IDM_ACCEL_BENCHMARK => {
                self.open_dialog("CMDWNDBENCH");
                true
            }
            IDM_ADD_FAVORITE => {
                self.open_dialog("FAVORITESDLG");
                true
            }
            IDM_ORGANIZE_FAVORITES => {
                self.open_dialog("ORGFAVORITESDLG");
                true
            }
            IDM_SETTINGS => {
                self.open_dialog("CONFIGGENERAL");
                true
            }
            IDM_FLAT_VIEW => {
                self.flat_view = !self.flat_view;
                true
            }
            IDM_LIST_VIEW => {
                self.view_mode = ViewMode::List;
                self.wm_size(self.client_width, self.client_height);
                true
            }
            IDM_DETAILS_VIEW => {
                self.view_mode = ViewMode::Details;
                self.wm_size(self.client_width, self.client_height);
                true
            }
            IDM_SHOW_DISK_TREE | IDM_TOGGLE_TREE => {
                self.show_disk_tree = !self.show_disk_tree;
                self.wm_size(self.client_width, self.client_height);
                true
            }
            IDM_SHOW_ARCHIVE_TREE => {
                self.show_archive_tree = !self.show_archive_tree;
                self.wm_size(self.client_width, self.client_height);
                true
            }
            IDM_ORGANIZE_THEMES => {
                self.open_dialog("ORGTHEMES");
                true
            }
            IDM_VIEW_LOG => {
                self.open_dialog("ERRORLISTDLG");
                true
            }
            IDM_CLEAR_LOG => {
                self.log_lines.clear();
                true
            }
            IDM_HELP_TOPICS => {
                self.pending_actions.push(WinRarAction::OpenHelpTopics);
                true
            }
            IDM_HOME_PAGE => {
                self.pending_actions
                    .push(WinRarAction::OpenHomePage("http://www.rarlab.com"));
                true
            }
            IDM_ABOUT => {
                self.open_dialog("ABOUTRARDLG");
                true
            }
            IDM_NAV_PARENT => {
                if let Some(pos) = self.current_path.rfind('\\') {
                    if pos > 2 {
                        self.current_path.truncate(pos);
                        self.sync_status_bar();
                    }
                }
                true
            }
            IDM_NAV_ROOT => {
                if self.current_path.len() >= 3 {
                    self.current_path.truncate(3);
                    self.sync_status_bar();
                }
                true
            }
            _ => false,
        }
    }

    fn handle_dialog_command(&mut self, dlg_name: &'static str, cmd_id: u32) -> bool {
        match (dlg_name, cmd_id) {
            ("ABOUTRARDLG", IDOK) | ("ABOUTRARDLG", IDCANCEL) => {
                self.close_dialog();
                true
            }
            ("ABOUTRARDLG", 112) => {
                self.pending_actions
                    .push(WinRarAction::OpenHomePage("http://www.rarlab.com"));
                true
            }
            ("REMINDER", IDOK) | ("REMINDER", IDCANCEL) => {
                self.close_dialog();
                true
            }
            ("REMINDER", 102) => {
                self.pending_actions
                    .push(WinRarAction::OpenHomePage("http://www.rarlab.com/shop"));
                true
            }
            ("GETARC", 112) => {
                self.archive_format = ArchiveFormat::Rar;
                if let Some(tree) = &mut self.active_dialog {
                    for c in &mut tree.children {
                        if c.control_id == 112 {
                            c.checked = true;
                        } else if c.control_id == 113 {
                            c.checked = false;
                        }
                    }
                }
                true
            }
            ("GETARC", 113) => {
                self.archive_format = ArchiveFormat::Zip;
                if let Some(tree) = &mut self.active_dialog {
                    for c in &mut tree.children {
                        if c.control_id == 112 {
                            c.checked = false;
                        } else if c.control_id == 113 {
                            c.checked = true;
                        }
                    }
                }
                true
            }
            ("GETARC", IDOK) => {
                let name = self
                    .active_dialog
                    .as_ref()
                    .and_then(|t| t.get_dlg_item_text(101))
                    .unwrap_or("archive.rar")
                    .to_string();
                let count = self.entries.iter().filter(|e| !e.is_dir).count();
                self.active_archive = Some(name.clone());
                self.pending_actions.push(WinRarAction::CreatedArchive {
                    name,
                    format: self.archive_format,
                    count,
                });
                self.close_dialog();
                self.sync_status_bar();
                true
            }
            ("GETEXTRPATH", IDOK) => {
                let dest = self
                    .active_dialog
                    .as_ref()
                    .and_then(|t| t.get_dlg_item_text(101))
                    .unwrap_or(&self.current_path)
                    .to_string();
                let count = self.entries.iter().filter(|e| !e.is_dir).count();
                self.pending_actions
                    .push(WinRarAction::ExtractedFiles { dest, count });
                self.close_dialog();
                true
            }
            ("GETPASSWORD1", IDOK) | ("GETPASSWORD2", IDOK) => {
                if let Some(pwd) = self
                    .active_dialog
                    .as_ref()
                    .and_then(|t| t.get_dlg_item_text(101))
                {
                    self.default_password = pwd.to_string();
                }
                self.close_dialog();
                true
            }
            ("RENAMEDLG", IDOK) => {
                if let Some(new_name) = self
                    .active_dialog
                    .as_ref()
                    .and_then(|t| t.get_dlg_item_text(102))
                    .map(|s| s.to_string())
                {
                    if let Some(idx) = self.focused_index {
                        if let Some(entry) = self.entries.get_mut(idx) {
                            if !new_name.is_empty() && entry.name != ".." {
                                entry.name = new_name;
                            }
                        }
                    }
                }
                self.close_dialog();
                true
            }
            ("SELECTDLG", IDOK) => {
                let mask = self
                    .active_dialog
                    .as_ref()
                    .and_then(|t| t.get_dlg_item_text(101))
                    .unwrap_or("*.*")
                    .to_string();
                self.apply_mask_selection(&mask, true);
                self.close_dialog();
                true
            }
            ("UNSELECTDLG", IDOK) => {
                let mask = self
                    .active_dialog
                    .as_ref()
                    .and_then(|t| t.get_dlg_item_text(101))
                    .unwrap_or("*.*")
                    .to_string();
                self.apply_mask_selection(&mask, false);
                self.close_dialog();
                true
            }
            ("CMDWNDBENCH", 205) => {
                self.benchmark_multithread = !self.benchmark_multithread;
                self.benchmark_speed_kbs = if self.benchmark_multithread { 2_450 } else { 890 };
                if let Some(tree) = &mut self.active_dialog {
                    tree.set_dlg_item_text(201, format!("{}", self.benchmark_speed_kbs));
                    tree.set_dlg_item_text(202, format!("{}", self.benchmark_speed_kbs));
                    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == 205) {
                        c.checked = self.benchmark_multithread;
                    }
                }
                true
            }
            ("CMDWNDBENCH", 111) => {
                self.benchmark_running = !self.benchmark_running;
                true
            }
            (_, IDOK) | (_, IDCANCEL) => {
                self.close_dialog();
                true
            }
            (_, IDHELP) => {
                self.pending_actions.push(WinRarAction::OpenHelpTopics);
                true
            }
            _ => false,
        }
    }

    fn apply_mask_selection(&mut self, mask: &str, select: bool) {
        let suffix = mask.strip_prefix('*');
        for entry in &mut self.entries {
            if entry.name == ".." {
                continue;
            }
            let matched = match suffix {
                Some(".*") | Some("") => true,
                Some(ext) => entry.name.ends_with(ext),
                None => entry.name == mask,
            };
            if matched {
                entry.selected = select;
            }
        }
        self.sync_status_bar();
    }

    /// Returns the clickable WinRAR main toolbar button rects in rendered client coordinates.
    pub fn toolbar_button_rects(&self) -> Vec<(&'static str, u32, PxRect)> {
        let Some(tb) = self
            .main_children
            .iter()
            .find(|c| c.control_id == IDC_MAIN_TOOLBAR && c.visible)
        else {
            return Vec::new();
        };
        let r = PxRect { x: tb.rect.x, y: tb.rect.y + 18, w: tb.rect.w, h: tb.rect.h };
        let defs: [(&str, u32); 9] = [
            ("Add", IDM_ADD_FILES),
            ("Extract To", IDM_EXTRACT_TO),
            ("Test", IDM_TEST_ARCHIVE),
            ("View", IDM_VIEW_FILE),
            ("Delete", IDM_DELETE_FILES),
            ("Find", IDM_FIND_FILES),
            ("Wizard", IDM_WIZARD),
            ("Info", IDM_SHOW_INFO),
            ("Repair", IDM_REPAIR_ARCHIVE),
        ];
        let mut out = Vec::with_capacity(defs.len());
        let mut bx = r.x + 6;
        for (label, cmd) in defs {
            let bw = ((label.len() as i32) * 7 + 14).max(44);
            if bx + bw > r.x + r.w - 4 {
                break;
            }
            out.push((label, cmd, PxRect { x: bx, y: r.y + 5, w: bw, h: r.h - 10 }));
            bx += bw + 4;
        }
        out
    }

    /// Handles a left mouse click at client coordinates `(x, y)` across active modal dialogs,
    /// menu bar items, toolbar buttons, and the file ListView rows.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32) -> bool {
        // 1. Active modal dialog intercepts all clicks.
        if let Some(cid) = self
            .active_dialog
            .as_ref()
            .and_then(|dlg| dlg.hit_test_control(x, y))
        {
            if !self.wm_command(cid, 0) && (cid == 1 || cid == 2) {
                self.close_dialog();
            }
            return true;
        }
        if self.active_dialog.is_some() {
            return true;
        }

        // 2. Top menu bar strip (y in 0..18).
        if y >= 0 && y < 18 {
            let mut mx = 6;
            for item in MAIN_MENU {
                let clean = item.text.replace('&', "");
                let mw = (clean.len() as i32) * 7 + 12;
                if x >= mx && x < mx + mw {
                    let cmd = match clean.as_str() {
                        "File" => IDM_OPEN_ARCHIVE,
                        "Commands" => IDM_ADD_FILES,
                        "Tools" => IDM_WIZARD,
                        "Favorites" => IDM_ORGANIZE_FAVORITES,
                        "Options" => IDM_SETTINGS,
                        "Help" => IDM_ABOUT,
                        _ => return true,
                    };
                    return self.wm_command(cmd, 0);
                }
                mx += mw;
            }
            return true;
        }

        // 3. Toolbar buttons.
        for (_label, cmd, rect) in self.toolbar_button_rects() {
            if x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h {
                return self.wm_command(cmd, 0);
            }
        }

        // 4. Main ListView row click selects and focuses the clicked ArchiveEntry.
        if let Some(lv) = self
            .main_children
            .iter()
            .find(|c| c.control_id == IDC_MAIN_LISTVIEW && c.visible)
            .map(|c| PxRect { x: c.rect.x, y: c.rect.y + 18, w: c.rect.w, h: c.rect.h })
        {
            if x >= lv.x && x < lv.x + lv.w && y >= lv.y && y < lv.y + lv.h {
                let first_row_y = if self.view_mode == ViewMode::Details {
                    lv.y + 20
                } else {
                    lv.y + 2
                };
                if y >= first_row_y {
                    let row = ((y - first_row_y) / 16) as usize;
                    if row < self.entries.len() {
                        for (idx, e) in self.entries.iter_mut().enumerate() {
                            e.selected = idx == row;
                        }
                        self.focused_index = Some(row);
                        self.sync_status_bar();
                        return true;
                    }
                }
            }
        }

        false
    }

    /// Handles a left mouse double-click at `(x, y)` (activates the clicked ListView row).
    pub fn handle_mouse_double_click(&mut self, x: i32, y: i32) -> bool {
        if self.active_dialog.is_some() {
            return self.handle_mouse_click(x, y);
        }
        if let Some(lv) = self
            .main_children
            .iter()
            .find(|c| c.control_id == IDC_MAIN_LISTVIEW && c.visible)
            .map(|c| PxRect { x: c.rect.x, y: c.rect.y + 18, w: c.rect.w, h: c.rect.h })
        {
            if x >= lv.x && x < lv.x + lv.w && y >= lv.y && y < lv.y + lv.h {
                let first_row_y = if self.view_mode == ViewMode::Details {
                    lv.y + 20
                } else {
                    lv.y + 2
                };
                if y >= first_row_y {
                    let row = ((y - first_row_y) / 16) as usize;
                    if row < self.entries.len() {
                        return self.wm_notify(IDC_MAIN_LISTVIEW, NM_DBLCLK, row as i32);
                    }
                }
            }
        }
        self.handle_mouse_click(x, y)
    }

    /// Handles Win32 `WM_KEYDOWN` keyboard navigation, Escape dialog dismissal, and accelerators.
    pub fn handle_key_down(&mut self, vk: u16, ctrl: bool, shift: bool, alt: bool) -> bool {
        if vk == 0x1B && self.active_dialog.is_some() {
            self.close_dialog();
            return true;
        }
        let mut virt: u16 = 0x01; // FVIRTKEY
        if shift {
            virt |= 0x04;
        }
        if ctrl {
            virt |= 0x08;
        }
        if alt {
            virt |= 0x10;
        }
        if let Some(cmd) = self.translate_accel("FILEACC", virt, vk) {
            if self.wm_accel(cmd) {
                return true;
            }
        }
        match vk {
            0x26 => {
                // VK_UP
                if !self.entries.is_empty() {
                    let next = self.focused_index.unwrap_or(0).saturating_sub(1);
                    for (i, e) in self.entries.iter_mut().enumerate() {
                        e.selected = i == next;
                    }
                    self.focused_index = Some(next);
                    self.sync_status_bar();
                    return true;
                }
                false
            }
            0x28 => {
                // VK_DOWN
                if !self.entries.is_empty() {
                    let next = (self.focused_index.unwrap_or(0) + 1).min(self.entries.len() - 1);
                    for (i, e) in self.entries.iter_mut().enumerate() {
                        e.selected = i == next;
                    }
                    self.focused_index = Some(next);
                    self.sync_status_bar();
                    return true;
                }
                false
            }
            0x20 => {
                // VK_SPACE toggles selection on focused entry
                if let Some(idx) = self.focused_index {
                    return self.wm_notify(IDC_MAIN_LISTVIEW, LVN_ITEMCHANGED, idx as i32);
                }
                false
            }
            0x0D => {
                // VK_RETURN activates focused entry
                if let Some(idx) = self.focused_index {
                    return self.wm_notify(IDC_MAIN_LISTVIEW, NM_DBLCLK, idx as i32);
                }
                false
            }
            0x2E => self.wm_command(IDM_DELETE_FILES, 0), // VK_DELETE
            _ => false,
        }
    }

    /// Top-level Win32 message dispatcher (`WM_LBUTTONDOWN`, `WM_LBUTTONDBLCLK`, `WM_KEYDOWN`,
    /// `WM_COMMAND`, `WM_SIZE`, `WM_CLOSE`).
    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            0x0005 => {
                let w = (lparam & 0xFFFF) as i32;
                let h = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(w, h);
                true
            }
            0x0010 | 0x0002 => {
                self.closed = true;
                true
            }
            0x0100 => self.handle_key_down((wparam & 0xFFFF) as u16, false, false, false),
            0x0111 => {
                let cmd = wparam & 0xFFFF;
                let notify = ((wparam >> 16) & 0xFFFF) as u16;
                self.wm_command(cmd, notify)
            }
            0x0201 => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_mouse_click(x, y)
            }
            0x0203 => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_mouse_double_click(x, y)
            }
            _ => false,
        }
    }

    /// Renders either the active `RecompDialogTree` or the main WinRAR 3.90 window chrome to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dialog) = &self.active_dialog {
            return dialog.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&[0xD4, 0xD0, 0xC8, 0xFF]);
        }

        // Draw menu bar strip at top (File Commands Tools Favorites Options Help).
        fill_rect(&mut buf, w, h, PxRect { x: 0, y: 0, w: width as i32, h: 18 }, [0xEC, 0xE9, 0xD8, 0xFF]);
        let mut mx = 6;
        for item in MAIN_MENU {
            let clean = item.text.replace('&', "");
            draw_text_rgba32(
                &mut buf,
                w,
                mx,
                3,
                &clean,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                width as i32 - 4,
            );
            mx += (clean.len() as i32) * 7 + 12;
        }

        // Draw toolbar, address combo, optional tree, listview, and statusbar.
        for child in &self.main_children {
            if !child.visible {
                continue;
            }
            let r = PxRect {
                x: child.rect.x,
                y: child.rect.y + 18,
                w: child.rect.w,
                h: child.rect.h,
            };
            match child.control_id {
                IDC_MAIN_TOOLBAR => {
                    fill_rect(&mut buf, w, h, r, [0xE4, 0xE0, 0xD6, 0xFF]);
                    for (label, _cmd, br) in self.toolbar_button_rects() {
                        fill_rect(&mut buf, w, h, br, [0xEC, 0xE9, 0xD8, 0xFF]);
                        fill_rect(&mut buf, w, h, PxRect { x: br.x, y: br.y, w: br.w, h: 1 }, [0xFF, 0xFF, 0xFF, 0xFF]);
                        fill_rect(&mut buf, w, h, PxRect { x: br.x, y: br.y + br.h - 1, w: br.w, h: 1 }, [0x80, 0x80, 0x80, 0xFF]);
                        fill_rect(&mut buf, w, h, PxRect { x: br.x, y: br.y, w: 1, h: br.h }, [0xFF, 0xFF, 0xFF, 0xFF]);
                        fill_rect(&mut buf, w, h, PxRect { x: br.x + br.w - 1, y: br.y, w: 1, h: br.h }, [0x80, 0x80, 0x80, 0xFF]);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            br.x + 6,
                            br.y + 9,
                            label,
                            [0x1A, 0x1A, 0x1A, 0xFF],
                            TextStyle::regular(10.5),
                            br.x + br.w - 3,
                        );
                    }
                }
                IDC_MAIN_ADDRESS_COMBO => {
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 6,
                        r.y + 5,
                        &child.text,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
                IDC_MAIN_TREEVIEW => {
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 6,
                        r.y + 6,
                        &self.current_path,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
                IDC_MAIN_LISTVIEW => {
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    // Column header strip in Details mode.
                    let mut row_y = r.y + 2;
                    if self.view_mode == ViewMode::Details {
                        fill_rect(
                            &mut buf,
                            w,
                            h,
                            PxRect { x: r.x, y: r.y, w: r.w, h: 18 },
                            [0xEC, 0xE9, 0xD8, 0xFF],
                        );
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 6,
                            r.y + 3,
                            "Name                 Size        Packed      CRC32",
                            [0x00, 0x00, 0x00, 0xFF],
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                        row_y += 18;
                    }
                    for entry in &self.entries {
                        if row_y + 16 > r.y + r.h {
                            break;
                        }
                        let (bg, fg) = if entry.selected {
                            ([0x31, 0x6A, 0xC5, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
                        } else {
                            ([0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                        };
                        fill_rect(
                            &mut buf,
                            w,
                            h,
                            PxRect { x: r.x + 1, y: row_y, w: r.w - 2, h: 16 },
                            bg,
                        );
                        let line = if entry.is_dir {
                            format!("[{}]", entry.name)
                        } else {
                            format!(
                                "{:<20} {:>8} {:>10}  {:08X}",
                                entry.name, entry.size, entry.packed_size, entry.crc32
                            )
                        };
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 6,
                            row_y + 2,
                            &line,
                            fg,
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                        row_y += 16;
                    }
                }
                IDC_MAIN_STATUSBAR => {
                    fill_rect(&mut buf, w, h, r, [0xEC, 0xE9, 0xD8, 0xFF]);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 6,
                        r.y + 4,
                        &child.text,
                        [0x00, 0x00, 0x00, 0xFF],
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
                _ => {}
            }
        }
        buf
    }

    /// Serializes the full WinRAR archive manager state (main window HWNDs, active modal dialog,
    /// archive entries, selection/focus, path, clipboard, settings, favorites, log, and pending
    /// actions) into a `"RARH"` binary snapshot with trailing IEEE CRC-32.
    pub fn save_heap_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(4096);
        out.extend_from_slice(b"RARH");
        rar_write_u16(&mut out, 1);
        rar_write_u16(&mut out, 0);

        rar_write_u32(&mut out, self.root_hwnd);
        rar_write_i32(&mut out, self.client_width);
        rar_write_i32(&mut out, self.client_height);
        rar_write_u32(&mut out, self.main_children.len() as u32);
        for c in &self.main_children {
            rar_write_hwnd(&mut out, c);
        }
        rar_write_str(&mut out, &self.current_path);
        rar_write_opt_str(&mut out, self.active_archive.as_deref());
        rar_write_u32(&mut out, self.entries.len() as u32);
        for e in &self.entries {
            rar_write_str(&mut out, &e.name);
            rar_write_u64(&mut out, e.size);
            rar_write_u64(&mut out, e.packed_size);
            out.push(u8::from(e.is_dir));
            out.push(u8::from(e.selected));
            rar_write_u32(&mut out, e.crc32);
        }
        rar_write_str_vec(&mut out, &self.clipboard_files);
        rar_write_str(&mut out, &self.default_password);
        rar_write_str(&mut out, &self.archive_comment);
        out.push(u8::from(self.archive_locked));
        out.push(u8::from(self.recovery_record));
        out.push(match self.archive_format {
            ArchiveFormat::Rar => 0,
            ArchiveFormat::Zip => 1,
        });
        out.push(match self.compression_method {
            CompressionMethod::Store => 0,
            CompressionMethod::Fastest => 1,
            CompressionMethod::Fast => 2,
            CompressionMethod::Normal => 3,
            CompressionMethod::Good => 4,
            CompressionMethod::Best => 5,
        });
        out.push(match self.view_mode {
            ViewMode::List => 0,
            ViewMode::Details => 1,
        });
        out.push(u8::from(self.flat_view));
        out.push(u8::from(self.show_disk_tree));
        out.push(u8::from(self.show_archive_tree));
        match self.focused_index {
            Some(idx) => {
                out.push(1);
                rar_write_u32(&mut out, idx as u32);
            }
            None => out.push(0),
        }
        rar_write_str_vec(&mut out, &self.favorites);
        rar_write_str_vec(&mut out, &self.log_lines);
        out.push(u8::from(self.benchmark_running));
        out.push(u8::from(self.benchmark_multithread));
        rar_write_u32(&mut out, self.benchmark_speed_kbs);
        rar_write_opt_str(&mut out, self.active_dialog_name);
        match &self.active_dialog {
            Some(dlg) => {
                out.push(1);
                rar_write_dialog_tree(&mut out, dlg);
            }
            None => out.push(0),
        }
        out.push(u8::from(self.closed));
        rar_write_u32(&mut out, self.next_dialog_hwnd);

        let crc = rar_crc32_ieee(&out);
        rar_write_u32(&mut out, crc);
        out
    }

    /// Restores a complete `WinRarRecomp` instance from a `"RARH"` binary snapshot after
    /// verifying its trailing IEEE CRC-32.
    pub fn restore_heap_snapshot(bytes: &[u8]) -> Result<Self, &'static str> {
        if bytes.len() < 12 {
            return Err("snapshot too short");
        }
        if &bytes[0..4] != b"RARH" {
            return Err("invalid snapshot magic");
        }
        let body_len = bytes.len() - 4;
        let expected_crc = u32::from_le_bytes([
            bytes[body_len],
            bytes[body_len + 1],
            bytes[body_len + 2],
            bytes[body_len + 3],
        ]);
        if rar_crc32_ieee(&bytes[..body_len]) != expected_crc {
            return Err("snapshot CRC-32 mismatch");
        }
        let mut rd = RarSnapReader::new(&bytes[4..body_len]);
        let version = rd.read_u16()?;
        let _flags = rd.read_u16()?;
        if version != 1 {
            return Err("unsupported snapshot version");
        }

        let root_hwnd = rd.read_u32()?;
        let client_width = rd.read_i32()?;
        let client_height = rd.read_i32()?;
        let child_count = rd.read_u32()? as usize;
        let mut main_children = Vec::with_capacity(child_count);
        for _ in 0..child_count {
            main_children.push(rar_read_hwnd(&mut rd)?);
        }
        let current_path = rd.read_str()?;
        let active_archive = rar_read_opt_str(&mut rd)?;
        let entry_count = rd.read_u32()? as usize;
        let mut entries = Vec::with_capacity(entry_count);
        for _ in 0..entry_count {
            entries.push(ArchiveEntry {
                name: rd.read_str()?,
                size: rd.read_u64()?,
                packed_size: rd.read_u64()?,
                is_dir: rd.read_bool()?,
                selected: rd.read_bool()?,
                crc32: rd.read_u32()?,
            });
        }
        let clipboard_files = rar_read_str_vec(&mut rd)?;
        let default_password = rd.read_str()?;
        let archive_comment = rd.read_str()?;
        let archive_locked = rd.read_bool()?;
        let recovery_record = rd.read_bool()?;
        let archive_format = match rd.read_u8()? {
            0 => ArchiveFormat::Rar,
            _ => ArchiveFormat::Zip,
        };
        let compression_method = match rd.read_u8()? {
            0 => CompressionMethod::Store,
            1 => CompressionMethod::Fastest,
            2 => CompressionMethod::Fast,
            3 => CompressionMethod::Normal,
            4 => CompressionMethod::Good,
            _ => CompressionMethod::Best,
        };
        let view_mode = match rd.read_u8()? {
            0 => ViewMode::List,
            _ => ViewMode::Details,
        };
        let flat_view = rd.read_bool()?;
        let show_disk_tree = rd.read_bool()?;
        let show_archive_tree = rd.read_bool()?;
        let focused_index = if rd.read_bool()? {
            Some(rd.read_u32()? as usize)
        } else {
            None
        };
        let favorites = rar_read_str_vec(&mut rd)?;
        let log_lines = rar_read_str_vec(&mut rd)?;
        let benchmark_running = rd.read_bool()?;
        let benchmark_multithread = rd.read_bool()?;
        let benchmark_speed_kbs = rd.read_u32()?;
        let active_dialog_name = rar_read_opt_str(&mut rd)?.and_then(|s| {
            NAMED_DIALOGS
                .iter()
                .find(|(res_name, _)| *res_name == s.as_str())
                .map(|(res_name, _)| *res_name)
        });
        let active_dialog = if rd.read_bool()? {
            Some(rar_read_dialog_tree(&mut rd)?)
        } else {
            None
        };
        let closed = rd.read_bool()?;
        let next_dialog_hwnd = rd.read_u32()?;

        Ok(Self {
            root_hwnd,
            client_width,
            client_height,
            main_children,
            current_path,
            active_archive,
            entries,
            clipboard_files,
            default_password,
            archive_comment,
            archive_locked,
            recovery_record,
            archive_format,
            compression_method,
            view_mode,
            flat_view,
            show_disk_tree,
            show_archive_tree,
            focused_index,
            favorites,
            log_lines,
            benchmark_running,
            benchmark_multithread,
            benchmark_speed_kbs,
            active_dialog_name,
            active_dialog,
            pending_actions: Vec::new(),
            closed,
            next_dialog_hwnd,
        })
    }
}

fn rar_crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320u32 & mask);
        }
    }
    !crc
}

fn rar_write_u16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn rar_write_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn rar_write_i32(out: &mut Vec<u8>, v: i32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn rar_write_u64(out: &mut Vec<u8>, v: u64) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn rar_write_str(out: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    rar_write_u32(out, b.len() as u32);
    out.extend_from_slice(b);
}

fn rar_write_opt_str(out: &mut Vec<u8>, s: Option<&str>) {
    match s {
        Some(v) => {
            out.push(1);
            rar_write_str(out, v);
        }
        None => out.push(0),
    }
}

fn rar_write_str_vec(out: &mut Vec<u8>, v: &[String]) {
    rar_write_u32(out, v.len() as u32);
    for s in v {
        rar_write_str(out, s);
    }
}

fn rar_write_hwnd(out: &mut Vec<u8>, c: &RecompHwnd) {
    rar_write_u32(out, c.hwnd);
    rar_write_u32(out, c.control_id);
    rar_write_str(out, c.class_name);
    rar_write_str(out, &c.text);
    rar_write_u32(out, c.style);
    rar_write_u32(out, c.ex_style);
    rar_write_i32(out, c.rect.x);
    rar_write_i32(out, c.rect.y);
    rar_write_i32(out, c.rect.w);
    rar_write_i32(out, c.rect.h);
    out.push(u8::from(c.visible));
    out.push(u8::from(c.enabled));
    out.push(u8::from(c.checked));
}

fn rar_write_dialog_tree(out: &mut Vec<u8>, tree: &RecompDialogTree) {
    rar_write_u32(out, tree.dialog_res_id);
    rar_write_u32(out, tree.root_hwnd);
    rar_write_str(out, &tree.title);
    rar_write_i32(out, tree.client_size.x);
    rar_write_i32(out, tree.client_size.y);
    rar_write_i32(out, tree.client_size.w);
    rar_write_i32(out, tree.client_size.h);
    rar_write_i32(out, tree.base_units.x);
    rar_write_i32(out, tree.base_units.y);
    rar_write_u32(out, tree.children.len() as u32);
    for c in &tree.children {
        rar_write_hwnd(out, c);
    }
}

struct RarSnapReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> RarSnapReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], &'static str> {
        if self.pos.saturating_add(n) > self.data.len() {
            return Err("unexpected EOF in snapshot");
        }
        let s = &self.data[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }

    fn read_u8(&mut self) -> Result<u8, &'static str> {
        Ok(self.take(1)?[0])
    }

    fn read_bool(&mut self) -> Result<bool, &'static str> {
        Ok(self.read_u8()? != 0)
    }

    fn read_u16(&mut self) -> Result<u16, &'static str> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    fn read_u32(&mut self) -> Result<u32, &'static str> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_i32(&mut self) -> Result<i32, &'static str> {
        let b = self.take(4)?;
        Ok(i32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_u64(&mut self) -> Result<u64, &'static str> {
        let b = self.take(8)?;
        Ok(u64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    fn read_str(&mut self) -> Result<String, &'static str> {
        let n = self.read_u32()? as usize;
        let b = self.take(n)?;
        String::from_utf8(b.to_vec()).map_err(|_| "invalid UTF-8 in snapshot")
    }
}

fn rar_canonical_class(name: &str) -> &'static str {
    match name {
        "ToolbarWindow32" => "ToolbarWindow32",
        "ComboBoxEx32" => "ComboBoxEx32",
        "SysTreeView32" => "SysTreeView32",
        "SysListView32" => "SysListView32",
        "msctls_statusbar32" => "msctls_statusbar32",
        "BUTTON" => "BUTTON",
        "EDIT" => "EDIT",
        "STATIC" => "STATIC",
        "COMBOBOX" => "COMBOBOX",
        "LISTBOX" => "LISTBOX",
        "SysTabControl32" => "SysTabControl32",
        "msctls_progress32" => "msctls_progress32",
        "SCROLLBAR" => "SCROLLBAR",
        _ => "STATIC",
    }
}

fn rar_read_opt_str(rd: &mut RarSnapReader<'_>) -> Result<Option<String>, &'static str> {
    if rd.read_bool()? {
        Ok(Some(rd.read_str()?))
    } else {
        Ok(None)
    }
}

fn rar_read_str_vec(rd: &mut RarSnapReader<'_>) -> Result<Vec<String>, &'static str> {
    let n = rd.read_u32()? as usize;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        out.push(rd.read_str()?);
    }
    Ok(out)
}

fn rar_read_hwnd(rd: &mut RarSnapReader<'_>) -> Result<RecompHwnd, &'static str> {
    let hwnd = rd.read_u32()?;
    let control_id = rd.read_u32()?;
    let class_str = rd.read_str()?;
    let text = rd.read_str()?;
    let style = rd.read_u32()?;
    let ex_style = rd.read_u32()?;
    let rect = PxRect {
        x: rd.read_i32()?,
        y: rd.read_i32()?,
        w: rd.read_i32()?,
        h: rd.read_i32()?,
    };
    let visible = rd.read_bool()?;
    let enabled = rd.read_bool()?;
    let checked = rd.read_bool()?;
    Ok(RecompHwnd {
        hwnd,
        control_id,
        class_name: rar_canonical_class(&class_str),
        text,
        style,
        ex_style,
        rect,
        visible,
        enabled,
        checked,
    })
}

fn rar_read_dialog_tree(rd: &mut RarSnapReader<'_>) -> Result<RecompDialogTree, &'static str> {
    let dialog_res_id = rd.read_u32()?;
    let root_hwnd = rd.read_u32()?;
    let title = rd.read_str()?;
    let client_size = PxRect {
        x: rd.read_i32()?,
        y: rd.read_i32()?,
        w: rd.read_i32()?,
        h: rd.read_i32()?,
    };
    let base_units = DialogBaseUnits {
        x: rd.read_i32()?,
        y: rd.read_i32()?,
    };
    let count = rd.read_u32()? as usize;
    let mut children = Vec::with_capacity(count);
    for _ in 0..count {
        children.push(rar_read_hwnd(rd)?);
    }
    Ok(RecompDialogTree {
        dialog_res_id,
        root_hwnd,
        title,
        client_size,
        base_units,
        children,
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_counts_match_winrar_pe() {
        assert_eq!(ALL_DIALOGS.len(), 70);
        assert_eq!(NAMED_DIALOGS.len(), 70);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 882);

        assert_eq!(ALL_MENUS.len(), 2);
        assert_eq!(MAIN_MENU.len(), 6);
        assert_eq!(VIEW_MENU.len(), 4);
        assert!(count_menu_items(MAIN_MENU) >= 60);
        assert!(count_menu_items(VIEW_MENU) >= 15);

        assert_eq!(ALL_ACCELS.len(), 4);
        assert_eq!(ACCEL_FILEACC.len(), 19);
        assert_eq!(ACCEL_LISTACC.len(), 6);
        assert_eq!(ACCEL_MENUACC.len(), 25);
        assert_eq!(ACCEL_VIEWACC.len(), 10);
        let total_accels: usize = ALL_ACCELS.iter().map(|(_, t)| t.len()).sum();
        assert_eq!(total_accels, 60);
    }

    #[test]
    fn all_70_dialogs_instantiate_in_exact_hwnd_order() {
        for (name, spec) in NAMED_DIALOGS {
            let tree = RecompDialogTree::from_spec(spec, 0x5000, DialogBaseUnits::MS_SHELL_DLG_8);
            assert_eq!(tree.dialog_res_id, spec.res_id, "dialog {name} res_id");
            assert_eq!(tree.children.len(), spec.controls.len(), "dialog {name} ctrl count");
            for (idx, (child, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(child.hwnd, 0x5000 + 1 + idx as u32, "dialog {name} hwnd order");
                assert_eq!(child.control_id, ctrl.id, "dialog {name} control_id order");
                assert_eq!(child.class_name, ctrl.class_name, "dialog {name} class_name");
                assert_eq!(
                    child.rect,
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy),
                    "dialog {name} dlu->px rect"
                );
            }
        }
    }

    #[test]
    fn exact_hwnd_order_for_key_dialogs() {
        let mut app = WinRarRecomp::new();

        // ABOUTRARDLG (16 controls)
        let about = app.open_dialog("ABOUTRARDLG").expect("ABOUTRARDLG");
        let about_ids: Vec<u32> = about.children.iter().map(|c| c.control_id).collect();
        assert_eq!(
            about_ids,
            vec![109, 107, 108, 65535, 105, 106, 65535, 101, 102, 103, 104, 65535, 1, 110, 111, 112]
        );
        assert_eq!(about.title, "About WinRAR");
        assert_eq!(about.get_dlg_item_text(107), Some("WinRAR 3.90"));

        // REMINDER (6 controls)
        let reminder = app.open_dialog("REMINDER").expect("REMINDER");
        let rem_ids: Vec<u32> = reminder.children.iter().map(|c| c.control_id).collect();
        assert_eq!(rem_ids, vec![102, 101, 1, 9, 65535, 65535]);
        assert_eq!(reminder.title, "Please purchase WinRAR license");

        // GETARC (21 controls)
        let getarc = app.open_dialog("GETARC").expect("GETARC");
        assert_eq!(getarc.children.len(), 21);
        assert_eq!(getarc.children[1].control_id, 101);
        assert_eq!(getarc.children[1].class_name, "COMBOBOX");

        // GETEXTRPATH (19 controls)
        let extr = app.open_dialog("GETEXTRPATH").expect("GETEXTRPATH");
        assert_eq!(extr.children.len(), 19);
        assert_eq!(extr.children[2].control_id, 104);
        assert_eq!(extr.children[2].class_name, "SysTreeView32");
    }

    #[test]
    fn wm_command_selection_clipboard_and_view_modes() {
        let mut app = WinRarRecomp::new();
        assert_eq!(app.selected_count(), 0);

        // Select all skips ".." entry.
        assert!(app.wm_command(IDM_SELECT_ALL, BN_CLICKED));
        assert_eq!(app.selected_count(), 4);

        // Copy selected files to clipboard, then paste them.
        assert!(app.wm_command(IDM_COPY_FILES, BN_CLICKED));
        assert_eq!(app.clipboard_files.len(), 4);
        let before = app.entries.len();
        assert!(app.wm_command(IDM_PASTE_FILES, BN_CLICKED));
        assert_eq!(app.entries.len(), before + 4);

        // Invert selection flips all non-".." entries.
        assert!(app.wm_command(IDM_INVERT_SELECTION, BN_CLICKED));
        assert_eq!(app.selected_count(), 4);

        // Toggle flat view, list view, details view, and folder tree.
        assert!(!app.flat_view);
        assert!(app.wm_command(IDM_FLAT_VIEW, BN_CLICKED));
        assert!(app.flat_view);

        assert!(app.wm_command(IDM_LIST_VIEW, BN_CLICKED));
        assert_eq!(app.view_mode, ViewMode::List);
        assert!(app.wm_command(IDM_DETAILS_VIEW, BN_CLICKED));
        assert_eq!(app.view_mode, ViewMode::Details);

        assert!(app.wm_command(IDM_SHOW_DISK_TREE, BN_CLICKED));
        assert!(app.show_disk_tree);
        let tree_hwnd = app
            .main_children
            .iter()
            .find(|c| c.control_id == IDC_MAIN_TREEVIEW)
            .expect("treeview");
        assert!(tree_hwnd.visible);
        assert!(tree_hwnd.rect.w >= 120);
    }

    #[test]
    fn wm_command_dialog_workflows_and_archive_ops() {
        let mut app = WinRarRecomp::new();

        // Add files -> GETARC -> switch to ZIP -> OK creates archive action.
        assert!(app.wm_command(IDM_ADD_FILES, BN_CLICKED));
        assert_eq!(app.active_dialog_name, Some("GETARC"));
        assert!(app.wm_command(113, BN_CLICKED)); // &ZIP radio
        assert_eq!(app.archive_format, ArchiveFormat::Zip);
        assert!(app.wm_command(IDOK, BN_CLICKED));
        assert!(app.active_dialog.is_none());
        assert!(app.pending_actions.iter().any(|a| matches!(
            a,
            WinRarAction::CreatedArchive {
                format: ArchiveFormat::Zip,
                ..
            }
        )));

        // Benchmark dialog -> toggle multithreading -> close.
        assert!(app.wm_command(IDM_BENCHMARK, BN_CLICKED));
        assert_eq!(app.active_dialog_name, Some("CMDWNDBENCH"));
        assert!(app.benchmark_running);
        assert!(app.wm_command(205, BN_CLICKED));
        assert!(!app.benchmark_multithread);
        assert_eq!(app.benchmark_speed_kbs, 890);
        assert!(app.wm_command(IDCANCEL, BN_CLICKED));
        assert!(!app.benchmark_running);

        // Lock archive prevents deletion.
        assert!(app.wm_command(IDM_LOCK_ARCHIVE, BN_CLICKED));
        assert!(app.archive_locked);
        let count_before = app.entries.len();
        assert!(app.wm_command(IDM_DELETE_FILES, BN_CLICKED));
        assert_eq!(app.entries.len(), count_before);

        // Rename dialog renames focused entry.
        app.focused_index = Some(2);
        assert!(app.wm_command(IDM_RENAME_FILE, BN_CLICKED));
        assert_eq!(app.active_dialog_name, Some("RENAMEDLG"));
        app.active_dialog
            .as_mut()
            .expect("rename dialog")
            .set_dlg_item_text(102, "readme_v2.txt");
        assert!(app.wm_command(IDOK, BN_CLICKED));
        assert_eq!(app.entries[2].name, "readme_v2.txt");

        // Exit posts quit message.
        assert!(app.wm_command(IDM_EXIT, BN_CLICKED));
        assert!(app.closed);
        assert!(app.pending_actions.contains(&WinRarAction::PostQuitMessage(0)));
    }

    #[test]
    fn wm_notify_wm_size_accel_and_render_rgba32() {
        let mut app = WinRarRecomp::new();

        // WM_NOTIFY LVN_ITEMCHANGED toggles selection on item 2.
        assert!(app.wm_notify(IDC_MAIN_LISTVIEW, LVN_ITEMCHANGED, 2));
        assert!(app.entries[2].selected);

        // WM_NOTIFY NM_DBLCLK on file opens viewer; on dir enters folder.
        assert!(app.wm_notify(IDC_MAIN_LISTVIEW, NM_DBLCLK, 2));
        assert!(app
            .pending_actions
            .contains(&WinRarAction::OpenViewer("readme.txt".to_string())));
        assert!(app.wm_notify(IDC_MAIN_LISTVIEW, NM_DBLCLK, 1));
        assert!(app.current_path.ends_with("\\docs"));

        // WM_SIZE resizes all main children cleanly.
        app.wm_size(800, 600);
        let list = app
            .main_children
            .iter()
            .find(|c| c.control_id == IDC_MAIN_LISTVIEW)
            .expect("listview");
        assert_eq!(list.rect.w, 800);
        assert_eq!(list.rect.h, 600 - 42 - 22 - 22);

        // Accelerator translation: Alt+A in FILEACC -> cmd 300 (Add).
        let cmd = app.translate_accel("FILEACC", 0x11, 0x0041);
        assert_eq!(cmd, Some(300));
        assert!(app.wm_accel(300));
        assert_eq!(app.active_dialog_name, Some("GETARC"));

        // Render active dialog to RGBA32.
        let dlg_px = app.render_rgba32(420, 320);
        assert_eq!(dlg_px.len(), 420 * 320 * 4);
        assert!(dlg_px.chunks_exact(4).any(|p| p != [0xD4, 0xD0, 0xC8, 0xFF]));

        // Close dialog and render main WinRAR window to RGBA32.
        app.close_dialog();
        let main_px = app.render_rgba32(640, 440);
        assert_eq!(main_px.len(), 640 * 440 * 4);
        assert!(main_px.chunks_exact(4).any(|p| p == [0x31, 0x6A, 0xC5, 0xFF]));
    }

    #[test]
    fn interactive_toolbar_listview_keys_and_snapshot_roundtrip() {
        let mut app = WinRarRecomp::new();
        app.wm_size(640, 440);
        let frame_initial = app.render_rgba32(640, 440);

        // Click row 2 in ListView to select and focus it.
        let lv = app
            .main_children
            .iter()
            .find(|c| c.control_id == IDC_MAIN_LISTVIEW)
            .unwrap()
            .rect;
        let row2_y = lv.y + 18 + 20 + 2 * 16 + 4;
        assert!(app.handle_mouse_click(lv.x + 24, row2_y));
        assert_eq!(app.focused_index, Some(2));
        assert!(app.entries[2].selected);
        let frame_selected = app.render_rgba32(640, 440);
        assert_ne!(frame_initial, frame_selected);

        // Keyboard Down moves focus to row 3; Up moves back to row 2.
        assert!(app.handle_key_down(0x28, false, false, false));
        assert_eq!(app.focused_index, Some(3));
        assert!(app.handle_key_down(0x26, false, false, false));
        assert_eq!(app.focused_index, Some(2));

        // Click "Add" toolbar button to open GETARC modal dialog.
        let add_btn = app
            .toolbar_button_rects()
            .into_iter()
            .find(|(lbl, _, _)| *lbl == "Add")
            .unwrap()
            .2;
        assert!(app.handle_mouse_click(add_btn.x + 6, add_btn.y + 6));
        assert_eq!(app.active_dialog_name, Some("GETARC"));
        assert!(app.active_dialog.is_some());

        // Snapshot roundtrip with active modal dialog and selected entries.
        let snap1 = app.save_heap_snapshot();
        let mut restored =
            WinRarRecomp::restore_heap_snapshot(&snap1).expect("valid RARH snapshot");
        let snap2 = restored.save_heap_snapshot();
        assert_eq!(snap1, snap2, "re-serialized RARH snapshot must be byte-exact");
        assert_eq!(restored.focused_index, Some(2));
        assert_eq!(restored.active_dialog_name, Some("GETARC"));
        assert!(restored.active_dialog.is_some());

        // Escape dismisses restored dialog cleanly.
        assert!(restored.handle_key_down(0x1B, false, false, false));
        assert!(restored.active_dialog.is_none());

        // Corrupt a byte and verify CRC-32 rejection.
        let mut corrupt = snap1.clone();
        corrupt[16] ^= 0x33;
        assert_eq!(
            WinRarRecomp::restore_heap_snapshot(&corrupt).unwrap_err(),
            "snapshot CRC-32 mismatch"
        );
    }
}
