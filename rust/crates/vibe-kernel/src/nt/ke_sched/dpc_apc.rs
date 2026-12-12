//! NT Kernel Deferred Procedure Calls (`KDpc`, `DpcQueue`),
//! Asynchronous Procedure Calls (`KApc`, `ApcState`),
//! and Executive Reader-Writer Lock (`EResource`).

use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec;
use alloc::vec::Vec;

use super::scheduler::{CpuId, ThreadId};

pub type DpcId = u64;
pub type ApcId = u64;

/// DPC queue placement importance (`KDPC_IMPORTANCE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DpcImportance {
	LowImportance,
	MediumImportance,
	HighImportance,
}

/// NT Deferred Procedure Call object (`KDPC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KDpc {
	pub id: DpcId,
	pub importance: DpcImportance,
	pub target_cpu: Option<CpuId>,
	pub routine_id: u64,
	pub deferred_context: u64,
	pub system_arg1: u64,
	pub system_arg2: u64,
	pub inserted: bool,
}

impl KDpc {
	pub fn new(
		id: DpcId,
		importance: DpcImportance,
		target_cpu: Option<CpuId>,
		routine_id: u64,
		deferred_context: u64,
	) -> Self {
		Self {
			id,
			importance,
			target_cpu,
			routine_id,
			deferred_context,
			system_arg1: 0,
			system_arg2: 0,
			inserted: false,
		}
	}
}

/// Per-processor DPC queue (runs at `DISPATCH_LEVEL`).
#[derive(Debug, Clone)]
pub struct DpcQueue {
	pub cpu_id: CpuId,
	queue: VecDeque<KDpc>,
	executed_count: u64,
}

impl DpcQueue {
	pub fn new(cpu_id: CpuId) -> Self {
		Self {
			cpu_id,
			queue: VecDeque::new(),
			executed_count: 0,
		}
	}

	pub fn len(&self) -> usize {
		self.queue.len()
	}

	pub fn is_empty(&self) -> bool {
		self.queue.is_empty()
	}

	pub fn executed_count(&self) -> u64 {
		self.executed_count
	}

	/// Inserts `dpc` into this processor's DPC queue.
	///
	/// `HighImportance` DPCs are placed at the front; `MediumImportance` and `LowImportance`
	/// are appended to the back. Returns `false` if a DPC with the same `id` is already queued.
	pub fn ke_insert_queue_dpc(
		&mut self,
		mut dpc: KDpc,
		system_arg1: u64,
		system_arg2: u64,
	) -> bool {
		if self.queue.iter().any(|existing| existing.id == dpc.id) {
			return false;
		}
		dpc.system_arg1 = system_arg1;
		dpc.system_arg2 = system_arg2;
		dpc.inserted = true;
		match dpc.importance {
			DpcImportance::HighImportance => self.queue.push_front(dpc),
			DpcImportance::MediumImportance | DpcImportance::LowImportance => {
				self.queue.push_back(dpc);
			}
		}
		true
	}

	/// Removes a queued DPC by `dpc_id`. Returns `Some(dpc)` if it was present.
	pub fn ke_remove_queue_dpc(&mut self, dpc_id: DpcId) -> Option<KDpc> {
		let pos = self.queue.iter().position(|d| d.id == dpc_id)?;
		let mut dpc = self.queue.remove(pos)?;
		dpc.inserted = false;
		Some(dpc)
	}

	/// Drains all queued DPCs in FIFO order, invoking `handler` for each.
	/// Returns the number of DPCs executed.
	pub fn drain_dpc_queue<F>(&mut self, mut handler: F) -> usize
	where
		F: FnMut(&KDpc),
	{
		let mut count = 0;
		while let Some(mut dpc) = self.queue.pop_front() {
			dpc.inserted = false;
			handler(&dpc);
			count += 1;
			self.executed_count = self.executed_count.saturating_add(1);
		}
		count
	}
}

/// SMP table of per-processor `DpcQueue` instances.
#[derive(Debug, Clone)]
pub struct DpcDispatcher {
	queues: Vec<DpcQueue>,
}

impl DpcDispatcher {
	pub fn new(num_cpus: usize) -> Self {
		let count = num_cpus.max(1);
		let mut queues = Vec::with_capacity(count);
		for cpu_id in 0..count {
			queues.push(DpcQueue::new(cpu_id));
		}
		Self { queues }
	}

	pub fn queue(&self, cpu_id: CpuId) -> Option<&DpcQueue> {
		self.queues.get(cpu_id)
	}

	pub fn queue_mut(&mut self, cpu_id: CpuId) -> Option<&mut DpcQueue> {
		self.queues.get_mut(cpu_id)
	}

	/// Inserts `dpc` onto `dpc.target_cpu` (or `default_cpu` if unset).
	pub fn ke_insert_queue_dpc(
		&mut self,
		default_cpu: CpuId,
		dpc: KDpc,
		system_arg1: u64,
		system_arg2: u64,
	) -> bool {
		let target = dpc.target_cpu.unwrap_or(default_cpu);
		match self.queues.get_mut(target) {
			Some(q) => q.ke_insert_queue_dpc(dpc, system_arg1, system_arg2),
			None => false,
		}
	}

	pub fn ke_remove_queue_dpc(&mut self, cpu_id: CpuId, dpc_id: DpcId) -> Option<KDpc> {
		self.queues.get_mut(cpu_id)?.ke_remove_queue_dpc(dpc_id)
	}

	pub fn drain_dpc_queue<F>(&mut self, cpu_id: CpuId, handler: F) -> usize
	where
		F: FnMut(&KDpc),
	{
		match self.queues.get_mut(cpu_id) {
			Some(q) => q.drain_dpc_queue(handler),
			None => 0,
		}
	}
}

/// Execution mode of an Asynchronous Procedure Call (`KPROCESSOR_MODE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApcMode {
	KernelMode,
	UserMode,
}

/// NT Asynchronous Procedure Call object (`KAPC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KApc {
	pub id: ApcId,
	pub target_tid: ThreadId,
	pub mode: ApcMode,
	pub is_special_kernel: bool,
	pub routine_id: u64,
	pub normal_context: u64,
	pub system_arg1: u64,
	pub system_arg2: u64,
	pub inserted: bool,
}

impl KApc {
	pub fn new_kernel(
		id: ApcId,
		target_tid: ThreadId,
		is_special_kernel: bool,
		routine_id: u64,
		normal_context: u64,
	) -> Self {
		Self {
			id,
			target_tid,
			mode: ApcMode::KernelMode,
			is_special_kernel,
			routine_id,
			normal_context,
			system_arg1: 0,
			system_arg2: 0,
			inserted: false,
		}
	}

	pub fn new_user(
		id: ApcId,
		target_tid: ThreadId,
		routine_id: u64,
		normal_context: u64,
	) -> Self {
		Self {
			id,
			target_tid,
			mode: ApcMode::UserMode,
			is_special_kernel: false,
			routine_id,
			normal_context,
			system_arg1: 0,
			system_arg2: 0,
			inserted: false,
		}
	}
}

/// Per-thread APC queues and delivery disable counters (`KAPC_STATE`).
#[derive(Debug, Clone)]
pub struct ApcState {
	pub kernel_apc_list: VecDeque<KApc>,
	pub user_apc_list: VecDeque<KApc>,
	pub kernel_apc_pending: bool,
	pub user_apc_pending: bool,
	/// Decremented on `enter_critical_region`; normal kernel APCs are blocked when `< 0`.
	pub kernel_apc_disable: i16,
	/// Decremented on `enter_guarded_region`; all kernel APCs are blocked when `< 0`.
	pub special_apc_disable: i16,
	pub apc_queueable: bool,
}

impl Default for ApcState {
	fn default() -> Self {
		Self::new()
	}
}

impl ApcState {
	pub fn new() -> Self {
		Self {
			kernel_apc_list: VecDeque::new(),
			user_apc_list: VecDeque::new(),
			kernel_apc_pending: false,
			user_apc_pending: false,
			kernel_apc_disable: 0,
			special_apc_disable: 0,
			apc_queueable: true,
		}
	}

	/// Queues an APC to this thread's kernel-mode or user-mode list.
	///
	/// Special kernel APCs are inserted ahead of normal kernel APCs while preserving FIFO order
	/// among special kernel APCs. Returns `false` if queuing is disabled or the APC ID is already
	/// present.
	pub fn ke_insert_queue_apc(
		&mut self,
		mut apc: KApc,
		system_arg1: u64,
		system_arg2: u64,
	) -> bool {
		if !self.apc_queueable {
			return false;
		}
		apc.system_arg1 = system_arg1;
		apc.system_arg2 = system_arg2;
		apc.inserted = true;

		match apc.mode {
			ApcMode::KernelMode => {
				if self.kernel_apc_list.iter().any(|a| a.id == apc.id) {
					return false;
				}
				if apc.is_special_kernel {
					let pos = self
						.kernel_apc_list
						.iter()
						.position(|a| !a.is_special_kernel)
						.unwrap_or(self.kernel_apc_list.len());
					self.kernel_apc_list.insert(pos, apc);
				} else {
					self.kernel_apc_list.push_back(apc);
				}
				self.kernel_apc_pending = true;
				true
			}
			ApcMode::UserMode => {
				if self.user_apc_list.iter().any(|a| a.id == apc.id) {
					return false;
				}
				self.user_apc_list.push_back(apc);
				self.user_apc_pending = true;
				true
			}
		}
	}

	/// Delivers pending kernel-mode APCs, respecting critical and guarded region masks.
	///
	/// Special kernel APCs execute first (unless inside a guarded region); normal kernel APCs
	/// execute only when `kernel_apc_disable == 0` and `special_apc_disable == 0`.
	pub fn deliver_kernel_apcs<F>(&mut self, mut handler: F) -> usize
	where
		F: FnMut(&KApc),
	{
		if self.special_apc_disable < 0 {
			return 0;
		}
		let mut delivered = 0;
		loop {
			let can_deliver_front = match self.kernel_apc_list.front() {
				Some(front) if front.is_special_kernel => true,
				Some(_) => self.kernel_apc_disable == 0,
				None => false,
			};
			if !can_deliver_front {
				break;
			}
			if let Some(mut apc) = self.kernel_apc_list.pop_front() {
				apc.inserted = false;
				handler(&apc);
				delivered += 1;
			}
		}
		self.kernel_apc_pending = !self.kernel_apc_list.is_empty();
		delivered
	}

	/// Delivers pending user-mode APCs when the thread is in an alertable wait state.
	pub fn deliver_user_apcs<F>(&mut self, is_alertable: bool, mut handler: F) -> usize
	where
		F: FnMut(&KApc),
	{
		if !is_alertable || !self.user_apc_pending {
			return 0;
		}
		let mut delivered = 0;
		while let Some(mut apc) = self.user_apc_list.pop_front() {
			apc.inserted = false;
			handler(&apc);
			delivered += 1;
		}
		self.user_apc_pending = !self.user_apc_list.is_empty();
		delivered
	}

	pub fn enter_critical_region(&mut self) {
		self.kernel_apc_disable = self.kernel_apc_disable.saturating_sub(1);
	}

	pub fn leave_critical_region(&mut self) {
		self.kernel_apc_disable = self.kernel_apc_disable.saturating_add(1);
	}

	pub fn enter_guarded_region(&mut self) {
		self.special_apc_disable = self.special_apc_disable.saturating_sub(1);
	}

	pub fn leave_guarded_region(&mut self) {
		self.special_apc_disable = self.special_apc_disable.saturating_add(1);
	}
}

/// NT Executive Reader-Writer Lock (`ERESOURCE`).
///
/// Supports shared (multiple readers) and exclusive (single writer) acquisition,
/// recursive re-entry for both modes, and writer-starvation prevention (new non-recursive
/// readers block behind queued exclusive waiters).
#[derive(Debug, Clone, Default)]
pub struct EResource {
	exclusive_owner: Option<ThreadId>,
	exclusive_count: u32,
	shared_owners: BTreeMap<ThreadId, u32>,
	shared_waiters: VecDeque<ThreadId>,
	exclusive_waiters: VecDeque<ThreadId>,
}

impl EResource {
	pub fn new() -> Self {
		Self::default()
	}

	pub fn is_acquired_exclusive(&self) -> bool {
		self.exclusive_owner.is_some()
	}

	pub fn is_acquired_shared(&self) -> bool {
		!self.shared_owners.is_empty()
	}

	pub fn exclusive_owner(&self) -> Option<ThreadId> {
		self.exclusive_owner
	}

	pub fn shared_count(&self) -> u32 {
		self.shared_owners.values().copied().sum()
	}

	pub fn number_of_exclusive_waiters(&self) -> usize {
		self.exclusive_waiters.len()
	}

	pub fn number_of_shared_waiters(&self) -> usize {
		self.shared_waiters.len()
	}

	/// Acquires the resource for shared (read) access (`ExAcquireResourceSharedLite`).
	///
	/// - Recursive re-entry by the exclusive owner or an existing shared owner always succeeds
	///   immediately (preventing self-deadlock even when writers are waiting).
	/// - New readers are blocked when an exclusive owner is active OR when exclusive waiters
	///   are queued (writer-starvation prevention).
	/// - If `wait` is `true` and acquisition cannot proceed immediately, `tid` is queued in
	///   `shared_waiters` and `false` is returned.
	pub fn ex_acquire_resource_shared_lite(&mut self, tid: ThreadId, wait: bool) -> bool {
		// Recursive shared acquire by the current exclusive owner.
		if self.exclusive_owner == Some(tid) {
			self.exclusive_count = self.exclusive_count.saturating_add(1);
			return true;
		}
		// Recursive shared re-entry by an existing reader (allowed even with pending writers).
		if let Some(count) = self.shared_owners.get_mut(&tid) {
			*count = count.saturating_add(1);
			return true;
		}
		// Fresh shared acquisition: require no active writer and no queued writers.
		if self.exclusive_owner.is_none() && self.exclusive_waiters.is_empty() {
			self.shared_owners.insert(tid, 1);
			return true;
		}
		if wait && !self.shared_waiters.contains(&tid) {
			self.shared_waiters.push_back(tid);
		}
		false
	}

	/// Acquires the resource for exclusive (write) access (`ExAcquireResourceExclusiveLite`).
	///
	/// - Recursive re-entry by the current exclusive owner succeeds immediately.
	/// - Fresh acquisition requires no active exclusive owner and no active shared owners.
	/// - If `wait` is `true` and acquisition cannot proceed immediately, `tid` is queued in
	///   `exclusive_waiters` and `false` is returned.
	pub fn ex_acquire_resource_exclusive_lite(&mut self, tid: ThreadId, wait: bool) -> bool {
		if self.exclusive_owner == Some(tid) {
			self.exclusive_count = self.exclusive_count.saturating_add(1);
			return true;
		}
		if self.exclusive_owner.is_none() && self.shared_owners.is_empty() {
			if self.exclusive_waiters.is_empty() {
				self.exclusive_owner = Some(tid);
				self.exclusive_count = 1;
				return true;
			}
			if self.exclusive_waiters.front() == Some(&tid) {
				self.exclusive_waiters.pop_front();
				self.exclusive_owner = Some(tid);
				self.exclusive_count = 1;
				return true;
			}
		}
		if wait && !self.exclusive_waiters.contains(&tid) {
			self.exclusive_waiters.push_back(tid);
		}
		false
	}

	/// Releases one ownership level held by `tid` (`ExReleaseResourceLite`).
	///
	/// When the resource becomes completely unowned, grants ownership to the next waiter:
	/// exclusive waiters take priority over shared waiters (writer-starvation prevention);
	/// if no exclusive waiter is queued, all queued shared waiters are woken together.
	/// Returns the list of woken thread IDs that have been granted ownership.
	pub fn ex_release_resource_lite(&mut self, tid: ThreadId) -> Vec<ThreadId> {
		if self.exclusive_owner == Some(tid) {
			if self.exclusive_count > 1 {
				self.exclusive_count -= 1;
				return Vec::new();
			}
			self.exclusive_owner = None;
			self.exclusive_count = 0;
		} else if let Some(count) = self.shared_owners.get_mut(&tid) {
			if *count > 1 {
				*count -= 1;
				return Vec::new();
			}
			self.shared_owners.remove(&tid);
		} else {
			return Vec::new();
		}

		// Only wake waiters once the resource is fully released.
		if self.exclusive_owner.is_some() || !self.shared_owners.is_empty() {
			return Vec::new();
		}

		if let Some(next_writer) = self.exclusive_waiters.pop_front() {
			self.exclusive_owner = Some(next_writer);
			self.exclusive_count = 1;
			return vec![next_writer];
		}

		let mut woken_readers = Vec::new();
		while let Some(reader) = self.shared_waiters.pop_front() {
			self.shared_owners.insert(reader, 1);
			woken_readers.push(reader);
		}
		woken_readers
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn dpc_importance_ordering_and_removal() {
		let mut q = DpcQueue::new(0);
		let d_low = KDpc::new(1, DpcImportance::LowImportance, Some(0), 100, 0);
		let d_med = KDpc::new(2, DpcImportance::MediumImportance, Some(0), 200, 0);
		let d_high = KDpc::new(3, DpcImportance::HighImportance, Some(0), 300, 0);

		assert!(q.ke_insert_queue_dpc(d_low.clone(), 1, 2));
		// Duplicate insert rejected.
		assert!(!q.ke_insert_queue_dpc(d_low, 1, 2));
		assert!(q.ke_insert_queue_dpc(d_med, 3, 4));
		assert!(q.ke_insert_queue_dpc(d_high, 5, 6));

		// Remove medium before draining.
		assert_eq!(q.ke_remove_queue_dpc(2).map(|d| d.id), Some(2));
		assert!(q.ke_remove_queue_dpc(2).is_none());

		let mut order = Vec::new();
		let ran = q.drain_dpc_queue(|d| order.push((d.id, d.system_arg1, d.system_arg2)));
		assert_eq!(ran, 2);
		assert_eq!(order, vec![(3, 5, 6), (1, 1, 2)]);
		assert_eq!(q.executed_count(), 2);
		assert!(q.is_empty());
	}

	#[test]
	fn apc_kernel_priority_and_user_alertable_delivery() {
		let mut apc = ApcState::new();
		let normal_k = KApc::new_kernel(1, 4, false, 10, 0);
		let special_k = KApc::new_kernel(2, 4, true, 20, 0);
		let user_a = KApc::new_user(3, 4, 30, 0xCAFE);

		assert!(apc.ke_insert_queue_apc(normal_k, 1, 0));
		assert!(apc.ke_insert_queue_apc(special_k, 2, 0));
		assert!(apc.ke_insert_queue_apc(user_a, 3, 0));

		// Inside critical region: special kernel APC runs, normal kernel APC stays queued.
		apc.enter_critical_region();
		let mut ran = Vec::new();
		assert_eq!(apc.deliver_kernel_apcs(|a| ran.push(a.id)), 1);
		assert_eq!(ran, vec![2]);
		assert!(apc.kernel_apc_pending);

		// Leave critical region: normal kernel APC now runs.
		apc.leave_critical_region();
		assert_eq!(apc.deliver_kernel_apcs(|a| ran.push(a.id)), 1);
		assert_eq!(ran, vec![2, 1]);
		assert!(!apc.kernel_apc_pending);

		// User APC does not run when non-alertable, runs when alertable.
		let mut user_ran = Vec::new();
		assert_eq!(apc.deliver_user_apcs(false, |a| user_ran.push(a.id)), 0);
		assert!(apc.user_apc_pending);
		assert_eq!(apc.deliver_user_apcs(true, |a| user_ran.push(a.id)), 1);
		assert_eq!(user_ran, vec![3]);
		assert!(!apc.user_apc_pending);
	}

	#[test]
	fn eresource_recursion_and_writer_starvation_prevention() {
		let mut res = EResource::new();

		// Reader 1 acquires shared twice (recursive).
		assert!(res.ex_acquire_resource_shared_lite(1, true));
		assert!(res.ex_acquire_resource_shared_lite(1, true));
		assert_eq!(res.shared_count(), 2);

		// Writer 2 tries to acquire exclusive -> queued.
		assert!(!res.ex_acquire_resource_exclusive_lite(2, true));
		assert_eq!(res.number_of_exclusive_waiters(), 1);

		// New reader 3 is blocked behind queued writer 2 (writer-starvation prevention).
		assert!(!res.ex_acquire_resource_shared_lite(3, true));
		assert_eq!(res.number_of_shared_waiters(), 1);

		// Existing reader 1 can still re-enter recursively without deadlock.
		assert!(res.ex_acquire_resource_shared_lite(1, true));
		assert_eq!(res.shared_count(), 3);

		// Release reader 1 three times -> writer 2 wakes and gets exclusive ownership.
		assert!(res.ex_release_resource_lite(1).is_empty());
		assert!(res.ex_release_resource_lite(1).is_empty());
		assert_eq!(res.ex_release_resource_lite(1), vec![2]);
		assert_eq!(res.exclusive_owner(), Some(2));

		// Writer 2 recursively acquires exclusive and shared (allowed in NT).
		assert!(res.ex_acquire_resource_exclusive_lite(2, true));
		assert!(res.ex_acquire_resource_shared_lite(2, true));

		// Release writer 2 three times -> queued reader 3 wakes.
		assert!(res.ex_release_resource_lite(2).is_empty());
		assert!(res.ex_release_resource_lite(2).is_empty());
		assert_eq!(res.ex_release_resource_lite(2), vec![3]);
		assert!(!res.is_acquired_exclusive());
		assert!(res.is_acquired_shared());
		assert_eq!(res.shared_count(), 1);
	}
}
