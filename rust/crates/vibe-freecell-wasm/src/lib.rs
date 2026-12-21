//! Freestanding Rust port of Windows XP FreeCell (`WINDOWS/system32/freecell.exe`,
//! 55,296 bytes, PE32 i386, SHA-256 `ba517f623b778f4b842f559ea344cb64d3cae9de172aecfa4e330c733baad601`).
//!
//! Every constant, card encoding, deal algorithm (including Easter egg deals `-1` and `-2`),
//! MSVC CRT `srand`/`rand` sequence, supermove formula, safe auto-move predicate, and move
//! validation rule matches the disassembled `.text` section of `freecell.exe`
//! (`0x01003153..0x01004331`).
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const FREECELL_VERSION: u32 = 1;

// Exact card table layout from freecell.exe (`card` at 0x01007500, size 0xbd dwords = 756 bytes).
pub const NUM_COLS: usize = 9; // col 0 = 4 freecells (0..4) + 4 home cells (4..8); cols 1..=8 = cascades
pub const MAX_ROWS: usize = 21; // 0x15 dwords per column (stride 0x54 bytes)
pub const BOARD_CELLS: usize = NUM_COLS * MAX_ROWS; // 0xbd = 189 i32 cells
pub const DECK_LEN: usize = 52; // 0x34
pub const EMPTY: i32 = -1; // 0xffffffff

// Random game number bounds (`0x01003171..0x0100317b`).
pub const MIN_GAME_NUM: u32 = 1;
pub const MAX_GAME_NUM: u32 = 1_000_000; // 0xf4240

// Suits: 0 = club (black), 1 = diamond (red), 2 = heart (red), 3 = spade (black).
#[inline]
pub fn card_rank(card: i32) -> i32 {
    card / 4
}

#[inline]
pub fn card_suit(card: i32) -> i32 {
    card % 4
}

#[inline]
pub fn is_red(suit: i32) -> bool {
    suit == 1 || suit == 2
}

#[inline]
fn cell_idx(col: usize, row: usize) -> usize {
    col * MAX_ROWS + row
}

/// Exact `FitsUnder(top, bottom)` at `0x01003d8e`:
/// returns true iff `top` can be stacked on `bottom` (one rank lower, opposite color).
#[inline]
pub fn fits_under(top: i32, bottom: i32) -> bool {
    if top < 0 || bottom < 0 {
        return false;
    }
    let top_rank = card_rank(top);
    let top_suit = card_suit(top);
    let bot_rank = card_rank(bottom);
    let bot_suit = card_suit(bottom);
    if bot_rank - top_rank != 1 {
        return false;
    }
    is_red(top_suit) != is_red(bot_suit)
}

/// Exact `CalcMaxMove(empty_free, empty_cols)` at `0x01003d6a`.
/// Windows XP FreeCell uses the recursive linear formula:
/// `if empty_cols == 0 { empty_free + 1 } else { calc(empty_free, empty_cols - 1) + empty_free + 1 }`
/// which equals `(empty_free + 1) * (empty_cols + 1)`.
#[inline]
pub fn calc_max_move(empty_free: i32, empty_cols: i32) -> i32 {
    if empty_cols <= 0 {
        return empty_free + 1;
    }
    calc_max_move(empty_free, empty_cols - 1) + empty_free + 1
}

pub struct FreecellState {
    /// Exact `card[9][21]` array at `0x01007500` (`0xbd` i32 slots).
    pub cards: [i32; BOARD_CELLS],
    /// Home pile column slot per suit (`0x01008330`, `-1` until an Ace of that suit is placed).
    pub home_slot: [i32; 4],
    /// Highest rank placed on each suit's home pile (`0x01008360`, `-1` = empty, `0` = Ace..`12` = K).
    pub home_rank: [i32; 4],
    /// Current game number (`gamenumber` at `0x0100834c`).
    pub game_num: i32,
    /// Cards remaining on board outside home piles (`cWinsLeft` / 52 - home count).
    pub cards_left: i32,
    /// Game mode (`0x01007130`; `2` forces all legal foundation moves in `safe_to_move_home`).
    pub mode: i32,
    /// MSVC CRT `srand`/`rand` LCG state.
    pub rng_state: u32,
}

impl FreecellState {
    pub const fn new() -> Self {
        Self {
            cards: [EMPTY; BOARD_CELLS],
            home_slot: [EMPTY; 4],
            home_rank: [EMPTY; 4],
            game_num: 1,
            cards_left: DECK_LEN as i32,
            mode: 0,
            rng_state: 1,
        }
    }

    /// Exact MSVC CRT `srand(seed)`.
    #[inline]
    pub fn srand(&mut self, seed: u32) {
        self.rng_state = seed;
    }

    /// Exact MSVC CRT `rand()`:
    /// `state = state * 214013 + 2531011; return (state >> 16) & 0x7fff;`
    #[inline]
    pub fn rand(&mut self) -> i32 {
        self.rng_state = self.rng_state.wrapping_mul(214013).wrapping_add(2531011);
        ((self.rng_state >> 16) & 0x7fff) as i32
    }

    /// Exact random game number picker (`0x01003153`):
    /// seeds `srand(seed)`, discards 2 calls, then loops `rand()` until `1 <= n <= 1_000_000`.
    pub fn pick_game_number(&mut self, seed: u32) -> i32 {
        self.srand(seed);
        let _ = self.rand();
        let _ = self.rand();
        loop {
            let v = self.rand() as u32;
            if v >= MIN_GAME_NUM && v <= MAX_GAME_NUM {
                return v as i32;
            }
        }
    }

    /// Exact `Deal(game_num)` at `0x0100317f..0x01003317`.
    /// Handles normal deals (Fisher-Yates removal shuffle using `rand() % wLeft`) and
    /// the two built-in Easter egg deals `-1` and `-2`.
    pub fn deal(&mut self, game_num: i32) {
        self.game_num = game_num;
        self.cards.fill(EMPTY);
        self.home_slot = [EMPTY; 4];
        self.home_rank = [EMPTY; 4];
        self.cards_left = DECK_LEN as i32;

        let mut deck = [0i32; DECK_LEN];
        let mut i = 0;
        while i < DECK_LEN {
            deck[i] = i as i32;
            i += 1;
        }

        if game_num == -1 {
            // Exact Easter egg deal -1 (`0x01003238..0x01003276`).
            let mut eax: i32 = 0;
            let mut col_base: usize = 1 * MAX_ROWS; // 0x1007554
            for _row in 0..7 {
                let mut pos = col_base;
                for _c in 0..4 {
                    self.cards[pos] = eax;
                    eax += 1;
                    pos += MAX_ROWS;
                }
                eax += 4;
                col_base += 1;
            }
            let mut col_base2: usize = 5 * MAX_ROWS; // 0x10076a4
            for _row in 0..6 {
                eax -= 12;
                let mut pos = col_base2;
                for _c in 0..4 {
                    self.cards[pos] = eax;
                    eax += 1;
                    pos += MAX_ROWS;
                }
                col_base2 += 1;
            }
            return;
        }

        if game_num == -2 {
            // Exact Easter egg deal -2 (`0x01003280..0x010032d1`).
            let mut ecx: i32 = 3;
            for col in 1..=4 {
                self.cards[cell_idx(col, 0)] = ecx;
                ecx -= 1;
            }
            let mut card_val: i32 = 51; // 0x33
            for row in 1..=6 {
                for col in 1..=4 {
                    self.cards[cell_idx(col, row)] = card_val;
                    card_val -= 1;
                }
            }
            for row in 0..6 {
                for col in 5..=8 {
                    self.cards[cell_idx(col, row)] = card_val;
                    card_val -= 1;
                }
            }
            return;
        }

        self.srand(game_num as u32);
        let mut w_left = DECK_LEN as u32;
        for i in 0..DECK_LEN {
            let r = self.rand() as u32;
            let j = (r % w_left) as usize;
            let col = (i & 7) + 1;
            let row = i >> 3;
            self.cards[cell_idx(col, row)] = deck[j];
            w_left -= 1;
            deck[j] = deck[w_left as usize];
        }
    }

    /// Exact `FindLast(col)` at `0x01003ddd`.
    /// Returns the row index of the top card in `col`, or `-1` if empty or out of bounds.
    pub fn find_last(&self, col: usize) -> i32 {
        if col >= NUM_COLS {
            return EMPTY;
        }
        let base = col * MAX_ROWS;
        if self.cards[base] == EMPTY {
            return EMPTY;
        }
        let mut row = 0usize;
        while row < MAX_ROWS && self.cards[base + row] != EMPTY {
            row += 1;
        }
        (row as i32) - 1
    }

    /// Counts empty freecells (`cards[0..4]`) and empty tableau cascades (`cols 1..=8`).
    pub fn empty_counts(&self) -> (i32, i32) {
        let mut free = 0;
        for i in 0..4 {
            if self.cards[i] == EMPTY {
                free += 1;
            }
        }
        let mut cols = 0;
        for col in 1..=8 {
            if self.cards[cell_idx(col, 0)] == EMPTY {
                cols += 1;
            }
        }
        (free, cols)
    }

    /// Exact `GetMaxMove()` at `0x01004131`.
    pub fn max_move(&self) -> i32 {
        let (free, cols) = self.empty_counts();
        calc_max_move(free, cols)
    }

    /// Exact `SafeToMoveHome(card)` at `0x01003973`.
    pub fn safe_to_move_home(&self, card: i32) -> bool {
        if card == EMPTY {
            return false;
        }
        if self.mode == 2 {
            return true;
        }
        let rank = card_rank(card);
        let suit = card_suit(card) as usize;
        if rank == 0 {
            return true;
        }
        if rank == 1 {
            return self.home_rank[suit] == 0;
        }
        if self.home_rank[suit] != rank - 1 {
            return false;
        }
        let (opp1, opp2) = if suit == 1 || suit == 2 {
            (self.home_rank[0], self.home_rank[3])
        } else {
            (self.home_rank[1], self.home_rank[2])
        };
        if opp1 == EMPTY || opp2 == EMPTY {
            return false;
        }
        opp1 >= rank - 1 && opp2 >= rank - 1
    }

    /// Exact `FindHomeSlot(suit)` logic from `0x1003a21..0x1003a41`.
    fn ensure_home_slot(&mut self, suit: usize) -> usize {
        if self.home_slot[suit] != EMPTY {
            return self.home_slot[suit] as usize;
        }
        let mut slot = 4usize;
        if self.cards[4] != EMPTY {
            slot = 5;
            while slot < 8 && self.cards[slot] != EMPTY {
                slot += 1;
            }
        }
        self.home_slot[suit] = slot as i32;
        slot
    }

    /// Moves a single card from `(from_col, from_row)` to `(to_col, to_row)` and updates home state.
    pub fn move_one_to_home(&mut self, from_col: usize, from_row: usize) -> bool {
        let src_idx = cell_idx(from_col, from_row);
        let card = self.cards[src_idx];
        if card == EMPTY {
            return false;
        }
        let rank = card_rank(card);
        let suit = card_suit(card) as usize;
        if self.home_rank[suit] != rank - 1 && !(rank == 0 && self.home_rank[suit] == EMPTY) {
            return false;
        }
        let slot = self.ensure_home_slot(suit);
        self.cards[src_idx] = EMPTY;
        self.cards[slot] = card;
        self.home_rank[suit] = rank;
        self.cards_left -= 1;
        true
    }

    /// Exact `AutoMove()` loop at `0x010039f1..0x01003ad5`.
    /// Returns the number of cards automatically moved to home cells.
    pub fn auto_move(&mut self) -> i32 {
        let mut total = 0;
        loop {
            let mut moved = false;
            for i in 0..4 {
                let card = self.cards[i];
                if self.safe_to_move_home(card) && self.move_one_to_home(0, i) {
                    moved = true;
                    total += 1;
                }
            }
            for col in 1..=8 {
                let row = self.find_last(col);
                if row >= 0 {
                    let card = self.cards[cell_idx(col, row as usize)];
                    if self.safe_to_move_home(card) && self.move_one_to_home(col, row as usize) {
                        moved = true;
                        total += 1;
                    }
                }
            }
            if !moved {
                break;
            }
        }
        total
    }

    /// Exact `MovableCount(from_col, to_col)` at `0x01004168..0x01004239`.
    /// Computes how many cards form a legal supermove sequence from `from_col` onto `to_col`.
    /// Returns 0 if the move is illegal.
    pub fn movable_count(&self, from_col: usize, to_col: usize) -> i32 {
        if from_col == to_col {
            return 1;
        }
        if from_col >= NUM_COLS || to_col >= NUM_COLS || from_col == 0 || to_col == 0 {
            return 0;
        }
        let mut last = self.find_last(from_col);
        if last < 0 {
            return 0;
        }
        if self.cards[cell_idx(to_col, 0)] == EMPTY {
            let mut count = 0;
            let mut idx = cell_idx(from_col, last as usize);
            while last > 0 && fits_under(self.cards[idx], self.cards[idx - 1]) {
                last -= 1;
                idx -= 1;
                count += 1;
            }
            return count + 1;
        }
        let dst_last = self.find_last(to_col);
        let dst_card = self.cards[cell_idx(to_col, dst_last as usize)];
        let mut idx = cell_idx(from_col, last as usize);
        let mut cur = self.cards[idx];
        let mut count = 1;
        if fits_under(cur, dst_card) {
            return count;
        }
        while last > 0 {
            if !fits_under(cur, self.cards[idx - 1]) {
                return 0;
            }
            idx -= 1;
            cur = self.cards[idx];
            last -= 1;
            count += 1;
            if fits_under(cur, dst_card) {
                return count;
            }
        }
        0
    }

    /// Moves up to `count` top cards from cascade `from_col` to cascade `to_col`.
    pub fn move_cascade(&mut self, from_col: usize, to_col: usize) -> i32 {
        if from_col < 1 || from_col > 8 || to_col < 1 || to_col > 8 || from_col == to_col {
            return 0;
        }
        let count = self.movable_count(from_col, to_col);
        if count <= 0 || count > self.max_move() {
            return 0;
        }
        let from_last = self.find_last(from_col);
        let to_last = self.find_last(to_col);
        if from_last < 0 || (to_last + count) as usize >= MAX_ROWS {
            return 0;
        }
        let start_row = (from_last + 1 - count) as usize;
        let dst_row = (to_last + 1) as usize;
        for k in 0..(count as usize) {
            let src = cell_idx(from_col, start_row + k);
            let dst = cell_idx(to_col, dst_row + k);
            self.cards[dst] = self.cards[src];
            self.cards[src] = EMPTY;
        }
        count
    }

    /// Exact legal-move count check (`0x0100423c..0x01004331`).
    /// Returns a positive integer if any move remains, 0 if deadlocked.
    pub fn legal_moves_count(&self) -> i32 {
        if self.mode == 1 {
            return 1;
        }
        let (free, empty_cols) = self.empty_counts();
        if free > 0 || empty_cols > 0 {
            return free + empty_cols;
        }
        let mut moves = 0;
        let mut tops = [EMPTY; 9];
        for col in 1..=8 {
            let row = self.find_last(col);
            let c = if row >= 0 {
                self.cards[cell_idx(col, row as usize)]
            } else {
                EMPTY
            };
            tops[col] = c;
            if c != EMPTY {
                let rank = card_rank(c);
                let suit = card_suit(c) as usize;
                if rank == 0 {
                    moves += 1;
                }
                if self.home_rank[suit] == rank - 1 {
                    moves += 1;
                }
            }
        }
        for i in 0..4 {
            let c = self.cards[i];
            if c != EMPTY {
                let rank = card_rank(c);
                let suit = card_suit(c) as usize;
                if self.home_rank[suit] == rank - 1 {
                    moves += 1;
                }
            }
        }
        for i in 0..4 {
            let fc = self.cards[i];
            for col in 1..=8 {
                if fits_under(fc, tops[col]) {
                    moves += 1;
                }
            }
        }
        for a in 1..=8 {
            for b in 1..=8 {
                if a != b && fits_under(tops[b], tops[a]) {
                    moves += 1;
                }
            }
        }
        moves
    }
}

impl Default for FreecellState {
    fn default() -> Self {
        Self::new()
    }
}

static mut STATE: FreecellState = FreecellState::new();

#[inline]
#[allow(static_mut_refs)]
fn state_mut() -> &'static mut FreecellState {
    unsafe { &mut STATE }
}

#[inline]
#[allow(static_mut_refs)]
fn state_ref() -> &'static FreecellState {
    unsafe { &STATE }
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_get_version() -> u32 {
    FREECELL_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_reset() {
    *state_mut() = FreecellState::new();
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_deal(game_num: i32) {
    state_mut().deal(game_num);
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_pick_game_number(seed: u32) -> i32 {
    state_mut().pick_game_number(seed)
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_rand() -> i32 {
    state_mut().rand()
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_srand(seed: u32) {
    state_mut().srand(seed);
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_get_rng_state() -> u32 {
    state_ref().rng_state
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_get_card(col: i32, row: i32) -> i32 {
    if col < 0 || row < 0 || (col as usize) >= NUM_COLS || (row as usize) >= MAX_ROWS {
        return EMPTY;
    }
    state_ref().cards[cell_idx(col as usize, row as usize)]
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_board_ptr() -> *const i32 {
    state_ref().cards.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_board_len() -> u32 {
    (BOARD_CELLS * 4) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_find_last(col: i32) -> i32 {
    if col < 0 {
        return EMPTY;
    }
    state_ref().find_last(col as usize)
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_fits_under(top: i32, bottom: i32) -> i32 {
    if fits_under(top, bottom) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_calc_max_move(empty_free: i32, empty_cols: i32) -> i32 {
    calc_max_move(empty_free, empty_cols)
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_get_max_move() -> i32 {
    state_ref().max_move()
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_safe_to_move_home(card: i32) -> i32 {
    if state_ref().safe_to_move_home(card) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_set_mode(mode: i32) {
    state_mut().mode = mode;
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_auto_move() -> i32 {
    state_mut().auto_move()
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_movable_count(from_col: i32, to_col: i32) -> i32 {
    if from_col < 0 || to_col < 0 {
        return 0;
    }
    state_ref().movable_count(from_col as usize, to_col as usize)
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_move_cascade(from_col: i32, to_col: i32) -> i32 {
    if from_col < 0 || to_col < 0 {
        return 0;
    }
    state_mut().move_cascade(from_col as usize, to_col as usize)
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_legal_moves_count() -> i32 {
    state_ref().legal_moves_count()
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_get_cards_left() -> i32 {
    state_ref().cards_left
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_get_home_rank(suit: i32) -> i32 {
    if !(0..4).contains(&suit) {
        return EMPTY;
    }
    state_ref().home_rank[suit as usize]
}

#[unsafe(no_mangle)]
pub extern "C" fn freecell_deal_batch(start_game: i32, count: u32, out_checksum: *mut u32) -> u32 {
    let s = state_mut();
    let mut sum = 0u32;
    for i in 0..count {
        s.deal(start_game.wrapping_add(i as i32));
        for &c in s.cards.iter() {
            if c >= 0 {
                sum = sum.wrapping_mul(31).wrapping_add(c as u32 + 1);
            }
        }
    }
    if !out_checksum.is_null() {
        unsafe { *out_checksum = sum };
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deal_1_matches_classic_windows_freecell() {
        let mut s = FreecellState::new();
        s.deal(1);
        // Classic Microsoft FreeCell deal #1 first card in column 1 row 0 is JD (11*4+1? Wait:
        // rank 10 = Jack (0=A, 10=J), suit 1 = Diamond -> 10*4+1 = 41).
        assert_eq!(s.cards[cell_idx(1, 0)], 41); // JD
        assert_eq!(s.find_last(1), 6);
        assert_eq!(s.find_last(4), 6);
        assert_eq!(s.find_last(5), 5);
        assert_eq!(s.find_last(8), 5);
    }

    #[test]
    fn easter_egg_deals_populate_all_52_cards() {
        for gn in [-1, -2] {
            let mut s = FreecellState::new();
            s.deal(gn);
            let mut seen = [false; 52];
            for col in 1..=8 {
                for row in 0..MAX_ROWS {
                    let c = s.cards[cell_idx(col, row)];
                    if c != EMPTY {
                        assert!((0..52).contains(&c), "bad card {} in deal {}", c, gn);
                        assert!(!seen[c as usize], "dup card {} in deal {}", c, gn);
                        seen[c as usize] = true;
                    }
                }
            }
            assert!(seen.iter().all(|&x| x), "missing card in deal {}", gn);
        }
    }

    #[test]
    fn supermove_formula_matches_xp_linear_rule() {
        assert_eq!(calc_max_move(4, 0), 5);
        assert_eq!(calc_max_move(4, 1), 10);
        assert_eq!(calc_max_move(4, 2), 15);
        assert_eq!(calc_max_move(0, 0), 1);
        assert_eq!(calc_max_move(2, 3), 12);
    }

    #[test]
    fn fits_under_checks_opposite_color_and_rank() {
        // 5 of Hearts (4*4+2 = 18) under 6 of Spades (5*4+3 = 23)
        assert!(fits_under(18, 23));
        // 5 of Hearts under 6 of Diamonds (5*4+1 = 21) -> same color
        assert!(!fits_under(18, 21));
        // Ace of Clubs (0) under 2 of Hearts (6)
        assert!(fits_under(0, 6));
    }

    #[test]
    fn auto_move_plays_aces_and_safe_twos() {
        let mut s = FreecellState::new();
        s.cards.fill(EMPTY);
        // Put Ace of Clubs (0) and 2 of Clubs (4) on col 1
        s.cards[cell_idx(1, 0)] = 4; // 2C
        s.cards[cell_idx(1, 1)] = 0; // AC
        let moved = s.auto_move();
        assert_eq!(moved, 2);
        assert_eq!(s.home_rank[0], 1);
        assert_eq!(s.cards_left, 50);
    }
}
