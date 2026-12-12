//! NT Kernel Fast-Path Accelerator suite (`#![no_std]` + `alloc`):
//! - O(1) size-classed slab pool allocator (`ExAllocatePool2`, `ExAllocatePoolWithTag`,
//!   `ExFreePoolWithTag`) with `PoolMon` tag telemetry.
//! - O(1) 3-level NT handle table (`ObCreateHandle`, `ObReferenceObjectByHandle`,
//!   `ObCloseHandle`, `ObDuplicateObject`, access-mask validation, inheritance,
//!   and `0x8000_0000` kernel handles).
//! - Zero-copy `MDL` (`IoAllocateMdl`, `MmProbeAndLockPages`,
//!   `MmGetSystemAddressForMdlSafe`, `MmUnlockPages`, `IoFreeMdl`) PFN accelerator.
//! - TSC-direct high-resolution kernel clock (`KeQueryPerformanceCounter`,
//!   `KeQuerySystemTimePrecise`, `KeQueryInterruptTimePrecise`, `KUSER_SHARED_DATA`).
//! - O(1) FNV-1a case-insensitive `CmRegistryCache` with dirty invalidation.

pub mod handle_clock_mdl;
pub mod slab_pool;

pub use handle_clock_mdl::{
	CmCacheStats, CmCacheValue, CmRegistryCache, DUPLICATE_CLOSE_SOURCE, DUPLICATE_SAME_ACCESS,
	DUPLICATE_SAME_ATTRIBUTES, FastHandleTable, FastKernelClock, HandleEntry, HandleRef,
	KERNEL_HANDLE_MASK, KSystemTime, KUSD_MIN_SERIALIZE_LEN, KUSD_OFF_INTERRUPT_TIME,
	KUSD_OFF_QPC_BYPASS_ENABLED, KUSD_OFF_QPC_FREQUENCY, KUSD_OFF_SYSTEM_TIME,
	KUSD_OFF_TICK_COUNT_LOW, KUSD_OFF_TICK_COUNT_MULTIPLIER, KUSD_OFF_TICK_COUNT_QUAD,
	KUSD_OFF_TIME_ZONE_BIAS, KUSER_SHARED_DATA_KERNEL_VA, KUSER_SHARED_DATA_USER_VA,
	KuserSharedDataView, LockOperation, MDL_ALLOCATED_FIXED_SIZE, MDL_IO_PAGE_READ,
	MDL_MAPPED_TO_SYSTEM_VA, MDL_PAGE_SHIFT, MDL_PAGE_SIZE, MDL_PAGES_LOCKED, MDL_PARTIAL,
	MDL_SOURCE_IS_NONPAGED_POOL, MDL_WRITE_OPERATION, Mdl, MdlAccelerator, NT_TICKS_PER_MS,
	NT_TICKS_PER_SEC, OBJ_INHERIT, OBJ_KERNEL_HANDLE, OBJ_PROTECT_CLOSE, fnv1a_reg_path_hash,
};
pub use slab_pool::{
	MAX_SLAB_SIZE, MIN_SLAB_SIZE, NUM_SLAB_CLASSES, POOL_FLAG_CACHE_ALIGNED, POOL_FLAG_NON_PAGED,
	POOL_FLAG_NON_PAGED_EXECUTE, POOL_FLAG_PAGED, POOL_FLAG_RAISE_ON_FAILURE, POOL_FLAG_SESSION,
	POOL_FLAG_UNINITIALIZED, POOL_FLAG_USE_QUOTA, PoolTagStats, PoolType, SlabPool, SlabPoolStats,
	make_pool_tag, pool_tag_bytes,
};

/// Unified facade owning all NT kernel fast-path accelerator subsystems.
#[derive(Debug, Clone)]
pub struct NtFastKernel {
	pub pool: SlabPool,
	pub handles: FastHandleTable,
	pub mdl: MdlAccelerator,
	pub clock: FastKernelClock,
	pub reg_cache: CmRegistryCache,
}

impl NtFastKernel {
	/// Default 3.0 GHz TSC frequency used when constructing a default fast kernel.
	pub const DEFAULT_TSC_HZ: u64 = 3_000_000_000;
	/// Default boot FILETIME: 2026-01-01T00:00:00Z in 100ns ticks since 1601-01-01.
	pub const DEFAULT_BOOT_FILETIME: i64 = 134_117_856_000_000_000;

	/// Creates a new `NtFastKernel` with explicit TSC clock calibration.
	pub fn new(tsc_freq_hz: u64, boot_tsc: u64, boot_system_time_100ns: i64) -> Self {
		Self {
			pool: SlabPool::new(),
			handles: FastHandleTable::new(),
			mdl: MdlAccelerator::new(),
			clock: FastKernelClock::new(tsc_freq_hz, boot_tsc, boot_system_time_100ns),
			reg_cache: CmRegistryCache::new(),
		}
	}

	/// Creates a new `NtFastKernel` with default 3 GHz TSC calibration.
	pub fn default_boot() -> Self {
		Self::new(Self::DEFAULT_TSC_HZ, 0, Self::DEFAULT_BOOT_FILETIME)
	}

	/// Advances and publishes the TSC clock into `KUSER_SHARED_DATA`.
	#[inline]
	pub fn sync_clock(&mut self, current_tsc: u64) -> &KuserSharedDataView {
		self.clock.publish_to_kuser_shared_data(current_tsc)
	}
}

impl Default for NtFastKernel {
	fn default() -> Self {
		Self::default_boot()
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::status::{
		STATUS_ACCESS_DENIED, STATUS_ACCESS_VIOLATION, STATUS_HANDLE_NOT_CLOSABLE,
		STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_OBJECT_TYPE_MISMATCH,
	};
	use alloc::string::ToString;
	use alloc::vec;

	#[test]
	fn slab_pool_classes_zero_fast_path_and_large_fallback() {
		let mut pool = SlabPool::new();
		let tag_irp = make_pool_tag(b"Irp ");
		let tag_big = make_pool_tag(b"BigB");

		// Test every slab class boundary 16B..4096B.
		let sizes = [1usize, 16, 17, 32, 64, 128, 256, 512, 1024, 2048, 4096];
		let mut addrs = alloc::vec::Vec::new();
		for &sz in &sizes {
			let addr = pool
				.ex_allocate_pool2(POOL_FLAG_NON_PAGED, sz, tag_irp)
				.expect("slab alloc");
			assert!(SlabPool::is_slab_address(addr));
			let slice = pool.slice(addr).expect("slice");
			assert_eq!(slice.len(), sz);
			assert!(slice.iter().all(|&b| b == 0), "ExAllocatePool2 must zero");
			addrs.push(addr);
		}

		// Dirty the 64-byte slot, free it, and verify zero-on-alloc vs UNINITIALIZED.
		let addr64 = addrs[4];
		pool.slice_mut(addr64).unwrap().fill(0xA5);
		pool.ex_free_pool_with_tag(addr64, tag_irp).unwrap();

		// Reallocate with POOL_FLAG_UNINITIALIZED: reuses same O(1) slot without scrubbing.
		let reused_uninit = pool
			.ex_allocate_pool2(POOL_FLAG_NON_PAGED | POOL_FLAG_UNINITIALIZED, 64, tag_irp)
			.unwrap();
		assert_eq!(reused_uninit, addr64);
		assert!(pool.slice(reused_uninit).unwrap().iter().all(|&b| b == 0xA5));
		pool.ex_free_pool_with_tag(reused_uninit, tag_irp).unwrap();

		// Reallocate without UNINITIALIZED: must scrub back to zeroes.
		let reused_zeroed = pool
			.ex_allocate_pool2(POOL_FLAG_NON_PAGED, 64, tag_irp)
			.unwrap();
		assert_eq!(reused_zeroed, addr64);
		assert!(pool.slice(reused_zeroed).unwrap().iter().all(|&b| b == 0));
		pool.ex_free_pool_with_tag(reused_zeroed, tag_irp).unwrap();

		// Large-block fallback (> 4096B).
		let big_addr = pool
			.ex_allocate_pool2(POOL_FLAG_PAGED, 12_288, tag_big)
			.unwrap();
		assert!(!SlabPool::is_slab_address(big_addr));
		assert_eq!(pool.slice(big_addr).unwrap().len(), 12_288);
		pool.ex_free_pool_with_tag(big_addr, tag_big).unwrap();

		// Free remaining slab allocations.
		for (i, addr) in addrs.into_iter().enumerate() {
			if i != 4 {
				pool.ex_free_pool_with_tag(addr, tag_irp).unwrap();
			}
		}

		let st = pool.stats();
		assert_eq!(st.live_bytes, 0);
		assert_eq!(st.total_allocs, st.total_frees);
		assert_eq!(st.large_allocs, 1);
		assert!(st.zeroed_scrubbed >= 1);
		assert!(st.uninitialized_allocs >= 1);
	}

	#[test]
	fn slab_pool_mon_tag_tracking_and_mismatch_rejection() {
		let mut pool = SlabPool::new();
		let tag_a = make_pool_tag(b"File");
		let tag_b = make_pool_tag(b"RegK");

		let a1 = pool
			.ex_allocate_pool_with_tag(PoolType::NonPagedPoolNx, 100, tag_a)
			.unwrap();
		let a2 = pool
			.ex_allocate_pool2(POOL_FLAG_PAGED, 500, tag_a)
			.unwrap();

		let t_stats = pool.tag_stats(tag_a).expect("tag stats");
		assert_eq!(t_stats.allocs, 2);
		assert_eq!(t_stats.live_allocs, 2);
		// 100 -> 128B slab, 500 -> 512B slab.
		assert_eq!(t_stats.non_paged_bytes, 128);
		assert_eq!(t_stats.paged_bytes, 512);
		assert_eq!(t_stats.bytes_live, 640);
		assert_eq!(t_stats.peak_bytes, 640);
		assert_eq!(pool_tag_bytes(t_stats.tag), *b"File");

		// Wrong tag on free must fail with STATUS_INVALID_PARAMETER.
		assert_eq!(
			pool.ex_free_pool_with_tag(a1, tag_b),
			Err(STATUS_INVALID_PARAMETER)
		);
		assert_eq!(pool.stats().tag_mismatch_errors, 1);

		// Wildcard tag 0 frees without tag mismatch.
		pool.ex_free_pool_with_tag(a1, 0).unwrap();
		pool.ex_free_pool_with_tag(a2, tag_a).unwrap();

		let snap = pool.pool_mon_snapshot();
		assert_eq!(snap.len(), 1);
		assert_eq!(snap[0].live_allocs, 0);
		assert_eq!(snap[0].bytes_live, 0);
		assert_eq!(snap[0].peak_bytes, 640);
	}

	#[test]
	fn handle_table_three_level_access_mask_and_duplicate() {
		let mut tbl = FastHandleTable::new();
		const TYPE_FILE: u32 = 1;
		const TYPE_EVENT: u32 = 2;
		const GENERIC_READ: u32 = 0x8000_0000;
		const GENERIC_WRITE: u32 = 0x4000_0000;

		let h1 = tbl
			.ob_create_handle(0x1000, TYPE_FILE, GENERIC_READ, OBJ_INHERIT)
			.unwrap();
		assert_eq!(h1, 4);
		assert!(!FastHandleTable::is_kernel_handle(h1));

		// Valid read reference succeeds.
		let r = tbl
			.ob_reference_object_by_handle(h1, GENERIC_READ, Some(TYPE_FILE), false)
			.unwrap();
		assert_eq!(r.object_id, 0x1000);
		assert_eq!(r.ref_count, 2);

		// Missing write access fails with STATUS_ACCESS_DENIED.
		assert_eq!(
			tbl.ob_reference_object_by_handle(h1, GENERIC_WRITE, Some(TYPE_FILE), false),
			Err(STATUS_ACCESS_DENIED)
		);

		// Wrong object type fails with STATUS_OBJECT_TYPE_MISMATCH.
		assert_eq!(
			tbl.ob_reference_object_by_handle(h1, GENERIC_READ, Some(TYPE_EVENT), false),
			Err(STATUS_OBJECT_TYPE_MISMATCH)
		);

		// Duplicate with DUPLICATE_SAME_ACCESS + DUPLICATE_CLOSE_SOURCE.
		let h2 = tbl
			.ob_duplicate_object(
				h1,
				0,
				OBJ_PROTECT_CLOSE,
				DUPLICATE_SAME_ACCESS | DUPLICATE_CLOSE_SOURCE,
				false,
			)
			.unwrap();
		assert_ne!(h1, h2);
		assert_eq!(
			tbl.ob_reference_object_by_handle(h1, GENERIC_READ, None, false),
			Err(STATUS_INVALID_HANDLE)
		);

		// Protected handle refuses close.
		assert_eq!(
			tbl.ob_close_handle(h2, false),
			Err(STATUS_HANDLE_NOT_CLOSABLE)
		);

		// Stress level-1 / level-2 boundary (allocate > 70 handles to cross leaf tables).
		let mut created = alloc::vec::Vec::new();
		for i in 0..80u64 {
			let h = tbl
				.ob_create_handle(0x2000 + i, TYPE_EVENT, GENERIC_READ, 0)
				.unwrap();
			created.push(h);
		}
		assert_eq!(tbl.user_handle_count(), 81);
		for h in created {
			tbl.ob_close_handle(h, false).unwrap();
		}
		assert_eq!(tbl.user_handle_count(), 1);
	}

	#[test]
	fn handle_table_kernel_handle_bit_and_inheritance() {
		let mut tbl = FastHandleTable::new();
		let kh = tbl
			.ob_create_handle(0xDEAD_BEEF, 7, 0x001F_0003, OBJ_KERNEL_HANDLE)
			.unwrap();
		assert!(FastHandleTable::is_kernel_handle(kh));
		assert_eq!(kh & KERNEL_HANDLE_MASK, KERNEL_HANDLE_MASK);

		// User mode cannot reference or close a kernel handle.
		assert_eq!(
			tbl.ob_reference_object_by_handle(kh, 0x1, None, false),
			Err(STATUS_INVALID_HANDLE)
		);
		assert_eq!(tbl.ob_close_handle(kh, false), Err(STATUS_INVALID_HANDLE));

		// Kernel mode succeeds.
		let kref = tbl
			.ob_reference_object_by_handle(kh, 0x1, Some(7), true)
			.unwrap();
		assert_eq!(kref.object_id, 0xDEAD_BEEF);

		// Inheritance copies only OBJ_INHERIT user handles, never kernel handles.
		let inh = tbl.ob_create_handle(0xAAA1, 1, 0xFF, OBJ_INHERIT).unwrap();
		let _priv_h = tbl.ob_create_handle(0xAAA2, 1, 0xFF, 0).unwrap();

		let child = tbl.fork_inheritable_table().unwrap();
		assert_eq!(child.user_handle_count(), 1);
		assert_eq!(child.kernel_handle_count(), 0);
		let inherited_list = tbl.collect_inheritable_handles();
		assert_eq!(inherited_list.len(), 1);
		assert_eq!(inherited_list[0].0, inh);

		tbl.ob_close_handle(kh, true).unwrap();
		assert_eq!(tbl.kernel_handle_count(), 0);
	}

	#[test]
	fn mdl_zero_copy_lock_map_pin_and_unlock() {
		let mut mdl_acc = MdlAccelerator::new();
		// Unaligned buffer spanning 3 pages (offset 0x800, length 0x2000 -> pages 0, 1, 2).
		let va = 0x0000_0001_0000_0800u64;
		let id1 = mdl_acc.io_allocate_mdl(va, 0x2000).unwrap();
		let id2 = mdl_acc.io_allocate_mdl(va, 0x1000).unwrap();

		// Contiguous physical mapping for id1.
		let pfns1 = mdl_acc
			.mm_probe_and_lock_pages(id1, LockOperation::IoWriteAccess, |page_va| {
				Some(0x500 + ((page_va - 0x0000_0001_0000_0000) >> MDL_PAGE_SHIFT))
			})
			.unwrap()
			.to_vec();
		assert_eq!(pfns1, vec![0x500, 0x501, 0x502]);
		assert_eq!(mdl_acc.pfn_pin_count(0x500), 1);

		// Overlapping MDL bumps pin count on shared PFNs.
		mdl_acc
			.mm_probe_and_lock_pages(id2, LockOperation::IoReadAccess, |page_va| {
				Some(0x500 + ((page_va - 0x0000_0001_0000_0000) >> MDL_PAGE_SHIFT))
			})
			.unwrap();
		assert_eq!(mdl_acc.pfn_pin_count(0x500), 2);
		assert_eq!(mdl_acc.pfn_pin_count(0x501), 2);
		assert_eq!(mdl_acc.pfn_pin_count(0x502), 1);

		// Zero-copy system VA mapping is idempotent and preserves byte offset.
		let sys_va = mdl_acc.mm_get_system_address_for_mdl_safe(id1).unwrap();
		assert_eq!(sys_va & 0xFFF, 0x800);
		assert_eq!(
			mdl_acc.mm_get_system_address_for_mdl_safe(id1).unwrap(),
			sys_va
		);

		// Unmapped page triggers STATUS_ACCESS_VIOLATION without leaking pins.
		let id_bad = mdl_acc.io_allocate_mdl(0x2000, 0x2000).unwrap();
		assert_eq!(
			mdl_acc.mm_probe_and_lock_pages(id_bad, LockOperation::IoReadAccess, |_| None),
			Err(STATUS_ACCESS_VIOLATION)
		);
		mdl_acc.io_free_mdl(id_bad).unwrap();

		// Unpin and free both MDLs; all PFN pin counts return to 0.
		mdl_acc.mm_unlock_pages(id1).unwrap();
		assert_eq!(mdl_acc.pfn_pin_count(0x500), 1);
		assert_eq!(mdl_acc.pfn_pin_count(0x502), 0);
		mdl_acc.io_free_mdl(id1).unwrap();
		mdl_acc.io_free_mdl(id2).unwrap();
		assert_eq!(mdl_acc.pfn_pin_count(0x500), 0);
		assert_eq!(mdl_acc.pfn_pin_count(0x501), 0);
	}

	#[test]
	fn fast_clock_tsc_direct_and_kuser_shared_data_sync() {
		let tsc_hz = 2_000_000_000u64; // 2 GHz
		let boot_tsc = 1_000_000_000u64;
		let boot_ft = NtFastKernel::DEFAULT_BOOT_FILETIME;
		let mut clock = FastKernelClock::new(tsc_hz, boot_tsc, boot_ft);

		// Advance by 2.5 seconds = 5_000_000_000 TSC cycles.
		let now_tsc = boot_tsc + 5_000_000_000;
		let (qpc, freq) = clock.ke_query_performance_counter(now_tsc);
		assert_eq!(qpc, 5_000_000_000);
		assert_eq!(freq, 2_000_000_000);

		let intr = clock.ke_query_interrupt_time_precise(now_tsc);
		assert_eq!(intr, 25_000_000); // 2.5s in 100ns units

		let sys = clock.ke_query_system_time_precise(now_tsc);
		assert_eq!(sys, boot_ft + 25_000_000);

		let view = clock.publish_to_kuser_shared_data(now_tsc);
		assert!(view.interrupt_time.is_consistent());
		assert!(view.system_time.is_consistent());
		assert!(view.tick_count.is_consistent());
		assert_eq!(view.interrupt_time.to_i64(), 25_000_000);
		assert_eq!(view.tick_count.to_i64(), 2500);
		assert_eq!(view.tick_count_low_deprecated, 2500);
		assert_eq!(view.qpc_bypass_enabled, 0x01);

		// Serialize into a 4 KiB KUSER_SHARED_DATA page and verify raw offsets.
		let mut page = vec![0u8; 4096];
		clock.serialize_kuser_time_fields(&mut page).unwrap();
		let tick_low = u32::from_le_bytes(page[0..4].try_into().unwrap());
		assert_eq!(tick_low, 2500);
		assert_eq!(page[KUSD_OFF_QPC_BYPASS_ENABLED], 0x01);
	}

	#[test]
	fn cm_registry_cache_case_insensitive_hit_and_dirty_invalidation() {
		let mut cache = CmRegistryCache::new();
		let ccs_svc = r"HKLM\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters";
		let ccs_ctrl = r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager";
		let desktop = r"HKCU\Control Panel\Desktop";

		assert!(CmRegistryCache::is_hot_boot_path(ccs_svc));
		assert!(CmRegistryCache::is_hot_boot_path(desktop));
		assert!(!CmRegistryCache::is_hot_boot_path(r"HKLM\SOFTWARE\Other"));

		cache.insert(ccs_svc, "EnablePMTUDiscovery", CmCacheValue::Dword(1));
		cache.insert(ccs_ctrl, "BootExecute", CmCacheValue::Sz("autocheck autochk *".to_string()));
		cache.insert(desktop, "Wallpaper", CmCacheValue::Sz(r"C:\Windows\Web\Wallpaper.bmp".to_string()));
		cache.insert(desktop, "MissingKey", CmCacheValue::NotFound);

		// Case-insensitive and forward-slash normalized lookup hits in O(1).
		assert_eq!(
			cache.get("hklm/system/currentcontrolset/services/tcpip/parameters/", "enablepmtudiscovery"),
			Some(&CmCacheValue::Dword(1))
		);
		assert_eq!(
			cache.get(r"\HKCU\control panel\desktop", "WALLPAPER"),
			Some(&CmCacheValue::Sz(r"C:\Windows\Web\Wallpaper.bmp".to_string()))
		);
		assert_eq!(
			cache.get(desktop, "missingkey"),
			Some(&CmCacheValue::NotFound)
		);
		assert_eq!(cache.stats().hits, 3);

		// Single-value dirty invalidation.
		assert!(cache.invalidate_value(desktop, "wallpaper"));
		assert_eq!(cache.get(desktop, "Wallpaper"), None);
		assert_eq!(cache.stats().misses, 1);

		// Subtree dirty invalidation removes all keys under CurrentControlSet,
		// leaving HKCU\Control Panel\Desktop untouched.
		let evicted = cache.invalidate_subtree(r"hklm\system\currentcontrolset");
		assert_eq!(evicted, 2);
		assert_eq!(cache.get(ccs_svc, "EnablePMTUDiscovery"), None);
		assert_eq!(cache.get(ccs_ctrl, "BootExecute"), None);
		assert_eq!(cache.get(desktop, "MissingKey"), Some(&CmCacheValue::NotFound));
	}

	#[test]
	fn nt_fast_kernel_facade_end_to_end() {
		let mut k = NtFastKernel::default_boot();

		// 1. Allocate pool buffer and register as a kernel handle.
		let buf = k
			.pool
			.ex_allocate_pool2(POOL_FLAG_NON_PAGED, 256, make_pool_tag(b"Fast"))
			.unwrap();
		let kh = k
			.handles
			.ob_create_handle(buf, 42, 0x001F_0000, OBJ_KERNEL_HANDLE)
			.unwrap();
		assert!(FastHandleTable::is_kernel_handle(kh));

		// 2. Lock an MDL covering a user buffer and obtain zero-copy system VA.
		let mdl_id = k.mdl.io_allocate_mdl(0x4000, 0x1000).unwrap();
		k.mdl
			.mm_probe_and_lock_pages(mdl_id, LockOperation::IoReadAccess, |_| Some(0x123))
			.unwrap();
		let sys_va = k.mdl.mm_get_system_address_for_mdl_safe(mdl_id).unwrap();
		assert_ne!(sys_va, 0);

		// 3. Advance clock by 1 second (3 GHz) and verify KUSER_SHARED_DATA.
		let view = k.sync_clock(NtFastKernel::DEFAULT_TSC_HZ);
		assert_eq!(view.tick_count.to_i64(), 1000);

		// 4. Cache and read a hot boot registry value.
		k.reg_cache.insert(
			r"HKLM\SYSTEM\CurrentControlSet\Control",
			"SystemStartOptions",
			CmCacheValue::Sz("NOEXECUTE=OPTIN".to_string()),
		);
		assert_eq!(
			k.reg_cache.get(r"hklm\system\currentcontrolset\control", "systemstartoptions"),
			Some(&CmCacheValue::Sz("NOEXECUTE=OPTIN".to_string()))
		);

		// Clean up.
		k.mdl.mm_unlock_pages(mdl_id).unwrap();
		k.mdl.io_free_mdl(mdl_id).unwrap();
		k.handles.ob_close_handle(kh, true).unwrap();
		k.pool
			.ex_free_pool_with_tag(buf, make_pool_tag(b"Fast"))
			.unwrap();
		assert_eq!(k.pool.stats().live_bytes, 0);
	}
}
