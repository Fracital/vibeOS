//! Fast-path NT kernel accelerators:
//! 1. O(1) 3-level NT handle table (`ObCreateHandle`, `ObReferenceObjectByHandle`,
//!    `ObCloseHandle`, `ObDuplicateObject`, access-mask checks, inheritance,
//!    and kernel handle bit `0x8000_0000`).
//! 2. Zero-copy `MDL` (`IoAllocateMdl`, `MmProbeAndLockPages`,
//!    `MmGetSystemAddressForMdlSafe`, `MmUnlockPages`, `IoFreeMdl`) PFN accelerator.
//! 3. TSC-direct high-resolution kernel clock (`KeQueryPerformanceCounter`,
//!    `KeQuerySystemTimePrecise`, `KeQueryInterruptTimePrecise`, and
//!    `KUSER_SHARED_DATA` seqlock publisher with zero VM-exit overhead).
//! 4. O(1) `CmRegistryCache` (FNV-1a case-insensitive path hash cache with
//!    single-value and subtree dirty invalidation).

use alloc::boxed::Box;
use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_ACCESS_DENIED, STATUS_ACCESS_VIOLATION, STATUS_HANDLE_NOT_CLOSABLE,
	STATUS_INSUFFICIENT_RESOURCES, STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER,
	STATUS_OBJECT_TYPE_MISMATCH,
};

// ============================================================================
// 1. O(1) 3-Level NT Handle Table
// ============================================================================

/// High bit set on kernel-mode handles (`OBJ_KERNEL_HANDLE`).
pub const KERNEL_HANDLE_MASK: u32 = 0x8000_0000;

/// Handle attributes (matching WDK `OBJ_*` flags).
pub const OBJ_PROTECT_CLOSE: u32 = 0x0000_0001;
pub const OBJ_INHERIT: u32 = 0x0000_0002;
pub const OBJ_KERNEL_HANDLE: u32 = 0x0000_0200;

/// `ObDuplicateObject` / `NtDuplicateObject` option flags.
pub const DUPLICATE_CLOSE_SOURCE: u32 = 0x0000_0001;
pub const DUPLICATE_SAME_ACCESS: u32 = 0x0000_0002;
pub const DUPLICATE_SAME_ATTRIBUTES: u32 = 0x0000_0004;

/// 6 bits per level -> 64 * 64 * 64 = 262,144 handles per 3-level table.
const LEVEL_FANOUT: usize = 64;
const LEVEL_MASK: usize = LEVEL_FANOUT - 1;
const MAX_TABLE_HANDLES: u32 = (LEVEL_FANOUT * LEVEL_FANOUT * LEVEL_FANOUT) as u32;

/// Entry stored at level-2 leaf of the 3-level handle table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HandleEntry {
	pub object_id: u64,
	pub object_type: u32,
	pub granted_access: u32,
	pub attributes: u32,
	pub ref_count: u32,
}

/// Snapshot returned by `ObReferenceObjectByHandle`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HandleRef {
	pub handle: u32,
	pub object_id: u64,
	pub object_type: u32,
	pub granted_access: u32,
	pub attributes: u32,
	pub ref_count: u32,
}

#[derive(Debug, Clone)]
struct LeafTable {
	entries: [Option<HandleEntry>; LEVEL_FANOUT],
}

impl LeafTable {
	fn new() -> Self {
		Self {
			entries: [None; LEVEL_FANOUT],
		}
	}
}

#[derive(Debug, Clone)]
struct MidTable {
	leaves: [Option<Box<LeafTable>>; LEVEL_FANOUT],
}

impl MidTable {
	fn new() -> Self {
		Self {
			leaves: core::array::from_fn(|_| None),
		}
	}
}

#[derive(Debug, Clone)]
struct ThreeLevelTable {
	roots: [Option<Box<MidTable>>; LEVEL_FANOUT],
	free_indices: Vec<u32>,
	next_index: u32,
	live_count: usize,
}

impl ThreeLevelTable {
	fn new() -> Self {
		Self {
			roots: core::array::from_fn(|_| None),
			free_indices: Vec::new(),
			// Reserve index 0 so handle 0 is always invalid (NULL).
			next_index: 1,
			live_count: 0,
		}
	}

	#[inline]
	const fn split_index(idx: u32) -> (usize, usize, usize) {
		let l0 = ((idx >> 12) as usize) & LEVEL_MASK;
		let l1 = ((idx >> 6) as usize) & LEVEL_MASK;
		let l2 = (idx as usize) & LEVEL_MASK;
		(l0, l1, l2)
	}

	fn alloc_slot(&mut self, entry: HandleEntry) -> Result<u32, u32> {
		let idx = if let Some(reused) = self.free_indices.pop() {
			reused
		} else {
			if self.next_index >= MAX_TABLE_HANDLES {
				return Err(STATUS_INSUFFICIENT_RESOURCES);
			}
			let fresh = self.next_index;
			self.next_index += 1;
			fresh
		};

		let (l0, l1, l2) = Self::split_index(idx);
		let mid = self.roots[l0].get_or_insert_with(|| Box::new(MidTable::new()));
		let leaf = mid.leaves[l1].get_or_insert_with(|| Box::new(LeafTable::new()));
		leaf.entries[l2] = Some(entry);
		self.live_count += 1;
		Ok(idx)
	}

	#[inline]
	fn get(&self, idx: u32) -> Option<&HandleEntry> {
		if idx == 0 || idx >= MAX_TABLE_HANDLES {
			return None;
		}
		let (l0, l1, l2) = Self::split_index(idx);
		let mid = self.roots[l0].as_deref()?;
		let leaf = mid.leaves[l1].as_deref()?;
		leaf.entries[l2].as_ref()
	}

	#[inline]
	fn get_mut(&mut self, idx: u32) -> Option<&mut HandleEntry> {
		if idx == 0 || idx >= MAX_TABLE_HANDLES {
			return None;
		}
		let (l0, l1, l2) = Self::split_index(idx);
		let mid = self.roots[l0].as_deref_mut()?;
		let leaf = mid.leaves[l1].as_deref_mut()?;
		leaf.entries[l2].as_mut()
	}

	fn remove(&mut self, idx: u32) -> Option<HandleEntry> {
		if idx == 0 || idx >= MAX_TABLE_HANDLES {
			return None;
		}
		let (l0, l1, l2) = Self::split_index(idx);
		let mid = self.roots[l0].as_deref_mut()?;
		let leaf = mid.leaves[l1].as_deref_mut()?;
		let removed = leaf.entries[l2].take()?;
		self.live_count = self.live_count.saturating_sub(1);
		self.free_indices.push(idx);
		Some(removed)
	}

	fn insert_at(&mut self, idx: u32, entry: HandleEntry) -> Result<(), u32> {
		if idx == 0 || idx >= MAX_TABLE_HANDLES {
			return Err(STATUS_INVALID_HANDLE);
		}
		let (l0, l1, l2) = Self::split_index(idx);
		let mid = self.roots[l0].get_or_insert_with(|| Box::new(MidTable::new()));
		let leaf = mid.leaves[l1].get_or_insert_with(|| Box::new(LeafTable::new()));
		if leaf.entries[l2].is_none() {
			self.live_count += 1;
		}
		leaf.entries[l2] = Some(entry);
		if idx >= self.next_index {
			self.next_index = idx + 1;
		}
		Ok(())
	}

	fn iter_live(&self) -> Vec<(u32, HandleEntry)> {
		let mut out = Vec::new();
		for (l0, mid_opt) in self.roots.iter().enumerate() {
			let Some(mid) = mid_opt.as_deref() else {
				continue;
			};
			for (l1, leaf_opt) in mid.leaves.iter().enumerate() {
				let Some(leaf) = leaf_opt.as_deref() else {
					continue;
				};
				for (l2, entry_opt) in leaf.entries.iter().enumerate() {
					if let Some(entry) = entry_opt {
						let idx = ((l0 as u32) << 12) | ((l1 as u32) << 6) | (l2 as u32);
						out.push((idx, *entry));
					}
				}
			}
		}
		out
	}
}

/// O(1) 3-level NT handle table supporting separate user and kernel handle spaces.
#[derive(Debug, Clone)]
pub struct FastHandleTable {
	user_table: ThreeLevelTable,
	kernel_table: ThreeLevelTable,
}

impl Default for FastHandleTable {
	fn default() -> Self {
		Self::new()
	}
}

impl FastHandleTable {
	pub fn new() -> Self {
		Self {
			user_table: ThreeLevelTable::new(),
			kernel_table: ThreeLevelTable::new(),
		}
	}

	/// Returns true when `handle` has the kernel-handle bit (`0x8000_0000`) set.
	#[inline]
	pub const fn is_kernel_handle(handle: u32) -> bool {
		(handle & KERNEL_HANDLE_MASK) != 0
	}

	/// Decodes a raw NT handle into `(is_kernel, table_index)`.
	/// Valid NT handles are non-zero and 4-byte aligned (low 2 bits zero).
	#[inline]
	fn decode_handle(handle: u32) -> Option<(bool, u32)> {
		let is_kernel = Self::is_kernel_handle(handle);
		let raw = handle & !KERNEL_HANDLE_MASK;
		if raw == 0 || (raw & 0x3) != 0 {
			return None;
		}
		Some((is_kernel, raw >> 2))
	}

	#[inline]
	const fn encode_handle(is_kernel: bool, idx: u32) -> u32 {
		let base = idx << 2;
		if is_kernel {
			base | KERNEL_HANDLE_MASK
		} else {
			base
		}
	}

	/// Number of live user handles.
	#[inline]
	pub fn user_handle_count(&self) -> usize {
		self.user_table.live_count
	}

	/// Number of live kernel handles.
	#[inline]
	pub fn kernel_handle_count(&self) -> usize {
		self.kernel_table.live_count
	}

	/// `ObCreateHandle`: inserts an object handle in O(1).
	/// If `attributes` contains `OBJ_KERNEL_HANDLE`, allocates in the kernel
	/// handle table and sets `0x8000_0000` on the returned handle.
	pub fn ob_create_handle(
		&mut self,
		object_id: u64,
		object_type: u32,
		granted_access: u32,
		attributes: u32,
	) -> Result<u32, u32> {
		let is_kernel = (attributes & OBJ_KERNEL_HANDLE) != 0;
		let entry = HandleEntry {
			object_id,
			object_type,
			granted_access,
			attributes,
			ref_count: 1,
		};
		let idx = if is_kernel {
			self.kernel_table.alloc_slot(entry)?
		} else {
			self.user_table.alloc_slot(entry)?
		};
		Ok(Self::encode_handle(is_kernel, idx))
	}

	/// `ObReferenceObjectByHandle`: resolves a handle in O(1), enforcing
	/// kernel-handle isolation, optional object type check, and access mask.
	pub fn ob_reference_object_by_handle(
		&mut self,
		handle: u32,
		desired_access: u32,
		expected_type: Option<u32>,
		access_mode_kernel: bool,
	) -> Result<HandleRef, u32> {
		let (is_kernel, idx) = Self::decode_handle(handle).ok_or(STATUS_INVALID_HANDLE)?;
		if is_kernel && !access_mode_kernel {
			return Err(STATUS_INVALID_HANDLE);
		}
		let table = if is_kernel {
			&mut self.kernel_table
		} else {
			&mut self.user_table
		};
		let entry = table.get_mut(idx).ok_or(STATUS_INVALID_HANDLE)?;
		if let Some(expected) = expected_type {
			if entry.object_type != expected {
				return Err(STATUS_OBJECT_TYPE_MISMATCH);
			}
		}
		if (entry.granted_access & desired_access) != desired_access {
			return Err(STATUS_ACCESS_DENIED);
		}
		entry.ref_count = entry.ref_count.saturating_add(1);
		Ok(HandleRef {
			handle,
			object_id: entry.object_id,
			object_type: entry.object_type,
			granted_access: entry.granted_access,
			attributes: entry.attributes,
			ref_count: entry.ref_count,
		})
	}

	/// Decrements a handle's reference count after an `ObReferenceObjectByHandle`.
	pub fn ob_dereference_object_by_handle(
		&mut self,
		handle: u32,
		access_mode_kernel: bool,
	) -> Result<u32, u32> {
		let (is_kernel, idx) = Self::decode_handle(handle).ok_or(STATUS_INVALID_HANDLE)?;
		if is_kernel && !access_mode_kernel {
			return Err(STATUS_INVALID_HANDLE);
		}
		let table = if is_kernel {
			&mut self.kernel_table
		} else {
			&mut self.user_table
		};
		let entry = table.get_mut(idx).ok_or(STATUS_INVALID_HANDLE)?;
		entry.ref_count = entry.ref_count.saturating_sub(1).max(1);
		Ok(entry.ref_count)
	}

	/// `ObCloseHandle`: closes a handle in O(1), honoring `OBJ_PROTECT_CLOSE`
	/// and kernel-handle isolation. Returns the closed object's ID.
	pub fn ob_close_handle(&mut self, handle: u32, access_mode_kernel: bool) -> Result<u64, u32> {
		let (is_kernel, idx) = Self::decode_handle(handle).ok_or(STATUS_INVALID_HANDLE)?;
		if is_kernel && !access_mode_kernel {
			return Err(STATUS_INVALID_HANDLE);
		}
		let table = if is_kernel {
			&mut self.kernel_table
		} else {
			&mut self.user_table
		};
		let existing = table.get(idx).ok_or(STATUS_INVALID_HANDLE)?;
		if (existing.attributes & OBJ_PROTECT_CLOSE) != 0 {
			return Err(STATUS_HANDLE_NOT_CLOSABLE);
		}
		let removed = table.remove(idx).ok_or(STATUS_INVALID_HANDLE)?;
		Ok(removed.object_id)
	}

	/// `ObDuplicateObject`: duplicates a handle with access-mask validation,
	/// optional `DUPLICATE_SAME_ACCESS`, `DUPLICATE_SAME_ATTRIBUTES`, and
	/// `DUPLICATE_CLOSE_SOURCE`.
	pub fn ob_duplicate_object(
		&mut self,
		source_handle: u32,
		desired_access: u32,
		handle_attributes: u32,
		options: u32,
		access_mode_kernel: bool,
	) -> Result<u32, u32> {
		let (src_is_kernel, src_idx) =
			Self::decode_handle(source_handle).ok_or(STATUS_INVALID_HANDLE)?;
		if src_is_kernel && !access_mode_kernel {
			return Err(STATUS_INVALID_HANDLE);
		}
		let src_entry = {
			let table = if src_is_kernel {
				&self.kernel_table
			} else {
				&self.user_table
			};
			*table.get(src_idx).ok_or(STATUS_INVALID_HANDLE)?
		};

		let new_access = if (options & DUPLICATE_SAME_ACCESS) != 0 {
			src_entry.granted_access
		} else {
			if !access_mode_kernel && (src_entry.granted_access & desired_access) != desired_access {
				return Err(STATUS_ACCESS_DENIED);
			}
			desired_access
		};

		let mut new_attrs = if (options & DUPLICATE_SAME_ATTRIBUTES) != 0 {
			src_entry.attributes
		} else {
			handle_attributes
		};
		if !access_mode_kernel {
			new_attrs &= !OBJ_KERNEL_HANDLE;
		}

		let new_handle =
			self.ob_create_handle(src_entry.object_id, src_entry.object_type, new_access, new_attrs)?;

		if (options & DUPLICATE_CLOSE_SOURCE) != 0 {
			let _ = self.ob_close_handle(source_handle, access_mode_kernel);
		}

		Ok(new_handle)
	}

	/// Collects all user handles marked with `OBJ_INHERIT` for child process creation.
	pub fn collect_inheritable_handles(&self) -> Vec<(u32, HandleEntry)> {
		self.user_table
			.iter_live()
			.into_iter()
			.filter(|(_, entry)| (entry.attributes & OBJ_INHERIT) != 0)
			.map(|(idx, entry)| (Self::encode_handle(false, idx), entry))
			.collect()
	}

	/// Builds a child process's `FastHandleTable` preserving exact handle values
	/// for all inheritable user handles (`OBJ_INHERIT`).
	pub fn fork_inheritable_table(&self) -> Result<Self, u32> {
		let mut child = Self::new();
		for (idx, mut entry) in self.user_table.iter_live() {
			if (entry.attributes & OBJ_INHERIT) != 0 {
				entry.ref_count = 1;
				child.user_table.insert_at(idx, entry)?;
			}
		}
		Ok(child)
	}
}

// ============================================================================
// 2. Zero-Copy MDL Page-Frame List Accelerator
// ============================================================================

/// Standard 4 KiB x86/x64 page size.
pub const MDL_PAGE_SIZE: usize = 4096;
pub const MDL_PAGE_SHIFT: usize = 12;

/// WDK `MDL_*` flag bits.
pub const MDL_MAPPED_TO_SYSTEM_VA: u16 = 0x0001;
pub const MDL_PAGES_LOCKED: u16 = 0x0002;
pub const MDL_SOURCE_IS_NONPAGED_POOL: u16 = 0x0004;
pub const MDL_ALLOCATED_FIXED_SIZE: u16 = 0x0008;
pub const MDL_PARTIAL: u16 = 0x0010;
pub const MDL_IO_PAGE_READ: u16 = 0x0040;
pub const MDL_WRITE_OPERATION: u16 = 0x0080;

/// Direct physical map window used for zero-copy single-page or contiguous MDLs.
const DIRECT_PHYS_MAP_BASE: u64 = 0xFFFF_C000_0000_0000;
/// System PTE window base used for scattered multi-page MDLs.
const SYSTEM_PTE_WINDOW_BASE: u64 = 0xFFFF_D000_0000_0000;

/// NT `LOCK_OPERATION` for `MmProbeAndLockPages`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockOperation {
	IoReadAccess,
	IoWriteAccess,
	IoModifyAccess,
}

/// Memory Descriptor List (`MDL`) tracking a virtual buffer and its locked PFN array.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mdl {
	pub id: u32,
	pub start_va: u64,
	pub byte_offset: u32,
	pub byte_count: u32,
	pub mdl_flags: u16,
	pub system_va: Option<u64>,
	pub pfn_array: Vec<u64>,
	pub lock_operation: Option<LockOperation>,
}

impl Mdl {
	/// Number of 4 KiB pages spanned by this MDL (`ADDRESS_AND_SIZE_TO_SPAN_PAGES`).
	#[inline]
	pub const fn page_count(&self) -> usize {
		if self.byte_count == 0 {
			return 0;
		}
		((self.byte_offset as usize) + (self.byte_count as usize) + (MDL_PAGE_SIZE - 1))
			>> MDL_PAGE_SHIFT
	}

	/// Returns true if the locked PFN array is physically contiguous.
	pub fn is_physically_contiguous(&self) -> bool {
		if self.pfn_array.len() <= 1 {
			return !self.pfn_array.is_empty();
		}
		self.pfn_array.windows(2).all(|w| w[1] == w[0] + 1)
	}
}

/// Zero-copy MDL manager with per-PFN pin reference counting.
#[derive(Debug, Clone, Default)]
pub struct MdlAccelerator {
	slots: Vec<Option<Mdl>>,
	free_ids: Vec<u32>,
	pfn_pins: BTreeMap<u64, u32>,
	total_allocated: u64,
	total_locked_pages: u64,
}

impl MdlAccelerator {
	pub fn new() -> Self {
		Self::default()
	}

	/// `IoAllocateMdl`: allocates an `MDL` describing `[virtual_address, virtual_address + length)`.
	pub fn io_allocate_mdl(&mut self, virtual_address: u64, length: u32) -> Result<u32, u32> {
		if length == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let byte_offset = (virtual_address & ((MDL_PAGE_SIZE as u64) - 1)) as u32;
		let start_va = virtual_address & !((MDL_PAGE_SIZE as u64) - 1);
		let page_count =
			((byte_offset as usize) + (length as usize) + (MDL_PAGE_SIZE - 1)) >> MDL_PAGE_SHIFT;

		let id = if let Some(reused) = self.free_ids.pop() {
			reused
		} else {
			let fresh = (self.slots.len() + 1) as u32;
			self.slots.push(None);
			fresh
		};

		let mdl = Mdl {
			id,
			start_va,
			byte_offset,
			byte_count: length,
			mdl_flags: MDL_ALLOCATED_FIXED_SIZE,
			system_va: None,
			pfn_array: Vec::with_capacity(page_count),
			lock_operation: None,
		};
		self.slots[(id - 1) as usize] = Some(mdl);
		self.total_allocated += 1;
		Ok(id)
	}

	/// `MmProbeAndLockPages`: translates each spanned VA page via `translate_va_to_pfn`,
	/// pins every PFN, and populates the MDL's PFN array. Rolls back on any unmapped page.
	pub fn mm_probe_and_lock_pages<F>(
		&mut self,
		mdl_id: u32,
		operation: LockOperation,
		mut translate_va_to_pfn: F,
	) -> Result<&[u64], u32>
	where
		F: FnMut(u64) -> Option<u64>,
	{
		let slot_idx = Self::slot_index(mdl_id)?;
		let (start_va, page_count) = {
			let mdl = self
				.slots
				.get(slot_idx)
				.and_then(|s| s.as_ref())
				.ok_or(STATUS_INVALID_PARAMETER)?;
			if (mdl.mdl_flags & MDL_PAGES_LOCKED) != 0 {
				return Err(STATUS_INVALID_PARAMETER);
			}
			(mdl.start_va, mdl.page_count())
		};

		let mut pfns = Vec::with_capacity(page_count);
		for i in 0..page_count {
			let page_va = start_va.wrapping_add((i * MDL_PAGE_SIZE) as u64);
			let Some(pfn) = translate_va_to_pfn(page_va) else {
				return Err(STATUS_ACCESS_VIOLATION);
			};
			pfns.push(pfn);
		}

		for &pfn in &pfns {
			*self.pfn_pins.entry(pfn).or_insert(0) += 1;
		}
		self.total_locked_pages += pfns.len() as u64;

		let mdl = self.slots[slot_idx]
			.as_mut()
			.ok_or(STATUS_INVALID_PARAMETER)?;
		mdl.pfn_array = pfns;
		mdl.mdl_flags |= MDL_PAGES_LOCKED;
		if matches!(
			operation,
			LockOperation::IoWriteAccess | LockOperation::IoModifyAccess
		) {
			mdl.mdl_flags |= MDL_WRITE_OPERATION;
		}
		mdl.lock_operation = Some(operation);
		Ok(mdl.pfn_array.as_slice())
	}

	/// `MmGetSystemAddressForMdlSafe`: returns a zero-copy system virtual address
	/// mapping the locked pages (direct physical map fast path when contiguous).
	pub fn mm_get_system_address_for_mdl_safe(&mut self, mdl_id: u32) -> Result<u64, u32> {
		let slot_idx = Self::slot_index(mdl_id)?;
		let mdl = self
			.slots
			.get_mut(slot_idx)
			.and_then(|s| s.as_mut())
			.ok_or(STATUS_INVALID_PARAMETER)?;

		if (mdl.mdl_flags & MDL_MAPPED_TO_SYSTEM_VA) != 0 {
			if let Some(va) = mdl.system_va {
				return Ok(va);
			}
		}

		let locked_or_nonpaged =
			(mdl.mdl_flags & (MDL_PAGES_LOCKED | MDL_SOURCE_IS_NONPAGED_POOL)) != 0;
		if !locked_or_nonpaged || mdl.pfn_array.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}

		let mapped_va = if mdl.is_physically_contiguous() {
			DIRECT_PHYS_MAP_BASE
				.wrapping_add(mdl.pfn_array[0] << MDL_PAGE_SHIFT)
				.wrapping_add(mdl.byte_offset as u64)
		} else {
			SYSTEM_PTE_WINDOW_BASE
				.wrapping_add((mdl.id as u64) << 24)
				.wrapping_add(mdl.byte_offset as u64)
		};

		mdl.system_va = Some(mapped_va);
		mdl.mdl_flags |= MDL_MAPPED_TO_SYSTEM_VA;
		Ok(mapped_va)
	}

	/// `MmUnlockPages`: decrements pin counts on all PFNs and clears system mapping.
	pub fn mm_unlock_pages(&mut self, mdl_id: u32) -> Result<(), u32> {
		let slot_idx = Self::slot_index(mdl_id)?;
		let pfns = {
			let mdl = self
				.slots
				.get_mut(slot_idx)
				.and_then(|s| s.as_mut())
				.ok_or(STATUS_INVALID_PARAMETER)?;
			if (mdl.mdl_flags & MDL_PAGES_LOCKED) == 0 {
				return Err(STATUS_INVALID_PARAMETER);
			}
			mdl.mdl_flags &= !(MDL_PAGES_LOCKED | MDL_MAPPED_TO_SYSTEM_VA | MDL_WRITE_OPERATION);
			mdl.system_va = None;
			mdl.lock_operation = None;
			core::mem::take(&mut mdl.pfn_array)
		};

		for pfn in pfns {
			if let Some(count) = self.pfn_pins.get_mut(&pfn) {
				*count = count.saturating_sub(1);
				if *count == 0 {
					self.pfn_pins.remove(&pfn);
				}
			}
		}
		Ok(())
	}

	/// `IoFreeMdl`: releases an MDL slot (unlocking pages first if still locked).
	pub fn io_free_mdl(&mut self, mdl_id: u32) -> Result<(), u32> {
		let slot_idx = Self::slot_index(mdl_id)?;
		let is_locked = self
			.slots
			.get(slot_idx)
			.and_then(|s| s.as_ref())
			.map(|m| (m.mdl_flags & MDL_PAGES_LOCKED) != 0)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		if is_locked {
			self.mm_unlock_pages(mdl_id)?;
		}
		self.slots[slot_idx] = None;
		self.free_ids.push(mdl_id);
		Ok(())
	}

	/// Inspects an active MDL by ID.
	pub fn get_mdl(&self, mdl_id: u32) -> Option<&Mdl> {
		let slot_idx = Self::slot_index(mdl_id).ok()?;
		self.slots.get(slot_idx)?.as_ref()
	}

	/// Current pin reference count for a physical page frame number (PFN).
	pub fn pfn_pin_count(&self, pfn: u64) -> u32 {
		self.pfn_pins.get(&pfn).copied().unwrap_or(0)
	}

	#[inline]
	fn slot_index(mdl_id: u32) -> Result<usize, u32> {
		if mdl_id == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		Ok((mdl_id - 1) as usize)
	}
}

// ============================================================================
// 3. TSC-Direct High-Resolution Kernel Clock & KUSER_SHARED_DATA Publisher
// ============================================================================

/// 100-nanosecond ticks per second (NT FILETIME / InterruptTime resolution).
pub const NT_TICKS_PER_SEC: u64 = 10_000_000;
/// 100-nanosecond ticks per millisecond.
pub const NT_TICKS_PER_MS: u64 = 10_000;

/// Canonical virtual addresses of `KUSER_SHARED_DATA` on x86/x64 Windows.
pub const KUSER_SHARED_DATA_USER_VA: u64 = 0x0000_0000_7FFE_0000;
pub const KUSER_SHARED_DATA_KERNEL_VA: u64 = 0xFFFF_F780_0000_0000;

/// `KUSER_SHARED_DATA` byte offsets for hot time fields.
pub const KUSD_OFF_TICK_COUNT_LOW: usize = 0x000;
pub const KUSD_OFF_TICK_COUNT_MULTIPLIER: usize = 0x004;
pub const KUSD_OFF_INTERRUPT_TIME: usize = 0x008;
pub const KUSD_OFF_SYSTEM_TIME: usize = 0x014;
pub const KUSD_OFF_TIME_ZONE_BIAS: usize = 0x020;
pub const KUSD_OFF_QPC_FREQUENCY: usize = 0x300;
pub const KUSD_OFF_TICK_COUNT_QUAD: usize = 0x320;
pub const KUSD_OFF_QPC_BYPASS_ENABLED: usize = 0x3C6;
pub const KUSD_MIN_SERIALIZE_LEN: usize = 0x3D0;

/// NT `KSYSTEM_TIME` 12-byte lock-free seqlock structure (`LowPart`, `High1Time`, `High2Time`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(C)]
pub struct KSystemTime {
	pub low_part: u32,
	pub high1_time: i32,
	pub high2_time: i32,
}

impl KSystemTime {
	#[inline]
	pub const fn from_i64(value: i64) -> Self {
		let low = value as u32;
		let high = (value >> 32) as i32;
		Self {
			low_part: low,
			high1_time: high,
			high2_time: high,
		}
	}

	#[inline]
	pub const fn to_i64(self) -> i64 {
		((self.high1_time as i64) << 32) | (self.low_part as i64)
	}

	/// Returns true if the seqlock halves match (consistent snapshot).
	#[inline]
	pub const fn is_consistent(self) -> bool {
		self.high1_time == self.high2_time
	}

	/// Writes the 12-byte little-endian `KSYSTEM_TIME` layout to `dst`.
	#[inline]
	pub fn write_le_bytes(self, dst: &mut [u8]) {
		dst[0..4].copy_from_slice(&self.low_part.to_le_bytes());
		dst[4..8].copy_from_slice(&self.high1_time.to_le_bytes());
		dst[8..12].copy_from_slice(&self.high2_time.to_le_bytes());
	}
}

/// Snapshot of the hot `KUSER_SHARED_DATA` clock fields published for zero-VM-exit reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KuserSharedDataView {
	pub tick_count_low_deprecated: u32,
	pub tick_count_multiplier: u32,
	pub interrupt_time: KSystemTime,
	pub system_time: KSystemTime,
	pub time_zone_bias: KSystemTime,
	pub qpc_frequency: i64,
	pub tick_count: KSystemTime,
	pub qpc_bias: u64,
	pub qpc_shift: u8,
	pub qpc_bypass_enabled: u8,
	pub publish_count: u64,
}

/// TSC-direct high-resolution NT kernel clock with zero-VM-exit `KUSER_SHARED_DATA` sync.
#[derive(Debug, Clone)]
pub struct FastKernelClock {
	tsc_freq_hz: u64,
	boot_tsc: u64,
	boot_system_time_100ns: i64,
	time_zone_bias_100ns: i64,
	last_tsc: u64,
	shared_data: KuserSharedDataView,
}

impl FastKernelClock {
	/// Creates a TSC-direct clock.
	/// - `tsc_freq_hz`: invariant TSC frequency in Hz (clamped to >= 1).
	/// - `boot_tsc`: TSC reading at kernel boot.
	/// - `boot_system_time_100ns`: UTC FILETIME at boot (100ns ticks since 1601-01-01).
	pub fn new(tsc_freq_hz: u64, boot_tsc: u64, boot_system_time_100ns: i64) -> Self {
		let freq = tsc_freq_hz.max(1);
		let mut clock = Self {
			tsc_freq_hz: freq,
			boot_tsc,
			boot_system_time_100ns,
			time_zone_bias_100ns: 0,
			last_tsc: boot_tsc,
			shared_data: KuserSharedDataView {
				// Standard 15.625 ms tick multiplier (0x0FA0_0000 in 8.24 fixed point).
				tick_count_multiplier: 0x0FA0_0000,
				qpc_frequency: freq as i64,
				qpc_bias: boot_tsc,
				qpc_shift: 0,
				// Bit 0: RDTSC bypass enabled (usermode reads TSC directly without VM-exit).
				qpc_bypass_enabled: 0x01,
				..KuserSharedDataView::default()
			},
		};
		clock.publish_to_kuser_shared_data(boot_tsc);
		clock
	}

	/// Sets the local time-zone bias (UTC - local, in 100ns units).
	pub fn set_time_zone_bias(&mut self, bias_100ns: i64) {
		self.time_zone_bias_100ns = bias_100ns;
		self.shared_data.time_zone_bias = KSystemTime::from_i64(bias_100ns);
	}

	/// `KeQueryPerformanceCounter`: returns `(counter, frequency)` directly from TSC.
	#[inline]
	pub const fn ke_query_performance_counter(&self, current_tsc: u64) -> (i64, i64) {
		let delta = current_tsc.saturating_sub(self.boot_tsc);
		(delta as i64, self.tsc_freq_hz as i64)
	}

	/// `KeQueryInterruptTimePrecise`: returns monotonic 100ns ticks since boot using 128-bit math.
	#[inline]
	pub const fn ke_query_interrupt_time_precise(&self, current_tsc: u64) -> u64 {
		let delta_tsc = current_tsc.saturating_sub(self.boot_tsc) as u128;
		let ticks_100ns = (delta_tsc * (NT_TICKS_PER_SEC as u128)) / (self.tsc_freq_hz as u128);
		ticks_100ns as u64
	}

	/// `KeQuerySystemTimePrecise`: returns UTC FILETIME (100ns ticks since 1601-01-01).
	#[inline]
	pub const fn ke_query_system_time_precise(&self, current_tsc: u64) -> i64 {
		let elapsed = self.ke_query_interrupt_time_precise(current_tsc) as i64;
		self.boot_system_time_100ns.saturating_add(elapsed)
	}

	/// Publishes monotonic `InterruptTime`, `SystemTime`, `TickCount`, and QPC
	/// fields into `KUSER_SHARED_DATA` using NT `KSYSTEM_TIME` seqlock ordering.
	pub fn publish_to_kuser_shared_data(&mut self, current_tsc: u64) -> &KuserSharedDataView {
		// Enforce monotonicity even if a guest TSC sample jittered slightly backwards.
		let effective_tsc = if current_tsc < self.last_tsc {
			self.last_tsc
		} else {
			self.last_tsc = current_tsc;
			current_tsc
		};

		let interrupt_100ns = self.ke_query_interrupt_time_precise(effective_tsc);
		let system_100ns = self.ke_query_system_time_precise(effective_tsc);
		let tick_ms = interrupt_100ns / NT_TICKS_PER_MS;

		self.shared_data.interrupt_time = KSystemTime::from_i64(interrupt_100ns as i64);
		self.shared_data.system_time = KSystemTime::from_i64(system_100ns);
		self.shared_data.time_zone_bias = KSystemTime::from_i64(self.time_zone_bias_100ns);
		self.shared_data.tick_count = KSystemTime::from_i64(tick_ms as i64);
		self.shared_data.tick_count_low_deprecated = tick_ms as u32;
		self.shared_data.qpc_frequency = self.tsc_freq_hz as i64;
		self.shared_data.qpc_bias = self.boot_tsc;
		self.shared_data.qpc_bypass_enabled = 0x01;
		self.shared_data.publish_count += 1;

		&self.shared_data
	}

	/// Returns the latest published `KUSER_SHARED_DATA` view.
	#[inline]
	pub const fn shared_data(&self) -> &KuserSharedDataView {
		&self.shared_data
	}

	/// Serializes the hot `KUSER_SHARED_DATA` time fields into a 4 KiB page buffer
	/// at their exact Windows x64 offsets.
	pub fn serialize_kuser_time_fields(&self, page: &mut [u8]) -> Result<(), u32> {
		if page.len() < KUSD_MIN_SERIALIZE_LEN {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let s = &self.shared_data;
		page[KUSD_OFF_TICK_COUNT_LOW..KUSD_OFF_TICK_COUNT_LOW + 4]
			.copy_from_slice(&s.tick_count_low_deprecated.to_le_bytes());
		page[KUSD_OFF_TICK_COUNT_MULTIPLIER..KUSD_OFF_TICK_COUNT_MULTIPLIER + 4]
			.copy_from_slice(&s.tick_count_multiplier.to_le_bytes());
		s.interrupt_time
			.write_le_bytes(&mut page[KUSD_OFF_INTERRUPT_TIME..KUSD_OFF_INTERRUPT_TIME + 12]);
		s.system_time
			.write_le_bytes(&mut page[KUSD_OFF_SYSTEM_TIME..KUSD_OFF_SYSTEM_TIME + 12]);
		s.time_zone_bias
			.write_le_bytes(&mut page[KUSD_OFF_TIME_ZONE_BIAS..KUSD_OFF_TIME_ZONE_BIAS + 12]);
		page[KUSD_OFF_QPC_FREQUENCY..KUSD_OFF_QPC_FREQUENCY + 8]
			.copy_from_slice(&s.qpc_frequency.to_le_bytes());
		s.tick_count
			.write_le_bytes(&mut page[KUSD_OFF_TICK_COUNT_QUAD..KUSD_OFF_TICK_COUNT_QUAD + 12]);
		page[KUSD_OFF_QPC_BYPASS_ENABLED] = s.qpc_bypass_enabled;
		Ok(())
	}
}

// ============================================================================
// 4. O(1) CmRegistryCache (FNV-1a Case-Insensitive Path Hash Cache)
// ============================================================================

/// Cached registry value payload (including negative cache for missing values).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CmCacheValue {
	Dword(u32),
	Qword(u64),
	Sz(String),
	ExpandSz(String),
	Binary(Vec<u8>),
	MultiSz(Vec<String>),
	NotFound,
}

/// Telemetry for `CmRegistryCache`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CmCacheStats {
	pub hits: u64,
	pub misses: u64,
	pub inserts: u64,
	pub invalidations: u64,
	pub generation: u64,
	pub len: usize,
}

#[derive(Debug, Clone)]
enum CacheSlot {
	Empty,
	Tombstone,
	Occupied(CacheEntry),
}

#[derive(Debug, Clone)]
struct CacheEntry {
	hash: u64,
	key_path: String,
	value_name: String,
	value: CmCacheValue,
}

/// Zero-allocation FNV-1a 64-bit ASCII case-insensitive hash for `(key_path, value_name)`.
/// Normalizes `/` to `\` and strips leading/trailing separators.
#[inline]
pub fn fnv1a_reg_path_hash(key_path: &str, value_name: &str) -> u64 {
	const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
	const PRIME: u64 = 0x0000_0100_0000_01b3;
	let mut h = OFFSET_BASIS;
	let trimmed = trim_reg_slashes(key_path);
	for &b in trimmed.as_bytes() {
		let norm = if b == b'/' {
			b'\\'
		} else {
			b.to_ascii_lowercase()
		};
		h ^= norm as u64;
		h = h.wrapping_mul(PRIME);
	}
	// Separator byte between key path and value name.
	h ^= 0x1F;
	h = h.wrapping_mul(PRIME);
	for &b in value_name.as_bytes() {
		h ^= b.to_ascii_lowercase() as u64;
		h = h.wrapping_mul(PRIME);
	}
	h
}

#[inline]
fn trim_reg_slashes(s: &str) -> &str {
	s.trim_matches(|c| c == '\\' || c == '/')
}

#[inline]
fn eq_reg_path_ci(a: &str, b: &str) -> bool {
	let a_bytes = trim_reg_slashes(a).as_bytes();
	let b_bytes = trim_reg_slashes(b).as_bytes();
	if a_bytes.len() != b_bytes.len() {
		return false;
	}
	for (&ca, &cb) in a_bytes.iter().zip(b_bytes.iter()) {
		let na = if ca == b'/' {
			b'\\'
		} else {
			ca.to_ascii_lowercase()
		};
		let nb = if cb == b'/' {
			b'\\'
		} else {
			cb.to_ascii_lowercase()
		};
		if na != nb {
			return false;
		}
	}
	true
}

#[inline]
fn starts_with_reg_prefix_ci(path: &str, prefix: &str) -> bool {
	let p_bytes = trim_reg_slashes(path).as_bytes();
	let pre_bytes = trim_reg_slashes(prefix).as_bytes();
	if pre_bytes.is_empty() {
		return true;
	}
	if p_bytes.len() < pre_bytes.len() {
		return false;
	}
	for (&cp, &cpre) in p_bytes.iter().zip(pre_bytes.iter()) {
		let np = if cp == b'/' {
			b'\\'
		} else {
			cp.to_ascii_lowercase()
		};
		let npre = if cpre == b'/' {
			b'\\'
		} else {
			cpre.to_ascii_lowercase()
		};
		if np != npre {
			return false;
		}
	}
	if p_bytes.len() == pre_bytes.len() {
		return true;
	}
	let next = p_bytes[pre_bytes.len()];
	next == b'\\' || next == b'/'
}

/// O(1) FNV-1a case-insensitive registry lookup cache with dirty invalidation.
///
/// Designed for hot boot and shell paths such as `HKLM\SYSTEM\CurrentControlSet`
/// and `HKCU\Control Panel\Desktop`.
#[derive(Debug, Clone)]
pub struct CmRegistryCache {
	slots: Vec<CacheSlot>,
	used_slots: usize,
	stats: CmCacheStats,
}

impl Default for CmRegistryCache {
	fn default() -> Self {
		Self::new()
	}
}

impl CmRegistryCache {
	const DEFAULT_CAPACITY: usize = 256;

	pub fn new() -> Self {
		Self::with_capacity(Self::DEFAULT_CAPACITY)
	}

	pub fn with_capacity(min_cap: usize) -> Self {
		let cap = min_cap.max(16).next_power_of_two();
		let mut slots = Vec::with_capacity(cap);
		slots.resize_with(cap, || CacheSlot::Empty);
		Self {
			slots,
			used_slots: 0,
			stats: CmCacheStats::default(),
		}
	}

	/// Returns true if `key_path` belongs to the hot boot/shell subtrees
	/// (`HKLM\SYSTEM\CurrentControlSet` or `HKCU\Control Panel\Desktop`).
	pub fn is_hot_boot_path(key_path: &str) -> bool {
		starts_with_reg_prefix_ci(key_path, r"HKLM\SYSTEM\CurrentControlSet")
			|| starts_with_reg_prefix_ci(key_path, r"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet")
			|| starts_with_reg_prefix_ci(key_path, r"Registry\Machine\SYSTEM\CurrentControlSet")
			|| starts_with_reg_prefix_ci(key_path, r"HKCU\Control Panel\Desktop")
			|| starts_with_reg_prefix_ci(key_path, r"HKEY_CURRENT_USER\Control Panel\Desktop")
	}

	/// O(1) case-insensitive cache lookup with zero heap allocation.
	pub fn get(&mut self, key_path: &str, value_name: &str) -> Option<&CmCacheValue> {
		let hash = fnv1a_reg_path_hash(key_path, value_name);
		let mask = self.slots.len() - 1;
		let mut idx = (hash as usize) & mask;

		for _ in 0..self.slots.len() {
			match &self.slots[idx] {
				CacheSlot::Empty => {
					self.stats.misses += 1;
					return None;
				}
				CacheSlot::Tombstone => {}
				CacheSlot::Occupied(entry) => {
					if entry.hash == hash
						&& eq_reg_path_ci(&entry.key_path, key_path)
						&& entry.value_name.eq_ignore_ascii_case(value_name)
					{
						self.stats.hits += 1;
						// Re-borrow immutably from self.slots[idx]
						if let CacheSlot::Occupied(e) = &self.slots[idx] {
							return Some(&e.value);
						}
					}
				}
			}
			idx = (idx + 1) & mask;
		}
		self.stats.misses += 1;
		None
	}

	/// Inserts or updates a cached registry value in O(1) amortized time.
	pub fn insert(&mut self, key_path: &str, value_name: &str, value: CmCacheValue) {
		if (self.used_slots + 1) * 10 >= self.slots.len() * 7 {
			self.rehash(self.slots.len() * 2);
		}
		let hash = fnv1a_reg_path_hash(key_path, value_name);
		let mask = self.slots.len() - 1;
		let mut idx = (hash as usize) & mask;
		let mut first_tombstone: Option<usize> = None;

		for _ in 0..self.slots.len() {
			match &mut self.slots[idx] {
				CacheSlot::Empty => {
					let target = first_tombstone.unwrap_or(idx);
					let was_empty = first_tombstone.is_none();
					self.slots[target] = CacheSlot::Occupied(CacheEntry {
						hash,
						key_path: trim_reg_slashes(key_path).to_string(),
						value_name: value_name.to_string(),
						value,
					});
					if was_empty {
						self.used_slots += 1;
					}
					self.stats.len += 1;
					self.stats.inserts += 1;
					return;
				}
				CacheSlot::Tombstone => {
					if first_tombstone.is_none() {
						first_tombstone = Some(idx);
					}
				}
				CacheSlot::Occupied(entry) => {
					if entry.hash == hash
						&& eq_reg_path_ci(&entry.key_path, key_path)
						&& entry.value_name.eq_ignore_ascii_case(value_name)
					{
						entry.value = value;
						self.stats.inserts += 1;
						return;
					}
				}
			}
			idx = (idx + 1) & mask;
		}
	}

	/// Dirty-invalidates a single cached `(key_path, value_name)` entry in O(1).
	pub fn invalidate_value(&mut self, key_path: &str, value_name: &str) -> bool {
		let hash = fnv1a_reg_path_hash(key_path, value_name);
		let mask = self.slots.len() - 1;
		let mut idx = (hash as usize) & mask;

		for _ in 0..self.slots.len() {
			match &self.slots[idx] {
				CacheSlot::Empty => return false,
				CacheSlot::Tombstone => {}
				CacheSlot::Occupied(entry) => {
					if entry.hash == hash
						&& eq_reg_path_ci(&entry.key_path, key_path)
						&& entry.value_name.eq_ignore_ascii_case(value_name)
					{
						self.slots[idx] = CacheSlot::Tombstone;
						self.stats.len = self.stats.len.saturating_sub(1);
						self.stats.invalidations += 1;
						self.stats.generation += 1;
						return true;
					}
				}
			}
			idx = (idx + 1) & mask;
		}
		false
	}

	/// Dirty-invalidates a key and all subkeys beneath `key_prefix` (case-insensitive).
	/// Returns the number of evicted entries.
	pub fn invalidate_subtree(&mut self, key_prefix: &str) -> usize {
		let mut removed = 0usize;
		for slot in &mut self.slots {
			let matches = match slot {
				CacheSlot::Occupied(entry) => starts_with_reg_prefix_ci(&entry.key_path, key_prefix),
				_ => false,
			};
			if matches {
				*slot = CacheSlot::Tombstone;
				removed += 1;
			}
		}
		if removed > 0 {
			self.stats.len = self.stats.len.saturating_sub(removed);
			self.stats.invalidations += removed as u64;
			self.stats.generation += 1;
		}
		removed
	}

	/// Clears the entire cache and increments the invalidation generation.
	pub fn invalidate_all(&mut self) {
		let old_len = self.stats.len;
		for slot in &mut self.slots {
			*slot = CacheSlot::Empty;
		}
		self.used_slots = 0;
		self.stats.len = 0;
		self.stats.invalidations += old_len as u64;
		self.stats.generation += 1;
	}

	#[inline]
	pub const fn stats(&self) -> &CmCacheStats {
		&self.stats
	}

	#[inline]
	pub const fn len(&self) -> usize {
		self.stats.len
	}

	#[inline]
	pub const fn is_empty(&self) -> bool {
		self.stats.len == 0
	}

	fn rehash(&mut self, new_cap: usize) {
		let cap = new_cap.max(16).next_power_of_two();
		let mut new_slots = Vec::with_capacity(cap);
		new_slots.resize_with(cap, || CacheSlot::Empty);
		let mask = cap - 1;
		let mut new_used = 0usize;

		for slot in self.slots.drain(..) {
			if let CacheSlot::Occupied(entry) = slot {
				let mut idx = (entry.hash as usize) & mask;
				while !matches!(new_slots[idx], CacheSlot::Empty) {
					idx = (idx + 1) & mask;
				}
				new_slots[idx] = CacheSlot::Occupied(entry);
				new_used += 1;
			}
		}
		self.slots = new_slots;
		self.used_slots = new_used;
	}
}
