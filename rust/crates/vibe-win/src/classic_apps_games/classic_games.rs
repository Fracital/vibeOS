//! Authentic Microsoft Windows classic games:
//! - `sol.exe` (`SolitaireEngine`: Klondike Solitaire, Draw-1/Draw-3, Standard/Vegas scoring)
//! - `winmine.exe` (`MinesweeperEngine`: Beginner/Intermediate/Expert/Custom, first-click-safe, flood-fill, chord-click)
//! - `freecell.exe` (`FreeCellEngine`: exact Microsoft 32,000-game LCG deal RNG, supermove formula)

use std::collections::VecDeque;
use std::fmt;

// ============================================================================
// Shared Card Model & Microsoft LCG
// ============================================================================

/// Microsoft Visual C++ / FreeCell linear congruential generator step.
/// Exact formula: `state = (state * 214013 + 2531011) & 0x7FFF_FFFF`, returning `state >> 16`.
#[inline]
pub fn ms_lcg_next(state: &mut u32) -> u32 {
    *state = state.wrapping_mul(214_013).wrapping_add(2_531_011) & 0x7FFF_FFFF;
    *state >> 16
}

/// Card suit in exact Microsoft FreeCell deck order: Clubs=0, Diamonds=1, Hearts=2, Spades=3.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum Suit {
    Clubs = 0,
    Diamonds = 1,
    Hearts = 2,
    Spades = 3,
}

impl Suit {
    pub const ALL: [Suit; 4] = [Suit::Clubs, Suit::Diamonds, Suit::Hearts, Suit::Spades];

    pub fn from_index(idx: u8) -> Option<Self> {
        match idx {
            0 => Some(Self::Clubs),
            1 => Some(Self::Diamonds),
            2 => Some(Self::Hearts),
            3 => Some(Self::Spades),
            _ => None,
        }
    }

    pub fn color(self) -> CardColor {
        match self {
            Self::Clubs | Self::Spades => CardColor::Black,
            Self::Diamonds | Self::Hearts => CardColor::Red,
        }
    }

    pub fn char_code(self) -> char {
        match self {
            Self::Clubs => 'C',
            Self::Diamonds => 'D',
            Self::Hearts => 'H',
            Self::Spades => 'S',
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CardColor {
    Red,
    Black,
}

/// Standard playing card rank (Ace = 1 through King = 13).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum Rank {
    Ace = 1,
    Two = 2,
    Three = 3,
    Four = 4,
    Five = 5,
    Six = 6,
    Seven = 7,
    Eight = 8,
    Nine = 9,
    Ten = 10,
    Jack = 11,
    Queen = 12,
    King = 13,
}

impl Rank {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            1 => Some(Self::Ace),
            2 => Some(Self::Two),
            3 => Some(Self::Three),
            4 => Some(Self::Four),
            5 => Some(Self::Five),
            6 => Some(Self::Six),
            7 => Some(Self::Seven),
            8 => Some(Self::Eight),
            9 => Some(Self::Nine),
            10 => Some(Self::Ten),
            11 => Some(Self::Jack),
            12 => Some(Self::Queen),
            13 => Some(Self::King),
            _ => None,
        }
    }

    pub fn value(self) -> u8 {
        self as u8
    }

    pub fn char_code(self) -> char {
        match self {
            Self::Ace => 'A',
            Self::Two => '2',
            Self::Three => '3',
            Self::Four => '4',
            Self::Five => '5',
            Self::Six => '6',
            Self::Seven => '7',
            Self::Eight => '8',
            Self::Nine => '9',
            Self::Ten => 'T',
            Self::Jack => 'J',
            Self::Queen => 'Q',
            Self::King => 'K',
        }
    }
}

/// Standard 52-card playing card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Card {
    pub rank: Rank,
    pub suit: Suit,
}

impl Card {
    pub const fn new(rank: Rank, suit: Suit) -> Self {
        Self { rank, suit }
    }

    /// Converts a Microsoft FreeCell deck index `0..52` into a `Card`.
    /// Order: `0=AC, 1=AD, 2=AH, 3=AS, 4=2C, ..., 51=KS`.
    pub fn from_ms_index(idx: u8) -> Option<Self> {
        if idx >= 52 {
            return None;
        }
        let rank = Rank::from_u8((idx / 4) + 1)?;
        let suit = Suit::from_index(idx % 4)?;
        Some(Self { rank, suit })
    }

    pub fn color(self) -> CardColor {
        self.suit.color()
    }

    pub fn is_opposite_color(self, other: Self) -> bool {
        self.color() != other.color()
    }

    /// Two-character standard FreeCell/Solitaire card code (e.g. `"JD"`, `"AC"`, `"TH"`).
    pub fn code(self) -> String {
        let mut s = String::with_capacity(2);
        s.push(self.rank.char_code());
        s.push(self.suit.char_code());
        s
    }

    /// Parses a card code such as `"JD"`, `"AC"`, `"TH"`, or `"10H"`.
    pub fn parse(code: &str) -> Option<Self> {
        let s = code.trim();
        let (rank_str, suit_ch) = if let Some(rest) = s.strip_prefix("10") {
            if rest.len() != 1 {
                return None;
            }
            ("T", rest.chars().next()?)
        } else {
            let mut chars = s.chars();
            let r = chars.next()?;
            let sc = chars.next()?;
            if chars.next().is_some() {
                return None;
            }
            let r_str = match r.to_ascii_uppercase() {
                'A' => "A",
                '2' => "2",
                '3' => "3",
                '4' => "4",
                '5' => "5",
                '6' => "6",
                '7' => "7",
                '8' => "8",
                '9' => "9",
                'T' => "T",
                'J' => "J",
                'Q' => "Q",
                'K' => "K",
                _ => return None,
            };
            (r_str, sc)
        };

        let rank = match rank_str {
            "A" => Rank::Ace,
            "2" => Rank::Two,
            "3" => Rank::Three,
            "4" => Rank::Four,
            "5" => Rank::Five,
            "6" => Rank::Six,
            "7" => Rank::Seven,
            "8" => Rank::Eight,
            "9" => Rank::Nine,
            "T" => Rank::Ten,
            "J" => Rank::Jack,
            "Q" => Rank::Queen,
            "K" => Rank::King,
            _ => return None,
        };
        let suit = match suit_ch.to_ascii_uppercase() {
            'C' => Suit::Clubs,
            'D' => Suit::Diamonds,
            'H' => Suit::Hearts,
            'S' => Suit::Spades,
            _ => return None,
        };
        Some(Self { rank, suit })
    }
}

impl fmt::Display for Card {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", self.rank.char_code(), self.suit.char_code())
    }
}

// ============================================================================
// 1. sol.exe (Klondike Solitaire)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DrawMode {
    DrawOne,
    DrawThree,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScoringMode {
    Standard,
    Vegas,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TableauCard {
    pub card: Card,
    pub face_up: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolitaireError {
    InvalidPileIndex,
    EmptySource,
    FaceDownCard,
    IllegalMove,
    VegasPassLimitReached,
}

/// Engine implementing Microsoft Solitaire (`sol.exe`, Klondike rules).
#[derive(Debug, Clone)]
pub struct SolitaireEngine {
    pub draw_mode: DrawMode,
    pub scoring_mode: ScoringMode,
    pub stock: Vec<Card>,
    pub waste: Vec<Card>,
    pub foundations: [Vec<Card>; 4],
    pub tableau: [Vec<TableauCard>; 7],
    pub score: i32,
    pub moves: u32,
    pub stock_passes: u32,
}

impl SolitaireEngine {
    /// Deals a new 52-card Klondike Solitaire game from `seed`.
    pub fn new(seed: u32, draw_mode: DrawMode, scoring_mode: ScoringMode) -> Self {
        let mut deck: Vec<Card> = (0u8..52).filter_map(Card::from_ms_index).collect();
        let mut state = seed;
        for i in (1..deck.len()).rev() {
            let j = (ms_lcg_next(&mut state) as usize) % (i + 1);
            deck.swap(i, j);
        }
        let arr: [Card; 52] = deck.try_into().expect("deck has 52 cards");
        Self::from_deck(arr, draw_mode, scoring_mode)
    }

    /// Deals a Klondike game from an explicit 52-card order.
    pub fn from_deck(deck: [Card; 52], draw_mode: DrawMode, scoring_mode: ScoringMode) -> Self {
        let mut idx = 0usize;
        let mut tableau: [Vec<TableauCard>; 7] = Default::default();
        for (pile_idx, pile) in tableau.iter_mut().enumerate() {
            for pos in 0..=pile_idx {
                pile.push(TableauCard {
                    card: deck[idx],
                    face_up: pos == pile_idx,
                });
                idx += 1;
            }
        }
        // Remaining 24 cards form the stock (top card is last).
        let stock = deck[idx..].to_vec();
        let initial_score = match scoring_mode {
            ScoringMode::Vegas => -52,
            ScoringMode::Standard | ScoringMode::None => 0,
        };

        Self {
            draw_mode,
            scoring_mode,
            stock,
            waste: Vec::new(),
            foundations: Default::default(),
            tableau,
            score: initial_score,
            moves: 0,
            stock_passes: 0,
        }
    }

    /// Draws 1 or 3 cards from stock to waste, or recycles waste to stock when stock is empty.
    pub fn draw_from_stock(&mut self) -> Result<usize, SolitaireError> {
        if self.stock.is_empty() {
            if self.waste.is_empty() {
                return Ok(0);
            }
            // Vegas pass limit: 1 pass in Draw-1 (0 recycles), 3 passes in Draw-3 (2 recycles).
            if self.scoring_mode == ScoringMode::Vegas {
                let max_recycles = match self.draw_mode {
                    DrawMode::DrawOne => 0,
                    DrawMode::DrawThree => 2,
                };
                if self.stock_passes >= max_recycles {
                    return Err(SolitaireError::VegasPassLimitReached);
                }
            }
            self.stock_passes += 1;
            while let Some(card) = self.waste.pop() {
                self.stock.push(card);
            }
            if self.scoring_mode == ScoringMode::Standard {
                match self.draw_mode {
                    DrawMode::DrawOne => {
                        self.score = (self.score - 100).max(0);
                    }
                    DrawMode::DrawThree => {
                        if self.stock_passes >= 3 {
                            self.score = (self.score - 20).max(0);
                        }
                    }
                }
            }
            self.moves += 1;
            return Ok(0);
        }

        let draw_count = match self.draw_mode {
            DrawMode::DrawOne => 1,
            DrawMode::DrawThree => 3,
        };
        let mut drawn = 0usize;
        for _ in 0..draw_count {
            if let Some(card) = self.stock.pop() {
                self.waste.push(card);
                drawn += 1;
            } else {
                break;
            }
        }
        self.moves += 1;
        Ok(drawn)
    }

    pub fn can_place_on_foundation(&self, card: Card, dst_found: usize) -> bool {
        if dst_found >= 4 {
            return false;
        }
        match self.foundations[dst_found].last() {
            None => card.rank == Rank::Ace,
            Some(top) => top.suit == card.suit && card.rank.value() == top.rank.value() + 1,
        }
    }

    pub fn can_place_on_tableau(&self, card: Card, dst_pile: usize) -> bool {
        if dst_pile >= 7 {
            return false;
        }
        match self.tableau[dst_pile].last() {
            None => card.rank == Rank::King,
            Some(top) => {
                top.face_up
                    && card.is_opposite_color(top.card)
                    && card.rank.value() + 1 == top.card.rank.value()
            }
        }
    }

    pub fn move_waste_to_tableau(&mut self, dst_pile: usize) -> Result<(), SolitaireError> {
        if dst_pile >= 7 {
            return Err(SolitaireError::InvalidPileIndex);
        }
        let card = *self.waste.last().ok_or(SolitaireError::EmptySource)?;
        if !self.can_place_on_tableau(card, dst_pile) {
            return Err(SolitaireError::IllegalMove);
        }
        self.waste.pop();
        self.tableau[dst_pile].push(TableauCard {
            card,
            face_up: true,
        });
        if self.scoring_mode == ScoringMode::Standard {
            self.score += 5;
        }
        self.moves += 1;
        Ok(())
    }

    pub fn move_waste_to_foundation(&mut self, dst_found: usize) -> Result<(), SolitaireError> {
        if dst_found >= 4 {
            return Err(SolitaireError::InvalidPileIndex);
        }
        let card = *self.waste.last().ok_or(SolitaireError::EmptySource)?;
        if !self.can_place_on_foundation(card, dst_found) {
            return Err(SolitaireError::IllegalMove);
        }
        self.waste.pop();
        self.foundations[dst_found].push(card);
        self.award_foundation_score();
        self.moves += 1;
        Ok(())
    }

    pub fn move_tableau_to_foundation(
        &mut self,
        src_pile: usize,
        dst_found: usize,
    ) -> Result<(), SolitaireError> {
        if src_pile >= 7 || dst_found >= 4 {
            return Err(SolitaireError::InvalidPileIndex);
        }
        let top = *self.tableau[src_pile]
            .last()
            .ok_or(SolitaireError::EmptySource)?;
        if !top.face_up {
            return Err(SolitaireError::FaceDownCard);
        }
        if !self.can_place_on_foundation(top.card, dst_found) {
            return Err(SolitaireError::IllegalMove);
        }
        self.tableau[src_pile].pop();
        self.foundations[dst_found].push(top.card);
        self.award_foundation_score();
        self.flip_top_if_needed(src_pile);
        self.moves += 1;
        Ok(())
    }

    pub fn move_tableau_to_tableau(
        &mut self,
        src_pile: usize,
        card_index: usize,
        dst_pile: usize,
    ) -> Result<(), SolitaireError> {
        if src_pile >= 7 || dst_pile >= 7 || src_pile == dst_pile {
            return Err(SolitaireError::InvalidPileIndex);
        }
        let src_len = self.tableau[src_pile].len();
        if card_index >= src_len {
            return Err(SolitaireError::EmptySource);
        }
        if !self.tableau[src_pile][card_index].face_up {
            return Err(SolitaireError::FaceDownCard);
        }
        let slice = &self.tableau[src_pile][card_index..];
        for pair in slice.windows(2) {
            if !pair[1].face_up
                || !pair[0].card.is_opposite_color(pair[1].card)
                || pair[1].card.rank.value() + 1 != pair[0].card.rank.value()
            {
                return Err(SolitaireError::IllegalMove);
            }
        }
        let lead_card = slice[0].card;
        if !self.can_place_on_tableau(lead_card, dst_pile) {
            return Err(SolitaireError::IllegalMove);
        }

        let moved: Vec<TableauCard> = self.tableau[src_pile].drain(card_index..).collect();
        self.tableau[dst_pile].extend(moved);
        self.flip_top_if_needed(src_pile);
        self.moves += 1;
        Ok(())
    }

    pub fn move_foundation_to_tableau(
        &mut self,
        src_found: usize,
        dst_pile: usize,
    ) -> Result<(), SolitaireError> {
        if src_found >= 4 || dst_pile >= 7 {
            return Err(SolitaireError::InvalidPileIndex);
        }
        let card = *self.foundations[src_found]
            .last()
            .ok_or(SolitaireError::EmptySource)?;
        if !self.can_place_on_tableau(card, dst_pile) {
            return Err(SolitaireError::IllegalMove);
        }
        self.foundations[src_found].pop();
        self.tableau[dst_pile].push(TableauCard {
            card,
            face_up: true,
        });
        match self.scoring_mode {
            ScoringMode::Standard => self.score = (self.score - 15).max(0),
            ScoringMode::Vegas => self.score -= 5,
            ScoringMode::None => {}
        }
        self.moves += 1;
        Ok(())
    }

    /// True when stock and waste are empty and every tableau card is face up.
    pub fn can_auto_complete(&self) -> bool {
        self.stock.is_empty()
            && self.waste.is_empty()
            && self
                .tableau
                .iter()
                .all(|pile| pile.iter().all(|tc| tc.face_up))
    }

    /// Moves one eligible tableau top card to a foundation.
    pub fn auto_complete_step(&mut self) -> bool {
        let mut best: Option<(usize, usize, u8)> = None;
        for src in 0..7 {
            if let Some(tc) = self.tableau[src].last() {
                if !tc.face_up {
                    continue;
                }
                for dst in 0..4 {
                    if self.can_place_on_foundation(tc.card, dst) {
                        let rank = tc.card.rank.value();
                        if best.is_none_or(|(_, _, best_r)| rank < best_r) {
                            best = Some((src, dst, rank));
                        }
                        break;
                    }
                }
            }
        }
        if let Some((src, dst, _)) = best {
            self.move_tableau_to_foundation(src, dst).is_ok()
        } else {
            false
        }
    }

    /// Runs auto-complete until the game is won or no more cards can be moved.
    pub fn auto_complete_all(&mut self) -> usize {
        let mut moved = 0usize;
        while self.auto_complete_step() {
            moved += 1;
        }
        moved
    }

    pub fn is_won(&self) -> bool {
        self.foundations.iter().all(|f| f.len() == 13)
    }

    fn award_foundation_score(&mut self) {
        match self.scoring_mode {
            ScoringMode::Standard => self.score += 10,
            ScoringMode::Vegas => self.score += 5,
            ScoringMode::None => {}
        }
    }

    fn flip_top_if_needed(&mut self, pile_idx: usize) {
        if let Some(top) = self.tableau[pile_idx].last_mut() {
            if !top.face_up {
                top.face_up = true;
                if self.scoring_mode == ScoringMode::Standard {
                    self.score += 5;
                }
            }
        }
    }
}

// ============================================================================
// 2. winmine.exe (Minesweeper)
// ============================================================================

/// Authentic Windows XP `winmine.exe` difficulty presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MinesweeperDifficulty {
    Beginner,
    Intermediate,
    Expert,
    Custom {
        width: usize,
        height: usize,
        mines: usize,
    },
}

impl MinesweeperDifficulty {
    pub fn dimensions(self) -> (usize, usize, usize) {
        match self {
            Self::Beginner => (9, 9, 10),
            Self::Intermediate => (16, 16, 40),
            Self::Expert => (30, 16, 99),
            Self::Custom {
                width,
                height,
                mines,
            } => {
                let w = width.clamp(2, 30);
                let h = height.clamp(2, 24);
                let m = mines.clamp(1, w * h - 1);
                (w, h, m)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellMark {
    None,
    Flag,
    Question,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellState {
    Hidden(CellMark),
    Revealed(u8),
    ExplodedMine,
    RevealedMine,
    WrongFlag,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MinesweeperStatus {
    Ready,
    Playing,
    Won,
    Lost,
}

/// Engine implementing Microsoft Minesweeper (`winmine.exe`).
#[derive(Debug, Clone)]
pub struct MinesweeperEngine {
    pub width: usize,
    pub height: usize,
    pub mine_count: usize,
    pub marks_enabled: bool,
    pub status: MinesweeperStatus,
    pub elapsed_secs: u32,
    rng_state: u32,
    mines_placed: bool,
    mines: Vec<bool>,
    cells: Vec<CellState>,
    flags_placed: usize,
    revealed_safe: usize,
}

impl MinesweeperEngine {
    /// Creates a new board; mines are placed lazily on the first reveal so the
    /// first click is always safe (matching `winmine.exe`).
    pub fn new(difficulty: MinesweeperDifficulty, seed: u32) -> Self {
        let (width, height, mine_count) = difficulty.dimensions();
        let total = width * height;
        Self {
            width,
            height,
            mine_count,
            marks_enabled: true,
            status: MinesweeperStatus::Ready,
            elapsed_secs: 0,
            rng_state: seed,
            mines_placed: false,
            mines: vec![false; total],
            cells: vec![CellState::Hidden(CellMark::None); total],
            flags_placed: 0,
            revealed_safe: 0,
        }
    }

    /// Creates a board with explicit mine coordinates for deterministic testing.
    pub fn from_mines(width: usize, height: usize, mine_coords: &[(usize, usize)]) -> Self {
        let total = width * height;
        let mut mines = vec![false; total];
        let mut count = 0usize;
        for &(x, y) in mine_coords {
            if x < width && y < height {
                let idx = y * width + x;
                if !mines[idx] {
                    mines[idx] = true;
                    count += 1;
                }
            }
        }
        Self {
            width,
            height,
            mine_count: count,
            marks_enabled: true,
            status: MinesweeperStatus::Ready,
            elapsed_secs: 0,
            rng_state: 1,
            mines_placed: true,
            mines,
            cells: vec![CellState::Hidden(CellMark::None); total],
            flags_placed: 0,
            revealed_safe: 0,
        }
    }

    pub fn cell(&self, x: usize, y: usize) -> Option<CellState> {
        if x < self.width && y < self.height {
            Some(self.cells[y * self.width + x])
        } else {
            None
        }
    }

    pub fn is_mine(&self, x: usize, y: usize) -> bool {
        x < self.width && y < self.height && self.mines[y * self.width + x]
    }

    /// Remaining mines counter shown in the top-left 3-digit LED (may be negative).
    pub fn remaining_mines(&self) -> i32 {
        self.mine_count as i32 - self.flags_placed as i32
    }

    /// Advances the 3-digit game timer (clamped to 999 seconds like `winmine.exe`).
    pub fn tick(&mut self, delta_secs: u32) {
        if self.status == MinesweeperStatus::Playing {
            self.elapsed_secs = self.elapsed_secs.saturating_add(delta_secs).min(999);
        }
    }

    /// Right-click cycle on a hidden cell: `None -> Flag -> Question -> None`
    /// (or `None -> Flag -> None` when `marks_enabled` is false).
    pub fn toggle_mark(&mut self, x: usize, y: usize) -> Option<CellMark> {
        if x >= self.width
            || y >= self.height
            || matches!(self.status, MinesweeperStatus::Won | MinesweeperStatus::Lost)
        {
            return None;
        }
        let idx = y * self.width + x;
        let CellState::Hidden(mark) = self.cells[idx] else {
            return None;
        };
        let next = match mark {
            CellMark::None => {
                self.flags_placed += 1;
                CellMark::Flag
            }
            CellMark::Flag => {
                self.flags_placed -= 1;
                if self.marks_enabled {
                    CellMark::Question
                } else {
                    CellMark::None
                }
            }
            CellMark::Question => CellMark::None,
        };
        self.cells[idx] = CellState::Hidden(next);
        Some(next)
    }

    /// Left-click reveal at `(x, y)` with first-click safety and iterative 0-flood-fill.
    pub fn reveal(&mut self, x: usize, y: usize) -> MinesweeperStatus {
        if x >= self.width
            || y >= self.height
            || matches!(self.status, MinesweeperStatus::Won | MinesweeperStatus::Lost)
        {
            return self.status;
        }
        if !self.mines_placed {
            self.place_mines_excluding(x, y);
        }
        if self.status == MinesweeperStatus::Ready {
            self.status = MinesweeperStatus::Playing;
        }

        let idx = y * self.width + x;
        match self.cells[idx] {
            CellState::Hidden(CellMark::Flag) | CellState::Revealed(_) => return self.status,
            CellState::Hidden(CellMark::None | CellMark::Question) => {}
            _ => return self.status,
        }

        if self.mines[idx] {
            self.trigger_loss(x, y);
            return self.status;
        }

        self.flood_fill_reveal(x, y);
        self.check_win();
        self.status
    }

    /// Authentic `winmine.exe` both-buttons chord-click on an already revealed numbered cell.
    pub fn chord_click(&mut self, x: usize, y: usize) -> MinesweeperStatus {
        if x >= self.width
            || y >= self.height
            || self.status != MinesweeperStatus::Playing
        {
            return self.status;
        }
        let CellState::Revealed(adj_mines) = self.cells[y * self.width + x] else {
            return self.status;
        };
        if adj_mines == 0 {
            return self.status;
        }

        let neighbors = self.neighbors(x, y);
        let adj_flags = neighbors
            .iter()
            .filter(|&&(nx, ny)| {
                matches!(
                    self.cells[ny * self.width + nx],
                    CellState::Hidden(CellMark::Flag)
                )
            })
            .count();

        if adj_flags as u8 != adj_mines {
            return self.status;
        }

        for (nx, ny) in neighbors {
            if matches!(
                self.cells[ny * self.width + nx],
                CellState::Hidden(CellMark::None | CellMark::Question)
            ) {
                self.reveal(nx, ny);
                if self.status == MinesweeperStatus::Lost {
                    break;
                }
            }
        }
        self.status
    }

    fn place_mines_excluding(&mut self, safe_x: usize, safe_y: usize) {
        let safe_idx = safe_y * self.width + safe_x;
        let mut pool: Vec<usize> = (0..self.width * self.height)
            .filter(|&i| i != safe_idx)
            .collect();
        for i in 0..self.mine_count {
            let remaining = pool.len() - i;
            let pick = i + ((ms_lcg_next(&mut self.rng_state) as usize) % remaining);
            pool.swap(i, pick);
            self.mines[pool[i]] = true;
        }
        self.mines_placed = true;
    }

    fn flood_fill_reveal(&mut self, start_x: usize, start_y: usize) {
        let mut queue = VecDeque::new();
        queue.push_back((start_x, start_y));

        while let Some((cx, cy)) = queue.pop_front() {
            let idx = cy * self.width + cx;
            if !matches!(
                self.cells[idx],
                CellState::Hidden(CellMark::None | CellMark::Question)
            ) {
                continue;
            }
            if self.mines[idx] {
                continue;
            }

            let adj = self.adjacent_mine_count(cx, cy);
            self.cells[idx] = CellState::Revealed(adj);
            self.revealed_safe += 1;

            if adj == 0 {
                for (nx, ny) in self.neighbors(cx, cy) {
                    let nidx = ny * self.width + nx;
                    if matches!(
                        self.cells[nidx],
                        CellState::Hidden(CellMark::None | CellMark::Question)
                    ) {
                        queue.push_back((nx, ny));
                    }
                }
            }
        }
    }

    fn trigger_loss(&mut self, hit_x: usize, hit_y: usize) {
        self.status = MinesweeperStatus::Lost;
        let hit_idx = hit_y * self.width + hit_x;
        for idx in 0..self.cells.len() {
            if idx == hit_idx {
                self.cells[idx] = CellState::ExplodedMine;
            } else if self.mines[idx] {
                if !matches!(self.cells[idx], CellState::Hidden(CellMark::Flag)) {
                    self.cells[idx] = CellState::RevealedMine;
                }
            } else if matches!(self.cells[idx], CellState::Hidden(CellMark::Flag)) {
                self.cells[idx] = CellState::WrongFlag;
            }
        }
    }

    fn check_win(&mut self) {
        let total_safe = self.width * self.height - self.mine_count;
        if self.revealed_safe == total_safe {
            self.status = MinesweeperStatus::Won;
            // Authentic winmine.exe auto-flags all remaining unflagged mines on victory.
            for idx in 0..self.cells.len() {
                if self.mines[idx] && !matches!(self.cells[idx], CellState::Hidden(CellMark::Flag))
                {
                    self.cells[idx] = CellState::Hidden(CellMark::Flag);
                    self.flags_placed += 1;
                }
            }
        }
    }

    fn adjacent_mine_count(&self, x: usize, y: usize) -> u8 {
        self.neighbors(x, y)
            .into_iter()
            .filter(|&(nx, ny)| self.mines[ny * self.width + nx])
            .count() as u8
    }

    fn neighbors(&self, x: usize, y: usize) -> Vec<(usize, usize)> {
        let mut out = Vec::with_capacity(8);
        let min_x = x.saturating_sub(1);
        let max_x = (x + 1).min(self.width - 1);
        let min_y = y.saturating_sub(1);
        let max_y = (y + 1).min(self.height - 1);
        for ny in min_y..=max_y {
            for nx in min_x..=max_x {
                if nx != x || ny != y {
                    out.push((nx, ny));
                }
            }
        }
        out
    }
}

// ============================================================================
// 3. freecell.exe (Microsoft FreeCell)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FreeCellError {
    InvalidIndex,
    EmptySource,
    CellOccupied,
    IllegalMove,
    ExceedsSupermoveCapacity { requested: usize, max_allowed: usize },
}

/// Exact Microsoft FreeCell supermove capacity formula: `(1 + empty_free) * 2^empty_cols`.
#[inline]
pub const fn supermove_capacity(empty_free: usize, empty_cols: usize) -> usize {
    (1 + empty_free) << empty_cols
}

/// Engine implementing Microsoft FreeCell (`freecell.exe`) with exact 32,000-game deal RNG.
#[derive(Debug, Clone)]
pub struct FreeCellEngine {
    pub deal_number: u32,
    pub free_cells: [Option<Card>; 4],
    pub home_cells: [Vec<Card>; 4],
    pub cascades: [Vec<Card>; 8],
    pub moves: u32,
}

impl FreeCellEngine {
    /// Deals an exact Microsoft FreeCell game (e.g. Deal #1, Deal #11982) using
    /// Jim Horne's LCG (`state = (state * 214013 + 2531011) & 0x7FFF_FFFF`) and
    /// swap-with-last deck extraction.
    pub fn deal(deal_number: u32) -> Self {
        let mut deck: Vec<Card> = (0u8..52).filter_map(Card::from_ms_index).collect();
        let mut cascades: [Vec<Card>; 8] = Default::default();
        let mut state = deal_number;

        for i in 0..52 {
            let len = deck.len();
            let j = (ms_lcg_next(&mut state) as usize) % len;
            let card = deck[j];
            deck[j] = deck[len - 1];
            deck.pop();
            cascades[i % 8].push(card);
        }

        Self {
            deal_number,
            free_cells: [None; 4],
            home_cells: Default::default(),
            cascades,
            moves: 0,
        }
    }

    pub fn empty_free_cell_count(&self) -> usize {
        self.free_cells.iter().filter(|c| c.is_none()).count()
    }

    pub fn empty_cascade_count(&self) -> usize {
        self.cascades.iter().filter(|c| c.is_empty()).count()
    }

    /// Maximum sequence length movable in one supermove. When moving into an
    /// empty cascade, that destination column cannot serve as a temporary column.
    pub fn max_movable_cards(&self, to_empty_cascade: bool) -> usize {
        let empty_free = self.empty_free_cell_count();
        let empty_cols = self.empty_cascade_count();
        let usable_cols = if to_empty_cascade {
            empty_cols.saturating_sub(1)
        } else {
            empty_cols
        };
        supermove_capacity(empty_free, usable_cols)
    }

    pub fn can_place_on_home(&self, card: Card, dst_home: usize) -> bool {
        if dst_home >= 4 {
            return false;
        }
        match self.home_cells[dst_home].last() {
            None => card.rank == Rank::Ace,
            Some(top) => top.suit == card.suit && card.rank.value() == top.rank.value() + 1,
        }
    }

    pub fn can_stack_on_cascade(&self, card: Card, dst_col: usize) -> bool {
        if dst_col >= 8 {
            return false;
        }
        match self.cascades[dst_col].last() {
            None => true,
            Some(top) => {
                card.is_opposite_color(*top) && card.rank.value() + 1 == top.rank.value()
            }
        }
    }

    pub fn move_cascade_to_free(
        &mut self,
        src_col: usize,
        dst_free: usize,
    ) -> Result<(), FreeCellError> {
        if src_col >= 8 || dst_free >= 4 {
            return Err(FreeCellError::InvalidIndex);
        }
        if self.free_cells[dst_free].is_some() {
            return Err(FreeCellError::CellOccupied);
        }
        let card = self.cascades[src_col]
            .pop()
            .ok_or(FreeCellError::EmptySource)?;
        self.free_cells[dst_free] = Some(card);
        self.moves += 1;
        Ok(())
    }

    pub fn move_cascade_to_home(
        &mut self,
        src_col: usize,
        dst_home: usize,
    ) -> Result<(), FreeCellError> {
        if src_col >= 8 || dst_home >= 4 {
            return Err(FreeCellError::InvalidIndex);
        }
        let card = *self.cascades[src_col]
            .last()
            .ok_or(FreeCellError::EmptySource)?;
        if !self.can_place_on_home(card, dst_home) {
            return Err(FreeCellError::IllegalMove);
        }
        self.cascades[src_col].pop();
        self.home_cells[dst_home].push(card);
        self.moves += 1;
        Ok(())
    }

    pub fn move_free_to_home(
        &mut self,
        src_free: usize,
        dst_home: usize,
    ) -> Result<(), FreeCellError> {
        if src_free >= 4 || dst_home >= 4 {
            return Err(FreeCellError::InvalidIndex);
        }
        let card = self.free_cells[src_free].ok_or(FreeCellError::EmptySource)?;
        if !self.can_place_on_home(card, dst_home) {
            return Err(FreeCellError::IllegalMove);
        }
        self.free_cells[src_free] = None;
        self.home_cells[dst_home].push(card);
        self.moves += 1;
        Ok(())
    }

    pub fn move_free_to_cascade(
        &mut self,
        src_free: usize,
        dst_col: usize,
    ) -> Result<(), FreeCellError> {
        if src_free >= 4 || dst_col >= 8 {
            return Err(FreeCellError::InvalidIndex);
        }
        let card = self.free_cells[src_free].ok_or(FreeCellError::EmptySource)?;
        if !self.can_stack_on_cascade(card, dst_col) {
            return Err(FreeCellError::IllegalMove);
        }
        self.free_cells[src_free] = None;
        self.cascades[dst_col].push(card);
        self.moves += 1;
        Ok(())
    }

    /// Moves `count` cards (single card or supermove sequence) from `src_col` to `dst_col`.
    pub fn move_cascade_to_cascade(
        &mut self,
        src_col: usize,
        count: usize,
        dst_col: usize,
    ) -> Result<(), FreeCellError> {
        if src_col >= 8 || dst_col >= 8 || src_col == dst_col || count == 0 {
            return Err(FreeCellError::InvalidIndex);
        }
        let src_len = self.cascades[src_col].len();
        if count > src_len {
            return Err(FreeCellError::EmptySource);
        }

        let start = src_len - count;
        let run = &self.cascades[src_col][start..];
        for pair in run.windows(2) {
            if !pair[0].is_opposite_color(pair[1])
                || pair[1].rank.value() + 1 != pair[0].rank.value()
            {
                return Err(FreeCellError::IllegalMove);
            }
        }

        let to_empty = self.cascades[dst_col].is_empty();
        let max_allowed = self.max_movable_cards(to_empty);
        if count > max_allowed {
            return Err(FreeCellError::ExceedsSupermoveCapacity {
                requested: count,
                max_allowed,
            });
        }

        let lead = run[0];
        if !self.can_stack_on_cascade(lead, dst_col) {
            return Err(FreeCellError::IllegalMove);
        }

        let moved: Vec<Card> = self.cascades[src_col].drain(start..).collect();
        self.cascades[dst_col].extend(moved);
        self.moves += 1;
        Ok(())
    }

    /// Authentic Microsoft FreeCell safe auto-home pass: moves Aces, 2s, and any
    /// card whose rank is at most `min_opposite_color_home_rank + 1`.
    pub fn auto_move_safe_to_home(&mut self) -> usize {
        let mut total_moved = 0usize;
        loop {
            let mut moved_any = false;

            for free_idx in 0..4 {
                if let Some(card) = self.free_cells[free_idx] {
                    if self.is_safe_auto_home(card) {
                        if let Some(home_idx) = self.find_home_slot(card) {
                            self.free_cells[free_idx] = None;
                            self.home_cells[home_idx].push(card);
                            self.moves += 1;
                            total_moved += 1;
                            moved_any = true;
                        }
                    }
                }
            }

            for col in 0..8 {
                if let Some(&card) = self.cascades[col].last() {
                    if self.is_safe_auto_home(card) {
                        if let Some(home_idx) = self.find_home_slot(card) {
                            self.cascades[col].pop();
                            self.home_cells[home_idx].push(card);
                            self.moves += 1;
                            total_moved += 1;
                            moved_any = true;
                        }
                    }
                }
            }

            if !moved_any {
                break;
            }
        }
        total_moved
    }

    pub fn is_won(&self) -> bool {
        self.home_cells.iter().all(|h| h.len() == 13)
    }

    fn find_home_slot(&self, card: Card) -> Option<usize> {
        (0..4).find(|&h| self.can_place_on_home(card, h))
    }

    fn home_rank_for_suit(&self, suit: Suit) -> u8 {
        for pile in &self.home_cells {
            if let Some(top) = pile.last() {
                if top.suit == suit {
                    return top.rank.value();
                }
            }
        }
        0
    }

    fn is_safe_auto_home(&self, card: Card) -> bool {
        let r = card.rank.value();
        if r <= 2 {
            return true;
        }
        let opp_min = match card.color() {
            CardColor::Red => self
                .home_rank_for_suit(Suit::Clubs)
                .min(self.home_rank_for_suit(Suit::Spades)),
            CardColor::Black => self
                .home_rank_for_suit(Suit::Diamonds)
                .min(self.home_rank_for_suit(Suit::Hearts)),
        };
        r <= opp_min + 1
    }
}
