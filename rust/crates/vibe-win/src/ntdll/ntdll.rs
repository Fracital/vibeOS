//! `ntdll.dll` native runtime: virtual memory arena, section objects, `Ldr`
//! module loader table, `RtlHeap` allocator, and `NtQuerySystemInformation`.

use std::collections::BTreeMap;

use super::{Handle, NtStatus};

pub const PAGE_SIZE: usize = 0x1000;
pub const ALLOCATION_GRANULARITY: usize = 0x10000;

// Page protection flags.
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

// Memory allocation / state flags.
pub const MEM_COMMIT: u32 = 0x0000_1000;
pub const MEM_RESERVE: u32 = 0x0000_2000;
pub const MEM_DECOMMIT: u32 = 0x0000_4000;
pub const MEM_RELEASE: u32 = 0x0000_8000;
pub const MEM_FREE: u32 = 0x0001_0000;
pub const MEM_PRIVATE: u32 = 0x0002_0000;
pub const MEM_MAPPED: u32 = 0x0004_0000;
pub const MEM_IMAGE: u32 = 0x0100_0000;

// Section allocation attributes.
pub const SEC_FILE: u32 = 0x0080_0000;
pub const SEC_IMAGE: u32 = 0x0100_0000;
pub const SEC_RESERVE: u32 = 0x0400_0000;
pub const SEC_COMMIT: u32 = 0x0800_0000;

// RtlHeap flags.
pub const HEAP_NO_SERIALIZE: u32 = 0x0000_0001;
pub const HEAP_GENERATE_EXCEPTIONS: u32 = 0x0000_0004;
pub const HEAP_ZERO_MEMORY: u32 = 0x0000_0008;
pub const HEAP_REALLOC_IN_PLACE_ONLY: u32 = 0x0000_0010;

const VM_DEFAULT_BASE: u64 = 0x1000_0000;
const VM_LIMIT: u64 = 0x7FFE_0000;

fn align_up(value: usize, align: usize) -> usize {
    if value == 0 {
        return align;
    }
    (value + align - 1) & !(align - 1)
}

fn align_down_u64(value: u64, align: u64) -> u64 {
    value & !(align - 1)
}

fn is_valid_page_protect(protect: u32) -> bool {
    let base = protect & 0xFF;
    matches!(
        base,
        PAGE_NOACCESS
            | PAGE_READONLY
            | PAGE_READWRITE
            | PAGE_WRITECOPY
            | PAGE_EXECUTE
            | PAGE_EXECUTE_READ
            | PAGE_EXECUTE_READWRITE
            | PAGE_EXECUTE_WRITECOPY
    )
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

/// `MEMORY_BASIC_INFORMATION` returned by `NtQueryVirtualMemory`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryBasicInformation {
    pub base_address: u64,
    pub allocation_base: u64,
    pub allocation_protect: u32,
    pub region_size: usize,
    pub state: u32,
    pub protect: u32,
    pub mem_type: u32,
}

#[derive(Debug, Clone)]
struct PageSlot {
    committed: bool,
    protect: u32,
    data: Option<Box<[u8; PAGE_SIZE]>>,
}

#[derive(Debug, Clone)]
struct VmAllocation {
    base: u64,
    size: usize,
    allocation_protect: u32,
    mem_type: u32,
    pages: Vec<PageSlot>,
    section_handle: Option<Handle>,
    section_offset: usize,
}

#[derive(Debug, Clone)]
struct SectionObject {
    name: Option<String>,
    max_size: usize,
    page_protect: u32,
    allocation_attributes: u32,
    backing: Vec<u8>,
}

/// Loaded module entry in the `Ldr` table.
#[derive(Debug, Clone)]
pub struct LdrModuleEntry {
    pub base_address: u64,
    pub entry_point: u64,
    pub size_of_image: usize,
    pub full_dll_name: String,
    pub base_dll_name: String,
    pub load_count: u32,
    pub exports: BTreeMap<String, u64>,
    pub ordinals: BTreeMap<u16, u64>,
}

#[derive(Debug, Clone)]
struct HeapBlock {
    size: usize,
    data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct RtlHeap {
    flags: u32,
    max_size: usize,
    next_addr: u64,
    allocated_bytes: usize,
    blocks: BTreeMap<u64, HeapBlock>,
}

/// `SYSTEM_INFORMATION_CLASS` values supported by `NtQuerySystemInformation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemInformationClass {
    SystemBasicInformation = 0,
    SystemProcessorInformation = 1,
    SystemTimeOfDayInformation = 3,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemBasicInformation {
    pub timer_resolution: u32,
    pub page_size: u32,
    pub number_of_physical_pages: u32,
    pub lowest_physical_page_number: u32,
    pub highest_physical_page_number: u32,
    pub allocation_granularity: u32,
    pub minimum_user_mode_address: u64,
    pub maximum_user_mode_address: u64,
    pub active_processors_affinity_mask: u64,
    pub number_of_processors: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemProcessorInformation {
    pub processor_architecture: u16,
    pub processor_level: u16,
    pub processor_revision: u16,
    pub maximum_processors: u16,
    pub processor_feature_bits: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemTimeOfDayInformation {
    pub boot_time: i64,
    pub current_time: i64,
    pub time_zone_bias: i64,
    pub time_zone_id: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SystemInformation {
    Basic(SystemBasicInformation),
    Processor(SystemProcessorInformation),
    TimeOfDay(SystemTimeOfDayInformation),
}

/// Core `ntdll.dll` runtime.
pub struct NtRuntime {
    allocations: BTreeMap<u64, VmAllocation>,
    next_vm_cursor: u64,
    next_handle: u64,
    sections: BTreeMap<Handle, SectionObject>,
    named_sections: BTreeMap<String, Handle>,
    modules: BTreeMap<u64, LdrModuleEntry>,
    next_module_base: u64,
    heaps: BTreeMap<Handle, RtlHeap>,
    next_heap_base: u64,
    default_process_heap: Handle,
    boot_time_100ns: i64,
    current_time_100ns: i64,
    processor_count: u8,
}

impl Default for NtRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl NtRuntime {
    pub fn new() -> Self {
        let mut rt = Self {
            allocations: BTreeMap::new(),
            next_vm_cursor: VM_DEFAULT_BASE,
            next_handle: 0x0000_0100,
            sections: BTreeMap::new(),
            named_sections: BTreeMap::new(),
            modules: BTreeMap::new(),
            next_module_base: 0x7000_0000,
            heaps: BTreeMap::new(),
            next_heap_base: 0x0200_0000,
            default_process_heap: Handle::NULL,
            // 2026-01-01T00:00:00Z in Windows FILETIME (100ns ticks since 1601-01-01).
            boot_time_100ns: 134_116_992_000_000_000,
            current_time_100ns: 134_116_992_000_000_000,
            processor_count: 4,
        };
        let heap = rt
            .rtl_create_heap(0, 0x10000, 0)
            .expect("default process heap creation");
        rt.default_process_heap = heap;
        rt
    }

    pub fn process_heap(&self) -> Handle {
        self.default_process_heap
    }

    pub fn advance_time_100ns(&mut self, delta: i64) {
        self.current_time_100ns = self.current_time_100ns.saturating_add(delta);
    }

    fn alloc_handle(&mut self) -> Handle {
        let h = Handle(self.next_handle);
        self.next_handle += 4;
        h
    }

    fn range_overlaps(&self, start: u64, size: usize) -> bool {
        let end = start.saturating_add(size as u64);
        for alloc in self.allocations.values() {
            let a_end = alloc.base.saturating_add(alloc.size as u64);
            if start < a_end && alloc.base < end {
                return true;
            }
        }
        false
    }

    fn find_free_region(&mut self, size: usize) -> Option<u64> {
        let aligned_size = align_up(size, ALLOCATION_GRANULARITY);
        let mut cursor = align_down_u64(self.next_vm_cursor, ALLOCATION_GRANULARITY as u64);
        for _ in 0..2 {
            while cursor.saturating_add(aligned_size as u64) <= VM_LIMIT {
                if !self.range_overlaps(cursor, aligned_size) {
                    self.next_vm_cursor = cursor.saturating_add(aligned_size as u64);
                    return Some(cursor);
                }
                cursor = cursor.saturating_add(ALLOCATION_GRANULARITY as u64);
            }
            cursor = VM_DEFAULT_BASE;
        }
        None
    }

    fn find_allocation_containing(&self, address: u64) -> Option<u64> {
        for (&base, alloc) in self.allocations.range(..=address).rev() {
            let end = base.saturating_add(alloc.size as u64);
            if address >= base && address < end {
                return Some(base);
            }
            break;
        }
        None
    }

    /// `NtAllocateVirtualMemory`: reserve and/or commit pages in the arena.
    pub fn nt_allocate_virtual_memory(
        &mut self,
        base_address: Option<u64>,
        size: usize,
        allocation_type: u32,
        protect: u32,
    ) -> Result<(u64, usize), NtStatus> {
        if size == 0 {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        if !is_valid_page_protect(protect) {
            return Err(NtStatus::STATUS_INVALID_PAGE_PROTECTION);
        }
        let want_reserve = (allocation_type & MEM_RESERVE) != 0;
        let want_commit = (allocation_type & MEM_COMMIT) != 0;
        if !want_reserve && !want_commit {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }

        // Committing pages inside an already-reserved allocation.
        if want_commit && !want_reserve {
            if let Some(req_addr) = base_address.filter(|&a| a != 0) {
                if let Some(alloc_base) = self.find_allocation_containing(req_addr) {
                    let page_start = align_down_u64(req_addr, PAGE_SIZE as u64);
                    let page_end = align_up(
                        ((req_addr - page_start) as usize) + size,
                        PAGE_SIZE,
                    );
                    let alloc = self.allocations.get_mut(&alloc_base).unwrap();
                    let start_idx = ((page_start - alloc_base) as usize) / PAGE_SIZE;
                    let count = page_end / PAGE_SIZE;
                    if start_idx + count > alloc.pages.len() {
                        return Err(NtStatus::STATUS_CONFLICTING_ADDRESSES);
                    }
                    for p in &mut alloc.pages[start_idx..start_idx + count] {
                        p.committed = true;
                        p.protect = protect;
                        if p.data.is_none() {
                            p.data = Some(Box::new([0u8; PAGE_SIZE]));
                        }
                    }
                    return Ok((page_start, count * PAGE_SIZE));
                }
            }
        }

        let region_size = align_up(size, PAGE_SIZE);
        let base = match base_address.filter(|&a| a != 0) {
            Some(addr) => {
                let aligned = align_down_u64(addr, ALLOCATION_GRANULARITY as u64);
                if self.range_overlaps(aligned, region_size) {
                    return Err(NtStatus::STATUS_CONFLICTING_ADDRESSES);
                }
                aligned
            }
            None => self
                .find_free_region(region_size)
                .ok_or(NtStatus::STATUS_NO_MEMORY)?,
        };

        let page_count = region_size / PAGE_SIZE;
        let mut pages = Vec::with_capacity(page_count);
        for _ in 0..page_count {
            pages.push(PageSlot {
                committed: want_commit,
                protect: if want_commit { protect } else { 0 },
                data: if want_commit {
                    Some(Box::new([0u8; PAGE_SIZE]))
                } else {
                    None
                },
            });
        }

        self.allocations.insert(
            base,
            VmAllocation {
                base,
                size: region_size,
                allocation_protect: protect,
                mem_type: MEM_PRIVATE,
                pages,
                section_handle: None,
                section_offset: 0,
            },
        );
        Ok((base, region_size))
    }

    /// `NtProtectVirtualMemory`: update protection flags on committed pages, returning old protect.
    pub fn nt_protect_virtual_memory(
        &mut self,
        base_address: u64,
        size: usize,
        new_protect: u32,
    ) -> Result<u32, NtStatus> {
        if size == 0 || !is_valid_page_protect(new_protect) {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        let alloc_base = self
            .find_allocation_containing(base_address)
            .ok_or(NtStatus::STATUS_MEMORY_NOT_ALLOCATED)?;
        let page_start = align_down_u64(base_address, PAGE_SIZE as u64);
        let span = align_up(((base_address - page_start) as usize) + size, PAGE_SIZE);
        let alloc = self.allocations.get_mut(&alloc_base).unwrap();
        let start_idx = ((page_start - alloc_base) as usize) / PAGE_SIZE;
        let count = span / PAGE_SIZE;
        if start_idx + count > alloc.pages.len() {
            return Err(NtStatus::STATUS_CONFLICTING_ADDRESSES);
        }
        for p in &alloc.pages[start_idx..start_idx + count] {
            if !p.committed {
                return Err(NtStatus::STATUS_MEMORY_NOT_ALLOCATED);
            }
        }
        let old_protect = alloc.pages[start_idx].protect;
        for p in &mut alloc.pages[start_idx..start_idx + count] {
            p.protect = new_protect;
        }
        Ok(old_protect)
    }

    /// `NtFreeVirtualMemory`: decommit pages (`MEM_DECOMMIT`) or release an entire allocation (`MEM_RELEASE`).
    pub fn nt_free_virtual_memory(
        &mut self,
        base_address: u64,
        size: usize,
        free_type: u32,
    ) -> Result<(), NtStatus> {
        if free_type == MEM_RELEASE {
            if size != 0 {
                return Err(NtStatus::STATUS_INVALID_PARAMETER);
            }
            if self.allocations.remove(&base_address).is_some() {
                return Ok(());
            }
            return Err(NtStatus::STATUS_MEMORY_NOT_ALLOCATED);
        }
        if free_type == MEM_DECOMMIT {
            let alloc_base = self
                .find_allocation_containing(base_address)
                .ok_or(NtStatus::STATUS_MEMORY_NOT_ALLOCATED)?;
            let alloc = self.allocations.get_mut(&alloc_base).unwrap();
            let (start_idx, count) = if size == 0 && base_address == alloc_base {
                (0, alloc.pages.len())
            } else {
                let page_start = align_down_u64(base_address, PAGE_SIZE as u64);
                let span = align_up(((base_address - page_start) as usize) + size, PAGE_SIZE);
                let idx = ((page_start - alloc_base) as usize) / PAGE_SIZE;
                let cnt = span / PAGE_SIZE;
                if idx + cnt > alloc.pages.len() {
                    return Err(NtStatus::STATUS_UNABLE_TO_FREE_VM);
                }
                (idx, cnt)
            };
            for p in &mut alloc.pages[start_idx..start_idx + count] {
                p.committed = false;
                p.protect = 0;
                p.data = None;
            }
            return Ok(());
        }
        Err(NtStatus::STATUS_INVALID_PARAMETER)
    }

    /// `NtQueryVirtualMemory` (`MemoryBasicInformation`).
    pub fn nt_query_virtual_memory(&self, address: u64) -> Result<MemoryBasicInformation, NtStatus> {
        let page_addr = align_down_u64(address, PAGE_SIZE as u64);
        if let Some(alloc_base) = self.find_allocation_containing(page_addr) {
            let alloc = &self.allocations[&alloc_base];
            let start_idx = ((page_addr - alloc_base) as usize) / PAGE_SIZE;
            let first = &alloc.pages[start_idx];
            let mut end_idx = start_idx + 1;
            while end_idx < alloc.pages.len()
                && alloc.pages[end_idx].committed == first.committed
                && alloc.pages[end_idx].protect == first.protect
            {
                end_idx += 1;
            }
            return Ok(MemoryBasicInformation {
                base_address: page_addr,
                allocation_base: alloc_base,
                allocation_protect: alloc.allocation_protect,
                region_size: (end_idx - start_idx) * PAGE_SIZE,
                state: if first.committed { MEM_COMMIT } else { MEM_RESERVE },
                protect: if first.committed { first.protect } else { 0 },
                mem_type: alloc.mem_type,
            });
        }

        // Unallocated (MEM_FREE) region up to the next allocation or VM_LIMIT.
        let next_base = self
            .allocations
            .range(page_addr..)
            .next()
            .map(|(&b, _)| b)
            .unwrap_or(VM_LIMIT);
        let region_size = next_base.saturating_sub(page_addr) as usize;
        Ok(MemoryBasicInformation {
            base_address: page_addr,
            allocation_base: 0,
            allocation_protect: 0,
            region_size,
            state: MEM_FREE,
            protect: PAGE_NOACCESS,
            mem_type: 0,
        })
    }

    /// Read bytes from committed virtual memory, enforcing page protections.
    pub fn read_memory(&self, addr: u64, len: usize) -> Result<Vec<u8>, NtStatus> {
        let mut out = Vec::with_capacity(len);
        let mut cur = addr;
        let mut remaining = len;
        while remaining > 0 {
            let alloc_base = self
                .find_allocation_containing(cur)
                .ok_or(NtStatus::STATUS_ACCESS_VIOLATION)?;
            let alloc = &self.allocations[&alloc_base];
            let page_idx = ((cur - alloc_base) as usize) / PAGE_SIZE;
            let page_off = ((cur - alloc_base) as usize) % PAGE_SIZE;
            let page = alloc
                .pages
                .get(page_idx)
                .ok_or(NtStatus::STATUS_ACCESS_VIOLATION)?;
            if !page.committed || !protect_allows_read(page.protect) {
                return Err(NtStatus::STATUS_ACCESS_VIOLATION);
            }
            let chunk = remaining.min(PAGE_SIZE - page_off);
            let data = page.data.as_ref().ok_or(NtStatus::STATUS_ACCESS_VIOLATION)?;
            out.extend_from_slice(&data[page_off..page_off + chunk]);
            cur += chunk as u64;
            remaining -= chunk;
        }
        Ok(out)
    }

    /// Write bytes into committed virtual memory, enforcing page protections.
    pub fn write_memory(&mut self, addr: u64, data: &[u8]) -> Result<(), NtStatus> {
        let mut cur = addr;
        let mut offset = 0usize;
        while offset < data.len() {
            let alloc_base = self
                .find_allocation_containing(cur)
                .ok_or(NtStatus::STATUS_ACCESS_VIOLATION)?;
            let alloc = self.allocations.get_mut(&alloc_base).unwrap();
            let page_idx = ((cur - alloc_base) as usize) / PAGE_SIZE;
            let page_off = ((cur - alloc_base) as usize) % PAGE_SIZE;
            let page = alloc
                .pages
                .get_mut(page_idx)
                .ok_or(NtStatus::STATUS_ACCESS_VIOLATION)?;
            if !page.committed || !protect_allows_write(page.protect) {
                return Err(NtStatus::STATUS_ACCESS_VIOLATION);
            }
            let chunk = (data.len() - offset).min(PAGE_SIZE - page_off);
            let buf = page.data.as_mut().ok_or(NtStatus::STATUS_ACCESS_VIOLATION)?;
            buf[page_off..page_off + chunk].copy_from_slice(&data[offset..offset + chunk]);
            cur += chunk as u64;
            offset += chunk;
        }
        Ok(())
    }

    // --- Section objects ---

    /// `NtCreateSection`: create a pagefile-backed or named memory section.
    pub fn nt_create_section(
        &mut self,
        name: Option<&str>,
        maximum_size: usize,
        page_protect: u32,
        allocation_attributes: u32,
        initial_data: Option<&[u8]>,
    ) -> Result<Handle, NtStatus> {
        if !is_valid_page_protect(page_protect) {
            return Err(NtStatus::STATUS_INVALID_PAGE_PROTECTION);
        }
        let effective_size = align_up(
            maximum_size.max(initial_data.map_or(0, |d| d.len())),
            PAGE_SIZE,
        );
        if let Some(n) = name {
            let key = n.to_ascii_lowercase();
            if self.named_sections.contains_key(&key) {
                return Err(NtStatus::STATUS_OBJECT_NAME_COLLISION);
            }
        }
        let mut backing = vec![0u8; effective_size];
        if let Some(init) = initial_data {
            let copy_len = init.len().min(effective_size);
            backing[..copy_len].copy_from_slice(&init[..copy_len]);
        }
        let handle = self.alloc_handle();
        if let Some(n) = name {
            self.named_sections.insert(n.to_ascii_lowercase(), handle);
        }
        self.sections.insert(
            handle,
            SectionObject {
                name: name.map(|s| s.to_string()),
                max_size: effective_size,
                page_protect,
                allocation_attributes,
                backing,
            },
        );
        Ok(handle)
    }

    /// `NtOpenSection`: open an existing named section.
    pub fn nt_open_section(&self, name: &str) -> Result<Handle, NtStatus> {
        self.named_sections
            .get(&name.to_ascii_lowercase())
            .copied()
            .ok_or(NtStatus::STATUS_OBJECT_NAME_NOT_FOUND)
    }

    /// `NtMapViewOfSection`: map a view of a section into the virtual memory arena.
    pub fn nt_map_view_of_section(
        &mut self,
        section: Handle,
        base_address: Option<u64>,
        section_offset: usize,
        view_size: usize,
        protect: u32,
    ) -> Result<(u64, usize), NtStatus> {
        if !is_valid_page_protect(protect) {
            return Err(NtStatus::STATUS_INVALID_PAGE_PROTECTION);
        }
        let sec = self
            .sections
            .get(&section)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        if section_offset >= sec.max_size {
            return Err(NtStatus::STATUS_INVALID_PARAMETER);
        }
        let map_size = if view_size == 0 {
            sec.max_size - section_offset
        } else {
            align_up(view_size, PAGE_SIZE).min(sec.max_size - section_offset)
        };
        let backing_slice = sec.backing[section_offset..section_offset + map_size].to_vec();
        let mem_type = if (sec.allocation_attributes & SEC_IMAGE) != 0 {
            MEM_IMAGE
        } else {
            MEM_MAPPED
        };

        let base = match base_address.filter(|&a| a != 0) {
            Some(addr) => {
                let aligned = align_down_u64(addr, ALLOCATION_GRANULARITY as u64);
                if self.range_overlaps(aligned, map_size) {
                    return Err(NtStatus::STATUS_CONFLICTING_ADDRESSES);
                }
                aligned
            }
            None => self
                .find_free_region(map_size)
                .ok_or(NtStatus::STATUS_NO_MEMORY)?,
        };

        let page_count = map_size / PAGE_SIZE;
        let mut pages = Vec::with_capacity(page_count);
        for i in 0..page_count {
            let mut buf = Box::new([0u8; PAGE_SIZE]);
            let off = i * PAGE_SIZE;
            buf.copy_from_slice(&backing_slice[off..off + PAGE_SIZE]);
            pages.push(PageSlot {
                committed: true,
                protect,
                data: Some(buf),
            });
        }

        self.allocations.insert(
            base,
            VmAllocation {
                base,
                size: map_size,
                allocation_protect: protect,
                mem_type,
                pages,
                section_handle: Some(section),
                section_offset,
            },
        );
        Ok((base, map_size))
    }

    /// `NtUnmapViewOfSection`: flush mapped pages back to the section and unmap the view.
    pub fn nt_unmap_view_of_section(&mut self, base_address: u64) -> Result<(), NtStatus> {
        let alloc = self
            .allocations
            .remove(&base_address)
            .ok_or(NtStatus::STATUS_MEMORY_NOT_ALLOCATED)?;
        if let Some(sec_handle) = alloc.section_handle {
            if let Some(sec) = self.sections.get_mut(&sec_handle) {
                for (i, page) in alloc.pages.iter().enumerate() {
                    if let Some(data) = &page.data {
                        let dst_off = alloc.section_offset + i * PAGE_SIZE;
                        if dst_off + PAGE_SIZE <= sec.backing.len() {
                            sec.backing[dst_off..dst_off + PAGE_SIZE].copy_from_slice(&data[..]);
                        }
                    }
                }
            }
        }
        Ok(())
    }

    /// `NtClose`: close a section handle.
    pub fn nt_close(&mut self, handle: Handle) -> Result<(), NtStatus> {
        if let Some(sec) = self.sections.remove(&handle) {
            if let Some(name) = sec.name {
                self.named_sections.remove(&name.to_ascii_lowercase());
            }
            return Ok(());
        }
        Err(NtStatus::STATUS_INVALID_HANDLE)
    }

    // --- Ldr module loader table ---

    fn normalize_dll_name(name: &str) -> String {
        let leaf = name.rsplit(['\\', '/']).next().unwrap_or(name);
        let lower = leaf.to_ascii_lowercase();
        if lower.contains('.') {
            lower
        } else {
            format!("{lower}.dll")
        }
    }

    /// Register a module (with exports and ordinals) into the `Ldr` loader table.
    pub fn ldr_register_module(
        &mut self,
        full_dll_name: &str,
        base_address: Option<u64>,
        size_of_image: usize,
        entry_point: u64,
        exports: BTreeMap<String, u64>,
        ordinals: BTreeMap<u16, u64>,
    ) -> u64 {
        let base_dll_name = Self::normalize_dll_name(full_dll_name);
        let base = base_address.unwrap_or_else(|| {
            let b = self.next_module_base;
            self.next_module_base += align_up(size_of_image.max(ALLOCATION_GRANULARITY), ALLOCATION_GRANULARITY) as u64;
            b
        });
        let entry = LdrModuleEntry {
            base_address: base,
            entry_point,
            size_of_image: size_of_image.max(PAGE_SIZE),
            full_dll_name: full_dll_name.to_string(),
            base_dll_name,
            load_count: 1,
            exports,
            ordinals,
        };
        self.modules.insert(base, entry);
        base
    }

    /// `LdrLoadDll`: return existing handle (incrementing load count) or report not found.
    pub fn ldr_load_dll(&mut self, dll_name: &str) -> Result<u64, NtStatus> {
        let target = Self::normalize_dll_name(dll_name);
        for (&base, entry) in &mut self.modules {
            if entry.base_dll_name == target {
                entry.load_count = entry.load_count.saturating_add(1);
                return Ok(base);
            }
        }
        Err(NtStatus::STATUS_DLL_NOT_FOUND)
    }

    /// `LdrUnloadDll`: decrement load count and remove module when it reaches zero.
    pub fn ldr_unload_dll(&mut self, base_address: u64) -> Result<(), NtStatus> {
        let remove = match self.modules.get_mut(&base_address) {
            Some(entry) => {
                entry.load_count = entry.load_count.saturating_sub(1);
                entry.load_count == 0
            }
            None => return Err(NtStatus::STATUS_DLL_NOT_FOUND),
        };
        if remove {
            self.modules.remove(&base_address);
        }
        Ok(())
    }

    /// `LdrGetDllHandle`: look up an already-loaded module by name.
    pub fn ldr_get_dll_handle(&self, dll_name: &str) -> Result<u64, NtStatus> {
        let target = Self::normalize_dll_name(dll_name);
        for (&base, entry) in &self.modules {
            if entry.base_dll_name == target {
                return Ok(base);
            }
        }
        Err(NtStatus::STATUS_DLL_NOT_FOUND)
    }

    /// `LdrGetProcedureAddress`: resolve an export by name or ordinal.
    pub fn ldr_get_procedure_address(
        &self,
        module_base: u64,
        name: Option<&str>,
        ordinal: Option<u16>,
    ) -> Result<u64, NtStatus> {
        let entry = self
            .modules
            .get(&module_base)
            .ok_or(NtStatus::STATUS_DLL_NOT_FOUND)?;
        if let Some(proc_name) = name {
            return entry
                .exports
                .get(proc_name)
                .copied()
                .ok_or(NtStatus::STATUS_PROCEDURE_NOT_FOUND);
        }
        if let Some(ord) = ordinal {
            return entry
                .ordinals
                .get(&ord)
                .copied()
                .ok_or(NtStatus::STATUS_PROCEDURE_NOT_FOUND);
        }
        Err(NtStatus::STATUS_INVALID_PARAMETER)
    }

    // --- RtlHeap allocator ---

    /// `RtlCreateHeap`: create a managed heap arena.
    pub fn rtl_create_heap(
        &mut self,
        flags: u32,
        _initial_size: usize,
        maximum_size: usize,
    ) -> Result<Handle, NtStatus> {
        let handle = Handle(self.next_heap_base);
        self.next_heap_base += 0x0100_0000;
        self.heaps.insert(
            handle,
            RtlHeap {
                flags,
                max_size: maximum_size,
                next_addr: handle.0 + 0x100,
                allocated_bytes: 0,
                blocks: BTreeMap::new(),
            },
        );
        Ok(handle)
    }

    /// `RtlDestroyHeap`: destroy a heap arena (refusing the default process heap).
    pub fn rtl_destroy_heap(&mut self, heap: Handle) -> Result<(), NtStatus> {
        if heap == self.default_process_heap {
            return Err(NtStatus::STATUS_ACCESS_DENIED);
        }
        self.heaps
            .remove(&heap)
            .map(|_| ())
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)
    }

    /// `RtlAllocateHeap`: allocate a block from a heap.
    pub fn rtl_allocate_heap(
        &mut self,
        heap: Handle,
        flags: u32,
        size: usize,
    ) -> Result<u64, NtStatus> {
        let h = self
            .heaps
            .get_mut(&heap)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        let alloc_size = size.max(1);
        if h.max_size > 0 && h.allocated_bytes + alloc_size > h.max_size {
            return Err(NtStatus::STATUS_NO_MEMORY);
        }
        let addr = h.next_addr;
        let stride = align_up(alloc_size, 16) as u64;
        h.next_addr = h.next_addr.saturating_add(stride);
        h.allocated_bytes += alloc_size;

        let zero_mem = ((h.flags | flags) & HEAP_ZERO_MEMORY) != 0;
        let fill = if zero_mem { 0x00 } else { 0xCD };
        h.blocks.insert(
            addr,
            HeapBlock {
                size,
                data: vec![fill; size],
            },
        );
        Ok(addr)
    }

    /// `RtlReAllocateHeap`: resize an existing heap block, preserving its contents.
    pub fn rtl_reallocate_heap(
        &mut self,
        heap: Handle,
        flags: u32,
        ptr: u64,
        new_size: usize,
    ) -> Result<u64, NtStatus> {
        let h = self
            .heaps
            .get_mut(&heap)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        let old_block = h
            .blocks
            .get(&ptr)
            .ok_or(NtStatus::STATUS_INVALID_PARAMETER)?;
        let old_size = old_block.size;
        let old_alloc = old_size.max(1);
        let new_alloc = new_size.max(1);
        if h.max_size > 0 && h.allocated_bytes - old_alloc + new_alloc > h.max_size {
            return Err(NtStatus::STATUS_NO_MEMORY);
        }

        let zero_mem = ((h.flags | flags) & HEAP_ZERO_MEMORY) != 0;
        let fill = if zero_mem { 0x00 } else { 0xCD };

        if (flags & HEAP_REALLOC_IN_PLACE_ONLY) != 0 && new_size > old_size {
            return Err(NtStatus::STATUS_NO_MEMORY);
        }

        let mut old_data = h.blocks.remove(&ptr).unwrap().data;
        h.allocated_bytes = h.allocated_bytes - old_alloc + new_alloc;
        if new_size > old_data.len() {
            old_data.resize(new_size, fill);
        } else {
            old_data.truncate(new_size);
        }

        let target_addr = if new_size <= old_size {
            ptr
        } else {
            let a = h.next_addr;
            h.next_addr = h.next_addr.saturating_add(align_up(new_alloc, 16) as u64);
            a
        };

        h.blocks.insert(
            target_addr,
            HeapBlock {
                size: new_size,
                data: old_data,
            },
        );
        Ok(target_addr)
    }

    /// `RtlFreeHeap`: free a block previously allocated from `heap`.
    pub fn rtl_free_heap(&mut self, heap: Handle, ptr: u64) -> Result<(), NtStatus> {
        let h = self
            .heaps
            .get_mut(&heap)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        if ptr == 0 {
            return Ok(());
        }
        let block = h
            .blocks
            .remove(&ptr)
            .ok_or(NtStatus::STATUS_INVALID_PARAMETER)?;
        h.allocated_bytes = h.allocated_bytes.saturating_sub(block.size.max(1));
        Ok(())
    }

    /// `RtlSizeHeap`: query the byte size of an allocated heap block.
    pub fn rtl_size_heap(&self, heap: Handle, ptr: u64) -> Result<usize, NtStatus> {
        let h = self
            .heaps
            .get(&heap)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        h.blocks
            .get(&ptr)
            .map(|b| b.size)
            .ok_or(NtStatus::STATUS_INVALID_PARAMETER)
    }

    /// Read bytes from a heap block.
    pub fn rtl_heap_read(&self, heap: Handle, ptr: u64) -> Result<&[u8], NtStatus> {
        let h = self
            .heaps
            .get(&heap)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        h.blocks
            .get(&ptr)
            .map(|b| b.data.as_slice())
            .ok_or(NtStatus::STATUS_INVALID_PARAMETER)
    }

    /// Write bytes into a heap block at `offset`.
    pub fn rtl_heap_write(
        &mut self,
        heap: Handle,
        ptr: u64,
        offset: usize,
        data: &[u8],
    ) -> Result<(), NtStatus> {
        let h = self
            .heaps
            .get_mut(&heap)
            .ok_or(NtStatus::STATUS_INVALID_HANDLE)?;
        let block = h
            .blocks
            .get_mut(&ptr)
            .ok_or(NtStatus::STATUS_INVALID_PARAMETER)?;
        if offset.saturating_add(data.len()) > block.data.len() {
            return Err(NtStatus::STATUS_BUFFER_TOO_SMALL);
        }
        block.data[offset..offset + data.len()].copy_from_slice(data);
        Ok(())
    }

    // --- NtQuerySystemInformation ---

    /// `NtQuerySystemInformation` for Basic, Processor, and TimeOfDay classes.
    pub fn nt_query_system_information(
        &self,
        class: SystemInformationClass,
    ) -> Result<SystemInformation, NtStatus> {
        match class {
            SystemInformationClass::SystemBasicInformation => {
                let total_pages = (512 * 1024 * 1024) / PAGE_SIZE;
                let mask = (1u64 << self.processor_count.min(63)) - 1;
                Ok(SystemInformation::Basic(SystemBasicInformation {
                    timer_resolution: 156_250,
                    page_size: PAGE_SIZE as u32,
                    number_of_physical_pages: total_pages as u32,
                    lowest_physical_page_number: 1,
                    highest_physical_page_number: total_pages as u32,
                    allocation_granularity: ALLOCATION_GRANULARITY as u32,
                    minimum_user_mode_address: 0x0001_0000,
                    maximum_user_mode_address: VM_LIMIT - 1,
                    active_processors_affinity_mask: mask,
                    number_of_processors: self.processor_count,
                }))
            }
            SystemInformationClass::SystemProcessorInformation => {
                Ok(SystemInformation::Processor(SystemProcessorInformation {
                    processor_architecture: 9, // PROCESSOR_ARCHITECTURE_AMD64
                    processor_level: 6,
                    processor_revision: 0x3A09,
                    maximum_processors: self.processor_count as u16,
                    processor_feature_bits: 0x0003_FBFB,
                }))
            }
            SystemInformationClass::SystemTimeOfDayInformation => {
                Ok(SystemInformation::TimeOfDay(SystemTimeOfDayInformation {
                    boot_time: self.boot_time_100ns,
                    current_time: self.current_time_100ns,
                    time_zone_bias: 0,
                    time_zone_id: 0,
                }))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vm_reserve_commit_protect_read_write_free() {
        let mut rt = NtRuntime::new();

        // Reserve 16 KiB without committing.
        let (base, size) = rt
            .nt_allocate_virtual_memory(None, 0x4000, MEM_RESERVE, PAGE_READWRITE)
            .unwrap();
        assert_eq!(size, 0x4000);
        let mbi = rt.nt_query_virtual_memory(base).unwrap();
        assert_eq!(mbi.state, MEM_RESERVE);
        assert_eq!(mbi.region_size, 0x4000);
        assert_eq!(
            rt.read_memory(base, 4),
            Err(NtStatus::STATUS_ACCESS_VIOLATION)
        );

        // Commit the first 8 KiB.
        let (cbase, csize) = rt
            .nt_allocate_virtual_memory(Some(base), 0x2000, MEM_COMMIT, PAGE_READWRITE)
            .unwrap();
        assert_eq!(cbase, base);
        assert_eq!(csize, 0x2000);

        rt.write_memory(base + 16, b"vibeOS-ntdll").unwrap();
        assert_eq!(rt.read_memory(base + 16, 12).unwrap(), b"vibeOS-ntdll");

        // Switch first page to PAGE_READONLY and verify write fails.
        let old = rt
            .nt_protect_virtual_memory(base, PAGE_SIZE, PAGE_READONLY)
            .unwrap();
        assert_eq!(old, PAGE_READWRITE);
        assert_eq!(
            rt.write_memory(base, b"fail"),
            Err(NtStatus::STATUS_ACCESS_VIOLATION)
        );
        assert_eq!(rt.read_memory(base + 16, 12).unwrap(), b"vibeOS-ntdll");

        // Query split regions.
        let mbi0 = rt.nt_query_virtual_memory(base).unwrap();
        assert_eq!(mbi0.state, MEM_COMMIT);
        assert_eq!(mbi0.protect, PAGE_READONLY);
        assert_eq!(mbi0.region_size, PAGE_SIZE);

        let mbi1 = rt.nt_query_virtual_memory(base + PAGE_SIZE as u64).unwrap();
        assert_eq!(mbi1.state, MEM_COMMIT);
        assert_eq!(mbi1.protect, PAGE_READWRITE);

        // Decommit and then release.
        rt.nt_free_virtual_memory(base, 0x2000, MEM_DECOMMIT).unwrap();
        assert_eq!(
            rt.nt_query_virtual_memory(base).unwrap().state,
            MEM_RESERVE
        );
        rt.nt_free_virtual_memory(base, 0, MEM_RELEASE).unwrap();
        assert_eq!(rt.nt_query_virtual_memory(base).unwrap().state, MEM_FREE);
    }

    #[test]
    fn section_create_map_unmap_persists_writes() {
        let mut rt = NtRuntime::new();
        let sec = rt
            .nt_create_section(
                Some("\\BaseNamedObjects\\SharedMem"),
                0x2000,
                PAGE_READWRITE,
                SEC_COMMIT,
                Some(b"HELLO_SECTION"),
            )
            .unwrap();
        assert_eq!(
            rt.nt_open_section("\\BaseNamedObjects\\sharedmem").unwrap(),
            sec
        );

        let (view1, sz1) = rt
            .nt_map_view_of_section(sec, None, 0, 0x2000, PAGE_READWRITE)
            .unwrap();
        assert_eq!(sz1, 0x2000);
        assert_eq!(rt.read_memory(view1, 13).unwrap(), b"HELLO_SECTION");
        rt.write_memory(view1, b"UPDATED_BYTES").unwrap();
        rt.nt_unmap_view_of_section(view1).unwrap();

        let (view2, _) = rt
            .nt_map_view_of_section(sec, None, 0, 0x2000, PAGE_READONLY)
            .unwrap();
        assert_eq!(rt.read_memory(view2, 13).unwrap(), b"UPDATED_BYTES");
        rt.nt_unmap_view_of_section(view2).unwrap();
        rt.nt_close(sec).unwrap();
        assert_eq!(
            rt.nt_open_section("\\BaseNamedObjects\\SharedMem"),
            Err(NtStatus::STATUS_OBJECT_NAME_NOT_FOUND)
        );
    }

    #[test]
    fn ldr_module_register_load_resolve_unload() {
        let mut rt = NtRuntime::new();
        let mut exports = BTreeMap::new();
        exports.insert("NtClose".to_string(), 0x7700_1000);
        let mut ordinals = BTreeMap::new();
        ordinals.insert(1, 0x7700_1000);

        let base = rt.ldr_register_module(
            "C:\\Windows\\System32\\ntdll.dll",
            Some(0x7700_0000),
            0x20000,
            0x7700_0100,
            exports,
            ordinals,
        );
        assert_eq!(rt.ldr_get_dll_handle("NTDLL").unwrap(), base);
        assert_eq!(rt.ldr_load_dll("ntdll.dll").unwrap(), base);
        assert_eq!(
            rt.ldr_get_procedure_address(base, Some("NtClose"), None)
                .unwrap(),
            0x7700_1000
        );
        assert_eq!(
            rt.ldr_get_procedure_address(base, None, Some(1)).unwrap(),
            0x7700_1000
        );
        assert_eq!(
            rt.ldr_get_procedure_address(base, Some("Missing"), None),
            Err(NtStatus::STATUS_PROCEDURE_NOT_FOUND)
        );

        // Two load refs: first unload keeps it, second removes it.
        rt.ldr_unload_dll(base).unwrap();
        assert_eq!(rt.ldr_get_dll_handle("ntdll.dll").unwrap(), base);
        rt.ldr_unload_dll(base).unwrap();
        assert_eq!(
            rt.ldr_get_dll_handle("ntdll.dll"),
            Err(NtStatus::STATUS_DLL_NOT_FOUND)
        );
    }

    #[test]
    fn rtl_heap_alloc_realloc_free_and_limit() {
        let mut rt = NtRuntime::new();
        let heap = rt.rtl_create_heap(0, 4096, 128).unwrap();
        let p = rt.rtl_allocate_heap(heap, HEAP_ZERO_MEMORY, 32).unwrap();
        assert_eq!(rt.rtl_size_heap(heap, p).unwrap(), 32);
        assert!(rt.rtl_heap_read(heap, p).unwrap().iter().all(|&b| b == 0));

        rt.rtl_heap_write(heap, p, 0, b"hello heap").unwrap();
        let p2 = rt
            .rtl_reallocate_heap(heap, HEAP_ZERO_MEMORY, p, 64)
            .unwrap();
        assert_eq!(rt.rtl_size_heap(heap, p2).unwrap(), 64);
        assert_eq!(&rt.rtl_heap_read(heap, p2).unwrap()[..10], b"hello heap");
        assert_eq!(rt.rtl_heap_read(heap, p2).unwrap()[63], 0);

        // Exceeding max_size fails with STATUS_NO_MEMORY.
        assert_eq!(
            rt.rtl_allocate_heap(heap, 0, 100),
            Err(NtStatus::STATUS_NO_MEMORY)
        );
        rt.rtl_free_heap(heap, p2).unwrap();
        rt.rtl_destroy_heap(heap).unwrap();
    }

    #[test]
    fn query_system_information_all_classes() {
        let mut rt = NtRuntime::new();
        match rt
            .nt_query_system_information(SystemInformationClass::SystemBasicInformation)
            .unwrap()
        {
            SystemInformation::Basic(b) => {
                assert_eq!(b.page_size, PAGE_SIZE as u32);
                assert_eq!(b.allocation_granularity, ALLOCATION_GRANULARITY as u32);
                assert_eq!(b.number_of_processors, 4);
            }
            _ => panic!("expected Basic"),
        }
        match rt
            .nt_query_system_information(SystemInformationClass::SystemProcessorInformation)
            .unwrap()
        {
            SystemInformation::Processor(p) => assert_eq!(p.processor_architecture, 9),
            _ => panic!("expected Processor"),
        }
        rt.advance_time_100ns(10_000_000);
        match rt
            .nt_query_system_information(SystemInformationClass::SystemTimeOfDayInformation)
            .unwrap()
        {
            SystemInformation::TimeOfDay(t) => assert_eq!(t.current_time - t.boot_time, 10_000_000),
            _ => panic!("expected TimeOfDay"),
        }
    }
}
