//! `dxgmms2.sys` GPU Virtual Memory Manager (`VidMm`) and GPU Scheduler (`VidSch`)
//! (`#![no_std]` + `alloc`).
//!
//! Implements:
//! - `VidMmManager`: dedicated VRAM and system-aperture segment range allocators,
//!   LRU residency and eviction engine, and a 4 KiB / 64 KiB GPU virtual address
//!   page table (`GpuVaPageTable`).
//! - `VidSchScheduler`: per-context command-packet submission queues across
//!   priority bands, monotonic hardware fence signaling with waiter wakeup,
//!   priority-based preemption, and a WDDM-style TDR watchdog.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::String;
use alloc::vec::Vec;

use super::Win32kError;

// ---------------------------------------------------------------------------
// VidMm: GPU Segments, Residency/Eviction LRU, 4 KiB / 64 KiB GPU VA Page Table
// ---------------------------------------------------------------------------

pub const GPU_PAGE_SIZE_4K: u64 = 4096;
pub const GPU_PAGE_SIZE_64K: u64 = 65_536;

/// GPU page table entry flags.
pub const GPU_PTE_VALID: u32 = 1 << 0;
pub const GPU_PTE_WRITE: u32 = 1 << 1;
pub const GPU_PTE_ZERO: u32 = 1 << 2;
pub const GPU_PTE_SYSTEM_APERTURE: u32 = 1 << 3;
pub const GPU_PTE_LARGE_64K: u32 = 1 << 4;

/// Supported GPU virtual address page sizes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GpuPageSize {
	Page4KiB,
	Page64KiB,
}

impl GpuPageSize {
	pub const fn bytes(self) -> u64 {
		match self {
			Self::Page4KiB => GPU_PAGE_SIZE_4K,
			Self::Page64KiB => GPU_PAGE_SIZE_64K,
		}
	}

	pub const fn align_up(self, size: u64) -> u64 {
		let ps = self.bytes();
		let mask = ps - 1;
		size.saturating_add(mask) & !mask
	}
}

/// Video memory segment backing class.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SegmentKind {
	/// Dedicated local GPU VRAM.
	LocalVram,
	/// CPU-accessible system aperture / GART memory.
	SystemAperture,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FreeRange {
	offset: u64,
	size: u64,
}

/// Coalescing first-fit range allocator for a single GPU memory segment.
#[derive(Debug, Clone)]
pub struct MemorySegment {
	pub id: u32,
	pub kind: SegmentKind,
	pub base_phys: u64,
	pub size_bytes: u64,
	free_ranges: Vec<FreeRange>,
	used_bytes: u64,
}

impl MemorySegment {
	pub fn new(id: u32, kind: SegmentKind, base_phys: u64, size_bytes: u64) -> Self {
		let mut free_ranges = Vec::new();
		if size_bytes > 0 {
			free_ranges.push(FreeRange {
				offset: 0,
				size: size_bytes,
			});
		}
		Self {
			id,
			kind,
			base_phys,
			size_bytes,
			free_ranges,
			used_bytes: 0,
		}
	}

	pub const fn used_bytes(&self) -> u64 {
		self.used_bytes
	}

	pub const fn free_bytes(&self) -> u64 {
		self.size_bytes.saturating_sub(self.used_bytes)
	}

	/// Allocates an aligned range `[offset, offset + size)` from this segment.
	pub fn allocate(&mut self, size: u64, alignment: u64) -> Option<u64> {
		if size == 0 {
			return None;
		}
		let align = alignment.max(1);
		let align_mask = align - 1;

		for i in 0..self.free_ranges.len() {
			let r = self.free_ranges[i];
			let aligned_start = (r.offset.saturating_add(align_mask)) & !align_mask;
			let pad = aligned_start.saturating_sub(r.offset);
			let total_needed = pad.checked_add(size)?;
			if total_needed <= r.size {
				let end = aligned_start + size;
				let range_end = r.offset + r.size;
				self.free_ranges.remove(i);
				// Re-insert leading alignment padding and trailing remainder if non-empty.
				let mut insert_at = i;
				if pad > 0 {
					self.free_ranges.insert(
						insert_at,
						FreeRange {
							offset: r.offset,
							size: pad,
						},
					);
					insert_at += 1;
				}
				if end < range_end {
					self.free_ranges.insert(
						insert_at,
						FreeRange {
							offset: end,
							size: range_end - end,
						},
					);
				}
				self.used_bytes = self.used_bytes.saturating_add(size);
				return Some(aligned_start);
			}
		}
		None
	}

	/// Returns `[offset, offset + size)` to the free list and coalesces neighbors.
	pub fn free(&mut self, offset: u64, size: u64) {
		if size == 0 {
			return;
		}
		let pos = self
			.free_ranges
			.iter()
			.position(|r| r.offset > offset)
			.unwrap_or(self.free_ranges.len());
		self.free_ranges.insert(pos, FreeRange { offset, size });
		self.used_bytes = self.used_bytes.saturating_sub(size);

		// Coalesce with next range if adjacent.
		if pos + 1 < self.free_ranges.len()
			&& self.free_ranges[pos].offset + self.free_ranges[pos].size
				== self.free_ranges[pos + 1].offset
		{
			self.free_ranges[pos].size += self.free_ranges[pos + 1].size;
			self.free_ranges.remove(pos + 1);
		}
		// Coalesce with previous range if adjacent.
		if pos > 0
			&& self.free_ranges[pos - 1].offset + self.free_ranges[pos - 1].size
				== self.free_ranges[pos].offset
		{
			self.free_ranges[pos - 1].size += self.free_ranges[pos].size;
			self.free_ranges.remove(pos);
		}
	}
}

/// Residency location of a `VidMmAllocation`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResidencyState {
	/// Not currently backed by any GPU segment.
	Uncommitted,
	/// Resident in the specified segment at `phys_offset`.
	Resident {
		segment_kind: SegmentKind,
		phys_offset: u64,
		phys_addr: u64,
	},
	/// Evicted from GPU memory (requires `make_resident` before GPU use).
	Evicted,
}

/// Tracked GPU memory allocation (`VIDMM_ALLOC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VidMmAllocation {
	pub alloc_id: u64,
	pub owner_pid: u32,
	pub size_bytes: u64,
	pub preferred_segment: SegmentKind,
	pub page_size: GpuPageSize,
	pub pinned: bool,
	pub residency: ResidencyState,
	pub gpu_va: Option<u64>,
	pub gpu_va_writable: bool,
	pub last_used_tick: u64,
	pub eviction_count: u32,
}

/// Single entry in the GPU VA page table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GpuPte {
	pub phys_addr: u64,
	pub page_size: GpuPageSize,
	pub flags: u32,
	pub alloc_id: u64,
}

/// GPU virtual address page table supporting mixed 4 KiB and 64 KiB pages.
#[derive(Debug, Clone, Default)]
pub struct GpuVaPageTable {
	/// Maps page-aligned GPU VA -> PTE.
	entries: BTreeMap<u64, GpuPte>,
}

impl GpuVaPageTable {
	pub fn new() -> Self {
		Self {
			entries: BTreeMap::new(),
		}
	}

	pub fn mapped_page_count(&self) -> usize {
		self.entries.len()
	}

	/// Maps `[gpu_va, gpu_va + size_bytes)` to `[phys_addr, phys_addr + size_bytes)`
	/// using `page_size` pages. Rejects unaligned addresses or overlapping mappings.
	pub fn map_range(
		&mut self,
		gpu_va: u64,
		phys_addr: u64,
		size_bytes: u64,
		page_size: GpuPageSize,
		flags: u32,
		alloc_id: u64,
	) -> Result<usize, Win32kError> {
		let ps = page_size.bytes();
		if size_bytes == 0 || (gpu_va % ps) != 0 || (phys_addr % ps) != 0 || (size_bytes % ps) != 0
		{
			return Err(Win32kError::InvalidParameter);
		}
		let end_va = gpu_va
			.checked_add(size_bytes)
			.ok_or(Win32kError::InvalidParameter)?;

		// Reject overlap with any existing 4 KiB or 64 KiB mapping.
		for (&existing_va, pte) in &self.entries {
			let existing_end = existing_va + pte.page_size.bytes();
			if existing_va < end_va && gpu_va < existing_end {
				return Err(Win32kError::AlreadyExists);
			}
		}

		let mut pte_flags = flags | GPU_PTE_VALID;
		if page_size == GpuPageSize::Page64KiB {
			pte_flags |= GPU_PTE_LARGE_64K;
		}
		let mut count = 0usize;
		let mut off = 0u64;
		while off < size_bytes {
			self.entries.insert(
				gpu_va + off,
				GpuPte {
					phys_addr: phys_addr + off,
					page_size,
					flags: pte_flags,
					alloc_id,
				},
			);
			off += ps;
			count += 1;
		}
		Ok(count)
	}

	/// Unmaps all PTEs belonging to `alloc_id` and returns the count removed.
	pub fn unmap_alloc(&mut self, alloc_id: u64) -> usize {
		let keys: Vec<u64> = self
			.entries
			.iter()
			.filter(|(_, pte)| pte.alloc_id == alloc_id)
			.map(|(&va, _)| va)
			.collect();
		let removed = keys.len();
		for k in keys {
			self.entries.remove(&k);
		}
		removed
	}

	/// Unmaps all PTEs starting inside `[gpu_va, gpu_va + size_bytes)`.
	pub fn unmap_range(&mut self, gpu_va: u64, size_bytes: u64) -> usize {
		let end_va = gpu_va.saturating_add(size_bytes);
		let keys: Vec<u64> = self
			.entries
			.range(gpu_va..end_va)
			.map(|(&va, _)| va)
			.collect();
		let removed = keys.len();
		for k in keys {
			self.entries.remove(&k);
		}
		removed
	}

	/// Translates an arbitrary byte GPU VA to `(phys_addr, page_size, flags)`.
	pub fn translate(&self, gpu_va: u64) -> Option<(u64, GpuPageSize, u32)> {
		// Find the greatest mapped base VA <= gpu_va.
		let (&base_va, pte) = self.entries.range(..=gpu_va).next_back()?;
		if (pte.flags & GPU_PTE_VALID) == 0 {
			return None;
		}
		let offset = gpu_va - base_va;
		if offset < pte.page_size.bytes() {
			Some((pte.phys_addr + offset, pte.page_size, pte.flags))
		} else {
			None
		}
	}
}

/// `dxgmms2.sys` Video Memory Manager (`VidMm`).
#[derive(Debug)]
pub struct VidMmManager {
	pub vram: MemorySegment,
	pub aperture: MemorySegment,
	pub page_table: GpuVaPageTable,
	allocations: BTreeMap<u64, VidMmAllocation>,
	next_alloc_id: u64,
	next_gpu_va: u64,
	total_evictions: u64,
}

impl VidMmManager {
	pub fn new(vram_size: u64, aperture_size: u64) -> Self {
		Self {
			vram: MemorySegment::new(0, SegmentKind::LocalVram, 0x1000_0000, vram_size),
			aperture: MemorySegment::new(1, SegmentKind::SystemAperture, 0x8000_0000, aperture_size),
			page_table: GpuVaPageTable::new(),
			allocations: BTreeMap::new(),
			next_alloc_id: 1,
			next_gpu_va: 0x0000_0001_0000_0000,
			total_evictions: 0,
		}
	}

	pub const fn total_evictions(&self) -> u64 {
		self.total_evictions
	}

	pub fn allocation(&self, alloc_id: u64) -> Option<&VidMmAllocation> {
		self.allocations.get(&alloc_id)
	}

	/// Creates an uncommitted GPU allocation rounded up to `page_size`.
	pub fn create_allocation(
		&mut self,
		owner_pid: u32,
		size_bytes: u64,
		preferred_segment: SegmentKind,
		page_size: GpuPageSize,
		pinned: bool,
	) -> Result<u64, Win32kError> {
		if size_bytes == 0 {
			return Err(Win32kError::InvalidParameter);
		}
		let aligned_size = page_size.align_up(size_bytes);
		let alloc_id = self.next_alloc_id;
		self.next_alloc_id += 1;

		self.allocations.insert(
			alloc_id,
			VidMmAllocation {
				alloc_id,
				owner_pid,
				size_bytes: aligned_size,
				preferred_segment,
				page_size,
				pinned,
				residency: ResidencyState::Uncommitted,
				gpu_va: None,
				gpu_va_writable: true,
				last_used_tick: 0,
				eviction_count: 0,
			},
		);
		Ok(alloc_id)
	}

	/// Makes `alloc_id` resident in its preferred segment, running LRU eviction
	/// of non-pinned allocations when VRAM is full. Updates any existing GPU VA
	/// page table mapping to point at the new physical address.
	pub fn make_resident(&mut self, alloc_id: u64, now_tick: u64) -> Result<u64, Win32kError> {
		let (size_bytes, preferred, page_size, current_residency, existing_va, writable) = {
			let a = self
				.allocations
				.get_mut(&alloc_id)
				.ok_or(Win32kError::InvalidHandle)?;
			a.last_used_tick = now_tick;
			(
				a.size_bytes,
				a.preferred_segment,
				a.page_size,
				a.residency,
				a.gpu_va,
				a.gpu_va_writable,
			)
		};

		// Already resident in preferred segment.
		if let ResidencyState::Resident {
			segment_kind,
			phys_addr,
			..
		} = current_residency
		{
			if segment_kind == preferred {
				return Ok(phys_addr);
			}
			// Release old non-preferred segment before promoting.
			self.release_residency(alloc_id);
		}

		let align = page_size.bytes();
		let mut placed = self.try_alloc_in_segment(preferred, size_bytes, align);

		// If preferred segment is full, run LRU eviction on non-pinned allocations in that segment.
		while placed.is_none() {
			let Some(victim_id) = self.find_lru_victim(preferred, alloc_id) else {
				break;
			};
			self.demote_or_evict_victim(victim_id);
			placed = self.try_alloc_in_segment(preferred, size_bytes, align);
		}

		// Fallback to SystemAperture if LocalVram still cannot fit.
		let (final_kind, phys_offset, phys_addr) = if let Some((off, addr)) = placed {
			(preferred, off, addr)
		} else if preferred == SegmentKind::LocalVram {
			if let Some((off, addr)) =
				self.try_alloc_in_segment(SegmentKind::SystemAperture, size_bytes, align)
			{
				(SegmentKind::SystemAperture, off, addr)
			} else {
				return Err(Win32kError::OutOfVideoMemory);
			}
		} else {
			return Err(Win32kError::OutOfVideoMemory);
		};

		if let Some(a) = self.allocations.get_mut(&alloc_id) {
			a.residency = ResidencyState::Resident {
				segment_kind: final_kind,
				phys_offset,
				phys_addr,
			};
			a.last_used_tick = now_tick;
		}

		// Refresh GPU VA page table entries if this allocation already has a VA.
		if let Some(va) = existing_va {
			self.page_table.unmap_alloc(alloc_id);
			let mut flags = GPU_PTE_VALID;
			if writable {
				flags |= GPU_PTE_WRITE;
			}
			if final_kind == SegmentKind::SystemAperture {
				flags |= GPU_PTE_SYSTEM_APERTURE;
			}
			let _ = self
				.page_table
				.map_range(va, phys_addr, size_bytes, page_size, flags, alloc_id);
		}

		Ok(phys_addr)
	}

	/// Maps a resident allocation at an explicit `gpu_va` using its configured
	/// 4 KiB or 64 KiB page size.
	pub fn map_gpu_va(
		&mut self,
		alloc_id: u64,
		gpu_va: u64,
		writable: bool,
	) -> Result<usize, Win32kError> {
		let (size_bytes, page_size, segment_kind, phys_addr) = {
			let a = self
				.allocations
				.get(&alloc_id)
				.ok_or(Win32kError::InvalidHandle)?;
			match a.residency {
				ResidencyState::Resident {
					segment_kind,
					phys_addr,
					..
				} => (a.size_bytes, a.page_size, segment_kind, phys_addr),
				_ => return Err(Win32kError::InvalidState),
			}
		};

		let mut flags = GPU_PTE_VALID;
		if writable {
			flags |= GPU_PTE_WRITE;
		}
		if segment_kind == SegmentKind::SystemAperture {
			flags |= GPU_PTE_SYSTEM_APERTURE;
		}
		let mapped = self
			.page_table
			.map_range(gpu_va, phys_addr, size_bytes, page_size, flags, alloc_id)?;
		if let Some(a) = self.allocations.get_mut(&alloc_id) {
			a.gpu_va = Some(gpu_va);
			a.gpu_va_writable = writable;
		}
		Ok(mapped)
	}

	/// Allocates a fresh page-aligned GPU VA and maps the resident allocation.
	pub fn allocate_and_map_gpu_va(
		&mut self,
		alloc_id: u64,
		writable: bool,
	) -> Result<u64, Win32kError> {
		let (size_bytes, page_size) = {
			let a = self
				.allocations
				.get(&alloc_id)
				.ok_or(Win32kError::InvalidHandle)?;
			(a.size_bytes, a.page_size)
		};
		let va = page_size.align_up(self.next_gpu_va);
		self.map_gpu_va(alloc_id, va, writable)?;
		self.next_gpu_va = va.saturating_add(size_bytes);
		Ok(va)
	}

	/// Explicitly evicts a non-pinned allocation and invalidates its GPU PTEs.
	pub fn evict_allocation(&mut self, alloc_id: u64) -> Result<(), Win32kError> {
		let pinned = self
			.allocations
			.get(&alloc_id)
			.ok_or(Win32kError::InvalidHandle)?
			.pinned;
		if pinned {
			return Err(Win32kError::AccessDenied);
		}
		self.release_residency(alloc_id);
		self.page_table.unmap_alloc(alloc_id);
		if let Some(a) = self.allocations.get_mut(&alloc_id) {
			a.residency = ResidencyState::Evicted;
			a.eviction_count = a.eviction_count.saturating_add(1);
		}
		self.total_evictions += 1;
		Ok(())
	}

	/// Destroys an allocation, unmapping its GPU VA and releasing segment space.
	pub fn destroy_allocation(&mut self, alloc_id: u64) -> Result<(), Win32kError> {
		if !self.allocations.contains_key(&alloc_id) {
			return Err(Win32kError::InvalidHandle);
		}
		self.release_residency(alloc_id);
		self.page_table.unmap_alloc(alloc_id);
		self.allocations.remove(&alloc_id);
		Ok(())
	}

	fn try_alloc_in_segment(
		&mut self,
		kind: SegmentKind,
		size: u64,
		align: u64,
	) -> Option<(u64, u64)> {
		let seg = match kind {
			SegmentKind::LocalVram => &mut self.vram,
			SegmentKind::SystemAperture => &mut self.aperture,
		};
		let off = seg.allocate(size, align)?;
		Some((off, seg.base_phys + off))
	}

	fn release_residency(&mut self, alloc_id: u64) {
		let Some(a) = self.allocations.get_mut(&alloc_id) else {
			return;
		};
		if let ResidencyState::Resident {
			segment_kind,
			phys_offset,
			..
		} = a.residency
		{
			let size = a.size_bytes;
			match segment_kind {
				SegmentKind::LocalVram => self.vram.free(phys_offset, size),
				SegmentKind::SystemAperture => self.aperture.free(phys_offset, size),
			}
			a.residency = ResidencyState::Uncommitted;
		}
	}

	fn find_lru_victim(&self, kind: SegmentKind, exclude_id: u64) -> Option<u64> {
		self.allocations
			.values()
			.filter(|a| {
				a.alloc_id != exclude_id
					&& !a.pinned
					&& matches!(
						a.residency,
						ResidencyState::Resident { segment_kind, .. } if segment_kind == kind
					)
			})
			.min_by_key(|a| (a.last_used_tick, a.alloc_id))
			.map(|a| a.alloc_id)
	}

	fn demote_or_evict_victim(&mut self, victim_id: u64) {
		let (size_bytes, page_size, current_kind, existing_va, writable) = {
			let Some(v) = self.allocations.get(&victim_id) else {
				return;
			};
			let kind = match v.residency {
				ResidencyState::Resident { segment_kind, .. } => segment_kind,
				_ => return,
			};
			(v.size_bytes, v.page_size, kind, v.gpu_va, v.gpu_va_writable)
		};

		self.release_residency(victim_id);
		self.page_table.unmap_alloc(victim_id);

		// Try demoting VRAM victim into SystemAperture; otherwise mark Evicted.
		if current_kind == SegmentKind::LocalVram {
			if let Some((off, addr)) =
				self.try_alloc_in_segment(SegmentKind::SystemAperture, size_bytes, page_size.bytes())
			{
				if let Some(v) = self.allocations.get_mut(&victim_id) {
					v.residency = ResidencyState::Resident {
						segment_kind: SegmentKind::SystemAperture,
						phys_offset: off,
						phys_addr: addr,
					};
					v.eviction_count = v.eviction_count.saturating_add(1);
				}
				if let Some(va) = existing_va {
					let mut flags = GPU_PTE_VALID | GPU_PTE_SYSTEM_APERTURE;
					if writable {
						flags |= GPU_PTE_WRITE;
					}
					let _ = self
						.page_table
						.map_range(va, addr, size_bytes, page_size, flags, victim_id);
				}
				self.total_evictions += 1;
				return;
			}
		}

		if let Some(v) = self.allocations.get_mut(&victim_id) {
			v.residency = ResidencyState::Evicted;
			v.eviction_count = v.eviction_count.saturating_add(1);
		}
		self.total_evictions += 1;
	}
}

// ---------------------------------------------------------------------------
// VidSch: GPU Scheduler, Priority Bands, Monotonic Fences, Preemption, TDR
// ---------------------------------------------------------------------------

/// Default TDR timeout in ticks/ms (matches Windows `TdrDelay` = 2 seconds).
pub const DEFAULT_TDR_DELAY_MS: u64 = 2000;

/// GPU engine node ordinals.
pub const GPU_ENGINE_3D: u32 = 0;
pub const GPU_ENGINE_COPY: u32 = 1;
pub const GPU_ENGINE_VIDEO: u32 = 2;

/// WDDM scheduling priority bands (`D3DKMT_SCHEDULINGPRIORITYCLASS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum GpuPriorityBand {
	Low = 0,
	Normal = 1,
	High = 2,
	Realtime = 3,
}

/// Command packet queued on a GPU context (`VIDSCH_DMA_PACKET`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandPacket {
	pub packet_id: u64,
	pub context_id: u64,
	pub engine_node: u32,
	pub priority: GpuPriorityBand,
	pub fence_value: u64,
	pub total_work_units: u32,
	pub remaining_work_units: u32,
	pub referenced_allocs: Vec<u64>,
	pub submitted_tick: u64,
	pub started_tick: Option<u64>,
	pub preemptable: bool,
	pub label: String,
}

/// GPU hardware context owning a FIFO command-packet queue.
#[derive(Debug, Clone)]
pub struct VidSchContext {
	pub context_id: u64,
	pub owner_pid: u32,
	pub engine_node: u32,
	pub priority: GpuPriorityBand,
	pub queue: VecDeque<CommandPacket>,
	pub last_submitted_fence: u64,
	pub last_completed_fence: u64,
	pub preempted_count: u64,
	pub tdr_blame_count: u32,
}

/// Monotonic hardware fence tracker with waiting thread IDs.
#[derive(Debug, Clone)]
pub struct MonotonicFence {
	next_value: u64,
	signaled_value: u64,
	waiters: Vec<(u64, u32)>,
}

impl MonotonicFence {
	pub fn new() -> Self {
		Self {
			next_value: 1,
			signaled_value: 0,
			waiters: Vec::new(),
		}
	}

	pub const fn signaled_value(&self) -> u64 {
		self.signaled_value
	}

	pub fn allocate_value(&mut self) -> u64 {
		let v = self.next_value;
		self.next_value = self.next_value.saturating_add(1);
		v
	}

	/// Registers `waiter_tid` to wake once `signaled_value >= target_fence`.
	/// Returns `true` if already signaled immediately.
	pub fn wait_for(&mut self, target_fence: u64, waiter_tid: u32) -> bool {
		if self.signaled_value >= target_fence {
			return true;
		}
		self.waiters.push((target_fence, waiter_tid));
		false
	}

	/// Monotonically advances `signaled_value` to `max(signaled_value, value)`
	/// and returns all woken waiter TIDs.
	pub fn signal(&mut self, value: u64) -> Vec<u32> {
		if value > self.signaled_value {
			self.signaled_value = value;
		}
		let mut woken = Vec::new();
		let mut remaining = Vec::new();
		for (target, tid) in self.waiters.drain(..) {
			if self.signaled_value >= target {
				woken.push(tid);
			} else {
				remaining.push((target, tid));
			}
		}
		self.waiters = remaining;
		woken
	}
}

impl Default for MonotonicFence {
	fn default() -> Self {
		Self::new()
	}
}

/// Timeout Detection and Recovery (`TDR`) reset record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TdrEvent {
	pub engine_node: u32,
	pub guilty_context_id: u64,
	pub guilty_pid: u32,
	pub guilty_packet_id: u64,
	pub fence_value: u64,
	pub elapsed_ticks: u64,
}

/// Summary returned by `VidSchScheduler::step_gpu`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GpuStepReport {
	pub completed_fences: Vec<u64>,
	pub woken_tids: Vec<u32>,
	pub tdr_events: Vec<TdrEvent>,
}

/// `dxgmms2.sys` GPU Scheduler (`VidSch`).
#[derive(Debug)]
pub struct VidSchScheduler {
	contexts: BTreeMap<u64, VidSchContext>,
	/// Active in-flight packet per GPU engine node.
	running: BTreeMap<u32, CommandPacket>,
	pub fence: MonotonicFence,
	next_context_id: u64,
	next_packet_id: u64,
	rr_cursor: u64,
	tdr_timeout_ticks: u64,
	preemption_events: u64,
	tdr_history: Vec<TdrEvent>,
}

impl VidSchScheduler {
	pub fn new() -> Self {
		Self::with_tdr_timeout(DEFAULT_TDR_DELAY_MS)
	}

	pub fn with_tdr_timeout(tdr_timeout_ticks: u64) -> Self {
		Self {
			contexts: BTreeMap::new(),
			running: BTreeMap::new(),
			fence: MonotonicFence::new(),
			next_context_id: 1,
			next_packet_id: 1,
			rr_cursor: 0,
			tdr_timeout_ticks: tdr_timeout_ticks.max(1),
			preemption_events: 0,
			tdr_history: Vec::new(),
		}
	}

	pub const fn preemption_events(&self) -> u64 {
		self.preemption_events
	}

	pub fn tdr_history(&self) -> &[TdrEvent] {
		&self.tdr_history
	}

	pub fn context(&self, context_id: u64) -> Option<&VidSchContext> {
		self.contexts.get(&context_id)
	}

	pub fn running_packet(&self, engine_node: u32) -> Option<&CommandPacket> {
		self.running.get(&engine_node)
	}

	/// Creates a GPU scheduling context bound to an engine node and priority band.
	pub fn create_context(
		&mut self,
		owner_pid: u32,
		engine_node: u32,
		priority: GpuPriorityBand,
	) -> u64 {
		let context_id = self.next_context_id;
		self.next_context_id += 1;
		self.contexts.insert(
			context_id,
			VidSchContext {
				context_id,
				owner_pid,
				engine_node,
				priority,
				queue: VecDeque::new(),
				last_submitted_fence: 0,
				last_completed_fence: 0,
				preempted_count: 0,
				tdr_blame_count: 0,
			},
		);
		context_id
	}

	/// Submits a command packet to `context_id` and returns its monotonic fence value.
	///
	/// If a lower-priority preemptable packet is currently executing on the same
	/// engine node, it is preempted back to the front of its context queue and
	/// the new higher-priority packet is dispatched immediately.
	pub fn submit_packet(
		&mut self,
		context_id: u64,
		work_units: u32,
		referenced_allocs: Vec<u64>,
		preemptable: bool,
		label: &str,
		now_tick: u64,
	) -> Result<u64, Win32kError> {
		if work_units == 0 {
			return Err(Win32kError::InvalidParameter);
		}
		let (engine_node, priority) = {
			let ctx = self
				.contexts
				.get(&context_id)
				.ok_or(Win32kError::InvalidHandle)?;
			(ctx.engine_node, ctx.priority)
		};

		let fence_value = self.fence.allocate_value();
		let packet_id = self.next_packet_id;
		self.next_packet_id += 1;

		let packet = CommandPacket {
			packet_id,
			context_id,
			engine_node,
			priority,
			fence_value,
			total_work_units: work_units,
			remaining_work_units: work_units,
			referenced_allocs,
			submitted_tick: now_tick,
			started_tick: None,
			preemptable,
			label: String::from(label),
		};

		if let Some(ctx) = self.contexts.get_mut(&context_id) {
			ctx.last_submitted_fence = fence_value;
			ctx.queue.push_back(packet);
		}

		// Check if we should preempt a lower-priority packet on the same engine.
		let should_preempt = self
			.running
			.get(&engine_node)
			.is_some_and(|cur| cur.preemptable && priority > cur.priority);
		if should_preempt {
			if let Some(mut victim) = self.running.remove(&engine_node) {
				victim.started_tick = None;
				if let Some(vctx) = self.contexts.get_mut(&victim.context_id) {
					vctx.preempted_count += 1;
					vctx.queue.push_front(victim);
				}
				self.preemption_events += 1;
			}
		}

		// Dispatch immediately if the engine is now idle.
		if !self.running.contains_key(&engine_node) {
			self.dispatch_engine(engine_node, now_tick);
		}

		Ok(fence_value)
	}

	/// Advances GPU execution by `delta_work` units on every active engine at
	/// timestamp `now_tick`, checking TDR watchdogs and signaling completed fences.
	///
	/// Passing `delta_work == 0` advances wall-clock time without GPU progress,
	/// allowing deterministic TDR watchdog detection when a packet stalls.
	pub fn step_gpu(&mut self, now_tick: u64, delta_work: u32) -> GpuStepReport {
		let mut report = GpuStepReport::default();
		let active_engines: Vec<u32> = self.running.keys().copied().collect();

		for engine in active_engines {
			let mut completed = false;
			let mut hung_elapsed: Option<u64> = None;

			if let Some(pkt) = self.running.get_mut(&engine) {
				let start = pkt.started_tick.get_or_insert(now_tick);
				let elapsed = now_tick.saturating_sub(*start);
				if delta_work > 0 {
					pkt.remaining_work_units = pkt.remaining_work_units.saturating_sub(delta_work);
				}
				if pkt.remaining_work_units == 0 {
					completed = true;
				} else if elapsed >= self.tdr_timeout_ticks {
					hung_elapsed = Some(elapsed);
				}
			}

			if completed {
				if let Some(pkt) = self.running.remove(&engine) {
					if let Some(ctx) = self.contexts.get_mut(&pkt.context_id) {
						ctx.last_completed_fence = ctx.last_completed_fence.max(pkt.fence_value);
					}
					let woken = self.fence.signal(pkt.fence_value);
					report.completed_fences.push(pkt.fence_value);
					report.woken_tids.extend(woken);
					self.dispatch_engine(engine, now_tick);
				}
			} else if let Some(elapsed_ticks) = hung_elapsed {
				if let Some(pkt) = self.running.remove(&engine) {
					let guilty_pid = if let Some(ctx) = self.contexts.get_mut(&pkt.context_id) {
						ctx.tdr_blame_count = ctx.tdr_blame_count.saturating_add(1);
						ctx.last_completed_fence = ctx.last_completed_fence.max(pkt.fence_value);
						ctx.owner_pid
					} else {
						0
					};
					let event = TdrEvent {
						engine_node: engine,
						guilty_context_id: pkt.context_id,
						guilty_pid,
						guilty_packet_id: pkt.packet_id,
						fence_value: pkt.fence_value,
						elapsed_ticks,
					};
					self.tdr_history.push(event.clone());
					report.tdr_events.push(event);

					// Forcibly signal fence on TDR recovery so waiting threads unblock.
					let woken = self.fence.signal(pkt.fence_value);
					report.completed_fences.push(pkt.fence_value);
					report.woken_tids.extend(woken);

					// Recover engine and schedule next queued context.
					self.dispatch_engine(engine, now_tick);
				}
			}
		}

		report
	}

	fn dispatch_engine(&mut self, engine_node: u32, now_tick: u64) {
		if self.running.contains_key(&engine_node) {
			return;
		}
		// Pick highest priority band with a non-empty queue on `engine_node`,
		// rotating by `rr_cursor` for fairness within the same priority band.
		let mut best: Option<(GpuPriorityBand, u64, u64)> = None;
		for (&ctx_id, ctx) in &self.contexts {
			if ctx.engine_node != engine_node || ctx.queue.is_empty() {
				continue;
			}
			let rr_key = ctx_id.wrapping_sub(self.rr_cursor);
			let better = match best {
				None => true,
				Some((best_prio, best_rr, _)) => {
					ctx.priority > best_prio || (ctx.priority == best_prio && rr_key < best_rr)
				}
			};
			if better {
				best = Some((ctx.priority, rr_key, ctx_id));
			}
		}

		if let Some((_, _, chosen_id)) = best {
			if let Some(ctx) = self.contexts.get_mut(&chosen_id) {
				if let Some(mut pkt) = ctx.queue.pop_front() {
					pkt.started_tick = Some(now_tick);
					self.running.insert(engine_node, pkt);
					self.rr_cursor = chosen_id.wrapping_add(1);
				}
			}
		}
	}
}

impl Default for VidSchScheduler {
	fn default() -> Self {
		Self::new()
	}
}
