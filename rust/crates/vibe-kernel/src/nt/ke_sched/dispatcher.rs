//! NT Kernel Dispatcher Objects (`KEvent`, `KMutant`, `KSemaphore`, `KTimer`)
//! and wait primitives (`ke_wait_for_single_object`, `ke_wait_for_multiple_objects`).

use alloc::collections::BTreeMap;
use alloc::vec::Vec;

use super::scheduler::{KeScheduler, KThreadState, ThreadId};
use super::{
	STATUS_ABANDONED_WAIT_0, STATUS_ALERTED, STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER,
	STATUS_MUTANT_LIMIT_EXCEEDED, STATUS_MUTANT_NOT_OWNED, STATUS_OBJECT_TYPE_MISMATCH,
	STATUS_SEMAPHORE_LIMIT_EXCEEDED, STATUS_TIMEOUT, STATUS_USER_APC, STATUS_WAIT_0,
};

pub type DispatcherHandle = u32;

/// Maximum objects allowed in a single `ke_wait_for_multiple_objects` call (NT `MAXIMUM_WAIT_OBJECTS`).
pub const MAXIMUM_WAIT_OBJECTS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventType {
	/// Manual-reset event: stays signaled until explicitly reset and wakes all waiters.
	NotificationEvent,
	/// Auto-reset event: wakes a single waiter and resets to nonsignaled automatically.
	SynchronizationEvent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimerType {
	/// Manual-reset timer: remains signaled until re-armed or cancelled; wakes all waiters.
	NotificationTimer,
	/// Auto-reset timer: wakes one waiter per expiration and resets automatically.
	SynchronizationTimer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitType {
	WaitAll,
	WaitAny,
}

/// Immediate outcome of `ke_wait_for_single_object` / `ke_wait_for_multiple_objects`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitResult {
	/// Wait completed immediately without blocking; carries the resulting `NTSTATUS`.
	Signaled(u32),
	/// Thread was moved to `KThreadState::Waiting` and registered on the target object(s).
	Blocked,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KEvent {
	pub event_type: EventType,
	pub signal_state: i32,
}

impl KEvent {
	pub fn new(event_type: EventType, initial_state: bool) -> Self {
		Self {
			event_type,
			signal_state: if initial_state { 1 } else { 0 },
		}
	}

	pub fn is_signaled(&self) -> bool {
		self.signal_state > 0
	}
}

/// NT Kernel Mutant (`KMUTANT`): recursive owner-tracked mutex with abandonment detection.
///
/// Follows NT conventions: `signal_state == 1` when free, `0` when acquired once,
/// `-1` when acquired twice recursively, and so on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KMutant {
	pub signal_state: i32,
	pub owner_thread: Option<ThreadId>,
	pub abandoned: bool,
}

impl KMutant {
	pub fn new(initial_owner: Option<ThreadId>) -> Self {
		match initial_owner {
			Some(tid) => Self {
				signal_state: 0,
				owner_thread: Some(tid),
				abandoned: false,
			},
			None => Self {
				signal_state: 1,
				owner_thread: None,
				abandoned: false,
			},
		}
	}

	pub fn is_signaled_for(&self, tid: ThreadId) -> bool {
		self.signal_state > 0 || self.owner_thread == Some(tid)
	}
}

/// NT Kernel Semaphore (`KSEMAPHORE`) with bounded `count <= limit`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KSemaphore {
	pub count: i32,
	pub limit: i32,
}

impl KSemaphore {
	pub fn new(initial_count: i32, limit: i32) -> Result<Self, u32> {
		if limit <= 0 || initial_count < 0 || initial_count > limit {
			return Err(STATUS_INVALID_PARAMETER);
		}
		Ok(Self {
			count: initial_count,
			limit,
		})
	}

	pub fn is_signaled(&self) -> bool {
		self.count > 0
	}
}

/// NT Kernel Timer (`KTIMER`) supporting one-shot and periodic firing plus optional DPC ID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KTimer {
	pub timer_type: TimerType,
	pub signal_state: i32,
	pub due_time_ns: Option<u64>,
	pub period_ns: u64,
	pub dpc_id: Option<u64>,
}

impl KTimer {
	pub fn new(timer_type: TimerType) -> Self {
		Self {
			timer_type,
			signal_state: 0,
			due_time_ns: None,
			period_ns: 0,
			dpc_id: None,
		}
	}

	pub fn is_signaled(&self) -> bool {
		self.signal_state > 0
	}

	pub fn is_armed(&self) -> bool {
		self.due_time_ns.is_some()
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DispatcherObject {
	Event(KEvent),
	Mutant(KMutant),
	Semaphore(KSemaphore),
	Timer(KTimer),
}

impl DispatcherObject {
	fn is_signaled_for(&self, tid: ThreadId) -> bool {
		match self {
			Self::Event(e) => e.is_signaled(),
			Self::Mutant(m) => m.is_signaled_for(tid),
			Self::Semaphore(s) => s.is_signaled(),
			Self::Timer(t) => t.is_signaled(),
		}
	}

	/// Consumes/acquires the object for `tid`. Returns `Ok(abandoned)` on success.
	fn acquire_for(&mut self, tid: ThreadId) -> Result<bool, u32> {
		match self {
			Self::Event(e) => {
				if e.event_type == EventType::SynchronizationEvent {
					e.signal_state = 0;
				}
				Ok(false)
			}
			Self::Mutant(m) => {
				if m.owner_thread == Some(tid) {
					m.signal_state = m
						.signal_state
						.checked_sub(1)
						.ok_or(STATUS_MUTANT_LIMIT_EXCEEDED)?;
					Ok(false)
				} else {
					let was_abandoned = m.abandoned;
					m.abandoned = false;
					m.owner_thread = Some(tid);
					m.signal_state = 0;
					Ok(was_abandoned)
				}
			}
			Self::Semaphore(s) => {
				s.count -= 1;
				Ok(false)
			}
			Self::Timer(t) => {
				if t.timer_type == TimerType::SynchronizationTimer {
					t.signal_state = 0;
				}
				Ok(false)
			}
		}
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct WaitBlock {
	tid: ThreadId,
	handles: Vec<DispatcherHandle>,
	wait_type: WaitType,
	alertable: bool,
	deadline_100ns: Option<u64>,
}

/// Manages kernel dispatcher objects, active wait blocks, and monotonic timer advancement.
#[derive(Debug, Clone, Default)]
pub struct DispatcherTable {
	objects: BTreeMap<DispatcherHandle, DispatcherObject>,
	waiters: Vec<WaitBlock>,
	next_handle: DispatcherHandle,
	now_100ns: u64,
}

impl DispatcherTable {
	pub fn new() -> Self {
		Self {
			objects: BTreeMap::new(),
			waiters: Vec::new(),
			next_handle: 1,
			now_100ns: 0,
		}
	}

	pub fn now_100ns(&self) -> u64 {
		self.now_100ns
	}

	pub fn set_now_100ns(&mut self, now_100ns: u64) {
		self.now_100ns = now_100ns;
	}

	pub fn get(&self, handle: DispatcherHandle) -> Option<&DispatcherObject> {
		self.objects.get(&handle)
	}

	pub fn waiter_count(&self) -> usize {
		self.waiters.len()
	}

	fn alloc_handle(&mut self, obj: DispatcherObject) -> DispatcherHandle {
		let h = self.next_handle;
		self.next_handle = self.next_handle.saturating_add(1);
		self.objects.insert(h, obj);
		h
	}

	pub fn create_event(
		&mut self,
		event_type: EventType,
		initial_state: bool,
	) -> DispatcherHandle {
		self.alloc_handle(DispatcherObject::Event(KEvent::new(
			event_type,
			initial_state,
		)))
	}

	pub fn create_mutant(&mut self, initial_owner: Option<ThreadId>) -> DispatcherHandle {
		self.alloc_handle(DispatcherObject::Mutant(KMutant::new(initial_owner)))
	}

	pub fn create_semaphore(
		&mut self,
		initial_count: i32,
		limit: i32,
	) -> Result<DispatcherHandle, u32> {
		let sem = KSemaphore::new(initial_count, limit)?;
		Ok(self.alloc_handle(DispatcherObject::Semaphore(sem)))
	}

	pub fn create_timer(&mut self, timer_type: TimerType) -> DispatcherHandle {
		self.alloc_handle(DispatcherObject::Timer(KTimer::new(timer_type)))
	}

	pub fn close_handle(&mut self, handle: DispatcherHandle) -> bool {
		self.objects.remove(&handle).is_some()
	}

	/// Signals a `KEvent`, waking eligible waiting threads. Returns the previous signal state.
	pub fn ke_set_event(
		&mut self,
		handle: DispatcherHandle,
		increment: u8,
		sched: &mut KeScheduler,
	) -> Result<i32, u32> {
		let prev = match self.objects.get_mut(&handle) {
			Some(DispatcherObject::Event(e)) => {
				let p = e.signal_state;
				e.signal_state = 1;
				p
			}
			Some(_) => return Err(STATUS_OBJECT_TYPE_MISMATCH),
			None => return Err(STATUS_INVALID_HANDLE),
		};
		self.satisfy_waiters_for(handle, increment, sched);
		Ok(prev)
	}

	/// Resets a `KEvent` to the nonsignaled state. Returns the previous signal state.
	pub fn ke_reset_event(&mut self, handle: DispatcherHandle) -> Result<i32, u32> {
		match self.objects.get_mut(&handle) {
			Some(DispatcherObject::Event(e)) => {
				let p = e.signal_state;
				e.signal_state = 0;
				Ok(p)
			}
			Some(_) => Err(STATUS_OBJECT_TYPE_MISMATCH),
			None => Err(STATUS_INVALID_HANDLE),
		}
	}

	/// Sets a `KEvent`, wakes all eligible waiters immediately, and resets it to nonsignaled.
	pub fn ke_pulse_event(
		&mut self,
		handle: DispatcherHandle,
		increment: u8,
		sched: &mut KeScheduler,
	) -> Result<i32, u32> {
		let prev = match self.objects.get_mut(&handle) {
			Some(DispatcherObject::Event(e)) => {
				let p = e.signal_state;
				e.signal_state = 1;
				p
			}
			Some(_) => return Err(STATUS_OBJECT_TYPE_MISMATCH),
			None => return Err(STATUS_INVALID_HANDLE),
		};
		self.satisfy_waiters_for(handle, increment, sched);
		if let Some(DispatcherObject::Event(e)) = self.objects.get_mut(&handle) {
			e.signal_state = 0;
		}
		Ok(prev)
	}

	/// Releases one recursive acquisition of a `KMutant` owned by `tid`.
	/// Returns the previous `signal_state`.
	pub fn ke_release_mutant(
		&mut self,
		handle: DispatcherHandle,
		tid: ThreadId,
		increment: u8,
		sched: &mut KeScheduler,
	) -> Result<i32, u32> {
		let (prev, became_free) = match self.objects.get_mut(&handle) {
			Some(DispatcherObject::Mutant(m)) => {
				if m.owner_thread != Some(tid) {
					return Err(STATUS_MUTANT_NOT_OWNED);
				}
				let p = m.signal_state;
				m.signal_state += 1;
				if m.signal_state >= 1 {
					m.signal_state = 1;
					m.owner_thread = None;
					(p, true)
				} else {
					(p, false)
				}
			}
			Some(_) => return Err(STATUS_OBJECT_TYPE_MISMATCH),
			None => return Err(STATUS_INVALID_HANDLE),
		};
		if became_free {
			self.satisfy_waiters_for(handle, increment, sched);
		}
		Ok(prev)
	}

	/// Releases `adjustment` units to a `KSemaphore` with overflow protection against `limit`.
	/// Returns the previous count.
	pub fn ke_release_semaphore(
		&mut self,
		handle: DispatcherHandle,
		adjustment: i32,
		increment: u8,
		sched: &mut KeScheduler,
	) -> Result<i32, u32> {
		if adjustment <= 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let prev = match self.objects.get_mut(&handle) {
			Some(DispatcherObject::Semaphore(s)) => {
				let next = s
					.count
					.checked_add(adjustment)
					.ok_or(STATUS_SEMAPHORE_LIMIT_EXCEEDED)?;
				if next > s.limit {
					return Err(STATUS_SEMAPHORE_LIMIT_EXCEEDED);
				}
				let p = s.count;
				s.count = next;
				p
			}
			Some(_) => return Err(STATUS_OBJECT_TYPE_MISMATCH),
			None => return Err(STATUS_INVALID_HANDLE),
		};
		self.satisfy_waiters_for(handle, increment, sched);
		Ok(prev)
	}

	/// Arms or re-arms a `KTimer` for `due_time_ns` (and optional `period_ns` and `dpc_id`).
	/// Returns whether the timer was previously armed.
	pub fn ke_set_timer_ex(
		&mut self,
		handle: DispatcherHandle,
		due_time_ns: u64,
		period_ns: u64,
		dpc_id: Option<u64>,
	) -> Result<bool, u32> {
		match self.objects.get_mut(&handle) {
			Some(DispatcherObject::Timer(t)) => {
				let was_armed = t.due_time_ns.is_some();
				t.signal_state = 0;
				t.due_time_ns = Some(due_time_ns);
				t.period_ns = period_ns;
				t.dpc_id = dpc_id;
				Ok(was_armed)
			}
			Some(_) => Err(STATUS_OBJECT_TYPE_MISMATCH),
			None => Err(STATUS_INVALID_HANDLE),
		}
	}

	/// Cancels an armed `KTimer`. Returns whether the timer was armed.
	pub fn ke_cancel_timer(&mut self, handle: DispatcherHandle) -> Result<bool, u32> {
		match self.objects.get_mut(&handle) {
			Some(DispatcherObject::Timer(t)) => {
				let was_armed = t.due_time_ns.is_some();
				t.due_time_ns = None;
				t.period_ns = 0;
				Ok(was_armed)
			}
			Some(_) => Err(STATUS_OBJECT_TYPE_MISMATCH),
			None => Err(STATUS_INVALID_HANDLE),
		}
	}

	/// Advances monotonic time to `now_ns`, fires expired timers (re-arming periodic ones),
	/// expires timed-out wait blocks with `STATUS_TIMEOUT`, and returns any triggered DPC IDs.
	pub fn advance_timers(&mut self, now_ns: u64, sched: &mut KeScheduler) -> Vec<u64> {
		self.now_100ns = now_ns / 100;

		let mut expired_timers: Vec<(DispatcherHandle, Option<u64>)> = Vec::new();
		for (&handle, obj) in self.objects.iter_mut() {
			if let DispatcherObject::Timer(t) = obj {
				if let Some(due) = t.due_time_ns {
					if due <= now_ns {
						t.signal_state = 1;
						expired_timers.push((handle, t.dpc_id));
						if t.period_ns > 0 {
							let mut next_due = due.saturating_add(t.period_ns);
							while next_due <= now_ns {
								next_due = next_due.saturating_add(t.period_ns);
							}
							t.due_time_ns = Some(next_due);
						} else {
							t.due_time_ns = None;
						}
					}
				}
			}
		}

		let mut fired_dpcs = Vec::new();
		for (handle, dpc_id) in expired_timers {
			if let Some(id) = dpc_id {
				fired_dpcs.push(id);
			}
			self.satisfy_waiters_for(handle, 0, sched);
		}

		// Expire any remaining wait blocks whose deadline has passed.
		let now_100ns = self.now_100ns;
		let mut timed_out_tids = Vec::new();
		self.waiters.retain(|wb| {
			if let Some(dl) = wb.deadline_100ns {
				if dl <= now_100ns {
					timed_out_tids.push(wb.tid);
					return false;
				}
			}
			true
		});
		for tid in timed_out_tids {
			sched.wake_thread(tid, STATUS_TIMEOUT, 0);
		}

		fired_dpcs
	}

	/// Waits on a single dispatcher object.
	///
	/// `timeout_100ns`: `None` = infinite, `Some(0)` = immediate poll,
	/// `Some(t < 0)` = relative duration in 100ns ticks, `Some(t > 0)` = absolute 100ns deadline.
	pub fn ke_wait_for_single_object(
		&mut self,
		tid: ThreadId,
		handle: DispatcherHandle,
		alertable: bool,
		timeout_100ns: Option<i64>,
		sched: &mut KeScheduler,
	) -> WaitResult {
		self.ke_wait_for_multiple_objects(
			tid,
			&[handle],
			WaitType::WaitAny,
			alertable,
			timeout_100ns,
			sched,
		)
	}

	/// Waits on one or more dispatcher objects (`WaitAny` or `WaitAll`).
	pub fn ke_wait_for_multiple_objects(
		&mut self,
		tid: ThreadId,
		handles: &[DispatcherHandle],
		wait_type: WaitType,
		alertable: bool,
		timeout_100ns: Option<i64>,
		sched: &mut KeScheduler,
	) -> WaitResult {
		if handles.is_empty() || handles.len() > MAXIMUM_WAIT_OBJECTS {
			return WaitResult::Signaled(STATUS_INVALID_PARAMETER);
		}

		// Validate all handles exist.
		for &h in handles {
			if !self.objects.contains_key(&h) {
				return WaitResult::Signaled(STATUS_INVALID_HANDLE);
			}
		}

		// NT rejects duplicate handles in a WaitAll array.
		if wait_type == WaitType::WaitAll {
			for i in 0..handles.len() {
				for j in (i + 1)..handles.len() {
					if handles[i] == handles[j] {
						return WaitResult::Signaled(STATUS_INVALID_PARAMETER);
					}
				}
			}
		}

		// Check pending alert before blocking.
		if alertable {
			if let Some(t) = sched.get_thread_mut(tid) {
				if t.alerted {
					t.alerted = false;
					t.wait_status = STATUS_ALERTED;
					return WaitResult::Signaled(STATUS_ALERTED);
				}
			}
		}

		// Attempt immediate satisfaction.
		if let Some(status) = self.try_satisfy(tid, handles, wait_type) {
			if let Some(t) = sched.get_thread_mut(tid) {
				t.wait_status = status;
			}
			return WaitResult::Signaled(status);
		}

		// Compute deadline from NT timeout convention.
		let deadline = match timeout_100ns {
			None => None,
			Some(0) => {
				if let Some(t) = sched.get_thread_mut(tid) {
					t.wait_status = STATUS_TIMEOUT;
				}
				return WaitResult::Signaled(STATUS_TIMEOUT);
			}
			Some(rel) if rel < 0 => {
				let delta = rel.unsigned_abs();
				Some(self.now_100ns.saturating_add(delta))
			}
			Some(abs) => {
				let target = abs as u64;
				if target <= self.now_100ns {
					if let Some(t) = sched.get_thread_mut(tid) {
						t.wait_status = STATUS_TIMEOUT;
					}
					return WaitResult::Signaled(STATUS_TIMEOUT);
				}
				Some(target)
			}
		};

		// Block the thread and register its wait block.
		sched.block_thread(tid, alertable, deadline);
		self.waiters.push(WaitBlock {
			tid,
			handles: handles.to_vec(),
			wait_type,
			alertable,
			deadline_100ns: deadline,
		});
		WaitResult::Blocked
	}

	/// Cancels any active wait for `tid`. Returns true if a wait block was removed.
	pub fn cancel_wait(&mut self, tid: ThreadId) -> bool {
		let before = self.waiters.len();
		self.waiters.retain(|wb| wb.tid != tid);
		self.waiters.len() < before
	}

	/// Interrupts a thread blocked in an alertable wait to deliver a User APC (`STATUS_USER_APC`).
	pub fn wake_for_user_apc(&mut self, tid: ThreadId, sched: &mut KeScheduler) -> bool {
		let pos = self
			.waiters
			.iter()
			.position(|wb| wb.tid == tid && wb.alertable);
		if let Some(idx) = pos {
			self.waiters.remove(idx);
			sched.wake_thread(tid, STATUS_USER_APC, 0);
			true
		} else {
			false
		}
	}

	/// Handles thread termination: removes its wait blocks and abandons every `KMutant`
	/// owned by `tid`, waking the next waiter with `STATUS_ABANDONED_WAIT_0 + index`.
	/// Returns the number of abandoned mutants.
	pub fn on_thread_terminated(&mut self, tid: ThreadId, sched: &mut KeScheduler) -> usize {
		self.cancel_wait(tid);

		let mut abandoned_handles = Vec::new();
		for (&handle, obj) in self.objects.iter_mut() {
			if let DispatcherObject::Mutant(m) = obj {
				if m.owner_thread == Some(tid) {
					m.owner_thread = None;
					m.signal_state = 1;
					m.abandoned = true;
					abandoned_handles.push(handle);
				}
			}
		}

		let count = abandoned_handles.len();
		for handle in abandoned_handles {
			self.satisfy_waiters_for(handle, 0, sched);
		}
		count
	}

	fn try_satisfy(
		&mut self,
		tid: ThreadId,
		handles: &[DispatcherHandle],
		wait_type: WaitType,
	) -> Option<u32> {
		match wait_type {
			WaitType::WaitAny => {
				for (idx, &h) in handles.iter().enumerate() {
					let signaled = self
						.objects
						.get(&h)
						.is_some_and(|obj| obj.is_signaled_for(tid));
					if signaled {
						let obj = self.objects.get_mut(&h)?;
						match obj.acquire_for(tid) {
							Ok(true) => return Some(STATUS_ABANDONED_WAIT_0 + idx as u32),
							Ok(false) => return Some(STATUS_WAIT_0 + idx as u32),
							Err(status) => return Some(status),
						}
					}
				}
				None
			}
			WaitType::WaitAll => {
				for &h in handles {
					let signaled = self
						.objects
						.get(&h)
						.is_some_and(|obj| obj.is_signaled_for(tid));
					if !signaled {
						return None;
					}
				}
				let mut any_abandoned = false;
				for &h in handles {
					let obj = self.objects.get_mut(&h)?;
					match obj.acquire_for(tid) {
						Ok(abandoned) => any_abandoned |= abandoned,
						Err(status) => return Some(status),
					}
				}
				if any_abandoned {
					Some(STATUS_ABANDONED_WAIT_0)
				} else {
					Some(STATUS_WAIT_0)
				}
			}
		}
	}

	/// Scans waiting threads referencing `signaled_handle` in FIFO order and wakes those whose
	/// wait condition is now satisfied.
	fn satisfy_waiters_for(
		&mut self,
		signaled_handle: DispatcherHandle,
		increment: u8,
		sched: &mut KeScheduler,
	) {
		let mut i = 0;
		while i < self.waiters.len() {
			if !self.waiters[i].handles.contains(&signaled_handle) {
				i += 1;
				continue;
			}
			let tid = self.waiters[i].tid;
			// Drop stale wait blocks for threads no longer Waiting.
			if sched
				.get_thread(tid)
				.is_none_or(|t| t.state != KThreadState::Waiting)
			{
				self.waiters.remove(i);
				continue;
			}
			let handles = self.waiters[i].handles.clone();
			let wait_type = self.waiters[i].wait_type;
			if let Some(status) = self.try_satisfy(tid, &handles, wait_type) {
				self.waiters.remove(i);
				sched.wake_thread(tid, status, increment);
			} else {
				i += 1;
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use alloc::vec;
	use super::*;

	#[test]
	fn event_notification_and_synchronization() {
		let mut sched = KeScheduler::new(1);
		let mut disp = DispatcherTable::new();

		let t1 = sched.create_thread(1, 8, 0, 1);
		let t2 = sched.create_thread(1, 8, 0, 1);
		sched.make_ready(t1);
		sched.ke_schedule_next(0);

		// NotificationEvent wakes both waiters and remains signaled.
		let ev_notif = disp.create_event(EventType::NotificationEvent, false);
		assert_eq!(
			disp.ke_wait_for_single_object(t1, ev_notif, false, None, &mut sched),
			WaitResult::Blocked
		);
		assert_eq!(
			disp.ke_wait_for_single_object(t2, ev_notif, false, None, &mut sched),
			WaitResult::Blocked
		);
		assert_eq!(disp.ke_set_event(ev_notif, 1, &mut sched), Ok(0));
		assert_eq!(sched.get_thread(t1).unwrap().wait_status, STATUS_WAIT_0);
		assert_eq!(sched.get_thread(t2).unwrap().wait_status, STATUS_WAIT_0);
		assert_eq!(disp.ke_reset_event(ev_notif), Ok(1));

		// SynchronizationEvent wakes only the first waiter and auto-resets.
		let ev_sync = disp.create_event(EventType::SynchronizationEvent, false);
		assert_eq!(
			disp.ke_wait_for_single_object(t1, ev_sync, false, None, &mut sched),
			WaitResult::Blocked
		);
		assert_eq!(
			disp.ke_wait_for_single_object(t2, ev_sync, false, None, &mut sched),
			WaitResult::Blocked
		);
		assert_eq!(disp.ke_set_event(ev_sync, 0, &mut sched), Ok(0));
		assert_eq!(sched.get_thread(t1).unwrap().state, KThreadState::Standby);
		assert_eq!(sched.get_thread(t2).unwrap().state, KThreadState::Waiting);

		// Pulse wakes t2 and leaves event nonsignaled.
		assert_eq!(disp.ke_pulse_event(ev_sync, 0, &mut sched), Ok(0));
		assert_ne!(sched.get_thread(t2).unwrap().state, KThreadState::Waiting);
		assert_eq!(disp.ke_reset_event(ev_sync), Ok(0));
	}

	#[test]
	fn mutant_recursion_and_abandonment() {
		let mut sched = KeScheduler::new(1);
		let mut disp = DispatcherTable::new();

		let t1 = sched.create_thread(1, 8, 0, 1);
		let t2 = sched.create_thread(1, 8, 0, 1);
		let m = disp.create_mutant(None);

		// t1 acquires recursively twice.
		assert_eq!(
			disp.ke_wait_for_single_object(t1, m, false, None, &mut sched),
			WaitResult::Signaled(STATUS_WAIT_0)
		);
		assert_eq!(
			disp.ke_wait_for_single_object(t1, m, false, None, &mut sched),
			WaitResult::Signaled(STATUS_WAIT_0)
		);
		// Non-owner cannot release.
		assert_eq!(
			disp.ke_release_mutant(m, t2, 0, &mut sched),
			Err(STATUS_MUTANT_NOT_OWNED)
		);

		// t2 blocks on mutant.
		assert_eq!(
			disp.ke_wait_for_single_object(t2, m, false, None, &mut sched),
			WaitResult::Blocked
		);
		// First release decrements recursion count from -1 -> 0; still owned by t1.
		assert_eq!(disp.ke_release_mutant(m, t1, 0, &mut sched), Ok(-1));
		assert_eq!(sched.get_thread(t2).unwrap().state, KThreadState::Waiting);

		// t1 terminates while still holding mutant -> t2 wakes with STATUS_ABANDONED_WAIT_0.
		sched.terminate_thread(t1);
		assert_eq!(disp.on_thread_terminated(t1, &mut sched), 1);
		assert_eq!(
			sched.get_thread(t2).unwrap().wait_status,
			STATUS_ABANDONED_WAIT_0
		);
		// Ownership transferred to t2, so t2 can now release cleanly.
		assert_eq!(disp.ke_release_mutant(m, t2, 0, &mut sched), Ok(0));
	}

	#[test]
	fn semaphore_count_and_overflow_guard() {
		let mut sched = KeScheduler::new(1);
		let mut disp = DispatcherTable::new();

		let t1 = sched.create_thread(1, 8, 0, 1);
		let t2 = sched.create_thread(1, 8, 0, 1);
		let sem = disp.create_semaphore(1, 2).unwrap();

		// Overflow guard rejects release that exceeds limit.
		assert_eq!(
			disp.ke_release_semaphore(sem, 2, 0, &mut sched),
			Err(STATUS_SEMAPHORE_LIMIT_EXCEEDED)
		);
		assert_eq!(
			disp.ke_wait_for_single_object(t1, sem, false, None, &mut sched),
			WaitResult::Signaled(STATUS_WAIT_0)
		);
		assert_eq!(
			disp.ke_wait_for_single_object(t2, sem, false, None, &mut sched),
			WaitResult::Blocked
		);
		assert_eq!(disp.ke_release_semaphore(sem, 1, 0, &mut sched), Ok(0));
		assert_eq!(sched.get_thread(t2).unwrap().wait_status, STATUS_WAIT_0);
	}

	#[test]
	fn timers_periodic_and_wait_multiple_with_timeout() {
		let mut sched = KeScheduler::new(1);
		let mut disp = DispatcherTable::new();

		let t1 = sched.create_thread(1, 8, 0, 1);
		let t2 = sched.create_thread(1, 8, 0, 1);

		let timer = disp.create_timer(TimerType::SynchronizationTimer);
		let ev = disp.create_event(EventType::NotificationEvent, false);

		// Arm periodic timer at 10_000ns with 5_000ns period and DPC id 77.
		assert_eq!(
			disp.ke_set_timer_ex(timer, 10_000, 5_000, Some(77)),
			Ok(false)
		);

		// t1 waits for BOTH timer and ev (WaitAll).
		assert_eq!(
			disp.ke_wait_for_multiple_objects(
				t1,
				&[timer, ev],
				WaitType::WaitAll,
				false,
				None,
				&mut sched,
			),
			WaitResult::Blocked
		);
		// t2 waits for ev with relative timeout of 50 (100ns ticks = 5_000ns).
		assert_eq!(
			disp.ke_wait_for_single_object(t2, ev, false, Some(-50), &mut sched),
			WaitResult::Blocked
		);

		// Advance to 6_000ns -> t2 times out, timer has not fired yet.
		let dpcs = disp.advance_timers(6_000, &mut sched);
		assert!(dpcs.is_empty());
		assert_eq!(sched.get_thread(t2).unwrap().wait_status, STATUS_TIMEOUT);
		assert_eq!(sched.get_thread(t1).unwrap().state, KThreadState::Waiting);

		// Advance to 10_000ns -> timer fires with DPC 77, re-arms for 15_000ns.
		let dpcs = disp.advance_timers(10_000, &mut sched);
		assert_eq!(dpcs, vec![77]);
		// t1 still waiting because ev is not signaled yet.
		assert_eq!(sched.get_thread(t1).unwrap().state, KThreadState::Waiting);

		// Signal ev -> WaitAll for t1 completes immediately.
		assert_eq!(disp.ke_set_event(ev, 0, &mut sched), Ok(0));
		assert_eq!(sched.get_thread(t1).unwrap().wait_status, STATUS_WAIT_0);

		// Cancel periodic timer.
		assert_eq!(disp.ke_cancel_timer(timer), Ok(true));
		assert!(disp.advance_timers(20_000, &mut sched).is_empty());
	}
}
