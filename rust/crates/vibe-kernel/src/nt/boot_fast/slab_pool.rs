//! O(1) size-classed NT kernel pool slab allocator (`ExAllocatePool2`,
//! `ExAllocatePoolWithTag`, `ExFreePoolWithTag`) with `PoolMon` tag telemetry.
//!
//! Allocations from 1 to 4096 bytes are served from 9 power-of-two slab classes
//! (16B..4096B) with O(1) free-list pop/push and O(1) virtual address decoding.
//! Allocations larger than 4096 bytes fall back to a dedicated large-block map.
//! Fresh slab pages start zeroed, so first-time allocations avoid redundant
//! zeroing; reused slots zero on allocation unless `POOL_FLAG_UNINITIALIZED` is set.

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_INSUFFICIENT_RESOURCES, STATUS_INVALID_PARAMETER, STATUS_NO_MEMORY,
};

/// WDK `POOL_FLAG_*` flags for `ExAllocatePool2`.
pub const POOL_FLAG_USE_QUOTA: u64 = 0x0000_0000_0000_0001;
pub const POOL_FLAG_UNINITIALIZED: u64 = 0x0000_0000_0000_0002;
pub const POOL_FLAG_SESSION: u64 = 0x0000_0000_0000_0004;
pub const POOL_FLAG_CACHE_ALIGNED: u64 = 0x0000_0000_0000_0008;
pub const POOL_FLAG_RAISE_ON_FAILURE: u64 = 0x0000_0000_0000_0020;
pub const POOL_FLAG_NON_PAGED: u64 = 0x0000_0000_0000_0040;
pub const POOL_FLAG_NON_PAGED_EXECUTE: u64 = 0x0000_0000_0000_0080;
pub const POOL_FLAG_PAGED: u64 = 0x0000_0000_0000_0100;

/// Minimum slab slot size (16 bytes).
pub const MIN_SLAB_SIZE: usize = 16;
/// Maximum slab slot size (4096 bytes).
pub const MAX_SLAB_SIZE: usize = 4096;
/// Number of power-of-two slab classes: 16, 32, 64, 128, 256, 512, 1024, 2048, 4096.
pub const NUM_SLAB_CLASSES: usize = 9;
/// Backing size of each slab page (16 KiB).
const SLAB_PAGE_BYTES: usize = 16 * 1024;

/// Virtual address base for slab-backed pool allocations.
/// Layout: `SLAB_BASE | (class << 40) | (page << 20) | byte_offset`.
const SLAB_BASE: u64 = 0xFFFF_A000_0000_0000;
/// Virtual address base for large-block (> 4096B) pool allocations.
const LARGE_BASE: u64 = 0xFFFF_B000_0000_0000;
/// Stride between large-block virtual addresses (64 KiB aligned).
const LARGE_ALIGN: u64 = 0x1_0000;

/// Legacy NT `POOL_TYPE` values for `ExAllocatePoolWithTag`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum PoolType {
	NonPagedPool = 0,
	PagedPool = 1,
	NonPagedPoolNx = 512,
	NonPagedPoolSessionNx = 544,
	PagedPoolCacheAligned = 5,
	NonPagedPoolCacheAligned = 4,
}

impl PoolType {
	/// Converts a legacy `PoolType` to equivalent `POOL_FLAG_*` bits.
	/// Legacy `ExAllocatePoolWithTag` does not zero memory by default.
	#[inline]
	pub const fn to_pool_flags(self) -> u64 {
		match self {
			PoolType::NonPagedPool => POOL_FLAG_NON_PAGED_EXECUTE | POOL_FLAG_UNINITIALIZED,
			PoolType::PagedPool => POOL_FLAG_PAGED | POOL_FLAG_UNINITIALIZED,
			PoolType::NonPagedPoolNx => POOL_FLAG_NON_PAGED | POOL_FLAG_UNINITIALIZED,
			PoolType::NonPagedPoolSessionNx => {
				POOL_FLAG_NON_PAGED | POOL_FLAG_SESSION | POOL_FLAG_UNINITIALIZED
			}
			PoolType::PagedPoolCacheAligned => {
				POOL_FLAG_PAGED | POOL_FLAG_CACHE_ALIGNED | POOL_FLAG_UNINITIALIZED
			}
			PoolType::NonPagedPoolCacheAligned => {
				POOL_FLAG_NON_PAGED | POOL_FLAG_CACHE_ALIGNED | POOL_FLAG_UNINITIALIZED
			}
		}
	}
}

/// Builds a 32-bit NT pool tag from 4 ASCII bytes (little-endian, matching WDK).
#[inline]
pub const fn make_pool_tag(bytes: &[u8; 4]) -> u32 {
	u32::from_le_bytes(*bytes)
}

/// Decodes a 32-bit NT pool tag back into 4 ASCII bytes.
#[inline]
pub const fn pool_tag_bytes(tag: u32) -> [u8; 4] {
	tag.to_le_bytes()
}

/// Per-tag telemetry matching Windows `PoolMon` columns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PoolTagStats {
	pub tag: u32,
	pub allocs: u64,
	pub frees: u64,
	pub live_allocs: u64,
	pub bytes_live: u64,
	pub peak_bytes: u64,
	pub paged_bytes: u64,
	pub non_paged_bytes: u64,
}

/// Aggregate pool allocator telemetry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SlabPoolStats {
	pub total_allocs: u64,
	pub total_frees: u64,
	pub slab_allocs: u64,
	pub large_allocs: u64,
	pub zeroed_fast_clean: u64,
	pub zeroed_scrubbed: u64,
	pub uninitialized_allocs: u64,
	pub tag_mismatch_errors: u64,
	pub slab_pages_allocated: u64,
	pub live_bytes: u64,
	pub peak_bytes: u64,
}

#[derive(Debug, Clone)]
struct SlabPage {
	data: Vec<u8>,
	allocated: Vec<bool>,
	dirty: Vec<bool>,
	tags: Vec<u32>,
	requested_sizes: Vec<u16>,
	flags: Vec<u64>,
}

impl SlabPage {
	fn new(slot_size: usize) -> Self {
		let slot_count = SLAB_PAGE_BYTES / slot_size;
		Self {
			data: vec![0u8; SLAB_PAGE_BYTES],
			allocated: vec![false; slot_count],
			dirty: vec![false; slot_count],
			tags: vec![0u32; slot_count],
			requested_sizes: vec![0u16; slot_count],
			flags: vec![0u64; slot_count],
		}
	}
}

#[derive(Debug, Clone)]
struct SlabClass {
	slot_size: usize,
	pages: Vec<SlabPage>,
	free_list: Vec<(u32, u16)>,
}

impl SlabClass {
	fn new(slot_size: usize) -> Self {
		Self {
			slot_size,
			pages: Vec::new(),
			free_list: Vec::new(),
		}
	}

	fn grow(&mut self) -> Result<(), u32> {
		if self.pages.len() >= 0xF_FFFF {
			return Err(STATUS_INSUFFICIENT_RESOURCES);
		}
		let page_idx = self.pages.len() as u32;
		let page = SlabPage::new(self.slot_size);
		let slot_count = page.allocated.len();
		self.pages.push(page);
		self.free_list.reserve(slot_count);
		// Push in reverse so slot 0 pops first.
		for slot_idx in (0..slot_count).rev() {
			self.free_list.push((page_idx, slot_idx as u16));
		}
		Ok(())
	}
}

#[derive(Debug, Clone)]
struct LargeBlock {
	data: Vec<u8>,
	tag: u32,
	flags: u64,
}

/// O(1) size-classed NT kernel pool slab allocator with `PoolMon` tag tracking.
#[derive(Debug, Clone)]
pub struct SlabPool {
	classes: [SlabClass; NUM_SLAB_CLASSES],
	large_blocks: BTreeMap<u64, LargeBlock>,
	next_large_addr: u64,
	tag_stats: BTreeMap<u32, PoolTagStats>,
	stats: SlabPoolStats,
}

impl Default for SlabPool {
	fn default() -> Self {
		Self::new()
	}
}

impl SlabPool {
	/// Creates a new empty slab pool allocator.
	pub fn new() -> Self {
		Self {
			classes: [
				SlabClass::new(16),
				SlabClass::new(32),
				SlabClass::new(64),
				SlabClass::new(128),
				SlabClass::new(256),
				SlabClass::new(512),
				SlabClass::new(1024),
				SlabClass::new(2048),
				SlabClass::new(4096),
			],
			large_blocks: BTreeMap::new(),
			next_large_addr: LARGE_BASE,
			tag_stats: BTreeMap::new(),
			stats: SlabPoolStats::default(),
		}
	}

	/// Maps a requested size (1..=4096) to a slab class index `0..NUM_SLAB_CLASSES` in O(1).
	#[inline]
	pub const fn size_class_index(size: usize) -> Option<usize> {
		if size == 0 || size > MAX_SLAB_SIZE {
			return None;
		}
		let clamped = if size < MIN_SLAB_SIZE {
			MIN_SLAB_SIZE
		} else {
			size
		};
		let pow2 = clamped.next_power_of_two();
		Some((pow2.trailing_zeros() as usize) - 4)
	}

	/// Returns true if `addr` falls within the slab pool virtual address range.
	#[inline]
	pub const fn is_slab_address(addr: u64) -> bool {
		addr >= SLAB_BASE && addr < LARGE_BASE
	}

	/// Encodes `(class_idx, page_idx, slot_idx)` into a virtual pool address.
	#[inline]
	const fn encode_slab_addr(class_idx: usize, page_idx: u32, slot_idx: u16, slot_size: usize) -> u64 {
		let offset = (slot_idx as u64) * (slot_size as u64);
		SLAB_BASE | ((class_idx as u64) << 40) | ((page_idx as u64) << 20) | offset
	}

	/// Decodes a slab virtual address into `(class_idx, page_idx, slot_idx)` in O(1).
	#[inline]
	fn decode_slab_addr(&self, addr: u64) -> Option<(usize, usize, usize)> {
		if !Self::is_slab_address(addr) {
			return None;
		}
		let rel = addr - SLAB_BASE;
		let class_idx = ((rel >> 40) & 0xF) as usize;
		if class_idx >= NUM_SLAB_CLASSES {
			return None;
		}
		let page_idx = ((rel >> 20) & 0xF_FFFF) as usize;
		let byte_offset = (rel & 0xF_FFFF) as usize;
		let class = &self.classes[class_idx];
		if page_idx >= class.pages.len() || byte_offset >= SLAB_PAGE_BYTES {
			return None;
		}
		if byte_offset % class.slot_size != 0 {
			return None;
		}
		let slot_idx = byte_offset / class.slot_size;
		Some((class_idx, page_idx, slot_idx))
	}

	/// Allocates pool memory using modern Windows `ExAllocatePool2` semantics.
	///
	/// Memory is zeroed by default unless `POOL_FLAG_UNINITIALIZED` is set.
	/// At least one pool type flag (`POOL_FLAG_NON_PAGED`, `POOL_FLAG_NON_PAGED_EXECUTE`,
	/// or `POOL_FLAG_PAGED`) must be specified.
	pub fn ex_allocate_pool2(
		&mut self,
		flags: u64,
		number_of_bytes: usize,
		tag: u32,
	) -> Result<u64, u32> {
		if number_of_bytes == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let has_pool_kind = (flags
			& (POOL_FLAG_NON_PAGED | POOL_FLAG_NON_PAGED_EXECUTE | POOL_FLAG_PAGED))
			!= 0;
		if !has_pool_kind {
			return Err(STATUS_INVALID_PARAMETER);
		}
		// Paged and non-paged are mutually exclusive.
		let is_paged = (flags & POOL_FLAG_PAGED) != 0;
		let is_non_paged = (flags & (POOL_FLAG_NON_PAGED | POOL_FLAG_NON_PAGED_EXECUTE)) != 0;
		if is_paged && is_non_paged {
			return Err(STATUS_INVALID_PARAMETER);
		}

		let uninit = (flags & POOL_FLAG_UNINITIALIZED) != 0;

		if let Some(class_idx) = Self::size_class_index(number_of_bytes) {
			let class = &mut self.classes[class_idx];
			if class.free_list.is_empty() {
				class.grow()?;
				self.stats.slab_pages_allocated += 1;
			}
			let (page_idx, slot_idx) = class.free_list.pop().ok_or(STATUS_NO_MEMORY)?;
			let slot_size = class.slot_size;
			let page = &mut class.pages[page_idx as usize];
			let si = slot_idx as usize;
			let start = si * slot_size;
			let end = start + slot_size;

			if uninit {
				self.stats.uninitialized_allocs += 1;
			} else if page.dirty[si] {
				page.data[start..end].fill(0);
				self.stats.zeroed_scrubbed += 1;
			} else {
				// Fresh page is already zeroed.
				self.stats.zeroed_fast_clean += 1;
			}

			page.allocated[si] = true;
			page.dirty[si] = true;
			page.tags[si] = tag;
			page.requested_sizes[si] = number_of_bytes as u16;
			page.flags[si] = flags;

			let addr = Self::encode_slab_addr(class_idx, page_idx, slot_idx, slot_size);
			self.record_alloc(tag, slot_size as u64, is_paged, true);
			Ok(addr)
		} else {
			// Large-block fallback (> 4096 bytes).
			let mut data = Vec::new();
			data.try_reserve_exact(number_of_bytes)
				.map_err(|_| STATUS_NO_MEMORY)?;
			data.resize(number_of_bytes, 0);
			if uninit {
				self.stats.uninitialized_allocs += 1;
			} else {
				self.stats.zeroed_fast_clean += 1;
			}

			let addr = self.next_large_addr;
			let span = ((number_of_bytes as u64) + LARGE_ALIGN - 1) & !(LARGE_ALIGN - 1);
			self.next_large_addr = self.next_large_addr.saturating_add(span.max(LARGE_ALIGN));

			self.large_blocks.insert(
				addr,
				LargeBlock {
					data,
					tag,
					flags,
				},
			);
			self.record_alloc(tag, number_of_bytes as u64, is_paged, false);
			Ok(addr)
		}
	}

	/// Legacy `ExAllocatePoolWithTag` wrapper.
	pub fn ex_allocate_pool_with_tag(
		&mut self,
		pool_type: PoolType,
		number_of_bytes: usize,
		tag: u32,
	) -> Result<u64, u32> {
		self.ex_allocate_pool2(pool_type.to_pool_flags(), number_of_bytes, tag)
	}

	/// Frees a pool allocation in O(1) for slabs, validating `tag` when non-zero.
	pub fn ex_free_pool_with_tag(&mut self, addr: u64, tag: u32) -> Result<(), u32> {
		if addr == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}

		if let Some((class_idx, page_idx, slot_idx)) = self.decode_slab_addr(addr) {
			let slot_size = self.classes[class_idx].slot_size;
			let page = &mut self.classes[class_idx].pages[page_idx];
			if !page.allocated[slot_idx] {
				return Err(STATUS_INVALID_PARAMETER);
			}
			let stored_tag = page.tags[slot_idx];
			if tag != 0 && stored_tag != tag {
				self.stats.tag_mismatch_errors += 1;
				return Err(STATUS_INVALID_PARAMETER);
			}
			let is_paged = (page.flags[slot_idx] & POOL_FLAG_PAGED) != 0;
			page.allocated[slot_idx] = false;
			page.tags[slot_idx] = 0;
			page.requested_sizes[slot_idx] = 0;
			page.flags[slot_idx] = 0;
			self.classes[class_idx]
				.free_list
				.push((page_idx as u32, slot_idx as u16));

			self.record_free(stored_tag, slot_size as u64, is_paged);
			return Ok(());
		}

		if let Some(block) = self.large_blocks.get(&addr) {
			if tag != 0 && block.tag != tag {
				self.stats.tag_mismatch_errors += 1;
				return Err(STATUS_INVALID_PARAMETER);
			}
		} else {
			return Err(STATUS_INVALID_PARAMETER);
		}

		let block = self
			.large_blocks
			.remove(&addr)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		let is_paged = (block.flags & POOL_FLAG_PAGED) != 0;
		self.record_free(block.tag, block.data.len() as u64, is_paged);
		Ok(())
	}

	/// Returns an immutable slice to the requested bytes of an active allocation.
	pub fn slice(&self, addr: u64) -> Option<&[u8]> {
		if let Some((class_idx, page_idx, slot_idx)) = self.decode_slab_addr(addr) {
			let class = &self.classes[class_idx];
			let page = &class.pages[page_idx];
			if !page.allocated[slot_idx] {
				return None;
			}
			let start = slot_idx * class.slot_size;
			let len = page.requested_sizes[slot_idx] as usize;
			return Some(&page.data[start..start + len]);
		}
		self.large_blocks.get(&addr).map(|b| b.data.as_slice())
	}

	/// Returns a mutable slice to the requested bytes of an active allocation.
	pub fn slice_mut(&mut self, addr: u64) -> Option<&mut [u8]> {
		if let Some((class_idx, page_idx, slot_idx)) = self.decode_slab_addr(addr) {
			let slot_size = self.classes[class_idx].slot_size;
			let page = &mut self.classes[class_idx].pages[page_idx];
			if !page.allocated[slot_idx] {
				return None;
			}
			let start = slot_idx * slot_size;
			let len = page.requested_sizes[slot_idx] as usize;
			return Some(&mut page.data[start..start + len]);
		}
		self.large_blocks
			.get_mut(&addr)
			.map(|b| b.data.as_mut_slice())
	}

	/// Returns `PoolMon` telemetry for a specific 4-byte tag.
	pub fn tag_stats(&self, tag: u32) -> Option<&PoolTagStats> {
		self.tag_stats.get(&tag)
	}

	/// Returns a snapshot of all tracked `PoolMon` tags, sorted by tag value.
	pub fn pool_mon_snapshot(&self) -> Vec<PoolTagStats> {
		self.tag_stats.values().copied().collect()
	}

	/// Returns aggregate allocator statistics.
	#[inline]
	pub const fn stats(&self) -> SlabPoolStats {
		self.stats
	}

	fn record_alloc(&mut self, tag: u32, bytes: u64, is_paged: bool, is_slab: bool) {
		self.stats.total_allocs += 1;
		if is_slab {
			self.stats.slab_allocs += 1;
		} else {
			self.stats.large_allocs += 1;
		}
		self.stats.live_bytes += bytes;
		if self.stats.live_bytes > self.stats.peak_bytes {
			self.stats.peak_bytes = self.stats.live_bytes;
		}

		let entry = self.tag_stats.entry(tag).or_insert(PoolTagStats {
			tag,
			..PoolTagStats::default()
		});
		entry.allocs += 1;
		entry.live_allocs += 1;
		entry.bytes_live += bytes;
		if entry.bytes_live > entry.peak_bytes {
			entry.peak_bytes = entry.bytes_live;
		}
		if is_paged {
			entry.paged_bytes += bytes;
		} else {
			entry.non_paged_bytes += bytes;
		}
	}

	fn record_free(&mut self, tag: u32, bytes: u64, is_paged: bool) {
		self.stats.total_frees += 1;
		self.stats.live_bytes = self.stats.live_bytes.saturating_sub(bytes);

		if let Some(entry) = self.tag_stats.get_mut(&tag) {
			entry.frees += 1;
			entry.live_allocs = entry.live_allocs.saturating_sub(1);
			entry.bytes_live = entry.bytes_live.saturating_sub(bytes);
			if is_paged {
				entry.paged_bytes = entry.paged_bytes.saturating_sub(bytes);
			} else {
				entry.non_paged_bytes = entry.non_paged_bytes.saturating_sub(bytes);
			}
		}
	}
}
