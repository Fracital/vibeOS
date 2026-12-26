//! Standalone zero-import `no_std` Rust/WASM Win16 LDT/selector, Global/Local heap,
//! Atom table, Win3.1 ordinal import resolver, thunk dispatch, and LZExpand core
//! grounded directly in the Windows 3.1 source tree (`/home/dev/src/NT3.1/WIN31/WIN31/`):
//! - `CORE/KERNEL/2GALLOC.ASM` / `3GALLOC.ASM` (GlobalAlloc/ReAlloc/Free/Lock/Unlock/Compact)
//! - `CORE/KERNEL/LALLOC.ASM` (LocalInit/Alloc/ReAlloc/Free/Lock/Unlock/Compact)
//! - `CORE/KERNEL/ATOM.ASM` (MAXINTATOM = 0xC000, PRIME = 37, case-insensitive refcounted atoms)
//! - 9 real `.DEF` export tables (KERNEL, USER, GDI, KEYBOARD, SYSTEM, SOUND, SHELL, COMMDLG, DDEML)
//! - `CORE/LZ/LIBS/HEADER.H` & `CORE/LZ/LIBS/LZCOMMON.H` (SZDD ALG_FIRST 'A' / ALG_LZ 'B')

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub mod ordinals;

pub const WIN16_VERSION: u32 = 1;
pub const WIN16_ABI_VERSION: u32 = 2;
pub const MAX_SELECTORS: usize = 256;

// GlobalAlloc / LocalAlloc flags (Win3.1 WINDOWS.H)
pub const GMEM_FIXED: u32 = 0x0000;
pub const GMEM_MOVEABLE: u32 = 0x0002;
pub const GMEM_ZEROINIT: u32 = 0x0040;
pub const GMEM_DISCARDABLE: u32 = 0x0100;
pub const GMEM_LOCKCOUNT: u32 = 0x00FF;
pub const GMEM_DISCARDED: u32 = 0x4000;

pub const LMEM_FIXED: u32 = 0x0000;
pub const LMEM_MOVEABLE: u32 = 0x0002;
pub const LMEM_ZEROINIT: u32 = 0x0040;
pub const LMEM_DISCARDABLE: u32 = 0x0F00;
pub const LMEM_LOCKCOUNT: u32 = 0x00FF;

// Win3.1 CORE/KERNEL/ATOM.ASM constants
pub const MAX_INT_ATOM: u32 = 0xC000;
pub const DEFAULT_ATOM_PRIME: usize = 37;
pub const MAX_ATOM_BUCKETS: usize = 64;
pub const MAX_ATOMS: usize = 256;
pub const ATOM_STR_POOL_CAP: usize = 8192;
pub const MAX_ATOM_NAME_LEN: usize = 255;

// Global heap arena layout (virtual Win16 linear addresses)
pub const GLOBAL_ARENA_START: u32 = 0x0020_0000;
pub const GLOBAL_ARENA_LIMIT: u32 = 0x0100_0000; // 14 MiB virtual span
pub const MAX_FREE_BLOCKS: usize = 256;

// Local heap arena (64 KiB real segment backing in linear memory)
pub const LOCAL_HEAP_CAP: usize = 65536;
pub const MAX_LOCAL_BLOCKS: usize = 256;

// Shared string I/O scratch buffer
pub const STR_BUF_CAP: usize = 512;

// O(1) thunk dispatch table: up to 9 modules * 640 ordinals (covers max ordinal 532 in USER.DEF)
pub const THUNK_ORDINAL_CAP: usize = 640;

// LZExpand SZDD ring buffer (Win3.1 CORE/LZ/LIBS/HEADER.H + LZCOMMON.H)
pub const SZDD_SIG: [u8; 8] = [0x53, 0x5A, 0x44, 0x44, 0x88, 0xF0, 0x27, 0x33];
pub const LZ_RING_LEN: usize = 4096;
pub const LZ_FIRST_MAX_MATCH: usize = 16; // ALG_FIRST ('A')
pub const LZ_MAX_MATCH: usize = 18; // ALG_LZ ('B')
pub const LZ_BUF_CLEAR_BYTE: u8 = b' ';
pub const LZ_IN_CAP: usize = 65536;
pub const LZ_OUT_CAP: usize = 131072;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct SelectorDesc {
    pub in_use: u32,
    pub base: u32,
    pub limit: u32,
    pub flags: u32,
    pub lock_count: u16,
    pub alloc_size: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct FreeSpan {
    base: u32,
    size: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct LocalBlock {
    in_use: u8,
    lock_count: u8,
    flags: u16,
    offset: u16,
    size: u16,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct AtomSlot {
    in_use: u8,
    name_len: u8,
    usage: u16,
    name_off: u16,
    next: u16, // 0xFFFF = end of bucket chain
}

#[derive(Clone, Copy)]
struct AtomTable {
    prime: usize,
    buckets: [u16; MAX_ATOM_BUCKETS],
    slots: [AtomSlot; MAX_ATOMS],
    pool: [u8; ATOM_STR_POOL_CAP],
    pool_used: usize,
}

impl AtomTable {
    const fn empty() -> Self {
        Self {
            prime: DEFAULT_ATOM_PRIME,
            buckets: [0xFFFF; MAX_ATOM_BUCKETS],
            slots: [AtomSlot { in_use: 0, name_len: 0, usage: 0, name_off: 0, next: 0xFFFF }; MAX_ATOMS],
            pool: [0; ATOM_STR_POOL_CAP],
            pool_used: 0,
        }
    }

    fn reset(&mut self, prime: usize) {
        let p = if prime == 0 {
            DEFAULT_ATOM_PRIME
        } else if prime > MAX_ATOM_BUCKETS {
            MAX_ATOM_BUCKETS
        } else {
            prime
        };
        self.prime = p;
        for b in self.buckets.iter_mut() {
            *b = 0xFFFF;
        }
        for s in self.slots.iter_mut() {
            s.in_use = 0;
            s.name_len = 0;
            s.usage = 0;
            s.name_off = 0;
            s.next = 0xFFFF;
        }
        self.pool_used = 0;
    }

    #[inline]
    fn upper(b: u8) -> u8 {
        if b >= b'a' && b <= b'z' { b - 32 } else { b }
    }

    #[inline]
    fn hash(&self, name: &[u8]) -> usize {
        let mut h: u32 = 0;
        let mut i = 0;
        while i < name.len() {
            h = h.rotate_left(1).wrapping_add(Self::upper(name[i]) as u32);
            i += 1;
        }
        (h as usize) % self.prime
    }

    #[inline]
    fn eq_ci(a: &[u8], b: &[u8]) -> bool {
        if a.len() != b.len() {
            return false;
        }
        let mut i = 0;
        while i < a.len() {
            if Self::upper(a[i]) != Self::upper(b[i]) {
                return false;
            }
            i += 1;
        }
        true
    }

    /// Parses `#1234` integer atom syntax (Win3.1 `ATOM.ASM` `IntAtom`).
    fn parse_int_atom(name: &[u8]) -> Option<u32> {
        if name.len() < 2 || name[0] != b'#' {
            return None;
        }
        let mut val: u32 = 0;
        let mut i = 1;
        while i < name.len() {
            let c = name[i];
            if c < b'0' || c > b'9' {
                return None;
            }
            val = val.wrapping_mul(10).wrapping_add((c - b'0') as u32);
            if val >= MAX_INT_ATOM {
                return None;
            }
            i += 1;
        }
        if val == 0 { None } else { Some(val) }
    }

    fn find(&self, name: &[u8]) -> u32 {
        if name.is_empty() || name.len() > MAX_ATOM_NAME_LEN {
            return 0;
        }
        if let Some(int_atom) = Self::parse_int_atom(name) {
            return int_atom;
        }
        let b = self.hash(name);
        let mut cur = self.buckets[b];
        while cur != 0xFFFF {
            let idx = cur as usize;
            let slot = self.slots[idx];
            if slot.in_use != 0 && slot.name_len as usize == name.len() {
                let start = slot.name_off as usize;
                let existing = &self.pool[start..start + slot.name_len as usize];
                if Self::eq_ci(existing, name) {
                    return MAX_INT_ATOM + idx as u32;
                }
            }
            cur = slot.next;
        }
        0
    }

    fn add(&mut self, name: &[u8]) -> u32 {
        if name.is_empty() || name.len() > MAX_ATOM_NAME_LEN {
            return 0;
        }
        if let Some(int_atom) = Self::parse_int_atom(name) {
            return int_atom;
        }
        let b = self.hash(name);
        let mut cur = self.buckets[b];
        while cur != 0xFFFF {
            let idx = cur as usize;
            let slot = self.slots[idx];
            if slot.in_use != 0 && slot.name_len as usize == name.len() {
                let start = slot.name_off as usize;
                let existing = &self.pool[start..start + slot.name_len as usize];
                if Self::eq_ci(existing, name) {
                    self.slots[idx].usage = self.slots[idx].usage.saturating_add(1);
                    return MAX_INT_ATOM + idx as u32;
                }
            }
            cur = slot.next;
        }
        // Need new slot
        if self.pool_used + name.len() > ATOM_STR_POOL_CAP {
            return 0;
        }
        let mut free_idx = None;
        let mut i = 0;
        while i < MAX_ATOMS {
            if self.slots[i].in_use == 0 {
                free_idx = Some(i);
                break;
            }
            i += 1;
        }
        let idx = match free_idx {
            Some(v) => v,
            None => return 0,
        };
        let off = self.pool_used;
        self.pool[off..off + name.len()].copy_from_slice(name);
        self.pool_used += name.len();
        self.slots[idx] = AtomSlot {
            in_use: 1,
            name_len: name.len() as u8,
            usage: 1,
            name_off: off as u16,
            next: self.buckets[b],
        };
        self.buckets[b] = idx as u16;
        MAX_INT_ATOM + idx as u32
    }

    fn delete(&mut self, atom: u32) -> u32 {
        if atom == 0 || atom < MAX_INT_ATOM {
            return 0;
        }
        let idx = (atom - MAX_INT_ATOM) as usize;
        if idx >= MAX_ATOMS || self.slots[idx].in_use == 0 {
            return atom;
        }
        if self.slots[idx].usage > 1 {
            self.slots[idx].usage -= 1;
            return 0;
        }
        // Unlink from hash bucket
        let start = self.slots[idx].name_off as usize;
        let len = self.slots[idx].name_len as usize;
        let b = self.hash(&self.pool[start..start + len]);
        let mut prev: Option<usize> = None;
        let mut cur = self.buckets[b];
        while cur != 0xFFFF {
            let ci = cur as usize;
            if ci == idx {
                let next = self.slots[ci].next;
                match prev {
                    Some(pi) => self.slots[pi].next = next,
                    None => self.buckets[b] = next,
                }
                break;
            }
            prev = Some(ci);
            cur = self.slots[ci].next;
        }
        self.slots[idx].in_use = 0;
        self.slots[idx].usage = 0;
        self.slots[idx].next = 0xFFFF;
        0
    }

    fn get_name(&self, atom: u32, out: &mut [u8]) -> u32 {
        if atom == 0 || out.is_empty() {
            return 0;
        }
        if atom < MAX_INT_ATOM {
            // Format as "#<decimal>"
            let mut tmp = [0u8; 6];
            let mut v = atom;
            let mut n = 0usize;
            while v > 0 {
                tmp[n] = b'0' + (v % 10) as u8;
                v /= 10;
                n += 1;
            }
            if out.len() < 1 {
                return 0;
            }
            out[0] = b'#';
            let mut written = 1usize;
            while n > 0 && written < out.len() {
                n -= 1;
                out[written] = tmp[n];
                written += 1;
            }
            return written as u32;
        }
        let idx = (atom - MAX_INT_ATOM) as usize;
        if idx >= MAX_ATOMS || self.slots[idx].in_use == 0 {
            return 0;
        }
        let slot = self.slots[idx];
        let start = slot.name_off as usize;
        let copy_len = (slot.name_len as usize).min(out.len());
        out[..copy_len].copy_from_slice(&self.pool[start..start + copy_len]);
        copy_len as u32
    }
}

static mut LDT: [SelectorDesc; MAX_SELECTORS] = [SelectorDesc {
    in_use: 0,
    base: 0,
    limit: 0,
    flags: 0,
    lock_count: 0,
    alloc_size: 0,
}; MAX_SELECTORS];

static mut ARENA_PTR: u32 = GLOBAL_ARENA_START;
static mut GLOBAL_FREE: [FreeSpan; MAX_FREE_BLOCKS] = [FreeSpan { base: 0, size: 0 }; MAX_FREE_BLOCKS];
static mut GLOBAL_FREE_COUNT: usize = 0;

static mut LOCAL_HEAP: [u8; LOCAL_HEAP_CAP] = [0; LOCAL_HEAP_CAP];
static mut LOCAL_HEAP_SIZE: u32 = 0;
static mut LOCAL_PTR: u32 = 16;
static mut LOCAL_BLOCKS: [LocalBlock; MAX_LOCAL_BLOCKS] = [LocalBlock {
    in_use: 0,
    lock_count: 0,
    flags: 0,
    offset: 0,
    size: 0,
}; MAX_LOCAL_BLOCKS];

static mut LOCAL_ATOMS: AtomTable = AtomTable::empty();
static mut GLOBAL_ATOMS: AtomTable = AtomTable::empty();
static mut STR_BUF: [u8; STR_BUF_CAP] = [0; STR_BUF_CAP];

static mut THUNK_TABLE: [u32; ordinals::MOD_COUNT * THUNK_ORDINAL_CAP] =
    [0; ordinals::MOD_COUNT * THUNK_ORDINAL_CAP];

static mut LZ_IN_BUF: [u8; LZ_IN_CAP] = [0; LZ_IN_CAP];
static mut LZ_OUT_BUF: [u8; LZ_OUT_CAP] = [0; LZ_OUT_CAP];
static mut LZ_RING: [u8; LZ_RING_LEN] = [LZ_BUF_CLEAR_BYTE; LZ_RING_LEN];

#[inline]
fn sel_to_idx(sel: u32) -> Option<usize> {
    let idx = (sel >> 3) as usize;
    if idx > 0 && idx < MAX_SELECTORS { Some(idx) } else { None }
}

#[inline]
fn align16(n: u32) -> u32 {
    (n.max(1).wrapping_add(15)) & !15
}

#[inline]
fn align4(n: u32) -> u32 {
    (n.max(1).wrapping_add(3)) & !3
}

fn free_list_insert_coalesce(base: u32, size: u32) {
    if size == 0 {
        return;
    }
    unsafe {
        let free = &mut *core::ptr::addr_of_mut!(GLOBAL_FREE);
        let count = &mut *core::ptr::addr_of_mut!(GLOBAL_FREE_COUNT);
        let mut new_base = base;
        let mut new_size = size;
        // Coalesce with any adjacent free spans
        let mut i = 0;
        while i < *count {
            let s = free[i];
            if s.base.wrapping_add(s.size) == new_base {
                new_base = s.base;
                new_size = new_size.wrapping_add(s.size);
                *count -= 1;
                free[i] = free[*count];
                i = 0;
                continue;
            }
            if new_base.wrapping_add(new_size) == s.base {
                new_size = new_size.wrapping_add(s.size);
                *count -= 1;
                free[i] = free[*count];
                i = 0;
                continue;
            }
            i += 1;
        }
        // Reclaim tail back into ARENA_PTR if contiguous
        let arena_ptr = &mut *core::ptr::addr_of_mut!(ARENA_PTR);
        if new_base.wrapping_add(new_size) == *arena_ptr {
            *arena_ptr = new_base;
            return;
        }
        if *count < MAX_FREE_BLOCKS {
            free[*count] = FreeSpan { base: new_base, size: new_size };
            *count += 1;
        }
    }
}

fn global_arena_alloc(aligned: u32) -> u32 {
    unsafe {
        let free = &mut *core::ptr::addr_of_mut!(GLOBAL_FREE);
        let count = &mut *core::ptr::addr_of_mut!(GLOBAL_FREE_COUNT);
        // Best-fit search across free spans
        let mut best_i: Option<usize> = None;
        let mut best_size = u32::MAX;
        for i in 0..*count {
            let sz = free[i].size;
            if sz >= aligned && sz < best_size {
                best_i = Some(i);
                best_size = sz;
                if sz == aligned {
                    break;
                }
            }
        }
        if let Some(i) = best_i {
            let span = free[i];
            if span.size == aligned {
                *count -= 1;
                free[i] = free[*count];
            } else {
                free[i] = FreeSpan {
                    base: span.base.wrapping_add(aligned),
                    size: span.size - aligned,
                };
            }
            return span.base;
        }
        let arena_ptr = &mut *core::ptr::addr_of_mut!(ARENA_PTR);
        if arena_ptr.saturating_add(aligned) > GLOBAL_ARENA_LIMIT {
            return 0;
        }
        let b = *arena_ptr;
        *arena_ptr = b.wrapping_add(aligned);
        b
    }
}

// ---------- Core versioning & reset ----------

#[unsafe(no_mangle)]
pub extern "C" fn win16_version() -> u32 {
    WIN16_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_abi_version() -> u32 {
    WIN16_ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_reset() {
    unsafe {
        let ldt = &mut *core::ptr::addr_of_mut!(LDT);
        for d in ldt.iter_mut() {
            *d = SelectorDesc::default();
        }
        ARENA_PTR = GLOBAL_ARENA_START;
        GLOBAL_FREE_COUNT = 0;
        LOCAL_HEAP_SIZE = 0;
        LOCAL_PTR = 16;
        let lb = &mut *core::ptr::addr_of_mut!(LOCAL_BLOCKS);
        for b in lb.iter_mut() {
            *b = LocalBlock::default();
        }
        (*core::ptr::addr_of_mut!(LOCAL_ATOMS)).reset(DEFAULT_ATOM_PRIME);
        (*core::ptr::addr_of_mut!(GLOBAL_ATOMS)).reset(DEFAULT_ATOM_PRIME);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_str_buf_ptr() -> u32 {
    core::ptr::addr_of_mut!(STR_BUF) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_str_buf_cap() -> u32 {
    STR_BUF_CAP as u32
}

// ---------- LDT / Selector management ----------

/// Allocates a new Win16 LDT selector (`(idx << 3) | 0x07`) covering `[base, base+size)`.
#[unsafe(no_mangle)]
pub extern "C" fn win16_alloc_selector(base: u32, size: u32, flags: u32) -> u32 {
    unsafe {
        let ldt = &mut *core::ptr::addr_of_mut!(LDT);
        for i in 1..MAX_SELECTORS {
            if ldt[i].in_use == 0 {
                let limit = size.saturating_sub(1);
                ldt[i] = SelectorDesc {
                    in_use: 1,
                    base,
                    limit,
                    flags,
                    lock_count: 0,
                    alloc_size: size,
                };
                return ((i as u32) << 3) | 0x07;
            }
        }
        0
    }
}

/// Allocates `count` contiguous LDT selectors (Win3.1 `KERNEL!AllocSelectorArray`, ord 206).
#[unsafe(no_mangle)]
pub extern "C" fn win16_alloc_selector_array(count: u32) -> u32 {
    let n = count as usize;
    if n == 0 || n >= MAX_SELECTORS {
        return 0;
    }
    unsafe {
        let ldt = &mut *core::ptr::addr_of_mut!(LDT);
        let mut run = 0usize;
        let mut start = 1usize;
        for i in 1..MAX_SELECTORS {
            if ldt[i].in_use == 0 {
                if run == 0 {
                    start = i;
                }
                run += 1;
                if run == n {
                    for j in start..start + n {
                        ldt[j] = SelectorDesc {
                            in_use: 1,
                            base: 0,
                            limit: 0,
                            flags: 0,
                            lock_count: 0,
                            alloc_size: 0,
                        };
                    }
                    return ((start as u32) << 3) | 0x07;
                }
            } else {
                run = 0;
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

#[unsafe(no_mangle)]
pub extern "C" fn win16_set_selector_base(sel: u32, base: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let ldt = &mut *core::ptr::addr_of_mut!(LDT);
            if ldt[i].in_use != 0 {
                ldt[i].base = base;
                return sel;
            }
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_set_selector_limit(sel: u32, limit: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let ldt = &mut *core::ptr::addr_of_mut!(LDT);
            if ldt[i].in_use != 0 {
                ldt[i].limit = limit;
                return 0;
            }
        }
    }
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_presto_chango_selector(src_sel: u32, dst_sel: u32) -> u32 {
    if let (Some(si), Some(di)) = (sel_to_idx(src_sel), sel_to_idx(dst_sel)) {
        unsafe {
            let ldt = &mut *core::ptr::addr_of_mut!(LDT);
            if ldt[si].in_use != 0 && ldt[di].in_use != 0 {
                ldt[di].base = ldt[si].base;
                ldt[di].limit = ldt[si].limit;
                ldt[di].flags = ldt[si].flags ^ 0x0008; // toggle code/data bit
                return dst_sel;
            }
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_selector_base(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            return (*core::ptr::addr_of!(LDT))[i].base;
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_selector_limit(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            return (*core::ptr::addr_of!(LDT))[i].limit;
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_selector_flags(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            return (*core::ptr::addr_of!(LDT))[i].flags;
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

/// Checks if `[sel:off, sel:off+len)` is invalid/OOB (Win3.1 `IsBadReadPtr`/`IsBadWritePtr`).
#[unsafe(no_mangle)]
pub extern "C" fn win16_is_bad_ptr(sel: u32, off: u32, len: u32) -> u32 {
    if len == 0 {
        return 0;
    }
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let d = (*core::ptr::addr_of!(LDT))[i];
            if d.in_use == 0 {
                return 1;
            }
            let end = match off.checked_add(len - 1) {
                Some(v) => v,
                None => return 1,
            };
            return if end <= d.limit { 0 } else { 1 };
        }
    }
    1
}

// ---------- Global Heap (GlobalAlloc/ReAlloc/Free/Lock/Unlock/Size/Flags/Compact) ----------

/// Allocates a 16-byte-aligned global block with free-list reuse and returns its Win16 selector.
#[unsafe(no_mangle)]
pub extern "C" fn win16_global_alloc(size: u32, flags: u32) -> u32 {
    let aligned = align16(size);
    let base = global_arena_alloc(aligned);
    if base == 0 {
        return 0;
    }
    win16_alloc_selector(base, aligned, flags & !GMEM_LOCKCOUNT)
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_free(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        let (base, size) = unsafe {
            let ldt = &mut *core::ptr::addr_of_mut!(LDT);
            if ldt[i].in_use == 0 {
                return sel;
            }
            let b = ldt[i].base;
            let sz = ldt[i].alloc_size;
            ldt[i] = SelectorDesc::default();
            (b, sz)
        };
        if base >= GLOBAL_ARENA_START && base < GLOBAL_ARENA_LIMIT && size > 0 {
            free_list_insert_coalesce(base, size);
        }
        return 0;
    }
    sel
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_realloc(sel: u32, new_size: u32, flags: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        let aligned = align16(new_size);
        let (old_base, old_size, old_flags, old_lock) = unsafe {
            let ldt = &*core::ptr::addr_of!(LDT);
            if ldt[i].in_use == 0 {
                return 0;
            }
            (ldt[i].base, ldt[i].alloc_size, ldt[i].flags, ldt[i].lock_count)
        };
        if aligned <= old_size {
            let rem = old_size - aligned;
            if rem > 0 && old_base >= GLOBAL_ARENA_START {
                free_list_insert_coalesce(old_base.wrapping_add(aligned), rem);
            }
            unsafe {
                let ldt = &mut *core::ptr::addr_of_mut!(LDT);
                ldt[i].alloc_size = aligned;
                ldt[i].limit = aligned.saturating_sub(1);
                if flags != 0 {
                    ldt[i].flags = flags & !GMEM_LOCKCOUNT;
                }
            }
            return sel;
        }
        let new_base = global_arena_alloc(aligned);
        if new_base == 0 {
            return 0;
        }
        if old_base >= GLOBAL_ARENA_START && old_size > 0 {
            free_list_insert_coalesce(old_base, old_size);
        }
        unsafe {
            let ldt = &mut *core::ptr::addr_of_mut!(LDT);
            ldt[i] = SelectorDesc {
                in_use: 1,
                base: new_base,
                limit: aligned.saturating_sub(1),
                flags: if flags != 0 { flags & !GMEM_LOCKCOUNT } else { old_flags },
                lock_count: old_lock,
                alloc_size: aligned,
            };
        }
        return sel;
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_lock(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let ldt = &mut *core::ptr::addr_of_mut!(LDT);
            if ldt[i].in_use != 0 {
                ldt[i].lock_count = ldt[i].lock_count.saturating_add(1).min(255);
                return ldt[i].base;
            }
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_unlock(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let ldt = &mut *core::ptr::addr_of_mut!(LDT);
            if ldt[i].in_use != 0 && ldt[i].lock_count > 0 {
                ldt[i].lock_count -= 1;
                return if ldt[i].lock_count > 0 { 1 } else { 0 };
            }
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_size(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let d = (*core::ptr::addr_of!(LDT))[i];
            if d.in_use != 0 {
                return d.alloc_size;
            }
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_flags(sel: u32) -> u32 {
    if let Some(i) = sel_to_idx(sel) {
        unsafe {
            let d = (*core::ptr::addr_of!(LDT))[i];
            if d.in_use != 0 {
                return (d.flags & !GMEM_LOCKCOUNT) | (d.lock_count as u32 & GMEM_LOCKCOUNT);
            }
        }
    }
    GMEM_DISCARDED
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_compact(_min_free: u32) -> u32 {
    unsafe {
        let mut largest = GLOBAL_ARENA_LIMIT.saturating_sub(ARENA_PTR);
        let free = &*core::ptr::addr_of!(GLOBAL_FREE);
        let count = *core::ptr::addr_of!(GLOBAL_FREE_COUNT);
        for i in 0..count {
            if free[i].size > largest {
                largest = free[i].size;
            }
        }
        largest
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_free_count() -> u32 {
    unsafe { *core::ptr::addr_of!(GLOBAL_FREE_COUNT) as u32 }
}

// ---------- Local Heap (LocalInit/Alloc/ReAlloc/Free/Lock/Unlock/Size/Flags/Compact) ----------

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_heap_ptr() -> u32 {
    core::ptr::addr_of_mut!(LOCAL_HEAP) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_init(start: u32, end: u32) -> u32 {
    let s = (start as usize).min(LOCAL_HEAP_CAP);
    let e = (end as usize).min(LOCAL_HEAP_CAP);
    if e <= s {
        return 0;
    }
    unsafe {
        LOCAL_HEAP_SIZE = e as u32;
        LOCAL_PTR = align4(s.max(16) as u32);
        let lb = &mut *core::ptr::addr_of_mut!(LOCAL_BLOCKS);
        for b in lb.iter_mut() {
            *b = LocalBlock::default();
        }
    }
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_alloc(flags: u32, size: u32) -> u32 {
    let aligned = align4(size);
    if aligned > 0xFFFF {
        return 0;
    }
    unsafe {
        if LOCAL_HEAP_SIZE == 0 {
            LOCAL_HEAP_SIZE = LOCAL_HEAP_CAP as u32;
            LOCAL_PTR = 16;
        }
        let lb = &mut *core::ptr::addr_of_mut!(LOCAL_BLOCKS);
        // Find free slot
        let mut slot_i = None;
        for i in 1..MAX_LOCAL_BLOCKS {
            if lb[i].in_use == 0 {
                slot_i = Some(i);
                break;
            }
        }
        let idx = match slot_i {
            Some(v) => v,
            None => return 0,
        };
        let off = LOCAL_PTR;
        if off.saturating_add(aligned) > LOCAL_HEAP_SIZE {
            return 0;
        }
        LOCAL_PTR = off.wrapping_add(aligned);
        if (flags & LMEM_ZEROINIT) != 0 {
            let heap = &mut *core::ptr::addr_of_mut!(LOCAL_HEAP);
            let mut k = off as usize;
            let end = k + aligned as usize;
            while k < end {
                heap[k] = 0;
                k += 1;
            }
        }
        lb[idx] = LocalBlock {
            in_use: 1,
            lock_count: 0,
            flags: (flags & !LMEM_LOCKCOUNT) as u16,
            offset: off as u16,
            size: aligned as u16,
        };
        off
    }
}

fn find_local_idx(handle: u32) -> Option<usize> {
    if handle == 0 || handle > 0xFFFF {
        return None;
    }
    let h = handle as u16;
    unsafe {
        let lb = &*core::ptr::addr_of!(LOCAL_BLOCKS);
        for i in 1..MAX_LOCAL_BLOCKS {
            if lb[i].in_use != 0 && lb[i].offset == h {
                return Some(i);
            }
        }
    }
    None
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_free(handle: u32) -> u32 {
    if let Some(i) = find_local_idx(handle) {
        unsafe {
            let lb = &mut *core::ptr::addr_of_mut!(LOCAL_BLOCKS);
            let b = lb[i];
            lb[i] = LocalBlock::default();
            if (b.offset as u32).wrapping_add(b.size as u32) == LOCAL_PTR {
                LOCAL_PTR = b.offset as u32;
            }
            return 0;
        }
    }
    handle
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_lock(handle: u32) -> u32 {
    if let Some(i) = find_local_idx(handle) {
        unsafe {
            let lb = &mut *core::ptr::addr_of_mut!(LOCAL_BLOCKS);
            lb[i].lock_count = lb[i].lock_count.saturating_add(1);
            return lb[i].offset as u32;
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_unlock(handle: u32) -> u32 {
    if let Some(i) = find_local_idx(handle) {
        unsafe {
            let lb = &mut *core::ptr::addr_of_mut!(LOCAL_BLOCKS);
            if lb[i].lock_count > 0 {
                lb[i].lock_count -= 1;
                return if lb[i].lock_count > 0 { 1 } else { 0 };
            }
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_size(handle: u32) -> u32 {
    if let Some(i) = find_local_idx(handle) {
        unsafe {
            return (*core::ptr::addr_of!(LOCAL_BLOCKS))[i].size as u32;
        }
    }
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_flags(handle: u32) -> u32 {
    if let Some(i) = find_local_idx(handle) {
        unsafe {
            let b = (*core::ptr::addr_of!(LOCAL_BLOCKS))[i];
            return (b.flags as u32 & !LMEM_LOCKCOUNT) | (b.lock_count as u32 & LMEM_LOCKCOUNT);
        }
    }
    0x4000
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_local_compact(_min_free: u32) -> u32 {
    unsafe {
        if LOCAL_HEAP_SIZE == 0 {
            LOCAL_HEAP_SIZE = LOCAL_HEAP_CAP as u32;
        }
        LOCAL_HEAP_SIZE.saturating_sub(LOCAL_PTR)
    }
}

// ---------- Local & Global Atom Tables (Win3.1 CORE/KERNEL/ATOM.ASM) ----------

#[inline]
unsafe fn read_str_buf(len: u32) -> &'static [u8] {
    let n = (len as usize).min(STR_BUF_CAP);
    unsafe { core::slice::from_raw_parts(core::ptr::addr_of!(STR_BUF) as *const u8, n) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_init_atom_table(size: u32) -> u32 {
    unsafe {
        (*core::ptr::addr_of_mut!(LOCAL_ATOMS)).reset(size as usize);
    }
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_add_atom(len: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(LOCAL_ATOMS)).add(read_str_buf(len)) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_find_atom(len: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(LOCAL_ATOMS)).find(read_str_buf(len)) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_delete_atom(atom: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(LOCAL_ATOMS)).delete(atom) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_get_atom_name(atom: u32, max_len: u32) -> u32 {
    let cap = (max_len as usize).min(STR_BUF_CAP);
    unsafe {
        let out = core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(STR_BUF) as *mut u8, cap);
        (*core::ptr::addr_of!(LOCAL_ATOMS)).get_name(atom, out)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_add_atom(len: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(GLOBAL_ATOMS)).add(read_str_buf(len)) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_find_atom(len: u32) -> u32 {
    unsafe { (*core::ptr::addr_of!(GLOBAL_ATOMS)).find(read_str_buf(len)) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_delete_atom(atom: u32) -> u32 {
    unsafe { (*core::ptr::addr_of_mut!(GLOBAL_ATOMS)).delete(atom) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_global_get_atom_name(atom: u32, max_len: u32) -> u32 {
    let cap = (max_len as usize).min(STR_BUF_CAP);
    unsafe {
        let out = core::slice::from_raw_parts_mut(core::ptr::addr_of_mut!(STR_BUF) as *mut u8, cap);
        (*core::ptr::addr_of!(GLOBAL_ATOMS)).get_name(atom, out)
    }
}

// ---------- Real Win3.1 Ordinal Import Resolution ----------

#[unsafe(no_mangle)]
pub extern "C" fn win16_ordinal_strings_ptr() -> u32 {
    ordinals::ORDINAL_STRINGS.as_ptr() as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_ordinal_strings_len() -> u32 {
    ordinals::ORDINAL_STRINGS.len() as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_module_id_from_buf(len: u32) -> u32 {
    unsafe { ordinals::module_id_from_ascii(read_str_buf(len)) }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_module_export_count(module_id: u32) -> u32 {
    ordinals::module_table(module_id).len() as u32
}

/// Returns packed `(name_off << 16) | name_len` into `ORDINAL_STRINGS`, or `0` if not found.
#[unsafe(no_mangle)]
pub extern "C" fn win16_resolve_ordinal(module_id: u32, ordinal: u32) -> u32 {
    ordinals::resolve_ordinal(module_id, ordinal)
}

/// Resolves ASCII export name in `STR_BUF[0..len]` to its Win3.1 ordinal, or `0`.
#[unsafe(no_mangle)]
pub extern "C" fn win16_resolve_name(module_id: u32, len: u32) -> u32 {
    unsafe { ordinals::resolve_name(module_id, read_str_buf(len)) }
}

// ---------- O(1) Win16 Thunk Dispatch Table ----------

#[unsafe(no_mangle)]
pub extern "C" fn win16_clear_thunks() {
    unsafe {
        let t = &mut *core::ptr::addr_of_mut!(THUNK_TABLE);
        for v in t.iter_mut() {
            *v = 0;
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_register_thunk(module_id: u32, ordinal: u32, target_id: u32) -> u32 {
    let m = module_id as usize;
    let o = ordinal as usize;
    if m >= ordinals::MOD_COUNT || o >= THUNK_ORDINAL_CAP {
        return 0;
    }
    unsafe {
        (*core::ptr::addr_of_mut!(THUNK_TABLE))[m * THUNK_ORDINAL_CAP + o] = target_id;
    }
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_dispatch_thunk(module_id: u32, ordinal: u32) -> u32 {
    let m = module_id as usize;
    let o = ordinal as usize;
    if m >= ordinals::MOD_COUNT || o >= THUNK_ORDINAL_CAP {
        return 0;
    }
    unsafe { (*core::ptr::addr_of!(THUNK_TABLE))[m * THUNK_ORDINAL_CAP + o] }
}

// ---------- LZExpand SZDD Decompressor (Win3.1 CORE/LZ) ----------

#[unsafe(no_mangle)]
pub extern "C" fn win16_lz_in_ptr() -> u32 {
    core::ptr::addr_of_mut!(LZ_IN_BUF) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_lz_in_cap() -> u32 {
    LZ_IN_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_lz_out_ptr() -> u32 {
    core::ptr::addr_of_mut!(LZ_OUT_BUF) as usize as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_lz_out_cap() -> u32 {
    LZ_OUT_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_lz_is_szdd(in_len: u32) -> u32 {
    let n = in_len as usize;
    if n < 14 || n > LZ_IN_CAP {
        return 0;
    }
    unsafe {
        let src = core::slice::from_raw_parts(core::ptr::addr_of!(LZ_IN_BUF) as *const u8, n);
        for i in 0..8 {
            if src[i] != SZDD_SIG[i] {
                return 0;
            }
        }
        1
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn win16_lz_expanded_size(in_len: u32) -> u32 {
    if win16_lz_is_szdd(in_len) == 0 {
        return 0;
    }
    unsafe {
        let src = core::slice::from_raw_parts(core::ptr::addr_of!(LZ_IN_BUF) as *const u8, 14);
        u32::from_le_bytes([src[10], src[11], src[12], src[13]])
    }
}

/// Decompresses an SZDD stream (`ALG_FIRST` 'A' or `ALG_LZ` 'B') from `LZ_IN_BUF` into `LZ_OUT_BUF`.
/// Returns number of bytes written, or `0xFFFF_FFFF` on invalid header/overflow.
#[unsafe(no_mangle)]
pub extern "C" fn win16_lz_decompress(in_len: u32) -> u32 {
    let n = in_len as usize;
    if win16_lz_is_szdd(in_len) == 0 {
        return u32::MAX;
    }
    unsafe {
        let src = core::slice::from_raw_parts(core::ptr::addr_of!(LZ_IN_BUF) as *const u8, n);
        let dst = &mut *core::ptr::addr_of_mut!(LZ_OUT_BUF);
        let ring = &mut *core::ptr::addr_of_mut!(LZ_RING);

        let alg = src[8];
        let max_match = match alg {
            b'A' => LZ_FIRST_MAX_MATCH,
            b'B' => LZ_MAX_MATCH,
            _ => return u32::MAX,
        };
        let expected = u32::from_le_bytes([src[10], src[11], src[12], src[13]]) as usize;
        if expected > LZ_OUT_CAP {
            return u32::MAX;
        }
        for b in ring.iter_mut() {
            *b = LZ_BUF_CLEAR_BYTE;
        }
        let mut rpos = LZ_RING_LEN - max_match;
        let mut ipos = 14usize;
        let mut opos = 0usize;
        let mut flags: u32 = 0;

        while ipos < n && opos < expected {
            flags >>= 1;
            if (flags & 0x100) == 0 {
                flags = (src[ipos] as u32) | 0xFF00;
                ipos += 1;
                if ipos >= n {
                    break;
                }
            }
            if (flags & 1) != 0 {
                let c = src[ipos];
                ipos += 1;
                dst[opos] = c;
                opos += 1;
                ring[rpos] = c;
                rpos = (rpos + 1) & (LZ_RING_LEN - 1);
            } else {
                if ipos + 1 >= n {
                    break;
                }
                let lo = src[ipos] as usize;
                let hi = src[ipos + 1] as usize;
                ipos += 2;
                let match_pos = lo | ((hi & 0xF0) << 4);
                let match_len = (hi & 0x0F) + 3;
                let mut k = 0;
                while k < match_len && opos < expected {
                    let c = ring[(match_pos + k) & (LZ_RING_LEN - 1)];
                    dst[opos] = c;
                    opos += 1;
                    ring[rpos] = c;
                    rpos = (rpos + 1) & (LZ_RING_LEN - 1);
                    k += 1;
                }
            }
        }
        opos as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set_str(s: &[u8]) {
        unsafe {
            let buf = &mut *core::ptr::addr_of_mut!(STR_BUF);
            buf[..s.len()].copy_from_slice(s);
        }
    }

    fn get_str(n: u32) -> Vec<u8> {
        unsafe {
            let buf = &*core::ptr::addr_of!(STR_BUF);
            buf[..n as usize].to_vec()
        }
    }

    #[test]
    fn selectors_and_far_ptr() {
        win16_reset();
        let s = win16_global_alloc(100, GMEM_MOVEABLE);
        assert_ne!(s, 0);
        let base = win16_selector_base(s);
        assert_eq!(win16_far_to_linear(s, 16), base + 16);
        assert_eq!(win16_far_to_linear(s, 200), 0);
        assert_eq!(win16_is_bad_ptr(s, 0, 112), 0);
        assert_eq!(win16_is_bad_ptr(s, 0, 113), 1);
        assert_eq!(win16_free_selector(s), 1);
        assert_eq!(win16_far_to_linear(s, 0), 0);
    }

    #[test]
    fn global_heap_coalesce_lock_realloc() {
        win16_reset();
        let a = win16_global_alloc(64, GMEM_MOVEABLE);
        let b = win16_global_alloc(64, GMEM_MOVEABLE);
        let ba = win16_selector_base(a);
        assert_eq!(win16_global_size(a), 64);
        assert_eq!(win16_global_lock(a), ba);
        assert_eq!(win16_global_lock(a), ba);
        assert_eq!(win16_global_flags(a) & GMEM_LOCKCOUNT, 2);
        assert_eq!(win16_global_unlock(a), 1);
        assert_eq!(win16_global_unlock(a), 0);

        // Freeing a puts it on the free list; freeing b coalesces tail back to ARENA_PTR.
        assert_eq!(win16_global_free(a), 0);
        assert_eq!(win16_global_free_count(), 1);
        assert_eq!(win16_global_free(b), 0);
        assert_eq!(win16_global_free_count(), 0);
    }

    #[test]
    fn local_heap_alloc_lock_free() {
        win16_reset();
        assert_eq!(win16_local_init(16, 4096), 1);
        let h = win16_local_alloc(LMEM_ZEROINIT, 33);
        assert_ne!(h, 0);
        assert_eq!(win16_local_size(h), 36);
        assert_eq!(win16_local_lock(h), h);
        assert_eq!(win16_local_flags(h) & LMEM_LOCKCOUNT, 1);
        assert_eq!(win16_local_unlock(h), 0);
        assert_eq!(win16_local_free(h), 0);
    }

    #[test]
    fn atom_table_semantics_match_win31() {
        win16_reset();
        win16_init_atom_table(37);
        set_str(b"HelloAtom");
        let a1 = win16_add_atom(9);
        assert!(a1 >= MAX_INT_ATOM);
        set_str(b"helloatom");
        assert_eq!(win16_find_atom(9), a1);
        assert_eq!(win16_add_atom(9), a1); // usage -> 2
        assert_eq!(win16_delete_atom(a1), 0); // usage -> 1
        assert_eq!(win16_find_atom(9), a1);
        let n = win16_get_atom_name(a1, 64);
        assert_eq!(get_str(n), b"HelloAtom");
        assert_eq!(win16_delete_atom(a1), 0); // usage -> 0 (freed)
        assert_eq!(win16_find_atom(9), 0);

        // Integer atom
        set_str(b"#42");
        assert_eq!(win16_add_atom(3), 42);
        let n2 = win16_get_atom_name(42, 16);
        assert_eq!(get_str(n2), b"#42");
    }

    #[test]
    fn ordinal_resolution_and_thunk_dispatch() {
        assert_eq!(win16_module_export_count(ordinals::MOD_KERNEL), 233);
        assert_eq!(win16_module_export_count(ordinals::MOD_USER), 412);
        assert_eq!(win16_module_export_count(ordinals::MOD_GDI), 282);
        assert_eq!(win16_module_export_count(ordinals::MOD_KEYBOARD), 20);
        assert_eq!(win16_module_export_count(ordinals::MOD_SYSTEM), 10);
        assert_eq!(win16_module_export_count(ordinals::MOD_SOUND), 18);
        assert_eq!(win16_module_export_count(ordinals::MOD_SHELL), 25);
        assert_eq!(win16_module_export_count(ordinals::MOD_COMMDLG), 26);
        assert_eq!(win16_module_export_count(ordinals::MOD_DDEML), 38);

        // KERNEL!GETVERSION == ordinal 3
        let packed = win16_resolve_ordinal(ordinals::MOD_KERNEL, 3);
        assert_ne!(packed, 0);
        let off = (packed >> 16) as usize;
        let len = (packed & 0xFFFF) as usize;
        assert_eq!(&ordinals::ORDINAL_STRINGS[off..off + len], b"GETVERSION");

        set_str(b"globalalloc");
        assert_eq!(win16_resolve_name(ordinals::MOD_KERNEL, 11), 15);

        win16_clear_thunks();
        assert_eq!(win16_register_thunk(ordinals::MOD_KERNEL, 15, 0x100F), 1);
        assert_eq!(win16_dispatch_thunk(ordinals::MOD_KERNEL, 15), 0x100F);
    }

    #[test]
    fn lz_szdd_decompress_literals() {
        let mut stream = Vec::new();
        stream.extend_from_slice(&SZDD_SIG);
        stream.push(b'A'); // ALG_FIRST
        stream.push(0); // replaced char
        stream.extend_from_slice(&3u32.to_le_bytes()); // expanded len = 3
        stream.push(0x07); // 3 literal bytes
        stream.extend_from_slice(b"ABC");
        unsafe {
            let inp = &mut *core::ptr::addr_of_mut!(LZ_IN_BUF);
            inp[..stream.len()].copy_from_slice(&stream);
        }
        assert_eq!(win16_lz_is_szdd(stream.len() as u32), 1);
        assert_eq!(win16_lz_expanded_size(stream.len() as u32), 3);
        let written = win16_lz_decompress(stream.len() as u32);
        assert_eq!(written, 3);
        unsafe {
            let out = core::slice::from_raw_parts(core::ptr::addr_of!(LZ_OUT_BUF) as *const u8, 3);
            assert_eq!(out, b"ABC");
        }
    }
}
