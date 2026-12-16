//! Reassembled Windows 2000/XP Minesweeper (`winmine.exe`, 119808 bytes, x86, entry 0x3E21).
//!
//! All 3 `RT_DIALOG` templates (res IDs 80, 600, 700), the `RT_MENU` tree (res ID 500),
//! the `RT_ACCELERATOR` table (res ID 501), and all 12 `RT_STRING` entries are embedded
//! verbatim from the authentic Windows PE `.rsrc` section.
//!
//! Command dispatch, dialog procedures, board layout, and game rules are reassembled from
//! IDA Pro analysis of `winmine.exe`:
//! - `WinMain` (`0x10021F0`)
//! - `MainWndProc` (`0x1001BC9`)
//! - `CustomFieldDlgProc` (`0x10015A6`, Dialog 80)
//! - `EnterNameDlgProc` (`0x100181F`, Dialog 600)
//! - `BestTimesDlgProc` (`0x10016FA`, Dialog 700)
//! - `StartGame` (`0x100367A`), `StepSquare` (`0x1003512`), `StepBlock` (`0x10035B7`),
//!   `RightClickCell` (`0x100374F`), `GameOver` (`0x100347C`), `TimerTick` (`0x1002FE0`).

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "winmine.exe";
pub const PE_IMAGE_BYTES: usize = 119_808;
pub const PE_ENTRY_RVA: u32 = 0x3E21;

// Resource identifiers.
pub const MENU_MAIN_RES_ID: u32 = 500;
pub const ACCEL_MAIN_RES_ID: u32 = 501;

// Authentic winmine.exe WM_COMMAND identifiers (Menu 500).
pub const IDM_NEW: u32 = 510;
pub const IDM_EXIT: u32 = 512;
pub const IDM_BEGINNER: u32 = 521;
pub const IDM_INTERMEDIATE: u32 = 522;
pub const IDM_EXPERT: u32 = 523;
pub const IDM_CUSTOM: u32 = 524;
pub const IDM_SOUND: u32 = 526;
pub const IDM_MARKS: u32 = 527;
pub const IDM_BEST_TIMES: u32 = 528;
pub const IDM_COLOR: u32 = 529;
pub const IDM_HELP_CONTENTS: u32 = 590;
pub const IDM_HELP_SEARCH: u32 = 591;
pub const IDM_HELP_USING: u32 = 592;
pub const IDM_ABOUT: u32 = 593;

// Dialog resource IDs.
pub const IDD_CUSTOM_FIELD: u32 = 80;
pub const IDD_ENTER_NAME: u32 = 600;
pub const IDD_BEST_TIMES: u32 = 700;

// Dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_ENTER_NAME_OK: u32 = 100;
pub const IDC_ALT_CANCEL: u32 = 109;

pub const IDC_MINES_LABEL: u32 = 111;
pub const IDC_HEIGHT_LABEL: u32 = 112;
pub const IDC_WIDTH_LABEL: u32 = 113;
pub const IDC_HEIGHT_EDIT: u32 = 141;
pub const IDC_WIDTH_EDIT: u32 = 142;
pub const IDC_MINES_EDIT: u32 = 143;

pub const IDC_CONGRATS_TEXT: u32 = 601;
pub const IDC_NAME_EDIT: u32 = 602;

pub const IDC_TIME_BEGINNER: u32 = 701;
pub const IDC_NAME_BEGINNER: u32 = 702;
pub const IDC_TIME_INTERMEDIATE: u32 = 703;
pub const IDC_NAME_INTERMEDIATE: u32 = 704;
pub const IDC_TIME_EXPERT: u32 = 705;
pub const IDC_NAME_EXPERT: u32 = 706;
pub const IDC_RESET_SCORES: u32 = 707;
pub const IDC_LABEL_BEGINNER: u32 = 708;
pub const IDC_LABEL_INTERMEDIATE: u32 = 709;
pub const IDC_LABEL_EXPERT: u32 = 710;

// Win32 WM_SYSCOMMAND values handled by MainWndProc (0x1001BC9).
pub const SC_MINIMIZE: u32 = 0xF020;
pub const SC_RESTORE: u32 = 0xF120;

// Board cell bitflags matching byte_1005340[32 * row + col].
pub const CELL_MINE_BIT: u8 = 0x80;
pub const CELL_VISITED_BIT: u8 = 0x40;
pub const CELL_TILE_MASK: u8 = 0x1F;
pub const TILE_MINE: u8 = 10;
pub const TILE_WRONG_FLAG: u8 = 11;
pub const TILE_BLAST_MINE: u8 = 12;
pub const TILE_QUESTION: u8 = 13;
pub const TILE_FLAG: u8 = 14;
pub const TILE_BLANK: u8 = 15;

// Authentic preset table at 0x1005010: (mines, height, width).
pub const PRESET_BEGINNER: (u32, u32, u32) = (10, 9, 9);
pub const PRESET_INTERMEDIATE: (u32, u32, u32) = (40, 16, 16);
pub const PRESET_EXPERT: (u32, u32, u32) = (99, 16, 30);

// Authentic cheat key sequence at 0x1005034 ("XYZZY").
pub const CHEAT_XYZZY: [u16; 5] = [0x0058, 0x0059, 0x005A, 0x005A, 0x0059];

pub const DLG_CUSTOM_FIELD_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 80,
        y: 20,
        cx: 40,
        cy: 16,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 80,
        y: 46,
        cx: 40,
        cy: 16,
    },
    RecompControlSpec {
        id: 112,
        class_name: "STATIC",
        text: "&Height:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 22,
        cx: 25,
        cy: 10,
    },
    RecompControlSpec {
        id: 141,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 20,
        cx: 25,
        cy: 12,
    },
    RecompControlSpec {
        id: 113,
        class_name: "STATIC",
        text: "&Width:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 37,
        cx: 25,
        cy: 10,
    },
    RecompControlSpec {
        id: 142,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 35,
        cx: 25,
        cy: 12,
    },
    RecompControlSpec {
        id: 111,
        class_name: "STATIC",
        text: "&Mines:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 52,
        cx: 25,
        cy: 10,
    },
    RecompControlSpec {
        id: 143,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 40,
        y: 50,
        cx: 25,
        cy: 12,
    },
];

pub const DLG_CUSTOM_FIELD: RecompDialogSpec = RecompDialogSpec {
    res_id: 80,
    title: "Custom Field",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 0,
    cx: 130,
    cy: 85,
    controls: DLG_CUSTOM_FIELD_CONTROLS,
};

pub const DLG_ENTER_NAME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 602,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0080,
        ex_style: 0x0000_0000,
        x: 12,
        y: 51,
        cx: 78,
        cy: 12,
    },
    RecompControlSpec {
        id: 100,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 32,
        y: 71,
        cx: 36,
        cy: 16,
    },
    RecompControlSpec {
        id: 601,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0001,
        ex_style: 0x0000_0000,
        x: 4,
        y: 4,
        cx: 88,
        cy: 43,
    },
];

pub const DLG_ENTER_NAME: RecompDialogSpec = RecompDialogSpec {
    res_id: 600,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x8040_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 28,
    cx: 100,
    cy: 100,
    controls: DLG_ENTER_NAME_CONTROLS,
};

pub const DLG_BEST_TIMES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 115,
        y: 55,
        cx: 30,
        cy: 12,
    },
    RecompControlSpec {
        id: 707,
        class_name: "BUTTON",
        text: "&Reset Scores",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 25,
        y: 55,
        cx: 50,
        cy: 12,
    },
    RecompControlSpec {
        id: 708,
        class_name: "STATIC",
        text: "Beginner:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 15,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 701,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 60,
        y: 15,
        cx: 44,
        cy: 8,
    },
    RecompControlSpec {
        id: 702,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 115,
        y: 15,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: 709,
        class_name: "STATIC",
        text: "Intermediate:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 25,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 703,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 60,
        y: 25,
        cx: 44,
        cy: 8,
    },
    RecompControlSpec {
        id: 704,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 115,
        y: 25,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: 710,
        class_name: "STATIC",
        text: "Expert:",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 10,
        y: 35,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: 705,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 60,
        y: 35,
        cx: 44,
        cy: 8,
    },
    RecompControlSpec {
        id: 706,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 115,
        y: 35,
        cx: 60,
        cy: 8,
    },
];

pub const DLG_BEST_TIMES: RecompDialogSpec = RecompDialogSpec {
    res_id: 700,
    title: "Fastest Mine Sweepers",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_0040,
    ex_style: 0x0000_0000,
    x: 0,
    y: 28,
    cx: 170,
    cy: 75,
    controls: DLG_BEST_TIMES_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] = &[DLG_CUSTOM_FIELD, DLG_ENTER_NAME, DLG_BEST_TIMES];

pub const MENU_GAME_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 510,
        flags: 0,
        text: "&New\tF2",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 521,
        flags: 0,
        text: "&Beginner",
        children: &[],
    },
    RecompMenuItem {
        id: 522,
        flags: 0,
        text: "&Intermediate",
        children: &[],
    },
    RecompMenuItem {
        id: 523,
        flags: 0,
        text: "&Expert",
        children: &[],
    },
    RecompMenuItem {
        id: 524,
        flags: 0,
        text: "&Custom...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 527,
        flags: 0,
        text: "&Marks (?)",
        children: &[],
    },
    RecompMenuItem {
        id: 529,
        flags: 0,
        text: "Co&lor",
        children: &[],
    },
    RecompMenuItem {
        id: 526,
        flags: 0,
        text: "&Sound",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 528,
        flags: 0,
        text: "Best &Times...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 512,
        flags: 128,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 590,
        flags: 0,
        text: "&Contents\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: 591,
        flags: 0,
        text: "&Search for Help on...",
        children: &[],
    },
    RecompMenuItem {
        id: 592,
        flags: 0,
        text: "Using &Help",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 593,
        flags: 128,
        text: "&About Minesweeper...",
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
        id: 0,
        flags: 144,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

pub const ALL_MENUS: &[&[RecompMenuItem]] = &[MENU_MAIN];

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel {
        virt: 1,
        key: 112,
        cmd: 590,
    },
    RecompAccel {
        virt: 129,
        key: 113,
        cmd: 510,
    },
];

pub const STRINGS: &[(u32, &str)] = &[
    (1, "Minesweeper"),
    (3, "Minesweeper Error"),
    (
        4,
        "Unable to allocate a timer.  Please exit some of your applications and try again.",
    ),
    (5, "Out of Memory"),
    (6, "Error: %d"),
    (7, "%d seconds"),
    (8, "Anonymous"),
    (
        9,
        "You have the fastest time\rfor beginner level.\rPlease enter your name.",
    ),
    (
        10,
        "You have the fastest time\rfor intermediate level.\rPlease enter your name.",
    ),
    (
        11,
        "You have the fastest time\rfor expert level.\rPlease enter your name.",
    ),
    (12, "Minesweeper"),
    (13, "by Robert Donner and Curt Johnson"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Difficulty {
    Beginner = 0,
    Intermediate = 1,
    Expert = 2,
    Custom = 3,
}

impl Difficulty {
    pub const fn preset(self) -> Option<(u32, u32, u32)> {
        match self {
            Self::Beginner => Some(PRESET_BEGINNER),
            Self::Intermediate => Some(PRESET_INTERMEDIATE),
            Self::Expert => Some(PRESET_EXPERT),
            Self::Custom => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SmileyState {
    Normal = 0,
    Surprised = 1,
    Dead = 2,
    Cool = 3,
    Pressed = 4,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GameStatus {
    Playing,
    Won,
    Lost,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BestScore {
    pub seconds: u32,
    pub name: String,
}

impl Default for BestScore {
    fn default() -> Self {
        Self {
            seconds: 999,
            name: load_string(8).unwrap_or("Anonymous").to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HelpTopic {
    Contents,
    Search,
    UsingHelp,
}

/// Live reassembled Windows 2000/XP Minesweeper instance.
#[derive(Clone, Debug)]
pub struct Win2kWinmineRecomp {
    pub root_hwnd: u32,
    pub title: String,
    pub difficulty: Difficulty,
    pub width: u32,
    pub height: u32,
    pub mine_count: u32,
    pub mines_remaining: i32,
    pub elapsed_seconds: u32,
    pub timer_running: bool,
    pub minimized: bool,
    pub status: GameStatus,
    pub smiley: SmileyState,
    pub revealed_count: u32,
    pub safe_cells_total: u32,
    pub marks_enabled: bool,
    pub color_enabled: bool,
    pub sound_enabled: bool,
    pub dirty_prefs: bool,
    pub quit_requested: bool,
    pub last_help_topic: Option<HelpTopic>,
    pub about_shown_count: u32,
    pub best_scores: [BestScore; 3],
    pub board: [u8; 32 * 32],
    pub cheat_progress: usize,
    pub cheat_active: bool,
    pub active_dialog: Option<RecompDialogTree>,
    pending_best_times_after_name: bool,
    rng_state: u32,
    next_dialog_hwnd: u32,
    left_down: bool,
    right_down: bool,
    middle_down: bool,
    pressing_smiley: bool,
    chording: bool,
    hover_cell: Option<(usize, usize)>,
}

impl Default for Win2kWinmineRecomp {
    fn default() -> Self {
        Self::new_with_seed(0x5749_4E4D)
    }
}

impl Win2kWinmineRecomp {
    pub fn new_with_seed(seed: u32) -> Self {
        let mut inst = Self {
            root_hwnd: 0x0001_0000,
            title: load_string(1).unwrap_or("Minesweeper").to_string(),
            difficulty: Difficulty::Beginner,
            width: PRESET_BEGINNER.2,
            height: PRESET_BEGINNER.1,
            mine_count: PRESET_BEGINNER.0,
            mines_remaining: PRESET_BEGINNER.0 as i32,
            elapsed_seconds: 0,
            timer_running: false,
            minimized: false,
            status: GameStatus::Playing,
            smiley: SmileyState::Normal,
            revealed_count: 0,
            safe_cells_total: PRESET_BEGINNER.2 * PRESET_BEGINNER.1 - PRESET_BEGINNER.0,
            marks_enabled: true,
            color_enabled: true,
            sound_enabled: false,
            dirty_prefs: false,
            quit_requested: false,
            last_help_topic: None,
            about_shown_count: 0,
            best_scores: [
                BestScore::default(),
                BestScore::default(),
                BestScore::default(),
            ],
            board: [0u8; 32 * 32],
            cheat_progress: 0,
            cheat_active: false,
            active_dialog: None,
            pending_best_times_after_name: false,
            rng_state: if seed == 0 { 1 } else { seed },
            next_dialog_hwnd: 0x0002_0000,
            left_down: false,
            right_down: false,
            middle_down: false,
            pressing_smiley: false,
            chording: false,
            hover_cell: None,
        };
        inst.start_game();
        inst
    }

    /// Client area dimensions from `AdjustWindow` (`sub_1001950`).
    pub const fn client_size(&self) -> PxRect {
        PxRect {
            x: 0,
            y: 0,
            w: (16 * self.width + 24) as i32,
            h: (16 * self.height + 67) as i32,
        }
    }

    /// Smiley button hit rect from `sub_100140C`.
    pub const fn smiley_rect(&self) -> PxRect {
        let x_right = (16 * self.width + 24) as i32;
        PxRect {
            x: (x_right - 24) >> 1,
            y: 16,
            w: 24,
            h: 24,
        }
    }

    /// Converts client pixel coordinates into 1-based `(col, row)` cell indices (`sub_1001BC9`).
    pub fn pixel_to_cell(&self, px: i32, py: i32) -> Option<(usize, usize)> {
        let col = (px + 4) >> 4;
        let row = (py - 39) >> 4;
        if col >= 1 && row >= 1 && col <= self.width as i32 && row <= self.height as i32 {
            Some((col as usize, row as usize))
        } else {
            None
        }
    }

    fn next_rand(&mut self, bound: u32) -> u32 {
        // Standard MSVC rand() LCG formula (matched to msvcrt.dll!rand).
        self.rng_state = self.rng_state.wrapping_mul(214_013).wrapping_add(2_531_011);
        let r = (self.rng_state >> 16) & 0x7FFF;
        if bound == 0 {
            0
        } else {
            r % bound
        }
    }

    /// Reassembled `StartGame` (`sub_100367A`).
    pub fn start_game(&mut self) {
        self.timer_running = false;
        self.board.fill(0);
        // Set border sentinels (0x10) and interior blank tiles (TILE_BLANK = 15),
        // matching ClearField (sub_1002ED5).
        let w = self.width as usize;
        let h = self.height as usize;
        for row in 0..=(h + 1) {
            for col in 0..=(w + 1) {
                let idx = 32 * row + col;
                if row == 0 || row == h + 1 || col == 0 || col == w + 1 {
                    self.board[idx] = 0x10;
                } else {
                    self.board[idx] = TILE_BLANK;
                }
            }
        }

        let mut placed = 0u32;
        let max_possible = (self.width * self.height).saturating_sub(1);
        let target = self.mine_count.min(max_possible);
        while placed < target {
            let col = (self.next_rand(self.width) + 1) as usize;
            let row = (self.next_rand(self.height) + 1) as usize;
            let idx = 32 * row + col;
            if (self.board[idx] & CELL_MINE_BIT) == 0 {
                self.board[idx] |= CELL_MINE_BIT;
                placed += 1;
            }
        }

        self.elapsed_seconds = 0;
        self.mines_remaining = target as i32;
        self.revealed_count = 0;
        self.safe_cells_total = self.width * self.height - target;
        self.status = GameStatus::Playing;
        self.smiley = SmileyState::Normal;
        self.left_down = false;
        self.right_down = false;
        self.middle_down = false;
        self.pressing_smiley = false;
        self.chording = false;
    }

    /// Switches difficulty preset (`Beginner`, `Intermediate`, `Expert`) and restarts.
    pub fn set_difficulty(&mut self, difficulty: Difficulty) {
        self.difficulty = difficulty;
        if let Some((mines, height, width)) = difficulty.preset() {
            self.mine_count = mines;
            self.height = height;
            self.width = width;
        }
        self.dirty_prefs = true;
        self.start_game();
    }

    /// Configures a custom field with authentic `winmine.exe` clamps and restarts.
    pub fn set_custom(&mut self, width: u32, height: u32, mines: u32) {
        let h = height.clamp(9, 24);
        let w = width.clamp(9, 30);
        let max_mines = ((h - 1) * (w - 1)).min(999);
        let m = mines.clamp(10, max_mines);
        self.height = h;
        self.width = w;
        self.mine_count = m;
        self.difficulty = Difficulty::Custom;
        self.dirty_prefs = true;
        self.start_game();
    }

    fn idle_smiley(&self) -> SmileyState {
        match self.status {
            GameStatus::Playing => SmileyState::Normal,
            GameStatus::Won => SmileyState::Cool,
            GameStatus::Lost => SmileyState::Dead,
        }
    }

    /// Returns true when client pixel `(px, py)` falls inside the smiley reset button.
    pub fn is_point_in_smiley(&self, px: i32, py: i32) -> bool {
        let r = self.smiley_rect();
        px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h
    }

    /// Returns the currently hovered 1-based `(col, row)` board cell, if any.
    pub fn hover_cell(&self) -> Option<(usize, usize)> {
        self.hover_cell
    }

    /// Returns true while a chord (left+right or middle button) is being held on the board.
    pub fn is_chording(&self) -> bool {
        self.chording
    }

    /// Returns true while the smiley button is actively captured by a left-button press.
    pub fn is_pressing_smiley(&self) -> bool {
        self.pressing_smiley
    }

    /// Returns true if `(col, row)` is currently visually depressed by a mouse press or chord.
    pub fn is_cell_depressed(&self, col: usize, row: usize) -> bool {
        if self.status != GameStatus::Playing || !self.in_bounds(col, row) {
            return false;
        }
        let Some((hc, hr)) = self.hover_cell else {
            return false;
        };
        let cell = self.board[32 * row + col];
        if (cell & CELL_VISITED_BIT) != 0 || (cell & CELL_TILE_MASK) == TILE_FLAG {
            return false;
        }
        if self.chording {
            col.abs_diff(hc) <= 1 && row.abs_diff(hr) <= 1
        } else if self.left_down && !self.pressing_smiley {
            col == hc && row == hr
        } else {
            false
        }
    }

    /// Handles `WM_LBUTTONDOWN` in client coordinates (`sub_1001BC9`).
    pub fn wm_lbuttondown(&mut self, px: i32, py: i32) -> bool {
        self.left_down = true;
        if self.is_point_in_smiley(px, py) {
            self.pressing_smiley = true;
            self.smiley = SmileyState::Pressed;
            return true;
        }
        if self.status != GameStatus::Playing {
            return false;
        }
        self.hover_cell = self.pixel_to_cell(px, py);
        if self.right_down {
            self.chording = true;
            self.smiley = SmileyState::Surprised;
            return true;
        }
        if self.hover_cell.is_some() {
            self.smiley = SmileyState::Surprised;
            return true;
        }
        false
    }

    /// Handles `WM_LBUTTONUP` in client coordinates (`sub_1001BC9`).
    pub fn wm_lbuttonup(&mut self, px: i32, py: i32) -> bool {
        let was_left = self.left_down;
        self.left_down = false;

        if self.pressing_smiley {
            self.pressing_smiley = false;
            if self.is_point_in_smiley(px, py) {
                self.click_smiley();
            } else {
                self.smiley = self.idle_smiley();
            }
            return true;
        }

        if self.chording {
            self.chording = false;
            self.right_down = false;
            if self.status == GameStatus::Playing {
                if let Some((col, row)) = self.pixel_to_cell(px, py) {
                    self.hover_cell = Some((col, row));
                    self.chord_cell(col, row);
                }
                if self.status == GameStatus::Playing {
                    self.smiley = SmileyState::Normal;
                }
            }
            return true;
        }

        if was_left && self.status == GameStatus::Playing {
            let cell = self.pixel_to_cell(px, py);
            self.hover_cell = cell;
            if let Some((col, row)) = cell {
                self.left_click_cell(col, row);
            }
            if self.status == GameStatus::Playing {
                self.smiley = SmileyState::Normal;
            }
            return true;
        }
        false
    }

    /// Handles `WM_RBUTTONDOWN` in client coordinates (`sub_1001BC9`).
    pub fn wm_rbuttondown(&mut self, px: i32, py: i32) -> bool {
        self.right_down = true;
        if self.status != GameStatus::Playing {
            return false;
        }
        self.hover_cell = self.pixel_to_cell(px, py);
        if self.left_down && !self.pressing_smiley {
            self.chording = true;
            self.smiley = SmileyState::Surprised;
            return true;
        }
        if let Some((col, row)) = self.hover_cell {
            self.right_click_cell(col, row);
            return true;
        }
        false
    }

    /// Handles `WM_RBUTTONUP` in client coordinates (`sub_1001BC9`).
    pub fn wm_rbuttonup(&mut self, px: i32, py: i32) -> bool {
        self.right_down = false;
        if self.chording {
            self.chording = false;
            self.left_down = false;
            if self.status == GameStatus::Playing {
                if let Some((col, row)) = self.pixel_to_cell(px, py) {
                    self.hover_cell = Some((col, row));
                    self.chord_cell(col, row);
                }
                if self.status == GameStatus::Playing {
                    self.smiley = SmileyState::Normal;
                }
            }
            return true;
        }
        false
    }

    /// Handles `WM_MBUTTONDOWN` in client coordinates (middle-click chord).
    pub fn wm_mbuttondown(&mut self, px: i32, py: i32) -> bool {
        self.middle_down = true;
        if self.status != GameStatus::Playing {
            return false;
        }
        self.hover_cell = self.pixel_to_cell(px, py);
        self.chording = true;
        self.smiley = SmileyState::Surprised;
        true
    }

    /// Handles `WM_MBUTTONUP` in client coordinates (middle-click chord release).
    pub fn wm_mbuttonup(&mut self, px: i32, py: i32) -> bool {
        let was_mid = self.middle_down;
        self.middle_down = false;
        if was_mid && self.chording {
            self.chording = false;
            if self.status == GameStatus::Playing {
                if let Some((col, row)) = self.pixel_to_cell(px, py) {
                    self.hover_cell = Some((col, row));
                    self.chord_cell(col, row);
                }
                if self.status == GameStatus::Playing {
                    self.smiley = SmileyState::Normal;
                }
            }
            return true;
        }
        false
    }

    /// Handles `WM_MOUSEMOVE` in client coordinates (`sub_1001BC9`).
    pub fn wm_mousemove(&mut self, px: i32, py: i32) {
        self.hover_cell = self.pixel_to_cell(px, py);
        if self.pressing_smiley {
            self.smiley = if self.is_point_in_smiley(px, py) {
                SmileyState::Pressed
            } else {
                self.idle_smiley()
            };
        } else if self.status == GameStatus::Playing && (self.left_down || self.chording) {
            self.smiley = SmileyState::Surprised;
        }
    }

    /// Handles `WM_CAPTURECHANGED` / window focus loss by cancelling active presses.
    pub fn wm_capturechanged(&mut self) {
        self.left_down = false;
        self.right_down = false;
        self.middle_down = false;
        self.pressing_smiley = false;
        self.chording = false;
        self.smiley = self.idle_smiley();
    }

    /// Reassembled `MainWndProc` `WM_COMMAND` dispatch (`sub_1001BC9`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        let id = cmd_id & 0xFFFF;
        match id {
            IDM_NEW => {
                self.start_game();
                true
            }
            IDM_EXIT => {
                self.timer_running = false;
                self.quit_requested = true;
                true
            }
            IDM_BEGINNER | IDM_INTERMEDIATE | IDM_EXPERT => {
                let diff = match id {
                    IDM_BEGINNER => Difficulty::Beginner,
                    IDM_INTERMEDIATE => Difficulty::Intermediate,
                    _ => Difficulty::Expert,
                };
                self.difficulty = diff;
                if let Some((mines, height, width)) = diff.preset() {
                    self.mine_count = mines;
                    self.height = height;
                    self.width = width;
                }
                self.dirty_prefs = true;
                self.start_game();
                true
            }
            IDM_CUSTOM => {
                self.open_dialog(IDD_CUSTOM_FIELD).is_some()
            }
            IDM_SOUND => {
                self.sound_enabled = !self.sound_enabled;
                self.dirty_prefs = true;
                true
            }
            IDM_MARKS => {
                self.marks_enabled = !self.marks_enabled;
                self.dirty_prefs = true;
                true
            }
            IDM_BEST_TIMES => {
                self.open_dialog(IDD_BEST_TIMES).is_some()
            }
            IDM_COLOR => {
                self.color_enabled = !self.color_enabled;
                self.dirty_prefs = true;
                true
            }
            IDM_HELP_CONTENTS => {
                self.last_help_topic = Some(HelpTopic::Contents);
                true
            }
            IDM_HELP_SEARCH => {
                self.last_help_topic = Some(HelpTopic::Search);
                true
            }
            IDM_HELP_USING => {
                self.last_help_topic = Some(HelpTopic::UsingHelp);
                true
            }
            IDM_ABOUT => {
                self.about_shown_count += 1;
                true
            }
            _ => false,
        }
    }

    /// Instantiates a dialog by PE resource ID in exact `DLGTEMPLATE` HWND order
    /// and executes its `WM_INITDIALOG` handler.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = ALL_DIALOGS.iter().find(|d| d.res_id == res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd += 0x0100;
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);

        match res_id {
            IDD_CUSTOM_FIELD => {
                // DialogFunc (0x10015A6) WM_INITDIALOG.
                tree.set_dlg_item_text(IDC_HEIGHT_EDIT, self.height.to_string());
                tree.set_dlg_item_text(IDC_WIDTH_EDIT, self.width.to_string());
                tree.set_dlg_item_text(IDC_MINES_EDIT, self.mine_count.to_string());
            }
            IDD_ENTER_NAME => {
                // sub_100181F WM_INITDIALOG.
                let lvl = (self.difficulty as usize).min(2);
                let prompt_id = 9 + lvl as u32;
                let prompt = load_string(prompt_id).unwrap_or("");
                tree.set_dlg_item_text(IDC_CONGRATS_TEXT, prompt);
                tree.set_dlg_item_text(IDC_NAME_EDIT, self.best_scores[lvl].name.clone());
            }
            IDD_BEST_TIMES => {
                // sub_10016FA WM_INITDIALOG.
                self.populate_best_times_tree(&mut tree);
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    fn populate_best_times_tree(&self, tree: &mut RecompDialogTree) {
        let pairs = [
            (IDC_TIME_BEGINNER, IDC_NAME_BEGINNER, &self.best_scores[0]),
            (
                IDC_TIME_INTERMEDIATE,
                IDC_NAME_INTERMEDIATE,
                &self.best_scores[1],
            ),
            (IDC_TIME_EXPERT, IDC_NAME_EXPERT, &self.best_scores[2]),
        ];
        for (time_id, name_id, score) in pairs {
            tree.set_dlg_item_text(time_id, format!("{} seconds", score.seconds));
            tree.set_dlg_item_text(name_id, score.name.clone());
        }
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    /// Dispatches `WM_COMMAND` to the currently open modal dialog (`0x10015A6`, `0x100181F`, `0x10016FA`).
    pub fn dialog_wm_command(&mut self, cmd_id: u32) -> bool {
        let id = cmd_id & 0xFFFF;
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };

        match res_id {
            IDD_CUSTOM_FIELD => {
                if id == IDOK || id == IDC_ENTER_NAME_OK {
                    let h_raw = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_HEIGHT_EDIT))
                        .and_then(|s| s.trim().parse::<i32>().ok())
                        .unwrap_or(self.height as i32);
                    let w_raw = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_WIDTH_EDIT))
                        .and_then(|s| s.trim().parse::<i32>().ok())
                        .unwrap_or(self.width as i32);
                    let m_raw = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_MINES_EDIT))
                        .and_then(|s| s.trim().parse::<i32>().ok())
                        .unwrap_or(self.mine_count as i32);

                    // Exact clamps from DialogFunc (0x10015A6) calling sub_1003DF6.
                    let h = h_raw.clamp(9, 24) as u32;
                    let w = w_raw.clamp(9, 30) as u32;
                    let max_mines = (((h - 1) * (w - 1)) as i32).min(999);
                    let m = m_raw.clamp(10, max_mines) as u32;

                    self.height = h;
                    self.width = w;
                    self.mine_count = m;
                    self.difficulty = Difficulty::Custom;
                    self.dirty_prefs = true;
                    self.active_dialog = None;
                    self.start_game();
                    true
                } else if id == IDCANCEL || id == IDC_ALT_CANCEL {
                    self.active_dialog = None;
                    true
                } else {
                    false
                }
            }
            IDD_ENTER_NAME => {
                if id == IDOK || id == IDCANCEL || id == IDC_ENTER_NAME_OK || id == IDC_ALT_CANCEL {
                    let lvl = (self.difficulty as usize).min(2);
                    if let Some(raw) = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_NAME_EDIT))
                    {
                        let truncated: String = raw.chars().take(32).collect();
                        self.best_scores[lvl].name = truncated;
                    }
                    self.dirty_prefs = true;
                    self.active_dialog = None;
                    if self.pending_best_times_after_name {
                        self.pending_best_times_after_name = false;
                        self.open_dialog(IDD_BEST_TIMES);
                    }
                    true
                } else {
                    false
                }
            }
            IDD_BEST_TIMES => {
                if id == IDOK || id == IDCANCEL || id == IDC_ENTER_NAME_OK || id == IDC_ALT_CANCEL {
                    self.active_dialog = None;
                    true
                } else if id == IDC_RESET_SCORES {
                    let anon = load_string(8).unwrap_or("Anonymous");
                    for score in &mut self.best_scores {
                        score.seconds = 999;
                        score.name = anon.to_string();
                    }
                    self.dirty_prefs = true;
                    if let Some(mut tree) = self.active_dialog.take() {
                        self.populate_best_times_tree(&mut tree);
                        self.active_dialog = Some(tree);
                    }
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    /// Reassembled `WM_TIMER` handler (`sub_1002FE0`).
    pub fn wm_timer(&mut self) {
        if self.timer_running && !self.minimized && self.elapsed_seconds < 999 {
            self.elapsed_seconds += 1;
        }
    }

    /// Reassembled `WM_SYSCOMMAND` handler (`sub_1001BC9`).
    pub fn wm_syscommand(&mut self, sys_cmd: u32) {
        match sys_cmd & 0xFFF0 {
            SC_MINIMIZE => {
                self.minimized = true;
            }
            SC_RESTORE => {
                self.minimized = false;
            }
            _ => {}
        }
    }

    /// Reassembled `WM_KEYDOWN` handler (`sub_1001BC9`): F1/F2 accelerators and XYZZY cheat.
    pub fn wm_keydown(&mut self, vk: u16) {
        if vk == 0x0071 {
            self.wm_command(IDM_NEW);
            return;
        }
        if vk == 0x0070 {
            self.wm_command(IDM_HELP_CONTENTS);
            return;
        }
        if vk == 0x0010 {
            // VK_SHIFT toggles cheat mode once "XYZZY" has been entered.
            if self.cheat_progress >= CHEAT_XYZZY.len() {
                self.cheat_active = !self.cheat_active;
            }
        } else if self.cheat_progress < CHEAT_XYZZY.len() {
            if CHEAT_XYZZY[self.cheat_progress] == vk {
                self.cheat_progress += 1;
            } else {
                self.cheat_progress = 0;
            }
        }
    }

    /// Returns the cheat top-left pixel color (black if mine, white if safe) when `xyzzy` is active.
    pub fn cheat_pixel_is_mine(&self, col: usize, row: usize) -> Option<bool> {
        if !self.cheat_active || !self.in_bounds(col, row) {
            return None;
        }
        Some((self.board[32 * row + col] & CELL_MINE_BIT) != 0)
    }

    /// Translates a Win32 accelerator key using `ACCEL_MAIN`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_MAIN
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Smiley button click (`sub_100140C`).
    pub fn click_smiley(&mut self) {
        self.smiley = SmileyState::Normal;
        self.start_game();
    }

    fn in_bounds(&self, col: usize, row: usize) -> bool {
        col >= 1 && row >= 1 && col <= self.width as usize && row <= self.height as usize
    }

    pub fn cell_raw(&self, col: usize, row: usize) -> u8 {
        if self.in_bounds(col, row) {
            self.board[32 * row + col]
        } else {
            0x10
        }
    }

    pub fn cell_has_mine(&self, col: usize, row: usize) -> bool {
        (self.cell_raw(col, row) & CELL_MINE_BIT) != 0
    }

    pub fn cell_is_revealed(&self, col: usize, row: usize) -> bool {
        (self.cell_raw(col, row) & CELL_VISITED_BIT) != 0
    }

    pub fn cell_tile(&self, col: usize, row: usize) -> u8 {
        self.cell_raw(col, row) & CELL_TILE_MASK
    }

    fn count_adjacent_mines(&self, col: usize, row: usize) -> u8 {
        let mut count = 0u8;
        for dr in -1i32..=1 {
            for dc in -1i32..=1 {
                if dr == 0 && dc == 0 {
                    continue;
                }
                let r = (row as i32 + dr) as usize;
                let c = (col as i32 + dc) as usize;
                if (self.board[32 * r + c] & CELL_MINE_BIT) != 0 {
                    count += 1;
                }
            }
        }
        count
    }

    fn count_adjacent_flags(&self, col: usize, row: usize) -> u8 {
        let mut count = 0u8;
        for dr in -1i32..=1 {
            for dc in -1i32..=1 {
                if dr == 0 && dc == 0 {
                    continue;
                }
                let r = (row as i32 + dr) as usize;
                let c = (col as i32 + dc) as usize;
                if (self.board[32 * r + c] & CELL_TILE_MASK) == TILE_FLAG {
                    count += 1;
                }
            }
        }
        count
    }

    fn start_timer_if_needed(&mut self) {
        if self.revealed_count == 0 && self.elapsed_seconds == 0 {
            self.elapsed_seconds = 1;
            self.timer_running = true;
        }
    }

    /// Reassembled flood-fill reveal (`sub_1003084` + `sub_1003008`).
    fn reveal_bfs(&mut self, start_col: usize, start_row: usize) {
        let mut queue = std::collections::VecDeque::new();
        queue.push_back((start_col, start_row));
        while let Some((c, r)) = queue.pop_front() {
            if !self.in_bounds(c, r) {
                continue;
            }
            let idx = 32 * r + c;
            let cell = self.board[idx];
            if (cell & CELL_VISITED_BIT) != 0
                || (cell & CELL_MINE_BIT) != 0
                || (cell & CELL_TILE_MASK) == TILE_FLAG
            {
                continue;
            }
            let adj = self.count_adjacent_mines(c, r);
            self.board[idx] = CELL_VISITED_BIT | adj;
            self.revealed_count += 1;
            if adj == 0 {
                for dr in -1i32..=1 {
                    for dc in -1i32..=1 {
                        if dr == 0 && dc == 0 {
                            continue;
                        }
                        let nr = (r as i32 + dr) as usize;
                        let nc = (c as i32 + dc) as usize;
                        if self.in_bounds(nc, nr) {
                            queue.push_back((nc, nr));
                        }
                    }
                }
            }
        }
    }

    /// Reassembled `StepSquare` (`sub_1003512`) called on left-click release (`sub_10037E1`).
    pub fn left_click_cell(&mut self, col: usize, row: usize) {
        if self.status != GameStatus::Playing || !self.in_bounds(col, row) {
            return;
        }
        let idx = 32 * row + col;
        let cell = self.board[idx];
        if (cell & CELL_VISITED_BIT) != 0 || (cell & CELL_TILE_MASK) == TILE_FLAG {
            return;
        }
        self.start_timer_if_needed();

        if (cell & CELL_MINE_BIT) != 0 {
            if self.revealed_count == 0 {
                // First-click mine relocation (sub_1003512): move mine to first free cell.
                let mut relocated = false;
                'outer: for r in 1..=(self.height as usize) {
                    for c in 1..=(self.width as usize) {
                        let dst = 32 * r + c;
                        if (self.board[dst] & CELL_MINE_BIT) == 0 {
                            self.board[idx] = TILE_BLANK;
                            self.board[dst] |= CELL_MINE_BIT;
                            relocated = true;
                            break 'outer;
                        }
                    }
                }
                if relocated {
                    self.reveal_bfs(col, row);
                    if self.revealed_count == self.safe_cells_total {
                        self.finish_game(true);
                    }
                }
            } else {
                self.board[idx] = CELL_MINE_BIT | CELL_VISITED_BIT | TILE_BLAST_MINE;
                self.finish_game(false);
            }
        } else {
            self.reveal_bfs(col, row);
            if self.revealed_count == self.safe_cells_total {
                self.finish_game(true);
            }
        }
    }

    /// Reassembled `RightClickCell` (`sub_100374F`): cycles blank -> flag -> [? ->] blank.
    pub fn right_click_cell(&mut self, col: usize, row: usize) {
        if self.status != GameStatus::Playing || !self.in_bounds(col, row) {
            return;
        }
        let idx = 32 * row + col;
        let cell = self.board[idx];
        if (cell & CELL_VISITED_BIT) != 0 {
            return;
        }
        let tile = cell & CELL_TILE_MASK;
        let new_tile = if tile == TILE_FLAG {
            self.mines_remaining += 1;
            if self.marks_enabled {
                TILE_QUESTION
            } else {
                TILE_BLANK
            }
        } else if tile == TILE_QUESTION {
            TILE_BLANK
        } else {
            self.mines_remaining -= 1;
            TILE_FLAG
        };
        self.board[idx] = (cell & !CELL_TILE_MASK) | new_tile;
        if new_tile == TILE_FLAG && self.revealed_count == self.safe_cells_total {
            self.finish_game(true);
        }
    }

    /// Reassembled `StepBlock` (`sub_10035B7`): chording on a revealed numbered cell.
    pub fn chord_cell(&mut self, col: usize, row: usize) {
        if self.status != GameStatus::Playing || !self.in_bounds(col, row) {
            return;
        }
        let cell = self.board[32 * row + col];
        if (cell & CELL_VISITED_BIT) == 0 {
            return;
        }
        let expected = cell & CELL_TILE_MASK;
        if expected == 0 || expected != self.count_adjacent_flags(col, row) {
            return;
        }

        let mut hit_mine = false;
        for dr in -1i32..=1 {
            for dc in -1i32..=1 {
                let nr = (row as i32 + dr) as usize;
                let nc = (col as i32 + dc) as usize;
                if !self.in_bounds(nc, nr) {
                    continue;
                }
                let nidx = 32 * nr + nc;
                let ncell = self.board[nidx];
                if (ncell & CELL_TILE_MASK) == TILE_FLAG {
                    continue;
                }
                if (ncell & CELL_MINE_BIT) != 0 {
                    hit_mine = true;
                    self.board[nidx] = CELL_MINE_BIT | CELL_VISITED_BIT | TILE_BLAST_MINE;
                } else {
                    self.reveal_bfs(nc, nr);
                }
            }
        }

        if hit_mine {
            self.finish_game(false);
        } else if self.revealed_count == self.safe_cells_total {
            self.finish_game(true);
        }
    }

    /// Reassembled `GameOver` (`sub_100347C`).
    fn finish_game(&mut self, won: bool) {
        self.timer_running = false;
        self.status = if won {
            GameStatus::Won
        } else {
            GameStatus::Lost
        };
        self.smiley = if won {
            SmileyState::Cool
        } else {
            SmileyState::Dead
        };
        self.pressing_smiley = false;
        self.chording = false;

        // Reveal mines/wrong flags on loss or flag all mines on win (sub_1002F80).
        for r in 1..=(self.height as usize) {
            for c in 1..=(self.width as usize) {
                let idx = 32 * r + c;
                let cell = self.board[idx];
                let has_mine = (cell & CELL_MINE_BIT) != 0;
                let tile = cell & CELL_TILE_MASK;
                if won {
                    if has_mine && tile != TILE_FLAG {
                        self.board[idx] = CELL_MINE_BIT | TILE_FLAG;
                    }
                } else if has_mine && tile != TILE_FLAG && tile != TILE_BLAST_MINE {
                    self.board[idx] = CELL_MINE_BIT | CELL_VISITED_BIT | TILE_MINE;
                } else if !has_mine && tile == TILE_FLAG {
                    self.board[idx] = CELL_VISITED_BIT | TILE_WRONG_FLAG;
                }
            }
        }

        if won {
            self.mines_remaining = 0;
            if self.difficulty != Difficulty::Custom {
                let lvl = self.difficulty as usize;
                if self.elapsed_seconds < self.best_scores[lvl].seconds {
                    self.best_scores[lvl].seconds = self.elapsed_seconds;
                    self.pending_best_times_after_name = true;
                    self.open_dialog(IDD_ENTER_NAME);
                }
            }
        }
    }

    /// Renders either the active modal dialog or the Minesweeper playfield to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let mut buf = vec![0u8; (width as usize) * (height as usize) * 4];
        self.render_board_rgba32_into(&mut buf, width, height);
        buf
    }

    /// Renders the Minesweeper playfield directly into a caller-supplied RGBA32 buffer.
    pub fn render_board_rgba32_into(&self, buf: &mut [u8], width: u32, height: u32) {
        let mut canvas = WinmineCanvas::new(buf, width as i32, height as i32);
        let c_silver = [0xC0, 0xC0, 0xC0, 0xFF];
        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_dark = [0x80, 0x80, 0x80, 0xFF];

        let client = self.client_size();
        let board_w = client.w;
        let board_h = client.h;

        canvas.fill_rect(0, 0, width as i32, height as i32, c_silver);

        // Outer raised 3px classic window frame around the Minesweeper client area.
        canvas.draw_bevel(0, 0, board_w, board_h, 3, c_white, c_dark);

        // Top sunken header panel housing the mine counter, smiley button, and timer.
        let hdr_w = (board_w - 18).max(0);
        canvas.draw_bevel(9, 9, hdr_w, 37, 2, c_dark, c_white);

        // Left 3-digit LED: mines remaining (-99..=999).
        canvas.draw_led_3digit(16, 15, self.mines_remaining, self.color_enabled);
        // Right 3-digit LED: elapsed seconds (0..=999).
        canvas.draw_led_3digit(board_w - 57, 15, self.elapsed_seconds as i32, self.color_enabled);

        // Center 24x24 smiley reset button.
        let sr = self.smiley_rect();
        canvas.draw_smiley(sr.x, sr.y, self.smiley, self.color_enabled);

        // Sunken 3px bezel around the 16x16 minefield grid (origin 12, 55).
        let grid_w = (self.width as i32) * 16;
        let grid_h = (self.height as i32) * 16;
        canvas.draw_bevel(9, 52, grid_w + 6, grid_h + 6, 3, c_dark, c_white);

        for row in 1..=(self.height as usize) {
            let cy = 55 + ((row - 1) as i32) * 16;
            for col in 1..=(self.width as usize) {
                let cx = 12 + ((col - 1) as i32) * 16;
                let raw = self.board[32 * row + col];
                let depressed = self.is_cell_depressed(col, row);
                canvas.draw_cell(cx, cy, raw, depressed, self.color_enabled);
            }
        }

        // Authentic XYZZY cheat pixel at (0, 0): black for mine, white for safe.
        if self.cheat_active {
            if let Some((hc, hr)) = self.hover_cell {
                if let Some(is_mine) = self.cheat_pixel_is_mine(hc, hr) {
                    let color = if is_mine {
                        [0x00, 0x00, 0x00, 0xFF]
                    } else {
                        c_white
                    };
                    canvas.put_px(0, 0, color);
                }
            }
        }
    }
}

struct WinmineCanvas<'a> {
    buf: &'a mut [u8],
    w: i32,
    h: i32,
}

impl<'a> WinmineCanvas<'a> {
    fn new(buf: &'a mut [u8], w: i32, h: i32) -> Self {
        Self { buf, w, h }
    }

    #[inline]
    fn put_px(&mut self, x: i32, y: i32, color: [u8; 4]) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h {
            return;
        }
        let idx = ((y as usize) * (self.w as usize) + (x as usize)) * 4;
        if idx + 4 <= self.buf.len() {
            self.buf[idx..idx + 4].copy_from_slice(&color);
        }
    }

    fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, color: [u8; 4]) {
        if w <= 0 || h <= 0 {
            return;
        }
        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = (x + w).min(self.w);
        let y1 = (y + h).min(self.h);
        if x0 >= x1 || y0 >= y1 {
            return;
        }
        for py in y0..y1 {
            let row_start = (py as usize) * (self.w as usize);
            for px in x0..x1 {
                let idx = (row_start + (px as usize)) * 4;
                if idx + 4 <= self.buf.len() {
                    self.buf[idx..idx + 4].copy_from_slice(&color);
                }
            }
        }
    }

    fn draw_bevel(
        &mut self,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        thickness: i32,
        tl: [u8; 4],
        br: [u8; 4],
    ) {
        if w <= 0 || h <= 0 || thickness <= 0 {
            return;
        }
        for t in 0..thickness {
            // Top edge (excluding bottom-right mitered pixels).
            self.fill_rect(x + t, y + t, (w - 2 * t - 1).max(0), 1, tl);
            // Left edge.
            self.fill_rect(x + t, y + t, 1, (h - 2 * t - 1).max(0), tl);
            // Bottom edge.
            self.fill_rect(x + t + 1, y + h - 1 - t, (w - 2 * t - 1).max(0), 1, br);
            // Right edge.
            self.fill_rect(x + w - 1 - t, y + t + 1, 1, (h - 2 * t - 1).max(0), br);
        }
    }

    fn draw_led_3digit(&mut self, x: i32, y: i32, value: i32, color_enabled: bool) {
        let c_dark = [0x80, 0x80, 0x80, 0xFF];
        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_lit = if color_enabled {
            [0xFF, 0x00, 0x00, 0xFF]
        } else {
            [0xFF, 0xFF, 0xFF, 0xFF]
        };
        let c_dim = if color_enabled {
            [0x40, 0x00, 0x00, 0xFF]
        } else {
            [0x40, 0x40, 0x40, 0xFF]
        };

        self.draw_bevel(x, y, 41, 25, 1, c_dark, c_white);
        self.fill_rect(x + 1, y + 1, 39, 23, c_black);

        let clamped = value.clamp(-99, 999);
        let glyphs: [u8; 3] = if clamped < 0 {
            let abs = (-clamped) as u8;
            [10, abs / 10, abs % 10]
        } else {
            let v = clamped as u32;
            [((v / 100) % 10) as u8, ((v / 10) % 10) as u8, (v % 10) as u8]
        };

        for (i, &g) in glyphs.iter().enumerate() {
            self.draw_led_digit(x + 2 + (i as i32) * 13, y + 2, g, c_lit, c_dim);
        }
    }

    fn draw_led_digit(&mut self, x: i32, y: i32, glyph: u8, lit: [u8; 4], dim: [u8; 4]) {
        // 7-segment bitmask: bit0=A(top), bit1=B(tr), bit2=C(br), bit3=D(bot),
        // bit4=E(bl), bit5=F(tl), bit6=G(mid).
        const MASKS: [u8; 11] = [
            0b011_1111, // 0
            0b000_0110, // 1
            0b101_1011, // 2
            0b100_1111, // 3
            0b110_0110, // 4
            0b110_1101, // 5
            0b111_1101, // 6
            0b000_0111, // 7
            0b111_1111, // 8
            0b110_1111, // 9
            0b100_0000, // '-'
        ];
        let mask = MASKS.get(glyph as usize).copied().unwrap_or(0);
        let col = |bit: u8| if (mask & (1 << bit)) != 0 { lit } else { dim };

        // Segment A (top horizontal, 11x21 digit box).
        let ca = col(0);
        self.fill_rect(x + 1, y, 9, 1, ca);
        self.fill_rect(x + 2, y + 1, 7, 1, ca);
        self.fill_rect(x + 3, y + 2, 5, 1, ca);

        // Segment D (bottom horizontal).
        let cd = col(3);
        self.fill_rect(x + 3, y + 18, 5, 1, cd);
        self.fill_rect(x + 2, y + 19, 7, 1, cd);
        self.fill_rect(x + 1, y + 20, 9, 1, cd);

        // Segment G (middle horizontal).
        let cg = col(6);
        self.fill_rect(x + 2, y + 9, 7, 1, cg);
        self.fill_rect(x + 1, y + 10, 9, 1, cg);
        self.fill_rect(x + 2, y + 11, 7, 1, cg);

        // Segment F (top-left vertical).
        let cf = col(5);
        self.fill_rect(x, y + 1, 1, 9, cf);
        self.fill_rect(x + 1, y + 2, 1, 7, cf);
        self.fill_rect(x + 2, y + 3, 1, 5, cf);

        // Segment B (top-right vertical).
        let cb = col(1);
        self.fill_rect(x + 8, y + 3, 1, 5, cb);
        self.fill_rect(x + 9, y + 2, 1, 7, cb);
        self.fill_rect(x + 10, y + 1, 1, 9, cb);

        // Segment E (bottom-left vertical).
        let ce = col(4);
        self.fill_rect(x, y + 11, 1, 9, ce);
        self.fill_rect(x + 1, y + 12, 1, 7, ce);
        self.fill_rect(x + 2, y + 13, 1, 5, ce);

        // Segment C (bottom-right vertical).
        let cc = col(2);
        self.fill_rect(x + 8, y + 13, 1, 5, cc);
        self.fill_rect(x + 9, y + 12, 1, 7, cc);
        self.fill_rect(x + 10, y + 11, 1, 9, cc);
    }

    fn draw_smiley(&mut self, x: i32, y: i32, state: SmileyState, color_enabled: bool) {
        let c_silver = [0xC0, 0xC0, 0xC0, 0xFF];
        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_dark = [0x80, 0x80, 0x80, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_face = if color_enabled {
            [0xFF, 0xFF, 0x00, 0xFF]
        } else {
            c_white
        };

        // 24x24 button frame with 1px dark outer outline.
        self.fill_rect(x, y, 24, 24, c_dark);
        self.fill_rect(x + 1, y + 1, 22, 22, c_silver);
        let shift = if state == SmileyState::Pressed {
            self.fill_rect(x + 1, y + 1, 22, 1, c_dark);
            self.fill_rect(x + 1, y + 1, 1, 22, c_dark);
            1
        } else {
            self.draw_bevel(x + 1, y + 1, 22, 22, 2, c_white, c_dark);
            0
        };

        // Crisp 17x17 yellow circle with exact 1px black outline, centered in the 18x18 button interior.
        // At shift=0 occupies x+3..=x+19; at shift=1 (Pressed) occupies x+4..=x+20 with zero bevel clipping.
        const FACE_MASK: [&str; 17] = [
            ".....#######.....",
            "...##YYYYYYY##...",
            "..#YYYYYYYYYYY#..",
            ".#YYYYYYYYYYYYY#.",
            ".#YYYYYYYYYYYYY#.",
            "#YYYYYYYYYYYYYYY#",
            "#YYYYYYYYYYYYYYY#",
            "#YYYYYYYYYYYYYYY#",
            "#YYYYYYYYYYYYYYY#",
            "#YYYYYYYYYYYYYYY#",
            "#YYYYYYYYYYYYYYY#",
            "#YYYYYYYYYYYYYYY#",
            ".#YYYYYYYYYYYYY#.",
            ".#YYYYYYYYYYYYY#.",
            "..#YYYYYYYYYYY#..",
            "...##YYYYYYY##...",
            ".....#######.....",
        ];
        let cx = x + 11 + shift;
        let cy = y + 11 + shift;
        for (ry, row) in FACE_MASK.iter().enumerate() {
            let py = cy - 8 + ry as i32;
            for (rx, ch) in row.bytes().enumerate() {
                let px = cx - 8 + rx as i32;
                match ch {
                    b'#' => self.put_px(px, py, c_black),
                    b'Y' => self.put_px(px, py, c_face),
                    _ => {}
                }
            }
        }

        match state {
            SmileyState::Normal | SmileyState::Pressed => {
                self.fill_rect(cx - 3, cy - 3, 2, 2, c_black);
                self.fill_rect(cx + 2, cy - 3, 2, 2, c_black);
                self.put_px(cx - 4, cy + 2, c_black);
                self.put_px(cx - 3, cy + 3, c_black);
                self.fill_rect(cx - 2, cy + 4, 5, 1, c_black);
                self.put_px(cx + 3, cy + 3, c_black);
                self.put_px(cx + 4, cy + 2, c_black);
            }
            SmileyState::Surprised => {
                self.fill_rect(cx - 3, cy - 3, 2, 2, c_black);
                self.fill_rect(cx + 2, cy - 3, 2, 2, c_black);
                self.fill_rect(cx - 1, cy + 1, 3, 1, c_black);
                self.fill_rect(cx - 1, cy + 5, 3, 1, c_black);
                self.fill_rect(cx - 2, cy + 2, 1, 3, c_black);
                self.fill_rect(cx + 2, cy + 2, 1, 3, c_black);
            }
            SmileyState::Dead => {
                // Two 3x3 X-eyes.
                for i in 0..3 {
                    self.put_px(cx - 4 + i, cy - 4 + i, c_black);
                    self.put_px(cx - 2 - i, cy - 4 + i, c_black);
                    self.put_px(cx + 2 + i, cy - 4 + i, c_black);
                    self.put_px(cx + 4 - i, cy - 4 + i, c_black);
                }
                // Frown.
                self.put_px(cx - 4, cy + 4, c_black);
                self.put_px(cx - 3, cy + 3, c_black);
                self.fill_rect(cx - 2, cy + 2, 5, 1, c_black);
                self.put_px(cx + 3, cy + 3, c_black);
                self.put_px(cx + 4, cy + 4, c_black);
            }
            SmileyState::Cool => {
                // Sunglasses bar + lenses.
                self.fill_rect(cx - 6, cy - 3, 13, 1, c_black);
                self.fill_rect(cx - 5, cy - 2, 4, 3, c_black);
                self.fill_rect(cx + 2, cy - 2, 4, 3, c_black);
                self.put_px(cx - 4, cy + 1, c_black);
                self.put_px(cx - 3, cy + 1, c_black);
                self.put_px(cx + 3, cy + 1, c_black);
                self.put_px(cx + 4, cy + 1, c_black);
                // Smile.
                self.put_px(cx - 4, cy + 2, c_black);
                self.put_px(cx - 3, cy + 3, c_black);
                self.fill_rect(cx - 2, cy + 4, 5, 1, c_black);
                self.put_px(cx + 3, cy + 3, c_black);
                self.put_px(cx + 4, cy + 2, c_black);
            }
        }
    }

    fn draw_cell(&mut self, x: i32, y: i32, raw: u8, depressed: bool, color_enabled: bool) {
        let c_silver = [0xC0, 0xC0, 0xC0, 0xFF];
        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_dark = [0x80, 0x80, 0x80, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_red = if color_enabled {
            [0xFF, 0x00, 0x00, 0xFF]
        } else {
            c_black
        };

        let tile = raw & CELL_TILE_MASK;
        let revealed = (raw & CELL_VISITED_BIT) != 0;

        if !revealed {
            if depressed && tile != TILE_FLAG {
                self.fill_rect(x, y, 16, 16, c_silver);
                self.fill_rect(x, y, 16, 1, c_dark);
                self.fill_rect(x, y, 1, 16, c_dark);
                if tile == TILE_QUESTION {
                    self.draw_question_mark(x + 6, y + 4, c_black);
                }
            } else {
                self.fill_rect(x, y, 16, 16, c_silver);
                self.draw_bevel(x, y, 16, 16, 2, c_white, c_dark);
                if tile == TILE_FLAG {
                    // Red pennant pointing left + black pole + stepped base.
                    self.fill_rect(x + 8, y + 3, 1, 8, c_black);
                    self.fill_rect(x + 6, y + 10, 5, 1, c_black);
                    self.fill_rect(x + 4, y + 11, 9, 2, c_black);
                    self.fill_rect(x + 7, y + 3, 2, 5, c_red);
                    self.fill_rect(x + 5, y + 4, 2, 3, c_red);
                    self.put_px(x + 4, y + 5, c_red);
                } else if tile == TILE_QUESTION {
                    self.draw_question_mark(x + 5, y + 3, c_black);
                }
            }
            return;
        }

        let bg = if tile == TILE_BLAST_MINE {
            if color_enabled {
                [0xFF, 0x00, 0x00, 0xFF]
            } else {
                c_black
            }
        } else {
            c_silver
        };
        self.fill_rect(x, y, 16, 16, bg);
        self.fill_rect(x, y, 16, 1, c_dark);
        self.fill_rect(x, y, 1, 16, c_dark);

        match tile {
            1..=8 => {
                let fg = Self::number_color(tile, color_enabled);
                self.draw_cell_digit(x + 4, y + 3, tile, fg);
            }
            TILE_MINE | TILE_BLAST_MINE => {
                let mine_fg = if tile == TILE_BLAST_MINE && !color_enabled {
                    c_white
                } else {
                    c_black
                };
                self.draw_mine_icon(x, y, mine_fg, c_white);
            }
            TILE_WRONG_FLAG => {
                self.draw_mine_icon(x, y, c_black, c_white);
                for i in 2..14 {
                    self.put_px(x + i, y + i, c_red);
                    self.put_px(x + i, y + i + 1, c_red);
                    self.put_px(x + 15 - i, y + i, c_red);
                    self.put_px(x + 15 - i, y + i + 1, c_red);
                }
            }
            _ => {}
        }
    }

    fn number_color(n: u8, color_enabled: bool) -> [u8; 4] {
        if !color_enabled {
            return [0x00, 0x00, 0x00, 0xFF];
        }
        match n {
            1 => [0x00, 0x00, 0xFF, 0xFF],
            2 => [0x00, 0x80, 0x00, 0xFF],
            3 => [0xFF, 0x00, 0x00, 0xFF],
            4 => [0x00, 0x00, 0x80, 0xFF],
            5 => [0x80, 0x00, 0x00, 0xFF],
            6 => [0x00, 0x80, 0x80, 0xFF],
            7 => [0x00, 0x00, 0x00, 0xFF],
            _ => [0x80, 0x80, 0x80, 0xFF],
        }
    }

    fn draw_mine_icon(&mut self, x: i32, y: i32, fg: [u8; 4], shine: [u8; 4]) {
        // Cardinal spikes.
        self.fill_rect(x + 8, y + 2, 1, 13, fg);
        self.fill_rect(x + 2, y + 8, 13, 1, fg);
        // Diagonal spikes.
        for d in -4i32..=4 {
            self.put_px(x + 8 + d, y + 8 + d, fg);
            self.put_px(x + 8 + d, y + 8 - d, fg);
        }
        // Central body.
        self.fill_rect(x + 5, y + 5, 7, 7, fg);
        self.fill_rect(x + 6, y + 4, 5, 9, fg);
        self.fill_rect(x + 4, y + 6, 9, 5, fg);
        // Top-left specular highlight.
        self.fill_rect(x + 6, y + 6, 2, 2, shine);
    }

    fn draw_question_mark(&mut self, x: i32, y: i32, fg: [u8; 4]) {
        const GLYPH: [&str; 9] = [
            ".####.",
            "##..##",
            "....##",
            "...##.",
            "..##..",
            "..##..",
            "......",
            "..##..",
            "..##..",
        ];
        for (ry, row) in GLYPH.iter().enumerate() {
            for (rx, ch) in row.bytes().enumerate() {
                if ch == b'#' {
                    self.put_px(x + rx as i32, y + ry as i32, fg);
                }
            }
        }
    }

    fn draw_cell_digit(&mut self, x: i32, y: i32, digit: u8, fg: [u8; 4]) {
        const DIGITS: [[&str; 10]; 8] = [
            // 1
            [
                "...###..",
                "..####..",
                ".#####..",
                "...###..",
                "...###..",
                "...###..",
                "...###..",
                "...###..",
                ".#######",
                ".#######",
            ],
            // 2
            [
                ".######.",
                "########",
                "##....##",
                ".....###",
                "...####.",
                "..####..",
                ".####...",
                "####....",
                "########",
                "########",
            ],
            // 3
            [
                ".######.",
                "########",
                "##....##",
                ".....###",
                "..#####.",
                "..#####.",
                ".....###",
                "##....##",
                "########",
                ".######.",
            ],
            // 4
            [
                "....###.",
                "...####.",
                "..#####.",
                ".###.##.",
                "###..##.",
                "########",
                "########",
                ".....##.",
                ".....##.",
                ".....##.",
            ],
            // 5
            [
                "########",
                "########",
                "##......",
                "#######.",
                "########",
                "......##",
                "......##",
                "##....##",
                "########",
                ".######.",
            ],
            // 6
            [
                "..#####.",
                ".######.",
                "##......",
                "#######.",
                "########",
                "##....##",
                "##....##",
                "##....##",
                "########",
                ".######.",
            ],
            // 7
            [
                "########",
                "########",
                "......##",
                ".....##.",
                "....##..",
                "...##...",
                "...##...",
                "..##....",
                "..##....",
                "..##....",
            ],
            // 8
            [
                ".######.",
                "########",
                "##....##",
                "##....##",
                ".######.",
                ".######.",
                "##....##",
                "##....##",
                "########",
                ".######.",
            ],
        ];
        if let Some(bitmap) = DIGITS.get((digit.saturating_sub(1)) as usize) {
            for (ry, row) in bitmap.iter().enumerate() {
                for (rx, ch) in row.bytes().enumerate() {
                    if ch == b'#' {
                        self.put_px(x + rx as i32, y + ry as i32, fg);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_winmine_exe() {
        assert_eq!(PE_FILE_NAME, "winmine.exe");
        assert_eq!(PE_IMAGE_BYTES, 119_808);
        assert_eq!(PE_ENTRY_RVA, 0x3E21);

        assert_eq!(ALL_DIALOGS.len(), 3);
        assert_eq!(DLG_CUSTOM_FIELD.res_id, 80);
        assert_eq!(DLG_CUSTOM_FIELD.title, "Custom Field");
        assert_eq!(DLG_CUSTOM_FIELD.controls.len(), 8);
        assert_eq!(DLG_ENTER_NAME.res_id, 600);
        assert_eq!(DLG_ENTER_NAME.title, "");
        assert_eq!(DLG_ENTER_NAME.controls.len(), 3);
        assert_eq!(DLG_BEST_TIMES.res_id, 700);
        assert_eq!(DLG_BEST_TIMES.title, "Fastest Mine Sweepers");
        assert_eq!(DLG_BEST_TIMES.controls.len(), 11);

        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 22);

        assert_eq!(ALL_MENUS.len(), 1);
        assert_eq!(MENU_MAIN.len(), 2);
        assert_eq!(MENU_MAIN[0].text, "&Game");
        assert_eq!(MENU_MAIN[0].children.len(), 14);
        assert_eq!(MENU_MAIN[1].text, "&Help");
        assert_eq!(MENU_MAIN[1].children.len(), 5);

        assert_eq!(ACCEL_MAIN.len(), 2);
        assert_eq!(STRINGS.len(), 12);
        assert_eq!(load_string(1), Some("Minesweeper"));
        assert_eq!(load_string(8), Some("Anonymous"));
        assert_eq!(load_string(13), Some("by Robert Donner and Curt Johnson"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut game = Win2kWinmineRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = game.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (idx, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + idx as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn wm_command_dispatch_presets_toggles_and_dialogs() {
        let mut game = Win2kWinmineRecomp::default();
        assert_eq!(game.difficulty, Difficulty::Beginner);
        assert_eq!((game.width, game.height, game.mine_count), (9, 9, 10));
        assert_eq!(game.client_size(), PxRect { x: 0, y: 0, w: 168, h: 211 });

        // Intermediate preset (16x16, 40 mines).
        assert!(game.wm_command(IDM_INTERMEDIATE));
        assert_eq!(game.difficulty, Difficulty::Intermediate);
        assert_eq!((game.width, game.height, game.mine_count), (16, 16, 40));

        // Expert preset (30x16, 99 mines).
        assert!(game.wm_command(IDM_EXPERT));
        assert_eq!(game.difficulty, Difficulty::Expert);
        assert_eq!((game.width, game.height, game.mine_count), (30, 16, 99));

        // Custom Field dialog (IDD 80) with out-of-range values clamped per 0x10015A6.
        assert!(game.wm_command(IDM_CUSTOM));
        assert_eq!(game.active_dialog().unwrap().dialog_res_id, IDD_CUSTOM_FIELD);
        assert_eq!(
            game.active_dialog().unwrap().get_dlg_item_text(IDC_WIDTH_EDIT),
            Some("30")
        );
        game.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_HEIGHT_EDIT, "99");
        game.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_WIDTH_EDIT, "3");
        game.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_MINES_EDIT, "5000");
        assert!(game.dialog_wm_command(IDOK));
        assert!(game.active_dialog().is_none());
        assert_eq!(game.difficulty, Difficulty::Custom);
        // Height clamped to 24, width clamped to 9, max mines = (24-1)*(9-1) = 184.
        assert_eq!((game.height, game.width, game.mine_count), (24, 9, 184));

        // Toggles: Marks, Color, Sound.
        assert!(game.marks_enabled);
        assert!(game.wm_command(IDM_MARKS));
        assert!(!game.marks_enabled);
        assert!(game.color_enabled);
        assert!(game.wm_command(IDM_COLOR));
        assert!(!game.color_enabled);
        assert!(!game.sound_enabled);
        assert!(game.wm_command(IDM_SOUND));
        assert!(game.sound_enabled);

        // Help and About.
        assert!(game.wm_command(IDM_HELP_CONTENTS));
        assert_eq!(game.last_help_topic, Some(HelpTopic::Contents));
        assert!(game.wm_command(IDM_ABOUT));
        assert_eq!(game.about_shown_count, 1);

        // Accelerators: F1 -> IDM_HELP_CONTENTS, F2 -> IDM_NEW.
        assert_eq!(
            game.translate_accelerator(1, 112),
            Some(IDM_HELP_CONTENTS as u16)
        );
        assert_eq!(game.translate_accelerator(1, 113), Some(IDM_NEW as u16));

        // Exit.
        assert!(game.wm_command(IDM_EXIT));
        assert!(game.quit_requested);
    }

    #[test]
    fn first_click_relocates_mine_and_best_times_flow() {
        let mut game = Win2kWinmineRecomp::new_with_seed(42);
        // Find a cell that currently holds a mine and left-click it first.
        let mut mine_pos = None;
        for r in 1..=(game.height as usize) {
            for c in 1..=(game.width as usize) {
                if game.cell_has_mine(c, r) {
                    mine_pos = Some((c, r));
                    break;
                }
            }
            if mine_pos.is_some() {
                break;
            }
        }
        let (mc, mr) = mine_pos.expect("board has mines");
        game.left_click_cell(mc, mr);
        assert_eq!(game.status, GameStatus::Playing);
        assert!(game.cell_is_revealed(mc, mr));
        assert!(!game.cell_has_mine(mc, mr));
        assert_eq!(game.elapsed_seconds, 1);

        // Timer tick and minimize pause.
        game.wm_timer();
        assert_eq!(game.elapsed_seconds, 2);
        game.wm_syscommand(SC_MINIMIZE);
        game.wm_timer();
        assert_eq!(game.elapsed_seconds, 2);
        game.wm_syscommand(SC_RESTORE);
        game.wm_timer();
        assert_eq!(game.elapsed_seconds, 3);

        // Reveal all remaining safe cells to trigger win + Enter Name (600) -> Best Times (700).
        for r in 1..=(game.height as usize) {
            for c in 1..=(game.width as usize) {
                if !game.cell_has_mine(c, r) && !game.cell_is_revealed(c, r) {
                    game.left_click_cell(c, r);
                }
            }
        }
        assert_eq!(game.status, GameStatus::Won);
        assert_eq!(game.smiley, SmileyState::Cool);
        assert_eq!(game.active_dialog().unwrap().dialog_res_id, IDD_ENTER_NAME);
        game.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_NAME_EDIT, "Vida");
        assert!(game.dialog_wm_command(IDC_ENTER_NAME_OK));
        assert_eq!(game.best_scores[0].name, "Vida");
        assert_eq!(game.best_scores[0].seconds, 3);

        // Best Times dialog (700) automatically opens after Enter Name.
        assert_eq!(game.active_dialog().unwrap().dialog_res_id, IDD_BEST_TIMES);
        assert_eq!(
            game.active_dialog().unwrap().get_dlg_item_text(IDC_TIME_BEGINNER),
            Some("3 seconds")
        );
        assert_eq!(
            game.active_dialog().unwrap().get_dlg_item_text(IDC_NAME_BEGINNER),
            Some("Vida")
        );

        // Reset Scores (IDC 707).
        assert!(game.dialog_wm_command(IDC_RESET_SCORES));
        assert_eq!(game.best_scores[0].seconds, 999);
        assert_eq!(game.best_scores[0].name, "Anonymous");
        assert_eq!(
            game.active_dialog().unwrap().get_dlg_item_text(IDC_TIME_BEGINNER),
            Some("999 seconds")
        );
        assert!(game.dialog_wm_command(IDOK));
        assert!(game.active_dialog().is_none());
    }

    #[test]
    fn right_click_cycle_and_xyzzy_cheat() {
        let mut game = Win2kWinmineRecomp::new_with_seed(99);
        assert_eq!(game.mines_remaining, 10);
        game.right_click_cell(1, 1);
        assert_eq!(game.cell_tile(1, 1), TILE_FLAG);
        assert_eq!(game.mines_remaining, 9);
        game.right_click_cell(1, 1);
        assert_eq!(game.cell_tile(1, 1), TILE_QUESTION);
        assert_eq!(game.mines_remaining, 10);
        game.right_click_cell(1, 1);
        assert_eq!(game.cell_tile(1, 1), TILE_BLANK);

        // Enter XYZZY + Shift.
        assert_eq!(game.cheat_pixel_is_mine(1, 1), None);
        for vk in CHEAT_XYZZY {
            game.wm_keydown(vk);
        }
        game.wm_keydown(0x0010);
        assert!(game.cheat_active);
        assert_eq!(game.cheat_pixel_is_mine(1, 1), Some(game.cell_has_mine(1, 1)));
    }

    fn cell_center_px(col: usize, row: usize) -> (i32, i32) {
        (12 + ((col - 1) as i32) * 16 + 8, 55 + ((row - 1) as i32) * 16 + 8)
    }

    fn make_deterministic_board(width: u32, height: u32, mines: &[(usize, usize)]) -> Win2kWinmineRecomp {
        let mut game = Win2kWinmineRecomp::default();
        game.width = width;
        game.height = height;
        game.mine_count = mines.len() as u32;
        game.start_game();
        // Clear randomized mines and place exact layout.
        for r in 1..=(height as usize) {
            for c in 1..=(width as usize) {
                game.board[32 * r + c] = TILE_BLANK;
            }
        }
        for &(c, r) in mines {
            game.board[32 * r + c] |= CELL_MINE_BIT;
        }
        game.mines_remaining = mines.len() as i32;
        game.safe_cells_total = width * height - mines.len() as u32;
        game
    }

    #[test]
    fn difficulty_presets_and_custom_clamping() {
        let mut game = Win2kWinmineRecomp::default();
        game.set_difficulty(Difficulty::Beginner);
        assert_eq!((game.width, game.height, game.mine_count), (9, 9, 10));
        assert_eq!(game.mines_remaining, 10);
        assert_eq!(game.safe_cells_total, 71);

        game.set_difficulty(Difficulty::Intermediate);
        assert_eq!((game.width, game.height, game.mine_count), (16, 16, 40));
        assert_eq!(game.mines_remaining, 40);
        assert_eq!(game.safe_cells_total, 216);

        game.set_difficulty(Difficulty::Expert);
        assert_eq!((game.width, game.height, game.mine_count), (30, 16, 99));
        assert_eq!(game.mines_remaining, 99);
        assert_eq!(game.safe_cells_total, 381);

        // Verify exact mine count placed on board for Expert.
        let mut actual_mines = 0u32;
        for r in 1..=(game.height as usize) {
            for c in 1..=(game.width as usize) {
                if game.cell_has_mine(c, r) {
                    actual_mines += 1;
                }
            }
        }
        assert_eq!(actual_mines, 99);

        // Custom clamping: min 9x9, max 30x24, mines 10..=(h-1)*(w-1).
        game.set_custom(2, 50, 9999);
        assert_eq!(game.difficulty, Difficulty::Custom);
        assert_eq!((game.width, game.height, game.mine_count), (9, 24, 184));

        game.set_custom(12, 12, 1);
        assert_eq!((game.width, game.height, game.mine_count), (12, 12, 10));
    }

    #[test]
    fn flood_fill_reveals_zero_region_and_respects_flags() {
        // Place a single mine at (9, 9) so (1, 1) flood-fills almost the entire 9x9 board.
        let mut game = make_deterministic_board(9, 9, &[(9, 9)]);
        // Flag a safe cell inside the zero region; flood-fill must leave it flagged and unrevealed.
        game.right_click_cell(3, 3);
        assert_eq!(game.cell_tile(3, 3), TILE_FLAG);

        game.left_click_cell(1, 1);
        assert_eq!(game.status, GameStatus::Playing);
        assert!(game.cell_is_revealed(1, 1));
        assert_eq!(game.cell_tile(1, 1), 0);
        assert!(game.cell_is_revealed(8, 8));
        assert_eq!(game.cell_tile(8, 8), 1);
        assert!(game.cell_is_revealed(8, 9));
        assert_eq!(game.cell_tile(8, 9), 1);
        assert!(game.cell_is_revealed(9, 8));
        assert_eq!(game.cell_tile(9, 8), 1);
        assert!(!game.cell_is_revealed(9, 9));
        // Flagged cell at (3, 3) stayed unrevealed.
        assert!(!game.cell_is_revealed(3, 3));
        assert_eq!(game.cell_tile(3, 3), TILE_FLAG);
        // 81 total - 1 mine - 1 flagged safe cell = 79 revealed.
        assert_eq!(game.revealed_count, 79);

        // Unflag (3, 3) and reveal it to win.
        game.wm_command(IDM_MARKS); // disable '?' marks
        game.right_click_cell(3, 3);
        assert_eq!(game.cell_tile(3, 3), TILE_BLANK);
        game.left_click_cell(3, 3);
        assert_eq!(game.status, GameStatus::Won);
        assert_eq!(game.smiley, SmileyState::Cool);
        assert_eq!(game.cell_tile(9, 9), TILE_FLAG);
        assert_eq!(game.mines_remaining, 0);
    }

    #[test]
    fn chord_click_safe_ignored_and_lethal_paths() {
        // Mines at (1, 1) and (3, 1); cell (2, 2) has adjacent count 2.
        let mut game = make_deterministic_board(9, 9, &[(1, 1), (3, 1)]);
        game.left_click_cell(2, 2);
        assert_eq!(game.cell_tile(2, 2), 2);
        let revealed_before = game.revealed_count;

        // Chording with only 1 flag does nothing.
        game.right_click_cell(1, 1);
        game.chord_cell(2, 2);
        assert_eq!(game.revealed_count, revealed_before);

        // Flag the second mine at (3, 1); chording now reveals all other neighbors of (2, 2).
        game.right_click_cell(3, 1);
        game.chord_cell(2, 2);
        assert_eq!(game.status, GameStatus::Won);
        assert_eq!(game.smiley, SmileyState::Cool);
        assert!(game.cell_is_revealed(2, 1));
        assert!(game.cell_is_revealed(1, 2));
        assert!(game.cell_is_revealed(3, 2));

        // Lethal chord: place 1 wrong flag on a safe neighbor of a "1" cell, leaving the real mine unflagged.
        let mut game2 = make_deterministic_board(9, 9, &[(1, 1), (9, 9)]);
        game2.left_click_cell(2, 2);
        assert_eq!(game2.cell_tile(2, 2), 1);
        game2.right_click_cell(2, 1); // wrong flag
        game2.chord_cell(2, 2);
        assert_eq!(game2.status, GameStatus::Lost);
        assert_eq!(game2.smiley, SmileyState::Dead);
        assert!(!game2.timer_running);
        assert_eq!(game2.cell_tile(1, 1), TILE_BLAST_MINE);
        assert_eq!(game2.cell_tile(2, 1), TILE_WRONG_FLAG);
        assert_eq!(game2.cell_tile(9, 9), TILE_MINE);
    }

    #[test]
    fn mouse_chord_smiley_states_and_capture_cancel() {
        // Place mine at (1, 1) and a ring at row 4 / col 4 so chording (2, 2) stays Playing.
        let mut game = make_deterministic_board(
            9,
            9,
            &[(1, 1), (4, 1), (4, 2), (4, 3), (4, 4), (3, 4), (2, 4), (1, 4)],
        );
        let (x22, y22) = cell_center_px(2, 2);
        let (x11, y11) = cell_center_px(1, 1);

        // Left press on board sets SmileyState::Surprised and depresses the hovered cell.
        assert!(game.wm_lbuttondown(x22, y22));
        assert_eq!(game.smiley, SmileyState::Surprised);
        assert!(game.is_cell_depressed(2, 2));
        assert!(!game.is_cell_depressed(2, 3));

        // Release reveals (2, 2) and restores SmileyState::Normal.
        assert!(game.wm_lbuttonup(x22, y22));
        assert_eq!(game.smiley, SmileyState::Normal);
        assert!(game.cell_is_revealed(2, 2));
        assert_eq!(game.cell_tile(2, 2), 1);

        // Right-button down flags (1, 1).
        assert!(game.wm_rbuttondown(x11, y11));
        assert_eq!(game.cell_tile(1, 1), TILE_FLAG);
        assert!(!game.wm_rbuttonup(x11, y11));

        // L+R chord on (2, 2) sets chording=true, SmileyState::Surprised, and depresses unflagged 3x3 neighbors.
        assert!(game.wm_lbuttondown(x22, y22));
        assert!(game.wm_rbuttondown(x22, y22));
        assert!(game.is_chording());
        assert_eq!(game.smiley, SmileyState::Surprised);
        assert!(game.is_cell_depressed(2, 1));
        assert!(game.is_cell_depressed(1, 2));
        // Flagged cell (1, 1) and revealed cell (2, 2) are never depressed.
        assert!(!game.is_cell_depressed(1, 1));
        assert!(!game.is_cell_depressed(2, 2));

        // Releasing right button executes the chord and clears left_down so releasing left is a no-op.
        assert!(game.wm_rbuttonup(x22, y22));
        assert!(!game.is_chording());
        assert_eq!(game.status, GameStatus::Playing);
        assert!(game.cell_is_revealed(2, 1));
        assert!(game.cell_is_revealed(1, 2));
        assert!(!game.wm_lbuttonup(x22, y22));

        // Middle-button chord and wm_capturechanged cancellation.
        let (x33, y33) = cell_center_px(3, 3);
        assert!(game.wm_mbuttondown(x33, y33));
        assert!(game.is_chording());
        assert_eq!(game.smiley, SmileyState::Surprised);
        game.wm_capturechanged();
        assert!(!game.is_chording());
        assert_eq!(game.smiley, SmileyState::Normal);

        // Smiley button press -> drag off cancels -> press & release on smiley restarts.
        let sr = game.smiley_rect();
        let sx = sr.x + sr.w / 2;
        let sy = sr.y + sr.h / 2;
        assert!(game.wm_lbuttondown(sx, sy));
        assert!(game.is_pressing_smiley());
        assert_eq!(game.smiley, SmileyState::Pressed);
        game.wm_mousemove(0, 0);
        assert_eq!(game.smiley, SmileyState::Normal);
        assert!(game.wm_lbuttonup(0, 0));
        assert!(game.revealed_count > 0); // did NOT restart

        assert!(game.wm_lbuttondown(sx, sy));
        assert_eq!(game.smiley, SmileyState::Pressed);
        assert!(game.wm_lbuttonup(sx, sy));
        assert_eq!(game.revealed_count, 0);
        assert_eq!(game.elapsed_seconds, 0);
        assert_eq!(game.smiley, SmileyState::Normal);
    }

    #[test]
    fn timer_clamps_at_999_and_f2_starts_new_game() {
        let mut game = make_deterministic_board(9, 9, &[(9, 9)]);
        assert_eq!(game.elapsed_seconds, 0);
        assert!(!game.timer_running);

        // Timer does not tick before first click.
        game.wm_timer();
        assert_eq!(game.elapsed_seconds, 0);

        game.left_click_cell(8, 8);
        assert_eq!(game.elapsed_seconds, 1);
        assert!(game.timer_running);

        for _ in 0..1500 {
            game.wm_timer();
        }
        assert_eq!(game.elapsed_seconds, 999);

        // F2 (VK_F2 = 0x71) resets the board and timer.
        game.wm_keydown(0x0071);
        assert_eq!(game.elapsed_seconds, 0);
        assert!(!game.timer_running);
        assert_eq!(game.revealed_count, 0);

        // F1 (VK_F1 = 0x70) opens Help Contents.
        game.wm_keydown(0x0070);
        assert_eq!(game.last_help_topic, Some(HelpTopic::Contents));
    }

    #[test]
    fn render_rgba32_draws_leds_smiley_cells_and_cheat_pixel() {
        let mut game = make_deterministic_board(9, 9, &[(1, 1), (9, 9)]);
        let sz = game.client_size();
        let w = sz.w as u32;
        let h = sz.h as u32;

        // Initial board render has exact size, LED red pixels, and yellow smiley pixels.
        let img_normal = game.render_rgba32(w, h);
        assert_eq!(img_normal.len(), (w * h * 4) as usize);

        let count_color = |buf: &[u8], target: [u8; 4]| -> usize {
            buf.chunks_exact(4).filter(|px| *px == target).count()
        };

        // Bright red LED segments present in counters.
        assert!(count_color(&img_normal, [0xFF, 0x00, 0x00, 0xFF]) > 20);
        // Yellow smiley face pixels present.
        assert!(count_color(&img_normal, [0xFF, 0xFF, 0x00, 0xFF]) > 80);

        // Surprised smiley render differs from Normal.
        let (x22, y22) = cell_center_px(2, 2);
        game.wm_lbuttondown(x22, y22);
        let img_surprised = game.render_rgba32(w, h);
        assert_ne!(img_normal, img_surprised);

        // Reveal (2, 2) -> digit '1' renders authentic blue [0x00, 0x00, 0xFF, 0xFF] pixels.
        game.wm_lbuttonup(x22, y22);
        let img_revealed = game.render_rgba32(w, h);
        assert!(count_color(&img_revealed, [0x00, 0x00, 0xFF, 0xFF]) > 15);

        // Flag (1, 1) adds red flag pixels; over-flagging renders negative LED counter.
        let red_before = count_color(&img_revealed, [0xFF, 0x00, 0x00, 0xFF]);
        game.right_click_cell(1, 1);
        game.right_click_cell(1, 2);
        game.right_click_cell(1, 3); // mines_remaining == -1
        assert_eq!(game.mines_remaining, -1);
        let img_flagged = game.render_rgba32(w, h);
        assert_ne!(img_flagged, img_revealed);
        assert!(count_color(&img_flagged, [0xFF, 0x00, 0x00, 0xFF]) != red_before);

        // XYZZY cheat pixel at (0, 0): black over mine (9, 9), white over safe (5, 5).
        for vk in CHEAT_XYZZY {
            game.wm_keydown(vk);
        }
        game.wm_keydown(0x0010);
        let (x99, y99) = cell_center_px(9, 9);
        game.wm_mousemove(x99, y99);
        let img_cheat_mine = game.render_rgba32(w, h);
        assert_eq!(&img_cheat_mine[0..4], &[0x00, 0x00, 0x00, 0xFF]);

        let (x55, y55) = cell_center_px(5, 5);
        game.wm_mousemove(x55, y55);
        let img_cheat_safe = game.render_rgba32(w, h);
        assert_eq!(&img_cheat_safe[0..4], &[0xFF, 0xFF, 0xFF, 0xFF]);

        // Clicking mine (9, 9) produces red blast mine background and Dead smiley.
        game.left_click_cell(9, 9);
        assert_eq!(game.status, GameStatus::Lost);
        assert_eq!(game.smiley, SmileyState::Dead);
        let img_lost = game.render_rgba32(w, h);
        assert!(count_color(&img_lost, [0xFF, 0x00, 0x00, 0xFF]) > 80);

        // Monochrome mode removes yellow and blue pixels.
        game.wm_command(IDM_COLOR);
        assert!(!game.color_enabled);
        let img_mono = game.render_rgba32(w, h);
        assert_eq!(count_color(&img_mono, [0xFF, 0xFF, 0x00, 0xFF]), 0);
        assert_eq!(count_color(&img_mono, [0x00, 0x00, 0xFF, 0xFF]), 0);
    }

    #[test]
    fn win_smiley_f2_smiley_reset_and_dialog_host_truetype_routing() {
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

        let mut game = make_deterministic_board(9, 9, &[(1, 1)]);
        let client = game.client_size();
        let (w, h) = (client.w as u32, client.h as u32);
        let frame_start = game.render_rgba32(w, h);

        // Revealing a zero-adjacent cell flood-fills all 80 safe cells -> Won + Cool smiley.
        game.left_click_cell(9, 9);
        assert_eq!(game.status, GameStatus::Won);
        assert_eq!(game.smiley, SmileyState::Cool);
        // Dismiss any high-score dialog to inspect the won board frame.
        game.active_dialog = None;
        let frame_won = game.render_rgba32(w, h);
        assert_ne!(frame_start, frame_won);

        // Clicking the smiley button resets to Playing + Normal smiley and distinct frame.
        let sr = game.smiley_rect();
        assert!(game.wm_lbuttondown(sr.x + 12, sr.y + 12));
        assert!(game.wm_lbuttonup(sr.x + 12, sr.y + 12));
        assert_eq!(game.status, GameStatus::Playing);
        assert_eq!(game.smiley, SmileyState::Normal);
        let frame_reset = game.render_rgba32(w, h);
        assert_ne!(frame_won, frame_reset);

        // Opening Best Times dialog routes dialog text through host TrueType renderer.
        assert!(game.wm_command(IDM_BEST_TIMES));
        assert!(game.active_dialog().is_some());
        DRAW_CALLS.store(0, Ordering::SeqCst);
        {
            let _guard = crate::ported::text_render::install_host_text_renderer(
                mock_draw,
                mock_measure,
            );
            let _ = game.render_rgba32(320, 200);
        }
        assert!(
            DRAW_CALLS.load(Ordering::SeqCst) > 0,
            "Minesweeper dialogs must route text through host TrueType renderer"
        );
    }

    #[test]
    fn smiley_button_leds_and_grid_bevels_align_without_clipping() {
        let mut game = make_deterministic_board(9, 9, &[(1, 1)]);
        let sz = game.client_size();
        let (w, h) = (sz.w as u32, sz.h as u32);
        let sr = game.smiley_rect();

        let px_at = |buf: &[u8], x: i32, y: i32| -> [u8; 4] {
            let off = ((y as usize) * (w as usize) + (x as usize)) * 4;
            [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]
        };

        // Normal state: outer dark border and 2px raised bevel remain intact around smiley circle.
        let normal = game.render_rgba32(w, h);
        assert_eq!(px_at(&normal, sr.x, sr.y), [0x80, 0x80, 0x80, 0xFF]);
        assert_eq!(px_at(&normal, sr.x + 1, sr.y + 1), [0xFF, 0xFF, 0xFF, 0xFF]);
        assert_eq!(px_at(&normal, sr.x + 22, sr.y + 22), [0x80, 0x80, 0x80, 0xFF]);
        // Center of smiley face is bright yellow.
        assert_eq!(px_at(&normal, sr.x + 11, sr.y + 11), [0xFF, 0xFF, 0x00, 0xFF]);

        // Pressed state: shifted smiley stays strictly inside the 24x24 button frame.
        game.smiley = SmileyState::Pressed;
        let pressed = game.render_rgba32(w, h);
        assert_eq!(px_at(&pressed, sr.x + 23, sr.y + 12), [0x80, 0x80, 0x80, 0xFF]);
        assert_eq!(px_at(&pressed, sr.x + 12, sr.y + 23), [0x80, 0x80, 0x80, 0xFF]);
        assert_eq!(px_at(&pressed, sr.x + 12, sr.y + 12), [0xFF, 0xFF, 0x00, 0xFF]);

        // Left and right LED counters have crisp sunken bevels and black backing.
        assert_eq!(px_at(&normal, 16, 15), [0x80, 0x80, 0x80, 0xFF]);
        assert_eq!(px_at(&normal, 17, 16), [0x00, 0x00, 0x00, 0xFF]);
        assert_eq!(px_at(&normal, sz.w - 57, 15), [0x80, 0x80, 0x80, 0xFF]);
        assert_eq!(px_at(&normal, sz.w - 56, 16), [0x00, 0x00, 0x00, 0xFF]);

        // First grid cell at (12, 55) has crisp 2px raised 3D bevel.
        assert_eq!(px_at(&normal, 12, 55), [0xFF, 0xFF, 0xFF, 0xFF]);
        assert_eq!(px_at(&normal, 13, 56), [0xFF, 0xFF, 0xFF, 0xFF]);
        assert_eq!(px_at(&normal, 27, 70), [0x80, 0x80, 0x80, 0xFF]);
        assert_eq!(px_at(&normal, 26, 69), [0x80, 0x80, 0x80, 0xFF]);
    }
}
