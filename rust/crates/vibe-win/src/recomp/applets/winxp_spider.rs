//! Reassembled Windows XP Spider Solitaire (`spider.exe`, 538624 bytes, x86, entry 0x8fb2).
//!
//! All 5 `RT_DIALOG` templates (`107`, `117`, `118`, `119`, `130`; 42 total `DLGITEMTEMPLATE`
//! controls), the `101` `RT_MENU` tree, the `102` `RT_ACCELERATOR` table (12 entries), and all
//! 50 `RT_STRING` entries are embedded verbatim from
//! `/tmp/recomp-pe/winxp-spider_winxp.rsrc.json`.
//!
//! `_wWinMain@16` (`0x10070C0`), `WndProc` (`0x10070AB`), `CSpdrApp::HandleEvent` (`0x1006DB6`),
//! `CSpdrApp::HandleCommand` (`0x1006BC3`), `CSpdrApp::StartGame` (`0x1005AFB`),
//! `CSpdrApp::DealNewRow` (`0x10069B2`), `CSpdrApp::MoveCards` (`0x1004C2D`),
//! `CSpdrApp::Undo` (`0x1004EF8`), `CSpdrApp::RemoveSuit` (`0x10064D5`),
//! `CSpdrApp::WinGame` (`0x10061F0`), `CSpdrApp::AddToScore` (`0x1003596`),
//! `CSpdrApp::UpdateStats` (`0x10048C1`), `CSpdrApp::ResetStats` (`0x1002D75`),
//! `CDeck::Shuffle` (`0x100746E`), and all 5 `DlgProc` routines (`0x1007565`, `0x10078D9`,
//! `0x1007BE2` + `0x10076C2`, `0x1007B06`, `0x1002F77`) are reassembled in safe Rust.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "spider.exe";
pub const PE_IMAGE_BYTES: usize = 538_624;
pub const PE_ENTRY_RVA: u32 = 0x8FB2;
pub const WINDOW_CLASS_NAME: &str = "Spider";
pub const REGISTRY_SUBKEY: &str = "Software\\Microsoft\\Spider";

// Authentic spider.exe WM_COMMAND identifiers (RT_MENU 101 / CSpdrApp::HandleCommand 0x1006BC3).
pub const IDM_ABOUT: u32 = 40002;
pub const IDM_HELP_CONTENTS: u32 = 40003;
pub const IDM_EXIT: u32 = 40004;
pub const IDM_NEWGAME: u32 = 40005;
pub const IDM_RESTART: u32 = 40006;
pub const IDM_DEAL: u32 = 40007;
pub const IDM_UNDO: u32 = 40010;
pub const IDM_SAVE: u32 = 40011;
pub const IDM_OPEN: u32 = 40012;
pub const IDM_HINT: u32 = 40013;
pub const IDM_STATS: u32 = 40014;
pub const IDM_OPTIONS: u32 = 40015;
pub const IDM_DEAL_TOP: u32 = 40016;
pub const IDM_DIFFICULTY: u32 = 40017;

// Authentic spider.exe RT_DIALOG resource identifiers.
pub const IDD_ABOUT: u32 = 107;
pub const IDD_OPTIONS: u32 = 117;
pub const IDD_STATS: u32 = 118;
pub const IDD_DIFFICULTY: u32 = 119;
pub const IDD_WIN: u32 = 130;

// Authentic spider.exe menu and accelerator resource identifiers.
pub const IDR_MENU_MAIN: u32 = 101;
pub const IDR_ACCEL_MAIN: u32 = 102;

// Standard Win32 dialog button IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;
pub const IDC_STATIC: u32 = 65535;

// Spider Options dialog (117) control IDs.
pub const IDC_OPT_ANIM_DEAL: u32 = 1001;
pub const IDC_OPT_SAVE_ON_EXIT: u32 = 1002;
pub const IDC_OPT_LOAD_AT_START: u32 = 1003;
pub const IDC_OPT_PROMPT_SAVE: u32 = 1004;
pub const IDC_OPT_PROMPT_LOAD: u32 = 1005;
pub const IDC_OPT_SOUND: u32 = 1006;

// Spider Statistics dialog (118) control IDs.
pub const IDC_STATS_RESET: u32 = 1002;
pub const IDC_STATS_WINS: u32 = 1003;
pub const IDC_STATS_LOSSES: u32 = 1004;
pub const IDC_STATS_WINRATE: u32 = 1005;
pub const IDC_STATS_HIGHSCORE: u32 = 1006;
pub const IDC_STATS_MOST_WINS: u32 = 1007;
pub const IDC_STATS_MOST_LOSSES: u32 = 1008;
pub const IDC_STATS_CURRENT: u32 = 1009;
pub const IDC_STATS_TAB: u32 = 1011;
pub const IDC_STATS_TAB_EASY: u32 = 1012;
pub const IDC_STATS_TAB_MEDIUM: u32 = 1013;
pub const IDC_STATS_TAB_DIFFICULT: u32 = 1014;

// Difficulty dialog (119) radio button IDs.
pub const IDC_DIFF_EASY: u32 = 1008;
pub const IDC_DIFF_MEDIUM: u32 = 1009;
pub const IDC_DIFF_DIFFICULT: u32 = 1010;

// Win32 message identifiers handled by CSpdrApp::HandleEvent (0x1006DB6).
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_MOVE: u32 = 0x0003;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_ACTIVATEAPP: u32 = 0x001C;
pub const WM_GETMINMAXINFO: u32 = 0x0024;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const VK_ESCAPE: u32 = 27;
pub const TCN_SELCHANGE: i32 = -551;

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[RecompControlSpec {
    id: 1,
    class_name: "BUTTON",
    text: "OK",
    style: 1342242817,
    ex_style: 0,
    x: 102,
    y: 162,
    cx: 50,
    cy: 14,
}];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Spider",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429029056,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 253,
    cy: 183,
    controls: DLG_ABOUT_CONTROLS,
};

pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 1342242817,
        ex_style: 0,
        x: 41,
        y: 119,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 1342242816,
        ex_style: 0,
        x: 107,
        y: 119,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1001,
        class_name: "BUTTON",
        text: "&Animate when dealing cards",
        style: 1342242819,
        ex_style: 0,
        x: 9,
        y: 9,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "BUTTON",
        text: "Automatically &save game on exit",
        style: 1342242819,
        ex_style: 0,
        x: 9,
        y: 26,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: 1003,
        class_name: "BUTTON",
        text: "Automatically &open previous game at startup",
        style: 1342242819,
        ex_style: 0,
        x: 9,
        y: 43,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: 1004,
        class_name: "BUTTON",
        text: "&Prompt before saving a game",
        style: 1342242819,
        ex_style: 0,
        x: 9,
        y: 60,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "BUTTON",
        text: "Prompt &before opening a saved game",
        style: 1342242819,
        ex_style: 0,
        x: 9,
        y: 77,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "BUTTON",
        text: "Use sound &effects",
        style: 1342242819,
        ex_style: 0,
        x: 9,
        y: 94,
        cx: 174,
        cy: 14,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "Spider Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2160601280,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 199,
    cy: 140,
    controls: DLG_OPTIONS_CONTROLS,
};

pub const DLG_STATS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 1342242817,
        ex_style: 0,
        x: 22,
        y: 177,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1002,
        class_name: "BUTTON",
        text: "&Reset",
        style: 1342242816,
        ex_style: 0,
        x: 88,
        y: 177,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1011,
        class_name: "SysTabControl32",
        text: "Tab1",
        style: 1342243328,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 153,
        cy: 163,
    },
    RecompControlSpec {
        id: 1012,
        class_name: "STATIC",
        text: "Easy",
        style: 1073741824,
        ex_style: 0,
        x: 7,
        y: 11,
        cx: 16,
        cy: 8,
    },
    RecompControlSpec {
        id: 1013,
        class_name: "STATIC",
        text: "Medium",
        style: 1073741824,
        ex_style: 0,
        x: 67,
        y: 11,
        cx: 26,
        cy: 8,
    },
    RecompControlSpec {
        id: 1014,
        class_name: "STATIC",
        text: "Difficult",
        style: 1073741824,
        ex_style: 0,
        x: 136,
        y: 11,
        cx: 24,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "High Score",
        style: 1342177287,
        ex_style: 0,
        x: 15,
        y: 25,
        cx: 137,
        cy: 24,
    },
    RecompControlSpec {
        id: 1006,
        class_name: "STATIC",
        text: "",
        style: 1342308352,
        ex_style: 0,
        x: 26,
        y: 35,
        cx: 107,
        cy: 11,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Percentage",
        style: 1342177287,
        ex_style: 0,
        x: 15,
        y: 52,
        cx: 137,
        cy: 55,
    },
    RecompControlSpec {
        id: 1003,
        class_name: "STATIC",
        text: "Wins:",
        style: 1342308352,
        ex_style: 0,
        x: 26,
        y: 65,
        cx: 107,
        cy: 11,
    },
    RecompControlSpec {
        id: 1004,
        class_name: "STATIC",
        text: "Losses:",
        style: 1342308352,
        ex_style: 0,
        x: 26,
        y: 78,
        cx: 107,
        cy: 11,
    },
    RecompControlSpec {
        id: 1005,
        class_name: "STATIC",
        text: "Win Rate:",
        style: 1342308352,
        ex_style: 0,
        x: 26,
        y: 91,
        cx: 107,
        cy: 11,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Streaks",
        style: 1342177287,
        ex_style: 0,
        x: 15,
        y: 110,
        cx: 137,
        cy: 55,
    },
    RecompControlSpec {
        id: 1007,
        class_name: "STATIC",
        text: "Most Wins:",
        style: 1342308352,
        ex_style: 0,
        x: 26,
        y: 122,
        cx: 107,
        cy: 11,
    },
    RecompControlSpec {
        id: 1008,
        class_name: "STATIC",
        text: "Most Losses:",
        style: 1342308352,
        ex_style: 0,
        x: 26,
        y: 136,
        cx: 107,
        cy: 11,
    },
    RecompControlSpec {
        id: 1009,
        class_name: "STATIC",
        text: "Current:",
        style: 1342308352,
        ex_style: 0,
        x: 26,
        y: 150,
        cx: 107,
        cy: 11,
    },
];

pub const DLG_STATS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STATS,
    title: "Spider Statistics",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2160593088,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 167,
    cy: 198,
    controls: DLG_STATS_CONTROLS,
};

pub const DLG_DIFFICULTY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Select the game difficulty level that you want:",
        style: 1342308352,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 183,
        cy: 19,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#121",
        style: 1342177283,
        ex_style: 0,
        x: 17,
        y: 62,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#120",
        style: 1342177283,
        ex_style: 0,
        x: 26,
        y: 62,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#122",
        style: 1342177283,
        ex_style: 0,
        x: 35,
        y: 46,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#122",
        style: 1342177283,
        ex_style: 0,
        x: 35,
        y: 62,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#123",
        style: 1342177283,
        ex_style: 0,
        x: 44,
        y: 30,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#123",
        style: 1342177283,
        ex_style: 0,
        x: 44,
        y: 46,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "#123",
        style: 1342177283,
        ex_style: 0,
        x: 44,
        y: 62,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: 1008,
        class_name: "BUTTON",
        text: "&Easy: One Suit",
        style: 1342177289,
        ex_style: 0,
        x: 52,
        y: 29,
        cx: 138,
        cy: 10,
    },
    RecompControlSpec {
        id: 1009,
        class_name: "BUTTON",
        text: "&Medium: Two Suits",
        style: 1342177289,
        ex_style: 0,
        x: 52,
        y: 45,
        cx: 138,
        cy: 10,
    },
    RecompControlSpec {
        id: 1010,
        class_name: "BUTTON",
        text: "&Difficult: Four Suits",
        style: 1342177289,
        ex_style: 0,
        x: 52,
        y: 61,
        cx: 138,
        cy: 10,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 1342242817,
        ex_style: 0,
        x: 40,
        y: 88,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 1342242816,
        ex_style: 0,
        x: 106,
        y: 88,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_DIFFICULTY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_DIFFICULTY,
    title: "Difficulty",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2160593088,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 197,
    cy: 109,
    controls: DLG_DIFFICULTY_CONTROLS,
};

pub const DLG_WIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Yes",
        style: 1342242817,
        ex_style: 0,
        x: 25,
        y: 48,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "&No",
        style: 1342242816,
        ex_style: 0,
        x: 91,
        y: 48,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Congratulations, you won!",
        style: 1342308352,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 152,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Do you want to start another game?",
        style: 1342308352,
        ex_style: 0,
        x: 7,
        y: 23,
        cx: 152,
        cy: 8,
    },
];

pub const DLG_WIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WIN,
    title: "Game Over",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2428502208,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 166,
    cy: 69,
    controls: DLG_WIN_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_ABOUT,
    &DLG_OPTIONS,
    &DLG_STATS,
    &DLG_DIFFICULTY,
    &DLG_WIN,
];

pub const MENU_GAME_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 40005,
        flags: 0,
        text: "&New Game\tF2",
        children: &[],
    },
    RecompMenuItem {
        id: 40006,
        flags: 1,
        text: "&Restart This Game",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 40010,
        flags: 1,
        text: "&Undo\tCtrl+Z",
        children: &[],
    },
    RecompMenuItem {
        id: 40007,
        flags: 1,
        text: "&Deal Next Row\tD",
        children: &[],
    },
    RecompMenuItem {
        id: 40013,
        flags: 1,
        text: "Show An Available &Move\tM",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 40017,
        flags: 0,
        text: "D&ifficulty...\tF3",
        children: &[],
    },
    RecompMenuItem {
        id: 40014,
        flags: 0,
        text: "S&tatistics...\tF4",
        children: &[],
    },
    RecompMenuItem {
        id: 40015,
        flags: 0,
        text: "O&ptions...\tF5",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 40011,
        flags: 1,
        text: "&Save This Game\tCtrl+S",
        children: &[],
    },
    RecompMenuItem {
        id: 40012,
        flags: 0,
        text: "&Open Last Saved Game\tCtrl+O",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 40004,
        flags: 128,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 40003,
        flags: 0,
        text: "&Contents\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 40002,
        flags: 128,
        text: "&About Spider...",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&Game",
        children: MENU_GAME_ITEMS,
    },
    RecompMenuItem {
        id: 40016,
        flags: 1,
        text: "&Deal!",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 144,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const ALL_MENUS: &[&[RecompMenuItem]] = &[MENU_MAIN];

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel {
        virt: 3,
        key: 68,
        cmd: 40007,
    },
    RecompAccel {
        virt: 3,
        key: 77,
        cmd: 40013,
    },
    RecompAccel {
        virt: 11,
        key: 78,
        cmd: 40005,
    },
    RecompAccel {
        virt: 11,
        key: 79,
        cmd: 40012,
    },
    RecompAccel {
        virt: 11,
        key: 83,
        cmd: 40011,
    },
    RecompAccel {
        virt: 3,
        key: 112,
        cmd: 40003,
    },
    RecompAccel {
        virt: 3,
        key: 113,
        cmd: 40005,
    },
    RecompAccel {
        virt: 3,
        key: 114,
        cmd: 40017,
    },
    RecompAccel {
        virt: 3,
        key: 115,
        cmd: 40014,
    },
    RecompAccel {
        virt: 19,
        key: 115,
        cmd: 40004,
    },
    RecompAccel {
        virt: 3,
        key: 116,
        cmd: 40015,
    },
    RecompAccel {
        virt: 139,
        key: 90,
        cmd: 40010,
    },
];

pub const STRINGS: &[(u32, &str)] = &[
    (1, "Spider"),
    (2, "Spider"),
    (3, "Are you sure you want to start a new game?"),
    (
        4,
        "Are you sure you want to restart this game from the beginning?",
    ),
    (
        5,
        "You are not allowed to deal a new row while there are any empty slots.",
    ),
    (9, "Software\\Microsoft\\Spider"),
    (10, "WndState"),
    (11, "WndX"),
    (12, "WndY"),
    (13, "WndWidth"),
    (14, "WndHeight"),
    (15, "\u{00A9} 1998-2000 Microsoft Corporation.  \nAll rights reserved."),
    (
        16,
        "A saved game already exists.  Are you sure you want to replace your previously saved game with your current game?",
    ),
    (
        17,
        "Are you sure you want to discard the game you are currently playing, and load your previously saved game?",
    ),
    (18, "Unable to save game."),
    (19, "Unable to load game."),
    (20, "spider.sav"),
    (21, "AnimDeal"),
    (22, "SaveOnExit"),
    (23, "LoadAtStart"),
    (24, "PromptSave"),
    (25, "PromptLoad"),
    (26, "HighScore"),
    (27, "Wins"),
    (28, "Losses"),
    (29, "StreakWins"),
    (30, "StreakLosses"),
    (31, "StreakCurrent"),
    (32, "FWinStreak"),
    (33, "\t\t%d"),
    (34, "Wins:\t\t%d"),
    (35, "Losses:\t\t%d"),
    (36, "Most Wins:\t%d"),
    (37, "Most Losses:\t%d"),
    (38, "Current:\t\t%d Wins"),
    (39, "Current:\t\t%d Losses"),
    (41, "Win Rate:\t%d %%"),
    (43, "spider.chm"),
    (44, "spider.hlp"),
    (45, "You Won!"),
    (48, "Arial"),
    (49, "NumSuits"),
    (50, "Do you want to save this game before closing it?"),
    (51, "Sound"),
    (52, "Are you sure you want to reset all game statistics?"),
    (53, "Score:"),
    (54, "Moves:"),
    (
        55,
        "This version of Spider Solitaire is not compatible with Windows 95, Windows 98, or Windows Me.",
    ),
    (56, "Spider Solitaire"),
    (57, "Begins the Spider Solitaire card game."),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|&&(sid, _)| sid == id).map(|&(_, s)| s)
}

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

/// Spider difficulty levels (`NumSuits` registry value: 1, 2, or 4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Difficulty {
    Easy = 1,
    Medium = 2,
    Difficult = 4,
}

impl Difficulty {
    pub const fn tab_index(self) -> usize {
        match self {
            Self::Easy => 0,
            Self::Medium => 1,
            Self::Difficult => 2,
        }
    }

    pub const fn num_suits(self) -> u32 {
        self as u32
    }

    pub const fn from_num_suits(n: u32) -> Self {
        match n {
            1 => Self::Easy,
            2 => Self::Medium,
            _ => Self::Difficult,
        }
    }
}

/// Single playing card in the 2-deck (104-card) `CDeck`.
/// Suits match `CDeck::Shuffle` (`0x100746E`): 0=Clubs, 1=Diamonds, 2=Hearts, 3=Spades.
/// Values are 0..=12 (Ace=0 .. King=12).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SpiderCard {
    pub suit: u8,
    pub val: u8,
    pub shown: bool,
}

/// Authentic options persisted under `Software\Microsoft\Spider` (`LoadPrefsFromRegistry` `0x1003C6E`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SpiderOptions {
    pub anim_deal: bool,
    pub save_on_exit: bool,
    pub load_at_start: bool,
    pub prompt_save: bool,
    pub prompt_load: bool,
    pub sound: bool,
}

impl Default for SpiderOptions {
    fn default() -> Self {
        // Exact defaults initialized in CSpdrApp::LoadPrefsFromRegistry (0x1003C6E).
        Self {
            anim_deal: true,
            save_on_exit: false,
            load_at_start: false,
            prompt_save: true,
            prompt_load: true,
            sound: true,
        }
    }
}

/// Per-difficulty 7-dword statistics block updated by `CSpdrApp::UpdateStats` (`0x10048C1`)
/// and displayed by `UpdateStatisticsDlgItems` (`0x10076C2`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DifficultyStats {
    pub high_score: i32,
    pub wins: i32,
    pub losses: i32,
    pub streak_wins: i32,
    pub streak_losses: i32,
    pub streak_current: i32,
    pub is_win_streak: bool,
}

impl DifficultyStats {
    /// Exact integer win-rate percentage formula from `UpdateStatisticsDlgItems` (`0x10076C2`).
    pub fn win_rate_percent(&self) -> u32 {
        if self.wins <= 0 {
            return 0;
        }
        let total = self.wins + self.losses;
        if total <= 0 {
            return 0;
        }
        ((self.wins as f64 / total as f64) * 100.0) as u32
    }
}

/// Undo stack entry recorded by `CSpdrApp::MoveCards` (`0x1004C2D`) and replayed by
/// `CSpdrApp::Undo` (`0x1004EF8`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UndoRecord {
    pub flipped_prev: bool,
    pub from_slot: usize,
    pub to_slot: usize,
    pub dest_start_idx: usize,
}

/// Hint move candidate rated by `CSpdrApp::BuildMoveList` (`0x1003A90`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AvailableMove {
    pub from_slot: usize,
    pub from_idx: usize,
    pub to_slot: usize,
}

/// In-memory saved game snapshot for `FSaveGame` (`0x1004FA6`) and `LoadGame` (`0x100454D`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SavedGameSnapshot {
    pub difficulty: Difficulty,
    pub seed: u32,
    pub deck: Vec<SpiderCard>,
    pub deck_pos: usize,
    pub slots: [Vec<SpiderCard>; 10],
    pub deals_done: u32,
    pub cards_on_table: i32,
    pub suits_removed: [u32; 4],
    pub moves: u32,
    pub score: i32,
}

/// Reassembled `CSpdrApp` state driving `RecompDialogTree` in exact `DLGTEMPLATE` HWND order.
#[derive(Clone, Debug)]
pub struct WinXpSpiderRecomp {
    pub root_hwnd: u32,
    pub title: String,
    pub difficulty: Difficulty,
    pub seed: u32,
    pub next_seed: u32,
    pub deck: Vec<SpiderCard>,
    pub deck_pos: usize,
    pub slots: [Vec<SpiderCard>; 10],
    pub deals_done: u32,
    pub cards_on_table: i32,
    pub suits_removed: [u32; 4],
    pub moves: u32,
    pub score: i32,
    pub game_over: bool,
    pub options: SpiderOptions,
    pub stats: [DifficultyStats; 3],
    pub stats_tab: usize,
    pub undo_stack: Vec<UndoRecord>,
    pub available_moves: Vec<AvailableMove>,
    pub next_hint_idx: usize,
    pub saved_game: Option<SavedGameSnapshot>,
    pub restart_enabled: bool,
    pub undo_enabled: bool,
    pub deal_enabled: bool,
    pub hint_enabled: bool,
    pub save_enabled: bool,
    pub open_enabled: bool,
    pub active_dialog: Option<RecompDialogTree>,
    pub minimized: bool,
    pub active_app: bool,
    pub win_anim_active: bool,
    pub x_gap: i32,
    pub last_help_topic: Option<&'static str>,
    pub last_message_box: Option<u32>,
    pub exit_requested: bool,
    next_dialog_hwnd: u32,
}

impl Default for WinXpSpiderRecomp {
    fn default() -> Self {
        Self::new(0x0010_0000)
    }
}

impl WinXpSpiderRecomp {
    /// Mirrors `CSpdrApp::CSpdrApp` (`0x10056D6`) and `_wWinMain@16` (`0x10070C0`) initialization.
    pub fn new(root_hwnd: u32) -> Self {
        Self {
            root_hwnd,
            title: load_string(2).unwrap_or("Spider").to_string(),
            difficulty: Difficulty::Easy,
            seed: 0,
            next_seed: 1,
            deck: Vec::with_capacity(104),
            deck_pos: 0,
            slots: std::array::from_fn(|_| Vec::new()),
            deals_done: 0,
            cards_on_table: 0,
            suits_removed: [0; 4],
            moves: 0,
            score: 0,
            game_over: true,
            options: SpiderOptions::default(),
            stats: [DifficultyStats::default(); 3],
            stats_tab: 0,
            undo_stack: Vec::new(),
            available_moves: Vec::new(),
            next_hint_idx: 0,
            saved_game: None,
            restart_enabled: false,
            undo_enabled: false,
            deal_enabled: false,
            hint_enabled: false,
            save_enabled: false,
            open_enabled: false,
            active_dialog: None,
            minimized: false,
            active_app: true,
            win_anim_active: false,
            x_gap: 0,
            last_help_topic: None,
            last_message_box: None,
            exit_requested: false,
            next_dialog_hwnd: root_hwnd + 0x1000,
        }
    }

    pub fn set_next_seed(&mut self, seed: u32) {
        self.next_seed = seed;
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    pub fn suits_removed_total(&self) -> u32 {
        self.suits_removed.iter().sum()
    }

    /// Reassembled `CDeck::Shuffle` (`0x100746E`) using MSVC `srand`/`rand` LCG for 2 decks (104 cards).
    fn shuffle_deck(&mut self, seed: u32) {
        const TOTAL_CARDS: usize = 104;
        let mut used = [false; TOTAL_CARDS];
        let mut cards = vec![
            SpiderCard {
                suit: 0,
                val: 0,
                shown: false,
            };
            TOTAL_CARDS
        ];
        let mut rng_state = seed;
        let mut msvc_rand = || -> usize {
            rng_state = rng_state.wrapping_mul(214013).wrapping_add(2531011);
            ((rng_state >> 16) & 0x7FFF) as usize
        };

        for _deck_idx in 0..2 {
            for suit_raw in 0u8..4 {
                for val in 0u8..13 {
                    let mut pos = msvc_rand() % TOTAL_CARDS;
                    while used[pos] {
                        pos = msvc_rand() % TOTAL_CARDS;
                    }
                    used[pos] = true;
                    let mut suit = suit_raw;
                    match self.difficulty {
                        Difficulty::Easy => {
                            suit = 3;
                        }
                        Difficulty::Medium => {
                            if suit == 0 {
                                suit = 3;
                            }
                            if suit == 1 {
                                suit = 2;
                            }
                        }
                        Difficulty::Difficult => {}
                    }
                    cards[pos] = SpiderCard {
                        suit,
                        val,
                        shown: false,
                    };
                }
            }
        }
        self.deck = cards;
        self.deck_pos = 0;
    }

    /// Reassembled `CSpdrApp::AddToScore` (`0x1003596`).
    pub fn add_to_score(&mut self, delta: i32) {
        let next = (self.score + delta).max(0);
        self.score = next;
        let tab = self.difficulty.tab_index();
        if next > self.stats[tab].high_score {
            self.stats[tab].high_score = next;
        }
    }

    /// Reassembled `CSpdrApp::UpdateStats` (`0x10048C1`).
    pub fn update_stats(&mut self, won: bool) {
        if !won {
            if self.moves == 0 && self.deals_done == 0 {
                return;
            }
            let incomplete = self.suits_removed.iter().any(|&n| n < 2);
            if !incomplete {
                return;
            }
        }
        let s = &mut self.stats[self.difficulty.tab_index()];
        if won {
            if s.is_win_streak {
                s.streak_current += 1;
            } else {
                s.is_win_streak = true;
                s.streak_current = 1;
            }
            if s.streak_current > s.streak_wins {
                s.streak_wins = s.streak_current;
            }
            s.wins += 1;
        } else {
            if s.is_win_streak {
                s.is_win_streak = false;
                s.streak_current = 1;
            } else {
                s.streak_current += 1;
            }
            if s.streak_current > s.streak_losses {
                s.streak_losses = s.streak_current;
            }
            s.losses += 1;
        }
    }

    /// Reassembled `CSpdrApp::ResetStats` (`0x1002D75`).
    pub fn reset_stats(&mut self) {
        self.stats = [DifficultyStats::default(); 3];
        if !self.game_over {
            self.stats[self.difficulty.tab_index()].high_score = self.score;
        }
    }

    fn clear_undo_list(&mut self) {
        self.undo_stack.clear();
        self.undo_enabled = false;
    }

    /// Reassembled `CSpdrApp::StartGame` (`0x1005AFB`).
    pub fn start_game(&mut self, seed: u32) {
        if !self.game_over {
            self.update_stats(false);
        }
        self.game_over = false;
        self.win_anim_active = false;
        self.seed = seed;
        self.shuffle_deck(seed);
        for slot in &mut self.slots {
            slot.clear();
        }
        self.deals_done = 0;
        self.available_moves.clear();
        self.next_hint_idx = 0;
        self.clear_undo_list();
        self.moves = 0;
        self.score = 0;
        self.add_to_score(500);
        self.suits_removed = [0; 4];

        // Deal 44 face-down cards (4 full rows of 10 + 4 extra into slots 0..4).
        for row in 0..5 {
            for col in 0..10 {
                if row != 4 || col <= 3 {
                    let mut card = self.deck[self.deck_pos];
                    self.deck_pos += 1;
                    card.shown = false;
                    self.slots[col].push(card);
                }
            }
        }
        // Deal 10 face-up cards (1 per slot) -> 54 cards on table.
        for col in 0..10 {
            let mut card = self.deck[self.deck_pos];
            self.deck_pos += 1;
            card.shown = true;
            self.slots[col].push(card);
        }

        self.cards_on_table = self.deck_pos as i32;
        self.restart_enabled = true;
        self.deal_enabled = true;
        self.hint_enabled = true;
        self.save_enabled = true;
    }

    /// Reassembled `CSpdrApp::NewGame` (`0x10064B9`).
    pub fn new_game(&mut self) {
        let seed = self.next_seed;
        self.next_seed = self.next_seed.wrapping_add(1);
        self.start_game(seed);
    }

    fn empty_slot_exists(&self) -> bool {
        self.slots.iter().any(|s| s.is_empty())
    }

    /// Reassembled `CSpdrApp::FWholeSuitTogether` (`0x1003038`).
    pub fn whole_suit_together(&self, slot_idx: usize) -> bool {
        let slot = &self.slots[slot_idx];
        if slot.len() < 13 {
            return false;
        }
        let start = slot.len() - 13;
        let suit = slot[start].suit;
        for offset in 0..13 {
            let c = slot[start + offset];
            if !c.shown || c.suit != suit || c.val != (12 - offset as u8) {
                return false;
            }
        }
        true
    }

    /// Reassembled `CSpdrApp::RemoveSuit` (`0x10064D5`).
    pub fn remove_suit(&mut self, slot_idx: usize) -> bool {
        if !self.whole_suit_together(slot_idx) {
            return false;
        }
        let suit = self.slots[slot_idx].last().map(|c| c.suit as usize).unwrap_or(0);
        let new_len = self.slots[slot_idx].len() - 13;
        self.slots[slot_idx].truncate(new_len);
        if suit < 4 {
            self.suits_removed[suit] += 1;
        }
        self.cards_on_table -= 13;
        self.clear_undo_list();
        self.add_to_score(100);
        if let Some(top) = self.slots[slot_idx].last_mut() {
            if !top.shown {
                top.shown = true;
            }
        }
        if self.cards_on_table <= 0 {
            self.win_game();
        }
        true
    }

    /// Reassembled `CSpdrApp::WinGame` (`0x10061F0`).
    pub fn win_game(&mut self) {
        self.game_over = true;
        self.hint_enabled = false;
        self.save_enabled = false;
        self.update_stats(true);
        self.win_anim_active = true;
        let _ = self.open_dialog(IDD_WIN);
    }

    /// Reassembled `CSpdrApp::DealNewRow` (`0x10069B2`).
    pub fn deal_new_row(&mut self) -> bool {
        if self.deals_done >= 5 || self.deck_pos + 10 > self.deck.len() {
            return false;
        }
        if self.empty_slot_exists() {
            self.last_message_box = Some(5);
            return false;
        }
        for col in 0..10 {
            let mut card = self.deck[self.deck_pos];
            self.deck_pos += 1;
            card.shown = true;
            self.slots[col].push(card);
        }
        self.deals_done += 1;
        self.cards_on_table += 10;
        self.available_moves.clear();
        self.next_hint_idx = 0;
        self.clear_undo_list();
        if self.deals_done == 5 {
            self.deal_enabled = false;
        }
        for col in 0..10 {
            if self.whole_suit_together(col) {
                self.remove_suit(col);
            }
        }
        true
    }

    /// Reassembled `CSpdrApp::FValidSourceCard` (`0x100396E`).
    pub fn is_valid_source(&self, slot_idx: usize, card_idx: usize) -> bool {
        if slot_idx >= 10 || card_idx >= self.slots[slot_idx].len() {
            return false;
        }
        let slot = &self.slots[slot_idx];
        if !slot[card_idx].shown {
            return false;
        }
        for i in card_idx..slot.len() - 1 {
            if slot[i].suit != slot[i + 1].suit || slot[i].val != slot[i + 1].val + 1 {
                return false;
            }
        }
        true
    }

    /// Reassembled `CSpdrApp::FValidMove` (`0x1003A06`).
    pub fn is_valid_move(&self, from_slot: usize, card_idx: usize, to_slot: usize) -> bool {
        if from_slot >= 10 || to_slot >= 10 || from_slot == to_slot {
            return false;
        }
        if !self.is_valid_source(from_slot, card_idx) {
            return false;
        }
        if self.slots[to_slot].is_empty() {
            return true;
        }
        let moving = self.slots[from_slot][card_idx];
        let dest_top = *self.slots[to_slot].last().unwrap();
        dest_top.shown && dest_top.val == moving.val + 1
    }

    /// Reassembled `CSpdrApp::MoveCards` (`0x1004C2D`) with undo recording and suit removal check.
    pub fn move_cards(&mut self, from_slot: usize, card_idx: usize, to_slot: usize) -> bool {
        if !self.is_valid_move(from_slot, card_idx, to_slot) {
            return false;
        }
        let dest_start_idx = self.slots[to_slot].len();
        let moved: Vec<SpiderCard> = self.slots[from_slot].drain(card_idx..).collect();
        self.slots[to_slot].extend(moved);

        let mut flipped_prev = false;
        if let Some(prev) = self.slots[from_slot].last_mut() {
            if !prev.shown {
                prev.shown = true;
                flipped_prev = true;
            }
        }

        self.undo_stack.push(UndoRecord {
            flipped_prev,
            from_slot,
            to_slot,
            dest_start_idx,
        });
        self.undo_enabled = true;
        self.moves += 1;
        self.available_moves.clear();
        self.next_hint_idx = 0;
        self.add_to_score(-1);

        if self.whole_suit_together(to_slot) {
            self.remove_suit(to_slot);
        }
        true
    }

    /// Reassembled `CSpdrApp::Undo` (`0x1004EF8`).
    pub fn undo(&mut self) -> bool {
        let Some(rec) = self.undo_stack.pop() else {
            self.undo_enabled = false;
            return false;
        };
        if rec.flipped_prev {
            if let Some(prev) = self.slots[rec.from_slot].last_mut() {
                prev.shown = false;
            }
        }
        let moved: Vec<SpiderCard> = self.slots[rec.to_slot].drain(rec.dest_start_idx..).collect();
        self.slots[rec.from_slot].extend(moved);
        self.moves += 1;
        self.available_moves.clear();
        self.next_hint_idx = 0;
        self.add_to_score(-1);
        if self.undo_stack.is_empty() {
            self.clear_undo_list();
        }
        true
    }

    /// Reassembled `CSpdrApp::BuildMoveList` (`0x1003A90`) + `ShowNextAvailableMove` (`0x1004DFB`).
    pub fn show_next_available_move(&mut self) -> Option<AvailableMove> {
        if self.available_moves.is_empty() {
            for from_slot in 0..10 {
                let len = self.slots[from_slot].len();
                for card_idx in 0..len {
                    if !self.is_valid_source(from_slot, card_idx) {
                        continue;
                    }
                    for to_slot in 0..10 {
                        if self.is_valid_move(from_slot, card_idx, to_slot) {
                            self.available_moves.push(AvailableMove {
                                from_slot,
                                from_idx: card_idx,
                                to_slot,
                            });
                        }
                    }
                }
            }
            self.next_hint_idx = 0;
        }
        if self.available_moves.is_empty() {
            return None;
        }
        let mv = self.available_moves[self.next_hint_idx % self.available_moves.len()];
        self.next_hint_idx = (self.next_hint_idx + 1) % self.available_moves.len();
        Some(mv)
    }

    /// Reassembled `CSpdrApp::FSaveGame` (`0x1004FA6`).
    pub fn save_game(&mut self) -> bool {
        if self.game_over {
            return false;
        }
        self.saved_game = Some(SavedGameSnapshot {
            difficulty: self.difficulty,
            seed: self.seed,
            deck: self.deck.clone(),
            deck_pos: self.deck_pos,
            slots: self.slots.clone(),
            deals_done: self.deals_done,
            cards_on_table: self.cards_on_table,
            suits_removed: self.suits_removed,
            moves: self.moves,
            score: self.score,
        });
        self.open_enabled = true;
        true
    }

    /// Reassembled `CSpdrApp::LoadGame` (`0x100454D`).
    pub fn load_game(&mut self) -> bool {
        let Some(snap) = self.saved_game.clone() else {
            self.last_message_box = Some(19);
            return false;
        };
        self.difficulty = snap.difficulty;
        self.seed = snap.seed;
        self.deck = snap.deck;
        self.deck_pos = snap.deck_pos;
        self.slots = snap.slots;
        self.deals_done = snap.deals_done;
        self.cards_on_table = snap.cards_on_table;
        self.suits_removed = snap.suits_removed;
        self.moves = snap.moves;
        self.score = snap.score;
        self.game_over = false;
        self.win_anim_active = false;
        self.clear_undo_list();
        self.available_moves.clear();
        self.next_hint_idx = 0;
        self.restart_enabled = true;
        self.deal_enabled = self.deals_done < 5;
        self.hint_enabled = true;
        self.save_enabled = true;
        true
    }

    /// Instantiates a modal `RT_DIALOG` in exact `DLGTEMPLATE` HWND order and runs its
    /// authentic `WM_INITDIALOG` handler.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x100);
        let mut tree =
            RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);

        match res_id {
            IDD_ABOUT => {
                // AboutDlgProc (0x1007565) WM_INITDIALOG returns 1.
            }
            IDD_OPTIONS => {
                // OptionsDlgProc (0x10078D9) WM_INITDIALOG checks 1001..=1006.
                set_checked(&mut tree, IDC_OPT_ANIM_DEAL, self.options.anim_deal);
                set_checked(&mut tree, IDC_OPT_SAVE_ON_EXIT, self.options.save_on_exit);
                set_checked(&mut tree, IDC_OPT_LOAD_AT_START, self.options.load_at_start);
                set_checked(&mut tree, IDC_OPT_PROMPT_SAVE, self.options.prompt_save);
                set_checked(&mut tree, IDC_OPT_PROMPT_LOAD, self.options.prompt_load);
                set_checked(&mut tree, IDC_OPT_SOUND, self.options.sound);
            }
            IDD_STATS => {
                // StatisticsDlgProc (0x1007BE2) selects tab matching current NumSuits.
                self.stats_tab = self.difficulty.tab_index();
                populate_statistics_items(&mut tree, &self.stats[self.stats_tab]);
            }
            IDD_DIFFICULTY => {
                // DifficultyDlgProc (0x1007B06) CheckRadioButton(1008..=1010).
                let checked_id = match self.difficulty {
                    Difficulty::Easy => IDC_DIFF_EASY,
                    Difficulty::Medium => IDC_DIFF_MEDIUM,
                    Difficulty::Difficult => IDC_DIFF_DIFFICULT,
                };
                set_radio_group(
                    &mut tree,
                    &[IDC_DIFF_EASY, IDC_DIFF_MEDIUM, IDC_DIFF_DIFFICULT],
                    checked_id,
                );
            }
            IDD_WIN => {
                // CSpdrApp::WinDlgProc (0x1002F77) WM_INITDIALOG positions window and sets timer 1.
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Handles `TCN_SELCHANGE` (`-551`) in `StatisticsDlgProc` (`0x1007BE2`).
    pub fn select_stats_tab(&mut self, tab_idx: usize) -> bool {
        if tab_idx >= 3 {
            return false;
        }
        let Some(tree) = self.active_dialog.as_mut() else {
            return false;
        };
        if tree.dialog_res_id != IDD_STATS {
            return false;
        }
        self.stats_tab = tab_idx;
        populate_statistics_items(tree, &self.stats[tab_idx]);
        true
    }

    /// Dispatches `WM_COMMAND` to the currently open modal dialog's `DlgProc`.
    /// Returns `Some(end_dialog_result)` when `EndDialog` closes the dialog.
    pub fn dialog_command(&mut self, control_id: u32) -> Option<i32> {
        let res_id = self.active_dialog.as_ref()?.dialog_res_id;
        match res_id {
            IDD_ABOUT => match control_id {
                IDOK => {
                    self.active_dialog = None;
                    Some(1)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(2)
                }
                _ => None,
            },
            IDD_OPTIONS => match control_id {
                IDC_OPT_ANIM_DEAL
                | IDC_OPT_SAVE_ON_EXIT
                | IDC_OPT_LOAD_AT_START
                | IDC_OPT_PROMPT_SAVE
                | IDC_OPT_PROMPT_LOAD
                | IDC_OPT_SOUND => {
                    if let Some(tree) = self.active_dialog.as_mut() {
                        toggle_checked(tree, control_id);
                    }
                    None
                }
                IDOK => {
                    if let Some(tree) = self.active_dialog.take() {
                        self.options.anim_deal = is_checked(&tree, IDC_OPT_ANIM_DEAL);
                        self.options.save_on_exit = is_checked(&tree, IDC_OPT_SAVE_ON_EXIT);
                        self.options.load_at_start = is_checked(&tree, IDC_OPT_LOAD_AT_START);
                        self.options.prompt_save = is_checked(&tree, IDC_OPT_PROMPT_SAVE);
                        self.options.prompt_load = is_checked(&tree, IDC_OPT_PROMPT_LOAD);
                        self.options.sound = is_checked(&tree, IDC_OPT_SOUND);
                    }
                    Some(1)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(2)
                }
                _ => None,
            },
            IDD_STATS => match control_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    Some(1)
                }
                IDC_STATS_RESET => {
                    self.reset_stats();
                    if let Some(tree) = self.active_dialog.as_mut() {
                        populate_statistics_items(tree, &self.stats[self.stats_tab]);
                    }
                    None
                }
                _ => None,
            },
            IDD_DIFFICULTY => match control_id {
                IDC_DIFF_EASY | IDC_DIFF_MEDIUM | IDC_DIFF_DIFFICULT => {
                    if let Some(tree) = self.active_dialog.as_mut() {
                        set_radio_group(
                            tree,
                            &[IDC_DIFF_EASY, IDC_DIFF_MEDIUM, IDC_DIFF_DIFFICULT],
                            control_id,
                        );
                    }
                    None
                }
                IDOK => {
                    if let Some(tree) = self.active_dialog.take() {
                        if is_checked(&tree, IDC_DIFF_EASY) {
                            self.difficulty = Difficulty::Easy;
                        } else if is_checked(&tree, IDC_DIFF_MEDIUM) {
                            self.difficulty = Difficulty::Medium;
                        } else {
                            self.difficulty = Difficulty::Difficult;
                        }
                    }
                    // ShowDifficultyDlg (0x10066C9) starts a new game when DialogBoxParamW != 2.
                    self.new_game();
                    Some(1)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(2)
                }
                _ => None,
            },
            IDD_WIN => match control_id {
                IDOK => {
                    self.active_dialog = None;
                    // WinGame (0x10061F0) posts IDM_NEWGAME when WinDlgProc returns 1.
                    self.new_game();
                    Some(1)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(2)
                }
                _ => None,
            },
            _ => None,
        }
    }

    /// Reassembled `CSpdrApp::HandleCommand` (`0x1006BC3`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        if self.win_anim_active {
            self.win_anim_active = false;
        }
        match cmd_id {
            IDM_ABOUT => {
                let _ = self.open_dialog(IDD_ABOUT);
                true
            }
            IDM_HELP_CONTENTS => {
                self.last_help_topic = load_string(43);
                true
            }
            IDM_EXIT => {
                self.handle_event(WM_CLOSE, 0, 0);
                true
            }
            IDM_NEWGAME => {
                self.new_game();
                true
            }
            IDM_RESTART => {
                if self.moves > 0 || self.deals_done > 0 {
                    let seed = self.seed;
                    self.start_game(seed);
                }
                true
            }
            IDM_DEAL | IDM_DEAL_TOP => {
                let _ = self.deal_new_row();
                true
            }
            IDM_UNDO => {
                let _ = self.undo();
                true
            }
            IDM_SAVE => {
                let _ = self.save_game();
                true
            }
            IDM_OPEN => {
                let _ = self.load_game();
                true
            }
            IDM_HINT => {
                let _ = self.show_next_available_move();
                true
            }
            IDM_STATS => {
                let _ = self.open_dialog(IDD_STATS);
                true
            }
            IDM_OPTIONS => {
                let _ = self.open_dialog(IDD_OPTIONS);
                true
            }
            IDM_DIFFICULTY => {
                let _ = self.open_dialog(IDD_DIFFICULTY);
                true
            }
            _ => false,
        }
    }

    /// Reassembled `CSpdrApp::HandleEvent` (`0x1006DB6`).
    pub fn handle_event(&mut self, msg: u32, wparam: u32, lparam: u32) -> i32 {
        match msg {
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let gap = (width - 710) / 11;
                self.x_gap = gap.max(0);
                0
            }
            WM_CLOSE => {
                if !self.game_over {
                    if self.options.save_on_exit {
                        let _ = self.save_game();
                    } else {
                        self.update_stats(false);
                    }
                }
                self.exit_requested = true;
                0
            }
            WM_ACTIVATEAPP => {
                self.active_app = wparam != 0;
                if self.minimized && wparam != 0 {
                    self.minimized = false;
                }
                0
            }
            WM_KEYDOWN => {
                if wparam == VK_ESCAPE {
                    self.minimized = true;
                    return 0;
                }
                if wparam == 0x0071 {
                    let _ = self.wm_command(IDM_NEWGAME);
                    return 0;
                }
                0
            }
            WM_COMMAND => {
                let _ = self.wm_command(wparam & 0xFFFF);
                0
            }
            WM_DESTROY => {
                self.win_anim_active = false;
                self.exit_requested = true;
                0
            }
            _ => 0,
        }
    }

    /// Handles `WM_KEYDOWN` shortcuts (`F2` new game, `D` deal row, `M` hint, `Esc` minimize).
    pub fn wm_keydown(&mut self, vk: u16) -> bool {
        match vk {
            0x0071 => self.wm_command(IDM_NEWGAME),
            0x0044 => self.wm_command(IDM_DEAL),
            0x004D => self.wm_command(IDM_HINT),
            0x001B => {
                self.minimized = true;
                true
            }
            _ => false,
        }
    }

    /// Translates a Win32 accelerator key using `ACCEL_MAIN` (`RT_ACCELERATOR` `102`).
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Renders either the active modal dialog or the green felt Spider Solitaire board.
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
        let felt = [0x00, 0x80, 0x00, 0xFF];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&felt);
        }

        let card_w = ((w as i32 - 38) / 10).clamp(36, 71);
        let card_h = ((card_w * 96) / 71).clamp(50, 96);
        let col_gap = ((w as i32 - 16 - 10 * card_w) / 9).max(2);

        // 10 tableau slots.
        for (slot_idx, slot) in self.slots.iter().enumerate() {
            let x = 8 + (slot_idx as i32) * (card_w + col_gap);
            if slot.is_empty() {
                sp_stroke_rect(&mut buf, w, h, x, 10, card_w, card_h, [0x00, 0x58, 0x00, 0xFF]);
            } else {
                let mut y = 10;
                for card in slot {
                    if card.shown {
                        sp_draw_card_face(&mut buf, w, h, x, y, card_w, card_h, *card);
                        y += 18;
                    } else {
                        sp_draw_card_back(&mut buf, w, h, x, y, card_w, card_h);
                        y += 8;
                    }
                }
            }
        }

        // Bottom strip: completed suit stacks (left), score box (center), stock deals (right).
        let bottom_y = (h as i32 - card_h - 10).max(120);
        let removed = self.suits_removed_total().min(8);
        for i in 0..removed {
            let x = 10 + (i as i32) * 14;
            sp_draw_card_face(
                &mut buf,
                w,
                h,
                x,
                bottom_y,
                card_w,
                card_h,
                SpiderCard {
                    suit: 3,
                    val: 12,
                    shown: true,
                },
            );
        }

        let score_w = 180;
        let score_h = 54;
        let score_x = (w as i32 - score_w) / 2;
        let score_y = (h as i32 - score_h - 12).max(10);
        sp_fill_rect(&mut buf, w, h, score_x, score_y, score_w, score_h, [0x00, 0x58, 0x00, 0xFF]);
        sp_stroke_rect(&mut buf, w, h, score_x, score_y, score_w, score_h, [0x00, 0x38, 0x00, 0xFF]);
        let score_line = format!("Score: {}", self.score);
        let moves_line = format!("Moves: {}", self.moves);
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            score_x + 14,
            score_y + 10,
            &score_line,
            [0xFF, 0xFF, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::bold(11.0),
            score_x + score_w - 6,
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            score_x + 14,
            score_y + 30,
            &moves_line,
            [0xFF, 0xFF, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::regular(11.0),
            score_x + score_w - 6,
        );

        let deals_left = 5u32.saturating_sub(self.deals_done);
        for i in 0..deals_left {
            let x = w as i32 - card_w - 10 - (i as i32) * 10;
            sp_draw_card_back(&mut buf, w, h, x, bottom_y, card_w, card_h);
        }

        buf
    }
}

fn sp_fill_rect(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 4]) {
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

fn sp_stroke_rect(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 4]) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    sp_fill_rect(buf, w, h, x, y, rw, 1, c);
    sp_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, c);
    sp_fill_rect(buf, w, h, x, y, 1, rh, c);
    sp_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, c);
}

fn sp_draw_card_back(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32) {
    sp_fill_rect(buf, w, h, x + 1, y + 1, rw - 2, rh - 2, [0xFF, 0xFF, 0xFF, 0xFF]);
    sp_stroke_rect(buf, w, h, x, y, rw, rh, [0x00, 0x00, 0x00, 0xFF]);
    sp_fill_rect(buf, w, h, x + 3, y + 3, (rw - 6).max(0), (rh - 6).max(0), [0x14, 0x3C, 0x9C, 0xFF]);
}

fn sp_draw_card_face(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, card: SpiderCard) {
    const RANKS: [&str; 13] = [
        "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K",
    ];
    const SUITS: [&str; 4] = ["C", "D", "H", "S"];
    sp_fill_rect(buf, w, h, x + 1, y + 1, rw - 2, rh - 2, [0xFF, 0xFF, 0xFF, 0xFF]);
    sp_stroke_rect(buf, w, h, x, y, rw, rh, [0x00, 0x00, 0x00, 0xFF]);
    let ink = if matches!(card.suit, 1 | 2) {
        [0xCC, 0x00, 0x00, 0xFF]
    } else {
        [0x10, 0x10, 0x10, 0xFF]
    };
    let r = RANKS.get(card.val as usize).copied().unwrap_or("?");
    let s = SUITS.get(card.suit as usize).copied().unwrap_or("?");
    let label = format!("{r}{s}");
    crate::ported::text_render::draw_text_rgba32(
        buf,
        w,
        x + 4,
        y + 3,
        &label,
        ink,
        crate::ported::text_render::TextStyle::bold(11.0),
        x + rw - 2,
    );
}

/// Reassembled `UpdateStatisticsDlgItems` (`0x10076C2`).
fn populate_statistics_items(tree: &mut RecompDialogTree, s: &DifficultyStats) {
    tree.set_dlg_item_text(IDC_STATS_HIGHSCORE, format!("\t\t{}", s.high_score));
    tree.set_dlg_item_text(IDC_STATS_WINS, format!("Wins:\t\t{}", s.wins));
    tree.set_dlg_item_text(IDC_STATS_LOSSES, format!("Losses:\t\t{}", s.losses));
    tree.set_dlg_item_text(
        IDC_STATS_WINRATE,
        format!("Win Rate:\t{} %", s.win_rate_percent()),
    );
    tree.set_dlg_item_text(IDC_STATS_MOST_WINS, format!("Most Wins:\t{}", s.streak_wins));
    tree.set_dlg_item_text(
        IDC_STATS_MOST_LOSSES,
        format!("Most Losses:\t{}", s.streak_losses),
    );
    let current = if s.is_win_streak {
        format!("Current:\t\t{} Wins", s.streak_current)
    } else {
        format!("Current:\t\t{} Losses", s.streak_current)
    };
    tree.set_dlg_item_text(IDC_STATS_CURRENT, current);
}

fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(ctrl) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        ctrl.checked = checked;
    }
}

fn toggle_checked(tree: &mut RecompDialogTree, control_id: u32) {
    if let Some(ctrl) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        ctrl.checked = !ctrl.checked;
    }
}

fn is_checked(tree: &RecompDialogTree, control_id: u32) -> bool {
    tree.children
        .iter()
        .find(|c| c.control_id == control_id)
        .map(|c| c.checked)
        .unwrap_or(false)
}

fn set_radio_group(tree: &mut RecompDialogTree, group_ids: &[u32], selected_id: u32) {
    for &id in group_ids {
        set_checked(tree, id, id == selected_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_spider_exe() {
        assert_eq!(ALL_DIALOGS.len(), 5);
        assert_eq!(DLG_ABOUT.controls.len(), 1);
        assert_eq!(DLG_OPTIONS.controls.len(), 8);
        assert_eq!(DLG_STATS.controls.len(), 16);
        assert_eq!(DLG_DIFFICULTY.controls.len(), 13);
        assert_eq!(DLG_WIN.controls.len(), 4);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 42);

        assert_eq!(ALL_MENUS.len(), 1);
        assert_eq!(MENU_MAIN.len(), 3);
        assert_eq!(MENU_MAIN[0].text, "&Game");
        assert_eq!(MENU_MAIN[0].children.len(), 15);
        assert_eq!(MENU_MAIN[1].id, IDM_DEAL_TOP);
        assert_eq!(MENU_MAIN[1].text, "&Deal!");
        assert_eq!(MENU_MAIN[2].text, "&Help");
        assert_eq!(MENU_MAIN[2].children.len(), 3);

        assert_eq!(ACCEL_MAIN.len(), 12);
        assert_eq!(STRINGS.len(), 50);
        assert_eq!(load_string(1), Some("Spider"));
        assert_eq!(load_string(9), Some("Software\\Microsoft\\Spider"));
        assert_eq!(load_string(43), Some("spider.chm"));
        assert_eq!(load_string(56), Some("Spider Solitaire"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut app = WinXpSpiderRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = app.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.title, spec.title);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn wm_command_new_deal_save_open_options_difficulty_stats_and_accels() {
        let mut app = WinXpSpiderRecomp::default();
        app.set_next_seed(42);

        // F2 -> IDM_NEWGAME deals 54 cards (4 slots of 6, 6 slots of 5), score 500.
        assert_eq!(app.translate_accelerator(3, 113), Some(IDM_NEWGAME as u16));
        assert!(app.wm_command(IDM_NEWGAME));
        assert_eq!(app.seed, 42);
        assert_eq!(app.score, 500);
        assert_eq!(app.cards_on_table, 54);
        assert_eq!(app.slots[0].len(), 6);
        assert_eq!(app.slots[3].len(), 6);
        assert_eq!(app.slots[4].len(), 5);
        assert_eq!(app.slots[9].len(), 5);
        assert!(app.deal_enabled);
        assert!(app.restart_enabled);

        // D -> IDM_DEAL deals 10 more cards (64 total), deals_done = 1.
        assert_eq!(app.translate_accelerator(3, 68), Some(IDM_DEAL as u16));
        assert!(app.wm_command(IDM_DEAL));
        assert_eq!(app.deals_done, 1);
        assert_eq!(app.cards_on_table, 64);

        // Ctrl+S -> IDM_SAVE, then Deal again, then Ctrl+O -> IDM_OPEN restores snapshot.
        assert_eq!(app.translate_accelerator(11, 83), Some(IDM_SAVE as u16));
        assert!(app.wm_command(IDM_SAVE));
        assert!(app.open_enabled);
        assert!(app.wm_command(IDM_DEAL_TOP));
        assert_eq!(app.deals_done, 2);
        assert_eq!(app.translate_accelerator(11, 79), Some(IDM_OPEN as u16));
        assert!(app.wm_command(IDM_OPEN));
        assert_eq!(app.deals_done, 1);
        assert_eq!(app.cards_on_table, 64);

        // F5 -> IDM_OPTIONS (117): toggle SaveOnExit (1002) and Sound (1006), save with OK.
        assert_eq!(app.translate_accelerator(3, 116), Some(IDM_OPTIONS as u16));
        assert!(app.wm_command(IDM_OPTIONS));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_OPTIONS);
        assert_eq!(app.dialog_command(IDC_OPT_SAVE_ON_EXIT), None);
        assert_eq!(app.dialog_command(IDC_OPT_SOUND), None);
        assert_eq!(app.dialog_command(IDOK), Some(1));
        assert!(app.options.save_on_exit);
        assert!(!app.options.sound);
        assert!(app.options.anim_deal);

        // F3 -> IDM_DIFFICULTY (119): choose Difficult (1010), OK commits NumSuits=4 before
        // ShowDifficultyDlg calls NewGame -> StartGame -> UpdateStats(0).
        assert_eq!(
            app.translate_accelerator(3, 114),
            Some(IDM_DIFFICULTY as u16)
        );
        assert!(app.wm_command(IDM_DIFFICULTY));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_DIFFICULTY);
        assert_eq!(app.dialog_command(IDC_DIFF_DIFFICULT), None);
        assert_eq!(app.dialog_command(IDOK), Some(1));
        assert_eq!(app.difficulty, Difficulty::Difficult);
        assert_eq!(app.stats[Difficulty::Difficult.tab_index()].losses, 1);

        // F4 -> IDM_STATS (118): opens on Difficult tab (2), inspect formatted strings, then Reset.
        assert_eq!(app.translate_accelerator(3, 115), Some(IDM_STATS as u16));
        assert!(app.wm_command(IDM_STATS));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_STATS);
        assert_eq!(app.stats_tab, Difficulty::Difficult.tab_index());
        let dlg = app.active_dialog().unwrap();
        assert_eq!(dlg.get_dlg_item_text(IDC_STATS_LOSSES), Some("Losses:\t\t1"));
        assert_eq!(
            dlg.get_dlg_item_text(IDC_STATS_CURRENT),
            Some("Current:\t\t1 Losses")
        );
        assert!(app.select_stats_tab(0));
        assert_eq!(
            app.active_dialog()
                .unwrap()
                .get_dlg_item_text(IDC_STATS_LOSSES),
            Some("Losses:\t\t0")
        );
        assert_eq!(app.dialog_command(IDC_STATS_RESET), None);
        assert_eq!(app.stats[Difficulty::Difficult.tab_index()].losses, 0);
        assert_eq!(app.dialog_command(IDOK), Some(1));

        // F1 -> Help Contents, About (107), Alt+F4 -> Exit.
        assert_eq!(
            app.translate_accelerator(3, 112),
            Some(IDM_HELP_CONTENTS as u16)
        );
        assert!(app.wm_command(IDM_HELP_CONTENTS));
        assert_eq!(app.last_help_topic, Some("spider.chm"));
        assert!(app.wm_command(IDM_ABOUT));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_ABOUT);
        assert_eq!(app.dialog_command(IDOK), Some(1));
        assert_eq!(app.translate_accelerator(19, 115), Some(IDM_EXIT as u16));
        assert!(app.wm_command(IDM_EXIT));
        assert!(app.exit_requested);
    }

    #[test]
    fn move_undo_remove_suit_and_win_dialog_flow() {
        let mut app = WinXpSpiderRecomp::default();
        app.start_game(1);

        // Construct a clean deterministic board with a valid move and a K..A run.
        for s in &mut app.slots {
            s.clear();
        }
        app.slots[0].push(SpiderCard {
            suit: 3,
            val: 5,
            shown: false,
        });
        app.slots[0].push(SpiderCard {
            suit: 3,
            val: 0,
            shown: true,
        });
        for v in (1u8..=12).rev() {
            app.slots[1].push(SpiderCard {
                suit: 3,
                val: v,
                shown: true,
            });
        }
        app.cards_on_table = 14;
        app.score = 500;

        // Move Ace onto 2 in slot 1 -> completes K..A run -> RemoveSuit (+100, -1 for move = 599).
        assert!(app.move_cards(0, 1, 1));
        assert_eq!(app.suits_removed_total(), 1);
        assert_eq!(app.score, 599);
        assert_eq!(app.cards_on_table, 1);
        assert!(app.slots[0][0].shown);
        assert!(!app.undo_enabled);

        // Move single card to empty slot 2, then Undo via Ctrl+Z -> IDM_UNDO.
        assert!(app.move_cards(0, 0, 2));
        assert!(app.undo_enabled);
        assert_eq!(app.translate_accelerator(11, 90), Some(IDM_UNDO as u16));
        assert!(app.wm_command(IDM_UNDO));
        assert_eq!(app.slots[0].len(), 1);
        assert!(app.slots[2].is_empty());

        // Trigger WinGame -> opens IDD_WIN (130), Yes (IDOK) starts a fresh game.
        app.win_game();
        assert!(app.game_over);
        assert_eq!(app.stats[0].wins, 1);
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_WIN);
        assert_eq!(app.dialog_command(IDOK), Some(1));
        assert!(!app.game_over);
        assert_eq!(app.cards_on_table, 54);
    }

    #[test]
    fn host_truetype_text_routing_f2_reset_and_frame_diffs() {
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

        let mut app = WinXpSpiderRecomp::default();
        app.set_next_seed(11);
        app.new_game();
        let frame_initial = app.render_rgba32(640, 480);

        DRAW_CALLS.store(0, Ordering::SeqCst);
        {
            let _guard = crate::ported::text_render::install_host_text_renderer(
                mock_draw,
                mock_measure,
            );
            let _ = app.render_rgba32(640, 480);
        }
        assert!(
            DRAW_CALLS.load(Ordering::SeqCst) > 0,
            "Spider Solitaire must route text through host TrueType renderer"
        );

        // Dealing a new row updates table and produces a distinct RGBA32 frame.
        assert!(app.deal_new_row());
        assert_eq!(app.deals_done, 1);
        let frame_after_deal = app.render_rgba32(640, 480);
        assert_ne!(frame_initial, frame_after_deal);

        // F2 resets score, moves, and deals_done, and updates the frame.
        app.score = 480;
        app.moves = 20;
        assert!(app.wm_keydown(0x0071));
        assert_eq!(app.score, 500);
        assert_eq!(app.moves, 0);
        assert_eq!(app.deals_done, 0);
        let frame_after_f2 = app.render_rgba32(640, 480);
        assert_ne!(frame_after_deal, frame_after_f2);
    }
}
