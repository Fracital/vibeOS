//! Physical frame allocator: one bit per 4 KiB frame up to the highest usable address. The
//! bitmap itself lives in the first usable region below 4 GiB that is big enough, reached
//! through the direct map.

use super::paging::phys_to_virt;
use crate::boot::BootInfo;
use crate::sync::IrqLock;

pub const FRAME: u64 = 4096;

struct Bitmap {
    bits: *mut u64,
    nframes: u64,
    free: u64,
    hint: u64,
}
unsafe impl Send for Bitmap {}

static FRAMES: IrqLock<Bitmap> = IrqLock::new(Bitmap { bits: core::ptr::null_mut(), nframes: 0, free: 0, hint: 0 });

pub struct PhysStats {
    pub total_usable: u64,
    pub free: u64,
    pub max_phys: u64,
}

fn overlaps(a0: u64, a1: u64, b0: u64, b1: u64) -> bool {
    a0 < b1 && b0 < a1
}

impl Bitmap {
    fn set(&mut self, f: u64) {
        unsafe { *self.bits.add((f / 64) as usize) |= 1 << (f % 64) };
    }
    fn clear(&mut self, f: u64) {
        unsafe { *self.bits.add((f / 64) as usize) &= !(1 << (f % 64)) };
    }
    fn test(&self, f: u64) -> bool {
        unsafe { *self.bits.add((f / 64) as usize) & (1 << (f % 64)) != 0 }
    }
}

/// `reserved` lists physical ranges [start, end) that must never be handed out (the kernel
/// image and anything else still in use). Frames below 1 MiB are kept back too: the AP
/// trampoline, BIOS data and EBDA live there.
pub fn init(bi: &BootInfo, reserved: &[(u64, u64)]) -> PhysStats {
    let mut max_phys = 0u64;
    let mut total = 0u64;
    for r in &bi.regions[..bi.nregions] {
        if r.kind == 1 {
            max_phys = max_phys.max(r.base + r.len);
            total += r.len;
        }
    }
    let nframes = max_phys.div_ceil(FRAME);
    let words = nframes.div_ceil(64);
    let bytes = (words * 8).div_ceil(FRAME) * FRAME;

    // where the bitmap goes: first usable, page aligned stretch above 1 MiB and below 4 GiB
    let mut place = 0u64;
    'outer: for r in &bi.regions[..bi.nregions] {
        if r.kind != 1 {
            continue;
        }
        let mut start = (r.base.max(0x10_0000) + FRAME - 1) & !(FRAME - 1);
        let end = (r.base + r.len) & !(FRAME - 1);
        while start + bytes <= end && start + bytes <= 0x1_0000_0000 {
            if reserved.iter().all(|&(a, b)| !overlaps(start, start + bytes, a, b)) {
                place = start;
                break 'outer;
            }
            start += FRAME;
        }
    }
    assert!(place != 0, "no room for the frame bitmap");

    let mut bm = FRAMES.lock();
    bm.bits = phys_to_virt(place) as *mut u64;
    bm.nframes = nframes;
    unsafe { core::ptr::write_bytes(bm.bits, 0xFF, words as usize) };
    for r in &bi.regions[..bi.nregions] {
        if r.kind != 1 {
            continue;
        }
        let s = (r.base + FRAME - 1) / FRAME;
        let e = (r.base + r.len) / FRAME;
        for f in s..e {
            bm.clear(f);
        }
    }
    // later regions of a sloppy map may mark usable frames as reserved: honor the strictest
    for r in &bi.regions[..bi.nregions] {
        if r.kind == 1 {
            continue;
        }
        let s = r.base / FRAME;
        let e = (r.base + r.len).div_ceil(FRAME).min(nframes);
        for f in s..e {
            bm.set(f);
        }
    }
    let mut mark = |a: u64, b: u64| {
        let s = a / FRAME;
        let e = b.div_ceil(FRAME).min(nframes);
        for f in s..e {
            bm.set(f);
        }
    };
    mark(0, 0x10_0000);
    mark(place, place + bytes);
    for &(a, b) in reserved {
        mark(a, b);
    }
    let mut free = 0;
    for f in 0..nframes {
        if !bm.test(f) {
            free += 1;
        }
    }
    bm.free = free;
    bm.hint = 0x10_0000 / FRAME;
    PhysStats { total_usable: total, free: free * FRAME, max_phys }
}

/// A zeroed frame, or None when memory is exhausted.
pub fn alloc_zeroed() -> Option<u64> {
    let f = alloc()?;
    unsafe { core::ptr::write_bytes(phys_to_virt(f) as *mut u8, 0, FRAME as usize) };
    Some(f)
}

pub fn alloc() -> Option<u64> {
    let mut bm = FRAMES.lock();
    let n = bm.nframes;
    let start = bm.hint;
    for i in 0..n {
        let f = (start + i) % n;
        if f < 256 {
            continue;
        }
        if !bm.test(f) {
            bm.set(f);
            bm.free -= 1;
            bm.hint = f + 1;
            return Some(f * FRAME);
        }
    }
    None
}

pub fn free_bytes() -> u64 {
    FRAMES.lock().free * FRAME
}
