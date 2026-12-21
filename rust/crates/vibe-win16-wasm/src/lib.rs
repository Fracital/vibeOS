//! Standalone zero-import `no_std` Rust/WASM Win16 LDT/selector & allocator core
//! for `src/nt/win16/win16Hle.ts`.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const WIN16_VERSION: u32 = 1;
pub const MAX_SELECTORS: usize = 256;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct SelectorDesc {
    pub in_use: u32,
    pub base: u32,
    pub limit: u32,
    pub flags: u32,
}

static mut LDT: [SelectorDesc; MAX_SELECTORS] = [SelectorDesc { in_use: 0, base: 0, limit: 0, flags: 0 }; MAX_SELECTORS];
static mut ARENA_PTR: u32 = 0x0020_0000;

#[inline]
fn sel_to_idx(sel: u32) -> Option<usize> {
    let idx = (sel >> 3) as usize;
    if idx < MAX_SELECTORS { Some(idx) } else { None }
}

#[unsafe(no_mangle)] pub extern "C" fn win16_version() -> u32 { WIN16_VERSION }

#[unsafe(no_mangle)]
pub extern "C" fn win16_reset() {
    unsafe {
        let ldt = &mut *core::ptr::addr_of_mut!(LDT);
        for d in ldt.iter_mut() { *d = SelectorDesc::default(); }
        ARENA_PTR = 0x0020_0000;
    }
}

/// Allocates a new Win16 LDT selector (`(idx << 3) | 0x07`) covering `[base, base+size)`.
#[unsafe(no_mangle)]
pub extern "C" fn win16_alloc_selector(base: u32, size: u32, flags: u32) -> u32 {
    unsafe {
        let ldt = &mut *core::ptr::addr_of_mut!(LDT);
        for i in 1..MAX_SELECTORS {
            if ldt[i].in_use == 0 {
                let limit = size.saturating_sub(1);
                ldt[i] = SelectorDesc { in_use: 1, base, limit, flags };
                return ((i as u32) << 3) | 0x07;
            }
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_free_selector(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let ldt = &mut *core::ptr::addr_of_mut!(LDT);
            if ldt[i].in_use != 0 {
                ldt[i] = SelectorDesc::default();
                return 1;
            }
        }
    }
    0
}

/// Converts a 16:16 far pointer `(sel, off)` to a 32-bit linear address (returns `0` if invalid/OOB).
#[unsafe(no_mangle)]
pub extern "C" fn win16_far_to_linear(sel: u32, off: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let d = (*core::ptr::addr_of!(LDT))[i];
            if d.in_use != 0 && off <= d.limit {
                return d.base.wrapping_add(off);
            }
        }
    }
    0
}

/// Bump-allocates a 16-byte-aligned global block and returns its Win16 selector handle.
#[unsafe(no_mangle)]
pub extern "C" fn win16_global_alloc(size: u32, flags: u32) -> u32 {
    let aligned = (size.max(1).wrapping_add(15)) & !15;
    let base = unsafe {
        let b = ARENA_PTR;
        ARENA_PTR = ARENA_PTR.wrapping_add(aligned);
        b
    };
    win16_alloc_selector(base, aligned, flags)
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_selector_base(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe { return (*core::ptr::addr_of!(LDT))[i].base; }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_selector_limit(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe { return (*core::ptr::addr_of!(LDT))[i].limit; }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selectors_and_far_ptr() {
        win16_reset();
        let s = win16_global_alloc(100, 0x02);
        assert_ne!(s, 0);
        let base = win16_selector_base(s);
        assert_eq!(win16_far_to_linear(s, 16), base + 16);
        assert_eq!(win16_far_to_linear(s, 200), 0);
        assert_eq!(win16_free_selector(s), 1);
        assert_eq!(win16_far_to_linear(s, 0), 0);
    }
}
