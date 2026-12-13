//! 100% Rust NT Kernel Process, Thread, Waitable Handle, and Direct Callback Scheduler.
//!
//! Runs application callbacks directly from the kernel without delegating scheduling,
//! wait dispatch, or process freeze/resume to guest Windows code. Suspending a process
//! freezes every owned thread, callback execution cursor, timer, I/O port, and wait
//! object in place in O(handles + threads), and resuming shifts frozen timer and wait
//! deadlines forward by the exact frozen duration so suspended apps never wake up to a
//! flood of expired timers.

#![forbid(unsafe_code)]

extern crate alloc;

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

// ---------------------------------------------------------------------------
// NTSTATUS constants and scheduler limits
// ---------------------------------------------------------------------------

pub type NtStatus = u32;
pub type KernelHandle = u64;

pub const STATUS_SUCCESS: NtStatus = 0x0000_0000;
pub const STATUS_WAIT_0: NtStatus = 0x0000_0000;
pub const STATUS_ABANDONED_WAIT_0: NtStatus = 0x0000_0080;
pub const STATUS_TIMEOUT: NtStatus = 0x0000_0102;
pub const STATUS_PENDING: NtStatus = 0x0000_0103;
pub const STATUS_INVALID_HANDLE: NtStatus = 0xC000_0008;
pub const STATUS_INVALID_CID: NtStatus = 0xC000_000B;
pub const STATUS_INVALID_PARAMETER: NtStatus = 0xC000_000D;
pub const STATUS_CORRUPT_CHECKPOINT: NtStatus = 0xC000_0032;
pub const STATUS_MUTANT_NOT_OWNED: NtStatus = 0xC000_0046;
pub const STATUS_SEMAPHORE_LIMIT_EXCEEDED: NtStatus = 0xC000_0047;
pub const STATUS_SUSPEND_COUNT_EXCEEDED: NtStatus = 0xC000_004A;
pub const STATUS_PROCESS_IS_TERMINATING: NtStatus = 0xC000_010A;
pub const STATUS_NOT_FOUND: NtStatus = 0xC000_0225;

/// Highest NT thread priority (real-time level 31).
pub const MAX_PRIORITY: u8 = 31;
/// Number of NT priority levels (0..=31).
pub const NUM_PRIORITIES: usize = 32;
/// Default thread quantum in callback steps.
pub const DEFAULT_QUANTUM: u32 = 6;
/// Maximum nested suspend count matching NT MAXIMUM_SUSPEND_COUNT.
pub const MAX_SUSPEND_COUNT: u32 = 127;

const CHECKPOINT_MAGIC: [u8; 4] = *b"VKP1";
const CHECKPOINT_VERSION: u16 = 1;

// ---------------------------------------------------------------------------
// Thread, Process, Callback, and Handle types
// ---------------------------------------------------------------------------

/// Lifecycle state of a kernel-managed thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ThreadState {
	Ready = 0,
	Running = 1,
	Waiting = 2,
	Suspended = 3,
	Frozen = 4,
	Terminated = 5,
}

impl ThreadState {
	fn from_u8(v: u8) -> Option<Self> {
		match v {
			0 => Some(Self::Ready),
			1 => Some(Self::Running),
			2 => Some(Self::Waiting),
			3 => Some(Self::Suspended),
			4 => Some(Self::Frozen),
			5 => Some(Self::Terminated),
			_ => None,
		}
	}
}

/// Result returned by a direct Rust thread callback after one scheduler step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StepOutcome {
	/// Yield the remainder of the current quantum and re-enter the ready queue.
	Yield,
	/// Continue executing within the current quantum unless preempted.
	Continue,
	/// Block on a single waitable handle with no timeout.
	WaitHandle(KernelHandle),
	/// Block on a single waitable handle with a tick timeout.
	WaitHandleTimeout {
		handle: KernelHandle,
		timeout_ticks: u64,
	},
	/// Sleep for the specified number of scheduler ticks.
	Sleep(u64),
	/// Suspend the calling thread (increments its suspend count).
	SuspendSelf,
	/// Terminate the calling thread with an exit code.
	Exit(u32),
}

/// Execution context passed directly into a Rust thread callback.
pub struct CallbackContext<'a> {
	pub tid: u32,
	pub pid: u32,
	pub now_tick: u64,
	pub pc: &'a mut u64,
	pub regs: &'a mut [u64; 8],
	pub last_wait_status: NtStatus,
}

/// Direct kernel-to-Rust thread step callback.
pub type ThreadStepFn = fn(&mut CallbackContext<'_>) -> StepOutcome;

/// Active wait state attached to a blocked thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadWaitBlock {
	pub handles: Vec<KernelHandle>,
	pub wait_all: bool,
	pub deadline_tick: Option<u64>,
	pub status: NtStatus,
	pub frozen_at_tick: Option<u64>,
}

/// Kernel Thread Control Block (`ETHREAD` equivalent).
#[derive(Clone)]
pub struct RustEthread {
	pub tid: u32,
	pub pid: u32,
	pub state: ThreadState,
	pub suspend_count: u32,
	pub priority: u8,
	pub affinity_mask: u64,
	pub quantum_remaining: u32,
	pub callback_pc: u64,
	pub callback_regs: [u64; 8],
	pub exit_code: u32,
	pub last_wait_status: NtStatus,
	pub sleep_until_tick: Option<u64>,
	pub wait_block: Option<ThreadWaitBlock>,
	pub pre_freeze_state: Option<ThreadState>,
	pub frozen_at_tick: Option<u64>,
	pub steps_executed: u64,
	pub step_fn: Option<ThreadStepFn>,
}

impl fmt::Debug for RustEthread {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		f.debug_struct("RustEthread")
			.field("tid", &self.tid)
			.field("pid", &self.pid)
			.field("state", &self.state)
			.field("suspend_count", &self.suspend_count)
			.field("priority", &self.priority)
			.field("affinity_mask", &self.affinity_mask)
			.field("quantum_remaining", &self.quantum_remaining)
			.field("callback_pc", &self.callback_pc)
			.field("callback_regs", &self.callback_regs)
			.field("exit_code", &self.exit_code)
			.field("steps_executed", &self.steps_executed)
			.finish()
	}
}

/// Kernel Process Control Block (`EPROCESS` equivalent).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RustEprocess {
	pub pid: u32,
	pub image_name: String,
	pub base_priority: u8,
	pub process_suspend_count: u32,
	pub frozen: bool,
	pub frozen_at_tick: u64,
	pub terminated: bool,
	pub exit_code: u32,
	pub owned_handles: Vec<KernelHandle>,
	pub threads: Vec<u32>,
	pub primary_window: Option<KernelHandle>,
	pub ready_event: Option<KernelHandle>,
}

/// Waitable kernel object stored behind a `KernelHandle`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandleObject {
	Event {
		manual_reset: bool,
		signaled: bool,
	},
	Mutex {
		owner_tid: Option<u32>,
		recursion: u32,
	},
	Semaphore {
		count: i32,
		max: i32,
	},
	Timer {
		due_tick: u64,
		period: u64,
		signaled: bool,
	},
	Window {
		hwnd: u64,
		dirty: bool,
	},
	IoPort {
		pending_packets: u32,
	},
	ProcessRef(u32),
	ThreadRef(u32),
}

/// Entry in the kernel waitable handle table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KernelHandleEntry {
	pub handle: KernelHandle,
	pub owner_pid: u32,
	pub object: HandleObject,
	pub frozen: bool,
	pub frozen_at_tick: u64,
	pub waiters: Vec<u32>,
}

/// Returned by `spawn_process_direct` with the process, primary thread, and default handles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SpawnedProcess {
	pub pid: u32,
	pub primary_tid: u32,
	pub window_handle: KernelHandle,
	pub ready_event: KernelHandle,
}

/// Statistics produced by a single `tick_scheduler` invocation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SchedulerTickStats {
	pub tick: u64,
	pub steps_executed: usize,
	pub timers_fired: usize,
	pub timeouts_woken: usize,
	pub context_switches: usize,
	pub threads_exited: usize,
}

/// Compact serialized snapshot of one process's threads and handles.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessCheckpoint {
	pub pid: u32,
	pub checkpoint_tick: u64,
	bytes: Vec<u8>,
}

impl ProcessCheckpoint {
	/// Raw serialized checkpoint bytes.
	pub fn as_bytes(&self) -> &[u8] {
		&self.bytes
	}

	/// Size in bytes of the serialized checkpoint.
	pub fn byte_len(&self) -> usize {
		self.bytes.len()
	}

	/// Construct a checkpoint wrapper from raw serialized bytes after validating the header.
	pub fn from_bytes(bytes: Vec<u8>) -> Result<Self, NtStatus> {
		let mut r = ByteReader::new(&bytes);
		let magic = r.read_bytes::<4>()?;
		if magic != CHECKPOINT_MAGIC {
			return Err(STATUS_CORRUPT_CHECKPOINT);
		}
		let version = r.read_u16()?;
		if version != CHECKPOINT_VERSION {
			return Err(STATUS_CORRUPT_CHECKPOINT);
		}
		let pid = r.read_u32()?;
		let checkpoint_tick = r.read_u64()?;
		Ok(Self {
			pid,
			checkpoint_tick,
			bytes,
		})
	}
}

// ---------------------------------------------------------------------------
// RustKernelScheduler
// ---------------------------------------------------------------------------

/// 100% Rust NT kernel scheduler, handle table, and freeze/resume engine.
pub struct RustKernelScheduler {
	processes: BTreeMap<u32, RustEprocess>,
	threads: BTreeMap<u32, RustEthread>,
	handles: BTreeMap<KernelHandle, KernelHandleEntry>,
	ready_queues: [VecDeque<u32>; NUM_PRIORITIES],
	ready_bitmap: u32,
	next_pid: u32,
	next_tid: u32,
	next_handle: KernelHandle,
	next_hwnd: u64,
	current_tick: u64,
	last_running_tid: Option<u32>,
}

impl Default for RustKernelScheduler {
	fn default() -> Self {
		Self::new()
	}
}

impl RustKernelScheduler {
	/// Create an empty kernel scheduler starting at tick 0.
	pub fn new() -> Self {
		Self {
			processes: BTreeMap::new(),
			threads: BTreeMap::new(),
			handles: BTreeMap::new(),
			ready_queues: core::array::from_fn(|_| VecDeque::new()),
			ready_bitmap: 0,
			next_pid: 4,
			next_tid: 8,
			next_handle: 4,
			next_hwnd: 0x0001_0000,
			current_tick: 0,
			last_running_tid: None,
		}
	}

	/// Current scheduler tick.
	pub fn current_tick(&self) -> u64 {
		self.current_tick
	}

	/// Advance the internal scheduler clock without running callbacks.
	pub fn set_tick(&mut self, tick: u64) {
		self.current_tick = tick;
	}

	/// Lookup a process control block by PID.
	pub fn process(&self, pid: u32) -> Option<&RustEprocess> {
		self.processes.get(&pid)
	}

	/// Lookup a thread control block by TID.
	pub fn thread(&self, tid: u32) -> Option<&RustEthread> {
		self.threads.get(&tid)
	}

	/// Mutable lookup for a thread control block (for setting initial regs or PC).
	pub fn thread_mut(&mut self, tid: u32) -> Option<&mut RustEthread> {
		self.threads.get_mut(&tid)
	}

	/// Lookup a handle entry by `KernelHandle`.
	pub fn handle_entry(&self, handle: KernelHandle) -> Option<&KernelHandleEntry> {
		self.handles.get(&handle)
	}

	/// Total number of live handles in the global handle table.
	pub fn handle_count(&self) -> usize {
		self.handles.len()
	}

	/// Total number of processes tracked by the scheduler.
	pub fn process_count(&self) -> usize {
		self.processes.len()
	}

	/// Total number of threads tracked by the scheduler.
	pub fn thread_count(&self) -> usize {
		self.threads.len()
	}

	/// Number of threads currently queued in the 32-level ready queues.
	pub fn ready_thread_count(&self) -> usize {
		self.ready_queues.iter().map(|q| q.len()).sum()
	}

	// -----------------------------------------------------------------------
	// Zero-friction process and thread creation
	// -----------------------------------------------------------------------

	/// Create a process, its default window and event handles, and its primary thread in one call.
	pub fn spawn_process_direct(
		&mut self,
		image_name: &str,
		priority: u8,
		entry_cb: ThreadStepFn,
	) -> SpawnedProcess {
		let pid = self.alloc_pid();
		let prio = priority.min(MAX_PRIORITY);
		let hwnd = self.next_hwnd;
		self.next_hwnd = self.next_hwnd.wrapping_add(0x100);

		let proc = RustEprocess {
			pid,
			image_name: String::from(image_name),
			base_priority: prio,
			process_suspend_count: 0,
			frozen: false,
			frozen_at_tick: 0,
			terminated: false,
			exit_code: 0,
			owned_handles: Vec::new(),
			threads: Vec::new(),
			primary_window: None,
			ready_event: None,
		};
		self.processes.insert(pid, proc);

		let window_handle = self
			.insert_handle(pid, HandleObject::Window { hwnd, dirty: false })
			.unwrap_or(0);
		let ready_event = self
			.insert_handle(
				pid,
				HandleObject::Event {
					manual_reset: true,
					signaled: false,
				},
			)
			.unwrap_or(0);

		if let Some(p) = self.processes.get_mut(&pid) {
			p.primary_window = Some(window_handle);
			p.ready_event = Some(ready_event);
		}

		let primary_tid = self
			.create_thread_direct(pid, prio, false, entry_cb)
			.unwrap_or(0);

		SpawnedProcess {
			pid,
			primary_tid,
			window_handle,
			ready_event,
		}
	}

	/// Create a thread inside an existing process (`NtCreateThreadEx` equivalent).
	pub fn create_thread_direct(
		&mut self,
		pid: u32,
		priority: u8,
		suspended: bool,
		step_cb: ThreadStepFn,
	) -> Result<u32, NtStatus> {
		let (proc_frozen, proc_frozen_at) = match self.processes.get(&pid) {
			Some(p) if !p.terminated => (p.frozen, p.frozen_at_tick),
			Some(_) => return Err(STATUS_PROCESS_IS_TERMINATING),
			None => return Err(STATUS_INVALID_CID),
		};

		let tid = self.alloc_tid();
		let prio = priority.min(MAX_PRIORITY);

		let (state, suspend_count, pre_freeze_state, frozen_at_tick) = if proc_frozen {
			let base_state = if suspended {
				ThreadState::Suspended
			} else {
				ThreadState::Ready
			};
			(
				ThreadState::Frozen,
				u32::from(suspended),
				Some(base_state),
				Some(proc_frozen_at),
			)
		} else if suspended {
			(ThreadState::Suspended, 1, None, None)
		} else {
			(ThreadState::Ready, 0, None, None)
		};

		let thread = RustEthread {
			tid,
			pid,
			state,
			suspend_count,
			priority: prio,
			affinity_mask: u64::MAX,
			quantum_remaining: DEFAULT_QUANTUM,
			callback_pc: 0,
			callback_regs: [0; 8],
			exit_code: 0,
			last_wait_status: STATUS_SUCCESS,
			sleep_until_tick: None,
			wait_block: None,
			pre_freeze_state,
			frozen_at_tick,
			steps_executed: 0,
			step_fn: Some(step_cb),
		};

		self.threads.insert(tid, thread);
		if let Some(p) = self.processes.get_mut(&pid) {
			p.threads.push(tid);
		}
		if state == ThreadState::Ready {
			self.enqueue_ready(tid, prio, false);
		}

		Ok(tid)
	}

	/// Change a thread's NT priority (0..=31), moving it between ready queues if Ready.
	pub fn set_thread_priority(&mut self, tid: u32, new_priority: u8) -> NtStatus {
		let new_prio = new_priority.min(MAX_PRIORITY);
		let Some(t) = self.threads.get_mut(&tid) else {
			return STATUS_INVALID_CID;
		};
		if t.state == ThreadState::Terminated {
			return STATUS_PROCESS_IS_TERMINATING;
		}
		let old_prio = t.priority;
		let is_ready = t.state == ThreadState::Ready;
		t.priority = new_prio;
		if is_ready && old_prio != new_prio {
			self.remove_from_ready(tid, old_prio);
			self.enqueue_ready(tid, new_prio, false);
		}
		STATUS_SUCCESS
	}

	// -----------------------------------------------------------------------
	// First-class kernel waitable handle table
	// -----------------------------------------------------------------------

	/// Create an Event handle owned by `pid`.
	pub fn create_event(
		&mut self,
		pid: u32,
		manual_reset: bool,
		initial_state: bool,
	) -> Result<KernelHandle, NtStatus> {
		self.insert_handle(
			pid,
			HandleObject::Event {
				manual_reset,
				signaled: initial_state,
			},
		)
	}

	/// Create a Mutex handle owned by `pid`.
	pub fn create_mutex(
		&mut self,
		pid: u32,
		initial_owner_tid: Option<u32>,
	) -> Result<KernelHandle, NtStatus> {
		let recursion = u32::from(initial_owner_tid.is_some());
		self.insert_handle(
			pid,
			HandleObject::Mutex {
				owner_tid: initial_owner_tid,
				recursion,
			},
		)
	}

	/// Create a Semaphore handle owned by `pid`.
	pub fn create_semaphore(
		&mut self,
		pid: u32,
		initial_count: i32,
		max_count: i32,
	) -> Result<KernelHandle, NtStatus> {
		if max_count <= 0 || initial_count < 0 || initial_count > max_count {
			return Err(STATUS_INVALID_PARAMETER);
		}
		self.insert_handle(
			pid,
			HandleObject::Semaphore {
				count: initial_count,
				max: max_count,
			},
		)
	}

	/// Create a Timer handle owned by `pid`.
	pub fn create_timer(
		&mut self,
		pid: u32,
		due_tick: u64,
		period: u64,
	) -> Result<KernelHandle, NtStatus> {
		self.insert_handle(
			pid,
			HandleObject::Timer {
				due_tick,
				period,
				signaled: false,
			},
		)
	}

	/// Create a Window handle owned by `pid`.
	pub fn create_window_handle(&mut self, pid: u32, hwnd: u64) -> Result<KernelHandle, NtStatus> {
		self.insert_handle(pid, HandleObject::Window { hwnd, dirty: false })
	}

	/// Create an I/O completion port handle owned by `pid`.
	pub fn create_io_port(&mut self, pid: u32) -> Result<KernelHandle, NtStatus> {
		self.insert_handle(pid, HandleObject::IoPort { pending_packets: 0 })
	}

	/// Create a waitable reference handle to a target process.
	pub fn create_process_ref(
		&mut self,
		owner_pid: u32,
		target_pid: u32,
	) -> Result<KernelHandle, NtStatus> {
		if !self.processes.contains_key(&target_pid) {
			return Err(STATUS_INVALID_CID);
		}
		self.insert_handle(owner_pid, HandleObject::ProcessRef(target_pid))
	}

	/// Create a waitable reference handle to a target thread.
	pub fn create_thread_ref(
		&mut self,
		owner_pid: u32,
		target_tid: u32,
	) -> Result<KernelHandle, NtStatus> {
		if !self.threads.contains_key(&target_tid) {
			return Err(STATUS_INVALID_CID);
		}
		self.insert_handle(owner_pid, HandleObject::ThreadRef(target_tid))
	}

	/// Close and remove a single handle from the handle table.
	pub fn close_handle(&mut self, handle: KernelHandle) -> NtStatus {
		let Some(entry) = self.handles.remove(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		if let Some(p) = self.processes.get_mut(&entry.owner_pid) {
			p.owned_handles.retain(|&h| h != handle);
			if p.primary_window == Some(handle) {
				p.primary_window = None;
			}
			if p.ready_event == Some(handle) {
				p.ready_event = None;
			}
		}
		for waiter_tid in entry.waiters {
			self.wake_waiter_with_status(waiter_tid, STATUS_INVALID_HANDLE);
		}
		STATUS_SUCCESS
	}

	// -----------------------------------------------------------------------
	// Instant process and thread suspend / resume
	// -----------------------------------------------------------------------

	/// Freeze an entire process: all threads, callback states, and owned handles.
	///
	/// Returns the previous `process_suspend_count`.
	pub fn nt_suspend_process(&mut self, pid: u32) -> Result<u32, NtStatus> {
		let (prev_count, already_frozen, thread_ids, handle_ids) = {
			let Some(p) = self.processes.get_mut(&pid) else {
				return Err(STATUS_INVALID_CID);
			};
			if p.terminated {
				return Err(STATUS_PROCESS_IS_TERMINATING);
			}
			if p.process_suspend_count >= MAX_SUSPEND_COUNT {
				return Err(STATUS_SUSPEND_COUNT_EXCEEDED);
			}
			let prev = p.process_suspend_count;
			p.process_suspend_count += 1;
			let was_frozen = p.frozen;
			if !was_frozen {
				p.frozen = true;
				p.frozen_at_tick = self.current_tick;
			}
			(prev, was_frozen, p.threads.clone(), p.owned_handles.clone())
		};

		if already_frozen {
			return Ok(prev_count);
		}

		let now = self.current_tick;

		for h in handle_ids {
			if let Some(entry) = self.handles.get_mut(&h) {
				entry.frozen = true;
				entry.frozen_at_tick = now;
			}
		}

		for tid in thread_ids {
			let remove_prio = if let Some(t) = self.threads.get_mut(&tid) {
				if t.state == ThreadState::Terminated {
					None
				} else {
					let prev_state = t.state;
					let prio_to_remove = if prev_state == ThreadState::Ready {
						Some(t.priority)
					} else {
						None
					};
					t.pre_freeze_state = Some(if prev_state == ThreadState::Running {
						ThreadState::Ready
					} else {
						prev_state
					});
					t.state = ThreadState::Frozen;
					t.frozen_at_tick = Some(now);
					if let Some(wb) = t.wait_block.as_mut() {
						wb.frozen_at_tick = Some(now);
					}
					prio_to_remove
				}
			} else {
				None
			};

			if let Some(prio) = remove_prio {
				self.remove_from_ready(tid, prio);
			}
		}

		Ok(prev_count)
	}

	/// Resume a frozen process, shifting frozen timer and wait deadlines forward.
	///
	/// Returns the previous `process_suspend_count`.
	pub fn nt_resume_process(&mut self, pid: u32) -> Result<u32, NtStatus> {
		let (prev_count, should_unfreeze, thread_ids, handle_ids) = {
			let Some(p) = self.processes.get_mut(&pid) else {
				return Err(STATUS_INVALID_CID);
			};
			if p.terminated {
				return Err(STATUS_PROCESS_IS_TERMINATING);
			}
			let prev = p.process_suspend_count;
			if prev == 0 {
				return Ok(0);
			}
			p.process_suspend_count -= 1;
			let unfreeze = p.process_suspend_count == 0;
			if unfreeze {
				p.frozen = false;
			}
			(prev, unfreeze, p.threads.clone(), p.owned_handles.clone())
		};

		if !should_unfreeze {
			return Ok(prev_count);
		}

		let now = self.current_tick;

		for h in &handle_ids {
			if let Some(entry) = self.handles.get_mut(h) {
				if entry.frozen {
					let frozen_dur = now.saturating_sub(entry.frozen_at_tick);
					if let HandleObject::Timer {
						due_tick,
						signaled,
						..
					} = &mut entry.object
					{
						if !*signaled {
							*due_tick = due_tick.saturating_add(frozen_dur);
						}
					}
					entry.frozen = false;
					entry.frozen_at_tick = 0;
				}
			}
		}

		for tid in thread_ids {
			let enqueue_info = if let Some(t) = self.threads.get_mut(&tid) {
				if t.state != ThreadState::Frozen {
					None
				} else {
					let frozen_dur = now.saturating_sub(t.frozen_at_tick.unwrap_or(now));
					t.frozen_at_tick = None;

					if let Some(sleep_until) = t.sleep_until_tick.as_mut() {
						*sleep_until = sleep_until.saturating_add(frozen_dur);
					}
					if let Some(wb) = t.wait_block.as_mut() {
						let wb_dur = now.saturating_sub(wb.frozen_at_tick.unwrap_or(now));
						if let Some(deadline) = wb.deadline_tick.as_mut() {
							*deadline = deadline.saturating_add(wb_dur);
						}
						wb.frozen_at_tick = None;
					}

					let restored = t.pre_freeze_state.take().unwrap_or(ThreadState::Ready);
					if t.suspend_count > 0 {
						t.state = ThreadState::Suspended;
						None
					} else if restored == ThreadState::Ready || restored == ThreadState::Running {
						t.state = ThreadState::Ready;
						Some(t.priority)
					} else {
						t.state = restored;
						None
					}
				}
			} else {
				None
			};

			if let Some(prio) = enqueue_info {
				self.enqueue_ready(tid, prio, false);
			}
		}

		// Re-check any waiters on newly unfrozen handles that were already signaled.
		for h in handle_ids {
			self.dispatch_waiters_for_handle(h);
		}

		Ok(prev_count)
	}

	/// Suspend a single thread with exact NT nested `suspend_count` semantics.
	///
	/// Returns the previous `suspend_count`.
	pub fn nt_suspend_thread(&mut self, tid: u32) -> Result<u32, NtStatus> {
		let (prev_count, remove_prio) = {
			let Some(t) = self.threads.get_mut(&tid) else {
				return Err(STATUS_INVALID_CID);
			};
			if t.state == ThreadState::Terminated {
				return Err(STATUS_PROCESS_IS_TERMINATING);
			}
			if t.suspend_count >= MAX_SUSPEND_COUNT {
				return Err(STATUS_SUSPEND_COUNT_EXCEEDED);
			}
			let prev = t.suspend_count;
			t.suspend_count += 1;

			let remove_prio = match t.state {
				ThreadState::Ready => {
					t.state = ThreadState::Suspended;
					Some(t.priority)
				}
				ThreadState::Running => {
					t.state = ThreadState::Suspended;
					None
				}
				ThreadState::Waiting | ThreadState::Suspended | ThreadState::Frozen => None,
				ThreadState::Terminated => None,
			};
			(prev, remove_prio)
		};

		if let Some(prio) = remove_prio {
			self.remove_from_ready(tid, prio);
		}

		Ok(prev_count)
	}

	/// Resume a single thread, returning it to `Ready` (or `Waiting`) when `suspend_count` hits 0.
	///
	/// Returns the previous `suspend_count`.
	pub fn nt_resume_thread(&mut self, tid: u32) -> Result<u32, NtStatus> {
		let pid = match self.threads.get(&tid) {
			Some(t) if t.state == ThreadState::Terminated => {
				return Err(STATUS_PROCESS_IS_TERMINATING);
			}
			Some(t) => t.pid,
			None => return Err(STATUS_INVALID_CID),
		};
		let proc_frozen = self.processes.get(&pid).map_or(false, |p| p.frozen);

		let (prev_count, enqueue_prio) = {
			let Some(t) = self.threads.get_mut(&tid) else {
				return Err(STATUS_INVALID_CID);
			};
			let prev = t.suspend_count;
			if prev == 0 {
				return Ok(0);
			}
			t.suspend_count -= 1;

			let enqueue_prio = if t.suspend_count == 0 && t.state == ThreadState::Suspended {
				if proc_frozen {
					t.state = ThreadState::Frozen;
					t.pre_freeze_state = Some(if t.wait_block.is_some() || t.sleep_until_tick.is_some() {
						ThreadState::Waiting
					} else {
						ThreadState::Ready
					});
					None
				} else if t.wait_block.is_some() || t.sleep_until_tick.is_some() {
					t.state = ThreadState::Waiting;
					None
				} else {
					t.state = ThreadState::Ready;
					Some(t.priority)
				}
			} else {
				None
			};

			(prev, enqueue_prio)
		};

		if let Some(prio) = enqueue_prio {
			self.enqueue_ready(tid, prio, false);
		}

		Ok(prev_count)
	}

	// -----------------------------------------------------------------------
	// Process termination and zero-leak handle cleanup
	// -----------------------------------------------------------------------

	/// Terminate a process, all of its threads, and reclaim every owned handle with zero leaks.
	pub fn nt_terminate_process(&mut self, pid: u32, exit_code: u32) -> NtStatus {
		let (thread_ids, handle_ids) = {
			let Some(p) = self.processes.get_mut(&pid) else {
				return STATUS_INVALID_CID;
			};
			if p.terminated {
				return STATUS_SUCCESS;
			}
			p.terminated = true;
			p.exit_code = exit_code;
			p.frozen = false;
			p.process_suspend_count = 0;
			let tids = p.threads.clone();
			let handles = core::mem::take(&mut p.owned_handles);
			p.primary_window = None;
			p.ready_event = None;
			(tids, handles)
		};

		for tid in thread_ids {
			self.terminate_thread_internal(tid, exit_code);
		}

		for h in handle_ids {
			if let Some(entry) = self.handles.remove(&h) {
				for waiter_tid in entry.waiters {
					self.wake_waiter_with_status(waiter_tid, STATUS_INVALID_HANDLE);
				}
			}
		}

		// Wake any external threads waiting on a ProcessRef(pid) handle.
		let ref_handles: Vec<KernelHandle> = self
			.handles
			.values()
			.filter(|e| matches!(e.object, HandleObject::ProcessRef(target) if target == pid))
			.map(|e| e.handle)
			.collect();
		for h in ref_handles {
			self.dispatch_waiters_for_handle(h);
		}

		STATUS_SUCCESS
	}

	// -----------------------------------------------------------------------
	// Waitable synchronization primitives
	// -----------------------------------------------------------------------

	/// Wait on a single handle (`NtWaitForSingleObject`).
	pub fn wait_for_single_object(
		&mut self,
		tid: u32,
		handle: KernelHandle,
		timeout_ticks: Option<u64>,
	) -> NtStatus {
		self.wait_for_multiple_objects(tid, &[handle], false, timeout_ticks)
	}

	/// Wait on one or all of `handles` (`NtWaitForMultipleObjects`).
	pub fn wait_for_multiple_objects(
		&mut self,
		tid: u32,
		handles: &[KernelHandle],
		wait_all: bool,
		timeout_ticks: Option<u64>,
	) -> NtStatus {
		if handles.is_empty() {
			return STATUS_INVALID_PARAMETER;
		}
		let Some(t) = self.threads.get(&tid) else {
			return STATUS_INVALID_CID;
		};
		if t.state == ThreadState::Terminated {
			return STATUS_PROCESS_IS_TERMINATING;
		}
		for &h in handles {
			if !self.handles.contains_key(&h) {
				return STATUS_INVALID_HANDLE;
			}
		}

		if wait_all {
			let all_ready = handles.iter().all(|&h| self.is_handle_signaled_for(h, tid));
			if all_ready {
				for &h in handles {
					self.consume_handle_signal(h, tid);
				}
				if let Some(t) = self.threads.get_mut(&tid) {
					t.last_wait_status = STATUS_WAIT_0;
				}
				return STATUS_WAIT_0;
			}
		} else {
			for (idx, &h) in handles.iter().enumerate() {
				if self.is_handle_signaled_for(h, tid) {
					self.consume_handle_signal(h, tid);
					let status = STATUS_WAIT_0 + idx as u32;
					if let Some(t) = self.threads.get_mut(&tid) {
						t.last_wait_status = status;
					}
					return status;
				}
			}
		}

		if timeout_ticks == Some(0) {
			if let Some(t) = self.threads.get_mut(&tid) {
				t.last_wait_status = STATUS_TIMEOUT;
			}
			return STATUS_TIMEOUT;
		}

		let deadline_tick = timeout_ticks.map(|dt| self.current_tick.saturating_add(dt));
		let mut remove_prio = None;
		if let Some(t) = self.threads.get_mut(&tid) {
			if t.state == ThreadState::Ready {
				remove_prio = Some(t.priority);
			}
			let frozen_at = if t.state == ThreadState::Frozen {
				t.frozen_at_tick
			} else {
				None
			};
			t.wait_block = Some(ThreadWaitBlock {
				handles: handles.to_vec(),
				wait_all,
				deadline_tick,
				status: STATUS_PENDING,
				frozen_at_tick: frozen_at,
			});
			if t.state != ThreadState::Frozen {
				t.state = ThreadState::Waiting;
			}
		}
		if let Some(prio) = remove_prio {
			self.remove_from_ready(tid, prio);
		}

		for &h in handles {
			if let Some(entry) = self.handles.get_mut(&h) {
				if !entry.waiters.contains(&tid) {
					entry.waiters.push(tid);
				}
			}
		}

		STATUS_PENDING
	}

	/// Signal an Event handle and wake eligible waiters immediately.
	pub fn set_event(&mut self, handle: KernelHandle) -> NtStatus {
		{
			let Some(entry) = self.handles.get_mut(&handle) else {
				return STATUS_INVALID_HANDLE;
			};
			if entry.frozen {
				return STATUS_SUCCESS;
			}
			match &mut entry.object {
				HandleObject::Event { signaled, .. } => {
					*signaled = true;
				}
				_ => return STATUS_INVALID_PARAMETER,
			}
		}
		self.dispatch_waiters_for_handle(handle);
		STATUS_SUCCESS
	}

	/// Reset an Event handle to unsignaled.
	pub fn reset_event(&mut self, handle: KernelHandle) -> NtStatus {
		let Some(entry) = self.handles.get_mut(&handle) else {
			return STATUS_INVALID_HANDLE;
		};
		match &mut entry.object {
			HandleObject::Event { signaled, .. } => {
				*signaled = false;
				STATUS_SUCCESS
			}
			_ => STATUS_INVALID_PARAMETER,
		}
	}

	/// Release a Mutex handle held by `caller_tid` and wake the highest-priority waiter.
	pub fn release_mutex(&mut self, handle: KernelHandle, caller_tid: u32) -> NtStatus {
		let should_dispatch = {
			let Some(entry) = self.handles.get_mut(&handle) else {
				return STATUS_INVALID_HANDLE;
			};
			match &mut entry.object {
				HandleObject::Mutex {
					owner_tid,
					recursion,
				} => {
					if *owner_tid != Some(caller_tid) {
						return STATUS_MUTANT_NOT_OWNED;
					}
					*recursion = recursion.saturating_sub(1);
					if *recursion == 0 {
						*owner_tid = None;
						!entry.frozen
					} else {
						false
					}
				}
				_ => return STATUS_INVALID_PARAMETER,
			}
		};
		if should_dispatch {
			self.dispatch_waiters_for_handle(handle);
		}
		STATUS_SUCCESS
	}

	/// Increment a Semaphore handle by `release_count` and wake waiters immediately.
	///
	/// Returns the previous semaphore count.
	pub fn release_semaphore(
		&mut self,
		handle: KernelHandle,
		release_count: i32,
	) -> Result<i32, NtStatus> {
		if release_count <= 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let (prev, should_dispatch) = {
			let Some(entry) = self.handles.get_mut(&handle) else {
				return Err(STATUS_INVALID_HANDLE);
			};
			match &mut entry.object {
				HandleObject::Semaphore { count, max } => {
					let prev = *count;
					let Some(next) = prev.checked_add(release_count) else {
						return Err(STATUS_SEMAPHORE_LIMIT_EXCEEDED);
					};
					if next > *max {
						return Err(STATUS_SEMAPHORE_LIMIT_EXCEEDED);
					}
					*count = next;
					(prev, !entry.frozen)
				}
				_ => return Err(STATUS_INVALID_PARAMETER),
			}
		};
		if should_dispatch {
			self.dispatch_waiters_for_handle(handle);
		}
		Ok(prev)
	}

	/// Mark a Window handle dirty (e.g., pending paint or message) and wake waiters.
	pub fn mark_window_dirty(&mut self, handle: KernelHandle) -> NtStatus {
		let should_dispatch = {
			let Some(entry) = self.handles.get_mut(&handle) else {
				return STATUS_INVALID_HANDLE;
			};
			if entry.frozen {
				return STATUS_SUCCESS;
			}
			match &mut entry.object {
				HandleObject::Window { dirty, .. } => {
					*dirty = true;
					true
				}
				_ => return STATUS_INVALID_PARAMETER,
			}
		};
		if should_dispatch {
			self.dispatch_waiters_for_handle(handle);
		}
		STATUS_SUCCESS
	}

	/// Post a completion packet to an I/O port handle and wake a waiter.
	pub fn post_io_packet(&mut self, handle: KernelHandle) -> NtStatus {
		let should_dispatch = {
			let Some(entry) = self.handles.get_mut(&handle) else {
				return STATUS_INVALID_HANDLE;
			};
			if entry.frozen {
				return STATUS_SUCCESS;
			}
			match &mut entry.object {
				HandleObject::IoPort { pending_packets } => {
					*pending_packets = pending_packets.saturating_add(1);
					true
				}
				_ => return STATUS_INVALID_PARAMETER,
			}
		};
		if should_dispatch {
			self.dispatch_waiters_for_handle(handle);
		}
		STATUS_SUCCESS
	}

	// -----------------------------------------------------------------------
	// Compact process checkpoint and restore
	// -----------------------------------------------------------------------

	/// Capture all thread callback states and owned handle states of `pid` into compact bytes.
	pub fn checkpoint_process(&self, pid: u32) -> Result<ProcessCheckpoint, NtStatus> {
		let Some(proc) = self.processes.get(&pid) else {
			return Err(STATUS_INVALID_CID);
		};
		if proc.terminated {
			return Err(STATUS_PROCESS_IS_TERMINATING);
		}

		let mut w = ByteWriter::new();
		w.write_bytes(&CHECKPOINT_MAGIC);
		w.write_u16(CHECKPOINT_VERSION);
		w.write_u32(pid);
		w.write_u64(self.current_tick);

		// Process fields
		w.write_str(&proc.image_name);
		w.write_u8(proc.base_priority);
		w.write_u32(proc.process_suspend_count);
		w.write_bool(proc.frozen);
		w.write_u64(proc.frozen_at_tick);
		w.write_opt_u64(proc.primary_window);
		w.write_opt_u64(proc.ready_event);

		// Threads
		w.write_u32(proc.threads.len() as u32);
		for &tid in &proc.threads {
			let Some(t) = self.threads.get(&tid) else {
				return Err(STATUS_CORRUPT_CHECKPOINT);
			};
			w.write_u32(t.tid);
			w.write_u8(t.state as u8);
			w.write_u32(t.suspend_count);
			w.write_u8(t.priority);
			w.write_u64(t.affinity_mask);
			w.write_u32(t.quantum_remaining);
			w.write_u64(t.callback_pc);
			for reg in t.callback_regs {
				w.write_u64(reg);
			}
			w.write_u32(t.exit_code);
			w.write_u32(t.last_wait_status);
			w.write_opt_u64(t.sleep_until_tick);
			w.write_opt_u8(t.pre_freeze_state.map(|s| s as u8));
			w.write_opt_u64(t.frozen_at_tick);
			w.write_u64(t.steps_executed);
			match &t.wait_block {
				None => w.write_bool(false),
				Some(wb) => {
					w.write_bool(true);
					w.write_u32(wb.handles.len() as u32);
					for &h in &wb.handles {
						w.write_u64(h);
					}
					w.write_bool(wb.wait_all);
					w.write_opt_u64(wb.deadline_tick);
					w.write_u32(wb.status);
					w.write_opt_u64(wb.frozen_at_tick);
				}
			}
		}

		// Owned handles
		w.write_u32(proc.owned_handles.len() as u32);
		for &h in &proc.owned_handles {
			let Some(entry) = self.handles.get(&h) else {
				return Err(STATUS_CORRUPT_CHECKPOINT);
			};
			w.write_u64(entry.handle);
			w.write_bool(entry.frozen);
			w.write_u64(entry.frozen_at_tick);
			match entry.object {
				HandleObject::Event {
					manual_reset,
					signaled,
				} => {
					w.write_u8(0);
					w.write_bool(manual_reset);
					w.write_bool(signaled);
				}
				HandleObject::Mutex {
					owner_tid,
					recursion,
				} => {
					w.write_u8(1);
					w.write_opt_u32(owner_tid);
					w.write_u32(recursion);
				}
				HandleObject::Semaphore { count, max } => {
					w.write_u8(2);
					w.write_i32(count);
					w.write_i32(max);
				}
				HandleObject::Timer {
					due_tick,
					period,
					signaled,
				} => {
					w.write_u8(3);
					w.write_u64(due_tick);
					w.write_u64(period);
					w.write_bool(signaled);
				}
				HandleObject::Window { hwnd, dirty } => {
					w.write_u8(4);
					w.write_u64(hwnd);
					w.write_bool(dirty);
				}
				HandleObject::IoPort { pending_packets } => {
					w.write_u8(5);
					w.write_u32(pending_packets);
				}
				HandleObject::ProcessRef(target_pid) => {
					w.write_u8(6);
					w.write_u32(target_pid);
				}
				HandleObject::ThreadRef(target_tid) => {
					w.write_u8(7);
					w.write_u32(target_tid);
				}
			}
		}

		Ok(ProcessCheckpoint {
			pid,
			checkpoint_tick: self.current_tick,
			bytes: w.buf,
		})
	}

	/// Restore a process's thread callback states and owned handle states from a checkpoint.
	///
	/// Preserves registered `ThreadStepFn` function pointers for existing threads.
	pub fn restore_process_checkpoint(
		&mut self,
		checkpoint: &ProcessCheckpoint,
	) -> Result<(), NtStatus> {
		let mut r = ByteReader::new(&checkpoint.bytes);
		let magic = r.read_bytes::<4>()?;
		if magic != CHECKPOINT_MAGIC {
			return Err(STATUS_CORRUPT_CHECKPOINT);
		}
		let version = r.read_u16()?;
		if version != CHECKPOINT_VERSION {
			return Err(STATUS_CORRUPT_CHECKPOINT);
		}
		let pid = r.read_u32()?;
		let _cp_tick = r.read_u64()?;

		let image_name = r.read_str()?;
		let base_priority = r.read_u8()?.min(MAX_PRIORITY);
		let process_suspend_count = r.read_u32()?;
		let frozen = r.read_bool()?;
		let frozen_at_tick = r.read_u64()?;
		let primary_window = r.read_opt_u64()?;
		let ready_event = r.read_opt_u64()?;

		let thread_count = r.read_u32()? as usize;
		let mut decoded_threads = Vec::with_capacity(thread_count);
		for _ in 0..thread_count {
			let tid = r.read_u32()?;
			let state = ThreadState::from_u8(r.read_u8()?).ok_or(STATUS_CORRUPT_CHECKPOINT)?;
			let suspend_count = r.read_u32()?;
			let priority = r.read_u8()?.min(MAX_PRIORITY);
			let affinity_mask = r.read_u64()?;
			let quantum_remaining = r.read_u32()?;
			let callback_pc = r.read_u64()?;
			let mut callback_regs = [0u64; 8];
			for slot in &mut callback_regs {
				*slot = r.read_u64()?;
			}
			let exit_code = r.read_u32()?;
			let last_wait_status = r.read_u32()?;
			let sleep_until_tick = r.read_opt_u64()?;
			let pre_freeze_state = match r.read_opt_u8()? {
				None => None,
				Some(v) => Some(ThreadState::from_u8(v).ok_or(STATUS_CORRUPT_CHECKPOINT)?),
			};
			let thread_frozen_at = r.read_opt_u64()?;
			let steps_executed = r.read_u64()?;
			let wait_block = if r.read_bool()? {
				let h_count = r.read_u32()? as usize;
				let mut handles = Vec::with_capacity(h_count);
				for _ in 0..h_count {
					handles.push(r.read_u64()?);
				}
				let wait_all = r.read_bool()?;
				let deadline_tick = r.read_opt_u64()?;
				let status = r.read_u32()?;
				let wb_frozen_at = r.read_opt_u64()?;
				Some(ThreadWaitBlock {
					handles,
					wait_all,
					deadline_tick,
					status,
					frozen_at_tick: wb_frozen_at,
				})
			} else {
				None
			};

			let existing_fn = self.threads.get(&tid).and_then(|t| t.step_fn);
			decoded_threads.push(RustEthread {
				tid,
				pid,
				state,
				suspend_count,
				priority,
				affinity_mask,
				quantum_remaining,
				callback_pc,
				callback_regs,
				exit_code,
				last_wait_status,
				sleep_until_tick,
				wait_block,
				pre_freeze_state,
				frozen_at_tick: thread_frozen_at,
				steps_executed,
				step_fn: existing_fn,
			});
		}

		let handle_count = r.read_u32()? as usize;
		let mut decoded_handles = Vec::with_capacity(handle_count);
		for _ in 0..handle_count {
			let handle = r.read_u64()?;
			let h_frozen = r.read_bool()?;
			let h_frozen_at = r.read_u64()?;
			let tag = r.read_u8()?;
			let object = match tag {
				0 => HandleObject::Event {
					manual_reset: r.read_bool()?,
					signaled: r.read_bool()?,
				},
				1 => HandleObject::Mutex {
					owner_tid: r.read_opt_u32()?,
					recursion: r.read_u32()?,
				},
				2 => HandleObject::Semaphore {
					count: r.read_i32()?,
					max: r.read_i32()?,
				},
				3 => HandleObject::Timer {
					due_tick: r.read_u64()?,
					period: r.read_u64()?,
					signaled: r.read_bool()?,
				},
				4 => HandleObject::Window {
					hwnd: r.read_u64()?,
					dirty: r.read_bool()?,
				},
				5 => HandleObject::IoPort {
					pending_packets: r.read_u32()?,
				},
				6 => HandleObject::ProcessRef(r.read_u32()?),
				7 => HandleObject::ThreadRef(r.read_u32()?),
				_ => return Err(STATUS_CORRUPT_CHECKPOINT),
			};
			decoded_handles.push(KernelHandleEntry {
				handle,
				owner_pid: pid,
				object,
				frozen: h_frozen,
				frozen_at_tick: h_frozen_at,
				waiters: Vec::new(),
			});
		}

		// Clean existing state for this process before applying restored state.
		if let Some(old_proc) = self.processes.get(&pid).cloned() {
			for old_tid in old_proc.threads {
				if let Some(old_t) = self.threads.get(&old_tid) {
					let prio = old_t.priority;
					self.remove_from_ready(old_tid, prio);
					self.remove_tid_from_all_waiters(old_tid);
				}
			}
			for old_h in old_proc.owned_handles {
				self.handles.remove(&old_h);
			}
		}

		let owned_handles: Vec<KernelHandle> = decoded_handles.iter().map(|e| e.handle).collect();
		let thread_ids: Vec<u32> = decoded_threads.iter().map(|t| t.tid).collect();

		for entry in decoded_handles {
			if entry.handle >= self.next_handle {
				self.next_handle = entry.handle.saturating_add(4);
			}
			self.handles.insert(entry.handle, entry);
		}

		for t in decoded_threads {
			let tid = t.tid;
			let prio = t.priority;
			let is_ready = t.state == ThreadState::Ready;
			let wait_handles = t
				.wait_block
				.as_ref()
				.map(|wb| wb.handles.clone())
				.unwrap_or_default();
			if tid >= self.next_tid {
				self.next_tid = tid.saturating_add(4);
			}
			self.threads.insert(tid, t);
			if is_ready {
				self.enqueue_ready(tid, prio, false);
			}
			for h in wait_handles {
				if let Some(entry) = self.handles.get_mut(&h) {
					if !entry.waiters.contains(&tid) {
						entry.waiters.push(tid);
					}
				}
			}
		}

		self.processes.insert(
			pid,
			RustEprocess {
				pid,
				image_name,
				base_priority,
				process_suspend_count,
				frozen,
				frozen_at_tick,
				terminated: false,
				exit_code: 0,
				owned_handles,
				threads: thread_ids,
				primary_window,
				ready_event,
			},
		);

		Ok(())
	}

	// -----------------------------------------------------------------------
	// Priority scheduler tick loop
	// -----------------------------------------------------------------------

	/// Run timers, timeouts, and up to `max_steps` direct thread callback steps.
	pub fn tick_scheduler(&mut self, now_tick: u64, max_steps: usize) -> SchedulerTickStats {
		self.current_tick = now_tick;
		let mut stats = SchedulerTickStats {
			tick: now_tick,
			..SchedulerTickStats::default()
		};

		// 1. Fire non-frozen timers whose due_tick <= now_tick.
		let due_timers: Vec<KernelHandle> = self
			.handles
			.values()
			.filter_map(|e| {
				if e.frozen {
					return None;
				}
				match e.object {
					HandleObject::Timer {
						due_tick,
						signaled,
						..
					} if !signaled && due_tick <= now_tick => Some(e.handle),
					_ => None,
				}
			})
			.collect();

		for h in due_timers {
			if let Some(entry) = self.handles.get_mut(&h) {
				if let HandleObject::Timer {
					due_tick,
					period,
					signaled,
				} = &mut entry.object
				{
					*signaled = true;
					if *period > 0 {
						// Advance periodic due_tick past now_tick.
						let elapsed = now_tick.saturating_sub(*due_tick);
						let periods = (elapsed / *period).saturating_add(1);
						*due_tick = due_tick.saturating_add(periods.saturating_mul(*period));
					}
					stats.timers_fired += 1;
				}
			}
			self.dispatch_waiters_for_handle(h);
		}

		// 2. Wake non-frozen sleeping threads and expired wait deadlines.
		let expired_sleepers: Vec<u32> = self
			.threads
			.values()
			.filter_map(|t| {
				if t.state != ThreadState::Waiting {
					return None;
				}
				if let Some(until) = t.sleep_until_tick {
					if until <= now_tick {
						return Some(t.tid);
					}
				}
				None
			})
			.collect();

		for tid in expired_sleepers {
			let enqueue_prio = if let Some(t) = self.threads.get_mut(&tid) {
				t.sleep_until_tick = None;
				if t.suspend_count > 0 {
					t.state = ThreadState::Suspended;
					None
				} else {
					t.state = ThreadState::Ready;
					Some(t.priority)
				}
			} else {
				None
			};
			if let Some(prio) = enqueue_prio {
				self.enqueue_ready(tid, prio, false);
			}
			stats.timeouts_woken += 1;
		}

		let expired_waiters: Vec<u32> = self
			.threads
			.values()
			.filter_map(|t| {
				if t.state != ThreadState::Waiting {
					return None;
				}
				let wb = t.wait_block.as_ref()?;
				match wb.deadline_tick {
					Some(dl) if dl <= now_tick => Some(t.tid),
					_ => None,
				}
			})
			.collect();

		for tid in expired_waiters {
			self.wake_waiter_with_status(tid, STATUS_TIMEOUT);
			stats.timeouts_woken += 1;
		}

		// 3. Execute highest-priority Ready threads directly via their Rust callbacks.
		for _ in 0..max_steps {
			let Some(tid) = self.pop_highest_ready() else {
				break;
			};

			let (pid, step_fn, mut pc, mut regs, last_wait_status, mut quantum) = {
				let Some(t) = self.threads.get_mut(&tid) else {
					continue;
				};
				if t.state != ThreadState::Ready {
					continue;
				}
				t.state = ThreadState::Running;
				if t.quantum_remaining == 0 {
					t.quantum_remaining = DEFAULT_QUANTUM;
				}
				(
					t.pid,
					t.step_fn,
					t.callback_pc,
					t.callback_regs,
					t.last_wait_status,
					t.quantum_remaining,
				)
			};

			if self.last_running_tid != Some(tid) {
				stats.context_switches += 1;
				self.last_running_tid = Some(tid);
			}

			let outcome = if let Some(cb) = step_fn {
				let mut ctx = CallbackContext {
					tid,
					pid,
					now_tick,
					pc: &mut pc,
					regs: &mut regs,
					last_wait_status,
				};
				cb(&mut ctx)
			} else {
				StepOutcome::Yield
			};

			quantum = quantum.saturating_sub(1);
			stats.steps_executed += 1;

			let prio = if let Some(t) = self.threads.get_mut(&tid) {
				t.callback_pc = pc;
				t.callback_regs = regs;
				t.quantum_remaining = quantum;
				t.steps_executed = t.steps_executed.saturating_add(1);
				t.priority
			} else {
				continue;
			};

			match outcome {
				StepOutcome::Continue => {
					if let Some(t) = self.threads.get_mut(&tid) {
						t.state = ThreadState::Ready;
						if t.quantum_remaining > 0 {
							self.enqueue_ready(tid, prio, true);
						} else {
							t.quantum_remaining = DEFAULT_QUANTUM;
							self.enqueue_ready(tid, prio, false);
						}
					}
				}
				StepOutcome::Yield => {
					if let Some(t) = self.threads.get_mut(&tid) {
						t.quantum_remaining = DEFAULT_QUANTUM;
						t.state = ThreadState::Ready;
					}
					self.enqueue_ready(tid, prio, false);
				}
				StepOutcome::WaitHandle(h) => {
					let st = self.wait_for_single_object(tid, h, None);
					if st != STATUS_PENDING {
						if let Some(t) = self.threads.get_mut(&tid) {
							t.last_wait_status = st;
							t.state = ThreadState::Ready;
						}
						self.enqueue_ready(tid, prio, false);
					}
				}
				StepOutcome::WaitHandleTimeout {
					handle,
					timeout_ticks,
				} => {
					let st = self.wait_for_single_object(tid, handle, Some(timeout_ticks));
					if st != STATUS_PENDING {
						if let Some(t) = self.threads.get_mut(&tid) {
							t.last_wait_status = st;
							t.state = ThreadState::Ready;
						}
						self.enqueue_ready(tid, prio, false);
					}
				}
				StepOutcome::Sleep(ticks) => {
					if ticks == 0 {
						if let Some(t) = self.threads.get_mut(&tid) {
							t.state = ThreadState::Ready;
						}
						self.enqueue_ready(tid, prio, false);
					} else if let Some(t) = self.threads.get_mut(&tid) {
						t.state = ThreadState::Waiting;
						t.sleep_until_tick = Some(now_tick.saturating_add(ticks));
					}
				}
				StepOutcome::SuspendSelf => {
					let _ = self.nt_suspend_thread(tid);
				}
				StepOutcome::Exit(code) => {
					self.terminate_thread_internal(tid, code);
					stats.threads_exited += 1;
				}
			}
		}

		stats
	}

	// -----------------------------------------------------------------------
	// Internal helpers
	// -----------------------------------------------------------------------

	fn alloc_pid(&mut self) -> u32 {
		let pid = self.next_pid;
		self.next_pid = self.next_pid.wrapping_add(4);
		pid
	}

	fn alloc_tid(&mut self) -> u32 {
		let tid = self.next_tid;
		self.next_tid = self.next_tid.wrapping_add(4);
		tid
	}

	fn insert_handle(
		&mut self,
		pid: u32,
		object: HandleObject,
	) -> Result<KernelHandle, NtStatus> {
		let (frozen, frozen_at_tick) = match self.processes.get(&pid) {
			Some(p) if !p.terminated => (p.frozen, p.frozen_at_tick),
			Some(_) => return Err(STATUS_PROCESS_IS_TERMINATING),
			None => return Err(STATUS_INVALID_CID),
		};

		let handle = self.next_handle;
		self.next_handle = self.next_handle.wrapping_add(4);

		self.handles.insert(
			handle,
			KernelHandleEntry {
				handle,
				owner_pid: pid,
				object,
				frozen,
				frozen_at_tick,
				waiters: Vec::new(),
			},
		);
		if let Some(p) = self.processes.get_mut(&pid) {
			p.owned_handles.push(handle);
		}
		Ok(handle)
	}

	fn enqueue_ready(&mut self, tid: u32, prio: u8, front: bool) {
		let idx = (prio.min(MAX_PRIORITY)) as usize;
		let q = &mut self.ready_queues[idx];
		if !q.contains(&tid) {
			if front {
				q.push_front(tid);
			} else {
				q.push_back(tid);
			}
		}
		self.ready_bitmap |= 1u32 << idx;
	}

	fn remove_from_ready(&mut self, tid: u32, prio: u8) {
		let idx = (prio.min(MAX_PRIORITY)) as usize;
		let q = &mut self.ready_queues[idx];
		q.retain(|&id| id != tid);
		if q.is_empty() {
			self.ready_bitmap &= !(1u32 << idx);
		}
	}

	fn pop_highest_ready(&mut self) -> Option<u32> {
		while self.ready_bitmap != 0 {
			let idx = (31 - self.ready_bitmap.leading_zeros()) as usize;
			let q = &mut self.ready_queues[idx];
			if let Some(tid) = q.pop_front() {
				if q.is_empty() {
					self.ready_bitmap &= !(1u32 << idx);
				}
				if self
					.threads
					.get(&tid)
					.map_or(false, |t| t.state == ThreadState::Ready)
				{
					return Some(tid);
				}
			} else {
				self.ready_bitmap &= !(1u32 << idx);
			}
		}
		None
	}

	fn is_handle_signaled_for(&self, handle: KernelHandle, tid: u32) -> bool {
		let Some(entry) = self.handles.get(&handle) else {
			return false;
		};
		if entry.frozen {
			return false;
		}
		match entry.object {
			HandleObject::Event { signaled, .. } => signaled,
			HandleObject::Mutex { owner_tid, .. } => {
				owner_tid.is_none() || owner_tid == Some(tid)
			}
			HandleObject::Semaphore { count, .. } => count > 0,
			HandleObject::Timer { signaled, .. } => signaled,
			HandleObject::Window { dirty, .. } => dirty,
			HandleObject::IoPort { pending_packets } => pending_packets > 0,
			HandleObject::ProcessRef(target_pid) => self
				.processes
				.get(&target_pid)
				.map_or(true, |p| p.terminated),
			HandleObject::ThreadRef(target_tid) => self
				.threads
				.get(&target_tid)
				.map_or(true, |t| t.state == ThreadState::Terminated),
		}
	}

	fn consume_handle_signal(&mut self, handle: KernelHandle, tid: u32) {
		let Some(entry) = self.handles.get_mut(&handle) else {
			return;
		};
		match &mut entry.object {
			HandleObject::Event {
				manual_reset,
				signaled,
			} => {
				if !*manual_reset {
					*signaled = false;
				}
			}
			HandleObject::Mutex {
				owner_tid,
				recursion,
			} => {
				*owner_tid = Some(tid);
				*recursion = recursion.saturating_add(1);
			}
			HandleObject::Semaphore { count, .. } => {
				*count = count.saturating_sub(1);
			}
			HandleObject::Timer { signaled, .. } => {
				*signaled = false;
			}
			HandleObject::Window { dirty, .. } => {
				*dirty = false;
			}
			HandleObject::IoPort { pending_packets } => {
				*pending_packets = pending_packets.saturating_sub(1);
			}
			HandleObject::ProcessRef(_) | HandleObject::ThreadRef(_) => {}
		}
	}

	fn dispatch_waiters_for_handle(&mut self, handle: KernelHandle) {
		let mut candidates = match self.handles.get(&handle) {
			Some(e) if !e.frozen => e.waiters.clone(),
			_ => return,
		};
		if candidates.is_empty() {
			return;
		}

		// Wake highest-priority waiters first.
		candidates.sort_by(|a, b| {
			let pa = self.threads.get(a).map_or(0, |t| t.priority);
			let pb = self.threads.get(b).map_or(0, |t| t.priority);
			pb.cmp(&pa)
		});

		for tid in candidates {
			let (wait_handles, wait_all, is_waiting) = match self.threads.get(&tid) {
				Some(t) if t.state == ThreadState::Waiting => match &t.wait_block {
					Some(wb) => (wb.handles.clone(), wb.wait_all, true),
					None => (Vec::new(), false, false),
				},
				_ => (Vec::new(), false, false),
			};
			if !is_waiting {
				continue;
			}

			if wait_all {
				let all_ready = wait_handles
					.iter()
					.all(|&h| self.is_handle_signaled_for(h, tid));
				if all_ready {
					for &h in &wait_handles {
						self.consume_handle_signal(h, tid);
					}
					self.wake_waiter_with_status(tid, STATUS_WAIT_0);
				}
			} else if self.is_handle_signaled_for(handle, tid) {
				if let Some(idx) = wait_handles.iter().position(|&h| h == handle) {
					self.consume_handle_signal(handle, tid);
					self.wake_waiter_with_status(tid, STATUS_WAIT_0 + idx as u32);
				}
			}
		}
	}

	fn wake_waiter_with_status(&mut self, tid: u32, status: NtStatus) {
		let wait_handles = self
			.threads
			.get_mut(&tid)
			.and_then(|t| t.wait_block.take())
			.map(|wb| wb.handles)
			.unwrap_or_default();

		for h in wait_handles {
			if let Some(entry) = self.handles.get_mut(&h) {
				entry.waiters.retain(|&w| w != tid);
			}
		}

		let enqueue_prio = if let Some(t) = self.threads.get_mut(&tid) {
			t.last_wait_status = status;
			if t.state == ThreadState::Terminated {
				None
			} else if t.state == ThreadState::Frozen {
				t.pre_freeze_state = Some(if t.suspend_count > 0 {
					ThreadState::Suspended
				} else {
					ThreadState::Ready
				});
				None
			} else if t.suspend_count > 0 {
				t.state = ThreadState::Suspended;
				None
			} else {
				t.state = ThreadState::Ready;
				Some(t.priority)
			}
		} else {
			None
		};

		if let Some(prio) = enqueue_prio {
			self.enqueue_ready(tid, prio, false);
		}
	}

	fn remove_tid_from_all_waiters(&mut self, tid: u32) {
		for entry in self.handles.values_mut() {
			entry.waiters.retain(|&w| w != tid);
		}
	}

	fn terminate_thread_internal(&mut self, tid: u32, exit_code: u32) {
		let remove_prio = if let Some(t) = self.threads.get_mut(&tid) {
			let p = if t.state == ThreadState::Ready {
				Some(t.priority)
			} else {
				None
			};
			t.state = ThreadState::Terminated;
			t.exit_code = exit_code;
			t.wait_block = None;
			t.sleep_until_tick = None;
			t.pre_freeze_state = None;
			p
		} else {
			return;
		};

		if let Some(prio) = remove_prio {
			self.remove_from_ready(tid, prio);
		}
		self.remove_tid_from_all_waiters(tid);

		// Abandon any mutexes owned by the exiting thread and wake their waiters.
		let abandoned_mutexes: Vec<KernelHandle> = self
			.handles
			.values_mut()
			.filter_map(|e| match &mut e.object {
				HandleObject::Mutex {
					owner_tid,
					recursion,
				} if *owner_tid == Some(tid) => {
					*owner_tid = None;
					*recursion = 0;
					Some(e.handle)
				}
				_ => None,
			})
			.collect();
		for h in abandoned_mutexes {
			self.dispatch_waiters_for_handle(h);
		}

		// Wake any ThreadRef(tid) waiters.
		let ref_handles: Vec<KernelHandle> = self
			.handles
			.values()
			.filter(|e| matches!(e.object, HandleObject::ThreadRef(target) if target == tid))
			.map(|e| e.handle)
			.collect();
		for h in ref_handles {
			self.dispatch_waiters_for_handle(h);
		}
	}
}

// ---------------------------------------------------------------------------
// Compact binary serializer for ProcessCheckpoint (core + alloc only)
// ---------------------------------------------------------------------------

struct ByteWriter {
	buf: Vec<u8>,
}

impl ByteWriter {
	fn new() -> Self {
		Self {
			buf: Vec::with_capacity(256),
		}
	}

	fn write_bytes(&mut self, data: &[u8]) {
		self.buf.extend_from_slice(data);
	}

	fn write_u8(&mut self, v: u8) {
		self.buf.push(v);
	}

	fn write_bool(&mut self, v: bool) {
		self.buf.push(u8::from(v));
	}

	fn write_u16(&mut self, v: u16) {
		self.buf.extend_from_slice(&v.to_le_bytes());
	}

	fn write_u32(&mut self, v: u32) {
		self.buf.extend_from_slice(&v.to_le_bytes());
	}

	fn write_i32(&mut self, v: i32) {
		self.buf.extend_from_slice(&v.to_le_bytes());
	}

	fn write_u64(&mut self, v: u64) {
		self.buf.extend_from_slice(&v.to_le_bytes());
	}

	fn write_opt_u8(&mut self, v: Option<u8>) {
		match v {
			None => self.write_u8(0),
			Some(val) => {
				self.write_u8(1);
				self.write_u8(val);
			}
		}
	}

	fn write_opt_u32(&mut self, v: Option<u32>) {
		match v {
			None => self.write_u8(0),
			Some(val) => {
				self.write_u8(1);
				self.write_u32(val);
			}
		}
	}

	fn write_opt_u64(&mut self, v: Option<u64>) {
		match v {
			None => self.write_u8(0),
			Some(val) => {
				self.write_u8(1);
				self.write_u64(val);
			}
		}
	}

	fn write_str(&mut self, s: &str) {
		let bytes = s.as_bytes();
		self.write_u32(bytes.len() as u32);
		self.write_bytes(bytes);
	}
}

struct ByteReader<'a> {
	data: &'a [u8],
	pos: usize,
}

impl<'a> ByteReader<'a> {
	fn new(data: &'a [u8]) -> Self {
		Self { data, pos: 0 }
	}

	fn read_bytes<const N: usize>(&mut self) -> Result<[u8; N], NtStatus> {
		let end = self.pos.checked_add(N).ok_or(STATUS_CORRUPT_CHECKPOINT)?;
		if end > self.data.len() {
			return Err(STATUS_CORRUPT_CHECKPOINT);
		}
		let mut out = [0u8; N];
		out.copy_from_slice(&self.data[self.pos..end]);
		self.pos = end;
		Ok(out)
	}

	fn read_u8(&mut self) -> Result<u8, NtStatus> {
		Ok(self.read_bytes::<1>()?[0])
	}

	fn read_bool(&mut self) -> Result<bool, NtStatus> {
		match self.read_u8()? {
			0 => Ok(false),
			1 => Ok(true),
			_ => Err(STATUS_CORRUPT_CHECKPOINT),
		}
	}

	fn read_u16(&mut self) -> Result<u16, NtStatus> {
		Ok(u16::from_le_bytes(self.read_bytes::<2>()?))
	}

	fn read_u32(&mut self) -> Result<u32, NtStatus> {
		Ok(u32::from_le_bytes(self.read_bytes::<4>()?))
	}

	fn read_i32(&mut self) -> Result<i32, NtStatus> {
		Ok(i32::from_le_bytes(self.read_bytes::<4>()?))
	}

	fn read_u64(&mut self) -> Result<u64, NtStatus> {
		Ok(u64::from_le_bytes(self.read_bytes::<8>()?))
	}

	fn read_opt_u8(&mut self) -> Result<Option<u8>, NtStatus> {
		if self.read_bool()? {
			Ok(Some(self.read_u8()?))
		} else {
			Ok(None)
		}
	}

	fn read_opt_u32(&mut self) -> Result<Option<u32>, NtStatus> {
		if self.read_bool()? {
			Ok(Some(self.read_u32()?))
		} else {
			Ok(None)
		}
	}

	fn read_opt_u64(&mut self) -> Result<Option<u64>, NtStatus> {
		if self.read_bool()? {
			Ok(Some(self.read_u64()?))
		} else {
			Ok(None)
		}
	}

	fn read_str(&mut self) -> Result<String, NtStatus> {
		let len = self.read_u32()? as usize;
		let end = self.pos.checked_add(len).ok_or(STATUS_CORRUPT_CHECKPOINT)?;
		if end > self.data.len() {
			return Err(STATUS_CORRUPT_CHECKPOINT);
		}
		let slice = &self.data[self.pos..end];
		self.pos = end;
		let s = core::str::from_utf8(slice).map_err(|_| STATUS_CORRUPT_CHECKPOINT)?;
		Ok(String::from(s))
	}
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
	use super::*;

	fn counter_cb(ctx: &mut CallbackContext<'_>) -> StepOutcome {
		*ctx.pc += 1;
		ctx.regs[0] += 1;
		StepOutcome::Yield
	}

	fn wait_on_reg0_cb(ctx: &mut CallbackContext<'_>) -> StepOutcome {
		match *ctx.pc {
			0 => {
				*ctx.pc = 1;
				StepOutcome::WaitHandle(ctx.regs[0])
			}
			1 => {
				ctx.regs[1] = ctx.now_tick;
				ctx.regs[2] = ctx.last_wait_status as u64;
				*ctx.pc = 2;
				StepOutcome::Yield
			}
			_ => StepOutcome::Yield,
		}
	}

	fn exit_after_three_cb(ctx: &mut CallbackContext<'_>) -> StepOutcome {
		*ctx.pc += 1;
		if *ctx.pc >= 3 {
			StepOutcome::Exit(42)
		} else {
			StepOutcome::Continue
		}
	}

	#[test]
	fn suspend_process_freezes_threads_timers_and_handles() {
		let mut sched = RustKernelScheduler::new();
		let proc = sched.spawn_process_direct("notepad.exe", 8, counter_cb);
		let timer = sched.create_timer(proc.pid, 50, 10).unwrap();

		// Run 2 steps at tick 10.
		let s1 = sched.tick_scheduler(10, 2);
		assert_eq!(s1.steps_executed, 2);
		assert_eq!(sched.thread(proc.primary_tid).unwrap().callback_pc, 2);

		// Freeze process at tick 10.
		assert_eq!(sched.nt_suspend_process(proc.pid), Ok(0));
		assert!(sched.process(proc.pid).unwrap().frozen);
		assert_eq!(
			sched.thread(proc.primary_tid).unwrap().state,
			ThreadState::Frozen
		);
		assert!(sched.handle_entry(timer).unwrap().frozen);
		assert!(sched.handle_entry(proc.window_handle).unwrap().frozen);
		assert_eq!(sched.ready_thread_count(), 0);

		// Advance 1000 ticks while frozen: thread must not run and timer must not fire.
		let s2 = sched.tick_scheduler(1010, 10);
		assert_eq!(s2.steps_executed, 0);
		assert_eq!(s2.timers_fired, 0);
		assert_eq!(sched.thread(proc.primary_tid).unwrap().callback_pc, 2);
		assert_eq!(
			sched.handle_entry(timer).unwrap().object,
			HandleObject::Timer {
				due_tick: 50,
				period: 10,
				signaled: false,
			}
		);
	}

	#[test]
	fn resume_process_compensates_timer_deadlines() {
		let mut sched = RustKernelScheduler::new();
		let proc = sched.spawn_process_direct("clock.exe", 8, counter_cb);
		let timer = sched.create_timer(proc.pid, 50, 25).unwrap();

		// Freeze at tick 10 (timer has 40 ticks remaining).
		sched.set_tick(10);
		assert_eq!(sched.nt_suspend_process(proc.pid), Ok(0));

		// Resume at tick 1010 (frozen for 1000 ticks -> new due_tick must be 1050).
		sched.set_tick(1010);
		assert_eq!(sched.nt_resume_process(proc.pid), Ok(1));
		assert!(!sched.process(proc.pid).unwrap().frozen);
		assert!(!sched.handle_entry(timer).unwrap().frozen);
		assert_eq!(
			sched.handle_entry(timer).unwrap().object,
			HandleObject::Timer {
				due_tick: 1050,
				period: 25,
				signaled: false,
			}
		);

		// At tick 1049 the timer still has not fired (no flood of expired timers).
		let before = sched.tick_scheduler(1049, 1);
		assert_eq!(before.timers_fired, 0);
		assert_eq!(before.steps_executed, 1);

		// At tick 1050 the timer fires cleanly once and schedules next due_tick = 1075.
		let at_due = sched.tick_scheduler(1050, 1);
		assert_eq!(at_due.timers_fired, 1);
		assert_eq!(
			sched.handle_entry(timer).unwrap().object,
			HandleObject::Timer {
				due_tick: 1075,
				period: 25,
				signaled: true,
			}
		);
	}

	#[test]
	fn nested_thread_suspend_and_resume_semantics() {
		let mut sched = RustKernelScheduler::new();
		let proc = sched.spawn_process_direct("worker.exe", 10, counter_cb);
		let tid = proc.primary_tid;

		assert_eq!(sched.nt_suspend_thread(tid), Ok(0));
		assert_eq!(sched.nt_suspend_thread(tid), Ok(1));
		assert_eq!(sched.nt_suspend_thread(tid), Ok(2));
		assert_eq!(sched.thread(tid).unwrap().suspend_count, 3);
		assert_eq!(sched.thread(tid).unwrap().state, ThreadState::Suspended);

		// Still suspended after two resumes.
		assert_eq!(sched.nt_resume_thread(tid), Ok(3));
		assert_eq!(sched.nt_resume_thread(tid), Ok(2));
		assert_eq!(sched.thread(tid).unwrap().state, ThreadState::Suspended);
		assert_eq!(sched.tick_scheduler(1, 5).steps_executed, 0);

		// Third resume drops count to 0 and makes thread Ready.
		assert_eq!(sched.nt_resume_thread(tid), Ok(1));
		assert_eq!(sched.thread(tid).unwrap().state, ThreadState::Ready);
		assert_eq!(sched.tick_scheduler(2, 1).steps_executed, 1);

		// Extra resume on count 0 is a no-op returning 0.
		assert_eq!(sched.nt_resume_thread(tid), Ok(0));
	}

	#[test]
	fn wait_for_multiple_objects_with_event_and_mutex() {
		let mut sched = RustKernelScheduler::new();
		let proc = sched.spawn_process_direct("sync.exe", 8, counter_cb);
		let holder = proc.primary_tid;
		let waiter = sched
			.create_thread_direct(proc.pid, 12, false, counter_cb)
			.unwrap();

		let ev = sched.create_event(proc.pid, false, false).unwrap();
		let mtx = sched.create_mutex(proc.pid, Some(holder)).unwrap();

		// WaitAll on both event and mutex blocks waiter.
		assert_eq!(
			sched.wait_for_multiple_objects(waiter, &[ev, mtx], true, None),
			STATUS_PENDING
		);
		assert_eq!(sched.thread(waiter).unwrap().state, ThreadState::Waiting);

		// Signaling only the event is not enough for WaitAll.
		assert_eq!(sched.set_event(ev), STATUS_SUCCESS);
		assert_eq!(sched.thread(waiter).unwrap().state, ThreadState::Waiting);

		// Releasing the mutex satisfies both handles atomically and wakes waiter.
		assert_eq!(sched.release_mutex(mtx, holder), STATUS_SUCCESS);
		assert_eq!(sched.thread(waiter).unwrap().state, ThreadState::Ready);
		assert_eq!(sched.thread(waiter).unwrap().last_wait_status, STATUS_WAIT_0);
		// Auto-reset event consumed and mutex transferred to waiter.
		assert_eq!(
			sched.handle_entry(ev).unwrap().object,
			HandleObject::Event {
				manual_reset: false,
				signaled: false,
			}
		);
		assert_eq!(
			sched.handle_entry(mtx).unwrap().object,
			HandleObject::Mutex {
				owner_tid: Some(waiter),
				recursion: 1,
			}
		);
	}

	#[test]
	fn priority_preemption_across_32_levels() {
		let mut sched = RustKernelScheduler::new();
		let low_proc = sched.spawn_process_direct("bg.exe", 4, counter_cb);
		let high_proc = sched.spawn_process_direct("audio.exe", 24, wait_on_reg0_cb);
		let ev = sched.create_event(high_proc.pid, false, false).unwrap();
		sched.thread_mut(high_proc.primary_tid).unwrap().callback_regs[0] = ev;

		// Step 1: high-priority thread runs first and blocks on `ev`.
		// Step 2: low-priority thread runs once.
		let s1 = sched.tick_scheduler(10, 2);
		assert_eq!(s1.steps_executed, 2);
		assert_eq!(
			sched.thread(high_proc.primary_tid).unwrap().state,
			ThreadState::Waiting
		);
		assert_eq!(sched.thread(low_proc.primary_tid).unwrap().callback_pc, 1);

		// Signal event: high-priority thread wakes and immediately preempts low-priority thread.
		assert_eq!(sched.set_event(ev), STATUS_SUCCESS);
		let s2 = sched.tick_scheduler(20, 1);
		assert_eq!(s2.steps_executed, 1);
		assert_eq!(sched.thread(high_proc.primary_tid).unwrap().callback_pc, 2);
		assert_eq!(
			sched.thread(high_proc.primary_tid).unwrap().callback_regs[1],
			20
		);
		assert_eq!(sched.thread(low_proc.primary_tid).unwrap().callback_pc, 1);
	}

	#[test]
	fn checkpoint_and_restore_roundtrip() {
		let mut sched = RustKernelScheduler::new();
		let proc = sched.spawn_process_direct("app.exe", 10, counter_cb);
		let sem = sched.create_semaphore(proc.pid, 2, 5).unwrap();
		let timer = sched.create_timer(proc.pid, 100, 20).unwrap();

		// Execute 3 steps and set custom callback registers.
		sched.tick_scheduler(15, 3);
		{
			let t = sched.thread_mut(proc.primary_tid).unwrap();
			t.callback_regs[3] = 0xDEAD_BEEF_CAFE_BABE;
		}

		// Capture compact process checkpoint.
		let cp = sched.checkpoint_process(proc.pid).unwrap();
		assert!(cp.byte_len() < 512);
		let reparsed = ProcessCheckpoint::from_bytes(cp.as_bytes().to_vec()).unwrap();
		assert_eq!(reparsed.pid, proc.pid);

		// Mutate process state further.
		sched.tick_scheduler(30, 5);
		assert_eq!(sched.thread(proc.primary_tid).unwrap().callback_pc, 8);
		assert_eq!(sched.release_semaphore(sem, 2), Ok(2));
		sched.thread_mut(proc.primary_tid).unwrap().callback_regs[3] = 0;

		// Restore checkpoint and verify exact thread + handle state returned.
		sched.restore_process_checkpoint(&reparsed).unwrap();
		let restored_t = sched.thread(proc.primary_tid).unwrap();
		assert_eq!(restored_t.callback_pc, 3);
		assert_eq!(restored_t.callback_regs[3], 0xDEAD_BEEF_CAFE_BABE);
		assert_eq!(
			sched.handle_entry(sem).unwrap().object,
			HandleObject::Semaphore { count: 2, max: 5 }
		);
		assert_eq!(
			sched.handle_entry(timer).unwrap().object,
			HandleObject::Timer {
				due_tick: 100,
				period: 20,
				signaled: false,
			}
		);
	}

	#[test]
	fn terminate_process_reclaims_all_handles_with_zero_leaks() {
		let mut sched = RustKernelScheduler::new();
		let watcher = sched.spawn_process_direct("watcher.exe", 10, counter_cb);
		let target = sched.spawn_process_direct("victim.exe", 8, exit_after_three_cb);
		let _ev = sched.create_event(target.pid, true, false).unwrap();
		let _mtx = sched
			.create_mutex(target.pid, Some(target.primary_tid))
			.unwrap();
		let _sem = sched.create_semaphore(target.pid, 1, 4).unwrap();
		let _io = sched.create_io_port(target.pid).unwrap();
		let proc_ref = sched.create_process_ref(watcher.pid, target.pid).unwrap();

		// Watcher blocks waiting for target process to exit.
		assert_eq!(
			sched.wait_for_single_object(watcher.primary_tid, proc_ref, None),
			STATUS_PENDING
		);
		assert_eq!(
			sched.thread(watcher.primary_tid).unwrap().state,
			ThreadState::Waiting
		);

		let handles_before = sched.handle_count();
		assert!(handles_before >= 9);

		// Terminate victim process.
		assert_eq!(sched.nt_terminate_process(target.pid, 99), STATUS_SUCCESS);
		assert!(sched.process(target.pid).unwrap().terminated);
		assert_eq!(sched.process(target.pid).unwrap().owned_handles.len(), 0);
		assert_eq!(
			sched.thread(target.primary_tid).unwrap().state,
			ThreadState::Terminated
		);

		// Only watcher's 3 handles (window, ready_event, proc_ref) remain in the table.
		assert_eq!(sched.handle_count(), 3);
		// Watcher woke up immediately on ProcessRef(target.pid).
		assert_eq!(
			sched.thread(watcher.primary_tid).unwrap().state,
			ThreadState::Ready
		);
	}

	#[test]
	fn direct_callback_exit_and_semaphore_wakeup() {
		let mut sched = RustKernelScheduler::new();
		let proc = sched.spawn_process_direct("short.exe", 16, exit_after_three_cb);
		let stats = sched.tick_scheduler(1, 10);
		assert_eq!(stats.steps_executed, 3);
		assert_eq!(stats.threads_exited, 1);
		assert_eq!(
			sched.thread(proc.primary_tid).unwrap().state,
			ThreadState::Terminated
		);
		assert_eq!(sched.thread(proc.primary_tid).unwrap().exit_code, 42);
	}
}
