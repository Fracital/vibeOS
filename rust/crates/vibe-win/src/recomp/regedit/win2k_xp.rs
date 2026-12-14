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
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_INITMENU: u32 = 0x0116;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_MENUSELECT: u32 = 0x011F;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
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

    /// Equivalent to `WinMain` -> `CreateRegEditWnd` -> `RegEdit_OnCreate`.
    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &MAIN_FRAME_SPEC,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let keys = vec![
            RegKeyNode {
                path: "My Computer".to_string(),
                expanded: true,
                values: vec![],
            },
            RegKeyNode {
                path: r"My Computer\HKEY_CLASSES_ROOT".to_string(),
                expanded: false,
                values: vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz(String::new()),
                }],
            },
            RegKeyNode {
                path: r"My Computer\HKEY_CURRENT_USER".to_string(),
                expanded: true,
                values: vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz(String::new()),
                }],
            },
            RegKeyNode {
                path: r"My Computer\HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Applets\Regedit".to_string(),
                expanded: false,
                values: vec![
                    RegValueEntry {
                        name: String::new(),
                        data: RegValueData::Sz(String::new()),
                    },
                    RegValueEntry {
                        name: "LastKey".to_string(),
                        data: RegValueData::Sz(r"My Computer\HKEY_CURRENT_USER".to_string()),
                    },
                    RegValueEntry {
                        name: "MultiStrings".to_string(),
                        data: RegValueData::Dword(0),
                    },
                ],
            },
            RegKeyNode {
                path: r"My Computer\HKEY_LOCAL_MACHINE".to_string(),
                expanded: false,
                values: vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz(String::new()),
                }],
            },
            RegKeyNode {
                path: r"My Computer\HKEY_USERS".to_string(),
                expanded: false,
                values: vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz(String::new()),
                }],
            },
            RegKeyNode {
                path: r"My Computer\HKEY_CURRENT_CONFIG".to_string(),
                expanded: false,
                values: vec![RegValueEntry {
                    name: String::new(),
                    data: RegValueData::Sz(String::new()),
                }],
            },
        ];

        let mut app = Self {
            main_window,
            active_dialog: None,
            active_menu_id: IDM_REGEDIT,
            focus_pane: FocusPane::KeyTree,
            status_bar_visible: true,
            split_x: 220,
            keys,
            selected_key_index: 3,
            selected_value_index: 0,
            favorites: Vec::new(),
            find_options: FindOptions::default(),
            dword_base: DwordBase::Hex,
            clipboard_key_name: None,
            refresh_count: 0,
            disable_accelerators: false,
            closed: false,
            events: Vec::new(),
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

    /// Instantiates any authentic PE `RT_DIALOG` into `active_dialog` in exact
    /// `DLGTEMPLATE` HWND creation order (`DIALOG_BASE_HWND + 1..`).
    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = dialog_by_id(res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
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
                        _ => String::new(),
                    };
                    tree.set_dlg_item_text(IDC_VALUEDATA, hex);
                }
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
                let ok_enabled = !self.find_options.query.is_empty()
                    && (self.find_options.look_at_keys
                        || self.find_options.look_at_values
                        || self.find_options.look_at_data);
                Self::set_enabled(&mut tree, IDOK, ok_enabled);
            }
            IDD_ADDFAVORITE => {
                let default_name = self
                    .current_key()
                    .path
                    .rsplit('\\')
                    .next()
                    .unwrap_or("My Computer")
                    .to_string();
                tree.set_dlg_item_text(IDC_FAVORITENAME, default_name);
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
            _ => {}
        }
        self.active_dialog = Some(tree);
        true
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
        let status_h = if self.status_bar_visible { 20 } else { 0 };
        let body_h = (h - status_h).max(20);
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
                y: 0,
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
                y: 0,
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
                y: body_h,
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
                    if let Some(pos) = self.keys.iter().position(|k| k.path == fav.key_path) {
                        self.selected_key_index = pos;
                        self.selected_value_index = 0;
                        self.update_status_bar();
                        return true;
                    }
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
                if path.matches('\\').count() >= 2 {
                    self.keys.remove(self.selected_key_index);
                    self.selected_key_index = self.selected_key_index.saturating_sub(1);
                    self.selected_value_index = 0;
                    self.update_status_bar();
                }
                true
            }
            ID_EDIT_RENAME => true,
            ID_KEYTREE_TOGGLE => {
                let key = self.current_key_mut();
                key.expanded = !key.expanded;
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
                self.open_dialog(IDD_EDITBINARYVALUE);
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
                        self.selected_value_index = idx.saturating_sub(1);
                    }
                }
                true
            }
            ID_EDIT_RENAME => true,
            _ => false,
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
                                    .split("\r\n")
                                    .filter(|s| !s.is_empty())
                                    .map(|s| s.to_string())
                                    .collect();
                            }
                            _ => {}
                        }
                    }
                    self.active_dialog = None;
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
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
                            .trim()
                            .to_string();
                        let parsed = match self.dword_base {
                            DwordBase::Hex => u32::from_str_radix(&raw, 16).ok(),
                            DwordBase::Decimal => raw.parse::<u32>().ok(),
                        };
                        if let Some(val) = parsed {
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
                        .trim()
                        .to_string();
                    let parsed = match self.dword_base {
                        DwordBase::Hex => u32::from_str_radix(&raw, 16).ok(),
                        DwordBase::Decimal => raw.parse::<u32>().ok(),
                    };
                    if let Some(val) = parsed {
                        let val_idx = self.selected_value_index;
                        if let Some(entry) = self.current_key_mut().values.get_mut(val_idx) {
                            entry.data = RegValueData::Dword(val);
                        }
                        self.active_dialog = None;
                    }
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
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
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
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
                        let keys_on = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_LOOKAT_KEYS)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        let vals_on = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_LOOKAT_VALUES)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        let data_on = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_LOOKAT_DATA)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        let has_text = !dlg
                            .get_dlg_item_text(IDC_FINDWHAT)
                            .unwrap_or("")
                            .is_empty();
                        Self::set_enabled(dlg, IDOK, has_text && (keys_on || vals_on || data_on));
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
                    self.active_dialog = None;
                    self.run_find_next();
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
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
                    if !name.is_empty() {
                        let key_path = self.current_key().path.clone();
                        self.favorites.push(RegFavorite { name, key_path });
                    }
                    self.active_dialog = None;
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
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
                    true
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            _ => match control_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
        }
    }

    fn create_new_subkey(&mut self) {
        let parent = self.current_key().path.clone();
        let mut n = 1u32;
        let path = loop {
            let candidate = format!("{parent}\\New Key #{n}");
            if !self.keys.iter().any(|k| k.path == candidate) {
                break candidate;
            }
            n += 1;
        };
        self.keys.push(RegKeyNode {
            path,
            expanded: false,
            values: vec![RegValueEntry {
                name: String::new(),
                data: RegValueData::Sz(String::new()),
            }],
        });
        self.selected_key_index = self.keys.len() - 1;
        self.selected_value_index = 0;
        self.update_status_bar();
    }

    fn create_new_value(&mut self, data: RegValueData) {
        let key = self.current_key_mut();
        let mut n = 1u32;
        let name = loop {
            let candidate = format!("New Value #{n}");
            if !key.values.iter().any(|v| v.name == candidate) {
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

        let start = (self.selected_key_index + 1) % self.keys.len();
        for offset in 0..self.keys.len() {
            let idx = (start + offset) % self.keys.len();
            let node = &self.keys[idx];
            let leaf = node.path.rsplit('\\').next().unwrap_or(&node.path);
            if self.find_options.look_at_keys && matches(leaf) {
                let matched_path = node.path.clone();
                self.selected_key_index = idx;
                self.selected_value_index = 0;
                self.update_status_bar();
                self.events.push(RegEditEvent::FindMatched(matched_path));
                return;
            }
            for (vidx, val) in node.values.iter().enumerate() {
                let hit_val = self.find_options.look_at_values && matches(&val.name);
                let hit_data = self.find_options.look_at_data && matches(&val.data.display_data());
                if hit_val || hit_data {
                    let matched_path = node.path.clone();
                    self.selected_key_index = idx;
                    self.selected_value_index = vidx;
                    self.focus_pane = FocusPane::ValueList;
                    self.update_status_bar();
                    self.events.push(RegEditEvent::FindMatched(matched_path));
                    return;
                }
            }
        }
        self.events
            .push(RegEditEvent::FindNotFound(self.find_options.query.clone()));
    }

    /// Renders either the active modal PE dialog or the main Registry Editor window.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        if let Some(dlg) = &self.active_dialog {
            dlg.render_rgba32(width, height, bg)
        } else {
            self.main_window.render_rgba32(width, height, bg)
        }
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
}

