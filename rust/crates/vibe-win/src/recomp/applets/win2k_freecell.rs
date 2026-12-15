//! Reassembled Windows 2000/XP FreeCell (`freecell.exe`, 55296 bytes, x86, entry 0x5438).
//!
//! All 6 `RT_DIALOG` templates (`505`, `GAMENUM`, `MOVECOL`, `STATS`, `YOULOSE`, `YOUWIN`;
//! 25 total `DLGITEMTEMPLATE` controls), the `FREEMENU` `RT_MENU` tree, the `FREEMENU`
//! `RT_ACCELERATOR` table (8 entries), and all 21 `RT_STRING` entries are embedded verbatim
//! from `/tmp/recomp-pe/win2k-freecell_winxp.rsrc.json`.
//!
//! `WinMain` (`0x1002228`), `InitInstance` (`0x10015F0`), `MainWndProc` (`0x1001AF9`),
//! `DealGame` (`0x100317F`), `UndoMove` (`0x1003FCD`), `RecordLoss` (`0x1003E12`),
//! `CalcWinPercent` (`0x1002330`), and all 6 `DlgProc` routines (`0x10029F1`, `0x10024D4`,
//! `0x100248A`, `0x1002671`, `0x10025A5`, `0x10022AF`) are reassembled in safe Rust.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "freecell.exe";
pub const PE_IMAGE_BYTES: usize = 55_296;
pub const PE_ENTRY_RVA: u32 = 0x5438;
pub const WINDOW_CLASS_NAME: &str = "FreeWClass";

// Authentic freecell.exe WM_COMMAND identifiers (FREEMENU).
pub const IDM_ABOUT: u32 = 101;
pub const IDM_NEWGAME: u32 = 102;
pub const IDM_SELECTGAME: u32 = 103;
pub const IDM_STATS: u32 = 105;
pub const IDM_HELP_CONTENTS: u32 = 106;
pub const IDM_RESTART: u32 = 107;
pub const IDM_EXIT: u32 = 108;
pub const IDM_OPTIONS: u32 = 109;
pub const IDM_HELP_SEARCH: u32 = 110;
pub const IDM_HELP_HOWTO: u32 = 111;
pub const IDM_CHEAT: u32 = 114;
pub const IDM_UNDO: u32 = 115;

// Authentic freecell.exe dialog resource identifiers and PE resource names.
pub const IDD_GAMENUM: u32 = 500;
pub const IDD_MOVECOL: u32 = 501;
pub const IDD_STATS: u32 = 502;
pub const IDD_YOULOSE: u32 = 503;
pub const IDD_YOUWIN: u32 = 504;
pub const IDD_OPTIONS: u32 = 505;

pub const DLG_NAME_GAMENUM: &str = "GAMENUM";
pub const DLG_NAME_MOVECOL: &str = "MOVECOL";
pub const DLG_NAME_STATS: &str = "STATS";
pub const DLG_NAME_YOULOSE: &str = "YOULOSE";
pub const DLG_NAME_YOUWIN: &str = "YOUWIN";

// Standard Win32 and freecell.exe dialog control IDs.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDABORT: u32 = 3;
pub const IDRETRY: u32 = 4;
pub const IDIGNORE: u32 = 5;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;

pub const IDC_MOVECOL: u32 = 201;
pub const IDC_SINGLE: u32 = 202;
pub const IDC_GAMENUM: u32 = 203;
pub const IDC_SAMEGAME: u32 = 205;
pub const IDC_CLEAR: u32 = 207;
pub const IDC_SELECTGAME: u32 = 208;
pub const IDC_MESSAGES: u32 = 209;
pub const IDC_QUICK: u32 = 210;
pub const IDC_DBLCLICK: u32 = 211;
pub const IDC_STATS_SESSION: u32 = 212;
pub const IDC_STATS_TOTAL: u32 = 213;
pub const IDC_STATS_STREAKS: u32 = 214;

/// Sentinel seed written by `GameNumDlgProc` (`0x10024D4`) on Cancel.
pub const SEED_CANCELLED: i32 = 1_000_001;
pub const MAX_GAME_NUMBER: i32 = 1_000_000;

pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 148,
        y: 9,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 148,
        y: 26,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 209,
        class_name: "BUTTON",
        text: "Display &messages on illegal moves",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 6,
        y: 9,
        cx: 136,
        cy: 10,
    },
    RecompControlSpec {
        id: 210,
        class_name: "BUTTON",
        text: "&Quick play (no animation)",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 6,
        y: 26,
        cx: 136,
        cy: 10,
    },
    RecompControlSpec {
        id: 211,
        class_name: "BUTTON",
        text: "&Double click moves card to free cell",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 6,
        y: 43,
        cx: 136,
        cy: 10,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "FreeCell Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x00C8_20C4,
    ex_style: 0x0000_0000,
    x: 58,
    y: 68,
    cx: 203,
    cy: 63,
    controls: DLG_OPTIONS_CONTROLS,
};

pub const DLG_GAMENUM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Select a game number",
        style: 0x5000_0001,
        ex_style: 0x0000_0000,
        x: 0,
        y: 7,
        cx: 121,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "from 1 to 1000000",
        style: 0x5000_0001,
        ex_style: 0x0000_0000,
        x: 0,
        y: 17,
        cx: 121,
        cy: 8,
    },
    RecompControlSpec {
        id: 203,
        class_name: "EDIT",
        text: "",
        style: 0x5081_0000,
        ex_style: 0x0000_0000,
        x: 45,
        y: 32,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 40,
        y: 54,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_GAMENUM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_GAMENUM,
    title: "Game Number",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x00C8_20C0,
    ex_style: 0x0000_0000,
    x: 40,
    y: 40,
    cx: 120,
    cy: 75,
    controls: DLG_GAMENUM_CONTROLS,
};

pub const DLG_MOVECOL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 201,
        class_name: "BUTTON",
        text: "Move &column",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 30,
        y: 15,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 202,
        class_name: "BUTTON",
        text: "Move &single card",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 30,
        y: 35,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 55,
        y: 57,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_MOVECOL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MOVECOL,
    title: "Move to Empty Column...",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x00C0_00C0,
    ex_style: 0x0000_0000,
    x: 40,
    y: 40,
    cx: 150,
    cy: 80,
    controls: DLG_MOVECOL_CONTROLS,
};

pub const DLG_STATS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 212,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 11,
        y: 10,
        cx: 130,
        cy: 30,
    },
    RecompControlSpec {
        id: 213,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 11,
        y: 42,
        cx: 130,
        cy: 30,
    },
    RecompControlSpec {
        id: 214,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 11,
        y: 74,
        cx: 130,
        cy: 40,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 20,
        y: 115,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 207,
        class_name: "BUTTON",
        text: "&Clear",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 90,
        y: 115,
        cx: 40,
        cy: 14,
    },
];

pub const DLG_STATS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_STATS,
    title: "FreeCell Statistics",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x00C8_20C0,
    ex_style: 0x0000_0000,
    x: 84,
    y: 47,
    cx: 150,
    cy: 135,
    controls: DLG_STATS_CONTROLS,
};

pub const DLG_YOULOSE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Sorry, you lose.There are no more legal moves.\nDo you want to play again?",
        style: 0x5000_0000,
        ex_style: 0x0000_0000,
        x: 15,
        y: 6,
        cx: 120,
        cy: 40,
    },
    RecompControlSpec {
        id: 6,
        class_name: "BUTTON",
        text: "&Yes",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 15,
        y: 70,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 7,
        class_name: "BUTTON",
        text: "&No",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 80,
        y: 70,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 205,
        class_name: "BUTTON",
        text: "&Same game",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 55,
        cx: 62,
        cy: 12,
    },
];

pub const DLG_YOULOSE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_YOULOSE,
    title: "Game Over",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x00C0_00C0,
    ex_style: 0x0000_0000,
    x: 60,
    y: 60,
    cx: 135,
    cy: 90,
    controls: DLG_YOULOSE_CONTROLS,
};

pub const DLG_YOUWIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Congratulations, you win!\n \nDo you want to play again?",
        style: 0x5000_0001,
        ex_style: 0x0000_0000,
        x: 15,
        y: 8,
        cx: 105,
        cy: 31,
    },
    RecompControlSpec {
        id: 6,
        class_name: "BUTTON",
        text: "&Yes",
        style: 0x5001_0001,
        ex_style: 0x0000_0000,
        x: 15,
        y: 58,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 7,
        class_name: "BUTTON",
        text: "&No",
        style: 0x5001_0000,
        ex_style: 0x0000_0000,
        x: 80,
        y: 58,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 208,
        class_name: "BUTTON",
        text: "&Select game",
        style: 0x5001_0003,
        ex_style: 0x0000_0000,
        x: 15,
        y: 43,
        cx: 63,
        cy: 12,
    },
];

pub const DLG_YOUWIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_YOUWIN,
    title: "Game Over",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C0_00C0,
    ex_style: 0x0000_0000,
    x: 172,
    y: 85,
    cx: 135,
    cy: 80,
    controls: DLG_YOUWIN_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_OPTIONS,
    &DLG_GAMENUM,
    &DLG_MOVECOL,
    &DLG_STATS,
    &DLG_YOULOSE,
    &DLG_YOUWIN,
];

const MENU_GAME_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 102,
        flags: 0,
        text: "&New Game\tF2",
        children: &[],
    },
    RecompMenuItem {
        id: 103,
        flags: 0,
        text: "&Select Game\tF3",
        children: &[],
    },
    RecompMenuItem {
        id: 107,
        flags: 1,
        text: "&Restart Game",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 105,
        flags: 0,
        text: "S&tatistics...\tF4",
        children: &[],
    },
    RecompMenuItem {
        id: 109,
        flags: 0,
        text: "&Options...\tF5",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 115,
        flags: 1,
        text: "&Undo\tF10",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 108,
        flags: 128,
        text: "E&xit",
        children: &[],
    },
];

const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 106,
        flags: 0,
        text: "&Contents\t F1",
        children: &[],
    },
    RecompMenuItem {
        id: 110,
        flags: 0,
        text: "&Search for Help on...",
        children: &[],
    },
    RecompMenuItem {
        id: 111,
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
        id: 101,
        flags: 128,
        text: "&About FreeCell...",
        children: &[],
    },
];

pub const MENU_FREEMENU: &[RecompMenuItem] = &[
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

pub const ACCEL_FREEMENU: &[RecompAccel] = &[
    RecompAccel {
        virt: 1,
        key: 112,
        cmd: 106,
    },
    RecompAccel {
        virt: 5,
        key: 112,
        cmd: 106,
    },
    RecompAccel {
        virt: 1,
        key: 113,
        cmd: 102,
    },
    RecompAccel {
        virt: 1,
        key: 114,
        cmd: 103,
    },
    RecompAccel {
        virt: 1,
        key: 115,
        cmd: 105,
    },
    RecompAccel {
        virt: 1,
        key: 116,
        cmd: 109,
    },
    RecompAccel {
        virt: 1,
        key: 121,
        cmd: 115,
    },
    RecompAccel {
        virt: 141,
        key: 121,
        cmd: 114,
    },
];

pub const STRINGS: &[(u32, &str)] = &[
    (301, "FreeCell"),
    (302, "by Jim Horne"),
    (303, "FreeCell Game #%d"),
    (
        304,
        "Out of memory.  Close other applications and try again.",
    ),
    (305, "Do you want to resign this game?"),
    (306, "That move is not allowed."),
    (
        307,
        "That move requires moving %u cards.You only have enough free space to move %u.",
    ),
    (308, "Cards Left: %u"),
    (309, "Are you sure you want to delete all statistics?"),
    (310, "1 win"),
    (311, "1 loss"),
    (312, "%u wins"),
    (313, "%u losses"),
    (314, "How to Play"),
    (315, "Commands"),
    (316, "streak"),
    (317, "stype"),
    (318, "FreeCell"),
    (
        319,
        "This session\t\t\t%u%%\n\twon:\t\t%u \n\tlost:\t\t%u%\n\n",
    ),
    (
        320,
        "Total\t\t\t\t%u%%\n\twon:\t\t%u \n\tlost:\t\t%u%\n\n",
    ),
    (
        321,
        "Streaks\n\twins:\t\t%u \n\tlosses:\t\t%u% \n\tcurrent:\t\t%s",
    ),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

/// Looks up a dialog template by numeric resource ID.
pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

/// Looks up a dialog template by PE resource name (case-insensitive).
pub fn dialog_spec_by_name(name: &str) -> Option<&'static RecompDialogSpec> {
    if name.eq_ignore_ascii_case(DLG_NAME_GAMENUM) {
        Some(&DLG_GAMENUM)
    } else if name.eq_ignore_ascii_case(DLG_NAME_MOVECOL) {
        Some(&DLG_MOVECOL)
    } else if name.eq_ignore_ascii_case(DLG_NAME_STATS) {
        Some(&DLG_STATS)
    } else if name.eq_ignore_ascii_case(DLG_NAME_YOULOSE) {
        Some(&DLG_YOULOSE)
    } else if name.eq_ignore_ascii_case(DLG_NAME_YOUWIN) {
        Some(&DLG_YOUWIN)
    } else if name == "505" {
        Some(&DLG_OPTIONS)
    } else {
        None
    }
}

/// Exact win percentage calculation from `sub_1002330`:
/// `(won + lost + 200 * won) / (2 * (won + lost))`, capped at 99 when `lost != 0`.
pub const fn calc_win_percent(won: u32, lost: u32) -> u32 {
    let total = won.saturating_add(lost);
    if total == 0 {
        return 0;
    }
    let pct = (total as u64 + 200u64 * won as u64) / (2u64 * total as u64);
    let pct = pct as u32;
    if pct >= 100 && lost != 0 {
        99
    } else {
        pct
    }
}

/// Persistent FreeCell options loaded by `sub_1002B37` and edited by `DLG_OPTIONS` (`0x10029F1`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FreeCellOptions {
    pub messages_on_illegal: bool,
    pub quick_play: bool,
    pub dblclick_to_freecell: bool,
}

impl Default for FreeCellOptions {
    fn default() -> Self {
        Self {
            messages_on_illegal: true,
            quick_play: false,
            dblclick_to_freecell: true,
        }
    }
}

/// Streak polarity stored in registry value `stype` (`1` = win streak, `0` = loss streak).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StreakKind {
    #[default]
    None,
    Wins,
    Losses,
}

/// Session and total statistics managed by `DialogFunc` (`0x1002671`) and `sub_1003E12`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FreeCellStats {
    pub session_won: u32,
    pub session_lost: u32,
    pub total_won: u32,
    pub total_lost: u32,
    pub best_win_streak: u32,
    pub best_loss_streak: u32,
    pub current_streak: u32,
    pub current_streak_kind: StreakKind,
}

impl FreeCellStats {
    pub fn record_win(&mut self) {
        self.session_won = self.session_won.saturating_add(1);
        self.total_won = self.total_won.saturating_add(1);
        if self.current_streak_kind == StreakKind::Wins {
            self.current_streak = self.current_streak.saturating_add(1);
        } else {
            self.current_streak_kind = StreakKind::Wins;
            self.current_streak = 1;
        }
        if self.current_streak > self.best_win_streak {
            self.best_win_streak = self.current_streak;
        }
    }

    pub fn record_loss(&mut self) {
        self.session_lost = self.session_lost.saturating_add(1);
        self.total_lost = self.total_lost.saturating_add(1);
        if self.current_streak_kind == StreakKind::Losses {
            self.current_streak = self.current_streak.saturating_add(1);
        } else {
            self.current_streak_kind = StreakKind::Losses;
            self.current_streak = 1;
        }
        if self.current_streak > self.best_loss_streak {
            self.best_loss_streak = self.current_streak;
        }
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }

    pub fn format_current_streak(&self) -> String {
        if self.current_streak == 0 || self.current_streak_kind == StreakKind::None {
            return "0".to_string();
        }
        match (self.current_streak, self.current_streak_kind) {
            (1, StreakKind::Wins) => load_string(310).unwrap_or("1 win").to_string(),
            (1, StreakKind::Losses) => load_string(311).unwrap_or("1 loss").to_string(),
            (n, StreakKind::Wins) => format!("{n} wins"),
            (n, StreakKind::Losses) => format!("{n} losses"),
            (_, StreakKind::None) => "0".to_string(),
        }
    }
}

/// Outcome of the hidden `Ctrl+Shift+F10` cheat prompt (`IDM_CHEAT = 114`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheatMode {
    None = 0,
    Lose = 1,
    Win = 2,
}

/// Result of `MoveColDlgProc` (`0x100248A`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MoveColChoice {
    MoveColumn = 1,
    MoveSingleCard = 0,
    Cancel = -1,
}

/// Single recorded card transfer used by `UndoMove` (`0x1003FCD`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UndoStep {
    pub from_col: usize,
    pub from_slot: usize,
    pub to_col: usize,
    pub to_slot: usize,
}

/// Live reassembled Windows 2000/XP FreeCell instance.
#[derive(Clone, Debug)]
pub struct Win2kFreeCellRecomp {
    pub root_hwnd: u32,
    pub title: String,
    pub seed: i32,
    pub last_loss_seed: i32,
    pub game_in_progress: bool,
    pub select_game_pref: bool,
    pub restart_enabled: bool,
    pub undo_enabled: bool,
    pub cards_left: u32,
    pub options: FreeCellOptions,
    pub stats: FreeCellStats,
    pub cheat_mode: CheatMode,
    /// Column 0 holds the 4 free cells (`0..4`) and 4 foundation top cards (`4..8`);
    /// columns `1..=8` hold the 8 tableau cascades (`-1` = empty slot).
    pub free_cells: [Option<u8>; 4],
    pub foundations: [Option<u8>; 4],
    pub columns: [Vec<u8>; 8],
    pub undo_steps: Vec<UndoStep>,
    pub active_dialog: Option<RecompDialogTree>,
    pub last_command: Option<u32>,
    pub last_help_topic: Option<&'static str>,
    pub about_requested: bool,
    pub exit_requested: bool,
    next_random_game: i32,
}

impl Default for Win2kFreeCellRecomp {
    fn default() -> Self {
        Self::new(0x0003_0000)
    }
}

impl Win2kFreeCellRecomp {
    /// Initializes a FreeCell window matching `InitInstance` (`0x10015F0`).
    pub fn new(root_hwnd: u32) -> Self {
        Self {
            root_hwnd,
            title: load_string(301).unwrap_or("FreeCell").to_string(),
            seed: 0,
            last_loss_seed: 0,
            game_in_progress: false,
            select_game_pref: false,
            restart_enabled: false,
            undo_enabled: false,
            cards_left: 0,
            options: FreeCellOptions::default(),
            stats: FreeCellStats::default(),
            cheat_mode: CheatMode::None,
            free_cells: [None; 4],
            foundations: [None; 4],
            columns: Default::default(),
            undo_steps: Vec::new(),
            active_dialog: None,
            last_command: None,
            last_help_topic: None,
            about_requested: false,
            exit_requested: false,
            next_random_game: 1,
        }
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    /// Sets the deterministic next game number returned by `IDM_NEWGAME`.
    pub fn set_next_random_game(&mut self, game_number: i32) {
        self.next_random_game = game_number.clamp(1, MAX_GAME_NUMBER);
    }

    /// Deals a FreeCell board using the exact MSVC `srand`/`rand` LCG algorithm
    /// from `sub_100317F` (`0x100317F`), including the `-1` and `-2` Easter egg deals.
    pub fn deal_game(&mut self, game_number: i32) {
        self.seed = game_number;
        self.title = format!("FreeCell Game #{game_number}");
        self.free_cells = [None; 4];
        self.foundations = [None; 4];
        for col in &mut self.columns {
            col.clear();
        }
        self.undo_steps.clear();
        self.undo_enabled = false;

        if game_number == -1 {
            // Unsolvable Easter egg deal #1 from sub_100317F.
            let mut card: i32 = 0;
            for _row in 0..7 {
                for col in 0..4 {
                    if card < 52 {
                        self.columns[col].push(card as u8);
                    }
                    card += 1;
                }
            }
            for _row in 0..6 {
                for col in 4..8 {
                    if card < 52 {
                        self.columns[col].push(card as u8);
                    }
                    card += 1;
                }
            }
        } else if game_number == -2 {
            // Unsolvable Easter egg deal #2 from sub_100317F.
            for col in 0..4 {
                self.columns[col].push((3 - col) as u8);
            }
            let mut card: i32 = 51;
            for _row in 0..6 {
                for col in 0..4 {
                    self.columns[col].push(card as u8);
                    card -= 1;
                }
            }
            for _row in 0..6 {
                for col in 4..8 {
                    self.columns[col].push(card as u8);
                    card -= 1;
                }
            }
        } else {
            // Authentic Microsoft FreeCell MSVC rand() shuffle.
            let mut deck: [u8; 52] = [0; 52];
            for (i, slot) in deck.iter_mut().enumerate() {
                *slot = i as u8;
            }
            let mut rng_state: u32 = game_number as u32;
            let mut remaining: usize = 52;
            for mm in 0..52usize {
                rng_state = rng_state.wrapping_mul(214_013).wrapping_add(2_531_011);
                let r = ((rng_state >> 16) & 0x7FFF) as usize;
                let pick = r % remaining;
                remaining -= 1;
                let card = deck[pick];
                self.columns[mm & 7].push(card);
                deck[pick] = deck[remaining];
            }
        }

        self.cards_left = 52;
        self.game_in_progress = true;
        self.restart_enabled = true;
    }

    /// Records a loss if `seed > 0` and not already recorded for this seed (`sub_1003E12`).
    pub fn record_loss_if_applicable(&mut self) {
        if self.seed > 0 && self.seed != self.last_loss_seed {
            self.stats.record_loss();
        }
        self.last_loss_seed = self.seed;
    }

    /// Returns the card rank (`0` = Ace .. `12` = King) from the `cards.dll` byte ID.
    pub const fn card_rank(card: u8) -> u8 {
        card / 4
    }

    /// Returns the card suit (`0` = Clubs, `1` = Diamonds, `2` = Hearts, `3` = Spades).
    pub const fn card_suit(card: u8) -> u8 {
        card % 4
    }

    /// Returns true if the card is red (Diamonds or Hearts).
    pub const fn card_is_red(card: u8) -> bool {
        matches!(card % 4, 1 | 2)
    }

    /// Returns true if `moving` can legally stack onto `target` in a FreeCell cascade
    /// (alternating color and one rank lower).
    pub const fn can_stack_on_cascade(target: u8, moving: u8) -> bool {
        Self::card_is_red(target) != Self::card_is_red(moving)
            && Self::card_rank(target) == Self::card_rank(moving) + 1
    }

    /// Returns the maximum number of cards movable in a single FreeCell supermove.
    pub fn max_supermove_cards(&self, to_empty_col: bool) -> usize {
        let empty_fc = self.free_cells.iter().filter(|c| c.is_none()).count();
        let empty_cols = self
            .columns
            .iter()
            .filter(|c| c.is_empty())
            .count()
            .saturating_sub(usize::from(to_empty_col));
        (empty_fc + 1) * (1usize << empty_cols.min(6))
    }

    /// Returns true if `card` can be placed onto foundation slot `f_idx` (`0..4`).
    pub fn can_place_on_foundation(&self, card: u8, f_idx: usize) -> bool {
        if f_idx >= 4 || card >= 52 {
            return false;
        }
        match self.foundations[f_idx] {
            None => Self::card_rank(card) == 0,
            Some(top) => {
                Self::card_suit(top) == Self::card_suit(card)
                    && Self::card_rank(card) == Self::card_rank(top) + 1
            }
        }
    }

    fn find_foundation_for_card(&self, card: u8) -> Option<usize> {
        (0..4).find(|&f_idx| self.can_place_on_foundation(card, f_idx))
    }

    fn check_victory_after_foundation(&mut self) {
        if self.cards_left == 0 && self.game_in_progress {
            self.game_in_progress = false;
            self.stats.record_win();
            self.open_dialog(IDD_YOUWIN);
        }
    }

    /// Moves the top card from tableau column `col_idx` (0..8) to the first empty free cell
    /// and pushes an undo step so `IDM_UNDO` (`F10`) can reverse it.
    pub fn move_column_top_to_freecell(&mut self, col_idx: usize) -> bool {
        if col_idx >= 8 {
            return false;
        }
        let Some(fc_idx) = self.free_cells.iter().position(|c| c.is_none()) else {
            return false;
        };
        let Some(card) = self.columns[col_idx].pop() else {
            return false;
        };
        let from_slot = self.columns[col_idx].len();
        self.free_cells[fc_idx] = Some(card);
        self.undo_steps.clear();
        self.undo_steps.push(UndoStep {
            from_col: col_idx + 1,
            from_slot,
            to_col: 0,
            to_slot: fc_idx,
        });
        self.undo_enabled = true;
        true
    }

    /// Moves a valid alternating-color descending run of `count` cards from `src_col` to `dst_col`.
    pub fn move_column_to_column(&mut self, src_col: usize, dst_col: usize, count: usize) -> bool {
        if src_col >= 8 || dst_col >= 8 || src_col == dst_col || count == 0 {
            return false;
        }
        let src_len = self.columns[src_col].len();
        if count > src_len {
            return false;
        }
        let start = src_len - count;
        let run = &self.columns[src_col][start..];
        for pair in run.windows(2) {
            if !Self::can_stack_on_cascade(pair[0], pair[1]) {
                return false;
            }
        }
        let to_empty = self.columns[dst_col].is_empty();
        if count > self.max_supermove_cards(to_empty) {
            return false;
        }
        if let Some(&dst_top) = self.columns[dst_col].last() {
            if !Self::can_stack_on_cascade(dst_top, run[0]) {
                return false;
            }
        }
        let moved: Vec<u8> = self.columns[src_col].drain(start..).collect();
        let dst_start = self.columns[dst_col].len();
        self.columns[dst_col].extend_from_slice(&moved);
        self.undo_steps.clear();
        for i in 0..moved.len() {
            self.undo_steps.push(UndoStep {
                from_col: src_col + 1,
                from_slot: start + i,
                to_col: dst_col + 1,
                to_slot: dst_start + i,
            });
        }
        self.undo_enabled = true;
        true
    }

    /// Moves the card in free cell `fc_idx` (`0..4`) onto tableau column `dst_col` (`0..8`).
    pub fn move_freecell_to_column(&mut self, fc_idx: usize, dst_col: usize) -> bool {
        if fc_idx >= 4 || dst_col >= 8 {
            return false;
        }
        let Some(card) = self.free_cells[fc_idx] else {
            return false;
        };
        if let Some(&dst_top) = self.columns[dst_col].last() {
            if !Self::can_stack_on_cascade(dst_top, card) {
                return false;
            }
        }
        self.free_cells[fc_idx] = None;
        let to_slot = self.columns[dst_col].len();
        self.columns[dst_col].push(card);
        self.undo_steps.clear();
        self.undo_steps.push(UndoStep {
            from_col: 0,
            from_slot: fc_idx,
            to_col: dst_col + 1,
            to_slot,
        });
        self.undo_enabled = true;
        true
    }

    /// Moves the top card of tableau column `src_col` (`0..8`) to a matching foundation slot.
    pub fn move_column_to_foundation(&mut self, src_col: usize) -> bool {
        if src_col >= 8 {
            return false;
        }
        let Some(&card) = self.columns[src_col].last() else {
            return false;
        };
        let Some(f_idx) = self.find_foundation_for_card(card) else {
            return false;
        };
        self.columns[src_col].pop();
        let from_slot = self.columns[src_col].len();
        self.foundations[f_idx] = Some(card);
        self.cards_left = self.cards_left.saturating_sub(1);
        self.undo_steps.clear();
        self.undo_steps.push(UndoStep {
            from_col: src_col + 1,
            from_slot,
            to_col: 0,
            to_slot: 4 + f_idx,
        });
        self.undo_enabled = true;
        self.check_victory_after_foundation();
        true
    }

    /// Moves the card in free cell `fc_idx` (`0..4`) to a matching foundation slot.
    pub fn move_freecell_to_foundation(&mut self, fc_idx: usize) -> bool {
        if fc_idx >= 4 {
            return false;
        }
        let Some(card) = self.free_cells[fc_idx] else {
            return false;
        };
        let Some(f_idx) = self.find_foundation_for_card(card) else {
            return false;
        };
        self.free_cells[fc_idx] = None;
        self.foundations[f_idx] = Some(card);
        self.cards_left = self.cards_left.saturating_sub(1);
        self.undo_steps.clear();
        self.undo_steps.push(UndoStep {
            from_col: 0,
            from_slot: fc_idx,
            to_col: 0,
            to_slot: 4 + f_idx,
        });
        self.undo_enabled = true;
        self.check_victory_after_foundation();
        true
    }

    /// Handles double-clicking a tableau column: auto-moves to foundation if eligible,
    /// otherwise moves the top card to an open free cell when `dblclick_to_freecell` is enabled.
    pub fn double_click_column(&mut self, col_idx: usize) -> bool {
        if self.move_column_to_foundation(col_idx) {
            return true;
        }
        if self.options.dblclick_to_freecell {
            return self.move_column_top_to_freecell(col_idx);
        }
        false
    }

    /// Handles double-clicking a free cell: auto-moves to foundation if eligible.
    pub fn double_click_freecell(&mut self, fc_idx: usize) -> bool {
        self.move_freecell_to_foundation(fc_idx)
    }

    /// Reverses the last move group (`sub_1003FCD` / `IDM_UNDO`) and disables Undo.
    pub fn undo_last_move(&mut self) -> bool {
        if self.undo_steps.is_empty() {
            return false;
        }
        let same_col_transfer = self.undo_steps.len() > 1
            && self.undo_steps[0].from_col >= 1
            && self.undo_steps[0].to_col >= 1
            && self.undo_steps.iter().all(|s| {
                s.from_col == self.undo_steps[0].from_col && s.to_col == self.undo_steps[0].to_col
            });
        if same_col_transfer {
            let from_idx = self.undo_steps[0].from_col - 1;
            let to_idx = self.undo_steps[0].to_col - 1;
            let count = self.undo_steps.len().min(self.columns[to_idx].len());
            let split = self.columns[to_idx].len() - count;
            let moved: Vec<u8> = self.columns[to_idx].drain(split..).collect();
            self.columns[from_idx].extend_from_slice(&moved);
            self.undo_steps.clear();
            self.undo_enabled = false;
            return true;
        }
        while let Some(step) = self.undo_steps.pop() {
            let card = if step.to_col == 0 {
                if step.to_slot < 4 {
                    self.free_cells[step.to_slot].take()
                } else {
                    let f_idx = step.to_slot - 4;
                    let c = self.foundations[f_idx];
                    self.cards_left = self.cards_left.saturating_add(1);
                    self.foundations[f_idx] = c.and_then(|v| if v >= 4 { Some(v - 4) } else { None });
                    c
                }
            } else {
                self.columns[step.to_col - 1].pop()
            };
            if let Some(c) = card {
                if step.from_col == 0 && step.from_slot < 4 {
                    self.free_cells[step.from_slot] = Some(c);
                } else if step.from_col >= 1 && step.from_col <= 8 {
                    self.columns[step.from_col - 1].push(c);
                }
            }
        }
        self.undo_enabled = false;
        true
    }

    /// Instantiates a modal dialog in exact PE `DLGTEMPLATE` HWND order and runs its
    /// `WM_INITDIALOG` setup matching the decompiled `DlgProc`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec_by_id(res_id)?;
        let mut tree =
            RecompDialogTree::from_spec(spec, self.root_hwnd + 0x100, DialogBaseUnits::MS_SHELL_DLG_8);
        match res_id {
            IDD_OPTIONS => {
                // sub_10029F1 WM_INITDIALOG
                set_checked(&mut tree, IDC_MESSAGES, self.options.messages_on_illegal);
                set_checked(&mut tree, IDC_QUICK, self.options.quick_play);
                set_checked(&mut tree, IDC_DBLCLICK, self.options.dblclick_to_freecell);
            }
            IDD_GAMENUM => {
                // sub_10024D4 WM_INITDIALOG
                tree.set_dlg_item_text(IDC_GAMENUM, self.seed.to_string());
            }
            IDD_STATS => {
                // DialogFunc (0x1002671) WM_INITDIALOG
                let sess_pct = calc_win_percent(self.stats.session_won, self.stats.session_lost);
                let tot_pct = calc_win_percent(self.stats.total_won, self.stats.total_lost);
                let streak_str = self.stats.format_current_streak();
                tree.set_dlg_item_text(
                    IDC_STATS_SESSION,
                    format!(
                        "This session\t\t\t{sess_pct}%\n\twon:\t\t{} \n\tlost:\t\t{}\n\n",
                        self.stats.session_won, self.stats.session_lost
                    ),
                );
                tree.set_dlg_item_text(
                    IDC_STATS_TOTAL,
                    format!(
                        "Total\t\t\t\t{tot_pct}%\n\twon:\t\t{} \n\tlost:\t\t{}\n\n",
                        self.stats.total_won, self.stats.total_lost
                    ),
                );
                tree.set_dlg_item_text(
                    IDC_STATS_STREAKS,
                    format!(
                        "Streaks\n\twins:\t\t{} \n\tlosses:\t\t{} \n\tcurrent:\t\t{streak_str}",
                        self.stats.best_win_streak, self.stats.best_loss_streak
                    ),
                );
            }
            IDD_YOULOSE => {
                // sub_10025A5 WM_INITDIALOG
                self.game_in_progress = false;
                self.record_loss_if_applicable();
                set_checked(&mut tree, IDC_SAMEGAME, true);
            }
            IDD_YOUWIN => {
                // sub_10022AF WM_INITDIALOG
                set_checked(&mut tree, IDC_SELECTGAME, self.select_game_pref);
            }
            IDD_MOVECOL => {}
            _ => {}
        }
        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Instantiates a modal dialog by its PE resource name (`GAMENUM`, `MOVECOL`, `STATS`,
    /// `YOULOSE`, `YOUWIN`, or `"505"`).
    pub fn open_dialog_by_name(&mut self, name: &str) -> Option<&RecompDialogTree> {
        let spec = dialog_spec_by_name(name)?;
        self.open_dialog(spec.res_id)
    }

    /// Dispatches `WM_COMMAND` to the currently open modal dialog matching its decompiled
    /// `DlgProc`. Returns `Some(result_code)` when the dialog closes via `EndDialog`.
    pub fn dialog_command(&mut self, ctrl_id: u32) -> Option<i32> {
        let dlg_id = self.active_dialog.as_ref()?.dialog_res_id;
        match dlg_id {
            IDD_OPTIONS => match ctrl_id {
                IDC_MESSAGES | IDC_QUICK | IDC_DBLCLICK => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, ctrl_id);
                    }
                    None
                }
                IDOK | IDYES => {
                    let dlg = self.active_dialog.take()?;
                    self.options.messages_on_illegal = is_checked(&dlg, IDC_MESSAGES);
                    self.options.quick_play = is_checked(&dlg, IDC_QUICK);
                    self.options.dblclick_to_freecell = is_checked(&dlg, IDC_DBLCLICK);
                    Some(1)
                }
                IDCANCEL | IDNO => {
                    self.active_dialog = None;
                    Some(0)
                }
                _ => None,
            },
            IDD_GAMENUM => match ctrl_id {
                IDOK => {
                    let raw = self
                        .active_dialog
                        .as_ref()?
                        .get_dlg_item_text(IDC_GAMENUM)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let parsed = raw.parse::<i32>().unwrap_or(0);
                    if parsed == 0 || !(-2..=MAX_GAME_NUMBER).contains(&parsed) {
                        self.seed = 0;
                        return Some(0);
                    }
                    self.active_dialog = None;
                    self.deal_game(parsed);
                    Some(1)
                }
                IDCANCEL => {
                    self.seed = SEED_CANCELLED;
                    self.active_dialog = None;
                    Some(1)
                }
                _ => None,
            },
            IDD_MOVECOL => match ctrl_id {
                IDC_MOVECOL => {
                    self.active_dialog = None;
                    Some(MoveColChoice::MoveColumn as i32)
                }
                IDC_SINGLE => {
                    self.active_dialog = None;
                    Some(MoveColChoice::MoveSingleCard as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(MoveColChoice::Cancel as i32)
                }
                _ => None,
            },
            IDD_STATS => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    Some(1)
                }
                IDC_CLEAR => {
                    self.stats.clear();
                    self.active_dialog = None;
                    Some(0)
                }
                _ => None,
            },
            IDD_YOULOSE => match ctrl_id {
                IDC_SAMEGAME => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, IDC_SAMEGAME);
                    }
                    None
                }
                IDOK | IDYES => {
                    let dlg = self.active_dialog.take()?;
                    let same_game = is_checked(&dlg, IDC_SAMEGAME);
                    if same_game {
                        self.wm_command(IDM_RESTART);
                    } else if self.select_game_pref {
                        self.wm_command(IDM_SELECTGAME);
                    } else {
                        self.wm_command(IDM_NEWGAME);
                    }
                    Some(1)
                }
                IDCANCEL | IDNO => {
                    self.seed = 0;
                    self.active_dialog = None;
                    Some(0)
                }
                _ => None,
            },
            IDD_YOUWIN => match ctrl_id {
                IDC_SELECTGAME => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, IDC_SELECTGAME);
                    }
                    None
                }
                IDYES => {
                    let dlg = self.active_dialog.take()?;
                    self.select_game_pref = is_checked(&dlg, IDC_SELECTGAME);
                    if self.select_game_pref {
                        self.wm_command(IDM_SELECTGAME);
                    } else {
                        self.wm_command(IDM_NEWGAME);
                    }
                    Some(IDYES as i32)
                }
                IDCANCEL | IDNO => {
                    self.active_dialog = None;
                    Some(IDNO as i32)
                }
                _ => None,
            },
            _ => None,
        }
    }

    /// Applies the `IDM_CHEAT` (`Ctrl+Shift+F10`) MessageBox choice (`IDABORT` = Win,
    /// `IDRETRY` = Lose, `IDIGNORE` = Cancel), matching `MainWndProc` case `114`.
    pub fn apply_cheat_choice(&mut self, button_id: u32) -> CheatMode {
        self.cheat_mode = match button_id {
            IDABORT => CheatMode::Win,
            IDRETRY => CheatMode::Lose,
            _ => CheatMode::None,
        };
        self.cheat_mode
    }

    /// Dispatches an authentic `freecell.exe` `WM_COMMAND` identifier (`MainWndProc` `0x1001AF9`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_ABOUT => {
                self.about_requested = true;
                true
            }
            IDM_NEWGAME => {
                if self.game_in_progress {
                    self.record_loss_if_applicable();
                }
                self.select_game_pref = false;
                let game_num = self.next_random_game;
                self.next_random_game = (game_num % MAX_GAME_NUMBER) + 1;
                self.deal_game(game_num);
                true
            }
            IDM_SELECTGAME => {
                if self.game_in_progress {
                    self.record_loss_if_applicable();
                }
                self.select_game_pref = true;
                self.open_dialog(IDD_GAMENUM);
                true
            }
            IDM_RESTART => {
                let target_seed = if self.game_in_progress {
                    self.record_loss_if_applicable();
                    self.seed
                } else {
                    self.last_loss_seed
                };
                if target_seed != 0 && target_seed != SEED_CANCELLED {
                    self.deal_game(target_seed);
                }
                true
            }
            IDM_STATS => {
                self.open_dialog(IDD_STATS);
                true
            }
            IDM_OPTIONS => {
                self.open_dialog(IDD_OPTIONS);
                true
            }
            IDM_UNDO => {
                self.undo_last_move();
                true
            }
            IDM_EXIT => {
                if self.game_in_progress {
                    self.record_loss_if_applicable();
                    self.game_in_progress = false;
                }
                self.exit_requested = true;
                true
            }
            IDM_HELP_CONTENTS => {
                self.last_help_topic = Some("freecell.chm#contents");
                true
            }
            IDM_HELP_SEARCH => {
                self.last_help_topic = Some("freecell.chm#search");
                true
            }
            IDM_HELP_HOWTO => {
                self.last_help_topic = Some("NTHelp.chm");
                true
            }
            IDM_CHEAT => {
                // Authentic Ctrl+Shift+F10 "User-Friendly User Interface" prompt.
                self.cheat_mode = CheatMode::None;
                true
            }
            _ => false,
        }
    }

    /// Handles `WM_KEYDOWN` shortcuts (`F2` new deal, `F3` select game, `F4` stats, `F10` undo).
    pub fn wm_keydown(&mut self, vk: u16) -> bool {
        match vk {
            0x0071 => self.wm_command(IDM_NEWGAME),
            0x0072 => self.wm_command(IDM_SELECTGAME),
            0x0073 => self.wm_command(IDM_STATS),
            0x0079 => self.wm_command(IDM_UNDO),
            _ => false,
        }
    }

    /// Translates a Win32 accelerator key using `ACCEL_FREEMENU`.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_FREEMENU
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Renders either the active modal dialog or the green felt FreeCell playfield.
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

        let card_w = ((w as i32 - 36) / 8).clamp(44, 71);
        let card_h = ((card_w * 96) / 71).clamp(60, 96);
        let top_y = 10;

        // 4 Free Cells on top-left.
        for i in 0..4 {
            let x = 8 + (i as i32) * (card_w + 3);
            fc_draw_slot(&mut buf, w, h, x, top_y, card_w, card_h, None);
            if let Some(card) = self.free_cells[i] {
                fc_draw_card(&mut buf, w, h, x, top_y, card_w, card_h, card);
            }
        }

        // Center King emblem box.
        let king_x = (w as i32 - 36) / 2;
        fc_fill_rect(&mut buf, w, h, king_x, top_y + 20, 36, 36, [0xC0, 0xC0, 0xC0, 0xFF]);
        fc_stroke_rect(&mut buf, w, h, king_x, top_y + 20, 36, 36, [0x00, 0x00, 0x00, 0xFF]);
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            king_x + 12,
            top_y + 32,
            "K",
            [0x80, 0x00, 0x00, 0xFF],
            crate::ported::text_render::TextStyle::bold(12.0),
            w as i32,
        );

        // 4 Foundations on top-right.
        let right_base = (w as i32 - 8 - 4 * card_w - 9).max(king_x + 42);
        for i in 0..4 {
            let x = right_base + (i as i32) * (card_w + 3);
            fc_draw_slot(&mut buf, w, h, x, top_y, card_w, card_h, Some("A"));
            if let Some(card) = self.foundations[i] {
                fc_draw_card(&mut buf, w, h, x, top_y, card_w, card_h, card);
            }
        }

        // 8 Tableau columns.
        let col_gap = ((w as i32 - 16 - 8 * card_w) / 7).max(2);
        let tab_y = top_y + card_h + 14;
        for (col_idx, col) in self.columns.iter().enumerate() {
            let x = 8 + (col_idx as i32) * (card_w + col_gap);
            if col.is_empty() {
                fc_stroke_rect(&mut buf, w, h, x, tab_y, card_w, card_h, [0x00, 0x58, 0x00, 0xFF]);
            } else {
                for (row_idx, &card) in col.iter().enumerate() {
                    let y = tab_y + (row_idx as i32) * 18;
                    fc_draw_card(&mut buf, w, h, x, y, card_w, card_h, card);
                }
            }
        }

        // Bottom status strip with game number and cards remaining.
        let bar_h = 20;
        if h as i32 > bar_h {
            let bar_y = h as i32 - bar_h;
            fc_fill_rect(&mut buf, w, h, 0, bar_y, w as i32, bar_h, [0xD4, 0xD0, 0xC8, 0xFF]);
            fc_fill_rect(&mut buf, w, h, 0, bar_y, w as i32, 1, [0x80, 0x80, 0x80, 0xFF]);
            let status = format!("{}   Cards Left: {}", self.title, self.cards_left);
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                8,
                bar_y + 4,
                &status,
                [0x00, 0x00, 0x00, 0xFF],
                crate::ported::text_render::TextStyle::regular(11.0),
                w as i32 - 8,
            );
        }

        buf
    }
}

fn fc_fill_rect(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 4]) {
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

fn fc_stroke_rect(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 4]) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    fc_fill_rect(buf, w, h, x, y, rw, 1, c);
    fc_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, c);
    fc_fill_rect(buf, w, h, x, y, 1, rh, c);
    fc_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, c);
}

fn fc_draw_slot(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    watermark: Option<&str>,
) {
    fc_fill_rect(buf, w, h, x, y, rw, rh, [0x00, 0x6C, 0x00, 0xFF]);
    fc_fill_rect(buf, w, h, x, y, rw, 1, [0x00, 0x40, 0x00, 0xFF]);
    fc_fill_rect(buf, w, h, x, y, 1, rh, [0x00, 0x40, 0x00, 0xFF]);
    fc_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, [0x00, 0xB0, 0x00, 0xFF]);
    fc_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, [0x00, 0xB0, 0x00, 0xFF]);
    if let Some(mark) = watermark {
        crate::ported::text_render::draw_text_rgba32(
            buf,
            w,
            x + rw / 2 - 4,
            y + rh / 2 - 6,
            mark,
            [0x00, 0xA8, 0x00, 0xFF],
            crate::ported::text_render::TextStyle::bold(11.0),
            x + rw,
        );
    }
}

fn fc_card_label(card: u8) -> (&'static str, &'static str) {
    const RANKS: [&str; 13] = [
        "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K",
    ];
    const SUITS: [&str; 4] = ["C", "D", "H", "S"];
    let r = RANKS.get((card / 4) as usize).copied().unwrap_or("?");
    let s = SUITS.get((card % 4) as usize).copied().unwrap_or("?");
    (r, s)
}

fn fc_draw_card(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, card: u8) {
    fc_fill_rect(buf, w, h, x + 1, y + 1, rw - 2, rh - 2, [0xFF, 0xFF, 0xFF, 0xFF]);
    fc_stroke_rect(buf, w, h, x, y, rw, rh, [0x00, 0x00, 0x00, 0xFF]);
    let ink = if Win2kFreeCellRecomp::card_is_red(card) {
        [0xCC, 0x00, 0x00, 0xFF]
    } else {
        [0x10, 0x10, 0x10, 0xFF]
    };
    let (rank, suit) = fc_card_label(card);
    let label = format!("{rank}{suit}");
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_resource_counts_match_freecell_exe() {
        assert_eq!(ALL_DIALOGS.len(), 6);
        assert_eq!(DLG_OPTIONS.controls.len(), 5);
        assert_eq!(DLG_GAMENUM.controls.len(), 4);
        assert_eq!(DLG_MOVECOL.controls.len(), 3);
        assert_eq!(DLG_STATS.controls.len(), 5);
        assert_eq!(DLG_YOULOSE.controls.len(), 4);
        assert_eq!(DLG_YOUWIN.controls.len(), 4);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 25);

        assert_eq!(MENU_FREEMENU.len(), 2);
        assert_eq!(MENU_FREEMENU[0].text, "&Game");
        assert_eq!(MENU_FREEMENU[0].children.len(), 10);
        assert_eq!(MENU_FREEMENU[1].text, "&Help");
        assert_eq!(MENU_FREEMENU[1].children.len(), 5);

        assert_eq!(ACCEL_FREEMENU.len(), 8);
        assert_eq!(STRINGS.len(), 21);
        assert_eq!(load_string(301), Some("FreeCell"));
        assert_eq!(load_string(302), Some("by Jim Horne"));
        assert_eq!(load_string(303), Some("FreeCell Game #%d"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut fc = Win2kFreeCellRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = fc.open_dialog(spec.res_id).expect("dialog opens");
            assert_eq!(tree.dialog_res_id, spec.res_id);
            assert_eq!(tree.title, spec.title);
            assert_eq!(tree.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in tree.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, tree.root_hwnd + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
        assert_eq!(
            fc.open_dialog_by_name("GAMENUM").unwrap().dialog_res_id,
            IDD_GAMENUM
        );
        assert_eq!(
            fc.open_dialog_by_name("Stats").unwrap().dialog_res_id,
            IDD_STATS
        );
    }

    #[test]
    fn wm_command_new_select_restart_undo_options_stats_and_accels() {
        let mut fc = Win2kFreeCellRecomp::default();
        fc.set_next_random_game(617);

        // F2 -> IDM_NEWGAME deals Game #617 (52 cards: 4 columns of 7, 4 columns of 6).
        assert_eq!(fc.translate_accelerator(0x01, 113), Some(IDM_NEWGAME as u16));
        assert!(fc.wm_command(IDM_NEWGAME));
        assert_eq!(fc.seed, 617);
        assert_eq!(fc.title, "FreeCell Game #617");
        assert_eq!(fc.cards_left, 52);
        assert!(fc.restart_enabled);
        assert_eq!(fc.columns[0].len(), 7);
        assert_eq!(fc.columns[3].len(), 7);
        assert_eq!(fc.columns[4].len(), 6);
        assert_eq!(fc.columns[7].len(), 6);

        // Move top card of column 0 to free cell 0, then Undo via F10 -> IDM_UNDO.
        let top_card = *fc.columns[0].last().unwrap();
        assert!(fc.move_column_top_to_freecell(0));
        assert_eq!(fc.free_cells[0], Some(top_card));
        assert!(fc.undo_enabled);
        assert_eq!(fc.translate_accelerator(0x01, 121), Some(IDM_UNDO as u16));
        assert!(fc.wm_command(IDM_UNDO));
        assert_eq!(fc.free_cells[0], None);
        assert_eq!(fc.columns[0].last().copied(), Some(top_card));
        assert!(!fc.undo_enabled);

        // Options dialog (505): toggle Quick play and save with OK.
        assert!(fc.wm_command(IDM_OPTIONS));
        assert_eq!(fc.active_dialog().unwrap().dialog_res_id, IDD_OPTIONS);
        assert_eq!(fc.dialog_command(IDC_QUICK), None);
        assert_eq!(fc.dialog_command(IDOK), Some(1));
        assert!(fc.options.quick_play);
        assert!(fc.options.messages_on_illegal);
        assert!(fc.options.dblclick_to_freecell);

        // Select Game (F3 -> IDM_SELECTGAME) resigns #617 (records 1 loss) and opens GAMENUM.
        assert!(fc.wm_command(IDM_SELECTGAME));
        assert_eq!(fc.stats.session_lost, 1);
        assert_eq!(fc.active_dialog().unwrap().dialog_res_id, IDD_GAMENUM);
        fc.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_GAMENUM, "11982");
        assert_eq!(fc.dialog_command(IDOK), Some(1));
        assert_eq!(fc.seed, 11982);
        assert_eq!(fc.title, "FreeCell Game #11982");

        // Statistics dialog (F4 -> IDM_STATS) displays session/total/streak and Clear resets them.
        assert!(fc.wm_command(IDM_STATS));
        let dlg = fc.active_dialog().unwrap();
        assert_eq!(dlg.dialog_res_id, IDD_STATS);
        assert!(dlg.get_dlg_item_text(IDC_STATS_SESSION).unwrap().contains("lost:\t\t1"));
        assert_eq!(fc.dialog_command(IDC_CLEAR), Some(0));
        assert_eq!(fc.stats.session_lost, 0);
        assert_eq!(fc.stats.total_lost, 0);

        // Cheat accelerator Ctrl+Shift+F10 -> IDM_CHEAT (114).
        assert_eq!(fc.translate_accelerator(0x0D, 121), Some(IDM_CHEAT as u16));
        assert!(fc.wm_command(IDM_CHEAT));
        assert_eq!(fc.apply_cheat_choice(IDABORT), CheatMode::Win);
        assert_eq!(fc.apply_cheat_choice(IDRETRY), CheatMode::Lose);
        assert_eq!(fc.apply_cheat_choice(IDIGNORE), CheatMode::None);

        // Help, About, and Exit.
        assert!(fc.wm_command(IDM_HELP_CONTENTS));
        assert_eq!(fc.last_help_topic, Some("freecell.chm#contents"));
        assert!(fc.wm_command(IDM_ABOUT));
        assert!(fc.about_requested);
        assert!(fc.wm_command(IDM_EXIT));
        assert!(fc.exit_requested);
    }

    #[test]
    fn calc_win_percent_matches_binary_formula() {
        assert_eq!(calc_win_percent(0, 0), 0);
        assert_eq!(calc_win_percent(10, 0), 100);
        assert_eq!(calc_win_percent(199, 1), 99);
        assert_eq!(calc_win_percent(1, 1), 50);
    }

    #[test]
    fn movecol_youlose_youwin_and_easter_egg_deals() {
        let mut fc = Win2kFreeCellRecomp::default();

        // Easter egg deals -1 and -2 from sub_100317F
        fc.deal_game(-1);
        assert_eq!(fc.seed, -1);
        assert_eq!(fc.columns.iter().map(|c| c.len()).sum::<usize>(), 52);
        fc.deal_game(-2);
        assert_eq!(fc.seed, -2);
        assert_eq!(fc.columns.iter().map(|c| c.len()).sum::<usize>(), 52);

        // MOVECOL dialog (0x100248A)
        assert_eq!(fc.open_dialog_by_name("MOVECOL").unwrap().dialog_res_id, IDD_MOVECOL);
        assert_eq!(fc.dialog_command(IDC_MOVECOL), Some(1));
        assert_eq!(fc.open_dialog(IDD_MOVECOL).unwrap().dialog_res_id, IDD_MOVECOL);
        assert_eq!(fc.dialog_command(IDC_SINGLE), Some(0));
        assert_eq!(fc.open_dialog(IDD_MOVECOL).unwrap().dialog_res_id, IDD_MOVECOL);
        assert_eq!(fc.dialog_command(IDCANCEL), Some(-1));

        // YOULOSE dialog (0x10025A5): Same game checked by default -> restarts seed
        fc.deal_game(42);
        assert_eq!(fc.open_dialog_by_name("YOULOSE").unwrap().dialog_res_id, IDD_YOULOSE);
        assert_eq!(fc.stats.session_lost, 1);
        assert_eq!(fc.dialog_command(IDYES), Some(1));
        assert_eq!(fc.seed, 42);
        assert!(fc.game_in_progress);

        // YOUWIN dialog (0x10022AF): toggle Select game -> Yes opens GAMENUM
        assert_eq!(fc.open_dialog_by_name("YOUWIN").unwrap().dialog_res_id, IDD_YOUWIN);
        assert_eq!(fc.dialog_command(IDC_SELECTGAME), None);
        assert_eq!(fc.dialog_command(IDYES), Some(IDYES as i32));
        assert!(fc.select_game_pref);
        assert_eq!(fc.active_dialog().unwrap().dialog_res_id, IDD_GAMENUM);
    }

    #[test]
    fn cascade_foundation_double_click_undo_f2_host_text_and_frame_diffs() {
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

        let mut fc = Win2kFreeCellRecomp::default();
        fc.deal_game(1);
        for col in &mut fc.columns {
            col.clear();
        }
        // Card IDs: rank = id / 4, suit = id % 4 (0=C, 1=D, 2=H, 3=S).
        let six_hearts = 5 * 4 + 2;
        let five_spades = 4 * 4 + 3;
        let four_diamonds = 3 * 4 + 1;
        let ace_clubs = 0;
        let two_clubs = 4;

        fc.columns[0].push(six_hearts);
        fc.columns[1].push(five_spades);
        fc.columns[1].push(four_diamonds);
        fc.columns[2].push(two_clubs);
        fc.columns[2].push(ace_clubs);
        fc.cards_left = 5;

        let frame_initial = fc.render_rgba32(640, 480);

        // Host TrueType text routing check.
        DRAW_CALLS.store(0, Ordering::SeqCst);
        {
            let _guard = crate::ported::text_render::install_host_text_renderer(
                mock_draw,
                mock_measure,
            );
            let _ = fc.render_rgba32(640, 480);
        }
        assert!(
            DRAW_CALLS.load(Ordering::SeqCst) > 0,
            "FreeCell must route text through host TrueType renderer"
        );

        // Invalid same-color stack rejected (6H onto 4D).
        assert!(!fc.move_column_to_column(0, 1, 1));

        // Valid 2-card alternating-color descending supermove: [5S, 4D] onto 6H.
        assert!(fc.move_column_to_column(1, 0, 2));
        assert_eq!(fc.columns[0], vec![six_hearts, five_spades, four_diamonds]);
        assert!(fc.columns[1].is_empty());
        let frame_after_cascade = fc.render_rgba32(640, 480);
        assert_ne!(frame_initial, frame_after_cascade);

        // Undo preserves exact 2-card order.
        assert!(fc.undo_last_move());
        assert_eq!(fc.columns[0], vec![six_hearts]);
        assert_eq!(fc.columns[1], vec![five_spades, four_diamonds]);

        // Double-click column 2 auto-moves Ace of Clubs, then Two of Clubs to foundation 0.
        assert!(fc.double_click_column(2));
        assert_eq!(fc.foundations[0], Some(ace_clubs));
        assert_eq!(fc.cards_left, 4);
        assert!(fc.double_click_column(2));
        assert_eq!(fc.foundations[0], Some(two_clubs));
        assert_eq!(fc.cards_left, 3);
        let frame_after_found = fc.render_rgba32(640, 480);
        assert_ne!(frame_initial, frame_after_found);

        // F2 new deal resets board to 52 cards and changes rendered frame.
        fc.set_next_random_game(42);
        assert!(fc.wm_keydown(0x0071));
        assert_eq!(fc.seed, 42);
        assert_eq!(fc.cards_left, 52);
        let frame_after_f2 = fc.render_rgba32(640, 480);
        assert_ne!(frame_after_found, frame_after_f2);
    }
}
