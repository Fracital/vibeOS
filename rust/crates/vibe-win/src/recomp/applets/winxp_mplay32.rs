#![forbid(unsafe_code)]

//! Reassembled Windows XP Media Player (`mplay32.exe`, 123392 bytes, x86, entry 0x149FD).
//!
//! All 3 `RT_DIALOG` templates (29 controls total: `942` Send MCI String Command,
//! `OPTIONS`, and `SETSELECTION`), the `RT_MENU` tree (`MPLAYER`), the `RT_ACCELERATOR`
//! table (res ID 1, 21 entries), and all 90 `RT_STRING` entries are embedded verbatim
//! from the authentic Windows XP `mplay32.exe` `.rsrc` section.
//!
//! Command, accelerator, and dialog dispatch is reassembled from IDA Pro decompilation of:
//! - `_WinMain@16` (`0x100FDF7`: message loop, accelerator translation, `AppInit`, `InitDeviceMenu`)
//! - `_ScanCmdLine@4` (`0x10078EE`: `/play`, `/open`, `/close`, `/embedding`, quoted path parsing)
//! - `_MPlayerWndProc@16` (`0x1011AB2`: main window message dispatch)
//! - `_MPlayer_OnCommand@16` (`0x10117EA`: menu, accelerator, and toolbar `501..=512` dispatch)
//! - `_MPlayer_OnCommand_Default@8` (`0x100F273`: dynamic device menu `401..=400+gwNumDevices`)
//! - `_MPlayer_OnCommand_Menu_Scale@4` (`0x100EF38`: `gwCurScale = cmd - 131`)
//! - `_MPlayer_OnCommand_Menu_Zoom@8` (`0x100F054`: `231..=234` 1x..4x video zoom)
//! - `_mciDlgProc@16` (`0x1004188`: dialog `942` / `0x3AE` Send MCI String Command)
//! - `_optionsDlgProc@16` (`0x1003ECA`: dialog `OPTIONS`)
//! - `_setselDlgProc@16` (`0x1003765`: dialog `SETSELECTION`)

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "mplay32.exe";
pub const PE_IMAGE_BYTES: usize = 123_392;
pub const PE_ENTRY_RVA: u32 = 0x149FD;
pub const MPLAYER_WND_CLASS: &str = "MPlayer";

// Authentic mplay32.exe WM_COMMAND identifiers (Menu MPLAYER, Accel 1, MPlayer_OnCommand @ 0x10117EA).
pub const IDM_PLAYSEL: u32 = 23;
pub const IDM_PAUSE: u32 = 24;
pub const IDM_STOP: u32 = 25;
pub const IDM_PLAYSEL_ACCEL: u32 = 26;
pub const IDM_PLAYTOGGLE: u32 = 27;
pub const IDM_EJECT: u32 = 28;
pub const IDM_ESCAPE: u32 = 29;

pub const IDM_OPEN: u32 = 100;
pub const IDM_CLOSE: u32 = 101;
pub const IDM_EXIT: u32 = 102;

pub const IDM_COPY_OBJECT: u32 = 110;
pub const IDM_OPTIONS: u32 = 111;
pub const IDM_SELECTION: u32 = 112;

pub const IDM_CONFIG: u32 = 120;
pub const IDM_VOLUME: u32 = 121;

pub const IDM_SCALE_FRAMES: u32 = 132;
pub const IDM_SCALE_TIME: u32 = 133;
pub const IDM_SCALE_TRACKS: u32 = 134;

pub const IDM_HELP_TOPICS: u32 = 140;
pub const IDM_ABOUT: u32 = 143;

pub const IDM_WINDOW: u32 = 223;
pub const IDM_DEFAULTSIZE: u32 = 224;
pub const IDM_MCISTRING: u32 = 225;
pub const IDM_ZOOM1: u32 = 231;
pub const IDM_ZOOM2: u32 = 232;
pub const IDM_ZOOM3: u32 = 233;
pub const IDM_ZOOM4: u32 = 234;

pub const IDM_DEVICE_NONE: u32 = 400;

// Toolbar button command IDs (MPlayer_OnCommand @ 0x10117EA and RT_STRING 501..=512).
pub const IDT_PLAY: u32 = 501;
pub const IDT_PAUSE: u32 = 502;
pub const IDT_STOP: u32 = 503;
pub const IDT_EJECT: u32 = 504;
pub const IDT_HOME: u32 = 505;
pub const IDT_RWD: u32 = 506;
pub const IDT_FWD: u32 = 507;
pub const IDT_END: u32 = 508;
pub const IDT_MARKIN: u32 = 509;
pub const IDT_MARKOUT: u32 = 510;
pub const IDT_ARROWPREV: u32 = 511;
pub const IDT_ARROWNEXT: u32 = 512;

// Authentic dialog resource identifiers.
// Dialog 942 (0x3AE) has an integer resource ID; OPTIONS and SETSELECTION are named resources.
pub const IDD_MCI_STRING: u32 = 942;
pub const IDD_OPTIONS: u32 = 1001;
pub const IDD_SETSELECTION: u32 = 1002;

pub const DLG_NAME_MCI_STRING: &str = "942";
pub const DLG_NAME_OPTIONS: &str = "OPTIONS";
pub const DLG_NAME_SETSELECTION: &str = "SETSELECTION";

// Menu and accelerator resource identifiers.
pub const IDM_MAIN_MENU: u32 = 1;
pub const MENU_NAME_MPLAYER: &str = "MPLAYER";
pub const IDA_MAIN_ACCEL: u32 = 1;

// Common dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Dialog 942 (Send MCI String Command, mciDlgProc @ 0x1004188) control IDs.
pub const IDC_MCI_COMMAND: u32 = 10;
pub const IDC_MCI_RESULT: u32 = 11;

// Dialog OPTIONS (optionsDlgProc @ 0x1003ECA) control IDs and gwOptions bitflags.
pub const OPT_CAPTION_PRESENT: u32 = 0x0004;
pub const IDC_OPT_BORDER: u32 = 8;
pub const IDC_OPT_PLAY_IN_CLIENT: u32 = 16;
pub const IDC_OPT_CONTROL_BAR: u32 = 32;
pub const IDC_OPT_DITHER: u32 = 64;
pub const IDC_OPT_AUTO_REWIND: u32 = 128;
pub const IDC_OPT_AUTO_REPEAT: u32 = 256;
pub const IDC_OPT_CAPTION_EDIT: u32 = 160;
pub const IDC_OPT_CAPTION_LABEL: u32 = 202;
pub const IDC_OPT_OLE_GROUP: u32 = 203;

// Dialog SETSELECTION (setselDlgProc @ 0x1003765) control IDs.
pub const IDC_SEL_ALL: u32 = 220;
pub const IDC_SEL_FROM_RADIO: u32 = 221;
pub const IDC_SEL_NONE: u32 = 222;
pub const IDC_SEL_FROM_EDIT: u32 = 223;
pub const IDC_SEL_TO_EDIT: u32 = 224;
pub const IDC_SEL_SIZE_EDIT: u32 = 225;
pub const IDC_SEL_GROUP: u32 = 226;
pub const IDC_SEL_TO_LABEL: u32 = 227;
pub const IDC_SEL_SIZE_LABEL: u32 = 228;

// Authentic WinMM MCI_MODE_* status codes used in MPlayer_OnCommand_*.
pub const MCI_MODE_NOT_READY: u32 = 524;
pub const MCI_MODE_STOP: u32 = 525;
pub const MCI_MODE_PLAY: u32 = 526;
pub const MCI_MODE_RECORD: u32 = 527;
pub const MCI_MODE_SEEK: u32 = 528;
pub const MCI_MODE_PAUSE: u32 = 529;
pub const MCI_MODE_OPEN: u32 = 530;

// Device capability bitflag checked in optionsDlgProc and MPlayer_OnCommand_Menu_Zoom.
pub const DTMCI_CANWINDOW: u32 = 0x0200;

// Scale mode constants (gwCurScale = cmd - 131 in MPlayer_OnCommand_Menu_Scale @ 0x100EF38).
pub const SCALE_NONE: u32 = 0;
pub const SCALE_FRAMES: u32 = 1;
pub const SCALE_TIME: u32 = 2;
pub const SCALE_TRACKS: u32 = 3;

// Exact RT_DIALOG "942" (0x3AE): "Send MCI String Command" (6 controls).
pub const DLG_MCI_STRING_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 10,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 50,
        y: 4,
        cx: 186,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Send",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 7,
        y: 43,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&Close",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 50,
        y: 43,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Command:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 4,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Result:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 20,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 11,
        class_name: "STATIC",
        text: "",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 50,
        y: 20,
        cx: 190,
        cy: 20,
    },
];

pub const DLG_MCI_STRING: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MCI_STRING,
    title: "Send MCI String Command",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C800C4,
    ex_style: 0x00000000,
    x: 32,
    y: 18,
    cx: 256,
    cy: 59,
    controls: DLG_MCI_STRING_CONTROLS,
};

// Exact RT_DIALOG "OPTIONS": "Options" (12 controls).
pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 128,
        class_name: "BUTTON",
        text: "&Auto Rewind",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 6,
        y: 8,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: 256,
        class_name: "BUTTON",
        text: "Auto &Repeat",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 6,
        y: 24,
        cx: 71,
        cy: 10,
    },
    RecompControlSpec {
        id: 203,
        class_name: "BUTTON",
        text: "OLE Object",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 4,
        y: 41,
        cx: 122,
        cy: 91,
    },
    RecompControlSpec {
        id: 0,
        class_name: "BUTTON",
        text: "",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 10,
        y: 55,
        cx: 110,
        cy: 28,
    },
    RecompControlSpec {
        id: 32,
        class_name: "BUTTON",
        text: "&Control Bar On Playback",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 16,
        y: 54,
        cx: 91,
        cy: 10,
    },
    RecompControlSpec {
        id: 202,
        class_name: "STATIC",
        text: "Cap&tion:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 14,
        y: 68,
        cx: 27,
        cy: 8,
    },
    RecompControlSpec {
        id: 160,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 48,
        y: 66,
        cx: 67,
        cy: 12,
    },
    RecompControlSpec {
        id: 8,
        class_name: "BUTTON",
        text: "&Border around object",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 10,
        y: 88,
        cx: 105,
        cy: 10,
    },
    RecompControlSpec {
        id: 16,
        class_name: "BUTTON",
        text: "&Play in client document",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 10,
        y: 102,
        cx: 103,
        cy: 10,
    },
    RecompControlSpec {
        id: 64,
        class_name: "BUTTON",
        text: "&Dither picture to VGA colors",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 10,
        y: 116,
        cx: 101,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 84,
        y: 6,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 84,
        y: 23,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C820C4,
    ex_style: 0x00000000,
    x: 32,
    y: 18,
    cx: 128,
    cy: 137,
    controls: DLG_OPTIONS_CONTROLS,
};

// Exact RT_DIALOG "SETSELECTION": "Set Selection" (11 controls).
pub const DLG_SETSELECTION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 226,
        class_name: "BUTTON",
        text: "Select",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 5,
        y: 3,
        cx: 104,
        cy: 78,
    },
    RecompControlSpec {
        id: 220,
        class_name: "BUTTON",
        text: "&All",
        style: 0x50010004,
        ex_style: 0x00000000,
        x: 8,
        y: 13,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: 222,
        class_name: "BUTTON",
        text: "&None",
        style: 0x50010004,
        ex_style: 0x00000000,
        x: 8,
        y: 25,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: 221,
        class_name: "BUTTON",
        text: "&From:",
        style: 0x50010004,
        ex_style: 0x00000000,
        x: 8,
        y: 37,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: 223,
        class_name: "aviframebox",
        text: "",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 41,
        y: 39,
        cx: 65,
        cy: 12,
    },
    RecompControlSpec {
        id: 227,
        class_name: "STATIC",
        text: "&To:",
        style: 0x50000002,
        ex_style: 0x00000000,
        x: 8,
        y: 53,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 224,
        class_name: "aviframebox",
        text: "",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 41,
        y: 52,
        cx: 65,
        cy: 12,
    },
    RecompControlSpec {
        id: 228,
        class_name: "STATIC",
        text: "&Size:",
        style: 0x50000002,
        ex_style: 0x00000000,
        x: 8,
        y: 66,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: 225,
        class_name: "aviframebox",
        text: "",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 41,
        y: 65,
        cx: 65,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 112,
        y: 8,
        cx: 37,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 112,
        y: 26,
        cx: 37,
        cy: 14,
    },
];

pub const DLG_SETSELECTION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SETSELECTION,
    title: "Set Selection",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C820C4,
    ex_style: 0x00000000,
    x: 32,
    y: 29,
    cx: 160,
    cy: 85,
    controls: DLG_SETSELECTION_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MCI_STRING,
    &DLG_OPTIONS,
    &DLG_SETSELECTION,
];

pub const ALL_NAMED_DIALOGS: &[(&str, &RecompDialogSpec)] = &[
    (DLG_NAME_MCI_STRING, &DLG_MCI_STRING),
    (DLG_NAME_OPTIONS, &DLG_OPTIONS),
    (DLG_NAME_SETSELECTION, &DLG_SETSELECTION),
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

pub fn dialog_by_name(name: &str) -> Option<&'static RecompDialogSpec> {
    ALL_NAMED_DIALOGS
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .map(|(_, d)| *d)
}

// Exact RT_MENU "MPLAYER" (5 top-level popups, 19 child items).
pub const MENU_MPLAYER_FILE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 100,
        flags: 0,
        text: "&Open...",
        children: &[],
    },
    RecompMenuItem {
        id: 101,
        flags: 0,
        text: "&Close",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 102,
        flags: 128,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_MPLAYER_EDIT: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 110,
        flags: 0,
        text: "&Copy Object \tCtrl+C",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 111,
        flags: 0,
        text: "&Options \tCtrl+O",
        children: &[],
    },
    RecompMenuItem {
        id: 112,
        flags: 128,
        text: "&Selection...",
        children: &[],
    },
];

pub const MENU_MPLAYER_DEVICE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 400,
        flags: 1,
        text: "<None>",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 120,
        flags: 0,
        text: "&Properties",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 121,
        flags: 128,
        text: "&Volume Control",
        children: &[],
    },
];

pub const MENU_MPLAYER_SCALE: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 133,
        flags: 0,
        text: "&Time",
        children: &[],
    },
    RecompMenuItem {
        id: 132,
        flags: 0,
        text: "&Frames",
        children: &[],
    },
    RecompMenuItem {
        id: 134,
        flags: 128,
        text: "T&racks",
        children: &[],
    },
];

pub const MENU_MPLAYER_HELP: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 140,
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
        id: 143,
        flags: 128,
        text: "&About Media Player",
        children: &[],
    },
];

pub const MENU_MPLAYER: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&File",
        children: MENU_MPLAYER_FILE,
    },
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&Edit",
        children: MENU_MPLAYER_EDIT,
    },
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&Device",
        children: MENU_MPLAYER_DEVICE,
    },
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&Scale",
        children: MENU_MPLAYER_SCALE,
    },
    RecompMenuItem {
        id: 0,
        flags: 144,
        text: "&Help",
        children: MENU_MPLAYER_HELP,
    },
];

pub const ALL_MENUS: &[(u32, &[RecompMenuItem])] = &[(IDM_MAIN_MENU, MENU_MPLAYER)];

// Exact RT_ACCELERATOR table "1" (21 entries).
pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: 1, key: 112, cmd: 140 },
    RecompAccel { virt: 9, key: 116, cmd: 225 },
    RecompAccel { virt: 0, key: 16, cmd: 27 },
    RecompAccel { virt: 0, key: 17, cmd: 26 },
    RecompAccel { virt: 17, key: 80, cmd: 26 },
    RecompAccel { virt: 25, key: 80, cmd: 26 },
    RecompAccel { virt: 0, key: 19, cmd: 25 },
    RecompAccel { virt: 1, key: 27, cmd: 29 },
    RecompAccel { virt: 0, key: 23, cmd: 223 },
    RecompAccel { virt: 9, key: 49, cmd: 231 },
    RecompAccel { virt: 9, key: 50, cmd: 232 },
    RecompAccel { virt: 9, key: 51, cmd: 233 },
    RecompAccel { virt: 9, key: 52, cmd: 234 },
    RecompAccel { virt: 0, key: 18, cmd: 224 },
    RecompAccel { virt: 0, key: 3, cmd: 110 },
    RecompAccel { virt: 0, key: 15, cmd: 111 },
    RecompAccel { virt: 0, key: 4, cmd: 120 },
    RecompAccel { virt: 0, key: 12, cmd: 112 },
    RecompAccel { virt: 0, key: 21, cmd: 101 },
    RecompAccel { virt: 0, key: 6, cmd: 100 },
    RecompAccel { virt: 137, key: 45, cmd: 110 },
];

// Exact RT_STRING table (90 entries).
pub const STRINGS: &[(u32, &str)] = &[
    (100, "Media Player"),
    (101, "Open"),
    (
        102,
        "Not enough memory available to complete this operation.  Quit one or more applications to increase available memory and then try again.",
    ),
    (
        104,
        "This device is being used by another application.  Wait until it is finished, and then try again.",
    ),
    (
        105,
        "Media Player cannot open this file. Make sure the filename is correct and that the file is in a format that Media Player recognizes.",
    ),
    (107, "This device cannot play."),
    (109, "The multimedia device you selected is not ready or open."),
    (
        111,
        "There is not enough memory to copy this selection to the clipboard./n/nClose one or more files or programs, and then try again.",
    ),
    (112, "Locate %s %s"),
    (114, "%s"),
    (
        115,
        "Your system cannot play sound files because you don't have the required hardware or drivers installed. To install MCI device drivers, go to Control Panel and open Add Hardware.",
    ),
    (
        116,
        "Your system cannot play video files because you don't have the required hardware or drivers installed. To install MCI device drivers, go to Control Panel and open Add Hardware.",
    ),
    (
        117,
        "Your system cannot play instrument music files because you don't have the required hardware or drivers installed. To install MCI device drivers, go to Control Panel and open Add Hardware.",
    ),
    (118, "The file %s is not a sound file."),
    (119, "The file %s is not a video file."),
    (120, "The file %s is not an instrument music file."),
    (121, "Set Selection - Time Mode"),
    (122, "Set Selection - Frame Mode"),
    (123, "Set Selection - Track Mode"),
    (124, "sec"),
    (125, "min"),
    (126, "hrs"),
    (127, "msec"),
    (128, "frame"),
    (129, "This object has been changed.  Update %s before proceeding?"),
    (132, "%s (not ready)"),
    (133, "%s (%s)"),
    (134, "&%d %s..."),
    (135, "&%d %s"),
    (136, "All files"),
    (138, "Media Clip"),
    (
        139,
        "Media Player cannot play this device because the device does not support milliseconds or frames.",
    ),
    (
        140,
        "You have typed numbers outside the acceptable range. Try typing a different number.",
    ),
    (141, "MPLAYER.INI"),
    (142, "MPLAYER.HLP"),
    (
        143,
        "There are no MCI device drivers installed on your system.  To install MCI device drivers, go to Control Panel and open Add Hardware.",
    ),
    (144, "&Play"),
    (145, "&Edit"),
    (146, "Unable to register OLE server"),
    (147, "MPLAYER.CHM"),
    (149, "(Bogus)"),
    (
        151,
        "The dynamic link library %s cannot be loaded.  Media Player cannot continue.",
    ),
    (
        152,
        "The procedure %hs cannot be found in the dynamic link library %s.  Media Player cannot continue.",
    ),
    (153, "Scale: Time (hh%cmm)"),
    (154, "Scale: Time (mm%css)"),
    (155, "Scale: Time (sec)"),
    (156, "Scale: Time (msec)"),
    (157, "Scale: Frames"),
    (158, "Scale: Tracks"),
    (159, "Scale: Unavailable"),
    (160, "&Close"),
    (161, "&Update %s"),
    (162, "No Picture"),
    (163, "E&xit"),
    (164, "E&xit && Return to %s"),
    (170, "not ready"),
    (171, "paused"),
    (172, "playing"),
    (173, "stopped"),
    (174, "open"),
    (175, "parked"),
    (176, "recording"),
    (177, "seeking"),
    (178, "(unknown)"),
    (185, "&Edit"),
    (186, "&Insert Clip"),
    (187, "&Scale"),
    (188, "&Command"),
    (189, "&Help"),
    (192, "%s in %s"),
    (193, "0=rtl"),
    (
        195,
        "Media Player settings have been changed by another program.  As a result, Media Player may not work correctly.\n\nTo fix this problem, click Yes. To exit without fixing this problem, click No.",
    ),
    (196, "There was an error updating the registry."),
    (197, "A network error has occurred.  %s"),
    (198, "An unknown network error has occurred."),
    (
        199,
        "The compact disc does not contain any playable tracks.  Please insert an audio compact disc.",
    ),
    (200, "400"),
    (
        250,
        "Media Player cannot open this file. Either access to the file is denied or the file is currently opened by another application.",
    ),
    (501, "Play"),
    (502, "Pause"),
    (503, "Stop"),
    (504, "Eject"),
    (505, "Previous Mark"),
    (506, "Rewind"),
    (507, "Fast Forward"),
    (508, "Next Mark"),
    (509, "Start Selection"),
    (510, "End Selection"),
    (511, "Scroll Backward"),
    (512, "Scroll Forward"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

/// MCI device entry registered in the `&Device` menu (`401..=400 + gwNumDevices`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MciDeviceEntry {
    pub name: String,
    pub device_type_flags: u32,
    pub media_length: u32,
}

/// Reassembled `mplay32.exe` runtime state driving `RecompDialogTree`.
#[derive(Clone, Debug)]
pub struct WinXpMPlay32Recomp {
    pub next_hwnd_base: u32,
    pub active_dialog: Option<RecompDialogTree>,

    // Command-line flags parsed by _ScanCmdLine@4 (0x10078EE).
    pub gf_play_only: bool,
    pub gf_open_dialog: bool,
    pub gf_close_after_playing: bool,
    pub gf_run_with_embedding_flag: bool,
    pub gf_playing_in_place: bool,
    pub cmdline_file: String,

    // Playback and MCI state (_gwDeviceID, _gwDeviceType, _gwStatus, _gwCurScale, _gwOptions).
    pub devices: Vec<MciDeviceEntry>,
    pub gw_cur_device: u32,
    pub gw_device_id: u32,
    pub gw_device_type: u32,
    pub gw_status: u32,
    pub gw_cur_scale: u32,
    pub gw_options: u32,
    pub gach_caption: String,
    pub display_supports_palette: bool,

    // Media timeline and trackbar selection (_gdwMediaStart, _gdwMediaLength, TBM_GETSELSTART/END).
    pub gdw_media_start: u32,
    pub gdw_media_length: u32,
    pub position: u32,
    pub sel_start: Option<u32>,
    pub sel_end: Option<u32>,
    pub marks: Vec<u32>,

    // Video window zoom factor (1..=4 via IDM_ZOOM1..=IDM_ZOOM4).
    pub zoom_factor: u32,
    pub window_compact: bool,

    // Observable UI / command flags for verification.
    pub dirty: bool,
    pub gf_just_played_sel: bool,
    pub gf_user_stopped: bool,
    pub open_dialog_requested: bool,
    pub copy_object_count: u32,
    pub config_dialog_opened: bool,
    pub volume_control_opened: bool,
    pub help_requested: bool,
    pub about_shown: bool,
    pub last_error_string_id: Option<u32>,
    pub last_mci_command: Option<String>,
    pub closed: bool,
    pub seek_dragging: bool,
    pub anim_tick: u32,
}

impl Default for WinXpMPlay32Recomp {
    fn default() -> Self {
        Self {
            next_hwnd_base: 0x0002_0000,
            active_dialog: None,
            gf_play_only: false,
            gf_open_dialog: false,
            gf_close_after_playing: false,
            gf_run_with_embedding_flag: false,
            gf_playing_in_place: false,
            cmdline_file: String::new(),
            devices: vec![
                MciDeviceEntry {
                    name: "Video for Windows".to_string(),
                    device_type_flags: DTMCI_CANWINDOW,
                    media_length: 1000,
                },
                MciDeviceEntry {
                    name: "Sound".to_string(),
                    device_type_flags: 0,
                    media_length: 60_000,
                },
                MciDeviceEntry {
                    name: "MIDI Sequencer".to_string(),
                    device_type_flags: 0,
                    media_length: 120_000,
                },
                MciDeviceEntry {
                    name: "CD Audio".to_string(),
                    device_type_flags: 0,
                    media_length: 240_000,
                },
            ],
            gw_cur_device: 0,
            gw_device_id: 0,
            gw_device_type: 0,
            gw_status: MCI_MODE_NOT_READY,
            gw_cur_scale: SCALE_TIME,
            gw_options: IDC_OPT_CONTROL_BAR | IDC_OPT_BORDER,
            gach_caption: String::new(),
            display_supports_palette: true,
            gdw_media_start: 0,
            gdw_media_length: 0,
            position: 0,
            sel_start: None,
            sel_end: None,
            marks: Vec::new(),
            zoom_factor: 1,
            window_compact: false,
            dirty: false,
            gf_just_played_sel: false,
            gf_user_stopped: false,
            open_dialog_requested: false,
            copy_object_count: 0,
            config_dialog_opened: false,
            volume_control_opened: false,
            help_requested: false,
            about_shown: false,
            last_error_string_id: None,
            last_mci_command: None,
            closed: false,
            seek_dragging: false,
            anim_tick: 0,
        }
    }
}

impl WinXpMPlay32Recomp {
    /// Parses command-line arguments following `_ScanCmdLine@4` (`0x10078EE`).
    pub fn from_cmdline(cmdline: &str) -> Self {
        let mut app = Self::default();
        let bytes = cmdline.as_bytes();
        let mut idx = 0usize;

        while idx < bytes.len() && bytes[idx] == b' ' {
            idx += 1;
        }

        while idx < bytes.len() && (bytes[idx] == b'-' || bytes[idx] == b'/') {
            idx += 1;
            let start = idx;
            while idx < bytes.len() && bytes[idx] != b' ' && idx - start < 99 {
                idx += 1;
            }
            let flag = &cmdline[start..idx];
            if flag.eq_ignore_ascii_case("play") {
                app.gf_play_only = true;
            }
            if flag.eq_ignore_ascii_case("open") {
                app.gf_open_dialog = true;
            }
            if flag.eq_ignore_ascii_case("close") {
                app.gf_close_after_playing = true;
            }
            if flag.eq_ignore_ascii_case("embedding") {
                app.gf_run_with_embedding_flag = true;
                app.gf_play_only = true;
            }
            while idx < bytes.len() && bytes[idx] == b' ' {
                idx += 1;
            }
        }

        if idx < bytes.len() && (bytes[idx] == b'\'' || bytes[idx] == b'"') {
            let quote = bytes[idx];
            idx += 1;
            let start = idx;
            while idx < bytes.len() && bytes[idx] != quote {
                idx += 1;
            }
            app.cmdline_file = cmdline[start..idx].to_string();
        } else if idx < bytes.len() {
            app.cmdline_file = cmdline[idx..].to_string();
        }

        if app.gf_run_with_embedding_flag {
            app.cmdline_file.clear();
        }
        if app.gf_play_only && !app.gf_run_with_embedding_flag {
            app.gf_open_dialog = true;
        }
        if !app.cmdline_file.is_empty() {
            app.gf_open_dialog = false;
        } else if !app.gf_open_dialog {
            app.gf_play_only = app.gf_run_with_embedding_flag;
        }
        if !app.gf_play_only && app.cmdline_file.is_empty() {
            app.gf_close_after_playing = false;
        }

        app
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    /// Instantiates a modal dialog in exact `DLGTEMPLATE` HWND order and runs its `WM_INITDIALOG`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_by_id(res_id)?;
        let base_hwnd = self.next_hwnd_base;
        self.next_hwnd_base += 0x100;
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_MCI_STRING => {
                tree.set_dlg_item_text(IDC_MCI_COMMAND, "");
                tree.set_dlg_item_text(IDC_MCI_RESULT, "");
            }
            IDD_OPTIONS => {
                self.init_options_dialog(&mut tree);
            }
            IDD_SETSELECTION => {
                self.init_setsel_dialog(&mut tree);
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Instantiates a modal dialog by its PE resource name (`"942"`, `"OPTIONS"`, `"SETSELECTION"`).
    pub fn open_dialog_by_name(&mut self, name: &str) -> Option<&RecompDialogTree> {
        let spec = dialog_by_name(name)?;
        self.open_dialog(spec.res_id)
    }

    fn init_options_dialog(&self, tree: &mut RecompDialogTree) {
        // optionsDlgProc WM_INITDIALOG (0x1003ECA):
        // Check buttons for bits 4..=256 and sync control bar caption controls.
        let mut bit = 4u32;
        while bit <= 256 {
            if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == bit) {
                c.checked = (self.gw_options & bit) != 0;
            }
            bit *= 2;
        }
        let ctrl_bar = (self.gw_options & IDC_OPT_CONTROL_BAR) != 0;
        if let Some(c) = tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_OPT_CAPTION_LABEL)
        {
            c.enabled = ctrl_bar;
        }
        if let Some(c) = tree
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_OPT_CAPTION_EDIT)
        {
            c.enabled = ctrl_bar;
            c.text = if ctrl_bar {
                self.gach_caption.clone()
            } else {
                String::new()
            };
        }
        if !self.display_supports_palette || (self.gw_device_type & DTMCI_CANWINDOW) == 0 {
            if let Some(c) = tree
                .children
                .iter_mut()
                .find(|c| c.control_id == IDC_OPT_DITHER)
            {
                c.checked = false;
                c.enabled = false;
            }
        }
    }

    fn init_setsel_dialog(&self, tree: &mut RecompDialogTree) {
        // setselDlgProc WM_INITDIALOG (0x1003765):
        // Load title string 121 (Time), 122 (Frame), or 123 (Track).
        let title_id = match self.gw_cur_scale {
            SCALE_TIME => 121,
            SCALE_FRAMES => 122,
            _ => 123,
        };
        if let Some(title) = load_string(title_id) {
            tree.title = title.to_string();
        }
        let (from_val, to_val, size_val, radio_id) = match (self.sel_start, self.sel_end) {
            (Some(s), Some(e)) => {
                let radio = if s == self.gdw_media_start
                    && e == self.gdw_media_start.saturating_add(self.gdw_media_length)
                {
                    IDC_SEL_ALL
                } else {
                    IDC_SEL_FROM_RADIO
                };
                (s, e, e.saturating_sub(s), radio)
            }
            _ => (self.position, self.position, 0, IDC_SEL_NONE),
        };
        tree.set_dlg_item_text(IDC_SEL_FROM_EDIT, from_val.to_string());
        tree.set_dlg_item_text(IDC_SEL_TO_EDIT, to_val.to_string());
        tree.set_dlg_item_text(IDC_SEL_SIZE_EDIT, size_val.to_string());
        set_radio_group(tree, IDC_SEL_ALL, IDC_SEL_NONE, radio_id);
    }

    /// Selects an MCI device by 1-based device menu index (`cmd - 400`).
    pub fn open_device(&mut self, one_based_index: u32) -> bool {
        if one_based_index == 0 {
            return false;
        }
        let Some(dev) = self.devices.get((one_based_index - 1) as usize) else {
            return false;
        };
        self.gw_cur_device = one_based_index;
        self.gw_device_id = one_based_index;
        self.gw_device_type = dev.device_type_flags;
        self.gdw_media_start = 0;
        self.gdw_media_length = dev.media_length;
        self.position = 0;
        self.sel_start = None;
        self.sel_end = None;
        self.gw_status = MCI_MODE_STOP;
        self.dirty = false;
        if !self.gf_open_dialog {
            self.gf_close_after_playing = false;
        }
        true
    }

    /// Dispatches `WM_COMMAND` to the active modal dialog or `_MPlayer_OnCommand@16`.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        if let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) {
            return match res_id {
                IDD_MCI_STRING => self.mci_dlg_command(cmd_id),
                IDD_OPTIONS => self.options_dlg_command(cmd_id),
                IDD_SETSELECTION => self.setsel_dlg_command(cmd_id),
                _ => false,
            };
        }

        match cmd_id {
            IDM_PLAYSEL | IDM_PLAYSEL_ACCEL => {
                self.on_command_play_sel(cmd_id);
                true
            }
            IDM_PAUSE => {
                self.on_command_pause();
                true
            }
            IDM_STOP => {
                self.on_command_stop();
                true
            }
            IDM_PLAYTOGGLE => {
                self.on_command_play_toggle();
                true
            }
            IDM_EJECT => {
                if self.gw_device_id != 0 {
                    self.gw_status = MCI_MODE_OPEN;
                    self.position = self.gdw_media_start;
                }
                true
            }
            IDM_ESCAPE => {
                self.on_command_stop();
                true
            }
            IDM_OPEN => {
                self.open_dialog_requested = true;
                true
            }
            IDM_CLOSE => {
                self.gw_cur_device = 0;
                self.gw_device_id = 0;
                self.gw_device_type = 0;
                self.gw_cur_scale = SCALE_NONE;
                self.gw_status = MCI_MODE_NOT_READY;
                self.gdw_media_start = 0;
                self.gdw_media_length = 0;
                self.position = 0;
                self.sel_start = None;
                self.sel_end = None;
                true
            }
            IDM_EXIT => {
                self.closed = true;
                true
            }
            IDM_COPY_OBJECT => {
                self.copy_object_count += 1;
                true
            }
            IDM_OPTIONS => self.open_dialog(IDD_OPTIONS).is_some(),
            IDM_SELECTION => self.open_dialog(IDD_SETSELECTION).is_some(),
            IDM_CONFIG => {
                self.config_dialog_opened = true;
                true
            }
            IDM_VOLUME => {
                self.volume_control_opened = true;
                true
            }
            IDM_SCALE_FRAMES | IDM_SCALE_TIME | IDM_SCALE_TRACKS => {
                let new_scale = cmd_id - 131;
                if self.gw_cur_scale != new_scale {
                    self.gw_cur_scale = new_scale;
                    self.dirty = true;
                }
                true
            }
            IDM_HELP_TOPICS => {
                self.help_requested = true;
                true
            }
            IDM_ABOUT => {
                self.about_shown = true;
                true
            }
            IDM_WINDOW => {
                self.window_compact = !self.window_compact;
                true
            }
            IDM_DEFAULTSIZE => {
                if (self.gw_device_type & DTMCI_CANWINDOW) != 0 {
                    self.zoom_factor = 1;
                }
                true
            }
            IDM_MCISTRING => {
                if !self.gf_playing_in_place && self.gw_device_id != 0 {
                    self.open_dialog(IDD_MCI_STRING).is_some()
                } else {
                    false
                }
            }
            IDM_ZOOM1 | IDM_ZOOM2 | IDM_ZOOM3 | IDM_ZOOM4 => {
                if !self.gf_playing_in_place && (self.gw_device_type & DTMCI_CANWINDOW) != 0 {
                    self.zoom_factor = cmd_id - 230;
                    true
                } else {
                    false
                }
            }
            IDT_PLAY => {
                self.on_command_play_sel(IDM_PLAYSEL);
                true
            }
            IDT_PAUSE => {
                self.on_command_pause();
                true
            }
            IDT_STOP => {
                self.on_command_stop();
                true
            }
            IDT_EJECT => {
                if self.gw_device_id != 0 {
                    self.gw_status = MCI_MODE_OPEN;
                }
                true
            }
            IDT_HOME => {
                self.position = self.calc_prev_mark();
                true
            }
            IDT_RWD => {
                let step = (self.gdw_media_length / 10).max(1);
                self.position = self.position.saturating_sub(step).max(self.gdw_media_start);
                true
            }
            IDT_FWD => {
                let step = (self.gdw_media_length / 10).max(1);
                let end = self.gdw_media_start.saturating_add(self.gdw_media_length);
                self.position = self.position.saturating_add(step).min(end);
                true
            }
            IDT_END => {
                self.position = self.calc_next_mark();
                true
            }
            IDT_MARKIN => {
                self.sel_start = Some(self.position);
                self.dirty = true;
                true
            }
            IDT_MARKOUT => {
                self.sel_end = Some(self.position);
                self.dirty = true;
                true
            }
            IDT_ARROWPREV => {
                self.position = self.position.saturating_sub(1).max(self.gdw_media_start);
                true
            }
            IDT_ARROWNEXT => {
                let end = self.gdw_media_start.saturating_add(self.gdw_media_length);
                self.position = self.position.saturating_add(1).min(end);
                true
            }
            other if other > IDM_DEVICE_NONE => {
                let dev_idx = other - IDM_DEVICE_NONE;
                if (dev_idx as usize) <= self.devices.len() {
                    self.open_device(dev_idx)
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    fn on_command_play_sel(&mut self, mut cmd_id: u32) {
        if self.gw_status == MCI_MODE_NOT_READY || self.gw_status == MCI_MODE_OPEN {
            self.last_error_string_id = Some(109);
            if self.gf_close_after_playing {
                self.closed = true;
            }
            return;
        }
        let has_valid_sel = matches!(
            (self.sel_start, self.sel_end),
            (Some(s), Some(e)) if s != e
        );
        if !has_valid_sel {
            cmd_id = IDM_PLAYSEL;
        }
        let end = self.gdw_media_start.saturating_add(self.gdw_media_length);
        if cmd_id == IDM_PLAYSEL && end > 0 && self.position >= end.saturating_sub(1) {
            self.position = self.gdw_media_start;
        }
        if cmd_id == IDM_PLAYSEL_ACCEL {
            if let Some(s) = self.sel_start {
                self.position = s;
            }
            self.gf_just_played_sel = true;
        } else {
            self.gf_just_played_sel = false;
        }
        self.gw_status = MCI_MODE_PLAY;
        self.gf_user_stopped = false;
    }

    fn on_command_pause(&mut self) {
        if self.gw_status == MCI_MODE_PLAY || self.gw_status == MCI_MODE_SEEK {
            self.gw_status = MCI_MODE_PAUSE;
        } else if self.gw_status == MCI_MODE_PAUSE {
            self.gw_status = MCI_MODE_PLAY;
        }
    }

    fn on_command_stop(&mut self) {
        if matches!(
            self.gw_status,
            MCI_MODE_STOP | MCI_MODE_PLAY | MCI_MODE_SEEK | MCI_MODE_PAUSE
        ) {
            self.gw_status = MCI_MODE_STOP;
            self.position = self.gdw_media_start;
            self.gf_close_after_playing = false;
            self.gf_user_stopped = true;
        }
        if self.gf_playing_in_place {
            self.closed = true;
        }
    }

    fn on_command_play_toggle(&mut self) {
        match self.gw_status {
            MCI_MODE_STOP | MCI_MODE_SEEK | MCI_MODE_PAUSE => {
                self.on_command_play_sel(IDM_PLAYSEL);
            }
            MCI_MODE_PLAY => {
                self.on_command_pause();
            }
            _ => {}
        }
    }

    fn calc_prev_mark(&self) -> u32 {
        let mut best = self.gdw_media_start;
        for &m in &self.marks {
            if m < self.position && m > best {
                best = m;
            }
        }
        if let Some(s) = self.sel_start {
            if s < self.position && s > best {
                best = s;
            }
        }
        best
    }

    fn calc_next_mark(&self) -> u32 {
        let end = self.gdw_media_start.saturating_add(self.gdw_media_length);
        let mut best = end;
        for &m in &self.marks {
            if m > self.position && m < best {
                best = m;
            }
        }
        if let Some(e) = self.sel_end {
            if e > self.position && e < best {
                best = e;
            }
        }
        best
    }

    fn mci_dlg_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDOK => {
                let raw = self
                    .active_dialog
                    .as_ref()
                    .and_then(|d| d.get_dlg_item_text(IDC_MCI_COMMAND))
                    .unwrap_or("")
                    .to_string();
                let trimmed = raw.trim().to_string();
                if let Some(dlg) = &mut self.active_dialog {
                    if trimmed.len() < raw.len() {
                        dlg.set_dlg_item_text(IDC_MCI_COMMAND, &trimmed);
                    }
                }
                if !trimmed.is_empty() {
                    self.last_mci_command = Some(trimmed.clone());
                    let lower = trimmed.to_ascii_lowercase();
                    let result = if lower.starts_with("status") {
                        match self.gw_status {
                            MCI_MODE_PLAY => "playing".to_string(),
                            MCI_MODE_PAUSE => "paused".to_string(),
                            MCI_MODE_STOP => "stopped".to_string(),
                            MCI_MODE_OPEN => "open".to_string(),
                            _ => "not ready".to_string(),
                        }
                    } else if lower.starts_with("play") {
                        self.gw_status = MCI_MODE_PLAY;
                        "OK".to_string()
                    } else if lower.starts_with("pause") {
                        self.gw_status = MCI_MODE_PAUSE;
                        "OK".to_string()
                    } else if lower.starts_with("stop") {
                        self.gw_status = MCI_MODE_STOP;
                        "OK".to_string()
                    } else {
                        "OK".to_string()
                    };
                    if let Some(dlg) = &mut self.active_dialog {
                        dlg.set_dlg_item_text(IDC_MCI_RESULT, result);
                    }
                }
                true
            }
            IDCANCEL => {
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    fn options_dlg_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDOK => {
                if let Some(dlg) = self.active_dialog.take() {
                    let mut new_opts = self.gw_options & 3;
                    let mut bit = 4u32;
                    while bit <= 256 {
                        let checked = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == bit)
                            .map(|c| c.checked)
                            .unwrap_or(false);
                        if checked {
                            new_opts |= bit;
                        }
                        bit *= 2;
                    }
                    if (new_opts & IDC_OPT_CONTROL_BAR) != 0 {
                        let caption = dlg
                            .get_dlg_item_text(IDC_OPT_CAPTION_EDIT)
                            .unwrap_or("")
                            .to_string();
                        self.gach_caption = caption;
                        if !self.gach_caption.is_empty() {
                            new_opts |= OPT_CAPTION_PRESENT;
                        } else {
                            new_opts &= !OPT_CAPTION_PRESENT;
                        }
                    }
                    self.gw_options = new_opts;
                    self.dirty = true;
                }
                true
            }
            IDCANCEL => {
                self.active_dialog = None;
                true
            }
            IDC_OPT_CONTROL_BAR => {
                if let Some(dlg) = &mut self.active_dialog {
                    let new_checked = if let Some(c) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_OPT_CONTROL_BAR)
                    {
                        c.checked = !c.checked;
                        c.checked
                    } else {
                        false
                    };
                    if let Some(c) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_OPT_CAPTION_LABEL)
                    {
                        c.enabled = new_checked;
                    }
                    if let Some(c) = dlg
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_OPT_CAPTION_EDIT)
                    {
                        if !new_checked {
                            self.gach_caption = c.text.clone();
                            c.text.clear();
                        } else {
                            c.text = self.gach_caption.clone();
                        }
                        c.enabled = new_checked;
                    }
                }
                true
            }
            IDC_OPT_BORDER
            | IDC_OPT_PLAY_IN_CLIENT
            | IDC_OPT_DITHER
            | IDC_OPT_AUTO_REWIND
            | IDC_OPT_AUTO_REPEAT => {
                if let Some(dlg) = &mut self.active_dialog {
                    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == cmd_id) {
                        if c.enabled {
                            c.checked = !c.checked;
                        }
                    }
                }
                true
            }
            _ => false,
        }
    }

    fn setsel_dlg_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDC_SEL_ALL | IDC_SEL_FROM_RADIO | IDC_SEL_NONE => {
                if let Some(dlg) = &mut self.active_dialog {
                    set_radio_group(dlg, IDC_SEL_ALL, IDC_SEL_NONE, cmd_id);
                }
                true
            }
            IDC_SEL_FROM_EDIT | IDC_SEL_TO_EDIT | IDC_SEL_SIZE_EDIT => {
                if let Some(dlg) = &mut self.active_dialog {
                    set_radio_group(dlg, IDC_SEL_ALL, IDC_SEL_NONE, IDC_SEL_FROM_RADIO);
                }
                true
            }
            IDOK => {
                let Some(dlg) = self.active_dialog.as_ref() else {
                    return false;
                };
                let all_checked = dlg
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_SEL_ALL)
                    .map(|c| c.checked)
                    .unwrap_or(false);
                let none_checked = dlg
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_SEL_NONE)
                    .map(|c| c.checked)
                    .unwrap_or(false);
                let end_limit = self.gdw_media_start.saturating_add(self.gdw_media_length);

                if all_checked {
                    self.sel_start = Some(self.gdw_media_start);
                    self.sel_end = Some(end_limit);
                    self.dirty = true;
                    self.active_dialog = None;
                    return true;
                }
                if none_checked {
                    self.sel_start = None;
                    self.sel_end = None;
                    self.dirty = true;
                    self.active_dialog = None;
                    return true;
                }

                let from_parsed = dlg
                    .get_dlg_item_text(IDC_SEL_FROM_EDIT)
                    .and_then(|s| s.trim().parse::<u32>().ok());
                let to_parsed = dlg
                    .get_dlg_item_text(IDC_SEL_TO_EDIT)
                    .and_then(|s| s.trim().parse::<u32>().ok());

                match (from_parsed, to_parsed) {
                    (Some(from_v), Some(to_v))
                        if to_v >= from_v && from_v >= self.gdw_media_start && to_v <= end_limit =>
                    {
                        self.sel_start = Some(from_v);
                        self.sel_end = Some(to_v);
                        self.dirty = true;
                        self.last_error_string_id = None;
                        self.active_dialog = None;
                    }
                    _ => {
                        // setselDlgProc calls ErrorResBox(..., 100, 140) and keeps dialog open.
                        self.last_error_string_id = Some(140);
                    }
                }
                true
            }
            IDCANCEL => {
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    /// Translates a Win32 accelerator key using `ACCEL_MAIN` (`RT_ACCELERATOR` 1).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Advances active playback by `delta_ms` ticks and updates animation state.
    pub fn tick(&mut self, delta_ms: u32) -> bool {
        if self.gw_status != MCI_MODE_PLAY {
            return false;
        }
        self.anim_tick = self.anim_tick.wrapping_add(1);
        let step = delta_ms.max(1);
        let media_end = self.gdw_media_start.saturating_add(self.gdw_media_length);
        let stop_at = if self.gf_just_played_sel {
            self.sel_end.unwrap_or(media_end).min(media_end)
        } else {
            media_end
        };
        if self.gdw_media_length == 0 {
            return true;
        }
        let next = self.position.saturating_add(step);
        if next >= stop_at {
            if (self.gw_options & IDC_OPT_AUTO_REPEAT) != 0 {
                self.position = if self.gf_just_played_sel {
                    self.sel_start.unwrap_or(self.gdw_media_start)
                } else {
                    self.gdw_media_start
                };
            } else {
                self.gw_status = MCI_MODE_STOP;
                self.position = if (self.gw_options & IDC_OPT_AUTO_REWIND) != 0 {
                    self.gdw_media_start
                } else {
                    stop_at
                };
                if self.gf_close_after_playing {
                    self.closed = true;
                }
            }
        } else {
            self.position = next;
        }
        true
    }

    /// Returns `(x, y, w, h)` of the interactive seekbar groove for `(width, height)`.
    pub fn seekbar_rect(width: u32, height: u32) -> (i32, i32, i32, i32) {
        let w = (width as i32 - 24).max(40);
        let y = (height as i32 - 74).max(46);
        (12, y, w, 14)
    }

    /// Returns `(x, y, w, h)` of transport button `index` (`0..6`: Play, Pause, Stop, Eject, <<, >>).
    pub fn transport_button_rect(index: usize, height: u32) -> (i32, i32, i32, i32) {
        let y = (height as i32 - 52).max(66);
        (12 + (index as i32) * 52, y, 48, 22)
    }

    /// Seeks the timeline position from a client pixel `x` coordinate on the seekbar.
    pub fn seek_to_pixel(&mut self, x: i32, width: u32) -> bool {
        if self.gdw_media_length == 0 {
            return false;
        }
        let (sx, _, sw, _) = Self::seekbar_rect(width, 160);
        if sw <= 0 {
            return false;
        }
        let rel = (x - sx).clamp(0, sw) as u64;
        let offset = (rel * (self.gdw_media_length as u64)) / (sw as u64);
        self.position = self.gdw_media_start.saturating_add(offset as u32);
        true
    }

    /// Handles a left mouse button press on the seekbar or transport buttons.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.active_dialog.is_some() {
            return false;
        }
        let (sx, sy, sw, sh) = Self::seekbar_rect(width, height);
        if x >= sx && x <= sx + sw && y >= sy - 2 && y <= sy + sh + 2 {
            self.seek_dragging = true;
            return self.seek_to_pixel(x, width);
        }
        let cmds = [IDT_PLAY, IDT_PAUSE, IDT_STOP, IDT_EJECT, IDT_RWD, IDT_FWD];
        for (i, &cmd) in cmds.iter().enumerate() {
            let (bx, by, bw, bh) = Self::transport_button_rect(i, height);
            if x >= bx && x < bx + bw && y >= by && y < by + bh {
                return self.wm_command(cmd);
            }
        }
        false
    }

    /// Handles pointer motion while dragging the seekbar thumb.
    pub fn wm_mousemove(&mut self, x: i32, _y: i32, width: u32, _height: u32) -> bool {
        if !self.seek_dragging {
            return false;
        }
        self.seek_to_pixel(x, width)
    }

    /// Ends any active seekbar drag.
    pub fn wm_lbuttonup(&mut self) -> bool {
        if self.seek_dragging {
            self.seek_dragging = false;
            true
        } else {
            false
        }
    }

    /// Renders the active modal dialog or the interactive Media Player client surface to RGBA32.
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

        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_shadow = [0x80, 0x80, 0x80, 0xFF];
        let c_dark = [0x40, 0x40, 0x40, 0xFF];
        let c_accent = [0x0A, 0x24, 0x6A, 0xFF];
        let c_sel = [0x3A, 0x6E, 0xA5, 0xFF];

        // 1. Classic menu bar.
        mplay_fill_rect(&mut buf, w, h, 0, 0, w as i32, 20, bg);
        mplay_fill_rect(&mut buf, w, h, 0, 19, w as i32, 1, c_shadow);
        let mut mx = 8i32;
        for item in ["File", "Edit", "Device", "Scale", "Help"] {
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                mx,
                4,
                item,
                c_black,
                crate::ported::text_render::TextStyle::regular(11.0),
                (w as i32 - 4).max(mx),
            );
            mx += (item.len() as i32) * 7 + 14;
        }

        // 2. Media stage / live animated playback visualizer.
        let (sx, sy, sw, sh) = Self::seekbar_rect(width, height);
        let stage_x = 12i32;
        let stage_y = 26i32;
        let stage_w = (w as i32 - 24).max(40);
        let stage_h = (sy - stage_y - 8).max(16);
        mplay_draw_sunken(&mut buf, w, h, stage_x, stage_y, stage_w, stage_h, c_shadow, c_white);
        mplay_fill_rect(
            &mut buf,
            w,
            h,
            stage_x + 1,
            stage_y + 1,
            (stage_w - 2).max(0),
            (stage_h - 2).max(0),
            [0x10, 0x16, 0x24, 0xFF],
        );

        let bar_count = 16i32;
        let inner_w = (stage_w - 16).max(bar_count);
        let bar_step = (inner_w / bar_count).max(2);
        let bar_w = (bar_step - 2).max(1);
        let max_bar_h = (stage_h - 10).max(4);
        for i in 0..bar_count {
            let phase = self
                .anim_tick
                .wrapping_mul(5)
                .wrapping_add(self.position / 10)
                .wrapping_add((i as u32).wrapping_mul(7));
            let level = if self.gw_status == MCI_MODE_PLAY {
                (((phase % 13) as i32) * max_bar_h) / 12
            } else if self.gw_status == MCI_MODE_PAUSE {
                max_bar_h / 3
            } else {
                2
            }
            .clamp(2, max_bar_h);
            let bx = stage_x + 8 + i * bar_step;
            let by = stage_y + stage_h - 4 - level;
            let bar_col = if self.gw_status == MCI_MODE_PLAY {
                [0x30, 0xD0, 0x70, 0xFF]
            } else if self.gw_status == MCI_MODE_PAUSE {
                [0xD8, 0xB4, 0x38, 0xFF]
            } else {
                [0x46, 0x58, 0x72, 0xFF]
            };
            mplay_fill_rect(&mut buf, w, h, bx, by, bar_w, level, bar_col);
        }

        // 3. Seekbar groove, selection highlight, progress fill, and thumb.
        mplay_draw_sunken(&mut buf, w, h, sx, sy, sw, sh, c_shadow, c_white);
        mplay_fill_rect(&mut buf, w, h, sx + 1, sy + 1, (sw - 2).max(0), (sh - 2).max(0), c_white);
        if self.gdw_media_length > 0 {
            let usable = (sw - 2).max(1) as u64;
            let len = self.gdw_media_length as u64;
            if let (Some(sel_s), Some(sel_e)) = (self.sel_start, self.sel_end) {
                if sel_e > sel_s {
                    let s_off = sel_s.saturating_sub(self.gdw_media_start) as u64;
                    let e_off = sel_e.saturating_sub(self.gdw_media_start).min(self.gdw_media_length) as u64;
                    let x0 = sx + 1 + ((s_off * usable) / len) as i32;
                    let x1 = sx + 1 + ((e_off * usable) / len) as i32;
                    mplay_fill_rect(&mut buf, w, h, x0, sy + 2, (x1 - x0).max(1), sh - 4, [0xB0, 0xC8, 0xE8, 0xFF]);
                }
            }
            let pos_off = self.position.saturating_sub(self.gdw_media_start).min(self.gdw_media_length) as u64;
            let fill_w = ((pos_off * usable) / len) as i32;
            if fill_w > 0 {
                mplay_fill_rect(&mut buf, w, h, sx + 1, sy + 2, fill_w, sh - 4, c_sel);
            }
            let thumb_x = (sx + 1 + fill_w - 4).clamp(sx, sx + sw - 8);
            mplay_draw_raised(&mut buf, w, h, thumb_x, sy - 2, 8, sh + 4, bg, c_white, c_dark);
        }

        // 4. Transport buttons.
        let labels = ["Play", "Pause", "Stop", "Eject", "<<", ">>"];
        let active_modes = [
            Some(MCI_MODE_PLAY),
            Some(MCI_MODE_PAUSE),
            Some(MCI_MODE_STOP),
            Some(MCI_MODE_OPEN),
            None,
            None,
        ];
        for (i, &lbl) in labels.iter().enumerate() {
            let (bx, by, bw, bh) = Self::transport_button_rect(i, height);
            if bx + bw > w as i32 - 4 {
                break;
            }
            let pressed = active_modes[i] == Some(self.gw_status);
            if pressed {
                mplay_fill_rect(&mut buf, w, h, bx, by, bw, bh, c_accent);
                mplay_draw_sunken(&mut buf, w, h, bx, by, bw, bh, c_dark, c_white);
            } else {
                mplay_draw_raised(&mut buf, w, h, bx, by, bw, bh, bg, c_white, c_dark);
            }
            let fg = if pressed { c_white } else { c_black };
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                bx + 8,
                by + 5,
                lbl,
                fg,
                crate::ported::text_render::TextStyle::regular(11.0),
                bx + bw - 2,
            );
        }

        // 5. Status bar.
        let status_y = (h as i32 - 22).max(0);
        mplay_fill_rect(&mut buf, w, h, 0, status_y, w as i32, 22, bg);
        mplay_draw_sunken(&mut buf, w, h, 4, status_y + 2, (w as i32 - 8).max(8), 18, c_shadow, c_white);
        let state_label = match self.gw_status {
            MCI_MODE_PLAY => "Playing",
            MCI_MODE_PAUSE => "Paused",
            MCI_MODE_STOP => "Stopped",
            MCI_MODE_OPEN => "Ejected",
            _ => "Ready",
        };
        let media_name = if !self.cmdline_file.is_empty() {
            self.cmdline_file.as_str()
        } else if self.gw_cur_device > 0 {
            self.devices
                .get((self.gw_cur_device - 1) as usize)
                .map(|d| d.name.as_str())
                .unwrap_or("Media")
        } else {
            "No device"
        };
        let status = format!(
            "{media_name} - {state_label} ({}/{})",
            self.position, self.gdw_media_length
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            10,
            status_y + 6,
            &status,
            c_black,
            crate::ported::text_render::TextStyle::regular(11.0),
            (w as i32 - 8).max(10),
        );

        buf
    }
}

fn mplay_fill_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    rgba: [u8; 4],
) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + rw).min(w as i32).max(0) as usize;
    let y1 = (y + rh).min(h as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let idx = row + px * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn mplay_draw_sunken(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    tl: [u8; 4],
    br: [u8; 4],
) {
    mplay_fill_rect(buf, w, h, x, y, rw, 1, tl);
    mplay_fill_rect(buf, w, h, x, y, 1, rh, tl);
    mplay_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, br);
    mplay_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, br);
}

fn mplay_draw_raised(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    face: [u8; 4],
    tl: [u8; 4],
    br: [u8; 4],
) {
    mplay_fill_rect(buf, w, h, x, y, rw, rh, face);
    mplay_fill_rect(buf, w, h, x, y, rw, 1, tl);
    mplay_fill_rect(buf, w, h, x, y, 1, rh, tl);
    mplay_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, br);
    mplay_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, br);
}

fn set_radio_group(tree: &mut RecompDialogTree, first: u32, last: u32, checked_id: u32) {
    for c in &mut tree.children {
        if c.control_id >= first && c.control_id <= last {
            c.checked = c.control_id == checked_id;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_mplay32_exe() {
        assert_eq!(ALL_DIALOGS.len(), 3);
        assert_eq!(ALL_NAMED_DIALOGS.len(), 3);
        assert_eq!(DLG_MCI_STRING.controls.len(), 6);
        assert_eq!(DLG_OPTIONS.controls.len(), 12);
        assert_eq!(DLG_SETSELECTION.controls.len(), 11);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 29);

        assert_eq!(ALL_MENUS.len(), 1);
        assert_eq!(MENU_MPLAYER.len(), 5);
        assert_eq!(MENU_MPLAYER[0].text, "&File");
        assert_eq!(MENU_MPLAYER[0].children.len(), 4);
        assert_eq!(MENU_MPLAYER[1].text, "&Edit");
        assert_eq!(MENU_MPLAYER[1].children.len(), 4);
        assert_eq!(MENU_MPLAYER[2].text, "&Device");
        assert_eq!(MENU_MPLAYER[2].children.len(), 5);
        assert_eq!(MENU_MPLAYER[3].text, "&Scale");
        assert_eq!(MENU_MPLAYER[3].children.len(), 3);
        assert_eq!(MENU_MPLAYER[4].text, "&Help");
        assert_eq!(MENU_MPLAYER[4].children.len(), 3);

        assert_eq!(ACCEL_MAIN.len(), 21);
        assert_eq!(STRINGS.len(), 90);
        assert_eq!(load_string(100), Some("Media Player"));
        assert_eq!(load_string(121), Some("Set Selection - Time Mode"));
        assert_eq!(load_string(147), Some("MPLAYER.CHM"));
        assert_eq!(load_string(501), Some("Play"));
        assert_eq!(load_string(512), Some("Scroll Forward"));
    }

    #[test]
    fn dialogs_instantiate_in_exact_dlgtemplate_hwnd_order() {
        let mut app = WinXpMPlay32Recomp::default();
        for &(name, spec) in ALL_NAMED_DIALOGS {
            let tree = app.open_dialog_by_name(name).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
                assert_eq!(
                    hwnd.rect,
                    DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy)
                );
            }
        }
    }

    #[test]
    fn live_wm_command_dispatch_covers_transport_scale_zoom_and_dialogs() {
        let mut app = WinXpMPlay32Recomp::default();

        // Accelerators (RT_ACCELERATOR 1).
        assert_eq!(app.translate_accelerator(1, 112), Some(IDM_HELP_TOPICS as u16));
        assert_eq!(app.translate_accelerator(9, 116), Some(IDM_MCISTRING as u16));
        assert_eq!(app.translate_accelerator(9, 50), Some(IDM_ZOOM2 as u16));
        assert_eq!(app.translate_accelerator(9, 45), Some(IDM_COPY_OBJECT as u16));

        // Playing before opening a device reports string 109 (not ready or open).
        assert!(app.wm_command(IDM_PLAYSEL));
        assert_eq!(app.last_error_string_id, Some(109));
        assert!(!app.wm_command(IDM_MCISTRING));

        // Choose device 1 (Video for Windows, cmd = 401 -> MPlayer_OnCommand_Default).
        assert!(app.wm_command(IDM_DEVICE_NONE + 1));
        assert_eq!(app.gw_device_id, 1);
        assert_eq!(app.gw_status, MCI_MODE_STOP);
        assert_eq!(app.gdw_media_length, 1000);

        // Transport: Play, Pause, Resume, Stop, Zoom, Scale, MarkIn/MarkOut.
        assert!(app.wm_command(IDT_PLAY));
        assert_eq!(app.gw_status, MCI_MODE_PLAY);
        assert!(app.wm_command(IDM_PLAYTOGGLE));
        assert_eq!(app.gw_status, MCI_MODE_PAUSE);
        assert!(app.wm_command(IDT_PAUSE));
        assert_eq!(app.gw_status, MCI_MODE_PLAY);
        assert!(app.wm_command(IDT_FWD));
        assert_eq!(app.position, 100);
        assert!(app.wm_command(IDT_MARKIN));
        assert!(app.wm_command(IDT_FWD));
        assert!(app.wm_command(IDT_MARKOUT));
        assert_eq!(app.sel_start, Some(100));
        assert_eq!(app.sel_end, Some(200));
        assert!(app.wm_command(IDM_ZOOM3));
        assert_eq!(app.zoom_factor, 3);
        assert!(app.wm_command(IDM_SCALE_FRAMES));
        assert_eq!(app.gw_cur_scale, SCALE_FRAMES);

        // Set Selection dialog (IDM_SELECTION = 112 -> SETSELECTION).
        assert!(app.wm_command(IDM_SELECTION));
        let sel_dlg = app.active_dialog().expect("SETSELECTION open");
        assert_eq!(sel_dlg.dialog_res_id, IDD_SETSELECTION);
        assert_eq!(sel_dlg.title, "Set Selection - Frame Mode");
        assert_eq!(sel_dlg.get_dlg_item_text(IDC_SEL_FROM_EDIT), Some("100"));
        assert_eq!(sel_dlg.get_dlg_item_text(IDC_SEL_TO_EDIT), Some("200"));
        assert_eq!(sel_dlg.get_dlg_item_text(IDC_SEL_SIZE_EDIT), Some("100"));
        assert!(app.wm_command(IDC_SEL_ALL));
        assert!(app.wm_command(IDOK));
        assert!(app.active_dialog().is_none());
        assert_eq!(app.sel_start, Some(0));
        assert_eq!(app.sel_end, Some(1000));

        // Options dialog (IDM_OPTIONS = 111 -> OPTIONS).
        assert!(app.wm_command(IDM_OPTIONS));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_OPTIONS);
        assert!(app.wm_command(IDC_OPT_AUTO_REPEAT));
        assert!(app.wm_command(IDC_OPT_AUTO_REWIND));
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_OPT_CAPTION_EDIT, "Clip Caption");
        assert!(app.wm_command(IDOK));
        assert!(app.active_dialog().is_none());
        assert_ne!(app.gw_options & IDC_OPT_AUTO_REPEAT, 0);
        assert_ne!(app.gw_options & IDC_OPT_AUTO_REWIND, 0);
        assert_ne!(app.gw_options & OPT_CAPTION_PRESENT, 0);
        assert_eq!(app.gach_caption, "Clip Caption");

        // Send MCI String Command dialog (IDM_MCISTRING = 225 -> dialog 942).
        assert!(app.wm_command(IDM_MCISTRING));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_MCI_STRING);
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_MCI_COMMAND, "  status mode  ");
        assert!(app.wm_command(IDOK));
        assert_eq!(
            app.active_dialog()
                .unwrap()
                .get_dlg_item_text(IDC_MCI_COMMAND),
            Some("status mode")
        );
        assert_eq!(
            app.active_dialog()
                .unwrap()
                .get_dlg_item_text(IDC_MCI_RESULT),
            Some("playing")
        );
        assert!(app.wm_command(IDCANCEL));
        assert!(app.active_dialog().is_none());

        // Help, About, Close, and Exit.
        assert!(app.wm_command(IDM_HELP_TOPICS));
        assert!(app.help_requested);
        assert!(app.wm_command(IDM_ABOUT));
        assert!(app.about_shown);
        assert!(app.wm_command(IDM_CLOSE));
        assert_eq!(app.gw_device_id, 0);
        assert_eq!(app.gw_cur_scale, SCALE_NONE);
        assert!(app.wm_command(IDM_EXIT));
        assert!(app.closed);
    }

    #[test]
    fn scan_cmdline_parses_play_open_close_embedding_and_quoted_paths() {
        let play_close = WinXpMPlay32Recomp::from_cmdline("/play /close \"C:\\Media\\intro.avi\"");
        assert!(play_close.gf_play_only);
        assert!(play_close.gf_close_after_playing);
        assert!(!play_close.gf_open_dialog);
        assert_eq!(play_close.cmdline_file, "C:\\Media\\intro.avi");

        let embed = WinXpMPlay32Recomp::from_cmdline("-embedding C:\\ignored.wav");
        assert!(embed.gf_run_with_embedding_flag);
        assert!(embed.gf_play_only);
        assert!(embed.cmdline_file.is_empty());
    }

    #[test]
    fn live_playback_ticks_seekbar_drag_and_frame_diffs() {
        let mut app = WinXpMPlay32Recomp::from_cmdline("\"C:\\Media\\demo.avi\"");
        assert!(app.open_device(1)); // Video for Windows, length 1000
        let (w, h) = (360u32, 160u32);

        let frame_stopped = app.render_rgba32(w, h);
        assert_eq!(frame_stopped.len(), (w * h * 4) as usize);

        // Click Play button and verify state + frame change.
        let (px, py, _, _) = WinXpMPlay32Recomp::transport_button_rect(0, h);
        assert!(app.wm_lbuttondown(px + 6, py + 6, w, h));
        assert_eq!(app.gw_status, MCI_MODE_PLAY);
        let frame_play0 = app.render_rgba32(w, h);
        assert_ne!(frame_stopped, frame_play0, "Play must change rendered frame");

        // Advance playback ticks and verify distinct RGBA32 frames on each tick.
        assert!(app.tick(100));
        assert_eq!(app.position, 100);
        let frame_tick1 = app.render_rgba32(w, h);
        assert_ne!(frame_play0, frame_tick1, "Tick 1 must update RGBA32 frame");

        assert!(app.tick(100));
        assert_eq!(app.position, 200);
        let frame_tick2 = app.render_rgba32(w, h);
        assert_ne!(frame_tick1, frame_tick2, "Tick 2 must update RGBA32 frame");

        // Pause halts tick progression and updates button/visualizer frame.
        let (pux, puy, _, _) = WinXpMPlay32Recomp::transport_button_rect(1, h);
        assert!(app.wm_lbuttondown(pux + 6, puy + 6, w, h));
        assert_eq!(app.gw_status, MCI_MODE_PAUSE);
        assert!(!app.tick(100));
        assert_eq!(app.position, 200);
        let frame_paused = app.render_rgba32(w, h);
        assert_ne!(frame_tick2, frame_paused, "Pause must update rendered frame");

        // Seekbar drag moves position live and changes RGBA32 output.
        let (sx, sy, sw, _) = WinXpMPlay32Recomp::seekbar_rect(w, h);
        assert!(app.wm_lbuttondown(sx + sw / 2, sy + 4, w, h));
        assert!(app.seek_dragging);
        let pos_mid = app.position;
        assert!(pos_mid >= 450 && pos_mid <= 550);
        assert!(app.wm_mousemove(sx + (sw * 3) / 4, sy + 4, w, h));
        assert!(app.position > pos_mid);
        assert!(app.wm_lbuttonup());
        assert!(!app.seek_dragging);
        let frame_seeked = app.render_rgba32(w, h);
        assert_ne!(frame_paused, frame_seeked, "Seekbar drag must change rendered frame");

        // Stop rewinds to start and changes rendered frame.
        let (stx, sty, _, _) = WinXpMPlay32Recomp::transport_button_rect(2, h);
        assert!(app.wm_lbuttondown(stx + 6, sty + 6, w, h));
        assert_eq!(app.gw_status, MCI_MODE_STOP);
        assert_eq!(app.position, 0);
        let frame_stop2 = app.render_rgba32(w, h);
        assert_ne!(frame_seeked, frame_stop2);
    }

    #[test]
    fn mplay32_invokes_host_truetype_text_renderer() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static CALLS: AtomicUsize = AtomicUsize::new(0);
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _clip: i32,
        ) {
            if !text.is_empty() {
                CALLS.fetch_add(1, Ordering::SeqCst);
            }
        }
        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.len() as i32) * 7
        }

        CALLS.store(0, Ordering::SeqCst);
        let mut app = WinXpMPlay32Recomp::default();
        app.open_device(1);
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(360, 160);
        drop(_guard);
        assert!(
            CALLS.load(Ordering::SeqCst) > 0,
            "winxp_mplay32 must render text via draw_text_rgba32"
        );
    }
}
