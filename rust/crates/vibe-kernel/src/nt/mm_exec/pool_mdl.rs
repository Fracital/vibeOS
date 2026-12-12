//! Kernel Tagged Pool Allocator, Lookaside Lists, and Memory Descriptor Lists (MDL).
//!
//! Implements `KernelPool` (`ExAllocatePoolWithTag` / `ExFreePoolWithTag` with
//! per-tag byte and leak accounting), O(1) `LookasideList` fixed-size caching,
//! and `Mdl` (`IoAllocateMdl`, `MmProbeAndLockPages`, `MmUnlockPages`,
//! `MmMapLockedPagesSpecifyCache`, `MmBuildMdlForNonPagedPool`).

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use super::pfn::PfnDatabase;
use super::vad::VadTree;
use super::{
	MEM_COMMIT, MmError, PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY, PAGE_GUARD,
	PAGE_NOACCESS, PAGE_READWRITE, PAGE_SIZE, PAGE_WRITECOPY, align_down, align_up,
};

/// Base synthetic kernel virtual address for tagged pool allocations.
const KERNEL_POOL_BASE_VA: u64 = 0xFFFF_F800_1000_0000;
/// Alignment of every kernel pool allocation (16 bytes on x86_64 NT).
const POOL_ALIGNMENT: u64 = 16;

/// NT kernel pool classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum PoolType {
	NonPagedPool,
	PagedPool,
	NonPagedPoolNx,
}

/// Per-tag allocation, byte, and leak accounting record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PoolTagStats {
	pub tag: [u8; 4],
	pub pool_type: PoolType,
	pub allocs: u64,
	pub frees: u64,
	pub live_allocs: u64,
	pub live_bytes: usize,
	pub peak_bytes: usize,
}

#[derive(Debug, Clone)]
struct PoolBlock {
	pool_type: PoolType,
	tag: [u8; 4],
	size: usize,
	data: Vec<u8>,
}

/// Kernel tagged pool allocator with quota enforcement and per-tag leak tracking.
#[derive(Debug)]
pub struct KernelPool {
	allocations: BTreeMap<u64, PoolBlock>,
	tag_stats: BTreeMap<([u8; 4], PoolType), PoolTagStats>,
	next_va: u64,
	non_paged_limit: usize,
	paged_limit: usize,
	non_paged_used: usize,
	paged_used: usize,
}

impl Default for KernelPool {
	fn default() -> Self {
		Self::new(64 * 1024 * 1024, 256 * 1024 * 1024)
	}
}

impl KernelPool {
	/// Creates a kernel pool with byte limits for non-paged and paged pools.
	pub fn new(non_paged_limit: usize, paged_limit: usize) -> Self {
		Self {
			allocations: BTreeMap::new(),
			tag_stats: BTreeMap::new(),
			next_va: KERNEL_POOL_BASE_VA,
			non_paged_limit,
			paged_limit,
			non_paged_used: 0,
			paged_used: 0,
		}
	}

	/// Current bytes allocated in non-paged pools (`NonPagedPool` + `NonPagedPoolNx`).
	pub const fn non_paged_used(&self) -> usize {
		self.non_paged_used
	}

	/// Current bytes allocated in `PagedPool`.
	pub const fn paged_used(&self) -> usize {
		self.paged_used
	}

	/// Implements `ExAllocatePoolWithTag(pool_type, size, tag)`.
	///
	/// Returns a 16-byte aligned synthetic kernel virtual address for the zeroed block.
	pub fn ex_allocate_pool_with_tag(
		&mut self,
		pool_type: PoolType,
		size: usize,
		tag: [u8; 4],
	) -> Result<u64, MmError> {
		if size == 0 {
			return Err(MmError::InvalidParameter);
		}
		match pool_type {
			PoolType::NonPagedPool | PoolType::NonPagedPoolNx => {
				if self
					.non_paged_used
					.checked_add(size)
					.is_none_or(|n| n > self.non_paged_limit)
				{
					return Err(MmError::InsufficientResources);
				}
				self.non_paged_used += size;
			}
			PoolType::PagedPool => {
				if self
					.paged_used
					.checked_add(size)
					.is_none_or(|n| n > self.paged_limit)
				{
					return Err(MmError::InsufficientResources);
				}
				self.paged_used += size;
			}
		}

		let ptr = self.next_va;
		let advance = align_up(size as u64, POOL_ALIGNMENT)
			.and_then(|s| s.checked_add(POOL_ALIGNMENT))
			.ok_or(MmError::NoMemory)?;
		self.next_va = self.next_va.checked_add(advance).ok_or(MmError::NoMemory)?;

		self.allocations.insert(
			ptr,
			PoolBlock {
				pool_type,
				tag,
				size,
				data: vec![0u8; size],
			},
		);

		let stat = self
			.tag_stats
			.entry((tag, pool_type))
			.or_insert(PoolTagStats {
				tag,
				pool_type,
				allocs: 0,
				frees: 0,
				live_allocs: 0,
				live_bytes: 0,
				peak_bytes: 0,
			});
		stat.allocs += 1;
		stat.live_allocs += 1;
		stat.live_bytes += size;
		if stat.live_bytes > stat.peak_bytes {
			stat.peak_bytes = stat.live_bytes;
		}

		Ok(ptr)
	}

	/// Implements `ExFreePoolWithTag(ptr, tag)`.
	///
	/// Passing `[0; 4]` skips tag verification (matching NT `ExFreePool`);
	/// any non-zero tag must match the allocation's tag or `PoolTagMismatch` is returned.
	pub fn ex_free_pool_with_tag(&mut self, ptr: u64, tag: [u8; 4]) -> Result<(), MmError> {
		let block = self.allocations.get(&ptr).ok_or(MmError::NotFound)?;
		if tag != [0; 4] && block.tag != tag {
			return Err(MmError::PoolTagMismatch);
		}
		let block = self.allocations.remove(&ptr).ok_or(MmError::NotFound)?;
		match block.pool_type {
			PoolType::NonPagedPool | PoolType::NonPagedPoolNx => {
				self.non_paged_used = self.non_paged_used.saturating_sub(block.size);
			}
			PoolType::PagedPool => {
				self.paged_used = self.paged_used.saturating_sub(block.size);
			}
		}
		if let Some(stat) = self.tag_stats.get_mut(&(block.tag, block.pool_type)) {
			stat.frees += 1;
			stat.live_allocs = stat.live_allocs.saturating_sub(1);
			stat.live_bytes = stat.live_bytes.saturating_sub(block.size);
		}
		Ok(())
	}

	/// Reads the byte slice backing a live pool allocation.
	pub fn read_pool(&self, ptr: u64) -> Result<&[u8], MmError> {
		self.allocations
			.get(&ptr)
			.map(|b| b.data.as_slice())
			.ok_or(MmError::NotFound)
	}

	/// Mutably accesses the byte slice backing a live pool allocation.
	pub fn write_pool(&mut self, ptr: u64) -> Result<&mut [u8], MmError> {
		self.allocations
			.get_mut(&ptr)
			.map(|b| b.data.as_mut_slice())
			.ok_or(MmError::NotFound)
	}

	/// Returns true if `[va, va + len)` lies completely within a single non-paged pool block.
	pub fn is_non_paged_range(&self, va: u64, len: usize) -> bool {
		let Some((&base, block)) = self.allocations.range(..=va).next_back() else {
			return false;
		};
		if block.pool_type == PoolType::PagedPool {
			return false;
		}
		let Some(end) = va.checked_add(len as u64) else {
			return false;
		};
		let Some(block_end) = base.checked_add(block.size as u64) else {
			return false;
		};
		end <= block_end
	}

	/// Queries accounting statistics for all pool types matching `tag`.
	pub fn query_pool_tag_stats(&self, tag: [u8; 4]) -> Vec<PoolTagStats> {
		self.tag_stats
			.values()
			.filter(|s| s.tag == tag)
			.copied()
			.collect()
	}

	/// Returns accounting statistics for every tag that has been allocated.
	pub fn all_tag_stats(&self) -> Vec<PoolTagStats> {
		self.tag_stats.values().copied().collect()
	}

	/// Returns all tags with at least one unfreed live allocation (leak detector).
	pub fn detect_leaks(&self) -> Vec<PoolTagStats> {
		self.tag_stats
			.values()
			.filter(|s| s.live_allocs > 0)
			.copied()
			.collect()
	}
}

/// O(1) fixed-size LIFO cache backed by `KernelPool` (mirrors NT `NPAGED_LOOKASIDE_LIST`).
#[derive(Debug)]
pub struct LookasideList {
	pub pool_type: PoolType,
	pub size: usize,
	pub tag: [u8; 4],
	pub max_depth: usize,
	free_list: Vec<u64>,
	pub total_allocates: u64,
	pub allocate_hits: u64,
	pub allocate_misses: u64,
	pub total_frees: u64,
	pub free_hits: u64,
	pub free_misses: u64,
}

impl LookasideList {
	/// Initializes a fixed-size lookaside list with maximum cached depth `max_depth`.
	pub fn new(
		pool_type: PoolType,
		size: usize,
		tag: [u8; 4],
		max_depth: usize,
	) -> Result<Self, MmError> {
		if size == 0 {
			return Err(MmError::InvalidParameter);
		}
		Ok(Self {
			pool_type,
			size,
			tag,
			max_depth,
			free_list: Vec::with_capacity(max_depth),
			total_allocates: 0,
			allocate_hits: 0,
			allocate_misses: 0,
			total_frees: 0,
			free_hits: 0,
			free_misses: 0,
		})
	}

	/// Number of cached blocks currently sitting in the lookaside list.
	pub fn depth(&self) -> usize {
		self.free_list.len()
	}

	/// Allocates a fixed-size block in O(1) from the cache, falling back to `pool` on miss.
	pub fn allocate(&mut self, pool: &mut KernelPool) -> Result<u64, MmError> {
		self.total_allocates += 1;
		if let Some(ptr) = self.free_list.pop() {
			self.allocate_hits += 1;
			if let Ok(buf) = pool.write_pool(ptr) {
				buf.fill(0);
			}
			return Ok(ptr);
		}
		self.allocate_misses += 1;
		pool.ex_allocate_pool_with_tag(self.pool_type, self.size, self.tag)
	}

	/// Returns a block to the lookaside list in O(1), or frees to `pool` if at `max_depth`.
	pub fn free(&mut self, ptr: u64, pool: &mut KernelPool) -> Result<(), MmError> {
		self.total_frees += 1;
		if self.free_list.len() < self.max_depth {
			// Verify the pointer is still a valid live block in `pool`.
			let _ = pool.read_pool(ptr)?;
			self.free_list.push(ptr);
			self.free_hits += 1;
			return Ok(());
		}
		self.free_misses += 1;
		pool.ex_free_pool_with_tag(ptr, self.tag)
	}

	/// Flushes all cached blocks back to `pool`.
	pub fn drain(&mut self, pool: &mut KernelPool) -> usize {
		let mut freed = 0;
		while let Some(ptr) = self.free_list.pop() {
			if pool.ex_free_pool_with_tag(ptr, self.tag).is_ok() {
				freed += 1;
			}
		}
		freed
	}
}

/// Caching attribute for `MmMapLockedPagesSpecifyCache`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryCachingType {
	MmNonCached,
	MmCached,
	MmWriteCombined,
}

/// Access mode checked during `MmProbeAndLockPages`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockOperation {
	IoReadAccess,
	IoWriteAccess,
	IoModifyAccess,
}

/// MDL status flags (`MDL_*`).
pub const MDL_MAPPED_TO_SYSTEM_VA: u16 = 0x0001;
pub const MDL_PAGES_LOCKED: u16 = 0x0002;
pub const MDL_SOURCE_IS_NONPAGED_POOL: u16 = 0x0004;
pub const MDL_ALLOCATED_FIXED_SIZE: u16 = 0x0008;

/// Memory Descriptor List describing a virtually contiguous buffer as a
/// scatter-gather list of physical page frames.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mdl {
	/// Page-aligned base virtual address of the described buffer.
	pub start_va: u64,
	/// Byte offset from `start_va` to the start of the buffer (`< PAGE_SIZE`).
	pub byte_offset: u32,
	/// Total length of the buffer in bytes.
	pub byte_count: u32,
	/// Bitmask of `MDL_*` flags.
	pub flags: u16,
	/// System virtual address if mapped via `mm_map_locked_pages_specify_cache`.
	pub mapped_system_va: Option<u64>,
	/// Caching mode applied to `mapped_system_va`.
	pub cache_type: Option<MemoryCachingType>,
	/// Physical Page Frame Numbers backing each page spanned by this MDL.
	pub pfn_array: Vec<u64>,
}

impl Mdl {
	/// Implements `IoAllocateMdl(virtual_address, length)`.
	pub fn io_allocate_mdl(virtual_address: u64, length: u32) -> Result<Self, MmError> {
		if length == 0 {
			return Err(MmError::InvalidParameter);
		}
		let start_va = align_down(virtual_address, PAGE_SIZE);
		let byte_offset = (virtual_address & (PAGE_SIZE - 1)) as u32;
		let span = (byte_offset as u64)
			.checked_add(length as u64)
			.ok_or(MmError::InvalidParameter)?;
		let page_count = span.div_ceil(PAGE_SIZE) as usize;
		Ok(Self {
			start_va,
			byte_offset,
			byte_count: length,
			flags: MDL_ALLOCATED_FIXED_SIZE,
			mapped_system_va: None,
			cache_type: None,
			pfn_array: Vec::with_capacity(page_count),
		})
	}

	/// Number of 4 KiB pages spanned by this MDL.
	pub const fn page_count(&self) -> usize {
		let span = self.byte_offset as u64 + self.byte_count as u64;
		span.div_ceil(PAGE_SIZE) as usize
	}

	/// Implements `MmProbeAndLockPages`.
	///
	/// Probes every spanned page in `vad` for commit state and access rights
	/// matching `operation`, resolves each page via `page_table_lookup`, and
	/// locks the physical frames in `pfn_db`. Rolls back cleanly on any failure.
	pub fn mm_probe_and_lock_pages<F>(
		&mut self,
		operation: LockOperation,
		vad: &VadTree,
		pfn_db: &mut PfnDatabase,
		mut page_table_lookup: F,
	) -> Result<(), MmError>
	where
		F: FnMut(u64) -> Option<u64>,
	{
		if (self.flags & MDL_PAGES_LOCKED) != 0 {
			return Err(MmError::InvalidParameter);
		}
		let count = self.page_count();
		let mut locked: Vec<u64> = Vec::with_capacity(count);

		for i in 0..count {
			let page_va = self
				.start_va
				.checked_add((i as u64) * PAGE_SIZE)
				.ok_or(MmError::AccessViolation)?;
			let mbi = vad.nt_query_virtual_memory(page_va)?;
			if mbi.state != MEM_COMMIT {
				self.rollback_locks(pfn_db, &locked);
				return Err(MmError::AccessViolation);
			}
			if !protect_allows_operation(mbi.protect, operation) {
				self.rollback_locks(pfn_db, &locked);
				return Err(MmError::AccessViolation);
			}
			let Some(pfn) = page_table_lookup(page_va) else {
				self.rollback_locks(pfn_db, &locked);
				return Err(MmError::NotCommitted);
			};
			if let Err(e) = pfn_db.lock_page(pfn) {
				self.rollback_locks(pfn_db, &locked);
				return Err(e);
			}
			locked.push(pfn);
		}

		self.pfn_array = locked;
		self.flags |= MDL_PAGES_LOCKED;
		Ok(())
	}

	/// Implements `MmUnlockPages`.
	pub fn mm_unlock_pages(&mut self, pfn_db: &mut PfnDatabase) -> Result<(), MmError> {
		if (self.flags & MDL_PAGES_LOCKED) == 0 {
			return Err(MmError::InvalidParameter);
		}
		for &pfn in &self.pfn_array {
			let _ = pfn_db.unlock_page(pfn);
		}
		self.pfn_array.clear();
		self.flags &= !(MDL_PAGES_LOCKED | MDL_MAPPED_TO_SYSTEM_VA);
		self.mapped_system_va = None;
		self.cache_type = None;
		Ok(())
	}

	/// Implements `MmMapLockedPagesSpecifyCache`.
	///
	/// Maps the MDL's locked or non-paged physical pages into system address
	/// space starting at page-aligned `system_va_base` with `cache_type`.
	pub fn mm_map_locked_pages_specify_cache(
		&mut self,
		cache_type: MemoryCachingType,
		system_va_base: u64,
	) -> Result<u64, MmError> {
		if (self.flags & (MDL_PAGES_LOCKED | MDL_SOURCE_IS_NONPAGED_POOL)) == 0 {
			return Err(MmError::InvalidParameter);
		}
		if (system_va_base & (PAGE_SIZE - 1)) != 0 {
			return Err(MmError::InvalidParameter);
		}
		let mapped = system_va_base
			.checked_add(self.byte_offset as u64)
			.ok_or(MmError::InvalidParameter)?;
		self.mapped_system_va = Some(mapped);
		self.cache_type = Some(cache_type);
		self.flags |= MDL_MAPPED_TO_SYSTEM_VA;
		Ok(mapped)
	}

	/// Implements `MmBuildMdlForNonPagedPool`.
	///
	/// Populates the scatter-gather PFN array for a buffer residing in
	/// `NonPagedPool` or `NonPagedPoolNx` without needing page-lock refcounting.
	pub fn mm_build_mdl_for_non_paged_pool<F>(
		&mut self,
		pool: &KernelPool,
		mut pfn_resolver: F,
	) -> Result<(), MmError>
	where
		F: FnMut(u64) -> u64,
	{
		let va = self.start_va + self.byte_offset as u64;
		if !pool.is_non_paged_range(va, self.byte_count as usize) {
			return Err(MmError::AccessViolation);
		}
		let count = self.page_count();
		self.pfn_array.clear();
		for i in 0..count {
			let page_va = self.start_va + (i as u64) * PAGE_SIZE;
			self.pfn_array.push(pfn_resolver(page_va));
		}
		self.flags |= MDL_SOURCE_IS_NONPAGED_POOL;
		self.mapped_system_va = Some(va);
		Ok(())
	}

	/// Builds coalesced DMA scatter-gather `(physical_address, byte_length)` segments
	/// from `pfn_array`, `byte_offset`, and `byte_count`.
	pub fn scatter_gather_entries(&self) -> Vec<(u64, u32)> {
		let mut result: Vec<(u64, u32)> = Vec::new();
		if self.pfn_array.is_empty() || self.byte_count == 0 {
			return result;
		}
		let mut remaining = self.byte_count;
		for (i, &pfn) in self.pfn_array.iter().enumerate() {
			let offset_in_page = if i == 0 { self.byte_offset } else { 0 };
			let avail = (PAGE_SIZE as u32) - offset_in_page;
			let chunk = remaining.min(avail);
			let phys = pfn * PAGE_SIZE + offset_in_page as u64;

			if let Some(last) = result.last_mut() {
				if last.0 + last.1 as u64 == phys {
					last.1 += chunk;
				} else {
					result.push((phys, chunk));
				}
			} else {
				result.push((phys, chunk));
			}
			remaining -= chunk;
			if remaining == 0 {
				break;
			}
		}
		result
	}

	fn rollback_locks(&self, pfn_db: &mut PfnDatabase, locked: &[u64]) {
		for &pfn in locked {
			let _ = pfn_db.unlock_page(pfn);
		}
	}
}

fn protect_allows_operation(protect: u32, operation: LockOperation) -> bool {
	if (protect & PAGE_GUARD) != 0 {
		return false;
	}
	let base = protect & 0xFF;
	if base == PAGE_NOACCESS || base == 0 {
		return false;
	}
	match operation {
		LockOperation::IoReadAccess => true,
		LockOperation::IoWriteAccess | LockOperation::IoModifyAccess => matches!(
			base,
			PAGE_READWRITE | PAGE_WRITECOPY | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY
		),
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::mm_exec::{MEM_RESERVE, PAGE_READONLY};

	#[test]
	fn kernel_pool_tag_accounting_mismatch_and_leak_detection() {
		let mut pool = KernelPool::new(4096, 4096);
		let p1 = pool
			.ex_allocate_pool_with_tag(PoolType::NonPagedPoolNx, 256, *b"NtMm")
			.unwrap();
		let p2 = pool
			.ex_allocate_pool_with_tag(PoolType::NonPagedPoolNx, 512, *b"NtMm")
			.unwrap();
		pool.write_pool(p1).unwrap()[0..4].copy_from_slice(b"VIBE");
		assert_eq!(&pool.read_pool(p1).unwrap()[0..4], b"VIBE");

		// Wrong tag is rejected.
		assert_eq!(
			pool.ex_free_pool_with_tag(p1, *b"BadT"),
			Err(MmError::PoolTagMismatch)
		);
		pool.ex_free_pool_with_tag(p1, *b"NtMm").unwrap();

		let stats = pool.query_pool_tag_stats(*b"NtMm");
		assert_eq!(stats.len(), 1);
		assert_eq!(stats[0].allocs, 2);
		assert_eq!(stats[0].frees, 1);
		assert_eq!(stats[0].live_allocs, 1);
		assert_eq!(stats[0].live_bytes, 512);
		assert_eq!(stats[0].peak_bytes, 768);

		// Leak detector reports p2 until freed.
		assert_eq!(pool.detect_leaks().len(), 1);
		pool.ex_free_pool_with_tag(p2, *b"NtMm").unwrap();
		assert!(pool.detect_leaks().is_empty());
	}

	#[test]
	fn lookaside_list_o1_hit_miss_and_drain() {
		let mut pool = KernelPool::default();
		let mut list = LookasideList::new(PoolType::NonPagedPool, 128, *b"Irp ", 2).unwrap();

		let a = list.allocate(&mut pool).unwrap();
		let b = list.allocate(&mut pool).unwrap();
		let c = list.allocate(&mut pool).unwrap();
		assert_eq!(list.allocate_misses, 3);

		// Free two into cache (hits), third overflows max_depth=2 back to pool (miss).
		list.free(a, &mut pool).unwrap();
		list.free(b, &mut pool).unwrap();
		list.free(c, &mut pool).unwrap();
		assert_eq!(list.depth(), 2);
		assert_eq!(list.free_hits, 2);
		assert_eq!(list.free_misses, 1);

		// Next allocate hits LIFO cache and zeroes buffer.
		let reused = list.allocate(&mut pool).unwrap();
		assert_eq!(reused, b);
		assert_eq!(list.allocate_hits, 1);

		list.free(reused, &mut pool).unwrap();
		assert_eq!(list.drain(&mut pool), 2);
		assert!(pool.detect_leaks().is_empty());
	}

	#[test]
	fn mdl_probe_lock_map_scatter_gather_and_nonpaged_build() {
		let mut pfn_db = PfnDatabase::new(16);
		let mut vad = VadTree::new();
		let (base, _) = vad
			.nt_allocate_virtual_memory(0, 3 * PAGE_SIZE, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE)
			.unwrap();

		// Allocate 3 physical frames: p0, p1 (contiguous), p2 (non-contiguous gap).
		let p0 = pfn_db.allocate_zeroed_page().unwrap();
		let p1 = pfn_db.allocate_zeroed_page().unwrap();
		let _gap = pfn_db.allocate_zeroed_page().unwrap();
		let p2 = pfn_db.allocate_zeroed_page().unwrap();

		// Buffer starts at base + 512 and spans 3 pages (9000 bytes).
		let mut mdl = Mdl::io_allocate_mdl(base + 512, 9000).unwrap();
		assert_eq!(mdl.page_count(), 3);

		mdl.mm_probe_and_lock_pages(LockOperation::IoWriteAccess, &vad, &mut pfn_db, |va| {
			match (va - base) / PAGE_SIZE {
				0 => Some(p0),
				1 => Some(p1),
				2 => Some(p2),
				_ => None,
			}
		})
		.unwrap();

		assert_eq!(mdl.pfn_array, alloc::vec![p0, p1, p2]);
		assert_eq!(pfn_db.entry(p0).unwrap().ref_count, 2);

		// Map locked pages into system space.
		let sys_va = mdl
			.mm_map_locked_pages_specify_cache(MemoryCachingType::MmCached, 0xFFFF_F900_0000_0000)
			.unwrap();
		assert_eq!(sys_va, 0xFFFF_F900_0000_0200);

		// Scatter-gather coalesces contiguous (p0, p1) and separates p2.
		let sg = mdl.scatter_gather_entries();
		assert_eq!(sg.len(), 2);
		assert_eq!(sg[0], (p0 * PAGE_SIZE + 512, (PAGE_SIZE as u32 - 512) + PAGE_SIZE as u32));
		assert_eq!(sg[1], (p2 * PAGE_SIZE, 9000 - sg[0].1));

		// Unlock drops ref_counts back to 1.
		mdl.mm_unlock_pages(&mut pfn_db).unwrap();
		assert_eq!(pfn_db.entry(p0).unwrap().ref_count, 1);

		// Probing a read-only page for write access fails cleanly.
		vad.nt_protect_virtual_memory(base, PAGE_SIZE, PAGE_READONLY)
			.unwrap();
		assert_eq!(
			mdl.mm_probe_and_lock_pages(LockOperation::IoWriteAccess, &vad, &mut pfn_db, |_| Some(p0)),
			Err(MmError::AccessViolation)
		);

		// Build MDL directly for a NonPagedPool buffer.
		let mut pool = KernelPool::default();
		let buf = pool
			.ex_allocate_pool_with_tag(PoolType::NonPagedPool, 6000, *b"DmaB")
			.unwrap();
		let mut np_mdl = Mdl::io_allocate_mdl(buf, 6000).unwrap();
		np_mdl
			.mm_build_mdl_for_non_paged_pool(&pool, |va| (va - KERNEL_POOL_BASE_VA) / PAGE_SIZE)
			.unwrap();
		assert_ne!(np_mdl.flags & MDL_SOURCE_IS_NONPAGED_POOL, 0);
		assert_eq!(np_mdl.pfn_array.len(), np_mdl.page_count());
	}
}
