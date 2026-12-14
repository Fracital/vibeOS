#![forbid(unsafe_code)]

//! Reassembled Windows XP ClipBook Viewer (`clipbrd.exe`, 102912 bytes, x86, entry 0x10EB9).
//!
//! All 4 `RT_DIALOG` templates (100, 200, 300, 400), the `RT_MENU` tree (res ID 8),
//! the `RT_ACCELERATOR` table (res ID 1, 13 entries), and all 155 `RT_STRING` entries
//! are embedded verbatim from the authentic Windows XP `clipbrd.exe` `.rsrc` section.
//!
//! Command and dialog dispatch logic is reassembled from IDA Pro decompilation of
//! `_WinMain@16` (0x10057CF), `_FrameWndProc@16` (0x1004E7B), `_ClipBookCommand@16`
//! (0x1008B51), `_ConnectDlgProc@16` (0x100C7F5), `_ShareDlgProc@16` (0x100C851),
//! `_KeepAsDlgProc@16` (0x100CC38), and `_Properties@8` (0x100E17A).

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "clipbrd.exe";
pub const PE_IMAGE_BYTES: usize = 102_912;
pub const PE_ENTRY_RVA: u32 = 0x10EB9;
pub const CLIPBOOK_WND_CLASS: &str = "ClipBookWClass";
pub const MDI_CLIENT_CLASS: &str = "mdiclient";
pub const MDI_CLIENT_MENU_ID: u32 = 0x0CAC;

// Authentic clipbrd.exe WM_COMMAND identifiers (Menu 8 and ClipBookCommand @ 0x1008B51).
pub const IDM_ABOUT: u32 = 20;
pub const IDM_EXIT: u32 = 21;
pub const IDM_COPY: u32 = 22;
pub const IDM_DELETE: u32 = 23;
pub const IDM_SHARE: u32 = 24;
pub const IDM_OPEN: u32 = 27;
pub const IDM_SAVEAS: u32 = 28;
pub const IDM_CONNECT: u32 = 30;
pub const IDM_DISCONNECT: u32 = 31;
pub const IDM_CONTENTS: u32 = 32;
pub const IDM_KEEP: u32 = 35;
pub const IDM_UNSHARE: u32 = 36;
pub const IDM_TOOLBAR: u32 = 37;
pub const IDM_STATUSBAR: u32 = 38;
pub const IDM_TILEVERT: u32 = 39;
pub const IDM_CASCADE: u32 = 40;
pub const IDM_ARRANGEICONS: u32 = 41;
pub const IDM_REFRESH: u32 = 44;
pub const IDM_LISTVIEW: u32 = 45;
pub const IDM_PREVIEWS: u32 = 46;
pub const IDM_PAGEVIEW: u32 = 47;
pub const IDM_TILEHORZ: u32 = 48;
pub const IDM_PERMISSIONS: u32 = 49;
pub const IDM_AUDITING: u32 = 50;
pub const IDM_OWNER: u32 = 51;
pub const IDM_KEEP_PAGE: u32 = 52;
pub const IDM_PREVPAGE: u32 = 204;
pub const IDM_NEXTPAGE: u32 = 205;
pub const IDM_DEFAULT_FORMAT: u32 = 1024;

// Dialog resource IDs (RT_DIALOG).
pub const IDD_CONNECT: u32 = 100;
pub const IDD_SHARE: u32 = 200;
pub const IDD_KEEPAS: u32 = 300;
pub const IDD_PROPERTIES: u32 = 400;

// Menu and accelerator resource IDs.
pub const IDM_MAIN_MENU: u32 = 8;
pub const IDA_MAIN_ACCEL: u32 = 1;

// Dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_CONNECT_EDIT: u32 = 101;
pub const IDC_CONNECT_LABEL: u32 = 102;
pub const IDC_SHARE_PERMISSIONS: u32 = 202;
pub const IDC_SHARE_START_APP: u32 = 203;
pub const IDC_SHARE_GROUP: u32 = 207;
pub const IDC_SHARE_PAGENAME: u32 = 212;
pub const IDC_SHARE_RUN_MIN: u32 = 215;
pub const IDC_KEEPAS_EDIT: u32 = 301;
pub const IDC_KEEPAS_LABEL: u32 = 302;
pub const IDC_KEEPAS_SHARE_NOW: u32 = 304;

// Authentic NetDDE trust option flags written by ShareDlgProc (0x100C851).
pub const NDDE_TRUST_SHARE_DEFAULT: u32 = 0x4000_0000;
pub const NDDE_TRUST_SHARE_START: u32 = 0xC000_0000;
pub const NDDE_TRUST_SHARE_START_MINIMIZED: u32 = 0xD000_0006;

pub const DLG_CONNECT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 102,
        class_name: "STATIC",
        text: "Computer &Name:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 6,
        y: 13,
        cx: 55,
        cy: 8,
    },
    RecompControlSpec {
        id: 101,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 66,
        y: 12,
        cx: 115,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030000,
        ex_style: 0x00000000,
        x: 193,
        y: 5,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 193,
        y: 23,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_CONNECT: RecompDialogSpec = RecompDialogSpec {
    res_id: 100,
    title: "Select Computer",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C0,
    ex_style: 0x00000000,
    x: 3,
    y: 19,
    cx: 241,
    cy: 48,
    controls: DLG_CONNECT_CONTROLS,
};

pub const DLG_SHARE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Page Name:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 6,
        y: 9,
        cx: 41,
        cy: 8,
    },
    RecompControlSpec {
        id: 212,
        class_name: "STATIC",
        text: "New",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 51,
        y: 9,
        cx: 92,
        cy: 9,
    },
    RecompControlSpec {
        id: 207,
        class_name: "BUTTON",
        text: "Sharing Options:",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 6,
        y: 20,
        cx: 137,
        cy: 51,
    },
    RecompControlSpec {
        id: 203,
        class_name: "BUTTON",
        text: "&Start Application on Connect",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 18,
        y: 36,
        cx: 106,
        cy: 10,
    },
    RecompControlSpec {
        id: 215,
        class_name: "BUTTON",
        text: "&Run Minimized",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 18,
        y: 50,
        cx: 59,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 153,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 153,
        y: 23,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: 202,
        class_name: "BUTTON",
        text: "&Permissions...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 153,
        y: 57,
        cx: 54,
        cy: 14,
    },
];

pub const DLG_SHARE: RecompDialogSpec = RecompDialogSpec {
    res_id: 200,
    title: "Share ClipBook Page",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 88,
    y: 142,
    cx: 211,
    cy: 75,
    controls: DLG_SHARE_CONTROLS,
};

pub const DLG_KEEPAS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 302,
        class_name: "STATIC",
        text: "&Page Name",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 10,
        y: 8,
        cx: 39,
        cy: 8,
    },
    RecompControlSpec {
        id: 301,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 57,
        y: 7,
        cx: 118,
        cy: 12,
    },
    RecompControlSpec {
        id: 304,
        class_name: "BUTTON",
        text: "&Share Item Now",
        style: 0x50030003,
        ex_style: 0x00000000,
        x: 58,
        y: 31,
        cx: 64,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 181,
        y: 7,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 181,
        y: 25,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_KEEPAS: RecompDialogSpec = RecompDialogSpec {
    res_id: 300,
    title: "Paste",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 9,
    y: 21,
    cx: 234,
    cy: 66,
    controls: DLG_KEEPAS_CONTROLS,
};

pub const DLG_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Page Name:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 6,
        y: 9,
        cx: 41,
        cy: 8,
    },
    RecompControlSpec {
        id: 212,
        class_name: "STATIC",
        text: "New",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 51,
        y: 9,
        cx: 92,
        cy: 9,
    },
    RecompControlSpec {
        id: 207,
        class_name: "BUTTON",
        text: "Sharing Options:",
        style: 0x50020007,
        ex_style: 0x00000000,
        x: 6,
        y: 20,
        cx: 137,
        cy: 51,
    },
    RecompControlSpec {
        id: 203,
        class_name: "BUTTON",
        text: "&Start Application on Connect",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 18,
        y: 36,
        cx: 106,
        cy: 10,
    },
    RecompControlSpec {
        id: 215,
        class_name: "BUTTON",
        text: "&Run Minimized",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 18,
        y: 50,
        cx: 59,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 153,
        y: 6,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 153,
        y: 23,
        cx: 54,
        cy: 14,
    },
    RecompControlSpec {
        id: 202,
        class_name: "BUTTON",
        text: "&Permissions...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 153,
        y: 57,
        cx: 54,
        cy: 14,
    },
];

pub const DLG_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: 400,
    title: "ClipBook Page Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C0,
    ex_style: 0x00000000,
    x: 88,
    y: 142,
    cx: 211,
    cy: 75,
    controls: DLG_PROPERTIES_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_CONNECT,
    &DLG_SHARE,
    &DLG_KEEPAS,
    &DLG_PROPERTIES,
];

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 27,
        flags: 0x0000,
        text: "&Open...",
        children: &[],
    },
    RecompMenuItem {
        id: 28,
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
        id: 24,
        flags: 0x0000,
        text: "&Share...",
        children: &[],
    },
    RecompMenuItem {
        id: 36,
        flags: 0x0000,
        text: "S&top Sharing",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 30,
        flags: 0x0000,
        text: "&Connect...",
        children: &[],
    },
    RecompMenuItem {
        id: 31,
        flags: 0x0000,
        text: "&Disconnect",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 21,
        flags: 0x0080,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 22,
        flags: 0x0000,
        text: "&Copy\tCtrl+C",
        children: &[],
    },
    RecompMenuItem {
        id: 35,
        flags: 0x0000,
        text: "&Paste...\tCtrl+V",
        children: &[],
    },
    RecompMenuItem {
        id: 52,
        flags: 0x0000,
        text: "Paste to Pa&ge\tCtrl+G",
        children: &[],
    },
    RecompMenuItem {
        id: 23,
        flags: 0x0080,
        text: "&Delete\tDel",
        children: &[],
    },
];

pub const MENU_SECURITY_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 49,
        flags: 0x0000,
        text: "&Permissions...",
        children: &[],
    },
    RecompMenuItem {
        id: 50,
        flags: 0x0000,
        text: "&Auditing...",
        children: &[],
    },
    RecompMenuItem {
        id: 51,
        flags: 0x0080,
        text: "&Owner...",
        children: &[],
    },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 37,
        flags: 0x0000,
        text: "T&oolbar",
        children: &[],
    },
    RecompMenuItem {
        id: 38,
        flags: 0x0000,
        text: "&Status Bar",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 45,
        flags: 0x0000,
        text: "Table of &Contents",
        children: &[],
    },
    RecompMenuItem {
        id: 46,
        flags: 0x0000,
        text: "Thumb&nails",
        children: &[],
    },
    RecompMenuItem {
        id: 47,
        flags: 0x0080,
        text: "Full Pa&ge",
        children: &[],
    },
];

pub const MENU_WINDOW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 40,
        flags: 0x0000,
        text: "&Cascade\tShift+F5",
        children: &[],
    },
    RecompMenuItem {
        id: 48,
        flags: 0x0000,
        text: "Tile &Horizontally",
        children: &[],
    },
    RecompMenuItem {
        id: 39,
        flags: 0x0000,
        text: "&Tile Vertically\tShift+F4",
        children: &[],
    },
    RecompMenuItem {
        id: 41,
        flags: 0x0000,
        text: "&Arrange Icons",
        children: &[],
    },
    RecompMenuItem {
        id: 44,
        flags: 0x0080,
        text: "&Refresh\tF5",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 32,
        flags: 0x0000,
        text: "&Contents",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 20,
        flags: 0x0080,
        text: "&About ClipBook Viewer...",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: MENU_EDIT_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Security",
        children: MENU_SECURITY_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&View",
        children: MENU_VIEW_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Window",
        children: MENU_WINDOW_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0090,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[(IDM_MAIN_MENU, MENU_MAIN)];

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 0x01, key: 0x0074, cmd: 44 },
    RecompAccel { virt: 0x01, key: 0x0070, cmd: 32 },
    RecompAccel { virt: 0x05, key: 0x0074, cmd: 40 },
    RecompAccel { virt: 0x05, key: 0x0073, cmd: 39 },
    RecompAccel { virt: 0x09, key: 0x0056, cmd: 35 },
    RecompAccel { virt: 0x05, key: 0x002D, cmd: 35 },
    RecompAccel { virt: 0x09, key: 0x0043, cmd: 22 },
    RecompAccel { virt: 0x09, key: 0x002D, cmd: 22 },
    RecompAccel { virt: 0x09, key: 0x0047, cmd: 52 },
    RecompAccel { virt: 0x01, key: 0x002E, cmd: 23 },
    RecompAccel { virt: 0x01, key: 0x000D, cmd: 47 },
    RecompAccel { virt: 0x09, key: 0x0021, cmd: 204 },
    RecompAccel { virt: 0x89, key: 0x0022, cmd: 205 },
];

pub const STRINGS: &[(u32, &str)] = &[
    (1, "&Text"),
    (2, "&Bitmap"),
    (3, "&Picture"),
    (4, "&Sylk"),
    (5, "&DIF"),
    (6, "T&IFF"),
    (7, "&OEM Text"),
    (8, "&DIB Bitmap"),
    (9, "Pal&ette"),
    (10, "Pe&n Data"),
    (11, "&RIFF"),
    (12, "&Wave Audio"),
    (13, "&Unicode Text"),
    (14, "&Enhanced Metafile"),
    (15, "&Drag-Drop Data"),
    (16, "&Locale"),
    (21, "MS Shell Dlg"),
    (22, "ClipBook Viewer"),
    (23, "ClipBook Page"),
    (26, "An error has occurred. ClipBook Viewer cannot complete this procedure."),
    (27, "Local ClipBook"),
    (28, "Clipboard"),
    (29, "There is a problem with the connection to the other computer. Try reconnecting to the computer that contains the ClipBook page."),
    (30, "Opening the Clipboard file."),
    (31, "Displays information in %s format."),
    (32, "Makes %s window active."),
    (34, "&Default Format"),
    (35, "Preparing to display the contents of the Clipboard."),
    (36, "The page already exists. Paste anyway?"),
    (38, "A connection could not be established to the specified computer."),
    (39, "Establishing connection"),
    (40, "ClipBook on %s"),
    (41, "1 Page"),
    (42, "%d Pages"),
    (43, "Page %d of %d"),
    (44, "Delete"),
    (45, "Delete '%s'?"),
    (46, "Clipboard Files(*.CLP)"),
    (47, "Paste"),
    (48, "Share"),
    (49, "You cannot use an equal sign (=) or a comma (,) or a backslash (\\) in a page name. Use another name."),
    (50, "You cannot use a comma (,) in a password. Use another password."),
    (51, "This page could not be shared."),
    (52, "The ClipBook is full. Before you can save this information, you must delete some existing pages."),
    (53, "You do not have sufficient privileges to perform this action."),
    (54, "ClipBook Page:"),
    (55, "The ClipBook service is unavailable or is not started. Contact your system administrator to have this service started."),
    (56, "Getting permissions..."),
    (57, "NT Clipboard File (*.CLP)\x01*.CLP\x01Win 3.1 Clipbrd (*.CLP)\x01*.CLP\x01All Files (*.*)\x01*.*\x01"),
    (58, "The ClipBook service is not available from a Terminal Server remote session."),
    (128, "O&wner display"),
    (129, "Disp&lay Text"),
    (130, "Displa&y Bitmap"),
    (131, "Display Pict&ure"),
    (142, "Display En&hanced Metafile"),
    (202, "The ClipBook Viewer cannot display the information you have copied. To view the information, try pasting it into a document."),
    (203, "The information is in a binary format. ClipBook Viewer cannot display this format. To view the information, try pasting it into a document."),
    (204, "The contents of Clipboard cannot be deleted."),
    (207, "ClipBook Viewer cannot display the information in its current format. To view the information, try pasting it into a document."),
    (208, "ClipBook Viewer cannot display the information in its current format or there is not enough memory to display it. Quit one or more applications to increase the available memory, and then try again."),
    (209, "Cannot open Clipboard because another application is using it. Try closing any open applications."),
    (211, "The display driver on this computer cannot display this information in bitmap format."),
    (212, "Clear Clipboard"),
    (213, "Do you want to clear the contents of the Clipboard?"),
    (256, "Software\\Microsoft\\NetDDE\\DDE Trusted Shares\\"),
    (257, "Software\\Microsoft\\Clipbook"),
    (501, "&Text"),
    (502, "&Bitmap"),
    (503, "&Picture"),
    (504, "Syl&k"),
    (505, "D&IF"),
    (506, "TI&FF"),
    (507, "O&EM Text"),
    (508, "DIB Bit&map"),
    (509, "Pa&lette"),
    (510, "Pen Da&ta"),
    (511, "&RIFF"),
    (512, "W&ave Audio"),
    (513, "&Unicode Text"),
    (514, "&Enhanced Metafile"),
    (515, "Drag&-Drop Data"),
    (516, "&Locale"),
    (628, "O&wner display"),
    (629, "D&isplay Text"),
    (630, "Displa&y Bitmap"),
    (631, "Display Pict&ure"),
    (642, "Display En&hanced Metafile"),
    (1000, "Special..."),
    (1024, "No Access"),
    (1025, "Read"),
    (1026, "Read and Link"),
    (1027, "Change"),
    (1028, "Full Control"),
    (1029, "&Read"),
    (1030, "&Write"),
    (1031, "Initiate &static"),
    (1032, "Initiate lin&k"),
    (1033, "Re&quest"),
    (1034, "Ad&vise"),
    (1035, "&Poke"),
    (1036, "E&xecute"),
    (1037, "A&dd"),
    (1038, "L&ist"),
    (1039, "D&elete"),
    (1040, "Read contro&l"),
    (1041, "Write DA&C"),
    (1042, "Write &owner"),
    (1280, "&Read"),
    (1281, "&Delete"),
    (1282, "Change &Permissions"),
    (1283, "Change &Audit Types"),
    (4352, "Commands to open files and manage connections."),
    (4353, "Commands to transfer Clipboard information."),
    (4354, "Commands to change the security attributes of ClipBook pages."),
    (4355, "Commands to change the display of information."),
    (4356, "Commands to manage ClipBook windows."),
    (4357, "Commands to use Help."),
    (4630, "Copy"),
    (4631, "Delete"),
    (4632, "Share"),
    (4638, "Connect"),
    (4639, "Disconnect"),
    (4643, "Paste"),
    (4644, "Stop Sharing"),
    (4653, "Table of Contents"),
    (4654, "Thumbnails"),
    (4655, "Full Page"),
    (10020, "Displays information about the ClipBook Viewer."),
    (10021, "Quits ClipBook Viewer."),
    (10022, "Copies the contents of the ClipBook page onto the Clipboard."),
    (10023, "Deletes ClipBook page or contents of Clipboard."),
    (10024, "Makes the information in the page available to others."),
    (10027, "Opens a Clipboard file and displays its contents."),
    (10028, "Saves the Clipboard contents in a new file."),
    (10030, "Opens the ClipBook on another computer."),
    (10031, "Closes the ClipBook from another computer."),
    (10032, "Displays the contents of the Help file."),
    (10033, "Searches the Help file by topic."),
    (10034, "Displays information about using Help."),
    (10035, "Pastes the contents of the Clipboard onto a ClipBook page."),
    (10036, "Makes the information no longer available to others."),
    (10037, "Displays or hides the toolbar."),
    (10038, "Displays or hides the status bar."),
    (10039, "Arranges open windows side-by-side."),
    (10040, "Arranges open windows so that their title bars are visible."),
    (10041, "Arranges icons in a row at the bottom of the window."),
    (10044, "Updates the active window."),
    (10045, "Displays the contents of the selected ClipBook by title."),
    (10046, "Displays a snapshot of each page of the selected ClipBook."),
    (10047, "Displays pages of the selected ClipBook one at a time."),
    (10048, "Arranges open windows one on top of the other without overlapping."),
    (10049, "Change access permissions on the selected page."),
    (10050, "Set auditing levels for the selected page."),
    (10051, "Take ownership of the selected page."),
    (11024, "Displays the data in the default format."),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS
        .binary_search_by_key(&id, |&(k, _)| k)
        .ok()
        .map(|idx| STRINGS[idx].1)
}

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

/// View mode stored in `MDIINFO.DisplayMode` (values 10, 11, 12 in `ClipBookCommand`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClipBookViewMode {
    /// Table of Contents (`IDM_LISTVIEW = 45`, internal value 10).
    ListView = 10,
    /// Thumbnails (`IDM_PREVIEWS = 46`, internal value 11).
    Previews = 11,
    /// Full Page (`IDM_PAGEVIEW = 47`, internal value 12).
    PageView = 12,
}

/// MDI window arrangement dispatched by `ClipBookCommand` to `hwndMDIClient`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MdiLayout {
    Cascade,
    TileHorizontal,
    TileVertical,
    ArrangeIcons,
}

/// Active MDI child window inside `hwndMDIClient`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MdiChildKind {
    Clipboard,
    LocalClipBook,
    RemoteClipBook(String),
}

/// A saved page in the Local ClipBook.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClipBookPage {
    pub name: String,
    pub text: String,
    pub shared: bool,
    pub start_app_on_connect: bool,
    pub run_minimized: bool,
    pub trust_options: u32,
}

/// Live reassembled state of Windows XP `clipbrd.exe`.
#[derive(Clone, Debug)]
pub struct WinXpClipbrdRecomp {
    pub title: String,
    pub toolbar_visible: bool,
    pub status_bar_visible: bool,
    pub share_preference: bool,
    pub clipboard_text: Option<String>,
    pub clipboard_formats: Vec<u32>,
    pub display_format: u32,
    pub local_pages: Vec<ClipBookPage>,
    pub selected_page: Option<usize>,
    pub remote_connections: Vec<String>,
    pub active_child: MdiChildKind,
    pub view_mode: ClipBookViewMode,
    pub last_mdi_layout: Option<MdiLayout>,
    pub status_text: String,
    pub last_message_box: Option<(u32, String)>,
    pub last_action: Option<String>,
    pub closing: bool,
    active_dialog: Option<RecompDialogTree>,
    share_target_page: Option<usize>,
    next_hwnd: u32,
}

impl Default for WinXpClipbrdRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinXpClipbrdRecomp {
    pub fn new() -> Self {
        let mut app = Self {
            title: load_string(22).unwrap_or("ClipBook Viewer").to_string(),
            toolbar_visible: true,
            status_bar_visible: true,
            share_preference: false,
            clipboard_text: None,
            clipboard_formats: Vec::new(),
            display_format: IDM_DEFAULT_FORMAT,
            local_pages: Vec::new(),
            selected_page: None,
            remote_connections: Vec::new(),
            active_child: MdiChildKind::LocalClipBook,
            view_mode: ClipBookViewMode::ListView,
            last_mdi_layout: None,
            status_text: String::new(),
            last_message_box: None,
            last_action: None,
            closing: false,
            active_dialog: None,
            share_target_page: None,
            next_hwnd: 0x0001_0000,
        };
        app.update_n_of_m_status();
        app
    }

    /// Sets the live Clipboard contents (simulating `WM_DRAWCLIPBOARD` / `OnDrawClipboard`).
    pub fn set_clipboard_text(&mut self, text: impl Into<String>) {
        self.clipboard_text = Some(text.into());
        self.clipboard_formats = vec![1, 7, 13];
    }

    /// Clears the live Clipboard (simulating `ClearClipboard`).
    pub fn clear_clipboard(&mut self) {
        self.clipboard_text = None;
        self.clipboard_formats.clear();
    }

    /// Returns the currently open modal dialog tree, if any.
    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    /// Returns a mutable handle to the currently open modal dialog tree, if any.
    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    /// Instantiates a PE dialog template into a `RecompDialogTree` in exact `DLGTEMPLATE` HWND order.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base_hwnd = self.next_hwnd;
        self.next_hwnd = self.next_hwnd.saturating_add(spec.controls.len() as u32 + 2);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        self.init_dialog_controls(&mut tree);
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Closes the active dialog without applying changes.
    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
        self.share_target_page = None;
    }

    /// Initializes dialog controls to match `WM_INITDIALOG` in the authentic `DlgProc`s.
    fn init_dialog_controls(&self, tree: &mut RecompDialogTree) {
        match tree.dialog_res_id {
            IDD_CONNECT => {
                // ConnectDlgProc @ 0x100C7F5: WM_INITDIALOG clears szConvPartner.
                tree.set_dlg_item_text(IDC_CONNECT_EDIT, "");
            }
            IDD_SHARE | IDD_PROPERTIES => {
                // ShareDlgProc @ 0x100C851: WM_INITDIALOG populates page name (212) and
                // enables Run Minimized (215) only when Start Application on Connect (203) is checked.
                let page = self
                    .share_target_page
                    .or(self.selected_page)
                    .and_then(|idx| self.local_pages.get(idx));
                if let Some(p) = page {
                    tree.set_dlg_item_text(IDC_SHARE_PAGENAME, p.name.clone());
                    for c in &mut tree.children {
                        if c.control_id == IDC_SHARE_START_APP {
                            c.checked = p.start_app_on_connect;
                            c.enabled = true;
                        } else if c.control_id == IDC_SHARE_RUN_MIN {
                            c.checked = p.start_app_on_connect && p.run_minimized;
                            c.enabled = p.start_app_on_connect;
                        }
                    }
                } else {
                    for c in &mut tree.children {
                        if c.control_id == IDC_SHARE_RUN_MIN {
                            c.checked = false;
                            c.enabled = false;
                        }
                    }
                }
            }
            IDD_KEEPAS => {
                // KeepAsDlgProc @ 0x100CC38: WM_INITDIALOG sets checkbox 304 from fSharePreference.
                for c in &mut tree.children {
                    if c.control_id == IDC_KEEPAS_SHARE_NOW {
                        c.checked = self.share_preference;
                    }
                }
            }
            _ => {}
        }
    }

    /// Updates status bar text matching `_UpdateNofMStatus@4` (strings 41, 42, 43).
    pub fn update_n_of_m_status(&mut self) {
        let count = self.local_pages.len();
        self.status_text = match self.view_mode {
            ClipBookViewMode::PageView => {
                if let Some(idx) = self.selected_page {
                    if idx < count {
                        format!("Page {} of {}", idx + 1, count)
                    } else {
                        String::new()
                    }
                } else {
                    String::new()
                }
            }
            ClipBookViewMode::ListView | ClipBookViewMode::Previews => {
                if count == 1 {
                    load_string(41).unwrap_or("1 Page").to_string()
                } else {
                    format!("{count} Pages")
                }
            }
        };
    }

    /// Dispatches `WM_COMMAND` from `_FrameWndProc@16` -> `_ClipBookCommand@16` (0x1008B51).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_ABOUT => {
                self.last_action = Some("ShellAboutA(ClipBook Viewer)".to_string());
                true
            }
            IDM_EXIT => {
                self.closing = true;
                self.last_action = Some("WM_CLOSE".to_string());
                true
            }
            IDM_COPY => {
                // OnIDMCopy: copies selected ClipBook page onto the Clipboard.
                if let Some(idx) = self.selected_page {
                    if let Some(page) = self.local_pages.get(idx) {
                        let copied = page.text.clone();
                        let name = page.name.clone();
                        self.set_clipboard_text(copied);
                        self.last_action = Some(format!("Copy({name})"));
                        return true;
                    }
                }
                true
            }
            IDM_DELETE => {
                // OnIDMDelete: clears Clipboard or deletes selected Local ClipBook page.
                match self.active_child {
                    MdiChildKind::Clipboard => {
                        self.clear_clipboard();
                        self.last_action = Some("ClearClipboard".to_string());
                    }
                    MdiChildKind::LocalClipBook => {
                        if let Some(idx) = self.selected_page {
                            if idx < self.local_pages.len() {
                                let removed = self.local_pages.remove(idx);
                                if self.local_pages.is_empty() {
                                    self.selected_page = None;
                                } else {
                                    self.selected_page =
                                        Some(idx.min(self.local_pages.len() - 1));
                                }
                                self.update_n_of_m_status();
                                self.last_action = Some(format!("Delete({})", removed.name));
                            }
                        }
                    }
                    MdiChildKind::RemoteClipBook(_) => {}
                }
                true
            }
            IDM_SHARE => {
                // Properties() @ 0x100E17A chooses template 400 when already shared, else 200.
                if let Some(idx) = self.selected_page {
                    if let Some(page) = self.local_pages.get(idx) {
                        let res_id = if page.shared {
                            IDD_PROPERTIES
                        } else {
                            IDD_SHARE
                        };
                        self.share_target_page = Some(idx);
                        self.open_dialog(res_id);
                        self.last_action = Some(format!("Properties(res={res_id})"));
                    }
                }
                true
            }
            IDM_UNSHARE => {
                // OnIdmUnshare: marks selected page unshared.
                if let Some(idx) = self.selected_page {
                    if let Some(page) = self.local_pages.get_mut(idx) {
                        page.shared = false;
                        page.start_app_on_connect = false;
                        page.run_minimized = false;
                        page.trust_options = 0;
                        self.last_action = Some(format!("Unshare({})", page.name));
                    }
                }
                true
            }
            IDM_OPEN => {
                self.last_action = Some("GetOpenFileNameA(*.clp)".to_string());
                true
            }
            IDM_SAVEAS => {
                if !self.clipboard_formats.is_empty() {
                    self.last_action = Some("GetSaveFileNameA(*.clp)".to_string());
                }
                true
            }
            IDM_CONNECT => {
                self.open_dialog(IDD_CONNECT);
                self.last_action = Some("ConnectDlg".to_string());
                true
            }
            IDM_DISCONNECT => {
                // ClipBookCommand case 0x1F: only closes remote MDI child (flags & 3 == 0).
                if let MdiChildKind::RemoteClipBook(host) = &self.active_child {
                    let host = host.clone();
                    self.remote_connections.retain(|h| h != &host);
                    self.active_child = MdiChildKind::LocalClipBook;
                    self.last_action = Some(format!("Disconnect({host})"));
                }
                true
            }
            IDM_CONTENTS => {
                self.last_action = Some("HtmlHelpA(clipbrd.chm)".to_string());
                true
            }
            IDM_KEEP | IDM_KEEP_PAGE => {
                // OnIDMKeep: opens IDD_KEEPAS (300) when clipboard has data.
                self.open_dialog(IDD_KEEPAS);
                self.last_action = Some(if cmd_id == IDM_KEEP {
                    "KeepAsDlg".to_string()
                } else {
                    "KeepToPageDlg".to_string()
                });
                true
            }
            IDM_TOOLBAR => {
                self.toolbar_visible = !self.toolbar_visible;
                self.last_action = Some(format!("Toolbar({})", self.toolbar_visible));
                true
            }
            IDM_STATUSBAR => {
                self.status_bar_visible = !self.status_bar_visible;
                self.last_action = Some(format!("StatusBar({})", self.status_bar_visible));
                true
            }
            IDM_LISTVIEW => {
                self.view_mode = ClipBookViewMode::ListView;
                self.update_n_of_m_status();
                true
            }
            IDM_PREVIEWS => {
                self.view_mode = ClipBookViewMode::Previews;
                self.update_n_of_m_status();
                true
            }
            IDM_PAGEVIEW => {
                self.view_mode = ClipBookViewMode::PageView;
                if self.selected_page.is_none() && !self.local_pages.is_empty() {
                    self.selected_page = Some(0);
                }
                self.update_n_of_m_status();
                true
            }
            IDM_CASCADE => {
                self.last_mdi_layout = Some(MdiLayout::Cascade);
                true
            }
            IDM_TILEHORZ => {
                self.last_mdi_layout = Some(MdiLayout::TileHorizontal);
                true
            }
            IDM_TILEVERT => {
                self.last_mdi_layout = Some(MdiLayout::TileVertical);
                true
            }
            IDM_ARRANGEICONS => {
                self.last_mdi_layout = Some(MdiLayout::ArrangeIcons);
                true
            }
            IDM_REFRESH => {
                self.update_n_of_m_status();
                self.last_action = Some("Refresh".to_string());
                true
            }
            IDM_PERMISSIONS => {
                self.last_action = Some("EditPermissions(0)".to_string());
                true
            }
            IDM_AUDITING => {
                self.last_action = Some("EditPermissions(1)".to_string());
                true
            }
            IDM_OWNER => {
                self.last_action = Some("EditOwner".to_string());
                true
            }
            IDM_PREVPAGE => {
                // ClipBookCommand cases 204/205 operate only in Full Page view (12).
                if self.view_mode == ClipBookViewMode::PageView {
                    if let Some(idx) = self.selected_page {
                        if idx > 0 {
                            self.selected_page = Some(idx - 1);
                            self.update_n_of_m_status();
                        }
                    }
                }
                true
            }
            IDM_NEXTPAGE => {
                if self.view_mode == ClipBookViewMode::PageView {
                    if let Some(idx) = self.selected_page {
                        if idx + 1 < self.local_pages.len() {
                            self.selected_page = Some(idx + 1);
                            self.update_n_of_m_status();
                        }
                    }
                }
                true
            }
            1..=14 | 16 | 128..=131 | 142 | IDM_DEFAULT_FORMAT => {
                // ClipBookCommand LABEL_150: switches active clipboard display format.
                self.display_format = cmd_id;
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_COMMAND` inside the active modal dialog (`ConnectDlgProc`, `ShareDlgProc`,
    /// or `KeepAsDlgProc`). Returns `Some(nResult)` when `EndDialog` is called, or `None` if
    /// the dialog stays open.
    pub fn dlg_command(&mut self, ctrl_id: u32) -> Option<i32> {
        let res_id = self.active_dialog.as_ref()?.dialog_res_id;
        match res_id {
            IDD_CONNECT => self.dispatch_connect_dlg(ctrl_id),
            IDD_SHARE | IDD_PROPERTIES => self.dispatch_share_dlg(ctrl_id),
            IDD_KEEPAS => self.dispatch_keepas_dlg(ctrl_id),
            _ => None,
        }
    }

    fn dispatch_connect_dlg(&mut self, ctrl_id: u32) -> Option<i32> {
        match ctrl_id {
            IDOK => {
                let host = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_CONNECT_EDIT))
                    .unwrap_or("")
                    .trim()
                    .to_string();
                self.active_dialog = None;
                if host.is_empty() {
                    let msg = load_string(38)
                        .unwrap_or("A connection could not be established to the specified computer.")
                        .to_string();
                    self.last_message_box = Some((38, msg));
                } else {
                    if !self.remote_connections.contains(&host) {
                        self.remote_connections.push(host.clone());
                    }
                    self.active_child = MdiChildKind::RemoteClipBook(host.clone());
                    self.last_action = Some(format!("ClipBook on {host}"));
                }
                Some(1)
            }
            IDCANCEL => {
                self.active_dialog = None;
                Some(0)
            }
            _ => None,
        }
    }

    fn dispatch_share_dlg(&mut self, ctrl_id: u32) -> Option<i32> {
        match ctrl_id {
            IDC_SHARE_START_APP => {
                if let Some(tree) = self.active_dialog.as_mut() {
                    let mut checked = false;
                    for c in &mut tree.children {
                        if c.control_id == IDC_SHARE_START_APP {
                            c.checked = !c.checked;
                            checked = c.checked;
                            break;
                        }
                    }
                    for c in &mut tree.children {
                        if c.control_id == IDC_SHARE_RUN_MIN {
                            c.enabled = checked;
                            if !checked {
                                c.checked = false;
                            }
                            break;
                        }
                    }
                }
                None
            }
            IDC_SHARE_RUN_MIN => {
                if let Some(tree) = self.active_dialog.as_mut() {
                    for c in &mut tree.children {
                        if c.control_id == IDC_SHARE_RUN_MIN && c.enabled {
                            c.checked = !c.checked;
                            break;
                        }
                    }
                }
                None
            }
            IDC_SHARE_PERMISSIONS => {
                self.last_action = Some("EditPermissions2".to_string());
                None
            }
            IDOK => {
                let (start_app, run_min) = self
                    .active_dialog
                    .as_ref()
                    .map(|tree| {
                        let start = tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_SHARE_START_APP)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        let min = tree
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_SHARE_RUN_MIN)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        (start, min)
                    })
                    .unwrap_or((false, false));

                let trust_options = if start_app {
                    if run_min {
                        NDDE_TRUST_SHARE_START_MINIMIZED
                    } else {
                        NDDE_TRUST_SHARE_START
                    }
                } else {
                    NDDE_TRUST_SHARE_DEFAULT
                };

                if let Some(idx) = self.share_target_page.or(self.selected_page) {
                    if let Some(page) = self.local_pages.get_mut(idx) {
                        page.shared = true;
                        page.start_app_on_connect = start_app;
                        page.run_minimized = start_app && run_min;
                        page.trust_options = trust_options;
                    }
                }
                self.active_dialog = None;
                self.share_target_page = None;
                Some(1)
            }
            IDCANCEL => {
                self.active_dialog = None;
                self.share_target_page = None;
                Some(0)
            }
            _ => None,
        }
    }

    fn dispatch_keepas_dlg(&mut self, ctrl_id: u32) -> Option<i32> {
        match ctrl_id {
            IDC_KEEPAS_SHARE_NOW => {
                if let Some(tree) = self.active_dialog.as_mut() {
                    for c in &mut tree.children {
                        if c.control_id == IDC_KEEPAS_SHARE_NOW {
                            c.checked = !c.checked;
                            break;
                        }
                    }
                }
                None
            }
            IDOK => {
                let (page_name, share_now) = {
                    let tree = self.active_dialog.as_ref()?;
                    let name = tree
                        .get_dlg_item_text(IDC_KEEPAS_EDIT)
                        .unwrap_or("")
                        .to_string();
                    let share = tree
                        .children
                        .iter()
                        .find(|c| c.control_id == IDC_KEEPAS_SHARE_NOW)
                        .map(|c| c.checked)
                        .unwrap_or(false);
                    (name, share)
                };
                self.share_preference = share_now;

                if page_name.is_empty() {
                    return None;
                }
                // KeepAsDlgProc @ 0x100CC38 validates via NDdeIsValidShareNameA (string 49).
                if page_name.contains('=') || page_name.contains(',') || page_name.contains('\\') {
                    let msg = load_string(49)
                        .unwrap_or("Invalid page name.")
                        .to_string();
                    self.last_message_box = Some((49, msg));
                    return None;
                }

                let text = self.clipboard_text.clone().unwrap_or_default();
                let page_idx = if let Some(existing) =
                    self.local_pages.iter().position(|p| p.name.eq_ignore_ascii_case(&page_name))
                {
                    self.local_pages[existing].text = text;
                    existing
                } else {
                    self.local_pages.push(ClipBookPage {
                        name: page_name,
                        text,
                        shared: false,
                        start_app_on_connect: false,
                        run_minimized: false,
                        trust_options: 0,
                    });
                    self.local_pages.len() - 1
                };
                self.selected_page = Some(page_idx);
                self.update_n_of_m_status();
                self.active_dialog = None;

                if share_now {
                    self.share_target_page = Some(page_idx);
                    self.open_dialog(IDD_SHARE);
                }
                Some(1)
            }
            IDCANCEL => {
                self.active_dialog = None;
                Some(0)
            }
            _ => None,
        }
    }

    /// Translates an accelerator `(fVirt, key)` against `ACCEL_MAIN` (res ID 1).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == (virt & 0x7F) && a.key == key)
            .map(|a| a.cmd)
    }

    /// Renders the currently open dialog tree to an RGBA32 framebuffer.
    pub fn render_active_dialog_rgba32(&self, width: u32, height: u32) -> Option<Vec<u8>> {
        self.active_dialog
            .as_ref()
            .map(|tree| tree.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_clipbrd_exe() {
        assert_eq!(ALL_DIALOGS.len(), 4);
        assert_eq!(DLG_CONNECT.controls.len(), 4);
        assert_eq!(DLG_SHARE.controls.len(), 8);
        assert_eq!(DLG_KEEPAS.controls.len(), 5);
        assert_eq!(DLG_PROPERTIES.controls.len(), 8);
        let total_ctrls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_ctrls, 25);

        assert_eq!(ALL_MENUS.len(), 1);
        assert_eq!(MENU_MAIN.len(), 6);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[0].children.len(), 10);
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[1].children.len(), 4);
        assert_eq!(MENU_MAIN[2].text, "&Security");
        assert_eq!(MENU_MAIN[2].children.len(), 3);
        assert_eq!(MENU_MAIN[3].text, "&View");
        assert_eq!(MENU_MAIN[3].children.len(), 6);
        assert_eq!(MENU_MAIN[4].text, "&Window");
        assert_eq!(MENU_MAIN[4].children.len(), 5);
        assert_eq!(MENU_MAIN[5].text, "&Help");
        assert_eq!(MENU_MAIN[5].children.len(), 3);

        assert_eq!(ACCEL_MAIN.len(), 13);
        assert_eq!(STRINGS.len(), 155);
        assert_eq!(load_string(22), Some("ClipBook Viewer"));
        assert_eq!(load_string(27), Some("Local ClipBook"));
        assert_eq!(load_string(28), Some("Clipboard"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut app = WinXpClipbrdRecomp::new();
        for spec in ALL_DIALOGS {
            let tree = app.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.title, spec.title);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(hwnd.style, ctrl.style);
                assert_eq!(hwnd.ex_style, ctrl.ex_style);
            }
        }
    }

    #[test]
    fn live_wm_command_keep_share_properties_copy_delete() {
        let mut app = WinXpClipbrdRecomp::new();
        app.set_clipboard_text("Hello ClipBook");

        // Paste into Local ClipBook via IDM_KEEP (35) -> IDD_KEEPAS (300).
        assert!(app.wm_command(IDM_KEEP));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_KEEPAS);

        // Invalid page name containing '=' triggers string 49 and keeps dialog open.
        assert!(app
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_KEEPAS_EDIT, "bad=name"));
        assert_eq!(app.dlg_command(IDOK), None);
        assert_eq!(app.last_message_box.as_ref().unwrap().0, 49);

        // Valid page name saves page and closes dialog.
        assert!(app
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_KEEPAS_EDIT, "Notes"));
        assert_eq!(app.dlg_command(IDOK), Some(1));
        assert!(app.active_dialog().is_none());
        assert_eq!(app.local_pages.len(), 1);
        assert_eq!(app.local_pages[0].name, "Notes");
        assert_eq!(app.local_pages[0].text, "Hello ClipBook");
        assert_eq!(app.status_text, "1 Page");

        // Share unshared page -> opens IDD_SHARE (200), toggle 203 + 215 -> 0xD000_0006.
        assert!(app.wm_command(IDM_SHARE));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_SHARE);
        assert_eq!(
            app.active_dialog()
                .unwrap()
                .get_dlg_item_text(IDC_SHARE_PAGENAME),
            Some("Notes")
        );
        assert_eq!(app.dlg_command(IDC_SHARE_START_APP), None);
        assert_eq!(app.dlg_command(IDC_SHARE_RUN_MIN), None);
        assert_eq!(app.dlg_command(IDOK), Some(1));
        assert!(app.local_pages[0].shared);
        assert_eq!(
            app.local_pages[0].trust_options,
            NDDE_TRUST_SHARE_START_MINIMIZED
        );

        // Re-invoking IDM_SHARE on an already-shared page opens IDD_PROPERTIES (400).
        assert!(app.wm_command(IDM_SHARE));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_PROPERTIES);
        assert_eq!(app.dlg_command(IDCANCEL), Some(0));

        // Copy back to clipboard after clearing it, then unshare and delete.
        app.clear_clipboard();
        assert!(app.clipboard_text.is_none());
        assert!(app.wm_command(IDM_COPY));
        assert_eq!(app.clipboard_text.as_deref(), Some("Hello ClipBook"));

        assert!(app.wm_command(IDM_UNSHARE));
        assert!(!app.local_pages[0].shared);
        assert!(app.wm_command(IDM_DELETE));
        assert!(app.local_pages.is_empty());
        assert_eq!(app.status_text, "0 Pages");
    }

    #[test]
    fn live_wm_command_views_navigation_connect_and_accelerators() {
        let mut app = WinXpClipbrdRecomp::new();
        app.set_clipboard_text("Page One");
        assert!(app.wm_command(IDM_KEEP));
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_KEEPAS_EDIT, "First");
        assert_eq!(app.dlg_command(IDOK), Some(1));

        app.set_clipboard_text("Page Two");
        assert!(app.wm_command(IDM_KEEP));
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_KEEPAS_EDIT, "Second");
        assert_eq!(app.dlg_command(IDOK), Some(1));
        assert_eq!(app.status_text, "2 Pages");

        // Switch to Full Page view (47) and step pages via 204/205.
        assert!(app.wm_command(IDM_PAGEVIEW));
        assert_eq!(app.view_mode, ClipBookViewMode::PageView);
        assert_eq!(app.status_text, "Page 2 of 2");
        assert!(app.wm_command(IDM_PREVPAGE));
        assert_eq!(app.selected_page, Some(0));
        assert_eq!(app.status_text, "Page 1 of 2");
        assert!(app.wm_command(IDM_NEXTPAGE));
        assert_eq!(app.selected_page, Some(1));

        // Toolbar / statusbar toggles and MDI window layouts.
        assert!(app.wm_command(IDM_TOOLBAR));
        assert!(!app.toolbar_visible);
        assert!(app.wm_command(IDM_STATUSBAR));
        assert!(!app.status_bar_visible);
        assert!(app.wm_command(IDM_CASCADE));
        assert_eq!(app.last_mdi_layout, Some(MdiLayout::Cascade));
        assert!(app.wm_command(IDM_TILEHORZ));
        assert_eq!(app.last_mdi_layout, Some(MdiLayout::TileHorizontal));
        assert!(app.wm_command(IDM_TILEVERT));
        assert_eq!(app.last_mdi_layout, Some(MdiLayout::TileVertical));
        assert!(app.wm_command(IDM_ARRANGEICONS));
        assert_eq!(app.last_mdi_layout, Some(MdiLayout::ArrangeIcons));

        // Connect dialog (IDD_CONNECT = 100) and disconnect (IDM_DISCONNECT = 31).
        assert!(app.wm_command(IDM_CONNECT));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_CONNECT);
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_CONNECT_EDIT, "WORKSTATION1");
        assert_eq!(app.dlg_command(IDOK), Some(1));
        assert_eq!(
            app.active_child,
            MdiChildKind::RemoteClipBook("WORKSTATION1".to_string())
        );
        assert!(app.wm_command(IDM_DISCONNECT));
        assert_eq!(app.active_child, MdiChildKind::LocalClipBook);

        // Display format switch and accelerator translation (Ctrl+V -> 35, Ctrl+PgDn -> 205).
        assert!(app.wm_command(13));
        assert_eq!(app.display_format, 13);
        assert_eq!(app.translate_accelerator(0x09, 0x0056), Some(IDM_KEEP as u16));
        assert_eq!(app.translate_accelerator(0x09, 0x0022), Some(IDM_NEXTPAGE as u16));
    }
}

