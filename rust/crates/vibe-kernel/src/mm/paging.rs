//! 4-level paging. Layout of the kernel address space:
//!
//!   0xffff_8000_0000_0000  direct map of physical memory (HHDM), 2 MiB pages, no execute
//!   0xffff_c000_0000_0000  kernel heap, 4 KiB pages
//!   0xffff_ffff_8000_0000  kernel image, 4 KiB pages: text RX, rodata R, data and bss RW
//!
//! The bootstrap tables from `_start32` or the UEFI loader also map the low 4 GiB at the
//! same direct-map address, so `phys_to_virt` works from the first instruction on.
//! `init` replaces them with tables that have no identity map and per-section permissions.

use super::phys;
use crate::arch;
use crate::boot::{self, BootInfo, sym_addr};
use core::sync::atomic::{AtomicU64, Ordering};

pub const HHDM: u64 = 0xffff_8000_0000_0000;
pub const HEAP_BASE: u64 = 0xffff_c000_0000_0000;

pub const P: u64 = 1;
pub const W: u64 = 1 << 1;
pub const PS: u64 = 1 << 7;
pub const G: u64 = 1 << 8;
const ADDR: u64 = 0x000f_ffff_ffff_f000;

static NX: AtomicU64 = AtomicU64::new(0);
static KERNEL_PML4: AtomicU64 = AtomicU64::new(0);

#[inline]
pub fn phys_to_virt(p: u64) -> u64 {
    p + HHDM
}

pub fn nx() -> u64 {
    NX.load(Ordering::Relaxed)
}

pub fn kernel_pml4() -> u64 {
    KERNEL_PML4.load(Ordering::Relaxed)
}

fn table(p: u64) -> &'static mut [u64; 512] {
    unsafe { &mut *(phys_to_virt(p) as *mut [u64; 512]) }
}

fn next(t: &mut [u64; 512], i: usize) -> u64 {
    if t[i] & P == 0 {
        let f = phys::alloc_zeroed().expect("out of memory for page tables");
        t[i] = f | P | W;
    }
    assert!(t[i] & PS == 0, "huge page in the way of a 4 KiB mapping");
    t[i] & ADDR
}

fn idx(v: u64, level: u32) -> usize {
    ((v >> (12 + 9 * level)) & 0x1FF) as usize
}

pub fn map_4k(pml4: u64, virt: u64, phys_addr: u64, flags: u64) {
    let l3 = next(table(pml4), idx(virt, 3));
    let l2 = next(table(l3), idx(virt, 2));
    let l1 = next(table(l2), idx(virt, 1));
    table(l1)[idx(virt, 0)] = (phys_addr & ADDR) | flags | P;
}

pub fn map_2m(pml4: u64, virt: u64, phys_addr: u64, flags: u64) {
    let l3 = next(table(pml4), idx(virt, 3));
    let l2 = next(table(l3), idx(virt, 2));
    table(l2)[idx(virt, 1)] = (phys_addr & ADDR) | flags | P | PS;
}

pub fn unmap_4k(pml4: u64, virt: u64) {
    let t4 = table(pml4);
    if t4[idx(virt, 3)] & P == 0 {
        return;
    }
    let t3 = table(t4[idx(virt, 3)] & ADDR);
    if t3[idx(virt, 2)] & P == 0 {
        return;
    }
    let t2 = table(t3[idx(virt, 2)] & ADDR);
    if t2[idx(virt, 1)] & P == 0 || t2[idx(virt, 1)] & PS != 0 {
        return;
    }
    let t1 = table(t2[idx(virt, 1)] & ADDR);
    t1[idx(virt, 0)] = 0;
    unsafe { arch::invlpg(virt) };
}

/// Physical address behind `virt` in the current tables, if mapped.
pub fn translate(virt: u64) -> Option<u64> {
    let mut t = arch::read_cr3() & ADDR;
    for level in (1..=3).rev() {
        let e = table(t)[idx(virt, level)];
        if e & P == 0 {
            return None;
        }
        if level < 3 && e & PS != 0 {
            let size = 1u64 << (12 + 9 * level);
            return Some((e & ADDR & !(size - 1)) | (virt & (size - 1)));
        }
        if level == 3 && e & PS != 0 {
            return Some((e & ADDR & !0x3FFF_FFFF) | (virt & 0x3FFF_FFFF));
        }
        t = e & ADDR;
    }
    let e = table(t)[idx(virt, 0)];
    if e & P == 0 { None } else { Some((e & ADDR) | (virt & 0xFFF)) }
}

pub struct PagingStats {
    pub hhdm_bytes: u64,
    pub kernel_pages: u64,
    pub nx: bool,
    pub pml4: u64,
}

pub fn init(bi: &BootInfo, max_phys: u64) -> PagingStats {
    let (_, _, _, edx) = arch::cpuid(0x8000_0001, 0);
    if edx & (1 << 20) != 0 {
        unsafe { arch::wrmsr(0xC000_0080, arch::rdmsr(0xC000_0080) | (1 << 11)) };
        NX.store(1 << 63, Ordering::Relaxed);
    }
    let nx = nx();
    let pml4 = phys::alloc_zeroed().expect("no frame for the PML4");

    // direct map: all of RAM, and at least the low 4 GiB where firmware puts MMIO (LAPIC,
    // IOAPIC, framebuffers)
    let hhdm_end = (max_phys.max(0x1_0000_0000) + 0x3FFF_FFFF) & !0x3FFF_FFFF;
    let mut p = 0;
    while p < hhdm_end {
        map_2m(pml4, HHDM + p, p, W | G | nx);
        p += 0x20_0000;
    }

    let mut pages = 0;
    let mut map_range = |s: &u8, e: &u8, flags: u64| {
        let mut v = sym_addr(s) & !0xFFF;
        let end = (sym_addr(e) + 0xFFF) & !0xFFF;
        while v < end {
            map_4k(pml4, v, bi.kernel_phys(v), flags | G);
            v += 4096;
            pages += 1;
        }
    };
    unsafe {
        map_range(&boot::__text_start, &boot::__text_end, 0);
        map_range(&boot::__rodata_start, &boot::__rodata_end, nx);
        map_range(&boot::__data_start, &boot::__data_end, W | nx);
    }

    unsafe {
        arch::write_cr4(arch::read_cr4() | (1 << 7));
        arch::write_cr0(arch::read_cr0() | (1 << 16));
        arch::write_cr3(pml4);
    }
    KERNEL_PML4.store(pml4, Ordering::Relaxed);
    PagingStats { hhdm_bytes: hhdm_end, kernel_pages: pages, nx: nx != 0, pml4 }
}
