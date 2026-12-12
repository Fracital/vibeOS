//! NT Virtual DOS Machine (`ntvdm.exe`) and DPMI 0.9 Host.
//!
//! Provides:
//! - Conventional memory MCB (Memory Control Block) allocator over a 640 KiB
//!   arena (`Alloc`, `Free`, `Resize`, coalescing, and First/Best/Last fit).
//! - Program Segment Prefix (PSP) builder (256 bytes).
//! - Core DOS `INT 21h` dispatcher (version, print string, file handle table,
//!   memory allocation/free/resize, allocation strategy, PSP query, terminate).
//! - DPMI 0.9 host (`INT 31h`) with LDT descriptor management (`0x0000`,
//!   `0x0001`, `0x0003`, `0x0006`, `0x0007`, `0x0008`, `0x0009`) and extended
//!   memory block management (`0x0501`, `0x0502`, `0x0503`).

use std::collections::{BTreeMap, VecDeque};

/// 640 KiB conventional memory top in 16-byte paragraphs (`0xA000` = 40,960).
pub const CONVENTIONAL_TOP_PARAGRAPH: u16 = 0xA000;
/// Default first MCB segment (above IVT, BDA, and DOS kernel stub).
pub const DEFAULT_FIRST_MCB_SEG: u16 = 0x0060;
/// Paragraph size in bytes.
pub const PARAGRAPH_BYTES: usize = 16;

// Standard DOS error codes returned in AX when CF=1.
pub const DOS_ERR_INVALID_FUNCTION: u16 = 0x0001;
pub const DOS_ERR_FILE_NOT_FOUND: u16 = 0x0002;
pub const DOS_ERR_TOO_MANY_OPEN_FILES: u16 = 0x0004;
pub const DOS_ERR_ACCESS_DENIED: u16 = 0x0005;
pub const DOS_ERR_INVALID_HANDLE: u16 = 0x0006;
pub const DOS_ERR_MCB_DESTROYED: u16 = 0x0007;
pub const DOS_ERR_INSUFFICIENT_MEMORY: u16 = 0x0008;
pub const DOS_ERR_INVALID_BLOCK: u16 = 0x0009;

// DPMI 0.9 error codes returned in AX when CF=1.
pub const DPMI_ERR_DESCRIPTOR_UNAVAILABLE: u16 = 0x8011;
pub const DPMI_ERR_LINEAR_MEMORY_UNAVAILABLE: u16 = 0x8012;
pub const DPMI_ERR_INVALID_VALUE: u16 = 0x8021;
pub const DPMI_ERR_INVALID_SELECTOR: u16 = 0x8022;
pub const DPMI_ERR_INVALID_HANDLE: u16 = 0x8023;

// ---------------------------------------------------------------------------
// 16-bit CPU register snapshot for INT 21h / INT 31h
// ---------------------------------------------------------------------------

/// Register file passed to DOS `INT 21h` and DPMI `INT 31h` dispatchers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DosRegisters {
    pub ax: u16,
    pub bx: u16,
    pub cx: u16,
    pub dx: u16,
    pub si: u16,
    pub di: u16,
    pub ds: u16,
    pub es: u16,
    pub flags: u16,
}

impl DosRegisters {
    pub const FLAG_CF: u16 = 0x0001;

    pub const fn al(&self) -> u8 {
        (self.ax & 0x00FF) as u8
    }

    pub const fn ah(&self) -> u8 {
        (self.ax >> 8) as u8
    }

    pub fn set_al(&mut self, v: u8) {
        self.ax = (self.ax & 0xFF00) | (v as u16);
    }

    pub fn set_ah(&mut self, v: u8) {
        self.ax = (self.ax & 0x00FF) | ((v as u16) << 8);
    }

    pub const fn carry(&self) -> bool {
        (self.flags & Self::FLAG_CF) != 0
    }

    pub fn set_carry(&mut self, set: bool) {
        if set {
            self.flags |= Self::FLAG_CF;
        } else {
            self.flags &= !Self::FLAG_CF;
        }
    }
}

// ---------------------------------------------------------------------------
// Conventional memory MCB allocator (640 KiB arena)
// ---------------------------------------------------------------------------

/// DOS `INT 21h / AH=58h` memory allocation strategy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum McbAllocationStrategy {
    FirstFit = 0,
    BestFit = 1,
    LastFit = 2,
}

impl McbAllocationStrategy {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v & 0x03 {
            0 => Some(Self::FirstFit),
            1 => Some(Self::BestFit),
            2 => Some(Self::LastFit),
            _ => None,
        }
    }
}

/// Decoded 16-byte DOS Memory Control Block header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct McbBlock {
    /// Segment of the MCB header itself; usable data begins at `segment + 1`.
    pub segment: u16,
    /// `b'M'` for an intermediate block, `b'Z'` for the final block in the chain.
    pub signature: u8,
    /// `0` = free, `0x0008` = DOS system, otherwise owner PSP segment.
    pub owner_psp: u16,
    /// Size of the usable data region in 16-byte paragraphs (excludes the 1-para header).
    pub size_paragraphs: u16,
    /// Optional 8-byte ASCII owner name.
    pub name: [u8; 8],
}

impl McbBlock {
    pub const fn data_segment(&self) -> u16 {
        self.segment + 1
    }

    pub const fn is_free(&self) -> bool {
        self.owner_psp == 0
    }

    pub const fn next_segment(&self) -> u16 {
        self.segment + 1 + self.size_paragraphs
    }
}

/// Conventional memory MCB chain allocator backed by a 640 KiB arena.
#[derive(Debug, Clone)]
pub struct McbAllocator {
    first_mcb_seg: u16,
    top_paragraph: u16,
    strategy: McbAllocationStrategy,
}

impl McbAllocator {
    /// Initialize a single free `'Z'` MCB spanning `first_mcb_seg..top_paragraph` in `ram`.
    pub fn init(ram: &mut [u8], first_mcb_seg: u16, top_paragraph: u16) -> Self {
        let total_paras = top_paragraph.saturating_sub(first_mcb_seg + 1);
        let root = McbBlock {
            segment: first_mcb_seg,
            signature: b'Z',
            owner_psp: 0,
            size_paragraphs: total_paras,
            name: [0; 8],
        };
        write_mcb(ram, &root);
        Self {
            first_mcb_seg,
            top_paragraph,
            strategy: McbAllocationStrategy::FirstFit,
        }
    }

    pub const fn first_mcb_seg(&self) -> u16 {
        self.first_mcb_seg
    }

    pub const fn top_paragraph(&self) -> u16 {
        self.top_paragraph
    }

    pub const fn strategy(&self) -> McbAllocationStrategy {
        self.strategy
    }

    pub fn set_strategy(&mut self, strategy: McbAllocationStrategy) {
        self.strategy = strategy;
    }

    /// Walk the MCB chain from `first_mcb_seg` until the `'Z'` block.
    pub fn walk_chain(&self, ram: &[u8]) -> Result<Vec<McbBlock>, u16> {
        let mut blocks = Vec::new();
        let mut seg = self.first_mcb_seg;
        for _ in 0..4096 {
            let blk = read_mcb(ram, seg)?;
            blocks.push(blk);
            if blk.signature == b'Z' {
                return Ok(blocks);
            }
            if blk.signature != b'M' {
                return Err(DOS_ERR_MCB_DESTROYED);
            }
            let next = blk.next_segment();
            if next <= seg || next >= self.top_paragraph {
                return Err(DOS_ERR_MCB_DESTROYED);
            }
            seg = next;
        }
        Err(DOS_ERR_MCB_DESTROYED)
    }

    /// Coalesce adjacent free MCB blocks throughout the chain.
    pub fn coalesce(&self, ram: &mut [u8]) -> Result<(), u16> {
        let mut seg = self.first_mcb_seg;
        for _ in 0..4096 {
            let mut cur = read_mcb(ram, seg)?;
            if cur.signature != b'M' && cur.signature != b'Z' {
                return Err(DOS_ERR_MCB_DESTROYED);
            }
            while cur.is_free() && cur.signature == b'M' {
                let next_seg = cur.next_segment();
                let next = read_mcb(ram, next_seg)?;
                if !next.is_free() {
                    break;
                }
                cur.size_paragraphs = cur
                    .size_paragraphs
                    .saturating_add(1)
                    .saturating_add(next.size_paragraphs);
                cur.signature = next.signature;
                write_mcb(ram, &cur);
            }
            if cur.signature == b'Z' {
                return Ok(());
            }
            seg = cur.next_segment();
        }
        Err(DOS_ERR_MCB_DESTROYED)
    }

    /// Largest contiguous free block in paragraphs.
    pub fn largest_free_block(&self, ram: &[u8]) -> Result<u16, u16> {
        let chain = self.walk_chain(ram)?;
        Ok(chain
            .iter()
            .filter(|b| b.is_free())
            .map(|b| b.size_paragraphs)
            .max()
            .unwrap_or(0))
    }

    /// Total free paragraphs across all free blocks.
    pub fn total_free_paragraphs(&self, ram: &[u8]) -> Result<u16, u16> {
        let chain = self.walk_chain(ram)?;
        Ok(chain
            .iter()
            .filter(|b| b.is_free())
            .fold(0u16, |acc, b| acc.saturating_add(b.size_paragraphs)))
    }

    /// Allocate `paragraphs` for `owner_psp` using the active strategy.
    /// Returns `Ok(data_segment)` or `Err((dos_error, largest_free_paragraphs))`.
    pub fn alloc(
        &self,
        ram: &mut [u8],
        paragraphs: u16,
        owner_psp: u16,
    ) -> Result<u16, (u16, u16)> {
        if self.coalesce(ram).is_err() {
            return Err((DOS_ERR_MCB_DESTROYED, 0));
        }
        let chain = self
            .walk_chain(ram)
            .map_err(|e| (e, 0))?;

        let largest = chain
            .iter()
            .filter(|b| b.is_free())
            .map(|b| b.size_paragraphs)
            .max()
            .unwrap_or(0);

        let chosen = match self.strategy {
            McbAllocationStrategy::FirstFit => chain
                .iter()
                .find(|b| b.is_free() && b.size_paragraphs >= paragraphs)
                .copied(),
            McbAllocationStrategy::BestFit => chain
                .iter()
                .filter(|b| b.is_free() && b.size_paragraphs >= paragraphs)
                .min_by_key(|b| b.size_paragraphs)
                .copied(),
            McbAllocationStrategy::LastFit => chain
                .iter()
                .rev()
                .find(|b| b.is_free() && b.size_paragraphs >= paragraphs)
                .copied(),
        };

        let Some(blk) = chosen else {
            return Err((DOS_ERR_INSUFFICIENT_MEMORY, largest));
        };

        let owner = if owner_psp == 0 { 0x0008 } else { owner_psp };

        if self.strategy == McbAllocationStrategy::LastFit && blk.size_paragraphs > paragraphs + 1 {
            // Carve from the high end of the chosen free block.
            let remainder_paras = blk.size_paragraphs - paragraphs - 1;
            let low_free = McbBlock {
                segment: blk.segment,
                signature: b'M',
                owner_psp: 0,
                size_paragraphs: remainder_paras,
                name: [0; 8],
            };
            let high_seg = blk.segment + 1 + remainder_paras;
            let high_alloc = McbBlock {
                segment: high_seg,
                signature: blk.signature,
                owner_psp: owner,
                size_paragraphs: paragraphs,
                name: [0; 8],
            };
            write_mcb(ram, &low_free);
            write_mcb(ram, &high_alloc);
            return Ok(high_alloc.data_segment());
        }

        if blk.size_paragraphs > paragraphs + 1 {
            let tail_seg = blk.segment + 1 + paragraphs;
            let tail_paras = blk.size_paragraphs - paragraphs - 1;
            let alloc_blk = McbBlock {
                segment: blk.segment,
                signature: b'M',
                owner_psp: owner,
                size_paragraphs: paragraphs,
                name: [0; 8],
            };
            let tail_blk = McbBlock {
                segment: tail_seg,
                signature: blk.signature,
                owner_psp: 0,
                size_paragraphs: tail_paras,
                name: [0; 8],
            };
            write_mcb(ram, &alloc_blk);
            write_mcb(ram, &tail_blk);
            Ok(alloc_blk.data_segment())
        } else {
            let alloc_blk = McbBlock {
                owner_psp: owner,
                ..blk
            };
            write_mcb(ram, &alloc_blk);
            Ok(alloc_blk.data_segment())
        }
    }

    /// Free the block whose usable data starts at `data_segment`.
    pub fn free(&self, ram: &mut [u8], data_segment: u16) -> Result<(), u16> {
        if data_segment <= self.first_mcb_seg {
            return Err(DOS_ERR_INVALID_BLOCK);
        }
        let mcb_seg = data_segment - 1;
        let chain = self.walk_chain(ram)?;
        let Some(mut blk) = chain.into_iter().find(|b| b.segment == mcb_seg) else {
            return Err(DOS_ERR_INVALID_BLOCK);
        };
        blk.owner_psp = 0;
        blk.name = [0; 8];
        write_mcb(ram, &blk);
        self.coalesce(ram)
    }

    /// Resize the block whose usable data starts at `data_segment` to `new_paragraphs`.
    /// On failure, returns `Err((dos_error, max_available_paragraphs))`.
    pub fn resize(
        &self,
        ram: &mut [u8],
        data_segment: u16,
        new_paragraphs: u16,
    ) -> Result<(), (u16, u16)> {
        if data_segment <= self.first_mcb_seg {
            return Err((DOS_ERR_INVALID_BLOCK, 0));
        }
        let mcb_seg = data_segment - 1;
        let chain = self.walk_chain(ram).map_err(|e| (e, 0))?;
        let Some(mut blk) = chain.into_iter().find(|b| b.segment == mcb_seg) else {
            return Err((DOS_ERR_INVALID_BLOCK, 0));
        };

        if new_paragraphs == blk.size_paragraphs {
            return Ok(());
        }

        if new_paragraphs < blk.size_paragraphs {
            let excess = blk.size_paragraphs - new_paragraphs;
            if excess >= 2 {
                let tail_seg = blk.segment + 1 + new_paragraphs;
                let tail_blk = McbBlock {
                    segment: tail_seg,
                    signature: blk.signature,
                    owner_psp: 0,
                    size_paragraphs: excess - 1,
                    name: [0; 8],
                };
                blk.signature = b'M';
                blk.size_paragraphs = new_paragraphs;
                write_mcb(ram, &blk);
                write_mcb(ram, &tail_blk);
                let _ = self.coalesce(ram);
            }
            return Ok(());
        }

        // Grow: coalesce following free blocks first.
        let _ = self.coalesce(ram);
        let mut cur = read_mcb(ram, mcb_seg).map_err(|e| (e, 0))?;
        if cur.signature == b'M' {
            let next_seg = cur.next_segment();
            let next = read_mcb(ram, next_seg).map_err(|e| (e, cur.size_paragraphs))?;
            if next.is_free() {
                let max_possible = cur
                    .size_paragraphs
                    .saturating_add(1)
                    .saturating_add(next.size_paragraphs);
                if new_paragraphs > max_possible {
                    return Err((DOS_ERR_INSUFFICIENT_MEMORY, max_possible));
                }
                let leftover = max_possible - new_paragraphs;
                if leftover >= 2 {
                    let tail_seg = cur.segment + 1 + new_paragraphs;
                    let tail_blk = McbBlock {
                        segment: tail_seg,
                        signature: next.signature,
                        owner_psp: 0,
                        size_paragraphs: leftover - 1,
                        name: [0; 8],
                    };
                    cur.signature = b'M';
                    cur.size_paragraphs = new_paragraphs;
                    write_mcb(ram, &cur);
                    write_mcb(ram, &tail_blk);
                } else {
                    cur.signature = next.signature;
                    cur.size_paragraphs = max_possible;
                    write_mcb(ram, &cur);
                }
                return Ok(());
            }
        }

        Err((DOS_ERR_INSUFFICIENT_MEMORY, cur.size_paragraphs))
    }
}

fn read_mcb(ram: &[u8], seg: u16) -> Result<McbBlock, u16> {
    let off = (seg as usize) * PARAGRAPH_BYTES;
    if off + 16 > ram.len() {
        return Err(DOS_ERR_MCB_DESTROYED);
    }
    let mut name = [0u8; 8];
    name.copy_from_slice(&ram[off + 8..off + 16]);
    Ok(McbBlock {
        segment: seg,
        signature: ram[off],
        owner_psp: u16::from_le_bytes([ram[off + 1], ram[off + 2]]),
        size_paragraphs: u16::from_le_bytes([ram[off + 3], ram[off + 4]]),
        name,
    })
}

fn write_mcb(ram: &mut [u8], blk: &McbBlock) {
    let off = (blk.segment as usize) * PARAGRAPH_BYTES;
    if off + 16 > ram.len() {
        return;
    }
    ram[off] = blk.signature;
    ram[off + 1..off + 3].copy_from_slice(&blk.owner_psp.to_le_bytes());
    ram[off + 3..off + 5].copy_from_slice(&blk.size_paragraphs.to_le_bytes());
    ram[off + 5..off + 8].fill(0);
    ram[off + 8..off + 16].copy_from_slice(&blk.name);
}

// ---------------------------------------------------------------------------
// PSP (Program Segment Prefix) builder
// ---------------------------------------------------------------------------

/// Configuration for building a 256-byte DOS Program Segment Prefix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PspConfig {
    pub psp_segment: u16,
    pub top_of_memory_seg: u16,
    pub env_segment: u16,
    pub parent_psp: u16,
    pub command_tail: String,
}

impl Default for PspConfig {
    fn default() -> Self {
        Self {
            psp_segment: 0x0100,
            top_of_memory_seg: CONVENTIONAL_TOP_PARAGRAPH,
            env_segment: 0x0080,
            parent_psp: 0x0060,
            command_tail: String::new(),
        }
    }
}

/// Build an authentic 256-byte DOS Program Segment Prefix (PSP).
pub fn build_psp(config: &PspConfig) -> [u8; 256] {
    let mut psp = [0u8; 256];
    // 0x00: INT 20h terminate instruction
    psp[0x00] = 0xCD;
    psp[0x01] = 0x20;
    // 0x02: Segment of first byte beyond memory allocated to program
    psp[0x02..0x04].copy_from_slice(&config.top_of_memory_seg.to_le_bytes());
    // 0x05: Far call to DOS function dispatcher (CP/M compatibility stub)
    psp[0x05] = 0x9A;
    // 0x16: Parent PSP segment
    psp[0x16..0x18].copy_from_slice(&config.parent_psp.to_le_bytes());
    // 0x18..0x2C: Default 20-byte Job File Table (stdin..stdprn open, rest 0xFF)
    psp[0x18] = 0;
    psp[0x19] = 1;
    psp[0x1A] = 2;
    psp[0x1B] = 3;
    psp[0x1C] = 4;
    for slot in &mut psp[0x1D..0x2C] {
        *slot = 0xFF;
    }
    // 0x2C: Environment block segment
    psp[0x2C..0x2E].copy_from_slice(&config.env_segment.to_le_bytes());
    // 0x32: JFT size = 20, 0x34: JFT far pointer = psp_segment:0x0018
    psp[0x32..0x34].copy_from_slice(&20u16.to_le_bytes());
    psp[0x34..0x36].copy_from_slice(&0x0018u16.to_le_bytes());
    psp[0x36..0x38].copy_from_slice(&config.psp_segment.to_le_bytes());
    // 0x50: INT 21h; RETF
    psp[0x50] = 0xCD;
    psp[0x51] = 0x21;
    psp[0x52] = 0xCB;
    // 0x80: Command tail length (max 126 bytes) + tail + CR (0x0D)
    let tail_bytes = config.command_tail.as_bytes();
    let tail_len = tail_bytes.len().min(126);
    psp[0x80] = tail_len as u8;
    psp[0x81..0x81 + tail_len].copy_from_slice(&tail_bytes[..tail_len]);
    psp[0x81 + tail_len] = 0x0D;
    psp
}

// ---------------------------------------------------------------------------
// DPMI 0.9 Host (INT 31h)
// ---------------------------------------------------------------------------

/// LDT descriptor entry managed by the DPMI 0.9 host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LdtDescriptor {
    pub selector: u16,
    pub base: u32,
    pub limit: u32,
    pub access_rights: u16,
    pub in_use: bool,
}

/// Extended memory block allocated through DPMI `0x0501`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DpmiMemoryBlock {
    pub handle: u32,
    pub linear_address: u32,
    pub size: u32,
}

/// DPMI 0.9 host managing LDT descriptors and extended memory blocks.
#[derive(Debug, Clone)]
pub struct DpmiHost {
    ldt: Vec<LdtDescriptor>,
    ext_base: u32,
    ext_size: u32,
    blocks: BTreeMap<u32, DpmiMemoryBlock>,
    next_handle: u32,
}

impl Default for DpmiHost {
    fn default() -> Self {
        Self::new(256, 0x0010_0000, 16 * 1024 * 1024)
    }
}

impl DpmiHost {
    pub fn new(ldt_entries: usize, ext_base: u32, ext_size: u32) -> Self {
        let mut ldt = Vec::with_capacity(ldt_entries);
        for i in 0..ldt_entries {
            // Ring-3 LDT selector: (index << 3) | TI(4) | RPL(3) = (i << 3) | 7.
            let selector = ((i as u16) << 3) | 0x0007;
            ldt.push(LdtDescriptor {
                selector,
                base: 0,
                limit: 0,
                access_rights: 0x00F2, // Ring 3 RW data segment
                in_use: i == 0,        // Reserve null-like slot 0
            });
        }
        Self {
            ldt,
            ext_base,
            ext_size,
            blocks: BTreeMap::new(),
            next_handle: 1,
        }
    }

    fn selector_index(&self, selector: u16) -> Option<usize> {
        let idx = (selector >> 3) as usize;
        if idx > 0 && idx < self.ldt.len() && self.ldt[idx].in_use {
            Some(idx)
        } else {
            None
        }
    }

    /// DPMI `0x0000`: Allocate `count` contiguous LDT descriptors.
    pub fn alloc_ldt_descriptors(&mut self, count: u16) -> Result<u16, u16> {
        if count == 0 {
            return Err(DPMI_ERR_INVALID_VALUE);
        }
        let n = count as usize;
        if n >= self.ldt.len() {
            return Err(DPMI_ERR_DESCRIPTOR_UNAVAILABLE);
        }
        for start in 1..=(self.ldt.len() - n) {
            if self.ldt[start..start + n].iter().all(|d| !d.in_use) {
                for d in &mut self.ldt[start..start + n] {
                    d.in_use = true;
                    d.base = 0;
                    d.limit = 0;
                    d.access_rights = 0x00F2;
                }
                return Ok(self.ldt[start].selector);
            }
        }
        Err(DPMI_ERR_DESCRIPTOR_UNAVAILABLE)
    }

    /// DPMI `0x0001`: Free a single LDT descriptor.
    pub fn free_ldt_descriptor(&mut self, selector: u16) -> Result<(), u16> {
        let Some(idx) = self.selector_index(selector) else {
            return Err(DPMI_ERR_INVALID_SELECTOR);
        };
        self.ldt[idx].in_use = false;
        self.ldt[idx].base = 0;
        self.ldt[idx].limit = 0;
        Ok(())
    }

    /// DPMI `0x0006`: Get segment base address.
    pub fn get_segment_base(&self, selector: u16) -> Result<u32, u16> {
        let Some(idx) = self.selector_index(selector) else {
            return Err(DPMI_ERR_INVALID_SELECTOR);
        };
        Ok(self.ldt[idx].base)
    }

    /// DPMI `0x0007`: Set segment base address.
    pub fn set_segment_base(&mut self, selector: u16, base: u32) -> Result<(), u16> {
        let Some(idx) = self.selector_index(selector) else {
            return Err(DPMI_ERR_INVALID_SELECTOR);
        };
        self.ldt[idx].base = base;
        Ok(())
    }

    /// DPMI `0x0008`: Set segment limit.
    pub fn set_segment_limit(&mut self, selector: u16, limit: u32) -> Result<(), u16> {
        let Some(idx) = self.selector_index(selector) else {
            return Err(DPMI_ERR_INVALID_SELECTOR);
        };
        // DPMI 0.9 requires limits > 1 MiB to be page-granular (lower 12 bits set).
        if limit > 0x000F_FFFF && (limit & 0x0FFF) != 0x0FFF {
            return Err(DPMI_ERR_INVALID_VALUE);
        }
        self.ldt[idx].limit = limit;
        Ok(())
    }

    /// DPMI `0x0009`: Set descriptor access rights.
    pub fn set_descriptor_access_rights(&mut self, selector: u16, rights: u16) -> Result<(), u16> {
        let Some(idx) = self.selector_index(selector) else {
            return Err(DPMI_ERR_INVALID_SELECTOR);
        };
        self.ldt[idx].access_rights = rights;
        Ok(())
    }

    pub fn descriptor(&self, selector: u16) -> Option<LdtDescriptor> {
        let idx = self.selector_index(selector)?;
        Some(self.ldt[idx])
    }

    /// DPMI `0x0501`: Allocate an extended memory block of `size` bytes (4 KiB aligned).
    pub fn alloc_memory_block(&mut self, size: u32) -> Result<DpmiMemoryBlock, u16> {
        if size == 0 {
            return Err(DPMI_ERR_INVALID_VALUE);
        }
        let aligned_size = align_up_4k(size).ok_or(DPMI_ERR_LINEAR_MEMORY_UNAVAILABLE)?;
        let addr = self
            .find_free_region(aligned_size, None)
            .ok_or(DPMI_ERR_LINEAR_MEMORY_UNAVAILABLE)?;

        let handle = self.next_handle;
        self.next_handle += 1;
        let block = DpmiMemoryBlock {
            handle,
            linear_address: addr,
            size: aligned_size,
        };
        self.blocks.insert(handle, block);
        Ok(block)
    }

    /// DPMI `0x0502`: Free an extended memory block by handle.
    pub fn free_memory_block(&mut self, handle: u32) -> Result<(), u16> {
        self.blocks
            .remove(&handle)
            .map(|_| ())
            .ok_or(DPMI_ERR_INVALID_HANDLE)
    }

    /// DPMI `0x0503`: Resize an extended memory block, relocating if necessary.
    pub fn resize_memory_block(
        &mut self,
        handle: u32,
        new_size: u32,
    ) -> Result<DpmiMemoryBlock, u16> {
        if new_size == 0 {
            return Err(DPMI_ERR_INVALID_VALUE);
        }
        let old = *self.blocks.get(&handle).ok_or(DPMI_ERR_INVALID_HANDLE)?;
        let aligned_size = align_up_4k(new_size).ok_or(DPMI_ERR_LINEAR_MEMORY_UNAVAILABLE)?;

        if aligned_size <= old.size {
            let updated = DpmiMemoryBlock {
                size: aligned_size,
                ..old
            };
            self.blocks.insert(handle, updated);
            return Ok(updated);
        }

        // Try in-place expansion first, then relocate.
        let end = old
            .linear_address
            .checked_add(aligned_size)
            .ok_or(DPMI_ERR_LINEAR_MEMORY_UNAVAILABLE)?;
        let pool_end = self.ext_base.saturating_add(self.ext_size);
        let in_place_ok = end <= pool_end
            && self.blocks.values().all(|b| {
                b.handle == handle
                    || b.linear_address >= end
                    || b.linear_address.saturating_add(b.size) <= old.linear_address
            });

        let new_addr = if in_place_ok {
            old.linear_address
        } else {
            self.find_free_region(aligned_size, Some(handle))
                .ok_or(DPMI_ERR_LINEAR_MEMORY_UNAVAILABLE)?
        };

        let updated = DpmiMemoryBlock {
            handle,
            linear_address: new_addr,
            size: aligned_size,
        };
        self.blocks.insert(handle, updated);
        Ok(updated)
    }

    pub fn free_extended_bytes(&self) -> u32 {
        let used: u32 = self
            .blocks
            .values()
            .fold(0u32, |acc, b| acc.saturating_add(b.size));
        self.ext_size.saturating_sub(used)
    }

    fn find_free_region(&self, aligned_size: u32, ignore_handle: Option<u32>) -> Option<u32> {
        let pool_end = self.ext_base.checked_add(self.ext_size)?;
        let mut ranges: Vec<(u32, u32)> = self
            .blocks
            .values()
            .filter(|b| Some(b.handle) != ignore_handle)
            .map(|b| (b.linear_address, b.linear_address.saturating_add(b.size)))
            .collect();
        ranges.sort_by_key(|r| r.0);

        let mut cursor = self.ext_base;
        for (start, end) in ranges {
            if cursor.checked_add(aligned_size).map_or(false, |e| e <= start) {
                return Some(cursor);
            }
            if end > cursor {
                cursor = end;
            }
        }
        if cursor.checked_add(aligned_size).map_or(false, |e| e <= pool_end) {
            Some(cursor)
        } else {
            None
        }
    }

    /// Dispatch a DPMI 0.9 `INT 31h` call using `regs`.
    pub fn dispatch_int31(&mut self, regs: &mut DosRegisters) {
        regs.set_carry(false);
        match regs.ax {
            0x0000 => match self.alloc_ldt_descriptors(regs.cx) {
                Ok(sel) => regs.ax = sel,
                Err(err) => {
                    regs.ax = err;
                    regs.set_carry(true);
                }
            },
            0x0001 => match self.free_ldt_descriptor(regs.bx) {
                Ok(()) => {}
                Err(err) => {
                    regs.ax = err;
                    regs.set_carry(true);
                }
            },
            0x0003 => {
                regs.ax = 8;
            }
            0x0006 => match self.get_segment_base(regs.bx) {
                Ok(base) => {
                    regs.cx = (base >> 16) as u16;
                    regs.dx = (base & 0xFFFF) as u16;
                }
                Err(err) => {
                    regs.ax = err;
                    regs.set_carry(true);
                }
            },
            0x0007 => {
                let base = ((regs.cx as u32) << 16) | (regs.dx as u32);
                if let Err(err) = self.set_segment_base(regs.bx, base) {
                    regs.ax = err;
                    regs.set_carry(true);
                }
            }
            0x0008 => {
                let limit = ((regs.cx as u32) << 16) | (regs.dx as u32);
                if let Err(err) = self.set_segment_limit(regs.bx, limit) {
                    regs.ax = err;
                    regs.set_carry(true);
                }
            }
            0x0009 => {
                if let Err(err) = self.set_descriptor_access_rights(regs.bx, regs.cx) {
                    regs.ax = err;
                    regs.set_carry(true);
                }
            }
            0x0400 => {
                // DPMI 0.90, 32-bit host, virtual memory unsupported, 386+, standard PICs.
                regs.ax = 0x005A;
                regs.bx = 0x0001;
                regs.cx = 0x0003;
                regs.dx = 0x0870;
            }
            0x0501 => {
                let size = ((regs.bx as u32) << 16) | (regs.cx as u32);
                match self.alloc_memory_block(size) {
                    Ok(blk) => {
                        regs.bx = (blk.linear_address >> 16) as u16;
                        regs.cx = (blk.linear_address & 0xFFFF) as u16;
                        regs.si = (blk.handle >> 16) as u16;
                        regs.di = (blk.handle & 0xFFFF) as u16;
                    }
                    Err(err) => {
                        regs.ax = err;
                        regs.set_carry(true);
                    }
                }
            }
            0x0502 => {
                let handle = ((regs.si as u32) << 16) | (regs.di as u32);
                if let Err(err) = self.free_memory_block(handle) {
                    regs.ax = err;
                    regs.set_carry(true);
                }
            }
            0x0503 => {
                let new_size = ((regs.bx as u32) << 16) | (regs.cx as u32);
                let handle = ((regs.si as u32) << 16) | (regs.di as u32);
                match self.resize_memory_block(handle, new_size) {
                    Ok(blk) => {
                        regs.bx = (blk.linear_address >> 16) as u16;
                        regs.cx = (blk.linear_address & 0xFFFF) as u16;
                        regs.si = (blk.handle >> 16) as u16;
                        regs.di = (blk.handle & 0xFFFF) as u16;
                    }
                    Err(err) => {
                        regs.ax = err;
                        regs.set_carry(true);
                    }
                }
            }
            _ => {
                regs.ax = DPMI_ERR_INVALID_VALUE;
                regs.set_carry(true);
            }
        }
    }
}

fn align_up_4k(size: u32) -> Option<u32> {
    let rem = size & 0x0FFF;
    if rem == 0 {
        Some(size)
    } else {
        size.checked_add(0x1000 - rem)
    }
}

// ---------------------------------------------------------------------------
// NT Virtual DOS Machine (`ntvdm.exe`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct DosOpenFile {
    path_key: String,
    position: usize,
    writable: bool,
}

/// Self-contained `ntvdm.exe` virtual DOS machine and DPMI 0.9 host.
#[derive(Debug, Clone)]
pub struct NtVdm {
    pub ram: Vec<u8>,
    pub mcb: McbAllocator,
    pub dpmi: DpmiHost,
    pub current_psp: u16,
    pub dos_version: (u8, u8),
    pub default_drive: u8,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub stdin: VecDeque<u8>,
    pub terminated: bool,
    pub exit_code: u8,
    files: BTreeMap<String, Vec<u8>>,
    open_handles: BTreeMap<u16, DosOpenFile>,
    next_handle: u16,
}

impl Default for NtVdm {
    fn default() -> Self {
        Self::new()
    }
}

impl NtVdm {
    /// Create a fresh 1 MiB VDM with a 640 KiB MCB arena and NTVDM's DOS 5.00 identity.
    pub fn new() -> Self {
        let mut ram = vec![0u8; 1024 * 1024];
        let mcb = McbAllocator::init(&mut ram, DEFAULT_FIRST_MCB_SEG, CONVENTIONAL_TOP_PARAGRAPH);
        Self {
            ram,
            mcb,
            dpmi: DpmiHost::default(),
            current_psp: 0x0061,
            dos_version: (5, 0),
            default_drive: 2, // C:
            stdout: Vec::new(),
            stderr: Vec::new(),
            stdin: VecDeque::new(),
            terminated: false,
            exit_code: 0,
            files: BTreeMap::new(),
            open_handles: BTreeMap::new(),
            next_handle: 5, // 0..=4 are STDIN/STDOUT/STDERR/STDAUX/STDPRN
        }
    }

    /// Install a PSP into `self.ram` at `config.psp_segment` and make it current.
    pub fn install_psp(&mut self, config: &PspConfig) {
        let psp = build_psp(config);
        let off = (config.psp_segment as usize) * PARAGRAPH_BYTES;
        if off + 256 <= self.ram.len() {
            self.ram[off..off + 256].copy_from_slice(&psp);
        }
        self.current_psp = config.psp_segment;
    }

    /// Preload a virtual file into the VDM's in-memory file table.
    pub fn insert_file(&mut self, path: &str, data: Vec<u8>) {
        self.files.insert(normalize_dos_path(path), data);
    }

    pub fn read_virtual_file(&self, path: &str) -> Option<&[u8]> {
        self.files
            .get(&normalize_dos_path(path))
            .map(Vec::as_slice)
    }

    /// Write bytes into real-mode RAM at `seg:off`.
    pub fn write_mem(&mut self, seg: u16, off: u16, data: &[u8]) {
        let addr = real_mode_addr(seg, off);
        if addr + data.len() <= self.ram.len() {
            self.ram[addr..addr + data.len()].copy_from_slice(data);
        }
    }

    /// Read bytes from real-mode RAM at `seg:off`.
    pub fn read_mem(&self, seg: u16, off: u16, len: usize) -> &[u8] {
        let addr = real_mode_addr(seg, off);
        let end = (addr + len).min(self.ram.len());
        &self.ram[addr..end]
    }

    fn read_asciiz(&self, seg: u16, off: u16) -> String {
        let start = real_mode_addr(seg, off);
        let mut out = Vec::new();
        for &b in &self.ram[start..self.ram.len().min(start + 260)] {
            if b == 0 {
                break;
            }
            out.push(b);
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    /// Dispatch a DOS `INT 21h` system call.
    pub fn dispatch_int21(&mut self, regs: &mut DosRegisters) {
        regs.set_carry(false);
        match regs.ah() {
            // 0x02: Write character in DL to stdout
            0x02 => {
                let ch = (regs.dx & 0x00FF) as u8;
                self.stdout.push(ch);
                regs.set_al(ch);
            }
            // 0x06: Direct console I/O
            0x06 => {
                let dl = (regs.dx & 0x00FF) as u8;
                if dl == 0xFF {
                    if let Some(ch) = self.stdin.pop_front() {
                        regs.set_al(ch);
                    } else {
                        regs.set_al(0);
                    }
                } else {
                    self.stdout.push(dl);
                    regs.set_al(dl);
                }
            }
            // 0x09: Print '$'-terminated string at DS:DX
            0x09 => {
                let start = real_mode_addr(regs.ds, regs.dx);
                for &b in &self.ram[start..] {
                    if b == b'$' {
                        break;
                    }
                    self.stdout.push(b);
                }
                regs.set_al(b'$');
            }
            // 0x19: Get current default drive
            0x19 => {
                regs.set_al(self.default_drive);
            }
            // 0x30: Get DOS version
            0x30 => {
                regs.set_al(self.dos_version.0);
                regs.set_ah(self.dos_version.1);
                regs.bx = 0xFF00; // MS-DOS / NTVDM OEM ID
                regs.cx = 0x0000;
            }
            // 0x3C: Create or truncate file (DS:DX = ASCIIZ path)
            0x3C => {
                let path = normalize_dos_path(&self.read_asciiz(regs.ds, regs.dx));
                if path.is_empty() {
                    regs.ax = DOS_ERR_FILE_NOT_FOUND;
                    regs.set_carry(true);
                    return;
                }
                self.files.insert(path.clone(), Vec::new());
                let handle = self.alloc_handle(DosOpenFile {
                    path_key: path,
                    position: 0,
                    writable: true,
                });
                regs.ax = handle;
            }
            // 0x3D: Open existing file (DS:DX = ASCIIZ path, AL = access mode)
            0x3D => {
                let path = normalize_dos_path(&self.read_asciiz(regs.ds, regs.dx));
                if !self.files.contains_key(&path) {
                    regs.ax = DOS_ERR_FILE_NOT_FOUND;
                    regs.set_carry(true);
                    return;
                }
                let mode = regs.al() & 0x03;
                let handle = self.alloc_handle(DosOpenFile {
                    path_key: path,
                    position: 0,
                    writable: mode != 0,
                });
                regs.ax = handle;
            }
            // 0x3E: Close file handle (BX)
            0x3E => {
                if regs.bx < 5 {
                    return;
                }
                if self.open_handles.remove(&regs.bx).is_none() {
                    regs.ax = DOS_ERR_INVALID_HANDLE;
                    regs.set_carry(true);
                }
            }
            // 0x3F: Read from file or device (BX = handle, CX = count, DS:DX = buffer)
            0x3F => {
                let count = regs.cx as usize;
                let dst = real_mode_addr(regs.ds, regs.dx);
                if regs.bx == 0 {
                    let mut n = 0usize;
                    while n < count && dst + n < self.ram.len() {
                        if let Some(b) = self.stdin.pop_front() {
                            self.ram[dst + n] = b;
                            n += 1;
                        } else {
                            break;
                        }
                    }
                    regs.ax = n as u16;
                    return;
                }
                let Some(entry) = self.open_handles.get_mut(&regs.bx) else {
                    regs.ax = DOS_ERR_INVALID_HANDLE;
                    regs.set_carry(true);
                    return;
                };
                let Some(data) = self.files.get(&entry.path_key) else {
                    regs.ax = DOS_ERR_INVALID_HANDLE;
                    regs.set_carry(true);
                    return;
                };
                let avail = data.len().saturating_sub(entry.position);
                let to_read = count.min(avail).min(self.ram.len().saturating_sub(dst));
                self.ram[dst..dst + to_read]
                    .copy_from_slice(&data[entry.position..entry.position + to_read]);
                entry.position += to_read;
                regs.ax = to_read as u16;
            }
            // 0x40: Write to file or device (BX = handle, CX = count, DS:DX = buffer)
            0x40 => {
                let count = regs.cx as usize;
                let src = real_mode_addr(regs.ds, regs.dx);
                let safe_count = count.min(self.ram.len().saturating_sub(src));
                let slice = &self.ram[src..src + safe_count];
                if regs.bx == 1 {
                    self.stdout.extend_from_slice(slice);
                    regs.ax = safe_count as u16;
                    return;
                }
                if regs.bx == 2 {
                    self.stderr.extend_from_slice(slice);
                    regs.ax = safe_count as u16;
                    return;
                }
                let Some(entry) = self.open_handles.get_mut(&regs.bx) else {
                    regs.ax = DOS_ERR_INVALID_HANDLE;
                    regs.set_carry(true);
                    return;
                };
                if !entry.writable {
                    regs.ax = DOS_ERR_ACCESS_DENIED;
                    regs.set_carry(true);
                    return;
                }
                let file_data = self.files.entry(entry.path_key.clone()).or_default();
                if entry.position + safe_count > file_data.len() {
                    file_data.resize(entry.position + safe_count, 0);
                }
                file_data[entry.position..entry.position + safe_count].copy_from_slice(slice);
                entry.position += safe_count;
                regs.ax = safe_count as u16;
            }
            // 0x42: Move file read/write pointer (AL = origin, BX = handle, CX:DX = offset)
            0x42 => {
                let Some(entry) = self.open_handles.get_mut(&regs.bx) else {
                    regs.ax = DOS_ERR_INVALID_HANDLE;
                    regs.set_carry(true);
                    return;
                };
                let file_len = self
                    .files
                    .get(&entry.path_key)
                    .map(|v| v.len())
                    .unwrap_or(0) as i64;
                let offset = (((regs.cx as u32) << 16) | (regs.dx as u32)) as i32 as i64;
                let base = match regs.al() {
                    0 => 0i64,
                    1 => entry.position as i64,
                    2 => file_len,
                    _ => {
                        regs.ax = DOS_ERR_INVALID_FUNCTION;
                        regs.set_carry(true);
                        return;
                    }
                };
                let new_pos = (base + offset).max(0) as usize;
                entry.position = new_pos;
                let pos32 = new_pos as u32;
                regs.dx = (pos32 >> 16) as u16;
                regs.ax = (pos32 & 0xFFFF) as u16;
            }
            // 0x48: Allocate memory (BX = paragraphs)
            0x48 => match self.mcb.alloc(&mut self.ram, regs.bx, self.current_psp) {
                Ok(seg) => regs.ax = seg,
                Err((err, max_avail)) => {
                    regs.ax = err;
                    regs.bx = max_avail;
                    regs.set_carry(true);
                }
            },
            // 0x49: Free memory (ES = data segment)
            0x49 => {
                if let Err(err) = self.mcb.free(&mut self.ram, regs.es) {
                    regs.ax = err;
                    regs.set_carry(true);
                }
            }
            // 0x4A: Resize memory block (ES = data segment, BX = new paragraphs)
            0x4A => {
                if let Err((err, max_avail)) = self.mcb.resize(&mut self.ram, regs.es, regs.bx) {
                    regs.ax = err;
                    regs.bx = max_avail;
                    regs.set_carry(true);
                }
            }
            // 0x4C: Terminate process with return code in AL
            0x4C => {
                self.exit_code = regs.al();
                self.terminated = true;
            }
            // 0x58: Get/Set memory allocation strategy
            0x58 => match regs.al() {
                0x00 => regs.ax = self.mcb.strategy() as u16,
                0x01 => {
                    if let Some(s) = McbAllocationStrategy::from_u8((regs.bx & 0xFF) as u8) {
                        self.mcb.set_strategy(s);
                    } else {
                        regs.ax = DOS_ERR_INVALID_FUNCTION;
                        regs.set_carry(true);
                    }
                }
                _ => {
                    regs.ax = DOS_ERR_INVALID_FUNCTION;
                    regs.set_carry(true);
                }
            },
            // 0x62: Get current PSP segment
            0x62 => {
                regs.bx = self.current_psp;
            }
            _ => {
                regs.ax = DOS_ERR_INVALID_FUNCTION;
                regs.set_carry(true);
            }
        }
    }

    /// Dispatch a DPMI 0.9 `INT 31h` call directly to `self.dpmi`.
    pub fn dispatch_int31(&mut self, regs: &mut DosRegisters) {
        self.dpmi.dispatch_int31(regs);
    }

    fn alloc_handle(&mut self, entry: DosOpenFile) -> u16 {
        let h = self.next_handle;
        self.next_handle += 1;
        self.open_handles.insert(h, entry);
        h
    }
}

fn real_mode_addr(seg: u16, off: u16) -> usize {
    ((seg as usize) << 4) + (off as usize)
}

fn normalize_dos_path(path: &str) -> String {
    path.trim().replace('/', "\\").to_ascii_uppercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcb_first_best_last_fit_coalesce_and_resize() {
        let mut ram = vec![0u8; 1024 * 1024];
        let mut mcb = McbAllocator::init(&mut ram, DEFAULT_FIRST_MCB_SEG, CONVENTIONAL_TOP_PARAGRAPH);

        // Allocate 3 blocks: A(100), B(50), C(200).
        let a = mcb.alloc(&mut ram, 100, 0x0100).unwrap();
        let b = mcb.alloc(&mut ram, 50, 0x0100).unwrap();
        let c = mcb.alloc(&mut ram, 200, 0x0100).unwrap();
        assert_eq!(a, DEFAULT_FIRST_MCB_SEG + 1);
        assert!(b > a && c > b);

        // Free A(100) and B(50): coalesces into a 151-paragraph hole before C.
        mcb.free(&mut ram, a).unwrap();
        mcb.free(&mut ram, b).unwrap();
        let chain = mcb.walk_chain(&ram).unwrap();
        assert!(chain[0].is_free());
        assert_eq!(chain[0].size_paragraphs, 151);

        // BestFit picks a smaller hole over the huge tail.
        let hole_split = mcb.alloc(&mut ram, 40, 0x0200).unwrap();
        assert_eq!(hole_split, a);
        mcb.set_strategy(McbAllocationStrategy::BestFit);
        let best = mcb.alloc(&mut ram, 20, 0x0200).unwrap();
        assert!(best < c);

        // LastFit carves from the high end of conventional memory.
        mcb.set_strategy(McbAllocationStrategy::LastFit);
        let high = mcb.alloc(&mut ram, 64, 0x0300).unwrap();
        assert_eq!(high, CONVENTIONAL_TOP_PARAGRAPH - 64);

        // Resize C down then back up.
        mcb.resize(&mut ram, c, 100).unwrap();
        mcb.resize(&mut ram, c, 180).unwrap();

        // Requesting more than available returns INSUFFICIENT_MEMORY + max block.
        let err = mcb.alloc(&mut ram, 0xFFFF, 0x0300).unwrap_err();
        assert_eq!(err.0, DOS_ERR_INSUFFICIENT_MEMORY);
        assert!(err.1 > 0);
    }

    #[test]
    fn psp_builder_layout() {
        let psp = build_psp(&PspConfig {
            psp_segment: 0x0120,
            top_of_memory_seg: 0x9FFF,
            env_segment: 0x0100,
            parent_psp: 0x0080,
            command_tail: " /C DIR".to_string(),
        });
        assert_eq!(&psp[0x00..0x02], &[0xCD, 0x20]);
        assert_eq!(u16::from_le_bytes([psp[0x02], psp[0x03]]), 0x9FFF);
        assert_eq!(u16::from_le_bytes([psp[0x2C], psp[0x2D]]), 0x0100);
        assert_eq!(&psp[0x50..0x53], &[0xCD, 0x21, 0xCB]);
        assert_eq!(psp[0x80], 7);
        assert_eq!(&psp[0x81..0x88], b" /C DIR");
        assert_eq!(psp[0x88], 0x0D);
    }

    #[test]
    fn int21_version_print_files_memory_and_terminate() {
        let mut vdm = NtVdm::new();
        vdm.install_psp(&PspConfig::default());

        // AH=30h: Get DOS version (5.00).
        let mut regs = DosRegisters { ax: 0x3000, ..Default::default() };
        vdm.dispatch_int21(&mut regs);
        assert!(!regs.carry());
        assert_eq!(regs.al(), 5);
        assert_eq!(regs.ah(), 0);

        // AH=09h: Print '$'-terminated string.
        vdm.write_mem(0x0200, 0x0000, b"HELLO NTVDM!$");
        regs = DosRegisters { ax: 0x0900, ds: 0x0200, dx: 0x0000, ..Default::default() };
        vdm.dispatch_int21(&mut regs);
        assert_eq!(vdm.stdout, b"HELLO NTVDM!");

        // AH=3Ch create, AH=40h write, AH=42h rewind, AH=3Fh read, AH=3Eh close.
        vdm.write_mem(0x0200, 0x0100, b"C:\\TEST.TXT\0");
        regs = DosRegisters { ax: 0x3C00, ds: 0x0200, dx: 0x0100, ..Default::default() };
        vdm.dispatch_int21(&mut regs);
        assert!(!regs.carry());
        let handle = regs.ax;

        vdm.write_mem(0x0200, 0x0200, b"vibeOS DOS");
        regs = DosRegisters {
            ax: 0x4000,
            bx: handle,
            cx: 10,
            ds: 0x0200,
            dx: 0x0200,
            ..Default::default()
        };
        vdm.dispatch_int21(&mut regs);
        assert!(!regs.carry());
        assert_eq!(regs.ax, 10);

        // Seek to start (AL=0, CX:DX=0).
        regs = DosRegisters { ax: 0x4200, bx: handle, ..Default::default() };
        vdm.dispatch_int21(&mut regs);
        assert!(!regs.carry());

        // Read back into 0x0200:0x0300.
        regs = DosRegisters {
            ax: 0x3F00,
            bx: handle,
            cx: 10,
            ds: 0x0200,
            dx: 0x0300,
            ..Default::default()
        };
        vdm.dispatch_int21(&mut regs);
        assert!(!regs.carry());
        assert_eq!(regs.ax, 10);
        assert_eq!(vdm.read_mem(0x0200, 0x0300, 10), b"vibeOS DOS");

        // Close handle.
        regs = DosRegisters { ax: 0x3E00, bx: handle, ..Default::default() };
        vdm.dispatch_int21(&mut regs);
        assert!(!regs.carry());

        // AH=48h alloc + AH=49h free.
        regs = DosRegisters { ax: 0x4800, bx: 32, ..Default::default() };
        vdm.dispatch_int21(&mut regs);
        assert!(!regs.carry());
        let seg = regs.ax;
        regs = DosRegisters { ax: 0x4900, es: seg, ..Default::default() };
        vdm.dispatch_int21(&mut regs);
        assert!(!regs.carry());

        // AH=4Ch terminate with code 42.
        regs = DosRegisters { ax: 0x4C2A, ..Default::default() };
        vdm.dispatch_int21(&mut regs);
        assert!(vdm.terminated);
        assert_eq!(vdm.exit_code, 42);
    }

    #[test]
    fn dpmi_ldt_descriptors_and_extended_memory_blocks() {
        let mut vdm = NtVdm::new();

        // 0x0000: Allocate 2 contiguous LDT descriptors.
        let mut regs = DosRegisters { ax: 0x0000, cx: 2, ..Default::default() };
        vdm.dispatch_int31(&mut regs);
        assert!(!regs.carry());
        let sel = regs.ax;

        // 0x0007: Set base = 0x0020_1000, 0x0008: Set limit = 0x0000_FFFF.
        regs = DosRegisters {
            ax: 0x0007,
            bx: sel,
            cx: 0x0020,
            dx: 0x1000,
            ..Default::default()
        };
        vdm.dispatch_int31(&mut regs);
        assert!(!regs.carry());

        regs = DosRegisters {
            ax: 0x0008,
            bx: sel,
            cx: 0x0000,
            dx: 0xFFFF,
            ..Default::default()
        };
        vdm.dispatch_int31(&mut regs);
        assert!(!regs.carry());

        let desc = vdm.dpmi.descriptor(sel).expect("descriptor");
        assert_eq!(desc.base, 0x0020_1000);
        assert_eq!(desc.limit, 0x0000_FFFF);

        // 0x0501: Allocate 64 KiB extended memory block.
        let initial_free = vdm.dpmi.free_extended_bytes();
        regs = DosRegisters { ax: 0x0501, bx: 0x0001, cx: 0x0000, ..Default::default() };
        vdm.dispatch_int31(&mut regs);
        assert!(!regs.carry());
        let addr = ((regs.bx as u32) << 16) | (regs.cx as u32);
        let handle = ((regs.si as u32) << 16) | (regs.di as u32);
        assert!(addr >= 0x0010_0000);
        assert_eq!(vdm.dpmi.free_extended_bytes(), initial_free - 65_536);

        // 0x0502: Free extended memory block.
        regs = DosRegisters {
            ax: 0x0502,
            si: (handle >> 16) as u16,
            di: (handle & 0xFFFF) as u16,
            ..Default::default()
        };
        vdm.dispatch_int31(&mut regs);
        assert!(!regs.carry());
        assert_eq!(vdm.dpmi.free_extended_bytes(), initial_free);

        // 0x0001: Free LDT descriptor.
        regs = DosRegisters { ax: 0x0001, bx: sel, ..Default::default() };
        vdm.dispatch_int31(&mut regs);
        assert!(!regs.carry());
        assert!(vdm.dpmi.descriptor(sel).is_none());
    }
}
