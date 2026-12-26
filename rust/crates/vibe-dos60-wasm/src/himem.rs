//! HIMEM.SYS Extended Memory Specification (XMS 3.00) driver state machine.
//! Grounded in `/home/dev/src/dos-6.0/dev/himem/himem.asm` and
//! `/home/dev/src/dos-6.0/dev/emm386/xmm.inc`.

pub const XMM_MULTIPLEX: u8 = 0x43;
pub const XMM_VERSION_BCD: u16 = 0x0300; // XMS 3.00 (MS-DOS 6.00)
pub const HIMEM_INTERNAL_REV: u16 = 0x030A; // HIMEM.SYS 3.09/3.10 era
pub const GOOD_HIMEM_VERSION: u16 = 0x0208;

// XMM functions (xmm.inc)
pub const XMM_GET_VERSION: u8 = 0x00;
pub const XMM_REQUEST_HMA: u8 = 0x01;
pub const XMM_RELEASE_HMA: u8 = 0x02;
pub const XMM_GLOBAL_ENABLE_A20: u8 = 0x03;
pub const XMM_GLOBAL_DISABLE_A20: u8 = 0x04;
pub const XMM_LOCAL_ENABLE_A20: u8 = 0x05;
pub const XMM_LOCAL_DISABLE_A20: u8 = 0x06;
pub const XMM_QUERY_A20: u8 = 0x07;
pub const XMM_QUERY_FREE_EXTMEM: u8 = 0x08;
pub const XMM_ALLOC_EMB: u8 = 0x09;
pub const XMM_FREE_EMB: u8 = 0x0A;
pub const XMM_MOVE_EMB: u8 = 0x0B;
pub const XMM_LOCK_EMB: u8 = 0x0C;
pub const XMM_UNLOCK_EMB: u8 = 0x0D;
pub const XMM_GET_EMB_INFO: u8 = 0x0E;
pub const XMM_REALLOC_EMB: u8 = 0x0F;
pub const XMM_REQUEST_UMB: u8 = 0x10;
pub const XMM_RELEASE_UMB: u8 = 0x11;

// XMS error codes (xmm.inc)
pub const XMM_ERR_A20: u8 = 0x82;
pub const XMM_ERR_NO_HMA: u8 = 0x90;
pub const XMM_ERR_HMA_IN_USE: u8 = 0x91;
pub const XMM_ERR_MIN_HMA: u8 = 0x92;
pub const XMM_ERR_FREE_HMA: u8 = 0x93;
pub const XMM_ERR_INVALID_HANDLE: u8 = 0xA2;
pub const XMM_ERR_HANDLE_LOCKED: u8 = 0xAB;
pub const XMM_ERR_OUT_OF_HANDLES: u8 = 0xA1;
pub const XMM_ERR_OUT_OF_MEM: u8 = 0xA0;
pub const XMM_ERR_SMALL_UMB: u8 = 0xB0;
pub const XMM_ERR_NO_UMB: u8 = 0xB1;
pub const XMM_ERR_SEG_UMB: u8 = 0xB2;

pub const MAX_EMB_HANDLES: usize = 32;
pub const MAX_UMBS: usize = 8;

#[derive(Clone, Copy, Debug)]
pub struct EmbHandle {
    pub in_use: bool,
    pub size_kb: u32,
    pub lock_count: u8,
    pub base_addr: u32,
}

impl EmbHandle {
    pub const fn empty() -> Self {
        Self {
            in_use: false,
            size_kb: 0,
            lock_count: 0,
            base_addr: 0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct UmbSlot {
    pub in_use: bool,
    pub seg: u16,
    pub paras: u16,
}

impl UmbSlot {
    pub const fn empty() -> Self {
        Self {
            in_use: false,
            seg: 0,
            paras: 0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct HimemState {
    pub hma_available: bool,
    pub hma_in_use: bool,
    pub a20_global_count: u16,
    pub a20_local_count: u16,
    pub total_ext_kb: u32,
    pub free_ext_kb: u32,
    pub next_base_addr: u32,
    pub handles: [EmbHandle; MAX_EMB_HANDLES],
    pub umbs: [UmbSlot; MAX_UMBS],
}

impl HimemState {
    pub const fn new() -> Self {
        Self {
            hma_available: true,
            hma_in_use: false,
            a20_global_count: 0,
            a20_local_count: 0,
            total_ext_kb: 15360, // 15 MiB extended memory above 1 MiB
            free_ext_kb: 15360,
            next_base_addr: 0x0011_0000, // immediately after 64 KiB HMA
            handles: [EmbHandle::empty(); MAX_EMB_HANDLES],
            umbs: [UmbSlot::empty(); MAX_UMBS],
        }
    }

    pub fn init(&mut self, ext_kb: u32) {
        *self = Self::new();
        self.total_ext_kb = ext_kb;
        self.free_ext_kb = ext_kb;
        // One default free UMB region at 0xD000..0xE000 (4096 paras = 64 KiB)
        self.umbs[0] = UmbSlot {
            in_use: false,
            seg: 0xD000,
            paras: 0x1000,
        };
    }

    pub fn a20_enabled(&self) -> bool {
        self.a20_global_count > 0 || self.a20_local_count > 0
    }

    pub fn free_handle_count(&self) -> u8 {
        let mut n = 0u8;
        for h in &self.handles {
            if !h.in_use {
                n = n.saturating_add(1);
            }
        }
        n
    }

    /// Calls an XMS function (`ah` = function, `dx` = arg).
    /// Returns `(ax, bx, dx)`. `bl` carries the XMS error code on failure.
    pub fn call(&mut self, func: u8, dx: u16) -> (u16, u16, u16) {
        match func {
            XMM_GET_VERSION => (XMM_VERSION_BCD, HIMEM_INTERNAL_REV, 1),
            XMM_REQUEST_HMA => {
                if !self.hma_available {
                    (0, XMM_ERR_NO_HMA as u16, dx)
                } else if self.hma_in_use {
                    (0, XMM_ERR_HMA_IN_USE as u16, dx)
                } else if dx == 0 {
                    (0, XMM_ERR_MIN_HMA as u16, dx)
                } else {
                    self.hma_in_use = true;
                    (1, 0, dx)
                }
            }
            XMM_RELEASE_HMA => {
                if !self.hma_in_use {
                    (0, XMM_ERR_FREE_HMA as u16, dx)
                } else {
                    self.hma_in_use = false;
                    (1, 0, dx)
                }
            }
            XMM_GLOBAL_ENABLE_A20 => {
                self.a20_global_count = self.a20_global_count.saturating_add(1);
                (1, 0, dx)
            }
            XMM_GLOBAL_DISABLE_A20 => {
                self.a20_global_count = self.a20_global_count.saturating_sub(1);
                (1, 0, dx)
            }
            XMM_LOCAL_ENABLE_A20 => {
                self.a20_local_count = self.a20_local_count.saturating_add(1);
                (1, 0, dx)
            }
            XMM_LOCAL_DISABLE_A20 => {
                self.a20_local_count = self.a20_local_count.saturating_sub(1);
                (1, 0, dx)
            }
            XMM_QUERY_A20 => (if self.a20_enabled() { 1 } else { 0 }, 0, dx),
            XMM_QUERY_FREE_EXTMEM => {
                let avail = self.free_ext_kb.min(0xFFFF) as u16;
                (avail, 0, avail)
            }
            XMM_ALLOC_EMB => {
                let kb = dx as u32;
                if kb > self.free_ext_kb {
                    return (0, XMM_ERR_OUT_OF_MEM as u16, 0);
                }
                for i in 0..MAX_EMB_HANDLES {
                    if !self.handles[i].in_use {
                        let base = self.next_base_addr;
                        self.next_base_addr = self.next_base_addr.wrapping_add(kb * 1024);
                        self.free_ext_kb -= kb;
                        self.handles[i] = EmbHandle {
                            in_use: true,
                            size_kb: kb,
                            lock_count: 0,
                            base_addr: base,
                        };
                        return (1, 0, (i + 1) as u16);
                    }
                }
                (0, XMM_ERR_OUT_OF_HANDLES as u16, 0)
            }
            XMM_FREE_EMB => {
                let idx = match dx.checked_sub(1) {
                    Some(i) if (i as usize) < MAX_EMB_HANDLES => i as usize,
                    _ => return (0, XMM_ERR_INVALID_HANDLE as u16, dx),
                };
                let h = self.handles[idx];
                if !h.in_use {
                    return (0, XMM_ERR_INVALID_HANDLE as u16, dx);
                }
                if h.lock_count > 0 {
                    return (0, XMM_ERR_HANDLE_LOCKED as u16, dx);
                }
                self.free_ext_kb = self.free_ext_kb.saturating_add(h.size_kb);
                self.handles[idx] = EmbHandle::empty();
                (1, 0, dx)
            }
            XMM_LOCK_EMB => {
                let idx = match dx.checked_sub(1) {
                    Some(i) if (i as usize) < MAX_EMB_HANDLES => i as usize,
                    _ => return (0, XMM_ERR_INVALID_HANDLE as u16, dx),
                };
                if !self.handles[idx].in_use {
                    return (0, XMM_ERR_INVALID_HANDLE as u16, dx);
                }
                self.handles[idx].lock_count = self.handles[idx].lock_count.saturating_add(1);
                let addr = self.handles[idx].base_addr;
                (1, (addr & 0xFFFF) as u16, (addr >> 16) as u16)
            }
            XMM_UNLOCK_EMB => {
                let idx = match dx.checked_sub(1) {
                    Some(i) if (i as usize) < MAX_EMB_HANDLES => i as usize,
                    _ => return (0, XMM_ERR_INVALID_HANDLE as u16, dx),
                };
                if !self.handles[idx].in_use {
                    return (0, XMM_ERR_INVALID_HANDLE as u16, dx);
                }
                self.handles[idx].lock_count = self.handles[idx].lock_count.saturating_sub(1);
                (1, 0, dx)
            }
            XMM_GET_EMB_INFO => {
                let idx = match dx.checked_sub(1) {
                    Some(i) if (i as usize) < MAX_EMB_HANDLES => i as usize,
                    _ => return (0, XMM_ERR_INVALID_HANDLE as u16, dx),
                };
                let h = self.handles[idx];
                if !h.in_use {
                    return (0, XMM_ERR_INVALID_HANDLE as u16, dx);
                }
                let bh = h.lock_count;
                let bl = self.free_handle_count();
                (1, ((bh as u16) << 8) | (bl as u16), h.size_kb.min(0xFFFF) as u16)
            }
            XMM_REQUEST_UMB => {
                let req = dx;
                let mut largest = 0u16;
                for i in 0..MAX_UMBS {
                    if !self.umbs[i].in_use && self.umbs[i].paras > 0 {
                        if self.umbs[i].paras > largest {
                            largest = self.umbs[i].paras;
                        }
                        if self.umbs[i].paras >= req {
                            self.umbs[i].in_use = true;
                            return (1, self.umbs[i].seg, self.umbs[i].paras);
                        }
                    }
                }
                let err = if largest == 0 {
                    XMM_ERR_NO_UMB
                } else {
                    XMM_ERR_SMALL_UMB
                };
                (0, err as u16, largest)
            }
            XMM_RELEASE_UMB => {
                for i in 0..MAX_UMBS {
                    if self.umbs[i].in_use && self.umbs[i].seg == dx {
                        self.umbs[i].in_use = false;
                        return (1, 0, dx);
                    }
                }
                (0, XMM_ERR_SEG_UMB as u16, dx)
            }
            _ => (0, 0x80, dx),
        }
    }
}
