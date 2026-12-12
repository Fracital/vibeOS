//! O(log n) `BTreeMap`-backed NT Virtual Address Descriptor (`MMVAD`) tree (`#![no_std]` + `alloc`).
//!
//! Implements 64 KiB allocation granularity and 4 KiB page granularity for:
//! - `mi_insert_vad`, `mi_find_vad`, `mi_find_free_gap` (bottom-up and `MEM_TOP_DOWN`)
//! - `mi_delete_vad`, `mi_split_vad` (exact partial `VirtualProtect` / `VirtualFree` splitting)
//! - `nt_allocate_virtual_memory`, `nt_protect_virtual_memory`, `nt_free_virtual_memory`,
//!   and `nt_query_virtual_memory` (`MemoryBasicInformation`).

use alloc::collections::BTreeMap;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_CONFLICTING_ADDRESSES, STATUS_INVALID_PARAMETER, STATUS_NO_MEMORY,
};

/// 4 KiB virtual page size.
pub const PAGE_SIZE: u64 = 0x1000;
/// Bit shift for 4 KiB pages (`va >> PAGE_SHIFT == vpn`).
pub const PAGE_SHIFT: u32 = 12;
/// 64 KiB NT virtual allocation granularity.
pub const ALLOC_GRANULARITY: u64 = 0x1_0000;

/// Default lowest allocatable user-mode virtual address (above the 64 KiB NULL guard).
pub const DEFAULT_USER_MIN_VA: u64 = 0x0000_0000_0001_0000;
/// Default highest user-mode virtual address for x64 processes (inclusive).
pub const DEFAULT_USER_MAX_VA: u64 = 0x0000_7FFF_FFFE_FFFF;
/// Default highest user-mode virtual address for 32-bit processes (inclusive).
pub const DEFAULT_USER_MAX_VA_32: u64 = 0x7FFE_FFFF;

// Allocation / free type flags (Win32 / NT).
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

/// Additional NT VM status codes not yet in `nt::status`.
pub const STATUS_NOT_COMMITTED: u32 = 0xC000_002D;
pub const STATUS_INVALID_PAGE_PROTECTION: u32 = 0xC000_0045;
pub const STATUS_FREE_VM_NOT_AT_BASE: u32 = 0xC000_009F;
pub const STATUS_MEMORY_NOT_ALLOCATED: u32 = 0xC000_00A0;

/// Mask of base page protection bits (excluding `PAGE_GUARD` / cache modifiers).
const BASE_PROTECT_MASK: u32 = 0xFF;
/// Allowed modifier bits on top of a valid base protection.
const PROTECT_MODIFIER_MASK: u32 = PAGE_GUARD | PAGE_NOCACHE | PAGE_WRITECOMBINE;

#[inline]
pub const fn align_down(val: u64, align: u64) -> u64 {
	val & !(align - 1)
}

#[inline]
pub const fn align_up(val: u64, align: u64) -> Option<u64> {
	match val.checked_add(align - 1) {
		Some(sum) => Some(sum & !(align - 1)),
		None => None,
	}
}

/// Validates an NT page protection value.
#[inline]
pub const fn is_valid_page_protection(protect: u32) -> bool {
	if (protect & !(BASE_PROTECT_MASK | PROTECT_MODIFIER_MASK)) != 0 {
		return false;
	}
	let base = protect & BASE_PROTECT_MASK;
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

/// Backing type of a Virtual Address Descriptor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadType {
	Private,
	Mapped,
	Image,
}

impl VadType {
	#[inline]
	pub const fn to_mem_type(self) -> u32 {
		match self {
			Self::Private => MEM_PRIVATE,
			Self::Mapped => MEM_MAPPED,
			Self::Image => MEM_IMAGE,
		}
	}
}

/// Commitment state of a VAD range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadState {
	Reserved,
	Committed,
}

impl VadState {
	#[inline]
	pub const fn to_mem_state(self) -> u32 {
		match self {
			Self::Reserved => MEM_RESERVE,
			Self::Committed => MEM_COMMIT,
		}
	}
}

/// NT Virtual Address Descriptor (`MMVAD`), describing a uniform contiguous page range.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmVad {
	/// Starting Virtual Page Number (`start_va >> 12`).
	pub starting_vpn: u64,
	/// Ending Virtual Page Number, inclusive (`(end_va_exclusive >> 12) - 1`).
	pub ending_vpn: u64,
	/// Base address of the original `MEM_RESERVE` / `MEM_COMMIT` allocation.
	pub allocation_base: u64,
	/// Protection specified when the allocation was originally created.
	pub allocation_protect: u32,
	/// Current page protection for this descriptor's pages.
	pub protect: u32,
	/// Current state (`Reserved` or `Committed`).
	pub state: VadState,
	/// Backing type (`Private`, `Mapped`, or `Image`).
	pub vad_type: VadType,
	/// Committed page charge accounted to this descriptor.
	pub charge_pages: u64,
}

impl MmVad {
	/// Constructs a new `MmVad` from inclusive VPN bounds.
	pub fn new(
		starting_vpn: u64,
		ending_vpn: u64,
		allocation_base: u64,
		allocation_protect: u32,
		protect: u32,
		state: VadState,
		vad_type: VadType,
	) -> Self {
		let pages = ending_vpn.saturating_sub(starting_vpn).saturating_add(1);
		let charge_pages = if state == VadState::Committed { pages } else { 0 };
		Self {
			starting_vpn,
			ending_vpn,
			allocation_base,
			allocation_protect,
			protect,
			state,
			vad_type,
			charge_pages,
		}
	}

	/// Starting virtual address (page-aligned).
	#[inline]
	pub const fn start_va(&self) -> u64 {
		self.starting_vpn << PAGE_SHIFT
	}

	/// Exclusive ending virtual address (`(ending_vpn + 1) << 12`).
	#[inline]
	pub const fn end_va_exclusive(&self) -> u64 {
		(self.ending_vpn + 1) << PAGE_SHIFT
	}

	/// Number of 4 KiB pages covered by this VAD.
	#[inline]
	pub const fn page_count(&self) -> u64 {
		self.ending_vpn - self.starting_vpn + 1
	}

	/// Size in bytes covered by this VAD.
	#[inline]
	pub const fn size(&self) -> u64 {
		self.page_count() << PAGE_SHIFT
	}

	/// Returns true if `vpn` lies within `[starting_vpn, ending_vpn]`.
	#[inline]
	pub const fn contains_vpn(&self, vpn: u64) -> bool {
		vpn >= self.starting_vpn && vpn <= self.ending_vpn
	}

	/// Returns true if `va` lies within `[start_va, end_va_exclusive)`.
	#[inline]
	pub const fn contains_va(&self, va: u64) -> bool {
		self.contains_vpn(va >> PAGE_SHIFT)
	}

	/// Returns true if two adjacent VADs can be coalesced back into a single descriptor.
	#[inline]
	fn can_merge_with(&self, next: &Self) -> bool {
		self.ending_vpn.checked_add(1) == Some(next.starting_vpn)
			&& self.allocation_base == next.allocation_base
			&& self.allocation_protect == next.allocation_protect
			&& self.protect == next.protect
			&& self.state == next.state
			&& self.vad_type == next.vad_type
	}
}

/// NT `MEMORY_BASIC_INFORMATION` returned by `nt_query_virtual_memory`.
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

/// Summary counters for a `VadTree`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VadTreeStats {
	pub vad_count: usize,
	pub reserved_pages: u64,
	pub committed_pages: u64,
	pub splits: u64,
	pub merges: u64,
}

/// O(log n) `BTreeMap`-backed NT Virtual Address Descriptor tree.
#[derive(Debug, Clone)]
pub struct VadTree {
	vads: BTreeMap<u64, MmVad>,
	min_va: u64,
	max_va: u64,
	reserved_pages: u64,
	committed_pages: u64,
	splits: u64,
	merges: u64,
}

impl VadTree {
	/// Creates a new VAD tree covering the default 64-bit user address space.
	pub fn new() -> Self {
		Self::with_bounds(DEFAULT_USER_MIN_VA, DEFAULT_USER_MAX_VA)
	}

	/// Creates a new VAD tree covering the default 32-bit user address space.
	pub fn new_32bit() -> Self {
		Self::with_bounds(DEFAULT_USER_MIN_VA, DEFAULT_USER_MAX_VA_32)
	}

	/// Creates a new VAD tree with explicit inclusive `[min_va, max_va]` bounds.
	pub fn with_bounds(min_va: u64, max_va: u64) -> Self {
		let min_aligned = align_up(min_va.max(ALLOC_GRANULARITY), ALLOC_GRANULARITY)
			.unwrap_or(ALLOC_GRANULARITY);
		let max_aligned = (max_va | (PAGE_SIZE - 1)).max(min_aligned + PAGE_SIZE - 1);
		Self {
			vads: BTreeMap::new(),
			min_va: min_aligned,
			max_va: max_aligned,
			reserved_pages: 0,
			committed_pages: 0,
			splits: 0,
			merges: 0,
		}
	}

	/// Exclusive upper address bound of this VAD tree.
	#[inline]
	pub const fn max_va_exclusive(&self) -> u64 {
		self.max_va.saturating_add(1)
	}

	/// Inclusive lower address bound of this VAD tree.
	#[inline]
	pub const fn min_va(&self) -> u64 {
		self.min_va
	}

	/// Returns the number of VAD nodes currently in the tree.
	#[inline]
	pub fn len(&self) -> usize {
		self.vads.len()
	}

	/// Returns true if the VAD tree has no descriptors.
	#[inline]
	pub fn is_empty(&self) -> bool {
		self.vads.is_empty()
	}

	/// Returns current accounting statistics.
	#[inline]
	pub fn stats(&self) -> VadTreeStats {
		VadTreeStats {
			vad_count: self.vads.len(),
			reserved_pages: self.reserved_pages,
			committed_pages: self.committed_pages,
			splits: self.splits,
			merges: self.merges,
		}
	}

	/// Iterates all VAD descriptors in ascending virtual address order.
	pub fn iter(&self) -> impl Iterator<Item = &MmVad> {
		self.vads.values()
	}

	#[inline]
	fn account_add(&mut self, vad: &MmVad) {
		let pages = vad.page_count();
		match vad.state {
			VadState::Committed => self.committed_pages += pages,
			VadState::Reserved => self.reserved_pages += pages,
		}
	}

	#[inline]
	fn account_sub(&mut self, vad: &MmVad) {
		let pages = vad.page_count();
		match vad.state {
			VadState::Committed => self.committed_pages = self.committed_pages.saturating_sub(pages),
			VadState::Reserved => self.reserved_pages = self.reserved_pages.saturating_sub(pages),
		}
	}

	/// O(log n) insertion of a VAD into the tree, rejecting overlaps and out-of-bounds ranges.
	pub fn mi_insert_vad(&mut self, vad: MmVad) -> Result<(), u32> {
		if vad.starting_vpn > vad.ending_vpn {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let start_va = vad.start_va();
		let end_excl = vad.end_va_exclusive();
		if start_va < self.min_va || end_excl > self.max_va_exclusive() || end_excl <= start_va {
			return Err(STATUS_CONFLICTING_ADDRESSES);
		}

		// Check predecessor for overlap.
		if let Some((_, prev)) = self.vads.range(..=vad.starting_vpn).next_back() {
			if prev.ending_vpn >= vad.starting_vpn {
				return Err(STATUS_CONFLICTING_ADDRESSES);
			}
		}
		// Check successor for overlap.
		if let Some((_, next)) = self.vads.range(vad.starting_vpn..).next() {
			if next.starting_vpn <= vad.ending_vpn {
				return Err(STATUS_CONFLICTING_ADDRESSES);
			}
		}

		self.account_add(&vad);
		self.vads.insert(vad.starting_vpn, vad);
		Ok(())
	}

	/// O(log n) lookup of the VAD containing `va`.
	#[inline]
	pub fn mi_find_vad(&self, va: u64) -> Option<&MmVad> {
		let vpn = va >> PAGE_SHIFT;
		let (_, vad) = self.vads.range(..=vpn).next_back()?;
		if vpn <= vad.ending_vpn {
			Some(vad)
		} else {
			None
		}
	}

	/// Finds a free 64 KiB-aligned virtual address range of at least `size` bytes
	/// (rounded up to 4 KiB page granularity).
	///
	/// Searches bottom-up when `top_down == false` and top-down (`MEM_TOP_DOWN`)
	/// when `top_down == true`.
	pub fn mi_find_free_gap(&self, size: u64, top_down: bool) -> Option<u64> {
		if size == 0 {
			return None;
		}
		let needed = align_up(size, PAGE_SIZE)?;
		let limit_excl = self.max_va_exclusive();

		if !top_down {
			let mut cursor = align_up(self.min_va, ALLOC_GRANULARITY)?;
			for vad in self.vads.values() {
				let vad_start = vad.start_va();
				if let Some(end) = cursor.checked_add(needed) {
					if end <= vad_start {
						return Some(cursor);
					}
				} else {
					return None;
				}
				let next_cursor = align_up(vad.end_va_exclusive(), ALLOC_GRANULARITY)?;
				if next_cursor > cursor {
					cursor = next_cursor;
				}
			}
			let end = cursor.checked_add(needed)?;
			if end <= limit_excl {
				Some(cursor)
			} else {
				None
			}
		} else {
			let mut upper_excl = limit_excl;
			for vad in self.vads.values().rev() {
				let gap_start = vad.end_va_exclusive().max(self.min_va);
				if upper_excl >= needed {
					let candidate = align_down(upper_excl - needed, ALLOC_GRANULARITY);
					if candidate >= gap_start && candidate >= self.min_va {
						return Some(candidate);
					}
				}
				let vad_start = vad.start_va();
				if vad_start < upper_excl {
					upper_excl = vad_start;
				}
			}
			if upper_excl >= needed {
				let candidate = align_down(upper_excl - needed, ALLOC_GRANULARITY);
				if candidate >= self.min_va {
					return Some(candidate);
				}
			}
			None
		}
	}

	/// O(log n) deletion of the VAD starting at `starting_vpn`.
	pub fn mi_delete_vad(&mut self, starting_vpn: u64) -> Option<MmVad> {
		let vad = self.vads.remove(&starting_vpn)?;
		self.account_sub(&vad);
		Some(vad)
	}

	/// Splits the VAD containing `split_va` at that exact 4 KiB page boundary.
	///
	/// Returns `Ok(true)` if a VAD was split into two descriptors, `Ok(false)` if
	/// `split_va` is already on a boundary or in a free gap, or `Err(STATUS_INVALID_PARAMETER)`
	/// if `split_va` is not page-aligned.
	pub fn mi_split_vad(&mut self, split_va: u64) -> Result<bool, u32> {
		if (split_va & (PAGE_SIZE - 1)) != 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let split_vpn = split_va >> PAGE_SHIFT;
		let key = match self.vads.range(..=split_vpn).next_back() {
			Some((&k, vad)) if split_vpn > vad.starting_vpn && split_vpn <= vad.ending_vpn => k,
			_ => return Ok(false),
		};

		let orig = self.vads.remove(&key).unwrap();
		let left_pages = split_vpn - orig.starting_vpn;
		let right_pages = orig.ending_vpn - split_vpn + 1;

		let left = MmVad {
			starting_vpn: orig.starting_vpn,
			ending_vpn: split_vpn - 1,
			allocation_base: orig.allocation_base,
			allocation_protect: orig.allocation_protect,
			protect: orig.protect,
			state: orig.state,
			vad_type: orig.vad_type,
			charge_pages: if orig.state == VadState::Committed { left_pages } else { 0 },
		};
		let right = MmVad {
			starting_vpn: split_vpn,
			ending_vpn: orig.ending_vpn,
			allocation_base: orig.allocation_base,
			allocation_protect: orig.allocation_protect,
			protect: orig.protect,
			state: orig.state,
			vad_type: orig.vad_type,
			charge_pages: if orig.state == VadState::Committed { right_pages } else { 0 },
		};

		// Total page counts are unchanged by a split.
		self.vads.insert(left.starting_vpn, left);
		self.vads.insert(right.starting_vpn, right);
		self.splits += 1;
		Ok(true)
	}

	/// Splits any VADs straddling `start_va` or `end_va_exclusive` so `[start_va, end_va_exclusive)`
	/// is composed of whole VAD nodes.
	fn mi_split_range(&mut self, start_va: u64, end_va_exclusive: u64) -> Result<(), u32> {
		self.mi_split_vad(start_va)?;
		self.mi_split_vad(end_va_exclusive)?;
		Ok(())
	}

	/// Coalesces adjacent VADs around `[start_vpn, end_vpn]` when their attributes match.
	fn mi_coalesce_around(&mut self, start_vpn: u64, end_vpn: u64) {
		// Find the predecessor just before start_vpn, if any.
		let scan_start = self
			.vads
			.range(..start_vpn)
			.next_back()
			.map(|(&k, _)| k)
			.unwrap_or(start_vpn);

		let keys: Vec<u64> = self
			.vads
			.range(scan_start..=end_vpn.saturating_add(1))
			.map(|(&k, _)| k)
			.collect();

		let mut i = 0;
		while i + 1 < keys.len() {
			let k1 = keys[i];
			let k2 = keys[i + 1];
			let can_merge = match (self.vads.get(&k1), self.vads.get(&k2)) {
				(Some(a), Some(b)) => a.can_merge_with(b),
				_ => false,
			};
			if can_merge {
				let b = self.vads.remove(&k2).unwrap();
				if let Some(a) = self.vads.get_mut(&k1) {
					a.ending_vpn = b.ending_vpn;
					a.charge_pages += b.charge_pages;
				}
				self.merges += 1;
				// Re-check k1 against the next key by leaving i at k1's chain.
				let mut j = i + 2;
				while j < keys.len() {
					let kn = keys[j];
					let next_merge = match (self.vads.get(&k1), self.vads.get(&kn)) {
						(Some(a), Some(b)) => a.can_merge_with(b),
						_ => false,
					};
					if next_merge {
						let b = self.vads.remove(&kn).unwrap();
						if let Some(a) = self.vads.get_mut(&k1) {
							a.ending_vpn = b.ending_vpn;
							a.charge_pages += b.charge_pages;
						}
						self.merges += 1;
						j += 1;
					} else {
						break;
					}
				}
				i = j;
			} else {
				i += 1;
			}
		}
	}

	/// Verifies that every page in `[start_vpn, end_vpn]` is covered by existing VADs.
	/// If `require_committed` is true, also requires every covering VAD to be `VadState::Committed`.
	fn verify_range_covered(
		&self,
		start_vpn: u64,
		end_vpn: u64,
		require_committed: bool,
	) -> Result<u32, u32> {
		let mut cursor = start_vpn;
		let mut first_protect = None;

		while cursor <= end_vpn {
			let vad = match self.vads.range(..=cursor).next_back() {
				Some((_, v)) if cursor <= v.ending_vpn => v,
				_ => return Err(STATUS_MEMORY_NOT_ALLOCATED),
			};
			if require_committed && vad.state != VadState::Committed {
				return Err(STATUS_NOT_COMMITTED);
			}
			if first_protect.is_none() {
				first_protect = Some(vad.protect);
			}
			if vad.ending_vpn >= end_vpn {
				break;
			}
			cursor = vad.ending_vpn + 1;
		}

		first_protect.ok_or(STATUS_MEMORY_NOT_ALLOCATED)
	}

	/// Implements `NtAllocateVirtualMemory`.
	///
	/// Supports `MEM_RESERVE`, `MEM_COMMIT`, `MEM_RESERVE | MEM_COMMIT`, `MEM_TOP_DOWN`,
	/// and `MEM_RESET`. Returns `(base_address, aligned_region_size)`.
	pub fn nt_allocate_virtual_memory(
		&mut self,
		base_address: Option<u64>,
		region_size: u64,
		allocation_type: u32,
		protect: u32,
	) -> Result<(u64, u64), u32> {
		if region_size == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if !is_valid_page_protection(protect) {
			return Err(STATUS_INVALID_PAGE_PROTECTION);
		}
		let allowed_types = MEM_COMMIT | MEM_RESERVE | MEM_TOP_DOWN | MEM_RESET;
		if (allocation_type & !allowed_types) != 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let is_reserve = (allocation_type & MEM_RESERVE) != 0;
		let is_commit = (allocation_type & MEM_COMMIT) != 0;
		let is_reset = (allocation_type & MEM_RESET) != 0;
		let top_down = (allocation_type & MEM_TOP_DOWN) != 0;

		if !is_reserve && !is_commit && !is_reset {
			return Err(STATUS_INVALID_PARAMETER);
		}

		// MEM_RESET validates that the range is committed and succeeds as a no-op hint.
		if is_reset && !is_reserve && !is_commit {
			let base = base_address.ok_or(STATUS_INVALID_PARAMETER)?;
			let start = align_down(base, PAGE_SIZE);
			let end = align_up(base.checked_add(region_size).ok_or(STATUS_INVALID_PARAMETER)?, PAGE_SIZE)
				.ok_or(STATUS_INVALID_PARAMETER)?;
			self.verify_range_covered(start >> PAGE_SHIFT, (end >> PAGE_SHIFT) - 1, true)?;
			return Ok((start, end - start));
		}

		let requested_base = base_address.unwrap_or(0);

		// Reserve (optionally with commit) OR commit with NULL base (implicit reserve+commit).
		if is_reserve || requested_base == 0 {
			let (start, size) = if requested_base == 0 {
				let aligned_size = align_up(region_size, PAGE_SIZE).ok_or(STATUS_NO_MEMORY)?;
				let gap = self
					.mi_find_free_gap(aligned_size, top_down)
					.ok_or(STATUS_NO_MEMORY)?;
				(gap, aligned_size)
			} else {
				let start = align_down(requested_base, ALLOC_GRANULARITY);
				let raw_end = requested_base
					.checked_add(region_size)
					.ok_or(STATUS_INVALID_PARAMETER)?;
				let end = align_up(raw_end, PAGE_SIZE).ok_or(STATUS_INVALID_PARAMETER)?;
				(start, end - start)
			};

			let start_vpn = start >> PAGE_SHIFT;
			let end_vpn = ((start + size) >> PAGE_SHIFT) - 1;
			let state = if is_commit {
				VadState::Committed
			} else {
				VadState::Reserved
			};
			let vad = MmVad::new(
				start_vpn,
				end_vpn,
				start,
				protect,
				if is_commit { protect } else { PAGE_NOACCESS },
				state,
				VadType::Private,
			);
			self.mi_insert_vad(vad)?;
			return Ok((start, size));
		}

		// Commit-only on an existing reserved/committed region.
		let start = align_down(requested_base, PAGE_SIZE);
		let raw_end = requested_base
			.checked_add(region_size)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		let end = align_up(raw_end, PAGE_SIZE).ok_or(STATUS_INVALID_PARAMETER)?;
		let start_vpn = start >> PAGE_SHIFT;
		let end_vpn = (end >> PAGE_SHIFT) - 1;

		self.verify_range_covered(start_vpn, end_vpn, false)?;
		self.mi_split_range(start, end)?;

		let keys: Vec<u64> = self
			.vads
			.range(start_vpn..=end_vpn)
			.map(|(&k, _)| k)
			.collect();
		for k in keys {
			if let Some(vad) = self.vads.get_mut(&k) {
				let pages = vad.page_count();
				if vad.state == VadState::Reserved {
					self.reserved_pages = self.reserved_pages.saturating_sub(pages);
					self.committed_pages += pages;
					vad.state = VadState::Committed;
					vad.charge_pages = pages;
				}
				vad.protect = protect;
			}
		}
		self.mi_coalesce_around(start_vpn, end_vpn);
		Ok((start, end - start))
	}

	/// Implements `NtProtectVirtualMemory`.
	///
	/// Splits VADs at exact 4 KiB page boundaries if needed, updates page protection,
	/// coalesces matching neighbors, and returns `(aligned_base, aligned_size, old_protect)`.
	pub fn nt_protect_virtual_memory(
		&mut self,
		base_address: u64,
		region_size: u64,
		new_protect: u32,
	) -> Result<(u64, u64, u32), u32> {
		if region_size == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if !is_valid_page_protection(new_protect) {
			return Err(STATUS_INVALID_PAGE_PROTECTION);
		}
		let start = align_down(base_address, PAGE_SIZE);
		let raw_end = base_address
			.checked_add(region_size)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		let end = align_up(raw_end, PAGE_SIZE).ok_or(STATUS_INVALID_PARAMETER)?;
		let start_vpn = start >> PAGE_SHIFT;
		let end_vpn = (end >> PAGE_SHIFT) - 1;

		let old_protect = self.verify_range_covered(start_vpn, end_vpn, true)?;
		self.mi_split_range(start, end)?;

		let keys: Vec<u64> = self
			.vads
			.range(start_vpn..=end_vpn)
			.map(|(&k, _)| k)
			.collect();
		for k in keys {
			if let Some(vad) = self.vads.get_mut(&k) {
				vad.protect = new_protect;
			}
		}
		self.mi_coalesce_around(start_vpn, end_vpn);
		Ok((start, end - start, old_protect))
	}

	/// Implements `NtFreeVirtualMemory` for `MEM_DECOMMIT` and `MEM_RELEASE`.
	///
	/// Returns `(freed_base, freed_size)`.
	pub fn nt_free_virtual_memory(
		&mut self,
		base_address: u64,
		region_size: u64,
		free_type: u32,
	) -> Result<(u64, u64), u32> {
		if free_type != MEM_RELEASE && free_type != MEM_DECOMMIT {
			return Err(STATUS_INVALID_PARAMETER);
		}

		if free_type == MEM_RELEASE {
			let start = align_down(base_address, PAGE_SIZE);
			let first = self
				.mi_find_vad(start)
				.ok_or(STATUS_MEMORY_NOT_ALLOCATED)?;
			let alloc_base = first.allocation_base;
			if start != alloc_base {
				return Err(STATUS_FREE_VM_NOT_AT_BASE);
			}

			// Collect all split fragments belonging to this allocation.
			let alloc_vpn = alloc_base >> PAGE_SHIFT;
			let mut keys = Vec::new();
			let mut total_bytes = 0u64;
			for (&k, vad) in self.vads.range(alloc_vpn..) {
				if vad.allocation_base != alloc_base {
					break;
				}
				keys.push(k);
				total_bytes += vad.size();
			}

			if region_size != 0 {
				let aligned_req = align_up(region_size, PAGE_SIZE).ok_or(STATUS_INVALID_PARAMETER)?;
				if aligned_req != total_bytes {
					return Err(STATUS_INVALID_PARAMETER);
				}
			}

			for k in keys {
				self.mi_delete_vad(k);
			}
			return Ok((alloc_base, total_bytes));
		}

		// MEM_DECOMMIT
		let (start, end) = if region_size == 0 {
			let start = align_down(base_address, PAGE_SIZE);
			let first = self
				.mi_find_vad(start)
				.ok_or(STATUS_MEMORY_NOT_ALLOCATED)?;
			let alloc_base = first.allocation_base;
			if start != alloc_base {
				return Err(STATUS_FREE_VM_NOT_AT_BASE);
			}
			let alloc_vpn = alloc_base >> PAGE_SHIFT;
			let mut end_va = start;
			for (_, vad) in self.vads.range(alloc_vpn..) {
				if vad.allocation_base != alloc_base {
					break;
				}
				end_va = vad.end_va_exclusive();
			}
			(start, end_va)
		} else {
			let start = align_down(base_address, PAGE_SIZE);
			let raw_end = base_address
				.checked_add(region_size)
				.ok_or(STATUS_INVALID_PARAMETER)?;
			let end = align_up(raw_end, PAGE_SIZE).ok_or(STATUS_INVALID_PARAMETER)?;
			(start, end)
		};

		let start_vpn = start >> PAGE_SHIFT;
		let end_vpn = (end >> PAGE_SHIFT) - 1;
		self.verify_range_covered(start_vpn, end_vpn, false)?;
		self.mi_split_range(start, end)?;

		let keys: Vec<u64> = self
			.vads
			.range(start_vpn..=end_vpn)
			.map(|(&k, _)| k)
			.collect();
		for k in keys {
			if let Some(vad) = self.vads.get_mut(&k) {
				let pages = vad.page_count();
				if vad.state == VadState::Committed {
					self.committed_pages = self.committed_pages.saturating_sub(pages);
					self.reserved_pages += pages;
					vad.state = VadState::Reserved;
					vad.charge_pages = 0;
				}
				vad.protect = PAGE_NOACCESS;
			}
		}
		self.mi_coalesce_around(start_vpn, end_vpn);
		Ok((start, end - start))
	}

	/// Implements `NtQueryVirtualMemory(MemoryBasicInformation)`.
	pub fn nt_query_virtual_memory(&self, base_address: u64) -> Result<MemoryBasicInformation, u32> {
		if base_address > self.max_va {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let query_va = align_down(base_address, PAGE_SIZE);
		let query_vpn = query_va >> PAGE_SHIFT;

		if let Some(vad) = self.mi_find_vad(query_va) {
			let mut region_end_vpn = vad.ending_vpn;
			// Merge forward across contiguous descriptors sharing identical query attributes.
			for (_, next) in self.vads.range((vad.ending_vpn + 1)..) {
				if next.starting_vpn == region_end_vpn + 1
					&& next.allocation_base == vad.allocation_base
					&& next.state == vad.state
					&& next.protect == vad.protect
					&& next.vad_type == vad.vad_type
				{
					region_end_vpn = next.ending_vpn;
				} else {
					break;
				}
			}
			let region_end_va = (region_end_vpn + 1) << PAGE_SHIFT;
			return Ok(MemoryBasicInformation {
				base_address: query_va,
				allocation_base: vad.allocation_base,
				allocation_protect: vad.allocation_protect,
				region_size: region_end_va - query_va,
				state: vad.state.to_mem_state(),
				protect: if vad.state == VadState::Committed {
					vad.protect
				} else {
					0
				},
				mem_type: vad.vad_type.to_mem_type(),
			});
		}

		// Free region: runs from query_va to the start of the next VAD or max_va_exclusive.
		let next_start = self
			.vads
			.range(query_vpn..)
			.next()
			.map(|(_, v)| v.start_va())
			.unwrap_or_else(|| self.max_va_exclusive());
		Ok(MemoryBasicInformation {
			base_address: query_va,
			allocation_base: 0,
			allocation_protect: 0,
			region_size: next_start.saturating_sub(query_va),
			state: MEM_FREE,
			protect: PAGE_NOACCESS,
			mem_type: 0,
		})
	}
}

impl Default for VadTree {
	fn default() -> Self {
		Self::new()
	}
}
