//! NT Kernel 32-Level Priority Preemptive SMP Scheduler (`Ke*`).
//!
//! Implements the Windows NT priority model:
//! - Levels `0..=15`: variable (dynamic) priority classes with I/O boost and quantum-end decay.
//! - Levels `16..=31`: real-time priority classes (no dynamic boost or decay).
//! - O(1) highest-priority selection via a 32-bit `ready_summary` bitmap and `leading_zeros()`.
//! - Per-thread SMP `affinity_mask` and `ideal_processor` selection.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec::Vec;

use super::STATUS_ALERTED;

pub const NUM_PRIORITIES: usize = 32;
pub const LOW_PRIORITY: u8 = 0;
pub const LOW_REALTIME_PRIORITY: u8 = 16;
pub const HIGH_PRIORITY: u8 = 31;
pub const DEFAULT_QUANTUM: i32 = 6;
pub const MAX_CPUS: usize = 64;

pub type ThreadId = u32;
pub type CpuId = usize;

/// NT `KTHREAD_STATE` lifecycle states.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KThreadState {
	Initialized,
	Ready,
	Running,
	Standby,
	Terminated,
	Waiting,
	Transition,
}

/// NT Kernel thread control block (`KTHREAD`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KThread {
	pub tid: ThreadId,
	pub pid: u32,
	pub state: KThreadState,
	pub priority: u8,
	pub base_priority: u8,
	pub quantum: i32,
	pub quantum_reset: i32,
	pub affinity_mask: u64,
	pub ideal_processor: CpuId,
	pub current_cpu: Option<CpuId>,
	pub wait_status: u32,
	pub alertable: bool,
	pub alerted: bool,
	pub wait_timeout_100ns: Option<u64>,
	pub kernel_time_ticks: u64,
	pub user_time_ticks: u64,
	pub context_switches: u64,
	pub disable_boost: bool,
}

impl KThread {
	pub fn new(
		tid: ThreadId,
		pid: u32,
		base_priority: u8,
		ideal_processor: CpuId,
		affinity_mask: u64,
	) -> Self {
		let clamped = base_priority.min(HIGH_PRIORITY);
		let mask = if affinity_mask == 0 { 1 } else { affinity_mask };
		let ideal = if ideal_processor < MAX_CPUS && (mask & (1u64 << ideal_processor)) != 0 {
			ideal_processor
		} else {
			mask.trailing_zeros() as CpuId
		};
		Self {
			tid,
			pid,
			state: KThreadState::Initialized,
			priority: clamped,
			base_priority: clamped,
			quantum: DEFAULT_QUANTUM,
			quantum_reset: DEFAULT_QUANTUM,
			affinity_mask: mask,
			ideal_processor: ideal,
			current_cpu: None,
			wait_status: 0,
			alertable: false,
			alerted: false,
			wait_timeout_100ns: None,
			kernel_time_ticks: 0,
			user_time_ticks: 0,
			context_switches: 0,
			disable_boost: false,
		}
	}

	/// Returns true when the thread's base priority is in the real-time range (`16..=31`).
	pub fn is_realtime(&self) -> bool {
		self.base_priority >= LOW_REALTIME_PRIORITY
	}

	/// Returns true when this thread is allowed to execute on `cpu_id`.
	pub fn can_run_on(&self, cpu_id: CpuId) -> bool {
		cpu_id < MAX_CPUS && (self.affinity_mask & (1u64 << cpu_id)) != 0
	}
}

/// Per-processor scheduling state (`KPRCB` subset).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessorState {
	pub cpu_id: CpuId,
	pub current_thread: Option<ThreadId>,
	pub next_thread: Option<ThreadId>,
	pub idle_thread: Option<ThreadId>,
	pub tick_count: u64,
}

impl ProcessorState {
	pub fn new(cpu_id: CpuId) -> Self {
		Self {
			cpu_id,
			current_thread: None,
			next_thread: None,
			idle_thread: None,
			tick_count: 0,
		}
	}
}

/// 32-level preemptive SMP scheduler.
#[derive(Debug, Clone)]
pub struct KeScheduler {
	ready_summary: u32,
	ready_queues: [VecDeque<ThreadId>; NUM_PRIORITIES],
	threads: BTreeMap<ThreadId, KThread>,
	cpus: Vec<ProcessorState>,
	next_tid: ThreadId,
}

impl KeScheduler {
	pub fn new(num_cpus: usize) -> Self {
		let count = num_cpus.clamp(1, MAX_CPUS);
		let mut cpus = Vec::with_capacity(count);
		for cpu_id in 0..count {
			cpus.push(ProcessorState::new(cpu_id));
		}
		Self {
			ready_summary: 0,
			ready_queues: core::array::from_fn(|_| VecDeque::new()),
			threads: BTreeMap::new(),
			cpus,
			next_tid: 4,
		}
	}

	pub fn cpu_count(&self) -> usize {
		self.cpus.len()
	}

	/// Bitmask of all online CPUs in this scheduler instance.
	pub fn online_cpu_mask(&self) -> u64 {
		if self.cpus.len() >= MAX_CPUS {
			u64::MAX
		} else {
			(1u64 << self.cpus.len()) - 1
		}
	}

	/// Raw 32-bit ready queue summary bitmap (bit `p` is 1 when queue `p` is non-empty).
	pub fn ready_summary(&self) -> u32 {
		self.ready_summary
	}

	/// O(1) highest non-empty ready priority level using `leading_zeros()`.
	pub fn highest_ready_priority(&self) -> Option<u8> {
		if self.ready_summary == 0 {
			None
		} else {
			Some((31 - self.ready_summary.leading_zeros()) as u8)
		}
	}

	pub fn cpu_state(&self, cpu_id: CpuId) -> Option<&ProcessorState> {
		self.cpus.get(cpu_id)
	}

	pub fn current_thread(&self, cpu_id: CpuId) -> Option<ThreadId> {
		self.cpus.get(cpu_id).and_then(|c| c.current_thread)
	}

	pub fn get_thread(&self, tid: ThreadId) -> Option<&KThread> {
		self.threads.get(&tid)
	}

	pub fn get_thread_mut(&mut self, tid: ThreadId) -> Option<&mut KThread> {
		self.threads.get_mut(&tid)
	}

	/// Creates a new thread in `KThreadState::Initialized`.
	pub fn create_thread(
		&mut self,
		pid: u32,
		base_priority: u8,
		ideal_processor: CpuId,
		affinity_mask: u64,
	) -> ThreadId {
		let tid = self.next_tid;
		self.next_tid = self.next_tid.saturating_add(4);
		let effective_mask = self.normalize_affinity(affinity_mask);
		let ideal = if ideal_processor < self.cpus.len()
			&& (effective_mask & (1u64 << ideal_processor)) != 0
		{
			ideal_processor
		} else {
			effective_mask.trailing_zeros() as CpuId
		};
		let thread = KThread::new(tid, pid, base_priority, ideal, effective_mask);
		self.threads.insert(tid, thread);
		tid
	}

	/// Inserts a pre-constructed thread control block and returns its `ThreadId`.
	pub fn insert_thread(&mut self, mut thread: KThread) -> ThreadId {
		thread.affinity_mask = self.normalize_affinity(thread.affinity_mask);
		if thread.ideal_processor >= self.cpus.len()
			|| (thread.affinity_mask & (1u64 << thread.ideal_processor)) == 0
		{
			thread.ideal_processor = thread.affinity_mask.trailing_zeros() as CpuId;
		}
		let tid = thread.tid;
		if tid >= self.next_tid {
			self.next_tid = tid.saturating_add(4);
		}
		self.threads.insert(tid, thread);
		tid
	}

	/// Transitions a thread into `Ready` (or `Standby` on an eligible CPU when preempting).
	/// Returns `Some(cpu_id)` when a CPU was selected for immediate dispatch or preemption.
	pub fn make_ready(&mut self, tid: ThreadId) -> Option<CpuId> {
		let (priority, state) = match self.threads.get(&tid) {
			Some(t) => (t.priority, t.state),
			None => return None,
		};
		if state == KThreadState::Terminated || state == KThreadState::Ready {
			return None;
		}
		if state == KThreadState::Running || state == KThreadState::Standby {
			return None;
		}

		if let Some(target_cpu) = self.select_preempt_cpu(tid, priority) {
			// Displace any existing lower-priority Standby thread back to Ready.
			if let Some(old_standby) = self.cpus[target_cpu].next_thread.take() {
				if old_standby != tid {
					let old_prio = self.threads.get(&old_standby).map(|t| t.priority);
					if let Some(p) = old_prio {
						if let Some(t) = self.threads.get_mut(&old_standby) {
							t.state = KThreadState::Ready;
							t.current_cpu = None;
						}
						self.enqueue_ready_front(old_standby, p);
					}
				}
			}
			self.cpus[target_cpu].next_thread = Some(tid);
			if let Some(t) = self.threads.get_mut(&tid) {
				t.state = KThreadState::Standby;
				t.current_cpu = Some(target_cpu);
			}
			return Some(target_cpu);
		}

		if let Some(t) = self.threads.get_mut(&tid) {
			t.state = KThreadState::Ready;
			t.current_cpu = None;
		}
		self.enqueue_ready_back(tid, priority);
		None
	}

	/// Sets a thread's dynamic priority (clamped to `0..=31`). Returns the previous priority.
	pub fn ke_set_priority_thread(&mut self, tid: ThreadId, new_priority: u8) -> Option<u8> {
		let clamped = new_priority.min(HIGH_PRIORITY);
		let (old_prio, state) = {
			let t = self.threads.get(&tid)?;
			(t.priority, t.state)
		};
		if old_prio == clamped {
			return Some(old_prio);
		}
		if state == KThreadState::Ready {
			self.remove_from_ready_queue(tid, old_prio);
			if let Some(t) = self.threads.get_mut(&tid) {
				t.priority = clamped;
			}
			self.enqueue_ready_back(tid, clamped);
		} else if let Some(t) = self.threads.get_mut(&tid) {
			t.priority = clamped;
		}
		Some(old_prio)
	}

	/// Applies an NT I/O completion priority boost to a variable-priority thread.
	///
	/// Real-time threads (`base_priority >= 16`) and threads with `disable_boost` are unchanged.
	/// Variable threads are capped at priority 15 (`LOW_REALTIME_PRIORITY - 1`).
	/// Returns the thread's resulting priority.
	pub fn ke_boost_priority_thread(&mut self, tid: ThreadId, increment: u8) -> Option<u8> {
		let (base, cur, state, disabled) = {
			let t = self.threads.get(&tid)?;
			(t.base_priority, t.priority, t.state, t.disable_boost)
		};
		if disabled || base >= LOW_REALTIME_PRIORITY || increment == 0 {
			return Some(cur);
		}
		let max_var = LOW_REALTIME_PRIORITY - 1;
		let boosted = base.saturating_add(increment).min(max_var);
		if boosted <= cur {
			return Some(cur);
		}
		if state == KThreadState::Ready {
			self.remove_from_ready_queue(tid, cur);
			if let Some(t) = self.threads.get_mut(&tid) {
				t.priority = boosted;
			}
			self.enqueue_ready_back(tid, boosted);
		} else if let Some(t) = self.threads.get_mut(&tid) {
			t.priority = boosted;
		}
		Some(boosted)
	}

	/// Updates a thread's SMP processor affinity mask. Returns the previous mask.
	pub fn ke_set_affinity_thread(&mut self, tid: ThreadId, affinity_mask: u64) -> Option<u64> {
		let effective = affinity_mask & self.online_cpu_mask();
		if effective == 0 {
			return None;
		}
		let t = self.threads.get_mut(&tid)?;
		let old = t.affinity_mask;
		t.affinity_mask = effective;
		if (effective & (1u64 << t.ideal_processor)) == 0 {
			t.ideal_processor = effective.trailing_zeros() as CpuId;
		}
		Some(old)
	}

	/// Sets a thread's preferred processor (must be permitted by its `affinity_mask`).
	pub fn ke_set_ideal_processor_thread(
		&mut self,
		tid: ThreadId,
		ideal_processor: CpuId,
	) -> Option<CpuId> {
		let t = self.threads.get_mut(&tid)?;
		if ideal_processor >= self.cpus.len() || !t.can_run_on(ideal_processor) {
			return None;
		}
		let old = t.ideal_processor;
		t.ideal_processor = ideal_processor;
		Some(old)
	}

	/// Advances the clock tick on `cpu_id`.
	///
	/// Accounts for quantum consumption and applies quantum-end priority decay back toward
	/// `base_priority` for variable-priority threads. Returns `true` when `ke_schedule_next`
	/// should be invoked to switch threads.
	pub fn ke_tick(&mut self, cpu_id: CpuId) -> bool {
		if cpu_id >= self.cpus.len() {
			return false;
		}
		self.cpus[cpu_id].tick_count = self.cpus[cpu_id].tick_count.saturating_add(1);

		let current_tid = match self.cpus[cpu_id].current_thread {
			Some(tid) => tid,
			None => {
				return self.cpus[cpu_id].next_thread.is_some()
					|| self.has_eligible_ready_thread(cpu_id);
			}
		};

		let (expired, cur_prio) = if let Some(t) = self.threads.get_mut(&current_tid) {
			t.kernel_time_ticks = t.kernel_time_ticks.saturating_add(1);
			t.quantum -= 1;
			let expired = t.quantum <= 0;
			if expired && !t.is_realtime() && t.priority > t.base_priority {
				t.priority -= 1;
			}
			(expired, t.priority)
		} else {
			return true;
		};

		if expired {
			return true;
		}
		if self.cpus[cpu_id].next_thread.is_some() {
			return true;
		}
		if let Some(best_prio) = self.highest_eligible_ready_priority(cpu_id) {
			if best_prio > cur_prio {
				return true;
			}
		}
		false
	}

	/// Selects and dispatches the highest-priority eligible thread onto `cpu_id`.
	///
	/// Uses `ready_summary.leading_zeros()` for O(1) priority level selection.
	pub fn ke_schedule_next(&mut self, cpu_id: CpuId) -> Option<ThreadId> {
		if cpu_id >= self.cpus.len() {
			return None;
		}

		// Inspect the currently running thread (if still Running).
		let current_tid = self.cpus[cpu_id].current_thread;
		let current_running = current_tid.and_then(|tid| {
			let t = self.threads.get(&tid)?;
			if t.state == KThreadState::Running {
				Some((tid, t.priority, t.quantum <= 0, t.can_run_on(cpu_id)))
			} else {
				None
			}
		});

		// Determine best candidate from Standby (`next_thread`) and `ready_queues`.
		let standby_candidate = self.cpus[cpu_id].next_thread.and_then(|tid| {
			let t = self.threads.get(&tid)?;
			if t.state == KThreadState::Standby && t.can_run_on(cpu_id) {
				Some((tid, t.priority))
			} else {
				None
			}
		});
		let ready_prio = self.highest_eligible_ready_priority(cpu_id);

		// If the current thread is still running, within quantum, and allowed on this CPU,
		// keep it unless a strictly higher-priority candidate is available.
		if let Some((cur_tid, cur_prio, quantum_expired, affinity_ok)) = current_running {
			let best_challenger_prio = match (standby_candidate, ready_prio) {
				(Some((_, sp)), Some(rp)) => Some(sp.max(rp)),
				(Some((_, sp)), None) => Some(sp),
				(None, Some(rp)) => Some(rp),
				(None, None) => None,
			};

			if !quantum_expired && affinity_ok {
				let should_preempt = best_challenger_prio.is_some_and(|p| p > cur_prio);
				if !should_preempt {
					return Some(cur_tid);
				}
			}

			// Move the current thread back to Ready.
			// Preempted threads go to the front of their queue; quantum-expired threads go to the back.
			if let Some(t) = self.threads.get_mut(&cur_tid) {
				t.state = KThreadState::Ready;
				t.current_cpu = None;
				if quantum_expired {
					t.quantum = t.quantum_reset;
				}
			}
			self.cpus[cpu_id].current_thread = None;
			if quantum_expired {
				self.enqueue_ready_back(cur_tid, cur_prio);
			} else {
				self.enqueue_ready_front(cur_tid, cur_prio);
			}
		} else if current_tid.is_some() {
			self.cpus[cpu_id].current_thread = None;
		}

		// Re-evaluate ready priority now that the old current thread may have been re-queued.
		let ready_prio_after = self.highest_eligible_ready_priority(cpu_id);

		let chosen = match (standby_candidate, ready_prio_after) {
			(Some((s_tid, s_prio)), Some(r_prio)) if s_prio >= r_prio => {
				self.cpus[cpu_id].next_thread = None;
				Some(s_tid)
			}
			(Some((s_tid, s_prio)), Some(_)) => {
				// Ready queue has a strictly higher-priority thread; return standby to Ready.
				self.cpus[cpu_id].next_thread = None;
				if let Some(t) = self.threads.get_mut(&s_tid) {
					t.state = KThreadState::Ready;
					t.current_cpu = None;
				}
				self.enqueue_ready_front(s_tid, s_prio);
				self.pop_highest_eligible_ready(cpu_id)
			}
			(Some((s_tid, _)), None) => {
				self.cpus[cpu_id].next_thread = None;
				Some(s_tid)
			}
			(None, Some(_)) => {
				// Clear any stale non-eligible standby pointer.
				if let Some(stale) = self.cpus[cpu_id].next_thread.take() {
					if let Some(t) = self.threads.get_mut(&stale) {
						if t.state == KThreadState::Standby {
							let p = t.priority;
							t.state = KThreadState::Ready;
							t.current_cpu = None;
							self.enqueue_ready_front(stale, p);
						}
					}
				}
				self.pop_highest_eligible_ready(cpu_id)
			}
			(None, None) => None,
		};

		if let Some(tid) = chosen {
			if let Some(t) = self.threads.get_mut(&tid) {
				t.state = KThreadState::Running;
				t.current_cpu = Some(cpu_id);
				t.context_switches = t.context_switches.saturating_add(1);
				if t.quantum <= 0 {
					t.quantum = t.quantum_reset;
				}
			}
			self.cpus[cpu_id].current_thread = Some(tid);
		}
		self.cpus[cpu_id].current_thread
	}

	/// Transitions a thread into `Waiting`, removing it from any CPU or ready queue.
	pub fn block_thread(
		&mut self,
		tid: ThreadId,
		alertable: bool,
		timeout_100ns: Option<u64>,
	) -> bool {
		let (state, prio, cur_cpu) = match self.threads.get(&tid) {
			Some(t) => (t.state, t.priority, t.current_cpu),
			None => return false,
		};
		if state == KThreadState::Terminated {
			return false;
		}
		self.detach_thread(tid, state, prio, cur_cpu);
		if let Some(t) = self.threads.get_mut(&tid) {
			t.state = KThreadState::Waiting;
			t.current_cpu = None;
			t.alertable = alertable;
			t.wait_timeout_100ns = timeout_100ns;
		}
		true
	}

	/// Wakes a waiting thread with `wait_status` and optional I/O priority boost.
	pub fn wake_thread(
		&mut self,
		tid: ThreadId,
		wait_status: u32,
		priority_boost: u8,
	) -> Option<CpuId> {
		let is_waiting = self
			.threads
			.get(&tid)
			.is_some_and(|t| t.state == KThreadState::Waiting);
		if !is_waiting {
			return None;
		}
		if let Some(t) = self.threads.get_mut(&tid) {
			t.wait_status = wait_status;
			t.alertable = false;
			t.wait_timeout_100ns = None;
		}
		if priority_boost > 0 {
			self.ke_boost_priority_thread(tid, priority_boost);
		}
		self.make_ready(tid)
	}

	/// Transitions a thread to `Transition` state (for example while its stack is paged in).
	pub fn set_transition(&mut self, tid: ThreadId) -> bool {
		let (state, prio, cur_cpu) = match self.threads.get(&tid) {
			Some(t) => (t.state, t.priority, t.current_cpu),
			None => return false,
		};
		if state == KThreadState::Terminated {
			return false;
		}
		self.detach_thread(tid, state, prio, cur_cpu);
		if let Some(t) = self.threads.get_mut(&tid) {
			t.state = KThreadState::Transition;
			t.current_cpu = None;
		}
		true
	}

	/// Marks a thread as `Terminated`, removing it from all queues and processors.
	pub fn terminate_thread(&mut self, tid: ThreadId) -> bool {
		let (state, prio, cur_cpu) = match self.threads.get(&tid) {
			Some(t) => (t.state, t.priority, t.current_cpu),
			None => return false,
		};
		self.detach_thread(tid, state, prio, cur_cpu);
		if let Some(t) = self.threads.get_mut(&tid) {
			t.state = KThreadState::Terminated;
			t.current_cpu = None;
			t.alertable = false;
			t.wait_timeout_100ns = None;
		}
		true
	}

	/// Alerts a thread. If it is currently in an alertable wait, wakes it with `STATUS_ALERTED`.
	pub fn alert_thread(&mut self, tid: ThreadId) -> bool {
		let should_wake = match self.threads.get_mut(&tid) {
			Some(t) => {
				if t.state == KThreadState::Terminated {
					return false;
				}
				if t.state == KThreadState::Waiting && t.alertable {
					t.alerted = false;
					true
				} else {
					t.alerted = true;
					false
				}
			}
			None => return false,
		};
		if should_wake {
			self.wake_thread(tid, STATUS_ALERTED, 0);
		}
		true
	}

	/// Selects the best SMP processor for `tid` respecting `ideal_processor` and `affinity_mask`.
	pub fn select_best_cpu_for_thread(&self, tid: ThreadId) -> Option<CpuId> {
		let t = self.threads.get(&tid)?;
		let ideal = t.ideal_processor;
		// 1. Prefer ideal processor if it is idle.
		if ideal < self.cpus.len()
			&& t.can_run_on(ideal)
			&& self.cpus[ideal].current_thread.is_none()
			&& self.cpus[ideal].next_thread.is_none()
		{
			return Some(ideal);
		}
		// 2. Otherwise any idle CPU within affinity mask.
		for cpu in &self.cpus {
			if t.can_run_on(cpu.cpu_id)
				&& cpu.current_thread.is_none()
				&& cpu.next_thread.is_none()
			{
				return Some(cpu.cpu_id);
			}
		}
		// 3. Otherwise the eligible CPU running the lowest-priority thread (tie-break to ideal).
		let mut best: Option<(CpuId, u8)> = None;
		for cpu in &self.cpus {
			if !t.can_run_on(cpu.cpu_id) {
				continue;
			}
			let eff_prio = self.effective_cpu_priority(cpu.cpu_id);
			match best {
				None => best = Some((cpu.cpu_id, eff_prio)),
				Some((_, best_prio)) => {
					if eff_prio < best_prio || (eff_prio == best_prio && cpu.cpu_id == ideal) {
						best = Some((cpu.cpu_id, eff_prio));
					}
				}
			}
		}
		best.map(|(c, _)| c)
	}

	fn normalize_affinity(&self, mask: u64) -> u64 {
		let online = self.online_cpu_mask();
		let effective = mask & online;
		if effective == 0 {
			online
		} else {
			effective
		}
	}

	fn effective_cpu_priority(&self, cpu_id: CpuId) -> u8 {
		let cpu = &self.cpus[cpu_id];
		let standby_p = cpu
			.next_thread
			.and_then(|id| self.threads.get(&id))
			.map(|t| t.priority);
		let cur_p = cpu
			.current_thread
			.and_then(|id| self.threads.get(&id))
			.map(|t| t.priority);
		match (standby_p, cur_p) {
			(Some(a), Some(b)) => a.max(b),
			(Some(a), None) => a,
			(None, Some(b)) => b,
			(None, None) => 0,
		}
	}

	fn select_preempt_cpu(&self, tid: ThreadId, priority: u8) -> Option<CpuId> {
		let t = self.threads.get(&tid)?;
		let ideal = t.ideal_processor;

		// Prefer ideal CPU if completely idle.
		if ideal < self.cpus.len()
			&& t.can_run_on(ideal)
			&& self.cpus[ideal].current_thread.is_none()
			&& self.cpus[ideal].next_thread.is_none()
		{
			return Some(ideal);
		}
		// Any idle CPU within affinity mask.
		for cpu in &self.cpus {
			if t.can_run_on(cpu.cpu_id)
				&& cpu.current_thread.is_none()
				&& cpu.next_thread.is_none()
			{
				return Some(cpu.cpu_id);
			}
		}
		// Preempt the eligible CPU running the lowest priority strictly below `priority`.
		let mut victim: Option<(CpuId, u8)> = None;
		for cpu in &self.cpus {
			if !t.can_run_on(cpu.cpu_id) {
				continue;
			}
			let eff_prio = self.effective_cpu_priority(cpu.cpu_id);
			if priority > eff_prio {
				match victim {
					None => victim = Some((cpu.cpu_id, eff_prio)),
					Some((_, vp)) if eff_prio < vp => victim = Some((cpu.cpu_id, eff_prio)),
					Some((_, vp)) if eff_prio == vp && cpu.cpu_id == ideal => {
						victim = Some((cpu.cpu_id, eff_prio));
					}
					_ => {}
				}
			}
		}
		victim.map(|(c, _)| c)
	}

	fn detach_thread(
		&mut self,
		tid: ThreadId,
		state: KThreadState,
		prio: u8,
		cur_cpu: Option<CpuId>,
	) {
		match state {
			KThreadState::Ready => {
				self.remove_from_ready_queue(tid, prio);
			}
			KThreadState::Running => {
				if let Some(c) = cur_cpu {
					if c < self.cpus.len() && self.cpus[c].current_thread == Some(tid) {
						self.cpus[c].current_thread = None;
					}
				}
			}
			KThreadState::Standby => {
				if let Some(c) = cur_cpu {
					if c < self.cpus.len() && self.cpus[c].next_thread == Some(tid) {
						self.cpus[c].next_thread = None;
					}
				}
			}
			_ => {}
		}
	}

	fn enqueue_ready_back(&mut self, tid: ThreadId, priority: u8) {
		let idx = (priority.min(HIGH_PRIORITY)) as usize;
		self.ready_queues[idx].push_back(tid);
		self.ready_summary |= 1u32 << idx;
	}

	fn enqueue_ready_front(&mut self, tid: ThreadId, priority: u8) {
		let idx = (priority.min(HIGH_PRIORITY)) as usize;
		self.ready_queues[idx].push_front(tid);
		self.ready_summary |= 1u32 << idx;
	}

	fn remove_from_ready_queue(&mut self, tid: ThreadId, priority: u8) {
		let idx = (priority.min(HIGH_PRIORITY)) as usize;
		if let Some(pos) = self.ready_queues[idx].iter().position(|&id| id == tid) {
			self.ready_queues[idx].remove(pos);
		}
		if self.ready_queues[idx].is_empty() {
			self.ready_summary &= !(1u32 << idx);
		}
	}

	fn has_eligible_ready_thread(&self, cpu_id: CpuId) -> bool {
		self.highest_eligible_ready_priority(cpu_id).is_some()
	}

	/// Scans `ready_summary` from MSB using `leading_zeros()` to find the highest priority
	/// level containing at least one thread whose `affinity_mask` includes `cpu_id`.
	fn highest_eligible_ready_priority(&self, cpu_id: CpuId) -> Option<u8> {
		let mut mask = self.ready_summary;
		while mask != 0 {
			let prio = (31 - mask.leading_zeros()) as usize;
			let has_match = self.ready_queues[prio]
				.iter()
				.any(|tid| self.threads.get(tid).is_some_and(|t| t.can_run_on(cpu_id)));
			if has_match {
				return Some(prio as u8);
			}
			mask &= !(1u32 << prio);
		}
		None
	}

	fn pop_highest_eligible_ready(&mut self, cpu_id: CpuId) -> Option<ThreadId> {
		let mut mask = self.ready_summary;
		while mask != 0 {
			let prio = (31 - mask.leading_zeros()) as usize;
			if let Some(pos) = self.ready_queues[prio]
				.iter()
				.position(|tid| self.threads.get(tid).is_some_and(|t| t.can_run_on(cpu_id)))
			{
				let tid = self.ready_queues[prio].remove(pos)?;
				if self.ready_queues[prio].is_empty() {
					self.ready_summary &= !(1u32 << prio);
				}
				return Some(tid);
			}
			mask &= !(1u32 << prio);
		}
		None
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn bitmap_highest_priority_o1_selection() {
		let mut sched = KeScheduler::new(1);
		let t_low = sched.create_thread(4, 3, 0, 1);
		let t_mid = sched.create_thread(4, 12, 0, 1);
		let t_rt = sched.create_thread(4, 24, 0, 1);

		// Put t_low running on CPU 0 first, then queue higher priorities.
		assert_eq!(sched.make_ready(t_low), Some(0));
		assert_eq!(sched.ke_schedule_next(0), Some(t_low));

		// t_mid preempts t_low into Standby; t_rt displaces t_mid into Ready.
		assert_eq!(sched.make_ready(t_mid), Some(0));
		assert_eq!(sched.make_ready(t_rt), Some(0));
		assert_eq!(sched.highest_ready_priority(), Some(12));
		assert_eq!(sched.ready_summary(), 1u32 << 12);

		// Dispatch picks t_rt (24), putting t_low (3) back to Ready.
		assert_eq!(sched.ke_schedule_next(0), Some(t_rt));
		assert_eq!(sched.get_thread(t_rt).unwrap().state, KThreadState::Running);
		assert_eq!(sched.highest_ready_priority(), Some(12));

		// Terminate t_rt -> next is t_mid -> terminate t_mid -> next is t_low.
		sched.terminate_thread(t_rt);
		assert_eq!(sched.ke_schedule_next(0), Some(t_mid));
		sched.terminate_thread(t_mid);
		assert_eq!(sched.ke_schedule_next(0), Some(t_low));
	}

	#[test]
	fn quantum_accounting_and_boost_decay() {
		let mut sched = KeScheduler::new(1);
		let t1 = sched.create_thread(10, 8, 0, 1);
		let t2 = sched.create_thread(10, 8, 0, 1);
		sched.make_ready(t1);
		assert_eq!(sched.ke_schedule_next(0), Some(t1));

		// I/O boost by +4 -> priority 12 (variable cap is 15).
		assert_eq!(sched.ke_boost_priority_thread(t1, 4), Some(12));
		assert_eq!(sched.get_thread(t1).unwrap().priority, 12);

		// Boost past 15 is capped at 15 for variable threads.
		assert_eq!(sched.ke_boost_priority_thread(t1, 20), Some(15));
		assert_eq!(sched.get_thread(t1).unwrap().priority, 15);

		// Real-time thread cannot be boosted.
		let t_rt = sched.create_thread(10, 18, 0, 1);
		assert_eq!(sched.ke_boost_priority_thread(t_rt, 5), Some(18));

		// Run t1 for its full quantum (DEFAULT_QUANTUM = 6 ticks).
		sched.make_ready(t2);
		for _ in 0..(DEFAULT_QUANTUM - 1) {
			assert!(!sched.ke_tick(0));
		}
		// Final tick expires quantum and decays priority from 15 -> 14.
		assert!(sched.ke_tick(0));
		assert_eq!(sched.get_thread(t1).unwrap().priority, 14);
		// Since 14 > 8, t1 still wins next schedule with refreshed quantum.
		assert_eq!(sched.ke_schedule_next(0), Some(t1));
		assert_eq!(sched.get_thread(t1).unwrap().quantum, DEFAULT_QUANTUM);
	}

	#[test]
	fn smp_affinity_and_ideal_processor() {
		let mut sched = KeScheduler::new(4);
		// Thread pinned strictly to CPU 2.
		let t_cpu2 = sched.create_thread(20, 10, 2, 1u64 << 2);
		// Thread allowed on CPUs 0 and 1, ideal = 1.
		let t_cpu1 = sched.create_thread(20, 10, 1, 0b0011);

		assert_eq!(sched.select_best_cpu_for_thread(t_cpu2), Some(2));
		assert_eq!(sched.select_best_cpu_for_thread(t_cpu1), Some(1));

		assert_eq!(sched.make_ready(t_cpu2), Some(2));
		assert_eq!(sched.make_ready(t_cpu1), Some(1));

		// CPU 0 has no eligible threads (t_cpu1 is Standby on CPU 1, t_cpu2 pinned to CPU 2).
		assert_eq!(sched.ke_schedule_next(0), None);
		assert_eq!(sched.ke_schedule_next(2), Some(t_cpu2));
		assert_eq!(sched.ke_schedule_next(1), Some(t_cpu1));

		// Round-robin on CPU 2 with another thread pinned to CPU 2.
		let t_cpu2_b = sched.create_thread(20, 10, 2, 1u64 << 2);
		assert_eq!(sched.make_ready(t_cpu2_b), None);
		for _ in 0..DEFAULT_QUANTUM {
			sched.ke_tick(2);
		}
		assert_eq!(sched.ke_schedule_next(2), Some(t_cpu2_b));
	}

	#[test]
	fn state_transitions_and_alerting() {
		let mut sched = KeScheduler::new(1);
		let t1 = sched.create_thread(30, 8, 0, 1);
		assert_eq!(sched.get_thread(t1).unwrap().state, KThreadState::Initialized);

		assert!(sched.set_transition(t1));
		assert_eq!(sched.get_thread(t1).unwrap().state, KThreadState::Transition);

		sched.make_ready(t1);
		assert_eq!(sched.ke_schedule_next(0), Some(t1));
		assert!(sched.block_thread(t1, true, Some(5000)));
		assert_eq!(sched.get_thread(t1).unwrap().state, KThreadState::Waiting);

		assert!(sched.alert_thread(t1));
		let t = sched.get_thread(t1).unwrap();
		assert_eq!(t.wait_status, STATUS_ALERTED);
		assert!(t.state == KThreadState::Standby || t.state == KThreadState::Ready);
	}
}
