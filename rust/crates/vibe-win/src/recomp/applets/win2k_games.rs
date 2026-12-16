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

/// Playing card suit for Klondike Solitaire.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SolSuit {
    Clubs = 0,
    Diamonds = 1,
    Hearts = 2,
    Spades = 3,
}

impl SolSuit {
    pub const ALL: [Self; 4] = [Self::Clubs, Self::Diamonds, Self::Hearts, Self::Spades];

    pub const fn is_red(self) -> bool {
        matches!(self, Self::Diamonds | Self::Hearts)
    }

    pub const fn symbol(self) -> char {
        match self {
            Self::Clubs => 'C',
            Self::Diamonds => 'D',
            Self::Hearts => 'H',
            Self::Spades => 'S',
        }
    }
}

/// A single playing card on the Solitaire table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SolCard {
    pub suit: SolSuit,
    /// Card rank: 1 = Ace, 2..=10 = pips, 11 = Jack, 12 = Queen, 13 = King.
    pub rank: u8,
    pub face_up: bool,
}

impl SolCard {
    pub const fn new(suit: SolSuit, rank: u8, face_up: bool) -> Self {
        Self {
            suit,
            rank,
            face_up,
        }
    }

    pub const fn is_red(self) -> bool {
        self.suit.is_red()
    }

    pub const fn rank_label(self) -> &'static str {
        match self.rank {
            1 => "A",
            2 => "2",
            3 => "3",
            4 => "4",
            5 => "5",
            6 => "6",
            7 => "7",
            8 => "8",
            9 => "9",
            10 => "10",
            11 => "J",
            12 => "Q",
            13 => "K",
            _ => "?",
        }
    }
}

/// Logical pile location on the Solitaire table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SolPile {
    Stock,
    Waste,
    Foundation(usize),
    Tableau(usize),
}

/// Click-to-select state for two-click card movement.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SolSelection {
    pub pile: SolPile,
    pub card_index: usize,
}

/// Active pointer drag state for moving a card or face-up tableau stack.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SolDragState {
    pub from: SolPile,
    pub card_index: usize,
    pub cards: Vec<SolCard>,
    pub start_x: i32,
    pub start_y: i32,
    pub cur_x: i32,
    pub cur_y: i32,
    pub grab_dx: i32,
    pub grab_dy: i32,
    pub moved: bool,
}

/// A stamped trail frame left behind by a bouncing victory cascade card.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SolCascadeStamp {
    pub x: i32,
    pub y: i32,
    pub card: SolCard,
}

/// Currently airborne bouncing card during the classic victory cascade.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SolCascadeCard {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub card: SolCard,
}

/// Computed pixel geometry for the Solitaire table at a given client size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SolLayout {
    pub width: i32,
    pub height: i32,
    pub status_bar_h: i32,
    pub play_height: i32,
    pub card_w: i32,
    pub card_h: i32,
    pub col_gap: i32,
    pub margin_x: i32,
    pub top_y: i32,
    pub tableau_y: i32,
    pub face_down_dy: i32,
    pub face_up_dy: i32,
    pub waste_fan_dx: i32,
    pub stock_rect: PxRect,
    pub waste_rect: PxRect,
    pub foundation_rects: [PxRect; 4],
    pub tableau_rects: [PxRect; 7],
}

#[derive(Clone, Debug)]
struct SolUndoSnapshot {
    stock: Vec<SolCard>,
    waste: Vec<SolCard>,
    foundations: [Vec<SolCard>; 4],
    tableau: [Vec<SolCard>; 7],
    score: i32,
    stock_passes: u32,
    waste_visible_count: usize,
}

const VK_ESCAPE: u32 = 0x1B;
const VK_F2: u32 = 0x71;
const MAX_CASCADE_TRAILS: usize = 320;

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
    pub stock: Vec<SolCard>,
    pub waste: Vec<SolCard>,
    pub foundations: [Vec<SolCard>; 4],
    pub tableau: [Vec<SolCard>; 7],
    pub stock_passes: u32,
    pub waste_visible_count: usize,
    pub time_bonus: i32,
    pub game_started: bool,
    pub selection: Option<SolSelection>,
    pub drag: Option<SolDragState>,
    pub cascade_active: Option<SolCascadeCard>,
    pub cascade_trails: Vec<SolCascadeStamp>,
    pub cascade_cards_launched: usize,
    undo_snapshot: Option<SolUndoSnapshot>,
    cascade_rng: u32,
    cascade_next_foundation: usize,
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
            stock: Vec::new(),
            waste: Vec::new(),
            foundations: std::array::from_fn(|_| Vec::new()),
            tableau: std::array::from_fn(|_| Vec::new()),
            stock_passes: 1,
            waste_visible_count: 0,
            time_bonus: 0,
            game_started: false,
            selection: None,
            drag: None,
            cascade_active: None,
            cascade_trails: Vec::new(),
            cascade_cards_launched: 0,
            undo_snapshot: None,
            cascade_rng: 0x1234_5678,
            cascade_next_foundation: 0,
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
        self.undo_snapshot = None;
        self.win_animation_active = false;
        self.won = false;
        self.time_bonus = 0;
        self.game_started = false;
        self.stock_passes = 1;
        self.waste_visible_count = 0;
        self.selection = None;
        self.drag = None;
        self.cascade_active = None;
        self.cascade_trails.clear();
        self.cascade_cards_launched = 0;
        self.cascade_next_foundation = 0;
        self.cascade_rng = self.game_number.wrapping_mul(1103515245).wrapping_add(12345) | 1;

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

        // Build deterministic 52-card deck shuffled with Windows CRT LCG seeded by game_number.
        let mut deck = Vec::with_capacity(52);
        for rank in 1..=13u8 {
            for suit in SolSuit::ALL {
                deck.push(SolCard::new(suit, rank, false));
            }
        }
        let mut seed = self.game_number;
        for i in (1..deck.len()).rev() {
            seed = seed.wrapping_mul(214_013).wrapping_add(2_531_011);
            let r = ((seed >> 16) & 0x7FFF) as usize;
            let j = r % (i + 1);
            deck.swap(i, j);
        }

        self.stock.clear();
        self.waste.clear();
        for f in &mut self.foundations {
            f.clear();
        }
        for col in &mut self.tableau {
            col.clear();
        }

        // Deal 7 tableau columns (1..=7 cards, top card face-up).
        let mut cursor = 0usize;
        for col_idx in 0..7 {
            for row in 0..=col_idx {
                let mut card = deck[cursor];
                cursor += 1;
                card.face_up = row == col_idx;
                self.tableau[col_idx].push(card);
            }
        }
        // Remaining 24 cards go face-down into the stock pile.
        for card in deck.into_iter().skip(cursor) {
            self.stock.push(SolCard::new(card.suit, card.rank, false));
        }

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
                    self.undo();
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
                self.stock.clear();
                self.waste.clear();
                for col in &mut self.tableau {
                    col.clear();
                }
                for (f_idx, suit) in SolSuit::ALL.iter().copied().enumerate() {
                    self.foundations[f_idx].clear();
                    for rank in 1..=13u8 {
                        self.foundations[f_idx].push(SolCard::new(suit, rank, true));
                    }
                }
                self.trigger_victory();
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

    fn save_undo_snapshot(&mut self) {
        self.undo_snapshot = Some(SolUndoSnapshot {
            stock: self.stock.clone(),
            waste: self.waste.clone(),
            foundations: self.foundations.clone(),
            tableau: self.tableau.clone(),
            score: self.score,
            stock_passes: self.stock_passes,
            waste_visible_count: self.waste_visible_count,
        });
        self.undo_available = true;
    }

    /// Restores the previous move snapshot if undo is available.
    pub fn undo(&mut self) -> bool {
        if !self.undo_available || self.win_animation_active {
            return false;
        }
        if let Some(snap) = self.undo_snapshot.take() {
            self.stock = snap.stock;
            self.waste = snap.waste;
            self.foundations = snap.foundations;
            self.tableau = snap.tableau;
            self.score = snap.score;
            self.stock_passes = snap.stock_passes;
            self.waste_visible_count = snap.waste_visible_count;
            self.selection = None;
            self.drag = None;
            self.refresh_status_text();
        }
        self.undo_available = false;
        self.undo_count += 1;
        true
    }

    fn adjust_score(&mut self, delta: i32) {
        match self.scoring_mode {
            SolScoringMode::Standard => {
                self.score = (self.score + delta).max(0);
            }
            SolScoringMode::Vegas => {
                self.score += delta;
            }
            SolScoringMode::None => {
                self.score = 0;
            }
        }
    }

    /// Returns whether `card` can legally be placed on top of `tableau[col]`.
    pub fn can_move_to_tableau(&self, card: SolCard, col: usize) -> bool {
        if col >= 7 {
            return false;
        }
        match self.tableau[col].last() {
            None => card.rank == 13,
            Some(top) => top.face_up && (card.is_red() != top.is_red()) && (card.rank + 1 == top.rank),
        }
    }

    /// Returns whether `card` can legally be placed on top of `foundations[foundation_idx]`.
    pub fn can_move_to_foundation(&self, card: SolCard, foundation_idx: usize) -> bool {
        if foundation_idx >= 4 {
            return false;
        }
        match self.foundations[foundation_idx].last() {
            None => card.rank == 1,
            Some(top) => top.suit == card.suit && card.rank == top.rank + 1,
        }
    }

    /// Finds the first legal foundation index for `card`.
    pub fn find_foundation_for_card(&self, card: SolCard) -> Option<usize> {
        // Prefer matching existing suit stack first, then first empty foundation for Aces.
        for f_idx in 0..4 {
            if let Some(top) = self.foundations[f_idx].last() {
                if top.suit == card.suit && card.rank == top.rank + 1 {
                    return Some(f_idx);
                }
            }
        }
        if card.rank == 1 {
            for f_idx in 0..4 {
                if self.foundations[f_idx].is_empty() {
                    return Some(f_idx);
                }
            }
        }
        None
    }

    /// Returns true if the stock is empty and can be recycled under the active rules.
    pub fn can_recycle_stock(&self) -> bool {
        if !self.stock.is_empty() || self.waste.is_empty() {
            return false;
        }
        match self.scoring_mode {
            SolScoringMode::Vegas => {
                let max_passes = if self.draw_count == 1 { 1 } else { 3 };
                self.stock_passes < max_passes
            }
            SolScoringMode::Standard | SolScoringMode::None => true,
        }
    }

    /// Draws `draw_count` (1 or 3) cards from stock to waste, or recycles waste to stock if empty.
    pub fn draw_from_stock(&mut self) -> bool {
        if self.win_animation_active || self.active_dialog.is_some() {
            return false;
        }
        self.selection = None;
        self.drag = None;

        if !self.stock.is_empty() {
            self.save_undo_snapshot();
            self.game_started = true;
            let count = usize::from(self.draw_count.max(1)).min(self.stock.len());
            for _ in 0..count {
                if let Some(mut card) = self.stock.pop() {
                    card.face_up = true;
                    self.waste.push(card);
                }
            }
            self.waste_visible_count = if self.draw_count == 1 { 1 } else { count };
            self.refresh_status_text();
            return true;
        }

        if !self.can_recycle_stock() {
            return false;
        }

        self.save_undo_snapshot();
        self.game_started = true;
        while let Some(mut card) = self.waste.pop() {
            card.face_up = false;
            self.stock.push(card);
        }
        self.stock_passes += 1;
        self.waste_visible_count = 0;

        if self.scoring_mode == SolScoringMode::Standard {
            if self.draw_count == 1 && self.stock_passes > 1 {
                self.adjust_score(-100);
            } else if self.draw_count == 3 && self.stock_passes > 3 {
                self.adjust_score(-20);
            }
        }
        self.refresh_status_text();
        true
    }

    /// Moves a single card or face-up tableau run from `from` (at `card_index`) to `to`.
    pub fn move_cards(&mut self, from: SolPile, card_index: usize, to: SolPile) -> bool {
        if self.win_animation_active || self.active_dialog.is_some() || from == to {
            return false;
        }

        // Validate source and collect cards to move.
        let moving: Vec<SolCard> = match from {
            SolPile::Stock => return false,
            SolPile::Waste => {
                let Some(&top) = self.waste.last() else {
                    return false;
                };
                if card_index + 1 != self.waste.len() {
                    return false;
                }
                vec![top]
            }
            SolPile::Foundation(f_idx) => {
                if f_idx >= 4 {
                    return false;
                }
                let Some(&top) = self.foundations[f_idx].last() else {
                    return false;
                };
                if card_index + 1 != self.foundations[f_idx].len() {
                    return false;
                }
                vec![top]
            }
            SolPile::Tableau(col) => {
                if col >= 7 || card_index >= self.tableau[col].len() {
                    return false;
                }
                if !self.tableau[col][card_index].face_up {
                    return false;
                }
                self.tableau[col][card_index..].to_vec()
            }
        };

        if moving.is_empty() {
            return false;
        }
        let lead = moving[0];

        // Validate destination legality.
        match to {
            SolPile::Stock | SolPile::Waste => return false,
            SolPile::Foundation(f_idx) => {
                if moving.len() != 1 || !self.can_move_to_foundation(lead, f_idx) {
                    return false;
                }
            }
            SolPile::Tableau(col) => {
                if !self.can_move_to_tableau(lead, col) {
                    return false;
                }
            }
        }

        self.save_undo_snapshot();
        self.game_started = true;
        self.selection = None;

        // Remove from source pile.
        let mut flipped_tableau_card = false;
        match from {
            SolPile::Waste => {
                self.waste.pop();
                if self.waste_visible_count > 1 {
                    self.waste_visible_count -= 1;
                } else if self.waste.is_empty() {
                    self.waste_visible_count = 0;
                } else {
                    self.waste_visible_count = 1;
                }
            }
            SolPile::Foundation(f_idx) => {
                self.foundations[f_idx].pop();
            }
            SolPile::Tableau(col) => {
                self.tableau[col].truncate(card_index);
                if let Some(new_top) = self.tableau[col].last_mut() {
                    if !new_top.face_up {
                        new_top.face_up = true;
                        flipped_tableau_card = true;
                    }
                }
            }
            SolPile::Stock => unreachable!(),
        }

        // Push to destination pile.
        match to {
            SolPile::Foundation(f_idx) => {
                self.foundations[f_idx].push(lead);
            }
            SolPile::Tableau(col) => {
                self.tableau[col].extend(moving);
            }
            SolPile::Stock | SolPile::Waste => unreachable!(),
        }

        // Authentic Windows Solitaire scoring rules.
        match (from, to) {
            (SolPile::Waste, SolPile::Tableau(_)) => {
                if self.scoring_mode == SolScoringMode::Standard {
                    self.adjust_score(5);
                }
            }
            (SolPile::Waste, SolPile::Foundation(_))
            | (SolPile::Tableau(_), SolPile::Foundation(_)) => match self.scoring_mode {
                SolScoringMode::Standard => self.adjust_score(10),
                SolScoringMode::Vegas => self.adjust_score(5),
                SolScoringMode::None => {}
            },
            (SolPile::Foundation(_), SolPile::Tableau(_)) => match self.scoring_mode {
                SolScoringMode::Standard => self.adjust_score(-15),
                SolScoringMode::Vegas => self.adjust_score(-5),
                SolScoringMode::None => {}
            },
            _ => {}
        }
        if flipped_tableau_card && self.scoring_mode == SolScoringMode::Standard {
            self.adjust_score(5);
        }

        self.check_victory();
        if !self.win_animation_active {
            self.refresh_status_text();
        }
        true
    }

    /// Moves the top card of `Waste` or `Tableau(col)` to a legal foundation if possible.
    pub fn auto_foundation_from(&mut self, from: SolPile) -> bool {
        if self.win_animation_active || self.active_dialog.is_some() {
            return false;
        }
        let (card_index, card) = match from {
            SolPile::Waste => match self.waste.last().copied() {
                Some(c) => (self.waste.len() - 1, c),
                None => return false,
            },
            SolPile::Tableau(col) if col < 7 => match self.tableau[col].last().copied() {
                Some(c) if c.face_up => (self.tableau[col].len() - 1, c),
                _ => return false,
            },
            _ => return false,
        };
        if let Some(f_idx) = self.find_foundation_for_card(card) {
            self.move_cards(from, card_index, SolPile::Foundation(f_idx))
        } else {
            false
        }
    }

    /// Repeatedly moves any eligible top cards from waste and tableau to foundations.
    pub fn auto_move_all_to_foundation(&mut self) -> usize {
        let mut moved = 0usize;
        loop {
            let mut progressed = false;
            if self.auto_foundation_from(SolPile::Waste) {
                moved += 1;
                progressed = true;
            }
            for col in 0..7 {
                if self.auto_foundation_from(SolPile::Tableau(col)) {
                    moved += 1;
                    progressed = true;
                }
            }
            if !progressed || self.won {
                break;
            }
        }
        moved
    }

    /// Advances the game timer by one second, applying authentic Standard timed penalties.
    pub fn tick_second(&mut self) {
        if !self.timed_game || !self.game_started || self.won || self.active_dialog.is_some() {
            return;
        }
        self.elapsed_seconds = self.elapsed_seconds.saturating_add(1);
        if self.scoring_mode == SolScoringMode::Standard && self.elapsed_seconds % 10 == 0 {
            self.adjust_score(-2);
        }
        self.refresh_status_text();
    }

    fn check_victory(&mut self) {
        if self.foundations.iter().all(|f| f.len() == 13) {
            self.trigger_victory();
        }
    }

    fn trigger_victory(&mut self) {
        if self.won {
            return;
        }
        self.won = true;
        self.win_animation_active = true;
        self.selection = None;
        self.drag = None;
        self.undo_available = false;
        self.undo_snapshot = None;
        if self.scoring_mode == SolScoringMode::Standard
            && self.timed_game
            && self.elapsed_seconds >= 30
        {
            self.time_bonus = (700_000 / self.elapsed_seconds) as i32;
            self.score += self.time_bonus;
        }
        self.cascade_active = None;
        self.cascade_trails.clear();
        self.cascade_cards_launched = 0;
        self.cascade_next_foundation = 0;
        self.status_text = load_string(106)
            .unwrap_or("Press Esc or a mouse button to stop...")
            .to_string();
    }

    /// Stops the victory cascade animation and shows the "Deal Again?" prompt.
    pub fn stop_victory_cascade(&mut self) {
        if self.win_animation_active {
            self.win_animation_active = false;
            self.cascade_active = None;
            self.status_text = load_string(104).unwrap_or("Deal Again?").to_string();
        }
    }

    fn next_cascade_rand(&mut self) -> u32 {
        self.cascade_rng = self
            .cascade_rng
            .wrapping_mul(214_013)
            .wrapping_add(2_531_011);
        (self.cascade_rng >> 16) & 0x7FFF
    }

    /// Advances the classic bouncing-card victory cascade by one frame.
    pub fn step_victory_cascade(&mut self, width: u32, height: u32) -> bool {
        if !self.win_animation_active {
            return false;
        }
        let layout = Self::compute_layout(width, height, self.status_bar_visible);

        // Launch the next foundation card if none is airborne.
        if self.cascade_active.is_none() {
            let mut launched = None;
            for _ in 0..4 {
                let f_idx = self.cascade_next_foundation % 4;
                self.cascade_next_foundation = (self.cascade_next_foundation + 1) % 4;
                if let Some(card) = self.foundations[f_idx].pop() {
                    let rect = layout.foundation_rects[f_idx];
                    let r1 = self.next_cascade_rand();
                    let r2 = self.next_cascade_rand();
                    let mut vx = ((r1 % 9) as i32 - 4) as f32 * 1.4;
                    if vx.abs() < 1.8 {
                        vx = if (r1 & 1) == 0 { -3.2 } else { 3.2 };
                    }
                    let vy = -((r2 % 6) as f32 * 1.2 + 2.0);
                    launched = Some(SolCascadeCard {
                        x: rect.x as f32,
                        y: rect.y as f32,
                        vx,
                        vy,
                        card,
                    });
                    self.cascade_cards_launched += 1;
                    break;
                }
            }
            if let Some(card) = launched {
                self.cascade_active = Some(card);
            } else {
                self.stop_victory_cascade();
                return false;
            }
        }

        if let Some(mut active) = self.cascade_active {
            // Leave a trail stamp at the current position.
            if self.cascade_trails.len() >= MAX_CASCADE_TRAILS {
                self.cascade_trails.remove(0);
            }
            self.cascade_trails.push(SolCascadeStamp {
                x: active.x.round() as i32,
                y: active.y.round() as i32,
                card: active.card,
            });

            // Classic Solitaire gravity + floor bounce physics.
            active.vy += 0.55;
            active.x += active.vx;
            active.y += active.vy;

            let floor_y = (layout.play_height - layout.card_h).max(0) as f32;
            if active.y >= floor_y {
                active.y = floor_y;
                active.vy = -active.vy.abs() * 0.82;
                if active.vy.abs() < 1.2 {
                    active.vy = -3.0;
                }
            }

            if active.x + (layout.card_w as f32) < 0.0 || active.x > layout.width as f32 {
                self.cascade_active = None;
            } else {
                self.cascade_active = Some(active);
            }
        }
        true
    }

    /// Computes responsive card and pile geometry for the given client dimensions.
    pub fn compute_layout(width: u32, height: u32, status_bar_visible: bool) -> SolLayout {
        let w = (width as i32).max(160);
        let h = (height as i32).max(120);
        let status_bar_h = if status_bar_visible { 20 } else { 0 };
        let play_height = (h - status_bar_h).max(100);

        let margin_x = (w / 42).clamp(6, 16);
        let col_gap = (w / 56).clamp(4, 14);
        let card_w = ((w - margin_x * 2 - col_gap * 6) / 7).clamp(18, 71);
        let card_h = ((card_w * 96) / 71).clamp(26, 96);
        let total_w = card_w * 7 + col_gap * 6;
        let start_x = ((w - total_w) / 2).max(4);
        let top_y = (play_height / 36).clamp(6, 14);
        let tableau_y = top_y + card_h + (play_height / 32).clamp(8, 18);
        let face_down_dy = (card_h / 20).clamp(3, 6);
        let face_up_dy = (card_h / 5).clamp(10, 18);
        let waste_fan_dx = (card_w / 5).clamp(8, 16);

        let col_x = |col: usize| -> i32 { start_x + (col as i32) * (card_w + col_gap) };
        let stock_rect = PxRect {
            x: col_x(0),
            y: top_y,
            w: card_w,
            h: card_h,
        };
        let waste_rect = PxRect {
            x: col_x(1),
            y: top_y,
            w: card_w,
            h: card_h,
        };
        let foundation_rects = std::array::from_fn(|i| PxRect {
            x: col_x(3 + i),
            y: top_y,
            w: card_w,
            h: card_h,
        });
        let tableau_rects = std::array::from_fn(|i| PxRect {
            x: col_x(i),
            y: tableau_y,
            w: card_w,
            h: card_h,
        });

        SolLayout {
            width: w,
            height: h,
            status_bar_h,
            play_height,
            card_w,
            card_h,
            col_gap,
            margin_x: start_x,
            top_y,
            tableau_y,
            face_down_dy,
            face_up_dy,
            waste_fan_dx,
            stock_rect,
            waste_rect,
            foundation_rects,
            tableau_rects,
        }
    }

    fn waste_top_rect(&self, layout: &SolLayout) -> PxRect {
        let fan_count = if self.draw_count == 1 {
            1
        } else {
            self.waste_visible_count.min(self.waste.len()).clamp(1, 3)
        };
        let offset = (fan_count.saturating_sub(1) as i32) * layout.waste_fan_dx;
        PxRect {
            x: layout.waste_rect.x + offset,
            y: layout.waste_rect.y,
            w: layout.card_w,
            h: layout.card_h,
        }
    }

    fn tableau_card_rect(&self, layout: &SolLayout, col: usize, idx: usize) -> PxRect {
        let base = layout.tableau_rects[col];
        let mut y = base.y;
        for card in self.tableau[col].iter().take(idx) {
            y += if card.face_up {
                layout.face_up_dy
            } else {
                layout.face_down_dy
            };
        }
        PxRect {
            x: base.x,
            y,
            w: layout.card_w,
            h: layout.card_h,
        }
    }

    /// Hit-tests client coordinates `(x, y)` against piles and cards.
    pub fn hit_test(
        &self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    ) -> Option<(SolPile, usize, PxRect)> {
        let layout = Self::compute_layout(width, height, self.status_bar_visible);
        if point_in_rect(x, y, layout.stock_rect) {
            return Some((SolPile::Stock, 0, layout.stock_rect));
        }
        let waste_top = self.waste_top_rect(&layout);
        if !self.waste.is_empty() && point_in_rect(x, y, waste_top) {
            return Some((SolPile::Waste, self.waste.len() - 1, waste_top));
        }
        for (f_idx, &rect) in layout.foundation_rects.iter().enumerate() {
            if point_in_rect(x, y, rect) {
                let idx = self.foundations[f_idx].len().saturating_sub(1);
                return Some((SolPile::Foundation(f_idx), idx, rect));
            }
        }
        for col in 0..7 {
            let cards = &self.tableau[col];
            if cards.is_empty() {
                if point_in_rect(x, y, layout.tableau_rects[col]) {
                    return Some((SolPile::Tableau(col), 0, layout.tableau_rects[col]));
                }
            } else {
                for idx in (0..cards.len()).rev() {
                    let rect = self.tableau_card_rect(&layout, col, idx);
                    if point_in_rect(x, y, rect) {
                        return Some((SolPile::Tableau(col), idx, rect));
                    }
                }
            }
        }
        None
    }

    fn hit_test_drop_target(
        &self,
        card_rect: PxRect,
        width: u32,
        height: u32,
    ) -> Option<SolPile> {
        let layout = Self::compute_layout(width, height, self.status_bar_visible);
        let mut best: Option<(SolPile, i32)> = None;

        for (f_idx, &rect) in layout.foundation_rects.iter().enumerate() {
            let area = rect_overlap_area(card_rect, rect);
            if area > 0 && best.map_or(true, |(_, b)| area > b) {
                best = Some((SolPile::Foundation(f_idx), area));
            }
        }
        for col in 0..7 {
            let target_rect = if self.tableau[col].is_empty() {
                layout.tableau_rects[col]
            } else {
                self.tableau_card_rect(&layout, col, self.tableau[col].len() - 1)
            };
            let area = rect_overlap_area(card_rect, target_rect);
            if area > 0 && best.map_or(true, |(_, b)| area > b) {
                best = Some((SolPile::Tableau(col), area));
            }
        }
        best.map(|(pile, _)| pile)
    }

    /// Handles left mouse button press on the Solitaire playfield.
    pub fn on_mouse_down(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.active_dialog.is_some() {
            return false;
        }
        if self.win_animation_active {
            self.stop_victory_cascade();
            return true;
        }
        let Some((pile, idx, rect)) = self.hit_test(x, y, width, height) else {
            self.selection = None;
            return false;
        };

        if pile == SolPile::Stock {
            return self.draw_from_stock();
        }

        // If a card is already selected, clicking another pile tries to move there.
        if let Some(sel) = self.selection {
            if sel.pile != pile && self.move_cards(sel.pile, sel.card_index, pile) {
                return true;
            }
        }

        // Begin a potential drag on movable face-up cards.
        let cards = match pile {
            SolPile::Waste => self.waste.last().copied().map(|c| vec![c]),
            SolPile::Foundation(f_idx) => self.foundations[f_idx].last().copied().map(|c| vec![c]),
            SolPile::Tableau(col) => {
                if idx < self.tableau[col].len() && self.tableau[col][idx].face_up {
                    Some(self.tableau[col][idx..].to_vec())
                } else {
                    None
                }
            }
            SolPile::Stock => None,
        };

        if let Some(cards) = cards {
            self.drag = Some(SolDragState {
                from: pile,
                card_index: idx,
                cards,
                start_x: x,
                start_y: y,
                cur_x: x,
                cur_y: y,
                grab_dx: x - rect.x,
                grab_dy: y - rect.y,
                moved: false,
            });
            true
        } else {
            self.selection = None;
            false
        }
    }

    /// Handles pointer motion during an active card drag.
    pub fn on_mouse_move(&mut self, x: i32, y: i32) -> bool {
        let Some(drag) = &mut self.drag else {
            return false;
        };
        drag.cur_x = x;
        drag.cur_y = y;
        if (x - drag.start_x).abs() >= 4 || (y - drag.start_y).abs() >= 4 {
            drag.moved = true;
        }
        true
    }

    /// Handles left mouse button release: completes drag-drop or toggles click selection.
    pub fn on_mouse_up(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let Some(mut drag) = self.drag.take() else {
            return false;
        };
        drag.cur_x = x;
        drag.cur_y = y;

        if drag.moved {
            let layout = Self::compute_layout(width, height, self.status_bar_visible);
            let card_rect = PxRect {
                x: drag.cur_x - drag.grab_dx,
                y: drag.cur_y - drag.grab_dy,
                w: layout.card_w,
                h: layout.card_h,
            };
            if let Some(target) = self.hit_test_drop_target(card_rect, width, height) {
                if self.move_cards(drag.from, drag.card_index, target) {
                    return true;
                }
            }
            // Snap back on invalid drop.
            self.selection = None;
            return false;
        }

        // Minimal movement: treat as click-to-select / toggle selection.
        let clicked = SolSelection {
            pile: drag.from,
            card_index: drag.card_index,
        };
        if self.selection == Some(clicked) {
            self.selection = None;
        } else {
            self.selection = Some(clicked);
        }
        true
    }

    /// Handles left double-click: automatically moves eligible top card to its foundation.
    pub fn on_double_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.active_dialog.is_some() {
            return false;
        }
        if self.win_animation_active {
            self.stop_victory_cascade();
            return true;
        }
        self.drag = None;
        self.selection = None;
        let Some((pile, idx, _)) = self.hit_test(x, y, width, height) else {
            return false;
        };
        match pile {
            SolPile::Waste => self.auto_foundation_from(SolPile::Waste),
            SolPile::Tableau(col) if col < 7 && idx + 1 == self.tableau[col].len() => {
                self.auto_foundation_from(SolPile::Tableau(col))
            }
            _ => false,
        }
    }

    /// Handles right-click: auto-moves eligible cards to foundations (classic Windows behavior).
    pub fn on_right_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.active_dialog.is_some() {
            return false;
        }
        if self.win_animation_active {
            self.stop_victory_cascade();
            return true;
        }
        self.drag = None;
        self.selection = None;
        if let Some((pile, _, _)) = self.hit_test(x, y, width, height) {
            if matches!(pile, SolPile::Waste | SolPile::Tableau(_))
                && self.auto_foundation_from(pile)
            {
                return true;
            }
        }
        self.auto_move_all_to_foundation() > 0
    }

    /// Handles keyboard input on the Solitaire main window.
    pub fn on_key_down(&mut self, vk: u32) -> bool {
        if vk == VK_ESCAPE && self.win_animation_active {
            self.stop_victory_cascade();
            return true;
        }
        if vk == VK_F2 && !self.win_animation_active {
            return self.wm_command(IDM_DEAL);
        }
        false
    }

    /// Renders either the active modal dialog or the full Solitaire green felt table to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let mut canvas = SolCanvas::new(w, h, [0x00, 0x80, 0x00, 0xFF]);
        let layout = Self::compute_layout(width, height, self.status_bar_visible);

        // 1. Stock pile.
        if !self.stock.is_empty() {
            canvas.draw_card_back(layout.stock_rect, self.card_back);
        } else {
            canvas.draw_empty_stock_slot(layout.stock_rect, self.can_recycle_stock());
        }

        // 2. Waste pile (fanned in Draw-3 mode).
        if !self.waste.is_empty() {
            let show_count = if self.draw_count == 1 {
                1
            } else {
                self.waste_visible_count.min(self.waste.len()).clamp(1, 3)
            };
            let start = self.waste.len() - show_count;
            let hide_top_for_drag = !self.outline_drag
                && self
                    .drag
                    .as_ref()
                    .is_some_and(|d| d.moved && d.from == SolPile::Waste);
            for (slot, (idx, &card)) in self.waste[start..].iter().enumerate().map(|(s, c)| (s, (start + s, c))) {
                if hide_top_for_drag && idx + 1 == self.waste.len() {
                    continue;
                }
                let rect = PxRect {
                    x: layout.waste_rect.x + (slot as i32) * layout.waste_fan_dx,
                    y: layout.waste_rect.y,
                    w: layout.card_w,
                    h: layout.card_h,
                };
                let selected = self.selection == Some(SolSelection {
                    pile: SolPile::Waste,
                    card_index: idx,
                });
                canvas.draw_card_face(rect, card, selected);
            }
        }

        // 3. Four foundation piles.
        for (f_idx, &rect) in layout.foundation_rects.iter().enumerate() {
            let hide_top_for_drag = !self.outline_drag
                && self
                    .drag
                    .as_ref()
                    .is_some_and(|d| d.moved && d.from == SolPile::Foundation(f_idx));
            let visible_len = if hide_top_for_drag {
                self.foundations[f_idx].len().saturating_sub(1)
            } else {
                self.foundations[f_idx].len()
            };
            if visible_len == 0 {
                canvas.draw_empty_foundation_slot(rect);
            } else {
                let top = self.foundations[f_idx][visible_len - 1];
                let selected = self.selection == Some(SolSelection {
                    pile: SolPile::Foundation(f_idx),
                    card_index: visible_len - 1,
                });
                canvas.draw_card_face(rect, top, selected);
            }
        }

        // 4. Seven tableau columns.
        for col in 0..7 {
            let cards = &self.tableau[col];
            let drag_cut = if !self.outline_drag {
                self.drag.as_ref().and_then(|d| {
                    if d.moved && d.from == SolPile::Tableau(col) {
                        Some(d.card_index)
                    } else {
                        None
                    }
                })
            } else {
                None
            };
            let visible_len = drag_cut.unwrap_or(cards.len()).min(cards.len());
            if visible_len == 0 {
                canvas.draw_empty_tableau_slot(layout.tableau_rects[col]);
            } else {
                for (idx, &card) in cards[..visible_len].iter().enumerate() {
                    let rect = self.tableau_card_rect(&layout, col, idx);
                    if card.face_up {
                        let selected = self.selection.is_some_and(|sel| {
                            sel.pile == SolPile::Tableau(col) && idx >= sel.card_index
                        });
                        canvas.draw_card_face(rect, card, selected);
                    } else {
                        canvas.draw_card_back(rect, self.card_back);
                    }
                }
            }
        }

        // 5. Active drag overlay (full cards or classic outline drag).
        if let Some(drag) = &self.drag {
            if drag.moved {
                let base_x = drag.cur_x - drag.grab_dx;
                let base_y = drag.cur_y - drag.grab_dy;
                if self.outline_drag {
                    let stack_h = layout.card_h
                        + (drag.cards.len().saturating_sub(1) as i32) * layout.face_up_dy;
                    canvas.draw_dashed_rect(
                        PxRect {
                            x: base_x,
                            y: base_y,
                            w: layout.card_w,
                            h: stack_h,
                        },
                        [0xFF, 0xFF, 0xFF, 0xFF],
                    );
                } else {
                    for (i, &card) in drag.cards.iter().enumerate() {
                        let rect = PxRect {
                            x: base_x,
                            y: base_y + (i as i32) * layout.face_up_dy,
                            w: layout.card_w,
                            h: layout.card_h,
                        };
                        canvas.draw_card_face(rect, card, false);
                    }
                }
            }
        }

        // 6. Victory cascade trails and airborne card.
        if self.win_animation_active || !self.cascade_trails.is_empty() {
            for stamp in &self.cascade_trails {
                let rect = PxRect {
                    x: stamp.x,
                    y: stamp.y,
                    w: layout.card_w,
                    h: layout.card_h,
                };
                canvas.draw_card_face(rect, stamp.card, false);
            }
            if let Some(active) = &self.cascade_active {
                let rect = PxRect {
                    x: active.x.round() as i32,
                    y: active.y.round() as i32,
                    w: layout.card_w,
                    h: layout.card_h,
                };
                canvas.draw_card_face(rect, active.card, false);
            }
        }

        // 7. Bottom status bar.
        if self.status_bar_visible && layout.status_bar_h > 0 {
            let bar_y = layout.height - layout.status_bar_h;
            canvas.fill_rect(
                PxRect {
                    x: 0,
                    y: bar_y,
                    w: layout.width,
                    h: layout.status_bar_h,
                },
                [0xFF, 0xFF, 0xFF, 0xFF],
            );
            canvas.fill_rect(
                PxRect {
                    x: 0,
                    y: bar_y,
                    w: layout.width,
                    h: 1,
                },
                [0x00, 0x00, 0x00, 0xFF],
            );
            canvas.draw_text(8, bar_y + 6, &self.status_text, [0x00, 0x00, 0x00, 0xFF]);
        }

        canvas.pixels
    }
}

fn point_in_rect(x: i32, y: i32, r: PxRect) -> bool {
    x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h
}

fn rect_overlap_area(a: PxRect, b: PxRect) -> i32 {
    let x0 = a.x.max(b.x);
    let y0 = a.y.max(b.y);
    let x1 = (a.x + a.w).min(b.x + b.w);
    let y1 = (a.y + a.h).min(b.y + b.h);
    if x1 > x0 && y1 > y0 {
        (x1 - x0) * (y1 - y0)
    } else {
        0
    }
}

struct SolCanvas {
    w: usize,
    h: usize,
    pixels: Vec<u8>,
}

impl SolCanvas {
    fn new(w: usize, h: usize, bg: [u8; 4]) -> Self {
        let mut pixels = vec![0u8; w * h * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }
        Self { w, h, pixels }
    }

    fn set_px(&mut self, x: i32, y: i32, color: [u8; 4]) {
        if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 {
            return;
        }
        let off = ((y as usize) * self.w + (x as usize)) * 4;
        self.pixels[off..off + 4].copy_from_slice(&color);
    }

    fn fill_rect(&mut self, r: PxRect, color: [u8; 4]) {
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = (r.x + r.w).min(self.w as i32);
        let y1 = (r.y + r.h).min(self.h as i32);
        if x0 >= x1 || y0 >= y1 {
            return;
        }
        for y in y0..y1 {
            let row_start = (y as usize) * self.w;
            for x in x0..x1 {
                let off = (row_start + (x as usize)) * 4;
                self.pixels[off..off + 4].copy_from_slice(&color);
            }
        }
    }

    fn stroke_rect(&mut self, r: PxRect, color: [u8; 4]) {
        if r.w <= 0 || r.h <= 0 {
            return;
        }
        for x in r.x..(r.x + r.w) {
            self.set_px(x, r.y, color);
            self.set_px(x, r.y + r.h - 1, color);
        }
        for y in r.y..(r.y + r.h) {
            self.set_px(r.x, y, color);
            self.set_px(r.x + r.w - 1, y, color);
        }
    }

    fn draw_dashed_rect(&mut self, r: PxRect, color: [u8; 4]) {
        if r.w <= 0 || r.h <= 0 {
            return;
        }
        for x in r.x..(r.x + r.w) {
            if ((x - r.x) / 3) % 2 == 0 {
                self.set_px(x, r.y, color);
                self.set_px(x, r.y + r.h - 1, color);
            }
        }
        for y in r.y..(r.y + r.h) {
            if ((y - r.y) / 3) % 2 == 0 {
                self.set_px(r.x, y, color);
                self.set_px(r.x + r.w - 1, y, color);
            }
        }
    }

    fn draw_card_frame(&mut self, r: PxRect, fill: [u8; 4], border: [u8; 4]) {
        if r.w < 4 || r.h < 4 {
            self.fill_rect(r, fill);
            return;
        }
        if r.w >= 24 && r.h >= 30 {
            // Subtle 2px rounded-corner card body with 1px crisp border (cards.dll style).
            self.fill_rect(
                PxRect {
                    x: r.x + 2,
                    y: r.y + 1,
                    w: r.w - 4,
                    h: r.h - 2,
                },
                fill,
            );
            self.fill_rect(
                PxRect {
                    x: r.x + 1,
                    y: r.y + 2,
                    w: r.w - 2,
                    h: r.h - 4,
                },
                fill,
            );
            for x in (r.x + 2)..(r.x + r.w - 2) {
                self.set_px(x, r.y, border);
                self.set_px(x, r.y + r.h - 1, border);
            }
            for y in (r.y + 2)..(r.y + r.h - 2) {
                self.set_px(r.x, y, border);
                self.set_px(r.x + r.w - 1, y, border);
            }
            self.set_px(r.x + 1, r.y + 1, border);
            self.set_px(r.x + r.w - 2, r.y + 1, border);
            self.set_px(r.x + 1, r.y + r.h - 2, border);
            self.set_px(r.x + r.w - 2, r.y + r.h - 2, border);
            return;
        }
        // Compact 1px rounded-corner card body for small viewports.
        self.fill_rect(
            PxRect {
                x: r.x + 1,
                y: r.y + 1,
                w: r.w - 2,
                h: r.h - 2,
            },
            fill,
        );
        for x in (r.x + 1)..(r.x + r.w - 1) {
            self.set_px(x, r.y, border);
            self.set_px(x, r.y + r.h - 1, border);
        }
        for y in (r.y + 1)..(r.y + r.h - 1) {
            self.set_px(r.x, y, border);
            self.set_px(r.x + r.w - 1, y, border);
        }
    }

    fn draw_empty_stock_slot(&mut self, r: PxRect, can_recycle: bool) {
        self.stroke_rect(r, [0x00, 0x58, 0x00, 0xFF]);
        let cx = r.x + r.w / 2;
        let cy = r.y + r.h / 2;
        let rad = (r.w.min(r.h) / 4).max(4);
        if can_recycle {
            // Classic green recycle circle.
            let ring_color = [0x00, 0xC0, 0x00, 0xFF];
            for dy in -rad..=rad {
                for dx in -rad..=rad {
                    let d2 = dx * dx + dy * dy;
                    if d2 <= rad * rad && d2 >= (rad - 3).max(1) * (rad - 3).max(1) {
                        self.set_px(cx + dx, cy + dy, ring_color);
                    }
                }
            }
        } else {
            // Classic red X when no more passes remain (Vegas limit reached).
            let x_color = [0xCC, 0x00, 0x00, 0xFF];
            for i in -rad..=rad {
                for t in -1..=1 {
                    self.set_px(cx + i + t, cy + i, x_color);
                    self.set_px(cx + i + t, cy - i, x_color);
                }
            }
        }
    }

    fn draw_empty_foundation_slot(&mut self, r: PxRect) {
        self.fill_rect(r, [0x00, 0x6E, 0x00, 0xFF]);
        self.stroke_rect(r, [0x00, 0x48, 0x00, 0xFF]);
        self.draw_text(
            r.x + (r.w - 5) / 2,
            r.y + (r.h - 7) / 2,
            "A",
            [0x00, 0xA8, 0x00, 0xFF],
        );
    }

    fn draw_empty_tableau_slot(&mut self, r: PxRect) {
        self.stroke_rect(r, [0x00, 0x60, 0x00, 0xFF]);
    }

    fn draw_card_back(&mut self, r: PxRect, back_id: u32) {
        self.draw_card_frame(r, [0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF]);
        let (primary, border_dark, lattice, node) = match back_id {
            54 => (
                [0x0E, 0x3A, 0x9C, 0xFF],
                [0x06, 0x20, 0x68, 0xFF],
                [0xC0, 0xDC, 0xFF, 0xFF],
                [0xFF, 0xFF, 0xFF, 0xFF],
            ),
            55 => (
                [0x8C, 0x18, 0x20, 0xFF],
                [0x54, 0x0A, 0x10, 0xFF],
                [0xF4, 0xB8, 0xBE, 0xFF],
                [0xFF, 0xF0, 0xF0, 0xFF],
            ),
            56 => (
                [0x14, 0x60, 0x30, 0xFF],
                [0x0A, 0x3A, 0x1A, 0xFF],
                [0xA8, 0xE4, 0xB8, 0xFF],
                [0xF0, 0xFF, 0xF2, 0xFF],
            ),
            57 => (
                [0x58, 0x20, 0x80, 0xFF],
                [0x34, 0x10, 0x52, 0xFF],
                [0xD0, 0xB0, 0xF0, 0xFF],
                [0xFA, 0xF0, 0xFF, 0xFF],
            ),
            58 => (
                [0x00, 0x64, 0x84, 0xFF],
                [0x00, 0x3C, 0x54, 0xFF],
                [0xA8, 0xE6, 0xF8, 0xFF],
                [0xF0, 0xFC, 0xFF, 0xFF],
            ),
            59 => (
                [0x98, 0x48, 0x10, 0xFF],
                [0x5E, 0x28, 0x06, 0xFF],
                [0xF4, 0xC4, 0x88, 0xFF],
                [0xFF, 0xF4, 0xE0, 0xFF],
            ),
            60 => (
                [0x20, 0x48, 0x78, 0xFF],
                [0x10, 0x28, 0x48, 0xFF],
                [0xC8, 0xDC, 0xF4, 0xFF],
                [0xFF, 0xFF, 0xFF, 0xFF],
            ),
            61 => (
                [0x78, 0x18, 0x58, 0xFF],
                [0x48, 0x0A, 0x34, 0xFF],
                [0xEC, 0xA8, 0xD4, 0xFF],
                [0xFF, 0xF0, 0xFA, 0xFF],
            ),
            62 => (
                [0x30, 0x30, 0x68, 0xFF],
                [0x1A, 0x1A, 0x40, 0xFF],
                [0xF0, 0xD4, 0x68, 0xFF],
                [0xFF, 0xF6, 0xC8, 0xFF],
            ),
            63 => (
                [0x18, 0x50, 0x50, 0xFF],
                [0x0C, 0x30, 0x30, 0xFF],
                [0xA8, 0xE4, 0xDC, 0xFF],
                [0xF0, 0xFF, 0xFC, 0xFF],
            ),
            64 => (
                [0x60, 0x28, 0x18, 0xFF],
                [0x3C, 0x16, 0x0C, 0xFF],
                [0xE4, 0xB8, 0x94, 0xFF],
                [0xFF, 0xF0, 0xE2, 0xFF],
            ),
            _ => (
                [0x20, 0x28, 0x38, 0xFF],
                [0x10, 0x14, 0x20, 0xFF],
                [0xB0, 0xC8, 0xE8, 0xFF],
                [0xF0, 0xF6, 0xFF, 0xFF],
            ),
        };
        let pad = if r.w >= 28 && r.h >= 36 { 3 } else { 2 };
        let inner = PxRect {
            x: r.x + pad,
            y: r.y + pad,
            w: (r.w - pad * 2).max(0),
            h: (r.h - pad * 2).max(0),
        };
        if inner.w <= 0 || inner.h <= 0 {
            return;
        }
        self.fill_rect(inner, primary);
        let step = if inner.w >= 24 { 6 } else { 4 };
        let pat_x0 = inner.x + 1;
        let pat_y0 = inner.y + 1;
        let pat_x1 = inner.x + inner.w - 1;
        let pat_y1 = inner.y + inner.h - 1;
        for y in pat_y0..pat_y1 {
            let ly = y - inner.y;
            for x in pat_x0..pat_x1 {
                let lx = x - inner.x;
                let d1 = (lx + ly).rem_euclid(step);
                let d2 = (lx - ly).rem_euclid(step);
                if d1 == 0 && d2 == 0 {
                    self.set_px(x, y, node);
                } else if (d1 == 0 && (d2 == 1 || d2 == step - 1))
                    || (d2 == 0 && (d1 == 1 || d1 == step - 1))
                {
                    self.set_px(x, y, node);
                } else if d1 == 0 || d2 == 0 {
                    self.set_px(x, y, lattice);
                }
            }
        }
        self.stroke_rect(inner, border_dark);
        if inner.w >= 10 && inner.h >= 10 {
            self.stroke_rect(
                PxRect {
                    x: inner.x + 2,
                    y: inner.y + 2,
                    w: inner.w - 4,
                    h: inner.h - 4,
                },
                lattice,
            );
        }
    }

    fn draw_card_face(&mut self, r: PxRect, card: SolCard, selected: bool) {
        let fill = if selected {
            [0xFF, 0xFF, 0xD0, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let border = if selected {
            [0x00, 0x00, 0xCC, 0xFF]
        } else {
            [0x00, 0x00, 0x00, 0xFF]
        };
        self.draw_card_frame(r, fill, border);
        let ink = if card.is_red() {
            [0xCC, 0x11, 0x11, 0xFF]
        } else {
            [0x14, 0x14, 0x14, 0xFF]
        };

        let label = card.rank_label();
        let font_px = if r.w >= 54 {
            12.0
        } else if r.w >= 36 {
            10.0
        } else {
            9.0
        };
        let rank_style = crate::ported::text_render::TextStyle::bold(font_px);
        let label_w = crate::ported::text_render::measure_text_px(label, rank_style)
            .max((label.len() as i32) * 6);

        // Top-left corner rank and crisp suit symbol.
        self.draw_text_styled(r.x + 4, r.y + 3, label, ink, rank_style, r.x + r.w - 3);
        let tl_suit_x = r.x + 4 + label_w + 2;
        if tl_suit_x + 7 <= r.x + r.w - 3 {
            self.draw_suit_pip_7x7(tl_suit_x, r.y + 4, card.suit, ink, false);
        }

        // Bottom-right corner rank and inverted crisp suit symbol.
        if r.w >= 38 && r.h >= 48 {
            let br_rank_x = (r.x + r.w - 4 - label_w).max(r.x + 4);
            let br_rank_y = r.y + r.h - (font_px as i32) - 3;
            self.draw_text_styled(br_rank_x, br_rank_y, label, ink, rank_style, r.x + r.w - 2);
            let br_suit_x = br_rank_x - 9;
            if br_suit_x >= r.x + 4 {
                self.draw_suit_pip_7x7(br_suit_x, br_rank_y + 1, card.suit, ink, true);
            }
        }

        // Center artwork: royal face-card inner frame for J/Q/K or crisp vector suit emblem.
        if card.rank >= 11 && r.w >= 44 && r.h >= 62 {
            self.draw_face_card_frame(r, card, ink);
        } else if r.w >= 28 && r.h >= 38 {
            let cx = r.x + r.w / 2;
            let cy = r.y + r.h / 2;
            let (half_w, half_h) = if card.rank == 1 {
                ((r.w * 24 / 100).clamp(6, 17), (r.h * 20 / 100).clamp(7, 19))
            } else {
                ((r.w * 19 / 100).clamp(5, 14), (r.h * 16 / 100).clamp(6, 15))
            };
            self.draw_suit_vector(cx, cy, half_w, half_h, card.suit, ink, false);
        }
    }

    fn draw_face_card_frame(&mut self, r: PxRect, card: SolCard, ink: [u8; 4]) {
        let inset_x = (r.w / 6).clamp(8, 11);
        let inset_y = (r.h / 5).clamp(16, 19);
        let box_rect = PxRect {
            x: r.x + inset_x,
            y: r.y + inset_y,
            w: (r.w - inset_x * 2).max(12),
            h: (r.h - inset_y * 2).max(16),
        };
        let frame_color = if card.is_red() {
            [0xB8, 0x1D, 0x24, 0xFF]
        } else {
            [0x1B, 0x4B, 0x9C, 0xFF]
        };
        let gold = [0xD4, 0xA0, 0x17, 0xFF];
        let gold_dark = [0x8A, 0x62, 0x08, 0xFF];
        let cream = [0xFF, 0xFD, 0xEE, 0xFF];

        self.fill_rect(box_rect, cream);
        self.stroke_rect(box_rect, frame_color);
        if box_rect.w >= 10 && box_rect.h >= 12 {
            self.stroke_rect(
                PxRect {
                    x: box_rect.x + 2,
                    y: box_rect.y + 2,
                    w: box_rect.w - 4,
                    h: box_rect.h - 4,
                },
                gold,
            );
        }

        // Royal crown accent near top of inner frame.
        let cx = box_rect.x + box_rect.w / 2;
        if box_rect.w >= 26 && box_rect.h >= 34 {
            let crown_y = box_rect.y + 6;
            let crown_w = 13;
            let x0 = cx - crown_w / 2;
            // Base band of the crown.
            self.fill_rect(
                PxRect {
                    x: x0,
                    y: crown_y + 4,
                    w: crown_w,
                    h: 3,
                },
                gold,
            );
            self.fill_rect(
                PxRect {
                    x: x0,
                    y: crown_y + 6,
                    w: crown_w,
                    h: 1,
                },
                gold_dark,
            );
            // Crown peaks (3-point for King, 2-arch for Queen, chevron for Jack).
            match card.rank {
                13 => {
                    for dx in [0, 6, 12] {
                        self.fill_rect(PxRect { x: x0 + dx, y: crown_y, w: 1, h: 4 }, gold_dark);
                    }
                    self.fill_rect(PxRect { x: x0 + 1, y: crown_y + 2, w: 4, h: 2 }, gold);
                    self.fill_rect(PxRect { x: x0 + 8, y: crown_y + 2, w: 4, h: 2 }, gold);
                    self.fill_rect(PxRect { x: x0 + 5, y: crown_y + 1, w: 3, h: 3 }, gold);
                }
                12 => {
                    self.fill_rect(PxRect { x: x0 + 1, y: crown_y + 1, w: 3, h: 3 }, gold);
                    self.fill_rect(PxRect { x: x0 + 5, y: crown_y, w: 3, h: 4 }, gold);
                    self.fill_rect(PxRect { x: x0 + 9, y: crown_y + 1, w: 3, h: 3 }, gold);
                }
                _ => {
                    self.fill_rect(PxRect { x: x0 + 2, y: crown_y + 2, w: 9, h: 2 }, gold);
                    self.fill_rect(PxRect { x: x0 + 4, y: crown_y + 1, w: 5, h: 1 }, gold_dark);
                }
            }
        }

        // Centered vector suit emblem inside the court frame.
        let emblem_cy = box_rect.y + box_rect.h / 2 + 4;
        let half_w = (box_rect.w * 26 / 100).clamp(5, 11);
        let half_h = (box_rect.h * 22 / 100).clamp(5, 12);
        self.draw_suit_vector(cx, emblem_cy, half_w, half_h, card.suit, ink, false);

        // Diagonal inner corner pips for classic court-card symmetry.
        if box_rect.w >= 34 && box_rect.h >= 42 {
            self.draw_suit_pip_7x7(
                box_rect.x + box_rect.w - 11,
                box_rect.y + 4,
                card.suit,
                ink,
                false,
            );
            self.draw_suit_pip_7x7(
                box_rect.x + 4,
                box_rect.y + box_rect.h - 11,
                card.suit,
                ink,
                true,
            );
        }
    }

    fn draw_suit_pip_7x7(&mut self, x: i32, y: i32, suit: SolSuit, color: [u8; 4], inverted: bool) {
        let rows: [u8; 7] = match suit {
            SolSuit::Hearts => [
                0b0110110,
                0b1111111,
                0b1111111,
                0b1111111,
                0b0111110,
                0b0011100,
                0b0001000,
            ],
            SolSuit::Diamonds => [
                0b0001000,
                0b0011100,
                0b0111110,
                0b1111111,
                0b0111110,
                0b0011100,
                0b0001000,
            ],
            SolSuit::Spades => [
                0b0001000,
                0b0011100,
                0b0111110,
                0b1111111,
                0b1111111,
                0b0001000,
                0b0011100,
            ],
            SolSuit::Clubs => [
                0b0011100,
                0b0011100,
                0b1101011,
                0b1111111,
                0b1101011,
                0b0001000,
                0b0011100,
            ],
        };
        for ry in 0..7 {
            let bits = if inverted { rows[6 - ry] } else { rows[ry] };
            for rx in 0..7 {
                if (bits >> (6 - rx)) & 1 != 0 {
                    self.set_px(x + rx as i32, y + ry as i32, color);
                }
            }
        }
    }

    fn draw_suit_vector(
        &mut self,
        cx: i32,
        cy: i32,
        half_w: i32,
        half_h: i32,
        suit: SolSuit,
        color: [u8; 4],
        inverted: bool,
    ) {
        let hw = half_w.max(3) as f32;
        let hh = half_h.max(3) as f32;
        for dy in -half_h..=half_h {
            for dx in -half_w..=half_w {
                let u = (dx as f32) / hw;
                let mut v = (dy as f32) / hh;
                if inverted {
                    v = -v;
                }
                let inside = match suit {
                    SolSuit::Diamonds => (u.abs() / 0.86) + v.abs() <= 1.0,
                    SolSuit::Hearts => {
                        let left_lobe = (u + 0.44) * (u + 0.44) + (v + 0.34) * (v + 0.34) <= 0.48 * 0.48;
                        let right_lobe = (u - 0.44) * (u - 0.44) + (v + 0.34) * (v + 0.34) <= 0.48 * 0.48;
                        let lower_body = v > -0.25 && v <= 0.96 && u.abs() <= (0.96 - v) * 0.78;
                        left_lobe || right_lobe || lower_body
                    }
                    SolSuit::Spades => {
                        let upper_tip = v >= -0.96 && v <= 0.14 && u.abs() <= (v + 0.96) * 0.80;
                        let left_lobe = (u + 0.42) * (u + 0.42) + (v - 0.20) * (v - 0.20) <= 0.44 * 0.44;
                        let right_lobe = (u - 0.42) * (u - 0.42) + (v - 0.20) * (v - 0.20) <= 0.44 * 0.44;
                        let stem = v >= 0.24 && v <= 0.96 && u.abs() <= 0.12 + (v - 0.24) * 0.48;
                        upper_tip || left_lobe || right_lobe || stem
                    }
                    SolSuit::Clubs => {
                        let top_lobe = u * u + (v + 0.44) * (v + 0.44) <= 0.40 * 0.40;
                        let left_lobe = (u + 0.46) * (u + 0.46) + (v - 0.08) * (v - 0.08) <= 0.40 * 0.40;
                        let right_lobe = (u - 0.46) * (u - 0.46) + (v - 0.08) * (v - 0.08) <= 0.40 * 0.40;
                        let center = u.abs() <= 0.26 && v >= -0.20 && v <= 0.22;
                        let stem = v >= 0.20 && v <= 0.96 && u.abs() <= 0.12 + (v - 0.20) * 0.45;
                        top_lobe || left_lobe || right_lobe || center || stem
                    }
                };
                if inside {
                    self.set_px(cx + dx, cy + dy, color);
                }
            }
        }
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, color: [u8; 4]) {
        self.draw_text_styled(
            x,
            y,
            text,
            color,
            crate::ported::text_render::TextStyle::regular(11.0),
            self.w as i32,
        );
    }

    fn draw_text_styled(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        color: [u8; 4],
        style: crate::ported::text_render::TextStyle,
        max_x: i32,
    ) {
        crate::ported::text_render::draw_text_rgba32(
            &mut self.pixels,
            self.w,
            x,
            y,
            text,
            color,
            style,
            max_x.min(self.w as i32),
        );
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

    #[test]
    fn deal_produces_52_unique_cards_deterministically_by_game_number() {
        let mut a = Win2kSolRecomp::default();
        a.game_number = 777;
        a.deal_new_game(true);

        let mut b = Win2kSolRecomp::default();
        b.game_number = 777;
        b.deal_new_game(true);

        assert_eq!(a.stock, b.stock);
        assert_eq!(a.tableau, b.tableau);
        assert_eq!(a.stock.len(), 24);
        assert!(a.waste.is_empty());
        assert!(a.foundations.iter().all(|f| f.is_empty()));

        let mut seen = std::collections::HashSet::new();
        for card in &a.stock {
            assert!(!card.face_up);
            assert!(seen.insert((card.suit, card.rank)));
        }
        for (col, pile) in a.tableau.iter().enumerate() {
            assert_eq!(pile.len(), col + 1);
            for (idx, card) in pile.iter().enumerate() {
                assert_eq!(card.face_up, idx + 1 == pile.len());
                assert!(seen.insert((card.suit, card.rank)));
            }
        }
        assert_eq!(seen.len(), 52);
    }

    #[test]
    fn draw_one_and_draw_three_stock_and_recycle_rules() {
        // Draw-3 Standard mode: 24 stock cards -> 8 draws of 3 -> recycle.
        let mut sol = Win2kSolRecomp::default();
        assert_eq!(sol.draw_count, 3);
        let first_stock_order = sol.stock.clone();
        for step in 1..=8 {
            assert!(sol.draw_from_stock());
            assert_eq!(sol.waste.len(), step * 3);
            assert_eq!(sol.stock.len(), 24 - step * 3);
            assert_eq!(sol.waste_visible_count, 3);
        }
        assert!(sol.stock.is_empty());
        assert!(sol.can_recycle_stock());
        assert!(sol.draw_from_stock());
        assert_eq!(sol.stock_passes, 2);
        assert_eq!(sol.stock.len(), 24);
        assert!(sol.waste.is_empty());
        assert_eq!(sol.stock, first_stock_order);

        // Draw-3 recycle penalty applies after 3rd pass (pass 4 -> -20, clamped >= 0).
        sol.score = 50;
        sol.stock_passes = 3;
        while !sol.stock.is_empty() {
            sol.draw_from_stock();
        }
        assert!(sol.draw_from_stock());
        assert_eq!(sol.stock_passes, 4);
        assert_eq!(sol.score, 30);

        // Draw-1 Vegas mode: strictly 1 pass allowed, no recycle.
        sol.draw_count = 1;
        sol.scoring_mode = SolScoringMode::Vegas;
        sol.deal_new_game(true);
        assert_eq!(sol.score, -52);
        for step in 1..=24 {
            assert!(sol.draw_from_stock());
            assert_eq!(sol.waste.len(), step);
            assert_eq!(sol.waste_visible_count, 1);
        }
        assert!(!sol.can_recycle_stock());
        assert!(!sol.draw_from_stock());
    }

    #[test]
    fn tableau_and_foundation_rules_scoring_and_undo() {
        let mut sol = Win2kSolRecomp::default();
        sol.scoring_mode = SolScoringMode::Standard;
        sol.score = 0;
        sol.stock.clear();
        sol.waste.clear();
        for f in &mut sol.foundations {
            f.clear();
        }
        for c in &mut sol.tableau {
            c.clear();
        }

        // Set up controlled tableau and waste cards.
        sol.tableau[0].push(SolCard::new(SolSuit::Clubs, 9, false));
        sol.tableau[0].push(SolCard::new(SolSuit::Hearts, 7, true));
        sol.tableau[0].push(SolCard::new(SolSuit::Spades, 6, true));
        sol.tableau[1].push(SolCard::new(SolSuit::Clubs, 8, true));
        sol.waste.push(SolCard::new(SolSuit::Hearts, 1, true)); // Ace of Hearts
        sol.waste_visible_count = 1;

        // Illegal move: Red 7 onto empty tableau column (only King allowed).
        assert!(!sol.move_cards(SolPile::Tableau(0), 1, SolPile::Tableau(2)));

        // Legal multi-card run move: Hearts 7 + Spades 6 onto Clubs 8 -> flips Clubs 9 (+5 pts).
        assert!(sol.move_cards(SolPile::Tableau(0), 1, SolPile::Tableau(1)));
        assert_eq!(sol.tableau[0].len(), 1);
        assert!(sol.tableau[0][0].face_up);
        assert_eq!(sol.tableau[1].len(), 3);
        assert_eq!(sol.score, 5);
        assert!(sol.undo_available);

        // Undo restores the run and flips Clubs 9 back face-down and restores score to 0.
        assert!(sol.wm_command(IDM_UNDO));
        assert_eq!(sol.tableau[0].len(), 3);
        assert!(!sol.tableau[0][0].face_up);
        assert_eq!(sol.tableau[1].len(), 1);
        assert_eq!(sol.score, 0);
        assert!(!sol.undo_available);

        // Move Ace of Hearts from Waste to Foundation 0 (+10 pts).
        assert!(sol.move_cards(SolPile::Waste, 0, SolPile::Foundation(0)));
        assert_eq!(sol.foundations[0].len(), 1);
        assert_eq!(sol.score, 10);

        // Legal King on empty column, then move Ace from Foundation back to empty? No (not a King).
        sol.tableau[2].push(SolCard::new(SolSuit::Spades, 2, true));
        assert!(sol.move_cards(SolPile::Foundation(0), 0, SolPile::Tableau(2)));
        assert_eq!(sol.score, 0); // 10 - 15 clamped to 0.

        // King on empty column succeeds.
        sol.waste.push(SolCard::new(SolSuit::Diamonds, 13, true));
        sol.waste_visible_count = 1;
        assert!(sol.move_cards(SolPile::Waste, 0, SolPile::Tableau(3)));
        assert_eq!(sol.tableau[3].len(), 1);
        assert_eq!(sol.score, 5); // Waste -> Tableau = +5.
    }

    #[test]
    fn mouse_drag_click_select_and_double_click_auto_foundation() {
        let mut sol = Win2kSolRecomp::default();
        sol.stock.clear();
        sol.waste.clear();
        for f in &mut sol.foundations {
            f.clear();
        }
        for c in &mut sol.tableau {
            c.clear();
        }
        sol.waste.push(SolCard::new(SolSuit::Spades, 1, true)); // Ace of Spades
        sol.waste_visible_count = 1;
        sol.tableau[0].push(SolCard::new(SolSuit::Hearts, 10, true));
        sol.tableau[1].push(SolCard::new(SolSuit::Clubs, 9, true));

        let (w, h) = (640, 480);
        let layout = Win2kSolRecomp::compute_layout(w, h, sol.status_bar_visible);

        // Double-click Ace of Spades in waste -> auto-moves to foundation 0.
        let wx = layout.waste_rect.x + layout.card_w / 2;
        let wy = layout.waste_rect.y + layout.card_h / 2;
        assert!(sol.on_double_click(wx, wy, w, h));
        assert!(sol.waste.is_empty());
        assert_eq!(sol.foundations[0].len(), 1);
        assert_eq!(sol.score, 10);

        // Drag Clubs 9 from tableau[1] onto Hearts 10 in tableau[0].
        let src_x = layout.tableau_rects[1].x + layout.card_w / 2;
        let src_y = layout.tableau_rects[1].y + layout.card_h / 2;
        let dst_x = layout.tableau_rects[0].x + layout.card_w / 2;
        let dst_y = layout.tableau_rects[0].y + layout.card_h / 2;
        assert!(sol.on_mouse_down(src_x, src_y, w, h));
        assert!(sol.on_mouse_move(dst_x, dst_y));
        assert!(sol.drag.as_ref().unwrap().moved);
        assert!(sol.on_mouse_up(dst_x, dst_y, w, h));
        assert!(sol.tableau[1].is_empty());
        assert_eq!(sol.tableau[0].len(), 2);

        // Click-to-select + click-to-move: move 2 of Spades from tableau[2] onto Foundation 0.
        sol.tableau[2].push(SolCard::new(SolSuit::Spades, 2, true));
        let t2x = layout.tableau_rects[2].x + layout.card_w / 2;
        let t2y = layout.tableau_rects[2].y + layout.card_h / 2;
        assert!(sol.on_mouse_down(t2x, t2y, w, h));
        assert!(sol.on_mouse_up(t2x, t2y, w, h));
        assert_eq!(
            sol.selection,
            Some(SolSelection {
                pile: SolPile::Tableau(2),
                card_index: 0,
            })
        );
        let f0x = layout.foundation_rects[0].x + layout.card_w / 2;
        let f0y = layout.foundation_rects[0].y + layout.card_h / 2;
        assert!(sol.on_mouse_down(f0x, f0y, w, h));
        assert_eq!(sol.foundations[0].len(), 2);
        assert!(sol.tableau[2].is_empty());
    }

    #[test]
    fn timed_penalty_victory_bonus_cascade_physics_and_rendering() {
        let mut sol = Win2kSolRecomp::default();
        sol.scoring_mode = SolScoringMode::Standard;
        sol.timed_game = true;
        sol.score = 100;
        sol.game_started = true;

        // 30 seconds elapsed -> 3 timed penalties of -2 = -6 points.
        for _ in 0..30 {
            sol.tick_second();
        }
        assert_eq!(sol.elapsed_seconds, 30);
        assert_eq!(sol.score, 94);

        // Set up 51 cards in foundations and 1 final King on tableau[0] to win naturally.
        sol.stock.clear();
        sol.waste.clear();
        for c in &mut sol.tableau {
            c.clear();
        }
        for (f_idx, suit) in SolSuit::ALL.iter().copied().enumerate() {
            sol.foundations[f_idx].clear();
            let top_rank = if f_idx == 3 { 12 } else { 13 };
            for rank in 1..=top_rank {
                sol.foundations[f_idx].push(SolCard::new(suit, rank, true));
            }
        }
        sol.tableau[0].push(SolCard::new(SolSuit::Spades, 13, true));

        // Double-click / auto-foundation final King triggers victory + time bonus.
        assert!(sol.auto_foundation_from(SolPile::Tableau(0)));
        assert!(sol.won);
        assert!(sol.win_animation_active);
        assert_eq!(sol.time_bonus, (700_000 / 30) as i32);
        assert_eq!(sol.score, 94 + 10 + sol.time_bonus);

        // Step the victory cascade and verify bouncing card + trail stamps + RGBA32 render.
        for _ in 0..45 {
            assert!(sol.step_victory_cascade(640, 480));
        }
        assert!(sol.cascade_cards_launched >= 1);
        assert!(!sol.cascade_trails.is_empty());

        let frame = sol.render_rgba32(640, 480);
        assert_eq!(frame.len(), 640 * 480 * 4);
        // Verify green felt, white card pixels, and status bar exist in the rendered buffer.
        let has_felt = frame.chunks_exact(4).any(|p| p == [0x00, 0x80, 0x00, 0xFF]);
        let has_white = frame.chunks_exact(4).any(|p| p == [0xFF, 0xFF, 0xFF, 0xFF]);
        let has_red_or_black_ink = frame
            .chunks_exact(4)
            .any(|p| p == [0xCC, 0x11, 0x11, 0xFF] || p == [0x14, 0x14, 0x14, 0xFF]);
        assert!(has_felt && has_white && has_red_or_black_ink);

        // Pressing Esc stops the victory cascade and prompts "Deal Again?".
        assert!(sol.on_key_down(VK_ESCAPE));
        assert!(!sol.win_animation_active);
        assert_eq!(sol.status_text, "Deal Again?");
    }

    #[test]
    fn render_rgba32_handles_outline_drag_and_small_viewports() {
        let mut sol = Win2kSolRecomp::default();
        sol.outline_drag = true;
        let (w, h) = (320, 240);
        let layout = Win2kSolRecomp::compute_layout(w, h, sol.status_bar_visible);
        let sx = layout.tableau_rects[0].x + layout.card_w / 2;
        let sy = layout.tableau_rects[0].y + layout.card_h / 2;
        assert!(sol.on_mouse_down(sx, sy, w, h));
        assert!(sol.on_mouse_move(sx + 20, sy + 15));

        let frame = sol.render_rgba32(w, h);
        assert_eq!(frame.len(), (w * h * 4) as usize);
        assert!(sol.render_rgba32(0, 0).is_empty());
    }

    #[test]
    fn host_truetype_text_routing_and_frame_diffs() {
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

        let mut sol = Win2kSolRecomp::new(0x1000);
        let before = sol.render_rgba32(640, 480);

        DRAW_CALLS.store(0, Ordering::SeqCst);
        {
            let _guard = crate::ported::text_render::install_host_text_renderer(
                mock_draw,
                mock_measure,
            );
            let _ = sol.render_rgba32(640, 480);
        }
        assert!(
            DRAW_CALLS.load(Ordering::SeqCst) > 0,
            "Solitaire must route text through host TrueType renderer"
        );

        // Draw from stock -> distinct frame.
        assert!(sol.draw_from_stock());
        let after_draw = sol.render_rgba32(640, 480);
        assert_ne!(before, after_draw);

        // Undo -> restores pre-draw frame.
        assert!(sol.undo());
        let after_undo = sol.render_rgba32(640, 480);
        assert_eq!(before, after_undo);

        // F2 new deal -> distinct frame from a different deal.
        sol.game_number = 777;
        assert!(sol.on_key_down(VK_F2));
        let after_f2 = sol.render_rgba32(640, 480);
        assert_ne!(before, after_f2);
    }

    #[test]
    fn card_faces_and_crosshatch_back_render_crisp_details() {
        let mut sol = Win2kSolRecomp::new(0x1000);
        // Place deterministic Ace of Hearts, 10 of Spades, and King of Diamonds on tableau.
        for col in 0..7 {
            sol.tableau[col].clear();
        }
        sol.tableau[0].push(SolCard::new(SolSuit::Hearts, 1, true));
        sol.tableau[1].push(SolCard::new(SolSuit::Spades, 10, true));
        sol.tableau[2].push(SolCard::new(SolSuit::Diamonds, 13, true));
        sol.tableau[3].push(SolCard::new(SolSuit::Clubs, 7, true));

        let (w, h) = (640u32, 480u32);
        let layout = Win2kSolRecomp::compute_layout(w, h, sol.status_bar_visible);
        let frame = sol.render_rgba32(w, h);

        let count_in_rect = |r: PxRect, target: [u8; 4]| -> usize {
            let mut n = 0usize;
            for y in r.y.max(0)..(r.y + r.h).min(h as i32) {
                for x in r.x.max(0)..(r.x + r.w).min(w as i32) {
                    let off = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    if frame[off..off + 4] == target {
                        n += 1;
                    }
                }
            }
            n
        };

        // Stock card back has royal blue fill, bright lattice lines, and white border.
        assert!(count_in_rect(layout.stock_rect, [0x0E, 0x3A, 0x9C, 0xFF]) > 200);
        assert!(count_in_rect(layout.stock_rect, [0xC0, 0xDC, 0xFF, 0xFF]) > 100);
        assert!(count_in_rect(layout.stock_rect, [0xFF, 0xFF, 0xFF, 0xFF]) > 100);

        // Ace of Hearts has prominent red center emblem + top-left and bottom-right ink.
        let r0 = layout.tableau_rects[0];
        let red_ink = [0xCC, 0x11, 0x11, 0xFF];
        assert!(count_in_rect(r0, red_ink) > 150);
        let br_quad = PxRect {
            x: r0.x + r0.w / 2,
            y: r0.y + (r0.h * 3) / 4,
            w: r0.w / 2,
            h: r0.h / 4,
        };
        assert!(count_in_rect(br_quad, red_ink) > 10);

        // 10 of Spades has black ink in top-left, center, and bottom-right.
        let r1 = layout.tableau_rects[1];
        let black_ink = [0x14, 0x14, 0x14, 0xFF];
        assert!(count_in_rect(r1, black_ink) > 120);

        // King of Diamonds renders the face-card gold inner frame.
        let r2 = layout.tableau_rects[2];
        assert!(count_in_rect(r2, [0xD4, 0xA0, 0x17, 0xFF]) > 40);
    }
}
