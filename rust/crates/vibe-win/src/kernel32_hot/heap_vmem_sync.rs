//! Win32 process heap (with O(1) size-class free lists), virtual memory manager,
//! and synchronization primitives (`CRITICAL_SECTION`, `SRWLOCK`, Event, Mutex,
//! Semaphore, Wait, TLS, FLS).
//!
//! Zero-dependency, `#![forbid(unsafe_code)]`, 1:1 Win32 semantics for
//! `kernel32.dll`, `kernelbase.dll`, and `ntdll.dll`.

use std::collections::{BTreeMap, HashMap};

// ============================================================================
// Heap constants and types
// ============================================================================

pub type HeapHandle = u64;
pub type GuestPtr = u64;

pub const INVALID_HEAP_HANDLE: HeapHandle = 0;

pub const HEAP_NO_SERIALIZE: u32 = 0x0000_0001;
pub const HEAP_GROWABLE: u32 = 0x0000_0002;
pub const HEAP_GENERATE_EXCEPTIONS: u32 = 0x0000_0004;
pub const HEAP_ZERO_MEMORY: u32 = 0x0000_0008;
pub const HEAP_REALLOC_IN_PLACE_ONLY: u32 = 0x0000_0010;
pub const HEAP_CREATE_ENABLE_EXECUTE: u32 = 0x0004_0000;

/// Segregated size classes (bytes, 16-byte aligned) for O(1) free-list pop/push.
const SIZE_CLASSES: [usize; 20] = [
    16, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048, 3072, 4096, 8192, 16384,
    32768, 65536,
];

const NUM_SIZE_CLASSES: usize = SIZE_CLASSES.len();

#[inline]
fn size_class_for(size: usize) -> Option<usize> {
    let min_size = size.max(1);
    if min_size <= 64 {
        return Some((min_size - 1) >> 4);
    }
    for (idx, &cap) in SIZE_CLASSES.iter().enumerate().skip(4) {
        if min_size <= cap {
            return Some(idx);
        }
    }
    None
}

#[inline]
fn align_up_usize(value: usize, align: usize) -> usize {
    debug_assert!(align.is_power_of_two());
    (value + (align - 1)) & !(align - 1)
}

#[derive(Debug, Clone)]
struct HeapBlock {
    addr: GuestPtr,
    capacity: usize,
    requested_size: usize,
    size_class: Option<usize>,
    in_use: bool,
    data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct HeapInstance {
    #[allow(dead_code)]
    handle: HeapHandle,
    flags: u32,
    base_addr: GuestPtr,
    next_addr: GuestPtr,
    max_size: usize,
    committed_bytes: usize,
    blocks: Vec<HeapBlock>,
    addr_to_block: BTreeMap<GuestPtr, usize>,
    /// O(1) segregated free lists indexed by `size_class`.
    free_lists: [Vec<usize>; NUM_SIZE_CLASSES],
    /// Free list for allocations larger than the largest size class (> 64 KiB).
    large_free: Vec<usize>,
}

impl HeapInstance {
    fn new(handle: HeapHandle, flags: u32, base_addr: GuestPtr, max_size: usize) -> Self {
        Self {
            handle,
            flags,
            base_addr,
            next_addr: base_addr,
            max_size,
            committed_bytes: 0,
            blocks: Vec::new(),
            addr_to_block: BTreeMap::new(),
            free_lists: std::array::from_fn(|_| Vec::new()),
            large_free: Vec::new(),
        }
    }

    fn alloc(&mut self, flags: u32, bytes: usize) -> GuestPtr {
        let eff_flags = flags | (self.flags & HEAP_ZERO_MEMORY);
        let zero = (eff_flags & HEAP_ZERO_MEMORY) != 0;
        let class = size_class_for(bytes);

        // O(1) reuse from segregated size-class free list.
        if let Some(sc) = class {
            if let Some(block_idx) = self.free_lists[sc].pop() {
                let block = &mut self.blocks[block_idx];
                block.in_use = true;
                block.requested_size = bytes;
                if zero {
                    block.data[..bytes].fill(0);
                }
                return block.addr;
            }
        } else {
            // Check large free list for a suitable reusable block.
            if let Some(pos) = self
                .large_free
                .iter()
                .position(|&idx| self.blocks[idx].capacity >= bytes)
            {
                let block_idx = self.large_free.swap_remove(pos);
                let block = &mut self.blocks[block_idx];
                block.in_use = true;
                block.requested_size = bytes;
                if zero {
                    block.data[..bytes].fill(0);
                }
                return block.addr;
            }
        }

        let capacity = match class {
            Some(sc) => SIZE_CLASSES[sc],
            None => align_up_usize(bytes.max(16), 16),
        };

        if self.max_size != 0 && self.committed_bytes.saturating_add(capacity) > self.max_size {
            return 0;
        }

        let addr = self.next_addr;
        // Leave a 16-byte guard gap between adjacent blocks for overflow hygiene.
        let stride = (capacity as u64).saturating_add(16);
        self.next_addr = self.next_addr.saturating_add(stride);
        self.committed_bytes = self.committed_bytes.saturating_add(capacity);

        let block_idx = self.blocks.len();
        let data = vec![0u8; capacity];
        self.blocks.push(HeapBlock {
            addr,
            capacity,
            requested_size: bytes,
            size_class: class,
            in_use: true,
            data,
        });
        self.addr_to_block.insert(addr, block_idx);
        addr
    }

    fn free(&mut self, ptr: GuestPtr) -> bool {
        if ptr == 0 {
            // Win32 HeapFree(hHeap, 0, NULL) succeeds and returns TRUE.
            return true;
        }
        let Some(&block_idx) = self.addr_to_block.get(&ptr) else {
            return false;
        };
        let block = &mut self.blocks[block_idx];
        if !block.in_use {
            return false;
        }
        block.in_use = false;
        block.requested_size = 0;
        match block.size_class {
            Some(sc) => self.free_lists[sc].push(block_idx),
            None => self.large_free.push(block_idx),
        }
        true
    }

    fn realloc(&mut self, flags: u32, ptr: GuestPtr, bytes: usize) -> GuestPtr {
        if ptr == 0 {
            return self.alloc(flags, bytes);
        }
        let Some(&block_idx) = self.addr_to_block.get(&ptr) else {
            return 0;
        };
        if !self.blocks[block_idx].in_use {
            return 0;
        }

        let eff_flags = flags | (self.flags & HEAP_ZERO_MEMORY);
        let zero = (eff_flags & HEAP_ZERO_MEMORY) != 0;
        let in_place_only = (flags & HEAP_REALLOC_IN_PLACE_ONLY) != 0;

        let old_size = self.blocks[block_idx].requested_size;
        let old_cap = self.blocks[block_idx].capacity;

        if bytes <= old_cap {
            if zero && bytes > old_size {
                self.blocks[block_idx].data[old_size..bytes].fill(0);
            }
            self.blocks[block_idx].requested_size = bytes;
            return ptr;
        }

        if in_place_only {
            return 0;
        }

        let new_ptr = self.alloc(flags, bytes);
        if new_ptr == 0 {
            return 0;
        }
        let new_idx = self.addr_to_block[&new_ptr];
        let copy_len = old_size.min(bytes);
        let old_copy = self.blocks[block_idx].data[..copy_len].to_vec();
        self.blocks[new_idx].data[..copy_len].copy_from_slice(&old_copy);
        if zero && bytes > copy_len {
            self.blocks[new_idx].data[copy_len..bytes].fill(0);
        }
        self.free(ptr);
        new_ptr
    }

    fn size(&self, ptr: GuestPtr) -> Option<usize> {
        let &block_idx = self.addr_to_block.get(&ptr)?;
        let block = &self.blocks[block_idx];
        if !block.in_use {
            return None;
        }
        Some(block.requested_size)
    }

    fn validate(&self, ptr: GuestPtr) -> bool {
        if ptr != 0 {
            let Some(&block_idx) = self.addr_to_block.get(&ptr) else {
                return false;
            };
            let block = &self.blocks[block_idx];
            return block.in_use
                && block.addr == ptr
                && block.addr >= self.base_addr
                && (block.addr & 0xF) == 0
                && block.requested_size <= block.capacity
                && block.data.len() == block.capacity;
        }

        if self.max_size != 0 && self.committed_bytes > self.max_size {
            return false;
        }

        let mut seen_free = vec![false; self.blocks.len()];
        for (sc, list) in self.free_lists.iter().enumerate() {
            for &idx in list {
                if idx >= self.blocks.len() || seen_free[idx] {
                    return false;
                }
                let b = &self.blocks[idx];
                if b.in_use || b.size_class != Some(sc) {
                    return false;
                }
                seen_free[idx] = true;
            }
        }
        for &idx in &self.large_free {
            if idx >= self.blocks.len() || seen_free[idx] {
                return false;
            }
            let b = &self.blocks[idx];
            if b.in_use || b.size_class.is_some() {
                return false;
            }
            seen_free[idx] = true;
        }

        for (idx, b) in self.blocks.iter().enumerate() {
            if b.requested_size > b.capacity || b.data.len() != b.capacity {
                return false;
            }
            if !b.in_use && !seen_free[idx] {
                return false;
            }
            if self.addr_to_block.get(&b.addr).copied() != Some(idx) {
                return false;
            }
        }
        true
    }

    fn read_memory(&self, ptr: GuestPtr, len: usize) -> Option<&[u8]> {
        let &block_idx = self.addr_to_block.get(&ptr)?;
        let block = &self.blocks[block_idx];
        if !block.in_use || len > block.requested_size {
            return None;
        }
        Some(&block.data[..len])
    }

    fn write_memory(&mut self, ptr: GuestPtr, data: &[u8]) -> bool {
        let Some(&block_idx) = self.addr_to_block.get(&ptr) else {
            return false;
        };
        let block = &mut self.blocks[block_idx];
        if !block.in_use || data.len() > block.requested_size {
            return false;
        }
        block.data[..data.len()].copy_from_slice(data);
        true
    }
}

/// Manages the Win32 default process heap and private heaps created via `HeapCreate`.
#[derive(Debug, Clone)]
pub struct ProcessHeap {
    default_heap: HeapHandle,
    next_handle: HeapHandle,
    next_heap_base: GuestPtr,
    heaps: BTreeMap<HeapHandle, HeapInstance>,
}

impl Default for ProcessHeap {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessHeap {
    const HEAP_BASE_START: GuestPtr = 0x0010_0000;
    const HEAP_REGION_STRIDE: u64 = 0x1000_0000;

    pub fn new() -> Self {
        let mut mgr = Self {
            default_heap: 0,
            next_handle: 0x0001_0000,
            next_heap_base: Self::HEAP_BASE_START,
            heaps: BTreeMap::new(),
        };
        let default_h = mgr.heap_create(HEAP_GROWABLE, 0, 0);
        mgr.default_heap = default_h;
        mgr
    }

    /// `GetProcessHeap`
    pub fn get_process_heap(&self) -> HeapHandle {
        self.default_heap
    }

    /// `HeapCreate`
    pub fn heap_create(
        &mut self,
        options: u32,
        initial_size: usize,
        maximum_size: usize,
    ) -> HeapHandle {
        if maximum_size != 0 && initial_size > maximum_size {
            return INVALID_HEAP_HANDLE;
        }
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(0x10);
        let base = self.next_heap_base;
        self.next_heap_base = self.next_heap_base.saturating_add(Self::HEAP_REGION_STRIDE);
        let inst = HeapInstance::new(handle, options, base, maximum_size);
        self.heaps.insert(handle, inst);
        handle
    }

    /// `HeapDestroy`
    pub fn heap_destroy(&mut self, handle: HeapHandle) -> bool {
        if handle == INVALID_HEAP_HANDLE || handle == self.default_heap {
            return false;
        }
        self.heaps.remove(&handle).is_some()
    }

    /// `HeapAlloc`
    pub fn heap_alloc(&mut self, handle: HeapHandle, flags: u32, bytes: usize) -> GuestPtr {
        let Some(inst) = self.heaps.get_mut(&handle) else {
            return 0;
        };
        inst.alloc(flags, bytes)
    }

    /// `RtlAllocateHeap` (`ntdll.dll`)
    pub fn rtl_allocate_heap(&mut self, handle: HeapHandle, flags: u32, bytes: usize) -> GuestPtr {
        self.heap_alloc(handle, flags, bytes)
    }

    /// `HeapReAlloc`
    pub fn heap_realloc(
        &mut self,
        handle: HeapHandle,
        flags: u32,
        ptr: GuestPtr,
        bytes: usize,
    ) -> GuestPtr {
        let Some(inst) = self.heaps.get_mut(&handle) else {
            return 0;
        };
        inst.realloc(flags, ptr, bytes)
    }

    /// `HeapFree`
    pub fn heap_free(&mut self, handle: HeapHandle, _flags: u32, ptr: GuestPtr) -> bool {
        let Some(inst) = self.heaps.get_mut(&handle) else {
            return false;
        };
        inst.free(ptr)
    }

    /// `RtlFreeHeap` (`ntdll.dll`)
    pub fn rtl_free_heap(&mut self, handle: HeapHandle, flags: u32, ptr: GuestPtr) -> bool {
        self.heap_free(handle, flags, ptr)
    }

    /// `HeapSize`
    pub fn heap_size(&self, handle: HeapHandle, _flags: u32, ptr: GuestPtr) -> Option<usize> {
        self.heaps.get(&handle)?.size(ptr)
    }

    /// `HeapValidate`
    pub fn heap_validate(&self, handle: HeapHandle, _flags: u32, ptr: GuestPtr) -> bool {
        let Some(inst) = self.heaps.get(&handle) else {
            return false;
        };
        inst.validate(ptr)
    }

    /// Reads bytes from an allocated heap block.
    pub fn read_memory(&self, handle: HeapHandle, ptr: GuestPtr, len: usize) -> Option<&[u8]> {
        self.heaps.get(&handle)?.read_memory(ptr, len)
    }

    /// Writes bytes into an allocated heap block.
    pub fn write_memory(&mut self, handle: HeapHandle, ptr: GuestPtr, data: &[u8]) -> bool {
        let Some(inst) = self.heaps.get_mut(&handle) else {
            return false;
        };
        inst.write_memory(ptr, data)
    }
}

// ============================================================================
// Virtual memory constants and types
// ============================================================================

pub const PAGE_SIZE: u64 = 0x1000;
pub const ALLOCATION_GRANULARITY: u64 = 0x1_0000;
pub const CURRENT_PROCESS_HANDLE: u64 = u64::MAX;

pub const MEM_COMMIT: u32 = 0x0000_1000;
pub const MEM_RESERVE: u32 = 0x0000_2000;
pub const MEM_DECOMMIT: u32 = 0x0000_4000;
pub const MEM_RELEASE: u32 = 0x0000_8000;
pub const MEM_FREE: u32 = 0x0001_0000;
pub const MEM_PRIVATE: u32 = 0x0002_0000;
pub const MEM_MAPPED: u32 = 0x0004_0000;
pub const MEM_RESET: u32 = 0x0008_0000;
pub const MEM_TOP_DOWN: u32 = 0x0010_0000;
pub const MEM_IMAGE: u32 = 0x0100_0000;

pub const PAGE_NOACCESS: u32 = 0x01;
pub const PAGE_READONLY: u32 = 0x02;
pub const PAGE_READWRITE: u32 = 0x04;
pub const PAGE_WRITECOPY: u32 = 0x08;
pub const PAGE_EXECUTE: u32 = 0x10;
pub const PAGE_EXECUTE_READ: u32 = 0x20;
pub const PAGE_EXECUTE_READWRITE: u32 = 0x40;
pub const PAGE_EXECUTE_WRITECOPY: u32 = 0x80;
pub const PAGE_GUARD: u32 = 0x100;
pub const PAGE_NOCACHE: u32 = 0x200;
pub const PAGE_WRITECOMBINE: u32 = 0x400;

/// Exact Win32 `MEMORY_BASIC_INFORMATION` returned by `VirtualQuery`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MemoryBasicInformation {
    pub base_address: u64,
    pub allocation_base: u64,
    pub allocation_protect: u32,
    pub region_size: u64,
    pub state: u32,
    pub protect: u32,
    pub mem_type: u32,
}

#[inline]
fn align_down_u64(val: u64, align: u64) -> u64 {
    debug_assert!(align.is_power_of_two());
    val & !(align - 1)
}

#[inline]
fn align_up_u64(val: u64, align: u64) -> u64 {
    debug_assert!(align.is_power_of_two());
    val.saturating_add(align - 1) & !(align - 1)
}

fn is_valid_protect(protect: u32) -> bool {
    let base = protect & 0xFF;
    let modifiers = protect & !0xFF;
    let valid_base = matches!(
        base,
        PAGE_NOACCESS
            | PAGE_READONLY
            | PAGE_READWRITE
            | PAGE_WRITECOPY
            | PAGE_EXECUTE
            | PAGE_EXECUTE_READ
            | PAGE_EXECUTE_READWRITE
            | PAGE_EXECUTE_WRITECOPY
    );
    let allowed_mods = PAGE_GUARD | PAGE_NOCACHE | PAGE_WRITECOMBINE;
    valid_base && (modifiers & !allowed_mods) == 0
}

fn protect_allows_read(protect: u32) -> bool {
    if (protect & PAGE_GUARD) != 0 {
        return false;
    }
    let base = protect & 0xFF;
    matches!(
        base,
        PAGE_READONLY
            | PAGE_READWRITE
            | PAGE_WRITECOPY
            | PAGE_EXECUTE_READ
            | PAGE_EXECUTE_READWRITE
            | PAGE_EXECUTE_WRITECOPY
    )
}

fn protect_allows_write(protect: u32) -> bool {
    if (protect & PAGE_GUARD) != 0 {
        return false;
    }
    let base = protect & 0xFF;
    matches!(
        base,
        PAGE_READWRITE | PAGE_WRITECOPY | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY
    )
}

#[derive(Debug, Clone)]
struct VmemPage {
    state: u32,
    protect: u32,
    data: Option<Vec<u8>>,
}

#[derive(Debug, Clone)]
struct VmemReservation {
    allocation_base: u64,
    allocation_size: u64,
    allocation_protect: u32,
    mem_type: u32,
    pages: Vec<VmemPage>,
}

impl VmemReservation {
    fn end(&self) -> u64 {
        self.allocation_base.saturating_add(self.allocation_size)
    }

    fn page_index(&self, addr: u64) -> Option<usize> {
        if addr < self.allocation_base || addr >= self.end() {
            return None;
        }
        Some(((addr - self.allocation_base) / PAGE_SIZE) as usize)
    }
}

#[derive(Debug, Clone)]
struct ProcessAddressSpace {
    min_addr: u64,
    max_addr: u64,
    reservations: BTreeMap<u64, VmemReservation>,
}

impl ProcessAddressSpace {
    fn new() -> Self {
        Self {
            min_addr: 0x0001_0000,
            max_addr: 0x7FFF_0000_0000,
            reservations: BTreeMap::new(),
        }
    }

    fn find_reservation_containing(&self, addr: u64) -> Option<u64> {
        self.reservations
            .range(..=addr)
            .next_back()
            .and_then(|(&base, res)| if addr < res.end() { Some(base) } else { None })
    }

    fn range_is_free(&self, start: u64, size: u64) -> bool {
        let Some(end) = start.checked_add(size) else {
            return false;
        };
        if start < self.min_addr || end > self.max_addr {
            return false;
        }
        // Check reservation immediately before or at start.
        if let Some((_, prev)) = self.reservations.range(..=start).next_back() {
            if prev.end() > start {
                return false;
            }
        }
        // Check first reservation starting after start.
        if let Some((&next_base, _)) = self.reservations.range(start..).next() {
            if next_base < end {
                return false;
            }
        }
        true
    }

    fn find_free_region(&self, size: u64, top_down: bool) -> Option<u64> {
        let aligned_size = align_up_u64(size, ALLOCATION_GRANULARITY);
        if aligned_size == 0 || aligned_size > self.max_addr - self.min_addr {
            return None;
        }

        if top_down {
            let mut cursor = align_down_u64(self.max_addr, ALLOCATION_GRANULARITY);
            for (&base, res) in self.reservations.iter().rev() {
                if cursor >= res.end() && cursor - res.end() >= aligned_size {
                    let candidate = align_down_u64(cursor - aligned_size, ALLOCATION_GRANULARITY);
                    if candidate >= res.end() && candidate >= self.min_addr {
                        return Some(candidate);
                    }
                }
                cursor = align_down_u64(base, ALLOCATION_GRANULARITY);
            }
            if cursor >= self.min_addr && cursor - self.min_addr >= aligned_size {
                return Some(align_down_u64(
                    cursor - aligned_size,
                    ALLOCATION_GRANULARITY,
                ));
            }
            None
        } else {
            let mut cursor = align_up_u64(self.min_addr, ALLOCATION_GRANULARITY);
            for (&base, res) in &self.reservations {
                if base >= cursor && base - cursor >= aligned_size {
                    return Some(cursor);
                }
                cursor = align_up_u64(res.end(), ALLOCATION_GRANULARITY);
            }
            if self.max_addr >= cursor && self.max_addr - cursor >= aligned_size {
                Some(cursor)
            } else {
                None
            }
        }
    }

    fn virtual_alloc(&mut self, addr: u64, size: u64, alloc_type: u32, protect: u32) -> Option<u64> {
        if size == 0 || !is_valid_protect(protect) {
            return None;
        }
        let reserve = (alloc_type & MEM_RESERVE) != 0;
        let commit = (alloc_type & MEM_COMMIT) != 0;
        let top_down = (alloc_type & MEM_TOP_DOWN) != 0;

        if !reserve && !commit {
            return None;
        }

        // Case 1: MEM_COMMIT without MEM_RESERVE on an existing reservation.
        if commit && !reserve && addr != 0 {
            let base = self.find_reservation_containing(addr)?;
            let start = align_down_u64(addr, PAGE_SIZE);
            let end = align_up_u64(addr.checked_add(size)?, PAGE_SIZE);
            let res = self.reservations.get_mut(&base)?;
            if end > res.end() {
                return None;
            }
            let first_idx = res.page_index(start)?;
            let page_count = ((end - start) / PAGE_SIZE) as usize;
            for p in &mut res.pages[first_idx..first_idx + page_count] {
                p.state = MEM_COMMIT;
                p.protect = protect;
            }
            return Some(start);
        }

        // Case 2: Reserve (and optionally commit) a new region.
        let res_size = align_up_u64(size, ALLOCATION_GRANULARITY);
        let base = if addr == 0 {
            self.find_free_region(res_size, top_down)?
        } else {
            let aligned_base = align_down_u64(addr, ALLOCATION_GRANULARITY);
            let offset = addr - aligned_base;
            let total_size = align_up_u64(offset.checked_add(size)?, ALLOCATION_GRANULARITY);
            if !self.range_is_free(aligned_base, total_size) {
                return None;
            }
            // Use total_size when caller passed a non-64KiB-aligned address.
            let num_pages = (total_size / PAGE_SIZE) as usize;
            let commit_start = align_down_u64(addr, PAGE_SIZE);
            let commit_end = align_up_u64(addr.checked_add(size)?, PAGE_SIZE);
            let mut pages = Vec::with_capacity(num_pages);
            for i in 0..num_pages {
                let page_addr = aligned_base + (i as u64) * PAGE_SIZE;
                if commit && page_addr >= commit_start && page_addr < commit_end {
                    pages.push(VmemPage {
                        state: MEM_COMMIT,
                        protect,
                        data: None,
                    });
                } else {
                    pages.push(VmemPage {
                        state: MEM_RESERVE,
                        protect: 0,
                        data: None,
                    });
                }
            }
            self.reservations.insert(
                aligned_base,
                VmemReservation {
                    allocation_base: aligned_base,
                    allocation_size: total_size,
                    allocation_protect: protect,
                    mem_type: MEM_PRIVATE,
                    pages,
                },
            );
            return Some(if commit { commit_start } else { aligned_base });
        };

        let num_pages = (res_size / PAGE_SIZE) as usize;
        let commit_pages = if commit {
            (align_up_u64(size, PAGE_SIZE) / PAGE_SIZE) as usize
        } else {
            0
        };
        let mut pages = Vec::with_capacity(num_pages);
        for i in 0..num_pages {
            if i < commit_pages {
                pages.push(VmemPage {
                    state: MEM_COMMIT,
                    protect,
                    data: None,
                });
            } else {
                pages.push(VmemPage {
                    state: MEM_RESERVE,
                    protect: 0,
                    data: None,
                });
            }
        }
        self.reservations.insert(
            base,
            VmemReservation {
                allocation_base: base,
                allocation_size: res_size,
                allocation_protect: protect,
                mem_type: MEM_PRIVATE,
                pages,
            },
        );
        Some(base)
    }

    fn virtual_free(&mut self, addr: u64, size: u64, free_type: u32) -> bool {
        if free_type == MEM_RELEASE {
            if size != 0 {
                return false;
            }
            return self.reservations.remove(&addr).is_some();
        }
        if free_type == MEM_DECOMMIT {
            let Some(base) = self.find_reservation_containing(addr) else {
                return false;
            };
            let Some(res) = self.reservations.get_mut(&base) else {
                return false;
            };
            let (start, end) = if size == 0 {
                if addr != base {
                    return false;
                }
                (base, res.end())
            } else {
                let start = align_down_u64(addr, PAGE_SIZE);
                let Some(end_raw) = addr.checked_add(size) else {
                    return false;
                };
                let end = align_up_u64(end_raw, PAGE_SIZE);
                if end > res.end() {
                    return false;
                }
                (start, end)
            };
            let Some(first_idx) = res.page_index(start) else {
                return false;
            };
            let page_count = ((end - start) / PAGE_SIZE) as usize;
            for p in &mut res.pages[first_idx..first_idx + page_count] {
                p.state = MEM_RESERVE;
                p.protect = 0;
                p.data = None;
            }
            return true;
        }
        false
    }

    fn virtual_protect(&mut self, addr: u64, size: u64, new_protect: u32) -> Option<u32> {
        if size == 0 || !is_valid_protect(new_protect) {
            return None;
        }
        let base = self.find_reservation_containing(addr)?;
        let start = align_down_u64(addr, PAGE_SIZE);
        let end = align_up_u64(addr.checked_add(size)?, PAGE_SIZE);
        let res = self.reservations.get_mut(&base)?;
        if end > res.end() {
            return None;
        }
        let first_idx = res.page_index(start)?;
        let page_count = ((end - start) / PAGE_SIZE) as usize;

        // Win32 VirtualProtect requires all pages in range to be committed.
        for p in &res.pages[first_idx..first_idx + page_count] {
            if p.state != MEM_COMMIT {
                return None;
            }
        }
        let old_protect = res.pages[first_idx].protect;
        for p in &mut res.pages[first_idx..first_idx + page_count] {
            p.protect = new_protect;
        }
        Some(old_protect)
    }

    fn virtual_query(&self, addr: u64) -> MemoryBasicInformation {
        let base_address = align_down_u64(addr, PAGE_SIZE);
        if let Some(res_base) = self.find_reservation_containing(base_address) {
            let res = &self.reservations[&res_base];
            let start_idx = res.page_index(base_address).unwrap_or(0);
            let first = &res.pages[start_idx];
            let mut end_idx = start_idx + 1;
            while end_idx < res.pages.len()
                && res.pages[end_idx].state == first.state
                && res.pages[end_idx].protect == first.protect
            {
                end_idx += 1;
            }
            return MemoryBasicInformation {
                base_address,
                allocation_base: res.allocation_base,
                allocation_protect: res.allocation_protect,
                region_size: ((end_idx - start_idx) as u64) * PAGE_SIZE,
                state: first.state,
                protect: first.protect,
                mem_type: res.mem_type,
            };
        }

        // Free region: spans up to the next reservation or max_addr.
        let next_bound = self
            .reservations
            .range(base_address..)
            .next()
            .map(|(&b, _)| b)
            .unwrap_or(self.max_addr);
        let region_size = next_bound.saturating_sub(base_address);
        MemoryBasicInformation {
            base_address,
            allocation_base: 0,
            allocation_protect: 0,
            region_size,
            state: MEM_FREE,
            protect: PAGE_NOACCESS,
            mem_type: 0,
        }
    }

    fn read_bytes(&self, addr: u64, len: usize) -> Option<Vec<u8>> {
        if len == 0 {
            return Some(Vec::new());
        }
        let end = addr.checked_add(len as u64)?;
        let base = self.find_reservation_containing(addr)?;
        let res = &self.reservations[&base];
        if end > res.end() {
            return None;
        }
        let mut out = Vec::with_capacity(len);
        let mut cursor = addr;
        while cursor < end {
            let page_idx = res.page_index(cursor)?;
            let page = &res.pages[page_idx];
            if page.state != MEM_COMMIT || !protect_allows_read(page.protect) {
                return None;
            }
            let page_off = (cursor % PAGE_SIZE) as usize;
            let chunk = ((PAGE_SIZE as usize) - page_off).min((end - cursor) as usize);
            match &page.data {
                Some(buf) => out.extend_from_slice(&buf[page_off..page_off + chunk]),
                None => out.resize(out.len() + chunk, 0),
            }
            cursor += chunk as u64;
        }
        Some(out)
    }

    fn write_bytes(&mut self, addr: u64, data: &[u8]) -> bool {
        if data.is_empty() {
            return true;
        }
        let Some(end) = addr.checked_add(data.len() as u64) else {
            return false;
        };
        let Some(base) = self.find_reservation_containing(addr) else {
            return false;
        };
        let Some(res) = self.reservations.get_mut(&base) else {
            return false;
        };
        if end > res.end() {
            return false;
        }
        // Validate all pages before writing so writes are atomic on protection failure.
        let mut check = addr;
        while check < end {
            let Some(idx) = res.page_index(check) else {
                return false;
            };
            let p = &res.pages[idx];
            if p.state != MEM_COMMIT || !protect_allows_write(p.protect) {
                return false;
            }
            let page_off = check % PAGE_SIZE;
            check += (PAGE_SIZE - page_off).min(end - check);
        }

        let mut cursor = addr;
        let mut src_off = 0usize;
        while cursor < end {
            let idx = res.page_index(cursor).unwrap();
            let page = &mut res.pages[idx];
            let page_off = (cursor % PAGE_SIZE) as usize;
            let chunk = ((PAGE_SIZE as usize) - page_off).min((end - cursor) as usize);
            let buf = page.data.get_or_insert_with(|| vec![0u8; PAGE_SIZE as usize]);
            buf[page_off..page_off + chunk].copy_from_slice(&data[src_off..src_off + chunk]);
            cursor += chunk as u64;
            src_off += chunk;
        }
        true
    }
}

/// Manages Win32 virtual address spaces (`VirtualAlloc`, `VirtualAllocEx`, `VirtualFree`,
/// `VirtualProtect`, `VirtualQuery`).
#[derive(Debug, Clone)]
pub struct VirtualMemoryManager {
    spaces: BTreeMap<u64, ProcessAddressSpace>,
}

impl Default for VirtualMemoryManager {
    fn default() -> Self {
        Self::new()
    }
}

impl VirtualMemoryManager {
    pub fn new() -> Self {
        let mut spaces = BTreeMap::new();
        spaces.insert(CURRENT_PROCESS_HANDLE, ProcessAddressSpace::new());
        Self { spaces }
    }

    fn space_mut(&mut self, process: u64) -> &mut ProcessAddressSpace {
        self.spaces
            .entry(process)
            .or_insert_with(ProcessAddressSpace::new)
    }

    /// `VirtualAlloc`
    pub fn virtual_alloc(
        &mut self,
        addr: u64,
        size: u64,
        alloc_type: u32,
        protect: u32,
    ) -> Option<u64> {
        self.virtual_alloc_ex(CURRENT_PROCESS_HANDLE, addr, size, alloc_type, protect)
    }

    /// `VirtualAllocEx`
    pub fn virtual_alloc_ex(
        &mut self,
        process: u64,
        addr: u64,
        size: u64,
        alloc_type: u32,
        protect: u32,
    ) -> Option<u64> {
        self.space_mut(process)
            .virtual_alloc(addr, size, alloc_type, protect)
    }

    /// `VirtualFree`
    pub fn virtual_free(&mut self, addr: u64, size: u64, free_type: u32) -> bool {
        self.virtual_free_ex(CURRENT_PROCESS_HANDLE, addr, size, free_type)
    }

    /// `VirtualFreeEx`
    pub fn virtual_free_ex(&mut self, process: u64, addr: u64, size: u64, free_type: u32) -> bool {
        self.space_mut(process).virtual_free(addr, size, free_type)
    }

    /// `VirtualProtect`
    pub fn virtual_protect(&mut self, addr: u64, size: u64, new_protect: u32) -> Option<u32> {
        self.virtual_protect_ex(CURRENT_PROCESS_HANDLE, addr, size, new_protect)
    }

    /// `VirtualProtectEx`
    pub fn virtual_protect_ex(
        &mut self,
        process: u64,
        addr: u64,
        size: u64,
        new_protect: u32,
    ) -> Option<u32> {
        self.space_mut(process)
            .virtual_protect(addr, size, new_protect)
    }

    /// `VirtualQuery`
    pub fn virtual_query(&self, addr: u64) -> MemoryBasicInformation {
        self.virtual_query_ex(CURRENT_PROCESS_HANDLE, addr)
    }

    /// `VirtualQueryEx`
    pub fn virtual_query_ex(&self, process: u64, addr: u64) -> MemoryBasicInformation {
        match self.spaces.get(&process) {
            Some(space) => space.virtual_query(addr),
            None => ProcessAddressSpace::new().virtual_query(addr),
        }
    }

    /// Reads bytes from committed, readable virtual memory.
    pub fn read_bytes(&self, addr: u64, len: usize) -> Option<Vec<u8>> {
        self.spaces.get(&CURRENT_PROCESS_HANDLE)?.read_bytes(addr, len)
    }

    /// Writes bytes to committed, writable virtual memory.
    pub fn write_bytes(&mut self, addr: u64, data: &[u8]) -> bool {
        self.space_mut(CURRENT_PROCESS_HANDLE).write_bytes(addr, data)
    }
}

// ============================================================================
// Synchronization primitives, TLS, and FLS
// ============================================================================

pub type SyncHandle = u64;
pub type CsId = u64;
pub type SrwLockId = u64;
pub type ThreadId = u32;
pub type FiberId = u32;

pub const WAIT_OBJECT_0: u32 = 0x0000_0000;
pub const WAIT_ABANDONED: u32 = 0x0000_0080;
pub const WAIT_TIMEOUT: u32 = 0x0000_0102;
pub const WAIT_FAILED: u32 = 0xFFFF_FFFF;
pub const INFINITE: u32 = 0xFFFF_FFFF;
pub const MAXIMUM_WAIT_OBJECTS: usize = 64;

pub const TLS_OUT_OF_INDEXES: u32 = 0xFFFF_FFFF;
pub const FLS_OUT_OF_INDEXES: u32 = 0xFFFF_FFFF;
pub const MAX_TLS_SLOTS: usize = 1088;
pub const MAX_FLS_SLOTS: usize = 4096;

#[derive(Debug, Clone)]
struct CriticalSectionState {
    owner: Option<ThreadId>,
    recursion_count: u32,
    spin_count: u32,
}

#[derive(Debug, Clone)]
struct SrwLockState {
    exclusive_owner: Option<ThreadId>,
    shared_count: u32,
}

#[derive(Debug, Clone)]
enum KernelSyncObject {
    Event {
        manual_reset: bool,
        signaled: bool,
        name: Option<String>,
    },
    Mutex {
        owner: Option<ThreadId>,
        recursion_count: u32,
        abandoned: bool,
        name: Option<String>,
    },
    Semaphore {
        count: i32,
        maximum_count: i32,
        name: Option<String>,
    },
}

/// Manages Win32 synchronization primitives, waitable kernel objects, TLS, and FLS.
#[derive(Debug, Clone)]
pub struct SyncPrimitives {
    next_cs_id: CsId,
    critical_sections: BTreeMap<CsId, CriticalSectionState>,
    next_srw_id: SrwLockId,
    srw_locks: BTreeMap<SrwLockId, SrwLockState>,
    next_handle: SyncHandle,
    objects: BTreeMap<SyncHandle, KernelSyncObject>,
    named_objects: HashMap<String, SyncHandle>,
    tls_allocated: Vec<bool>,
    tls_values: HashMap<ThreadId, HashMap<u32, u64>>,
    fls_allocated: Vec<Option<Option<u64>>>, // Some(callback_id) when allocated
    fls_values: HashMap<FiberId, HashMap<u32, u64>>,
}

impl Default for SyncPrimitives {
    fn default() -> Self {
        Self::new()
    }
}

impl SyncPrimitives {
    pub fn new() -> Self {
        Self {
            next_cs_id: 1,
            critical_sections: BTreeMap::new(),
            next_srw_id: 1,
            srw_locks: BTreeMap::new(),
            next_handle: 0x100,
            objects: BTreeMap::new(),
            named_objects: HashMap::new(),
            tls_allocated: vec![false; MAX_TLS_SLOTS],
            tls_values: HashMap::new(),
            fls_allocated: vec![None; MAX_FLS_SLOTS],
            fls_values: HashMap::new(),
        }
    }

    // ---- Critical Sections ----

    /// `InitializeCriticalSection`
    pub fn initialize_critical_section(&mut self) -> CsId {
        self.initialize_critical_section_and_spin_count(0)
    }

    /// `InitializeCriticalSectionAndSpinCount`
    pub fn initialize_critical_section_and_spin_count(&mut self, spin_count: u32) -> CsId {
        let id = self.next_cs_id;
        self.next_cs_id += 1;
        self.critical_sections.insert(
            id,
            CriticalSectionState {
                owner: None,
                recursion_count: 0,
                spin_count,
            },
        );
        id
    }

    /// `EnterCriticalSection`
    pub fn enter_critical_section(&mut self, cs: CsId, thread_id: ThreadId) -> bool {
        self.try_enter_critical_section(cs, thread_id)
    }

    /// `TryEnterCriticalSection`
    pub fn try_enter_critical_section(&mut self, cs: CsId, thread_id: ThreadId) -> bool {
        let Some(state) = self.critical_sections.get_mut(&cs) else {
            return false;
        };
        match state.owner {
            None => {
                state.owner = Some(thread_id);
                state.recursion_count = 1;
                true
            }
            Some(owner) if owner == thread_id => {
                state.recursion_count = state.recursion_count.saturating_add(1);
                true
            }
            Some(_) => false,
        }
    }

    /// `LeaveCriticalSection`
    pub fn leave_critical_section(&mut self, cs: CsId, thread_id: ThreadId) -> bool {
        let Some(state) = self.critical_sections.get_mut(&cs) else {
            return false;
        };
        if state.owner != Some(thread_id) || state.recursion_count == 0 {
            return false;
        }
        state.recursion_count -= 1;
        if state.recursion_count == 0 {
            state.owner = None;
        }
        true
    }

    /// `DeleteCriticalSection`
    pub fn delete_critical_section(&mut self, cs: CsId) -> bool {
        self.critical_sections.remove(&cs).is_some()
    }

    /// Returns spin count for a critical section.
    pub fn critical_section_spin_count(&self, cs: CsId) -> Option<u32> {
        self.critical_sections.get(&cs).map(|s| s.spin_count)
    }

    // ---- SRW Locks ----

    /// `InitializeSRWLock`
    pub fn initialize_srw_lock(&mut self) -> SrwLockId {
        let id = self.next_srw_id;
        self.next_srw_id += 1;
        self.srw_locks.insert(
            id,
            SrwLockState {
                exclusive_owner: None,
                shared_count: 0,
            },
        );
        id
    }

    /// `AcquireSRWLockExclusive`
    pub fn acquire_srw_lock_exclusive(&mut self, lock: SrwLockId, thread_id: ThreadId) -> bool {
        let Some(state) = self.srw_locks.get_mut(&lock) else {
            return false;
        };
        if state.exclusive_owner.is_none() && state.shared_count == 0 {
            state.exclusive_owner = Some(thread_id);
            true
        } else {
            false
        }
    }

    /// `ReleaseSRWLockExclusive`
    pub fn release_srw_lock_exclusive(&mut self, lock: SrwLockId, thread_id: ThreadId) -> bool {
        let Some(state) = self.srw_locks.get_mut(&lock) else {
            return false;
        };
        if state.exclusive_owner != Some(thread_id) {
            return false;
        }
        state.exclusive_owner = None;
        true
    }

    /// `AcquireSRWLockShared`
    pub fn acquire_srw_lock_shared(&mut self, lock: SrwLockId) -> bool {
        let Some(state) = self.srw_locks.get_mut(&lock) else {
            return false;
        };
        if state.exclusive_owner.is_none() {
            state.shared_count = state.shared_count.saturating_add(1);
            true
        } else {
            false
        }
    }

    /// `ReleaseSRWLockShared`
    pub fn release_srw_lock_shared(&mut self, lock: SrwLockId) -> bool {
        let Some(state) = self.srw_locks.get_mut(&lock) else {
            return false;
        };
        if state.shared_count == 0 {
            return false;
        }
        state.shared_count -= 1;
        true
    }

    // ---- Kernel Waitable Objects (Event, Mutex, Semaphore) ----

    fn alloc_handle(&mut self) -> SyncHandle {
        let h = self.next_handle;
        self.next_handle += 4;
        h
    }

    /// `CreateEventW` -> returns `(handle, already_exists)`.
    pub fn create_event_w(
        &mut self,
        manual_reset: bool,
        initial_state: bool,
        name: Option<&str>,
    ) -> (SyncHandle, bool) {
        if let Some(n) = name {
            if let Some(&existing) = self.named_objects.get(n) {
                return (existing, true);
            }
        }
        let h = self.alloc_handle();
        let owned_name = name.map(|s| s.to_string());
        if let Some(ref n) = owned_name {
            self.named_objects.insert(n.clone(), h);
        }
        self.objects.insert(
            h,
            KernelSyncObject::Event {
                manual_reset,
                signaled: initial_state,
                name: owned_name,
            },
        );
        (h, false)
    }

    /// `SetEvent`
    pub fn set_event(&mut self, handle: SyncHandle) -> bool {
        match self.objects.get_mut(&handle) {
            Some(KernelSyncObject::Event { signaled, .. }) => {
                *signaled = true;
                true
            }
            _ => false,
        }
    }

    /// `ResetEvent`
    pub fn reset_event(&mut self, handle: SyncHandle) -> bool {
        match self.objects.get_mut(&handle) {
            Some(KernelSyncObject::Event { signaled, .. }) => {
                *signaled = false;
                true
            }
            _ => false,
        }
    }

    /// `CreateMutexW` -> returns `(handle, already_exists)`.
    pub fn create_mutex_w(
        &mut self,
        initial_owner: bool,
        owner_thread: ThreadId,
        name: Option<&str>,
    ) -> (SyncHandle, bool) {
        if let Some(n) = name {
            if let Some(&existing) = self.named_objects.get(n) {
                return (existing, true);
            }
        }
        let h = self.alloc_handle();
        let owned_name = name.map(|s| s.to_string());
        if let Some(ref n) = owned_name {
            self.named_objects.insert(n.clone(), h);
        }
        self.objects.insert(
            h,
            KernelSyncObject::Mutex {
                owner: if initial_owner {
                    Some(owner_thread)
                } else {
                    None
                },
                recursion_count: if initial_owner { 1 } else { 0 },
                abandoned: false,
                name: owned_name,
            },
        );
        (h, false)
    }

    /// `ReleaseMutex`
    pub fn release_mutex(&mut self, handle: SyncHandle, thread_id: ThreadId) -> bool {
        match self.objects.get_mut(&handle) {
            Some(KernelSyncObject::Mutex {
                owner,
                recursion_count,
                ..
            }) => {
                if *owner != Some(thread_id) || *recursion_count == 0 {
                    return false;
                }
                *recursion_count -= 1;
                if *recursion_count == 0 {
                    *owner = None;
                }
                true
            }
            _ => false,
        }
    }

    /// `CreateSemaphoreW` -> returns `Some((handle, already_exists))`.
    pub fn create_semaphore_w(
        &mut self,
        initial_count: i32,
        maximum_count: i32,
        name: Option<&str>,
    ) -> Option<(SyncHandle, bool)> {
        if maximum_count <= 0 || initial_count < 0 || initial_count > maximum_count {
            return None;
        }
        if let Some(n) = name {
            if let Some(&existing) = self.named_objects.get(n) {
                return Some((existing, true));
            }
        }
        let h = self.alloc_handle();
        let owned_name = name.map(|s| s.to_string());
        if let Some(ref n) = owned_name {
            self.named_objects.insert(n.clone(), h);
        }
        self.objects.insert(
            h,
            KernelSyncObject::Semaphore {
                count: initial_count,
                maximum_count,
                name: owned_name,
            },
        );
        Some((h, false))
    }

    /// `ReleaseSemaphore` -> returns previous count.
    pub fn release_semaphore(&mut self, handle: SyncHandle, release_count: i32) -> Option<i32> {
        if release_count <= 0 {
            return None;
        }
        match self.objects.get_mut(&handle) {
            Some(KernelSyncObject::Semaphore {
                count,
                maximum_count,
                ..
            }) => {
                let next = count.checked_add(release_count)?;
                if next > *maximum_count {
                    return None;
                }
                let prev = *count;
                *count = next;
                Some(prev)
            }
            _ => None,
        }
    }

    /// `CloseHandle` for sync objects.
    pub fn close_handle(&mut self, handle: SyncHandle) -> bool {
        let Some(obj) = self.objects.remove(&handle) else {
            return false;
        };
        let name = match obj {
            KernelSyncObject::Event { name, .. }
            | KernelSyncObject::Mutex { name, .. }
            | KernelSyncObject::Semaphore { name, .. } => name,
        };
        if let Some(n) = name {
            if self.named_objects.get(&n).copied() == Some(handle) {
                self.named_objects.remove(&n);
            }
        }
        true
    }

    fn is_signaled(&self, handle: SyncHandle, thread_id: ThreadId) -> Option<bool> {
        match self.objects.get(&handle)? {
            KernelSyncObject::Event { signaled, .. } => Some(*signaled),
            KernelSyncObject::Mutex { owner, .. } => {
                Some(owner.is_none() || *owner == Some(thread_id))
            }
            KernelSyncObject::Semaphore { count, .. } => Some(*count > 0),
        }
    }

    fn acquire_signaled(&mut self, handle: SyncHandle, thread_id: ThreadId) -> bool {
        // Returns true if wait was satisfied with WAIT_ABANDONED.
        match self.objects.get_mut(&handle) {
            Some(KernelSyncObject::Event {
                manual_reset,
                signaled,
                ..
            }) => {
                if !*manual_reset {
                    *signaled = false;
                }
                false
            }
            Some(KernelSyncObject::Mutex {
                owner,
                recursion_count,
                abandoned,
                ..
            }) => {
                let was_abandoned = *abandoned;
                *abandoned = false;
                if *owner == Some(thread_id) {
                    *recursion_count = recursion_count.saturating_add(1);
                } else {
                    *owner = Some(thread_id);
                    *recursion_count = 1;
                }
                was_abandoned
            }
            Some(KernelSyncObject::Semaphore { count, .. }) => {
                *count -= 1;
                false
            }
            None => false,
        }
    }

    /// `WaitForSingleObject`
    pub fn wait_for_single_object(
        &mut self,
        handle: SyncHandle,
        thread_id: ThreadId,
        _timeout_ms: u32,
    ) -> u32 {
        let Some(ready) = self.is_signaled(handle, thread_id) else {
            return WAIT_FAILED;
        };
        if !ready {
            return WAIT_TIMEOUT;
        }
        if self.acquire_signaled(handle, thread_id) {
            WAIT_ABANDONED
        } else {
            WAIT_OBJECT_0
        }
    }

    /// `WaitForMultipleObjects`
    pub fn wait_for_multiple_objects(
        &mut self,
        handles: &[SyncHandle],
        wait_all: bool,
        thread_id: ThreadId,
        _timeout_ms: u32,
    ) -> u32 {
        if handles.is_empty() || handles.len() > MAXIMUM_WAIT_OBJECTS {
            return WAIT_FAILED;
        }
        // Validate every handle exists.
        for &h in handles {
            if !self.objects.contains_key(&h) {
                return WAIT_FAILED;
            }
        }
        if wait_all {
            // Win32 forbids duplicate handles in wait_all mode.
            for i in 0..handles.len() {
                for j in (i + 1)..handles.len() {
                    if handles[i] == handles[j] {
                        return WAIT_FAILED;
                    }
                }
            }
            // Check atomically that every handle is signaled before consuming any.
            for &h in handles {
                if !self.is_signaled(h, thread_id).unwrap_or(false) {
                    return WAIT_TIMEOUT;
                }
            }
            let mut any_abandoned = false;
            for &h in handles {
                if self.acquire_signaled(h, thread_id) {
                    any_abandoned = true;
                }
            }
            if any_abandoned {
                WAIT_ABANDONED
            } else {
                WAIT_OBJECT_0
            }
        } else {
            for (idx, &h) in handles.iter().enumerate() {
                if self.is_signaled(h, thread_id).unwrap_or(false) {
                    let abandoned = self.acquire_signaled(h, thread_id);
                    return if abandoned {
                        WAIT_ABANDONED + idx as u32
                    } else {
                        WAIT_OBJECT_0 + idx as u32
                    };
                }
            }
            WAIT_TIMEOUT
        }
    }

    // ---- TLS ----

    /// `TlsAlloc`
    pub fn tls_alloc(&mut self) -> u32 {
        for (idx, used) in self.tls_allocated.iter_mut().enumerate() {
            if !*used {
                *used = true;
                return idx as u32;
            }
        }
        TLS_OUT_OF_INDEXES
    }

    /// `TlsGetValue`
    pub fn tls_get_value(&self, thread_id: ThreadId, index: u32) -> Option<u64> {
        let idx = index as usize;
        if idx >= self.tls_allocated.len() || !self.tls_allocated[idx] {
            return None;
        }
        Some(
            self.tls_values
                .get(&thread_id)
                .and_then(|m| m.get(&index))
                .copied()
                .unwrap_or(0),
        )
    }

    /// `TlsSetValue`
    pub fn tls_set_value(&mut self, thread_id: ThreadId, index: u32, value: u64) -> bool {
        let idx = index as usize;
        if idx >= self.tls_allocated.len() || !self.tls_allocated[idx] {
            return false;
        }
        self.tls_values
            .entry(thread_id)
            .or_default()
            .insert(index, value);
        true
    }

    /// `TlsFree`
    pub fn tls_free(&mut self, index: u32) -> bool {
        let idx = index as usize;
        if idx >= self.tls_allocated.len() || !self.tls_allocated[idx] {
            return false;
        }
        self.tls_allocated[idx] = false;
        for slots in self.tls_values.values_mut() {
            slots.remove(&index);
        }
        true
    }

    // ---- FLS ----

    /// `FlsAlloc`
    pub fn fls_alloc(&mut self, callback_id: Option<u64>) -> u32 {
        for (idx, slot) in self.fls_allocated.iter_mut().enumerate() {
            if slot.is_none() {
                *slot = Some(callback_id);
                return idx as u32;
            }
        }
        FLS_OUT_OF_INDEXES
    }

    /// `FlsGetValue`
    pub fn fls_get_value(&self, fiber_id: FiberId, index: u32) -> Option<u64> {
        let idx = index as usize;
        if idx >= self.fls_allocated.len() || self.fls_allocated[idx].is_none() {
            return None;
        }
        Some(
            self.fls_values
                .get(&fiber_id)
                .and_then(|m| m.get(&index))
                .copied()
                .unwrap_or(0),
        )
    }

    /// `FlsSetValue`
    pub fn fls_set_value(&mut self, fiber_id: FiberId, index: u32, value: u64) -> bool {
        let idx = index as usize;
        if idx >= self.fls_allocated.len() || self.fls_allocated[idx].is_none() {
            return false;
        }
        self.fls_values
            .entry(fiber_id)
            .or_default()
            .insert(index, value);
        true
    }

    /// `FlsFree` -> returns `(callback_id, non_zero_value)` pairs for callbacks that should fire.
    pub fn fls_free(&mut self, index: u32) -> Option<Vec<(u64, u64)>> {
        let idx = index as usize;
        if idx >= self.fls_allocated.len() {
            return None;
        }
        let callback_opt = self.fls_allocated[idx].take()?;
        let mut callbacks = Vec::new();
        for slots in self.fls_values.values_mut() {
            if let Some(val) = slots.remove(&index) {
                if val != 0 {
                    if let Some(cb) = callback_opt {
                        callbacks.push((cb, val));
                    }
                }
            }
        }
        Some(callbacks)
    }
}
