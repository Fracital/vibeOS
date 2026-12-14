//! Reassembled Windows 2000/XP Solitaire (`sol.exe`, 56832 bytes, x86, entry 0x5F85).
//!
//! All 4 `RT_DIALOG` templates (`101`, `102`, `103`, `999`), the `RT_MENU` tree (res ID 1),
//! the `RT_ACCELERATOR` table (`HIDDENACCEL`), and all 34 `RT_STRING` entries are embedded
//! verbatim from the authentic Windows PE `.rsrc` section.
//!
//! Window and dialog message handling is reassembled from IDA Pro decompilation of
//! `sol.exe`:
//! - `WinMain` (`0x1001E9E`) and `FInitInstance` (`0x1001B2C`)
//! - `SolWndProc` (`0x10016BD`)
//! - `OptionsDlgProc` (`0x100575F`) and `DoOptions` (`0x1005A1F`)
//! - `BackDlgProc` (`0x1005AB4`) and `DoBack` (`0x1005C5D`)
//! - `Deal` (`0x1001468`), `SetCardBack` (`0x1001444`), `DoHelp` (`0x100149D`)
//! - `ReadOptions` (`0x1001504`) and `WriteOptions` (`0x1001624`)

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "sol.exe";
pub const PE_IMAGE_BYTES: usize = 56_832;
pub const PE_ENTRY_RVA: u32 = 0x5F85;

// Authentic sol.exe WM_COMMAND identifiers (Menu 1 and HIDDENACCEL).
pub const IDM_DEAL: u32 = 1000;
pub const IDM_UNDO: u32 = 1001;
pub const IDM_DECK: u32 = 1002;
pub const IDM_OPTIONS: u32 = 1003;
pub const IDM_EXIT: u32 = 1004;
pub const IDM_FORCEWIN: u32 = 1010;
pub const IDM_ABOUT: u32 = 2000;
pub const IDM_HELP_CONTENTS: u32 = 65506;
pub const IDM_HELP_SEARCH: u32 = 65507;
pub const IDM_HELP_USING: u32 = 65508;

// Dialog resource IDs (RT_DIALOG).
pub const IDD_CARD_BACK: u32 = 101;
pub const IDD_GAME_NUMBER: u32 = 102;
pub const IDD_OPTIONS: u32 = 103;
pub const IDD_ASSERTION_FAILURE: u32 = 999;

// Common dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Select Card Back (101) control IDs (card back range 54..=65).
pub const IDC_BACK_MIN: u32 = 54;
pub const IDC_BACK_MAX: u32 = 65;

// Set Next Game Number (102) and Assertion Failure (999) control IDs.
pub const IDC_GAME_NUM_EDIT: u32 = 200;
pub const IDC_ASSERT_FILE: u32 = 200;
pub const IDC_ASSERT_LINE: u32 = 201;
pub const IDC_ASSERT_VERSION: u32 = 202;
pub const IDC_ASSERT_GAME_NUM: u32 = 203;

// Options (103) control IDs.
pub const IDC_DRAW_ONE: u32 = 300;
pub const IDC_DRAW_THREE: u32 = 301;
pub const IDC_SCORE_STANDARD: u32 = 302;
pub const IDC_SCORE_VEGAS: u32 = 303;
pub const IDC_SCORE_NONE: u32 = 304;
pub const IDC_TIMED_GAME: u32 = 305;
pub const IDC_STATUS_BAR: u32 = 306;
pub const IDC_OUTLINE_DRAG: u32 = 307;
pub const IDC_CUMULATIVE: u32 = 308;
pub const IDC_SCORE_LABEL: u32 = 310;

// Button notification codes used by BackDlgProc (0x1005AB4).
pub const BN_CLICKED: u16 = 0;
pub const BN_DOUBLECLICKED: u16 = 5;

pub const DLG_CARD_BACK_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 54,
        class_name: "BUTTON",
        text: "",
        style: 0x5003_000B,
        ex_style: 0x0000_0000,
        x: 8,
        y: 4,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 55,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 36,
        y: 4,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 60,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 64,
        y: 4,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 61,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 92,
        y: 4,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 58,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 120,
        y: 4,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 59,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 148,
        y: 4,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 56,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 8,
        y: 48,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 57,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 36,
        y: 48,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 62,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 64,
        y: 48,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 63,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 92,
        y: 48,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 64,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 120,
        y: 48,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 65,
        class_name: "BUTTON",
        text: "",
        style: 0x5000_000B,
        ex_style: 0x0000_0000,
        x: 148,
        y: 48,
        cx: 26,
        cy: 42,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5003_0001,
        ex_style: 0x0000_0000,
        x: 44,
        y: 94,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5003_0000,
        ex_style: 0x0000_0000,
        x: 94,
        y: 94,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_CARD_BACK: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CARD_BACK,
    title: "Select Card Back",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_20C0,
    ex_style: 0x0000_0000,
    x: 11,
    y: 12,
    cx: 178,
    cy: 112,
    controls: DLG_CARD_BACK_CONTROLS,
};

pub const DLG_GAME_NUMBER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 100,
        class_name: "STATIC",
        text: "Set Next Game Number",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 6,
        cx: 88,
        cy: 8,
    },
    RecompControlSpec {
        id: 101,
        class_name: "STATIC",
        text: "Game #",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 8,
        y: 26,
        cx: 30,
        cy: 8,
    },
    RecompControlSpec {
        id: 200,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 37,
        y: 25,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Deal",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 13,
        y: 47,
        cx: 33,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 58,
        y: 47,
        cx: 32,
        cy: 14,
    },
];

pub const DLG_GAME_NUMBER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GAME_NUMBER,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_00C0,
    ex_style: 0x0000_0000,
    x: 16,
    y: 18,
    cx: 107,
    cy: 70,
    controls: DLG_GAME_NUMBER_CONTROLS,
};

pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "&Draw",
        style: 0x5000_0007,
        ex_style: 0x0000_0000,
        x: 4,
        y: 4,
        cx: 60,
        cy: 36,
    },
    RecompControlSpec {
        id: 300,
        class_name: "BUTTON",
        text: "Draw &One",
        style: 0x5003_0004,
        ex_style: 0x0000_0000,
        x: 8,
        y: 13,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 301,
        class_name: "BUTTON",
        text: "Draw &Three",
        style: 0x5000_0004,
        ex_style: 0x0000_0000,
        x: 8,
        y: 25,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "&Scoring",
        style: 0x5002_0007,
        ex_style: 0x0000_0000,
        x: 68,
        y: 4,
        cx: 56,
        cy: 48,
    },
    RecompControlSpec {
        id: 302,
        class_name: "BUTTON",
        text: "St&andard",
        style: 0x5003_0004,
        ex_style: 0x0000_0000,
        x: 72,
        y: 14,
        cx: 43,
        cy: 12,
    },
    RecompControlSpec {
        id: 303,
        class_name: "BUTTON",
        text: "&Vegas",
        style: 0x5000_0004,
        ex_style: 0x0000_0000,
        x: 72,
        y: 26,
        cx: 36,
        cy: 12,
    },
    RecompControlSpec {
        id: 304,
        class_name: "BUTTON",
        text: "&None",
        style: 0x5000_0004,
        ex_style: 0x0000_0000,
        x: 72,
        y: 38,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: 305,
        class_name: "BUTTON",
        text: "T&imed game",
        style: 0x5003_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 44,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 306,
        class_name: "BUTTON",
        text: "Status &bar",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 56,
        cx: 52,
        cy: 12,
    },
    RecompControlSpec {
        id: 307,
        class_name: "BUTTON",
        text: "Out&line dragging",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 8,
        y: 68,
        cx: 76,
        cy: 12,
    },
    RecompControlSpec {
        id: 308,
        class_name: "BUTTON",
        text: "&Cumulative",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 72,
        y: 56,
        cx: 62,
        cy: 12,
    },
    RecompControlSpec {
        id: 310,
        class_name: "STATIC",
        text: "Score",
        style: 0x5002_0000,
        ex_style: 0x0000_0000,
        x: 84,
        y: 68,
        cx: 20,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5003_0001,
        ex_style: 0x0000_0000,
        x: 36,
        y: 84,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5003_0000,
        ex_style: 0x0000_0000,
        x: 76,
        y: 84,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_20C0,
    ex_style: 0x0000_0000,
    x: 50,
    y: 31,
    cx: 134,
    cy: 101,
    controls: DLG_OPTIONS_CONTROLS,
};

pub const DLG_ASSERTION_FAILURE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 100,
        class_name: "STATIC",
        text: "Please send bug report to winbug.  Include file, line number, game number, version number and steps to reproduce.",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 4,
        y: 40,
        cx: 191,
        cy: 25,
    },
    RecompControlSpec {
        id: 101,
        class_name: "STATIC",
        text: "File:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 8,
        y: 4,
        cx: 28,
        cy: 9,
    },
    RecompControlSpec {
        id: 102,
        class_name: "STATIC",
        text: "A file named sol.dbg will be created in the current directory.  Please attach this file to the bug report -- Thanks",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 4,
        y: 68,
        cx: 188,
        cy: 26,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "Continue",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 36,
        y: 96,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Exit Windows",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 100,
        y: 96,
        cx: 59,
        cy: 14,
    },
    RecompControlSpec {
        id: 105,
        class_name: "STATIC",
        text: "Line:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 12,
        y: 12,
        cx: 24,
        cy: 8,
    },
    RecompControlSpec {
        id: 202,
        class_name: "STATIC",
        text: "Version 3.0",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 4,
        y: 28,
        cx: 173,
        cy: 8,
    },
    RecompControlSpec {
        id: 201,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 12,
        cx: 100,
        cy: 8,
    },
    RecompControlSpec {
        id: 200,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 4,
        cx: 98,
        cy: 9,
    },
    RecompControlSpec {
        id: 109,
        class_name: "STATIC",
        text: "Game #:",
        style: 0x5000_0002,
        ex_style: 0x0000_0000,
        x: 0,
        y: 20,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: 203,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 20,
        cx: 68,
        cy: 8,
    },
];

pub const DLG_ASSERTION_FAILURE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ASSERTION_FAILURE,
    title: "Assertion Failure",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_0040,
    ex_style: 0x0000_0000,
    x: 12,
    y: 15,
    cx: 198,
    cy: 113,
    controls: DLG_ASSERTION_FAILURE_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_CARD_BACK,
    &DLG_GAME_NUMBER,
    &DLG_OPTIONS,
    &DLG_ASSERTION_FAILURE,
];

pub const MENU_GAME_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 1000,
        flags: 0,
        text: "&Deal\t F2",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 1001,
        flags: 0,
        text: "&Undo",
        children: &[],
    },
    RecompMenuItem {
        id: 1002,
        flags: 0,
        text: "De&ck...",
        children: &[],
    },
    RecompMenuItem {
        id: 1003,
        flags: 0,
        text: "&Options...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 1004,
        flags: 128,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_HELP_CHILDREN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 65506,
        flags: 0,
        text: "&Contents\t F1",
        children: &[],
    },
    RecompMenuItem {
        id: 65507,
        flags: 0,
        text: "&Search for Help on...",
        children: &[],
    },
    RecompMenuItem {
        id: 65508,
        flags: 0,
        text: "&How to Use Help",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 2000,
        flags: 128,
        text: "&About Solitaire",
        children: &[],
    },
];

/// Exact `RT_MENU` resource 1 from `sol.exe`.
pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 16,
        text: "&Game",
        children: MENU_GAME_CHILDREN,
    },
    RecompMenuItem {
        id: 0,
        flags: 144,
        text: "&Help",
        children: MENU_HELP_CHILDREN,
    },
];

/// Exact `RT_ACCELERATOR` table `HIDDENACCEL` from `sol.exe`.
pub const ACCEL_HIDDENACCEL: &[RecompAccel] = &[
    RecompAccel {
        virt: 23,
        key: 50,
        cmd: 1010,
    },
    RecompAccel {
        virt: 129,
        key: 113,
        cmd: 1000,
    },
];

/// All 34 `RT_STRING` entries extracted verbatim from `sol.exe`.
pub const STRINGS: &[(u32, &str)] = &[
    (100, "Solitaire"),
    (101, "Score: "),
    (102, "Time: "),
    (103, "CardDraw"),
    (104, "Deal Again?"),
    (105, "sol.chm"),
    (106, "Press Esc or a mouse button to stop..."),
    (107, "Bonus: "),
    (108, "Developed for Microsoft by Wes Cherry"),
    (200, "Back"),
    (201, "Options"),
    (202, "Bitmap"),
    (203, "iCurrency"),
    (204, "sCurrency"),
    (205, "intl"),
    (300, "Out of memory"),
    (301, "Unable load Windows Help application"),
    (
        302,
        "Unable to load bitmap; do you want to use a green background?",
    ),
    (
        303,
        "Insufficient memory to display card faces when cards move;\n\nselect the Outline dragging box from the Options menu.",
    ),
    (1000, "Deal a new game"),
    (1001, "Undo last action"),
    (1002, "Choose new deck back"),
    (1003, "Change Solitaire options"),
    (1004, "Exit Solitaire"),
    (1005, "Set game number"),
    (1006, "Print # of cards in each col"),
    (1007, "Assertion failure"),
    (1008, "Heck, I don't know"),
    (1009, "Configure Solitaire for screen shots"),
    (1010, "Force a win"),
    (2000, "About Solitaire"),
    (65506, "Index of Solitaire help topics"),
    (65507, "Search the Help Engine for a specific topic"),
    (65508, "Help using help"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

pub fn dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

/// Scoring mode matching `nIDCheckButton` (`0x1007028`) in `sol.exe`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SolScoringMode {
    Standard = 302,
    Vegas = 303,
    None = 304,
}

impl SolScoringMode {
    pub const fn control_id(self) -> u32 {
        self as u32
    }

    pub const fn from_control_id(id: u32) -> Option<Self> {
        match id {
            IDC_SCORE_STANDARD => Some(Self::Standard),
            IDC_SCORE_VEGAS => Some(Self::Vegas),
            IDC_SCORE_NONE => Some(Self::None),
            _ => None,
        }
    }
}

/// Menu enablement snapshot computed by `WM_INITMENU` (`SolWndProc` `0x10016BD`, case `0x116`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SolMenuEnableState {
    pub deal_enabled: bool,
    pub undo_enabled: bool,
    pub deck_enabled: bool,
    pub about_enabled: bool,
}

/// Live reassembled Windows 2000/XP Solitaire (`sol.exe`) state machine.
#[derive(Clone, Debug)]
pub struct Win2kSolRecomp {
    pub root_hwnd: u32,
    pub title: String,
    pub card_back: u32,
    pub pending_card_back: u32,
    pub draw_count: u8,
    pub pending_draw_count: u8,
    pub scoring_mode: SolScoringMode,
    pub pending_scoring_mode: SolScoringMode,
    pub timed_game: bool,
    pub status_bar_visible: bool,
    pub outline_drag: bool,
    pub cumulative_score: bool,
    pub game_number: u32,
    pub deal_count: u32,
    pub score: i32,
    pub elapsed_seconds: u32,
    pub undo_available: bool,
    pub undo_count: u32,
    pub win_animation_active: bool,
    pub won: bool,
    pub exit_requested: bool,
    pub about_shown: bool,
    pub about_credit: String,
    pub last_help_cmd: Option<u32>,
    pub last_command: Option<u32>,
    pub status_text: String,
    active_dialog: Option<RecompDialogTree>,
}

impl Default for Win2kSolRecomp {
    fn default() -> Self {
        Self::new(0x0004_0000)
    }
}

impl Win2kSolRecomp {
    /// Initializes Solitaire state matching `FInitInstance` (`0x1001B2C`) and `ReadOptions` (`0x1001504`).
    pub fn new(root_hwnd: u32) -> Self {
        let mut app = Self {
            root_hwnd,
            title: load_string(100).unwrap_or("Solitaire").to_string(),
            card_back: IDC_BACK_MIN,
            pending_card_back: IDC_BACK_MIN,
            draw_count: 3,
            pending_draw_count: 3,
            scoring_mode: SolScoringMode::Standard,
            pending_scoring_mode: SolScoringMode::Standard,
            timed_game: true,
            status_bar_visible: true,
            outline_drag: false,
            cumulative_score: false,
            game_number: 1,
            deal_count: 0,
            score: 0,
            elapsed_seconds: 0,
            undo_available: false,
            undo_count: 0,
            win_animation_active: false,
            won: false,
            exit_requested: false,
            about_shown: false,
            about_credit: String::new(),
            last_help_cmd: None,
            last_command: None,
            status_text: String::new(),
            active_dialog: None,
        };
        app.deal_new_game(false);
        app
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    /// Encodes Solitaire options into the exact registry byte format written by `WriteOptions` (`0x1001624`).
    pub fn encode_options_byte(&self) -> u8 {
        let mut v: u8 = 0;
        if self.status_bar_visible {
            v |= 0x01;
        }
        if self.timed_game {
            v |= 0x02;
        }
        if self.outline_drag {
            v |= 0x04;
        }
        if self.draw_count == 3 {
            v |= 0x08;
        }
        match self.scoring_mode {
            SolScoringMode::Standard => {}
            SolScoringMode::Vegas => v |= 0x10,
            SolScoringMode::None => v |= 0x20,
        }
        if self.cumulative_score {
            v |= 0x40;
        }
        v
    }

    /// Decodes Solitaire options from the exact registry byte format read by `ReadOptions` (`0x1001504`).
    pub fn decode_options_byte(&mut self, v: u8) {
        self.status_bar_visible = (v & 0x01) != 0;
        self.timed_game = (v & 0x02) != 0;
        self.outline_drag = (v & 0x04) != 0;
        self.draw_count = if (v & 0x08) != 0 { 3 } else { 1 };
        self.scoring_mode = match (v >> 4) & 0x03 {
            1 => SolScoringMode::Vegas,
            2 => SolScoringMode::None,
            _ => SolScoringMode::Standard,
        };
        self.cumulative_score = (v & 0x40) != 0;
    }

    /// Deals a new game, matching `Deal` (`0x1001468`, sending game message `8` to `hMem`).
    pub fn deal_new_game(&mut self, keep_game_number: bool) {
        if !keep_game_number {
            self.game_number = self.game_number.wrapping_add(1) & 0x7FFF;
            if self.game_number == 0 {
                self.game_number = 1;
            }
        }
        self.deal_count += 1;
        self.elapsed_seconds = 0;
        self.undo_available = false;
        self.win_animation_active = false;
        self.won = false;
        self.score = match self.scoring_mode {
            SolScoringMode::Standard => 0,
            SolScoringMode::Vegas => {
                if self.cumulative_score && self.deal_count > 1 {
                    self.score - 52
                } else {
                    -52
                }
            }
            SolScoringMode::None => 0,
        };
        self.refresh_status_text();
    }

    fn refresh_status_text(&mut self) {
        if !self.status_bar_visible {
            self.status_text.clear();
            return;
        }
        let score_prefix = load_string(101).unwrap_or("Score: ");
        let time_prefix = load_string(102).unwrap_or("Time: ");
        match (self.scoring_mode, self.timed_game) {
            (SolScoringMode::None, true) => {
                self.status_text = format!("{time_prefix}{}", self.elapsed_seconds);
            }
            (SolScoringMode::None, false) => {
                self.status_text.clear();
            }
            (SolScoringMode::Vegas, true) => {
                self.status_text = format!(
                    "{score_prefix}${}  {time_prefix}{}",
                    self.score, self.elapsed_seconds
                );
            }
            (SolScoringMode::Vegas, false) => {
                self.status_text = format!("{score_prefix}${}", self.score);
            }
            (SolScoringMode::Standard, true) => {
                self.status_text = format!(
                    "{score_prefix}{}  {time_prefix}{}",
                    self.score, self.elapsed_seconds
                );
            }
            (SolScoringMode::Standard, false) => {
                self.status_text = format!("{score_prefix}{}", self.score);
            }
        }
    }

    /// Instantiates a PE dialog in exact `DLGTEMPLATE` HWND order and runs `WM_INITDIALOG`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec(res_id)?;
        let mut tree =
            RecompDialogTree::from_spec(spec, self.root_hwnd + 0x100, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_CARD_BACK => {
                self.pending_card_back = self.card_back;
                for c in &mut tree.children {
                    if c.control_id >= IDC_BACK_MIN && c.control_id <= IDC_BACK_MAX {
                        c.checked = c.control_id == self.pending_card_back;
                    }
                }
            }
            IDD_GAME_NUMBER => {
                tree.set_dlg_item_text(IDC_GAME_NUM_EDIT, self.game_number.to_string());
            }
            IDD_OPTIONS => {
                self.pending_scoring_mode = self.scoring_mode;
                self.pending_draw_count = self.draw_count;
                let vegas = self.pending_scoring_mode == SolScoringMode::Vegas;
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_DRAW_ONE => c.checked = self.pending_draw_count == 1,
                        IDC_DRAW_THREE => c.checked = self.pending_draw_count != 1,
                        IDC_SCORE_STANDARD => {
                            c.checked = self.pending_scoring_mode == SolScoringMode::Standard;
                        }
                        IDC_SCORE_VEGAS => {
                            c.checked = self.pending_scoring_mode == SolScoringMode::Vegas;
                        }
                        IDC_SCORE_NONE => {
                            c.checked = self.pending_scoring_mode == SolScoringMode::None;
                        }
                        IDC_TIMED_GAME => c.checked = self.timed_game,
                        IDC_STATUS_BAR => c.checked = self.status_bar_visible,
                        IDC_OUTLINE_DRAG => c.checked = self.outline_drag,
                        IDC_CUMULATIVE => {
                            c.checked = self.cumulative_score;
                            c.enabled = vegas;
                        }
                        IDC_SCORE_LABEL => {
                            c.enabled = vegas;
                        }
                        _ => {}
                    }
                }
            }
            IDD_ASSERTION_FAILURE => {
                tree.set_dlg_item_text(IDC_ASSERT_GAME_NUM, self.game_number.to_string());
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Computes menu item enablement matching `WM_INITMENU` (`0x116`) in `SolWndProc` (`0x10016BD`).
    pub fn wm_initmenu(&self) -> SolMenuEnableState {
        let not_animating = !self.win_animation_active;
        SolMenuEnableState {
            deal_enabled: not_animating,
            undo_enabled: self.undo_available && not_animating,
            deck_enabled: not_animating,
            about_enabled: not_animating,
        }
    }

    /// Updates the status bar hint text matching `WM_MENUSELECT` (`0x11F` -> `sub_1005E8E`).
    pub fn wm_menuselect(&mut self, cmd_id: u32) {
        if let Some(help) = load_string(cmd_id) {
            self.status_text = help.to_string();
        } else {
            self.refresh_status_text();
        }
    }

    /// Dispatches an authentic `sol.exe` `WM_COMMAND` identifier from `SolWndProc` (`0x10016BD`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_DEAL => {
                self.deal_new_game(false);
                true
            }
            IDM_UNDO => {
                if self.undo_available && !self.win_animation_active {
                    self.undo_available = false;
                    self.undo_count += 1;
                }
                true
            }
            IDM_DECK => {
                self.open_dialog(IDD_CARD_BACK);
                true
            }
            IDM_OPTIONS => {
                self.open_dialog(IDD_OPTIONS);
                true
            }
            IDM_EXIT => {
                self.exit_requested = true;
                true
            }
            IDM_FORCEWIN => {
                self.won = true;
                self.win_animation_active = true;
                self.status_text = load_string(106)
                    .unwrap_or("Press Esc or a mouse button to stop...")
                    .to_string();
                true
            }
            IDM_ABOUT => {
                self.about_shown = true;
                self.about_credit = load_string(108)
                    .unwrap_or("Developed for Microsoft by Wes Cherry")
                    .to_string();
                true
            }
            IDM_HELP_CONTENTS | IDM_HELP_SEARCH | IDM_HELP_USING => {
                self.last_help_cmd = Some(cmd_id);
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_COMMAND` inside the active modal dialog (`BackDlgProc` `0x1005AB4`,
    /// `OptionsDlgProc` `0x100575F`, `IDD_GAME_NUMBER`, or `IDD_ASSERTION_FAILURE`).
    pub fn dlg_wm_command(&mut self, ctrl_id: u32, notify_code: u16) -> bool {
        let res_id = match &self.active_dialog {
            Some(dlg) => dlg.dialog_res_id,
            None => return false,
        };
        match res_id {
            IDD_CARD_BACK => self.handle_card_back_dlg_command(ctrl_id, notify_code),
            IDD_OPTIONS => self.handle_options_dlg_command(ctrl_id),
            IDD_GAME_NUMBER => self.handle_game_number_dlg_command(ctrl_id),
            IDD_ASSERTION_FAILURE => self.handle_assert_dlg_command(ctrl_id),
            _ => false,
        }
    }

    fn handle_card_back_dlg_command(&mut self, ctrl_id: u32, notify_code: u16) -> bool {
        if ctrl_id >= IDC_BACK_MIN && ctrl_id <= IDC_BACK_MAX {
            self.pending_card_back = ctrl_id;
            if let Some(dlg) = &mut self.active_dialog {
                for c in &mut dlg.children {
                    if c.control_id >= IDC_BACK_MIN && c.control_id <= IDC_BACK_MAX {
                        c.checked = c.control_id == ctrl_id;
                    }
                }
            }
            if notify_code == BN_DOUBLECLICKED {
                self.card_back = self.pending_card_back;
                self.active_dialog = None;
            }
            return true;
        }
        match ctrl_id {
            IDOK => {
                self.card_back = self.pending_card_back;
                self.active_dialog = None;
                true
            }
            IDCANCEL => {
                self.active_dialog = None;
                true
            }
            _ => false,
        }
    }

    fn handle_options_dlg_command(&mut self, ctrl_id: u32) -> bool {
        match ctrl_id {
            IDC_DRAW_ONE | IDC_DRAW_THREE => {
                self.pending_draw_count = if ctrl_id == IDC_DRAW_ONE { 1 } else { 3 };
                if let Some(dlg) = &mut self.active_dialog {
                    for c in &mut dlg.children {
                        if c.control_id == IDC_DRAW_ONE {
                            c.checked = ctrl_id == IDC_DRAW_ONE;
                        } else if c.control_id == IDC_DRAW_THREE {
                            c.checked = ctrl_id == IDC_DRAW_THREE;
                        }
                    }
                }
                true
            }
            IDC_SCORE_STANDARD | IDC_SCORE_VEGAS | IDC_SCORE_NONE => {
                if let Some(mode) = SolScoringMode::from_control_id(ctrl_id) {
                    self.pending_scoring_mode = mode;
                    let vegas = mode == SolScoringMode::Vegas;
                    if let Some(dlg) = &mut self.active_dialog {
                        for c in &mut dlg.children {
                            match c.control_id {
                                IDC_SCORE_STANDARD | IDC_SCORE_VEGAS | IDC_SCORE_NONE => {
                                    c.checked = c.control_id == ctrl_id;
                                }
                                IDC_CUMULATIVE | IDC_SCORE_LABEL => {
                                    c.enabled = vegas;
                                }
                                _ => {}
                            }
                        }
                    }
                    true
                } else {
                    false
                }
            }
            IDC_TIMED_GAME | IDC_STATUS_BAR | IDC_OUTLINE_DRAG | IDC_CUMULATIVE => {
                if let Some(dlg) = &mut self.active_dialog {
                    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == ctrl_id) {
                        if c.enabled {
                            c.checked = !c.checked;
                        }
                    }
                }
                true
            }
            IDOK => {
                let Some(dlg) = self.active_dialog.take() else {
                    return false;
                };
                let is_checked = |id: u32| -> bool {
                    dlg.children
                        .iter()
                        .find(|c| c.control_id == id)
                        .map(|c| c.checked)
                        .unwrap_or(false)
                };
                let mut redeal = false;
                let new_status = is_checked(IDC_STATUS_BAR);
                if new_status != self.status_bar_visible {
                    self.status_bar_visible = new_status;
                }
                if self.pending_draw_count != self.draw_count {
                    self.draw_count = self.pending_draw_count;
                    redeal = true;
                }
                let new_timed = is_checked(IDC_TIMED_GAME);
                if new_timed != self.timed_game {
                    self.timed_game = new_timed;
                    redeal = true;
                }
                if self.pending_scoring_mode != self.scoring_mode {
                    self.scoring_mode = self.pending_scoring_mode;
                    redeal = true;
                }
                self.outline_drag = is_checked(IDC_OUTLINE_DRAG);
                self.cumulative_score = is_checked(IDC_CUMULATIVE);
                if redeal {
                    self.deal_new_game(false);
                } else {
                    self.refresh_status_text();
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

    fn handle_game_number_dlg_command(&mut self, ctrl_id: u32) -> bool {
        match ctrl_id {
            IDOK => {
                if let Some(dlg) = self.active_dialog.take() {
                    if let Some(text) = dlg.get_dlg_item_text(IDC_GAME_NUM_EDIT) {
                        if let Ok(num) = text.trim().parse::<u32>() {
                            self.game_number = num & 0x7FFF;
                        }
                    }
                    self.deal_new_game(true);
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

    fn handle_assert_dlg_command(&mut self, ctrl_id: u32) -> bool {
        match ctrl_id {
            IDOK => {
                self.active_dialog = None;
                true
            }
            IDCANCEL => {
                self.active_dialog = None;
                self.exit_requested = true;
                true
            }
            _ => false,
        }
    }

    /// Translates a Win32 accelerator key using `ACCEL_HIDDENACCEL`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_HIDDENACCEL
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Renders either the active modal dialog or the main Solitaire green felt client area to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let tree = RecompDialogTree {
            dialog_res_id: 0,
            root_hwnd: self.root_hwnd,
            title: self.title.clone(),
            client_size: PxRect {
                x: 0,
                y: 0,
                w: width as i32,
                h: height as i32,
            },
            base_units: DialogBaseUnits::MS_SHELL_DLG_8,
            children: Vec::new(),
        };
        // Authentic green table brush color = 0x00008000 (RGB(0, 128, 0)) from FInitInstance (0x1001B2C).
        tree.render_rgba32(width, height, [0x00, 0x80, 0x00, 0xFF])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_sol_exe() {
        assert_eq!(ALL_DIALOGS.len(), 4);
        assert_eq!(DLG_CARD_BACK.controls.len(), 14);
        assert_eq!(DLG_GAME_NUMBER.controls.len(), 5);
        assert_eq!(DLG_OPTIONS.controls.len(), 14);
        assert_eq!(DLG_ASSERTION_FAILURE.controls.len(), 11);
        let total_ctrls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_ctrls, 44);

        assert_eq!(MENU_MAIN.len(), 2);
        assert_eq!(MENU_MAIN[0].text, "&Game");
        assert_eq!(MENU_MAIN[0].children.len(), 7);
        assert_eq!(MENU_MAIN[1].text, "&Help");
        assert_eq!(MENU_MAIN[1].children.len(), 5);

        assert_eq!(ACCEL_HIDDENACCEL.len(), 2);
        assert_eq!(STRINGS.len(), 34);
        assert_eq!(load_string(100), Some("Solitaire"));
        assert_eq!(load_string(105), Some("sol.chm"));
        assert_eq!(
            load_string(108),
            Some("Developed for Microsoft by Wes Cherry")
        );
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut sol = Win2kSolRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = sol.open_dialog(spec.res_id).expect("dialog opens");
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
        // Verify exact non-sequential card back DLGTEMPLATE order in Dialog 101.
        let card_back = sol.open_dialog(IDD_CARD_BACK).unwrap();
        let ids: Vec<u32> = card_back.children.iter().map(|c| c.control_id).collect();
        assert_eq!(
            ids,
            vec![54, 55, 60, 61, 58, 59, 56, 57, 62, 63, 64, 65, 1, 2]
        );
    }

    #[test]
    fn wm_command_deck_options_deal_undo_forcewin_and_accel() {
        let mut sol = Win2kSolRecomp::default();
        assert_eq!(sol.deal_count, 1);

        // Deal new game via F2 accelerator -> IDM_DEAL.
        let f2_cmd = sol.translate_accelerator(0x01, 113);
        assert_eq!(f2_cmd, Some(IDM_DEAL as u16));
        assert!(sol.wm_command(u32::from(f2_cmd.unwrap())));
        assert_eq!(sol.deal_count, 2);

        // Undo enablement in WM_INITMENU and live IDM_UNDO dispatch.
        assert!(!sol.wm_initmenu().undo_enabled);
        sol.undo_available = true;
        assert!(sol.wm_initmenu().undo_enabled);
        assert!(sol.wm_command(IDM_UNDO));
        assert_eq!(sol.undo_count, 1);
        assert!(!sol.undo_available);

        // Select Card Back dialog (IDM_DECK -> IDD_CARD_BACK = 101).
        assert!(sol.wm_command(IDM_DECK));
        assert_eq!(sol.active_dialog().unwrap().dialog_res_id, IDD_CARD_BACK);
        assert!(sol.dlg_wm_command(63, BN_CLICKED));
        assert_eq!(sol.pending_card_back, 63);
        assert!(sol.dlg_wm_command(IDOK, BN_CLICKED));
        assert!(sol.active_dialog().is_none());
        assert_eq!(sol.card_back, 63);

        // Double-clicking a card back selects and confirms immediately (BackDlgProc 0x1005AB4).
        assert!(sol.wm_command(IDM_DECK));
        assert!(sol.dlg_wm_command(58, BN_DOUBLECLICKED));
        assert!(sol.active_dialog().is_none());
        assert_eq!(sol.card_back, 58);

        // Options dialog (IDM_OPTIONS -> IDD_OPTIONS = 103).
        let deals_before = sol.deal_count;
        assert!(sol.wm_command(IDM_OPTIONS));
        let dlg = sol.active_dialog().unwrap();
        assert_eq!(dlg.dialog_res_id, IDD_OPTIONS);
        // Cumulative (308) and Score label (310) start disabled in Standard scoring.
        assert!(!dlg
            .children
            .iter()
            .find(|c| c.control_id == IDC_CUMULATIVE)
            .unwrap()
            .enabled);
        // Switch to Draw One + Vegas scoring + Cumulative + Outline dragging.
        assert!(sol.dlg_wm_command(IDC_DRAW_ONE, BN_CLICKED));
        assert!(sol.dlg_wm_command(IDC_SCORE_VEGAS, BN_CLICKED));
        assert!(sol
            .active_dialog()
            .unwrap()
            .children
            .iter()
            .find(|c| c.control_id == IDC_CUMULATIVE)
            .unwrap()
            .enabled);
        assert!(sol.dlg_wm_command(IDC_CUMULATIVE, BN_CLICKED));
        assert!(sol.dlg_wm_command(IDC_OUTLINE_DRAG, BN_CLICKED));
        assert!(sol.dlg_wm_command(IDOK, BN_CLICKED));
        assert!(sol.active_dialog().is_none());
        assert_eq!(sol.draw_count, 1);
        assert_eq!(sol.scoring_mode, SolScoringMode::Vegas);
        assert!(sol.cumulative_score);
        assert!(sol.outline_drag);
        assert_eq!(sol.deal_count, deals_before + 1);

        // Registry options byte round-trip (ReadOptions 0x1001504 / WriteOptions 0x1001624).
        let encoded = sol.encode_options_byte();
        let mut restored = Win2kSolRecomp::default();
        restored.decode_options_byte(encoded);
        assert_eq!(restored.draw_count, 1);
        assert_eq!(restored.scoring_mode, SolScoringMode::Vegas);
        assert!(restored.cumulative_score);
        assert!(restored.outline_drag);
        assert_eq!(restored.status_bar_visible, sol.status_bar_visible);
        assert_eq!(restored.timed_game, sol.timed_game);

        // Force Win via HIDDENACCEL (Ctrl+Alt+Shift+2 -> IDM_FORCEWIN = 1010).
        let win_cmd = sol.translate_accelerator(23, 50);
        assert_eq!(win_cmd, Some(IDM_FORCEWIN as u16));
        assert!(sol.wm_command(u32::from(win_cmd.unwrap())));
        assert!(sol.won);
        assert!(sol.win_animation_active);
        assert!(!sol.wm_initmenu().deal_enabled);

        // About, Help, MenuSelect, and Exit.
        assert!(sol.wm_command(IDM_ABOUT));
        assert!(sol.about_shown);
        assert_eq!(sol.about_credit, "Developed for Microsoft by Wes Cherry");
        assert!(sol.wm_command(IDM_HELP_CONTENTS));
        assert_eq!(sol.last_help_cmd, Some(IDM_HELP_CONTENTS));
        sol.wm_menuselect(IDM_DEAL);
        assert_eq!(sol.status_text, "Deal a new game");
        assert!(sol.wm_command(IDM_EXIT));
        assert!(sol.exit_requested);
    }

    #[test]
    fn game_number_and_assertion_dialogs_work() {
        let mut sol = Win2kSolRecomp::default();
        assert!(sol.open_dialog(IDD_GAME_NUMBER).is_some());
        assert!(sol
            .active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GAME_NUM_EDIT, "12345"));
        assert!(sol.dlg_wm_command(IDOK, BN_CLICKED));
        assert!(sol.active_dialog().is_none());
        assert_eq!(sol.game_number, 12345);

        assert!(sol.open_dialog(IDD_ASSERTION_FAILURE).is_some());
        assert_eq!(
            sol.active_dialog()
                .unwrap()
                .get_dlg_item_text(IDC_ASSERT_GAME_NUM),
            Some("12345")
        );
        assert!(sol.dlg_wm_command(IDCANCEL, BN_CLICKED));
        assert!(sol.exit_requested);
    }
}
