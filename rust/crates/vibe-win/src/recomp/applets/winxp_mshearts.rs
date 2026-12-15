//! Reassembled Windows XP Microsoft Hearts (`mshearts.exe`, 126976 bytes, x86, entry 0xAA30).
//!
//! All 5 `RT_DIALOG` templates (`501`, `502`, `503`, `505`, `506`; 23 total `DLGITEMTEMPLATE`
//! controls), the `HEARTSMENU` `RT_MENU` tree, the `HEARTSACCEL` `RT_ACCELERATOR` table
//! (7 entries), and all 53 `RT_STRING` entries are embedded verbatim from
//! `/tmp/recomp-pe/winxp-mshearts_winxp.rsrc.json`.
//!
//! `CTheApp::InitInstance` (`0x1007D0A`), `CMainWindow::CMainWindow` (`0x1006FC7`),
//! `CMainWindow::messageMap` (`0x1001E48`, 22 entries), `CMainWindow::OnCreate` (`0x10073F0`),
//! `CMainWindow::OnNewGame` (`0x1007E18`), `CMainWindow::Deal` (`0x1007F89`),
//! `CMainWindow::OnCardPlayed` (`0x10079CD`), `CMainWindow::EndTrick` (`0x1008A1F`),
//! `CMainWindow::OnCheat` (`0x1007272`), `CMainWindow::OnSound` (`0x1007BD6`),
//! `CMainWindow::OnWelcome` (`0x100A2CD`), and all 5 MFC dialog classes (`CQuoteDlg` `0x1005658`,
//! `CScoreDlg` `0x100506D`, `CWelcomeDlg` `0x10056EB`, `COptionsDlg` `0x1005831`,
//! `CLocateDlg` `0x10059B2`) are reassembled in safe Rust.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

pub const PE_FILE_NAME: &str = "mshearts.exe";
pub const PE_IMAGE_BYTES: usize = 126_976;
pub const PE_ENTRY_RVA: u32 = 0xAA30;
pub const REG_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\Hearts";

// Authentic mshearts.exe CMainWindow WM_COMMAND identifiers (AFX_MSGMAP at 0x1001E48).
pub const IDM_ABOUT: u32 = 101;
pub const IDM_NEWGAME: u32 = 102;
pub const IDM_EXIT: u32 = 103;
pub const IDM_HELP: u32 = 106;
pub const IDM_BOSSKEY: u32 = 114;
pub const IDC_PASS_BUTTON: u32 = 115;
pub const IDM_ENABLE_BUTTON: u32 = 116;
pub const IDM_DISABLE_BUTTON: u32 = 117;
pub const IDM_CHEAT: u32 = 121;
pub const IDM_CARD_PLAYED: u32 = 123;
pub const IDM_SOUND: u32 = 124;
pub const IDM_SCORE: u32 = 125;
pub const IDM_WELCOME: u32 = 126;
pub const IDM_QUOTE: u32 = 127;
pub const IDM_OPTIONS: u32 = 128;

// Authentic mshearts.exe RT_DIALOG resource identifiers.
pub const IDD_QUOTE: u32 = 501;
pub const IDD_SCORE: u32 = 502;
pub const IDD_WELCOME: u32 = 503;
pub const IDD_OPTIONS: u32 = 505;
pub const IDD_LOCATE: u32 = 506;

// Standard Win32 and mshearts.exe dialog control identifiers.
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 65_535;
pub const IDC_WELCOME_NAME: u32 = 201;
pub const IDC_LOCATE_SERVER: u32 = 204;
pub const IDC_SPEED_SLOW: u32 = 215;
pub const IDC_SPEED_NORMAL: u32 = 216;
pub const IDC_SPEED_FAST: u32 = 217;
pub const IDC_P1NAME: u32 = 218;
pub const IDC_P2NAME: u32 = 219;
pub const IDC_P3NAME: u32 = 220;

// Animation step constants from CMainWindow::OnCreate (0x1007629) and COptionsDlg::OnOK (0x100584E).
pub const SPEED_STEP_SLOW: u32 = 5;
pub const SPEED_STEP_NORMAL: u32 = 15;
pub const SPEED_STEP_FAST: u32 = 60;

// Sound resource identifiers passed to PlaySound helper sub_10098D5.
pub const SOUND_STOP: u32 = 0;
pub const SOUND_HEARTS_BROKEN: u32 = 401;
pub const SOUND_QUEEN_OF_SPADES: u32 = 402;

// cards.dll card encoding: suit = card % 4 (0=club, 1=diamond, 2=heart, 3=spade), rank = card / 4.
pub const CARD_TWO_OF_CLUBS: u8 = 4;
pub const CARD_QUEEN_OF_SPADES: u8 = 47;
pub const SUIT_CLUB: u8 = 0;
pub const SUIT_DIAMOND: u8 = 1;
pub const SUIT_HEART: u8 = 2;
pub const SUIT_SPADE: u8 = 3;

// Main window background RGB(0, 127, 0) = 32512 (0x007F00) from CMainWindow::CMainWindow (0x100709C).
pub const FELT_BG_RGBA: [u8; 4] = [0x00, 0x7F, 0x00, 0xFF];
pub const DIALOG_BG_RGBA: [u8; 4] = [0xD4, 0xD0, 0xC8, 0xFF];

// ---------------------------------------------------------------------------
// Exact extracted RT_DIALOG templates from winxp-mshearts_winxp.rsrc.json
// ---------------------------------------------------------------------------

pub const DLG_QUOTE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "I come not, friends, to steal away your hearts...",
        style: 1342308353,
        ex_style: 0,
        x: 50,
        y: 5,
        cx: 104,
        cy: 17,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "- Julius Caesar, Act III, scene ii",
        style: 1342308353,
        ex_style: 0,
        x: 50,
        y: 30,
        cx: 104,
        cy: 9,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 1342242817,
        ex_style: 0,
        x: 76,
        y: 52,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_QUOTE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_QUOTE,
    title: "Quote for The Microsoft Hearts Network",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429026500,
    ex_style: 0,
    x: 25,
    y: 50,
    cx: 165,
    cy: 73,
    controls: DLG_QUOTE_CONTROLS,
};

pub const DLG_SCORE_CONTROLS: &[RecompControlSpec] = &[RecompControlSpec {
    id: 1,
    class_name: "BUTTON",
    text: "OK",
    style: 1342242817,
    ex_style: 0,
    x: 190,
    y: 14,
    cx: 40,
    cy: 14,
}];

pub const DLG_SCORE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SCORE,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429026500,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 238,
    cy: 112,
    controls: DLG_SCORE_CONTROLS,
};

pub const DLG_WELCOME_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Welcome to the Microsoft Hearts Network.",
        style: 1342177280,
        ex_style: 0,
        x: 15,
        y: 12,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "What is your name?",
        style: 1342308352,
        ex_style: 0,
        x: 15,
        y: 27,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: 201,
        class_name: "EDIT",
        text: "",
        style: 1350631552,
        ex_style: 0,
        x: 95,
        y: 25,
        cx: 65,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 1342242817,
        ex_style: 0,
        x: 176,
        y: 7,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Quit",
        style: 1342242816,
        ex_style: 0,
        x: 176,
        y: 24,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_WELCOME: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WELCOME,
    title: "The Microsoft Hearts Network",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429026500,
    ex_style: 0,
    x: 10,
    y: 26,
    cx: 235,
    cy: 50,
    controls: DLG_WELCOME_CONTROLS,
};

pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 1342242817,
        ex_style: 0,
        x: 124,
        y: 9,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 1342242816,
        ex_style: 0,
        x: 124,
        y: 26,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Animation speed",
        style: 1342177287,
        ex_style: 0,
        x: 5,
        y: 5,
        cx: 100,
        cy: 57,
    },
    RecompControlSpec {
        id: 215,
        class_name: "BUTTON",
        text: "&Slow",
        style: 1342177289,
        ex_style: 0,
        x: 10,
        y: 18,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: 216,
        class_name: "BUTTON",
        text: "&Normal",
        style: 1342177289,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: 217,
        class_name: "BUTTON",
        text: "&Fast",
        style: 1342177289,
        ex_style: 0,
        x: 10,
        y: 46,
        cx: 85,
        cy: 10,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "&Computer player names",
        style: 1342177287,
        ex_style: 0,
        x: 5,
        y: 69,
        cx: 100,
        cy: 71,
    },
    RecompControlSpec {
        id: 218,
        class_name: "EDIT",
        text: "",
        style: 1350631552,
        ex_style: 0,
        x: 10,
        y: 84,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 219,
        class_name: "EDIT",
        text: "",
        style: 1350631552,
        ex_style: 0,
        x: 10,
        y: 101,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 220,
        class_name: "EDIT",
        text: "",
        style: 1350631552,
        ex_style: 0,
        x: 10,
        y: 118,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "Hearts Options",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429026500,
    ex_style: 0,
    x: 20,
    y: 25,
    cx: 180,
    cy: 148,
    controls: DLG_OPTIONS_CONTROLS,
};

pub const DLG_LOCATE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Enter the dealer's computer name:",
        style: 1342308352,
        ex_style: 0,
        x: 10,
        y: 17,
        cx: 147,
        cy: 8,
    },
    RecompControlSpec {
        id: 204,
        class_name: "EDIT",
        text: "",
        style: 1350632576,
        ex_style: 0,
        x: 10,
        y: 31,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 1342242817,
        ex_style: 0,
        x: 153,
        y: 6,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 1342242816,
        ex_style: 0,
        x: 153,
        y: 23,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_LOCATE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LOCATE,
    title: "Locate dealer",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 2429026372,
    ex_style: 0,
    x: 10,
    y: 26,
    cx: 213,
    cy: 78,
    controls: DLG_LOCATE_CONTROLS,
};

pub const ALL_DIALOGS: &[RecompDialogSpec] =
    &[DLG_QUOTE, DLG_SCORE, DLG_WELCOME, DLG_OPTIONS, DLG_LOCATE];

pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    ALL_DIALOGS.iter().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Exact extracted RT_MENU (HEARTSMENU) from winxp-mshearts_winxp.rsrc.json
// ---------------------------------------------------------------------------

pub const MENU_GAME_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 128,
        flags: 0,
        text: "&Options...\tF7",
        children: &[],
    },
    RecompMenuItem {
        id: 124,
        flags: 0,
        text: "&Sound\tF8",
        children: &[],
    },
    RecompMenuItem {
        id: 125,
        flags: 0,
        text: "S&core...\tF9",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 103,
        flags: 128,
        text: "E&xit",
        children: &[],
    },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 106,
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
        id: 127,
        flags: 0,
        text: "&Quote...",
        children: &[],
    },
    RecompMenuItem {
        id: 101,
        flags: 128,
        text: "&About Hearts",
        children: &[],
    },
];

pub const MENU_HEARTSMENU: &[RecompMenuItem] = &[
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

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[("HEARTSMENU", MENU_HEARTSMENU)];

// ---------------------------------------------------------------------------
// Exact extracted RT_ACCELERATOR (HEARTSACCEL) from winxp-mshearts_winxp.rsrc.json
// ---------------------------------------------------------------------------

pub const ACCEL_HEARTSACCEL: &[RecompAccel] = &[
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
        key: 27,
        cmd: 114,
    },
    RecompAccel {
        virt: 1,
        key: 118,
        cmd: 128,
    },
    RecompAccel {
        virt: 1,
        key: 119,
        cmd: 124,
    },
    RecompAccel {
        virt: 1,
        key: 120,
        cmd: 125,
    },
    RecompAccel {
        virt: 157,
        key: 123,
        cmd: 121,
    },
];

// ---------------------------------------------------------------------------
// Exact extracted RT_STRING table (53 entries) from winxp-mshearts_winxp.rsrc.json
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (
        301,
        "Out of memory.  Close some other applications and try again.",
    ),
    (303, "Pauline"),
    (304, "Michele"),
    (305, "Ben"),
    (306, "Welcome to the Microsoft Hearts Network."),
    (307, "Select three cards to pass to %s."),
    (308, "Trying to connect with dealer..."),
    (309, "Waiting for other players to pass..."),
    (310, "Waiting for %s to move..."),
    (311, "Select a card to play."),
    (312, "You must follow suit.  Play a %s."),
    (313, "Hearts has not been broken.  Choose another suit."),
    (314, "You must lead the two of clubs."),
    (315, "Press OK to accept cards."),
    (316, "OK"),
    (317, "Score"),
    (318, "Score Sheet"),
    (319, "First Place"),
    (320, "Second Place"),
    (321, "Third Place"),
    (322, "Last Place"),
    (323, "The dealer has left the game.\nHearts will end."),
    (324, "Unable to connect with dealer.\nHearts will end."),
    (325, "Unable to establish DDE server.\nHearts will end."),
    (326, "Cannot find cards.dll.\nHearts will end."),
    (
        327,
        "This version of Hearts is incompatible with the Dealer's version.  Hearts will end.",
    ),
    (328, "Waiting for dealer to start game..."),
    (
        329,
        "Waiting for others to join...   Press F2 to begin with current players.",
    ),
    (330, "Sorry, game is already in progress."),
    (331, "Network timeout error.\r\nHearts will end."),
    (332, "Network communication error.\r\nHearts will end."),
    (333, "Game Over"),
    (334, "Game Over -- You Win"),
    (335, "Hearts Network"),
    (
        336,
        "The dealer is not ready, or the game is already in progress.",
    ),
    (337, "Do you want to play again?"),
    (
        338,
        "You cannot play a point card on the first trick.  Select again.",
    ),
    (339, "Unknown"),
    (340, "Dealer"),
    (
        399,
        "I come not, friends, to steal away your hearts...\n\n\tJulius Caesar, Act III, Scene ii",
    ),
    (401, "club"),
    (402, "diamond"),
    (403, "heart"),
    (404, "spade"),
    (405, "Pass Left"),
    (406, "Pass Right"),
    (407, "Pass Across"),
    (410, "Tahoma"),
    (411, "0"),
    (412, "13"),
    (413, "Hearts"),
    (414, "Begins the Hearts card game."),
    (57344, "The Microsoft Hearts Network"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

// ---------------------------------------------------------------------------
// Reassembled Hearts domain types and WinMain / CMainWindow / CDialog logic
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnimationSpeed {
    Slow,
    Normal,
    Fast,
}

impl AnimationSpeed {
    pub const fn control_id(self) -> u32 {
        match self {
            Self::Slow => IDC_SPEED_SLOW,
            Self::Normal => IDC_SPEED_NORMAL,
            Self::Fast => IDC_SPEED_FAST,
        }
    }

    pub const fn step_pixels(self) -> u32 {
        match self {
            Self::Slow => SPEED_STEP_SLOW,
            Self::Normal => SPEED_STEP_NORMAL,
            Self::Fast => SPEED_STEP_FAST,
        }
    }

    pub const fn from_control_id(id: u32) -> Self {
        match id {
            IDC_SPEED_FAST => Self::Fast,
            IDC_SPEED_SLOW => Self::Slow,
            _ => Self::Normal,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PassDirection {
    Left = 0,
    Right = 1,
    Across = 2,
    Hold = 3,
}

impl PassDirection {
    pub const fn next(self) -> Self {
        match self {
            Self::Left => Self::Right,
            Self::Right => Self::Across,
            Self::Across => Self::Hold,
            Self::Hold => Self::Left,
        }
    }

    pub fn button_label(self) -> Option<&'static str> {
        match self {
            Self::Left => load_string(405),
            Self::Right => load_string(406),
            Self::Across => load_string(407),
            Self::Hold => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlayerPhase {
    Waiting = 0,
    SelectPass = 1,
    PassedWaiting = 2,
    Playing = 3,
    AcceptCards = 4,
}

/// Persisted values under `HKCU\Software\Microsoft\Windows\CurrentVersion\Applets\Hearts`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeartsRegistry {
    pub name: String,
    pub gamemeister: bool,
    pub server: String,
    pub sound: bool,
    pub speed: AnimationSpeed,
    pub p1name: Option<String>,
    pub p2name: Option<String>,
    pub p3name: Option<String>,
    pub zb_cheat: String,
}

impl Default for HeartsRegistry {
    fn default() -> Self {
        Self {
            name: String::new(),
            gamemeister: true,
            server: String::new(),
            sound: false,
            speed: AnimationSpeed::Normal,
            p1name: None,
            p2name: None,
            p3name: None,
            zb_cheat: String::new(),
        }
    }
}

/// Evaluates the winning player index (0..4) of a completed 4-card trick,
/// matching `CMainWindow::EndTrick` (`0x1008A1F`) where Ace (`rank == 0`) ranks as 13.
pub fn evaluate_trick_winner(leader: usize, trick: [u8; 4]) -> usize {
    let lead_card = trick[leader % 4];
    let lead_suit = lead_card % 4;
    let mut best_rank = match lead_card / 4 {
        0 => 13,
        r => r,
    };
    let mut winner = leader % 4;
    for offset in 0..4 {
        let p = (leader + offset) % 4;
        let card = trick[p];
        if card % 4 == lead_suit {
            let rank = match card / 4 {
                0 => 13,
                r => r,
            };
            if rank > best_rank {
                best_rank = rank;
                winner = p;
            }
        }
    }
    winner
}

/// Computes the point value of a 4-card trick (1 per heart, 13 for Queen of Spades `47`).
pub fn trick_points(trick: [u8; 4]) -> u32 {
    let mut pts = 0u32;
    for card in trick {
        if card % 4 == SUIT_HEART {
            pts += 1;
        } else if card == CARD_QUEEN_OF_SPADES {
            pts += 13;
        }
    }
    pts
}

/// Reassembled `mshearts.exe` runtime state (`CTheApp` + `CMainWindow` + 5 `CDialog` classes).
#[derive(Clone, Debug)]
pub struct WinXpMsHeartsRecomp {
    pub root_hwnd: u32,
    pub title: String,
    pub client_rect: PxRect,
    pub minimized: bool,
    pub registry: HeartsRegistry,
    pub player_names: [String; 4],
    pub hands: [Vec<u8>; 4],
    pub trick_cards: [Option<u8>; 4],
    pub trick_leader: usize,
    pub current_turn: usize,
    pub tricks_played: usize,
    pub pass_dir: PassDirection,
    pub phase: PlayerPhase,
    pub selected_pass_cards: Vec<u8>,
    pub hearts_broken: bool,
    pub queen_played: bool,
    pub hand_points: [u32; 4],
    pub total_scores: [u32; 4],
    pub round_history: Vec<[u32; 4]>,
    pub game_over: bool,
    pub pass_button_text: String,
    pub pass_button_visible: bool,
    pub pass_button_enabled: bool,
    pub sound_available: bool,
    pub sound_enabled: bool,
    pub sound_checked: bool,
    pub last_sound_id: Option<u32>,
    pub cheat_face_up: bool,
    pub cheat_checked: bool,
    pub new_game_enabled: bool,
    pub status_text: String,
    pub last_command: Option<u32>,
    pub last_help_topic: Option<&'static str>,
    pub about_requested: bool,
    pub exit_requested: bool,
    pub active_dialog: Option<RecompDialogTree>,
    rng_state: u32,
    next_dialog_hwnd: u32,
}

impl Default for WinXpMsHeartsRecomp {
    fn default() -> Self {
        Self::new(0x0003_0000)
    }
}

impl WinXpMsHeartsRecomp {
    pub fn new(root_hwnd: u32) -> Self {
        let title = load_string(57344)
            .unwrap_or("The Microsoft Hearts Network")
            .to_string();
        let p1 = load_string(303).unwrap_or("Pauline").to_string();
        let p2 = load_string(304).unwrap_or("Michele").to_string();
        let p3 = load_string(305).unwrap_or("Ben").to_string();
        Self {
            root_hwnd,
            title,
            client_rect: PxRect {
                x: 0,
                y: 0,
                w: 540,
                h: 480,
            },
            minimized: false,
            registry: HeartsRegistry::default(),
            player_names: [
                load_string(340).unwrap_or("Dealer").to_string(),
                p1,
                p2,
                p3,
            ],
            hands: [Vec::new(), Vec::new(), Vec::new(), Vec::new()],
            trick_cards: [None, None, None, None],
            trick_leader: 0,
            current_turn: 0,
            tricks_played: 0,
            pass_dir: PassDirection::Left,
            phase: PlayerPhase::Waiting,
            selected_pass_cards: Vec::new(),
            hearts_broken: false,
            queen_played: false,
            hand_points: [0; 4],
            total_scores: [0; 4],
            round_history: Vec::new(),
            game_over: false,
            pass_button_text: String::new(),
            pass_button_visible: false,
            pass_button_enabled: false,
            sound_available: true,
            sound_enabled: false,
            sound_checked: false,
            last_sound_id: None,
            cheat_face_up: false,
            cheat_checked: false,
            new_game_enabled: true,
            status_text: load_string(306).unwrap_or("").to_string(),
            last_command: None,
            last_help_topic: None,
            about_requested: false,
            exit_requested: false,
            active_dialog: None,
            rng_state: 1,
            next_dialog_hwnd: root_hwnd + 0x1000,
        }
    }

    /// Runs `CTheApp::InitInstance` (`0x1007D0A`) and `CMainWindow::OnCreate` (`0x10073F0`),
    /// loading sound/speed preferences and posting `WM_COMMAND(IDM_WELCOME)`.
    pub fn init_instance(&mut self) -> bool {
        if self.sound_available && self.registry.sound {
            self.sound_enabled = true;
            self.sound_checked = true;
        } else {
            self.sound_enabled = false;
            self.sound_checked = false;
        }
        self.sync_computer_names_from_registry();
        self.wm_command(IDM_WELCOME)
    }

    pub fn set_rng_seed(&mut self, seed: u32) {
        self.rng_state = seed;
    }

    /// Authentic MSVC `msvcrt.dll!rand()` LCG used by `CMainWindow::Deal` (`0x1007F89`).
    fn msvc_rand(&mut self) -> u32 {
        self.rng_state = self
            .rng_state
            .wrapping_mul(214_013)
            .wrapping_add(2_531_011);
        (self.rng_state >> 16) & 0x7FFF
    }

    pub fn active_dialog(&self) -> Option<&RecompDialogTree> {
        self.active_dialog.as_ref()
    }

    pub fn active_dialog_mut(&mut self) -> Option<&mut RecompDialogTree> {
        self.active_dialog.as_mut()
    }

    fn sync_computer_names_from_registry(&mut self) {
        self.player_names[1] = self
            .registry
            .p1name
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| load_string(303).unwrap_or("Pauline").to_string());
        self.player_names[2] = self
            .registry
            .p2name
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| load_string(304).unwrap_or("Michele").to_string());
        self.player_names[3] = self
            .registry
            .p3name
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| load_string(305).unwrap_or("Ben").to_string());
    }

    /// Computes the dynamic `CScoreDlg` window title (`sub_1005125`):
    /// `"Score Sheet"` before any round is recorded, or `"Score Sheet -- <Place>"`
    /// where `<Place>` is `319 + count(other_score < player0_score)`.
    pub fn score_sheet_title(&self) -> String {
        let base = load_string(318).unwrap_or("Score Sheet");
        if self.round_history.is_empty() {
            return base.to_string();
        }
        let my_score = self.total_scores[0];
        let mut better_count = 0u32;
        for &other in &self.total_scores[1..4] {
            if other < my_score {
                better_count += 1;
            }
        }
        let place = load_string(319 + better_count).unwrap_or("Last Place");
        format!("{base} -- {place}")
    }

    /// Instantiates a modal dialog in exact `DLGTEMPLATE` HWND order and runs its `OnInitDialog`.
    pub fn open_dialog(&mut self, res_id: u32) -> Option<&RecompDialogTree> {
        let spec = dialog_spec_by_id(res_id)?;
        let base_hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(0x100);
        let mut tree = RecompDialogTree::from_spec(spec, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);

        match res_id {
            IDD_SCORE => {
                // CScoreDlg::OnInitDialog (0x1005B36 -> 0x1005125)
                tree.title = self.score_sheet_title();
            }
            IDD_WELCOME => {
                // CWelcomeDlg::OnInitDialog (0x1005781): populate IDC_WELCOME_NAME (201).
                let initial_name = self.registry.name.clone();
                tree.set_dlg_item_text(IDC_WELCOME_NAME, initial_name);
            }
            IDD_OPTIONS => {
                // COptionsDlg::OnInitDialog (0x1005CE3): check active speed radio and fill names.
                set_checked(&mut tree, IDC_SPEED_SLOW, false);
                set_checked(&mut tree, IDC_SPEED_NORMAL, false);
                set_checked(&mut tree, IDC_SPEED_FAST, false);
                set_checked(&mut tree, self.registry.speed.control_id(), true);
                tree.set_dlg_item_text(IDC_P1NAME, self.player_names[1].clone());
                tree.set_dlg_item_text(IDC_P2NAME, self.player_names[2].clone());
                tree.set_dlg_item_text(IDC_P3NAME, self.player_names[3].clone());
            }
            IDD_LOCATE => {
                // CLocateDlg::OnInitDialog (0x10059F3): populate IDC_LOCATE_SERVER (204).
                tree.set_dlg_item_text(IDC_LOCATE_SERVER, self.registry.server.clone());
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        self.active_dialog.as_ref()
    }

    /// Dispatches a control click (`WM_COMMAND`) inside the active modal dialog.
    /// Returns `Some(end_dialog_code)` if the dialog closed, or `None` if it stayed open.
    pub fn dialog_command(&mut self, ctrl_id: u32) -> Option<i32> {
        let res_id = self.active_dialog.as_ref()?.dialog_res_id;
        match res_id {
            IDD_QUOTE => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    // CMainWindow::OnQuote (0x1007DD1) calls sub_10098D5(0) after DoModal.
                    self.last_sound_id = Some(SOUND_STOP);
                    Some(ctrl_id as i32)
                }
                _ => None,
            },
            IDD_SCORE => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.active_dialog = None;
                    Some(ctrl_id as i32)
                }
                _ => None,
            },
            IDD_WELCOME => match ctrl_id {
                IDOK => {
                    // CWelcomeDlg::OnOK (0x1005C04): requires non-empty name (max 14 chars).
                    let raw = self
                        .active_dialog
                        .as_ref()?
                        .get_dlg_item_text(IDC_WELCOME_NAME)
                        .unwrap_or("")
                        .to_string();
                    let name: String = raw.chars().take(14).collect();
                    if name.is_empty() {
                        return None;
                    }
                    self.registry.name = name.clone();
                    self.registry.gamemeister = true;
                    self.player_names[0] = name;
                    self.active_dialog = None;
                    // CMainWindow::OnWelcome (0x100A2CD) posts IDM_NEWGAME when dealer starts solo.
                    self.wm_command(IDM_NEWGAME);
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    // CMainWindow::OnWelcome (0x100A342): DoModal == 2 posts WM_CLOSE.
                    self.active_dialog = None;
                    self.exit_requested = true;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_OPTIONS => match ctrl_id {
                IDC_SPEED_SLOW | IDC_SPEED_NORMAL | IDC_SPEED_FAST => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_SPEED_SLOW, ctrl_id == IDC_SPEED_SLOW);
                        set_checked(dlg, IDC_SPEED_NORMAL, ctrl_id == IDC_SPEED_NORMAL);
                        set_checked(dlg, IDC_SPEED_FAST, ctrl_id == IDC_SPEED_FAST);
                    }
                    None
                }
                IDOK => {
                    // COptionsDlg::OnOK (0x100584E)
                    let dlg = self.active_dialog.take()?;
                    let speed = if is_checked(&dlg, IDC_SPEED_FAST) {
                        AnimationSpeed::Fast
                    } else if is_checked(&dlg, IDC_SPEED_SLOW) {
                        AnimationSpeed::Slow
                    } else {
                        AnimationSpeed::Normal
                    };
                    self.registry.speed = speed;

                    let entries = [
                        (IDC_P1NAME, 303u32),
                        (IDC_P2NAME, 304u32),
                        (IDC_P3NAME, 305u32),
                    ];
                    for (idx, (edit_id, default_str_id)) in entries.into_iter().enumerate() {
                        let entered: String = dlg
                            .get_dlg_item_text(edit_id)
                            .unwrap_or("")
                            .chars()
                            .take(14)
                            .collect();
                        let default_name = load_string(default_str_id).unwrap_or("");
                        let stored = if entered.is_empty() || entered == default_name {
                            None
                        } else {
                            Some(entered)
                        };
                        match idx {
                            0 => self.registry.p1name = stored,
                            1 => self.registry.p2name = stored,
                            _ => self.registry.p3name = stored,
                        }
                    }
                    self.sync_computer_names_from_registry();
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            IDD_LOCATE => match ctrl_id {
                IDOK => {
                    // CLocateDlg::OnOK (0x1005A9A) + leading "\\" normalization (0x100A43D)
                    let dlg = self.active_dialog.take()?;
                    let raw: String = dlg
                        .get_dlg_item_text(IDC_LOCATE_SERVER)
                        .unwrap_or("")
                        .chars()
                        .take(15)
                        .collect();
                    self.registry.server = if !raw.is_empty() && !raw.starts_with('\\') {
                        format!("\\\\{raw}")
                    } else {
                        raw
                    };
                    Some(IDOK as i32)
                }
                IDCANCEL => {
                    self.active_dialog = None;
                    Some(IDCANCEL as i32)
                }
                _ => None,
            },
            _ => None,
        }
    }

    /// Deals 52 cards (13 per player) using the exact Fisher-Yates swap loop from
    /// `CMainWindow::Deal` (`0x1007F89`), then configures the pass button or starts play.
    pub fn deal_hand(&mut self) {
        let mut deck: [u8; 52] = core::array::from_fn(|i| i as u8);
        let mut remaining = 52usize;
        for hand in &mut self.hands {
            hand.clear();
        }
        for dealt in 0..52usize {
            let pick = (self.msvc_rand() as usize) % remaining;
            let card = deck[pick];
            remaining -= 1;
            deck[pick] = deck[remaining];
            let seat = dealt / 13;
            self.hands[seat].push(card);
        }
        for hand in &mut self.hands {
            hand.sort_unstable();
        }

        self.trick_cards = [None, None, None, None];
        self.tricks_played = 0;
        self.hearts_broken = false;
        self.queen_played = false;
        self.hand_points = [0; 4];
        self.selected_pass_cards.clear();

        if let Some(label) = self.pass_dir.button_label() {
            self.pass_button_text = label.to_string();
            self.pass_button_enabled = false;
            self.pass_button_visible = true;
            self.phase = PlayerPhase::SelectPass;
            let target_seat = match self.pass_dir {
                PassDirection::Left => 1,
                PassDirection::Right => 3,
                PassDirection::Across => 2,
                PassDirection::Hold => 0,
            };
            let fmt = load_string(307).unwrap_or("Select three cards to pass to %s.");
            self.status_text = fmt.replace("%s", &self.player_names[target_seat]);
        } else {
            self.pass_button_visible = false;
            self.pass_button_enabled = false;
            self.phase = PlayerPhase::Playing;
            self.begin_play_phase();
        }
    }

    fn begin_play_phase(&mut self) {
        self.trick_leader = self
            .hands
            .iter()
            .position(|h| h.contains(&CARD_TWO_OF_CLUBS))
            .unwrap_or(0);
        self.current_turn = self.trick_leader;
        self.status_text = if self.current_turn == 0 {
            load_string(311)
                .unwrap_or("Select a card to play.")
                .to_string()
        } else {
            load_string(310)
                .unwrap_or("Waiting for %s to move...")
                .replace("%s", &self.player_names[self.current_turn])
        };
    }

    /// Plays a card for `seat`, reassembling `CMainWindow::OnCardPlayed` (`0x10079CD`) and
    /// `CMainWindow::EndTrick` (`0x1008A1F`). Returns `Some(winner)` when a 4-card trick ends.
    pub fn play_card(&mut self, seat: usize, card: u8) -> Option<usize> {
        if seat >= 4 {
            return None;
        }
        if let Some(pos) = self.hands[seat].iter().position(|&c| c == card) {
            self.hands[seat].remove(pos);
        }
        self.trick_cards[seat] = Some(card);

        if !self.hearts_broken && (card % 4) == SUIT_HEART {
            self.hearts_broken = true;
            self.last_sound_id = Some(SOUND_HEARTS_BROKEN);
        }
        if card == CARD_QUEEN_OF_SPADES {
            self.queen_played = true;
            self.last_sound_id = Some(SOUND_QUEEN_OF_SPADES);
        }

        self.current_turn = (seat + 1) % 4;
        if self.trick_cards.iter().all(Option::is_some) {
            let trick = [
                self.trick_cards[0].unwrap_or(0),
                self.trick_cards[1].unwrap_or(0),
                self.trick_cards[2].unwrap_or(0),
                self.trick_cards[3].unwrap_or(0),
            ];
            let winner = evaluate_trick_winner(self.trick_leader, trick);
            self.hand_points[winner] += trick_points(trick);
            self.trick_cards = [None, None, None, None];
            self.trick_leader = winner;
            self.current_turn = winner;
            self.tricks_played += 1;

            if self.tricks_played == 13 {
                self.finish_hand_scoring();
            }
            return Some(winner);
        }
        None
    }

    fn finish_hand_scoring(&mut self) {
        // Shoot the moon: a player taking all 26 points gives 26 to each opponent instead.
        if let Some(shooter) = self.hand_points.iter().position(|&p| p == 26) {
            for (i, total) in self.total_scores.iter_mut().enumerate() {
                if i != shooter {
                    *total += 26;
                }
            }
        } else {
            for i in 0..4 {
                self.total_scores[i] += self.hand_points[i];
            }
        }
        self.round_history.push(self.total_scores);
        self.pass_dir = self.pass_dir.next();
        if self.total_scores.iter().any(|&s| s >= 100) {
            self.game_over = true;
            self.new_game_enabled = true;
        }
    }

    /// Dispatches an authentic `mshearts.exe` `WM_COMMAND` identifier from
    /// `CMainWindow::messageMap` (`0x1001E48`).
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        self.last_command = Some(cmd_id);
        match cmd_id {
            IDM_ABOUT => {
                // CMainWindow::OnAbout (0x1007191): ShellAboutW with string 335 ("Hearts Network")
                self.about_requested = true;
                true
            }
            IDM_NEWGAME => {
                // CMainWindow::OnNewGame (0x1007E18)
                self.new_game_enabled = false;
                self.game_over = false;
                self.pass_dir = PassDirection::Left;
                self.total_scores = [0; 4];
                self.round_history.clear();
                self.deal_hand();
                true
            }
            IDM_EXIT => {
                // CMainWindow::OnExit (0x1007CFE -> OnClose 0x100732F)
                self.exit_requested = true;
                true
            }
            IDM_HELP => {
                // CMainWindow::OnHelp (0x1006F4A): HtmlHelpW("mshearts.chm")
                self.last_help_topic = Some("mshearts.chm");
                true
            }
            IDM_BOSSKEY => {
                // CMainWindow::OnBossKey (0x1006F42): ShowWindow(SW_MINIMIZE = 6)
                self.minimized = true;
                true
            }
            IDC_PASS_BUTTON => {
                // CMainWindow::OnPassButton (0x100784F)
                if self.phase == PlayerPhase::AcceptCards {
                    self.pass_button_visible = false;
                    self.pass_button_text.clear();
                    self.phase = PlayerPhase::Playing;
                    self.begin_play_phase();
                } else {
                    self.pass_button_enabled = false;
                    self.phase = PlayerPhase::AcceptCards;
                    self.pass_button_text = load_string(316).unwrap_or("OK").to_string();
                    self.pass_button_enabled = true;
                    self.status_text = load_string(315)
                        .unwrap_or("Press OK to accept cards.")
                        .to_string();
                }
                true
            }
            IDM_ENABLE_BUTTON => {
                // sub_1006F6E: EnableWindow(pass_button, TRUE) + SetFocus
                self.pass_button_enabled = true;
                true
            }
            IDM_DISABLE_BUTTON => {
                // sub_1006F60: EnableWindow(pass_button, FALSE)
                self.pass_button_enabled = false;
                true
            }
            IDM_CHEAT => {
                // CMainWindow::OnCheat (0x1007272): only toggles when registry "ZB" == "42".
                if self.registry.zb_cheat == "42" {
                    self.cheat_face_up = !self.cheat_face_up;
                    self.cheat_checked = self.cheat_face_up;
                }
                true
            }
            IDM_CARD_PLAYED => {
                // CMainWindow::OnCardPlayed (0x10079CD): plays the first card of current_turn if any.
                if let Some(&card) = self.hands[self.current_turn].first() {
                    let seat = self.current_turn;
                    self.play_card(seat, card);
                }
                true
            }
            IDM_SOUND => {
                // CMainWindow::OnSound (0x1007BD6)
                if self.sound_available {
                    self.sound_enabled = !self.sound_enabled;
                    self.sound_checked = self.sound_enabled;
                    self.registry.sound = self.sound_enabled;
                }
                true
            }
            IDM_SCORE => {
                // CMainWindow::OnScore (0x1007B05)
                self.open_dialog(IDD_SCORE);
                true
            }
            IDM_WELCOME => {
                // CMainWindow::OnWelcome (0x100A2CD)
                self.open_dialog(IDD_WELCOME);
                true
            }
            IDM_QUOTE => {
                // CMainWindow::OnQuote (0x1007DD1)
                self.open_dialog(IDD_QUOTE);
                true
            }
            IDM_OPTIONS => {
                // CMainWindow::OnOptions (0x1007F43)
                self.open_dialog(IDD_OPTIONS);
                true
            }
            _ => false,
        }
    }

    /// Handles `WM_KEYDOWN` shortcuts (`F2` new game, `F7` options, `F8` sound, `F9` score, `Esc` boss key).
    pub fn wm_keydown(&mut self, vk: u16) -> bool {
        match vk {
            0x0071 => self.wm_command(IDM_NEWGAME),
            0x0076 => self.wm_command(IDM_OPTIONS),
            0x0077 => self.wm_command(IDM_SOUND),
            0x0078 => self.wm_command(IDM_SCORE),
            0x001B => self.wm_command(IDM_BOSSKEY),
            _ => false,
        }
    }

    /// Translates a Win32 accelerator key using `ACCEL_HEARTSACCEL`.
    /// Strips the PE `0x80` (`FNOINVERT` / end-of-table) bit when comparing flags.
    pub fn translate_accelerator(&self, virt: u16, key: u16) -> Option<u16> {
        let mask = virt & 0x7F;
        ACCEL_HEARTSACCEL
            .iter()
            .find(|a| (a.virt & 0x7F) == mask && a.key == key)
            .map(|a| a.cmd)
    }

    /// Renders either the active modal dialog or the Hearts table playfield.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, DIALOG_BG_RGBA);
        }
        let w = width as usize;
        let h = height as usize;
        if w == 0 || h == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&FELT_BG_RGBA);
        }

        let card_w = 56;
        let card_h = 78;
        let cx = w as i32 / 2;
        let cy = h as i32 / 2;

        // North hand (seat 2).
        let north_count = self.hands[2].len().min(13) as i32;
        let north_span = (north_count.saturating_sub(1)) * 16 + card_w;
        let north_x0 = (cx - north_span / 2).max(10);
        for (i, &card) in self.hands[2].iter().take(13).enumerate() {
            let x = north_x0 + (i as i32) * 16;
            if self.cheat_face_up {
                ht_draw_card_face(&mut buf, w, h, x, 24, card_w, card_h, card);
            } else {
                ht_draw_card_back(&mut buf, w, h, x, 24, card_w, card_h);
            }
        }
        let north_label = format!(
            "{}: {}",
            self.player_names[2],
            self.total_scores[2] + self.hand_points[2]
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            (cx - 50).max(8),
            6,
            &north_label,
            [0xFF, 0xFF, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::bold(11.0),
            w as i32 - 8,
        );

        // West hand (seat 1) and East hand (seat 3).
        let west_label = format!(
            "{}: {}",
            self.player_names[1],
            self.total_scores[1] + self.hand_points[1]
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            10,
            (cy - 88).max(26),
            &west_label,
            [0xFF, 0xFF, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::bold(11.0),
            w as i32 / 3,
        );
        for (i, &card) in self.hands[1].iter().take(6).enumerate() {
            let y = (cy - 66).max(44) + (i as i32) * 14;
            if self.cheat_face_up {
                ht_draw_card_face(&mut buf, w, h, 10, y, card_w, card_h, card);
            } else {
                ht_draw_card_back(&mut buf, w, h, 10, y, card_w, card_h);
            }
        }

        let east_x = (w as i32 - card_w - 10).max(cx + 60);
        let east_label = format!(
            "{}: {}",
            self.player_names[3],
            self.total_scores[3] + self.hand_points[3]
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            (east_x - 24).max(cx + 20),
            (cy - 88).max(26),
            &east_label,
            [0xFF, 0xFF, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::bold(11.0),
            w as i32 - 6,
        );
        for (i, &card) in self.hands[3].iter().take(6).enumerate() {
            let y = (cy - 66).max(44) + (i as i32) * 14;
            if self.cheat_face_up {
                ht_draw_card_face(&mut buf, w, h, east_x, y, card_w, card_h, card);
            } else {
                ht_draw_card_back(&mut buf, w, h, east_x, y, card_w, card_h);
            }
        }

        // Center trick cards (seats 0=South, 1=West, 2=North, 3=East).
        let trick_pos = [
            (cx - card_w / 2, cy - 6),
            (cx - card_w - 14, cy - card_h / 2),
            (cx - card_w / 2, cy - card_h + 6),
            (cx + 14, cy - card_h / 2),
        ];
        for (seat, &(tx, ty)) in trick_pos.iter().enumerate() {
            if let Some(card) = self.trick_cards[seat] {
                ht_draw_card_face(&mut buf, w, h, tx, ty, card_w, card_h, card);
            }
        }

        // Optional pass button in center.
        if self.pass_button_visible && !self.pass_button_text.is_empty() {
            let bw = 110;
            let bh = 24;
            let bx = cx - bw / 2;
            let by = cy + 36;
            ht_fill_rect(&mut buf, w, h, bx, by, bw, bh, DIALOG_BG_RGBA);
            ht_stroke_rect(&mut buf, w, h, bx, by, bw, bh, [0x00, 0x00, 0x00, 0xFF]);
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                bx + 12,
                by + 6,
                &self.pass_button_text,
                [0x00, 0x00, 0x00, 0xFF],
                crate::ported::text_render::TextStyle::regular(11.0),
                bx + bw - 6,
            );
        }

        // South hand (seat 0).
        let south_y = (h as i32 - card_h - 36).max(cy + 40);
        let south_count = self.hands[0].len().min(13) as i32;
        let south_span = (south_count.saturating_sub(1)) * 22 + card_w;
        let south_x0 = (cx - south_span / 2).max(10);
        for (i, &card) in self.hands[0].iter().take(13).enumerate() {
            let x = south_x0 + (i as i32) * 22;
            ht_draw_card_face(&mut buf, w, h, x, south_y, card_w, card_h, card);
        }
        let south_label = format!(
            "{}: {}",
            self.player_names[0],
            self.total_scores[0] + self.hand_points[0]
        );
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            (cx - 50).max(8),
            (south_y - 16).max(8),
            &south_label,
            [0xFF, 0xFF, 0xFF, 0xFF],
            crate::ported::text_render::TextStyle::bold(11.0),
            w as i32 - 8,
        );

        // Bottom status strip.
        let bar_h = 20;
        if h as i32 > bar_h {
            let bar_y = h as i32 - bar_h;
            ht_fill_rect(&mut buf, w, h, 0, bar_y, w as i32, bar_h, DIALOG_BG_RGBA);
            ht_fill_rect(&mut buf, w, h, 0, bar_y, w as i32, 1, [0x80, 0x80, 0x80, 0xFF]);
            let status = if self.status_text.is_empty() {
                format!("Tricks: {}/13", self.tricks_played)
            } else {
                self.status_text.clone()
            };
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

fn ht_fill_rect(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 4]) {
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

fn ht_stroke_rect(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 4]) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    ht_fill_rect(buf, w, h, x, y, rw, 1, c);
    ht_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, c);
    ht_fill_rect(buf, w, h, x, y, 1, rh, c);
    ht_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, c);
}

fn ht_draw_card_back(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32) {
    ht_fill_rect(buf, w, h, x + 1, y + 1, rw - 2, rh - 2, [0xFF, 0xFF, 0xFF, 0xFF]);
    ht_stroke_rect(buf, w, h, x, y, rw, rh, [0x00, 0x00, 0x00, 0xFF]);
    ht_fill_rect(buf, w, h, x + 3, y + 3, (rw - 6).max(0), (rh - 6).max(0), [0x14, 0x3C, 0x9C, 0xFF]);
}

fn ht_draw_card_face(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rw: i32, rh: i32, card: u8) {
    const RANKS: [&str; 13] = [
        "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K",
    ];
    const SUITS: [&str; 4] = ["C", "D", "H", "S"];
    ht_fill_rect(buf, w, h, x + 1, y + 1, rw - 2, rh - 2, [0xFF, 0xFF, 0xFF, 0xFF]);
    ht_stroke_rect(buf, w, h, x, y, rw, rh, [0x00, 0x00, 0x00, 0xFF]);
    let suit = card % 4;
    let ink = if matches!(suit, 1 | 2) {
        [0xCC, 0x00, 0x00, 0xFF]
    } else {
        [0x10, 0x10, 0x10, 0xFF]
    };
    let r = RANKS.get((card / 4) as usize).copied().unwrap_or("?");
    let s = SUITS.get(suit as usize).copied().unwrap_or("?");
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

fn set_checked(tree: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(ctrl) = tree.children.iter_mut().find(|c| c.control_id == control_id) {
        ctrl.checked = checked;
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
    fn pe_resource_counts_match_mshearts_exe() {
        assert_eq!(ALL_DIALOGS.len(), 5);
        assert_eq!(DLG_QUOTE.controls.len(), 3);
        assert_eq!(DLG_SCORE.controls.len(), 1);
        assert_eq!(DLG_WELCOME.controls.len(), 5);
        assert_eq!(DLG_OPTIONS.controls.len(), 10);
        assert_eq!(DLG_LOCATE.controls.len(), 4);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 23);

        assert_eq!(ALL_MENUS.len(), 1);
        assert_eq!(MENU_HEARTSMENU.len(), 2);
        assert_eq!(MENU_HEARTSMENU[0].text, "&Game");
        assert_eq!(MENU_HEARTSMENU[0].children.len(), 5);
        assert_eq!(MENU_HEARTSMENU[1].text, "&Help");
        assert_eq!(MENU_HEARTSMENU[1].children.len(), 4);

        assert_eq!(ACCEL_HEARTSACCEL.len(), 7);
        assert_eq!(STRINGS.len(), 53);
        assert_eq!(load_string(303), Some("Pauline"));
        assert_eq!(load_string(304), Some("Michele"));
        assert_eq!(load_string(305), Some("Ben"));
        assert_eq!(load_string(57344), Some("The Microsoft Hearts Network"));
    }

    #[test]
    fn dialog_hwnds_instantiate_in_exact_dlgtemplate_order() {
        let mut app = WinXpMsHeartsRecomp::default();
        for spec in ALL_DIALOGS {
            let tree = app.open_dialog(spec.res_id).expect("dialog opens");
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
    fn wm_command_welcome_options_sound_quote_cheat_and_accels() {
        let mut app = WinXpMsHeartsRecomp::default();
        app.set_rng_seed(42);

        // InitInstance posts IDM_WELCOME (126) -> opens CWelcomeDlg (503).
        assert!(app.init_instance());
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_WELCOME);

        // Empty name on OK keeps CWelcomeDlg open (CWelcomeDlg::OnOK 0x1005C04).
        assert_eq!(app.dialog_command(IDOK), None);
        assert!(app.active_dialog().is_some());

        // Enter player name and press OK -> starts new game (13 cards each, Pass Left).
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_WELCOME_NAME, "Vida");
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.player_names[0], "Vida");
        assert_eq!(app.hands.iter().map(Vec::len).sum::<usize>(), 52);
        assert_eq!(app.pass_button_text, "Pass Left");
        assert!(app.pass_button_visible);

        // F7 -> IDM_OPTIONS (128): switch animation speed to Fast (60) and rename Pauline.
        assert_eq!(app.translate_accelerator(0x01, 118), Some(IDM_OPTIONS as u16));
        assert!(app.wm_command(IDM_OPTIONS));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_OPTIONS);
        assert_eq!(app.dialog_command(IDC_SPEED_FAST), None);
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_P1NAME, "Alice");
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.registry.speed, AnimationSpeed::Fast);
        assert_eq!(app.registry.speed.step_pixels(), 60);
        assert_eq!(app.player_names[1], "Alice");

        // F8 -> IDM_SOUND (124) toggles sound and menu checkmark.
        assert_eq!(app.translate_accelerator(0x01, 119), Some(IDM_SOUND as u16));
        assert!(app.wm_command(IDM_SOUND));
        assert!(app.sound_enabled);
        assert!(app.sound_checked);
        assert!(app.registry.sound);

        // Ctrl+Alt+Shift+F12 (virt 0x1D | 0x80 = 157, key 123) -> IDM_CHEAT (121).
        assert_eq!(app.translate_accelerator(0x1D, 123), Some(IDM_CHEAT as u16));
        assert!(app.wm_command(IDM_CHEAT));
        assert!(!app.cheat_face_up);
        app.registry.zb_cheat = "42".to_string();
        assert!(app.wm_command(IDM_CHEAT));
        assert!(app.cheat_face_up);
        assert!(app.cheat_checked);

        // Esc -> IDM_BOSSKEY (114) minimizes window; F1 -> IDM_HELP (106).
        assert_eq!(app.translate_accelerator(0x01, 27), Some(IDM_BOSSKEY as u16));
        assert!(app.wm_command(IDM_BOSSKEY));
        assert!(app.minimized);
        assert_eq!(app.translate_accelerator(0x01, 112), Some(IDM_HELP as u16));
        assert!(app.wm_command(IDM_HELP));
        assert_eq!(app.last_help_topic, Some("mshearts.chm"));

        // Quote (127), About (101), Locate (506), and Exit (103).
        assert!(app.wm_command(IDM_QUOTE));
        assert_eq!(app.active_dialog().unwrap().dialog_res_id, IDD_QUOTE);
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.last_sound_id, Some(SOUND_STOP));

        assert!(app.open_dialog(IDD_LOCATE).is_some());
        app.active_dialog_mut()
            .unwrap()
            .set_dlg_item_text(IDC_LOCATE_SERVER, "DEALERPC");
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
        assert_eq!(app.registry.server, "\\\\DEALERPC");

        assert!(app.wm_command(IDM_ABOUT));
        assert!(app.about_requested);
        assert!(app.wm_command(IDM_EXIT));
        assert!(app.exit_requested);
    }

    #[test]
    fn trick_winner_scoring_and_score_sheet_rank_match_binary() {
        // Ace of clubs (0) beats King of clubs (48); off-suit Ace of spades (3) cannot win.
        let winner = evaluate_trick_winner(0, [48, 0, 3, 4]);
        assert_eq!(winner, 1);

        // Two hearts (6, 10) + Queen of Spades (47) = 15 points.
        assert_eq!(trick_points([4, 6, 47, 10]), 15);

        let mut app = WinXpMsHeartsRecomp::default();
        assert_eq!(app.score_sheet_title(), "Score Sheet");

        // Record a round where player 0 has 12 points and others have [5, 20, 8] -> 2 players lower => Third Place.
        app.total_scores = [12, 5, 20, 8];
        app.round_history.push(app.total_scores);
        assert_eq!(app.score_sheet_title(), "Score Sheet -- Third Place");

        // F9 -> IDM_SCORE (125) opens CScoreDlg (502) with computed title.
        assert_eq!(app.translate_accelerator(0x01, 120), Some(IDM_SCORE as u16));
        assert!(app.wm_command(IDM_SCORE));
        let dlg = app.active_dialog().unwrap();
        assert_eq!(dlg.dialog_res_id, IDD_SCORE);
        assert_eq!(dlg.title, "Score Sheet -- Third Place");
        assert_eq!(app.dialog_command(IDOK), Some(IDOK as i32));
    }

    #[test]
    fn pass_button_and_play_card_trigger_sounds_and_transitions() {
        let mut app = WinXpMsHeartsRecomp::default();
        app.set_rng_seed(99);
        assert!(app.wm_command(IDM_NEWGAME));
        assert!(app.wm_command(IDM_ENABLE_BUTTON));
        assert!(app.pass_button_enabled);
        assert!(app.wm_command(IDM_DISABLE_BUTTON));
        assert!(!app.pass_button_enabled);

        // Pass button transitions SelectPass -> AcceptCards -> Playing.
        assert!(app.wm_command(IDC_PASS_BUTTON));
        assert_eq!(app.phase, PlayerPhase::AcceptCards);
        assert_eq!(app.pass_button_text, "OK");
        assert!(app.wm_command(IDC_PASS_BUTTON));
        assert_eq!(app.phase, PlayerPhase::Playing);
        assert!(!app.pass_button_visible);

        // Playing a heart breaks hearts (sound 401); playing Queen of Spades triggers sound 402.
        app.trick_leader = 0;
        app.current_turn = 0;
        assert_eq!(app.play_card(0, 4), None); // 2 of clubs
        assert_eq!(app.play_card(1, 6), None); // 2 of hearts
        assert!(app.hearts_broken);
        assert_eq!(app.last_sound_id, Some(SOUND_HEARTS_BROKEN));
        assert_eq!(app.play_card(2, CARD_QUEEN_OF_SPADES), None);
        assert!(app.queen_played);
        assert_eq!(app.last_sound_id, Some(SOUND_QUEEN_OF_SPADES));
        let winner = app.play_card(3, 8); // 3 of clubs wins
        assert_eq!(winner, Some(3));
        assert_eq!(app.hand_points[3], 14);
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

        let mut app = WinXpMsHeartsRecomp::default();
        app.set_rng_seed(77);
        assert!(app.wm_command(IDM_NEWGAME));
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
            "Hearts must route text through host TrueType renderer"
        );

        // Playing a card from South updates trick area and produces a distinct RGBA32 frame.
        let card0 = app.hands[0][0];
        app.play_card(0, card0);
        let frame_after_play = app.render_rgba32(640, 480);
        assert_ne!(frame_initial, frame_after_play);

        // F2 resets scores, hands, and trick state, updating the rendered frame.
        app.total_scores = [26, 10, 5, 13];
        assert!(app.wm_keydown(0x0071));
        assert_eq!(app.total_scores, [0; 4]);
        assert_eq!(app.trick_cards, [None; 4]);
        assert_eq!(app.hands[0].len(), 13);
        let frame_after_f2 = app.render_rgba32(640, 480);
        assert_ne!(frame_after_play, frame_after_f2);
    }
}
