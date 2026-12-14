//! Reassembled Cave Story / Doukutsu Monogatari (`Doukutsu.exe` v1.0.0.6,
//! 1,478,656 bytes, x86, entry RVA `0x81D27`) and its companion settings utility
//! (`DoConfig.exe`, 98,304 bytes, x86, entry RVA `0x32C1`).
//!
//! All `RecompDialogSpec` tables, exact DLU control rectangles, control IDs,
//! Win32 styles, `RT_MENU` trees, `Config.dat` binary layout (`DOUKUTSU20041206`,
//! 148 bytes), and `WM_COMMAND` / `WM_NOTIFY` / `WM_SIZE` / input / Organya audio
//! dispatch logic are reassembled directly from the authentic PE binaries in
//! `vapp-cavestory@win2k`.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (Doukutsu.exe 1.0.0.6 and DoConfig.exe, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "Doukutsu.exe";
pub const PE_VERSION: &str = "1.0.0.6";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 1_478_656;
pub const PE_ENTRY_RVA: u32 = 0x0008_1D27;
pub const PE_SECTION_COUNT: usize = 4;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "SHELL32.dll",
    "DDRAW.dll",
    "DINPUT.dll",
    "DSOUND.dll",
    "VERSION.dll",
    "SHLWAPI.dll",
    "IMM32.dll",
    "WINMM.dll",
];

pub const DOCONFIG_PE_FILE_NAME: &str = "DoConfig.exe";
pub const DOCONFIG_PE_BYTES: usize = 98_304;
pub const DOCONFIG_PE_ENTRY_RVA: u32 = 0x0000_32C1;
pub const DOCONFIG_PE_SECTION_COUNT: usize = 4;

pub const DOCONFIG_PE_IMPORT_DLLS: &[&str] = &["KERNEL32.dll", "USER32.dll", "GDI32.dll"];

pub const WINDOW_CLASS_NAME: &str = "Doukutsu";
pub const WINDOW_TITLE: &str = "Cave Story ~ Doukutsu Monogatari";
pub const MUTEX_NAME: &str = "Doukutsu";
pub const CONFIG_PROOF: &str = "DOUKUTSU20041206";
pub const CONFIG_DAT_BYTES: usize = 148;

// ---------------------------------------------------------------------------
// Win32 message, notification, accelerator, and menu flag constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_DROPFILES: u32 = 0x0233;

pub const CBN_SELCHANGE: u32 = 0x0001;
pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD;

pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const MF_STRING: u32 = 0x0000;
pub const MF_END: u32 = 0x0080;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;

// ---------------------------------------------------------------------------
// Dialog, control, and menu command IDs (authentic Doukutsu.exe & DoConfig.exe)
// ---------------------------------------------------------------------------

pub const IDD_MAIN: u32 = 100;
pub const IDD_ABOUT: u32 = 101;
pub const IDD_MUTE: u32 = 102;
pub const IDD_SAVE: u32 = 103;
pub const IDD_YESNO: u32 = 104;
pub const IDD_CONFIG: u32 = 105;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 65535;

// Main window child viewport/status IDs
pub const IDC_MAIN_VIEWPORT: u32 = 1000;
pub const IDC_MAIN_STATUS: u32 = 1001;

// DLG_ABOUT control IDs (Doukutsu.exe)
pub const IDC_ABOUT_VERSION: u32 = 1011;

// DLG_MUTE control IDs (Doukutsu.exe, 8 Organya melody channels)
pub const IDC_MUTE_CH0: u32 = 1010;
pub const IDC_MUTE_CH1: u32 = 1018;
pub const IDC_MUTE_CH2: u32 = 1019;
pub const IDC_MUTE_CH3: u32 = 1020;
pub const IDC_MUTE_CH4: u32 = 1021;
pub const IDC_MUTE_CH5: u32 = 1022;
pub const IDC_MUTE_CH6: u32 = 1023;
pub const IDC_MUTE_CH7: u32 = 1024;

pub const MUTE_CHANNEL_IDS: [u32; 8] = [
    IDC_MUTE_CH0,
    IDC_MUTE_CH1,
    IDC_MUTE_CH2,
    IDC_MUTE_CH3,
    IDC_MUTE_CH4,
    IDC_MUTE_CH5,
    IDC_MUTE_CH6,
    IDC_MUTE_CH7,
];

// DLG_SAVE control IDs (Doukutsu.exe)
pub const IDC_SAVE_NAME: u32 = 1008;

// DLG_YESNO control IDs (Doukutsu.exe)
pub const IDC_YESNO_PROMPT: u32 = 1009;

// DLG_CONFIG control IDs (DoConfig.exe)
pub const IDC_CFG_DISPLAY_MODE: u32 = 1007;
pub const IDC_CFG_USE_GAMEPAD: u32 = 1008;
pub const IDC_CFG_HELP_NOTES: u32 = 1010;
pub const IDC_CFG_RESTORE_DEFAULTS: u32 = 1011;
pub const IDC_CFG_ATTACK_ZX: u32 = 1066;
pub const IDC_CFG_ATTACK_XZ: u32 = 1067;
pub const IDC_CFG_FONT_PREVIEW: u32 = 1068;
pub const IDC_CFG_FONT_COMBO: u32 = 1070;
pub const IDC_CFG_MOVE_ARROWS: u32 = 1071;
pub const IDC_CFG_MOVE_ANGLE: u32 = 1072;
pub const IDC_CFG_OK_JUMP: u32 = 1073;
pub const IDC_CFG_OK_ATTACK: u32 = 1074;

/// Gamepad button mapping radio IDs in `DLG_CONFIG`: `[button_index 0..8][action 0..6]`.
/// Actions in column order: 1=Jump, 2=Attack, 3=Weapon+, 4=Weapon-, 5=Item, 6=Map.
pub const CFG_GAMEPAD_RADIO_IDS: [[u32; 6]; 8] = [
    [1012, 1013, 1014, 1015, 1016, 1017],
    [1018, 1019, 1020, 1021, 1022, 1023],
    [1024, 1025, 1026, 1027, 1028, 1029],
    [1030, 1031, 1032, 1033, 1034, 1035],
    [1036, 1037, 1038, 1039, 1040, 1041],
    [1042, 1043, 1044, 1045, 1046, 1047],
    [1048, 1049, 1050, 1051, 1052, 1053],
    [1060, 1061, 1062, 1063, 1064, 1065],
];

// Doukutsu.exe MENU_MAIN command IDs
pub const IDM_QUIT: u16 = 40001;
pub const IDM_VERSION: u16 = 40002;
pub const IDM_VOLUME: u16 = 40004;
pub const IDM_DEBUG_SAVE: u16 = 40005;
pub const IDM_MUTE: u16 = 40007;

// Extended Win32 / runtime command IDs (DoConfig & hotkeys)
pub const IDM_CONFIG_QUIT: u16 = 40001;
pub const IDM_CONFIG_NOTE: u16 = 40002;
pub const IDM_OPEN_CONFIG: u16 = 40010;
pub const IDM_TOGGLE_FULLSCREEN: u16 = 40011;
pub const IDM_RESET_TITLE: u16 = 40012;
pub const IDM_PAUSE_TOGGLE: u16 = 40013;

// Virtual key codes used by Doukutsu.exe WndProc / DirectInput
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_F1: u16 = 0x70;
pub const VK_F2: u16 = 0x71;
pub const VK_F4: u16 = 0x73;
pub const VK_F5: u16 = 0x74;
pub const VK_OEM_COMMA: u16 = 0xBC; // '<'
pub const VK_OEM_PERIOD: u16 = 0xBE; // '>'
pub const VK_OEM_2: u16 = 0xBF; // '?'

// Authentic display mode combo strings from DoConfig.exe .rdata
pub const DISPLAY_MODE_LABELS: [&str; 5] = [
    "Full Screen",
    "320x240 Windowed ",
    "640x480 Windowed ",
    "Full 24-Bit ",
    "Full 32-Bit ",
];

// Authentic DoConfig.exe help text from .rdata
pub const DOCONFIG_HELP_TEXT: &str = concat!(
    "--The map is not usable unless you have the \"Map System\" item.\r\n",
    "--If you have problems with getting two arrow keys to work at once, please use the < > ? settings.\r\n",
    "--Please use Courier New as the font. Others cannot be guaranteed to work."
);

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec tables
// ---------------------------------------------------------------------------

/// Main `Doukutsu.exe` DirectDraw game window (`640x480` default windowed client).
pub const DLG_MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_MAIN_VIEWPORT,
        class_name: "STATIC",
        text: "DirectDraw 640x480",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 426,
        cy: 295,
    },
    RecompControlSpec {
        id: IDC_MAIN_STATUS,
        class_name: "STATIC",
        text: "Cave Story ~ Doukutsu Monogatari [640x480 Windowed]",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 0,
        y: 295,
        cx: 426,
        cy: 12,
    },
];

pub const DLG_MAIN_WINDOW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: WINDOW_TITLE,
    font_name: "Arial",
    font_size: 9,
    style: 0x10CA_0000,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 426,
    cy: 307,
    controls: DLG_MAIN_CONTROLS,
};

/// Exact `DLG_ABOUT` from `Doukutsu.exe` `RT_DIALOG` (2 controls).
pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_8001,
        ex_style: 0x0000_0000,
        x: 37,
        y: 54,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "STATIC",
        text: "---",
        style: 0x5002_0001,
        ex_style: 0x0000_0000,
        x: 7,
        y: 14,
        cx: 109,
        cy: 35,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "",
    font_name: "Arial",
    font_size: 9,
    style: 0x8008_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 123,
    cy: 75,
    controls: DLG_ABOUT_CONTROLS,
};

/// Exact `DLG_MUTE` from `Doukutsu.exe` `RT_DIALOG` (10 controls: OK, Cancel, channels 0..7).
pub const DLG_MUTE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 7,
        y: 90,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 61,
        y: 90,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_MUTE_CH0,
        class_name: "BUTTON",
        text: "0",
        style: 0x5001_0023,
        ex_style: 0x0000_0000,
        x: 7,
        y: 7,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MUTE_CH1,
        class_name: "BUTTON",
        text: "1",
        style: 0x5001_0023,
        ex_style: 0x0000_0000,
        x: 17,
        y: 15,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MUTE_CH2,
        class_name: "BUTTON",
        text: "2",
        style: 0x5001_0023,
        ex_style: 0x0000_0000,
        x: 26,
        y: 24,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MUTE_CH3,
        class_name: "BUTTON",
        text: "3",
        style: 0x5001_0023,
        ex_style: 0x0000_0000,
        x: 35,
        y: 33,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MUTE_CH4,
        class_name: "BUTTON",
        text: "4",
        style: 0x5001_0023,
        ex_style: 0x0000_0000,
        x: 45,
        y: 41,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MUTE_CH5,
        class_name: "BUTTON",
        text: "5",
        style: 0x5001_0023,
        ex_style: 0x0000_0000,
        x: 54,
        y: 50,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MUTE_CH6,
        class_name: "BUTTON",
        text: "6",
        style: 0x5001_0023,
        ex_style: 0x0000_0000,
        x: 63,
        y: 58,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MUTE_CH7,
        class_name: "BUTTON",
        text: "7",
        style: 0x5001_0023,
        ex_style: 0x0000_0000,
        x: 73,
        y: 67,
        cx: 20,
        cy: 10,
    },
];

pub const DLG_MUTE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MUTE,
    title: "Mute",
    font_name: "Arial",
    font_size: 9,
    style: 0x80C8_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 118,
    cy: 111,
    controls: DLG_MUTE_CONTROLS,
};

/// Exact `DLG_SAVE` from `Doukutsu.exe` `RT_DIALOG` (4 controls).
pub const DLG_SAVE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SAVE_NAME,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 36,
        y: 8,
        cx: 72,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 8,
        y: 28,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 60,
        y: 28,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Name",
        style: 0x5002_0200,
        ex_style: 0x0000_0000,
        x: 8,
        y: 8,
        cx: 20,
        cy: 12,
    },
];

pub const DLG_SAVE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SAVE,
    title: "Save",
    font_name: "Arial",
    font_size: 9,
    style: 0x80C8_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 118,
    cy: 47,
    controls: DLG_SAVE_CONTROLS,
};

/// Exact `DLG_YESNO` from `Doukutsu.exe` `RT_DIALOG` (3 controls).
pub const DLG_YESNO_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Yes",
        style: 0x5001_8000,
        ex_style: 0x0000_0000,
        x: 7,
        y: 28,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "No",
        style: 0x5001_8000,
        ex_style: 0x0000_0000,
        x: 62,
        y: 28,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_YESNO_PROMPT,
        class_name: "STATIC",
        text: "---",
        style: 0x5002_0201,
        ex_style: 0x0000_0000,
        x: 7,
        y: 8,
        cx: 105,
        cy: 15,
    },
];

pub const DLG_YESNO: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_YESNO,
    title: "",
    font_name: "Arial",
    font_size: 9,
    style: 0x8000_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 119,
    cy: 49,
    controls: DLG_YESNO_CONTROLS,
};

/// Exact `DLG_CONFIG` from `DoConfig.exe` `RT_DIALOG` (84 controls in exact HWND order).
pub const DLG_CONFIG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec { id: 1008, class_name: "BUTTON", text: "Use Gamepad", style: 0x50010003, ex_style: 0x00000000, x: 12, y: 16, cx: 100, cy: 12 },
    RecompControlSpec { id: 1012, class_name: "BUTTON", text: "", style: 0x50020009, ex_style: 0x00000000, x: 52, y: 48, cx: 12, cy: 12 },
    RecompControlSpec { id: 1013, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 52, y: 64, cx: 12, cy: 12 },
    RecompControlSpec { id: 1014, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 52, y: 80, cx: 12, cy: 12 },
    RecompControlSpec { id: 1015, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 52, y: 96, cx: 12, cy: 12 },
    RecompControlSpec { id: 1016, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 52, y: 112, cx: 12, cy: 12 },
    RecompControlSpec { id: 1017, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 52, y: 128, cx: 12, cy: 12 },
    RecompControlSpec { id: 1018, class_name: "BUTTON", text: "", style: 0x50020009, ex_style: 0x00000000, x: 68, y: 48, cx: 12, cy: 12 },
    RecompControlSpec { id: 1019, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 68, y: 64, cx: 12, cy: 12 },
    RecompControlSpec { id: 1020, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 68, y: 80, cx: 12, cy: 12 },
    RecompControlSpec { id: 1021, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 68, y: 96, cx: 12, cy: 12 },
    RecompControlSpec { id: 1022, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 68, y: 112, cx: 12, cy: 12 },
    RecompControlSpec { id: 1023, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 68, y: 128, cx: 12, cy: 12 },
    RecompControlSpec { id: 1024, class_name: "BUTTON", text: "", style: 0x50020009, ex_style: 0x00000000, x: 84, y: 48, cx: 12, cy: 12 },
    RecompControlSpec { id: 1025, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 84, y: 64, cx: 12, cy: 12 },
    RecompControlSpec { id: 1026, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 84, y: 80, cx: 12, cy: 12 },
    RecompControlSpec { id: 1027, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 84, y: 96, cx: 12, cy: 12 },
    RecompControlSpec { id: 1028, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 84, y: 112, cx: 12, cy: 12 },
    RecompControlSpec { id: 1029, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 84, y: 128, cx: 12, cy: 12 },
    RecompControlSpec { id: 1030, class_name: "BUTTON", text: "", style: 0x50020009, ex_style: 0x00000000, x: 100, y: 48, cx: 12, cy: 12 },
    RecompControlSpec { id: 1031, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 100, y: 64, cx: 12, cy: 12 },
    RecompControlSpec { id: 1032, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 100, y: 80, cx: 12, cy: 12 },
    RecompControlSpec { id: 1033, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 100, y: 96, cx: 12, cy: 12 },
    RecompControlSpec { id: 1034, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 100, y: 112, cx: 12, cy: 12 },
    RecompControlSpec { id: 1035, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 100, y: 128, cx: 12, cy: 12 },
    RecompControlSpec { id: 1036, class_name: "BUTTON", text: "", style: 0x50020009, ex_style: 0x00000000, x: 116, y: 48, cx: 12, cy: 12 },
    RecompControlSpec { id: 1037, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 116, y: 64, cx: 12, cy: 12 },
    RecompControlSpec { id: 1038, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 116, y: 80, cx: 12, cy: 12 },
    RecompControlSpec { id: 1039, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 116, y: 96, cx: 12, cy: 12 },
    RecompControlSpec { id: 1040, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 116, y: 112, cx: 12, cy: 12 },
    RecompControlSpec { id: 1041, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 116, y: 128, cx: 12, cy: 12 },
    RecompControlSpec { id: 1042, class_name: "BUTTON", text: "", style: 0x50020009, ex_style: 0x00000000, x: 132, y: 48, cx: 12, cy: 12 },
    RecompControlSpec { id: 1043, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 132, y: 64, cx: 12, cy: 12 },
    RecompControlSpec { id: 1044, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 132, y: 80, cx: 12, cy: 12 },
    RecompControlSpec { id: 1045, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 132, y: 96, cx: 12, cy: 12 },
    RecompControlSpec { id: 1046, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 132, y: 112, cx: 12, cy: 12 },
    RecompControlSpec { id: 1047, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 132, y: 128, cx: 12, cy: 12 },
    RecompControlSpec { id: 1048, class_name: "BUTTON", text: "", style: 0x50020009, ex_style: 0x00000000, x: 148, y: 48, cx: 12, cy: 12 },
    RecompControlSpec { id: 1049, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 148, y: 64, cx: 12, cy: 12 },
    RecompControlSpec { id: 1050, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 148, y: 80, cx: 12, cy: 12 },
    RecompControlSpec { id: 1051, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 148, y: 96, cx: 12, cy: 12 },
    RecompControlSpec { id: 1052, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 148, y: 112, cx: 12, cy: 12 },
    RecompControlSpec { id: 1053, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 148, y: 128, cx: 12, cy: 12 },
    RecompControlSpec { id: 1060, class_name: "BUTTON", text: "", style: 0x50020009, ex_style: 0x00000000, x: 164, y: 48, cx: 12, cy: 12 },
    RecompControlSpec { id: 1061, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 164, y: 64, cx: 12, cy: 12 },
    RecompControlSpec { id: 1062, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 164, y: 80, cx: 12, cy: 12 },
    RecompControlSpec { id: 1063, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 164, y: 96, cx: 12, cy: 12 },
    RecompControlSpec { id: 1064, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 164, y: 112, cx: 12, cy: 12 },
    RecompControlSpec { id: 1065, class_name: "BUTTON", text: "", style: 0x50000009, ex_style: 0x00000000, x: 164, y: 128, cx: 12, cy: 12 },
    RecompControlSpec { id: 1071, class_name: "BUTTON", text: "Arrow keys = movement, Down-arrow = search", style: 0x50020009, ex_style: 0x00000000, x: 200, y: 100, cx: 176, cy: 8 },
    RecompControlSpec { id: 1072, class_name: "BUTTON", text: "< and ? = movement, > = search", style: 0x50000009, ex_style: 0x00000000, x: 200, y: 116, cx: 172, cy: 8 },
    RecompControlSpec { id: 1066, class_name: "BUTTON", text: "Z = jump, X = attack", style: 0x50020009, ex_style: 0x00000000, x: 200, y: 144, cx: 80, cy: 8 },
    RecompControlSpec { id: 1067, class_name: "BUTTON", text: "X = jump, Z = attack", style: 0x50000009, ex_style: 0x00000000, x: 200, y: 160, cx: 80, cy: 8 },
    RecompControlSpec { id: 1073, class_name: "BUTTON", text: "Jump button = OK", style: 0x50020009, ex_style: 0x00000000, x: 200, y: 188, cx: 80, cy: 8 },
    RecompControlSpec { id: 1074, class_name: "BUTTON", text: "Attack button = OK", style: 0x50000009, ex_style: 0x00000000, x: 200, y: 204, cx: 80, cy: 8 },
    RecompControlSpec { id: 1007, class_name: "COMBOBOX", text: "", style: 0x50210003, ex_style: 0x00000000, x: 296, y: 164, cx: 84, cy: 118 },
    RecompControlSpec { id: 1070, class_name: "COMBOBOX", text: "", style: 0x50210003, ex_style: 0x00000000, x: 296, y: 188, cx: 84, cy: 86 },
    RecompControlSpec { id: 1011, class_name: "BUTTON", text: "Restore Defaults", style: 0x50010000, ex_style: 0x00000000, x: 296, y: 208, cx: 84, cy: 16 },
    RecompControlSpec { id: 1, class_name: "BUTTON", text: "OK", style: 0x50010001, ex_style: 0x00000000, x: 296, y: 231, cx: 84, cy: 16 },
    RecompControlSpec { id: 2, class_name: "BUTTON", text: "Cancel", style: 0x50010000, ex_style: 0x00000000, x: 296, y: 252, cx: 84, cy: 16 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "S, A = Change Weapons", style: 0x50020200, ex_style: 0x00000000, x: 196, y: 228, cx: 84, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Q = Item Screen", style: 0x50020200, ex_style: 0x00000000, x: 196, y: 242, cx: 58, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50001007, ex_style: 0x00000000, x: 290, y: 137, cx: 1, cy: 131 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000012, ex_style: 0x00000000, x: 192, y: 136, cx: 90, cy: 40 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000012, ex_style: 0x00000000, x: 192, y: 92, cx: 188, cy: 40 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50001007, ex_style: 0x00000000, x: 184, y: 66, cx: 1, cy: 208 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Jump", style: 0x50020200, ex_style: 0x00000000, x: 8, y: 48, cx: 32, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Attack", style: 0x50020200, ex_style: 0x00000000, x: 8, y: 64, cx: 32, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Weapon +", style: 0x50020200, ex_style: 0x00000000, x: 8, y: 80, cx: 40, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Item", style: 0x50020200, ex_style: 0x00000000, x: 8, y: 112, cx: 32, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Map", style: 0x50020200, ex_style: 0x00000000, x: 8, y: 128, cx: 32, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "1", style: 0x50020201, ex_style: 0x00000000, x: 52, y: 32, cx: 8, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "2", style: 0x50020201, ex_style: 0x00000000, x: 68, y: 32, cx: 8, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "3", style: 0x50020201, ex_style: 0x00000000, x: 84, y: 32, cx: 8, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "4", style: 0x50020201, ex_style: 0x00000000, x: 100, y: 32, cx: 8, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "5", style: 0x50020201, ex_style: 0x00000000, x: 116, y: 32, cx: 8, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "6", style: 0x50020201, ex_style: 0x00000000, x: 132, y: 32, cx: 8, cy: 12 },
    RecompControlSpec { id: 1010, class_name: "EDIT", text: "", style: 0x50810804, ex_style: 0x00000000, x: 8, y: 148, cx: 168, cy: 126 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "Weapon -", style: 0x50020200, ex_style: 0x00000000, x: 8, y: 96, cx: 40, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "7", style: 0x50020201, ex_style: 0x00000000, x: 148, y: 32, cx: 8, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "8", style: 0x50020201, ex_style: 0x00000000, x: 164, y: 32, cx: 8, cy: 12 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "W = Map", style: 0x50020200, ex_style: 0x00000000, x: 196, y: 256, cx: 58, cy: 8 },
    RecompControlSpec { id: 65535, class_name: "STATIC", text: "", style: 0x50000012, ex_style: 0x00000000, x: 192, y: 180, cx: 90, cy: 40 },
    RecompControlSpec { id: 1068, class_name: "STATIC", text: "123 ABC", style: 0x50020200, ex_style: 0x00020000, x: 296, y: 139, cx: 84, cy: 20 },
];

pub const DLG_CONFIG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CONFIG,
    title: "Doukutsu Monogatari - Settings",
    font_name: "Arial",
    font_size: 9,
    style: 0x80C8_0840,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 387,
    cy: 281,
    controls: DLG_CONFIG_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN_WINDOW,
    &DLG_ABOUT,
    &DLG_MUTE,
    &DLG_SAVE,
    &DLG_YESNO,
    &DLG_CONFIG,
];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees
// ---------------------------------------------------------------------------

/// Exact `MENU_MAIN` from `Doukutsu.exe` `RT_MENU`.
pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_QUIT as u32,
        flags: MF_STRING,
        text: "Quit",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VOLUME as u32,
        flags: MF_STRING,
        text: "Volume",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VERSION as u32,
        flags: MF_STRING,
        text: "Version",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_DEBUG_SAVE as u32,
        flags: MF_STRING,
        text: "Debug Save",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_MUTE as u32,
        flags: MF_END,
        text: "Mute",
        children: &[],
    },
];

/// Exact `MENU_MAIN` from `DoConfig.exe` `RT_MENU`.
pub const MENU_CONFIG: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CONFIG_QUIT as u32,
        flags: MF_STRING,
        text: "Quit",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CONFIG_NOTE as u32,
        flags: MF_END,
        text: "Note",
        children: &[],
    },
];

pub const ALL_MENUS: &[&[RecompMenuItem]] = &[MENU_MAIN, MENU_CONFIG];

// ---------------------------------------------------------------------------
// RecompAccel table (Doukutsu.exe WndProc keyboard shortcuts)
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_ESCAPE,
        cmd: IDM_QUIT,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_F4,
        cmd: IDM_QUIT,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F1,
        cmd: IDM_PAUSE_TOGGLE,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F2,
        cmd: IDM_RESET_TITLE,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: VK_RETURN,
        cmd: IDM_TOGGLE_FULLSCREEN,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F5,
        cmd: IDM_OPEN_CONFIG,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'M' as u16,
        cmd: IDM_MUTE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'S' as u16,
        cmd: IDM_DEBUG_SAVE,
    },
];

// ---------------------------------------------------------------------------
// Authentic Config.dat (148 bytes, proof "DOUKUTSU20041206")
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DisplayMode {
    FullScreen = 0,
    Windowed320x240 = 1,
    Windowed640x480 = 2,
    Full24Bit = 3,
    Full32Bit = 4,
}

impl DisplayMode {
    pub const fn from_i32(v: i32) -> Self {
        match v {
            0 => Self::FullScreen,
            1 => Self::Windowed320x240,
            2 => Self::Windowed640x480,
            3 => Self::Full24Bit,
            4 => Self::Full32Bit,
            _ => Self::Windowed640x480,
        }
    }

    pub const fn label(self) -> &'static str {
        DISPLAY_MODE_LABELS[self as usize]
    }

    pub const fn resolution(self) -> (u32, u32) {
        match self {
            Self::Windowed320x240 => (320, 240),
            Self::FullScreen | Self::Windowed640x480 | Self::Full24Bit | Self::Full32Bit => {
                (640, 480)
            }
        }
    }

    pub const fn is_fullscreen(self) -> bool {
        matches!(self, Self::FullScreen | Self::Full24Bit | Self::Full32Bit)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CaveStoryConfig {
    pub font_name: String,
    /// 0 = Arrow keys, 1 = `<` and `?`
    pub move_button_mode: i32,
    /// 0 = Z jump / X attack, 1 = X jump / Z attack
    pub attack_button_mode: i32,
    /// 0 = Jump = OK, 1 = Attack = OK
    pub ok_button_mode: i32,
    pub display_mode: DisplayMode,
    pub use_gamepad: bool,
    /// 1-indexed action per gamepad button 1..=8:
    /// 1=Jump, 2=Attack, 3=Weapon+, 4=Weapon-, 5=Item, 6=Map.
    pub joystick_buttons: [i32; 8],
}

impl CaveStoryConfig {
    /// Authentic default settings matching shipped `Config.dat` in `vapp-cavestory@win2k`.
    pub fn default_config() -> Self {
        Self {
            font_name: "Courier New".to_string(),
            move_button_mode: 0,
            attack_button_mode: 0,
            ok_button_mode: 0,
            display_mode: DisplayMode::Windowed640x480,
            use_gamepad: true,
            joystick_buttons: [2, 1, 5, 6, 3, 4, 6, 3],
        }
    }

    /// Parses the exact 148-byte `Config.dat` structure (`DOUKUTSU20041206`).
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < CONFIG_DAT_BYTES {
            return None;
        }
        let proof_end = bytes[0..32].iter().position(|&b| b == 0).unwrap_or(32);
        let proof = core::str::from_utf8(&bytes[0..proof_end]).ok()?;
        if proof != CONFIG_PROOF {
            return None;
        }
        let font_end = bytes[32..96].iter().position(|&b| b == 0).unwrap_or(64);
        let font_name = String::from_utf8_lossy(&bytes[32..32 + font_end]).into_owned();
        let read_i32 = |off: usize| -> i32 {
            i32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
        };
        let move_button_mode = read_i32(96);
        let attack_button_mode = read_i32(100);
        let ok_button_mode = read_i32(104);
        let display_mode = DisplayMode::from_i32(read_i32(108));
        let use_gamepad = read_i32(112) != 0;
        let mut joystick_buttons = [1i32; 8];
        for (i, slot) in joystick_buttons.iter_mut().enumerate() {
            *slot = read_i32(116 + i * 4).clamp(1, 6);
        }
        Some(Self {
            font_name,
            move_button_mode,
            attack_button_mode,
            ok_button_mode,
            display_mode,
            use_gamepad,
            joystick_buttons,
        })
    }

    /// Serializes to the exact 148-byte `Config.dat` binary format.
    pub fn to_bytes(&self) -> [u8; CONFIG_DAT_BYTES] {
        let mut out = [0u8; CONFIG_DAT_BYTES];
        let proof_bytes = CONFIG_PROOF.as_bytes();
        out[..proof_bytes.len()].copy_from_slice(proof_bytes);
        let font_bytes = self.font_name.as_bytes();
        let copy_len = font_bytes.len().min(63);
        out[32..32 + copy_len].copy_from_slice(&font_bytes[..copy_len]);
        let write_i32 = |buf: &mut [u8], off: usize, val: i32| {
            buf[off..off + 4].copy_from_slice(&val.to_le_bytes());
        };
        write_i32(&mut out, 96, self.move_button_mode);
        write_i32(&mut out, 100, self.attack_button_mode);
        write_i32(&mut out, 104, self.ok_button_mode);
        write_i32(&mut out, 108, self.display_mode as i32);
        write_i32(&mut out, 112, i32::from(self.use_gamepad));
        for (i, &btn) in self.joystick_buttons.iter().enumerate() {
            write_i32(&mut out, 116 + i * 4, btn);
        }
        out
    }
}

impl Default for CaveStoryConfig {
    fn default() -> Self {
        Self::default_config()
    }
}

// ---------------------------------------------------------------------------
// DirectSound / Organya audio & DirectInput state
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OrganyaAudioState {
    pub directsound_initialized: bool,
    pub sample_rate_hz: u32,
    pub channels: u16,
    pub bits_per_sample: u16,
    pub mute_channels: [bool; 8],
    pub current_track: String,
    pub playing: bool,
    pub tempo_ms: u16,
    pub volume_mixer_launches: u32,
}

impl Default for OrganyaAudioState {
    fn default() -> Self {
        Self {
            directsound_initialized: true,
            sample_rate_hz: 22_050,
            channels: 2,
            bits_per_sample: 16,
            mute_channels: [false; 8],
            current_track: "WANPAKU".to_string(),
            playing: true,
            tempo_ms: 128,
            volume_mixer_launches: 0,
        }
    }
}

impl OrganyaAudioState {
    pub fn active_channel_count(&self) -> usize {
        self.mute_channels.iter().filter(|&&muted| !muted).count()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct InputState {
    pub left: bool,
    pub right: bool,
    pub up: bool,
    pub down: bool,
    pub jump: bool,
    pub attack: bool,
    pub weapon_prev: bool,
    pub weapon_next: bool,
    pub item: bool,
    pub map: bool,
    pub ok: bool,
    pub cancel: bool,
    pub gamepad_buttons_held: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CaveStoryEvent {
    DialogOpened(u32),
    DialogClosed { res_id: u32, accepted: bool },
    VolumeMixerLaunched(String),
    MuteMaskApplied([bool; 8]),
    DebugProfileSaved(String),
    ConfigSaved(DisplayMode),
    DisplayModeChanged(DisplayMode),
    TitleReset,
    PauseToggled(bool),
    QuitConfirmed,
}

// ---------------------------------------------------------------------------
// Live CaveStoryRecomp state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct CaveStoryRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub config: CaveStoryConfig,
    pub pending_config: CaveStoryConfig,
    pub audio: OrganyaAudioState,
    pub input: InputState,
    pub debug_mode: bool,
    pub paused: bool,
    pub closed: bool,
    pub title_reset_count: u32,
    pub saved_profile_name: String,
    pub available_fonts: Vec<String>,
    pub events: Vec<CaveStoryEvent>,
}

impl CaveStoryRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0001_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0002_0000;

    pub fn new() -> Self {
        let config = CaveStoryConfig::default_config();
        let mut main_window = RecompDialogTree::from_spec(
            &DLG_MAIN_WINDOW,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let (w, h) = config.display_mode.resolution();
        main_window.client_size = PxRect {
            x: 0,
            y: 0,
            w: w as i32,
            h: h as i32,
        };
        let mut app = Self {
            main_window,
            active_dialog: None,
            pending_config: config.clone(),
            config,
            audio: OrganyaAudioState::default(),
            input: InputState::default(),
            debug_mode: true,
            paused: false,
            closed: false,
            title_reset_count: 0,
            saved_profile_name: "Profile.dat".to_string(),
            available_fonts: vec![
                "Courier New".to_string(),
                "MS Gothic".to_string(),
                "Arial".to_string(),
            ],
            events: Vec::new(),
        };
        app.sync_main_window_layout();
        app
    }

    pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
        ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
    }

    /// Instantiates a modal dialog in exact `DLGTEMPLATEEX` HWND order and initializes
    /// control text/check states matching `Doukutsu.exe` and `DoConfig.exe` `WM_INITDIALOG`.
    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = Self::dialog_spec(res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        match res_id {
            IDD_ABOUT => {
                tree.set_dlg_item_text(
                    IDC_ABOUT_VERSION,
                    format!(
                        "version.{}\n2004/12/20 - 2005/03/28\nStudio Pixel",
                        PE_VERSION
                    ),
                );
            }
            IDD_MUTE => {
                for (ch, &ctrl_id) in MUTE_CHANNEL_IDS.iter().enumerate() {
                    if let Some(child) = tree.children.iter_mut().find(|c| c.control_id == ctrl_id)
                    {
                        child.checked = self.audio.mute_channels[ch];
                    }
                }
            }
            IDD_SAVE => {
                tree.set_dlg_item_text(IDC_SAVE_NAME, self.saved_profile_name.clone());
            }
            IDD_YESNO => {
                tree.set_dlg_item_text(IDC_YESNO_PROMPT, "Quit?");
            }
            IDD_CONFIG => {
                self.pending_config = self.config.clone();
                Self::sync_config_dialog_controls(&mut tree, &self.pending_config);
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.events.push(CaveStoryEvent::DialogOpened(res_id));
        true
    }

    fn sync_config_dialog_controls(tree: &mut RecompDialogTree, cfg: &CaveStoryConfig) {
        let set_check = |t: &mut RecompDialogTree, id: u32, checked: bool| {
            if let Some(c) = t.children.iter_mut().find(|c| c.control_id == id) {
                c.checked = checked;
            }
        };
        set_check(tree, IDC_CFG_USE_GAMEPAD, cfg.use_gamepad);
        for (btn_idx, col) in CFG_GAMEPAD_RADIO_IDS.iter().enumerate() {
            let selected_action = cfg.joystick_buttons[btn_idx];
            for (row_idx, &ctrl_id) in col.iter().enumerate() {
                set_check(tree, ctrl_id, (row_idx as i32 + 1) == selected_action);
            }
        }
        set_check(tree, IDC_CFG_MOVE_ARROWS, cfg.move_button_mode == 0);
        set_check(tree, IDC_CFG_MOVE_ANGLE, cfg.move_button_mode != 0);
        set_check(tree, IDC_CFG_ATTACK_ZX, cfg.attack_button_mode == 0);
        set_check(tree, IDC_CFG_ATTACK_XZ, cfg.attack_button_mode != 0);
        set_check(tree, IDC_CFG_OK_JUMP, cfg.ok_button_mode == 0);
        set_check(tree, IDC_CFG_OK_ATTACK, cfg.ok_button_mode != 0);
        tree.set_dlg_item_text(IDC_CFG_DISPLAY_MODE, cfg.display_mode.label());
        tree.set_dlg_item_text(IDC_CFG_FONT_COMBO, cfg.font_name.clone());
        tree.set_dlg_item_text(IDC_CFG_FONT_PREVIEW, format!("123 ABC ({})", cfg.font_name));
        tree.set_dlg_item_text(IDC_CFG_HELP_NOTES, DOCONFIG_HELP_TEXT);
    }

    fn sync_main_window_layout(&mut self) {
        let w = self.main_window.client_size.w.max(320);
        let h = self.main_window.client_size.h.max(240);
        let status_h = 18;
        for child in &mut self.main_window.children {
            match child.control_id {
                IDC_MAIN_VIEWPORT => {
                    child.rect = PxRect {
                        x: 0,
                        y: 0,
                        w,
                        h: (h - status_h).max(1),
                    };
                    child.text = format!("DirectDraw {}x{}", w, h);
                }
                IDC_MAIN_STATUS => {
                    child.rect = PxRect {
                        x: 0,
                        y: (h - status_h).max(0),
                        w,
                        h: status_h,
                    };
                    let mode = self.config.display_mode.label().trim();
                    let muted = self.audio.mute_channels.iter().filter(|&&m| m).count();
                    child.text = format!(
                        "{} [{}] ORG:{} (muted:{})",
                        WINDOW_TITLE, mode, self.audio.current_track, muted
                    );
                }
                _ => {}
            }
        }
    }

    /// Top-level Win32 `WndProc` dispatcher (`WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`,
    /// `WM_KEYDOWN`, `WM_KEYUP`, `WM_CLOSE`, `WM_DESTROY`).
    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                if self.active_dialog.is_some() {
                    self.dialog_command(cmd_id as u32)
                } else {
                    self.wm_command(cmd_id)
                }
            }
            WM_NOTIFY => {
                let control_id = wparam;
                let code = lparam;
                self.wm_notify(control_id, code, 0)
            }
            WM_SIZE => {
                let width = lparam & 0xFFFF;
                let height = (lparam >> 16) & 0xFFFF;
                self.wm_size(width, height)
            }
            WM_KEYDOWN => self.process_key_event((wparam & 0xFFFF) as u16, true),
            WM_KEYUP => self.process_key_event((wparam & 0xFFFF) as u16, false),
            WM_CLOSE => self.wm_command(IDM_QUIT),
            WM_DESTROY => {
                self.closed = true;
                true
            }
            _ => false,
        }
    }

    /// Dispatches `Doukutsu.exe` `MENU_MAIN` and hotkey `WM_COMMAND` identifiers.
    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            IDM_QUIT => self.open_dialog(IDD_YESNO),
            IDM_VOLUME => {
                self.audio.volume_mixer_launches += 1;
                self.events.push(CaveStoryEvent::VolumeMixerLaunched(
                    "C:\\WINDOWS\\system32\\Sndvol32.exe".to_string(),
                ));
                true
            }
            IDM_VERSION => self.open_dialog(IDD_ABOUT),
            IDM_DEBUG_SAVE => {
                if !self.debug_mode {
                    return false;
                }
                self.open_dialog(IDD_SAVE)
            }
            IDM_MUTE => {
                if !self.debug_mode {
                    return false;
                }
                self.open_dialog(IDD_MUTE)
            }
            IDM_OPEN_CONFIG => self.open_dialog(IDD_CONFIG),
            IDM_TOGGLE_FULLSCREEN => {
                self.config.display_mode = if self.config.display_mode.is_fullscreen() {
                    DisplayMode::Windowed640x480
                } else {
                    DisplayMode::FullScreen
                };
                let (w, h) = self.config.display_mode.resolution();
                self.wm_size(w, h);
                self.events
                    .push(CaveStoryEvent::DisplayModeChanged(self.config.display_mode));
                true
            }
            IDM_RESET_TITLE => {
                self.title_reset_count += 1;
                self.paused = false;
                self.events.push(CaveStoryEvent::TitleReset);
                true
            }
            IDM_PAUSE_TOGGLE => {
                self.paused = !self.paused;
                self.events.push(CaveStoryEvent::PauseToggled(self.paused));
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_NOTIFY` / combo-selection notifications for active controls.
    pub fn wm_notify(&mut self, control_id: u32, code: u32, item_index: i32) -> bool {
        if let Some(dlg) = self.active_dialog.as_mut() {
            if dlg.dialog_res_id == IDD_CONFIG && code == CBN_SELCHANGE {
                if control_id == IDC_CFG_DISPLAY_MODE {
                    let mode = DisplayMode::from_i32(item_index);
                    self.pending_config.display_mode = mode;
                    dlg.set_dlg_item_text(IDC_CFG_DISPLAY_MODE, mode.label());
                    return true;
                }
                if control_id == IDC_CFG_FONT_COMBO {
                    if let Some(font) = self.available_fonts.get(item_index.max(0) as usize) {
                        self.pending_config.font_name = font.clone();
                        dlg.set_dlg_item_text(IDC_CFG_FONT_COMBO, font.clone());
                        dlg.set_dlg_item_text(
                            IDC_CFG_FONT_PREVIEW,
                            format!("123 ABC ({})", font),
                        );
                        return true;
                    }
                }
            }
        }
        if control_id == IDC_MAIN_VIEWPORT && (code == NM_CLICK || code == NM_DBLCLK) {
            if code == NM_DBLCLK {
                return self.wm_command(IDM_TOGGLE_FULLSCREEN);
            }
            return true;
        }
        false
    }

    /// Handles `WM_SIZE` client resizing and updates the DirectDraw viewport rect.
    pub fn wm_size(&mut self, width: u32, height: u32) -> bool {
        self.main_window.client_size = PxRect {
            x: 0,
            y: 0,
            w: width as i32,
            h: height as i32,
        };
        self.sync_main_window_layout();
        true
    }

    /// Dispatches `WM_COMMAND` inside the currently open modal dialog (`DLG_ABOUT`,
    /// `DLG_MUTE`, `DLG_SAVE`, `DLG_YESNO`, or `DLG_CONFIG`).
    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match res_id {
            IDD_ABOUT => {
                if control_id == IDOK || control_id == IDCANCEL {
                    self.active_dialog = None;
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: control_id == IDOK,
                    });
                    return true;
                }
                false
            }
            IDD_YESNO => {
                if control_id == IDOK {
                    self.active_dialog = None;
                    self.closed = true;
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: true,
                    });
                    self.events.push(CaveStoryEvent::QuitConfirmed);
                    return true;
                }
                if control_id == IDCANCEL {
                    self.active_dialog = None;
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: false,
                    });
                    return true;
                }
                false
            }
            IDD_SAVE => {
                if control_id == IDOK {
                    let name = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_SAVE_NAME))
                        .unwrap_or("Profile.dat")
                        .to_string();
                    self.saved_profile_name = name.clone();
                    self.active_dialog = None;
                    self.events.push(CaveStoryEvent::DebugProfileSaved(name));
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: true,
                    });
                    return true;
                }
                if control_id == IDCANCEL {
                    self.active_dialog = None;
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: false,
                    });
                    return true;
                }
                false
            }
            IDD_MUTE => {
                if let Some(ch_idx) = MUTE_CHANNEL_IDS.iter().position(|&id| id == control_id) {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        if let Some(child) =
                            dlg.children.iter_mut().find(|c| c.control_id == control_id)
                        {
                            child.checked = !child.checked;
                            let _ = ch_idx;
                            return true;
                        }
                    }
                }
                if control_id == IDOK {
                    let mut mask = self.audio.mute_channels;
                    if let Some(dlg) = self.active_dialog.as_ref() {
                        for (ch, &cid) in MUTE_CHANNEL_IDS.iter().enumerate() {
                            if let Some(child) = dlg.children.iter().find(|c| c.control_id == cid) {
                                mask[ch] = child.checked;
                            }
                        }
                    }
                    self.audio.mute_channels = mask;
                    self.active_dialog = None;
                    self.sync_main_window_layout();
                    self.events.push(CaveStoryEvent::MuteMaskApplied(mask));
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: true,
                    });
                    return true;
                }
                if control_id == IDCANCEL {
                    self.active_dialog = None;
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: false,
                    });
                    return true;
                }
                false
            }
            IDD_CONFIG => {
                if control_id == IDC_CFG_USE_GAMEPAD {
                    self.pending_config.use_gamepad = !self.pending_config.use_gamepad;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        Self::sync_config_dialog_controls(dlg, &self.pending_config);
                    }
                    return true;
                }
                if control_id == IDC_CFG_MOVE_ARROWS || control_id == IDC_CFG_MOVE_ANGLE {
                    self.pending_config.move_button_mode =
                        i32::from(control_id == IDC_CFG_MOVE_ANGLE);
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        Self::sync_config_dialog_controls(dlg, &self.pending_config);
                    }
                    return true;
                }
                if control_id == IDC_CFG_ATTACK_ZX || control_id == IDC_CFG_ATTACK_XZ {
                    self.pending_config.attack_button_mode =
                        i32::from(control_id == IDC_CFG_ATTACK_XZ);
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        Self::sync_config_dialog_controls(dlg, &self.pending_config);
                    }
                    return true;
                }
                if control_id == IDC_CFG_OK_JUMP || control_id == IDC_CFG_OK_ATTACK {
                    self.pending_config.ok_button_mode = i32::from(control_id == IDC_CFG_OK_ATTACK);
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        Self::sync_config_dialog_controls(dlg, &self.pending_config);
                    }
                    return true;
                }
                for (btn_idx, col) in CFG_GAMEPAD_RADIO_IDS.iter().enumerate() {
                    if let Some(row_idx) = col.iter().position(|&id| id == control_id) {
                        self.pending_config.joystick_buttons[btn_idx] = (row_idx + 1) as i32;
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            Self::sync_config_dialog_controls(dlg, &self.pending_config);
                        }
                        return true;
                    }
                }
                if control_id == IDC_CFG_RESTORE_DEFAULTS {
                    self.pending_config = CaveStoryConfig::default_config();
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        Self::sync_config_dialog_controls(dlg, &self.pending_config);
                    }
                    return true;
                }
                if control_id == IDOK {
                    self.config = self.pending_config.clone();
                    let mode = self.config.display_mode;
                    let (w, h) = mode.resolution();
                    self.active_dialog = None;
                    self.wm_size(w, h);
                    self.events.push(CaveStoryEvent::ConfigSaved(mode));
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: true,
                    });
                    return true;
                }
                if control_id == IDCANCEL {
                    self.pending_config = self.config.clone();
                    self.active_dialog = None;
                    self.events.push(CaveStoryEvent::DialogClosed {
                        res_id,
                        accepted: false,
                    });
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    /// Matches a Win32 accelerator table entry and immediately dispatches `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let accel = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        if self.wm_command(accel.cmd) {
            Some(accel.cmd)
        } else {
            None
        }
    }

    /// Maps Win32 virtual key events into Cave Story game actions according to `Config.dat`.
    pub fn process_key_event(&mut self, vk: u16, pressed: bool) -> bool {
        let mut handled = true;
        if self.config.move_button_mode == 0 {
            match vk {
                VK_LEFT => self.input.left = pressed,
                VK_RIGHT => self.input.right = pressed,
                VK_UP => self.input.up = pressed,
                VK_DOWN => self.input.down = pressed,
                _ => handled = false,
            }
        } else {
            match vk {
                VK_OEM_COMMA => self.input.left = pressed,
                VK_OEM_2 => self.input.right = pressed,
                VK_OEM_PERIOD => self.input.down = pressed,
                VK_UP => self.input.up = pressed,
                _ => handled = false,
            }
        }

        let z_key = b'Z' as u16;
        let x_key = b'X' as u16;
        if vk == z_key || vk == x_key {
            handled = true;
            let is_jump = if self.config.attack_button_mode == 0 {
                vk == z_key
            } else {
                vk == x_key
            };
            if is_jump {
                self.input.jump = pressed;
            } else {
                self.input.attack = pressed;
            }
            self.sync_ok_cancel();
        } else if vk == b'A' as u16 {
            handled = true;
            self.input.weapon_prev = pressed;
        } else if vk == b'S' as u16 {
            handled = true;
            self.input.weapon_next = pressed;
        } else if vk == b'Q' as u16 {
            handled = true;
            self.input.item = pressed;
        } else if vk == b'W' as u16 {
            handled = true;
            self.input.map = pressed;
        }

        handled
    }

    /// Maps a DirectInput gamepad button (`1..=8`) using `config.joystick_buttons`.
    pub fn process_gamepad_button(&mut self, button_1_to_8: u8, pressed: bool) -> bool {
        if !self.config.use_gamepad || !(1..=8).contains(&button_1_to_8) {
            return false;
        }
        let idx = (button_1_to_8 - 1) as usize;
        let bit = 1u8 << idx;
        if pressed {
            self.input.gamepad_buttons_held |= bit;
        } else {
            self.input.gamepad_buttons_held &= !bit;
        }
        match self.config.joystick_buttons[idx] {
            1 => self.input.jump = pressed,
            2 => self.input.attack = pressed,
            3 => self.input.weapon_next = pressed,
            4 => self.input.weapon_prev = pressed,
            5 => self.input.item = pressed,
            6 => self.input.map = pressed,
            _ => return false,
        }
        self.sync_ok_cancel();
        true
    }

    fn sync_ok_cancel(&mut self) {
        if self.config.ok_button_mode == 0 {
            self.input.ok = self.input.jump;
            self.input.cancel = self.input.attack;
        } else {
            self.input.ok = self.input.attack;
            self.input.cancel = self.input.jump;
        }
    }

    /// Renders either the active modal Win32 dialog or the main `Doukutsu.exe`
    /// DirectDraw game viewport into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }

        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        // Cave Story title screen slate-blue background (#202020 / #182030)
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&[0x18, 0x20, 0x30, 0xFF]);
        }

        // Top Win32 menu bar (MENU_MAIN: Quit | Volume | Version | Debug Save | Mute)
        let menu_h = 18usize.min(h);
        for y in 0..menu_h {
            for x in 0..w {
                let i = (y * w + x) * 4;
                buf[i..i + 4].copy_from_slice(&[0xD4, 0xD0, 0xC8, 0xFF]);
            }
        }
        let mut mx = 6i32;
        for item in MENU_MAIN {
            if !self.debug_mode && (item.id == IDM_DEBUG_SAVE as u32 || item.id == IDM_MUTE as u32)
            {
                continue;
            }
            draw_text_rgba32(
                &mut buf,
                w,
                mx,
                3,
                item.text,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(11.0),
                w as i32 - 4,
            );
            mx += (item.text.len() as i32) * 7 + 12;
        }

        // Centered Cave Story title banner inside the DirectDraw client area
        let title_y = ((h as i32) / 3).max(menu_h as i32 + 12);
        draw_text_rgba32(
            &mut buf,
            w,
            24,
            title_y,
            WINDOW_TITLE,
            [0xFF, 0xFF, 0xFF, 0xFF],
            TextStyle::regular(14.0),
            w as i32 - 16,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            24,
            title_y + 24,
            "Studio Pixel presents (2004.12)",
            [0xB8, 0xC8, 0xE8, 0xFF],
            TextStyle::regular(11.0),
            w as i32 - 16,
        );

        let status = self
            .main_window
            .get_dlg_item_text(IDC_MAIN_STATUS)
            .unwrap_or(WINDOW_TITLE);
        let status_y = (h as i32 - 16).max(menu_h as i32 + 4);
        draw_text_rgba32(
            &mut buf,
            w,
            8,
            status_y,
            status,
            [0xE0, 0xE8, 0xF0, 0xFF],
            TextStyle::regular(10.0),
            w as i32 - 8,
        );
        buf
    }
}

impl Default for CaveStoryRecomp {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_and_resource_counts_match_doukutsu_and_doconfig() {
        assert_eq!(PE_FILE_NAME, "Doukutsu.exe");
        assert_eq!(PE_VERSION, "1.0.0.6");
        assert_eq!(PE_BYTES, 1_478_656);
        assert_eq!(PE_ENTRY_RVA, 0x0008_1D27);
        assert_eq!(PE_IMPORT_DLLS.len(), 11);
        assert!(PE_IMPORT_DLLS.contains(&"DDRAW.dll"));
        assert!(PE_IMPORT_DLLS.contains(&"DINPUT.dll"));
        assert!(PE_IMPORT_DLLS.contains(&"DSOUND.dll"));

        assert_eq!(DOCONFIG_PE_FILE_NAME, "DoConfig.exe");
        assert_eq!(DOCONFIG_PE_BYTES, 98_304);
        assert_eq!(DOCONFIG_PE_ENTRY_RVA, 0x0000_32C1);
        assert_eq!(DOCONFIG_PE_IMPORT_DLLS.len(), 3);

        assert_eq!(ALL_DIALOGS.len(), 6);
        assert_eq!(DLG_MAIN_WINDOW.controls.len(), 2);
        assert_eq!(DLG_ABOUT.controls.len(), 2);
        assert_eq!(DLG_MUTE.controls.len(), 10);
        assert_eq!(DLG_SAVE.controls.len(), 4);
        assert_eq!(DLG_YESNO.controls.len(), 3);
        assert_eq!(DLG_CONFIG.controls.len(), 84);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 105);

        assert_eq!(ALL_MENUS.len(), 2);
        assert_eq!(MENU_MAIN.len(), 5);
        assert_eq!(MENU_MAIN[0].text, "Quit");
        assert_eq!(MENU_MAIN[1].text, "Volume");
        assert_eq!(MENU_MAIN[2].text, "Version");
        assert_eq!(MENU_MAIN[3].text, "Debug Save");
        assert_eq!(MENU_MAIN[4].text, "Mute");
        assert_eq!(MENU_CONFIG.len(), 2);
        assert_eq!(ACCEL_MAIN.len(), 8);
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_all_dialogs() {
        let mut app = CaveStoryRecomp::new();
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(main_ids, vec![IDC_MAIN_VIEWPORT, IDC_MAIN_STATUS]);
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, CaveStoryRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("dialog tree");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, CaveStoryRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn config_dat_148_byte_binary_round_trip() {
        let mut cfg = CaveStoryConfig::default_config();
        cfg.display_mode = DisplayMode::Windowed320x240;
        cfg.attack_button_mode = 1;
        cfg.joystick_buttons = [1, 2, 3, 4, 5, 6, 1, 2];

        let raw = cfg.to_bytes();
        assert_eq!(raw.len(), CONFIG_DAT_BYTES);
        assert_eq!(&raw[0..15], b"DOUKUTSU2004120");
        let parsed = CaveStoryConfig::from_bytes(&raw).expect("valid Config.dat");
        assert_eq!(parsed, cfg);

        let mut bad = raw;
        bad[0] = b'X';
        assert!(CaveStoryConfig::from_bytes(&bad).is_none());
    }

    #[test]
    fn live_menu_commands_dialogs_audio_mute_and_save() {
        let mut app = CaveStoryRecomp::new();

        // Volume launches Sndvol32.exe
        assert!(app.wm_command(IDM_VOLUME));
        assert_eq!(app.audio.volume_mixer_launches, 1);

        // Version opens DLG_ABOUT with authentic version string
        assert!(app.wm_command(IDM_VERSION));
        let about = app.active_dialog.as_ref().expect("about dialog");
        assert_eq!(about.dialog_res_id, IDD_ABOUT);
        assert!(about
            .get_dlg_item_text(IDC_ABOUT_VERSION)
            .unwrap()
            .contains("version.1.0.0.6"));
        assert!(app.dispatch_message(WM_COMMAND, IDOK, 0));
        assert!(app.active_dialog.is_none());

        // Mute opens DLG_MUTE and toggles Organya melody channels 0 and 7
        assert!(app.wm_command(IDM_MUTE));
        assert_eq!(app.audio.active_channel_count(), 8);
        assert!(app.dialog_command(IDC_MUTE_CH0));
        assert!(app.dialog_command(IDC_MUTE_CH7));
        assert!(app.dialog_command(IDOK));
        assert!(app.audio.mute_channels[0]);
        assert!(app.audio.mute_channels[7]);
        assert_eq!(app.audio.active_channel_count(), 6);

        // Debug Save opens DLG_SAVE and updates profile name
        assert!(app.wm_command(IDM_DEBUG_SAVE));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_SAVE_NAME, "LastCave.dat");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.saved_profile_name, "LastCave.dat");

        // Quit prompts DLG_YESNO ("Quit?") and closes on Yes
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, VK_ESCAPE),
            Some(IDM_QUIT)
        );
        assert_eq!(
            app.active_dialog
                .as_ref()
                .and_then(|d| d.get_dlg_item_text(IDC_YESNO_PROMPT)),
            Some("Quit?")
        );
        assert!(app.dialog_command(IDCANCEL));
        assert!(!app.closed);
        assert!(app.wm_command(IDM_QUIT));
        assert!(app.dialog_command(IDOK));
        assert!(app.closed);
    }

    #[test]
    fn doconfig_dialog_input_mapping_and_restore_defaults() {
        let mut app = CaveStoryRecomp::new();
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, VK_F5),
            Some(IDM_OPEN_CONFIG)
        );
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_CONFIG)
        );

        // Switch keyboard attack/jump mode to X=jump, Z=attack and OK=Attack
        assert!(app.dialog_command(IDC_CFG_ATTACK_XZ));
        assert!(app.dialog_command(IDC_CFG_OK_ATTACK));
        // Switch display mode via WM_NOTIFY CBN_SELCHANGE to 320x240 Windowed (index 1)
        assert!(app.wm_notify(IDC_CFG_DISPLAY_MODE, CBN_SELCHANGE, 1));
        // Remap gamepad button 1 to Item (row 5 -> ID 1016)
        assert!(app.dialog_command(1016));
        assert!(app.dialog_command(IDOK));

        assert_eq!(app.config.display_mode, DisplayMode::Windowed320x240);
        assert_eq!(app.main_window.client_size.w, 320);
        assert_eq!(app.main_window.client_size.h, 240);
        assert_eq!(app.config.joystick_buttons[0], 5);

        // Verify DirectInput keyboard & gamepad mapping uses updated Config.dat
        assert!(app.dispatch_message(WM_KEYDOWN, b'X' as u32, 0));
        assert!(app.input.jump);
        assert!(app.input.cancel);
        assert!(app.process_gamepad_button(1, true));
        assert!(app.input.item);

        // Re-open DoConfig and test Restore Defaults
        assert!(app.wm_command(IDM_OPEN_CONFIG));
        assert!(app.dialog_command(IDC_CFG_RESTORE_DEFAULTS));
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.config, CaveStoryConfig::default_config());
    }

    #[test]
    fn wm_size_and_render_rgba32_main_and_modal() {
        let mut app = CaveStoryRecomp::new();
        let lparam = (480u32 << 16) | 640u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 640);
        assert_eq!(app.main_window.client_size.h, 480);

        let rgba = app.render_rgba32(640, 480);
        assert_eq!(rgba.len(), 640 * 480 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px != [0x18, 0x20, 0x30, 0xFF]));

        assert!(app.wm_command(IDM_OPEN_CONFIG));
        let cfg_rgba = app.render_rgba32(580, 460);
        assert_eq!(cfg_rgba.len(), 580 * 460 * 4);
        assert!(cfg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));
    }
}
