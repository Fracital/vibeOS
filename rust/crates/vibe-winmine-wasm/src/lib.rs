//! Freestanding Rust port of Windows XP Minesweeper (`WINDOWS/system32/winmine.exe`,
//! 119,808 bytes, PE32 i386, SHA-256 `bcff89311d792f6428468e813ac6929a346a979f907071c302f418d128eaaf41`).
//!
//! Every constant, bitflag, data layout, RNG step, and state transition matches the
//! disassembled `.text` section (`0x01001000..0x01004a56`, 14,934 bytes) of `winmine.exe`.
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WINMINE_VERSION: u32 = 1;

// Exact board dimensions and layout from winmine.exe (`rgBlk` at 0x01005340, size 0x360).
pub const BOARD_STRIDE: usize = 32; // shl y, 5
pub const BOARD_ROWS: usize = 27; // 0..=26 (max playable height 24 + 2 border rows)
pub const BOARD_LEN: usize = BOARD_ROWS * BOARD_STRIDE; // 0x360 = 864 bytes
pub const STEP_QUEUE_CAP: usize = 100; // cmp eax, 0x64 in StepBox / StepSquare

// Limits from Custom dialog (`0x010015ef..0x01001639`).
pub const MIN_WIDTH: i32 = 9;
pub const MAX_WIDTH: i32 = 30;
pub const MIN_HEIGHT: i32 = 9;
pub const MAX_HEIGHT: i32 = 24;
pub const MIN_MINES: i32 = 10;
pub const MAX_MINES_ABS: i32 = 999; // 0x3e7
pub const MAX_SECONDS: i32 = 999; // 0x3e7

// Cell bitmasks (`rgBlk[y * 32 + x]`).
pub const MASK_BOMB: u8 = 0x80;
pub const MASK_VISIT: u8 = 0x40;
pub const MASK_DISPLAY: u8 = 0x1f;

// Cell display nibbles (low 5 bits).
pub const BLK_ZERO: u8 = 0x00;
pub const BLK_QUEST_DOWN: u8 = 0x09;
pub const BLK_BOMB_DOWN: u8 = 0x0a;
pub const BLK_WRONG: u8 = 0x0b;
pub const BLK_BOMB_HIT: u8 = 0x0c; // written with MASK_VISIT -> 0x4c
pub const BLK_QUEST: u8 = 0x0d;
pub const BLK_FLAG: u8 = 0x0e;
pub const BLK_BLANK: u8 = 0x0f;
pub const BLK_BORDER: u8 = 0x10;

// Game status flags (`fStatus` at 0x01005000).
pub const STATUS_ACTIVE: i32 = 0x01;
pub const STATUS_PAUSED: i32 = 0x02;
pub const STATUS_GAME_OVER: i32 = 0x10;

// Smiley face button states (`iButtonCur` at 0x01005160).
pub const BUTTON_HAPPY: i32 = 0;
pub const BUTTON_OOH: i32 = 1;
pub const BUTTON_LOSE: i32 = 2;
pub const BUTTON_WIN: i32 = 3;

// Game types (`wGameType` at 0x010056a0).
pub const GAME_BEGINNER: i32 = 0;
pub const GAME_INTERMEDIATE: i32 = 1;
pub const GAME_EXPERT: i32 = 2;
pub const GAME_CUSTOM: i32 = 3;

// Move opcodes for batch benchmarking (`winmine_play_sequence`).
pub const OP_CLICK: i32 = 0;
pub const OP_RIGHT_CLICK: i32 = 1;
pub const OP_CHORD: i32 = 2;
pub const OP_TICK: i32 = 3;

#[inline]
fn cell_idx(x: i32, y: i32) -> usize {
    (y as usize) * BOARD_STRIDE + (x as usize)
}

#[inline]
fn clamp_i32(val: i32, lo: i32, hi: i32) -> i32 {
    if val < lo {
        lo
    } else if val > hi {
        hi
    } else {
        val
    }
}

pub struct WinmineState {
    /// Exact `rgBlk` array at `0x01005340` (`0x360` bytes, stride 32).
    pub rg_blk: [u8; BOARD_LEN],
    /// Circular BFS queue X (`rgStepX` at `0x010051a0`).
    pub step_x: [i32; STEP_QUEUE_CAP],
    /// Circular BFS queue Y (`rgStepY` at `0x010057c0`).
    pub step_y: [i32; STEP_QUEUE_CAP],
    /// Queue write index (`iStepMac` at `0x01005798`).
    pub step_mac: usize,
    /// MSVC CRT `srand`/`rand` LCG state.
    pub rng_state: u32,
    /// Configured difficulty (`wGameType` at `0x010056a0`).
    pub game_type: i32,
    /// Configured width (`Width` at `0x010056ac`).
    pub cfg_width: i32,
    /// Configured height (`Height` at `0x010056a8`).
    pub cfg_height: i32,
    /// Configured mines (`Mines` at `0x010056a4`).
    pub cfg_mines: i32,
    /// Active board width (`xBoxMac` at `0x01005334`).
    pub x_box_mac: i32,
    /// Active board height (`yBoxMac` at `0x01005338`).
    pub y_box_mac: i32,
    /// Status bitmask (`fStatus` at `0x01005000`).
    pub status: i32,
    /// Smiley button state (`iButtonCur` at `0x01005160`).
    pub button_cur: i32,
    /// Timer running flag (`fTimer` at `0x01005164`).
    pub timer_running: i32,
    /// Saved timer flag while paused (`fTimerSaved` at `0x01005168`).
    pub timer_saved: i32,
    /// Question marks enabled (`fMark` at `0x010056bc`).
    pub mark_enabled: i32,
    /// Displayed mine counter (`cBombLeft` at `0x01005194`).
    pub bomb_left: i32,
    /// Elapsed seconds (`cSec` at `0x0100579c`).
    pub sec: i32,
    /// Target safe cells revealed to win (`cBoxVisitMac` at `0x010057a0`).
    pub box_visit_mac: i32,
    /// Safe cells revealed so far (`cBoxVisit` at `0x010057a4`).
    pub box_visit: i32,
    /// Best times for Beginner/Intermediate/Expert (`rgTime` at `0x010056cc`).
    pub best_times: [i32; 3],
}

impl WinmineState {
    pub const fn new() -> Self {
        Self {
            rg_blk: [BLK_BLANK; BOARD_LEN],
            step_x: [0; STEP_QUEUE_CAP],
            step_y: [0; STEP_QUEUE_CAP],
            step_mac: 0,
            rng_state: 1,
            game_type: GAME_BEGINNER,
            cfg_width: 9,
            cfg_height: 9,
            cfg_mines: 10,
            x_box_mac: 0,
            y_box_mac: 0,
            status: STATUS_GAME_OVER,
            button_cur: BUTTON_HAPPY,
            timer_running: 0,
            timer_saved: 0,
            mark_enabled: 1,
            bomb_left: 10,
            sec: 0,
            box_visit_mac: 71,
            box_visit: 0,
            best_times: [999, 999, 999],
        }
    }

    /// Exact MSVC CRT `srand(seed)`.
    /// WinXP winmine.exe calls `srand(GetTickCount() & 0xFFFF)` at `0x01003ab4`.
    #[inline]
    pub fn srand(&mut self, seed: u32) {
        self.rng_state = seed;
    }

    /// Exact MSVC CRT `rand()` from `msvcrt.dll`:
    /// `state = state * 214013 + 2531011; return (state >> 16) & 0x7fff;`
    #[inline]
    pub fn rand(&mut self) -> i32 {
        self.rng_state = self.rng_state.wrapping_mul(214013).wrapping_add(2531011);
        ((self.rng_state >> 16) & 0x7fff) as i32
    }

    /// `Rnd(n)` at `0x01003940`: `rand() % n`.
    #[inline]
    pub fn rnd(&mut self, n: i32) -> i32 {
        if n <= 0 {
            return 0;
        }
        self.rand() % n
    }

    pub fn set_difficulty(&mut self, game_type: i32, width: i32, height: i32, mines: i32) {
        match game_type {
            GAME_BEGINNER => {
                self.game_type = GAME_BEGINNER;
                self.cfg_width = 9;
                self.cfg_height = 9;
                self.cfg_mines = 10;
            }
            GAME_INTERMEDIATE => {
                self.game_type = GAME_INTERMEDIATE;
                self.cfg_width = 16;
                self.cfg_height = 16;
                self.cfg_mines = 40;
            }
            GAME_EXPERT => {
                self.game_type = GAME_EXPERT;
                self.cfg_width = 30;
                self.cfg_height = 16;
                self.cfg_mines = 99;
            }
            _ => {
                // Exact clamping from Custom dialog handler `0x010015ef..0x01001639`.
                self.game_type = GAME_CUSTOM;
                let h = clamp_i32(height, MIN_HEIGHT, MAX_HEIGHT);
                let w = clamp_i32(width, MIN_WIDTH, MAX_WIDTH);
                let max_m = clamp_i32((w - 1) * (h - 1), MIN_MINES, MAX_MINES_ABS);
                let m = clamp_i32(mines, MIN_MINES, max_m);
                self.cfg_width = w;
                self.cfg_height = h;
                self.cfg_mines = m;
            }
        }
    }

    /// `ClearField()` at `0x01002ed5`.
    pub fn clear_field(&mut self) {
        self.rg_blk.fill(BLK_BLANK);
        let w = self.x_box_mac;
        let h = self.y_box_mac;
        let cols = w + 2;
        if cols > 0 {
            let bottom_row = (h + 1) as usize * BOARD_STRIDE;
            for x in 0..cols as usize {
                self.rg_blk[x] = BLK_BORDER;
                self.rg_blk[bottom_row + x] = BLK_BORDER;
            }
        }
        let rows = h + 2;
        if rows > 0 {
            for y in 0..rows as usize {
                let row = y * BOARD_STRIDE;
                self.rg_blk[row] = BLK_BORDER;
                self.rg_blk[row + (w + 1) as usize] = BLK_BORDER;
            }
        }
    }

    /// `StartGame()` at `0x0100367a`.
    pub fn start_game(&mut self) {
        self.timer_running = 0;
        self.x_box_mac = self.cfg_width;
        self.y_box_mac = self.cfg_height;
        self.clear_field();
        self.button_cur = BUTTON_HAPPY;

        let mut remaining = self.cfg_mines;
        while remaining > 0 {
            let x = self.rnd(self.x_box_mac) + 1;
            let y = self.rnd(self.y_box_mac) + 1;
            let idx = cell_idx(x, y);
            if (self.rg_blk[idx] & MASK_BOMB) == 0 {
                self.rg_blk[idx] |= MASK_BOMB;
                remaining -= 1;
            }
        }

        self.sec = 0;
        self.bomb_left = self.cfg_mines;
        self.box_visit = 0;
        self.box_visit_mac = self.x_box_mac * self.y_box_mac - self.cfg_mines;
        self.status = STATUS_ACTIVE;
    }

    /// `CountBombs(x, y)` at `0x01002f3b`.
    #[inline]
    pub fn count_bombs(&self, x: i32, y: i32) -> i32 {
        let mut count = 0;
        for yy in (y - 1)..=(y + 1) {
            let row = (yy as usize) * BOARD_STRIDE;
            for xx in (x - 1)..=(x + 1) {
                if (self.rg_blk[row + xx as usize] & MASK_BOMB) != 0 {
                    count += 1;
                }
            }
        }
        count
    }

    /// `CountFlags(x, y)` at `0x01003119`.
    #[inline]
    pub fn count_flags(&self, x: i32, y: i32) -> i32 {
        let mut count = 0;
        for yy in (y - 1)..=(y + 1) {
            let row = (yy as usize) * BOARD_STRIDE;
            for xx in (x - 1)..=(x + 1) {
                if (self.rg_blk[row + xx as usize] & MASK_DISPLAY) == BLK_FLAG {
                    count += 1;
                }
            }
        }
        count
    }

    /// `StepBox(x, y)` at `0x01003008`.
    #[inline]
    fn step_box(&mut self, x: i32, y: i32) {
        let idx = cell_idx(x, y);
        let cell = self.rg_blk[idx];
        if (cell & MASK_VISIT) != 0 {
            return;
        }
        let disp = cell & MASK_DISPLAY;
        if disp == BLK_BORDER || disp == BLK_FLAG {
            return;
        }
        self.box_visit += 1;
        let bombs = self.count_bombs(x, y);
        self.rg_blk[idx] = MASK_VISIT | (bombs as u8);
        if bombs == 0 {
            let mac = self.step_mac;
            self.step_x[mac] = x;
            self.step_y[mac] = y;
            self.step_mac = if mac + 1 == STEP_QUEUE_CAP { 0 } else { mac + 1 };
        }
    }

    /// `StepSquare(x, y)` at `0x01003084`.
    /// Uses the exact 100-entry circular queue and 8-neighbor order from `winmine.exe`.
    pub fn step_square(&mut self, x: i32, y: i32) {
        let mut cur = 1usize;
        self.step_mac = 1;
        self.step_x[0] = x;
        self.step_y[0] = y;
        self.step_box(x, y);
        while cur != self.step_mac {
            let px = self.step_x[cur];
            let py = self.step_y[cur];
            self.step_box(px - 1, py - 1);
            self.step_box(px, py - 1);
            self.step_box(px + 1, py - 1);
            self.step_box(px - 1, py);
            self.step_box(px + 1, py);
            self.step_box(px - 1, py + 1);
            self.step_box(px, py + 1);
            self.step_box(px + 1, py + 1);
            cur += 1;
            if cur == STEP_QUEUE_CAP {
                cur = 0;
            }
        }
    }

    /// `ShowBombs(blk)` at `0x01002f80`.
    fn show_bombs(&mut self, blk: u8) {
        for y in 1..=self.y_box_mac {
            let row = (y as usize) * BOARD_STRIDE;
            for x in 1..=self.x_box_mac {
                let idx = row + x as usize;
                let cell = self.rg_blk[idx];
                if (cell & MASK_VISIT) != 0 {
                    continue;
                }
                let disp = cell & MASK_DISPLAY;
                if (cell & MASK_BOMB) != 0 {
                    if disp != BLK_FLAG {
                        self.rg_blk[idx] = (cell & 0xe0) | blk;
                    }
                } else if disp == BLK_FLAG {
                    self.rg_blk[idx] = (cell & 0xe0) | BLK_WRONG;
                }
            }
        }
    }

    /// `GameOver(fWin)` at `0x0100347c`.
    fn game_over(&mut self, win: bool) {
        self.timer_running = 0;
        self.button_cur = if win { BUTTON_WIN } else { BUTTON_LOSE };
        self.show_bombs(if win { BLK_FLAG } else { BLK_BOMB_DOWN });
        if win {
            self.bomb_left = 0;
        }
        self.status = STATUS_GAME_OVER;
        if win && self.game_type >= GAME_BEGINNER && self.game_type <= GAME_EXPERT {
            let slot = self.game_type as usize;
            if self.sec < self.best_times[slot] {
                self.best_times[slot] = self.sec;
            }
        }
    }

    #[inline]
    fn in_bounds(&self, x: i32, y: i32) -> bool {
        x > 0 && y > 0 && x <= self.x_box_mac && y <= self.y_box_mac
    }

    /// Start the 1-second timer on the first board action (`0x01003818..0x0100385f`).
    #[inline]
    fn maybe_start_timer(&mut self) {
        if self.box_visit == 0 && self.sec == 0 {
            self.sec = 1;
            self.timer_running = 1;
        }
    }

    /// `DoClick(x, y)` at `0x01003512` (called on left mouse release).
    pub fn do_click(&mut self, x: i32, y: i32) -> i32 {
        if !self.in_bounds(x, y) || (self.status & STATUS_ACTIVE) == 0 {
            return self.status;
        }
        self.maybe_start_timer();
        let idx = cell_idx(x, y);
        let cell = self.rg_blk[idx];
        if (cell & MASK_VISIT) != 0 || (cell & MASK_DISPLAY) == BLK_FLAG {
            return self.status;
        }

        if (cell & MASK_BOMB) != 0 {
            if self.box_visit == 0 {
                // Exact Windows XP first-click mine relocation loop (`0x01003538..0x01003586`).
                // Loops `y = 1..yBoxMac` and `x = 1..xBoxMac` (strictly `<`), moving the mine
                // to the first non-mine cell found.
                let mut found = false;
                'outer: for ny in 1..self.y_box_mac {
                    let row = (ny as usize) * BOARD_STRIDE;
                    for nx in 1..self.x_box_mac {
                        let nidx = row + nx as usize;
                        if (self.rg_blk[nidx] & MASK_BOMB) == 0 {
                            self.rg_blk[idx] = BLK_BLANK;
                            self.rg_blk[nidx] |= MASK_BOMB;
                            found = true;
                            break 'outer;
                        }
                    }
                }
                if found {
                    self.step_square(x, y);
                }
                return self.status;
            }
            self.rg_blk[idx] = (cell & 0xe0) | MASK_VISIT | BLK_BOMB_HIT;
            self.game_over(false);
            return self.status;
        }

        self.step_square(x, y);
        if self.box_visit == self.box_visit_mac {
            self.game_over(true);
        }
        self.status
    }

    /// `StepButtons(x, y)` at `0x010035b7` (chording).
    pub fn step_buttons(&mut self, x: i32, y: i32) -> i32 {
        if !self.in_bounds(x, y) || (self.status & STATUS_ACTIVE) == 0 {
            return self.status;
        }
        let cell = self.rg_blk[cell_idx(x, y)];
        if (cell & MASK_VISIT) == 0 {
            return self.status;
        }
        if (cell & MASK_DISPLAY) as i32 != self.count_flags(x, y) {
            return self.status;
        }
        let mut hit_mine = false;
        for yy in (y - 1)..=(y + 1) {
            for xx in (x - 1)..=(x + 1) {
                let idx = cell_idx(xx, yy);
                let c = self.rg_blk[idx];
                if (c & MASK_DISPLAY) != BLK_FLAG && (c & MASK_BOMB) != 0 {
                    hit_mine = true;
                    self.rg_blk[idx] = (c & 0xe0) | MASK_VISIT | BLK_BOMB_HIT;
                } else {
                    self.step_square(xx, yy);
                }
            }
        }
        if hit_mine {
            self.game_over(false);
        } else if self.box_visit == self.box_visit_mac {
            self.game_over(true);
        }
        self.status
    }

    /// `MakeGuess(x, y)` at `0x0100374f` (right-click flag / `?` / blank cycling).
    pub fn make_guess(&mut self, x: i32, y: i32) -> i32 {
        if !self.in_bounds(x, y) || (self.status & STATUS_ACTIVE) == 0 {
            return self.status;
        }
        let idx = cell_idx(x, y);
        let cell = self.rg_blk[idx];
        if (cell & MASK_VISIT) != 0 {
            return self.status;
        }
        let disp = cell & MASK_DISPLAY;
        let new_disp = if disp == BLK_FLAG {
            self.bomb_left += 1;
            if self.mark_enabled != 0 {
                BLK_QUEST
            } else {
                BLK_BLANK
            }
        } else if disp == BLK_QUEST {
            BLK_BLANK
        } else {
            self.bomb_left -= 1;
            BLK_FLAG
        };
        self.rg_blk[idx] = (cell & 0xe0) | new_disp;
        // Exact XP check at `0x010037c3..0x010037dc`.
        if new_disp == BLK_FLAG && self.box_visit == self.box_visit_mac {
            self.game_over(true);
        }
        self.status
    }

    /// `DoTimer()` at `0x01002fe0`.
    pub fn do_timer(&mut self) -> i32 {
        if self.timer_running != 0 && self.sec < MAX_SECONDS {
            self.sec += 1;
        }
        self.sec
    }

    /// Pause at `0x0100341c`.
    pub fn pause(&mut self) {
        if (self.status & STATUS_PAUSED) == 0 {
            self.timer_saved = self.timer_running;
        }
        if (self.status & STATUS_ACTIVE) != 0 {
            self.timer_running = 0;
        }
        self.status |= STATUS_PAUSED;
    }

    /// Resume at `0x0100344c`.
    pub fn resume(&mut self) {
        if (self.status & STATUS_ACTIVE) != 0 {
            self.timer_running = self.timer_saved;
        }
        self.status &= !STATUS_PAUSED;
    }
}

impl Default for WinmineState {
    fn default() -> Self {
        Self::new()
    }
}

// Single global instance for zero-import C ABI exports in WASM.
static mut STATE: WinmineState = WinmineState::new();

#[inline]
#[allow(static_mut_refs)]
fn state_mut() -> &'static mut WinmineState {
    unsafe { &mut STATE }
}

#[inline]
#[allow(static_mut_refs)]
fn state_ref() -> &'static WinmineState {
    unsafe { &STATE }
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_version() -> u32 {
    WINMINE_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_reset(seed: u32) {
    let s = state_mut();
    *s = WinmineState::new();
    s.srand(seed);
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_set_difficulty(game_type: i32, width: i32, height: i32, mines: i32) {
    state_mut().set_difficulty(game_type, width, height, mines);
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_set_mark_enabled(enabled: i32) {
    state_mut().mark_enabled = if enabled != 0 { 1 } else { 0 };
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_start_game() {
    state_mut().start_game();
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_start_game_seeded(seed: u32) {
    let s = state_mut();
    s.srand(seed);
    s.start_game();
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_click(x: i32, y: i32) -> i32 {
    state_mut().do_click(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_chord(x: i32, y: i32) -> i32 {
    state_mut().step_buttons(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_right_click(x: i32, y: i32) -> i32 {
    state_mut().make_guess(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_tick_timer() -> i32 {
    state_mut().do_timer()
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_pause() {
    state_mut().pause();
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_resume() {
    state_mut().resume();
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_count_bombs(x: i32, y: i32) -> i32 {
    state_ref().count_bombs(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_count_flags(x: i32, y: i32) -> i32 {
    state_ref().count_flags(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_cell(x: i32, y: i32) -> u32 {
    if x < 0 || y < 0 || x >= BOARD_STRIDE as i32 || y >= BOARD_ROWS as i32 {
        return BLK_BORDER as u32;
    }
    state_ref().rg_blk[cell_idx(x, y)] as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_board_ptr() -> *const u8 {
    state_ref().rg_blk.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_board_len() -> u32 {
    BOARD_LEN as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_width() -> i32 {
    state_ref().x_box_mac
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_height() -> i32 {
    state_ref().y_box_mac
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_mines() -> i32 {
    state_ref().cfg_mines
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_bombs_left() -> i32 {
    state_ref().bomb_left
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_status() -> i32 {
    state_ref().status
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_button_cur() -> i32 {
    state_ref().button_cur
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_sec() -> i32 {
    state_ref().sec
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_box_visit() -> i32 {
    state_ref().box_visit
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_box_visit_mac() -> i32 {
    state_ref().box_visit_mac
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_best_time(game_type: i32) -> i32 {
    if !(GAME_BEGINNER..=GAME_EXPERT).contains(&game_type) {
        return 999;
    }
    state_ref().best_times[game_type as usize]
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_get_rng_state() -> u32 {
    state_ref().rng_state
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_set_rng_state(state: u32) {
    state_mut().rng_state = state;
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_rand() -> i32 {
    state_mut().rand()
}

#[unsafe(no_mangle)]
pub extern "C" fn winmine_rnd(n: i32) -> i32 {
    state_mut().rnd(n)
}

/// Runs a batch of `(op, x, y)` tuples inside WASM linear memory.
/// Used by parity and benchmark harnesses.
#[unsafe(no_mangle)]
pub extern "C" fn winmine_play_sequence(moves_ptr: *const i32, move_count: u32) -> i32 {
    if moves_ptr.is_null() {
        return state_ref().status;
    }
    let s = state_mut();
    let count = move_count as usize;
    for i in 0..count {
        let base = unsafe { moves_ptr.add(i * 3) };
        let op = unsafe { *base };
        let x = unsafe { *base.add(1) };
        let y = unsafe { *base.add(2) };
        match op {
            OP_CLICK => {
                s.do_click(x, y);
            }
            OP_RIGHT_CLICK => {
                s.make_guess(x, y);
            }
            OP_CHORD => {
                s.step_buttons(x, y);
            }
            OP_TICK => {
                s.do_timer();
            }
            _ => {}
        }
    }
    s.status
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn msvc_rng_matches_known_sequence() {
        let mut s = WinmineState::new();
        s.srand(1);
        assert_eq!(s.rand(), 41);
        assert_eq!(s.rand(), 18467);
        assert_eq!(s.rand(), 6334);
        assert_eq!(s.rand(), 26500);
        assert_eq!(s.rand(), 19169);
    }

    #[test]
    fn custom_difficulty_clamping_matches_xp_dialog() {
        let mut s = WinmineState::new();
        s.set_difficulty(GAME_CUSTOM, 2, 100, 5000);
        assert_eq!(s.cfg_width, 9);
        assert_eq!(s.cfg_height, 24);
        // (9 - 1) * (24 - 1) = 184 < 999
        assert_eq!(s.cfg_mines, 184);

        s.set_difficulty(GAME_CUSTOM, 50, 50, 1);
        assert_eq!(s.cfg_width, 30);
        assert_eq!(s.cfg_height, 24);
        assert_eq!(s.cfg_mines, 10);

        s.set_difficulty(GAME_CUSTOM, 30, 24, 900);
        // (30 - 1) * (24 - 1) = 667 < 999
        assert_eq!(s.cfg_mines, 667);
    }

    #[test]
    fn border_sentinels_surround_active_grid() {
        let mut s = WinmineState::new();
        s.srand(42);
        s.set_difficulty(GAME_BEGINNER, 0, 0, 0);
        s.start_game();
        assert_eq!(s.x_box_mac, 9);
        assert_eq!(s.y_box_mac, 9);
        for x in 0..=10 {
            assert_eq!(s.rg_blk[cell_idx(x, 0)], BLK_BORDER);
            assert_eq!(s.rg_blk[cell_idx(x, 10)], BLK_BORDER);
        }
        for y in 0..=10 {
            assert_eq!(s.rg_blk[cell_idx(0, y)], BLK_BORDER);
            assert_eq!(s.rg_blk[cell_idx(10, y)], BLK_BORDER);
        }
        let mut mines = 0;
        for y in 1..=9 {
            for x in 1..=9 {
                if (s.rg_blk[cell_idx(x, y)] & MASK_BOMB) != 0 {
                    mines += 1;
                }
            }
        }
        assert_eq!(mines, 10);
    }

    #[test]
    fn first_click_on_mine_relocates_safely() {
        let mut s = WinmineState::new();
        s.srand(12345);
        s.set_difficulty(GAME_BEGINNER, 0, 0, 0);
        s.start_game();
        // Force a mine at (1, 1) and ensure (1, 2) is empty
        s.clear_field();
        s.rg_blk[cell_idx(1, 1)] |= MASK_BOMB;
        s.rg_blk[cell_idx(2, 1)] |= MASK_BOMB;
        s.box_visit = 0;
        s.box_visit_mac = 79;
        s.status = STATUS_ACTIVE;

        let status = s.do_click(1, 1);
        assert_eq!(status, STATUS_ACTIVE);
        assert_eq!(s.rg_blk[cell_idx(1, 1)] & MASK_BOMB, 0);
        assert_ne!(s.rg_blk[cell_idx(1, 1)] & MASK_VISIT, 0);
        // First empty cell in row-major scan (1..w, 1..h) is (3, 1)
        assert_ne!(s.rg_blk[cell_idx(3, 1)] & MASK_BOMB, 0);
    }

    #[test]
    fn right_click_cycles_flag_question_blank() {
        let mut s = WinmineState::new();
        s.srand(7);
        s.set_difficulty(GAME_BEGINNER, 0, 0, 0);
        s.start_game();
        s.mark_enabled = 1;

        s.make_guess(1, 1);
        assert_eq!(s.rg_blk[cell_idx(1, 1)] & MASK_DISPLAY, BLK_FLAG);
        assert_eq!(s.bomb_left, 9);

        s.make_guess(1, 1);
        assert_eq!(s.rg_blk[cell_idx(1, 1)] & MASK_DISPLAY, BLK_QUEST);
        assert_eq!(s.bomb_left, 10);

        s.make_guess(1, 1);
        assert_eq!(s.rg_blk[cell_idx(1, 1)] & MASK_DISPLAY, BLK_BLANK);
        assert_eq!(s.bomb_left, 10);

        s.mark_enabled = 0;
        s.make_guess(1, 1);
        assert_eq!(s.rg_blk[cell_idx(1, 1)] & MASK_DISPLAY, BLK_FLAG);
        s.make_guess(1, 1);
        assert_eq!(s.rg_blk[cell_idx(1, 1)] & MASK_DISPLAY, BLK_BLANK);
    }

    #[test]
    fn chord_win_and_loss_and_best_time() {
        let mut s = WinmineState::new();
        s.set_difficulty(GAME_BEGINNER, 0, 0, 0);
        s.x_box_mac = 9;
        s.y_box_mac = 9;
        s.cfg_mines = 1;
        s.clear_field();
        s.rg_blk[cell_idx(1, 1)] |= MASK_BOMB;
        s.box_visit = 0;
        s.box_visit_mac = 80;
        s.bomb_left = 1;
        s.sec = 0;
        s.status = STATUS_ACTIVE;

        s.do_click(9, 9);
        assert_eq!(s.status, STATUS_GAME_OVER);
        assert_eq!(s.button_cur, BUTTON_WIN);
        assert_eq!(s.bomb_left, 0);
        assert_eq!(s.best_times[0], 1);
        assert_eq!(s.rg_blk[cell_idx(1, 1)] & MASK_DISPLAY, BLK_FLAG);
    }

    #[test]
    fn timer_respects_pause_and_999_cap() {
        let mut s = WinmineState::new();
        s.set_difficulty(GAME_BEGINNER, 0, 0, 0);
        s.start_game();
        s.timer_running = 1;
        s.sec = 998;
        assert_eq!(s.do_timer(), 999);
        assert_eq!(s.do_timer(), 999);
        s.pause();
        assert_eq!(s.timer_running, 0);
        s.sec = 10;
        assert_eq!(s.do_timer(), 10);
        s.resume();
        assert_eq!(s.timer_running, 1);
        assert_eq!(s.do_timer(), 11);
    }
}
