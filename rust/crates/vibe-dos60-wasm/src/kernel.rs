//! MS-DOS 6.00 kernel: version flags, upgraded 16-bit FAT-size DPB, CDS,
//! UMB-aware MCB arena allocator, and INT 21h service dispatch.
//! Grounded in `/home/dev/src/dos-6.0/h/{versionc.h,dpb.h,cds.h}` and
//! `/home/dev/src/dos-6.0/inc/{dpb.inc,arena.inc}`.

pub const DOS_MAJOR_VERSION: u8 = 6;
pub const DOS_MINOR_VERSION: u8 = 0;
/// AX returned by INT 21h AH=30h: (minor << 8) | major = 0x0006.
pub const DOS_EXPECTED_VERSION: u16 = ((DOS_MINOR_VERSION as u16) << 8) | (DOS_MAJOR_VERSION as u16);

// h/versionc.h
pub const DOS_LOC_HMA: u8 = 0x10;
pub const DOS_LOC_ROM: u8 = 0x08;

// h/cds.h
pub const CDS_DIR_LEN: usize = 67;
pub const CDS_NET: u16 = 0x8000;
pub const CDS_IN_USE: u16 = 0x4000;
pub const CDS_SPLICE: u16 = 0x2000;
pub const CDS_LOCAL: u16 = 0x1000;

// inc/arena.inc
pub const ARENA_SIG_NORMAL: u8 = b'M';
pub const ARENA_SIG_END: u8 = b'Z';
pub const ARENA_OWNER_FREE: u16 = 0;

pub const ERROR_INVALID_FUNCTION: u16 = 1;
pub const ERROR_NOT_ENOUGH_MEMORY: u16 = 8;
pub const ERROR_INVALID_BLOCK: u16 = 9;

// INT 21h AH=58h allocation strategy flags (DOS 5/6)
pub const STRAT_FIRST_FIT: u8 = 0x00;
pub const STRAT_BEST_FIT: u8 = 0x01;
pub const STRAT_LAST_FIT: u8 = 0x02;
pub const STRAT_HIGH_ONLY: u8 = 0x40;
pub const STRAT_HIGH_THEN_LOW: u8 = 0x80;

pub const MAX_ARENA_BLOCKS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Dpb6 {
    pub drive: u8,
    pub unit: u8,
    pub sector_size: u16,
    pub cluster_mask: u8,
    pub cluster_shift: u8,
    pub first_fat: u16,
    pub fat_count: u8,
    pub root_entries: u16,
    pub first_sector: u16,
    pub max_cluster: u16,
    /// Upgraded to 16-bit in MS-DOS 4+/6.00 (was 8-bit in DOS 3.30).
    pub fat_size: u16,
    pub dir_sector: u16,
    pub media: u8,
    pub first_access: u8,
    pub next_free: u16,
    pub free_cnt: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CdsEntry {
    pub path: [u8; CDS_DIR_LEN],
    pub flags: u16,
    pub dp_index: u8,
    pub backslash_off: u16,
}

impl CdsEntry {
    pub const fn empty() -> Self {
        Self {
            path: [0; CDS_DIR_LEN],
            flags: 0,
            dp_index: 0,
            backslash_off: 2,
        }
    }

    pub fn set_local_drive(&mut self, drive_letter: u8) {
        self.path = [0; CDS_DIR_LEN];
        self.path[0] = drive_letter.to_ascii_uppercase();
        self.path[1] = b':';
        self.path[2] = b'\\';
        self.flags = CDS_IN_USE | CDS_LOCAL;
        self.backslash_off = 2;
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ArenaBlock {
    pub signature: u8,
    pub owner: u16,
    pub start_para: u16,
    pub size_para: u16,
    pub is_umb: bool,
}

impl ArenaBlock {
    pub const fn empty() -> Self {
        Self {
            signature: 0,
            owner: 0,
            start_para: 0,
            size_para: 0,
            is_umb: false,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Dos60State {
    pub current_drive: u8,
    pub logical_drives: u8,
    pub version_flags: u8,
    pub version_revision: u8,
    pub umb_link: u8,
    pub alloc_strategy: u8,
    pub current_pid: u16,
    pub last_error: u16,
    pub blocks: [ArenaBlock; MAX_ARENA_BLOCKS],
    pub block_count: usize,
    pub cds: [CdsEntry; 26],
}

impl Dos60State {
    pub const fn new() -> Self {
        Self {
            current_drive: 2,
            logical_drives: 26,
            version_flags: DOS_LOC_HMA,
            version_revision: 0,
            umb_link: 0,
            alloc_strategy: STRAT_FIRST_FIT,
            current_pid: 0x0080,
            last_error: 0,
            blocks: [ArenaBlock::empty(); MAX_ARENA_BLOCKS],
            block_count: 0,
            cds: [CdsEntry::empty(); 26],
        }
    }

    pub fn init(&mut self) {
        *self = Self::new();
        // Conventional memory block: 0x0700..0xA000 (612 KiB)
        self.blocks[0] = ArenaBlock {
            signature: ARENA_SIG_NORMAL,
            owner: ARENA_OWNER_FREE,
            start_para: 0x0700,
            size_para: 0x98FF,
            is_umb: false,
        };
        // Upper memory block (UMB): 0xC800..0xE000 (96 KiB)
        self.blocks[1] = ArenaBlock {
            signature: ARENA_SIG_END,
            owner: ARENA_OWNER_FREE,
            start_para: 0xC800,
            size_para: 0x17FF,
            is_umb: true,
        };
        self.block_count = 2;
        for i in 0..3 {
            self.cds[i].set_local_drive(b'A' + i as u8);
            self.cds[i].dp_index = i as u8;
        }
    }

    pub fn largest_free(&self, include_umb: bool) -> u16 {
        let mut best = 0u16;
        for i in 0..self.block_count {
            let b = self.blocks[i];
            if b.owner == ARENA_OWNER_FREE && (!b.is_umb || include_umb) && b.size_para > best {
                best = b.size_para;
            }
        }
        best
    }

    fn pick_block(&self, paras: u16, high_only: bool, allow_umb: bool, fit_mode: u8) -> Option<usize> {
        let mut chosen: Option<usize> = None;
        for i in 0..self.block_count {
            let b = self.blocks[i];
            if b.owner != ARENA_OWNER_FREE || b.size_para < paras {
                continue;
            }
            if high_only && !b.is_umb {
                continue;
            }
            if !allow_umb && b.is_umb {
                continue;
            }
            match fit_mode {
                STRAT_FIRST_FIT => return Some(i),
                STRAT_BEST_FIT => {
                    if let Some(prev) = chosen {
                        if b.size_para < self.blocks[prev].size_para {
                            chosen = Some(i);
                        }
                    } else {
                        chosen = Some(i);
                    }
                }
                STRAT_LAST_FIT => chosen = Some(i),
                _ => return Some(i),
            }
        }
        chosen
    }

    pub fn alloc(&mut self, paras: u16) -> Result<u16, (u16, u16)> {
        let fit_mode = self.alloc_strategy & 0x03;
        let high_pref = self.alloc_strategy & 0xC0;
        let allow_umb = self.umb_link != 0;

        let idx = if high_pref == STRAT_HIGH_ONLY {
            if !allow_umb {
                None
            } else {
                self.pick_block(paras, true, true, fit_mode)
            }
        } else if high_pref == STRAT_HIGH_THEN_LOW && allow_umb {
            self.pick_block(paras, true, true, fit_mode)
                .or_else(|| self.pick_block(paras, false, false, fit_mode))
        } else {
            self.pick_block(paras, false, allow_umb, fit_mode)
        };

        let i = match idx {
            Some(v) => v,
            None => return Err((ERROR_NOT_ENOUGH_MEMORY, self.largest_free(allow_umb))),
        };

        let blk = self.blocks[i];
        let remain = blk.size_para - paras;
        if remain >= 2 && self.block_count < MAX_ARENA_BLOCKS {
            let tail_start = blk.start_para + paras + 1;
            for j in (i + 1..=self.block_count).rev() {
                self.blocks[j] = self.blocks[j - 1];
            }
            self.block_count += 1;
            self.blocks[i].owner = self.current_pid;
            self.blocks[i].size_para = paras;
            self.blocks[i + 1] = ArenaBlock {
                signature: ARENA_SIG_NORMAL,
                owner: ARENA_OWNER_FREE,
                start_para: tail_start,
                size_para: remain - 1,
                is_umb: blk.is_umb,
            };
            self.update_sigs();
            return Ok(blk.start_para + 1);
        }
        self.blocks[i].owner = self.current_pid;
        Ok(blk.start_para + 1)
    }

    pub fn free(&mut self, data_seg: u16) -> Result<(), u16> {
        let mcb = data_seg.wrapping_sub(1);
        for i in 0..self.block_count {
            if self.blocks[i].start_para == mcb && self.blocks[i].owner != ARENA_OWNER_FREE {
                self.blocks[i].owner = ARENA_OWNER_FREE;
                self.coalesce();
                return Ok(());
            }
        }
        Err(ERROR_INVALID_BLOCK)
    }

    fn coalesce(&mut self) {
        let mut i = 0;
        while i + 1 < self.block_count {
            if self.blocks[i].owner == ARENA_OWNER_FREE
                && self.blocks[i + 1].owner == ARENA_OWNER_FREE
                && self.blocks[i].is_umb == self.blocks[i + 1].is_umb
            {
                self.blocks[i].size_para = self.blocks[i]
                    .size_para
                    .saturating_add(1)
                    .saturating_add(self.blocks[i + 1].size_para);
                for j in (i + 1)..(self.block_count - 1) {
                    self.blocks[j] = self.blocks[j + 1];
                }
                self.block_count -= 1;
            } else {
                i += 1;
            }
        }
        self.update_sigs();
    }

    fn update_sigs(&mut self) {
        for i in 0..self.block_count {
            self.blocks[i].signature = if i + 1 == self.block_count {
                ARENA_SIG_END
            } else {
                ARENA_SIG_NORMAL
            };
        }
    }

    pub fn int21(&mut self, ax: u16, bx: u16, cx: u16, dx: u16) -> (u16, u16, u16, u16, bool) {
        let ah = (ax >> 8) as u8;
        let al = (ax & 0xFF) as u8;
        match ah {
            0x0E => {
                if (dx as u8) < self.logical_drives {
                    self.current_drive = dx as u8;
                }
                ((ax & 0xFF00) | (self.logical_drives as u16), bx, cx, dx, false)
            }
            0x19 => ((ax & 0xFF00) | (self.current_drive as u16), bx, cx, dx, false),
            0x30 => (DOS_EXPECTED_VERSION, 0x0000, 0x0000, 0x0000, false),
            0x33 => {
                if al == 0x06 {
                    // Get True DOS Version (DOS 5+): BX = major | (minor << 8), DL = rev, DH = flags
                    (
                        ax,
                        DOS_EXPECTED_VERSION,
                        cx,
                        ((self.version_flags as u16) << 8) | (self.version_revision as u16),
                        false,
                    )
                } else {
                    self.last_error = ERROR_INVALID_FUNCTION;
                    (ERROR_INVALID_FUNCTION, bx, cx, dx, true)
                }
            }
            0x48 => match self.alloc(bx) {
                Ok(seg) => (seg, bx, cx, dx, false),
                Err((err, max_p)) => {
                    self.last_error = err;
                    (err, max_p, cx, dx, true)
                }
            },
            0x49 => match self.free(bx) {
                Ok(()) => (0, bx, cx, dx, false),
                Err(err) => {
                    self.last_error = err;
                    (err, bx, cx, dx, true)
                }
            },
            0x58 => match al {
                0x00 => (self.alloc_strategy as u16, bx, cx, dx, false),
                0x01 => {
                    self.alloc_strategy = (bx & 0xFF) as u8;
                    (ax, bx, cx, dx, false)
                }
                0x02 => (self.umb_link as u16, bx, cx, dx, false),
                0x03 => {
                    self.umb_link = if bx != 0 { 1 } else { 0 };
                    (ax, bx, cx, dx, false)
                }
                _ => {
                    self.last_error = ERROR_INVALID_FUNCTION;
                    (ERROR_INVALID_FUNCTION, bx, cx, dx, true)
                }
            },
            _ => {
                self.last_error = ERROR_INVALID_FUNCTION;
                (ERROR_INVALID_FUNCTION, bx, cx, dx, true)
            }
        }
    }
}
