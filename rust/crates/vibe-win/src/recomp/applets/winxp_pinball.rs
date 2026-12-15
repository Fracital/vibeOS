//! Reassembled Windows XP 3D Pinball Space Cadet (`PINBALL.EXE`, 281088 bytes, x86, entry 0x20F95).
//!
//! All 6 `RT_DIALOG` templates (`DIALOG_1`, `DLG_HIGHSCORES`, `EDIT_COMPONENTS`, `KEYMAPPER`,
//! `XXDLG_HIGHSCORES`, `XXKEYMAPPER`; 137 total `DLGITEMTEMPLATE` controls), the `MENU_1`
//! `RT_MENU` tree, the empty `RT_ACCELERATOR` table (hotkeys are handled in `WM_KEYDOWN`),
//! and all 189 `RT_STRING` entries are embedded verbatim from the authentic Windows XP
//! `PINBALL.EXE` `.rsrc` section.
//!
//! Command dispatch, dialog procedures, key mapping, high scores, and cheat sequences are
//! reassembled from IDA Pro analysis of `PINBALL.EXE`:
//! - `_WinMain@16` (`0x100833A`)
//! - `_message_handler@16` (`0x1007A3E`)
//! - `_HighScore@16` (`0x10051B5`), `_show_high_scores@8` (`0x1005159`),
//!   `_high_score_place_new_score_into@16` (`0x1004C8D`), `_high_score_clear_table@4` (`0x1004C3C`),
//!   `_score_string_format@8` (`0x1004F99`)
//! - `_KeyMapDlgProc@16` (`0x1005850`), `_options_keyboard@0` (`0x1005F45`)
//! - `_options_init@4` (`0x1005F69`), `_options_toggle@4` (`0x10056FF`)
//! - `_a_dialog@12` (`0x100789A`), `_winmain_new_game@0` (`0x1007976`),
//!   `_winmain_pause@0` (`0x1007918`), `_winmain_end_pause@0` (`0x1007949`)
//! - `_pb_window_size@8` (`0x1015404`), `_pb_keydown@4` (`0x1015072`),
//!   `_pb_pause_continue@0` (`0x10156E4`), `_pb_toggle_demo@0` (`0x1015802`),
//!   `pbctrl_bdoor_controller` (`0x100E1B0`).

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "PINBALL.EXE";
pub const PE_IMAGE_BYTES: usize = 281_088;
pub const PE_ENTRY_RVA: u32 = 0x20F95;
pub const WINDOW_CLASS_NAME: &str = "1c7c22a0-9576-11ce-bf80-444553540000";
pub const WINDOW_TITLE: &str = "3D Pinball for Windows - Space Cadet";
pub const DEFAULT_CLIENT_WIDTH: i32 = 600;
pub const DEFAULT_CLIENT_HEIGHT: i32 = 416;
pub const DEFAULT_FRAME_WIDTH: i32 = 640;
pub const DEFAULT_FRAME_HEIGHT: i32 = 480;

// Menu resource name.
pub const MENU_MAIN_NAME: &str = "MENU_1";

// Authentic PINBALL.EXE WM_COMMAND identifiers (MENU_1 and message_handler @ 0x1007EFD).
pub const IDM_NEW_GAME: u32 = 101;
pub const IDM_ABOUT: u32 = 102;
pub const IDM_HIGH_SCORES: u32 = 103;
pub const IDM_EXIT: u32 = 105;
pub const IDM_END_GAME: u32 = 106;
pub const IDM_SOUNDS: u32 = 201;
pub const IDM_MUSIC: u32 = 202;
pub const IDM_KEYBOARD_ALT: u32 = 204;
pub const IDM_HELP_TOPICS: u32 = 301;
pub const IDM_LAUNCH_BALL: u32 = 401;
pub const IDM_PAUSE_RESUME: u32 = 402;
pub const IDM_FULL_SCREEN: u32 = 403;
pub const IDM_DEMO: u32 = 404;
pub const IDM_SELECT_TABLE: u32 = 405;
pub const IDM_PLAYER_CONTROLS: u32 = 406;
pub const IDM_PLAYERS_1: u32 = 408;
pub const IDM_PLAYERS_2: u32 = 409;
pub const IDM_PLAYERS_3: u32 = 410;
pub const IDM_PLAYERS_4: u32 = 411;

// Dialog numeric identifiers and authentic PE resource names (RT_DIALOG).
pub const IDD_ABOUT: u32 = 1;
pub const IDD_HIGHSCORES: u32 = 2;
pub const IDD_EDIT_COMPONENTS: u32 = 3;
pub const IDD_KEYMAPPER: u32 = 4;
pub const IDD_XXHIGHSCORES: u32 = 5;
pub const IDD_XXKEYMAPPER: u32 = 6;

pub const DLG_NAME_ABOUT: &str = "DIALOG_1";
pub const DLG_NAME_HIGHSCORES: &str = "DLG_HIGHSCORES";
pub const DLG_NAME_EDIT_COMPONENTS: &str = "EDIT_COMPONENTS";
pub const DLG_NAME_KEYMAPPER: &str = "KEYMAPPER";
pub const DLG_NAME_XXHIGHSCORES: &str = "XXDLG_HIGHSCORES";
pub const DLG_NAME_XXKEYMAPPER: &str = "XXKEYMAPPER";

// Standard Win32 and PINBALL.EXE dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_CLEAR_HIGHSCORES: u32 = 112;
pub const IDC_EDIT_COMP_RESET: u32 = 163;

pub const IDC_HS_NAME_1: u32 = 401;
pub const IDC_HS_NAME_2: u32 = 402;
pub const IDC_HS_NAME_3: u32 = 403;
pub const IDC_HS_NAME_4: u32 = 404;
pub const IDC_HS_NAME_5: u32 = 405;
pub const IDC_HS_SCORE_1: u32 = 501;
pub const IDC_HS_SCORE_2: u32 = 502;
pub const IDC_HS_SCORE_3: u32 = 503;
pub const IDC_HS_SCORE_4: u32 = 504;
pub const IDC_HS_SCORE_5: u32 = 505;
pub const IDC_HS_EDIT_1: u32 = 601;
pub const IDC_HS_EDIT_2: u32 = 602;
pub const IDC_HS_EDIT_3: u32 = 603;
pub const IDC_HS_EDIT_4: u32 = 604;
pub const IDC_HS_EDIT_5: u32 = 605;
pub const IDC_HS_FRAME: u32 = 606;

pub const IDC_KM_LEFT_FLIPPER: u32 = 401;
pub const IDC_KM_RIGHT_FLIPPER: u32 = 402;
pub const IDC_KM_PLUNGER: u32 = 403;
pub const IDC_KM_BUMP_LEFT: u32 = 404;
pub const IDC_KM_BUMP_RIGHT: u32 = 405;
pub const IDC_KM_BUMP_BOTTOM: u32 = 406;
pub const IDC_KM_DEFAULT: u32 = 501;

// Authentic default virtual keys from _options_init@4 (0x1005FAD) and strings 159-164.
pub const DEFAULT_VK_LEFT_FLIPPER: u16 = 90; // 'Z'
pub const DEFAULT_VK_RIGHT_FLIPPER: u16 = 191; // '/' (VK_OEM_2)
pub const DEFAULT_VK_PLUNGER: u16 = 32; // Space (VK_SPACE)
pub const DEFAULT_VK_BUMP_LEFT: u16 = 88; // 'X'
pub const DEFAULT_VK_BUMP_RIGHT: u16 = 190; // '.' (VK_OEM_PERIOD)
pub const DEFAULT_VK_BUMP_BOTTOM: u16 = 38; // Up Arrow (VK_UP)

// Virtual keys handled in _message_handler@16 WM_KEYDOWN (0x1007D30).
pub const VK_ESCAPE: u16 = 0x001B;
pub const VK_F1: u16 = 0x0070;
pub const VK_F2: u16 = 0x0071;
pub const VK_F3: u16 = 0x0072;
pub const VK_F4: u16 = 0x0073;
pub const VK_F8: u16 = 0x0077;

// Win32 WM_SYSCOMMAND values handled in _message_handler@16 (0x1007E8F).
pub const SC_MOVE: u32 = 0xF010;
pub const SC_MINIMIZE: u32 = 0xF020;
pub const SC_RESTORE: u32 = 0xF120;
pub const SC_SCREENSAVE: u32 = 0xF140;

// Sentinel value for an empty high-score slot from _high_score_clear_table@4 (0x1004C47).
pub const EMPTY_HIGH_SCORE: i32 = -999;

// Authentic rank string IDs (strings 84..=92: Cadet through Fleet Admiral).
pub const RANK_STRING_IDS: [u32; 9] = [84, 85, 86, 87, 88, 89, 90, 91, 92];

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "3D-Pinball for Windows",
        style: 0x5002_0001,
        ex_style: 0x0000_0000,
        x: 11,
        y: 6,
        cx: 135,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Version 1.0",
        style: 0x5002_0001,
        ex_style: 0x0000_0000,
        x: 40,
        y: 37,
        cx: 76,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "ICON_1",
        style: 0x5000_0003,
        ex_style: 0x0000_0000,
        x: 69,
        y: 18,
        cx: 16,
        cy: 16,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Ok",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 66,
        y: 60,
        cx: 24,
        cy: 12,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About",
    font_name: "",
    font_size: 0,
    style: 0x80C0_0080,
    ex_style: 0x0000_0000,
    x: 18,
    y: 18,
    cx: 157,
    cy: 78,
    controls: DLG_ABOUT_CONTROLS,
};

pub const DLG_HIGHSCORES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 109,
        y: 120,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 163,
        y: 120,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 112,
        class_name: "BUTTON",
        text: "&Clear",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 217,
        y: 120,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 701,
        class_name: "STATIC",
        text: "Name",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 7,
        cx: 24,
        cy: 8,
    },
    RecompControlSpec {
        id: 702,
        class_name: "STATIC",
        text: "Score",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 200,
        y: 7,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 703,
        class_name: "STATIC",
        text: "Rank",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 13,
        y: 7,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 704,
        class_name: "STATIC",
        text: "1",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 13,
        y: 31,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 705,
        class_name: "STATIC",
        text: "2",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 13,
        y: 47,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 706,
        class_name: "STATIC",
        text: "3",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 13,
        y: 63,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 707,
        class_name: "STATIC",
        text: "4",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 13,
        y: 79,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 708,
        class_name: "STATIC",
        text: "5",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 13,
        y: 95,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 401,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 31,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 402,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 47,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 403,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 63,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 404,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 79,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 405,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 95,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 501,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 180,
        y: 31,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 502,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 180,
        y: 47,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 503,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 180,
        y: 63,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 504,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 180,
        y: 79,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 505,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 180,
        y: 95,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 601,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 47,
        y: 29,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 602,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 47,
        y: 45,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 603,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 47,
        y: 61,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 604,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 47,
        y: 77,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 605,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 47,
        y: 93,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: 606,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 21,
        cx: 259,
        cy: 92,
    },
];

pub const DLG_HIGHSCORES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_HIGHSCORES,
    title: "High Scores",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_20C0,
    ex_style: 0x0000_0000,
    x: 20,
    y: 22,
    cx: 274,
    cy: 141,
    controls: DLG_HIGHSCORES_CONTROLS,
};

pub const DLG_EDIT_COMPONENTS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 100,
        class_name: "LISTBOX",
        text: "",
        style: 0x50A1_0003,
        ex_style: 0x0000_0000,
        x: 1,
        y: 12,
        cx: 68,
        cy: 79,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 81,
        y: 75,
        cx: 41,
        cy: 14,
    },
    RecompControlSpec {
        id: 103,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 136,
        y: 0,
        cx: 175,
        cy: 93,
    },
    RecompControlSpec {
        id: 130,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 141,
        y: 10,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: 131,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 141,
        y: 23,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: 132,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 141,
        y: 36,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: 133,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 141,
        y: 49,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: 134,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 141,
        y: 62,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: 135,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 141,
        y: 75,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: 136,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 178,
        y: 12,
        cx: 130,
        cy: 8,
    },
    RecompControlSpec {
        id: 137,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 178,
        y: 25,
        cx: 130,
        cy: 8,
    },
    RecompControlSpec {
        id: 138,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 178,
        y: 38,
        cx: 130,
        cy: 8,
    },
    RecompControlSpec {
        id: 139,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 178,
        y: 51,
        cx: 130,
        cy: 8,
    },
    RecompControlSpec {
        id: 140,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 178,
        y: 64,
        cx: 130,
        cy: 8,
    },
    RecompControlSpec {
        id: 141,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 178,
        y: 77,
        cx: 130,
        cy: 8,
    },
    RecompControlSpec {
        id: 149,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 10,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 150,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 23,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 151,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 36,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 152,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 49,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 153,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 62,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 154,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 142,
        y: 75,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: 156,
        class_name: "STATIC",
        text: "1",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 12,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: 157,
        class_name: "STATIC",
        text: "2",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 25,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: 158,
        class_name: "STATIC",
        text: "3",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 38,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: 159,
        class_name: "STATIC",
        text: "4",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 51,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: 160,
        class_name: "STATIC",
        text: "5",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 64,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: 161,
        class_name: "STATIC",
        text: "6",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 184,
        y: 77,
        cx: 120,
        cy: 8,
    },
    RecompControlSpec {
        id: 163,
        class_name: "BUTTON",
        text: "Reset",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 81,
        y: 56,
        cx: 41,
        cy: 12,
    },
    RecompControlSpec {
        id: 164,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 26,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 165,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 54,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 166,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 81,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 167,
        class_name: "BUTTON",
        text: "Change...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 245,
        y: 10,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 168,
        class_name: "BUTTON",
        text: "Change...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 245,
        y: 38,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 169,
        class_name: "BUTTON",
        text: "Change...",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 245,
        y: 65,
        cx: 62,
        cy: 14,
    },
    RecompControlSpec {
        id: 170,
        class_name: "BUTTON",
        text: "Sound Effects",
        style: 0x5001_0009,
        ex_style: 0x0000_0000,
        x: 74,
        y: 10,
        cx: 58,
        cy: 10,
    },
    RecompControlSpec {
        id: 171,
        class_name: "BUTTON",
        text: "Physics",
        style: 0x5001_0009,
        ex_style: 0x0000_0000,
        x: 73,
        y: 24,
        cx: 59,
        cy: 10,
    },
    RecompControlSpec {
        id: 172,
        class_name: "BUTTON",
        text: "Scoring",
        style: 0x5001_0009,
        ex_style: 0x0000_0000,
        x: 73,
        y: 38,
        cx: 40,
        cy: 10,
    },
    RecompControlSpec {
        id: 173,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 13,
        cx: 97,
        cy: 8,
    },
    RecompControlSpec {
        id: 174,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 41,
        cx: 97,
        cy: 8,
    },
    RecompControlSpec {
        id: 175,
        class_name: "STATIC",
        text: "Text",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 68,
        cx: 97,
        cy: 8,
    },
    RecompControlSpec {
        id: 176,
        class_name: "STATIC",
        text: "Components:",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 2,
        y: 3,
        cx: 43,
        cy: 8,
    },
];

pub const DLG_EDIT_COMPONENTS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EDIT_COMPONENTS,
    title: "Edit Pinball Components FOR TESTING ONLY",
    font_name: "",
    font_size: 0,
    style: 0x94C8_0080,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 312,
    cy: 94,
    controls: DLG_EDIT_COMPONENTS_CONTROLS,
};

pub const DLG_KEYMAPPER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 119,
        y: 163,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 173,
        y: 163,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 501,
        class_name: "BUTTON",
        text: "&Default",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 227,
        y: 163,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 901,
        class_name: "STATIC",
        text: "&Left Flipper",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 87,
        cx: 39,
        cy: 10,
    },
    RecompControlSpec {
        id: 401,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 66,
        y: 85,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 902,
        class_name: "STATIC",
        text: "Right &Flipper",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 87,
        cx: 44,
        cy: 10,
    },
    RecompControlSpec {
        id: 402,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 192,
        y: 85,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 904,
        class_name: "STATIC",
        text: "Left &Table Bump",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 107,
        cx: 34,
        cy: 17,
    },
    RecompControlSpec {
        id: 404,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 66,
        y: 108,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 905,
        class_name: "STATIC",
        text: "&Right Table Bump",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 107,
        cx: 38,
        cy: 19,
    },
    RecompControlSpec {
        id: 405,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 192,
        y: 108,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 906,
        class_name: "STATIC",
        text: "&BottomTable Bump",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 20,
        y: 131,
        cx: 41,
        cy: 18,
    },
    RecompControlSpec {
        id: 406,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 66,
        y: 133,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 903,
        class_name: "STATIC",
        text: "&Plunger",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 136,
        cx: 39,
        cy: 8,
    },
    RecompControlSpec {
        id: 403,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 192,
        y: 133,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 801,
        class_name: "STATIC",
        text: "To change game controls, choose the control options you want, click the Arrow buttons to change specific keys, and then choose OK.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 14,
        y: 17,
        cx: 249,
        cy: 18,
    },
    RecompControlSpec {
        id: 802,
        class_name: "STATIC",
        text: "To restore 3D Pinball to its original settings, choose Default, and then choose OK. To use the Arrow keys on the numeric keypad, make sure NUMLOCK is off.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 14,
        y: 38,
        cx: 256,
        cy: 25,
    },
    RecompControlSpec {
        id: 908,
        class_name: "BUTTON",
        text: "Control Options",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 71,
        cx: 269,
        cy: 87,
    },
    RecompControlSpec {
        id: 909,
        class_name: "BUTTON",
        text: "Instructions",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 7,
        y: 5,
        cx: 269,
        cy: 61,
    },
];

pub const DLG_KEYMAPPER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_KEYMAPPER,
    title: "3D Pinball: Player Controls",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x94C8_20C0,
    ex_style: 0x0000_0000,
    x: 2,
    y: 9,
    cx: 284,
    cy: 183,
    controls: DLG_KEYMAPPER_CONTROLS,
};

pub const DLG_XXHIGHSCORES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0021,
        ex_style: 0x0000_0000,
        x: 32,
        y: 97,
        cx: 33,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 89,
        y: 97,
        cx: 33,
        cy: 14,
    },
    RecompControlSpec {
        id: 112,
        class_name: "BUTTON",
        text: "&Clear",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 146,
        y: 97,
        cx: 33,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Name",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 51,
        y: 8,
        cx: 24,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Score",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 160,
        y: 8,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Rank",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 15,
        y: 8,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "1",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 15,
        y: 28,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "2",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 15,
        y: 40,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "3",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 15,
        y: 52,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "4",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 15,
        y: 64,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "5",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 15,
        y: 76,
        cx: 16,
        cy: 12,
    },
    RecompControlSpec {
        id: 401,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 51,
        y: 28,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 402,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 51,
        y: 40,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 403,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 51,
        y: 52,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 404,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 51,
        y: 64,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 405,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 51,
        y: 76,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 501,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 140,
        y: 28,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 502,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 140,
        y: 40,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 503,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 140,
        y: 52,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 504,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 140,
        y: 64,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 505,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 140,
        y: 76,
        cx: 58,
        cy: 12,
    },
    RecompControlSpec {
        id: 601,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 26,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 602,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 38,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 603,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 50,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 604,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 62,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 605,
        class_name: "EDIT",
        text: "",
        style: 0x5881_0000,
        ex_style: 0x0000_0000,
        x: 49,
        y: 74,
        cx: 88,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 9,
        y: 22,
        cx: 195,
        cy: 69,
    },
];

pub const DLG_XXHIGHSCORES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XXHIGHSCORES,
    title: "High Scores",
    font_name: "",
    font_size: 0,
    style: 0x80C8_2080,
    ex_style: 0x0000_0000,
    x: 20,
    y: 22,
    cx: 211,
    cy: 116,
    controls: DLG_XXHIGHSCORES_CONTROLS,
};

pub const DLG_XXKEYMAPPER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 221,
        y: 84,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 221,
        y: 105,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 501,
        class_name: "BUTTON",
        text: "Default",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 221,
        y: 127,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 401,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 50,
        y: 82,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 402,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 157,
        y: 82,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 404,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 50,
        y: 105,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 405,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 157,
        y: 105,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 406,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 50,
        y: 130,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 403,
        class_name: "COMBOBOX",
        text: "",
        style: 0x5021_0003,
        ex_style: 0x0000_0000,
        x: 157,
        y: 130,
        cx: 53,
        cy: 70,
    },
    RecompControlSpec {
        id: 811,
        class_name: "STATIC",
        text: "Plunger",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 114,
        y: 133,
        cx: 39,
        cy: 8,
    },
    RecompControlSpec {
        id: 807,
        class_name: "STATIC",
        text: "Right Flipper",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 107,
        y: 84,
        cx: 46,
        cy: 10,
    },
    RecompControlSpec {
        id: 912,
        class_name: "STATIC",
        text: "Left Table Bump",
        style: 0x5002_0001,
        ex_style: 0x0000_0000,
        x: 12,
        y: 102,
        cx: 34,
        cy: 19,
    },
    RecompControlSpec {
        id: 914,
        class_name: "STATIC",
        text: "Right Table Bump",
        style: 0x5002_0001,
        ex_style: 0x0000_0000,
        x: 115,
        y: 102,
        cx: 38,
        cy: 19,
    },
    RecompControlSpec {
        id: 801,
        class_name: "STATIC",
        text: "To change game controls, choose the control options you want, click the Arrow buttons to change specific keys, and then choose OK.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 13,
        cx: 249,
        cy: 18,
    },
    RecompControlSpec {
        id: 802,
        class_name: "STATIC",
        text: "To restore 3D Pinball to its original settings, choose Default, and then choose OK. To use the Arrow keys on the numeric keypad, make sure NUMLOCK is off.",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 12,
        y: 32,
        cx: 256,
        cy: 25,
    },
    RecompControlSpec {
        id: 908,
        class_name: "BUTTON",
        text: "Control Options",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 5,
        y: 67,
        cx: 214,
        cy: 87,
    },
    RecompControlSpec {
        id: 803,
        class_name: "STATIC",
        text: "Left Flipper",
        style: 0x5002_0002,
        ex_style: 0x0000_0000,
        x: 9,
        y: 84,
        cx: 39,
        cy: 10,
    },
    RecompControlSpec {
        id: 909,
        class_name: "BUTTON",
        text: "Instructions",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 5,
        y: 1,
        cx: 265,
        cy: 61,
    },
    RecompControlSpec {
        id: 916,
        class_name: "STATIC",
        text: "BottomTable Bump",
        style: 0x5002_0001,
        ex_style: 0x0000_0000,
        x: 7,
        y: 127,
        cx: 41,
        cy: 19,
    },
];

pub const DLG_XXKEYMAPPER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_XXKEYMAPPER,
    title: "3D Pinball: Player Controls",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x94C8_20C0,
    ex_style: 0x0000_0000,
    x: 2,
    y: 9,
    cx: 277,
    cy: 158,
    controls: DLG_XXKEYMAPPER_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_ABOUT,
    &DLG_HIGHSCORES,
    &DLG_EDIT_COMPONENTS,
    &DLG_KEYMAPPER,
    &DLG_XXHIGHSCORES,
    &DLG_XXKEYMAPPER,
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0000_0010,
        text: "&Game",
        children: &[
            RecompMenuItem {
                id: 101,
                flags: 0x0000_0000,
                text: "&New Game\tF2",
                children: &[],
            },
            RecompMenuItem {
                id: 401,
                flags: 0x0000_0000,
                text: "&Launch Ball",
                children: &[],
            },
            RecompMenuItem {
                id: 402,
                flags: 0x0000_0000,
                text: "&Pause/Resume Game\tF3",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000_0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 103,
                flags: 0x0000_0000,
                text: "&High Scores...",
                children: &[],
            },
            RecompMenuItem {
                id: 404,
                flags: 0x0000_0000,
                text: "&Demo",
                children: &[],
            },
            RecompMenuItem {
                id: 105,
                flags: 0x0000_0080,
                text: "E&xit",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000_0010,
        text: "&Options",
        children: &[
            RecompMenuItem {
                id: 403,
                flags: 0x0000_0000,
                text: "&Full Screen\tF4",
                children: &[],
            },
            RecompMenuItem {
                id: 405,
                flags: 0x0000_0000,
                text: "Select &Table",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000_0010,
                text: "Select &Players",
                children: &[
                    RecompMenuItem {
                        id: 408,
                        flags: 0x0000_0000,
                        text: "&1 Player",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 409,
                        flags: 0x0000_0000,
                        text: "&2 Players",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 410,
                        flags: 0x0000_0000,
                        text: "&3 Players",
                        children: &[],
                    },
                    RecompMenuItem {
                        id: 411,
                        flags: 0x0000_0080,
                        text: "&4 Players",
                        children: &[],
                    },
                ],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000_0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 201,
                flags: 0x0000_0000,
                text: "&Sounds",
                children: &[],
            },
            RecompMenuItem {
                id: 202,
                flags: 0x0000_0000,
                text: "&Music",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000_0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 406,
                flags: 0x0000_0080,
                text: "P&layer Controls...\tF8",
                children: &[],
            },
        ],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0000_0090,
        text: "&Help",
        children: &[
            RecompMenuItem {
                id: 301,
                flags: 0x0000_0000,
                text: "&Help Topics\tF1",
                children: &[],
            },
            RecompMenuItem {
                id: 0,
                flags: 0x0000_0000,
                text: "",
                children: &[],
            },
            RecompMenuItem {
                id: 102,
                flags: 0x0000_0080,
                text: "&About Pinball",
                children: &[],
            },
        ],
    },
];

pub const ACCELS: &[RecompAccel] = &[];

pub const STRINGS: &[(u32, &str)] = &[
    (0, "Replay Awarded"),
    (1, "Ball Locked"),
    (2, "Center Post\n%ld"),
    (3, "Bonus Awarded\n%ld"),
    (4, "Bonus Activated"),
    (5, "Weapons Upgraded"),
    (6, "Engine Upgraded"),
    (7, "Bonus up 1 Million"),
    (8, "Extra Ball Available\n%ld"),
    (9, "Extra Ball"),
    (10, "Reflex Shot Award\n%ld"),
    (11, "Final Battle Won"),
    (12, "Hyperspace Bonus\n%ld"),
    (13, "Hyperspace Bonus Available"),
    (14, "Jackpot Awarded\n%ld"),
    (15, "Jackpot Activated"),
    (16, "Multiball"),
    (17, "Ramp Bonus Awarded"),
    (18, "Light Added"),
    (19, "Ramp Bonus On"),
    (20, "Light Reset Off"),
    (21, "Skill Shot\n%ld"),
    (22, "Game Paused\nF3 to Resume"),
    (23, "Continue Play"),
    (24, "F2 Starts New Game"),
    (25, "Careful..."),
    (26, "Player 1"),
    (27, "Player 2"),
    (28, "Player 3"),
    (29, "Player 4"),
    (30, "Demo\nPlayer 1"),
    (31, "Demo\nPlayer 2"),
    (32, "Demo\nPlayer 3"),
    (33, "Demo\nPlayer 4"),
    (34, "Game Over"),
    (35, "TILT!"),
    (36, "This program requires an 80386 or later CPU."),
    (37, "80386 Required"),
    (38, "3D Pinball for Windows - Space Cadet"),
    (39, "One or more of the player controls is set to the same key,\nfor best performance use unique keys for each control."),
    (40, "Clear High Scores?"),
    (41, "Confirm"),
    (42, "WAVEMIX.INF is missing - it must be in the pinball directory!"),
    (43, "Warning:"),
    (44, "Ship Re-Fueled"),
    (45, "Gravity Well"),
    (46, "Time Warp Forward"),
    (47, "Time Warp Backward"),
    (48, "Maelstrom!"),
    (49, "Wormhole"),
    (50, "Awaiting Deployment"),
    (51, "Flags Upgraded"),
    (52, "Bonus Hold"),
    (53, "Level One Commendation"),
    (54, "Level Two Commendation"),
    (55, "Level Three Commendation"),
    (56, "Field Multiplier 2x"),
    (57, "Field Multiplier 3x"),
    (58, "Field Multiplier 5x"),
    (59, "Field Multiplier 10x"),
    (60, "Target Practice"),
    (61, "Launch Training"),
    (62, "Re-Entry Training"),
    (63, "Science"),
    (64, "Stray Comet"),
    (65, "Black Hole"),
    (66, "Space Radiation"),
    (67, "Bug Hunt"),
    (68, "Alien Menace"),
    (69, "Rescue"),
    (70, "Satellite Retrieval"),
    (71, "Recon"),
    (72, "Doomsday Machine"),
    (73, "Cosmic Plague"),
    (74, "Secret"),
    (75, "Time Warp"),
    (76, "Maelstrom"),
    (77, "Mission Accepted\n%ld"),
    (78, "Mission Completed\n%ld"),
    (79, "%s Mission Selected"),
    (80, "Black Hole\n%ld"),
    (81, "Gravity Normalized\n%ld"),
    (82, "Gravity Well\n%ld"),
    (83, "Promotion to %s"),
    (84, "Cadet"),
    (85, "Ensign"),
    (86, "Lieutenant"),
    (87, "Captain"),
    (88, "Lt Commander"),
    (89, "Commander"),
    (90, "Commodore"),
    (91, "Admiral"),
    (92, "Fleet Admiral"),
    (93, "Wormhole Opened"),
    (94, "Crash Bonus\n%ld"),
    (95, "Replay Ball"),
    (96, "Re-Deploy"),
    (97, "Player 1 Shoot Again"),
    (98, "Player 2 Shoot Again"),
    (99, "Player 3 Shoot Again"),
    (100, "Player 4 Shoot Again"),
    (101, "This 3D Pinball Table was created for Microsoft by Maxis.\nFor more information call (800)-336-2947\n(US and Canadian customers only).\nCopyright (c) 1995 Maxis."),
    (102, "3D Pinball Table created for Microsoft by Maxis. Copyright (c) 1995 Maxis."),
    (103, "About 3D Pinball"),
    (104, "Hit Mission Targets To Select Mission"),
    (105, "Re-Fuel Ship"),
    (106, "Launch Ramp To Accept %s Mission"),
    (107, "Attack Bumpers Hits\nLeft: %d"),
    (108, "Target Training Passed"),
    (109, "Mission Aborted"),
    (110, "Launches Left: %d"),
    (111, "Launch Training Passed"),
    (112, "Re-Entries Left: %d"),
    (113, "Re-Entry Training Passed"),
    (114, "Drop Targets\nLeft: %d"),
    (115, "Science Mission Completed"),
    (116, "Warning -- Low Fuel"),
    (117, "Fill Right Hazard Banks"),
    (118, "Hyperspace Launch"),
    (119, "Comet Destroyed"),
    (120, "Enter Wormhole"),
    (121, "Radiation Eliminated"),
    (122, "Upgrade Launch Bumpers"),
    (123, "Enter Black Hole"),
    (124, "Black Hole Eliminated"),
    (125, "Targets\nLeft: %d"),
    (126, "Xenomorphs Destroyed"),
    (127, "Upgrade Flags"),
    (128, "Hyperspace Launch"),
    (129, "Survivors Rescued"),
    (130, "Aliens Repelled"),
    (131, "Hit Fuel Targets"),
    (132, "Remote Attack Bumper Hits\nLeft: %d"),
    (133, "Satellite Repaired"),
    (134, "Lane Passes\nLeft: %d"),
    (135, "Shoot Ball Up Fuel Chute"),
    (136, "Survey Complete"),
    (137, "Out Lane Passes\nLeft: %d"),
    (138, "Doomsday Machine Destroyed"),
    (139, "Roll Flags: %d"),
    (140, "Hit Space Warp Rollover"),
    (141, "Plague Eliminated"),
    (142, "Hit Yellow Wormhole"),
    (143, "Hit Red Wormhole"),
    (144, "Hit Green Wormhole"),
    (145, "Plans Recovered"),
    (146, "Rebound Hits\nLeft: %d"),
    (147, "Hit Hyperspace Chute or Launch Ramp"),
    (148, "Drop Target Hits\nLeft: %d"),
    (149, "Spot Target Hits\nLeft: %d"),
    (150, "Lanes Passes\nLeft: %d"),
    (151, "Shoot Ball Up Fuel Chute"),
    (152, "Hit Launch Ramp"),
    (153, "Hit Flags"),
    (154, "Hit Worm Hole"),
    (155, "Hyperspace Chute to end Maelstrom"),
    (156, "pinball.mid"),
    (158, "1 UseBitmapFont"),
    (159, "90 Left Flipper Key"),
    (160, "191 Right Flipper Key"),
    (161, "32 Plunger Key"),
    (162, "88 Bump Left Key"),
    (163, "190 Bump Right Key"),
    (164, "38 Bump Bottom Key"),
    (165, "Software\\Microsoft\\Plus!\\Pinball"),
    (166, "SpaceCadet"),
    (167, "1c7c22a0-9576-11ce-bf80-444553540000"),
    (168, "PINBALL.DAT"),
    (169, "Space Cadet"),
    (170, "Error:"),
    (171, "Unable to find other tables."),
    (172, "3D Pinball\nSpace Cadet"),
    (173, "Promotion to %s"),
    (174, "Demotion to %s"),
    (175, "Upgrade Attack Bumpers"),
    (176, "Fill Left Hazard Banks"),
    (177, "HIGH SCORE"),
    (178, "pinball.chm"),
    (179, "Not enough memory to run 3D Pinball."),
    (180, "Player 1's Score\n%ld"),
    (181, "Player 2's Score\n%ld"),
    (182, "Player 3's Score\n%ld"),
    (183, "Player 4's Score\n%ld"),
    (184, "High Score 1\n%ld"),
    (185, "High Score 2\n%ld"),
    (186, "High Score 3\n%ld"),
    (187, "High Score 4\n%ld"),
    (188, "High Score 5\n%ld"),
    (189, "255 255 255   (R G B default font color)"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

/// Looks up a dialog template by numeric resource ID.
pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

/// Looks up a dialog template by authentic PE resource name (case-insensitive).
pub fn dialog_spec_by_name(name: &str) -> Option<&'static RecompDialogSpec> {
    if name.eq_ignore_ascii_case(DLG_NAME_ABOUT) {
        Some(&DLG_ABOUT)
    } else if name.eq_ignore_ascii_case(DLG_NAME_HIGHSCORES) {
        Some(&DLG_HIGHSCORES)
    } else if name.eq_ignore_ascii_case(DLG_NAME_EDIT_COMPONENTS) {
        Some(&DLG_EDIT_COMPONENTS)
    } else if name.eq_ignore_ascii_case(DLG_NAME_KEYMAPPER) {
        Some(&DLG_KEYMAPPER)
    } else if name.eq_ignore_ascii_case(DLG_NAME_XXHIGHSCORES) {
        Some(&DLG_XXHIGHSCORES)
    } else if name.eq_ignore_ascii_case(DLG_NAME_XXKEYMAPPER) {
        Some(&DLG_XXKEYMAPPER)
    } else {
        None
    }
}

/// Exact port of `_score_string_format@8` (`0x1004F99`).
/// Returns an empty string for sentinel `EMPTY_HIGH_SCORE` (-999); otherwise formats
/// with comma thousands separators.
pub fn score_string_format(score: i32) -> String {
    if score == EMPTY_HIGH_SCORE {
        return String::new();
    }
    let b = score / 1_000_000_000;
    let m = (score % 1_000_000_000) / 1_000_000;
    let k = (score % 1_000_000) / 1_000;
    let r = score % 1_000;
    if b > 0 {
        format!("{b},{m:03},{k:03},{r:03}")
    } else if m > 0 {
        format!("{m},{k:03},{r:03}")
    } else if k > 0 {
        format!("{k},{r:03}")
    } else {
        format!("{score}")
    }
}

/// Authentic key display helper mirroring `_get_vk_key_name@8` (`0x100580C`).
pub fn vk_key_label(vk: u16) -> String {
    match vk {
        32 => "Space".to_string(),
        37 => "Left".to_string(),
        38 => "Up".to_string(),
        39 => "Right".to_string(),
        40 => "Down".to_string(),
        190 => ".".to_string(),
        191 => "/".to_string(),
        0x41..=0x5A | 0x30..=0x39 => (vk as u8 as char).to_string(),
        _ => format!("VK_{vk}"),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GameMode {
    InGame = 1,
    GameOver = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyMapping {
    pub left_flipper: u16,
    pub right_flipper: u16,
    pub plunger: u16,
    pub bump_left: u16,
    pub bump_right: u16,
    pub bump_bottom: u16,
}

impl Default for KeyMapping {
    fn default() -> Self {
        Self {
            left_flipper: DEFAULT_VK_LEFT_FLIPPER,
            right_flipper: DEFAULT_VK_RIGHT_FLIPPER,
            plunger: DEFAULT_VK_PLUNGER,
            bump_left: DEFAULT_VK_BUMP_LEFT,
            bump_right: DEFAULT_VK_BUMP_RIGHT,
            bump_bottom: DEFAULT_VK_BUMP_BOTTOM,
        }
    }
}

impl KeyMapping {
    pub const fn as_array(self) -> [u16; 6] {
        [
            self.left_flipper,
            self.right_flipper,
            self.plunger,
            self.bump_left,
            self.bump_right,
            self.bump_bottom,
        ]
    }

    /// Mirrors the duplicate-key check in `_KeyMapDlgProc@16` (`0x1005AE2`).
    pub const fn has_duplicate(self) -> bool {
        let keys = self.as_array();
        let mut i = 0;
        while i < 5 {
            let mut j = i + 1;
            while j < 6 {
                if keys[i] == keys[j] {
                    return true;
                }
                j += 1;
            }
            i += 1;
        }
        false
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HighScoreEntry {
    pub name: String,
    pub score: i32,
}

impl Default for HighScoreEntry {
    fn default() -> Self {
        Self {
            name: String::new(),
            score: EMPTY_HIGH_SCORE,
        }
    }
}

/// Live reassembled Windows XP 3D Pinball Space Cadet runtime state.
#[derive(Clone, Debug)]
pub struct WinxpPinballRecomp {
    pub sounds_enabled: bool,
    pub music_enabled: bool,
    pub full_screen: bool,
    pub full_screen_menu_visible: bool,
    pub player_count: u32,
    pub paused: bool,
    pub demo_mode: bool,
    pub game_mode: GameMode,
    pub has_focus: bool,
    pub activated: bool,
    pub no_time_loss: bool,
    pub quit_requested: bool,
    pub ball_launched: bool,
    pub score: u32,
    pub ball_number: u32,
    pub ball_x: f32,
    pub ball_y: f32,
    pub ball_vx: f32,
    pub ball_vy: f32,
    pub left_flipper_up: bool,
    pub right_flipper_up: bool,
    pub bumper_hits: u32,
    pub extra_balls: u32,
    pub unlimited_balls: bool,
    pub gravity_well_active: bool,
    pub rank_index: u32,
    pub cheat_mode: bool,
    pub bdoor_state: u32,
    pub disp_frame_rate: bool,
    pub disp_gr_history: bool,
    pub key_map: KeyMapping,
    pub pending_key_map: KeyMapping,
    pub high_scores: [HighScoreEntry; 5],
    pub high_score_enter_name: bool,
    pub high_score_position: i32,
    pub high_score_pending_score: i32,
    pub high_score_default_name: String,
    pub info_text: String,
    pub mission_text: String,
    pub window_title: String,
    pub help_shown_count: u32,
    pub about_shown_count: u32,
    pub select_table_available: bool,
    pub last_message_box: Option<(String, String)>,
    pub active_dialog: Option<RecompDialogTree>,
    pub next_dialog_hwnd: u32,
}

impl Default for WinxpPinballRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinxpPinballRecomp {
    /// Initializes runtime state matching `_WinMain@16` (`0x100833A`) and `_options_init@4` (`0x1005F69`).
    pub fn new() -> Self {
        Self {
            sounds_enabled: true,
            music_enabled: false,
            full_screen: false,
            full_screen_menu_visible: false,
            player_count: 1,
            paused: false,
            demo_mode: false,
            game_mode: GameMode::InGame,
            has_focus: true,
            activated: true,
            no_time_loss: false,
            quit_requested: false,
            ball_launched: false,
            score: 0,
            ball_number: 1,
            ball_x: 0.90,
            ball_y: 0.84,
            ball_vx: 0.0,
            ball_vy: 0.0,
            left_flipper_up: false,
            right_flipper_up: false,
            bumper_hits: 0,
            extra_balls: 0,
            unlimited_balls: false,
            gravity_well_active: false,
            rank_index: 0,
            cheat_mode: false,
            bdoor_state: 0,
            disp_frame_rate: false,
            disp_gr_history: false,
            key_map: KeyMapping::default(),
            pending_key_map: KeyMapping::default(),
            high_scores: core::array::from_fn(|_| HighScoreEntry::default()),
            high_score_enter_name: false,
            high_score_position: -1,
            high_score_pending_score: 0,
            high_score_default_name: String::new(),
            info_text: load_string(26).unwrap_or("Player 1").to_string(),
            mission_text: String::new(),
            window_title: WINDOW_TITLE.to_string(),
            help_shown_count: 0,
            about_shown_count: 0,
            select_table_available: false,
            last_message_box: None,
            active_dialog: None,
            next_dialog_hwnd: 0x0003_0000,
        }
    }

    pub const fn client_size(&self) -> PxRect {
        PxRect {
            x: 0,
            y: 0,
            w: DEFAULT_CLIENT_WIDTH,
            h: DEFAULT_CLIENT_HEIGHT,
        }
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    pub fn rank_name(&self) -> &'static str {
        let idx = (self.rank_index as usize).min(RANK_STRING_IDS.len() - 1);
        load_string(RANK_STRING_IDS[idx]).unwrap_or("Cadet")
    }

    /// Returns whether a menu item is currently checked (`_options_menu_check@8`).
    pub fn is_menu_checked(&self, id: u32) -> bool {
        match id {
            IDM_SOUNDS => self.sounds_enabled,
            IDM_MUSIC => self.music_enabled,
            IDM_FULL_SCREEN => self.full_screen,
            IDM_PLAYERS_1 => self.player_count == 1,
            IDM_PLAYERS_2 => self.player_count == 2,
            IDM_PLAYERS_3 => self.player_count == 3,
            IDM_PLAYERS_4 => self.player_count == 4,
            _ => false,
        }
    }

    /// Instantiates a dialog by numeric resource ID in exact PE `DLGTEMPLATE` HWND order
    /// and runs its `WM_INITDIALOG` setup.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec_by_id(res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x0100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        self.init_dialog_tree(&mut tree);
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Instantiates a dialog by authentic PE resource name (`"DIALOG_1"`, `"DLG_HIGHSCORES"`, etc.).
    pub fn open_dialog_by_name(&mut self, name: &str) -> Option<&RecompDialogTree> {
        let spec = dialog_spec_by_name(name)?;
        self.open_dialog(spec.res_id)
    }

    fn init_dialog_tree(&mut self, tree: &mut RecompDialogTree) {
        match tree.dialog_res_id {
            IDD_HIGHSCORES | IDD_XXHIGHSCORES => {
                // Exact port of HighScore@16 WM_INITDIALOG (0x10052E9) + show_high_scores@8 (0x1005159).
                let mut shift = 0i32;
                for i in 0..5i32 {
                    if self.high_score_enter_name && self.high_score_position == i {
                        let s = score_string_format(self.high_score_pending_score);
                        if !s.is_empty() {
                            tree.set_dlg_item_text((401 + i) as u32, " ");
                            tree.set_dlg_item_text((501 + i) as u32, s);
                        }
                        shift = 1;
                    }
                    let slot = i + shift;
                    if slot < 5 {
                        let entry = &self.high_scores[i as usize];
                        let s = score_string_format(entry.score);
                        if !s.is_empty() {
                            tree.set_dlg_item_text((401 + slot) as u32, entry.name.clone());
                            tree.set_dlg_item_text((501 + slot) as u32, s);
                        }
                    }
                }
                // Hide all edit controls 601..=605 initially.
                for child in &mut tree.children {
                    if (IDC_HS_EDIT_1..=IDC_HS_EDIT_5).contains(&child.control_id) {
                        child.visible = false;
                    }
                }
                if self.high_score_enter_name {
                    if self.high_score_position < 0 || self.high_score_position >= 5 {
                        self.high_score_enter_name = false;
                    } else {
                        let edit_id = (IDC_HS_EDIT_1 as i32 + self.high_score_position) as u32;
                        if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == edit_id) {
                            c.visible = true;
                            c.enabled = true;
                            if !self.high_score_default_name.is_empty() {
                                c.text = self.high_score_default_name.clone();
                            }
                        }
                    }
                }
            }
            IDD_KEYMAPPER | IDD_XXKEYMAPPER => {
                // Exact port of KeyMapDlgProc@16 WM_INITDIALOG (0x1005BCD).
                self.pending_key_map = self.key_map;
                Self::sync_keymapper_controls(tree, self.pending_key_map);
            }
            _ => {}
        }
    }

    fn sync_keymapper_controls(tree: &mut RecompDialogTree, km: KeyMapping) {
        tree.set_dlg_item_text(IDC_KM_LEFT_FLIPPER, vk_key_label(km.left_flipper));
        tree.set_dlg_item_text(IDC_KM_RIGHT_FLIPPER, vk_key_label(km.right_flipper));
        tree.set_dlg_item_text(IDC_KM_PLUNGER, vk_key_label(km.plunger));
        tree.set_dlg_item_text(IDC_KM_BUMP_LEFT, vk_key_label(km.bump_left));
        tree.set_dlg_item_text(IDC_KM_BUMP_RIGHT, vk_key_label(km.bump_right));
        tree.set_dlg_item_text(IDC_KM_BUMP_BOTTOM, vk_key_label(km.bump_bottom));
    }

    /// Updates a pending key binding while `KEYMAPPER` / `XXKEYMAPPER` is open.
    pub fn set_keymapper_binding(&mut self, control_id: u32, vk: u16) -> bool {
        match control_id {
            IDC_KM_LEFT_FLIPPER => self.pending_key_map.left_flipper = vk,
            IDC_KM_RIGHT_FLIPPER => self.pending_key_map.right_flipper = vk,
            IDC_KM_PLUNGER => self.pending_key_map.plunger = vk,
            IDC_KM_BUMP_LEFT => self.pending_key_map.bump_left = vk,
            IDC_KM_BUMP_RIGHT => self.pending_key_map.bump_right = vk,
            IDC_KM_BUMP_BOTTOM => self.pending_key_map.bump_bottom = vk,
            _ => return false,
        }
        if let Some(tree) = self.active_dialog.as_mut() {
            if matches!(tree.dialog_res_id, IDD_KEYMAPPER | IDD_XXKEYMAPPER) {
                tree.set_dlg_item_text(control_id, vk_key_label(vk));
            }
        }
        true
    }

    /// Exact port of `_high_score_clear_table@4` (`0x1004C3C`).
    pub fn clear_high_scores(&mut self) {
        for slot in &mut self.high_scores {
            slot.score = EMPTY_HIGH_SCORE;
            slot.name.clear();
        }
    }

    /// Exact port of `_high_score_place_new_score_into@16` (`0x1004C8D`).
    pub fn place_high_score(&mut self, score: i32, name: &str, position: usize) -> bool {
        if position >= 5 {
            return false;
        }
        let mut idx = 4;
        while idx > position {
            self.high_scores[idx] = self.high_scores[idx - 1].clone();
            idx -= 1;
        }
        let truncated: String = name.chars().take(31).collect();
        self.high_scores[position] = HighScoreEntry {
            name: truncated,
            score,
        };
        true
    }

    /// Returns the rank slot (0..5) for a candidate score, or `None` if it does not qualify.
    pub fn high_score_rank_for(&self, score: i32) -> Option<usize> {
        if score <= 0 {
            return None;
        }
        self.high_scores.iter().position(|e| score > e.score)
    }

    /// Exact port of `_show_and_set_high_score_dialog@16` (`0x1005452`).
    pub fn show_and_set_high_score(&mut self, score: i32, default_name: &str) -> Option<usize> {
        let pos = self.high_score_rank_for(score)?;
        self.high_score_position = pos as i32;
        self.high_score_pending_score = score;
        self.high_score_enter_name = true;
        self.high_score_default_name = default_name.to_string();
        self.open_dialog(IDD_HIGHSCORES);
        Some(pos)
    }

    /// Exact port of `_winmain_pause@0` (`0x1007918`) and `_pb_pause_continue@0` (`0x10156E4`).
    pub fn winmain_pause(&mut self) {
        if self.full_screen {
            self.full_screen_menu_visible = !self.paused;
        }
        self.paused = !self.paused;
        self.no_time_loss = true;
        self.mission_text.clear();
        if self.paused {
            self.info_text = load_string(22)
                .unwrap_or("Game Paused
F3 to Resume")
                .to_string();
        } else if !self.demo_mode {
            let sid = if self.game_mode == GameMode::GameOver {
                24
            } else {
                23
            };
            self.info_text = load_string(sid).unwrap_or("Continue Play").to_string();
        }
    }

    /// Exact port of `_winmain_end_pause@0` (`0x1007949`).
    pub fn winmain_end_pause(&mut self) {
        if self.paused {
            if self.full_screen {
                self.full_screen_menu_visible = false;
            }
            self.winmain_pause();
        }
    }

    /// Exact port of `_winmain_new_game@0` (`0x1007976`).
    pub fn winmain_new_game(&mut self) {
        self.winmain_end_pause();
        self.demo_mode = false;
        self.game_mode = GameMode::InGame;
        self.ball_launched = false;
        self.score = 0;
        self.ball_number = 1;
        self.ball_x = 0.90;
        self.ball_y = 0.84;
        self.ball_vx = 0.0;
        self.ball_vy = 0.0;
        self.left_flipper_up = false;
        self.right_flipper_up = false;
        self.bumper_hits = 0;
        self.extra_balls = 0;
        self.rank_index = 0;
        self.info_text = load_string(26).unwrap_or("Player 1").to_string();
    }

    /// Launches the ball from the plunger lane into the upper bumper field.
    pub fn launch_ball(&mut self) {
        self.winmain_end_pause();
        self.ball_launched = true;
        self.ball_x = 0.52;
        self.ball_y = 0.28;
        self.ball_vx = -0.14;
        self.ball_vy = -0.18;
        self.bumper_hits = self.bumper_hits.saturating_add(1);
        self.score = self.score.saturating_add(1500);
    }

    /// Activates the left (`left == true`) or right (`left == false`) flipper and steps ball physics.
    pub fn trigger_flipper(&mut self, left: bool) {
        if self.paused {
            self.winmain_end_pause();
        }
        if !self.ball_launched {
            self.launch_ball();
        }
        self.left_flipper_up = left;
        self.right_flipper_up = !left;
        self.ball_vx = if left { 0.16 } else { -0.16 };
        self.ball_vy = -0.22;
        self.ball_x = (self.ball_x + self.ball_vx).clamp(0.12, 0.84);
        self.ball_y = (self.ball_y + self.ball_vy).clamp(0.16, 0.82);
        if self.ball_y <= 0.30 {
            self.ball_y = 0.42;
            self.bumper_hits = self.bumper_hits.saturating_add(1);
            self.score = self.score.saturating_add(750);
        } else {
            self.score = self.score.saturating_add(250);
        }
    }

    /// Exact port of `_pb_toggle_demo@0` (`0x1015802`).
    pub fn pb_toggle_demo(&mut self) {
        if self.demo_mode {
            self.demo_mode = false;
            self.game_mode = GameMode::GameOver;
            self.mission_text.clear();
            self.info_text = load_string(24)
                .unwrap_or("F2 Starts New Game")
                .to_string();
        } else {
            self.demo_mode = true;
            self.game_mode = GameMode::InGame;
            self.info_text = load_string(30).unwrap_or("Demo
Player 1").to_string();
        }
    }

    /// Exact port of `_options_toggle@4` (`0x10056FF`).
    pub fn options_toggle(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_SOUNDS => {
                self.sounds_enabled = !self.sounds_enabled;
                true
            }
            IDM_MUSIC => {
                self.music_enabled = !self.music_enabled;
                true
            }
            IDM_FULL_SCREEN => {
                self.full_screen = !self.full_screen;
                if !self.full_screen {
                    self.full_screen_menu_visible = false;
                }
                true
            }
            IDM_PLAYERS_1..=IDM_PLAYERS_4 => {
                self.player_count = cmd_id - 407;
                true
            }
            _ => false,
        }
    }

    /// Exact port of `_message_handler@16` `WM_COMMAND` dispatch (`0x1007EFD`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.no_time_loss = true;
        match cmd_id {
            IDM_NEW_GAME => {
                self.winmain_new_game();
                true
            }
            IDM_ABOUT => {
                if !self.paused {
                    self.winmain_pause();
                }
                self.about_shown_count += 1;
                self.open_dialog_by_name(DLG_NAME_ABOUT);
                true
            }
            IDM_HIGH_SCORES => {
                if !self.paused {
                    self.winmain_pause();
                }
                self.high_score_enter_name = false;
                self.high_score_pending_score = 0;
                self.open_dialog_by_name(DLG_NAME_HIGHSCORES);
                true
            }
            IDM_EXIT => {
                self.winmain_end_pause();
                self.quit_requested = true;
                true
            }
            IDM_END_GAME => {
                self.game_mode = GameMode::GameOver;
                self.info_text = load_string(34).unwrap_or("Game Over").to_string();
                true
            }
            IDM_SOUNDS | IDM_MUSIC | IDM_FULL_SCREEN => {
                if !self.paused {
                    self.winmain_pause();
                }
                self.options_toggle(cmd_id)
            }
            IDM_KEYBOARD_ALT | IDM_PLAYER_CONTROLS => {
                if !self.paused {
                    self.winmain_pause();
                }
                self.open_dialog_by_name(DLG_NAME_KEYMAPPER);
                true
            }
            IDM_HELP_TOPICS => {
                if !self.paused {
                    self.winmain_pause();
                }
                self.help_shown_count += 1;
                true
            }
            IDM_LAUNCH_BALL => {
                self.launch_ball();
                true
            }
            IDM_PAUSE_RESUME => {
                self.winmain_pause();
                true
            }
            IDM_DEMO => {
                self.winmain_end_pause();
                self.pb_toggle_demo();
                true
            }
            IDM_SELECT_TABLE => {
                if !self.paused {
                    self.winmain_pause();
                }
                if !self.select_table_available {
                    let cap = load_string(170).unwrap_or("Error:").to_string();
                    let msg = load_string(171)
                        .unwrap_or("Unable to find other tables.")
                        .to_string();
                    self.last_message_box = Some((cap, msg));
                }
                true
            }
            IDM_PLAYERS_1..=IDM_PLAYERS_4 => {
                self.options_toggle(cmd_id);
                self.winmain_new_game();
                true
            }
            _ => false,
        }
    }

    /// Exact port of `_message_handler@16` `WM_SYSCOMMAND` (`0x1007E8F`).
    pub fn wm_syscommand(&mut self, sc: u32) -> bool {
        match sc & 0xFFF0 {
            SC_MOVE => {
                if self.full_screen {
                    return true;
                }
                self.winmain_end_pause();
                true
            }
            SC_MINIMIZE => {
                if !self.paused {
                    self.winmain_pause();
                }
                true
            }
            SC_RESTORE => {
                self.winmain_end_pause();
                true
            }
            SC_SCREENSAVE => {
                if self.full_screen {
                    self.full_screen_menu_visible = false;
                }
                true
            }
            _ => false,
        }
    }

    /// Exact port of `_message_handler@16` `WM_ACTIVATEAPP` (`0x1007C53`).
    pub fn wm_activateapp(&mut self, active: bool) {
        self.activated = active;
        if active {
            self.no_time_loss = true;
        } else {
            self.full_screen = false;
            self.full_screen_menu_visible = false;
        }
    }

    /// Exact port of `_message_handler@16` `WM_KEYDOWN` (`0x1007D20`) and
    /// `pbctrl_bdoor_controller` (`0x100E1B0`).
    pub fn wm_keydown(&mut self, vk: u16, repeat: bool) -> bool {
        if !repeat && !self.paused && !self.demo_mode && self.game_mode == GameMode::InGame {
            self.advance_bdoor_controller(vk);
            if vk == self.key_map.plunger {
                self.launch_ball();
            } else if vk == self.key_map.left_flipper {
                self.trigger_flipper(true);
            } else if vk == self.key_map.right_flipper {
                self.trigger_flipper(false);
            }
        }
        let handled = match vk {
            VK_ESCAPE => {
                if self.full_screen {
                    self.options_toggle(IDM_FULL_SCREEN);
                }
                self.wm_syscommand(SC_MINIMIZE);
                true
            }
            VK_F1 => {
                self.help_shown_count += 1;
                true
            }
            VK_F2 => {
                self.winmain_new_game();
                true
            }
            VK_F3 => {
                self.winmain_pause();
                true
            }
            VK_F4 => {
                self.options_toggle(IDM_FULL_SCREEN);
                true
            }
            VK_F8 => {
                if !self.paused {
                    self.winmain_pause();
                }
                self.open_dialog_by_name(DLG_NAME_KEYMAPPER);
                true
            }
            _ => false,
        };
        if self.cheat_mode {
            match vk {
                0x0048 => {
                    // 'H' in message_handler sets DispGRhistory = 1 (and in pb_keydown triggers high score).
                    self.disp_gr_history = true;
                    return true;
                }
                0x0059 => {
                    // 'Y' toggles DispFrameRate and sets title to "Pinball".
                    self.window_title = "Pinball".to_string();
                    self.disp_frame_rate = !self.disp_frame_rate;
                    return true;
                }
                0x0052 => {
                    // 'R' bumps rank (cheat_bump_rank @ 0x10151F5).
                    if self.rank_index < 8 {
                        self.rank_index += 1;
                    }
                    return true;
                }
                _ => {}
            }
        }
        handled
    }

    /// Exact state-machine port of `pbctrl_bdoor_controller` (`0x100E1B0`):
    /// `"HIDDEN TEST"` -> `cheat_mode`, `"1MAX"` -> extra ball, `"BMAX"` -> unlimited balls,
    /// `"GMAX"` -> gravity well, `"RMAX"` -> rank promotion.
    fn advance_bdoor_controller(&mut self, vk: u16) {
        if vk > 0x00FF {
            self.bdoor_state = 0;
            return;
        }
        let s = self.bdoor_state;
        let next = match vk as u8 {
            b'H' => if s == 0 { 21 } else { 0 },
            b'I' => if s == 21 { 22 } else { 0 },
            b'D' => if s == 22 || s == 23 { s + 1 } else { 0 },
            b'E' => if s == 24 || s == 28 { s + 1 } else { 0 },
            b'N' => if s == 25 { 26 } else { 0 },
            b' ' => if s == 26 { 27 } else { 0 },
            b'T' => {
                if s == 27 {
                    28
                } else if s == 30 {
                    self.cheat_mode = true;
                    0
                } else {
                    0
                }
            }
            b'S' => if s == 29 { 30 } else { 0 },
            b'1' => if s == 0 { 61 } else { 0 },
            b'B' => if s == 0 { 81 } else { 0 },
            b'G' => if s == 0 { 101 } else { 0 },
            b'R' => if s == 0 { 121 } else { 0 },
            b'M' => if matches!(s, 61 | 81 | 101 | 121) { s + 1 } else { 0 },
            b'A' => if matches!(s, 62 | 82 | 102 | 122) { s + 1 } else { 0 },
            b'X' => {
                match s {
                    63 => self.extra_balls += 1,
                    83 => self.unlimited_balls = true,
                    103 => self.gravity_well_active = true,
                    123 => {
                        if self.rank_index < 8 {
                            self.rank_index += 1;
                        }
                    }
                    _ => {}
                }
                0
            }
            _ => 0,
        };
        self.bdoor_state = next;
    }

    /// Dispatches `WM_COMMAND` to the currently open modal dialog (`HighScore@16`,
    /// `KeyMapDlgProc@16`, `DIALOG_1`, `EDIT_COMPONENTS`).
    pub fn dialog_wm_command(&mut self, ctrl_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match res_id {
            IDD_HIGHSCORES | IDD_XXHIGHSCORES => match ctrl_id {
                IDOK => {
                    if self.high_score_enter_name && self.high_score_position >= 0 {
                        let edit_id = (IDC_HS_EDIT_1 as i32 + self.high_score_position) as u32;
                        let entered = self
                            .active_dialog
                            .as_ref()
                            .and_then(|d| d.get_dlg_item_text(edit_id))
                            .unwrap_or("")
                            .to_string();
                        self.place_high_score(
                            self.high_score_pending_score,
                            &entered,
                            self.high_score_position as usize,
                        );
                    }
                    self.high_score_enter_name = false;
                    self.active_dialog = None;
                    true
                }
                IDCANCEL => {
                    self.high_score_enter_name = false;
                    self.active_dialog = None;
                    true
                }
                IDC_CLEAR_HIGHSCORES => {
                    let cap = load_string(41).unwrap_or("Confirm").to_string();
                    let msg = load_string(40).unwrap_or("Clear High Scores?").to_string();
                    self.last_message_box = Some((cap, msg));
                    self.clear_high_scores();
                    self.high_score_enter_name = false;
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            IDD_KEYMAPPER | IDD_XXKEYMAPPER => match ctrl_id {
                IDOK => {
                    if self.pending_key_map.has_duplicate() {
                        let cap = load_string(43).unwrap_or("Warning:").to_string();
                        let msg = load_string(39).unwrap_or("").to_string();
                        self.last_message_box = Some((cap, msg));
                        return true;
                    }
                    self.key_map = self.pending_key_map;
                    self.active_dialog = None;
                    true
                }
                IDCANCEL => {
                    self.pending_key_map = self.key_map;
                    self.active_dialog = None;
                    true
                }
                IDC_KM_DEFAULT => {
                    self.pending_key_map = KeyMapping::default();
                    if let Some(tree) = self.active_dialog.as_mut() {
                        Self::sync_keymapper_controls(tree, self.pending_key_map);
                    }
                    true
                }
                _ => false,
            },
            IDD_ABOUT => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            IDD_EDIT_COMPONENTS => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    true
                }
                IDC_EDIT_COMP_RESET => true,
                _ => false,
            },
            _ => false,
        }
    }

    /// Renders either the active modal dialog or the 3D Pinball Space Cadet playfield and HUD.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; w * h * 4];
        let bg = [0x0C, 0x10, 0x24, 0xFF];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        let hud_w = ((w as i32) / 3).clamp(150, 210);
        let table_w = (w as i32 - hud_w - 16).max(160);
        let table_x = 8;
        let table_y = 8;
        let table_h = (h as i32 - 16).max(120);

        // Space Cadet table deck and neon border.
        pb_fill_rect(&mut buf, w, h, table_x, table_y, table_w, table_h, [0x14, 0x1A, 0x3E, 0xFF]);
        pb_stroke_rect(&mut buf, w, h, table_x, table_y, table_w, table_h, [0x48, 0x80, 0xD8, 0xFF]);

        // Right plunger lane divider.
        let lane_x = table_x + (table_w * 86) / 100;
        pb_fill_rect(&mut buf, w, h, lane_x, table_y + 36, 3, table_h - 44, [0x70, 0xA8, 0xF0, 0xFF]);

        // 3 upper playfield bumpers.
        let bumpers = [
            (table_x + (table_w * 32) / 100, table_y + (table_h * 26) / 100),
            (table_x + (table_w * 56) / 100, table_y + (table_h * 22) / 100),
            (table_x + (table_w * 46) / 100, table_y + (table_h * 38) / 100),
        ];
        for (idx, &(bx, by)) in bumpers.iter().enumerate() {
            let lit = self.bumper_hits > 0 && (self.bumper_hits as usize) % 3 == idx;
            let color = if lit {
                [0xFF, 0xE0, 0x40, 0xFF]
            } else {
                [0xD8, 0x40, 0x20, 0xFF]
            };
            pb_fill_circle(&mut buf, w, h, bx, by, 13, color);
            pb_fill_circle(&mut buf, w, h, bx, by, 6, [0xFF, 0xFF, 0xE0, 0xFF]);
        }

        // Left and right flippers.
        let flip_y = table_y + (table_h * 84) / 100;
        let left_fx = table_x + (table_w * 20) / 100;
        let right_fx = table_x + (table_w * 66) / 100;
        let left_dy = if self.left_flipper_up { -10 } else { 8 };
        let right_dy = if self.right_flipper_up { -10 } else { 8 };
        pb_fill_rect(&mut buf, w, h, left_fx, flip_y + left_dy, 48, 8, [0xE0, 0xE0, 0xF0, 0xFF]);
        pb_fill_rect(&mut buf, w, h, right_fx - 48, flip_y + right_dy, 48, 8, [0xE0, 0xE0, 0xF0, 0xFF]);

        // Metallic pinball.
        let ball_px = table_x + ((self.ball_x.clamp(0.05, 0.95) * table_w as f32) as i32);
        let ball_py = table_y + ((self.ball_y.clamp(0.05, 0.95) * table_h as f32) as i32);
        pb_fill_circle(&mut buf, w, h, ball_px, ball_py, 7, [0xD0, 0xD8, 0xE8, 0xFF]);
        pb_fill_circle(&mut buf, w, h, ball_px - 2, ball_py - 2, 2, [0xFF, 0xFF, 0xFF, 0xFF]);

        // Right-side Space Cadet HUD panel.
        let hud_x = table_x + table_w + 8;
        pb_fill_rect(&mut buf, w, h, hud_x, table_y, hud_w - 8, table_h, [0x10, 0x10, 0x18, 0xFF]);
        pb_stroke_rect(&mut buf, w, h, hud_x, table_y, hud_w - 8, table_h, [0x50, 0x58, 0x70, 0xFF]);

        let max_x = hud_x + hud_w - 14;
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            hud_x + 10,
            table_y + 12,
            "SPACE CADET",
            [0x80, 0xC8, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::bold(12.0),
            max_x,
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            hud_x + 10,
            table_y + 40,
            "SCORE",
            [0xB0, 0xB8, 0xD0, 0xFF],
            crate::ported::text_render::TextStyle::regular(11.0),
            max_x,
        );
        let score_str = score_string_format(self.score as i32);
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            hud_x + 10,
            table_y + 58,
            &score_str,
            [0xFF, 0xD8, 0x30, 0xFF],
            crate::ported::text_render::TextStyle::bold(14.0),
            max_x,
        );
        let ball_line = format!("BALL: {}", self.ball_number);
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            hud_x + 10,
            table_y + 92,
            &ball_line,
            [0xE0, 0xE8, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::regular(11.0),
            max_x,
        );
        let rank_line = format!("RANK: {}", self.rank_name());
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            hud_x + 10,
            table_y + 114,
            &rank_line,
            [0x80, 0xFF, 0x90, 0xFF],
            crate::ported::text_render::TextStyle::regular(11.0),
            max_x,
        );
        let hits_line = format!("BUMPERS: {}", self.bumper_hits);
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            hud_x + 10,
            table_y + 136,
            &hits_line,
            [0xE0, 0xE8, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::regular(11.0),
            max_x,
        );
        let status_line = if self.paused {
            "PAUSED"
        } else if self.ball_launched {
            "IN PLAY"
        } else {
            "PRESS SPACE"
        };
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            hud_x + 10,
            table_y + 168,
            status_line,
            [0xFF, 0xC0, 0x60, 0xFF],
            crate::ported::text_render::TextStyle::bold(11.0),
            max_x,
        );

        buf
    }
}

fn pb_fill_rect(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 4]) {
    let x0 = x.max(0);
    let y0 = y.max(0);
    let x1 = (x + rw).min(w as i32);
    let y1 = (y + rh).min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for py in y0..y1 {
        let row = (py as usize) * w;
        for px in x0..x1 {
            let off = (row + px as usize) * 4;
            buf[off..off + 4].copy_from_slice(&c);
        }
    }
}

fn pb_stroke_rect(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 4]) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    pb_fill_rect(buf, w, h, x, y, rw, 1, c);
    pb_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, c);
    pb_fill_rect(buf, w, h, x, y, 1, rh, c);
    pb_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, c);
}

fn pb_fill_circle(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, r: i32, c: [u8; 4]) {
    let r2 = r * r;
    for dy in -r..=r {
        for dx in -r..=r {
            if dx * dx + dy * dy <= r2 {
                let px = cx + dx;
                let py = cy + dy;
                if px >= 0 && py >= 0 && px < w as i32 && py < h as i32 {
                    let off = ((py as usize) * w + (px as usize)) * 4;
                    buf[off..off + 4].copy_from_slice(&c);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count_menu_items(items: &[RecompMenuItem]) -> usize {
        items
            .iter()
            .map(|m| 1 + count_menu_items(m.children))
            .sum()
    }

    #[test]
    fn exact_rsrc_counts_and_metadata() {
        assert_eq!(ALL_DIALOGS.len(), 6);
        assert_eq!(DLG_ABOUT.controls.len(), 4);
        assert_eq!(DLG_HIGHSCORES.controls.len(), 27);
        assert_eq!(DLG_EDIT_COMPONENTS.controls.len(), 41);
        assert_eq!(DLG_KEYMAPPER.controls.len(), 19);
        assert_eq!(DLG_XXHIGHSCORES.controls.len(), 27);
        assert_eq!(DLG_XXKEYMAPPER.controls.len(), 19);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 137);

        // MENU_1: 3 top-level popups + 7 Game + 8 Options + 4 Select Players + 3 Help = 25 items.
        assert_eq!(MENU_MAIN.len(), 3);
        assert_eq!(count_menu_items(MENU_MAIN), 25);
        assert_eq!(ACCELS.len(), 0);
        assert_eq!(STRINGS.len(), 189);
        assert_eq!(load_string(38), Some("3D Pinball for Windows - Space Cadet"));
        assert_eq!(load_string(167), Some("1c7c22a0-9576-11ce-bf80-444553540000"));
        assert_eq!(load_string(168), Some("PINBALL.DAT"));
        assert_eq!(load_string(157), None);
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut app = WinxpPinballRecomp::new();
        for spec in ALL_DIALOGS {
            let tree = app.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + idx as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
        assert!(dialog_spec_by_name("dlg_highscores").is_some());
        assert!(dialog_spec_by_name("KEYMAPPER").is_some());
        assert!(dialog_spec_by_name("DIALOG_1").is_some());
    }

    #[test]
    fn wm_command_dispatch_options_players_pause_demo_and_exit() {
        let mut app = WinxpPinballRecomp::new();
        assert_eq!(app.client_size(), PxRect { x: 0, y: 0, w: 600, h: 416 });
        assert!(app.is_menu_checked(IDM_SOUNDS));
        assert!(!app.is_menu_checked(IDM_MUSIC));
        assert!(app.is_menu_checked(IDM_PLAYERS_1));

        // Toggle Sounds (201) and Music (202): pauses game first per 0x1008105.
        assert!(app.wm_command(IDM_SOUNDS));
        assert!(!app.sounds_enabled);
        assert!(app.paused);
        assert!(app.wm_command(IDM_MUSIC));
        assert!(app.music_enabled);

        // Select 3 players (410): updates player_count and calls winmain_new_game().
        assert!(app.wm_command(IDM_PLAYERS_3));
        assert_eq!(app.player_count, 3);
        assert!(app.is_menu_checked(IDM_PLAYERS_3));
        assert!(!app.is_menu_checked(IDM_PLAYERS_1));
        assert!(!app.paused);

        // Launch ball (401), Pause/Resume (402), Demo (404), Help (301), Select Table (405).
        assert!(app.wm_command(IDM_LAUNCH_BALL));
        assert!(app.ball_launched);
        assert!(app.wm_command(IDM_PAUSE_RESUME));
        assert!(app.paused);
        assert!(app.wm_command(IDM_DEMO));
        assert!(app.demo_mode);
        assert!(!app.paused);
        assert!(app.wm_command(IDM_DEMO));
        assert!(!app.demo_mode);
        assert_eq!(app.game_mode, GameMode::GameOver);

        assert!(app.wm_command(IDM_SELECT_TABLE));
        assert_eq!(
            app.last_message_box,
            Some(("Error:".to_string(), "Unable to find other tables.".to_string()))
        );

        assert!(app.wm_command(IDM_HELP_TOPICS));
        assert_eq!(app.help_shown_count, 1);

        assert!(app.wm_command(IDM_ABOUT));
        assert_eq!(app.about_shown_count, 1);
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_ABOUT);
        assert!(app.dialog_wm_command(IDOK));
        assert!(app.active_dialog().is_none());

        assert!(app.wm_command(IDM_EXIT));
        assert!(app.quit_requested);
    }

    #[test]
    fn high_scores_dialog_formatting_entry_and_clear() {
        assert_eq!(score_string_format(EMPTY_HIGH_SCORE), "");
        assert_eq!(score_string_format(750), "750");
        assert_eq!(score_string_format(12_345), "12,345");
        assert_eq!(score_string_format(1_234_567), "1,234,567");
        assert_eq!(score_string_format(1_000_000_000), "1,000,000,000");

        let mut app = WinxpPinballRecomp::new();
        let pos = app.show_and_set_high_score(250_000, "Player 1");
        assert_eq!(pos, Some(0));
        {
            let dlg = app.active_dialog().expect("DLG_HIGHSCORES open");
            assert_eq!(dlg.dialog_res_id, IDD_HIGHSCORES);
            assert_eq!(dlg.get_dlg_item_text(IDC_HS_SCORE_1), Some("250,000"));
            assert_eq!(dlg.get_dlg_item_text(IDC_HS_EDIT_1), Some("Player 1"));
            let edit1 = dlg.children.iter().find(|c| c.control_id == IDC_HS_EDIT_1).unwrap();
            let edit2 = dlg.children.iter().find(|c| c.control_id == IDC_HS_EDIT_2).unwrap();
            assert!(edit1.visible);
            assert!(!edit2.visible);
        }
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_HS_EDIT_1, "Vida");
        assert!(app.dialog_wm_command(IDOK));
        assert!(app.active_dialog().is_none());
        assert_eq!(app.high_scores[0].name, "Vida");
        assert_eq!(app.high_scores[0].score, 250_000);

        // Open view-only High Scores via WM_COMMAND and Clear (112).
        assert!(app.wm_command(IDM_HIGH_SCORES));
        assert_eq!(
            app.active_dialog().unwrap().get_dlg_item_text(IDC_HS_NAME_1),
            Some("Vida")
        );
        assert!(app.dialog_wm_command(IDC_CLEAR_HIGHSCORES));
        assert!(app.active_dialog().is_none());
        assert_eq!(app.high_scores[0].score, EMPTY_HIGH_SCORE);
        assert_eq!(app.high_scores[0].name, "");
    }

    #[test]
    fn keymapper_duplicate_validation_and_default_reset() {
        let mut app = WinxpPinballRecomp::new();
        assert!(app.wm_command(IDM_PLAYER_CONTROLS));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_KEYMAPPER);
        assert_eq!(
            app.active_dialog().unwrap().get_dlg_item_text(IDC_KM_LEFT_FLIPPER),
            Some("Z")
        );

        // Duplicate key (set right flipper to 'Z' too) must warn and stay open.
        assert!(app.set_keymapper_binding(IDC_KM_RIGHT_FLIPPER, DEFAULT_VK_LEFT_FLIPPER));
        assert!(app.dialog_wm_command(IDOK));
        assert!(app.active_dialog().is_some());
        assert_eq!(
            app.last_message_box.as_ref().map(|(c, _)| c.as_str()),
            Some("Warning:")
        );

        // Default button (501) restores defaults, then custom unique key commits.
        assert!(app.dialog_wm_command(IDC_KM_DEFAULT));
        assert_eq!(app.pending_key_map, KeyMapping::default());
        assert!(app.set_keymapper_binding(IDC_KM_LEFT_FLIPPER, b'A' as u16));
        assert!(app.dialog_wm_command(IDOK));
        assert!(app.active_dialog().is_none());
        assert_eq!(app.key_map.left_flipper, b'A' as u16);
    }

    #[test]
    fn hotkeys_and_bdoor_cheat_sequences() {
        let mut app = WinxpPinballRecomp::new();
        // F4 toggles fullscreen, Esc exits fullscreen and pauses via SC_MINIMIZE.
        assert!(app.wm_keydown(VK_F4, false));
        assert!(app.full_screen);
        assert!(app.wm_keydown(VK_ESCAPE, false));
        assert!(!app.full_screen);
        assert!(app.paused);
        // F3 resumes.
        assert!(app.wm_keydown(VK_F3, false));
        assert!(!app.paused);

        // "1MAX" -> extra ball, "BMAX" -> unlimited balls, "GMAX" -> gravity well, "RMAX" -> rank up.
        for seq in [b"1MAX", b"BMAX", b"GMAX", b"RMAX"] {
            for b in seq {
                app.wm_keydown(*b as u16, false);
            }
        }
        assert_eq!(app.extra_balls, 1);
        assert!(app.unlimited_balls);
        assert!(app.gravity_well_active);
        assert_eq!(app.rank_name(), "Ensign");

        // Enter "HIDDEN TEST" -> cheat_mode = true, then 'R' bumps rank to Lieutenant.
        for b in b"HIDDEN TEST" {
            app.wm_keydown(*b as u16, false);
        }
        assert!(app.cheat_mode);
        assert!(app.wm_keydown(b'R' as u16, false));
        assert_eq!(app.rank_name(), "Lieutenant");
    }

    #[test]
    fn live_scoring_flippers_f2_reset_host_text_and_frame_diffs() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        static DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
        fn mock_draw(
            _buf: &mut [u8],
            _stride_px: usize,
            _x: i32,
            _y: i32,
            text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            if !text.is_empty() {
                DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
            }
        }
        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.len() as i32) * 7
        }

        let mut app = WinxpPinballRecomp::new();
        let frame_initial = app.render_rgba32(600, 416);

        DRAW_CALLS.store(0, Ordering::SeqCst);
        {
            let _guard = crate::ported::text_render::install_host_text_renderer(
                mock_draw,
                mock_measure,
            );
            let _ = app.render_rgba32(600, 416);
        }
        assert!(
            DRAW_CALLS.load(Ordering::SeqCst) > 0,
            "Pinball must route HUD text through host TrueType renderer"
        );

        // Launch ball -> live score increments and frame updates.
        assert!(app.wm_command(IDM_LAUNCH_BALL));
        assert!(app.ball_launched);
        assert!(app.score > 0);
        let frame_after_launch = app.render_rgba32(600, 416);
        assert_ne!(frame_initial, frame_after_launch);

        // Left flipper -> score increases further and frame updates.
        let prev_score = app.score;
        app.trigger_flipper(true);
        assert!(app.score > prev_score);
        assert!(app.left_flipper_up);
        let frame_after_flip = app.render_rgba32(600, 416);
        assert_ne!(frame_after_launch, frame_after_flip);

        // F2 resets score, ball, flippers, and restores initial frame.
        assert!(app.wm_keydown(VK_F2, false));
        assert_eq!(app.score, 0);
        assert!(!app.ball_launched);
        assert!(!app.left_flipper_up);
        assert_eq!(app.bumper_hits, 0);
        let frame_after_f2 = app.render_rgba32(600, 416);
        assert_eq!(frame_initial, frame_after_f2);
    }
}

