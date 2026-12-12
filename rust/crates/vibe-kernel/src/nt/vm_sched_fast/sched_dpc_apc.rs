//! O(1) 32-Level NT Priority Scheduler, DPC Queue (`DISPATCH_LEVEL`), and APC State (`APC_LEVEL`)
//! (`#![no_std]` + `alloc`).
//!
//! Uses a 32-bit `ready_summary` bitmap where `31 - ready_summary.leading_zeros()` selects the
//! highest-priority non-empty ready queue in O(1) time.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec::Vec;

use crate::nt::status::{STATUS_INVALID_PARAMETER, STATUS_NOT_FOUND};

/// NT IRQL levels.
pub const PASSIVE_LEVEL: u8 = 0;
pub const APC_LEVEL: u8 = 1;
pub const DISPATCH_LEVEL: u8 = 2;
pub const HIGH_LEVEL: u8 = 15;

/// Number of NT thread priority levels (`0..=31`).
pub const NUM_PRIORITIES: usize = 32;
pub const LOW_PRIORITY: u8 = 0;
/// Boundary between dynamic (`0..=15`) and realtime (`16..=31`) priorities.
pub const LOW_REALTIME_PRIORITY: u8 = 16;
pub const MAX_DYNAMIC_PRIORITY: u8 = 15;
pub const HIGH_PRIORITY: u8 = 31;

/// Standard NT priority boost increments.
pub const IO_NO_INCREMENT: u8 = 0;
pub const IO_DISK_INCREMENT: u8 = 1;
pub const IO_NETWORK_INCREMENT: u8 = 2;
pub const IO_KEYBOARD_INCREMENT: u8 = 6;
pub const IO_SOUND_INCREMENT: u8 = 8;
pub const UI_FOREGROUND_INCREMENT: u8 = 2;

/// Default per-thread quantum units (matches NT client 3-tick quantum = 6 units).
pub const DEFAULT_QUANTUM_RESET: i16 = 6;
/// Maximum supported SMP logical CPUs (bitmask width of `u64`).
pub const MAX_CPUS: u8 = 64;

/// Scheduling state of a `KThread`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KThreadState {
	Initialized,
	Ready,
	Running,
	Waiting,
	Terminated,
}

// ============================================================================
// DPC Queue (DISPATCH_LEVEL)
// ============================================================================

/// NT DPC importance levels (`KDPC_IMPORTANCE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DpcImportance {
	Low,
	Medium,
	High,
}

/// Kernel Deferred Procedure Call object (`KDPC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KDpc {
	pub dpc_id: u64,
	pub importance: DpcImportance,
	pub target_cpu: Option<u8>,
	pub deferred_routine: u64,
	pub deferred_context: u64,
	pub system_arg1: u64,
	pub system_arg2: u64,
	pub inserted: bool,
}

/// Record produced when a DPC is retired at `DISPATCH_LEVEL`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DpcDeliveryRecord {
	pub dpc_id: u64,
	pub importance: DpcImportance,
	pub deferred_routine: u64,
	pub deferred_context: u64,
	pub system_arg1: u64,
	pub system_arg2: u64,
	pub irql_at_delivery: u8,
}

/// Initializes a `KDpc` object (`KeInitializeDpc` + `KeSetImportanceDpc`).
pub fn ke_initialize_dpc(
	dpc_id: u64,
	deferred_routine: u64,
	deferred_context: u64,
	importance: DpcImportance,
) -> KDpc {
	KDpc {
		dpc_id,
		importance,
		target_cpu: None,
		deferred_routine,
		deferred_context,
		system_arg1: 0,
		system_arg2: 0,
		inserted: false,
	}
}

/// Per-CPU DPC queue partitioned by `High`, `Medium`, and `Low` importance.
#[derive(Debug, Clone, Default)]
pub struct DpcQueue {
	high: VecDeque<KDpc>,
	medium: VecDeque<KDpc>,
	low: VecDeque<KDpc>,
	interrupt_requested: bool,
	retired_count: u64,
}

impl DpcQueue {
	/// Default threshold at which queued `Low` importance DPCs request a dispatch interrupt.
	pub const LOW_IMPORTANCE_THRESHOLD: usize = 4;

	/// Creates an empty DPC queue.
	pub fn new() -> Self {
		Self::default()
	}

	/// Convenience wrapper for `ke_initialize_dpc`.
	pub fn ke_initialize_dpc(
		dpc_id: u64,
		deferred_routine: u64,
		deferred_context: u64,
		importance: DpcImportance,
	) -> KDpc {
		ke_initialize_dpc(dpc_id, deferred_routine, deferred_context, importance)
	}

	/// Total number of pending DPCs across all importance tiers.
	#[inline]
	pub fn len(&self) -> usize {
		self.high.len() + self.medium.len() + self.low.len()
	}

	/// Returns true if no DPCs are pending.
	#[inline]
	pub fn is_empty(&self) -> bool {
		self.len() == 0
	}

	/// Returns true if a `DISPATCH_LEVEL` software interrupt is pending for this queue.
	#[inline]
	pub fn interrupt_requested(&self) -> bool {
		self.interrupt_requested
	}

	/// Total number of DPCs retired so far.
	#[inline]
	pub fn retired_count(&self) -> u64 {
		self.retired_count
	}

	fn contains_id(&self, dpc_id: u64) -> bool {
		self.high.iter().any(|d| d.dpc_id == dpc_id)
			|| self.medium.iter().any(|d| d.dpc_id == dpc_id)
			|| self.low.iter().any(|d| d.dpc_id == dpc_id)
	}

	/// Enqueues a DPC (`KeInsertQueueDpc`).
	///
	/// Returns `false` if a DPC with the same `dpc_id` is already queued (matching NT's
	/// `Dpc->Inserted` guard).
	pub fn ke_insert_queue_dpc(&mut self, mut dpc: KDpc, system_arg1: u64, system_arg2: u64) -> bool {
		if dpc.inserted || self.contains_id(dpc.dpc_id) {
			return false;
		}
		dpc.system_arg1 = system_arg1;
		dpc.system_arg2 = system_arg2;
		dpc.inserted = true;

		match dpc.importance {
			DpcImportance::High => {
				self.high.push_back(dpc);
				self.interrupt_requested = true;
			}
			DpcImportance::Medium => {
				self.medium.push_back(dpc);
				self.interrupt_requested = true;
			}
			DpcImportance::Low => {
				self.low.push_back(dpc);
				if self.low.len() >= Self::LOW_IMPORTANCE_THRESHOLD {
					self.interrupt_requested = true;
				}
			}
		}
		true
	}

	/// Drains and retires all queued DPCs in strict `High` -> `Medium` -> `Low` order
	/// while raising `current_irql` to `DISPATCH_LEVEL` (`KiRetireDpcList`).
	pub fn ki_retire_dpc_list(&mut self, current_irql: &mut u8) -> Vec<DpcDeliveryRecord> {
		let prev_irql = *current_irql;
		if *current_irql < DISPATCH_LEVEL {
			*current_irql = DISPATCH_LEVEL;
		}

		let mut retired = Vec::with_capacity(self.len());
		while let Some(dpc) = self
			.high
			.pop_front()
			.or_else(|| self.medium.pop_front())
			.or_else(|| self.low.pop_front())
		{
			retired.push(DpcDeliveryRecord {
				dpc_id: dpc.dpc_id,
				importance: dpc.importance,
				deferred_routine: dpc.deferred_routine,
				deferred_context: dpc.deferred_context,
				system_arg1: dpc.system_arg1,
				system_arg2: dpc.system_arg2,
				irql_at_delivery: *current_irql,
			});
			self.retired_count += 1;
		}

		self.interrupt_requested = false;
		*current_irql = prev_irql;
		retired
	}
}

// ============================================================================
// APC State (APC_LEVEL)
// ============================================================================

/// Execution mode of an Asynchronous Procedure Call (`KPROCESSOR_MODE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApcMode {
	KernelMode,
	UserMode,
}

/// Kernel Asynchronous Procedure Call object (`KAPC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KApc {
	pub apc_id: u64,
	pub thread_id: u64,
	pub mode: ApcMode,
	pub kernel_routine: u64,
	/// `0` denotes a Special Kernel APC (highest priority, bypasses `kernel_apc_disable`).
	pub normal_routine: u64,
	pub normal_context: u64,
	pub system_arg1: u64,
	pub system_arg2: u64,
	pub inserted: bool,
}

impl KApc {
	/// Returns true if this is a Special Kernel APC (`KernelMode` with `normal_routine == 0`).
	#[inline]
	pub const fn is_special_kernel(&self) -> bool {
		matches!(self.mode, ApcMode::KernelMode) && self.normal_routine == 0
	}
}

/// Record produced when an APC is delivered at `APC_LEVEL`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApcDeliveryRecord {
	pub apc_id: u64,
	pub thread_id: u64,
	pub mode: ApcMode,
	pub is_special_kernel: bool,
	pub kernel_routine: u64,
	pub normal_routine: u64,
	pub normal_context: u64,
	pub system_arg1: u64,
	pub system_arg2: u64,
	pub irql_at_delivery: u8,
}

/// Initializes a `KApc` object (`KeInitializeApc`).
pub fn ke_initialize_apc(
	apc_id: u64,
	thread_id: u64,
	mode: ApcMode,
	kernel_routine: u64,
	normal_routine: u64,
	normal_context: u64,
) -> KApc {
	KApc {
		apc_id,
		thread_id,
		mode,
		kernel_routine,
		normal_routine,
		normal_context,
		system_arg1: 0,
		system_arg2: 0,
		inserted: false,
	}
}

/// Per-thread NT `KAPC_STATE` holding kernel-mode (special + normal) and user-mode APC queues.
#[derive(Debug, Clone, Default)]
pub struct ApcState {
	special_kernel_apcs: VecDeque<KApc>,
	normal_kernel_apcs: VecDeque<KApc>,
	user_apcs: VecDeque<KApc>,
	pub kernel_apc_pending: bool,
	pub user_apc_pending: bool,
	/// Negative when inside a `KeEnterCriticalRegion` (blocks normal kernel APCs, not special).
	pub kernel_apc_disable: i16,
	/// Negative when inside a `KeEnterGuardedRegion` (blocks both special and normal kernel APCs).
	pub special_apc_disable: i16,
	delivered_count: u64,
}

impl ApcState {
	/// Creates an empty `ApcState`.
	pub fn new() -> Self {
		Self::default()
	}

	/// Convenience wrapper for `ke_initialize_apc`.
	pub fn ke_initialize_apc(
		apc_id: u64,
		thread_id: u64,
		mode: ApcMode,
		kernel_routine: u64,
		normal_routine: u64,
		normal_context: u64,
	) -> KApc {
		ke_initialize_apc(
			apc_id,
			thread_id,
			mode,
			kernel_routine,
			normal_routine,
			normal_context,
		)
	}

	/// Pending kernel APC count (special + normal).
	#[inline]
	pub fn pending_kernel_apcs(&self) -> usize {
		self.special_kernel_apcs.len() + self.normal_kernel_apcs.len()
	}

	/// Pending user-mode APC count.
	#[inline]
	pub fn pending_user_apcs(&self) -> usize {
		self.user_apcs.len()
	}

	/// Total APCs delivered on this thread.
	#[inline]
	pub fn delivered_count(&self) -> u64 {
		self.delivered_count
	}

	fn contains_id(&self, apc_id: u64) -> bool {
		self.special_kernel_apcs.iter().any(|a| a.apc_id == apc_id)
			|| self.normal_kernel_apcs.iter().any(|a| a.apc_id == apc_id)
			|| self.user_apcs.iter().any(|a| a.apc_id == apc_id)
	}

	/// Inserts an APC into the thread's kernel or user queue (`KeInsertQueueApc`).
	///
	/// Returns `false` if the APC is already inserted.
	pub fn ke_insert_queue_apc(&mut self, mut apc: KApc, system_arg1: u64, system_arg2: u64) -> bool {
		if apc.inserted || self.contains_id(apc.apc_id) {
			return false;
		}
		apc.system_arg1 = system_arg1;
		apc.system_arg2 = system_arg2;
		apc.inserted = true;

		match apc.mode {
			ApcMode::KernelMode => {
				if apc.is_special_kernel() {
					self.special_kernel_apcs.push_back(apc);
				} else {
					self.normal_kernel_apcs.push_back(apc);
				}
				self.kernel_apc_pending = true;
			}
			ApcMode::UserMode => {
				self.user_apcs.push_back(apc);
				self.user_apc_pending = true;
			}
		}
		true
	}

	/// Delivers pending APCs at `APC_LEVEL` (`KiDeliverApc`).
	///
	/// Order matches NT:
	/// 1. Special kernel APCs (unless `special_apc_disable != 0`).
	/// 2. Normal kernel APCs (unless `special_apc_disable != 0` or `kernel_apc_disable != 0`).
	/// 3. User-mode APCs when `previous_mode == ApcMode::UserMode` and `user_apc_pending`.
	pub fn ki_deliver_apc(
		&mut self,
		previous_mode: ApcMode,
		current_irql: &mut u8,
	) -> Vec<ApcDeliveryRecord> {
		let prev_irql = *current_irql;
		if *current_irql < APC_LEVEL {
			*current_irql = APC_LEVEL;
		}

		let mut delivered = Vec::new();

		if self.special_apc_disable == 0 {
			while let Some(apc) = self.special_kernel_apcs.pop_front() {
				delivered.push(ApcDeliveryRecord {
					apc_id: apc.apc_id,
					thread_id: apc.thread_id,
					mode: apc.mode,
					is_special_kernel: true,
					kernel_routine: apc.kernel_routine,
					normal_routine: apc.normal_routine,
					normal_context: apc.normal_context,
					system_arg1: apc.system_arg1,
					system_arg2: apc.system_arg2,
					irql_at_delivery: *current_irql,
				});
				self.delivered_count += 1;
			}

			if self.kernel_apc_disable == 0 {
				while let Some(apc) = self.normal_kernel_apcs.pop_front() {
					delivered.push(ApcDeliveryRecord {
						apc_id: apc.apc_id,
						thread_id: apc.thread_id,
						mode: apc.mode,
						is_special_kernel: false,
						kernel_routine: apc.kernel_routine,
						normal_routine: apc.normal_routine,
						normal_context: apc.normal_context,
						system_arg1: apc.system_arg1,
						system_arg2: apc.system_arg2,
						irql_at_delivery: *current_irql,
					});
					self.delivered_count += 1;
				}
			}
		}

		self.kernel_apc_pending =
			!self.special_kernel_apcs.is_empty() || !self.normal_kernel_apcs.is_empty();

		if previous_mode == ApcMode::UserMode && self.user_apc_pending {
			while let Some(apc) = self.user_apcs.pop_front() {
				delivered.push(ApcDeliveryRecord {
					apc_id: apc.apc_id,
					thread_id: apc.thread_id,
					mode: apc.mode,
					is_special_kernel: false,
					kernel_routine: apc.kernel_routine,
					normal_routine: apc.normal_routine,
					normal_context: apc.normal_context,
					system_arg1: apc.system_arg1,
					system_arg2: apc.system_arg2,
					irql_at_delivery: *current_irql,
				});
				self.delivered_count += 1;
			}
			self.user_apc_pending = !self.user_apcs.is_empty();
		}

		*current_irql = prev_irql;
		delivered
	}
}

// ============================================================================
// O(1) 32-Level Priority Scheduler
// ============================================================================

/// Kernel thread descriptor (`KTHREAD`) tracked by `FastScheduler`.
#[derive(Debug, Clone)]
pub struct KThread {
	pub tid: u64,
	pub base_priority: u8,
	pub priority: u8,
	pub priority_decrement: u8,
	pub quantum: i16,
	pub quantum_reset: i16,
	pub affinity: u64,
	pub ideal_processor: u8,
	pub current_cpu: Option<u8>,
	pub state: KThreadState,
	pub apc_state: ApcState,
	pub context_switches: u64,
}

impl KThread {
	pub fn new(tid: u64, base_priority: u8, affinity: u64) -> Self {
		let clamped = base_priority.min(HIGH_PRIORITY);
		Self {
			tid,
			base_priority: clamped,
			priority: clamped,
			priority_decrement: 0,
			quantum: DEFAULT_QUANTUM_RESET,
			quantum_reset: DEFAULT_QUANTUM_RESET,
			affinity,
			ideal_processor: 0,
			current_cpu: None,
			state: KThreadState::Initialized,
			apc_state: ApcState::new(),
			context_switches: 0,
		}
	}
}

/// Per-CPU scheduling state (`KPRCB` fast slice).
#[derive(Debug, Clone)]
pub struct CpuSchedState {
	pub cpu_id: u8,
	pub current_thread: Option<u64>,
	pub irql: u8,
	pub dpc_queue: DpcQueue,
	pub preempt_pending: bool,
	pub context_switches: u64,
}

impl CpuSchedState {
	pub fn new(cpu_id: u8) -> Self {
		Self {
			cpu_id,
			current_thread: None,
			irql: PASSIVE_LEVEL,
			dpc_queue: DpcQueue::new(),
			preempt_pending: false,
			context_switches: 0,
		}
	}
}

/// O(1) 32-level NT Ready Queue scheduler with SMP affinity, boost decay, DPCs, and APCs.
#[derive(Debug, Clone)]
pub struct FastScheduler {
	/// Bit `p` is set iff `ready_queues[p]` is non-empty.
	ready_summary: u32,
	ready_queues: [VecDeque<u64>; NUM_PRIORITIES],
	threads: BTreeMap<u64, KThread>,
	cpus: Vec<CpuSchedState>,
	active_cpu_mask: u64,
}

impl FastScheduler {
	/// Creates a new scheduler with `cpu_count` logical CPUs (`1..=64`).
	pub fn new(cpu_count: u8) -> Self {
		let count = cpu_count.clamp(1, MAX_CPUS);
		let active_cpu_mask = if count >= 64 {
			u64::MAX
		} else {
			(1u64 << count) - 1
		};
		let mut cpus = Vec::with_capacity(count as usize);
		for id in 0..count {
			cpus.push(CpuSchedState::new(id));
		}
		Self {
			ready_summary: 0,
			ready_queues: core::array::from_fn(|_| VecDeque::new()),
			threads: BTreeMap::new(),
			cpus,
			active_cpu_mask,
		}
	}

	/// Returns the 32-bit ready summary bitmap.
	#[inline]
	pub const fn ready_summary(&self) -> u32 {
		self.ready_summary
	}

	/// O(1) highest-priority ready level using `31 - ready_summary.leading_zeros()`.
	#[inline]
	pub const fn highest_ready_priority(&self) -> Option<u8> {
		if self.ready_summary == 0 {
			None
		} else {
			Some((31 - self.ready_summary.leading_zeros()) as u8)
		}
	}

	/// Returns the number of configured SMP CPUs.
	#[inline]
	pub fn cpu_count(&self) -> u8 {
		self.cpus.len() as u8
	}

	/// Returns the active CPU bitmask.
	#[inline]
	pub const fn active_cpu_mask(&self) -> u64 {
		self.active_cpu_mask
	}

	/// Looks up a thread by ID.
	#[inline]
	pub fn thread(&self, tid: u64) -> Option<&KThread> {
		self.threads.get(&tid)
	}

	/// Mutably looks up a thread by ID.
	#[inline]
	pub fn thread_mut(&mut self, tid: u64) -> Option<&mut KThread> {
		self.threads.get_mut(&tid)
	}

	/// Looks up a CPU scheduling slot.
	#[inline]
	pub fn cpu(&self, cpu_id: u8) -> Option<&CpuSchedState> {
		self.cpus.get(cpu_id as usize)
	}

	/// Mutably looks up a CPU scheduling slot.
	#[inline]
	pub fn cpu_mut(&mut self, cpu_id: u8) -> Option<&mut CpuSchedState> {
		self.cpus.get_mut(cpu_id as usize)
	}

	/// Registers a new thread in `Initialized` state.
	pub fn create_thread(
		&mut self,
		tid: u64,
		base_priority: u8,
		affinity: u64,
	) -> Result<(), u32> {
		if base_priority > HIGH_PRIORITY {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let eff_affinity = if affinity == 0 {
			self.active_cpu_mask
		} else {
			affinity & self.active_cpu_mask
		};
		if eff_affinity == 0 || self.threads.contains_key(&tid) {
			return Err(STATUS_INVALID_PARAMETER);
		}
		self.threads
			.insert(tid, KThread::new(tid, base_priority, eff_affinity));
		Ok(())
	}

	#[inline]
	fn push_ready_back(&mut self, prio: u8, tid: u64) {
		let idx = prio as usize;
		self.ready_queues[idx].push_back(tid);
		self.ready_summary |= 1u32 << prio;
	}

	#[inline]
	fn push_ready_front(&mut self, prio: u8, tid: u64) {
		let idx = prio as usize;
		self.ready_queues[idx].push_front(tid);
		self.ready_summary |= 1u32 << prio;
	}

	fn remove_from_ready(&mut self, prio: u8, tid: u64) -> bool {
		let idx = prio as usize;
		if let Some(pos) = self.ready_queues[idx].iter().position(|&t| t == tid) {
			self.ready_queues[idx].remove(pos);
			if self.ready_queues[idx].is_empty() {
				self.ready_summary &= !(1u32 << prio);
			}
			true
		} else {
			false
		}
	}

	/// Checks whether a newly ready or boosted thread of `(prio, affinity)` preempts any
	/// eligible CPU, setting `preempt_pending` on the lowest-priority victim CPU.
	fn evaluate_preemption(&mut self, prio: u8, affinity: u64) -> bool {
		let mut victim: Option<(usize, i16)> = None;
		for (i, cpu) in self.cpus.iter().enumerate() {
			if (affinity & (1u64 << i)) == 0 {
				continue;
			}
			match cpu.current_thread {
				None => {
					// Idle CPU can pick this thread immediately.
					victim = Some((i, -1));
					break;
				}
				Some(cur_tid) => {
					let cur_prio = self
						.threads
						.get(&cur_tid)
						.map(|t| t.priority as i16)
						.unwrap_or(-1);
					if (prio as i16) > cur_prio {
						if victim.map(|(_, vp)| cur_prio < vp).unwrap_or(true) {
							victim = Some((i, cur_prio));
						}
					}
				}
			}
		}
		if let Some((idx, _)) = victim {
			self.cpus[idx].preempt_pending = true;
			true
		} else {
			false
		}
	}

	/// Transitions a thread to `Ready` and inserts it into its priority queue (`KeReadyThread`).
	///
	/// Returns `Ok(true)` if an eligible CPU should preempt for this thread.
	pub fn ke_ready_thread(&mut self, tid: u64) -> Result<bool, u32> {
		let (prio, affinity, state) = {
			let t = self.threads.get(&tid).ok_or(STATUS_NOT_FOUND)?;
			(t.priority, t.affinity, t.state)
		};
		if state == KThreadState::Terminated || state == KThreadState::Running {
			return Err(STATUS_INVALID_PARAMETER);
		}
		if state == KThreadState::Ready {
			return Ok(false);
		}
		if let Some(t) = self.threads.get_mut(&tid) {
			t.state = KThreadState::Ready;
			t.current_cpu = None;
		}
		self.push_ready_back(prio, tid);
		Ok(self.evaluate_preemption(prio, affinity))
	}

	/// Picks and removes the highest-priority ready thread allowed to run on `cpu_id`.
	///
	/// Uses `31 - search_mask.leading_zeros()` for O(1) priority level selection.
	fn pop_best_ready_for_cpu(&mut self, cpu_id: u8) -> Option<u64> {
		let cpu_bit = 1u64 << cpu_id;
		let mut search_mask = self.ready_summary;
		while search_mask != 0 {
			let prio = (31 - search_mask.leading_zeros()) as usize;
			// Fast path: check head of queue first (O(1)).
			if let Some(&front_tid) = self.ready_queues[prio].front() {
				if self
					.threads
					.get(&front_tid)
					.map(|t| (t.affinity & cpu_bit) != 0)
					.unwrap_or(false)
				{
					let tid = self.ready_queues[prio].pop_front().unwrap();
					if self.ready_queues[prio].is_empty() {
						self.ready_summary &= !(1u32 << prio);
					}
					return Some(tid);
				}
			}
			// Affinity fallback within the same priority level.
			let found_pos = self.ready_queues[prio].iter().position(|&tid| {
				self.threads
					.get(&tid)
					.map(|t| (t.affinity & cpu_bit) != 0)
					.unwrap_or(false)
			});
			if let Some(pos) = found_pos {
				let tid = self.ready_queues[prio].remove(pos).unwrap();
				if self.ready_queues[prio].is_empty() {
					self.ready_summary &= !(1u32 << prio);
				}
				return Some(tid);
			}
			search_mask &= !(1u32 << prio);
		}
		None
	}

	/// Performs a context switch on `cpu_id` (`KiSwapThread`).
	///
	/// If a thread is currently running on `cpu_id` in `Running` state, it is returned to
	/// its ready queue before picking the highest-priority eligible thread.
	pub fn ki_swap_thread(&mut self, cpu_id: u8) -> Result<Option<u64>, u32> {
		if (cpu_id as usize) >= self.cpus.len() {
			return Err(STATUS_INVALID_PARAMETER);
		}

		let prev_tid = self.cpus[cpu_id as usize].current_thread.take();
		if let Some(old_tid) = prev_tid {
			let requeue = self
				.threads
				.get(&old_tid)
				.map(|t| (t.state == KThreadState::Running, t.priority, t.quantum <= 0))
				.unwrap_or((false, 0, false));
			if requeue.0 {
				if let Some(t) = self.threads.get_mut(&old_tid) {
					t.state = KThreadState::Ready;
					t.current_cpu = None;
				}
				if requeue.2 {
					self.push_ready_back(requeue.1, old_tid);
				} else {
					// Preempted before quantum expiry: stays ahead of peers at its priority.
					self.push_ready_front(requeue.1, old_tid);
				}
			}
		}

		let next_tid = self.pop_best_ready_for_cpu(cpu_id);
		if let Some(ntid) = next_tid {
			if let Some(t) = self.threads.get_mut(&ntid) {
				t.state = KThreadState::Running;
				t.current_cpu = Some(cpu_id);
				t.context_switches += 1;
				if t.quantum <= 0 {
					t.quantum = t.quantum_reset;
				}
			}
		}
		let cpu = &mut self.cpus[cpu_id as usize];
		cpu.current_thread = next_tid;
		cpu.preempt_pending = false;
		if next_tid != prev_tid {
			cpu.context_switches += 1;
		}
		Ok(next_tid)
	}

	/// Sets a thread's effective priority (`KeSetPriorityThread`), returning its previous priority.
	pub fn ke_set_priority_thread(&mut self, tid: u64, new_priority: u8) -> Result<u8, u32> {
		if new_priority > HIGH_PRIORITY {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let (old_prio, state, affinity) = {
			let t = self.threads.get(&tid).ok_or(STATUS_NOT_FOUND)?;
			(t.priority, t.state, t.affinity)
		};

		if state == KThreadState::Ready && old_prio != new_priority {
			self.remove_from_ready(old_prio, tid);
		}

		if let Some(t) = self.threads.get_mut(&tid) {
			t.priority = new_priority;
			t.priority_decrement = new_priority.saturating_sub(t.base_priority);
		}

		if state == KThreadState::Ready {
			if old_prio != new_priority {
				self.push_ready_back(new_priority, tid);
			}
			self.evaluate_preemption(new_priority, affinity);
		}
		Ok(old_prio)
	}

	/// Applies a dynamic priority boost (I/O completion or UI foreground boost) to `tid`
	/// (`KeBoostPriorityThread`).
	///
	/// Dynamic threads (`base_priority < 16`) are boosted up to `min(base_priority + increment, 15)`
	/// and decay back toward `base_priority` by 1 per quantum expiration. Realtime threads
	/// (`base_priority >= 16`) are never boosted.
	pub fn ke_boost_priority_thread(&mut self, tid: u64, increment: u8) -> Result<u8, u32> {
		let (base, old_prio, state, affinity) = {
			let t = self.threads.get(&tid).ok_or(STATUS_NOT_FOUND)?;
			(t.base_priority, t.priority, t.state, t.affinity)
		};

		if base >= LOW_REALTIME_PRIORITY || increment == 0 {
			return Ok(old_prio);
		}

		let target = base.saturating_add(increment).min(MAX_DYNAMIC_PRIORITY);
		if target <= old_prio {
			return Ok(old_prio);
		}

		if state == KThreadState::Ready {
			self.remove_from_ready(old_prio, tid);
		}

		if let Some(t) = self.threads.get_mut(&tid) {
			t.priority = target;
			t.priority_decrement = target - t.base_priority;
		}

		if state == KThreadState::Ready {
			self.push_ready_back(target, tid);
			self.evaluate_preemption(target, affinity);
		}
		Ok(target)
	}

	/// Updates a thread's SMP CPU affinity mask (`KeSetAffinityThread`), returning the previous mask.
	pub fn ke_set_affinity_thread(&mut self, tid: u64, affinity: u64) -> Result<u64, u32> {
		let eff = affinity & self.active_cpu_mask;
		if eff == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let (old_affinity, running_cpu) = {
			let t = self.threads.get_mut(&tid).ok_or(STATUS_NOT_FOUND)?;
			let old = t.affinity;
			t.affinity = eff;
			(old, t.current_cpu)
		};

		if let Some(cpu_id) = running_cpu {
			if (eff & (1u64 << cpu_id)) == 0 {
				if let Some(cpu) = self.cpus.get_mut(cpu_id as usize) {
					cpu.preempt_pending = true;
				}
			}
		}
		Ok(old_affinity)
	}

	/// Charges `units` against the running thread's quantum on `cpu_id`.
	///
	/// When quantum reaches `<= 0`, decays any active dynamic priority boost by 1 toward
	/// `base_priority`, marks `preempt_pending = true`, and returns `Ok(true)`.
	pub fn tick_quantum(&mut self, cpu_id: u8, units: i16) -> Result<bool, u32> {
		if (cpu_id as usize) >= self.cpus.len() || units <= 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let cur_tid = match self.cpus[cpu_id as usize].current_thread {
			Some(tid) => tid,
			None => return Ok(false),
		};

		let expired = if let Some(t) = self.threads.get_mut(&cur_tid) {
			t.quantum = t.quantum.saturating_sub(units);
			if t.quantum <= 0 {
				// Decay dynamic priority boost by 1 per quantum expiration (NT boost decay).
				if t.priority > t.base_priority && t.base_priority < LOW_REALTIME_PRIORITY {
					t.priority -= 1;
					t.priority_decrement = t.priority.saturating_sub(t.base_priority);
				}
				true
			} else {
				false
			}
		} else {
			false
		};

		if expired {
			self.cpus[cpu_id as usize].preempt_pending = true;
		}
		Ok(expired)
	}

	/// Handles quantum expiration on `cpu_id` (`KiQuantumEnd`), swapping if another eligible
	/// thread should run or refreshing the current thread's quantum.
	pub fn ki_quantum_end(&mut self, cpu_id: u8) -> Result<Option<u64>, u32> {
		if (cpu_id as usize) >= self.cpus.len() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let next = self.ki_swap_thread(cpu_id)?;
		if let Some(tid) = next {
			if let Some(t) = self.threads.get_mut(&tid) {
				if t.quantum <= 0 {
					t.quantum = t.quantum_reset;
				}
			}
		}
		Ok(next)
	}

	/// Enqueues a DPC onto `cpu_id`'s DPC queue.
	pub fn ke_insert_queue_dpc(
		&mut self,
		cpu_id: u8,
		dpc: KDpc,
		system_arg1: u64,
		system_arg2: u64,
	) -> Result<bool, u32> {
		let cpu = self
			.cpus
			.get_mut(cpu_id as usize)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		Ok(cpu.dpc_queue.ke_insert_queue_dpc(dpc, system_arg1, system_arg2))
	}

	/// Retires all queued DPCs on `cpu_id` at `DISPATCH_LEVEL`.
	pub fn ki_retire_dpc_list(&mut self, cpu_id: u8) -> Result<Vec<DpcDeliveryRecord>, u32> {
		let cpu = self
			.cpus
			.get_mut(cpu_id as usize)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		Ok(cpu.dpc_queue.ki_retire_dpc_list(&mut cpu.irql))
	}

	/// Enqueues an APC onto thread `tid`'s `ApcState`.
	pub fn ke_insert_queue_apc(
		&mut self,
		tid: u64,
		apc: KApc,
		system_arg1: u64,
		system_arg2: u64,
	) -> Result<bool, u32> {
		let t = self.threads.get_mut(&tid).ok_or(STATUS_NOT_FOUND)?;
		Ok(t.apc_state.ke_insert_queue_apc(apc, system_arg1, system_arg2))
	}

	/// Delivers pending APCs for thread `tid` on `cpu_id` at `APC_LEVEL`.
	pub fn ki_deliver_apc(
		&mut self,
		cpu_id: u8,
		tid: u64,
		previous_mode: ApcMode,
	) -> Result<Vec<ApcDeliveryRecord>, u32> {
		if (cpu_id as usize) >= self.cpus.len() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let mut irql = self.cpus[cpu_id as usize].irql;
		let delivered = {
			let t = self.threads.get_mut(&tid).ok_or(STATUS_NOT_FOUND)?;
			t.apc_state.ki_deliver_apc(previous_mode, &mut irql)
		};
		self.cpus[cpu_id as usize].irql = irql;
		Ok(delivered)
	}
}

impl Default for FastScheduler {
	fn default() -> Self {
		Self::new(4)
	}
}
