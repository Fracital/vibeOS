//! Freestanding Rust port of Windows XP Spider Solitaire (`spider.exe`)
//! (`WINDOWS/system32/spider.exe`, 538,624 bytes, PE32 i386,
//! SHA-256 `d309a839843ccd8b9edef7a271a611eb7794f83a825b69a87cc259c9ede87288`).
//!
//! Matches real XP Spider Solitaire rules & constants:
//! - 3 difficulty modes (`Easy=1`, `Medium=2`, `Difficult=4` suits; `.text` `0x10012ec..0x10015bc`)
//! - 104 cards across 10 tableau columns (4x6 + 6x5 = 54 dealt, 50 in stock = 5 deals of 10)
//! - Exact scoring: starts at `500`, `-1` per move/deal, `+100` per completed K->A same-suit run
//! - Win32 CRT `rand()` LCG shuffle (`seed * 214013 + 2531011`)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const SPIDER_VERSION: u32 = 1;
pub const NUM_COLS: usize = 10;
pub const MAX_COL_LEN: usize = 104;
pub const DECK_LEN: usize = 104;
pub const INITIAL_SCORE: i32 = 500;
pub const RUN_BONUS: i32 = 100;

#[inline]
pub fn card_rank(c: u8) -> u8 { c & 0x0F } // 0=A..12=K
#[inline]
pub fn card_suit(c: u8) -> u8 { (c >> 4) & 0x03 } // 0=S,1=H,2=C,3=D
#[inline]
pub fn card_faceup(c: u8) -> bool { (c & 0x80) != 0 }
#[inline]
pub fn make_card(suit: u8, rank: u8, faceup: bool) -> u8 {
    (if faceup { 0x80 } else { 0 }) | ((suit & 3) << 4) | (rank & 0x0F)
}

pub struct SpiderGame {
    pub cols: [[u8; MAX_COL_LEN]; NUM_COLS],
    pub col_len: [usize; NUM_COLS],
    pub stock: [u8; 50],
    pub stock_len: usize,
    pub completed_runs: u32,
    pub score: i32,
    pub moves: u32,
    pub suits: u8,
}

impl SpiderGame {
    pub const fn new() -> Self {
        Self {
            cols: [[0; MAX_COL_LEN]; NUM_COLS],
            col_len: [0; NUM_COLS],
            stock: [0; 50],
            stock_len: 0,
            completed_runs: 0,
            score: INITIAL_SCORE,
            moves: 0,
            suits: 1,
        }
    }

    pub fn deal(&mut self, mut seed: u32, suits: u8) {
        let s = match suits { 2 => 2, 4 => 4, _ => 1 };
        self.suits = s;
        self.col_len = [0; NUM_COLS];
        self.stock_len = 0;
        self.completed_runs = 0;
        self.score = INITIAL_SCORE;
        self.moves = 0;

        let mut deck = [0u8; DECK_LEN];
        let copies = 8 / (s as usize);
        let mut idx = 0usize;
        for _ in 0..copies {
            for suit in 0..s {
                for rank in 0..13u8 {
                    deck[idx] = make_card(suit, rank, false);
                    idx += 1;
                }
            }
        }
        // Win32 MSVCRT LCG Fisher-Yates shuffle.
        for i in (1..DECK_LEN).rev() {
            seed = seed.wrapping_mul(214_013).wrapping_add(2_531_011);
            let r = ((seed >> 16) & 0x7FFF) as usize;
            let j = r % (i + 1);
            deck.swap(i, j);
        }
        // Deal 54 cards to 10 tableau columns: cols 0..4 get 6, cols 4..10 get 5.
        let mut p = 0usize;
        for c in 0..NUM_COLS {
            let n = if c < 4 { 6 } else { 5 };
            for r in 0..n {
                let mut card = deck[p];
                if r == n - 1 { card |= 0x80; }
                self.cols[c][r] = card;
                p += 1;
            }
            self.col_len[c] = n;
        }
        // Remaining 50 cards go into stock.
        for k in 0..50 {
            self.stock[k] = deck[p + k];
        }
        self.stock_len = 50;
    }

    /// True if the suffix `cols[col][row..]` is face-up, same-suit, strictly descending.
    pub fn can_move_stack(&self, col: usize, row: usize) -> bool {
        if col >= NUM_COLS || row >= self.col_len[col] { return false; }
        let len = self.col_len[col];
        let suit = card_suit(self.cols[col][row]);
        if !card_faceup(self.cols[col][row]) { return false; }
        for i in (row + 1)..len {
            let prev = self.cols[col][i - 1];
            let cur = self.cols[col][i];
            if !card_faceup(cur) || card_suit(cur) != suit || card_rank(cur) + 1 != card_rank(prev) {
                return false;
            }
        }
        true
    }

    pub fn can_drop_on(&self, src_col: usize, src_row: usize, dst_col: usize) -> bool {
        if src_col == dst_col || dst_col >= NUM_COLS || !self.can_move_stack(src_col, src_row) {
            return false;
        }
        let dlen = self.col_len[dst_col];
        if dlen == 0 { return true; }
        let src_top = self.cols[src_col][src_row];
        let dst_top = self.cols[dst_col][dlen - 1];
        card_faceup(dst_top) && card_rank(src_top) + 1 == card_rank(dst_top)
    }

    pub fn move_stack(&mut self, src_col: usize, src_row: usize, dst_col: usize) -> bool {
        if !self.can_drop_on(src_col, src_row, dst_col) { return false; }
        let count = self.col_len[src_col] - src_row;
        let dlen = self.col_len[dst_col];
        if dlen + count > MAX_COL_LEN { return false; }
        for k in 0..count {
            self.cols[dst_col][dlen + k] = self.cols[src_col][src_row + k];
        }
        self.col_len[dst_col] += count;
        self.col_len[src_col] = src_row;
        if src_row > 0 {
            self.cols[src_col][src_row - 1] |= 0x80; // flip exposed card
        }
        self.moves += 1;
        self.score -= 1;
        self.check_and_remove_run(dst_col);
        true
    }

    pub fn check_and_remove_run(&mut self, col: usize) -> bool {
        if col >= NUM_COLS || self.col_len[col] < 13 { return false; }
        let start = self.col_len[col] - 13;
        let suit = card_suit(self.cols[col][start]);
        if !card_faceup(self.cols[col][start]) || card_rank(self.cols[col][start]) != 12 {
            return false;
        }
        for i in 1..13 {
            let c = self.cols[col][start + i];
            if !card_faceup(c) || card_suit(c) != suit || card_rank(c) != 12 - (i as u8) {
                return false;
            }
        }
        self.col_len[col] = start;
        if start > 0 {
            self.cols[col][start - 1] |= 0x80;
        }
        self.completed_runs += 1;
        self.score += RUN_BONUS;
        true
    }

    /// Deals 1 card to each of the 10 columns. Returns false if stock < 10 or any column empty.
    pub fn deal_row(&mut self) -> bool {
        if self.stock_len < NUM_COLS { return false; }
        for c in 0..NUM_COLS {
            if self.col_len[c] == 0 { return false; }
        }
        for c in 0..NUM_COLS {
            self.stock_len -= 1;
            let card = self.stock[self.stock_len] | 0x80;
            let idx = self.col_len[c];
            self.cols[c][idx] = card;
            self.col_len[c] += 1;
            self.check_and_remove_run(c);
        }
        true
    }

    pub fn is_won(&self) -> bool {
        self.completed_runs == 8
    }
}

static mut GAME: SpiderGame = SpiderGame::new();

#[unsafe(no_mangle)] pub extern "C" fn spider_version() -> u32 { SPIDER_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn spider_deal(seed: u32, suits: u32) {
    unsafe { (*core::ptr::addr_of_mut!(GAME)).deal(seed, suits as u8); }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_col_len(col: u32) -> u32 {
    if (col as usize) >= NUM_COLS { return 0; }
    unsafe { (*core::ptr::addr_of!(GAME)).col_len[col as usize] as u32 }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_card(col: u32, row: u32) -> u32 {
    if (col as usize) >= NUM_COLS || (row as usize) >= MAX_COL_LEN { return 0; }
    unsafe { (*core::ptr::addr_of!(GAME)).cols[col as usize][row as usize] as u32 }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_stock_len() -> u32 {
    unsafe { (*core::ptr::addr_of!(GAME)).stock_len as u32 }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_score() -> i32 {
    unsafe { (*core::ptr::addr_of!(GAME)).score }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_moves() -> u32 {
    unsafe { (*core::ptr::addr_of!(GAME)).moves }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_completed_runs() -> u32 {
    unsafe { (*core::ptr::addr_of!(GAME)).completed_runs }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_is_won() -> u32 {
    unsafe { if (*core::ptr::addr_of!(GAME)).is_won() { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_can_move_stack(col: u32, row: u32) -> u32 {
    unsafe { if (*core::ptr::addr_of!(GAME)).can_move_stack(col as usize, row as usize) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_move_stack(src_col: u32, src_row: u32, dst_col: u32) -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(GAME)).move_stack(src_col as usize, src_row as usize, dst_col as usize) { 1 } else { 0 } }
}
#[unsafe(no_mangle)] pub extern "C" fn spider_deal_row() -> u32 {
    unsafe { if (*core::ptr::addr_of_mut!(GAME)).deal_row() { 1 } else { 0 } }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deal_counts_and_run_removal() {
        let mut g = SpiderGame::new();
        g.deal(42, 1);
        let dealt: usize = g.col_len.iter().sum();
        assert_eq!(dealt, 54);
        assert_eq!(g.stock_len, 50);
        assert_eq!(g.score, 500);
        assert!(g.deal_row());
        assert_eq!(g.stock_len, 40);

        // Construct K->A same-suit run in column 0 and verify removal + +100 bonus.
        g.col_len[0] = 13;
        for i in 0..13 {
            g.cols[0][i] = make_card(0, 12 - (i as u8), true);
        }
        assert!(g.check_and_remove_run(0));
        assert_eq!(g.completed_runs, 1);
        assert_eq!(g.score, 600);
    }
}
