//! MS-DOS 3.30 kernel: version, error codes, MCB arena allocator, PSP builder,
//! and core INT 21h service dispatch.
//! Grounded in `/home/dev/src/dos-3.30/SOURCE/SRC/INC/VERSIONA.INC`,
//! `DOS/ERROR.INC`, `DOS/ARENA.INC`, and `DOS/PDB.INC`.

pub const DOS_MAJOR_VERSION: u8 = 3;
pub const DOS_MINOR_VERSION: u8 = 30;
/// AX returned by INT 21h AH=30h: (minor << 8) | major.
pub const DOS_EXPECTED_VERSION: u16 = ((DOS_MINOR_VERSION as u16) << 8) | (DOS_MAJOR_VERSION as u16);

// DOS/ERROR.INC error codes
pub const ERROR_INVALID_FUNCTION: u16 = 1;
pub const ERROR_FILE_NOT_FOUND: u16 = 2;
pub const ERROR_PATH_NOT_FOUND: u16 = 3;
pub const ERROR_TOO_MANY_OPEN_FILES: u16 = 4;
pub const ERROR_ACCESS_DENIED: u16 = 5;
pub const ERROR_INVALID_HANDLE: u16 = 6;
pub const ERROR_ARENA_TRASHED: u16 = 7;
pub const ERROR_NOT_ENOUGH_MEMORY: u16 = 8;
pub const ERROR_INVALID_BLOCK: u16 = 9;
pub const ERROR_BAD_ENVIRONMENT: u16 = 10;
pub const ERROR_BAD_FORMAT: u16 = 11;
pub const ERROR_INVALID_ACCESS: u16 = 12;
pub const ERROR_INVALID_DATA: u16 = 13;
pub const ERROR_INVALID_DRIVE: u16 = 15;
pub const ERROR_CURRENT_DIRECTORY: u16 = 16;
pub const ERROR_NOT_SAME_DEVICE: u16 = 17;
pub const ERROR_NO_MORE_FILES: u16 = 18;
pub const ERROR_WRITE_PROTECT: u16 = 19;
pub const ERROR_BAD_UNIT: u16 = 20;
pub const ERROR_NOT_READY: u16 = 21;
pub const ERROR_BAD_COMMAND: u16 = 22;
pub const ERROR_CRC: u16 = 23;
pub const ERROR_BAD_LENGTH: u16 = 24;
pub const ERROR_SEEK: u16 = 25;
pub const ERROR_NOT_DOS_DISK: u16 = 26;
pub const ERROR_SECTOR_NOT_FOUND: u16 = 27;
pub const ERROR_SHARING_VIOLATION: u16 = 32;

// DOS/ARENA.INC
pub const ARENA_SIG_NORMAL: u8 = b'M'; // 0x4D
pub const ARENA_SIG_END: u8 = b'Z'; // 0x5A
pub const ARENA_OWNER_FREE: u16 = 0;

pub const ALLOC_FIRST_FIT: u8 = 0;
pub const ALLOC_BEST_FIT: u8 = 1;
pub const ALLOC_LAST_FIT: u8 = 2;

pub const MAX_ARENA_BLOCKS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ArenaBlock {
    pub signature: u8,
    pub owner: u16,
    pub start_para: u16,
    pub size_para: u16,
}

impl ArenaBlock {
    pub const fn empty() -> Self {
        Self {
            signature: 0,
            owner: 0,
            start_para: 0,
            size_para: 0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ArenaAllocator {
    pub blocks: [ArenaBlock; MAX_ARENA_BLOCKS],
    pub count: usize,
    pub strategy: u8,
    pub current_pid: u16,
}

impl ArenaAllocator {
    pub const fn new() -> Self {
        Self {
            blocks: [ArenaBlock::empty(); MAX_ARENA_BLOCKS],
            count: 0,
            strategy: ALLOC_FIRST_FIT,
            current_pid: 0x0060,
        }
    }

    /// Initializes conventional memory arena with one free block starting at `base_para`.
    pub fn init(&mut self, base_para: u16, total_paras: u16) {
        self.blocks = [ArenaBlock::empty(); MAX_ARENA_BLOCKS];
        if total_paras <= 1 {
            self.count = 0;
            return;
        }
        self.blocks[0] = ArenaBlock {
            signature: ARENA_SIG_END,
            owner: ARENA_OWNER_FREE,
            start_para: base_para,
            size_para: total_paras - 1,
        };
        self.count = 1;
        self.strategy = ALLOC_FIRST_FIT;
    }

    fn update_signatures(&mut self) {
        for i in 0..self.count {
            self.blocks[i].signature = if i + 1 == self.count {
                ARENA_SIG_END
            } else {
                ARENA_SIG_NORMAL
            };
        }
    }

    fn coalesce(&mut self) {
        let mut i = 0;
        while i + 1 < self.count {
            if self.blocks[i].owner == ARENA_OWNER_FREE
                && self.blocks[i + 1].owner == ARENA_OWNER_FREE
            {
                self.blocks[i].size_para = self.blocks[i]
                    .size_para
                    .saturating_add(1)
                    .saturating_add(self.blocks[i + 1].size_para);
                for j in (i + 1)..(self.count - 1) {
                    self.blocks[j] = self.blocks[j + 1];
                }
                self.count -= 1;
            } else {
                i += 1;
            }
        }
        self.update_signatures();
    }

    pub fn largest_free(&self) -> u16 {
        let mut max_p = 0u16;
        for i in 0..self.count {
            if self.blocks[i].owner == ARENA_OWNER_FREE && self.blocks[i].size_para > max_p {
                max_p = self.blocks[i].size_para;
            }
        }
        max_p
    }

    /// INT 21h AH=48h: allocates `paras` paragraphs, returning data segment (`mcb + 1`)
    /// or `Err((ERROR_NOT_ENOUGH_MEMORY, largest_free))`.
    pub fn alloc(&mut self, paras: u16) -> Result<u16, (u16, u16)> {
        let mut chosen: Option<usize> = None;
        for i in 0..self.count {
            let b = self.blocks[i];
            if b.owner != ARENA_OWNER_FREE || b.size_para < paras {
                continue;
            }
            match self.strategy {
                ALLOC_FIRST_FIT => {
                    chosen = Some(i);
                    break;
                }
                ALLOC_BEST_FIT => {
                    if let Some(prev) = chosen {
                        if b.size_para < self.blocks[prev].size_para {
                            chosen = Some(i);
                        }
                    } else {
                        chosen = Some(i);
                    }
                }
                ALLOC_LAST_FIT => {
                    chosen = Some(i);
                }
                _ => {
                    chosen = Some(i);
                    break;
                }
            }
        }
        let idx = match chosen {
            Some(i) => i,
            None => return Err((ERROR_NOT_ENOUGH_MEMORY, self.largest_free())),
        };
        let blk = self.blocks[idx];
        let remain = blk.size_para - paras;
        if remain >= 2 && self.count < MAX_ARENA_BLOCKS {
            if self.strategy == ALLOC_LAST_FIT {
                let first_size = remain - 1;
                for j in (idx + 1..=self.count).rev() {
                    self.blocks[j] = self.blocks[j - 1];
                }
                self.count += 1;
                self.blocks[idx] = ArenaBlock {
                    signature: ARENA_SIG_NORMAL,
                    owner: ARENA_OWNER_FREE,
                    start_para: blk.start_para,
                    size_para: first_size,
                };
                let new_start = blk.start_para + first_size + 1;
                self.blocks[idx + 1] = ArenaBlock {
                    signature: ARENA_SIG_NORMAL,
                    owner: self.current_pid,
                    start_para: new_start,
                    size_para: paras,
                };
                self.update_signatures();
                return Ok(new_start + 1);
            } else {
                let tail_start = blk.start_para + paras + 1;
                for j in (idx + 1..=self.count).rev() {
                    self.blocks[j] = self.blocks[j - 1];
                }
                self.count += 1;
                self.blocks[idx].owner = self.current_pid;
                self.blocks[idx].size_para = paras;
                self.blocks[idx + 1] = ArenaBlock {
                    signature: ARENA_SIG_NORMAL,
                    owner: ARENA_OWNER_FREE,
                    start_para: tail_start,
                    size_para: remain - 1,
                };
                self.update_signatures();
                return Ok(blk.start_para + 1);
            }
        }
        self.blocks[idx].owner = self.current_pid;
        self.update_signatures();
        Ok(blk.start_para + 1)
    }

    /// INT 21h AH=49h: frees a block given its data segment (`mcb + 1`).
    pub fn free(&mut self, data_seg: u16) -> Result<(), u16> {
        let mcb_seg = data_seg.wrapping_sub(1);
        for i in 0..self.count {
            if self.blocks[i].start_para == mcb_seg && self.blocks[i].owner != ARENA_OWNER_FREE {
                self.blocks[i].owner = ARENA_OWNER_FREE;
                self.coalesce();
                return Ok(());
            }
        }
        Err(ERROR_INVALID_BLOCK)
    }
}

/// Builds a 256-byte MS-DOS 3.30 PSP/PDB (`DOS/PDB.INC`).
pub fn build_psp(out: &mut [u8], top_seg: u16, parent_pid: u16, env_seg: u16) -> bool {
    if out.len() < 256 {
        return false;
    }
    for b in &mut out[..256] {
        *b = 0;
    }
    // Offset 0x00: INT 20h terminate
    out[0] = 0xCD;
    out[1] = 0x20;
    // Offset 0x02: top of memory segment
    let top = top_seg.to_le_bytes();
    out[2] = top[0];
    out[3] = top[1];
    // Offset 0x16: parent PID
    let pp = parent_pid.to_le_bytes();
    out[0x16] = pp[0];
    out[0x17] = pp[1];
    // Offset 0x18..0x2C: JFN table (20 handles, 0xFF = closed; 0..4 open to std devices)
    for i in 0..20 {
        out[0x18 + i] = if i < 5 { i as u8 } else { 0xFF };
    }
    // Offset 0x2C: environment segment
    let env = env_seg.to_le_bytes();
    out[0x2C] = env[0];
    out[0x2D] = env[1];
    // Offset 0x32: JFN length = 20
    out[0x32] = 20;
    out[0x33] = 0;
    // Offset 0x50: portable INT 21h; RETF
    out[0x50] = 0xCD;
    out[0x51] = 0x21;
    out[0x52] = 0xCB;
    true
}

#[derive(Clone, Copy, Debug)]
pub struct Dos330State {
    pub current_drive: u8,
    pub logical_drives: u8,
    pub ctrl_break: u8,
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub day_of_week: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
    pub hundredths: u8,
    pub last_error: u16,
    pub arena: ArenaAllocator,
}

impl Dos330State {
    pub const fn new() -> Self {
        Self {
            current_drive: 2, // C:
            logical_drives: 26,
            ctrl_break: 0,
            year: 1987,
            month: 7,
            day: 24,
            day_of_week: 5,
            hour: 12,
            minute: 0,
            second: 0,
            hundredths: 0,
            last_error: 0,
            arena: ArenaAllocator::new(),
        }
    }

    pub fn init(&mut self) {
        *self = Self::new();
        // Conventional memory: 0x0800..0xA000 (608 KiB free)
        self.arena.init(0x0800, 0x9800);
    }

    /// Dispatches a subset of MS-DOS 3.30 INT 21h calls.
    /// Returns `(ax, bx, cx, dx, carry_flag)`.
    pub fn int21(&mut self, ax: u16, bx: u16, _cx: u16, dx: u16) -> (u16, u16, u16, u16, bool) {
        let ah = (ax >> 8) as u8;
        let al = (ax & 0xFF) as u8;
        match ah {
            0x0E => {
                // Select Default Drive
                if (dx as u8) < self.logical_drives {
                    self.current_drive = dx as u8;
                }
                (
                    (ax & 0xFF00) | (self.logical_drives as u16),
                    bx,
                    _cx,
                    dx,
                    false,
                )
            }
            0x19 => {
                // Get Current Default Drive
                ((ax & 0xFF00) | (self.current_drive as u16), bx, _cx, dx, false)
            }
            0x2A => {
                // Get System Date
                (
                    (ax & 0xFF00) | (self.day_of_week as u16),
                    bx,
                    self.year,
                    ((self.month as u16) << 8) | (self.day as u16),
                    false,
                )
            }
            0x2C => {
                // Get System Time
                (
                    ax,
                    bx,
                    ((self.hour as u16) << 8) | (self.minute as u16),
                    ((self.second as u16) << 8) | (self.hundredths as u16),
                    false,
                )
            }
            0x30 => {
                // Get DOS Version: AX = 0x1E03 (3.30), BH = 0x00 (IBM/OEM)
                (DOS_EXPECTED_VERSION, 0x0000, 0x0000, 0x0000, false)
            }
            0x33 => {
                if al == 0x00 {
                    (ax, bx, _cx, (dx & 0xFF00) | (self.ctrl_break as u16), false)
                } else if al == 0x01 {
                    self.ctrl_break = (dx & 1) as u8;
                    (ax, bx, _cx, dx, false)
                } else {
                    self.last_error = ERROR_INVALID_FUNCTION;
                    (ERROR_INVALID_FUNCTION, bx, _cx, dx, true)
                }
            }
            0x48 => match self.arena.alloc(bx) {
                Ok(seg) => (seg, bx, _cx, dx, false),
                Err((err, max_p)) => {
                    self.last_error = err;
                    (err, max_p, _cx, dx, true)
                }
            },
            0x49 => match self.arena.free(bx) {
                Ok(()) => (0, bx, _cx, dx, false),
                Err(err) => {
                    self.last_error = err;
                    (err, bx, _cx, dx, true)
                }
            },
            0x58 => {
                if al == 0x00 {
                    (self.arena.strategy as u16, bx, _cx, dx, false)
                } else if al == 0x01 {
                    let s = (bx & 0xFF) as u8;
                    if s <= 2 {
                        self.arena.strategy = s;
                        (ax, bx, _cx, dx, false)
                    } else {
                        self.last_error = ERROR_INVALID_FUNCTION;
                        (ERROR_INVALID_FUNCTION, bx, _cx, dx, true)
                    }
                } else {
                    self.last_error = ERROR_INVALID_FUNCTION;
                    (ERROR_INVALID_FUNCTION, bx, _cx, dx, true)
                }
            }
            0x59 => (self.last_error, 0, 0, 0, false),
            _ => {
                self.last_error = ERROR_INVALID_FUNCTION;
                (ERROR_INVALID_FUNCTION, bx, _cx, dx, true)
            }
        }
    }
}
