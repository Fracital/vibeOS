//! NT Kernel Scheduler, Dispatcher Objects, DPC/APC, and ERESOURCE (`Ke*`).
//!
//! 100% `#![no_std]` + `alloc` implementation of the Windows NT kernel scheduling and
//! synchronization layer.

pub mod dispatcher;
pub mod dpc_apc;
pub mod scheduler;

// NT wait and dispatcher status codes.
pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_WAIT_0: u32 = 0x0000_0000;
pub const STATUS_ABANDONED_WAIT_0: u32 = 0x0000_0080;
pub const STATUS_USER_APC: u32 = 0x0000_00C0;
pub const STATUS_ALERTED: u32 = 0x0000_0101;
pub const STATUS_TIMEOUT: u32 = 0x0000_0102;
pub const STATUS_PENDING: u32 = 0x0000_0103;
pub const STATUS_INVALID_HANDLE: u32 = 0xC000_0008;
pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const STATUS_OBJECT_TYPE_MISMATCH: u32 = 0xC000_0024;
pub const STATUS_MUTANT_NOT_OWNED: u32 = 0xC000_0046;
pub const STATUS_SEMAPHORE_LIMIT_EXCEEDED: u32 = 0xC000_0047;
pub const STATUS_MUTANT_LIMIT_EXCEEDED: u32 = 0xC000_0191;

pub use dispatcher::{
	DispatcherHandle, DispatcherObject, DispatcherTable, EventType, KEvent, KMutant, KSemaphore,
	KTimer, TimerType, WaitResult, WaitType, MAXIMUM_WAIT_OBJECTS,
};
pub use dpc_apc::{
	ApcId, ApcMode, ApcState, DpcDispatcher, DpcId, DpcImportance, DpcQueue, EResource, KApc, KDpc,
};
pub use scheduler::{
	CpuId, KThread, KThreadState, KeScheduler, ProcessorState, ThreadId, DEFAULT_QUANTUM,
	HIGH_PRIORITY, LOW_PRIORITY, LOW_REALTIME_PRIORITY, MAX_CPUS, NUM_PRIORITIES,
};

#[cfg(test)]
mod tests {
	use alloc::vec;
	use alloc::vec::Vec;

	use super::*;

	#[test]
	fn integration_timer_dpc_signals_event_and_preempts_with_boost() {
		let mut sched = KeScheduler::new(2);
		let mut disp = DispatcherTable::new();
		let mut dpcs = DpcDispatcher::new(2);

		// Low-priority worker running on CPU 0 (priority 6).
		let t_bg = sched.create_thread(100, 6, 0, 1);
		// I/O consumer thread (base priority 6, pinned to CPU 0) waiting on an event.
		let t_io = sched.create_thread(100, 6, 0, 1);

		let ev_io = disp.create_event(EventType::SynchronizationEvent, false);
		let timer = disp.create_timer(TimerType::SynchronizationTimer);

		sched.make_ready(t_bg);
		assert_eq!(sched.ke_schedule_next(0), Some(t_bg));

		// t_io blocks waiting on ev_io.
		assert_eq!(
			disp.ke_wait_for_single_object(t_io, ev_io, false, None, &mut sched),
			WaitResult::Blocked
		);

		// Arm timer to expire at 50_000ns with DPC id 42.
		assert_eq!(disp.ke_set_timer_ex(timer, 50_000, 0, Some(42)), Ok(false));

		// Advance clock to 50_000ns: timer fires and yields DPC id 42.
		let fired = disp.advance_timers(50_000, &mut sched);
		assert_eq!(fired, vec![42]);

		// Queue DPC onto CPU 0 and drain it; DPC signals ev_io with +2 I/O boost.
		let dpc = KDpc::new(42, DpcImportance::HighImportance, Some(0), 0x1000, ev_io as u64);
		assert!(dpcs.ke_insert_queue_dpc(0, dpc, 2, 0));

		let ran = dpcs.drain_dpc_queue(0, |d| {
			let handle = d.deferred_context as DispatcherHandle;
			let boost = d.system_arg1 as u8;
			let _ = disp.ke_set_event(handle, boost, &mut sched);
		});
		assert_eq!(ran, 1);

		// t_io was boosted from 6 -> 8, preempting t_bg (priority 6) on CPU 0.
		assert_eq!(sched.get_thread(t_io).unwrap().priority, 8);
		assert_eq!(sched.get_thread(t_io).unwrap().wait_status, STATUS_WAIT_0);
		assert_eq!(sched.ke_schedule_next(0), Some(t_io));
		assert_eq!(sched.get_thread(t_bg).unwrap().state, KThreadState::Ready);
	}

	#[test]
	fn integration_alertable_wait_woken_by_user_apc() {
		let mut sched = KeScheduler::new(1);
		let mut disp = DispatcherTable::new();
		let mut apc_state = ApcState::new();

		let t1 = sched.create_thread(200, 8, 0, 1);
		let ev = disp.create_event(EventType::NotificationEvent, false);

		sched.make_ready(t1);
		assert_eq!(sched.ke_schedule_next(0), Some(t1));

		// t1 enters an alertable wait on an unsignaled event.
		assert_eq!(
			disp.ke_wait_for_single_object(t1, ev, true, None, &mut sched),
			WaitResult::Blocked
		);
		assert_eq!(disp.waiter_count(), 1);

		// Queue a user-mode APC and wake t1 from its alertable wait.
		let uapc = KApc::new_user(99, t1, 0xDEAD, 0xBEEF);
		assert!(apc_state.ke_insert_queue_apc(uapc, 11, 22));
		assert!(disp.wake_for_user_apc(t1, &mut sched));
		assert_eq!(disp.waiter_count(), 0);
		assert_eq!(sched.get_thread(t1).unwrap().wait_status, STATUS_USER_APC);

		// Dispatch t1 and deliver the pending user APC.
		assert_eq!(sched.ke_schedule_next(0), Some(t1));
		let mut delivered = Vec::new();
		assert_eq!(
			apc_state.deliver_user_apcs(true, |a| delivered.push((a.id, a.system_arg1, a.system_arg2))),
			1
		);
		assert_eq!(delivered, vec![(99, 11, 22)]);
	}

	#[test]
	fn integration_eresource_with_scheduler_blocking_and_wakeup() {
		let mut sched = KeScheduler::new(2);
		let mut res = EResource::new();

		let r1 = sched.create_thread(300, 8, 0, 0b11);
		let w1 = sched.create_thread(300, 10, 1, 0b11);
		let r2 = sched.create_thread(300, 8, 0, 0b11);

		// r1 acquires shared on CPU 0.
		sched.make_ready(r1);
		sched.ke_schedule_next(0);
		assert!(res.ex_acquire_resource_shared_lite(r1, true));

		// w1 attempts exclusive, blocks in scheduler.
		sched.make_ready(w1);
		sched.ke_schedule_next(1);
		if !res.ex_acquire_resource_exclusive_lite(w1, true) {
			sched.block_thread(w1, false, None);
		}
		assert_eq!(sched.get_thread(w1).unwrap().state, KThreadState::Waiting);

		// r2 attempts shared, blocked by writer-starvation prevention.
		if !res.ex_acquire_resource_shared_lite(r2, true) {
			sched.block_thread(r2, false, None);
		}
		assert_eq!(sched.get_thread(r2).unwrap().state, KThreadState::Waiting);

		// r1 releases -> w1 wakes and runs on CPU 1.
		for tid in res.ex_release_resource_lite(r1) {
			sched.wake_thread(tid, STATUS_WAIT_0, 0);
		}
		assert_eq!(res.exclusive_owner(), Some(w1));
		assert_eq!(sched.ke_schedule_next(1), Some(w1));

		// w1 releases -> r2 wakes.
		for tid in res.ex_release_resource_lite(w1) {
			sched.wake_thread(tid, STATUS_WAIT_0, 0);
		}
		assert!(res.is_acquired_shared());
		assert_ne!(sched.get_thread(r2).unwrap().state, KThreadState::Waiting);
	}
}
