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

    /// Reassembled `WM_KEYDOWN` cheat handler (`sub_1001BC9`).
    pub fn wm_keydown(&mut self, vk: u16) {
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
        let tree = RecompDialogTree {
            dialog_res_id: 0,
            root_hwnd: self.root_hwnd,
            title: self.title.clone(),
            client_size: self.client_size(),
            base_units: DialogBaseUnits::MS_SHELL_DLG_8,
            children: Vec::new(),
        };
        tree.render_rgba32(width, height, [0xC0, 0xC0, 0xC0, 0xFF])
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
}
