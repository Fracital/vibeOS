//! Freestanding Rust port of Windows XP Solitaire (`WINDOWS/system32/sol.exe`,
//! 56,832 bytes, PE32 i386, SHA-256 `a6fc95a5b288593c9559bd177ec43bf9b30d8a98cf19e82bf5a1ba5600857f04`).
//!
//! Matches the disassembled `.text` and `.data` sections of `sol.exe`:
//! - `0x01001471..0x01001482`: `srand(time(0) & 0x7fff)`
//! - `0x01003dfe..0x01003e69`: 5-pass naive swap shuffle over 52 cards
//! - `0x01004279..0x010042eb`: alternating-color descending tableau drop rules & King on empty
//! - `0x01004ec8..0x01004f50`: winning card bounce velocity/step math
//! - `0x01005103..0x01005186` + `0x01007034`: Standard/Vegas scoring tables and timed bonus
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const SOL_VERSION: u32 = 1;

pub const DECK_LEN: usize = 52;
pub const NUM_TABLEAU: usize = 7;
pub const NUM_FOUNDATIONS: usize = 4;
pub const MAX_STOCK: usize = 24;
pub const MAX_WASTE: usize = 24;
pub const MAX_TABLEAU_COL: usize = 20;
pub const MAX_FOUNDATION_COL: usize = 13;

// Card bit layout from sol.exe (`0x0100428c`, `0x010045e0`, `0x0100501f`).
pub const CARD_ID_MASK: u16 = 0x7fff;
pub const CARD_FACE_UP: u16 = 0x8000;

// Scoring modes (`0x010015a4..0x010015bc`).
pub const SCORE_STANDARD: i32 = 0x12e; // 302
pub const SCORE_VEGAS: i32 = 0x12f; // 303
pub const SCORE_NONE: i32 = 0x130; // 304

// Exact score delta table from `sol.exe` `.data` at `0x01007034` (`12` i32 entries).
pub const SCORE_TABLE_STANDARD: [i32; 12] = [-2, -20, 10, 5, 5, -15, 0, 0, 0, 0, 5, 0];

// Score event indices into `SCORE_TABLE_STANDARD` (`0x01005103..0x0100515f`).
pub const EV_TIMED_PENALTY: usize = 0; // -2 every 10s
pub const EV_RECYCLE_DECK: usize = 1; // -20 (draw 3 after 3 passes) / -100 (draw 1 after 1 pass)
pub const EV_TO_FOUNDATION: usize = 2; // +10
pub const EV_WASTE_TO_TABLEAU: usize = 3; // +5
pub const EV_FLIP_TABLEAU: usize = 4; // +5
pub const EV_FOUNDATION_TO_TABLEAU: usize = 5; // -15
pub const EV_WIN_BONUS: usize = 7; // (20000 / (sec >> 2)) * 35 when timed && sec >= 120

#[inline]
pub fn card_id(card: u16) -> u16 {
    card & CARD_ID_MASK
}

#[inline]
pub fn card_rank(card: u16) -> i32 {
    ((card & CARD_ID_MASK) >> 2) as i32
}

#[inline]
pub fn card_suit(card: u16) -> i32 {
    (card & 3) as i32
}

#[inline]
pub fn is_face_up(card: u16) -> bool {
    (card & CARD_FACE_UP) != 0
}

#[inline]
pub fn is_red(suit: i32) -> bool {
    suit == 1 || suit == 2
}

/// Exact tableau drop rule from `0x01004279..0x010042eb`.
#[inline]
pub fn can_stack_tableau(moving_card: u16, target_top: u16, target_empty: bool) -> bool {
    let mr = card_rank(moving_card);
    if target_empty {
        return mr == 12; // King
    }
    if !is_face_up(target_top) {
        return false;
    }
    let tr = card_rank(target_top);
    let ms = card_suit(moving_card);
    let ts = card_suit(target_top);
    tr == mr + 1 && is_red(ms) != is_red(ts)
}

/// Foundation drop rule: Ace on empty pile, else same suit and rank + 1.
#[inline]
pub fn can_stack_foundation(moving_card: u16, target_top: u16, target_empty: bool) -> bool {
    let mr = card_rank(moving_card);
    if target_empty {
        return mr == 0; // Ace
    }
    let tr = card_rank(target_top);
    let ms = card_suit(moving_card);
    let ts = card_suit(target_top);
    ms == ts && mr == tr + 1
}

/// Exact timed win bonus from `sol.exe` (`0x01005119..0x01005135`).
#[inline]
pub fn calc_win_bonus(timed: bool, sec: i32) -> i32 {
    if !timed || sec < 120 {
        return 0;
    }
    (20000 / (sec >> 2)) * 35
}

pub struct SolState {
    /// Initial shuffled deck (52 cards, 0..51).
    pub deck: [u16; DECK_LEN],
    /// Stock pile (face-down).
    pub stock: [u16; MAX_STOCK],
    pub stock_len: usize,
    /// Waste pile (face-up).
    pub waste: [u16; MAX_WASTE],
    pub waste_len: usize,
    /// 7 tableau columns.
    pub tableau: [[u16; MAX_TABLEAU_COL]; NUM_TABLEAU],
    pub tableau_len: [usize; NUM_TABLEAU],
    /// 4 foundation piles.
    pub foundations: [[u16; MAX_FOUNDATION_COL]; NUM_FOUNDATIONS],
    pub foundation_len: [usize; NUM_FOUNDATIONS],
    /// Current score.
    pub score: i32,
    /// Score mode (`SCORE_STANDARD`, `SCORE_VEGAS`, `SCORE_NONE`).
    pub score_mode: i32,
    /// Draw count (`1` or `3`).
    pub draw_count: i32,
    /// Timed game flag.
    pub timed: i32,
    /// Elapsed seconds (clamped to `0x7ffe = 32766` at `0x010051ae`).
    pub sec: i32,
    /// Number of times the deck has been recycled.
    pub passes: i32,
    /// MSVC CRT `srand`/`rand` LCG state.
    pub rng_state: u32,
}

impl SolState {
    pub const fn new() -> Self {
        Self {
            deck: [0; DECK_LEN],
            stock: [0; MAX_STOCK],
            stock_len: 0,
            waste: [0; MAX_WASTE],
            waste_len: 0,
            tableau: [[0; MAX_TABLEAU_COL]; NUM_TABLEAU],
            tableau_len: [0; NUM_TABLEAU],
            foundations: [[0; MAX_FOUNDATION_COL]; NUM_FOUNDATIONS],
            foundation_len: [0; NUM_FOUNDATIONS],
            score: 0,
            score_mode: SCORE_STANDARD,
            draw_count: 3,
            timed: 1,
            sec: 0,
            passes: 0,
            rng_state: 1,
        }
    }

    #[inline]
    pub fn srand(&mut self, seed: u32) {
        self.rng_state = seed;
    }

    /// Exact MSVC CRT `rand()`.
    #[inline]
    pub fn rand(&mut self) -> i32 {
        self.rng_state = self.rng_state.wrapping_mul(214013).wrapping_add(2531011);
        ((self.rng_state >> 16) & 0x7fff) as i32
    }

    /// Exact 5-pass naive swap shuffle from `sol.exe` (`0x01003dfe..0x01003e69`).
    pub fn shuffle_deck(&mut self, seed: u32) {
        self.srand(seed & 0x7fff);
        for i in 0..DECK_LEN {
            self.deck[i] = i as u16;
        }
        for _pass in 0..5 {
            for i in 0..DECK_LEN {
                let j = (self.rand() % (DECK_LEN as i32)) as usize;
                let tmp = self.deck[i];
                self.deck[i] = self.deck[j];
                self.deck[j] = tmp;
            }
        }
    }

    /// Shuffles with `seed & 0x7fff` and deals Klondike layout:
    /// tableau columns 0..7 receive 1..=7 cards (top card face-up), remaining 24 in stock.
    pub fn deal(&mut self, seed: u32) {
        self.shuffle_deck(seed);
        self.stock = [0; MAX_STOCK];
        self.stock_len = 0;
        self.waste = [0; MAX_WASTE];
        self.waste_len = 0;
        self.tableau = [[0; MAX_TABLEAU_COL]; NUM_TABLEAU];
        self.tableau_len = [0; NUM_TABLEAU];
        self.foundations = [[0; MAX_FOUNDATION_COL]; NUM_FOUNDATIONS];
        self.foundation_len = [0; NUM_FOUNDATIONS];
        self.sec = 0;
        self.passes = 0;
        self.score = if self.score_mode == SCORE_VEGAS { -52 } else { 0 };

        let mut idx = 0usize;
        for col in 0..NUM_TABLEAU {
            let count = col + 1;
            for r in 0..count {
                let mut c = self.deck[idx];
                idx += 1;
                if r + 1 == count {
                    c |= CARD_FACE_UP;
                }
                self.tableau[col][r] = c;
            }
            self.tableau_len[col] = count;
        }
        while idx < DECK_LEN {
            self.stock[self.stock_len] = self.deck[idx];
            self.stock_len += 1;
            idx += 1;
        }
    }

    /// Exact scoring delta helper from `sol.exe` (`0x01005103..0x01005186`).
    pub fn apply_score_event(&mut self, event: usize) -> i32 {
        if self.score_mode == SCORE_NONE {
            return self.score;
        }
        let delta = if event == EV_WIN_BONUS {
            if self.score_mode == SCORE_STANDARD {
                calc_win_bonus(self.timed != 0, self.sec)
            } else {
                0
            }
        } else if event == EV_RECYCLE_DECK {
            if self.draw_count == 1 {
                if self.passes >= 1 { -100 } else { 0 }
            } else if self.draw_count == 3 {
                if self.passes > 3 {
                    SCORE_TABLE_STANDARD[EV_RECYCLE_DECK]
                } else {
                    0
                }
            } else {
                0
            }
        } else if self.score_mode == SCORE_VEGAS {
            if event == EV_TO_FOUNDATION { 5 } else { 0 }
        } else if event < SCORE_TABLE_STANDARD.len() {
            SCORE_TABLE_STANDARD[event]
        } else {
            0
        };

        self.score += delta;
        if self.score_mode == SCORE_STANDARD && self.score < 0 {
            self.score = 0;
        }
        self.score
    }

    /// Draws `draw_count` (1 or 3) cards from stock to waste, or recycles waste to stock.
    pub fn draw_stock(&mut self) -> i32 {
        if self.stock_len > 0 {
            let n = if self.draw_count == 1 { 1 } else { 3 };
            let mut moved = 0;
            while moved < n && self.stock_len > 0 {
                self.stock_len -= 1;
                let c = self.stock[self.stock_len] | CARD_FACE_UP;
                self.waste[self.waste_len] = c;
                self.waste_len += 1;
                moved += 1;
            }
            return moved;
        }
        if self.waste_len == 0 {
            return 0;
        }
        if self.score_mode == SCORE_VEGAS && self.passes >= 2 {
            return 0;
        }
        while self.waste_len > 0 {
            self.waste_len -= 1;
            self.stock[self.stock_len] = card_id(self.waste[self.waste_len]);
            self.stock_len += 1;
        }
        self.passes += 1;
        self.apply_score_event(EV_RECYCLE_DECK);
        self.stock_len as i32
    }

    /// Moves top waste card to foundation `f_idx` if legal.
    pub fn waste_to_foundation(&mut self, f_idx: usize) -> bool {
        if self.waste_len == 0 || f_idx >= NUM_FOUNDATIONS {
            return false;
        }
        let card = self.waste[self.waste_len - 1];
        let flen = self.foundation_len[f_idx];
        let ftop = if flen > 0 { self.foundations[f_idx][flen - 1] } else { 0 };
        if !can_stack_foundation(card, ftop, flen == 0) {
            return false;
        }
        self.waste_len -= 1;
        self.foundations[f_idx][flen] = card | CARD_FACE_UP;
        self.foundation_len[f_idx] = flen + 1;
        self.apply_score_event(EV_TO_FOUNDATION);
        if self.is_won() {
            self.apply_score_event(EV_WIN_BONUS);
        }
        true
    }

    /// Moves top waste card to tableau column `t_idx` if legal.
    pub fn waste_to_tableau(&mut self, t_idx: usize) -> bool {
        if self.waste_len == 0 || t_idx >= NUM_TABLEAU {
            return false;
        }
        let card = self.waste[self.waste_len - 1];
        let tlen = self.tableau_len[t_idx];
        if tlen >= MAX_TABLEAU_COL {
            return false;
        }
        let ttop = if tlen > 0 { self.tableau[t_idx][tlen - 1] } else { 0 };
        if !can_stack_tableau(card, ttop, tlen == 0) {
            return false;
        }
        self.waste_len -= 1;
        self.tableau[t_idx][tlen] = card | CARD_FACE_UP;
        self.tableau_len[t_idx] = tlen + 1;
        self.apply_score_event(EV_WASTE_TO_TABLEAU);
        true
    }

    /// Moves top card of tableau column `src` to foundation `f_idx` if legal.
    pub fn tableau_to_foundation(&mut self, src: usize, f_idx: usize) -> bool {
        if src >= NUM_TABLEAU || f_idx >= NUM_FOUNDATIONS {
            return false;
        }
        let slen = self.tableau_len[src];
        if slen == 0 {
            return false;
        }
        let card = self.tableau[src][slen - 1];
        if !is_face_up(card) {
            return false;
        }
        let flen = self.foundation_len[f_idx];
        let ftop = if flen > 0 { self.foundations[f_idx][flen - 1] } else { 0 };
        if !can_stack_foundation(card, ftop, flen == 0) {
            return false;
        }
        self.tableau_len[src] = slen - 1;
        self.foundations[f_idx][flen] = card | CARD_FACE_UP;
        self.foundation_len[f_idx] = flen + 1;
        self.apply_score_event(EV_TO_FOUNDATION);
        if slen > 1 && !is_face_up(self.tableau[src][slen - 2]) {
            self.tableau[src][slen - 2] |= CARD_FACE_UP;
            self.apply_score_event(EV_FLIP_TABLEAU);
        }
        if self.is_won() {
            self.apply_score_event(EV_WIN_BONUS);
        }
        true
    }

    /// Timer tick (`0x01005189..0x010051be`), clamped to `0x7ffe = 32766`.
    pub fn tick_timer(&mut self) -> i32 {
        if self.timed != 0 && self.sec < 0x7ffe {
            self.sec += 1;
            if self.score_mode == SCORE_STANDARD && self.sec % 10 == 0 {
                self.apply_score_event(EV_TIMED_PENALTY);
            }
        }
        self.sec
    }

    pub fn is_won(&self) -> bool {
        self.foundation_len[0] == 13
            && self.foundation_len[1] == 13
            && self.foundation_len[2] == 13
            && self.foundation_len[3] == 13
    }

    /// Exact winning-card bounce initial velocity from `sol.exe` (`0x01004ec8..0x01004f00`).
    /// Returns `(dx, dy)` packed as `(dx << 16) | (dy & 0xffff)`.
    pub fn next_win_bounce_velocity(&mut self) -> (i32, i32) {
        let mut dx = (self.rand() % 110) - 65;
        if dx.abs() < 15 {
            dx = -20;
        }
        let dy = (self.rand() % 110) - 75;
        (dx, dy)
    }
}

impl Default for SolState {
    fn default() -> Self {
        Self::new()
    }
}

static mut STATE: SolState = SolState::new();

#[inline]
#[allow(static_mut_refs)]
fn state_mut() -> &'static mut SolState {
    unsafe { &mut STATE }
}

#[inline]
#[allow(static_mut_refs)]
fn state_ref() -> &'static SolState {
    unsafe { &STATE }
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_version() -> u32 {
    SOL_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_reset() {
    *state_mut() = SolState::new();
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_set_options(score_mode: i32, draw_count: i32, timed: i32) {
    let s = state_mut();
    s.score_mode = score_mode;
    s.draw_count = if draw_count == 1 { 1 } else { 3 };
    s.timed = if timed != 0 { 1 } else { 0 };
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_deal(seed: u32) {
    state_mut().deal(seed);
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_deck_ptr() -> *const u16 {
    state_ref().deck.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_deck_len() -> u32 {
    DECK_LEN as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_stock_len() -> i32 {
    state_ref().stock_len as i32
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_waste_len() -> i32 {
    state_ref().waste_len as i32
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_tableau_len(col: i32) -> i32 {
    if col < 0 || (col as usize) >= NUM_TABLEAU {
        return 0;
    }
    state_ref().tableau_len[col as usize] as i32
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_tableau_card(col: i32, row: i32) -> u32 {
    if col < 0
        || row < 0
        || (col as usize) >= NUM_TABLEAU
        || (row as usize) >= state_ref().tableau_len[col as usize]
    {
        return 0xffff;
    }
    state_ref().tableau[col as usize][row as usize] as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_foundation_len(f_idx: i32) -> i32 {
    if f_idx < 0 || (f_idx as usize) >= NUM_FOUNDATIONS {
        return 0;
    }
    state_ref().foundation_len[f_idx as usize] as i32
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_can_stack_tableau(moving: u32, target: u32, target_empty: i32) -> i32 {
    if can_stack_tableau(moving as u16, target as u16, target_empty != 0) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_can_stack_foundation(moving: u32, target: u32, target_empty: i32) -> i32 {
    if can_stack_foundation(moving as u16, target as u16, target_empty != 0) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_calc_win_bonus(timed: i32, sec: i32) -> i32 {
    calc_win_bonus(timed != 0, sec)
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_draw_stock() -> i32 {
    state_mut().draw_stock()
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_waste_to_foundation(f_idx: i32) -> i32 {
    if f_idx < 0 {
        return 0;
    }
    if state_mut().waste_to_foundation(f_idx as usize) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_waste_to_tableau(t_idx: i32) -> i32 {
    if t_idx < 0 {
        return 0;
    }
    if state_mut().waste_to_tableau(t_idx as usize) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_tableau_to_foundation(src: i32, f_idx: i32) -> i32 {
    if src < 0 || f_idx < 0 {
        return 0;
    }
    if state_mut().tableau_to_foundation(src as usize, f_idx as usize) {
        1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_tick_timer() -> i32 {
    state_mut().tick_timer()
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_apply_score_event(event: i32) -> i32 {
    if event < 0 {
        return state_ref().score;
    }
    state_mut().apply_score_event(event as usize)
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_score() -> i32 {
    state_ref().score
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_sec() -> i32 {
    state_ref().sec
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_passes() -> i32 {
    state_ref().passes
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_get_rng_state() -> u32 {
    state_ref().rng_state
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_rand() -> i32 {
    state_mut().rand()
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_is_won() -> i32 {
    if state_ref().is_won() { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn sol_deal_batch(start_seed: u32, count: u32, out_checksum: *mut u32) -> u32 {
    let s = state_mut();
    let mut sum = 0u32;
    for i in 0..count {
        s.deal(start_seed.wrapping_add(i));
        for &c in s.deck.iter() {
            sum = sum.wrapping_mul(31).wrapping_add(c as u32 + 1);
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
    fn shuffle_produces_complete_permutation() {
        let mut s = SolState::new();
        s.deal(1234);
        let mut seen = [false; 52];
        for &c in &s.deck {
            assert!((c as usize) < 52);
            assert!(!seen[c as usize]);
            seen[c as usize] = true;
        }
        assert!(seen.iter().all(|&x| x));
        assert_eq!(s.stock_len, 24);
        assert_eq!(s.tableau_len, [1, 2, 3, 4, 5, 6, 7]);
        for col in 0..NUM_TABLEAU {
            let len = s.tableau_len[col];
            assert!(is_face_up(s.tableau[col][len - 1]));
            for r in 0..(len - 1) {
                assert!(!is_face_up(s.tableau[col][r]));
            }
        }
    }

    #[test]
    fn tableau_and_foundation_rules_match_xp() {
        // King of Spades (12*4+3 = 51) on empty
        assert!(can_stack_tableau(51 | CARD_FACE_UP, 0, true));
        // Queen of Hearts (11*4+2 = 46) not on empty
        assert!(!can_stack_tableau(46 | CARD_FACE_UP, 0, true));
        // Queen of Hearts on King of Spades (face up)
        assert!(can_stack_tableau(46 | CARD_FACE_UP, 51 | CARD_FACE_UP, false));
        // Queen of Hearts on King of Spades (face down) -> false
        assert!(!can_stack_tableau(46 | CARD_FACE_UP, 51, false));
        // Ace of Diamonds (1) on empty foundation
        assert!(can_stack_foundation(1 | CARD_FACE_UP, 0, true));
        // 2 of Diamonds (5) on Ace of Diamonds (1)
        assert!(can_stack_foundation(5 | CARD_FACE_UP, 1 | CARD_FACE_UP, false));
    }

    #[test]
    fn win_bonus_matches_xp_formula() {
        assert_eq!(calc_win_bonus(true, 119), 0);
        assert_eq!(calc_win_bonus(false, 200), 0);
        // sec = 120 -> 120 >> 2 = 30 -> 20000 / 30 = 666 -> 666 * 35 = 23310
        assert_eq!(calc_win_bonus(true, 120), 23310);
    }
}
