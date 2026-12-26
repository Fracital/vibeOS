//! SMARTDRV 4.01 (Bambi) disk cache API and LRU state machine.
//! Grounded in `/home/dev/src/dos-6.0/dev/smartdrv/bambiapi.txt`.

pub const MULT_BAMBI: u16 = 0x4A10;
pub const BAMBI_SIGNATURE: u16 = 0xBABE;
pub const BAMBI_VERSION_DOS6: u16 = 0x0401;

pub const BAMBI_GET_STATS: u16 = 0;
pub const BAMBI_COMMIT_ALL: u16 = 1;
pub const BAMBI_REINITIALIZE: u16 = 2;
pub const BAMBI_CACHE_DRIVE: u16 = 3;
pub const BAMBI_GET_INFO: u16 = 4;

pub const CACHE_DRIVE_GET: u8 = 0;
pub const CACHE_DRIVE_READ_ENABLE: u8 = 1;
pub const CACHE_DRIVE_READ_DISABLE: u8 = 2;
pub const CACHE_DRIVE_WRITE_ENABLE: u8 = 3;
pub const CACHE_DRIVE_WRITE_DISABLE: u8 = 4;

const MAX_SLOTS: usize = 64;

#[derive(Clone, Copy, Debug)]
struct CacheSlot {
    valid: bool,
    dirty: bool,
    drive: u8,
    sector: u32,
    stamp: u32,
}

impl CacheSlot {
    const fn empty() -> Self {
        Self {
            valid: false,
            dirty: false,
            drive: 0,
            sector: 0,
            stamp: 0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct SmartDrvState {
    pub block_size: u16,
    pub max_blocks: u16,
    pub hits: u32,
    pub misses: u32,
    pub clock: u32,
    /// Per-drive cache flags: bit 0 = read disabled, bit 1 = write disabled
    pub drive_flags: [u8; 26],
    slots: [CacheSlot; MAX_SLOTS],
}

impl SmartDrvState {
    pub const fn new() -> Self {
        Self {
            block_size: 8192,
            max_blocks: 64,
            hits: 0,
            misses: 0,
            clock: 0,
            drive_flags: [0; 26],
            slots: [CacheSlot::empty(); MAX_SLOTS],
        }
    }

    pub fn init(&mut self, max_blocks: u16, block_size: u16) {
        *self = Self::new();
        self.max_blocks = max_blocks.min(MAX_SLOTS as u16).max(1);
        self.block_size = if block_size == 0 { 8192 } else { block_size };
    }

    pub fn dirty_count(&self) -> u16 {
        let mut n = 0u16;
        for i in 0..(self.max_blocks as usize) {
            if self.slots[i].valid && self.slots[i].dirty {
                n += 1;
            }
        }
        n
    }

    pub fn commit_all(&mut self) -> u16 {
        let mut flushed = 0u16;
        for i in 0..(self.max_blocks as usize) {
            if self.slots[i].valid && self.slots[i].dirty {
                self.slots[i].dirty = false;
                flushed += 1;
            }
        }
        flushed
    }

    pub fn access(&mut self, drive: u8, sector: u32, is_write: bool) -> bool {
        self.clock = self.clock.wrapping_add(1);
        let limit = self.max_blocks as usize;
        for i in 0..limit {
            if self.slots[i].valid && self.slots[i].drive == drive && self.slots[i].sector == sector {
                self.hits = self.hits.wrapping_add(1);
                self.slots[i].stamp = self.clock;
                if is_write {
                    self.slots[i].dirty = true;
                }
                return true;
            }
        }
        self.misses = self.misses.wrapping_add(1);
        // Find invalid slot or LRU slot
        let mut victim = 0usize;
        let mut min_stamp = u32::MAX;
        for i in 0..limit {
            if !self.slots[i].valid {
                victim = i;
                break;
            }
            if self.slots[i].stamp < min_stamp {
                min_stamp = self.slots[i].stamp;
                victim = i;
            }
        }
        self.slots[victim] = CacheSlot {
            valid: true,
            dirty: is_write,
            drive,
            sector,
            stamp: self.clock,
        };
        false
    }

    pub fn cache_drive(&mut self, drive: u8, action: u8) -> u8 {
        if (drive as usize) >= 26 {
            return 0xFF;
        }
        let f = &mut self.drive_flags[drive as usize];
        match action {
            CACHE_DRIVE_READ_ENABLE => *f &= !0x01,
            CACHE_DRIVE_READ_DISABLE => *f |= 0x01,
            CACHE_DRIVE_WRITE_ENABLE => *f &= !0x02,
            CACHE_DRIVE_WRITE_DISABLE => *f |= 0x02,
            _ => {}
        }
        *f
    }
}
