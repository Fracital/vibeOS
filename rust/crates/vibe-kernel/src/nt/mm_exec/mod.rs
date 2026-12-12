//! NT Virtual & Physical Memory Manager (`Mm*`).
//!
//! Pure `#![no_std]` + `alloc` implementation of the Windows NT Executive memory
//! manager:
//! - [`vad`]: Per-process Virtual Address Descriptor tree (`NtAllocateVirtualMemory`,
//!   `NtFreeVirtualMemory`, `NtProtectVirtualMemory`, `NtQueryVirtualMemory`).
//! - [`pfn`]: Physical Page Frame Number database (`PfnDatabase`) with O(1) free/zeroed
//!   allocation, copy-on-write fault resolution, standby reclamation, and `WorkingSetList`.
//! - [`section`]: NT Section Objects (`NtCreateSection`, `NtMapViewOfSection`,
//!   `NtUnmapViewOfSection`, `NtExtendSection`).
//! - [`pool_mdl`]: Tagged kernel pool (`ExAllocatePoolWithTag` / `ExFreePoolWithTag`),
//!   O(1) `LookasideList`, and Memory Descriptor Lists (`Mdl`).

pub mod pfn;
pub mod pool_mdl;
pub mod section;
pub mod vad;

pub use pfn::{CowResult, PfnDatabase, PfnEntry, PfnState, PfnStats, WorkingSetEntry, WorkingSetList};
pub use pool_mdl::{
	KernelPool, LockOperation, LookasideList, MDL_ALLOCATED_FIXED_SIZE, MDL_MAPPED_TO_SYSTEM_VA,
	MDL_PAGES_LOCKED, MDL_SOURCE_IS_NONPAGED_POOL, Mdl, MemoryCachingType, PoolTagStats, PoolType,
};
pub use section::{
	MappedView, SEC_COMMIT, SEC_FILE, SEC_IMAGE, SEC_NOCACHE, SEC_RESERVE, SectionBacking,
	SectionFlags, SectionManager, SectionObject, ViewShareMode,
};
pub use vad::{DEFAULT_USER_MAX, DEFAULT_USER_MIN, MemoryBasicInformation, VadNode, VadTree, VadType};

use super::status::{
	STATUS_ACCESS_DENIED, STATUS_ACCESS_VIOLATION, STATUS_BUFFER_TOO_SMALL,
	STATUS_CONFLICTING_ADDRESSES, STATUS_INSUFFICIENT_RESOURCES, STATUS_INVALID_HANDLE,
	STATUS_INVALID_PARAMETER, STATUS_NO_MEMORY, STATUS_NOT_FOUND,
};

/// Architectural page size (4 KiB).
pub const PAGE_SIZE: u64 = 4096;
/// Bit shift corresponding to `PAGE_SIZE`.
pub const PAGE_SHIFT: u32 = 12;
/// NT virtual allocation granularity (64 KiB).
pub const ALLOCATION_GRANULARITY: u64 = 65_536;

// NT Page protection constants (`PAGE_*`).
pub const PAGE_NOACCESS: u32 = 0x0001;
pub const PAGE_READONLY: u32 = 0x0002;
pub const PAGE_READWRITE: u32 = 0x0004;
pub const PAGE_WRITECOPY: u32 = 0x0008;
pub const PAGE_EXECUTE: u32 = 0x0010;
pub const PAGE_EXECUTE_READ: u32 = 0x0020;
pub const PAGE_EXECUTE_READWRITE: u32 = 0x0040;
pub const PAGE_EXECUTE_WRITECOPY: u32 = 0x0080;
pub const PAGE_GUARD: u32 = 0x0100;
pub const PAGE_NOCACHE: u32 = 0x0200;
pub const PAGE_WRITECOMBINE: u32 = 0x0400;

// NT Virtual memory allocation, state, and type flags (`MEM_*`).
pub const MEM_COMMIT: u32 = 0x0000_1000;
pub const MEM_RESERVE: u32 = 0x0000_2000;
pub const MEM_DECOMMIT: u32 = 0x0000_4000;
pub const MEM_RELEASE: u32 = 0x0000_8000;
pub const MEM_FREE: u32 = 0x0001_0000;
pub const MEM_PRIVATE: u32 = 0x0002_0000;
pub const MEM_MAPPED: u32 = 0x0004_0000;
pub const MEM_TOP_DOWN: u32 = 0x0010_0000;
pub const MEM_IMAGE: u32 = 0x0100_0000;

// Additional MM-specific NTSTATUS codes.
pub const STATUS_NOT_MAPPED_VIEW: u32 = 0xc000_0019;
pub const STATUS_UNABLE_TO_FREE_VM: u32 = 0xc000_001a;
pub const STATUS_SECTION_TOO_BIG: u32 = 0xc000_0040;
pub const STATUS_INVALID_PAGE_PROTECTION: u32 = 0xc000_0045;
pub const STATUS_MEMORY_NOT_ALLOCATED: u32 = 0xc000_00a0;

/// Error type returned by NT Memory Manager operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MmError {
	InvalidParameter,
	NoMemory,
	ConflictingAddresses,
	AccessViolation,
	AccessDenied,
	NotFound,
	InvalidHandle,
	InsufficientResources,
	NotCommitted,
	InvalidPageProtection,
	UnableToFreeVm,
	SectionTooBig,
	NotMappedView,
	PoolTagMismatch,
	BufferTooSmall,
	CowNotAllowed,
}

impl MmError {
	/// Translates this `MmError` to the corresponding NTSTATUS code.
	pub const fn to_ntstatus(self) -> u32 {
		match self {
			Self::InvalidParameter | Self::PoolTagMismatch => STATUS_INVALID_PARAMETER,
			Self::NoMemory => STATUS_NO_MEMORY,
			Self::ConflictingAddresses => STATUS_CONFLICTING_ADDRESSES,
			Self::AccessViolation | Self::CowNotAllowed => STATUS_ACCESS_VIOLATION,
			Self::AccessDenied => STATUS_ACCESS_DENIED,
			Self::NotFound => STATUS_NOT_FOUND,
			Self::InvalidHandle => STATUS_INVALID_HANDLE,
			Self::InsufficientResources => STATUS_INSUFFICIENT_RESOURCES,
			Self::NotCommitted => STATUS_MEMORY_NOT_ALLOCATED,
			Self::InvalidPageProtection => STATUS_INVALID_PAGE_PROTECTION,
			Self::UnableToFreeVm => STATUS_UNABLE_TO_FREE_VM,
			Self::SectionTooBig => STATUS_SECTION_TOO_BIG,
			Self::NotMappedView => STATUS_NOT_MAPPED_VIEW,
			Self::BufferTooSmall => STATUS_BUFFER_TOO_SMALL,
		}
	}
}

/// Rounds `addr` down to the nearest multiple of `align` (power of two).
#[inline]
pub const fn align_down(addr: u64, align: u64) -> u64 {
	addr & !(align - 1)
}

/// Rounds `addr` up to the nearest multiple of `align` (power of two), returning `None` on overflow.
#[inline]
pub const fn align_up(addr: u64, align: u64) -> Option<u64> {
	let mask = align - 1;
	match addr.checked_add(mask) {
		Some(v) => Some(v & !mask),
		None => None,
	}
}

/// Validates an NT `PAGE_*` protection bitmask.
pub const fn is_valid_protect(protect: u32) -> bool {
	let base = protect & 0xFF;
	let mods = protect & !0xFF;
	let base_ok = matches!(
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
	if !base_ok || (mods & !allowed_mods) != 0 {
		return false;
	}
	// PAGE_NOCACHE and PAGE_WRITECOMBINE cannot be combined.
	if (mods & PAGE_NOCACHE) != 0 && (mods & PAGE_WRITECOMBINE) != 0 {
		return false;
	}
	// PAGE_GUARD cannot be paired with PAGE_NOACCESS.
	if base == PAGE_NOACCESS && (mods & PAGE_GUARD) != 0 {
		return false;
	}
	true
}

#[cfg(test)]
mod tests {
	use alloc::string::String;

	use super::*;

	#[test]
	fn end_to_end_section_cow_working_set_mdl_and_pool_workflow() {
		// 1. Initialize physical memory (64 frames), section manager, kernel pool, and two processes.
		let mut pfn_db = PfnDatabase::new(64);
		let mut sections = SectionManager::new();
		let mut pool = KernelPool::default();
		let mut irp_lookaside =
			LookasideList::new(PoolType::NonPagedPoolNx, 256, *b"Irp ", 4).unwrap();

		let mut vad_p1 = VadTree::new();
		let mut vad_p2 = VadTree::new();
		let mut ws_p1 = WorkingSetList::new(100, 1, 3).unwrap();

		// 2. Create a 3-page pagefile-backed section and map it shared in P1, COW in P2.
		let sec_id = sections
			.nt_create_section(
				Some(String::from("\\BaseNamedObjects\\IpcRing")),
				3 * PAGE_SIZE,
				PAGE_READWRITE,
				SEC_COMMIT,
				SectionBacking::Pagefile,
				&mut pfn_db,
			)
			.unwrap();

		let (base1, size1) = sections
			.nt_map_view_of_section(
				sec_id,
				100,
				&mut vad_p1,
				&mut pfn_db,
				0,
				0,
				0,
				PAGE_READWRITE,
				ViewShareMode::Shared,
			)
			.unwrap();
		assert_eq!(size1, 3 * PAGE_SIZE);

		let (base2, _) = sections
			.nt_map_view_of_section(
				sec_id,
				200,
				&mut vad_p2,
				&mut pfn_db,
				0,
				0,
				0,
				PAGE_WRITECOPY,
				ViewShareMode::CopyOnWrite,
			)
			.unwrap();

		// 3. Probe and lock P1's mapped view with an MDL for DMA I/O.
		let mut mdl = Mdl::io_allocate_mdl(base1 + 64, (2 * PAGE_SIZE) as u32).unwrap();
		mdl.mm_probe_and_lock_pages(LockOperation::IoWriteAccess, &vad_p1, &mut pfn_db, |va| {
			sections.translate_view_va(100, va)
		})
		.unwrap();
		let sys_va = mdl
			.mm_map_locked_pages_specify_cache(MemoryCachingType::MmCached, 0xFFFF_FA00_0000_0000)
			.unwrap();
		assert_eq!(sys_va, 0xFFFF_FA00_0000_0040);
		assert!(!mdl.scatter_gather_entries().is_empty());

		// Allocate an IRP-sized packet from the lookaside list for this I/O.
		let irp_ptr = irp_lookaside.allocate(&mut pool).unwrap();
		pool.write_pool(irp_ptr).unwrap()[0] = 0x5A;

		// 4. P2 writes to page 0 of its COW view -> splits cleanly without disturbing P1's locked PFN.
		let p1_pfn0 = sections.translate_view_va(100, base1).unwrap();
		let cow = sections
			.handle_view_cow_fault(200, base2, &mut pfn_db)
			.unwrap();
		assert!(cow.copied);
		assert_ne!(cow.new_pfn, p1_pfn0);
		assert_eq!(sections.translate_view_va(100, base1).unwrap(), p1_pfn0);

		// 5. Complete I/O: unlock MDL and return IRP to lookaside list.
		mdl.mm_unlock_pages(&mut pfn_db).unwrap();
		irp_lookaside.free(irp_ptr, &mut pool).unwrap();
		assert_eq!(irp_lookaside.drain(&mut pool), 1);
		assert!(pool.detect_leaks().is_empty());

		// 6. Track private pages in P1's working set and verify over-max trimming.
		let (priv_base, _) = vad_p1
			.nt_allocate_virtual_memory(0, 4 * PAGE_SIZE, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE)
			.unwrap();
		for i in 0..4u64 {
			let pfn = pfn_db.allocate_zeroed_page().unwrap();
			ws_p1.insert(priv_base + i * PAGE_SIZE, pfn, false);
		}
		let trimmed = ws_p1.trim_if_over_max(&mut pfn_db);
		assert_eq!(trimmed.len(), 1);
		assert_eq!(ws_p1.len(), 3);

		// 7. Cleanly unmap views and release private allocation.
		sections
			.nt_unmap_view_of_section(100, base1, &mut vad_p1, &mut pfn_db)
			.unwrap();
		sections
			.nt_unmap_view_of_section(200, base2, &mut vad_p2, &mut pfn_db)
			.unwrap();
		vad_p1
			.nt_free_virtual_memory(priv_base, 0, MEM_RELEASE)
			.unwrap();
		assert!(vad_p1.is_empty());
		assert!(vad_p2.is_empty());
	}
}
