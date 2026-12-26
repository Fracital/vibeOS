//! EMM386.EXE LIM EMS 4.0 expanded memory manager state machine (INT 67h).
//! Grounded in `/home/dev/src/dos-6.0/dev/emm386/emmfunct.inc`.

pub const MAX_HANDLES: usize = 255;
pub const TOTAL_EMS_WINDOWS: usize = 48;
pub const TOTAL_PF_WINDOWS: usize = 4;
pub const EMS_PAGE_SIZE: u32 = 16384; // 16 KiB
pub const PAGE_FRAME_SEG: u16 = 0xE000;
pub const EMS_VERSION_BCD: u8 = 0x40; // LIM EMS 4.0

// INT 67h AH error codes
pub const EMS_OK: u8 = 0x00;
pub const EMS_INVALID_HANDLE: u8 = 0x83;
pub const EMS_FUNC_UNDEFINED: u8 = 0x84;
pub const EMS_NO_HANDLES: u8 = 0x85;
pub const EMS_INSUFFICIENT_PAGES: u8 = 0x88;
pub const EMS_ZERO_PAGES: u8 = 0x89;
pub const EMS_LOGICAL_OUT_OF_RANGE: u8 = 0x8A;
pub const EMS_PHYSICAL_OUT_OF_RANGE: u8 = 0x8B;

#[derive(Clone, Copy, Debug)]
pub struct EmsHandle {
    pub in_use: bool,
    pub pages: u16,
    pub name: [u8; 8],
}

impl EmsHandle {
    pub const fn empty() -> Self {
        Self {
            in_use: false,
            pages: 0,
            name: [0; 8],
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Emm386State {
    pub total_pages: u16,
    pub free_pages: u16,
    pub frame_seg: u16,
    pub handles: [EmsHandle; 32], // active handle table (LIM spec allows up to 255)
    pub mapped: [(u16, u16); TOTAL_PF_WINDOWS], // (handle, logical_page), 0xFFFF = unmapped
    pub saved_map: [(u16, u16); TOTAL_PF_WINDOWS],
}

impl Emm386State {
    pub const fn new() -> Self {
        Self {
            total_pages: 256, // 4 MiB EMS pool
            free_pages: 256,
            frame_seg: PAGE_FRAME_SEG,
            handles: [EmsHandle::empty(); 32],
            mapped: [(0xFFFF, 0xFFFF); TOTAL_PF_WINDOWS],
            saved_map: [(0xFFFF, 0xFFFF); TOTAL_PF_WINDOWS],
        }
    }

    pub fn init(&mut self, total_pages: u16) {
        *self = Self::new();
        self.total_pages = total_pages;
        self.free_pages = total_pages;
        // Handle 0 is the OS handle
        self.handles[0].in_use = true;
    }

    pub fn open_handle_count(&self) -> u16 {
        let mut count = 0u16;
        for h in &self.handles {
            if h.in_use {
                count += 1;
            }
        }
        count
    }

    /// Dispatches an INT 67h LIM EMS 4.0 call. Returns `(ax, bx, dx)`.
    pub fn int67(&mut self, ax: u16, bx: u16, dx: u16) -> (u16, u16, u16) {
        let ah = (ax >> 8) as u8;
        let al = (ax & 0xFF) as u8;
        match ah {
            0x40 => ((EMS_OK as u16) << 8, bx, dx), // Get status
            0x41 => ((EMS_OK as u16) << 8, self.frame_seg, dx), // Get page frame segment
            0x42 => ((EMS_OK as u16) << 8, self.free_pages, self.total_pages), // Get page counts
            0x43 => {
                // Allocate handle and pages (BX = count)
                if bx == 0 {
                    return ((EMS_ZERO_PAGES as u16) << 8, bx, 0);
                }
                if bx > self.free_pages {
                    return ((EMS_INSUFFICIENT_PAGES as u16) << 8, bx, 0);
                }
                for i in 1..self.handles.len() {
                    if !self.handles[i].in_use {
                        self.handles[i].in_use = true;
                        self.handles[i].pages = bx;
                        self.free_pages -= bx;
                        return ((EMS_OK as u16) << 8, bx, i as u16);
                    }
                }
                ((EMS_NO_HANDLES as u16) << 8, bx, 0)
            }
            0x44 => {
                // Map/unmap handle page (AL = physical 0..3, BX = logical or 0xFFFF, DX = handle)
                let phys = al as usize;
                if phys >= TOTAL_PF_WINDOWS {
                    return ((EMS_PHYSICAL_OUT_OF_RANGE as u16) << 8, bx, dx);
                }
                if bx == 0xFFFF {
                    self.mapped[phys] = (0xFFFF, 0xFFFF);
                    return ((EMS_OK as u16) << 8, bx, dx);
                }
                if (dx as usize) >= self.handles.len() || !self.handles[dx as usize].in_use {
                    return ((EMS_INVALID_HANDLE as u16) << 8, bx, dx);
                }
                if bx >= self.handles[dx as usize].pages {
                    return ((EMS_LOGICAL_OUT_OF_RANGE as u16) << 8, bx, dx);
                }
                self.mapped[phys] = (dx, bx);
                ((EMS_OK as u16) << 8, bx, dx)
            }
            0x45 => {
                // Deallocate handle and pages (DX = handle)
                if dx == 0 || (dx as usize) >= self.handles.len() || !self.handles[dx as usize].in_use {
                    return ((EMS_INVALID_HANDLE as u16) << 8, bx, dx);
                }
                self.free_pages = self.free_pages.saturating_add(self.handles[dx as usize].pages);
                self.handles[dx as usize] = EmsHandle::empty();
                ((EMS_OK as u16) << 8, bx, dx)
            }
            0x46 => (((EMS_OK as u16) << 8) | (EMS_VERSION_BCD as u16), bx, dx),
            0x47 => {
                self.saved_map = self.mapped;
                ((EMS_OK as u16) << 8, bx, dx)
            }
            0x48 => {
                self.mapped = self.saved_map;
                ((EMS_OK as u16) << 8, bx, dx)
            }
            0x4B => ((EMS_OK as u16) << 8, self.open_handle_count(), dx),
            0x4C => {
                if (dx as usize) >= self.handles.len() || !self.handles[dx as usize].in_use {
                    return ((EMS_INVALID_HANDLE as u16) << 8, bx, dx);
                }
                ((EMS_OK as u16) << 8, self.handles[dx as usize].pages, dx)
            }
            _ => ((EMS_FUNC_UNDEFINED as u16) << 8, bx, dx),
        }
    }
}
