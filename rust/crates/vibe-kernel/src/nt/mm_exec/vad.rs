//! Per-process Virtual Address Descriptor (VAD) Tree.
//!
//! Tracks reserved and committed virtual address ranges with 64 KiB allocation
//! granularity and 4 KiB page granularity, implementing `NtAllocateVirtualMemory`,
//! `NtFreeVirtualMemory`, `NtProtectVirtualMemory`, and `NtQueryVirtualMemory`.

use alloc::collections::BTreeMap;
use alloc::vec::Vec;

use super::{
	ALLOCATION_GRANULARITY, MEM_COMMIT, MEM_DECOMMIT, MEM_FREE, MEM_IMAGE, MEM_MAPPED, MEM_PRIVATE,
	MEM_RELEASE, MEM_RESERVE, MEM_TOP_DOWN, MmError, PAGE_NOACCESS, PAGE_SIZE, align_down, align_up,
	is_valid_protect,
};

/// Default lowest allocatable user-mode virtual address (64 KiB).
pub const DEFAULT_USER_MIN: u64 = 0x0000_0000_0001_0000;
/// Default highest user-mode virtual address (standard 64-bit Windows ceiling).
pub const DEFAULT_USER_MAX: u64 = 0x0000_7FFF_FFFE_0000;

/// Classification of a virtual address descriptor region.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadType {
	/// Private anonymous memory (pagefile-backed).
	Private,
	/// Mapped data or pagefile section view.
	MappedSection,
	/// Mapped PE executable image view.
	ImageMap,
}

impl VadType {
	/// Converts the VAD type into its NT `MEM_*` type flag.
	pub const fn to_mem_type(self) -> u32 {
		match self {
			Self::Private => MEM_PRIVATE,
			Self::MappedSection => MEM_MAPPED,
			Self::ImageMap => MEM_IMAGE,
		}
	}
}

/// A contiguous virtual address range with uniform state and protection attributes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VadNode {
	/// Inclusive page-aligned start virtual address.
	pub start_va: u64,
	/// Exclusive page-aligned end virtual address.
	pub end_va: u64,
	/// Base address of the parent 64 KiB reservation.
	pub allocation_base: u64,
	/// Initial page protection supplied when the region was reserved.
	pub allocation_protect: u32,
	/// Current page protection (valid when `state == MEM_COMMIT`).
	pub protect: u32,
	/// Region state: `MEM_RESERVE` or `MEM_COMMIT`.
	pub state: u32,
	/// Region classification.
	pub vad_type: VadType,
	/// Backing section identifier for `MappedSection` and `ImageMap` nodes.
	pub section_id: Option<u64>,
	/// Byte offset within the backing section corresponding to `start_va`.
	pub section_offset: u64,
}

impl VadNode {
	/// Size of this descriptor in bytes.
	pub const fn size(&self) -> u64 {
		self.end_va.saturating_sub(self.start_va)
	}

	/// Returns true if two adjacent nodes can be coalesced into one.
	fn can_merge_with(&self, next: &Self) -> bool {
		if self.end_va != next.start_va {
			return false;
		}
		if self.allocation_base != next.allocation_base
			|| self.allocation_protect != next.allocation_protect
			|| self.protect != next.protect
			|| self.state != next.state
			|| self.vad_type != next.vad_type
			|| self.section_id != next.section_id
		{
			return false;
		}
		if self.section_id.is_some() {
			return self.section_offset.saturating_add(self.size()) == next.section_offset;
		}
		true
	}
}

/// Mirrors NT `MEMORY_BASIC_INFORMATION` returned by `NtQueryVirtualMemory`.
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

/// Per-process Virtual Address Descriptor tree.
#[derive(Debug, Clone)]
pub struct VadTree {
	nodes: BTreeMap<u64, VadNode>,
	user_min: u64,
	user_max: u64,
}

impl Default for VadTree {
	fn default() -> Self {
		Self::new()
	}
}

impl VadTree {
	/// Creates a VAD tree covering the default 64-bit user address space.
	pub fn new() -> Self {
		Self {
			nodes: BTreeMap::new(),
			user_min: DEFAULT_USER_MIN,
			user_max: DEFAULT_USER_MAX,
		}
	}

	/// Creates a VAD tree with explicit `[user_min, user_max)` bounds.
	pub fn with_bounds(user_min: u64, user_max: u64) -> Result<Self, MmError> {
		let min_aligned = align_up(user_min, ALLOCATION_GRANULARITY).ok_or(MmError::InvalidParameter)?;
		let max_aligned = align_down(user_max, ALLOCATION_GRANULARITY);
		if min_aligned >= max_aligned {
			return Err(MmError::InvalidParameter);
		}
		Ok(Self {
			nodes: BTreeMap::new(),
			user_min: min_aligned,
			user_max: max_aligned,
		})
	}

	/// Returns the number of VAD nodes currently in the tree.
	pub fn len(&self) -> usize {
		self.nodes.len()
	}

	/// Returns true when no virtual regions are reserved or committed.
	pub fn is_empty(&self) -> bool {
		self.nodes.is_empty()
	}

	/// Iterates over all VAD nodes in ascending virtual address order.
	pub fn nodes(&self) -> impl Iterator<Item = &VadNode> {
		self.nodes.values()
	}

	/// Finds the VAD node containing `va`, if any.
	pub fn find_node(&self, va: u64) -> Option<&VadNode> {
		let (_, node) = self.nodes.range(..=va).next_back()?;
		if va < node.end_va { Some(node) } else { None }
	}

	/// Total committed bytes across all VAD nodes.
	pub fn committed_bytes(&self) -> u64 {
		self.nodes
			.values()
			.filter(|n| n.state == MEM_COMMIT)
			.map(VadNode::size)
			.sum()
	}

	/// Total reserved (including committed) bytes across all VAD nodes.
	pub fn reserved_bytes(&self) -> u64 {
		self.nodes.values().map(VadNode::size).sum()
	}

	/// Implements `NtAllocateVirtualMemory`.
	///
	/// Supports `MEM_RESERVE`, `MEM_COMMIT`, `MEM_RESERVE | MEM_COMMIT`, and
	/// `MEM_TOP_DOWN`. Returns `(actual_base, actual_size)`.
	pub fn nt_allocate_virtual_memory(
		&mut self,
		base_address: u64,
		region_size: u64,
		allocation_type: u32,
		protect: u32,
	) -> Result<(u64, u64), MmError> {
		if region_size == 0 || !is_valid_protect(protect) {
			return Err(MmError::InvalidParameter);
		}
		let allowed = MEM_COMMIT | MEM_RESERVE | MEM_TOP_DOWN;
		if (allocation_type & !allowed) != 0 {
			return Err(MmError::InvalidParameter);
		}
		let want_reserve = (allocation_type & MEM_RESERVE) != 0;
		let want_commit = (allocation_type & MEM_COMMIT) != 0;
		let top_down = (allocation_type & MEM_TOP_DOWN) != 0;
		if !want_reserve && !want_commit {
			return Err(MmError::InvalidParameter);
		}

		// Commit-only on an existing reserved region (when base_address != 0 and !want_reserve).
		if want_commit && !want_reserve {
			if base_address == 0 {
				// NT allows commit-only with null base to implicitly reserve+commit.
				return self.reserve_new_region(
					0,
					region_size,
					true,
					top_down,
					protect,
					VadType::Private,
					None,
					0,
				);
			}
			// If base_address falls inside an existing reservation, commit the sub-range.
			if self.find_node(base_address).is_some() {
				return self.commit_existing_range(base_address, region_size, protect);
			}
			// Otherwise NT treats commit at an unreserved fixed base as reserve+commit.
			return self.reserve_new_region(
				base_address,
				region_size,
				true,
				top_down,
				protect,
				VadType::Private,
				None,
				0,
			);
		}

		self.reserve_new_region(
			base_address,
			region_size,
			want_commit,
			top_down,
			protect,
			VadType::Private,
			None,
			0,
		)
	}

	/// Reserves and optionally commits a section or image view in this VAD tree.
	#[allow(clippy::too_many_arguments)]
	pub fn reserve_section_view(
		&mut self,
		base_address: u64,
		view_size: u64,
		top_down: bool,
		protect: u32,
		vad_type: VadType,
		section_id: u64,
		section_offset: u64,
	) -> Result<(u64, u64), MmError> {
		if view_size == 0 || !is_valid_protect(protect) || vad_type == VadType::Private {
			return Err(MmError::InvalidParameter);
		}
		self.reserve_new_region(
			base_address,
			view_size,
			true,
			top_down,
			protect,
			vad_type,
			Some(section_id),
			section_offset,
		)
	}

	/// Unmaps a previously mapped section or image view rooted at `base_address`.
	pub fn unmap_section_view(&mut self, base_address: u64) -> Result<(u64, u64), MmError> {
		let node = self.find_node(base_address).ok_or(MmError::NotMappedView)?;
		if node.vad_type == VadType::Private {
			return Err(MmError::NotMappedView);
		}
		let alloc_base = node.allocation_base;
		let keys: Vec<u64> = self
			.nodes
			.values()
			.filter(|n| n.allocation_base == alloc_base)
			.map(|n| n.start_va)
			.collect();
		let mut total = 0u64;
		for key in keys {
			if let Some(removed) = self.nodes.remove(&key) {
				total = total.saturating_add(removed.size());
			}
		}
		Ok((alloc_base, total))
	}

	/// Implements `NtFreeVirtualMemory` (`MEM_DECOMMIT` and `MEM_RELEASE`).
	pub fn nt_free_virtual_memory(
		&mut self,
		base_address: u64,
		region_size: u64,
		free_type: u32,
	) -> Result<(u64, u64), MmError> {
		match free_type {
			MEM_RELEASE => {
				if region_size != 0 {
					return Err(MmError::InvalidParameter);
				}
				let first = self.find_node(base_address).ok_or(MmError::UnableToFreeVm)?;
				if first.vad_type != VadType::Private {
					return Err(MmError::UnableToFreeVm);
				}
				if first.allocation_base != base_address {
					return Err(MmError::InvalidParameter);
				}
				let alloc_base = first.allocation_base;
				let keys: Vec<u64> = self
					.nodes
					.values()
					.filter(|n| n.allocation_base == alloc_base)
					.map(|n| n.start_va)
					.collect();
				let mut released = 0u64;
				for key in keys {
					if let Some(removed) = self.nodes.remove(&key) {
						released = released.saturating_add(removed.size());
					}
				}
				Ok((alloc_base, released))
			}
			MEM_DECOMMIT => {
				let start = align_down(base_address, PAGE_SIZE);
				let first = self.find_node(start).ok_or(MmError::UnableToFreeVm)?;
				if first.vad_type != VadType::Private {
					return Err(MmError::UnableToFreeVm);
				}
				let alloc_base = first.allocation_base;
				let (decommit_start, decommit_end) = if region_size == 0 {
					if start != alloc_base {
						return Err(MmError::InvalidParameter);
					}
					let end = self
						.nodes
						.values()
						.filter(|n| n.allocation_base == alloc_base)
						.map(|n| n.end_va)
						.max()
						.unwrap_or(start);
					(alloc_base, end)
				} else {
					let raw_end = base_address
						.checked_add(region_size)
						.ok_or(MmError::InvalidParameter)?;
					let end = align_up(raw_end, PAGE_SIZE).ok_or(MmError::InvalidParameter)?;
					(start, end)
				};

				self.ensure_range_covered(decommit_start, decommit_end, Some(alloc_base), false)?;
				self.split_at(decommit_start);
				self.split_at(decommit_end);

				let keys: Vec<u64> = self
					.nodes
					.range(decommit_start..decommit_end)
					.map(|(&k, _)| k)
					.collect();
				for key in keys {
					if let Some(node) = self.nodes.get_mut(&key) {
						node.state = MEM_RESERVE;
						node.protect = 0;
					}
				}
				self.coalesce_around(decommit_start, decommit_end);
				Ok((decommit_start, decommit_end - decommit_start))
			}
			_ => Err(MmError::InvalidParameter),
		}
	}

	/// Implements `NtProtectVirtualMemory`.
	///
	/// Returns `(page_aligned_base, page_aligned_size, old_protect)`.
	pub fn nt_protect_virtual_memory(
		&mut self,
		base_address: u64,
		region_size: u64,
		new_protect: u32,
	) -> Result<(u64, u64, u32), MmError> {
		if region_size == 0 || !is_valid_protect(new_protect) {
			return Err(MmError::InvalidParameter);
		}
		let start = align_down(base_address, PAGE_SIZE);
		let raw_end = base_address
			.checked_add(region_size)
			.ok_or(MmError::InvalidParameter)?;
		let end = align_up(raw_end, PAGE_SIZE).ok_or(MmError::InvalidParameter)?;

		self.ensure_range_covered(start, end, None, true)?;
		let old_protect = self
			.find_node(start)
			.map(|n| n.protect)
			.ok_or(MmError::NotCommitted)?;

		self.split_at(start);
		self.split_at(end);

		let keys: Vec<u64> = self.nodes.range(start..end).map(|(&k, _)| k).collect();
		for key in keys {
			if let Some(node) = self.nodes.get_mut(&key) {
				node.protect = new_protect;
			}
		}
		self.coalesce_around(start, end);
		Ok((start, end - start, old_protect))
	}

	/// Implements `NtQueryVirtualMemory` (`MemoryBasicInformation`).
	pub fn nt_query_virtual_memory(&self, address: u64) -> Result<MemoryBasicInformation, MmError> {
		let page_addr = align_down(address, PAGE_SIZE);
		if page_addr >= self.user_max {
			return Err(MmError::InvalidParameter);
		}

		if let Some(node) = self.find_node(page_addr) {
			return Ok(MemoryBasicInformation {
				base_address: page_addr,
				allocation_base: node.allocation_base,
				allocation_protect: node.allocation_protect,
				region_size: node.end_va - page_addr,
				state: node.state,
				protect: if node.state == MEM_COMMIT {
					node.protect
				} else {
					0
				},
				mem_type: node.vad_type.to_mem_type(),
			});
		}

		let next_start = self
			.nodes
			.range(page_addr..)
			.next()
			.map(|(&k, _)| k)
			.unwrap_or(self.user_max);

		Ok(MemoryBasicInformation {
			base_address: page_addr,
			allocation_base: 0,
			allocation_protect: 0,
			region_size: next_start.saturating_sub(page_addr),
			state: MEM_FREE,
			protect: PAGE_NOACCESS,
			mem_type: 0,
		})
	}

	#[allow(clippy::too_many_arguments)]
	fn reserve_new_region(
		&mut self,
		base_address: u64,
		region_size: u64,
		commit: bool,
		top_down: bool,
		protect: u32,
		vad_type: VadType,
		section_id: Option<u64>,
		section_offset: u64,
	) -> Result<(u64, u64), MmError> {
		let (chosen_base, aligned_size) = if base_address != 0 {
			let start = align_down(base_address, ALLOCATION_GRANULARITY);
			let raw_end = base_address
				.checked_add(region_size)
				.ok_or(MmError::InvalidParameter)?;
			let end = align_up(raw_end, PAGE_SIZE).ok_or(MmError::InvalidParameter)?;
			if start < self.user_min || end > self.user_max || start >= end {
				return Err(MmError::InvalidParameter);
			}
			// Check overlap against existing reservations (taking 64 KiB granularity into account).
			let gran_end = align_up(end, ALLOCATION_GRANULARITY).ok_or(MmError::NoMemory)?;
			if self.has_overlap(start, gran_end.min(self.user_max)) {
				return Err(MmError::ConflictingAddresses);
			}
			(start, end - start)
		} else {
			let page_size = align_up(region_size, PAGE_SIZE).ok_or(MmError::InvalidParameter)?;
			let gran_size =
				align_up(page_size, ALLOCATION_GRANULARITY).ok_or(MmError::NoMemory)?;
			let start = if top_down {
				self.find_free_gap_top_down(gran_size)?
			} else {
				self.find_free_gap_bottom_up(gran_size)?
			};
			(start, page_size)
		};

		let node = VadNode {
			start_va: chosen_base,
			end_va: chosen_base + aligned_size,
			allocation_base: chosen_base,
			allocation_protect: protect,
			protect: if commit { protect } else { 0 },
			state: if commit { MEM_COMMIT } else { MEM_RESERVE },
			vad_type,
			section_id,
			section_offset,
		};
		self.nodes.insert(chosen_base, node);
		Ok((chosen_base, aligned_size))
	}

	fn commit_existing_range(
		&mut self,
		base_address: u64,
		region_size: u64,
		protect: u32,
	) -> Result<(u64, u64), MmError> {
		let start = align_down(base_address, PAGE_SIZE);
		let raw_end = base_address
			.checked_add(region_size)
			.ok_or(MmError::InvalidParameter)?;
		let end = align_up(raw_end, PAGE_SIZE).ok_or(MmError::InvalidParameter)?;
		if start < self.user_min || end > self.user_max || start >= end {
			return Err(MmError::InvalidParameter);
		}

		self.ensure_range_covered(start, end, None, false)?;
		self.split_at(start);
		self.split_at(end);

		let keys: Vec<u64> = self.nodes.range(start..end).map(|(&k, _)| k).collect();
		for key in keys {
			if let Some(node) = self.nodes.get_mut(&key) {
				node.state = MEM_COMMIT;
				node.protect = protect;
			}
		}
		self.coalesce_around(start, end);
		Ok((start, end - start))
	}

	fn has_overlap(&self, start: u64, end: u64) -> bool {
		if let Some((_, prev)) = self.nodes.range(..start).next_back() {
			let prev_gran_end =
				align_up(prev.end_va, ALLOCATION_GRANULARITY).unwrap_or(self.user_max);
			if prev_gran_end > start {
				return true;
			}
		}
		if let Some((&next_start, _)) = self.nodes.range(start..).next() {
			if next_start < end {
				return true;
			}
		}
		false
	}

	fn find_free_gap_bottom_up(&self, gran_size: u64) -> Result<u64, MmError> {
		let mut cursor = self.user_min;
		for node in self.nodes.values() {
			let node_start = align_down(node.start_va, ALLOCATION_GRANULARITY);
			if node_start >= cursor && node_start - cursor >= gran_size {
				return Ok(cursor);
			}
			let next_cursor =
				align_up(node.end_va, ALLOCATION_GRANULARITY).unwrap_or(self.user_max);
			if next_cursor > cursor {
				cursor = next_cursor;
			}
		}
		if self.user_max >= cursor && self.user_max - cursor >= gran_size {
			Ok(cursor)
		} else {
			Err(MmError::NoMemory)
		}
	}

	fn find_free_gap_top_down(&self, gran_size: u64) -> Result<u64, MmError> {
		let mut ceiling = self.user_max;
		for node in self.nodes.values().rev() {
			let node_end = align_up(node.end_va, ALLOCATION_GRANULARITY).unwrap_or(self.user_max);
			if ceiling >= node_end && ceiling - node_end >= gran_size {
				let candidate = align_down(ceiling - gran_size, ALLOCATION_GRANULARITY);
				if candidate >= node_end && candidate >= self.user_min {
					return Ok(candidate);
				}
			}
			let node_start = align_down(node.start_va, ALLOCATION_GRANULARITY);
			if node_start < ceiling {
				ceiling = node_start;
			}
		}
		if ceiling >= self.user_min && ceiling - self.user_min >= gran_size {
			let candidate = align_down(ceiling - gran_size, ALLOCATION_GRANULARITY);
			if candidate >= self.user_min {
				return Ok(candidate);
			}
		}
		Err(MmError::NoMemory)
	}

	fn ensure_range_covered(
		&self,
		start: u64,
		end: u64,
		required_alloc_base: Option<u64>,
		require_committed: bool,
	) -> Result<(), MmError> {
		let mut cursor = start;
		while cursor < end {
			let node = self.find_node(cursor).ok_or(MmError::NotCommitted)?;
			if let Some(expected_base) = required_alloc_base {
				if node.allocation_base != expected_base {
					return Err(MmError::InvalidParameter);
				}
			}
			if require_committed && node.state != MEM_COMMIT {
				return Err(MmError::NotCommitted);
			}
			cursor = node.end_va.min(end);
		}
		Ok(())
	}

	fn split_at(&mut self, va: u64) {
		let target_key = match self.nodes.range(..va).next_back() {
			Some((&k, node)) if node.start_va < va && va < node.end_va => k,
			_ => return,
		};
		let Some(mut left) = self.nodes.remove(&target_key) else {
			return;
		};
		let delta = va - left.start_va;
		let right = VadNode {
			start_va: va,
			end_va: left.end_va,
			allocation_base: left.allocation_base,
			allocation_protect: left.allocation_protect,
			protect: left.protect,
			state: left.state,
			vad_type: left.vad_type,
			section_id: left.section_id,
			section_offset: if left.section_id.is_some() {
				left.section_offset.saturating_add(delta)
			} else {
				0
			},
		};
		left.end_va = va;
		self.nodes.insert(left.start_va, left);
		self.nodes.insert(right.start_va, right);
	}

	fn coalesce_around(&mut self, start: u64, end: u64) {
		// Find the node immediately preceding `start` if any, then scan forward through `end`.
		let scan_start = self
			.nodes
			.range(..start)
			.next_back()
			.map(|(&k, _)| k)
			.unwrap_or(start);

		let keys: Vec<u64> = self
			.nodes
			.range(scan_start..=end)
			.map(|(&k, _)| k)
			.collect();

		let mut prev_key: Option<u64> = None;
		for key in keys {
			if let Some(pk) = prev_key {
				let should_merge = match (self.nodes.get(&pk), self.nodes.get(&key)) {
					(Some(a), Some(b)) => a.can_merge_with(b),
					_ => false,
				};
				if should_merge {
					if let Some(right) = self.nodes.remove(&key) {
						if let Some(left) = self.nodes.get_mut(&pk) {
							left.end_va = right.end_va;
						}
					}
					continue;
				}
			}
			prev_key = Some(key);
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::mm_exec::{
		PAGE_EXECUTE_READ, PAGE_READONLY, PAGE_READWRITE,
	};

	#[test]
	fn allocate_bottom_up_top_down_and_fixed_base_64k_granularity() {
		let mut vad = VadTree::with_bounds(0x0010_0000, 0x0050_0000).unwrap();

		let (b1, s1) = vad
			.nt_allocate_virtual_memory(0, 5000, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE)
			.unwrap();
		assert_eq!(b1, 0x0010_0000);
		assert_eq!(s1, 8192);

		// Second bottom-up allocation starts at the next 64 KiB boundary.
		let (b2, s2) = vad
			.nt_allocate_virtual_memory(0, 4096, MEM_RESERVE, PAGE_READWRITE)
			.unwrap();
		assert_eq!(b2, 0x0011_0000);
		assert_eq!(s2, 4096);

		// Top-down allocation lands at the top of the range on a 64 KiB boundary.
		let (b3, s3) = vad
			.nt_allocate_virtual_memory(
				0,
				0x1_0000,
				MEM_RESERVE | MEM_COMMIT | MEM_TOP_DOWN,
				PAGE_READONLY,
			)
			.unwrap();
		assert_eq!(b3, 0x004F_0000);
		assert_eq!(s3, 0x1_0000);

		// Fixed-base allocation at an aligned free slot succeeds; overlapping fails.
		let (b4, _) = vad
			.nt_allocate_virtual_memory(0x0020_0000, 0x2000, MEM_RESERVE, PAGE_READWRITE)
			.unwrap();
		assert_eq!(b4, 0x0020_0000);
		assert_eq!(
			vad.nt_allocate_virtual_memory(0x0020_1000, 0x1000, MEM_RESERVE, PAGE_READWRITE),
			Err(MmError::ConflictingAddresses)
		);
	}

	#[test]
	fn reserve_then_split_commit_protect_decommit_and_coalesce() {
		let mut vad = VadTree::new();

		// Reserve 16 pages (64 KiB).
		let (base, size) = vad
			.nt_allocate_virtual_memory(0, 16 * PAGE_SIZE, MEM_RESERVE, PAGE_READWRITE)
			.unwrap();
		assert_eq!(size, 16 * PAGE_SIZE);
		assert_eq!(vad.committed_bytes(), 0);
		assert_eq!(vad.len(), 1);

		// Commit middle 4 pages -> splits into [reserve 4, commit 4, reserve 8].
		vad.nt_allocate_virtual_memory(base + 4 * PAGE_SIZE, 4 * PAGE_SIZE, MEM_COMMIT, PAGE_READWRITE)
			.unwrap();
		assert_eq!(vad.len(), 3);
		assert_eq!(vad.committed_bytes(), 4 * PAGE_SIZE);

		// Protect inner 2 pages to PAGE_EXECUTE_READ -> splits again.
		let (pbase, psize, old) = vad
			.nt_protect_virtual_memory(base + 5 * PAGE_SIZE, 2 * PAGE_SIZE, PAGE_EXECUTE_READ)
			.unwrap();
		assert_eq!(pbase, base + 5 * PAGE_SIZE);
		assert_eq!(psize, 2 * PAGE_SIZE);
		assert_eq!(old, PAGE_READWRITE);
		assert_eq!(vad.len(), 5);

		// Querying the protected slice reports PAGE_EXECUTE_READ.
		let mbi = vad.nt_query_virtual_memory(base + 5 * PAGE_SIZE).unwrap();
		assert_eq!(mbi.state, MEM_COMMIT);
		assert_eq!(mbi.protect, PAGE_EXECUTE_READ);
		assert_eq!(mbi.region_size, 2 * PAGE_SIZE);
		assert_eq!(mbi.allocation_base, base);

		// Decommit the middle 4 pages -> coalesces back into a single reserved node.
		vad.nt_free_virtual_memory(base + 4 * PAGE_SIZE, 4 * PAGE_SIZE, MEM_DECOMMIT)
			.unwrap();
		assert_eq!(vad.committed_bytes(), 0);
		assert_eq!(vad.len(), 1);

		// Release the entire reservation.
		let (rbase, rsize) = vad.nt_free_virtual_memory(base, 0, MEM_RELEASE).unwrap();
		assert_eq!(rbase, base);
		assert_eq!(rsize, 16 * PAGE_SIZE);
		assert!(vad.is_empty());

		let free_mbi = vad.nt_query_virtual_memory(base).unwrap();
		assert_eq!(free_mbi.state, MEM_FREE);
		assert_eq!(free_mbi.protect, PAGE_NOACCESS);
	}
}
