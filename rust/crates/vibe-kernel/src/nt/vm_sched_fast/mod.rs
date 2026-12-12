//! NT Kernel Virtual Memory VAD Tree & 32-Level Priority Scheduler / DPC / APC Fast Path
//! (`#![no_std]` + `alloc`, zero external dependencies):
//! - O(log n) `BTreeMap`-backed `VadTree` (`MMVAD`) with 64 KiB allocation granularity,
//!   4 KiB page granularity, bottom-up and `MEM_TOP_DOWN` search, exact partial splits for
//!   `NtProtectVirtualMemory` / `NtFreeVirtualMemory`, and `NtQueryVirtualMemory`
//!   (`MemoryBasicInformation`).
//! - O(1) 32-level NT Ready Queue `FastScheduler` (`ready_summary` with
//!   `31 - ready_summary.leading_zeros()`), dynamic I/O and UI foreground priority boost
//!   with per-quantum decay, SMP CPU affinity masks, and preemption.
//! - `DpcQueue` (`Low`/`Medium`/`High` importance, `DISPATCH_LEVEL` retirement) and
//!   `ApcState` (special kernel, normal kernel, and user-mode APC delivery at `APC_LEVEL`).

pub mod sched_dpc_apc;
pub mod vad_tree;

pub use sched_dpc_apc::{
	APC_LEVEL, ApcDeliveryRecord, ApcMode, ApcState, CpuSchedState, DEFAULT_QUANTUM_RESET,
	DISPATCH_LEVEL, DpcDeliveryRecord, DpcImportance, DpcQueue, FastScheduler, HIGH_LEVEL,
	HIGH_PRIORITY, IO_DISK_INCREMENT, IO_KEYBOARD_INCREMENT, IO_NETWORK_INCREMENT,
	IO_NO_INCREMENT, IO_SOUND_INCREMENT, KApc, KDpc, KThread, KThreadState, LOW_PRIORITY,
	LOW_REALTIME_PRIORITY, MAX_CPUS, MAX_DYNAMIC_PRIORITY, NUM_PRIORITIES, PASSIVE_LEVEL,
	UI_FOREGROUND_INCREMENT, ke_initialize_apc, ke_initialize_dpc,
};
pub use vad_tree::{
	ALLOC_GRANULARITY, DEFAULT_USER_MAX_VA, DEFAULT_USER_MAX_VA_32, DEFAULT_USER_MIN_VA,
	MEM_COMMIT, MEM_DECOMMIT, MEM_FREE, MEM_IMAGE, MEM_MAPPED, MEM_PRIVATE, MEM_RELEASE,
	MEM_RESERVE, MEM_RESET, MEM_TOP_DOWN, MemoryBasicInformation, MmVad, PAGE_EXECUTE,
	PAGE_EXECUTE_READ, PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY, PAGE_GUARD, PAGE_NOACCESS,
	PAGE_NOCACHE, PAGE_READONLY, PAGE_READWRITE, PAGE_SHIFT, PAGE_SIZE, PAGE_WRITECOMBINE,
	PAGE_WRITECOPY, STATUS_FREE_VM_NOT_AT_BASE, STATUS_INVALID_PAGE_PROTECTION,
	STATUS_MEMORY_NOT_ALLOCATED, STATUS_NOT_COMMITTED, VadState, VadTree, VadTreeStats, VadType,
	align_down, align_up, is_valid_page_protection,
};

/// Unified facade pairing the O(log n) VAD tree with the O(1) 32-level scheduler, DPC, and APC fast path.
#[derive(Debug, Clone)]
pub struct NtVmSchedFast {
	pub vad: VadTree,
	pub sched: FastScheduler,
}

impl NtVmSchedFast {
	/// Default SMP logical CPU count for `default_smp`.
	pub const DEFAULT_SMP_CPUS: u8 = 4;

	/// Creates a new `NtVmSchedFast` instance with `cpu_count` CPUs and the 64-bit user VAD range.
	pub fn new(cpu_count: u8) -> Self {
		Self {
			vad: VadTree::new(),
			sched: FastScheduler::new(cpu_count),
		}
	}

	/// Creates a new `NtVmSchedFast` instance with 4 SMP CPUs.
	pub fn default_smp() -> Self {
		Self::new(Self::DEFAULT_SMP_CPUS)
	}

	/// Creates a new `NtVmSchedFast` instance with 32-bit user VA bounds and `cpu_count` CPUs.
	pub fn new_32bit(cpu_count: u8) -> Self {
		Self {
			vad: VadTree::new_32bit(),
			sched: FastScheduler::new(cpu_count),
		}
	}
}

impl Default for NtVmSchedFast {
	fn default() -> Self {
		Self::default_smp()
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::nt::status::{
		STATUS_CONFLICTING_ADDRESSES, STATUS_INVALID_PARAMETER, STATUS_NO_MEMORY,
	};
	use alloc::vec;

	#[test]
	fn vad_insert_find_and_overlap_rejection() {
		let mut tree = VadTree::new_32bit();

		let vad1 = MmVad::new(
			0x100,
			0x10F,
			0x0010_0000,
			PAGE_READWRITE,
			PAGE_READWRITE,
			VadState::Committed,
			VadType::Private,
		);
		tree.mi_insert_vad(vad1).expect("insert vad1");

		// O(log n) lookup hits start, middle, and end pages, and misses outside.
		assert_eq!(tree.mi_find_vad(0x0010_0000).unwrap().starting_vpn, 0x100);
		assert_eq!(tree.mi_find_vad(0x0010_7ABC).unwrap().starting_vpn, 0x100);
		assert_eq!(tree.mi_find_vad(0x0010_FFFF).unwrap().starting_vpn, 0x100);
		assert!(tree.mi_find_vad(0x000F_FFFF).is_none());
		assert!(tree.mi_find_vad(0x0011_0000).is_none());

		// Overlapping VAD must be rejected with STATUS_CONFLICTING_ADDRESSES.
		let overlap = MmVad::new(
			0x108,
			0x118,
			0x0010_8000,
			PAGE_READWRITE,
			PAGE_READWRITE,
			VadState::Committed,
			VadType::Private,
		);
		assert_eq!(tree.mi_insert_vad(overlap), Err(STATUS_CONFLICTING_ADDRESSES));

		// Adjacent non-overlapping VAD succeeds.
		let vad2 = MmVad::new(
			0x110,
			0x11F,
			0x0011_0000,
			PAGE_READONLY,
			PAGE_READONLY,
			VadState::Reserved,
			VadType::Mapped,
		);
		tree.mi_insert_vad(vad2).expect("insert vad2");
		assert_eq!(tree.stats().vad_count, 2);
		assert_eq!(tree.stats().committed_pages, 16);
		assert_eq!(tree.stats().reserved_pages, 16);

		// Delete vad1 and verify accounting.
		let deleted = tree.mi_delete_vad(0x100).expect("delete vad1");
		assert_eq!(deleted.page_count(), 16);
		assert!(tree.mi_find_vad(0x0010_0000).is_none());
		assert_eq!(tree.stats().committed_pages, 0);
		assert_eq!(tree.stats().reserved_pages, 16);
	}

	#[test]
	fn vad_bottom_up_and_top_down_64k_allocation() {
		// Small bounded address space: 0x0001_0000 ..= 0x000F_FFFF (15 * 64 KiB).
		let mut tree = VadTree::with_bounds(0x0001_0000, 0x000F_FFFF);

		// Bottom-up 1-page allocation must land at 64 KiB-aligned 0x0001_0000, size 4 KiB.
		let (b1, s1) = tree
			.nt_allocate_virtual_memory(None, 0x1000, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE)
			.unwrap();
		assert_eq!(b1, 0x0001_0000);
		assert_eq!(s1, 0x1000);

		// Second bottom-up allocation advances to the next 64 KiB boundary (0x0002_0000).
		let (b2, s2) = tree
			.nt_allocate_virtual_memory(None, 0x3000, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE)
			.unwrap();
		assert_eq!(b2, 0x0002_0000);
		assert_eq!(s2, 0x3000);

		// MEM_TOP_DOWN allocation picks highest 64 KiB-aligned base fitting 0x1_0000 bytes.
		let (t1, ts1) = tree
			.nt_allocate_virtual_memory(
				None,
				0x1_0000,
				MEM_RESERVE | MEM_COMMIT | MEM_TOP_DOWN,
				PAGE_READWRITE,
			)
			.unwrap();
		assert_eq!(t1, 0x000F_0000);
		assert_eq!(ts1, 0x1_0000);
		assert_eq!(t1 % ALLOC_GRANULARITY, 0);

		// Second MEM_TOP_DOWN allocation lands right below t1 at 0x000E_0000.
		let (t2, ts2) = tree
			.nt_allocate_virtual_memory(
				None,
				0x2000,
				MEM_RESERVE | MEM_COMMIT | MEM_TOP_DOWN,
				PAGE_READONLY,
			)
			.unwrap();
		assert_eq!(t2, 0x000E_0000);
		assert_eq!(ts2, 0x2000);
		assert_eq!(t2 % ALLOC_GRANULARITY, 0);

		// Requesting more than the remaining address space returns STATUS_NO_MEMORY.
		assert_eq!(
			tree.nt_allocate_virtual_memory(
				None,
				0x0020_0000,
				MEM_RESERVE | MEM_COMMIT,
				PAGE_READWRITE
			),
			Err(STATUS_NO_MEMORY)
		);
	}

	#[test]
	fn vad_exact_split_protect_decommit_and_release() {
		let mut tree = VadTree::new_32bit();

		// Allocate 64 KiB (16 pages) committed RW.
		let (base, size) = tree
			.nt_allocate_virtual_memory(None, 0x1_0000, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE)
			.unwrap();
		assert_eq!(size, 0x1_0000);
		assert_eq!(tree.len(), 1);

		// Partial VirtualProtect on middle 4 pages [base+0x4000, base+0x8000) -> PAGE_EXECUTE_READ.
		// This must split the single VAD into 3 VADs: [0..4), [4..8), [8..16).
		let (p_base, p_size, old_prot) = tree
			.nt_protect_virtual_memory(base + 0x4000, 0x4000, PAGE_EXECUTE_READ)
			.unwrap();
		assert_eq!(p_base, base + 0x4000);
		assert_eq!(p_size, 0x4000);
		assert_eq!(old_prot, PAGE_READWRITE);
		assert_eq!(tree.len(), 3);
		assert_eq!(tree.stats().splits, 2);

		// Query each of the 3 regions via NtQueryVirtualMemory(MemoryBasicInformation).
		let mbi_head = tree.nt_query_virtual_memory(base).unwrap();
		assert_eq!(mbi_head.base_address, base);
		assert_eq!(mbi_head.allocation_base, base);
		assert_eq!(mbi_head.allocation_protect, PAGE_READWRITE);
		assert_eq!(mbi_head.region_size, 0x4000);
		assert_eq!(mbi_head.state, MEM_COMMIT);
		assert_eq!(mbi_head.protect, PAGE_READWRITE);
		assert_eq!(mbi_head.mem_type, MEM_PRIVATE);

		let mbi_mid = tree.nt_query_virtual_memory(base + 0x4000).unwrap();
		assert_eq!(mbi_mid.allocation_base, base);
		assert_eq!(mbi_mid.allocation_protect, PAGE_READWRITE);
		assert_eq!(mbi_mid.region_size, 0x4000);
		assert_eq!(mbi_mid.protect, PAGE_EXECUTE_READ);

		let mbi_tail = tree.nt_query_virtual_memory(base + 0x8000).unwrap();
		assert_eq!(mbi_tail.region_size, 0x8000);
		assert_eq!(mbi_tail.protect, PAGE_READWRITE);

		// Partial MEM_DECOMMIT of 2 pages inside tail [base+0xA000, base+0xC000).
		let (d_base, d_size) = tree
			.nt_free_virtual_memory(base + 0xA000, 0x2000, MEM_DECOMMIT)
			.unwrap();
		assert_eq!(d_base, base + 0xA000);
		assert_eq!(d_size, 0x2000);
		assert_eq!(tree.stats().committed_pages, 14);
		assert_eq!(tree.stats().reserved_pages, 2);

		let mbi_decomm = tree.nt_query_virtual_memory(base + 0xA000).unwrap();
		assert_eq!(mbi_decomm.state, MEM_RESERVE);
		assert_eq!(mbi_decomm.region_size, 0x2000);
		assert_eq!(mbi_decomm.allocation_base, base);

		// Protecting uncommitted pages fails with STATUS_NOT_COMMITTED.
		assert_eq!(
			tree.nt_protect_virtual_memory(base + 0xA000, 0x2000, PAGE_READONLY),
			Err(STATUS_NOT_COMMITTED)
		);

		// Re-committing the 2 pages with PAGE_READWRITE coalesces them back into the tail VAD.
		tree.nt_allocate_virtual_memory(Some(base + 0xA000), 0x2000, MEM_COMMIT, PAGE_READWRITE)
			.unwrap();
		assert_eq!(tree.stats().committed_pages, 16);
		assert_eq!(tree.stats().reserved_pages, 0);
		assert_eq!(tree.len(), 3);

		// MEM_RELEASE from non-base fails with STATUS_FREE_VM_NOT_AT_BASE.
		assert_eq!(
			tree.nt_free_virtual_memory(base + 0x4000, 0, MEM_RELEASE),
			Err(STATUS_FREE_VM_NOT_AT_BASE)
		);

		// MEM_RELEASE from allocation_base with size 0 removes all 3 split fragments.
		let (r_base, r_size) = tree.nt_free_virtual_memory(base, 0, MEM_RELEASE).unwrap();
		assert_eq!(r_base, base);
		assert_eq!(r_size, 0x1_0000);
		assert!(tree.is_empty());

		let mbi_free = tree.nt_query_virtual_memory(base).unwrap();
		assert_eq!(mbi_free.state, MEM_FREE);
		assert_eq!(mbi_free.mem_type, 0);
	}

	#[test]
	fn sched_o1_32_level_priority_bitmap_and_preemption() {
		let mut sched = FastScheduler::new(2);

		// Create threads across dynamic and realtime priority levels 0..=31.
		sched.create_thread(1, 0, 0).unwrap();
		sched.create_thread(2, 8, 0).unwrap();
		sched.create_thread(3, 8, 0).unwrap();
		sched.create_thread(4, 24, 0).unwrap();
		sched.create_thread(5, 31, 0).unwrap();

		sched.ke_ready_thread(1).unwrap();
		sched.ke_ready_thread(2).unwrap();
		sched.ke_ready_thread(3).unwrap();
		assert_eq!(sched.highest_ready_priority(), Some(8));
		assert_eq!(sched.ready_summary(), (1 << 0) | (1 << 8));

		// CPU 0 picks priority 8 FIFO: thread 2 first.
		assert_eq!(sched.ki_swap_thread(0).unwrap(), Some(2));
		// CPU 1 picks remaining priority 8 thread 3.
		assert_eq!(sched.ki_swap_thread(1).unwrap(), Some(3));
		assert_eq!(sched.highest_ready_priority(), Some(0));

		// Readying realtime thread 4 (prio 24) must signal preemption.
		assert!(sched.ke_ready_thread(4).unwrap());
		assert_eq!(sched.highest_ready_priority(), Some(24));

		// Readying priority 31 thread 5 raises highest_ready_priority to 31 via 31 - leading_zeros().
		assert!(sched.ke_ready_thread(5).unwrap());
		assert_eq!(sched.highest_ready_priority(), Some(31));

		// Swapping CPU 0 picks thread 5 (prio 31); preempted thread 2 returns to ready queue.
		assert_eq!(sched.ki_swap_thread(0).unwrap(), Some(5));
		assert_eq!(sched.thread(2).unwrap().state, KThreadState::Ready);
		assert_eq!(sched.highest_ready_priority(), Some(24));

		// Swapping CPU 1 picks thread 4 (prio 24).
		assert_eq!(sched.ki_swap_thread(1).unwrap(), Some(4));
		assert_eq!(sched.highest_ready_priority(), Some(8));
	}

	#[test]
	fn sched_priority_boost_decay_and_smp_affinity() {
		let mut sched = FastScheduler::new(4);

		// Dynamic thread (base 8) and realtime thread (base 20).
		sched.create_thread(10, 8, 0b1111).unwrap();
		sched.create_thread(20, 20, 0b1111).unwrap();
		// Thread 30 pinned strictly to CPU 2 (mask 0b0100).
		sched.create_thread(30, 15, 0b0100).unwrap();

		sched.ke_ready_thread(10).unwrap();
		sched.ke_ready_thread(30).unwrap();

		// CPU 0 must NOT pick thread 30 (prio 15) because its affinity is CPU 2 only;
		// CPU 0 skips prio 15 and picks thread 10 (prio 8).
		assert_eq!(sched.ki_swap_thread(0).unwrap(), Some(10));
		// CPU 2 picks thread 30.
		assert_eq!(sched.ki_swap_thread(2).unwrap(), Some(30));

		// Apply UI foreground / keyboard boost (+6 -> 14, clamped <= 15) to thread 10.
		let boosted = sched
			.ke_boost_priority_thread(10, IO_KEYBOARD_INCREMENT)
			.unwrap();
		assert_eq!(boosted, 14);
		assert_eq!(sched.thread(10).unwrap().priority_decrement, 6);

		// Huge boost on dynamic thread clamps at MAX_DYNAMIC_PRIORITY (15), never enters realtime.
		let clamped = sched.ke_boost_priority_thread(10, 20).unwrap();
		assert_eq!(clamped, MAX_DYNAMIC_PRIORITY);

		// Realtime thread (base 20) is never boosted.
		assert_eq!(sched.ke_boost_priority_thread(20, 6).unwrap(), 20);

		// Tick quantum through 7 expirations: priority decays 15 -> 14 -> ... -> 8 (base).
		for expected_prio in (8..15).rev() {
			assert!(sched.tick_quantum(0, DEFAULT_QUANTUM_RESET).unwrap());
			assert_eq!(sched.thread(10).unwrap().priority, expected_prio);
			sched.ki_quantum_end(0).unwrap();
		}
		// One more quantum expiry stays at base priority 8.
		assert!(sched.tick_quantum(0, DEFAULT_QUANTUM_RESET).unwrap());
		assert_eq!(sched.thread(10).unwrap().priority, 8);
		assert_eq!(sched.thread(10).unwrap().priority_decrement, 0);

		// Changing affinity of running thread 30 off CPU 2 marks CPU 2 preempt_pending.
		let old_aff = sched.ke_set_affinity_thread(30, 0b0010).unwrap();
		assert_eq!(old_aff, 0b0100);
		assert!(sched.cpu(2).unwrap().preempt_pending);

		// Zero / out-of-range affinity mask is rejected.
		assert_eq!(
			sched.ke_set_affinity_thread(30, 0b1_0000),
			Err(STATUS_INVALID_PARAMETER)
		);
	}

	#[test]
	fn dpc_importance_ordering_and_dispatch_level_retire() {
		let mut q = DpcQueue::new();
		let mut irql = PASSIVE_LEVEL;

		let d_low1 = ke_initialize_dpc(1, 0x1001, 0xA1, DpcImportance::Low);
		let d_med1 = ke_initialize_dpc(2, 0x1002, 0xA2, DpcImportance::Medium);
		let d_high1 = ke_initialize_dpc(3, 0x1003, 0xA3, DpcImportance::High);
		let d_low2 = ke_initialize_dpc(4, 0x1004, 0xA4, DpcImportance::Low);
		let d_high2 = ke_initialize_dpc(5, 0x1005, 0xA5, DpcImportance::High);
		let d_med2 = ke_initialize_dpc(6, 0x1006, 0xA6, DpcImportance::Medium);

		// Low importance alone does not immediately request a dispatch interrupt.
		assert!(q.ke_insert_queue_dpc(d_low1, 10, 20));
		assert!(!q.interrupt_requested());

		// Duplicate DPC id is rejected.
		let d_dup = ke_initialize_dpc(1, 0x1001, 0xA1, DpcImportance::Low);
		assert!(!q.ke_insert_queue_dpc(d_dup, 0, 0));

		assert!(q.ke_insert_queue_dpc(d_med1, 11, 21));
		assert!(q.interrupt_requested());
		assert!(q.ke_insert_queue_dpc(d_high1, 12, 22));
		assert!(q.ke_insert_queue_dpc(d_low2, 13, 23));
		assert!(q.ke_insert_queue_dpc(d_high2, 14, 24));
		assert!(q.ke_insert_queue_dpc(d_med2, 15, 25));

		let retired = q.ki_retire_dpc_list(&mut irql);
		assert_eq!(irql, PASSIVE_LEVEL);
		assert!(q.is_empty());
		assert!(!q.interrupt_requested());
		assert_eq!(q.retired_count(), 6);

		// Strict High -> Medium -> Low ordering, FIFO within each tier.
		let ids: alloc::vec::Vec<u64> = retired.iter().map(|r| r.dpc_id).collect();
		assert_eq!(ids, vec![3, 5, 2, 6, 1, 4]);
		assert!(retired.iter().all(|r| r.irql_at_delivery == DISPATCH_LEVEL));
	}

	#[test]
	fn apc_kernel_special_normal_and_user_delivery() {
		let mut apc_state = ApcState::new();
		let mut irql = PASSIVE_LEVEL;

		let user_apc = ke_initialize_apc(100, 7, ApcMode::UserMode, 0x5000, 0x6000, 0xAA);
		let norm_k_apc = ke_initialize_apc(101, 7, ApcMode::KernelMode, 0x5001, 0x6001, 0xBB);
		let spec_k_apc = ke_initialize_apc(102, 7, ApcMode::KernelMode, 0x5002, 0, 0xCC);

		assert!(apc_state.ke_insert_queue_apc(user_apc, 1, 2));
		assert!(apc_state.ke_insert_queue_apc(norm_k_apc, 3, 4));
		assert!(apc_state.ke_insert_queue_apc(spec_k_apc, 5, 6));
		assert!(apc_state.kernel_apc_pending);
		assert!(apc_state.user_apc_pending);

		// Inside a critical region (kernel_apc_disable < 0): only special kernel APC runs.
		apc_state.kernel_apc_disable = -1;
		let d1 = apc_state.ki_deliver_apc(ApcMode::KernelMode, &mut irql);
		assert_eq!(irql, PASSIVE_LEVEL);
		assert_eq!(d1.len(), 1);
		assert_eq!(d1[0].apc_id, 102);
		assert!(d1[0].is_special_kernel);
		assert_eq!(d1[0].irql_at_delivery, APC_LEVEL);
		assert_eq!(apc_state.pending_kernel_apcs(), 1);
		assert_eq!(apc_state.pending_user_apcs(), 1);

		// Leave critical region and deliver with KernelMode: normal kernel APC runs, user waits.
		apc_state.kernel_apc_disable = 0;
		let d2 = apc_state.ki_deliver_apc(ApcMode::KernelMode, &mut irql);
		assert_eq!(d2.len(), 1);
		assert_eq!(d2[0].apc_id, 101);
		assert!(!d2[0].is_special_kernel);
		assert!(!apc_state.kernel_apc_pending);
		assert_eq!(apc_state.pending_user_apcs(), 1);

		// Returning to UserMode delivers the pending user APC at APC_LEVEL.
		let d3 = apc_state.ki_deliver_apc(ApcMode::UserMode, &mut irql);
		assert_eq!(d3.len(), 1);
		assert_eq!(d3[0].apc_id, 100);
		assert_eq!(d3[0].mode, ApcMode::UserMode);
		assert_eq!(d3[0].irql_at_delivery, APC_LEVEL);
		assert!(!apc_state.user_apc_pending);
		assert_eq!(apc_state.delivered_count(), 3);
	}

	#[test]
	fn nt_vm_sched_fast_facade_end_to_end() {
		let mut fast = NtVmSchedFast::default_smp();

		// 1. Reserve a 256 KiB stack top-down, commit the top 16 KiB, and protect guard page.
		let (stack_base, stack_size) = fast
			.vad
			.nt_allocate_virtual_memory(None, 0x4_0000, MEM_RESERVE | MEM_TOP_DOWN, PAGE_READWRITE)
			.unwrap();
		assert_eq!(stack_size, 0x4_0000);
		assert_eq!(stack_base % ALLOC_GRANULARITY, 0);

		fast.vad
			.nt_allocate_virtual_memory(
				Some(stack_base + 0x3_C000),
				0x4000,
				MEM_COMMIT,
				PAGE_READWRITE,
			)
			.unwrap();
		fast.vad
			.nt_protect_virtual_memory(
				stack_base + 0x3_C000,
				0x1000,
				PAGE_READWRITE | PAGE_GUARD,
			)
			.unwrap();
		let guard_mbi = fast.vad.nt_query_virtual_memory(stack_base + 0x3_C000).unwrap();
		assert_eq!(guard_mbi.protect, PAGE_READWRITE | PAGE_GUARD);
		assert_eq!(guard_mbi.region_size, 0x1000);

		// 2. Schedule a worker thread on CPU 0, complete I/O via DPC + APC + priority boost.
		fast.sched.create_thread(42, 8, 0).unwrap();
		fast.sched.ke_ready_thread(42).unwrap();
		assert_eq!(fast.sched.ki_swap_thread(0).unwrap(), Some(42));

		let io_dpc = ke_initialize_dpc(1, 0xFFFF_8000_0001, 42, DpcImportance::High);
		assert!(fast.sched.ke_insert_queue_dpc(0, io_dpc, 0x100, 0).unwrap());
		let retired = fast.sched.ki_retire_dpc_list(0).unwrap();
		assert_eq!(retired.len(), 1);

		let io_apc = ke_initialize_apc(1, 42, ApcMode::KernelMode, 0xFFFF_8000_0002, 0, 0);
		assert!(fast.sched.ke_insert_queue_apc(42, io_apc, 0, 0).unwrap());
		let boosted = fast.sched.ke_boost_priority_thread(42, IO_DISK_INCREMENT).unwrap();
		assert_eq!(boosted, 9);

		let delivered = fast.sched.ki_deliver_apc(0, 42, ApcMode::KernelMode).unwrap();
		assert_eq!(delivered.len(), 1);
		assert!(delivered[0].is_special_kernel);

		// Clean up VM stack allocation.
		let (_, freed) = fast.vad.nt_free_virtual_memory(stack_base, 0, MEM_RELEASE).unwrap();
		assert_eq!(freed, 0x4_0000);
		assert!(fast.vad.is_empty());
	}
}
