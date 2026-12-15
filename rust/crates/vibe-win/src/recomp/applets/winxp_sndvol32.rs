//! Reassembled Windows XP Volume Control (`sndvol32.exe`, 138752 bytes, x86, entry 0x89F5).
//!
//! All 7 `RT_DIALOG` templates (71 controls total), the `RT_MENU` tree (res ID 150),
//! the `RT_ACCELERATOR` table (res ID 401), and all 37 `RT_STRING` entries are embedded
//! verbatim from the authentic Windows XP PE `.rsrc` section.
//!
//! Control and message dispatch is reassembled from IDA Pro decompilation of:
//! - `sub_1004192` (`WinMain`: command-line flags `-d`/`-r`/`-s`/`-t`/`-x`, accelerator 401)
//! - `sub_1003FCE` (`SNDVOL32` hidden host `WndProc`: `WM_CREATE`, `WM_DESTROY`, `0x8066`, `0x8069`)
//! - `sub_1003C7D` (dialog template composer selecting `106` tray, `109`/`108` small, `101`/`102` normal)
//! - `DialogFunc` (`0x1003ADD`: main `DlgProc` for `WM_INITDIALOG`, `WM_COMMAND`, `WM_HSCROLL`/`WM_VSCROLL`)
//! - `sub_10030CE` + `sub_1001FAE` + `sub_10081F9` (menu and strip `WM_COMMAND` dispatch)
//! - `sub_10054D3` + `sub_1005209` (`IDD_PROPERTIES` = 107 `DlgProc`)
//! - `sub_1008011` + `sub_1007FCA` + `sub_1007E57` (`IDD_ADVANCED` = 110 `DlgProc`)

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "sndvol32.exe";
pub const PE_IMAGE_BYTES: usize = 138_752;
pub const PE_ENTRY_RVA: u32 = 0x89F5;

// Authentic sndvol32.exe WM_COMMAND menu and accelerator identifiers (Menu 150, Accel 401).
pub const IDM_EXIT: u32 = 5;
pub const IDM_ABOUT: u32 = 11;
pub const IDM_HELP_TOPICS: u32 = 19;
pub const IDM_PROPERTIES: u32 = 21;
pub const IDM_SMALLMODE: u32 = 22;
pub const IDM_ADVANCED: u32 = 24;

// Authentic sndvol32.exe menu and accelerator resource IDs.
pub const IDM_MAIN_MENU: u32 = 150;
pub const IDA_MAIN_ACCEL: u32 = 401;

// Authentic sndvol32.exe dialog resource IDs.
pub const IDD_MASTER_NORMAL: u32 = 101;
pub const IDD_LINE_NORMAL: u32 = 102;
pub const IDD_TRAY_VOLUME: u32 = 106;
pub const IDD_PROPERTIES: u32 = 107;
pub const IDD_LINE_SMALL: u32 = 108;
pub const IDD_MASTER_SMALL: u32 = 109;
pub const IDD_ADVANCED: u32 = 110;

// Base strip control IDs (strip N uses base 1000 * (N + 1) + offset, per sub_10030CE).
pub const IDC_MUTE: u32 = 1000;
pub const IDC_VOLUME: u32 = 1001;
pub const IDC_BALANCE: u32 = 1002;
pub const IDC_LINE_LABEL: u32 = 1004;
pub const IDC_VUMETER: u32 = 1005;
pub const IDC_TRAY_LABEL: u32 = 1010;
pub const IDC_TRAY_ICON: u32 = 1011;
pub const IDC_ADVANCED: u32 = 1022;
pub const IDC_SEPARATOR: u32 = 1023;
pub const IDC_SPEAKER_VOL: u32 = 1024;
pub const IDC_BALANCE_LABEL: u32 = 1025;
pub const IDC_BALANCE_LEFT_ICON: u32 = 1026;
pub const IDC_BALANCE_RIGHT_ICON: u32 = 1027;
pub const IDC_LINE_BALANCE_FMT: u32 = 1036;
pub const IDC_LINE_VOLUME_FMT: u32 = 1037;

// Properties dialog (IDD_PROPERTIES = 107) control IDs (sub_1005209).
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_PROP_MIXER_COMBO: u32 = 1012;
pub const IDC_PROP_PLAYBACK: u32 = 1013;
pub const IDC_PROP_RECORDING: u32 = 1014;
pub const IDC_PROP_OTHER: u32 = 1015;
pub const IDC_PROP_OTHER_COMBO: u32 = 1016;
pub const IDC_PROP_LINES_LIST: u32 = 1017;
pub const IDC_PROP_MIXER_LABEL: u32 = 1018;
pub const IDC_PROP_SHOW_LABEL: u32 = 1019;
pub const IDC_PROP_ADJUST_GROUP: u32 = 1020;

// Advanced Controls dialog (IDD_ADVANCED = 110) control IDs (sub_1007FCA / sub_1007E57).
pub const IDC_ADV_BASS: u32 = 1025;
pub const IDC_ADV_TREBLE: u32 = 1026;
pub const IDC_ADV_BASS_LOW: u32 = 1027;
pub const IDC_ADV_TREBLE_LOW: u32 = 1028;
pub const IDC_ADV_BASS_HIGH: u32 = 1029;
pub const IDC_ADV_TREBLE_HIGH: u32 = 1030;
pub const IDC_ADV_OTHER1: u32 = 1031;
pub const IDC_ADV_OTHER2: u32 = 1032;
pub const IDC_ADV_OTHER_DESC: u32 = 1033;
pub const IDC_ADV_TONE_GROUP: u32 = 1034;
pub const IDC_ADV_OTHER_GROUP: u32 = 1035;

// Authentic Param[7] style flags from WinMain (sub_1004192) and sub_1001FAE.
pub const FLAGS_TRAY_MODE: u32 = 0x0002;
pub const FLAGS_SMALL_MODE: u32 = 0x0020;
pub const FLAGS_NO_HELP: u32 = 0x0100;
pub const FLAGS_STATUSBAR: u32 = 0x0200;
pub const FLAGS_ADVANCED: u32 = 0x0800;
pub const FLAGS_TRAY_EXIT: u32 = 0x1002;

// Trackbar range used by sndvol32.exe (0..=500, per sub_10081F9 and sub_1007E57).
pub const TRACKBAR_MAX: u32 = 500;

pub const DLG_MASTER_NORMAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1026,
        class_name: "STATIC",
        text: "#301",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 13,
        y: 37,
        cx: 16,
        cy: 16,
    },
    RecompControlSpec {
        id: 1027,
        class_name: "STATIC",
        text: "#302",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 66,
        y: 37,
        cx: 16,
        cy: 16,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 4,
        y: 19,
        cx: 82,
        cy: 1,
    },
    RecompControlSpec {
        id: 1004,
        class_name: "STATIC",
        text: "Master",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 4,
        y: 7,
        cx: 49,
        cy: 8,
    },
    RecompControlSpec {
        id: 1025,
        class_name: "STATIC",
        text: "Balance:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 4,
        y: 25,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Volume:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 4,
        y: 58,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1036,
        class_name: "STATIC",
        text: "%s Balance:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 4,
        y: 25,
        cx: 35,
        cy: 8,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x50010401,
        ex_style: 0x00000000,
        x: 25,
        y: 35,
        cx: 40,
        cy: 17,
    },
    RecompControlSpec {
        id: 1024,
        class_name: "BUTTON",
        text: "&Speaker Volume...",
        style: 0x48012000,
        ex_style: 0x00000000,
        x: 4,
        y: 32,
        cx: 70,
        cy: 14,
    },
    RecompControlSpec {
        id: 1037,
        class_name: "STATIC",
        text: "%s Volume:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 4,
        y: 58,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x5001060B,
        ex_style: 0x00000000,
        x: 32,
        y: 67,
        cx: 30,
        cy: 56,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "mixctls_vumeter",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 51,
        y: 72,
        cx: 10,
        cy: 47,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "BUTTON",
        text: "&Mute all",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 4,
        y: 123,
        cx: 55,
        cy: 12,
    },
    RecompControlSpec {
        id: 1022,
        class_name: "BUTTON",
        text: "&Advanced",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 4,
        y: 138,
        cx: 80,
        cy: 14,
    },
    RecompControlSpec {
        id: 1023,
        class_name: "STATIC",
        text: "",
        style: 0x50000011,
        ex_style: 0x00000000,
        x: 91,
        y: 1,
        cx: 1,
        cy: 148,
    },
];

pub const DLG_MASTER_NORMAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MASTER_NORMAL,
    title: "Volume Control",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x10C90044,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 90,
    cy: 150,
    controls: DLG_MASTER_NORMAL_CONTROLS,
};

pub const DLG_LINE_NORMAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#301",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 5,
        y: 37,
        cx: 16,
        cy: 16,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#302",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 58,
        y: 37,
        cx: 16,
        cy: 16,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000010,
        ex_style: 0x00000000,
        x: 7,
        y: 19,
        cx: 73,
        cy: 1,
    },
    RecompControlSpec {
        id: 1004,
        class_name: "STATIC",
        text: "Line",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 49,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Balance:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 25,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Volume:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 58,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1036,
        class_name: "STATIC",
        text: "%s Balance:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 4625,
        y: 30,
        cx: 8,
        cy: 0,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x50010401,
        ex_style: 0x00000000,
        x: 17,
        y: 35,
        cx: 40,
        cy: 17,
    },
    RecompControlSpec {
        id: 1037,
        class_name: "STATIC",
        text: "%s Volume:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 7,
        y: 58,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x5001060B,
        ex_style: 0x00000000,
        x: 24,
        y: 67,
        cx: 25,
        cy: 56,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "mixctls_vumeter",
        text: "",
        style: 0x50000000,
        ex_style: 0x00000000,
        x: 41,
        y: 72,
        cx: 10,
        cy: 47,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "BUTTON",
        text: "&Mute",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 7,
        y: 123,
        cx: 55,
        cy: 12,
    },
    RecompControlSpec {
        id: 1022,
        class_name: "BUTTON",
        text: "&Advanced",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 7,
        y: 138,
        cx: 55,
        cy: 14,
    },
    RecompControlSpec {
        id: 1023,
        class_name: "STATIC",
        text: "",
        style: 0x50000011,
        ex_style: 0x00000000,
        x: 71,
        y: 25,
        cx: 1,
        cy: 128,
    },
];

pub const DLG_LINE_NORMAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LINE_NORMAL,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x10C90044,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 70,
    cy: 150,
    controls: DLG_LINE_NORMAL_CONTROLS,
};

pub const DLG_TRAY_VOLUME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1010,
        class_name: "STATIC",
        text: "Volume",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 0,
        y: 4,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: 1011,
        class_name: "STATIC",
        text: "",
        style: 0x5000000E,
        ex_style: 0x00000000,
        x: 5,
        y: 19,
        cx: 7,
        cy: 45,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x5001061A,
        ex_style: 0x00000000,
        x: 16,
        y: 15,
        cx: 20,
        cy: 50,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "BUTTON",
        text: "&Mute",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 4,
        y: 70,
        cx: 60,
        cy: 8,
    },
];

pub const DLG_TRAY_VOLUME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TRAY_VOLUME,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x800000C4,
    ex_style: 0x00000080,
    x: 0,
    y: 0,
    cx: 50,
    cy: 80,
    controls: DLG_TRAY_VOLUME_CONTROLS,
};

pub const DLG_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1018,
        class_name: "STATIC",
        text: "&Mixer device:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 8,
        cx: 48,
        cy: 9,
    },
    RecompControlSpec {
        id: 1012,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50210303,
        ex_style: 0x00000000,
        x: 55,
        y: 8,
        cx: 162,
        cy: 80,
    },
    RecompControlSpec {
        id: 1020,
        class_name: "BUTTON",
        text: "Adjust volume for",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 25,
        cx: 211,
        cy: 77,
    },
    RecompControlSpec {
        id: 1013,
        class_name: "BUTTON",
        text: "&Playback",
        style: 0x50030009,
        ex_style: 0x00000000,
        x: 13,
        y: 43,
        cx: 47,
        cy: 8,
    },
    RecompControlSpec {
        id: 1014,
        class_name: "BUTTON",
        text: "&Recording",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 13,
        y: 61,
        cx: 47,
        cy: 8,
    },
    RecompControlSpec {
        id: 1015,
        class_name: "BUTTON",
        text: "&Other",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 13,
        y: 80,
        cx: 42,
        cy: 8,
    },
    RecompControlSpec {
        id: 1016,
        class_name: "COMBOBOX",
        text: "",
        style: 0x50230203,
        ex_style: 0x00000000,
        x: 55,
        y: 80,
        cx: 155,
        cy: 50,
    },
    RecompControlSpec {
        id: 1019,
        class_name: "STATIC",
        text: "Show the following volume controls:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 109,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 1017,
        class_name: "SysListView32",
        text: "",
        style: 0x50814001,
        ex_style: 0x00000000,
        x: 7,
        y: 122,
        cx: 211,
        cy: 96,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 114,
        y: 226,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 168,
        y: 226,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPERTIES,
    title: "Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C4,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 224,
    cy: 250,
    controls: DLG_PROPERTIES_CONTROLS,
};

pub const DLG_LINE_SMALL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1004,
        class_name: "STATIC",
        text: "Volume",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 2,
        y: 3,
        cx: 39,
        cy: 8,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x50010401,
        ex_style: 0x00000000,
        x: 2,
        y: 12,
        cx: 39,
        cy: 18,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x5001060B,
        ex_style: 0x00000000,
        x: 8,
        y: 30,
        cx: 30,
        cy: 50,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "BUTTON",
        text: "&Mute",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 3,
        y: 85,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000011,
        ex_style: 0x00000000,
        x: 42,
        y: 1,
        cx: 1,
        cy: 100,
    },
];

pub const DLG_LINE_SMALL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LINE_SMALL,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x10C90044,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 42,
    cy: 100,
    controls: DLG_LINE_SMALL_CONTROLS,
};

pub const DLG_MASTER_SMALL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1004,
        class_name: "STATIC",
        text: "Volume",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 4,
        y: 3,
        cx: 35,
        cy: 8,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x50010401,
        ex_style: 0x00000000,
        x: 2,
        y: 12,
        cx: 39,
        cy: 18,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x5001060B,
        ex_style: 0x00000000,
        x: 8,
        y: 30,
        cx: 30,
        cy: 50,
    },
    RecompControlSpec {
        id: 1000,
        class_name: "BUTTON",
        text: "&Mute all",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 2,
        y: 85,
        cx: 42,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x50000011,
        ex_style: 0x00000000,
        x: 45,
        y: 1,
        cx: 1,
        cy: 100,
    },
];

pub const DLG_MASTER_SMALL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MASTER_SMALL,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x10C90044,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 45,
    cy: 100,
    controls: DLG_MASTER_SMALL_CONTROLS,
};

pub const DLG_ADVANCED_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#300",
        style: 0x50000003,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 32,
        cy: 32,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "These settings can be used to make fine adjustments to your audio.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 44,
        y: 7,
        cx: 200,
        cy: 32,
    },
    RecompControlSpec {
        id: 1034,
        class_name: "BUTTON",
        text: "Tone Controls",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 33,
        cx: 240,
        cy: 80,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "These settings control how the tone of your audio sounds.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 17,
        y: 48,
        cx: 200,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Bass:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 17,
        y: 62,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: 1027,
        class_name: "STATIC",
        text: "Low",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 77,
        y: 62,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 1029,
        class_name: "STATIC",
        text: "High",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 182,
        y: 62,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 1025,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x50010401,
        ex_style: 0x00000000,
        x: 97,
        y: 62,
        cx: 80,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "&Treble:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 17,
        y: 90,
        cx: 50,
        cy: 8,
    },
    RecompControlSpec {
        id: 1028,
        class_name: "STATIC",
        text: "Low",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 77,
        y: 90,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 1030,
        class_name: "STATIC",
        text: "High",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 182,
        y: 90,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 1026,
        class_name: "msctls_trackbar32",
        text: "",
        style: 0x50010401,
        ex_style: 0x00000000,
        x: 97,
        y: 90,
        cx: 80,
        cy: 20,
    },
    RecompControlSpec {
        id: 1035,
        class_name: "BUTTON",
        text: "Other Controls",
        style: 0x40000007,
        ex_style: 0x00000000,
        x: 7,
        y: 119,
        cx: 240,
        cy: 66,
    },
    RecompControlSpec {
        id: 1033,
        class_name: "STATIC",
        text: "These settings make other changes to how your audio sounds.  See your hardware documentation for details.",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 17,
        y: 135,
        cx: 220,
        cy: 28,
    },
    RecompControlSpec {
        id: 1031,
        class_name: "BUTTON",
        text: "&1  ",
        style: 0x40010003,
        ex_style: 0x00000000,
        x: 17,
        y: 159,
        cx: 220,
        cy: 14,
    },
    RecompControlSpec {
        id: 1032,
        class_name: "BUTTON",
        text: "&2  ",
        style: 0x40010003,
        ex_style: 0x00000000,
        x: 17,
        y: 174,
        cx: 220,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Close",
        style: 0x50030001,
        ex_style: 0x00000000,
        x: 197,
        y: 120,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ADVANCED: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADVANCED,
    title: "Advanced Controls for Volume Control",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C7E0C4,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 255,
    cy: 140,
    controls: DLG_ADVANCED_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MASTER_NORMAL,
    &DLG_LINE_NORMAL,
    &DLG_TRAY_VOLUME,
    &DLG_PROPERTIES,
    &DLG_LINE_SMALL,
    &DLG_MASTER_SMALL,
    &DLG_ADVANCED,
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

// Authentic RT_MENU (res ID 150).
pub const MENU_MAIN_OPTIONS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_PROPERTIES,
        flags: 0,
        text: "P&roperties",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ADVANCED,
        flags: 0,
        text: "&Advanced Controls",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_EXIT,
        flags: 128,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_MAIN_HELP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_TOPICS,
        flags: 0,
        text: "&Help Topics",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_ABOUT,
        flags: 128,
        text: "&About Volume Control",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "O&ptions",
        children: MENU_MAIN_OPTIONS,
    },
    RecompMenuItem {
        id: 0,
        flags: 144,
        text: "&Help",
        children: MENU_MAIN_HELP,
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[(IDM_MAIN_MENU, MENU_MAIN)];

// Authentic RT_ACCELERATOR (res ID 401 = 0x191).
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel {
        virt: 0,
        key: 19, // Ctrl+S -> Small mode toggle
        cmd: 22,
    },
    RecompAccel {
        virt: 129,
        key: 112, // VK_F1 -> Help Topics
        cmd: 19,
    },
];

// Authentic RT_STRING entries (37 entries).
pub const STRINGS: &[(u32, &str)] = &[
    (201, "Volume Control for %s"),
    (202, "Volume"),
    (203, "Volume Control"),
    (204, "Master"),
    (205, "Volume"),
    (206, "Recording"),
    (207, "Undefined"),
    (208, "Digital"),
    (209, "Line"),
    (210, "Monitor"),
    (211, "Speakers"),
    (212, "Headphones"),
    (213, "Telephone"),
    (214, "Audio Input"),
    (215, "Voice Input"),
    (217, "Microphone"),
    (218, "MIDI Music"),
    (219, "Compact Disc"),
    (220, "PC Speaker"),
    (221, "Audio Output"),
    (222, "Auxiliary"),
    (223, "Analog"),
    (224, "Sound Blaster"),
    (225, "Audio"),
    (226, "Audio"),
    (
        227,
        "There are no active mixer devices available. To install mixer devices, go to Control Panel, click Printers and Other Hardware, and then click Add Hardware.\n\nThis program will now close.",
    ),
    (228, "sndvol32.hlp"),
    (229, "sndvol32.chm"),
    (230, "Other System Volume Controls"),
    (231, "&Select"),
    (
        232,
        "There is a problem with your sound hardware. To install mixer devices, go to Control Panel, click Printers and Other Hardware, and then click Add Hardware.",
    ),
    (233, "0=rtl"),
    (234, "Advanced Controls for %s"),
    (235, "&1  %s"),
    (236, "&2  %s"),
    (237, "&Recording Levels..."),
    (238, "&Levels..."),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

/// Destination mode in Properties (`IDD_PROPERTIES`, `sub_1005209`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MixerMode {
    Playback,
    Recording,
    Other,
}

/// One mixer strip (Master or Line) managed by `sndvol32.exe`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MixerStrip {
    pub name: String,
    pub visible: bool,
    /// Vertical trackbar position in `0..=500` (0 = max volume, 500 = min volume).
    pub volume_pos: u32,
    /// Balance trackbar position in `0..=64` (32 = center).
    pub balance_pos: u32,
    /// Playback mute or Recording exclusive select state.
    pub muted_or_selected: bool,
    pub supports_advanced: bool,
    /// Tone sliders in `0..=500` (`sub_1007E57`).
    pub bass_pos: u32,
    pub treble_pos: u32,
    pub other1_checked: bool,
    pub other2_checked: bool,
}

impl MixerStrip {
    pub fn new(name: impl Into<String>, supports_advanced: bool) -> Self {
        Self {
            name: name.into(),
            visible: true,
            volume_pos: 125, // 75% volume
            balance_pos: 32,
            muted_or_selected: false,
            supports_advanced,
            bass_pos: 250,
            treble_pos: 250,
            other1_checked: false,
            other2_checked: false,
        }
    }

    /// Exact volume scaling from `sub_10081F9`:
    /// `(32_767_750 - 0xFFFF * pos) / 500`, mapping `0..=500` to `65535..=0`.
    pub fn mixer_volume_u16(&self) -> u16 {
        let pos = self.volume_pos.min(TRACKBAR_MAX);
        ((32_767_750u32.saturating_sub(0xFFFFu32 * pos)) / TRACKBAR_MAX) as u16
    }

    /// Exact tone scaling from `sub_1007E57`:
    /// `(0xFFFF * pos + 250) / 500`, mapping `0..=500` to `0..=65535`.
    pub fn mixer_bass_u16(&self) -> u16 {
        let pos = self.bass_pos.min(TRACKBAR_MAX);
        ((0xFFFFu32 * pos + 250) / TRACKBAR_MAX) as u16
    }

    /// Exact treble scaling from `sub_1007E57`.
    pub fn mixer_treble_u16(&self) -> u16 {
        let pos = self.treble_pos.min(TRACKBAR_MAX);
        ((0xFFFFu32 * pos + 250) / TRACKBAR_MAX) as u16
    }
}

/// Parsed `WinMain` command-line flags (`sub_1004192`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CmdLineOptions {
    pub device_id: Option<u32>,
    pub recording: bool,
    pub style_flags: u32,
}

/// Active pointer drag target inside the Volume Control mixer client area.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SndVolDrag {
    Volume(usize),
    Balance(usize),
}

/// Live reassembled Windows XP `sndvol32.exe` session state.
#[derive(Clone, Debug)]
pub struct WinXpSndVol32Recomp {
    pub root_hwnd: u32,
    pub style_flags: u32,
    pub device_id: u32,
    pub device_name: String,
    pub mode: MixerMode,
    pub pending_mode: MixerMode,
    pub strips: Vec<MixerStrip>,
    pub active_advanced_strip: usize,
    pub main_tree: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub closed: bool,
    pub about_shown: bool,
    pub help_requested: bool,
    pub speaker_volume_opened: bool,
    pub focused_strip: usize,
    pub dragging: Option<SndVolDrag>,
    pub meter_tick: u32,
}

impl Default for WinXpSndVol32Recomp {
    fn default() -> Self {
        Self::from_cmdline("")
    }
}

impl WinXpSndVol32Recomp {
    /// Parses `sndvol32.exe` command-line switches matching `sub_1004192` (`WinMain`).
    pub fn parse_cmdline(cmdline: &str) -> CmdLineOptions {
        let mut opts = CmdLineOptions::default();
        let bytes = cmdline.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'-' || bytes[i] == b'/' {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                match bytes[i] {
                    b'd' | b'D' => {
                        i += 1;
                        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                            i += 1;
                        }
                        let start = i;
                        while i < bytes.len() && bytes[i].is_ascii_digit() {
                            i += 1;
                        }
                        if start < i {
                            if let Ok(id) = cmdline[start..i].parse::<u32>() {
                                opts.device_id = Some(id);
                            }
                        }
                        continue;
                    }
                    b'r' | b'R' => opts.recording = true,
                    b's' | b'S' => opts.style_flags |= FLAGS_SMALL_MODE,
                    b't' | b'T' => opts.style_flags |= FLAGS_TRAY_MODE,
                    b'x' | b'X' => opts.style_flags |= FLAGS_TRAY_EXIT,
                    _ => {}
                }
            }
            i += 1;
        }
        opts
    }

    /// Creates a new `sndvol32.exe` instance from a command line (`WinMain` `sub_1004192`).
    pub fn from_cmdline(cmdline: &str) -> Self {
        let opts = Self::parse_cmdline(cmdline);
        let mut style_flags = opts.style_flags;
        if (style_flags & FLAGS_TRAY_MODE) == 0 && (style_flags & FLAGS_SMALL_MODE) == 0 {
            style_flags |= FLAGS_STATUSBAR;
        }
        let mode = if opts.recording {
            MixerMode::Recording
        } else {
            MixerMode::Playback
        };
        let strips = vec![
            MixerStrip::new(load_string(203).unwrap_or("Volume Control"), true),
            MixerStrip::new("Wave", false),
            MixerStrip::new("SW Synth", false),
            MixerStrip::new(load_string(219).unwrap_or("Compact Disc"), false),
            MixerStrip::new(load_string(217).unwrap_or("Microphone"), true),
        ];
        let mut app = Self {
            root_hwnd: 0x0003_0000,
            style_flags,
            device_id: opts.device_id.unwrap_or(0),
            device_name: load_string(224).unwrap_or("Sound Blaster").to_string(),
            mode,
            pending_mode: mode,
            strips,
            active_advanced_strip: 0,
            main_tree: RecompDialogTree::from_spec(
                &DLG_MASTER_NORMAL,
                0x0003_0000,
                DialogBaseUnits::MS_SHELL_DLG_8,
            ),
            active_dialog: None,
            closed: false,
            about_shown: false,
            help_requested: false,
            speaker_volume_opened: false,
            focused_strip: 0,
            dragging: None,
            meter_tick: 0,
        };
        app.rebuild_main_tree();
        app
    }

    /// Selects the active main dialog template matching `sub_1003C7D`.
    pub fn active_main_template_id(&self) -> u32 {
        if (self.style_flags & FLAGS_TRAY_MODE) != 0 {
            IDD_TRAY_VOLUME
        } else if (self.style_flags & FLAGS_SMALL_MODE) != 0 {
            IDD_MASTER_SMALL
        } else {
            IDD_MASTER_NORMAL
        }
    }

    /// Rebuilds `main_tree` in exact `DLGTEMPLATE` HWND order and syncs live state.
    pub fn rebuild_main_tree(&mut self) {
        let spec = dialog_by_id(self.active_main_template_id()).unwrap_or(&DLG_MASTER_NORMAL);
        let mut tree =
            RecompDialogTree::from_spec(spec, self.root_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        if self.mode == MixerMode::Recording && spec.res_id == IDD_MASTER_NORMAL {
            tree.title = format!("{} Control", load_string(206).unwrap_or("Recording"));
        }
        if let Some(master) = self.strips.first() {
            let show_adv = (self.style_flags & FLAGS_ADVANCED) != 0
                && (self.style_flags & FLAGS_SMALL_MODE) == 0
                && master.supports_advanced;
            for child in &mut tree.children {
                match child.control_id {
                    IDC_MUTE => {
                        child.checked = master.muted_or_selected;
                        if self.mode == MixerMode::Recording {
                            child.text = load_string(231).unwrap_or("&Select").to_string();
                        }
                    }
                    IDC_ADVANCED => {
                        child.visible = show_adv;
                    }
                    _ => {}
                }
            }
        }
        self.main_tree = tree;
    }

    /// Instantiates any of the 7 PE dialog templates in exact `DLGTEMPLATE` HWND order.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_by_id(res_id)?;
        let mut tree = RecompDialogTree::from_spec(
            spec,
            self.root_hwnd + 0x1000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        match res_id {
            IDD_PROPERTIES => {
                self.pending_mode = self.mode;
                self.sync_properties_tree(&mut tree);
            }
            IDD_ADVANCED => {
                self.sync_advanced_tree(&mut tree);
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

    pub fn close_active_dialog(&mut self) {
        self.active_dialog = None;
    }

    fn sync_properties_tree(&self, tree: &mut RecompDialogTree) {
        for child in &mut tree.children {
            match child.control_id {
                IDC_PROP_MIXER_COMBO => child.text = self.device_name.clone(),
                IDC_PROP_PLAYBACK => child.checked = self.pending_mode == MixerMode::Playback,
                IDC_PROP_RECORDING => child.checked = self.pending_mode == MixerMode::Recording,
                IDC_PROP_OTHER => child.checked = self.pending_mode == MixerMode::Other,
                IDC_PROP_OTHER_COMBO => child.enabled = self.pending_mode == MixerMode::Other,
                _ => {}
            }
        }
    }

    fn sync_advanced_tree(&self, tree: &mut RecompDialogTree) {
        if let Some(strip) = self.strips.get(self.active_advanced_strip) {
            let fmt = load_string(234).unwrap_or("Advanced Controls for %s");
            tree.title = fmt.replace("%s", &strip.name);
            for child in &mut tree.children {
                match child.control_id {
                    IDC_ADV_OTHER1 => child.checked = strip.other1_checked,
                    IDC_ADV_OTHER2 => child.checked = strip.other2_checked,
                    _ => {}
                }
            }
        }
    }

    /// Dispatches `WM_COMMAND` to the active modal dialog (`sub_1005209` / `sub_1007FCA`)
    /// or to the main dialog (`sub_10030CE` -> `sub_1001FAE` / `sub_10081F9`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        if let Some(dlg_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) {
            return match dlg_id {
                IDD_PROPERTIES => self.properties_wm_command(cmd_id),
                IDD_ADVANCED => self.advanced_wm_command(cmd_id),
                _ => {
                    if cmd_id == IDOK || cmd_id == IDCANCEL {
                        self.active_dialog = None;
                        true
                    } else {
                        false
                    }
                }
            };
        }

        // Menu commands (sub_1001FAE).
        match cmd_id {
            IDM_EXIT => {
                self.closed = true;
                return true;
            }
            IDM_ABOUT => {
                self.about_shown = true;
                return true;
            }
            IDM_HELP_TOPICS => {
                self.help_requested = true;
                return true;
            }
            IDM_PROPERTIES => {
                self.open_dialog(IDD_PROPERTIES);
                return true;
            }
            IDM_SMALLMODE => {
                if (self.style_flags & FLAGS_TRAY_MODE) == 0 {
                    self.style_flags ^= FLAGS_SMALL_MODE;
                    if (self.style_flags & FLAGS_SMALL_MODE) != 0 {
                        self.style_flags &= !FLAGS_STATUSBAR;
                    } else {
                        self.style_flags |= FLAGS_STATUSBAR;
                    }
                    self.rebuild_main_tree();
                }
                return true;
            }
            IDM_ADVANCED => {
                self.style_flags ^= FLAGS_ADVANCED;
                self.rebuild_main_tree();
                return true;
            }
            _ => {}
        }

        // Strip control commands (sub_10030CE: strip_idx = id / 1000 - 1, offset = id % 1000).
        if cmd_id >= 1000 {
            let strip_idx = (cmd_id / 1000).saturating_sub(1) as usize;
            let offset = cmd_id % 1000;
            if strip_idx < self.strips.len() {
                match offset {
                    0 => {
                        // IDC_MUTE (a4 = 2 in sub_10081F9).
                        if self.mode == MixerMode::Recording {
                            for (i, s) in self.strips.iter_mut().enumerate() {
                                s.muted_or_selected = i == strip_idx;
                            }
                        } else {
                            self.strips[strip_idx].muted_or_selected =
                                !self.strips[strip_idx].muted_or_selected;
                        }
                        self.rebuild_main_tree();
                        return true;
                    }
                    22 => {
                        // IDC_ADVANCED (a4 = 4 in sub_10081F9 -> sub_10080C6).
                        if (self.style_flags & FLAGS_ADVANCED) != 0
                            && (self.style_flags & FLAGS_SMALL_MODE) == 0
                            && self.strips[strip_idx].supports_advanced
                        {
                            self.active_advanced_strip = strip_idx;
                            self.open_dialog(IDD_ADVANCED);
                            return true;
                        }
                    }
                    24 => {
                        // IDC_SPEAKER_VOL (a4 = 5 in sub_10081F9 -> sub_1008104).
                        self.speaker_volume_opened = true;
                        return true;
                    }
                    _ => {}
                }
            }
        }
        false
    }

    /// Properties dialog `WM_COMMAND` (`sub_1005209`).
    fn properties_wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDOK => {
                self.mode = self.pending_mode;
                self.active_dialog = None;
                self.rebuild_main_tree();
                true
            }
            IDCANCEL => {
                self.pending_mode = self.mode;
                self.active_dialog = None;
                true
            }
            IDC_PROP_PLAYBACK => {
                self.pending_mode = MixerMode::Playback;
                if let Some(mut tree) = self.active_dialog.take() {
                    self.sync_properties_tree(&mut tree);
                    self.active_dialog = Some(tree);
                }
                true
            }
            IDC_PROP_RECORDING => {
                self.pending_mode = MixerMode::Recording;
                if let Some(mut tree) = self.active_dialog.take() {
                    self.sync_properties_tree(&mut tree);
                    self.active_dialog = Some(tree);
                }
                true
            }
            IDC_PROP_OTHER => {
                self.pending_mode = MixerMode::Other;
                if let Some(mut tree) = self.active_dialog.take() {
                    self.sync_properties_tree(&mut tree);
                    self.active_dialog = Some(tree);
                }
                true
            }
            _ => false,
        }
    }

    /// Advanced Controls dialog `WM_COMMAND` (`sub_1007FCA`).
    fn advanced_wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDOK | IDCANCEL => {
                self.active_dialog = None;
                true
            }
            IDC_ADV_OTHER1 => {
                if let Some(strip) = self.strips.get_mut(self.active_advanced_strip) {
                    strip.other1_checked = !strip.other1_checked;
                }
                if let Some(mut tree) = self.active_dialog.take() {
                    self.sync_advanced_tree(&mut tree);
                    self.active_dialog = Some(tree);
                }
                true
            }
            IDC_ADV_OTHER2 => {
                if let Some(strip) = self.strips.get_mut(self.active_advanced_strip) {
                    strip.other2_checked = !strip.other2_checked;
                }
                if let Some(mut tree) = self.active_dialog.take() {
                    self.sync_advanced_tree(&mut tree);
                    self.active_dialog = Some(tree);
                }
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_HSCROLL` / `WM_VSCROLL` (`sub_10025E9` / `sub_1007E57`).
    pub fn wm_scroll(&mut self, ctrl_id: u32, pos: u32) -> bool {
        if let Some(dlg) = &self.active_dialog {
            if dlg.dialog_res_id == IDD_ADVANCED {
                if let Some(strip) = self.strips.get_mut(self.active_advanced_strip) {
                    match ctrl_id {
                        IDC_ADV_BASS => {
                            strip.bass_pos = pos.min(TRACKBAR_MAX);
                            return true;
                        }
                        IDC_ADV_TREBLE => {
                            strip.treble_pos = pos.min(TRACKBAR_MAX);
                            return true;
                        }
                        _ => return false,
                    }
                }
            }
            return false;
        }

        if ctrl_id >= 1000 {
            let strip_idx = (ctrl_id / 1000).saturating_sub(1) as usize;
            let offset = ctrl_id % 1000;
            if let Some(strip) = self.strips.get_mut(strip_idx) {
                match offset {
                    1 => {
                        strip.volume_pos = pos.min(TRACKBAR_MAX);
                        return true;
                    }
                    2 => {
                        strip.balance_pos = pos.min(64);
                        return true;
                    }
                    _ => {}
                }
            }
        }
        false
    }

    /// Translates a Win32 accelerator key using `ACCEL_MAIN` (`401`).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Advances the VU peak meter animation tick.
    pub fn tick(&mut self) -> bool {
        self.meter_tick = self.meter_tick.wrapping_add(1);
        true
    }

    /// Returns indices of currently visible mixer strips.
    pub fn visible_strip_indices(&self) -> Vec<usize> {
        let mut out: Vec<usize> = self
            .strips
            .iter()
            .enumerate()
            .filter(|(_, s)| s.visible)
            .map(|(i, _)| i)
            .collect();
        if out.is_empty() && !self.strips.is_empty() {
            out.push(0);
        }
        out
    }

    /// Returns `(x, y, w, h)` of visible strip `vis_idx` in client coordinates.
    pub fn strip_rect(&self, vis_idx: usize, width: u32, height: u32) -> (i32, i32, i32, i32) {
        let count = self.visible_strip_indices().len().max(1) as i32;
        let top = if (self.style_flags & FLAGS_SMALL_MODE) != 0 { 4 } else { 24 };
        let bottom_pad = if (self.style_flags & FLAGS_STATUSBAR) != 0 { 22 } else { 4 };
        let strip_w = ((width as i32) / count).max(64);
        let strip_h = (height as i32 - top - bottom_pad).max(120);
        ((vis_idx as i32) * strip_w, top, strip_w, strip_h)
    }

    /// Returns `(x, y, w, h)` of the horizontal Balance trackbar for visible strip `vis_idx`.
    pub fn balance_track_rect(&self, vis_idx: usize, width: u32, height: u32) -> (i32, i32, i32, i32) {
        let (sx, sy, sw, _) = self.strip_rect(vis_idx, width, height);
        (sx + 12, sy + 36, (sw - 24).max(24), 14)
    }

    /// Returns `(x, y, w, h)` of the vertical Volume trackbar for visible strip `vis_idx`.
    pub fn volume_track_rect(&self, vis_idx: usize, width: u32, height: u32) -> (i32, i32, i32, i32) {
        let (sx, sy, sw, sh) = self.strip_rect(vis_idx, width, height);
        let track_top = sy + 68;
        let reserved_bottom = if (self.style_flags & FLAGS_ADVANCED) != 0 { 60 } else { 36 };
        let track_h = (sh - 68 - reserved_bottom).max(40);
        let track_x = sx + (sw / 2) - 10;
        (track_x, track_top, 20, track_h)
    }

    /// Returns `(x, y, w, h)` of the Mute/Select checkbox row for visible strip `vis_idx`.
    pub fn mute_checkbox_rect(&self, vis_idx: usize, width: u32, height: u32) -> (i32, i32, i32, i32) {
        let (sx, sy, sw, sh) = self.strip_rect(vis_idx, width, height);
        let y = if (self.style_flags & FLAGS_ADVANCED) != 0 {
            sy + sh - 52
        } else {
            sy + sh - 28
        };
        (sx + 8, y, (sw - 16).max(32), 18)
    }

    /// Returns `(x, y, w, h)` of the Advanced button for visible strip `vis_idx`.
    pub fn advanced_button_rect(&self, vis_idx: usize, width: u32, height: u32) -> (i32, i32, i32, i32) {
        let (sx, sy, sw, sh) = self.strip_rect(vis_idx, width, height);
        (sx + 10, sy + sh - 28, (sw - 20).max(44), 22)
    }

    fn apply_volume_pixel(&mut self, strip_idx: usize, vis_idx: usize, y: i32, width: u32, height: u32) -> bool {
        let (_, ty, _, th) = self.volume_track_rect(vis_idx, width, height);
        if th <= 0 {
            return false;
        }
        let rel = (y - ty).clamp(0, th) as u32;
        let pos = (rel * TRACKBAR_MAX) / (th as u32);
        let ctrl_id = ((strip_idx as u32) + 1) * 1000 + 1;
        self.wm_scroll(ctrl_id, pos)
    }

    fn apply_balance_pixel(&mut self, strip_idx: usize, vis_idx: usize, x: i32, width: u32, height: u32) -> bool {
        let (bx, _, bw, _) = self.balance_track_rect(vis_idx, width, height);
        if bw <= 0 {
            return false;
        }
        let rel = (x - bx).clamp(0, bw) as u32;
        let pos = (rel * 64) / (bw as u32);
        let ctrl_id = ((strip_idx as u32) + 1) * 1000 + 2;
        self.wm_scroll(ctrl_id, pos)
    }

    /// Handles a left mouse button press on menu items, sliders, mute checkboxes, or Advanced buttons.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.active_dialog.is_some() {
            return false;
        }
        if (self.style_flags & FLAGS_SMALL_MODE) == 0 && y >= 0 && y < 20 {
            if x >= 4 && x < 62 {
                return self.wm_command(IDM_PROPERTIES);
            }
            if x >= 62 && x < 108 {
                return self.wm_command(IDM_HELP_TOPICS);
            }
        }
        let visible = self.visible_strip_indices();
        for (vis_idx, &strip_idx) in visible.iter().enumerate() {
            let (sx, sy, sw, sh) = self.strip_rect(vis_idx, width, height);
            if x < sx || x >= sx + sw || y < sy || y >= sy + sh {
                continue;
            }
            self.focused_strip = strip_idx;

            let (bx, by, bw, bh) = self.balance_track_rect(vis_idx, width, height);
            if x >= bx - 2 && x <= bx + bw + 2 && y >= by - 2 && y <= by + bh + 2 {
                self.dragging = Some(SndVolDrag::Balance(strip_idx));
                return self.apply_balance_pixel(strip_idx, vis_idx, x, width, height);
            }

            let (vx, vy, vw, vh) = self.volume_track_rect(vis_idx, width, height);
            if x >= vx - 4 && x <= vx + vw + 4 && y >= vy - 4 && y <= vy + vh + 4 {
                self.dragging = Some(SndVolDrag::Volume(strip_idx));
                return self.apply_volume_pixel(strip_idx, vis_idx, y, width, height);
            }

            let (mx, my, mw, mh) = self.mute_checkbox_rect(vis_idx, width, height);
            if x >= mx && x < mx + mw && y >= my && y < my + mh {
                let ctrl_id = ((strip_idx as u32) + 1) * 1000;
                return self.wm_command(ctrl_id);
            }

            if (self.style_flags & FLAGS_ADVANCED) != 0
                && self.strips.get(strip_idx).map(|s| s.supports_advanced).unwrap_or(false)
            {
                let (ax, ay, aw, ah) = self.advanced_button_rect(vis_idx, width, height);
                if x >= ax && x < ax + aw && y >= ay && y < ay + ah {
                    let ctrl_id = ((strip_idx as u32) + 1) * 1000 + 22;
                    return self.wm_command(ctrl_id);
                }
            }
            return true;
        }
        false
    }

    /// Handles pointer movement while dragging a volume or balance slider thumb.
    pub fn wm_mousemove(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let Some(drag) = self.dragging else {
            return false;
        };
        let visible = self.visible_strip_indices();
        match drag {
            SndVolDrag::Volume(strip_idx) => {
                if let Some(vis_idx) = visible.iter().position(|&i| i == strip_idx) {
                    return self.apply_volume_pixel(strip_idx, vis_idx, y, width, height);
                }
            }
            SndVolDrag::Balance(strip_idx) => {
                if let Some(vis_idx) = visible.iter().position(|&i| i == strip_idx) {
                    return self.apply_balance_pixel(strip_idx, vis_idx, x, width, height);
                }
            }
        }
        false
    }

    /// Ends any active slider drag.
    pub fn wm_lbuttonup(&mut self) -> bool {
        self.dragging.take().is_some()
    }

    /// Handles keyboard navigation and volume/mute shortcuts (`Left`/`Right`/`Up`/`Down`/`PgUp`/`PgDn`/`M`/`S`/`A`/`Esc`).
    pub fn wm_keydown(&mut self, vk: u32) -> bool {
        if self.active_dialog.is_some() {
            if vk == 0x1B {
                return self.wm_command(IDCANCEL);
            }
            if vk == 0x0D {
                return self.wm_command(IDOK);
            }
            return false;
        }
        let visible = self.visible_strip_indices();
        if visible.is_empty() {
            return false;
        }
        let cur_vis = visible
            .iter()
            .position(|&i| i == self.focused_strip)
            .unwrap_or(0);
        let strip_idx = visible[cur_vis];
        let ctrl_base = ((strip_idx as u32) + 1) * 1000;
        match vk {
            0x25 => {
                // VK_LEFT
                let prev = cur_vis.saturating_sub(1);
                self.focused_strip = visible[prev];
                true
            }
            0x27 => {
                // VK_RIGHT
                let next = (cur_vis + 1).min(visible.len() - 1);
                self.focused_strip = visible[next];
                true
            }
            0x26 => {
                // VK_UP -> louder (lower trackbar pos)
                let cur = self.strips[strip_idx].volume_pos;
                self.wm_scroll(ctrl_base + 1, cur.saturating_sub(25))
            }
            0x28 => {
                // VK_DOWN -> quieter (higher trackbar pos)
                let cur = self.strips[strip_idx].volume_pos;
                self.wm_scroll(ctrl_base + 1, (cur + 25).min(TRACKBAR_MAX))
            }
            0x21 => {
                // VK_PRIOR (Page Up)
                let cur = self.strips[strip_idx].volume_pos;
                self.wm_scroll(ctrl_base + 1, cur.saturating_sub(100))
            }
            0x22 => {
                // VK_NEXT (Page Down)
                let cur = self.strips[strip_idx].volume_pos;
                self.wm_scroll(ctrl_base + 1, (cur + 100).min(TRACKBAR_MAX))
            }
            0x4D => self.wm_command(ctrl_base),          // 'M' -> Mute / Select
            0x53 => self.wm_command(IDM_SMALLMODE),      // 'S' -> Small Mode
            0x41 => self.wm_command(IDM_ADVANCED),       // 'A' -> Advanced Controls
            _ => false,
        }
    }

    /// Renders either the active modal dialog or the interactive multi-strip Volume Control surface to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, bg);
        }
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_shadow = [0x80, 0x80, 0x80, 0xFF];
        let c_dark = [0x40, 0x40, 0x40, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_accent = [0x0A, 0x24, 0x6A, 0xFF];

        // 1. Classic menu bar (hidden in Small Mode).
        if (self.style_flags & FLAGS_SMALL_MODE) == 0 {
            sndvol_fill_rect(&mut buf, w, h, 0, 0, w as i32, 20, bg);
            sndvol_fill_rect(&mut buf, w, h, 0, 19, w as i32, 1, c_shadow);
            sndvol_fill_rect(&mut buf, w, h, 0, 20, w as i32, 1, c_white);
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                8,
                4,
                "Options",
                c_black,
                crate::ported::text_render::TextStyle::regular(11.0),
                64,
            );
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                66,
                4,
                "Help",
                c_black,
                crate::ported::text_render::TextStyle::regular(11.0),
                110,
            );
        }

        // 2. Mixer strips.
        let visible = self.visible_strip_indices();
        for (vis_idx, &strip_idx) in visible.iter().enumerate() {
            let strip = &self.strips[strip_idx];
            let (sx, sy, sw, sh) = self.strip_rect(vis_idx, width, height);

            // Etched vertical divider between strips.
            if vis_idx > 0 {
                sndvol_fill_rect(&mut buf, w, h, sx, sy + 2, 1, sh - 4, c_shadow);
                sndvol_fill_rect(&mut buf, w, h, sx + 1, sy + 2, 1, sh - 4, c_white);
            }

            // Focus highlight bar on focused strip header.
            if strip_idx == self.focused_strip {
                sndvol_fill_rect(&mut buf, w, h, sx + 4, sy + 2, sw - 8, 16, c_accent);
            }
            let title_fg = if strip_idx == self.focused_strip { c_white } else { c_black };
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                sx + 6,
                sy + 4,
                &strip.name,
                title_fg,
                crate::ported::text_render::TextStyle::bold(10.5),
                (sx + sw - 4).max(sx + 6),
            );

            // Balance label and horizontal slider.
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                sx + 8,
                sy + 21,
                "Balance:",
                c_black,
                crate::ported::text_render::TextStyle::regular(10.0),
                (sx + sw - 6).max(sx + 8),
            );
            let (bx, by, bw, bh) = self.balance_track_rect(vis_idx, width, height);
            let b_mid_y = by + bh / 2;
            sndvol_draw_sunken(&mut buf, w, h, bx, b_mid_y - 2, bw, 4, c_shadow, c_white);
            // Center tick mark.
            sndvol_fill_rect(&mut buf, w, h, bx + bw / 2, by + bh - 2, 1, 3, c_dark);
            let bal_thumb_x = bx + (((strip.balance_pos.min(64) as i32) * (bw - 8).max(1)) / 64);
            sndvol_draw_raised(&mut buf, w, h, bal_thumb_x, by + 1, 8, bh - 2, bg, c_white, c_dark);

            // Volume label + percentage readout.
            let pct = 100u32.saturating_sub((strip.volume_pos.min(TRACKBAR_MAX) * 100) / TRACKBAR_MAX);
            let vol_lbl = format!("Vol: {}%", pct);
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                sx + 8,
                sy + 52,
                &vol_lbl,
                c_black,
                crate::ported::text_render::TextStyle::regular(10.0),
                (sx + sw - 6).max(sx + 8),
            );

            // Vertical volume trackbar + tick marks + thumb.
            let (vx, vy, vw, vh) = self.volume_track_rect(vis_idx, width, height);
            let groove_x = vx + vw / 2 - 2;
            sndvol_draw_sunken(&mut buf, w, h, groove_x, vy, 4, vh, c_shadow, c_white);
            // Side tick marks.
            for t in 0..=8 {
                let ty = vy + (t * (vh - 1)) / 8;
                sndvol_fill_rect(&mut buf, w, h, groove_x - 6, ty, 4, 1, c_dark);
                sndvol_fill_rect(&mut buf, w, h, groove_x + 6, ty, 4, 1, c_dark);
            }
            let thumb_y = vy + (((strip.volume_pos.min(TRACKBAR_MAX) as i32) * (vh - 10).max(1)) / (TRACKBAR_MAX as i32));
            let thumb_bg = if self.dragging == Some(SndVolDrag::Volume(strip_idx)) {
                [0xC2, 0xD6, 0xEB, 0xFF]
            } else {
                bg
            };
            sndvol_draw_raised(&mut buf, w, h, vx + 1, thumb_y, vw - 2, 10, thumb_bg, c_white, c_dark);

            // Live VU peak meter bar beside the volume fader.
            let vu_x = vx + vw + 6;
            if vu_x + 6 < sx + sw - 4 {
                sndvol_draw_sunken(&mut buf, w, h, vu_x, vy, 6, vh, c_dark, c_white);
                sndvol_fill_rect(&mut buf, w, h, vu_x + 1, vy + 1, 4, (vh - 2).max(0), [0x18, 0x20, 0x18, 0xFF]);
                if !strip.muted_or_selected && pct > 0 {
                    let wave = ((self.meter_tick.wrapping_add(strip_idx as u32 * 5)) % 7) as i32;
                    let level_frac = ((pct as i32) * (80 + wave * 3) / 100).clamp(0, 100);
                    let lit_h = ((vh - 2) * level_frac) / 100;
                    for seg in 0..lit_h {
                        let py = vy + vh - 2 - seg;
                        let ratio = (seg * 100) / (vh.max(1));
                        let col = if ratio > 80 {
                            [0xE0, 0x30, 0x20, 0xFF]
                        } else if ratio > 60 {
                            [0xE6, 0xC8, 0x20, 0xFF]
                        } else {
                            [0x24, 0xC8, 0x3C, 0xFF]
                        };
                        sndvol_fill_rect(&mut buf, w, h, vu_x + 1, py, 4, 1, col);
                    }
                }
            }

            // Mute / Select checkbox.
            let (mx, my, mw, _) = self.mute_checkbox_rect(vis_idx, width, height);
            sndvol_draw_sunken(&mut buf, w, h, mx, my + 2, 13, 13, c_dark, c_white);
            sndvol_fill_rect(&mut buf, w, h, mx + 1, my + 3, 11, 11, c_white);
            if strip.muted_or_selected {
                // Crisp 3D checkmark inside checkbox.
                for d in 0..3 {
                    sndvol_fill_rect(&mut buf, w, h, mx + 3 + d, my + 8 + d, 2, 2, c_black);
                }
                for d in 0..5 {
                    sndvol_fill_rect(&mut buf, w, h, mx + 5 + d, my + 10 - d, 2, 2, c_black);
                }
            }
            let chk_lbl = match self.mode {
                MixerMode::Recording => "Select",
                _ if strip_idx == 0 => "Mute all",
                _ => "Mute",
            };
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                mx + 17,
                my + 3,
                chk_lbl,
                c_black,
                crate::ported::text_render::TextStyle::regular(10.5),
                (mx + mw).max(mx + 17),
            );

            // Optional Advanced button.
            if (self.style_flags & FLAGS_ADVANCED) != 0 && strip.supports_advanced {
                let (ax, ay, aw, ah) = self.advanced_button_rect(vis_idx, width, height);
                sndvol_draw_raised(&mut buf, w, h, ax, ay, aw, ah, bg, c_white, c_dark);
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    ax + 6,
                    ay + 5,
                    "Advanced",
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.0),
                    (ax + aw - 4).max(ax + 6),
                );
            }
        }

        // 3. Classic sunken status bar.
        if (self.style_flags & FLAGS_STATUSBAR) != 0 && h >= 24 {
            let status_y = h as i32 - 20;
            sndvol_draw_sunken(&mut buf, w, h, 2, status_y, (w as i32 - 4).max(16), 18, c_shadow, c_white);
            let mode_str = match self.mode {
                MixerMode::Playback => "Playback",
                MixerMode::Recording => "Recording",
                MixerMode::Other => "Other",
            };
            let status = format!("{} ({})", self.device_name, mode_str);
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                8,
                status_y + 4,
                &status,
                c_black,
                crate::ported::text_render::TextStyle::regular(10.5),
                (w as i32 - 8).max(8),
            );
        }

        buf
    }
}

fn sndvol_fill_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    rgba: [u8; 4],
) {
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + rw).clamp(0, w as i32) as usize;
    let y1 = (y + rh).clamp(0, h as i32) as usize;
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let idx = row + px * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn sndvol_draw_raised(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    face: [u8; 4],
    light: [u8; 4],
    dark: [u8; 4],
) {
    sndvol_fill_rect(buf, w, h, x, y, rw, rh, face);
    sndvol_fill_rect(buf, w, h, x, y, rw, 1, light);
    sndvol_fill_rect(buf, w, h, x, y, 1, rh, light);
    sndvol_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, dark);
    sndvol_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, dark);
}

fn sndvol_draw_sunken(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    dark: [u8; 4],
    light: [u8; 4],
) {
    sndvol_fill_rect(buf, w, h, x, y, rw, 1, dark);
    sndvol_fill_rect(buf, w, h, x, y, 1, rh, dark);
    sndvol_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, light);
    sndvol_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, light);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_sndvol32_exe() {
        assert_eq!(ALL_DIALOGS.len(), 7);
        assert_eq!(DLG_MASTER_NORMAL.controls.len(), 15);
        assert_eq!(DLG_LINE_NORMAL.controls.len(), 14);
        assert_eq!(DLG_TRAY_VOLUME.controls.len(), 4);
        assert_eq!(DLG_PROPERTIES.controls.len(), 11);
        assert_eq!(DLG_LINE_SMALL.controls.len(), 5);
        assert_eq!(DLG_MASTER_SMALL.controls.len(), 5);
        assert_eq!(DLG_ADVANCED.controls.len(), 17);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 71);

        assert_eq!(ALL_MENUS.len(), 1);
        assert_eq!(MENU_MAIN.len(), 2);
        assert_eq!(MENU_MAIN[0].text, "O&ptions");
        assert_eq!(MENU_MAIN[0].children.len(), 4);
        assert_eq!(MENU_MAIN[1].text, "&Help");
        assert_eq!(MENU_MAIN[1].children.len(), 3);

        assert_eq!(ACCEL_MAIN.len(), 2);
        assert_eq!(STRINGS.len(), 37);
        assert_eq!(load_string(203), Some("Volume Control"));
        assert_eq!(load_string(229), Some("sndvol32.chm"));
        assert_eq!(load_string(234), Some("Advanced Controls for %s"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut app = WinXpSndVol32Recomp::default();
        assert_eq!(app.main_tree.dialog_res_id, IDD_MASTER_NORMAL);
        assert_eq!(app.main_tree.children.len(), DLG_MASTER_NORMAL.controls.len());
        for (i, (hwnd, ctrl)) in app
            .main_tree
            .children
            .iter()
            .zip(DLG_MASTER_NORMAL.controls.iter())
            .enumerate()
        {
            assert_eq!(hwnd.hwnd, app.main_tree.root_hwnd + 1 + i as u32);
            assert_eq!(hwnd.control_id, ctrl.id);
            assert_eq!(hwnd.class_name, ctrl.class_name);
        }

        for spec in ALL_DIALOGS {
            let tree = app.open_dialog(spec.res_id).expect("dialog opens");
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
    fn live_wm_command_and_scroll_dispatch() {
        let mut app = WinXpSndVol32Recomp::default();
        assert_eq!(app.active_main_template_id(), IDD_MASTER_NORMAL);
        assert_ne!(app.style_flags & FLAGS_STATUSBAR, 0);

        // Toggle Small Mode (IDM_SMALLMODE = 22, Ctrl+S accelerator).
        assert_eq!(app.translate_accelerator(0, 19), Some(IDM_SMALLMODE as u16));
        assert_eq!(app.translate_accelerator(1, 112), Some(IDM_HELP_TOPICS as u16));
        assert!(app.wm_command(IDM_SMALLMODE));
        assert_eq!(app.active_main_template_id(), IDD_MASTER_SMALL);
        assert_eq!(app.style_flags & FLAGS_STATUSBAR, 0);
        assert_eq!(app.main_tree.dialog_res_id, IDD_MASTER_SMALL);
        assert!(app.wm_command(IDM_SMALLMODE));
        assert_eq!(app.active_main_template_id(), IDD_MASTER_NORMAL);
        assert_ne!(app.style_flags & FLAGS_STATUSBAR, 0);

        // Mute all (IDC_MUTE = 1000) and Volume/Balance trackbar scroll (1001, 1002).
        assert!(app.wm_command(IDC_MUTE));
        assert!(app.strips[0].muted_or_selected);
        assert!(app
            .main_tree
            .children
            .iter()
            .find(|c| c.control_id == IDC_MUTE)
            .unwrap()
            .checked);
        assert!(app.wm_scroll(IDC_VOLUME, 0));
        assert_eq!(app.strips[0].mixer_volume_u16(), 0xFFFF);
        assert!(app.wm_scroll(IDC_VOLUME, 500));
        assert_eq!(app.strips[0].mixer_volume_u16(), 0);
        assert!(app.wm_scroll(IDC_BALANCE, 48));
        assert_eq!(app.strips[0].balance_pos, 48);

        // Advanced Controls menu toggle (IDM_ADVANCED = 24) and strip Advanced button (1022).
        assert!(!app.wm_command(IDC_ADVANCED));
        assert!(app.wm_command(IDM_ADVANCED));
        assert_ne!(app.style_flags & FLAGS_ADVANCED, 0);
        assert!(app.wm_command(IDC_ADVANCED));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_ADVANCED);
        assert_eq!(
            app.active_dialog().unwrap().title,
            "Advanced Controls for Volume Control"
        );
        assert!(app.wm_scroll(IDC_ADV_BASS, 500));
        assert_eq!(app.strips[0].mixer_bass_u16(), 0xFFFF);
        assert!(app.wm_scroll(IDC_ADV_TREBLE, 0));
        assert_eq!(app.strips[0].mixer_treble_u16(), 0);
        assert!(app.wm_command(IDC_ADV_OTHER1));
        assert!(app.strips[0].other1_checked);
        assert!(app.wm_command(IDOK));
        assert!(app.active_dialog().is_none());

        // Properties dialog (IDM_PROPERTIES = 21 -> IDD_PROPERTIES = 107).
        assert!(app.wm_command(IDM_PROPERTIES));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_PROPERTIES);
        assert!(app.wm_command(IDC_PROP_OTHER));
        assert!(app
            .active_dialog()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDC_PROP_OTHER_COMBO)
            .unwrap()
            .enabled);
        assert!(app.wm_command(IDC_PROP_RECORDING));
        assert!(!app
            .active_dialog()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDC_PROP_OTHER_COMBO)
            .unwrap()
            .enabled);
        assert!(app.wm_command(IDOK));
        assert_eq!(app.mode, MixerMode::Recording);
        assert_eq!(app.main_tree.get_dlg_item_text(IDC_MUTE), Some("&Select"));

        // Help, About, Speaker Volume, and Exit.
        assert!(app.wm_command(IDC_SPEAKER_VOL));
        assert!(app.speaker_volume_opened);
        assert!(app.wm_command(IDM_HELP_TOPICS));
        assert!(app.help_requested);
        assert!(app.wm_command(IDM_ABOUT));
        assert!(app.about_shown);
        assert!(app.wm_command(IDM_EXIT));
        assert!(app.closed);
    }

    #[test]
    fn winmain_cmdline_flags_select_tray_small_recording_and_device() {
        let tray = WinXpSndVol32Recomp::from_cmdline("/t -d 2");
        assert_eq!(tray.device_id, 2);
        assert_eq!(tray.active_main_template_id(), IDD_TRAY_VOLUME);
        assert_eq!(tray.main_tree.dialog_res_id, IDD_TRAY_VOLUME);
        assert_eq!(tray.main_tree.children.len(), 4);

        let rec_small = WinXpSndVol32Recomp::from_cmdline("-r /s");
        assert_eq!(rec_small.mode, MixerMode::Recording);
        assert_eq!(rec_small.active_main_template_id(), IDD_MASTER_SMALL);
    }

    #[test]
    fn interactive_sliders_mute_keyboard_and_rgba32_frame_diff() {
        let mut app = WinXpSndVol32Recomp::default();
        let (w, h) = (440, 260);
        let initial = app.render_rgba32(w, h);
        assert_eq!(initial.len(), (w * h * 4) as usize);

        // Drag master volume slider down near minimum.
        let (vx, vy, vw, vh) = app.volume_track_rect(0, w, h);
        assert!(app.wm_lbuttondown(vx + vw / 2, vy + vh - 4, w, h));
        assert_eq!(app.dragging, Some(SndVolDrag::Volume(0)));
        assert!(app.strips[0].volume_pos > 400);
        assert!(app.wm_mousemove(vx + vw / 2, vy + 4, w, h));
        assert!(app.strips[0].volume_pos < 80);
        assert!(app.wm_lbuttonup());
        assert!(app.dragging.is_none());

        let after_vol = app.render_rgba32(w, h);
        assert_ne!(initial, after_vol, "dragging volume fader must change RGBA32 output");

        // Drag balance slider to right.
        let (bx, by, bw, bh) = app.balance_track_rect(0, w, h);
        assert!(app.wm_lbuttondown(bx + bw - 2, by + bh / 2, w, h));
        assert!(app.strips[0].balance_pos >= 56);
        assert!(app.wm_lbuttonup());

        // Click mute checkbox on master strip.
        let (mx, my, _, _) = app.mute_checkbox_rect(0, w, h);
        assert!(app.wm_lbuttondown(mx + 6, my + 6, w, h));
        assert!(app.strips[0].muted_or_selected);
        let after_mute = app.render_rgba32(w, h);
        assert_ne!(after_vol, after_mute, "toggling mute checkbox must change RGBA32 output");

        // Keyboard focus move Right, volume Down, and 'M' mute on Wave strip.
        assert!(app.wm_keydown(0x27)); // VK_RIGHT
        assert_eq!(app.focused_strip, 1);
        let before_wave_vol = app.strips[1].volume_pos;
        assert!(app.wm_keydown(0x28)); // VK_DOWN
        assert_eq!(app.strips[1].volume_pos, before_wave_vol + 25);
        assert!(app.wm_keydown(0x4D)); // 'M'
        assert!(app.strips[1].muted_or_selected);
        assert!(app.tick());
    }
}
