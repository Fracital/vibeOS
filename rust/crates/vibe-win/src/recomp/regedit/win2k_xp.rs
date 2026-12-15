//! Reassembled Windows 2000/XP Registry Editor (`regedit.exe`).
//!
//! All 24 `RT_DIALOG` templates (182 controls), 6 `RT_MENU` trees, 11 `RT_ACCELERATOR`
//! entries, and 269 `RT_STRING` entries are embedded verbatim from the authentic
//! Windows XP x86 `regedit.exe` `.rsrc` section. Window and dialog procedures
//! (`WinMain`, `RegEditWndProc`, `RegEdit_OnCreate`, `RegEdit_OnCommand`,
//! `RegEdit_OnKeyTreeCommand`, `RegEdit_OnValueListCommand`, `RegEdit_ResizeWindow`,
//! `EditStringValueDlgProc`, `EditDwordValueDlgProc`, `EditBinaryValueDlgProc`,
//! `RegFindDlgProc`, `RegAddFavoriteDlgProc`, `RegRemoveFavoriteDlgProc`) are
//! reassembled directly from the IDA Pro decompilation.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 resource/message/command identifiers
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "regedit.exe";
pub const PE_BYTES: usize = 146_432;
pub const PE_ENTRY_RVA: u32 = 0x1_691E;
pub const REGEDIT_CLASS_NAME: &str = "RegEdit_RegEdit";
pub const HEXEDIT_CLASS_NAME: &str = "HEX";

// Win32 window and dialog messages handled in RegEditWndProc / DlgProcs
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_INITMENU: u32 = 0x0116;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_MENUSELECT: u32 = 0x011F;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_DROPFILES: u32 = 0x0233;
pub const WM_USER_UPDATESTATUSBAR: u32 = 0x0401;

// Main window child control IDs created in RegEdit_OnCreate (exact HWND order)
pub const IDC_KEYTREE: u32 = 1;
pub const IDC_VALUELIST: u32 = 2;
pub const IDC_STATUSBAR: u32 = 3;

// RT_DIALOG resource IDs (all 24 dialogs)
pub const IDD_REGEXPORT: u32 = 100;
pub const IDD_EDITSTRINGVALUE: u32 = 102;
pub const IDD_EDITBINARYVALUE: u32 = 103;
pub const IDD_LOADHIVE: u32 = 104;
pub const IDD_REGPRINTABORT: u32 = 105;
pub const IDD_REGFIND: u32 = 106;
pub const IDD_REGDISCONNECT: u32 = 107;
pub const IDD_EXPORTRANGE: u32 = 108;
pub const IDD_REGFINDABORT: u32 = 109;
pub const IDD_REGPROGRESS: u32 = 110;
pub const IDD_EDITDWORDVALUE: u32 = 111;
pub const IDD_ADDFAVORITE: u32 = 112;
pub const IDD_REMOVEFAVORITE: u32 = 113;
pub const IDD_EDITMULTISTRING: u32 = 114;
pub const IDD_REGIMPORT: u32 = 115;
pub const IDD_RESOURCELIST: u32 = 116;
pub const IDD_RESOURCES: u32 = 1305;
pub const IDD_REQUIREMENTS_LIST: u32 = 1501;
pub const IDD_MEMORY: u32 = 1601;
pub const IDD_PORT: u32 = 1700;
pub const IDD_INTERRUPT: u32 = 1800;
pub const IDD_DMA: u32 = 1900;
pub const IDD_DISPLAYBINARY_2020: u32 = 2020;
pub const IDD_DISPLAYBINARY_2021: u32 = 2021;

// RT_MENU resource IDs (all 6 menus)
pub const IDM_REGEDIT: u32 = 103;
pub const IDM_KEY_CONTEXT: u32 = 104;
pub const IDM_VALUELIST_CONTEXT: u32 = 105;
pub const IDM_VALUELIST_NOITEM_CONTEXT: u32 = 106;
pub const IDM_COMPUTER_CONTEXT: u32 = 107;
pub const IDM_HEXEDIT_CONTEXT: u32 = 108;

// RT_ACCELERATOR resource ID
pub const IDA_REGEDIT: u32 = 100;

// Common dialog control IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_VALUENAME: u32 = 1000;
pub const IDC_VALUEDATA: u32 = 1001;
pub const IDC_HEXADECIMAL: u32 = 1002;
pub const IDC_DECIMAL: u32 = 1003;
pub const IDC_FINDWHAT: u32 = 1150;
pub const IDC_MATCHSTRINGONLY: u32 = 1151;
pub const IDC_LOOKAT_KEYS: u32 = 1152;
pub const IDC_LOOKAT_VALUES: u32 = 1153;
pub const IDC_LOOKAT_DATA: u32 = 1154;
pub const IDC_REMOTELIST: u32 = 1175;
pub const IDC_FAVORITENAME: u32 = 1190;
pub const IDC_FAVORITES_LIST: u32 = 1191;

// Authentic WM_COMMAND IDs dispatched in RegEdit_OnCommand / OnKeyTreeCommand / OnValueListCommand
pub const ID_CYCLEFOCUS: u16 = 640;
pub const ID_VIEW_REFRESH: u16 = 648;
pub const ID_REGISTRY_CONNECT: u16 = 657;
pub const ID_REGISTRY_IMPORT: u16 = 658;
pub const ID_REGISTRY_EXPORT: u16 = 659;
pub const ID_REGISTRY_PRINT: u16 = 660;
pub const ID_REGISTRY_EXIT: u16 = 661;
pub const ID_EDIT_FIND: u16 = 662;
pub const ID_EDIT_NEW_KEY: u16 = 663;
pub const ID_EDIT_NEW_STRINGVALUE: u16 = 664;
pub const ID_EDIT_NEW_BINARYVALUE: u16 = 665;
pub const ID_HELP_ABOUT: u16 = 667;
pub const ID_VIEW_STATUSBAR: u16 = 668;
pub const ID_VIEW_SPLIT: u16 = 670;
pub const ID_EDIT_FINDNEXT: u16 = 671;
pub const ID_HELP_TOPICS: u16 = 672;
pub const ID_EDIT_NEW_DWORDVALUE: u16 = 674;
pub const ID_EDIT_COPYKEYNAME: u16 = 675;
pub const ID_EDIT_NEW_MULTISTRINGVALUE: u16 = 676;
pub const ID_EDIT_NEW_EXPANDSTRINGVALUE: u16 = 677;
pub const ID_EDIT_PERMISSIONS: u16 = 678;
pub const ID_VIEW_DISPLAYBINARYDATA: u16 = 679;
pub const ID_REGISTRY_LOADHIVE: u16 = 680;
pub const ID_REGISTRY_UNLOADHIVE: u16 = 681;
pub const ID_REGISTRY_DISCONNECT: u16 = 768;
pub const ID_CONTEXTMENU: u16 = 896;
pub const ID_VALUELIST_MODIFY: u16 = 912;
pub const ID_EDIT_DELETE: u16 = 913;
pub const ID_EDIT_RENAME: u16 = 914;
pub const ID_KEYTREE_TOGGLE: u16 = 915;
pub const ID_VALUELIST_MODIFYBINARY: u16 = 917;
pub const ID_FAVORITES_REMOVEFAVORITE: u16 = 1280;
pub const ID_FAVORITES_ADDTOFAVORITES: u16 = 1281;
pub const ID_FAVORITES_FIRST: u16 = 1282;

// Key RT_STRING IDs
pub const IDS_APPNAME: u32 = 16;
pub const IDS_NAMECOLUMNLABEL: u32 = 17;
pub const IDS_DATACOLUMNLABEL: u32 = 18;
pub const IDS_MYCOMPUTER: u32 = 19;
pub const IDS_DEFAULTVALUE: u32 = 20;
pub const IDS_MODIFYBINARY: u32 = 21;
pub const IDS_EMPTYBINARY: u32 = 22;
pub const IDS_NEWKEYTEMPLATE: u32 = 23;
pub const IDS_NEWVALUETEMPLATE: u32 = 24;
pub const IDS_COLLAPSE: u32 = 25;
pub const IDS_MODIFY: u32 = 26;
pub const IDS_VALUENOTSET: u32 = 27;
pub const IDS_HELPFILENAME: u32 = 28;
pub const IDS_TYPECOLUMNLABEL: u32 = 31;

/// Extracted PE `RT_MENU` descriptor with its resource ID and root item slice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RecompMenuSpec {
    pub res_id: u32,
    pub items: &'static [RecompMenuItem],
}

// ---------------------------------------------------------------------------
// Synthetic main frame spec matching RegEdit_OnCreate child HWND creation order
// ---------------------------------------------------------------------------

pub const MAIN_FRAME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_KEYTREE,
        class_name: "SysTreeView32",
        text: "",
        style: 0x5001_001F,
        ex_style: 0x0000_0200,
        x: 0,
        y: 0,
        cx: 130,
        cy: 200,
    },
    RecompControlSpec {
        id: IDC_VALUELIST,
        class_name: "SysListView32",
        text: "",
        style: 0x5201_8A41,
        ex_style: 0x0000_0200,
        x: 134,
        y: 0,
        cx: 266,
        cy: 200,
    },
    RecompControlSpec {
        id: IDC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "My Computer",
        style: 0x5000_0110,
        ex_style: 0x0000_0000,
        x: 0,
        y: 200,
        cx: 400,
        cy: 14,
    },
];

pub const MAIN_FRAME_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: 0,
    title: "Registry Editor",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x10CF_0000,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 400,
    cy: 214,
    controls: MAIN_FRAME_CONTROLS,
};

// ---------------------------------------------------------------------------
// All 24 authentic RT_DIALOG templates (182 controls)
// ---------------------------------------------------------------------------

pub const DLG_REGEXPORT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1119, class_name: "STATIC", text: "", style: 0x48020000, ex_style: 0x00000000, x: 0, y: 0, cx: 264, cy: 131 },
    RecompControlSpec { id: 1283, class_name: "BUTTON", text: "Export range", style: 0x50000007, ex_style: 0x00000000, x: 4, y: 131, cx: 196, cy: 54 },
    RecompControlSpec { id: 1280, class_name: "BUTTON", text: "&All", style: 0x50030009, ex_style: 0x00000000, x: 12, y: 143, cx: 76, cy: 12 },
    RecompControlSpec { id: 1281, class_name: "BUTTON", text: "S&elected branch", style: 0x50000009, ex_style: 0x00000000, x: 12, y: 156, cx: 76, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Selected branch", style: 0x50020000, ex_style: 0x00000000, x: -1, y: -1, cx: 0, cy: 0 },
    RecompControlSpec { id: 1282, class_name: "EDIT", text: "", style: 0x50830080, ex_style: 0x00000000, x: 30, y: 169, cx: 162, cy: 12 },
];

pub const DLG_REGEXPORT: RecompDialogSpec = RecompDialogSpec {
    res_id: 100,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x54000444,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 264,
    cy: 191,
    controls: DLG_REGEXPORT_CONTROLS,
};

pub const DLG_EDITSTRINGVALUE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Value data:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 35, cx: 161, cy: 8 },
    RecompControlSpec { id: 1001, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 6, y: 46, cx: 240, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 142, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 196, y: 64, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Value &name:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 6, cx: 134, cy: 8 },
    RecompControlSpec { id: 1000, class_name: "EDIT", text: "", style: 0x50810880, ex_style: 0x00000000, x: 6, y: 17, cx: 240, cy: 12 },
];

pub const DLG_EDITSTRINGVALUE: RecompDialogSpec = RecompDialogSpec {
    res_id: 102,
    title: "Edit String",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 252,
    cy: 84,
    controls: DLG_EDITSTRINGVALUE_CONTROLS,
};

pub const DLG_EDITBINARYVALUE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Value data:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 33, cx: 220, cy: 8 },
    RecompControlSpec { id: 1001, class_name: "HEX", text: "", style: 0x50A10000, ex_style: 0x00000200, x: 6, y: 44, cx: 220, cy: 110 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 120, y: 158, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 176, y: 158, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Value &name:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 6, cx: 220, cy: 8 },
    RecompControlSpec { id: 1000, class_name: "EDIT", text: "", style: 0x50810880, ex_style: 0x00000000, x: 6, y: 17, cx: 220, cy: 12 },
];

pub const DLG_EDITBINARYVALUE: RecompDialogSpec = RecompDialogSpec {
    res_id: 103,
    title: "Edit Binary Value",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 232,
    cy: 178,
    controls: DLG_EDITBINARYVALUE_CONTROLS,
};

pub const DLG_LOADHIVE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Key Name:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 6, cx: 134, cy: 8 },
    RecompControlSpec { id: 1001, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 6, y: 17, cx: 240, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 142, y: 35, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 196, y: 35, cx: 50, cy: 14 },
];

pub const DLG_LOADHIVE: RecompDialogSpec = RecompDialogSpec {
    res_id: 104,
    title: "Load Hive",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 252,
    cy: 53,
    controls: DLG_LOADHIVE_CONTROLS,
};

pub const DLG_REGPRINTABORT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010001, ex_style: 0x00000000, x: 51, y: 28, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Printing the registry...", style: 0x50020001, ex_style: 0x00000000, x: 29, y: 10, cx: 93, cy: 8 },
];

pub const DLG_REGPRINTABORT: RecompDialogSpec = RecompDialogSpec {
    res_id: 105,
    title: "Print",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C801C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 154,
    cy: 49,
    controls: DLG_REGPRINTABORT_CONTROLS,
};

pub const DLG_REGFIND_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Fi&nd what:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 8, cx: 40, cy: 8 },
    RecompControlSpec { id: 1150, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 50, y: 6, cx: 150, cy: 14 },
    RecompControlSpec { id: 1152, class_name: "BUTTON", text: "&Keys", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 38, cx: 35, cy: 10 },
    RecompControlSpec { id: 1153, class_name: "BUTTON", text: "&Values", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 50, cx: 35, cy: 10 },
    RecompControlSpec { id: 1154, class_name: "BUTTON", text: "&Data", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 62, cx: 35, cy: 10 },
    RecompControlSpec { id: 1151, class_name: "BUTTON", text: "Match &whole string only", style: 0x50010003, ex_style: 0x00000000, x: 6, y: 80, cx: 109, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "&Find Next", style: 0x50010001, ex_style: 0x00000000, x: 208, y: 6, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 208, y: 24, cx: 50, cy: 14 },
    RecompControlSpec { id: 1160, class_name: "BUTTON", text: "Look at", style: 0x50000007, ex_style: 0x00000000, x: 6, y: 26, cx: 194, cy: 50 },
];

pub const DLG_REGFIND: RecompDialogSpec = RecompDialogSpec {
    res_id: 106,
    title: "Find",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 264,
    cy: 96,
    controls: DLG_REGFIND_CONTROLS,
};

pub const DLG_REGDISCONNECT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Computer name:", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 7, cx: 146, cy: 8 },
    RecompControlSpec { id: 1175, class_name: "SysListView32", text: "", style: 0x50814041, ex_style: 0x00000200, x: 7, y: 18, cx: 236, cy: 63 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 138, y: 90, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 193, y: 90, cx: 50, cy: 14 },
];

pub const DLG_REGDISCONNECT: RecompDialogSpec = RecompDialogSpec {
    res_id: 107,
    title: "Disconnect Network Registry",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 250,
    cy: 111,
    controls: DLG_REGDISCONNECT_CONTROLS,
};

pub const DLG_EXPORTRANGE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1072, class_name: "BUTTON", text: "Print range", style: 0x50020007, ex_style: 0x00000000, x: 0, y: 0, cx: 278, cy: 56 },
    RecompControlSpec { id: 1280, class_name: "BUTTON", text: "A&ll", style: 0x50030009, ex_style: 0x00000000, x: 8, y: 12, cx: 64, cy: 12 },
    RecompControlSpec { id: 1281, class_name: "BUTTON", text: "S&elected branch", style: 0x50000009, ex_style: 0x00000000, x: 8, y: 25, cx: 76, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Selected branch", style: 0x50020000, ex_style: 0x00000000, x: -1, y: -1, cx: 0, cy: 0 },
    RecompControlSpec { id: 1282, class_name: "EDIT", text: "", style: 0x50830080, ex_style: 0x00000000, x: 26, y: 38, cx: 238, cy: 12 },
];

pub const DLG_EXPORTRANGE: RecompDialogSpec = RecompDialogSpec {
    res_id: 108,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x50000440,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 288,
    cy: 178,
    controls: DLG_EXPORTRANGE_CONTROLS,
};

pub const DLG_REGFINDABORT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010001, ex_style: 0x00000000, x: 110, y: 40, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Searching the registry...", style: 0x50020000, ex_style: 0x00000000, x: 38, y: 16, cx: 84, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "#102", style: 0x50000003, ex_style: 0x00000000, x: 10, y: 10, cx: 18, cy: 20 },
];

pub const DLG_REGFINDABORT: RecompDialogSpec = RecompDialogSpec {
    res_id: 109,
    title: "Find",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C801C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 170,
    cy: 64,
    controls: DLG_REGFINDABORT_CONTROLS,
};

pub const DLG_REGPROGRESS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 101, class_name: "msctls_progress32", text: "", style: 0x50000000, ex_style: 0x00000000, x: 10, y: 40, cx: 220, cy: 9 },
    RecompControlSpec { id: 100, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 22, cx: 220, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "File:", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 10, cx: 24, cy: 8 },
];

pub const DLG_REGPROGRESS: RecompDialogSpec = RecompDialogSpec {
    res_id: 110,
    title: "Import Registry File",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C001C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 240,
    cy: 59,
    controls: DLG_REGPROGRESS_CONTROLS,
};

pub const DLG_EDITDWORDVALUE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Value data:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 35, cx: 61, cy: 8 },
    RecompControlSpec { id: 1001, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 6, y: 46, cx: 82, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Base", style: 0x50000007, ex_style: 0x00000000, x: 98, y: 35, cx: 108, cy: 39 },
    RecompControlSpec { id: 1002, class_name: "BUTTON", text: "&Hexadecimal", style: 0x50030009, ex_style: 0x00000000, x: 109, y: 46, cx: 60, cy: 10 },
    RecompControlSpec { id: 1003, class_name: "BUTTON", text: "&Decimal", style: 0x50000009, ex_style: 0x00000000, x: 109, y: 59, cx: 60, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50030001, ex_style: 0x00000000, x: 100, y: 81, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50030000, ex_style: 0x00000000, x: 156, y: 81, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Value &name:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 6, cx: 69, cy: 8 },
    RecompControlSpec { id: 1000, class_name: "EDIT", text: "", style: 0x50810880, ex_style: 0x00000000, x: 6, y: 17, cx: 200, cy: 12 },
];

pub const DLG_EDITDWORDVALUE: RecompDialogSpec = RecompDialogSpec {
    res_id: 111,
    title: "Edit DWORD Value",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 212,
    cy: 103,
    controls: DLG_EDITDWORDVALUE_CONTROLS,
};

pub const DLG_ADDFAVORITE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Favorite name:", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 15, cx: 75, cy: 8 },
    RecompControlSpec { id: 1190, class_name: "EDIT", text: "", style: 0x50810080, ex_style: 0x00000000, x: 7, y: 27, cx: 120, cy: 12 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 133, y: 7, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 133, y: 24, cx: 50, cy: 14 },
];

pub const DLG_ADDFAVORITE: RecompDialogSpec = RecompDialogSpec {
    res_id: 112,
    title: "Add to Favorites",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C801C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 191,
    cy: 65,
    controls: DLG_ADDFAVORITE_CONTROLS,
};

pub const DLG_REMOVEFAVORITE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 137, y: 7, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 137, y: 28, cx: 50, cy: 14 },
    RecompControlSpec { id: 1191, class_name: "LISTBOX", text: "", style: 0x50A1010B, ex_style: 0x00000000, x: 7, y: 23, cx: 121, cy: 72 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Select Favorite(s):", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 7, cx: 93, cy: 8 },
];

pub const DLG_REMOVEFAVORITE: RecompDialogSpec = RecompDialogSpec {
    res_id: 113,
    title: "Remove Favorites",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C800C4,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 194,
    cy: 103,
    controls: DLG_REMOVEFAVORITE_CONTROLS,
};

pub const DLG_EDITMULTISTRING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "&Value data:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 33, cx: 220, cy: 8 },
    RecompControlSpec { id: 1001, class_name: "EDIT", text: "", style: 0x50B110C4, ex_style: 0x00000000, x: 6, y: 44, cx: 220, cy: 110 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 120, y: 158, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 176, y: 158, cx: 50, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Value &name:", style: 0x50020000, ex_style: 0x00000000, x: 6, y: 6, cx: 220, cy: 8 },
    RecompControlSpec { id: 1000, class_name: "EDIT", text: "", style: 0x50810880, ex_style: 0x00000000, x: 6, y: 17, cx: 220, cy: 12 },
];

pub const DLG_EDITMULTISTRING: RecompDialogSpec = RecompDialogSpec {
    res_id: 114,
    title: "Edit Multi-String",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 232,
    cy: 178,
    controls: DLG_EDITMULTISTRING_CONTROLS,
};

pub const DLG_REGIMPORT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Select Computer:", style: 0x50020000, ex_style: 0x00000000, x: 7, y: 7, cx: 146, cy: 8 },
    RecompControlSpec { id: 102, class_name: "SysListView32", text: "", style: 0x50814041, ex_style: 0x00000200, x: 7, y: 18, cx: 236, cy: 63 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 138, y: 90, cx: 50, cy: 14 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 193, y: 90, cx: 50, cy: 14 },
];

pub const DLG_REGIMPORT: RecompDialogSpec = RecompDialogSpec {
    res_id: 115,
    title: "Import Registry File",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 250,
    cy: 111,
    controls: DLG_REGIMPORT_CONTROLS,
};

pub const DLG_RESOURCELIST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010000, ex_style: 0x00000000, x: 37, y: 96, cx: 40, cy: 14 },
    RecompControlSpec { id: 1203, class_name: "BUTTON", text: "Display...", style: 0x50010000, ex_style: 0x00000000, x: 93, y: 96, cx: 40, cy: 14 },
    RecompControlSpec { id: 1205, class_name: "ColumnListBox", text: "Bus Number;Interface Type", style: 0x50A10013, ex_style: 0x00000000, x: 10, y: 10, cx: 150, cy: 76 },
];

pub const DLG_RESOURCELIST: RecompDialogSpec = RecompDialogSpec {
    res_id: 116,
    title: "Resource Lists",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 170,
    cy: 120,
    controls: DLG_RESOURCELIST_CONTROLS,
};

pub const DLG_RESOURCES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 92, y: 288, cx: 40, cy: 14 },
    RecompControlSpec { id: 1204, class_name: "BUTTON", text: "&Data...", style: 0x58010000, ex_style: 0x00000000, x: 148, y: 288, cx: 40, cy: 14 },
    RecompControlSpec { id: 1306, class_name: "ColumnListBox", text: "Channel;Port", style: 0x50A10013, ex_style: 0x00000000, x: 10, y: 15, cx: 261, cy: 36 },
    RecompControlSpec { id: 1307, class_name: "ColumnListBox", text: "Vector;Level;Affinity;Type", style: 0x50A10013, ex_style: 0x00000000, x: 10, y: 63, cx: 261, cy: 36 },
    RecompControlSpec { id: 1308, class_name: "ColumnListBox", text: "Physical Address;Length;Access", style: 0x50A10013, ex_style: 0x00000000, x: 10, y: 111, cx: 261, cy: 36 },
    RecompControlSpec { id: 1309, class_name: "ColumnListBox", text: "Physical Address;Length;Type", style: 0x50A10013, ex_style: 0x00000000, x: 10, y: 159, cx: 261, cy: 36 },
    RecompControlSpec { id: 1304, class_name: "ColumnListBox", text: "Reserved1;Reserved2;Data Size", style: 0x50A10013, ex_style: 0x00000000, x: 10, y: 207, cx: 261, cy: 36 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "DMA:", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 5, cx: 20, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Interrupt:", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 53, cx: 35, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Memory:", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 101, cx: 28, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Port:", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 149, cx: 17, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Device Specific Data:", style: 0x50020000, ex_style: 0x00000000, x: 10, y: 197, cx: 74, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Share Disposition", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 244, cx: 125, cy: 39 },
    RecompControlSpec { id: 1310, class_name: "STATIC", text: "Undetermined", style: 0x58020000, ex_style: 0x00000000, x: 18, y: 255, cx: 46, cy: 8 },
    RecompControlSpec { id: 1311, class_name: "STATIC", text: "Shared", style: 0x58020000, ex_style: 0x00000000, x: 18, y: 265, cx: 24, cy: 8 },
    RecompControlSpec { id: 1312, class_name: "STATIC", text: "Device Exclusive", style: 0x58020000, ex_style: 0x00000000, x: 72, y: 255, cx: 58, cy: 8 },
    RecompControlSpec { id: 1313, class_name: "STATIC", text: "Driver Exclusive", style: 0x58020000, ex_style: 0x00000000, x: 72, y: 265, cx: 54, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Interface Type:", style: 0x50020002, ex_style: 0x00000000, x: 151, y: 245, cx: 51, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Bus Number:", style: 0x50020002, ex_style: 0x00000000, x: 151, y: 255, cx: 51, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Version:", style: 0x50020002, ex_style: 0x00000000, x: 151, y: 265, cx: 51, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Revision:", style: 0x50020002, ex_style: 0x00000000, x: 151, y: 275, cx: 51, cy: 8 },
    RecompControlSpec { id: 1303, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 205, y: 245, cx: 66, cy: 8 },
    RecompControlSpec { id: 1300, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 205, y: 255, cx: 66, cy: 8 },
    RecompControlSpec { id: 1301, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 205, y: 265, cx: 66, cy: 8 },
    RecompControlSpec { id: 1302, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 205, y: 275, cx: 66, cy: 8 },
];

pub const DLG_RESOURCES: RecompDialogSpec = RecompDialogSpec {
    res_id: 1305,
    title: "Resources",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 32,
    y: 24,
    cx: 281,
    cy: 308,
    controls: DLG_RESOURCES_CONTROLS,
};

pub const DLG_REQUIREMENTS_LIST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010000, ex_style: 0x00000000, x: 62, y: 115, cx: 40, cy: 14 },
    RecompControlSpec { id: 1506, class_name: "BUTTON", text: "Display...", style: 0x58010000, ex_style: 0x00000000, x: 118, y: 115, cx: 40, cy: 14 },
    RecompControlSpec { id: 1502, class_name: "ColumnListBox", text: "Alternative List;Resource List;Descriptor;Device Type", style: 0x50A10011, ex_style: 0x00000000, x: 10, y: 10, cx: 200, cy: 66 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Interface Type:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 80, cx: 51, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Bus Number:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 90, cx: 51, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Slot Number:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 100, cx: 51, cy: 8 },
    RecompControlSpec { id: 1503, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 64, y: 80, cx: 66, cy: 8 },
    RecompControlSpec { id: 1504, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 64, y: 90, cx: 66, cy: 8 },
    RecompControlSpec { id: 1505, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 64, y: 100, cx: 66, cy: 8 },
];

pub const DLG_REQUIREMENTS_LIST: RecompDialogSpec = RecompDialogSpec {
    res_id: 1501,
    title: "Requirements List",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 13,
    y: 15,
    cx: 220,
    cy: 135,
    controls: DLG_REQUIREMENTS_LIST_CONTROLS,
};

pub const DLG_MEMORY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 58, y: 117, cx: 40, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Option", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 72, cx: 83, cy: 39 },
    RecompControlSpec { id: 2001, class_name: "STATIC", text: "Preferred", style: 0x58020000, ex_style: 0x00000000, x: 34, y: 96, cx: 37, cy: 8 },
    RecompControlSpec { id: 2002, class_name: "STATIC", text: "Alternative", style: 0x58020000, ex_style: 0x00000000, x: 34, y: 86, cx: 35, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Minimum Address:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 40, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Maximum Address:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 50, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Share Disposition:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 60, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Access:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 10, cx: 61, cy: 8 },
    RecompControlSpec { id: 1605, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 50, cx: 74, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Length:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 20, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Alignment:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 30, cx: 61, cy: 8 },
    RecompControlSpec { id: 1602, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 10, cx: 74, cy: 8 },
    RecompControlSpec { id: 1603, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 20, cx: 74, cy: 8 },
    RecompControlSpec { id: 1606, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 30, cx: 74, cy: 8 },
    RecompControlSpec { id: 1604, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 40, cx: 74, cy: 8 },
    RecompControlSpec { id: 2000, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 60, cx: 74, cy: 8 },
];

pub const DLG_MEMORY: RecompDialogSpec = RecompDialogSpec {
    res_id: 1601,
    title: "Memory",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 6,
    y: 18,
    cx: 158,
    cy: 135,
    controls: DLG_MEMORY_CONTROLS,
};

pub const DLG_PORT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 58, y: 117, cx: 40, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Option", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 72, cx: 83, cy: 39 },
    RecompControlSpec { id: 2001, class_name: "STATIC", text: "Preferred", style: 0x58020000, ex_style: 0x00000000, x: 34, y: 96, cx: 37, cy: 8 },
    RecompControlSpec { id: 2002, class_name: "STATIC", text: "Alternative", style: 0x58020000, ex_style: 0x00000000, x: 34, y: 86, cx: 35, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Minimum Address:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 40, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Maximum Address:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 50, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Share Disposition:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 60, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Type:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 10, cx: 61, cy: 8 },
    RecompControlSpec { id: 1705, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 50, cx: 74, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Length:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 20, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Alignment:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 30, cx: 61, cy: 8 },
    RecompControlSpec { id: 1701, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 10, cx: 74, cy: 8 },
    RecompControlSpec { id: 1703, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 20, cx: 74, cy: 8 },
    RecompControlSpec { id: 1706, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 30, cx: 74, cy: 8 },
    RecompControlSpec { id: 1704, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 40, cx: 74, cy: 8 },
    RecompControlSpec { id: 2000, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 60, cx: 74, cy: 8 },
];

pub const DLG_PORT: RecompDialogSpec = RecompDialogSpec {
    res_id: 1700,
    title: "Port",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 6,
    y: 18,
    cx: 158,
    cy: 135,
    controls: DLG_PORT_CONTROLS,
};

pub const DLG_INTERRUPT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 58, y: 117, cx: 40, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Option", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 72, cx: 83, cy: 39 },
    RecompControlSpec { id: 2001, class_name: "STATIC", text: "Preferred", style: 0x58020000, ex_style: 0x00000000, x: 34, y: 96, cx: 37, cy: 8 },
    RecompControlSpec { id: 2002, class_name: "STATIC", text: "Alternative", style: 0x58020000, ex_style: 0x00000000, x: 34, y: 86, cx: 35, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Maximum Vector:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 30, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Share Disposition:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 40, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Type:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 10, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Minimum Vector:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 20, cx: 61, cy: 8 },
    RecompControlSpec { id: 1801, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 10, cx: 74, cy: 8 },
    RecompControlSpec { id: 1803, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 20, cx: 74, cy: 8 },
    RecompControlSpec { id: 1804, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 30, cx: 74, cy: 8 },
    RecompControlSpec { id: 2000, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 40, cx: 74, cy: 8 },
];

pub const DLG_INTERRUPT: RecompDialogSpec = RecompDialogSpec {
    res_id: 1800,
    title: "Interrupt",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 6,
    y: 18,
    cx: 158,
    cy: 135,
    controls: DLG_INTERRUPT_CONTROLS,
};

pub const DLG_DMA_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 58, y: 117, cx: 40, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "BUTTON", text: "Option", style: 0x50000007, ex_style: 0x00000000, x: 10, y: 72, cx: 83, cy: 39 },
    RecompControlSpec { id: 2001, class_name: "STATIC", text: "Preferred", style: 0x58020000, ex_style: 0x00000000, x: 34, y: 96, cx: 37, cy: 8 },
    RecompControlSpec { id: 2002, class_name: "STATIC", text: "Alternative", style: 0x58020000, ex_style: 0x00000000, x: 34, y: 86, cx: 35, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Minimum Channel:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 10, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Share Disposition:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 30, cx: 61, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Maximum Channel:", style: 0x50020002, ex_style: 0x00000000, x: 10, y: 20, cx: 61, cy: 8 },
    RecompControlSpec { id: 1902, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 10, cx: 74, cy: 8 },
    RecompControlSpec { id: 1903, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 20, cx: 74, cy: 8 },
    RecompControlSpec { id: 2000, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 73, y: 30, cx: 74, cy: 8 },
];

pub const DLG_DMA: RecompDialogSpec = RecompDialogSpec {
    res_id: 1900,
    title: "DMA",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 6,
    y: 18,
    cx: 158,
    cy: 135,
    controls: DLG_DMA_CONTROLS,
};

pub const DLG_DISPLAYBINARY_2020_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 502, class_name: "STATIC", text: "D&ata:", style: 0x50020000, ex_style: 0x00000000, x: 4, y: 6, cx: 20, cy: 8 },
    RecompControlSpec { id: 2022, class_name: "LISTBOX", text: "", style: 0x50A10001, ex_style: 0x00000000, x: 4, y: 15, cx: 433, cy: 71 },
    RecompControlSpec { id: 503, class_name: "BUTTON", text: "Format", style: 0x50020007, ex_style: 0x00000000, x: 4, y: 92, cx: 163, cy: 35 },
    RecompControlSpec { id: 2023, class_name: "BUTTON", text: "&Byte", style: 0x50000009, ex_style: 0x00000000, x: 24, y: 105, cx: 30, cy: 10 },
    RecompControlSpec { id: 2024, class_name: "BUTTON", text: "&Word", style: 0x50000009, ex_style: 0x00000000, x: 64, y: 105, cx: 35, cy: 10 },
    RecompControlSpec { id: 2025, class_name: "BUTTON", text: "&Dword", style: 0x50000009, ex_style: 0x00000000, x: 109, y: 105, cx: 39, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50030001, ex_style: 0x00000000, x: 161, y: 137, cx: 40, cy: 14 },
];

pub const DLG_DISPLAYBINARY_2020: RecompDialogSpec = RecompDialogSpec {
    res_id: 2020,
    title: "Binary Data",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 5,
    y: 18,
    cx: 440,
    cy: 161,
    controls: DLG_DISPLAYBINARY_2020_CONTROLS,
};

pub const DLG_DISPLAYBINARY_2021_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 502, class_name: "STATIC", text: "D&ata:", style: 0x50020000, ex_style: 0x00000000, x: 4, y: 6, cx: 20, cy: 8 },
    RecompControlSpec { id: 2022, class_name: "LISTBOX", text: "", style: 0x50A10001, ex_style: 0x00000000, x: 4, y: 15, cx: 433, cy: 71 },
    RecompControlSpec { id: 503, class_name: "BUTTON", text: "Format", style: 0x50020007, ex_style: 0x00000000, x: 4, y: 92, cx: 163, cy: 35 },
    RecompControlSpec { id: 2023, class_name: "BUTTON", text: "&Byte", style: 0x50000009, ex_style: 0x00000000, x: 24, y: 105, cx: 30, cy: 10 },
    RecompControlSpec { id: 2024, class_name: "BUTTON", text: "&Word", style: 0x50000009, ex_style: 0x00000000, x: 64, y: 105, cx: 35, cy: 10 },
    RecompControlSpec { id: 2025, class_name: "BUTTON", text: "&Dword", style: 0x50000009, ex_style: 0x00000000, x: 109, y: 105, cx: 39, cy: 10 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50030001, ex_style: 0x00000000, x: 161, y: 137, cx: 40, cy: 14 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Value Type:", style: 0x50020000, ex_style: 0x00000000, x: 195, y: 98, cx: 44, cy: 8 },
    RecompControlSpec { id: 2026, class_name: "STATIC", text: "", style: 0x50020000, ex_style: 0x00000000, x: 243, y: 98, cx: 58, cy: 8 },
];

pub const DLG_DISPLAYBINARY_2021: RecompDialogSpec = RecompDialogSpec {
    res_id: 2021,
    title: "Binary Data",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C821C4,
    ex_style: 0x00000000,
    x: 5,
    y: 18,
    cx: 440,
    cy: 161,
    controls: DLG_DISPLAYBINARY_2021_CONTROLS,
};

pub const DIALOGS: &[RecompDialogSpec] = &[
    DLG_REGEXPORT,
    DLG_EDITSTRINGVALUE,
    DLG_EDITBINARYVALUE,
    DLG_LOADHIVE,
    DLG_REGPRINTABORT,
    DLG_REGFIND,
    DLG_REGDISCONNECT,
    DLG_EXPORTRANGE,
    DLG_REGFINDABORT,
    DLG_REGPROGRESS,
    DLG_EDITDWORDVALUE,
    DLG_ADDFAVORITE,
    DLG_REMOVEFAVORITE,
    DLG_EDITMULTISTRING,
    DLG_REGIMPORT,
    DLG_RESOURCELIST,
    DLG_RESOURCES,
    DLG_REQUIREMENTS_LIST,
    DLG_MEMORY,
    DLG_PORT,
    DLG_INTERRUPT,
    DLG_DMA,
    DLG_DISPLAYBINARY_2020,
    DLG_DISPLAYBINARY_2021,
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    DIALOGS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// All 6 authentic RT_MENU trees
// ---------------------------------------------------------------------------

pub const MENU_MAIN_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 512,
        flags: 0x0000,
        text: "&File",
        children: &[
            RecompMenuItem { id: 658, flags: 0x0000, text: "&Import...", children: &[] },
            RecompMenuItem { id: 659, flags: 0x0000, text: "&Export...", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 680, flags: 0x0000, text: "&Load Hive...", children: &[] },
            RecompMenuItem { id: 681, flags: 0x0000, text: "&Unload Hive...", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 657, flags: 0x0000, text: "&Connect Network Registry...", children: &[] },
            RecompMenuItem { id: 768, flags: 0x0000, text: "&Disconnect Network Registry...", children: &[] },
            RecompMenuItem { id: 673, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 660, flags: 0x0000, text: "&Print...\tCtrl+P", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 661, flags: 0x0000, text: "E&xit", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 513,
        flags: 0x0000,
        text: "&Edit",
        children: &[
            RecompMenuItem {
                id: 516,
                flags: 0x0000,
                text: "&New",
                children: &[
                    RecompMenuItem { id: 663, flags: 0x0000, text: "&Key", children: &[] },
                    RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
                    RecompMenuItem { id: 664, flags: 0x0000, text: "&String Value", children: &[] },
                    RecompMenuItem { id: 665, flags: 0x0000, text: "&Binary Value", children: &[] },
                    RecompMenuItem { id: 674, flags: 0x0000, text: "&DWORD Value", children: &[] },
                    RecompMenuItem { id: 676, flags: 0x0000, text: "&Multi-String Value", children: &[] },
                    RecompMenuItem { id: 677, flags: 0x0000, text: "&Expandable String Value", children: &[] },
                ],
            },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 678, flags: 0x0000, text: "&Permissions...", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 913, flags: 0x0000, text: "&Delete\tDel", children: &[] },
            RecompMenuItem { id: 914, flags: 0x0000, text: "&Rename", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 675, flags: 0x0000, text: "&Copy Key Name", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 662, flags: 0x0000, text: "&Find...\tCtrl+F", children: &[] },
            RecompMenuItem { id: 671, flags: 0x0000, text: "Find Ne&xt\tF3", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 514,
        flags: 0x0000,
        text: "&View",
        children: &[
            RecompMenuItem { id: 668, flags: 0x0000, text: "Status &Bar", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 670, flags: 0x0000, text: "Sp&lit", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 679, flags: 0x0000, text: "&Display Binary Data", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 648, flags: 0x0000, text: "&Refresh\tF5", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 517,
        flags: 0x0000,
        text: "F&avorites",
        children: &[
            RecompMenuItem { id: 1281, flags: 0x0000, text: "&Add to Favorites", children: &[] },
            RecompMenuItem { id: 1280, flags: 0x0000, text: "&Remove Favorite", children: &[] },
        ],
    },
    RecompMenuItem {
        id: 515,
        flags: 0x0000,
        text: "&Help",
        children: &[
            RecompMenuItem { id: 672, flags: 0x0000, text: "&Help Topics", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 667, flags: 0x0000, text: "&About Registry Editor", children: &[] },
        ],
    },
];

pub const MENU_MAIN: RecompMenuSpec = RecompMenuSpec {
    res_id: 103,
    items: MENU_MAIN_ITEMS,
};

pub const MENU_KEY_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem { id: 915, flags: 0x0000, text: "Expand", children: &[] },
            RecompMenuItem {
                id: 516,
                flags: 0x0000,
                text: "&New",
                children: &[
                    RecompMenuItem { id: 663, flags: 0x0000, text: "&Key", children: &[] },
                    RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
                    RecompMenuItem { id: 664, flags: 0x0000, text: "&String Value", children: &[] },
                    RecompMenuItem { id: 665, flags: 0x0000, text: "&Binary Value", children: &[] },
                    RecompMenuItem { id: 674, flags: 0x0000, text: "&DWORD Value", children: &[] },
                    RecompMenuItem { id: 676, flags: 0x0000, text: "&Multi-String Value", children: &[] },
                    RecompMenuItem { id: 677, flags: 0x0000, text: "&Expandable String Value", children: &[] },
                ],
            },
            RecompMenuItem { id: 662, flags: 0x0000, text: "&Find...", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 913, flags: 0x0000, text: "&Delete", children: &[] },
            RecompMenuItem { id: 914, flags: 0x0000, text: "&Rename", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 659, flags: 0x0000, text: "&Export", children: &[] },
            RecompMenuItem { id: 678, flags: 0x0000, text: "&Permissions...", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 675, flags: 0x0000, text: "&Copy Key Name", children: &[] },
        ],
    },
];

pub const MENU_KEY_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 104,
    items: MENU_KEY_CONTEXT_ITEMS,
};

pub const MENU_VALUELIST_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "",
        children: &[
            RecompMenuItem { id: 912, flags: 0x0000, text: "&Modify", children: &[] },
            RecompMenuItem { id: 917, flags: 0x0000, text: "Modify &Binary Data", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 913, flags: 0x0000, text: "&Delete", children: &[] },
            RecompMenuItem { id: 914, flags: 0x0080, text: "&Rename", children: &[] },
        ],
    },
];

pub const MENU_VALUELIST_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 105,
    items: MENU_VALUELIST_CONTEXT_ITEMS,
};

pub const MENU_VALUELIST_NOITEM_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem {
                id: 516,
                flags: 0x0000,
                text: "&New",
                children: &[
                    RecompMenuItem { id: 663, flags: 0x0000, text: "&Key", children: &[] },
                    RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
                    RecompMenuItem { id: 664, flags: 0x0000, text: "&String Value", children: &[] },
                    RecompMenuItem { id: 665, flags: 0x0000, text: "&Binary Value", children: &[] },
                    RecompMenuItem { id: 674, flags: 0x0000, text: "&DWORD Value", children: &[] },
                    RecompMenuItem { id: 676, flags: 0x0000, text: "&Multi-String Value", children: &[] },
                    RecompMenuItem { id: 677, flags: 0x0000, text: "&Expandable String Value", children: &[] },
                ],
            },
        ],
    },
];

pub const MENU_VALUELIST_NOITEM_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 106,
    items: MENU_VALUELIST_NOITEM_CONTEXT_ITEMS,
};

pub const MENU_COMPUTER_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[
            RecompMenuItem { id: 915, flags: 0x0000, text: "Expand", children: &[] },
            RecompMenuItem { id: 4294967295, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 659, flags: 0x0000, text: "&Export", children: &[] },
            RecompMenuItem { id: 673, flags: 0x0800, text: "", children: &[] },
            RecompMenuItem { id: 768, flags: 0x0000, text: "&Disconnect", children: &[] },
        ],
    },
];

pub const MENU_COMPUTER_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 107,
    items: MENU_COMPUTER_CONTEXT_ITEMS,
};

pub const MENU_HEXEDIT_CONTEXT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "",
        children: &[
            RecompMenuItem { id: 24, flags: 0x0000, text: "Cu&t", children: &[] },
            RecompMenuItem { id: 3, flags: 0x0000, text: "&Copy", children: &[] },
            RecompMenuItem { id: 22, flags: 0x0000, text: "&Paste", children: &[] },
            RecompMenuItem { id: 46, flags: 0x0000, text: "&Delete", children: &[] },
            RecompMenuItem { id: 0, flags: 0x0000, text: "", children: &[] },
            RecompMenuItem { id: 1024, flags: 0x0080, text: "Select &All", children: &[] },
        ],
    },
];

pub const MENU_HEXEDIT_CONTEXT: RecompMenuSpec = RecompMenuSpec {
    res_id: 108,
    items: MENU_HEXEDIT_CONTEXT_ITEMS,
};

pub const MENUS: &[RecompMenuSpec] = &[
    MENU_MAIN,
    MENU_KEY_CONTEXT,
    MENU_VALUELIST_CONTEXT,
    MENU_VALUELIST_NOITEM_CONTEXT,
    MENU_COMPUTER_CONTEXT,
    MENU_HEXEDIT_CONTEXT,
];

pub fn menu_by_id(res_id: u32) -> Option<&'static RecompMenuSpec> {
    MENUS.iter().find(|m| m.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Authentic RT_ACCELERATOR table (ID 100, 11 entries)
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x0003, key: 0x0009, cmd: 640 },
    RecompAccel { virt: 0x0007, key: 0x0009, cmd: 640 },
    RecompAccel { virt: 0x0003, key: 0x0070, cmd: 672 },
    RecompAccel { virt: 0x0003, key: 0x0071, cmd: 914 },
    RecompAccel { virt: 0x0003, key: 0x0072, cmd: 671 },
    RecompAccel { virt: 0x0003, key: 0x0074, cmd: 648 },
    RecompAccel { virt: 0x0003, key: 0x0075, cmd: 640 },
    RecompAccel { virt: 0x0007, key: 0x0079, cmd: 896 },
    RecompAccel { virt: 0x0003, key: 0x002E, cmd: 913 },
    RecompAccel { virt: 0x0002, key: 0x0006, cmd: 662 },
    RecompAccel { virt: 0x0082, key: 0x0010, cmd: 660 },
];

// ---------------------------------------------------------------------------
// All 269 authentic RT_STRING entries
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (16, "Registry Editor"),
    (17, "Name"),
    (18, "Data"),
    (19, "My Computer"),
    (20, "(Default)"),
    (21, "Modify Binary Data"),
    (22, "(zero-length binary value)"),
    (23, "New Key #%%u"),
    (24, "New Value #%%u"),
    (25, "Collapse"),
    (26, "&Modify"),
    (27, "(value not set)"),
    (28, "regedit.hlp"),
    (29, "0x%1!08x! (%1!u!)"),
    (30, "(invalid DWORD value)"),
    (31, "Type"),
    (40, "Registry editing has been disabled by your administrator."),
    (41, "Finished searching through the registry."),
    (42, "Click the computer you want to connect to."),
    (43, "Command line argument requires a filename and none was specified."),
    (48, "Are you sure you want to delete this key and all of its subkeys?"),
    (49, "Confirm Key Delete"),
    (50, "Are you sure you want to delete these values?"),
    (51, "Confirm Value Delete"),
    (52, "Are you sure you want to delete this value?"),
    (53, "Are you sure you want to unload the current key and all of its subkeys?"),
    (54, "Confirm Unload Hive"),
    (55, "The key will be restored on top of key: %1.\r\nAll value entries and subkeys of this key will be deleted.\r\nDo you want to continue the operation?"),
    (56, "Confirm Restore Key"),
    (64, "Error Renaming Key"),
    (66, "The Registry Editor cannot rename %1. Error while renaming key."),
    (67, "The Registry Editor cannot rename %1. The specified key name is too long. Type a shorter name and try again."),
    (68, "The Registry Editor cannot rename %1. The specified key name already exists. Type another name and try again."),
    (69, "The Registry Editor cannot rename %1. Specify a key name without a backslash (\\)."),
    (70, "The Registry Editor cannot rename %1. The specified key name is empty. Type another name and try again."),
    (72, "Error Renaming Value"),
    (73, "The Registry Editor cannot rename %1. Error while renaming value."),
    (74, "The Registry Editor cannot rename %1. The specified value name already exists. Type another name and try again."),
    (75, "The Registry Editor cannot rename %1. The specified value name is empty. Type another name and try again."),
    (80, "Error Deleting Key"),
    (82, "Cannot delete %1:  Error while deleting key."),
    (88, "Error Deleting Values"),
    (89, "Unable to delete all specified values."),
    (96, "Error Opening Key"),
    (97, "Cannot open %1:  Error while opening key."),
    (100, "Error Displaying Value"),
    (101, "Cannot display %1:  Error reading the value's contents."),
    (102, "Cannot display value: Insufficient memory. Try closing down some applications, and try again.\r\n If you still see this message, try restarting Windows."),
    (110, "Overflow"),
    (111, "Warning"),
    (112, "Error Editing Value"),
    (114, "Cannot edit %1:  Error reading the value's contents."),
    (115, "Cannot edit %1:  Error writing the value's new contents."),
    (116, "Data of type REG_MULTI_SZ cannot contain empty strings.\r\nRegistry Editor will remove the empty string found."),
    (117, "Data of type REG_MULTI_SZ cannot contain empty strings.\r\nRegistry Editor will remove all empty strings found."),
    (118, "Cannot edit: Insufficient memory. Try closing down some applications, and try again.\r\nIf you still see this message, try restarting Windows."),
    (119, "The decimal value entered is greater than the maximum value of a DWORD.\r\nShould the value be truncated in order to continue?"),
    (123, "Cannot import %1: The specified file is not a registry script.\r\nYou can only import binary registry files from within the registry editor."),
    (125, "Cannot import %1: The key selected is invalid."),
    (126, "Cannot import %1: Insufficient privileges."),
    (128, "Information in %1 has been successfully entered into the registry on %2."),
    (129, "Cannot import %1: Error opening the file. There may be a disk or file system error."),
    (130, "Cannot import %1: Error reading the file. There may be a disk error or the file may be corrupt."),
    (131, "Cannot import %1: Error accessing the registry on %2."),
    (132, "Cannot import %1: Not all data was successfully written to the registry.  Some keys are open by the system or other processes."),
    (133, "Cannot import %1: The specified file is not a registry file. You can import only registry files."),
    (134, "Cannot import %1: The specified file is not intended for use with this version of Windows."),
    (135, "Cannot import %1: The file specified does not exist on %2."),
    (138, "Cannot export %1: Error opening the file. There may be a disk or file system error."),
    (141, "Cannot export %1: Error writing the file. There may be a disk or file system error."),
    (142, "Cannot export %1: Insufficient privileges."),
    (143, "Cannot export %1: The key selected is invalid."),
    (144, "Cannot print: Insufficient memory to begin job. Try closing down some applications, and try again. If you still see this message, try restarting Windows."),
    (145, "Cannot print: An error occurred during printing. Check your printer and your printer's settings for problems, and try again."),
    (146, "Cannot print:  Error reading a registry value's contents."),
    (148, "The selected branch does not exist. Make sure that the correct path is given."),
    (152, "Error Connecting Network Registry"),
    (153, "You cannot connect to your own computer."),
    (154, "Unable to connect to %1.  Make sure that this computer is on the network, has remote administration enabled, and that both computers are running the remote registry service."),
    (155, "Unable to connect to all of the roots of the computer's registry.  Disconnect from the remote registry and then reconnect before trying again."),
    (156, "Unable to connect to %1.  Make sure you have permission to administer this computer."),
    (160, "Error Creating Key"),
    (161, "Cannot create key: Error while opening the key %1."),
    (162, "Cannot create key: Error writing to the registry."),
    (163, "Cannot create key: Unable to generate a unique name."),
    (168, "Error Creating Value"),
    (169, "Cannot create value: Error writing to the registry."),
    (170, "Cannot create value: Unable to generate a unique name."),
    (171, "There is already a favorite with that name."),
    (172, "Error Adding Favorite"),
    (173, "Favorite"),
    (180, "All Files#*.*#"),
    (181, "Load Hive"),
    (182, "Cannot Load %1: Insufficient privileges."),
    (183, "Cannot Load %1: Error while loading hive."),
    (184, "Cannot Unload %1: Insufficient privileges."),
    (185, "Cannot Unload %1: Error while unloading hive."),
    (186, "Unload Hive"),
    (187, "Cannot Unload %1: Access is denied."),
    (188, "Cannot Load %1: The process cannot access the file because it is being used by another process."),
    (189, "Cannot Load %1: Access is denied."),
    (212, "Cannot save subtree: Insufficient memory. Try closing down some applications, and try again. If you still see this message, try restarting Windows."),
    (213, "Cannot save subtree:  Error reading a registry value's contents."),
    (214, "Cannot save subtree to %1: Error writing the file. There may be a disk or file system error."),
    (215, "Cannot save subtree to %1: Error opening the file. There may be a disk or file system error."),
    (228, "Information in %1 has been successfully entered into the registry."),
    (231, "Cannot import %1: Error accessing the registry."),
    (235, "Cannot import %1: The file specified does not exist."),
    (300, "Import Registry File"),
    (301, "Export Registry File"),
    (302, "Registration Files (*.reg)#*.reg#Registry Hive Files (*.*)#*.*#All Files#*.*#"),
    (303, "REG"),
    (304, "Are you sure you want to add the information in %1 to the registry?"),
    (305, "Registration Files (*.reg)#*.reg#Registry Hive Files (*.*)#*.#Text Files (*.txt)#*.txt#Win9x/NT4 Registration Files (*.reg)#*.reg#All Files#*.*#"),
    (306, "Insufficient memory. Try closing down some applications, and try again.\r\n If you still see this message, try restarting Windows."),
    (512, "Contains commands for working with the whole registry."),
    (513, "Contains commands for editing values or keys."),
    (514, "Contains commands for customizing the registry window."),
    (515, "Contains commands for displaying Help for and information about Registry Editor."),
    (516, "Contains commands for creating new keys or values."),
    (517, "Contains commands for accessing frequently used keys."),
    (648, "Refreshes the window."),
    (657, "Connects to a remote computer's registry."),
    (658, "Imports a file into the registry."),
    (659, "Exports all or part of the registry to a file."),
    (660, "Prints all or part of the registry."),
    (661, "Quits the Registry Editor."),
    (662, "Finds a text string in a key, value, or data."),
    (663, "Adds a new key."),
    (664, "Adds a new string value."),
    (665, "Adds a new binary value."),
    (667, "Displays program information, version number, and copyright."),
    (668, "Shows or hides the status bar."),
    (670, "Changes position of split between two panes."),
    (671, "Finds the next occurrence of text specified in previous search."),
    (672, "Opens Registry Editor Help."),
    (674, "Adds a new DWORD value."),
    (675, "Copies the name of the selected key to the Clipboard."),
    (676, "Adds a new multi-string value."),
    (677, "Adds a new expandable string value."),
    (678, "Displays the permissions for a key."),
    (679, "Displays a value's data as binary data."),
    (680, "Loads a hive file to the registry."),
    (681, "Unloads a hive from the registry."),
    (768, "Disconnects from a remote computer's registry."),
    (912, "Modifies the value's data."),
    (913, "Deletes the selection."),
    (914, "Renames the selection."),
    (915, "Expands or collapses the branch."),
    (1280, "Removes keys from the Favorites list."),
    (1281, "Adds keys to the Favorites list."),
    (7001, "Create Link"),
    (7002, "Query Value"),
    (7003, "Set Value"),
    (7004, "Enumerate Subkeys"),
    (7005, "Notify"),
    (7006, "Create Subkey"),
    (7007, "Delete"),
    (7008, "Write DAC"),
    (7009, "Write Owner"),
    (7010, "Read Control"),
    (7011, "Read"),
    (7012, "Full Control"),
    (7013, "Special Access..."),
    (7014, "Registry &Key"),
    (7015, "R&eplace Permission on Existing Subkeys"),
    (7016, "Audit Permission on Existing Subkeys"),
    (7017, "Do you want to replace the permission on all existing subkeys within %1?"),
    (7018, "Do you want to audit all existing subkeys within %1?"),
    (7019, "Read"),
    (7050, "Registry Editor could not retrieve the security information. \nThe key currently selected does not give you access to retrieve such information."),
    (7051, "Registry Editor could not retrieve the security information. \nThe key currently selected is marked for deletion."),
    (7052, "Registry Editor could not retrieve the security information. \nThe key currently selected is not accessible."),
    (7070, "Registry Editor could not save the security information. \nThe key currently selected does not give you access to save such information."),
    (7071, "Registry Editor could not save the security information. \nThe key currently selected is marked for deletion."),
    (7072, "Registry Editor could not set security in the key currently selected, or some of its subkeys. "),
    (7073, "Registry Editor could not set owner on the key currently selected, or some of its subkeys. "),
    (7074, "Registry Editor could not set security in the key currently selected, or some of its subkeys. \nThese keys do not give you access to change security information."),
    (7075, "Registry Editor could not set security in all subkeys. \nThe key currently selected contains one or more subkeys marked for deletion."),
    (7076, "Registry Editor could not set security in all subkeys. \nThe key currently selected contains one or more inaccessible subkeys."),
    (7090, "This key only"),
    (7091, "This key and subkeys"),
    (7092, "Subkeys only"),
    (7500, "Internal"),
    (7501, "Isa"),
    (7502, "Eisa"),
    (7503, "Micro Channel"),
    (7504, "Turbo Channel"),
    (7505, "PCI"),
    (7506, "VME"),
    (7507, "Nu"),
    (7508, "PCMCIA"),
    (7509, "C Bus"),
    (7510, "MPI"),
    (7511, "MPSA"),
    (7520, "Level Sensitive"),
    (7521, "Latched"),
    (7530, "Read / Write"),
    (7531, "Read Only"),
    (7532, "Write Only"),
    (7540, "Memory"),
    (7541, "Port"),
    (7542, "Invalid"),
    (7560, "Port"),
    (7561, "Interrupt"),
    (7562, "Memory"),
    (7563, "DMA"),
    (7564, "Device Specific"),
    (7580, "Undetermined"),
    (7581, "Device Exclusive"),
    (7582, "Driver Exclusive"),
    (7583, "Shared"),
    (8000, "REG_NONE"),
    (8001, "REG_SZ"),
    (8002, "REG_EXPAND_SZ"),
    (8003, "REG_BINARY"),
    (8004, "REG_DWORD"),
    (8006, "REG_LINK"),
    (8007, "REG_MULTI_SZ"),
    (8008, "REG_RESOURCE_LIST"),
    (8009, "REG_FULL_RESOURCE_DESCRIPTOR"),
    (8010, "REG_RESOURCE_REQUIREMENTS_LIST"),
    (8011, "REG_QWORD"),
    (8012, "REG_UNKNOWN"),
    (8100, " : "),
    (8101, "Key Name:          "),
    (8102, "Class Name:        "),
    (8103, "Last Write Time:   "),
    (8104, "Value "),
    (8105, "  Name:            "),
    (8106, "  Type:            "),
    (8107, "  Data Size:       "),
    (8108, "  Data:            "),
    (8109, "<NO NAME>"),
    (8110, "<NO CLASS>"),
    (8111, "                   "),
    (8112, "SYSTEM"),
    (8150, "Full Resource Descriptor "),
    (8151, "  Partial Descriptor "),
    (8152, "  Interface Type:    "),
    (8153, "  Bus Number:        "),
    (8154, "  Version:           "),
    (8155, "  Revision:          "),
    (8160, "    Resource:        "),
    (8161, "    Disposition:     "),
    (8162, "    Type:            "),
    (8163, "    Start:           "),
    (8164, "    Length:          "),
    (8165, "    Level:           "),
    (8166, "    Vector:          "),
    (8167, "    Affinity:        "),
    (8168, "    Channel:         "),
    (8169, "    Port:            "),
    (8170, "    Reserved1:       "),
    (8171, "    Reserved2:       "),
    (8172, "    Data:"),
    (8180, "Interface Type:      "),
    (8181, "Bus Number:          "),
    (8182, "Slot Number:         "),
    (8183, "List "),
    (8184, "  Descriptor "),
    (8185, "    Option:          "),
    (8186, "    Alignment:       "),
    (8187, "    Minimum Address: "),
    (8188, "    Maximum Address: "),
    (8189, "    Minimum Vector:  "),
    (8190, "    Maximum Vector:  "),
    (8191, "    Minimum Channel: "),
    (8192, "    Maximum Channel: "),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

// ---------------------------------------------------------------------------
// Reassembled Registry Editor domain model and window/dialog procedures
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocusPane {
    KeyTree,
    ValueList,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DwordBase {
    Hex,
    Decimal,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RegValueData {
    Sz(String),
    ExpandSz(String),
    Binary(Vec<u8>),
    Dword(u32),
    MultiSz(Vec<String>),
}

impl RegValueData {
    pub fn type_name(&self) -> &'static str {
        match self {
            Self::Sz(_) => "REG_SZ",
            Self::ExpandSz(_) => "REG_EXPAND_SZ",
            Self::Binary(_) => "REG_BINARY",
            Self::Dword(_) => "REG_DWORD",
            Self::MultiSz(_) => "REG_MULTI_SZ",
        }
    }

    pub fn display_data(&self) -> String {
        match self {
            Self::Sz(s) | Self::ExpandSz(s) => {
                if s.is_empty() {
                    "(value not set)".to_string()
                } else {
                    s.clone()
                }
            }
            Self::Binary(bytes) => {
                if bytes.is_empty() {
                    "(zero-length binary value)".to_string()
                } else {
                    bytes
                        .iter()
                        .map(|b| format!("{b:02x}"))
                        .collect::<Vec<_>>()
                        .join(" ")
                }
            }
            Self::Dword(v) => format!("0x{v:08x} ({v})"),
            Self::MultiSz(lines) => lines.join(" "),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RegValueEntry {
    pub name: String,
    pub data: RegValueData,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RegKeyNode {
    pub path: String,
    pub expanded: bool,
    pub values: Vec<RegValueEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RegFavorite {
    pub name: String,
    pub key_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FindOptions {
    pub query: String,
    pub look_at_keys: bool,
    pub look_at_values: bool,
    pub look_at_data: bool,
    pub match_whole_string: bool,
}

impl Default for FindOptions {
    fn default() -> Self {
        Self {
            query: String::new(),
            look_at_keys: true,
            look_at_values: true,
            look_at_data: true,
            match_whole_string: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RegEditEvent {
    ImportRequested,
    ExportRequested(String),
    LoadHiveRequested,
    UnloadHiveRequested,
    ConnectNetworkRequested,
    DisconnectNetworkRequested,
    PrintRequested,
    PermissionsRequested(String),
    HelpTopicsRequested,
    AboutRequested,
    SplitModeEntered,
    ContextMenuRequested(FocusPane),
    CopiedKeyName(String),
    FindMatched(String),
    FindNotFound(String),
    ExitRequested,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RenameTarget {
    Key(usize),
    Value(usize),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InlineRenameState {
    pub target: RenameTarget,
    pub buffer: String,
}

/// Live reassembled Windows 2000/XP Registry Editor instance driving authentic
/// `RecompDialogTree` HWNDs in exact PE creation order.
#[derive(Clone, Debug)]
pub struct Win2kXpRegEditRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub active_menu_id: u32,
    pub focus_pane: FocusPane,
    pub status_bar_visible: bool,
    pub split_x: i32,
    pub keys: Vec<RegKeyNode>,
    pub selected_key_index: usize,
    pub selected_value_index: usize,
    pub favorites: Vec<RegFavorite>,
    pub find_options: FindOptions,
    pub dword_base: DwordBase,
    pub clipboard_key_name: Option<String>,
    pub refresh_count: u32,
    pub disable_accelerators: bool,
    pub closed: bool,
    pub events: Vec<RegEditEvent>,
    pub renaming: Option<InlineRenameState>,
    pub open_menu_index: Option<usize>,
    pub tree_scroll: usize,
    pub value_scroll: usize,
    pub dragging_splitter: bool,
    pub focused_dialog_control: Option<u32>,
    pub last_find_cursor: Option<(usize, Option<usize>)>,
}

impl Default for Win2kXpRegEditRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl Win2kXpRegEditRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0010_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0020_0000;
    pub const SPLITTER_WIDTH_PX: i32 = 4;
    pub const MENU_BAR_HEIGHT: i32 = 20;
    pub const LIST_HEADER_HEIGHT: i32 = 18;
    pub const ROW_HEIGHT: i32 = 17;
    pub const STATUS_BAR_HEIGHT: i32 = 20;

    fn default_key_node(path: &str, expanded: bool, extra_values: Vec<RegValueEntry>) -> RegKeyNode {
        let mut values = Vec::with_capacity(1 + extra_values.len());
        values.push(RegValueEntry {
            name: String::new(),
            data: RegValueData::Sz(String::new()),
        });
        for v in extra_values {
            if v.name.is_empty() {
                values[0] = v;
            } else {
                values.push(v);
            }
        }
        RegKeyNode {
            path: path.to_string(),
            expanded,
            values,
        }
    }

    fn build_initial_registry_tree() -> Vec<RegKeyNode> {
        vec![
            RegKeyNode {
                path: "My Computer".to_string(),
                expanded: true,
                values: vec![],
            },
            // HKEY_CLASSES_ROOT
            Self::default_key_node(r"My Computer\HKEY_CLASSES_ROOT", false, vec![]),
            Self::default_key_node(
                r"My Computer\HKEY_CLASSES_ROOT\.reg",
                false,
                vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz("regfile".to_string()),
                }],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CLASSES_ROOT\.txt",
                false,
                vec![
                    RegValueEntry {
                        name: String::new(),
                        data: RegValueData::Sz("txtfile".to_string()),
                    },
                    RegValueEntry {
                        name: "Content Type".to_string(),
                        data: RegValueData::Sz("text/plain".to_string()),
                    },
                    RegValueEntry {
                        name: "PerceivedType".to_string(),
                        data: RegValueData::Sz("text".to_string()),
                    },
                ],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CLASSES_ROOT\regfile",
                false,
                vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz("Registration Entries".to_string()),
                }],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CLASSES_ROOT\txtfile",
                false,
                vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz("Text Document".to_string()),
                }],
            ),
            Self::default_key_node(r"My Computer\HKEY_CLASSES_ROOT\txtfile\shell", false, vec![]),
            Self::default_key_node(
                r"My Computer\HKEY_CLASSES_ROOT\txtfile\shell\open",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CLASSES_ROOT\txtfile\shell\open\command",
                false,
                vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::ExpandSz(r"%SystemRoot%\system32\NOTEPAD.EXE %1".to_string()),
                }],
            ),
            // HKEY_CURRENT_USER
            Self::default_key_node(r"My Computer\HKEY_CURRENT_USER", true, vec![]),
            Self::default_key_node(r"My Computer\HKEY_CURRENT_USER\Control Panel", false, vec![]),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Control Panel\Desktop",
                false,
                vec![
                    RegValueEntry {
                        name: "FontSmoothing".to_string(),
                        data: RegValueData::Sz("2".to_string()),
                    },
                    RegValueEntry {
                        name: "MenuShowDelay".to_string(),
                        data: RegValueData::Sz("400".to_string()),
                    },
                    RegValueEntry {
                        name: "Wallpaper".to_string(),
                        data: RegValueData::Sz(r"C:\WINDOWS\Web\Wallpaper\Bliss.bmp".to_string()),
                    },
                ],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Environment",
                false,
                vec![
                    RegValueEntry {
                        name: "TEMP".to_string(),
                        data: RegValueData::ExpandSz(r"%USERPROFILE%\Local Settings\Temp".to_string()),
                    },
                    RegValueEntry {
                        name: "TMP".to_string(),
                        data: RegValueData::ExpandSz(r"%USERPROFILE%\Local Settings\Temp".to_string()),
                    },
                ],
            ),
            Self::default_key_node(r"My Computer\HKEY_CURRENT_USER\Software", true, vec![]),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Software\Microsoft",
                true,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows",
                true,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion",
                true,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Applets",
                true,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Applets\Regedit",
                false,
                vec![
                    RegValueEntry {
                        name: "LastKey".to_string(),
                        data: RegValueData::Sz(r"My Computer\HKEY_CURRENT_USER".to_string()),
                    },
                    RegValueEntry {
                        name: "MultiStrings".to_string(),
                        data: RegValueData::Dword(0),
                    },
                    RegValueEntry {
                        name: "View".to_string(),
                        data: RegValueData::Binary(vec![0x2C, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
                    },
                ],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer",
                false,
                vec![RegValueEntry {
                    name: "CleanShutdown".to_string(),
                    data: RegValueData::Dword(1),
                }],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run",
                false,
                vec![],
            ),
            // HKEY_LOCAL_MACHINE
            Self::default_key_node(r"My Computer\HKEY_LOCAL_MACHINE", false, vec![]),
            Self::default_key_node(r"My Computer\HKEY_LOCAL_MACHINE\HARDWARE", false, vec![]),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\HARDWARE\DESCRIPTION",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\HARDWARE\DESCRIPTION\System",
                false,
                vec![
                    RegValueEntry {
                        name: "Identifier".to_string(),
                        data: RegValueData::Sz("AT/AT COMPATIBLE".to_string()),
                    },
                    RegValueEntry {
                        name: "SystemBiosVersion".to_string(),
                        data: RegValueData::MultiSz(vec![
                            "VIBEOS - 1".to_string(),
                            "Award Modular BIOS v6.00PG".to_string(),
                        ]),
                    },
                ],
            ),
            Self::default_key_node(r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE", false, vec![]),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
                false,
                vec![
                    RegValueEntry {
                        name: "CSDVersion".to_string(),
                        data: RegValueData::Sz("Service Pack 3".to_string()),
                    },
                    RegValueEntry {
                        name: "CurrentBuildNumber".to_string(),
                        data: RegValueData::Sz("2600".to_string()),
                    },
                    RegValueEntry {
                        name: "CurrentVersion".to_string(),
                        data: RegValueData::Sz("5.1".to_string()),
                    },
                    RegValueEntry {
                        name: "InstallDate".to_string(),
                        data: RegValueData::Dword(0x4123_4567),
                    },
                    RegValueEntry {
                        name: "ProductName".to_string(),
                        data: RegValueData::Sz("Microsoft Windows XP".to_string()),
                    },
                    RegValueEntry {
                        name: "RegisteredOwner".to_string(),
                        data: RegValueData::Sz("Darcy Reed".to_string()),
                    },
                    RegValueEntry {
                        name: "SystemRoot".to_string(),
                        data: RegValueData::Sz(r"C:\WINDOWS".to_string()),
                    },
                ],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon",
                false,
                vec![
                    RegValueEntry {
                        name: "DefaultUserName".to_string(),
                        data: RegValueData::Sz("user".to_string()),
                    },
                    RegValueEntry {
                        name: "DisplayName".to_string(),
                        data: RegValueData::Sz("Darcy Reed".to_string()),
                    },
                ],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture\Users",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture\Users\S-1-5-21-1001",
                false,
                vec![
                    RegValueEntry {
                        name: "DisplayName".to_string(),
                        data: RegValueData::Sz("Darcy Reed".to_string()),
                    },
                    RegValueEntry {
                        name: "Image96".to_string(),
                        data: RegValueData::Sz(
                            r"C:\ProgramData\Microsoft\User Account Pictures\user.png".to_string(),
                        ),
                    },
                    RegValueEntry {
                        name: "SourceAssetUrl".to_string(),
                        data: RegValueData::Sz("/electron-apps/claude/avatar.png".to_string()),
                    },
                ],
            ),
            Self::default_key_node(r"My Computer\HKEY_LOCAL_MACHINE\SYSTEM", false, vec![]),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet",
                false,
                vec![],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control",
                false,
                vec![RegValueEntry {
                    name: "SystemStartOptions".to_string(),
                    data: RegValueData::Sz("NOEXECUTE=OPTIN FASTDETECT".to_string()),
                }],
            ),
            Self::default_key_node(
                r"My Computer\HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services",
                false,
                vec![],
            ),
            // HKEY_USERS
            Self::default_key_node(r"My Computer\HKEY_USERS", false, vec![]),
            Self::default_key_node(r"My Computer\HKEY_USERS\.DEFAULT", false, vec![]),
            // HKEY_CURRENT_CONFIG
            Self::default_key_node(r"My Computer\HKEY_CURRENT_CONFIG", false, vec![]),
            Self::default_key_node(r"My Computer\HKEY_CURRENT_CONFIG\System", false, vec![]),
        ]
    }

    /// Equivalent to `WinMain` -> `CreateRegEditWnd` -> `RegEdit_OnCreate`.
    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &MAIN_FRAME_SPEC,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let keys = Self::build_initial_registry_tree();
        let initial_key_idx = keys
            .iter()
            .position(|k| {
                k.path
                    == r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Applets\Regedit"
            })
            .unwrap_or(0);

        let mut app = Self {
            main_window,
            active_dialog: None,
            active_menu_id: IDM_REGEDIT,
            focus_pane: FocusPane::KeyTree,
            status_bar_visible: true,
            split_x: 220,
            keys,
            selected_key_index: initial_key_idx,
            selected_value_index: 0,
            favorites: Vec::new(),
            find_options: FindOptions::default(),
            dword_base: DwordBase::Hex,
            clipboard_key_name: None,
            refresh_count: 0,
            disable_accelerators: false,
            closed: false,
            events: Vec::new(),
            renaming: None,
            open_menu_index: None,
            tree_scroll: 0,
            value_scroll: 0,
            dragging_splitter: false,
            focused_dialog_control: None,
            last_find_cursor: None,
        };
        app.update_status_bar();
        app.resize_window(640, 420);
        app
    }

    pub fn current_key(&self) -> &RegKeyNode {
        &self.keys[self.selected_key_index.min(self.keys.len().saturating_sub(1))]
    }

    pub fn current_key_mut(&mut self) -> &mut RegKeyNode {
        let idx = self.selected_key_index.min(self.keys.len().saturating_sub(1));
        &mut self.keys[idx]
    }

    /// Returns the nesting depth of a registry path (`0` for `"My Computer"`, `1` for hives).
    pub fn key_depth(path: &str) -> usize {
        path.matches('\\').count()
    }

    /// Returns the leaf name of a registry key path.
    pub fn key_leaf_name(path: &str) -> &str {
        path.rsplit('\\').next().unwrap_or(path)
    }

    /// Returns the parent path of a registry key, or `None` for `"My Computer"`.
    pub fn parent_path(path: &str) -> Option<&str> {
        path.rfind('\\').map(|pos| &path[..pos])
    }

    /// Returns `true` if `keys[idx]` has at least one direct or nested subkey.
    pub fn key_has_children(&self, idx: usize) -> bool {
        let Some(node) = self.keys.get(idx) else {
            return false;
        };
        let prefix = format!("{}\\", node.path);
        self.keys.iter().any(|k| k.path.starts_with(&prefix))
    }

    /// Returns the ordered list of `self.keys` indices currently visible in the tree view
    /// (every ancestor is expanded).
    pub fn visible_tree_indices(&self) -> Vec<usize> {
        let mut out = Vec::with_capacity(self.keys.len());
        for (idx, node) in self.keys.iter().enumerate() {
            let mut visible = true;
            let mut cur = node.path.as_str();
            while let Some(parent) = Self::parent_path(cur) {
                if let Some(pnode) = self.keys.iter().find(|k| k.path == parent) {
                    if !pnode.expanded {
                        visible = false;
                        break;
                    }
                }
                cur = parent;
            }
            if visible {
                out.push(idx);
            }
        }
        out
    }

    /// Expands all ancestor keys of `idx` so that `keys[idx]` is visible in the tree.
    pub fn expand_ancestors_of(&mut self, idx: usize) {
        let Some(path) = self.keys.get(idx).map(|k| k.path.clone()) else {
            return;
        };
        let mut cur = path.as_str();
        while let Some(parent) = Self::parent_path(cur) {
            if let Some(pnode) = self.keys.iter_mut().find(|k| k.path == parent) {
                pnode.expanded = true;
            }
            cur = parent;
        }
    }

    /// Selects a key by its full path, expanding its ancestors so it is visible.
    pub fn select_key_by_path(&mut self, path: &str) -> bool {
        let Some(pos) = self.keys.iter().position(|k| k.path.eq_ignore_ascii_case(path)) else {
            return false;
        };
        self.expand_ancestors_of(pos);
        self.selected_key_index = pos;
        self.selected_value_index = 0;
        self.value_scroll = 0;
        self.update_status_bar();
        true
    }

    /// Sets the expanded state of a key identified by path.
    pub fn expand_key(&mut self, path: &str, expanded: bool) -> bool {
        let Some(node) = self.keys.iter_mut().find(|k| k.path.eq_ignore_ascii_case(path)) else {
            return false;
        };
        node.expanded = expanded;
        true
    }

    /// Creates a named subkey under the currently selected key, expanding the parent
    /// and selecting the new subkey.
    pub fn create_subkey(&mut self, name: &str) -> Result<usize, &'static str> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Key name cannot be empty");
        }
        if trimmed.contains('\\') {
            return Err("Key name cannot contain a backslash");
        }
        let parent_idx = self.selected_key_index.min(self.keys.len().saturating_sub(1));
        let parent_path = self.keys[parent_idx].path.clone();
        if Self::key_depth(&parent_path) == 0 {
            return Err("Cannot create subkey directly under My Computer");
        }
        let full_path = format!("{parent_path}\\{trimmed}");
        if self.keys.iter().any(|k| k.path.eq_ignore_ascii_case(&full_path)) {
            return Err("Key already exists");
        }
        self.keys[parent_idx].expanded = true;
        let prefix = format!("{parent_path}\\");
        let mut insert_pos = parent_idx + 1;
        while insert_pos < self.keys.len() && self.keys[insert_pos].path.starts_with(&prefix) {
            insert_pos += 1;
        }
        self.keys.insert(
            insert_pos,
            RegKeyNode {
                path: full_path,
                expanded: false,
                values: vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz(String::new()),
                }],
            },
        );
        self.selected_key_index = insert_pos;
        self.selected_value_index = 0;
        self.value_scroll = 0;
        self.update_status_bar();
        Ok(insert_pos)
    }

    /// Renames the currently selected key (and updates all descendant subkeys and favorites).
    pub fn rename_selected_key(&mut self, new_name: &str) -> Result<String, &'static str> {
        let trimmed = new_name.trim();
        if trimmed.is_empty() {
            return Err("Key name cannot be empty");
        }
        if trimmed.contains('\\') {
            return Err("Key name cannot contain a backslash");
        }
        let idx = self.selected_key_index.min(self.keys.len().saturating_sub(1));
        let old_path = self.keys[idx].path.clone();
        if Self::key_depth(&old_path) < 2 {
            return Err("Cannot rename root or top-level hive");
        }
        let Some(parent) = Self::parent_path(&old_path) else {
            return Err("Cannot rename root key");
        };
        let new_path = format!("{parent}\\{trimmed}");
        if new_path.eq_ignore_ascii_case(&old_path) {
            self.keys[idx].path = new_path.clone();
            self.update_status_bar();
            return Ok(new_path);
        }
        if self.keys.iter().any(|k| k.path.eq_ignore_ascii_case(&new_path)) {
            return Err("A key with that name already exists");
        }
        let old_prefix = format!("{old_path}\\");
        let new_prefix = format!("{new_path}\\");
        for node in &mut self.keys {
            if node.path == old_path {
                node.path = new_path.clone();
            } else if node.path.starts_with(&old_prefix) {
                let suffix = &node.path[old_prefix.len()..];
                node.path = format!("{new_prefix}{suffix}");
            }
        }
        for fav in &mut self.favorites {
            if fav.key_path == old_path {
                fav.key_path = new_path.clone();
            } else if fav.key_path.starts_with(&old_prefix) {
                let suffix = &fav.key_path[old_prefix.len()..];
                fav.key_path = format!("{new_prefix}{suffix}");
            }
        }
        self.update_status_bar();
        Ok(new_path)
    }

    /// Renames the currently selected value in the current key.
    pub fn rename_selected_value(&mut self, new_name: &str) -> Result<String, &'static str> {
        let trimmed = new_name.trim();
        if trimmed.is_empty() {
            return Err("Value name cannot be empty");
        }
        let vidx = self.selected_value_index;
        let key = self.current_key_mut();
        let Some(cur) = key.values.get(vidx) else {
            return Err("No value selected");
        };
        if cur.name.is_empty() {
            return Err("Cannot rename (Default) value");
        }
        if cur.name.eq_ignore_ascii_case(trimmed) {
            key.values[vidx].name = trimmed.to_string();
            return Ok(trimmed.to_string());
        }
        if key.values.iter().any(|v| v.name.eq_ignore_ascii_case(trimmed)) {
            return Err("A value with that name already exists");
        }
        key.values[vidx].name = trimmed.to_string();
        Ok(trimmed.to_string())
    }

    /// Sets or inserts a value on the currently selected key and selects it.
    pub fn set_value(&mut self, name: &str, data: RegValueData) -> bool {
        if Self::key_depth(&self.current_key().path) == 0 {
            return false;
        }
        let key = self.current_key_mut();
        if let Some(pos) = key.values.iter().position(|v| v.name.eq_ignore_ascii_case(name)) {
            key.values[pos].data = data;
            self.selected_value_index = pos;
        } else {
            key.values.push(RegValueEntry {
                name: name.to_string(),
                data,
            });
            self.selected_value_index = key.values.len() - 1;
        }
        true
    }

    /// Deletes a named value from the currently selected key (resets `(Default)` if `name` is empty).
    pub fn delete_value(&mut self, name: &str) -> bool {
        let new_len = {
            let key = self.current_key_mut();
            let Some(pos) = key.values.iter().position(|v| v.name.eq_ignore_ascii_case(name)) else {
                return false;
            };
            if key.values[pos].name.is_empty() {
                key.values[pos].data = RegValueData::Sz(String::new());
            } else {
                key.values.remove(pos);
            }
            key.values.len()
        };
        if self.selected_value_index >= new_len {
            self.selected_value_index = new_len.saturating_sub(1);
        }
        true
    }

    /// Commits an active inline rename (if any).
    pub fn commit_inline_rename(&mut self) -> Result<(), &'static str> {
        let Some(state) = self.renaming.take() else {
            return Ok(());
        };
        self.disable_accelerators = false;
        match state.target {
            RenameTarget::Key(idx) => {
                self.selected_key_index = idx.min(self.keys.len().saturating_sub(1));
                self.rename_selected_key(&state.buffer).map(|_| ())
            }
            RenameTarget::Value(vidx) => {
                self.selected_value_index = vidx;
                self.rename_selected_value(&state.buffer).map(|_| ())
            }
        }
    }

    /// Cancels an active inline rename without applying changes.
    pub fn cancel_inline_rename(&mut self) {
        self.renaming = None;
        self.disable_accelerators = false;
    }

    /// Instantiates any authentic PE `RT_DIALOG` into `active_dialog` in exact
    /// `DLGTEMPLATE` HWND creation order (`DIALOG_BASE_HWND + 1..`).
    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = dialog_by_id(res_id) else {
            return false;
        };
        self.open_menu_index = None;
        self.cancel_inline_rename();
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        self.focused_dialog_control = None;
        match res_id {
            IDD_EDITSTRINGVALUE | IDD_EDITMULTISTRING => {
                if let Some(val) = self.current_key().values.get(self.selected_value_index) {
                    let display_name = if val.name.is_empty() {
                        "(Default)".to_string()
                    } else {
                        val.name.clone()
                    };
                    tree.set_dlg_item_text(IDC_VALUENAME, display_name);
                    let text = match &val.data {
                        RegValueData::Sz(s) | RegValueData::ExpandSz(s) => s.clone(),
                        RegValueData::MultiSz(lines) => lines.join("\r\n"),
                        other => other.display_data(),
                    };
                    tree.set_dlg_item_text(IDC_VALUEDATA, text);
                }
                self.focused_dialog_control = Some(IDC_VALUEDATA);
            }
            IDD_EDITDWORDVALUE => {
                self.dword_base = DwordBase::Hex;
                if let Some(val) = self.current_key().values.get(self.selected_value_index) {
                    tree.set_dlg_item_text(IDC_VALUENAME, val.name.clone());
                    let n = match val.data {
                        RegValueData::Dword(v) => v,
                        _ => 0,
                    };
                    tree.set_dlg_item_text(IDC_VALUEDATA, format!("{n:x}"));
                }
                Self::set_checked(&mut tree, IDC_HEXADECIMAL, true);
                Self::set_checked(&mut tree, IDC_DECIMAL, false);
                self.focused_dialog_control = Some(IDC_VALUEDATA);
            }
            IDD_EDITBINARYVALUE => {
                if let Some(val) = self.current_key().values.get(self.selected_value_index) {
                    tree.set_dlg_item_text(IDC_VALUENAME, val.name.clone());
                    let hex = match &val.data {
                        RegValueData::Binary(bytes) => bytes
                            .iter()
                            .map(|b| format!("{b:02X}"))
                            .collect::<Vec<_>>()
                            .join(" "),
                        RegValueData::Sz(s) | RegValueData::ExpandSz(s) => s
                            .encode_utf16()
                            .flat_map(|u| u.to_le_bytes())
                            .map(|b| format!("{b:02X}"))
                            .collect::<Vec<_>>()
                            .join(" "),
                        RegValueData::Dword(v) => v
                            .to_le_bytes()
                            .iter()
                            .map(|b| format!("{b:02X}"))
                            .collect::<Vec<_>>()
                            .join(" "),
                        RegValueData::MultiSz(lines) => lines
                            .join("\0")
                            .encode_utf16()
                            .flat_map(|u| u.to_le_bytes())
                            .map(|b| format!("{b:02X}"))
                            .collect::<Vec<_>>()
                            .join(" "),
                    };
                    tree.set_dlg_item_text(IDC_VALUEDATA, hex);
                }
                self.focused_dialog_control = Some(IDC_VALUEDATA);
            }
            IDD_REGFIND => {
                tree.set_dlg_item_text(IDC_FINDWHAT, self.find_options.query.clone());
                Self::set_checked(&mut tree, IDC_LOOKAT_KEYS, self.find_options.look_at_keys);
                Self::set_checked(&mut tree, IDC_LOOKAT_VALUES, self.find_options.look_at_values);
                Self::set_checked(&mut tree, IDC_LOOKAT_DATA, self.find_options.look_at_data);
                Self::set_checked(
                    &mut tree,
                    IDC_MATCHSTRINGONLY,
                    self.find_options.match_whole_string,
                );
                Self::refresh_find_ok_enabled(&mut tree);
                self.focused_dialog_control = Some(IDC_FINDWHAT);
            }
            IDD_ADDFAVORITE => {
                let default_name = Self::key_leaf_name(&self.current_key().path).to_string();
                tree.set_dlg_item_text(IDC_FAVORITENAME, default_name);
                self.focused_dialog_control = Some(IDC_FAVORITENAME);
            }
            IDD_REMOVEFAVORITE => {
                let joined = self
                    .favorites
                    .iter()
                    .map(|f| f.name.as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                tree.set_dlg_item_text(IDC_FAVORITES_LIST, joined);
            }
            IDD_LOADHIVE => {
                self.focused_dialog_control = Some(IDC_VALUEDATA);
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        true
    }

    fn refresh_find_ok_enabled(tree: &mut RecompDialogTree) {
        let keys_on = tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_LOOKAT_KEYS)
            .map(|c| c.checked)
            .unwrap_or(false);
        let vals_on = tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_LOOKAT_VALUES)
            .map(|c| c.checked)
            .unwrap_or(false);
        let data_on = tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_LOOKAT_DATA)
            .map(|c| c.checked)
            .unwrap_or(false);
        let has_text = !tree
            .get_dlg_item_text(IDC_FINDWHAT)
            .unwrap_or("")
            .is_empty();
        Self::set_enabled(tree, IDOK, has_text && (keys_on || vals_on || data_on));
    }

    fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
        if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.checked = checked;
        }
    }

    fn set_enabled(tree: &mut RecompDialogTree, control_id: u32, enabled: bool) {
        if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.enabled = enabled;
        }
    }

    /// Reassembled `RegEdit_UpdateStatusBar` (WM_USER + 1 = 0x0401).
    pub fn update_status_bar(&mut self) {
        let path = self.current_key().path.clone();
        self.main_window.set_dlg_item_text(IDC_STATUSBAR, path);
    }

    /// Reassembled `RegEdit_ResizeWindow`: lays out KeyTree, splitter gap,
    /// ValueList, and optional StatusBar.
    pub fn resize_window(&mut self, width: i32, height: i32) {
        let w = width.max(120);
        let h = height.max(80);
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };
        let status_h = if self.status_bar_visible {
            Self::STATUS_BAR_HEIGHT
        } else {
            0
        };
        let body_y = Self::MENU_BAR_HEIGHT;
        let body_h = (h - body_y - status_h).max(20);
        let split = self.split_x.clamp(40, (w - 40).max(40));
        self.split_x = split;
        if let Some(tree) = self
            .main_window
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_KEYTREE)
        {
            tree.rect = PxRect {
                x: 0,
                y: body_y,
                w: split,
                h: body_h,
            };
        }
        if let Some(list) = self
            .main_window
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_VALUELIST)
        {
            let x = split + Self::SPLITTER_WIDTH_PX;
            list.rect = PxRect {
                x,
                y: body_y,
                w: (w - x).max(20),
                h: body_h,
            };
        }
        if let Some(status) = self
            .main_window
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_STATUSBAR)
        {
            status.visible = self.status_bar_visible;
            status.rect = PxRect {
                x: 0,
                y: body_y + body_h,
                w,
                h: status_h,
            };
        }
    }

    /// Translates `(fVirt, key)` through `ACCEL_MAIN` and dispatches `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        if self.disable_accelerators {
            return None;
        }
        let cmd = ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)
            .map(|a| a.cmd)?;
        self.wm_command(cmd);
        Some(cmd)
    }

    fn dialog_origin(&self, width: i32, height: i32, dlg: &RecompDialogTree) -> (i32, i32, i32, i32) {
        const TITLEBAR_H: i32 = 20;
        let dlg_w = (dlg.client_size.w + 4).max(180);
        let dlg_h = (dlg.client_size.h + TITLEBAR_H + 4).max(96);
        let dx = ((width - dlg_w) / 2).max(2);
        let dy = ((height - dlg_h) / 2).max(2);
        (dx, dy, dlg_w, dlg_h)
    }

    fn handle_dialog_click(&mut self, x: i32, y: i32) -> bool {
        let Some(dlg) = self.active_dialog.as_ref() else {
            return false;
        };
        let win_w = self.main_window.client_size.w;
        let win_h = self.main_window.client_size.h;
        let (dx, dy, dlg_w, _dlg_h) = self.dialog_origin(win_w, win_h, dlg);
        // Close [X] button in title bar
        let close_rect = PxRect {
            x: dx + dlg_w - 18,
            y: dy + 4,
            w: 14,
            h: 13,
        };
        if close_rect.contains(x, y) {
            return self.dialog_command(IDCANCEL);
        }
        let lx = x - (dx + 2);
        let ly = y - (dy + 20);
        let hit = dlg.children.iter().rev().find(|c| {
            c.visible && c.enabled && c.class_name != "STATIC" && c.rect.contains(lx, ly)
        });
        let Some((ctrl_id, class_name)) = hit.map(|c| (c.control_id, c.class_name)) else {
            return true;
        };
        match class_name {
            "EDIT" | "HEX" => {
                // Skip read-only ES_READONLY (0x0800) value name field.
                let read_only = dlg
                    .children
                    .iter()
                    .find(|c| c.control_id == ctrl_id)
                    .map(|c| (c.style & 0x0800) != 0)
                    .unwrap_or(false);
                if !read_only {
                    self.focused_dialog_control = Some(ctrl_id);
                }
                true
            }
            "BUTTON" => {
                // Ignore groupboxes (BS_GROUPBOX = 0x07).
                let is_groupbox = dlg
                    .children
                    .iter()
                    .find(|c| c.control_id == ctrl_id)
                    .map(|c| (c.style & 0x0F) == 0x07)
                    .unwrap_or(false);
                if !is_groupbox {
                    self.dialog_command(ctrl_id)
                } else {
                    true
                }
            }
            _ => true,
        }
    }

    fn menu_bar_item_rects(&self) -> Vec<(usize, PxRect)> {
        let mut out = Vec::with_capacity(MENU_MAIN_ITEMS.len());
        let mut cx = 4;
        for (i, item) in MENU_MAIN_ITEMS.iter().enumerate() {
            let label = item.text.replace('&', "");
            let w = (label.len() as i32 * 7) + 12;
            out.push((
                i,
                PxRect {
                    x: cx,
                    y: 1,
                    w,
                    h: Self::MENU_BAR_HEIGHT - 2,
                },
            ));
            cx += w;
        }
        out
    }

    fn dropdown_menu_items(&self, menu_idx: usize) -> Vec<(u16, String, bool)> {
        let Some(top) = MENU_MAIN_ITEMS.get(menu_idx) else {
            return Vec::new();
        };
        let mut items = Vec::new();
        for child in top.children {
            if (child.flags & 0x0800) != 0 {
                items.push((0, String::new(), true));
            } else if !child.children.is_empty() {
                for sub in child.children {
                    if (sub.flags & 0x0800) != 0 {
                        continue;
                    }
                    let label = format!("New > {}", sub.text.replace('&', ""));
                    items.push((sub.id as u16, label, false));
                }
            } else {
                let label = child
                    .text
                    .replace('&', "")
                    .replace('\t', "  ");
                items.push((child.id as u16, label, false));
            }
        }
        if menu_idx == 3 && !self.favorites.is_empty() {
            items.push((0, String::new(), true));
            for (fi, fav) in self.favorites.iter().enumerate() {
                items.push((ID_FAVORITES_FIRST + fi as u16, fav.name.clone(), false));
            }
        }
        items
    }

    fn handle_main_lbutton_down(&mut self, x: i32, y: i32, is_double_click: bool) -> bool {
        if self.active_dialog.is_some() {
            return self.handle_dialog_click(x, y);
        }

        // Handle open dropdown menu click first.
        if let Some(menu_idx) = self.open_menu_index {
            let rects = self.menu_bar_item_rects();
            if let Some((_, mrect)) = rects.get(menu_idx) {
                let items = self.dropdown_menu_items(menu_idx);
                let pop_x = mrect.x;
                let pop_y = Self::MENU_BAR_HEIGHT;
                let pop_w = 190;
                let mut cur_y = pop_y + 3;
                for (cmd, _label, is_sep) in &items {
                    let item_h = if *is_sep { 7 } else { 18 };
                    let r = PxRect {
                        x: pop_x,
                        y: cur_y,
                        w: pop_w,
                        h: item_h,
                    };
                    if r.contains(x, y) {
                        self.open_menu_index = None;
                        if !is_sep && *cmd != 0 {
                            return self.wm_command(*cmd);
                        }
                        return true;
                    }
                    cur_y += item_h;
                }
            }
        }

        // Menu bar hit test.
        if y >= 0 && y < Self::MENU_BAR_HEIGHT {
            for (i, r) in self.menu_bar_item_rects() {
                if r.contains(x, y) {
                    self.open_menu_index = if self.open_menu_index == Some(i) {
                        None
                    } else {
                        Some(i)
                    };
                    return true;
                }
            }
            self.open_menu_index = None;
            return true;
        }
        self.open_menu_index = None;

        // Commit any active inline rename when clicking elsewhere.
        if self.renaming.is_some() {
            let _ = self.commit_inline_rename();
        }

        let body_y = Self::MENU_BAR_HEIGHT;
        let status_h = if self.status_bar_visible {
            Self::STATUS_BAR_HEIGHT
        } else {
            0
        };
        let body_bottom = self.main_window.client_size.h - status_h;
        if y < body_y || y >= body_bottom {
            return true;
        }

        // Splitter bar hit test.
        if x >= self.split_x && x < self.split_x + Self::SPLITTER_WIDTH_PX {
            self.dragging_splitter = true;
            return true;
        }

        // KeyTree pane hit test.
        if x >= 0 && x < self.split_x {
            self.focus_pane = FocusPane::KeyTree;
            let rel_y = y - body_y - 3;
            if rel_y >= 0 {
                let row = (rel_y / Self::ROW_HEIGHT) as usize + self.tree_scroll;
                let visible = self.visible_tree_indices();
                if let Some(&key_idx) = visible.get(row) {
                    let depth = Self::key_depth(&self.keys[key_idx].path) as i32;
                    let toggle_x = 6 + depth * 14;
                    let clicked_toggle = x >= toggle_x - 2 && x <= toggle_x + 11;
                    let has_kids = self.key_has_children(key_idx);
                    if (clicked_toggle || is_double_click) && has_kids {
                        self.keys[key_idx].expanded = !self.keys[key_idx].expanded;
                    }
                    self.selected_key_index = key_idx;
                    self.selected_value_index = 0;
                    self.value_scroll = 0;
                    self.update_status_bar();
                }
            }
            return true;
        }

        // ValueList pane hit test.
        if x >= self.split_x + Self::SPLITTER_WIDTH_PX {
            self.focus_pane = FocusPane::ValueList;
            let list_top = body_y + Self::LIST_HEADER_HEIGHT + 2;
            if y >= list_top {
                let row = ((y - list_top) / Self::ROW_HEIGHT) as usize + self.value_scroll;
                if row < self.current_key().values.len() {
                    self.selected_value_index = row;
                    if is_double_click {
                        self.on_value_list_command(ID_VALUELIST_MODIFY);
                    }
                }
            }
            return true;
        }

        true
    }

    fn handle_dialog_char(&mut self, ch: char) -> bool {
        let Some(ctrl_id) = self.focused_dialog_control else {
            return false;
        };
        let Some(dlg) = self.active_dialog.as_mut() else {
            return false;
        };
        let dlg_id = dlg.dialog_res_id;
        if let Some(ctrl) = dlg.children.iter_mut().find(|c| c.control_id == ctrl_id) {
            if ch == '\x08' {
                ctrl.text.pop();
            } else if !ch.is_control() {
                ctrl.text.push(ch);
            }
        }
        if dlg_id == IDD_REGFIND {
            Self::refresh_find_ok_enabled(dlg);
        }
        true
    }

    fn handle_keydown(&mut self, vk: u32) -> bool {
        const VK_BACK: u32 = 0x08;
        const VK_TAB: u32 = 0x09;
        const VK_RETURN: u32 = 0x0D;
        const VK_ESCAPE: u32 = 0x1B;
        const VK_LEFT: u32 = 0x25;
        const VK_UP: u32 = 0x26;
        const VK_RIGHT: u32 = 0x27;
        const VK_DOWN: u32 = 0x28;
        const VK_DELETE: u32 = 0x2E;
        const VK_F2: u32 = 0x71;
        const VK_F3: u32 = 0x72;
        const VK_F5: u32 = 0x74;
        const VK_F6: u32 = 0x75;

        if self.active_dialog.is_some() {
            return match vk {
                VK_RETURN => self.dialog_command(IDOK),
                VK_ESCAPE => self.dialog_command(IDCANCEL),
                VK_BACK => self.handle_dialog_char('\x08'),
                0x20..=0x7E => self.handle_dialog_char((vk as u8) as char),
                _ => false,
            };
        }

        if let Some(rename) = self.renaming.as_mut() {
            return match vk {
                VK_RETURN => {
                    let _ = self.commit_inline_rename();
                    true
                }
                VK_ESCAPE => {
                    self.cancel_inline_rename();
                    true
                }
                VK_BACK => {
                    rename.buffer.pop();
                    true
                }
                0x20..=0x7E => {
                    rename.buffer.push((vk as u8) as char);
                    true
                }
                _ => true,
            };
        }

        match vk {
            VK_TAB | VK_F6 => self.wm_command(ID_CYCLEFOCUS),
            VK_DELETE => self.wm_command(ID_EDIT_DELETE),
            VK_F2 => self.wm_command(ID_EDIT_RENAME),
            VK_F3 => self.wm_command(ID_EDIT_FINDNEXT),
            VK_F5 => self.wm_command(ID_VIEW_REFRESH),
            VK_ESCAPE => {
                self.open_menu_index = None;
                true
            }
            VK_UP => {
                match self.focus_pane {
                    FocusPane::KeyTree => {
                        let visible = self.visible_tree_indices();
                        if let Some(pos) = visible.iter().position(|&i| i == self.selected_key_index) {
                            if pos > 0 {
                                self.selected_key_index = visible[pos - 1];
                                self.selected_value_index = 0;
                                self.value_scroll = 0;
                                if pos - 1 < self.tree_scroll {
                                    self.tree_scroll = pos - 1;
                                }
                                self.update_status_bar();
                            }
                        }
                    }
                    FocusPane::ValueList => {
                        if self.selected_value_index > 0 {
                            self.selected_value_index -= 1;
                            if self.selected_value_index < self.value_scroll {
                                self.value_scroll = self.selected_value_index;
                            }
                        }
                    }
                }
                true
            }
            VK_DOWN => {
                match self.focus_pane {
                    FocusPane::KeyTree => {
                        let visible = self.visible_tree_indices();
                        if let Some(pos) = visible.iter().position(|&i| i == self.selected_key_index) {
                            if pos + 1 < visible.len() {
                                self.selected_key_index = visible[pos + 1];
                                self.selected_value_index = 0;
                                self.value_scroll = 0;
                                self.update_status_bar();
                            }
                        }
                    }
                    FocusPane::ValueList => {
                        let len = self.current_key().values.len();
                        if self.selected_value_index + 1 < len {
                            self.selected_value_index += 1;
                        }
                    }
                }
                true
            }
            VK_RIGHT => {
                if self.focus_pane == FocusPane::KeyTree {
                    let idx = self.selected_key_index;
                    if self.key_has_children(idx) {
                        if !self.keys[idx].expanded {
                            self.keys[idx].expanded = true;
                        } else {
                            let visible = self.visible_tree_indices();
                            if let Some(pos) = visible.iter().position(|&i| i == idx) {
                                if pos + 1 < visible.len() {
                                    self.selected_key_index = visible[pos + 1];
                                    self.selected_value_index = 0;
                                    self.update_status_bar();
                                }
                            }
                        }
                    }
                }
                true
            }
            VK_LEFT => {
                if self.focus_pane == FocusPane::KeyTree {
                    let idx = self.selected_key_index;
                    if self.keys[idx].expanded && self.key_has_children(idx) {
                        self.keys[idx].expanded = false;
                    } else if let Some(parent) = Self::parent_path(&self.keys[idx].path).map(|s| s.to_string()) {
                        if let Some(pidx) = self.keys.iter().position(|k| k.path == parent) {
                            self.selected_key_index = pidx;
                            self.selected_value_index = 0;
                            self.update_status_bar();
                        }
                    }
                }
                true
            }
            VK_RETURN => match self.focus_pane {
                FocusPane::KeyTree => self.on_key_tree_command(ID_KEYTREE_TOGGLE),
                FocusPane::ValueList => self.on_value_list_command(ID_VALUELIST_MODIFY),
            },
            _ => false,
        }
    }

    /// Reassembled `RegEditWndProc` message dispatch.
    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_SIZE => {
                let w = (lparam & 0xFFFF) as i16 as i32;
                let h = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.resize_window(w, h);
                true
            }
            WM_COMMAND => {
                let cmd = (wparam & 0xFFFF) as u16;
                self.wm_command(cmd)
            }
            WM_USER_UPDATESTATUSBAR => {
                self.update_status_bar();
                true
            }
            WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_main_lbutton_down(x, y, false)
            }
            WM_LBUTTONDBLCLK => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_main_lbutton_down(x, y, true)
            }
            WM_MOUSEMOVE => {
                if self.dragging_splitter {
                    let x = (lparam & 0xFFFF) as i16 as i32;
                    let w = self.main_window.client_size.w;
                    let h = self.main_window.client_size.h;
                    self.split_x = x.clamp(40, (w - 40).max(40));
                    self.resize_window(w, h);
                }
                true
            }
            WM_LBUTTONUP => {
                self.dragging_splitter = false;
                true
            }
            WM_RBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.handle_main_lbutton_down(x, y, false);
                self.events.push(RegEditEvent::ContextMenuRequested(self.focus_pane));
                true
            }
            WM_KEYDOWN => self.handle_keydown(wparam),
            WM_CHAR => {
                let Some(ch) = char::from_u32(wparam) else {
                    return false;
                };
                if self.active_dialog.is_some() {
                    self.handle_dialog_char(ch)
                } else if let Some(rename) = self.renaming.as_mut() {
                    if ch == '\x08' {
                        rename.buffer.pop();
                    } else if ch == '\r' || ch == '\n' {
                        let _ = self.commit_inline_rename();
                    } else if ch == '\x1B' {
                        self.cancel_inline_rename();
                    } else if !ch.is_control() {
                        rename.buffer.push(ch);
                    }
                    true
                } else {
                    false
                }
            }
            WM_CONTEXTMENU => {
                self.events.push(RegEditEvent::ContextMenuRequested(self.focus_pane));
                true
            }
            WM_CLOSE | WM_DESTROY => {
                self.closed = true;
                self.events.push(RegEditEvent::ExitRequested);
                true
            }
            WM_ACTIVATE | WM_SETFOCUS | WM_PAINT | WM_SYSCOLORCHANGE | WM_SETTINGCHANGE
            | WM_TIMER | WM_INITMENU | WM_INITMENUPOPUP | WM_MENUSELECT | WM_NOTIFY => true,
            _ => false,
        }
    }

    /// Reassembled `RegEdit_OnCommand` (exact IDA Pro command ID routing).
    pub fn wm_command(&mut self, cmd: u16) -> bool {
        if (896..=1023).contains(&cmd) {
            return match self.focus_pane {
                FocusPane::KeyTree => self.on_key_tree_command(cmd),
                FocusPane::ValueList => self.on_value_list_command(cmd),
            };
        }

        match cmd {
            ID_CYCLEFOCUS => {
                self.focus_pane = match self.focus_pane {
                    FocusPane::KeyTree => FocusPane::ValueList,
                    FocusPane::ValueList => FocusPane::KeyTree,
                };
                true
            }
            ID_VIEW_REFRESH => {
                self.refresh_count += 1;
                self.update_status_bar();
                true
            }
            ID_REGISTRY_CONNECT => {
                self.events.push(RegEditEvent::ConnectNetworkRequested);
                true
            }
            ID_REGISTRY_IMPORT => {
                self.events.push(RegEditEvent::ImportRequested);
                self.open_dialog(IDD_REGIMPORT);
                true
            }
            ID_REGISTRY_EXPORT => {
                let path = self.current_key().path.clone();
                self.events.push(RegEditEvent::ExportRequested(path));
                self.open_dialog(IDD_REGEXPORT);
                true
            }
            ID_REGISTRY_PRINT => {
                self.events.push(RegEditEvent::PrintRequested);
                self.open_dialog(IDD_REGPRINTABORT);
                true
            }
            ID_REGISTRY_EXIT => {
                self.closed = true;
                self.events.push(RegEditEvent::ExitRequested);
                true
            }
            ID_EDIT_FIND => {
                self.open_dialog(IDD_REGFIND);
                true
            }
            ID_EDIT_FINDNEXT => {
                self.run_find_next();
                true
            }
            ID_EDIT_NEW_KEY => {
                self.create_new_subkey();
                true
            }
            ID_EDIT_NEW_STRINGVALUE => {
                self.create_new_value(RegValueData::Sz(String::new()));
                true
            }
            ID_EDIT_NEW_BINARYVALUE => {
                self.create_new_value(RegValueData::Binary(Vec::new()));
                true
            }
            ID_EDIT_NEW_DWORDVALUE => {
                self.create_new_value(RegValueData::Dword(0));
                true
            }
            ID_EDIT_NEW_MULTISTRINGVALUE => {
                self.create_new_value(RegValueData::MultiSz(Vec::new()));
                true
            }
            ID_EDIT_NEW_EXPANDSTRINGVALUE => {
                self.create_new_value(RegValueData::ExpandSz(String::new()));
                true
            }
            ID_EDIT_COPYKEYNAME => {
                let path = self.current_key().path.clone();
                self.clipboard_key_name = Some(path.clone());
                self.events.push(RegEditEvent::CopiedKeyName(path));
                true
            }
            ID_EDIT_PERMISSIONS => {
                let path = self.current_key().path.clone();
                self.events.push(RegEditEvent::PermissionsRequested(path));
                true
            }
            ID_VIEW_STATUSBAR => {
                self.status_bar_visible = !self.status_bar_visible;
                let w = self.main_window.client_size.w;
                let h = self.main_window.client_size.h;
                self.resize_window(w, h);
                true
            }
            ID_VIEW_SPLIT => {
                self.events.push(RegEditEvent::SplitModeEntered);
                true
            }
            ID_VIEW_DISPLAYBINARYDATA => {
                self.open_dialog(IDD_DISPLAYBINARY_2020);
                true
            }
            ID_REGISTRY_LOADHIVE => {
                self.events.push(RegEditEvent::LoadHiveRequested);
                self.open_dialog(IDD_LOADHIVE);
                true
            }
            ID_REGISTRY_UNLOADHIVE => {
                self.events.push(RegEditEvent::UnloadHiveRequested);
                true
            }
            ID_REGISTRY_DISCONNECT => {
                self.events.push(RegEditEvent::DisconnectNetworkRequested);
                self.open_dialog(IDD_REGDISCONNECT);
                true
            }
            ID_HELP_TOPICS => {
                self.events.push(RegEditEvent::HelpTopicsRequested);
                true
            }
            ID_HELP_ABOUT => {
                self.events.push(RegEditEvent::AboutRequested);
                true
            }
            ID_FAVORITES_REMOVEFAVORITE => {
                self.open_dialog(IDD_REMOVEFAVORITE);
                true
            }
            ID_FAVORITES_ADDTOFAVORITES => {
                self.open_dialog(IDD_ADDFAVORITE);
                true
            }
            id if id >= ID_FAVORITES_FIRST => {
                let idx = (id - ID_FAVORITES_FIRST) as usize;
                if let Some(fav) = self.favorites.get(idx).cloned() {
                    return self.select_key_by_path(&fav.key_path);
                }
                false
            }
            _ => false,
        }
    }

    /// Reassembled `RegEdit_OnKeyTreeCommand`.
    fn on_key_tree_command(&mut self, cmd: u16) -> bool {
        match cmd {
            ID_CONTEXTMENU => {
                self.events.push(RegEditEvent::ContextMenuRequested(FocusPane::KeyTree));
                true
            }
            ID_EDIT_DELETE => {
                // Root "My Computer" and direct top-level hives cannot be deleted.
                let path = self.current_key().path.clone();
                if Self::key_depth(&path) >= 2 {
                    let prefix = format!("{path}\\");
                    let parent = Self::parent_path(&path).map(|s| s.to_string());
                    self.keys
                        .retain(|k| k.path != path && !k.path.starts_with(&prefix));
                    self.favorites
                        .retain(|f| f.key_path != path && !f.key_path.starts_with(&prefix));
                    if let Some(p) = parent {
                        if let Some(pidx) = self.keys.iter().position(|k| k.path == p) {
                            self.selected_key_index = pidx;
                        } else {
                            self.selected_key_index =
                                self.selected_key_index.min(self.keys.len().saturating_sub(1));
                        }
                    } else {
                        self.selected_key_index = self.selected_key_index.saturating_sub(1);
                    }
                    self.selected_value_index = 0;
                    self.value_scroll = 0;
                    self.update_status_bar();
                }
                true
            }
            ID_EDIT_RENAME => {
                let idx = self.selected_key_index.min(self.keys.len().saturating_sub(1));
                let path = &self.keys[idx].path;
                if Self::key_depth(path) >= 2 {
                    self.renaming = Some(InlineRenameState {
                        target: RenameTarget::Key(idx),
                        buffer: Self::key_leaf_name(path).to_string(),
                    });
                    self.disable_accelerators = true;
                }
                true
            }
            ID_KEYTREE_TOGGLE => {
                let idx = self.selected_key_index.min(self.keys.len().saturating_sub(1));
                if self.key_has_children(idx) {
                    self.keys[idx].expanded = !self.keys[idx].expanded;
                }
                true
            }
            _ => false,
        }
    }

    /// Reassembled `RegEdit_OnValueListCommand`.
    fn on_value_list_command(&mut self, cmd: u16) -> bool {
        match cmd {
            ID_CONTEXTMENU => {
                self.events.push(RegEditEvent::ContextMenuRequested(FocusPane::ValueList));
                true
            }
            ID_VALUELIST_MODIFY => {
                let dlg_id = match self
                    .current_key()
                    .values
                    .get(self.selected_value_index)
                    .map(|v| &v.data)
                {
                    Some(RegValueData::Sz(_)) | Some(RegValueData::ExpandSz(_)) => {
                        Some(IDD_EDITSTRINGVALUE)
                    }
                    Some(RegValueData::Dword(_)) => Some(IDD_EDITDWORDVALUE),
                    Some(RegValueData::Binary(_)) => Some(IDD_EDITBINARYVALUE),
                    Some(RegValueData::MultiSz(_)) => Some(IDD_EDITMULTISTRING),
                    None => None,
                };
                if let Some(id) = dlg_id {
                    self.open_dialog(id);
                }
                true
            }
            ID_VALUELIST_MODIFYBINARY => {
                if self.current_key().values.get(self.selected_value_index).is_some() {
                    self.open_dialog(IDD_EDITBINARYVALUE);
                }
                true
            }
            ID_EDIT_DELETE => {
                let idx = self.selected_value_index;
                let key = self.current_key_mut();
                if idx < key.values.len() {
                    if key.values[idx].name.is_empty() {
                        key.values[idx].data = RegValueData::Sz(String::new());
                    } else {
                        key.values.remove(idx);
                        self.selected_value_index = idx.min(key.values.len().saturating_sub(1));
                    }
                }
                true
            }
            ID_EDIT_RENAME => {
                let idx = self.selected_value_index;
                if let Some(val) = self.current_key().values.get(idx) {
                    if !val.name.is_empty() {
                        self.renaming = Some(InlineRenameState {
                            target: RenameTarget::Value(idx),
                            buffer: val.name.clone(),
                        });
                        self.disable_accelerators = true;
                    }
                }
                true
            }
            _ => false,
        }
    }

    fn parse_dword_text(raw: &str, base: DwordBase) -> Option<u32> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Some(0);
        }
        match base {
            DwordBase::Hex => {
                let stripped = trimmed
                    .strip_prefix("0x")
                    .or_else(|| trimmed.strip_prefix("0X"))
                    .unwrap_or(trimmed);
                u32::from_str_radix(stripped, 16).ok()
            }
            DwordBase::Decimal => trimmed.parse::<u32>().ok(),
        }
    }

    /// Reassembled modal `DlgProc` command dispatch for the currently open PE dialog.
    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(dlg_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match dlg_id {
            IDD_EDITSTRINGVALUE | IDD_EDITMULTISTRING => match control_id {
                IDOK => {
                    let text = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_VALUEDATA))
                        .unwrap_or("")
                        .to_string();
                    let val_idx = self.selected_value_index;
                    if let Some(entry) = self.current_key_mut().values.get_mut(val_idx) {
                        match &mut entry.data {
                            RegValueData::Sz(s) | RegValueData::ExpandSz(s) => *s = text,
                            RegValueData::MultiSz(lines) => {
                                *lines = text
                                    .split(|c| c == '\r' || c == '\n')
                                    .filter(|s| !s.is_empty())
                                    .map(|s| s.to_string())
                                    .collect();
                            }
                            _ => {}
                        }
                    }
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                _ => false,
            },
            IDD_EDITDWORDVALUE => match control_id {
                IDC_HEXADECIMAL | IDC_DECIMAL => {
                    let target_base = if control_id == IDC_HEXADECIMAL {
                        DwordBase::Hex
                    } else {
                        DwordBase::Decimal
                    };
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        let raw = dlg
                            .get_dlg_item_text(IDC_VALUEDATA)
                            .unwrap_or("0")
                            .to_string();
                        if let Some(val) = Self::parse_dword_text(&raw, self.dword_base) {
                            self.dword_base = target_base;
                            let formatted = match target_base {
                                DwordBase::Hex => format!("{val:x}"),
                                DwordBase::Decimal => format!("{val}"),
                            };
                            dlg.set_dlg_item_text(IDC_VALUEDATA, formatted);
                            Self::set_checked(dlg, IDC_HEXADECIMAL, target_base == DwordBase::Hex);
                            Self::set_checked(dlg, IDC_DECIMAL, target_base == DwordBase::Decimal);
                        }
                    }
                    true
                }
                IDOK => {
                    let raw = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_VALUEDATA))
                        .unwrap_or("0")
                        .to_string();
                    if let Some(val) = Self::parse_dword_text(&raw, self.dword_base) {
                        let val_idx = self.selected_value_index;
                        if let Some(entry) = self.current_key_mut().values.get_mut(val_idx) {
                            entry.data = RegValueData::Dword(val);
                        }
                        self.active_dialog = None;
                        self.focused_dialog_control = None;
                    }
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                _ => false,
            },
            IDD_EDITBINARYVALUE => match control_id {
                IDOK => {
                    let raw = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_VALUEDATA))
                        .unwrap_or("")
                        .to_string();
                    let bytes: Vec<u8> = raw
                        .split_whitespace()
                        .filter_map(|tok| u8::from_str_radix(tok, 16).ok())
                        .collect();
                    let val_idx = self.selected_value_index;
                    if let Some(entry) = self.current_key_mut().values.get_mut(val_idx) {
                        entry.data = RegValueData::Binary(bytes);
                    }
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                _ => false,
            },
            IDD_REGFIND => match control_id {
                IDC_LOOKAT_KEYS | IDC_LOOKAT_VALUES | IDC_LOOKAT_DATA | IDC_MATCHSTRINGONLY => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(ctrl) = dlg.children.iter_mut().find(|c| c.control_id == control_id) {
                            ctrl.checked = !ctrl.checked;
                        }
                        Self::refresh_find_ok_enabled(dlg);
                    }
                    true
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.as_ref() {
                        self.find_options.query = dlg
                            .get_dlg_item_text(IDC_FINDWHAT)
                            .unwrap_or("")
                            .to_string();
                        self.find_options.look_at_keys = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_LOOKAT_KEYS)
                            .map(|c| c.checked)
                            .unwrap_or(true);
                        self.find_options.look_at_values = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_LOOKAT_VALUES)
                            .map(|c| c.checked)
                            .unwrap_or(true);
                        self.find_options.look_at_data = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_LOOKAT_DATA)
                            .map(|c| c.checked)
                            .unwrap_or(true);
                        self.find_options.match_whole_string = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_MATCHSTRINGONLY)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                    }
                    if self.find_options.query.is_empty()
                        || (!self.find_options.look_at_keys
                            && !self.find_options.look_at_values
                            && !self.find_options.look_at_data)
                    {
                        return true;
                    }
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    self.run_find_next();
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                _ => false,
            },
            IDD_ADDFAVORITE => match control_id {
                IDOK => {
                    let name = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_FAVORITENAME))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if !name.is_empty()
                        && !self.favorites.iter().any(|f| f.name.eq_ignore_ascii_case(&name))
                    {
                        let key_path = self.current_key().path.clone();
                        self.favorites.push(RegFavorite { name, key_path });
                    }
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                _ => false,
            },
            IDD_REMOVEFAVORITE => match control_id {
                IDOK => {
                    if !self.favorites.is_empty() {
                        self.favorites.pop();
                    }
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                _ => false,
            },
            _ => match control_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    self.focused_dialog_control = None;
                    true
                }
                _ => false,
            },
        }
    }

    fn create_new_subkey(&mut self) {
        let parent = self.current_key().path.clone();
        if Self::key_depth(&parent) == 0 {
            return;
        }
        let mut n = 1u32;
        let name = loop {
            let candidate = format!("New Key #{n}");
            let full = format!("{parent}\\{candidate}");
            if !self.keys.iter().any(|k| k.path.eq_ignore_ascii_case(&full)) {
                break candidate;
            }
            n += 1;
        };
        let _ = self.create_subkey(&name);
    }

    fn create_new_value(&mut self, data: RegValueData) {
        if Self::key_depth(&self.current_key().path) == 0 {
            return;
        }
        let key = self.current_key_mut();
        let mut n = 1u32;
        let name = loop {
            let candidate = format!("New Value #{n}");
            if !key.values.iter().any(|v| v.name.eq_ignore_ascii_case(&candidate)) {
                break candidate;
            }
            n += 1;
        };
        key.values.push(RegValueEntry { name, data });
        self.selected_value_index = key.values.len() - 1;
        self.focus_pane = FocusPane::ValueList;
    }

    fn run_find_next(&mut self) {
        if self.find_options.query.is_empty() {
            self.open_dialog(IDD_REGFIND);
            return;
        }
        let needle = self.find_options.query.to_lowercase();
        let whole = self.find_options.match_whole_string;
        let matches = |haystack: &str| -> bool {
            let low = haystack.to_lowercase();
            if whole {
                low == needle
            } else {
                low.contains(&needle)
            }
        };

        // Build ordered search positions across all keys and values so F3 steps through
        // multiple matches within the same key as well as across hives.
        let mut positions: Vec<(usize, Option<usize>)> = Vec::new();
        for (kidx, node) in self.keys.iter().enumerate() {
            positions.push((kidx, None));
            for vidx in 0..node.values.len() {
                positions.push((kidx, Some(vidx)));
            }
        }
        if positions.is_empty() {
            self.events
                .push(RegEditEvent::FindNotFound(self.find_options.query.clone()));
            return;
        }

        let current_cursor = match self.focus_pane {
            FocusPane::KeyTree => (self.selected_key_index, None),
            FocusPane::ValueList => (self.selected_key_index, Some(self.selected_value_index)),
        };
        let start = positions
            .iter()
            .position(|&p| p == current_cursor)
            .map(|p| (p + 1) % positions.len())
            .unwrap_or(0);

        for offset in 0..positions.len() {
            let (kidx, opt_vidx) = positions[(start + offset) % positions.len()];
            let node = &self.keys[kidx];
            match opt_vidx {
                None => {
                    let leaf = Self::key_leaf_name(&node.path);
                    if self.find_options.look_at_keys && matches(leaf) {
                        let matched_path = node.path.clone();
                        self.expand_ancestors_of(kidx);
                        self.selected_key_index = kidx;
                        self.selected_value_index = 0;
                        self.focus_pane = FocusPane::KeyTree;
                        self.last_find_cursor = Some((kidx, None));
                        self.update_status_bar();
                        self.events.push(RegEditEvent::FindMatched(matched_path));
                        return;
                    }
                }
                Some(vidx) => {
                    let val = &node.values[vidx];
                    let hit_val = self.find_options.look_at_values
                        && !val.name.is_empty()
                        && matches(&val.name);
                    let hit_data =
                        self.find_options.look_at_data && matches(&val.data.display_data());
                    if hit_val || hit_data {
                        let matched_path = node.path.clone();
                        self.expand_ancestors_of(kidx);
                        self.selected_key_index = kidx;
                        self.selected_value_index = vidx;
                        self.focus_pane = FocusPane::ValueList;
                        self.last_find_cursor = Some((kidx, Some(vidx)));
                        self.update_status_bar();
                        self.events.push(RegEditEvent::FindMatched(matched_path));
                        return;
                    }
                }
            }
        }

        self.events
            .push(RegEditEvent::FindNotFound(self.find_options.query.clone()));
    }

    // -----------------------------------------------------------------------
    // Crisp Win2k/XP RGBA32 software renderer
    // -----------------------------------------------------------------------

    fn put_px(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, c: [u8; 4]) {
        if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
            return;
        }
        let off = (y as usize * w + x as usize) * 4;
        buf[off..off + 4].copy_from_slice(&c);
    }

    fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, c: [u8; 4]) {
        let x0 = r.x.max(0).min(w as i32);
        let y0 = r.y.max(0).min(h as i32);
        let x1 = (r.x + r.w).max(0).min(w as i32);
        let y1 = (r.y + r.h).max(0).min(h as i32);
        for yy in y0..y1 {
            let row_off = yy as usize * w;
            for xx in x0..x1 {
                let off = (row_off + xx as usize) * 4;
                buf[off..off + 4].copy_from_slice(&c);
            }
        }
    }

    fn draw_hline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, c: [u8; 4]) {
        for dx in 0..len {
            Self::put_px(buf, w, h, x + dx, y, c);
        }
    }

    fn draw_vline(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, len: i32, c: [u8; 4]) {
        for dy in 0..len {
            Self::put_px(buf, w, h, x, y + dy, c);
        }
    }

    fn draw_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, raised: bool) {
        if r.w < 2 || r.h < 2 {
            return;
        }
        let (tl_outer, br_outer, tl_inner, br_inner) = if raised {
            (
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0x40, 0x40, 0x40, 0xFF],
                [0xDF, 0xDF, 0xDF, 0xFF],
                [0x80, 0x80, 0x80, 0xFF],
            )
        } else {
            (
                [0x80, 0x80, 0x80, 0xFF],
                [0xFF, 0xFF, 0xFF, 0xFF],
                [0x40, 0x40, 0x40, 0xFF],
                [0xDF, 0xDF, 0xDF, 0xFF],
            )
        };
        Self::draw_hline(buf, w, h, r.x, r.y, r.w, tl_outer);
        Self::draw_vline(buf, w, h, r.x, r.y, r.h, tl_outer);
        Self::draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, br_outer);
        Self::draw_vline(buf, w, h, r.x + r.w - 1, r.y, r.h, br_outer);
        if r.w >= 4 && r.h >= 4 {
            Self::draw_hline(buf, w, h, r.x + 1, r.y + 1, r.w - 2, tl_inner);
            Self::draw_vline(buf, w, h, r.x + 1, r.y + 1, r.h - 2, tl_inner);
            Self::draw_hline(buf, w, h, r.x + 1, r.y + r.h - 2, r.w - 2, br_inner);
            Self::draw_vline(buf, w, h, r.x + r.w - 2, r.y + 1, r.h - 2, br_inner);
        }
    }

    fn draw_plus_minus_box(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, expanded: bool) {
        let box_r = PxRect { x, y, w: 9, h: 9 };
        Self::fill_rect(buf, w, h, box_r, [0xFF, 0xFF, 0xFF, 0xFF]);
        let border = [0x80, 0x80, 0x80, 0xFF];
        Self::draw_hline(buf, w, h, x, y, 9, border);
        Self::draw_hline(buf, w, h, x, y + 8, 9, border);
        Self::draw_vline(buf, w, h, x, y, 9, border);
        Self::draw_vline(buf, w, h, x + 8, y, 9, border);
        let black = [0x00, 0x00, 0x00, 0xFF];
        Self::draw_hline(buf, w, h, x + 2, y + 4, 5, black);
        if !expanded {
            Self::draw_vline(buf, w, h, x + 4, y + 2, 5, black);
        }
    }

    fn draw_folder_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, open: bool) {
        let outline = [0x88, 0x6B, 0x1E, 0xFF];
        let back_fill = [0xE6, 0xBD, 0x45, 0xFF];
        let front_fill = if open {
            [0xFF, 0xE6, 0x7A, 0xFF]
        } else {
            [0xF6, 0xD2, 0x56, 0xFF]
        };
        let hi_edge = [0xFF, 0xF5, 0xB8, 0xFF];
        // Back folder tab + body
        Self::fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 1, w: 5, h: 2 }, back_fill);
        Self::draw_hline(buf, w, h, x + 1, y, 5, outline);
        Self::put_px(buf, w, h, x, y + 1, outline);
        Self::put_px(buf, w, h, x + 6, y + 1, outline);
        if open {
            // Back sheet visible behind open flap
            Self::fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 2, w: 10, h: 4 }, back_fill);
            Self::draw_hline(buf, w, h, x, y + 2, 12, outline);
            Self::draw_vline(buf, w, h, x, y + 2, 9, outline);
            // Angled front open flap
            let flap = PxRect { x: x + 1, y: y + 5, w: 12, h: 6 };
            Self::fill_rect(buf, w, h, flap, front_fill);
            Self::draw_hline(buf, w, h, x + 1, y + 5, 12, hi_edge);
            Self::draw_hline(buf, w, h, x + 1, y + 4, 12, outline);
            Self::draw_hline(buf, w, h, x, y + 10, 13, outline);
            Self::draw_vline(buf, w, h, x + 12, y + 4, 7, outline);
        } else {
            let body = PxRect { x, y: y + 2, w: 13, h: 9 };
            Self::fill_rect(buf, w, h, body, front_fill);
            Self::draw_hline(buf, w, h, x + 1, y + 3, 11, hi_edge);
            Self::draw_hline(buf, w, h, x, y + 2, 13, outline);
            Self::draw_hline(buf, w, h, x, y + 10, 13, outline);
            Self::draw_vline(buf, w, h, x, y + 2, 9, outline);
            Self::draw_vline(buf, w, h, x + 12, y + 2, 9, outline);
        }
    }

    fn draw_computer_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32) {
        // Monitor outer bezel + screen + highlight + stand + base
        let bezel = [0x4E, 0x5A, 0x68, 0xFF];
        let screen = [0x36, 0x7A, 0xC4, 0xFF];
        let screen_hi = [0x78, 0xB8, 0xF0, 0xFF];
        Self::fill_rect(buf, w, h, PxRect { x, y, w: 13, h: 9 }, bezel);
        Self::fill_rect(buf, w, h, PxRect { x: x + 1, y: y + 1, w: 11, h: 7 }, screen);
        Self::draw_hline(buf, w, h, x + 2, y + 2, 9, screen_hi);
        Self::fill_rect(buf, w, h, PxRect { x: x + 5, y: y + 9, w: 3, h: 2 }, [0x68, 0x72, 0x80, 0xFF]);
        Self::fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 11, w: 9, h: 2 }, bezel);
    }

    fn draw_value_icon(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, is_string: bool) {
        let page = PxRect { x, y, w: 12, h: 12 };
        Self::fill_rect(buf, w, h, page, [0xFF, 0xFF, 0xFF, 0xFF]);
        let border = [0x80, 0x80, 0x80, 0xFF];
        Self::draw_hline(buf, w, h, x, y, 12, border);
        Self::draw_hline(buf, w, h, x, y + 11, 12, border);
        Self::draw_vline(buf, w, h, x, y, 12, border);
        Self::draw_vline(buf, w, h, x + 11, y, 12, border);
        let accent = if is_string {
            [0xC0, 0x20, 0x20, 0xFF]
        } else {
            [0x20, 0x40, 0xC0, 0xFF]
        };
        // Tiny glyph bars inside the document icon
        Self::fill_rect(buf, w, h, PxRect { x: x + 2, y: y + 3, w: 3, h: 5 }, accent);
        Self::fill_rect(buf, w, h, PxRect { x: x + 7, y: y + 3, w: 3, h: 5 }, accent);
    }

    fn draw_checkbox(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, checked: bool) {
        let r = PxRect { x, y, w: 12, h: 12 };
        Self::fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        Self::draw_bevel_3d(buf, w, h, r, false);
        if checked {
            let black = [0x00, 0x00, 0x00, 0xFF];
            for i in 0..3 {
                Self::put_px(buf, w, h, x + 3 + i, y + 6 + i, black);
                Self::put_px(buf, w, h, x + 3 + i, y + 5 + i, black);
            }
            for i in 0..5 {
                Self::put_px(buf, w, h, x + 5 + i, y + 8 - i, black);
                Self::put_px(buf, w, h, x + 5 + i, y + 7 - i, black);
            }
        }
    }

    fn draw_radio(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, checked: bool) {
        let r = PxRect { x, y, w: 11, h: 11 };
        Self::fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        Self::draw_bevel_3d(buf, w, h, r, false);
        if checked {
            Self::fill_rect(
                buf,
                w,
                h,
                PxRect { x: x + 4, y: y + 4, w: 3, h: 3 },
                [0x00, 0x00, 0x00, 0xFF],
            );
        }
    }

    fn render_dialog_overlay(&self, buf: &mut [u8], w: usize, h: usize, dlg: &RecompDialogTree) {
        let (dx, dy, dlg_w, dlg_h) = self.dialog_origin(w as i32, h as i32, dlg);
        let frame = PxRect {
            x: dx,
            y: dy,
            w: dlg_w,
            h: dlg_h,
        };
        let face = [0xD4, 0xD0, 0xC8, 0xFF];
        Self::fill_rect(buf, w, h, frame, face);
        Self::draw_bevel_3d(buf, w, h, frame, true);

        // Classic Win2k/XP active dialog title bar
        let title_r = PxRect {
            x: dx + 2,
            y: dy + 2,
            w: dlg_w - 4,
            h: 18,
        };
        Self::fill_rect(buf, w, h, title_r, [0x0A, 0x24, 0x6A, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            dx + 6,
            dy + 5,
            &dlg.title,
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::bold(11.0),
            dx + dlg_w - 24,
        );

        // Close [X] button
        let close_r = PxRect {
            x: dx + dlg_w - 18,
            y: dy + 4,
            w: 14,
            h: 13,
        };
        Self::fill_rect(buf, w, h, close_r, face);
        Self::draw_bevel_3d(buf, w, h, close_r, true);
        draw_text_rgba32(
            buf,
            w,
            close_r.x + 4,
            close_r.y + 1,
            "x",
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::bold(10.0),
            close_r.x + close_r.w,
        );

        // Render dialog controls in exact DLGTEMPLATE order
        let ox = dx + 2;
        let oy = dy + 20;
        for c in &dlg.children {
            if !c.visible {
                continue;
            }
            let r = PxRect {
                x: ox + c.rect.x,
                y: oy + c.rect.y,
                w: c.rect.w,
                h: c.rect.h,
            };
            let clean = c.text.replace('&', "");
            let text_col = if c.enabled {
                [0x00, 0x00, 0x00, 0xFF]
            } else {
                [0x80, 0x80, 0x80, 0xFF]
            };
            match c.class_name {
                "BUTTON" => {
                    let kind = c.style & 0x0F;
                    match kind {
                        // BS_GROUPBOX
                        0x07 => {
                            let border = [0x80, 0x80, 0x80, 0xFF];
                            Self::draw_hline(buf, w, h, r.x, r.y + 5, r.w, border);
                            Self::draw_hline(buf, w, h, r.x, r.y + r.h - 1, r.w, border);
                            Self::draw_vline(buf, w, h, r.x, r.y + 5, r.h - 5, border);
                            Self::draw_vline(buf, w, h, r.x + r.w - 1, r.y + 5, r.h - 5, border);
                            if !clean.is_empty() {
                                let lw = (clean.len() as i32 * 6 + 6).min(r.w - 10).max(0);
                                Self::fill_rect(
                                    buf,
                                    w,
                                    h,
                                    PxRect { x: r.x + 6, y: r.y, w: lw, h: 11 },
                                    face,
                                );
                                draw_text_rgba32(
                                    buf,
                                    w,
                                    r.x + 8,
                                    r.y,
                                    &clean,
                                    text_col,
                                    TextStyle::regular(11.0),
                                    r.x + r.w - 4,
                                );
                            }
                        }
                        // BS_AUTOCHECKBOX / BS_CHECKBOX
                        0x02 | 0x03 => {
                            Self::draw_checkbox(buf, w, h, r.x, r.y + 1, c.checked);
                            draw_text_rgba32(
                                buf,
                                w,
                                r.x + 16,
                                r.y + 1,
                                &clean,
                                text_col,
                                TextStyle::regular(11.0),
                                r.x + r.w + 40,
                            );
                        }
                        // BS_RADIOBUTTON / BS_AUTORADIOBUTTON
                        0x04 | 0x09 => {
                            Self::draw_radio(buf, w, h, r.x, r.y + 1, c.checked);
                            draw_text_rgba32(
                                buf,
                                w,
                                r.x + 15,
                                r.y + 1,
                                &clean,
                                text_col,
                                TextStyle::regular(11.0),
                                r.x + r.w + 40,
                            );
                        }
                        // Push button
                        _ => {
                            Self::fill_rect(buf, w, h, r, face);
                            Self::draw_bevel_3d(buf, w, h, r, true);
                            let tx = r.x + ((r.w - (clean.len() as i32 * 6)) / 2).max(3);
                            let ty = r.y + ((r.h - 11) / 2).max(2);
                            draw_text_rgba32(
                                buf,
                                w,
                                tx,
                                ty,
                                &clean,
                                text_col,
                                TextStyle::regular(11.0),
                                r.x + r.w - 2,
                            );
                        }
                    }
                }
                "EDIT" | "HEX" | "LISTBOX" => {
                    let read_only = (c.style & 0x0800) != 0;
                    let fill = if read_only {
                        [0xEC, 0xE9, 0xD8, 0xFF]
                    } else {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    };
                    Self::fill_rect(buf, w, h, r, fill);
                    Self::draw_bevel_3d(buf, w, h, r, false);
                    let display = if self.focused_dialog_control == Some(c.control_id) {
                        format!("{}|", c.text)
                    } else {
                        c.text.clone()
                    };
                    if !display.is_empty() {
                        draw_text_rgba32(
                            buf,
                            w,
                            r.x + 4,
                            r.y + 3,
                            &display,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w - 4,
                        );
                    }
                }
                "STATIC" => {
                    if !clean.is_empty() {
                        draw_text_rgba32(
                            buf,
                            w,
                            r.x,
                            r.y + 1,
                            &clean,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w + 20,
                        );
                    }
                }
                _ => {
                    Self::draw_bevel_3d(buf, w, h, r, false);
                }
            }
        }
    }

    /// Renders the full Windows 2000/XP Registry Editor window (menu bar, hierarchical
    /// key tree with expand/collapse glyphs and folder icons, splitter, Name/Type/Data
    /// value list, status bar, open menu popup, and active modal PE dialog).
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let face = [0xD4, 0xD0, 0xC8, 0xFF];
        let white = [0xFF, 0xFF, 0xFF, 0xFF];
        let black = [0x00, 0x00, 0x00, 0xFF];
        let navy = [0x0A, 0x24, 0x6A, 0xFF];
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&face);
        }

        let iw = width as i32;
        let ih = height as i32;

        // 1. Menu Bar
        Self::fill_rect(
            &mut buf,
            w,
            h,
            PxRect { x: 0, y: 0, w: iw, h: Self::MENU_BAR_HEIGHT },
            face,
        );
        Self::draw_hline(&mut buf, w, h, 0, Self::MENU_BAR_HEIGHT - 1, iw, [0x80, 0x80, 0x80, 0xFF]);
        for (i, r) in self.menu_bar_item_rects() {
            let label = MENU_MAIN_ITEMS[i].text.replace('&', "");
            let active = self.open_menu_index == Some(i);
            if active {
                Self::fill_rect(&mut buf, w, h, r, navy);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                r.x + 6,
                r.y + 4,
                &label,
                if active { white } else { black },
                TextStyle::regular(11.0),
                r.x + r.w - 2,
            );
        }

        let status_h = if self.status_bar_visible {
            Self::STATUS_BAR_HEIGHT
        } else {
            0
        };
        let body_y = Self::MENU_BAR_HEIGHT;
        let body_h = (ih - body_y - status_h).max(20);
        let split = self.split_x.clamp(40, (iw - 40).max(40));

        // 2. Left Pane: SysTreeView32
        let tree_rect = PxRect {
            x: 0,
            y: body_y,
            w: split,
            h: body_h,
        };
        Self::fill_rect(&mut buf, w, h, tree_rect, white);
        Self::draw_bevel_3d(&mut buf, w, h, tree_rect, false);

        let visible = self.visible_tree_indices();
        let max_tree_rows = ((body_h - 6) / Self::ROW_HEIGHT).max(0) as usize;
        for (row_idx, &key_idx) in visible
            .iter()
            .skip(self.tree_scroll)
            .take(max_tree_rows)
            .enumerate()
        {
            let node = &self.keys[key_idx];
            let ry = body_y + 3 + (row_idx as i32) * Self::ROW_HEIGHT;
            let depth = Self::key_depth(&node.path) as i32;
            let toggle_x = 6 + depth * 14;
            let icon_x = toggle_x + 12;
            let text_x = icon_x + 16;
            let is_selected = key_idx == self.selected_key_index;
            let has_kids = self.key_has_children(key_idx);

            let guide_col = [0x90, 0x90, 0x90, 0xFF];
            if depth > 0 {
                // Vertical dotted guide line along parent column + horizontal dotted branch
                let parent_guide_x = 6 + (depth - 1) * 14 + 4;
                let mid_y = ry + 8;
                let next_has_same_or_deeper = visible
                    .get(self.tree_scroll + row_idx + 1)
                    .map(|&nk| Self::key_depth(&self.keys[nk].path) as i32 >= depth)
                    .unwrap_or(false);
                let v_end = if next_has_same_or_deeper {
                    ry + Self::ROW_HEIGHT
                } else {
                    mid_y + 1
                };
                let mut gy = ry;
                while gy < v_end {
                    Self::put_px(&mut buf, w, h, parent_guide_x, gy, guide_col);
                    gy += 2;
                }
                let mut gx = parent_guide_x;
                while gx < icon_x - 1 {
                    Self::put_px(&mut buf, w, h, gx, mid_y, guide_col);
                    gx += 2;
                }
            }

            if has_kids {
                Self::draw_plus_minus_box(&mut buf, w, h, toggle_x, ry + 4, node.expanded);
            }

            if depth == 0 {
                Self::draw_computer_icon(&mut buf, w, h, icon_x, ry + 2);
            } else {
                Self::draw_folder_icon(
                    &mut buf,
                    w,
                    h,
                    icon_x,
                    ry + 2,
                    node.expanded || is_selected,
                );
            }

            let renaming_this = matches!(
                &self.renaming,
                Some(InlineRenameState { target: RenameTarget::Key(k), .. }) if *k == key_idx
            );
            let label = if renaming_this {
                format!(
                    "{}|",
                    self.renaming.as_ref().map(|r| r.buffer.as_str()).unwrap_or("")
                )
            } else {
                Self::key_leaf_name(&node.path).to_string()
            };

            let max_text_x = (split - 4).max(text_x + 4);
            if renaming_this {
                let edit_r = PxRect {
                    x: text_x - 2,
                    y: ry + 1,
                    w: (max_text_x - text_x + 2).max(20),
                    h: Self::ROW_HEIGHT - 2,
                };
                Self::fill_rect(&mut buf, w, h, edit_r, white);
                Self::draw_bevel_3d(&mut buf, w, h, edit_r, false);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    text_x,
                    ry + 3,
                    &label,
                    black,
                    TextStyle::regular(11.0),
                    max_text_x,
                );
            } else {
                if is_selected {
                    let sel_bg = if self.focus_pane == FocusPane::KeyTree {
                        navy
                    } else {
                        face
                    };
                    let sel_w = ((label.len() as i32 * 6) + 8).min(max_text_x - text_x + 2);
                    Self::fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: text_x - 2,
                            y: ry + 1,
                            w: sel_w.max(12),
                            h: Self::ROW_HEIGHT - 2,
                        },
                        sel_bg,
                    );
                }
                let fg = if is_selected && self.focus_pane == FocusPane::KeyTree {
                    white
                } else {
                    black
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    text_x,
                    ry + 3,
                    &label,
                    fg,
                    TextStyle::regular(11.0),
                    max_text_x,
                );
            }
        }

        // 3. Splitter bar
        let split_rect = PxRect {
            x: split,
            y: body_y,
            w: Self::SPLITTER_WIDTH_PX,
            h: body_h,
        };
        Self::fill_rect(&mut buf, w, h, split_rect, face);
        Self::draw_vline(&mut buf, w, h, split, body_y, body_h, white);
        Self::draw_vline(
            &mut buf,
            w,
            h,
            split + Self::SPLITTER_WIDTH_PX - 1,
            body_y,
            body_h,
            [0x80, 0x80, 0x80, 0xFF],
        );

        // 4. Right Pane: SysListView32 (Name / Type / Data)
        let list_x = split + Self::SPLITTER_WIDTH_PX;
        let list_w = (iw - list_x).max(20);
        let list_rect = PxRect {
            x: list_x,
            y: body_y,
            w: list_w,
            h: body_h,
        };
        Self::fill_rect(&mut buf, w, h, list_rect, white);
        Self::draw_bevel_3d(&mut buf, w, h, list_rect, false);

        // Column headers
        let col_name_w = (list_w * 34 / 100).max(70);
        let col_type_w = (list_w * 26 / 100).max(70);
        let col_data_w = (list_w - 4 - col_name_w - col_type_w).max(40);
        let headers = [
            ("Name", list_x + 2, col_name_w),
            ("Type", list_x + 2 + col_name_w, col_type_w),
            ("Data", list_x + 2 + col_name_w + col_type_w, col_data_w),
        ];
        for (title, hx, hw) in headers {
            let hr = PxRect {
                x: hx,
                y: body_y + 2,
                w: hw,
                h: Self::LIST_HEADER_HEIGHT,
            };
            Self::fill_rect(&mut buf, w, h, hr, face);
            Self::draw_bevel_3d(&mut buf, w, h, hr, true);
            draw_text_rgba32(
                &mut buf,
                w,
                hx + 5,
                body_y + 5,
                title,
                black,
                TextStyle::regular(11.0),
                hx + hw - 3,
            );
        }

        // Value rows
        let rows_top = body_y + Self::LIST_HEADER_HEIGHT + 2;
        let max_val_rows = ((body_h - Self::LIST_HEADER_HEIGHT - 4) / Self::ROW_HEIGHT).max(0) as usize;
        for (row_idx, val) in self
            .current_key()
            .values
            .iter()
            .skip(self.value_scroll)
            .take(max_val_rows)
            .enumerate()
        {
            let vidx = row_idx + self.value_scroll;
            let ry = rows_top + (row_idx as i32) * Self::ROW_HEIGHT;
            let is_selected = vidx == self.selected_value_index;
            let is_string = matches!(
                val.data,
                RegValueData::Sz(_) | RegValueData::ExpandSz(_) | RegValueData::MultiSz(_)
            );
            Self::draw_value_icon(&mut buf, w, h, list_x + 6, ry + 2, is_string);

            if is_selected {
                let sel_bg = if self.focus_pane == FocusPane::ValueList {
                    navy
                } else {
                    face
                };
                Self::fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: list_x + 20,
                        y: ry + 1,
                        w: (list_w - 24).max(10),
                        h: Self::ROW_HEIGHT - 2,
                    },
                    sel_bg,
                );
            }
            let fg = if is_selected && self.focus_pane == FocusPane::ValueList {
                white
            } else {
                black
            };

            let renaming_this = matches!(
                &self.renaming,
                Some(InlineRenameState { target: RenameTarget::Value(vi), .. }) if *vi == vidx
            );
            let name_display = if renaming_this {
                format!(
                    "{}|",
                    self.renaming.as_ref().map(|r| r.buffer.as_str()).unwrap_or("")
                )
            } else if val.name.is_empty() {
                "(Default)".to_string()
            } else {
                val.name.clone()
            };

            draw_text_rgba32(
                &mut buf,
                w,
                list_x + 22,
                ry + 3,
                &name_display,
                fg,
                TextStyle::regular(11.0),
                list_x + col_name_w,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                list_x + 6 + col_name_w,
                ry + 3,
                val.data.type_name(),
                fg,
                TextStyle::regular(11.0),
                list_x + col_name_w + col_type_w,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                list_x + 6 + col_name_w + col_type_w,
                ry + 3,
                &val.data.display_data(),
                fg,
                TextStyle::regular(11.0),
                iw - 4,
            );
        }

        // 5. Status Bar
        if self.status_bar_visible {
            let sr = PxRect {
                x: 0,
                y: body_y + body_h,
                w: iw,
                h: status_h,
            };
            Self::fill_rect(&mut buf, w, h, sr, face);
            let pane_r = PxRect {
                x: 2,
                y: sr.y + 2,
                w: (iw - 4).max(4),
                h: (status_h - 4).max(4),
            };
            Self::draw_bevel_3d(&mut buf, w, h, pane_r, false);
            draw_text_rgba32(
                &mut buf,
                w,
                6,
                sr.y + 5,
                &self.current_key().path,
                black,
                TextStyle::regular(11.0),
                iw - 6,
            );
        }

        // 6. Open Dropdown Menu (if any)
        if let Some(menu_idx) = self.open_menu_index {
            if let Some((_, mrect)) = self.menu_bar_item_rects().get(menu_idx) {
                let items = self.dropdown_menu_items(menu_idx);
                let pop_w = 190;
                let pop_h: i32 = 6 + items
                    .iter()
                    .map(|(_, _, is_sep)| if *is_sep { 7 } else { 18 })
                    .sum::<i32>();
                let pop_r = PxRect {
                    x: mrect.x,
                    y: Self::MENU_BAR_HEIGHT,
                    w: pop_w,
                    h: pop_h,
                };
                Self::fill_rect(&mut buf, w, h, pop_r, face);
                Self::draw_bevel_3d(&mut buf, w, h, pop_r, true);
                let mut cur_y = pop_r.y + 3;
                for (_, label, is_sep) in &items {
                    if *is_sep {
                        Self::draw_hline(&mut buf, w, h, pop_r.x + 4, cur_y + 3, pop_w - 8, [0x80, 0x80, 0x80, 0xFF]);
                        Self::draw_hline(&mut buf, w, h, pop_r.x + 4, cur_y + 4, pop_w - 8, white);
                        cur_y += 7;
                    } else {
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            pop_r.x + 12,
                            cur_y + 3,
                            label,
                            black,
                            TextStyle::regular(11.0),
                            pop_r.x + pop_w - 6,
                        );
                        cur_y += 18;
                    }
                }
            }
        }

        // 7. Active Modal PE Dialog Overlay
        if let Some(dlg) = &self.active_dialog {
            self.render_dialog_overlay(&mut buf, w, h, dlg);
        }

        buf
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count_menu_items(items: &[RecompMenuItem]) -> usize {
        items
            .iter()
            .map(|it| 1 + count_menu_items(it.children))
            .sum()
    }

    #[test]
    fn extracted_pe_resource_counts_and_strings() {
        assert_eq!(DIALOGS.len(), 24);
        let total_controls: usize = DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 182);

        assert_eq!(MENUS.len(), 6);
        for id in [
            IDM_REGEDIT,
            IDM_KEY_CONTEXT,
            IDM_VALUELIST_CONTEXT,
            IDM_VALUELIST_NOITEM_CONTEXT,
            IDM_COMPUTER_CONTEXT,
            IDM_HEXEDIT_CONTEXT,
        ] {
            let m = menu_by_id(id).expect("missing menu");
            assert!(count_menu_items(m.items) > 0, "menu {id} empty");
        }
        assert_eq!(ACCEL_MAIN.len(), 11);
        assert_eq!(STRINGS.len(), 269);
        assert_eq!(load_string(IDS_APPNAME), Some("Registry Editor"));
        assert_eq!(load_string(IDS_MYCOMPUTER), Some("My Computer"));
        assert_eq!(load_string(IDS_NAMECOLUMNLABEL), Some("Name"));
        assert_eq!(load_string(IDS_TYPECOLUMNLABEL), Some("Type"));
        assert_eq!(load_string(IDS_DATACOLUMNLABEL), Some("Data"));
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_dialogs() {
        let mut app = Win2kXpRegEditRecomp::new();
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(main_ids, vec![IDC_KEYTREE, IDC_VALUELIST, IDC_STATUSBAR]);
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, Win2kXpRegEditRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        // IDD_EDITSTRINGVALUE (102): exact PE DLGTEMPLATE order.
        assert!(app.open_dialog(IDD_EDITSTRINGVALUE));
        let dlg = app.active_dialog.as_ref().expect("edit string dialog");
        assert_eq!(dlg.dialog_res_id, IDD_EDITSTRINGVALUE);
        let ids: Vec<u32> = dlg.children.iter().map(|c| c.control_id).collect();
        assert_eq!(ids, vec![65535, 1001, 1, 2, 65535, 1000]);
        for (i, child) in dlg.children.iter().enumerate() {
            assert_eq!(child.hwnd, Win2kXpRegEditRecomp::DIALOG_BASE_HWND + 1 + i as u32);
        }

        // IDD_EDITDWORDVALUE (111): exact PE DLGTEMPLATE order.
        assert!(app.open_dialog(IDD_EDITDWORDVALUE));
        let dlg = app.active_dialog.as_ref().expect("edit dword dialog");
        let ids: Vec<u32> = dlg.children.iter().map(|c| c.control_id).collect();
        assert_eq!(ids, vec![65535, 1001, 65535, 1002, 1003, 1, 2, 65535, 1000]);

        // IDD_REGFIND (106): exact PE DLGTEMPLATE order.
        assert!(app.open_dialog(IDD_REGFIND));
        let dlg = app.active_dialog.as_ref().expect("find dialog");
        let ids: Vec<u32> = dlg.children.iter().map(|c| c.control_id).collect();
        assert_eq!(ids, vec![65535, 1150, 1152, 1153, 1154, 1151, 1, 2, 1160]);

        // IDD_RESOURCES (1305): 25 controls in exact PE order.
        assert!(app.open_dialog(IDD_RESOURCES));
        let dlg = app.active_dialog.as_ref().expect("resources dialog");
        assert_eq!(dlg.children.len(), 25);
        for (i, child) in dlg.children.iter().enumerate() {
            assert_eq!(child.hwnd, Win2kXpRegEditRecomp::DIALOG_BASE_HWND + 1 + i as u32);
        }
    }

    #[test]
    fn live_wm_command_and_dlgproc_dispatch() {
        let mut app = Win2kXpRegEditRecomp::new();

        // WM_SIZE lays out KeyTree, splitter, ValueList, and StatusBar.
        let lparam = (480u32 << 16) | 720u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 720);
        assert_eq!(app.main_window.client_size.h, 480);

        // Toggle Status Bar visibility (ID_VIEW_STATUSBAR = 668).
        assert!(app.status_bar_visible);
        assert!(app.wm_command(ID_VIEW_STATUSBAR));
        assert!(!app.status_bar_visible);
        assert!(app.wm_command(ID_VIEW_STATUSBAR));
        assert!(app.status_bar_visible);

        // Toggle focus between KeyTree and ValueList (ID_CYCLEFOCUS = 640).
        assert_eq!(app.focus_pane, FocusPane::KeyTree);
        assert!(app.wm_command(ID_CYCLEFOCUS));
        assert_eq!(app.focus_pane, FocusPane::ValueList);
        assert!(app.wm_command(ID_CYCLEFOCUS));
        assert_eq!(app.focus_pane, FocusPane::KeyTree);

        // Create a new subkey and a new DWORD value, then edit it through EditDwordValueDlgProc.
        let keys_before = app.keys.len();
        assert!(app.wm_command(ID_EDIT_NEW_KEY));
        assert_eq!(app.keys.len(), keys_before + 1);
        assert!(app.current_key().path.ends_with("\\New Key #1"));

        assert!(app.wm_command(ID_EDIT_NEW_DWORDVALUE));
        assert_eq!(app.focus_pane, FocusPane::ValueList);
        assert!(app.wm_command(ID_VALUELIST_MODIFY));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_EDITDWORDVALUE)
        );
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_VALUEDATA, "2a");
        assert!(app.dialog_command(IDC_DECIMAL));
        assert_eq!(
            app.active_dialog
                .as_ref()
                .unwrap()
                .get_dlg_item_text(IDC_VALUEDATA),
            Some("42")
        );
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        assert_eq!(
            app.current_key().values[app.selected_value_index].data,
            RegValueData::Dword(42)
        );

        // Add current key to Favorites (ID_FAVORITES_ADDTOFAVORITES = 1281), navigate away, then select favorite.
        let fav_path = app.current_key().path.clone();
        assert!(app.wm_command(ID_FAVORITES_ADDTOFAVORITES));
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.favorites.len(), 1);
        app.selected_key_index = 0;
        assert!(app.wm_command(ID_FAVORITES_FIRST));
        assert_eq!(app.current_key().path, fav_path);

        // Copy Key Name (ID_EDIT_COPYKEYNAME = 675).
        assert!(app.wm_command(ID_EDIT_COPYKEYNAME));
        assert_eq!(app.clipboard_key_name.as_deref(), Some(fav_path.as_str()));

        // Find dialog (ID_EDIT_FIND = 662) locates "LastKey".
        assert!(app.wm_command(ID_EDIT_FIND));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FINDWHAT, "LastKey");
        assert!(app.dialog_command(IDOK));
        assert!(app
            .events
            .iter()
            .any(|e| matches!(e, RegEditEvent::FindMatched(p) if p.ends_with("Applets\\Regedit"))));

        // Accelerator translation: F5 (0x0074) -> ID_VIEW_REFRESH (648).
        assert_eq!(app.translate_accelerator(0x0003, 0x0074), Some(ID_VIEW_REFRESH));
        assert_eq!(app.refresh_count, 1);

        // Render RGBA32 output has expected size and non-uniform pixels.
        let rgba = app.render_rgba32(400, 240);
        assert_eq!(rgba.len(), 400 * 240 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));

        // Exit command marks closed.
        assert!(!app.closed);
        assert!(app.wm_command(ID_REGISTRY_EXIT));
        assert!(app.closed);
        assert!(app.events.contains(&RegEditEvent::ExitRequested));
    }

    #[test]
    fn live_hkcr_hkcu_hklm_tree_expand_collapse_and_navigation() {
        let mut app = Win2kXpRegEditRecomp::new();

        // All 5 authentic root hives and key subtrees exist.
        for path in [
            r"My Computer\HKEY_CLASSES_ROOT\.txt",
            r"My Computer\HKEY_CURRENT_USER\Control Panel\Desktop",
            r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Applets\Regedit",
            r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            r"My Computer\HKEY_USERS\.DEFAULT",
            r"My Computer\HKEY_CURRENT_CONFIG\System",
        ] {
            assert!(
                app.keys.iter().any(|k| k.path == path),
                "missing expected registry key: {path}"
            );
        }

        // HKLM starts collapsed, so its children are hidden from visible_tree_indices.
        let visible_before = app.visible_tree_indices();
        let hklm_sw_idx = app
            .keys
            .iter()
            .position(|k| k.path == r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE")
            .unwrap();
        assert!(!visible_before.contains(&hklm_sw_idx));

        // Expanding HKLM via keyboard Right arrow reveals its direct children.
        assert!(app.select_key_by_path(r"My Computer\HKEY_LOCAL_MACHINE"));
        assert!(app.dispatch_message(WM_KEYDOWN, 0x27, 0)); // VK_RIGHT expands
        assert!(app.current_key().expanded);
        assert!(app.visible_tree_indices().contains(&hklm_sw_idx));

        // Pressing VK_RIGHT again steps into the first child (HARDWARE); VK_LEFT returns to parent.
        assert!(app.dispatch_message(WM_KEYDOWN, 0x27, 0));
        assert_eq!(app.current_key().path, r"My Computer\HKEY_LOCAL_MACHINE\HARDWARE");
        assert!(app.dispatch_message(WM_KEYDOWN, 0x25, 0)); // VK_LEFT jumps to HKLM
        assert_eq!(app.current_key().path, r"My Computer\HKEY_LOCAL_MACHINE");
        assert!(app.dispatch_message(WM_KEYDOWN, 0x25, 0)); // VK_LEFT collapses HKLM
        assert!(!app.current_key().expanded);
        assert!(!app.visible_tree_indices().contains(&hklm_sw_idx));
    }

    #[test]
    fn create_rename_and_recursive_delete_keys() {
        let mut app = Win2kXpRegEditRecomp::new();
        assert!(app.select_key_by_path(r"My Computer\HKEY_CURRENT_USER\Software"));

        // Create parent key and nested child key.
        app.create_subkey("VibeTest").unwrap();
        assert_eq!(
            app.current_key().path,
            r"My Computer\HKEY_CURRENT_USER\Software\VibeTest"
        );
        app.create_subkey("ChildKey").unwrap();
        assert_eq!(
            app.current_key().path,
            r"My Computer\HKEY_CURRENT_USER\Software\VibeTest\ChildKey"
        );

        // Add child key to favorites before renaming parent.
        assert!(app.wm_command(ID_FAVORITES_ADDTOFAVORITES));
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.favorites.len(), 1);

        // Select parent key and rename via inline rename (F2 + typing + Enter).
        assert!(app.select_key_by_path(r"My Computer\HKEY_CURRENT_USER\Software\VibeTest"));
        assert!(app.wm_command(ID_EDIT_RENAME));
        assert!(app.disable_accelerators);
        // Backspace existing "VibeTest" (8 chars) and type "RenamedApp".
        for _ in 0..8 {
            assert!(app.dispatch_message(WM_KEYDOWN, 0x08, 0));
        }
        for ch in "RenamedApp".chars() {
            assert!(app.dispatch_message(WM_CHAR, ch as u32, 0));
        }
        assert!(app.dispatch_message(WM_KEYDOWN, 0x0D, 0)); // VK_RETURN commits
        assert!(!app.disable_accelerators);
        assert_eq!(
            app.current_key().path,
            r"My Computer\HKEY_CURRENT_USER\Software\RenamedApp"
        );
        // Child key and favorite updated to follow renamed parent.
        assert!(app
            .keys
            .iter()
            .any(|k| k.path == r"My Computer\HKEY_CURRENT_USER\Software\RenamedApp\ChildKey"));
        assert_eq!(
            app.favorites[0].key_path,
            r"My Computer\HKEY_CURRENT_USER\Software\RenamedApp\ChildKey"
        );

        // Invalid renames are rejected.
        assert!(app.rename_selected_key("").is_err());
        assert!(app.rename_selected_key("Bad\\Name").is_err());

        // Deleting RenamedApp removes both RenamedApp and its descendant ChildKey + favorite.
        app.focus_pane = FocusPane::KeyTree;
        assert!(app.wm_command(ID_EDIT_DELETE));
        assert!(!app
            .keys
            .iter()
            .any(|k| k.path.contains("RenamedApp")));
        assert!(app.favorites.is_empty());

        // Root hives cannot be deleted.
        let count_before = app.keys.len();
        assert!(app.select_key_by_path(r"My Computer\HKEY_LOCAL_MACHINE"));
        assert!(app.wm_command(ID_EDIT_DELETE));
        assert_eq!(app.keys.len(), count_before);
    }

    #[test]
    fn create_edit_rename_and_delete_sz_and_dword_values() {
        let mut app = Win2kXpRegEditRecomp::new();
        assert!(app.select_key_by_path(r"My Computer\HKEY_CURRENT_USER\Software"));
        app.create_subkey("ValueTests").unwrap();

        // Create and edit a REG_SZ value via interactive dialog keyboard typing.
        assert!(app.wm_command(ID_EDIT_NEW_STRINGVALUE));
        assert_eq!(app.focus_pane, FocusPane::ValueList);
        assert_eq!(
            app.rename_selected_value("Greeting").as_deref(),
            Ok("Greeting")
        );
        assert!(app.wm_command(ID_VALUELIST_MODIFY));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_EDITSTRINGVALUE)
        );
        for ch in "Hello XP".chars() {
            assert!(app.dispatch_message(WM_CHAR, ch as u32, 0));
        }
        assert!(app.dispatch_message(WM_KEYDOWN, 0x0D, 0)); // Enter commits IDOK
        assert!(app.active_dialog.is_none());
        assert_eq!(
            app.current_key().values[app.selected_value_index].data,
            RegValueData::Sz("Hello XP".to_string())
        );

        // Create and edit a REG_DWORD value in hex & decimal.
        assert!(app.wm_command(ID_EDIT_NEW_DWORDVALUE));
        assert_eq!(
            app.rename_selected_value("TimeoutMs").as_deref(),
            Ok("TimeoutMs")
        );
        assert!(app.wm_command(ID_VALUELIST_MODIFY));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_EDITDWORDVALUE)
        );
        // Backspace initial "0" and type "100" in hex (256 decimal).
        assert!(app.dispatch_message(WM_KEYDOWN, 0x08, 0));
        for ch in "100".chars() {
            assert!(app.dispatch_message(WM_CHAR, ch as u32, 0));
        }
        assert!(app.dialog_command(IDC_DECIMAL));
        assert_eq!(
            app.active_dialog
                .as_ref()
                .unwrap()
                .get_dlg_item_text(IDC_VALUEDATA),
            Some("256")
        );
        assert!(app.dialog_command(IDOK));
        let dw = &app.current_key().values[app.selected_value_index];
        assert_eq!(dw.data, RegValueData::Dword(256));
        assert_eq!(dw.data.display_data(), "0x00000100 (256)");

        // Delete TimeoutMs removes the entry; deleting (Default) only clears its data.
        assert!(app.wm_command(ID_EDIT_DELETE));
        assert!(!app
            .current_key()
            .values
            .iter()
            .any(|v| v.name == "TimeoutMs"));

        app.set_value("", RegValueData::Sz("DefaultText".to_string()));
        app.selected_value_index = 0;
        assert!(app.rename_selected_value("Nope").is_err());
        assert!(app.wm_command(ID_EDIT_DELETE));
        assert_eq!(
            app.current_key().values[0].data,
            RegValueData::Sz(String::new())
        );
        assert_eq!(
            app.current_key().values[0].data.display_data(),
            "(value not set)"
        );
    }

    #[test]
    fn find_dialog_expands_collapsed_hive_and_steps_with_f3() {
        let mut app = Win2kXpRegEditRecomp::new();
        assert!(app.select_key_by_path("My Computer"));

        // Open Find dialog: Find Next (IDOK) is disabled while query is empty.
        assert!(app.wm_command(ID_EDIT_FIND));
        let ok_enabled_empty = app
            .active_dialog
            .as_ref()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDOK)
            .unwrap()
            .enabled;
        assert!(!ok_enabled_empty);

        // Type "ProductName" via WM_CHAR: IDOK becomes enabled.
        for ch in "ProductName".chars() {
            assert!(app.dispatch_message(WM_CHAR, ch as u32, 0));
        }
        let ok_enabled_filled = app
            .active_dialog
            .as_ref()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDOK)
            .unwrap()
            .enabled;
        assert!(ok_enabled_filled);

        // Press Enter to execute find: locates ProductName inside collapsed HKLM branch
        // and expands all HKLM ancestors automatically.
        assert!(app.dispatch_message(WM_KEYDOWN, 0x0D, 0));
        assert!(app.active_dialog.is_none());
        assert_eq!(
            app.current_key().path,
            r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion"
        );
        assert_eq!(app.focus_pane, FocusPane::ValueList);
        assert_eq!(
            app.current_key().values[app.selected_value_index].name,
            "ProductName"
        );
        assert!(app
            .visible_tree_indices()
            .contains(&app.selected_key_index));

        // Search keys only for "CurrentVersion" and verify F3 steps across HKCU and HKLM.
        assert!(app.wm_command(ID_EDIT_FIND));
        // Disable Values and Data checkboxes, keep Keys checked.
        assert!(app.dialog_command(IDC_LOOKAT_VALUES));
        assert!(app.dialog_command(IDC_LOOKAT_DATA));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FINDWHAT, "CurrentVersion");
        assert!(app.dialog_command(IDOK));
        let first_match = app.current_key().path.clone();
        assert!(first_match.ends_with("\\CurrentVersion"));

        // F3 (ID_EDIT_FINDNEXT) steps to the other CurrentVersion key.
        assert!(app.wm_command(ID_EDIT_FINDNEXT));
        let second_match = app.current_key().path.clone();
        assert!(second_match.ends_with("\\CurrentVersion"));
        assert_ne!(first_match, second_match);

        // Non-existent query emits FindNotFound.
        app.find_options.query = "DefinitelyDoesNotExistXYZ".to_string();
        assert!(app.wm_command(ID_EDIT_FINDNEXT));
        assert!(app
            .events
            .iter()
            .any(|e| matches!(e, RegEditEvent::FindNotFound(q) if q == "DefinitelyDoesNotExistXYZ")));
    }

    #[test]
    fn mouse_splitter_menu_and_rgba32_rendering_differ_for_dialogs() {
        let mut app = Win2kXpRegEditRecomp::new();
        app.resize_window(640, 420);

        // Click on "Edit" menu in menu bar, then close.
        let edit_x = 50u32;
        let menu_y = 10u32;
        assert!(app.dispatch_message(WM_LBUTTONDOWN, 1, (menu_y << 16) | edit_x));
        assert_eq!(app.open_menu_index, Some(1));
        assert!(app.dispatch_message(WM_LBUTTONDOWN, 1, (menu_y << 16) | edit_x));
        assert_eq!(app.open_menu_index, None);

        // Drag splitter from 220 to 280.
        let split_x = app.split_x as u32;
        assert!(app.dispatch_message(WM_LBUTTONDOWN, 1, (100u32 << 16) | split_x));
        assert!(app.dragging_splitter);
        assert!(app.dispatch_message(WM_MOUSEMOVE, 1, (100u32 << 16) | 280u32));
        assert!(app.dispatch_message(WM_LBUTTONUP, 0, (100u32 << 16) | 280u32));
        assert!(!app.dragging_splitter);
        assert_eq!(app.split_x, 280);

        // Render main window vs Find dialog overlay and verify crisp non-identical RGBA32 frames.
        let main_rgba = app.render_rgba32(640, 420);
        assert_eq!(main_rgba.len(), 640 * 420 * 4);
        assert!(app.wm_command(ID_EDIT_FIND));
        let dlg_rgba = app.render_rgba32(640, 420);
        assert_eq!(dlg_rgba.len(), 640 * 420 * 4);
        assert_ne!(main_rgba, dlg_rgba);
    }

    #[test]
    fn authentic_hives_darcy_reed_account_picture_and_click_selection_render() {
        let mut app = Win2kXpRegEditRecomp::new();
        app.resize_window(760, 480);

        // Verify all 5 standard root hives are present and expandable.
        for hive in [
            r"My Computer\HKEY_CLASSES_ROOT",
            r"My Computer\HKEY_CURRENT_USER",
            r"My Computer\HKEY_LOCAL_MACHINE",
            r"My Computer\HKEY_USERS",
            r"My Computer\HKEY_CURRENT_CONFIG",
        ] {
            let idx = app
                .keys
                .iter()
                .position(|k| k.path == hive)
                .expect("root hive must exist");
            assert!(app.key_has_children(idx), "{hive} must be expandable");
        }

        // Verify RegisteredOwner = Darcy Reed and AccountPicture values exist.
        assert!(app.select_key_by_path(
            r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion"
        ));
        let owner = app.keys[app.selected_key_index]
            .values
            .iter()
            .find(|v| v.name == "RegisteredOwner")
            .expect("RegisteredOwner value must exist");
        assert_eq!(owner.data.display_data(), "Darcy Reed");

        let frame_cv = app.render_rgba32(760, 480);

        // Click a value row in the right-hand ListView pane and verify selection + frame update.
        let val_x = (app.split_x + 40) as u32;
        let val_y = (22 + 20 + 24) as u32; // menu bar (22) + header (20) + second row
        assert!(app.dispatch_message(WM_LBUTTONDOWN, 1, (val_y << 16) | val_x));
        assert_eq!(app.focus_pane, FocusPane::ValueList);
        let frame_val_selected = app.render_rgba32(760, 480);
        assert_ne!(frame_cv, frame_val_selected, "selecting value row must update rendered frame");

        // Navigate to AccountPicture user key and confirm Darcy Reed + Image96.
        assert!(app.select_key_by_path(
            r"My Computer\HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture\Users\S-1-5-21-1001"
        ));
        let pic_key = &app.keys[app.selected_key_index];
        assert!(pic_key
            .values
            .iter()
            .any(|v| v.name == "DisplayName" && v.data.display_data() == "Darcy Reed"));
        assert!(pic_key
            .values
            .iter()
            .any(|v| v.name == "Image96" && v.data.display_data().contains("user.png")));
        let frame_acct = app.render_rgba32(760, 480);
        assert_ne!(frame_val_selected, frame_acct, "selecting AccountPicture key must update frame");
    }
}

